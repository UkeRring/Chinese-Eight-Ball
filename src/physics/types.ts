import type { Quat, Vec3 } from './math.js';

export type BallGroup = 'cue' | 'solid' | 'stripe' | 'eight' | 'red' | 'color';

export type BallMotionMode = 'stationary' | 'sliding' | 'rolling' | 'spinning';

export type PocketId =
  | 'bottom-left'
  | 'bottom-mid'
  | 'bottom-right'
  | 'top-left'
  | 'top-mid'
  | 'top-right';

export type CushionId =
  | 'bottom-left'
  | 'bottom-right'
  | 'top-left'
  | 'top-right'
  | 'left'
  | 'right';

export interface BallState {
  /** 0 = cue ball, 1..15 = object balls (or snooker ball IDs) */
  id: number;
  group: BallGroup;
  /** 3D position of ball center in meters (z = R while on table) */
  position: Vec3;
  /** 3D linear velocity in m/s (z = 0 on table) */
  velocity: Vec3;
  /** 3D angular velocity in rad/s: (omega_x, omega_y, omega_z) */
  angularVelocity: Vec3;
  /** 3D orientation quaternion for accurate 2D/3D spin rendering */
  orientation: Quat;
  /** True once the ball has dropped into a pocket */
  pocketed: boolean;
  /** Pocket identifier if pocketed */
  pocketId: PocketId | null;
  /** Current cloth-contact dynamical regime */
  motionMode: BallMotionMode;
}

export interface CushionSegment {
  id: CushionId;
  /** Start point of active straight cushion line on table plane */
  start: Vec3;
  /** End point of active straight cushion line on table plane */
  end: Vec3;
  /** Inward unit normal pointing from cushion into playing surface */
  normal: Vec3;
}

export interface JawArc {
  id: string;
  pocketId: PocketId;
  /** Center of circular rounded jaw knuckle (z = R) */
  center: Vec3;
  /** Knuckle radius (m) */
  radius: number;
}

export interface PocketZone {
  id: PocketId;
  kind: 'corner' | 'side';
  /** Center of slate fall circle */
  center: Vec3;
  /** Drop detection radius: ball drops when center distance <= dropRadius */
  dropRadius: number;
  /** Mouth visual/reference point near rail intersection */
  mouthCenter: Vec3;
}

export interface RailBox {
  id: 'bottom' | 'top' | 'left' | 'right';
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  height: number;
}

export interface CushionBox {
  id: CushionId;
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  height: number;
}

export interface TableGeometry {
  halfLength: number;
  halfWidth: number;
  cushions: CushionSegment[];
  jaws: JawArc[];
  pockets: PocketZone[];
  railBoxes: RailBox[];
  /** Rubber cushion-nose obstruction boxes spanning each straight cushion outward by railNoseOverhang */
  cushionBoxes: CushionBox[];
}

/**
 * Tip offset on the cue-ball face normalized by ball radius R:
 *   a in [-1, 1]: horizontal offset (a > 0 = Right English, a < 0 = Left English)
 *   b in [-1, 1]: vertical offset (b > 0 = Top/Follow, b < 0 = Bottom/Draw)
 */
export interface TipOffsetNormalized {
  a: number;
  b: number;
}

export type CueObstructionReason = 'none' | 'rail' | 'ball' | 'both';

export interface TipPointEvaluation {
  /** Whether the tip point is physically playable without forced miscue or exceeding maxNormalElevationDeg */
  playable: boolean;
  /** Whether the point is inside the cue-ball disk (a^2 + b^2 < 1) */
  insideDisk: boolean;
  /** Minimum elevation angle (deg) needed to clear rails and obstructing balls */
  minElevationDeg: number;
  /** Local incidence angle (deg) between elevated cue axis and ball surface normal */
  incidenceAngleDeg: number;
  /** Whether local incidence exceeds miscue threshold */
  wouldMiscue: boolean;
  /** What obstructed the horizontal cue stick, if anything */
  obstruction: CueObstructionReason;
}

export interface CueConstraintResult {
  /** Whether horizontal cue is obstructed by a rail or another ball at the requested tip point */
  obstructed: boolean;
  /** Primary obstruction cause across the cue-ball face along this aim angle */
  obstructionReason: CueObstructionReason;
  /** Minimum cue elevation angle (deg) for the clamped (playable) tip offset */
  minElevationDeg: number;
  /** Minimum playable normalized vertical offset b along the current horizontal offset a (or a=0 if none) */
  minPlayableB: number;
  /** Maximum safe tip radius ratio (sin(alpha_max)) */
  maxSafeRadius: number;
  requestedTipOffset: TipOffsetNormalized;
  clampedTipOffset: TipOffsetNormalized;
  wasClamped: boolean;
  wouldMiscue: boolean;
  /** Evaluate any candidate (a, b) on the cue-ball widget (for dynamic UI restriction mask) */
  evaluateTipPoint: (a: number, b: number) => TipPointEvaluation;
}

export interface CueStrikeInput {
  /** Aiming azimuth in right-handed XY plane (radians; 0 = +X, PI/2 = +Y) */
  aimAngle: number;
  /** Cue stick forward speed just before tip contact (m/s) */
  cueSpeed: number;
  /** Desired hit point on cue ball face, normalized by ball radius R */
  tipOffset: TipOffsetNormalized;
  /** Optional manual cue elevation angle (degrees, >= 0) */
  elevationDeg?: number;
  /** Clamp tip offset to physically reachable zone when rails/balls obstruct (default: true) */
  enforceConstraints?: boolean;
  /** Allow miscue physics when outside safe incidence angle (default: true) */
  allowMiscue?: boolean;
  /** Optional deterministic RNG function in [0, 1) for reproducible miscue tests */
  rng?: () => number;
}

export interface CueStrikeOutcome {
  appliedTipOffset: TipOffsetNormalized;
  elevationDeg: number;
  miscue: boolean;
  initialVelocity: Vec3;
  initialAngularVelocity: Vec3;
  constraints: CueConstraintResult;
}

export type ShotEvent =
  | {
      type: 'cue-strike';
      time: number;
      cueBallId: number;
      miscue: boolean;
      elevationDeg: number;
      appliedTipOffset: TipOffsetNormalized;
      initialSpeed: number;
    }
  | {
      type: 'ball-ball';
      time: number;
      ballA: number;
      ballB: number;
      impactSpeed: number;
      contactPoint: Vec3;
    }
  | {
      type: 'ball-cushion';
      time: number;
      ballId: number;
      cushionId: CushionId;
      impactSpeed: number;
      contactPoint: Vec3;
    }
  | {
      type: 'ball-jaw';
      time: number;
      ballId: number;
      pocketId: PocketId;
      impactSpeed: number;
      contactPoint: Vec3;
    }
  | {
      type: 'ball-pocket';
      time: number;
      ballId: number;
      pocketId: PocketId;
      entrySpeed: number;
    };

export interface ShotEventLog {
  events: ShotEvent[];
  /** ID of the first object ball struck by the cue ball during this shot, or null */
  firstBallHitId: number | null;
  /** Distinct IDs of balls that hit any cushion or pocket jaw after first contact (or overall) */
  cushionHitBallIds: number[];
  /** Distinct IDs of balls that hit any cushion or pocket jaw AFTER the first cue-object ball hit */
  cushionHitAfterContactBallIds: number[];
  /** Balls pocketed in chronological order */
  pocketedBalls: Array<{ ballId: number; pocketId: PocketId; time: number }>;
  miscue: boolean;
  duration: number;
}
