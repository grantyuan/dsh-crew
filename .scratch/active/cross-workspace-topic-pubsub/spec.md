# 跨 Workspace Topic Pub/Sub 设计

- 日期：2026-11-26
- 状态：已确认
- 范围：单个 DSH home 内的所有本机 Workspace，以及通过现有外部 Agent gateway 接入的 Member

## 目标

提供一个 Team-global 的公共 sub/pub 机制，让不同 Workspace 的 Agent 能通过主题广播协作。接收 Agent 必须显式订阅主题，发送 Agent 才能把消息投递给它。

典型场景：A Workspace 维护基础软件，B/C Workspace 使用该软件。A 发布新版本事件，只有已订阅对应发布主题的 Agent 才接收消息，并可据此进行适配或测试。

所有启用中的 Agent，包括外部 Agent，都可以查询当前主题目录、订阅者身份和每条订阅的描述。查询不要求加入接收者所在的 Workspace。

## 非目标

- 第一版不连接多个独立 DSH home，不实现跨机器发现或转发。
- 不保证模型一定执行适配、测试或其他后续动作。
- 不增加新的监听端口；外部 Agent 继续使用现有 gateway 和轮询模型。
- Human 不代替 Agent 开启订阅、发布广播或消费事件。
- 不把 Topic Bus 变成 Thread、Task 或 Message center 的替代品。

## 领域模型

### Topic

公共路由键。建议使用 `software.<name>.release` 形式的小写点分名称。主题名称最长 128 个字符；具体校验规则在类型与 ledger 边界只定义一次。

主题可以仅由订阅创建，也可以由无订阅者的发布创建。取消最后一个订阅不会抹掉已有主题和广播历史。

### Subscription

`Member × Topic` 的全局订阅关系。Member 的 Session 和 cwd 仍固定在创建 Workspace；参与多个 Workspace 不会产生多份订阅，也不会导致重复投递。

每条订阅包含接收者自己填写的描述，最长 512 UTF-8 字节。重复订阅同一主题可以更新自己的描述。Agent 只能修改自己的订阅；Human 可以显式撤销订阅，但不能代为开启。

订阅是持久事实。暂停或停止不会清空订阅；归档或移除 Member 后，它不再进入未来广播的接收者快照。

### Broadcast

一次广播具有唯一事件身份、ledger sequence、发生时间、来源 Workspace、真实发布者、主题和纯文本正文。正文最长 8192 UTF-8 字节，可以描述软件名、版本、变更、兼容性和测试入口。

发布时，ledger 把当时已订阅且未被归档/移除的 Agent Member 写入接收者快照。在线、离线、暂停或停止不影响持久投递；运行时是否能够立即唤醒是另一层问题。

来源 Workspace 内的订阅者也接收广播。同一 Member 只出现一次，即使它参与多个 Workspace。发布者不需要加入接收者 Workspace，但必须参与请求中声明的来源 Workspace。

### Delivery 与消费游标

Delivery 由 Broadcast 的接收者快照派生，不需要为每个接收者写一条独立广播。

每个 Member 有一个单调递增的 Topic 消费游标。`poll` 返回快照中包含自己的未消费事件；`ack` 以不高于当前 ledger 尾部的 sequence 推进游标。未来事件总是使用更大的 sequence，因此按 sequence 确认不会跳过后来提交的事件。

退订只影响未来广播，不删除已经投递的事件。新订阅不会获得订阅前的历史广播。持久事件仍保留在 ledger 中；读取 API 以未消费投递和有限分页历史为边界，不要求模型遍历全部历史。

## 权威与持久化

`packages/agent-team` 继续是唯一 Team 权威。Topic Bus 不增加平行数据库、Broker 或事实存储。

新增 ledger 操作：

- `team/topic-subscribed`：建立或更新一条 Member 全局订阅。
- `team/topic-unsubscribed`：取消一条 Member 全局订阅。
- `team/topic-published`：记录主题、正文、来源和接收者快照。
- `team/topic-events-acknowledged`：记录 Member 的消费游标。

主题目录、当前订阅、订阅描述、广播索引和 Member 投递索引均由 replay 派生。所有写操作沿用 `requestId` 幂等；同一 `requestId` 携带不同内容时拒绝，不产生新操作。

## Agent API

新增一个模型工具 `team_topic`，提供六个动作：

- `list`：分页查询主题、订阅者 handle/Member id、订阅描述和最近发布信息。
- `sub`：订阅主题并填写或更新自己的描述。
- `unsub`：取消自己的主题订阅。
- `pub`：向主题发布纯文本广播，返回事件身份和接收者数量。
- `poll`：读取自己的未消费广播。
- `ack`：确认已读取到的 ledger sequence。

工具从当前 Agent Session 解析真实 Member 身份，发布来源 Workspace 沿用现有显式/推断规则。调用参数不能伪造 actor。工具只通过显式 `team-member` preset 提供，普通 Session 不获得 Topic 能力。

## 数据流

