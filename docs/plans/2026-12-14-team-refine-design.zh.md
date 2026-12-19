[English](2026-12-14-team-refine-design.md) | 中文

# Team Refinement Wave — 设计

日期：2026-12-14 · 状态：proposed（实现进行中） · 分支：feat/team-refine

## 目标

按 operator 的要求，沿四个方向精简 dsh-crew Agent Team：

1. 精简所有 agent-team system prompt —— 缩短长度，去掉无用描述。
2. 增加 decision-model 支持作为工具；其配置放在全局 UI 页面。
3. 作为 agent manager，绝不调用会一直占用主 session thread 的工具 ——
   team member 无法向正在阻塞等待的 manager 投递消息。
4. 精简新消息 mention 逻辑（上下文注入）—— 目前上下文往往只在显式 @-mention、
   长时间延迟或 human 发出新 prompt 时才到达 agent。

## 现状（证据）

- Prompt 面：packages/tool-agent-team/src/index.ts 中 19 个 model-facing 工具
  （名称见 AGENT_TEAM_TOOL_NAMES，member-runtime.ts:45-65）。描述最长 2421 字符
  （index.ts:471 team_message）、1350（:1292）、1300（:989 team_watch）、
  1234（:1147 team_job）、1094（:740 team_view）。Host 注入的引导段落也在
  packages/agent-team/src/index.ts（role 段落、wake 通知）。
- Prompt 组装：member-runtime.ts —— MEMBER_PROMPT_SECTION_NAME 'team:member-prompt'
  （order 10300），carried prompt 经 member-prompt-carry.ts，protected sections 包含
  每个工具的 tool:<name> section；applyMemberToolPolicy 把 member 工具面限制为
  allow-list 并集。
- LLM 辅助先例（纯构造 + 容错解析、按 feature 选模型）：member-prompt-curation.ts
  （buildCurateMessages/parseCurateProposal）、context-relevance.ts（有界相关性分数）、
  thread-digest.ts（buildDigestMessages/parseThreadDigest），digestModelSelection(workspaceId)
  位于 agent-team/src/index.ts:5581。模型类型 AgentTeamModelSelection
  （provider/model/reasoningEffort）在 types/entities.ts:184。
- Settings UI：client 经 ctx.slots.inject 注册 settings.section
  （client-agent-team/src/client/index.ts:603 → HumanSettingsSection.tsx）。
  可复用表单控件：multi-menu-field.tsx、schedule-recurrence-field.tsx。
- Manager 唤醒路径：team_watch 已按 cadence 采样并向 leader 的 Inbox 投递 Team Assistant
  通知；它绝不重置、中断或向被观察的 Member 发消息。未被 @ 的发送会通知 leader
  （存在时，index.ts:7647 announceUnaddressedSend → unaddressedSendNoticeText，
  mentions.ts:76-83）。queue-advance.ts wake 通知复述路由纪律。member-context.ts
  在 agent/pre-step 注入 <team-member-private-memory>。

## 设计

### R1 — Prompt 精简

重写插件注入的每个 model-facing 字符串，保持合同不变：

- 工具描述（19 个）+ 参数描述：目标描述 ≤450 字符，每参数 ≤160 字符。
  结构：做什么 → 何时用 → 关键约束。删减：重复示例、复述工具名、语气填充。
- Host 注入引导（role 段落、wake 通知、验收引导）：保留纪律，去掉冗余；
  每段引导保持在 ~120 词以内。
- 不改工具名、不改参数/enum、不改持久化 id（AGENTS.md 护栏）。
- 增加长度守卫测试，断言每条描述 ≤ 预算，防止回归。

### R2 — Decision-model 工具（team_decide）

- 在 tool-agent-team 新增工具；加入 AGENT_TEAM_TOOL_NAMES，member 与 manager 都可用。
- 输入：{ question, options[], context?, workspace? }。输出：
  { choice, rationale, confidence } —— 调用方可采纳的结构化建议。
- Host 侧：新 decision-model.ts，沿用既有模式 —— 纯消息构造
  （buildDecideMessages）+ 容错解析（parseDecideProposal），有界
  （一条建议，绝不产生持久副作用），类似 context-relevance.ts。
