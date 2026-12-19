import { describe, expect, it } from 'vitest'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { CompactionEngine } from '@deepseek-ai/dsh-compaction'
import type { Session } from '@deepseek-ai/dsh-session'
import {
  ForcedCompactionPolicy,
  compactionHintText,
  createCompactionHintMessage,
  repairStaleCompactionLock,
} from '../src/forced-compaction.ts'

/**
 * One controllable fake agent exposing exactly what the policy reads:
 * a token-meter-backed usage figure, a surface whose nodes read back as request
 * boundaries, and a compaction engine that records each region reduction and
 * advances the surface generation like a real one. `formAt` optionally declares
 * the producer context form of a node's user message, so a test can mark which
 * nodes are injected standing context rather than conversation.
 */
function fakeHarness(
  usageTokens: number,
  nodeCount = 8,
  headKind: 'system' | 'none' = 'system',
  turnOpen = true,
  formAt?: (seq: number) => string | undefined,
) {
  const nodes = Array.from({ length: nodeCount }, (_, i) => i + 1)
  const surface = { replaceGeneration: 0, nodes }
  const usage = { totalTokens: usageTokens }
  const regions: Array<{ start: number; end: number }> = []
  const kindAt = (seq: number) => (seq === nodes[0] && headKind === 'system' ? 'system/message' : 'user/message')
  const eventAtNode = (seq: number) => {
    const type = kindAt(seq)
    const form = formAt?.(seq)
    // An injected context message declares its producer form; a conversation
    // turn carries nothing the boundary rule needs beyond the type.
    return type === 'user/message' && form !== undefined
      ? { type, seq, data: { source: { form } } }
      : { type, seq }
  }
  const agent = {
    id: 'session:test',
    ctx: {
      get: (name: string) =>
        name === 'tokenMeter' ? { measure: () => ({ totalTokens: usage.totalTokens }) } : undefined,
    },
    session: {
      id: 'session:test',
      surface,
      // Every surface node reads back as a request boundary for the range scan,
      // except the protected system head; eventAt backs the engine's tool-pairing
      // balance helpers, and ownEvents carries the newest turn boundary the
      // policy reads to tell an open turn from an idle session.
      snapshotEvents: (from: number) => [eventAtNode(from)],
      eventAt: (seq: number) => eventAtNode(seq),
      ownEvents: () => [{ type: turnOpen ? 'turn/start' : 'turn/end' }],
      inheritedEventCount: 0,
    },
  } as unknown as Agent
  const engine = {
    compactRegion: async (start: number, end: number, target: Agent): Promise<null> => {
      regions.push({ start, end })
      ;(target.session.surface as { replaceGeneration: number }).replaceGeneration += 1
      return null
    },
    compactIfNeeded: async (): Promise<null> => null,
    compactNow: async (): Promise<null> => null,
  } as unknown as CompactionEngine
  const logs: string[] = []
  const policy = new ForcedCompactionPolicy({
    memberForAgent: () => ({ memberId: 'member:test' as never }),
    compactionForAgent: () => engine,
    routeLimits: async () => ({ usageTokens: usage.totalTokens, contextWindow: 100_000 }),
    hintRatio: () => 0.8,
    ratio: () => 0.95,
    // A 10K compression budget makes the force threshold
    // 100000 - (10000 + 5000) = 85000: the formula-driven trigger the
    // deployment ships, not the fallback ratio.
    compressionBudget: () => 10_000,
    log: (message: string) => { logs.push(message) },
  })
  return { agent, surface, usage, regions, logs, policy, engine }
}

