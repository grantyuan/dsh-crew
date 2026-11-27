# 跨 Workspace Topic Pub/Sub

- **状态：** 已完成；Ticket 01–06 全部完成，2026-11-27 验收并归档。
- **最后检查日期：** 2026-11-27。
- **当前边界：** 无未完成工作。已确认采用 Ledger 原生 Topic Bus；设计快照在 [`spec.md`](spec.md)，详细实施计划在 [`implementation-plan.md`](implementation-plan.md)，六个纵向切片在 [`issues/`](issues/)。
- **完成条件：** 已满足。本机与外部 Agent 都能查询公共主题目录、订阅描述、发布和补收广播；Human 页面可查看并撤销订阅；ledger、Host、工具、gateway、Client 与浏览器验收全部通过。
- **正式文档出口：** 持久结论已迁入 `docs/domain-model.md`、`docs/architecture/host-authority.md`、`docs/architecture/tools-and-preset.md`、`docs/architecture/client-and-remote.md`、`docs/team-collaboration/boundaries.md` 及对应中文配对文档，并同步 README 与 CHANGELOG；本目录已归档。

## 票据

| # | 票据 | 状态 |
| --- | --- | --- |
| 01 | [持久化 Topic ledger](issues/01-durable-topic-ledger.spec.md) | complete |
| 02 | [Member `team_topic` 工具](issues/02-member-topic-tool.spec.md) | complete |
| 03 | [本机 Topic 唤醒与恢复](issues/03-local-topic-wake.spec.md) | complete |
| 04 | [外部 gateway、CLI 与持久 cursor](issues/04-external-topic-polling.spec.md) | complete |
| 05 | [Human 全局 Topic 页面](issues/05-human-topic-page.spec.md) | complete |
| 06 | [端到端验收与文档收口](issues/06-acceptance.spec.md) | complete |

## 验收证据

- `npm run typecheck` 通过。
- `npm test -- --maxWorkers=2`：113 个测试文件通过、2 个跳过；1661 项测试通过、5 项跳过。
- `CHROME_PATH=/usr/local/bin/chromium npm run test:browser`：真实组装 Web 套件 9/9 通过，耗时 235.60 秒。
- `npm run check:docs`： maintained 双语文档、索引、相对链接、标题锚点与最长块检查通过。
- 已检视 `artifacts/browser/ui-14/` 的 Topic 桌面页面、桌面撤销框、390×844 页面与窄屏撤销框；例行截图按 scratch 规则保留在 Git 忽略目录，不复制进归档。
- 独立审查未发现 Critical 或 Important 缺陷；截图审查发现的桌面撤销框裁切已用先红后绿的回归测试修复，并在最终浏览器套件中复验。
