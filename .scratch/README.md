# 工作资料目录索引

`.scratch/` 保存跨会话工作项的设计快照、研究、实施 tickets、原型和可复查的里程碑证据。它不定义当前产品行为、公开 API、稳定维护流程或架构边界；这些以 `packages/`、测试、package README 和 `../docs/` 为准。

**怎么在这里工作（工作项结构、ticket 骨架、Team 流程对接、生命周期）见 [AGENTS.md](AGENTS.md)。**

## 目录

```text
.scratch/
├── active/                 # 尚未结束的工作项
├── archive/YYYY-MM/<work>/ # 已完成工作项的历史资料
└── local/                  # Git 忽略的私人草稿和临时输出
```

## 当前工作项入口

本节只列尚未结束的工作项；已结束的见 `archive/YYYY-MM/`。

三项进行中：[消息中心（所有讨论 + 我的消息）](active/message-center/README.md) — P1 Host 只读投影实施中，P2 Client 页面待开始；[Team 页面并入系统右侧边栏](active/team-sidebar-tabs/README.md) — spec 已确认，tickets 待产出；[上下文自动压缩 + 3 层记忆](active/context-auto-compaction/README.md) — 设计稿完成，已确认 2 项，S1 + D1–D17 待确认，含 4B/职能模型异步预算与 §26 角色注册表，未改生产代码。

2026-11-25 新增：[Agent 停止/休假、停止日程强制与消息归档](active/agent-stop-and-message-archive/README.md) — 源码已实现未提交，按审查结论修正强制时点与收尾权限，构建与 dev profile 验收待做。

2026-12-13 新增：[Subagent 结算反馈](active/subagent-settlement-feedback/README.md) — 本会话已实现并提交（全程跟踪 + 发起 Member 结算通知 + 异常结束一次性 continue），待人工验收后归档。

已归档九项：2026-11 四项——[跨 Workspace Topic Pub/Sub](archive/2026-11/cross-workspace-topic-pubsub/README.md)（2026-11-27 归档）、[队列文字直派](archive/2026-11/queue-text-assignment/README.md)（2026-11-17 归档）、[成员私有任务队列](archive/2026-11/member-task-queue/README.md)（2026-11-17 归档）、[成员日程窗口生效周期](archive/2026-11/schedule-window-recurrence/README.md)（2026-11-14 归档）；2026-10 两项——[Agent 退役换代（历史承接 / Channel 公示 / 配置继承）](archive/2026-10/agent-retirement-handover/README.md)（2026-10-18 归档）、[Member prompt profile 与上下文控制](archive/2026-10/member-prompt-profile/README.md)（2026-10-10 归档）；2026-09 三项——[0.1.7 UI 设计语言再基线](archive/2026-09/ui-parity-0.1.7/README.md)（task:d3ec167b，2026-09-24 归档）、[Member Session 架构](archive/2026-09/member-session-architecture/README.md)、[Context continuity](archive/2026-09/context-continuity/README.md)。

## 临时材料和 UI 证据

`.scratch/local/`、`artifacts/` 和 `artifacts/browser/` 被 Git 忽略。临时日志、agent handoff、下载物、调试截图和日常 browser test 输出放在那里，不进入归档。

UI 改动需要真实浏览器自检时，`npm run test:browser` 会把本次截图写入 `artifacts/browser/`。它们用于审查本次改动，不是自动视觉回归基线，也不会改动 Git 工作区。只有人工确认能说明已完成工作项验收结论的少量代表图，才复制进对应归档的 `archive/YYYY-MM/<work>/validation/`；每张图都必须在同目录 README 中说明证明的验收点和复跑命令。一个浏览器 journey 跨多个 UI ticket 时，可以像本仓库一样集中保存。

详细 UI 改动检查和证据选择规则见 [`../docs/development/generated-and-seams.zh.md`](../docs/development/generated-and-seams.zh.md)。
