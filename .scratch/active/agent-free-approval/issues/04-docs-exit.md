# 04 — Move durable conclusions into the maintained documents

**What to build:** the maintained docs describe the shipped approval rule: the tool chapter documents the gated `free` and the new approval tool, and the Host authority chapter carries the two new operation kinds.

**Blocked by:** 01, 02, 03 (docs follow code).
**Status:** complete

- [x] `docs/team-collaboration/tools.md`: `team_set_status` section states the approval gate (request → waiting → Human/leader decides; denied members keep working) — the current text at ~:63-65 still describes `free` as a direct declaration; a `team_agree_agent_free` section covers authority, params, and outcomes
- [x] `docs/architecture/host-authority.md`: entries for `team/member-free-requested` and `team/member-free-decided` (self-declaration vs human-or-leader authority, pending uniqueness, replay mirrors) — the current text at ~:25 still says a Member "commits `busy`/`idle`/`waiting`/`free` for itself through `team_set_status`"; also note the Host-internal `autoWorking: false` seam on the free-approval notices (a granted member stays sealed; only an explicit Human/leader message resumes)
- [x] Tool README(s) list the new tool if they enumerate tools
- [x] `npm run check:docs` green
- [x] Commit: `docs: document the agent free approval rule`
- [x] Not in this ticket: CHANGELOG line (release time), archiving the work item (after operator acceptance on the dev profile)
