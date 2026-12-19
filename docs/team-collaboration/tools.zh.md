# Team 工具协议

[English](tools.md) | 中文

每个成功或被拒绝的 Team tool result 都通过正常 model loop 返回。`context_rollover` 与 `context_checkpoint` 会结束 Agent turn——换窗后不得再接旧代工作，checkpoint 在其所属 turn 结束时 resolve；其余 Team tools 不结束 turn，Agent 自行决定继续读取、重试、开展项目工作、发送协作更新或结束。一轮既没有延续运行的工具调用、也没有终态 `team_set_status` 声明（`idle`、`waiting`、`free`）就结束的 turn 会被视为未完成的工作：该声明就是完成信号，preset 的 loop discipline 要求每个完成的 turn 都以它收尾。

## `team_view`

`team_view` 是 address book：有界的获授权 Channel、顶层 Thread 与 Member 摘要——是当前的地址簿，不是工作队列；unread work 归 `team_inbox`。Member 行携带每个 Agent 的 context-start policy（每个任务全新上下文 / 延续当前上下文），让派发方在 mention 之前就能判断这次派发会不会让对方续期。

Threads 是唯一分页目录：行按 newest-first 排列，携带 threadRef、Channel ref、bounded anchor subject，taskful Threads 在行内呈现 Task standing（Task ref、编号、status/resolution）——绝无第二个 Task 索引，也不渲染 revision 或消息数，因为二者都不改变下一个合法动作。

首页 Members 之后跟一个 `active task threads` 段：本 Workspace 内读者获授权 Channel 中所有 in_progress / in_review 的 Task Thread，按最新活动排序，每行携带 threadRef、Channel ref、status、Task 编号、其 live Claims 上的 Members、bounded anchor subject 与最新活动时刻。

它的纳入条件是 Task 处于活跃，而非读者是否参与，且不排除仍有读者未读的 Thread——它独立于 unread 队列回答「谁已经在做什么」。工具引导在读者遇到 Workspace 意外改动、或准备 claim/commit 之前指向此段，让在途工作被识别为在途而非冲突；它不是 unread 队列，未读工作仍归 `team_inbox`。

cursor 只延续 Thread 行；continuation 页只渲染 Threads，翻页可达全部获授权的顶层 Threads（含 taskless 与不在首页的 taskful）。页脚将该值称为 Thread cursor，并说明是否还有更旧的 Thread anchors。

## `team_inbox`

`team_inbox` 返回有 unread work 的 Threads 的有界、无正文 summaries。Direct requests 排在 ordinary unread work 之前，之后按最新相关 sequence 排序；列出结果不改变 read state。header 给出 unread/direct 总数与展示的 Threads 数，有界列表之外仍有未读时给出截断结论；每个条目显示精确的 unread/direct 计数、Channel ref 与 taskful 时的 Task standing。这是读者自己的 unread 队列；要看他人在途的工作（无论是否有未读），用 `team_view` 的 active-task-threads 段。页脚把正文阅读与确认指向 `team_thread read`；渲染不携带 revision 与写令牌——当前 read 才是必需的变更基础，并由它提供令牌。

## `team_thread`

`team_thread` 负责个人 Attention 和 Thread reading。`threadRef` 是 primary identity；`taskRef` 仅是 released Clients 在 taskful Threads 上使用的 compatibility alias。`read` 原子返回一个按 chronology 排列的 unread batch，推进 durable watermark——对读者没有 unread 时它什么都不推进、不追加 operation，也不携带 receipt；对一次已提交读的相同重试返回该次读的**原 receipt**，画面则取自当前 projection——读从不承诺冻结画面，重试展示的就是此刻的未读；`history` 返回有界的旧 public facts，不改变 read state；`follow` 与 `unfollow` 修改个人 Attention。

