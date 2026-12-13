/**
 * Output-token cost awareness for Team Sessions.
 *
 * A Host-only session projection folds every Session's durable Assistant
 * usage events into output-token accounting — the latest settled slot plus
 * the cumulative total — and one dynamic operational context (a PromptContext)
 * carries both figures, priced at a fixed CNY rate per million output tokens,
 * into every assembled prompt of every Agent Member and retro session.
 *
 * The cost is a PromptContext, not a system-prompt section, on purpose. The
 * committed system head (`system/message`) is re-committed whenever the
 * rendered system prompt changes, so a dynamic cost section would drift the
 * head every turn as usage accumulates and break the carried-prompt
 * byte-identity that context renewals depend on. A PromptContext is admitted
 * as a separate `user/message`, never part of the system head, so the head
 * stays byte-stable across renewals while the cost still reaches the model on
 * every turn. The fold mirrors the token-meter usage unit's slot semantics —
 * `llm/retry-started` closes the replacement slot so a retried attempt adds
 * to the total instead of double-counting. The cost is host-side Session
 * state, never a ledger record.
 *
 * @module @grantyuan/dsh-crew/token-cost
 */

import { z } from 'zod'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { lastAssistantStreamChunk, type TokenUsage } from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-llm-retry/types'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import type { ProjectionDefinition, ProjectionHandle } from '@deepseek-ai/dsh-session-projection'

/** The name of the dynamic operational context that carries the cost text. */
export const TOKEN_COST_CONTEXT_NAME = 'agent-team:token-cost'

/** The price of one million output tokens, in CNY. */
export const OUTPUT_TOKEN_COST_CNY_PER_MILLION = 6

/**
 * The context order of the cost context. Operational contexts join in ascending
 * order and the harness set tops out at WEB_SURFACE (210), so the cost sits
 * after them and never displaces process-specific context.
 */
const TOKEN_COST_CONTEXT_ORDER = 250

/**
 * The cost projection's state schema — the one definition of the state shape;
 * the state type is inferred from it. `outputTokens` is the cumulative total
 * over settled slots; `lastOutputTokens` is the newest settled slot's output;
 * `lastSlot` names the slot (turn, step) that figure belongs to so a retried
 * attempt can replace it instead of adding a second count.
 */
const memberTokenCostStateSchema = z.object({
  outputTokens: z.number().int().nonnegative(),
  lastOutputTokens: z.number().int().nonnegative(),
  lastSlot: z.object({
    turn: z.number().int().nonnegative(),
    step: z.number().int().nonnegative(),
    outputTokens: z.number().int().nonnegative(),
  }).nullable(),
}).strict()

/** The output-cost fold state for one Session. */
export type MemberTokenCostState = z.infer<typeof memberTokenCostStateSchema>

/** The output tokens one durable Assistant settlement reports for its attempt, if any. */
function outputTokensOf(event: SessionEvent): number | undefined {
  let usage: TokenUsage | undefined
  if (event.type === 'assistant/message' && event.data.usage !== undefined) usage = event.data.usage
  else if (event.type === 'assistant/message' || event.type === 'assistant/attempt') {
    usage = lastAssistantStreamChunk(event.data.stream, 'usage')?.usage
  }
  return usage?.outputTokens
}

/**
 * The output-cost projection unit. Register it **once per Host**: the
 * framework keeps one unit per projection key and drives it for every
 * Session, so the fold closes over no Session identity. Host-only — the
 * state is read through the prompt context, never published on the wire.
 */
export const memberTokenCostProjectionDefinition = {
  key: 'agentTeamTokenCost',
  stateVersion: 1,
  stateSchema: memberTokenCostStateSchema,
  init: () => ({ outputTokens: 0, lastOutputTokens: 0, lastSlot: null }),
  apply: (state, event) => {
    if (event.type === 'llm/retry-started') {
      return state.lastSlot?.turn === event.data.turn && state.lastSlot.step === event.data.step
        ? { ...state, lastSlot: null }
        : state
    }
    if (event.type !== 'assistant/message' && event.type !== 'assistant/attempt') {
      return state
    }
    const outputTokens = outputTokensOf(event)
    if (outputTokens === undefined) return state
    const { turn, step } = event.data
    const previous = state.lastSlot !== null
      && state.lastSlot.turn === turn
      && state.lastSlot.step === step
      ? state.lastSlot.outputTokens
      : undefined
    if (previous !== undefined && previous === outputTokens) return state
    return {
      outputTokens: state.outputTokens - (previous ?? 0) + outputTokens,
      lastOutputTokens: outputTokens,
      lastSlot: { turn, step, outputTokens },
    }
  },
} satisfies ProjectionDefinition<'agentTeamTokenCost', MemberTokenCostState>

/** The CNY figure for one output-token count at the standing rate. */
function cnyOf(outputTokens: number): string {
  return ((outputTokens / 1_000_000) * OUTPUT_TOKEN_COST_CNY_PER_MILLION).toFixed(2)
}

/** The cost context text: the latest settled output and the cumulative total. */
export function formatTokenCost(state: MemberTokenCostState): string {
  const reminder = 'Handle problems in the most economical and efficient way to save costs.'
  if (state.outputTokens === 0) {
    return `Session output-token cost: no LLM output has been recorded for this Session yet.\n${reminder}`
  }
  return [
    'Session output-token cost:',
    `- Latest settled output: ${state.lastOutputTokens} output tokens (about ${cnyOf(state.lastOutputTokens)} CNY)`,
    `- Cumulative output: ${state.outputTokens} output tokens (about ${cnyOf(state.outputTokens)} CNY)`,
    reminder,
  ].join('\n')
}

/**
 * Register the cost context on one Agent's scoped system-prompt service. The
 * text provider is evaluated at every assembly and admission refresh, so the
 * figures stay live; the context is `required` so it survives even when
 * optional runtime context is suppressed. Because it is a PromptContext — not a
 * system section — it is admitted as a separate `user/message` and never
 * enters the committed system head, keeping that head byte-stable across
 * context renewals. The registration is scoped to the Agent's context and
 * unwinds with it.
 */
export function applyTokenCostContext(
  agentCtx: Context,
  agent: Agent,
  handle: ProjectionHandle<MemberTokenCostState> | undefined,
): void {
  if (handle === undefined) return
  agentCtx.systemPrompt.context({
    name: TOKEN_COST_CONTEXT_NAME,
    order: TOKEN_COST_CONTEXT_ORDER,
    text: () => formatTokenCost(handle.stateOf(agent.session)),
    interpolate: false,
    required: true,
  })
}
