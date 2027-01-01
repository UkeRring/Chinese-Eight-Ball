import { DEFAULT_PHYSICS_CONFIG } from '../config/physicsConfig.js';
import type {
  CueConstraintResult,
  TipOffsetNormalized,
} from '../physics/types.js';

export interface TipSelectorCallbacks {
  onChange: (offset: TipOffsetNormalized) => void;
  /** Optional quick toggle between arcade zero-deflection ('arcade') and realistic squirt/SIT/swerve ('realistic') */
  onSpinModeChange?: (realistic: boolean) => void;
}

type TipStatusKey = 'normal' | 'elevated' | 'rail' | 'ball' | 'both';

const CANVAS_CSS_SIZE = 148;
const CENTER = 74;
const BALL_RADIUS_PX = 62;
const NATURAL_ROLL_RATIO = 0.4;
const MAX_DRAG_RADIUS = 0.84;
// Wider magnetic axis snap (~5.6 px on 62 px radius) so vertical High/Low drags stay exact a = 0.00R
const AXIS_SNAP_THRESHOLD = 0.09;
const OBSTRUCTION_GRID_N = 44;
const OBSTRUCTION_DISK_MAX_R2 = 0.98;

function sanitizeOffset(offset: TipOffsetNormalized, maxRadius: number): TipOffsetNormalized {
  let a = Number.isFinite(offset.a) ? offset.a : 0;
  let b = Number.isFinite(offset.b) ? offset.b : 0;
  const mag = Math.hypot(a, b);
  if (mag > maxRadius && mag > 1e-9) {
    const scale = maxRadius / mag;
    a *= scale;
    b *= scale;
  }
  return { a, b };
}

function formatHorizontalOffset(a: number): string {
  if (Math.abs(a) < 0.005) {
    return '中线 0.00R';
  }
  if (a > 0) {
    return `右塞 +${a.toFixed(2)}R`;
  }
  return `左塞 ${a.toFixed(2)}R`;
}

function formatVerticalOffset(b: number): string {
  if (Math.abs(b) < 0.005) {
    return '中杆 0.00R';
  }
  if (b > 0) {
    return `高杆 +${b.toFixed(2)}R`;
  }
  return `低杆 ${b.toFixed(2)}R`;
}

function statusMetaFor(
  constraint: CueConstraintResult | null
): { key: TipStatusKey; label: string } {
  if (constraint !== null && constraint.obstructionReason !== 'none') {
    // Only show high-ball lock warning when center/low shots are genuinely blocked (minPlayableB >= 0)
    if (constraint.minPlayableB >= 0) {
      switch (constraint.obstructionReason) {
        case 'rail':
          return { key: 'rail', label: '贴库限高杆' };
        case 'ball':
          return { key: 'ball', label: '障碍球限高杆' };
        case 'both':
          return { key: 'both', label: '库+球受限' };
      }
    }
    if (constraint.minElevationDeg > 1.0) {
      return {
        key: 'elevated',
        label: constraint.obstructionReason === 'ball' ? '障碍微抬杆' : '近库微抬杆',
      };
    }
  }

  return { key: 'normal', label: '自由打点' };
}

export class TipSelectorWidget {
  private readonly callbacks: TipSelectorCallbacks;
  private readonly rootEl: HTMLElement;
  private readonly badgeEl: HTMLSpanElement;
  private readonly elevationEl: HTMLSpanElement;
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D | null;
  private readonly readoutEl: HTMLDivElement;
  private readonly horizValueEl: HTMLSpanElement;
  private readonly vertValueEl: HTMLSpanElement;
  private readonly resetBtn: HTMLButtonElement;
  private readonly spinModeBarEl: HTMLDivElement;
  private readonly spinArcadeBtn: HTMLButtonElement;
  private readonly spinRealisticBtn: HTMLButtonElement;
  private readonly cleanups: Array<() => void> = [];

  private tipOffset: TipOffsetNormalized = { a: 0, b: 0 };
  private constraint: CueConstraintResult | null = null;
  private blockedMaskPath: Path2D | null = null;
  private blockedSampleCount = 0;
  private spinModeRealistic = false;

