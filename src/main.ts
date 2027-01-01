import './styles.css';
import {
  AI_DIFFICULTY_PROFILES,
  computeAIShot,
  decideBreakEightForAI,
  decideBreakFoulForAI,
  type AIDifficulty,
} from './ai/billiardAI.js';
import { BilliardSoundEngine } from './audio/soundEngine.js';
import { DEFAULT_PHYSICS_CONFIG, type PhysicsConfig } from './config/physicsConfig.js';
import { CHINESE_8_BALL_TABLE } from './config/tableConfig.js';
import { getLabScenario, type LabScenario, type LabScenarioId } from './lab/scenarios.js';
import {
  BilliardPhysicsEngine,
  cloneBallState,
  computeEffectiveAimAngle,
  createBall,
  degToRad,
  radToDeg,
  simulateShotTrajectoryPreview,
  type BallState,
  type CueConstraintResult,
  type PocketId,
  type ShotEventLog,
  type ShotTrajectoryPreview,
  type TipOffsetNormalized,
} from './physics/index.js';
import { computeTableViewport, TableRenderer2D } from './renderer/tableRenderer.js';
import type {
  AimGuideMode,
  BallTrailMap,
  PocketDropEffect,
  TableViewport,
} from './renderer/types.js';
import { Chinese8BallRules } from './rules/chinese8Ball.js';
import type {
  BreakEightChoice,
  BreakFoulChoice,
  MatchStateSummary,
} from './rules/types.js';
import { LabControlsPanel } from './ui/controlsPanel.js';
import { GameHubModal } from './ui/gameHubModal.js';
import {
  clampBallPositionOnTable,
  computeAimPreview,
  TableInputController,
} from './ui/inputController.js';
import {
  MatchControlsPanel,
  type MatchOpponentMode,
} from './ui/matchPanel.js';
import {
  POWER_GAUGE_CANCEL_THRESHOLD,
  PowerGaugeWidget,
} from './ui/powerGauge.js';
import { TipSelectorWidget } from './ui/tipSelector.js';

type AppMode = 'match' | 'lab';

interface ModeSessionState {
  aimAngle: number;
  aimLocked: boolean;
  tipOffset: TipOffsetNormalized;
  sliderPower: number;
  wasMoving: boolean;
  trails: BallTrailMap;
  comparisonTrails: BallTrailMap | null;
  preShotBallsSnapshot: BallState[] | null;
  preShotCuePos: { x: number; y: number };
  preShotAimAngle: number;
}

const POCKET_NAMES: Record<PocketId, string> = {
  'bottom-left': '左下底袋',
  'bottom-mid': '下中袋',
  'bottom-right': '右下底袋',
  'top-left': '左上底袋',
  'top-mid': '上中袋',
  'top-right': '右上底袋',
};

const MATCH_HINTS_HTML = `
  <span><strong>鼠标</strong> 瞄准</span>
  <span><strong>单击台面 / L</strong> 锁定角度</span>
  <span><strong>滚轮 / ←→</strong> 微调</span>
  <span><strong>白球</strong> 选高低杆与左右塞</span>
  <span><strong>右侧拉杆条</strong> 下拉松手出杆</span>
  <span><strong>右键 / Esc</strong> 解锁或取消</span>
  <span><strong>拖动白球</strong> 自由球摆位</span>
`;

const LAB_HINTS_HTML = `
  <span><strong>鼠标</strong> 瞄准</span>
  <span><strong>单击台面 / L</strong> 锁定角度</span>
  <span><strong>白球</strong> 选塞</span>
  <span><strong>右侧拉杆条</strong> 下拉松手出杆</span>
  <span><strong>R</strong> 重打对比</span>
  <span><strong>M / Alt+拖</strong> 自由摆球</span>
  <span><strong>Space</strong> 快捷出杆</span>
`;

function wrapAngleRad(angle: number): number {
  let wrapped = (angle + Math.PI) % (2 * Math.PI);
  if (wrapped < 0) {
    wrapped += 2 * Math.PI;
  }
  return wrapped - Math.PI;
}

function formatShotSummary(log: ShotEventLog): string {
  const parts: string[] = [];
  if (log.miscue) {
    parts.push('滑杆!');
  }
  if (log.firstBallHitId !== null) {
    parts.push(`首撞 ${log.firstBallHitId}号`);
  } else {
    parts.push('未碰目标球');
  }
  parts.push(`碰库 ${log.cushionHitBallIds.length} 球`);
  if (log.pocketedBalls.length > 0) {
    const pocketStr = log.pocketedBalls
      .map((p) => `${p.ballId === 0 ? '白球' : `${p.ballId}号`}(${POCKET_NAMES[p.pocketId]})`)
      .join('、');
    parts.push(`落袋: ${pocketStr}`);
  }
  parts.push(`${log.duration.toFixed(2)}s`);
  return parts.join(' · ');
}

function cloneTrailMap(source: BallTrailMap): BallTrailMap {
  const copy: BallTrailMap = new Map();
  for (const [id, pts] of source.entries()) {
    copy.set(
      id,
      pts.map((p) => ({ x: p.x, y: p.y, mode: p.mode }))
    );
  }
  return copy;
}

function createInitialSession(defaultPower: number): ModeSessionState {
  return {
    aimAngle: 0,
    aimLocked: false,
    tipOffset: { a: 0, b: 0 },
    sliderPower: defaultPower,
    wasMoving: false,
    trails: new Map(),
    comparisonTrails: null,
    preShotBallsSnapshot: null,
    preShotCuePos: { x: CHINESE_8_BALL_TABLE.headStringX, y: 0 },
    preShotAimAngle: 0,
  };
}

