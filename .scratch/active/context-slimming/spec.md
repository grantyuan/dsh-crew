# 上下文瘦身：1+2+3+4 全面方案（决策快照）

状态：待 human 拍板（2026-11-20）
口径来源：human 42583「按 1+2+3+4 给出全面的方案，对于 harness 侧的改动，要单独列出来」

## 0. 现状实测（本席本会话 request/header 与 system/message，非估算）

换算口径：本机实测 **3.2 chars ≈ 1 token**（144 工具 134,803 chars ↔ 42,126 tok）。

一轮请求的固定前缀 = 工具 schema + system prompt + 用户前缀块：

| 组成 | chars | tok |
|---|---|---|
| 工具 schema（144 条） | 134,803 | 42,126 |
| system prompt | 34,475 | 10,773 |
| AGENTS.md | 9,833 | 3,073 |
| 身份 + 私有记忆索引 | 8,511 | 2,660 |
| skills 目录 | 1,951 | 610 |
| 会话描述 | 869 | 272 |
| **合计** | **190,442** | **59,514** |

工具面按族拆分（tok 与 14 天真实调用量并列，538 个 agent-team 会话 / 117,885 次 tool-call）：

| 族 | 条数 | chars | tok | 14 天调用 |
|---|---|---|---|---|
| core | 41 | 32,924 | 10,289 | 96,420 |
| browser | 48 | 34,236 | 10,699 | **1** |
| team + ctx | 16 | 35,491 | 11,091 | 14,234 |
| mnemon | 16 | 13,047 | 4,077 | **3** |
| taskboard | 10 | 10,144 | 3,170 | 6,841 |
| search | 10 | 7,362 | 2,301 | — |
| ssh | 6 | 4,538 | 1,418 | 309 |
| config | 5 | 2,537 | 793 | **0** |
| im | 3 | 1,886 | 589 | **0** |

**零调用工具 89 个、67,935 chars ≈ 21,230 tok。** 这不是"偶发浪费"，是常驻成本。

system prompt 34,475 chars 的构成：

| 段 | chars | 说明 |
|---|---|---|
| persona（cordis.patch.yml:32 `prefix: |-`） | 15,265 | 10 个一级标题的团队协作规程 |
| codegraph MCP 说明书 | 9,384 | 外部 MCP server 自带 instructions |
| mnemon 重复注入 | 3,247 | 同一段 576 chars 被注入 **6 次**，浪费 2,671 |
| codegraph 插件自带指引 | 522 | `<!-- CODEGRAPH_START -->` 段 |
| 其余（skill discipline / loop discipline 等） | 6,057 | |

## 1. 方案 1：死重工具面清零（按角色裁工具面）— 目标 −16.2k tok

### 机制现状
`packages/agent-team/src/member-runtime.ts:233-254` `applyMemberToolPolicy` 已实现按成员裁面：
读 `member.capabilities.tools.allow` → 过滤当前工具面已知名 → 并入 `AGENT_TEAM_TOOL_NAMES` 16 名 →
`agentCtx.tools.restrict({ allow })`。GUI 侧 `TeamMemberEditor.tsx` 只回显不编辑（:944 注释明说）。

### 为什么不直接用 allow
allow 是"白名单"，每加一个工具、每次 Harness 升级都要改所有角色模板；且现有 144 条工具里
真正需要的约 55 条，白名单要枚举 55 个名字，模板维护成本高于收益。**改成 deny 增量语义。**

### 改动（agent-team 内，3 处 + 1 张表）
1. `packages/agent-team/src/types/entities.ts:261` —— `tools?: { allow?, deny? }`（skills 同形 :266）。
2. `member-runtime.ts:134-139` `deepCopyCapabilities` —— 补复制 `deny`。
3. `member-runtime.ts:233-254` —— `deny` 与 `allow` 二选一优先 `allow`；deny 同样先与当前工具面已知名取交集
   （`tools.restrict()` 对 `restrictableNames` 之外的名字抛 unknown global tool，见
   `/home/yus/work/deepseek-harness/packages/core/tools/src/index.ts:179-183`），再 `restrict({ deny })`。
4. 新增角色默认 deny 表（host config 一项 `toolProfiles`，按 presetId 取默认；成员显式 capabilities 覆盖默认）。

