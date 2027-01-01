import { clamp } from '../physics/math.js';

export const POWER_GAUGE_CANCEL_THRESHOLD = 0.025;

export interface PowerGaugeCallbacks {
  onChargeChange: (powerNormalized: number, isCharging: boolean) => void;
  onStrike: (powerNormalized: number) => void;
  onCancelCharge: () => void;
  onToggleAimLock: () => void;
  onFineTuneAngle: (deltaDeg: number) => void;
}

export interface PowerGaugeState {
  canAim: boolean;
  canStrike: boolean;
  aimLocked: boolean;
  presetPower: number;
  maxCueSpeed: number;
  blockedReason?: string | null;
}

const FINE_STEP_DEG = 0.15;

export class PowerGaugeWidget {
  private readonly callbacks: PowerGaugeCallbacks;
  private readonly rootEl: HTMLElement;
  private readonly lockBtn: HTMLButtonElement;
  private readonly fineLeftBtn: HTMLButtonElement;
  private readonly fineRightBtn: HTMLButtonElement;
  private readonly trackEl: HTMLDivElement;
  private readonly fillEl: HTMLDivElement;
  private readonly cueThumbEl: HTMLDivElement;
  private readonly cancelBandEl: HTMLDivElement;
  private readonly percentEl: HTMLSpanElement;
  private readonly subLabelEl: HTMLSpanElement;
  private readonly cleanups: Array<() => void> = [];

  private state: PowerGaugeState = {
    canAim: true,
    canStrike: true,
    aimLocked: false,
    presetPower: 0.45,
    maxCueSpeed: 8.5,
    blockedReason: null,
  };

  private isCharging = false;
  private chargePower = 0;
  private activePointerId: number | null = null;
  private dragStartY = 0;
  private dragRunwayPx = 220;
  private suppressContextMenuUntil = 0;
  private holdRepeatTimer: number | null = null;
  private holdRepeatInterval: number | null = null;

