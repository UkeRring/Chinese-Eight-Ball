# 多玩法台球平台架构指南：Three.js 3D 渲染 & 斯诺克子项目扩展设计

本文档面向后续独立启动 **3D 渲染子项目（Three.js）** 与 **斯诺克规则子项目（WPBSA Snooker）** 的开发者，说明如何依托当前项目的四层解耦架构与统一玩法注册表，在**零重写 3D 刚体物理引擎**的前提下，将 `中式八球 3D`、`斯诺克 2D`、`斯诺克 3D` 无缝接入统一游戏大厅（Game Hub）。

---

## 1. 四层解耦架构与零物理重写原则

当前仓库采用严格单向依赖的四层架构：

```text
Layer 1: 配置层   src/config/
  ├─ tableConfig.ts      TableConfig / TablePresetId / CHINESE_8_BALL_TABLE / SNOOKER_TABLE
  └─ physicsConfig.ts    PhysicsConfig / DEFAULT_PHYSICS_CONFIG
          │
          ▼
Layer 2: 物理层   src/physics/  （纯 TS、无 DOM、右手 3D 刚体 + 四元数 + TOI 事件驱动）
  ├─ math.ts             Vec3 / Quat (+X 长边, +Y 宽边, +Z 竖直向上)
  ├─ types.ts            BallState / BallGroup / TableGeometry / CueStrikeInput / ShotEventLog
  ├─ tableGeometry.ts    buildTableGeometry(tableConfig) -> 6 库边 + 12 圆角袋口 + 6 落袋区 + 4 护栏盒
  ├─ cuePhysics.ts       3D 击球冲量、架杆抬升角约束 (CueConstraintResult)、滑杆与偏移
  ├─ motion.ts           滑动 / 纯滚动 / 自旋三相摩擦动力学与四元数积分
  ├─ collision.ts        球-球 / 球-库 / 球-袋角 TOI 碰撞与摩擦传递
  └─ engine.ts           BilliardPhysicsEngine（完全以 TableConfig 为参数驱动）
          │
          ▼
Layer 3: 规则与智能层   src/rules/ & src/ai/ & src/platform/
  ├─ rules/types.ts      RuleEngine 契约 / MatchStateSummary / EvaluateShotOptions
  ├─ rules/chinese8Ball.ts   Chinese8BallRules（CBSA 中式八球）
  ├─ rules/snooker.ts    [子项目 B] SnookerRules（WPBSA 22 球斯诺克）
  ├─ ai/                 基于 ShotEventLog 与物理推演的 AI 决策层
  └─ platform/gameRegistry.ts   GameRendererContract / GAME_EXPERIENCE_CATALOG
          │
          ▼
Layer 4: 渲染与交互层   src/renderer/ & src/renderer-3d/ & src/ui/ & src/audio/
  ├─ renderer/types.ts       TableRenderState（与 2D/3D 无关的纯渲染快照）
  ├─ renderer/tableRenderer.ts   TableRenderer2D（Canvas 2D 顶视渲染）
  ├─ renderer-3d/            [子项目 A] ThreeJsTableRenderer3D（WebGL 3D 渲染）
  └─ ui/ + main.ts           输入控制、瞄准/加塞面板、玩法选择器与统一编排
```

### 为什么新增 3D 和斯诺克无需改写 `src/physics/`？

1. **物理层原生是完整 3D 刚体模型**：每个 `BallState`（`src/physics/types.ts`）均已维护 3D 位置 `position: Vec3`（台面上 `z = R`）、3D 线速度 `velocity: Vec3`、3D 角速度 `angularVelocity: Vec3`（含顶塞/底塞与竖直自旋 `omega_z`）以及 3D 姿态四元数 `orientation: Quat`。
2. **台面与球体几何完全参数化**：`buildTableGeometry(table)` 直接从 `TableConfig` 推导库边线段 `cushions`、袋口圆弧 `jaws`、落袋区 `pockets` 与护栏碰撞盒 `railBoxes`；`TableConfig` 已内置 `SNOOKER_TABLE`。
3. **规则与渲染均以只读契约接入**：规则引擎只消费标准化的 `ShotEventLog` 与 `BallState[]`；渲染器只消费纯数据快照 `TableRenderState`。两者与物理内核完全正交。

