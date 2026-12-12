# Typed Remote 与 Client 边界

[English](client-and-remote.md) | 中文

## Typed Remote
Remote methods 通过 Team service 的 `@Remote` annotations 声明。`scripts/generate-typert.mjs` 使用 Harness `WorkspaceAnalyzer` 和 `FaceModelEmitter`，在 `packages/agent-team/lib/` 下生成 Host 和 Client artifacts。

稳定流程如下：

```text
Host face declaration
        │ generate:typert
        ▼
Typert Host artifact + Remote client artifact
        │ ctx.remote.$mount(...)
        ▼
Client remote service
```

`InvocationDescriptor` 是 local reflection metadata，不是 wire message。Wire request 和 response fields 保持为显式 typed values。修改 Remote 时更新 declaration 和 tests，重新生成，然后运行 typecheck/build；不要手工编辑 artifact。

## Client plugin 和 slot composition
Team browser plugin 是 external Client plugin。Shipped Shell 继续拥有 outer layout。Team mode 站立期间，Team 增加一个 additive footer action，并动态 shadow 两个 seats：

```text
sidebar.footer.action       additive Team entry
sidebar.workspaces          Team shadow, priority -100
sidebar.settings            Team shadow, priority -100
```

Frame 的 `main` conversation seat 在任何 Team 状态下都保持 shipped —— Human 当前 session，或选中 Member 时的嵌入式 session —— Team 页面从不占据中央；`rightbar` 也始终归 shipped Sidebar，Team 从不 shadow 它。Team 页面经 Sidebar 公开的两段式路径成为其 tab 类型：一段向 `ctx.sidebarRightTabs` 注册 definition，二段把 body 注册进 keyed seat `sidebar.right.pane.tab`，key 就是 definition 自己的 `id`。

Channel 与 Thread 是按地址寻址的 resource（`dsh-resource://team/...`）：整个地址就是 tab 的 content identity，因此同一 Channel 重复打开是 reveal 已有 tab，不同 Channel 则是各自独立的 tab，靠 Sidebar 自身的拆分与浮动机制并览。Tasks、Topics 与 Message Center 是无参数 page type，每 pane 去重；session-history 以品牌化 Member id 作为 page params。Topics 使用独立的 `team-topics` kind，与 Message Center 中表示 Thread 讨论的 `topics` 视图区分。

因为 shipped Sidebar 在 Team mode 同样拥有右栏，它的 file/resource tabs——以及中央对话里每个点开它们的链接——在 Team 模式与模式外行为完全一致。Team 的每个入口都先写 navigation snapshot（它记住 Team mode 重开的页面），再打开或 reveal 该 face 对应的 tab；列展开由 Sidebar 的 navigation face 在同一步完成。没有挂载 Session surface 时命令会 throw，landing 静默吞下：durable face 照常移动，之后的 Team-mode 进入会重放它。

Browser activation 顺序是：

```text
Client plugin apply
  → ctx.remote.$mount(agentTeamRemote)
  → ctx.inject(['remote.agentTeam'], ...)
  → register Team footer and mode shadows
```

`dsh.client.inject` 描述 client module graph；它不保证 apply order、service readiness 或 slot declaration order。如果 declaration 可能稍后出现，使用 `ctx.slots.inject()`，让 registration 跟随 declaration lifetime，并随 owning fiber disposal。

Slot parent 的 `children` declaration 同时是 render site 和 render authority。两个存活的 parent entries 不能声明同一个 child slot。特别是 Team 的 `sidebar.workspaces` shadow 不得重新声明 shipped `sidebar.workspaces.directoryFlow`；即使 Team entry priority 更高，Harness SlotCore 也会拒绝这个 duplicate。不要复制 private WorkspaceBrowser、ConversationRoot、Shell 或 private CSS 来规避它。

Team feature 需要现有 Harness capability 时，使用 public service 或 package export。对于 directory selection，先检查 `ctx.workspaces.pickDirectory()` 和 `host.pickDirectory` path，再考虑 Team-specific picker。如果 public contract 无法表达目标 composition，记录这个 limitation，选择 Team-owned plugin 或新设计，不要静默依赖 private implementation details。

## Client data 和 presentation boundary
`packages/client-agent-team/src/client/` 下的 components 不接触 `ctx`、operation ledger 或 Host classes。Data 与 callbacks 通过 Client slot contract 进入，包括 owner props、runtime props、declared store 或 inject face。Presentation layer 消费 Host projections 和本地 navigation state，不自行发明 durable facts。

UI work 的边界如下：

