# 05 — global human topic page

**What to build:** Human 在全局「主题总线 / Pub/Sub」页面查看主题、订阅者描述、广播和筛选结果，并显式撤销订阅；不能代开订阅、代发或代消费。
**Blocked by:** 01, 02, 03, 04
**Status:** complete

- [x] typed Remote 只提供目录、广播查询和撤销；Host 注入 Human Actor。
- [x] 页面不绑定当前 Workspace，导航可持久化并正常恢复普通 DSH 模式。
- [x] 支持 topic、subscriber、source Workspace、time 过滤和有限分页。
- [x] 撤销有确认、pending、错误和提交后刷新，不进行乐观更新。
- [x] Topic change scope 刷新公共页面；ack 不唤醒公共页面。
- [x] 正文安全纯文本渲染；覆盖加载、空、错误、无权限、键盘焦点和 390×844 窄屏。
- [x] Typert 由生成器更新，组件/导航/slots 与浏览器测试通过；详细步骤见 `../implementation-plan.md` Task 5。
