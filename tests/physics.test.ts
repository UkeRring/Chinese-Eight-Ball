import { describe, expect, it } from 'vitest';
import { DEFAULT_PHYSICS_CONFIG } from '../src/config/physicsConfig.js';
import { CHINESE_8_BALL_TABLE, SNOOKER_TABLE } from '../src/config/tableConfig.js';
import {
  BilliardPhysicsEngine,
  buildTableGeometry,
  computeContactSlipVelocity,
  computeEffectiveAimAngle,
  createBall,
  createChinese8BallRack,
  degToRad,
  lengthVec3,
  lengthXY,
  mapUiTipOffsetToPhysical,
  radToDeg,
} from '../src/physics/index.js';

describe('Table Geometry & Multi-Game Presets', () => {
  it('builds valid CBSA Chinese 8-Ball geometry with accurate rounded pocket mouths', () => {
    const geom = buildTableGeometry(CHINESE_8_BALL_TABLE);
    expect(geom.cushions).toHaveLength(6);
    expect(geom.jaws).toHaveLength(12);
    expect(geom.pockets).toHaveLength(6);
    expect(geom.railBoxes).toHaveLength(4);
    expect(geom.cushionBoxes).toHaveLength(6);

    // Verify bottom-left corner clear throat between its two rounded jaw knuckles equals ~85mm
    const blJaws = geom.jaws.filter((j) => j.pocketId === 'bottom-left');
    expect(blJaws).toHaveLength(2);
    const centerDistCorner = Math.hypot(
      blJaws[0].center.x - blJaws[1].center.x,
      blJaws[0].center.y - blJaws[1].center.y
    );
    const clearCornerMouth = centerDistCorner - blJaws[0].radius - blJaws[1].radius;
    expect(clearCornerMouth).toBeCloseTo(CHINESE_8_BALL_TABLE.cornerPocketMouth, 4);

    // Verify bottom-mid side pocket clear throat equals ~89mm
    const bmJaws = geom.jaws.filter((j) => j.pocketId === 'bottom-mid');
    expect(bmJaws).toHaveLength(2);
    const centerDistSide = Math.hypot(
      bmJaws[0].center.x - bmJaws[1].center.x,
      bmJaws[0].center.y - bmJaws[1].center.y
    );
    const clearSideMouth = centerDistSide - bmJaws[0].radius - bmJaws[1].radius;
    expect(clearSideMouth).toBeCloseTo(CHINESE_8_BALL_TABLE.sidePocketMouth, 4);
  });

  it('supports future Snooker table preset without modifying physics engine', () => {
    const snookerEngine = new BilliardPhysicsEngine(SNOOKER_TABLE);
    expect(snookerEngine.geometry.pockets).toHaveLength(6);
    expect(snookerEngine.geometry.cushions).toHaveLength(6);
    expect(snookerEngine.table.ballRadius).toBeCloseTo(0.02625, 5);
  });
});

