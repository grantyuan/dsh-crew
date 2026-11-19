# tasks-kanban-inbox-removal

- **Status:** design confirmed (Plan A); implementation tickets written, none started
- **Last checked:** 2026-11-20
- **Current frontier:** `issues/01` (retire Human inbox UI) and `issues/02` (tasks board workspace scope) are ready and can start immediately; `03` (board lanes/cards) is blocked by 02, `04` (task detail markdown) by 02+03, `05` (docs exit) by all. Nothing is in progress or blocked on outside input. Spec: [spec.md](spec.md). The working tree carries unrelated uncommitted queue-strip changes that this work builds on top of and must not revert.
- **Completion conditions:** all five tickets checked off — Human inbox UI removed with old-snapshot downgrade, Tasks page bound to the browsed workspace, restructured kanban lanes/cards, in-page task detail rendering the anchor body through the shared Markdown pipeline with in-place actions; client suite, typecheck, `npm run test:browser` (desktop + 390×844) green and screenshots reviewed.
- **Formal-doc exit:** ticket 05 — `docs/frontend-design/sidebar-browser.md(.zh)`, `docs/team-collaboration/attention-and-messaging.md`, `packages/client-agent-team/README.zh.md`; CHANGELOG line deferred to release. Archive this work item only after the operator accepts the change on the dev profile (`dsh web --profile web-dev`).
