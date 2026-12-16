# 组件合同

[English](components.md) | 中文

## TeamMessage（消息行）
- Props：`senderName`、`memberId`、`human`、`body`、可选 `occurredAt`（名字行时间元信息）、可选 `mentionHandles`（Human 正文中的 mention chip 集合）、可选 `senderTitle`（悬停显示成员描述）、`grouped`、`children`（渲染进 messageBody 尾部，承载入口行等扩展）。
- 分组规则：相邻两条同为消息且 sender 相同才折叠；活动行会打断 run。折叠行隐藏头像与名字（`visibility:hidden` 保持栅格对齐），padding 收紧为 `2px`。
- 头像座位只替一位作者画图片：资料头像只在**这一行就是 Human 本人**时才落座，Agent 行无论上层传下来什么，都保持共享色相 + 发送者首字母——同一个座位替别的作者画读者的脸，等于把两个人画成一个人。头像首字母取 senderName 去掉 `@` 后首个字符大写。
- 超长正文折叠：display 字符数超过 `MESSAGE_COLLAPSE_CHARS`（`team-formatters.ts` 单一权威，600）的正文默认收进限高预览（约 8 行 / 176px，底部 alpha 渐隐遮罩，不涂主题底色），预览下方「展开全文」安静文本钮展开，展开后同位置「收起」收回（`aria-expanded` 翻转）。 按钮独占一行，反馈是文字级的（变色 + 下划线，无底色框）；markdown 根节点的 `font: inherit` 重置选择器按后代匹配（`.messageBody .messageMarkdown > div:first-child`），夹具容器不得隔断它，否则预览字号会大于展开态。 夹具容器对可折叠正文**常驻**、展开/收起只切换类名——不能出现/消失式包裹，那会重挂载 Markdown 子树并丢掉渲染后注入的 ref 链接与 mention chip。 是否折叠只由正文本身决定——确定性默认，无需持久化，也不构成 Host 事实；夹具只包正文分支，run 分组、附件条、兜底 chip 行与 children 都在夹具外照常渲染，预览内 ref/mention 照常可点。

  **折叠阈值同时是节奏开关**：夹具容器带 `data-document`，超过 600 字符的 markdown 按文档节奏渲染（块间距 16px、列表项 6px、行高 24px、标题边距 24px 0 8px 且 h2 18px、h3 17px，pre/blockquote 外边距 16px），短消息保持聊天刻度；限高也按字号轴 `calc(176px + 8 × delta)` 维持 8 行。

## 消息块（messageRun）
- 一个 run = 一次发言：同一 sender 连续的消息 + 其 Thread 入口行包进一个 `.messageRun` 块；活动行与未读边界打断 run。
- 日界同样打断 run：跨天的相邻消息之间插入居中的日期锚（`.daySeparator`，`MM-DD`，跨年用完整 `YYYY-MM-DD`，与消息时间的数字风格一致）。活动没有自己的时钟 instant，继承前一条消息的日界、不触发锚；时间线的第一条消息不带头部锚。分块逻辑统一在 `team-separators.ts` 的 `chunkRunsWithDays`（单一权威实现）。
- 块内分界：折叠行若自带 Thread 入口行（`.messageRow[data-grouped]` 且 `:has([data-thread-entry])`），上方画一条 border-l2 发丝线并稍增间距；普通文字接续不加线，避免整块被切碎。锚点是入口行自己的 `data-thread-entry`，不是「正文里的某个 button」——长文折叠的展开/收起钮与正文里渲染出的 Task ref 链接都是 button，按 button 认边界会误判。
- 回合分隔线（`TeamRunDivider`）：同一 sender 的相邻消息间隔 ≥5 分钟即视为两次独立发言（agent 长发布常间隔小时级，纯折叠会抹掉层次与时刻），run 保持一块，但两者之间渲染全宽 border-l2 发丝线 + 线下首行标注后一条消息的时间（`formatMessageTime` 同款格式，`role="separator"`，缩进对齐正文列 38px=头像 28+间距 10）；该线替代其后折叠行自带的入口行发丝线（相邻选择器覆盖），不叠双线。频道页与 Thread 页共用同一判断与组件。
- run 是纯分组块，无 hover 边框/底色/阴影、无常驻边框——回合分隔线、日界锚与未读线承担全部消息边界感，run 自身只保留块间 2px 垂直空隙（`margin: 2px` + `padding: 3px`），不给内容"加笼子"。

