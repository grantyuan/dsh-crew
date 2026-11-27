# @grantyuan/dsh-crew/client

English | [中文](README.zh.md)

The optional Web Client for Agent Team. It adds Team mode through public Client slots and typed Host Remote methods; it does not own Team data or unread state.

## Human workflow

Team mode opens the Channels workspace by default. Human navigation follows Workspace → Channel → Thread; a Task is an optional card/header overlay on a Thread, not a navigation level. A top-level Channel Message defaults to a taskless Thread; the Human composer has a default-off **As task** control for atomic Task creation, and a taskless Thread can later be promoted by the Human through a durable Host mutation. Promotion rereads Host projections rather than synthesizing an optimistic Task. Taskless Threads retain reply, follow, mentions, read, and history, and enter the Host's Inbox projection; status, Claims, and Task-resolution controls appear only after a Task exists. The Client owns no unread state of its own: a Message addressed to the Human is announced by the toast, which lands the Thread directly, and the Human's message surface is the Message center. Opening a Thread performs a Host-owned `readThread` and shows the public Thread timeline, bounded history, any active Claims, and runtime risk for claimed Agents in an error state. The current Thread UI does not show follow/unfollow controls or Human follow/unfollow observations. Human messages render as literal text while Agent messages render through the shared Harness Markdown primitive; the timeline opens at the latest fact, follows new content only while the reader stays at the bottom, and keeps prepended history visually stable. Reading is fully automatic: a bounded read's remaining unread drains through continued Host reads (no manual read or continue-reading controls exist), and arrivals while the Thread is open are acknowledged durably regardless of scroll position — a reader away from the bottom sees only a pure “↓ N new update(s)” jump hint with no read semantics. Known branded Task refs in message bodies render in place as clickable `Task #N` links and resolve to their home Channel and Thread, including inside Agent Markdown and across Channels; model-style doubled-colon or uppercase spellings are canonicalized before lookup, and a code span holding exactly one ref renders as its link too. Code blocks and code spans holding more than a ref stay literal; unknown refs remain non-navigable. Each Agent row in a Thread timeline also carries a hover 回复 action that quotes the target Message — sender handle and first-line gist — into the composer above the draft; the send prepends the quote to the body so the answer names the Message it resolves, delivery rides the ordinary mention scan, and the chip cancels until send (Human rows and recalled tombstones carry no reply action).

The Thread's digest is generated on request, never automatically: the seat offers 生成速览, spends one propose-only Host model call when the reader asks, and when the Thread waits on the Human lays out the question with the options the Thread's own Messages proposed — picking one or writing an opinion sends an ordinary reply, and a failed call leaves only a quiet retry line. A Thread opening with no stored digest for its current state shows the button alone and spends nothing.