  private isDragging = false;
  private activePointerId: number | null = null;

  constructor(container: HTMLElement, callbacks: TipSelectorCallbacks) {
    this.callbacks = callbacks;

    const card = document.createElement('section');
    card.className = 'tip-card';
    this.rootEl = card;

    // Header row: title + dynamic status badge + elevation pill
    const header = document.createElement('div');
    header.className = 'tip-header';

    const title = document.createElement('h3');
    title.className = 'tip-title';
    title.textContent = '白球打点器';

    const statusGroup = document.createElement('div');
    statusGroup.className = 'tip-status-group';

    const badge = document.createElement('span');
    badge.className = 'tip-badge';
    badge.dataset.status = 'normal';
    badge.textContent = '正常';
    this.badgeEl = badge;

    const elevation = document.createElement('span');
    elevation.className = 'tip-elevation-pill tabular-nums';
    elevation.dataset.elevated = 'false';
    elevation.textContent = 'φ = 0.0°';
    this.elevationEl = elevation;

    statusGroup.append(badge, elevation);
    header.append(title, statusGroup);

    // Compact above-the-fold Spin Physics Mode bar (Fixes P1-4: no longer buried below 1088px!)
    const spinModeBar = document.createElement('div');
    spinModeBar.className = 'tip-spin-mode-bar';
    spinModeBar.setAttribute('role', 'group');
    spinModeBar.setAttribute('aria-label', '加塞偏移模式');

    const spinArcadeBtn = document.createElement('button');
    spinArcadeBtn.type = 'button';
    spinArcadeBtn.className = 'tip-spin-mode-btn is-active';
    spinArcadeBtn.dataset.spinMode = 'arcade';
    spinArcadeBtn.setAttribute('aria-pressed', 'true');
    spinArcadeBtn.title = '腾讯桌球手感：锁线后调高低杆/左右塞绝不偏杆，旋转仅影响撞后走位';
    spinArcadeBtn.textContent = '锁线直瞄';

    const spinRealisticBtn = document.createElement('button');
    spinRealisticBtn.type = 'button';
    spinRealisticBtn.className = 'tip-spin-mode-btn';
    spinRealisticBtn.dataset.spinMode = 'realistic';
    spinRealisticBtn.setAttribute('aria-pressed', 'false');
    spinRealisticBtn.title = '职业拟真物理：左/右塞带真实偏移(Squirt)、推挤(SIT)与抬杆弧线';
    spinRealisticBtn.textContent = '真实让点';

    const onArcadeClick = (): void => {
      this.setSpinMode(false);
      this.callbacks.onSpinModeChange?.(false);
    };
    const onRealisticClick = (): void => {
      this.setSpinMode(true);
      this.callbacks.onSpinModeChange?.(true);
    };
    spinArcadeBtn.addEventListener('click', onArcadeClick);
    spinRealisticBtn.addEventListener('click', onRealisticClick);
    this.cleanups.push(() => {
      spinArcadeBtn.removeEventListener('click', onArcadeClick);
      spinRealisticBtn.removeEventListener('click', onRealisticClick);
    });

    spinModeBar.append(spinArcadeBtn, spinRealisticBtn);
    this.spinModeBarEl = spinModeBar;
    this.spinArcadeBtn = spinArcadeBtn;
    this.spinRealisticBtn = spinRealisticBtn;

    // Interactive cue-ball face canvas
    const canvasWrap = document.createElement('div');
    canvasWrap.className = 'tip-canvas-wrap';

    const canvas = document.createElement('canvas');
    canvas.className = 'tip-canvas';
    canvas.style.width = `${CANVAS_CSS_SIZE}px`;
    canvas.style.height = `${CANVAS_CSS_SIZE}px`;
    canvas.style.touchAction = 'none';
    canvas.setAttribute('aria-label', '白球打点选择器');
    canvas.title = '拖动调整白球击打点，双击复位中心';
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');

    canvasWrap.append(canvas);

    // Live coordinate readout
    const readout = document.createElement('div');
    readout.className = 'tip-readout tabular-nums';
    readout.dataset.clamped = 'false';
    this.readoutEl = readout;

    const horizItem = document.createElement('div');
    horizItem.className = 'tip-readout-item';
    const horizLabel = document.createElement('span');
    horizLabel.className = 'tip-readout-label';
    horizLabel.textContent = '左右塞';
    const horizVal = document.createElement('span');
    horizVal.className = 'tip-readout-value';
    this.horizValueEl = horizVal;
    horizItem.append(horizLabel, horizVal);

    const vertItem = document.createElement('div');
    vertItem.className = 'tip-readout-item';
    const vertLabel = document.createElement('span');
    vertLabel.className = 'tip-readout-label';
    vertLabel.textContent = '高低杆';
    const vertVal = document.createElement('span');
    vertVal.className = 'tip-readout-value';
    this.vertValueEl = vertVal;
    vertItem.append(vertLabel, vertVal);

    readout.append(horizItem, vertItem);

    // Single clean reset-to-center action (direct free mouse dragging on the cue ball is primary)
    const actionsRow = document.createElement('div');
    actionsRow.className = 'tip-actions-row';

    const hintEl = document.createElement('span');
    hintEl.className = 'tip-drag-hint';
    hintEl.textContent = '拖动选点 · 近中线自动吸附纯高/低杆';

    const resetBtn = document.createElement('button');
    resetBtn.type = 'button';
    resetBtn.className = 'secondary-btn tip-reset-btn';
    resetBtn.textContent = '回中杆';
    const onReset = (): void => {
      this.tipOffset = { a: 0, b: 0 };
      this.syncUi();
      this.callbacks.onChange({ a: 0, b: 0 });
    };
    resetBtn.addEventListener('click', onReset);
    this.cleanups.push(() => resetBtn.removeEventListener('click', onReset));
    this.resetBtn = resetBtn;

    actionsRow.append(hintEl, resetBtn);

    card.append(header, spinModeBar, canvasWrap, readout, actionsRow);
    container.append(card);

    this.bindCanvasEvents();
    this.syncUi();
  }