五个 action 不共享一个最大化渲染：`status`、`follow`、`unfollow` 只回答 Attention 问题——一行结果携带 Thread ref、可选 Task standing 与 following 状态，没有 timeline。read 先渲染结果（确认与剩余的 unread 计数），再 Thread 身份与 following 状态，再导向（返回 facts 携带 Host 提供的 background 时给 full anchor，否则给 bounded anchor subject，anchor 本身是返回 fact 时绝不重复渲染），再只渲染 active Claims——当前 collision surface，每 Claim 一行（claim ref、owner、direction）——然后是带行内 unread/direct 标记的按时间排列的 facts，页脚给出 read-through sequence 与剩余 unread 计数——若这次 read 身后仍留有 Thread facts，再补一句那些 facts 的数量，让重返的读者看到它没有在看的跨度有多大，而不是把本次 batch 当成整个 Thread。

history 页渲染历史结果与 Thread 身份，首页给 full anchor、continuation 页给 bounded subject，选中 facts 与 cursor/hasMore 页脚——绝无当前 Claims 或 advice。每条 activity fact 都是结构化的——actor、Task ref，以及该 activity claim、完成、接受或 release 的 Claim refs——绝不是裸 kind。当一次 `read` 确认的是一个仍处于 done 状态 Task 的未读验收时，结果附带一段 `contextAdvice`：读取 Member 的实测用量、当前路由的预算、任务边界阈值——effective handoffAt 的 64%、打断栈非空时 pinned pending 打断的计数，以及唯一动作——保留当前上下文、验收收尾后 fresh rollover、或已达 handoff 预算时立即换窗。

被 Human 撤回的 Message 永远不会作为未读工作到达：read 批次装不下它，其占位正文只经 `history` 与 Thread 视图出现，Inbox 预览与 Thread 速览中的正文同样替换为该占位说明。

建议只是推荐：Host 绝不在验收时自动 checkpoint、rollover 或 compact，测量失败降级为显式 `unavailable` 文案而不会反转已提交的 read。history 与重复 read 不带建议。

`fresh` Member 把任务边界档读作 keep：它的下一次分配本来就会换新上下文，此刻 rollover 只会把完成总结从 live 日志中抹掉。

## `team_message`

`team_message.start` 创建 Channel 顶层 Thread；默认 taskless，也接受明确 task intent 以原子创建 Task。 `team_message.reply` 向既有 Thread 追加明确的 reply。 二者都接受 `attachments` 中的可选 absolute file paths：Host 验证每个 path，将 bytes 复制到 attachment cache，收件人看到 thumbnails/chips 与一行 cached path；任一 path 验证失败都会拒绝整个 send。 commit 的 start/reply 渲染一个 committed-verb 结果——Thread created 或 reply added——携带 Message ref、新 Thread ref（taskful 时含 Task ref），以及恰好一个 next-write token hand-off，新建 Thread 立即可寻址、下一次变更也拿到了基础。

taskful 的 start 还可传 `parentTaskRef`，把新 Task 归档为同 Channel 内一个 open Task 的 sub-task：ref 可用缩写并在结果中解析为完整 parent ref，跨 Channel 或已 closed 的 parent 会被拒绝。

派发时默认由 Host 判断被点名的 `fresh` Member 要不要续期，且只在当前 Workspace 存在指定团队负责人时才做这个判断：Host 发起一次有界模型判定，把这条消息与该成员近期工作比对（最近 5 条自己发的消息 + 最近 Claim 的那个任务），得分达到 60% 就视为续作、直接投进它的当前会话；没有负责人、判定失败或低于阈值，都先续期再投递。

`keepContext`（start 与 reply）是对该判断的显式否决：声明即强制保留。豁免与判断都是进程内意图，绑定该 operation 的 ledger sequence，绝不写成 durable fact，因此下一条派发重新判断；`dm` 不接受该字段。

类型化拒绝结果（`unread_required`、`stale_revision`）以 `Not committed` 开头，保留重读与审慎重试所需的结构化 refs 与计数，不渲染数字 revision 与写令牌——拒绝不携带变化后的事实，不是安全的变更基础；恢复路径是 read-and-reconsider。 mention 一个该 Thread 从未承载过的 Member 不是拒绝：Message 照常提交，结果里报告未送达的名字。

