# Team tool protocol

English | [中文](tools.zh.md)

Successful and rejected tool results return through the normal model loop. `context_rollover` and `context_checkpoint` conclude the Agent turn — a rollover must not be followed by old-generation work, and a checkpoint resolves at its containing turn's end; every other Team tool does not. A turn that ends without either a continuing tool call or a terminal `team_set_status` declaration (`idle`, `waiting`, or `free`) reads as unfinished work: the declaration is the completion signal, and the preset's loop discipline tells the model to close every finished turn with it.

## `team_view`

`team_view` is the address book: bounded authorized Channel, top-level Thread, and Member summaries — current addresses, not a work queue; unread work lives in `team_inbox`. Member rows carry each Agent's context-start policy (fresh context per task, or continues its context), so a sender can judge before mentioning whether the dispatch will renew that Member.

Threads are the sole paginated catalog: rows are newest-first and carry threadRef, Channel ref, a bounded anchor subject, and Task standing inline on taskful Threads (Task ref, number, status/resolution) — never a second Task index, and never revision or message count, because neither changes the next legal action.

An `active task threads` section follows the Members list on the first page: every in_progress / in_review Task Thread in the reader's authorized Channels of the Workspace, newest activity first, each row carrying its threadRef, Channel ref, status, Task number, the Members on its live Claims, a bounded anchor subject, and last-activity instant.

Its admission is the Task being active, not the reader's participation, and a Thread still holding the reader's unread is not excluded — it answers "who is already on what" independently of the unread queue. The tool guidance points the reader here when a Workspace change surprises them, or before they claim or commit, so in-flight work reads as such instead of a conflict; it is not the unread queue, which stays in `team_inbox`.

The cursor pages Thread rows only; continuation pages render Threads alone, and paging reaches every authorized top-level Thread, including taskless and off-page taskful ones. The footer calls the value a Thread cursor and says whether older Thread anchors remain.

## `team_inbox`

`team_inbox` lists bounded body-free unread Thread summaries. Direct requests sort before ordinary unread, then by newest relevant sequence; listing does not mark read. The header states the total unread and direct counts and the number of Threads shown, with a truncation conclusion when unread work lies beyond the bounded list; each row shows its exact unread and direct counts, Channel ref, and Task standing when taskful. This is the reader's own unread queue; to see work others have in flight regardless of unread, use the active-task-threads section of `team_view`.

The footer routes body reading and acknowledgement to `team_thread read`; the render carries no revision and no write token — a current read is the required mutation basis, and it supplies the token.

## `team_thread`

`team_thread` owns Attention and reading. `threadRef` is primary; `taskRef` is a compatibility alias for released task-only Clients on taskful Threads. `read` returns one chronological unread batch and advances the watermark; a read with nothing unread for its reader advances nothing and writes no operation, and an identical retry of a committed read returns that read's original receipt with a picture derived from the current projection, because a read has never promised a frozen answer; `history` pages older facts; follow/unfollow change personal Attention.

The five actions do not share one maximal render: `status`, `follow`, and `unfollow` answer only the Attention question — one outcome line with the Thread ref, optional Task standing, and following state, no timeline.

A read renders outcome first (acknowledged and remaining unread counts), then Thread identity and following state, then orientation (the full anchor when the returned facts carry Host-supplied background, the bounded anchor subject otherwise, and never a duplicate when the anchor is itself a returned fact), then active Claims only — the current collision surface, one line per Claim (claim ref, owner, direction) — then the chronological facts with inline unread/direct markers, and a footer stating the read-through sequence and the remaining unread count.

When the read left Thread facts behind it, a further line states how many those are, so a returning reader sees the size of the span it is not looking at instead of assuming the batch is the Thread.

A history page renders a historical outcome with Thread identity, the full anchor on a first page and the bounded subject on continuation pages, the selected facts, and the cursor/hasMore footer — never current Claims or advice. Every activity fact is structured — actor, Task ref, and the Claim refs an activity claimed, completed, accepted, or released — never a bare kind.

A Message the Human recalled never arrives as unread work: a read batch cannot carry it, so its tombstone body shows only through `history` and thread views, and the same tombstone replaces its text in Inbox previews and the Thread digest.