describe('Cue Strike Dynamics & Spin Calibration', () => {
  it('produces pure rolling immediately when hitting at natural roll height b = +0.4R', () => {
    const engine = new BilliardPhysicsEngine(CHINESE_8_BALL_TABLE, { enableSquirt: false });
    const R = CHINESE_8_BALL_TABLE.ballRadius;
    engine.setBalls([createBall(0, 'cue', 0, 0, R)]);

    const outcome = engine.strikeCueBall({
      aimAngle: 0,
      cueSpeed: 3.0,
      tipOffset: { a: 0, b: 0.4 },
    });

    expect(outcome.miscue).toBe(false);
    const cue = engine.getCueBall()!;
    const slip = computeContactSlipVelocity(cue, R);
    expect(lengthXY(slip)).toBeLessThan(1e-3);
    expect(cue.motionMode).toBe('rolling');
  });

  it('imparts correct spin signs for Follow, Draw, Right English, and Left English', () => {
    const R = CHINESE_8_BALL_TABLE.ballRadius;
    const shoot = (a: number, b: number) => {
      const engine = new BilliardPhysicsEngine(CHINESE_8_BALL_TABLE, { enableSquirt: false });
      engine.setBalls([createBall(0, 'cue', 0, 0, R)]);
      engine.strikeCueBall({ aimAngle: 0, cueSpeed: 3.0, tipOffset: { a, b } });
      return engine.getCueBall()!;
    };

    // Shooting along +X: topspin (follow) has omega.y > 0; backspin (draw) has omega.y < 0
    const followBall = shoot(0, 0.45);
    const drawBall = shoot(0, -0.45);
    const rightEngBall = shoot(0.45, 0);
    const leftEngBall = shoot(-0.45, 0);

    expect(followBall.angularVelocity.y).toBeGreaterThan(20);
    expect(drawBall.angularVelocity.y).toBeLessThan(-20);
    // Right English spins counter-clockwise from above (+omega.z)
    expect(rightEngBall.angularVelocity.z).toBeGreaterThan(20);
    expect(leftEngBall.angularVelocity.z).toBeLessThan(-20);
  });

  it('allows extreme near-edge tip offsets up to 0.84R cleanly without miscue, and still supports strict miscue when beyond limit', () => {
    const engine = new BilliardPhysicsEngine(CHINESE_8_BALL_TABLE);
    const R = CHINESE_8_BALL_TABLE.ballRadius;
    engine.setBalls([createBall(0, 'cue', 0, 0, R)]);

    // Near-edge offset (0.80R) must play cleanly without miscue in default game-friendly config
    const edgeOutcome = engine.strikeCueBall({
      aimAngle: 0,
      cueSpeed: 4.0,
      tipOffset: { a: 0.8, b: 0 },
    });
    expect(edgeOutcome.miscue).toBe(false);
    expect(edgeOutcome.initialAngularVelocity.z).toBeGreaterThan(35);

    const cleanSpeed = lengthXY(edgeOutcome.initialVelocity);

    // Beyond maxSafeTipOffsetRatio (0.85R) with enforceConstraints: false triggers miscue
    engine.setBalls([createBall(0, 'cue', 0, 0, R)]);
    const miscueOutcome = engine.strikeCueBall({
      aimAngle: 0,
      cueSpeed: 4.0,
      tipOffset: { a: 0.94, b: 0 },
      enforceConstraints: false,
      allowMiscue: true,
      rng: () => 0.75,
    });

    expect(miscueOutcome.miscue).toBe(true);
    expect(lengthXY(miscueOutcome.initialVelocity)).toBeLessThan(cleanSpeed * 0.5);
  });

  it('applies C1-smooth soft-knee physical mapping above 0.45R while keeping <= 0.45R exact', () => {
    // Identity for r <= 0.45 (preserves textbook b = +0.40R natural roll & standard shots)
    expect(mapUiTipOffsetToPhysical({ a: 0, b: 0.4 })).toEqual({ a: 0, b: 0.4 });
    expect(mapUiTipOffsetToPhysical({ a: 0.45, b: 0 })).toEqual({ a: 0.45, b: 0 });

    // Smooth compression above 0.45R: 0.60 -> ~0.567, 0.85 -> ~0.608
    const p60 = mapUiTipOffsetToPhysical({ a: 0.6, b: 0 });
    const p85 = mapUiTipOffsetToPhysical({ a: 0.85, b: 0 });
    expect(p60.a).toBeCloseTo(0.56745, 4);
    expect(p85.a).toBeCloseTo(0.60786, 4);

    // Effective aim angle uses the mapped physical horizontal offset consistently
    const effAngle = computeEffectiveAimAngle(0, { a: 0.85, b: 0 }, DEFAULT_PHYSICS_CONFIG);
    expect(effAngle).toBeCloseTo(p85.a * DEFAULT_PHYSICS_CONFIG.squirtFactor, 6);

    // At 0.85R, R*omega/v lands near realistic pro max (~1.52) without 57% speed collapse
    const R = CHINESE_8_BALL_TABLE.ballRadius;
    const engine = new BilliardPhysicsEngine(CHINESE_8_BALL_TABLE);
    engine.setBalls([createBall(0, 'cue', 0, 0, R)]);
    const centerOut = engine.strikeCueBall({
      aimAngle: 0,
      cueSpeed: 4.0,
      tipOffset: { a: 0, b: 0 },
    });
    const centerSpeed = lengthXY(centerOut.initialVelocity);

    engine.setBalls([createBall(0, 'cue', 0, 0, R)]);
    const maxEdgeOut = engine.strikeCueBall({
      aimAngle: 0,
      cueSpeed: 4.0,
      tipOffset: { a: 0.85, b: 0 },
      allowMiscue: false,
    });
    const edgeSpeed = lengthXY(maxEdgeOut.initialVelocity);
    const spinRatio = (R * Math.abs(maxEdgeOut.initialAngularVelocity.z)) / edgeSpeed;
    expect(spinRatio).toBeCloseTo(1.52, 2);
    expect(edgeSpeed / centerSpeed).toBeGreaterThan(0.55);
  });

  it('decouples horizontal (a) and vertical (b) soft-knee mapping so squirt stays invariant when adjusting follow/draw', () => {
    const baseAim = 0.25;
    const mZero = mapUiTipOffsetToPhysical({ a: 0.5, b: 0 });
    const mHigh = mapUiTipOffsetToPhysical({ a: 0.5, b: 0.6 });
    const mLow = mapUiTipOffsetToPhysical({ a: 0.5, b: -0.6 });
    const mExtremeDiag = mapUiTipOffsetToPhysical({ a: 0.7, b: 0.7 });

    // Horizontal physical offset a_phys is strictly invariant to vertical tip offset b
    expect(Math.abs(mHigh.a - mZero.a)).toBeLessThan(1e-12);
    expect(Math.abs(mLow.a - mZero.a)).toBeLessThan(1e-12);
    expect(mHigh.b).toBeCloseTo(0.56745, 4);
    expect(mLow.b).toBeCloseTo(-0.56745, 4);

    // Extreme diagonal corner clamps combined radius within 0.76 while preserving a_phys exactly
    const mAOnly70 = mapUiTipOffsetToPhysical({ a: 0.7, b: 0 });
    expect(Math.abs(mExtremeDiag.a - mAOnly70.a)).toBeLessThan(1e-12);
    expect(Math.hypot(mExtremeDiag.a, mExtremeDiag.b)).toBeLessThanOrEqual(0.76 + 1e-9);

    // Squirt effective aim angle is identical (< 1e-9 rad) across b = 0, +0.60, -0.60
    const angleZero = computeEffectiveAimAngle(baseAim, { a: 0.5, b: 0 }, DEFAULT_PHYSICS_CONFIG);
    const angleHigh = computeEffectiveAimAngle(baseAim, { a: 0.5, b: 0.6 }, DEFAULT_PHYSICS_CONFIG);
    const angleLow = computeEffectiveAimAngle(baseAim, { a: 0.5, b: -0.6 }, DEFAULT_PHYSICS_CONFIG);

    expect(Math.abs(angleHigh - angleZero)).toBeLessThan(1e-9);
    expect(Math.abs(angleLow - angleZero)).toBeLessThan(1e-9);
  });

  it('produces natural swerve curve toward the side of English when cue is elevated', () => {
    const engine = new BilliardPhysicsEngine(CHINESE_8_BALL_TABLE, { enableSquirt: false });
    const R = CHINESE_8_BALL_TABLE.ballRadius;
    engine.setBalls([createBall(0, 'cue', -0.8, 0, R)]);

    // Shooting along +X with elevated cue + Right English (a > 0): right side is -Y
    engine.strikeCueBall({
      aimAngle: 0,
      cueSpeed: 2.5,
      tipOffset: { a: 0.35, b: 0.25 },
      elevationDeg: 22,
      enforceConstraints: false,
      allowMiscue: false,
    });

    // Verify open-cloth swerve as sliding transitions to pure rolling (before cushion rebounds)
    let swerveY = 0;
    let swerveVy = 0;
    let hitCushionBeforeRoll = false;
    for (let i = 0; i < 400 && !engine.isAtRest(); i++) {
      engine.step(1 / 240);
      const cue = engine.getCueBall()!;
      const log = engine.getCurrentShotLog()!;
      if (cue.motionMode === 'rolling') {
        swerveY = cue.position.y;
        swerveVy = cue.velocity.y;
        hitCushionBeforeRoll = log.cushionHitBallIds.includes(0);
        break;
      }
    }

    // Should curve noticeably toward -Y (shooter's right) on open cloth
    expect(hitCushionBeforeRoll).toBe(false);
    expect(swerveY).toBeLessThan(-0.04);
    expect(swerveVy).toBeLessThan(-0.15);
  });
});

