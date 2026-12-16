/**
 * Team-owned token-length error diagnosis.
 *
 * When a Member's session fails with an error that looks like it ran past the
 * model's token limit, the Team Assistant decides the remedy instead of
 * leaving the Member parked on a failure. It asks the Member's configured
 * decision model — falling back to the compression model — one bounded
 * question: is this a context-length problem that compaction solves, or a
 * different error? A Member with neither model configured skips the
 * judgement and escalates straight to the Team Manager.
 *
 * The verdict handling mirrors the two compaction shapes the Team already
 * owns: with a compression model the compaction command runs as configured;
 * without one the reduction keeps the most recent exchanges verbatim — the
 * same retention the proactive forced compaction uses — so the session
 * continues with a compacted head plus those exchanges as its new content.
 *
 * One diagnosis per error episode per Agent: a Member that keeps failing on
 * the same error is the same unresolved situation, not new information. A
 * clean turn end re-arms the diagnosis. Process-local episode memory,
 * exactly like the other coordinators'.
 * @module @grantyuan/dsh-crew/token-error-diagnosis
 */
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { DecisionProposal } from './decision-model.ts'
import type { AgentTeamMemberId, AgentTeamModelSelection } from './types.ts'

/** Stable first-line marker of the escalation notice; it names the notice in the manager's inbox. */
export const TOKEN_ERROR_DIAGNOSIS_MARKER = 'Token-length error check:'

/** The two verdicts the diagnosis question offers; the judge's choice must be verbatim one. */
export const TOKEN_ERROR_VERDICTS = ['compress-context', 'other-error'] as const

/** How many of the most recent requests the no-compression-model reduction keeps verbatim. */
export const TOKEN_ERROR_KEEP_REQUESTS = 3

/** Cap on the error text the escalation notice quotes. */
const TOKEN_ERROR_TEXT_CAP = 600

/**
 * Conservative signatures of the provider phrasings for a context-length
 * failure. The match only opens the diagnosis episode — the judge model
 * still decides the remedy — so an inclusive-but-bounded net is right.
 */
