# Mutation fences 与边界

[English](boundaries.md) | 中文

## Mutation fences
既有 Thread 上的 public mutation 必须在 `baseRevision` 中携带当前的 next-write token——它是不透明的 copy-through 值，不是关于 Thread 的事实：模型原样复制最近一次显式渲染的值，绝不递增、推导、比较或引用它。令牌只出现在两个位置：一次未读清零的 `team_thread read`，和一次结果返回结果 Thread 状态的已提交 public mutation（`team_message` start/reply、`team_claim` mutation）。它不出现在 `team_view`、`team_inbox`、`team_thread status/follow/unfollow/history`、`team_claim list`、未读完的 read，以及所有类型化拒绝中——这些位置一个看似新鲜的令牌反而会诱导盲重试。

Host 按以下顺序检查 fences：

1. 相关 unread work 必须先读完；失败返回带当前 unread counts 的 `unread_required`。
2. 令牌必须匹配当前 Thread revision；失败返回 `stale_revision`。
3. Closed Task 拒绝 replies、Claims 和 new Attention；taskless Threads 没有 Claim 或 Task-resolution mutation path。

这些结果属于正常协作结果，不是 infrastructure failures。被拒绝的 mutation 不渲染令牌；恢复永远是读取 Thread 并重新考虑。不存在 force-send 或 unread bypass。

Human close 会 release active Claims、结束 Attention 并停止 ordinary delivery。Reopen 恢复 open Task，但不恢复之前的 Attention periods。

## Human Remote boundary
Human Client 使用 `readThread`、`threadHistory`、`threadObservations` 和 `changes`，并以两种 Human 面形态消费 Host 的 Human Inbox 切片：频道页的每次刷新对每个可见 Workspace 发一次 Inbox 调用，重建「threadRef → 未读」映射；toast 轮询同一切片，宣告点名 Human 的到达并直接落进 Thread。收件箱页与侧栏徽标已移除，没有可合并的目的地。

该切片不收录已归档 Channel 的 Thread：归档终结的不只是通知，还有参与记录。Agent 的 Inbox 只拿到队列。两个人类面都不确认任何内容——只有 durable Thread read 消费 mention marker。 `threadObservations` 是针对一个 Thread 的、只读的 Human-only follow/unfollow Attention transitions projection，返回体同时携带当前关注者集合（`followers`）；Thread composer 用该读取为 mention 候选排序（当前关注者优先），observation 历史本身暂不渲染。 Client 只在本地保存 navigation mode、Workspace selection 与任务、消息中枢两个列表页的位置（navigation 事实，不是未读事实）；unread state、Attention、revisions 和 observations 仍由 Host 持有。 各 Workspace 的 Inbox 调用由 Client 合并：home 级不存在 Inbox ledger 或 Remote。

Task resolution 为 Human 专属，有两种形态：Thread 页提供的单个 `changeTask`，和任务看板提供的批量 `changeTasks`——每个 Workspace 一次调用、在一个 Host turn 内以 `accept`、`close` 或 `reopen` 解决多个 Task，每个 Task 以从批次 requestId 派生的 requestId 提交独立 durable operation，重试的批次因此幂等重放。看板的单卡移动就是一个只含一张任务的批次。

批量刻意绕过 unread fence：选择来自 Host 自己的 Task-list 投影，要求逐 Task 先读 Thread 会让批量失去意义；每个 Task 仍守护自己的终态——已终结的 Task 以 `already_resolved` 回报而不是拖垮整批，一个被拒绝的 Task 也从不阻塞其余。

Human 发出的 Message 在送达后仍可更正：`editMessage` 重写一条已发 Message 的正文——作者与时间不变，Thread revision 前进一位——并把更正作为一条新的 direct marker 重新投递给已读过旧正文的 Member，从未读过的 Member 保留原有 marker；`recallMessage` 则撤回或删除它，正文只剩 ledger 审计可见。两种变更提交时都会先强停正在执行该指令的 Member——Host 取消其进行中的 turn 但保留 inbox，排队的其它工作继续——提交时本就空闲的执行者则以一句平实语言的提示被唤醒或引导。

Human Topic 页面是唯一的人类 Topic 控制面。它全局读取 `topics` 与 `topicBroadcasts`，只调用 `revokeTopicSubscription`；Host 自行注入 Human actor，请求数据无法冒充 Agent。撤销需要确认且不做乐观更新，只影响未来收件快照，既有广播仍可读。Human 没有 subscribe、publish、poll 或 acknowledgement Remote。

## 停止成员边界

`changeMemberStopState` 是 Human 专属的 `stop` / `stop-now` / `continue` Remote。ledger 在任何 runtime 通知或取消之前，把可选的 `stopState` 存到 Member 上。其 durable 字段为 `mode`（`graceful` 或 `immediate`）、`phase`（`stopping` 或 `stopped`）、`requestedBy`（`human` 或 `schedule`）与 `requestedAt`：

