import { CHINESE_8_BALL_TABLE, type TableConfig } from '../config/tableConfig.js';
import { createChinese8BallRack } from '../physics/engine.js';
import type { BallState, PocketId, ShotEventLog } from '../physics/types.js';
import type {
  BreakEightChoice,
  BreakFoulChoice,
  EvaluateShotOptions,
  FoulKind,
  MatchStateSummary,
  PlayerId,
  RemainingBallsSummary,
  RuleEngine,
  TargetGroup,
} from './types.js';

const POCKET_LABELS: Record<PocketId, string> = {
  'bottom-left': '左下袋',
  'bottom-mid': '下中袋',
  'bottom-right': '右下袋',
  'top-left': '左上袋',
  'top-mid': '上中袋',
  'top-right': '右上袋',
};

function opponent(player: PlayerId): PlayerId {
  return player === 1 ? 2 : 1;
}

function groupOfBallId(ballId: number): TargetGroup | null {
  if (ballId >= 1 && ballId <= 7) {
    return 'solid';
  }
  if (ballId >= 9 && ballId <= 15) {
    return 'stripe';
  }
  return null;
}

function oppositeGroup(group: TargetGroup): TargetGroup {
  return group === 'solid' ? 'stripe' : 'solid';
}

function groupLabel(group: TargetGroup): string {
  return group === 'solid' ? '全色球 (1-7)' : '花色球 (9-15)';
}

function createFullRemainingSummary(): RemainingBallsSummary {
  return {
    solid: [1, 2, 3, 4, 5, 6, 7],
    stripe: [9, 10, 11, 12, 13, 14, 15],
    eightOnTable: true,
  };
}

function summarizeRemaining(balls: readonly BallState[]): RemainingBallsSummary {
  const solid: number[] = [];
  const stripe: number[] = [];
  let eightOnTable = false;

  for (const ball of balls) {
    if (ball.pocketed) {
      continue;
    }
    if (ball.id >= 1 && ball.id <= 7) {
      solid.push(ball.id);
    } else if (ball.id >= 9 && ball.id <= 15) {
      stripe.push(ball.id);
    } else if (ball.id === 8) {
      eightOnTable = true;
    }
  }

  solid.sort((a, b) => a - b);
  stripe.sort((a, b) => a - b);

  return { solid, stripe, eightOnTable };
}

function cloneState(state: MatchStateSummary): MatchStateSummary {
  return {
    ...state,
    playerGroups: {
      1: state.playerGroups[1],
      2: state.playerGroups[2],
    },
    remainingByGroup: {
      solid: [...state.remainingByGroup.solid],
      stripe: [...state.remainingByGroup.stripe],
      eightOnTable: state.remainingByGroup.eightOnTable,
    },
  };
}

function createInitialState(
  startingPlayer: PlayerId,
  remainingByGroup: RemainingBallsSummary
): MatchStateSummary {
  return {
    gameType: 'chinese-8ball',
    currentPlayer: startingPlayer,
    phase: 'break',
    tableOpen: true,
    playerGroups: { 1: null, 2: null },
    ballInHand: 'behind-head-string',
    requiresPocketCall: false,
    calledPocket: null,
    winner: null,
    lastFoul: 'none',
    lastFoulDetail: null,
    turnCount: 1,
    statusMessage: `玩家 ${startingPlayer} 开球：可在开球线后自由摆放白球`,
    remainingByGroup,
    breakEightWithFoul: false,
  };
}

export class Chinese8BallRules implements RuleEngine {
  readonly id = 'chinese-8ball' as const;
  readonly tableConfig: TableConfig;

  private state: MatchStateSummary;
  private breakScratchPending = false;

  constructor(tableConfig: TableConfig = CHINESE_8_BALL_TABLE) {
    this.tableConfig = tableConfig;
    this.state = createInitialState(1, createFullRemainingSummary());
  }

  createInitialRack(rng?: () => number): BallState[] {
    return createChinese8BallRack(this.tableConfig, { rng });
  }

