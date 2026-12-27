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
  rollingResistance: 0.014,
  spinFriction: 0.044,

  ballBallRestitution: 0.94,
  ballBallFriction: 0.045,

  cushionRestitution: 0.8,
  cushionFriction: 0.16,
  cushionRollingSpinRetention: 0.65,

  cueMass: 0.54,
  cueTipRestitution: 0.78,
  cueLength: 1.47,
  cueTipRadius: 0.006,
  cueButtRadius: 0.0145,
  railClearanceCheckRange: 0.55,
  maxCueSpeed: 10.5,
  maxSafeTipOffsetRatio: 0.55,
  maxNormalElevationDeg: 25,
  enableSquirt: true,
  squirtFactor: 0.032,
  swerveScale: 1.0,

  substepFrequency: 480,
  maxToiIterationsPerSubstep: 16,
  linearStopThreshold: 0.004,
  angularStopThreshold: 0.08,
  slipTransitionThreshold: 0.002,
};