  public setTipOffset(offset: TipOffsetNormalized): void {
    this.tipOffset = sanitizeOffset(offset, 0.98);
    this.syncUi();
  }

  public setConstraint(constraint: CueConstraintResult | null): void {
    this.constraint = constraint;
    this.rebuildObstructionMask();
    this.syncUi();
  }

  public setSpinMode(realistic: boolean, visible = true): void {
    this.spinModeRealistic = realistic;
    this.spinModeBarEl.hidden = !visible;
    this.spinModeBarEl.style.display = visible ? '' : 'none';
    this.spinArcadeBtn.classList.toggle('is-active', !realistic);
    this.spinArcadeBtn.setAttribute('aria-pressed', !realistic ? 'true' : 'false');
    this.spinRealisticBtn.classList.toggle('is-active', realistic);
    this.spinRealisticBtn.setAttribute('aria-pressed', realistic ? 'true' : 'false');
  }

  public getSpinModeRealistic(): boolean {
    return this.spinModeRealistic;
  }

  public destroy(): void {
    for (const cleanup of this.cleanups) {
      cleanup();
    }
    this.cleanups.length = 0;
    this.rootEl.remove();
  }

  private bindCanvasEvents(): void {
    const onPointerDown = (e: PointerEvent): void => {
      if (e.pointerType === 'mouse' && e.button !== 0) {
        return;
      }
      e.preventDefault();
      this.isDragging = true;
      this.activePointerId = e.pointerId;
      try {
        this.canvas.setPointerCapture(e.pointerId);
      } catch {
        // Ignore if pointer capture is unsupported in synthetic environments
      }
      this.updateFromClientPoint(e.clientX, e.clientY);
    };

    const onPointerMove = (e: PointerEvent): void => {
      if (!this.isDragging || e.pointerId !== this.activePointerId) {
        return;
      }
      e.preventDefault();
      this.updateFromClientPoint(e.clientX, e.clientY);
    };

    const endDrag = (e: PointerEvent): void => {
      if (!this.isDragging || e.pointerId !== this.activePointerId) {
        return;
      }
      this.isDragging = false;
      this.activePointerId = null;
      try {
        if (this.canvas.hasPointerCapture(e.pointerId)) {
          this.canvas.releasePointerCapture(e.pointerId);
        }
      } catch {
        // Ignore release errors
      }
    };

    const onDoubleClick = (e: MouseEvent): void => {
      e.preventDefault();
      this.tipOffset = { a: 0, b: 0 };
      this.syncUi();
      this.callbacks.onChange({ a: 0, b: 0 });
    };

    this.canvas.addEventListener('pointerdown', onPointerDown);
    this.canvas.addEventListener('pointermove', onPointerMove);
    this.canvas.addEventListener('pointerup', endDrag);
    this.canvas.addEventListener('pointercancel', endDrag);
    this.canvas.addEventListener('dblclick', onDoubleClick);

    this.cleanups.push(() => {
      this.canvas.removeEventListener('pointerdown', onPointerDown);
      this.canvas.removeEventListener('pointermove', onPointerMove);
      this.canvas.removeEventListener('pointerup', endDrag);
      this.canvas.removeEventListener('pointercancel', endDrag);
      this.canvas.removeEventListener('dblclick', onDoubleClick);
    });
  }

