import type { PhysicsConfig } from '../config/physicsConfig.js';
import { clamp, integrateQuat, type Vec3 } from './math.js';
import type {
  BallState,
  CushionId,
  CushionSegment,
  JawArc,
  PocketId,
  PocketZone,
  TableGeometry,
} from './types.js';

export type ToiCandidate =
  | { kind: 'ball-ball'; toi: number; indexA: number; indexB: number }
  | { kind: 'ball-cushion'; toi: number; ballIndex: number; cushion: CushionSegment }
  | { kind: 'ball-jaw'; toi: number; ballIndex: number; jaw: JawArc };

const APPROACH_EPS = 1e-10;
const OVERLAP_EPS = 1e-12;
const DEPENETRATION_SLOP = 1e-7;

/**
 * Find the earliest continuous swept-circle Time-of-Impact (TOI) in [0, dt]
 * across all active ball-ball pairs, ball-cushion segments, and ball-jaw arcs.
 *
 * Assumes constant linear velocity over the small substep `dt` in the XY plane.
 */
export function findEarliestCollision(
  balls: readonly BallState[],
  geometry: TableGeometry,
  radius: number,
  dt: number
): ToiCandidate | null {
  if (dt < 0 || radius <= 0) {
    return null;
  }

  let best: ToiCandidate | null = null;
  const ballCount = balls.length;
  const twoR = 2 * radius;
  const twoRSq = twoR * twoR;

  // 1. Ball-Ball continuous TOI
  for (let i = 0; i < ballCount; i++) {
    const ballA = balls[i];
    if (ballA.pocketed) continue;

    for (let j = i + 1; j < ballCount; j++) {
      const ballB = balls[j];
      if (ballB.pocketed) continue;

      const dpX = ballB.position.x - ballA.position.x;
      const dpY = ballB.position.y - ballA.position.y;
      const dvX = ballB.velocity.x - ballA.velocity.x;
      const dvY = ballB.velocity.y - ballA.velocity.y;

      const dotDpDv = dpX * dvX + dpY * dvY;
      if (dotDpDv >= -APPROACH_EPS) continue;

      const distSq = dpX * dpX + dpY * dpY;
      let t: number;

      if (distSq <= twoRSq + OVERLAP_EPS) {
        t = 0;
      } else {
        const a = dvX * dvX + dvY * dvY;
        if (a <= 1e-18) continue;

        const b = 2 * dotDpDv; // strictly negative
        const c = distSq - twoRSq; // strictly positive
        const disc = b * b - 4 * a * c;
        if (disc < 0) continue;

        // Mathematically equivalent to (-b - sqrt(disc)) / (2a), avoiding cancellation
        t = (2 * c) / (-b + Math.sqrt(disc));
      }

      if (t >= 0 && t <= dt && (best === null || t < best.toi)) {
        best = { kind: 'ball-ball', toi: t, indexA: i, indexB: j };
      }
    }
  }

  // 2. Ball-CushionSegment continuous TOI
  const cushions = geometry.cushions;
  const cushionCount = cushions.length;

  for (let i = 0; i < ballCount; i++) {
    const ball = balls[i];
    if (ball.pocketed) continue;

    const px = ball.position.x;
    const py = ball.position.y;
    const vx = ball.velocity.x;
    const vy = ball.velocity.y;

    for (let cIdx = 0; cIdx < cushionCount; cIdx++) {
      const cushion = cushions[cIdx];
      const nLen = Math.hypot(cushion.normal.x, cushion.normal.y);
      if (nLen <= 1e-12) continue;

      const nx = cushion.normal.x / nLen;
      const ny = cushion.normal.y / nLen;

      const vN = vx * nx + vy * ny;
      if (vN >= -APPROACH_EPS) continue;

      const dist = (px - cushion.start.x) * nx + (py - cushion.start.y) * ny;
      let t: number;

      if (dist <= radius + OVERLAP_EPS && dist >= -radius * 0.5) {
        t = 0;
      } else if (dist > radius) {
        t = (dist - radius) / -vN;
      } else {
        continue;
      }

      if (t < 0 || t > dt) continue;
      if (best !== null && t >= best.toi) continue;

      const hitX = px + vx * t;
      const hitY = py + vy * t;
      const segX = cushion.end.x - cushion.start.x;
      const segY = cushion.end.y - cushion.start.y;
      const segLenSq = segX * segX + segY * segY;
      if (segLenSq <= 1e-18) continue;

      const proj = (hitX - cushion.start.x) * segX + (hitY - cushion.start.y) * segY;
      if (proj < 0 || proj > segLenSq) continue;

      best = { kind: 'ball-cushion', toi: t, ballIndex: i, cushion };
    }
  }

  // 3. Ball-JawArc continuous TOI
  const jaws = geometry.jaws;
  const jawCount = jaws.length;

  for (let i = 0; i < ballCount; i++) {
    const ball = balls[i];
    if (ball.pocketed) continue;

    const px = ball.position.x;
    const py = ball.position.y;
    const vx = ball.velocity.x;
    const vy = ball.velocity.y;
    const vSq = vx * vx + vy * vy;
    if (vSq <= 1e-18) continue;

    for (let jIdx = 0; jIdx < jawCount; jIdx++) {
      const jaw = jaws[jIdx];
      const dpX = px - jaw.center.x;
      const dpY = py - jaw.center.y;

      const dotDpV = dpX * vx + dpY * vy;
      if (dotDpV >= -APPROACH_EPS) continue;

      const rSum = radius + jaw.radius;
      const rSumSq = rSum * rSum;
      const distSq = dpX * dpX + dpY * dpY;
      let t: number;

      if (distSq <= rSumSq + OVERLAP_EPS) {
        t = 0;
      } else {
        const b = 2 * dotDpV; // strictly negative
        const c = distSq - rSumSq; // strictly positive
        const disc = b * b - 4 * vSq * c;
        if (disc < 0) continue;

        // Mathematically equivalent to (-b - sqrt(disc)) / (2 * vSq)
        t = (2 * c) / (-b + Math.sqrt(disc));
      }

      if (t >= 0 && t <= dt && (best === null || t < best.toi)) {
        best = { kind: 'ball-jaw', toi: t, ballIndex: i, jaw };
      }
    }
  }

  return best;
}

