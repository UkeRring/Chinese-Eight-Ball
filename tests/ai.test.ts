import { describe, expect, it } from 'vitest';
import {
  AI_DIFFICULTY_PROFILES,
  computeAIShot,
  computeAIShotAsync,
  decideBreakEightForAI,
  decideBreakFoulForAI,
  type AIDecision,
  type AIDifficulty,
} from '../src/ai/billiardAI.js';
import { DEFAULT_PHYSICS_CONFIG } from '../src/config/physicsConfig.js';
import { CHINESE_8_BALL_TABLE } from '../src/config/tableConfig.js';
import {
  BilliardPhysicsEngine,
  buildTableGeometry,
  cloneBallState,
  createBall,
  evaluateCueConstraints,
  type BallState,
  type PocketId,
  type ShotEventLog,
} from '../src/physics/index.js';
import { Chinese8BallRules } from '../src/rules/chinese8Ball.js';
import type { MatchStateSummary } from '../src/rules/types.js';

const TABLE = CHINESE_8_BALL_TABLE;
const GEOMETRY = buildTableGeometry(TABLE);
const CONFIG = DEFAULT_PHYSICS_CONFIG;
const R = TABLE.ballRadius;

function makeSeededRng(seed = 123456): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function makePlayingState(overrides: Partial<MatchStateSummary> = {}): MatchStateSummary {
  return {
    gameType: 'chinese-8ball',
    currentPlayer: 1,
    phase: 'playing',
    tableOpen: true,
    playerGroups: { 1: null, 2: null },
    ballInHand: 'none',
    requiresPocketCall: false,
    calledPocket: null,
    winner: null,
    lastFoul: 'none',
    lastFoulDetail: null,
    turnCount: 2,
    statusMessage: '开放球局',
    remainingByGroup: {
      solid: [1, 2, 3],
      stripe: [9, 10, 11],
      eightOnTable: true,
    },
    breakEightWithFoul: false,
    ...overrides,
  };
}

function executeDecisionInRealEngine(
  balls: readonly BallState[],
  decision: AIDecision
): {
  log: ShotEventLog;
  ballsAfter: readonly BallState[];
  ballsBefore: BallState[];
} {
  const workBalls = balls.map(cloneBallState);
  if (decision.placement !== undefined) {
    const cue = workBalls.find((b) => b.id === 0);
    if (cue) {
      cue.pocketed = false;
      cue.pocketId = null;
      cue.position.x = decision.placement.x;
      cue.position.y = decision.placement.y;
      cue.position.z = R;
      cue.velocity = { x: 0, y: 0, z: 0 };
      cue.angularVelocity = { x: 0, y: 0, z: 0 };
      cue.motionMode = 'stationary';
    }
  }

  const ballsBefore = workBalls.map(cloneBallState);
  const engine = new BilliardPhysicsEngine(TABLE, CONFIG);
  engine.setBalls(workBalls);
  engine.strikeCueBall({
    aimAngle: decision.aimAngle,
    cueSpeed: decision.cueSpeed,
    tipOffset: decision.tipOffset,
    enforceConstraints: true,
    allowMiscue: true,
  });
  const log = engine.simulateUntilRest(20);
  return {
    log,
    ballsAfter: engine.getBalls(),
    ballsBefore,
  };
}

