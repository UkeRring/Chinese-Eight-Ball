import type { TableConfig } from '../config/tableConfig.js';
import { clamp, degToRad, lengthXY, radToDeg, type Vec3 } from '../physics/math.js';
import type { BallState, PocketId, TableGeometry } from '../physics/types.js';
import {
  screenToWorld,
  type AimPreview,
  type TableViewport,
} from '../renderer/types.js';

const APPROACH_EPS = 1e-9;
const TOUCH_EPS = 1e-12;
const CUSHION_BEHIND_EPS = 1e-5;
const SEGMENT_PROJ_EPS = 1e-9;
const FALLBACK_RAY_LENGTH = 3.0;
const TANGENT_EPS = 1e-4;

const BALL_SEPARATION_MARGIN = 0.0005;
const BALL_SEPARATION_MAX_ITERS = 16;

const DRAG_PICK_RADIUS_MULT = 1.75;
const AIM_DEADZONE_METERS = 0.015;
const SHIFT_MICRO_AIM_SENSITIVITY = 0.15;
const FULL_POWER_PULL_METERS = 0.38;
const MIN_STRIKE_POWER = 0.025;
const CLICK_VS_DRAG_PX = 8;

// Damped wheel/trackpad mapping (prevents jumpy 2-finger trackpad swipes)
const WHEEL_DEG_PER_PX_NORMAL = 0.014;
const WHEEL_DEG_PER_PX_FINE = 0.004;
const WHEEL_MAX_STEP_DEG_NORMAL = 0.65;
const WHEEL_MAX_STEP_DEG_FINE = 0.15;

const KEY_STEP_NORMAL_DEG = 0.5;
const KEY_STEP_FINE_DEG = 0.1;

function wrapAngleRad(angle: number): number {
  let wrapped = (angle + Math.PI) % (2 * Math.PI);
  if (wrapped < 0) {
    wrapped += 2 * Math.PI;
  }
  return wrapped - Math.PI;
}

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false;
  }
  const tag = target.tagName;
  return (
    tag === 'INPUT' ||
    tag === 'TEXTAREA' ||
    tag === 'SELECT' ||
    target.isContentEditable
  );
}

/**
 * Exact swept-circle raycast in the XY plane (z = radius) from the cue ball
 * along `aimAngle` against all active object balls, straight cushion segments,
 * and rounded pocket jaw arcs.
 */