/**
 * Resolve a rigid-body ball-ball collision with normal restitution, horizontal
 * tangential friction (CIT/SIT throw & vertical-axis gearing), and Coulomb-bounded
 * vertical slip spin transfer along the contact tangent.
 *
 * Energy dissipation guarantee (with I = (2/5) m R^2 and orthonormal triad (n, t, z)):
 *   ΔKE = ΔKE_n + ΔKE_t + ΔKE_z <= 0:
 *     - Normal:     ΔKE_n = -(1/4) m (1 - e^2) vRelN^2 <= 0   for e in [0, 1]
 *     - Horiz slip: ΔKE_t = -α(1 - α/2) (m/7) vRelT^2 <= 0    for α = Jt / JtStick in [0, 1]
 *     - Vert slip:  ΔKE_z = -β(1 - β/2) (m/5) vRelZ^2 <= 0    for β = Jz / JzStick in [0, 1]
 *   with joint Coulomb cone bound sqrt(Jt^2 + Jz^2) <= mu_bb * Jn.
 */
export function resolveBallBallCollision(
  ballA: BallState,
  ballB: BallState,
  mass: number,
  radius: number,
  config: PhysicsConfig
): { impactSpeed: number; contactPoint: Vec3 } | null {
  if (mass <= 0 || radius <= 0) {
    return null;
  }

  const dpX = ballB.position.x - ballA.position.x;
  const dpY = ballB.position.y - ballA.position.y;
  const dist = Math.hypot(dpX, dpY);
  if (dist < 1e-9) {
    return null;
  }

  // Unit normal from A to B and tangent t = z_hat x n
  const nx = dpX / dist;
  const ny = dpY / dist;
  const tx = -ny;
  const ty = nx;

  // Positional depenetration if overlapping
  const twoR = 2 * radius;
  if (dist < twoR) {
    const corr = 0.5 * (twoR - dist + DEPENETRATION_SLOP);
    ballA.position.x -= corr * nx;
    ballA.position.y -= corr * ny;
    ballB.position.x += corr * nx;
    ballB.position.y += corr * ny;
  }

  // Relative normal closing speed
  const relVx = ballA.velocity.x - ballB.velocity.x;
  const relVy = ballA.velocity.y - ballB.velocity.y;
  const vRelN = relVx * nx + relVy * ny;
  if (vRelN <= 0) {
    return null;
  }

  const restitution = clamp(config.ballBallRestitution, 0, 1);
  const friction = Math.max(0, config.ballBallFriction);

  // Normal impulse applied by A on B along +n (and by B on A along -n)
  const jn = (1 + restitution) * (mass * 0.5) * vRelN;
  const maxFrictionImpulse = friction * jn;

  // Horizontal contact-point relative slip along t: (v_cpA - v_cpB) · t
  const vRelT =
    relVx * tx + relVy * ty + radius * (ballA.angularVelocity.z + ballB.angularVelocity.z);
  const jtStick = (mass / 7) * vRelT;
  const jt = clamp(jtStick, -maxFrictionImpulse, maxFrictionImpulse);

  // Apply linear impulses in XY (keep z = 0)
  const invMass = 1 / mass;
  const dVx = (jn * nx + jt * tx) * invMass;
  const dVy = (jn * ny + jt * ty) * invMass;

  ballA.velocity.x -= dVx;
  ballA.velocity.y -= dVy;
  ballA.velocity.z = 0;

  ballB.velocity.x += dVx;
  ballB.velocity.y += dVy;
  ballB.velocity.z = 0;

  // Apply vertical-axis spin transfer (gearing): r_A x (-Jt t) = r_B x (+Jt t) = -R Jt z_hat
  const spinFactor = 5 / (2 * mass * radius);
  const dOmegaZ = -spinFactor * jt;
  ballA.angularVelocity.z += dOmegaZ;
  ballB.angularVelocity.z += dOmegaZ;

  // Strictly-dissipative vertical slip spin transfer within remaining Coulomb cone budget
  const remainingFrictionSq = maxFrictionImpulse * maxFrictionImpulse - jt * jt;
  if (remainingFrictionSq > 1e-24) {
    const maxJz = Math.sqrt(remainingFrictionSq);
    const omegaAt = ballA.angularVelocity.x * tx + ballA.angularVelocity.y * ty;
    const omegaBt = ballB.angularVelocity.x * tx + ballB.angularVelocity.y * ty;
    // (v_cpA - v_cpB) · z_hat = -R * ((omega_A + omega_B) · t)
    const vRelZ = -radius * (omegaAt + omegaBt);
    // Slate constrains v.z = 0 with zero torque; effective inverse mass is 2 * R^2 / I = 5 / m
    const jzStick = (mass / 5) * vRelZ;
    const jz = clamp(jzStick, -maxJz, maxJz);
    // r_A x (-Jz z_hat) = r_B x (+Jz z_hat) = +R Jz t
    const dOmegaT = spinFactor * jz;
    ballA.angularVelocity.x += dOmegaT * tx;
    ballA.angularVelocity.y += dOmegaT * ty;
    ballB.angularVelocity.x += dOmegaT * tx;
    ballB.angularVelocity.y += dOmegaT * ty;
  }

  const contactPoint: Vec3 = {
    x: 0.5 * (ballA.position.x + ballB.position.x),
    y: 0.5 * (ballA.position.y + ballB.position.y),
    z: 0.5 * (ballA.position.z + ballB.position.z),
  };

  return { impactSpeed: vRelN, contactPoint };
}

/**
 * Resolve a ball-cushion or ball-jaw collision with cushion nose-height rolling torque
 * (at height z = cushionNoseHeight, eccentricity h = cushionNoseHeight - R),
 * vertical contact spin damping, and tangential spin-coupled Coulomb friction (Running/Check English).
 *
 * Energy dissipation guarantee (with I = (2/5) m R^2 and orthonormal triad (n, t, z)):
 *   ΔKE = ΔKE_preClamp + ΔKE_normalNose + ΔKE_rollDamp + ΔKE_t <= 0:
 *     - Pre-impact vertical slip clamp (extreme backspin only): shrinks |omega_t| -> <= 0
 *     - Coupled nose-height normal impulse (K_n = 1 + 2.5 (h/R)^2):
 *         ΔKE_normalNose = -(1/2) (m / K_n) (1 - e^2) vCpN^2 <= 0            for e in [0, 1]
 *     - Post-impulse vertical contact damping:
 *         ΔKE_rollDamp   = -(1/2) I (1 - r^2) omegaTRaw^2 <= 0               for r in [0, 1]
 *     - Orthogonal tangential sidespin Coulomb friction:
 *         ΔKE_t          = -α(1 - α/2) (2/7) m vCpT^2 <= 0                   for α in [0, 1]
 */
