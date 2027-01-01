import type { PhysicsConfig } from '../config/physicsConfig.js';
import type { TableConfig } from '../config/tableConfig.js';
import {
  addScaledVec3,
  clamp,
  crossVec3,
  degToRad,
  dotVec3,
  radToDeg,
  scaleVec3,
  vec3,
} from './math.js';
import type {
  BallState,
  CueConstraintResult,
  CueObstructionReason,
  CueStrikeInput,
  CueStrikeOutcome,
  TableGeometry,
  TipOffsetNormalized,
  TipPointEvaluation,
} from './types.js';

const OBSTRUCTION_ELEV_EPS_RAD = 1e-4;
const MIN_RAIL_CLEARANCE_S = 0.004;
const MAX_TIP_R2 = 0.99;
const SEARCH_MAX_R2 = 0.985;
const TIP_SOFT_KNEE_START = 0.45;
const TIP_SOFT_KNEE_SPAN = 0.16;
const MAX_PHYSICAL_TIP_RADIUS = 0.76;

function softKneeAxis(u: number): number {
  const absU = Math.abs(u);
  if (absU <= TIP_SOFT_KNEE_START) {
    return u;
  }
  const compressed =
    TIP_SOFT_KNEE_START +
    TIP_SOFT_KNEE_SPAN * Math.tanh((absU - TIP_SOFT_KNEE_START) / TIP_SOFT_KNEE_SPAN);
  return u < 0 ? -compressed : compressed;
}

/**
 * C1-smooth per-axis soft-knee mapping from UI tip offset (playable up to 0.85R)
 * to physical cue-ball contact offset:
 * - Identity for |u| <= 0.45 on each axis so natural roll (b = +0.40R) and standard shots stay exact.
 * - Independent per-axis tanh compression for |u| > 0.45:
 *     u_phys = sign(u) * (0.45 + 0.16 * tanh((|u| - 0.45) / 0.16))
 *   mapping 0.60 -> 0.567 and 0.85 -> 0.608 (pro max R*omega/v ≈ 1.52).
 * - Horizontal English (a) and vertical follow/draw (b) are decoupled so adjusting b never
 *   shifts a_phys or the squirt angle. Only if hypot(a_phys, b_phys) exceeds 0.76 is b_phys
 *   clamped while preserving a_phys exactly.
 */
export function mapUiTipOffsetToPhysical(
  tip: TipOffsetNormalized
): TipOffsetNormalized {
  const a = Number.isFinite(tip.a) ? tip.a : 0;
  const b = Number.isFinite(tip.b) ? tip.b : 0;
  const aPhys = softKneeAxis(a);
  let bPhys = softKneeAxis(b);

  const maxR2 = MAX_PHYSICAL_TIP_RADIUS * MAX_PHYSICAL_TIP_RADIUS;
  if (aPhys * aPhys + bPhys * bPhys > maxR2) {
    const maxB = Math.sqrt(Math.max(0, maxR2 - aPhys * aPhys));
    bPhys = clamp(bPhys, -maxB, maxB);
  }

  return { a: aPhys, b: bPhys };
}

/**
 * Computes the effective cue-ball launch azimuth in the XY plane after squirt deflection,
 * using the soft-knee mapped physical tip offset.
 */
export function computeEffectiveAimAngle(
  aimAngle: number,
  tipOffset: TipOffsetNormalized,
  config: PhysicsConfig
): number {
  if (!config.enableSquirt) {
    return aimAngle;
  }
  const phys = mapUiTipOffsetToPhysical(tipOffset);
  return aimAngle + phys.a * config.squirtFactor;
}

/**
 * Maps normalized shot power in [0, 1] linearly to cue delivery speed in [0, config.maxCueSpeed].
 * Linear mapping keeps physics calibration and tests deterministic and predictable.
 */
export function powerToCueSpeed(powerNormalized: number, config: PhysicsConfig): number {
  return clamp(powerNormalized, 0, 1) * config.maxCueSpeed;
}

/**
 * 2D slab ray-vs-AABB intersection over s in [0, maxS].
 * Ray: p(s) = (ox + s * vx, oy + s * vy).
 */
