import { DEFAULT_PHYSICS_CONFIG, type PhysicsConfig } from '../config/physicsConfig.js';
import { CHINESE_8_BALL_TABLE, type TableConfig } from '../config/tableConfig.js';
import {
  checkBallPocketDrop,
  findEarliestCollision,
  resolveBallBallCollision,
  resolveBallCushionCollision,
  resolveRestingOverlaps,
  type ToiCandidate,
} from './collision.js';
import { computeCueStrike, evaluateCueConstraints } from './cuePhysics.js';
import {
  cloneQuat,
  cloneVec3,
  dotVec3,
  lengthXY,
  quatIdentity,
  subVec3,
  vec3,
} from './math.js';
import {
  advanceBallMotion,
  classifyMotionMode,
  computeBallKineticEnergy,
} from './motion.js';
import { buildTableGeometry } from './tableGeometry.js';
import type {
  BallGroup,
  BallState,
  CueConstraintResult,
  CueStrikeInput,
  CueStrikeOutcome,
  PocketId,
  ShotEvent,
  ShotEventLog,
  TableGeometry,
  TipOffsetNormalized,
} from './types.js';

export function createBall(
  id: number,
  group: BallGroup,
  x: number,
  y: number,
  radius: number
): BallState {
  return {
    id,
    group,
    position: vec3(x, y, radius),
    velocity: vec3(0, 0, 0),
    angularVelocity: vec3(0, 0, 0),
    orientation: quatIdentity(),
    pocketed: false,
    pocketId: null,
    motionMode: 'stationary',
  };
}

export function cloneBallState(ball: BallState): BallState {
  return {
    id: ball.id,
    group: ball.group,
    position: cloneVec3(ball.position),
    velocity: cloneVec3(ball.velocity),
    angularVelocity: cloneVec3(ball.angularVelocity),
    orientation: cloneQuat(ball.orientation),
    pocketed: ball.pocketed,
    pocketId: ball.pocketId,
    motionMode: ball.motionMode,
  };
}

export interface RackOptions {
  cueBallPos?: { x: number; y: number };
  /** Small initial gap between adjacent racked balls to avoid numerical overlap (m) */
  gap?: number;
  rng?: () => number;
}

/**
 * Generates a standard CBSA Chinese 8-Ball triangle rack:
 * - 8-ball in the center (row 3, middle)
 * - Two rear corners contain one solid (1..7) and one stripe (9..15)
 * - Cue ball placed behind the head string
 */
export function createChinese8BallRack(
  table: TableConfig = CHINESE_8_BALL_TABLE,
  options: RackOptions = {}
): BallState[] {
  const rng = options.rng ?? Math.random;
  const R = table.ballRadius;
  const gap = options.gap ?? 0.0002;
  const spacing = 2 * R + gap;
  const rowDx = spacing * (Math.sqrt(3) * 0.5);

  const solids = [1, 2, 3, 4, 5, 6, 7];
  const stripes = [9, 10, 11, 12, 13, 14, 15];

  const shuffle = <T,>(arr: T[]): T[] => {
    const out = [...arr];
    for (let i = out.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [out[i], out[j]] = [out[j], out[i]];
    }
    return out;
  };

  const shuffledSolids = shuffle(solids);
  const shuffledStripes = shuffle(stripes);

  const cornerA = shuffledSolids.pop()!;
  const cornerB = shuffledStripes.pop()!;
  const remaining = shuffle([...shuffledSolids, ...shuffledStripes]);

  // 15 slots arranged in 5 rows: row 0 (1), row 1 (2), row 2 (3), row 3 (4), row 4 (5)
  // Indices:
  //   row 0: 0
  //   row 1: 1, 2
  //   row 2: 3, 4 (center -> 8-ball), 5
  //   row 3: 6, 7, 8, 9
  //   row 4: 10 (rear corner 1), 11, 12, 13, 14 (rear corner 2)
  const swapCorners = rng() < 0.5;
  const slotIds = new Array<number>(15);
  slotIds[4] = 8;
  slotIds[10] = swapCorners ? cornerB : cornerA;
  slotIds[14] = swapCorners ? cornerA : cornerB;

  let remIdx = 0;
  for (let i = 0; i < 15; i++) {
    if (slotIds[i] === undefined) {
      slotIds[i] = remaining[remIdx++];
    }
  }

  const cuePos = options.cueBallPos ?? { x: table.headStringX, y: 0 };
  const balls: BallState[] = [createBall(0, 'cue', cuePos.x, cuePos.y, R)];

  let slot = 0;
  for (let row = 0; row < 5; row++) {
    const x = table.footSpot.x + row * rowDx;
    for (let col = 0; col <= row; col++) {
      const y = table.footSpot.y + (col - row * 0.5) * spacing;
      const id = slotIds[slot++];
      const group: BallGroup = id === 8 ? 'eight' : id < 8 ? 'solid' : 'stripe';
      balls.push(createBall(id, group, x, y, R));
    }
  }

  return balls;
}