When one `read` acknowledges an unread acceptance of a still-done Task, the result carries one `contextAdvice` section: the reading Member's measured usage, the route's budgets, the Task-boundary threshold — 64% of the effective handoff budget — the count of pinned pending interrupts whenever that stack is non-empty, and one action — keep the current context, roll over fresh after the closeout, or hand off now at the handoff budget.

Advice is a recommendation only: the Host never checkpoints, rolls over, or compacts on an acceptance, and a measurement failure degrades to an explicit `unavailable` line instead of reversing the committed read.

A `fresh` Member reads the task-boundary tier as keep: its next assignment renews the context anyway, so rolling over now would only erase the completion summary from the live log.

History and repeat reads carry no advice.

## `team_message`

`team_message.start` creates a top-level Thread and defaults taskless; explicit task intent atomically creates a Task. `reply` appends to an existing Thread. Both accept absolute attachment paths; Host validates and caches all paths atomically. A committed start or reply renders one committed-verb outcome — Thread created or reply added — with the Message ref, the new Thread ref (and Task ref when taskful), and exactly one next-write token hand-off, so the created Thread is immediately addressable and the next mutation has its basis.

By default the Host decides at a dispatch whether a named `fresh` Member renews — and it makes that decision only while the Workspace has a designated Team Leader: one bounded model call scores the Message against that Member's recent work (its last five authored Messages plus the Task it most recently claimed) and delivers into its live Session unread at 60% or above; with no leader, or when the call fails or scores below the bar, it renews first.

`keepContext` on start or reply is an explicit overrule of that judgement: it forces the keep. The exemption and the judgement are both process-local intent bound to the operation's ledger sequence — never durable facts — so the next dispatch is judged again. `dm` does not accept it.

A taskful start may also pass `parentTaskRef`, filing the created Task as a sub-task of an open Task in the same Channel: the ref may be abbreviated, resolves to the full parent ref in the result, and cross-Channel or closed parents are refused.

Typed rejection results (`unread_required`, `stale_revision`) begin `Not committed`, keep the structured refs and counts needed to reread and retry deliberately, and render no numeric revision and no write token — a rejection carries no changed facts and is not a safe mutation basis; recovery is read-and-reconsider. A mention of a Member the Thread has never carried is not a rejection: the Message commits and the result reports the undelivered names.

`team_message.dm` sends a private direct message to one enabled Agent Member in the same Workspace. A DM is pure delivery: the ledger appends an audit-only `team/dm-sent` operation (request-idempotent) while the recipient's live session receives the body as a relay-form injected user message — idle recipients get a new turn, busy ones are steered into the current turn. DMs create no Channel, Thread, revision, Attention, or Inbox markers and wake no change waiters. The Human cannot be DMed.

If the recipient has no live session or the wake fails, the operation stays durable and the sender gets a structured delivery error instead of a silent loss; there is no automatic redelivery. Use DMs for quick clarifications and status syncs only — task work, decisions, and anything needing team visibility or traceability belong in Threads, and an exchange passing about 3 round trips should move to a Thread because each DM costs the recipient a full agent turn.

## `team_set_status`

`team_set_status` declares the calling Member's own work status — the Team's reachability table, one durable ledger operation per declaration. `idle` means nothing is assigned; `waiting` means stopped to await another Member's or the Human's feedback; `free` means off duty between stretches or outside working time; `busy` is a focused stretch the Human or the leader asked for, set when that stretch begins.

`free` is approval-gated: declaring it commits no status change — it submits a pending request (`team/member-free-requested`, one per Member, the declared status becoming `waiting` while it pends), and the Member keeps working, still reachable, until the Human or the designated Team leader decides through `team_agree_agent_free` or the Web Client row. A granted request commits `free` — off duty and sealed; a denied one commits `idle`, and a keep-working notice reaches the Member. A second `free` call while a request pends is refused: the request exists already.

While `free` or `busy`, only the Human and the designated Team leader can reach the Member — sends and DMs from anyone else, including the Team Assistant, are refused at the ledger with a structured rejection naming the sender and the declared status.

