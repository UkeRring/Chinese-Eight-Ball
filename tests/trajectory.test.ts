import { describe, expect, it } from 'vitest';
import { DEFAULT_PHYSICS_CONFIG } from '../src/config/physicsConfig.js';
import { CHINESE_8_BALL_TABLE } from '../src/config/tableConfig.js';
import {
  BilliardPhysicsEngine,
  createBall,
  createChinese8BallRack,
} from '../src/physics/engine.js';
import {
  simulateShotTrajectoryPreview,
  type TrajectoryPoint,
} from '../src/physics/trajectoryPreview.js';

function findClosestPointIndex(
  points: readonly TrajectoryPoint[],
  x: number,
  y: number
): number {
  let bestIdx = 0;
  let bestDist = Infinity;
  for (let i = 0; i < points.length; i++) {
    const d = Math.hypot(points[i].x - x, points[i].y - y);
    if (d < bestDist) {
      bestDist = d;
      bestIdx = i;
    }
  }
  return bestIdx;
}

/**
 * Walks forward from `startIdx` along a trajectory polyline until reaching `targetDist`
 * (or the last point if shorter), returning the segment point at that arc length.
 */
function samplePointAtArcOffset(
  points: readonly TrajectoryPoint[],
  startIdx: number,
  targetDist: number
): TrajectoryPoint {
  let acc = 0;
  for (let i = startIdx + 1; i < points.length; i++) {
    acc += Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y);
    if (acc >= targetDist) {
      return points[i];
    }
  }
  return points[points.length - 1];
}

