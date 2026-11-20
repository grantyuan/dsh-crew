# 02 — Tool layer: intercepted free, team_agree_agent_free

**What to build:** the model-facing flow. `team_set_status('free')` routes to the ledger request op and answers "request submitted, keep working"; the new `team_agree_agent_free` tool lets the designated leader agree or deny a member's pending request; tool descriptions teach the new contract; the tool list and preset validation stay consistent.

**Blocked by:** 01 (the ledger operations it routes to).
**Status:** complete

- [x] Host facade routes `status === 'free'` from the member status path to the ledger request op; the tool result text says the request is submitted and awaiting Human/leader approval, keep working meanwhile
- [x] `team_set_status` description updated: free is approval-gated (request → waiting → Human/leader decides); enum/params unchanged; `working` still not settable
- [x] New `team_agree_agent_free` tool: `member` (required) + `decision: 'agree' | 'deny'` (required); tool-side leader enforcement mirroring the leader-only tool pattern; description states the Human approves in the Web Client and a denied member keeps working
- [x] Tool registered in the agent tool-name list so preset validation passes; output renders the committed decision (member, granted/denied, resulting status)
- [x] Host notice announces: request notice to Human + designated leader (Assistant actor), decision notice to the member under the deciding actor's authority — mirroring the existing queue notice announce (explicit recipients, silent-fail logging when sealed)
- [x] Tool/host specs: free routing (not a direct status commit), agree/deny end-to-end through the facade, non-leader tool refusal, request-notice recipients, decision-notice authority
- [x] Response-guard suite still green without logic changes (free call remains a terminal turn closer)
- [x] `npx vitest run packages/agent-team/tests packages/tool-agent-team/tests` green; `npm run typecheck` green
- [x] Commit: `feat: gate team_set_status free behind leader approval`