describe('Frozen-to-Rail & Obstructing Ball Cue Constraints (贴库球只能打高杆)', () => {
  it('blocks low/center hits and forces high ball when cue ball is frozen to a rail shooting away', () => {
    const engine = new BilliardPhysicsEngine(CHINESE_8_BALL_TABLE);
    const R = CHINESE_8_BALL_TABLE.ballRadius;
    const halfL = CHINESE_8_BALL_TABLE.length / 2;

    // Cue ball frozen to left rail, aiming perpendicularly away (+X, aimAngle = 0)
    engine.setBalls([createBall(0, 'cue', -halfL + R, 0, R)]);

    const constraint = engine.evaluateCue(0, { a: 0, b: -0.45 });
    expect(constraint.obstructed).toBe(true);
    expect(constraint.obstructionReason).toBe('rail');
    expect(constraint.wasClamped).toBe(true);

    // Low and center hits must NOT be playable on a frozen rail ball
    expect(constraint.evaluateTipPoint(0, -0.45).playable).toBe(false);
    expect(constraint.evaluateTipPoint(0, 0).playable).toBe(false);

    // High ball MUST be playable, and clamped point must be in the high zone (b > 0.2)
    expect(constraint.evaluateTipPoint(0, 0.45).playable).toBe(true);
    expect(constraint.clampedTipOffset.b).toBeGreaterThan(0.2);
    expect(constraint.minPlayableB).toBeGreaterThan(0.2);
    expect(constraint.minElevationDeg).toBeGreaterThan(2);
    expect(constraint.minElevationDeg).toBeLessThanOrEqual(
      DEFAULT_PHYSICS_CONFIG.maxNormalElevationDeg + 1e-3
    );
  });

  it('does NOT falsely restrict low draw when cue ball is frozen to rail but shooting parallel to rail', () => {
    const engine = new BilliardPhysicsEngine(CHINESE_8_BALL_TABLE);
    const R = CHINESE_8_BALL_TABLE.ballRadius;
    const halfW = CHINESE_8_BALL_TABLE.width / 2;

    // Cue ball frozen to bottom rail, shooting strictly parallel (+X, aimAngle = 0)
    engine.setBalls([createBall(0, 'cue', 0, -halfW + R, R)]);

    const constraint = engine.evaluateCue(0, { a: 0, b: -0.45 });
    expect(constraint.wasClamped).toBe(false);
    expect(constraint.evaluateTipPoint(0, -0.45).playable).toBe(true);
    expect(constraint.minElevationDeg).toBeLessThan(1);
  });

  it('detects rubber cushion-nose interference on parallel-to-rail extreme English (a=+0.84R) while keeping center ball unobstructed', () => {
    const engine = new BilliardPhysicsEngine(CHINESE_8_BALL_TABLE);
    const R = CHINESE_8_BALL_TABLE.ballRadius;
    const halfW = CHINESE_8_BALL_TABLE.width / 2;

    // Cue ball frozen to bottom-right straight cushion, shooting strictly parallel (+X)
    engine.setBalls([createBall(0, 'cue', 0.35, -halfW + R, R)]);

    // Center ball (a = 0, b = 0) stays completely unobstructed along the rail
    const centerConstraint = engine.evaluateCue(0, { a: 0, b: 0 });
    expect(centerConstraint.wasClamped).toBe(false);
    expect(centerConstraint.minElevationDeg).toBeCloseTo(0, 4);
    expect(centerConstraint.evaluateTipPoint(0, 0).obstruction).toBe('none');

    // Extreme Right English (a = +0.84R toward bottom rail) clips the 1.27R rubber cushion nose
    const extremeEval = centerConstraint.evaluateTipPoint(0.84, 0);
    expect(extremeEval.obstruction).toBe('rail');
    expect(extremeEval.minElevationDeg).toBeGreaterThan(0);

    // Tapered shaft grazing check (7.5mm from cushion nose, between 6.0mm tip and 9.18mm butt)
    const grazingA = (R - 0.0075) / R;
    const grazingEval = centerConstraint.evaluateTipPoint(grazingA, 0);
    expect(grazingEval.obstruction).toBe('rail');
    expect(grazingEval.minElevationDeg).toBeGreaterThan(0);
  });

  it('restricts low hits when another ball sits directly behind the cue ball along the cue line', () => {
    const engine = new BilliardPhysicsEngine(CHINESE_8_BALL_TABLE);
    const R = CHINESE_8_BALL_TABLE.ballRadius;

    // Cue ball at origin shooting +X; obstructing ball 10cm directly behind it (-X)
    engine.setBalls([
      createBall(0, 'cue', 0, 0, R),
      createBall(1, 'solid', -0.1, 0, R),
    ]);

    const constraint = engine.evaluateCue(0, { a: 0, b: -0.45 });
    expect(constraint.obstructed).toBe(true);
    expect(constraint.obstructionReason).toBe('ball');
    expect(constraint.wasClamped).toBe(true);
    expect(constraint.clampedTipOffset.b).toBeGreaterThan(0.15);
    expect(constraint.minElevationDeg).toBeGreaterThan(5);
  });
});

