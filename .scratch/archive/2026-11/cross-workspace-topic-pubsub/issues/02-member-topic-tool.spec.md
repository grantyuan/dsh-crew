# 02 — member topic tool

**What to build:** Team Member 通过一个 `team_topic` 工具完成 list/sub/unsub/pub/poll/ack；普通 Session 不获得该能力，真实 Actor 与来源 Workspace 不可伪造。
**Blocked by:** 01
**Status:** complete

- [x] 六个 action 使用明确参数与结构化结果，非法 action 参数在 Host 写入前拒绝。
- [x] sub/unsub/poll/ack 使用当前 Session 的真实 Member；pub 遵守唯一 participation 推断与多 Workspace 显式选择。
- [x] publish 返回事件身份、sequence 和接收者数量；无订阅者成功且数量为零。
- [x] 工具说明清楚 poll/ack 与至少一次可读语义，正文按纯文本展示。
- [x] 工具只出现在显式 Team preset，shipping 清单和普通 Session 隔离测试通过。
- [x] Host 身份、停止态、幂等和工具 render 测试通过；详细步骤见 `../implementation-plan.md` Task 2。
