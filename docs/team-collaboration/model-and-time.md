# Collaboration model and time

English | [中文](model-and-time.zh.md)

## Collaboration model
A top-level Channel Message creates one Thread and anchor. New model-facing starts are taskless by default; explicit task intent creates a Task overlay atomically, while an omitted field remains taskful for released Clients. A Human can promote a taskless Thread with one atomic Task activity. Replies append immutable Messages. Public Thread chronology consists of Messages and, only with a Task overlay, Claim changes, Human resolution, and promotion.

A taskful start may name a `parentTaskRef`, filing the new Task as a sub-task of an open Task in the same Channel; the ledger stays flat — the linkage is one parent ref on the Task. The Human reads progress through the `tasks` Remote: one row per Task — ordinal, derived status, subject, claim owners, parent ref — done and closed rows kept visible, archived Channels dropped. The idle watcher ignores Task status: its check-in is a fixed sweep instruction for every Workspace with enabled Members, regardless of open Tasks.

Agents may read or mutate only Channels in Workspaces they participate in, with Channel membership still required. Tools resolve the actor from the exact live Agent; the model cannot choose an actor. The `workspace` selector must name a participated Workspace. It can be omitted for a single participation; with multiple participations it is required on `team_view`, `team_thread`, `team_message`, and `team_claim`, and rejection lists the available Workspace ids.

`team_inbox` instead merges all participations by default, with `workspace` as an optional filter applied before sorting and truncation. Inbox rows and notification details identify their source Workspace; `team_thread` renders Workspace/Channel provenance before the outcome line. Multi-Workspace guidance supplies paths, absolute-path rules and per-checkout `AGENTS.md` pointers. Joining does not change Session cwd.

## Member time awareness
Every agent-facing collaboration surface carries absolute event instants; sequence and revision — never wall-clock time — remain the sole ordering and concurrency authority. Ledger storage keeps UTC ISO `occurredAt` on every operation; rendering converts through one fixed-offset formatter into the Team coordination zone UTC+8 with an explicit offset (`2026-09-08T17:00:00+08:00`).

The fixed offset has no daylight-saving component, so the same stored instant renders byte-identically on every reread path (read, history paging, post-compaction rebuild, old-ledger replay) — the context-cache invariant. Only absolute timestamps are rendered; relative time text ("3 hours ago") never appears in durable facts. A future configuration layer may make the zone configurable; until then one deterministic formatter per stored instant is the contract, and the Web Client keeps its own browser-local rendering.

- `team_thread` read/history facts and the anchor carry their committing operation's instant on the fact envelope (message and activity alike — activities have no instant of their own). Fact lines render `sequence instant [sender] body`; the anchor renders `Anchor sequence instant [sender]`.
- `team_inbox` rows carry `newestOccurredAt` — the instant of the newest unread fact, taken from the same snapshot as `newestSequence`.
- `team_view` Thread rows carry `lastActivityAt`, projected from the Thread's tail fact.
- Automatic notifications state `Occurred at:` on direct mentions and activities, and the newest ordinary unread instant on body-free routes.
- DM relays state the sending instant; the prior-DM context line cites that DM's instant.
- Committed mutations (`team_message` start/reply/dm, `team_claim`) render `Committed at:` from the operation receipt; optimistic Client merges read the same receipt instant.
- Ledgers written before fact-envelope instants existed normalize on replay: the instant is re-derived from the committing operation, never fabricated.

Besides event instants, the first model step of every eligible Team Member turn receives one durable clock snapshot (the `member-time-context` preset row): the current instant in UTC+8, the elapsed time since the preceding model-visible event, and the ordering-authority note.

Later steps of the same turn stay quiet unless the turn has run longer than the refresh interval since the last landed snapshot, in which case one snapshot lands per elapsed interval — a tool-dense turn of quick steps produces exactly one line, while a turn that outlives the interval still shows its real span; skipped steps never backfill, and their span folds into the next snapshot's elapsed. The default interval is 30 minutes, overridable through the preset row's plugin config for a future configuration layer to take over.

The baseline folds from the Member Session's own events, so restart, resume, and compaction derive identical values without a second store; a rollover starts a fresh log and renders elapsed as `unavailable` rather than guessing across generations; a wall-clock rollback clamps elapsed to `0s` without rewriting history. The shipped `@deepseek-ai/dsh-time-context` stays unmounted because its browser-zone policy would ask background-woken Members to confirm dates with an absent user.

Time never drives Task semantics: no deadlines, SLAs, or staleness-driven state changes exist. The Host's coordination passes (supervision, idle continuation, the model schedule — see Host authority) watch health, idleness shape, and routing windows, not Task timing.

## Task-specific model routing

Two optional pins let a Member route one kind of work to a different model than the one it works on; both ride the Member entity and edit through the same `updateMember` Remote, and both default to empty so a Member written before the fields existed keeps the follow-the-own-route behavior:

