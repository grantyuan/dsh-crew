import { describe, expect, it } from 'vitest'
import type { ToolSchema } from '@deepseek-ai/dsh-llm'
import {
  estimateSummaryRequestOverhead,
  fitReplayCount,
  fitSummaryMaxTokens,
  isContextOverflowError,
  shrinkReplayKept,
} from '../src/member-compaction.ts'

/** A realistic tool schema, sized like a Team Member preset's tool surface. */
function toolSchemas(count: number): ToolSchema[] {
  return Array.from({ length: count }, (_, i) => ({
    name: `team_tool_${i}`,
    description: 'A Team tool that coordinates one member and reports its status. '.repeat(6),
    parameters: { type: 'object', properties: { member: { type: 'string' }, status: { type: 'string' } } },
  }))
}

/**
 * The one-shot summary request replays the whole conversation beside the
 * checkpoint instruction and tools, then generates the checkpoint. A budget
 * sized without the window can ask for more output than the window leaves
 * after that replay, so the provider rejects the request and a near-full
 * context never compacts. These pin the fitted budget the engine sizes the
 * summary generation with, and the replay trim that keeps the request fitting
 * when the conversation itself grew past the window.
 */
describe('member compaction summary budget', () => {
  it('keeps the configured budget when the window is unknown', () => {
    // An unresolvable window falls back to the configured default rather than
    // guessing a headroom the route never disclosed.
    expect(fitSummaryMaxTokens(65536, undefined, 100000)).toBe(65536)
  })

  it('keeps the configured budget when the window leaves room above it', () => {
    // A 524288 window with a 100000-token replay leaves 424288 — far above the
    // configured 65536, so the configured budget stands unchanged.
    expect(fitSummaryMaxTokens(65536, 524288, 100000)).toBe(65536)
  })

  it('caps the budget to the window headroom when the replay crowds the window', () => {
    // A 524288 window with a 510000-token replay leaves 14288 — below the
    // configured 65536, so the summary is capped to the room that remains and
    // the request fits beside the replayed conversation.
    expect(fitSummaryMaxTokens(65536, 524288, 510000)).toBe(14288)
  })

  it('floors the budget when the replay nearly fills the window', () => {
    // A replay leaving only 488 tokens still gets a usable minimum checkpoint —
    // room for a reasoning model's structured sections plus its reasoning —
    // instead of a budget too small to hold them.
    expect(fitSummaryMaxTokens(65536, 524288, 523800)).toBe(12288)
  })
})

describe('member compaction summary replay trim', () => {
  it('keeps the full replay when the window is unknown', () => {
    expect(fitReplayCount(undefined, 65536, [100000, 100000, 100000], 4096)).toBe(3)
  })

  it('keeps the full replay when the window leaves room for it', () => {
    // 3×100000 replay + 4096 overhead + the configured 65536 budget = 369632
    // inside the 524288 window: nothing drops.
    expect(fitReplayCount(524288, 65536, [100000, 100000, 100000], 4096)).toBe(3)
  })

  it('drops the oldest messages until the request fits a crowded window', () => {
    // A 200000 window with ten 100000-token messages: the replay drops from
    // the oldest until one message plus the budget fits (169632 ≤ 200000).
    expect(fitReplayCount(200000, 65536, Array.from({ length: 10 }, () => 100000), 4096)).toBe(1)
  })

  it('never drops below a single message however small the window', () => {
    expect(fitReplayCount(10000, 65536, [100000, 100000], 4096)).toBe(1)
  })
})

describe('member compaction summary request overhead', () => {
  // The summary request replays the Member's tool schemas beside the conversation,
  // so the non-message overhead the budget fit reserves must grow with the tools.
  // A flat stand-in under-reserves a tool-rich preset and lets a near-full context
  // overflow the window before a single checkpoint token lands.
  it('budgets the tool schemas, well above a flat constant', () => {
    const tools = toolSchemas(92)
    const toolsTokens = Math.ceil(JSON.stringify(tools).length / 4)
    const overhead = estimateSummaryRequestOverhead(tools, 'You are a compaction engine.')
    // 92 realistic schemas price to far more than the old flat 4096 stand-in, and
    // the overhead must cover them in full (plus the instruction).
    expect(toolsTokens).toBeGreaterThan(4096)
    expect(overhead).toBeGreaterThanOrEqual(toolsTokens)
  })

  it('grows with the tool count and prices the instruction even without tools', () => {
    const many = estimateSummaryRequestOverhead(toolSchemas(92), 'instr')
    const few = estimateSummaryRequestOverhead(toolSchemas(5), 'instr')
    expect(many).toBeGreaterThan(few)
    expect(estimateSummaryRequestOverhead([], 'instr')).toBeGreaterThan(0)
    expect(estimateSummaryRequestOverhead(undefined, 'instr')).toBeGreaterThan(0)
  })
})

describe('member compaction summary overflow retry', () => {
  // The sizing prices the replay with a density heuristic; the provider's own
  // tokenizer can price the same text higher and reject the request. A bounded
  // replay-shrink retry must recognize that rejection and know how it shrinks.
  it('recognizes a provider context-window rejection by wording or code', () => {
    // The observed live shape: a proxy 400 whose text carries no harness code.
    expect(isContextOverflowError(new Error(
      '400: {"type":"invalid_request_error","message":"request exceeds the context window: prompt (526202 tokens) + max tokens (1) exceeds the context (524288)"}',
    ))).toBe(true)
    expect(isContextOverflowError(Object.assign(new Error('context_length_exceeded'), { code: 'X' }))).toBe(true)
    // A harness-classified overflow matches on its code even without the wording.
    expect(isContextOverflowError(Object.assign(new Error('boom'), { code: 'CONTEXT_WINDOW_EXCEEDED' }))).toBe(true)
    // Ordinary failures are not overflow: the retry would not help them.
    expect(isContextOverflowError(new Error('401: unauthorized'))).toBe(false)
    expect(isContextOverflowError(new Error('500: internal server error'))).toBe(false)
  })

  it('shrinks the replay on each overflow retry, floored at one message', () => {
    expect(shrinkReplayKept(100)).toBe(70)
    expect(shrinkReplayKept(70)).toBe(49)
    expect(shrinkReplayKept(1)).toBe(1)
  })
})

describe('member compaction summary request fit', () => {
  it('fits a near-full, tool-rich Member summary request inside the window', () => {
    const window = 512000
    const configured = 65536
    const tools = toolSchemas(92)
    const estimates = Array.from({ length: 30 }, () => 15000) // a ~450K replay region
    const overhead = estimateSummaryRequestOverhead(tools, 'You are a compaction engine.')
    const kept = fitReplayCount(window, configured, estimates, overhead)
    const keptMessages = estimates.slice(estimates.length - kept).reduce((sum, tokens) => sum + tokens, 0)
    const maxTokens = fitSummaryMaxTokens(configured, window, keptMessages + overhead)
    // The whole request — kept messages + tool schemas + instruction + output budget
    // — fits the routed window, and the tool schemas squeeze the budget below the cap.
    expect(keptMessages + overhead + maxTokens).toBeLessThanOrEqual(window)
    expect(maxTokens).toBeLessThan(configured)
    expect(kept).toBe(30) // a 450K replay still fits whole beside the tool overhead
  })
})