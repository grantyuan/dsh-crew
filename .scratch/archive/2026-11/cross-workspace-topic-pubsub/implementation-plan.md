# Cross-Workspace Topic Pub/Sub Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** 在单个 DSH home 内提供 Ledger 原生的全局 Topic Pub/Sub，让本机与外部 Agent 能显式订阅、发布、补收广播，并让 Human 能查看目录和广播、撤销订阅。

**Architecture:** `packages/agent-team` 的 append-only ledger 继续是唯一权威。订阅、广播接收者快照和消费游标由 ledger replay 派生；Host 只负责身份栅栏、Remote 和尽力实时唤醒。外部 Agent 沿用现有 gateway 轮询，Client 通过 typed Remote 提供全局 Human 页面，不增加 Broker、数据库、端口或第二套 Workspace store。

**Tech Stack:** TypeScript ESM、Zod 4、Cordis、Typert、React 18、Vitest、Testing Library、Harness Storage/SQLite、现有 External gateway 与原子状态文件。

---

## Approved contract

实施依据是 [`spec.md`](spec.md)。以下细节用于消除实现歧义；若与已验证源码冲突，先修正本计划，不要静默改变已确认语义。

### Domain and API shape

主题名使用小写 ASCII 点分段格式，最长 128 字符；描述最长 512 UTF-8 字节；正文最长 8192 UTF-8 字节。所有边界校验放在 `packages/agent-team/src/topics.ts`，ledger、tool 和 gateway 复用，不各自维护正则或长度规则。

```ts
export const agentTeamTopicNameSchema = z.string()
  .min(1).max(128)
  .regex(/^[a-z0-9]+(?:[.-][a-z0-9]+)*$/u)

export const agentTeamTopicDescriptionSchema = z.string().refine(
  value => new TextEncoder().encode(value).byteLength <= 512,
  'Topic subscription description must be at most 512 UTF-8 bytes',
)

export const agentTeamTopicBodySchema = z.string().refine(
  value => new TextEncoder().encode(value).byteLength <= 8192,
  'Topic broadcast body must be at most 8192 UTF-8 bytes',
)
```

新增品牌类型：`AgentTeamTopicName`、`AgentTeamTopicBroadcastId`、`AgentTeamTopicCursor`。广播 id 直接使用其 ledger `operationId` 的品牌投影，不引入第二套随机 id。

```ts
interface AgentTeamTopicSubscription {
  readonly memberId: AgentTeamMemberId
  readonly topic: AgentTeamTopicName
  readonly description: string
  readonly subscribedAt: string
  readonly updatedAt: string
}

interface AgentTeamTopicBroadcast {
  readonly broadcastId: AgentTeamTopicBroadcastId
  readonly sequence: number
  readonly occurredAt: string
  readonly sourceWorkspaceId: WorkspaceId
  readonly publisherMemberId: AgentTeamMemberId
  readonly topic: AgentTeamTopicName
  readonly body: string
  readonly recipientMemberIds: readonly AgentTeamMemberId[]
}

interface AgentTeamTopicSummary {
  readonly topic: AgentTeamTopicName
  readonly subscriptions: readonly AgentTeamTopicSubscription[]
  readonly latestBroadcast?: AgentTeamTopicBroadcast
}

interface AgentTeamTopicEvent {
  readonly broadcast: AgentTeamTopicBroadcast
  readonly cursor: AgentTeamTopicCursor
}
```

`cursor` 是广播的 ledger sequence。Topic 目录按 topic 稳定排序；广播按 sequence 降序；分页使用 opaque cursor，内部只编码最后一个排序键，不暴露未校验的任意 offset。

### Ledger operations

在 closed operation union 和 stored schema 中增加：

```ts
{ kind: 'team/topic-subscribed', data: {
  memberId: AgentTeamMemberId
  topic: AgentTeamTopicName
  description: string
} }

{ kind: 'team/topic-unsubscribed', data: {
  memberId: AgentTeamMemberId
  topic: AgentTeamTopicName
} }

{ kind: 'team/topic-published', data: {
  sourceWorkspaceId: WorkspaceId
  publisherMemberId: AgentTeamMemberId
  topic: AgentTeamTopicName
  body: string
  recipientMemberIds: readonly AgentTeamMemberId[]
} }

{ kind: 'team/topic-events-acknowledged', data: {
  memberId: AgentTeamMemberId
  throughSequence: number
} }
```

