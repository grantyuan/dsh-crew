# Typed Remote and Client boundaries

English | [中文](client-and-remote.zh.md)

## Typed Remote
`@Remote` annotations on the Team service are inputs to `scripts/generate-typert.mjs`, which uses Harness `WorkspaceAnalyzer` and `FaceModelEmitter` to emit Host and Client artifacts under `packages/agent-team/lib/`.

```text
Host face declaration → generate:typert → Typert Host + Remote client → ctx.remote.$mount(...) → Client remote service
```

`InvocationDescriptor` is local reflection metadata, not a wire message. Wire fields remain explicit typed values. Update declarations/tests, regenerate, and run typecheck/build; never hand-edit artifacts.

## Client plugin and slot composition
The external Client plugin leaves the shipped Shell as outer-layout owner. Team adds one footer action and shadows two seats while Team mode stands:

```text
sidebar.footer.action       additive Team entry
sidebar.workspaces          Team shadow, priority -100
sidebar.settings            Team shadow, priority -100
```

The frame's `main` conversation seat stays shipped in every Team state — the Human's current session, or an embedded Member's when one is selected — and the `rightbar` stays the shipped Sidebar's: the Team never shadows it. The Team pages live in the Sidebar as tab types through its public two-stage path: a `ctx.sidebarRightTabs` definition plus a body registered at the keyed `sidebar.right.pane.tab` seat under the definition's own id.

Channels and Threads are addressed resources (`dsh-resource://team/...`): the whole address is the tab's content identity, so one Channel reveals its standing tab while different Channels become tabs that split and float by the Sidebar's own machinery. Tasks, Topics, and Message Center are parameterless page types that deduplicate per pane; session history carries its branded Member id as page params. Topics uses its own `team-topics` kind, distinct from Message Center's Thread-discussion `topics` view.

Because the shipped Sidebar owns the column in Team mode too, its file and resource tabs — and every center-conversation link that opens one — behave exactly as they do outside Team. Each Team entry point writes the navigation snapshot first (the memory of what Team mode reopens) and then opens or reveals the tab its face names; the Sidebar's own navigation face expands the column in the same step. Without a mounted Session surface the command throws and the landing is swallowed: the durable face still moves, and a later Team-mode entry replays it.

Activation mounts `agentTeamRemote`, waits for `remote.agentTeam`, then registers Team footer and mode shadows. `dsh.client.inject` describes the module graph but does not guarantee apply order or service readiness; use `ctx.slots.inject()` when a declaration may appear later.

A slot parent's `children` declaration is both render site and authority. Team's `sidebar.workspaces` shadow must not redeclare shipped `sidebar.workspaces.directoryFlow`; Harness SlotCore rejects duplicate live declarations. Do not copy private WorkspaceBrowser, ConversationRoot, Shell, or private CSS. Use public Harness services and exports, such as `ctx.workspaces.pickDirectory()`, and record limitations rather than depending silently on private implementation.

## Client data and presentation boundary
Client components do not reach into `ctx`, the operation ledger, or Host classes. Data and callbacks arrive through slot owner props, runtime props, declared stores, or injected faces. Presentation consumes Host projections and local navigation state and does not invent durable facts.

Human navigation is Workspace → Channel → Thread; a Task is a card/header overlay. New Channel composition defaults to taskless and exposes default-off 「作为任务」 for atomic Task creation. Taskless Threads retain reply/read/follow behavior and enter the Inbox projection but gate status, Claims, and resolution controls until promotion. Promotion is non-optimistic and followed by rereading Thread and supplemental projections.

`messageCenter` accepts an optional branded `memberId` for a Human-only, read-only selected-Agent archive. It forces the messages view and incoming direction, permits only an enabled participating target, and includes the target's historical deliveries even when their Channels are later archived. Search, Channel/time filters, sequence cursors, and page size use the same typed request as the ordinary center.

The Client supplies `memberId` from the Agent row menu, omits direction controls and inline reply, and passes the selected Message's sequence as `focusSequence` when a Thread row is opened. Direct Messages have no Thread and therefore no locate action. The [Message center](../frontend-design/message-center.md#selected-agent-message-archive) owns the timeline/sender presentation.

The Agent create and edit dialogs carry handle, description, model, and the task-start context block — a continue/fresh policy picker plus a context-window override. The block maps through the same absent-clears semantics as the model: the fresh policy and a parsed window ride the request only when set, an empty window input reads as "follow the route window", and an unparsable one renders a local alert that keeps the submit disabled. The editor echoes the newer of its committed prompt profile and the row snapshot, so a display-facts edit never clears the paragraph — exactly like `capabilities`.