describe('Agent Team staged compaction pressure', () => {
  it('resolves the hint ratio per agent', async () => {
    const h = fakeHarness(70_000) // 70% of 100K: below the default 0.8 hint tier, above a 0.6 per-agent hint
    const perAgent = new ForcedCompactionPolicy({
      memberForAgent: () => ({ memberId: 'member:test' as never }),
      compactionForAgent: () => h.engine,
      routeLimits: async () => ({ usageTokens: h.usage.totalTokens, contextWindow: 100_000 }),
      hintRatio: agent => (agent.id === 'session:test' ? 0.6 : 0.8),
      ratio: () => 0.95,
      compressionBudget: () => 10_000,
      log: () => {},
    })
    expect(await perAgent.onPreStep(h.agent, new AbortController().signal)).toBeDefined()
  })

  it('resolves the fallback force ratio per agent when the engine discloses no budget', async () => {
    const h = fakeHarness(88_000) // 88%: above a 0.85 per-agent fallback force threshold (85000), below the default 0.95
    const perAgent = new ForcedCompactionPolicy({
      memberForAgent: () => ({ memberId: 'member:test' as never }),
      compactionForAgent: () => h.engine,
      routeLimits: async () => ({ usageTokens: h.usage.totalTokens, contextWindow: 100_000 }),
      hintRatio: () => 0.8,
      ratio: agent => (agent.id === 'session:test' ? 0.85 : 0.95),
      log: () => {},
    })
    await perAgent.onPreStep(h.agent, new AbortController().signal)
    expect(h.regions).toHaveLength(1)
  })

  it('hands back the advisory hint once usage reaches the hint ratio', async () => {
    const h = fakeHarness(85_000) // 85% of a 100K window: over the hint tier, exactly at the force threshold (85000), so the reduction stays advisory
    const hint = await h.policy.onPreStep(h.agent, new AbortController().signal)
    expect(hint).toContain('85%')
    expect(hint).toContain('program-managed')
    // Under the force ratio the reduction stays advisory: nothing is forced.
    expect(h.regions).toHaveLength(0)
  })

  it('bounds the hint to one injection per pressure episode and re-arms on a response', async () => {
    const h = fakeHarness(85_000)
    const signal = new AbortController().signal
    expect(await h.policy.onPreStep(h.agent, signal)).toBeDefined()
    // Still hot, but the episode already hinted: the next step proceeds
    // without a second injection.
    expect(await h.policy.onPreStep(h.agent, signal)).toBeUndefined()
    // A successful assistant response ends the episode; the next hot round
    // is advisored again.
    h.policy.onAssistantMessage(h.agent)
    expect(await h.policy.onPreStep(h.agent, signal)).toBeDefined()
  })

  it('forces one keep-recent reduction when usage reaches the force ratio', async () => {
    const h = fakeHarness(96_000) // 96%: over the force threshold (85000)
    const hint = await h.policy.onPreStep(h.agent, new AbortController().signal)
    expect(h.regions).toHaveLength(1)
    expect(h.logs.join('\n')).toContain('forced compaction kept the last 3 requests for member:test')
    // Both tiers fire in the same hot step: the program reduces the context
    // and the advisory hint still tells the agent what happened.
    expect(hint).toContain('96%')
  })

  it('keeps the protected system head out of the forced range', async () => {
    // A system-headed surface: the range starts at the first non-system node,
    // so the engine's protected initial system message is never compacted.
    const headed = fakeHarness(96_000, 8, 'system')
    await headed.policy.onPreStep(headed.agent, new AbortController().signal)
    expect(headed.regions).toEqual([{ start: 2, end: 5 }])
    // Without a system head the range starts at the very first node.
    const plain = fakeHarness(96_000, 8, 'none')
    await plain.policy.onPreStep(plain.agent, new AbortController().signal)
    expect(plain.regions).toEqual([{ start: 1, end: 5 }])
  })

  it('leaves the step alone while usage stays below the hint ratio', async () => {
    const h = fakeHarness(50_000) // 50% of a 100K window
    const hint = await h.policy.onPreStep(h.agent, new AbortController().signal)
    expect(hint).toBeUndefined()
    expect(h.regions).toHaveLength(0)
    // The evaluation diagnostic still reports the episode's decision inputs
    // (usage, window, both tier thresholds — the force threshold derived from
    // the compression budget plus the headroom buffer).
    expect(h.logs.join('\n')).toContain('forced compaction eval for member:test')
    expect(h.logs.join('\n')).toContain('usage=50000 window=100000 hint=80000 force=85000 under the force threshold')
  })

  it('re-arms every tier when usage falls back below the hint ratio without an intervening response', async () => {
    const h = fakeHarness(96_000)
    const signal = new AbortController().signal
    expect(await h.policy.onPreStep(h.agent, signal)).toBeDefined()
    expect(h.regions).toHaveLength(1)
    // Usage drops below the hint ratio: the stale episode markers clear.
    h.usage.totalTokens = 40_000
    expect(await h.policy.onPreStep(h.agent, signal)).toBeUndefined()
    expect(h.regions).toHaveLength(1) // below the hint tier: no new reduction, no hint
    // Usage climbs back over the force threshold: the episode is re-armed.
    h.usage.totalTokens = 96_000
    await h.policy.onPreStep(h.agent, signal)
    expect(h.regions).toHaveLength(2)
  })

  it('pressure-manages an agent that is not a Member', async () => {
    const h = fakeHarness(960)
    // The child shape: memberForAgent omitted entirely — the policy still
    // hints, forces, and reduces, labelling itself with the Session id.
    const policy = new ForcedCompactionPolicy({
      compactionForAgent: () => h.engine,
      routeLimits: async () => ({ usageTokens: 96_000, contextWindow: 100_000 }),
      hintRatio: () => 0.8,
      ratio: () => 0.95,
      // No compression budget disclosed: the fallback ratio drives the
      // force threshold (0.95 × 100000 = 95000).
      log: (message: string) => { h.logs.push(message) },
    })
    const hint = await policy.onPreStep(h.agent, new AbortController().signal)
    expect(h.regions).toHaveLength(1)
    expect(hint).toContain('96%')
    expect(h.logs.join('\n')).toContain('forced compaction kept the last 3 requests for session:test')
  })

  it('diagnoses an unmeasurable route once per episode instead of skipping in silence', async () => {
    const h = fakeHarness(960)
    const policy = new ForcedCompactionPolicy({
      memberForAgent: () => ({ memberId: 'member:test' as never }),
      compactionForAgent: () => h.engine,
      // An unmeasurable route: no usage against a window, so the trigger cannot
      // decide — it must report why rather than staying silent every step.
      routeLimits: async () => undefined,
      hintRatio: () => 0.8,
      ratio: () => 0.95,
      log: (message: string) => { h.logs.push(message) },
    })
    const signal = new AbortController().signal
    expect(await policy.onPreStep(h.agent, signal)).toBeUndefined()
    expect(await policy.onPreStep(h.agent, signal)).toBeUndefined()
    expect(h.regions).toHaveLength(0)
    // The diagnostic lands once for the episode, not on every step.
    expect(h.logs.filter(line => line.includes('could not be measured'))).toHaveLength(1)
  })

  it('diagnoses a missing compaction service once per episode', async () => {
    const h = fakeHarness(960)
    const policy = new ForcedCompactionPolicy({
      memberForAgent: () => ({ memberId: 'member:test' as never }),
      // Over the hint ratio, but the preset supplies no compaction service.
      compactionForAgent: () => undefined,
      routeLimits: async () => ({ usageTokens: 960, contextWindow: 1000 }),
      hintRatio: () => 0.8,
      ratio: () => 0.95,
      log: (message: string) => { h.logs.push(message) },
    })
    const signal = new AbortController().signal
    expect(await policy.onPreStep(h.agent, signal)).toBeUndefined()
    expect(await policy.onPreStep(h.agent, signal)).toBeUndefined()
    expect(h.regions).toHaveLength(0)
    expect(h.logs.filter(line => line.includes('no compaction service'))).toHaveLength(1)
  })

  it('forces the truncation-tier keep-recent reduction regardless of the ratio tiers', async () => {
    const h = fakeHarness(20_000) // 20%: far below both tiers
    // The truncation tier is event-driven: a turn that ended at the
    // output-token cap is reduced whatever the measured usage.
    const changed = await h.policy.forceKeepRecentRequests(h.agent, new AbortController().signal)
    expect(changed).toBe(true)
    expect(h.regions).toHaveLength(1)
    expect(h.logs.join('\n')).toContain('keep-recent compaction kept the last 3 requests for member:test')
  })

  it('reduces a hot context after a failed stop and leaves a cold one alone', async () => {
    // The stop tier gates on the hint ratio: a failed turn over it earns the
    // keep-recent reduction, a failed turn under it does not — a provider
    // failure alone never justifies rewriting the surface.
    const hot = fakeHarness(85_000) // 85%: at the hint ratio
    expect(await hot.policy.compactIfHot(hot.agent, new AbortController().signal)).toBe(true)
    expect(hot.regions).toHaveLength(1)
    expect(hot.logs.join('\n')).toContain('keep-recent compaction kept the last 3 requests for member:test')
    const cold = fakeHarness(50_000) // 50%: below the hint ratio
    expect(await cold.policy.compactIfHot(cold.agent, new AbortController().signal)).toBe(false)
    expect(cold.regions).toHaveLength(0)
  })

  it('arms the keep-recent reduction when the stop fires on an idle agent', async () => {
    // The stop tier fires once the driver is quiescent: an idle agent has no
    // open turn for the engine's automatic region path, so the reduction is
    // armed and lands at the next pre-step boundary instead — before that
    // attempt's first model request.
    const h = fakeHarness(85_000, 8, 'system', false) // idle: the turn already ended
    const signal = new AbortController().signal
    expect(await h.policy.compactIfHot(h.agent, signal)).toBe(false)
    expect(h.regions).toHaveLength(0)
    expect(h.logs.join('\n')).toContain("armed keep-recent compaction (last 3 requests) for member:test's next step")
    // The next pre-step consumes the arm: the reduction lands with the same
    // keep-recent retention the stop tier chose.
    expect(await h.policy.onPreStep(h.agent, signal)).toBeDefined()
    expect(h.regions).toHaveLength(1)
    expect(h.logs.join('\n')).toContain('keep-recent compaction kept the last 3 requests for member:test')
  })

  it('retries a failed forced reduction on the next step instead of sticking', async () => {
    const h = fakeHarness(960) // 96%: over the force ratio
    const attempts: Array<{ start: number; end: number }> = []
    let failNext = true
    const policy = new ForcedCompactionPolicy({
      memberForAgent: () => ({ memberId: 'member:test' as never }),
      compactionForAgent: () => ({
        compactRegion: async (start: number, end: number, target: Agent): Promise<null> => {
          attempts.push({ start, end })
          if (failNext) {
            failNext = false
            throw new Error('provider stalled')
          }
          ;(target.session.surface as { replaceGeneration: number }).replaceGeneration += 1
          return null
        },
      } as unknown as CompactionEngine),
      routeLimits: async () => ({ usageTokens: 96_000, contextWindow: 100_000 }),
      hintRatio: () => 0.8,
      ratio: () => 0.95,
      log: (message: string) => { h.logs.push(message) },
    })
    const signal = new AbortController().signal
    // The first hot step's reduction fails: the episode marker must not stick.
    expect(await policy.onPreStep(h.agent, signal)).toContain('96%')
    expect(h.logs.join('\n')).toContain('forced compaction failed for member:test: provider stalled')
    // The retry compresses a grown head (keeping 2 requests) instead of
    // repeating the rejected span; the episode's hint already fired, so the
    // step proceeds without a second injection.
    expect(await policy.onPreStep(h.agent, signal)).toBeUndefined()
    expect(attempts).toEqual([{ start: 2, end: 5 }, { start: 2, end: 6 }])
    expect(h.logs.join('\n')).toContain('forced compaction kept the last 2 requests for member:test')
  })

  it('grows the compressed head after consecutive failures until the tail floor', async () => {
    const h = fakeHarness(96_000)
    const attempts: Array<{ start: number; end: number }> = []
    let remainingFailures = 2
    const policy = new ForcedCompactionPolicy({
      memberForAgent: () => ({ memberId: 'member:test' as never }),
      compactionForAgent: () => ({
        compactRegion: async (start: number, end: number, target: Agent): Promise<null> => {
          attempts.push({ start, end })
          if (remainingFailures > 0) {
            remainingFailures -= 1
            throw new Error('summary is not smaller than the shadowed content')
          }
          ;(target.session.surface as { replaceGeneration: number }).replaceGeneration += 1
          return null
        },
      } as unknown as CompactionEngine),
      routeLimits: async () => ({ usageTokens: 96_000, contextWindow: 100_000 }),
      hintRatio: () => 0.8,
      ratio: () => 0.95,
      compressionBudget: () => 10_000,
      log: (message: string) => { h.logs.push(message) },
    })
    const signal = new AbortController().signal
    // Each rejection grows the head by one fewer retained request: keep 3 →
    // [2,5], keep 2 → [2,6], keep 1 → [2,7] — the newest request (node 8)
    // always stays verbatim after the checkpoint summary.
    await policy.onPreStep(h.agent, signal)
    await policy.onPreStep(h.agent, signal)
    await policy.onPreStep(h.agent, signal)
    expect(attempts).toEqual([{ start: 2, end: 5 }, { start: 2, end: 6 }, { start: 2, end: 7 }])
    expect(h.logs.join('\n')).toContain('forced compaction kept the last 1 requests for member:test')
    // The escalation never shrinks the tail below the floor, and a landed
    // reduction resets it: the next episode starts at the full three-request
    // tail again.
    attempts.length = 0
    policy.onAssistantMessage(h.agent)
    h.logs.length = 0
    await policy.onPreStep(h.agent, signal)
    expect(attempts).toEqual([{ start: 2, end: 5 }])
  })

  it('resets the escalation after a landed reduction', async () => {
    const h = fakeHarness(96_000)
    const attempts: Array<{ start: number; end: number }> = []
    let failOnce = true
    const policy = new ForcedCompactionPolicy({
      memberForAgent: () => ({ memberId: 'member:test' as never }),
      compactionForAgent: () => ({
        compactRegion: async (start: number, end: number, target: Agent): Promise<null> => {
          attempts.push({ start, end })
          if (failOnce) {
            failOnce = false
            throw new Error('provider stalled')
          }
          ;(target.session.surface as { replaceGeneration: number }).replaceGeneration += 1
          return null
        },
      } as unknown as CompactionEngine),
      routeLimits: async () => ({ usageTokens: 96_000, contextWindow: 100_000 }),
      hintRatio: () => 0.8,
      ratio: () => 0.95,
      compressionBudget: () => 10_000,
      log: (message: string) => { h.logs.push(message) },
    })
    const signal = new AbortController().signal
    await policy.onPreStep(h.agent, signal) // keep 3, rejected: [2,5]
    await policy.onPreStep(h.agent, signal) // keep 2, landed: [2,6]
    expect(attempts).toEqual([{ start: 2, end: 5 }, { start: 2, end: 6 }])
    // A successful assistant response ends the episode: the next forced
    // reduction starts from the full three-request tail again.
    policy.onAssistantMessage(h.agent)
    await policy.onPreStep(h.agent, signal)
    expect(attempts).toEqual([{ start: 2, end: 5 }, { start: 2, end: 6 }, { start: 2, end: 5 }])
  })

  it('escalates the reactive keep-recent reduction after a failure', async () => {
    const h = fakeHarness(96_000)
    const attempts: Array<{ start: number; end: number }> = []
    let failOnce = true
    const policy = new ForcedCompactionPolicy({
      memberForAgent: () => ({ memberId: 'member:test' as never }),
      compactionForAgent: () => ({
        compactRegion: async (start: number, end: number, target: Agent): Promise<null> => {
          attempts.push({ start, end })
          if (failOnce) {
            failOnce = false
            throw new Error('summary is not smaller than the shadowed content')
          }
          ;(target.session.surface as { replaceGeneration: number }).replaceGeneration += 1
          return null
        },
      } as unknown as CompactionEngine),
      routeLimits: async () => ({ usageTokens: 96_000, contextWindow: 100_000 }),
      hintRatio: () => 0.8,
      ratio: () => 0.95,
      log: (message: string) => { h.logs.push(message) },
    })
    const signal = new AbortController().signal
    expect(await policy.forceKeepRecentRequests(h.agent, signal)).toBe(false)
    expect(await policy.forceKeepRecentRequests(h.agent, signal)).toBe(true)
    expect(attempts).toEqual([{ start: 2, end: 5 }, { start: 2, end: 6 }])
    expect(h.logs.join('\n')).toContain('keep-recent compaction kept the last 2 requests for member:test')
  })

  it('reports the no-range decision when the surface is too small to reduce', async () => {
    const h = fakeHarness(96_000, 2) // two request boundaries: nothing precedes the kept few
    const hint = await h.policy.onPreStep(h.agent, new AbortController().signal)
    expect(hint).toContain('96%')
    expect(h.regions).toHaveLength(0)
    // The structural no-op is reported and retried on the next step, not
    // swallowed by a stuck episode marker.
    expect(h.logs.join('\n')).toContain('found no compactable range')
    expect(h.logs.join('\n')).toContain('retrying on the next step')
  })

  it('states the deployment ratios in the advisory hint text', () => {
    const text = compactionHintText({ usageTokens: 850, contextWindow: 1000, hintRatio: 0.8, ratio: 0.95 })
    expect(text).toContain('85%')
    expect(text).toContain('1000-token window')
    expect(text).toContain('95%')
    expect(text).toContain('3 most recent exchanges')
  })

  it('lands the advisory hint as an instructions-form user message with the Team producer kind', () => {
    const message = createCompactionHintMessage('Context pressure: test.')
    expect(message.role).toBe('user')
    expect(message.content).toEqual([{ type: 'text', text: 'Context pressure: test.' }])
    expect(message.source.kind).toBe('wowyuarm-agent-team-compaction-hint')
    expect(message.source.form).toBe('instructions')
  })

  it('derives the force threshold from the compression budget plus the headroom buffer', async () => {
    // Window 100000, budget 10000, buffer 5000: the threshold is 85000. At
    // exactly the threshold the reduction stays advisory; one token over it,
    // the program forces the keep-recent reduction.
    const at = fakeHarness(85_000)
    expect(await at.policy.onPreStep(at.agent, new AbortController().signal)).toContain('85%')
    expect(at.regions).toHaveLength(0)
    expect(at.logs.join('\n')).toContain('force=85000 under the force threshold')
    const over = fakeHarness(85_001)
    await over.policy.onPreStep(over.agent, new AbortController().signal)
    expect(over.regions).toHaveLength(1)
    expect(over.logs.join('\n')).toContain('force=85000 over the force threshold')
  })

  it('falls back to the configured ratio when the engine discloses no compression budget', async () => {
    const h = fakeHarness(96_000)
    const policy = new ForcedCompactionPolicy({
      compactionForAgent: () => h.engine,
      routeLimits: async () => ({ usageTokens: 96_000, contextWindow: 100_000 }),
      hintRatio: () => 0.8,
      ratio: () => 0.95,
      // No compressionBudget option: the fallback threshold is
      // 0.95 × 100000 = 95000, and the usage over it forces the reduction.
      log: (message: string) => { h.logs.push(message) },
    })
    await policy.onPreStep(h.agent, new AbortController().signal)
    expect(h.logs.join('\n')).toContain('force=95000 over the force threshold')
    expect(h.regions).toHaveLength(1)
  })
})