describe('Chinese 8-Ball AI Opponent (billiardAI)', () => {
  describe('1. Break Shot Decision', () => {
    it('returns a valid high-power break behind head string aimed at the rack and executes cleanly', () => {
      const rules = new Chinese8BallRules(TABLE);
      const { balls, state } = rules.resetMatch(1, makeSeededRng(42));
      const originalSnapshot = JSON.stringify(balls);

      const decision = computeAIShot(
        balls,
        state,
        TABLE,
        GEOMETRY,
        CONFIG,
        'pro',
        makeSeededRng(7)
      );

      // Must not mutate caller's balls
      expect(JSON.stringify(balls)).toBe(originalSnapshot);

      expect(decision.strategy).toBe('break');
      expect(decision.placement).toBeDefined();
      expect(decision.placement!.x).toBeLessThanOrEqual(TABLE.headStringX + 1e-6);
      expect(rules.validateCueBallPlacement(decision.placement!, balls).valid).toBe(true);
      expect(decision.powerNormalized).toBeGreaterThanOrEqual(0.85);
      expect(decision.powerNormalized).toBeLessThanOrEqual(1.0);
      expect(decision.cueSpeed).toBeCloseTo(
        decision.powerNormalized * CONFIG.maxCueSpeed,
        6
      );
      expect(decision.calledPocket).toBeUndefined();
      expect(decision.description.length).toBeGreaterThan(0);

      // Angle should aim tightly toward the footSpot / apex ball from placement
      const expectedAngle = Math.atan2(
        TABLE.footSpot.y - decision.placement!.y,
        TABLE.footSpot.x - decision.placement!.x
      );
      expect(Math.abs(decision.aimAngle - expectedAngle)).toBeLessThan(0.08);

      // Executing in real 480Hz engine should hit the rack and produce a valid break spread
      const { log, ballsAfter, ballsBefore } = executeDecisionInRealEngine(balls, decision);
      expect(log.firstBallHitId).not.toBeNull();
      expect(log.miscue).toBe(false);
      const nextState = rules.evaluateShot(log, ballsAfter, {
        cueStartPos: decision.placement,
        ballsBeforeShot: ballsBefore,
      });
      // Either legal open-table play, break-8 choice, or rare scratch — never illegal-break
      expect(nextState.lastFoul).not.toBe('illegal-break');
    });
  });

  describe('2. Open-Table Straight & Cut Potting Shots', () => {
    it('pro AI legally pots a straight-in shot in the real engine with zero scratch', () => {
      const balls: BallState[] = [
        createBall(0, 'cue', 0.1, 0.05, R),
        createBall(3, 'solid', 0.65, 0.325, R),
        createBall(8, 'eight', -0.4, -0.35, R),
        createBall(10, 'stripe', -0.6, 0.4, R),
      ];
      const state = makePlayingState({
        tableOpen: true,
        remainingByGroup: { solid: [3], stripe: [10], eightOnTable: true },
      });

      const decision = computeAIShot(
        balls,
        state,
        TABLE,
        GEOMETRY,
        CONFIG,
        'pro',
        makeSeededRng(101)
      );

      expect(decision.strategy).toBe('pot');
      expect(decision.targetBallId).toBe(3);
      expect(decision.targetPocketId).toBe('top-right');
      expect(decision.placement).toBeUndefined();
      expect(decision.calledPocket).toBeUndefined();

      const { log } = executeDecisionInRealEngine(balls, decision);
      expect(log.miscue).toBe(false);
      expect(log.firstBallHitId).toBe(3);
      expect(log.pocketedBalls.some((p) => p.ballId === 3 && p.pocketId === 'top-right')).toBe(
        true
      );
      expect(log.pocketedBalls.some((p) => p.ballId === 0)).toBe(false);
      expect(log.pocketedBalls.some((p) => p.ballId === 8)).toBe(false);
    });

    it('pro AI legally pots a ~35 deg cut shot in the real engine and avoids hitting 8-ball first on open table', () => {
      // Place 8-ball as a super-easy straight shot into bottom-right, and 5-ball as a ~35 deg cut shot into top-right.
      // Ball 12 is placed near the left end rail with a much steeper cut so ball 5 is the clear best legal cut shot.
      // On an open table, AI MUST ignore the 8-ball and pot the 5-ball instead!
      const balls: BallState[] = [
        createBall(0, 'cue', 0.0, 0.167, R),
        createBall(5, 'solid', 0.65, 0.2, R),
        createBall(8, 'eight', 0.55, -0.22, R),
        createBall(12, 'stripe', -0.95, 0.0, R),
      ];
      const state = makePlayingState({
        tableOpen: true,
        remainingByGroup: { solid: [5], stripe: [12], eightOnTable: true },
      });

      const decision = computeAIShot(
        balls,
        state,
        TABLE,
        GEOMETRY,
        CONFIG,
        'pro',
        makeSeededRng(202)
      );

      expect(decision.strategy).toBe('pot');
      expect(decision.targetBallId).toBe(5);
      expect(decision.targetPocketId).toBe('top-right');
      expect(decision.targetBallId).not.toBe(8);

      const { log } = executeDecisionInRealEngine(balls, decision);
      expect(log.miscue).toBe(false);
      expect(log.firstBallHitId).toBe(5);
      expect(
        log.pocketedBalls.some(
          (p) => p.ballId === 5 && p.pocketId === decision.targetPocketId
        )
      ).toBe(true);
      expect(log.pocketedBalls.some((p) => p.ballId === 0)).toBe(false);
      expect(log.pocketedBalls.some((p) => p.ballId === 8)).toBe(false);
    });

    it('pro AI uses draw spin to prevent scratching on a dead-straight pocket hanger', () => {
      // Cue ball, ball 3, and top-right pocket are dead collinear with ball 3 right near the mouth:
      // center-ball follow rolls straight in and scratches, so pro AI selects draw (b < 0) to pot cleanly!
      const pocket = GEOMETRY.pockets.find((p) => p.id === 'top-right')!;
      const dirX = Math.SQRT1_2;
      const dirY = Math.SQRT1_2;
      const targetPos = {
        x: pocket.mouthCenter.x - 0.07 * dirX,
        y: pocket.mouthCenter.y - 0.07 * dirY,
      };
      const cuePos = {
        x: targetPos.x - 0.55 * dirX,
        y: targetPos.y - 0.55 * dirY,
      };
      const balls: BallState[] = [
        createBall(0, 'cue', cuePos.x, cuePos.y, R),
        createBall(3, 'solid', targetPos.x, targetPos.y, R),
        createBall(8, 'eight', -0.7, -0.35, R),
      ];
      const state = makePlayingState({
        tableOpen: false,
        playerGroups: { 1: 'solid', 2: 'stripe' },
        remainingByGroup: { solid: [3], stripe: [9], eightOnTable: true },
      });

      const decision = computeAIShot(
        balls,
        state,
        TABLE,
        GEOMETRY,
        CONFIG,
        'pro',
        makeSeededRng(252)
      );

      expect(decision.strategy).toBe('pot');
      expect(decision.targetBallId).toBe(3);
      expect(decision.tipOffset.b).toBeLessThan(0);

      const { log } = executeDecisionInRealEngine(balls, decision);
      expect(log.firstBallHitId).toBe(3);
      expect(log.pocketedBalls.some((p) => p.ballId === 3 && p.pocketId === 'top-right')).toBe(
        true
      );
      expect(log.pocketedBalls.some((p) => p.ballId === 0)).toBe(false);
    });
  });

  describe('3. 8-Ball Stage (requiresPocketCall === true)', () => {
    it('pro AI nominates calledPocket and legally pots the 8-ball into that exact pocket to win via Chinese8BallRules', () => {
      // Drive Chinese8BallRules cleanly into the 8-ball stage for Player 1
      const rules = new Chinese8BallRules(TABLE);
      rules.resetMatch(1, makeSeededRng(9));

      // Step 1: Valid break (pocketing nothing, 4 object cushions -> turn passes to P2)
      rules.evaluateShot(
        {
          events: [],
          firstBallHitId: 1,
          cushionHitBallIds: [1, 2, 9, 10],
          cushionHitAfterContactBallIds: [1, 2, 9, 10],
          pocketedBalls: [],
          miscue: false,
          duration: 2.0,
        },
        [
          createBall(0, 'cue', -0.5, 0, R),
          createBall(1, 'solid', 0.4, 0.2, R),
          createBall(9, 'stripe', -0.4, -0.2, R),
          createBall(8, 'eight', 0.65, 0.32, R),
        ]
      );

      // Step 2: Player 2 pots solid #1 to lock solid AND clear solids (only 8 and stripe #9 remain!)
      // Wait: if P2 locks solid and clears all solids, P2 continues on 8-ball with requiresPocketCall = true!
      const postClearBalls: BallState[] = [
        createBall(0, 'cue', 0.15, 0.08, R),
        createBall(8, 'eight', 0.72, 0.36, R),
        createBall(9, 'stripe', -0.75, -0.32, R),
      ];
      const stateBeforeEight = rules.evaluateShot(
        {
          events: [],
          firstBallHitId: 1,
          cushionHitBallIds: [],
          cushionHitAfterContactBallIds: [],
          pocketedBalls: [{ ballId: 1, pocketId: 'top-right', time: 0.5 }],
          miscue: false,
          duration: 1.0,
        },
        postClearBalls
      );

      expect(stateBeforeEight.phase).toBe('playing');
      expect(stateBeforeEight.currentPlayer).toBe(2);
      expect(stateBeforeEight.requiresPocketCall).toBe(true);

      const decision = computeAIShot(
        postClearBalls,
        stateBeforeEight,
        TABLE,
        GEOMETRY,
        CONFIG,
        'pro',
        makeSeededRng(303)
      );

      expect(decision.strategy).toBe('pot');
      expect(decision.targetBallId).toBe(8);
      expect(decision.calledPocket).toBeDefined();
      expect(decision.calledPocket).toBe(decision.targetPocketId);

      // Nominate the AI's called pocket in Chinese8BallRules and execute in real engine
      rules.setCalledPocket(decision.calledPocket as PocketId);
      const { log, ballsAfter, ballsBefore } = executeDecisionInRealEngine(
        postClearBalls,
        decision
      );

      expect(log.firstBallHitId).toBe(8);
      expect(log.pocketedBalls.some((p) => p.ballId === 0)).toBe(false);
      expect(
        log.pocketedBalls.some((p) => p.ballId === 8 && p.pocketId === decision.calledPocket)
      ).toBe(true);

      const finalState = rules.evaluateShot(log, ballsAfter, {
        ballsBeforeShot: ballsBefore,
      });
      expect(finalState.phase).toBe('game-over');
      expect(finalState.winner).toBe(2);
      expect(finalState.lastFoul).toBe('none');
    });
  });

  describe('4. Ball-in-Hand Placement (anywhere & behind-head-string)', () => {
    it('returns valid non-overlapping placement for anywhere ball-in-hand (even after scratch) and pots cleanly', () => {
      const rules = new Chinese8BallRules(TABLE);
      rules.resetMatch(1, makeSeededRng(11));

      // Advance to playing phase with a foul so Player 1 gets anywhere ball-in-hand
      const dummyTableBalls = [
        createBall(0, 'cue', 0, 0, R),
        createBall(2, 'solid', 0.6, 0.25, R),
        createBall(11, 'stripe', -0.4, -0.2, R),
        createBall(8, 'eight', -0.2, 0.35, R),
      ];
      // Valid break -> P2's turn
      rules.evaluateShot(
        {
          events: [],
          firstBallHitId: 2,
          cushionHitBallIds: [2, 3, 11, 12],
          cushionHitAfterContactBallIds: [2, 3, 11, 12],
          pocketedBalls: [],
          miscue: false,
          duration: 1.5,
        },
        dummyTableBalls
      );
      // P2 scratches -> P1 gets 'anywhere' ball-in-hand
      const scratchedCue = createBall(0, 'cue', 0, 0, R);
      scratchedCue.pocketed = true;
      scratchedCue.pocketId = 'bottom-left';
      const ballsAfterScratch: BallState[] = [
        scratchedCue,
        createBall(2, 'solid', 0.6, 0.25, R),
        createBall(11, 'stripe', -0.4, -0.2, R),
        createBall(8, 'eight', -0.2, 0.35, R),
      ];
      const state = rules.evaluateShot(
        {
          events: [],
          firstBallHitId: null,
          cushionHitBallIds: [],
          cushionHitAfterContactBallIds: [],
          pocketedBalls: [{ ballId: 0, pocketId: 'bottom-left', time: 0.7 }],
          miscue: false,
          duration: 1.2,
        },
        ballsAfterScratch
      );

      expect(state.ballInHand).toBe('anywhere');

      const decision = computeAIShot(
        ballsAfterScratch,
        state,
        TABLE,
        GEOMETRY,
        CONFIG,
        'pro',
        makeSeededRng(404)
      );

      expect(decision.placement).toBeDefined();
      expect(rules.validateCueBallPlacement(decision.placement!, ballsAfterScratch).valid).toBe(
        true
      );
      expect(decision.strategy).toBe('pot');

      const { log, ballsAfter, ballsBefore } = executeDecisionInRealEngine(
        ballsAfterScratch,
        decision
      );
      expect(log.miscue).toBe(false);
      expect(log.pocketedBalls.some((p) => p.ballId === 0)).toBe(false);
      expect(
        log.pocketedBalls.some(
          (p) =>
            p.ballId === decision.targetBallId &&
            p.pocketId === decision.targetPocketId
        )
      ).toBe(true);

      const postShot = rules.evaluateShot(log, ballsAfter, {
        cueStartPos: decision.placement,
        ballsBeforeShot: ballsBefore,
      });
      expect(postShot.lastFoul).toBe('none');
      expect(postShot.currentPlayer).toBe(state.currentPlayer);
    });

    it('returns valid behind-head-string placement and targets outside-kitchen ball cleanly', () => {
      const rules = new Chinese8BallRules(TABLE);
      rules.resetMatch(1, makeSeededRng(15));

      // Break scratch -> P2 gets behind-head-string ball-in-hand on open table!
      const cueScratched = createBall(0, 'cue', 0, 0, R);
      cueScratched.pocketed = true;
      cueScratched.pocketId = 'top-left';
      const ballsAfterBreakScratch: BallState[] = [
        cueScratched,
        // Ball 1 is inside kitchen (must NOT be hit directly when outside ball exists!)
        createBall(1, 'solid', -0.95, 0.35, R),
        // Ball 4 is outside kitchen lined up cleanly toward top-right pocket
        createBall(4, 'solid', 0.45, 0.25, R),
        createBall(8, 'eight', 0.0, -0.35, R),
        createBall(11, 'stripe', 0.5, -0.25, R),
      ];
      const state = rules.evaluateShot(
        {
          events: [],
          firstBallHitId: 4,
          cushionHitBallIds: [1, 4, 8, 11],
          cushionHitAfterContactBallIds: [1, 4, 8, 11],
          pocketedBalls: [{ ballId: 0, pocketId: 'top-left', time: 0.9 }],
          miscue: false,
          duration: 1.8,
        },
        ballsAfterBreakScratch
      );

      expect(state.phase).toBe('playing');
      expect(state.ballInHand).toBe('behind-head-string');

      const decision = computeAIShot(
        ballsAfterBreakScratch,
        state,
        TABLE,
        GEOMETRY,
        CONFIG,
        'pro',
        makeSeededRng(505)
      );

      expect(decision.placement).toBeDefined();
      expect(decision.placement!.x).toBeLessThanOrEqual(TABLE.headStringX + 1e-6);
      expect(
        rules.validateCueBallPlacement(decision.placement!, ballsAfterBreakScratch).valid
      ).toBe(true);
      // Should choose an outside-kitchen target (4 or 11), NOT inside-kitchen ball 1
      expect(decision.targetBallId).not.toBe(1);
      expect(decision.strategy).toBe('pot');

      const { log, ballsAfter, ballsBefore } = executeDecisionInRealEngine(
        ballsAfterBreakScratch,
        decision
      );
      const nextState = rules.evaluateShot(log, ballsAfter, {
        cueStartPos: decision.placement,
        ballsBeforeShot: ballsBefore,
      });
      expect(nextState.lastFoul).toBe('none');
      expect(
        log.pocketedBalls.some(
          (p) =>
            p.ballId === decision.targetBallId &&
            p.pocketId === decision.targetPocketId
        )
      ).toBe(true);
    });
  });

  describe('5. Frozen-Rail Cue Ball Constraints', () => {
    it('respects evaluateCueConstraints when cue ball is frozen on a rail and does not request invalid low draw', () => {
      const halfL = TABLE.length * 0.5;
      // Cue ball frozen directly on left cushion aiming right across table
      const balls: BallState[] = [
        createBall(0, 'cue', -halfL + R, 0.0, R),
        createBall(2, 'solid', 0.45, 0.25, R),
        createBall(8, 'eight', -0.2, -0.45, R),
        createBall(10, 'stripe', -0.4, 0.45, R),
      ];
      const state = makePlayingState({
        tableOpen: false,
        playerGroups: { 1: 'solid', 2: 'stripe' },
        remainingByGroup: { solid: [2], stripe: [10], eightOnTable: true },
      });

      for (const diff of ['easy', 'medium', 'pro'] as const) {
        const decision = computeAIShot(
          balls,
          state,
          TABLE,
          GEOMETRY,
          CONFIG,
          diff,
          makeSeededRng(606)
        );

        const cueBall = balls[0];
        const constraints = evaluateCueConstraints(
          cueBall,
          balls,
          decision.aimAngle,
          decision.tipOffset,
          TABLE,
          GEOMETRY,
          CONFIG
        );

        // Verify rail actually obstructs horizontal low draw at this aim angle
        const lowDrawEval = constraints.evaluateTipPoint(0, -0.35);
        expect(lowDrawEval.playable).toBe(false);
        expect(constraints.obstructed).toBe(true);

        // AI's returned tipOffset MUST be physically playable and NOT invalid low draw
        expect(constraints.wasClamped).toBe(false);
        expect(constraints.wouldMiscue).toBe(false);
        expect(decision.tipOffset.b).toBeGreaterThanOrEqual(constraints.minPlayableB - 1e-3);
        expect(
          constraints.evaluateTipPoint(decision.tipOffset.a, decision.tipOffset.b).playable
        ).toBe(true);
      }
    });
  });

  describe('6. Snookered Position (1-Cushion Kick / Safe Fallback)', () => {
    it('executes a clean 1-cushion kick when opponent ball directly blocks the only legal ball', () => {
      // Cue at (-0.65, 0.15), opponent stripe #9 squarely blocks direct path to solid #1 at (0.15, 0.15)
      // Top-left cushion around x = -0.25 is unobstructed for a clean 1-cushion kick!
      const balls: BallState[] = [
        createBall(0, 'cue', -0.65, 0.15, R),
        createBall(9, 'stripe', -0.25, 0.15, R),
        createBall(10, 'stripe', -0.25, 0.15 + 2.2 * R, R),
        createBall(11, 'stripe', -0.25, 0.15 - 2.2 * R, R),
        createBall(1, 'solid', 0.15, 0.15, R),
        createBall(8, 'eight', 0.9, -0.4, R),
      ];
      const state = makePlayingState({
        tableOpen: false,
        playerGroups: { 1: 'solid', 2: 'stripe' },
        remainingByGroup: { solid: [1], stripe: [9, 10, 11], eightOnTable: true },
      });

      const decision = computeAIShot(
        balls,
        state,
        TABLE,
        GEOMETRY,
        CONFIG,
        'pro',
        makeSeededRng(707)
      );

      expect(Number.isFinite(decision.aimAngle)).toBe(true);
      expect(Number.isFinite(decision.powerNormalized)).toBe(true);
      expect(Number.isFinite(decision.cueSpeed)).toBe(true);
      expect(Number.isFinite(decision.tipOffset.a)).toBe(true);
      expect(Number.isFinite(decision.tipOffset.b)).toBe(true);
      expect(decision.strategy).toBe('kick');

      const { log } = executeDecisionInRealEngine(balls, decision);
      expect(log.firstBallHitId).toBe(1);
      expect(log.pocketedBalls.some((p) => p.ballId === 0)).toBe(false);
    });

    it('never crashes or returns NaN even in a tightly walled-in snooker cluster', () => {
      // Completely surround cue ball with opponent stripes in a tight ring
      const cx = -0.4;
      const cy = 0.0;
      const ringR = 2.15 * R;
      const balls: BallState[] = [createBall(0, 'cue', cx, cy, R)];
      for (let k = 0; k < 6; k += 1) {
        const theta = (k * Math.PI) / 3;
        balls.push(
          createBall(9 + k, 'stripe', cx + ringR * Math.cos(theta), cy + ringR * Math.sin(theta), R)
        );
      }
      balls.push(createBall(1, 'solid', 0.7, 0.2, R));
      balls.push(createBall(8, 'eight', 0.8, -0.3, R));

      const state = makePlayingState({
        tableOpen: false,
        playerGroups: { 1: 'solid', 2: 'stripe' },
        remainingByGroup: {
          solid: [1],
          stripe: [9, 10, 11, 12, 13, 14],
          eightOnTable: true,
        },
      });

      const decision = computeAIShot(
        balls,
        state,
        TABLE,
        GEOMETRY,
        CONFIG,
        'pro',
        makeSeededRng(808)
      );

      expect(Number.isFinite(decision.aimAngle)).toBe(true);
      expect(Number.isFinite(decision.powerNormalized)).toBe(true);
      expect(decision.powerNormalized).toBeGreaterThanOrEqual(0.08);
      expect(decision.powerNormalized).toBeLessThanOrEqual(1.0);
      expect(Number.isFinite(decision.cueSpeed)).toBe(true);
      expect(Number.isFinite(decision.tipOffset.a)).toBe(true);
      expect(Number.isFinite(decision.tipOffset.b)).toBe(true);
      expect(decision.description.length).toBeGreaterThan(0);
    });
  });

  describe('7. Difficulty Calibration & Break Foul / Break-8 Helpers', () => {
    it('defines calibrated easy, medium, and pro profiles with monotonic precision and features', () => {
      const easy = AI_DIFFICULTY_PROFILES.easy;
      const medium = AI_DIFFICULTY_PROFILES.medium;
      const pro = AI_DIFFICULTY_PROFILES.pro;

      expect(easy.label).toBe('新手 AI');
      expect(medium.label).toBe('进阶 AI');
      expect(pro.label).toBe('职业大师 AI');

      expect(easy.aimNoiseDeg).toBeGreaterThan(medium.aimNoiseDeg);
      expect(medium.aimNoiseDeg).toBeGreaterThan(pro.aimNoiseDeg);
      expect(easy.powerNoise).toBeGreaterThan(medium.powerNoise);
      expect(medium.powerNoise).toBeGreaterThan(pro.powerNoise);
      expect(easy.maxVerifiedCandidates).toBeLessThan(medium.maxVerifiedCandidates);
      expect(medium.maxVerifiedCandidates).toBeLessThan(pro.maxVerifiedCandidates);

      expect(easy.usesSpinControl).toBe(false);
      expect(medium.usesSpinControl).toBe(true);
      expect(pro.usesSpinControl).toBe(true);

      expect(easy.usesPositionEvaluation).toBe(false);
      expect(medium.usesPositionEvaluation).toBe(false);
      expect(pro.usesPositionEvaluation).toBe(true);
    });

    it('decideBreakFoulForAI and decideBreakEightForAI return valid, deterministic choices', () => {
      const validFoulChoices = new Set(['accept', 'rerack-opponent', 'rerack-self']);
      const validEightChoices = new Set(['spot-and-continue', 'rerack']);

      const foulState = makePlayingState({
        phase: 'break-foul-choice',
        lastFoul: 'illegal-break',
      });
      const cleanBreakEightState = makePlayingState({
        phase: 'break-eight-choice',
        breakEightWithFoul: false,
        lastFoul: 'none',
      });
      const scratchBreakEightState = makePlayingState({
        phase: 'break-eight-choice',
        breakEightWithFoul: true,
        lastFoul: 'scratch',
      });
      const illegalBreakEightState = makePlayingState({
        phase: 'break-eight-choice',
        breakEightWithFoul: true,
        lastFoul: 'illegal-break',
      });

      for (const diff of ['easy', 'medium', 'pro'] as AIDifficulty[]) {
        const foulChoice = decideBreakFoulForAI(foulState, diff);
        expect(validFoulChoices.has(foulChoice)).toBe(true);

        const cleanChoice = decideBreakEightForAI(cleanBreakEightState, diff);
        expect(validEightChoices.has(cleanChoice)).toBe(true);
        expect(cleanChoice).toBe('spot-and-continue');

        const scratchChoice = decideBreakEightForAI(scratchBreakEightState, diff);
        expect(validEightChoices.has(scratchChoice)).toBe(true);

        const illegalChoice = decideBreakEightForAI(illegalBreakEightState, diff);
        expect(validEightChoices.has(illegalChoice)).toBe(true);
        expect(illegalChoice).toBe('rerack');
      }

      expect(decideBreakFoulForAI(foulState, 'pro')).toBe('rerack-opponent');
      expect(decideBreakEightForAI(scratchBreakEightState, 'pro')).toBe('spot-and-continue');
    });

    it('easy AI avoids voluntary spin on unobstructed shots and pro AI stays snappy on a full 16-ball table', () => {
      // Unobstructed straight shot: easy AI keeps center tip (0, 0)
      const simpleBalls: BallState[] = [
        createBall(0, 'cue', 0.1, 0.05, R),
        createBall(3, 'solid', 0.65, 0.325, R),
        createBall(8, 'eight', -0.4, -0.35, R),
      ];
      const simpleState = makePlayingState({
        tableOpen: true,
        remainingByGroup: { solid: [3], stripe: [], eightOnTable: true },
      });
      const easyDecision = computeAIShot(
        simpleBalls,
        simpleState,
        TABLE,
        GEOMETRY,
        CONFIG,
        'easy',
        makeSeededRng(909)
      );
      expect(easyDecision.tipOffset.a).toBe(0);
      expect(easyDecision.tipOffset.b).toBe(0);

      // Full 16-ball scattered post-break table performance & immutability check
      const rules = new Chinese8BallRules(TABLE);
      const { balls: rackBalls, state: breakState } = rules.resetMatch(1, makeSeededRng(77));
      const breakDec = computeAIShot(
        rackBalls,
        breakState,
        TABLE,
        GEOMETRY,
        CONFIG,
        'pro',
        makeSeededRng(78)
      );
      const { log: breakLog, ballsAfter: afterBreak } = executeDecisionInRealEngine(
        rackBalls,
        breakDec
      );
      const postBreakState = rules.evaluateShot(breakLog, afterBreak);
      const activePostBreakState: MatchStateSummary =
        postBreakState.phase === 'playing'
          ? postBreakState
          : makePlayingState({
              tableOpen: true,
              ballInHand: 'none',
            });

      const snapshotBefore = JSON.stringify(afterBreak);
      const t0 = performance.now();
      const proDecision = computeAIShot(
        afterBreak,
        activePostBreakState,
        TABLE,
        GEOMETRY,
        CONFIG,
        'pro',
        makeSeededRng(79)
      );
      const elapsedMs = performance.now() - t0;

      expect(JSON.stringify(afterBreak)).toBe(snapshotBefore);
      expect(Number.isFinite(proDecision.aimAngle)).toBe(true);
      expect(proDecision.powerNormalized).toBeGreaterThanOrEqual(0.08);
      expect(proDecision.powerNormalized).toBeLessThanOrEqual(1.0);
      // Should be super snappy even on a crowded 16-ball table
      expect(elapsedMs).toBeLessThan(600);
    });

    it('medium AI avoids spurious post-noise fouls across multiple scattered open-shot seeds', async () => {
      // Create varied scattered-table layouts with nearby opponent balls and 8-ball hazards
      // where naive post-verification +-0.65 deg jitter would frequently cause wrong-first-ball,
      // scratch, no-hit, or early-8 fouls.
      const layouts: Array<{
        balls: BallState[];
        state: MatchStateSummary;
      }> = [
        // Layout 1: medium-distance cut with 8-ball near cue line and opponent ball nearby
        {
          balls: [
            createBall(0, 'cue', -0.45, -0.05, R),
            createBall(2, 'solid', 0.55, 0.22, R),
            createBall(8, 'eight', 0.42, 0.36, R),
            createBall(10, 'stripe', 0.48, 0.08, R),
            createBall(11, 'stripe', -0.75, 0.32, R),
          ],
          state: makePlayingState({
            tableOpen: false,
            playerGroups: { 1: 'solid', 2: 'stripe' },
            remainingByGroup: { solid: [2], stripe: [10, 11], eightOnTable: true },
          }),
        },
        // Layout 2: open-table scattered layout with multiple solids, stripes, and 8-ball
        {
          balls: [
            createBall(0, 'cue', -0.3, 0.12, R),
            createBall(1, 'solid', 0.4, 0.28, R),
            createBall(4, 'solid', 0.65, -0.22, R),
            createBall(9, 'stripe', 0.25, -0.3, R),
            createBall(12, 'stripe', 0.8, 0.15, R),
            createBall(8, 'eight', 0.15, 0.02, R),
          ],
          state: makePlayingState({
            tableOpen: true,
            remainingByGroup: { solid: [1, 4], stripe: [9, 12], eightOnTable: true },
          }),
        },
        // Layout 3: straight-ish pocket hanger where slight angle/speed jitter risks scratching
        {
          balls: [
            createBall(0, 'cue', 0.3, 0.15, R),
            createBall(3, 'solid', 0.88, 0.42, R),
            createBall(8, 'eight', -0.5, -0.25, R),
            createBall(13, 'stripe', -0.3, 0.35, R),
          ],
          state: makePlayingState({
            tableOpen: false,
            playerGroups: { 1: 'solid', 2: 'stripe' },
            remainingByGroup: { solid: [3], stripe: [13], eightOnTable: true },
          }),
        },
      ];

      // Also include 3 real post-break scattered 16-ball tables
      for (const rackSeed of [31, 52, 84]) {
        const breakRules = new Chinese8BallRules(TABLE);
        const { balls: rack, state: bState } = breakRules.resetMatch(1, makeSeededRng(rackSeed));
        const breakDec = computeAIShot(
          rack,
          bState,
          TABLE,
          GEOMETRY,
          CONFIG,
          'pro',
          makeSeededRng(rackSeed + 100)
        );
        const { log: bLog, ballsAfter } = executeDecisionInRealEngine(rack, breakDec);
        const afterBreakState = breakRules.evaluateShot(bLog, ballsAfter);
        const cue = ballsAfter.find((b) => b.id === 0);
        if (afterBreakState.phase === 'playing' && cue && !cue.pocketed && afterBreakState.ballInHand === 'none') {
          layouts.push({
            balls: ballsAfter.map(cloneBallState),
            state: afterBreakState,
          });
        }
      }

      expect(layouts.length).toBeGreaterThanOrEqual(4);

      const seeds = [1001, 2002, 3003, 4004, 5005];
      for (let idx = 0; idx < layouts.length; idx += 1) {
        const { balls, state } = layouts[idx];
        for (const seed of seeds) {
          const decision = computeAIShot(
            balls,
            state,
            TABLE,
            GEOMETRY,
            CONFIG,
            'medium',
            makeSeededRng(seed + idx * 37)
          );
          const { log, ballsBefore } = executeDecisionInRealEngine(balls, decision);

          // Never miscue, scratch, miss all balls, hit wrong ball first, or pocket early 8
          expect(log.miscue).toBe(false);
          expect(log.pocketedBalls.some((p) => p.ballId === 0)).toBe(false);
          expect(log.firstBallHitId).not.toBeNull();
          if (!state.requiresPocketCall) {
            expect(log.pocketedBalls.some((p) => p.ballId === 8)).toBe(false);
          }

          const myGroup = state.playerGroups[state.currentPlayer];
          if (state.tableOpen || myGroup === null) {
            expect(log.firstBallHitId).not.toBe(8);
          } else if (myGroup === 'solid') {
            expect(log.firstBallHitId).toBeGreaterThanOrEqual(1);
            expect(log.firstBallHitId).toBeLessThanOrEqual(7);
          } else {
            expect(log.firstBallHitId).toBeGreaterThanOrEqual(9);
            expect(log.firstBallHitId).toBeLessThanOrEqual(15);
          }

          // Post-contact cushion or pocket legality
          const anyObjPocketed = log.pocketedBalls.some((p) => p.ballId !== 0);
          expect(anyObjPocketed || log.cushionHitAfterContactBallIds.length > 0).toBe(true);
          expect(ballsBefore.length).toBe(balls.length);
        }
      }

      // Verify optional async wrapper returns an identical valid decision
      const asyncDecision = await computeAIShotAsync(
        layouts[0].balls,
        layouts[0].state,
        TABLE,
        GEOMETRY,
        CONFIG,
        'medium',
        makeSeededRng(9999)
      );
      expect(Number.isFinite(asyncDecision.aimAngle)).toBe(true);
      expect(asyncDecision.powerNormalized).toBeGreaterThan(0);
    });
  });
});
