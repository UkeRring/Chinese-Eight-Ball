export interface PhysicsConfig {
  /** Standard gravity acceleration (m/s^2) */
  gravity: number;

  /** Ball-cloth kinetic sliding friction coefficient (mu_s) */
  slidingFriction: number;
  /** Ball-cloth pure rolling resistance coefficient (mu_r) */
  rollingResistance: number;
  /** Ball-cloth vertical spin (omega_z) pivoting friction coefficient (mu_sp) */
  spinFriction: number;

  /** Ball-ball normal coefficient of restitution (e_bb) */
  ballBallRestitution: number;
  /** Ball-ball tangential contact friction coefficient (mu_bb, CIT/SIT throw & gearing) */
  ballBallFriction: number;

  /** Ball-cushion normal coefficient of restitution (e_w) */
  cushionRestitution: number;
  /** Ball-cushion tangential friction coefficient (mu_w, Running/Check English) */
  cushionFriction: number;
  /** Retention factor for rolling spin component along cushion face during rebound (0..1) */
  cushionRollingSpinRetention: number;

  /** Cue stick mass (kg) */
  cueMass: number;
  /** Cue tip-ball coefficient of restitution (e_c) */
  cueTipRestitution: number;
  /** Cue stick total length (m) */
  cueLength: number;
  /** Cue shaft radius at the leather tip (m) */
  cueTipRadius: number;
  /** Cue shaft radius at the butt end (m) */
  cueButtRadius: number;
  /** Max horizontal distance behind tip within which wooden rails obstruct the stroke (m) */
  railClearanceCheckRange: number;
  /** Maximum cue delivery speed for full power break (m/s) */
  maxCueSpeed: number;
  /** Maximum safe tip offset ratio sin(alpha_max) before miscue (typically 0.50 - 0.60) */
  maxSafeTipOffsetRatio: number;
  /** Maximum normal-stroke cue elevation angle (degrees) when clearing rails/balls */
  maxNormalElevationDeg: number;
  /** Enable slight cue-ball squirt (deflection opposite to English) */
  enableSquirt: boolean;
  /** Squirt deflection scale factor (radians per unit normalized horizontal offset a) */
  squirtFactor: number;
  /** Scale multiplier for elevated-cue swerve spin component (1.0 = exact rigid-body r x J) */
  swerveScale: number;

  /** Fixed physics substep frequency (Hz) */
  substepFrequency: number;
  /** Maximum event-driven TOI iterations allowed per substep */
  maxToiIterationsPerSubstep: number;
  /** Linear speed below which a rolling/sliding ball snaps to rest (m/s) */
  linearStopThreshold: number;
  /** Angular speed below which pure spinning snaps to rest (rad/s) */
  angularStopThreshold: number;
  /** Contact slip velocity threshold for sliding -> pure rolling transition (m/s) */
  slipTransitionThreshold: number;
}

export const DEFAULT_PHYSICS_CONFIG: PhysicsConfig = {
  gravity: 9.80665,

  slidingFriction: 0.2,
  // Calibrated to Strachan 6811 wool cloth + WPA/CBSA standard (0.005-0.015 range):
  // with 1.27R cushion nose torque, yields ~4.8 lengths at 75%, ~5.2 at 90%, ~5.45 at 100%
  rollingResistance: 0.012,
  spinFriction: 0.044,

  ballBallRestitution: 0.94,
  ballBallFriction: 0.045,

  // Steel-backed Chinese 8-Ball rail contact COR at 1.27R nose height (post-roll rebound ~0.62)
  cushionRestitution: 0.75,
  cushionFriction: 0.16,
  cushionRollingSpinRetention: 0.4,

  cueMass: 0.54,
  cueTipRestitution: 0.78,
  cueLength: 1.47,
  cueTipRadius: 0.006,
  cueButtRadius: 0.0145,
  railClearanceCheckRange: 0.55,
  // 8.5 m/s cue speed -> ~11.5 m/s (~25.7 mph) realistic peak pro break ball speed & ~5.5 table lengths
  maxCueSpeed: 8.5,
  // Ideal game-friendly tip zone: playable almost to the ball edge (0.85R) without frustrating miscues
  maxSafeTipOffsetRatio: 0.85,
  maxNormalElevationDeg: 25,
  enableSquirt: true,
  // Modern low-deflection tournament shaft (~0.8°/R squirt instead of old thick house cue)
  squirtFactor: 0.014,
  swerveScale: 1.0,

  substepFrequency: 480,
  maxToiIterationsPerSubstep: 64,
  linearStopThreshold: 0.004,
  angularStopThreshold: 0.08,
  slipTransitionThreshold: 0.002,
};