function bootstrap(): void {
  const canvas = document.getElementById('table-canvas') as HTMLCanvasElement | null;
  const canvasWrapEl = document.getElementById('table-canvas-wrap');
  const powerGaugeSlotEl = document.getElementById('power-gauge-slot');
  const stageHintsEl = document.getElementById('stage-hints');
  const matchTopBarEl = document.getElementById('match-top-bar');
  const labTopBarEl = document.getElementById('lab-top-bar');
  const matchSidebarEl = document.getElementById('match-sidebar');
  const labSidebarEl = document.getElementById('lab-sidebar');
  const modeBtnMatch = document.getElementById('mode-btn-match') as HTMLButtonElement | null;
  const modeBtnLab = document.getElementById('mode-btn-lab') as HTMLButtonElement | null;
  const gameHubBtn = document.getElementById('game-hub-btn') as HTMLButtonElement | null;
  const globalAudioBtn = document.getElementById('global-audio-btn') as HTMLButtonElement | null;

  if (
    !canvas ||
    !canvasWrapEl ||
    !powerGaugeSlotEl ||
    !stageHintsEl ||
    !matchTopBarEl ||
    !labTopBarEl ||
    !matchSidebarEl ||
    !labSidebarEl ||
    !modeBtnMatch ||
    !modeBtnLab ||
    !gameHubBtn
  ) {
    throw new Error('Missing required application DOM containers.');
  }

  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Failed to acquire 2D rendering context.');
  }

  // =========================================================================
  // Completely Isolated Physics Engines for Match & Physics Lab (Fixes P0-3)
  // =========================================================================
  const table = CHINESE_8_BALL_TABLE;
  const matchEngine = new BilliardPhysicsEngine(table, { ...DEFAULT_PHYSICS_CONFIG });
  const labEngine = new BilliardPhysicsEngine(table, { ...DEFAULT_PHYSICS_CONFIG });
  const renderer = new TableRenderer2D(table, matchEngine.geometry);
  const rules = new Chinese8BallRules(table);
  const soundEngine = new BilliardSoundEngine();

  let appMode: AppMode = 'match';

  interface ActivePocketEffect {
    ballId: number;
    group: BallState['group'];
    pocketId: PocketId;
    entrySpeed: number;
    startX: number;
    startY: number;
    pocketX: number;
    pocketY: number;
    startedAt: number;
  }

  const POCKET_EFFECT_DURATION_MS = 760;
  let activePocketEffects: ActivePocketEffect[] = [];

  const spawnPocketEffect = (
    engine: BilliardPhysicsEngine,
    ballId: number,
    pocketId: PocketId,
    entrySpeed: number
  ): void => {
    const pocket = engine.geometry.pockets.find((p) => p.id === pocketId);
    if (!pocket) {
      return;
    }
    const ball = engine.getBallById(ballId);
    activePocketEffects.push({
      ballId,
      group: ball?.group ?? (ballId === 0 ? 'cue' : ballId === 8 ? 'eight' : ballId >= 9 ? 'stripe' : 'solid'),
      pocketId,
      entrySpeed,
      startX: ball?.position.x ?? pocket.mouthCenter.x,
      startY: ball?.position.y ?? pocket.mouthCenter.y,
      pocketX: pocket.center.x,
      pocketY: pocket.center.y,
      startedAt: performance.now(),
    });
    renderDirty = true;
    scheduleFrame();
  };

  matchEngine.setEventListener((event) => {
    if (appMode === 'match') {
      soundEngine.playShotEvent(event);
      if (event.type === 'ball-pocket') {
        spawnPocketEffect(matchEngine, event.ballId, event.pocketId, event.entrySpeed);
      }
    }
  });
  labEngine.setEventListener((event) => {
    if (appMode === 'lab') {
      soundEngine.playShotEvent(event);
      if (event.type === 'ball-pocket') {
        spawnPocketEffect(labEngine, event.ballId, event.pocketId, event.entrySpeed);
      }
    }
  });

  // Unlock Web Audio on first user gesture and auto-cleanup listeners once unlocked
  const onFirstGestureUnlock = (): void => {
    soundEngine.unlock();
    window.removeEventListener('pointerdown', onFirstGestureUnlock);
    window.removeEventListener('keydown', onFirstGestureUnlock);
  };
  window.addEventListener('pointerdown', onFirstGestureUnlock, { passive: true });
  window.addEventListener('keydown', onFirstGestureUnlock, { passive: true });

  // =========================================================================
  // Application State
  // =========================================================================
  const matchSession = createInitialSession(0.95);
  const labSession = createInitialSession(0.4);
  let labInitialized = false;
  // Match defaults to arcade zero-deflection ('锁线直瞄', 1-click toggle to '真实让点' right on the tip card!)
  let matchRealisticSpinMode = false;

  const applyMatchSpinDeflectionMode = (realistic: boolean, announce = false): void => {
    matchRealisticSpinMode = realistic;
    matchEngine.config.enableSquirt = realistic;
    matchEngine.config.ballBallFriction = realistic
      ? DEFAULT_PHYSICS_CONFIG.ballBallFriction
      : 0;
    // Fix P0-2: Zero elevated-cue swerve in '锁线直瞄' so frozen/near-rail side spin never curves ±34°!
    matchEngine.config.swerveScale = realistic
      ? DEFAULT_PHYSICS_CONFIG.swerveScale
      : 0;
    matchPanel.setSpinDeflectionMode(realistic);
    if (appMode === 'match') {
      tipSelector.setSpinMode(realistic, true);
    }
    if (announce) {
      showTemporaryBanner(
        realistic
          ? '已切换为【真实让点】：左/右塞带真实偏移(Squirt)、推挤(SIT)与抬杆弧线'
          : '已切换为【锁线直瞄】：锁线后调高低杆/左右塞绝不偏杆，旋转仅作用于撞后走位',
        2400
      );
    }
    markDirty();
  };

  const activeEngine = (): BilliardPhysicsEngine =>
    appMode === 'match' ? matchEngine : labEngine;
  const activeSession = (): ModeSessionState =>
    appMode === 'match' ? matchSession : labSession;

  let matchState: MatchStateSummary = rules.getState();
  let opponentMode: MatchOpponentMode = 'pve';
  let aiDifficulty: AIDifficulty = 'medium';
  let aiTimerId: number | null = null;
  let aiAnimRafId: number | null = null;
  let aiSessionToken = 0;
  let isAIAnimatingCue = false;
  // Isolated AI visual state so AI NEVER pollutes human spin or slider power (Fixes P0-4)
  let aiVisualAimAngle = 0;
  let aiVisualTipOffset: TipOffsetNormalized = { a: 0, b: 0 };
  let aiChargePower = 0;

  let activeScenario: LabScenario = getLabScenario('straight-spin');
  let chargePower = 0;
  let isCharging = false;
  let moveBallsMode = false;
  let draggingBallId: number | null = null;
  let aimGuideMode: AimGuideMode = 'pro-tangent';
  let labShowTrails = true;
  // Default match trails OFF so old trails never clutter active aiming lines (Fixes P2-1)
  let matchShowTrails = false;
  let keepComparison = true;

  let lastShotSummary = '就绪：单击台面锁定角度 → 调白球打点 → 右侧拉杆条下拉出杆';
  let bannerText: string | null = null;
  let bannerExpireAt = 0;

  let constraintDirty = true;
  let previewDirty = true;
  let renderDirty = true;
  let telemetryDirty = true;
  let cachedConstraint: CueConstraintResult | null = null;
  let cachedTrajectoryPreview: ShotTrajectoryPreview | null = null;
  let lastPreviewComputeAt = 0;
  let viewport: TableViewport = computeTableViewport(900, 500, table, 32);

  const fixedDt = 1 / 120;
  let accumulator = 0;
  let lastFrameTime = performance.now();
  let lastTelemetryUpdate = 0;

  let rafId: number | null = null;
  let bannerTimeoutId: number | null = null;

  const scheduleFrame = (): void => {
    if (rafId === null) {
      lastFrameTime = performance.now();
      rafId = requestAnimationFrame(tick);
    }
  };

  const markDirty = (includePreview = true): void => {
    renderDirty = true;
    telemetryDirty = true;
    if (includePreview) {
      previewDirty = true;
    }
    scheduleFrame();
  };

  const formatPlayerLabel = (player: 1 | 2): string => {
    if (opponentMode === 'pve' && player === 2) {
      return AI_DIFFICULTY_PROFILES[aiDifficulty].label;
    }
    return `玩家 ${player}`;
  };

  const localizeStatusText = (text: string): string => {
    if (opponentMode !== 'pve') {
      return text;
    }
    return text.replace(/玩家\s*2/g, AI_DIFFICULTY_PROFILES[aiDifficulty].label);
  };

  const showTemporaryBanner = (text: string, durationMs = 2400): void => {
    bannerText = localizeStatusText(text);
    bannerExpireAt = performance.now() + durationMs;
    if (bannerTimeoutId !== null) {
      window.clearTimeout(bannerTimeoutId);
    }
    bannerTimeoutId = window.setTimeout(() => {
      bannerTimeoutId = null;
      if (bannerText !== null && performance.now() >= bannerExpireAt - 10) {
        bannerText = null;
        renderDirty = true;
        scheduleFrame();
      }
    }, durationMs + 20);
    renderDirty = true;
    scheduleFrame();
  };

  const cancelPendingAITurn = (): void => {
    aiSessionToken += 1;
    if (aiTimerId !== null) {
      window.clearTimeout(aiTimerId);
      aiTimerId = null;
    }
    if (aiAnimRafId !== null) {
      cancelAnimationFrame(aiAnimRafId);
      aiAnimRafId = null;
    }
    isAIAnimatingCue = false;
    aiChargePower = 0;
    matchPanel.setAIStatus(false, null);
  };

  const isAITurnNow = (): boolean => {
    return (
      appMode === 'match' &&
      opponentMode === 'pve' &&
      matchState.currentPlayer === 2 &&
      matchState.phase !== 'game-over'
    );
  };

  const isCueBallInHandNow = (): boolean => {
    if (appMode !== 'match' || !matchEngine.isAtRest() || isAITurnNow()) {
      return false;
    }
    if (matchState.phase !== 'break' && matchState.phase !== 'playing') {
      return false;
    }
    return matchState.ballInHand !== 'none';
  };

  const isPocketCallActiveNow = (): boolean => {
    return (
      appMode === 'match' &&
      !isAITurnNow() &&
      matchEngine.isAtRest() &&
      matchState.phase === 'playing' &&
      matchState.requiresPocketCall
    );
  };

  /**
   * Split Aim vs Strike permissions (Fixes P0-5):
   * Players can freely aim & preview curved trajectories even BEFORE selecting
   * an 8-ball target pocket so they never have to "call blind".
   */
  const canHumanAimNow = (): boolean => {
    const engine = activeEngine();
    const cue = engine.getCueBall();
    if (!engine.isAtRest() || cue === undefined || cue.pocketed) {
      return false;
    }
    if (appMode === 'match') {
      if (isAITurnNow()) {
        return false;
      }
      if (matchState.phase !== 'break' && matchState.phase !== 'playing') {
        return false;
      }
    } else if (moveBallsMode) {
      return false;
    }
    return true;
  };

  const canHumanStrikeNow = (): boolean => {
    if (!canHumanAimNow()) {
      return false;
    }
    if (
      appMode === 'match' &&
      matchState.requiresPocketCall &&
      matchState.calledPocket === null
    ) {
      return false;
    }
    return true;
  };

  /**
   * Region-bounded cue ball placement with ZERO 55 cm teleportation and
   * strict non-overlapping separation (Fixes P1-6).
   */
  const constrainCueBallForMatch = (x: number, y: number): { x: number; y: number } => {
    return clampBallPositionOnTable(
      x,
      y,
      0,
      matchEngine.getBalls(),
      table,
      matchState.ballInHand === 'behind-head-string'
        ? { maxX: table.headStringX }
        : undefined
    );
  };

  const respotCueBallForMatch = (): void => {
    const cue = matchEngine.getCueBall();
    if (!cue) {
      return;
    }
    const desiredX =
      matchState.ballInHand === 'behind-head-string'
        ? table.headStringX - 0.05
        : table.headStringX;
    const pos = constrainCueBallForMatch(desiredX, 0);
    cue.pocketed = false;
    cue.pocketId = null;
    cue.position = { x: pos.x, y: pos.y, z: table.ballRadius };
    cue.velocity = { x: 0, y: 0, z: 0 };
    cue.angularVelocity = { x: 0, y: 0, z: 0 };
    cue.motionMode = 'stationary';
  };

  const recordTrailsForEngine = (mode: AppMode): void => {
    const shouldRecord = mode === 'lab' ? labShowTrails : matchShowTrails;
    if (!shouldRecord) {
      return;
    }
    const engine = mode === 'match' ? matchEngine : labEngine;
    const session = mode === 'match' ? matchSession : labSession;

    for (const ball of engine.getBalls()) {
      if (ball.pocketed) {
        continue;
      }
      let list = session.trails.get(ball.id);
      if (!list) {
        list = [{ x: ball.position.x, y: ball.position.y, mode: ball.motionMode }];
        session.trails.set(ball.id, list);
        continue;
      }
      const last = list[list.length - 1];
      const dist = Math.hypot(ball.position.x - last.x, ball.position.y - last.y);
      if (dist >= 0.007 && list.length < 1200) {
        list.push({ x: ball.position.x, y: ball.position.y, mode: ball.motionMode });
      }
    }
  };

  const refreshCueConstraint = (): CueConstraintResult | null => {
    const engine = activeEngine();
    const cue = engine.getCueBall();
    if (!cue || cue.pocketed || !engine.isAtRest()) {
      cachedConstraint = null;
      return null;
    }
    const session = activeSession();
    const angle = isAIAnimatingCue ? aiVisualAimAngle : session.aimAngle;
    const tip = isAIAnimatingCue ? aiVisualTipOffset : session.tipOffset;
    cachedConstraint = engine.evaluateCue(angle, tip);
    tipSelector.setConstraint(cachedConstraint);
    constraintDirty = false;
    return cachedConstraint;
  };

  const syncGlobalAudioUi = (): void => {
    const muted = soundEngine.isMuted();
    const vol = soundEngine.getVolume();
    matchPanel.setAudioState(muted, vol);
    if (globalAudioBtn) {
      globalAudioBtn.textContent = muted ? '🔇 静音' : '🔊 音效';
      globalAudioBtn.classList.toggle('is-muted', muted);
      globalAudioBtn.setAttribute('aria-pressed', muted ? 'true' : 'false');
    }
  };

  const syncControlStates = (): void => {
    const engine = activeEngine();
    const session = activeSession();
    const restingWithCue = engine.isAtRest() && engine.getCueBall()?.pocketed === false;

    labPanel.setCanShoot(appMode === 'lab' ? restingWithCue && !moveBallsMode : false);
    matchPanel.setCanShoot(appMode === 'match' ? restingWithCue && !isAITurnNow() : false);

    let blockedReason: string | null = null;
    if (appMode === 'match') {
      if (matchState.phase === 'game-over') {
        blockedReason = '已结束';
      } else if (isAITurnNow()) {
        blockedReason = 'AI回合';
      } else if (
        matchState.phase === 'break-foul-choice' ||
        matchState.phase === 'break-eight-choice'
      ) {
        blockedReason = '先决策';
      } else if (matchState.requiresPocketCall && matchState.calledPocket === null) {
        blockedReason = '先指袋';
      } else if (!restingWithCue) {
        blockedReason = '滚动中';
      }
    } else if (moveBallsMode) {
      blockedReason = '摆球中';
    } else if (!restingWithCue) {
      blockedReason = '滚动中';
    }

    powerGauge.setState({
      canAim: canHumanAimNow(),
      canStrike: canHumanStrikeNow(),
      aimLocked: session.aimLocked,
      presetPower: session.sliderPower,
      maxCueSpeed: engine.config.maxCueSpeed,
      blockedReason,
    });
  };

  const setAimLock = (locked: boolean, announce = false): void => {
    const session = activeSession();
    if (session.aimLocked === locked) {
      return;
    }
    session.aimLocked = locked;
    syncControlStates();
    if (announce) {
      showTemporaryBanner(
        locked
          ? '🔒 角度已锁定 — 现在可安心调白球打点，拉动右侧力度条出杆'
          : '🔓 已解锁瞄准 — 移动鼠标调整方向，单击台面再次锁定',
        1600
      );
    }
    renderDirty = true;
    scheduleFrame();
  };

  // =========================================================================
  // Core Strike Execution (Human or AI)
  // =========================================================================
  const performStrikeInternal = (
    powerNormalized: number,
    customAimAngle: number,
    customTipOffset: TipOffsetNormalized,
    isAI = false,
    updatePresetSlider = false
  ): void => {
    const engine = activeEngine();
    const session = activeSession();
    const cueBefore = engine.getCueBall();
    if (!cueBefore || cueBefore.pocketed || !engine.isAtRest()) {
      return;
    }

    if (!isAI) {
      soundEngine.unlock();
    }

    const clampedPower = Math.max(POWER_GAUGE_CANCEL_THRESHOLD, Math.min(1, powerNormalized));

    // Only update preset sliderPower when striking from the slider/Space button (NOT one-off
    // gentle pulls on the vertical power gauge, so a soft 12% safety shot never truncates the
    // next turn's long-distance trajectory preview!).
    if (!isAI && updatePresetSlider) {
      session.sliderPower = clampedPower;
      if (appMode === 'lab') {
        labPanel.setPower(clampedPower, engine.config.maxCueSpeed);
      } else {
        matchPanel.setPower(clampedPower, engine.config.maxCueSpeed);
      }
    } else if (!isAI) {
      if (appMode === 'lab') {
        labPanel.setPower(session.sliderPower, engine.config.maxCueSpeed);
      } else {
        matchPanel.setPower(session.sliderPower, engine.config.maxCueSpeed);
      }
    }

    if (appMode === 'lab' && keepComparison && session.trails.size > 0) {
      session.comparisonTrails = cloneTrailMap(session.trails);
    }

    session.preShotCuePos = { x: cueBefore.position.x, y: cueBefore.position.y };
    session.preShotBallsSnapshot = engine.cloneBalls();
    session.preShotAimAngle = customAimAngle;
    session.trails = new Map();
    cachedTrajectoryPreview = null;

    const cueSpeed = clampedPower * engine.config.maxCueSpeed;
    const outcome = engine.strikeCueBall({
      aimAngle: customAimAngle,
      cueSpeed,
      tipOffset: customTipOffset,
      enforceConstraints: true,
      allowMiscue: false,
    });

    chargePower = 0;
    isCharging = false;
    isAIAnimatingCue = false;
    aiChargePower = 0;
    session.wasMoving = true;
    if (appMode === 'match') {
      session.aimLocked = false;
    }
    syncControlStates();
    recordTrailsForEngine(appMode);
    markDirty(false);

    if (
      !isAI &&
      outcome.constraints.wasClamped &&
      outcome.constraints.obstructionReason !== 'none' &&
      outcome.constraints.minPlayableB >= 0
    ) {
      const reasonText =
        outcome.constraints.obstructionReason === 'ball'
          ? '障碍球'
          : outcome.constraints.obstructionReason === 'both'
            ? '贴库+障碍球'
            : '贴库';
      showTemporaryBanner(
        `${reasonText}自动约束至高杆区 (抬杆 φ = ${outcome.elevationDeg.toFixed(1)}°)`,
        1800
      );
    }
  };

  const executeHumanStrike = (powerNormalized: number, updatePresetSlider = false): void => {
    if (!canHumanStrikeNow()) {
      if (isPocketCallActiveNow() && matchState.calledPocket === null) {
        showTemporaryBanner('请先点击球桌上的目标袋口（或右侧面板）为黑 8 指袋！', 2200);
      }
      return;
    }
    const session = activeSession();
    performStrikeInternal(
      powerNormalized,
      session.aimAngle,
      session.tipOffset,
      false,
      updatePresetSlider
    );
  };

  // =========================================================================
  // AI Turn Orchestration (Guarded Against Human Click-Stealing: Fixes P0-6)
  // =========================================================================
  const applyBreakFoulChoice = (choice: BreakFoulChoice, fromAI = false): void => {
    if (!fromAI && isAITurnNow()) {
      return;
    }
    cancelPendingAITurn();
    const res = rules.resolveBreakFoulChoice(choice);
    matchState = res.state;
    if (res.action === 'rerack') {
      matchEngine.setBalls(rules.createInitialRack());
      matchSession.aimAngle = 0;
      matchSession.aimLocked = false;
      matchSession.tipOffset = { a: 0, b: 0 };
      matchSession.sliderPower = 0.95;
      matchSession.trails = new Map();
      matchPanel.setPower(matchSession.sliderPower, matchEngine.config.maxCueSpeed);
      if (appMode === 'match') {
        tipSelector.setTipOffset(matchSession.tipOffset);
      }
    } else if (choice === 'accept') {
      // Fix P1-10: accepting break foul transitions to normal shots, drop break power -> 55%
      if (matchSession.sliderPower > 0.65) {
        matchSession.sliderPower = 0.55;
        matchPanel.setPower(matchSession.sliderPower, matchEngine.config.maxCueSpeed);
      }
      if (matchEngine.getCueBall()?.pocketed) {
        respotCueBallForMatch();
      }
    }
    matchPanel.updateMatchState(matchState);
    syncControlStates();
    showTemporaryBanner(matchState.statusMessage, 2600);
    constraintDirty = true;
    markDirty();
    maybeScheduleAITurn();
  };

  const applyBreakEightChoice = (choice: BreakEightChoice, fromAI = false): void => {
    if (!fromAI && isAITurnNow()) {
      return;
    }
    cancelPendingAITurn();
    const res = rules.resolveBreakEightChoice(choice);
    matchState = res.state;
    if (res.action === 'rerack') {
      matchEngine.setBalls(rules.createInitialRack());
      matchSession.aimAngle = 0;
      matchSession.aimLocked = false;
      matchSession.tipOffset = { a: 0, b: 0 };
      matchSession.sliderPower = 0.95;
      matchSession.trails = new Map();
      matchPanel.setPower(matchSession.sliderPower, matchEngine.config.maxCueSpeed);
      if (appMode === 'match') {
        tipSelector.setTipOffset(matchSession.tipOffset);
      }
    } else {
      const spot = rules.computeSpotPosition(matchEngine.getBalls());
      const eight = matchEngine.getBallById(8);
      if (eight) {
        eight.pocketed = false;
        eight.pocketId = null;
        eight.position = { x: spot.x, y: spot.y, z: table.ballRadius };
        eight.velocity = { x: 0, y: 0, z: 0 };
        eight.angularVelocity = { x: 0, y: 0, z: 0 };
        eight.motionMode = 'stationary';
      }
      if (matchEngine.getCueBall()?.pocketed) {
        respotCueBallForMatch();
      }
      if (matchSession.sliderPower > 0.65) {
        matchSession.sliderPower = 0.55;
        matchPanel.setPower(matchSession.sliderPower, matchEngine.config.maxCueSpeed);
      }
    }
    matchPanel.updateMatchState(matchState);
    syncControlStates();
    showTemporaryBanner(matchState.statusMessage, 2600);
    constraintDirty = true;
    markDirty();
    maybeScheduleAITurn();
  };

  const maybeScheduleAITurn = (): void => {
    if (!isAITurnNow() || !matchEngine.isAtRest()) {
      return;
    }

    cancelPendingAITurn();
    const token = aiSessionToken;
    const profile = AI_DIFFICULTY_PROFILES[aiDifficulty];
    matchPanel.setAIStatus(true, null);
    syncControlStates();

    if (matchState.phase === 'break-foul-choice') {
      aiTimerId = window.setTimeout(() => {
        if (token !== aiSessionToken || !isAITurnNow()) return;
        const choice = decideBreakFoulForAI(matchState, aiDifficulty);
        matchPanel.setAIStatus(false, `${profile.label} 已决定处理方式`);
        applyBreakFoulChoice(choice, true);
      }, 650);
      return;
    }

    if (matchState.phase === 'break-eight-choice') {
      aiTimerId = window.setTimeout(() => {
        if (token !== aiSessionToken || !isAITurnNow()) return;
        const choice = decideBreakEightForAI(matchState, aiDifficulty);
        matchPanel.setAIStatus(false, `${profile.label} 已决定黑 8 处理方式`);
        applyBreakEightChoice(choice, true);
      }, 650);
      return;
    }

    aiTimerId = window.setTimeout(() => {
      if (token !== aiSessionToken || !isAITurnNow() || !matchEngine.isAtRest()) {
        return;
      }

      const decision = computeAIShot(
        matchEngine.getBalls(),
        matchState,
        table,
        matchEngine.geometry,
        matchEngine.config,
        aiDifficulty
      );

      if (decision.placement && matchState.ballInHand !== 'none') {
        const cue = matchEngine.getCueBall();
        if (cue && !cue.pocketed) {
          const validPos = constrainCueBallForMatch(
            decision.placement.x,
            decision.placement.y
          );
          cue.position.x = validPos.x;
          cue.position.y = validPos.y;
          cue.position.z = table.ballRadius;
        }
      }

      if (decision.calledPocket && matchState.requiresPocketCall) {
        rules.setCalledPocket(decision.calledPocket);
        matchState = rules.getState();
        matchPanel.updateMatchState(matchState);
      }

      // Keep AI visual state strictly isolated from human spin & sliderPower!
      aiVisualAimAngle = decision.aimAngle;
      aiVisualTipOffset = { ...decision.tipOffset };
      aiChargePower = 0;
      isAIAnimatingCue = true;

      matchPanel.setAIStatus(false, decision.description);
      showTemporaryBanner(`🤖 ${decision.description}`, 2200);
      refreshCueConstraint();
      markDirty();

      const animStart = performance.now();
      const animDuration = 460;

      const animatePullback = (now: number): void => {
        if (token !== aiSessionToken || !isAITurnNow()) {
          isAIAnimatingCue = false;
          aiChargePower = 0;
          return;
        }
        const t = Math.min(1, (now - animStart) / animDuration);
        const eased = 1 - (1 - t) * (1 - t);
        aiChargePower = decision.powerNormalized * eased;
        renderDirty = true;
        scheduleFrame();

        if (t < 1) {
          aiAnimRafId = requestAnimationFrame(animatePullback);
        } else {
          aiAnimRafId = null;
          performStrikeInternal(
            decision.powerNormalized,
            decision.aimAngle,
            decision.tipOffset,
            true
          );
        }
      };

      aiAnimRafId = requestAnimationFrame(animatePullback);
    }, profile.thinkingDelayMs);
  };

  // =========================================================================
  // Match Mode & Lab Mode Actions
  // =========================================================================
  const startNewMatch = (): void => {
    cancelPendingAITurn();
    const { balls, state } = rules.resetMatch(1);
    matchEngine.setBalls(balls);
    matchState = state;

    matchSession.aimAngle = 0;
    matchSession.aimLocked = false;
    matchSession.tipOffset = { a: 0, b: 0 };
    matchSession.sliderPower = 0.95;
    matchSession.wasMoving = false;
    matchSession.trails = new Map();
    matchSession.comparisonTrails = null;
    matchSession.preShotBallsSnapshot = matchEngine.cloneBalls();

    chargePower = 0;
    isCharging = false;
    draggingBallId = null;

    matchPanel.updateMatchState(matchState);
    matchPanel.setPower(matchSession.sliderPower, matchEngine.config.maxCueSpeed);
    if (appMode === 'match') {
      tipSelector.setTipOffset(matchSession.tipOffset);
    }
    syncControlStates();
    showTemporaryBanner(matchState.statusMessage, 2600);
    constraintDirty = true;
    refreshCueConstraint();
    markDirty();
  };

  const handleCallPocket = (pocketId: PocketId): void => {
    if (!isPocketCallActiveNow()) {
      return;
    }
    rules.setCalledPocket(pocketId);
    matchState = rules.getState();
    matchPanel.updateMatchState(matchState);
    syncControlStates();
    showTemporaryBanner(`已指定黑 8 目标袋口：${POCKET_NAMES[pocketId]}，可拉杆出杆！`, 1800);
    markDirty();
  };

  const loadScenario = (scenarioId: LabScenarioId): void => {
    activeScenario = getLabScenario(scenarioId);
    const balls = activeScenario.createBalls(table);
    labEngine.setBalls(balls);
    labInitialized = true;

    labSession.aimAngle = activeScenario.defaultAimAngle;
    labSession.aimLocked = false;
    labSession.tipOffset = { ...activeScenario.defaultTipOffset };
    labSession.sliderPower = activeScenario.defaultPower;
    labSession.wasMoving = false;
    labSession.trails = new Map();
    labSession.comparisonTrails = null;
    labSession.preShotBallsSnapshot = labEngine.cloneBalls();
    labSession.preShotAimAngle = labSession.aimAngle;

    chargePower = 0;
    isCharging = false;
    draggingBallId = null;
    lastShotSummary = `已载入：${activeScenario.title}`;
    bannerText = null;

    labPanel.setActiveScenario(activeScenario);
    labPanel.setPower(labSession.sliderPower, labEngine.config.maxCueSpeed);
    if (appMode === 'lab') {
      tipSelector.setTipOffset(labSession.tipOffset);
    }
    syncControlStates();
    constraintDirty = true;
    refreshCueConstraint();
    markDirty();
  };

  const replayLastShot = (): void => {
    if (appMode !== 'lab') {
      return;
    }
    if (!labSession.preShotBallsSnapshot) {
      loadScenario(activeScenario.id);
      return;
    }
    if (keepComparison && labSession.trails.size > 0) {
      labSession.comparisonTrails = cloneTrailMap(labSession.trails);
    }
    labSession.trails = new Map();
    labEngine.setBalls(labSession.preShotBallsSnapshot.map(cloneBallState));
    labSession.aimAngle = labSession.preShotAimAngle;
    labSession.wasMoving = false;
    chargePower = 0;
    isCharging = false;
    syncControlStates();
    lastShotSummary = labSession.comparisonTrails
      ? '已复位上一杆局面（琥珀色虚线为上杆对比轨迹）'
      : '已复位上一杆局面';
    constraintDirty = true;
    refreshCueConstraint();
    markDirty();
  };

  // =========================================================================
  // Mount Unified Game Hub Modal, Panels, TipSelector & Vertical Power Gauge
  // =========================================================================
  const gameHubModal = new GameHubModal({
    onSelectExperience: (entry) => {
      if (entry.status === 'playable') {
        showTemporaryBanner(`当前模式：${entry.title}`, 1800);
      } else {
        showTemporaryBanner(
          `${entry.title}（${entry.badge}）：已预留统一接入接口，将在独立子项目中上线`,
          3000
        );
      }
    },
  });
  gameHubBtn.addEventListener('click', () => gameHubModal.open());

  if (globalAudioBtn) {
    globalAudioBtn.addEventListener('click', () => {
      soundEngine.setMuted(!soundEngine.isMuted());
      syncGlobalAudioUi();
    });
  }

  const powerGauge = new PowerGaugeWidget(powerGaugeSlotEl, {
    onChargeChange: (power, charging) => {
      chargePower = power;
      isCharging = charging;
      if (charging) {
        const engine = activeEngine();
        if (appMode === 'lab') {
          labPanel.setPower(power, engine.config.maxCueSpeed);
        } else {
          matchPanel.setPower(power, engine.config.maxCueSpeed);
        }
      }
      markDirty();
    },
    onStrike: (power) => executeHumanStrike(power),
    onCancelCharge: () => {
      chargePower = 0;
      isCharging = false;
      const engine = activeEngine();
      const session = activeSession();
      if (appMode === 'lab') {
        labPanel.setPower(session.sliderPower, engine.config.maxCueSpeed);
      } else {
        matchPanel.setPower(session.sliderPower, engine.config.maxCueSpeed);
      }
      markDirty();
      showTemporaryBanner('已取消出杆', 900);
    },
    onToggleAimLock: () => {
      if (!canHumanAimNow()) {
        return;
      }
      setAimLock(!activeSession().aimLocked, true);
    },
    onFineTuneAngle: (deltaDeg) => {
      if (!canHumanAimNow() || isCharging) {
        return;
      }
      const session = activeSession();
      session.aimAngle = wrapAngleRad(session.aimAngle + degToRad(deltaDeg));
      constraintDirty = true;
      markDirty();
    },
  });

  const matchPanel = new MatchControlsPanel(
    { topBarEl: matchTopBarEl, sidebarEl: matchSidebarEl },
    matchEngine.config.maxCueSpeed,
    {
      onNewMatch: () => startNewMatch(),
      onCallPocket: (pocketId) => handleCallPocket(pocketId),
      onBreakFoulChoice: (choice) => applyBreakFoulChoice(choice, false),
      onBreakEightChoice: (choice) => applyBreakEightChoice(choice, false),
      onAimGuideChange: (mode) => {
        aimGuideMode = mode;
        labPanel.setAimGuideMode(mode);
        markDirty();
      },
      onToggleMatchTrails: (enabled) => {
        matchShowTrails = enabled;
        if (!enabled) {
          matchSession.trails = new Map();
        }
        renderDirty = true;
        scheduleFrame();
      },
      onSpinDeflectionModeChange: (realistic) => {
        applyMatchSpinDeflectionMode(realistic, true);
      },
      onOpponentModeChange: (mode) => {
        opponentMode = mode;
        cancelPendingAITurn();
        matchPanel.setOpponentConfig(opponentMode, aiDifficulty);
        syncControlStates();
        showTemporaryBanner(
          mode === 'pve'
            ? `已切换为单人人机对战（${AI_DIFFICULTY_PROFILES[aiDifficulty].label}）`
            : '已切换为本地双人对战',
          2000
        );
        if (mode === 'pve') {
          maybeScheduleAITurn();
        }
        markDirty();
      },
      onAIDifficultyChange: (difficulty) => {
        aiDifficulty = difficulty;
        matchPanel.setOpponentConfig(opponentMode, aiDifficulty);
        showTemporaryBanner(
          `AI 难度已调整为：${AI_DIFFICULTY_PROFILES[difficulty].label}`,
          1800
        );
        if (isAITurnNow() && !isAIAnimatingCue) {
          maybeScheduleAITurn();
        }
      },
      onToggleMute: (muted) => {
        soundEngine.setMuted(muted);
        syncGlobalAudioUi();
      },
      onVolumeChange: (vol) => {
        soundEngine.setVolume(vol);
        syncGlobalAudioUi();
      },
      onStrikeWithPower: (p) => executeHumanStrike(p, true),
      onPowerPreviewChange: (p) => {
        matchSession.sliderPower = p;
        syncControlStates();
        markDirty();
      },
    }
  );

  const labPanel = new LabControlsPanel(
    { topBarEl: labTopBarEl, sidebarEl: labSidebarEl },
    labEngine.config,
    {
      onSelectScenario: (id) => loadScenario(id),
      onAimGuideChange: (mode) => {
        aimGuideMode = mode;
        matchPanel.setAimGuideMode(mode);
        markDirty();
      },
      onToggleTrails: (enabled) => {
        labShowTrails = enabled;
        renderDirty = true;
        scheduleFrame();
      },
      onToggleKeepComparison: (enabled) => {
        keepComparison = enabled;
        if (!enabled) {
          labSession.comparisonTrails = null;
        }
        renderDirty = true;
        scheduleFrame();
      },
      onClearComparison: () => {
        labSession.comparisonTrails = null;
        renderDirty = true;
        scheduleFrame();
      },
      onToggleMoveBalls: (enabled) => {
        moveBallsMode = enabled;
        powerGauge.cancelExternal();
        chargePower = 0;
        isCharging = false;
        labPanel.setMoveBallsMode(enabled);
        syncControlStates();
        if (enabled) {
          showTemporaryBanner('自由摆球模式：拖动任意球摆放（M 退出）', 2200);
        } else {
          bannerText = null;
        }
        renderDirty = true;
        scheduleFrame();
      },
      onReplayLastShot: () => replayLastShot(),
      onResetScenario: () => loadScenario(activeScenario.id),
      onStrikeWithPower: (p) => executeHumanStrike(p, true),
      onPowerPreviewChange: (p) => {
        labSession.sliderPower = p;
        syncControlStates();
        markDirty();
      },
      onPhysicsConfigChange: (patch: Partial<PhysicsConfig>) => {
        // Strictly isolate lab parameter tuning to labEngine (never corrupts matchEngine!)
        Object.assign(labEngine.config, patch);
        labPanel.setPower(labSession.sliderPower, labEngine.config.maxCueSpeed);
        syncControlStates();
        constraintDirty = true;
        markDirty();
      },
      onResetPhysicsConfig: () => {
        Object.assign(labEngine.config, DEFAULT_PHYSICS_CONFIG);
        labPanel.setPhysicsConfig(labEngine.config);
        labPanel.setPower(labSession.sliderPower, labEngine.config.maxCueSpeed);
        syncControlStates();
        constraintDirty = true;
        markDirty();
        showTemporaryBanner('已恢复实验室默认物理参数', 1600);
      },
    }
  );

  const tipHostEl = document.createElement('div');
  matchPanel.tipMountEl.append(tipHostEl);
  const tipSelector = new TipSelectorWidget(tipHostEl, {
    onChange: (offset) => {
      if (appMode === 'match' && isAITurnNow()) {
        return;
      }
      const session = activeSession();
      session.tipOffset = { ...offset };
      constraintDirty = true;
      refreshCueConstraint();
      markDirty();
    },
    onSpinModeChange: (realistic) => {
      if (appMode === 'match') {
        applyMatchSpinDeflectionMode(realistic, true);
      }
    },
  });

  // =========================================================================
  // Dual-Mode Switching (Match <-> Physics Lab) with Full Isolation (P0-3)
  // =========================================================================
  const switchMode = (nextMode: AppMode): void => {
    if (nextMode === appMode) {
      return;
    }

    // Pause AI scheduling when leaving Match; matchEngine retains its moving balls & activeShotEvents!
    if (appMode === 'match') {
      cancelPendingAITurn();
    }
    powerGauge.cancelExternal();

    activePocketEffects = [];
    appMode = nextMode;
    isCharging = false;
    chargePower = 0;
    draggingBallId = null;
    moveBallsMode = false;
    labPanel.setMoveBallsMode(false);
    bannerText = null;
    cachedTrajectoryPreview = null;

    const isMatch = appMode === 'match';
    modeBtnMatch.classList.toggle('is-active', isMatch);
    modeBtnMatch.setAttribute('aria-selected', isMatch ? 'true' : 'false');
    modeBtnLab.classList.toggle('is-active', !isMatch);
    modeBtnLab.setAttribute('aria-selected', !isMatch ? 'true' : 'false');

    matchTopBarEl.hidden = !isMatch;
    matchSidebarEl.hidden = !isMatch;
    labTopBarEl.hidden = isMatch;
    labSidebarEl.hidden = isMatch;
    stageHintsEl.innerHTML = isMatch ? MATCH_HINTS_HTML : LAB_HINTS_HTML;

    if (isMatch) {
      matchPanel.tipMountEl.append(tipHostEl);
      matchPanel.updateMatchState(matchState);
      matchPanel.setPower(matchSession.sliderPower, matchEngine.config.maxCueSpeed);
      matchPanel.setAimGuideMode(aimGuideMode);
      tipSelector.setTipOffset(matchSession.tipOffset);
      tipSelector.setSpinMode(matchRealisticSpinMode, true);
      // If match balls were still rolling when we left, tick() will seamlessly finish & evaluate them!
      if (matchEngine.isAtRest() && !matchSession.wasMoving) {
        maybeScheduleAITurn();
      }
    } else {
      labPanel.tipMountEl.append(tipHostEl);
      tipSelector.setSpinMode(true, false);
      if (!labInitialized) {
        loadScenario(activeScenario.id);
      } else {
        labPanel.setPower(labSession.sliderPower, labEngine.config.maxCueSpeed);
        labPanel.setAimGuideMode(aimGuideMode);
        tipSelector.setTipOffset(labSession.tipOffset);
      }
    }

    syncControlStates();
    constraintDirty = true;
    refreshCueConstraint();
    markDirty();
  };

  modeBtnMatch.addEventListener('click', () => switchMode('match'));
  modeBtnLab.addEventListener('click', () => switchMode('lab'));

  // =========================================================================
  // Table Canvas Input Controller (Tencent-Style Aim -> Click Lock -> Spin -> Pull)
  // =========================================================================
  const inputController = new TableInputController(canvas, table, {
    getViewport: () => viewport,
    getBalls: () => activeEngine().getBalls(),
    getAimAngle: () => activeSession().aimAngle,
    canShoot: canHumanStrikeNow,
    canAim: canHumanAimNow,
    isMoveBallsMode: () => appMode === 'lab' && moveBallsMode,
    isAimLocked: () => activeSession().aimLocked,
    onAimLockChange: (locked) => setAimLock(locked, true),
    allowCanvasDragCharge: () => false,
    isCueBallInHand: isCueBallInHandNow,
    constrainCueBallPosition: constrainCueBallForMatch,
    getGeometry: () => activeEngine().geometry,
    isPocketCallActive: isPocketCallActiveNow,
    onSelectPocket: (pocketId) => handleCallPocket(pocketId),
    onAimAngleChange: (angleRad) => {
      activeSession().aimAngle = angleRad;
      constraintDirty = true;
      markDirty();
    },
    onChargeChange: (power, charging) => {
      chargePower = power;
      isCharging = charging;
      markDirty();
    },
    onStrike: (power) => executeHumanStrike(power),
    onMoveBall: (ballId, x, y) => {
      const engine = activeEngine();
      const session = activeSession();
      const ball = engine.getBallById(ballId);
      if (!ball || ball.pocketed) {
        return;
      }
      ball.position.x = x;
      ball.position.y = y;
      ball.position.z = table.ballRadius;
      ball.velocity = { x: 0, y: 0, z: 0 };
      ball.angularVelocity = { x: 0, y: 0, z: 0 };
      ball.motionMode = 'stationary';
      if (appMode === 'lab') {
        session.trails = new Map();
        session.preShotBallsSnapshot = engine.cloneBalls();
      }
      constraintDirty = true;
      markDirty();
    },
    onDragBallStateChange: (ballId) => {
      draggingBallId = ballId;
      if (ballId === null) {
        constraintDirty = true;
      }
      markDirty();
    },
    onCancelCharge: () => {
      chargePower = 0;
      isCharging = false;
      markDirty();
      showTemporaryBanner('已取消出杆', 900);
    },
  });

  const onKeyDown = (e: KeyboardEvent): void => {
    const tag = (e.target as HTMLElement | null)?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
      return;
    }
    if (e.code === 'Space') {
      e.preventDefault();
      if (canHumanStrikeNow() && !isCharging) {
        executeHumanStrike(activeSession().sliderPower);
      } else if (isPocketCallActiveNow() && matchState.calledPocket === null) {
        showTemporaryBanner('请先点击球桌袋口或在右侧指定黑 8 目标袋口！', 2200);
      }
    } else if (appMode === 'lab' && (e.key === 'r' || e.key === 'R')) {
      e.preventDefault();
      replayLastShot();
    } else if (appMode === 'lab' && (e.key === 'm' || e.key === 'M')) {
      e.preventDefault();
      moveBallsMode = !moveBallsMode;
      labPanel.setMoveBallsMode(moveBallsMode);
      syncControlStates();
      if (moveBallsMode) {
        showTemporaryBanner('自由摆球模式：拖动任意球摆放（M 退出）', 2200);
      } else {
        bannerText = null;
      }
      renderDirty = true;
      scheduleFrame();
    }
  };
  window.addEventListener('keydown', onKeyDown);

  const resizeCanvas = (): void => {
    const rect = canvasWrapEl.getBoundingClientRect();
    const cssW = Math.max(280, Math.floor(rect.width));
    const cssH = Math.max(220, Math.floor(rect.height));
    const dpr = Math.min(window.devicePixelRatio || 1, 2);

    canvas.style.width = `${cssW}px`;
    canvas.style.height = `${cssH}px`;
    canvas.width = Math.round(cssW * dpr);
    canvas.height = Math.round(cssH * dpr);

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    viewport = computeTableViewport(cssW, cssH, table, 28);
    renderDirty = true;
    scheduleFrame();
  };

  // =========================================================================
  // On-Demand 120Hz Physics & Dirty-Flagged Render Loop (Zero Idle Spin: P2-5)
  // =========================================================================
  const tick = (now: number): void => {
    rafId = null;
    // Fix P2-1: Non-negative frameDt guard against Safari/WebKit first-frame timestamp skew
    const frameDt = Math.max(0, Math.min((now - lastFrameTime) / 1000, 0.05));
    lastFrameTime = now;

    const engine = activeEngine();
    const session = activeSession();

    const isMoving = !engine.isAtRest();
    if (isMoving) {
      accumulator += frameDt;
      while (accumulator >= fixedDt) {
        engine.step(fixedDt);
        recordTrailsForEngine(appMode);
        accumulator -= fixedDt;
        if (engine.isAtRest()) {
          accumulator = 0;
          break;
        }
      }
      renderDirty = true;
    } else {
      accumulator = 0;
    }

    // Transition from moving -> at rest
    if (session.wasMoving && engine.isAtRest()) {
      session.wasMoving = false;
      const log = engine.getCurrentShotLog();

      if (appMode === 'match') {
        if (log) {
          matchState = rules.evaluateShot(log, matchEngine.getBalls(), {
            cueStartPos: matchSession.preShotCuePos,
            ballsBeforeShot: matchSession.preShotBallsSnapshot ?? undefined,
          });
          if (
            matchEngine.getCueBall()?.pocketed &&
            matchState.phase !== 'game-over'
          ) {
            respotCueBallForMatch();
          }
          if (matchState.phase === 'playing' && matchState.turnCount === 2) {
            matchSession.sliderPower = 0.55;
            matchPanel.setPower(matchSession.sliderPower, matchEngine.config.maxCueSpeed);
          }

          // Auto-reset spin to center & unlock aim after every shot in Match mode (Fixes P0-4!)
          matchSession.tipOffset = { a: 0, b: 0 };
          matchSession.aimLocked = false;
          tipSelector.setTipOffset(matchSession.tipOffset);

          matchPanel.updateMatchState(matchState);
          if (matchState.currentPlayer === 1) {
            matchPanel.setAIStatus(false, null);
          }
          showTemporaryBanner(matchState.statusMessage, 3200);
          maybeScheduleAITurn();
        }
      } else {
        if (log) {
          lastShotSummary = formatShotSummary(log);
        }
        const cue = labEngine.getCueBall();
        if (cue && cue.pocketed) {
          cue.pocketed = false;
          cue.pocketId = null;
          cue.position = { x: table.headStringX, y: 0, z: table.ballRadius };
          cue.velocity = { x: 0, y: 0, z: 0 };
          cue.angularVelocity = { x: 0, y: 0, z: 0 };
          cue.motionMode = 'stationary';
          showTemporaryBanner('白球落袋（洗袋）— 沙盒已自动重置白球至开球线', 2600);
        }
      }

      syncControlStates();
      constraintDirty = true;
      markDirty();
    }

    if (constraintDirty && engine.isAtRest()) {
      refreshCueConstraint();
      markDirty();
    }

    if (bannerText && now > bannerExpireAt) {
      bannerText = null;
      renderDirty = true;
    }

    const cueBall = engine.getCueBall() ?? null;
    const humanCanAim = canHumanAimNow();
    const humanCanStrike = canHumanStrikeNow();
    const canShowCue =
      humanCanAim || (isAIAnimatingCue && engine.isAtRest() && cueBall !== null && !cueBall.pocketed);
    const labMoveActive = appMode === 'lab' && moveBallsMode;
    const displayAimAngle = isAIAnimatingCue ? aiVisualAimAngle : session.aimAngle;
    const displayTipOffset = isAIAnimatingCue ? aiVisualTipOffset : session.tipOffset;
    const displayChargePower = isAIAnimatingCue ? aiChargePower : isCharging ? chargePower : 0;

    let aimPreview = null;
    if (renderDirty || telemetryDirty || previewDirty) {
      const effectiveStandardAimAngle = computeEffectiveAimAngle(
        displayAimAngle,
        cachedConstraint ? cachedConstraint.clampedTipOffset : displayTipOffset,
        engine.config
      );
      aimPreview =
        canShowCue && cueBall && !cueBall.pocketed && !labMoveActive
          ? computeAimPreview(
              cueBall,
              engine.getBalls(),
              effectiveStandardAimAngle,
              engine.geometry,
              table.ballRadius
            )
          : null;
    }

    // Recompute 480Hz real-physics spin trajectory preview (throttled 28ms on rapid sweeps)
    let previewPendingThrottle = false;
    if (
      previewDirty &&
      aimGuideMode === 'pro-tangent' &&
      humanCanAim &&
      !labMoveActive &&
      cueBall &&
      !cueBall.pocketed
    ) {
      if (now - lastPreviewComputeAt >= 28) {
        lastPreviewComputeAt = now;
        previewDirty = false;
        // Fix P1-2:
        // 1) While pointer is still inside the top cancel band (< 2.5%), keep showing the
        //    existing aiming trajectory smoothly instead of collapsing it to a 5cm stub!
        // 2) Once dragged past the cancel band, track exact live chargePower.
        // 3) When idle, faithfully follow session.sliderPower (>= 12%) so sliding the sidebar
        //    power slider down to 18% or 35% updates the live preview cleanly!
        const activelyPulled = isCharging && chargePower >= POWER_GAUGE_CANCEL_THRESHOLD;
        const effectivePower = activelyPulled
          ? chargePower
          : Math.max(0.12, session.sliderPower);
        cachedTrajectoryPreview = simulateShotTrajectoryPreview(
          engine.getBalls(),
          {
            aimAngle: session.aimAngle,
            cueSpeed: effectivePower * engine.config.maxCueSpeed,
            tipOffset: session.tipOffset,
            enforceConstraints: true,
            allowMiscue: false,
          },
          table,
          engine.config
        );
        renderDirty = true;
      } else {
        previewPendingThrottle = true;
      }
    } else if (aimGuideMode !== 'pro-tangent' || !humanCanAim || labMoveActive) {
      cachedTrajectoryPreview = null;
      previewDirty = false;
    }

    // Advance active visual pocket-drop animations
    let renderedPocketEffects: PocketDropEffect[] = [];
    if (activePocketEffects.length > 0) {
      const remaining: ActivePocketEffect[] = [];
      for (const fx of activePocketEffects) {
        const progress = (now - fx.startedAt) / POCKET_EFFECT_DURATION_MS;
        if (progress < 1) {
          remaining.push(fx);
          renderedPocketEffects.push({
            ballId: fx.ballId,
            group: fx.group,
            pocketId: fx.pocketId,
            entrySpeed: fx.entrySpeed,
            startX: fx.startX,
            startY: fx.startY,
            pocketX: fx.pocketX,
            pocketY: fx.pocketY,
            progress: Math.max(0, progress),
          });
        }
      }
      activePocketEffects = remaining;
      renderDirty = true;
    }

    if (renderDirty) {
      const displayedBanner =
        bannerText ??
        (labMoveActive
          ? '自由摆球模式 · 拖动任意球至台面位置（按 M 退出）'
          : isPocketCallActiveNow() && matchState.calledPocket === null
            ? `${formatPlayerLabel(matchState.currentPlayer)} 请先瞄准确认路线，再点击目标袋口为黑 8 指袋`
            : isCueBallInHandNow() && !session.aimLocked
              ? '自由球：可先拖动白球摆位，再单击台面锁定角度出杆'
              : null);

      renderer.render(ctx, viewport, {
        balls: engine.getBalls(),
        aimAngle: displayAimAngle,
        aimLocked: !isAIAnimatingCue && session.aimLocked,
        canStrike: isAIAnimatingCue ? true : humanCanStrike,
        chargePower: displayChargePower,
        isCharging: isAIAnimatingCue ? aiChargePower > 0 : isCharging,
        canShoot: canShowCue,
        moveBallsMode: labMoveActive,
        draggingBallId,
        tipOffset: cachedConstraint ? cachedConstraint.clampedTipOffset : displayTipOffset,
        cueConstraint: cachedConstraint,
        aimGuideMode,
        aimPreview,
        trajectoryPreview: cachedTrajectoryPreview,
        showTrails: appMode === 'lab' ? labShowTrails : matchShowTrails,
        subtleTrails: appMode === 'match',
        showTangentLabel: appMode === 'lab',
        currentTrails: session.trails,
        comparisonTrails: appMode === 'lab' ? session.comparisonTrails : null,
        pocketEffects: renderedPocketEffects,
        bannerText: displayedBanner,
        ballInHandZone: isCueBallInHandNow() ? matchState.ballInHand : 'none',
        pocketCallActive: isPocketCallActiveNow(),
        calledPocket: matchState.calledPocket,
      });
      renderDirty = false;
    }

    if (
      appMode === 'lab' &&
      (telemetryDirty || (isMoving && now - lastTelemetryUpdate >= 65))
    ) {
      lastTelemetryUpdate = now;
      telemetryDirty = false;
      const balls = labEngine.getBalls();
      const pocketedBallCount = balls.filter((b) => b.pocketed).length;
      labPanel.updateTelemetry({
        cueBall,
        activeBallCount: balls.length - pocketedBallCount,
        pocketedBallCount,
        totalEnergyJ: labEngine.computeTotalKineticEnergy(),
        elevationDeg: cachedConstraint?.minElevationDeg ?? 0,
        obstructionReason: cachedConstraint?.obstructionReason ?? 'none',
        aimAngleDeg: ((radToDeg(labSession.aimAngle) % 360) + 360) % 360,
        cutAngleDeg: aimPreview?.cutAngleDeg ?? null,
        lastShotSummary,
      });
    } else if (appMode === 'match') {
      telemetryDirty = false;
    }

    // Only keep rAF alive when simulation, pocket FX, throttle, or animation needs another frame
    if (
      !engine.isAtRest() ||
      session.wasMoving ||
      renderDirty ||
      previewPendingThrottle ||
      activePocketEffects.length > 0 ||
      isAIAnimatingCue
    ) {
      rafId = requestAnimationFrame(tick);
    }
  };

  const resizeObserver = new ResizeObserver(resizeCanvas);
  resizeObserver.observe(canvasWrapEl);
  resizeCanvas();

  // Initialize Match Mode cleanly after all controllers & tick() are ready
  syncGlobalAudioUi();
  applyMatchSpinDeflectionMode(matchRealisticSpinMode, false);
  matchPanel.setOpponentConfig(opponentMode, aiDifficulty);
  matchPanel.setShowTrails(matchShowTrails);
  matchPanel.setAimGuideMode(aimGuideMode);
  labPanel.setAimGuideMode(aimGuideMode);
  startNewMatch();

  (window as unknown as Record<string, unknown>).__billiardsApp = {
    get engine() {
      return activeEngine();
    },
    matchEngine,
    labEngine,
    rules,
    soundEngine,
    switchMode,
    startNewMatch,
    loadScenario,
    replayLastShot,
    executeHumanStrike,
    setAimLock: (locked: boolean) => setAimLock(locked, false),
    openGameHub: () => gameHubModal.open(),
    createBall,
    getState: () => {
      const session = activeSession();
      return {
        mode: appMode,
        opponentMode,
        aiDifficulty,
        matchState: rules.getState(),
        scenario: activeScenario.id,
        aimAngleDeg: radToDeg(session.aimAngle),
        aimLocked: session.aimLocked,
        requestedTipOffset: session.tipOffset,
        sliderPower: session.sliderPower,
        canAim: canHumanAimNow(),
        canStrike: canHumanStrikeNow(),
        constraint: cachedConstraint,
      };
    },
  };

  scheduleFrame();

  if (import.meta.hot) {
    import.meta.hot.dispose(() => {
      cancelPendingAITurn();
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
      }
      if (bannerTimeoutId !== null) {
        window.clearTimeout(bannerTimeoutId);
      }
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('pointerdown', onFirstGestureUnlock);
      window.removeEventListener('keydown', onFirstGestureUnlock);
      resizeObserver.disconnect();
      inputController.destroy();
      powerGauge.destroy();
      tipSelector.destroy();
      labPanel.destroy();
      matchPanel.destroy();
      gameHubModal.destroy();
      soundEngine.destroy();
    });
  }
}

bootstrap();