  private updateFromClientPoint(clientX: number, clientY: number): void {
    const rect = this.canvas.getBoundingClientRect();
    const width = Math.max(rect.width, 1);
    const height = Math.max(rect.height, 1);
    const x = ((clientX - rect.left) / width) * CANVAS_CSS_SIZE;
    const y = ((clientY - rect.top) / height) * CANVAS_CSS_SIZE;

    const dx = x - CENTER;
    const dy = y - CENTER;
    let a = dx / BALL_RADIUS_PX;
    let b = -(dy / BALL_RADIUS_PX);
    // Wider axis magnetic snap (±0.09R ≈ 5.6 px) so dragging pure High/Low stays exact a = 0.00R
    if (Math.abs(a) < AXIS_SNAP_THRESHOLD) {
      a = 0;
    }
    if (Math.abs(b) < AXIS_SNAP_THRESHOLD) {
      b = 0;
    }
    const rawOffset: TipOffsetNormalized = { a, b };
    this.tipOffset = sanitizeOffset(rawOffset, MAX_DRAG_RADIUS);
    this.syncUi();
    this.callbacks.onChange({ a: this.tipOffset.a, b: this.tipOffset.b });
  }

  private rebuildObstructionMask(): void {
    const constraint = this.constraint;
    if (constraint === null) {
      this.blockedMaskPath = null;
      this.blockedSampleCount = 0;
      return;
    }

    const safeR2 = constraint.maxSafeRadius * constraint.maxSafeRadius;
    const path = new Path2D();
    const cellPx = (2 * BALL_RADIUS_PX) / OBSTRUCTION_GRID_N;
    const pad = 0.35;
    let count = 0;

    for (let ix = 0; ix < OBSTRUCTION_GRID_N; ix += 1) {
      const a = -1 + ((ix + 0.5) / OBSTRUCTION_GRID_N) * 2;
      const a2 = a * a;
      for (let iy = 0; iy < OBSTRUCTION_GRID_N; iy += 1) {
        const b = 1 - ((iy + 0.5) / OBSTRUCTION_GRID_N) * 2;
        const r2 = a2 + b * b;
        if (r2 > OBSTRUCTION_DISK_MAX_R2 || r2 > safeR2) {
          continue;
        }
        const ev = constraint.evaluateTipPoint(a, b);
        if (!ev.playable) {
          const px = CENTER + a * BALL_RADIUS_PX - cellPx * 0.5;
          const py = CENTER - b * BALL_RADIUS_PX - cellPx * 0.5;
          path.rect(px - pad, py - pad, cellPx + pad * 2, cellPx + pad * 2);
          count += 1;
        }
      }
    }

    this.blockedSampleCount = count;
    this.blockedMaskPath = count > 0 ? path : null;
  }

