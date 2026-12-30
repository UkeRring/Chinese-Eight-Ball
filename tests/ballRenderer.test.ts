import { describe, expect, it } from 'vitest';
import {
  quatNormalize,
  quatRotateVec3,
  vec3,
  type Quat,
} from '../src/physics/math.js';
import {
  computeStripeCapGeometry,
  sampleClippedCapRimPoint,
  STRIPE_CAP_HALF_ANGLE,
  type StripeCapGeometry,
} from '../src/renderer/ballRenderer.js';

const CAP_COS = Math.cos(STRIPE_CAP_HALF_ANGLE);
const CAP_SIN = Math.sin(STRIPE_CAP_HALF_ANGLE);
const MAX_PSI0_RAD = (54.01 * Math.PI) / 180;

/** Deterministic Mulberry32 PRNG in [0, 1) */
function createSeededRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Shoemake (1992) uniform random unit quaternion sampling over SO(3) */
function sampleUniformQuat(rng: () => number): Quat {
  const u1 = rng();
  const u2 = rng();
  const u3 = rng();
  const s1 = Math.sqrt(1 - u1);
  const s2 = Math.sqrt(u1);
  const t1 = 2 * Math.PI * u2;
  const t2 = 2 * Math.PI * u3;
  return {
    x: s1 * Math.sin(t1),
    y: s1 * Math.cos(t1),
    z: s2 * Math.sin(t2),
    w: s2 * Math.cos(t2),
  };
}

/** Computes the exact shoelace polygon area fraction (area / pi) of the rendered clipped cap */
function computeSampledClippedAreaFraction(
  cap: Extract<StripeCapGeometry, { kind: 'clipped' }>,
  rimSteps = 32,
  arcSteps = 24
): number {
  const poly: Array<{ u: number; v: number }> = [];

  // 1. Front-hemisphere rim from -theta0 to +theta0
  for (let i = 0; i <= rimSteps; i++) {
    const theta = -cap.theta0 + (i / rimSteps) * (2 * cap.theta0);
    poly.push(sampleClippedCapRimPoint(cap, theta));
  }

  // 2. Outer silhouette arc from +psi0 counter-clockwise through 0 to -psi0
  for (let i = 1; i < arcSteps; i++) {
    const psi = cap.psi0 - (i / arcSteps) * (2 * cap.psi0);
    poly.push({ u: Math.cos(psi), v: Math.sin(psi) });
  }

  let twiceArea = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    twiceArea += a.u * b.v - b.u * a.v;
  }

  return Math.abs(twiceArea * 0.5) / Math.PI;
}

function hasAllFiniteFields(cap: StripeCapGeometry): boolean {
  if (!Number.isFinite(cap.areaFraction)) {
    return false;
  }
  if (cap.kind === 'full') {
    return (
      Number.isFinite(cap.screenAngle) &&
      Number.isFinite(cap.centerU) &&
      Number.isFinite(cap.radiusU) &&
      Number.isFinite(cap.radiusV)
    );
  }
  if (cap.kind === 'clipped') {
    return (
      Number.isFinite(cap.screenAngle) &&
      Number.isFinite(cap.cosPhi) &&
      Number.isFinite(cap.sinPhi) &&
      Number.isFinite(cap.capCos) &&
      Number.isFinite(cap.capSin) &&
      Number.isFinite(cap.theta0) &&
      Number.isFinite(cap.u0) &&
      Number.isFinite(cap.v0) &&
      Number.isFinite(cap.psi0)
    );
  }
  return true;
}

