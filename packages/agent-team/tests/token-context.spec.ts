import { describe, expect, it } from 'vitest'
import * as tokenContext from '../src/token-context.ts'
import type { PreStepDecision } from '@deepseek-ai/dsh-agent'
import { MessageId, type UserMessage } from '@deepseek-ai/dsh-llm'
import type { SessionEvent } from '@deepseek-ai/dsh-session'

/**
 * The cost plugin folds its baseline from the Member Session's own events —
 * reusing the Host's output-cost projection fold, never a second copy — and
 * lands a separate, source-attributed durable snapshot. These tests lock the
 * fold semantics (output tracking, own-snapshot latch, slot replacement) and
 * the less-frequent cadence gate.
 */

const PLUGIN = tokenContext.name

const event = (type: string, data: Record<string, unknown>): SessionEvent =>
  ({ type, time: 1_729_000_000_000, data }) as unknown as SessionEvent

const usageMessage = (turn: number, step: number, outputTokens: number, seq: number): SessionEvent =>
  event('assistant/message', { turn, step, usage: { inputTokens: 10, outputTokens } }) as SessionEvent & { seq: number }

function costSnapshot(seq: number): SessionEvent & { seq: number } {
  return { type: 'user/message', time: 2_000, seq,
    data: { id: MessageId('message'), role: 'user', content: [{ type: 'text', text: 'x' }],
      source: { kind: PLUGIN, form: 'snapshot', sections: [] } } } as never
}

function convertedCostSnapshot(seq: number): SessionEvent & { seq: number } {
  return { type: 'user/message', time: 2_000, seq,
    data: { id: MessageId('message'), role: 'user', content: [{ type: 'text', text: 'x' }],
      source: { kind: `plugin:${PLUGIN}`, form: 'snapshot', sections: [] } } } as never
}

const ordinaryMessage = (seq: number): SessionEvent & { seq: number } =>
  ({ type: 'user/message', time: 1_000, seq,
    data: { id: MessageId('message'), role: 'user', content: [{ type: 'text', text: 'x' }],
      source: { kind: 'user' } } } as never)

describe('foldTokenCostBaseline derives the cost baseline from session events', () => {
  it('starts empty: a fresh session has zero cost and no landed snapshot', () => {
    expect(tokenContext.foldTokenCostBaseline([])).toEqual({
      cost: { outputTokens: 0, lastOutputTokens: 0, lastSlot: null },
      lastInjectedOutputTokens: 0,
    })
  })

  it('tracks settled output through the shared projection fold', () => {
    const folded = tokenContext.foldTokenCostBaseline([usageMessage(1, 1, 100, 0)])
    expect(folded.cost.outputTokens).toBe(100)
    expect(folded.cost.lastOutputTokens).toBe(100)
    expect(folded.lastInjectedOutputTokens).toBe(0)
  })

  it('a retried attempt replaces its slot instead of double-counting', () => {
    const folded = tokenContext.foldTokenCostBaseline([
      usageMessage(1, 2, 100, 0),
      usageMessage(1, 2, 250, 1),
    ])
    expect(folded.cost.outputTokens).toBe(250)
  })

  it('latches its own snapshot at the cumulative output at that moment', () => {
    const folded = tokenContext.foldTokenCostBaseline([
      usageMessage(1, 1, 100, 0),
      costSnapshot(1),
    ])
    expect(folded.cost.outputTokens).toBe(100)
    expect(folded.lastInjectedOutputTokens).toBe(100)
  })

  it('latches a snapshot recorded in the converted shape of released V3 history', () => {
    const folded = tokenContext.foldTokenCostBaseline([
      usageMessage(1, 1, 100, 0),
      convertedCostSnapshot(1),
    ])
    expect(folded.lastInjectedOutputTokens).toBe(100)
  })

  it('keeps measuring growth after the latch: later output grows the cost, not the latch', () => {
    const folded = tokenContext.foldTokenCostBaseline([
      usageMessage(1, 1, 100, 0),
      costSnapshot(1),
      usageMessage(1, 2, 50, 2),
    ])
    expect(folded.cost.outputTokens).toBe(150)
    expect(folded.lastInjectedOutputTokens).toBe(100)
  })

  it('an unrelated event leaves the baseline reference untouched', () => {
    const seeded = tokenContext.foldTokenCostBaseline([usageMessage(1, 1, 100, 0)])
    const after = tokenContext.applyTokenCostEvent(seeded, event('sandbox/mode', { mode: 'workspace-write' }))
    expect(after).toBe(seeded)
  })
})