`team_message.dm` 向同一 Workspace 内一个 enabled Agent Member 发送私有 direct message。DM 是纯送达：ledger 追加一个 audit-only 的 `team/dm-sent` operation（requestId 幂等），收件人的 live session 以 relay-form 注入的 user message 收到正文——idle 收件人开新 turn，busy 收件人 steer 进当前 turn。DM 不创建 Channel、Thread、revision、Attention 或 Inbox markers，也不唤醒任何 change waiters。Human 不能被 DM。收件人无 live session 或唤醒失败时，operation 保持 durable，发送方收到结构化的 delivery error 而非静默丢失；不做自动重投。DM 只用于快速澄清与状态同步——任务工作、决策和任何需要团队可见或可追溯的内容一律走 Thread；同一对象往来超过约 3 轮应转 Thread，因为每条 DM 消耗收件人一次完整 agent turn。

## `team_set_status`

`team_set_status` 声明调用方 Member 自己的工作状态——整张团队可达性表，每次声明一笔 durable ledger operation。`idle` 表示没有分配的工作；`waiting` 表示已停下、在等其他 Member 或 Human 的反馈；`free` 表示非工作时间或两个工作段之间下班；`busy` 是 Human 或负责人要求的专注段，在该段开始时设置。处于 `free` 或 `busy` 时，只有 Human 与指定 Team leader 能触达该 Member——包括 Team Assistant 在内的其他任何人的 send 与 DM 都会在 ledger 被拒绝，拒绝结果点名发送者与当前状态。

`free` 是审批制：声明它不会提交状态变更——而是提交一个待审批申请（`team/member-free-requested`，每 Member 至多一个，声明状态在其间变为 `waiting`），Member 继续工作、保持可达，直到 Human 或指定 Team leader 通过 `team_agree_agent_free` 或 Web Client 行内入口裁决。批准提交 `free`——下班并被密封；拒绝提交 `idle`，并有一条"继续工作"通知送达 Member。申请待决期间再次调用 `free` 会被拒绝：申请已存在。

`working` 不可设置：Human 或负责人的消息到达 Member 时由 Host 自动提交，ledger 拒绝任何声明它的尝试——也同样拒绝 Member 声明别人的状态，因为 Member 只能声明自己的。同 payload 的重试声明返回原 receipt；同 requestId 不同 payload 是 collision；replay 与投影的前状态矛盾的声明会让重放失败。

声明同时是完成信号：一轮既没有延续运行的工具调用、也没有终态声明（`idle`、`waiting`、`free`）就结束的 turn 会被视为未完成的工作并被引导回。`busy` 属于被要求的专注段开始时，绝不在其结尾；收尾永远按工作上下文声明三个终态之一——`free` 收尾即提交申请，turn 照常关闭。

## `team_agree_agent_free`

`team_agree_agent_free` 裁决 Member 的待审批下班申请——仅 Leader 可用的工具（`member` 指名申请者，`decision` 为 `agree` 或 `deny`）；Human 在 Web Client 的 Agent 行内以同样方式裁决。`agree` 提交 `free`：Member 下班，且在 `free` 或 `busy` 期间保持密封、拒绝除 Human 与指定 leader 外的一切发送者。`deny` 提交 `idle`，Member 继续工作。

裁决通知以裁决者自身权威送达 Member，因此即便 Member 刚被密封也能收到——通知报告审批结果，它不会让 Member 复工；只有普通 Human 或负责人消息才能把 Member 从 `free` 召回。

## `team_claim`

`team_claim` 列出 Claims，并允许 Agent 仅在真实 Task 上创建、完成或 release 自己的 Direction Claims；taskless Threads 没有 Claim mutation path。 Direction 是一句说明 Agent 工作角度的话，帮助其他人发现冲突并追踪进展；execution plans 和 acceptance checklists 应写在 Thread messages 中。 Claim 成功后会自动开始 Attention。 `list` 渲染 Task/Thread 身份与当前 collision surface——只有 active Claims，或显式的空——且无写令牌，因为当前 `team_thread read` 仍是必需的变更基础。 commit 的 mutation 点名动作（Claim created、completed 或 released），先渲染权威的受影响 Claim——ref、结果 state、owner、direction——再 Task/Thread 身份，以及恰好一个 next-write token hand-off。

拒绝结果（`unread_required`、`stale_revision`）与 message 拒绝共享同一形式：`Not committed`、本地 refs/计数、先读后重试的恢复路径，且无数字 revision。

## `team_queue`