## Mention 与 Task ref 强调
- mention chip 渲染：Human 字面正文在字面分段时挂 chip，Agent plain-prose 正文复用同一条 `splitMentionNames` 分段，Agent 富 Markdown 正文则在公共 `MarkdownText` 渲染完成后于普通文字节点原位替换出 chip。三种路径都只挂 Message 已解析 mention 列表内的 handle（大小写不敏感、必须带 `@` 书写——裸名是正文、永不挂 chip，代码段落保持原文），且 effect 重跑不会对已生成的 chip 再包层；正文未出现的名字才落到尾部兜底 chip 行，不与内联 chip 重复。**chip 按「今天怎么称呼这个人」显示**：Human 改名前的 `human` 是 Host 仍会送达的别名，所以正文写着 `@human` 的旧消息在原位挂 chip、显示当前名，而不是带着一个正文从没写过的名字掉进尾部兜底行——这与 member ref 一律按当前 handle 命名是同一条规则。
- 已知的 branded Task ref（`task:*`）通过 Host 的 `resolveTaskRefs` 批量解析，在 Human 字面文本、Agent plain-prose 和 Agent 富 Markdown 的原出现位置渲染为可点击的 `Task #N`；不再在富 Markdown 正文下方重复补入口。富 Markdown 在公共 `MarkdownText` 完成渲染后替换普通文字节点和"整段恰好是一个 ref"的行内代码（模型把 ref 当标识符加反引号样式是常态）；代码围栏、缩进代码、混合内容的行内代码和已有链接保留原文。模型输出的双冒号/大写拼写（如 `task::…`）在 `splitBrandedRefs` 解析口统一归一化为 ledger 铸造的单冒号小写 ref 后再解析与导航。
- 点击当前视图未加载的 Task ref 时，Client 解析其所属 Workspace、Channel 和 Thread 后跨频道跳转；解析失败的 ref 保留为非导航原文。已解析链接用原始 ref 作为 tooltip。Task number（如 `Task #12`）是 Task 在其 home Channel 内的创建序号，Host 侧单一派生（`taskNumbers`），频道任务卡、Thread 标题、跨频道 ref 解析与 Agent inbox 标注共用同一口径；序号跨频道不唯一，稳定导航身份始终是 branded Task ref。
- 已知的 branded Thread ref（`thread:*`）走同一条路经 Host 的 `resolveThreadRefs` 批量解析，在原出现位置渲染为带所指 Thread 首行摘要的可点击 Thread chip（中文为`讨论 · …`），taskless Thread 之间不再长得一模一样。只有 Host 确认过的 ref（缩写拼写同样要过解析）才会成链，点击按解析出的完整 ref 导航；解析失败的保留为非导航原文，永远不会静默无响应。
- 已知的 branded Channel ref（`channel:*`）在原出现位置渲染为带频道名的可点击 Channel chip（中文为`频道 · …`），点击跳到该频道。已知的 branded Member ref（`member:*`）渲染为带 handle 的 Member chip（中文为`成员 · @…`）——与会发通知的 `@mention` chip 刻意区分，引用永不发通知。点击活跃成员的 chip 按 agent card 同款行为打开其 session；被暂停的成员与 Human 只渲染为带名但不可点的文本。两者都直接复用已加载的频道/成员 roster 解析，不新增 Host 接口；落在已加载窗口之外的 ref 按解析失败同规则保留原文。

