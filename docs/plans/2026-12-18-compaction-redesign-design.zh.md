# 压缩重设计 — 设计

[English](2026-12-18-compaction-redesign-design.md) | 中文

日期：2026-12-18 · 状态：已批准（本次变更已实现）

## 目标

此前的压缩几乎遮蔽了整段对话 surface。本次重设计让压缩在保住 agent 记忆与 provider 缓存的同时节省 token，并让 agent 能找回任何历史压缩片段：

1. 以下内容不被压缩：系统提示词、tool 定义、最近三次对话、AGENTS.md（除非文件已改变）、skills（除非新增或改动）。
2. 压缩后信息的原始数据保存到磁盘，保存地址注入上下文，供 agent 回忆检索。
3. 压缩完成后，未变化的常驻上下文（系统提示词、AGENTS.md、skills）不被重复注入或重复总结。
4. 结果目标：最大限度保证记忆、提高缓存命中率、节省 token 消耗、历史片段可找回。

## 现状（证据）

- Surface 布局：`system/message` head 是 surface 节点 0，被排除在每个可压缩 range 之外（harness `region.ts selectCompactableRange`）；tool schema 走请求 `tools` header、根本不是 surface 消息，压缩碰不到它们。
- 强制缩减已保留最近三个 `user/message` 边界（`forced-compaction.ts FORCED_COMPACTION_RETAIN_REQUESTS = 3`）——但它把每个 `user/message` 事件都计数，于是程序注入的上下文（memory 块、skill catalog、AGENTS.md baseline、hint、runtime snapshot）占掉了本属于真实对话的保留名额。
- AGENTS.md、skills、私有记忆作为独立 `user/message` producer 注入、带变更检测（digest/baseline/version）；压缩遮蔽它们后，producer 因「我的 payload 是否仍在 surface 可见」检查失败而重新注入——能自愈，但检查点仍会浪费预算去重总结反正会被重新提供的内容。
- 被中断的压缩（summarization 中途进程重启）留下未闭合的 `compaction/start`、持有 session 压缩锁；`assertCompactionInactive` 此后把每一次后续压缩都当作 busy 拒绝。已在被委派子 session（`call_0a374e932a784bd3b6e6e4e1`，"dev-thomas-13"）上实际观察到：6 次成功压缩后，03:57 的 `compaction/start` 没有 `summary`/`end`，且再无后续活动。

## 设计

### 1. 稳定受保护前缀

- 系统 head（节点 0）与请求 header 的 tool schema 保持 harness 原样：永不压缩、跨轮次字节稳定，provider 前缀缓存持续命中。
- 最近三次保留名额只计真实对话请求：producer 声明了注入上下文 form（`instructions`、`catalog`、`snapshot`、`notice`、`recall`）的 `user/message` 绝不消耗保留名额（`forced-compaction.ts` 的 `isConversationBoundary`）。无 form 的消息与 `relay`——human 轮次与委派工作转达——才是对话。被注入的消息留在保留区内，被遮蔽时由 producer 重新提供，因此未变化的 AGENTS.md/skills/memory 上下文绝不会被重复总结。

### 2. 压缩中段

- 检查点沿用出厂八段结构（`COMPACTION_INSTRUCTION`），并新增一条规则：注入的上下文消息在压缩后会被自动重新提供——只从中捕获与任务相关的事实，绝不在检查点里复述其内容。
- 总结请求仍是所路由请求的真实前缀（系统 head + region + tools + instruction），保住 provider 对辅助调用的热 KV 缓存。
- provider 对重放的定价高于密度启发式、仍拒绝请求时，给予有界重试：重放缩减到最近尾部——最多两次、每次重新定尺生成预算——失败才浮现，因此估算器漂移绝不会让压缩死锁。

### 3. 磁盘原文存档

- 每次压缩在检查点替换原文之前，先把该 region 的原文存档（`compaction-archive.ts`）：每次压缩一个 JSONL 文件——每行一条消息（`id`、`role`、`source`、`content`）——外加文件级 `index.jsonl`（`file`、`fragments`、`createdAt`）。
- 位置：Member 存档在 `<private>/compaction-archive/`，与 `memory.md`、`notes/`、`skills/` 并排；被委派 child（没有 Member 目录）存档在 `dshHomePath('agent-team', 'compaction-archive', 'v1', <净化后的 session id>)`。
- 存档是稳定、带版本、机器可读的召回契约；bundle 不拥有索引或检索服务。
- 存档尽力而为：存档失败只把该次压缩降级为「仅摘要可召回」（检查点照常落地），并在 `[agent-team]` console 车道上报。

### 4. 召回指针注入

- 落地的检查点携带确定性的单行指针块（`renderArchivePointer`）：存档文件地址、索引地址、片段数与召回路径——与总结模型写了什么无关。
- 常驻私有记忆块列出存档目录（`member-context.ts` 的 `memoryPathsBlock`），因此召回地址在两次压缩之间也始终在上下文里。
- 召回是委托式的：agent 直接读 JSONL 文件，或经运维方配置的 memory MCP（如果配置了）。Team 不自建召回工具。

### 5. 陈旧压缩锁恢复

- `repairStaleCompactionLock`（`forced-compaction.ts`）镜像引擎的入口状态规则：当最新的压缩 bracket 只有开启没有闭合、且没有更新的 `session/end-seed` 把它重新归父时，策略在权衡各 tier 之前补上匹配的、仅日志的 `compaction/end`（携带开启 marker 的 `compactionId`、`sourceCommandId`、`turn`，外加恢复用 `error` 字符串）。
- 修复在每个 pre-step 与每条响应式 keep-recent 路径上运行，对每个 bracket 幂等，且绝不拦截该 step：闭合干净的 bracket 或已被 seed 重新归父的 marker 原样不动。

## 目标映射

- **记忆保留**：什么都不丢——原文全量逐字存档；检查点承载语义状态；`memory.md` 保有常驻长期记忆。
- **缓存命中率**：稳定前缀（系统提示词、tools、未变化的 AGENTS.md/skills/memory）保持字节稳定；检查点与指针落在其后的尾部。
- **token 节省**：上下文只装稳定前缀 + 紧凑检查点 + 一行指针 + 最近尾部；被存档的中段绝不重回上下文，检查点也跳过会被重新提供的内容。
- **可找回**：指针在每个检查点与常驻记忆块里点名存档地址；召回经文件读取或运维配置的 MCP 完成。

## 实现映射

- `packages/agent-team/src/compaction-archive.ts`（新）：存档目录契约、JSONL + 索引写入、指针渲染。
- `packages/agent-team/src/member-compaction.ts`：两条 summarize 路径都存档、把指针块追加到检查点、新增指令规则。
- `packages/agent-team/src/forced-compaction.ts`：对话边界计数、`repairStaleCompactionLock`、策略修复调用。
- `packages/agent-team/src/member-context.ts`：常驻记忆路径块中的存档目录。
- 测试：`compaction-archive.spec.ts`（新）、`forced-compaction.spec.ts`、`member-context.spec.ts`、`member-lifecycle.spec.ts`。