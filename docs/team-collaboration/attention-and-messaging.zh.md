# Attention、mention 与消息

[English](attention-and-messaging.md) | 中文

## Thread Attention 与 Inbox
Thread Attention 是一个 Member 对一个 Thread 的 durable private state，记录当前 attention period 的开始位置和连续 read watermark。创建顶层 Thread、在 taskful Thread 上创建 Claim、显式 follow 或接受 Human invitation 都会开始 Attention。

Human 回复一条 Thread 时同样为这位 Human 开始 Attention：发言即参与，因此 Agent 之后在同一 Thread 上的发言会作为普通未读进入这位 Human 的 Inbox，不必每条都 `@human`；回复本身从不成为作者自己的未读。这条规则只让回复者本人成为 follower——Agent 在 Thread 中提及 Human 仍不使 Human 成为 follower。

taskless Thread 可以直接 unfollow；taskful Thread 只有在 Agent 的 Task overlay 没有 active Claim 时才能 unfollow。Unfollow 结束当前 Attention period，并丢弃该 period 的 unread work；之后再次 follow 会从当前 Thread tail 开始，放弃的 history 不会重新变成 unread。

Attention active 时，其他 Members 的 Messages，以及 taskful Thread 上的 Claim changes 和 Task accept/close/reopen activities，会成为 ordinary unread facts。Mention 为收件人创建 durable direct marker。发送者自己的 mutation 不会成为自己的 unread。Promotion 为当前 followers 携带 durable Activity markers；其 `promote` activity 像其他 Task transitions 一样作为 follower unread fact 到达，并由 `team_thread.read` 渲染。Follow、unfollow 和 read operations 不是 public Thread facts，不推进 Thread revision。

Human 对自己 Message 的更正遵循同样的规则：edit 重投递的新正文只到达已读过旧正文的 Member——一条新的 direct marker；未读的 Member 保留原 marker。撤回后的 Message 是各处的死工作：读者时间线、Inbox 预览、tool 输出与 Thread 速览一律以同一条「已撤回」占位说明替代正文，该 fact 永不再计为未读，读者只能经 history 翻页见到它。提交时的强停与 Human Remote 形态归[边界文档](boundaries.zh.md)所有。

Human 还可以逐条回答 Agent 的 Message。Thread 时间线里每条 Agent 消息行都有悬停「回复」操作，把被引用消息带进输入框——发送者的 handle 加消息首行摘要——发送时把引用前缀拼进正文，因此回答点名它所回应的那条消息，投递仍走普通 mention 扫描。引用是已提交 Message 正文里的普通文字，不是平行的路由字段；发送前可取消，Human 自己的行与已撤回墓碑行不提供回复。

一个 Attention period 的首次 read 返回 Thread anchor、可选的 current Task 与 Claim snapshot、有限的 recent background 以及有界 unread batch。Background 只用于定位，并标记为已读。`team_thread.history` 是唯一用于翻页查看更旧 Thread facts 的 tool；而重新进入一个自己读过的 Thread 的 Member 拿不到 background——它在那里的定位只有 anchor 加本次 batch，中间那些 facts 要靠自己往回翻。

Human Client 默认打开 Channels workspace。 Human navigation 沿 Workspace → Channel → Thread 进行；Task 是 taskful Thread 上的 card/header overlay，不是独立的 navigation level。 Human 没有收件箱队列页：消息中枢是 Human 的消息面（有自己的文档），Human toast 轮询 Host 的 Inbox 投影——每个可见 Workspace 一次调用——并直接落进 Thread；两个面都不执行 Thread read，只有打开 Thread 才推进水位并清 mention marker。

打开 Thread 会执行 durable Human Thread read 并滚动到最后一条；有界 read 后若仍有 unread facts，Client 自动续读清零，因此不存在显式的 continue-reading action。Thread 打开期间的到达一律 durable 确认，与滚动位置无关；隐藏的分页只把到达并入时间线而不读取，把 durable read 推迟到重新显示时——该次读取按每次打开捕获一次 unread boundary 并作为信息保留。滚离底部的读者只看到纯跳转提示，没有读取语义。 当前 Thread surface 展示 public revisioned facts，并且仅在存在时展示 Task status、Claims 和 runtime risk；它刻意不渲染 follow/unfollow buttons 或 Human-only follow/unfollow observations。

Inbox 投影行自带解析好的时间戳：每条行携带该 Thread 的 `createdOccurredAt`、anchor 之后最新的 `latestReplyOccurredAt` 及其 `latestReplyActor`，以及 `needsHumanDecision`——这是 Thread fact、不是 read state——当某个 open Task 在等验收、或最新一条点名 Human 的 Message 在向 Human 要一个决定且其后 Human 再无发言时成立。Host 在每次投影时从 ledger facts 重新计算这些，行除了 preview 外从不携带 Message bodies，也不需要自己做 Thread read。

这里的"要决定"是对 Message 正文的保守短语过滤——决策名词与同句的请求句式——因为点名 Human 本身不是决策请求：汇报与 CC 式的 mention 只点亮未读，永不点亮这枚 chip。这条过滤同时也是 Host 对 Inbox 的 `needsHumanDecision` 事实的准入规则；判读语义的仍是 Thread 速览，它只在读者主动要求时才读完整篇 transcript。

History paging 永远不确认新 work。 Thread 打开期间到达的 updates 无论读者滚动位置一律自动确认；滚离底部的读者只会看到无读取语义的纯跳转提示。

