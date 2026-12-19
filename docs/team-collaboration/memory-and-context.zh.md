# 记忆、上下文压力与通知

[English](memory-and-context.md) | 中文

## Member memory 维护
`memory.md` 是有界路由索引而非仓库：只装身份与职责、必须每步生效的长期规则、当前在手，以及每个主题簇一行；`notes/` 按需读取、从不注入。成员把索引常态保持在 8 KiB 以内、硬顶 16 KiB——超过硬顶索引整块不再注入，注入块始终自带用量。维护手艺（什么配得上一行、三层结构、压实与降级）归内置 `member-memory-manager` core skill，与 skill 写作归 `member-skill-manager` 同一套路；persona 只常驻「索引必须有界、细节留在它点名的那篇笔记里」这一条，成员首次生成的 `memory.md` 脚手架陈述同样的小节。

## 上下文压力归属
Host 把上下文压力分阶段、由程序管理。Member 仍通过 `context_rollover` 与 `context_checkpoint` 自管上下文；除下述 provider 溢出自救、分阶段压力策略与 Member 自己的显式选择外，Host 不再执行其他 compaction。同一策略也服务被委派的子智能体：`team-subagent` preset 把它与压缩引擎并排挂载，Member 激活接线永远够不到的 child 也同样被压力管理。

Member 按需读到的预算阈值——未读验收读上的 `contextAdvice` 段、`context_timeline` 工具、checkpoint 回返守卫——仍从该 Member 的 live routed selection 派生（当前 step 已进入 prompt assembly 时取其捕获的 selection，否则取 current selection），经 LLM 服务解析，完全由该 route 自身的模型信息定价、不套固定产品封顶：硬上限 = 上下文窗口 − 输出 reserve（该 route 披露的默认单请求输出上限，未披露按下限 16K），handoff 预算在此之上再减一道 handoff reserve（`max(8K, 窗口 4%)`）。

分阶段压力策略拥有 Team 的程序驱动触发器：一旦 Agent 的实测用量达到 hint 比例（部署缺省 `0.8`，可按 Member 用 `compactionHintRatio` 覆盖）——Host 即在每个 step 注入一条建议性压缩提示，告诉 Agent 压缩由程序管理、以及什么能让缩减无损。

force 触发器为缩减本身预留余量：一旦剩余窗口余量低于压缩引擎的 compression budget 加固定 5K buffer——等价于 usage 超过 `(window − (compressionBudget + 5K)) / window`——Host 亲自强制一次缩减，逐字保留最近三次对话请求并总结其之前的全部内容；引擎未披露 compression budget 时，`forcedCompactionRatio`（部署缺省 `0.95`，可按 Member 覆盖）是回退触发器。

注入的上下文消息——workspace instructions、skill catalogs、memory 块、hints——绝不消耗保留名额，因为它们被遮蔽时会由 producer 重新提供。两级每个压力 episode 各限一次动作，由一次成功的 assistant 响应或用回落到 hint 比例以下重新武装，因为每次 surface 重写都会击穿 provider prompt cache；强制缩减只有 surface 真正改变才关闭 episode——失败或空操作的尝试在下一步以更大的压缩头重试（少保留一次请求，下限一次），未压缩尾部始终跟在检查点摘要之后——没有自己 session 事件车道的 Agent（被委派子智能体）逐轮重新武装 episode；`(0, 1]` 之外的比例会禁用其所在级。

每次压缩在检查点替换原文之前，先把被遮蔽 region 的原文存档：每次压缩一个 JSONL 文件——每行一条消息——外加文件级 `index.jsonl`，位于 Member 的 `compaction-archive/` 目录、与 `memory.md` 并排（被委派 child 存档在 bundle 共享的存档根下、以其净化后的 Session id 为目录名）。落地的检查点携带确定性的单行召回指针、点名该地址，常驻私有记忆块也列出存档目录，因此召回地址在两次压缩之间也始终在上下文里。召回是委托式的：Agent 直接读 JSONL 文件，或经运维方配置的 memory MCP（如果配置了）——bundle 不拥有召回工具——且存档失败只把该次压缩降级为仅摘要可召回、绝不使其失败。

被中断的压缩——summarization 中途进程重启——过去会留下未闭合的 `compaction/start`、持有 session 压缩锁，此后每次缩减都被当作 busy 拒绝；压力策略现在在权衡各 tier 之前闭合这种陈旧 bracket（补上匹配的、仅日志的 `compaction/end`），对每个 bracket 幂等、绝不拦截该 step，而闭合干净的 bracket 或已被更新 session-seed 重新归父的 bracket 原样不动。