  resetMatch(
    startingPlayer: PlayerId = 1,
    rng?: () => number
  ): {
    balls: BallState[];
    state: MatchStateSummary;
  } {
    const balls = this.createInitialRack(rng);
    this.breakScratchPending = false;
    this.state = createInitialState(startingPlayer, summarizeRemaining(balls));
    return {
      balls,
      state: this.getState(),
    };
  }

  getState(): MatchStateSummary {
    return cloneState(this.state);
  }

  validateCueBallPlacement(
    position: { x: number; y: number },
    balls: readonly BallState[]
  ): { valid: boolean; reason?: string } {
    if (!Number.isFinite(position.x) || !Number.isFinite(position.y)) {
      return { valid: false, reason: '白球位置坐标无效' };
    }

    const halfL = this.tableConfig.length * 0.5;
    const halfW = this.tableConfig.width * 0.5;
    const R = this.tableConfig.ballRadius;
    const boundEps = 1e-6;

    if (
      position.x < -halfL + R - boundEps ||
      position.x > halfL - R + boundEps ||
      position.y < -halfW + R - boundEps ||
      position.y > halfW - R + boundEps
    ) {
      return { valid: false, reason: '白球超出有效台面范围' };
    }

    if (
      this.state.ballInHand === 'behind-head-string' &&
      position.x > this.tableConfig.headStringX + 1e-6
    ) {
      return { valid: false, reason: '开球线后自由球必须摆放在开球线后方（含开球线）' };
    }

    const minDist = 2 * R - 1e-5;
    for (const ball of balls) {
      if (ball.pocketed || ball.id === 0) {
        continue;
      }
      const dist = Math.hypot(position.x - ball.position.x, position.y - ball.position.y);
      if (dist < minDist) {
        return { valid: false, reason: `白球与 ${ball.id} 号球重叠` };
      }
    }

    return { valid: true };
  }

  computeSpotPosition(balls: readonly BallState[]): { x: number; y: number } {
    const R = this.tableConfig.ballRadius;
    const halfL = this.tableConfig.length * 0.5;
    const minDist = 2 * R + 0.0005;
    const step = 0.001;
    const spotY = this.tableConfig.footSpot.y;
    const startX = this.tableConfig.footSpot.x;
    const maxX = halfL - R;
    const minX = -halfL + R;

    const isFree = (x: number, y: number): boolean => {
      for (const ball of balls) {
        if (ball.pocketed) {
          continue;
        }
        const dist = Math.hypot(x - ball.position.x, y - ball.position.y);
        if (dist < minDist) {
          return false;
        }
      }
      return true;
    };

    for (let x = startX; x <= maxX + 1e-9; x += step) {
      const candidateX = Math.min(x, maxX);
      if (isFree(candidateX, spotY)) {
        return { x: candidateX, y: spotY };
      }
      if (candidateX >= maxX) {
        break;
      }
    }

    for (let x = startX - step; x >= minX - 1e-9; x -= step) {
      const candidateX = Math.max(x, minX);
      if (isFree(candidateX, spotY)) {
        return { x: candidateX, y: spotY };
      }
      if (candidateX <= minX) {
        break;
      }
    }

    return { x: startX, y: spotY };
  }

  setCalledPocket(pocketId: PocketId | null): void {
    if (pocketId === null) {
      this.state.calledPocket = null;
      if (this.state.phase === 'playing' && this.state.requiresPocketCall) {
        this.state.statusMessage = `玩家 ${this.state.currentPlayer} 已清台，请指定黑 8 袋口`;
      }
      return;
    }

    if (!this.state.requiresPocketCall || this.state.phase !== 'playing') {
      return;
    }

    this.state.calledPocket = pocketId;
    this.state.statusMessage = `玩家 ${this.state.currentPlayer} 已指定黑 8 袋口：${POCKET_LABELS[pocketId]}`;
  }

  evaluateShot(
    shotLog: ShotEventLog,
    ballsAfterShot: readonly BallState[],
    options?: EvaluateShotOptions
  ): MatchStateSummary {
    this.state.remainingByGroup = summarizeRemaining(ballsAfterShot);

    if (
      this.state.phase === 'game-over' ||
      this.state.phase === 'break-foul-choice' ||
      this.state.phase === 'break-eight-choice'
    ) {
      return this.getState();
    }

    if (this.state.phase === 'break') {
      return this.evaluateBreakShot(shotLog);
    }

    return this.evaluatePlayingShot(shotLog, options);
  }