const TOKEN_LENGTH_ERROR_PATTERNS: readonly RegExp[] = [
  /context_length_exceeded/i,
  /maximum context length/i,
  /prompt is too long/i,
  /input is too long/i,
  /too many tokens/i,
  /tokens?\s+(?:exceed|over)\b/i,
  /exceeds?\s+the\s+(?:model'?s\s+)?(?:maximum\s+)?(?:context|token|input)/i,
  /reduce\s+the\s+(?:length|prompt|input)/i,
  /context\s+(?:window\s+)?(?:overflow|limit\s+exceeded)/i,
]

/** Whether one error text looks like it ran past the model's token limit. */
export function looksLikeTokenLengthError(message: string): boolean {
  return TOKEN_LENGTH_ERROR_PATTERNS.some(pattern => pattern.test(message))
}

/** The Member slice the diagnosis needs; the Host resolves it from the live Agent. */
export interface TokenErrorDiagnosisMember {
  readonly memberId: AgentTeamMemberId
  readonly handle: string
  readonly decisionModel?: AgentTeamModelSelection | undefined
  readonly compressionModel?: AgentTeamModelSelection | undefined
}

/** Why the diagnosis handed the error to the Team Manager without a verdict. */
export type TokenErrorEscalationReason = 'no-judge-model' | 'other-error' | 'judge-failed'

export interface TokenErrorDiagnosisOptions {
  /** Resolve the durable Member slice of one live Agent. */
  readonly memberForAgent: (agent: Agent) => TokenErrorDiagnosisMember | undefined
  /** Run the one bounded judgement call on the Member's judge route. */
  readonly judge: (input: { readonly member: TokenErrorDiagnosisMember, readonly errorText: string, readonly selection: AgentTeamModelSelection }) => Promise<DecisionProposal>
  /** Apply the verdict's compaction remedy; the Host resolves the engine and models. */
  readonly compress: (input: { readonly member: TokenErrorDiagnosisMember, readonly keepLastRequests: number }) => Promise<void>
  /** Hand the error to the Team Manager for a decision. */
  readonly escalate: (input: { readonly member: TokenErrorDiagnosisMember, readonly errorText: string, readonly reason: TokenErrorEscalationReason, readonly verdict?: string }) => Promise<void>
  /** Log one coordinator diagnostic. */
  readonly log: (message: string) => void
}

/**
 * The event-driven policy behind the diagnosis: called from the Host's
 * `agent/error` observation, it never runs a pass of its own. Every branch
 * is bounded — one episode per Agent latched until a clean turn end — and a
 * throw inside judge/compress/escalate is logged, never re-thrown into the
 * error lane.
 */
export class TokenErrorDiagnosticator {
  /**
   * Agents whose current error episode has already earned one diagnosis.
   * Process-only by design, Weak-keyed like the other coordinators': an Agent
   * is re-created per Member generation. A clean turn end re-arms.
   */
  private readonly diagnosed = new WeakSet<Agent>()
  private disposed = false

  constructor(private readonly options: TokenErrorDiagnosisOptions) {}

  dispose(): void {
    this.disposed = true
  }

  /** A clean turn end closes the diagnosis episode; the next token-length error judges fresh. */
  onCleanStop(agent: Agent): void {
    this.diagnosed.delete(agent)
  }

  /**
   * Observe one `agent/error` occurrence: an error that looks token-length
   * related, with no open diagnosis episode for this Agent, gets the bounded
   * judgement flow. The judge route is the Member's decision model, falling
   * back to the compression model; with neither, the error goes straight to
   * the Team Manager.
   */
  async onAgentError(agent: Agent, errorText: string): Promise<void> {
    if (this.disposed) return
    if (!looksLikeTokenLengthError(errorText)) return
    const member = this.options.memberForAgent(agent)
    if (member === undefined || this.diagnosed.has(agent)) return
    this.diagnosed.add(agent)
    const selection = member.decisionModel ?? member.compressionModel
    if (selection === undefined) {
      await this.guarded(() => this.options.escalate({ member, errorText, reason: 'no-judge-model' }))
      return
    }
    let proposal: DecisionProposal
    try {
      proposal = await this.options.judge({ member, errorText, selection })
    } catch (error) {
      this.options.log(`token-error diagnosis for member '${member.handle}' could not reach its judge model: ${error instanceof Error ? error.message : String(error)}`)
      await this.guarded(() => this.options.escalate({ member, errorText, reason: 'judge-failed' }))
      return
    }
    if (isCompressVerdict(proposal.choice)) {
      this.options.log(`token-error diagnosis for member '${member.handle}' verdict: compress-context (judge ${selection.provider}/${selection.model})`)
      await this.guarded(() => this.options.compress({ member, keepLastRequests: TOKEN_ERROR_KEEP_REQUESTS }))
    } else {
      await this.guarded(() => this.options.escalate({ member, errorText, reason: 'other-error', verdict: proposal.choice }))
    }
  }

  /** A failing diagnosis action is logged, never re-thrown into the error lane. */
  private async guarded(action: () => Promise<void>): Promise<void> {
    try {
      await action()
    } catch (error) {
      this.options.log(`token-error diagnosis action failed: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
}

/**
 * The verdict normalization: the judge instruction requires a verbatim
 * option, but a near-miss that still names compression is accepted rather
 * than escalated over a formality.
 */
function isCompressVerdict(choice: string): boolean {
  const normalized = choice.trim().toLowerCase()
  return normalized === 'compress-context' || normalized.startsWith('compress')
}

/**
 * The Team Manager hand-off body: one ordinary Team Assistant notice that
 * names the Member, quotes the (capped) error, and states why the diagnosis
 * could not decide it itself.
 */
export function tokenErrorDiagnosisEscalationText(input: {
  readonly leaderHandle: string
  readonly memberHandle: string
  readonly errorText: string
  readonly reason: TokenErrorEscalationReason
  readonly verdict?: string
}): string {
  const quoted = input.errorText.length <= TOKEN_ERROR_TEXT_CAP ? input.errorText : `${input.errorText.slice(0, TOKEN_ERROR_TEXT_CAP)}…`
  const why = input.reason === 'no-judge-model'
    ? 'They have no decision model or compression model configured, so I could not judge the error myself.'
    : input.reason === 'judge-failed'
      ? 'The judge model call failed, so I could not get a verdict.'
      : `The judge model says this is a different kind of error (${input.verdict ?? 'unspecified'}), not a context-length problem.`
  return [
    `${TOKEN_ERROR_DIAGNOSIS_MARKER} ${input.memberHandle} hit an error that looks like it ran past the model's token limit, and I need your decision.`,
    '',
    `Error: ${quoted}`,
    '',
    why,
    '',
    'Please decide whether to compact their context (the compaction command with their compression model, or a reduction keeping the last three exchanges) or handle the error another way.',
  ].join('\n')
}
