# Ledger 存储、通知与交付

[English](storage-and-delivery.md) | 中文

## Team ledger 存储路由
`agent_team` 域经根 `cordis.patch.yml` 的公开组合路由到 SQLite 后端：介质为 `$DSH_HOME/storages/agent_team.sqlite`，使用自有包名下的 `@grantyuan/dsh-crew/sqlite-backend` 行；其余域保持 JSON 默认。覆写必须是顶层行，不是 insert 项。

共享的 `$DSH_HOME/storages/` 介质可能被多个 Host 打开（两个 profile，或 patch 热重载的残留实例），因此 Host 行的 composition config 还随介质一起 ship `ledgerDirectory: $DSH_HOME/storages`：挂载在该目录抢占单写者锁，此前的每个持有者在下一次 ledger 调用时停下（见 `ledger-fence.ts` 与 Host authority）。用户层 patch 若整行覆写 Host 行的 config，必须重述 `ledgerDirectory`，否则该 Host 以无围栏状态运行。

- 覆写必须是顶层行而非 insert 列表项：insert 只追加新行，重复 id 会让装配失败。`packages/agent-team/tests/shipping.spec.ts` 用生产解析器（`loadOverlayPatches` + `applyEntryPatches`）模拟「Web bundle 层 + 本 bundle 层」叠加来锁住这一接线。
- 该后端是 vendored fork（MIT，上游 `dsh-storage-sqlite` 0.1.5-rc.2，见 `packages/agent-team/src/vendor/storage-sqlite/`），而非对上游包的依赖：DSH Desktop generation 安装器会删掉 `@deepseek-ai/*` 拷贝，而没有任何已发布 host closure 提供上游包，因此 loader 行若指名它会阻断启动（GitHub issue #28）。fork 保留上游 `sqlite` backend 名与 config 形状，既有介质无需迁移；上游包只保留为 devDependency，用作字节兼容 fixture 参照。三个检查锁住这一面：`packages/agent-team/tests/storage-sqlite-compat.spec.ts` 在真实 ledger descriptor 下证明双向可读，`shipping.spec.ts` 把全部可达运行时根钉在 host closure 内，`node scripts/verify-desktop-strip-boot.mjs` 对删包后的 generation 重放一次真实 Loader 启动。每次 DSH 兼容认证都要把 fork 与上游文件对一遍 diff。
- 路由切换创建新的空 SQLite 介质；旧 `agent_team.json` 不被读取也不迁移，由使用者自行搬移或删除。
- `preview` 与 `preview:ui` 使用手写最小 overlay，不挂载该后端，仍走 JSON 默认路由。

### 存储基准

基准只测存储层写入路径（不含账本校验成本，那部分与后端无关），负载为约 3.4 KB 的典型操作文档：

```sh
DSH_BENCH_STORAGE=1 npx vitest run packages/agent-team/tests/storage-bench.spec.ts
```

2026-08-23 实测（WAL、逐次持久化）：

| 后端 | 操作数 | 总耗时 | 单次均值 | p95 |
| --- | --- | --- | --- | --- |
| JSON | 1k | 15.1s | 15.0ms | 19.5ms |
| SQLite | 1k | 5.9s | 5.9ms | 7.7ms |
| JSON | 10k | 401s | 40.1ms | 64.1ms |
| SQLite | 10k | 66s | 6.6ms | 10.6ms |

JSON 整文件重写的单次写成本随历史线性增长（1k→10k 涨了约 2.7 倍）；SQLite 稳定在逐语句 fsync 下限附近且不随历史增长。启动侧仍是全量 `loadAll()` 加全量重放，本阶段不变；后续 checkpoint/log 方向见 [`.scratch/archive/2026-08/agent-team-storage-architecture/`](../../.scratch/archive/2026-08/agent-team-storage-architecture/)。

## 可选 smart-tsdb 讨论读模型

**运行时支持已暂停。** 环境配置不会再创建该模型、打开 pool 或把读取路由到 smart-tsdb；SQLite 是唯一活跃读取路径，也是唯一 durable Team authority。评估集成期间，休眠 projector 仍由聚焦测试覆盖。

