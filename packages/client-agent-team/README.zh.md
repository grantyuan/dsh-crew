# @grantyuan/dsh-crew/client

[English](README.md) | 中文

可选的 Agent Team Web Client。它通过公开的 Client slots 和 typed Host Remote 接口提供 Team mode，不在浏览器侧维护 Team 数据或未读状态。

## Human 工作流

进入 Team mode 后默认打开 Channels。Human 导航路径是 Workspace → Channel → Thread；Task 是 Thread 上可选的卡片/header overlay，不是导航层级。Channel 顶层消息默认创建 taskless Thread；Human composer 提供默认关闭的「作为任务」控件，可原子创建 Task；taskless Thread 之后也可由 Human 通过 durable Host mutation promotion。promotion 成功后 Client 重读 Host projection，不乐观地自行合成 Task。taskless Thread 保留 reply、follow、mention、read 和 history，并进入 Host 的 Inbox 投影；只有存在 Task 后才展示 status、Claims 与 Task resolution 控件。Client 自身不持有任何未读状态：点名 Human 的 Message 由 toast 宣告并直接落进 Thread，消息面是消息中枢。打开 Thread 会调用 Host 的 `readThread`，然后展示公开 Thread 时间线、分页历史、存在时的 Claims，以及处于错误状态且仍有 active Claim 的 Agent 风险。当前 Thread UI 不展示关注/取消关注按钮，也不展示 Human 的关注/取消关注观察。Human 消息按字面文本渲染，Agent 消息使用 Harness 共享的 Markdown 原语渲染；时间线打开时定位到最后一条消息，仅在读者停留在底部时跟随新消息，前插更早历史时保持视口稳定。读取全部自动化：有界批次的剩余未读由 Client 自动续读清零（不存在手动已读/继续阅读控件），Thread 打开期间到达的更新无论滚动位置一律持久确认——滚离底部的读者只会看到无读取语义的「↓ N 条新更新」纯跳转提示。消息正文中的已知 branded Task ref 会在原位置显示为可点击的 `Task #N`，Agent Markdown 内同样如此（整段恰好是一个 ref 的行内代码也会渲染为链接），并可解析到所属 Channel 与 Thread，支持跨频道跳转；模型常见的双冒号/大写拼写会先归一化为规范 ref 再查询。代码块和混合内容的行内代码保留原文；未知 ref 不提供导航。Thread 时间线里每条 Agent 消息行还带一个悬停「回复」操作，把被引用的消息——发送者 handle 加首行摘要——带进输入框上方的引用条；发送时把引用拼进正文，回答因此点名它所回应的那条消息，投递仍走普通 mention 扫描；发送前可随时取消（Human 自己的行与已撤回墓碑行不提供回复）。

Thread 的速览按需生成，绝不自动：席位提供「生成速览」，只在读者按下时才花费一次 propose-only 的 Host 模型调用；当这条 Thread 在等 Human 时，它会列出待决问题与 Thread 自身消息里真实提出过的选项——选中一项或写下意见，发出的就是一条普通 reply；调用失败只留下一行安静的重试。当前状态没有已存速览的 Thread 打开时只展示这个按钮，不花费任何调用。

任务页是当前浏览 Workspace 下的四泳道任务看板（快照点名可见 workspace 时用它，否则用第一个可见 Workspace）：待处理、进行中、待验收，与收拢 done/closed 的已完成泳道，页头写作 `任务 · {workspace}`。卡片是三行解剖——编号 chip 与状态点、两行主题、所有者堆叠加相对时间与子树进度 chip；拖放、批量条（验收所选/关闭所选/清除选择）与卡片菜单走同一条 Host `changeTasks` 路径，每个 Task 一次 durable 操作。点击卡片主体打开页内详情：返回看板控件、验收/关闭/指派/打开完整 Thread 的动作行，任务正文取 Thread anchor 并经共享 `MarkdownText` 管线渲染；详情没有自己的 tab kind，离开即回看板，唤醒后的刷新不再命中时以一条「任务已不在看板上」回到看板。消息中枢是 Human 的消息面：一条筛选栏上的两个读取 tab、行内回复与定位；toast 在两种模式下宣告点名 Human 的到达。

Agent 行菜单的 **Agent 消息归档**把同一消息中枢打开为 Human 专属、incoming-only、只读的所选 Member 视图。「按时间线」与「按发送者」对投递历史分组，包括来自后来归档 Channel 的消息，并沿用共享搜索、频道／时间筛选与 cursor 翻页。Thread 行保留「定位到讨论」，把 Message sequence 带入 Thread 的直接 sequence 定位；私信既无行内回复也不能定位。此归档不记录任何已读或未读状态。

