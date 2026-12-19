/**
 * Team Member compaction engine.
 *
 * The Member preset mounts this row in place of the shipped `compaction-basic`
 * so the summarizer can honour one Member's durable `compressionModel`. It
 * reuses the shipped basic engine wholesale — replay, retention, pruning, and
 * durability all stay on the maintained path — and customizes only the sole
 * documented hook, `summarize()`: when the Member pins a compression model the
 * one-shot summary runs through it, otherwise the routed conversation model
 * summarizes exactly as the shipped engine would. Every compaction also
 * archives its region's originals to the agent's compaction archive directory
 * and appends a deterministic recall pointer to the checkpoint, so no
 * historical fragment is lost to compaction and the archive address is always
 * present in context.
 * @module @grantyuan/dsh-crew/member-compaction
 */
import { BasicCompactionEngine } from '@deepseek-ai/dsh-compaction-basic'
import { CONTEXT_WINDOW_EXCEEDED_CODE, BlockAssembler, LlmError, contentHasImage } from '@deepseek-ai/dsh-llm'
import type {
  ContentBlock, FinishReason, GenerateOptions, Message, RequestMessage, TokenUsage, ToolSchema,
} from '@deepseek-ai/dsh-llm'
import type { Agent } from '@deepseek-ai/dsh-agent'
import {
  archiveCompactedRegion, compactionArchiveDirectory, renderArchivePointer,
} from './compaction-archive.ts'
import type { CompactionArchiveRegion } from './compaction-archive.ts'
import type { AgentTeamAgentMember } from './types.ts'
// Type-only: loads the token-meter service's Context augmentation so the engine
// can price the summary replay through `ctx.tokenMeter.estimateMessage`.
import type {} from '@deepseek-ai/dsh-token-meter'

export const name = 'wowyuarm-agent-team-member-compaction'

/**
 * The replayed conversation surface the summarizer condenses. Structural mirror
 * of the shipped seam (the package does not re-export it at its root), so this
 * preset plugin needs no deep package subpath.
 */
interface SummarizationInput {
  readonly tools?: readonly ToolSchema[]
  readonly messages: readonly Message[]
}

/**
 * Safe summary content plus the exact auxiliary call envelope. Structural mirror
 * of the shipped result; this engine always takes the LLM-seam path, so the
 * `llmStreamCall: true` branch is the one it produces.
 */
type SummaryCheckpoint = {
  readonly summary: ContentBlock[]
  readonly provider: string
  readonly model: string
  readonly maxTokens?: number
  readonly usage?: TokenUsage
} & (
  | { readonly rawOutput: ContentBlock[]; readonly llmStreamCall: true }
  | { readonly rawOutput?: ContentBlock[]; readonly llmStreamCall?: never }
)

/**
 * The compaction instruction appended as the final user message after the
 * replayed conversation, so the auxiliary call is a genuine prefix of the last
 * routed request and the provider's warm prefix cache is reused.
 */
const COMPACTION_INSTRUCTION = [
  'You are now acting as a compaction engine for this AI coding assistant. Condense the conversation ABOVE into a structured checkpoint that lets another model resume the work with no loss of essential context.',
  '',
  'Output EXACTLY the Markdown structure below: keep every section, in order. Use terse bullets, not prose paragraphs. Write "(none)" for an empty section — never drop a section.',
  '',
  '## Primary Request and Intent',
  "- [the user's original and evolving goals; quote verbatim where the exact wording matters]",
  '',
  '## Key Technical Concepts',
  '- [technologies, frameworks, patterns, and conventions in play]',
  '',
  '## Files and Code',
  '- [exact path: why it matters, key changes or snippets]',
  '',
  '## Errors and Fixes',
  '- [error: how it was resolved, plus any related user feedback]',
  '',
  '## Pending Jobs',
  '- [explicitly requested work not yet completed]',
  '',
  '## Current Work',
  '- [precisely what was in progress at this checkpoint]',
  '',
  '## Next Step',
  '- [the single next action, directly in line with the most recent request, or "(none)"]',
  '',
  '## Critical Context',
  '- [decisions and their rationale, constraints, user preferences, open questions, data needed to continue]',
  '',
  'Rules:',
  '- Write concise English engineering prose. Preserve exact file paths, commands, error strings, identifiers, numeric values, function signatures, and syntax fragments.',
'- Capture user feedback and explicit instructions faithfully, especially corrections.',
'- Injected context messages (workspace instructions such as AGENTS.md, skill catalogs, private-memory blocks, runtime snapshots) are re-provided automatically after compaction; capture only task-relevant facts from them and never reproduce their contents in the checkpoint.',
'- Do NOT mention this summarization request or that the context was compacted.',
  '- Output only the checkpoint text: do not call any tool or take any other action.',
  '- If the conversation already contains a <compacted-summary> block, it is a PRIOR checkpoint. Do not copy it forward verbatim: preserve still-true facts, drop stale ones, and merge newer information into a single consolidated summary under the same structure.',
].join('\n')