## 任务看板（Task board）
- 「任务」页是四个泳道的敏捷看板：待处理、进行中、待验收，以及把 `done` 与 `closed` 收在一个屋顶下的「已完成」。ledger 仍是 standing 的唯一写入方——卡片所在泳道就是派生 status，绝非另一份存储列——因此看板上的每次移动都映射到它真正对应的那个 Host 写入：把 open 卡拖到「已完成」（或用卡片菜单的验收）走 Host 批量解析，活动 Claim 在同一 atomic operation 内完成；把终态卡拖出去是 reopen；把待处理卡拖到「进行中」打开指派弹窗，以 Human 口吻在 Task 自己的 Thread 里 @ 所选成员发一条回复。请求只是请求——Claim 是成员自己的承诺——卡片在成员认领时移动，而不是弹窗关闭时。
- 卡片是看板自己的三行解剖——头行编号 chip 加 standing 点与状态词、两行主题、脚行所有者堆叠与相对时间——只加看板的两件事：它是泳道移动的拖拽把手，并带一个承载同样动作的溢出菜单——键盘能做看板上的一切，没有任何一步必须用指针。父卡保留 `{done}/{total}` 子树计数；看板是扁平的，一个 Task 一张卡，没有任何 Task 藏在另一张卡的泳道里。open 卡保留多选 checkbox，多选栏保留批量验收与关闭。泳道只在被拖卡片合法可落时以品牌色描边；空泳道明说「暂无任务」而不是塌陷消失；container query 重排网格——1 泳道、520px 起 2 泳道、1080px 起 4 泳道——绝不横向滚动。

## Topic 页

`TeamTopicsPage.tsx` 是带一个破坏性动作的全局只读面，复用 shipped `Button`、`Input`、`Modal`、empty/error/loading 类与 `--dsw-alias-*` tokens。筛选器组成一套响应式网格；弹窗以 `min(640px, calc(100vw - 32px))` 为宽上限，页面只对后代使用 container query，绝不重设自己的查询容器。

广播正文用可换行且防溢出的纯 `<pre>`，HTML/Markdown 原样保留。目录与广播的失败各自独立重试。撤销弹窗保留触发按钮文案，Escape 不提交，聚焦被限制并在关闭后恢复，Host 确认前绝不移除订阅。

## 计数胶囊（count capsule）
- `TeamCountBadge.tsx` 配上 `countBadge.module.css .badge` 是**唯一**一枚计数胶囊，读者能看到的每一处计数都穿它：Channel feed 的 Thread 入口、以及消息中枢的每一行。同一套声明每面各写一份（共享之前就是如此），正是 feed 那一份落到与中枢行不同的行盒、数字彼此差出一个像素的原因。侧栏**有意一枚都不挂**：侧栏没有任何面陈述未读——等待的工作在它所在的地方读（频道流的胶囊、消息中枢的行）——读者扫侧栏问的是「去哪里」，不是一个随每条 fact 跳动的计数。
- 这份规则是：高 18px、`min-width: 18px` 配 `box-sizing: border-box`（平台没有全局 border-box reset，否则内边距会把一位数字撑成椭圆）、`border-radius: 999px` 配 `corner-shape: round`、`display: inline-flex` 双向居中、11px/600 配 `font-variant-numeric: tabular-nums`（两位计数不会推动墨迹）、`line-height: 18px`——行盒就取胶囊自己的高度，而不是各面碰巧继承到的值（一面的入口行继承 `normal`，另一面自己设了高度），再加 `flex: none`，座位被挤时行不会把圆圈压小。定位仍留在挂胶囊的那个面上（`className`）。
- 计数为 0 不渲染任何东西：计数的缺失不是「一枚写着 0 的胶囊」。超过 99 显示 `99+`。`tone` 只换墨色：Thread 点名了这位读者时是实心底色，只是有新动静时用**完全相同的几何**画成 `--dsw-alias-border-l2` 发丝线——发丝线那 1px 边框从它自己的内边距里出（4px + 1px 就是实心那份的 5px），于是两种墨色在任何计数下都是同一个边框盒、同一个内容盒——同一 Thread 再次被点名时行不会跳动。`label` 决定计数如何抵达读屏：有 label 时胶囊是 `role="img"`，由它的可访问名与 `title` 承载数字；没有 label 时是 `aria-hidden`，因为外层控件已经说了这个数。
- 数字墨迹落在盒中心偏右约半个像素处——十个数字皆然，这是字形在自身 advance 里的落点，不是布局问题，任何声明都改不了。规则真正负责的是「一个字符保持 18px 的盒子」与「三处共用同一条规则」，`scripts/audit-ui-parity.mjs` 直接审计这条规则：重新引入第二份拷贝会让审计报错。