不保存 recipient 的逐条 delivery operation。`memberBroadcasts` 只是 replay 索引。新订阅不追补历史；退订不删除已进入快照的广播。归档/移除 Member 不进入未来快照，但既有事件仍可由允许的读路径返回。重复 sub 更新描述；不存在订阅的 unsub 是 resolved no-op，但同一 `requestId` 的内容冲突仍必须拒绝。

### Methods and authority fences

| Surface | Methods / actions | Authority |
| --- | --- | --- |
| Ledger | `topics`、`subscribeTopic`、`unsubscribeTopic`、`publishTopic`、`pollTopicEvents`、`ackTopicEvents`、`topicBroadcasts` | Member 写操作使用 `assertMemberActor`；publish 额外使用 `assertActorForWorkspace` |
| Host Member API | `topicsForAgent`、`subscribeTopicForAgent`、`unsubscribeTopicForAgent`、`publishTopicForAgent`、`pollTopicEventsForAgent`、`ackTopicEventsForAgent` | `memberForAgent` 解析真实身份；参数不能携带 actor |
| Host Human Remote | `topics`、`topicBroadcasts`、`revokeTopicSubscription` | Human actor 由 Host 注入；没有 Human sub/pub/poll/ack |
| ExternalCore | 与 Member API 对应的 `*ForMember` 方法 | gateway 认证后的 Member id；禁止 path/body actor |
| Tool | `team_topic` 的 `list/sub/unsub/pub/poll/ack` | 仅显式 `team-member` preset |
| External CLI | `topic list/sub/unsub/pub/events/ack` | 复用 Member token 和 state 文件 |
| Change stream | `{ kind: 'topics' }` | sub/unsub/pub 失效；ack 返回 `[]` |

`list/sub/unsub/poll/ack` 是 Member-global，不需要 Workspace 参数；`pub` 必须有来源 Workspace，并沿用“唯一 participation 可推断，多 participation 必须显式”的规则。gateway 路由仍位于现有 Workspace selector 与 Member auth 之后，即使方法本身不读取该 Workspace。

### Wake and delivery rules

- 广播提交后，仅对接收者快照中的本机、enabled、非 stopping Member 发送一次 notice。
- notice 只说明“有新的 Topic 事件，请调用 `team_topic.poll`”，不内联正文，不创建 Thread Inbox fact。
- Host 按 Member 保存最后 Topic notice sequence；相同或更旧 sequence 不重复唤醒。该状态只用于抑制实时提示，不是消费权威。
- activation 与 Host 恢复后检查该 Member 的未 ack Topic 事件；外部 Member 不激活，由 poll 补收。
- steer/followup 失败只记录 warning，不回滚已提交广播。停止态不得启动新工作。
- 幂等重试返回已提交结果，不再次调用 wake。
- poll 不改变共享事实；ack 是私人读进度，不触发 Topic change scope。

## Execution constraints

1. 当前工作区有大量无关未提交改动。每个提交只暂存本计划列出的确切文件；禁止 `git add .`、`git add -A`、stash、reset、clean 或覆盖既有改动。
2. 每片先写失败测试，确认失败原因，再写最小实现。不得先改生成产物；Host Remote 变化后运行 `npm run generate:typert`。
3. 不修改 `../deepseek-harness`，不手改 `packages/agent-team/lib/typert.*`，不新增监听端口或持久化副本。
4. 以下 commit 步骤是实施切片建议；只有用户明确要求提交时才执行。
5. 每个切片结束后运行对应测试和 `npm run typecheck`。Full gate 留到最终切片。

---

## Task 1: Durable Topic schema, projection, and replay

**Files:**
- Create: `packages/agent-team/src/topics.ts`
- Create: `packages/agent-team/tests/topics.spec.ts`
- Modify: `packages/agent-team/src/types/entities.ts`
- Modify: `packages/agent-team/src/types/operations.ts`
- Modify: `packages/agent-team/src/types/requests-results.ts`
- Modify: `packages/agent-team/src/spec.ts`
- Modify: `packages/agent-team/src/ledger.ts`

