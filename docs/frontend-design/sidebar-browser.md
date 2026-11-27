# Sidebar browser

English | [中文](sidebar-browser.zh.md)

The Workspace is one selector line, not a list. Channels and Agents below it belong to exactly one Workspace; collapsing it into a single trigger makes the sidebar read as "you are in X, and here is X's content" and returns the rows a low-frequency switch was holding.

Nothing is hidden by that collapse — Workspace rows carry no unread mark of their own, and the sidebar carries no cross-Workspace unread summary at all: the three global cards above the selector (Tasks, Topics, and the Message center) are destinations, not counters, so waiting work is read where it lives — the Channel feed's unread capsules and the Message center's rows — while a Message addressed to the Human reaches the toast outside the sidebar.

When there is no Workspace to state — an empty roster, or a selection the roster no longer carries — the browser says so in the selector's own seat instead of rendering a dead field.

The trigger is the bordered single-choice field shape the creation forms already use (`.workspaceTrigger`, 12px radius, 34px line, `aria-haspopup="menu"` plus `aria-expanded`), so the line that says where the reader is does not read as the first entry of the Channels list; it carries the selected folder tint permanently because it is always showing a selection, states the selection as its own text with the full path on `title`, and opens the public `Menu` with the current Workspace checked.

The control's accessible name states both what the field is and which Workspace it shows (`工作区，Alpha`), because that value is invisible to a reader who cannot see the field.

An adjacent information button opens a second public `Menu` for the selected Workspace. Its read-only rows show the title, canonical Workspace ID, absolute path, every Session ID, and creation/update times; empty values say 无 rather than disappearing. The button names the Workspace in its accessible label, supports keyboard opening and Escape, and never carries `aria-current="page"` or changes the selection.

That menu is the only way to switch Workspaces, so it takes focus on open: a portaled list is placed a frame after it mounts, so the selector focuses the opened row once that list is on screen, and keeps `autoFocus` on the primitive for what the primitive owns — arrow-key movement between rows, which indexes from the focused row, and Escape's return to the trigger.

The trigger takes `aria-current="page"` while the Workspace overview is the page on screen, exactly as the old selected row did, and takes the shared hover fill for it: the field's own layer is its resting background, so the fill is what marks the page.

Persistent Channels/Agents sections use native button headers with `aria-expanded`, default expanded. Collapse state is a per-browser preference, not a Team fact: both panels are keyed per workspace, and `sidebar-sections.ts` persists them to one localStorage key (`dsh.agent-team.sidebar-sections`) with a read-through cache and an in-memory fallback when storage is unavailable — the Workspace selector is a field rather than a section, so it keeps no preference of its own. Rows remain quiet: Channels keep `#`; Agent rows use avatars and presence.

Only the active leaf row has `aria-current="page"`. The embedded Member Session is the one overlay that can stand over a Team face the reader is still on — the Tasks page or the Message center they opened the Agent from, or a Channel or Thread — and it takes the marker for its own Agent card: the face underneath keeps its place without the marker, and takes it back when the overlay closes (either global card included, which is otherwise the marked card while its page stands).

Row ellipsis menus use public `Menu`, are visible on hover/focus/menu-open, and pin the row background while open.

Channel and Agent editors use public Remote mutations and Host projections rather than optimistic inline edits. Agent model selection uses the public menu and Host model directory; changing an active model preserves Member and Session identity. Selecting an Agent opens its embedded Session without leaving Team mode; explicit Team navigation closes that overlay.

When a Member rolls over to a fresh context through `context_rollover`, the Agents panel observes the old→new Session binding and follows exactly once — only when the embedded page equals the observed old live Session id — and never redirects an archive view.

Live Members (active availability) also get two context actions in the row menu: 重置 (reset) renews the Member Session through `clearMemberContext` behind a destructive confirm and rebinds an embedded seat to the renewed Session, and 压缩 (compact) schedules one context compaction through `compactMemberContext`, optionally pinning the summarization LLM in the same model picker the editors use — the dialog acknowledges at schedule time, because the Host runs the reduction behind the Member's current activity.

Neither action is offered while durable `stopState` exists.

The same menu owns stop control through `changeMemberStopState`: an enabled Member without `stopState` offers 停止 and 立即停止; one already stopping or stopped offers 继续, with 立即停止 additionally available while `stopping`. Stop is graceful and retains Claims only while winding down; reaching `stopped` atomically releases all active Claims. Stop now cancels immediately and releases them at once. Continue preserves the same Session without renewal or wake and does not re-claim released Tasks.