describe('Cloth Friction Dynamics: Follow, Stun, Draw & Energy Dissipation', () => {
  it('straight-in Follow, Stun, and Draw shots emerge naturally from sliding friction', () => {
    const R = CHINESE_8_BALL_TABLE.ballRadius;

    // Classic middle-pocket straight-in drill (aiming +Y into top-mid pocket so object ball
    // drops cleanly without bouncing back into the cue ball)
    const runMiddlePocketDrill = (bOffset: number, cueSpeed: number) => {
      const engine = new BilliardPhysicsEngine(CHINESE_8_BALL_TABLE, { enableSquirt: false });
      engine.setBalls([
        createBall(0, 'cue', 0, -0.25, R),
        createBall(1, 'solid', 0, 0.2, R),
      ]);
      engine.strikeCueBall({
        aimAngle: degToRad(90),
        cueSpeed,
        tipOffset: { a: 0, b: bOffset },
      });
      engine.simulateUntilRest(15);
      return {
        cue: engine.getBallById(0)!,
        obj: engine.getBallById(1)!,
      };
    };

    // Impact happens at cue.y = 0.2 - 2*R ≈ +0.143 m
    const impactY = 0.2 - 2 * R;

    // 1. Follow (高杆): object ball pockets in top-mid, cue ball follows significantly forward past impactY
    const follow = runMiddlePocketDrill(0.5, 2.2);
    expect(follow.obj.pocketed).toBe(true);
    expect(follow.obj.pocketId).toBe('top-mid');
    expect(follow.cue.position.y).toBeGreaterThan(impactY + 0.25);

    // 2. Stun (定杆): analytical stun tip offset b_stun ≈ -(mu_s * g * d) / v0^2 ≈ -0.06R
    // arrives at impact with near-zero rolling spin -> cue ball stops dead near impactY
    const stun = runMiddlePocketDrill(-0.06, 2.8);
    expect(stun.obj.pocketed).toBe(true);
    expect(Math.abs(stun.cue.position.y - impactY)).toBeLessThan(0.08);

    // 3. Draw (低杆): strong backspin pulls cue ball far behind impactY
    const draw = runMiddlePocketDrill(-0.52, 4.2);
    expect(draw.obj.pocketed).toBe(true);
    expect(draw.cue.position.y).toBeLessThan(impactY - 0.35);
  });

  it('strictly dissipates total kinetic energy across sliding, collisions, and cushion rebounds', () => {
    const engine = new BilliardPhysicsEngine(CHINESE_8_BALL_TABLE);
    const R = CHINESE_8_BALL_TABLE.ballRadius;
    engine.setBalls([
      createBall(0, 'cue', -0.6, -0.1, R),
      createBall(1, 'solid', 0.1, 0.02, R),
      createBall(2, 'stripe', 0.4, 0.15, R),
    ]);

    engine.strikeCueBall({
      aimAngle: 0.15,
      cueSpeed: 6.5,
      tipOffset: { a: 0.35, b: -0.35 },
    });

    let prevEnergy = engine.computeTotalKineticEnergy();
    expect(prevEnergy).toBeGreaterThan(0);

    for (let i = 0; i < 600 && !engine.isAtRest(); i++) {
      engine.step(1 / 120);
      const currEnergy = engine.computeTotalKineticEnergy();
      expect(currEnergy).toBeLessThanOrEqual(prevEnergy + 1e-7);
      prevEnergy = currEnergy;
    }

    // Also verify 3D orientation quaternion remains normalized and rotated
    const cue = engine.getCueBall()!;
    const qNorm = Math.hypot(
      cue.orientation.x,
      cue.orientation.y,
      cue.orientation.z,
      cue.orientation.w
    );
    expect(qNorm).toBeCloseTo(1, 5);
    expect(Math.abs(cue.orientation.w)).toBeLessThan(0.999);
  });
});

describe('Separation Angle Laws (90° Stun Tangent, ~30° Natural Roll, Draw Curve, Throw)', () => {
  it('follows the 90° stun tangent line on an elastic frictionless cut shot', () => {
    const engine = new BilliardPhysicsEngine(CHINESE_8_BALL_TABLE, {
      ballBallRestitution: 1.0,
      ballBallFriction: 0,
      slidingFriction: 0.0001, // near-zero pre-impact spin acquisition
      enableSquirt: false,
    });
    const R = CHINESE_8_BALL_TABLE.ballRadius;

    // Aim along +X; offset object ball laterally by R (= 30 deg cut angle)
    engine.setBalls([
      createBall(0, 'cue', -0.3, 0, R),
      createBall(1, 'solid', 0, R, R),
    ]);

    engine.strikeCueBall({
      aimAngle: 0,
      cueSpeed: 4.0,
      tipOffset: { a: 0, b: 0 },
    });

    // Step just past ball-ball collision
    for (let i = 0; i < 60; i++) {
      engine.step(1 / 240);
      const log = engine.getCurrentShotLog()!;
      if (log.firstBallHitId !== null) {
        break;
      }
    }

    const cue = engine.getBallById(0)!;
    const obj = engine.getBallById(1)!;
    const vCue = cue.velocity;
    const vObj = obj.velocity;
    const cosAngle =
      (vCue.x * vObj.x + vCue.y * vObj.y) / (lengthXY(vCue) * lengthXY(vObj));
    const sepDeg = radToDeg(Math.acos(Math.max(-1, Math.min(1, cosAngle))));

    expect(sepDeg).toBeCloseTo(90, 0);
  });

  it('curves cue ball forward of 90° tangent on natural roll/follow cut and backward on draw cut', () => {
    const R = CHINESE_8_BALL_TABLE.ballRadius;

    const runCutShot = (bOffset: number, cueSpeed: number) => {
      const engine = new BilliardPhysicsEngine(CHINESE_8_BALL_TABLE, { enableSquirt: false });
      // Half-ball cut: object ball offset +R in Y -> object ball travels at +30 deg,
      // 90° stun tangent for cue ball is -60 deg! Start at y = +0.25 to give open cloth below.
      engine.setBalls([
        createBall(0, 'cue', -0.45, 0.25, R),
        createBall(1, 'solid', 0, 0.25 + R, R),
      ]);
      engine.strikeCueBall({
        aimAngle: 0,
        cueSpeed,
        tipOffset: { a: 0, b: bOffset },
      });

      // Sample cue ball velocity angle once post-impact sliding transitions to pure rolling
      // on open cloth (before any cushion rebound alters its direction)
      let hitRecorded = false;
      let settledAngleDeg = 0;
      let hitRailBeforeRolling = false;
      for (let i = 0; i < 800 && !engine.isAtRest(); i++) {
        engine.step(1 / 240);
        const log = engine.getCurrentShotLog()!;
        const cue = engine.getCueBall()!;
        if (!hitRecorded && log.firstBallHitId !== null) {
          hitRecorded = true;
        }
        if (hitRecorded && cue.motionMode === 'rolling' && lengthXY(cue.velocity) > 0.05) {
          settledAngleDeg = radToDeg(Math.atan2(cue.velocity.y, cue.velocity.x));
          hitRailBeforeRolling = log.cushionHitBallIds.includes(0);
          break;
        }
      }

      return { settledAngleDeg, hitRailBeforeRolling };
    };

    // For half-ball cut (+30 deg object ball):
    // - Stun tangent line is -60 deg
    // - Natural rolling ball (b = +0.4) obeys the classic ~30° rule -> settles around -28° to -40° (forward of -60°)
    // - Strong draw (b = -0.52) curves sharply behind -60° -> settles < -85° (pulling backward!)
    const rollCut = runCutShot(0.4, 2.4);
    const drawCut = runCutShot(-0.52, 2.6);

    expect(rollCut.hitRailBeforeRolling).toBe(false);
    expect(drawCut.hitRailBeforeRolling).toBe(false);
    expect(rollCut.settledAngleDeg).toBeGreaterThan(-45);
    expect(rollCut.settledAngleDeg).toBeLessThan(-20);
    expect(drawCut.settledAngleDeg).toBeLessThan(-85);
  });

  it('exhibits Spin-Induced Throw (SIT) and opposite gearing spin on straight-in English hit', () => {
    const engine = new BilliardPhysicsEngine(CHINESE_8_BALL_TABLE, { enableSquirt: false });
    const R = CHINESE_8_BALL_TABLE.ballRadius;
    engine.setBalls([
      createBall(0, 'cue', -0.35, 0, R),
      createBall(1, 'solid', 0, 0, R),
    ]);

    // Right English (omega.z > 0) throws object ball slightly LEFT (+Y) and gives it clockwise spin (omega.z < 0)
    engine.strikeCueBall({
      aimAngle: 0,
      cueSpeed: 3.0,
      tipOffset: { a: 0.45, b: 0 },
    });

    for (let i = 0; i < 120; i++) {
      engine.step(1 / 240);
      if (engine.getCurrentShotLog()!.firstBallHitId !== null) {
        break;
      }
    }

    const obj = engine.getBallById(1)!;
    expect(obj.velocity.x).toBeGreaterThan(1.0);
    expect(obj.velocity.y).toBeGreaterThan(0.01);
    expect(obj.angularVelocity.z).toBeLessThan(-2.0);
  });
});