describe('Agent Team compaction boundaries and lock recovery', () => {
  it('does not let injected context messages consume the retained requests', async () => {
    // Ten surface nodes: a protected system head, real conversation turns, and
    // two injected instructions-form messages (at nodes 5 and 8) whose
    // producers re-provide them after compaction. Only real turns count as
    // retained request boundaries.
    const h = fakeHarness(96_000, 10, 'system', true, seq => (seq === 5 || seq === 8 ? 'instructions' : undefined))
    await h.policy.onPreStep(h.agent, new AbortController().signal)
    // Boundaries: 2, 3, 4, 6, 7, 9, 10 — the third most recent is node 7, so
    // the range compacts [2..6] and keeps 7..10 with injected node 8 inside.
    expect(h.regions).toEqual([{ start: 2, end: 6 }])
  })

  it('repairs a stale compaction lock before reducing', async () => {
    const h = fakeHarness(96_000)
    const appended: Array<{ type: string; data: unknown }> = []
    const session = h.agent.session as unknown as {
      ownEvents: () => unknown[]
      append: (type: string, data: unknown) => void
    }
    // The newest bracket opened without closing: an interrupted compaction
    // (e.g. a process restart mid-summarization) holding the lock forever.
    session.ownEvents = () => [
      { type: 'turn/start' },
      { type: 'compaction/start', data: { compactionId: 'compaction-1', turn: 3 } },
    ]
    session.append = (type, data) => { appended.push({ type, data }) }
    await h.policy.onPreStep(h.agent, new AbortController().signal)
    expect(appended).toEqual([
      { type: 'compaction/end', data: { compactionId: 'compaction-1', turn: 3, error: expect.any(String) } },
    ])
    expect(h.logs.join('\n')).toContain('recovered stale compaction lock for member:test')
    // The repair never gates the step: the reduction still lands.
    expect(h.regions).toHaveLength(1)
  })
})

