# 03 — local topic wake and recovery

**What to build:** 本机订阅者在新广播提交后收到一次 poll 提示，离线或唤醒失败后可从持久事件补收；未订阅者和停止态 Member 不被唤醒。
**Blocked by:** 01, 02
**Status:** complete

- [x] publish 只唤醒快照中的有效本机订阅者，同一 Member 去重，幂等重试不重复提示。
- [x] notice 只要求调用 poll，不内联正文，不写入 Thread Inbox 或增加 inbox unread。
- [x] idle/running 分别使用合适会话入口；唤醒失败不回滚广播。
- [x] activation 与 Host 恢复检查未 ack 事件；已 ack 或停止态不启动新工作。
- [x] 外部 Member 不进入实时唤醒路径。
- [x] 唤醒、恢复、Inbox 隔离与失败补收测试通过；详细步骤见 `../implementation-plan.md` Task 3。
