# tasks-kanban-inbox-removal

- **Status:** design confirmed (Plan A), not yet implemented
- **Last checked:** 2026-11-20
- **Current frontier:** spec.md is the confirmed decision snapshot; no tickets exist yet. Next step: produce the implementation plan / tracer-bullet tickets (`issues/01-…`) from the spec, then implement — inbox removal, Tasks page workspace binding, board redesign, in-page task detail with Markdown rendering.
- **Completion conditions:** Human inbox UI removed (page/tab/card/navigation/locales + old-snapshot downgrade), Tasks page bound to the current workspace, redesigned board lanes/cards shipped, in-page task detail renders anchor body via the shared Markdown pipeline with accept/close/reopen/assign + thread entry; specs updated; `npm run test:browser` green with desktop and 390×844 screenshots reviewed.
- **Formal-doc exit:** `docs/frontend-design/sidebar-browser.md(.zh)`, `docs/team-collaboration/attention-and-messaging.md`, `packages/client-agent-team/README.zh.md` (+ CHANGELOG line at release); see spec.md §9.