/**
 * The one-shot summary request replays the conversation beside the checkpoint
 * instruction and the route's tool schemas, then generates the checkpoint. A
 * summary budget sized without the window can ask for more output than the
 * window leaves after that replay — the provider truncates it at the cap before
 * a complete checkpoint lands, so a near-full context never actually compacts.
 * The floor keeps the checkpoint useful even when the replay crowds the window:
 * it is sized for a reasoning model's structured checkpoint plus the reasoning
 * it generates, so a near-full context still reserves enough output to land a
 * complete checkpoint (the replay trims to make room) instead of truncating; the
 * non-message overhead is priced from the real tool schemas and instruction
 * rather than a flat guess, so a tool-rich preset reserves what it carries.
 */
const SUMMARY_TOKEN_FLOOR = 12288

/** The token meter's fixed text-density heuristic, reused to price tool schemas. */
const CHARS_PER_TOKEN = 4

/**
 * Price the non-message part of the summary request: the replayed tool schemas
 * plus the checkpoint instruction. Both ride beside the conversation messages
 * the budget fit already prices, so the fit must reserve them too — a tool-rich
 * preset carries tens of thousands of schema tokens that a flat overhead would
 * under-count, overflowing the window before the checkpoint can land.
 */
export function estimateSummaryRequestOverhead(
  tools: readonly ToolSchema[] | undefined,
  instruction: string,
): number {
  const toolsTokens = tools === undefined || tools.length === 0
    ? 0
    : Math.ceil(JSON.stringify(tools).length / CHARS_PER_TOKEN)
  return toolsTokens + Math.ceil(instruction.length / CHARS_PER_TOKEN)
}

/**
 * Cap the configured summary budget to the window's remaining headroom after
 * the replayed conversation, its tools, and the checkpoint instruction, so the
 * summary request fits the routed model's context window. Without a window the
 * configured budget stands; the floor keeps the checkpoint useful even when the
 * replay nearly fills the window.
 */
export function fitSummaryMaxTokens(configured: number, window: number | undefined, replayTokens: number): number {
  if (window === undefined) return configured
  return Math.min(configured, Math.max(SUMMARY_TOKEN_FLOOR, window - replayTokens))
}

/**
 * The number of most-recent replayed messages the summary request keeps: the
 * oldest messages drop one at a time until the replay plus its generation
 * budget fits the window beside the request overhead. A conversation that grew
 * past its window cannot be replayed whole — keeping the recent tail still
 * yields a useful checkpoint, because the checkpoint prioritizes current state.
 * Without a window the full replay stands. At least one message always remains.
 */
export function fitReplayCount(
  window: number | undefined,
  configured: number,
  estimates: readonly number[],
  overhead: number,
): number {
  if (window === undefined) return estimates.length
  let kept = estimates.length
  let keptTokens = estimates.reduce((sum, tokens) => sum + tokens, 0)
  let budget = fitSummaryMaxTokens(configured, window, keptTokens + overhead)
  while (kept > 1 && keptTokens + overhead + budget > window) {
    keptTokens -= estimates[estimates.length - kept] ?? 0
    kept -= 1
    budget = fitSummaryMaxTokens(configured, window, keptTokens + overhead)
  }
  return kept
}

/** The overflow retries one summarize call makes before surfacing the provider failure. */
export const OVERFLOW_REPLAY_RETRIES = 2

/** The replay-keeping factor each overflow retry applies: the recent tail, floored at one message. */
const OVERFLOW_REPLAY_KEEP_FACTOR = 0.7

/**
 * Whether a summarization failure is the provider rejecting the request for
 * exceeding its context window — the one failure a smaller replay can fix.
 * Matched on the harness's overflow code or the provider's own wording,
 * because a proxy's 400 text need not carry the code.
 */