### 建议的角色默认 deny
| 角色 | deny | 省 tok |
|---|---|---|
| 开发/架构（默认） | browser 48 + mnemon 16 + config 5 + im 3 + ssh 6 | 17,576 |
| 需要浏览器的 UI 角色 | mnemon + config + im + ssh | 6,877 |
| 需要记忆的角色 | browser + config + im | 16,081 |

第一档即可把工具面从 42,126 降到 24,550。

## 2. 方案 2：团队工具 schema 瘦身 — 实测 −5,136 tok

真源在 `packages/tool-agent-team/src/index.ts`（team_* 13 条）与 `packages/tool-agent-team/src/context-tools.ts`（context_* 4 条）。
现状 16 条 35,491 chars，description 占 43%（team_message 单条 6,745 chars 里 parameters 就占 4,299）。

规则：工具 description ≤400 chars（只写"何时调用 + 返回什么 + 一个坑"），参数 description ≤120 chars，
叙事性说明搬 `docs/team-collaboration/tools.md`。

逐条模拟（按上述上限截断，实测字符数）：

| 工具 | 现 | 后 | 省 |
|---|---|---|---|
| team_message | 6,745 | 2,479 | −4,266 |
| team_queue | 3,868 | 2,343 | −1,525 |
| context_rollover | 2,982 | 1,167 | −1,815 |
| context_interrupt | 3,015 | 1,668 | −1,347 |
| team_watch | 2,645 | 1,446 | −1,199 |
| context_timeline | 1,834 | 603 | −1,231 |
| team_job | 2,574 | 1,573 | −1,001 |
| team_view | 1,709 | 894 | −815 |
| team_supervise | 1,658 | 934 | −724 |
| team_claim | 1,966 | 1,327 | −639 |
| team_set_status | 1,525 | 906 | −619 |
| team_rate | 1,744 | 1,249 | −495 |
| team_thread | 1,614 | 1,183 | −431 |
| context_checkpoint | 956 | 635 | −321 |
| team_inbox | 656 | 650 | −6 |
| **合计** | **35,491** | **19,057** | **−16,434 chars ≈ −5,136 tok** |

taskboard 10 条同法只省 447 chars（外部插件，另议）。

**与方案 4 的顺序耦合**：persona 里"Audiences and channels / Message shape / Etiquette / Claiming work"
四节共 5,322 chars 与 team_message / team_claim / team_set_status 的 description 大量重复。
必须先定"规程归 persona、契约归 schema"，再两边同时收，否则会删掉唯一一份说明。

## 3. 方案 3：团队管理面按需解锁 — 目标 −6.1k tok

现状：`packages/tool-agent-team/src/index.ts:1348-1361` 的 13 条 `ctx.tools.register(x)` **全部无 options**，
即无 `when` 门控；leader 专属只写在 description 与 ledger 拒绝里。非 leader 成员照样全额吃这些 schema。

`ToolRegistrationOptions.when?: (context) => boolean`（`/home/yus/work/deepseek-harness/packages/core/tools/src/contracts.ts:115-124`）
为 false 时工具从 declarations 与 dispatch **双双排除** —— 这是零成本下线的正解，且是 agent-team 自己的代码，不改 harness。

改动：`apply(ctx)` 里给下列注册补 `when`：

| 门控 | 工具（括号内为方案 2 之后的大小） | 省 chars | 省 tok |
|---|---|---|---|
| leader 专属 | team_queue(2,343)、team_watch(1,446)、team_rate(1,249)、team_supervise(934) | 5,972 | 1,866 |
| 按需（长任务成员） | team_job(1,573) | 1,573 | 492 |
| 按需（自管上下文成员） | context_rollover(1,167)、context_interrupt(1,668)、context_timeline(603)、context_checkpoint(635) | 4,073 | 1,273 |
| **合计** | | **11,618** | **3,630** |

`team_agree_agent_free` 也要加 leader `when`，但它当前不在本会话可见的 144 条工具里
（已安装包 `@grantyuan/dsh-crew@0.2.3` 的 `tool-agent-team/lib/index.js:554` 定义了它、:1294 注册），
所以它的 ~1,000 chars 不计入上表基线；实际落地时是"本来就不出现 → 明确不出现"。

需要一个安全谓词：`host-access.ts` 加 `isLeader(agent)`（`member(agent)?.leader === true`，捕获 throw 返回 false；
`member()` 缺成员时 throw `'team tool requires an active Team Member'`）。