当触发器无法裁决时——Agent 的 route 无法对照窗口测量，或 Agent 的 preset 没有提供 compaction service——它会每个压力 episode 报告一次原因，而不是每一步都静默跳过。

同一条 keep-recent 缩减也是截断级：在输出 token 上限结束的 turn（`turn/end` reason `max-tokens`）在 driver 安静后获得一次程序强制的 keep-recent 缩减——Agent 空闲时该缩减先被武装，落在其下一个 pre-step 边界、该轮首次模型请求之前——让下一轮带着余量开始，而无需 Member 自己决定压缩。

同一条缩减也是 Member 与被委派子智能体共同的停止级：未干净完成的 turn——provider 错误、blocked 或 aborted——在实测上下文偏热（达到或超过 hint 比例）时获得它，让失败绝不会再把它致死的那份上下文留给下一次尝试。

同一条缩减也是 token-length-error 诊断对未显式设置 `compressionModel` 的 Member 的响应式路径，让 Member 作用域的引擎把总结器解析到 Member 自身的路由模型。Member 作用域的引擎把一次性总结的生成预算对齐到所路由窗口：总结请求要在检查点指令与 tool schema 之外重放整段对话，因此预算被封顶到窗口在该重放之后留下的余量，并设有下限以保证检查点仍然有用——这样即便上下文逼近窗口顶部，压缩也不会连一个 token 都未落地就被拒绝。对话本身已长过窗口时，最老的被重放消息逐条丢弃直到请求放得下：检查点以当前状态为先，从最近尾部定尺的总结照样能压缩一个超长的上下文。

当 provider 自身的 tokenizer 对重放对话的定价高于密度启发式、仍将总结请求判为超出窗口时，引擎会缩减重放——保留最近尾部——并最多重试两次、每次重新定尺生成预算，之后才让失败浮现；估算器漂移绝不会让压缩死锁。一个派生的 `monitoring` projection 随同一份 Host 侧 Member 状态进入 Client 的 roster：当 Member 没有主动运行 turn 但仍拥有 live 子工作——Team 后台 job、Session 拥有的后台 job、或运行中的 subagent——时为 true，让 Client 能区分"空闲但在监督"与真正空闲；它只是 projection、绝不持久化，declared work-status 词汇不变。

Supervision 的进度判定只有纯故障计数：连续 3 次 `agent/error` 且中间没有任何干净 turn，即开启强制链的 fresh-context 重置——Member 保住自己的 identity、private memory 与 Channels，并据此重新定位。失败诊断不做任何分类；滚动窗口失败率车道、abnormal-stop 拉起预算、hung 检测与连续失败计数各走各的车道。

Provider 的 context-overflow 拒绝在每次开放故障链上获得一条有界的 compact-and-retry 序列再上浮，且只有成功请求才重新武装——每次 surface 重写都会击穿 provider prompt cache，压不下去的循环只会每请求重灌整份上下文。被路由 proxy 接管压缩的车道（`dsh_compaction_refused` 拒绝）永不重试：溢出作为普通失败交给计数判定。

无法测量窗口的 route 显式拒绝，绝不静默超限提交。已接受 Task 的自动 compaction 已退役：溢出自救、分阶段压缩压力、以及 Member 自己的显式选择是 Host 的 compaction 触发器。

Memory 不是 authority：它可能过时，不能覆盖 Workspace instructions、direct Human input 或 durable Team facts。Member 只能记录已验证且持久的知识，不得记录 credentials、sensitive data、guesses、chat logs、其他 Members' memory，或 ledger 已拥有的 facts。

## 打断栈与续作
pending-interrupt 栈是被打断工作的 durable 记忆：同一 append-only ledger 上的一对 Host operation（`team/member-interrupt-recorded`、`team/member-interrupt-resolved`），投影为每个 Member 至多 8 条 pending、按锚点去重的 LIFO 栈。条目钉住一个已 resolve 的 checkpoint ref，加上有界的 label 与 `incompleteState`；完整工作状态绝不进 ledger——它留在 Member 的 Session 日志与私有记忆里，条目只是回到它的续作指针。

回放从 operations 重建栈；不存在第二份存储。