export function computeAimPreview(
  cueBall: BallState,
  allBalls: readonly BallState[],
  aimAngle: number,
  geometry: TableGeometry,
  radius: number
): AimPreview {
  const px = cueBall.position.x;
  const py = cueBall.position.y;
  const dx = Math.cos(aimAngle);
  const dy = Math.sin(aimAngle);
  const cuePos: Vec3 = { x: px, y: py, z: radius };

  let bestT = Infinity;
  let hitKind: AimPreview['hitKind'] = 'none';
  let hitBall: BallState | null = null;

  // a) Swept-circle vs other active balls (combined radius = 2 * R)
  const twoR = 2 * radius;
  const twoRSq = twoR * twoR;

  for (const other of allBalls) {
    if (other.id === cueBall.id || other.pocketed) {
      continue;
    }

    const ocX = px - other.position.x;
    const ocY = py - other.position.y;
    const bHalf = ocX * dx + ocY * dy;
    if (bHalf >= -APPROACH_EPS) {
      continue;
    }

    const c = ocX * ocX + ocY * ocY - twoRSq;
    let t: number;

    if (c <= TOUCH_EPS) {
      t = 0;
    } else {
      const disc = bHalf * bHalf - c;
      if (disc < 0) {
        continue;
      }
      t = c / (-bHalf + Math.sqrt(disc));
    }

    if (t < bestT) {
      bestT = t;
      hitKind = 'ball';
      hitBall = other;
    }
  }

  // b) Swept-circle vs straight cushion segments
  for (const cushion of geometry.cushions) {
    const nLen = Math.hypot(cushion.normal.x, cushion.normal.y);
    if (nLen <= 1e-12) {
      continue;
    }
    const nx = cushion.normal.x / nLen;
    const ny = cushion.normal.y / nLen;

    const vN = dx * nx + dy * ny;
    if (vN >= -APPROACH_EPS) {
      continue;
    }

    const dist = (px - cushion.start.x) * nx + (py - cushion.start.y) * ny;
    if (dist < radius - CUSHION_BEHIND_EPS) {
      continue;
    }

    const t = dist <= radius ? 0 : (dist - radius) / -vN;
    if (t >= bestT) {
      continue;
    }

    const segX = cushion.end.x - cushion.start.x;
    const segY = cushion.end.y - cushion.start.y;
    const segLen = Math.hypot(segX, segY);
    if (segLen <= 1e-12) {
      continue;
    }

    const hitX = px + t * dx;
    const hitY = py + t * dy;
    const proj =
      ((hitX - cushion.start.x) * segX + (hitY - cushion.start.y) * segY) /
      segLen;
    if (proj < -SEGMENT_PROJ_EPS || proj > segLen + SEGMENT_PROJ_EPS) {
      continue;
    }

    bestT = t;
    hitKind = 'cushion';
    hitBall = null;
  }

  // c) Swept-circle vs rounded pocket jaw arcs (combined radius = R + jaw.radius)
  for (const jaw of geometry.jaws) {
    const ocX = px - jaw.center.x;
    const ocY = py - jaw.center.y;
    const bHalf = ocX * dx + ocY * dy;
    if (bHalf >= -APPROACH_EPS) {
      continue;
    }

    const rSum = radius + jaw.radius;
    const c = ocX * ocX + ocY * ocY - rSum * rSum;
    let t: number;

    if (c <= TOUCH_EPS) {
      t = 0;
    } else {
      const disc = bHalf * bHalf - c;
      if (disc < 0) {
        continue;
      }
      t = c / (-bHalf + Math.sqrt(disc));
    }

    if (t < bestT) {
      bestT = t;
      hitKind = 'cushion';
      hitBall = null;
    }
  }

  const tHit = Number.isFinite(bestT) ? bestT : FALLBACK_RAY_LENGTH;
  const ghostPos: Vec3 = {
    x: px + tHit * dx,
    y: py + tHit * dy,
    z: radius,
  };

  if (hitKind === 'ball' && hitBall !== null) {
    const rawObjX = hitBall.position.x - ghostPos.x;
    const rawObjY = hitBall.position.y - ghostPos.y;
    const rawObjLen = Math.hypot(rawObjX, rawObjY);

    const objectDir: Vec3 =
      rawObjLen > 1e-12
        ? { x: rawObjX / rawObjLen, y: rawObjY / rawObjLen, z: 0 }
        : { x: dx, y: dy, z: 0 };

    const dotDO = dx * objectDir.x + dy * objectDir.y;
    const cosCut = clamp(dotDO, 0, 1);
    const cutAngleDeg = radToDeg(Math.acos(cosCut));

    const tRaw: Vec3 = {
      x: dx - dotDO * objectDir.x,
      y: dy - dotDO * objectDir.y,
      z: 0,
    };
    const tLen = lengthXY(tRaw);
    const tangentDir: Vec3 | null =
      tLen > TANGENT_EPS
        ? { x: tRaw.x / tLen, y: tRaw.y / tLen, z: 0 }
        : null;

    return {
      cuePos,
      ghostPos,
      hitKind: 'ball',
      targetBallId: hitBall.id,
      targetBallPos: {
        x: hitBall.position.x,
        y: hitBall.position.y,
        z: radius,
      },
      objectDir,
      tangentDir,
      cutAngleDeg,
    };
  }

  return {
    cuePos,
    ghostPos,
    hitKind,
    targetBallId: null,
    targetBallPos: null,
    objectDir: null,
    tangentDir: null,
    cutAngleDeg: null,
  };
}

export interface BallClampBounds {
  minX?: number;
  maxX?: number;
  minY?: number;
  maxY?: number;
}

/**
 * Clamps a dragged ball position within the cushion playing bounds (and optional
 * tighter region bounds such as `maxX = table.headStringX` for kitchen ball-in-hand)
 * while iteratively separating it from all other active balls by at least
 * `2 * R + 0.0005` m — guaranteed non-overlapping with zero sudden teleports.
 */
