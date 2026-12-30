import type { PhysicsConfig } from '../config/physicsConfig.js';
import { clamp, type Vec3 } from './math.js';
import type {
  BallState,
  CushionSegment,
  JawArc,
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