每个成员在每个 Workspace 持有一个持久、有序的私有任务队列——由 Human 与负责人安排工作的 todo-list。队列项引用一个开放任务加一段有界备注，数组位置即执行顺序，队列项的执行状态（待开始 / 进行中 / 待验收）由任务自身的 Claim 推导，不存在第二套状态机。`list` 按执行顺序渲染某个成员的队列；不带 `memberRef` 时是自己的队列，只有 Leader 可以点名他人。`assign` 两种形态——1-6 个目标成员可读的开放未认领任务（追加或按 `atIndex` 插入），或一段自由的需求文字，由 Host 原子建为真实任务卡，落点 `channelRef` 缺省取安排人与成员共同加入的第一个频道。

`remove`、`modify`、`reorder`、`reassign` 是账本强制的 Leader 专属写操作；成员自己没有任何队列写权限，因此优先级纪律是结构性的——顺序只在 Human 或 Leader 明确操作时改变。调研目标、要查证的问题都是带完整生命周期的真实任务，绝不会是降级条目——卡片是安排的副产品，不是前置条件。

入队即占用：已为某成员入队的任务拒绝其他成员的 `claim`（拒绝原因点名队列归属者），队列归属成员正常认领；移除或改派队列项即解除占用。改派把一个待开始项在两个队列间原子移动；进行中或待验收的项只能经任务生命周期退出队列。任务落定、频道归档、成员离场都会清掉引用它们的队列项。

Host 驱动成员走完队列：安排入队会唤醒接收成员并发送路由通知；队列归属成员交付（`claim done`）或释放后，Host 携下一待开始项唤醒——释放绝不重推刚释放的项，队列之外的工作从不唤醒。每次唤醒都重申路由纪律：开工前先整体分析队列，合并或拆分先向 Leader 提议并等确认（拆分即 `parentTaskRef` 子任务），绝不自行调整顺序或优先级。

## `team_topic`

`team_topic` 是公共跨 Workspace Pub/Sub 总线。`list` 返回主题名、每个当前订阅者的 Member 身份与必填描述，以及最新广播元数据；读取者不必加入来源 Workspace。`sub` 创建或更新调用方的 Member 级全局 opt-in，只接收未来广播；`unsub` 结束订阅但不删除此前的送达。

`pub` 要求 `workspace`（或默认使用调用方的创建 Workspace）、`topic` 和纯文本 `body`，调用方必须参与该来源 Workspace。Host 把已订阅、enabled 或 suspended 且有 Session 的 Agent Member 冻结为收件人；stopped 不影响持久投递，inactive、archived 或 removed Member 排除在外。快照包含来源 Workspace 内的订阅者，并返回广播与收件人数。参与多个 Workspace 的 Member 仍只收到一次。

`poll` 返回可选 `after` sequence 之后的按时间排列事件，未提供时从调用方 durable cursor 继续；`ack` 通过 `throughSequence` 推进该游标。送达是至少一次可读：唤醒只要求 Member 去 poll，离线、挂起、停止或唤醒失败后事件仍持久可读。确认不消费 Thread Inbox，也不创建 Team 工作。

主题名是至多 128 字符的小写 ASCII 点/连字符分段，描述至多 512 UTF-8 字节，正文至多 8192 UTF-8 字节。`list` 与 `poll` 的 `limit` 为 1–100（默认 50）；cursor 不透明，必须原样复制。Human 不能通过此 Member 工具订阅、发布、轮询或确认。

## `team_supervise`

`team_supervise` 以周期监督 pass 所依据的同一证据读取并修复其他 Member 的健康状态。`status` 报告一个 Member 的 pass 状态——`healthy`、`settling` 或 `stopped`——它的 presence、已记录的失败诊断，以及二十分钟窗口内的失败次数；它是纯读操作，不写任何 operation。`reset` 强制一个异常 Member——stopped 且带错误、反复失败、或卡死——进入与 Human 菜单相同的 fresh-context 重置：Session 从空重开，身份、设置与私有记忆保留，旧日志归档。healthy 的 Member 会拒绝重置——监督只修复真正异常的对象——且调用者不能重置自己。

重置后 Host 只私下提示被重置的 Member：凭私有记忆与最近的团队沟通历史重新定位，仍不清楚的向队友发消息询问——直接派发新任务即可，无需重新同步上下文。

