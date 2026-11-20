# 05 — Move durable conclusions into the maintained documents

**What to build:** the maintained docs describe the shipped truth: no 收件箱 card or page in the sidebar story, and the 任务 chapter documents the workspace-scoped board with the in-page Markdown detail. Nothing in `docs/` still defines behavior the code no longer has.

**Blocked by:** 01, 02, 03, 04 (docs follow code).
**Status:** complete

- [x] `docs/frontend-design/sidebar-browser.md` and `.zh.md`: the Inbox section and its sidebar-card rows are removed; the card list reads 任务 / 消息中心; the Tasks chapter describes the browsed-workspace scope, the lane/card anatomy, and the detail view with Markdown body
- [x] `docs/team-collaboration/attention-and-messaging.md`: Human-facing inbox references now point at the message center and the toast; agent-side `team_inbox` mentions untouched
- [x] `packages/client-agent-team/README.zh.md`: feature list drops the inbox, describes the scoped board + detail
- [x] `npm run check:docs` green (routing branches respected per docs/AGENTS.md)
- [x] Commit: `docs: describe the workspace-scoped tasks board without the inbox`
- [ ] Not in this ticket: CHANGELOG line (added at release time per the batched cadence), and archiving this work item (only after the operator accepts the change on the dev profile)