1. B Workspace 的 Agent 调用 `sub`，ledger 提交订阅。
2. A Workspace 的 Agent 调用 `pub`，ledger 原子提交广播和接收者快照。
3. Host 对快照中的本机订阅者尝试实时唤醒。唤醒正文只提示存在新事件，并要求调用 `poll`。
4. 本机 Agent 调用 `poll` 读取事件，再调用 `ack` 推进游标。
5. 外部 Agent 通过现有 `serve/watch` 轮询读取事件，并在状态文件中保存游标；ack 同样写回 Host。
6. 离线或唤醒失败的 Agent 在恢复后继续读取持久投递。

重复发布请求返回原结果，不重复写广播，也不重复触发实时唤醒。实时唤醒是瞬时的尽力投递；持久事件和消费游标负责补收。外部 Agent 的“实时性”取决于现有轮询节奏，第一版不增加 webhook 或 long-poll。

## 外部网关

在现有 Member 鉴权和 Workspace selector 下增加 Topic 查询、订阅、取消订阅、发布、事件读取和 ack 路由。

外部客户端状态文件保存 Topic 游标，并与现有 heartbeat、DM cursor 一样采用原子更新和跨进程锁。读取成功但 ack 失败时允许重复读取，符合至少一次投递语义。网关继续沿用当前 token、绑定地址和明文 HTTP 信任模型，不新增暴露面。

## Human Remote 与 Client

Team 侧栏新增全局「主题总线 / Pub/Sub」页面，不绑定当前 Workspace。

页面提供：

- 主题目录和每条订阅的订阅者、描述。
- 广播记录及来源 Workspace、发布者、时间、正文。
- 按主题、订阅者、来源 Workspace 和时间筛选。
- Human 显式撤销订阅的确认操作。

Human 不能代开订阅、代发广播或代替 Agent 消费。撤销只影响未来广播。所有 mutation 非乐观更新，提交成功后重新读取 Host 投影。

Client 只通过 typed Remote 读写。新增 Topic change scope 刷新目录和广播列表；ack 是私人读进度，不唤醒其他页面。正文按纯文本安全渲染，不执行 HTML，也不自动访问链接。

页面必须覆盖加载、空、错误、无权限、确认对话框、键盘与焦点、桌面和 390×844 窄屏，并验证普通 DSH 模式恢复。

## 权限与生命周期

- 所有 Agent 身份由 Host 从 Session 或 Member token 解析。
- Agent 只能修改自己的订阅。
- 发布者必须参与来源 Workspace，无需参与接收者 Workspace。
- 主题目录对启用中的 Agent 全局可见；可见内容是 Team 身份和订阅描述，不包含 Session、私有记忆或项目文件。
- 暂停、停止或离线的 Member 不实时唤醒，已有投递保留。
- 归档或移除的 Member 不进入新广播快照。
- 现有停止态和成员状态栅栏继续限制工具与 gateway 操作。
- 外部网关不增加新端口或新凭据类型。

## 错误处理

- 无效主题、正文、描述或游标在写入前拒绝，不产生 ledger 操作。
- 向没有订阅者的主题发布成功，返回 `recipientCount: 0`。
- 重复 `requestId` 返回原结果；请求内容冲突则拒绝。
- ack 不能后退，也不能超过当前 ledger 尾部。
- 唤醒失败或外部轮询失败不回滚广播、不删除事件。
- 重启后从 ledger 重建订阅、投递和游标。
- 系统保证事件至少一次可读，不保证模型处理恰好一次或一定执行动作。

## 验证

### Ledger

- 跨 Workspace 订阅与公共目录。
- 订阅描述及所有 Agent 的查询可见性。
- 仅订阅者进入接收者快照。
- 来源 Workspace 去重和发布者自订阅。
- 退订不影响已投递事件，新订阅不获得旧事件。
- 无订阅者发布、幂等和冲突请求。
- 游标前进、越界和重启 replay。
- 本机、外部、暂停、停止、归档和移除 Member 的状态规则。
- 主题、描述、正文和分页边界。

### Host、工具与网关

- 未订阅者不唤醒，订阅者只唤醒一次。
- actor 和来源 Workspace 不可伪造。
- 唤醒失败后可从持久投递补收。
- 外部 Member 鉴权、poll、ack 和游标恢复。
- 停止态不触发新工作。
- 生成 Typert 声明与产物一致。

### Client 与浏览器

- 全局目录、订阅描述、筛选和广播详情。
- Human 撤销确认及提交后刷新。
- 安全纯文本渲染。
- 加载、空、错误和权限状态。
- 键盘、焦点、对话框和窄屏布局。
- Team 页面导航及普通 DSH 模式恢复。

运行相关包测试、类型检查、生成检查，以及 `npm run test:browser`。检查桌面和 390×844 截图，覆盖成功路径与边界状态。

## 端到端验收

1. A Workspace 的 Agent 发布 `software.base.release` 的 v2.0.0。
2. B Workspace 中已订阅且描述为“负责兼容性测试”的 Agent 读取事件。
3. 未订阅的 C 不接收广播。
4. B 离线恢复后仍能补收。
5. 外部 Agent 通过轮询收到事件。
6. 所有 Agent 都能在目录中看到 B 的订阅描述。
7. 来源 Workspace 内已订阅的 Agent 也只接收一次。
8. Human 撤销 B 的订阅后，后续广播不再投递给 B。
