import type { TableConfig } from '../config/tableConfig.js';
import { vec3 } from './math.js';
import type {
  CushionBox,
  CushionSegment,
  JawArc,
  PocketZone,
  RailBox,
  TableGeometry,
} from './types.js';

/**
 * Builds the exact 2.5D collision and rail geometry of a billiard table
 * with C1-tangent rounded Snooker / Chinese-8-Ball pocket jaws.
 *
 * Playing surface is centered at the origin:
 *   x in [-halfLength, +halfLength]
 *   y in [-halfWidth, +halfWidth]
 *   z = R (ball center plane)
 */
export function buildTableGeometry(table: TableConfig): TableGeometry {
  const halfL = table.length / 2;
  const halfW = table.width / 2;
  const R = table.ballRadius;
  const rC = table.cornerJawRadius;
  const rS = table.sideJawRadius;

  // C1-tangent jaw cuts so that the clear throat between the two circular knuckles
  // equals cornerPocketMouth (corner) or sidePocketMouth (side).
  const cornerCut = (table.cornerPocketMouth + (2 - Math.SQRT2) * rC) / Math.SQRT2;
  const sideCut = (table.sidePocketMouth + 2 * rS) / 2;

  const cushions: CushionSegment[] = [
    {
      id: 'bottom-left',
      start: vec3(-halfL + cornerCut, -halfW, R),
      end: vec3(-sideCut, -halfW, R),
      normal: vec3(0, 1, 0),
    },
    {
      id: 'bottom-right',
      start: vec3(sideCut, -halfW, R),
      end: vec3(halfL - cornerCut, -halfW, R),
      normal: vec3(0, 1, 0),
    },
    {
      id: 'top-left',
      start: vec3(-halfL + cornerCut, halfW, R),
      end: vec3(-sideCut, halfW, R),
      normal: vec3(0, -1, 0),
    },
    {
      id: 'top-right',
      start: vec3(sideCut, halfW, R),
      end: vec3(halfL - cornerCut, halfW, R),
      normal: vec3(0, -1, 0),
    },
    {
      id: 'left',
      start: vec3(-halfL, -halfW + cornerCut, R),
      end: vec3(-halfL, halfW - cornerCut, R),
      normal: vec3(1, 0, 0),
    },
    {
      id: 'right',
      start: vec3(halfL, -halfW + cornerCut, R),
      end: vec3(halfL, halfW - cornerCut, R),
      normal: vec3(-1, 0, 0),
    },
  ];

  const jaws: JawArc[] = [
    // Bottom-left corner pocket jaws
    {
      id: 'bottom-left-bottom',
      pocketId: 'bottom-left',
      center: vec3(-halfL + cornerCut, -halfW - rC, R),
      radius: rC,
    },
    {
      id: 'bottom-left-left',
      pocketId: 'bottom-left',
      center: vec3(-halfL - rC, -halfW + cornerCut, R),
      radius: rC,
    },
    // Bottom-right corner pocket jaws
    {
      id: 'bottom-right-bottom',
      pocketId: 'bottom-right',
      center: vec3(halfL - cornerCut, -halfW - rC, R),
      radius: rC,
    },
    {
      id: 'bottom-right-right',
      pocketId: 'bottom-right',
      center: vec3(halfL + rC, -halfW + cornerCut, R),
      radius: rC,
    },
    // Top-left corner pocket jaws
    {
      id: 'top-left-top',
      pocketId: 'top-left',
      center: vec3(-halfL + cornerCut, halfW + rC, R),
      radius: rC,
    },
    {
      id: 'top-left-left',
      pocketId: 'top-left',
      center: vec3(-halfL - rC, halfW - cornerCut, R),
      radius: rC,
    },
    // Top-right corner pocket jaws
    {
      id: 'top-right-top',
      pocketId: 'top-right',
      center: vec3(halfL - cornerCut, halfW + rC, R),
      radius: rC,
    },
    {
      id: 'top-right-right',
      pocketId: 'top-right',
      center: vec3(halfL + rC, halfW - cornerCut, R),
      radius: rC,
    },
    // Bottom-mid side pocket jaws
    {
      id: 'bottom-mid-left',
      pocketId: 'bottom-mid',
      center: vec3(-sideCut, -halfW - rS, R),
      radius: rS,
    },
    {
      id: 'bottom-mid-right',
      pocketId: 'bottom-mid',
      center: vec3(sideCut, -halfW - rS, R),
      radius: rS,
    },
    // Top-mid side pocket jaws
    {
      id: 'top-mid-left',
      pocketId: 'top-mid',
      center: vec3(-sideCut, halfW + rS, R),
      radius: rS,
    },
    {
      id: 'top-mid-right',
      pocketId: 'top-mid',
      center: vec3(sideCut, halfW + rS, R),
      radius: rS,
    },
  ];

  const cornerMouthInset = (cornerCut - rC) / 2;

  const makeCornerPocket = (
    id: 'bottom-left' | 'bottom-right' | 'top-left' | 'top-right',
    sx: -1 | 1,
    sy: -1 | 1
  ): PocketZone => ({
    id,
    kind: 'corner',
    center: vec3(
      sx * (halfL + table.cornerDropOffset),
      sy * (halfW + table.cornerDropOffset),
      R
    ),
    dropRadius: table.cornerDropRadius,
    mouthCenter: vec3(
      sx * (halfL - cornerMouthInset),
      sy * (halfW - cornerMouthInset),
      R
    ),
  });

  const makeSidePocket = (id: 'bottom-mid' | 'top-mid', sy: -1 | 1): PocketZone => ({
    id,
    kind: 'side',
    center: vec3(0, sy * (halfW + table.sideDropOffset), R),
    dropRadius: table.sideDropRadius,
    mouthCenter: vec3(0, sy * halfW, R),
  });

  const pockets: PocketZone[] = [
    makeCornerPocket('bottom-left', -1, -1),
    makeSidePocket('bottom-mid', -1),
    makeCornerPocket('bottom-right', 1, -1),
    makeCornerPocket('top-left', -1, 1),
    makeSidePocket('top-mid', 1),
    makeCornerPocket('top-right', 1, 1),
  ];

  const overhang = table.railNoseOverhang;
  const outer = table.railOuterWidth;
  const railHeight = table.railTopHeight;

  const railBoxes: RailBox[] = [
    {
      id: 'bottom',
      minX: -halfL - outer,
      maxX: halfL + outer,
      minY: -halfW - outer,
      maxY: -halfW - overhang,
      height: railHeight,
    },
    {
      id: 'top',
      minX: -halfL - outer,
      maxX: halfL + outer,
      minY: halfW + overhang,
      maxY: halfW + outer,
      height: railHeight,
    },
    {
      id: 'left',
      minX: -halfL - outer,
      maxX: -halfL - overhang,
      minY: -halfW - outer,
      maxY: halfW + outer,
      height: railHeight,
    },
    {
      id: 'right',
      minX: halfL + overhang,
      maxX: halfL + outer,
      minY: -halfW - outer,
      maxY: halfW + outer,
      height: railHeight,
    },
  ];

  const cushionHeight = table.cushionNoseHeight;
  const cushionBoxes: CushionBox[] = cushions.map((c) => {
    const segMinX = Math.min(c.start.x, c.end.x);
    const segMaxX = Math.max(c.start.x, c.end.x);
    const segMinY = Math.min(c.start.y, c.end.y);
    const segMaxY = Math.max(c.start.y, c.end.y);
    const outX = -c.normal.x * overhang;
    const outY = -c.normal.y * overhang;

    return {
      id: c.id,
      minX: Math.min(segMinX, segMinX + outX),
      maxX: Math.max(segMaxX, segMaxX + outX),
      minY: Math.min(segMinY, segMinY + outY),
      maxY: Math.max(segMaxY, segMaxY + outY),
      height: cushionHeight,
    };
  });

  return {
    halfLength: halfL,
    halfWidth: halfW,
    cushions,
    jaws,
    pockets,
    railBoxes,
    cushionBoxes,
  };
}
