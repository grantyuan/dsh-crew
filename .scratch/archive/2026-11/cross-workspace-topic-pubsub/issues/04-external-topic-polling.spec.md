# 04 — external topic polling

**What to build:** 外部 Agent 通过现有鉴权 gateway 和 CLI/serve/watch 查询、订阅、发布、补收并确认 Topic 广播，cursor 在状态文件中持久保存。
**Blocked by:** 01, 02
**Status:** complete

- [x] 六个 Topic 路由继续经过 Workspace selector 与 Member token 鉴权，不增加端口或凭据类型。
- [x] 外部身份由认证上下文注入，body/path 不能伪造 Actor 或接收者。
- [x] CLI 提供统一 topic 子命令，说明和示例完整。
- [x] `lastTopicSequence` 与 DM cursor 独立，沿用跨进程锁和原子状态保存。
- [x] watch/serve 输出独立 Topic 事件；读取成功但 ack 失败允许再次读取。
- [x] 鉴权、selector、错误映射、cursor 恢复和现有 DM/heartbeat/stop 回归测试通过；详细步骤见 `../implementation-plan.md` Task 4。