The Prompt dialog is the paragraph's only editor: every open re-reads the dedicated `memberPromptView` Remote — the stored profile plus handle, description, and state — renders one textarea with a live UTF-8 byte counter mirroring the Host's 8192-byte ceiling, and commits one echo-complete member update that merges the paragraph into the read profile, so `droppedSections` and `autoPrune` survive while the stored model/capabilities/context overrides ride along because absent clears. A non-enabled Member renders read-only; the create form stages its paragraph locally until the member-added commit.

When the Member has a live session, the same view also carries its assembled section list: one row per section with its byte size, its mapped tool-call count inside the rolling usage window, and a keep checkbox — a live section renders checked, unchecking it moves the name into the request's `droppedSections`. Protected rows (the persona slots and the paragraph section) render checked and disabled, a stale residual name renders unchecked and enabled so re-checking clears it (after which the checkbox disables).

Prose-only rows carry the "no automatic signal" mark, zero-use tool-mapped rows carry a long-unused mark, and every toggle is local state merged into the same single non-optimistic save; a Member without a live session renders no section list at all.

The dialog also hosts the auto-prune surfaces: two switches — check unused sections at task start and auto-execute without asking — ride the same merged save with their absent-clears echo, and while the Host's `pruneCandidates` list is non-empty a bordered confirm panel renders it with two actions — remove the candidates, or remove them and turn both switches on — either committing through the same echo-complete payload with the candidates merged into the drops. A `usagePartial` read renders a hint that the counts may under-count.

Every commit through the dialog re-reads the stored drop list first and reconciles it as a diff against the dialog's own open-time read: a name the Human re-checked stays restored, a newly unchecked name stays dropped, and a sweep that landed after the read stays removed — one standing open across a full-auto sweep never restores what the Host already removed.

The dialog also offers one propose-only LLM curation: the Human types free-text requirements, and the Host builds one bounded call over the Member's live assembly, private skills catalog, identity, and those requirements, riding the Member's effective route through the same in-process completion seam (`ctx.llm.stream`) as the compaction summarizer — cancellable and hard-bounded at sixty seconds, with `modelUsed` naming the exact route in the result.

The parsed proposal — dropped section names, a skills allow-list subset of the live catalog, and a custom role paragraph draft — only backfills the form: the Human reviews, edits, and commits it through the same merged save, and a failed call renders inside the dialog without ever blocking manual editing. The create form offers no curation, because its input needs the live member scope a staged form does not have. The curation inputs are injectable by design — section texts and requirements ride the prompt verbatim, only bounded — so containment is propose-only parsing, re-validation against the same live snapshot, and the Human review every commit already requires.

The Thread page offers the same propose-only shape one call wider: `summarizeThread` reads the bounded Thread history through the ledger, builds one call over it on the Team's own configured route through the same `ctx.llm.stream` seam — cancellable, hard-bounded at sixty seconds, reporting `modelUsed` and the revision it read at — and answers with a plain-language digest: a summary, the turns that matter, and, when the Thread waits on the Human, the question plus the options the Messages actually proposed. The call is the reader's to start, never the page's: opening a Thread spends nothing, and the seat's own 生成速览 button is what buys the recap.

The route is read-side Team preference, never a Member fact write: the Workspace's enabled designated leader's pinned model first (a leader that pins nothing effectively holds the Host default, so the Host default runs); with no designated leader, the first enabled Workspace Member that pinned a model interprets through it; only when nobody pinned one does the call fall back to the Host default. The request is assembly-free by construction: the seam receives the digest instruction and the bounded transcript only — no tools, skills, MCP, memory or Member identity rides in.

The digest commits nothing and the panel holds no parallel authority: the reader's answer — a picked option or a written opinion — leaves through the ordinary durable `reply` path, so it lands as a Message like every other Human word; a failed call degrades the panel to a retry without touching the timeline.

The recap is browser-kept presentation memory, never a Team fact: one entry per Thread revision in `localStorage`, so a refresh answers the same Thread state without paying the model call twice and only a revision that actually moved forces a re-read; 重新生成 drops the Thread's entry and asks again.

The global Topic page reads `topics` and `topicBroadcasts` without a Workspace selector and subscribes to the `topics` change scope. Directory and broadcast requests use independent request tickets so stale responses cannot replace newer filter or pagination results. Broadcast bodies render as escaped plain text in a `<pre>`, never HTML or auto-linked Markdown. Revocation uses the shipped Modal's confirmation, Escape, focus trap, and focus restoration; it is non-optimistic and rereads the directory only after a successful Host commit.