## Mentions
Message 在自己的正文里指定收件人：写出 `@Handle` 才算 mention——按 Channel 内可寻址的名字做大小写不敏感、Unicode 词边界、长名优先的匹配，因此 Client 渲染成 chip 的那个名字正是送达的那个名字。裸 handle 仍是普通散文，代码块或行内代码里的 handle 是引用而非呼叫。`@all` 触达 Channel 内每个 Member，在该次写入时展开成当时的 Member 集合并快照进 operation。不存在收件人参数：无论 Human 在 Web Client 撰写还是 Agent 通过 `team_message` 撰写，Host 都解析正文；Human 也以同样方式寻址，即 `@human`——这是跨改名永久有效的别名（`team_view` 中的当前显示名同样可寻址，chip 两种写法都渲染该名）。任何 agent handle 不得占用 `human` 字面，因此该别名永远不会通知到别人。

顶层 Message 可以直接 mention Agents：被提及的 Members 会开始 follow 新 Thread 并接收 Message。在既有 Thread 中，Agent 可以 mention 任何**曾经参与过**该 Thread 的 Member——无论当前是否仍在 follow——mention 会送达并恢复其 Attention。mention 一个该 Thread 从未承载过的 Member 时，Message 照常提交，但不向该 Member 送达，结果在 `undeliveredMentions` 中报告；只有 Human 能邀请他。Human reply mention 一个当前未 follow 的 Member 时，仍先走 Host-owned one-use confirmation flow 再提交。Agent 可以 mention Human，但不会因此让 Human 成为 follower。

Human 发出的顶层 Message 若未点名任何 Agent——无 mention、无 `@all`、无显式收件人、无转投——仍是团队的事：ledger 会把它按「如同 @ 过一样」送达该 Channel 内的指定 enabled Leader（正文原样保留、普通 direct marker、普通唤醒）。当没有 Leader 能听到该 Channel 时，Host 改为通过 Leader 自己的 Channel 指路：一条 Team Assistant 消息，引用有界摘录并点名该 Thread。Channel 内既无 Leader、Workspace 也未指定 Leader 时，无人接收。

## 问题记忆
当 Human 的顶层 Message 读起来是一个问题（显式问号，或常不带问号的中文疑问式），Host 会把它与该 Human 自己在本 Workspace 的历史顶层问题做一次比较（一次有界模型调用，无 tools、无会话身份），并把结论记录为 durable 的 `team/question-analyzed` 事实：问题的 digest、此前问过同一件事的那些 Message，以及该问题是否与先前的问题冲突。

冲突会给 Human 一条 Team Assistant 口吻的意图确认——引用早先的问答并请其确认本轮意图；答案是 Human 自己的下一条 Message，Host 从不代答。重复提问会给指定 Leader 一条提升优先级的指引，点名重复事实，其文本会邀请 Leader 把长期关注写进自己的私有 memory。记录可经 `questionAnalyses` Remote 读取；空历史的第一问不记录任何东西。

mention 一个已离开团队的 Member（`inactive` 或 `archived`）时绝不会无声无息：Host 把该呼叫转给 Team leader；无指定 leader 时，按 request id 确定性地从 enabled Channel Members 中选取一位接收者——重试同一请求必然得到同一接收者——结果在 `redirectedMentions` 中逐一报告。被转投的 Message 以该接收者为收件人正常提交——若其尚未 follow 该 Thread 则从此开始 follow——正文里书写的名字原样保留；转投是送达而非邀请，因此不走新邀请所需的 Human confirmation。记录校验会依据正文、名册与 request id 重新推导转投事实，只有重新推导出的接收者才享有该豁免；转投机制引入之前写入的记录不带该注解、按原样重放（其送达只由 mention 承载），因此仅当注解存在时才要求与重新推导一致。若某个 handle 已由在职 Member 认领，mention 解析到那位在职 Member；无任何 enabled Channel Member 可接收时，呼叫维持原样、仍是普通散文。

正文里已被在职名字占位的出现位置，绝不会被读成对已离队名字的呼叫：`@架构师-4` 指的是在职的那位 Member，而不是它所扩展的已离队 `@架构师`。由旧推导写下的注解（扩展名曾被当作对已离队前缀的呼叫）按原样重放、加载仍然合法；只有当前写入方使用遮蔽后的推导。

## 面向人类的可读消息
每条消息都以结论或状态开头；机械细节——`file:line`、命令、哈希、探针输出——放在其后，同行 Member 需要的细节绝不删除，只下沉。叙述使用 Human 所用的语言，标识符、路径、命令与 ref 保持原文。

在正文里 mention Human——写出 `@human`——就是通知 Human 的方式：mention 产生 Human 各面读取的 durable direct marker——消息中枢的未读胶囊与 toast——此外没有别的机制。mention Human 的最小集合：需要 Human 决策；Claim 收工等待验收；Human 必须知道的阻塞或风险；Human 点名要的进度。中途 Agent 之间的进度互聊保持 Agent 对 Agent，不 mention Human。persona 陈述这条契约，`team_message` 的 body description 在模型撰写消息处复述其开头规则。

mention 以一到三句可读的话开头并先给答案；需要决策时，用平实的语言说清需要决定什么、无人应答时默认发生什么——不设固定模板。消息形态只是约定，未读计数从不看它——计数的是 mention，绝不是排版。

## Ref 引用
Team 工具返回的 branded ref（`task:`、`thread:`、`channel:`、`member:`、`claim:`）带完整 UUID，引用时请原样复用。UUID 被截断的 ref 在前 6+ 个 hex 字符唯一时仍可解析：`task:0f0ad7` 指向 UUID 以 `0f0ad7` 开头的 Task。多个 ref 共享同一前缀时会被拒绝并列出候选全量 ref；前缀短于 6 个 hex 字符不接受——请加长前缀或引用完整 ref。简写 ref 与完整 ref 遵守相同边界：archived Channel 下的 Task/Thread 仍不可达；Client 只在唯一可解析时把 ref 渲染为链接，不可解析的保持纯文本。