---

## 2. 子项目 A：Three.js 3D 渲染模块（`src/renderer-3d/` 或独立包）

### 2.1 `GameRendererContract` 集成方式

子项目 A 只需导出实现 `src/platform/gameRegistry.ts` 中 `GameRendererContract` 的渲染器类（如 `ThreeJsTableRenderer3D`）：

```ts
import type { TableConfig } from '../config/tableConfig.js';
import type { TableGeometry } from '../physics/types.js';
import type { GameRendererContract } from '../platform/gameRegistry.js';
import type { TableRenderState } from '../renderer/types.js';

export class ThreeJsTableRenderer3D implements GameRendererContract {
  public readonly dimension = '3d' as const;

  constructor(table: TableConfig, geometry: TableGeometry) {
    // 依据 TableConfig 与 TableGeometry 构建 3D 球桌、库边、袋口与球体池
  }

  public mount(container: HTMLElement): void {
    // 创建 THREE.WebGLRenderer、Scene、灯光、相机并将 domElement 挂载到 container
  }

  public resize(width: number, height: number): void {
    // 更新 PerspectiveCamera aspect / projectionMatrix 与 renderer.setSize(width, height)
  }

  public render(state: TableRenderState): void {
    // 每帧同步球体位置/四元数、3D 球杆姿态、瞄准辅助线、自由球高亮区与目标袋口标记
  }

  public destroy(): void {
    // 释放所有 Geometry / Material / Texture 与 WebGLRenderer，解绑监听并移除 canvas
  }
}
```

> **2D 侧对等适配**：现有 `TableRenderer2D`（`src/renderer/tableRenderer.ts`）通过一个轻量适配器封装 `canvas` 与 `TableViewport`，同样满足 `GameRendererContract`（`dimension: '2d'`），主循环即可在不写 `if (is3D)` 分支的情况下统一驱动 2D 与 3D 视图。

### 2.2 右手坐标系 `(x, y, z)` 与四元数直通映射

物理引擎在 `src/physics/math.ts` 中使用 **右手 Z-up 坐标系**：
- `+X`：球桌长轴（开球区头库 `-length/2` → 置球区底库 `+length/2`）
- `+Y`：球桌宽轴（下边库 `-width/2` → 上边库 `+width/2`）
- `+Z`：垂直台泥竖直向上（球心在台面静止时 `z = table.ballRadius`）
- `ball.orientation: Quat { x, y, z, w }`：上述 Z-up 坐标系下的球体世界姿态四元数

为与 Three.js 默认 **右手 Y-up 坐标系**（`OrbitControls` 友好）零开销对接，推荐采用**根容器整体旋转方案**：

```ts
// 将整个台球世界挂在 tableRoot 下，一次性绕 X 轴旋转 -90°：
// 物理 (x, y, z) -> Three.js 世界 (x, z, -y)，保持右手性且无需逐球转换四元数！
const tableRoot = new THREE.Group();
tableRoot.rotation.x = -Math.PI / 2;
scene.add(tableRoot);

// 每帧同步每个未落袋的 BallState（ballMesh 为 tableRoot 的子节点）：
ballMesh.visible = !ball.pocketed;
ballMesh.position.set(ball.position.x, ball.position.y, ball.position.z);
ballMesh.quaternion.set(
  ball.orientation.x,
  ball.orientation.y,
  ball.orientation.z,
  ball.orientation.w
);
```

- **球体网格与 PBR 材质**：
  - 几何体：`new THREE.SphereGeometry(table.ballRadius, 36, 24)`（共享实例，按 `table.ballRadius` 自动兼容中八 `28.575 mm` 与斯诺克 `26.25 mm`）。
  - 材质：`THREE.MeshPhysicalMaterial`（高光清漆 `clearcoat: 1.0`、`clearcoatRoughness: 0.06`、`roughness: 0.14`），贴图可复用/导出程序化球号纹理（全色 1–7、黑 8、花色 9–15；斯诺克红球与 6 色纯彩球）。
  - 阴影与台泥：使用 `PMREMGenerator` 环境反射 + 台桌正上方条形软光，真实呈现酚醛树脂球面的顶灯高光与滚转效果。

