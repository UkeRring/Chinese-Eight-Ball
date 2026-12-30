import type { PhysicsConfig } from '../config/physicsConfig.js';
import {
  LAB_SCENARIOS,
  type LabScenario,
  type LabScenarioId,
} from '../lab/scenarios.js';
import type {
  BallMotionMode,
  BallState,
  CueObstructionReason,
} from '../physics/types.js';
import type { AimGuideMode } from '../renderer/types.js';

export interface LabPanelCallbacks {
  onSelectScenario: (id: LabScenarioId) => void;
  onAimGuideChange: (mode: AimGuideMode) => void;
  onToggleTrails: (enabled: boolean) => void;
  onToggleKeepComparison: (enabled: boolean) => void;
  onClearComparison: () => void;
  onToggleMoveBalls: (enabled: boolean) => void;
  onReplayLastShot: () => void;
  onResetScenario: () => void;
  onStrikeWithPower: (powerNormalized: number) => void;
  onPowerPreviewChange: (powerNormalized: number) => void;
  onPhysicsConfigChange: (patch: Partial<PhysicsConfig>) => void;
  onResetPhysicsConfig: () => void;
}

export interface TelemetrySnapshot {
  cueBall: BallState | null;
  activeBallCount: number;
  pocketedBallCount: number;
  totalEnergyJ: number;
  elevationDeg: number;
  obstructionReason: CueObstructionReason;
  aimAngleDeg: number;
  cutAngleDeg: number | null;
  lastShotSummary: string;
}

export interface LabPanelMounts {
  topBarEl: HTMLElement;
  sidebarEl: HTMLElement;
}

type NumericPhysicsKey =
  | 'slidingFriction'
  | 'rollingResistance'
  | 'spinFriction'
  | 'ballBallRestitution'
  | 'ballBallFriction'
  | 'cushionRestitution'
  | 'cushionFriction'
  | 'maxCueSpeed';

interface PhysicsSliderSpec {
  readonly key: NumericPhysicsKey;
  readonly label: string;
  readonly min: number;
  readonly max: number;
  readonly step: number;
  readonly format: (value: number) => string;
}

const PHYSICS_SLIDER_SPECS: readonly PhysicsSliderSpec[] = [
  {
    key: 'slidingFriction',
    label: 'μ_s 滑动摩擦',
    min: 0.08,
    max: 0.35,
    step: 0.01,
    format: (v) => v.toFixed(2),
  },
  {
    key: 'rollingResistance',
    label: 'μ_r 滚动阻力',
    min: 0.005,
    max: 0.035,
    step: 0.001,
    format: (v) => v.toFixed(3),
  },
  {
    key: 'spinFriction',
    label: 'μ_sp 自旋衰减',
    min: 0.01,
    max: 0.1,
    step: 0.002,
    format: (v) => v.toFixed(3),
  },
  {
    key: 'ballBallRestitution',
    label: 'e_bb 球球弹性',
    min: 0.8,
    max: 1.0,
    step: 0.01,
    format: (v) => v.toFixed(2),
  },
  {
    key: 'ballBallFriction',
    label: 'μ_bb 齿轮推挤',
    min: 0.0,
    max: 0.12,
    step: 0.005,
    format: (v) => v.toFixed(3),
  },
  {
    key: 'cushionRestitution',
    label: 'e_w 库边弹性',
    min: 0.6,
    max: 0.95,
    step: 0.01,
    format: (v) => v.toFixed(2),
  },
  {
    key: 'cushionFriction',
    label: 'μ_w 库边加塞',
    min: 0.04,
    max: 0.35,
    step: 0.01,
    format: (v) => v.toFixed(2),
  },
  {
    key: 'maxCueSpeed',
    label: '最大杆速 m/s',
    min: 6.0,
    max: 14.0,
    step: 0.5,
    format: (v) => `${v.toFixed(1)} m/s`,
  },
];

interface AimModeSpec {
  readonly mode: AimGuideMode;
  readonly label: string;
}

