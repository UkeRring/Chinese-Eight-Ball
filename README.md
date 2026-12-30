# Chinese 8-Ball Billiards Engine (中式八球高拟真台球引擎)

一款采用 **3D 刚体物理内核 + 2D 上帝视角渲染 + 可插拔规则引擎** 架构的开源台球引擎。

## 🎱 快速试玩与反馈（无需安装开发环境）

- **🌐 在线直接玩（GitHub Pages）**：https://ukerring.github.io/Chinese-Eight-Ball/
  打开浏览器即可直接体验中式八球人机对局 / 双人对战 / 物理实验室。
- **📦 一键下载单文件离线版（GitHub Releases）**：https://github.com/UkeRring/Chinese-Eight-Ball/releases/latest
  下载 `中式八球-单文件离线版.html`（约 200 KB）后，**在电脑浏览器中直接双击即可离线畅玩**，无需联网或安装 Node.js。
- **💬 欢迎提意见 / 报 Bug（GitHub Issues）**：https://github.com/UkeRring/Chinese-Eight-Ball/issues/new/choose
  玩完如果觉得手感、走线、AI 难度或规则有任何可以优化的地方，欢迎直接开一个 Issue 告诉我！

---

- **阶段路线**：先完成 2D 上帝视角中式八球完整可玩版本，验证物理与手感后，保留物理层与规则层不动，扩展 **Three.js 3D 渲染** 与 **斯诺克（Snooker）规则**。

## 核心物理特性（57 项自动化单元测试全部通过）

- **标准右手三维坐标系 & SI 国际单位**：`2.540 m × 1.270 m` 标准 9 英尺中式八球台面，`R = 28.575 mm`，`m = 0.170 kg`（同时预置标准 12 英尺 `SNOOKER_TABLE` 球桌配置）。
- **中式八球圆弧袋角几何（Snooker-style Rounded Jaws）**：6 段库边与 12 个 C1 相切圆弧袋角（底袋 85 mm / 中袋 89 mm），精确还原袋口晃动与落袋判定。
- **三维击球与打点动力学**：支持高杆（Follow）、低杆（Draw）、左/右塞（English）、自然滚高（`b = +0.4R` 纯滚动校验）、滑杆（Miscue）、偏移（Squirt）与抬杆弧线（Swerve）。
- **贴库球与障碍球三维杆身干涉限制**：沿反瞄准方向对木质库帮与后方障碍球做三维圆柱干涉求解，**贴库球向离库方向出杆自动锁定为高杆区间并计算最小抬杆角 φ**，平行推杆不误锁。
- **台呢三维滑动 → 纯滚动 → 自旋动力学**：基于接触点相对滑移速度 `u = v + ω × (0, 0, -R)` 的解析分段积分，高杆跟进、定杆 90°、低杆回拉、自然滚 ~30° 分离角均由物理定律自然涌现，同时以指数映射精确积分球体四元数姿态 `q`。
- **高频 CCD 连续碰撞检测 & 能量耗散保证**：480 Hz 子步进 + Swept-Sphere TOI，支持球球 CIT/SIT 推挤与齿轮效应、库边顺塞/反塞变线，15 球 10 m/s 满力开球零穿模、零重叠、总动能单调耗散。

## 目录结构