  private syncUi(): void {
    const constraint = this.constraint;
    const maxSafeRadius =
      constraint?.maxSafeRadius ?? DEFAULT_PHYSICS_CONFIG.maxSafeTipOffsetRatio;

    // 1. Update status badge & elevation pill
    const status = statusMetaFor(constraint);
    if (this.badgeEl.textContent !== status.label) {
      this.badgeEl.textContent = status.label;
    }
    if (this.badgeEl.dataset.status !== status.key) {
      this.badgeEl.dataset.status = status.key;
    }

    const elevDeg = constraint !== null ? Math.max(0, constraint.minElevationDeg) : 0;
    const elevText = `φ = ${elevDeg.toFixed(1)}°`;
    if (this.elevationEl.textContent !== elevText) {
      this.elevationEl.textContent = elevText;
    }
    const elevatedFlag = elevDeg > 0.15 ? 'true' : 'false';
    if (this.elevationEl.dataset.elevated !== elevatedFlag) {
      this.elevationEl.dataset.elevated = elevatedFlag;
    }

    // 2. Update readout using active/effective offset
    const active = constraint !== null ? constraint.clampedTipOffset : this.tipOffset;
    const horizText = formatHorizontalOffset(active.a);
    const vertText = formatVerticalOffset(active.b);
    if (this.horizValueEl.textContent !== horizText) {
      this.horizValueEl.textContent = horizText;
    }
    if (this.vertValueEl.textContent !== vertText) {
      this.vertValueEl.textContent = vertText;
    }
    const clampedFlag = constraint?.wasClamped ? 'true' : 'false';
    if (this.readoutEl.dataset.clamped !== clampedFlag) {
      this.readoutEl.dataset.clamped = clampedFlag;
    }

    // 3. Dim reset button slightly when already dead center
    const isCenter = Math.hypot(this.tipOffset.a, this.tipOffset.b) < 0.01;
    this.resetBtn.disabled = isCenter;

    // 4. Redraw cue-ball face canvas
    this.renderCanvas(maxSafeRadius);
  }

  private renderCanvas(maxSafeRadius: number): void {
    const ctx = this.ctx;
    if (ctx === null) {
      return;
    }

    const dpr = Math.max(1, window.devicePixelRatio || 1);
    const pixelSize = Math.round(CANVAS_CSS_SIZE * dpr);
    if (this.canvas.width !== pixelSize || this.canvas.height !== pixelSize) {
      this.canvas.width = pixelSize;
      this.canvas.height = pixelSize;
    }

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, CANVAS_CSS_SIZE, CANVAS_CSS_SIZE);

    const safeRadiusPx = maxSafeRadius * BALL_RADIUS_PX;
    const naturalRadiusPx = NATURAL_ROLL_RATIO * BALL_RADIUS_PX;

    // Outer ambient shadow behind cue ball
    ctx.save();
    ctx.beginPath();
    ctx.arc(CENTER, CENTER, BALL_RADIUS_PX, 0, Math.PI * 2);
    ctx.shadowColor = 'rgba(2, 6, 23, 0.42)';
    ctx.shadowBlur = 12;
    ctx.shadowOffsetY = 4;
    ctx.fillStyle = '#ede8da';
    ctx.fill();
    ctx.restore();

    // Clipped interior of the ivory cue ball
    ctx.save();
    ctx.beginPath();
    ctx.arc(CENTER, CENTER, BALL_RADIUS_PX, 0, Math.PI * 2);
    ctx.clip();

    // 3D sphere shading gradient
    const sphereGrad = ctx.createRadialGradient(
      CENTER - 19,
      CENTER - 20,
      5,
      CENTER,
      CENTER,
      BALL_RADIUS_PX + 3
    );
    sphereGrad.addColorStop(0, '#ffffff');
    sphereGrad.addColorStop(0.45, '#f9f6ee');
    sphereGrad.addColorStop(0.8, '#e8e2d2');
    sphereGrad.addColorStop(1, '#c8bfa9');
    ctx.fillStyle = sphereGrad;
    ctx.fillRect(
      CENTER - BALL_RADIUS_PX,
      CENTER - BALL_RADIUS_PX,
      BALL_RADIUS_PX * 2,
      BALL_RADIUS_PX * 2
    );