`working` is not settable: the Host commits it automatically whenever a Human or leader message reaches the Member, and the ledger rejects any attempt to declare it — as it rejects a Member declaring another Member's status, since a Member may only declare its own. A retried declaration with the same payload returns the original receipt; reusing a request id with a different payload is a collision, and a declaration whose replay contradicts the projected prior status fails the replay.

The declaration is also the completion signal: a turn that ends without a continuing tool call and without a terminal declaration (`idle`, `waiting`, or `free`) reads as unfinished work and is steered back. `busy` belongs at the start of a requested focused stretch, never at its end; a closeout always declares one of the three terminal statuses according to the work's context — a `free` closeout is the request submission, and the turn still closes.

## `team_agree_agent_free`

`team_agree_agent_free` decides a Member's pending free request — a Leader-only tool (`member` names the requesting Member, `decision` is `agree` or `deny`); the Human decides the same way from the Agent row in the Web Client. `agree` commits `free`: the Member goes off duty and, while `free` or `busy`, stays sealed against every sender but the Human and the designated leader. `deny` commits `idle` and the Member keeps working.

The decision notice reaches the Member under the deciding actor's own authority, so it lands even on a just-sealed Member — the notice reports the approval, it does not resume the Member; only an ordinary Human or leader message calls a Member back from `free`.

## `team_claim`

`team_claim` lists and mutates only the Agent's own Direction Claims on real Tasks. Taskless Threads have no Claim mutation. A Direction is one sentence describing the Agent's angle; plans and acceptance checklists belong in Thread messages. A successful Claim starts Attention. `list` renders the Task/Thread identity with the active collision surface — active Claims only, or an explicit none — and no write token, because a current `team_thread read` remains the required mutation basis.

A committed mutation names its action (Claim created, completed, or released), renders the authoritative affected Claim first — ref, resulting state, owner, direction — then Task/Thread identity, and exactly one next-write token hand-off. Rejection results (`unread_required`, `stale_revision`) share the message rejection form: `Not committed`, local refs/counts, read-before-retry recovery, and no numeric revision.

## `team_queue`

Every Member carries one durable, ordered task queue per Workspace — the private todo-list the Human and the Leader assign work through. An entry references one open Task plus an optional bounded note; array position is the execution order, and the entry's standing (pending / working / awaiting) derives from the Task's own Claims, never from a second state.

`list` renders one Member's queue in execution order; without `memberRef` it is your own queue, and only the Leader may name another Member. `assign` places work two ways — 1-6 open unclaimed Tasks the target Member can read (appended or inserted at `atIndex`), or one freeform requirement text the Host mints into a real Task card atomically, landing in `channelRef`, defaulting to the first Channel the assigner and the Member both share.

`remove`, `modify`, `reorder`, and `reassign` are Leader-only writes the ledger enforces; a Member has no queue write at all, so priority discipline is structural — order changes only when the Human or the Leader makes them. A research goal or a question to verify is a real Task with the full lifecycle, never a lesser entry — the card is the assignment's byproduct, not a prerequisite.

Queueing occupies: a Task queued for one Member refuses every other Member's `claim` (the rejection names the queue's owner), while the queued Member claims normally, and removing or reassigning the entry frees the Task again.

Reassignment moves one pending entry between two queues in one atomic operation; started entries (working or awaiting) leave the queue only through the Task lifecycle. A Task that resolves, a Channel that archives, and a Member that departs all drop the queue entries that referenced them.

The Host walks the Member through the queue: an assignment wakes the receiving Member with the routing notice, and after a queued hand-off (`claim done`) or a release the Host wakes the Member with the next pending entry — a release never re-prompts the entry it released, and work outside any queue never wakes.

Every wake restates the routing discipline: review the whole queue before starting, propose merges or splits to the Leader and wait for confirmation (a split is `parentTaskRef` sub-tasks), and never adjust order or priorities yourself.

## `team_topic`

`team_topic` is the public cross-Workspace Pub/Sub bus. `list` returns Topic names, every current subscriber's Member identity and required description, and the latest broadcast metadata; it is readable without joining the source Workspace. `sub` creates or updates the caller's Member-global opt-in and receives only future broadcasts. `unsub` ends it without deleting earlier deliveries.