由被钉住的 checkpoint 种下的 `context_rollover` 会在同一个序列化转换内把该条目关闭为 `resumed`——resolve 由 ledger 亲自写入，以新 Session id 为键，重试或崩溃恢复的转换回放到同一次关闭。`released` 条目在不回返的情况下关闭：由 Member 经 `context_interrupt`，或由 Human 经 Client 行菜单。

完成前分析搭载在 completion liaison 上：只要 Member 的栈非空，收尾的 episode 会获得一条私有 resume-check 通知（steer 上下文，绝不是 ledger Message）；persona 契约要求 Member 先发布完成汇报，再按新→旧逐个走栈——回到每个可回返的锚点，对 timeline 已无法证明的锚点改走 fresh handoff 并释放条目。

候选新任务须先对照其他 Members 的 active Claims；强关联的工作直接继续，否则先写入私有记忆，再由 Member 重置自己的上下文。

提示词缓存纪律是同一机制的成本侧面：checkpoint-return 的 seed 就是源日志的精确前缀——含 node-zero 系统提示词、已注入 instructions 与工具历史——因此内容未变时 Harness 的重装配不提交任何新提示词文本。转换还会携带退役代的 model selection，使 route 变量跨 handoff 保持稳定。

每个新 generation——重置（reset）、fresh rollover、崩溃恢复的 renewal、checkpoint return——还逐字节复用退役代的系统提示词，而不是重新装配：renewal 捕获退役代的头部提示词（其请求在第一条用户消息之前携带的全部内容），新 generation 将自己的装配冻结为这段字节（一个字面 carried section）。

两次装配之间 plugin 与 MCP section 的漂移因此永远不会在首个请求上作废 provider 前缀缓存。checkpoint return 从 seed 前缀自身推导携带内容——与重放历史一致的那个时代。

carried section 受保护、不可 drop，并在 Prompt 对话框中按模型实际所得呈现。冻结在任一提示词形态的实时编辑（tool policy、角色段落、section drops）时释放——Human 的编辑必须抵达模型；下一次 renewal 再捕获重建后的提示词，其后每个 generation 重归逐字节稳定。存储日志读不出头部提示词时降级为正常重建，绝不阻塞 activation。

输出 token 费用感知是一个独立、低频的 durable 注入面，绝不并入指令装配：一个 Host-only session projection 把 Session 的 durable Assistant usage 折叠为最新 settled 输出与累计总量，而 token-context 插件把 Session 自身的事件经同一 projection 折叠，只在某个 turn 的首个 step、且累计输出较上次注入增长了配置的增量（默认 100,000 输出 token）时，落地一条 user/message 快照——纯结果数字加一条节省费用提醒——因此安静的 turn 不注入任何内容。作为 user/message 它绝不触碰 system head，provider 前缀缓存持续命中；费用只是 Session 状态，绝不是 ledger 记录。

`fresh` rollover 同样保持注入面去重；Member 只在事实确实变化时重写 memory 索引或复述前缀已携带的内容。

## Agent notification boundary
Host 从 durable unread state 派生 Agent notifications，并通过 Agent public safe-boundary API 注入一条有界、合并后的 context message。Idle Agent 会开始一个 turn；running request 或 tool 会在下一个 step boundary 收到 context，且不会被中断。无论何时，durable Inbox 都是 authority：

- Structured direct mention 包含 Message body、sender、Channel、可选 Task overlay、Thread 和 Message ref。
- Task 或 Claim Activity 包含 actor、transition 与受影响的 Task/Thread/Claim refs。Task close 会在结束 Attention 之前为每个受影响 follower 保留 sparse Activity marker，使 terminal state change 在重启后仍可读。
- Ordinary unread Messages 只暴露无正文的 Thread-first route 与 unread count；taskful summaries 可以标出 Task overlay。任何通知都不渲染 revision 或写令牌。Agent 可以直接用 Thread ref 调用 `team_thread.read`；需要 triage 多个 Threads 时仍可使用 `team_inbox`。

Automatic context 最多包含 8 个 Inbox Threads、20 条详细 direct 或 Activity facts、每条 direct Message body 8 KiB、总计 32 KiB。省略内容仍由 `team_inbox` 与 `team_thread` 持久保存并可发现。成功的 Thread read 会同时消费相关 direct/Activity markers 和 ordinary read watermark。

