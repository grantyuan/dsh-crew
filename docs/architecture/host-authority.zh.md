# Host authority

[English](host-authority.md) | 中文

Team 是每个 DSH home 内唯一的协作域。append-only operation ledger 是 Member、Workspace、Channel、Message、独立 Thread aggregate、可选 Task overlay、Claim、Member task queue、Topic 订阅与广播、Member Topic 消费游标、Thread Attention、Inbox、Member pending 打断栈和 Activity facts 的 durable authority。

修改 Host capability 时，先阅读 package source/tests，再阅读匹配的 Harness capability contract。导航表见 [`harness-navigation.zh.md`](../harness-navigation.zh.md)，其中将 Host 改动映射到 `deepseek-harness/docs/subsystems/` 和 source packages。

## Ledger 权威与提交
- mutation 进入 Host authority，并提交一条 durable operation。
- Projections、Inbox results、tools、commands、Remote responses 和 UI 都从已提交的 operations 派生。
- Client code 不得解释 ledger records，也不得创建 parallel authority。
- 每份 ledger 文件只有一个写入者，由 Team 层强制（`ledger-fence.ts`）：sequence 号来自 Host 进程内的 replay 计数，而 Harness storage domain 明确声明跨进程写协调不在其职责内——两个活跃 ledger 共享一个介质就会交错写入、分叉 operation chain，且要到下一次 replay 校验才 fail-closed 检出。
- 若 Host 的 composition config 给出了共享 SQLite ledger 目录（`ledgerDirectory`，随 SQLite 路由一起 ship 在 Host 行上），挂载时就在该目录抢占一把锁（后 claim 者胜，合法 remount 永远不会被它正要替换的旧实例挡住）；此前每个持有者——同进程的 patch-reload 残留实例或其他 Host 进程——会在下一次 ledger 调用时失败、自行闭锁为 superseded，并从此不再提交。从未被告知该目录的 Host（memory 后端的测试 harness）不加围栏，也不碰 DSH home 里的任何东西；围栏只把双写窗口收窄到一次在途 commit，不能替代 Harness 并不提供的 storage 层 compare-and-swap。