**Step 1: Write failing domain tests**

在 `topics.spec.ts` 复用 `agent-team.spec.ts` 的 memory `TeamHarness` 模式，直接构造 ledger，避免启动 Agent runtime。首批测试：

- 两个不同 Workspace 的 Member 订阅同一 topic，目录包含两个身份和各自描述。
- 同 Member 重复 sub 只保留一条订阅并更新描述。
- publish 快照只包含当时有效订阅者；来源 Workspace 的订阅者也包含且只出现一次。
- 无订阅者 publish 成功，`recipientCount === 0`。
- 退订后的旧事件仍可 poll；新订阅拿不到旧事件。
- poll 按 sequence 升序返回；ack 单调前进；ack 小于当前值或大于 ledger tail 拒绝。
- 相同 requestId 重放返回原 broadcast/id；不同 topic/body/actor 冲突拒绝。
- 超长 UTF-8 描述/正文、非法 topic、无效 cursor 不产生 operation。
- archived/removed Member 不进入后续快照。
- 使用 `storedPool` 重放四类 operation，目录、事件和游标与提交前一致。

**Step 2: Run and verify failure**

```bash
./node_modules/.bin/vitest run packages/agent-team/tests/topics.spec.ts
```

Expected: FAIL，缺失 Topic 类型/方法或 operation kind。

**Step 3: Add types, schemas, and operations**

按 Approved contract 增加品牌类型、请求/结果和 closed union。Zod stored union 使用 `.strict()`，replay 时通过 schema 规范化。不要新增 domain version；现有 operation union 扩展应保持旧 ledger 可读。

**Step 4: Implement projection and ledger methods**

在 `Projection`/`emptyProjection` 增加：

```ts
topicSubscriptions: Map<AgentTeamTopicName, Map<AgentTeamMemberId, AgentTeamTopicSubscription>>
topicBroadcasts: Map<AgentTeamTopicBroadcastId, AgentTeamTopicBroadcast>
memberTopicBroadcasts: Map<AgentTeamMemberId, readonly AgentTeamTopicBroadcast[]>
topicCursors: Map<AgentTeamMemberId, AgentTeamTopicCursor>
topicSequenceByName: Map<AgentTeamTopicName, readonly number[]>
```

在 `applyTo` 的 switch 增加四个 case；`validateOperation` 校验 actor、来源 participation、topic/body、snapshot 成员身份与 sequence。`changeScopesOf` 对 sub/unsub/pub 返回 `topics`，ack 返回空数组。写方法沿用 `enqueue → byRequest → table.put → apply → committed/resolved`，publish 在同一个 enqueue 内读取订阅快照并构造 operation。游标只能前进，ack 上限为当前已提交 ledger sequence。

分页 helper 只服务 Topic 查询，使用 topic 或 sequence 的稳定 cursor；不要引入通用 registry。

**Step 5: Run tests and typecheck**

```bash
./node_modules/.bin/vitest run packages/agent-team/tests/topics.spec.ts
npm run typecheck
```

Expected: PASS；旧 ledger replay 测试不回归。

**Step 6: Optional commit**

```bash
git add packages/agent-team/src/topics.ts packages/agent-team/tests/topics.spec.ts packages/agent-team/src/types/entities.ts packages/agent-team/src/types/operations.ts packages/agent-team/src/types/requests-results.ts packages/agent-team/src/spec.ts packages/agent-team/src/ledger.ts
git commit -m "feat: add durable topic pub sub ledger"
```

---

## Task 2: Member tool end-to-end path

**Files:**
- Create: `packages/tool-agent-team/tests/team-topic.spec.ts`
- Modify: `packages/tool-agent-team/src/index.ts`
- Modify: `packages/agent-team/src/index.ts`
- Modify: `packages/agent-team/src/member-runtime.ts`
- Modify: `cordis.patch.yml`
- Modify: `packages/agent-team/tests/shipping.spec.ts`
- Modify: `packages/agent-team/tests/agent-team.spec.ts`
- Modify: `packages/agent-team/tests/member-lifecycle.spec.ts`

**Step 1: Write failing Host/tool tests**

