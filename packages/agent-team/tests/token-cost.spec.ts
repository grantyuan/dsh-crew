import { describe, expect, it } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import type { ProjectionDefinition } from '@deepseek-ai/dsh-session-projection'
import {
  TOKEN_COST_CONTEXT_NAME,
  applyTokenCostContext,
  formatTokenCost,
  memberTokenCostProjectionDefinition,
  type MemberTokenCostState,
} from '../src/token-cost.ts'

const event = (type: string, data: Record<string, unknown>): SessionEvent =>
  ({ type, time: 1_729_000_000_000, data }) as unknown as SessionEvent

const usageMessage = (turn: number, step: number, outputTokens: number): SessionEvent =>
  event('assistant/message', { turn, step, usage: { inputTokens: 10, outputTokens } })

/** The attempt path: usage rides the last assistant stream chunk record. */
const attemptWithUsage = (turn: number, step: number, outputTokens: number): SessionEvent =>
  event('assistant/attempt', {
    turn,
    step,
    stream: [{ type: 'chunk', chunk: { type: 'usage', usage: { inputTokens: 5, outputTokens } } }],
  })

const retryStarted = (turn: number, step: number): SessionEvent =>
  event('llm/retry-started', { retryId: 'retry-1', turn, step, retry: 1 })

const definition: ProjectionDefinition<'agentTeamTokenCost', MemberTokenCostState> =
  memberTokenCostProjectionDefinition
const initial = (): MemberTokenCostState => definition.init({} as never, 0 as never)
const state = (outputTokens: number, lastOutputTokens: number, slot: MemberTokenCostState['lastSlot']): MemberTokenCostState =>
  ({ outputTokens, lastOutputTokens, lastSlot: slot })

describe('memberTokenCostProjectionDefinition', () => {
  it('starts a Session with zeroed cost state', () => {
    expect(initial()).toEqual({ outputTokens: 0, lastOutputTokens: 0, lastSlot: null })
  })

  it('adds the first settled output and names its slot', () => {
    const next = definition.apply(initial(), usageMessage(1, 2, 100))
    expect(next).toEqual({ outputTokens: 100, lastOutputTokens: 100, lastSlot: { turn: 1, step: 2, outputTokens: 100 } })
  })

  it('replaces the same slot instead of double-counting', () => {
    const first = definition.apply(initial(), usageMessage(1, 2, 100))
    const next = definition.apply(first, usageMessage(1, 2, 250))
    expect(next.outputTokens).toBe(250)
    expect(next.lastOutputTokens).toBe(250)
    expect(next.lastSlot).toEqual({ turn: 1, step: 2, outputTokens: 250 })
  })

  it('returns the same state reference when the same slot re-reports the same count', () => {
    const first = definition.apply(initial(), usageMessage(1, 2, 250))
    expect(definition.apply(first, usageMessage(1, 2, 250))).toBe(first)
  })

  it('adds a different slot to the cumulative total', () => {
    const first = definition.apply(initial(), usageMessage(1, 2, 100))
    const next = definition.apply(first, usageMessage(1, 3, 50))
    expect(next.outputTokens).toBe(150)
    expect(next.lastSlot).toEqual({ turn: 1, step: 3, outputTokens: 50 })
  })

  it('folds the attempt path through the last assistant stream chunk record', () => {
    const first = definition.apply(initial(), usageMessage(1, 0, 80))
    const next = definition.apply(first, attemptWithUsage(1, 1, 20))
    expect(next.outputTokens).toBe(100)
    expect(next.lastSlot).toEqual({ turn: 1, step: 1, outputTokens: 20 })
  })

  it('keeps the same reference when an attempt carries no usage', () => {
    const first = definition.apply(initial(), usageMessage(1, 0, 80))
    const bare = event('assistant/attempt', { turn: 1, step: 1, stream: [] })
    expect(definition.apply(first, bare)).toBe(first)
  })

  it('closes the replacement slot on retry-started so the retried attempt adds anew', () => {
    const first = definition.apply(initial(), usageMessage(1, 2, 100))
    const cleared = definition.apply(first, retryStarted(1, 2))
    expect(cleared.lastSlot).toBeNull()
    expect(cleared.outputTokens).toBe(100)
    const retried = definition.apply(cleared, usageMessage(1, 2, 250))
    expect(retried.outputTokens).toBe(350)
    expect(retried.lastSlot).toEqual({ turn: 1, step: 2, outputTokens: 250 })
  })

  it('ignores a retry-started that names a different slot', () => {
    const first = definition.apply(initial(), usageMessage(1, 2, 100))
    expect(definition.apply(first, retryStarted(1, 9))).toBe(first)
  })

  it('ignores events without Assistant usage', () => {
    const first = definition.apply(initial(), usageMessage(1, 2, 100))
    expect(definition.apply(first, event('turn/start', { turn: 1 }))).toBe(first)
    expect(definition.apply(first, event('assistant/message', { turn: 1, step: 3, stream: [] }))).toBe(first)
  })
})