export class BilliardPhysicsEngine {
  readonly table: TableConfig;
  readonly config: PhysicsConfig;
  readonly geometry: TableGeometry;

  private balls: BallState[] = [];
  private elapsedTime = 0;

  private activeShotEvents: ShotEvent[] = [];
  private shotStartTime = 0;
  private firstBallHitId: number | null = null;
  private cushionHitSet = new Set<number>();
  private cushionHitAfterContactSet = new Set<number>();
  private pocketedBalls: Array<{ ballId: number; pocketId: PocketId; time: number }> = [];
  private shotMiscue = false;
  private hasActiveShot = false;
  private eventListener: ((event: ShotEvent) => void) | null = null;

  constructor(
    table: TableConfig = CHINESE_8_BALL_TABLE,
    config: Partial<PhysicsConfig> = {}
  ) {
    this.table = table;
    this.config = { ...DEFAULT_PHYSICS_CONFIG, ...config };
    this.geometry = buildTableGeometry(this.table);
  }

  /** Registers an optional real-time listener fired immediately on each physics collision/strike event. */
  setEventListener(listener: ((event: ShotEvent) => void) | null): void {
    this.eventListener = listener;
  }

  private emitShotEvent(event: ShotEvent): void {
    this.activeShotEvents.push(event);
    if (this.eventListener) {
      this.eventListener(event);
    }
  }

  getTime(): number {
    return this.elapsedTime;
  }

  setBalls(balls: readonly BallState[]): void {
    const R = this.table.ballRadius;
    this.balls = balls.map((b) => {
      const copy = cloneBallState(b);
      if (!copy.pocketed) {
        copy.position.z = R;
        copy.velocity.z = 0;
        copy.motionMode = classifyMotionMode(copy, R, this.config);
      } else {
        copy.motionMode = 'stationary';
      }
      return copy;
    });
  }

  getBalls(): readonly BallState[] {
    return this.balls;
  }

  cloneBalls(): BallState[] {
    return this.balls.map(cloneBallState);
  }

  getBallById(id: number): BallState | undefined {
    return this.balls.find((b) => b.id === id);
  }

  getCueBall(): BallState | undefined {
    return this.getBallById(0);
  }

  isAtRest(): boolean {
    for (const ball of this.balls) {
      if (!ball.pocketed && ball.motionMode !== 'stationary') {
        return false;
      }
    }
    return true;
  }

  computeTotalKineticEnergy(): number {
    let total = 0;
    for (const ball of this.balls) {
      total += computeBallKineticEnergy(ball, this.table.ballMass, this.table.ballRadius);
    }
    return total;
  }

