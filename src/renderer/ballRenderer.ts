import { clamp, quatRotateVec3, vec3, type Vec3 } from '../physics/math.js';
import type { BallState } from '../physics/types.js';
import { worldToScreen, type TableViewport } from './types.js';

/** Authentic Aramith Chinese 8-Ball color palette (cue + 1..15) */
export const BALL_COLORS: Record<number, string> = {
  0: '#f5f2e9',
  1: '#eab308',
  2: '#2563eb',
  3: '#dc2626',
  4: '#6d28d9',
  5: '#ea580c',
  6: '#15803d',
  7: '#7f1d1d',
  8: '#141417',
  9: '#eab308',
  10: '#2563eb',
  11: '#dc2626',
  12: '#6d28d9',
  13: '#ea580c',
  14: '#15803d',
  15: '#7f1d1d',
};

const CUE_MEASLES_DIRS: readonly Vec3[] = [
  vec3(1, 0, 0),
  vec3(-1, 0, 0),
  vec3(0, 1, 0),
  vec3(0, -1, 0),
  vec3(0, 0, 1),
  vec3(0, 0, -1),
];

const NUMBER_DISK_FACES: ReadonlyArray<{
  readonly normal: Vec3;
  readonly tx: Vec3;
  readonly ty: Vec3;
}> = [
  { normal: vec3(0, 0, 1), tx: vec3(1, 0, 0), ty: vec3(0, 1, 0) },
  { normal: vec3(0, 0, -1), tx: vec3(-1, 0, 0), ty: vec3(0, 1, 0) },
];

export const STRIPE_CAP_HALF_ANGLE = (54 * Math.PI) / 180;
const CLIPPED_CAP_SEGMENTS = 28;
const CAP_BOUNDARY_EPS = 1e-10;

export type StripeCapGeometry =
  | {
      readonly kind: 'hidden';
      readonly areaFraction: number;
    }
  | {
      readonly kind: 'full';
      /** Canvas rotation angle (rad) aligning local +u with projected pole P_xy */
      readonly screenAngle: number;
      /** Projected ellipse center along local +u (in unit-ball radii) */
      readonly centerU: number;
      /** Semi-axis along local u (in unit-ball radii) */
      readonly radiusU: number;
      /** Semi-axis along local v (in unit-ball radii) */
      readonly radiusV: number;
      /** Exact visible projected area as a fraction of the unit ball disk (area / pi) */
      readonly areaFraction: number;
    }
  | {
      readonly kind: 'clipped';
      /** Canvas rotation angle (rad) aligning local +u with projected pole P_xy */
      readonly screenAngle: number;
      readonly cosPhi: number;
      readonly sinPhi: number;
      readonly capCos: number;
      readonly capSin: number;
      /** Front-hemisphere rim parameter half-range theta in [-theta0, +theta0] */
      readonly theta0: number;
      /** Silhouette intersection u-coordinate c / sinPhi (strictly in [capCos, 1)) */
      readonly u0: number;
      /** Silhouette intersection v-magnitude sqrt(1 - u0^2) */
      readonly v0: number;
      /** Outer silhouette circular arc half-span acos(u0) in (0, capHalfAngle] */
      readonly psi0: number;
      /** Exact visible projected area as a fraction of the unit ball disk (area / pi) */
      readonly areaFraction: number;
    };

/**
 * Singularity-free analytical orthographic projection of a spherical polar cap
 * (half-angle `capHalfAngle` around unit vector `pole`) onto the visible front
 * hemisphere (z >= 0) of a unit ball.
 */