The Human Client consumes the Host's Inbox projection in two Human-facing forms — the Channel page's per-Thread unread map, rebuilt from one Inbox call per visible Workspace on each refresh, and the toast that polls the same slice for direct arrivals; the row clocks and the `needsHumanDecision` flag the projection resolves are the [attention document's](../team-collaboration/attention-and-messaging.md) facts. The Client never keeps a parallel Inbox authority, and neither surface acknowledges anything; an Agent's Inbox stays the Host's own, read through `team_inbox`.

The Human's new-message banner rides the frame's `shell.overlay` seat, mounted in both modes: it watches the same durable Inbox projection the Channel page's unread map reads, and each direct arrival for the Human slides a ten-second banner across the window whose action enters Team mode and opens the Thread; the pass that first sees the backlog only seeds the cursor, so nothing already unread at mount toasts. The Agent editor's model field gains an ordered backup-route picker (add, reorder, remove; an emptied list clears the pin), and the Prompt dialog echoes the stored list so its commit cannot clear it.

Team navigation mode, Workspace selection, the last Channel/Thread, and the page positions of the Tasks, Topics, and Message center lists are browser-persisted; unread, Attention, and what waits on the Human are Host-owned. Which tabs stand open, in which panes, and how they split is the shipped Sidebar's own per-Session persistence — the Team keeps no parallel layout store.

Entering Team mode (and a boot restored into it) re-lands the last face the snapshot names — a reveal, so a Sidebar that already persisted the tab shows it once — including the embedded Member conversation when its session still exists (a runtime-only memory, so a renewed or removed Member simply stays closed). Leaving Team mode reclaims nothing: the Sidebar's tabs are per-Session state, not Team chrome. The session-history page's 返回 closes its own tab, because unlike a Thread's Back — which lands on the list or Channel the Thread came from — no Team page sits underneath it.

Focusing a Member (an Agent card, or a member seat in a timeline) swaps the conversation seat without moving the right column itself: the shipped Sidebar holds one layout per Session and a fresh Member surface starts collapsed, so the swap used to collapse a column the Human held open. The client captures the held open state before the swap and restores it once the arriving surface's commit lands (a few frames, retrying past a seat that has not adopted its store yet) — a held-open column stays open with the Member conversation's own tabs inside it, a closed column stays closed, and only the content follows the focus.

When the on-screen Session itself moves — the Human clicking a different Session in the left sidebar, or a Member's Session taking the center — the Team tabs the Human was reading ride over: a runtime-only carry captures the departing Session's six Team tabs (Channel, Thread, Tasks, Topics, Message center, session history) with their opener params and reopens them on the arriving Session's surface, one per frame, retrying past a store that has not adopted yet.

The carry runs only while Team mode is active and only when the departing column was expanded — the expanded state is re-sampled while a Session stays on screen, so a late collapse still stops it. Tabs the arriving Session already stands for (same identity, same params) are never duplicated, and tabs the Human closed on the arriving Session during this run are not resurrected; a session-history page without its Member id is skipped, because it would render the welcome surface. The carry is runtime-only: a page reload restores each Session's own surface from the Sidebar's own persistence, and the pass starts fresh.

The Team sidebar keeps Channels/Agents ordering as a browser-only `localStorage` preference, merged over Remote defaults.

An embedded Member Session uses the shipped composer unmodified: the Team registers no member-session composer surface — no seat shadow, no trigger sources, no dock strip. rc.1 moved the trigger-menu overlay into `conversation.composer.bar`'s children (a shadowing entry would inherit — and strand — the overlay), and the Team's own command/member reference entry points carried no irreplaceable value over the shipped vocabulary, so they were removed together.

Ordinary and member sessions share the same composer and vocabulary. Reuse public primitives and `--dsw-*` tokens, keep CSS in CSS Modules, and preserve Team mode restoration and narrow layouts.

## Recorded limitations

- The center conversation column is not splittable by a plugin: `AppFrame` renders one `main` entry per frame and the conversation panel is a private ui-conversation surface bound to the slot's Session scope, so viewing several standard sessions side by side needs a future Harness capability rather than Team code.
- The Sidebar's split budget (its docked panes plus floating panels) and room rules are shipped policy; the Team does not widen them.
- Team pages are Workspace-level facts rendered inside per-Session Sidebar tabs: switching the on-screen Session moves the tab set the Sidebar's own retained-session rules dictate. The runtime-only Team-tab carry reopens the departing Session's Team pages on the arriving surface, but carries nothing across a page reload.