  evaluateCue(aimAngle: number, tipOffset: TipOffsetNormalized): CueConstraintResult {
    const cueBall = this.getCueBall();
    if (!cueBall || cueBall.pocketed) {
      throw new Error('Cue ball is missing or pocketed.');
    }
    return evaluateCueConstraints(
      cueBall,
      this.balls,
      aimAngle,
      tipOffset,
      this.table,
      this.geometry,
      this.config
    );
  }

  strikeCueBall(input: CueStrikeInput): CueStrikeOutcome {
    const cueBall = this.getCueBall();
    if (!cueBall || cueBall.pocketed) {
      throw new Error('Cannot strike cue ball: cue ball is missing or pocketed.');
    }

    const outcome = computeCueStrike(
      cueBall,
      this.balls,
      input,
      this.table,
      this.geometry,
      this.config
    );

    cueBall.velocity = cloneVec3(outcome.initialVelocity);
    cueBall.angularVelocity = cloneVec3(outcome.initialAngularVelocity);
    cueBall.motionMode = classifyMotionMode(cueBall, this.table.ballRadius, this.config);

    this.resetShotLog();
    this.hasActiveShot = true;
    this.shotStartTime = this.elapsedTime;
    this.shotMiscue = outcome.miscue;
    this.emitShotEvent({
      type: 'cue-strike',
      time: this.elapsedTime,
      cueBallId: cueBall.id,
      miscue: outcome.miscue,
      elevationDeg: outcome.elevationDeg,
      appliedTipOffset: { ...outcome.appliedTipOffset },
      initialSpeed: lengthXY(cueBall.velocity),
    });

    return outcome;
  }

  getCurrentShotLog(): ShotEventLog | null {
    if (!this.hasActiveShot) {
      return null;
    }
    return {
      events: [...this.activeShotEvents],
      firstBallHitId: this.firstBallHitId,
      cushionHitBallIds: Array.from(this.cushionHitSet),
      cushionHitAfterContactBallIds: Array.from(this.cushionHitAfterContactSet),
      pocketedBalls: this.pocketedBalls.map((p) => ({ ...p })),
      miscue: this.shotMiscue,
      duration: Math.max(0, this.elapsedTime - this.shotStartTime),
    };
  }

  step(dt: number): void {
    if (dt <= 0) {
      return;
    }

    const maxSubDt = 1 / this.config.substepFrequency;
    let remaining = dt;

    while (remaining > 1e-12) {
      const subDt = Math.min(remaining, maxSubDt);
      this.stepSubstep(subDt);
      remaining -= subDt;
    }
  }

  simulateUntilRest(
    maxDurationSec = 30,
    onFrame?: (elapsedInShot: number, balls: readonly BallState[]) => void,
    sampleDt = 1 / 120
  ): ShotEventLog {
    if (!this.hasActiveShot) {
      this.resetShotLog();
      this.hasActiveShot = true;
      this.shotStartTime = this.elapsedTime;
    }

    let simulated = 0;
    const stepSize = Math.max(1 / this.config.substepFrequency, sampleDt);

    if (onFrame) {
      onFrame(0, this.balls);
    }

    while (simulated < maxDurationSec && !this.isAtRest()) {
      const dt = Math.min(stepSize, maxDurationSec - simulated);
      this.step(dt);
      simulated += dt;
      if (onFrame) {
        onFrame(simulated, this.balls);
      }
    }

    return this.getCurrentShotLog()!;
  }

  private resetShotLog(): void {
    this.activeShotEvents = [];
    this.firstBallHitId = null;
    this.cushionHitSet.clear();
    this.cushionHitAfterContactSet.clear();
    this.pocketedBalls = [];
    this.shotMiscue = false;
  }