- 模型解析：先取调用 member 选定的决策模型配置，再取部署级默认配置，
  最后回退到调用 member 自己的当前模型路由（优雅默认 —— 工具绝不因缺配置而失败）。
- 故障转移：配置内按序转移 —— 某条路由在流式层失败、被截断或答复不合约定时，
  调用移到下一个候选模型。
- 配置（独立 UI 页面）：专属「决策模型」settings section
  （settings.section → DecisionModelSettings.tsx），管理部署级决策模型配置 ——
  每项配置含一个人工命名与一组按序排列的路由（首模型优先，最多四个故障转移
  候选在后）—— 以及 team_decide 回退使用的默认配置。
- 成员选择：member 在 Agent 编辑器中选择一项配置（或不选）；member 的
  decisionModel 字段存储配置 id，写入时对照保留配置校验。
- 存储：Host 把整个列表与默认项作为 volatile 设置持久化（decisionModelProfiles、
  decisionModelDefaultProfileId），经 setDecisionModelProfiles 一次校验提交整体重写。
- 理由："decision model support as tool" 读作 LLM 辅助建议；operator 未及时回答
  澄清问题（ask_user_question 超时），故这是有记录的假设 —— 见 Assumptions。

考虑过的替代方案：（A）仅决策记录工具（无 LLM）—— 否决，它不增加模型支持；
（B）记录 + 建议都要 —— 否决，属于投机性 registry 蔓延
（AGENTS.md：每个概念一个权威 projection）。

### R3 — 非阻塞 manager

原则：manager 可调用的每个工具都立即交还控制权；异步进展以 Inbox 通知到达，
在 manager 下一轮唤醒它。

- 审计每个 manager 面向工具的阻塞语义。team_watch 已按 cadence 采样并通知
  （非阻塞）—— 保留。team_message/team_queue 发后即忘 —— 保留。任何等待式
  调用必须有界：返回一个采样或安排一次唤醒，绝不持有 session thread
  （工具内不得有轮询循环）。
- 更新 manager 引导段落，教会事件驱动模式：dispatch → 结束本轮 → 在 Inbox
  通知上唤醒（watch 通知、liaison、截断、queue-advance 唤醒）。
- Member→manager 投递由构造保证：消息进入 manager 的 Inbox ledger，Host 唤醒
  manager；manager 绝不需要主动轮询才能收到。

### R4 — Mention / 上下文注入精简

今天的缺口：agent 通常只在被 @-mention、长时间延迟后、或 human 发新 prompt 时
才获得新消息上下文。活跃 thread 上未被 @ 的 member 间发送不能可靠到达该 thread
上的活跃 member。

- mention 解析保持原样（mentions.ts 的 resolveBodyMentions/scanBodyHandles 可用）。
- 扩展未指定收件人的路径：当一次发送没有点名任何 member 时，通知 leader
  （既有，index.ts:7647），并且向该 thread 上活跃的 member（持有任务或最近在该
  thread 发帖者）提供 thread digest，复用 thread-digest.ts，使他们无需显式
  mention 也能收到上下文。
- 唤醒时上下文：Inbox wake 通知携带最近 thread 活动的简短 digest 摘录
  （以 DIGEST_MAX_TOKENS 为界），被唤醒的 agent 在同一次投递中就拥有周围上下文
  —— 无需单独的 fetch 往返。
- 构造上即事件驱动：通知在发送时投递，而非采样延迟。

## 验证计划

- 单元测试：decision-model 构造/解析；mention + 未指定收件人 digest 路径；
  prompt 长度守卫；wake 通知内容。
- 每个触及的 package 跑 npm run test；因为 R2 增加了可见 settings UI，
  必须 npm run test:browser（AGENTS.md）。
- 手动：在 desktop 与 390×844 检查独立的「决策模型」settings 页面。

## 待 operator 复核的假设

1. Decision model = LLM 辅助建议工具（澄清超时）。
2. Decision-model 配置放在独立的「决策模型」settings 页面（取代原波次在现有全局 Team settings section 中的单字段方案，按 operator 指示）。
3. 未配置 decision model 时的回退 = 调用者自己的模型路由。

## 范围之外

- 除增加新工具外的 preset 重设计；重命名持久化 runtime id；
  改动 Harness 上游（Team 保持外部插件）。