## `team_watch`

`team_watch` 是团队负责人（leader）对另一 Agent Member 的常驻观察点。只有该 Workspace 的指定 leader 能建立 watch：ledger 拒绝其他所有调用者——其他 Member、Human actor，以及监控自己——且目标必须是同一 Workspace 内 enabled 的 Agent Member。`start` 提交一个 durable watch，带采样节奏（`intervalMinutes`，1-240，默认 10）与停滞阈值（`stalledMinutes`，1-240，默认 5）；对同一目标重新 start 是原地替换而非叠加第二个，`stop` 取消 `watchRef` 指定的那一个。

watch 是 durable 的 ledger 状态（`team/member-watch-started` / `team/member-watch-stopped`，requestId 幂等），因此跨重启保留并继续采样。它存在期间，Host 按 leader 的节奏采样被监控的 Member，并在 leader 自己的 Channel 里投递一条 Team Assistant 通知——一条普通 Inbox Message——只在三种事件上触发：该 Member 的监督状态（`healthy`、`settling`、`stopped`）发生变化、某一状态持续超过停滞阈值、或它持有的 Task 集合变化。

watch 只在双方都是 enabled 的 Member 时存续：任一端被 suspend、archive 或 remove 时，watch 随那次 lifecycle 写入在自己的 projection 步骤里退役——是一次释放（release），不是第二条 durable operation。

leader 的 `list` 就是告知 watch 已消失的读取；被监控的 Member 恢复或复活不会让退役的 watch 回来——重新 watch 是 leader 自己的新调用。

每条通知报告监督所读的同一份证据——状态、presence、失败诊断、相对 route 窗口的上下文 token、跨整个 rollover 血统的已完成对话回合数，以及该 Member 正在运行的任务——所以「停止了五分钟」只到一次，而不是每趟 pass 一次。watch 在效果上是只读的：它绝不重置、打断或私信被监控的 Member，也不授予 leader 此前没有的权限。`status` 立即采样一个被监控的 Member；它报告的「状态时长」是最近一次采样所观察到的那个状态已持续多久，而不是 watch 建立了多久——刚迁移的状态只有在真正持续了那么久之后才会读成对应分钟数。`list` 列出 leader 持有的全部 watch。

## `team_rate`

`team_rate` 是指定 leader 的能力评分工具：`action=set` 为 Workspace 内一个 enabled 的 Agent Member 存入 1（最弱）到 10（最强）的整数评分及其理由；`action=clear` 将其恢复为未评分。ledger 拒绝非 leader 的所有调用，也拒绝 leader 给自己评分。

评分是 Member 上的一个 durable 字段（`capabilityScore`），Human 编辑与开启后的自动评估写的是同一字段，`team_view` 在每个 Member 行上携带它供任务分配参考。评分只是建议性 intent，不改变任何权限、路由或 Claim。

## `team_job`

`team_job` 代表 Member 在后台运行一条长命令，并在它等待的工作结束时由 Agent Team 把该 Member 拉回来。任何 enabled Member 都能为自己启动 job；job 按 Member 归属并设上限（每个 Member 少量并发，全 Team 有总量上限）。`start` 给出 name、program 与参数数组——不经过 shell，需要管道就显式传 `bash`。Host 直接 spawn 子进程，并向其环境注入 `AGENT_TEAM_JOB_ID`、一次性的 `AGENT_TEAM_JOB_TOKEN`，以及（外部 gateway 在服务时）`AGENT_TEAM_GATEWAY_URL`；工具结果返回 `jobRef` 并说明脚本能否回报。

脚本用 `node agent-team.mjs job message "<text>"`（或直接 POST `<gatewayUrl>/jobs/<jobRef>/message`，以 job token 作 bearer 认证）回报进度。每条回报都成为 owner Member 自己口吻的普通 Message，落在 owner 的 Channel 里——teammate 看得见，正文里的 `@mention` 也照常唤醒对应 Member；owner 不会被自己 job 的回报唤醒。进程退出时，Host 向 owner 的 Channel 发一条署名 Team Assistant 的完成通知（结果、时长、最后一条回报、有界输出尾部）并把 owner 拉起来，由它 `team_job action=status` 读取输出并继续工作。`cancel` 结束运行中的 job（先 SIGTERM 再 SIGKILL）并照常发通知；`list` 列出自己的 job 与剩余额度。

