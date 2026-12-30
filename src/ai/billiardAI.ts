import type { PhysicsConfig } from '../config/physicsConfig.js';
import type { TableConfig } from '../config/tableConfig.js';
import {
  BilliardPhysicsEngine,
  clamp,
  cloneBallState,
  degToRad,
  evaluateCueConstraints,
  powerToCueSpeed,
  type BallState,
  type PocketId,
  type PocketZone,
  type ShotEventLog,
  type TableGeometry,
  type TipOffsetNormalized,
} from '../physics/index.js';
import type {
  BreakEightChoice,
  BreakFoulChoice,
  MatchStateSummary,
  TargetGroup,
} from '../rules/types.js';
import { clampBallPositionOnTable } from '../ui/inputController.js';

export type AIDifficulty = 'easy' | 'medium' | 'pro';

export interface AIDifficultyProfile {
  id: AIDifficulty;
  label: string;
  description: string;
  aimNoiseDeg: number;
  powerNoise: number;
  maxVerifiedCandidates: number;
  usesSpinControl: boolean;
  usesPositionEvaluation: boolean;
  thinkingDelayMs: number;
}

export const AI_DIFFICULTY_PROFILES: Record<AIDifficulty, AIDifficultyProfile> = {
  easy: {
    id: 'easy',
    label: '新手 AI',
    description: '基础直球进攻，不使用复杂杆法，瞄准和力度具有自然误差',
    aimNoiseDeg: 2.0,
    powerNoise: 0.12,
    maxVerifiedCandidates: 3,
    usesSpinControl: false,
    usesPositionEvaluation: false,
    thinkingDelayMs: 650,
  },
  medium: {
    id: 'medium',
    label: '进阶 AI',
    description: '较稳健的准度与高中低杆控制，能兼顾进攻与防守路线',
    aimNoiseDeg: 0.65,
    powerNoise: 0.05,
    maxVerifiedCandidates: 7,
    usesSpinControl: true,
    usesPositionEvaluation: false,
    thinkingDelayMs: 850,
  },
  pro: {
    id: 'pro',
    label: '职业大师 AI',
    description: '职业级准度、加塞控球与下一颗目标球走位评估，擅长解球与清台',
    aimNoiseDeg: 0.12,
    powerNoise: 0.018,
    maxVerifiedCandidates: 12,
    usesSpinControl: true,
    usesPositionEvaluation: true,
    thinkingDelayMs: 1050,
  },
};

export interface AIDecision {
  placement?: { x: number; y: number };
  calledPocket?: PocketId;
  aimAngle: number;
  powerNormalized: number;
  cueSpeed: number;
  tipOffset: TipOffsetNormalized;
  targetBallId: number | null;
  targetPocketId: PocketId | null;
  strategy: 'break' | 'pot' | 'safety' | 'kick';
  description: string;
}

interface Vec2 {
  x: number;
  y: number;
}

interface PotCandidate {
  placement?: Vec2;
  target: BallState;
  pocket: PocketZone;
  aimAngle: number;
  potDirAngle: number;
  powerNormalized: number;
  cosCut: number;
  entryCos: number;
  aimDist: number;
  potDist: number;
  heuristicScore: number;
}

interface VerifiedShot {
  placement?: Vec2;
  aimAngle: number;
  powerNormalized: number;
  tipOffset: TipOffsetNormalized;
  targetBallId: number | null;
  targetPocketId: PocketId | null;
  strategy: 'pot' | 'safety' | 'kick';
  score: number;
  /** True when the verified un-noised shot satisfied all CBSA rules including post-contact cushion/pot */
  fullyLegal?: boolean;
}

const AI_COARSE_SIM_SUBSTEP_HZ = 240;
const AI_EXACT_MIN_SUBSTEP_HZ = 480;
const AI_SIM_MAX_DURATION_SEC = 12;
const CLEARANCE_RADIUS_MULT = 1.95;
const MIN_COS_CUT = 0.16;
const PLACEMENT_MARGIN = 0.001;
const POST_NOISE_RETRY_SCALES = [1.0, 0.5, 0.25, 0.125] as const;

const POCKET_NAMES: Record<PocketId, string> = {
  'bottom-left': '左下底袋',
  'bottom-mid': '下中袋',
  'bottom-right': '右下底袋',
  'top-left': '左上底袋',
  'top-mid': '上中袋',
  'top-right': '右上底袋',
};