export function resolveBallCushionCollision(
  ball: BallState,
  normal: Vec3,
  penetration: number,
  mass: number,
  radius: number,
  config: PhysicsConfig,
  cushionNoseHeight = 1.27 * radius
): { impactSpeed: number; contactPoint: Vec3 } | null {
  if (mass <= 0 || radius <= 0) {
    return null;
  }

  const nLen = Math.hypot(normal.x, normal.y);
  if (nLen <= 1e-12) {
    return null;
  }

  // Unit inward normal in XY and tangent t = z_hat x n
  const nx = normal.x / nLen;
  const ny = normal.y / nLen;
  const tx = -ny;
  const ty = nx;

  // Positional depenetration along +n
  if (penetration > 0) {
    const corr = penetration + DEPENETRATION_SLOP;
    ball.position.x += corr * nx;
    ball.position.y += corr * ny;
  }

  // Must be moving into the cushion (v · n < 0)
  const vN = ball.velocity.x * nx + ball.velocity.y * ny;
  if (vN >= 0) {
    return null;
  }

  const inertia = 0.4 * mass * radius * radius;
  const keBefore =
    0.5 * mass * (ball.velocity.x * ball.velocity.x + ball.velocity.y * ball.velocity.y) +
    0.5 *
      inertia *
      (ball.angularVelocity.x * ball.angularVelocity.x +
        ball.angularVelocity.y * ball.angularVelocity.y +
        ball.angularVelocity.z * ball.angularVelocity.z);

  const restitution = clamp(config.cushionRestitution, 0, 1);
  const friction = Math.max(0, config.cushionFriction);
  const rollingRetention = clamp(config.cushionRollingSpinRetention, 0, 1);

  // Cushion nose eccentricity h = cushionNoseHeight - R above ball center.
  // Cap effective nose lever only for very low COR so normal rebound stays strictly outward.
  const hRaw = Math.max(0, cushionNoseHeight - radius);
  const maxHEff = Math.min(
    0.45 * radius,
    radius * Math.sqrt(Math.max(0, 0.35 * restitution))
  );
  const hEff = Math.min(hRaw, maxHEff);
  const hRatio = hEff / radius;
  const kn = 1 + 2.5 * hRatio * hRatio;
  const alpha = (1 + restitution) / kn;

  const omegaN = ball.angularVelocity.x * nx + ball.angularVelocity.y * ny;
  const omegaT = ball.angularVelocity.x * tx + ball.angularVelocity.y * ty;

  // Symmetric compression/restitution vertical contact damping (rHalf^2 = rollingRetention):
  // - Reduces to exact rollingRetention when hEff = 0.
  // - During compression, vertical cushion friction damps incoming slip before nose impulse;
  //   if extreme backspin (omegaT > 0) would still prevent outward separation, clamp omegaTIn.
  const rHalf = Math.sqrt(rollingRetention);
  let omegaTIn = rHalf * omegaT;
  if (hEff > 1e-12 && omegaTIn > 0) {
    const maxOmegaTIn = ((0.75 * Math.max(0, alpha - 1)) / (alpha * hEff)) * -vN;
    if (omegaTIn > maxOmegaTIn) {
      omegaTIn = maxOmegaTIn;
    }
  }

  // Coupled rigid-body normal impulse at cushion nose height hEff (strictly positive)
  const vCpN = vN + hEff * omegaTIn;
  const jn = -(1 + restitution) * (mass / kn) * vCpN;

  // Rolling torque around cushion tangent axis t: r_cp x (jn * n) = +hEff * jn * t
  // followed by restitution-phase vertical contact damping (rHalf)
  const omegaTRaw = omegaTIn + (hEff * jn) / inertia;
  const omegaTOut = rHalf * omegaTRaw;

  // Orthogonal tangential friction (Running / Check English) along t
  const vT = ball.velocity.x * tx + ball.velocity.y * ty;
  const vCpT = vT - radius * ball.angularVelocity.z;
  const jtStick = -(2 / 7) * mass * vCpT;
  const maxJt = friction * jn;
  const jt = clamp(jtStick, -maxJt, maxJt);

  // Update linear velocity in XY (keep z = 0)
  const invMass = 1 / mass;
  ball.velocity.x += (jn * nx + jt * tx) * invMass;
  ball.velocity.y += (jn * ny + jt * ty) * invMass;
  ball.velocity.z = 0;

  // Update 3D angular velocity: rolling component along t + vertical sidespin along z
  ball.angularVelocity.x = omegaN * nx + omegaTOut * tx;
  ball.angularVelocity.y = omegaN * ny + omegaTOut * ty;
  ball.angularVelocity.z += -(5 / (2 * mass * radius)) * jt;

  // Numerical guard enforcing strict ΔKE <= 0 against floating-point rounding
  const keAfter =
    0.5 * mass * (ball.velocity.x * ball.velocity.x + ball.velocity.y * ball.velocity.y) +
    0.5 *
      inertia *
      (ball.angularVelocity.x * ball.angularVelocity.x +
        ball.angularVelocity.y * ball.angularVelocity.y +
        ball.angularVelocity.z * ball.angularVelocity.z);
  if (keAfter > keBefore && keAfter > 1e-18) {
    const scale = Math.sqrt(keBefore / keAfter);
    ball.velocity.x *= scale;
    ball.velocity.y *= scale;
    ball.angularVelocity.x *= scale;
    ball.angularVelocity.y *= scale;
    ball.angularVelocity.z *= scale;
  }

  const contactPoint: Vec3 = {
    x: ball.position.x - radius * nx,
    y: ball.position.y - radius * ny,
    z: ball.position.z + hEff,
  };

  return { impactSpeed: -vN, contactPoint };
}

/**
 * Continuous 2D segment-vs-circle pocket drop check along `prevPos -> nextPos`.
 * Returns the earliest-hit pocket whose drop circle (`distSq <= dropRadius^2`) is entered.
 */