export function clampBallPositionOnTable(
  x: number,
  y: number,
  movingBallId: number,
  balls: readonly BallState[],
  table: TableConfig,
  bounds?: BallClampBounds
): { x: number; y: number } {
  const halfL = table.length / 2;
  const halfW = table.width / 2;
  const radius = table.ballRadius;

  const minX = Math.max(-halfL + radius, bounds?.minX ?? -Infinity);
  const maxX = Math.min(halfL - radius, bounds?.maxX ?? Infinity);
  const minY = Math.max(-halfW + radius, bounds?.minY ?? -Infinity);
  const maxY = Math.min(halfW - radius, bounds?.maxY ?? Infinity);
  const minDist = 2 * radius + BALL_SEPARATION_MARGIN;

  let cx = clamp(x, minX, maxX);
  let cy = clamp(y, minY, maxY);

  const hasOverlap = (px: number, py: number): boolean => {
    for (const other of balls) {
      if (other.id === movingBallId || other.pocketed) {
        continue;
      }
      if (Math.hypot(px - other.position.x, py - other.position.y) < minDist - 1e-6) {
        return true;
      }
    }
    return false;
  };

  for (let iter = 0; iter < BALL_SEPARATION_MAX_ITERS; iter++) {
    let separated = false;

    for (const other of balls) {
      if (other.id === movingBallId || other.pocketed) {
        continue;
      }

      const dx = cx - other.position.x;
      const dy = cy - other.position.y;
      const dist = Math.hypot(dx, dy);

      if (dist < minDist) {
        if (dist > 1e-9) {
          let ux = dx / dist;
          let uy = dy / dist;
          // If pushing outward would immediately slam into maxX (e.g. head-string boundary),
          // bias smoothly laterally/leftward along the boundary rather than stalling.
          if (other.position.x + ux * minDist > maxX && ux > 0.2) {
            ux = -Math.abs(ux) * 0.5;
            uy = uy >= 0 ? Math.max(0.5, uy) : Math.min(-0.5, uy);
            const norm = Math.hypot(ux, uy) || 1;
            ux /= norm;
            uy /= norm;
          }
          cx = other.position.x + ux * minDist;
          cy = other.position.y + uy * minDist;
        } else {
          // Coincident: nudge cleanly inward toward the allowed zone center
          const zoneCenterX = (minX + maxX) * 0.5;
          const zoneCenterY = (minY + maxY) * 0.5;
          const toCenterX = zoneCenterX - other.position.x;
          const toCenterY = zoneCenterY - other.position.y;
          const toCenterLen = Math.hypot(toCenterX, toCenterY);
          if (toCenterLen > 1e-6) {
            cx = other.position.x + (toCenterX / toCenterLen) * minDist;
            cy = other.position.y + (toCenterY / toCenterLen) * minDist;
          } else {
            cx = clamp(other.position.x - minDist, minX, maxX);
            cy = other.position.y;
          }
        }
        cx = clamp(cx, minX, maxX);
        cy = clamp(cy, minY, maxY);
        separated = true;
      }
    }

    if (!separated) {
      break;
    }
  }

  // Spiral local search fallback only if tightly wedged between boundary + multiple balls
  if (hasOverlap(cx, cy)) {
    const startX = cx;
    const startY = cy;
    outer: for (let ring = 1; ring <= 14; ring++) {
      const r = ring * radius * 0.65;
      const steps = 16;
      for (let i = 0; i < steps; i++) {
        const ang = (i / steps) * Math.PI * 2;
        const candX = clamp(startX + Math.cos(ang) * r, minX, maxX);
        const candY = clamp(startY + Math.sin(ang) * r, minY, maxY);
        if (!hasOverlap(candX, candY)) {
          cx = candX;
          cy = candY;
          break outer;
        }
      }
    }
  }

  return { x: cx, y: cy };
}

export interface TableInputCallbacks {
  getViewport: () => TableViewport;
  getBalls: () => readonly BallState[];
  getAimAngle: () => number;
  canShoot: () => boolean;
  /** Optional separation from canShoot: true when aiming is allowed even before striking (e.g. 8-ball pocket call) */
  canAim?: () => boolean;
  isMoveBallsMode: () => boolean;
  /** Tencent/8-Ball-Pool style aim lock state */
  isAimLocked?: () => boolean;
  onAimLockChange?: (locked: boolean) => void;
  /** Legacy fallback: allow direct canvas pull-back charging (defaults to false when aim locking is enabled) */
  allowCanvasDragCharge?: () => boolean;
  onAimAngleChange: (angleRad: number) => void;
  onChargeChange: (power: number, isCharging: boolean) => void;
  onStrike: (power: number) => void;
  onMoveBall: (ballId: number, x: number, y: number) => void;
  onDragBallStateChange: (ballId: number | null) => void;
  onCancelCharge: () => void;
  /** Optional match hook: allow dragging the cue ball directly when ball-in-hand is active */
  isCueBallInHand?: () => boolean;
  /** Optional match hook: custom clamp for cue ball (e.g. behind head string on break) */
  constrainCueBallPosition?: (x: number, y: number) => { x: number; y: number };
  /** Optional match hook: returns geometry for pocket hit-testing during 8-ball pocket call */
  getGeometry?: () => TableGeometry;
  isPocketCallActive?: () => boolean;
  onSelectPocket?: (pocketId: PocketId) => void;
}

export class TableInputController {
  private readonly canvas: HTMLCanvasElement;
  private readonly table: TableConfig;
  private readonly callbacks: TableInputCallbacks;

  private isCharging = false;
  private chargeAimAngle = 0;
  private chargeStartWorld: { x: number; y: number } = { x: 0, y: 0 };
  private chargePower = 0;

  // Click-to-lock & drag-to-nudge aim tracking
  private isTablePointerDown = false;
  private pointerDownClient: { x: number; y: number } = { x: 0, y: 0 };
  private pointerDraggedBeyondClick = false;
  private dragBaseAimAngle = 0;
  private dragStartPointerAngle: number | null = null;