function intersectRayAABB2D(
  ox: number,
  oy: number,
  vx: number,
  vy: number,
  minX: number,
  maxX: number,
  minY: number,
  maxY: number,
  maxS: number
): [number, number] | null {
  let tMin = 0;
  let tMax = maxS;

  if (Math.abs(vx) <= 1e-12) {
    if (ox < minX || ox > maxX) {
      return null;
    }
  } else {
    const invVx = 1 / vx;
    let t1 = (minX - ox) * invVx;
    let t2 = (maxX - ox) * invVx;
    if (t1 > t2) {
      const tmp = t1;
      t1 = t2;
      t2 = tmp;
    }
    tMin = Math.max(tMin, t1);
    tMax = Math.min(tMax, t2);
    if (tMin > tMax) {
      return null;
    }
  }

  if (Math.abs(vy) <= 1e-12) {
    if (oy < minY || oy > maxY) {
      return null;
    }
  } else {
    const invVy = 1 / vy;
    let t1 = (minY - oy) * invVy;
    let t2 = (maxY - oy) * invVy;
    if (t1 > t2) {
      const tmp = t1;
      t1 = t2;
      t2 = tmp;
    }
    tMin = Math.max(tMin, t1);
    tMax = Math.min(tMax, t2);
    if (tMin > tMax) {
      return null;
    }
  }

  if (tMax < 0 || tMin > maxS) {
    return null;
  }
  return [tMin, tMax];
}

interface ObstructionBox2D {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  height: number;
}

function distPointToBoxXY(px: number, py: number, box: ObstructionBox2D): number {
  const dx = px < box.minX ? box.minX - px : px > box.maxX ? px - box.maxX : 0;
  const dy = py < box.minY ? box.minY - py : py > box.maxY ? py - box.maxY : 0;
  return Math.hypot(dx, dy);
}

/**
 * Exact minimum elevation angle phi in [0, pi/2] so that the bottom of a cue shaft
 * of radius rShaft clears obstacle height zTarget at horizontal distance s > 0:
 *   zTip + s * tan(phi) - rShaft / cos(phi) >= zTarget
 * Multiplying by cos(phi) > 0 gives s * sin(phi) - dz * cos(phi) >= rShaft,
 * whose exact root is phi = atan2(dz, s) + asin(rShaft / hypot(s, dz)).
 */
function solveClearanceElevationRad(
  zTip: number,
  zTarget: number,
  s: number,
  rShaft: number
): number {
  const dz = zTarget - zTip;
  if (dz + rShaft <= 0) {
    return 0;
  }
  const dist = Math.hypot(s, dz);
  if (dist <= rShaft) {
    return Math.PI * 0.5;
  }
  const phi = Math.atan2(dz, s) + Math.asin(rShaft / dist);
  return clamp(phi, 0, Math.PI * 0.5);
}

function combineObstructionReason(
  first: CueObstructionReason,
  second: CueObstructionReason
): CueObstructionReason {
  const hasRail =
    first === 'rail' || first === 'both' || second === 'rail' || second === 'both';
  const hasBall =
    first === 'ball' || first === 'both' || second === 'ball' || second === 'both';
  if (hasRail && hasBall) {
    return 'both';
  }
  if (hasRail) {
    return 'rail';
  }
  if (hasBall) {
    return 'ball';
  }
  return 'none';
}

/**
 * Evaluates 3D physical cue-stick clearance (against wooden rail frames and surrounding balls),
 * minimum required elevation angle, miscue boundary, and nearest playable tip offset.
 */
