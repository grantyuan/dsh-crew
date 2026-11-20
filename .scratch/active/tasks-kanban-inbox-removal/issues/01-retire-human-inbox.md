# 01 — Retire the Human inbox interface

**What to build:** the Web Client no longer offers a 收件箱 surface: the sidebar shows 任务 and 消息中心 cards only, no inbox tab/page/navigation exists, and a persisted navigation snapshot that still says `inbox: true` (or `threadOrigin: 'inbox'`) loads to a legal face without erroring. Everything the inbox page merely *read from* keeps working: per-thread unread counts on the Channel page, the Human toast, the `team_inbox` agent tool, and the ledger inbox projection are all untouched — this ticket deletes the Human UI face only.

**Blocked by:** None — can start immediately.
**Status:** complete

- [x] Sidebar renders 任务 / 消息中心 cards in that order; no 收件箱 card, no inbox badge-sum polling left in the workspace browser
- [x] No inbox tab kind/id, no inbox case in the tab-body dispatch, no `selectInbox`/`setInbox` on navigation; `TeamTabFaceKind` and `TeamThreadOrigin` no longer contain `'inbox'`
- [x] `TeamInboxPage` and its client spec are deleted; inbox-page-only locale keys are removed from zh and en (shared formatters such as `formatInboxTime` keep their names)
- [x] Old-snapshot downgrade: parse of a snapshot containing `inbox: true` lands on the overview face; `threadOrigin: 'inbox'` degrades to `'messages'`; neither throws nor re-persists the removed fields — covered by a navigation spec case
- [x] Channel page unread counts, Human toast, `TeamCountBadge` (message center + channel users), `inbox.module.css` all still work — their specs pass unchanged
- [x] `packages/agent-team` has zero diff in this ticket; `team_inbox` tool and `@Remote('inbox')` untouched
- [x] `npx vitest run packages/client-agent-team/tests` green; `npm run typecheck` green; update the affected specs (tab types, tab open, navigation, sidebar order/sections, sidebar landing, tab body, slots, count badge, harness) rather than deleting assertions that still matter
- [x] Commit: `feat: retire the human inbox page from the client`