  private draggingBallId: number | null = null;
  private activePointerId: number | null = null;
  private lastAimWorld: { x: number; y: number } | null = null;
  private hoveringCueBallInHand = false;
  private hoveringPocketCall = false;
  private altKeyHeld = false;
  private suppressContextMenuUntil = 0;

  constructor(
    canvas: HTMLCanvasElement,
    table: TableConfig,
    callbacks: TableInputCallbacks
  ) {
    this.canvas = canvas;
    this.table = table;
    this.callbacks = callbacks;

    this.canvas.addEventListener('pointerdown', this.handlePointerDown);
    this.canvas.addEventListener('pointermove', this.handlePointerMove);
    this.canvas.addEventListener('pointerup', this.handlePointerUp);
    this.canvas.addEventListener('pointercancel', this.handlePointerCancel);
    this.canvas.addEventListener('pointerenter', this.handlePointerEnter);
    this.canvas.addEventListener('pointerleave', this.handlePointerLeave);
    this.canvas.addEventListener('wheel', this.handleWheel, { passive: false });
    this.canvas.addEventListener('contextmenu', this.handleContextMenu);
    window.addEventListener('keydown', this.handleKeyDown);
    window.addEventListener('keyup', this.handleKeyUp);
    window.addEventListener('blur', this.handleWindowBlur);
    document.addEventListener('visibilitychange', this.handleVisibilityChange);

    this.updateCursor(false);
  }

  public destroy(): void {
    if (this.activePointerId !== null) {
      this.safeReleasePointerCapture(this.activePointerId);
    }

    this.canvas.removeEventListener('pointerdown', this.handlePointerDown);
    this.canvas.removeEventListener('pointermove', this.handlePointerMove);
    this.canvas.removeEventListener('pointerup', this.handlePointerUp);
    this.canvas.removeEventListener('pointercancel', this.handlePointerCancel);
    this.canvas.removeEventListener('pointerenter', this.handlePointerEnter);
    this.canvas.removeEventListener('pointerleave', this.handlePointerLeave);
    this.canvas.removeEventListener('wheel', this.handleWheel);
    this.canvas.removeEventListener('contextmenu', this.handleContextMenu);
    window.removeEventListener('keydown', this.handleKeyDown);
    window.removeEventListener('keyup', this.handleKeyUp);
    window.removeEventListener('blur', this.handleWindowBlur);
    document.removeEventListener('visibilitychange', this.handleVisibilityChange);

    this.resetAllPointerStates(false);
    this.canvas.style.cursor = '';
  }

  private canAimNow(): boolean {
    return this.callbacks.canAim ? this.callbacks.canAim() : this.callbacks.canShoot();
  }

  private isLockedNow(): boolean {
    return this.callbacks.isAimLocked ? this.callbacks.isAimLocked() : false;
  }

  private usesAimLockFlow(): boolean {
    if (this.callbacks.allowCanvasDragCharge) {
      return !this.callbacks.allowCanvasDragCharge();
    }
    return typeof this.callbacks.onAimLockChange === 'function';
  }

  private eventToWorld(e: PointerEvent): { x: number; y: number } {
    const rect = this.canvas.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    return screenToWorld(this.callbacks.getViewport(), sx, sy);
  }

  private getCueBall(): BallState | null {
    for (const ball of this.callbacks.getBalls()) {
      if ((ball.id === 0 || ball.group === 'cue') && !ball.pocketed) {
        return ball;
      }
    }
    return null;
  }

  private isPointNearPocketCall(wx: number, wy: number, radiusMult = 1.9): PocketId | null {
    if (!this.callbacks.isPocketCallActive?.() || !this.callbacks.getGeometry) {
      return null;
    }
    const geom = this.callbacks.getGeometry();
    for (const pocket of geom.pockets) {
      if (Math.hypot(wx - pocket.center.x, wy - pocket.center.y) <= pocket.dropRadius * radiusMult) {
        return pocket.id;
      }
    }
    return null;
  }

  private isPointOnCueBall(wx: number, wy: number): boolean {
    const cueBall = this.getCueBall();
    if (!cueBall) {
      return false;
    }
    return (
      Math.hypot(wx - cueBall.position.x, wy - cueBall.position.y) <=
      DRAG_PICK_RADIUS_MULT * this.table.ballRadius
    );
  }

  private findNearestBall(wx: number, wy: number): BallState | null {
    const maxDist = DRAG_PICK_RADIUS_MULT * this.table.ballRadius;
    let bestBall: BallState | null = null;
    let bestDist = maxDist;

    for (const ball of this.callbacks.getBalls()) {
      if (ball.pocketed) {
        continue;
      }
      const dist = Math.hypot(ball.position.x - wx, ball.position.y - wy);
      if (dist <= bestDist) {
        bestDist = dist;
        bestBall = ball;
      }
    }

    return bestBall;
  }