registry 按设计是 process-local 的：一个 job 一生的 durable 记录是它产生的 Messages，而非 ledger operation。Host 关停会杀掉活着的子进程且不发通知——团队不能丢的工作属于 Task，不属于 job。

## `no_more_remind`

`no_more_remind` 结束 Host 对调用 Member 所在 Workspace 的周期性 idle check-in。只有该 Workspace 的指定 leader 能调用，Host 拒绝其他 Member。leader 在检查完 memory、history notes、taskboard 与 task list 中未完成的 Task/card，以及来自 Member、Human 或外部 agent 的未回复/未处理消息与问题，并完成事件/事故复盘与正反面记录之后调用；Human 要求停止时也可调用。

该工具不改变任何 Team 事实，也不阻塞新工作：新消息、mention 与 Task 指派仍会正常唤醒 Member。抑制状态与 check-in 本身一样是进程内的。

## `team_assign_goal`

`team_assign_goal` 让 Workspace 的指定 leader 把一个长期目标指派给该 Workspace 的某个 Member。Host 通过 Harness goal service 在目标 Member 的 live Agent 上创建 goal；host-plane 的 goal-round driver 随后像普通 `/goal` session 一样跨轮次继续驱动该 Member。Human 在 Member 自己的 Session 里用 `/goal` 直接指派目标；本工具是 leader 委派通道——model-facing 的 `create_goal` 工具要求 top-level Agent 上有直接的 human turn。

只有指定 leader 能调用，目标必须是同一 Workspace 中已启用、有 live Session 的本地 Member；external Member、未加入该 Workspace 的 Member、没有 live Session 的 Member 都会被拒绝。已带有 phase 非 `complete` goal 的 Member 由 goal service 以 `GOAL_ALREADY_EXISTS` 拒绝。`maxGoalRounds` 可选，用于限定该 goal 的 driver 轮次上限。

该工具不改变任何 Team 事实：goal 是 Harness 域状态，落在 Member 自己的 Session log 上，绝非 ledger operation。结果给出 goal id、revision、phase 与 activation。

## `team_decide`

`team_decide` 为调用的 Member 回答一个决策问题，让它无需阻塞 Human 或 leader 即可继续。凡是真正属于该 Member 的快速判断都用它——下一步调用哪个工具、某条命令的结果是过还是不过、路由、命名，以及任何需要做选择或概率判断的内容。选择可枚举时传入封闭的 `options` 列表；自由作答则省略，并可附可选的 `context` 背景。结果是提案——`choice`、可选 `rationale` 与 0-1 的 `confidence`——由 Member 自己采纳并执行；该工具不向 Team 提交任何事实。

决策经部署级决策模型配置路由：先是 Member 在 Agent editor 中选取的配置，再是部署级默认配置；两者都未配置时经 Member 自身路由作答。配置内部，当某条路由在流层面失败、被截断或给出违反契约的回答时，按顺序的模型依次 fail over。同一配置也路由 Host 自身的跟踪判断——某次 dispatch 是否延续该 Member 的工作，以及 token-length-error 诊断——因此部署级决策模型不仅用于 Member 的工具调用，也用于平台判断。

## `context_rollover`

`context_rollover` 为调用的 Member 安排一次进入全新上下文的 rollover。Agent 传入私有 `handoff`（及可选 `relatedFiles`；传入 `checkpointRef` 则改为回返到已记录的 checkpoint）。`checkpointRef` 在工具与参数两级 description 上做了 copy hardening：普通续代与压力换窗必须省略，只有引用 `context_timeline` 结果中列为 restorable 的精确 ref 时才提供——绝不合成或猜测。工具只做校验并返回 `status: 'scheduled'`，同时结束当前 turn——工具体本身不做任何 lifecycle 或 Inbox 副作用。

