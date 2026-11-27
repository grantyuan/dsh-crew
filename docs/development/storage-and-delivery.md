# Ledger storage, notifications, and delivery

English | [中文](storage-and-delivery.zh.md)

## Team ledger storage routing
The `agent_team` domain is routed to SQLite through the public composition in `cordis.patch.yml`, using `$DSH_HOME/storages/agent_team.sqlite`; other domains retain the JSON default. The override must be a top-level row, not an insert item.

Because the shared `$DSH_HOME/storages/` medium can be opened by more than one Host (two profiles, or a patch-reload survivor), the Host row's composition config also ships `ledgerDirectory: $DSH_HOME/storages`: the mount claims a single-writer lock there and every earlier holder stops at its next ledger call (see `ledger-fence.ts` and Host authority). A user-layer patch that overrides the Host row's whole config must restate `ledgerDirectory`, or the Host runs unfenced.

The backend is a vendored fork under our own package name (`@grantyuan/dsh-crew/sqlite-backend`, MIT, source `dsh-storage-sqlite` 0.1.5-rc.2, see `packages/agent-team/src/vendor/storage-sqlite/`): DSH Desktop generation installers strip `@deepseek-ai/*` copies and no shipped host closure provides the upstream package, so a loader row naming it blocks boot (GitHub issue #28). The fork keeps the upstream `sqlite` backend name and config shape, so existing media open without migration; the upstream package stays a devDependency only as the byte-compatibility fixture reference.

Three checks pin this: `packages/agent-team/tests/storage-sqlite-compat.spec.ts` proves both read directions under the real ledger descriptor, `packages/agent-team/tests/shipping.spec.ts` pins every reachable runtime root inside the host closure, and `node scripts/verify-desktop-strip-boot.mjs` replays a real Loader boot against a stripped generation. Diff the fork against the upstream file on every DSH compat round. Routing creates a new empty SQLite medium; an old `agent_team.json` is not read or migrated. `preview` and `preview:ui` use a minimal JSON overlay.

The storage benchmark measures only backend writes, not ledger validation:

```sh
DSH_BENCH_STORAGE=1 npx vitest run packages/agent-team/tests/storage-bench.spec.ts
```

The startup path remains full `loadAll()` plus full replay; checkpoint/log work is historical direction in the archive.

## Optional smart-tsdb discussion read model

**Runtime support is paused.** Environment configuration never creates this model, opens its pool, or routes reads to smart-tsdb; SQLite remains the only active read path and the sole durable Team authority. The dormant projector remains covered by focused tests while the integration is evaluated.

The dormant design accepts normalized, replay-validated ledger snapshots, keeps every read authorized by the ledger, and has no write path into SQLite. Configuration lives in [environments and installation](environments-and-install.md#optional-smart-tsdb-discussion-reads).

Health is `healthy`, `degraded` (with a fallback reason), `uninitialized`, or `disabled`; schema mismatch stays sticky until successful explicit reinitialization. Ordinary synchronization does not reinitialize an already-initialized projector, while lag/outage health can recover after synchronization and a healthy check.

The schema is version 2: metadata, Channels, Threads, Messages, recipients, facts, Members, and archive tables, all with regular non-tag columns. Sixteen single-column indexes cover Workspace, Channel, Thread, sender, sequence, and recipient access paths; there are no composite physical indexes.

Each read validates the exact column set with smart-tsdb's `DESCRIBE table_name` syntax before using the projection.

Metadata stores the source ledger's initialization operation id as `ledger_id`. A mismatch transactionally deletes every derived non-meta table, resets the watermark, records the new identity, and rebuilds from a full authoritative snapshot; a watermark from another ledger is never trusted.

Incremental batches compare-and-set the watermark and commit transactionally, rolling back both rows and watermark on failure. The adapter coalesces all unacknowledged ledger changes into one snapshot through the current head, including empty effects and deletions, and advances its committed comparison baseline only after the projector acknowledges durable commit.

Archive deletion resolves archive keys before issuing prepared deletes because smart-tsdb 0.4 does not execute `DELETE ... IN (SELECT ...)`. Archive reads resolve recipients and Member names in separate queries rather than relying on unsupported joins or correlated `EXISTS`. The real PostgreSQL-wire regression suite is opt-in through `AGENT_TEAM_SMART_TSDB_INTEGRATION_URL` and is skipped by default.

One bounded PostgreSQL pool serves the model: `max: 4`, thirty-second connection timeout, ten-second query timeout, thirty-second idle timeout, `allowExitOnIdle: true`, and a one-million SCRAM-iteration ceiling for smart-tsdb compatibility. Queries use named prepared statements, and each acquired session is released once.

Synchronization serializes through one tail promise, runs initially and then on an unref'd one-second timer by default, and also runs before a routed read. Every committed Team operation requests a background sync.

Host disposal of a dormant, explicitly constructed model stops the timer, drains the tail, ends the pool, and only then releases the ledger fence and closes the Domain. Environment startup never constructs it while support is paused.

Rollback is already in effect while support is paused: removing the dormant mode or setting it to `ledger` / `sqlite` keeps SQLite routing. Neither the ledger nor smart-tsdb data should be deleted; existing projection rows remain available for a later rebuild rather than becoming another authority.

## Multi-page notification regression
`npm run test:browser` includes four pages in the same BrowserContext (not four isolated connection pools), then a separate BrowserContext. It checks rendered Channels, cross-page messages, closing a page, leaving Team mode, and browser-originated member queries under a 3-second regression threshold. This is a small-fixture regression bound, not a production latency guarantee. The complete journey also checks recovery without a new commit after intentional network loss. Screenshots remain under `artifacts/browser/`, including desktop and 390×844 multi-page views.

For a focused run: `npm run test:browser -- -t "four same-origin"`. Run the complete suite before accepting a transport change. These checks do not certify cross-page drafts, navigation storage, private unread synchronization, or hidden-page automatic reading; assess those separately.

## Delivery checklist
- No shipped DSH defaults were changed accidentally.
- Package README, manifest, exports, and visible behavior agree.
- Remote changes were regenerated; no artifacts were hand-edited.
- Client changes have real composition or browser evidence, not only component tests.
- Reports contain only checks that actually ran.
- `git diff --check <base>..HEAD` passes on the delivered range.
- Live preview, UI preview, and browser replay do not switch modes implicitly.
- No API keys, profile credentials, temporary overlays/tests, or browser artifacts are committed.