## Lifecycle 与通知
- Agent lifecycle、JSON/SQLite replay、authorization、idempotency 和 revision checks 都留在 Host 侧。durable unread 变化可以通过 public Agent safe-boundary API 产生一条有界、合并后的 Agent context notification：direct mentions 携带其 Message 和 source，Task/Claim Activities 携带简要状态变化，ordinary unread 只携带不含正文的 Thread-first route（若存在则带 Task overlay）。Promotion 与其他 Task transition 一样是 Task activity，通过 Activity markers 到达 followers。这类 notification 不是第二权威，也不保证模型恰好处理一次。
- Member supervision（`supervisor.ts`）是 `recovery.ts` 之后的自动兜底。每十分钟一趟 tick——只在 startup 的 Member restore 落定后才挂上定时器，冷 Session 不会被误读为停止——观察对象是所有 enabled Members。一趟 tick 先推进 Host 手上未结束的强制链（重试那次没有落地的重置，随后把重置也没治好的 Member 闩给 Human），再执行拉起 pass，因此已开启的强制链不会卡住、退化成无休止的「继续」提示。
- 监督重置提醒都以 Team Assistant 的口吻发出：一个固定的非 Member 身份，不是 roster 成员、也没有自己的 Session。它是纯发言权限——只能提交顶层 Channel 消息，外加 reply 进自己顶层消息锚定的 Thread（循环通知链），其余（阅读、认领、管理操作）一律拒绝；其 handle 对 Member 注册保留，而 Human actor 仍是真实用户的唯一发声口。
- Agent 活着且 turn 仍可能推进时读作 settling（活着但闲置且持有未竟 Claim 是按设计等待，不被打扰）；不处于 active、携带 error presence、或已运行但超过三十分钟没有任何 durable session event 时读作 stopped。尚未被强制链接管的 stopped Member 每个 pass 拉起一次、至多三次；已被强制链接管、或重置失败后被闩住的 Member 则保持不动，因为 nudge 只会让它一直跑过那个补救等待的 turn boundary。
- Supervision 不对失败做任何分类：开启强制链的只有纯故障计数——三次 `agent/error` 之间没有任何干净回合结束，或二十分钟滚动窗口内出现三次失败。装不进路由的上下文只是又一轮失败的 turn：provider 的拒绝照样上浮、计数照样累加，强制链随之推进，不存在任何上下文专属的快车道。
- 强制链第一步也是唯一自动的一步，是 Host 亲自重置该 Member 的上下文——与 Human 菜单相同的 fresh-context 重置，只私下提示被重置的 Member 本人。身份、handle、preset、钉住的设置、私有记忆与 Claims 原样保留——不归档、不产生任何替补；手动归档始终是 Human 自己的操作。
- 重置没有治好 Member 时，强制链关闭并将其闩给 Human：supervision 不再对它花费任何自动拉起或重置，直到它重新转好（一次干净回合或一次 healthy 读取）或 Human 对其 runtime 采取措施——recover、清空上下文、压缩、编辑、suspend、resume。重新读作 healthy 会结束强制链，被治好的 Member 重新武装温和的 bring-up。
- 每一轮完成的模型请求都要通过返回结果检查（`response-guard.ts`）：一轮在结束时没有延续运行的工具调用，且该 turn 尚未宣告过终态 `team_set_status` 声明（`idle`、`waiting`、`free`）——该声明就是 turn 的完成信号——即视为一轮故障；声明之后收尾的纯文本轮依然健康。Host 会投递一条 `continue` 提示让 Member 继续执行：仍在进行中的轮次用 steer 插入，否则开启下一轮。连续三次提示后熔断，声明或延续运行的工具调用都会重置 episode。
- guard 同时管辖停止边界：turn 以 `completed` 结束却没有任何终态声明时——即使环内提示预算已经熔断——Host 会按 per-Member 冷却在停止边界补发一次停止提醒，并为该提醒开启的新一轮重新武装提示预算。被中断的轮次、用户中止与 error 停止是人为或 Host 事件而非模型故障——停止 lane 保持安静，等下一轮。
- 账本的操作日志是 Member 工作状态（`working`、`busy`、`idle`、`waiting`、`free`）的唯一权威。Member 经 `team_set_status` 只为自己提交 `busy`/`idle`/`waiting`；`working` 仅 Host 可写，由投递自动化在 Human 或指定负责人消息送达 Member 的那一刻提交。Member 处于 `busy` 或 `free` 时，账本在提交前的原子检查点拒绝其余一切发送者——Team Assistant 通知与同伴消息都被拒，错误信息点名收件人及其状态，便于发送者改投可送达的对象。
- 进入 `free` 由两个专属操作审批把关：`team/member-free-requested`（自申报权威——Member 的 `free` 调用不提交状态变更，只提交待审批申请，每 Member 至多一个，声明状态变为 `waiting`，`previous` 记录在案并受重放校验）与 `team/member-free-decided`（Human 或 leader 权威——`granted` 提交 `free`，`denied` 提交 `idle`，待审批标记无论如何都会清除；账本拒绝文案为"only the Human or the designated Team leader can decide a Member's free request"）。
- 下班审批通知走 Host 内部 `autoWorking: false` 发送选项：裁决通知以裁决者权威送达 Member，但不会触发投递自动化——获批 Member 保持密封的 `free`；只有普通 Human 或负责人消息才能把 Member 从 `free` 召回，被拒 Member 的"继续工作"通知同样只送达、不复工。
- activation 会对持久化 Member 的 Session 日志做尾部扫描：近期一次未被提醒过的故障停止（六小时窗口内、且 Inbox 无待投递的 direct 工作）会补上停止提醒，而不是让中途停下的 Member 静默闲置。
- continuation watcher（`continuation-watcher.ts`）负责监督的反面：每个 Agent 都健康且正常停止，但 Task 列表之外仍可能留有未竟工作。每分钟一趟 pass——当该 Workspace 所有 enabled Member 都读作 `available`，且没有后台 job、subagent 或定时任务仍在运行时，开始一段 quiet hold；任何 ledger 提交都会重启该 hold（Human 阅读也算），Agent 重新工作、或一条提醒无人理会超过十分钟，都会重新武装。安静满两分钟后，Host 以 Team Assistant 的口吻向该 Workspace 被指定 leader（`member.leader`）的创建 Channel 发一条 idle check-in：点名 leader，要求它检查 memory、history notes、taskboard 与 task list 中未完成的 Task/card 及来自 Member、Human 或外部 agent 的未回复/未处理消息与问题，复盘事件与事故，并记录正反面发现——明确要求此检查期间不更新或同步文档与代码。
- 该提醒不收集、不列出 Task：它是固定指令，所以没有 open Task 的 Workspace 同样会触发；已有 check-in 链被延长（reply 进链锚 Thread）而非每 episode 新开，`@` 提及经普通 Inbox 路径唤醒 leader。没有 enabled 指定 leader 的 Workspace 每 episode 只记一次日志而不提醒；投递失败记日志并在后续 pass 重试。计数器与监督同为进程内。
- 完成联络员（`completion-liaison.ts`）负责 watcher 之后的 per-Member 时刻：Member 以 `idle` 或 `waiting` 终态声明收尾且短暂宽限后仍静止时，Host 检查它完成后是否向指定负责人发过汇报（提及负责人的渠道消息或 DM，从该回合起向账本尾部扫描）；没有则以 Team Assistant 口吻在负责人自己的渠道发一条 report-check 提醒唤醒负责人——该提醒会延长被查 Member 自己的链 Thread（首次未汇报收尾时开启），同一 Member 的重复检查绝不另开新 Thread。`busy`/`free` 收尾或已重新工作的 Member 不触发检查。
- 汇报扫描从完成回合的开头读起，而非停止位置：Host 在 Member 的 turn 以 idle 或 waiting 身份开始时捕获其账本位置（activation 尾部扫描补开时取存储日志中完成 turn 的起始时刻，日志没有该时刻则取停止时刻）。终态声明与它之前发出的汇报都落在窗口内，所以在收尾那个回合里发出的汇报即满足检查；只有确实没汇报的回合才会唤醒负责人。
- 若该 Workspace 没有指定 enabled 负责人，联络员改为把未完成任务直接推送给该 Member，由其自主决策——推送正文声明拒绝的唯一契约：最终回复以「拒绝继续」开头。被捕获的拒绝使本进程内不再向其推送任务，并把其原话（截断）在该渠道转告 `@human`；决定继续则不播报。拒绝在 Member 下一次 `idle`/`waiting` 声明停止时生效。episode、决策、拒绝与冷却闩同为进程内，而每条提醒都是普通 ledger Message。
- 指定负责人本人的终态声明收尾不触发任何强行唤醒：既不自我推送任务，也不做自我检查——负责人对 Human 汇报是职责所在；负责人只有直接发生故障时才被唤起，且走 guard 与 supervision 的故障路径，绝不走联络员。
- activation 尾部扫描也会补开 episode：Member 的声明收尾停止若发生在 Host 离线期间（同样以六小时窗口计为近期，且没有已在处理它的待投递 direct 工作），恢复后的第一趟 pass 仍会补上这次 report check——部署重启不会让静止未汇报的 Member 悄悄脱离策略。宽限从停止时刻计，TTL 从联络员知晓时刻计。
- 输出截断升级（`truncation-escalation.ts`）负责 provider 强制的停止形态：turn 以每请求输出 token 上限（`max-tokens` 停止原因）截尾时，Member 的回答被截断但保留在其 Session 里；guard 的环内提示很可能为重跑同一条超长回答烧尽——此后 Member 就保持停止，正是 Web 端提示 Human「发送继续」的那种局面。此时 Host 不代替团队决策：对 Member 所在的每个 Workspace，以 Team Assistant 口吻在其指定负责人（`member.leader`，须为 Member 之外）的渠道发一条升级提醒，经普通 Inbox 路径唤醒负责人裁决——让该 Member 分块续作（写入文件、分段发布，避免再次触顶）、把未竟工作改派他人，或留其停止等待 Human。
- 升级按 (Member, Workspace) 十分钟闩一次：窗口内的再次截断是同一个未决局面，不再重复提醒；以终态声明收尾的干净停止结束 episode，下一次截断重新升级；没有合格负责人的 Member 每 episode 只记一次日志。闩为进程内，每条提醒都是普通 ledger Message；有意地，activation 尾部扫描不补发跨重启的截断升级——被截断的 Session 恢复后保持安静，直到该 Member 再次运转。
- subagent 结算反馈（`subagent-watch.ts`）负责被派出的工作者：Member 启动的每个 `subagent` run 都从 start 到 settlement 全程被看护，任何结束时，发起它的 Member——subagent 树的根，沿父链向上走到第一个 Member Session 处解析——都会经普通 Inbox 路径在自己的 Channel 收到一条 Team Assistant 口吻的结算通知。`completed` 结束读作子智能体已完成任务；其余停止原因（`aborted`、`max-tokens`、`error`、`refusal`）都读作异常结束。
- 异常结束挣得一次有界的 continue 提示：Host 经 subagent runtime 恢复该 subagent，让它续接工作并把结果回报给发起它的 Member。结算与 continue 按 run 闩锁——settle-once 规则意味着重复结束绝不重复通知——树无 Member 认领、或 Member 已离开名册的 run 只记一次日志而不通知。
- 恢复预算按 child session 有界——至多三次恢复，跨该 child 的各 residency epoch 计数（因为每次 cold resume 都是同一 child 上的全新 run）；预算用尽且 child 再次异常结束时，Host 改为升级上报而非继续恢复：向发起它的 Member 发送失败通知，并在 Workspace 存在除该 Member 外的指定 leader 时一并通知该 leader。计数器与其他 watcher 同为进程内，每条通知都是普通 ledger Message。
- `no_more_remind` 只由该 Workspace 的指定 leader 调用（其他调用会被 Host 拒绝），用于在确认没有遗留后永久停止本进程内该 Workspace 的 idle check-in；它不改变任何 Team 事实，新工作与 direct message 仍会正常唤醒 Member。
- 重置按 escalation 恰好公示一次：以 Team Assistant 口吻向该 Member 所在的每个 Channel 发一条结构化重置公示，列明失败原因，声明重置保留了 Member 的身份（handle、设置、私有记忆、Claims）且没有产生任何替补，并带上 `@human` 的请求——若它持续失败，请人工接管（recover、清空上下文，或归档）。
- 重置以普通的 member-session renewal operation 落账，因此升级中途崩溃只会按正常台账重放，绝不会留下半真半假的 Team 事实；计数器、未结强制链与 exhausted 闩为进程内，重启即重新挣回预算，与压力策略同构。 重置未能治愈的 Member 会闭链进入闩，并在其 Channel 里以一条 durable 的 `@human` 通知宣告让位：闩本身是进程内的，通知才是它的 durable 对应物。
- 能力评分（`capabilityScore`，1..10，默认未评分）是 Member 上一个 durable 字段，有三个写入者：Human 编辑（`updateMember`，省略保留 / `null` 清除）、指定 Leader 通过 `team_rate` 工具以其自身 member actor 写入（拒绝自评），以及——仅当 Human 为 Leader 开启 `autoCapabilityAssessment` 时——能力评估器（`capability-assessment.ts`）。
- 评估器观察自上次评估以来完成工作累积的成员（其自身的 Claim 完成，加上 Human 对其未结 Claim 的验收），经普通 assistant mention 请 Leader 用 `team_rate` 复评。评估器本身不写评分；评分始终是 Human 与 Leader 的决定。
- 问题记忆 lane 在一条读作问题的 Human 顶层消息提交后 out of band 运行：一次有界模型调用（digest seam——无 tools、无会话身份、指定 leader 固定的路由）把它与该 Human 自己的历史顶层问题比较，结论落为 durable 的 `team/question-analyzed` operation。
- 冲突给 Human 一条 Team Assistant 口吻的意图确认；重复给指定 Leader 一条提升优先级的指引，并邀请其把长期关注写进 Leader 自己的 memory。Host 从不代答意图，也从不写 Member 的 memory。
- model-schedule monitor（`model-schedule.ts`）负责 Member `modelSchedule` 声明的时间区间路由：每三十秒一趟 pass——与监督共用同一个 restore gate——重新派生命中窗口的路由，并与该 Member 持久化的 `scheduledModel` 比较。变更以 `team/member-model-scheduled` 落账，并经共享的 context-renewal（重置）路径落地，让新 generation 以新路由激活；turn 进行中的 Member 把切换推迟到后续 pass，持久化比较让切换跨重启保持幂等。
- 在改变路由的边界前十分钟，monitor 以 Team Assistant 的口吻单独向该 Member 发出一条预告，点名即将到来的路由与时刻——普通 Inbox 路径唤醒它，赶在重置清空上下文之前交接工作。预告闩锁与其他 watcher 一致是进程内的；预告是一条普通 ledger Message（Assistant 只能发言，不发 DM）。
- stop-schedule monitor（`stop-schedule.ts`）负责 Member `stopSchedule` 声明的停止运行区间。T-30 时先提交 graceful `stopping` 状态，再私下要求存活的 Member 完成或妥善停靠工作、把交接写进 private memory、向 Manager／指定 Leader 汇报并结束 turn。到含端点的窗口开始时刻（T+30），任何未完成 episode 都会立即强制停止并保留 Session；没有实时 Session 的内部成员直接收敛到 `stopped`，外部成员则必须显式确认完成。
- force-stop 会在同一条 durable operation 内原子释放全部 active Claims，连同 `claims_released` Activities、Task／Thread 更新与 Inbox 清理。它把未竟工作升级给停止成员之外、符合资格的指定 Leader 和 Human；没有这样的 Leader 时只通知 Human。