export function evaluateCueConstraints(
  cueBall: BallState,
  allBalls: readonly BallState[],
  aimAngle: number,
  requestedTipOffset: TipOffsetNormalized,
  table: TableConfig,
  geometry: TableGeometry,
  config: PhysicsConfig
): CueConstraintResult {
  const R = table.ballRadius;
  const dx = Math.cos(aimAngle);
  const dy = Math.sin(aimAngle);
  // Shooter's right unit vector: r = d x z_hat = (sin(aimAngle), -cos(aimAngle), 0)
  const rx = dy;
  const ry = -dx;
  // Backward cue-shaft horizontal unit direction: -d
  const bx = -dx;
  const by = -dy;

  const cueLength = Math.max(config.cueLength, 1e-6);
  const railCheckRange = clamp(config.railClearanceCheckRange, 0.05, cueLength);
  const shaftRadiusAt = (s: number): number => {
    const t = clamp(s / cueLength, 0, 1);
    return config.cueTipRadius + (config.cueButtRadius - config.cueTipRadius) * t;
  };
  const maxRailShaftRadius = shaftRadiusAt(railCheckRange);

  const railObstacles: ObstructionBox2D[] =
    geometry.cushionBoxes && geometry.cushionBoxes.length > 0
      ? [...geometry.railBoxes, ...geometry.cushionBoxes]
      : [...geometry.railBoxes];

  // Pre-filter active potential obstructing balls once per constraint evaluation
  const otherBalls: BallState[] = [];
  for (let i = 0; i < allBalls.length; i += 1) {
    const other = allBalls[i];
    if (other.id !== cueBall.id && !other.pocketed) {
      otherBalls.push(other);
    }
  }

  const evaluateTipPoint = (a: number, b: number): TipPointEvaluation => {
    const r2 = a * a + b * b;
    if (!Number.isFinite(a) || !Number.isFinite(b) || r2 >= MAX_TIP_R2) {
      return {
        playable: false,
        insideDisk: false,
        minElevationDeg: 90,
        incidenceAngleDeg: 90,
        wouldMiscue: true,
        obstruction: 'none',
      };
    }

    const c = Math.sqrt(1 - r2);
    const pTipX = cueBall.position.x - c * R * dx + a * R * rx;
    const pTipY = cueBall.position.y - c * R * dy + a * R * ry;
    const zTip = R * (1 + b);

    let railElevRad = 0;
    let ballElevRad = 0;

    // 1. Wooden rail frame & rubber cushion-nose interference (within active bridge/rail range)
    for (let i = 0; i < railObstacles.length; i += 1) {
      const box = railObstacles[i];
      const initHit = intersectRayAABB2D(
        pTipX,
        pTipY,
        bx,
        by,
        box.minX - maxRailShaftRadius,
        box.maxX + maxRailShaftRadius,
        box.minY - maxRailShaftRadius,
        box.maxY + maxRailShaftRadius,
        railCheckRange
      );
      if (initHit === null) {
        continue;
      }

      const rRefined = shaftRadiusAt(initHit[1]);
      const refinedHit = intersectRayAABB2D(
        pTipX,
        pTipY,
        bx,
        by,
        box.minX - rRefined,
        box.maxX + rRefined,
        box.minY - rRefined,
        box.maxY + rRefined,
        railCheckRange
      );
      if (refinedHit === null) {
        continue;
      }

      // If the ray centerline intersects the unexpanded obstacle box, solve exact 3D cylinder
      // clearance directly over its entry and exit edges; otherwise evaluate grazing contact
      // with reduced effective vertical half-thickness sqrt(rS^2 - lat^2).
      const rawHit = intersectRayAABB2D(
        pTipX,
        pTipY,
        bx,
        by,
        box.minX,
        box.maxX,
        box.minY,
        box.maxY,
        railCheckRange
      );

      if (rawHit !== null) {
        const sCheck = Math.max(rawHit[0], MIN_RAIL_CLEARANCE_S);
        const sExit = Math.max(rawHit[1], MIN_RAIL_CLEARANCE_S);
        const phiEnter = solveClearanceElevationRad(
          zTip,
          box.height,
          sCheck,
          shaftRadiusAt(sCheck)
        );
        const phiExit = solveClearanceElevationRad(
          zTip,
          box.height,
          sExit,
          shaftRadiusAt(sExit)
        );
        const phiNeeded = Math.max(phiEnter, phiExit);
        if (phiNeeded > railElevRad) {
          railElevRad = phiNeeded;
        }
      } else {
        const sStart = Math.max(refinedHit[0], MIN_RAIL_CLEARANCE_S);
        const sEnd = Math.max(refinedHit[1], sStart);
        const sampleCount = 8;
        const evaluateGrazingAt = (s: number): void => {
          const rS = shaftRadiusAt(s);
          const lat = distPointToBoxXY(pTipX + s * bx, pTipY + s * by, box);
          if (lat < rS) {
            const rEff = Math.sqrt(Math.max(0, rS * rS - lat * lat));
            const phiSample = solveClearanceElevationRad(zTip, box.height, s, rEff);
            if (phiSample > railElevRad) {
              railElevRad = phiSample;
            }
          }
        };

        for (let k = 0; k <= sampleCount; k += 1) {
          const s = sStart + ((sEnd - sStart) * k) / sampleCount;
          evaluateGrazingAt(s);
        }

        // Also sample near the tapered shaft onset when running nearly parallel to a rail edge
        const rSlope = (config.cueButtRadius - config.cueTipRadius) / cueLength;
        if (rSlope > 1e-9) {
          const latStart = distPointToBoxXY(pTipX + sStart * bx, pTipY + sStart * by, box);
          if (latStart >= shaftRadiusAt(sStart) && latStart < rRefined) {
            const sOnset = clamp(
              (latStart - config.cueTipRadius) / rSlope + 0.002,
              sStart,
              sEnd
            );
            evaluateGrazingAt(sOnset);
          }
        }
      }
    }

    // 2. Obstructing ball interference against other active balls behind the tip
    // Exact 3D sphere-tangent clearance for Minkowski radius (R + rS) at lateral offset lat.
    for (let i = 0; i < otherBalls.length; i += 1) {
      const other = otherBalls[i];
      const relX = other.position.x - pTipX;
      const relY = other.position.y - pTipY;
      const sProj = relX * bx + relY * by;
      if (sProj <= 0 || sProj >= cueLength) {
        continue;
      }
      const lat = Math.abs(relX * rx + relY * ry);
      const rS = shaftRadiusAt(sProj);
      const sumR = R + rS;
      if (lat < sumR) {
        const dz = R - zTip;
        const rEff = Math.sqrt(Math.max(0, sumR * sumR - lat * lat));
        const dist = Math.hypot(sProj, dz);
        const phiBall =
          dist <= rEff
            ? Math.PI * 0.5
            : clamp(
                Math.atan2(dz, sProj) + Math.asin(clamp(rEff / dist, 0, 1)),
                0,
                Math.PI * 0.5
              );
        if (phiBall > ballElevRad) {
          ballElevRad = phiBall;
        }
      }
    }

    const railObstructed = railElevRad > OBSTRUCTION_ELEV_EPS_RAD;
    const ballObstructed = ballElevRad > OBSTRUCTION_ELEV_EPS_RAD;
    const obstruction: CueObstructionReason =
      railObstructed && ballObstructed
        ? 'both'
        : railObstructed
          ? 'rail'
          : ballObstructed
            ? 'ball'
            : 'none';

    const minElevRad = Math.max(0, railElevRad, ballElevRad);
    const minElevationDeg = radToDeg(minElevRad);

    // Local incidence angle alpha between elevated cue axis sHat and ball inward normal -nTip
    const cosAlpha = clamp(c * Math.cos(minElevRad) + b * Math.sin(minElevRad), -1, 1);
    const alpha = Math.acos(cosAlpha);
    const incidenceAngleDeg = radToDeg(alpha);
    const wouldMiscue =
      Math.sin(alpha) > config.maxSafeTipOffsetRatio + 1e-9 || cosAlpha <= 1e-9;
    const playable = !wouldMiscue && minElevationDeg <= config.maxNormalElevationDeg + 1e-6;

    return {
      playable,
      insideDisk: true,
      minElevationDeg,
      incidenceAngleDeg,
      wouldMiscue,
      obstruction,
    };
  };

  // Scan + binary search for lowest playable vertical offset b along a fixed horizontal offset a
  const findMinPlayableBAlongA = (a: number): number | null => {
    if (!Number.isFinite(a) || a * a >= SEARCH_MAX_R2) {
      return null;
    }
    const maxB = Math.sqrt(Math.max(0, SEARCH_MAX_R2 - a * a));
    const steps = 80;
    const stepSize = (2 * maxB) / steps;
    let prevB = -maxB;
    for (let i = 0; i <= steps; i += 1) {
      const b = -maxB + i * stepSize;
      if (evaluateTipPoint(a, b).playable) {
        if (i === 0) {
          return b;
        }
        let lo = prevB;
        let hi = b;
        for (let iter = 0; iter < 14; iter += 1) {
          const mid = 0.5 * (lo + hi);
          if (evaluateTipPoint(a, mid).playable) {
            hi = mid;
          } else {
            lo = mid;
          }
        }
        return hi;
      }
      prevB = b;
    }
    return null;
  };

  const reqA = Number.isFinite(requestedTipOffset.a) ? requestedTipOffset.a : 0;
  const reqB = Number.isFinite(requestedTipOffset.b) ? requestedTipOffset.b : 0;
  const requestedEval = evaluateTipPoint(reqA, reqB);
  const centerEval = evaluateTipPoint(0, 0);

  let clampedTipOffset: TipOffsetNormalized;
  let wasClamped = false;

  if (requestedEval.playable) {
    clampedTipOffset = { a: reqA, b: reqB };
  } else {
    wasClamped = true;
    let bestA = 0;
    let bestB = 0;
    let bestDistSq = Number.POSITIVE_INFINITY;
    let foundPlayable = false;

    const consider = (candA: number, candB: number): void => {
      if (!evaluateTipPoint(candA, candB).playable) {
        return;
      }
      const da = candA - reqA;
      const db = candB - reqB;
      const distSq = da * da + db * db;
      if (distSq < bestDistSq) {
        bestDistSq = distSq;
        bestA = candA;
        bestB = candB;
        foundPlayable = true;
      }
    };

    // Candidate 1: Radial projection from origin toward requested offset (exact on open table)
    const reqLen = Math.hypot(reqA, reqB);
    if (reqLen > 1e-6 && centerEval.playable) {
      let lo = 0;
      let hi = 1;
      for (let iter = 0; iter < 16; iter += 1) {
        const mid = 0.5 * (lo + hi);
        if (evaluateTipPoint(reqA * mid, reqB * mid).playable) {
          lo = mid;
        } else {
          hi = mid;
        }
      }
      consider(reqA * lo, reqB * lo);
    }

    // Candidate 2: Adjust b vertically at the same horizontal offset a = reqA
    if (reqA * reqA < SEARCH_MAX_R2) {
      const maxB = Math.sqrt(Math.max(0, SEARCH_MAX_R2 - reqA * reqA));
      const bStartUp = clamp(reqB, -maxB, maxB);
      const upSteps = 48;
      if (bStartUp < maxB) {
        let prev = bStartUp;
        for (let i = 1; i <= upSteps; i += 1) {
          const b = bStartUp + ((maxB - bStartUp) * i) / upSteps;
          if (evaluateTipPoint(reqA, b).playable) {
            let lo = prev;
            let hi = b;
            for (let iter = 0; iter < 14; iter += 1) {
              const mid = 0.5 * (lo + hi);
              if (evaluateTipPoint(reqA, mid).playable) {
                hi = mid;
              } else {
                lo = mid;
              }
            }
            consider(reqA, hi);
            break;
          }
          prev = b;
        }
      }

      // Also search downward from reqB in case user requested above the top miscue limit
      const bStartDown = clamp(reqB, -maxB, maxB);
      if (bStartDown > -maxB) {
        let prev = bStartDown;
        for (let i = 1; i <= upSteps; i += 1) {
          const b = bStartDown - ((bStartDown + maxB) * i) / upSteps;
          if (evaluateTipPoint(reqA, b).playable) {
            let lo = b;
            let hi = prev;
            for (let iter = 0; iter < 14; iter += 1) {
              const mid = 0.5 * (lo + hi);
              if (evaluateTipPoint(reqA, mid).playable) {
                lo = mid;
              } else {
                hi = mid;
              }
            }
            consider(reqA, lo);
            break;
          }
          prev = b;
        }
      }
    }

    // Candidate 3: Compact 25x25 grid search across the cue-ball disk to guarantee global optimum
    const gridN = 25;
    const gridLimit = 0.96;
    const gridStep = (2 * gridLimit) / (gridN - 1);
    let gridBestA = 0;
    let gridBestB = 0;
    let gridBestDistSq = Number.POSITIVE_INFINITY;
    let gridFound = false;

    for (let ix = 0; ix < gridN; ix += 1) {
      const ga = -gridLimit + ix * gridStep;
      const ga2 = ga * ga;
      for (let iy = 0; iy < gridN; iy += 1) {
        const gb = -gridLimit + iy * gridStep;
        if (ga2 + gb * gb >= SEARCH_MAX_R2) {
          continue;
        }
        if (evaluateTipPoint(ga, gb).playable) {
          const da = ga - reqA;
          const db = gb - reqB;
          const distSq = da * da + db * db;
          if (distSq < gridBestDistSq) {
            gridBestDistSq = distSq;
            gridBestA = ga;
            gridBestB = gb;
            gridFound = true;
          }
        }
      }
    }

    if (gridFound) {
      consider(gridBestA, gridBestB);
      // Local 7x7 refinement around best grid cell
      const fineN = 7;
      const fineHalf = gridStep;
      const fineStep = (2 * fineHalf) / (fineN - 1);
      for (let ix = 0; ix < fineN; ix += 1) {
        const fa = gridBestA - fineHalf + ix * fineStep;
        const fa2 = fa * fa;
        for (let iy = 0; iy < fineN; iy += 1) {
          const fb = gridBestB - fineHalf + iy * fineStep;
          if (fa2 + fb * fb >= SEARCH_MAX_R2) {
            continue;
          }
          consider(fa, fb);
        }
      }
    }

    // Fallback: scan vertical centerline (a = 0) for any playable or least-elevated safe point
    if (!foundPlayable) {
      const fallbackSteps = 100;
      const fallbackLimit = 0.96;
      let fallbackB = clamp(config.maxSafeTipOffsetRatio, 0, 0.85);
      let lowestElev = Number.POSITIVE_INFINITY;
      for (let i = 0; i <= fallbackSteps; i += 1) {
        const b = -fallbackLimit + (2 * fallbackLimit * i) / fallbackSteps;
        const ev = evaluateTipPoint(0, b);
        if (ev.playable) {
          consider(0, b);
        } else if (!ev.wouldMiscue && ev.minElevationDeg < lowestElev) {
          lowestElev = ev.minElevationDeg;
          fallbackB = b;
        }
      }
      if (!foundPlayable) {
        bestA = 0;
        bestB = fallbackB;
      }
    }

    clampedTipOffset = { a: bestA, b: bestB };
  }

  const clampedEval = wasClamped
    ? evaluateTipPoint(clampedTipOffset.a, clampedTipOffset.b)
    : requestedEval;

  const minPlayableB =
    findMinPlayableBAlongA(clampedTipOffset.a) ?? findMinPlayableBAlongA(0) ?? 1;

  const obstructionReason = combineObstructionReason(
    requestedEval.obstruction,
    centerEval.obstruction
  );
  const obstructed = obstructionReason !== 'none';

  return {
    obstructed,
    obstructionReason,
    minElevationDeg: clampedEval.minElevationDeg,
    minPlayableB,
    maxSafeRadius: config.maxSafeTipOffsetRatio,
    requestedTipOffset: { a: reqA, b: reqB },
    clampedTipOffset,
    wasClamped,
    wouldMiscue: clampedEval.wouldMiscue,
    evaluateTipPoint,
  };
}

