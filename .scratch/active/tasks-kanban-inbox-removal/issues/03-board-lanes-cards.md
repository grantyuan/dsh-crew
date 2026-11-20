# 03 — Restructure the board lanes and cards

**What to build:** the 任务 board reads as a deliberate agile kanban: each lane has a real column header (title, count badge, per-lane color accent) and its cards are restructured — a header line with the task-number badge, status dot and status word, a two-line clamped subject, and a footer line with the owner avatar stack, relative time and sub-task progress chip. Wide tabs show four lanes side by side, a narrow panel shows two, and 390×844 shows one — never a horizontal scrollbar. Drag, the batch bar, card menus, and the assign dialog keep their exact current semantics; this ticket re-lays the same behavior.

**Blocked by:** 02 (single-workspace rows are what the redesigned cards render). — Ticket 02 is COMPLETE (commit 6a42c72): the page now renders plain `AgentTeamTaskRow` rows for ONE browsed workspace, header is `任务 · {workspace}` via `tasksWorkspaceTitle`, guide empty state exists, refresh-ticket intact.
**Status:** complete

- [x] Lane grid: four columns on a wide tab, two on a narrow panel, one at 390×844; no horizontal scrollbar at any width (verify in screenshots)
- [x] Column header per lane: title + count + color accent; empty lanes keep their placeholder line
- [x] Card anatomy: number badge + status dot + status word on the first line; two-line clamped subject; footer with owner avatars, relative time, sub-task progress chip — no markdown rendering on the card itself (that is ticket 04's detail view)
- [x] Interaction invariants preserved: `data-board-column` / `data-task-ref` / `data-task-status` attributes; checkbox sits outside the row button; the menu stops its own clicks; the row button remains the drag handle; terminal cards have no checkbox; `acceptsDrop` legal-drop set unchanged (done←open, reopen out of done, 待处理→进行中 opens assign)
- [x] Keyboard path intact: cards reachable by tab, menu opens the same moves, batch bar reachable
- [x] Loading / error / empty surfaces unchanged in structure
- [x] `npx vitest run packages/client-agent-team/tests/team-tasks.client.spec.tsx` green (structure assertions updated to the new card anatomy); `npm run typecheck` green
- [x] `npm run test:browser` run; desktop and 390×844 screenshots of the board inspected (lanes, card hierarchy, drag highlight, batch bar); keyboard/focus and loading/error/empty states verified
- [x] Commit: `feat: restructure the tasks board lanes and cards`

Implementation notes (2026-11-21):

- Lane grid breakpoints are **container queries** on the page's own board column (`tasks.module.css` `.boardContent`, anonymous container like the shared row sheet's lines): 1 lane by default, 2 at ≥520px, 4 at ≥1080px. The page declares its own column without the conversation seat's 880px prose cap, because a four-lane board needs the whole pane; the page header keeps the shared seat's centered band. The right panel's width is a user preference (not a viewport ratio), so the 4-lane step is reached by dragging the pane wider — verified live with the shipped drag handle (container 1270px → 4 lanes of 309px, no overflow), 2 lanes at the default 1440 pane (570px container), 1 lane at 390 (365px).
- Per-lane accent is a 4×14px bar before the lane title, keyed by `data-board-column` through a `--lane-accent` custom property on the lane region: todo the label-tertiary gray of the hollow ring, in_review the state-warn amber, done the state-success green, and in_progress the state-business blue — the package's standing "in flight" hue (checkbox, drop border) — because the ongoing dot is an animated spinner with no static color of its own.
- Card anatomy: `Task #N` chip + status dot + status word on the head line (explicit spaces keep the accessible name `Task #N <standing>…`, so the spec's `^Task #N …` regexes and the e2e text locators survive), subject in `-webkit-line-clamp: 2` (the Thread opener's idiom), footer = owner stack + relative time + `子任务 done/total` chip pushed to the right edge. No locale keys added or changed.
- Verification: tasks spec 11/11, full client suite 368/368, typecheck green, lint 0 errors (43-warning baseline), `npm run test:browser` 8/8 scenarios. Desktop (2 lanes) and 390 (1 lane) screenshots in `artifacts/browser/ui-10/` inspected; a scratch run additionally captured the 4-lane wide pane, the `dropReady` lane border, and a keyboard-focused card ring (routine screenshots not kept).
