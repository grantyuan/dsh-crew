# 01 — Ledger: free request and decide operations

**What to build:** the durable core of the free-approval rule. Calling for `free` no longer commits a plain status change: a new self-declared operation records the request (member declared status becomes `waiting`, a pending `freeRequest` lands on the member record, one per member), and a new human-or-leader operation decides it (agree → `free`, deny → `idle`, the pending mark cleared either way). Replay mirrors every commit check; both ops wake the workspace scope; notice prose builders exist in the queue-advance family.

**Blocked by:** None — can start immediately.
**Status:** complete

- [x] `AgentTeamAgentMember` gains `freeRequest?: { requestedAt: string }` (ISO-string timestamp per entity convention); both new op kinds added to the operation union with typed data
- [x] `team/member-free-requested`: self-declaration authority (actor is the member), refuses when a request is already pending or the member is already `free`, sets declared status `waiting` + pending mark, records `previous`; replay validation mirrors the checks including the previous-match rule
- [x] `team/member-free-decided`: human-or-leader authority branch (human asserted, else participating member with `leader === true`), refuses with no pending request; apply clears the mark and commits `free` (granted) or `idle` (denied); replay mirrors, including "exactly these member fields moved"
- [x] Both commit paths: byRequest idempotency + same-payload retry reuse + collision throw on differing payloads (existing commit pattern verbatim)
- [x] Both ops return memberWorkspaceScopes (workspace-scope wake; no Thread projection movement)
- [x] New prose module (queue-advance.ts family): `freeRequestNotice(handle)` and `freeDecisionNotice(handle, decision)` with the denied text carrying "continue working"
- [x] Ledger spec covers: self authority, duplicate refusal, already-free refusal, previous-match replay, human/leader/non-leader decide paths, decide-without-request refusal, granted member sealed by the existing delivery gate (Assistant send refused), denied member reachable again, workspace scope wake
- [x] `npx vitest run packages/agent-team/tests` green; `npm run typecheck` green
- [x] Commit: `feat: add ledger free request and approval operations`