  constructor(container: HTMLElement, callbacks: PowerGaugeCallbacks) {
    this.callbacks = callbacks;

    const root = document.createElement('aside');
    root.className = 'power-gauge-dock';
    root.setAttribute('aria-label', '锁定瞄准与拉杆力度条');
    this.rootEl = root;

    // 1. Aim Lock Toggle Pill
    const lockBtn = document.createElement('button');
    lockBtn.type = 'button';
    lockBtn.className = 'gauge-lock-btn';
    lockBtn.dataset.locked = 'false';
    lockBtn.setAttribute('aria-pressed', 'false');
    lockBtn.title = '单击球桌或按 L 键锁定/解锁瞄准角度';
    lockBtn.textContent = '🔓 瞄准';
    const onLockClick = (): void => {
      if (!this.state.canAim) {
        return;
      }
      this.callbacks.onToggleAimLock();
    };
    lockBtn.addEventListener('click', onLockClick);
    this.cleanups.push(() => lockBtn.removeEventListener('click', onLockClick));
    this.lockBtn = lockBtn;

    // 2. Micro Fine-Tune Buttons (works smoothly on MacBook trackpads even while locked!)
    const fineRow = document.createElement('div');
    fineRow.className = 'gauge-fine-row';

    const fineLeftBtn = document.createElement('button');
    fineLeftBtn.type = 'button';
    fineLeftBtn.className = 'gauge-fine-btn';
    fineLeftBtn.title = '逆时针微调 0.15°（按住连调）';
    fineLeftBtn.setAttribute('aria-label', '逆时针微调角度');
    fineLeftBtn.textContent = '↺';
    this.bindHoldFineButton(fineLeftBtn, +FINE_STEP_DEG);
    this.fineLeftBtn = fineLeftBtn;

    const fineRightBtn = document.createElement('button');
    fineRightBtn.type = 'button';
    fineRightBtn.className = 'gauge-fine-btn';
    fineRightBtn.title = '顺时针微调 0.15°（按住连调）';
    fineRightBtn.setAttribute('aria-label', '顺时针微调角度');
    fineRightBtn.textContent = '↻';
    this.bindHoldFineButton(fineRightBtn, -FINE_STEP_DEG);
    this.fineRightBtn = fineRightBtn;

    fineRow.append(fineLeftBtn, fineRightBtn);

    // 3. Vertical Pull-Back Cue Power Track
    const trackWrap = document.createElement('div');
    trackWrap.className = 'gauge-track-wrap';

    const track = document.createElement('div');
    track.className = 'gauge-track';
    track.setAttribute('role', 'slider');
    track.setAttribute('aria-label', '向下拉动蓄力，松手出杆');
    track.setAttribute('aria-valuemin', '0');
    track.setAttribute('aria-valuemax', '100');
    track.setAttribute('aria-valuenow', '0');
    track.title = '按住向下拉蓄力，松手出杆；拉回顶部或右键/Esc 取消';
    this.trackEl = track;

    const cancelBand = document.createElement('div');
    cancelBand.className = 'gauge-cancel-band';
    cancelBand.textContent = '取消';
    this.cancelBandEl = cancelBand;

    // Graduated scale ticks (25%, 50%, 75%)
    const ticks = document.createElement('div');
    ticks.className = 'gauge-ticks';
    for (const pct of [25, 50, 75]) {
      const tick = document.createElement('span');
      tick.className = 'gauge-tick';
      tick.style.top = `${pct}%`;
      ticks.append(tick);
    }

    const fill = document.createElement('div');
    fill.className = 'gauge-fill';
    this.fillEl = fill;

    const cueThumb = document.createElement('div');
    cueThumb.className = 'gauge-cue-thumb';
    cueThumb.innerHTML =
      '<span class="gauge-cue-tip"></span><span class="gauge-cue-ferrule"></span><span class="gauge-cue-shaft"></span><span class="gauge-cue-grip"></span>';
    this.cueThumbEl = cueThumb;

    track.append(cancelBand, ticks, fill, cueThumb);
    trackWrap.append(track);

    // 4. Bottom Live Readout
    const readout = document.createElement('div');
    readout.className = 'gauge-readout tabular-nums';

    const percentEl = document.createElement('span');
    percentEl.className = 'gauge-percent';
    percentEl.textContent = '下拉';
    this.percentEl = percentEl;

    const subLabelEl = document.createElement('span');
    subLabelEl.className = 'gauge-sublabel';
    subLabelEl.textContent = '出杆';
    this.subLabelEl = subLabelEl;

    readout.append(percentEl, subLabelEl);

    root.append(lockBtn, fineRow, trackWrap, readout);
    container.append(root);

    this.bindTrackEvents();
    this.syncUi();
  }

  public setState(patch: Partial<PowerGaugeState>): void {
    this.state = { ...this.state, ...patch };
    if (!this.state.canStrike && this.isCharging) {
      this.cancelCharge(false);
    }
    this.syncUi();
  }

  public isActiveCharging(): boolean {
    return this.isCharging;
  }

  public cancelExternal(): void {
    if (this.isCharging) {
      this.cancelCharge(true);
    }
  }

  public destroy(): void {
    this.stopHoldRepeat();
    if (this.activePointerId !== null) {
      this.safeReleaseCapture(this.activePointerId);
    }
    for (const cleanup of this.cleanups) {
      cleanup();
    }
    this.cleanups.length = 0;
    this.rootEl.remove();
  }

  private bindHoldFineButton(btn: HTMLButtonElement, deltaDeg: number): void {
    const startHold = (e: PointerEvent): void => {
      if (e.pointerType === 'mouse' && e.button !== 0) {
        return;
      }
      if (!this.state.canAim || this.isCharging) {
        return;
      }
      e.preventDefault();
      this.stopHoldRepeat();
      this.callbacks.onFineTuneAngle(deltaDeg);
      this.holdRepeatTimer = window.setTimeout(() => {
        this.holdRepeatInterval = window.setInterval(() => {
          if (!this.state.canAim || this.isCharging) {
            this.stopHoldRepeat();
            return;
          }
          this.callbacks.onFineTuneAngle(deltaDeg);
        }, 55);
      }, 280);
    };

    const endHold = (): void => {
      this.stopHoldRepeat();
    };

    btn.addEventListener('pointerdown', startHold);
    btn.addEventListener('pointerup', endHold);
    btn.addEventListener('pointerleave', endHold);
    btn.addEventListener('pointercancel', endHold);
    this.cleanups.push(() => {
      btn.removeEventListener('pointerdown', startHold);
      btn.removeEventListener('pointerup', endHold);
      btn.removeEventListener('pointerleave', endHold);
      btn.removeEventListener('pointercancel', endHold);
    });
  }

