# Message center

English | [中文](message-center.zh.md)

The Message center answers "what was said" — and, through its unread capsules and 待你决策 chips, what still waits on this reader. It is the Human's one read of the whole conversation record — every Thread in the visible Channels beside every Message addressed to or written by this person, searchable across Workspaces without opening a Thread — and it commits nothing: every row is a projection read, and the only writes it offers are the ordinary Human reply path and the Thread it navigates to.

## Entry and face

The center is the second global face beside Tasks: one more card on the wide rail above the Workspace selector, and the second icon on the narrow rail (`IconBrowseOutlineRegular` — the record behind a frame, distinct from the Tasks checklist). It carries `aria-current="page"` while its page stands, obeys the same face discipline as the Tasks card — selecting it clears the Channel/Thread faces, any other Team face takes the seat back, and the position is a durable navigation fact, so a reload reopens it.

Agent message archive is the same page in a read-only selected-Member mode, entered from the Agent row menu rather than a global card. It reads incoming Messages delivered to that Agent, not the Human's own message identity. The selected Member's history includes deliveries from Channels later archived, provided the target is enabled and participates in the Workspace.

A Thread opened from the center carries `messages` as its origin: Back reads 返回消息中心 and returns to the center, keeping the tab, the filters, and the scroll the reader left. The ordinary center needs no selected Workspace — it fans out one read per visible Workspace; the archive uses the navigation Workspace when visible, otherwise the first visible one.

## One filter bar, two tabs

The page frame rides the shared conversation seat — the same header band, centered column, and state classes Channel and Thread use. Under the header stands one toolbar: the two faces as a segmented tab pair — 所有讨论 (topics) and 我的消息 (messages) — over one shared filter row. The search field, the Channel select, and the since/until bounds apply to both tabs; only the direction select (发给我的 / 我发出的) belongs to the messages tab. Clearing is one 清除筛选 action while any filter stands.

The typed query and the applied query are two states: a keystroke lands in the field at once, the Host is asked once reading stops (250ms debounce). Filters are sent to the Host, not re-applied client-side — the Host's `messageCenter` search matches subject, body, and sender case-insensitively and returns the matched excerpt, so what the reader sees is what matched. In the Agent archive the topic tab and direction selector are absent; search covers Message body, sender, and Thread subject, including direct Messages. A recalled body never matches or appears as an excerpt; a sender-name match still returns that row with only the recall placeholder.

## The reads

Each tab reads one `messageCenter` call per visible Workspace and merges the slices by re-applying the Host's own order — the ledger sequence is one global position, so topics order by their newest fact and messages by their own sequence, both descending, without the Client inventing a second order. A Workspace slice that keeps `hasMore` continues through 加载更多, which pages each Workspace by its own returned cursor; the merge re-sorts, so appended rows land where the ledger puts them.

A partial failure keeps the rows it did get and reports through `role="alert"` under the list; a read that answered nothing and failed everywhere stays an unfetched face — the error state with its retry, not an empty list claiming the ledger holds nothing. While no Workspace roster has arrived the page holds 加载中 instead of pretending emptiness.

## Topics rows

A topics row is one Thread: the participant avatar stack (the Host resolves the senders in first-spoke order, so the row needs no roster), the Thread's subject line, the 待你决策 chip only when the Thread waits on the Human, the unread capsule, and the relative instant with its absolute `title`. The second line carries the search excerpt when a query matched and the subject otherwise, then the quiet facts — how many people joined in, whether this reader wrote in (我参与过), and the Task's live claim owners. Clicking a row selects its Workspace and opens its Thread.

## Message rows

A message row states one Message: a direction badge (发给我的 in the business ink, 我发出的 in the hairline), a 私信 badge on a direct Message, the sender's name, and the instant. The body line shows the matched excerpt or the trimmed body; the reply-context line quotes the Message this one answers — the Host derives it (the nearest earlier other-author Message, or the Thread's opening line), so the copy says 回复 or 讨论的第一条消息 and never claims an exact reply target.

A sent row carries its processing pill — 待处理, 已响应, or 已解决 — derived from ledger facts (a read watermark, a later reply, a claim, a closed Task), so it reads as an inference about work, never as a person's confirmation. Live Thread rows offer two actions: 回复 opens the inline composer, 定位到讨论 jumps into the Thread. An archived Thread row keeps 定位到讨论 but not 回复, because the Channel no longer accepts mutations. A direct Message row offers neither: the ledger holds no Thread for it and the Human has no direct-Message lane — the row is the record, not a door.

## The inline reply

回复 opens one composer at a time, under the row it answers. Enter sends, Shift+Enter breaks the line, and an IME composition owns its Enter until it closes. Sending anchors on the Thread's current revision — the same `readThread`-then-`reply` path the Thread page uses, which also consumes that row's unread, because answering a message is reading it. The reply names the row's counterpart: the sender of a received Message, or the same Members a sent one named, never the reader.

A commit closes the composer, prints 回复已发出 on the row, and re-reads the tab so the new 我发出的 row appears without waiting for the next change wake; a refused reply keeps the composer and the draft and prints the failure on the row. The Host's confirmation detour (naming an unfollowed Member) retains the request id and token, so the second Enter continues the same intent instead of duplicating it.

## Selected Agent message archive

The archive fixes the Host request to `view: messages` and incoming direction. The default 按时间线 view preserves descending Host sequence order; 按发送者 groups those sequence-ordered rows by sender in first-encounter order. The grouping is local presentation, never a second ordering or unread authority. There is no topics tab, direction control, sent-row processing pill, or inline reply.

Rows reuse the shared search, Channel, since/until, and cursor paging. The default page is 100 and the Host accepts 1–100. Thread rows retain 定位到讨论 and pass their Message sequence as the durable locate anchor; direct-Message rows remain records with neither reply nor locate because no Thread exists. Reading the archive commits no read, Attention, or Inbox fact.

## Locate

定位到讨论 opens the row's Thread with the row's ledger sequence as a durable navigation anchor (`focusSequence`), so a reload replays it. The Thread page runs a one-shot locate pass after its first read and immediately releases bottom-follow. Its first older-history request uses `beforeSequence: focusSequence + 1` with `limit: 100`, then walks backward from the returned cursor without an arbitrary page cap; every request remains bounded at 100 facts, and the pass ends only at the exact fact or the Host's true beginning of history.

The Host binary-searches its sequence index for each page rather than filtering the whole Thread, and archive reply context uses a replay-derived constant-time index.

An archived row also carries the exact `locateMessageRef` capability through navigation and tab state. The Human Message Center may locate its exact, unrecalled Message directly. A Message visible only in the selected Agent's incoming archive also carries that Agent's `locateMemberId`, which the Host checks against the same durable delivery index as the archive; neither the ordinary Human identity nor another Agent may borrow it. Ordinary Thread reads, observations, writes, and Agent reads remain blocked for archived Channels. The located archive Thread is read-only. Locate context survives Workspace changes and reloads, and Back returns to the originating Agent archive.

The pass stops when the anchored fact is rendered or history ends, scrolls the row to the middle of the viewport, and flashes it once: fill and outline together, never colour alone, stilling under reduced motion. A sequence the pass cannot reach — a withdrawn row, or history that never holds it — is said once above the timeline while the Thread still opens and reads.
