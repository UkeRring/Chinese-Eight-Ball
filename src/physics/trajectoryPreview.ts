import { DEFAULT_PHYSICS_CONFIG, type PhysicsConfig } from '../config/physicsConfig.js';
import { CHINESE_8_BALL_TABLE, type TableConfig } from '../config/tableConfig.js';
import { BilliardPhysicsEngine, cloneBallState } from './engine.js';
import { cloneVec3, type Vec3 } from './math.js';
import type {
  BallMotionMode,
  BallState,
  CueStrikeInput,
  PocketId,
  ShotEvent,
  TipOffsetNormalized,
} from './types.js';

export interface TrajectoryPoint {
  x: number;
  y: number;
  mode: BallMotionMode;
}

export interface PredictedBallPath {
  ballId: number;
  points: TrajectoryPoint[];
  pocketed: boolean;
  pocketId: PocketId | null;
  cushionBounces: number;
  totalLength: number;
}

export interface ShotTrajectoryPreview {
  cuePath: PredictedBallPath;
  targetPath: PredictedBallPath | null;
  firstHitBallId: number | null;
  firstHitGhostPos: Vec3 | null;
  targetImpactPos: Vec3 | null;
  elevationDeg: number;
  appliedTipOffset: TipOffsetNormalized;
}

export interface TrajectoryPreviewOptions {
  maxSimTimeSec?: number;
  /** Max pre-impact cue travel before hitting the first object ball (covers full 2.84m diagonal + kicks) */
  maxCuePreImpactTravelMeters?: number;
  /** Max cue travel AFTER hitting the first object ball (or total travel when hitting no ball) */
  maxCueTravelMeters?: number;
  /** Max target ball travel (covers full-table long pots and 1-rail bank shots / 翻袋) */
  maxTargetTravelMeters?: number;
  maxCueBounces?: number;
  maxTargetBounces?: number;
  sampleDt?: number;
  previewSubstepHz?: number;
}

const DEFAULT_MAX_SIM_TIME_SEC = 6.0;
const DEFAULT_MAX_CUE_PRE_IMPACT_TRAVEL_METERS = 3.8;
const DEFAULT_MAX_CUE_TRAVEL_METERS = 1.65;
const DEFAULT_MAX_TARGET_TRAVEL_METERS = 3.6;
const DEFAULT_MAX_CUE_BOUNCES = 1;
const DEFAULT_MAX_TARGET_BOUNCES = 1;
const DEFAULT_SAMPLE_DT = 1 / 60;

const MIN_POINT_SPACING_METERS = 0.008;
const MIN_TURN_FLUSH_METERS = 0.001;
const DUPLICATE_EPS_METERS = 1e-6;

interface PathTracker {
  ballId: number;
  points: TrajectoryPoint[];
  pocketed: boolean;
  pocketId: PocketId | null;
  cushionBounces: number;
  jawTouches: number;
  totalLength: number;
  done: boolean;
  maxTravel: number;
  maxBounces: number;
  lastSampleX: number;
  lastSampleY: number;
  lastSampleMode: BallMotionMode;
  hasPrevSample: boolean;
}

function isBallStopped(ball: BallState): boolean {
  return (
    ball.pocketed ||
    ball.motionMode === 'stationary' ||
    ball.motionMode === 'spinning'
  );
}

function createPathTracker(
  ballId: number,
  startX: number,
  startY: number,
  startMode: BallMotionMode,
  maxTravel: number,
  maxBounces: number
): PathTracker {
  return {
    ballId,
    points: [{ x: startX, y: startY, mode: startMode }],
    pocketed: false,
    pocketId: null,
    cushionBounces: 0,
    jawTouches: 0,
    totalLength: 0,
    done: maxTravel <= 0,
    maxTravel,
    maxBounces,
    lastSampleX: startX,
    lastSampleY: startY,
    lastSampleMode: startMode,
    hasPrevSample: false,
  };
}