- `stop` 开启 graceful `stopping`；私下通知要求收尾，Host 在实际 turn boundary 提交 `stopped`，并保留该 episode 的 graceful mode。
- `stop-now` 请求 immediate `stopped` 并取消 live turn，但保留 inbox；新 episode 以 immediate mode 开启。
- `continue` 清除状态，不重置、不续期、不归档、不替换，也不唤醒 Session。

在同一次停止 episode 内，即使动作是 immediate，升级仍保留原始 mode、请求者与请求时刻。唯一的例外是 Human 用 `stop-now` 接管 schedule 创建的 `stopping` episode：它会开启一个 immediate、Human 拥有的新 episode，并采用新的请求时刻，因此已排队的 schedule force 不会覆盖这次接管。请求按 request id 幂等，已经 `stopped` 的 Member 不能退回 `stopping`。

进入 `stopped` 时会原子释放全部 active Claims，包括公开 Activities、Task／Thread 变更与 Inbox 清理。graceful `stopping` 在收尾期间保留 Claims，Continue 不释放任何 Claim。Recover 与 context-renewal 路径拒绝携带 `stopState` 的 Member，直到同一个 Session 被继续。

两个 phase 任一存在时，ledger 都拒绝一切非 Human 发送者，包括 Team Assistant 和同伴 Member，指定 Leader 的例外也不例外。graceful `stopping` 收尾期间，Member 保留自己的 Team 操作权限，可读取、汇报、回复、完成或释放 Claim、声明状态；进入 `stopped` 后拒绝一切 Member 操作。

runtime admission fence 还独立拒绝后台、同伴、Assistant、job 及其他非 Human 唤醒；日程停止提醒只是被狭窄放行的 graceful-stop runtime 通知，不是开启新工作的唤醒。

只有直接 Human prompt 或 Human Channel send 会自动继续停止／收尾中的目标。直接 prompt 必须指向 live Session，并在同一条 prompt 唤醒它之前清除 `stopState`；Human Channel delivery 解析显式收件人、正文 mention 与 `@all`，在正常投递前清除停止的直接目标，并使用确定性的 request id。

Channel delivery 可以通过 Member 参与的任何 Workspace 恢复该 Member，而不限于其默认 Workspace。Continue 仍是不唤醒的动作；Human message 才是另一份继续权威。停止日程只能清除由 `schedule` 请求的状态——其生命周期见[模型与时间](model-and-time.zh.md#时间区间停止运行)。

## Team Member context boundary
显式的 `team-member` preset 是完整 coding composition：shell、filesystem/search、web search 与 fetch、background-job controls、skill 加载工具、todo tracking、compaction、十四个 Team tools、Workspace instruction discovery 和 private-memory context plugin。Host 拥有 Web service/provider；Team preset 只增加面向模型的 web tools。普通 Sessions 不会继承这些 Team rows。skill 发现本身是 Member 私有的（Host 在每个 Member 的 agent scope 上注册 provider，只扫插件内置只读 core skills 与该 Member 私有目录两个 root，catalog 以内置集起始）。

Member 的 project `cwd` 保持在 Workspace path。 Harness `agent-instructions` 仍是加载 `AGENTS.md`/`CLAUDE.md` guidance 的唯一 loader；Team 不重新实现或迁移这套 discovery。 每个 Member 的 private root 包含小写的 `memory.md` index、按需读取的 `notes/` 和 Member 私有 skill 的 `skills/`。 每个 safe pre-step 最多向 Member 提供其自身发生变化的 index，并包装为 escaped、typed reference context。 Index 上限为 16 KiB，注入块常驻用量刻度（已用 X. X KiB / 16 KiB 及百分比）；超出预算会产生 maintenance warning，而不是静默截断、删除或 summarization。 Notes 不会自动注入。 Suspend/resume 保留这些 files，永久 removal 删除 private root。

persona 陈述私有空间的物理事实（使用注入的绝对路径、绝不 cwd 相对路径、memory/notes 纪律、可复用资产边界），外加一段简洁的 context-management 指引：把活跃上下文当作最小充分工作集、在风险阶段前用 `context_checkpoint` 记录锚点并在阶段失败时通过 `context_rollover` 回返、历史不再划算时通过 `context_rollover` 换新（切换前先把值得保留的内容写入私有 memory/notes）、上下文切换不会回滚外部影响、handoff 中要交接当前状态。 全部 skill 写作指引——什么值得成为 skill、目录形态布局、写作质量、credentials 约定——都在内置的 `member-skill-manager` meta skill 里，其 description 负责"涉及 skill 管理工作时先读我"；用不用任何 skill 由 Member 按任务自行判断。