export function computeStripeCapGeometry(
  pole: Vec3,
  capHalfAngle: number = STRIPE_CAP_HALF_ANGLE
): StripeCapGeometry {
  const len = Math.hypot(pole.x, pole.y, pole.z);
  if (!Number.isFinite(len) || len <= 1e-12) {
    return { kind: 'hidden', areaFraction: 0 };
  }

  const px = pole.x / len;
  const py = pole.y / len;
  const pz = clamp(pole.z / len, -1, 1);

  const c = Math.cos(capHalfAngle);
  const s = Math.sin(capHalfAngle);

  // Case A: Entire polar cap lies strictly on the hidden back hemisphere (z <= 0)
  if (pz <= -s + CAP_BOUNDARY_EPS) {
    return { kind: 'hidden', areaFraction: 0 };
  }

  const lenXY = Math.hypot(px, py);
  const screenAngle = lenXY > 1e-9 ? Math.atan2(-py, px) : 0;

  // Case B: Entire polar cap rim lies on the front hemisphere -> pure ellipse
  if (pz >= s - CAP_BOUNDARY_EPS) {
    const radiusU = s * pz;
    const radiusV = s;
    return {
      kind: 'full',
      screenAngle,
      centerU: c * lenXY,
      radiusU,
      radiusV,
      areaFraction: radiusU * radiusV,
    };
  }

  // Case C: Cap crosses the silhouette limb z = 0.
  // Because |pz| < s, sinPhi = sqrt(1 - pz^2) > c > 0 -> zero singularities everywhere.
  const cosPhi = pz;
  const sinPhi = Math.sqrt(Math.max(0, 1 - cosPhi * cosPhi));
  const cosTheta0 = clamp(-(c * cosPhi) / (s * sinPhi), -1, 1);
  const theta0 = Math.acos(cosTheta0);
  const u0 = clamp(c / sinPhi, 0, 1);
  const v0 = Math.sqrt(Math.max(0, 1 - u0 * u0));
  const psi0 = Math.acos(u0);

  // Exact enclosed visible area in the unit disk via Green's theorem:
  // A = psi0 - c * sinPhi * v0 + s^2 * cosPhi * theta0
  const area = Math.max(0, psi0 - c * sinPhi * v0 + s * s * cosPhi * theta0);

  return {
    kind: 'clipped',
    screenAngle,
    cosPhi,
    sinPhi,
    capCos: c,
    capSin: s,
    theta0,
    u0,
    v0,
    psi0,
    areaFraction: area / Math.PI,
  };
}

/**
 * Evaluates a point `(u, v)` in the cap's rotated unit-disk local frame along the
 * front-hemisphere rim curve for `theta in [-cap.theta0, +cap.theta0]`.
 */
export function sampleClippedCapRimPoint(
  cap: Extract<StripeCapGeometry, { kind: 'clipped' }>,
  theta: number
): { u: number; v: number } {
  return {
    u: cap.capCos * cap.sinPhi - cap.capSin * cap.cosPhi * Math.cos(theta),
    v: cap.capSin * Math.sin(theta),
  };
}

function drawStripePolarCaps(
  ctx: CanvasRenderingContext2D,
  ball: BallState,
  sx: number,
  sy: number,
  rPx: number
): void {
  const pole = quatRotateVec3(ball.orientation, vec3(0, 1, 0));
  ctx.fillStyle = '#f5f1e6';

  for (const sign of [-1, 1] as const) {
    const cap = computeStripeCapGeometry({
      x: sign * pole.x,
      y: sign * pole.y,
      z: sign * pole.z,
    });

    if (cap.kind === 'hidden') {
      continue;
    }

    ctx.save();
    ctx.translate(sx, sy);
    ctx.rotate(cap.screenAngle);

    if (cap.kind === 'full') {
      ctx.beginPath();
      ctx.ellipse(
        cap.centerU * rPx,
        0,
        cap.radiusU * rPx,
        cap.radiusV * rPx,
        0,
        0,
        Math.PI * 2
      );
      ctx.fill();
    } else {
      // Trace front-hemisphere rim from -theta0 to +theta0, then close along the
      // short outer silhouette arc from +psi0 counter-clockwise through 0 to -psi0.
      ctx.beginPath();
      for (let i = 0; i <= CLIPPED_CAP_SEGMENTS; i++) {
        const theta =
          -cap.theta0 + (i / CLIPPED_CAP_SEGMENTS) * (2 * cap.theta0);
        const pt = sampleClippedCapRimPoint(cap, theta);
        if (i === 0) {
          ctx.moveTo(pt.u * rPx, pt.v * rPx);
        } else {
          ctx.lineTo(pt.u * rPx, pt.v * rPx);
        }
      }
      ctx.arc(0, 0, rPx * 1.01, cap.psi0, -cap.psi0, true);
      ctx.closePath();
      ctx.fill();
    }

    ctx.restore();
  }
}