  private resolveToiCandidate(candidate: ToiCandidate): void {
    const R = this.table.ballRadius;
    const m = this.table.ballMass;

    if (candidate.kind === 'ball-ball') {
      const ballA = this.balls[candidate.indexA];
      const ballB = this.balls[candidate.indexB];
      if (!ballA.pocketed && !ballB.pocketed) {
        const hit = resolveBallBallCollision(ballA, ballB, m, R, this.config);
        if (hit) {
          ballA.motionMode = classifyMotionMode(ballA, R, this.config);
          ballB.motionMode = classifyMotionMode(ballB, R, this.config);
          this.recordBallBallEvent(ballA.id, ballB.id, hit.impactSpeed, hit.contactPoint);
        }
      }
      return;
    }

    if (candidate.kind === 'ball-cushion') {
      const ball = this.balls[candidate.ballIndex];
      if (!ball.pocketed) {
        const cushion = candidate.cushion;
        const dist = dotVec3(subVec3(ball.position, cushion.start), cushion.normal);
        const penetration = Math.max(0, R - dist);
        const hit = resolveBallCushionCollision(
          ball,
          cushion.normal,
          penetration,
          m,
          R,
          this.config,
          this.table.cushionNoseHeight
        );
        if (hit) {
          ball.motionMode = classifyMotionMode(ball, R, this.config);
          this.recordCushionEvent(ball.id, cushion.id, hit.impactSpeed, hit.contactPoint);
        }
      }
      return;
    }

    const ball = this.balls[candidate.ballIndex];
    if (!ball.pocketed) {
      const jaw = candidate.jaw;
      const dp = subVec3(ball.position, jaw.center);
      const dist = lengthXY(dp);
      if (dist > 1e-9) {
        const normal = vec3(dp.x / dist, dp.y / dist, 0);
        const penetration = Math.max(0, R + jaw.radius - dist);
        const hit = resolveBallCushionCollision(
          ball,
          normal,
          penetration,
          m,
          R,
          this.config,
          this.table.cushionNoseHeight
        );
        if (hit) {
          ball.motionMode = classifyMotionMode(ball, R, this.config);
          this.recordJawEvent(ball.id, jaw.pocketId, hit.impactSpeed, hit.contactPoint);
        }
      }
    }
  }

  /**
   * Resolves any currently overlapping and closing contacts after a bounded fallback micro-slice,
   * ensuring strict energy dissipation and zero tunneling even if TOI iterations saturate.
   */
  private resolveActiveClosingContacts(): void {
    const R = this.table.ballRadius;
    const m = this.table.ballMass;
    const twoRSq = (2 * R + 1e-7) * (2 * R + 1e-7);
    const nBalls = this.balls.length;

    for (let i = 0; i < nBalls; i++) {
      const ballA = this.balls[i];
      if (ballA.pocketed) continue;

      for (let j = i + 1; j < nBalls; j++) {
        const ballB = this.balls[j];
        if (ballB.pocketed) continue;
        const dx = ballB.position.x - ballA.position.x;
        const dy = ballB.position.y - ballA.position.y;
        if (dx * dx + dy * dy <= twoRSq) {
          const hit = resolveBallBallCollision(ballA, ballB, m, R, this.config);
          if (hit) {
            ballA.motionMode = classifyMotionMode(ballA, R, this.config);
            ballB.motionMode = classifyMotionMode(ballB, R, this.config);
            this.recordBallBallEvent(ballA.id, ballB.id, hit.impactSpeed, hit.contactPoint);
          }
        }
      }
    }

    const cushions = this.geometry.cushions;
    const jaws = this.geometry.jaws;
    for (let i = 0; i < nBalls; i++) {
      const ball = this.balls[i];
      if (ball.pocketed) continue;

      for (let cIdx = 0; cIdx < cushions.length; cIdx++) {
        const cushion = cushions[cIdx];
        const segX = cushion.end.x - cushion.start.x;
        const segY = cushion.end.y - cushion.start.y;
        const segLenSq = segX * segX + segY * segY;
        if (segLenSq <= 1e-18) continue;
        const proj =
          (ball.position.x - cushion.start.x) * segX +
          (ball.position.y - cushion.start.y) * segY;
        if (proj < 0 || proj > segLenSq) continue;

        const dist = dotVec3(subVec3(ball.position, cushion.start), cushion.normal);
        if (dist <= R + 1e-7 && dist >= -R * 0.5) {
          const hit = resolveBallCushionCollision(
            ball,
            cushion.normal,
            Math.max(0, R - dist),
            m,
            R,
            this.config,
            this.table.cushionNoseHeight
          );
          if (hit) {
            ball.motionMode = classifyMotionMode(ball, R, this.config);
            this.recordCushionEvent(ball.id, cushion.id, hit.impactSpeed, hit.contactPoint);
          }
        }
      }

      for (let jIdx = 0; jIdx < jaws.length; jIdx++) {
        const jaw = jaws[jIdx];
        const dp = subVec3(ball.position, jaw.center);
        const dist = lengthXY(dp);
        const rSum = R + jaw.radius;
        if (dist <= rSum + 1e-7 && dist > 1e-9) {
          const normal = vec3(dp.x / dist, dp.y / dist, 0);
          const hit = resolveBallCushionCollision(
            ball,
            normal,
            Math.max(0, rSum - dist),
            m,
            R,
            this.config,
            this.table.cushionNoseHeight
          );
          if (hit) {
            ball.motionMode = classifyMotionMode(ball, R, this.config);
            this.recordJawEvent(ball.id, jaw.pocketId, hit.impactSpeed, hit.contactPoint);
          }
        }
      }
    }
  }