### 2.3 高架杆 3D 球杆建模与 `elevationDeg` 映射

物理层 `src/physics/cuePhysics.ts` 已自动根据护栏盒 `railBoxes` 与周边障碍球计算出最小安全抬杆角 `cueConstraint.minElevationDeg` 与限位后的有效打点 `cueConstraint.clampedTipOffset`：

1. **取用数据**：从 `TableRenderState` 读取：
   - 瞄准方位角：`state.aimAngle`（XY 平面弧度，`0` 为 `+X`，`π/2` 为 `+Y`）
   - 抬杆角度：`elevationDeg = state.cueConstraint?.minElevationDeg ?? 0`（若 UI 后续开放手动扎杆/跳球角度，优先取显式 `elevationDeg` 并与 `minElevationDeg` 取最大值）
   - 有效击球点：`tip = state.cueConstraint?.clampedTipOffset ?? state.tipOffset`（`a` 左右塞，`b` 上下塞，以 `R` 归一化）
   - 拉杆蓄力回撤：`pullback = baseGap + state.chargePower * maxPullbackMeters`
2. **3D 球杆构建与摆放**（在 `tableRoot` 局部 Z-up 坐标系中）：
   - 使用锥台 `THREE.CylinderGeometry(cueTipRadius, cueButtRadius, cueLength, 20)`，几何参数直接读取 `PhysicsConfig`（`cueLength = 1.47 m`、`cueTipRadius = 0.006 m`、`cueButtRadius = 0.0145 m`）。
   - 令瞄准水平单位向量 `dir = (cos(aimAngle), sin(aimAngle), 0)`、右侧单位向量 `right = (sin(aimAngle), -cos(aimAngle), 0)`、抬杆方向 `axisBack = (-cos(elev)*dir.x, -cos(elev)*dir.y, sin(elev))`。
   - 球杆皮头起点位于白球表面击球点再沿 `axisBack` 后退 `pullback`，杆身沿 `axisBack` 向上延伸，视觉上自然越过木质库边或障碍球，与物理防穿模约束严丝合缝。

### 2.4 第一人称瞄准 / 轨道环视 / 顶视相机切换

建议在 `ThreeJsTableRenderer3D` 内部维护相机状态机（并提供轻量控制方法或读取视图状态）：

| 相机模式 | 定位与朝向规则 | 适用场景 |
| :--- | :--- | :--- |
| **第一人称瞄准 (`first-person`)** | 相机位于白球后方沿 `-dir` 约 `1.1–1.5 m`、高于球面 `0.28–0.42 m`（随 `elevationDeg` 微调），`lookAt` 指向白球前方延长线或 `aimPreview.ghostPos` | 精细瞄准、低姿观察下球路线与加塞偏移 |
| **轨道自由环视 (`orbit`)** | 绕白球或球桌中心自由旋转俯仰（`OrbitControls`，限制 `maxPolarAngle < π/2` 防止穿入台底） | 观察全局球型、检查障碍球与防守线路 |
| **正交/高空顶视 (`top-down`)** | 相机正对球桌中心上方俯视，与 2D 视角无缝对齐 | 自由球摆位、走位规划、中八指袋选择与全局复盘 |

- **交互拾取（Raycasting）**：在 3D 模式下，通过 `THREE.Raycaster` 与 `z = table.ballRadius` 虚拟平面求交即可得到精确的物理世界坐标 `(wx, wy)`，直接复用现有的瞄准角度计算、自由球拖拽校验与袋口点选逻辑。

---

## 3. 子项目 B：斯诺克规则模块（`src/rules/snooker.ts` 或独立包）

### 3.1 直接复用已预置的 `SNOOKER_TABLE` 与物理层能力

`src/config/tableConfig.ts` 与 `src/physics/types.ts` 已提前为斯诺克预留好全部底层基建：

- **台面预设**：`SNOOKER_TABLE`（`TablePresetId = 'snooker'`）
  - 有效台面：`3.569 m × 1.778 m`（WPBSA 标准 12 英尺球桌）
  - 球体参数：半径 `R = 26.25 mm`（直径 `52.5 mm`）、质量 `m = 142 g`
  - 关键标线：`headStringX = -3.569 / 2 + 0.737`（开球线/巴克线，距底库 `737 mm`）、`centerSpot = { x: 0, y: 0 }`（蓝球点）、`footSpot = { x: 3.569 / 2 - 0.324, y: 0 }`（黑球点，距顶库 `324 mm`）
