# 03 — Human approval surface in the Web Client

**What to build:** the Human's approve/deny entry. An Agent row with a pending free request shows a 下班待审批 marker and gains 批准下班 / 拒绝下班 menu actions; both post the decide Remote (human actor injected Host-side) and never flip anything optimistically — the workspace wake refreshes the row. No inbox-era surfaces return; the row is the surface.

**Blocked by:** 01 (the decide op and projection field it reads); lands naturally after 02 (same host surface) but only 01 is a hard blocker.
**Status:** complete

- [x] Member status projection exposes the pending request to the Client (browser-safe member status type carries it)
- [x] Row: pending marker renders next to the work-status chip only while a request is pending; nothing renders when absent
- [x] Row menu: 批准下班 / 拒绝下班 entries appear only for a pending agent member; each posts the decide Remote with its own stable requestId, reports failures in place, and relies on the wake to refresh (non-optimistic)
- [x] New `@Remote` on the Host injecting the human actor; typed Remote declaration + generated artifacts via the generator (never hand-edited); client slot wired through the existing pages payload
- [x] zh/en locale keys for the marker, menu entries, and outcome feedback lines
- [x] Client spec: marker render, menu visibility, non-optimistic commit behavior (row updates on wake, not on click), failure reporting
- [x] `npx vitest run packages/client-agent-team/tests` green; `npm run typecheck` green
- [x] `npm run test:browser` run; desktop and 390×844 screenshots inspected (marker, menu, keyboard/focus)
- [x] Commit: `feat: let the human approve agent free requests in the row`