## 成员花名册（member rosters）
- `TeamMemberRow.tsx` 是「画一个人」的唯一实现：`TeamMemberIdentity`（带 presence 角标的 `TeamMemberAvatar` + handle 与 description）加一个可选的 membership 动作。Channel 的「管理成员」弹层、编辑频道里的成员区、底栏只读成员列表都渲染它；侧栏 Agents 则把同一个 `TeamMemberIdentity` 放进自己的选择按钮里——所以同一批成员在不同面之间不会出现身份、字号或截断口径的漂移。
- 行是三轨网格：24px 头像、`minmax(0, 1fr)` 文案、`auto` 动作；圆角取 shipped 圆角刻度的 md 档（12px）、8px/10px 内边距、最小高度 40px，hover 用 `--dsw-alias-interactive-bg-hover`。handle 为 12px/18px、weight 500、主色；description 为 11px/16px、tertiary，且在文案轨内省略号截断，不去顶宽网格。
- 只读花名册不渲染动作，第三轨随之塌缩，把宽度还给 description，而不是留一个空洞。membership 动作是整行唯一的控件：一个 `Button size="sm" variant="outline"`，至少 64×28，标签在 添加/移除/更新中… 之间变化而外形不变；行自身的失败信息作为 `role="alert"` 渲染在行内文案轨下方。窄于 600px 时动作落到身份下方并与文案左对齐——被压窄的弹层放不下第三列。
- membership 语义跟随 Host：加入要求 `availability === 'active'`（Host 会拒绝其他 availability），退出只要求 membership 事实本身，所以已经加入但暂时不可用的成员仍然保留可用的 移除。
- 只有侧栏 Agents 在写法上不同：它像目录那样直呼 `builder`，其余花名册按 composer 的称呼写 `@builder`。
- handle 行以 flex 同时容纳 handle 与工作状态徽标：徽标是 `strong` 的兄弟节点而非其文本内容的一部分，因此 handle 自身的文本就是纯粹的 handle——目录查询与可访问名称读到的是 `builder`，而不是 `builder 空闲`。徽标复用 leader 徽标的 hairline 几何（`10px`/14px、细边框、5px 前距），`busy` 用强调色、`free` 刻意弱化、其余保持安静，Host projection 报告 Member 监督 live 子任务时取 business 强调色的 `monitoring` 态；它读取 Member 声明的工作状态——派生 `monitoring` 标志存在时叠加其上——投影尚无该字段时回退为 `idle`。