describe('formatTokenCost', () => {
  it('reports no output yet at zero', () => {
    expect(formatTokenCost(initial())).toBe(
      'Session output-token cost: no LLM output has been recorded for this Session yet.\n'
        + 'Handle problems in the most economical and efficient way to save costs.',
    )
  })

  it('reports the latest settled output and the cumulative total', () => {
    const text = formatTokenCost(state(1_500_000, 250, { turn: 1, step: 0, outputTokens: 250 }))
    expect(text).toBe(
      [
        'Session output-token cost:',
        '- Latest settled output: 250 output tokens (about 0.00 CNY)',
        '- Cumulative output: 1500000 output tokens (about 9.00 CNY)',
        'Handle problems in the most economical and efficient way to save costs.',
      ].join('\n'),
    )
  })
})

describe('applyTokenCostContext', () => {
  interface CapturedContext {
    name: string
    order: number
    text: unknown
    interpolate?: boolean
    required?: boolean
  }

  const stubContext = (captured: CapturedContext[]): Context =>
    ({ systemPrompt: { context: (context: CapturedContext) => { captured.push(context); return () => {} } } }) as unknown as Context

  const stubAgent = (): Agent => ({ session: {} }) as unknown as Agent

  it('registers nothing when the projection handle is missing', () => {
    const captured: CapturedContext[] = []
    applyTokenCostContext(stubContext(captured), stubAgent(), undefined)
    expect(captured).toHaveLength(0)
  })

  it('registers one required dynamic context that reads the handle when evaluated', () => {
    const captured: CapturedContext[] = []
    const handle = { stateOf: (session: unknown) => { expect(session).toEqual({}); return state(300, 300, { turn: 0, step: 0, outputTokens: 300 }) } }
    applyTokenCostContext(stubContext(captured), stubAgent(), handle as never)
    expect(captured).toHaveLength(1)
    const context = captured[0] as CapturedContext
    expect(context.name).toBe(TOKEN_COST_CONTEXT_NAME)
    expect(context.required).toBe(true)
    expect(context.interpolate).toBe(false)
    expect(typeof context.text).toBe('function')
    expect((context.text as () => string)()).toContain('300 output tokens')
  })

  it('re-evaluates the figure on every assembly instead of freezing it', () => {
    const captured: CapturedContext[] = []
    let current = state(100, 100, { turn: 0, step: 0, outputTokens: 100 })
    const handle = { stateOf: () => current }
    applyTokenCostContext(stubContext(captured), stubAgent(), handle as never)
    const read = captured[0]?.text as () => string
    expect(read()).toContain('100 output tokens')
    current = state(250, 250, { turn: 0, step: 1, outputTokens: 250 })
    expect(read()).toContain('250 output tokens')
  })
})