Host 只在成功的 `tool/result` 持久落盘后才反应：等待所属 turn 结束并真正 idle，提交一个幂等的 `team/member-session-rolled-over` operation（Member actor、仅限自身，记录旧/新 Session id、成功的 handoff result sequence 和 trigger——绝不写入 handoff 正文），dispose 旧 Agent、归档旧 Session，再激活一个全新 Session，以 handoff 作为第一份 model-facing context。Member 身份、模型、私有记忆、skills、Claims 和 Attention 全部保留。不带 `checkpointRef` 时新 Session 不继承旧的事件/chunk 历史；带 ref 时以记录 checkpoint 的精确 completed-turn 前缀作 seed（标记 seeded，继承历史保持惰性）——ledger 绝不记录 handoff 正文。意图之后到达的非 Team 输入在新一代恰好投递一次；过期的 Team Inbox notices 被丢弃并从 ledger 重新派生。

失败或悬空的调用不会安排任何事，且已落盘的失败 result 会在 projection 中消费其配对的 open call——provider 在后续 retry 复用同一 call id 时折叠的是 retry 自己的新参数，绝不命中失败调用的旧参数。带 `checkpointRef` 的回返在 tool 时经过与换窗同一 resolver 的完整当前态 prevalidation：伪造、未 resolve、无法归属、不缩减、不可测量、超预算或被多个 active Claim 阻塞的 ref，会以 model-visible 的 error result 拒绝，而不是返回一个异步换窗必然失败的假 `scheduled`；可变 guard 集（jobs、route limits、lineage 增长）在 lifecycle commit seam 复查，因此通过 tool 时校验的 rollover 仍可能在 seam 失败并保持旧代可恢复——后续 turn 的显式 fresh rollover 会替换已消耗的 intent 并恢复该 Member。请求与新 Session 身份由该 Member 绑定的 Session 加 tool call id 稳定派生，因此结果落盘与换窗之间崩溃后重放会收敛到同一代。

Member 持有无法在切换中存活的 jobs 时 rollover 会被拒绝——任何 running/stopping job，以及任何已结束但输出从未上报的 job；拒绝文案点名这些 jobs 并要求先收集或停止。Host 重启落在 rollover 的 durable commit 与新 Session 激活之间时，会从上一 Session 的 durable intent 重建 handoff，而不是把该 Member 当作空白 Session 对待：即使新 Session 在崩溃前从未落盘，ledger 记录的上一 Session 也是 lineage 来源；重建是幂等的——自身日志已含 handoff 的一代不会再收到第二条。

## `context_checkpoint`

`context_checkpoint` 为调用的 Member 记录一个命名的当前上下文 checkpoint。与 `context_rollover` 一样，工具体不做 lifecycle 副作用：durable checkpoint 就是 Session projection 折叠的成功 `tool/call`+`tool/result` 对，返回的 ref 由 Member Session 身份加 tool call id 确定性派生，模型可以在结果存在前就引用它，跨代重复的 provider call id 也不会碰撞。checkpoint 在其所属 turn 结束时 resolve，模型把它作为一个完整工作单元的最后动作来记录；turn 结束后 Host 调度一条 quiet continuation message，让 Member 朝记录的锚点继续工作。投递跨重启恰好一次：projection 的 delivery record 是 durable 的，已送达 continuation 的 checkpoint 不会被重新调度。

## `context_timeline`

`context_timeline` 返回该 Member 跨当前 Session 与已归档祖先 lineage 的上下文代际有界结构视图：已记录的 checkpoints（各自锚定的已完成 turn、quiet continuation 是否已送达），以及 handoff、Team-boundary 和 compaction 边界——每个锚点附带其事实已进入该 Member 上下文的 Threads，仅从已送达的 Session 事实派生，绝不使用未读 ledger activity。fresh 的 `context_rollover`（不带 `checkpointRef`）从不需要先查 timeline；timeline 用于选定 checkpointRef 回返，或确认 fresh handoff 是更好路径。

Team 边界锚定在效果而非推送上：committed 的 `team_message`（start 的 Thread 从其结果持久化的 presentation meta 归属，reply 从其 call arguments 归属）、成功的 `team_claim` 变更、成功的 follow/unfollow 各锚定一个边界，label 按动作类别（`Team message`、`Team task claim change`、`Team attention change`）；typed rejection（`unread_required`、`stale_revision`）、失败调用、dm、读路径（`team_inbox`、`team_view`、`team_thread read`）从不产边界。 推送侧仅锚定每个 Thread 首次送达的通知——保留的「工作刚到手」锚点，label 标注该次送达首次引入的 Thread refs（`First arrival: …`），而非 notice 自身的泛化文案——同 Thread 的后续重发与纯提醒（recovery notice，以及该系统移除前记录的 progress-nudge 历史 notice）不产出任何边界。

