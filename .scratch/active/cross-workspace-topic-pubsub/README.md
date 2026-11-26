# 跨 Workspace Topic Pub/Sub

- **状态：** 设计已确认，尚未开始实现。
- **最后检查日期：** 2026-11-26。
- **当前边界：** 已确认采用 Ledger 原生 Topic Bus；设计快照在 [`spec.md`](spec.md)。下一步是制定实施计划，获得批准后按纵向切片实现。
- **完成条件：** 本机与外部 Agent 都能查询公共主题目录、订阅描述、发布和补收广播；Human 页面可查看并撤销订阅；ledger、Host、工具、gateway、Client 与浏览器验收全部通过。
- **正式文档出口：** 实现验证后，将持久结论迁入 `docs/domain-model.md`、`docs/architecture/host-authority.md`、`docs/architecture/tools-and-preset.md`、`docs/architecture/client-and-remote.md`、`docs/team-collaboration/boundaries.md` 及对应中文配对文档，然后归档本工作项。
