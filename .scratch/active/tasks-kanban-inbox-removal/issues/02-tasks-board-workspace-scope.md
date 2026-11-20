# 02 — Scope the tasks board to the browsed workspace

**What to build:** the 任务 page shows only the tasks of the workspace the Human is currently browsing in the sidebar selector. Opening the tab loads that one workspace; switching the selector with the tab open reloads the board for the new workspace; with no browsable workspace the page draws a guide empty state and sends no request. The cross-workspace merge and the workspace-name prefix on rows disappear.

**Blocked by:** None — can start immediately (independent of ticket 01; both touch the sidebar, so land 01 first if serial).
**Status:** complete

- [x] The tab body passes the tasks page the browsed workspace id — the navigation snapshot's `workspaceId` when it names a real workspace, otherwise the first visible workspace (same rule the workspace browser's `selectedId` speaks)
- [x] The tasks page issues exactly one `loadTasks({ workspaceId })` per refresh for that workspace; rows no longer carry a workspace-title wrapper; the `showWorkspace` prefix logic is gone
- [x] Header shows the 任务 title plus the current workspace name; lane counts unchanged
- [x] No browsable workspace → guide empty state (new zh/en locale keys), zero `loadTasks` calls
- [x] Switching the sidebar workspace while the tab is open refreshes the board to the new workspace's rows (the existing refresh-ticket anti-race still guards overlapping reads)
- [x] Board moves (`changeTasks`) and thread opens keep working — they now always use the page's single workspace id
- [x] `npx vitest run packages/client-agent-team/tests/team-tasks.client.spec.tsx` green with new cases (single-workspace load, selector-switch reload, guide empty state); `npm run typecheck` green
- [x] Commit: `feat: scope the tasks board to the browsed workspace`