Team 边界在「经该锚点保留的前缀仍停留在单一 Thread 内」（即恰好一个 Thread 的事实经该锚点进入 Member 上下文）且回返能把工作集缩到 handoff 预算之下时，才是可选择的默认 checkpoint；Thread 归属来自已送达通知正文、claim 变更经 ledger 解析的 Task overlay、以及 committed 消息调用的 ref，前缀跨多 Thread（或不含任何 Thread）的边界以 reason 说明。 该判定依据的是保留前缀，而非边界自身的贡献——这正是 `context_rollover` 在 seed 新一代之前复查的同一证明。 默认边界的 ref 带 Session 作用域，连续代际在同一事件 seq 锚定也不会碰撞。 仅结构信息——不含任何 transcript 正文。

渲染出的列表为每一行附一个短的稳定 `anchor` id（该行自身 ref 的摘要）：名称与价格相同的行仍可区分，而该 id 刻意不是 ref——只有 restorable 行上打印的 `checkpointRef` 才能交给 `context_rollover`。带 `checkpointRef` 的 `context_rollover` 调用会把 Member 回返到该 checkpoint 的精确 completed-turn 前缀：seed 是截至 checkpoint 的 `turn/end` 的 durable 前缀，构造上即平衡；子 Session 在 seed 来源处 parent，继承的 checkpoints 保持为惰性历史（子代不会触发继承的 intent）。回返在 `context_rollover` 工具 prevalidation 的相同条件下被拒绝——未 resolve、无法实质缩减工作集、超预算、或多个 active Claim（无法证明回退停留在单一 Thread 内）；每种拒绝情形下 fresh handoff 都是文档化的替代路径。上下文回返只是重读历史；它绝不声称回滚外部影响。

seed 成本按来源 Session 自身重放的测量定价——无法测量成本的来源不可选择（预算无法证明）；祖先锚点的 discarded 数值近似为当前代的全部 usage。当某一级祖先无法读取时，遍历在该处停止，结果携带 `incompleteFrom`（该祖先的 id 与失败原因）：历史完整到最后一个列出的来源，且可证明在此之外不存在——这是关于历史的事实，绝不是关于 Member 可用性的事实。

## `context_interrupt`

`context_interrupt` 管理 Member 的 durable 待续打断栈——保护未完成工作跨被打断时刻的语义索引。`action: 'record'` 把一个已 resolve 的 checkpoint 锚点连同简短 label 与有界 `incompleteState` 描述钉入栈中；完整工作状态留在 Member 自己的 Session 日志与私有记忆里，栈中条目只是回到它的续作指针。

记录沿用 `context_rollover` 引用锚点相同的 gate：锚点必须是当前 lineage timeline 列为已 resolve 的 checkpoint。同一 turn 内刚记录的 checkpoint 在 turn 结束时尚未 resolve——工具会拒绝该记录，并指示 Member 在下一个 turn 再登记打断。

栈为 LIFO，每个 Member 最多 8 个 pending 条目，一个锚点至多钉入一个条目：重复记录同一 checkpoint 会并入既有条目而非叠加，调用工具的 call id 即本次记录的幂等键。

`action: 'list'` 按新→旧返回栈，每条携带 Host 的实时判定：此刻引用其锚点执行 `context_rollover` 能否回返，不可回返时附上 timeline 给出的原因。`action: 'release'` 在不回返的情况下关闭一个条目。

Host 在消费锚点的 checkpoint-return 转换内部亲自把条目关闭为 `resumed`；Member 完成被打断工作的方式是回到它，绝不是编辑栈。当 Member 的栈非空时，completion liaison 会在收尾的 episode 之后推送一条私有的 resume-check 通知——该通知是 steer 级上下文，绝不是 ledger Message——使 pending 打断在每个完成边界浮现，供完成前分析使用。