  private stepSubstep(subDt: number): void {
    const R = this.table.ballRadius;
    let remDt = subDt;
    let iterations = 0;

    while (remDt > 1e-12 && iterations < this.config.maxToiIterationsPerSubstep) {
      iterations++;

      const candidate = findEarliestCollision(this.balls, this.geometry, R, remDt);
      const advanceDt = candidate ? Math.max(0, Math.min(candidate.toi, remDt)) : remDt;

      if (advanceDt > 0) {
        this.advanceAllBalls(advanceDt);
        this.elapsedTime += advanceDt;
      }

      if (!candidate) {
        remDt = 0;
        break;
      }

      this.resolveToiCandidate(candidate);

      remDt -= advanceDt;
      if (advanceDt <= 1e-12 && iterations >= this.config.maxToiIterationsPerSubstep) {
        break;
      }
    }

    // Safe fallback if TOI iterations saturated with non-trivial time left in this substep:
    // never blindly advance across an uncollided full remDt when an imminent collision exists.
    if (remDt > 1e-9) {
      const pending = findEarliestCollision(this.balls, this.geometry, R, remDt);
      if (!pending) {
        this.advanceAllBalls(remDt);
        this.elapsedTime += remDt;
      } else {
        let maxSpeed = 0;
        for (const ball of this.balls) {
          if (!ball.pocketed && ball.motionMode !== 'stationary') {
            const sp = lengthXY(ball.velocity);
            if (sp > maxSpeed) maxSpeed = sp;
          }
        }
        const safeStepDist = Math.max(1e-4, 0.15 * R);
        const slices = Math.max(
          2,
          Math.min(32, Math.ceil((maxSpeed * remDt) / safeStepDist))
        );
        const sliceDt = remDt / slices;

        for (let s = 0; s < slices; s++) {
          const sliceCand = findEarliestCollision(this.balls, this.geometry, R, sliceDt);
          if (!sliceCand) {
            this.advanceAllBalls(sliceDt);
            this.elapsedTime += sliceDt;
          } else {
            const adv = Math.max(0, Math.min(sliceCand.toi, sliceDt));
            if (adv > 0) {
              this.advanceAllBalls(adv);
              this.elapsedTime += adv;
            }
            this.resolveToiCandidate(sliceCand);
            const tail = sliceDt - adv;
            if (tail > 1e-12) {
              this.advanceAllBalls(tail);
              this.elapsedTime += tail;
              this.resolveActiveClosingContacts();
              resolveRestingOverlaps(this.balls, this.geometry, R, 2);
            }
          }
        }
      }
    } else if (remDt > 1e-12) {
      this.advanceAllBalls(remDt);
      this.elapsedTime += remDt;
    }

    resolveRestingOverlaps(this.balls, this.geometry, R, 2);
    this.checkStaticPocketDrops();
  }