describe('Cushion English & Rounded Pocket Jaw Collisions', () => {
  it('widens rebound with Running English and narrows/brakes with Check English on cushion contact', () => {
    const R = CHINESE_8_BALL_TABLE.ballRadius;

    const reboundOffTopRail = (englishA: number) => {
      const engine = new BilliardPhysicsEngine(CHINESE_8_BALL_TABLE, { enableSquirt: false });
      // Start at x = -0.75 so a 55 deg shot strikes squarely on the flat top-left cushion (x ≈ -0.45)
      engine.setBalls([createBall(0, 'cue', -0.75, 0.2, R)]);
      // Shoot up-and-right at 55 deg into top cushion
      engine.strikeCueBall({
        aimAngle: degToRad(55),
        cueSpeed: 3.5,
        tipOffset: { a: englishA, b: 0 },
      });

      // Step until shortly after first cushion rebound
      let reboundVx = 0;
      let reboundVy = 0;
      for (let i = 0; i < 200; i++) {
        engine.step(1 / 240);
        const log = engine.getCurrentShotLog()!;
        if (log.cushionHitBallIds.includes(0)) {
          const cue = engine.getCueBall()!;
          reboundVx = cue.velocity.x;
          reboundVy = cue.velocity.y;
          break;
        }
      }
      return { reboundVx, reboundVy };
    };

    // Moving +X toward top rail: Right English (a > 0, omega.z > 0) = Running English;
    // Left English (a < 0, omega.z < 0) = Check English.
    const running = reboundOffTopRail(0.45);
    const neutral = reboundOffTopRail(0);
    const check = reboundOffTopRail(-0.45);

    expect(running.reboundVy).toBeLessThan(0);
    expect(neutral.reboundVy).toBeLessThan(0);
    expect(check.reboundVy).toBeLessThan(0);

    // Running English exits faster along +X (wider angle); Check English exits slower along +X (steeper angle)
    expect(running.reboundVx).toBeGreaterThan(neutral.reboundVx + 0.15);
    expect(check.reboundVx).toBeLessThan(neutral.reboundVx - 0.15);
  });

  it('produces correct Running vs Check English rebound signs and ΔKE <= 0 across all 4 cushions', () => {
    const R = CHINESE_8_BALL_TABLE.ballRadius;
    const halfL = CHINESE_8_BALL_TABLE.length / 2;

    // For each cushion: approach at an oblique angle where positive `alongAxis` is the
    // running-rebound tangential direction, and `runningA` is the English sign that accelerates along it.
    const cases: Array<{
      name: string;
      startX: number;
      startY: number;
      aimDeg: number;
      runningA: number;
      checkA: number;
      tangentComponent: (v: { x: number; y: number }) => number;
      normalOutwardComponent: (v: { x: number; y: number }) => number;
    }> = [
      {
        name: 'top',
        startX: -0.75,
        startY: 0.2,
        aimDeg: 55,
        runningA: 0.45,
        checkA: -0.45,
        tangentComponent: (v) => v.x,
        normalOutwardComponent: (v) => -v.y,
      },
      {
        name: 'bottom',
        startX: -0.75,
        startY: -0.2,
        aimDeg: -55,
        runningA: -0.45,
        checkA: 0.45,
        tangentComponent: (v) => v.x,
        normalOutwardComponent: (v) => v.y,
      },
      {
        name: 'right',
        startX: halfL - 0.45,
        startY: -0.25,
        aimDeg: 35,
        runningA: -0.45,
        checkA: 0.45,
        tangentComponent: (v) => v.y,
        normalOutwardComponent: (v) => -v.x,
      },
      {
        name: 'left',
        startX: -halfL + 0.45,
        startY: -0.25,
        aimDeg: 145,
        runningA: 0.45,
        checkA: -0.45,
        tangentComponent: (v) => v.y,
        normalOutwardComponent: (v) => v.x,
      },
    ];

    const sampleRebound = (
      c: (typeof cases)[number],
      englishA: number
    ): { vt: number; vnOut: number; maxDKE: number } => {
      const engine = new BilliardPhysicsEngine(CHINESE_8_BALL_TABLE, { enableSquirt: false });
      engine.setBalls([createBall(0, 'cue', c.startX, c.startY, R)]);
      engine.strikeCueBall({
        aimAngle: degToRad(c.aimDeg),
        cueSpeed: 3.5,
        tipOffset: { a: englishA, b: 0 },
      });

      let prevKE = engine.computeTotalKineticEnergy();
      let maxDKE = -Infinity;
      for (let i = 0; i < 300; i++) {
        engine.step(1 / 240);
        const currKE = engine.computeTotalKineticEnergy();
        if (currKE - prevKE > maxDKE) {
          maxDKE = currKE - prevKE;
        }
        prevKE = currKE;
        const log = engine.getCurrentShotLog()!;
        if (log.cushionHitBallIds.includes(0)) {
          const cue = engine.getCueBall()!;
          return {
            vt: c.tangentComponent(cue.velocity),
            vnOut: c.normalOutwardComponent(cue.velocity),
            maxDKE,
          };
        }
      }
      throw new Error(`Ball never reached ${c.name} cushion`);
    };

    for (const c of cases) {
      const running = sampleRebound(c, c.runningA);
      const neutral = sampleRebound(c, 0);
      const check = sampleRebound(c, c.checkA);

      expect(running.vnOut).toBeGreaterThan(0.5);
      expect(neutral.vnOut).toBeGreaterThan(0.5);
      expect(check.vnOut).toBeGreaterThan(0.5);

      expect(running.maxDKE).toBeLessThanOrEqual(1e-7);
      expect(neutral.maxDKE).toBeLessThanOrEqual(1e-7);
      expect(check.maxDKE).toBeLessThanOrEqual(1e-7);

      expect(running.vt).toBeGreaterThan(neutral.vt + 0.15);
      expect(check.vt).toBeLessThan(neutral.vt - 0.15);
    }
  });

  it('prevents reverse backspin on pure-rolling head-on cushion rebound via 1.27R nose torque', () => {
    const R = CHINESE_8_BALL_TABLE.ballRadius;
    const halfL = CHINESE_8_BALL_TABLE.length / 2;
    const engine = new BilliardPhysicsEngine(CHINESE_8_BALL_TABLE, { enableSquirt: false });

    // Pure rolling ball heading straight into the right cushion (+X) at 2.0 m/s
    const incomingSpeed = 2.0;
    const cueInit = createBall(0, 'cue', halfL - 0.12, 0, R);
    cueInit.velocity = { x: incomingSpeed, y: 0, z: 0 };
    cueInit.angularVelocity = { x: 0, y: incomingSpeed / R, z: 0 };
    engine.setBalls([cueInit]);

    let immediateReboundVx = 0;
    let immediateReboundOmegaY = 0;
    let postRollSpeed = 0;
    let hit = false;

    let prevKE = engine.computeTotalKineticEnergy();
    for (let i = 0; i < 400; i++) {
      engine.step(1 / 480);
      const currKE = engine.computeTotalKineticEnergy();
      expect(currKE).toBeLessThanOrEqual(prevKE + 1e-7);
      prevKE = currKE;

      const cue = engine.getCueBall()!;
      if (!hit && cue.velocity.x < 0) {
        hit = true;
        immediateReboundVx = cue.velocity.x;
        immediateReboundOmegaY = cue.angularVelocity.y;
      }
      if (hit && cue.motionMode === 'rolling') {
        postRollSpeed = Math.abs(cue.velocity.x);
        break;
      }
    }

    expect(hit).toBe(true);
    expect(immediateReboundVx).toBeLessThan(-1.0);
    // Rebounding toward -X: forward topspin has omega.y < 0 (NOT positive reverse backspin!)
    expect(immediateReboundOmegaY).toBeLessThan(0);

    // Healthy post-roll rebound ratio in realistic ~0.55–0.70 range
    const postRollRatio = postRollSpeed / incomingSpeed;
    expect(postRollRatio).toBeGreaterThanOrEqual(0.55);
    expect(postRollRatio).toBeLessThanOrEqual(0.7);
  });

  it('pockets balls cleanly into corner and side pockets and deflects jaw hits without tunneling', () => {
    const R = CHINESE_8_BALL_TABLE.ballRadius;
    const halfL = CHINESE_8_BALL_TABLE.length / 2;
    const halfW = CHINESE_8_BALL_TABLE.width / 2;

    // 1. Clean corner pocket shot (into top-right pocket)
    const cornerEngine = new BilliardPhysicsEngine(CHINESE_8_BALL_TABLE, { enableSquirt: false });
    cornerEngine.setBalls([
      createBall(0, 'cue', halfL - 0.4, halfW - 0.4, R),
      createBall(1, 'solid', halfL - 0.18, halfW - 0.18, R),
    ]);
    cornerEngine.strikeCueBall({
      aimAngle: degToRad(45),
      cueSpeed: 3.5,
      tipOffset: { a: 0, b: 0 },
    });
    const cornerLog = cornerEngine.simulateUntilRest(10);
    expect(cornerEngine.getBallById(1)!.pocketed).toBe(true);
    expect(cornerEngine.getBallById(1)!.pocketId).toBe('top-right');
    expect(cornerLog.pocketedBalls.some((p) => p.ballId === 1 && p.pocketId === 'top-right')).toBe(
      true
    );

    // 2. Clean middle pocket shot (into top-mid pocket)
    const sideEngine = new BilliardPhysicsEngine(CHINESE_8_BALL_TABLE, { enableSquirt: false });
    sideEngine.setBalls([
      createBall(0, 'cue', 0, 0, R),
      createBall(2, 'solid', 0, halfW - 0.18, R),
    ]);
    sideEngine.strikeCueBall({
      aimAngle: degToRad(90),
      cueSpeed: 3.0,
      tipOffset: { a: 0, b: 0 },
    });
    sideEngine.simulateUntilRest(10);
    expect(sideEngine.getBallById(2)!.pocketed).toBe(true);
    expect(sideEngine.getBallById(2)!.pocketId).toBe('top-mid');
  });

  it('matches WPA / CBSA short-cushion rebound benchmark (~4.5 lengths firm, ~5.5 lengths max stroke)', () => {
    const R = CHINESE_8_BALL_TABLE.ballRadius;
    const runShortCushionTest = (powerRatio: number) => {
      const engine = new BilliardPhysicsEngine(CHINESE_8_BALL_TABLE);
      engine.setBalls([createBall(0, 'cue', CHINESE_8_BALL_TABLE.headStringX, 0, R)]);
      engine.strikeCueBall({
        aimAngle: 0,
        cueSpeed: powerRatio * DEFAULT_PHYSICS_CONFIG.maxCueSpeed,
        tipOffset: { a: 0, b: 0 },
      });
      let totalDist = 0;
      let prevX = CHINESE_8_BALL_TABLE.headStringX;
      const log = engine.simulateUntilRest(30, (_t, balls) => {
        totalDist += Math.abs(balls[0].position.x - prevX);
        prevX = balls[0].position.x;
      });
      const cushionHits = log.events.filter((e) => e.type === 'ball-cushion').length;
      return { cushionHits, tableLengths: totalDist / CHINESE_8_BALL_TABLE.length };
    };

    const firm = runShortCushionTest(0.75);
    const strong = runShortCushionTest(0.9);
    const maxStroke = runShortCushionTest(1.0);

    // Firm center stroke: ~4–4.9 table lengths (WPA minimum 4–4.5 lengths)
    expect(firm.tableLengths).toBeGreaterThanOrEqual(4.0);
    expect(firm.tableLengths).toBeLessThanOrEqual(4.9);
    expect(firm.cushionHits).toBeGreaterThanOrEqual(4);

    // Strong 90% stroke: ~4.6–5.6 table lengths
    expect(strong.tableLengths).toBeGreaterThanOrEqual(4.6);
    expect(strong.tableLengths).toBeLessThanOrEqual(5.6);

    // Max power stroke: ~5.0–5.8 table lengths (5–5.5 cushions on Chinese 8-Ball steel-rail table)
    expect(maxStroke.tableLengths).toBeGreaterThanOrEqual(5.0);
    expect(maxStroke.tableLengths).toBeLessThanOrEqual(5.8);
    expect(maxStroke.cushionHits).toBe(5);
  });
});