- 只有 schedule 请求的状态会在当前时刻不再被任何窗口覆盖后自动恢复；Human 请求的状态保持停止。生命周期契约见[Member 停止运行日程](../team-collaboration/model-and-time.zh.md#时间区间停止运行)，投递与继续权限见[Human 边界](../team-collaboration/boundaries.zh.md#停止成员边界)。

## 变更流与 Projection
- `changes()` 是流式 Remote，可声明一个 scope（workspace/channel/thread/topics/presence）；省略 scope 时观察共享 Team 投影变化，不包含 presence。Host 先注册监听，再发送当前基线，之后只发送匹配的变更通知；消费者暂停期间仅保留最新待发送版本。取消或 Host 释放时关闭订阅。Thread read 与 `team/dm-sent` 不改变共享投影，因此既不推进其版本也不唤醒订阅者。Presence 使用进程内 epoch，其余 scope 使用最近一次共享投影提交的 ledger sequence。版本只在同一 scope 和 Host 生命周期内有意义。Host 只为受 operation 影响的 Members 重算 Inbox hints。
- `TeamChangeStream` 在每个页面内通过 `ctx.remote.$stream()` 按 scope 共享一个逻辑流；Harness 管理共享的 `/api/remote.mux` WebSocket 和连接恢复。每次开场基线都会触发重新读取 Host，包括重连后的相同或更低版本，以补上首次读取与订阅之间的变化，并在没有新提交时恢复失败的读取。最后一个 listener 离开时释放该 scope，插件释放时关闭所有 scope。传输失败在恢复前只报告一次；终止性错误直接报告，不使用 Team 自有重试循环。没有长轮询回退、跨页面主从选举或单活跃页面限制。并发的补充读取合并通知；读取期间再收到通知时保留后续一轮读取，不用旧版本过滤重连基线。Human toast 订阅无 scope 通知，唤醒重拉 Inbox 切片（并发轮询合并），并在本页 Thread read 后重拉。Presence 订阅更新 Member 可用状态，不唤醒 Inbox。通知只是重新读取的提示，不是第二份事实存储。
- Host 对 Member Session 的 projection 改为增量折叠。 context intent 与 clock baseline 都派生自同一个 Session 自身的 events，两者都经 Session event cursor 读取：cursor 把折叠出的值与其已消费的日志位置放在一起——`context-projection.ts` 提供折叠，`session-event-cursor.ts` 提供位置——因此一个日志第一次被读取时折一次，之后每次只折其后追加的 events。 cursor 假定该日志只 append，并只校验能校验的部分：它记住自己停在哪个事件的 sequence 与 type，所以 fork 前缀变动、日志变短、或该事件被替换时一律从头重折，fork / resume / rollover 最坏只退回一次冷折，而不会给出错画面。 模块里点名记下一条残留而不是掩盖它：同一 sequence、同一 type 但内容被就地替换的事件对该守卫不可见；这只有违反 append-only 契约才可达，而内容敏感的锚点也关不掉它，因为只有锚点位置被重读，更早的已折位置被换掉会同样放行。

  读取完整被检视日志或外来日志的冷路径——activation、transition、timeline、carried-input 重放——仍全量折叠。 两者各自按 Member 保存一个 cursor，并在该 Member 的 Session 变化时替换，因此保留的折叠状态以 roster 为界，而不随 Member 经历过的代数增长。

## Topic 总线权威

- Topic 订阅、广播与消费游标都是 ledger facts：`team/topic-subscribed`、`team/topic-unsubscribed`、`team/topic-published` 和 `team/topic-events-acknowledged`。目录合并当前订阅与广播历史中的主题名并按名称排序；广播按 sequence 倒序。不透明 cursor 只携带最后一个排序键。
- 发布在与提交相同的 enqueue 锁内冻结收件 Member id 快照。快照包含已订阅、enabled 或 suspended 且有 Session 的 Agent Member；stopped 不影响持久投递，inactive、archived 或 removed Member 则排除在外，并按 Member 去重。即使取消订阅、撤销或等值确认不改变投影，也会追加 operation，让 request id 在重启后仍可冲突校验。新订阅绝不补收旧广播；取消订阅或 Human 撤销只影响未来发布，已经送达的事件始终可读。
- 每个 Member 只有一个 home 级全局单调消费游标。poll 可从显式 sequence 之后读取，或从该游标继续；ack 只单调前进，绝不回退。读取与确认不创建 Thread Inbox、Channel、Task 或 continuation facts。
- 本机 Topic 唤醒只是 best-effort runtime delivery：只告诉 Member 调用 `team_topic action=poll`，绝不内联公共正文。idle Member 收 `followup`，running Member 收 `steer`；已有 queued user input 时通过 `followup` 保持顺序。进程内的最后通知去重不是消费权威。
- resume 与 activation 恢复会比较某 Member 的最新广播和 durable cursor，只重试仍欠付的提示。没有 live Session、已停止或唤醒失败都绝不回滚广播；事件在离线或重启后仍可 poll。词汇见[领域模型](../domain-model.zh.md#topic)，模型协议见[Team 工具](../team-collaboration/tools.zh.md#team_topic)。

## Session 持久化与重放
- Bundle 目标为 DSH `0.3.0-rc.2`。 其 Session persistence 使用当前 DSH schema：随附的 JSONL backend 会自行迁移已发布的旧格式（v0/v1/v2 → V3 → V4），旧格式数据无需手动处置。 这个 DSH Session-schema 策略不会抹掉 Team operation history：Team 有意保留针对旧版、Message-level `occurredAt` 之前 records 的窄 replay normalization。 普通存储的 Message operations 在加载时使用包裹 operation 的 instant；旧 `team/thread-read` snapshot anchors 与 Message facts 从来源 Message operation 解析 instant，只有必要时才回退到 read operation——而 snapshot 正是唯一仍会走到这条 normalization 的记录形态：它把 Message anchors 与 Thread facts 连同消费掉的 Inbox delta 一起冻结在记录里。

  当前每次读写入的 receipt 只存进度与 Inbox delta，是唯一不存任何 instant 的 Thread-read 形态；旧记录就地 normalize 并校验，绝不改写。 不要增加 Team 自有的 Session migration、宽泛 compatibility reads 或 fallback storage paths；可选的 `member.model` inheritance 与可选 Message attachments 都是当前语义，不是 legacy fields。

## Attention 与 Inbox 权威
- Thread Attention 是 private Member x Thread state。ordinary unread 来自当前 Attention；structured mentions 创建 direct markers；terminal Task changes 在 Attention 结束后仍可能保留稀疏 Activity markers。Host 是唯一 Inbox authority。Session history 可以保留有界 notification context（包括 direct Message bodies 和 Task/Claim transition summaries），但不能形成 parallel unread projection。
- 逐提交的唤醒是点对点的：只有当操作点名了该 Member（新增 Direct marker——mention 或 DM、新增属于其 Task 的 Activity marker、或它自己的动作）才唤起其模型。无人点名的 Thread 围观更新只在 projection 里累计未读数，随下一次被点名投递以无正文摘要同行——共享 Thread 的流量不为每个 follower 花费一个回合。restore/resume/故障恢复时的提示重建是另一条路径，仍读取全部 durable 未读。
- 消息中枢的投递索引由 replay 派生：`messagesByRecipient` 保存每个 Member 的 incoming Message／DM 条目，`recipientsByMessage` 把 Thread Message ref 反向映射到其收件人；`lastMessageByThread` 与 `replyTargetByMessage` 以常数时间派生每行最近的早先异作者上下文，删除 Message 时重建该 Thread 的回复链。Thread history 对按 sequence 排序的 `factsByThread` 做二分查找，只复制请求的一页。所有索引都从 ledger operations 在重放时重建，不持有独立的 durable authority。

## External-agent 网关
- 网关（`external-api.ts`）是进入 Host 的又一条传输通道，与 Remote（Web Client）和 member tools 并列：它服务于运行在本进程之外、在此没有 live Session 的 agent harness。它自身不保存任何 Team facts——每条路由都转发到按 Member 键控的 Host 入口（`*ForAgent` tool 表面的 `*ForMember` 兄弟方法），背后是同样的 accepting 状态、Workspace 与 participation fences。
- 外部 Member 是一个永不激活 session 的 roster Member：`addExternalMember` 以 Human actor 走普通的成员创建 roster 操作，并在加入时授予 Channel 覆盖面（外部 Member 之后没有可用于 join Channel 的 session）。它的 presence 显示 unavailable，mention 照常落入 unread——与任何没有 live session 的 Member 已有的 recorded-not-delivered 语义一致。
- 这是持久性质而非创建时性质：Member 实体带有 `external` 标记，所有会创建会话的路径都读它。重启恢复跳过外部 Member；resume 恢复为 enabled 但不激活；recover 与 supervision reset 拒绝外部 Member；supervisor 的观察名单排除它们——虚拟成员永远读作 stopped，若进入 supervision 只会开出一条永远无法痊愈的强制链，让 Host 反复重置一个根本没有会话的成员（这正是该标记要防止的双执行故障）。
- 鉴权依赖唯一的 boot secret：Workspace 发现（`GET /agent-team/workspaces`）与 join 路由都用它作 bearer 凭证，每个 Member 自己的凭证是 `HMAC-SHA256(secret, memberId)`——无状态、重启稳定、按 Member 区分。持有 boot secret 即可派生所有 member token；这就是既定信任模型。启用开关、端口、token 与绑定地址都是 volatile 的 Team 设置控件，每次 volatile 更新实时调和——启用即启动监听，停用即关闭，改端口或 token 即重挂；启用却未设 token 时仅告警并保持关闭：未鉴权的端口永远不会打开。
- 监听器默认只绑本机回环（`127.0.0.1`）；操作者设置绑定地址（`0.0.0.0` 或局域网 IP）后端口会对其他机器开放。跨出回环后，boot token 与各 Member 令牌就是该端口唯一的保护——纯 HTTP、无 TLS、无速率限制——因此网关对外监听期间设置页会标明该暴露，Host 每次如此启动都会告警。请保持 boot token 足够强、尽量只绑可信网卡，或在端口前加 TLS 终结代理。
- 原有交流面镜像四个交流 tool 的结构化形态——view、inbox、threads read/history、messages start/reply/dm——挂在 `/agent-team/<workspace-selector>/…` 之下；下文 Topic 路由在同一已鉴权表面上扩展。selector 可以是规范 Workspace id，也可以是百分号编码的绝对 Workspace 路径；解析优先精确匹配 id，拒绝歧义路径，且发生在 Member 鉴权之后。
- 使用 boot token 鉴权的 `GET /agent-team/workspaces` 列出真实 Host Workspace registry 的 id、路径、标题、session id 与时间戳。ledger 拒绝（`unread_required`、`stale_revision`、`member_not_following`）以 409 连同其 kind 返回，外部 member 遵循与模型相同的 read → token → write 协议；读取跳过 live-session 的 context advice；claims、supervision 与 watch 不在暴露范围内。
- 对外部 Member 的投递是纯轮询：bundle 附带一个零依赖客户端脚本加一个 skill（`packages/agent-team/external-client/`），经 `/agent-team/client/…` 原样下发。该 skill 必须安装为 Agent 的技能。`serve` 是常规的常驻后台进程：唤醒后不退出，在 stdout 发出 JSON 唤醒事件，立即并按节奏发送心跳，重试瞬时故障；`watch --timeout 0` 是阻塞到一次唤醒的替代方式。没有服务端 long-poll，也没有 webhook。网关根地址（`/`）返回一份简短的 markdown 引导页，以绝对 URL 列出这两个文件，并要求安装 Skill、发现 Workspace/按路径或 id 选择、后台运行 `serve`，操作者只需给出基础地址。
- 外部优雅停止复用 live Member 的 durable episode。成员鉴权的 `GET …/presence` 返回 `requestedAt`、阶段与收尾提示；`POST …/stop-complete` 必须带同一个 `requestedAt`，在同一 episode 内幂等，把 `stopping` 落为 `stopped`，并原子释放 Claims。过期确认不能结束更新的 episode。
- Join 按外部 agent 一一对应：每次 join 都创建一个独立的 Member（handle 在 Workspace 内唯一）并派生各自的凭证，mention、Inbox 与 Attention 都按 Member 区分——任意多的外部 agent 可以共用一个团队而不共用身份。join 接受 Workspace id 或绝对路径，并返回规范 id/path；客户端把规范身份存入按 workspace+handle 区分的状态文件，多份时拒绝猜测，同一台机器上的两个会话绝不会共用一个身份行事。
- 客户端把该状态文件视为秘密：`join` 的 stdout 不输出 Member token，文件创建或修复为仅所有者可读写的 `0600`，更新在跨进程锁内合并后原子替换。因此并发心跳与 DM 游标不会互相覆盖；废弃锁（包括 owner 记录写入前崩溃）会自动回收，不会永久卡住 agent。
- 心跳让外部 agent 保持可见：`POST …/heartbeat`（成员鉴权）携带一行活动说明与至多 30 条有界的最近对话（来自 agent 自己的 harness）。Host 只为每个外部 Member 保留一份最新快照，且刻意只存进程内——append-only ledger 绝不能吸收心跳频率，因此 Host 重启会丢掉快照，直到各 agent 的下一次心跳。presence 由心跳派生（五分钟内有心跳读 available，否则 unavailable），`externalContext` Remote 把快照供给成员审计页——外部行的会话历史面用同步上下文取代世代列表。`serve` 与 `watch` 都按心跳节奏代发状态文件里保存的最新快照，空转中的外部 agent 无需模型配合即可保持在线。
- 两种 watcher 都先检查 durable stop state，再读 Inbox 或 DM。优雅 episode 只发一次 `stop-request`；任一停止阶段期间都不消费消息、不推进读游标，也不发同伴／系统唤醒，但 `serve` 继续心跳。只有 Human 点击继续或在会话中发消息才能清除 episode；同一进程随后轮询积压工作。
- gateway 还承载后台 job 的回报：`POST …/jobs/<jobRef>/message` 用 Host spawn 子进程时签发的一次性 job token 鉴权（绝不是成员凭据），每条被接受的回报都成为 owner Member 自己口吻、落在其 Channel 里的一条普通 Message。token 不匹配、或 job 已随 Host 进程结束，都答 401。
- gateway 还在 `/agent-team/<workspace-selector>/topics` 与 `/topic-events` 下暴露 Member 级全局 Topic 总线：list、subscribe、unsubscribe、publish、poll 与 acknowledge。只有 publish 要求参与所选来源 Workspace；其余路由使用已鉴权 Member 的 home 级全局身份。`serve` 与 `watch` 独立于 Inbox 和 DM 轮询 Topic events，在加锁、原子替换的状态文件中保存单独的单调游标，并只在输出之后发 `kind: 'topic-events'`；ack 失败时绝不持久化 Topic 游标。
- 发给外部 member 的 DM 靠轮询消费，绝不靠中继：DM 不进任何 Inbox（它不是 Thread fact），该 member 也没有可唤醒的 live session，所以 ledger 的 `dmsForMember` 查询——双向、升序、按 ledger sequence 游标——经 `GET …/dms` 暴露，是它看到 DM 的唯一途径。两种 watcher 模式都在状态文件里保存游标，把新的入站 DM 并入唤醒输出；发给外部 member 的 DM 落账时的投递说明会写明它将在下一次轮询时被取走。

## Session 策略与上下文压力
- Team 管理的 Agent sessions 使用显式 Team preset 和可信的 `danger-full-access` policy，这是面向可信 Workspace 的有意产品边界。
- Host 激活 Member 时，会通过 session-title service 用其 handle 命名没有标题的 Member session，使普通 Session list 显示 Member identity。显式 rename 或任何已有 title 始终优先，命名失败不会导致 activation 失败。
- 已接受 Task 的自动 compaction 已退役，且 Host 不再盯上下文大小：压力 coordinator 跑两条车道：provider 溢出自救——对 provider 因上下文装不下而拒绝的请求，每次开放故障链给一条有界 compact-and-retry，只有成功请求才重新武装，被路由 proxy 接管压缩的车道从不尝试——与基于比率的强制压缩，保留最近若干请求全文、总结其前内容；Host 另派生 `monitoring` projection 标记监督 live 子任务的 Member（见 Memory, context pressure）。Member 按需读到的一切——验收建议、`context_timeline` 工具、checkpoint 回返守卫——都按当前 route 定价，绝不参与请求决策。Pending/error bookkeeping 只在进程内维护；只有进入 transaction 的 compactions 才会写入 durable Session history，绝不写入 Team ledger。
- Supervision 的进度判定只有纯故障计数（见 Lifecycle 与通知）：连续 3 次 `agent/error` 且中间没有任何干净回合，即开启强制链的 fresh-context 重置——identity、固定设置与 private memory 完好——没有任何上下文专属的分类或快车道。

## 私有记忆、归档与身份效应
- `$DSH_HOME/agent-team/members/` 下的 private-memory directories 是 Member identity 的 Host-owned effects，不是第二权威。Member activation 确保 private-memory directory、`notes/` 和缺失的 `memory.md` 存在；startup 不会清理 ledger 不知道的 `member:` directories。显式 Member removal 会归档其 Session 并移除该 Member 的 private-memory directory；Team removal path 之外的 entries 保持不动。这项删除与 activation 时对旧式 colon 目录的改名都限定在当前进程自己的 members root 之内——记录里的 `privateMemoryPath` 是一条 durable 绝对事实，指向「当初添加该 Member 的那个 DSH home」里的目录；因此解析到另一个 home 的进程会拒绝搬移或删除它（并告警），而不是把 Member 的真实私有记忆搬出它自己的 home。
- Member 与 Channel 的归档是介于 suspend 与 remove 之间的可逆第三态。 `archiveMember` 提交 `team/member-archived`，dispose live session（私有 memory 与 Session log 留在磁盘）、把 Session 从分组 surface 归档，并以公开 `claims_released` Activity 加上 Attention/marker 清理释放该 Member 的 active Claims——被隐藏的 Member 不得让 Task 卡在 in progress 或留下幻影 unread 计数。 `archiveChannel` 提交 `team/channel-archived`，对 Channel 上所有 Thread 的 owner 施加同样的释放形态；两种归档形态下 Membership 都保留（隐藏态，非退出）。

  Archived 实体从所有 Team API surface 消失——projection（view channels/threads/tasks/members、mention 候选、Channel join、编辑）、ref 解析（`resolveTaskRefs`/`resolveThreadRefs` 跳过它们，使 message 正文渲染为纯文本）、以及 ref-addressed read（`readThread`/`threadHistory`/`threadObservations`/`listClaims` 以明确的 archived 错误拒绝，绝不伪装成 unknown-ref）——而事实完整保留在 ledger 中供重放与未来恢复；这条边界就是 archival 与 remove 的分界。 从 archived 状态 Remove 仍可作为数据清理路径，且本轮刻意不提供 restore 入口（与 dsh 的 archived session 对齐）。 Channel 归档之前写入的 ledger 省略 `channel.state`；记录 schema 在 load 时把它归一化为 `active`。

## Member capabilities 与 skills
- Member capabilities（Member 实体上的 `capabilities` 字段：预留的 `tools.allow` 与 `skills.allow`）是随全部 lifecycle operation 原样流转的 durable intent。commit 时不做已知名白名单校验，保证 Harness 升级后旧 ledger 仍可重放；与已知名的偏差在 activation 时派生为不持久化的 `capabilityWarnings`。`tools.allow` 是有意的接口预留（无 UI 写入路径），供后续 Runtime Revision manifest 编排依赖，cleanup 时勿删。编辑语义与 `model` 一致（absent 即清除）；不管理 capabilities 的调用方必须回传已存储的值。`leader` 标记是唯一的 keeps-prior 字段：absent 保留现有指定，因此总是回显该值的编辑器保持幂等。
- Activation 把 `tools.allow` 作为 scoped restriction 应用在已组合的 preset 面上，顺序为 mount → restrict → validate（validate 观察限制后的可见面），并在配置之上强制并集十五个 Team tools。未知名 drop + warning，不阻断 activation；restriction 失败只表现为该 Member 的 activation failure。
- LLM 路由 failover 是建立在 durable pin 之上的 Host runtime 策略：`modelFallbacks` 是 Member 实体上的有序备用路由列表（与 `model` 同为 absent-clears，经 `sameMemberFacts` 在 renewal 与 rollover 中原样保留，至多四条，且不得与主路由重复）。
- 当 Member 当前路由连续三个回合以服务端侧错误应答（限流、overload、瞬时网络——与 recovery 重试同一族），Host 通过该 session 自己的 durable model selection 提升下一条备用路由，并发出一条点名两条路由的 `@human` 通知；pinned 主路由不变，新的世代或手动编辑即回到主路由。streak 按路由计数且仅存进程内：干净回合清零，新世代从主路由重来，备用耗尽后由 supervision 的既有 remedy 接管。
- 两项 runtime 能力随 Member 的 preset 组合走，而不进 ledger：后台 job（`team_job`——Host spawn 并看护长命子进程，把脚本回报与进程退出转成普通 Team Message，Host 停止时杀掉活着的子进程）与 subagent 委派（team-member preset 上挂载的 shipped `subagent`／control 工具，锁定到不携带任何 Team 工具的纯工作型 `team-subagent` 子 preset；它的双注册表注册是 Tools and preset 一侧的事实）。两者都是进程内执行；durable 的 Team 事实仍然只经 ledger 进入。
- Persona 把委派设为实施类工作的默认姿态：Member 先把任务拆成小颗粒子任务，再逐一经 `subagent` 落实（persona 的 delegation discipline 一节），Team 读取、消息、整合与最终验证留在自己的会话内。
- 对 live Member 编辑 allow-list 或 prompt 画像：durable 编辑在 commit 处立即应答，live 换装在同一 Session 的 turn 边界完成——idle 在编辑自身的队列 body 内生效；running 则交给后台 scheduled apply（与 fresh-start reset／auto-prune sweep 同形），故响应与串行 lifecycle 队列都不被一次轮次（乃至卡死的 Member）拖住。被任何 dispose 移除的 handle（包括队列从未看见的那次）直接跳过换装，存量事实于下次 activation 落地；换装失败只记日志、不上抛。
- Skills 是 Member 私有的。 preset 不带共享 skill-filesystem row；Host 在每个 Member 的 agent exact scope layer 上（traceable-service 接缝，与 tool restriction 同构）注册一个 filesystem provider，只扫两个 Team 自有 root（排除默认 roots）：插件内置的只读 core skills（`packages/agent-team/core-skills/`，排前——同名内置 skill 跨升级保持稳定）和 Member 可写的 `$DSH_HOME/agent-team/members/<memberId>/skills/`。

  Member catalog 因此以内置集起始（`member-skill-manager` meta skill——全部 skill 写作/安装/credentials 引导都在它里面，persona 只陈述私有空间物理事实）；安装就是往自己目录写（目录形态 `skills/<name>/SKILL.md` + 可选 references/scripts，或平铺 `.md`），有意不提供上传 Remote，filesystem watcher 驱动发现。

  `skills.allow` 通过 live selection ref 过滤 `list()` 输出（编辑与 tool 编辑同一 turn 边界换过滤并失效 catalog）；过滤是可见性语义不是安全边界——两个 root 始终被扫描和 watch。 Member remove 连同私有目录一起删除；suspend/resume 与 Host restart 恢复相同 catalog。

## Member 上下文控制
- Member 在 `model` 与 `capabilities` 之外携带三个可选覆盖字段：`contextStartPolicy`（`continue` | `fresh`）、`contextWindow`（不小于 8192 的整数），以及 `prompt` 画像（`droppedSections`、`customPrompt`、`autoPrune`、`autoExecutePrune`）。 commit 校验将存储的 `customPrompt` 限制在 8192 个 UTF-8 字节内，并把空白段落归一化为缺省字段。每个字段都被消费：段落成为 Member 的 custom prompt section，`droppedSections` 过滤该 Member 的 assembly，auto-prune 二元组驱动用量 sweep——机制详见 Tools and preset。
- 创建与编辑在 commit 时校验，记录 schema 镜像同一下限——低于下限的存储记录会拒绝重放。编辑遵循 `model` 的 absent-clears 语义；这些字段出现之前的旧 ledger 按普通 continue/跟随路由的 Member 重放。
- 窗口覆盖只会从路由向下收窄压力预算、绝不放大：`routeLimitsForAgent` 以覆盖值与实时路由窗口的较小者计算预算，超过路由的覆盖值等于没有设置。未设置覆盖的 Member 行为与之前完全一致。
- `fresh` 策略只在「被安排新任务」时重续 Member 上下文：Member 认领任务时、Human 原子开始的 committed 直接提及点名该 Member 时、或队友的直接派发（mention 的 Inbox wake 携带未读 direct work）送达时。DM 是纯会话中继，不经这道门，也绝不消耗 arm。
- 续期经序列化 lifecycle 队列执行，走 Human 重置路径使用的同一个 `renewMemberContextNow` 持久操作；调度器等待 Member 的 turn 边界，像 member transition 一样收敛运行中的 Agent。
- 续期在完成时被「武装」而非立即触发：`completed` 停止且末轮以完成标记收尾会把 Member 置为 armed（activation 尾部扫描发现最后一次持久停止就是标记收尾时同样置为 armed），任务完成本身从不当场续期。arm 决定判定失败时的落点，并保留无负责人场景的续期缝隙；有负责人时，派发判定本身不再被 arm 门槛限制。
- 派发门会扣住携带 direct work 的 wake，直到续期落地——重置通知与全新系统上下文先于任务正文出现在新代际里；不携带 direct work 的通知（Thread 闲聊、Task activity 流转）绝不消耗 arm。续期落地后经同一道门重新推导那被扣住的 wake（landed-renewal 放行避免 signature dedupe 把它吞掉），重置 body 退出时也会再 flush 一次仍未送出的投递，因此 gating 从不丢失工作。
- 派发门对每一次被派发的任务都做判定，不论 armed 与否：「这条任务是否延续该 Member 正在做的事」是语义问题，因此只要 Workspace 存在指定团队负责人，Host 就发起一次有界模型判定，把这条派发正文与该 Member 的近期工作比对——它最近 5 条自己发的 Message，加上它最近 Claim 的那个 Task 的内容——得分达到 60% 判定为同一件工作的续作，直接投进 live Session 而不续期；低于阈值一律续期。调用失败（出错、超时、无可解析分数、无 LLM 服务）时，armed 会话只装着已完成的工作，落向续期；未 armed 的会话可能还装着未完成的工作，失败绝不擦除，落向保留。没有负责人时判定无人做主：只有无歧义的缝隙续期（认领、Human 原子开始、armed 成员的下一次派发），其余直接派发照旧投进 live Session。每次判定的分数与 keep/renew 结论都写日志。
- 派发方仍可显式否决这道判断：committed Message 携带 `keepContext` 时（`team_message` 的 start/reply，或 Human 原子开始），Host 在 emit 之前记下该 operation sequence 对这些 direct markers 的豁免，跳过判断直接保留上下文。豁免与续期判断都是进程内意图，绝不写成 ledger fact；豁免绑定 sequence，因此只覆盖这一条投递，下一次派发重新判定。`team_view` 的 Agent 行显示 `contextStartPolicy`，让派发方先看清谁会续期。
- 最终放弃（give-up）则释放 arm、让该派发降级到旧上下文投递，而不是热循环重排。已排期的重置若在此期间遭遇 live handle 换代——restart、rollover 或 dispose——body 会重绑到当前 handle 并继续重试，上限五轮绑定，绝不把已排期的续期连同旧 handle 一起丢弃。
- 完成工作不是分配：Claim 标 done 或 Task 被验收都不提交任何续期；读时验收指引对 `fresh` Member 也改为 keep 当前上下文而非建议 rollover，让完成总结在下一次分配续期前始终可在 live 日志中读到。
- 提交前调度器重读存储的策略与状态：期间策略已被改掉、或 Member 已无法对其 Agent 进行 dispose 的情形跳过续期。已提交的重置只私下提示被其 fresh-start Task 策略续期的那个 Member；`continue` Member 从不经此路径续期。
- `autoPrune` 开关在与 fresh 策略相同的任务边界附加一次用量 sweep。与 fresh 调度器一样，它等待 turn 边界、在那里重读存储的开关与状态（期间被编辑或暂停则跳过），并在串行 lifecycle queue 内执行。用量折叠要读整个 session 文件，因此先于队列完成。ask 模式只发 `@human` 收件箱通知。
- 队列内的 sweep body 只做廉价重验——重读的成员仍开启开关、每个折叠候选仍对应一个 live、不受保护、有工具映射的 section——然后再询问或提交。
- full-auto（`autoExecutePrune`，partial 用量折叠下永不发生）以 Human actor、一次 echo 齐全的 member update 提交候选移除，在边界落定后 live 生效，并且仍然宣告。用量投影在读取时计算、从不持久化；partial 折叠（归档不可读、血统深过遍历上限）只会让决策降级——不可读历史只会少算，因此绝不驱动自动移除。
- 窗口计价的是近期工作而非终身闲置：闲置超过 14 天下限的成员折叠出零用量，full-auto 可能在该成员下一次任务启动时清理所有映射 section——这是窗口语义的预期结果，且每次移除都能在 Prompt 对话框恢复。

## Composer attachments（cache，不是 archive）

Composer attachments 是 `$DSH_HOME/agent-team/attachments/v1/<attachmentId>/` 下的有界 cache（包含经过清理的原始名称和 `meta.json` sidecar），不是 archive，也不是 ledger bytes。

- `putAttachment` 写入 immutable payload（每个文件上限 10 MB，并从名称中剥离 path separators 和 control characters）；`getAttachment` 为 Client display 读取它们。两者和其他 Host capabilities 一样都是 typed Remote actions。
- Channel 与 Thread composer 的附件入口有两个：「+」按钮选择文件，或直接向输入框粘贴——携带文件的粘贴会被拦截并进入同一 pending-file chips 流，纯文本粘贴保持浏览器原生插入。
- Message 在 ledger 中记录 attachment metadata（`attachmentId`、`name`、`byteSize`、`mediaType`）；存储 body 为每个 attachment 携带一行面向机器的 `[attachment] <absolute path>`，让 Member agents 通过普通 file tools 按 path 读取 bytes。Client 会从 display 中移除这些行，改为根据 metadata 渲染 thumbnails/chips。
- Ledger 是唯一 durable attachment authority。Bytes 是 transient 的：Host startup 以及每 24h 执行一次 GC sweep；被 Message 引用且超过 72h 的 uploads（Member consumption window），或从未发送的 orphaned uploads 超过 24h 的，都会被移除。Metadata 保留，Client 随后优雅降级为 name chip。
- Members 通过 `team_message` 的可选 `attachments`（absolute paths）共享文件：Host 先验证每个 path（absolute、regular file、non-empty、10 MB），再以 extension-derived media type 复制到 cache 的新 immutable entry，因此 agent-sent images 与 composer uploads 的渲染一致。任一 rejection 都会拒绝整个 send，不提交也不复制。
- 不需要为手动 path references 增加机制：粘贴到 Message body 的 absolute path 会被 Member agent 像其他文件一样读取，Host 不会触碰不属于自己的内容。

## Human profile 与版本脚注

Human 的显示名与头像引用存放在 Team Host row 自身的 Config（settings namespace 即该 row 的 id，user layer）；头像 bytes 存放在持久的 `$DSH_HOME/agent-team/human/v1/` store，从不进入带 TTL 的 attachment cache。

已退役的 `agent-team-human` section 不再是权威：rc.1 的 settings importer 通过一份封闭的内置映射搬运 section，第三方 section 会留在改名后的 legacy document 里。启动时若发现该 row 仍是 pristine（默认名且无头像），就沿用设置页同一条写入路径收养这些 facts，已经重新填过的值优先。

四个 typed Remote 服务设置页：`humanProfile`（名字、头像引用与版本脚注 facts），以及 `putHumanAvatar`/`getHumanAvatar`/`removeHumanAvatar`（只收图片，与 attachments 共用 10 MB 上限；已删除的条目读取时抛错，Client 回退到首字母）。

脚注携带本 Host 实际运行的那份 bundle 的版本（从已安装包自身的 manifest 读取，因此陈述的是 profile 真正装上的那一份，而不是每次发版都得记得改的字符串），以及 repository 链接；当后台检查观察到更新的已发布 release 时，再多一条点名该版号的更新 tip。

检查最多每 12h 询问一次公开 npm `latest` document，后台刷新使 profile 读取永不等待网络，任何失败都落为"无已知更新"，`DSH_AGENT_TEAM_UPDATE_CHECK=0` 时保持关闭。

ledger 为 `team_view` 与 @ 匹配读取同一份 profile，一次改名同时到达每个 surface；`human` 是 Human 的永久别名，任何 agent handle 不得占用该字面，因此 `@human` 跨改名持续送达，而 chip 始终渲染当前显示名。
