# Mutation fences and boundaries

English | [中文](boundaries.zh.md)

## Mutation fences
Existing-Thread public mutations require the current next-write token in `baseRevision` — an opaque copy-through value, not a fact about the Thread: the model copies the latest explicitly rendered value verbatim and never increments, derives, compares, or cites it. The token appears on exactly two surfaces: a `team_thread read` that leaves no unread remaining, and a committed public mutation (`team_message` start/reply, `team_claim` mutation) whose result returns the resulting Thread state.

It is absent from `team_view`, `team_inbox`, `team_thread status/follow/unfollow/history`, `team_claim list`, partial reads, and every typed rejection — a fresh-looking token there would invite a blind retry.

Host checks: (1) relevant unread must be read, otherwise `unread_required`; (2) the token must match the current Thread revision, otherwise `stale_revision`; (3) closed Tasks reject replies, Claims, and new Attention. Taskless Threads have no Claim or Task-resolution mutation. These are normal collaboration outcomes, not infrastructure failures; there is no force-send or unread bypass. A rejected mutation renders no token; recovery is always read the Thread and reconsider.

Human close releases active Claims and ends Attention. Reopen restores an open Task but not previous Attention periods.

## Human Remote boundary
The Human Client uses `readThread`, `threadHistory`, `threadObservations`, and `changes`, and it consumes the Host's Human Inbox slice in two Human-facing forms: the Channel page's refresh rebuilds its per-Thread unread map from one Inbox call per visible Workspace, and the toast polls the same slice to announce direct arrivals and land Threads. There is no Inbox page and no sidebar badge left to merge into.

The slice names no archived Channel's Threads: archival ends participation as well as notification. An Agent's Inbox receives the queue alone. Neither Human surface acknowledges anything — only a durable Thread read consumes a mention marker. `threadObservations` feeds the Thread composer's mention ranking (current followers first); the observation history itself stays unrendered. Browser storage keeps navigation mode, Workspace selection, and the Tasks and Message center page positions (navigation facts, not unread facts); unread, Attention, revisions, and observations remain Host-owned.

The Client merges the per-Workspace Inbox calls in the Client; there is no home-level Inbox ledger or Remote.

Task resolution is Human-only and comes in two shapes: the single `changeTask` the Thread page offers and the batch `changeTasks` the Tasks board offers — one call per Workspace resolving several Tasks in one Host turn over `accept`, `close`, or `reopen`, each Task committing its own durable operation under a request id derived from the batch's, so a retried batch replays idempotently. A single-card board move is the batch with one Task in it.

The batch deliberately forgoes the unread fence: the selection is made from the Host's own Task-list projection, so demanding a Thread read per Task would defeat it, while each Task still upholds its own terminal state — an already-resolved Task reports back as `already_resolved` instead of failing its batch, and one rejected Task never blocks the rest.

The Human's own Messages stay corrigible after delivery: `editMessage` re-stamps one sent Message's body — same author and instant, one Thread revision — and re-delivers the correction to the Members that already read the old body as a fresh direct marker, while Members that never read it keep their original marker; `recallMessage` retracts or deletes it, leaving the body as ledger audit only.

Committing either mutation first force-stops the Members currently executing that Message — the Host cancels their running turn with the inbox kept, so their other queued work continues — and an executor idle at the commit is woken or steered with a plain-language notice instead.

The Human Topic page is the only Human Topic control surface. It reads `topics` and `topicBroadcasts` globally and calls only `revokeTopicSubscription`; the Host injects the Human actor, so request data cannot impersonate an Agent. Revocation is confirmed and non-optimistic, affects future recipient snapshots only, and leaves earlier broadcasts readable. There is no Human subscribe, publish, poll, or acknowledgement Remote.

## Stopped Member boundary

`changeMemberStopState` is the Human-only `stop` / `stop-now` / `continue` Remote. The ledger stores the optional `stopState` on the Member before any runtime notice or cancellation. Its durable fields are `mode` (`graceful` or `immediate`), `phase` (`stopping` or `stopped`), `requestedBy` (`human` or `schedule`), and `requestedAt`:

- `stop` starts graceful `stopping`; the private notice asks for wrap-up, and the Host commits `stopped` at the actual turn boundary while preserving the episode's graceful mode.
- `stop-now` requests immediate `stopped` and cancels the live turn while keeping the inbox; a new episode starts in immediate mode.
- `continue` clears the state without resetting, renewing, archiving, replacing, or waking the Session.

Within one stop episode, escalation preserves its original mode, requester, and request time even though the action is immediate. The exception is a Human `stop-now` taking over a schedule-created `stopping` episode: it starts an immediate, Human-owned episode with a new request time, so a queued schedule force cannot overwrite the takeover. Requests are idempotent by request id, and an already-stopped Member cannot regress to `stopping`.

Reaching `stopped` releases every active Claim atomically, including public Activities, Task/Thread changes, and Inbox cleanup. Graceful `stopping` retains Claims while winding down, and Continue releases none. Recover and context-renewal paths refuse a Member carrying `stopState` until that same Session is continued.

While either phase exists, the ledger rejects every non-Human sender, including Team Assistant and peer Members, regardless of a designated-Leader exception. During graceful `stopping`, the Member retains its own Team-operation authority for reading, reporting, replying, completing or releasing Claims, and declaring status; `stopped` rejects every Member operation. The runtime admission fence independently rejects background, peer, Assistant, job, and other non-Human wakes; a scheduled-stop reminder is the narrowly allowed graceful-stop runtime notice, not a wake to do new work.

Only a direct Human prompt or a Human Channel send automatically continues a stopped/stopping target. The direct prompt must name the live Session and clears `stopState` before the same prompt wakes it; Human Channel delivery resolves explicit recipients, body mentions, and `@all`, clears stopped direct targets before normal delivery, and uses deterministic request ids.

Channel delivery may resume a Member through any Workspace they participate in, not only their default Workspace. Continue remains a no-wake action; a Human message is the separate continuation authority. Stop schedules may clear only state requested by `schedule` — their lifecycle lives in [model and time](model-and-time.md#time-interval-stop-run-scheduling).

## Team Member context boundary
The explicit `team-member` preset contains coding tools, background jobs, the skill loader tool, todo, compaction, the fourteen Team tools, Workspace instruction discovery, and private-memory context. Harness `agent-instructions` remains the sole loader for `AGENTS.md`/`CLAUDE.md`. Each Member private root has `memory.md`, `notes/`, and `skills/`; only a bounded 16 KiB escaped reference index is injected, and the block states its current usage as `X.X KiB / 16 KiB` with a percentage. Memory can be stale and never overrides Workspace instructions, Human input, or durable Team facts.

Do not store credentials, sensitive data, guesses, chat logs, or facts already owned by the ledger.

The persona states the private-space physical facts (the injected absolute paths, never cwd-relative ones, the memory/notes discipline, and the reusable-assets boundary), plus one concise paragraph of context-management guidance: keep the active context the smallest sufficient working set, record a checkpoint before a risky phase and return to it through `context_rollover` when a phase collapses, roll fresh through `context_rollover` when history stops paying for itself (persisting anything worth keeping to private memory/notes first), that a context change never rolls back external effects, and to bridge current state in the handoff.

All skill craft — what deserves to be a skill, directory-form layout, writing quality, credentials — lives in the bundled `member-skill-manager` meta skill, whose description routes skill-management work to itself; loading any skill stays the Member's own judgment per task.