## 4. 方案 4：指令侧四处 — 目标 −8.5k tok

### 4a codegraph MCP 说明书（−9,384 chars ≈ −2,933 tok）
这 9,384 chars 是外部 MCP server `codegraph` 通过 MCP `instructions` 自带的
（`# Codegraph — code intelligence` 857 + `## One tool` 1,067 + `## How to query` 1,685 +
`## Anti-patterns` 2,486 + `## Limitations` 3,262）。插件自己注入的指引只有 522 chars，不是大头。
**做法：profile 里不挂该 MCP server，保留插件指引 + `codegraph explore` CLI**（插件指引已写明 CLI 用法）。
注意：**不能靠调小 `maxInstructionBytes` 瘦身** —— `packages/mcp/mcp-client/src/connection.ts:317-325`
超限是 `throw McpLocalError`，调小会让 MCP 连接启动失败。

### 4b mnemon 重复注入（−2,671 chars ≈ −835 tok）
真因：`/home/yus/.dsh/profiles/web/cordis.patch.yml:280` 与 `:1043` **配置了两份 `- id: mnemon`**，
两份 config 几乎相同，叠加 memoryView 多个 entries 让同一 waterfall 注册多次 → 每次 assemble 依次 push 一遍
（`dsh-mnemon/lib/index.js:8075-8077` 的 `SNAPSHOT_GUIDANCE` / `ROUTING_GUIDANCE` 各出现 6 次）。
**做法：删掉 :280 那份。** 顺带修 :1094 `mnemon-source-runtime` 被 `disabled: true` 而 :280 又
`include:mnemon-source-runtime` 的自相矛盾。

### 4c 成员私有记忆索引（−≈2,300 tok）
现状本席 memory.md 9.9 KiB，注入模板在 `packages/agent-team/src/member-context.ts:108`
（`<team-member-private-memory>` 段，含 usage/warning 长文案）。
做法：索引压到 2–3 KiB（细节下沉 notes/，索引只留一行一簇），同时精简 member-context.ts 的 usage/warning 文案。

### 4d persona 瘦身（15,265 → ≤8,000 chars，−≈2,270 tok）
真源 `/home/yus/work/dsh-agent-team/cordis.patch.yml:32` `prefix: |-`（77 行）。
砍法：删与工具 schema 重复的段落；"Private space / Interruptions and continuations / Context management"
三节共 4,924 chars 可压到 1,800 以内（这三节是低频操作，细节进 docs）。

## 5. 汇总：1+2+3+4 后的预期

| 阶段 | 工具 schema | system prompt | 用户前缀 | 合计 tok |
|---|---|---|---|---|
| 现状 | 42,126 | 10,773 | 6,615 | **59,514** |
| +方案 1 | 24,550 | 10,773 | 6,615 | 41,938 |
| +方案 2 | 19,414 | 10,773 | 6,615 | 36,802 |
| +方案 3 | 13,252 | 10,773 | 6,615 | 30,640 |
| +方案 4 | 13,252 | 4,735 | 4,315 | **22,302** |

到 ~22k（human 目标 10k 的 2.2 倍）。要进 10k 必须上方案 5（harness 侧按需注册），
或对 core 41 条（10,289 tok）再做角色裁面。

## 6. harness 侧改动（单独列出，与 1–4 解耦）

方案 1–4 全部落在 agent-team 仓 + profile 配置，**零 harness 改动**。以下是独立的 harness 侧清单，
按"是否阻塞 1–4"分两组。

### A 组：不阻塞 1–4，但决定能否进 10k
1. **`tool_search` 元工具 + 按需激活**（2–3 周，方案 5 本体）
   - 缺口：全仓无任何 `tool_search` / `tools.activate` 实现（grep 只命中 llm-pi-ai 测试里的协议字样）。
   - 已有可复用地基：`ToolRegistrationOptions.when`（contracts.ts:115-124）做准入；
     动态增删通道已通 —— `packages/core/agent-loop/src/agent.ts:700-712` 比较 baseline 与当前 tools，
     产出 `{ type: 'tool-addition' | 'tool-removal', toolName }` 的 developer/message。
   - **硬约束（必须写进实现）**：deepseek 路由 `toolUpdate: 'addition-only'`
     （`packages/llm/llm-deepseek/src/models.ts:15`），而 `projectToolUpdates`
     在 addition-only 路由上**丢弃 tool-removal**（`packages/llm/llm/src/content.ts:489-492`）。
     即"激活后可再关掉"在主力模型上做不到，只能加不能减。
