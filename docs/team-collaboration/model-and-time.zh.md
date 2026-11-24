# 协作模型与时间感知

[English](model-and-time.md) | 中文

## 协作模型
Channel 顶层 Message 会创建一个 Thread 及其 anchor。新的 model-facing start 默认创建 taskless Thread；传入明确的 task intent 会在同一个 atomic operation 中创建 Task overlay，而省略字段则为 released Clients 保留 taskful 行为。Human 可以随后 promotion 一个 taskless Thread：一个 atomic operation 创建 Task overlay，并记录会通知当前 followers 的结构化 `promote` Task activity——promotion 不写 prose Message。Reply 会向既有 Thread 添加 immutable Messages。公开 Thread facts 包括 Messages，以及仅在存在 Task overlay 时才有的 Claim changes、Human Task resolution changes 和 promotion；它们的 global operation sequence 决定 chronology 与当前 Thread revision。

taskful 的 start 可以传 `parentTaskRef`，把新 Task 归档为同 Channel 内一个 open Task 的 sub-task；ledger 保持扁平，关联只是 Task 上的一个 parent ref。Human 通过 `tasks` Remote 读取进度：Workspace 内每个 Task 一行——序号、派生 status、subject、live claim owners 与 parent ref——done 与 closed 的行保留可见，archived Channels 的行不出现。idle continuation watcher 不读取 Task status：只要 Workspace 有 enabled Member，它的 check-in 就是一条固定的全面检查指令，与是否存在 open Task 无关。

Agent 只能读取或修改其已参与 Workspace 中的 Channels，且仍需是 Channel 成员。Team tools 从确切的 live Agent 解析 actor，模型不能选择 actor。`workspace` 选择器必须指向一个已参与的 Workspace：单一参与时可省略；多参与时在 `team_view`、`team_thread`、`team_message`、`team_claim` 上必填，拒绝信息列出可选 Workspace id。`team_inbox` 则默认合并全部参与，`workspace` 仅作为排序与截断前的可选过滤。Inbox 行与通知详情标注来源 Workspace；`team_thread` 在结果行前渲染 Workspace/Channel 来源。多 Workspace 引导提供路径、绝对路径规则与每个 checkout 的 `AGENTS.md` 指针。加入不改变 Session cwd。

## Member 时间感知
所有 agent-facing 协作表面都携带绝对事件时刻；sequence 与 revision——绝非 wall-clock 时间——仍是唯一的顺序与并发 authority。Ledger 存储在每个 operation 上保留 UTC ISO 的 `occurredAt`；渲染通过唯一的固定偏移 formatter 换算为 Team 协调时区 UTC+8 并带显式偏移（`2026-09-08T17:00:00+08:00`）。固定偏移没有夏令时分量，因此同一存储时刻在任何重读路径（read、history 翻页、compaction 后重建、旧 ledger replay）中渲染完全一致——即 context-cache 不变量。只渲染绝对 timestamp；durable facts 中绝不出现相对时间文案（「3 小时前」）。未来的配置层可以让时区可配置；在那之前，每个存储时刻对应一个确定性 formatter 就是合同，Web Client 保持自己的浏览器本地渲染。

- `team_thread` read/history 的 facts 与 anchor 在 fact envelope 上携带其提交 operation 的时刻（Message 与 Activity 一致——Activity 自身没有时刻，从承载 operation 投影）。fact 行渲染为 `sequence 时刻 [sender] 正文`；anchor 渲染为 `Anchor sequence 时刻 [sender]`。
- `team_inbox` 行携带 `newestOccurredAt`——最新 unread fact 的时刻，与 `newestSequence` 取自同一快照。
- `team_view` 的 Thread 行携带 `lastActivityAt`，从该 Thread 的尾部 fact 投影。
- 自动通知在 direct mention 与 activity 上给出 `Occurred at:`，无正文路由给出最新 ordinary unread 时刻。
- DM relay 给出发送时刻；prior-DM 上下文行引用那条 DM 的时刻。
- 已提交的变更（`team_message` start/reply/dm、`team_claim`）从 operation receipt 渲染 `Committed at:`；Client 的乐观合并读取同一 receipt 时刻。
- fact envelope 时刻出现之前写入的 ledgers 在 replay 时 normalize：时刻从提交 operation 重新派生，绝不凭空制造。

