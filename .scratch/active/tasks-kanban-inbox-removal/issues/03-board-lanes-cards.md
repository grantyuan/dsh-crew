# 03 — Restructure the board lanes and cards

**What to build:** the 任务 board reads as a deliberate agile kanban: each lane has a real column header (title, count badge, per-lane color accent) and its cards are restructured — a header line with the task-number badge, status dot and status word, a two-line clamped subject, and a footer line with the owner avatar stack, relative time and sub-task progress chip. Wide tabs show four lanes side by side, a narrow panel shows two, and 390×844 shows one — never a horizontal scrollbar. Drag, the batch bar, card menus, and the assign dialog keep their exact current semantics; this ticket re-lays the same behavior.

**Blocked by:** 02 (single-workspace rows are what the redesigned cards render).
**Status:** ready

- [ ] Lane grid: four columns on a wide tab, two on a narrow panel, one at 390×844; no horizontal scrollbar at any width (verify in screenshots)
- [ ] Column header per lane: title + count + color accent; empty lanes keep their placeholder line
- [ ] Card anatomy: number badge + status dot + status word on the first line; two-line clamped subject; footer with owner avatars, relative time, sub-task progress chip — no markdown rendering on the card itself (that is ticket 04's detail view)
- [ ] Interaction invariants preserved: `data-board-column` / `data-task-ref` / `data-task-status` attributes; checkbox sits outside the row button; the menu stops its own clicks; the row button remains the drag handle; terminal cards have no checkbox; `acceptsDrop` legal-drop set unchanged (done←open, reopen out of done, 待处理→进行中 opens assign)
- [ ] Keyboard path intact: cards reachable by tab, menu opens the same moves, batch bar reachable
- [ ] Loading / error / empty surfaces unchanged in structure
- [ ] `npx vitest run packages/client-agent-team/tests/team-tasks.client.spec.tsx` green (structure assertions updated to the new card anatomy); `npm run typecheck` green
- [ ] `npm run test:browser` run; desktop and 390×844 screenshots of the board inspected (lanes, card hierarchy, drag highlight, batch bar); keyboard/focus and loading/error/empty states verified
- [ ] Commit: `feat: restructure the tasks board lanes and cards`