describe('Real-Physics Spin Trajectory Predictor', () => {
  const table = CHINESE_8_BALL_TABLE;
  const config = DEFAULT_PHYSICS_CONFIG;
  const R = table.ballRadius;

  it('diverges follow (b=+0.55) vs draw (b=-0.60) on a 30-degree half-ball cut shot and predicts target trajectory', () => {
    // Cue ball at (-0.45, 0) aiming along +X into object ball placed for a 30-deg half-ball cut
    const cutRad = Math.PI / 6; // 30 degrees
    const objX = 2 * R * Math.cos(cutRad);
    const objY = 2 * R * Math.sin(cutRad);

    const balls = [
      createBall(0, 'cue', -0.45, 0, R),
      createBall(1, 'solid', objX, objY, R),
    ];

    const followPreview = simulateShotTrajectoryPreview(
      balls,
      {
        aimAngle: 0,
        cueSpeed: 2.2,
        tipOffset: { a: 0, b: 0.55 },
      },
      table,
      config
    );

    const drawPreview = simulateShotTrajectoryPreview(
      balls,
      {
        aimAngle: 0,
        cueSpeed: 2.2,
        tipOffset: { a: 0, b: -0.6 },
      },
      table,
      config
    );

    expect(followPreview.firstHitBallId).toBe(1);
    expect(drawPreview.firstHitBallId).toBe(1);
    expect(followPreview.firstHitGhostPos).not.toBeNull();
    expect(drawPreview.firstHitGhostPos).not.toBeNull();
    expect(followPreview.targetImpactPos).not.toBeNull();
    expect(drawPreview.targetImpactPos).not.toBeNull();

    // Target ball path should be non-empty and depart along the ~30-degree cut direction
    expect(followPreview.targetPath).not.toBeNull();
    expect(drawPreview.targetPath).not.toBeNull();
    const targetPts = followPreview.targetPath!.points;
    expect(targetPts.length).toBeGreaterThan(5);
    const targetDeparture = samplePointAtArcOffset(targetPts, 0, 0.35);
    const targetAngleDeg =
      (Math.atan2(
        targetDeparture.y - targetPts[0].y,
        targetDeparture.x - targetPts[0].x
      ) *
        180) /
      Math.PI;
    expect(targetAngleDeg).toBeGreaterThan(25);
    expect(targetAngleDeg).toBeLessThan(35);

    // Line-of-centers unit vector n = (cos 30, sin 30) defines "forward of the 90-deg tangent line"
    const nx = Math.cos(cutRad);
    const ny = Math.sin(cutRad);

    const followGhost = followPreview.firstHitGhostPos!;
    const drawGhost = drawPreview.firstHitGhostPos!;
    const followHitIdx = findClosestPointIndex(
      followPreview.cuePath.points,
      followGhost.x,
      followGhost.y
    );
    const drawHitIdx = findClosestPointIndex(
      drawPreview.cuePath.points,
      drawGhost.x,
      drawGhost.y
    );

    // Sample cue-ball positions 0.45 m after impact (before any rail interference)
    const followPost = samplePointAtArcOffset(
      followPreview.cuePath.points,
      followHitIdx,
      0.45
    );
    const drawPost = samplePointAtArcOffset(
      drawPreview.cuePath.points,
      drawHitIdx,
      0.45
    );

    const followForwardProj =
      (followPost.x - followGhost.x) * nx + (followPost.y - followGhost.y) * ny;
    const drawForwardProj =
      (drawPost.x - drawGhost.x) * nx + (drawPost.y - drawGhost.y) * ny;

    // Follow curves forward of the 90-degree tangent line; Draw curves strongly backward
    expect(followForwardProj).toBeGreaterThan(0.1);
    expect(drawForwardProj).toBeLessThan(-0.1);

    // Post-impact positions diverge dramatically between follow and draw
    const postSeparation = Math.hypot(
      followPost.x - drawPost.x,
      followPost.y - drawPost.y
    );
    expect(postSeparation).toBeGreaterThan(0.3);

    // Verify the post-impact draw trajectory is genuinely curved (not a straight line)
    const drawEndIdx = findClosestPointIndex(
      drawPreview.cuePath.points,
      drawPost.x,
      drawPost.y
    );
    const drawPostPts = drawPreview.cuePath.points.slice(drawHitIdx, drawEndIdx + 1);
    expect(drawPostPts.length).toBeGreaterThan(5);
    const chordDx = drawPost.x - drawGhost.x;
    const chordDy = drawPost.y - drawGhost.y;
    const chordLen = Math.hypot(chordDx, chordDy);
    let maxCurvatureOffset = 0;
    for (const pt of drawPostPts) {
      const perp =
        Math.abs((pt.x - drawGhost.x) * chordDy - (pt.y - drawGhost.y) * chordDx) /
        Math.max(chordLen, 1e-6);
      if (perp > maxCurvatureOffset) {
        maxCurvatureOffset = perp;
      }
    }
    expect(maxCurvatureOffset).toBeGreaterThan(0.015);
  });

  it('produces distinct cushion rebound angles for Running English (a=+0.60) vs Check English (a=-0.60)', () => {
    // Aim up-and-right at 60 degrees into the flat top-right cushion (far from side/corner pockets)
    const balls = [createBall(0, 'cue', 0.15, -0.1, R)];
    const aimAngle = Math.PI / 3; // 60 degrees

    const runningPreview = simulateShotTrajectoryPreview(
      balls,
      {
        aimAngle,
        cueSpeed: 2.8,
        tipOffset: { a: 0.6, b: 0 },
      },
      table,
      config
    );

    const checkPreview = simulateShotTrajectoryPreview(
      balls,
      {
        aimAngle,
        cueSpeed: 2.8,
        tipOffset: { a: -0.6, b: 0 },
      },
      table,
      config
    );

    expect(runningPreview.cuePath.cushionBounces).toBeGreaterThanOrEqual(1);
    expect(checkPreview.cuePath.cushionBounces).toBeGreaterThanOrEqual(1);

    const getFirstReboundAngleDeg = (pts: readonly TrajectoryPoint[]): number => {
      // First cushion bounce apex on top cushion is the local maximum in y
      let apexIdx = 0;
      for (let i = 1; i < pts.length; i++) {
        if (pts[i].y > pts[apexIdx].y) {
          apexIdx = i;
        }
      }
      const apex = pts[apexIdx];
      const postBounce = samplePointAtArcOffset(pts, apexIdx, 0.35);
      // Rebound travels downward (dy < 0); angle relative to inward normal (0, -1) toward +X
      return (Math.atan2(postBounce.x - apex.x, apex.y - postBounce.y) * 180) / Math.PI;
    };

    const runningReboundDeg = getFirstReboundAngleDeg(runningPreview.cuePath.points);
    const checkReboundDeg = getFirstReboundAngleDeg(checkPreview.cuePath.points);

    // Running English widens the rebound angle along +X; Check English narrows/steepens it
    expect(runningReboundDeg - checkReboundDeg).toBeGreaterThan(10);
  });

  it('predicts targetPath.pocketed === true with expected pocketId on a straight-in pocket shot', () => {
    const halfL = table.length / 2;
    const halfW = table.width / 2;
    // Place cue ball and object ball directly on the 45-deg bisecting diagonal into top-right pocket
    const diag = Math.SQRT1_2;
    const objX = halfL - 0.38 * diag;
    const objY = halfW - 0.38 * diag;
    const cueX = halfL - 0.78 * diag;
    const cueY = halfW - 0.78 * diag;

    const balls = [
      createBall(0, 'cue', cueX, cueY, R),
      createBall(1, 'solid', objX, objY, R),
    ];

    const preview = simulateShotTrajectoryPreview(
      balls,
      {
        aimAngle: Math.PI / 4,
        cueSpeed: 2.5,
        tipOffset: { a: 0, b: 0 },
      },
      table,
      config
    );

    expect(preview.firstHitBallId).toBe(1);
    expect(preview.targetPath).not.toBeNull();
    expect(preview.targetPath!.pocketed).toBe(true);
    expect(preview.targetPath!.pocketId).toBe('top-right');
    expect(preview.targetPath!.points.length).toBeGreaterThan(2);
    expect(preview.targetPath!.totalLength).toBeGreaterThan(0.25);
  });

  it('simulates a full 16-ball rack preview quickly without mutating input balls', () => {
    const rack = createChinese8BallRack(table, { rng: () => 0.42 });
    const snapshotBefore = JSON.stringify(rack);

    const startMs = performance.now();
    const preview = simulateShotTrajectoryPreview(
      rack,
      {
        aimAngle: 0,
        cueSpeed: 6.5,
        tipOffset: { a: 0.1, b: 0.25 },
      },
      table,
      config
    );
    const elapsedMs = performance.now() - startMs;

    // Keep well below 250 ms even on cold-JIT shared CI runners (typically ~5–15 ms locally)
    expect(elapsedMs).toBeLessThan(250);
    expect(JSON.stringify(rack)).toBe(snapshotBefore);
    expect(preview.firstHitBallId).not.toBeNull();
    expect(preview.cuePath.points.length).toBeGreaterThan(5);
    expect(preview.targetPath).not.toBeNull();
    expect(preview.targetPath!.points.length).toBeGreaterThan(2);
    // Default travel & bounce caps keep preview clean without 3-rail spiderwebs
    expect(preview.cuePath.totalLength).toBeLessThanOrEqual(1.65 + 1e-6);
    expect(preview.cuePath.cushionBounces).toBeLessThanOrEqual(1);
    expect(preview.targetPath!.totalLength).toBeLessThanOrEqual(1.75 + 1e-6);
    expect(preview.targetPath!.cushionBounces).toBeLessThanOrEqual(1);
  });

  it('matches live 480 Hz engine first ball-ball impact position within < 1.5 mm on a 0.80R English shot', () => {
    const balls = [
      createBall(0, 'cue', -0.55, 0, R),
      createBall(1, 'solid', 0.35, 0.018, R),
    ];

    const strikeInput = {
      aimAngle: 0,
      cueSpeed: 3.6,
      tipOffset: { a: 0.8, b: -0.1 },
      elevationDeg: 8,
      enforceConstraints: true,
      allowMiscue: false,
    };

    const preview = simulateShotTrajectoryPreview(balls, strikeInput, table, config);
    expect(preview.firstHitBallId).toBe(1);
    expect(preview.firstHitGhostPos).not.toBeNull();

    // Run identical shot in live 480 Hz engine and capture cue ball position at exact first ball-ball impact
    const liveEngine = new BilliardPhysicsEngine(table, config);
    liveEngine.setBalls(balls);
    let liveFirstHitGhost: { x: number; y: number } | null = null;
    liveEngine.setEventListener((event) => {
      if (
        liveFirstHitGhost === null &&
        event.type === 'ball-ball' &&
        (event.ballA === 0 || event.ballB === 0)
      ) {
        const cue = liveEngine.getCueBall()!;
        liveFirstHitGhost = { x: cue.position.x, y: cue.position.y };
      }
    });
    liveEngine.strikeCueBall(strikeInput);
    liveEngine.simulateUntilRest(10);

    expect(liveFirstHitGhost).not.toBeNull();
    const posErrorMeters = Math.hypot(
      preview.firstHitGhostPos!.x - liveFirstHitGhost!.x,
      preview.firstHitGhostPos!.y - liveFirstHitGhost!.y
    );
    expect(posErrorMeters).toBeLessThan(0.0015);
  });
});
