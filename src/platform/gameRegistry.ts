import type { TablePresetId } from '../config/tableConfig.js';
import type { TableRenderState } from '../renderer/types.js';

export type GameExperienceId =
  | 'chinese-8ball-2d'
  | 'chinese-8ball-3d'
  | 'snooker-2d'
  | 'snooker-3d';

export type RendererDimension = '2d' | '3d';

export type GameExperienceStatus = 'playable' | 'planned';

/**
 * Pluggable renderer contract shared by the existing 2D canvas renderer
 * (`TableRenderer2D` adapter) and the planned Three.js WebGL 3D renderer
 * (`ThreeJsTableRenderer3D`).
 *
 * The physics, rule, and AI layers emit pure `TableRenderState` snapshots and
 * remain completely decoupled from the active rendering backend.
 */
export interface GameRendererContract {
  readonly dimension: RendererDimension;
  mount(container: HTMLElement): void;
  resize(width: number, height: number): void;
  render(state: TableRenderState): void;
  destroy(): void;
}

export interface GameExperienceEntry {
  id: GameExperienceId;
  title: string;
  shortTitle: string;
  ruleSystem: 'chinese-8ball' | 'snooker';
  dimension: RendererDimension;
  status: GameExperienceStatus;
  tablePresetId: TablePresetId;
  badge: string;
  summary: string;
  roadmapNote: string;
}

export const GAME_EXPERIENCE_CATALOG: readonly GameExperienceEntry[] = [
  {
    id: 'chinese-8ball-2d',
    title: '中式八球 2D',
    shortTitle: '中八 2D',
    ruleSystem: 'chinese-8ball',
    dimension: '2d',
    status: 'playable',
    tablePresetId: 'chinese-8ball',
    badge: '可玩',
    summary:
      '基于 CBSA 9 英尺标准球桌与 3D 刚体物理引擎，完整支持本地双人、人机对战 AI 与物理实验室模式。',
    roadmapNote:
      '当前主线可玩版本：采用 TableRenderer2D + Chinese8BallRules，并作为后续 3D 渲染与斯诺克子项目共用的物理内核基准。',
  },
  {
    id: 'chinese-8ball-3d',
    title: '中式八球 3D',
    shortTitle: '中八 3D',
    ruleSystem: 'chinese-8ball',
    dimension: '3d',
    status: 'planned',
    tablePresetId: 'chinese-8ball',
    badge: '独立子项目规划中',
    summary:
      '完全复用 src/physics 刚体物理、src/rules/chinese8Ball 规则与 src/ai 智能对手，替换为 Three.js WebGL 3D 渲染管线。',
    roadmapNote:
      '规划为独立 3D 渲染子项目（src/renderer-3d/ 或独立包）实现 GameRendererContract：支持第一人称俯身瞄准视角、轨道自由环视/顶视切换、高架杆 3D 球杆模型与四元数实时滚转着色。',
  },
  {
    id: 'snooker-2d',
    title: '斯诺克 2D',
    shortTitle: '斯诺克 2D',
    ruleSystem: 'snooker',
    dimension: '2d',
    status: 'planned',
    tablePresetId: 'snooker',
    badge: '独立子项目规划中',
    summary:
      '直接复用已预置的 12 英尺 SNOOKER_TABLE、src/physics 3D 物理引擎与 TableRenderer2D，热插拔斯诺克 22 球规则引擎。',
    roadmapNote:
      '规划为独立斯诺克规则子项目（src/rules/snooker.ts 或独立包）实现 RuleEngine：包含 15 颗红球 + 6 颗彩球（1–7 分）、开球区 D 型半圆摆球校验、红彩交替与彩球重置、4–7 分犯规判罚、Miss 与自由球（Free Ball）。',
  },
  {
    id: 'snooker-3d',
    title: '斯诺克 3D',
    shortTitle: '斯诺克 3D',
    ruleSystem: 'snooker',
    dimension: '3d',
    status: 'planned',
    tablePresetId: 'snooker',
    badge: '独立子项目规划中',
    summary:
      '正交组合 SnookerRules 斯诺克规则与 ThreeJsTableRenderer3D 渲染器，提供沉浸式 WPBSA 12 英尺 3D 斯诺克对局。',
    roadmapNote:
      '待 3D 渲染子项目与斯诺克规则子项目就绪后，通过本注册表直接装配 SNOOKER_TABLE + SnookerRules + ThreeJsTableRenderer3D，零物理内核改动即可上线。',
  },
] as const;

const GAME_EXPERIENCE_MAP: ReadonlyMap<GameExperienceId, GameExperienceEntry> =
  new Map(GAME_EXPERIENCE_CATALOG.map((entry) => [entry.id, entry]));

export function getGameExperience(id: GameExperienceId): GameExperienceEntry {
  const entry = GAME_EXPERIENCE_MAP.get(id);
  if (!entry) {
    throw new Error(`Unknown game experience id: ${String(id)}`);
  }
  return entry;
}