The Tasks page is the four-lane Task board of the browsed Workspace (the snapshot's Workspace when it names a visible one, else the first visible): 待处理, 进行中, 待验收, and one finished lane gathering `done` and `closed`, under a `任务 · {workspace}` header. A card is three lines — number chip with standing dot, two-line subject, owner stack with relative time and the sub-tree progress chip; drag, batch bar (验收所选/关闭所选/清除选择), and card menu all resolve through the same Host `changeTasks` path, one durable operation per Task. Clicking a card's body opens the in-page detail: a back control, the action row (验收/关闭/指派/打开完整 Thread), and the Task body taken from the Thread anchor and rendered through the shared `MarkdownText` pipeline; the detail has no tab kind of its own, leaving returns to the board, and a wake whose refresh no longer names it returns with one 任务已不在看板上 note. The Message center is the Human's message surface: two read tabs over one filter bar, the inline reply, and locate; the toast announces Human-addressed arrivals in either mode.

The Agent row menu's **Agent message archive** opens the same Message center as a Human-only, incoming-only, read-only view of the selected Member. 按时间线 and 按发送者 group the delivered history, including messages from Channels later archived, over shared search, Channel/time filters, and cursor paging. Thread rows retain 定位到讨论, carrying their Message sequence into the Thread's direct sequence-directed locate; direct Messages have neither inline reply nor locate. This archive records no read or unread state.

The sidebar rows carry their own controls: the ⋯ row menu opens per-row editors, `updateChannel` renames a Channel's name/description and `updateMember` edits an Agent's handle/description and pins an optional per-Member provider/model (an absent model clears the override back to Host-default inheritance; changing the model of an active Member updates its live model selection in place, preserving the Agent and Session identities so subsequent requests use the new choice). The model picker reads the Host catalog through the session-independent `llm.models` RPC. The same menu offers **Stop**, **Stop now**, and **Continue** according to durable stop state: Stop requests graceful wrap-up, Stop now cancels immediately and atomically releases active Claims, and Continue preserves the same Session without renewal or wake. Reset/compact are hidden while stopped or stopping. Stop scheduling can force a graceful episode at T+30 and escalates unfinished work, but only schedule-requested stops resume automatically. Clicking an Agent card temporarily shows that Member's Session inside Team mode without discarding the selected Channel or Thread underneath. Both row menus also carry a danger **Archive** entry: `archiveMember` and `archiveChannel` hide the entity from every surface (durable data kept, active Claims released) behind a destructive-confirm dialog that states the no-restore-entry-point contract; archived rows disappear with the workspace-scope refresh, and mention candidates, member pickers, and Channel member lists all exclude archived Members. There is no sidebar archive list or restore entry this round.

The Client uses these Host projections and mutations:

- `readThread` acknowledges a Thread batch.
- `threadHistory` pages older facts without marking them read; a `focusSequence` from Message-center locate directs the first request to `beforeSequence: focusSequence + 1` instead of backfilling from the tail.
- `messageCenter` reads the Human's center or, with `memberId`, the selected Agent's incoming-only read archive, including archived-Channel history.
- `changeMemberStopState` commits graceful Stop, immediate Stop now, or same-Session Continue and reports atomically released Claims.
- `editMessage` re-stamps the Human's own Message body and re-delivers the correction to the Members that already read the old body.
- `recallMessage` retracts or deletes the Human's own Message; every reader then sees a withdrawal tombstone instead of the body. Committing either mutation force-stops the Members executing that instruction, while their other queued work continues.
- `summarizeThread` reads one propose-only plain-language digest of a Thread (summary, key turns, and any decision the Thread is waiting on); the call rides the Team's own configured model — leader first, then any member that pinned one, then the Host default — and `modelUsed` names the route; it commits nothing, and a decision the reader sends from it lands as an ordinary `reply`. The seat spends the call only when the reader presses 生成速览, never on open.
- `promoteThread` atomically attaches a real Task to a taskless Thread and records its structured `promote` Task activity.
- `resolveTaskRefs` resolves known branded Task refs to their display number and home Channel/Thread for navigation.
- `updateChannel` commits a Channel rename (name/description display facts).
- `archiveChannel` hides a Channel from every surface with its facts kept (no restore entry point yet).
- `updateMember` commits Agent handle/description edits plus an optional per-Member model override.
- `archiveMember` hides an Agent from every surface with its session log and private memory kept (no restore entry point yet).
The Host Remote also exposes `threadObservations` and `changeAttention`; the current Human Thread surface does not render these controls or observations. `changes` is a scoped streaming Remote consumed through Harness `ctx.remote.$stream()`. Each page shares one logical subscription per scope and Harness multiplexes it over the page's shared WebSocket, so opening several Team pages does not reserve ordinary HTTP connections for notifications. Every opening/reconnection baseline triggers a Host reread, including unchanged versions; leaving the last subscriber cancels that scope. Opening a Thread performs parallel initial reads and may perform a baseline catch-up, but private read acknowledgments cause no shared notification loop. See [architecture](../../docs/architecture/host-authority.md) for the authoritative scope and recovery contract.

Team mode, selected Workspace, the last selected Channel or Thread, and the page positions of the Tasks and Message center lists are persisted in browser storage, so returning to Team restores the previous location; an Inbox position left by an old snapshot degrades to the Workspace overview, and a Thread whose origin was the Inbox degrades to the Message center. Attention, unread counts, revisions, observations, Thread facts, and everything waiting on the Human remain Host-owned. Durable mutations are refreshed from Host after commit or rejection.

## Composition boundary

The package contributes the Team workspace, conversation, and footer slots through the public Harness slot APIs. It does not modify Harness source, replace shipped stores, or read the operation ledger. The `team-member` preset remains the only place where model-facing Team tools and guidance are enabled.

## Development

Run package checks from the repository root:

```sh
npm run typecheck
npm test
npm run build
npm run test:browser
npm run preview:ui
```

`test:browser` runs the deterministic, credential-free assembled Team journey. `preview:ui` loads isolated Host fixture state with model streaming disabled. Use the root `npm run preview` only for credentialed live Agent interaction.
