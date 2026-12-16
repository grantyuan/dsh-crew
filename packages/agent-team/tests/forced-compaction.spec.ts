import { describe, expect, it } from 'vitest'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { CompactionEngine } from '@deepseek-ai/dsh-compaction'
import { ForcedCompactionPolicy } from '../src/forced-compaction.ts'

/**
 * One controllable fake Member agent exposing exactly what the policy reads:
 * a token-meter-backed usage figure, a surface whose nodes read back as request
 * boundaries, and a compaction engine that records each region reduction and
 * advances the surface generation like a real one.
 */
function fakeHarness(usageTokens: number, nodeCount = 8) {
  const nodes = Array.from({ length: nodeCount }, (_, i) => i + 1)
  const surface = { replaceGeneration: 0, nodes }
  const usage = { totalTokens: usageTokens }
  const regions: Array<{ start: number; end: number }> = []
  const agent = {
    id: 'session:test',
    ctx: {
      get: (name: string) =>
        name === 'tokenMeter' ? { measure: () => ({ totalTokens: usage.totalTokens }) } : undefined,
    },
    session: {
      surface,
      // Every surface node reads back as a request boundary for the range scan.
      snapshotEvents: () => [{ type: 'user/message' }],
      ownEvents: () => [],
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
    routeLimits: async () => ({ usageTokens: usage.totalTokens, contextWindow: 1000 }),
    ratio: () => 0.8,
    log: (message: string) => { logs.push(message) },
  })
  return { agent, surface, usage, regions, logs, policy }
}

describe('Agent Team forced compaction', () => {
  it('forces one reduction when measured usage reaches the ratio', async () => {
    const h = fakeHarness(900) // 90% of a 1000-token window
    await h.policy.onPreStep(h.agent, new AbortController().signal)
    expect(h.regions).toHaveLength(1)
    expect(h.logs.join('\n')).toContain('forced compaction kept the last 3 requests')
  })

  it('leaves the step alone while usage stays below the ratio', async () => {
    const h = fakeHarness(500) // 50% of a 1000-token window
    await h.policy.onPreStep(h.agent, new AbortController().signal)
    expect(h.regions).toHaveLength(0)
    expect(h.logs).toHaveLength(0)
  })

  it('bounds the proactive trigger to one reduction per pressure episode and re-arms on a response', async () => {
    const h = fakeHarness(900)
    const signal = new AbortController().signal
    await h.policy.onPreStep(h.agent, signal)
    // Still over the ratio but the episode marker is set: no second reduction.
    await h.policy.onPreStep(h.agent, signal)
    expect(h.regions).toHaveLength(1)
    // A successful assistant response ends the episode; the next overrun forces again.
    h.policy.onAssistantMessage(h.agent)
    await h.policy.onPreStep(h.agent, signal)
    expect(h.regions).toHaveLength(2)
  })

  it('re-arms when usage falls back below the ratio without an intervening response', async () => {
    const h = fakeHarness(900)
    const signal = new AbortController().signal
    await h.policy.onPreStep(h.agent, signal)
    expect(h.regions).toHaveLength(1)
    // Usage drops below the ratio: the stale episode marker clears.
    h.usage.totalTokens = 400
    await h.policy.onPreStep(h.agent, signal)
    expect(h.regions).toHaveLength(1) // below ratio: no new reduction
    // Usage climbs back over the ratio: the episode is re-armed, so it forces again.
    h.usage.totalTokens = 850
    await h.policy.onPreStep(h.agent, signal)
    expect(h.regions).toHaveLength(2)
  })

  it('does not force for an agent that is not a Member', async () => {
    const h = fakeHarness(900)
    const policy = new ForcedCompactionPolicy({
      memberForAgent: () => undefined,
      compactionForAgent: () => undefined,
      routeLimits: async () => ({ usageTokens: 900, contextWindow: 1000 }),
      ratio: () => 0.8,
      log: () => {},
    })
    await policy.onPreStep(h.agent, new AbortController().signal)
    expect(h.regions).toHaveLength(0)
  })
})
