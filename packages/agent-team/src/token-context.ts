/**
 * Team Member output-token cost context — a separate, less-frequent injection.
 *
 * Goal item 12 originally carried the cost as a dynamic operational context
 * (a PromptContext) merged into every assembled prompt's runtime context. This
 * module replaces that for Members with a distinct, source-attributed durable
 * user/message — the same pre-step injection pattern as member-time-context —
 * so the cost is no longer merged into the runtime-context blob.
 *
 * Cadence: the first model step of a Member turn appends one snapshot only
 * once the Session has recorded any output (the first, unconditional landing),
 * and thereafter only when the cumulative output has grown by at least
 * `injectDeltaOutputTokens` since the last landed snapshot. A quick turn that
 * adds a few tokens therefore stays quiet, while a turn that meaningfully
 * spends still shows its real figure. Skipped steps never backfill.
 *
 * The cost fold is NOT duplicated: it reuses the Host's
 * `memberTokenCostProjectionDefinition` (the same slot semantics — a retried
 * attempt replaces, never double-counts) and the shared `formatTokenCost`
 * renderer, folded over the Member Session's own events so restart, request
 * reconstruction, and compaction all derive identical baselines. The figures
 * are result-only (token counts + CNY) and end with the cost-saving reminder.
 *
 * Scope: gated on `memberForAgent`, so it covers Team Members only. The retro
 * analyst is not a Member and is not on the team-member preset; it keeps the
 * PromptContext path (`applyTokenCostContext`) unchanged.
 *
 * @module @grantyuan/dsh-crew/token-context
 */

import type { Context } from '@deepseek-ai/cordis'
import type { PreStepDecision } from '@deepseek-ai/dsh-agent'
import { createUserMessage, type ContextFormed, type UserMessage } from '@deepseek-ai/dsh-llm'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import { matchesProducerKind } from './context-source.ts'
import { advanceOwnedSessionEventCursor, type OwnedSessionEventCursor, type SessionEventFold } from './session-event-cursor.ts'
import { formatTokenCost, memberTokenCostProjectionDefinition, type MemberTokenCostState } from './token-cost.ts'

export const name = 'wowyuarm-agent-team-token-context'

/** This producer's own attribution. `kind` must be producer-owned (Session format
 * V4); the second member is the read-time conversion's rename of this
 * producer's released V3 history (`plugin:` + id, `plugin` key dropped) —
 * read-side only. */
declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    'wowyuarm-agent-team-token-context': { kind: 'wowyuarm-agent-team-token-context' } & ContextFormed
    'plugin:wowyuarm-agent-team-token-context': { kind: 'plugin:wowyuarm-agent-team-token-context' } & ContextFormed
  }
}

/**
 * Default cumulative-output growth (in output tokens) that must accrue since
 * the last landed snapshot before the next one — 100,000 tokens, about 0.60 CNY
 * at the standing rate. Overridable per preset.
 */
export const COST_INJECT_DELTA_OUTPUT_TOKENS = 100_000

/** Plugin configuration: the cost-injection delta threshold, overridable per preset. */
export interface Config {
  /** Cumulative output-token growth since the last snapshot required to land the next one. Default 100_000. */
  injectDeltaOutputTokens?: number
}

/** Folded cost baseline for one Member Session. */
interface TokenCostBaseline {
  /** The Host's output-cost fold state for this Session. */
  readonly cost: MemberTokenCostState
  /** Cumulative output at the last landed snapshot, or 0 before the first. */
  readonly lastInjectedOutputTokens: number
}

function emptyBaseline(): TokenCostBaseline {
  return { cost: memberTokenCostProjectionDefinition.init(), lastInjectedOutputTokens: 0 }
}

/**
 * Fold one session event into the cost baseline. The cost itself is advanced by
 * the shared projection definition; this plugin additionally records the
 * cumulative output at each of its own durable snapshots so the next snapshot
 * can measure growth since it. Uninterested events return the same reference.
 * @internal exported for tests.
 */
export function applyTokenCostEvent(state: TokenCostBaseline, event: SessionEvent): TokenCostBaseline {
  const cost = memberTokenCostProjectionDefinition.apply(state.cost, event)
  if (event.type === 'user/message') {
    const source = (event.data as UserMessage).source
    if (matchesProducerKind(source.kind, name)) {
      return { cost, lastInjectedOutputTokens: cost.outputTokens }
    }
  }
  return cost === state.cost ? state : { cost, lastInjectedOutputTokens: state.lastInjectedOutputTokens }
}

/** Fold a whole event log into the cost baseline. @internal exported for tests. */
export function foldTokenCostBaseline(events: readonly SessionEvent[]): TokenCostBaseline {
  let state = emptyBaseline()
  for (const event of events) state = applyTokenCostEvent(state, event)
  return state
}

/**
 * Whether this step should append a cost snapshot: only the first step of a
 * turn ever does, and only once the Session has recorded any output (the first
 * landing is unconditional); a later turn's first step lands only when the
 * cumulative output has grown by the delta threshold since the last landed
 * snapshot. Skipped steps produce nothing and never backfill.
 * @internal exported for tests.
 */
export function shouldSampleCost(step: number, baseline: TokenCostBaseline, injectDeltaOutputTokens: number): boolean {
  if (step !== 1) return false
  if (baseline.lastInjectedOutputTokens === 0) return baseline.cost.outputTokens > 0
  return baseline.cost.outputTokens - baseline.lastInjectedOutputTokens >= injectDeltaOutputTokens
}

/** The cost baseline folded incrementally over one Session's own events. */
const TOKEN_COST_FOLD: SessionEventFold<TokenCostBaseline, SessionEvent> = {
  start: emptyBaseline(),
  step: (state, event) => applyTokenCostEvent(state, event),
}

export function apply(ctx: Context, config: Config = {}): void {
  const injectDeltaOutputTokens = config.injectDeltaOutputTokens ?? COST_INJECT_DELTA_OUTPUT_TOKENS
  // Per-step fold state, reused for this plugin lifecycle: one entry per
  // Member, replaced when that Member's Session changes, so a rollover neither
  // resumes across generations nor retains every generation it leaves behind.
  const cursors = new Map<string, OwnedSessionEventCursor<TokenCostBaseline>>()
  ctx.on('agent/pre-step', async ({ agent, step, signal }, next): Promise<PreStepDecision> => {
    const decision = await next()
    if (decision.kind === 'reject' || signal.aborted) return decision
    // The Host service is resolved at step time, never through plugin inject
    // (same reason as member-time-context: the row mounts while the Host itself
    // is still restoring Members).
    const host = ctx.get('agentTeam')
    if (host === undefined) return decision
    const member = (host as { memberForAgent(subject: unknown): { readonly memberId: string } | undefined }).memberForAgent(agent)
    if (member === undefined) return decision
    const owned = advanceOwnedSessionEventCursor(
      cursors.get(member.memberId),
      agent.session.id,
      TOKEN_COST_FOLD,
      agent.session.ownEvents(),
      agent.session.inheritedEventCount,
    )
    cursors.set(member.memberId, owned)
    const baseline = owned.cursor.value
    // Only the first step of a turn samples, and only once the cost has grown
    // past the threshold, so a quick turn stays quiet.
    if (!shouldSampleCost(step, baseline, injectDeltaOutputTokens)) return decision
    const text = formatTokenCost(baseline.cost)
    const message = createUserMessage({
      content: [{ type: 'text', text }],
      source: { kind: name, form: 'snapshot', sections: [{ name: 'output-token cost', text }] },
    })
    return { kind: 'enter', messages: [...decision.messages, message] }
  }, { prepend: true })
}
