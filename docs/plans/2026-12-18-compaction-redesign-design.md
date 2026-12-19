# Compaction Redesign — Design

English | [中文](2026-12-18-compaction-redesign-design.zh.md)

Date: 2026-12-18 · Status: approved (implemented in this change)

## Goal

Compaction previously shadowed essentially the whole conversation surface. The redesign makes compaction preserve the agent's memory and the provider's cache while saving tokens, and lets the agent recover any historical compressed fragment:

1. These are not compressed: the system prompt, tool definitions, the last three conversations, AGENTS.md (unless the file changed), and skills (unless newly added or changed).
2. The compressed information's original data is saved to disk, and the storage address is injected into context for the agent's recall/retrieval.
3. After compaction, unchanged standing context (system prompt, AGENTS.md, skills) is not wastefully re-injected or re-summarized.
4. Outcomes: maximum memory retention, higher cache hit rate, lower token consumption, and recoverable historical fragments.

## Current state (evidence)

- Surface layout: the `system/message` head is surface node 0 and is excluded from every compactable range (harness `region.ts selectCompactableRange`); tool schemas ride the request `tools` header and are not surface messages at all, so compaction cannot touch them.
- Forced reduction already retains the most recent three `user/message` boundaries (`forced-compaction.ts FORCED_COMPACTION_RETAIN_REQUESTS = 3`) — but it counted every `user/message` event, so program-injected context (memory blocks, skill catalogs, AGENTS.md baselines, hints, runtime snapshots) consumed retention slots that belong to real conversations.
- AGENTS.md, skills, and private memory are injected as separate `user/message` producers with change detection (digest/baseline/version checks); after compaction shadows them, their producers re-inject because the "is my payload still surface-visible" check fails — self-healing, but the checkpoint still wasted budget re-summarizing content that is re-provided anyway.
- An interrupted compaction (process restart mid-summarization) leaves an unmatched `compaction/start` holding the session's compaction lock; `assertCompactionInactive` then rejects every later compaction as busy forever. Observed live on a delegated child session (`call_0a374e932a784bd3b6e6e4e1`, "dev-thomas-13"): six successful compactions, then `compaction/start` at 03:57 with no `summary`/`end` and no further activity.

## Design

### 1. Stable protected prefix

- The system head (node 0) and the request-header tool schemas stay exactly as the harness places them: never compacted, byte-stable across turns, so the provider prefix cache keeps hitting.
- The last-three retention counts only real conversation requests: a `user/message` whose producer declares an injected-context form (`instructions`, `catalog`, `snapshot`, `notice`, `recall`) never consumes a retained slot (`isConversationBoundary` in `forced-compaction.ts`). Form-less messages and `relay` — human turns and delegated work relays — are conversations. Injected messages ride inside the kept region and are re-provided by their producers when shadowed, so unchanged AGENTS.md/skills/memory context is never re-summarized.

### 2. Compressed middle

- The checkpoint keeps the shipped eight-section structure (`COMPACTION_INSTRUCTION`), plus one new rule: injected context messages are re-provided automatically after compaction — capture only task-relevant facts from them, never reproduce their contents.
- The summary request stays a genuine prefix of the routed request (system head + region + tools + instruction), preserving the provider's warm KV cache for the auxiliary call.
- A provider that prices the replay higher than the density heuristic and still rejects the request earns a bounded retry: the replay shrinks to its recent tail — up to twice, refitting the generation budget each time — before the failure surfaces, so estimator drift never deadlocks a compression.

### 3. Originals archive on disk

- Every compaction archives its region's originals before the checkpoint replaces them (`compaction-archive.ts`): one JSONL file per compaction — one message per line (`id`, `role`, `source`, `content`) — plus a file-level `index.jsonl` (`file`, `fragments`, `createdAt`).
- Location: a Member archives under `<private>/compaction-archive/` beside `memory.md`, `notes/`, and `skills/`; a delegated child (no Member directory) archives under `dshHomePath('agent-team', 'compaction-archive', 'v1', <sanitized session id>)`.
- The archive is a stable, versioned, machine-readable recall contract; the bundle never owns an index or a retrieval service.
- Archiving is best-effort: an archive failure degrades the compaction to summary-only recall (checkpoint still lands) and is reported on the `[agent-team]` console lane.

### 4. Recall pointer injection

- The committed checkpoint carries a deterministic one-line pointer block (`renderArchivePointer`): the archive file address, the index address, the fragment count, and the recall routes — independent of what the summarizing model wrote.
- The standing private-memory block lists the archive directory (`member-context.ts memoryPathsBlock`), so the recall address is in context even between compactions.
- Recall is delegated: the agent reads the JSONL files directly, or through an externally configured memory MCP when the operator has one. The Team adds no recall tool of its own.

### 5. Stale compaction-lock recovery

- `repairStaleCompactionLock` (`forced-compaction.ts`) mirrors the engine's entry-state rule: when the newest compaction bracket opened without closing and no newer `session/end-seed` re-parents it, the policy appends the matching log-only `compaction/end` (carrying the opening marker's `compactionId`, `sourceCommandId`, and `turn` plus a recovery `error` string) before weighing the tiers.
- The repair runs at every pre-step and on every reactive keep-recent path, is idempotent per bracket, and never gates the step: a cleanly closed bracket or a seed-re-parented marker is left alone.

## Outcome mapping

- **Memory retention**: nothing is lost — full originals archived verbatim; the checkpoint carries semantic state; `memory.md` keeps standing durable memory.
- **Cache hit rate**: the stable prefix (system prompt, tools, unchanged AGENTS.md/skills/memory) stays byte-stable; checkpoints and pointers land at the tail after it.
- **Token savings**: the context holds stable prefix + compact checkpoint + one pointer line + the recent tail; the archived middle never re-enters context, and the checkpoint skips re-provided content.
- **Recoverability**: the pointer names the archive address in every checkpoint and in the standing memory block; recall goes through file reads or the operator's configured MCP.

## Implementation map

- `packages/agent-team/src/compaction-archive.ts` (new): archive directory contract, JSONL + index writer, pointer renderer.
- `packages/agent-team/src/member-compaction.ts`: archive both summarize paths, append the pointer block to the checkpoint, new instruction rule.
- `packages/agent-team/src/forced-compaction.ts`: conversation-boundary counting, `repairStaleCompactionLock`, policy repair calls.
- `packages/agent-team/src/member-context.ts`: archive directory in the standing memory paths block.
- Tests: `compaction-archive.spec.ts` (new), `forced-compaction.spec.ts`, `member-context.spec.ts`, `member-lifecycle.spec.ts`.