export function isContextOverflowError(error: Error): boolean {
  if ((error as { readonly code?: unknown }).code === CONTEXT_WINDOW_EXCEEDED_CODE) return true
  const text = error.message.toLowerCase()
  return text.includes('exceeds the context') || text.includes('context window')
    || text.includes('context_length_exceeded') || text.includes('too many tokens')
}

/** The replay count the next overflow retry keeps: the recent tail, floored at one message. */
export function shrinkReplayKept(kept: number): number {
  return Math.max(1, Math.floor(kept * OVERFLOW_REPLAY_KEEP_FACTOR))
}

export class MemberCompactionEngine extends BasicCompactionEngine {
  protected override async summarize(
    input: SummarizationInput,
    agent: Agent,
    signal?: AbortSignal,
  ): Promise<SummaryCheckpoint> {
    // The Host service is resolved at summarize time, never through plugin
    // inject: this row mounts while the Host itself is still restoring Members,
    // and a declared dependency on `agentTeam` would hold the preset mount open.
    const member = this.ctx.get('agentTeam')?.memberForAgent(agent)
    // The summary target is the Member's pinned compression model when present,
    // otherwise the conversation's own persisted route; with neither, the
    // shipped engine resolves the target and sizes the summary itself.
    const persisted = agent.session.requestContext()
    const target = member?.compressionModel
      ?? (persisted === undefined ? undefined : { provider: persisted.provider, model: persisted.model })
    if (target === undefined) {
      const result = await super.summarize(input, agent, signal)
      const archive = await this.archiveRegion(input, agent, member)
      return { ...result, summary: withArchivePointer(result.summary, archive) }
    }
    // The summary must fit the routed window beside the replayed conversation,
    // so the oldest messages drop until the replay plus its generation budget
    // fits — an unfitted request is rejected (or truncated at the cap) before
    // any checkpoint token lands. The sizing prices the replay with a density
    // heuristic; the provider's own tokenizer can price the same text higher, so
    // a context-window rejection shrinks the replay and retries instead of
    // surfacing the identical fitted request forever — the policy's step retry
    // would recompute the same fit and never land a checkpoint.
    const window = await this.resolveSummaryWindow(target, agent)
    const estimates = input.messages.map(message => this.ctx.tokenMeter.estimateMessage(message))
    const requestOverhead = estimateSummaryRequestOverhead(input.tools, COMPACTION_INSTRUCTION)
    const label = member?.memberId ?? agent.session.id
    let kept = fitReplayCount(window, this.config.maxTokens, estimates, requestOverhead)
    for (let attempt = 0; ; attempt += 1) {
      const replayTokens = estimates.slice(estimates.length - kept)
        .reduce((sum, tokens) => sum + tokens, 0) + requestOverhead
      const maxTokens = fitSummaryMaxTokens(this.config.maxTokens, window, replayTokens)
      // Diagnostic: the fitted budget is the decision an operator reads when a
      // Member near the window's top still fails to compact — the replayed region,
      // how much is kept, the priced overhead, and the output budget it leaves.
      // Emitted on the console lane the staged-compaction decisions use, because a
      // product profile mounts no console exporter for `ctx.logger`.
      console.warn('[agent-team]',
        `summary budget for ${label}: `
        + `target=${target.provider}/${target.model} window=${window ?? 'unknown'} `
        + `region=${estimates.reduce((sum, tokens) => sum + tokens, 0)} kept=${kept}/${estimates.length} `
        + `overhead=${requestOverhead} maxTokens=${maxTokens}`
        + (attempt === 0 ? '' : ` attempt=${attempt + 1}`))
      const messages: RequestMessage[] = [
        ...input.messages.slice(input.messages.length - kept),
        // The instruction message is a static literal; freezing it inline keeps
        // the engine's closure surface free of an extra utility package.
        Object.freeze({
          role: 'user' as const,
          content: Object.freeze([Object.freeze({ type: 'text' as const, text: COMPACTION_INSTRUCTION })]),
        }),
      ]
      const options: GenerateOptions = {
        provider: target.provider,
        model: target.model,
        messages,
        toolHistory: agent.session.toolHistory(),
        ...(input.tools === undefined ? {} : { tools: [...input.tools] }),
        maxTokens,
        sessionId: agent.session.id,
        purpose: 'compaction',
        ...(signal === undefined ? {} : { signal }),
      }
      const assembler = new BlockAssembler()
      for await (const chunk of this.ctx.llm.stream(options)) assembler.push(chunk)
      console.warn('[agent-team]',
        `summary result for ${label}: `
        + `finish=${assembler.finish.kind} outputTokens=${assembler.usage?.outputTokens ?? 0} maxTokens=${maxTokens}`)
      const finishFailure = finishError(assembler.finish)
      if (finishFailure === undefined) {
        const rawOutput = assembler.blocks()
        const archive = await this.archiveRegion(input, agent, member)
        return {
          summary: withArchivePointer(summaryText(rawOutput), archive),
          rawOutput,
          llmStreamCall: true,
          provider: target.provider,
          model: target.model,
          maxTokens,
          ...(assembler.usage === undefined ? {} : { usage: assembler.usage }),
        }
      }
      if (!isContextOverflowError(finishFailure) || attempt >= OVERFLOW_REPLAY_RETRIES) throw finishFailure
      const nextKept = shrinkReplayKept(kept)
      console.warn('[agent-team]',
        `summary replay shrunk for ${label}: the provider rejected the ${kept}-message replay as over the window; retrying with the most recent ${nextKept}`)
      kept = nextKept
    }
  }