  private safeSetPointerCapture(pointerId: number): void {
    try {
      if (typeof this.canvas.setPointerCapture === 'function') {
        this.canvas.setPointerCapture(pointerId);
      }
    } catch {
      // Ignore synthetic or already-ended pointers
    }
  }

  private safeReleasePointerCapture(pointerId: number): void {
    try {
      if (typeof this.canvas.releasePointerCapture === 'function') {
        if (
          typeof this.canvas.hasPointerCapture !== 'function' ||
          this.canvas.hasPointerCapture(pointerId)
        ) {
          this.canvas.releasePointerCapture(pointerId);
        }
      }
    } catch {
      // Ignore if pointer was not captured or already released
    }
  }

  private resetAllPointerStates(notifyCancel: boolean): void {
    if (this.activePointerId !== null) {
      this.safeReleasePointerCapture(this.activePointerId);
    }
    const wasCharging = this.isCharging;
    const wasDragging = this.draggingBallId !== null;

    this.isCharging = false;
    this.chargePower = 0;
    this.isTablePointerDown = false;
    this.pointerDraggedBeyondClick = false;
    this.dragStartPointerAngle = null;
    this.draggingBallId = null;
    this.activePointerId = null;
    this.lastAimWorld = null;
    this.hoveringCueBallInHand = false;
    this.hoveringPocketCall = false;
    this.altKeyHeld = false;

    if (wasCharging) {
      this.callbacks.onChargeChange(0, false);
      if (notifyCancel) {
        this.callbacks.onCancelCharge();
      }
    }
    if (wasDragging) {
      this.callbacks.onDragBallStateChange(null);
    }
    this.updateCursor(false);
  }

  private cancelCharge(): void {
    if (!this.isCharging) {
      return;
    }
    if (this.activePointerId !== null) {
      this.safeReleasePointerCapture(this.activePointerId);
    }
    this.isCharging = false;
    this.chargePower = 0;
    this.activePointerId = null;
    this.lastAimWorld = null;
    this.callbacks.onChargeChange(0, false);
    this.callbacks.onCancelCharge();
    this.updateCursor(this.altKeyHeld);
  }

  private finishBallDrag(): void {
    if (this.draggingBallId === null) {
      return;
    }
    if (this.activePointerId !== null) {
      this.safeReleasePointerCapture(this.activePointerId);
    }
    this.draggingBallId = null;
    this.activePointerId = null;
    this.lastAimWorld = null;
    this.callbacks.onDragBallStateChange(null);
    this.updateCursor(this.altKeyHeld);
  }

  private updateCursor(altKey: boolean): void {
    if (this.draggingBallId !== null || this.isCharging) {
      this.canvas.style.cursor = 'grabbing';
      return;
    }
    if (this.callbacks.isMoveBallsMode() || altKey || this.hoveringCueBallInHand) {
      this.canvas.style.cursor = 'grab';
      return;
    }
    if (this.hoveringPocketCall) {
      this.canvas.style.cursor = 'pointer';
      return;
    }
    if (this.canAimNow()) {
      this.canvas.style.cursor = this.isLockedNow() ? 'pointer' : 'crosshair';
      return;
    }
    this.canvas.style.cursor = 'default';
  }

  private readonly handleWindowBlur = (): void => {
    this.resetAllPointerStates(true);
  };

  private readonly handleVisibilityChange = (): void => {
    if (document.hidden) {
      this.resetAllPointerStates(true);
    }
  };

