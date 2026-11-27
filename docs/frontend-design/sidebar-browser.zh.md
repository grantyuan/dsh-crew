# 侧栏工作区浏览器

[English](sidebar-browser.md) | 中文

工作区是单行选择器，不是列表。其下的「频道」「Agents」只属于当前这一个 Workspace；收成一个触发器后，侧栏读作「你在 X ＋ 这是 X 的内容」，并把一个低频切换占据的行数还给下面的列表。

折叠不丢信息——工作区行本就不带未读标记，侧栏也不再有任何跨 Workspace 未读汇总：选择器上方的三张全局卡片（任务、主题、消息中枢）是目的地而不是计数器，等待的工作在它所在的地方读——频道流的未读胶囊与消息中枢的行；点名 Human 的 Message 则经侧栏之外的 toast 送达。

没有 Workspace 可写时——名册为空，或选择已不在名册里——浏览器就在选择器自己的座位上说明这件事，而不是画一个死掉的字段。

触发器沿用创建表单里单选字段的带框形态（`.workspaceTrigger`，12px 圆角、34px 行高、`aria-haspopup="menu"` 加 `aria-expanded`），使这行「你在哪」不被读成频道列表的第一项；它常驻 business 色文件夹图标（因为它始终在展示一个选择），以自身文本写出所选 Workspace、完整路径挂 `title`，点击打开公共 `Menu` 并勾选当前项。

可访问名同时说出这是什么字段、它正显示哪个 Workspace（`工作区，Alpha`）——看不见这个字段的读者否则拿不到这个值。

选择器旁的信息按钮为当前 Workspace 打开第二个公共 `Menu`。只读行依次展示标题、规范 Workspace ID、绝对路径、全部 Session ID 与创建/更新时间；空值写「无」而不是消失。按钮的可访问名点明 Workspace，支持键盘打开与 Esc，绝不携带 `aria-current="page"`，也不改变选择。

既然这个菜单已是切换 Workspace 的唯一路径，它打开即取焦：portal 出去的列表要下一帧才落位，所以由选择器在列表上屏后把焦点放到打开的那一行；`autoFocus` 仍留给原语去管它自己的那份职责——以「当前聚焦行」为基准的方向键移动，以及 Esc 把焦点交回触发钮。

Workspace 概览是当前页时它携带 `aria-current='page'`，与原先被选中的那一行一致，并取共享 hover 底色作为标记：字段自己的那层底色就是它的常态，所以底色才是「当前页」的记号。

骨架：「频道」「Agents」两个常驻分区共用原生 button 折叠头（`TeamSidebarSection`，`aria-expanded`，默认展开），同处一个滚动容器，分区头右侧只放新增按钮。折叠状态是本浏览器偏好，不是 Team fact：两个面板均按工作区分键，经 `sidebar-sections.ts` 写 localStorage（`dsh.agent-team.sidebar-sections`），刷新与重挂载后保持，不进 ledger；工作区选择器是字段而非分区，自身不存折叠偏好。

刻意保持安静：折叠头无 hover 底色，仅 chevron 变色反馈；不展示分区计数。行形态：频道行保留 `#` 标识；Agent 行复用头像语言并叠加 presence 角标。行内元数据（成员计数、presence 文字）已移除，保持列表简洁。

定位高亮单一化（对齐宿主会话树「父静叶亮」的惯例）：任一时刻侧栏只有一行携带 `aria-current='page'` 与 hover 底色——打开频道/Thread 时是频道行，成员会话视图打开时是被选 Agent 卡片（`.agentSelect[aria-current='page']`），否则是工作区选择器（其概览为当前页时）。嵌入的成员会话是唯一能压在「读者仍身处其上的 Team 面」之上的覆盖层——那可能是他打开该 Agent 时所处的任务页、消息中枢、频道或 Thread——此时高亮归它自己的 Agent 卡片：下层那个面保留原位但不携带高亮，覆盖层关闭后原样取回（两张全局卡片同样如此，其页面在屏上时才是被标记的那一张）。

行级 ⋯ 菜单：`TeamRowMenu` 复用公共 `Menu`（`portal` + `closeOnPointerLeave`，锚为裸 ellipsis 图标按钮），hover / focus-within / 菜单开启三种状态可见；菜单开启时该行钉住 hover 底色（`data-menu-open`）。菜单含「编辑」入口，打开对应编辑器；error 态成员额外出现「恢复」项，走 `recoverMember` Remote（Host 向该成员活跃会话 steer 续作 prompt，运行时动作、不落 ledger）。