function drawCueMeaslesSpots(
  ctx: CanvasRenderingContext2D,
  ball: BallState,
  sx: number,
  sy: number,
  rPx: number
): void {
  const spotR = Math.max(1.5, rPx * 0.155);
  ctx.fillStyle = '#d62828';

  for (const localDir of CUE_MEASLES_DIRS) {
    const p = quatRotateVec3(ball.orientation, localDir);
    if (p.z <= 0.04) {
      continue;
    }

    const cx = sx + p.x * rPx;
    const cy = sy - p.y * rPx;
    const radialAngle = Math.atan2(-p.y, p.x);

    ctx.beginPath();
    ctx.ellipse(
      cx,
      cy,
      spotR * Math.max(0.14, p.z),
      spotR,
      radialAngle,
      0,
      Math.PI * 2
    );
    ctx.fill();
  }
}

function drawNumberDisks(
  ctx: CanvasRenderingContext2D,
  ball: BallState,
  sx: number,
  sy: number,
  rPx: number
): void {
  const diskR = rPx * 0.42;
  const label = String(ball.id);
  const needsUnderline = ball.id === 6 || ball.id === 9;

  for (const face of NUMBER_DISK_FACES) {
    const p = quatRotateVec3(ball.orientation, face.normal);
    if (p.z <= 0.08) {
      continue;
    }

    const tx = quatRotateVec3(ball.orientation, face.tx);
    const ty = quatRotateVec3(ball.orientation, face.ty);
    const cx = sx + p.x * rPx;
    const cy = sy - p.y * rPx;

    ctx.save();
    // Map tangent disk coordinates (u right -> +tx, v down -> -ty) onto screen pixels (+X right, +Y down)
    ctx.transform(tx.x, -tx.y, -ty.x, ty.y, cx, cy);

    ctx.beginPath();
    ctx.arc(0, 0, diskR, 0, Math.PI * 2);
    ctx.fillStyle = '#f8f5ec';
    ctx.fill();

    const textAlpha = clamp((p.z - 0.14) / 0.14, 0, 1);
    if (textAlpha > 0 && rPx >= 7) {
      ctx.globalAlpha *= textAlpha;
      const fontSize = Math.max(6, Math.round(diskR * (label.length > 1 ? 1.16 : 1.32)));
      ctx.font = `800 ${fontSize}px -apple-system, BlinkMacSystemFont, "SF Pro Display", sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = '#111827';
      ctx.fillText(label, 0, needsUnderline ? -0.4 : 0.4);

      if (needsUnderline) {
        ctx.strokeStyle = '#111827';
        ctx.lineWidth = Math.max(0.8, diskR * 0.13);
        ctx.beginPath();
        ctx.moveTo(-diskR * 0.36, diskR * 0.56);
        ctx.lineTo(diskR * 0.36, diskR * 0.56);
        ctx.stroke();
      }
    }

    ctx.restore();
  }
}

/**
 * Renders a single billiard ball in 2D top-down view using its exact 3D orientation
 * quaternion so topspin, backspin, and left/right English are clearly visible.
 */
export function renderBall2D(
  ctx: CanvasRenderingContext2D,
  ball: BallState,
  vp: TableViewport,
  ballRadiusMeters: number,
  isDragged = false
): void {
  if (ball.pocketed) {
    return;
  }

  const { x: sx, y: sy } = worldToScreen(vp, ball.position.x, ball.position.y);
  const rPx = ballRadiusMeters * vp.scale;
  if (rPx <= 0.5) {
    return;
  }

  // 1. Soft directional drop shadow on cloth
  const shadowX = sx + rPx * 0.18;
  const shadowY = sy + rPx * 0.24;
  const shadowGrad = ctx.createRadialGradient(
    shadowX,
    shadowY,
    rPx * 0.15,
    shadowX,
    shadowY,
    rPx * 1.15
  );
  shadowGrad.addColorStop(0, 'rgba(0, 0, 0, 0.42)');
  shadowGrad.addColorStop(0.65, 'rgba(0, 0, 0, 0.20)');
  shadowGrad.addColorStop(1, 'rgba(0, 0, 0, 0)');

  ctx.beginPath();
  ctx.arc(shadowX, shadowY, rPx * 1.15, 0, Math.PI * 2);
  ctx.fillStyle = shadowGrad;
  ctx.fill();

  // 2. Clipped 3D ball surface
  ctx.save();
  ctx.beginPath();
  ctx.arc(sx, sy, rPx, 0, Math.PI * 2);
  ctx.clip();

  if (ball.id === 0 || ball.group === 'cue') {
    ctx.fillStyle = BALL_COLORS[0];
    ctx.fillRect(sx - rPx - 1, sy - rPx - 1, rPx * 2 + 2, rPx * 2 + 2);
    drawCueMeaslesSpots(ctx, ball, sx, sy, rPx);
  } else {
    ctx.fillStyle = BALL_COLORS[ball.id] ?? '#94a3b8';
    ctx.fillRect(sx - rPx - 1, sy - rPx - 1, rPx * 2 + 2, rPx * 2 + 2);

    if (ball.group === 'stripe' || ball.id >= 9) {
      drawStripePolarCaps(ctx, ball, sx, sy, rPx);
    }
    drawNumberDisks(ctx, ball, sx, sy, rPx);
  }

  // 3. Spherical 3D overhead lamp shading & subtle limb darkening
  const shadeGrad = ctx.createRadialGradient(
    sx - rPx * 0.3,
    sy - rPx * 0.32,
    rPx * 0.06,
    sx,
    sy,
    rPx * 1.06
  );
  shadeGrad.addColorStop(0, 'rgba(255, 255, 255, 0.44)');
  shadeGrad.addColorStop(0.28, 'rgba(255, 255, 255, 0.09)');
  shadeGrad.addColorStop(0.62, 'rgba(0, 0, 0, 0)');
  shadeGrad.addColorStop(0.9, 'rgba(0, 0, 0, 0.22)');
  shadeGrad.addColorStop(1, 'rgba(0, 0, 0, 0.42)');

  ctx.fillStyle = shadeGrad;
  ctx.fillRect(sx - rPx - 1, sy - rPx - 1, rPx * 2 + 2, rPx * 2 + 2);
  ctx.restore();

  // 4. Crisp outer rim contrast
  ctx.beginPath();
  ctx.arc(sx, sy, rPx, 0, Math.PI * 2);
  ctx.strokeStyle =
    ball.id === 8 ? 'rgba(255, 255, 255, 0.22)' : 'rgba(0, 0, 0, 0.28)';
  ctx.lineWidth = 0.85;
  ctx.stroke();

  // 5. Highlight ring while dragging in sandbox mode
  if (isDragged) {
    ctx.save();
    ctx.beginPath();
    ctx.arc(sx, sy, rPx + 4.5, 0, Math.PI * 2);
    ctx.strokeStyle = '#38bdf8';
    ctx.lineWidth = 2;
    ctx.setLineDash([4, 3]);
    ctx.stroke();
    ctx.restore();
  }
}