describe('repairStaleCompactionLock', () => {
  function fakeLockSession(events: unknown[]) {
    const appended: Array<{ type: string; data: unknown }> = []
    const session = {
      ownEvents: () => events,
      append: (type: string, data: unknown) => { appended.push({ type, data }) },
    } as unknown as Session
    return { session, appended }
  }

  it('closes the newest unmatched opening marker', () => {
    const f = fakeLockSession([
      { type: 'turn/start' },
      { type: 'compaction/start', data: { compactionId: 'c1', turn: null } },
    ])
    expect(repairStaleCompactionLock(f.session)).toEqual({ compactionId: 'c1', turn: null })
    expect(f.appended).toEqual([
      { type: 'compaction/end', data: { compactionId: 'c1', turn: null, error: expect.any(String) } },
    ])
  })

  it('leaves a cleanly closed bracket alone', () => {
    const f = fakeLockSession([
      { type: 'compaction/start', data: { compactionId: 'c1', turn: 2 } },
      { type: 'compaction/summary', data: {} },
      { type: 'compaction/end', data: { compactionId: 'c1', turn: 2 } },
    ])
    expect(repairStaleCompactionLock(f.session)).toBeUndefined()
    expect(f.appended).toHaveLength(0)
  })

  it('leaves a marker that a newer seed already re-parented alone', () => {
    const f = fakeLockSession([
      { type: 'compaction/start', data: { compactionId: 'c1', turn: 2 } },
      { type: 'session/end-seed' },
    ])
    expect(repairStaleCompactionLock(f.session)).toBeUndefined()
    expect(f.appended).toHaveLength(0)
  })

  it('does nothing when the log carries no compaction bracket', () => {
    const f = fakeLockSession([{ type: 'turn/start' }])
    expect(repairStaleCompactionLock(f.session)).toBeUndefined()
    expect(f.appended).toHaveLength(0)
  })

  it('carries the opening marker command identity into the repair', () => {
    const f = fakeLockSession([
      { type: 'compaction/start', data: { compactionId: 'c1', turn: 1, sourceCommandId: 'cmd-9' } },
    ])
    repairStaleCompactionLock(f.session)
    expect(f.appended[0]?.data).toEqual({
      compactionId: 'c1',
      turn: 1,
      sourceCommandId: 'cmd-9',
      error: expect.any(String),
    })
  })
})