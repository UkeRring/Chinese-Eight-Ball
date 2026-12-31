import {
  AI_DIFFICULTY_PROFILES,
  type AIDifficulty,
} from '../ai/billiardAI.js';
import type { PocketId } from '../physics/types.js';
import { BALL_COLORS } from '../renderer/ballRenderer.js';
import type { AimGuideMode } from '../renderer/types.js';
import type {
  BreakEightChoice,
  BreakFoulChoice,
  FoulKind,
  MatchStateSummary,
  PlayerId,
  TargetGroup,
} from '../rules/types.js';

export type MatchOpponentMode = 'pve' | 'pvp';

export interface MatchPanelCallbacks {
  onNewMatch: () => void;
  onCallPocket: (pocketId: PocketId) => void;
  onBreakFoulChoice: (choice: BreakFoulChoice) => void;
  onBreakEightChoice: (choice: BreakEightChoice) => void;
  onAimGuideChange: (mode: AimGuideMode) => void;
  onToggleMatchTrails: (enabled: boolean) => void;
  onSpinDeflectionModeChange?: (realistic: boolean) => void;
  onOpponentModeChange: (mode: MatchOpponentMode) => void;
  onAIDifficultyChange: (difficulty: AIDifficulty) => void;
  onToggleMute: (muted: boolean) => void;
  onVolumeChange: (volume: number) => void;
  onStrikeWithPower: (powerNormalized: number) => void;
  onPowerPreviewChange: (powerNormalized: number) => void;
}

export interface MatchPanelMounts {
  topBarEl: HTMLElement;
  sidebarEl: HTMLElement;
}

const SOLID_BALL_IDS: readonly number[] = [1, 2, 3, 4, 5, 6, 7];
const STRIPE_BALL_IDS: readonly number[] = [9, 10, 11, 12, 13, 14, 15];

const POCKET_LABELS: Record<PocketId, string> = {
  'top-left': '左上底袋',
  'top-mid': '上中袋',
  'top-right': '右上底袋',
  'bottom-left': '左下底袋',
  'bottom-mid': '下中袋',
  'bottom-right': '右下底袋',
};

const POCKET_CALL_ORDER: readonly PocketId[] = [
  'top-left',
  'top-mid',
  'top-right',
  'bottom-left',
  'bottom-mid',
  'bottom-right',
];

const AIM_GUIDE_MODES: ReadonlyArray<{ readonly mode: AimGuideMode; readonly label: string }> = [
  { mode: 'off', label: '关闭' },
  { mode: 'standard', label: '简洁瞄准' },
  { mode: 'pro-tangent', label: '物理走线' },
];

const AI_DIFFICULTY_ORDER: readonly AIDifficulty[] = ['easy', 'medium', 'pro'];

const INITIAL_MATCH_STATE: MatchStateSummary = {
  gameType: 'chinese-8ball',
  currentPlayer: 1,
  phase: 'break',
  tableOpen: true,
  playerGroups: { 1: null, 2: null },
  ballInHand: 'behind-head-string',
  requiresPocketCall: false,
  calledPocket: null,
  winner: null,
  lastFoul: 'none',
  lastFoulDetail: null,
  turnCount: 1,
  statusMessage: '玩家 1 开球：可在开球线后拖动白球摆放后击球',
  remainingByGroup: {
    solid: [...SOLID_BALL_IDS],
    stripe: [...STRIPE_BALL_IDS],
    eightOnTable: true,
  },
  breakEightWithFoul: false,
};

interface PlayerBadgeRefs {
  rootEl: HTMLDivElement;
  nameEl: HTMLSpanElement;
  groupEl: HTMLSpanElement;
  dotsEl: HTMLDivElement;
  lastDotsKey: string;
}

function setTextIfChanged(el: HTMLElement, text: string): void {
  if (el.textContent !== text) {
    el.textContent = text;
  }
}

function setVisible(el: HTMLElement, visible: boolean): void {
  el.hidden = !visible;
  el.style.display = visible ? '' : 'none';
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  return Math.min(1, Math.max(0, value));
}

function foulKindLabel(foul: FoulKind): string {
  switch (foul) {
    case 'none':
      return '';
    case 'scratch':
      return '白球洗袋';
    case 'no-hit':
      return '未击中目标球';
    case 'wrong-first-ball':
      return '误击非本方球';
    case 'no-cushion':
      return '无球碰库/进袋';
    case 'illegal-break':
      return '开球违例';
    case 'early-eight':
      return '提前打进黑 8';
    case 'eight-wrong-pocket':
      return '黑 8 未进指定袋';
    case 'eight-foul':
      return '击打黑 8 犯规';
    case 'kitchen-shot-foul':
      return '开球线后击球违例';
  }
}

function ballKindClass(ballId: number): 'is-solid' | 'is-stripe' | 'is-eight' {
  if (ballId === 8) {
    return 'is-eight';
  }
  return ballId >= 9 ? 'is-stripe' : 'is-solid';
}

function ballGroupAttr(ballId: number): 'solid' | 'stripe' | 'eight' {
  if (ballId === 8) {
    return 'eight';
  }
  return ballId >= 9 ? 'stripe' : 'solid';
}

function formatCenterStatus(
  state: MatchStateSummary,
  formatPlayerName: (player: PlayerId) => string
): {
  text: string;
  tone: 'normal' | 'foul' | 'call' | 'decision' | 'gameover';
} {
  const turn = Math.max(1, state.turnCount);

  if (state.phase === 'game-over') {
    return {
      text: state.winner !== null ? `🏆 ${formatPlayerName(state.winner)} 获胜` : '本局结束',
      tone: 'gameover',
    };
  }

  if (state.phase === 'break-foul-choice') {
    return {
      text: '开球违例 · 请选择处理',
      tone: 'decision',
    };
  }

  if (state.phase === 'break-eight-choice') {
    return {
      text: '开球进黑 8 · 请选择处理',
      tone: 'decision',
    };
  }

  if (state.phase === 'break') {
    return {
      text: `第 ${turn} 杆 · 开球`,
      tone: 'normal',
    };
  }

  if (state.requiresPocketCall) {
    const pocketSuffix =
      state.calledPocket !== null
        ? `黑 8 指袋：${POCKET_LABELS[state.calledPocket]}`
        : '黑 8 请指袋';
    if (state.lastFoul !== 'none' && state.ballInHand !== 'none') {
      return {
        text: `犯规自由球 · ${pocketSuffix}`,
        tone: 'foul',
      };
    }
    return {
      text: pocketSuffix,
      tone: 'call',
    };
  }

  if (state.lastFoul !== 'none') {
    if (state.ballInHand === 'anywhere') {
      return {
        text: '犯规：全场自由球',
        tone: 'foul',
      };
    }
    if (state.ballInHand === 'behind-head-string') {
      return {
        text: '犯规：开球线后自由球',
        tone: 'foul',
      };
    }
    return {
      text: `犯规：${foulKindLabel(state.lastFoul)}`,
      tone: 'foul',
    };
  }

  if (state.ballInHand === 'anywhere') {
    return {
      text: `第 ${turn} 杆 · 全场自由球`,
      tone: 'foul',
    };
  }

  if (state.ballInHand === 'behind-head-string') {
    return {
      text: `第 ${turn} 杆 · 开球线后摆球`,
      tone: 'normal',
    };
  }

  if (state.tableOpen) {
    return {
      text: `第 ${turn} 杆 · 开放球局`,
      tone: 'normal',
    };
  }

  const group = state.playerGroups[state.currentPlayer];
  if (group === 'solid') {
    const onEight = state.remainingByGroup.solid.length === 0;
    return {
      text: `第 ${turn} 杆 · ${onEight ? '击打黑 8' : '全色回合'}`,
      tone: onEight ? 'call' : 'normal',
    };
  }
  if (group === 'stripe') {
    const onEight = state.remainingByGroup.stripe.length === 0;
    return {
      text: `第 ${turn} 杆 · ${onEight ? '击打黑 8' : '花色回合'}`,
      tone: onEight ? 'call' : 'normal',
    };
  }

  return {
    text: `第 ${turn} 杆 · 开放球局`,
    tone: 'normal',
  };
}

