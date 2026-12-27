import type { PhysicsConfig } from '../config/physicsConfig.js';
import {
  cloneVec3,
  integrateQuat,
  lengthSqVec3,
  lengthXY,
  type Vec3,
} from './math.js';
import type { BallMotionMode, BallState } from './types.js';

const EPS = 1e-12;

/**
 * Contact-point slip velocity of the bottom of the ball against the table cloth:
 *   u = v + omega x (0, 0, -R) = (v.x - R * omega.y, v.y + R * omega.x, 0)
 */
export function computeContactSlipVelocity(ball: BallState, radius: number): Vec3 {
  return {
    x: ball.velocity.x - radius * ball.angularVelocity.y,
    y: ball.velocity.y + radius * ball.angularVelocity.x,
    z: 0,
  };
}

/**
 * Classifies a ball's cloth-contact dynamical regime.
 */
export function classifyMotionMode(
  ball: BallState,
  radius: number,
  config: PhysicsConfig
): BallMotionMode {
  if (ball.pocketed) {
    return 'stationary';
  }

  const speed = lengthXY(ball.velocity);
  const slipSpeed = lengthXY(computeContactSlipVelocity(ball, radius));
  const omegaZ = Math.abs(ball.angularVelocity.z);
  const omegaXY = lengthXY(ball.angularVelocity);

  if (
    speed <= config.linearStopThreshold &&
    slipSpeed <= config.slipTransitionThreshold &&
    omegaZ <= config.angularStopThreshold &&
    omegaXY <= config.angularStopThreshold
  ) {
    return 'stationary';
  }
  if (slipSpeed > config.slipTransitionThreshold) {
    return 'sliding';
  }
  if (speed > config.linearStopThreshold) {
    return 'rolling';
  }
  if (omegaZ > config.angularStopThreshold) {
    return 'spinning';
  }
  return 'rolling';
}

/**
 * Total mechanical kinetic energy (translational + solid-sphere rotational) of a ball.
 * Returns 0 if the ball is pocketed.
 */
export function computeBallKineticEnergy(
  ball: BallState,
  mass: number,
  radius: number
): number {
  if (ball.pocketed) {
    return 0;
  }
  const translational = 0.5 * mass * lengthSqVec3(ball.velocity);
  const inertia = 0.4 * mass * radius * radius;
  const rotational = 0.5 * inertia * lengthSqVec3(ball.angularVelocity);
  return translational + rotational;
}

function computeSpinDecel(radius: number, config: PhysicsConfig): number {
  return (5 * config.spinFriction * config.gravity) / (2 * radius);
}

/**
 * Decays vertical spin omega_z linearly toward 0 at rate (5 * mu_sp * g) / (2 * R),
 * clamping at 0 so it never reverses sign.
 */
function decaySpinZ(
  omegaZ: number,
  dtStep: number,
  radius: number,
  config: PhysicsConfig
): number {
  if (omegaZ === 0 || dtStep <= 0) {
    return 0;
  }
  const alphaZ = computeSpinDecel(radius, config);
  if (alphaZ <= EPS) {
    return omegaZ;
  }
  const delta = alphaZ * dtStep;
  if (Math.abs(omegaZ) <= delta) {
    return 0;
  }
  return omegaZ > 0 ? omegaZ - delta : omegaZ + delta;
}

/**
 * Exact time-averaged vertical spin over dtStep, accounting for mid-step spin stop
 * so orientation integration never over-rotates around Z on large dt steps.
 */
function averageSpinZ(
  omegaZBefore: number,
  omegaZAfter: number,
  dtStep: number,
  radius: number,
  config: PhysicsConfig
): number {
  if (omegaZBefore === 0 || dtStep <= 0) {
    return 0;
  }
  if (omegaZAfter !== 0) {
    return 0.5 * (omegaZBefore + omegaZAfter);
  }
  const alphaZ = computeSpinDecel(radius, config);
  if (alphaZ <= EPS) {
    return omegaZBefore;
  }
  const tStop = Math.min(dtStep, Math.abs(omegaZBefore) / alphaZ);
  return (0.5 * omegaZBefore * tStop) / dtStep;
}

