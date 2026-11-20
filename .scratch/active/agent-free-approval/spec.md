# Agent 下班审批（free 需 Human/负责人批准）设计快照

状态：设计已确认（用户提出于 2026-11-20；两轮澄清未答复，按其明确诉求采用推荐判定）
基线日期：2026-11-20
基线仓库：dsh-crew `feat/tasks-kanban-inbox-removal`（看板工作项 01 已完成、02–05 待做；本工作项优先实现，票据叠加在同一分支）

---

## 0. 结论摘要

1. **`free` 从自申报改为审批制**：模型调用 `team_set_status('free')` 不再直接提交 `team/member-status-changed`，而是被 Host 拦截转为新账本操作 `team/member-free-requested`：该成员声明状态置为 `waiting`，成员记录落一个待审批标记（`freeRequest.requestedAt`，ISO 字符串，每成员至多一个 pending）。重复申请得到明确拒绝提示。**不新增申请工具**——用户只要求新增 `team_agree_agent_free`。
2. **审批 = 新工具 + Human 行内入口**：新工具 `team_agree_agent_free`（参数 `member` + `decision: 'agree' | 'deny'`），仅 designated leader 可经模型调用（工具侧 exec 校验 + 账本 human-or-leader 权威分支，复用 `assertQueueActor` 的分支形状）；Human 经新 `@Remote('memberFreeDecide')`（Host 注入 `agentTeamHumanActor()`）+ Web Client Agent 行菜单的 批准/拒绝（仅 pending 时出现），非乐观写，提交后由 workspace 唤醒刷新。
3. **审批结果**：agree → 清除待审批标记，成员状态提交为 `free`（此后被现有投递门密封：仅 Human 与 designated leader 可达——不变）；deny → 清除标记，状态回落 `idle`，并以审批人 actor 向该成员发送"继续工作"通知（审批人 actor 天然豁免密封门）。两件通知（申请通知、审批结果通知）走 `queue-advance.ts` 的固定文案模式：申请通知以 Assistant actor 发给 Human + designated leader；结果通知以审批人 actor 发给该成员。
4. **"未批准则继续工作"的机械语义**：pending 期间成员状态是 `waiting`（可达、可被唤醒、报告检查照常），未被密封；deny 后 `idle`（在岗）。`working` 的 Host 管理与投递自动翻转完全不变。
5. **回合关闭契约保持**：response-guard 的 terminal 集合与逻辑不动——`free` 调用仍关闭回合（拦截后工具结果文案告知"申请已提交，等待审批"）；`waiting` 本身也是 terminal，二次关闭无碍。只改工具描述教模型新流程。
6. **明确不做**：`busy` 不加审批（保持自申报，密封语义与 free 相同但不需批准）；schedule 窗口 / 会话归档不与 workStatus 耦合（维持现状）；无审批超时、无多请求队列；Human 自身状态（无 workStatus 写入面）不变。

## 1. 用户口径

原始请求（2026-11-20）：

> agent如果要进入free（下班）状态必须得到manager或human的同意（需要提供i一个结构team_agree_agent_free工具，只有manager和human可以调用），否则应该继续工作

已确认澄清：

| 问题 | 结论 |
| --- | --- |
| 申请如何发起？ | 用户未答复；按其"只加 team_agree_agent_free"的诉求判定：`team_set_status('free')` 自动转为申请（方案 A），不加独立申请工具 |
| 拒绝路径？ | 用户未答复；同一工具承载 `decision: 'agree' | 'deny'`（名称保留用户要求的 `team_agree_agent_free`），deny 是显式账本操作（拒绝也是审批结果，不能让 pending 无限悬挂） |
| Human 批准入口？ | 工具是模型面；Human 走 Web Client 行内批准（仓库铁律：Web Client 是 Human 的唯一控制面） |
| "manager" 指谁？ | 仓库概念是 designated leader（`member.leader === true` 且 enabled 且参与）；human-or-leader 分支与队列写权威一致 |

## 2. 现状基线

| 事实 | 落点 |
| --- | --- |
| `AgentTeamMemberWorkStatus = 'working' \| 'busy' \| 'idle' \| 'waiting' \| 'free'`；自申报集合 `['busy','idle','waiting','free']`；默认 `idle` | `entities.ts:297-303` |
| `workStatus` 是成员 durable 字段，仅由 `team/member-status-changed` 写入；strictly self-declared（actor 必须是成员本人） | `entities.ts:400-407`、`ledger.ts:1456-1490`、replay 校验 `ledger.ts:4586-4597` |
| `team_set_status` 工具：enum 不含 working；描述教模型 free 的可达语义；`working` 由 Host 投递自动落 | `tool-agent-team/src/index.ts:589-615` |
| response-guard：`TERMINAL_STATUSES = ['idle','waiting','free']`，turn 收尾 nudge 要求调用 team_set_status | `response-guard.ts:8-11,270` |
| free/busy 投递门：仅 Human 与 designated leader 可达，拒发不留账本事实 | `ledger.ts:6569-6595` `assertDeliveryReachable` |
| human-or-leader 权威分支成熟范式（队列写 `assertQueueActor`、`team_rate` human/leader 双分支 + replay 镜像） | `ledger.ts:6757-6765`、`ledger.ts:1314-1345`、`4955-4960` |
| 通知文案范式：`queue-advance.ts` 纯文本构造器 + Host announce（Assistant actor、收件人显式） | `queue-advance.ts`、`index.ts:4096-4131` |
| 成员实体时间戳惯例：ISO 字符串（如 queue entry `addedAt: string`） | `entities.ts:704` |
| Client 状态面：行 chip（presence working 覆盖 + workStatus）、行菜单无任何 workStatus 写入 | `TeamMemberRow.tsx:56-63`、`TeamAgentsPanel.tsx:555-599` |
| designated leader 判定：enabled + `leader === true` + 参与 | `ledger.ts:6597-6603` |

