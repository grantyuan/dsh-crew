# 04 — In-page task detail with a Markdown body

**What to build:** clicking a task card's body no longer jumps to the Thread; it swaps the board for an in-page detail view of that task. The detail renders the task body — the Thread's anchor message (`readThread` returns it as `anchor.body`) — through the shared `MarkdownText` pipeline inside the same message-markdown typography the Thread page uses, so headings, lists, code blocks, tables, quotes and rules all display formatted automatically. The detail keeps the working actions in place (验收 / 关闭 / 重新打开 / 指派) and offers 打开完整 Thread as the explicit jump. A back control returns to the board.

**Blocked by:** 02 and 03 (the cards this opens come from the scoped, restructured board).
**Status:** complete

- [x] Card body click opens the detail in page-local state (no new tab kind, no navigation-snapshot change; leaving the tab or refreshing returns to the board); the row's checkbox, menu and drag handle do not trigger it
- [x] Detail data: one `readThread({ requestId, workspaceId, threadRef })` on open; loading skeleton and error-with-retry surfaces; the anchor body renders inside the message-markdown class via `MarkdownText` with the same labels pattern the message component builds from `t`
- [x] Markdown actually formats: a body with a heading, list, fenced code block and table renders them styled (spec asserts at least heading + list rendering)
- [x] Detail header: task number, status word, workspace lane context, owner stack; a visible 返回看板 control
- [x] Actions work in place: 验收 / 关闭 / 重新打开 go through the same resolve path as the board (board refreshes, detail stays open and re-derives the row by taskRef); 指派 reuses the existing assign dialog; 打开完整 Thread navigates with the `tasks` thread origin
- [x] A change wake while the detail is open does not crash or strand stale rows (rows refresh in place; detail re-resolves its row or returns to the board if the task vanished)
- [x] New zh/en locale keys for detail labels; no inbox-era keys reintroduced
- [x] `npx vitest run packages/client-agent-team/tests/team-tasks.client.spec.tsx` green with new cases (open via card click, markdown rendering, actions, back); `npm run typecheck` green
- [x] `npm run test:browser` run; desktop and 390×844 screenshots of the detail view inspected (readable typography at 390 width, back control reachable, actions not clipped)
- [x] Commit: `feat: open task details in the board with a markdown body`