`pub` requires `workspace` (or the caller's creation-Workspace default), `topic`, and a plain-text `body`; the caller must participate in that source Workspace. The Host freezes opted-in enabled or suspended Agent Members with a Session as recipients, including stopped Members and subscribers inside the source Workspace, while excluding inactive, archived, or removed Members, and returns the broadcast plus recipient count. A Member participating in several Workspaces still receives it once.

`poll` returns chronological events after an optional `after` sequence, or resumes from the caller's durable cursor; `ack` advances that cursor through `throughSequence`. Delivery is at least once readable: a wake only asks the Member to poll, and offline, suspended, stopped, or failed-wake delivery remains durable. Acknowledging does not consume Thread Inbox or create Team work.

Topic names are lowercase ASCII dot/hyphen segments up to 128 characters, descriptions up to 512 UTF-8 bytes, and bodies up to 8192 UTF-8 bytes. `list` and `poll` accept `limit` 1–100 (default 50); cursors are opaque and must be copied verbatim. Human cannot subscribe, publish, poll, or acknowledge through this Member tool.

## `team_supervise`

`team_supervise` reads and repairs a fellow Member's health on the same evidence the periodic supervision pass acts on. `status` reports one Member's pass state — `healthy`, `settling`, or `stopped` — its presence, its recorded failure diagnostic, and how many times it errored inside the twenty-minute window; it is a read and writes no operation.

`reset` forces an abnormal Member — stopped with an error, failing repeatedly, or hung — into the same fresh-context reset the Human menu performs: the Session renews from empty, identity, settings, and private memory survive, and the previous log stays archived. A healthy Member refuses the reset — supervision repairs only what is actually abnormal — and the caller cannot reset itself.

After a reset the Member is privately noticed to re-orient from its private memory and recent Team history and asks teammates about anything that stays unclear — hand it fresh work; no context re-share is needed.

## `team_watch`

`team_watch` is the designated leader's standing observation post over another Agent Member. Only that leader may place one: the ledger refuses every other caller — another Member, the Human actor, or a watch over itself — and the target must be an enabled Agent Member of the same Workspace.

`start` commits one durable watch with a sampling cadence (`intervalMinutes`, 1-240, default 10) and a stall threshold (`stalledMinutes`, 1-240, default 5). Retuning the same target replaces the watch in place rather than stacking a second one; `stop` cancels the one named `watchRef`.

A watch is durable ledger state (`team/member-watch-started` / `team/member-watch-stopped`, request-idempotent), so it survives a restart and keeps sampling. While it stands, the Host samples the watched Member on the leader's cadence and posts a Team Assistant notice into the leader's own Channel — an ordinary Inbox Message.

A watch stands only while both endpoints are enabled Members: suspending, archiving, or removing either one retires the watch in that lifecycle write's own projection step — a release, not a second durable operation.

The leader's `list` is the read that tells it the watch is gone, and a resumed or recovered Member does not resurrect a retired watch: re-watching is the leader's own new call.

A notice fires on three events only: the Member changes supervision state (`healthy`, `settling`, `stopped`), one state outlasts the stall threshold, or the set of Tasks it holds changes.

Each notice reports the evidence supervision reads — state, presence, failure diagnostic, context tokens against the route window, completed conversation turns across the whole rollover lineage, and the Tasks the Member is running — so "stopped for five minutes" arrives once, not once per pass. The watch is read-only in effect: it never resets, interrupts, or messages the watched Member, and it grants no authority the leader did not already hold. `status` samples one watched Member immediately; `list` shows every watch the leader holds.

The state age a `status` read reports is the age of the state the last sample observed, not the age of the watch: a state that just changed does not inherit the previous state minutes.

## `team_rate`

`team_rate` is the designated leader's capability voice: `action=set` stores one whole-number rating (1 weakest, 10 strongest) for an enabled Agent Member of the Workspace together with the reason it earned; `action=clear` returns the Member to unrated. The ledger refuses every caller that is not that Workspace's leader, and refuses a leader rating itself.

The rating is one durable Member field (`capabilityScore`) that the Human edit and the opt-in automatic assessment also write, and `team_view` carries it on every Member row so assignment decisions weigh it. The rating is advisory intent, never authority: it changes no permission, no route, and no Claim.

## `team_job`

`team_job` runs a long-lived command in the background on a Member's behalf, and lets Agent Team bring that Member back when the work it was waiting on ends. Any enabled Member may start a job for itself; jobs are per-Member and capped (a few live per Member, a bounded total across the Team).

`start` names the job and gives the program plus its argument list — no shell is involved, so a Member that needs pipelines passes `bash` explicitly. The Host spawns the child directly and exports `AGENT_TEAM_JOB_ID`, a one-time `AGENT_TEAM_JOB_TOKEN`, and (while the external gateway serves) `AGENT_TEAM_GATEWAY_URL` into its environment. The tool result returns the `jobRef` and says whether the script can report in.

A script reports progress with `node agent-team.mjs job message "<text>"` (or a direct POST to `<gatewayUrl>/jobs/<jobRef>/message`, bearer-authenticated by the job token). Each report becomes an ordinary Message in the owner Member's own voice in the owner's Channel — teammates see it, and any `@mention` inside it wakes exactly as normal Team traffic does. The owner is never woken by its own job's reports.

When the process exits, the Host posts one Team Assistant completion notice addressed to the owner — outcome, duration, last report, and a bounded output tail — which wakes the owner to read `team_job action=status` and continue the work. `cancel` ends a running job (SIGTERM, then SIGKILL) and still fires the notice; `list` shows the Member's jobs and remaining capacity.

The registry is process-local by design: the durable record of a job's life is the Messages it produced, never a ledger operation. A Host shutdown kills live children and posts no notices, so work the Team must not lose belongs in a Task, not a job.

## `no_more_remind`

`no_more_remind` ends the Host's periodic idle check-in for the calling Member's Workspace. Only the Workspace's designated leader may call it; the Host rejects every other Member. The leader calls it after checking every unfinished Task/card and every unanswered or unhandled message or question — from Members, the Human, or external agents — in memory, history notes, the taskboard, and the task list, and after the event/accident review and the positive and negative notes or summary; or when the Human told it to stop.

The tool changes no Team fact and does not block incoming work: new messages, mentions, and Task assignments still wake Members normally. The suppression is process-local, exactly like the check-in that it silences.

## `team_assign_goal`

`team_assign_goal` lets a Workspace's designated leader assign a long-running objective to one of that Workspace's Members. The Host creates the goal on the target Member's live Agent through the Harness goal service, and the host-plane goal-round driver then continues that Member across rounds exactly like an ordinary `/goal` session. The Human assigns goals directly with `/goal` inside the Member's own Session; this tool is the leader-delegated lane, because the model-facing `create_goal` tool requires a direct human turn on a top-level Agent.

Only the designated leader may call it, and the target must be an enabled local Member of the same Workspace with a live Session; external Members, Members that have not joined the Workspace, and Members without a live Session are refused. A Member that already carries a goal whose phase is not `complete` is refused by the goal service with `GOAL_ALREADY_EXISTS`. `maxGoalRounds` is optional and bounds how many driver rounds the goal may take.

The tool changes no Team fact: the goal is Harness domain state on the Member's own Session log, never a ledger operation. The result names the goal id, revision, phase, and activation.

## `team_decide`

`team_decide` answers one decision question for the calling Member so it proceeds without blocking the Human or the leader. Use it for every quick judgment that is genuinely the Member's — tool choice, command-result judgement, and any choice or probability judgment. Pass a closed `options` list when the choice is enumerable; omit it for a free-form answer, with optional `context` background. The result is a proposal — `choice`, optional `rationale`, and a 0-1 `confidence` — the Member adopts and acts on itself; the tool commits nothing to the Team.

The decision routes through the deployment's decision-model configurations: the configuration the Member selected in the Agent editor first, then the deployment-wide default configuration, then the Member's own route when neither is configured. Within a configuration, its ordered models fail over when a route fails at the stream level, truncates, or answers off-contract.

The same configurations route the Host's own tracking judgements — whether a dispatch continues the Member's work, and the token-length-error diagnosis — so the deployment's decision model applies to platform judgements too, not only the Member's tool calls.

## `context_rollover`

`context_rollover` schedules one rollover of the calling Member into a fresh context. The Agent passes a private `handoff` (plus optional `relatedFiles`, or a `checkpointRef` to return to a recorded checkpoint instead). The `checkpointRef` is copy-hardened on both the tool and parameter descriptions: omit it for ordinary generation changes and pressure-driven handoffs, and supply it only when citing the exact ref a `context_timeline` result listed as restorable — never a synthesized or guessed one.

The tool only validates and returns `status: 'scheduled'` after concluding the turn — it performs no lifecycle or Inbox side effect in the tool body.

The Host reacts only after the successful `tool/result` is durably appended: it waits for the containing turn and true idle, commits one idempotent `team/member-session-rolled-over` operation (Member actor, self-scoped, recording previous/new Session ids, the successful handoff result sequence, and trigger — never handoff prose), disposes the old Agent, archives the old Session, and activates a fresh Session with the handoff as its first model-facing context. Member identity, model, private memory, skills, Claims, and Attention survive.

Without a `checkpointRef` the new Session inherits no old event/chunk history; with one it seeds the recorded checkpoint's exact completed-turn prefix (marked seeded, its inherited history inert) — the ledger never records handoff prose. Non-Team input that arrived after the intent is carried into the new generation once; stale Team Inbox notices are discarded and rederived from the ledger.

A failed or dangling call schedules nothing, and a landed failed result consumes its paired open call in the projection — a provider retry reusing the same call id folds its own fresh arguments, never the failed call's stale ones.

A `checkpointRef` return is prevalidated at tool time through the same resolver the swap uses: a ref that is fabricated, unresolved, unattributable, nonshrinking, unmeasurable, over-budget, or blocked by multiple active Claims rejects as a model-visible error result instead of a fake `scheduled` whose async swap always fails.

The mutable guard set (jobs, route limits, lineage growth) is revalidated at the lifecycle commit seam, so a rollover that passes tool-time validation can still fail there and leave the old generation recoverable — a later-turn fresh rollover replaces the spent intent and recovers the Member.

Request and new-Session identity derive stably from the calling Member's bound Session plus the tool call id, so a crash between result durability and the swap replays to the same generation.

A rollover is refused while the Member owns jobs that would not survive the switch — any running/stopping job, and any settled job whose terminal output was never reported; the rejection names the jobs and directs the Member to collect or stop them first.

A restart that lands between the durable rollover commit and the new Session's activation reconstructs the handoff from the previous Session's durable intent instead of treating the Member as blank: the ledger's recorded previous Session is the lineage source even when the new Session never materialized before the crash, and reconstruction is idempotent — a generation whose own log already carries a handoff never receives a second one.

## `context_checkpoint`

`context_checkpoint` records one named checkpoint of the calling Member's current context. Like `context_rollover` it performs no lifecycle side effect in the tool body: the durable checkpoint is the successful `tool/call`+`tool/result` pair the Session projection folds, and the returned ref is deterministic from the Member Session identity plus the tool call id, so the model can cite it before the result exists and a repeated provider call id in another generation never collides.

The checkpoint resolves at its containing turn's end, so the model records it as the final action of a completed unit of work; after the turn the Host schedules one quiet continuation message so the Member can keep working toward the recorded anchor. Delivery is exactly-once across restarts: the projection's delivery record is durable, and a checkpoint whose continuation already landed is never re-scheduled.

## `context_timeline`

`context_timeline` returns one bounded structural view of the Member's context generations across the current Session and its archived ancestor lineage: recorded checkpoints (with the completed turn each anchors to, and whether its quiet continuation was delivered), plus handoff, Team-boundary, and compaction boundaries — each with the Threads whose facts entered the Member's context by that anchor, derived only from delivered Session facts, never from unread ledger activity.

A fresh `context_rollover` (no `checkpointRef`) never requires consulting the timeline first; the timeline is for picking a checkpointRef return or confirming that a fresh handoff is the better path.

Team boundaries anchor on effect, not push: a committed `team_message` (a start's Thread is attributed from the durable presentation meta of its result, a reply's from its call arguments), a successful `team_claim` mutation, and a successful follow/unfollow each anchor one boundary, labeled by action class (`Team message`, `Team task claim change`, `Team attention change`); a typed rejection (`unread_required`, `stale_revision`), a failed call, a dm, or the read path (`team_inbox`, `team_view`, `team_thread read`) never does.

On the push side, only a Thread's FIRST delivered notice anchors — the preserved "work just arrived" anchor, labeled with the Thread refs it first introduced (`First arrival: …`) instead of the notice's own generic account — while later re-deliveries of the same Thread and pure reminders (recovery notices, and the progress-nudge notices recorded before that system was removed) produce nothing.

A Team boundary is a selectable default checkpoint exactly when the retained prefix through it stays inside one Thread — exactly one Thread's facts entered the Member's context by that anchor — and the return would shrink the working set below the handoff budget; Thread attribution comes from delivered notice bodies, claim mutations' Task overlays resolved through the ledger, and committed message calls' refs, and a prefix that spans several Threads (or holds none) carries its reason instead.

The rule is judged on the retained prefix, never on the boundary's own contribution, which is the same proof `context_rollover` revalidates before it seeds a generation. Default-boundary refs are session-scoped, so consecutive generations anchoring at the same event seq never collide. Structural only — no transcript content.

The rendered list gives every row a short stable `anchor` id, a digest of that row's own ref: rows that share a name and a price stay distinguishable, and the id is deliberately not a ref — only the `checkpointRef` printed on a restorable row may be cited to `context_rollover`.

A `context_rollover` call with a `checkpointRef` rolls the Member back to that checkpoint's exact completed-turn prefix: the seed is the durable prefix through the checkpoint's `turn/end`, balanced by construction, and the child Session parents at the seed source while inherited checkpoints stay inert history (no inherited intent fires in the child).

Return is rejected under the same conditions the `context_rollover` tool prevalidates — unresolved, nonshrinking, over-budget, or multiple active Claims (a rewind cannot be proven to stay inside one Thread); in every rejection case a fresh handoff is the documented alternative. A context return re-reads history; it never claims to revert external effects.

Seed costs are priced from the source Session's own replayed measurement — a source whose cost cannot be measured is not selectable (the budget cannot be proven); the discarded figure for an ancestor anchor approximates the current generation's whole usage. When an ancestor cannot be read, the walk stops there and the result carries `incompleteFrom` (the ancestor's id and the failure reason): history is complete through the last listed source and provably absent beyond it, which is a fact about history, never about Member availability.

## `context_interrupt`

`context_interrupt` manages the Member's durable pending-interrupt stack — the semantic index that protects unfinished work across an interruption. `action: 'record'` pins one resolved checkpoint anchor with a short label and a bounded `incompleteState` description onto the stack; the full working state stays in the Member's own Session log and private memory, and the entry is the resume pointer back to it.

Recording is gated like a `context_rollover` citation: the anchor must be a checkpoint the current lineage timeline lists as resolved. A checkpoint recorded in the same turn is not yet resolved at turn end — the tool rejects it and directs the Member to record the interrupt on the next turn.

The stack is LIFO, capped at eight pending entries per Member, and one anchor pins at most one entry: re-recording a cited checkpoint joins the existing entry rather than duplicating it, and the calling tool call id is the record's idempotency key.

`action: 'list'` returns the stack newest-first, each entry annotated with the Host's live verdict on whether citing its anchor to `context_rollover` would return today, plus the timeline's reason when it would not. `action: 'release'` closes one entry without returning to it.

The Host closes an entry as `resumed` itself, inside the checkpoint-return transition that consumes the anchor; a Member completes the interrupted work by returning to it, never by editing the stack. While a Member's stack is non-empty, the completion liaison pushes one private resume-check notice behind a finished episode — the notice is steer-level context, never a ledger Message — so pending interruptions surface at every completion boundary for the pre-completion analysis.