  private readonly handlePointerDown = (e: PointerEvent): void => {
    this.altKeyHeld = e.altKey;

    // Right-click cancels charge or unlocks locked aim cleanly
    if (e.button === 2) {
      if (this.isCharging) {
        e.preventDefault();
        this.suppressContextMenuUntil = performance.now() + 500;
        this.cancelCharge();
      } else if (this.usesAimLockFlow() && this.isLockedNow()) {
        e.preventDefault();
        this.suppressContextMenuUntil = performance.now() + 500;
        this.callbacks.onAimLockChange?.(false);
        this.updateCursor(e.altKey);
      }
      return;
    }

    if (e.button !== 0) {
      return;
    }

    if (this.draggingBallId !== null || this.isCharging || this.isTablePointerDown) {
      return;
    }

    const world = this.eventToWorld(e);

    // 1. Direct pocket click during 8-ball pocket calling
    const clickedPocket = this.isPointNearPocketCall(world.x, world.y, 1.85);
    if (clickedPocket !== null) {
      e.preventDefault();
      this.callbacks.onSelectPocket?.(clickedPocket);
      return;
    }

    // 2. Sandbox free-drag ball placement
    const moveMode = this.callbacks.isMoveBallsMode() || e.altKey;
    if (moveMode) {
      const targetBall = this.findNearestBall(world.x, world.y);
      if (targetBall !== null) {
        e.preventDefault();
        this.draggingBallId = targetBall.id;
        this.activePointerId = e.pointerId;
        this.lastAimWorld = null;
        this.safeSetPointerCapture(e.pointerId);
        this.callbacks.onDragBallStateChange(targetBall.id);
        this.updateCursor(e.altKey);
      }
      return;
    }

    // 3. Ball-in-hand cue ball dragging
    if (this.callbacks.isCueBallInHand?.() && this.isPointOnCueBall(world.x, world.y)) {
      const cueBall = this.getCueBall();
      if (cueBall !== null) {
        e.preventDefault();
        this.draggingBallId = cueBall.id;
        this.activePointerId = e.pointerId;
        this.lastAimWorld = null;
        this.safeSetPointerCapture(e.pointerId);
        this.callbacks.onDragBallStateChange(cueBall.id);
        this.updateCursor(e.altKey);
        return;
      }
    }

    // 4. Tencent-style Aim Lock / Drag-to-Nudge flow
    if (this.usesAimLockFlow()) {
      if (!this.canAimNow()) {
        this.updateCursor(e.altKey);
        return;
      }
      const cueBall = this.getCueBall();
      if (cueBall === null) {
        return;
      }

      e.preventDefault();
      this.isTablePointerDown = true;
      this.pointerDraggedBeyondClick = false;
      this.pointerDownClient = { x: e.clientX, y: e.clientY };
      this.dragBaseAimAngle = this.callbacks.getAimAngle();
      const startDist = Math.hypot(
        world.x - cueBall.position.x,
        world.y - cueBall.position.y
      );
      // Fix P1-5: If pointer starts inside AIM_DEADZONE_METERS of cue center,
      // defer anchor polar angle until pointer exits the deadzone to prevent 1st-frame angle jump!
      this.dragStartPointerAngle =
        startDist > AIM_DEADZONE_METERS
          ? Math.atan2(world.y - cueBall.position.y, world.x - cueBall.position.x)
          : null;
      this.activePointerId = e.pointerId;
      this.safeSetPointerCapture(e.pointerId);
      this.updateCursor(e.altKey);
      return;
    }

    // 5. Legacy canvas pullback charging (only if aim-lock flow is explicitly disabled)
    if (!this.callbacks.canShoot()) {
      this.updateCursor(e.altKey);
      return;
    }

    const cueBall = this.getCueBall();
    if (cueBall === null) {
      return;
    }

    e.preventDefault();
    this.chargeAimAngle = this.callbacks.getAimAngle();
    this.chargeStartWorld = world;
    this.isCharging = true;
    this.chargePower = 0;
    this.activePointerId = e.pointerId;
    this.safeSetPointerCapture(e.pointerId);
    this.callbacks.onChargeChange(0, true);
    this.updateCursor(e.altKey);
  };

