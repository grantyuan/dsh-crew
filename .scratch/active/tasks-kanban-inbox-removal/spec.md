# 任务页工作区看板与收件箱下线设计快照

状态：设计已确认（用户确认方案 A 于 2026-11-20，未改生产代码）
基线日期：2026-11-20
基线仓库：dsh-crew `main`（工作树另有一组未提交的成员队列条 + wake scope 改动，本工作叠加其上，不回退、不代为提交）

---

## 0. 结论摘要

1. **删除 Human 收件箱界面**（方案 A）：侧边栏「收件箱」卡片、收件箱页面 / Tab / 导航、侧边栏收件箱徽标轮询、inbox 页面专属 locale 键全部移除；旧导航快照里的 `inbox: true` 与 `threadOrigin: 'inbox'` 读取时降级。**保留**：ledger `inbox()` / `memberInbox()`、`@Remote('inbox')`、`team_inbox` Agent 工具、未读 delta 机制、频道页未读数、Human Toast、`TeamCountBadge`（消息中心与频道页仍在用）、`inbox.module.css`（消息中心与任务卡片行复用其行语法）。
2. **任务页绑定当前工作区**：`TeamTasksPage` 从「合并全部可见工作区」改为只加载导航快照当前 `workspaceId` 的工作区任务；头部显示该工作区名；未选工作区时显示引导空态；侧边栏切换工作区后任务页随之刷新；跨工作区合并逻辑与工作区前缀行移除。
3. **看板布局重排**：四列语义不变（待处理 / 进行中 / 待验收 / 已完成，列位仍由 Claim 派生，Human 不手写列）；列头（标题 + 计数 + 色彩点缀）、卡片列表、空列提示；宽屏四列并排、窄面板两列、手机 390×844 单列，永不出横向滚动条。卡片重排：编号徽标 + 状态点 / 标题两行截断 / 底行负责人头像 + 相对时间 + 子任务进度 chip。拖拽、批量条、卡片菜单、指派对话框语义全部保持。
4. **页内任务详情视图渲染 Markdown**：点击卡片主体 → 任务页内切换到详情视图（带返回），不新开 Tab；数据来自 `readThread` 的 `anchor.body`（任务正文即锚点消息体）；渲染复用 `MarkdownText` 原语与 Thread 页同一套 Markdown 排版样式，标题 / 列表 / 代码块 / 表格 / 引用自动生效；详情内保留验收 / 关闭 / 重新打开 / 指派操作（复用现有 `resolveTasks` / `TaskAssignDialog` 路径）+「打开完整 Thread」入口。
5. **协议零改动**：ledger / Host / Remote 声明 / typert 产物全部不动；落点仅 `packages/client-agent-team` + 维护文档 + 测试。

## 1. 用户口径

原始请求（2026-11-20）：

> 删除"收件箱"功能，优化"任务"页面，"任务"页面中的内容与要属于当前工作区，优化任务页面中任务的显示方式，让任务列表显示和管理具备敏捷开发模式的看板功能，要求排版和布局，内容查看自动支持md格式包括显示md内的格式

已确认澄清：

| 问题 | 结论 |
| --- | --- |
| 收件箱删除范围？ | **删除 Human 收件箱界面**（用户选择推荐项）；底层未读管道与 `team_inbox` Agent 工具保留 |
| 点卡片查看内容的交互？ | 用户未答复，按请求语义判定：**页内详情面板渲染 MD**，另留跳转 Thread 入口（Thread 页已有 md 渲染，用户仍强调"内容查看支持 md"，指向任务页自身） |
| 看板增强边界？ | 不做成员泳道 / WIP / 列内排序（列位由 Claim 派生，列内排序无写语义；方案 C 否决） |
| 方案选择 | **方案 A（Client 层重构，协议零改动）**，用户确认 |

## 2. 现状基线