/**
 * Computes rigid-body 3D cue-ball impulse, initial linear velocity (including optional squirt),
 * exact 3D angular velocity (follow/draw, side English, and elevated swerve), and miscue dynamics.
 */
export function computeCueStrike(
  cueBall: BallState,
  allBalls: readonly BallState[],
  input: CueStrikeInput,
  table: TableConfig,
  geometry: TableGeometry,
  config: PhysicsConfig
): CueStrikeOutcome {
  const constraints = evaluateCueConstraints(
    cueBall,
    allBalls,
    input.aimAngle,
    input.tipOffset,
    table,
    geometry,
    config
  );

  const enforce = input.enforceConstraints ?? true;
  const allowMiscue = input.allowMiscue ?? true;

  const appliedTipOffset: TipOffsetNormalized = enforce
    ? { a: constraints.clampedTipOffset.a, b: constraints.clampedTipOffset.b }
    : { a: input.tipOffset.a, b: input.tipOffset.b };

  const tipEval = constraints.evaluateTipPoint(appliedTipOffset.a, appliedTipOffset.b);
  const requestedElevationDeg = Math.max(0, input.elevationDeg ?? 0);
  const elevationDeg = clamp(Math.max(requestedElevationDeg, tipEval.minElevationDeg), 0, 90);
  const phi = degToRad(elevationDeg);

  const a = appliedTipOffset.a;
  const b = appliedTipOffset.b;
  const r2 = a * a + b * b;
  const c = r2 < 1 ? Math.sqrt(1 - r2) : 0;

  const cosPhi = Math.cos(phi);
  const sinPhi = Math.sin(phi);
  const cosAlpha = c * cosPhi + b * sinPhi;
  const sinAlpha = Math.sqrt(Math.max(0, 1 - cosAlpha * cosAlpha));

  const miscue =
    allowMiscue &&
    (r2 >= MAX_TIP_R2 || cosAlpha <= 1e-9 || sinAlpha > config.maxSafeTipOffsetRatio + 1e-6);

  const m = table.ballMass;
  const mc = config.cueMass;
  const R = table.ballRadius;
  const cueSpeed = Math.max(0, input.cueSpeed);

  const dx = Math.cos(input.aimAngle);
  const dy = Math.sin(input.aimAngle);
  const rx = dy;
  const ry = -dx;
  const d = vec3(dx, dy, 0);

  if (miscue) {
    // Elevated rigid-body cue-sphere impulse magnitude (slate constrains v_z = 0 => cos^2(phi))
    const jMagMiscueBase =
      (1 + config.cueTipRestitution) *
      ((m * mc) / (m + mc * (cosPhi * cosPhi + 2.5 * sinAlpha * sinAlpha))) *
      cueSpeed;
    const jMiscue = 0.25 * jMagMiscueBase;
    const rng = input.rng ?? Math.random;
    const deflectSign = Math.abs(a) > 1e-3 ? Math.sign(a) : rng() < 0.5 ? -1 : 1;
    const deflectDeg = 15 + rng() * 20;
    const velAngle = input.aimAngle + degToRad(deflectSign * deflectDeg);

    const vSpeed = (jMiscue * cosPhi) / m;
    const initialVelocity = vec3(
      vSpeed * Math.cos(velAngle),
      vSpeed * Math.sin(velAngle),
      0
    );

    // Clamp (a, b) inside unit disk for bounded glancing spin on miscue
    const tipNorm = Math.hypot(a, b);
    const aSpin = tipNorm > 1 ? a / tipNorm : a;
    const bSpin = tipNorm > 1 ? b / tipNorm : b;
    const cSpin = Math.sqrt(Math.max(0, 1 - aSpin * aSpin - bSpin * bSpin));
    const pTipRel = vec3(
      -cSpin * R * dx + aSpin * R * rx,
      -cSpin * R * dy + aSpin * R * ry,
      bSpin * R
    );
    const sHat = vec3(cosPhi * dx, cosPhi * dy, -sinPhi);
    const initialAngularVelocity = scaleVec3(
      crossVec3(pTipRel, sHat),
      (0.3 * jMiscue) / (0.4 * m * R * R)
    );

    return {
      appliedTipOffset,
      elevationDeg,
      miscue: true,
      initialVelocity,
      initialAngularVelocity,
      constraints,
    };
  }

  // Apply C1-smooth soft-knee physical mapping so large UI offsets (up to 0.85R)
  // avoid unphysical speed collapse, excessive R*omega/v, and exaggerated squirt.
  const physTip = mapUiTipOffsetToPhysical(appliedTipOffset);
  const aPhys = physTip.a;
  const bPhys = physTip.b;
  const r2Phys = aPhys * aPhys + bPhys * bPhys;
  const cPhys = r2Phys < 1 ? Math.sqrt(1 - r2Phys) : 0;
  const cosAlphaPhys = cPhys * cosPhi + bPhys * sinPhi;
  const sinAlphaPhys = Math.sqrt(Math.max(0, 1 - cosAlphaPhys * cosAlphaPhys));

  // Exact elevated rigid-body cue-sphere impulse magnitude:
  // slate constrains v_z = 0, so effective translational term along sHat is cos^2(phi)
  const jMag =
    (1 + config.cueTipRestitution) *
    ((m * mc) / (m + mc * (cosPhi * cosPhi + 2.5 * sinAlphaPhys * sinAlphaPhys))) *
    cueSpeed;

  // Right-handed XY: Right English (a > 0) squirts slightly to the LEFT (+angle).
  const velAngle = computeEffectiveAimAngle(input.aimAngle, appliedTipOffset, config);

  const vSpeed = (jMag * cosPhi) / m;
  const initialVelocity = vec3(
    vSpeed * Math.cos(velAngle),
    vSpeed * Math.sin(velAngle),
    0
  );

  // Exact 3D torque impulse: omega = (r_tip x (J * sHat)) / I, I = 0.4 * m * R^2
  const pTipRel = vec3(
    -cPhys * R * dx + aPhys * R * rx,
    -cPhys * R * dy + aPhys * R * ry,
    bPhys * R
  );
  const sHat = vec3(cosPhi * dx, cosPhi * dy, -sinPhi);
  const rawOmega = scaleVec3(crossVec3(pTipRel, sHat), jMag / (0.4 * m * R * R));

  // Scale the swerve spin component (along aim axis d) by config.swerveScale
  const omegaD = dotVec3(rawOmega, d);
  const initialAngularVelocity = addScaledVec3(
    rawOmega,
    d,
    omegaD * (config.swerveScale - 1)
  );

  return {
    appliedTipOffset,
    elevationDeg,
    miscue: false,
    initialVelocity,
    initialAngularVelocity,
    constraints,
  };
}