export function checkBallPocketDrop(
  prevPos: Vec3,
  nextPos: Vec3,
  geometry: TableGeometry
): PocketZone | null {
  const dx = nextPos.x - prevPos.x;
  const dy = nextPos.y - prevPos.y;
  const a = dx * dx + dy * dy;

  let bestPocket: PocketZone | null = null;
  let bestU = Infinity;

  const pockets = geometry.pockets;
  for (let i = 0; i < pockets.length; i++) {
    const pocket = pockets[i];
    const rSq = pocket.dropRadius * pocket.dropRadius;
    const fx = prevPos.x - pocket.center.x;
    const fy = prevPos.y - pocket.center.y;
    const startDistSq = fx * fx + fy * fy;

    if (startDistSq <= rSq) {
      if (0 < bestU) {
        bestU = 0;
        bestPocket = pocket;
      }
      continue;
    }

    if (a <= 1e-18) {
      continue;
    }

    const b = 2 * (fx * dx + fy * dy);
    if (b >= 0) {
      continue;
    }

    const c = startDistSq - rSq;
    const disc = b * b - 4 * a * c;

    if (disc >= 0) {
      const u = (2 * c) / (-b + Math.sqrt(disc));
      if (u >= 0 && u <= 1 && u < bestU) {
        bestU = u;
        bestPocket = pocket;
      }
    } else {
      const ex = nextPos.x - pocket.center.x;
      const ey = nextPos.y - pocket.center.y;
      if (ex * ex + ey * ey <= rSq && 1 < bestU) {
        bestU = 1;
        bestPocket = pocket;
      }
    }
  }

  return bestPocket;
}

/**
 * Run gentle positional-only separation passes for any active overlapping ball pairs,
 * cushion penetrations, and jaw-arc penetrations (e.g., dense 15-ball racks).
 */
export function resolveRestingOverlaps(
  balls: BallState[],
  geometry: TableGeometry,
  radius: number,
  iterations = 4
): void {
  if (radius <= 0 || iterations <= 0) {
    return;
  }

  const passes = Math.floor(iterations);
  const ballCount = balls.length;
  const twoR = 2 * radius;
  const twoRSq = twoR * twoR;
  const cushions = geometry.cushions;
  const cushionCount = cushions.length;
  const jaws = geometry.jaws;
  const jawCount = jaws.length;

  for (let pass = 0; pass < passes; pass++) {
    let resolvedAny = false;

    // 1. Separate active overlapping ball pairs equally
    for (let i = 0; i < ballCount; i++) {
      const ballA = balls[i];
      if (ballA.pocketed) continue;

      for (let j = i + 1; j < ballCount; j++) {
        const ballB = balls[j];
        if (ballB.pocketed) continue;

        const dx = ballB.position.x - ballA.position.x;
        const dy = ballB.position.y - ballA.position.y;
        const distSq = dx * dx + dy * dy;

        if (distSq < twoRSq) {
          const dist = Math.sqrt(distSq);
          const nx = dist > 1e-9 ? dx / dist : 1;
          const ny = dist > 1e-9 ? dy / dist : 0;
          const corr = 0.5 * (twoR - dist + DEPENETRATION_SLOP);

          ballA.position.x -= corr * nx;
          ballA.position.y -= corr * ny;
          ballB.position.x += corr * nx;
          ballB.position.y += corr * ny;
          resolvedAny = true;
        }
      }
    }

    // 2. Push active balls out of cushion segments along inward normal
    for (let i = 0; i < ballCount; i++) {
      const ball = balls[i];
      if (ball.pocketed) continue;

      for (let cIdx = 0; cIdx < cushionCount; cIdx++) {
        const cushion = cushions[cIdx];
        const segX = cushion.end.x - cushion.start.x;
        const segY = cushion.end.y - cushion.start.y;
        const segLenSq = segX * segX + segY * segY;
        if (segLenSq <= 1e-18) continue;

        const proj =
          (ball.position.x - cushion.start.x) * segX +
          (ball.position.y - cushion.start.y) * segY;
        if (proj < 0 || proj > segLenSq) continue;

        const nLen = Math.hypot(cushion.normal.x, cushion.normal.y);
        if (nLen <= 1e-12) continue;

        const nx = cushion.normal.x / nLen;
        const ny = cushion.normal.y / nLen;
        const dist =
          (ball.position.x - cushion.start.x) * nx +
          (ball.position.y - cushion.start.y) * ny;

        if (dist < radius && dist >= -radius * 0.5) {
          const corr = radius - dist + DEPENETRATION_SLOP;
          ball.position.x += corr * nx;
          ball.position.y += corr * ny;
          resolvedAny = true;
        }
      }

      // 3. Push active balls out of jaw arcs along outward radial normal
      for (let jIdx = 0; jIdx < jawCount; jIdx++) {
        const jaw = jaws[jIdx];
        const dx = ball.position.x - jaw.center.x;
        const dy = ball.position.y - jaw.center.y;
        const rSum = radius + jaw.radius;
        const distSq = dx * dx + dy * dy;

        if (distSq < rSum * rSum) {
          const dist = Math.sqrt(distSq);
          let nx: number;
          let ny: number;
          if (dist > 1e-9) {
            nx = dx / dist;
            ny = dy / dist;
          } else {
            const cLen = Math.hypot(jaw.center.x, jaw.center.y);
            nx = cLen > 1e-9 ? -jaw.center.x / cLen : 1;
            ny = cLen > 1e-9 ? -jaw.center.y / cLen : 0;
          }
          const corr = rSum - dist + DEPENETRATION_SLOP;
          ball.position.x += corr * nx;
          ball.position.y += corr * ny;
          resolvedAny = true;
        }
      }
    }

    if (!resolvedAny) {
      break;
    }
  }
}

export const CLUSTER_PROXIMITY_MARGIN = 0.0012;
export const CLUSTER_MIN_SIZE = 3;
export const CLUSTER_MIN_CLOSING_SPEED = 0.4;

const HERTZ_CONTACT_STIFFNESS = 3.2e9; // N/m^1.5 (phenolic Aramith balls, Tc ~120-160 us)
const CLUSTER_BASE_MICROSTEP_SEC = 6e-6;
const CLUSTER_SOFT_MAX_DURATION_SEC = 0.00075;
const CLUSTER_HARD_MAX_DURATION_SEC = 0.00105;
const CLUSTER_IMMINENT_GAP_M = 0.0004;
const CLUSTER_IMMINENT_SPEED_MPS = 0.03;