function pushWithTravelCap(
  tracker: PathTracker,
  x: number,
  y: number,
  mode: BallMotionMode
): void {
  if (tracker.done) {
    return;
  }

  const last = tracker.points[tracker.points.length - 1];
  const dx = x - last.x;
  const dy = y - last.y;
  const dist = Math.hypot(dx, dy);

  if (tracker.totalLength + dist >= tracker.maxTravel) {
    const remaining = Math.max(0, tracker.maxTravel - tracker.totalLength);
    if (dist > DUPLICATE_EPS_METERS && remaining > DUPLICATE_EPS_METERS) {
      const t = Math.min(1, remaining / dist);
      tracker.points.push({
        x: last.x + dx * t,
        y: last.y + dy * t,
        mode,
      });
    } else if (last.mode !== mode) {
      last.mode = mode;
    }
    tracker.totalLength = tracker.maxTravel;
    tracker.done = true;
    return;
  }

  if (dist > DUPLICATE_EPS_METERS) {
    tracker.points.push({ x, y, mode });
    tracker.totalLength += dist;
  } else if (last.mode !== mode) {
    last.mode = mode;
  }
}

function recordPoint(
  tracker: PathTracker,
  x: number,
  y: number,
  mode: BallMotionMode,
  force: boolean
): void {
  if (tracker.done) {
    return;
  }

  // Capture sharp direction reversals (such as a draw-shot apex) before moving past them
  if (tracker.hasPrevSample) {
    const last = tracker.points[tracker.points.length - 1];
    const px = tracker.lastSampleX - last.x;
    const py = tracker.lastSampleY - last.y;
    const prevDist = Math.hypot(px, py);
    const sx = x - tracker.lastSampleX;
    const sy = y - tracker.lastSampleY;
    if (prevDist >= MIN_TURN_FLUSH_METERS && px * sx + py * sy < 0) {
      pushWithTravelCap(
        tracker,
        tracker.lastSampleX,
        tracker.lastSampleY,
        tracker.lastSampleMode
      );
      if (tracker.done) {
        return;
      }
    }
  }

  const last = tracker.points[tracker.points.length - 1];
  const dist = Math.hypot(x - last.x, y - last.y);

  if (tracker.totalLength + dist >= tracker.maxTravel) {
    pushWithTravelCap(tracker, x, y, mode);
  } else if (
    force ||
    dist >= MIN_POINT_SPACING_METERS ||
    (mode !== last.mode && dist > DUPLICATE_EPS_METERS)
  ) {
    pushWithTravelCap(tracker, x, y, mode);
  }

  tracker.lastSampleX = x;
  tracker.lastSampleY = y;
  tracker.lastSampleMode = mode;
  tracker.hasPrevSample = true;
}

function finalizeTracker(tracker: PathTracker): PredictedBallPath {
  return {
    ballId: tracker.ballId,
    points: tracker.points,
    pocketed: tracker.pocketed,
    pocketId: tracker.pocketId,
    cushionBounces: tracker.cushionBounces,
    totalLength: tracker.totalLength,
  };
}

function handleBounceEvent(
  tracker: PathTracker,
  ball: BallState,
  isJaw: boolean
): void {
  if (tracker.done) {
    return;
  }
  recordPoint(tracker, ball.position.x, ball.position.y, ball.motionMode, true);
  if (tracker.done) {
    return;
  }
  // Rounded Chinese 8-Ball pocket jaws often brush a ball right before it drops into the pocket;
  // allow up to 3 jaw touches without cutting off pocket-drop prediction prematurely!
  if (isJaw) {
    tracker.jawTouches += 1;
    if (tracker.jawTouches > 3) {
      tracker.done = true;
    }
    return;
  }
  if (tracker.cushionBounces >= tracker.maxBounces) {
    tracker.done = true;
  } else {
    tracker.cushionBounces += 1;
  }
}

function handlePocketEvent(
  tracker: PathTracker,
  ball: BallState,
  pocketId: PocketId
): void {
  if (tracker.done) {
    return;
  }
  recordPoint(tracker, ball.position.x, ball.position.y, ball.motionMode, true);
  tracker.pocketed = true;
  tracker.pocketId = pocketId;
  tracker.done = true;
}

/**
 * Runs an isolated, headless physics preview simulation to predict the exact
 * spin-curved trajectory of the cue ball (follow, draw, swerve, running/check English)
 * and the trajectory of the first struck object ball (throw, pocket drop, rebounds).
 */