  resolveBreakFoulChoice(choice: BreakFoulChoice): {
    action: 'continue' | 'rerack';
    state: MatchStateSummary;
  } {
    if (this.state.phase !== 'break-foul-choice') {
      return { action: 'continue', state: this.getState() };
    }

    switch (choice) {
      case 'accept': {
        const grantKitchenBallInHand = this.breakScratchPending;
        this.breakScratchPending = false;
        this.state.phase = 'playing';
        this.state.tableOpen = true;
        this.state.ballInHand = grantKitchenBallInHand ? 'behind-head-string' : 'none';
        this.state.requiresPocketCall = false;
        this.state.calledPocket = null;
        this.state.lastFoul = 'none';
        this.state.lastFoulDetail = null;
        this.state.breakEightWithFoul = false;
        this.state.statusMessage = grantKitchenBallInHand
          ? `玩家 ${this.state.currentPlayer} 选择接受球形，获得开球线后自由球（开放球局）`
          : `玩家 ${this.state.currentPlayer} 选择接受球形，开始击球（开放球局）`;
        return { action: 'continue', state: this.getState() };
      }
      case 'rerack-opponent': {
        this.breakScratchPending = false;
        const breaker = this.state.currentPlayer;
        this.state = createInitialState(breaker, createFullRemainingSummary());
        this.state.statusMessage = `玩家 ${breaker} 选择由自己重新摆球开球：可在开球线后自由摆放白球`;
        return { action: 'rerack', state: this.getState() };
      }
      case 'rerack-self': {
        this.breakScratchPending = false;
        const originalBreaker = opponent(this.state.currentPlayer);
        this.state = createInitialState(originalBreaker, createFullRemainingSummary());
        this.state.statusMessage = `重新摆球，由原开球方玩家 ${originalBreaker} 重新开球：可在开球线后自由摆放白球`;
        return { action: 'rerack', state: this.getState() };
      }
    }
  }

  resolveBreakEightChoice(choice: BreakEightChoice): {
    action: 'spot-eight' | 'rerack';
    state: MatchStateSummary;
  } {
    if (this.state.phase !== 'break-eight-choice') {
      return { action: 'spot-eight', state: this.getState() };
    }

    switch (choice) {
      case 'spot-and-continue': {
        this.breakScratchPending = false;
        const withFoul = this.state.breakEightWithFoul;
        this.state.phase = 'playing';
        this.state.tableOpen = true;
        this.state.ballInHand = withFoul ? 'behind-head-string' : 'none';
        this.state.breakEightWithFoul = false;
        this.state.requiresPocketCall = false;
        this.state.calledPocket = null;
        this.state.lastFoul = 'none';
        this.state.lastFoulDetail = null;
        this.state.remainingByGroup.eightOnTable = true;
        this.state.statusMessage = withFoul
          ? `黑 8 已置回置球点，玩家 ${this.state.currentPlayer} 获得开球线后自由球（开放球局）`
          : `黑 8 已置回置球点，玩家 ${this.state.currentPlayer} 继续击球（开放球局）`;
        return { action: 'spot-eight', state: this.getState() };
      }
      case 'rerack': {
        this.breakScratchPending = false;
        const breaker = this.state.currentPlayer;
        this.state = createInitialState(breaker, createFullRemainingSummary());
        this.state.statusMessage = `重新摆球，玩家 ${breaker} 开球：可在开球线后自由摆放白球`;
        return { action: 'rerack', state: this.getState() };
      }
    }
  }

