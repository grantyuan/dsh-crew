# 上下文压缩模型 + 强制压缩比率 + monitoring 状态

- **状态**：实现中。三项需求来自 Human 一次提出（2026-12-15），落在 dsh-crew（Team 外部插件）内，不改 Harness。
- **最后核对**：2026-12-15（代码基线 `1e6af28` on main；相邻 Harness `ddac96760b` = 0.2.2-rc.2；已读 compaction / compaction-basic / command-compact / agent-preset-registry 源码与 Team 侧 ledger、spec、preset、client 面）。
- **当前前沿**：root agent（lead）一人串行推进 A → B → C；无阻塞项，无需 Human 裁定（三项都是明确指令，未引入新的外部依赖）。
- **完成条件**：三条路径（手动 / 会话内 / 自动强制）都走同一个压缩模型解析器；全局比率可在设置页改并即时生效；monitoring 在子任务在跑且 Member 声明 idle/waiting 时出现在成员行徽章上；host + client + tool 三套件与 `npm run test:browser` 全绿；`docs/` 相关表述同步。
- **正式文档出口**：`docs/architecture/host-authority.md`、`docs/architecture/tools-and-preset.md`、`docs/team-collaboration/tools.md`、`docs/frontend-design/components.md`（各含 zh 镜像）；完成后本工作项归档到 `archive/2026-12/`。

## 需求 → 落点

### A. 每个 Member 一个「压缩模型」
- 持久字段 `AgentTeamAgentMember.compressionModel?: AgentTeamModelSelection`（`types/entities.ts`），
  走既有 `team/member-added` / `team/member-updated` 全量快照操作，**不新增操作种类**；
  `spec.ts` memberSchema 加 `.optional()`（旧账本可重放）；`AgentTeamAddMemberRequest` /
  `AgentTeamUpdateMemberRequest` 加同名字段；提交闸门复用 `assertModelSelection`。
- 解析顺序：显式 `compressionModel` → 否则 Member 当前路由（`scheduledModel ?? model ?? Host 默认`），
  即「默认就是 agent 自己的模型」。
- 生效面（三条压缩路径共用一个解析器）：
  1. Human 手动 `compactMemberContext`（请求里的 `model` 仍优先，缺省改用 Member 的压缩模型）；
  2. Member 自己会话里的 `/compact`（preset 行挂载的引擎）；
  3. 自动/强制压缩（B 的触发器）。
- 实现：新增 preset 插件 `@grantyuan/dsh-crew/member-compaction`，`MemberCompactionEngine
  extends BasicCompactionEngine`，只覆写 `summarize()`（Harness 文档明示的唯一子类钩子），
  用延迟 `ctx.get('agentTeam')` 解析 Member（同 `member-context.ts` 的既有模式，避免声明式 inject
  拖住 preset 挂载）。preset 的 compaction 组把 `@deepseek-ai/dsh-compaction-basic` 换成这一行，
  `auto: false` 保持不变（Team 继续拥有压力策略入口）。

### B. 全局强制压缩比率
- 全局旋钮 = Host 行 Volatile Config `forcedCompactionRatio`（默认 0.8），沿用
  `decisionModel*` 的既有先例：`HUMAN_PROFILE_SETTINGS_SCHEMA` 加字段 +
  `@Remote('forcedCompactionConfig')` / `@Remote('setForcedCompactionConfig')` +
  `HumanSettingsSection` 一行 + zh/en locale。
- 触发器 `src/forced-compaction.ts`（`ForcedCompactionPolicy`，镜像 `PressurePolicyCoordinator`
  的注入式构造）：在 `agent/pre-step` 量 `ctx.tokenMeter.measure(session)`，
  `resolveModelInfo` 取路由窗口，`totalTokens ≥ ratio × contextWindow` 时强制压缩。
- 「保留最后 3 次请求全文」= 从 surface 末尾数 `user/message` 节点，保留最近 3 个请求起点之后的全部，
  其前区间交给 `engine.compactRegion(start, end, agent, signal)`（公开 API，pre-step 时有 open turn）。
  常量 `FORCED_COMPACTION_RETAIN_REQUESTS = 3`。
- 有界性：同一 agent 一条失败链只强制一次，成功压到阈值以下即重新武装（同 overflow 重试的纪律）。

### C. monitoring 状态
- **派生**而非持久：Member 不声明它，Host 观察子任务得出。故 `AgentTeamMemberWorkStatus` 联合类型
  与账本 schema 不动（避免重放/迁移面），只在投影 `AgentTeamAgentMemberStatus` 上加
  `monitoring?: boolean`。
- 判定（`memberStatus()` 内，同步）：Member enabled、无 stopState、无 runtime 错误、
  本轮不在跑（presence 为 available），且有 ≥1 个活着的子任务 ——
  `backgroundJobs.listForMember` running ∪ `subagentWatch.activeRuns()` 父链命中 ∪
  会话级 jobs running。
- 客户端 `memberWorkStatus()` 增加第三参：declared 为 idle/waiting 且 monitoring 为真时显示
  `monitoring`（新 locale 键 + `[data-status='monitoring']` 配色）。
- 活任务变化要推送到前端：subagent start/end 与 background job 起停处补
  `emitMemberPresenceChanged`（presence 作用域），否则徽章只在下次整表刷新才变。

## 不做的事
- 不改 Harness、不改 agent loop、不动 shipped 默认值。
- 不新增账本操作种类、不加投机注册表/兼容层。
- `team_set_status` 的工具枚举保持 busy/idle/waiting/free（monitoring 由 Host 派生，Member 不声明）。

## 验证
- `npm run typecheck`、`npx vitest run`（host + client + tool 三个包）、
  `npm run generate:typert` 后 `typert-generation.spec.ts` 绿。
- 可见 UI 改动 → `npm run test:browser`，看 `artifacts/browser/` 截图（桌面 + 390×844）。