export type ClusterSubEvent =
  | {
      type: 'ball-ball';
      timeOffset: number;
      ballA: number;
      ballB: number;
      impactSpeed: number;
      contactPoint: Vec3;
    }
  | {
      type: 'ball-cushion';
      timeOffset: number;
      ballId: number;
      cushionId: CushionId;
      impactSpeed: number;
      contactPoint: Vec3;
    }
  | {
      type: 'ball-jaw';
      timeOffset: number;
      ballId: number;
      pocketId: PocketId;
      impactSpeed: number;
      contactPoint: Vec3;
    }
  | {
      type: 'ball-pocket';
      timeOffset: number;
      ballId: number;
      pocketId: PocketId;
      entrySpeed: number;
    };

export interface ClusterResolutionResult {
  /** Simulated elastic-wave burst duration (s) */
  duration: number;
  /** Number of Hertzian microsteps executed */
  steps: number;
  /** Chronological collision/pocket events recorded during the burst (trigger pair first) */
  events: ClusterSubEvent[];
}

/**
 * Finds the connected contact component of active (non-pocketed) balls containing
 * `seedIndexA` and `seedIndexB`, where an edge exists whenever center distance
 * `<= 2 * radius + proximityMargin`.
 */
export function findConnectedContactCluster(
  balls: readonly BallState[],
  seedIndexA: number,
  seedIndexB: number,
  radius: number,
  proximityMargin = CLUSTER_PROXIMITY_MARGIN
): number[] {
  const n = balls.length;
  if (
    radius <= 0 ||
    seedIndexA < 0 ||
    seedIndexA >= n ||
    seedIndexB < 0 ||
    seedIndexB >= n
  ) {
    return [];
  }

  const maxDist = 2 * radius + Math.max(0, proximityMargin);
  const maxDistSq = maxDist * maxDist;
  const visited = new Uint8Array(n);
  const queue: number[] = [];

  if (!balls[seedIndexA].pocketed) {
    visited[seedIndexA] = 1;
    queue.push(seedIndexA);
  }
  if (!balls[seedIndexB].pocketed && !visited[seedIndexB]) {
    visited[seedIndexB] = 1;
    queue.push(seedIndexB);
  }

  let head = 0;
  while (head < queue.length) {
    const idx = queue[head++];
    const bA = balls[idx];
    const px = bA.position.x;
    const py = bA.position.y;

    for (let j = 0; j < n; j++) {
      if (visited[j]) continue;
      const bB = balls[j];
      if (bB.pocketed) continue;
      const dx = bB.position.x - px;
      const dy = bB.position.y - py;
      if (dx * dx + dy * dy <= maxDistSq) {
        visited[j] = 1;
        queue.push(j);
      }
    }
  }

  return queue;
}

/**
 * Resolves a dense multi-ball contact cluster simultaneously using a Velocity-Verlet
 * Hertzian / Hunt-Crossley elastic-wave integrator with Coulomb-bounded tangential
 * spin/throw friction and strict energy dissipation (ΔKE <= 0).
 *
 * Hunt-Crossley normal force for overlap δ = 2R - dist > 0:
 *   F_n = max(0, k_H * δ^(3/2) * (1 + α_HC * v_rel_n))
 * where α_HC = 3 * (1 - e_bb) / (2 * max(0.5, v_impact_cluster)),
 * guaranteeing zero tensile stickiness, smooth force at δ = 0, and strict dissipation.
 */
