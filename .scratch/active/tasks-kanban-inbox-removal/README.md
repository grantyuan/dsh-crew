# tasks-kanban-inbox-removal

- **Status:** complete — all five tickets landed and verified; archiving awaits operator acceptance on the dev profile
- **Last checked:** 2026-11-21
- **Current frontier:** nothing in progress. Landed on `feat/tasks-kanban-inbox-removal`: inbox retirement (e18178d + 5855e36), tasks board workspace scope (6a42c72), board lanes/cards restructure (486de79), in-page task detail with a Markdown body (718b24e), docs exit (ca499e4); e2e scenarios retargeted past the retired inbox card (e58a897). The agent-free-approval work item shares the branch and is also complete.
- **Completion conditions:** met — Human inbox UI removed with old-snapshot downgrade, Tasks page bound to the browsed workspace, restructured kanban lanes/cards, in-page detail renders the anchor body through the shared Markdown pipeline with in-place actions; client/agent/tool suites, typecheck, lint, check:docs, and `npm run test:browser` (8/8) green; screenshots reviewed at desktop and 390×844.
- **Formal-doc exit:** done (ca499e4) — `docs/frontend-design/sidebar-browser.md(.zh)`, `attention-and-messaging.md(.zh)`, `boundaries.md(.zh)`, `docs/README.md` indexes, `packages/client-agent-team/README(.zh).md`. CHANGELOG line deferred to release. Archive into `.scratch/archive/2026-11/` after the operator accepts on the dev profile (`dsh web --profile web-dev`).