The Host result reports either success or the number of Claims released, and the roster rereads the durable state rather than showing an optimistic transition. A stopped Member's session selector is disabled too; a Human Message may still recover the Member under the stop rules, but the roster is not a way to open that Session directly. Session history, 已暂停任务, Agent message archive, Tasks, interrupts, and Archive stay available independently of stop state.

Agent message archive opens the read-only selected-Agent view of the [Message center](message-center.md#selected-agent-message-archive), scoped to this Member rather than the Human's own message identity.

Every row additionally carries 历史会话: it takes over the conversation seat with the Member's read-only session-history audit page — Session generations listed newest-first (the live one marked) and a bounded cursor-paged transcript of the selected generation through `memberSessions` and `memberSessionTranscript`, rendered as authored Markdown per lane. It never activates or writes a Session, so archived logs stay browsable.

Every row also carries 已暂停任务: a dialog over the Member's durable pending-interrupt stack through `memberInterrupts` — newest-first entries with the Host's restorable verdict (an anchor the lineage walk cannot prove today reads as unverified, never as optimistically returnable) and a 释放 control per entry through `resolveMemberInterrupt`. The stack reads for every lifecycle state because it is a ledger read; `resumed` closes stay the Host's own and are never offered here.

The Agent row's second line is the Member's working-queue strip: the Task under way (its `Task #N` and subject, led by a 待验收 flag when the entry handed off) and the queued tail as a `排队 N` count — or, with nothing under way, `下一项 #N {subject}` in its place — so the answer to "what is this Agent working on, and what comes next" sits on the row instead of one menu deep.

The whole line is one button that opens the same 任务队列 dialog the row menu offers; it carries no queue writes of its own, and an empty queue renders nothing. The strip reads the `memberTasks` projection alongside the roster on every panel refresh, so it is as live as the row itself — Claim transitions wake the workspace scope precisely because the strip makes queue standings a workspace-scope read.

The narrow rail's five icon buttons read top-down Tasks (`IconChecklistOutlineRegular`) → Topics (`IconShareOutlineRegular`) → Message center (`IconBrowseOutlineRegular`) → Channels (`IconListPenOutlineRegular`) → Agents (`IconAgentPresetOutlineRegular`); no two faces share a glyph, and the Channels/Agents glyphs do not reuse the Task, Topic, or Member icons.

Every rail icon requests the sidebar's expansion; Tasks, Topics, and Message center are also destinations — they open their global pages — while Channels/Agents reveal their section and focus its header once wide. Topics suppresses automatic Workspace selection while active, and its wide card and narrow icon carry `aria-current="page"` only while their page stands without an embedded Member Session.

Agent creation carries no Channel page and the Agent editor carries no membership section: Channel membership is managed from the Channel side (create-dialog initial members, Channel editor member rows, and the member-management dialog); a Channel-less Member stays reachable through its DM view.

The create dialog is also the one import entry: a single disclosure button toggles between creating a new Member and bringing an existing one in from another Workspace. The import view reuses the shared `TeamMemberRow` roster and offers only Members that exist globally and do not yet participate here (suspended Members included — joining does not depend on availability); confirming routes the durable `joinWorkspace` and the row appears through the workspace refetch, with retry reusing the exact failed request.

The row's destructive action splits by context — on a non-creation Workspace it withdraws that participation only (with its own confirm copy stating what stays), while on the creation Workspace it archives the whole Member, naming the other Workspaces it will disappear from. There is deliberately no per-Workspace badge on Agent rows: participation is visible through presence in each Workspace's list, not through labels. Members appear in every participated Workspace's list through the Host's participation projection — no Client-side filtering on top.

The dialog body keeps one block rhythm — the mode switch is its first block, a 16px step above the content it switches — while the roster inside it keeps the shared 2px row density and states its caption and its loading/empty lines at the dialog's own 12/18 caption scale, so bringing a Member in does not draw the same list at a second density or its notice at title size.

The embedded Member Session input surface is the shipped composer itself, unmodified: the Team registers no member-session composer surface at all — no shadow, no trigger sources, no dock strip. The keyboard contract, command and reference menus, and attachments are exactly the ordinary session's.

Team mode stands the sidebar's global chrome down the same way: the shipped New Session button and the global panel rail — today the Plugins entry `ui-plugin-manager` contributes to `sidebar.panellist` — address the profile rather than the Team, so both hide while `html[data-agent-team-mode='team']` stands and return the moment Team is left.

SlotCore cannot withdraw another plugin's list row and the entry's label is localized, so the rule keys off the mode attribute and the shipped `panelList` class substring instead of the copy; ordinary conversations keep both, and the browser test pins the transition from both sides — visible before entering Team, present but hidden inside it.

## Topics (主题总线 / Pub/Sub)

The global Topic page is not scoped to the selected Workspace. Its directory lists each Topic with subscriber identity/description and latest-broadcast metadata; its broadcast list carries publisher Member id, source Workspace id, sequence, occurred instant, and the exact plain-text body. Filters cover Topic, subscriber, source Workspace, and inclusive time range; both lists page independently through opaque Host cursors.

Each read owns its loading, error, retry, and empty state. Topic-scoped change notifications refetch both; request tickets discard stale responses. The only write is confirmed subscription revocation through the shipped Modal. A successful commit reloads the directory, closes the dialog, and retains earlier broadcasts. The page offers no Agent subscribe/publish/poll/ack controls, and broadcast bodies never become HTML or links.

## Tasks (任务)

The Tasks page is the Human's Task board for the browsed Workspace — every Task of that one Workspace with its sub-task linkage and live progress, readable without opening a Thread. The lane grammar lives in [`components.md`](components.md).

The tab body hands the page the navigation snapshot's Workspace when it names a visible workspace, else the first visible one (the same valid-or-first rule the workspace browser's selectedId speaks), so switching the sidebar selector reloads the board in place; with no Workspace to name, the page draws the guide empty state and fires nothing.