const AIM_GUIDE_MODES: readonly AimModeSpec[] = [
  { mode: 'off', label: '关闭' },
  { mode: 'standard', label: '简洁瞄准' },
  { mode: 'pro-tangent', label: '物理走线' },
];

function setTextIfChanged(el: HTMLElement, text: string): void {
  if (el.textContent !== text) {
    el.textContent = text;
  }
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  return Math.min(1, Math.max(0, value));
}

function motionModeLabel(mode: BallMotionMode): { label: string; color: string } {
  switch (mode) {
    case 'stationary':
      return { label: '静止', color: '#64748b' };
    case 'sliding':
      return { label: '滑动', color: '#f59e0b' };
    case 'rolling':
      return { label: '纯滚', color: '#10b981' };
    case 'spinning':
      return { label: '自旋', color: '#8b5cf6' };
  }
}

function obstructionReasonLabel(reason: CueObstructionReason): string {
  switch (reason) {
    case 'none':
      return '无阻挡';
    case 'rail':
      return '贴库受限';
    case 'ball':
      return '障碍球受限';
    case 'both':
      return '库+球受限';
  }
}

function formatSignedSpin(radPerSec: number): string {
  if (Math.abs(radPerSec) < 0.05) {
    return '0.0';
  }
  return radPerSec > 0 ? `+${radPerSec.toFixed(1)}` : radPerSec.toFixed(1);
}

export class LabControlsPanel {
  public readonly tipMountEl: HTMLElement;

  private readonly callbacks: LabPanelCallbacks;
  private readonly topBarNodes: HTMLElement[] = [];
  private readonly sidebarNodes: HTMLElement[] = [];
  private readonly cleanups: Array<() => void> = [];

  private readonly scenarioTabButtons = new Map<LabScenarioId, HTMLButtonElement>();
  private readonly moveBallsBtn: HTMLButtonElement;

  private readonly powerSlider: HTMLInputElement;
  private readonly powerReadoutEl: HTMLSpanElement;
  private readonly strikeBtn: HTMLButtonElement;

  private readonly scenarioTitleEl: HTMLHeadingElement;
  private readonly scenarioDescEl: HTMLParagraphElement;
  private readonly scenarioTipEl: HTMLParagraphElement;

  private readonly aimGuideButtons = new Map<AimGuideMode, HTMLButtonElement>();

  private readonly telemetrySpeedEl: HTMLSpanElement;
  private readonly telemetryModeDotEl: HTMLSpanElement;
  private readonly telemetryModeTextEl: HTMLSpanElement;
  private readonly telemetryOmegaXYEl: HTMLSpanElement;
  private readonly telemetryOmegaZEl: HTMLSpanElement;
  private readonly telemetryAnglesEl: HTMLSpanElement;
  private readonly telemetryEnergyEl: HTMLSpanElement;
  private readonly telemetryMetaEl: HTMLDivElement;
  private readonly telemetrySummaryEl: HTMLDivElement;

  private readonly physicsSliders = new Map<
    NumericPhysicsKey,
    { input: HTMLInputElement; valueEl: HTMLSpanElement; spec: PhysicsSliderSpec }
  >();
  private readonly squirtCheckbox: HTMLInputElement;

  private powerNormalized = 0.4;
  private maxCueSpeed: number;
  private moveBallsEnabled = false;
  private canShoot = true;