function resolvePlayerGroupDisplay(
  state: MatchStateSummary,
  player: PlayerId
): {
  tagText: string;
  tagKind: 'open' | 'solid' | 'stripe' | 'eight';
  remainingBallIds: readonly number[];
} {
  const group: TargetGroup | null = state.playerGroups[player];
  if (state.tableOpen || group === null) {
    return {
      tagText: '开放',
      tagKind: 'open',
      remainingBallIds: [],
    };
  }

  const remaining =
    group === 'solid' ? state.remainingByGroup.solid : state.remainingByGroup.stripe;

  if (remaining.length === 0) {
    return {
      tagText: '击打黑8',
      tagKind: 'eight',
      remainingBallIds: state.remainingByGroup.eightOnTable ? [8] : [],
    };
  }

  return {
    tagText: group === 'solid' ? '全色 1-7' : '花色 9-15',
    tagKind: group,
    remainingBallIds: remaining,
  };
}

function createMiniBallDot(ballId: number): HTMLSpanElement {
  const dot = document.createElement('span');
  const color = BALL_COLORS[ballId] ?? '#94a3b8';
  dot.className = `mini-ball-dot ${ballKindClass(ballId)}`;
  dot.dataset.ballId = String(ballId);
  dot.dataset.group = ballGroupAttr(ballId);
  dot.style.setProperty('--ball-color', color);
  dot.title = ballId === 8 ? '黑 8' : `${ballId}号球`;
  return dot;
}

function createOverviewMiniBall(ballId: number): HTMLSpanElement {
  const ball = document.createElement('span');
  const color = BALL_COLORS[ballId] ?? '#94a3b8';
  ball.className = `mini-ball ${ballKindClass(ballId)}`;
  ball.dataset.ballId = String(ballId);
  ball.dataset.group = ballGroupAttr(ballId);
  ball.dataset.pocketed = 'false';
  ball.style.setProperty('--ball-color', color);
  ball.title = ballId === 8 ? '黑 8（在台）' : `${ballId}号球（在台）`;

  const num = document.createElement('span');
  num.className = 'mini-ball-num';
  num.textContent = String(ballId);
  ball.append(num);

  return ball;
}

export class MatchControlsPanel {
  public readonly tipMountEl: HTMLElement;

  private readonly callbacks: MatchPanelCallbacks;
  private readonly topBarNodes: HTMLElement[] = [];
  private readonly sidebarNodes: HTMLElement[] = [];
  private readonly cleanups: Array<() => void> = [];

  // Top bar scoreboard elements
  private readonly playerBadges: Record<PlayerId, PlayerBadgeRefs>;
  private readonly centerStatusChipEl: HTMLSpanElement;
  private readonly topBarAudioBtn: HTMLButtonElement;

  // Sidebar: Match Status & Decisions
  private readonly turnBadgeEl: HTMLSpanElement;
  private readonly statusMessageEl: HTMLParagraphElement;
  private readonly aiBannerEl: HTMLDivElement;
  private readonly foulCalloutEl: HTMLDivElement;
  private readonly foulTitleEl: HTMLDivElement;
  private readonly foulDetailEl: HTMLDivElement;
  private readonly bihHintEl: HTMLDivElement;

  private readonly breakFoulPanelEl: HTMLDivElement;
  private readonly breakFoulPromptEl: HTMLDivElement;
  private readonly breakEightPanelEl: HTMLDivElement;
  private readonly breakEightPromptEl: HTMLDivElement;
  private readonly gameOverPanelEl: HTMLDivElement;
  private readonly winnerBannerEl: HTMLDivElement;

  private readonly pocketCallPanelEl: HTMLDivElement;
  private readonly pocketCallSelectedEl: HTMLSpanElement;
  private readonly pocketCallButtons = new Map<PocketId, HTMLButtonElement>();

  // Sidebar: Power & Strike
  private readonly powerSlider: HTMLInputElement;
  private readonly powerReadoutEl: HTMLSpanElement;
  private readonly strikeBtn: HTMLButtonElement;

  // Sidebar: Settings (Opponent/AI + Aim Guide + Trails + Audio)
  private readonly opponentModeButtons = new Map<MatchOpponentMode, HTMLButtonElement>();
  private readonly aiDifficultyWrapEl: HTMLDivElement;
  private readonly aiDifficultyButtons = new Map<AIDifficulty, HTMLButtonElement>();
  private readonly aiDifficultyDescEl: HTMLDivElement;
  private readonly aimGuideButtons = new Map<AimGuideMode, HTMLButtonElement>();
  private readonly spinModeButtons = new Map<'realistic' | 'arcade', HTMLButtonElement>();
  private readonly spinModeDescEl: HTMLDivElement;
  private readonly matchTrailsCheckbox: HTMLInputElement;
  private readonly sidebarMuteCheckbox: HTMLInputElement;
  private readonly volumeSlider: HTMLInputElement;
  private readonly volumeReadoutEl: HTMLSpanElement;

  // Sidebar: Remaining Balls Overview
  private readonly rackCountEl: HTMLSpanElement;
  private readonly solidOwnerEl: HTMLSpanElement;
  private readonly stripeOwnerEl: HTMLSpanElement;
  private readonly eightStatusEl: HTMLSpanElement;
  private readonly overviewBallEls = new Map<number, HTMLSpanElement>();

  // Internal UI state
  private matchState: MatchStateSummary = INITIAL_MATCH_STATE;
  private opponentMode: MatchOpponentMode = 'pve';
  private aiDifficulty: AIDifficulty = 'medium';
  private aiThinking = false;
  private powerNormalized = 0.45;
  private maxCueSpeed: number;
  private externalCanShoot = true;
  private muted = false;
  private volume = 0.8;

