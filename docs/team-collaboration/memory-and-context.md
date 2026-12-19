# Memory, context pressure, and notifications

English | [中文](memory-and-context.zh.md)

## Member memory upkeep
`memory.md` is a bounded routing index rather than a store: identity and role, durable rules that must bind every step, what is in hand, and one line per topic cluster, while `notes/` is read on demand and never injected. Members hold the index well under 8 KiB against the 16 KiB hard ceiling — past it the index is not injected at all, and the block always states its own usage.

Upkeep craft (what earns a line, the three tiers, compaction and demotion) is owned by the bundled `member-memory-manager` core skill, on the same pattern as skill craft in `member-skill-manager`; the persona carries only the resident rule that the index stays bounded and that detail lives in the note it names, and a Member's first-run `memory.md` scaffold states the same sections.

## Context pressure ownership
The Host keeps context pressure program-managed in stages. A Member still manages its own context through `context_rollover` and `context_checkpoint`; besides the provider-overflow rescue below, the staged pressure policy, and the Member's own explicit choice, the Host runs no other compaction. The same policy serves delegated children: the `team-subagent` preset mounts it beside the compaction engine, so a child the Member-activation wiring never reaches is pressure-managed identically.

The budget thresholds the Member reads on demand — the `contextAdvice` section on an unread accept read, the `context_timeline` tool, and the checkpoint-return guard — still derive from the Member's live routed selection (the selection captured for the current step when it entered prompt assembly, its current selection otherwise) resolved through the LLM service, priced from the route's own model information rather than fixed product caps.

