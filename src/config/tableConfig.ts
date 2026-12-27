export type TablePresetId = 'chinese-8ball' | 'snooker';

export interface TableConfig {
  id: TablePresetId;
  name: string;
  /** Playing surface length along X axis (m), centered at 0: [-length/2, +length/2] */
  length: number;
  /** Playing surface width along Y axis (m), centered at 0: [-width/2, +width/2] */
  width: number;
  /** Ball radius R (m) */
  ballRadius: number;
  /** Ball mass m (kg) */
  ballMass: number;
  /** Cushion rubber nose height above slate (m), standard ~1.27 * R */
  cushionNoseHeight: number;
  /** Wooden rail top surface height above slate (m), standard ~1.42 * R */
  railTopHeight: number;
  /** Outer wooden rail frame width beyond playing surface (m) */
  railOuterWidth: number;
  /** Horizontal overhang from cushion nose inner line to top wooden rail edge (m) */
  railNoseOverhang: number;

  /** Corner pocket clear throat width between rounded jaw knuckles (m) */
  cornerPocketMouth: number;
  /** Middle (side) pocket clear throat width between rounded jaw knuckles (m) */
  sidePocketMouth: number;
  /** Rounded jaw knuckle radius for corner pockets (m) */
  cornerJawRadius: number;
  /** Rounded jaw knuckle radius for middle pockets (m) */
  sideJawRadius: number;
  /** Outward offset of corner pocket drop circle center from corner vertex (m) */
  cornerDropOffset: number;
  /** Radius of corner pocket slate fall circle (m) */
  cornerDropRadius: number;
  /** Outward offset of middle pocket drop circle center from side cushion line (m) */
  sideDropOffset: number;
  /** Radius of middle pocket slate fall circle (m) */
  sideDropRadius: number;

  /** Head string (break line) X coordinate (m) */
  headStringX: number;
  /** Foot spot coordinates (m) */
  footSpot: { x: number; y: number };
  /** Center spot coordinates (m) */
  centerSpot: { x: number; y: number };
}

const C8_BALL_RADIUS = 0.028575; // 57.15 mm diameter (standard CBSA Chinese 8-Ball)

export const CHINESE_8_BALL_TABLE: TableConfig = {
  id: 'chinese-8ball',
  name: '中式八球标准 9 英尺球桌 (CBSA)',
  length: 2.54,
  width: 1.27,
  ballRadius: C8_BALL_RADIUS,
  ballMass: 0.17,
  cushionNoseHeight: C8_BALL_RADIUS * 1.27, // ~36.3 mm
  railTopHeight: C8_BALL_RADIUS * 1.42,     // ~40.6 mm
  railOuterWidth: 0.125,
  railNoseOverhang: 0.022,

  cornerPocketMouth: 0.085, // 85 mm CBSA standard rounded corner mouth
  sidePocketMouth: 0.089,   // 89 mm CBSA standard rounded middle mouth
  cornerJawRadius: 0.04,
  sideJawRadius: 0.035,
  cornerDropOffset: 0.015,
  cornerDropRadius: 0.042,
  sideDropOffset: 0.062,
  sideDropRadius: 0.044,

  headStringX: -2.54 / 4, // -0.635 m
  footSpot: { x: 2.54 / 4, y: 0 },
  centerSpot: { x: 0, y: 0 },
};

const SNOOKER_BALL_RADIUS = 0.02625; // 52.5 mm diameter (WPBSA standard Snooker)

/**
 * Standard 12-foot Snooker table preset reserved for future Snooker mode.
 */
export const SNOOKER_TABLE: TableConfig = {
  id: 'snooker',
  name: '斯诺克标准 12 英尺球桌 (WPBSA)',
  length: 3.569,
  width: 1.778,
  ballRadius: SNOOKER_BALL_RADIUS,
  ballMass: 0.142,
  cushionNoseHeight: SNOOKER_BALL_RADIUS * 1.27,
  railTopHeight: SNOOKER_BALL_RADIUS * 1.45,
  railOuterWidth: 0.14,
  railNoseOverhang: 0.024,

  cornerPocketMouth: 0.085,
  sidePocketMouth: 0.092,
  cornerJawRadius: 0.05,
  sideJawRadius: 0.045,
  cornerDropOffset: 0.014,
  cornerDropRadius: 0.04,
  sideDropOffset: 0.072,
  sideDropRadius: 0.044,

  headStringX: -3.569 / 2 + 0.737, // Baulk line 737 mm from bottom cushion
  footSpot: { x: 3.569 / 2 - 0.324, y: 0 }, // Black spot 324 mm from top cushion
  centerSpot: { x: 0, y: 0 },
};