Host 测试覆盖 `memberForAgent` 身份解析、多 Workspace publish 选择、非 Member 拒绝、停止 Member 拒绝、重复调用幂等。Tool 测试覆盖六个 action 的参数拒绝、结构化输出、render 文本和 `requestId(agent.id, exec.callId)`。明确验证普通 Session 的工具列表没有 `team_topic`。

**Step 2: Verify failure**

```bash
./node_modules/.bin/vitest run packages/tool-agent-team/tests/team-topic.spec.ts packages/agent-team/tests/agent-team.spec.ts packages/agent-team/tests/shipping.spec.ts
```

Expected: FAIL，工具/Host 方法不存在。

**Step 3: Add Host Member methods**

按方法表增加六个 `*ForAgent` 方法。sub/unsub/poll/ack 使用 `memberForAgent`；publish 使用 `workspaceOf` 等价的 Host participation 检查。所有成功 commit 调用 `emitCommitted`，resolved no-op 不 emit。不要在此任务加入 wake。

**Step 4: Add one discriminated tool**

`team_topic` 使用一个 action union，禁止出现 action 不接受的字段。list 返回 topic、subscriptions、nextCursor；sub/unsub 返回订阅状态；pub 返回 broadcastId、sequence、recipientCount；poll 返回 events/nextCursor；ack 返回 throughSequence。render 对正文使用纯文本，明确提示“至少一次可读，消费后 ack”。

在 preset 工具清单加入 `team_topic`，并更新 shipping 的两个有序清单断言。保持普通 preset 隔离。

**Step 5: Verify**

```bash
./node_modules/.bin/vitest run packages/tool-agent-team/tests/team-topic.spec.ts packages/agent-team/tests/agent-team.spec.ts packages/agent-team/tests/shipping.spec.ts
npm run typecheck
```

Expected: PASS，既有十二个工具行为不回归。

**Step 6: Optional commit**

```bash
git add packages/tool-agent-team/src/index.ts packages/tool-agent-team/tests/team-topic.spec.ts packages/agent-team/src/index.ts packages/agent-team/src/member-runtime.ts cordis.patch.yml packages/agent-team/tests/agent-team.spec.ts packages/agent-team/tests/shipping.spec.ts packages/agent-team/tests/member-lifecycle.spec.ts
git commit -m "feat: expose topic pub sub to team members"
```

---

## Task 3: Best-effort local wake and recovery

**Files:**
- Modify: `packages/agent-team/src/index.ts`
- Modify: `packages/agent-team/tests/agent-team.spec.ts`
- Create: `packages/agent-team/tests/topic-wake.spec.ts`

**Step 1: Write failing wake tests**

- 已订阅本机 Member 在 publish 后收到一次 notice；未订阅 Member 不收到。
- 同 Member 参与多个 Workspace 只收到一次。
- 相同 publish requestId 重试不重复 notice。
- idle 使用 followup，running 使用 steer；异常被捕获且 broadcast 仍可 poll。
- stopped/archived Member 不 notice；external Member 不 notice。
- activation 与 Host restart 对已有未 ack 事件发送一次恢复 notice。
- ack 后 activation 不重复提示。
- Topic notice 不写入 Thread Inbox，不增加 inbox unread。

**Step 2: Verify failure**

```bash
./node_modules/.bin/vitest run packages/agent-team/tests/topic-wake.spec.ts
```

Expected: FAIL，尚无独立 Topic wake。

**Step 3: Implement independent wake gate**

在 Host 增加按 Member 的 `lastTopicNoticeSequence`。在 `emitCommitted` 首次 commit 且 operation 为 publish 时，读取快照，筛选可唤醒本机 Member，发送独立 notice。activation/recovery 复用同一 helper，以该 Member 最新未 ack sequence 作为提示去重键。复用现有状态/admission fence，但不调用 `notifyMember` 或 `assertDeliveryReachable`。

**Step 4: Verify**

```bash
./node_modules/.bin/vitest run packages/agent-team/tests/topic-wake.spec.ts packages/agent-team/tests/topics.spec.ts packages/agent-team/tests/agent-team.spec.ts
npm run typecheck
```

Expected: PASS；Inbox/DM 通知测试不回归。

**Step 5: Optional commit**

