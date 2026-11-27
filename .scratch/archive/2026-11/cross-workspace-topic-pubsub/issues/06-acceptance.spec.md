# 06 — end-to-end acceptance and documentation

**What to build:** 用真实组装路径验证跨 Workspace、外部 Agent、离线补收和 Human 撤销，并把持久结论迁入 maintained 双语文档后关闭工作项。
**Blocked by:** 01, 02, 03, 04, 05
**Status:** complete

- [x] A 发布版本事件，B 订阅后收到，C 未订阅不收到；B 离线恢复可补收。
- [x] 外部 Agent 通过 serve/watch 收到并持久保存 cursor；所有 Agent 可见订阅描述。
- [x] 来源 Workspace 订阅 Member 去重；Human 撤销后不再接收未来广播。
- [x] 桌面和 390×844 的页面、对话框、键盘、焦点、错误/空/加载状态及普通 DSH 恢复通过。
- [x] `npm run test`、`npm run typecheck`、`npm run test:browser`、`npm run check:docs` 通过。
- [x] README、CHANGELOG、domain/Host/tools/Client/boundaries 双语文档与当前行为一致。
- [x] 代码审查完成，无关工作区改动未被修改或提交；工作项按 scratch 规则归档。详细步骤见 `../implementation-plan.md` Task 6。

## Acceptance evidence — 2026-11-27

- `npm run typecheck`：通过，包含 Typert 生成与三个 TypeScript 项目检查。
- `npm test -- --maxWorkers=2`：113 个测试文件通过、2 个跳过；1661 项测试通过、5 项跳过。使用有界并发避免既有的资源相关计时波动。
- `CHROME_PATH=/usr/local/bin/chromium npm run test:browser`：1 个真实 Web 测试文件、9/9 用例通过，耗时 235.60 秒。
- `npm run check:docs`：29 份 maintained 文档、29 个双语配对、5 个页面配对、333 个相对链接、28 个标题锚点与最长块检查全部通过。
- 已检视 `artifacts/browser/ui-14/` 的四张 Topic 截图：桌面页面、桌面撤销框、390×844 页面与窄屏撤销框。桌面说明完整可见，对话框无裁切或横向溢出；窄屏内容与操作均在视口内。
- 独立审查结论为 Ready，无 Critical 或 Important 缺陷。最终截图审查发现的 Modal 宽度类挂载错误已通过先红后绿的组件回归修复，并由浏览器边界/溢出断言复验。
- 工作项已移入 `.scratch/archive/2026-11/cross-workspace-topic-pubsub/`；例行浏览器截图保留在 Git 忽略目录，未复制进归档。未创建提交。