describe('shouldSampleCost gates snapshots to turn starts and a cost delta', () => {
  const baselineAfter = (events: readonly (SessionEvent & { seq: number })[]) => tokenContext.foldTokenCostBaseline(events)

  it('only the first step of a turn ever samples', () => {
    const fresh = baselineAfter([usageMessage(1, 1, 500, 0)])
    expect(tokenContext.shouldSampleCost(1, fresh, 100_000)).toBe(true)
    expect(tokenContext.shouldSampleCost(2, fresh, 100_000)).toBe(false)
    expect(tokenContext.shouldSampleCost(5, fresh, 100_000)).toBe(false)
  })

  it('the first landing is unconditional once the Session has any output', () => {
    const seeded = baselineAfter([usageMessage(1, 1, 500, 0)])
    expect(tokenContext.shouldSampleCost(1, seeded, 100_000)).toBe(true)
  })

  it('a Session with no output stays quiet', () => {
    const empty = baselineAfter([])
    expect(tokenContext.shouldSampleCost(1, empty, 100_000)).toBe(false)
  })

  it('a quick turn below the delta threshold stays quiet', () => {
    const baseline = baselineAfter([usageMessage(1, 1, 100_000, 0), costSnapshot(1), usageMessage(1, 2, 50, 2)])
    expect(baseline.cost.outputTokens).toBe(100_050)
    expect(baseline.lastInjectedOutputTokens).toBe(100_000)
    expect(tokenContext.shouldSampleCost(1, baseline, 100_000)).toBe(false)
  })

  it('a turn that grows the cost by the threshold samples', () => {
    const baseline = baselineAfter([usageMessage(1, 1, 100_000, 0), costSnapshot(1), usageMessage(1, 2, 100_000, 2)])
    expect(baseline.cost.outputTokens).toBe(200_000)
    expect(tokenContext.shouldSampleCost(1, baseline, 100_000)).toBe(true)
  })

  it('the shipped default delta is 100,000 output tokens', () => {
    expect(tokenContext.COST_INJECT_DELTA_OUTPUT_TOKENS).toBe(100_000)
  })
})

/**
 * The plugin's per-step fold state is a cache, so this drives `apply` itself:
 * the entry is keyed by Member and carries the Session it was built from, so a
 * rollover folds its own log cold. It also locks the durable message's source
 * attribution and the quiet later step.
 */
describe('apply lands one cost snapshot per Member', () => {
  interface StepPayload {
    readonly agent: unknown
    readonly turn: number
    readonly step: number
    readonly signal: { readonly aborted: boolean }
  }
  type Handler = (payload: StepPayload, next: () => Promise<PreStepDecision>) => Promise<PreStepDecision>

  /** Mount the plugin on a stub Context and hand back its registered pre-step hook. */
  function mount(): Handler {
    let registered: Handler | undefined
    const host = { memberForAgent: (subject: { readonly member: unknown }) => subject.member }
    const ctx = {
      get: (name: string) => (name === 'agentTeam' ? host : undefined),
      on: (_event: string, callback: Handler) => { registered = callback },
    }
    tokenContext.apply(ctx as never)
    if (registered === undefined) throw new Error('the cost plugin registered no agent/pre-step hook')
    return registered
  }

  function agentOf(memberId: string, sessionId: string, events: readonly unknown[]): unknown {
    return { member: { memberId }, session: { id: sessionId, ownEvents: () => events, inheritedEventCount: 0 } }
  }

  /** Run one step and hand back the message it injected, if any. */
  async function messageOf(handler: Handler, agent: unknown, step: number): Promise<UserMessage | undefined> {
    const decision = await handler({ agent, turn: 1, step, signal: { aborted: false } }, async () => ({ kind: 'enter', messages: [] }))
    return decision.kind === 'enter' ? decision.messages[0] : undefined
  }

  it('lands the cost snapshot on the turn\'s first step once the Session has output', async () => {
    const handler = mount()
    const agent = agentOf('m1', 'session-1', [usageMessage(1, 1, 500_000, 0)])
    const message = await messageOf(handler, agent, 1)
    const source = message?.source as { kind?: string; form?: string; sections?: { name: string; text: string }[] } | undefined
    expect(source?.kind).toBe(PLUGIN)
    expect(source?.form).toBe('snapshot')
    const section = source?.sections?.[0]
    expect(section?.name).toBe('output-token cost')
    expect(section?.text).toContain('Session output-token cost')
    expect(section?.text).toContain('500000 output tokens')
    expect(section?.text).toContain('Handle problems in the most economical and efficient way to save costs.')
    const content = message?.content[0]
    expect(content !== undefined && content.type === 'text' ? content.text : undefined).toBe(section?.text)
  })

  it('stays quiet on a later step of the same turn', async () => {
    const handler = mount()
    const agent = agentOf('m1', 'session-1', [usageMessage(1, 1, 500_000, 0)])
    expect(await messageOf(handler, agent, 2)).toBeUndefined()
  })

  it('stays quiet while the Session has no output', async () => {
    const handler = mount()
    const agent = agentOf('m1', 'session-1', [{ type: 'turn/start', time: 0, seq: 0, data: { turn: 1 } }])
    expect(await messageOf(handler, agent, 1)).toBeUndefined()
  })

  it('does not inject for a non-Member agent', async () => {
    const handler = mount()
    const agent = { member: undefined, session: { id: 'session-1', ownEvents: () => [usageMessage(1, 1, 500_000, 0)], inheritedEventCount: 0 } }
    expect(await messageOf(handler, agent, 1)).toBeUndefined()
  })
})