  constructor(
    mounts: LabPanelMounts,
    initialConfig: PhysicsConfig,
    callbacks: LabPanelCallbacks
  ) {
    this.callbacks = callbacks;
    this.maxCueSpeed = initialConfig.maxCueSpeed;

    // =========================================================================
    // 1. Top Bar: Scenario tabs + quick action buttons
    // =========================================================================
    const tabsContainer = document.createElement('div');
    tabsContainer.className = 'scenario-tabs';
    tabsContainer.setAttribute('role', 'tablist');
    tabsContainer.setAttribute('aria-label', '物理实验场景');

    for (const scenario of LAB_SCENARIOS) {
      const tabBtn = document.createElement('button');
      tabBtn.type = 'button';
      tabBtn.className = 'scenario-tab';
      tabBtn.dataset.scenarioId = scenario.id;
      tabBtn.setAttribute('role', 'tab');
      tabBtn.setAttribute('aria-selected', 'false');
      tabBtn.textContent = scenario.shortLabel;
      tabBtn.title = scenario.title;

      const onClick = (): void => {
        this.callbacks.onSelectScenario(scenario.id);
      };
      tabBtn.addEventListener('click', onClick);
      this.cleanups.push(() => tabBtn.removeEventListener('click', onClick));

      this.scenarioTabButtons.set(scenario.id, tabBtn);
      tabsContainer.append(tabBtn);
    }

    const actionsContainer = document.createElement('div');
    actionsContainer.className = 'topbar-actions';

    const replayBtn = document.createElement('button');
    replayBtn.type = 'button';
    replayBtn.className = 'action-btn';
    replayBtn.dataset.action = 'replay';
    replayBtn.textContent = '重打上一杆 (R)';
    const onReplay = (): void => this.callbacks.onReplayLastShot();
    replayBtn.addEventListener('click', onReplay);
    this.cleanups.push(() => replayBtn.removeEventListener('click', onReplay));

    const resetBtn = document.createElement('button');
    resetBtn.type = 'button';
    resetBtn.className = 'action-btn';
    resetBtn.dataset.action = 'reset';
    resetBtn.textContent = '重置场景';
    const onReset = (): void => this.callbacks.onResetScenario();
    resetBtn.addEventListener('click', onReset);
    this.cleanups.push(() => resetBtn.removeEventListener('click', onReset));

    const moveBtn = document.createElement('button');
    moveBtn.type = 'button';
    moveBtn.className = 'action-btn action-btn-toggle';
    moveBtn.dataset.action = 'move-balls';
    moveBtn.setAttribute('aria-pressed', 'false');
    moveBtn.textContent = '拖拽摆球 (M)';
    const onMoveToggle = (): void => {
      this.setMoveBallsMode(!this.moveBallsEnabled);
      this.callbacks.onToggleMoveBalls(this.moveBallsEnabled);
    };
    moveBtn.addEventListener('click', onMoveToggle);
    this.cleanups.push(() => moveBtn.removeEventListener('click', onMoveToggle));
    this.moveBallsBtn = moveBtn;

    actionsContainer.append(replayBtn, resetBtn, moveBtn);
    mounts.topBarEl.append(tabsContainer, actionsContainer);
    this.topBarNodes.push(tabsContainer, actionsContainer);

    // =========================================================================
    // 2. Sidebar: Core controls at top (Power & Strike + Tip Selector Slot)
    // =========================================================================

    // 2A. Power & Strike Card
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
      if (!this.canShoot) {
        return;
      }
      this.callbacks.onStrikeWithPower(this.powerNormalized);
    };
    strikeBtn.addEventListener('click', onStrike);
    this.cleanups.push(() => strikeBtn.removeEventListener('click', onStrike));
    this.strikeBtn = strikeBtn;

    const powerHint = document.createElement('p');
    powerHint.className = 'control-hint';
    powerHint.textContent = '单击台面锁定角度 → 调白球打点 → 右侧拉杆条下拉出杆';

    powerCard.append(powerHeader, powerSlider, strikeBtn, powerHint);

    // 2B. Tip Selector Mount Slot (right below Power & Strike for zero-scroll access)
    const tipMountEl = document.createElement('div');
    tipMountEl.className = 'tip-mount-slot';
    this.tipMountEl = tipMountEl;

    // 2C. Scenario Info Card
    const scenarioCard = document.createElement('section');
    scenarioCard.className = 'panel-card scenario-card';

    const scenarioEyebrow = document.createElement('div');
    scenarioEyebrow.className = 'scenario-eyebrow';
    scenarioEyebrow.textContent = '当前实验场景';