function wrapAngleRad(angle: number): number {
  if (!Number.isFinite(angle)) {
    return 0;
  }
  let wrapped = (angle + Math.PI) % (2 * Math.PI);
  if (wrapped < 0) {
    wrapped += 2 * Math.PI;
  }
  return wrapped - Math.PI;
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

function formatBallLabel(ballId: number | null): string {
  if (ballId === null) {
    return '目标球';
  }
  return ballId === 8 ? '黑8' : `${ballId}号球`;
}

function describeSpin(tip: TipOffsetNormalized): string {
  const absA = Math.abs(tip.a);
  if (absA > 0.08) {
    const side = tip.a > 0 ? '右塞' : '左塞';
    if (tip.b > 0.15) {
      return `高杆${side}`;
    }
    if (tip.b < -0.15) {
      return `低杆${side}`;
    }
    return `中杆${side}`;
  }

  if (tip.b > 0.28) {
    return '高杆';
  }
  if (tip.b > 0.1) {
    return '中高杆';
  }
  if (tip.b < -0.28) {
    return '低杆';
  }
  if (tip.b < -0.1) {
    return '中低杆';
  }
  return '中杆';
}

function buildDescription(
  profile: AIDifficultyProfile,
  strategy: AIDecision['strategy'],
  tipOffset: TipOffsetNormalized,
  targetBallId: number | null,
  targetPocketId: PocketId | null
): string {
  if (strategy === 'break') {
    return `${profile.label}：大力冲球开球`;
  }
  const spin = describeSpin(tipOffset);
  const ballText = formatBallLabel(targetBallId);

  if (strategy === 'pot' && targetPocketId !== null) {
    return `${profile.label}：${spin}进攻 ${ballText} → ${POCKET_NAMES[targetPocketId]}`;
  }
  if (strategy === 'kick') {
    return `${profile.label}：一库解球 ${ballText}`;
  }
  return `${profile.label}：${spin}防守安全球（${ballText}）`;
}

function getPocketAimPoint(pocket: PocketZone): Vec2 {
  const wMouth = pocket.kind === 'side' ? 0.48 : 0.65;
  const wCenter = 1 - wMouth;
  return {
    x: pocket.mouthCenter.x * wMouth + pocket.center.x * wCenter,
    y: pocket.mouthCenter.y * wMouth + pocket.center.y * wCenter,
  };
}

function computePocketEntryCos(pocket: PocketZone, potDirX: number, potDirY: number): number {
  if (pocket.kind === 'side') {
    const outY = pocket.center.y >= 0 ? 1 : -1;
    return potDirY * outY;
  }
  const ox = pocket.center.x - pocket.mouthCenter.x;
  const oy = pocket.center.y - pocket.mouthCenter.y;
  const oLen = Math.hypot(ox, oy);
  if (oLen <= 1e-9) {
    return 0.7;
  }
  return (potDirX * ox + potDirY * oy) / oLen;
}

function pointToSegmentDistSq(p: Vec2, a: Vec2, b: Vec2): number {
  const abx = b.x - a.x;
  const aby = b.y - a.y;
  const lenSq = abx * abx + aby * aby;
  if (lenSq <= 1e-12) {
    const dx = p.x - a.x;
    const dy = p.y - a.y;
    return dx * dx + dy * dy;
  }
  const t = clamp(((p.x - a.x) * abx + (p.y - a.y) * aby) / lenSq, 0, 1);
  const cx = a.x + t * abx;
  const cy = a.y + t * aby;
  const dx = p.x - cx;
  const dy = p.y - cy;
  return dx * dx + dy * dy;
}

function segmentClear(
  a: Vec2,
  b: Vec2,
  balls: readonly BallState[],
  ignoreIds: ReadonlySet<number>,
  clearanceRadius: number
): boolean {
  const minDistSq = clearanceRadius * clearanceRadius;
  for (let i = 0; i < balls.length; i += 1) {
    const ball = balls[i];
    if (ball.pocketed || ignoreIds.has(ball.id)) {
      continue;
    }
    if (pointToSegmentDistSq(ball.position, a, b) < minDistSq) {
      return false;
    }
  }
  return true;
}

function getAllLegalTargetBalls(
  balls: readonly BallState[],
  matchState: MatchStateSummary
): BallState[] {
  const activeObjects = balls.filter((b) => !b.pocketed && b.id !== 0);

  if (matchState.requiresPocketCall) {
    return activeObjects.filter((b) => b.id === 8);
  }

  const myGroup = matchState.playerGroups[matchState.currentPlayer];

  if (matchState.tableOpen || myGroup === null) {
    return activeObjects.filter((b) => b.id !== 8);
  }

  const groupBalls = activeObjects.filter((b) => groupOfBallId(b.id) === myGroup);
  if (groupBalls.length > 0) {
    return groupBalls;
  }

  return activeObjects.filter((b) => b.id === 8);
}

function getLegalTargetBalls(
  balls: readonly BallState[],
  matchState: MatchStateSummary,
  table: TableConfig
): BallState[] {
  const legal = getAllLegalTargetBalls(balls, matchState);
  if (matchState.phase === 'playing' && matchState.ballInHand === 'behind-head-string') {
    const outsideKitchen = legal.filter((b) => b.position.x > table.headStringX + 1e-4);
    if (outsideKitchen.length > 0) {
      return outsideKitchen;
    }
  }
  return legal;
}

function isValidPlacement(
  pos: Vec2,
  balls: readonly BallState[],
  matchState: MatchStateSummary,
  table: TableConfig,
  geometry: TableGeometry
): boolean {
  if (!Number.isFinite(pos.x) || !Number.isFinite(pos.y)) {
    return false;
  }
  const R = table.ballRadius;
  const halfL = table.length * 0.5;
  const halfW = table.width * 0.5;
  const maxX =
    matchState.ballInHand === 'behind-head-string'
      ? Math.min(halfL - R, table.headStringX - 1e-4)
      : halfL - R;

  if (
    pos.x < -halfL + R + 1e-5 ||
    pos.x > maxX + 1e-6 ||
    pos.y < -halfW + R + 1e-5 ||
    pos.y > halfW - R - 1e-5
  ) {
    return false;
  }

  const minBallDist = 2 * R + 0.0005;
  for (let i = 0; i < balls.length; i += 1) {
    const ball = balls[i];
    if (ball.pocketed || ball.id === 0) {
      continue;
    }
    if (Math.hypot(pos.x - ball.position.x, pos.y - ball.position.y) < minBallDist) {
      return false;
    }
  }

  for (let i = 0; i < geometry.pockets.length; i += 1) {
    const pocket = geometry.pockets[i];
    if (
      Math.hypot(pos.x - pocket.center.x, pos.y - pocket.center.y) <=
      pocket.dropRadius + 0.005
    ) {
      return false;
    }
  }

  for (let i = 0; i < geometry.jaws.length; i += 1) {
    const jaw = geometry.jaws[i];
    if (Math.hypot(pos.x - jaw.center.x, pos.y - jaw.center.y) < R + jaw.radius + 0.0005) {
      return false;
    }
  }

  return true;
}

function clampAndValidatePlacement(
  raw: Vec2,
  balls: readonly BallState[],
  matchState: MatchStateSummary,
  table: TableConfig,
  geometry: TableGeometry
): Vec2 | null {
  const R = table.ballRadius;
  const halfL = table.length * 0.5;
  const halfW = table.width * 0.5;
  const maxX =
    matchState.ballInHand === 'behind-head-string'
      ? Math.min(halfL - R - PLACEMENT_MARGIN, table.headStringX - 0.001)
      : halfL - R - PLACEMENT_MARGIN;
  const minX = -halfL + R + PLACEMENT_MARGIN;
  const minY = -halfW + R + PLACEMENT_MARGIN;
  const maxY = halfW - R - PLACEMENT_MARGIN;

  let cand = clampBallPositionOnTable(
    clamp(raw.x, minX, maxX),
    clamp(raw.y, minY, maxY),
    0,
    balls,
    table
  );

  if (matchState.ballInHand === 'behind-head-string' && cand.x > maxX) {
    // Re-clamp inside kitchen and resolve overlaps strictly within kitchen
    let cx = clamp(cand.x, minX, maxX);
    let cy = clamp(cand.y, minY, maxY);
    const minDist = 2 * R + 0.001;

    for (let iter = 0; iter < 12; iter += 1) {
      let moved = false;
      for (const other of balls) {
        if (other.pocketed || other.id === 0) {
          continue;
        }
        const dx = cx - other.position.x;
        const dy = cy - other.position.y;
        const dist = Math.hypot(dx, dy);
        if (dist < minDist) {
          if (dist > 1e-9) {
            cx = other.position.x + (dx / dist) * minDist;
            cy = other.position.y + (dy / dist) * minDist;
          } else {
            cx -= minDist;
          }
          cx = clamp(cx, minX, maxX);
          cy = clamp(cy, minY, maxY);
          moved = true;
        }
      }
      if (!moved) {
        break;
      }
    }
    cand = { x: cx, y: cy };
  }

  return isValidPlacement(cand, balls, matchState, table, geometry) ? cand : null;
}

function findSafeFallbackPlacement(
  balls: readonly BallState[],
  matchState: MatchStateSummary,
  table: TableConfig,
  geometry: TableGeometry
): Vec2 {
  const halfL = table.length * 0.5;
  const halfW = table.width * 0.5;
  const R = table.ballRadius;
  const preferred: Vec2[] = [
    { x: table.headStringX - 0.05, y: 0 },
    { x: table.headStringX - 0.05, y: 0.22 },
    { x: table.headStringX - 0.05, y: -0.22 },
    { x: table.headStringX - 0.28, y: 0 },
    { x: table.headStringX - 0.28, y: 0.25 },
    { x: table.headStringX - 0.28, y: -0.25 },
  ];

  for (const pt of preferred) {
    const valid = clampAndValidatePlacement(pt, balls, matchState, table, geometry);
    if (valid !== null) {
      return valid;
    }
  }

  const maxX =
    matchState.ballInHand === 'behind-head-string'
      ? table.headStringX - 0.005
      : halfL - R - 0.04;
  const minX = -halfL + R + 0.04;
  const step = 2.4 * R;

  for (let x = maxX; x >= minX; x -= step) {
    for (let y = -halfW + R + 0.06; y <= halfW - R - 0.06; y += step) {
      const candidate = { x, y };
      if (isValidPlacement(candidate, balls, matchState, table, geometry)) {
        return candidate;
      }
    }
  }

  return { x: table.headStringX - 0.05, y: 0 };
}

function applyCuePlacement(
  balls: BallState[],
  placement: Vec2,
  table: TableConfig
): BallState {
  let cueBall = balls.find((b) => b.id === 0);
  if (!cueBall) {
    cueBall = {
      id: 0,
      group: 'cue',
      position: { x: placement.x, y: placement.y, z: table.ballRadius },
      velocity: { x: 0, y: 0, z: 0 },
      angularVelocity: { x: 0, y: 0, z: 0 },
      orientation: { x: 0, y: 0, z: 0, w: 1 },
      pocketed: false,
      pocketId: null,
      motionMode: 'stationary',
    };
    balls.unshift(cueBall);
  } else {
    cueBall.pocketed = false;
    cueBall.pocketId = null;
    cueBall.position.x = placement.x;
    cueBall.position.y = placement.y;
    cueBall.position.z = table.ballRadius;
    cueBall.velocity.x = 0;
    cueBall.velocity.y = 0;
    cueBall.velocity.z = 0;
    cueBall.angularVelocity.x = 0;
    cueBall.angularVelocity.y = 0;
    cueBall.angularVelocity.z = 0;
    cueBall.motionMode = 'stationary';
  }
  return cueBall;
}

function generateBallInHandPlacements(
  balls: readonly BallState[],
  legalTargets: readonly BallState[],
  matchState: MatchStateSummary,
  table: TableConfig,
  geometry: TableGeometry
): Vec2[] {
  const R = table.ballRadius;
  const rawCandidates: Vec2[] = [];
  const behindHeadString = matchState.ballInHand === 'behind-head-string';
  const kitchenX = table.headStringX - 0.02;

  for (const target of legalTargets) {
    for (const pocket of geometry.pockets) {
      const aimPt = getPocketAimPoint(pocket);
      const dx = aimPt.x - target.position.x;
      const dy = aimPt.y - target.position.y;
      const potDist = Math.hypot(dx, dy);
      if (potDist <= 1e-4) {
        continue;
      }
      const potDirX = dx / potDist;
      const potDirY = dy / potDist;
      const entryCos = computePocketEntryCos(pocket, potDirX, potDirY);
      const minEntry = pocket.kind === 'side' ? 0.3 : 0.44;
      if (entryCos < minEntry) {
        continue;
      }

      const ignoreTargetOnly = new Set<number>([0, target.id]);
      if (!segmentClear(target.position, aimPt, balls, ignoreTargetOnly, CLEARANCE_RADIUS_MULT * R)) {
        continue;
      }

      const ghostX = target.position.x - 2 * R * potDirX;
      const ghostY = target.position.y - 2 * R * potDirY;

      if (behindHeadString) {
        // Prefer exact straight-in kitchen line intersection when shooting forward out of kitchen
        if (potDirX > 0.12) {
          const tLine = (ghostX - kitchenX) / potDirX;
          if (tLine >= 0.08) {
            rawCandidates.push({
              x: kitchenX,
              y: ghostY - tLine * potDirY,
            });
          }
        }
        // Also try fixed distances behind ghost ball (in case target is near kitchen)
        rawCandidates.push({
          x: ghostX - 0.38 * potDirX,
          y: ghostY - 0.38 * potDirY,
        });
        rawCandidates.push({
          x: ghostX - 0.25 * potDirX,
          y: ghostY - 0.25 * potDirY,
        });
        rawCandidates.push({
          x: kitchenX,
          y: clamp(ghostY, -table.width * 0.5 + R + 0.05, table.width * 0.5 - R - 0.05),
        });
      } else {
        rawCandidates.push({
          x: ghostX - 0.38 * potDirX,
          y: ghostY - 0.38 * potDirY,
        });
        rawCandidates.push({
          x: ghostX - 0.25 * potDirX,
          y: ghostY - 0.25 * potDirY,
        });
        rawCandidates.push({
          x: ghostX - 0.52 * potDirX,
          y: ghostY - 0.52 * potDirY,
        });
      }
    }
  }

  rawCandidates.push(
    { x: table.headStringX - 0.05, y: 0 },
    { x: table.headStringX - 0.05, y: 0.22 },
    { x: table.headStringX - 0.05, y: -0.22 }
  );

  const uniqueValid: Vec2[] = [];
  for (const raw of rawCandidates) {
    const valid = clampAndValidatePlacement(raw, balls, matchState, table, geometry);
    if (valid === null) {
      continue;
    }
    const duplicate = uniqueValid.some(
      (existing) => Math.hypot(existing.x - valid.x, existing.y - valid.y) < 0.025
    );
    if (!duplicate) {
      uniqueValid.push(valid);
    }
  }

  if (uniqueValid.length === 0) {
    uniqueValid.push(findSafeFallbackPlacement(balls, matchState, table, geometry));
  }

  return uniqueValid;
}

function computeGhostBallWithCIT(
  cuePos: Vec2,
  targetPos: Vec2,
  potDirX: number,
  potDirY: number,
  radius: number,
  config: PhysicsConfig
): { ghostPos: Vec2; aimAngle: number; aimDist: number; cosCut: number } | null {
  const desiredAngle = Math.atan2(potDirY, potDirX);
  let normalAngle = desiredAngle;
  const mu = Math.max(0, config.ballBallFriction);
  const stickScale = 2 / (7 * (1 + clamp(config.ballBallRestitution, 0, 1)));

  let ghostX = targetPos.x - 2 * radius * potDirX;
  let ghostY = targetPos.y - 2 * radius * potDirY;
  let aimVecX = ghostX - cuePos.x;
  let aimVecY = ghostY - cuePos.y;
  let aimDist = Math.hypot(aimVecX, aimVecY);
  if (aimDist <= 1e-4) {
    return null;
  }

  // Two fixed-point iterations match collision.ts exact Coulomb CIT throw angle:
  //   tan(throw) = clamp(2 / (7 * (1 + e_bb)) * (vRelT / vRelN), -mu_bb, +mu_bb)
  for (let iter = 0; iter < 2; iter += 1) {
    const nx = Math.cos(normalAngle);
    const ny = Math.sin(normalAngle);
    ghostX = targetPos.x - 2 * radius * nx;
    ghostY = targetPos.y - 2 * radius * ny;
    aimVecX = ghostX - cuePos.x;
    aimVecY = ghostY - cuePos.y;
    aimDist = Math.hypot(aimVecX, aimVecY);
    if (aimDist <= 1e-4) {
      return null;
    }

    const aimDirX = aimVecX / aimDist;
    const aimDirY = aimVecY / aimDist;
    const vN = aimDirX * nx + aimDirY * ny;
    if (vN <= MIN_COS_CUT) {
      return null;
    }

    if (mu <= 1e-9) {
      break;
    }

    // Contact tangent t = z_hat x n = (-ny, nx)
    const vT = aimDirX * -ny + aimDirY * nx;
    const throwRatio = clamp(stickScale * (vT / vN), -mu, mu);
    normalAngle = desiredAngle - Math.atan(throwRatio);
  }

  const finalNx = Math.cos(normalAngle);
  const finalNy = Math.sin(normalAngle);
  ghostX = targetPos.x - 2 * radius * finalNx;
  ghostY = targetPos.y - 2 * radius * finalNy;
  aimVecX = ghostX - cuePos.x;
  aimVecY = ghostY - cuePos.y;
  aimDist = Math.hypot(aimVecX, aimVecY);
  if (aimDist <= 1e-4) {
    return null;
  }

  const aimDirX = aimVecX / aimDist;
  const aimDirY = aimVecY / aimDist;
  const cosCut = aimDirX * finalNx + aimDirY * finalNy;
  if (cosCut <= MIN_COS_CUT) {
    return null;
  }

  return {
    ghostPos: { x: ghostX, y: ghostY },
    aimAngle: Math.atan2(aimDirY, aimDirX),
    aimDist,
    cosCut,
  };
}

function generatePotCandidatesFromCuePos(
  cuePos: Vec2,
  placement: Vec2 | undefined,
  balls: readonly BallState[],
  legalTargets: readonly BallState[],
  table: TableConfig,
  geometry: TableGeometry,
  config: PhysicsConfig
): PotCandidate[] {
  const R = table.ballRadius;
  const halfL = table.length * 0.5;
  const halfW = table.width * 0.5;
  const clearance = CLEARANCE_RADIUS_MULT * R;
  const candidates: PotCandidate[] = [];

  for (const target of legalTargets) {
    for (const pocket of geometry.pockets) {
      const aimPt = getPocketAimPoint(pocket);
      const toPocketX = aimPt.x - target.position.x;
      const toPocketY = aimPt.y - target.position.y;
      const potDist = Math.hypot(toPocketX, toPocketY);
      if (potDist <= 1e-4) {
        continue;
      }

      const potDirX = toPocketX / potDist;
      const potDirY = toPocketY / potDist;
      const entryCos = computePocketEntryCos(pocket, potDirX, potDirY);
      const minEntry = pocket.kind === 'side' ? 0.28 : 0.42;
      if (entryCos < minEntry) {
        continue;
      }

      const ghostSolved = computeGhostBallWithCIT(
        cuePos,
        target.position,
        potDirX,
        potDirY,
        R,
        config
      );
      if (ghostSolved === null) {
        continue;
      }

      const { ghostPos, aimAngle, aimDist, cosCut } = ghostSolved;
      if (
        Math.abs(ghostPos.x) > halfL - R + 0.008 ||
        Math.abs(ghostPos.y) > halfW - R + 0.008
      ) {
        continue;
      }

      const ignorePair = new Set<number>([0, target.id]);
      if (!segmentClear(cuePos, ghostPos, balls, ignorePair, clearance)) {
        continue;
      }
      if (!segmentClear(target.position, aimPt, balls, ignorePair, clearance)) {
        continue;
      }

      const totalDist = aimDist + potDist;
      const cutBoost = 1 / Math.max(0.35, cosCut);
      const powerNormalized = clamp(
        0.22 + totalDist * 0.085 + (cutBoost - 1) * 0.14,
        0.24,
        0.72
      );

      // Slight penalty if cue ball sits right next to a rail during ball-in-hand placement
      let railClearancePenalty = 0;
      if (placement !== undefined) {
        const distRail = Math.min(
          halfL - R - Math.abs(cuePos.x),
          halfW - R - Math.abs(cuePos.y)
        );
        if (distRail < 0.04) {
          railClearancePenalty = (0.04 - distRail) * 120;
        }
      }

      const heuristicScore =
        cosCut * 55 +
        entryCos * (pocket.kind === 'corner' ? 14 : 18) +
        (pocket.kind === 'corner' ? 4 : 0) -
        aimDist * 10 -
        potDist * 14 -
        railClearancePenalty;

      candidates.push({
        placement,
        target,
        pocket,
        aimAngle,
        potDirAngle: Math.atan2(potDirY, potDirX),
        powerNormalized,
        cosCut,
        entryCos,
        aimDist,
        potDist,
        heuristicScore,
      });
    }
  }

  return candidates;
}

function resolveSpinAndAimForConstraints(
  cueBall: BallState,
  allBalls: readonly BallState[],
  rawAimAngle: number,
  requestedTip: TipOffsetNormalized,
  table: TableConfig,
  geometry: TableGeometry,
  config: PhysicsConfig
): { aimAngle: number; tipOffset: TipOffsetNormalized; obstructed: boolean; wouldMiscue: boolean } {
  const squirtComp1 = config.enableSquirt ? requestedTip.a * config.squirtFactor : 0;
  let aimAngle = wrapAngleRad(rawAimAngle - squirtComp1);
  let constraints = evaluateCueConstraints(
    cueBall,
    allBalls,
    aimAngle,
    requestedTip,
    table,
    geometry,
    config
  );
  let tipOffset = { ...constraints.clampedTipOffset };

  if (config.enableSquirt && Math.abs(tipOffset.a - requestedTip.a) > 1e-3) {
    aimAngle = wrapAngleRad(rawAimAngle - tipOffset.a * config.squirtFactor);
    constraints = evaluateCueConstraints(
      cueBall,
      allBalls,
      aimAngle,
      tipOffset,
      table,
      geometry,
      config
    );
    tipOffset = { ...constraints.clampedTipOffset };
  }

  return {
    aimAngle,
    tipOffset,
    obstructed: constraints.obstructed,
    wouldMiscue: constraints.wouldMiscue,
  };
}

function getSpinVariantsForProfile(
  profile: AIDifficultyProfile,
  fullSet: boolean
): TipOffsetNormalized[] {
  if (!profile.usesSpinControl) {
    return [{ a: 0, b: 0 }];
  }
  if (!profile.usesPositionEvaluation || !fullSet) {
    return [
      { a: 0, b: 0 },
      { a: 0, b: 0.35 },
      { a: 0, b: -0.35 },
    ];
  }
  return [
    { a: 0, b: 0 },
    { a: 0, b: 0.35 },
    { a: 0, b: -0.35 },
    { a: 0.22, b: 0.18 },
    { a: -0.22, b: 0.18 },
  ];
}

function evaluateNextPositionBonus(
  afterBalls: readonly BallState[],
  pottedTargetId: number,
  matchState: MatchStateSummary,
  table: TableConfig,
  geometry: TableGeometry,
  config: PhysicsConfig
): number {
  if (pottedTargetId === 8) {
    return 35;
  }

  const cueBall = afterBalls.find((b) => b.id === 0);
  if (!cueBall || cueBall.pocketed) {
    return -50;
  }

  const myGroup: TargetGroup | null = matchState.tableOpen
    ? groupOfBallId(pottedTargetId)
    : matchState.playerGroups[matchState.currentPlayer];

  const activeObjects = afterBalls.filter((b) => !b.pocketed && b.id !== 0);
  let nextTargets: BallState[];
  if (myGroup === null) {
    nextTargets = activeObjects.filter((b) => b.id !== 8);
  } else {
    const remainingOwn = activeObjects.filter((b) => groupOfBallId(b.id) === myGroup);
    nextTargets =
      remainingOwn.length > 0 ? remainingOwn : activeObjects.filter((b) => b.id === 8);
  }

  if (nextTargets.length === 0) {
    return 15;
  }

  const nextCandidates = generatePotCandidatesFromCuePos(
    cueBall.position,
    undefined,
    afterBalls,
    nextTargets,
    table,
    geometry,
    config
  );

  let bestNextRaw = -Infinity;
  for (const next of nextCandidates) {
    if (next.cosCut < 0.25) {
      continue;
    }
    if (next.heuristicScore > bestNextRaw) {
      bestNextRaw = next.heuristicScore;
    }
  }

  const R = table.ballRadius;
  const distToRail = Math.min(
    table.length * 0.5 - R - Math.abs(cueBall.position.x),
    table.width * 0.5 - R - Math.abs(cueBall.position.y)
  );
  const railPenalty = distToRail < 0.03 ? 5 : 0;

  if (!Number.isFinite(bestNextRaw)) {
    return -railPenalty;
  }

  // Map heuristic score (~[0, 68]) smoothly into [0, 35]
  const normalizedBonus = clamp(((bestNextRaw + 10) / 72) * 35, 0, 35);
  return Math.max(0, normalizedBonus - railPenalty);
}

function didCommitKitchenFoul(
  log: ShotEventLog,
  ballsBeforeShot: readonly BallState[],
  matchState: MatchStateSummary,
  table: TableConfig
): boolean {
  if (
    matchState.phase !== 'playing' ||
    matchState.ballInHand !== 'behind-head-string' ||
    log.firstBallHitId === null
  ) {
    return false;
  }

  const legalBefore = getAllLegalTargetBalls(ballsBeforeShot, matchState);
  const hasOutside = legalBefore.some((b) => b.position.x > table.headStringX + 1e-5);
  if (!hasOutside) {
    return false;
  }

  const firstHitBall = ballsBeforeShot.find(
    (b) => !b.pocketed && b.id === log.firstBallHitId
  );
  if (!firstHitBall || firstHitBall.position.x > table.headStringX + 1e-5) {
    return false;
  }

  for (const ev of log.events) {
    if (ev.type === 'ball-ball' && (ev.ballA === 0 || ev.ballB === 0)) {
      break;
    }
    if (
      (ev.type === 'ball-cushion' || ev.type === 'ball-jaw') &&
      ev.ballId === 0 &&
      ev.contactPoint.x > table.headStringX + 1e-5
    ) {
      return false;
    }
  }

  return true;
}

function isSimulatedShotFoul(
  log: ShotEventLog,
  workBalls: readonly BallState[],
  matchState: MatchStateSummary,
  table: TableConfig,
  legalIds: ReadonlySet<number>,
  calledPocket: PocketId | undefined,
  requirePostCushion: boolean
): boolean {
  if (log.miscue) {
    return true;
  }
  if (log.pocketedBalls.some((p) => p.ballId === 0)) {
    return true;
  }
  if (log.firstBallHitId === null || !legalIds.has(log.firstBallHitId)) {
    return true;
  }
  if (didCommitKitchenFoul(log, workBalls, matchState, table)) {
    return true;
  }

  const eightPocket = log.pocketedBalls.find((p) => p.ballId === 8);
  if (eightPocket !== undefined) {
    if (!matchState.requiresPocketCall) {
      return true;
    }
    if (calledPocket !== undefined && eightPocket.pocketId !== calledPocket) {
      return true;
    }
  }

  if (requirePostCushion) {
    const anyObjectOrEightPocketed = log.pocketedBalls.some((p) => p.ballId !== 0);
    if (!anyObjectOrEightPocketed && log.cushionHitAfterContactBallIds.length === 0) {
      return true;
    }
  }

  return false;
}

function verifyPotCandidates(
  candidates: readonly PotCandidate[],
  baseBalls: readonly BallState[],
  matchState: MatchStateSummary,
  table: TableConfig,
  geometry: TableGeometry,
  config: PhysicsConfig,
  profile: AIDifficultyProfile,
  coarseSimEngine: BilliardPhysicsEngine,
  exactSimEngine: BilliardPhysicsEngine
): VerifiedShot | null {
  const topCandidates = candidates.slice(0, profile.maxVerifiedCandidates);
  let bestVerified: VerifiedShot | null = null;
  let fullSpinUsedCount = 0;
  let cleanCandidatesFound = 0;
  const maxFullSpinCandidates = profile.usesPositionEvaluation ? 3 : 2;
  const usesExactOnly =
    coarseSimEngine === exactSimEngine ||
    coarseSimEngine.config.substepFrequency >= exactSimEngine.config.substepFrequency;

  for (let i = 0; i < topCandidates.length; i += 1) {
    const cand = topCandidates[i];

    // Optimistic upper-bound pruning: skip candidates that cannot beat bestVerified
    // even with ideal next-ball position and zero jaw contact.
    if (bestVerified !== null) {
      const optimisticUpper =
        100 +
        cand.cosCut * 22 +
        cand.entryCos * 12 -
        (cand.aimDist + cand.potDist) * 4 +
        (profile.usesPositionEvaluation ? 35 : 0) +
        4;
      if (bestVerified.score >= optimisticUpper) {
        continue;
      }

      // Early short-circuit once an excellent confirmed pot is already secured
      if (profile.id === 'easy') {
        break;
      }
      if (
        profile.id === 'medium' &&
        (bestVerified.score >= 122 || (cleanCandidatesFound >= 2 && bestVerified.score >= 114))
      ) {
        break;
      }
      if (
        profile.id === 'pro' &&
        (bestVerified.score >= 146 || (cleanCandidatesFound >= 3 && bestVerified.score >= 132))
      ) {
        break;
      }
    }

    const workBalls = baseBalls.map(cloneBallState);
    const cueBall =
      cand.placement !== undefined
        ? applyCuePlacement(workBalls, cand.placement, table)
        : workBalls.find((b) => b.id === 0);

    if (!cueBall || cueBall.pocketed) {
      continue;
    }

    type ResolvedSpin = ReturnType<typeof resolveSpinAndAimForConstraints>;
    type SimOutcome = {
      aimAngle: number;
      tipOffset: TipOffsetNormalized;
      log: ShotEventLog;
      afterBalls: readonly BallState[];
      cleanPot: boolean;
      hitTargetFirst: boolean;
      scratched: boolean;
    };

    const runSim = (
      engine: BilliardPhysicsEngine,
      rawAngle: number,
      powerNorm: number,
      reqTip: TipOffsetNormalized,
      preResolved?: ResolvedSpin
    ): SimOutcome | null => {
      const resolved =
        preResolved ??
        resolveSpinAndAimForConstraints(
          cueBall,
          workBalls,
          rawAngle,
          reqTip,
          table,
          geometry,
          config
        );
      if (resolved.wouldMiscue) {
        return null;
      }

      engine.setBalls(workBalls);
      engine.strikeCueBall({
        aimAngle: resolved.aimAngle,
        cueSpeed: powerToCueSpeed(powerNorm, config),
        tipOffset: resolved.tipOffset,
        enforceConstraints: true,
        allowMiscue: false,
      });
      const log = engine.simulateUntilRest(AI_SIM_MAX_DURATION_SEC);
      const afterBalls = engine.getBalls();
      const scratched = log.pocketedBalls.some((p) => p.ballId === 0);
      const earlyEight =
        cand.target.id !== 8 && log.pocketedBalls.some((p) => p.ballId === 8);
      const targetPotted = log.pocketedBalls.some(
        (p) => p.ballId === cand.target.id && p.pocketId === cand.pocket.id
      );
      const hitTargetFirst = log.firstBallHitId === cand.target.id;
      const kitchenFoul = didCommitKitchenFoul(log, workBalls, matchState, table);
      const cleanPot =
        !log.miscue &&
        hitTargetFirst &&
        targetPotted &&
        !scratched &&
        !earlyEight &&
        !kitchenFoul;

      return {
        aimAngle: resolved.aimAngle,
        tipOffset: resolved.tipOffset,
        log,
        afterBalls,
        cleanPot,
        hitTargetFirst,
        scratched,
      };
    };

    const evaluateResultMetrics = (
      res: SimOutcome,
      powerNorm: number
    ): {
      shot: VerifiedShot;
      targetHitJaw: boolean;
      extraBallDelta: number;
      positionBonus: number;
    } => {
      const targetHitJaw = res.log.events.some(
        (ev) => ev.type === 'ball-jaw' && ev.ballId === cand.target.id
      );
      const myGroup = matchState.tableOpen
        ? groupOfBallId(cand.target.id)
        : matchState.playerGroups[matchState.currentPlayer];

      let extraBallDelta = 0;
      for (const p of res.log.pocketedBalls) {
        if (p.ballId === 0 || p.ballId === cand.target.id || p.ballId === 8) {
          continue;
        }
        const g = groupOfBallId(p.ballId);
        if (myGroup !== null && g === myGroup) {
          extraBallDelta += 4;
        } else if (myGroup !== null && g !== null) {
          extraBallDelta -= 3;
        }
      }

      const positionBonus = profile.usesPositionEvaluation
        ? evaluateNextPositionBonus(
            res.afterBalls,
            cand.target.id,
            matchState,
            table,
            geometry,
            config
          )
        : 0;

      const spinEffortPenalty = Math.hypot(res.tipOffset.a, res.tipOffset.b) * 3;
      const score =
        100 +
        cand.cosCut * 22 +
        cand.entryCos * 12 -
        (cand.aimDist + cand.potDist) * 4 -
        (targetHitJaw ? 14 : 0) +
        extraBallDelta +
        positionBonus -
        spinEffortPenalty;

      return {
        shot: {
          placement: cand.placement ? { ...cand.placement } : undefined,
          aimAngle: res.aimAngle,
          powerNormalized: powerNorm,
          tipOffset: { ...res.tipOffset },
          targetBallId: cand.target.id,
          targetPocketId: cand.pocket.id,
          strategy: 'pot',
          score,
          fullyLegal: true,
        },
        targetHitJaw,
        extraBallDelta,
        positionBonus,
      };
    };

    // Confirm a coarse clean pot at full gameplay substep frequency (>= 480 Hz)
    const confirmOnExactEngine = (
      rawAngle: number,
      powerNorm: number,
      reqTip: TipOffsetNormalized,
      preResolved: ResolvedSpin,
      coarseRes: SimOutcome
    ): SimOutcome | null => {
      if (usesExactOnly) {
        return coarseRes;
      }
      return runSim(exactSimEngine, rawAngle, powerNorm, reqTip, preResolved);
    };

    // 1. Always simulate neutral/clamped base spin first
    let workingAimAngle = cand.aimAngle;
    const testedTips: TipOffsetNormalized[] = [];
    let candConfirmedClean = false;
    let baseHitJawOrOpp = false;
    let basePositionBonus = 0;
    let baseScratched = false;
    let baseHitTargetFirst = false;

    const baseResolved = resolveSpinAndAimForConstraints(
      cueBall,
      workBalls,
      workingAimAngle,
      { a: 0, b: 0 },
      table,
      geometry,
      config
    );
    const baseCoarse = runSim(
      coarseSimEngine,
      workingAimAngle,
      cand.powerNormalized,
      { a: 0, b: 0 },
      baseResolved
    );

    if (baseCoarse !== null) {
      testedTips.push(baseCoarse.tipOffset);
      baseHitTargetFirst = baseCoarse.hitTargetFirst;
      baseScratched = baseCoarse.scratched;

      if (baseCoarse.cleanPot) {
        const baseExact = confirmOnExactEngine(
          workingAimAngle,
          cand.powerNormalized,
          { a: 0, b: 0 },
          baseResolved,
          baseCoarse
        );
        if (baseExact !== null && baseExact.cleanPot) {
          const metrics = evaluateResultMetrics(baseExact, cand.powerNormalized);
          candConfirmedClean = true;
          baseHitJawOrOpp = metrics.targetHitJaw || metrics.extraBallDelta < 0;
          basePositionBonus = metrics.positionBonus;
          if (bestVerified === null || metrics.shot.score > bestVerified.score) {
            bestVerified = metrics.shot;
          }
        } else if (baseExact !== null) {
          baseScratched = baseScratched || baseExact.scratched;
          // Thin jaw cut diverged between 240Hz and 480Hz: fine-tune directly on exact engine
          if (baseExact.hitTargetFirst && !baseExact.scratched && profile.id !== 'easy') {
            for (const deltaDeg of [-0.8, 0.8]) {
              const adjPotAngle = cand.potDirAngle + degToRad(deltaDeg);
              const refined = computeGhostBallWithCIT(
                cueBall.position,
                cand.target.position,
                Math.cos(adjPotAngle),
                Math.sin(adjPotAngle),
                table.ballRadius,
                config
              );
              if (refined === null) {
                continue;
              }
              const refinedExact = runSim(
                exactSimEngine,
                refined.aimAngle,
                cand.powerNormalized,
                { a: 0, b: 0 }
              );
              if (refinedExact !== null && refinedExact.cleanPot) {
                workingAimAngle = refined.aimAngle;
                const metrics = evaluateResultMetrics(refinedExact, cand.powerNormalized);
                candConfirmedClean = true;
                baseHitJawOrOpp = metrics.targetHitJaw || metrics.extraBallDelta < 0;
                basePositionBonus = metrics.positionBonus;
                if (bestVerified === null || metrics.shot.score > bestVerified.score) {
                  bestVerified = metrics.shot;
                }
                break;
              }
            }
          }
        }
      } else if (
        baseCoarse.hitTargetFirst &&
        !baseCoarse.scratched &&
        profile.id !== 'easy' &&
        (bestVerified === null || bestVerified.score < 120)
      ) {
        // Subtle distance-independent ghost-normal fine-tune (+-1.2 deg on pocket aim)
        for (const deltaDeg of [-1.2, 1.2]) {
          const adjPotAngle = cand.potDirAngle + degToRad(deltaDeg);
          const refined = computeGhostBallWithCIT(
            cueBall.position,
            cand.target.position,
            Math.cos(adjPotAngle),
            Math.sin(adjPotAngle),
            table.ballRadius,
            config
          );
          if (refined === null) {
            continue;
          }
          const refinedResolved = resolveSpinAndAimForConstraints(
            cueBall,
            workBalls,
            refined.aimAngle,
            { a: 0, b: 0 },
            table,
            geometry,
            config
          );
          const refinedCoarse = runSim(
            coarseSimEngine,
            refined.aimAngle,
            cand.powerNormalized,
            { a: 0, b: 0 },
            refinedResolved
          );
          if (refinedCoarse !== null && refinedCoarse.cleanPot) {
            const refinedExact = confirmOnExactEngine(
              refined.aimAngle,
              cand.powerNormalized,
              { a: 0, b: 0 },
              refinedResolved,
              refinedCoarse
            );
            if (refinedExact !== null && refinedExact.cleanPot) {
              workingAimAngle = refined.aimAngle;
              const metrics = evaluateResultMetrics(refinedExact, cand.powerNormalized);
              candConfirmedClean = true;
              baseHitJawOrOpp = metrics.targetHitJaw || metrics.extraBallDelta < 0;
              basePositionBonus = metrics.positionBonus;
              if (bestVerified === null || metrics.shot.score > bestVerified.score) {
                bestVerified = metrics.shot;
              }
              break;
            }
          }
        }
      }
    }

    // 2. Test spin control variants selectively on promising candidates
    const wantsSpinForCandidate = profile.usesPositionEvaluation
      ? candConfirmedClean || (baseHitTargetFirst && baseScratched)
      : (baseHitTargetFirst && baseScratched) || (candConfirmedClean && baseHitJawOrOpp);

    const shouldExploreSpins =
      profile.usesSpinControl &&
      baseCoarse !== null &&
      wantsSpinForCandidate &&
      fullSpinUsedCount < maxFullSpinCandidates;

    if (shouldExploreSpins) {
      fullSpinUsedCount += 1;
      const useFullSideSpinSet =
        profile.usesPositionEvaluation &&
        i < maxFullSpinCandidates &&
        !(candConfirmedClean && basePositionBonus >= 28 && !baseHitJawOrOpp);
      const variants = getSpinVariantsForProfile(profile, useFullSideSpinSet);
      if (baseScratched) {
        variants.push({ a: 0, b: -0.55 });
      }

      for (let v = 1; v < variants.length; v += 1) {
        const reqTip = variants[v];
        const previewResolved = resolveSpinAndAimForConstraints(
          cueBall,
          workBalls,
          workingAimAngle,
          reqTip,
          table,
          geometry,
          config
        );
        if (previewResolved.wouldMiscue) {
          continue;
        }
        const dupTip = testedTips.some(
          (t) =>
            Math.abs(t.a - previewResolved.tipOffset.a) < 0.03 &&
            Math.abs(t.b - previewResolved.tipOffset.b) < 0.03
        );
        if (dupTip) {
          continue;
        }

        const spinPower =
          baseScratched && reqTip.b < -0.2
            ? Math.max(cand.powerNormalized, 0.38)
            : cand.powerNormalized;
        const spinCoarse = runSim(
          coarseSimEngine,
          workingAimAngle,
          spinPower,
          reqTip,
          previewResolved
        );
        if (spinCoarse !== null) {
          testedTips.push(spinCoarse.tipOffset);
          if (spinCoarse.cleanPot) {
            const coarseMetrics = evaluateResultMetrics(spinCoarse, spinPower);
            // Only spend an exact 480Hz confirmation sim if this spin variant can plausibly improve bestVerified
            if (
              bestVerified === null ||
              coarseMetrics.shot.score > bestVerified.score - 2
            ) {
              const spinExact = confirmOnExactEngine(
                workingAimAngle,
                spinPower,
                reqTip,
                previewResolved,
                spinCoarse
              );
              if (spinExact !== null && spinExact.cleanPot) {
                candConfirmedClean = true;
                const exactMetrics = evaluateResultMetrics(spinExact, spinPower);
                if (bestVerified === null || exactMetrics.shot.score > bestVerified.score) {
                  bestVerified = exactMetrics.shot;
                }
              }
            }
          }
        }
      }
    }

    if (candConfirmedClean) {
      cleanCandidatesFound += 1;
    }
  }

  return bestVerified;
}

function trySafetyShot(
  workBalls: readonly BallState[],
  cueBall: BallState,
  placement: Vec2 | undefined,
  legalTargets: readonly BallState[],
  matchState: MatchStateSummary,
  table: TableConfig,
  geometry: TableGeometry,
  config: PhysicsConfig,
  coarseSimEngine: BilliardPhysicsEngine,
  exactSimEngine: BilliardPhysicsEngine
): VerifiedShot | null {
  const R = table.ballRadius;
  const legalIds = new Set(legalTargets.map((b) => b.id));
  const clearance = CLEARANCE_RADIUS_MULT * R;

  interface SafetyCand {
    target: BallState;
    aimAngle: number;
    power: number;
    dist: number;
  }

  const safetyCands: SafetyCand[] = [];
  const sortedTargets = [...legalTargets].sort(
    (a, b) =>
      Math.hypot(a.position.x - cueBall.position.x, a.position.y - cueBall.position.y) -
      Math.hypot(b.position.x - cueBall.position.x, b.position.y - cueBall.position.y)
  );

  for (const target of sortedTargets.slice(0, 5)) {
    const dx = target.position.x - cueBall.position.x;
    const dy = target.position.y - cueBall.position.y;
    const dist = Math.hypot(dx, dy);
    if (dist <= 1e-4) {
      continue;
    }
    const baseAngle = Math.atan2(dy, dx);
    const ux = dx / dist;
    const uy = dy / dist;
    const ghostCenter: Vec2 = {
      x: target.position.x - 2 * R * ux,
      y: target.position.y - 2 * R * uy,
    };

    const ignorePair = new Set<number>([0, target.id]);
    if (segmentClear(cueBall.position, ghostCenter, workBalls, ignorePair, clearance)) {
      safetyCands.push({ target, aimAngle: baseAngle, power: 0.42, dist });
      safetyCands.push({ target, aimAngle: baseAngle, power: 0.34, dist });
    }

    // Slight half-ball glancing contact in case center is slightly clipped or to drive to cushion
    const maxOffsetAngle = Math.asin(clamp((1.4 * R) / Math.max(dist, 2.2 * R), 0, 0.7));
    for (const sign of [-1, 1]) {
      const ang = wrapAngleRad(baseAngle + sign * maxOffsetAngle * 0.55);
      const aimX = Math.cos(ang);
      const aimY = Math.sin(ang);
      const probeEnd: Vec2 = {
        x: cueBall.position.x + aimX * Math.max(0.01, dist - R),
        y: cueBall.position.y + aimY * Math.max(0.01, dist - R),
      };
      if (segmentClear(cueBall.position, probeEnd, workBalls, ignorePair, clearance * 0.92)) {
        safetyCands.push({ target, aimAngle: ang, power: 0.44, dist });
      }
    }
  }

  let bestSafety: VerifiedShot | null = null;
  let sims = 0;

  for (const cand of safetyCands) {
    if (sims >= 6) {
      break;
    }
    const resolved = resolveSpinAndAimForConstraints(
      cueBall,
      workBalls,
      cand.aimAngle,
      { a: 0, b: 0 },
      table,
      geometry,
      config
    );
    if (resolved.wouldMiscue) {
      continue;
    }

    sims += 1;
    coarseSimEngine.setBalls(workBalls);
    coarseSimEngine.strikeCueBall({
      aimAngle: resolved.aimAngle,
      cueSpeed: powerToCueSpeed(cand.power, config),
      tipOffset: resolved.tipOffset,
      enforceConstraints: true,
      allowMiscue: false,
    });
    const coarseLog = coarseSimEngine.simulateUntilRest(AI_SIM_MAX_DURATION_SEC);

    if (
      isSimulatedShotFoul(
        coarseLog,
        workBalls,
        matchState,
        table,
        legalIds,
        undefined,
        true
      )
    ) {
      continue;
    }

    // Confirm safety candidate on full-frequency exact engine
    exactSimEngine.setBalls(workBalls);
    exactSimEngine.strikeCueBall({
      aimAngle: resolved.aimAngle,
      cueSpeed: powerToCueSpeed(cand.power, config),
      tipOffset: resolved.tipOffset,
      enforceConstraints: true,
      allowMiscue: false,
    });
    const log = exactSimEngine.simulateUntilRest(AI_SIM_MAX_DURATION_SEC);

    if (
      isSimulatedShotFoul(log, workBalls, matchState, table, legalIds, undefined, true)
    ) {
      continue;
    }

    const eightPocket = log.pocketedBalls.find((p) => p.ballId === 8);
    const afterBalls = exactSimEngine.getBalls();
    const afterCue = afterBalls.find((b) => b.id === 0);
    const afterTarget = afterBalls.find((b) => b.id === log.firstBallHitId);

    // If on 8-ball and the shot cleanly pockets 8-ball, upgrade to a legal called pot!
    if (eightPocket !== undefined && matchState.requiresPocketCall) {
      return {
        placement: placement ? { ...placement } : undefined,
        aimAngle: resolved.aimAngle,
        powerNormalized: cand.power,
        tipOffset: { ...resolved.tipOffset },
        targetBallId: 8,
        targetPocketId: eightPocket.pocketId,
        strategy: 'pot',
        score: 95,
        fullyLegal: true,
      };
    }

    const separation =
      afterCue && afterTarget && !afterTarget.pocketed
        ? Math.hypot(
            afterCue.position.x - afterTarget.position.x,
            afterCue.position.y - afterTarget.position.y
          )
        : 1.0;

    const score = 40 + separation * 15 - cand.dist * 3;
    if (bestSafety === null || score > bestSafety.score) {
      bestSafety = {
        placement: placement ? { ...placement } : undefined,
        aimAngle: resolved.aimAngle,
        powerNormalized: cand.power,
        tipOffset: { ...resolved.tipOffset },
        targetBallId: log.firstBallHitId,
        targetPocketId: null,
        strategy: 'safety',
        score,
        fullyLegal: true,
      };
    }
  }

  return bestSafety;
}

function tryOneCushionKickShot(
  workBalls: readonly BallState[],
  cueBall: BallState,
  placement: Vec2 | undefined,
  legalTargets: readonly BallState[],
  matchState: MatchStateSummary,
  table: TableConfig,
  geometry: TableGeometry,
  config: PhysicsConfig,
  coarseSimEngine: BilliardPhysicsEngine,
  exactSimEngine: BilliardPhysicsEngine
): VerifiedShot | null {
  const R = table.ballRadius;
  const halfL = table.length * 0.5;
  const halfW = table.width * 0.5;
  const legalIds = new Set(legalTargets.map((b) => b.id));
  const clearance = CLEARANCE_RADIUS_MULT * R;

  interface KickCandidate {
    target: BallState;
    aimAngle: number;
    tipOffset: TipOffsetNormalized;
    power: number;
    pathDist: number;
  }

  const kickCands: KickCandidate[] = [];
  const eFactors = [1.0, clamp(config.cushionRestitution + 0.06, 0.72, 0.96)];

  for (const target of legalTargets.slice(0, 5)) {
    for (const cushion of geometry.cushions) {
      const isHorizontal = Math.abs(cushion.normal.y) > 0.5;
      const segMin = isHorizontal
        ? Math.min(cushion.start.x, cushion.end.x) + R * 0.8
        : Math.min(cushion.start.y, cushion.end.y) + R * 0.8;
      const segMax = isHorizontal
        ? Math.max(cushion.start.x, cushion.end.x) - R * 0.8
        : Math.max(cushion.start.y, cushion.end.y) - R * 0.8;
      if (segMax <= segMin) {
        continue;
      }

      const railCoord = isHorizontal
        ? cushion.normal.y > 0
          ? -halfW + R
          : halfW - R
        : cushion.normal.x > 0
          ? -halfL + R
          : halfL - R;

      for (const eEff of eFactors) {
        let bouncePt: Vec2;
        let clampedEdge = false;
        if (isHorizontal) {
          const d1 = Math.abs(railCoord - cueBall.position.y);
          const d2 = Math.abs(railCoord - target.position.y);
          const denom = d1 + d2 / eEff;
          if (denom <= 1e-4) {
            continue;
          }
          const rawX = cueBall.position.x + (target.position.x - cueBall.position.x) * (d1 / denom);
          if (rawX < segMin - 0.16 || rawX > segMax + 0.16) {
            continue;
          }
          const clampedX = clamp(rawX, segMin, segMax);
          clampedEdge = Math.abs(clampedX - rawX) > 0.01;
          bouncePt = { x: clampedX, y: railCoord };
        } else {
          const d1 = Math.abs(railCoord - cueBall.position.x);
          const d2 = Math.abs(railCoord - target.position.x);
          const denom = d1 + d2 / eEff;
          if (denom <= 1e-4) {
            continue;
          }
          const rawY = cueBall.position.y + (target.position.y - cueBall.position.y) * (d1 / denom);
          if (rawY < segMin - 0.16 || rawY > segMax + 0.16) {
            continue;
          }
          const clampedY = clamp(rawY, segMin, segMax);
          clampedEdge = Math.abs(clampedY - rawY) > 0.01;
          bouncePt = { x: railCoord, y: clampedY };
        }

        const leg1 = Math.hypot(
          bouncePt.x - cueBall.position.x,
          bouncePt.y - cueBall.position.y
        );
        const leg2 = Math.hypot(
          target.position.x - bouncePt.x,
          target.position.y - bouncePt.y
        );
        if (leg1 < 0.05 || leg2 < 0.05) {
          continue;
        }

        const ignoreCue = new Set<number>([0]);
        const ignorePair = new Set<number>([0, target.id]);
        if (!segmentClear(cueBall.position, bouncePt, workBalls, ignoreCue, clearance * 0.9)) {
          continue;
        }
        if (!segmentClear(bouncePt, target.position, workBalls, ignorePair, clearance * 0.85)) {
          continue;
        }

        const aimAngle = Math.atan2(
          bouncePt.y - cueBall.position.y,
          bouncePt.x - cueBall.position.x
        );
        const power = clamp(0.46 + (leg1 + leg2) * 0.08, 0.48, 0.72);
        kickCands.push({
          target,
          aimAngle,
          tipOffset: { a: 0, b: 0 },
          power,
          pathDist: leg1 + leg2 + (clampedEdge ? 0.35 : 0),
        });
        if (clampedEdge) {
          kickCands.push({
            target,
            aimAngle,
            tipOffset: { a: 0.55, b: 0 },
            power,
            pathDist: leg1 + leg2 + 0.25,
          });
          kickCands.push({
            target,
            aimAngle,
            tipOffset: { a: -0.55, b: 0 },
            power,
            pathDist: leg1 + leg2 + 0.25,
          });
        }
      }
    }
  }

  kickCands.sort((a, b) => a.pathDist - b.pathDist);

  let bestKick: VerifiedShot | null = null;
  let sims = 0;

  for (const cand of kickCands) {
    if (sims >= 12) {
      break;
    }

    const resolved = resolveSpinAndAimForConstraints(
      cueBall,
      workBalls,
      cand.aimAngle,
      cand.tipOffset,
      table,
      geometry,
      config
    );
    if (resolved.wouldMiscue) {
      continue;
    }

    sims += 1;
    coarseSimEngine.setBalls(workBalls);
    coarseSimEngine.strikeCueBall({
      aimAngle: resolved.aimAngle,
      cueSpeed: powerToCueSpeed(cand.power, config),
      tipOffset: resolved.tipOffset,
      enforceConstraints: true,
      allowMiscue: false,
    });
    const coarseLog = coarseSimEngine.simulateUntilRest(AI_SIM_MAX_DURATION_SEC);

    if (
      isSimulatedShotFoul(
        coarseLog,
        workBalls,
        matchState,
        table,
        legalIds,
        undefined,
        false
      )
    ) {
      continue;
    }

    // Confirm passing kick candidate at full gameplay substep frequency
    exactSimEngine.setBalls(workBalls);
    exactSimEngine.strikeCueBall({
      aimAngle: resolved.aimAngle,
      cueSpeed: powerToCueSpeed(cand.power, config),
      tipOffset: resolved.tipOffset,
      enforceConstraints: true,
      allowMiscue: false,
    });
    const log = exactSimEngine.simulateUntilRest(AI_SIM_MAX_DURATION_SEC);

    if (
      isSimulatedShotFoul(log, workBalls, matchState, table, legalIds, undefined, false)
    ) {
      continue;
    }

    const eightPocket = log.pocketedBalls.find((p) => p.ballId === 8);
    const anyObjPocketed = log.pocketedBalls.some((p) => p.ballId !== 0);
    const hasPostCushion = log.cushionHitAfterContactBallIds.length > 0;
    const fullyLegal = anyObjPocketed || hasPostCushion;

    if (eightPocket !== undefined && matchState.requiresPocketCall) {
      return {
        placement: placement ? { ...placement } : undefined,
        aimAngle: resolved.aimAngle,
        powerNormalized: cand.power,
        tipOffset: { ...resolved.tipOffset },
        targetBallId: 8,
        targetPocketId: eightPocket.pocketId,
        strategy: 'pot',
        score: 90,
        fullyLegal: true,
      };
    }

    const score = (fullyLegal ? 60 : 25) - cand.pathDist * 4;
    if (bestKick === null || score > bestKick.score) {
      bestKick = {
        placement: placement ? { ...placement } : undefined,
        aimAngle: resolved.aimAngle,
        powerNormalized: cand.power,
        tipOffset: { ...resolved.tipOffset },
        targetBallId: log.firstBallHitId,
        targetPocketId: null,
        strategy: 'kick',
        score,
        fullyLegal,
      };
      if (fullyLegal) {
        break;
      }
    }
  }

  return bestKick;
}

function chooseFallbackPocketForEight(
  balls: readonly BallState[],
  geometry: TableGeometry
): PocketId {
  const eight = balls.find((b) => !b.pocketed && b.id === 8);
  if (!eight || geometry.pockets.length === 0) {
    return 'top-right';
  }
  let bestPocket = geometry.pockets[0];
  let bestDist = Infinity;
  for (const pocket of geometry.pockets) {
    const d = Math.hypot(
      pocket.mouthCenter.x - eight.position.x,
      pocket.mouthCenter.y - eight.position.y
    );
    if (d < bestDist) {
      bestDist = d;
      bestPocket = pocket;
    }
  }
  return bestPocket.id;
}

function finalizeDecision(
  base: {
    placement?: Vec2;
    aimAngle: number;
    powerNormalized: number;
    tipOffset: TipOffsetNormalized;
    targetBallId: number | null;
    targetPocketId: PocketId | null;
    strategy: AIDecision['strategy'];
    verifiedSafe?: boolean;
    requirePostCushion?: boolean;
  },
  balls: readonly BallState[],
  matchState: MatchStateSummary,
  table: TableConfig,
  geometry: TableGeometry,
  config: PhysicsConfig,
  profile: AIDifficultyProfile,
  rng: () => number,
  exactSimEngine?: BilliardPhysicsEngine
): AIDecision {
  const minPower = base.strategy === 'break' ? 0.78 : 0.12;
  const baseTipOffset: TipOffsetNormalized = {
    a: Number.isFinite(base.tipOffset.a) ? base.tipOffset.a : 0,
    b: Number.isFinite(base.tipOffset.b) ? base.tipOffset.b : 0,
  };

  // Prepare table snapshot once for tip clamping and post-noise foul verification
  const workBalls = balls.map(cloneBallState);
  const cueBall =
    base.placement !== undefined
      ? applyCuePlacement(workBalls, base.placement, table)
      : workBalls.find((b) => b.id === 0);

  const calledPocket: PocketId | undefined = matchState.requiresPocketCall
    ? base.targetPocketId ?? chooseFallbackPocketForEight(workBalls, geometry)
    : undefined;

  const clampTipForAngle = (
    angle: number
  ): { tipOffset: TipOffsetNormalized; wouldMiscue: boolean } => {
    if (!cueBall || cueBall.pocketed) {
      return { tipOffset: { ...baseTipOffset }, wouldMiscue: false };
    }
    const constraints = evaluateCueConstraints(
      cueBall,
      workBalls,
      angle,
      baseTipOffset,
      table,
      geometry,
      config
    );
    return {
      tipOffset: {
        a: constraints.clampedTipOffset.a,
        b: constraints.clampedTipOffset.b,
      },
      wouldMiscue: constraints.wouldMiscue,
    };
  };

  const shouldGuardPostNoiseFouls =
    Boolean(base.verifiedSafe) &&
    exactSimEngine !== undefined &&
    cueBall !== undefined &&
    !cueBall.pocketed &&
    (profile.aimNoiseDeg > 0 || profile.powerNoise > 0);

  let finalAimAngle = wrapAngleRad(base.aimAngle);
  let finalPower = clamp(base.powerNormalized, minPower, 0.98);
  let finalTipOffset: TipOffsetNormalized = { ...baseTipOffset };

  if (shouldGuardPostNoiseFouls && exactSimEngine) {
    const legalIds = new Set(
      getAllLegalTargetBalls(workBalls, matchState).map((b) => b.id)
    );
    const requirePostCushion = base.requirePostCushion ?? true;
    let acceptedNoisy = false;

    for (let attempt = 0; attempt < POST_NOISE_RETRY_SCALES.length; attempt += 1) {
      const scale = POST_NOISE_RETRY_SCALES[attempt];
      const aimNoise = (rng() + rng() - 1) * degToRad(profile.aimNoiseDeg) * scale;
      const powerNoise = (rng() + rng() - 1) * profile.powerNoise * scale;

      const candAimAngle = wrapAngleRad(base.aimAngle + aimNoise);
      const candPower = clamp(base.powerNormalized + powerNoise, minPower, 0.98);
      const clamped = clampTipForAngle(candAimAngle);
      if (clamped.wouldMiscue) {
        continue;
      }

      exactSimEngine.setBalls(workBalls);
      exactSimEngine.strikeCueBall({
        aimAngle: candAimAngle,
        cueSpeed: powerToCueSpeed(candPower, config),
        tipOffset: clamped.tipOffset,
        enforceConstraints: true,
        allowMiscue: false,
      });
      const log = exactSimEngine.simulateUntilRest(AI_SIM_MAX_DURATION_SEC);

      if (
        !isSimulatedShotFoul(
          log,
          workBalls,
          matchState,
          table,
          legalIds,
          calledPocket,
          requirePostCushion
        )
      ) {
        finalAimAngle = candAimAngle;
        finalPower = candPower;
        finalTipOffset = clamped.tipOffset;
        acceptedNoisy = true;
        break;
      }
    }

    if (!acceptedNoisy) {
      // Fall back to verified zero-noise shot so difficulty jitter never creates a dumb foul
      finalAimAngle = wrapAngleRad(base.aimAngle);
      finalPower = clamp(base.powerNormalized, minPower, 0.98);
      finalTipOffset = clampTipForAngle(finalAimAngle).tipOffset;
    }
  } else {
    const aimNoise = (rng() + rng() - 1) * degToRad(profile.aimNoiseDeg);
    const powerNoise = (rng() + rng() - 1) * profile.powerNoise;
    finalAimAngle = wrapAngleRad(base.aimAngle + aimNoise);
    finalPower = clamp(base.powerNormalized + powerNoise, minPower, 0.98);
    finalTipOffset = clampTipForAngle(finalAimAngle).tipOffset;
  }

  const finalCueSpeed = powerToCueSpeed(finalPower, config);

  const decision: AIDecision = {
    aimAngle: finalAimAngle,
    powerNormalized: finalPower,
    cueSpeed: finalCueSpeed,
    tipOffset: finalTipOffset,
    targetBallId: base.targetBallId,
    targetPocketId: base.targetPocketId,
    strategy: base.strategy,
    description: buildDescription(
      profile,
      base.strategy,
      finalTipOffset,
      base.targetBallId,
      base.targetPocketId
    ),
  };

  if (base.placement !== undefined) {
    decision.placement = { x: base.placement.x, y: base.placement.y };
  }
  if (calledPocket !== undefined) {
    decision.calledPocket = calledPocket;
  }

  return decision;
}

export function decideBreakFoulForAI(
  state: MatchStateSummary,
  difficulty: AIDifficulty
): BreakFoulChoice {
  if (!state.remainingByGroup.eightOnTable) {
    return 'rerack-opponent';
  }
  if (difficulty === 'pro') {
    return 'rerack-opponent';
  }
  if (difficulty === 'medium') {
    return state.lastFoul === 'illegal-break' ? 'rerack-opponent' : 'accept';
  }
  return 'accept';
}

export function decideBreakEightForAI(
  state: MatchStateSummary,
  difficulty: AIDifficulty
): BreakEightChoice {
  if (!state.breakEightWithFoul) {
    return 'spot-and-continue';
  }
  if (
    difficulty !== 'easy' &&
    (state.lastFoul === 'scratch' || state.ballInHand === 'behind-head-string')
  ) {
    return 'spot-and-continue';
  }
  return 'rerack';
}

export function computeAIShot(
  balls: readonly BallState[],
  matchState: MatchStateSummary,
  table: TableConfig,
  geometry: TableGeometry,
  config: PhysicsConfig,
  difficulty: AIDifficulty,
  rng: () => number = Math.random
): AIDecision {
  const profile = AI_DIFFICULTY_PROFILES[difficulty];
  const clonedBalls = balls.map(cloneBallState);

  // Case 1: Break shot
  if (matchState.phase === 'break') {
    const breakOffsetY =
      difficulty === 'pro' ? (rng() < 0.5 ? 0.08 : -0.08) : 0;
    let placement: Vec2 | undefined;

    if (matchState.ballInHand !== 'none') {
      const desiredBreakPos: Vec2 = {
        x: table.headStringX - 0.02,
        y: breakOffsetY,
      };
      placement =
        clampAndValidatePlacement(desiredBreakPos, clonedBalls, matchState, table, geometry) ??
        findSafeFallbackPlacement(clonedBalls, matchState, table, geometry);
      applyCuePlacement(clonedBalls, placement, table);
    }

    const cueBall = clonedBalls.find((b) => b.id === 0);
    const cuePos: Vec2 = cueBall
      ? { x: cueBall.position.x, y: cueBall.position.y }
      : { x: table.headStringX - 0.02, y: 0 };

    const activeObjects = clonedBalls.filter((b) => !b.pocketed && b.id !== 0);
    let apexBall: BallState | null = null;
    for (const ball of activeObjects) {
      if (
        apexBall === null ||
        ball.position.x < apexBall.position.x - 1e-4 ||
        (Math.abs(ball.position.x - apexBall.position.x) <= 1e-4 &&
          Math.abs(ball.position.y) < Math.abs(apexBall.position.y))
      ) {
        apexBall = ball;
      }
    }

    const aimTarget: Vec2 = apexBall
      ? { x: apexBall.position.x, y: apexBall.position.y }
      : { x: table.footSpot.x, y: table.footSpot.y };

    const aimAngle = Math.atan2(aimTarget.y - cuePos.y, aimTarget.x - cuePos.x);
    const basePower = difficulty === 'pro' ? 0.95 : difficulty === 'medium' ? 0.93 : 0.91;

    return finalizeDecision(
      {
        placement,
        aimAngle,
        powerNormalized: basePower,
        tipOffset: { a: 0, b: 0.12 },
        targetBallId: apexBall?.id ?? null,
        targetPocketId: null,
        strategy: 'break',
      },
      balls,
      matchState,
      table,
      geometry,
      config,
      profile,
      rng
    );
  }

  // Case 2: Playing phase (with or without Ball-in-Hand)
  const exactSubstepHz = Math.max(config.substepFrequency, AI_EXACT_MIN_SUBSTEP_HZ);
  const coarseSubstepHz = Math.min(exactSubstepHz, AI_COARSE_SIM_SUBSTEP_HZ);
  const exactSimEngine = new BilliardPhysicsEngine(table, {
    ...config,
    substepFrequency: exactSubstepHz,
  });
  const coarseSimEngine =
    coarseSubstepHz < exactSubstepHz
      ? new BilliardPhysicsEngine(table, {
          ...config,
          substepFrequency: coarseSubstepHz,
        })
      : exactSimEngine;

  const legalTargets = getLegalTargetBalls(clonedBalls, matchState, table);
  const isBallInHand = matchState.ballInHand !== 'none';

  // Generate direct potting candidates
  const potCandidates: PotCandidate[] = [];
  let defaultPlacement: Vec2 | undefined;

  if (isBallInHand) {
    const placements = generateBallInHandPlacements(
      clonedBalls,
      legalTargets,
      matchState,
      table,
      geometry
    );
    defaultPlacement = placements[0];

    for (const pos of placements) {
      const candidatesForPos = generatePotCandidatesFromCuePos(
        pos,
        pos,
        clonedBalls,
        legalTargets,
        table,
        geometry,
        config
      );
      if (candidatesForPos.length > 0) {
        candidatesForPos.sort((a, b) => b.heuristicScore - a.heuristicScore);
        // Keep top 2 shots per placement to avoid flooding the verification queue with one spot
        potCandidates.push(...candidatesForPos.slice(0, 2));
      }
    }
  } else {
    const cueBall = clonedBalls.find((b) => b.id === 0);
    if (cueBall && !cueBall.pocketed) {
      potCandidates.push(
        ...generatePotCandidatesFromCuePos(
          cueBall.position,
          undefined,
          clonedBalls,
          legalTargets,
          table,
          geometry,
          config
        )
      );
    }
  }

  potCandidates.sort((a, b) => b.heuristicScore - a.heuristicScore);

  // Verify top potting candidates through headless physics simulation
  const bestPot = verifyPotCandidates(
    potCandidates,
    clonedBalls,
    matchState,
    table,
    geometry,
    config,
    profile,
    coarseSimEngine,
    exactSimEngine
  );

  if (bestPot !== null) {
    return finalizeDecision(
      {
        placement: bestPot.placement,
        aimAngle: bestPot.aimAngle,
        powerNormalized: bestPot.powerNormalized,
        tipOffset: bestPot.tipOffset,
        targetBallId: bestPot.targetBallId,
        targetPocketId: bestPot.targetPocketId,
        strategy: bestPot.strategy,
        verifiedSafe: true,
        requirePostCushion: true,
      },
      balls,
      matchState,
      table,
      geometry,
      config,
      profile,
      rng,
      exactSimEngine
    );
  }

  // Fallback preparation: ensure we have a valid cue ball on table
  const fallbackBalls = clonedBalls.map(cloneBallState);
  let fallbackPlacement: Vec2 | undefined;
  let cueBall = fallbackBalls.find((b) => b.id === 0);

  if (isBallInHand) {
    fallbackPlacement =
      defaultPlacement ??
      findSafeFallbackPlacement(fallbackBalls, matchState, table, geometry);
    cueBall = applyCuePlacement(fallbackBalls, fallbackPlacement, table);
  } else if (!cueBall || cueBall.pocketed) {
    const emergencyPos = findSafeFallbackPlacement(
      fallbackBalls,
      matchState,
      table,
      geometry
    );
    cueBall = applyCuePlacement(fallbackBalls, emergencyPos, table);
  }

  // Fallback Step A: Direct legal hit / safety
  const bestSafety = trySafetyShot(
    fallbackBalls,
    cueBall,
    fallbackPlacement,
    legalTargets,
    matchState,
    table,
    geometry,
    config,
    coarseSimEngine,
    exactSimEngine
  );

  if (bestSafety !== null) {
    return finalizeDecision(
      {
        placement: bestSafety.placement,
        aimAngle: bestSafety.aimAngle,
        powerNormalized: bestSafety.powerNormalized,
        tipOffset: bestSafety.tipOffset,
        targetBallId: bestSafety.targetBallId,
        targetPocketId: bestSafety.targetPocketId,
        strategy: bestSafety.strategy,
        verifiedSafe: true,
        requirePostCushion: true,
      },
      balls,
      matchState,
      table,
      geometry,
      config,
      profile,
      rng,
      exactSimEngine
    );
  }

  // Fallback Step B: 1-cushion mirror-reflection kick shot
  const bestKick = tryOneCushionKickShot(
    fallbackBalls,
    cueBall,
    fallbackPlacement,
    legalTargets,
    matchState,
    table,
    geometry,
    config,
    coarseSimEngine,
    exactSimEngine
  );

  if (bestKick !== null) {
    return finalizeDecision(
      {
        placement: bestKick.placement,
        aimAngle: bestKick.aimAngle,
        powerNormalized: bestKick.powerNormalized,
        tipOffset: bestKick.tipOffset,
        targetBallId: bestKick.targetBallId,
        targetPocketId: bestKick.targetPocketId,
        strategy: bestKick.strategy,
        verifiedSafe: true,
        requirePostCushion: bestKick.fullyLegal ?? true,
      },
      balls,
      matchState,
      table,
      geometry,
      config,
      profile,
      rng,
      exactSimEngine
    );
  }

  // Guaranteed finite fallback: shoot toward closest legal ball (or any active object ball)
  const fallbackTargets =
    legalTargets.length > 0
      ? legalTargets
      : fallbackBalls.filter((b) => !b.pocketed && b.id !== 0);

  let closestTarget: BallState | null = null;
  let closestDist = Infinity;
  for (const ball of fallbackTargets) {
    const d = Math.hypot(
      ball.position.x - cueBall.position.x,
      ball.position.y - cueBall.position.y
    );
    if (d < closestDist) {
      closestDist = d;
      closestTarget = ball;
    }
  }

  const fallbackAngle = closestTarget
    ? Math.atan2(
        closestTarget.position.y - cueBall.position.y,
        closestTarget.position.x - cueBall.position.x
      )
    : 0;

  return finalizeDecision(
    {
      placement: fallbackPlacement,
      aimAngle: fallbackAngle,
      powerNormalized: 0.45,
      tipOffset: { a: 0, b: 0 },
      targetBallId: closestTarget?.id ?? null,
      targetPocketId: null,
      strategy: 'safety',
      verifiedSafe: false,
    },
    balls,
    matchState,
    table,
    geometry,
    config,
    profile,
    rng
  );
}

/**
 * Optional non-blocking wrapper around `computeAIShot` for UI callers wishing to
 * yield a macrotask before running AI shot evaluation.
 */
export function computeAIShotAsync(
  balls: readonly BallState[],
  matchState: MatchStateSummary,
  table: TableConfig,
  geometry: TableGeometry,
  config: PhysicsConfig,
  difficulty: AIDifficulty,
  rng: () => number = Math.random
): Promise<AIDecision> {
  return new Promise((resolve) => {
    setTimeout(() => {
      resolve(
        computeAIShot(balls, matchState, table, geometry, config, difficulty, rng)
      );
    }, 0);
  });
}
