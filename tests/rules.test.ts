import { describe, expect, it } from 'vitest';
import { CHINESE_8_BALL_TABLE } from '../src/config/tableConfig.js';
import { BilliardPhysicsEngine, createBall } from '../src/physics/engine.js';
import type { BallState, PocketId, ShotEventLog } from '../src/physics/types.js';
import { Chinese8BallRules } from '../src/rules/chinese8Ball.js';

function createSeededRng(seed = 42): () => number {
  let state = seed >>> 0;
  return () => {
    state = (1664525 * state + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

function makeShotLog(overrides: Partial<ShotEventLog> = {}): ShotEventLog {
  return {
    events: [],
    firstBallHitId: null,
    cushionHitBallIds: [],
    cushionHitAfterContactBallIds: [],
    pocketedBalls: [],
    miscue: false,
    duration: 1.0,
    ...overrides,
  };
}

function makePocketed(balls: readonly BallState[], ids: number[], pocketId: PocketId = 'top-right'): BallState[] {
  const idSet = new Set(ids);
  return balls.map((b) =>
    idSet.has(b.id)
      ? { ...b, position: { ...b.position }, velocity: { ...b.velocity }, angularVelocity: { ...b.angularVelocity }, orientation: { ...b.orientation }, pocketed: true, pocketId }
      : { ...b, position: { ...b.position }, velocity: { ...b.velocity }, angularVelocity: { ...b.angularVelocity }, orientation: { ...b.orientation } }
  );
}

/**
 * Helper to advance a fresh match cleanly past the break into 'playing' phase
 * with an open table and Player 1 to shoot.
 */
function setupOpenTablePlaying(rules: Chinese8BallRules): BallState[] {
  const { balls } = rules.resetMatch(1, createSeededRng(101));
  const afterBreak = makePocketed(balls, [1]);
  const state = rules.evaluateShot(
    makeShotLog({
      firstBallHitId: 1,
      cushionHitBallIds: [1, 2, 9, 10],
      cushionHitAfterContactBallIds: [1, 2, 9, 10],
      pocketedBalls: [{ ballId: 1, pocketId: 'top-right', time: 0.6 }],
    }),
    afterBreak
  );
  expect(state.phase).toBe('playing');
  expect(state.tableOpen).toBe(true);
  expect(state.currentPlayer).toBe(1);
  return afterBreak;
}

/**
 * Helper to advance a match so Player 1 is locked to 'solid' (1-7) and Player 2 to 'stripe' (9-15).
 */
function setupAssignedGroups(rules: Chinese8BallRules): BallState[] {
  const afterBreak = setupOpenTablePlaying(rules);
  const afterClaim = makePocketed(afterBreak, [2]);
  const state = rules.evaluateShot(
    makeShotLog({
      firstBallHitId: 2,
      cushionHitBallIds: [0],
      cushionHitAfterContactBallIds: [0],
      pocketedBalls: [{ ballId: 2, pocketId: 'bottom-right', time: 0.5 }],
    }),
    afterClaim
  );
  expect(state.tableOpen).toBe(false);
  expect(state.playerGroups).toEqual({ 1: 'solid', 2: 'stripe' });
  expect(state.currentPlayer).toBe(1);
  return afterClaim;
}

/**
 * Helper to set up Player 1 already cleared of all solids and ready to shoot the 8-ball.
 */
function setupPlayerOneOnEight(rules: Chinese8BallRules): BallState[] {
  const afterClaim = setupAssignedGroups(rules);
  // Pocket remaining solids 3, 4, 5, 6, 7 cleanly in one step to reach the 8-ball stage
  const afterClearingSolids = makePocketed(afterClaim, [3, 4, 5, 6, 7]);
  const state = rules.evaluateShot(
    makeShotLog({
      firstBallHitId: 7,
      cushionHitBallIds: [0],
      cushionHitAfterContactBallIds: [0],
      pocketedBalls: [{ ballId: 7, pocketId: 'top-right', time: 0.5 }],
    }),
    afterClearingSolids
  );
  expect(state.phase).toBe('playing');
  expect(state.currentPlayer).toBe(1);
  expect(state.requiresPocketCall).toBe(true);
  expect(state.calledPocket).toBeNull();
  expect(state.remainingByGroup.solid).toEqual([]);
  expect(state.remainingByGroup.eightOnTable).toBe(true);
  return afterClearingSolids;
}

describe('Chinese8BallRules (CBSA standard)', () => {
  it('1. initializes break rack, state, and validates cue-ball placement bounds/head-string/overlap', () => {
    const rules = new Chinese8BallRules(CHINESE_8_BALL_TABLE);
    const { balls, state } = rules.resetMatch(1, createSeededRng(7));

    expect(rules.id).toBe('chinese-8ball');
    expect(balls).toHaveLength(16);
    expect(state.phase).toBe('break');
    expect(state.currentPlayer).toBe(1);
    expect(state.tableOpen).toBe(true);
    expect(state.playerGroups).toEqual({ 1: null, 2: null });
    expect(state.ballInHand).toBe('behind-head-string');
    expect(state.requiresPocketCall).toBe(false);
    expect(state.calledPocket).toBeNull();
    expect(state.winner).toBeNull();
    expect(state.lastFoul).toBe('none');
    expect(state.turnCount).toBe(1);
    expect(state.remainingByGroup.solid).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(state.remainingByGroup.stripe).toEqual([9, 10, 11, 12, 13, 14, 15]);
    expect(state.remainingByGroup.eightOnTable).toBe(true);

    const R = CHINESE_8_BALL_TABLE.ballRadius;
    const halfL = CHINESE_8_BALL_TABLE.length * 0.5;
    const halfW = CHINESE_8_BALL_TABLE.width * 0.5;

    // Valid inside kitchen and directly on head string
    expect(rules.validateCueBallPlacement({ x: -0.9, y: 0.2 }, balls).valid).toBe(true);
    expect(
      rules.validateCueBallPlacement({ x: CHINESE_8_BALL_TABLE.headStringX, y: -0.1 }, balls).valid
    ).toBe(true);

    // Invalid ahead of head string during break
    const aheadRes = rules.validateCueBallPlacement(
      { x: CHINESE_8_BALL_TABLE.headStringX + 0.02, y: 0 },
      balls
    );
    expect(aheadRes.valid).toBe(false);
    expect(aheadRes.reason).toBeTruthy();

    // Invalid outside table bounds
    expect(rules.validateCueBallPlacement({ x: -halfL + R - 0.005, y: 0 }, balls).valid).toBe(false);
    expect(rules.validateCueBallPlacement({ x: -0.9, y: halfW - R + 0.005 }, balls).valid).toBe(false);

    // Invalid when overlapping another active ball inside the kitchen
    const withKitchenBall = [
      ...balls,
      createBall(99, 'solid', -0.9, 0.1, R),
    ];
    const overlapRes = rules.validateCueBallPlacement({ x: -0.9 + R, y: 0.1 }, withKitchenBall);
    expect(overlapRes.valid).toBe(false);
    expect(overlapRes.reason).toContain('99');

    // Pocketed ball does not block cue ball placement
    const pocketedBlocker = makePocketed(withKitchenBall, [99]);
    expect(rules.validateCueBallPlacement({ x: -0.9, y: 0.1 }, pocketedBlocker).valid).toBe(true);
  });

  it('2. detects break foul (<4 object cushion hits & 0 pocketed) and resolves all 3 opponent choices', () => {
    const runBreakFoul = () => {
      const rules = new Chinese8BallRules(CHINESE_8_BALL_TABLE);
      const { balls } = rules.resetMatch(1, createSeededRng(11));
      // Cue ball (0) + only 3 object balls hit cushions -> illegal break!
      const state = rules.evaluateShot(
        makeShotLog({
          firstBallHitId: 1,
          cushionHitBallIds: [0, 1, 2, 9],
          cushionHitAfterContactBallIds: [0, 1, 2, 9],
          pocketedBalls: [],
        }),
        balls
      );
      expect(state.phase).toBe('break-foul-choice');
      expect(state.currentPlayer).toBe(2);
      expect(state.lastFoul).toBe('illegal-break');
      expect(state.tableOpen).toBe(true);
      return rules;
    };

    // Choice 1: opponent accepts the table as-is
    const rAccept = runBreakFoul();
    const resAccept = rAccept.resolveBreakFoulChoice('accept');
    expect(resAccept.action).toBe('continue');
    expect(resAccept.state.phase).toBe('playing');
    expect(resAccept.state.currentPlayer).toBe(2);
    expect(resAccept.state.ballInHand).toBe('none');
    expect(resAccept.state.tableOpen).toBe(true);

    // Choice 2: opponent chooses to re-rack and break themselves
    const rOpp = runBreakFoul();
    const resOpp = rOpp.resolveBreakFoulChoice('rerack-opponent');
    expect(resOpp.action).toBe('rerack');
    expect(resOpp.state.phase).toBe('break');
    expect(resOpp.state.currentPlayer).toBe(2);
    expect(resOpp.state.ballInHand).toBe('behind-head-string');
    expect(resOpp.state.tableOpen).toBe(true);

    // Choice 3: opponent forces original breaker (Player 1) to re-rack and re-break
    const rSelf = runBreakFoul();
    const resSelf = rSelf.resolveBreakFoulChoice('rerack-self');
    expect(resSelf.action).toBe('rerack');
    expect(resSelf.state.phase).toBe('break');
    expect(resSelf.state.currentPlayer).toBe(1);
    expect(resSelf.state.ballInHand).toBe('behind-head-string');
    expect(resSelf.state.tableOpen).toBe(true);
  });

  it('3. handles valid dry break (>=4 object balls hit cushions) by keeping table open and switching turn', () => {
    const rules = new Chinese8BallRules(CHINESE_8_BALL_TABLE);
    const { balls } = rules.resetMatch(1, createSeededRng(12));

    const state = rules.evaluateShot(
      makeShotLog({
        firstBallHitId: 3,
        cushionHitBallIds: [1, 4, 10, 14],
        cushionHitAfterContactBallIds: [1, 4, 10, 14],
        pocketedBalls: [],
      }),
      balls
    );

    expect(state.phase).toBe('playing');
    expect(state.tableOpen).toBe(true);
    expect(state.playerGroups).toEqual({ 1: null, 2: null });
    expect(state.currentPlayer).toBe(2);
    expect(state.ballInHand).toBe('none');
    expect(state.lastFoul).toBe('none');
  });

  it('4. keeps table OPEN after a valid break pocketing solids and lets breaker continue', () => {
    const rules = new Chinese8BallRules(CHINESE_8_BALL_TABLE);
    const { balls } = rules.resetMatch(1, createSeededRng(13));
    const afterBreak = makePocketed(balls, [2, 5]);

    const state = rules.evaluateShot(
      makeShotLog({
        firstBallHitId: 2,
        cushionHitBallIds: [2, 9],
        cushionHitAfterContactBallIds: [2, 9],
        pocketedBalls: [
          { ballId: 2, pocketId: 'top-right', time: 0.4 },
          { ballId: 5, pocketId: 'bottom-right', time: 0.7 },
        ],
      }),
      afterBreak
    );

    expect(state.phase).toBe('playing');
    expect(state.tableOpen).toBe(true);
    expect(state.playerGroups).toEqual({ 1: null, 2: null });
    expect(state.currentPlayer).toBe(1);
    expect(state.ballInHand).toBe('none');
    expect(state.lastFoul).toBe('none');
    expect(state.remainingByGroup.solid).toEqual([1, 3, 4, 6, 7]);
  });

  it('5. awards opponent behind-head-string ball-in-hand on break scratch', () => {
    const rules = new Chinese8BallRules(CHINESE_8_BALL_TABLE);
    const { balls } = rules.resetMatch(1, createSeededRng(14));
    const afterBreak = makePocketed(balls, [0, 3]);

    const state = rules.evaluateShot(
      makeShotLog({
        firstBallHitId: 3,
        cushionHitBallIds: [0, 1, 2, 9, 10],
        cushionHitAfterContactBallIds: [0, 1, 2, 9, 10],
        pocketedBalls: [
          { ballId: 3, pocketId: 'top-right', time: 0.5 },
          { ballId: 0, pocketId: 'bottom-left', time: 1.1 },
        ],
      }),
      afterBreak
    );

    expect(state.phase).toBe('playing');
    expect(state.tableOpen).toBe(true);
    expect(state.currentPlayer).toBe(2);
    expect(state.ballInHand).toBe('behind-head-string');
    expect(state.lastFoul).toBe('scratch');
    expect(state.lastFoulDetail).toBeTruthy();

    // Placement validation must restrict opponent's cue ball behind head string
    expect(
      rules.validateCueBallPlacement({ x: CHINESE_8_BALL_TABLE.headStringX + 0.1, y: 0 }, afterBreak)
        .valid
    ).toBe(false);
    expect(
      rules.validateCueBallPlacement({ x: CHINESE_8_BALL_TABLE.headStringX - 0.1, y: 0 }, afterBreak)
        .valid
    ).toBe(true);
  });

  it('6. handles break pocketing 8-ball (clean & foul choices) and foot-spot spotting when occupied', () => {
    // 6a. Clean break pocketing 8-ball -> breaker chooses spot-and-continue or rerack
    const rCleanSpot = new Chinese8BallRules(CHINESE_8_BALL_TABLE);
    const { balls: b1 } = rCleanSpot.resetMatch(1, createSeededRng(15));
    const afterBreakEight = makePocketed(b1, [8]);

    const cleanState = rCleanSpot.evaluateShot(
      makeShotLog({
        firstBallHitId: 1,
        cushionHitBallIds: [1, 2, 9, 10],
        cushionHitAfterContactBallIds: [1, 2, 9, 10],
        pocketedBalls: [{ ballId: 8, pocketId: 'top-mid', time: 0.9 }],
      }),
      afterBreakEight
    );
    expect(cleanState.phase).toBe('break-eight-choice');
    expect(cleanState.currentPlayer).toBe(1);
    expect(cleanState.breakEightWithFoul).toBe(false);
    expect(cleanState.lastFoul).toBe('none');

    const spotRes = rCleanSpot.resolveBreakEightChoice('spot-and-continue');
    expect(spotRes.action).toBe('spot-eight');
    expect(spotRes.state.phase).toBe('playing');
    expect(spotRes.state.currentPlayer).toBe(1);
    expect(spotRes.state.tableOpen).toBe(true);
    expect(spotRes.state.ballInHand).toBe('none');
    expect(spotRes.state.remainingByGroup.eightOnTable).toBe(true);

    // 6b. Clean break-8 -> rerack choice
    const rCleanRerack = new Chinese8BallRules(CHINESE_8_BALL_TABLE);
    const { balls: b2 } = rCleanRerack.resetMatch(1, createSeededRng(16));
    rCleanRerack.evaluateShot(
      makeShotLog({
        firstBallHitId: 1,
        cushionHitBallIds: [1, 2, 9, 10],
        cushionHitAfterContactBallIds: [1, 2, 9, 10],
        pocketedBalls: [{ ballId: 8, pocketId: 'top-mid', time: 0.9 }],
      }),
      makePocketed(b2, [8])
    );
    const rerackRes = rCleanRerack.resolveBreakEightChoice('rerack');
    expect(rerackRes.action).toBe('rerack');
    expect(rerackRes.state.phase).toBe('break');
    expect(rerackRes.state.currentPlayer).toBe(1);
    expect(rerackRes.state.ballInHand).toBe('behind-head-string');

    // 6c. Break-8 WITH scratch -> opponent gets the choice, and spotting gives behind-head-string BIH
    const rFoulEight = new Chinese8BallRules(CHINESE_8_BALL_TABLE);
    const { balls: b3 } = rFoulEight.resetMatch(1, createSeededRng(17));
    const foulState = rFoulEight.evaluateShot(
      makeShotLog({
        firstBallHitId: 1,
        cushionHitBallIds: [0, 1, 2, 9, 10],
        cushionHitAfterContactBallIds: [0, 1, 2, 9, 10],
        pocketedBalls: [
          { ballId: 8, pocketId: 'top-mid', time: 0.8 },
          { ballId: 0, pocketId: 'bottom-left', time: 1.2 },
        ],
      }),
      makePocketed(b3, [0, 8])
    );
    expect(foulState.phase).toBe('break-eight-choice');
    expect(foulState.currentPlayer).toBe(2);
    expect(foulState.breakEightWithFoul).toBe(true);
    expect(foulState.lastFoul).toBe('scratch');

    const oppSpotRes = rFoulEight.resolveBreakEightChoice('spot-and-continue');
    expect(oppSpotRes.action).toBe('spot-eight');
    expect(oppSpotRes.state.phase).toBe('playing');
    expect(oppSpotRes.state.currentPlayer).toBe(2);
    expect(oppSpotRes.state.ballInHand).toBe('behind-head-string');

    // 6d. Foot-spot spotting helper: unoccupied, occupied (+X shift), and full foot-side (-X fallback)
    const R = CHINESE_8_BALL_TABLE.ballRadius;
    const { x: fx, y: fy } = CHINESE_8_BALL_TABLE.footSpot;
    const halfL = CHINESE_8_BALL_TABLE.length * 0.5;

    const freeSpot = rCleanSpot.computeSpotPosition([createBall(0, 'cue', -0.7, 0, R)]);
    expect(freeSpot.x).toBeCloseTo(fx, 6);
    expect(freeSpot.y).toBeCloseTo(fy, 6);

    const occupiedBalls = [
      createBall(0, 'cue', -0.7, 0, R),
      createBall(1, 'solid', fx, fy, R),
    ];
    const shiftedSpot = rCleanSpot.computeSpotPosition(occupiedBalls);
    expect(shiftedSpot.x).toBeGreaterThan(fx);
    expect(shiftedSpot.x).toBeLessThanOrEqual(halfL - R);
    expect(shiftedSpot.y).toBeCloseTo(fy, 6);
    expect(Math.hypot(shiftedSpot.x - fx, shiftedSpot.y - fy)).toBeGreaterThanOrEqual(2 * R + 0.0005 - 1e-9);

    // Pack the entire +X segment from footSpot to foot rail to force -X fallback toward center
    const packedFootSide: BallState[] = [];
    let id = 1;
    for (let x = fx; x <= halfL - R + 0.01; x += 2 * R) {
      packedFootSide.push(createBall(id++, 'solid', Math.min(x, halfL - R), fy, R));
    }
    const fallbackSpot = rCleanSpot.computeSpotPosition(packedFootSide);
    expect(fallbackSpot.x).toBeLessThan(fx);
    expect(fallbackSpot.y).toBeCloseTo(fy, 6);
    for (const b of packedFootSide) {
      expect(Math.hypot(fallbackSpot.x - b.position.x, fallbackSpot.y - b.position.y)).toBeGreaterThanOrEqual(
        2 * R + 0.0005 - 1e-9
      );
    }
  });

  it('7. penalizes hitting the 8-ball first on an open table with wrong-first-ball foul and anywhere BIH', () => {
    const rules = new Chinese8BallRules(CHINESE_8_BALL_TABLE);
    const balls = setupOpenTablePlaying(rules);
    const afterShot = makePocketed(balls, [9]); // Even if a stripe fell off the 8-ball, it's a foul & stays open

    const state = rules.evaluateShot(
      makeShotLog({
        firstBallHitId: 8,
        cushionHitBallIds: [8],
        cushionHitAfterContactBallIds: [8],
        pocketedBalls: [{ ballId: 9, pocketId: 'top-right', time: 0.7 }],
      }),
      afterShot
    );

    expect(state.phase).toBe('playing');
    expect(state.lastFoul).toBe('wrong-first-ball');
    expect(state.ballInHand).toBe('anywhere');
    expect(state.currentPlayer).toBe(2);
    expect(state.tableOpen).toBe(true);
    expect(state.playerGroups).toEqual({ 1: null, 2: null });

    // 'anywhere' BIH allows placing cue ball past the head string
    expect(rules.validateCueBallPlacement({ x: 0.2, y: 0.25 }, afterShot).valid).toBe(true);
  });

  it('8. allows open-table combo (solid hits stripe, stripe pockets cleanly) and locks player to stripe', () => {
    const rules = new Chinese8BallRules(CHINESE_8_BALL_TABLE);
    const balls = setupOpenTablePlaying(rules);
    const afterShot = makePocketed(balls, [9]);

    const state = rules.evaluateShot(
      makeShotLog({
        firstBallHitId: 2, // solid struck first
        cushionHitBallIds: [2],
        cushionHitAfterContactBallIds: [2],
        pocketedBalls: [{ ballId: 9, pocketId: 'bottom-right', time: 0.6 }], // stripe pocketed
      }),
      afterShot
    );

    expect(state.phase).toBe('playing');
    expect(state.lastFoul).toBe('none');
    expect(state.tableOpen).toBe(false);
    expect(state.playerGroups).toEqual({ 1: 'stripe', 2: 'solid' });
    expect(state.currentPlayer).toBe(1);
    expect(state.ballInHand).toBe('none');
  });

  it('9. penalizes hitting opponent ball first or missing completely when groups are assigned', () => {
    const rules = new Chinese8BallRules(CHINESE_8_BALL_TABLE);
    const balls = setupAssignedGroups(rules); // Player 1 = solid

    // Hit opponent's stripe #10 first
    const wrongHitState = rules.evaluateShot(
      makeShotLog({
        firstBallHitId: 10,
        cushionHitBallIds: [10],
        cushionHitAfterContactBallIds: [10],
        pocketedBalls: [],
      }),
      balls
    );
    expect(wrongHitState.lastFoul).toBe('wrong-first-ball');
    expect(wrongHitState.ballInHand).toBe('anywhere');
    expect(wrongHitState.currentPlayer).toBe(2);

    // Player 2 (stripe) completely misses all balls -> no-hit foul
    const noHitState = rules.evaluateShot(
      makeShotLog({
        firstBallHitId: null,
        cushionHitBallIds: [0],
        cushionHitAfterContactBallIds: [],
        pocketedBalls: [],
      }),
      balls
    );
    expect(noHitState.lastFoul).toBe('no-hit');
    expect(noHitState.ballInHand).toBe('anywhere');
    expect(noHitState.currentPlayer).toBe(1);
  });

  it('10. penalizes hitting own ball softly with no pocket and no cushion after contact (no-cushion foul)', () => {
    const rules = new Chinese8BallRules(CHINESE_8_BALL_TABLE);
    const balls = setupAssignedGroups(rules); // Player 1 = solid

    // Cue ball touched a cushion BEFORE hitting ball 3, but nothing hit a cushion AFTER contact
    const foulState = rules.evaluateShot(
      makeShotLog({
        firstBallHitId: 3,
        cushionHitBallIds: [0],
        cushionHitAfterContactBallIds: [],
        pocketedBalls: [],
      }),
      balls
    );
    expect(foulState.lastFoul).toBe('no-cushion');
    expect(foulState.ballInHand).toBe('anywhere');
    expect(foulState.currentPlayer).toBe(2);

    // Contrast: Player 2 (stripe) hits stripe 11 and ball 11 hits a cushion after contact -> legal safety
    const legalSafety = rules.evaluateShot(
      makeShotLog({
        firstBallHitId: 11,
        cushionHitBallIds: [11],
        cushionHitAfterContactBallIds: [11],
        pocketedBalls: [],
      }),
      balls
    );
    expect(legalSafety.lastFoul).toBe('none');
    expect(legalSafety.ballInHand).toBe('none');
    expect(legalSafety.currentPlayer).toBe(1);
  });

  it('11. continues turn when potting own group ball, and switches cleanly when potting only opponent ball', () => {
    const rules = new Chinese8BallRules(CHINESE_8_BALL_TABLE);
    const balls = setupAssignedGroups(rules); // Player 1 = solid

    // Potting own ball (solid #3) continues Player 1's turn
    const afterOwnPot = makePocketed(balls, [3]);
    const ownPotState = rules.evaluateShot(
      makeShotLog({
        firstBallHitId: 3,
        cushionHitBallIds: [],
        cushionHitAfterContactBallIds: [],
        pocketedBalls: [{ ballId: 3, pocketId: 'top-mid', time: 0.4 }],
      }),
      afterOwnPot
    );
    expect(ownPotState.lastFoul).toBe('none');
    expect(ownPotState.currentPlayer).toBe(1);
    expect(ownPotState.ballInHand).toBe('none');

    // Hitting own ball (solid #4) first, but only opponent's ball (stripe #12) falls -> no foul, switch turn
    const afterOppPot = makePocketed(afterOwnPot, [12]);
    const oppPotState = rules.evaluateShot(
      makeShotLog({
        firstBallHitId: 4,
        cushionHitBallIds: [],
        cushionHitAfterContactBallIds: [],
        pocketedBalls: [{ ballId: 12, pocketId: 'bottom-right', time: 0.7 }],
      }),
      afterOppPot
    );
    expect(oppPotState.lastFoul).toBe('none');
    expect(oppPotState.ballInHand).toBe('none');
    expect(oppPotState.currentPlayer).toBe(2);
  });

  it('12. unlocks requiresPocketCall upon clearing last group ball, and loses immediately on same-shot last ball + 8-ball', () => {
    // 12a. Cleanly clearing the last solid unlocks requiresPocketCall for Player 1
    const rulesClean = new Chinese8BallRules(CHINESE_8_BALL_TABLE);
    const ballsOneLeft = makePocketed(setupAssignedGroups(rulesClean), [3, 4, 5, 6]); // only solid #7 remains
    const afterClear = makePocketed(ballsOneLeft, [7]);

    const clearState = rulesClean.evaluateShot(
      makeShotLog({
        firstBallHitId: 7,
        cushionHitBallIds: [0],
        cushionHitAfterContactBallIds: [0],
        pocketedBalls: [{ ballId: 7, pocketId: 'top-right', time: 0.5 }],
      }),
      afterClear,
      { ballsBeforeShot: ballsOneLeft }
    );
    expect(clearState.phase).toBe('playing');
    expect(clearState.currentPlayer).toBe(1);
    expect(clearState.requiresPocketCall).toBe(true);
    expect(clearState.calledPocket).toBeNull();
    expect(clearState.winner).toBeNull();

    // 12b. Potting the last solid (#7) AND the 8-ball in the SAME shot -> early 8-ball immediate loss (even without ballsBeforeShot!)
    const rulesSameShot = new Chinese8BallRules(CHINESE_8_BALL_TABLE);
    const ballsBeforeSameShot = makePocketed(setupAssignedGroups(rulesSameShot), [3, 4, 5, 6]);
    const ballsAfterSameShot = makePocketed(ballsBeforeSameShot, [7, 8]);

    const lossState = rulesSameShot.evaluateShot(
      makeShotLog({
        firstBallHitId: 7,
        cushionHitBallIds: [],
        cushionHitAfterContactBallIds: [],
        pocketedBalls: [
          { ballId: 7, pocketId: 'top-right', time: 0.4 },
          { ballId: 8, pocketId: 'bottom-right', time: 0.8 },
        ],
      }),
      ballsAfterSameShot
    );
    expect(lossState.phase).toBe('game-over');
    expect(lossState.winner).toBe(2);
    expect(lossState.lastFoul).toBe('early-eight');
  });

  it('13. treats scratching on the 8-ball stage while 8-ball stays on table as ball-in-hand, NOT immediate loss', () => {
    const rules = new Chinese8BallRules(CHINESE_8_BALL_TABLE);
    const ballsOnEight = setupPlayerOneOnEight(rules);

    rules.setCalledPocket('top-right');
    expect(rules.getState().calledPocket).toBe('top-right');

    const afterScratch = makePocketed(ballsOnEight, [0]);
    const state = rules.evaluateShot(
      makeShotLog({
        firstBallHitId: 8,
        cushionHitBallIds: [8],
        cushionHitAfterContactBallIds: [8],
        pocketedBalls: [{ ballId: 0, pocketId: 'bottom-left', time: 0.9 }],
      }),
      afterScratch
    );

    expect(state.phase).toBe('playing');
    expect(state.winner).toBeNull();
    expect(state.lastFoul).toBe('scratch');
    expect(state.currentPlayer).toBe(2);
    expect(state.ballInHand).toBe('anywhere');
    expect(state.calledPocket).toBeNull();
    expect(state.requiresPocketCall).toBe(false); // Player 2 still has stripes left
  });

  it('14. causes immediate loss on 8-ball stage if potted uncalled, in wrong pocket, or with scratch/foul', () => {
    // 14a. Uncalled pocket
    const rUncalled = new Chinese8BallRules(CHINESE_8_BALL_TABLE);
    const bUncalled = setupPlayerOneOnEight(rUncalled);
    const uncalledState = rUncalled.evaluateShot(
      makeShotLog({
        firstBallHitId: 8,
        pocketedBalls: [{ ballId: 8, pocketId: 'top-right', time: 0.5 }],
      }),
      makePocketed(bUncalled, [8])
    );
    expect(uncalledState.phase).toBe('game-over');
    expect(uncalledState.winner).toBe(2);
    expect(uncalledState.lastFoul).toBe('eight-wrong-pocket');

    // 14b. Wrong pocket
    const rWrongPocket = new Chinese8BallRules(CHINESE_8_BALL_TABLE);
    const bWrongPocket = setupPlayerOneOnEight(rWrongPocket);
    rWrongPocket.setCalledPocket('top-right');
    const wrongPocketState = rWrongPocket.evaluateShot(
      makeShotLog({
        firstBallHitId: 8,
        pocketedBalls: [{ ballId: 8, pocketId: 'bottom-left', time: 0.6 }],
      }),
      makePocketed(bWrongPocket, [8])
    );
    expect(wrongPocketState.phase).toBe('game-over');
    expect(wrongPocketState.winner).toBe(2);
    expect(wrongPocketState.lastFoul).toBe('eight-wrong-pocket');

    // 14c. Called pocket + potted in called pocket, BUT cue ball scratched
    const rScratchEight = new Chinese8BallRules(CHINESE_8_BALL_TABLE);
    const bScratchEight = setupPlayerOneOnEight(rScratchEight);
    rScratchEight.setCalledPocket('top-right');
    const scratchEightState = rScratchEight.evaluateShot(
      makeShotLog({
        firstBallHitId: 8,
        pocketedBalls: [
          { ballId: 8, pocketId: 'top-right', time: 0.5 },
          { ballId: 0, pocketId: 'top-left', time: 1.0 },
        ],
      }),
      makePocketed(bScratchEight, [0, 8])
    );
    expect(scratchEightState.phase).toBe('game-over');
    expect(scratchEightState.winner).toBe(2);
    expect(scratchEightState.lastFoul).toBe('eight-foul');

    // 14d. Called pocket + potted in called pocket, BUT hit opponent's ball first (foul combo into 8)
    const rComboEight = new Chinese8BallRules(CHINESE_8_BALL_TABLE);
    const bComboEight = setupPlayerOneOnEight(rComboEight);
    rComboEight.setCalledPocket('top-right');
    const comboEightState = rComboEight.evaluateShot(
      makeShotLog({
        firstBallHitId: 10,
        pocketedBalls: [{ ballId: 8, pocketId: 'top-right', time: 0.6 }],
      }),
      makePocketed(bComboEight, [8])
    );
    expect(comboEightState.phase).toBe('game-over');
    expect(comboEightState.winner).toBe(2);
    expect(comboEightState.lastFoul).toBe('eight-foul');
  });

  it('15. awards clean victory when calling pocket and potting 8-ball cleanly into called pocket', () => {
    const rules = new Chinese8BallRules(CHINESE_8_BALL_TABLE);
    const ballsOnEight = setupPlayerOneOnEight(rules);

    rules.setCalledPocket('bottom-right');
    expect(rules.getState().calledPocket).toBe('bottom-right');

    const afterWin = makePocketed(ballsOnEight, [8]);
    const winState = rules.evaluateShot(
      makeShotLog({
        firstBallHitId: 8,
        cushionHitBallIds: [0],
        cushionHitAfterContactBallIds: [0],
        pocketedBalls: [{ ballId: 8, pocketId: 'bottom-right', time: 0.55 }],
      }),
      afterWin
    );

    expect(winState.phase).toBe('game-over');
    expect(winState.winner).toBe(1);
    expect(winState.lastFoul).toBe('none');
    expect(winState.lastFoulDetail).toBeNull();
    expect(winState.remainingByGroup.eightOnTable).toBe(false);
    expect(winState.statusMessage).toContain('玩家 1');
    expect(winState.statusMessage).toContain('获胜');
  });

  it('16. enforces behind-head-string kitchen shot rule after a break scratch', () => {
    const rules = new Chinese8BallRules(CHINESE_8_BALL_TABLE);
    const { balls } = rules.resetMatch(1, createSeededRng(21));

    // Player 1 scratches on break -> Player 2 has behind-head-string BIH on open table
    rules.evaluateShot(
      makeShotLog({
        firstBallHitId: 1,
        cushionHitBallIds: [0, 1, 2, 9, 10],
        cushionHitAfterContactBallIds: [0, 1, 2, 9, 10],
        pocketedBalls: [{ ballId: 0, pocketId: 'bottom-left', time: 1.0 }],
      }),
      makePocketed(balls, [0])
    );

    const R = CHINESE_8_BALL_TABLE.ballRadius;
    const headX = CHINESE_8_BALL_TABLE.headStringX;

    // One ball inside kitchen (ball 1), one ball outside kitchen (ball 2)
    const kitchenSetup: BallState[] = [
      createBall(0, 'cue', headX - 0.25, 0, R),
      createBall(1, 'solid', headX - 0.05, 0.1, R), // behind head string
      createBall(2, 'solid', 0.3, 0, R),             // outside head string
      createBall(8, 'eight', 0.5, 0.2, R),
    ];

    // Directly hitting ball 1 behind the head string while ball 2 is outside -> kitchen-shot-foul!
    const foulState = rules.evaluateShot(
      makeShotLog({
        firstBallHitId: 1,
        cushionHitBallIds: [1],
        cushionHitAfterContactBallIds: [1],
        pocketedBalls: [],
      }),
      kitchenSetup,
      { ballsBeforeShot: kitchenSetup }
    );
    expect(foulState.lastFoul).toBe('kitchen-shot-foul');
    expect(foulState.ballInHand).toBe('anywhere');
    expect(foulState.currentPlayer).toBe(1);

    // Contrast: if ALL legal targets are behind the head string, shooting one is legal
    const rulesAllInKitchen = new Chinese8BallRules(CHINESE_8_BALL_TABLE);
    const { balls: b2 } = rulesAllInKitchen.resetMatch(1, createSeededRng(22));
    rulesAllInKitchen.evaluateShot(
      makeShotLog({
        firstBallHitId: 1,
        cushionHitBallIds: [0, 1, 2, 9, 10],
        cushionHitAfterContactBallIds: [0, 1, 2, 9, 10],
        pocketedBalls: [{ ballId: 0, pocketId: 'bottom-left', time: 1.0 }],
      }),
      makePocketed(b2, [0])
    );

    const allBehindKitchen: BallState[] = [
      createBall(0, 'cue', headX - 0.3, 0, R),
      createBall(1, 'solid', headX - 0.05, 0.1, R),
      createBall(8, 'eight', 0.5, 0.2, R), // 8-ball is not a legal target on open table
    ];
    const legalKitchenState = rulesAllInKitchen.evaluateShot(
      makeShotLog({
        firstBallHitId: 1,
        cushionHitBallIds: [1],
        cushionHitAfterContactBallIds: [1],
        pocketedBalls: [],
      }),
      allBehindKitchen,
      { ballsBeforeShot: allBehindKitchen }
    );
    expect(legalKitchenState.lastFoul).toBe('none');
    expect(legalKitchenState.ballInHand).toBe('none');
  });

  it('17. integrates cleanly with BilliardPhysicsEngine on a real simulated break and straight-in 8-ball win', () => {
    const rules = new Chinese8BallRules(CHINESE_8_BALL_TABLE);
    const engine = new BilliardPhysicsEngine(CHINESE_8_BALL_TABLE);
    const { balls } = rules.resetMatch(1, createSeededRng(99));

    engine.setBalls(balls);
    engine.strikeCueBall({
      aimAngle: 0,
      cueSpeed: 6.5,
      tipOffset: { a: 0, b: 0 },
    });
    const breakLog = engine.simulateUntilRest(20);
    const afterBreakState = rules.evaluateShot(breakLog, engine.getBalls());

    // Strong center break should be a legal break (not break-foul-choice) and stay open
    expect(afterBreakState.tableOpen).toBe(true);
    expect(afterBreakState.phase).not.toBe('break-foul-choice');

    // End-to-end straight-in 8-ball shot into top-right pocket
    const winRules = new Chinese8BallRules(CHINESE_8_BALL_TABLE);
    setupPlayerOneOnEight(winRules);
    winRules.setCalledPocket('top-right');

    const R = CHINESE_8_BALL_TABLE.ballRadius;
    const corner = engine.geometry.pockets.find((p) => p.id === 'top-right')!;
    const dx = corner.mouthCenter.x - 0.9;
    const dy = corner.mouthCenter.y - 0.3;
    const aimAngle = Math.atan2(dy, dx);
    const dirX = Math.cos(aimAngle);
    const dirY = Math.sin(aimAngle);

    const endBalls = [
      createBall(0, 'cue', 0.9 - dirX * 0.25, 0.3 - dirY * 0.25, R),
      createBall(8, 'eight', 0.9, 0.3, R),
      createBall(9, 'stripe', -0.8, -0.3, R),
    ];
    engine.setBalls(endBalls);
    engine.strikeCueBall({
      aimAngle,
      cueSpeed: 2.2,
      tipOffset: { a: 0, b: 0 },
    });
    const winLog = engine.simulateUntilRest(10);
    const finalState = winRules.evaluateShot(winLog, engine.getBalls(), {
      ballsBeforeShot: endBalls,
    });

    expect(finalState.phase).toBe('game-over');
    expect(finalState.winner).toBe(1);
    expect(finalState.lastFoul).toBe('none');
  });

  it('18. keeps table open when an open-table legal shot pockets both solid and stripe in the same shot', () => {
    const rules = new Chinese8BallRules(CHINESE_8_BALL_TABLE);
    const afterBreak = setupOpenTablePlaying(rules);
    const afterDualPot = makePocketed(afterBreak, [2, 9]);

    const state = rules.evaluateShot(
      makeShotLog({
        firstBallHitId: 2,
        cushionHitBallIds: [0],
        cushionHitAfterContactBallIds: [0],
        pocketedBalls: [
          { ballId: 2, pocketId: 'top-right', time: 0.45 },
          { ballId: 9, pocketId: 'bottom-right', time: 0.55 },
        ],
      }),
      afterDualPot
    );

    expect(state.phase).toBe('playing');
    expect(state.lastFoul).toBe('none');
    expect(state.tableOpen).toBe(true);
    expect(state.playerGroups).toEqual({ 1: null, 2: null });
    expect(state.currentPlayer).toBe(1);
    expect(state.ballInHand).toBe('none');

    // Subsequent shot pocketing only a stripe now locks Player 1 to stripe
    const afterStripeOnly = makePocketed(afterDualPot, [10]);
    const lockedState = rules.evaluateShot(
      makeShotLog({
        firstBallHitId: 10,
        cushionHitBallIds: [],
        cushionHitAfterContactBallIds: [],
        pocketedBalls: [{ ballId: 10, pocketId: 'top-mid', time: 0.4 }],
      }),
      afterStripeOnly
    );
    expect(lockedState.tableOpen).toBe(false);
    expect(lockedState.playerGroups).toEqual({ 1: 'stripe', 2: 'solid' });
    expect(lockedState.currentPlayer).toBe(1);
  });

  it('19. enters break-foul-choice on illegal break + cue scratch and awards kitchen BIH if accepted', () => {
    const rules = new Chinese8BallRules(CHINESE_8_BALL_TABLE);
    const { balls } = rules.resetMatch(1, createSeededRng(202));
    const afterScratch = makePocketed(balls, [0]);

    // Only 2 object balls hit cushions (< 4), no object ball pocketed, AND cue ball scratched
    const foulState = rules.evaluateShot(
      makeShotLog({
        firstBallHitId: 1,
        cushionHitBallIds: [0, 1, 9],
        cushionHitAfterContactBallIds: [0, 1, 9],
        pocketedBalls: [{ ballId: 0, pocketId: 'bottom-left', time: 0.85 }],
      }),
      afterScratch
    );

    expect(foulState.phase).toBe('break-foul-choice');
    expect(foulState.currentPlayer).toBe(2);
    expect(foulState.lastFoul).toBe('illegal-break');
    expect(foulState.tableOpen).toBe(true);

    // Accepting the illegal break table with scratch grants behind-head-string BIH
    const accepted = rules.resolveBreakFoulChoice('accept');
    expect(accepted.action).toBe('continue');
    expect(accepted.state.phase).toBe('playing');
    expect(accepted.state.currentPlayer).toBe(2);
    expect(accepted.state.tableOpen).toBe(true);
    expect(accepted.state.ballInHand).toBe('behind-head-string');

    // Re-rack choice must clear the pending scratch flag so a later non-scratch illegal break gives 'none'
    const rulesRerack = new Chinese8BallRules(CHINESE_8_BALL_TABLE);
    const { balls: b2 } = rulesRerack.resetMatch(1, createSeededRng(203));
    rulesRerack.evaluateShot(
      makeShotLog({
        firstBallHitId: 1,
        cushionHitBallIds: [0, 1, 2],
        cushionHitAfterContactBallIds: [0, 1, 2],
        pocketedBalls: [{ ballId: 0, pocketId: 'top-left', time: 0.8 }],
      }),
      makePocketed(b2, [0])
    );
    const rerackRes = rulesRerack.resolveBreakFoulChoice('rerack-opponent');
    expect(rerackRes.action).toBe('rerack');
    expect(rerackRes.state.phase).toBe('break');
    expect(rerackRes.state.currentPlayer).toBe(2);

    // Subsequent clean illegal break (no scratch) accepted -> ballInHand must be 'none'
    const secondIllegal = rulesRerack.evaluateShot(
      makeShotLog({
        firstBallHitId: 1,
        cushionHitBallIds: [1, 2, 9],
        cushionHitAfterContactBallIds: [1, 2, 9],
        pocketedBalls: [],
      }),
      b2
    );
    expect(secondIllegal.phase).toBe('break-foul-choice');
    const acceptClean = rulesRerack.resolveBreakFoulChoice('accept');
    expect(acceptClean.state.ballInHand).toBe('none');
  });

  it('20. treats break pocketing ONLY the 8-ball with 3 object cushion hits (no scratch) as a valid break', () => {
    const rules = new Chinese8BallRules(CHINESE_8_BALL_TABLE);
    const { balls } = rules.resetMatch(1, createSeededRng(303));
    const afterBreakEightOnly = makePocketed(balls, [8]);

    // 8-ball counts as an object ball on the break, so even with only 3 object cushion hits it is valid
    const state = rules.evaluateShot(
      makeShotLog({
        firstBallHitId: 1,
        cushionHitBallIds: [1, 2, 9],
        cushionHitAfterContactBallIds: [1, 2, 9],
        pocketedBalls: [{ ballId: 8, pocketId: 'top-mid', time: 0.75 }],
      }),
      afterBreakEightOnly
    );

    expect(state.phase).toBe('break-eight-choice');
    expect(state.currentPlayer).toBe(1);
    expect(state.breakEightWithFoul).toBe(false);
    expect(state.lastFoul).toBe('none');
    expect(state.tableOpen).toBe(true);

    const resolved = rules.resolveBreakEightChoice('spot-and-continue');
    expect(resolved.action).toBe('spot-eight');
    expect(resolved.state.phase).toBe('playing');
    expect(resolved.state.currentPlayer).toBe(1);
    expect(resolved.state.ballInHand).toBe('none');
    expect(resolved.state.remainingByGroup.eightOnTable).toBe(true);
  });
});