活跃成员（availability active）另有两个上下文动作：「重置」经 `clearMemberContext` 换新 Member Session（破坏性确认后执行，嵌入的会话页重绑到新 Session）；「压缩」经 `compactMemberContext` 调度一次 context 压缩，可在编辑器同款模型选择器中指定摘要 LLM——弹层在提交即确认，Host 把压缩排在成员当前动作之后执行。durable `stopState` 存在时，这两个动作都不提供。

同一个菜单经 `changeMemberStopState` 提供停止控制：没有 `stopState` 的 enabled Member 显示「停止」与「立即停止」；已经 stopping 或 stopped 的显示「继续」，stopping 时另保留「立即停止」。

停止是 graceful 的，收尾期间保留 Claims，到达 `stopped` 时原子释放全部 active Claims；立即停止即刻取消并释放 Claims。继续保留同一个 Session，不续期、不唤醒，也不自动重新认领已释放的 Task。Host 结果回报成功或释放的 Claim 数量，名册重读 durable 状态，不乐观地展示状态迁移。停止态成员的会话选择按钮同样禁用；Human 在对话中发消息仍可按停止规则恢复，但不能借此从名册直接打开会话。历史会话、已暂停任务、Agent 消息归档、任务、打断与归档不受停止状态影响。

Agent 消息归档打开[消息中枢](message-center.zh.md#所选-agent-消息归档)的所选 Agent 只读视图，范围是这个 Member，而不是 Human 自己的消息身份。

每一行还有「历史会话」：在对话席位打开该成员的只读历史会话审计页面——按新旧排列 Session 世代（当前世代带标记），经 `memberSessions` 与 `memberSessionTranscript` 分页展示所选世代的有界转录，按 lane 以原始 Markdown 渲染；它从不激活或写入 Session，归档日志因此可直读。

每一行还有「已暂停任务」：经 `memberInterrupts` 打开该 Member 的 durable pending 打断栈对话框——按新→旧列出条目，附 Host 的可返回判定（lineage 遍历当日无法证明的锚点呈现为未验证，绝不乐观地显示为可返回），每个条目带一个经 `resolveMemberInterrupt` 的「释放」操作。栈对所有 lifecycle 状态可读，因为它是 ledger 读取；`resumed` 关闭始终是 Host 自己的，不在此提供。

Agent 行的第二行是该 Member 的工作队列条：进行中的任务（`Task #N` 与主题，条目已交付时前置「待验收」标记）加上 `排队 N` 的队尾计数——当前没有进行中任务时则以 `下一项 #N {主题}` 顶替——「这个 Agent 正在做什么、接下来做什么」因此直接落在行上，而不是藏在两级菜单里。

整行是一个按钮，打开行菜单里同一个「任务队列」对话框；队列条自身不承载任何队列写操作，空队列不渲染。队列条在面板每次刷新时随 roster 一起读 `memberTasks` 投影，因此与行本身同样新鲜——claim 状态变迁之所以唤醒 workspace 作用域，正是因为队列条把队列 standing 变成了 workspace 作用域的读。

频道编辑器（`编辑频道`）：名称/说明输入框 + 成员增删字段集。保存钮无改动即禁用（dirty 门），提交走 `updateChannel` Remote（幂等 request 同载荷复用），成功后由投影刷新回填行文案——不做乐观行内改名；成员增删仍走既有 join/remove Remote（request 按 方向+成员+频道 键复用）。

Agent 编辑器（`编辑 Agent`）：名称/说明输入框 + 模型选择。模型选择复用公共 `Menu` 原语：触发钮呈 Input 形态（当前值 + 旋转 chevron），选项首行「跟随全局默认」，其后按 provider 分组标题 + 模型行、选中尾勾；目录经宿主级 `llm.models` 取得，不依赖任何活跃会话。提交走 `updateMember` Remote：缺省模型即清除覆盖（回到 Host 默认继承）；改模型对活跃成员原地更新 live model selection，保持 Agent 与 Session 身份不变，后续请求使用新选择；纯展示编辑不重启。

Agent 卡片会话视图：Agent 行的头像与文案整体是选择按钮（`打开 {name} 的会话`），点击不再退出 Team 模式——导航快照保留当前 Channel/Thread，并叠加运行时字段 `memberSessionId`（附 `returnToSessionId`，均不持久化），再调用 `sessions.open(memberSessionId)`；`conversation` 影子此时让位，由 shipped 会话根在 Team 侧栏之间渲染该成员会话。任何显式 Team 导航（选工作区/频道/Thread）都会关闭成员视图并恢复该 Team 位置；页脚「对话」关闭成员视图、还原 `returnToSessionId` 后离开 Team，普通外壳不会停在成员会话里。

Member 经 `context_rollover` 换新上下文时，Agents 面板观察该 Member 的旧→新 Session 绑定，仅在嵌入页正是被观察的旧 live Session id 时恰好跟随一次，归档视图不跳转。

窄屏 rail 五枚图标按钮自上而下：任务（`IconChecklistOutlineRegular`）→ 主题（`IconShareOutlineRegular`）→ 消息中枢（`IconBrowseOutlineRegular`）→ 频道（`IconListPenOutlineRegular`）→ Agents（`IconAgentPresetOutlineRegular`）；任意两面不共用同一图形，频道/Agents 的图形不复用任务、主题或成员图标。

五枚图标都请求展开侧栏；任务、主题与消息中枢三枚同时是目的地——点击打开各自全局页面；频道/Agents 图标在展开后聚焦对应分区头部。主题页激活期间禁止自动选择 Workspace；其宽版卡片与窄屏图标只在该页 stand 且未覆盖嵌入 Member Session 时携带 `aria-current="page"`。

Agent 创建流程没有频道选择页，Agent 编辑器没有成员区块——频道成员只在频道侧管理（创建对话框初始成员、频道编辑器成员行、成员管理对话框）；未入频道的 Member 仍可经 DM 触达。

引入入口（`从其他 Workspace 引入`）：创建对话框内的 disclosure 按钮，在新建与引入两个视图间切换；引入视图复用共享 `TeamMemberRow` 名册，仅列全局存在且尚未参与此处的 Member（含 suspended——加入不依赖可用性）；确认走持久 `joinWorkspace` Remote，失败保留弹层与请求以便重试（requestId 复用），成功后行经 workspace 重取出现。

Agent 行上的破坏性动作按上下文分档：非创建 workspace 显示「从此 Workspace 撤回」（仅退出该参与，确认文案陈述其他 workspace 的工作、session 与私有记忆不受影响）；创建 workspace 显示「归档」（全量归档，多参与时注明同时从其他 N 个 workspace 收起）。Agent 行上刻意不加按 workspace 的归属徽标：参与关系通过在每个已参与 workspace 列表中的出现呈现（Host 参与投影），Client 不再叠加过滤。

对话框主体只保留一条块节奏——模式切换按钮是它的第一个块，与它所切换的内容之间留 16px——而其中的名册保持共享的 2px 行距，说明行与加载/空态行走对话框自己的 12/18 说明标尺，这样引入 Member 时不会把同一份名册画成第二种密度、也不会让说明文字顶上标题的字号。

嵌入的成员会话输入面就是 shipped composer 本身，不做任何修改：Team 不注册任何 member-session composer surface——没有 shadow、没有 trigger sources、没有 dock strip。键盘契约、命令与引用菜单、附件都与普通会话完全一致。

Team 模式沿同一做法把侧栏的 shipped 全局件一并收起：新建会话按钮与全局面板栏（今天是插件管理入口）指向的是 profile 而不是 Team，模式成立时隐藏、离开即还原。

slot 选举摘不掉别的插件注册的列表行、入口文案又是本地化的，所以显隐不锚文案而锚模式本身；普通对话保留入口，浏览器测试把转换两端都钉住——进 Team 前可见、进入后仍在 DOM 但已隐藏。

## 主题总线（Topics / Pub/Sub）

全局 Topic 页不隶属当前所选 Workspace。目录逐主题列出订阅者身份/描述与最新广播元数据；广播列表携带发布者 Member id、来源 Workspace id、sequence、发生时刻和精确纯文本正文。筛选覆盖主题、订阅者、来源 Workspace 与含端点时间范围；两份列表通过各自的 opaque Host cursor 独立分页。

每份读取各自拥有 loading、error、retry 与 empty 态。Topic scope 的变更通知重拉两份读取；request ticket 丢弃过期响应。唯一写操作是经 shipped Modal 确认的订阅撤销。提交成功后重读目录、关闭弹窗，并保留既有广播。页面没有 Agent 的订阅/发布/轮询/确认控件，广播正文也绝不变成 HTML 或链接。

## 任务（Tasks）

任务页是 Human 在**当前浏览 Workspace** 下的任务看板：这一个 Workspace 的每个 Task 连同子任务关联与实时进度尽收一页，不必点开 Thread 即可读进度。tab body 在导航快照点名可见 workspace 时把该 Workspace 交给页面，否则交给第一个可见 Workspace（与工作区浏览器 selectedId 同一条 valid-or-first 规则），切换侧栏选择器即原地重载看板；没有可点名的 Workspace 时页面画引导空态、不发任何请求（泳道语法见 [`components.zh.md`](components.zh.md)）。

页头写出范围——`任务 · {workspace}`（解析不到标题时是裸「任务」）——其下是一行进行中计数。看板是账本派生 standing 之上的四泳道敏捷看板：待处理、进行中、待验收，以及把 `done` 与 `closed` 收进同一屋顶的已完成泳道，卡片各自保留 done/closed 状态点。泳道头是一根取自该泳道 standing 色的细 accent 条（standing 点词汇，按 `data-board-column` 键控）加计数 chip；空泳道明说「暂无任务」而不是塌陷；container query 重排网格——1 泳道、520px 起 2 泳道、1080px 起 4 泳道——绝不横向滚动。

一张卡三行：头行是编号 chip（`Task #N`）、standing 点与状态词；主题以纯文本压成两行——Markdown 渲染是详情视图的职责，不是卡片的；脚行是在办 Claim 所有者的共享头像堆、带精确时刻 `title` 的相对时间，以及父卡的 `n/m 子任务` 子树 chip。

看板是扁平的——一个 Task 一张卡——没有卡会藏在缺失的父关联后面，子任务各站在自己派生 standing 的泳道里。

账本是 standing 的唯一写入者——Human 从不手移泳道——所以拖放只落在点名真实 Host 写入的位置：open 卡落进已完成泳道（或其「验收」菜单动作）经 Host 批量解决该 Task，原子完成在办 Claim；终态卡拖出去是重新打开，泳道由幸存 Claim 重新派生；待处理 → 进行中打开指派对话框，以 Human 名义在该 Task 自己的 Thread 里 @ 所选成员发一条回复——认领是成员自己的承诺（唯一有权者），Claim 落地时卡片才移动。卡片菜单是拖放一切动作的键盘路径，看板上没有一步必须用指针。

open 卡在行按钮外保留选择 checkbox，勾选永不打开 Task；第一次勾选升起吸底批量条——已选计数、验收所选、关闭所选、清除选择——对当前浏览 Workspace 发一次 Host `changeTasks` 解决整批。批量条备注汇报已提交、已是终态与失败计数；提交成功的运行清空选择，其备注以一行状态文本活得比批量条更久，失败的运行保留选择以便重试。

同一条备注也回答单卡移动——拖入泳道或其菜单等价，即只含一张任务的批次——而切换 Workspace 会清空选择、备注与打开中的详情，因为保留的 ref 会点名新看板无法拥有的 Task。

点击卡片主体把看板换成页内任务详情——页面本地状态、没有自己的 tab kind，离开 tab 或刷新即回到看板。详情随每次唤醒刷新重导出所持行，带返回控件（返回看板）与动作行（进行中为验收、关闭，待处理另有指派；终态为重新打开），旁边是「打开完整 Thread」。

任务正文经一次有界 `readThread` 取 Thread 的 anchor Message，走共享 `MarkdownText` 管线、以 message-markdown 排版渲染，标题、列表、代码、表格、引用与分隔线全部成形。正文里的 ref 在此以纯文本呈现——Thread 行的 ref chip 依赖本视图不携带的管线——「打开完整 Thread」才是把它们读成 chip 的地方。打开卡不确认任何内容；唤醒后的刷新若不再包含打开中的 Task，页面带一条「任务已不在看板上」回到看板。

空态讲共享的一对文案（「还没有任务」+ 提示）；loading/error/retry 复用共享对话类。页面打开时持一条无 scope 订阅、唤醒重拉——只有最新一次刷新可写入，较慢的首次读取绝不会覆盖较快的第二次；离开即停。
