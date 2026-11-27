# Agent 停止/休假、停止日程强制与消息归档

- **状态**：verified — 菜单与休假语义、停止日程强制、Agent 消息归档、Workspace 发现/路径寻址、外部客户端常驻心跳和 Workspace 信息菜单均已在工作区实现并通过自动验收（未提交，分支 `feat/tasks-kanban-inbox-removal`）；2026-11-26 完成逐条目标审计与边界修正，见 [spec.md](spec.md)。
- **最近核对**：2026-11-26
- **当前前沿**：实现与验收完成；剩余操作仅限操作者按需提交、发布，或在 dev profile 上做日常使用确认。
- **完成条件**：两张 ticket 的验收项全部勾选；`npm run typecheck`、`npm test -- --maxWorkers=1`、`CHROME_PATH=/usr/local/bin/chromium npm run test:browser` 通过；桌面与 390×844 浏览器截图、键盘/焦点、错误重试和普通会话恢复已检查；逐条目标审计无未实现项。
- **正式文档出口**：`docs/team-collaboration/boundaries.md(.zh)`、`docs/team-collaboration/model-and-time.md(.zh)`、`docs/architecture/host-authority.md(.zh)`、`docs/frontend-design/message-center.md(.zh)`、`packages/agent-team/README(.zh).md`、`packages/client-agent-team/README(.zh).md`。CHANGELOG 条目按惯例留到发布时补。

## 未决问题（不在本轮范围）

- Human 在窗口内点「继续」后，本次窗口不会再被日程停止（停止请求按窗口边界去重）。当前保留此行为。
- Human 发起的优雅停止跨入窗口时，到达区间开始时刻仍会被日程强制停止；停止归属保持 Human，窗口结束后不会被日程自动恢复。已按确认口径实现并覆盖回归测试。
- 休假中的成员在列表里只显示通用的「不可用」，没有「休假」标识。
- 运行期私有通知（日程停止通知、恢复提示、上下文滚动交接等）不进账本，因此不在 Agent 消息归档里。

## 验收证据（2026-11-26）

- `npm run typecheck`：通过。
- `npm test -- --maxWorkers=1`：109 个测试文件通过，2 个按条件跳过；1602 项通过，5 项跳过。收尾权限用例直接覆盖读取、汇报、回复、完成 Claim、释放 Claim 和停止后拒绝。
- `CHROME_PATH=/usr/local/bin/chromium npm run test:browser`：真实 Web 8/8 通过，包含停止/立即停止/继续、原 Session 保持、停止后会话按钮禁用、消息定位、Workspace 信息菜单及普通 DSH 会话恢复。
- 已检查 `artifacts/browser/` 的桌面与 390×844 截图；键盘焦点、空态、加载失败重试和窄屏无横向溢出由浏览器用例断言。
- `npm run lint`：0 errors、38 warnings（未使用符号与既有风格规则）；`git diff --check`：通过。
- `member-lifecycle.spec.ts` 里有三个不稳定的用例（supervision 闩锁、fresh-start 派发判定），在 2026-11-25 之前的基线上是否通过未知。

## 暂停

- 讨论读模型（smart-tsdb）：暂停投入，代码保留、默认不启用。2,001 条消息基准已定位到 Human 消息页先全量计算处理状态再分页的瓶颈；改为有界反向合并后，中位数约 36.9 ms → 0.84 ms，p95 约 50.4 ms → 1.50 ms。重新启动 smart-tsdb 前仍需在 dev profile 上测量。

## 票据

| # | 票据 | 状态 |
| --- | --- | --- |
| 01 | [停止日程到点即停](issues/01-stop-at-window-start.md) | complete |
| 02 | [收尾期间可以汇报](issues/02-wrap-up-team-operations.md) | complete |