The header states the scope — `任务 · {workspace}`, the plain 任务 while no title resolves — above one count line naming the open Tasks.

The board is the four-lane Kanban over the ledger's derived standing: 待处理, 进行中, 待验收, and one finished lane gathering `done` and `closed` under one roof, each card keeping its own done/closed dot. A lane header is a thin accent bar in the lane's standing hue (the standing-dot vocabulary, keyed by `data-board-column`) plus a count chip; an empty lane says 暂无任务 instead of collapsing, and container queries re-lay the grid — one lane, two at 520px, four at 1080px — never a sideways scroll.

A card is three lines: a head line carrying the number chip (`Task #N`), the standing dot, and its status word; the subject clamped to two lines as plain text — Markdown rendering is the detail view's job, not the card's — and a footer carrying the live Claim owners as the shared avatar stack, the relative instant with the precise local time on `title`, and the parent's `n/m 子任务` sub-tree chip.

The board is flat — one card per Task — so no card hides behind a missing parent link, and children stand in their own derived lanes.

The ledger stays the only writer of standing — the Human never moves a lane by hand — so a drag lands only where it names a real Host write: an open card dropped on the finished lane (or its 验收 menu action) resolves the Task through the Host batch, which completes live Claims atomically, and a terminal card dragged back out reopens it, its lane re-deriving from the surviving Claims.

待处理 → 进行中 opens the assignment dialog, which posts one Human reply into the Task's own Thread @-naming the chosen Member — the Member claims for itself, the only authority that can, and the card moves when the Claim lands. The card menu is the keyboard path for everything a drag can do, so nothing on the board needs a pointer.

Open cards keep their selection checkbox outside the row button, so selecting never opens the Task; the first tick raises one sticky batch bar — the selected count, 验收所选, 关闭所选, 清除选择 — that resolves the selection through one Host `changeTasks` call for the browsed Workspace. The bar's note reports committed, already-terminal, and failed counts; a committed run clears its selection and its note outlives the bar as one status line, while a failed run keeps the selection for retry.

That same note answers a single-card move — a lane drag or its menu equivalent, which the batch remote carries as a one-Task batch — and a Workspace switch clears the selection, its note, and an open detail, because the held refs would name Tasks the new board cannot own.

Clicking a card's body swaps the board for the in-page Task detail — page-local state with no tab kind of its own, so leaving the tab or refreshing returns to the board. The detail re-derives its row from every wake refresh and carries a back control (返回看板) and an action row holding the working actions — 验收 and 关闭, plus 指派 while the Task is 待处理; 重新打开 for a terminal card — beside 打开完整 Thread.

The Task body is the Thread's anchor Message through one bounded `readThread`, rendered through the shared `MarkdownText` pipeline in the message-markdown typography, so headings, lists, code, tables, quotes, and rules display formatted. Refs in the body render as plain text here — the Thread row's ref chips ride plumbing this view does not carry — and 打开完整 Thread is the place to read them as chips. Opening a card acknowledges nothing, and a wake whose refresh no longer names the open Task returns to the board with one 任务已不在看板上 note.

The empty state speaks the shared pair (「还没有任务」 plus its hint); loading, error, and retry reuse the shared conversation classes. While open, the page holds one scope-less subscription and refetches on every wake — only the newest refresh may write, so a slower first read can never overwrite a faster second; closed, the fetches stop.