The hard limit is the context window minus an output reserve (the route's disclosed default per-request output cap, floored at 16K), and the handoff budget subtracts a further handoff reserve of `max(8K, 4% of the window)`.

The staged pressure policy owns the Team's program-driven triggers. Once an Agent's measured usage reaches the hint ratio of its routed model's window — the deployment-wide default `0.8`, or a per-Member `compactionHintRatio` override — the Host injects one advisory compaction hint into each step, telling the Agent that compaction is program-managed and what keeps the reduction lossless.

The force trigger reserves headroom for the reduction itself: once the remaining window headroom falls below the engine's compression budget plus a fixed 5K buffer — equivalently, once usage exceeds `(window − (compressionBudget + 5K)) / window` — the Host forces one reduction that keeps the most recent three conversation requests verbatim and summarizes everything before them; when the engine discloses no compression budget, the `forcedCompactionRatio` (deployment default `0.95`, overridable per Member) is the fallback trigger.

In the keep-recent reduction, injected context messages — workspace instructions, skill catalogs, memory blocks, hints — never consume a retained request slot, because their producers re-provide them when shadowed.

Both tiers are limited to one action per pressure episode (one hint, one forced compaction), re-armed by a successful response or usage dropping below the hint ratio, since each surface rewrite invalidates the provider prompt cache; forced reduction closes its episode only when the surface actually changed: failed or no-op attempts retry on the next step with a grown compressed head — one fewer retained request, floor one — so the uncompressed tail rides after the checkpoint summary, and delegated children re-arm every round; a ratio outside `(0, 1]` disables its tier.

Every compaction archives the shadowed region's originals before the checkpoint replaces them: one JSONL file per compaction — one message per line — plus a file-level `index.jsonl`, under the Member's `compaction-archive/` directory beside `memory.md` (a delegated child archives under the bundle's shared archive root with its sanitized Session id).

The committed checkpoint carries a deterministic one-line recall pointer naming that address, and the standing private-memory block lists the archive directory too, so the recall address is in context even between compactions. Recall is delegated: the Agent reads the JSONL files directly, or through an externally configured memory MCP when the operator has one — the bundle owns no recall tool — and an archive failure degrades the compaction to summary-only recall instead of failing it.

An interrupted compaction — a process restart mid-summarization — used to leave an unmatched `compaction/start` holding the session's compaction lock, so every later reduction was rejected as busy forever; the pressure policy now closes such a stale bracket (appending the matching log-only `compaction/end`) before weighing the tiers, idempotently per bracket and never gating the step, while a cleanly closed bracket or one a newer session-seed already re-parented is left alone.

When the trigger cannot decide — the Agent's route cannot be measured against a window, or the Agent's preset supplies no compaction service — it reports the reason once per pressure episode instead of skipping every step in silence.

The same keep-recent reduction is the truncation tier: a turn that ended at the output-token cap (`turn/end` reason `max-tokens`) earns one program-forced keep-recent reduction once the driver is quiescent — armed while the Agent is idle, where it lands at the Agent's next pre-step boundary, before that attempt's first model request — so the next round starts with headroom without the Member deciding to compact.

The same reduction is also the stop tier for Members and delegated children alike: a turn that ended without completing cleanly — a provider error, a block, or an abort — earns it while the measured context is hot (at or above the hint ratio), so a failure never leaves the context that killed it in place for the next attempt. It is also the reactive path the token-length error diagnosis calls for a Member without an explicit `compressionModel`, letting the Member-scoped engine resolve the summarizer to the Member's own routed model.

The Member-scoped engine sizes the one-shot summary's generation budget to the routed window: the summary request replays the whole conversation beside the checkpoint instruction and tool schemas, so the budget is capped to the headroom the window leaves after that replay — floored so the checkpoint stays useful — and a compression near the window's top is never rejected before a single token lands.

When the provider's own tokenizer prices the replayed conversation higher than the density heuristic and still rejects the summary request as over its window, the engine shrinks the replay — keeping the most recent tail — and retries up to twice, refitting the generation budget each time, before surfacing the failure; estimator drift therefore never deadlocks a compression.

When the conversation itself grew past its window, the oldest replayed messages drop until the request fits: the checkpoint prioritizes current state, so a summary sized from the recent tail still compacts an overgrown context.

A derived `monitoring` projection rides the same Host-side Member state for the Client's roster: true while a Member is not actively running a turn but still owns live child work — a Team background job, a Session-owned background job, or a running subagent — so the Client can tell "idle but supervising" apart from genuinely idle; it is a projection only, never persisted, and the declared work-status vocabulary is unchanged.

Supervision's whole progress judgment is the plain failure streak: three consecutive `agent/error` turns with no clean turn between them open the coercion chain's fresh-context reset — the Member keeps its identity, private memory, and Channels, and re-orients from them. No failure diagnostic is classified: the rolling-window failure-rate lane, the abnormal-stop bring-up budget, and the hung-Member detection keep their own lanes beside the streak.

A provider context-overflow refusal gets one bounded compact-and-retry sequence per open failure chain before surfacing, re-armed only by a successful request — each surface rewrite invalidates the provider's prompt cache, so a compaction loop would re-prefill the whole context per request. A lane whose routed proxy owns compression (the `dsh_compaction_refused` rejection) never retries: its overflows surface as ordinary failures for the streak to judge.

A route whose window cannot be measured is an explicit rejection, never a silent over-limit submission. Accepted-Task auto compaction is retired: the overflow rescue, the staged compaction pressure, and the Member's own explicit choice are the Host compaction triggers.

## Interrupt stack and continuation
The pending-interrupt stack is the durable memory of interrupted work: one Host operation pair (`team/member-interrupt-recorded`, `team/member-interrupt-resolved`) on the same append-only ledger, projected into a per-Member LIFO stack of at most eight pending entries, one per checkpoint anchor. An entry pins a resolved checkpoint ref plus a bounded label and `incompleteState`; the full working state never enters the ledger — it stays in the Member's Session log and private memory, and the entry is only the resume pointer.

Replay rebuilds the stack from the operations; there is no second store.

A `context_rollover` seeded from a pinned checkpoint closes that entry as `resumed` inside the same serialized transition — the ledger writes the resolve itself, keyed to the new Session id, so a retried or crash-recovered transition replays to the same single close. `released` entries close without a return: by the Member through `context_interrupt`, or by the Human through the Client row menu.

Pre-completion analysis rides the completion liaison: while a Member's stack is non-empty, a finished episode earns one private resume-check notice (steer context, never a ledger Message), and the persona contract has the Member report the completion first, then walk the stack newest-first — return to each restorable anchor, and for an anchor the timeline no longer proves, take a fresh handoff and release the entry.

A candidate new task is checked against other Members' active Claims first; strongly related work continues directly, otherwise it is written into private memory before the Member resets its own context.

Prompt-cache discipline is the same machinery seen from the cost side: a checkpoint-return seed is the source log's exact prefix — node-zero system prompt, injected instructions, and tool history included — so Harness reassembly commits no new prompt text when nothing changed. The transition also carries the retiring generation's model selection, keeping route variables stable across the handoff.

Every fresh generation — a 重置 (reset), a fresh rollover, a crash-recovered renewal, a checkpoint return — also carries the retiring generation's system prompt verbatim instead of reassembling it: the renewal captures the retired generation's head prompt (everything its requests carried before the first user message) and the fresh generation freezes its assembly to those bytes as one literal carried section.

Plugin and MCP section drift between the two assemblies can therefore never void the provider prefix cache on the first request. A checkpoint return derives its carry from the seed prefix itself — the era the replayed history is consistent with.

The carried section is protected against drops and shows in the Prompt dialog as what the model actually gets. The freeze releases on any live prompt-shaping edit (tool policy, role paragraph, section drops), because the Human's edit must reach the model; the next renewal then captures the rebuilt prompt, so every later generation stays byte-stable again. A stored Session with no readable head prompt degrades to a normal rebuild, never to a blocked activation.

Output-token cost awareness is a separate, less-frequent surface, outside the instruction assembly. A Host-only session projection folds the Session's Assistant usage into latest and cumulative output; the token-context plugin folds the Session's own events and, on a turn's first step, lands one user/message snapshot — result-only figures plus a cost-saving reminder — only once cumulative output grew by a delta (default 100,000). As a user/message it never touches the system head, so the provider prefix cache keeps hitting; the cost is Session state, never a ledger record.

A `fresh` rollover likewise keeps injected surfaces deduplicated; a Member rewrites its memory index or restates carried content only when the fact actually changed.

## Agent notification boundary
Host derives bounded coalesced notifications from durable unread state. Idle Agents start a turn; running Agents receive context at the next safe step. Direct mentions include Message body, sender, Channel, optional Task overlay, Thread, and Message ref. Task/Claim Activities include actor, transition, and affected Task/Thread/Claim refs. Ordinary unread exposes only a body-free Thread-first route with its unread count; taskful summaries may name the Task. No notice renders a revision or write token. Omitted details remain discoverable through `team_inbox` and `team_thread`.

Host-posted recurring notices — idle check-ins, the completion liaison's report checks (one group per checked Member), and the context-reset Channel announcements only ledgers that recorded the retired broadcast still carry — repeat their group's current state with every delivery, so an unread instance older than its group's newest carries no information. The idle check-in reuses one stable instruction text (it no longer lists open Tasks), while a report check restates the checked Member's state.

The automatic context renders only each group's newest instance in full and folds the superseded ones into one summary line that frees their slots for live work; every Message stays durable in the Inbox.

Hints are at-least-once notification intent, coalesced per Member and rediscovered on restart/resume. A consumed or ignored hint does not create another turn until a later relevant durable change or recovery. Runtime recovery, error thresholds, and the two UI recovery actions remain Host behavior; they do not create ledger authority beyond their documented operations.

Automatic recovery acts on two conservatively matched error families — transient network failures and rate limiting (quota exhaustion such as `insufficient_quota` counts here) — counting consecutive `agent/error` occurrences per Member rather than wakeups or error text: each below the limit schedules its delayed wakeup (a fixed two minutes transient network, a linear ten-second × N backoff rate limiting, N being the consecutive failure count); the sixth stands the episode down until a later recoverable error re-arms it, and a non-recoverable error cancels tracking. Only a clean turn end clears the count.

A restart re-arms that ownership: the episode state is process-local, so a Member restored over a turn that ended on an error re-establishes its runtime failure diagnostic — the recover entrance reads it — and hands the error turn back to the recovery policy. A recoverable error earns its delayed boot wake with the automatic resume instruction; a non-recoverable one stays with the operator through the diagnostic.

The Agent row menu carries two context actions over a live Member plus 历史会话 (session history) over every row.

重置 (reset) renews the Member Session through `clearMemberContext` via the durable rollover machinery — a new Session id with fork lineage back to the archived previous log, private memory untouched. The renewal also starts the Member again: it drops any durable stop episode and declares the ready work status, so the reset wakes it into its post-reset information recovery instead of leaving it paused.

压缩 (compact) schedules one manual compaction through `compactMemberContext`: the Remote validates guards (enabled Member, no rollover in transition, an active handle, none already pending) and returns the unchanged status at once.

历史会话 takes the conversation seat as one audit page per Member: the stored `parentSession` lineage as every generation, newest first. The live generation reads through the live handle — even after a context transition has moved the durable binding ahead of it — and an unreadable current binding degrades to a flagged entry whose walk continues at the ledger-recorded predecessor, so archived history survives the newest generation's failure to materialize. The page opens the newest readable generation and states honestly when none exists.

The selected generation's own events page through `memberSessions` and `memberSessionTranscript`; an entry keeps its full stored text — transport is bounded by paging, never by cutting content — and renders as authored Markdown: system instructions, Team relays, and Host notices each keep their own lane, and Inbox splice batches expand onto those lanes so thread-driven wake input stays readable.

The fold renders the whole real process, not only the messages that survived: a turn that failed, was cancelled or blocked, a model attempt that committed no reply, a developer message, a context compaction, and a tool's structured refusal each reach the page as their own entry, so a reviewer can see what actually happened rather than a transcript that quietly ends where the writing stopped. The model-facing doctor fold deliberately keeps ignoring these outcome events and splices — its single-line budget and tail ordering are what surface failures to the model.

The read never activates, resumes, or writes a Session, so archived generations stay browsable even where Harness refuses to open them as live conversations.

After a successful reset the Host privately notices only the reset Member: the notice names who triggered it, states the Session restarted empty while handle, settings, and private memory are unchanged, and directs the Member to re-orient from its injected memory and the durable Team history (`team_view`, `team_inbox`, `team_thread`) before continuing, asking the relevant teammates in a Thread reply or direct message instead of guessing. Nothing is broadcast; the notice is runtime intent, not a ledger Message, and a failed delivery only logs.

Renewal is an assignment seam only, and completion arms it: a `fresh` Member whose turn closes on the completion marker becomes armed, and it renews at its next Claim, Human atomic start, or teammate dispatch (an Inbox wake carrying unread direct work from a mention) — the renewal runs ahead of the dispatch, so the task lands in the fresh generation's system context. A DM is pure session relay and never spends the arm. Completing a Claim or accepting a Task never renews it — the live log keeps the fresh completion summary readable until that next assignment.

The Host makes the keep-or-renew call at the dispatch, and only while the Workspace has a designated Team Leader: one bounded model call scores the incoming assignment against the Member's recent work — its last five authored Messages plus the content of the Task it most recently claimed — and delivers into the live Session unread when the score clears 60%. Without a leader, or when the call fails or scores below the bar, it renews first. Only the dispatch being judged counts; the unread backlog never joins it.

The sender may still declare `keepContext` (a `team_message` start or reply, or a Human atomic start) to skip the judgement and force the keep; that exemption is bound to one ledger sequence, never a durable fact, so the next dispatch is judged again. `team_view` prints each Agent's context-start policy on its row, and every decision logs its score.

The matching read-time acceptance advice for a `fresh` Member says keep rather than roll over for the same reason, and the persona contract has the Member post each completion into the Task's Thread with a compact summary attached, so the result outlives every later reset in the durable ledger.

The background run then waits for the Member's idle boundary and forces one reduction through a transient `BasicCompactionEngine` carrying the Human-chosen summarization LLM in its config (absent falls back to the Member's routed model). A persistently busy Member drops the request with a log line only — conversation takes precedence — and a failed run surfaces through the same compaction failure slot the pressure policy reports through. Compaction commits no ledger operation; only the Session history it writes.

That Remote keeps its `team/member-session-renewed` operation schema and replay validation, so ledgers that recorded it still replay. During a model-initiated rollover the Member reads unavailable with a `context rollover in progress` diagnostic; when that Member's Session is embedded in the right rail, the Client follows the old→new binding once, and archived views never follow.

## Assembled acceptance
`npm run test:browser` uses a credential-free Harness Web scaffold. It verifies default taskless Thread creation, default-off Human 「作为任务」, Human promotion and Host reread, taskless header/Claim gating, invitation confirmation, Agent Inbox read/reply, Human Channel/Thread state, reload persistence, desktop/390×844/keyboard paths, Team exit, and ordinary DSH restoration. Real Agent-loop integration tests separately cover safe-boundary wake and direct, Activity, and body-free ordinary notification forms.