describe('P0-1 Striped Ball Analytical Polar Cap Projection', () => {
  it('stays singularity-free, bounded, and never turns solid white across 10,000 uniform random unit quaternions', () => {
    const rng = createSeededRng(20261230);
    const localPole = vec3(0, 1, 0);

    let minTotalArea = Infinity;
    let maxTotalArea = -Infinity;
    let maxBackCrescentArea = 0;
    let maxPsi0 = 0;
    let minClippedU0 = Infinity;
    let minBackRimU = Infinity;
    let maxPolyAreaErr = 0;
    let clippedCount = 0;
    let backCrescentCount = 0;
    let violations = 0;

    for (let iter = 0; iter < 10_000; iter++) {
      const q = sampleUniformQuat(rng);
      const pole = quatRotateVec3(q, localPole);
      const capPos = computeStripeCapGeometry(pole);
      const capNeg = computeStripeCapGeometry({
        x: -pole.x,
        y: -pole.y,
        z: -pole.z,
      });

      if (!hasAllFiniteFields(capPos) || !hasAllFiniteFields(capNeg)) {
        violations++;
        continue;
      }

      for (const cap of [capPos, capNeg]) {
        if (cap.areaFraction < 0 || cap.areaFraction > 0.66) {
          violations++;
        }

        if (cap.kind === 'clipped') {
          clippedCount++;
          if (cap.psi0 > maxPsi0) maxPsi0 = cap.psi0;
          if (cap.u0 < minClippedU0) minClippedU0 = cap.u0;

          if (
            !(cap.psi0 > 0 && cap.psi0 < MAX_PSI0_RAD) ||
            !(cap.u0 >= CAP_COS - 1e-9 && cap.u0 < 1) ||
            !(cap.v0 > 0) ||
            !(cap.theta0 > 0 && cap.theta0 < Math.PI)
          ) {
            violations++;
          }

          // Sample rim boundary points to verify containment and no origin wrapping
          const samples = 16;
          for (let s = 0; s <= samples; s++) {
            const theta = -cap.theta0 + (s / samples) * (2 * cap.theta0);
            const pt = sampleClippedCapRimPoint(cap, theta);
            if (
              !Number.isFinite(pt.u) ||
              !Number.isFinite(pt.v) ||
              pt.u * pt.u + pt.v * pt.v > 1 + 1e-9
            ) {
              violations++;
            }

            // When P.z < 0 (back-facing peeking crescent), every boundary point MUST
            // stay strictly in the u > 0 half-plane, proving it can never enclose (0, 0)
            if (cap.cosPhi < 0) {
              if (pt.u < minBackRimU) minBackRimU = pt.u;
              if (!(pt.u > 0 && pt.u >= cap.u0 - 1e-9)) {
                violations++;
              }
            }
          }

          if (cap.cosPhi < 0) {
            backCrescentCount++;
            if (cap.areaFraction > maxBackCrescentArea) {
              maxBackCrescentArea = cap.areaFraction;
            }
          }

          // Periodically cross-check exact analytical area against rendered polygon shoelace area
          if (iter % 25 === 0) {
            const polyArea = computeSampledClippedAreaFraction(cap, 48, 32);
            const err = Math.abs(polyArea - cap.areaFraction);
            if (err > maxPolyAreaErr) maxPolyAreaErr = err;
          }
        }
      }

      const totalArea = capPos.areaFraction + capNeg.areaFraction;
      if (totalArea < minTotalArea) minTotalArea = totalArea;
      if (totalArea > maxTotalArea) maxTotalArea = totalArea;

      if (totalArea < 0.28 || totalArea > 0.66 || totalArea >= 0.9) {
        violations++;
      }
    }

    expect(violations).toBe(0);
    expect(clippedCount).toBeGreaterThan(10_000);
    expect(backCrescentCount).toBeGreaterThan(5_000);
    expect(maxPsi0).toBeLessThan(MAX_PSI0_RAD);
    expect(minClippedU0).toBeGreaterThanOrEqual(CAP_COS - 1e-9);
    expect(minBackRimU).toBeGreaterThan(0);
    expect(maxBackCrescentArea).toBeLessThan(0.16);
    expect(maxPolyAreaErr).toBeLessThan(0.002);
    // Exact physical combined cap coverage lies in [~0.297, ~0.655] << 0.90
    expect(minTotalArea).toBeGreaterThan(0.29);
    expect(maxTotalArea).toBeLessThan(0.66);
  });

  it('fixes the previously broken orientation q = { x: 0.3827, y: 0, z: 0, w: 0.9239 } (|pole.z| ≈ 0.707)', () => {
    const q = quatNormalize({ x: 0.3827, y: 0, z: 0, w: 0.9239 });
    const pole = quatRotateVec3(q, vec3(0, 1, 0));

    expect(Math.abs(pole.z)).toBeCloseTo(Math.SQRT1_2, 3);

    const frontCap = computeStripeCapGeometry(pole);
    const backCap = computeStripeCapGeometry({
      x: -pole.x,
      y: -pole.y,
      z: -pole.z,
    });

    // Back cap must be a thin peeking crescent (< 0.10 of ball disk), NEVER a full white disk (1.0)
    expect(backCap.kind).toBe('clipped');
    if (backCap.kind !== 'clipped') {
      throw new Error('Expected backCap to be clipped');
    }
    expect(backCap.cosPhi).toBeLessThan(-0.7);
    expect(backCap.u0).toBeGreaterThan(0.8);
    expect(backCap.psi0).toBeGreaterThan(0);
    expect(backCap.psi0).toBeLessThan(STRIPE_CAP_HALF_ANGLE);
    expect(backCap.areaFraction).toBeGreaterThan(0);
    expect(backCap.areaFraction).toBeLessThan(0.1);

    const backPolyArea = computeSampledClippedAreaFraction(backCap);
    expect(backPolyArea).toBeCloseTo(backCap.areaFraction, 3);
    expect(backPolyArea).toBeLessThan(0.1);

    for (let i = 0; i <= 28; i++) {
      const theta = -backCap.theta0 + (i / 28) * (2 * backCap.theta0);
      const pt = sampleClippedCapRimPoint(backCap, theta);
      expect(pt.u).toBeGreaterThan(0.8);
    }

    // Front cap must also be cleanly clipped and physically bounded
    expect(frontCap.kind).toBe('clipped');
    if (frontCap.kind !== 'clipped') {
      throw new Error('Expected frontCap to be clipped');
    }
    expect(frontCap.areaFraction).toBeGreaterThan(0.4);
    expect(frontCap.areaFraction).toBeLessThan(0.55);

    const frontPolyArea = computeSampledClippedAreaFraction(frontCap, 128, 64);
    expect(frontPolyArea).toBeCloseTo(frontCap.areaFraction, 3);

    // Combined coverage leaves ~53% colored equatorial band clearly visible
    expect(frontCap.areaFraction + backCap.areaFraction).toBeLessThan(0.55);
  });

  it('transitions smoothly and monotonically across silhouette boundaries P.z = ±sin(54°) with zero jumps', () => {
    const zSamples = [
      -1,
      -CAP_SIN - 1e-3,
      -CAP_SIN - 1e-11,
      -CAP_SIN,
      -CAP_SIN + 1e-9,
      -CAP_SIN + 1e-5,
      -CAP_SIN + 1e-3,
      -0.5,
      0,
      0.5,
      CAP_SIN - 1e-3,
      CAP_SIN - 1e-5,
      CAP_SIN - 1e-9,
      CAP_SIN,
      CAP_SIN + 1e-11,
      CAP_SIN + 1e-3,
      1,
    ];

    let prevArea = -1;
    for (const pz of zSamples) {
      const sinPhi = Math.sqrt(Math.max(0, 1 - pz * pz));
      const cap = computeStripeCapGeometry({ x: sinPhi, y: 0, z: pz });
      expect(hasAllFiniteFields(cap)).toBe(true);
      expect(cap.areaFraction).toBeGreaterThanOrEqual(prevArea - 1e-9);
      prevArea = cap.areaFraction;
    }

    // Exact pole-on view: front full circle (area = sin^2(54°)), back hidden (0)
    const poleUp = computeStripeCapGeometry({ x: 0, y: 0, z: 1 });
    const poleDown = computeStripeCapGeometry({ x: 0, y: 0, z: -1 });
    expect(poleUp.kind).toBe('full');
    expect(poleDown.kind).toBe('hidden');
    expect(poleUp.areaFraction).toBeCloseTo(CAP_SIN * CAP_SIN, 6);
    expect(poleDown.areaFraction).toBe(0);

    // Exact equator-on view: symmetric circular segments of half-angle 54°
    const eqPos = computeStripeCapGeometry({ x: 1, y: 0, z: 0 });
    const eqNeg = computeStripeCapGeometry({ x: -1, y: 0, z: 0 });
    expect(eqPos.kind).toBe('clipped');
    expect(eqNeg.kind).toBe('clipped');
    const expectedSegArea =
      (STRIPE_CAP_HALF_ANGLE - CAP_SIN * CAP_COS) / Math.PI;
    expect(eqPos.areaFraction).toBeCloseTo(expectedSegArea, 6);
    expect(eqNeg.areaFraction).toBeCloseTo(expectedSegArea, 6);
  });
});