- **球组类型**：`BallGroup`（`src/physics/types.ts`）已包含 `'cue' | 'red' | 'color'`。
- **规则接口**：`RuleEngine`（`src/rules/types.ts`）已将 `readonly id` 与 `MatchStateSummary.gameType` 声明为 `'chinese-8ball' | 'snooker'`。

### 3.2 22 球编码与初始摆球（`createInitialRack`）

建议在 `SnookerRules` 中采用稳定且直观的球号约定（均通过 `createBall` 生成）：

| 球 ID | `BallGroup` | 名称 | 分值 | 初始点位（基于 `SNOOKER_TABLE`） |
| :--- | :--- | :--- | :---: | :--- |
| `0` | `'cue'` | 白球（母球） | — | 开球区 D 型半圆内（默认开球点略偏黄/绿球侧） |
| `101..115`（或 `1..15`） | `'red'` | 15 颗红球 | 1 | 等边三角形紧贴粉球点之后（顶点在 `pinkX + 2R + gap`，向 `+X` 黑球方向展开 5 排） |
| `202`（或 `16`） | `'color'` | 黄球 (Yellow) | 2 | `(headStringX, -0.292)`（面向黑球时 D 区右端） |
| `203`（或 `17`） | `'color'` | 绿球 (Green) | 3 | `(headStringX, +0.292)`（面向黑球时 D 区左端） |
| `204`（或 `18`） | `'color'` | 棕球 (Brown) | 4 | `(headStringX, 0)`（开球线中点） |
| `205`（或 `19`） | `'color'` | 蓝球 (Blue) | 5 | `centerSpot` `(0, 0)` |
| `206`（或 `20`） | `'color'` | 粉球 (Pink) | 6 | `(+length / 4, 0)`（金字塔顶点前） |
| `207`（或 `21`） | `'color'` | 黑球 (Black) | 7 | `footSpot` `(length / 2 - 0.324, 0)` |

> **渲染适配提示**：2D 渲染器 `src/renderer/ballRenderer.ts` 与未来 3D 渲染器只需根据 `ball.group === 'red'` 与 `ball.group === 'color'` 的配色表渲染纯色无号球即可，无需修改物理层。

### 3.3 `RuleEngine` 核心规则状态机实现要点

在 `src/rules/snooker.ts` 中实现 `SnookerRules implements RuleEngine`：

1. **D 型开球区摆球校验（`validateCueBallPlacement`）**：
   - WPBSA 标准 D 区半径 `D_RADIUS = 0.292 m`（292 mm），圆心 `(headStringX, 0)`，向 `-X` 巴克库方向凸出。
   - 合法条件：
     - `position.x <= tableConfig.headStringX + eps`
     - `(position.x - tableConfig.headStringX) ** 2 + position.y ** 2 <= D_RADIUS ** 2 + eps`
     - 与台面上所有未落袋球球心距 `>= 2 * R` 且不越出台面边界。
2. **红彩交替与清彩阶段（`evaluateShot`）**：
   - **红球尚存阶段**：击球目标在 `red` 与 `any-color`（玩家声明或自动推断目标彩球）之间严格交替；打进红球后本杆进入彩球轮，彩球入袋后**立即重置回点（Re-spot）**并切换回红球轮。
   - **清彩阶段（Colors in Order）**：当最后一颗红球打进且紧随的一杆彩球完成后，进入按 `黄(2) → 绿(3) → 棕(4) → 蓝(5) → 粉(6) → 黑(7)` 顺序清台阶段，合法打进的彩球不再重置。
   - **彩球重置算法（`computeSpotPosition` 扩展）**：遵循 WPBSA 顺位规则——优先放回自身点位；若被占则顺次寻找最高分值的空彩球点；若 6 个点位全被占，则沿该点位向顶库（`+X`）方向在长轴线上寻找距自身点位最近且不碰触他球的位置（若顶库空间不足则反方向向底库寻找）。