  private stopHoldRepeat(): void {
    if (this.holdRepeatTimer !== null) {
      window.clearTimeout(this.holdRepeatTimer);
      this.holdRepeatTimer = null;
    }
    if (this.holdRepeatInterval !== null) {
      window.clearInterval(this.holdRepeatInterval);
      this.holdRepeatInterval = null;
    }
  }

  private bindTrackEvents(): void {
    const onPointerDown = (e: PointerEvent): void => {
      if (e.button === 2) {
        if (this.isCharging) {
          e.preventDefault();
          this.suppressContextMenuUntil = performance.now() + 500;
          this.cancelCharge(true);
        }
        return;
      }
      if (e.pointerType === 'mouse' && e.button !== 0) {
        return;
      }
      if (!this.state.canStrike || this.isCharging) {
        return;
      }

      e.preventDefault();
      const rect = this.trackEl.getBoundingClientRect();
      this.dragStartY = e.clientY;
      // Ergonomic pull runway: comfortable ~180–220px full pull on laptop trackpads,
      // AND always fits within the remaining track below the grab point so grabbing mid-track
      // reliably reaches 100% power before hitting the bottom edge! (Fixes P1-1)
      const remainingBelow = Math.max(0, rect.bottom - e.clientY - 12);
      this.dragRunwayPx = clamp(remainingBelow, 84, 220);

      this.isCharging = true;
      this.chargePower = 0;
      this.activePointerId = e.pointerId;
      this.safeSetCapture(e.pointerId);
      this.callbacks.onChargeChange(0, true);
      this.syncUi();
    };

    const onPointerMove = (e: PointerEvent): void => {
      if (!this.isCharging || e.pointerId !== this.activePointerId) {
        return;
      }
      if (!this.state.canStrike) {
        this.cancelCharge(false);
        return;
      }
      e.preventDefault();
      const pullPx = Math.max(0, e.clientY - this.dragStartY);
      const nextPower = clamp(pullPx / this.dragRunwayPx, 0, 1);
      this.chargePower = nextPower;
      this.callbacks.onChargeChange(nextPower, true);
      this.syncUi();
    };

    const onPointerUp = (e: PointerEvent): void => {
      if (!this.isCharging || e.pointerId !== this.activePointerId) {
        return;
      }
      if (e.pointerType === 'mouse' && e.button !== 0) {
        return;
      }
      e.preventDefault();
      const finalPower = this.chargePower;
      this.safeReleaseCapture(e.pointerId);
      this.isCharging = false;
      this.chargePower = 0;
      this.activePointerId = null;
      this.callbacks.onChargeChange(0, false);

      if (finalPower >= POWER_GAUGE_CANCEL_THRESHOLD && this.state.canStrike) {
        this.callbacks.onStrike(finalPower);
      } else {
        this.callbacks.onCancelCharge();
      }
      this.syncUi();
    };

    const onPointerCancel = (e: PointerEvent): void => {
      if (!this.isCharging || e.pointerId !== this.activePointerId) {
        return;
      }
      this.cancelCharge(true);
    };

    const onContextMenu = (e: MouseEvent): void => {
      if (this.isCharging) {
        e.preventDefault();
        this.cancelCharge(true);
        return;
      }
      if (performance.now() <= this.suppressContextMenuUntil) {
        e.preventDefault();
        this.suppressContextMenuUntil = 0;
      }
    };

    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape' && this.isCharging) {
        e.preventDefault();
        this.cancelCharge(true);
      }
    };

    const onWindowBlur = (): void => {
      this.stopHoldRepeat();
      if (this.isCharging) {
        this.cancelCharge(true);
      }
    };

    const onVisibilityChange = (): void => {
      if (document.hidden) {
        this.stopHoldRepeat();
        if (this.isCharging) {
          this.cancelCharge(true);
        }
      }
    };

    this.trackEl.addEventListener('pointerdown', onPointerDown);
    this.trackEl.addEventListener('pointermove', onPointerMove);
    this.trackEl.addEventListener('pointerup', onPointerUp);
    this.trackEl.addEventListener('pointercancel', onPointerCancel);
    this.trackEl.addEventListener('contextmenu', onContextMenu);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('blur', onWindowBlur);
    document.addEventListener('visibilitychange', onVisibilityChange);

    this.cleanups.push(() => {
      this.trackEl.removeEventListener('pointerdown', onPointerDown);
      this.trackEl.removeEventListener('pointermove', onPointerMove);
      this.trackEl.removeEventListener('pointerup', onPointerUp);
      this.trackEl.removeEventListener('pointercancel', onPointerCancel);
      this.trackEl.removeEventListener('contextmenu', onContextMenu);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('blur', onWindowBlur);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    });
  }

  private cancelCharge(notifyCancel: boolean): void {
    if (!this.isCharging) {
      return;
    }
    if (this.activePointerId !== null) {
      this.safeReleaseCapture(this.activePointerId);
    }
    this.isCharging = false;
    this.chargePower = 0;
    this.activePointerId = null;
    this.callbacks.onChargeChange(0, false);
    if (notifyCancel) {
      this.callbacks.onCancelCharge();
    }
    this.syncUi();
  }

  private safeSetCapture(pointerId: number): void {
    try {
      this.trackEl.setPointerCapture(pointerId);
    } catch {
      // Ignore synthetic environments
    }
  }

  private safeReleaseCapture(pointerId: number): void {
    try {
      if (this.trackEl.hasPointerCapture(pointerId)) {
        this.trackEl.releasePointerCapture(pointerId);
      }
    } catch {
      // Ignore release errors
    }
  }

  private syncUi(): void {
    const { canAim, canStrike, aimLocked, maxCueSpeed, blockedReason } = this.state;

    this.rootEl.dataset.disabled = canStrike ? 'false' : 'true';
    this.rootEl.dataset.charging = this.isCharging ? 'true' : 'false';
    this.rootEl.dataset.locked = aimLocked ? 'true' : 'false';

    // Lock toggle pill
    this.lockBtn.disabled = !canAim || this.isCharging;
    this.lockBtn.dataset.locked = aimLocked ? 'true' : 'false';
    this.lockBtn.setAttribute('aria-pressed', aimLocked ? 'true' : 'false');
    this.lockBtn.textContent = aimLocked ? '🔒 已锁' : '🔓 瞄准';

    // Fine tune buttons
    this.fineLeftBtn.disabled = !canAim || this.isCharging;
    this.fineRightBtn.disabled = !canAim || this.isCharging;

    // Power track visuals
    const powerPct = Math.round(this.chargePower * 100);
    const inCancelZone =
      this.isCharging && this.chargePower < POWER_GAUGE_CANCEL_THRESHOLD;

    this.trackEl.dataset.charging = this.isCharging ? 'true' : 'false';
    this.trackEl.dataset.cancel = inCancelZone ? 'true' : 'false';
    this.trackEl.dataset.disabled = canStrike ? 'false' : 'true';
    this.trackEl.setAttribute('aria-valuenow', String(powerPct));

    const fillPct = this.isCharging ? this.chargePower * 100 : 0;
    this.fillEl.style.height = `${fillPct.toFixed(1)}%`;

    // Move cue handle smoothly down the track as power rises
    const thumbOffsetPct = this.isCharging ? this.chargePower * 78 : 0;
    this.cueThumbEl.style.top = `${(4 + thumbOffsetPct).toFixed(1)}%`;

    this.cancelBandEl.dataset.active = inCancelZone ? 'true' : 'false';

    if (this.isCharging) {
      if (inCancelZone) {
        this.percentEl.textContent = '取消';
        this.subLabelEl.textContent = '松手取消';
      } else {
        const speed = this.chargePower * maxCueSpeed;
        this.percentEl.textContent = `${powerPct}%`;
        this.subLabelEl.textContent = `${speed.toFixed(1)}m/s`;
      }
    } else if (!canStrike) {
      this.percentEl.textContent = blockedReason ?? '等待';
      this.subLabelEl.textContent = canAim ? '可瞄准' : '请稍候';
    } else {
      this.percentEl.textContent = '下拉';
      this.subLabelEl.textContent = '蓄力击球';
    }
  }
}