  /**
   * Archive one region's originals so the checkpoint never is the only place
   * the historical fragments exist. Best-effort by contract: an archive
   * failure degrades the compaction to summary-only recall — the checkpoint
   * still lands — and never fails the compaction itself.
   */
  private async archiveRegion(
    input: SummarizationInput,
    agent: Agent,
    member: Pick<AgentTeamAgentMember, 'memberId' | 'privateMemoryPath'> | undefined,
  ): Promise<CompactionArchiveRegion | undefined> {
    const label = member?.memberId ?? agent.session.id
    try {
      const archive = await archiveCompactedRegion(
        compactionArchiveDirectory({ member, sessionId: agent.session.id }),
        input.messages,
      )
      // Diagnostic lane matches the budget/result lines: a product profile
      // mounts no console exporter for `ctx.logger`.
      console.warn('[agent-team]',
        `compaction archive for ${label}: ${archive.file} (${archive.fragments} messages)`)
      return archive
    } catch (error) {
      console.warn('[agent-team]',
        `compaction archive failed for ${label}: ${error instanceof Error ? error.message : String(error)}; the checkpoint stays summary-only`)
      return undefined
    }
  }

  /**
   * The window that must hold the replayed conversation plus the summary: the
   * target route's owned capacity when it discloses one, else the Session's
   * persisted request context, so a route that discloses no window still sizes
   * a budget that fits the last known window instead of the configured default.
   */
  private async resolveSummaryWindow(
    target: { readonly provider: string; readonly model: string },
    agent: Agent,
  ): Promise<number | undefined> {
    const info = await this.ctx.llm.resolveModelInfo(target.provider, target.model).catch(() => undefined)
    return info?.context?.contextWindow ?? agent.session.requestContext()?.contextWindow
  }
}

/**
 * Append the deterministic archive pointer as the checkpoint's last text
 * block: the recall address is part of the committed context regardless of
 * what the summarizing model wrote, and one line is negligible against the
 * shadowed span the shrink comparison prices.
 */
function withArchivePointer(
  summary: ContentBlock[],
  archive: CompactionArchiveRegion | undefined,
): ContentBlock[] {
  return archive === undefined
    ? summary
    : [...summary, Object.freeze({ type: 'text' as const, text: renderArchivePointer(archive) })]
}

/** Map a terminal summarization finish to its fail-closed error. */
function finishError(finish: FinishReason): Error | undefined {
  switch (finish.kind) {
    case 'error':
    case 'aborted':
      return LlmError.fromFailure(finish.failure)
    case 'max-tokens': {
      const error = new Error('summarization truncated at the token cap (incomplete checkpoint)') as Error & { code?: string }
      error.code = 'MAX_TOKENS'
      return error
    }
    default:
      return undefined
  }
}

/** Reject visual output and keep only text before synthesizing the summary. */
function summaryText(blocks: readonly ContentBlock[]): ContentBlock[] {
  if (contentHasImage(blocks)) {
    throw new LlmError('compaction summary cannot contain image output', 'UNSUPPORTED_CONTENT')
  }
  return blocks.filter(block => block.type === 'text')
}

export default MemberCompactionEngine
