import type {
  BallState,
  CueConstraintResult,
  PocketId,
  ShotTrajectoryPreview,
  TipOffsetNormalized,
  Vec3,
} from '../physics/index.js';
import type { BallInHandMode } from '../rules/types.js';

export type AimGuideMode = 'off' | 'standard' | 'pro-tangent';

export interface TableViewport {
  /** Canvas CSS width in pixels */
  width: number;
  /** Canvas CSS height in pixels */
  height: number;
  /** Pixels per meter scale factor */
  scale: number;
  /** Screen X pixel corresponding to physics X = 0 */
  originX: number;
  /** Screen Y pixel corresponding to physics Y = 0 */
  originY: number;
}

export interface TrailPoint {
  x: number;
  y: number;
  mode: BallState['motionMode'];
}

export type BallTrailMap = Map<number, TrailPoint[]>;

export interface AimPreview {
  /** Cue ball center */
  cuePos: Vec3;
  /** Center of ghost cue ball at first contact (either object ball or cushion/jaw) */
  ghostPos: Vec3;
  /** Type of first obstacle along aim ray */
  hitKind: 'ball' | 'cushion' | 'none';
  /** ID of target object ball if hitKind === 'ball' */
  targetBallId: number | null;
  /** Center of target ball if hitKind === 'ball' */
  targetBallPos: Vec3 | null;
  /** Unit vector along object ball initial travel line (line of centers) */
  objectDir: Vec3 | null;
  /** Unit vector along 90° stun tangent line for the cue ball (pointing toward cue ball's side) */
  tangentDir: Vec3 | null;
  /** Cut angle in degrees (0° = dead straight, 90° = razor thin) */
  cutAngleDeg: number | null;
}

export interface PocketDropEffect {
  ballId: number;
  group: BallState['group'];
  pocketId: PocketId;
  entrySpeed: number;
  startX: number;
  startY: number;
  pocketX: number;
  pocketY: number;
  /** Normalized animation progress in [0, 1] over ~750 ms */
  progress: number;
}

export interface TableRenderState {
  balls: readonly BallState[];
  aimAngle: number;
  /** Normalized charge power in [0, 1] for cue stick pullback animation */
  chargePower: number;
  /** True while player is pulling back the cue stick */
  isCharging: boolean;
  /** True when balls are resting and player can aim/strike */
  canShoot: boolean;
  /** Optional distinction from canShoot when aiming is allowed before striking (e.g. awaiting 8-ball pocket call) */
  canStrike?: boolean;
  /** True when the player has locked the current aim direction for fine adjustment / pullback */
  aimLocked?: boolean;
  /** True when player is in free-drag ball placement mode */
  moveBallsMode: boolean;
  /** ID of ball currently being dragged in sandbox mode, if any */
  draggingBallId: number | null;
  tipOffset: TipOffsetNormalized;
  cueConstraint: CueConstraintResult | null;
  aimGuideMode: AimGuideMode;
  aimPreview: AimPreview | null;
  /** Real-physics simulated long spin trajectory preview (cue ball + struck object ball) */
  trajectoryPreview?: ShotTrajectoryPreview | null;
  showTrails: boolean;
  /** When true (Match mode), renders past-shot trails in subtle low-opacity slate so they never compete with active aim guides */
  subtleTrails?: boolean;
  /** When true (Lab mode), displays the numeric 90° stun tangent & cut-angle cloth label */
  showTangentLabel?: boolean;
  currentTrails: BallTrailMap;
  /** Optional previous shot trails kept for side-by-side comparison */
  comparisonTrails: BallTrailMap | null;
  /** Active visual pocket-drop animations & pulse rings */
  pocketEffects?: readonly PocketDropEffect[];
  /** Subtle flash message for miscue or shot notification */
  bannerText: string | null;
  /** Optional Phase 3 match overlay: highlights valid ball-in-hand placement zone */
  ballInHandZone?: BallInHandMode;
  /** Optional Phase 3 match overlay: renders clickable target rings on all 6 pockets for 8-ball call */
  pocketCallActive?: boolean;
  /** Currently nominated pocket for the 8-ball */
  calledPocket?: PocketId | null;
}

/** Converts physics world coordinates (meters, +Y up) to screen CSS pixels (+Y down). */
export function worldToScreen(
  vp: TableViewport,
  wx: number,
  wy: number
): { x: number; y: number } {
  return {
    x: vp.originX + wx * vp.scale,
    y: vp.originY - wy * vp.scale,
  };
}

/** Converts screen CSS pixels (+Y down) to physics world coordinates (meters, +Y up). */
export function screenToWorld(
  vp: TableViewport,
  sx: number,
  sy: number
): { x: number; y: number } {
  return {
    x: (sx - vp.originX) / vp.scale,
    y: (vp.originY - sy) / vp.scale,
  };
}