休眠设计只接受经 normalize、replay 校验的 ledger snapshot，每次读取仍由 ledger 授权，且没有写入 SQLite 的路径。配置入口见[环境与安装](environments-and-install.zh.md#可选-smart-tsdb-讨论读取)。

Schema version 为 2：metadata、Channels、Threads、Messages、recipients、facts、Members 与 archive 表全部使用 regular、非 tag 列。十六个单列索引覆盖 Workspace、Channel、Thread、发送者、sequence 与 recipient 访问路径，没有复合物理索引。每次读取使用投影前，都以 Smart TSDB 的 `DESCRIBE table_name` 语法校验精确列集合。

metadata 把来源 ledger 的初始化 operation id 存为 `ledger_id`。不匹配时在一个 transaction 内删除全部派生非 meta 表、重置 watermark、写入新身份，再从权威 full snapshot 重建；绝不信任来自另一 ledger 的 watermark。增量批次以 compare-and-set 更新 watermark 并事务提交，失败时行与 watermark 一起回滚。适配器把全部未确认的 ledger 变化合并成一个截至当前 head 的 snapshot，包括空效果与删除，且只在 projector 确认 durable commit 后推进已提交的比较基线。

归档删除先解析 archive key，再执行 prepared delete，因为 smart-tsdb 0.4 不会执行 `DELETE ... IN (SELECT ...)`。归档读取通过独立查询解析 recipient 与 Member 名称，不依赖不受支持的 join 或关联 `EXISTS`。真实 PostgreSQL-wire 回归测试通过 `AGENT_TEAM_SMART_TSDB_INTEGRATION_URL` 显式启用，默认跳过。

一个有界 PostgreSQL pool 服务该模型：`max: 4`、连接超时三十秒、查询超时十秒、空闲超时三十秒、`allowExitOnIdle: true`，并为 smart-tsdb 兼容性把 SCRAM 迭代上限设为一百万。查询使用命名 prepared statements，每个取得的 session 只 release 一次。

同步经一条 tail promise 串行化，启动时先执行一次，随后默认每秒由 unref'd timer 触发，路由读取前也会执行。每条已提交 Team operation 都请求后台同步。

若显式构造休眠模型，Host dispose 会先停 timer、排空 tail、结束 pool，然后才释放 ledger fence 并关闭 Domain。暂停期间环境启动绝不会构造它。

暂停期间回滚已经生效：移除休眠 mode 或设为 `ledger` / `sqlite` 都会保持 SQLite 路由。ledger 与 smart-tsdb 数据都不得删除；已有 projection 行保留供以后重建，不会成为另一份权威。

## 多页面通知回归
`npm run test:browser` 包含同一 BrowserContext 中的四个页面，随后再验证独立 BrowserContext。检查 Channel 实际渲染、跨页消息、关闭页面、退出 Team，以及浏览器发起的成员查询是否在 3 秒回归阈值内完成。该阈值只针对固定小数据集，不是生产延迟保证。完整流程还验证主动断网后无需新提交即可恢复。截图保留在 `artifacts/browser/`，包含桌面和 390×844 多页面视图。

定向执行：`npm run test:browser -- -t "four same-origin"`。传输改动验收前仍需运行完整套件。这些检查不代表跨页草稿、导航存储、私有未读同步或隐藏页自动已读已通过验证；它们需要单独评估。

## 交付前核对
- 改动没有偷偷加入 shipped DSH defaults。
- package README、manifest、导出和可见行为保持一致。
- Remote 变更已经重新生成，不存在手写 artifact。
- Client 改动有真实 composition 或 browser 证据，而不只有组件单测。
- 测试和 lint 命令实际执行过，汇报时只写真实结果。
- `git diff --check <base>..HEAD` 在交付区间上通过。
- Live preview、UI preview 与 browser replay 没有隐式模式切换；需要模型的检查明确选择 live 或 replay。
- 没有 API key、profile 凭据、临时 overlay、临时 Harness 测试或浏览器产物被提交。