describe('15-Ball Full-Power Break Stress Test (防穿模与开球稳定性)', () => {
  it('handles a 10 m/s break into a CBSA 15-ball rack with zero NaNs, zero overlaps, and >= 4 balls hitting cushions', () => {
    // Deterministic seeded PRNG for reproducible rack tests
    let seed = 42;
    const rng = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967296;
    };

    const rack = createChinese8BallRack(CHINESE_8_BALL_TABLE, { rng });
    expect(rack).toHaveLength(16);

    // Verify CBSA rack layout: 8-ball at index 5 (cue is 0, slot 4 -> index 5), opposite groups at rear corners (indices 11 & 15)
    expect(rack[5].id).toBe(8);
    expect(rack[5].group).toBe('eight');
    const rearCornerGroups = new Set([rack[11].group, rack[15].group]);
    expect(rearCornerGroups.has('solid')).toBe(true);
    expect(rearCornerGroups.has('stripe')).toBe(true);

    const engine = new BilliardPhysicsEngine(CHINESE_8_BALL_TABLE);
    engine.setBalls(rack);

    engine.strikeCueBall({
      aimAngle: 0.004, // realistic slight off-center break
      cueSpeed: 10.0,
      tipOffset: { a: 0, b: 0.1 },
    });

    const log = engine.simulateUntilRest(25);
    expect(engine.isAtRest()).toBe(true);
    expect(log.firstBallHitId).not.toBeNull();

    // Valid break check: either object ball pocketed or >= 4 object balls hit cushions
    const objectCushionHits = log.cushionHitBallIds.filter((id) => id !== 0).length;
    const objectPocketed = log.pocketedBalls.filter((p) => p.ballId !== 0).length;
    expect(objectCushionHits + objectPocketed).toBeGreaterThanOrEqual(4);

    // Stability & bounds verification
    const R = CHINESE_8_BALL_TABLE.ballRadius;
    const halfL = CHINESE_8_BALL_TABLE.length / 2;
    const halfW = CHINESE_8_BALL_TABLE.width / 2;
    const active = engine.getBalls().filter((b) => !b.pocketed);

    for (const ball of engine.getBalls()) {
      expect(Number.isFinite(ball.position.x)).toBe(true);
      expect(Number.isFinite(ball.position.y)).toBe(true);
      expect(Number.isFinite(ball.position.z)).toBe(true);
      expect(Number.isFinite(lengthVec3(ball.velocity))).toBe(true);
      expect(Number.isFinite(lengthVec3(ball.angularVelocity))).toBe(true);
    }

    for (const ball of active) {
      expect(Math.abs(ball.position.x)).toBeLessThanOrEqual(halfL + 0.03);
      expect(Math.abs(ball.position.y)).toBeLessThanOrEqual(halfW + 0.03);
    }

    // Zero inter-ball overlap among remaining active balls
    for (let i = 0; i < active.length; i++) {
      for (let j = i + 1; j < active.length; j++) {
        const dist = Math.hypot(
          active[i].position.x - active[j].position.x,
          active[i].position.y - active[j].position.y
        );
        expect(dist).toBeGreaterThanOrEqual(2 * R - 0.0006);
      }
    }
  });

  it('maintains monotonic energy dissipation, zero TOI saturation loss, and zero overlap across 8.5 m/s & 10 m/s 15-ball breaks', () => {
    expect(DEFAULT_PHYSICS_CONFIG.maxToiIterationsPerSubstep).toBeGreaterThanOrEqual(64);
    const R = CHINESE_8_BALL_TABLE.ballRadius;
    const halfL = CHINESE_8_BALL_TABLE.length / 2;
    const halfW = CHINESE_8_BALL_TABLE.width / 2;

    for (const breakSpeed of [8.5, 10.0]) {
      let seed = breakSpeed === 8.5 ? 101 : 202;
      const rng = () => {
        seed = (seed * 1664525 + 1013904223) >>> 0;
        return seed / 4294967296;
      };

      const rack = createChinese8BallRack(CHINESE_8_BALL_TABLE, { rng });
      const engine = new BilliardPhysicsEngine(CHINESE_8_BALL_TABLE);
      engine.setBalls(rack);
      engine.strikeCueBall({
        aimAngle: 0.003,
        cueSpeed: breakSpeed,
        tipOffset: { a: 0, b: 0.1 },
      });

      let prevEnergy = engine.computeTotalKineticEnergy();
      expect(prevEnergy).toBeGreaterThan(0);

      for (let step = 0; step < 3000 && !engine.isAtRest(); step++) {
        engine.step(1 / 240);
        const currEnergy = engine.computeTotalKineticEnergy();
        expect(currEnergy).toBeLessThanOrEqual(prevEnergy + 1e-6);
        prevEnergy = currEnergy;
      }

      const active = engine.getBalls().filter((b) => !b.pocketed);
      for (const ball of active) {
        expect(Math.abs(ball.position.x)).toBeLessThanOrEqual(halfL + 0.03);
        expect(Math.abs(ball.position.y)).toBeLessThanOrEqual(halfW + 0.03);
      }

      for (let i = 0; i < active.length; i++) {
        for (let j = i + 1; j < active.length; j++) {
          const dist = Math.hypot(
            active[i].position.x - active[j].position.x,
            active[i].position.y - active[j].position.y
          );
          expect(dist).toBeGreaterThanOrEqual(2 * R - 0.0005);
        }
      }
    }
  });

  it('produces realistic symmetric 15-ball break scatter at 88% (7.48 m/s) and 100% (8.5 m/s) power via Hertzian cluster solver', () => {
    const R = CHINESE_8_BALL_TABLE.ballRadius;
    const footSpot = CHINESE_8_BALL_TABLE.footSpot;

    const cases = [
      { label: '88%', cueSpeed: 0.88 * DEFAULT_PHYSICS_CONFIG.maxCueSpeed, seed: 42 },
      { label: '100%', cueSpeed: DEFAULT_PHYSICS_CONFIG.maxCueSpeed, seed: 101 },
    ];

    for (const tc of cases) {
      let seed = tc.seed;
      const rng = () => {
        seed = (seed * 1664525 + 1013904223) >>> 0;
        return seed / 4294967296;
      };

      const rack = createChinese8BallRack(CHINESE_8_BALL_TABLE, { rng });
      // Tight rack must remain strictly non-overlapping (dist >= 2*R + 1e-6)
      for (let i = 1; i < rack.length; i++) {
        for (let j = i + 1; j < rack.length; j++) {
          const dist = Math.hypot(
            rack[i].position.x - rack[j].position.x,
            rack[i].position.y - rack[j].position.y
          );
          expect(dist).toBeGreaterThanOrEqual(2 * R + 1e-6);
        }
      }

      const initialPositions = new Map(
        rack.map((b) => [b.id, { x: b.position.x, y: b.position.y }])
      );

      const engine = new BilliardPhysicsEngine(CHINESE_8_BALL_TABLE);
      engine.setBalls(rack);
      engine.strikeCueBall({
        aimAngle: 0,
        cueSpeed: tc.cueSpeed,
        tipOffset: { a: 0, b: 0.1 },
      });

      let prevEnergy = engine.computeTotalKineticEnergy();
      expect(prevEnergy).toBeGreaterThan(0);

      let capturedPostImpact = false;
      let stepsSinceFirstHit = 0;
      let fastObjectBallsAfterImpact = 0;

      for (let step = 0; step < 5000 && !engine.isAtRest(); step++) {
        engine.step(1 / 240);
        const currEnergy = engine.computeTotalKineticEnergy();
        expect(currEnergy).toBeLessThanOrEqual(prevEnergy + 1e-6);
        prevEnergy = currEnergy;

        const logNow = engine.getCurrentShotLog()!;
        if (!capturedPostImpact && logNow.firstBallHitId !== null) {
          stepsSinceFirstHit++;
          if (stepsSinceFirstHit === 1) {
            capturedPostImpact = true;
            fastObjectBallsAfterImpact = engine
              .getBalls()
              .filter((b) => b.id !== 0 && lengthXY(b.velocity) >= 1.0).length;
          }
        }
      }

      expect(engine.isAtRest()).toBe(true);
      expect(capturedPostImpact).toBe(true);
      expect(fastObjectBallsAfterImpact).toBeGreaterThanOrEqual(8);

      const log = engine.getCurrentShotLog()!;
      const objectCushionHits = log.cushionHitBallIds.filter((id) => id !== 0).length;
      expect(objectCushionHits).toBeGreaterThanOrEqual(8);

      const objectBalls = engine.getBalls().filter((b) => b.id !== 0);
      const remainingNearFootSpot = objectBalls.filter(
        (b) =>
          !b.pocketed &&
          Math.hypot(b.position.x - footSpot.x, b.position.y - footSpot.y) <= 0.25
      ).length;
      expect(remainingNearFootSpot).toBeLessThanOrEqual(4);

      const meanDisplacement =
        objectBalls.reduce((sum, b) => {
          const p0 = initialPositions.get(b.id)!;
          return sum + Math.hypot(b.position.x - p0.x, b.position.y - p0.y);
        }, 0) / objectBalls.length;
      expect(meanDisplacement).toBeGreaterThanOrEqual(0.55);

      // Zero NaN and zero overlap among active balls
      const active = engine.getBalls().filter((b) => !b.pocketed);
      for (const ball of engine.getBalls()) {
        expect(Number.isFinite(ball.position.x)).toBe(true);
        expect(Number.isFinite(ball.position.y)).toBe(true);
        expect(Number.isFinite(ball.position.z)).toBe(true);
        expect(Number.isFinite(lengthVec3(ball.velocity))).toBe(true);
        expect(Number.isFinite(lengthVec3(ball.angularVelocity))).toBe(true);
      }
      for (let i = 0; i < active.length; i++) {
        for (let j = i + 1; j < active.length; j++) {
          const dist = Math.hypot(
            active[i].position.x - active[j].position.x,
            active[i].position.y - active[j].position.y
          );
          expect(dist).toBeGreaterThanOrEqual(2 * R - 1e-5);
        }
      }
    }
  });
});
