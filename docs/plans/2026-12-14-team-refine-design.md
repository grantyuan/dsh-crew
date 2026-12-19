English | [中文](2026-12-14-team-refine-design.zh.md)

# Team Refinement Wave — Design

Date: 2026-12-14 · Status: proposed (implementation in progress) · Branch: feat/team-refine

## Goal

Refine the dsh-crew Agent Team along four axes requested by the operator:

1. Refine all agent-team system prompts — decrease length, remove useless description.
2. Add a decision-model support as a tool; its configuration lives in a global UI page.
3. As agent manager, never call a tool that always occupies the main session thread —
   team members cannot deliver messages to a manager that is blocked waiting.
4. Refine the new-message mention logic (context injection) — today context often
   reaches an agent only on explicit mention, a long delay, or a fresh human prompt.

## Current state (evidence)

- Prompt surface: 19 model-facing tools in `packages/tool-agent-team/src/index.ts`
  (names in `AGENT_TEAM_TOOL_NAMES`, member-runtime.ts:45-65). Descriptions run up to
  2421 chars (index.ts:471 team_message), 1350 (:1292), 1300 (:989 team_watch),
  1234 (:1147 team_job), 1094 (:740 team_view). Host-injected guidance paragraphs also
  live in `packages/agent-team/src/index.ts` (role paragraphs, wake notices).
- Prompt assembly: `member-runtime.ts` — MEMBER_PROMPT_SECTION_NAME 'team:member-prompt'
  (order 10300), carried prompt via member-prompt-carry.ts, protected sections include
  every tool's `tool:<name>` section; `applyMemberToolPolicy` restricts the member tool
  surface to the allow-list union.
- LLM-assisted precedents (pure construction + tolerant parsing, per-feature model
  selection): member-prompt-curation.ts (buildCurateMessages/parseCurateProposal),
  context-relevance.ts (bounded relevance score), thread-digest.ts
  (buildDigestMessages/parseThreadDigest) with digestModelSelection(workspaceId) at
  agent-team/src/index.ts:5581. Model type: AgentTeamModelSelection
  (provider/model/reasoningEffort) at types/entities.ts:184.
- Settings UI: client registers `settings.section` via ctx.slots.inject
  (client-agent-team/src/client/index.ts:603 → HumanSettingsSection.tsx). Reusable
  form helpers: multi-menu-field.tsx, schedule-recurrence-field.tsx.
- Manager wake path: team_watch already samples on a cadence and posts Team Assistant
  notices into the leader's Inbox; it never resets, interrupts, or messages the watched
  Member. Unaddressed sends notify the leader when one exists (index.ts:7647
  announceUnaddressedSend → unaddressedSendNoticeText, mentions.ts:76-83).
  queue-advance.ts wake notices restate routing discipline. member-context.ts injects
  <team-member-private-memory> at agent/pre-step.

## Design

### R1 — Prompt refinement

Rewrite every model-facing string the plugin injects, keeping contracts intact:

- Tool descriptions (19) + parameter descriptions: target ≤450 chars description,
  ≤160 chars per parameter. Structure: what it does → when to use → key constraints.
  Cut: duplicated examples, restatements of the tool name, tone padding.
- Host-injected guidance (role paragraph, wake notices, acceptance guidance): keep the
  discipline, drop redundancy; each guidance paragraph stays under ~120 words.
- No tool renames, no parameter/enum changes, no persisted-id changes (AGENTS.md guardrail).
- Add a length-guard test asserting each description ≤ its budget so regressions are caught.

### R2 — Decision-model tool (team_decide)

- New tool in tool-agent-team; added to AGENT_TEAM_TOOL_NAMES so members and manager get it.
- Input: `{ question, options[], context?, workspace? }`. Output:
  `{ choice, rationale, confidence }` — a structured recommendation the caller may adopt.
- Host side: new `decision-model.ts` following the established pattern — pure message
  construction (buildDecideMessages) + tolerant parsing (parseDecideProposal), bounded
  like context-relevance.ts (one recommendation, never durable side effects).