  private evaluateBreakShot(shotLog: ShotEventLog): MatchStateSummary {
    const shooter = this.state.currentPlayer;
    const opp = opponent(shooter);
    this.breakScratchPending = false;

    const cuePocketed = shotLog.pocketedBalls.some((p) => p.ballId === 0);
    const eightPocket = shotLog.pocketedBalls.find((p) => p.ballId === 8);
    const objectPockets = shotLog.pocketedBalls.filter(
      (p) => p.ballId !== 0 && p.ballId !== 8
    );

    const distinctObjectCushionHits = new Set(
      shotLog.cushionHitBallIds.filter((id) => id !== 0)
    ).size;
    // Per CBSA rules, the 8-ball is an object ball on the break.
    const isValidBreak =
      objectPockets.length > 0 ||
      eightPocket !== undefined ||
      distinctObjectCushionHits >= 4;

    this.state.tableOpen = true;
    this.state.playerGroups = { 1: null, 2: null };
    this.state.requiresPocketCall = false;
    this.state.calledPocket = null;
    this.state.turnCount += 1;

    // Case A1: 8-ball pocketed on break
    if (eightPocket !== undefined) {
      this.state.phase = 'break-eight-choice';
      this.state.ballInHand = 'none';

      if (!cuePocketed && isValidBreak) {
        this.state.currentPlayer = shooter;
        this.state.breakEightWithFoul = false;
        this.state.lastFoul = 'none';
        this.state.lastFoulDetail = null;
        this.state.statusMessage = `玩家 ${shooter} 开球黑 8 进袋！请选择：置回黑 8 并继续击球，或重新摆球开球`;
      } else {
        this.state.currentPlayer = opp;
        this.state.breakEightWithFoul = true;
        this.state.lastFoul = cuePocketed ? 'scratch' : 'illegal-break';
        this.state.lastFoulDetail = cuePocketed
          ? '开球黑 8 进袋同时白球洗袋，由对手决定置回黑 8（开球线后自由球）或重新开球'
          : '开球黑 8 进袋但未满足有效开球条件，由对手决定置回黑 8（开球线后自由球）或重新开球';
        this.state.statusMessage = `玩家 ${shooter} 开球黑 8 进袋并犯规！请玩家 ${opp} 选择：置回黑 8 并获开球线后自由球，或重新摆球开球`;
      }
      return this.getState();
    }

    // Case A2: Illegal break (no object ball pocketed and < 4 object balls hit cushions)
    // Must be checked BEFORE break scratch so the opponent keeps their right to demand a re-rack.
    // If cue ball also scratched, remember it so accepting the table awards behind-head-string BIH.
    if (!isValidBreak) {
      this.breakScratchPending = cuePocketed;
      this.state.currentPlayer = opp;
      this.state.phase = 'break-foul-choice';
      this.state.ballInHand = 'none';
      this.state.breakEightWithFoul = false;
      this.state.lastFoul = 'illegal-break';
      this.state.lastFoulDetail = cuePocketed
        ? '开球犯规（无目标球进袋且触库球不足 4 颗）并白球洗袋：接受球形可获开球线后自由球，或选择重新开球'
        : '开球犯规（无目标球进袋且触库球不足 4 颗）';
      this.state.statusMessage = cuePocketed
        ? `玩家 ${shooter} 开球违例并洗袋！请玩家 ${opp} 选择：接受球形（开球线后自由球）、自己重开或令对手重开`
        : `玩家 ${shooter} 开球违例！请玩家 ${opp} 选择：接受球形、自己重开或令对手重开`;
      return this.getState();
    }

    // Case A3: Cue ball scratched on a valid break (no 8-ball pocketed)
    if (cuePocketed) {
      this.state.currentPlayer = opp;
      this.state.phase = 'playing';
      this.state.ballInHand = 'behind-head-string';
      this.state.breakEightWithFoul = false;
      this.state.lastFoul = 'scratch';
      this.state.lastFoulDetail = '开球白球落袋（洗袋），对手获得开球线后自由球';
      this.state.statusMessage = `玩家 ${shooter} 开球洗袋！玩家 ${opp} 获得开球线后自由球（开放球局）`;
      return this.getState();
    }

    // Case A4: Valid break without scratch or 8-ball
    this.state.phase = 'playing';
    this.state.ballInHand = 'none';
    this.state.breakEightWithFoul = false;
    this.state.lastFoul = 'none';
    this.state.lastFoulDetail = null;

    if (objectPockets.length > 0) {
      this.state.currentPlayer = shooter;
      this.state.statusMessage = `玩家 ${shooter} 有效开球并进球！球局保持开放，玩家 ${shooter} 继续击球`;
    } else {
      this.state.currentPlayer = opp;
      this.state.statusMessage = `玩家 ${shooter} 有效开球，球局保持开放，轮到玩家 ${opp} 击球`;
    }

    return this.getState();
  }