  private readonly handlePointerMove = (e: PointerEvent): void => {
    this.altKeyHeld = e.altKey;
    const world = this.eventToWorld(e);

    // 1. Active ball drag (sandbox or ball-in-hand)
    if (this.draggingBallId !== null) {
      if (this.activePointerId !== null && e.pointerId !== this.activePointerId) {
        return;
      }
      let clamped: { x: number; y: number };
      if (
        this.draggingBallId === 0 &&
        this.callbacks.isCueBallInHand?.() &&
        this.callbacks.constrainCueBallPosition
      ) {
        clamped = this.callbacks.constrainCueBallPosition(world.x, world.y);
      } else {
        clamped = clampBallPositionOnTable(
          world.x,
          world.y,
          this.draggingBallId,
          this.callbacks.getBalls(),
          this.table
        );
      }
      this.callbacks.onMoveBall(this.draggingBallId, clamped.x, clamped.y);
      this.updateCursor(e.altKey);
      return;
    }

    // 2. Active legacy canvas charging
    if (this.isCharging) {
      if (this.activePointerId !== null && e.pointerId !== this.activePointerId) {
        return;
      }
      if (!this.callbacks.canShoot() || this.callbacks.isMoveBallsMode()) {
        this.cancelCharge();
        return;
      }
      const dx = world.x - this.chargeStartWorld.x;
      const dy = world.y - this.chargeStartWorld.y;
      const pullMeters =
        dx * -Math.cos(this.chargeAimAngle) + dy * -Math.sin(this.chargeAimAngle);
      const power = clamp(pullMeters / FULL_POWER_PULL_METERS, 0, 1);
      this.chargePower = power;
      this.callbacks.onChargeChange(power, true);
      this.updateCursor(e.altKey);
      return;
    }

    // 3. Active click-or-drag on table in aim-lock flow
    if (this.isTablePointerDown) {
      if (this.activePointerId !== null && e.pointerId !== this.activePointerId) {
        return;
      }
      const movePx = Math.hypot(
        e.clientX - this.pointerDownClient.x,
        e.clientY - this.pointerDownClient.y
      );
      if (movePx > CLICK_VS_DRAG_PX) {
        this.pointerDraggedBeyondClick = true;
      }
      if (this.pointerDraggedBeyondClick && this.canAimNow()) {
        const cueBall = this.getCueBall();
        if (cueBall) {
          const dx = world.x - cueBall.position.x;
          const dy = world.y - cueBall.position.y;
          if (Math.hypot(dx, dy) > AIM_DEADZONE_METERS) {
            const curAngle = Math.atan2(dy, dx);
            if (this.dragStartPointerAngle === null) {
              this.dragStartPointerAngle = curAngle;
              this.dragBaseAimAngle = this.callbacks.getAimAngle();
            } else {
              const sensitivity = e.shiftKey ? SHIFT_MICRO_AIM_SENSITIVITY : this.isLockedNow() ? 0.35 : 1.0;
              const delta = wrapAngleRad(curAngle - this.dragStartPointerAngle);
              const nextAngle = wrapAngleRad(this.dragBaseAimAngle + delta * sensitivity);
              this.callbacks.onAimAngleChange(nextAngle);
            }
          }
        }
      }
      this.updateCursor(e.altKey);
      return;
    }

    // Update grab/pocket cursors cleanly
    this.hoveringCueBallInHand =
      Boolean(this.callbacks.isCueBallInHand?.()) &&
      this.isPointOnCueBall(world.x, world.y);
    this.hoveringPocketCall =
      this.isPointNearPocketCall(world.x, world.y, 2.2) !== null;

    this.updateCursor(e.altKey);

    // 4. Hover-aim ONLY when unlocked, allowed to aim, and NOT hovering a pocket call ring (Fixes P1-5)
    if (
      !this.canAimNow() ||
      this.isLockedNow() ||
      this.hoveringPocketCall ||
      this.callbacks.isMoveBallsMode() ||
      e.altKey
    ) {
      return;
    }

    const cueBall = this.getCueBall();
    if (cueBall === null) {
      return;
    }

    const dx = world.x - cueBall.position.x;
    const dy = world.y - cueBall.position.y;
    const dist = Math.hypot(dx, dy);

    if (dist <= AIM_DEADZONE_METERS) {
      return;
    }

    const rawAngle = Math.atan2(dy, dx);

    if (e.shiftKey && this.lastAimWorld !== null) {
      const prevDx = this.lastAimWorld.x - cueBall.position.x;
      const prevDy = this.lastAimWorld.y - cueBall.position.y;
      if (Math.hypot(prevDx, prevDy) > AIM_DEADZONE_METERS) {
        const prevRawAngle = Math.atan2(prevDy, prevDx);
        const deltaAngle = wrapAngleRad(rawAngle - prevRawAngle);
        const nextAngle = wrapAngleRad(
          this.callbacks.getAimAngle() + deltaAngle * SHIFT_MICRO_AIM_SENSITIVITY
        );
        this.callbacks.onAimAngleChange(nextAngle);
      }
    } else {
      this.callbacks.onAimAngleChange(rawAngle);
    }

    this.lastAimWorld = world;
  };

  private readonly handlePointerUp = (e: PointerEvent): void => {
    this.altKeyHeld = e.altKey;

    if (this.draggingBallId !== null) {
      if (this.activePointerId !== null && e.pointerId !== this.activePointerId) {
        return;
      }
      this.finishBallDrag();
      return;
    }

    if (this.isTablePointerDown) {
      if (this.activePointerId !== null && e.pointerId !== this.activePointerId) {
        return;
      }
      const wasClick = !this.pointerDraggedBeyondClick;
      this.safeReleasePointerCapture(e.pointerId);
      this.isTablePointerDown = false;
      this.pointerDraggedBeyondClick = false;
      this.activePointerId = null;
      this.lastAimWorld = null;

      if (wasClick && this.canAimNow()) {
        // Single click on table toggles aim lock!
        this.callbacks.onAimLockChange?.(!this.isLockedNow());
      }
      this.updateCursor(e.altKey);
      return;
    }

    if (this.isCharging) {
      if (this.activePointerId !== null && e.pointerId !== this.activePointerId) {
        return;
      }
      if (e.button !== 0) {
        return;
      }

      const finalPower = this.chargePower;
      this.safeReleasePointerCapture(e.pointerId);
      this.isCharging = false;
      this.chargePower = 0;
      this.activePointerId = null;
      this.lastAimWorld = null;
      this.callbacks.onChargeChange(0, false);

      if (
        finalPower >= MIN_STRIKE_POWER &&
        this.callbacks.canShoot() &&
        !this.callbacks.isMoveBallsMode()
      ) {
        this.callbacks.onStrike(finalPower);
      } else {
        this.callbacks.onCancelCharge();
      }
      this.updateCursor(e.altKey);
    }
  };