3. **犯规判罚（4–7 分）**：
   - 依据 `ShotEventLog`（`firstBallHitId`、`pocketedBalls`）判定：空杆（未击中任何球）、先击中非目标球、目标球与非目标球同落、白球摔袋（Scratch）、未声明彩球误进等。
   - 罚分公式：`penalty = Math.max(4, targetBallValue, firstBallHitValue, ...illegallyPocketedValues)`，直接计入对手总分。
4. **Miss（无意识失误重摆）与 Free Ball（自由球）**：
   - **Miss 判定**：记录击球前完整 `BallState[]` 快照（可复用 `cloneBallState`）；当发生未击中目标球犯规且场上不处于“超分后无需斯诺克”状态时，允许对手选择 **重摆并由犯规方继续击球** / **自己击球** / **要求犯规方在当前球位续打**。
   - **Free Ball 判定**：犯规后若对手被做斯诺克（无法用白球直击任意一颗活球的最外侧两边——可通过 2D 切线扫描在 `BallState[]` 上精确几何判定），则激活 `freeBallActive = true`：对手可指定任意一颗彩球作为本杆临时“自由球”替代目标球（按原目标球计分，进袋后自由球放回原位）。
5. **状态摘要扩展（向后兼容 `MatchStateSummary`）**：
   - 保留 `MatchStateSummary` 通用字段供统一 HUD 展示，同时以可选字段（如 `snooker?: SnookerMatchDetail`）承载双方得分、单杆得分（Current Break）、台上剩余最高分、目标球阶段、Free Ball / Miss 决策选项，避免破坏 `Chinese8BallRules` 与既有测试。

---

## 4. 统一玩法大厅（Game Hub）注册与装配机制

所有可玩与规划中的玩法均集中在 `src/platform/gameRegistry.ts` 的 `GAME_EXPERIENCE_CATALOG` 中声明，按 **规则体系 × 渲染维度** 组成 2×2 正交矩阵：

| `GameExperienceId` | 显示名称 | `tablePresetId` | 规则实现 | 渲染实现 | 当前状态 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `chinese-8ball-2d` | 中式八球 2D | `chinese-8ball` | `Chinese8BallRules` | `TableRenderer2D` | `playable`（可玩） |
| `chinese-8ball-3d` | 中式八球 3D | `chinese-8ball` | `Chinese8BallRules` | `ThreeJsTableRenderer3D` | `planned`（子项目 A） |
| `snooker-2d` | 斯诺克 2D | `snooker` | `SnookerRules` | `TableRenderer2D` | `planned`（子项目 B） |
| `snooker-3d` | 斯诺克 3D | `snooker` | `SnookerRules` | `ThreeJsTableRenderer3D` | `planned`（子项目 A + B） |

### 子项目完成后的上线接入清单（3 步生效）

1. **导出标准契约实现**：
   - 子项目 A 导出 `ThreeJsTableRenderer3D implements GameRendererContract`。
   - 子项目 B 导出 `SnookerRules implements RuleEngine`。
2. **注册工厂装配映射**（按 `entry.tablePresetId`、`entry.ruleSystem`、`entry.dimension` 动态创建实例）：
   - `tableConfig` ← `entry.tablePresetId === 'snooker' ? SNOOKER_TABLE : CHINESE_8_BALL_TABLE`
   - `physicsEngine` ← `new BilliardPhysicsEngine(tableConfig, DEFAULT_PHYSICS_CONFIG)`
   - `ruleEngine` ← `entry.ruleSystem === 'snooker' ? new SnookerRules(tableConfig) : new Chinese8BallRules(tableConfig)`
   - `renderer` ← `entry.dimension === '3d' ? new ThreeJsTableRenderer3D(tableConfig, geometry) : new TableRenderer2DAdapter(tableConfig, geometry)`
3. **切换注册表状态**：
   - 在 `src/platform/gameRegistry.ts` 中将对应 `GameExperienceEntry` 的 `status` 从 `'planned'` 改为 `'playable'`、`badge` 更新为 `'可玩'`。
   - 游戏大厅即可在切换模式时自动销毁旧渲染器（`renderer.destroy()`）、挂载新渲染器（`renderer.mount(container)`）并重置物理与规则状态，实现四大体验在同一入口内的无缝热切换。