- Model resolution: the calling member's selected decision-model configuration
  first, then the deployment-wide default configuration, then the calling
  member's own current model route (graceful default — the tool never fails
  for missing config).
- Failover: within a configuration the ordered models fail over — a route
  that fails at the stream level, truncates, or answers off-contract moves
  the call to the next candidate.
- Configuration (standalone UI): a dedicated "Decision models" settings
  section (settings.section → DecisionModelSettings.tsx) manages
  deployment-wide decision-model configurations — each a Human-given name
  plus an ordered route list (primary first, up to four failover candidates
  behind) — plus the default configuration `team_decide` falls back to.
- Member selection: Members select one configuration (or none) in the agent
  editor; the Member's `decisionModel` field stores the configuration id,
  validated against the kept configurations at write time.
- Storage: the Host persists the whole list plus the default as volatile
  settings (`decisionModelProfiles`, `decisionModelDefaultProfileId`) and
  rewrites them in one validated commit through `setDecisionModelProfiles`.
- Rationale: "decision model support as tool" reads as LLM-assisted recommendation; the
  operator did not answer the clarification question in time (ask_user_question timed out),
  so this is a documented assumption — see Assumptions.

Alternatives considered: (A) decision-record-only tool (no LLM) — rejected, it adds no
model support; (B) both record and recommend — rejected as speculative registry creep
(AGENTS.md: one authoritative projection per concept).

### R3 — Non-blocking manager

Principle: every tool the manager can call returns control immediately; asynchronous
progress arrives as Inbox notices that wake the manager on its next turn.

- Audit each manager-facing tool for blocking semantics. team_watch already samples on a
  cadence and notifies (non-blocking) — keep. team_message/team_queue fire-and-forget —
  keep. Any wait-style call must be bounded: return a sample or schedule a wake, never
  hold the session thread (no polling loops inside a tool).
- Manager guidance paragraph updated to teach the event-driven pattern: dispatch → end
  turn → wake on Inbox notice (watch notices, liaison, truncation, queue-advance wakes).
- Member→manager delivery is guaranteed by construction: messages post to the manager's
  Inbox ledger and the Host wakes the manager; the manager is never required to be
  actively polling to receive them.

### R4 — Mention / context-injection refinement

Gap today: an agent usually gains new-message context only when @-mentioned, after a
long delay, or when the human sends a fresh prompt. Unaddressed member-to-member sends
on an active thread do not reliably reach the members active on it.

- Keep mention resolution as-is (resolveBodyMentions/scanBodyHandles in mentions.ts work).
- Extend the unaddressed path: when a send names no member, the leader is notified
  (existing, index.ts:7647) AND a thread digest is offered to the members active on that
  thread (those holding tasks or recently posting there), reusing thread-digest.ts, so
  they receive context without an explicit mention.
- Wake-time context: Inbox wake notices carry a short digest excerpt of recent thread
  activity (bounded by DIGEST_MAX_TOKENS), so a woken agent has the surrounding context
  in the same delivery — no separate fetch round-trip.
- Event-driven by construction: notices post on send, not on a sampling delay.

## Verification plan

- Unit tests: decision-model construction/parsing; mention + unaddressed-digest paths;
  prompt length guards; wake-notice content.
- `npm run test` per touched package; `npm run test:browser` required because R2 adds
  visible settings UI (AGENTS.md).
- Manual: inspect the standalone Decision-models settings page at desktop and 390×844.

## Assumptions pending operator review

1. Decision model = LLM-assisted recommendation tool (clarification timed out).
2. Decision-model config placed in a standalone "Decision models" settings page (superseding the original wave's single field inside the existing global Team settings section, per operator direction).
3. Fallback when no decision model configured = caller's own model route.

## Out of scope

- Preset redesign beyond adding the new tool; renaming persisted runtime ids;
  changing Harness upstream (Team stays an external plugin).