  private evaluatePlayingShot(
    shotLog: ShotEventLog,
    options?: EvaluateShotOptions
  ): MatchStateSummary {
    const shooter = this.state.currentPlayer;
    const opp = opponent(shooter);
    const myGroup = this.state.playerGroups[shooter];
    const wasBehindHeadString = this.state.ballInHand === 'behind-head-string';
    const calledPocketForShot = this.state.calledPocket;

    const cuePocketed = shotLog.pocketedBalls.some((p) => p.ballId === 0);
    const eightPocket = shotLog.pocketedBalls.find((p) => p.ballId === 8);
    const objectPockets = shotLog.pocketedBalls.filter(
      (p) => p.ballId !== 0 && p.ballId !== 8
    );

    const preShotMyGroupCount = this.countPreShotRemainingForGroup(
      myGroup,
      objectPockets,
      options?.ballsBeforeShot
    );
    const onEightBeforeShot =
      !this.state.tableOpen && myGroup !== null && preShotMyGroupCount === 0;

    // 1. Kitchen shot check (behind-head-string ball-in-hand)
    const kitchenFoul = this.checkKitchenShotFoul(
      wasBehindHeadString,
      shotLog,
      options?.ballsBeforeShot,
      myGroup,
      onEightBeforeShot
    );

    // 2. First-ball contact legality
    const firstHit = shotLog.firstBallHitId;
    let noHitFoul = false;
    let wrongFirstBallFoul = false;
    let wrongFirstBallDetail = '';

    if (firstHit === null) {
      noHitFoul = true;
    } else if (this.state.tableOpen) {
      if (firstHit === 8) {
        wrongFirstBallFoul = true;
        wrongFirstBallDetail = '开放球局不得先撞击黑 8';
      }
    } else if (onEightBeforeShot) {
      if (firstHit !== 8) {
        wrongFirstBallFoul = true;
        wrongFirstBallDetail = '已清台，必须先击打黑 8';
      }
    } else if (myGroup !== null && groupOfBallId(firstHit) !== myGroup) {
      wrongFirstBallFoul = true;
      wrongFirstBallDetail = `错撞首球：未先击中己方${groupLabel(myGroup)}`;
    }

    // 3. Post-contact cushion / pocket rule
    const anyObjectOrEightPocketed =
      objectPockets.length > 0 || eightPocket !== undefined;
    const noCushionFoul =
      firstHit !== null &&
      !anyObjectOrEightPocketed &&
      shotLog.cushionHitAfterContactBallIds.length === 0;

    // 4. Combine fouls by priority
    let foulKind: FoulKind = 'none';
    let foulDetail: string | null = null;

    if (cuePocketed) {
      foulKind = 'scratch';
      foulDetail = '白球落袋（洗袋）';
    } else if (noHitFoul) {
      foulKind = 'no-hit';
      foulDetail = '空杆：白球未击中任何目标球';
    } else if (wrongFirstBallFoul) {
      foulKind = 'wrong-first-ball';
      foulDetail = wrongFirstBallDetail;
    } else if (kitchenFoul) {
      foulKind = 'kitchen-shot-foul';
      foulDetail = '开球线后自由球违例：未先击打线外目标球';
    } else if (noCushionFoul) {
      foulKind = 'no-cushion';
      foulDetail = '撞击目标球后无球落袋且无球碰库';
    }

    this.state.turnCount += 1;
    this.state.breakEightWithFoul = false;
    this.breakScratchPending = false;

    // 5. 8-ball pocketed during playing phase
    if (eightPocket !== undefined) {
      this.state.ballInHand = 'none';
      this.state.requiresPocketCall = false;
      this.state.calledPocket = null;
      this.state.phase = 'game-over';

      if (!onEightBeforeShot) {
        this.state.winner = opp;
        this.state.lastFoul = 'early-eight';
        this.state.lastFoulDetail = '提前打进黑 8，直接判负！';
        this.state.statusMessage = `玩家 ${shooter} 提前打进黑 8，直接判负！玩家 ${opp} 获胜！`;
      } else if (foulKind !== 'none') {
        this.state.winner = opp;
        this.state.lastFoul = 'eight-foul';
        this.state.lastFoulDetail = '击打黑 8 进袋同时犯规，直接判负！';
        this.state.statusMessage = `玩家 ${shooter} 击打黑 8 进袋同时犯规（${foulDetail}），玩家 ${opp} 获胜！`;
      } else if (
        calledPocketForShot === null ||
        eightPocket.pocketId !== calledPocketForShot
      ) {
        this.state.winner = opp;
        this.state.lastFoul = 'eight-wrong-pocket';
        this.state.lastFoulDetail = '黑 8 未进入指定袋口，直接判负！';
        this.state.statusMessage =
          calledPocketForShot === null
            ? `玩家 ${shooter} 未指定袋口打进黑 8，直接判负！玩家 ${opp} 获胜！`
            : `玩家 ${shooter} 黑 8 未进入指定袋口，直接判负！玩家 ${opp} 获胜！`;
      } else {
        this.state.winner = shooter;
        this.state.lastFoul = 'none';
        this.state.lastFoulDetail = null;
        this.state.statusMessage = `玩家 ${shooter} 黑 8 合法进袋获胜！`;
      }

      return this.getState();
    }

    // 6. Standard shot without 8-ball pocketed
    this.state.ballInHand = 'none';
    this.state.calledPocket = null;

    let lockedGroupJustNow: TargetGroup | null = null;
    let keptOpenDualGroupPocket = false;

    if (foulKind !== 'none') {
      this.state.currentPlayer = opp;
      this.state.ballInHand = 'anywhere';
      this.state.lastFoul = foulKind;
      this.state.lastFoulDetail = foulDetail;
    } else {
      this.state.lastFoul = 'none';
      this.state.lastFoulDetail = null;

      if (this.state.tableOpen) {
        if (objectPockets.length > 0) {
          const distinctGroups = new Set<TargetGroup>();
          for (const pocketed of objectPockets) {
            const g = groupOfBallId(pocketed.ballId);
            if (g !== null) {
              distinctGroups.add(g);
            }
          }
          // Per CBSA rules, legally pocketing balls from BOTH groups on an open table
          // keeps the table OPEN and the shooter continues.
          if (distinctGroups.size === 1) {
            const [assignedGroup] = distinctGroups;
            this.state.tableOpen = false;
            this.state.playerGroups = {
              1: shooter === 1 ? assignedGroup : oppositeGroup(assignedGroup),
              2: shooter === 2 ? assignedGroup : oppositeGroup(assignedGroup),
            };
            lockedGroupJustNow = assignedGroup;
          } else if (distinctGroups.size > 1) {
            keptOpenDualGroupPocket = true;
          }
          this.state.currentPlayer = shooter;
        } else {
          this.state.currentPlayer = opp;
        }
      } else {
        const pocketedOwn =
          myGroup !== null &&
          objectPockets.some((p) => groupOfBallId(p.ballId) === myGroup);
        this.state.currentPlayer = pocketedOwn ? shooter : opp;
      }
    }

    // 7. Recompute 8-ball pocket-call requirement for the upcoming player
    const nextPlayer = this.state.currentPlayer;
    const nextGroup = this.state.playerGroups[nextPlayer];
    const nextRemainingCount =
      nextGroup === 'solid'
        ? this.state.remainingByGroup.solid.length
        : nextGroup === 'stripe'
          ? this.state.remainingByGroup.stripe.length
          : -1;

    this.state.requiresPocketCall =
      !this.state.tableOpen && nextGroup !== null && nextRemainingCount === 0;
    this.state.calledPocket = null;

    // 8. Build Chinese status message
    if (foulKind !== 'none') {
      this.state.statusMessage = `玩家 ${shooter} 犯规（${foulDetail}）！玩家 ${nextPlayer} 获得全场自由球${
        this.state.requiresPocketCall ? '，请指定黑 8 袋口' : ''
      }`;
    } else if (lockedGroupJustNow !== null) {
      this.state.statusMessage = `玩家 ${shooter} 锁定${groupLabel(lockedGroupJustNow)}并继续击球${
        this.state.requiresPocketCall ? '（已清台，请指定黑 8 袋口）' : ''
      }`;
    } else if (keptOpenDualGroupPocket) {
      this.state.statusMessage = `玩家 ${shooter} 同时打进全色与花色球，球局保持开放，玩家 ${shooter} 继续击球`;
    } else if (nextPlayer === shooter) {
      this.state.statusMessage = `玩家 ${shooter} 进球继续击球${
        this.state.requiresPocketCall ? '（已清台，请指定黑 8 袋口）' : ''
      }`;
    } else if (this.state.tableOpen) {
      this.state.statusMessage = `轮到玩家 ${nextPlayer} 击球（开放球局）`;
    } else if (this.state.requiresPocketCall) {
      this.state.statusMessage = `轮到玩家 ${nextPlayer} 击球（已清台，请指定黑 8 袋口）`;
    } else {
      this.state.statusMessage = `轮到玩家 ${nextPlayer} 击球（${groupLabel(nextGroup!)}）`;
    }

    return this.getState();
  }

