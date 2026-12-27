import type { TableConfig } from '../config/tableConfig.js';
import type { BallState, PocketId, ShotEventLog } from '../physics/types.js';

export type PlayerId = 1 | 2;

export type TargetGroup = 'solid' | 'stripe';

export type BallInHandMode = 'none' | 'behind-head-string' | 'anywhere';

export type MatchPhase =
  | 'break'
  | 'break-foul-choice'
  | 'break-eight-choice'
  | 'playing'
  | 'game-over';

export type FoulKind =
  | 'none'
  | 'scratch'
  | 'no-hit'
  | 'wrong-first-ball'
  | 'no-cushion'
  | 'illegal-break'
  | 'early-eight'
  | 'eight-wrong-pocket'
  | 'eight-foul'
  | 'kitchen-shot-foul';

export interface RemainingBallsSummary {
  solid: number[];
  stripe: number[];
  eightOnTable: boolean;
}

export interface MatchStateSummary {
  gameType: 'chinese-8ball' | 'snooker';
  currentPlayer: PlayerId;
  phase: MatchPhase;
  tableOpen: boolean;
  playerGroups: Record<PlayerId, TargetGroup | null>;
  ballInHand: BallInHandMode;
  requiresPocketCall: boolean;
  calledPocket: PocketId | null;
  winner: PlayerId | null;
  lastFoul: FoulKind;
  lastFoulDetail: string | null;
  turnCount: number;
  statusMessage: string;
  remainingByGroup: RemainingBallsSummary;
  /** True when the 8-ball was pocketed on a break with a simultaneous foul (opponent decides) */
  breakEightWithFoul: boolean;
}

export interface EvaluateShotOptions {
  /** Cue ball position before the shot (used to verify behind-head-string break-scratch rules) */
  cueStartPos?: { x: number; y: number };
  /** Balls snapshot before the shot (for verifying whether any legal object ball was outside head string) */
  ballsBeforeShot?: readonly BallState[];
}

export type BreakFoulChoice = 'accept' | 'rerack-opponent' | 'rerack-self';
export type BreakEightChoice = 'spot-and-continue' | 'rerack';

/**
 * Pluggable rule-engine contract separating physics from game rules.
 * Phase 3 implements Chinese8BallRules; future phases can add SnookerRules
 * without modifying src/physics/.
 */
export interface RuleEngine {
  readonly id: 'chinese-8ball' | 'snooker';
  readonly tableConfig: TableConfig;

  resetMatch(startingPlayer?: PlayerId, rng?: () => number): {
    balls: BallState[];
    state: MatchStateSummary;
  };
  createInitialRack(rng?: () => number): BallState[];
  getState(): MatchStateSummary;
  validateCueBallPlacement(
    position: { x: number; y: number },
    balls: readonly BallState[]
  ): { valid: boolean; reason?: string };
  setCalledPocket(pocketId: PocketId | null): void;
  evaluateShot(
    shotLog: ShotEventLog,
    ballsAfterShot: readonly BallState[],
    options?: EvaluateShotOptions
  ): MatchStateSummary;
  resolveBreakFoulChoice(choice: BreakFoulChoice): {
    action: 'continue' | 'rerack';
    state: MatchStateSummary;
  };
  resolveBreakEightChoice(choice: BreakEightChoice): {
    action: 'spot-eight' | 'rerack';
    state: MatchStateSummary;
  };
  computeSpotPosition(balls: readonly BallState[]): { x: number; y: number };
}