2. **`deferLoading` 目前不省 token —— 需要 executor 侧配合**
   - `deferLoading: true` 全链已通（schema.ts:500/596/642、llm types.ts:523、
     deepseek serialize.ts:165 发 `defer_loading: true`），但序列化时**仍完整发送 name/description/input_schema**。
   - 所以它只是给 provider 的提示，客户端 payload 一分不少。要让它成为瘦身手段，
     需在 `projectToolSchema`（schema.ts:642-645）或 executor describe 路径
     （`packages/core/tool-executor-native/src/index.ts:15-17`）对 deferred 工具发"名字 + 一行说明"的 stub。
   - 这是**方案 5 的真正前置**，成本远小于 1。
3. **preset 声明工具策略**
   - `PresetDefinition = { id, name?, description?, order?, plugins }`
     （`packages/preset/agent-preset-registry/src/definition.ts:5-11`），无工具字段。
   - 后果：角色工具模板只能落在 agent-team 的 member.capabilities（方案 1 的做法），
     preset 无法自我描述"我这个角色要什么工具面"。若要角色模板可复用/可分发，需扩 preset 契约。

### B 组：修 harness 自身的浪费（成本低，建议随 A 组一并做）
4. **MCP 说明书改为可截断**：`packages/mcp/mcp-client/src/connection.ts:317-325` 超 `maxInstructionBytes`
   抛错改"截断 + 标注被截断"；或在 `server-context.ts:33-41` 支持 per-server `instructions: 'off' | number`。
   现状只能"挂或不挂"二选一，粒度太粗。
5. **`agent-instructions` 预算角色化**：`packages/context/agent-instructions/src/config.ts:26/43`
   `maxBytes` 是 required 的单一值（bundle 默认 65536，`packages/bundle/base/cordis.patch.yml:307-310`）。
   角色化压 AGENTS.md（现 9,833 chars）需要 per-scope 覆盖能力。
6. **系统提示按文本去重**：`packages/core/system-prompt/src/index.ts:618-695` 的 `assemble()`
   只按 section **name** 合并，同名不重复；但 waterfall push 相同文本、不同 name 的 section 会重复
   （mnemon 的 6 次就是这么来的）。加一道"同文本 section 只留第一份"的防御，避免同类问题复发。

## 7. 执行顺序建议

1. 方案 4b（删 profile 重复 mnemon 行）—— 10 分钟，−835 tok，零风险，先落。
2. 方案 4a（不挂 codegraph MCP）—— 半天，−2,933 tok，需确认 CLI 兜底可用。
3. 方案 2（schema 瘦身）+ 方案 4d（persona 瘦身）—— 同一批做，先定"规程归 persona、契约归 schema"的边界。
4. 方案 1（deny 语义）+ 方案 3（when 门控）—— 同一批做，都要动 member-runtime / tool-agent-team 注册处。
5. 方案 4c（记忆索引 + 注入文案）—— 独立可做。
6. A 组 2（deferred stub）→ A 组 1（tool_search）。

## 8. 未决

- 方案 1 的角色模板放 host config 还是进 GUI（TeamMemberEditor 现在只回显 tools.allow）？
- taskboard 10 条（3,170 tok，6,841 次调用）属外部插件，是否也纳入 deny 模板？
- AGENTS.md 9,833 chars 是否允许按角色裁剪（需 B 组 5）？

## 9. 成本口径与验收指标（2026-11-21 补，应 human 42713 之问）

### 9.1 价格（每 1M token，人民币；2026-11-21 human 提供 + 官方 USD 价按 7.1 汇率互校）

**读法**：human 给的「价格(2)」两列＝**两个模型**（不是闲/峰），两列均为**空闲时段**价：

| 项 | deepseek-flash（闲） | deepseek-v4-pro（闲） |
|---|---|---|
| 输入·缓存命中 | ¥0.02 | ¥0.15 |
| 输入·缓存未命中 | ¥1.00 | ¥4.50 |
| 输出 | ¥4.00 | ¥13.50 |