    const scenarioTitle = document.createElement('h3');
    scenarioTitle.className = 'scenario-title';
    this.scenarioTitleEl = scenarioTitle;

    const scenarioDesc = document.createElement('p');
    scenarioDesc.className = 'scenario-desc';
    this.scenarioDescEl = scenarioDesc;

    const scenarioTip = document.createElement('p');
    scenarioTip.className = 'scenario-tip';
    this.scenarioTipEl = scenarioTip;

    scenarioCard.append(scenarioEyebrow, scenarioTitle, scenarioDesc, scenarioTip);

    // 2D. Visual Assist & Trails Card
    const assistCard = document.createElement('section');
    assistCard.className = 'panel-card assist-card';

    const assistHeader = document.createElement('div');
    assistHeader.className = 'panel-card-header';
    const assistTitle = document.createElement('h3');
    assistTitle.className = 'panel-card-title';
    assistTitle.textContent = '瞄准辅助与轨迹';
    assistHeader.append(assistTitle);

    const segGroup = document.createElement('div');
    segGroup.className = 'segmented-control';
    segGroup.setAttribute('role', 'group');
    segGroup.setAttribute('aria-label', '瞄准线模式');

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
      segGroup.append(btn);
    }

    const togglesRow = document.createElement('div');
    togglesRow.className = 'assist-toggles';

    const trailsToggle = this.createCheckboxRow('显示轨迹残影', true, (checked) => {
      this.callbacks.onToggleTrails(checked);
    });

    const keepCompToggle = this.createCheckboxRow('保留对比轨迹', true, (checked) => {
      this.callbacks.onToggleKeepComparison(checked);
    });

    const clearCompBtn = document.createElement('button');
    clearCompBtn.type = 'button';
    clearCompBtn.className = 'secondary-btn clear-comparison-btn';
    clearCompBtn.textContent = '清除对比';
    const onClearComp = (): void => this.callbacks.onClearComparison();
    clearCompBtn.addEventListener('click', onClearComp);
    this.cleanups.push(() => clearCompBtn.removeEventListener('click', onClearComp));

    const compRow = document.createElement('div');
    compRow.className = 'assist-comparison-row';
    compRow.append(keepCompToggle.labelEl, clearCompBtn);

    togglesRow.append(trailsToggle.labelEl, compRow);
    assistCard.append(assistHeader, segGroup, togglesRow);

    // 2E. Collapsible Telemetry (<details class="panel-details" open>)
    const telemetryDetails = document.createElement('details');
    telemetryDetails.className = 'panel-details telemetry-details';
    telemetryDetails.open = true;

    const telemetrySummaryHeader = document.createElement('summary');
    telemetrySummaryHeader.className = 'panel-details-summary';
    telemetrySummaryHeader.textContent = '实时物理遥测';

    const telemetryBody = document.createElement('div');
    telemetryBody.className = 'panel-details-body';

    const telemetryGrid = document.createElement('div');
    telemetryGrid.className = 'telemetry-grid tabular-nums';

    const speedCell = this.createTelemetryCell('白球速度 v (m/s)', '0.00');
    this.telemetrySpeedEl = speedCell.valueEl;

    const modeCell = this.createTelemetryCell('运动状态', '');
    const modeWrap = document.createElement('span');
    modeWrap.className = 'telemetry-mode-wrap';
    const modeDot = document.createElement('span');
    modeDot.className = 'motion-dot';
    modeDot.dataset.mode = 'stationary';
    modeDot.style.backgroundColor = '#64748b';
    const modeText = document.createElement('span');
    modeText.textContent = '静止';
    modeWrap.append(modeDot, modeText);
    modeCell.valueEl.replaceChildren(modeWrap);
    this.telemetryModeDotEl = modeDot;
    this.telemetryModeTextEl = modeText;

    const omegaXYCell = this.createTelemetryCell('纵旋/横旋 ωx/ωy', '0.0 / 0.0 rad/s');
    this.telemetryOmegaXYEl = omegaXYCell.valueEl;

    const omegaZCell = this.createTelemetryCell('加塞自旋 ωz', '0.0 rad/s');
    this.telemetryOmegaZEl = omegaZCell.valueEl;

    const anglesCell = this.createTelemetryCell('抬杆 φ / 切球角', '0.0° / --');
    this.telemetryAnglesEl = anglesCell.valueEl;

    const energyCell = this.createTelemetryCell('总动能 / 进袋', '0.000 J · 0 袋');
    this.telemetryEnergyEl = energyCell.valueEl;

    telemetryGrid.append(
      speedCell.cellEl,
      modeCell.cellEl,
      omegaXYCell.cellEl,
      omegaZCell.cellEl,
      anglesCell.cellEl,
      energyCell.cellEl
    );

    const telemetryMeta = document.createElement('div');
    telemetryMeta.className = 'telemetry-meta tabular-nums';
    telemetryMeta.textContent = '瞄准 0.0° · 无阻挡 · 台面 0 球';
    this.telemetryMetaEl = telemetryMeta;

    const telemetryFooter = document.createElement('div');
    telemetryFooter.className = 'telemetry-footer';
    telemetryFooter.textContent = '等待出杆...';
    this.telemetrySummaryEl = telemetryFooter;

    telemetryBody.append(telemetryGrid, telemetryMeta, telemetryFooter);
    telemetryDetails.append(telemetrySummaryHeader, telemetryBody);

    // 2F. Collapsible Live Physics Tuner (<details class="panel-details">)
    const physicsDetails = document.createElement('details');
    physicsDetails.className = 'panel-details physics-tuner-details';

    const physicsSummaryHeader = document.createElement('summary');
    physicsSummaryHeader.className = 'panel-details-summary';
    physicsSummaryHeader.textContent = '物理参数实时调校';

    const physicsBody = document.createElement('div');
    physicsBody.className = 'panel-details-body physics-tuner-body';

    const slidersList = document.createElement('div');
    slidersList.className = 'physics-slider-list';

    for (const spec of PHYSICS_SLIDER_SPECS) {
      const row = document.createElement('div');
      row.className = 'physics-slider-row';

      const labelRow = document.createElement('div');
      labelRow.className = 'physics-slider-header';

      const labelEl = document.createElement('label');
      labelEl.className = 'physics-slider-label';
      const inputId = `physics-param-${spec.key}`;
      labelEl.htmlFor = inputId;
      labelEl.textContent = spec.label;

      const valueEl = document.createElement('span');
      valueEl.className = 'physics-slider-value tabular-nums';
      valueEl.textContent = spec.format(initialConfig[spec.key]);

      labelRow.append(labelEl, valueEl);

      const input = document.createElement('input');
      input.id = inputId;
      input.type = 'range';
      input.className = 'physics-slider';
      input.min = String(spec.min);
      input.max = String(spec.max);
      input.step = String(spec.step);
      input.value = String(initialConfig[spec.key]);

      const onInput = (): void => {
        const parsed = Number(input.value);
        if (!Number.isFinite(parsed)) {
          return;
        }
        setTextIfChanged(valueEl, spec.format(parsed));
        if (spec.key === 'maxCueSpeed') {
          this.maxCueSpeed = parsed;
          this.updatePowerReadout();
        }
        const patch: Partial<PhysicsConfig> = { [spec.key]: parsed };
        this.callbacks.onPhysicsConfigChange(patch);
      };
      input.addEventListener('input', onInput);
      this.cleanups.push(() => input.removeEventListener('input', onInput));

      this.physicsSliders.set(spec.key, { input, valueEl, spec });
      row.append(labelRow, input);
      slidersList.append(row);
    }

    const squirtRow = this.createCheckboxRow(
      '启用加塞偏移 Squirt',
      initialConfig.enableSquirt,
      (checked) => {
        this.callbacks.onPhysicsConfigChange({ enableSquirt: checked });
      }
    );
    this.squirtCheckbox = squirtRow.inputEl;

    const resetPhysicsBtn = document.createElement('button');
    resetPhysicsBtn.type = 'button';
    resetPhysicsBtn.className = 'secondary-btn reset-physics-btn';
    resetPhysicsBtn.textContent = '恢复默认物理参数';
    const onResetPhysics = (): void => this.callbacks.onResetPhysicsConfig();
    resetPhysicsBtn.addEventListener('click', onResetPhysics);
    this.cleanups.push(() =>
      resetPhysicsBtn.removeEventListener('click', onResetPhysics)
    );

    physicsBody.append(slidersList, squirtRow.labelEl, resetPhysicsBtn);
    physicsDetails.append(physicsSummaryHeader, physicsBody);

    mounts.sidebarEl.append(
      powerCard,
      tipMountEl,
      scenarioCard,
      assistCard,
      telemetryDetails,
      physicsDetails
    );
    this.sidebarNodes.push(
      powerCard,
      tipMountEl,
      scenarioCard,
      assistCard,
      telemetryDetails,
      physicsDetails
    );

    // Initialize default displayed values
    this.setActiveScenario(LAB_SCENARIOS[0]);
    this.setAimGuideMode('pro-tangent');
    this.setPhysicsConfig(initialConfig);
    this.setPower(this.powerNormalized, initialConfig.maxCueSpeed);
    this.setCanShoot(true);
  }

  public setActiveScenario(scenario: LabScenario): void {
    for (const [id, btn] of this.scenarioTabButtons) {
      const isActive = id === scenario.id;
      btn.classList.toggle('is-active', isActive);
      btn.setAttribute('aria-selected', isActive ? 'true' : 'false');
    }
    setTextIfChanged(this.scenarioTitleEl, scenario.title);
    setTextIfChanged(this.scenarioDescEl, scenario.description);
    setTextIfChanged(this.scenarioTipEl, scenario.tipHint);
  }

  public setAimGuideMode(mode: AimGuideMode): void {
    for (const [btnMode, btn] of this.aimGuideButtons) {
      const isActive = btnMode === mode;
      btn.classList.toggle('is-active', isActive);
      btn.setAttribute('aria-pressed', isActive ? 'true' : 'false');
    }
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

  public setMoveBallsMode(enabled: boolean): void {
    this.moveBallsEnabled = enabled;
    this.moveBallsBtn.classList.toggle('is-active', enabled);
    this.moveBallsBtn.setAttribute('aria-pressed', enabled ? 'true' : 'false');
  }

  public setCanShoot(canShoot: boolean): void {
    this.canShoot = canShoot;
    this.strikeBtn.disabled = !canShoot;
    this.strikeBtn.dataset.canShoot = canShoot ? 'true' : 'false';
  }

  public setPhysicsConfig(config: PhysicsConfig): void {
    this.maxCueSpeed = config.maxCueSpeed;
    for (const [key, entry] of this.physicsSliders) {
      const value = config[key];
      const strVal = String(value);
      if (entry.input.value !== strVal) {
        entry.input.value = strVal;
      }
      setTextIfChanged(entry.valueEl, entry.spec.format(value));
    }
    this.squirtCheckbox.checked = config.enableSquirt;
    this.updatePowerReadout();
  }

  public updateTelemetry(snapshot: TelemetrySnapshot): void {
    const cue = snapshot.cueBall;
    if (cue === null || cue.pocketed) {
      setTextIfChanged(this.telemetrySpeedEl, '--');
      this.telemetryModeDotEl.dataset.mode = 'pocketed';
      this.telemetryModeDotEl.style.backgroundColor = '#ef4444';
      setTextIfChanged(this.telemetryModeTextEl, cue === null ? '无白球' : '白球洗袋');
      setTextIfChanged(this.telemetryOmegaXYEl, '-- / --');
      setTextIfChanged(this.telemetryOmegaZEl, '--');
    } else {
      const speed = Math.hypot(cue.velocity.x, cue.velocity.y, cue.velocity.z);
      setTextIfChanged(this.telemetrySpeedEl, `${speed.toFixed(2)} m/s`);

      const modeInfo = motionModeLabel(cue.motionMode);
      if (this.telemetryModeDotEl.dataset.mode !== cue.motionMode) {
        this.telemetryModeDotEl.dataset.mode = cue.motionMode;
        this.telemetryModeDotEl.style.backgroundColor = modeInfo.color;
      }
      setTextIfChanged(this.telemetryModeTextEl, modeInfo.label);

      const wx = formatSignedSpin(cue.angularVelocity.x);
      const wy = formatSignedSpin(cue.angularVelocity.y);
      const wz = formatSignedSpin(cue.angularVelocity.z);
      setTextIfChanged(this.telemetryOmegaXYEl, `${wx} / ${wy} rad/s`);
      setTextIfChanged(this.telemetryOmegaZEl, `${wz} rad/s`);
    }

    const cutText =
      snapshot.cutAngleDeg !== null && Number.isFinite(snapshot.cutAngleDeg)
        ? `${snapshot.cutAngleDeg.toFixed(1)}°`
        : '--';
    const elevText = `${Math.max(0, snapshot.elevationDeg).toFixed(1)}°`;
    setTextIfChanged(this.telemetryAnglesEl, `φ ${elevText} / ${cutText}`);

    const energyText = `${Math.max(0, snapshot.totalEnergyJ).toFixed(3)} J · ${snapshot.pocketedBallCount} 袋`;
    setTextIfChanged(this.telemetryEnergyEl, energyText);

    const aimDeg = Number.isFinite(snapshot.aimAngleDeg)
      ? snapshot.aimAngleDeg.toFixed(1)
      : '0.0';
    const obsLabel = obstructionReasonLabel(snapshot.obstructionReason);
    setTextIfChanged(
      this.telemetryMetaEl,
      `瞄准 ${aimDeg}° · ${obsLabel} · 在台 ${snapshot.activeBallCount} 球`
    );

    const summary = snapshot.lastShotSummary.trim() || '等待出杆...';
    setTextIfChanged(this.telemetrySummaryEl, summary);
    this.telemetrySummaryEl.title = summary;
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
  }

  private updatePowerReadout(): void {
    const pct = Math.round(this.powerNormalized * 100);
    const speed = this.powerNormalized * this.maxCueSpeed;
    setTextIfChanged(this.powerReadoutEl, `${pct}% · ${speed.toFixed(2)} m/s`);
  }

  private createCheckboxRow(
    labelText: string,
    initialChecked: boolean,
    onChange: (checked: boolean) => void
  ): { labelEl: HTMLLabelElement; inputEl: HTMLInputElement } {
    const labelEl = document.createElement('label');
    labelEl.className = 'toggle-label';

    const inputEl = document.createElement('input');
    inputEl.type = 'checkbox';
    inputEl.className = 'toggle-checkbox';
    inputEl.checked = initialChecked;

    const textEl = document.createElement('span');
    textEl.className = 'toggle-text';
    textEl.textContent = labelText;

    const listener = (): void => onChange(inputEl.checked);
    inputEl.addEventListener('change', listener);
    this.cleanups.push(() => inputEl.removeEventListener('change', listener));

    labelEl.append(inputEl, textEl);
    return { labelEl, inputEl };
  }

  private createTelemetryCell(
    labelText: string,
    initialValue: string
  ): { cellEl: HTMLDivElement; valueEl: HTMLSpanElement } {
    const cellEl = document.createElement('div');
    cellEl.className = 'telemetry-cell';

    const labelEl = document.createElement('span');
    labelEl.className = 'telemetry-label';
    labelEl.textContent = labelText;

    const valueEl = document.createElement('span');
    valueEl.className = 'telemetry-value';
    valueEl.textContent = initialValue;

    cellEl.append(labelEl, valueEl);
    return { cellEl, valueEl };
  }
}