```text
src/
├── config/
│   ├── physicsConfig.ts   # 集中式物理常数配置（摩擦、弹性、球杆尺寸、子步频）
│   └── tableConfig.ts     # 球桌预设（CHINESE_8_BALL_TABLE / SNOOKER_TABLE）
├── physics/
│   ├── math.ts            # 三维向量与四元数数学库
│   ├── types.ts           # 球体状态、击球约束、事件日志类型定义
│   ├── tableGeometry.ts   # 库边、C1 圆弧袋角、袋口与三维库帮几何构建
│   ├── motion.ts          # 台呢滑动/纯滚/自旋动力学与四元数积分
│   ├── collision.ts       # Swept-Sphere CCD、3D 球球/碰库脉冲与连续落袋检测
│   ├── cuePhysics.ts      # 贴库/障碍球三维干涉限制与击球冲量模型
│   ├── trajectoryPreview.ts # 独立物理预演器（实时预测高低杆/左右塞弯曲长轨迹与目标球走线）
│   └── engine.ts          # Headless 物理主引擎与 CBSA 标准摆球器
├── ai/
│   └── billiardAI.ts      # 可调难度中式八球 AI（新手 / 进阶 / 职业大师，含走位评估与一库解球）
├── platform/
│   └── gameRegistry.ts    # 统一玩法大厅注册表与 GameRendererContract（3D/斯诺克扩展入口）
├── renderer/
│   ├── types.ts           # 2D 视口、轨迹残影与瞄准预览类型
│   ├── ballRenderer.ts    # 四元数 3D 球体自转渲染（花色球冠、数字盘、6红点母球）
│   └── tableRenderer.ts   # 中式八球蓝绿专业台呢、胡桃木库帮、铜袋角、物理长轨迹与球杆
├── lab/
│   └── scenarios.ts       # 6 个一键物理验证与自由练球预设场景
├── ui/
│   ├── tipSelector.ts     # 交互式白球打点器（自由拖动 0.85R 不呲杆 + 贴库动态红斜线禁区）
│   ├── controlsPanel.ts   # 物理实验室场景切换、力度出杆、实时遥测 HUD 与参数调校
│   ├── matchPanel.ts      # 中式八球单人人机/本地双人对局计分板、AI 难度、黑八指袋与余球总览
│   ├── gameHubModal.ts    # 统一「玩法大厅」弹窗（中八 2D 可玩，中八 3D & 斯诺克独立子项目入口）
│   └── inputController.ts # 桌面瞄准、微调、拉杆蓄力、自由球拖动与点击袋口指袋
├── audio/
│   └── soundEngine.ts     # 零外部资源的 Web Audio 物理合成台球音效（击球/碰球/碰库/袋角/落袋）
├── rules/
│   ├── types.ts           # 可插拔 RuleEngine 接口（中式八球 & 未来斯诺克）
│   └── chinese8Ball.ts    # CBSA 标准中式八球完整规则状态机
├── styles.css             # 深色球房工业仪器风界面样式
└── main.ts                # 双模式（单人人机/本地双人 / 物理实验室）主控与 120Hz 物理主循环
docs/
└── ARCHITECTURE_3D_SNOOKER.md # 3D 渲染（Three.js）与斯诺克（Snooker）独立子项目接入架构指南
tests/
├── physics.test.ts        # 18 项物理学定律与 WPA/CBSA 5.5 库弹力标定测试
├── trajectory.test.ts     # 4 项高低杆/顺反塞物理长轨迹预测测试
├── ai.test.ts             # 可调难度中式八球 AI 进攻/指袋/自由球/解球测试
├── aimAndLab.test.ts      # 4 项瞄准射线、切角切线与沙盒摆球单元测试
├── sound.test.ts          # Web Audio 音效引擎无头环境安全测试
└── rules.test.ts          # 17 项 CBSA 中式八球规则状态机与端到端集成测试
```

## 本地开发与测试

需要 Node.js 20+（无需任何第三方专业引擎软件）：

```bash
npm install
npm test              # 运行全部 57 项自动化单元测试
npm run dev           # 启动本地 Vite 开发服务（默认 http://localhost:5173）
npm run build         # TypeScript 严格检查 + 生产构建（输出到 dist/）
npm run build:standalone # 打包单个离线可双击游玩的 HTML 文件（dist/中式八球-单文件离线版.html）
```

## 开发进度

- [x] **Phase 1**：项目初始化 + 3D 刚体物理内核 + 物理定律单元测试（含 WPA/CBSA 4.5–5.5 库标定）
- [x] **Phase 2**：2D 上帝视角渲染（含球体四元数自转）、自由打点器（贴库动态禁区）、6 场景物理调试沙盒与实时调参面板
- [x] **Phase 3**：CBSA 中式八球完整规则状态机、17 项规则单测、本地双人对局（自由球/黑八指袋/开球决策）与 Web Audio 物理合成音效
- [x] **Phase 4**：物理预测长轨迹（实时展示白球高低杆/加塞弯曲与目标球走线）、可调难度 AI 对手（新手/进阶/职业大师）、统一玩法大厅与 [3D/斯诺克独立子项目扩展架构](docs/ARCHITECTURE_3D_SNOOKER.md)
- [ ] **独立子项目 A**：Three.js 3D 渲染模式（接入 `GameRendererContract`）
- [ ] **独立子项目 B**：斯诺克（Snooker）22 球规则引擎（接入 `RuleEngine` + `SNOOKER_TABLE`）