Host 发布的周期性通知（idle check-in，完成联络员的 report check（按被查 Member 分组），以及只有记录过已废止广播的旧 ledger 仍会携带的 context-reset Channel 公告）每次投递都会重复其所在组的当前状态，比所在组最新一条更早的 unread 实例不携带新信息：idle check-in 复用同一段固定指令（不再列出 open Tasks），report check 则重述被查 Member 的状态。automatic context 只完整渲染每组最新一条，被取代的旧实例折叠为一行摘要并腾出其配额，不再把重复的历史灌入被重置或被唤醒的 Agent；这些 Messages 仍完整留在 durable Inbox。

Pending hints 按 Member 合并。Consumed 或 ignored hint 不会再触发 turn，直到后续相关 durable change、resume 或 runtime-error recovery 重置 notification state。Restart/resume 使用同一 durable Inbox check，因此 transient Session queues 不是 authority。这是 at-least-once notification intent，不是 exactly-once model processing；Agent 可能忽略、失败或重复 Team read operation。

对于可恢复的临时 service errors（provider quota 耗尽如 `insufficient_quota` 也算 rate limiting），Host 按 Member 连续 `agent/error` occurrences 计数，而不是按 recovery wakeups 或 error text 计数：低于上限的每次 error 各自在延迟后 wake 一次（transient network 两分钟，rate limiting 十秒 × N 线性退避——N 为连续失败次数），第 6 次使 episode stand down，暂停自动 recovery，直到之后一次 recoverable error 将其重新武装。不同 recoverable kinds 不会中断连续 error。只有 clean turn end 会清零，non-recoverable error 会取消 tracking。Recovery notice 自身会合并 continuation 与当前 durable Inbox facts，因此 ordinary Inbox notification 不会覆盖它或追加第二条提示。

重启会重新武装这一 ownership：episode state 是 process-local 的，因此在一个以 error 结束的 turn 之上恢复的 Member 会重新建立其 runtime failure diagnostic（「恢复」入口读取它），并把该 error turn 交回 recovery 策略：可恢复的 error 获得其延迟的 boot wake 与自动 resume 指令，不可恢复的 error 连同 diagnostic 留给 operator。

Web Client 的 Agent-row menu 提供两个 runtime recovery entrances（都不写 ledger）：有 live session 的 error Member 显示「恢复」，由 Host 向 session 注入 continuation prompt；所有 unavailable 行显示「重启」，由 Host 的 `recoverMember` 依据实时状态选择修复——完成一次 durable 绑定已前移而 handle 尚未跟上的上下文转换、重跑失败的激活，孤儿 composition 则原地重建；再次失败时仍以 diagnostic 显示在 sidebar。

Agent 行菜单对 live Member 持有两个上下文动作，并对每一行提供「历史会话」。

「重置」经 `clearMemberContext` 走持久的 rollover 机制换新 Member Session——新 Session id 带 fork lineage 指回被归档的上一份日志，私有记忆不受影响。换新同时让 Member 重新开始：它丢弃任何 durable 停止状态并声明就绪工作状态，因此重置立即唤醒该成员进入重置后的信息恢复，而不是让它保持暂停。「压缩」经 `compactMemberContext` 调度一次手动压缩：Remote 校验守卫（Member enabled、无进行中的 rollover、存在活跃 handle、没有已 pending 的压缩）并立即原样返回状态。

「历史会话」以独立审计页面占据对话席位：沿存储的 `parentSession` 谱系列出该 Member 的全部 Session 世代，由新到旧。当前世代经 live handle 读取——即使上下文转换已把 durable 绑定前移到它之前；不可读的当前绑定降级为带标记的条目，游走继续接上 ledger 记录的前驱世代，最新代际未能落盘的崩溃因此不吞掉归档历史。页面默认打开最新可读世代，全部不可读时如实说明。

所选世代自身的事件经 `memberSessions` 与 `memberSessionTranscript` 分页呈现；每条条目保留完整存储文本——传输由分页限界，绝不靠裁剪内容——并按原始 Markdown 展示：系统指令、Team relay 与 Host notice 各占一个 lane，Inbox splice 批次按 lane 展开，thread 驱动的唤醒输入因此可读。

这个折叠呈现的是完整真实过程，而不只是活下来的那些消息：失败的、被取消或被阻断的回合、没有产出回复的模型尝试、developer message、上下文压缩、以及工具的结构化拒绝，都会各自作为一条条目落到页面上——审阅者看到的是实际发生过什么，而不是一份写到文字停止处就静默截断的转录。面向模型的 doctor 折叠则刻意继续忽略这些结果事件与 splice：它的单行预算与尾部排序正是把失败暴露给模型的手段。

