import type { TableConfig } from '../config/tableConfig.js';
import {
  createBall,
  createChinese8BallRack,
  degToRad,
  type BallState,
  type TipOffsetNormalized,
} from '../physics/index.js';

export type LabScenarioId =
  | 'straight-spin'
  | 'separation-30'
  | 'cushion-english'
  | 'frozen-rail'
  | 'full-break'
  | 'free-practice';

export interface LabScenario {
  id: LabScenarioId;
  shortLabel: string;
  title: string;
  description: string;
  tipHint: string;
  defaultAimAngle: number;
  defaultTipOffset: TipOffsetNormalized;
  defaultPower: number;
  createBalls: (table: TableConfig) => BallState[];
}

export const LAB_SCENARIOS: readonly LabScenario[] = [
  {
    id: 'straight-spin',
    shortLabel: '1. 高/定/低杆',
    title: '直线底袋：高杆 / 定杆 / 低杆验证',
    description:
      '1号球正对右上底袋，后方有超过 1.2 米开阔台面。切换打点器「高杆(+0.5) / 定杆(-0.06) / 低杆(-0.5)」出杆，按 R 重打对比轨迹。',
    tipHint: '观察白球撞击后青色滑动轨迹转白色纯滚轨迹的前冲、急停与长距离回拉。',
    defaultAimAngle: Math.atan2(0.617 - -0.05, 1.252 - 0.05),
    defaultTipOffset: { a: 0, b: -0.5 },
    defaultPower: 0.38,
    createBalls: (table) => {
      const R = table.ballRadius;
      const cueX = 0.05;
      const cueY = -0.05;
      const targetX = table.length / 2 - 0.018;
      const targetY = table.width / 2 - 0.018;
      const dx = targetX - cueX;
      const dy = targetY - cueY;
      const len = Math.hypot(dx, dy);
      const distToObj = 0.55;
      return [
        createBall(0, 'cue', cueX, cueY, R),
        createBall(1, 'solid', cueX + (dx / len) * distToObj, cueY + (dy / len) * distToObj, R),
      ];
    },
  },
  {
    id: 'separation-30',
    shortLabel: '2. 30°分离角',
    title: '半颗球切球：90°切线与 30°自然角',
    description:
      '开启「教学切线」与「保留对比轨迹」，先后用高杆(+0.4)、定杆(-0.06)、低杆(-0.5)击打同一切球，直观验证白球如何绕 90°切线前后弯曲。',
    tipHint: '中/高杆自然前弯约 30°；定杆沿 90°切线；强低杆向切线后方大幅拉回。',
    defaultAimAngle: 0,
    defaultTipOffset: { a: 0, b: 0.4 },
    defaultPower: 0.28,
    createBalls: (table) => {
      const R = table.ballRadius;
      return [
        createBall(0, 'cue', -0.48, 0.22, R),
        createBall(3, 'solid', 0.0, 0.22 + R, R),
      ];
    },
  },
  {
    id: 'cushion-english',
    shortLabel: '3. 加塞碰库',
    title: '顺塞开角 vs 反塞缩角碰库测试',
    description:
      '向左上库边斜角出杆：先用中杆打一杆，开启「对比轨迹」并按 R 重置，再分别加右塞（顺塞走宽加速）与左塞（反塞走窄减速）对比反射线。',
    tipHint: '注意看白球红点自转方向（ωz）与碰库瞬间走线角度变化。',
    defaultAimAngle: degToRad(55),
    defaultTipOffset: { a: 0.45, b: 0 },
    defaultPower: 0.36,
    createBalls: (table) => {
      const R = table.ballRadius;
      return [createBall(0, 'cue', -0.75, 0.15, R)];
    },
  },
  {
    id: 'frozen-rail',
    shortLabel: '4. 贴库高杆锁',
    title: '贴库球与障碍球：高杆限制实时演示',
    description:
      '白球紧贴左库。尝试拖动打点器到低杆，或旋转瞄准方向（垂直离库 vs 沿库平行推杆），观察右侧打点器动态红色禁区与被迫抬杆角 φ 的变化！',
    tipHint: '垂直离库仅允许高杆区；转至沿左库上下平行推杆时，低杆禁区会自动解除。',
    defaultAimAngle: 0,
    defaultTipOffset: { a: 0, b: -0.45 },
    defaultPower: 0.35,
    createBalls: (table) => {
      const R = table.ballRadius;
      const halfL = table.length / 2;
      return [
        createBall(0, 'cue', -halfL + R, 0, R),
        createBall(9, 'stripe', 0.25, 0.12, R),
        createBall(12, 'stripe', -halfL + R + 0.08, -0.35, R),
      ];
    },
  },
  {
    id: 'full-break',
    shortLabel: '5. 15球满力开球',
    title: 'CBSA 标准 15 球大力开球压力测试',
    description:
      '标准中式八球三角摆球（黑8居中、底角一全一花）。拉满蓄力大力冲球，验证高频 CCD 零穿模、球堆炸散与四元数 3D 滚动表现。',
    tipHint: '推荐力度 85%–100%，轻微中高杆(+0.1)直冲 1 号顶球。',
    defaultAimAngle: 0.004,
    defaultTipOffset: { a: 0, b: 0.1 },
    defaultPower: 0.92,
    createBalls: (table) => createChinese8BallRack(table),
  },
  {
    id: 'free-practice',
    shortLabel: '6. 自由练球台',
    title: '自由练球与任意摆球模式',
    description:
      '开启「拖拽摆球」模式或按住 Alt 拖动任意球，自由搭建贴库球、障碍球、薄球切袋或走位局面测试物理手感。',
    tipHint: '所有球皆可拖动，且自动防止球球重叠与穿库。',
    defaultAimAngle: degToRad(14),
    defaultTipOffset: { a: 0, b: 0 },
    defaultPower: 0.4,
    createBalls: (table) => {
      const R = table.ballRadius;
      return [
        createBall(0, 'cue', -0.55, -0.1, R),
        createBall(2, 'solid', 0.15, 0.08, R),
        createBall(8, 'eight', 0.62, -0.18, R),
        createBall(10, 'stripe', 0.85, 0.34, R),
        createBall(14, 'stripe', -0.72, -0.12, R),
      ];
    },
  },
];

export function getLabScenario(id: LabScenarioId): LabScenario {
  return LAB_SCENARIOS.find((s) => s.id === id) ?? LAB_SCENARIOS[0];
}