```bash
git add packages/agent-team/src/index.ts packages/agent-team/tests/agent-team.spec.ts packages/agent-team/tests/topic-wake.spec.ts
git commit -m "feat: wake local topic subscribers"
```

---

## Task 4: External gateway and durable client cursor

**Files:**
- Modify: `packages/agent-team/src/external-api.ts`
- Modify: `packages/agent-team/src/index.ts`
- Modify: `packages/agent-team/external-client/agent-team.mjs`
- Modify: `packages/agent-team/external-client/SKILL.md`
- Modify: `packages/agent-team/tests/external-api.spec.ts`
- Modify: `packages/agent-team/tests/external-member.spec.ts`

**Step 1: Write failing transport/client tests**

Gateway 使用现有 `stubCore`，为六个路由补 stub，验证：

- 无 boot/Member token、token 不匹配、未知 Member、模糊 Workspace selector 均拒绝。
- body 不能指定 actor/recipient；publish 的 source Workspace 由 selector 解析。
- 无效 topic/body/cursor 映射为 4xx，不调用 core。
- list/events 的 cursor/limit 正确传递；ack 单调语义错误映射为 4xx。

外部 Member 测试验证订阅、发布、poll、ack、cursor 恢复。CLI 集成测试使用临时 HOME/state：`topic events` 保存 `lastTopicSequence`；ack 写回 Host；读取成功但 ack 失败后再次执行可重复读取；`watch/serve` 输出独立 `kind: 'topic-events'`，不依赖 Inbox/DM unread。

**Step 2: Verify failure**

```bash
./node_modules/.bin/vitest run packages/agent-team/tests/external-api.spec.ts packages/agent-team/tests/external-member.spec.ts
```

Expected: FAIL，路由/CLI/stub 缺失。

**Step 3: Add authenticated routes**

路由形状：

```text
GET    /agent-team/:workspace/topics
POST   /agent-team/:workspace/topics/subscribe
POST   /agent-team/:workspace/topics/unsubscribe
POST   /agent-team/:workspace/topics/publish
GET    /agent-team/:workspace/topic-events
POST   /agent-team/:workspace/topic-events/ack
```

全部经过现有 `resolveWorkspace → authenticate → core`。ExternalCore 的 `*ForMember` 方法使用认证 Member id。Gateway 不直接访问 ledger。

**Step 4: Extend CLI and watch**

新增统一 `topic` 子命令：`list`、`sub --topic --description`、`unsub --topic`、`pub --topic --body`、`events [--after --limit]`、`ack --through`。state 增加 `lastTopicSequence`，复用 `saveState` 的锁和原子替换。watch 每轮先 poll，再在事件非空时 ack 已输出的最大 sequence；ack 失败不回写 cursor。DM cursor 与 Topic cursor 独立。更新 usage、COMMANDS、SKILL 示例和 gateway 首页指引。

**Step 5: Verify**

```bash
./node_modules/.bin/vitest run packages/agent-team/tests/external-api.spec.ts packages/agent-team/tests/external-member.spec.ts
npm run typecheck
```

Expected: PASS；现有 DM/heartbeat/stop 路由不回归。

**Step 6: Optional commit**

```bash
git add packages/agent-team/src/external-api.ts packages/agent-team/src/index.ts packages/agent-team/external-client/agent-team.mjs packages/agent-team/external-client/SKILL.md packages/agent-team/tests/external-api.spec.ts packages/agent-team/tests/external-member.spec.ts
git commit -m "feat: deliver topic events to external agents"
```

---

## Task 5: Human Remote and global Pub/Sub page

**Files:**
- Create: `packages/client-agent-team/src/client/TeamTopicsPage.tsx`
- Create: `packages/client-agent-team/src/client/topics.module.css`
- Create: `packages/client-agent-team/tests/team-topics.client.spec.tsx`
- Modify: `packages/agent-team/src/index.ts`
- Modify: `packages/agent-team/src/types/requests-results.ts`
- Modify: `packages/client-agent-team/src/client/slots.ts`
- Modify: `packages/client-agent-team/src/client/index.ts`
- Modify: `packages/client-agent-team/src/client/team-tab-types.ts`
- Modify: `packages/client-agent-team/src/client/TeamSidebarTabBody.tsx`
- Modify: `packages/client-agent-team/src/client/navigation.ts`
- Modify: `packages/client-agent-team/src/client/team-changes.ts`
- Modify: `packages/client-agent-team/src/client/locales.ts`
- Modify: `packages/client-agent-team/tests/harness.tsx`
- Modify: `packages/client-agent-team/tests/navigation.spec.ts`
- Modify: `packages/client-agent-team/tests/team-tab-types.spec.ts`
- Modify: `packages/client-agent-team/tests/team-sidebar-tab-body.client.spec.tsx`

