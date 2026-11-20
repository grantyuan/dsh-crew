# agent-free-approval

- **Status:** design confirmed; tickets written, none started
- **Last checked:** 2026-11-20
- **Current frontier:** `issues/01` (ledger free-request + decide ops) is ready and blocks 02/03; `02` (tool layer + guard) and `03` (Human approval UI) unblock after 01; `04` (docs exit) is last. Spec: [spec.md](spec.md). Work runs on branch `feat/tasks-kanban-inbox-removal`, ahead of the parallel kanban work item (its tickets 02–05 resume after this item).
- **Completion conditions:** `team_set_status('free')` lands as a pending request (waiting + `freeRequest`), `team_agree_agent_free` works leader-side with agree/deny, the Human approves in the Agent row, notices follow the queue-advance prose family, replay/idempotency mirrors hold, ledger/tool/client specs green, `npm run test:browser` green with screenshots reviewed.
- **Formal-doc exit:** ticket 04 — `docs/team-collaboration/tools.md`, `docs/architecture/host-authority.md`, tool README if it lists tools; CHANGELOG line deferred to release.