/**
 * Advances a single on-table ball over time dt using exact analytical cloth-contact
 * integration across sliding -> pure rolling -> pure spinning -> stationary transitions.
 */
export function advanceBallMotion(
  ball: BallState,
  dt: number,
  radius: number,
  config: PhysicsConfig
): void {
  if (ball.pocketed || dt <= 0) {
    return;
  }

  let remainingDt = dt;

  // 1. Sliding branch: |u| > slipTransitionThreshold
  const initialSlip = computeContactSlipVelocity(ball, radius);
  const initialSlipMag = lengthXY(initialSlip);

  if (remainingDt > 0 && initialSlipMag > config.slipTransitionThreshold) {
    const muS = config.slidingFriction;
    const g = config.gravity;
    const slipDecel = 3.5 * muS * g;
    const tToRoll = slipDecel > EPS ? initialSlipMag / slipDecel : Infinity;
    const step = Math.min(remainingDt, tToRoll);

    const uHatX = initialSlip.x / initialSlipMag;
    const uHatY = initialSlip.y / initialSlipMag;

    const aSlideMag = muS * g;
    const ax = -aSlideMag * uHatX;
    const ay = -aSlideMag * uHatY;

    // alpha_xy = (5 * mu_s * g / (2 * R)) * (z_hat x u_hat) = scale * (-uHat.y, +uHat.x, 0)
    const alphaScale = (5 * muS * g) / (2 * radius);
    const alphaX = -alphaScale * uHatY;
    const alphaY = alphaScale * uHatX;

    const omegaBefore = cloneVec3(ball.angularVelocity);

    ball.position = {
      x: ball.position.x + ball.velocity.x * step + 0.5 * ax * step * step,
      y: ball.position.y + ball.velocity.y * step + 0.5 * ay * step * step,
      z: radius,
    };

    ball.velocity = {
      x: ball.velocity.x + ax * step,
      y: ball.velocity.y + ay * step,
      z: 0,
    };

    const reachedPureRoll = remainingDt >= tToRoll - EPS;
    const omegaZNext = decaySpinZ(omegaBefore.z, step, radius, config);
    const omegaNext: Vec3 = reachedPureRoll
      ? {
          x: -ball.velocity.y / radius,
          y: ball.velocity.x / radius,
          z: omegaZNext,
        }
      : {
          x: omegaBefore.x + alphaX * step,
          y: omegaBefore.y + alphaY * step,
          z: omegaZNext,
        };

    const omegaMid: Vec3 = {
      x: 0.5 * (omegaBefore.x + omegaNext.x),
      y: 0.5 * (omegaBefore.y + omegaNext.y),
      z: averageSpinZ(omegaBefore.z, omegaNext.z, step, radius, config),
    };
    ball.orientation = integrateQuat(ball.orientation, omegaMid, step);
    ball.angularVelocity = omegaNext;

    remainingDt = remainingDt > tToRoll + EPS ? remainingDt - step : 0;
  }

  // 2. Rolling branch: |u| <= slipTransitionThreshold and |v| > linearStopThreshold
  if (remainingDt > 0) {
    const slipBeforeRoll = computeContactSlipVelocity(ball, radius);
    const slipBeforeRollMag = lengthXY(slipBeforeRoll);

    if (slipBeforeRollMag <= config.slipTransitionThreshold) {
      let speed = lengthXY(ball.velocity);

      if (speed > config.linearStopThreshold) {
        // Project any tiny residual slip (<= slipTransitionThreshold) onto the pure-roll
        // manifold via exact contact-point impulse conservation (v' = v - 2/7 * u) so
        // kinetic energy strictly never increases across the sliding->rolling handoff.
        if (slipBeforeRollMag > EPS) {
          const factor = 2 / 7;
          ball.velocity = {
            x: ball.velocity.x - factor * slipBeforeRoll.x,
            y: ball.velocity.y - factor * slipBeforeRoll.y,
            z: 0,
          };
          speed = lengthXY(ball.velocity);
        }

        if (speed > EPS) {
          const omegaBefore: Vec3 = {
            x: -ball.velocity.y / radius,
            y: ball.velocity.x / radius,
            z: ball.angularVelocity.z,
          };

          const rollDecel = config.rollingResistance * config.gravity;
          const tToStop = rollDecel > EPS ? speed / rollDecel : Infinity;
          const step = Math.min(remainingDt, tToStop);

          const vHatX = ball.velocity.x / speed;
          const vHatY = ball.velocity.y / speed;
          const ax = -rollDecel * vHatX;
          const ay = -rollDecel * vHatY;

          ball.position = {
            x: ball.position.x + ball.velocity.x * step + 0.5 * ax * step * step,
            y: ball.position.y + ball.velocity.y * step + 0.5 * ay * step * step,
            z: radius,
          };

          const reachedStop = step >= tToStop - EPS;
          const omegaZNext = decaySpinZ(omegaBefore.z, step, radius, config);
          let omegaNext: Vec3;

          if (reachedStop) {
            ball.velocity = { x: 0, y: 0, z: 0 };
            omegaNext = { x: 0, y: 0, z: omegaZNext };
          } else {
            ball.velocity = {
              x: ball.velocity.x + ax * step,
              y: ball.velocity.y + ay * step,
              z: 0,
            };
            omegaNext = {
              x: -ball.velocity.y / radius,
              y: ball.velocity.x / radius,
              z: omegaZNext,
            };
          }

          const omegaMid: Vec3 = {
            x: 0.5 * (omegaBefore.x + omegaNext.x),
            y: 0.5 * (omegaBefore.y + omegaNext.y),
            z: averageSpinZ(omegaBefore.z, omegaNext.z, step, radius, config),
          };
          ball.orientation = integrateQuat(ball.orientation, omegaMid, step);
          ball.angularVelocity = omegaNext;

          remainingDt = remainingDt > tToStop + EPS ? remainingDt - step : 0;
        } else {
          ball.velocity = { x: 0, y: 0, z: 0 };
          ball.angularVelocity = { x: 0, y: 0, z: ball.angularVelocity.z };
        }
      }
    }
  }

  // 3. Spinning branch: no translational/sliding motion remaining, |omega.z| > angularStopThreshold
  if (remainingDt > 0) {
    const speed = lengthXY(ball.velocity);
    const slipMag = lengthXY(computeContactSlipVelocity(ball, radius));

    if (
      slipMag <= config.slipTransitionThreshold &&
      speed <= config.linearStopThreshold &&
      Math.abs(ball.angularVelocity.z) > config.angularStopThreshold
    ) {
      const omegaZBefore = ball.angularVelocity.z;
      const omegaZNext = decaySpinZ(omegaZBefore, remainingDt, radius, config);
      const avgZ = averageSpinZ(omegaZBefore, omegaZNext, remainingDt, radius, config);

      ball.position = { x: ball.position.x, y: ball.position.y, z: radius };
      ball.velocity = { x: 0, y: 0, z: 0 };
      ball.orientation = integrateQuat(
        ball.orientation,
        { x: 0, y: 0, z: avgZ },
        remainingDt
      );
      ball.angularVelocity = { x: 0, y: 0, z: omegaZNext };
    }
  }

  // Final planar enforcement and clean sub-threshold snapping
  ball.position.z = radius;
  ball.velocity.z = 0;

  const finalSpeed = lengthXY(ball.velocity);
  const finalSlip = lengthXY(computeContactSlipVelocity(ball, radius));

  if (
    finalSlip <= config.slipTransitionThreshold &&
    finalSpeed <= config.linearStopThreshold
  ) {
    ball.velocity = { x: 0, y: 0, z: 0 };
    ball.angularVelocity = { x: 0, y: 0, z: ball.angularVelocity.z };
  }

  if (Math.abs(ball.angularVelocity.z) <= config.angularStopThreshold) {
    ball.angularVelocity = {
      x: ball.angularVelocity.x,
      y: ball.angularVelocity.y,
      z: 0,
    };
  }

  ball.motionMode = classifyMotionMode(ball, radius, config);
}
