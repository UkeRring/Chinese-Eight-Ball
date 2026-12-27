import { describe, expect, it } from 'vitest';
import { CHINESE_8_BALL_TABLE } from '../src/config/tableConfig.js';
import { LAB_SCENARIOS } from '../src/lab/scenarios.js';
import {
  buildTableGeometry,
  createBall,
  degToRad,
  dotVec3,
  lengthXY,
} from '../src/physics/index.js';
import {
  clampBallPositionOnTable,
  computeAimPreview,
} from '../src/ui/inputController.js';

describe('Phase 2 Lab Scenarios Integrity', () => {
  it('all 6 lab scenarios spawn valid, non-overlapping active balls inside table bounds', () => {
    const table = CHINESE_8_BALL_TABLE;
    const R = table.ballRadius;
    const halfL = table.length / 2;
    const halfW = table.width / 2;

    expect(LAB_SCENARIOS.length).toBeGreaterThanOrEqual(5);

    for (const scenario of LAB_SCENARIOS) {
      const balls = scenario.createBalls(table);
      expect(balls.some((b) => b.id === 0)).toBe(true);

      for (const b of balls) {
        expect(Math.abs(b.position.x)).toBeLessThanOrEqual(halfL - R + 1e-6);
        expect(Math.abs(b.position.y)).toBeLessThanOrEqual(halfW - R + 1e-6);
      }

      for (let i = 0; i < balls.length; i++) {
        for (let j = i + 1; j < balls.length; j++) {
          const dist = Math.hypot(
            balls[i].position.x - balls[j].position.x,
            balls[i].position.y - balls[j].position.y
          );
          expect(dist).toBeGreaterThanOrEqual(2 * R - 1e-5);
        }
      }
    }
  });
});

describe('Phase 2 Aiming Raycaster & Sandbox Ball Clamping', () => {
  const table = CHINESE_8_BALL_TABLE;
  const geom = buildTableGeometry(table);
  const R = table.ballRadius;

  it('computes exact 30° cut angle and perpendicular 90° stun tangent line on a half-ball cut', () => {
    const balls = [
      createBall(0, 'cue', -0.5, 0, R),
      createBall(1, 'solid', 0, R, R),
    ];

    const preview = computeAimPreview(balls[0], balls, 0, geom, R);
    expect(preview.hitKind).toBe('ball');
    expect(preview.targetBallId).toBe(1);
    expect(preview.cutAngleDeg).not.toBeNull();
    expect(preview.cutAngleDeg!).toBeCloseTo(30, 1);

    expect(preview.objectDir).not.toBeNull();
    expect(preview.tangentDir).not.toBeNull();
    // Tangent line must be orthogonal to object-ball line of centers
    expect(Math.abs(dotVec3(preview.objectDir!, preview.tangentDir!))).toBeLessThan(1e-5);
    expect(lengthXY(preview.tangentDir!)).toBeCloseTo(1, 5);
    // For object ball at +Y, cue ball tangent goes toward -Y
    expect(preview.tangentDir!.y).toBeLessThan(-0.5);
  });

  it('raycasts cleanly to cushions when no object ball is in the aim line', () => {
    const balls = [createBall(0, 'cue', 0, 0, R)];
    const preview = computeAimPreview(balls[0], balls, degToRad(0), geom, R);

    expect(preview.hitKind).toBe('cushion');
    expect(preview.targetBallId).toBeNull();
    expect(preview.ghostPos.x).toBeCloseTo(table.length / 2 - R, 3);
    expect(preview.ghostPos.y).toBeCloseTo(0, 3);
  });

  it('clamps dragged balls inside rails and separates them from overlapping balls', () => {
    const balls = [
      createBall(0, 'cue', 0, 0, R),
      createBall(1, 'solid', 0.2, 0, R),
    ];

    // Drag ball 0 way past the left rail -> should clamp cleanly frozen to left rail
    const railClamped = clampBallPositionOnTable(-5, 0, 0, balls, table);
    expect(railClamped.x).toBeCloseTo(-table.length / 2 + R, 5);

    // Drag ball 0 directly on top of ball 1 -> should separate to >= 2R
    const overlapClamped = clampBallPositionOnTable(0.2 + 0.002, 0.001, 0, balls, table);
    const dist = Math.hypot(overlapClamped.x - 0.2, overlapClamped.y - 0);
    expect(dist).toBeGreaterThanOrEqual(2 * R);
  });
});