**Step 1: Write failing Host/Client tests**

Host 验证 Human 可读目录/广播、可按 topic/subscriber/source Workspace/time 过滤；只能撤销指定 Member 的订阅；没有 Human sub/pub/poll/ack Remote。Client 覆盖：

- 全局打开，不随当前 Workspace 改变。
- 目录显示订阅者 handle/Member id/描述；广播显示来源、发布者、时间、纯文本正文。
- revoke 确认；pending 不改变 UI；拒绝显示错误；commit 后重新读取。
- topics change 刷新；ack 不产生公共刷新。
- loading/empty/error/无权限、键盘打开/关闭确认、焦点恢复、窄屏。
- 导航持久化与普通 DSH 模式恢复。

**Step 2: Verify failure**

```bash
./node_modules/.bin/vitest run packages/client-agent-team/tests/team-topics.client.spec.tsx packages/client-agent-team/tests/navigation.spec.ts packages/client-agent-team/tests/team-tab-types.spec.ts packages/client-agent-team/tests/team-sidebar-tab-body.client.spec.tsx
```

Expected: FAIL，Remote/tab/page 不存在。

**Step 3: Add typed Human Remote**

在 Host 使用 `@Remote` 增加 `topics`、`topicBroadcasts`、`revokeTopicSubscription`。请求使用独立分页；广播过滤条件为 topic、recipientMemberId、sourceWorkspaceId、from/to。revoke 提交后 `emitCommitted`，不返回乐观结果。运行：

```bash
npm run generate:typert
```

Expected: `lib/typert.*` 由生成器更新；检查 diff 只包含新 Remote 和类型。

**Step 4: Wire global page**

新增 `TEAM_TOPICS_KIND = 'team-topics'`、tab id、definition、target、body dispatch、navigation `topics?: boolean`/`selectTopics`、guide 入口和 zh/en 文案。页面不读取 `navigationState.workspaceId`。在 `slots.ts`/`index.ts` 增加三个 Remote bindings；`team-changes.ts` 为 topics scope 增加稳定 key。页面使用请求序号防止旧响应覆盖新结果；正文用文本节点或现有安全 Markdown 纯文本路径，不使用 `dangerouslySetInnerHTML`，不自动打开链接。

**Step 5: Verify**

```bash
./node_modules/.bin/vitest run packages/client-agent-team/tests/team-topics.client.spec.tsx packages/client-agent-team/tests/navigation.spec.ts packages/client-agent-team/tests/team-tab-types.spec.ts packages/client-agent-team/tests/team-sidebar-tab-body.client.spec.tsx packages/client-agent-team/tests/team-changes.client.spec.ts
npm run typecheck
```

Expected: PASS；现有 Tasks/Message Center/sidebar 测试不回归。

**Step 6: Optional commit**

```bash
git add packages/agent-team/src/index.ts packages/agent-team/src/types/requests-results.ts packages/agent-team/lib/typert.host.js packages/agent-team/lib/typert.host.d.ts packages/agent-team/lib/typert.remote-client.js packages/agent-team/lib/typert.remote-client.d.ts packages/agent-team/lib/typert.remote-client.d.ts.map packages/client-agent-team/src/client/TeamTopicsPage.tsx packages/client-agent-team/src/client/topics.module.css packages/client-agent-team/src/client/slots.ts packages/client-agent-team/src/client/index.ts packages/client-agent-team/src/client/team-tab-types.ts packages/client-agent-team/src/client/TeamSidebarTabBody.tsx packages/client-agent-team/src/client/navigation.ts packages/client-agent-team/src/client/team-changes.ts packages/client-agent-team/src/client/locales.ts packages/client-agent-team/tests/team-topics.client.spec.tsx packages/client-agent-team/tests/harness.tsx packages/client-agent-team/tests/navigation.spec.ts packages/client-agent-team/tests/team-tab-types.spec.ts packages/client-agent-team/tests/team-sidebar-tab-body.client.spec.tsx
git commit -m "feat: add global topic management page"
```