  private countPreShotRemainingForGroup(
    group: TargetGroup | null,
    objectPockets: ReadonlyArray<{ ballId: number }>,
    ballsBeforeShot?: readonly BallState[]
  ): number {
    if (group === null) {
      return -1;
    }

    if (ballsBeforeShot !== undefined) {
      let count = 0;
      for (const ball of ballsBeforeShot) {
        if (!ball.pocketed && groupOfBallId(ball.id) === group) {
          count += 1;
        }
      }
      return count;
    }

    const ids = new Set<number>(
      group === 'solid'
        ? this.state.remainingByGroup.solid
        : this.state.remainingByGroup.stripe
    );
    for (const pocketed of objectPockets) {
      if (groupOfBallId(pocketed.ballId) === group) {
        ids.add(pocketed.ballId);
      }
    }
    return ids.size;
  }

  private checkKitchenShotFoul(
    wasBehindHeadString: boolean,
    shotLog: ShotEventLog,
    ballsBeforeShot: readonly BallState[] | undefined,
    myGroup: TargetGroup | null,
    onEightBeforeShot: boolean
  ): boolean {
    if (
      !wasBehindHeadString ||
      ballsBeforeShot === undefined ||
      shotLog.firstBallHitId === null
    ) {
      return false;
    }

    const headStringX = this.tableConfig.headStringX;
    const isLegalTarget = (ballId: number): boolean => {
      if (ballId === 0) {
        return false;
      }
      if (this.state.tableOpen) {
        return ballId !== 8;
      }
      if (onEightBeforeShot) {
        return ballId === 8;
      }
      return myGroup !== null && groupOfBallId(ballId) === myGroup;
    };

    const hasLegalTargetOutsideKitchen = ballsBeforeShot.some(
      (b) =>
        !b.pocketed &&
        isLegalTarget(b.id) &&
        b.position.x > headStringX + 1e-5
    );
    if (!hasLegalTargetOutsideKitchen) {
      return false;
    }

    const firstHitBall = ballsBeforeShot.find(
      (b) => !b.pocketed && b.id === shotLog.firstBallHitId
    );
    if (firstHitBall === undefined || firstHitBall.position.x > headStringX + 1e-5) {
      return false;
    }

    // If the cue ball kicked off a cushion outside the head string before striking the ball, it's legal
    for (const ev of shotLog.events) {
      if (ev.type === 'ball-ball' && (ev.ballA === 0 || ev.ballB === 0)) {
        break;
      }
      if (
        (ev.type === 'ball-cushion' || ev.type === 'ball-jaw') &&
        ev.ballId === 0 &&
        ev.contactPoint.x > headStringX + 1e-5
      ) {
        return false;
      }
    }

    return true;
  }
}