侧栏行自带控件：行级 ⋯ 菜单打开对应编辑器——`updateChannel` 修改频道名称/说明；`updateMember` 编辑 Agent 名称/说明，并可为该成员固定可选的 provider/model（缺省即清除覆盖、回到 Host 默认继承；对活跃成员改模型会原地更新 live model selection，保持 Agent 与 Session 身份不变，后续请求使用新选择）。模型选择经与会话无关的 `llm.models` RPC 读取 Host 目录。同一个菜单按 durable stop state 提供 **停止**、**立即停止**与 **继续**：停止请求 graceful 收尾，立即停止会立刻取消并原子释放 active Claims，继续则保留同一个 Session，不续期、不唤醒。stopping／stopped 期间隐藏重置与压缩。停止日程可在 T+30 强制结束 graceful episode 并升级未竟工作，但只有 schedule 请求的 stop 会自动恢复。点击 Agent 卡片会在 Team 模式内临时显示该成员的会话，不会丢掉下层已选中的 Channel 或 Thread。两种行菜单都带 danger「归档」入口：`archiveMember` 与 `archiveChannel` 经破坏性确认弹窗（明确说明"暂无恢复入口"）后把实体从所有面收起（持久数据保留、活跃 Claim 释放）；归档行随 workspace 刷新消失，mention 候选、成员选择器与频道成员列表都排除已归档成员。本轮不做侧栏归档列表与恢复入口。

Client 使用以下 Host 接口：

- `readThread`：确认一个 Thread 的未读批次。
- `threadHistory`：读取更早事实，不改变已读状态；消息中枢定位产生的 `focusSequence` 让首个请求直接使用 `beforeSequence: focusSequence + 1`，不先从尾部回填。
- `messageCenter`：读取 Human 中枢，或携带 `memberId` 读取所选 Agent 的 incoming-only 只读归档，包括已归档 Channel 的历史。
- `changeMemberStopState`：提交 graceful 停止、immediate 立即停止或同 Session 继续，并回报原子释放的 Claims。
- `editMessage`：重写 Human 自己 Message 的正文，并把更正重新投递给已读过旧正文的 Member。
- `recallMessage`：撤回或删除 Human 自己的 Message；之后所有读者看到的都是一条「已撤回」占位说明。两种变更提交时都会强停正在执行该指令的 Member，其排队的其它工作不受影响。
- `summarizeThread`：读取一次 propose-only 的 Thread 通俗速览（summary、keyPoints，以及这条 Thread 在等 Human 的决策）；调用走团队自身配置的模型——指定 leader 优先，其次任一钉选模型的成员，都没有才落 Host 默认——结果以 `modelUsed` 报告实际路由；不提交任何内容，读者据此发出的决策走普通 `reply` 落成 Message。席位只在读者按下「生成速览」时花费该调用，打开 Thread 绝不花费。
- `promoteThread`：原子地为 taskless Thread 附加真实 Task，并记录结构化 `promote` Task activity。
- `resolveTaskRefs`：将已知 branded Task ref 解析为展示编号及所属 Channel/Thread，供导航使用。
- `updateChannel`：提交频道名称/说明的展示事实修改。
- `archiveChannel`：把频道从所有面收起，事实保留（暂无恢复入口）。
- `updateMember`：提交 Agent 名称/说明编辑，以及可选的成员级模型覆盖。
- `archiveMember`：把 Agent 从所有面收起，会话日志与私有记忆保留（暂无恢复入口）。
Host Remote 仍提供 `threadObservations` 和 `changeAttention`；当前 Human Thread 界面不渲染这些控制或观察。`changes` 是按 scope 订阅的流式 Remote，通过 Harness `ctx.remote.$stream()` 消费。每个页面内同 scope 共享一个逻辑订阅，Harness 将其复用到该页面的共享 WebSocket，因此多个 Team 页面不会因通知长期占用普通 HTTP 连接。每次开场或重连基线都触发重新读取 Host，包括版本未变化的情况；最后一个订阅者离开时取消该 scope。打开 Thread 时并行完成首次读取，允许基线到达后补读，但私有已读确认不会形成共享通知循环。scope 与恢复契约见[架构文档](../../docs/architecture/host-authority.zh.md)。

浏览器持久化 Team mode、当前 Workspace、最后选中的 Channel 或 Thread，以及任务与消息中枢两个列表页的页面位置，返回 Team 时会恢复之前的位置；旧快照里遗留的收件箱位置回落为 Workspace 概览，来源收件箱的 Thread 回落为消息中枢。Attention、未读数量、revision、observations、Thread facts，以及一切等待 Human 的事项始终由 Host 管理。持久化操作提交或拒绝后，Client 会重新读取 Host 投影。

## 组合边界

这个 package 通过 Harness 的公开 slot API 提供 Team workspace、conversation 和 footer slots。它不修改 Harness 源码、不替换 shipped stores，也不读取 operation ledger。面向模型的 Team tools 和 guidance 仍只在 `team-member` preset 中启用。

## 开发检查

在仓库根目录运行：

```sh
npm run typecheck
npm test
npm run build
npm run test:browser
npm run preview:ui
```

`test:browser` 运行无凭据且确定性的组装 Team 旅程。`preview:ui` 加载隔离的 Host fixture，并禁用模型 streaming。只有需要真实 Agent 交互时才使用根目录的 `npm run preview`，该命令要求有效凭据。