## Human 资料页（我的资料）
- 设置面板里 Team 只有这一面：`settings.section` 的 `team-human` 条目（「我的资料」），只在普通模式提供——Team 模式接管侧栏后设置面板不可达。导航轨与内容列由 shell 画，所以本段自己画 18px/600 标题，其余行沿用 shipped 设置语言：16px/0 内边距配 border-l2 发丝线、14px/22px 标题叠 12px/18px tertiary 说明、控件间距 12px；按钮与输入框直接用 shipped `Button` 与 `Input`，不另起一份声明。因为导航轨把这个条目与 Harness 自己的页面排在一起，标题下方加一行 13px tertiary 引言，写明这一页属于谁、改动作用在哪里——而且这行页头在**每个状态**都渲染（读取失败时也在），页面不会把「这是谁的资料」晾着不答。脚注写出版本号并链接仓库；升级提示行只在 Host 报告有时才出现。
- 名字行是一个 form：36×200px 输入框，主色「保存」按钮持有 submit——脏字段里按 Enter 即保存，Tab 的下一站就是它。头像行画 40px 身份圆（`border-radius: 50%` 配 `corner-shape: round`）呈现图片或首字母，一个「更换头像」按钮驱动视觉隐藏的 `input[type="file"] accept="image/*"`（上限 10MB），只有在存有 `avatarRef` 时才多出「移除头像」。两处头像座位只在**这些字节真的能解码**时才画图——Host 按声明的 media type 收头像、不解码内容，所以手机拍的 HEIC 或传入途中损坏的字节会被存下来、再以画不出任何东西的 data URL 交回——`useAvatarImage` 把这个判断按 URL 记住：画不出就与「已移除」一样显示首字母，而新上传的字节因为是另一个 URL 会自动重试。
- `human-identity.ts` 是这份资料的唯一读取方：`TeamHumanIdentity` 在多个订阅者之间共用一次在途读取、引用未变时复用已经解码好的头像、后续读取失败时保留上一次已接受的值（只有从未加载成功才是 unavailable，此时整面 `role="alert"` 并自带重试），并在每次写入被接受后刷新。写入走 settings 命名空间：`remote.settings.update(namespace, patch, expectedRevision)` 与 `mutate(…, [{ op: 'unset', path: ['avatarRef'] }])`，经由一个可选的 `ctx.inject(['remote.settings'])` 绑定取得——未声明就读 `ctx.remote.settings` 会抛错，而硬性激活依赖会在 settings 服务缺席时把整个 Client 拖下水，所以服务缺席只报不可用。写入被拒绝时在该段内显示 Host 的 message，而不是让「正在保存…」一直挂着。Client 侧的 namespace 常量由测试钉在 Host 自己的常量上，两半不会静默漂移。
- 390×844 下 shipped 面板保留它 188px 的导航轨（没有 media query），内容列只剩约 106px；所以本段自带 `@container (max-width: 420px)`：每行文案叠在控件上方、去掉宽版为控件预留的 48px 右内边距、输入框与按钮占满整列；浏览器验收在该宽度断言无横向溢出。

## 环境检查（environment check）
版本脚注之上，页面陈述的是关于这次安装、而不是关于 Human 的一个事实：这个 bundle 正跑在哪条 DSH 线上，以及那条线是否落在 bundle 自己声明的支持范围内。它是第二个投影（`environment-check.ts`、`TeamEnvironmentCheck`），**刻意不放进身份 store**——它只读一次、从不写回，唯一的渲染方就是设置页。

判定只有三档，不新增第四档，也从不猜测。Host 建立不起来的事实就是 `undetermined`，这是一个落定的回答、而不是一次失败的请求：本块没有重试；Host 联系不上时整块什么都不渲染，而不是借用这个词。

**判定的先后顺序就是契约**：运行版本读不到 → `undetermined`；运行版本违反任何一条已声明的 `@deepseek-ai/dsh-*` peer → `out-of-range`，而且真实的违反**不会**因为此刻已没有一条能对外陈述的区间就被降级成 `undetermined`；只有在什么都没违反之后，问题才变成「已声明的区间是否收下这个版本」。

对外只陈述一条区间，因此要求每个 DSH peer 声明同一条：前缀是 `@deepseek-ai/dsh-`（`@deepseek-ai/cordis` 同 scope，但不在 DSH 版本线上），声明漂移或集合为空时整行不显示，而不是挑一个 peer 代表其余。