| 事实 | 落点 |
| --- | --- |
| 任务页已是四列 Claim 派生看板（1d25967），但合并全部可见工作区，行前缀显示工作区名 | `TeamTasksPage.tsx`（`useWorkspaces` 全量 map + `showWorkspace`） |
| 卡片只显示 ≤120 字符锚点预览纯文本，点击卡片跳转 Thread 页 | `TeamTasksPage.tsx` `TaskCard` / `open()` |
| 任务正文 = Thread 锚点消息体；`readThread` 返回直接带 `anchor: AgentTeamMessage` | `ledger.ts` `threadAnchor` / `boundedAnchorPreview`、`requests-results.ts` `AgentTeamThreadReadResult.anchor` |
| 客户端已有共享 Markdown 原语与排版（消息、历史转录在用） | `MarkdownText`（`@deepseek-ai/dsh-client-ui-primitives`）、`conversation.module.css` `.messageMarkdown` |
| 收件箱是 Human 专属页面 + 侧边栏卡片 + Tab（guide 序 30），参数无 Tab target | `TeamInboxPage.tsx`、`team-tab-types.ts`、`TeamWorkspaceBrowser.tsx:141-151` |
| `loadInbox` 另有三个非收件箱页消费者：频道页每 Thread 未读数、侧边栏徽标求和、Human Toast 轮询 | `TeamChannelPage.tsx:215-229`、`TeamWorkspaceBrowser.tsx:66`、`TeamHumanToast.tsx:54` |
| `TeamCountBadge` 使用者：收件箱页、消息中心、频道页 —— 删收件箱后仍有消费者 | `TeamMessageCenterPage.tsx:555`、`TeamChannelPage.tsx:528` |
| 导航快照持久化 `inbox?: boolean` 与 `threadOrigin: 'inbox'`，解析在 `navigation.ts` | `navigation.ts:29,57,85,133,139` |
| 「收件箱 / 任务 / 消息中心」三张卡片互斥切换（`setInbox/setTasks/setMessages` 互相清除） | `navigation.ts:284-300` |
| Toast 点击经 `selectWorkspace` + `selectThread` 直达 Thread，不经过收件箱页 | `TeamHumanToast.tsx:102-106` |

## 3. 收件箱删除清单（Human UI 面）

**删除：**

| 对象 | 说明 |
| --- | --- |
| `TeamInboxPage.tsx` 整文件 | 页面组件与其两个分区（需要我 / 最近活跃）、排序持久化、全部已读 |
| `tests/team-inbox.client.spec.tsx` | 页面 spec |
| `team-tab-types.ts` 的 `TEAM_INBOX_KIND / TEAM_INBOX_ID` 与 Tab 定义 | guide 序 30 移除；`TeamTabTarget` inbox 分支移除；`TeamTabFaceKind` 去掉 `'inbox'` |
| `TeamSidebarTabBody.tsx` inbox case | 不再渲染收件箱页 |
| `navigation.ts` 的 `selectInbox / setInbox` 与 `inbox` 快照字段 | `TeamTabFaceKind`、快照类型、持久化解析、互相清除逻辑同步收缩 |
| `TeamWorkspaceBrowser.tsx` 收件箱卡片 + 徽标求和轮询 | `loadInbox({limit:1})` 求和逻辑与 `inboxMark / inboxDot` 用法一并移除；「任务 / 消息中心」卡片顺序前移 |
| `TeamThreadPage.tsx` 的 `threadOrigin === 'inbox'` 返回标签 | `'inbox'` 从 `TeamThreadOrigin` 联合中移除 |
| locales 的 inbox 页面专属键（zh+en） | `inboxTitle / inboxTitleWithCount / loadingInbox / inboxEmpty* / inboxHeader* / inboxRow* / inboxSort* / inboxMarkAllRead* / inboxSection* / backToInbox` |

**兼容降级：** 旧持久化快照出现 `inbox: true` 或 `threadOrigin: 'inbox'` 时，解析阶段丢弃（`inbox` 落回概览；origin 落回 `'messages'`），不得抛错、不得持久化回写旧值。

**保留（明确不在本次范围）：** ledger `inbox()` / `memberInbox()` 与 `inboxForWorkspaces` 投影、`@Remote('inbox')`、`team_inbox` 工具、`AgentTeamInboxDelta`、external-api `/inbox`、频道页未读数、`TeamHumanToast`（数据源仍是 inbox 投影，点击直达 Thread）、`TeamCountBadge`、`inbox.module.css`、`formatInboxTime` 等共享 formatter（函数名不改，避免无谓 diff）。

## 4. 任务页工作区绑定