## 3. 数据模型

```ts
/** AgentTeamAgentMember 新增 durable 字段：pending 下班申请；被审批操作清除。 */
readonly freeRequest?: { readonly requestedAt: string } | undefined

/** 新操作 1：成员申请下班（自申报权威；由 team_set_status('free') 拦截产生）。 */
export interface AgentTeamMemberFreeRequestedOperation extends AgentTeamOperationBase {
  readonly kind: 'team/member-free-requested'
  data: { readonly memberId; readonly workspaceId; readonly previous: AgentTeamMemberWorkStatus }
}
// apply: workStatus → 'waiting'；freeRequest → { requestedAt }（时间戳取操作记账时刻，惯例 ISO 字符串）

/** 新操作 2：审批结果（human 或 leader 权威）。 */
export interface AgentTeamMemberFreeDecidedOperation extends AgentTeamOperationBase {
  readonly kind: 'team/member-free-decided'
  data: { readonly memberId; readonly workspaceId; readonly decision: 'granted' | 'denied' }
}
// apply: freeRequest → undefined；workStatus → granted ? 'free' : 'idle'
```

两操作 scope 均为 memberWorkspaceScopes（唤醒 workspace 作用域，Client 行随之刷新）；不触碰 Thread 投影。

## 4. 权威与校验

- **申请**：actor 必须是该成员本人（沿用 member-status-changed 的 self-declaration）；已存在 pending → 拒绝（明确报错文案）；已处于 `free` → 拒绝；`previous` 必须与记账时刻投影一致（replay 镜像 member-status-changed 的 previous-match 校验）。
- **审批**：human 通过 `assertHumanActor`；member 必须参与且 `leader === true`（否则 "only the Human or the designated Team leader…"）；无 pending → 拒绝；replay 镜像同一分支并校验 pending 存在、仅 freeRequest 与 workStatus 两个字段移动。
- **幂等**：两操作均走 byRequest 索引 + assertSame 碰撞围栏（同载荷重试复放既有结果，异载荷抛碰撞），与现有 commit 范式一致。

## 5. 工具与守卫

- `team_set_status`：工具描述改为——free 是申请制，调用后进入待审批（状态 waiting），由 Human/负责人批准；未批准继续工作。enum 与参数形状不变。
- 新工具 `team_agree_agent_free`：`member`（必填，申请者 handle/id）+ `decision`（必填，`'agree' | 'deny'`）；工具描述声明仅 designated leader 可用、Human 在 Web Client 批准；注册进 `AGENT_TEAM_TOOL_NAMES`（preset 校验）。
- Host 路由：`setMemberStatusForAgent` 在 `status === 'free'` 时改走 `requestMemberFree`，工具结果文案 "Free request submitted — awaiting approval from the Human or your Team leader; keep working meanwhile."
- response-guard：逻辑不动（free 调用仍 terminal、waiting 亦 terminal）；如其文案断言涉及 free 语义则随描述同步。
- 通知（新 `free-request.ts`，queue-advance 范式）：`freeRequestNotice(handle)`（Assistant → Human + designated leader）；`freeDecisionNotice(handle, decision)`（审批人 actor → 该成员；denied 文案含"继续工作"）。Host announce 方法镜像 `announceQueueNotice` 的收件人与静默失败策略。

## 6. Client（Human 批准面）

- `AgentTeamAgentMemberStatus`/Client 投影暴露 `freeRequest`；Agent 行 pending 时渲染"下班待审批"标记（复用 workStatus chip 旁的既有标记位/样式语系）。
- 行菜单新增 批准下班 / 拒绝下班（仅 pending 且目标是 agent 成员时出现），走 `@Remote('memberFreeDecide')` 非乐观提交；成功反馈依赖 workspace 唤醒刷新，不做乐观状态翻转。
- locales zh/en：标记与菜单键（下班待审批 / 批准下班 / 拒绝下班 / 已批准文案行 / 已拒绝文案行）。

## 7. 测试面

- ledger（member-free-request.spec.ts）：申请 self 权威 / 重复拒绝 / 已 free 拒绝 / previous-match replay / 审批 human 分支、leader 分支、非 leader 成员拒绝、无 pending 拒绝、granted→free + 密封（投递门对 Assistant 拒发）、denied→idle + 可达、scope 唤醒。
- 工具/Host：free 路由到申请（facade 测试）、team_agree_agent_free 仅 leader、agree/deny 全链路、工具清单与 preset 校验、response-guard 既有断言不破。
- Client：pending 标记渲染、菜单仅 pending 出现、非乐观提交、唤醒刷新。
- e2e/browser：本工作项验收时补（可见 UI 变更必跑 test:browser）。

## 8. 文档出口（收档时移入维护文档）

- `docs/team-collaboration/tools.md`：`team_set_status` 语义更新 + `team_agree_agent_free` 章节。
- `docs/architecture/host-authority.md`：两个新操作种类的权威条目。
- `packages/tool-agent-team` README 若列工具清单则同步。
- `CHANGELOG.md`：发布时补一行。