  private advanceAllBalls(dt: number): void {
    const R = this.table.ballRadius;
    for (const ball of this.balls) {
      if (ball.pocketed || ball.motionMode === 'stationary') {
        continue;
      }
      const prevPos = cloneVec3(ball.position);
      const speedBefore = lengthXY(ball.velocity);
      advanceBallMotion(ball, dt, R, this.config);

      const pocket = checkBallPocketDrop(prevPos, ball.position, this.geometry);
      if (pocket) {
        this.pocketBall(ball, pocket.id, speedBefore);
      }
    }
  }

  private checkStaticPocketDrops(): void {
    for (const ball of this.balls) {
      if (ball.pocketed) {
        continue;
      }
      const pocket = checkBallPocketDrop(ball.position, ball.position, this.geometry);
      if (pocket) {
        this.pocketBall(ball, pocket.id, lengthXY(ball.velocity));
      }
    }
  }

  private pocketBall(ball: BallState, pocketId: PocketId, entrySpeed: number): void {
    ball.pocketed = true;
    ball.pocketId = pocketId;
    ball.velocity = vec3(0, 0, 0);
    ball.angularVelocity = vec3(0, 0, 0);
    ball.motionMode = 'stationary';

    if (this.hasActiveShot) {
      this.pocketedBalls.push({ ballId: ball.id, pocketId, time: this.elapsedTime });
      this.emitShotEvent({
        type: 'ball-pocket',
        time: this.elapsedTime,
        ballId: ball.id,
        pocketId,
        entrySpeed,
      });
    }
  }

  private recordBallBallEvent(
    ballA: number,
    ballB: number,
    impactSpeed: number,
    contactPoint: { x: number; y: number; z: number }
  ): void {
    if (!this.hasActiveShot) {
      return;
    }
    if (this.firstBallHitId === null) {
      if (ballA === 0 && ballB !== 0) {
        this.firstBallHitId = ballB;
      } else if (ballB === 0 && ballA !== 0) {
        this.firstBallHitId = ballA;
      }
    }
    this.emitShotEvent({
      type: 'ball-ball',
      time: this.elapsedTime,
      ballA,
      ballB,
      impactSpeed,
      contactPoint: cloneVec3(contactPoint),
    });
  }

  private recordCushionEvent(
    ballId: number,
    cushionId: import('./types.js').CushionId,
    impactSpeed: number,
    contactPoint: { x: number; y: number; z: number }
  ): void {
    if (!this.hasActiveShot) {
      return;
    }
    this.cushionHitSet.add(ballId);
    if (this.firstBallHitId !== null) {
      this.cushionHitAfterContactSet.add(ballId);
    }
    this.emitShotEvent({
      type: 'ball-cushion',
      time: this.elapsedTime,
      ballId,
      cushionId,
      impactSpeed,
      contactPoint: cloneVec3(contactPoint),
    });
  }

  private recordJawEvent(
    ballId: number,
    pocketId: PocketId,
    impactSpeed: number,
    contactPoint: { x: number; y: number; z: number }
  ): void {
    if (!this.hasActiveShot) {
      return;
    }
    this.cushionHitSet.add(ballId);
    if (this.firstBallHitId !== null) {
      this.cushionHitAfterContactSet.add(ballId);
    }
    this.emitShotEvent({
      type: 'ball-jaw',
      time: this.elapsedTime,
      ballId,
      pocketId,
      impactSpeed,
      contactPoint: cloneVec3(contactPoint),
    });
  }
}