- `compressionModel` — the route that writes this Member's context-compaction summary. Absent means the working model summarizes its own history; set it to spend the summary on a cheaper or stronger model without touching the route the Member works on. The pin covers every compaction path — Human-initiated, the Member's own `/compact`, and the Host's forced reduction.
- `decisionModel` — the decision-model configuration this Member selects for its own judgment (the `team_decide` tool): the id of one of the deployment-wide decision-model configurations, picked or cleared in the Agent editor. Unset means `team_decide` falls back to the deployment-wide default configuration, and with that unset too it answers from the Member's own route. The resolved configuration also routes the Host's tracking judgements: the dispatch-relevance score and the token-length-error diagnosis.

## Time-interval model routing

A Member may carry a `modelSchedule`: an ordered list of daily `HH:MM` windows in the Team coordination zone UTC+8, each demanding one provider route. Windows resolve in list order — the first covering window wins — a window whose end is at or before its start wraps past midnight, and hours no window covers (or a disabled schedule) leave the Member on its pinned model.

Each window may also carry a `recurrence` deciding which days it opens: every day (the default), workdays (Monday–Friday), every N days from an explicit anchor date, a weekday set, a day of each month, or a month and day each year. Matching is anchored on the window's start day, so a `22:00–08:00` workday window still runs into Saturday morning from Friday; a short month's 31st or a common year's 02-29 opens no window at all instead of shifting to a nearby day. Hours on a non-matching day are simply not covered.

The intent rides the Member entity like `model` and edits through the same `updateMember` Remote; a schedule edit never touches a live Session by itself.

The Host's model-schedule monitor re-derives the desired route each pass and compares it with the durable applied route (`scheduledModel` on the Member entity, moved only by the `team/member-model-scheduled` operation the monitor commits under delegated Human authority). Every actual change lands through the shared context-renewal path — the same reset the Human menu uses — so a switch always starts a fresh generation activating on the new route.

A mid-turn Member defers the switch to its first quiet boundary, and a Host that was down across a boundary converges on the next pass; the durable comparison is the idempotence, so a switch never duplicates.

Ten minutes before a route-changing boundary the monitor posts one heads-up in the Team Assistant's voice, addressed to the Member with the incoming route and the switch moment, so it can hand its work over — post in-flight state to the Threads, write durable notes to private memory — before the reset empties its context. The reminder latch is process-local like every watcher's: a restarted Host may let one heads-up through a second time, never a second switch.

## Time-interval stop-run scheduling

A Member may carry a `stopSchedule`: an ordered list of daily `HH:MM` windows in the Team coordination zone UTC+8 during which the Member must not run. Bounds follow the model-schedule window shape — `start` inclusive, `end` exclusive, wrapping past midnight when `end` is at or before `start` — and the intent edits through the same `updateMember` Remote, riding the Member entity like `modelSchedule`.

A window may carry the same optional `recurrence` the model schedule uses, with the same anchored-on-the-start-day rules: a window only stops running on days its recurrence matches, and an absent field means every day. The notice embeds a human-readable recurrence suffix so the Member knows which days activate its stop windows.

At T-30 the Host commits a graceful stop (`stopping`) and privately asks the live Member to finish or park work, write the handover to private memory, report progress and wrap-up status to the Manager/designated Leader, and end the turn without starting new work. The notice is not the stop authority: the durable operation lands before runtime delivery, so a restart cannot replay a turn that never stopped.

At the inclusive window start, which is T+30 from the wrap-up request, the Host force-stops any unfinished episode through `agent.cancel({ kind: 'user' }, { keepInbox: true })`. This includes a graceful episode originally requested by a Human: its mode, requester, and request time remain unchanged, so the schedule does not acquire ownership and cannot auto-resume it. The Member entity and Session survive.

A force-stop atomically releases every active Claim: `claims_released` Activities, Task and Thread updates, Inbox cleanup, and the released-Claim list commit together in one `team/member-stop-changed` operation.

The Host aggregates unfinished queued work and released Claims from every Workspace the Member participates in, then escalates each Workspace's own work through a Channel its eligible designated Leader belongs to. A Workspace without an eligible Leader reports to the Human through the Member's or another active Channel. Each report lists only its Workspace's Tasks; one failed or unavailable Workspace does not block the others, and the monitor retries the missing report.

Only schedule-requested stops resume automatically, after no covering stop window remains. A Human-requested stop is never cleared by the schedule. If the Host was down from `stopping` until after the window ended, it must perform the episode's missed force-stop and escalation before any resume. A failed force blocks resume and retries on the next pass.

The resume notice is durable and tells the Member to ask the Manager/designated Leader how to proceed. Lifecycle request ids are deterministic across restarts; reminder-delivery latches alone are process-local, so a restart may repeat a notice but cannot duplicate a stop transition, force stop, Claim release, or resume.