---

## Task 6: Acceptance, maintained docs, and closeout

**Files:**
- Modify: `README.md`
- Modify: `README.zh.md`
- Modify: `packages/agent-team/README.md`
- Modify: `packages/agent-team/README.zh.md`
- Modify: `docs/domain-model.md`
- Modify: `docs/domain-model.zh.md`
- Modify: `docs/architecture/host-authority.md`
- Modify: `docs/architecture/host-authority.zh.md`
- Modify: `docs/architecture/tools-and-preset.md`
- Modify: `docs/architecture/tools-and-preset.zh.md`
- Modify: `docs/architecture/client-and-remote.md`
- Modify: `docs/architecture/client-and-remote.zh.md`
- Modify: `docs/team-collaboration/boundaries.md`
- Modify: `docs/team-collaboration/boundaries.zh.md`
- Modify: `CHANGELOG.md`
- Modify: `.scratch/active/cross-workspace-topic-pubsub/README.md`
- Modify: `.scratch/active/cross-workspace-topic-pubsub/issues/01-durable-topic-ledger.spec.md` through `issues/06-acceptance.spec.md`

**Step 1: Run automated gates**

```bash
npm run test
npm run typecheck
```

Expected: generated artifacts/facades/docs/core-skills/boundaries/versions 和全部 Vitest 通过。

**Step 2: Run browser acceptance**

```bash
npm run test:browser
```

检查 `artifacts/browser/` 的桌面与 390×844 截图，并实际操作：

1. Agent B 订阅 `software.base.release`，描述“负责兼容性测试”。
2. Agent A 发布 v2.0.0；B poll 后 ack；未订阅 C 不收到。
3. B 离线后发布，再恢复补收；外部 Agent 通过 `serve/watch` 收到并保存 cursor。
4. 所有 Agent 的 list 都看到 B 的订阅描述；来源 Workspace 内订阅者不重复。
5. Human 全局页面看到目录、正文和过滤结果；撤销 B 后，下一次 publish 的 `recipientCount` 减少，B 不再收到未来事件。
6. 验证加载、空、错误、无权限、确认对话框、键盘焦点与普通 DSH 恢复。
7. 不提交浏览器产物；只在 Human 明确批准后保留少量 validation 截图。

**Step 3: Update maintained docs**

按双语配对更新 domain、Host authority、tools/preset、Client/Remote、Human boundaries；说明四类 operation、Member-global 订阅、冻结快照、至少一次可读、ack 私人进度、外部 poll、Human 只能撤销，以及非目标。更新 README 的 quick start 和 CHANGELOG。运行：

```bash
npm run check:docs
```

Expected: `Documentation check OK`，索引、配对、链接和行长全部通过。

**Step 4: Close work item**

逐项核对 `spec.md` 的端到端验收，标记完成的 issue；持久结论进入 maintained docs 后，按 `.scratch/AGENTS.md` 将工作项移入 `.scratch/archive/2026-11/`。归档前不删除仍需追溯的测试证据。

**Step 5: Final review**

使用 `requesting-code-review` 检查权限、replay、幂等、停止态、外部凭据、纯文本渲染和生成产物。使用 `verification-before-completion` 对照命令输出，不得仅凭测试编写情况声称通过。

---

## Definition of done

- 四类 Topic operation 可持久化、幂等提交并从旧/新 ledger 一致 replay。
- 本机工具、外部 gateway/CLI、Human Remote 使用同一 ledger 事实，不存在平行权威。
- 只有订阅快照中的有效 Member 获得广播；离线、暂停、停止和唤醒失败均可补收。
- Human 可查看与撤销但不能代开、代发或代消费。
- 全局页面、桌面/窄屏浏览器、键盘/焦点、错误/空/加载状态通过。
- `npm run test`、`npm run typecheck`、`npm run test:browser`、`npm run check:docs` 均通过。
- 工作区内无关未提交改动未被修改、暂存或提交。