- 页面从 `TeamSidebarTabBody` / pages payload 获得导航当前 `workspaceId`（快照 `snapshot.workspaceId`），只调用一次 `loadTasks({ workspaceId })`。
- 头部：任务标题 + 当前工作区名；各列计数保留。`showWorkspace` 前缀行逻辑删除。
- `workspaceId` 为空（未选工作区）时：渲染引导空态（提示先在侧边栏选择工作区），不发起请求。
- 侧边栏切换工作区：导航快照变化传入新 `workspaceId`，页面以新 id 重载（沿用现有 refresh ticket 防竞态机制）。
- 工作区被删除 / 无成员等 Host 错误：沿用现有 error + retry 面。

## 5. 看板布局与卡片

- 四列语义、`acceptsDrop` / `dropInto` 的合法落点集合、批量条（验收 / 关闭 / 清除 + 反馈行）、卡片菜单（键盘等价路径）、`TaskAssignDialog` 指派请求流：**全部保持现有语义，仅重排视觉**。
- 列：列头（标题 + 计数徽标 + 色彩点缀）+ 卡片列表 + 空列提示；`grid-template-columns` 断点为宽屏四列 / 窄面板两列 / 390×844 单列，禁止横向滚动条。
- 卡片结构（自上而下）：编号徽标 + 状态点与状态词；标题两行截断（纯文本，卡片上不渲染 md）；底行负责人头像栈 + 相对时间 + 子任务进度 chip。checkbox、拖拽手柄、菜单的点击互不冲突约束保持（checkbox 在行按钮外、菜单阻stopPropagation）。
- 完成列（done+closed 合户）保持；终态卡片无 checkbox；拖回开放列 = reopen。

## 6. 任务详情视图（Markdown）

- **入口**：点击卡片主体（非 checkbox / 菜单 / 拖拽）→ 任务页内切换 board→detail，详情带返回按钮回到看板；不新开 Tab、不改导航快照（详情是页面局部状态，刷新 / 切走即回看板，可接受）。
- **数据**：`readThread({ requestId, workspaceId, threadRef })` 一次调用，取 `anchor.body`（任务正文）、`task`、`claims`。
- **渲染**：`MarkdownText` + 现有 markdown labels；排版复用 Thread 页消息正文同一套样式（标题 / 列表 / 代码块 / 表格 / 引用 / 分隔线自动生效）。正文下方显示负责人与验收状态行。
- **操作**：验收 / 关闭 / 重新打开 / 指派（复用 `resolveTasks` 与 `TaskAssignDialog`，操作后刷新看板行并保持详情打开）；「打开完整 Thread」按钮 → `selectThread(..., 'tasks')`（现有 origin 语义）。
- **失败面**：readThread 失败显示错误 + 重试；加载中显示骨架。

## 7. 明确不做

- 不动 ledger / Host / Remote 声明 / typert 产物（含 `lib/typert.*`）。
- 不做成员泳道、WIP 限制、列内拖动排序、按成员筛选（YAGNI，方案 C 否决）。
- 不做详情视图的实时订阅（打开时一次读取；操作后局部刷新即可）。
- 不删 `team_inbox` 工具、不改 Agent 协作模型。

## 8. 测试与验收

- 删除 `tests/team-inbox.client.spec.tsx`；更新 `team-sidebar-tab-body / team-tab-types / team-tab-open / team-formatters / slots` 相关断言；navigation 快照兼容降级新增用例（旧快照含 `inbox: true` 不抛错且落到合法面）。
- 任务页 spec 新增 / 更新：工作区绑定（只请求一个工作区、空态引导）、详情视图（md 正文渲染断言、操作复用、返回看板）、卡片结构断言。
- `npm run test:browser` 必跑（可见 UI 变更）：desktop 与 390×844 截图人工检查、键盘 / 焦点、加载 / 错误 / 空态、普通 DSH 恢复。里程碑截图按仓库惯例存放 `.scratch/archive/.../validation/`（收档时）。
- 检查顺序按 `docs/development/start-and-checks.md`：最窄适用检查优先，Client 面改动升级到 browser 测试。

## 9. 文档出口（收档时移入维护文档）

- `docs/frontend-design/sidebar-browser.md` + `.zh.md`：删除收件箱章节与卡片清单行；任务页章节改为「当前工作区看板 + 页内详情」。
- `docs/team-collaboration/attention-and-messaging.md`：Human 收件箱引用改为消息中心 / Toast 语义。
- `packages/client-agent-team/README.zh.md`：功能清单去掉收件箱。
- `CHANGELOG.md`：发布时补一行。