export function resolveMultiBallElasticCluster(
  balls: BallState[],
  clusterIndices: readonly number[],
  triggerIndexA: number,
  triggerIndexB: number,
  geometry: TableGeometry,
  mass: number,
  radius: number,
  config: PhysicsConfig,
  cushionNoseHeight = 1.27 * radius
): ClusterResolutionResult {
  const count = clusterIndices.length;
  if (count < 2 || mass <= 0 || radius <= 0) {
    return { duration: 0, steps: 0, events: [] };
  }

  const twoR = 2 * radius;
  const twoRSq = twoR * twoR;
  const invMass = 1 / mass;
  const inertia = 0.4 * mass * radius * radius;
  const spinFactor = 5 / (2 * mass * radius);

  const restitution = clamp(config.ballBallRestitution, 0, 1);
  const friction = Math.max(0, config.ballBallFriction);

  // Compute initial cluster KE, bounding box, and initial angular velocities
  let keBefore = 0;
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;

  const omegaBeforeX = new Float64Array(count);
  const omegaBeforeY = new Float64Array(count);
  const omegaBeforeZ = new Float64Array(count);
  let localTriggerA = -1;
  let localTriggerB = -1;

  for (let i = 0; i < count; i++) {
    const idx = clusterIndices[i];
    if (idx === triggerIndexA) localTriggerA = i;
    if (idx === triggerIndexB) localTriggerB = i;

    const b = balls[idx];
    if (b.pocketed) continue;

    keBefore +=
      0.5 * mass * (b.velocity.x * b.velocity.x + b.velocity.y * b.velocity.y) +
      0.5 *
        inertia *
        (b.angularVelocity.x * b.angularVelocity.x +
          b.angularVelocity.y * b.angularVelocity.y +
          b.angularVelocity.z * b.angularVelocity.z);

    omegaBeforeX[i] = b.angularVelocity.x;
    omegaBeforeY[i] = b.angularVelocity.y;
    omegaBeforeZ[i] = b.angularVelocity.z;

    if (b.position.x < minX) minX = b.position.x;
    if (b.position.x > maxX) maxX = b.position.x;
    if (b.position.y < minY) minY = b.position.y;
    if (b.position.y > maxY) maxY = b.position.y;
  }

  // Determine peak closing speed entering the cluster for Hunt-Crossley α_HC calibration
  let vImpactCluster = 0;
  const impactScanSq = (twoR + 0.002) * (twoR + 0.002);
  for (let i = 0; i < count; i++) {
    const bi = balls[clusterIndices[i]];
    if (bi.pocketed) continue;
    for (let j = i + 1; j < count; j++) {
      const bj = balls[clusterIndices[j]];
      if (bj.pocketed) continue;
      const dx = bj.position.x - bi.position.x;
      const dy = bj.position.y - bi.position.y;
      const distSq = dx * dx + dy * dy;
      if (distSq <= impactScanSq && distSq > 1e-18) {
        const dist = Math.sqrt(distSq);
        const vn =
          ((bi.velocity.x - bj.velocity.x) * dx +
            (bi.velocity.y - bj.velocity.y) * dy) /
          dist;
        if (vn > vImpactCluster) {
          vImpactCluster = vn;
        }
      }
    }
  }

  const kH = HERTZ_CONTACT_STIFFNESS;
  const alphaHC = (3 * (1 - restitution)) / (2 * Math.max(0.5, vImpactCluster));

  // Stability-adapted Hertzian microstep (ensures ω_max * h <= 0.35 even at extreme speeds)
  const vRef = Math.max(1.0, vImpactCluster);
  const mStar = 0.5 * mass;
  const estDeltaMax = Math.pow((5 * mStar * vRef * vRef) / (4 * kH), 0.4);
  const estKLin = 1.5 * kH * Math.sqrt(Math.max(1e-8, estDeltaMax));
  const estOmegaMax = Math.sqrt((6 * estKLin) / mass);
  const h = Math.min(CLUSTER_BASE_MICROSTEP_SEC, 0.35 / Math.max(1, estOmegaMax));
  const halfH = 0.5 * h;
  const softMaxSteps = Math.max(1, Math.ceil(CLUSTER_SOFT_MAX_DURATION_SEC / h));
  const hardMaxSteps = Math.max(
    softMaxSteps,
    Math.ceil(CLUSTER_HARD_MAX_DURATION_SEC / h)
  );

  // Pre-filter nearby rails, jaws, and pockets (usually all empty for open-table racks)
  const margin = radius + 0.025;
  const nearbyCushions: CushionSegment[] = [];
  for (let c = 0; c < geometry.cushions.length; c++) {
    const cushion = geometry.cushions[c];
    const cMinX = Math.min(cushion.start.x, cushion.end.x) - margin;
    const cMaxX = Math.max(cushion.start.x, cushion.end.x) + margin;
    const cMinY = Math.min(cushion.start.y, cushion.end.y) - margin;
    const cMaxY = Math.max(cushion.start.y, cushion.end.y) + margin;
    if (maxX >= cMinX && minX <= cMaxX && maxY >= cMinY && minY <= cMaxY) {
      nearbyCushions.push(cushion);
    }
  }

  const nearbyJaws: JawArc[] = [];
  for (let j = 0; j < geometry.jaws.length; j++) {
    const jaw = geometry.jaws[j];
    const jPad = margin + jaw.radius;
    if (
      jaw.center.x >= minX - jPad &&
      jaw.center.x <= maxX + jPad &&
      jaw.center.y >= minY - jPad &&
      jaw.center.y <= maxY + jPad
    ) {
      nearbyJaws.push(jaw);
    }
  }

  const nearbyPockets: PocketZone[] = [];
  for (let p = 0; p < geometry.pockets.length; p++) {
    const pocket = geometry.pockets[p];
    const pPad = margin + pocket.dropRadius;
    if (
      pocket.center.x >= minX - pPad &&
      pocket.center.x <= maxX + pPad &&
      pocket.center.y >= minY - pPad &&
      pocket.center.y <= maxY + pPad
    ) {
      nearbyPockets.push(pocket);
    }
  }
  const hasBoundaryChecks =
    nearbyCushions.length > 0 || nearbyJaws.length > 0 || nearbyPockets.length > 0;

  const events: ClusterSubEvent[] = [];
  const pairEventIdx = new Int32Array(count * count).fill(-1);

  // Record the triggering pair first at timeOffset = 0 so firstBallHitId stays exact
  if (localTriggerA >= 0 && localTriggerB >= 0 && localTriggerA !== localTriggerB) {
    const bA = balls[triggerIndexA];
    const bB = balls[triggerIndexB];
    const dx = bB.position.x - bA.position.x;
    const dy = bB.position.y - bA.position.y;
    const dist = Math.hypot(dx, dy);
    const triggerSpeed =
      dist > 1e-9
        ? Math.max(
            0,
            ((bA.velocity.x - bB.velocity.x) * dx +
              (bA.velocity.y - bB.velocity.y) * dy) /
              dist
          )
        : 0;
    const lo = Math.min(localTriggerA, localTriggerB);
    const hi = Math.max(localTriggerA, localTriggerB);
    pairEventIdx[lo * count + hi] = events.length;
    events.push({
      type: 'ball-ball',
      timeOffset: 0,
      ballA: bA.id,
      ballB: bB.id,
      impactSpeed: triggerSpeed,
      contactPoint: {
        x: 0.5 * (bA.position.x + bB.position.x),
        y: 0.5 * (bA.position.y + bB.position.y),
        z: 0.5 * (bA.position.z + bB.position.z),
      },
    });
  }

  const maxPairs = (count * (count - 1)) >> 1;
  const ax = new Float64Array(count);
  const ay = new Float64Array(count);
  const activePairI = new Int32Array(maxPairs);
  const activePairJ = new Int32Array(maxPairs);
  const activePairNx = new Float64Array(maxPairs);
  const activePairNy = new Float64Array(maxPairs);
  const activePairFn = new Float64Array(maxPairs);
  const prevPosX = hasBoundaryChecks ? new Float64Array(count) : null;
  const prevPosY = hasBoundaryChecks ? new Float64Array(count) : null;

  let activePairCount = 0;
  let anyOverlap = false;

  const evaluateNormalForces = (timeOffset: number, recordEvents: boolean): void => {
    ax.fill(0);
    ay.fill(0);
    activePairCount = 0;
    anyOverlap = false;

    for (let i = 0; i < count; i++) {
      const bi = balls[clusterIndices[i]];
      if (bi.pocketed) continue;

      for (let j = i + 1; j < count; j++) {
        const bj = balls[clusterIndices[j]];
        if (bj.pocketed) continue;

        const dx = bj.position.x - bi.position.x;
        const dy = bj.position.y - bi.position.y;
        const distSq = dx * dx + dy * dy;
        if (distSq >= twoRSq) continue;

        const dist = Math.sqrt(distSq);
        if (dist < 1e-9) continue;
        const delta = twoR - dist;
        if (delta <= 0) continue;

        anyOverlap = true;
        const nx = dx / dist;
        const ny = dy / dist;
        const vRelN =
          (bi.velocity.x - bj.velocity.x) * nx +
          (bi.velocity.y - bj.velocity.y) * ny;

        const fElastic = kH * delta * Math.sqrt(delta);
        const dampFactor = 1 + alphaHC * vRelN;
        const fn = dampFactor > 0 ? fElastic * dampFactor : 0;

        if (fn > 0) {
          const aMag = fn * invMass;
          ax[i] -= aMag * nx;
          ay[i] -= aMag * ny;
          ax[j] += aMag * nx;
          ay[j] += aMag * ny;

          activePairI[activePairCount] = i;
          activePairJ[activePairCount] = j;
          activePairNx[activePairCount] = nx;
          activePairNy[activePairCount] = ny;
          activePairFn[activePairCount] = fn;
          activePairCount++;
        }

        if (recordEvents && vRelN > 0.02) {
          const key = i * count + j;
          const existingIdx = pairEventIdx[key];
          if (existingIdx === -1) {
            pairEventIdx[key] = events.length;
            events.push({
              type: 'ball-ball',
              timeOffset,
              ballA: bi.id,
              ballB: bj.id,
              impactSpeed: vRelN,
              contactPoint: {
                x: 0.5 * (bi.position.x + bj.position.x),
                y: 0.5 * (bi.position.y + bj.position.y),
                z: 0.5 * (bi.position.z + bj.position.z),
              },
            });
          } else {
            const ev = events[existingIdx];
            if (ev.type === 'ball-ball' && vRelN > ev.impactSpeed) {
              ev.impactSpeed = vRelN;
            }
          }
        }
      }
    }
  };

  evaluateNormalForces(0, false);

  const imminentDistSq =
    (twoR + CLUSTER_IMMINENT_GAP_M) * (twoR + CLUSTER_IMMINENT_GAP_M);
  let stepsUsed = 0;
  let separatedSteps = 0;

  for (let step = 0; step < hardMaxSteps; step++) {
    stepsUsed = step + 1;
    const stepTime = stepsUsed * h;

    // 1. Velocity-Verlet first half-kick & position drift
    for (let i = 0; i < count; i++) {
      const b = balls[clusterIndices[i]];
      if (b.pocketed) continue;
      if (prevPosX && prevPosY) {
        prevPosX[i] = b.position.x;
        prevPosY[i] = b.position.y;
      }
      b.velocity.x += halfH * ax[i];
      b.velocity.y += halfH * ay[i];
      b.position.x += h * b.velocity.x;
      b.position.y += h * b.velocity.y;
    }

    // 2. Recompute Hertzian + Hunt-Crossley normal forces at updated positions & half-step velocities
    evaluateNormalForces(stepTime, true);

    // 3. Velocity-Verlet second half-kick
    for (let i = 0; i < count; i++) {
      const b = balls[clusterIndices[i]];
      if (b.pocketed) continue;
      b.velocity.x += halfH * ax[i];
      b.velocity.y += halfH * ay[i];
      b.velocity.z = 0;
    }

    // 4. Strictly-dissipative Coulomb-bounded tangential friction micro-impulses (throw & spin transfer)
    if (friction > 0 && activePairCount > 0) {
      for (let p = 0; p < activePairCount; p++) {
        const bi = balls[clusterIndices[activePairI[p]]];
        const bj = balls[clusterIndices[activePairJ[p]]];
        if (bi.pocketed || bj.pocketed) continue;

        const nx = activePairNx[p];
        const ny = activePairNy[p];
        const tx = -ny;
        const ty = nx;
        const maxJf = friction * activePairFn[p] * h;
        if (maxJf <= 1e-18) continue;

        const relVx = bi.velocity.x - bj.velocity.x;
        const relVy = bi.velocity.y - bj.velocity.y;
        const vRelT =
          relVx * tx +
          relVy * ty +
          radius * (bi.angularVelocity.z + bj.angularVelocity.z);
        const jtStick = (mass / 7) * vRelT;
        const jt = clamp(jtStick, -maxJf, maxJf);

        const dVx = jt * tx * invMass;
        const dVy = jt * ty * invMass;
        bi.velocity.x -= dVx;
        bi.velocity.y -= dVy;
        bj.velocity.x += dVx;
        bj.velocity.y += dVy;

        const dOmegaZ = -spinFactor * jt;
        bi.angularVelocity.z += dOmegaZ;
        bj.angularVelocity.z += dOmegaZ;

        const remFrictionSq = maxJf * maxJf - jt * jt;
        if (remFrictionSq > 1e-24) {
          const maxJz = Math.sqrt(remFrictionSq);
          const omegaIt =
            bi.angularVelocity.x * tx + bi.angularVelocity.y * ty;
          const omegaJt =
            bj.angularVelocity.x * tx + bj.angularVelocity.y * ty;
          const vRelZ = -radius * (omegaIt + omegaJt);
          const jzStick = (mass / 5) * vRelZ;
          const jz = clamp(jzStick, -maxJz, maxJz);
          const dOmegaT = spinFactor * jz;
          bi.angularVelocity.x += dOmegaT * tx;
          bi.angularVelocity.y += dOmegaT * ty;
          bj.angularVelocity.x += dOmegaT * tx;
          bj.angularVelocity.y += dOmegaT * ty;
        }
      }
    }

    // 5. Cushion, jaw, and pocket checks for clusters near table boundaries
    if (hasBoundaryChecks && prevPosX && prevPosY) {
      for (let i = 0; i < count; i++) {
        const ball = balls[clusterIndices[i]];
        if (ball.pocketed) continue;

        for (let cIdx = 0; cIdx < nearbyCushions.length; cIdx++) {
          const cushion = nearbyCushions[cIdx];
          const segX = cushion.end.x - cushion.start.x;
          const segY = cushion.end.y - cushion.start.y;
          const segLenSq = segX * segX + segY * segY;
          if (segLenSq <= 1e-18) continue;
          const proj =
            (ball.position.x - cushion.start.x) * segX +
            (ball.position.y - cushion.start.y) * segY;
          if (proj < 0 || proj > segLenSq) continue;

          const nLen = Math.hypot(cushion.normal.x, cushion.normal.y);
          if (nLen <= 1e-12) continue;
          const nx = cushion.normal.x / nLen;
          const ny = cushion.normal.y / nLen;
          const dist =
            (ball.position.x - cushion.start.x) * nx +
            (ball.position.y - cushion.start.y) * ny;
          if (dist < radius && dist >= -radius * 0.5) {
            const hit = resolveBallCushionCollision(
              ball,
              cushion.normal,
              radius - dist,
              mass,
              radius,
              config,
              cushionNoseHeight
            );
            if (hit) {
              events.push({
                type: 'ball-cushion',
                timeOffset: stepTime,
                ballId: ball.id,
                cushionId: cushion.id,
                impactSpeed: hit.impactSpeed,
                contactPoint: hit.contactPoint,
              });
            }
          }
        }

        for (let jIdx = 0; jIdx < nearbyJaws.length; jIdx++) {
          const jaw = nearbyJaws[jIdx];
          const dx = ball.position.x - jaw.center.x;
          const dy = ball.position.y - jaw.center.y;
          const rSum = radius + jaw.radius;
          const distSq = dx * dx + dy * dy;
          if (distSq < rSum * rSum && distSq > 1e-18) {
            const dist = Math.sqrt(distSq);
            const normal: Vec3 = { x: dx / dist, y: dy / dist, z: 0 };
            const hit = resolveBallCushionCollision(
              ball,
              normal,
              rSum - dist,
              mass,
              radius,
              config,
              cushionNoseHeight
            );
            if (hit) {
              events.push({
                type: 'ball-jaw',
                timeOffset: stepTime,
                ballId: ball.id,
                pocketId: jaw.pocketId,
                impactSpeed: hit.impactSpeed,
                contactPoint: hit.contactPoint,
              });
            }
          }
        }

        if (nearbyPockets.length > 0) {
          const speed = Math.hypot(ball.velocity.x, ball.velocity.y);
          const pocket = checkBallPocketDrop(
            { x: prevPosX[i], y: prevPosY[i], z: ball.position.z },
            ball.position,
            geometry
          );
          if (pocket) {
            ball.pocketed = true;
            ball.pocketId = pocket.id;
            ball.velocity.x = 0;
            ball.velocity.y = 0;
            ball.velocity.z = 0;
            ball.angularVelocity.x = 0;
            ball.angularVelocity.y = 0;
            ball.angularVelocity.z = 0;
            ball.motionMode = 'stationary';
            events.push({
              type: 'ball-pocket',
              timeOffset: stepTime,
              ballId: ball.id,
              pocketId: pocket.id,
              entrySpeed: speed,
            });
          }
        }
      }
    }

    // 6. Early exit once all cluster pairs are separated and no close pair is closing
    if (!anyOverlap) {
      if (stepsUsed >= softMaxSteps) {
        break;
      }
      let anyImminent = false;
      for (let i = 0; i < count && !anyImminent; i++) {
        const bi = balls[clusterIndices[i]];
        if (bi.pocketed) continue;
        for (let j = i + 1; j < count; j++) {
          const bj = balls[clusterIndices[j]];
          if (bj.pocketed) continue;
          const dx = bj.position.x - bi.position.x;
          const dy = bj.position.y - bi.position.y;
          const distSq = dx * dx + dy * dy;
          if (distSq < imminentDistSq && distSq > 1e-18) {
            const dist = Math.sqrt(distSq);
            const vn =
              ((bi.velocity.x - bj.velocity.x) * dx +
                (bi.velocity.y - bj.velocity.y) * dy) /
              dist;
            if (vn > CLUSTER_IMMINENT_SPEED_MPS) {
              anyImminent = true;
              break;
            }
          }
        }
      }
      if (!anyImminent) {
        separatedSteps++;
        if (separatedSteps >= 2) {
          break;
        }
      } else {
        separatedSteps = 0;
      }
    } else {
      separatedSteps = 0;
    }
  }

  const duration = stepsUsed * h;

  // Integrate orientation quaternions over the burst using average angular velocity
  for (let i = 0; i < count; i++) {
    const b = balls[clusterIndices[i]];
    if (b.pocketed) continue;
    b.position.z = radius;
    b.velocity.z = 0;
    b.orientation = integrateQuat(
      b.orientation,
      {
        x: 0.5 * (omegaBeforeX[i] + b.angularVelocity.x),
        y: 0.5 * (omegaBeforeY[i] + b.angularVelocity.y),
        z: 0.5 * (omegaBeforeZ[i] + b.angularVelocity.z),
      },
      duration
    );
  }

  // Resolve any lingering overlap at exit (impulse if still closing, plus positional separation)
  for (let pass = 0; pass < 3; pass++) {
    let anyResidual = false;
    for (let i = 0; i < count; i++) {
      const bi = balls[clusterIndices[i]];
      if (bi.pocketed) continue;
      for (let j = i + 1; j < count; j++) {
        const bj = balls[clusterIndices[j]];
        if (bj.pocketed) continue;
        const dx = bj.position.x - bi.position.x;
        const dy = bj.position.y - bi.position.y;
        const distSq = dx * dx + dy * dy;
        if (distSq < twoRSq) {
          anyResidual = true;
          const hit = resolveBallBallCollision(bi, bj, mass, radius, config);
          if (!hit) {
            const dist = Math.sqrt(distSq);
            const nx = dist > 1e-9 ? dx / dist : 1;
            const ny = dist > 1e-9 ? dy / dist : 0;
            const corr = 0.5 * (twoR - dist + DEPENETRATION_SLOP);
            bi.position.x -= corr * nx;
            bi.position.y -= corr * ny;
            bj.position.x += corr * nx;
            bj.position.y += corr * ny;
          }
        }
      }
    }
    if (!anyResidual) break;
  }

  // Strict numerical energy guard enforcing ΔKE <= 0 across the entire cluster
  let keAfter = 0;
  for (let i = 0; i < count; i++) {
    const b = balls[clusterIndices[i]];
    if (b.pocketed) continue;
    keAfter +=
      0.5 * mass * (b.velocity.x * b.velocity.x + b.velocity.y * b.velocity.y) +
      0.5 *
        inertia *
        (b.angularVelocity.x * b.angularVelocity.x +
          b.angularVelocity.y * b.angularVelocity.y +
          b.angularVelocity.z * b.angularVelocity.z);
  }
  if (keAfter > keBefore && keAfter > 1e-18) {
    const scale = Math.sqrt(keBefore / keAfter);
    for (let i = 0; i < count; i++) {
      const b = balls[clusterIndices[i]];
      if (b.pocketed) continue;
      b.velocity.x *= scale;
      b.velocity.y *= scale;
      b.angularVelocity.x *= scale;
      b.angularVelocity.y *= scale;
      b.angularVelocity.z *= scale;
    }
  }

  return { duration, steps: stepsUsed, events };
}