  constructor(
    mounts: MatchPanelMounts,
    initialMaxCueSpeed: number,
    callbacks: MatchPanelCallbacks
  ) {
    this.callbacks = callbacks;
    this.maxCueSpeed =
      Number.isFinite(initialMaxCueSpeed) && initialMaxCueSpeed > 0
        ? initialMaxCueSpeed
        : 8.5;

    // =========================================================================
    // 1. Top Bar: Live Match Scoreboard Strip + Quick Actions
    // =========================================================================
    const strip = document.createElement('div');
    strip.className = 'match-strip';

    const scoreboard = document.createElement('div');
    scoreboard.className = 'match-scoreboard';

    const p1Badge = this.createPlayerBadge(1, 'left');
    const p2Badge = this.createPlayerBadge(2, 'right');
    this.playerBadges = { 1: p1Badge, 2: p2Badge };

    const centerEl = document.createElement('div');
    centerEl.className = 'match-center';

    const vsEl = document.createElement('span');
    vsEl.className = 'match-vs';
    vsEl.textContent = 'VS';

    const statusChipEl = document.createElement('span');
    statusChipEl.className = 'match-status-chip tabular-nums';
    statusChipEl.dataset.tone = 'normal';
    this.centerStatusChipEl = statusChipEl;

    centerEl.append(vsEl, statusChipEl);
    scoreboard.append(p1Badge.rootEl, centerEl, p2Badge.rootEl);

    const actionsEl = document.createElement('div');
    actionsEl.className = 'topbar-actions match-topbar-actions';

    const newMatchBtn = document.createElement('button');
    newMatchBtn.type = 'button';
    newMatchBtn.className = 'action-btn match-new-btn';
    newMatchBtn.dataset.action = 'new-match';
    newMatchBtn.textContent = '新开一局';
    const onNewMatch = (): void => this.callbacks.onNewMatch();
    newMatchBtn.addEventListener('click', onNewMatch);
    this.cleanups.push(() => newMatchBtn.removeEventListener('click', onNewMatch));

    const audioBtn = document.createElement('button');
    audioBtn.type = 'button';
    audioBtn.className = 'action-btn action-btn-toggle match-audio-btn';
    audioBtn.dataset.action = 'toggle-mute';
    audioBtn.setAttribute('aria-pressed', 'false');
    audioBtn.textContent = '🔊 音效';
    const onTopAudioToggle = (): void => {
      this.muted = !this.muted;
      this.syncAudioUI();
      this.callbacks.onToggleMute(this.muted);
    };
    audioBtn.addEventListener('click', onTopAudioToggle);
    this.cleanups.push(() => audioBtn.removeEventListener('click', onTopAudioToggle));
    this.topBarAudioBtn = audioBtn;

    actionsEl.append(newMatchBtn, audioBtn);
    strip.append(scoreboard, actionsEl);
    mounts.topBarEl.append(strip);
    this.topBarNodes.push(strip);

    // =========================================================================
    // 2. Sidebar Card 1: Match Status & Dynamic Decisions
    // =========================================================================
    const statusCard = document.createElement('section');
    statusCard.className = 'panel-card match-status-card';

    const statusHeader = document.createElement('div');
    statusHeader.className = 'panel-card-header';

    const statusTitle = document.createElement('h3');
    statusTitle.className = 'panel-card-title';
    statusTitle.textContent = '对局状态';

    const turnBadge = document.createElement('span');
    turnBadge.className = 'match-turn-badge tabular-nums';
    this.turnBadgeEl = turnBadge;
    statusHeader.append(statusTitle, turnBadge);

    const statusMsg = document.createElement('p');
    statusMsg.className = 'match-status-message';
    this.statusMessageEl = statusMsg;

    const aiBanner = document.createElement('div');
    aiBanner.className = 'match-ai-banner';
    aiBanner.hidden = true;
    this.aiBannerEl = aiBanner;

    // Foul callout (crimson accent)
    const foulCallout = document.createElement('div');
    foulCallout.className = 'match-foul-callout';
    foulCallout.setAttribute('role', 'status');

    const foulTitle = document.createElement('div');
    foulTitle.className = 'match-foul-title';
    const foulDetail = document.createElement('div');
    foulDetail.className = 'match-foul-detail';
    foulCallout.append(foulTitle, foulDetail);
    this.foulCalloutEl = foulCallout;
    this.foulTitleEl = foulTitle;
    this.foulDetailEl = foulDetail;

    // Ball-in-hand hint
    const bihHint = document.createElement('div');
    bihHint.className = 'match-bih-hint';
    this.bihHintEl = bihHint;

    // Dynamic decision panel: Break Foul Choice (3 buttons)
    const breakFoulPanel = document.createElement('div');
    breakFoulPanel.className = 'decision-panel break-foul-panel';
    const breakFoulPrompt = document.createElement('div');
    breakFoulPrompt.className = 'decision-prompt';
    const breakFoulActions = document.createElement('div');
    breakFoulActions.className = 'decision-actions';

    const breakFoulSpecs: ReadonlyArray<{
      readonly choice: BreakFoulChoice;
      readonly label: string;
      readonly primary?: boolean;
    }> = [
      { choice: 'accept', label: '接受当前局面', primary: true },
      { choice: 'rerack-opponent', label: '重摆由我开球' },
      { choice: 'rerack-self', label: '要求对手重开' },
    ];

    for (const spec of breakFoulSpecs) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = spec.primary
        ? 'decision-btn decision-btn-primary'
        : 'decision-btn';
      btn.dataset.choice = spec.choice;
      btn.textContent = spec.label;
      const onClick = (): void => this.callbacks.onBreakFoulChoice(spec.choice);
      btn.addEventListener('click', onClick);
      this.cleanups.push(() => btn.removeEventListener('click', onClick));
      breakFoulActions.append(btn);
    }
    breakFoulPanel.append(breakFoulPrompt, breakFoulActions);
    this.breakFoulPanelEl = breakFoulPanel;
    this.breakFoulPromptEl = breakFoulPrompt;

    // Dynamic decision panel: Break Eight Choice (2 buttons)
    const breakEightPanel = document.createElement('div');
    breakEightPanel.className = 'decision-panel break-eight-panel';
    const breakEightPrompt = document.createElement('div');
    breakEightPrompt.className = 'decision-prompt';
    const breakEightActions = document.createElement('div');
    breakEightActions.className = 'decision-actions';

    const breakEightSpecs: ReadonlyArray<{
      readonly choice: BreakEightChoice;
      readonly label: string;
      readonly primary?: boolean;
    }> = [
      { choice: 'spot-and-continue', label: '重置黑8继续', primary: true },
      { choice: 'rerack', label: '重新摆球开球' },
    ];