互校依据：官方 USD 价 ×7.1 得 flash 命中 $0.003→¥0.021、未命中 $0.15→¥1.07、输出 $0.60→¥4.26；pro 命中 $0.022→¥0.156、未命中 $0.66→¥4.69、输出 $1.98→¥14.06 —— 与 human 两列逐项吻合，故第一列＝flash、第二列＝pro。

**峰时**：human 表未给，按官方口径取 **2×**（flash 命中 ¥0.04／未命中 ¥2.00／输出 ¥8.00；pro ¥0.30／¥9.00／¥27.00）。峰时窗口＝北京时间 09:00–12:00、14:00–18:00（周一至周五），其余含周末全闲时。

### 9.2 40k → 10k 的省钱量级（每次省 30k 输入 ⇒ 2000 次＝60M token）

**deepseek-flash**

| 情形 | 2000 次·闲时 | 2000 次·峰时 |
|---|---|---|
| 全未命中（现状，实测命中 0.0%） | **¥60** | **¥120** |
| 一半命中 | ¥30.6 | ¥61.2 |
| 全命中（前缀字节稳定后） | ¥1.2 | ¥2.4 |

**deepseek-v4-pro**

| 情形 | 2000 次·闲时 | 2000 次·峰时 |
|---|---|---|
| 全未命中 | ¥270 | ¥540 |
| 一半命中 | ¥139.5 | ¥279 |
| 全命中 | ¥9 | ¥18 |

多轮沟通按轮数乘（flash 未命中、5 轮 ⇒ ¥300 闲时／¥600 峰时）。输出侧不受前缀影响，不计。

**本会话实账**：5.32M input token × flash 未命中 ¥1/M ≈ **¥5.3**（全闲时口径）——省钱绝对值不大，与「10k 的主要收益是腾上下文」的判断一致。

### 9.3 实测：本席本会话缓存命中率 0.0%

`acp_cache`（69 次请求，输入 5.32M tok）：
- 缓存命中 **0 tok（0.0%）**；
- 未命中拆分：新内容 187.5K、压缩重付 747.8K、**上游 TTL/节点轮换 4.39M（82%）**；
- 另有 2 次 host 重写系统提示（prompt rewrite）直接作废前缀，额外重算 **339.3K tok**；
- 中位命中率按输入规模分档（40K/60K/80K/100K）全为 **0%**。

⇒ 当前那 40k 固定前缀**基本按未命中价反复购买**，所以压缩它确有真金白银的收益；
反过来，一旦前缀做到字节级稳定、命中率拉起，这 30k 的省钱意义会缩到 $0.18 量级。

### 9.4 结论与新增验收指标

- 账单视角：flash 上按 ¥60～¥120 / 2000 次（单轮、全未命中）报预算；pro 上 ¥270～¥540。省钱绝对值小，**不是本方案的主要收益**。
- 价值视角：10k 的主要收益是**腾出 30k 对话空间**（本会话均值 77k/请求，固定前缀过半）⇒ 减压缩次数、少丢细节；省钱是次要收益。
- **更值钱的一条**：把前缀做到字节稳定、命中率拉到 85%，等于把输入单价从 ¥1/M 压到 ¥0.02/M（**50×**），收益大于把 40k 砍到 10k，且**不需要删任何内容**。故 4b（去重复段）/4a（压 MCP instructions）/4d（缩 persona）应优先于方案 1/2/3 落地。
- **新增验收指标（写入本 spec，交付时必测）**：
  1. **固定前缀 token 数**：改前 59,514 → 目标 ≤22,302（1+2+3+4），基线以 `acp_cache` 的「initial bill / 首请求 input」为准。
  2. **缓存命中率**：改前 0.0% 为基线，改后用同口径（连续 ≥100 次请求）复测；目标 ≥85%（`acp_cache` 的 INVESTIGATE 阈值）。
  3. **prompt rewrite 次数**：改前本会话 2 次／339.3K tok 重算，改后应为 0（前缀字节稳定 ⇒ 不触发 host 重写）。
  4. **每请求 input 中位数**：改前 77K，改后按比例下降。
- 指标 2/3 与方案 4b/4d 直接相关（4b 消除重复段、4d 缩短 persona ⇒ 前缀更短更稳），建议 4b/4a/4d 落地后立即测一轮，作为后续 1/2/3 的回归基线。
