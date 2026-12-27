import type { TableConfig } from '../config/tableConfig.js';
import type { BallState, PocketId, ShotEventLog } from '../physics/types.js';

export type PlayerId = 1 | 2;

export interface MatchStateSummary {
  gameType: 'chinese-8ball' | 'snooker';
  currentPlayer: PlayerId;
  phase: string;
  ballInHand: 'none' | 'behind-head-string' | 'anywhere';
  requiresPocketCall: boolean;
  calledPocket: PocketId | null;
  winner: PlayerId | null;
  statusMessage: string;
}

/**
 * Pluggable rule-engine contract separating physics from game rules.
 * Phase 3 implements Chinese8BallRules; future phases can add SnookerRules
 * without modifying src/physics/.
 */
export interface RuleEngine {
  readonly id: 'chinese-8ball' | 'snooker';
  readonly tableConfig: TableConfig;

  createInitialRack(): BallState[];
  getState(): MatchStateSummary;
  validateCueBallPlacement(
    position: { x: number; y: number },
    balls: readonly BallState[]
  ): { valid: boolean; reason?: string };
  setCalledPocket(pocketId: PocketId | null): void;
  evaluateShot(shotLog: ShotEventLog, ballsAfterShot: readonly BallState[]): MatchStateSummary;
}
