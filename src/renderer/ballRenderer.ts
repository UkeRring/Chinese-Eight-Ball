import { quatRotateVec3, vec3, type Vec3 } from '../physics/math.js';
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

const CAP_HALF_ANGLE = (54 * Math.PI) / 180;
const CAP_COS = Math.cos(CAP_HALF_ANGLE);
const CAP_SIN = Math.sin(CAP_HALF_ANGLE);
const CAP_SEGMENTS = 40;

function drawStripePolarCaps(
  ctx: CanvasRenderingContext2D,
  ball: BallState,
  sx: number,
  sy: number,
  rPx: number
): void {
  const pole = quatRotateVec3(ball.orientation, vec3(0, 1, 0));
  const uAxis = quatRotateVec3(ball.orientation, vec3(1, 0, 0));
  const vAxis = quatRotateVec3(ball.orientation, vec3(0, 0, 1));

  ctx.fillStyle = '#f5f1e6';

  for (const sign of [-1, 1] as const) {
    // Skip polar cap only if it lies completely on the hidden back hemisphere
    if (sign * pole.z < -CAP_SIN - 0.02) {
      continue;
    }

    ctx.beginPath();
    for (let i = 0; i <= CAP_SEGMENTS; i++) {
      const theta = (i / CAP_SEGMENTS) * Math.PI * 2;
      const cosT = Math.cos(theta);
      const sinT = Math.sin(theta);

      let px = sign * CAP_COS * pole.x + CAP_SIN * (cosT * uAxis.x + sinT * vAxis.x);
      let py = sign * CAP_COS * pole.y + CAP_SIN * (cosT * uAxis.y + sinT * vAxis.y);
      const pz = sign * CAP_COS * pole.z + CAP_SIN * (cosT * uAxis.z + sinT * vAxis.z);

      // Project back-hemisphere rim points cleanly onto the outer silhouette so inside
      // the ball circle clip there are never folds or gaps
      if (pz < 0) {
        const len = Math.hypot(px, py);
        if (len > 1e-6) {
          const scale = 1.05 / len;
          px *= scale;
          py *= scale;
        }
      }

      const vx = sx + px * rPx;
      const vy = sy - py * rPx;
      if (i === 0) {
        ctx.moveTo(vx, vy);
      } else {
        ctx.lineTo(vx, vy);
      }
    }
    ctx.closePath();
    ctx.fill();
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

    if (p.z > 0.18 && rPx >= 7) {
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