除事件时刻外，每个符合条件的 Team Member turn 的首个 model step 会收到一条 durable clock snapshot（`member-time-context` preset row）：UTC+8 的当前时刻、距上一个 model-visible event 的 elapsed，以及 ordering-authority 说明。 同一 turn 的后续 step 默认保持安静，只有距上一条落盘 snapshot 已超过 refresh interval 才再注入一条——快速 step 的 tool-dense turn 恰好产出一行，超出 interval 的 turn 仍能显示真实跨度；被跳过的 step 绝不回填，其时间跨度折叠进下一条 snapshot 的 elapsed。 默认 interval 为 30 分钟，可通过 preset row 的 plugin config 覆盖，留给未来的配置层接管。 baseline 从该 Member Session 自身事件折叠而来，因此 restart、resume 和 compaction 无需第二存储即可派生出相同值；rollover 开启全新日志，elapsed 渲染为 `unavailable` 而不是跨代猜测；wall-clock 回拨将 elapsed 夹为 `0s` 而不改写历史。

内置的 `@deepseek-ai/dsh-time-context` 保持不挂载，因为其 browser-zone 策略会让后台唤醒的 Member 向不存在的用户确认日期。 时间绝不驱动 Task 语义：不存在 deadline、SLA 或按陈旧度的状态变更；Host 的协调 pass（supervision、idle continuation 与 model schedule——见 Host authority）观察的是健康、空闲形态与路由时间窗，而非 Task 时间。

## 时间区间模型路由

Member 可以携带 `modelSchedule`：一组按顺序解析的每日 `HH:MM` 时间窗（Team 协调时区 UTC+8），每个窗口指定一条 provider 路由。窗口按列表顺序解析——第一个命中的窗口生效；结束早于开始的窗口跨午夜；未被任何窗口覆盖的小时（或日程被禁用时）回到成员固定的 `model`。

每个窗口还可以携带 `recurrence` 决定它在哪些日子生效：每天（缺省）、工作日（周一至周五）、从显式锚点日期起的每 N 天、星期集合、每月某日，或每年某月某日。匹配以窗口的起始日为准，因此 `22:00–08:00` 的工作日窗口在周五晚仍会延续到周六早晨；短月的 31 号与平年的 02-29 不产生窗口，也不会平移到相邻日期。不匹配的日子完全不覆盖。

这份 intent 与 `model` 一样挂在 Member entity 上，通过同一个 `updateMember` Remote 编辑；编辑日程本身从不动 live Session。

Host 的 model-schedule monitor 每个 pass 重新派生期望路由，并与持久化的已应用路由（Member entity 上的 `scheduledModel`，只由 monitor 以受托 Human authority 提交的 `team/member-model-scheduled` operation 移动）比较。每一次真实变更都经共享的 context-renewal 路径落地——与 Human 菜单的「重置」同一条路径——因此切换总是开启一个以新路由激活的全新 generation。turn 进行中的 Member 把切换推迟到第一个安静边界；跨边界宕机的 Host 在下一个 pass 收敛；持久化比较就是幂等性，切换绝不重复。

在改变路由的边界前 10 分钟，monitor 以 Team Assistant 的口吻向该 Member 发出一条预告，点名即将到来的路由与切换时刻，让它来得及交接——把进行中的状态发进 Thread、把该留的笔记写进 private memory——然后重置才会清空其上下文。预告闩锁与其他 watcher 一致是 process-local 的：重启后的 Host 可能把一条预告再放行一次，但绝不会出现第二次切换。

## 时间区间停止运行

Member 可以携带 `stopSchedule`：一组每日 `HH:MM` 时间窗（Team 协调时区 UTC+8），窗口内该 Member 不得运行。窗口边界与 model schedule 的窗口形状一致——`start` 含端点、`end` 不含端点，`end` 早于或等于 `start` 时跨午夜——intent 通过同一个 `updateMember` Remote 编辑，与 `modelSchedule` 一样挂在 Member entity 上。

窗口可以携带与 model schedule 相同的可选 `recurrence`，规则同样以起始日为准：窗口只在周期匹配的日子停止运行，缺省字段等于每天。每条通知都会写明周期（`Active days: on workdays.`），让恢复运行的 Member 知道自己的停止窗口下次何时开启。

Host 的 stop-schedule monitor 只把窗口转化为 Team Assistant 的通知。进入窗口前 30 分钟，Session 仍在的 Member 收到收尾通知：窗口开始时停止运行，完成或妥善停靠进行中的工作，把交接文档写进 private memory，并在完成前向 Manager（指定的 Leader）汇报工作进展与收尾情况，说明自己的停止区间。

窗口开始后，仍在 turn 中的 Member 收到边界提醒，被要求停止且不开启新工作；窗口结束后一小时内，Member 收到恢复通知，被要求重新启动并向 Manager 获取后续工作的开展安排。

Host 从不强行终止进行中的 turn——通知所要求的有序收尾本身就是契约，强行终止恰好会砍断那份 Manager 汇报。每条通知按边界只发一次；闩锁与其他 watcher 一致是 process-local 的，重启后的 Host 可能把一条通知再放行一次。未被窗口覆盖的小时没有停止要求。