只有 `out-of-range` 这一档取面——`--dsw-alias-state-warn-tertiary` 底配 `--dsw-alias-state-warn-label`，半径取行级表面的 12px——因为它是读者可能需要据以行动的那一档；另外两档保持为行。每一档都用「文本 + 图标」表态，因此读者分不清颜色时状态依然成立。

区间用人话写，不打裸 semver range：range 字符串是读者无法核对的东西，一句话才是。实测认证组合（`Agent Team <bundle> × DSH <certified>`）只在两个版本都**推导得出**时才打印：一个是已装 manifest 自己的版本，一个是区间下界——也就是本仓门禁钉住的认证基线。读不到的版本会让整行不显示，而不是请一个手写版本上页面。

因此读者容易混淆的两个版本被分开放置：**运行中的 DSH 版本是环境，认证版本是声明的那条线**；只有安装正好落在基线上时，两者才是同一个字符串。

本块用 `data-environment` 携带自己的判定，验收 journey 因此等待的是一个状态而不是一段文案。

## 失败态呈现（failure surfaces）
- 投影失败的呈现只有两种，选哪一种等于声明「屏幕上还剩什么」。**整面失败**（从未加载出投影）用 `errorState`：与它所替代的 loading / empty 面共用同一份空白区居中（`margin: auto`、`padding: 32px 0`），保持在 880px 阅读列内，取 12px/18px 的 error 字号与 `--dsw-alias-state-error-primary`，内容是 Host message 加一个重新发起读取的 `重试`——message 与按钮同在一个 `role="alert"` 里。**行旁失败**（行还在）用内联 `error`：在内容列内 `margin: 0`，读作所属列表的最后一行，而不是让已有内容的面重新居中。
- 两种失败都不充当空态：空的判定要求「投影成功返回且确实为空」（`view !== undefined`、无 error、里面没有东西）。所以断连永远不会被读成「这个工作区是空的」。
- 侧栏用同一套形状的 rail 尺度：Panel 自身的失败行是 11px/16px 的 `--dsw-alias-state-error-primary`，左侧缩进 12px，使文字落在它所替代的行标签上（列表缩进 4px + 行缩进 8px），而不是落在 Panel 边缘；行自身的失败（`rowAlert`）在行内保持同一尺度。
- Panel 失败按 Panel 记：每个挂载中的 Panel 各自报告它看到的那次断连，所以一次断连会在侧栏出现同一条消息，正文自身读取也失败时再在页面上出现一次。
- Panel 失败行不带重试按钮：侧栏靠 change stream 自愈——断连只上报一次，传输恢复后唤醒全部 listener（见 [`host-authority.md`](../architecture/host-authority.md)）。

## Thread 速览面板（digest panel）

速览是时间线滚动列的第一块——880px 阅读列里第一个带边框的区块，坐在它所总结的对话之前：既随 Thread 自上而下地读，它的异步增高也留在滚动容器内部，底部钉住的读者不会被顶开。一句 caption、一段 summary、若干条 key points 以安静列表排布。它从不挡住 timeline——调用进行中面板只画共享 loading mark，失败的调用把自己的错误句摆在 重试 旁边，Thread 本体在下面照常可读。

速览是一次模型调用，所以打开 Thread 永远不会自动发起它：当前状态没有存量速览时，这一席位只画标题、一行说明和一个 生成速览 按钮，只有按下它（或已生成速览上的 重新生成）才花掉这次调用。标题与按钮背后的记录用同一套措辞，读者拿到结果时就认得是自己要的那个东西。

决策带只在速览判定这条 Thread 在等 Human 时才展开。它以 business 色领出那个待决问题，把 Thread 自己提出过的 options 铺成一行行可勾选项——选中时只加边框色与 inset ring，几何纹丝不动——并留一个 textarea：读者一旦写了字，这份 written opinion 就压过任何被选中的 option。