    // Subtle specular highlight
    const specGrad = ctx.createRadialGradient(
      CENTER - 21,
      CENTER - 22,
      1,
      CENTER - 21,
      CENTER - 22,
      18
    );
    specGrad.addColorStop(0, 'rgba(255, 255, 255, 0.72)');
    specGrad.addColorStop(1, 'rgba(255, 255, 255, 0)');
    ctx.fillStyle = specGrad;
    ctx.beginPath();
    ctx.arc(CENTER - 21, CENTER - 22, 18, 0, Math.PI * 2);
    ctx.fill();

    // Subtle edge margin ring (outside playable 0.85R sphere edge)
    ctx.save();
    ctx.beginPath();
    ctx.arc(CENTER, CENTER, BALL_RADIUS_PX, 0, Math.PI * 2);
    ctx.arc(CENTER, CENTER, safeRadiusPx, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(148, 163, 184, 0.14)';
    ctx.fill('evenodd');
    ctx.restore();

    // Dynamic real-time obstruction mask inside safe strike zone
    if (this.blockedMaskPath !== null && this.blockedSampleCount > 0) {
      ctx.save();
      ctx.beginPath();
      ctx.arc(CENTER, CENTER, safeRadiusPx, 0, Math.PI * 2);
      ctx.clip();

      ctx.fillStyle = 'rgba(239, 68, 68, 0.36)';
      ctx.fill(this.blockedMaskPath);

      ctx.clip(this.blockedMaskPath);
      ctx.strokeStyle = 'rgba(220, 38, 38, 0.58)';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      const span = BALL_RADIUS_PX * 2;
      const startX = CENTER - BALL_RADIUS_PX;
      const startY = CENTER - BALL_RADIUS_PX;
      for (let offset = -span; offset <= span; offset += 6) {
        ctx.moveTo(startX + offset, startY);
        ctx.lineTo(startX + offset + span, startY + span);
      }
      ctx.stroke();
      ctx.restore();
    }

    // Fine coordinate crosshair (a = 0, b = 0) with emerald snap highlight when locked to pure axis
    const activeForCross =
      this.constraint !== null ? this.constraint.clampedTipOffset : this.tipOffset;
    const snappedVertical =
      Math.abs(activeForCross.a) < 1e-4 && Math.abs(activeForCross.b) >= 0.02;
    const snappedHorizontal =
      Math.abs(activeForCross.b) < 1e-4 && Math.abs(activeForCross.a) >= 0.02;

    ctx.save();
    ctx.strokeStyle = snappedHorizontal
      ? 'rgba(16, 185, 129, 0.72)'
      : 'rgba(71, 85, 105, 0.25)';
    ctx.lineWidth = snappedHorizontal ? 1.5 : 1;
    ctx.beginPath();
    ctx.moveTo(CENTER - BALL_RADIUS_PX + 6, CENTER);
    ctx.lineTo(CENTER + BALL_RADIUS_PX - 6, CENTER);
    ctx.stroke();

    ctx.strokeStyle = snappedVertical
      ? 'rgba(16, 185, 129, 0.72)'
      : 'rgba(71, 85, 105, 0.25)';
    ctx.lineWidth = snappedVertical ? 1.5 : 1;
    ctx.beginPath();
    ctx.moveTo(CENTER, CENTER - BALL_RADIUS_PX + 6);
    ctx.lineTo(CENTER, CENTER + BALL_RADIUS_PX - 6);
    ctx.stroke();
    ctx.restore();

    // Dashed teal natural-roll reference ring (r = 0.40R)
    ctx.save();
    ctx.strokeStyle = 'rgba(13, 148, 136, 0.78)';
    ctx.lineWidth = 1.15;
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.arc(CENTER, CENTER, naturalRadiusPx, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();

    // Dashed amber safe-strike circle (r = maxSafeRadius * R)
    ctx.save();
    ctx.strokeStyle = 'rgba(217, 119, 6, 0.88)';
    ctx.lineWidth = 1.4;
    ctx.setLineDash([4, 3]);
    ctx.beginPath();
    ctx.arc(CENTER, CENTER, safeRadiusPx, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();

    // Subtle axis hints & ring captions
    ctx.save();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = '600 10px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif';
    ctx.fillStyle = 'rgba(71, 85, 105, 0.76)';
    ctx.fillText('高', CENTER, CENTER - BALL_RADIUS_PX + 11);
    ctx.fillText('低', CENTER, CENTER + BALL_RADIUS_PX - 11);
    ctx.fillText('左', CENTER - BALL_RADIUS_PX + 11, CENTER);
    ctx.fillText('右', CENTER + BALL_RADIUS_PX - 11, CENTER);

    ctx.font = '600 8.5px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif';
    ctx.fillStyle = 'rgba(15, 118, 110, 0.90)';
    const rollLabelAngle = -Math.PI * 0.75;
    const rollLabelR = naturalRadiusPx + 9;
    ctx.fillText(
      '0.4R',
      CENTER + Math.cos(rollLabelAngle) * rollLabelR,
      CENTER + Math.sin(rollLabelAngle) * rollLabelR
    );

    ctx.fillStyle = 'rgba(180, 83, 9, 0.88)';
    const safeLabelAngle = -Math.PI * 0.25;
    const safeLabelR = Math.min(safeRadiusPx - 10, BALL_RADIUS_PX - 13);
    ctx.fillText(
      `${maxSafeRadius.toFixed(2)}R`,
      CENTER + Math.cos(safeLabelAngle) * safeLabelR,
      CENTER + Math.sin(safeLabelAngle) * safeLabelR
    );
    ctx.restore();

    // End ball clip
    ctx.restore();

    // Crisp cue-ball outer rim
    ctx.save();
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.65)';
    ctx.lineWidth = 1.25;
    ctx.beginPath();
    ctx.arc(CENTER, CENTER, BALL_RADIUS_PX, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();

    // Active and ghost leather tip markers
    const constraint = this.constraint;
    const requested = constraint !== null ? constraint.requestedTipOffset : this.tipOffset;
    const active = constraint !== null ? constraint.clampedTipOffset : this.tipOffset;

    const actX = CENTER + active.a * BALL_RADIUS_PX;
    const actY = CENTER - active.b * BALL_RADIUS_PX;

    if (constraint !== null && constraint.wasClamped) {
      const reqX = CENTER + requested.a * BALL_RADIUS_PX;
      const reqY = CENTER - requested.b * BALL_RADIUS_PX;

      // Dashed connector from requested point to clamped playable point
      ctx.save();
      ctx.strokeStyle = 'rgba(239, 68, 68, 0.72)';
      ctx.lineWidth = 1.25;
      ctx.setLineDash([3, 2.5]);
      ctx.beginPath();
      ctx.moveTo(reqX, reqY);
      ctx.lineTo(actX, actY);
      ctx.stroke();

      // Dashed ghost marker at requested offset
      ctx.fillStyle = 'rgba(239, 68, 68, 0.14)';
      ctx.strokeStyle = 'rgba(239, 68, 68, 0.85)';
      ctx.lineWidth = 1.3;
      ctx.setLineDash([2.5, 2]);
      ctx.beginPath();
      ctx.arc(reqX, reqY, 6, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }

    // Active leather tip target marker: red circle #ef4444 + white inner ring + drop shadow
    ctx.save();
    ctx.shadowColor = 'rgba(15, 23, 42, 0.36)';
    ctx.shadowBlur = 4;
    ctx.shadowOffsetY = 1.5;
    ctx.fillStyle = '#ef4444';
    ctx.beginPath();
    ctx.arc(actX, actY, 6.8, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    ctx.save();
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 1.65;
    ctx.beginPath();
    ctx.arc(actX, actY, 4.1, 0, Math.PI * 2);
    ctx.stroke();

    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(actX, actY, 1.35, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }
}