- Human navigation 从 Channels 开始，沿 Workspace → Channel → Thread；真实 Task 是其 Thread 上的 card/header overlay。 Channel composer 默认创建 taskless Thread，并提供默认关闭的「作为任务」控件以原子创建 Task。 taskless Thread 保留 normal read/reply/follow behavior 并进入 Inbox 投影，但在 promotion 前隐藏 Task status、Claims 和 Task-resolution controls。 Promotion 是 durable、non-optimistic 的 Host mutation；成功后 Client 重新读取 Thread 和 supplemental projections，而不是本地合成 Task。

  `messageCenter` 可携带可选的品牌化 `memberId`，读取 Human 专属、只读的所选 Agent 归档。它固定 messages 视图与 incoming 方向，只接受 enabled 且参与当前 Workspace 的目标；即使相关 Channel 后来归档，目标的历史投递仍可读取。搜索、Channel／时间筛选、sequence cursor 与页大小沿用普通中枢的 typed request。Client 从 Agent 行菜单取得 `memberId`，不渲染方向控件与行内回复；打开 Thread 行时把所选 Message 的 sequence 作为 `focusSequence`。私信没有 Thread，因此没有定位操作。时间线／发送者呈现归[消息中枢](../frontend-design/message-center.zh.md#所选-agent-消息归档)所有。

  Agent 的创建与编辑对话框携带 handle、description、model 和任务启动上下文块——continue/fresh 策略选择器加一个上下文窗口覆盖输入。该块与 model 走同一套 absent-clears 语义：fresh 策略与解析成功的窗口仅在设置时随请求发送，空输入读作「跟随模型路由窗口」，解析失败的输入渲染本地 alert 并禁用提交。编辑器按「对话框已提交画像与行快照中较新者」回传 `prompt`，纯展示事实编辑因此绝不会因缺省清掉段落，与 `capabilities` 同一模式。

  Prompt 对话框是该段落的唯一编辑器：每次打开都重新读取专用的 `memberPromptView` Remote——存储画像加 handle、description、state——渲染一个带实时 UTF-8 字节计数器的 textarea（镜像 Host 的 8192 字节上限），并提交一次 echo 齐全的 member update，把段落合并进读到的画像——`droppedSections` 与 `autoPrune` 得以保留，存储的 model/capabilities/context 覆盖也随行回传（缺席即清除）。非启用状态的 Member 只读渲染；创建表单的段落仅本地暂存，直到 member-added commit。

  Member 有活动 Session 时，同一份 view 还携带它装配出的 section 清单：每个 section 一行，带字节大小、滚动用量窗口内的映射工具调用数与一个保留勾选——live section 显示为勾选，取消勾选即把名字移入请求的 `droppedSections`。受保护行（persona 槽位与段落 section）以勾选禁用态渲染，残留的已失效名以未勾选可操作态渲染、重新勾选即清除（之后勾选转为禁用）。

  纯散文行带"无自动信号"标记，零调用的工具映射行带「长期未用」标记；每次切换都是本地状态，合并进同一次非乐观保存；没有活动 Session 的 Member 完全不渲染 section 清单。

  对话框同时承载 auto-prune 面：两个开关——任务启动时自动检查未用段落与自动执行（不再确认）——随同一次合并保存走 absent-clears 回传；Host 的 `pruneCandidates` 非空时渲染一个带边框的确认面板，两个动作——移除候选，或移除并同时打开两个开关——都走同一条 echo 齐全的 payload，把候选并入 drops。`usagePartial` 读取时渲染「计数可能偏少」提示。

  对话框的每次提交都会先重读存储的 drop 清单，并以本对话框打开时的读取为基准做差量合并：Human 重新勾选的名字保持恢复，新取消勾选的名字保持移除，打开后才发生的 sweep 保持移除——因此在 full-auto sweep 期间一直打开的对话框绝不会恢复 Host 已移除的段落。

  对话框还提供一次 propose-only 的 LLM 策划：Human 输入自由文本的策划要求，Host 沿成员的有效路由、经由与 compaction summarizer 相同的进程内完成接缝，基于成员的实时装配、私有技能目录、身份与这些要求构造一次有界调用——可取消，硬性限时六十秒，结果在提案旁以 `modelUsed` 给出确切路由。

  解析出的提案——建议移除的段落名、现有目录子集内的技能白名单、自定义角色段落草稿——只回填表单：Human 审阅、编辑后经同一次合并保存提交，失败的调用在对话框内渲染错误，绝不阻塞手动编辑。创建表单不提供策划入口，因为其输入需要暂存表单不具备的实时成员范围。策划输入在设计上可被注入——段落文本与策划要求按原文进入提示词，只做截断不做清洗——因此防护在于 propose-only 解析、对同一实时快照的重新校验，以及每次提交本就要求的人工审阅。

  Thread 页把同样的 propose-only 形态放宽到另一类调用：`summarizeThread` 经 ledger 读取有界的 Thread history，经由同一 `ctx.llm.stream` 接缝、按团队自身配置的路由构造一次调用——可取消，硬性限时六十秒，结果报告 `modelUsed` 与所读取的 revision——返回通俗速览：一段 summary、若干 keyPoints，以及当 Thread 在等 Human 时，Host 判定出的 decisionQuestion 与 Messages 里真实出现过的 options。这次调用是读者发起的、永不是页面发起的：打开 Thread 不花任何代价，买到速览的是席位自己那个「生成速览」按钮。

  该路由是纯读取侧的团队偏好，绝不写任何 Member fact：本 Workspace 内已启用的指定 leader 的钉选模型优先（leader 未钉选即等于持有 Host 默认，就按 Host 默认跑）；没有指定 leader 时，取第一个钉选了模型的启用成员来解释；全员都没钉选才落回 Host 默认路由。这个请求按构造与装配隔离：接缝只收到速览指令与有界 transcript，不带 tools、skills、MCP、memory 或成员身份。

  速览本身不提交任何内容，也不维护并行 authority：读者的答复——无论选一个 option 还是写自己的意见——都走普通的 durable `reply` 路径落地为 Message；调用失败把面板降级为重试，绝不影响 timeline。

  速览是留在浏览器里的呈现记忆，不是 Team fact：`localStorage` 按 Thread revision 每条存一份，刷新后同一 Thread 状态直接由存储作答、不再付第二次模型调用，只有 revision 真的前进了才强制重读；「重新生成」清掉该 Thread 的存储条目再问一次。

全局 Topic 页不带 Workspace selector，读取 `topics` 与 `topicBroadcasts`，并订阅 `topics` change scope。目录与广播请求使用各自的 request ticket，过期响应不能覆盖较新的筛选或分页结果。广播正文在 `<pre>` 中按转义纯文本渲染，绝不作为 HTML，也不自动链接 Markdown。撤销复用 shipped Modal 的确认、Escape、focus trap 与焦点恢复；它不做乐观更新，只在 Host 提交成功后重读目录。

  Human Client 以两种 Human 面形态消费 Host 的 Inbox 投影——频道页的「threadRef → 未读」映射（每次刷新对每个可见 Workspace 发一次 Inbox 调用重建），以及轮询同一切片、宣告 direct 到达的 toast；投影解析好的行时间戳与 `needsHumanDecision` 事实归 [Attention 文档](../team-collaboration/attention-and-messaging.zh.md)所有。Client 绝不维护并行 Inbox authority，两个人类面都不确认任何内容；Agent 的 Inbox 仍是 Host 自己的，经 `team_inbox` 读取。

  Thread reads 使用 Host projections（`readThread`、`threadHistory`）和 Host mutations（replies、promotion、Task actions）。 当前 Thread UI 不提供 Attention controls 或 observations；其 Host Remote methods 留给后续自有 UI。 Human 的新消息横幅挂在 frame 的 `shell.overlay` 座位，两种模式下都保持挂载：它监视与频道页未读映射同一份 durable Inbox 投影，每条发给 Human 的 direct 到达都会滑出一条停留十秒的横幅，其操作进入 Team 模式并打开对应 Thread；首次看到积压的那轮只初始化游标，挂载前就已未读的内容不会触发横幅。Agent 编辑器的模型字段新增有序备用路由选择器（添加、排序、移除；清空列表即清除该 pin），Prompt 对话框会原样回显存储列表，其 commit 不会把它清掉。

Browser 会持久化 Team navigation mode、Workspace selection、最近选中的 Channel 或 Thread 以及任务、主题、消息中枢三张列表页的位置（回到 Team 时恢复位置），但不持久化 unread、Attention 与「有什么在等 Human」。哪些 tab 开着、各在哪个 pane、如何分栏，是 shipped Sidebar 自己的 per-Session 持久化——Team 不再保存任何平行的布局 store。

进入 Team mode（以及以 Team mode 完成的启动恢复）会重落 snapshot 所指的最后 face——以 reveal 方式，Sidebar 已持久化该 tab 时只呈现一次；Member 会话仍在时还包括嵌入式 Member 对话（runtime-only 记忆：Member 已续期或移除时不再重开）。离开 Team mode 不回收任何东西：Sidebar 的 tab 是 per-Session 状态，不是 Team chrome。session-history 页的 返回 会关闭自己的 tab——不同于 Thread 的 Back 落回其来源列表或 Channel，它下面没有任何 Team 页面。

聚焦某个 Member（Agent 卡片，或时间线里的成员座席）只切换会话座席，不移动右栏本身：shipped Sidebar 每个 Session 持有一份布局，且新的 Member surface 以收起状态起步，所以这次切换曾会把 Human 摊开的右栏收掉。客户端在切换前记下右栏的摊开状态，等到达 surface 的 commit 落地后再恢复（等几帧，未 adopt 完 store 的座位会重试）——摊开的右栏保持摊开、里面换成该 Member 对话自己的 tab，收着的右栏保持收起；跟随聚焦的只有内容。

当在屏 Session 本身移动时——Human 在左侧栏点进另一个 Session，或某个 Member 的 Session 占据中央——Human 正在读的 Team tab 会随行：一个仅运行时的 carry 捕获离开 Session 的六个 Team tab（Channel、Thread、Tasks、Topics、消息中心、session history）连同其 opener params，并在到达 Session 的 surface 上重新打开，每帧一个，未 adopt 的 store 会重试。

carry 只在 Team mode 激活且离开列处于摊开状态时运行——摊开状态在 Session 在屏期间持续重新采样，所以后来的收起仍会停下它。到达 Session 已经持有的 tab（同一身份、同一 params）绝不重复，Human 在本次运行中于到达 Session 上关掉的 tab 也不会复活；没有 Member id 的 session-history 页被跳过，因为它只会渲染欢迎面。carry 是仅运行时的：页面刷新后每个 Session 自己的 surface 从 Sidebar 自身的持久化恢复，这一 pass 重新开始。

  Agent Inbox 仍由 Host 持有，并通过 `team_inbox` 提供。
- Sidebar row order（Channels/Agents）是每个 browser 的 Human presentation preference，保存在 `localStorage`，加载时折叠到 Remote default order 上（保留的 refs 保持顺序，移除的 refs 丢弃，新的 refs 追加）；它从不成为 ledger fact。Whole-row native drag 复用 Harness list interaction model，并且是 Team-owned rows 唯一的重排控件。
- 嵌入的 Team Member Session 使用未修改的 shipped composer：Team 不注册任何成员会话的 composer 表面——不接管 seat、无 trigger sources、无 dock 提示条。rc.1 把 trigger-menu overlay 移进了 `conversation.composer.bar` 的 children（接管者会一并继承渲染义务并使 overlay 悬空），且 Team 自有的命令/成员引用入口相对 shipped 词汇表不再有不可替代的价值，因此一并移除。普通会话与成员会话共享同一 composer 与词汇表。
- 有对应能力时复用 public Harness primitives 和 `--dsw-*` theme tokens。
- CSS 保持在 CSS Modules 中；不要 import private Harness CSS。
- Runtime presence 必须与 Claim 和 Task state 分离。
- Task resolution controls 会修改 Task 和 Claim。Closed Task 对 replies 和 new Attention 是 terminal；reopen 会恢复 open Task，但不会恢复此前的 Attention。
- Message、Activity、Claim 和 Task 的 presentation 要保持区分且用户可读；不要暴露 opaque refs 或 internal enums。
- Durable mutations 不做 optimistic update；失败时保留 input，并渲染下一份 Host projection。
- 保持 Team mode enter/leave、refresh recovery、slot restoration 和 narrow layout behavior。

UI redesign 已完成。需要理解当时的取舍时，查 [`.scratch/archive/2026-08/ui-redesign/`](../../.scratch/archive/2026-08/ui-redesign/)；它是历史设计背景，不是当前实现权威。UI 改动的当前验收规则见 [`development/README.zh.md`](../development/README.zh.md)。

## 在案限制

- 中央对话栏无法由 plugin 拆分：`AppFrame` 每帧只渲染一个 `main` entry，conversation 面板是 ui-conversation 私有且绑定 slot Session 作用域——同时并览多个标准 Session 需要 Harness 侧的未来能力，而不是 Team 代码。
- Sidebar 的拆分预算（docked panes 加浮动面板）与空间规则是 shipped policy，Team 不扩宽。
- Team 页面是 Workspace 级事实，渲染在 per-Session 的 Sidebar tab 里：切换在屏 Session 时，tab 集合按 Sidebar 自身的 retained-session 规则走；仅运行时的 Team-tab carry 会在到达 surface 上重开离开 Session 的 Team 页面，但跨页面刷新不携带任何东西。
