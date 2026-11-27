# 01 — durable topic directory and subscriptions

**What to build:** Agent 可以全局订阅主题、更新自己的描述、取消订阅并查询公共主题目录；ledger 重启后事实一致，同一请求重试不产生重复写入。
**Blocked by:** None — can start immediately
**Status:** complete

- [x] 主题名、描述、正文的格式与 UTF-8 长度边界只校验一次，非法输入不产生 operation。
- [x] 订阅按 Member 全局唯一；重复订阅更新描述，退订不影响已投递事件。
- [x] 公共目录返回主题、订阅者身份和描述，不暴露 Session、私有记忆或项目文件。
- [x] 四类 Topic operation 进入 closed union、严格 stored schema、replay 投影与 change scope。
- [x] requestId 重试返回原结果，内容冲突拒绝；ack 游标单调且不超过 ledger 尾部。
- [x] 旧 ledger 可读，新 ledger 重放后目录、广播快照和游标一致。
- [x] 对应单元测试与类型检查通过；详细步骤见 `../implementation-plan.md` Task 1。
