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
  createBall,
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
  TableViewport,
} from './renderer/types.js';
import { Chinese8BallRules } from './rules/chinese8Ball.js';
import type { MatchStateSummary } from './rules/types.js';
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
import { TipSelectorWidget } from './ui/tipSelector.js';

type AppMode = 'match' | 'lab';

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
  <span><strong>Shift / 滚轮 / ←→</strong> 微调角度</span>
  <span><strong>左键向后拉</strong> 蓄力出杆</span>
  <span><strong>右键 / Esc</strong> 取消</span>
  <span><strong>拖动白球</strong> 自由球摆位</span>
  <span><strong>点击袋口</strong> 黑 8 指袋</span>
  <span><strong>Space</strong> 出杆</span>
`;

const LAB_HINTS_HTML = `
  <span><strong>鼠标</strong> 瞄准</span>
  <span><strong>Shift / 滚轮 / ←→</strong> 微调角度</span>
  <span><strong>左键向后拉</strong> 蓄力出杆</span>
  <span><strong>右键 / Esc</strong> 取消</span>
  <span><strong>R</strong> 重打对比</span>
  <span><strong>M / Alt+拖</strong> 自由摆球</span>
  <span><strong>Space</strong> 按力度条出杆</span>
`;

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

function bootstrap(): void {
  const canvas = document.getElementById('table-canvas') as HTMLCanvasElement | null;
  const stageEl = document.getElementById('table-stage');
  const stageHintsEl = document.getElementById('stage-hints');
  const matchTopBarEl = document.getElementById('match-top-bar');
  const labTopBarEl = document.getElementById('lab-top-bar');
  const matchSidebarEl = document.getElementById('match-sidebar');
  const labSidebarEl = document.getElementById('lab-sidebar');
  const modeBtnMatch = document.getElementById('mode-btn-match') as HTMLButtonElement | null;
  const modeBtnLab = document.getElementById('mode-btn-lab') as HTMLButtonElement | null;
  const gameHubBtn = document.getElementById('game-hub-btn') as HTMLButtonElement | null;

  if (
    !canvas ||
    !stageEl ||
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

  const table = CHINESE_8_BALL_TABLE;
  const engine = new BilliardPhysicsEngine(table);
  const renderer = new TableRenderer2D(table, engine.geometry);
  const rules = new Chinese8BallRules(table);
  const soundEngine = new BilliardSoundEngine();

  engine.setEventListener((event) => {
    soundEngine.playShotEvent(event);
  });

  const unlockAudio = (): void => {
    soundEngine.unlock();
  };
  window.addEventListener('pointerdown', unlockAudio, { passive: true });
  window.addEventListener('keydown', unlockAudio, { passive: true });

  // =========================================================================
  // Application State (Dual Mode: Match PvE/PvP + Physics Lab)
  // =========================================================================
  let appMode: AppMode = 'match';
  let matchState: MatchStateSummary = rules.getState();
  let opponentMode: MatchOpponentMode = 'pve';
  let aiDifficulty: AIDifficulty = 'medium';
  let aiTimerId: number | null = null;
  let aiAnimRafId: number | null = null;
  let aiSessionToken = 0;
  let isAIAnimatingCue = false;

  let savedMatchBalls: BallState[] | null = null;
  let savedLabBalls: BallState[] | null = null;

  let activeScenario: LabScenario = getLabScenario('straight-spin');
  let aimAngle = 0;
  let requestedTipOffset: TipOffsetNormalized = { a: 0, b: 0 };
  let sliderPower = 0.88;
  let chargePower = 0;
  let isCharging = false;
  let moveBallsMode = false;
  let draggingBallId: number | null = null;
  // Default to full real-physics long spin trajectories so players see follow/draw/English clearly!
  let aimGuideMode: AimGuideMode = 'pro-tangent';
  let showTrails = true;
  let matchShowTrails = true;
  let keepComparison = true;

  let currentTrails: BallTrailMap = new Map();
  let comparisonTrails: BallTrailMap | null = null;
  let preShotBallsSnapshot: BallState[] | null = null;
  let preShotCuePos: { x: number; y: number } = { x: table.headStringX, y: 0 };
  let preShotAimAngle = 0;
  let lastShotSummary = '就绪：向后拉杆或点击「出杆击球」开始测试';
  let bannerText: string | null = null;
  let bannerExpireAt = 0;

  let wasMoving = false;
  let constraintDirty = true;
  let previewDirty = true;
  let renderDirty = true;
  let telemetryDirty = true;
  let cachedConstraint: CueConstraintResult | null = null;
  let cachedTrajectoryPreview: ShotTrajectoryPreview | null = null;
  let lastPreviewComputeAt = 0;
  let viewport: TableViewport = computeTableViewport(960, 520, table, 40);

  const markDirty = (includePreview = true): void => {
    renderDirty = true;
    telemetryDirty = true;
    if (includePreview) {
      previewDirty = true;
    }
  };

  const showTemporaryBanner = (text: string, durationMs = 2400): void => {
    bannerText = text;
    bannerExpireAt = performance.now() + durationMs;
    renderDirty = true;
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
    chargePower = 0;
    isCharging = false;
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
    if (appMode !== 'match' || !engine.isAtRest() || isAITurnNow()) {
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
      engine.isAtRest() &&
      matchState.phase === 'playing' &&
      matchState.requiresPocketCall
    );
  };

  const canHumanShootNow = (): boolean => {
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
      if (matchState.requiresPocketCall && matchState.calledPocket === null) {
        return false;
      }
    }
    return true;
  };

  const constrainCueBallForMatch = (x: number, y: number): { x: number; y: number } => {
    const R = table.ballRadius;
    const clampedX =
      matchState.ballInHand === 'behind-head-string'
        ? Math.min(x, table.headStringX)
        : x;
    const pos = clampBallPositionOnTable(clampedX, y, 0, engine.getBalls(), table);
    if (matchState.ballInHand === 'behind-head-string' && pos.x > table.headStringX) {
      pos.x = Math.min(table.headStringX, -table.length / 2 + R + 0.05);
    }
    return pos;
  };

  const respotCueBallForMatch = (): void => {
    const cue = engine.getCueBall();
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

  const recordTrailsForCurrentPositions = (): void => {
    const shouldRecord = appMode === 'lab' ? showTrails : matchShowTrails;
    if (!shouldRecord) {
      return;
    }
    for (const ball of engine.getBalls()) {
      if (ball.pocketed) {
        continue;
      }
      let list = currentTrails.get(ball.id);
      if (!list) {
        list = [{ x: ball.position.x, y: ball.position.y, mode: ball.motionMode }];
        currentTrails.set(ball.id, list);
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
    const cue = engine.getCueBall();
    if (!cue || cue.pocketed || !engine.isAtRest()) {
      cachedConstraint = null;
      return null;
    }
    cachedConstraint = engine.evaluateCue(aimAngle, requestedTipOffset);
    tipSelector.setConstraint(cachedConstraint);
    constraintDirty = false;
    return cachedConstraint;
  };

  const syncShootStateToPanels = (): void => {
    const restingWithCue =
      engine.isAtRest() && engine.getCueBall()?.pocketed === false;
    labPanel.setCanShoot(restingWithCue);
    matchPanel.setCanShoot(restingWithCue && !isAITurnNow());
  };

  // =========================================================================
  // Core Strike Execution (Human or AI)
  // =========================================================================
  const performStrikeInternal = (
    powerNormalized: number,
    customAimAngle: number,
    customTipOffset: TipOffsetNormalized,
    isAI = false
  ): void => {
    const cueBefore = engine.getCueBall();
    if (!cueBefore || cueBefore.pocketed || !engine.isAtRest()) {
      return;
    }

    if (!isAI) {
      soundEngine.unlock();
    }

    const clampedPower = Math.max(0.02, Math.min(1, powerNormalized));
    sliderPower = clampedPower;
    labPanel.setPower(sliderPower, engine.config.maxCueSpeed);
    matchPanel.setPower(sliderPower, engine.config.maxCueSpeed);

    if (appMode === 'lab' && keepComparison && currentTrails.size > 0) {
      comparisonTrails = cloneTrailMap(currentTrails);
    }

    preShotCuePos = { x: cueBefore.position.x, y: cueBefore.position.y };
    preShotBallsSnapshot = engine.cloneBalls();
    preShotAimAngle = customAimAngle;
    currentTrails = new Map();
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
    wasMoving = true;
    labPanel.setCanShoot(false);
    matchPanel.setCanShoot(false);
    recordTrailsForCurrentPositions();
    markDirty(false);

    if (
      !isAI &&
      outcome.constraints.wasClamped &&
      outcome.constraints.obstructionReason !== 'none' &&
      outcome.constraints.minPlayableB >= 0
    ) {
      showTemporaryBanner(
        `贴库/障碍自动约束至高杆区 (抬杆 φ = ${outcome.elevationDeg.toFixed(1)}°)`,
        1800
      );
    }
  };

  const executeHumanStrike = (powerNormalized: number): void => {
    if (!canHumanShootNow()) {
      if (isPocketCallActiveNow() && matchState.calledPocket === null) {
        showTemporaryBanner('请先点击球桌袋口或在右侧面板指定黑 8 目标袋口！', 2200);
      }
      return;
    }
    performStrikeInternal(powerNormalized, aimAngle, requestedTipOffset, false);
  };

  // =========================================================================
  // AI Turn Orchestration (Phase 4)
  // =========================================================================
  const applyBreakFoulChoice = (choice: import('./rules/types.js').BreakFoulChoice): void => {
    const res = rules.resolveBreakFoulChoice(choice);
    matchState = res.state;
    if (res.action === 'rerack') {
      engine.setBalls(rules.createInitialRack());
      aimAngle = 0;
      sliderPower = 0.88;
      currentTrails = new Map();
      matchPanel.setPower(sliderPower, engine.config.maxCueSpeed);
    }
    matchPanel.updateMatchState(matchState);
    syncShootStateToPanels();
    showTemporaryBanner(matchState.statusMessage, 2600);
    constraintDirty = true;
    markDirty();
    maybeScheduleAITurn();
  };

  const applyBreakEightChoice = (
    choice: import('./rules/types.js').BreakEightChoice
  ): void => {
    const res = rules.resolveBreakEightChoice(choice);
    matchState = res.state;
    if (res.action === 'rerack') {
      engine.setBalls(rules.createInitialRack());
      aimAngle = 0;
      sliderPower = 0.88;
      currentTrails = new Map();
      matchPanel.setPower(sliderPower, engine.config.maxCueSpeed);
    } else {
      const spot = rules.computeSpotPosition(engine.getBalls());
      const eight = engine.getBallById(8);
      if (eight) {
        eight.pocketed = false;
        eight.pocketId = null;
        eight.position = { x: spot.x, y: spot.y, z: table.ballRadius };
        eight.velocity = { x: 0, y: 0, z: 0 };
        eight.angularVelocity = { x: 0, y: 0, z: 0 };
        eight.motionMode = 'stationary';
      }
      if (engine.getCueBall()?.pocketed) {
        respotCueBallForMatch();
      }
    }
    matchPanel.updateMatchState(matchState);
    syncShootStateToPanels();
    showTemporaryBanner(matchState.statusMessage, 2600);
    constraintDirty = true;
    markDirty();
    maybeScheduleAITurn();
  };

  const maybeScheduleAITurn = (): void => {
    if (!isAITurnNow() || !engine.isAtRest()) {
      return;
    }

    cancelPendingAITurn();
    const token = aiSessionToken;
    const profile = AI_DIFFICULTY_PROFILES[aiDifficulty];
    matchPanel.setAIStatus(true, null);
    syncShootStateToPanels();

    if (matchState.phase === 'break-foul-choice') {
      aiTimerId = window.setTimeout(() => {
        if (token !== aiSessionToken || !isAITurnNow()) return;
        const choice = decideBreakFoulForAI(matchState, aiDifficulty);
        matchPanel.setAIStatus(false, `${profile.label} 已决定处理方式`);
        applyBreakFoulChoice(choice);
      }, 650);
      return;
    }

    if (matchState.phase === 'break-eight-choice') {
      aiTimerId = window.setTimeout(() => {
        if (token !== aiSessionToken || !isAITurnNow()) return;
        const choice = decideBreakEightForAI(matchState, aiDifficulty);
        matchPanel.setAIStatus(false, `${profile.label} 已决定黑 8 处理方式`);
        applyBreakEightChoice(choice);
      }, 650);
      return;
    }

    aiTimerId = window.setTimeout(() => {
      if (token !== aiSessionToken || !isAITurnNow() || !engine.isAtRest()) {
        return;
      }

      const decision = computeAIShot(
        engine.getBalls(),
        matchState,
        table,
        engine.geometry,
        engine.config,
        aiDifficulty
      );

      if (decision.placement && matchState.ballInHand !== 'none') {
        const cue = engine.getCueBall();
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

      // Show AI's planned aim angle, tip spin, and commentary while smoothly drawing the cue back
      aimAngle = decision.aimAngle;
      requestedTipOffset = { ...decision.tipOffset };
      tipSelector.setTipOffset(requestedTipOffset);
      refreshCueConstraint();
      matchPanel.setAIStatus(false, decision.description);
      showTemporaryBanner(`🤖 ${decision.description}`, 2200);
      markDirty();

      // Smooth 460 ms cue-pullback animation before firing
      isAIAnimatingCue = true;
      const animStart = performance.now();
      const animDuration = 460;

      const animatePullback = (now: number): void => {
        if (token !== aiSessionToken || !isAITurnNow()) {
          isAIAnimatingCue = false;
          return;
        }
        const t = Math.min(1, (now - animStart) / animDuration);
        const eased = 1 - (1 - t) * (1 - t);
        chargePower = decision.powerNormalized * eased;
        isCharging = true;
        matchPanel.setPower(chargePower, engine.config.maxCueSpeed);
        renderDirty = true;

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
    engine.setBalls(balls);
    matchState = state;
    savedMatchBalls = null;

    aimAngle = 0;
    requestedTipOffset = { a: 0, b: 0 };
    sliderPower = 0.88;
    chargePower = 0;
    isCharging = false;
    wasMoving = false;
    draggingBallId = null;
    currentTrails = new Map();
    comparisonTrails = null;
    preShotBallsSnapshot = engine.cloneBalls();

    matchPanel.updateMatchState(matchState);
    matchPanel.setPower(sliderPower, engine.config.maxCueSpeed);
    tipSelector.setTipOffset(requestedTipOffset);
    syncShootStateToPanels();
    showTemporaryBanner(matchState.statusMessage, 2800);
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
    showTemporaryBanner(`已指定黑 8 目标袋口：${POCKET_NAMES[pocketId]}`, 1800);
    markDirty();
  };

  const loadScenario = (scenarioId: LabScenarioId): void => {
    cancelPendingAITurn();
    activeScenario = getLabScenario(scenarioId);
    const balls = activeScenario.createBalls(table);
    engine.setBalls(balls);
    savedLabBalls = null;

    aimAngle = activeScenario.defaultAimAngle;
    requestedTipOffset = { ...activeScenario.defaultTipOffset };
    sliderPower = activeScenario.defaultPower;
    chargePower = 0;
    isCharging = false;
    wasMoving = false;
    draggingBallId = null;

    currentTrails = new Map();
    comparisonTrails = null;
    preShotBallsSnapshot = engine.cloneBalls();
    preShotAimAngle = aimAngle;
    lastShotSummary = `已载入：${activeScenario.title}`;
    bannerText = null;

    labPanel.setActiveScenario(activeScenario);
    labPanel.setPower(sliderPower, engine.config.maxCueSpeed);
    tipSelector.setTipOffset(requestedTipOffset);
    syncShootStateToPanels();
    constraintDirty = true;
    refreshCueConstraint();
    markDirty();
  };

  const replayLastShot = (): void => {
    if (appMode !== 'lab') {
      return;
    }
    if (!preShotBallsSnapshot) {
      loadScenario(activeScenario.id);
      return;
    }
    if (keepComparison && currentTrails.size > 0) {
      comparisonTrails = cloneTrailMap(currentTrails);
    }
    currentTrails = new Map();
    engine.setBalls(preShotBallsSnapshot.map(cloneBallState));
    aimAngle = preShotAimAngle;
    chargePower = 0;
    isCharging = false;
    wasMoving = false;
    syncShootStateToPanels();
    lastShotSummary = comparisonTrails
      ? '已复位上一杆局面（琥珀色虚线为上杆对比轨迹）'
      : '已复位上一杆局面';
    constraintDirty = true;
    refreshCueConstraint();
    markDirty();
  };

  // =========================================================================
  // Mount Unified Game Hub Modal, Match Panel, Lab Panel & TipSelector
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

  const matchPanel = new MatchControlsPanel(
    { topBarEl: matchTopBarEl, sidebarEl: matchSidebarEl },
    engine.config.maxCueSpeed,
    {
      onNewMatch: () => startNewMatch(),
      onCallPocket: (pocketId) => handleCallPocket(pocketId),
      onBreakFoulChoice: (choice) => applyBreakFoulChoice(choice),
      onBreakEightChoice: (choice) => applyBreakEightChoice(choice),
      onAimGuideChange: (mode) => {
        aimGuideMode = mode;
        labPanel.setAimGuideMode(mode);
        markDirty();
      },
      onToggleMatchTrails: (enabled) => {
        matchShowTrails = enabled;
        if (!enabled) {
          currentTrails = new Map();
        }
        renderDirty = true;
      },
      onOpponentModeChange: (mode) => {
        opponentMode = mode;
        cancelPendingAITurn();
        matchPanel.setOpponentConfig(opponentMode, aiDifficulty);
        syncShootStateToPanels();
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
        matchPanel.setAudioState(soundEngine.isMuted(), soundEngine.getVolume());
      },
      onVolumeChange: (vol) => {
        soundEngine.setVolume(vol);
        matchPanel.setAudioState(soundEngine.isMuted(), soundEngine.getVolume());
      },
      onStrikeWithPower: (p) => executeHumanStrike(p),
      onPowerPreviewChange: (p) => {
        sliderPower = p;
        markDirty();
      },
    }
  );

  const labPanel = new LabControlsPanel(
    { topBarEl: labTopBarEl, sidebarEl: labSidebarEl },
    engine.config,
    {
      onSelectScenario: (id) => loadScenario(id),
      onAimGuideChange: (mode) => {
        aimGuideMode = mode;
        matchPanel.setAimGuideMode(mode);
        markDirty();
      },
      onToggleTrails: (enabled) => {
        showTrails = enabled;
        renderDirty = true;
      },
      onToggleKeepComparison: (enabled) => {
        keepComparison = enabled;
        if (!enabled) {
          comparisonTrails = null;
        }
        renderDirty = true;
      },
      onClearComparison: () => {
        comparisonTrails = null;
        renderDirty = true;
      },
      onToggleMoveBalls: (enabled) => {
        moveBallsMode = enabled;
        isCharging = false;
        chargePower = 0;
        labPanel.setMoveBallsMode(enabled);
        if (enabled) {
          showTemporaryBanner('自由摆球模式：拖动任意球摆放（M 退出）', 2200);
        } else {
          bannerText = null;
        }
        renderDirty = true;
      },
      onReplayLastShot: () => replayLastShot(),
      onResetScenario: () => loadScenario(activeScenario.id),
      onStrikeWithPower: (p) => executeHumanStrike(p),
      onPowerPreviewChange: (p) => {
        sliderPower = p;
        markDirty();
      },
      onPhysicsConfigChange: (patch: Partial<PhysicsConfig>) => {
        Object.assign(engine.config, patch);
        labPanel.setPower(sliderPower, engine.config.maxCueSpeed);
        matchPanel.setPower(sliderPower, engine.config.maxCueSpeed);
        constraintDirty = true;
        markDirty();
      },
      onResetPhysicsConfig: () => {
        Object.assign(engine.config, DEFAULT_PHYSICS_CONFIG);
        labPanel.setPhysicsConfig(engine.config);
        labPanel.setPower(sliderPower, engine.config.maxCueSpeed);
        matchPanel.setPower(sliderPower, engine.config.maxCueSpeed);
        constraintDirty = true;
        markDirty();
        showTemporaryBanner('已恢复默认物理参数', 1600);
      },
    }
  );

  const tipHostEl = document.createElement('div');
  matchPanel.tipMountEl.append(tipHostEl);
  const tipSelector = new TipSelectorWidget(tipHostEl, {
    onChange: (offset) => {
      requestedTipOffset = { ...offset };
      constraintDirty = true;
      refreshCueConstraint();
      markDirty();
    },
  });

  // =========================================================================
  // Dual-Mode Switching (Match <-> Physics Lab)
  // =========================================================================
  const switchMode = (nextMode: AppMode): void => {
    if (nextMode === appMode) {
      return;
    }

    cancelPendingAITurn();
    if (appMode === 'match') {
      savedMatchBalls = engine.cloneBalls();
    } else {
      savedLabBalls = engine.cloneBalls();
    }

    appMode = nextMode;
    isCharging = false;
    chargePower = 0;
    wasMoving = false;
    draggingBallId = null;
    moveBallsMode = false;
    labPanel.setMoveBallsMode(false);
    bannerText = null;
    currentTrails = new Map();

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
      if (savedMatchBalls) {
        engine.setBalls(savedMatchBalls);
        matchPanel.updateMatchState(matchState);
      } else {
        startNewMatch();
      }
      matchPanel.setAimGuideMode(aimGuideMode);
      maybeScheduleAITurn();
    } else {
      labPanel.tipMountEl.append(tipHostEl);
      if (savedLabBalls) {
        engine.setBalls(savedLabBalls);
      } else {
        loadScenario(activeScenario.id);
      }
      labPanel.setAimGuideMode(aimGuideMode);
    }

    syncShootStateToPanels();
    constraintDirty = true;
    refreshCueConstraint();
    markDirty();
  };

  modeBtnMatch.addEventListener('click', () => switchMode('match'));
  modeBtnLab.addEventListener('click', () => switchMode('lab'));

  // =========================================================================
  // Table Canvas Input Controller
  // =========================================================================
  const inputController = new TableInputController(canvas, table, {
    getViewport: () => viewport,
    getBalls: () => engine.getBalls(),
    getAimAngle: () => aimAngle,
    canShoot: canHumanShootNow,
    isMoveBallsMode: () => appMode === 'lab' && moveBallsMode,
    isCueBallInHand: isCueBallInHandNow,
    constrainCueBallPosition: constrainCueBallForMatch,
    getGeometry: () => engine.geometry,
    isPocketCallActive: isPocketCallActiveNow,
    onSelectPocket: (pocketId) => handleCallPocket(pocketId),
    onAimAngleChange: (angleRad) => {
      aimAngle = angleRad;
      constraintDirty = true;
      markDirty();
    },
    onChargeChange: (power, charging) => {
      chargePower = power;
      isCharging = charging;
      if (charging) {
        labPanel.setPower(power, engine.config.maxCueSpeed);
        matchPanel.setPower(power, engine.config.maxCueSpeed);
      }
      markDirty();
    },
    onStrike: (power) => executeHumanStrike(power),
    onMoveBall: (ballId, x, y) => {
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
        currentTrails = new Map();
        preShotBallsSnapshot = engine.cloneBalls();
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
      labPanel.setPower(sliderPower, engine.config.maxCueSpeed);
      matchPanel.setPower(sliderPower, engine.config.maxCueSpeed);
      markDirty();
      showTemporaryBanner('已取消出杆', 1000);
    },
  });

  const onKeyDown = (e: KeyboardEvent): void => {
    const tag = (e.target as HTMLElement | null)?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
      return;
    }
    if (e.code === 'Space') {
      e.preventDefault();
      if (canHumanShootNow() && !(appMode === 'lab' && moveBallsMode) && !isCharging) {
        executeHumanStrike(sliderPower);
      } else if (isPocketCallActiveNow() && matchState.calledPocket === null) {
        showTemporaryBanner('请先点击球桌袋口或在右侧指定黑 8 目标袋口！', 2000);
      }
    } else if (appMode === 'lab' && (e.key === 'r' || e.key === 'R')) {
      e.preventDefault();
      replayLastShot();
    } else if (appMode === 'lab' && (e.key === 'm' || e.key === 'M')) {
      e.preventDefault();
      moveBallsMode = !moveBallsMode;
      labPanel.setMoveBallsMode(moveBallsMode);
      if (moveBallsMode) {
        showTemporaryBanner('自由摆球模式：拖动任意球摆放（M 退出）', 2000);
      } else {
        bannerText = null;
      }
      renderDirty = true;
    }
  };
  window.addEventListener('keydown', onKeyDown);

  const resizeCanvas = (): void => {
    const rect = stageEl.getBoundingClientRect();
    const hintsH = stageHintsEl.getBoundingClientRect().height || 32;
    const cssW = Math.max(320, Math.floor(rect.width));
    const cssH = Math.max(240, Math.floor(rect.height - hintsH));
    const dpr = Math.min(window.devicePixelRatio || 1, 2);

    canvas.style.width = `${cssW}px`;
    canvas.style.height = `${cssH}px`;
    canvas.width = Math.round(cssW * dpr);
    canvas.height = Math.round(cssH * dpr);

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    viewport = computeTableViewport(cssW, cssH, table, 38);
    renderDirty = true;
  };

  const resizeObserver = new ResizeObserver(resizeCanvas);
  resizeObserver.observe(stageEl);
  resizeCanvas();

  // Initialize Match Mode (default PvE Medium AI + Full Long Spin Trajectory!)
  matchPanel.setAudioState(soundEngine.isMuted(), soundEngine.getVolume());
  matchPanel.setOpponentConfig(opponentMode, aiDifficulty);
  matchPanel.setShowTrails(matchShowTrails);
  matchPanel.setAimGuideMode(aimGuideMode);
  labPanel.setAimGuideMode(aimGuideMode);
  startNewMatch();

  // =========================================================================
  // Main 60/120Hz Physics & Dirty-Flagged Render Loop
  // =========================================================================
  const fixedDt = 1 / 120;
  let accumulator = 0;
  let lastFrameTime = performance.now();
  let lastTelemetryUpdate = 0;

  const tick = (now: number): void => {
    const frameDt = Math.min((now - lastFrameTime) / 1000, 0.05);
    lastFrameTime = now;

    const isMoving = !engine.isAtRest();
    if (isMoving) {
      accumulator += frameDt;
      while (accumulator >= fixedDt) {
        engine.step(fixedDt);
        recordTrailsForCurrentPositions();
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
    if (wasMoving && engine.isAtRest()) {
      wasMoving = false;
      const log = engine.getCurrentShotLog();

      if (appMode === 'match') {
        if (log) {
          matchState = rules.evaluateShot(log, engine.getBalls(), {
            cueStartPos: preShotCuePos,
            ballsBeforeShot: preShotBallsSnapshot ?? undefined,
          });
          if (
            engine.getCueBall()?.pocketed &&
            matchState.phase !== 'game-over'
          ) {
            respotCueBallForMatch();
          }
          if (matchState.phase === 'playing' && matchState.turnCount === 2) {
            sliderPower = 0.45;
            matchPanel.setPower(sliderPower, engine.config.maxCueSpeed);
          }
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
        const cue = engine.getCueBall();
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

      syncShootStateToPanels();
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
    const canShowCue =
      canHumanShootNow() || (isAIAnimatingCue && engine.isAtRest() && cueBall !== null && !cueBall.pocketed);
    const labMoveActive = appMode === 'lab' && moveBallsMode;
    let aimPreview = null;

    if (renderDirty || telemetryDirty || previewDirty) {
      aimPreview =
        canShowCue && cueBall && !cueBall.pocketed && !labMoveActive
          ? computeAimPreview(
              cueBall,
              engine.getBalls(),
              aimAngle,
              engine.geometry,
              table.ballRadius
            )
          : null;
    }

    // Recompute real-physics long spin trajectory preview cleanly (throttled ~28ms on rapid sweeps)
    if (
      previewDirty &&
      aimGuideMode === 'pro-tangent' &&
      canHumanShootNow() &&
      !labMoveActive &&
      cueBall &&
      !cueBall.pocketed &&
      now - lastPreviewComputeAt >= 28
    ) {
      lastPreviewComputeAt = now;
      previewDirty = false;
      const effectivePower = isCharging
        ? Math.max(0.08, chargePower)
        : Math.max(0.18, sliderPower);
      cachedTrajectoryPreview = simulateShotTrajectoryPreview(
        engine.getBalls(),
        {
          aimAngle,
          cueSpeed: effectivePower * engine.config.maxCueSpeed,
          tipOffset: requestedTipOffset,
          enforceConstraints: true,
          allowMiscue: false,
        },
        table,
        engine.config,
        {
          maxSimTimeSec: 2.6,
          maxCueTravelMeters: 2.6,
          maxTargetTravelMeters: 2.6,
          maxCueBounces: 2,
          maxTargetBounces: 2,
        }
      );
      renderDirty = true;
    } else if (aimGuideMode !== 'pro-tangent' || !canHumanShootNow() || labMoveActive) {
      cachedTrajectoryPreview = null;
      previewDirty = false;
    }

    if (renderDirty) {
      const displayedBanner =
        bannerText ??
        (labMoveActive
          ? '自由摆球模式 · 拖动任意球至台面位置（按 M 退出）'
          : isPocketCallActiveNow() && matchState.calledPocket === null
            ? `玩家 ${matchState.currentPlayer} 请点击球桌上的目标袋口为黑 8 指袋`
            : null);

      renderer.render(ctx, viewport, {
        balls: engine.getBalls(),
        aimAngle,
        chargePower: isCharging ? chargePower : 0,
        isCharging,
        canShoot: canShowCue,
        moveBallsMode: labMoveActive,
        draggingBallId,
        tipOffset: cachedConstraint ? cachedConstraint.clampedTipOffset : requestedTipOffset,
        cueConstraint: cachedConstraint,
        aimGuideMode,
        aimPreview,
        trajectoryPreview: cachedTrajectoryPreview,
        showTrails: appMode === 'lab' ? showTrails : matchShowTrails,
        currentTrails,
        comparisonTrails: appMode === 'lab' ? comparisonTrails : null,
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
      const balls = engine.getBalls();
      const pocketedBallCount = balls.filter((b) => b.pocketed).length;
      labPanel.updateTelemetry({
        cueBall,
        activeBallCount: balls.length - pocketedBallCount,
        pocketedBallCount,
        totalEnergyJ: engine.computeTotalKineticEnergy(),
        elevationDeg: cachedConstraint?.minElevationDeg ?? 0,
        obstructionReason: cachedConstraint?.obstructionReason ?? 'none',
        aimAngleDeg: ((radToDeg(aimAngle) % 360) + 360) % 360,
        cutAngleDeg: aimPreview?.cutAngleDeg ?? null,
        lastShotSummary,
      });
    } else if (appMode === 'match') {
      telemetryDirty = false;
    }

    requestAnimationFrame(tick);
  };

  (window as unknown as Record<string, unknown>).__billiardsApp = {
    engine,
    rules,
    soundEngine,
    switchMode,
    startNewMatch,
    loadScenario,
    replayLastShot,
    executeHumanStrike,
    openGameHub: () => gameHubModal.open(),
    createBall,
    getState: () => ({
      mode: appMode,
      opponentMode,
      aiDifficulty,
      matchState: rules.getState(),
      scenario: activeScenario.id,
      aimAngleDeg: radToDeg(aimAngle),
      requestedTipOffset,
      constraint: cachedConstraint,
    }),
  };

  requestAnimationFrame(tick);

  if (import.meta.hot) {
    import.meta.hot.dispose(() => {
      cancelPendingAITurn();
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('pointerdown', unlockAudio);
      window.removeEventListener('keydown', unlockAudio);
      resizeObserver.disconnect();
      inputController.destroy();
      tipSelector.destroy();
      labPanel.destroy();
      matchPanel.destroy();
      gameHubModal.destroy();
      soundEngine.destroy();
    });
  }
}

bootstrap();