  private readonly handlePointerCancel = (e: PointerEvent): void => {
    this.altKeyHeld = e.altKey;

    if (this.draggingBallId !== null) {
      if (this.activePointerId !== null && e.pointerId !== this.activePointerId) {
        return;
      }
      this.finishBallDrag();
      return;
    }

    if (this.isTablePointerDown) {
      if (this.activePointerId !== null && e.pointerId !== this.activePointerId) {
        return;
      }
      this.safeReleasePointerCapture(e.pointerId);
      this.isTablePointerDown = false;
      this.pointerDraggedBeyondClick = false;
      this.activePointerId = null;
      this.updateCursor(e.altKey);
      return;
    }

    if (this.isCharging) {
      if (this.activePointerId !== null && e.pointerId !== this.activePointerId) {
        return;
      }
      this.cancelCharge();
    }
  };

  private readonly handlePointerEnter = (e: PointerEvent): void => {
    this.altKeyHeld = e.altKey;
    this.updateCursor(e.altKey);
  };

  private readonly handlePointerLeave = (e: PointerEvent): void => {
    this.altKeyHeld = e.altKey;
    this.hoveringCueBallInHand = false;
    this.hoveringPocketCall = false;
    if (!this.isCharging && this.draggingBallId === null && !this.isTablePointerDown) {
      this.lastAimWorld = null;
    }
    this.updateCursor(e.altKey);
  };

  private readonly handleWheel = (e: WheelEvent): void => {
    if (
      this.isCharging ||
      this.draggingBallId !== null ||
      this.callbacks.isMoveBallsMode() ||
      !this.canAimNow()
    ) {
      return;
    }
    if (e.deltaY === 0) {
      return;
    }

    e.preventDefault();
    const rawPx = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
    const degPerPx = e.shiftKey ? WHEEL_DEG_PER_PX_FINE : WHEEL_DEG_PER_PX_NORMAL;
    const maxStep = e.shiftKey ? WHEEL_MAX_STEP_DEG_FINE : WHEEL_MAX_STEP_DEG_NORMAL;
    const deltaDeg = clamp(-rawPx * degPerPx, -maxStep, maxStep);
    const nextAngle = wrapAngleRad(this.callbacks.getAimAngle() + degToRad(deltaDeg));
    this.callbacks.onAimAngleChange(nextAngle);
  };

  private readonly handleContextMenu = (e: MouseEvent): void => {
    if (this.isCharging) {
      e.preventDefault();
      this.cancelCharge();
      return;
    }
    if (performance.now() <= this.suppressContextMenuUntil) {
      e.preventDefault();
      this.suppressContextMenuUntil = 0;
    }
  };

  private readonly handleKeyDown = (e: KeyboardEvent): void => {
    if (e.key === 'Alt') {
      this.altKeyHeld = true;
      this.updateCursor(true);
    }

    if (e.key === 'Escape') {
      if (this.isCharging) {
        e.preventDefault();
        this.cancelCharge();
        return;
      }
      if (this.usesAimLockFlow() && this.isLockedNow()) {
        e.preventDefault();
        this.callbacks.onAimLockChange?.(false);
        this.updateCursor(e.altKey);
        return;
      }
    }

    if (
      isEditableElement(e.target) ||
      isEditableElement(document.activeElement)
    ) {
      return;
    }

    if ((e.key === 'l' || e.key === 'L') && this.usesAimLockFlow() && this.canAimNow()) {
      e.preventDefault();
      this.callbacks.onAimLockChange?.(!this.isLockedNow());
      this.updateCursor(e.altKey);
      return;
    }

    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') {
      return;
    }

    if (
      this.isCharging ||
      this.draggingBallId !== null ||
      this.callbacks.isMoveBallsMode() ||
      !this.canAimNow()
    ) {
      return;
    }

    e.preventDefault();
    const step = degToRad(
      e.shiftKey ? KEY_STEP_FINE_DEG : KEY_STEP_NORMAL_DEG
    );
    const delta = e.key === 'ArrowLeft' ? step : -step;
    const nextAngle = wrapAngleRad(this.callbacks.getAimAngle() + delta);
    this.callbacks.onAimAngleChange(nextAngle);
  };

  private readonly handleKeyUp = (e: KeyboardEvent): void => {
    if (e.key === 'Alt') {
      this.altKeyHeld = false;
    }
    this.updateCursor(e.altKey);
  };
}