export function simulateShotTrajectoryPreview(
  balls: readonly BallState[],
  strikeInput: CueStrikeInput,
  table: TableConfig = CHINESE_8_BALL_TABLE,
  config: PhysicsConfig = DEFAULT_PHYSICS_CONFIG,
  options: TrajectoryPreviewOptions = {}
): ShotTrajectoryPreview {
  const maxSimTimeSec = Math.max(0, options.maxSimTimeSec ?? DEFAULT_MAX_SIM_TIME_SEC);
  const maxCuePostImpactTravel = Math.max(
    0,
    options.maxCueTravelMeters ?? DEFAULT_MAX_CUE_TRAVEL_METERS
  );
  const maxCuePreImpactTravel = Math.max(
    maxCuePostImpactTravel,
    options.maxCuePreImpactTravelMeters ?? DEFAULT_MAX_CUE_PRE_IMPACT_TRAVEL_METERS
  );
  const maxTargetTravelMeters = Math.max(
    0,
    options.maxTargetTravelMeters ?? DEFAULT_MAX_TARGET_TRAVEL_METERS
  );
  const maxCueBounces = Math.max(
    0,
    Math.floor(options.maxCueBounces ?? DEFAULT_MAX_CUE_BOUNCES)
  );
  const maxTargetBounces = Math.max(
    0,
    Math.floor(options.maxTargetBounces ?? DEFAULT_MAX_TARGET_BOUNCES)
  );
  const sampleDt = Math.max(1 / 1000, options.sampleDt ?? DEFAULT_SAMPLE_DT);
  const previewSubstepHz = Math.max(
    60,
    options.previewSubstepHz ?? config.substepFrequency
  );

  const engine = new BilliardPhysicsEngine(table, {
    ...config,
    substepFrequency: previewSubstepHz,
  });
  engine.setBalls(balls.map(cloneBallState));

  const initialCue = engine.getCueBall();
  if (!initialCue || initialCue.pocketed) {
    return {
      cuePath: {
        ballId: 0,
        points: [],
        pocketed: initialCue?.pocketed ?? true,
        pocketId: initialCue?.pocketId ?? null,
        cushionBounces: 0,
        totalLength: 0,
      },
      targetPath: null,
      firstHitBallId: null,
      firstHitGhostPos: null,
      targetImpactPos: null,
      elevationDeg: 0,
      appliedTipOffset: { a: strikeInput.tipOffset.a, b: strikeInput.tipOffset.b },
    };
  }

  const state: {
    firstHitBallId: number | null;
    firstHitGhostPos: Vec3 | null;
    targetImpactPos: Vec3 | null;
    targetTracker: PathTracker | null;
  } = {
    firstHitBallId: null,
    firstHitGhostPos: null,
    targetImpactPos: null,
    targetTracker: null,
  };

  const strikeOutcome = engine.strikeCueBall({
    ...strikeInput,
    allowMiscue: false,
  });

  // Start with generous pre-impact travel cap so full-table long shots (> 2.5m) ALWAYS reach the target ball!
  const cueTracker = createPathTracker(
    0,
    initialCue.position.x,
    initialCue.position.y,
    initialCue.motionMode,
    maxCuePreImpactTravel,
    maxCueBounces
  );
  if (isBallStopped(initialCue)) {
    cueTracker.done = true;
  }

  engine.setEventListener((event: ShotEvent) => {
    if (event.type === 'ball-ball') {
      if (
        state.firstHitBallId === null &&
        !cueTracker.done &&
        (event.ballA === 0 || event.ballB === 0)
      ) {
        const targetId = event.ballA === 0 ? event.ballB : event.ballA;
        const cue = engine.getBallById(0);
        const target = engine.getBallById(targetId);
        if (cue && target) {
          state.firstHitBallId = targetId;
          state.firstHitGhostPos = cloneVec3(cue.position);
          state.targetImpactPos = cloneVec3(target.position);

          recordPoint(cueTracker, cue.position.x, cue.position.y, cue.motionMode, true);
          // Now switch cueTracker to the clean post-impact travel cap so post-impact spin curves stay tidy
          cueTracker.maxTravel = cueTracker.totalLength + maxCuePostImpactTravel;
          cueTracker.cushionBounces = 0;
          if (maxCuePostImpactTravel <= 0) {
            cueTracker.done = true;
          }

          const tracker = createPathTracker(
            targetId,
            target.position.x,
            target.position.y,
            target.motionMode,
            maxTargetTravelMeters,
            maxTargetBounces
          );
          if (isBallStopped(target)) {
            tracker.done = true;
          }
          state.targetTracker = tracker;
        }
        return;
      }

      if (!cueTracker.done && (event.ballA === 0 || event.ballB === 0)) {
        const cue = engine.getBallById(0);
        if (cue) {
          recordPoint(cueTracker, cue.position.x, cue.position.y, cue.motionMode, true);
        }
      }
      if (
        state.targetTracker &&
        !state.targetTracker.done &&
        (event.ballA === state.targetTracker.ballId ||
          event.ballB === state.targetTracker.ballId)
      ) {
        const target = engine.getBallById(state.targetTracker.ballId);
        if (target) {
          recordPoint(
            state.targetTracker,
            target.position.x,
            target.position.y,
            target.motionMode,
            true
          );
        }
      }
      return;
    }

    if (event.type === 'ball-cushion' || event.type === 'ball-jaw') {
      const isJaw = event.type === 'ball-jaw';
      if (event.ballId === 0) {
        const cue = engine.getBallById(0);
        if (cue) {
          handleBounceEvent(cueTracker, cue, isJaw);
          // If the cue ball bounced off a rail without hitting an object ball yet (kick/cushion-first),
          // cap its post-bounce travel cleanly while still letting it reach near targets cleanly.
          if (!isJaw && state.firstHitBallId === null && !cueTracker.done) {
            cueTracker.maxTravel = Math.min(
              cueTracker.maxTravel,
              cueTracker.totalLength + Math.max(maxCuePostImpactTravel, 2.2)
            );
          }
        }
      } else if (state.targetTracker && event.ballId === state.targetTracker.ballId) {
        const target = engine.getBallById(state.targetTracker.ballId);
        if (target) {
          handleBounceEvent(state.targetTracker, target, isJaw);
        }
      }
      return;
    }

    if (event.type === 'ball-pocket') {
      if (event.ballId === 0) {
        const cue = engine.getBallById(0);
        if (cue) {
          handlePocketEvent(cueTracker, cue, event.pocketId);
        }
      } else if (state.targetTracker && event.ballId === state.targetTracker.ballId) {
        const target = engine.getBallById(state.targetTracker.ballId);
        if (target) {
          handlePocketEvent(state.targetTracker, target, event.pocketId);
        }
      }
    }
  });

  let elapsed = 0;
  while (elapsed < maxSimTimeSec - 1e-9) {
    const allPathsComplete =
      cueTracker.done && (state.targetTracker === null || state.targetTracker.done);
    if (engine.isAtRest() || allPathsComplete) {
      break;
    }

    const dt = Math.min(sampleDt, maxSimTimeSec - elapsed);
    engine.step(dt);
    elapsed += dt;

    if (!cueTracker.done) {
      const cue = engine.getBallById(0);
      if (!cue) {
        cueTracker.done = true;
      } else if (cue.pocketed && cue.pocketId) {
        handlePocketEvent(cueTracker, cue, cue.pocketId);
      } else if (isBallStopped(cue)) {
        recordPoint(cueTracker, cue.position.x, cue.position.y, cue.motionMode, true);
        cueTracker.done = true;
      } else {
        recordPoint(cueTracker, cue.position.x, cue.position.y, cue.motionMode, false);
      }
    }

    if (state.targetTracker && !state.targetTracker.done) {
      const target = engine.getBallById(state.targetTracker.ballId);
      if (!target) {
        state.targetTracker.done = true;
      } else if (target.pocketed && target.pocketId) {
        handlePocketEvent(state.targetTracker, target, target.pocketId);
      } else if (isBallStopped(target)) {
        recordPoint(
          state.targetTracker,
          target.position.x,
          target.position.y,
          target.motionMode,
          true
        );
        state.targetTracker.done = true;
      } else {
        recordPoint(
          state.targetTracker,
          target.position.x,
          target.position.y,
          target.motionMode,
          false
        );
      }
    }
  }

  // Ensure exact final position is cleanly appended when simulation stops by time limit
  if (!cueTracker.done) {
    const cue = engine.getBallById(0);
    if (cue) {
      recordPoint(cueTracker, cue.position.x, cue.position.y, cue.motionMode, true);
    }
  }
  if (state.targetTracker && !state.targetTracker.done) {
    const target = engine.getBallById(state.targetTracker.ballId);
    if (target) {
      recordPoint(
        state.targetTracker,
        target.position.x,
        target.position.y,
        target.motionMode,
        true
      );
    }
  }

  return {
    cuePath: finalizeTracker(cueTracker),
    targetPath: state.targetTracker ? finalizeTracker(state.targetTracker) : null,
    firstHitBallId: state.firstHitBallId,
    firstHitGhostPos: state.firstHitGhostPos,
    targetImpactPos: state.targetImpactPos,
    elevationDeg: strikeOutcome.elevationDeg,
    appliedTipOffset: {
      a: strikeOutcome.appliedTipOffset.a,
      b: strikeOutcome.appliedTipOffset.b,
    },
  };
}