    for (const spec of breakEightSpecs) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = spec.primary
        ? 'decision-btn decision-btn-primary'
        : 'decision-btn';
      btn.dataset.choice = spec.choice;
      btn.textContent = spec.label;
      const onClick = (): void => this.callbacks.onBreakEightChoice(spec.choice);
      btn.addEventListener('click', onClick);
      this.cleanups.push(() => btn.removeEventListener('click', onClick));
      breakEightActions.append(btn);
    }
    breakEightPanel.append(breakEightPrompt, breakEightActions);
    this.breakEightPanelEl = breakEightPanel;
    this.breakEightPromptEl = breakEightPrompt;

    // Dynamic decision panel: Game Over Winner Banner + Rematch
    const gameOverPanel = document.createElement('div');
    gameOverPanel.className = 'decision-panel game-over-panel';

    const winnerBanner = document.createElement('div');
    winnerBanner.className = 'winner-banner';

    const gameOverActions = document.createElement('div');
    gameOverActions.className = 'decision-actions';

    const rematchBtn = document.createElement('button');
    rematchBtn.type = 'button';
    rematchBtn.className = 'decision-btn decision-btn-primary rematch-btn';
    rematchBtn.textContent = '再来一局';
    const onRematch = (): void => this.callbacks.onNewMatch();
    rematchBtn.addEventListener('click', onRematch);
    this.cleanups.push(() => rematchBtn.removeEventListener('click', onRematch));
    gameOverActions.append(rematchBtn);

    gameOverPanel.append(winnerBanner, gameOverActions);
    this.gameOverPanelEl = gameOverPanel;
    this.winnerBannerEl = winnerBanner;

    // 8-Ball Pocket Call Picker (2x3 grid matching table layout)
    const pocketCallPanel = document.createElement('div');
    pocketCallPanel.className = 'pocket-call-panel';

    const pocketCallHeader = document.createElement('div');
    pocketCallHeader.className = 'pocket-call-header';

    const pocketCallTitle = document.createElement('span');
    pocketCallTitle.className = 'pocket-call-title';
    pocketCallTitle.textContent = '黑 8 目标袋口指定';

    const pocketCallSelected = document.createElement('span');
    pocketCallSelected.className = 'pocket-call-selected';
    pocketCallSelected.textContent = '未选择';
    this.pocketCallSelectedEl = pocketCallSelected;

    pocketCallHeader.append(pocketCallTitle, pocketCallSelected);

    const pocketGrid = document.createElement('div');
    pocketGrid.className = 'pocket-call-grid';
    pocketGrid.setAttribute('role', 'group');
    pocketGrid.setAttribute('aria-label', '黑 8 目标袋口选择');

    for (const pocketId of POCKET_CALL_ORDER) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'pocket-call-btn';
      btn.dataset.pocketId = pocketId;
      btn.setAttribute('aria-pressed', 'false');
      btn.textContent = POCKET_LABELS[pocketId];
      const onCall = (): void => this.callbacks.onCallPocket(pocketId);
      btn.addEventListener('click', onCall);
      this.cleanups.push(() => btn.removeEventListener('click', onCall));

      this.pocketCallButtons.set(pocketId, btn);
      pocketGrid.append(btn);
    }

    const pocketHint = document.createElement('p');
    pocketHint.className = 'pocket-call-hint';
    pocketHint.textContent = '也可直接点击球桌上的袋口指袋';

    pocketCallPanel.append(pocketCallHeader, pocketGrid, pocketHint);
    this.pocketCallPanelEl = pocketCallPanel;

    statusCard.append(
      statusHeader,
      statusMsg,
      aiBanner,
      foulCallout,
      bihHint,
      breakFoulPanel,
      breakEightPanel,
      gameOverPanel,
      pocketCallPanel
    );

    // =========================================================================
    // 3. Sidebar Card 2: Power & Strike (reusing styles.css classes)
    // =========================================================================
    const powerCard = document.createElement('section');
    powerCard.className = 'panel-card power-card';

    const powerHeader = document.createElement('div');
    powerHeader.className = 'panel-card-header';
    const powerTitle = document.createElement('h3');
    powerTitle.className = 'panel-card-title';
    powerTitle.textContent = '出杆力度';
    const powerReadout = document.createElement('span');
    powerReadout.className = 'power-readout tabular-nums';
    this.powerReadoutEl = powerReadout;
    powerHeader.append(powerTitle, powerReadout);

    const powerSlider = document.createElement('input');
    powerSlider.type = 'range';
    powerSlider.className = 'power-slider';
    powerSlider.min = '0';
    powerSlider.max = '100';
    powerSlider.step = '1';
    powerSlider.value = String(Math.round(this.powerNormalized * 100));
    powerSlider.setAttribute('aria-label', '出杆力度百分比');
    const onPowerInput = (): void => {
      const nextPower = clamp01(Number(powerSlider.value) / 100);
      this.powerNormalized = nextPower;
      this.updatePowerReadout();
      this.callbacks.onPowerPreviewChange(nextPower);
    };
    powerSlider.addEventListener('input', onPowerInput);
    this.cleanups.push(() => powerSlider.removeEventListener('input', onPowerInput));
    this.powerSlider = powerSlider;

    const strikeBtn = document.createElement('button');
    strikeBtn.type = 'button';
    strikeBtn.className = 'strike-btn';
    strikeBtn.textContent = '出杆击球 (Space)';
    const onStrike = (): void => {
      if (!this.isStrikeAllowed()) {
        return;
      }
      this.callbacks.onStrikeWithPower(this.powerNormalized);
    };
    strikeBtn.addEventListener('click', onStrike);
    this.cleanups.push(() => strikeBtn.removeEventListener('click', onStrike));
    this.strikeBtn = strikeBtn;

    const powerHint = document.createElement('p');
    powerHint.className = 'control-hint';
    powerHint.textContent = '推荐流程：单击台面锁定角度 → 白球选塞 → 球桌右侧拉杆条下拉松手出杆';

    powerCard.append(powerHeader, powerSlider, strikeBtn, powerHint);

    // =========================================================================
    // 4. Sidebar Slot 3: Tip Selector Mount Slot
    // =========================================================================
    const tipMountEl = document.createElement('div');
    tipMountEl.className = 'tip-mount-slot';
    this.tipMountEl = tipMountEl;

    // =========================================================================
    // 5. Sidebar Card 4: Match Settings (Opponent / AI + Aim Guide + Trails + Audio)
    // =========================================================================
    const settingsCard = document.createElement('section');
    settingsCard.className = 'panel-card match-settings-card';

    const settingsHeader = document.createElement('div');
    settingsHeader.className = 'panel-card-header';
    const settingsTitle = document.createElement('h3');
    settingsTitle.className = 'panel-card-title';
    settingsTitle.textContent = '对手与辅助设置';
    settingsHeader.append(settingsTitle);

    // Opponent mode: PvE (vs AI) vs PvP (Local 2-Player)
    const oppGroup = document.createElement('div');
    oppGroup.className = 'match-setting-group';

    const oppLabel = document.createElement('div');
    oppLabel.className = 'match-setting-label';
    oppLabel.textContent = '对战方式';

    const oppSeg = document.createElement('div');
    oppSeg.className = 'segmented-control segmented-control-2';
    oppSeg.setAttribute('role', 'group');
    oppSeg.setAttribute('aria-label', '对战方式');

    for (const item of [
      { mode: 'pve' as const, label: '单人人机 (AI)' },
      { mode: 'pvp' as const, label: '本地双人' },
    ]) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'segmented-btn';
      btn.dataset.opponentMode = item.mode;
      btn.textContent = item.label;
      btn.setAttribute('aria-pressed', 'false');
      const onClick = (): void => {
        this.opponentMode = item.mode;
        this.syncOpponentUI();
        this.callbacks.onOpponentModeChange(item.mode);
      };
      btn.addEventListener('click', onClick);
      this.cleanups.push(() => btn.removeEventListener('click', onClick));
      this.opponentModeButtons.set(item.mode, btn);
      oppSeg.append(btn);
    }

    const aiDiffWrap = document.createElement('div');
    aiDiffWrap.className = 'ai-difficulty-wrap';
    this.aiDifficultyWrapEl = aiDiffWrap;

    const aiDiffSeg = document.createElement('div');
    aiDiffSeg.className = 'segmented-control';
    aiDiffSeg.setAttribute('role', 'group');
    aiDiffSeg.setAttribute('aria-label', 'AI 难度选择');

    for (const diff of AI_DIFFICULTY_ORDER) {
      const profile = AI_DIFFICULTY_PROFILES[diff];
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'segmented-btn';
      btn.dataset.difficulty = diff;
      btn.textContent = profile.label;
      btn.setAttribute('aria-pressed', 'false');
      const onClick = (): void => {
        this.aiDifficulty = diff;
        this.syncOpponentUI();
        this.callbacks.onAIDifficultyChange(diff);
      };
      btn.addEventListener('click', onClick);
      this.cleanups.push(() => btn.removeEventListener('click', onClick));
      this.aiDifficultyButtons.set(diff, btn);
      aiDiffSeg.append(btn);
    }

    const aiDiffDesc = document.createElement('div');
    aiDiffDesc.className = 'ai-difficulty-desc';
    this.aiDifficultyDescEl = aiDiffDesc;

    aiDiffWrap.append(aiDiffSeg, aiDiffDesc);
    oppGroup.append(oppLabel, oppSeg, aiDiffWrap);

    const aimGroup = document.createElement('div');
    aimGroup.className = 'match-setting-group';

    const aimLabel = document.createElement('div');
    aimLabel.className = 'match-setting-label';
    aimLabel.textContent = '瞄准与预测轨迹';

    const segControl = document.createElement('div');
    segControl.className = 'segmented-control';
    segControl.setAttribute('role', 'group');
    segControl.setAttribute('aria-label', '瞄准辅助线模式');

    for (const item of AIM_GUIDE_MODES) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'segmented-btn';
      btn.dataset.mode = item.mode;
      btn.textContent = item.label;
      btn.setAttribute('aria-pressed', 'false');
      const onClick = (): void => {
        this.setAimGuideMode(item.mode);
        this.callbacks.onAimGuideChange(item.mode);
      };
      btn.addEventListener('click', onClick);
      this.cleanups.push(() => btn.removeEventListener('click', onClick));
      this.aimGuideButtons.set(item.mode, btn);
      segControl.append(btn);
    }

    const trailsLabel = document.createElement('label');
    trailsLabel.className = 'toggle-label match-trails-toggle';
    const trailsCheckbox = document.createElement('input');
    trailsCheckbox.type = 'checkbox';
    trailsCheckbox.className = 'toggle-checkbox';
    trailsCheckbox.checked = false;
    const onTrailsChange = (): void => {
      this.callbacks.onToggleMatchTrails(trailsCheckbox.checked);
    };
    trailsCheckbox.addEventListener('change', onTrailsChange);
    this.cleanups.push(() => trailsCheckbox.removeEventListener('change', onTrailsChange));
    this.matchTrailsCheckbox = trailsCheckbox;
    const trailsText = document.createElement('span');
    trailsText.className = 'toggle-text';
    trailsText.textContent = '保留上一杆淡色轨迹残影';
    trailsLabel.append(trailsCheckbox, trailsText);

    aimGroup.append(aimLabel, segControl, trailsLabel);

    // Spin deflection physics mode: Realistic (Squirt + SIT) vs Arcade Lock (Zero-Deflection)
    const spinModeGroup = document.createElement('div');
    spinModeGroup.className = 'match-setting-group';

    const spinModeLabel = document.createElement('div');
    spinModeLabel.className = 'match-setting-label';
    spinModeLabel.textContent = '加塞物理手感';

    const spinModeSeg = document.createElement('div');
    spinModeSeg.className = 'segmented-control segmented-control-2';
    spinModeSeg.setAttribute('role', 'group');
    spinModeSeg.setAttribute('aria-label', '加塞物理手感');

    for (const item of [
      { key: 'realistic' as const, label: '真实让点' },
      { key: 'arcade' as const, label: '锁线直瞄' },
    ]) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'segmented-btn';
      btn.dataset.spinMode = item.key;
      btn.textContent = item.label;
      btn.setAttribute('aria-pressed', 'false');
      const onClick = (): void => {
        const realistic = item.key === 'realistic';
        this.setSpinDeflectionMode(realistic);
        this.callbacks.onSpinDeflectionModeChange?.(realistic);
      };
      btn.addEventListener('click', onClick);
      this.cleanups.push(() => btn.removeEventListener('click', onClick));
      this.spinModeButtons.set(item.key, btn);
      spinModeSeg.append(btn);
    }

    const spinModeDesc = document.createElement('div');
    spinModeDesc.className = 'ai-difficulty-desc';
    this.spinModeDescEl = spinModeDesc;
    spinModeGroup.append(spinModeLabel, spinModeSeg, spinModeDesc);

    const audioGroup = document.createElement('div');
    audioGroup.className = 'match-audio-controls';

    const audioRow = document.createElement('div');
    audioRow.className = 'match-audio-row';

    const muteLabel = document.createElement('label');
    muteLabel.className = 'toggle-label audio-mute-toggle';

    const muteCheckbox = document.createElement('input');
    muteCheckbox.type = 'checkbox';
    muteCheckbox.className = 'toggle-checkbox';
    muteCheckbox.checked = this.muted;
    const onMuteChange = (): void => {
      this.muted = muteCheckbox.checked;
      this.syncAudioUI();
      this.callbacks.onToggleMute(this.muted);
    };
    muteCheckbox.addEventListener('change', onMuteChange);
    this.cleanups.push(() => muteCheckbox.removeEventListener('change', onMuteChange));
    this.sidebarMuteCheckbox = muteCheckbox;

    const muteText = document.createElement('span');
    muteText.className = 'toggle-text';
    muteText.textContent = '静音';
    muteLabel.append(muteCheckbox, muteText);

    const volumeWrap = document.createElement('div');
    volumeWrap.className = 'audio-volume-wrap';

    const volumeSlider = document.createElement('input');
    volumeSlider.type = 'range';
    volumeSlider.className = 'physics-slider audio-volume-slider';
    volumeSlider.min = '0';
    volumeSlider.max = '100';
    volumeSlider.step = '1';
    volumeSlider.value = String(Math.round(this.volume * 100));
    volumeSlider.setAttribute('aria-label', '音效音量');
    const onVolumeInput = (): void => {
      const nextVol = clamp01(Number(volumeSlider.value) / 100);
      this.volume = nextVol;
      this.syncAudioUI();
      this.callbacks.onVolumeChange(nextVol);
    };
    volumeSlider.addEventListener('input', onVolumeInput);
    this.cleanups.push(() => volumeSlider.removeEventListener('input', onVolumeInput));
    this.volumeSlider = volumeSlider;

    const volumeReadout = document.createElement('span');
    volumeReadout.className = 'audio-volume-readout tabular-nums';
    volumeReadout.textContent = `${Math.round(this.volume * 100)}%`;
    this.volumeReadoutEl = volumeReadout;

    volumeWrap.append(volumeSlider, volumeReadout);
    audioRow.append(muteLabel, volumeWrap);
    audioGroup.append(audioRow);

    settingsCard.append(settingsHeader, oppGroup, aimGroup, spinModeGroup, audioGroup);

    // =========================================================================
    // 6. Sidebar Card 5: Remaining Balls Overview (2-Row Rack + Black 8)
    // =========================================================================
    const rackCard = document.createElement('section');
    rackCard.className = 'panel-card ball-rack-card';

    const rackHeader = document.createElement('div');
    rackHeader.className = 'panel-card-header';
    const rackTitle = document.createElement('h3');
    rackTitle.className = 'panel-card-title';
    rackTitle.textContent = '台面余球总览';
    const rackCount = document.createElement('span');
    rackCount.className = 'ball-rack-count tabular-nums';
    this.rackCountEl = rackCount;
    rackHeader.append(rackTitle, rackCount);

    const rackRows = document.createElement('div');
    rackRows.className = 'ball-rack-rows';

    const solidRow = this.createOverviewGroupRow('solid', '全色 1–7', SOLID_BALL_IDS);
    this.solidOwnerEl = solidRow.ownerEl;

    const stripeRow = this.createOverviewGroupRow('stripe', '花色 9–15', STRIPE_BALL_IDS);
    this.stripeOwnerEl = stripeRow.ownerEl;

    const eightRow = document.createElement('div');
    eightRow.className = 'ball-rack-eight-row';
    eightRow.dataset.group = 'eight';

    const eightLabel = document.createElement('span');
    eightLabel.className = 'ball-rack-label';
    eightLabel.textContent = '黑 8';

    const eightBallEl = createOverviewMiniBall(8);
    this.overviewBallEls.set(8, eightBallEl);

    const eightStatus = document.createElement('span');
    eightStatus.className = 'ball-rack-eight-status';
    eightStatus.textContent = '在台';
    this.eightStatusEl = eightStatus;

    eightRow.append(eightLabel, eightBallEl, eightStatus);

    rackRows.append(solidRow.rowEl, stripeRow.rowEl, eightRow);
    rackCard.append(rackHeader, rackRows);

    mounts.sidebarEl.append(
      statusCard,
      tipMountEl,
      powerCard,
      rackCard,
      settingsCard
    );
    this.sidebarNodes.push(
      statusCard,
      tipMountEl,
      powerCard,
      rackCard,
      settingsCard
    );

    // Apply clean initial UI state
    this.setAimGuideMode('pro-tangent');
    this.setSpinDeflectionMode(true);
    this.setOpponentConfig(this.opponentMode, this.aiDifficulty);
    this.setAudioState(this.muted, this.volume);
    this.setPower(this.powerNormalized, this.maxCueSpeed);
    this.setCanShoot(true);
    this.updateMatchState(INITIAL_MATCH_STATE);
  }

  public setOpponentConfig(mode: MatchOpponentMode, difficulty: AIDifficulty): void {
    this.opponentMode = mode;
    this.aiDifficulty = difficulty;
    this.syncOpponentUI();
    this.updateMatchState(this.matchState);
  }

  private isAITurn(state: MatchStateSummary = this.matchState): boolean {
    return (
      this.opponentMode === 'pve' &&
      state.currentPlayer === 2 &&
      state.phase !== 'game-over'
    );
  }

  private formatPlayerName(player: PlayerId, includeYou = false): string {
    if (this.opponentMode === 'pve') {
      if (player === 2) {
        return AI_DIFFICULTY_PROFILES[this.aiDifficulty].label;
      }
      return includeYou ? '玩家 1 (你)' : '玩家 1';
    }
    return `玩家 ${player}`;
  }

  private localizeMessage(msg: string): string {
    if (this.opponentMode !== 'pve') {
      return msg;
    }
    const aiName = AI_DIFFICULTY_PROFILES[this.aiDifficulty].label;
    return msg.replace(/玩家\s*2/g, aiName);
  }

  public setAIStatus(thinking: boolean, commentary: string | null): void {
    this.aiThinking = thinking;
    const show = this.opponentMode === 'pve' && (thinking || Boolean(commentary));
    setVisible(this.aiBannerEl, show);
    if (show) {
      this.aiBannerEl.dataset.thinking = thinking ? 'true' : 'false';
      const label = thinking
        ? `🤖 ${AI_DIFFICULTY_PROFILES[this.aiDifficulty].label} 思考走位中…`
        : `🤖 ${commentary ?? ''}`;
      setTextIfChanged(this.aiBannerEl, label);
    }
    this.updateStrikeButtonState();
  }

  public setShowTrails(enabled: boolean): void {
    this.matchTrailsCheckbox.checked = enabled;
  }

  public setSpinDeflectionMode(realistic: boolean): void {
    const activeKey: 'realistic' | 'arcade' = realistic ? 'realistic' : 'arcade';
    for (const [key, btn] of this.spinModeButtons) {
      const active = key === activeKey;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    }
    setTextIfChanged(
      this.spinModeDescEl,
      realistic
        ? '真实台球：左/右塞带自然偏移(Squirt)与推挤(SIT)，看预测线微调让点'
        : '腾讯桌球风：锁线后调高低杆/左右塞绝不偏杆，旋转仅作用于撞后走位'
    );
  }

  private syncOpponentUI(): void {
    for (const [m, btn] of this.opponentModeButtons) {
      const active = m === this.opponentMode;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    }
    setVisible(this.aiDifficultyWrapEl, this.opponentMode === 'pve');
    for (const [d, btn] of this.aiDifficultyButtons) {
      const active = d === this.aiDifficulty;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    }
    setTextIfChanged(
      this.aiDifficultyDescEl,
      AI_DIFFICULTY_PROFILES[this.aiDifficulty].description
    );
  }

  public updateMatchState(state: MatchStateSummary): void {
    this.matchState = state;
    const aiTurn = this.isAITurn(state);

    // 1. Update top-bar player badges
    this.updatePlayerBadge(1, state);
    this.updatePlayerBadge(2, state);

    // 2. Update top-bar center VS status chip
    const centerStatus = formatCenterStatus(state, (p) => this.formatPlayerName(p));
    setTextIfChanged(this.centerStatusChipEl, centerStatus.text);
    this.centerStatusChipEl.dataset.tone = centerStatus.tone;

    // 3. Update sidebar status card header & status message
    const turn = Math.max(1, state.turnCount);
    const turnBadgeText =
      state.phase === 'game-over'
        ? '本局结束'
        : `第 ${turn} 杆 · ${this.formatPlayerName(state.currentPlayer)}`;
    setTextIfChanged(this.turnBadgeEl, turnBadgeText);

    const statusMessage = this.localizeMessage(state.statusMessage.trim() || '等待击球...');
    setTextIfChanged(this.statusMessageEl, statusMessage);

    // 4. Foul detail callout
    const hasFoul = state.lastFoul !== 'none';
    setVisible(this.foulCalloutEl, hasFoul);
    if (hasFoul) {
      const foulTitleText = `犯规 · ${foulKindLabel(state.lastFoul)}`;
      setTextIfChanged(this.foulTitleEl, foulTitleText);
      const detail = this.localizeMessage(state.lastFoulDetail?.trim() ?? '');
      setTextIfChanged(this.foulDetailEl, detail);
      setVisible(this.foulDetailEl, detail.length > 0);
    }

    // 5. Ball-in-hand hint (hidden during AI turns)
    const showBih =
      !aiTurn &&
      state.phase !== 'game-over' &&
      state.phase !== 'break-foul-choice' &&
      state.phase !== 'break-eight-choice' &&
      state.ballInHand !== 'none';
    setVisible(this.bihHintEl, showBih);
    if (showBih) {
      this.bihHintEl.dataset.mode = state.ballInHand;
      const hintText =
        state.ballInHand === 'behind-head-string'
          ? '开球线后自由摆球：拖动白球摆放'
          : '全场自由球：拖动白球至台面任意空位摆放';
      setTextIfChanged(this.bihHintEl, hintText);
    }

    // 6. Dynamic decision panels (strictly hidden during AI turns so human cannot steal AI choices!)
    const showBreakFoul = state.phase === 'break-foul-choice' && !aiTurn;
    setVisible(this.breakFoulPanelEl, showBreakFoul);
    if (showBreakFoul) {
      setTextIfChanged(
        this.breakFoulPromptEl,
        `${this.formatPlayerName(state.currentPlayer)} 请选择开球违例处理方式：`
      );
    }

    const showBreakEight = state.phase === 'break-eight-choice' && !aiTurn;
    setVisible(this.breakEightPanelEl, showBreakEight);
    if (showBreakEight) {
      const promptText = state.breakEightWithFoul
        ? `开球违例且黑 8 落袋，${this.formatPlayerName(state.currentPlayer)} 请决定：`
        : `开球打进黑 8，${this.formatPlayerName(state.currentPlayer)} 请选择：`;
      setTextIfChanged(this.breakEightPromptEl, promptText);
    }

    const showGameOver = state.phase === 'game-over';
    setVisible(this.gameOverPanelEl, showGameOver);
    const winnerText =
      state.winner !== null
        ? state.winner === 2 && this.opponentMode === 'pve'
          ? `🤖 ${this.formatPlayerName(2)} 获胜！`
          : `🏆 ${this.formatPlayerName(state.winner, true)} 获胜！`
        : '🏆 本局已结束！';
    if (showGameOver) {
      setTextIfChanged(this.winnerBannerEl, winnerText);
    }

    // 7. 8-Ball Pocket Call Picker (only during human playing && requiresPocketCall)
    const showPocketCall =
      !aiTurn && state.phase === 'playing' && state.requiresPocketCall;
    setVisible(this.pocketCallPanelEl, showPocketCall);
    if (showPocketCall) {
      const selectedLabel =
        state.calledPocket !== null
          ? `已选：${POCKET_LABELS[state.calledPocket]}`
          : '未选择';
      setTextIfChanged(this.pocketCallSelectedEl, selectedLabel);
      this.pocketCallSelectedEl.dataset.selected =
        state.calledPocket !== null ? 'true' : 'false';

      for (const [pocketId, btn] of this.pocketCallButtons) {
        const isSelected = state.calledPocket === pocketId;
        btn.classList.toggle('is-selected', isSelected);
        btn.setAttribute('aria-pressed', isSelected ? 'true' : 'false');
      }
    }

    // 8. Remaining Balls Overview Card
    this.updateRemainingBallsOverview(state);

    // 9. Strike button enabled state & caption
    this.updateStrikeButtonState();
  }

  public setPower(powerNormalized: number, maxCueSpeed: number): void {
    this.powerNormalized = clamp01(powerNormalized);
    if (Number.isFinite(maxCueSpeed) && maxCueSpeed > 0) {
      this.maxCueSpeed = maxCueSpeed;
    }
    const pct = String(Math.round(this.powerNormalized * 100));
    if (this.powerSlider.value !== pct) {
      this.powerSlider.value = pct;
    }
    this.updatePowerReadout();
  }

  public setCanShoot(canShoot: boolean): void {
    this.externalCanShoot = canShoot;
    this.updateStrikeButtonState();
  }

  public setAimGuideMode(mode: AimGuideMode): void {
    for (const [btnMode, btn] of this.aimGuideButtons) {
      const isActive = btnMode === mode;
      btn.classList.toggle('is-active', isActive);
      btn.setAttribute('aria-pressed', isActive ? 'true' : 'false');
    }
  }

  public setAudioState(muted: boolean, volume: number): void {
    this.muted = muted;
    this.volume = clamp01(volume);
    this.syncAudioUI();
  }

  public destroy(): void {
    for (const cleanup of this.cleanups) {
      cleanup();
    }
    this.cleanups.length = 0;

    for (const node of this.topBarNodes) {
      node.remove();
    }
    this.topBarNodes.length = 0;

    for (const node of this.sidebarNodes) {
      node.remove();
    }
    this.sidebarNodes.length = 0;

    this.pocketCallButtons.clear();
    this.aimGuideButtons.clear();
    this.overviewBallEls.clear();
  }

  private createPlayerBadge(player: PlayerId, side: 'left' | 'right'): PlayerBadgeRefs {
    const rootEl = document.createElement('div');
    rootEl.className = `player-pill player-pill-${side}`;
    rootEl.dataset.player = String(player);
    rootEl.dataset.active = 'false';

    const headerEl = document.createElement('div');
    headerEl.className = 'player-pill-header';

    const nameEl = document.createElement('span');
    nameEl.className = 'player-pill-name';
    nameEl.textContent = `玩家 ${player}`;

    const groupEl = document.createElement('span');
    groupEl.className = 'player-pill-group';
    groupEl.dataset.group = 'open';
    groupEl.textContent = '开放';

    headerEl.append(nameEl, groupEl);

    const dotsEl = document.createElement('div');
    dotsEl.className = 'player-ball-dots';
    dotsEl.setAttribute('aria-label', `玩家 ${player} 剩余目标球`);

    rootEl.append(headerEl, dotsEl);

    return {
      rootEl,
      nameEl,
      groupEl,
      dotsEl,
      lastDotsKey: '',
    };
  }

  private updatePlayerBadge(player: PlayerId, state: MatchStateSummary): void {
    const refs = this.playerBadges[player];
    const displayName =
      this.opponentMode === 'pve'
        ? player === 1
          ? '玩家 1 (你)'
          : AI_DIFFICULTY_PROFILES[this.aiDifficulty].label
        : `玩家 ${player}`;
    setTextIfChanged(refs.nameEl, displayName);
    const isActive = state.phase !== 'game-over' && state.currentPlayer === player;
    const isWinner = state.phase === 'game-over' && state.winner === player;

    refs.rootEl.classList.toggle('is-active', isActive);
    refs.rootEl.classList.toggle('is-winner', isWinner);
    refs.rootEl.dataset.active = isActive ? 'true' : 'false';

    const display = resolvePlayerGroupDisplay(state, player);
    setTextIfChanged(refs.groupEl, display.tagText);
    refs.groupEl.dataset.group = display.tagKind;

    const dotsKey = display.remainingBallIds.join(',');
    if (dotsKey !== refs.lastDotsKey) {
      refs.lastDotsKey = dotsKey;
      const frag = document.createDocumentFragment();
      for (const ballId of display.remainingBallIds) {
        frag.append(createMiniBallDot(ballId));
      }
      refs.dotsEl.replaceChildren(frag);
      refs.dotsEl.dataset.empty = display.remainingBallIds.length === 0 ? 'true' : 'false';
    }
  }

  private createOverviewGroupRow(
    group: TargetGroup,
    labelText: string,
    ballIds: readonly number[]
  ): { rowEl: HTMLDivElement; ownerEl: HTMLSpanElement } {
    const rowEl = document.createElement('div');
    rowEl.className = 'ball-rack-row';
    rowEl.dataset.group = group;

    const rowHeader = document.createElement('div');
    rowHeader.className = 'ball-rack-row-header';

    const labelEl = document.createElement('span');
    labelEl.className = 'ball-rack-label';
    labelEl.textContent = labelText;

    const ownerEl = document.createElement('span');
    ownerEl.className = 'ball-rack-owner';
    ownerEl.textContent = '未分配';

    rowHeader.append(labelEl, ownerEl);

    const ballsWrap = document.createElement('div');
    ballsWrap.className = 'ball-rack-balls';

    for (const ballId of ballIds) {
      const miniBall = createOverviewMiniBall(ballId);
      this.overviewBallEls.set(ballId, miniBall);
      ballsWrap.append(miniBall);
    }

    rowEl.append(rowHeader, ballsWrap);
    return { rowEl, ownerEl };
  }

  private updateRemainingBallsOverview(state: MatchStateSummary): void {
    const remainingSet = new Set<number>([
      ...state.remainingByGroup.solid,
      ...state.remainingByGroup.stripe,
    ]);
    if (state.remainingByGroup.eightOnTable) {
      remainingSet.add(8);
    }

    for (const [ballId, el] of this.overviewBallEls) {
      const pocketed = !remainingSet.has(ballId);
      el.classList.toggle('is-pocketed', pocketed);
      el.dataset.pocketed = pocketed ? 'true' : 'false';
      const title =
        ballId === 8
          ? pocketed
            ? '黑 8（已落袋）'
            : '黑 8（在台）'
          : pocketed
            ? `${ballId}号球（已落袋）`
            : `${ballId}号球（在台）`;
      if (el.title !== title) {
        el.title = title;
      }
    }

    const totalOnTable =
      state.remainingByGroup.solid.length +
      state.remainingByGroup.stripe.length +
      (state.remainingByGroup.eightOnTable ? 1 : 0);
    setTextIfChanged(this.rackCountEl, `在台 ${totalOnTable} 球`);

    const solidOwner = this.findGroupOwner(state, 'solid');
    const stripeOwner = this.findGroupOwner(state, 'stripe');

    setTextIfChanged(
      this.solidOwnerEl,
      solidOwner !== null ? this.formatPlayerName(solidOwner) : '开放'
    );
    this.solidOwnerEl.dataset.owner = solidOwner !== null ? String(solidOwner) : 'none';

    setTextIfChanged(
      this.stripeOwnerEl,
      stripeOwner !== null ? this.formatPlayerName(stripeOwner) : '开放'
    );
    this.stripeOwnerEl.dataset.owner =
      stripeOwner !== null ? String(stripeOwner) : 'none';

    setTextIfChanged(
      this.eightStatusEl,
      state.remainingByGroup.eightOnTable ? '在台' : '已落袋'
    );
    this.eightStatusEl.dataset.onTable = state.remainingByGroup.eightOnTable
      ? 'true'
      : 'false';
  }

  private findGroupOwner(state: MatchStateSummary, group: TargetGroup): PlayerId | null {
    if (state.tableOpen) {
      return null;
    }
    if (state.playerGroups[1] === group) {
      return 1;
    }
    if (state.playerGroups[2] === group) {
      return 2;
    }
    return null;
  }

  private isStrikeAllowed(): boolean {
    if (!this.externalCanShoot) {
      return false;
    }
    if (
      this.matchState.phase === 'break-foul-choice' ||
      this.matchState.phase === 'break-eight-choice' ||
      this.matchState.phase === 'game-over'
    ) {
      return false;
    }
    if (
      this.matchState.phase === 'playing' &&
      this.matchState.requiresPocketCall &&
      this.matchState.calledPocket === null
    ) {
      return false;
    }
    return true;
  }

  private updateStrikeButtonState(): void {
    const phase = this.matchState.phase;
    const needsPocketCall =
      phase === 'playing' &&
      this.matchState.requiresPocketCall &&
      this.matchState.calledPocket === null;

    const isAITurn =
      this.opponentMode === 'pve' && this.matchState.currentPlayer === 2;

    if (phase === 'game-over') {
      this.strikeBtn.disabled = true;
      this.strikeBtn.dataset.canShoot = 'false';
      this.strikeBtn.dataset.strikeState = 'game-over';
      setTextIfChanged(this.strikeBtn, '本局已结束');
      return;
    }

    if (isAITurn) {
      this.strikeBtn.disabled = true;
      this.strikeBtn.dataset.canShoot = 'false';
      this.strikeBtn.dataset.strikeState = 'ai-turn';
      setTextIfChanged(
        this.strikeBtn,
        this.aiThinking
          ? `${AI_DIFFICULTY_PROFILES[this.aiDifficulty].label} 思考中…`
          : `${AI_DIFFICULTY_PROFILES[this.aiDifficulty].label} 回合`
      );
      return;
    }

    if (phase === 'break-foul-choice' || phase === 'break-eight-choice') {
      this.strikeBtn.disabled = true;
      this.strikeBtn.dataset.canShoot = 'false';
      this.strikeBtn.dataset.strikeState = 'decision';
      setTextIfChanged(this.strikeBtn, '请先完成上方规则选择');
      return;
    }

    if (needsPocketCall) {
      this.strikeBtn.disabled = true;
      this.strikeBtn.dataset.canShoot = 'false';
      this.strikeBtn.dataset.strikeState = 'need-pocket';
      setTextIfChanged(this.strikeBtn, '请先选择黑 8 目标袋口');
      return;
    }

    const canShoot = this.externalCanShoot;
    this.strikeBtn.disabled = !canShoot;
    this.strikeBtn.dataset.canShoot = canShoot ? 'true' : 'false';
    this.strikeBtn.dataset.strikeState = canShoot ? 'ready' : 'moving';
    setTextIfChanged(this.strikeBtn, '出杆击球 (Space)');
  }

  private updatePowerReadout(): void {
    const pct = Math.round(this.powerNormalized * 100);
    const speed = this.powerNormalized * this.maxCueSpeed;
    setTextIfChanged(this.powerReadoutEl, `${pct}% · ${speed.toFixed(2)} m/s`);
  }

  private syncAudioUI(): void {
    const pct = Math.round(this.volume * 100);

    setTextIfChanged(this.topBarAudioBtn, this.muted ? '🔇 音效' : '🔊 音效');
    this.topBarAudioBtn.classList.toggle('is-muted', this.muted);
    this.topBarAudioBtn.dataset.muted = this.muted ? 'true' : 'false';
    this.topBarAudioBtn.setAttribute('aria-pressed', this.muted ? 'true' : 'false');
    this.topBarAudioBtn.title = this.muted ? '当前已静音，点击开启音效' : '点击静音';

    if (this.sidebarMuteCheckbox.checked !== this.muted) {
      this.sidebarMuteCheckbox.checked = this.muted;
    }

    const pctStr = String(pct);
    if (this.volumeSlider.value !== pctStr) {
      this.volumeSlider.value = pctStr;
    }
    this.volumeSlider.classList.toggle('is-muted', this.muted);
    setTextIfChanged(this.volumeReadoutEl, `${pct}%`);
  }
}
