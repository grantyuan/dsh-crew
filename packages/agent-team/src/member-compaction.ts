/**
 * Team Member compaction engine.
 *
 * The Member preset mounts this row in place of the shipped `compaction-basic`
 * so the summarizer can honour one Member's durable `compressionModel`. It
 * reuses the shipped basic engine wholesale — replay, retention, pruning, and
 * durability all stay on the maintained path — and customizes only the sole
 * documented hook, `summarize()`: when the Member pins a compression model the
 * one-shot summary runs through it, otherwise the routed conversation model
 * summarizes exactly as the shipped engine would.
 * @module @grantyuan/dsh-crew/member-compaction
 */
import { BasicCompactionEngine } from '@deepseek-ai/dsh-compaction-basic'
import { BlockAssembler, LlmError, contentHasImage } from '@deepseek-ai/dsh-llm'
import type {
  ContentBlock, FinishReason, GenerateOptions, Message, RequestMessage, TokenUsage, ToolSchema,
} from '@deepseek-ai/dsh-llm'
import type { Agent } from '@deepseek-ai/dsh-agent'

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
  '- Do NOT mention this summarization request or that the context was compacted.',
  '- Output only the checkpoint text: do not call any tool or take any other action.',
  '- If the conversation already contains a <compacted-summary> block, it is a PRIOR checkpoint. Do not copy it forward verbatim: preserve still-true facts, drop stale ones, and merge newer information into a single consolidated summary under the same structure.',
].join('\n')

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
    const compression = member?.compressionModel
    // Without a pinned compression model, the shipped engine summarizes through
    // the routed conversation model exactly as before.
    if (compression === undefined) return super.summarize(input, agent, signal)
    const messages: RequestMessage[] = [
      ...input.messages,
      // The instruction message is a static literal; freezing it inline keeps
      // the engine's closure surface free of an extra utility package.
      Object.freeze({
        role: 'user' as const,
        content: Object.freeze([Object.freeze({ type: 'text' as const, text: COMPACTION_INSTRUCTION })]),
      }),
    ]
    const options: GenerateOptions = {
      provider: compression.provider,
      model: compression.model,
      messages,
      toolHistory: agent.session.toolHistory(),
      ...(input.tools === undefined ? {} : { tools: [...input.tools] }),
      maxTokens: this.config.maxTokens,
      sessionId: agent.session.id,
      purpose: 'compaction',
      ...(signal === undefined ? {} : { signal }),
    }
    const assembler = new BlockAssembler()
    for await (const chunk of this.ctx.llm.stream(options)) assembler.push(chunk)
    const finishFailure = finishError(assembler.finish)
    if (finishFailure !== undefined) throw finishFailure
    const rawOutput = assembler.blocks()
    return {
      summary: summaryText(rawOutput),
      rawOutput,
      llmStreamCall: true,
      provider: options.provider,
      model: options.model,
      maxTokens: this.config.maxTokens,
      ...(assembler.usage === undefined ? {} : { usage: assembler.usage }),
    }
  }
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