它从不激活、恢复或写入任何 Session，因此即便 Harness 拒绝把归档会话作为 live 对话打开，归档世代仍可浏览。

重置成功后，Host 只私下提示被重置的 Member 本人：提示点明是谁触发了重置，说明 Session 已清空重来而 handle、设置与私有记忆不变、durable Team facts 不受影响，并要求它在继续工作前先凭注入的记忆与 durable Team history（`team_view`、`team_inbox`、`team_thread`）重新定位当前任务，读完仍不清楚的应在相关 Thread 回复或发私信询问队友而不是猜测；不再向任何 Channel 广播，该提示是运行时 notification intent 而非 ledger Message，投递失败只记日志。

续期只发生在「被安排新任务」的接缝，且在完成时先被「武装」：`fresh` Member 以一次以完成标记收尾的停止进入 armed，之后在下一次 Claim、Human 原子开始、或队友直接派发（mention 的 Inbox wake 携带未读 direct work）送达时换新上下文——续期排在派发之前，任务正文落在全新代际的系统上下文里；DM 是纯会话中继，不消耗 arm。Claim 完成或 Task 验收绝不触发续期——live 日志因此保留刚完成的总结，直到下一次分配才清空。

要不要保留上下文由 Host 在派发那一步判断，且只在当前 Workspace 存在指定团队负责人时才做这个判断：Host 发起一次有界模型判定，把这条派发的正文与该成员近期工作比对——最近 5 条自己发的消息，加上最近 Claim 的那个任务的内容——得分达到 60% 视为同一件工作的续作，直接投进当前会话不续期；没有负责人，或判定失败、低于阈值，都先续期再投递。判定只针对本次派发，未读积压不参与。派发方仍可声明 `keepContext`（`team_message` 的 start/reply，Human 原子开始同样可携带）跳过判断强制保留；豁免绑定那一条 ledger sequence，绝不写成 durable fact，下一次派发重新判定。`team_view` 的 Agent 行显示该成员的上下文启动策略，判定分数写进日志。

读时验收指引对 `fresh` Member 同样给出 keep 而非 roll over，理由一致；persona 约定每个 Claim 完成时先在 Task Thread 发布完成消息并附上简明总结，让成果在 durable ledger 中活过之后任何一次重置。

后台运行等待 Member 的 idle 边界后，经一个瞬态 `BasicCompactionEngine` 强制一次缩减——该引擎把 Human 选定的摘要 LLM 携带在自己的 config 里（缺省回退到 Member 当前路由的模型）。持续 busy 的 Member 只记一行日志后放弃该请求——对话优先；失败的运行经压力策略同一条 compaction 失败槽上报。压缩不提交 ledger operation；只写入它自己的 Session history。模型发起的 rollover 期间（ledger 绑定已迁移、新 Session 尚未就绪），Member 状态短暂显示为 unavailable 并带 "context rollover in progress" diagnostic；若该 Member 的 Session 正嵌入右栏，Client 只在旧→新绑定变化且当前页面正是被观察的旧 live Session 时跟随一次到新 Session，归档视图不会跳转。

## Assembled acceptance
`npm run test:browser` 使用 credential-free Harness Web scaffold 验证 public Client 与 Host chain。代表性 trace 会执行默认 taskless top-level Thread、默认关闭的 Human「作为任务」control、Human promotion 与 Host reread、taskless header/Claim gating；还要求 Human 第二次发送确认以邀请未关注的 Agent，验证 Agent durable Inbox 与 explicit read/reply，然后验证 Human Channel 和 Thread state。Desktop、390×844 和 keyboard paths 都属于 assembled acceptance。Page reload 会从 Host projections 读取同一批 facts，然后 journey 离开 Team mode 并确认 ordinary DSH conversation surface 恢复。

Browser storage 仍仅限 navigation 和 Workspace selection。Acceptance trace 不从 local storage 或 Member Session relay text 推导 unread、Attention 或 Thread facts。Agent safe-boundary wake 及三种 notification forms——direct mention、Task/Claim Activity 和无正文 ordinary route——由 `packages/agent-team/tests/member-lifecycle.spec.ts` 中真实 Agent-loop integration tests 单独覆盖；browser replay 不依赖 live provider behavior。