勾选形态跟随待决问题的语义，由速览模型从 Thread 里判读：互斥的 options 铺成 radio，可组合的铺成 checkbox，被勾选的方案再按速览自身的顺序拼进同一条「我的决定」发出。

发送走的还是普通 reply 路径，于是一条决策落成一条 Message：面板只报一句 你的决定已发送 作为反馈，随即释放选择。`in_review` Task 的 durable accept 与 close 留在原地——仍是顶层栏自己的动作。

## Thread 顶层栏与 Claim 面板（header band / claim panel）
- Thread 顶层栏装的是返回行、Task 身份、运行风险区与 Claims 区，整条带由 `.surfaceHeader` 自己那一条底边收口。因此带内两个分区**只靠间距分层**：分区级 `border-top` 会在什么都没围住的地方再画一条线，而带上方的组已经由带自己的边线结束了。这里「分隔线条数」是可量测的设计属性而非口味问题：shipped DSH 的分隔线只画在**组与组之间**（`PluginInventorySettingsTab.module.css` 的 `.group + .group { border-top: 0.5px solid … }`），所以原先每个分区各带一条 `1px solid var(--dsw-alias-border-l2)` 既不合房规也是多余的。保留的是：页头带自己的 `border-bottom`（真实结构边界）与时间线里的未读边界线（语义边界）。
- 顶层栏是**有高度预算**的，不只是「整齐」问题：两个成员处于错误态时它占到 960px 视口里的 426px，把对话内容整个推到首屏以下；改成分区间距分层后同样内容只占 360px。
- 一行 Claim 是**三条网格轨道且都有内容**：presence 点、身份加状态一组、direction。身份与状态共用第一行、direction 独占第二行——handle 因此不会变成在宽行尽头漂着的后缀（880px 下旧单行布局会把 handle 放到它所属 direction 之后 158px 处），状态也不会飘在行尾、离开它所限定的那条 Claim。**窄屏不重排模板**：`14px minmax(0, 1fr) auto` 一套模板在 1440 与 390 都成立，两端因此不会各自漂移；14px 的点列加上列表 22px 缩进，让每个点都落在上方 `Claims · N` 标题的同一条竖轴上。
- 行首的 presence 点是这一行**唯一**的活跃指示器：在 handle 旁再加一个「可用」徽标等于把同一件事说两遍，而这类重复读者会先察觉、后命名。已完成的 Claim 带 `claimRowDone`，把它的 direction 降到次级色，让完成的工作不再与进行中的抢注意力，但 Claim 本身仍然可见。
- 运行风险行每个出错成员一行，行首是**该诊断结构化 class 的本地化名称**——`session-refused` / `session-unreadable` / `preset-composition` / `rollover` / `runtime` / `activation`，即 `AgentTeamMemberDiagnostic.class` 这条状态投影已经携带的策略轴。这条轴回答的是可本地化的「这是哪一类问题」，而 Host 的 `detail` 天生是英文，所以行内只截取它的首句，完整原文留在该行的 `title` 上。`AgentTeamClientMemberStatus` 本来就把整份 diagnostic 带到浏览器，因此这条轴不需要改 Host 协议。
- 每个 class 一个句子 key，让可见行留在界面语言里，而不是把 Host 字符串直接贴进本地化界面；完全没有 diagnostic 的成员回落到 `runtime` 文案，而不是留空。
- Task / Thread 身份下方那句开篇文字**在任意宽度、任意 Thread 类型下都只占一行**（`-webkit-line-clamp: 1`，同时写标准属性 `line-clamp`），完整原文留在 `title`。Task 标题本来就长且夹着不可断的 ref，而讨论的开篇就是它自己的锚消息——正文时间线里紧接着完整重复了一遍——所以给它在页头带里再留第二行，等于把页头高度花在读者已经能看到的文字上，还让页头高度取决于别人当初打了多少字。压成一行后，很长的开篇与两个字的开篇页头同高（实测 taskless Thread 两种都是 114px）。
