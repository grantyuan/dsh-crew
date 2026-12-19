import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { classifyRecoverableError, RecoveryCoordinator, RECOVERY_DELAY_MS, RATE_LIMIT_BACKOFF_BASE_MS, RECOVERY_MAX_CONSECUTIVE_ERRORS } from '../src/recovery.ts'
import type { AgentTeamMemberId } from '../src/types.ts'

describe('recoverable error classification', () => {
  it.each([
    ['fetch failed', 'transient network'],
    ['request to https://example.com failed: ECONNRESET', 'transient network'],
    ['ETIMEDOUT after 30000ms', 'transient network'],
    ['upstream socket hang up', 'transient network'],
    ['HTTP 429 too many requests', 'rate limiting'],
    ['provider rate limit exceeded', 'rate limiting'],
    ['gateway returned 503 service unavailable', 'rate limiting'],
    ['model is overloaded, try again', 'rate limiting'],
    ['Allocated quota exceeded, please increase your quota limit.', 'rate limiting'],
    ['{"message":"Allocated quota exceeded, please increase your quota limit.","type":"insufficient_quota","code":"insufficient_quota"}', 'rate limiting'],
    ['当前请求的额度已用尽', 'rate limiting'],
    ['额度用尽，请稍后重试', 'rate limiting'],
    ['额度不足，请充值后重试', 'rate limiting'],
    ['429: 配额不足', 'rate limiting'],
  ])('classifies %j as %j', (message, kind) => {
    expect(classifyRecoverableError(message)).toBe(kind)
  })

  it.each([
    ['prompt is too long: context length exceeded'],
    ['401 unauthorized: bad api key'],
    ['403 forbidden for this model'],
    ['TypeError: cannot read properties of undefined'],
  ])('leaves %j manual (no auto recovery)', message => {
    expect(classifyRecoverableError(message)).toBeUndefined()
  })
})

describe('RecoveryCoordinator', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  const memberId = 'member:builder' as AgentTeamMemberId

  function harness() {
    const wakeups: AgentTeamMemberId[] = []
    const coordinator = new RecoveryCoordinator({
      wake: id => { wakeups.push(id) },
    })
    return { coordinator, wakeups }
  }

  it('wakes once after each consecutive recoverable error below the limit', () => {
    const { coordinator, wakeups } = harness()
    for (let attempt = 0; attempt < RECOVERY_MAX_CONSECUTIVE_ERRORS - 1; attempt++) {
      coordinator.onError(memberId, 'fetch failed')
      vi.advanceTimersByTime(RECOVERY_DELAY_MS)
    }

    expect(wakeups).toHaveLength(RECOVERY_MAX_CONSECUTIVE_ERRORS - 1)
    expect(wakeups.every(id => id === memberId)).toBe(true)
  })

  it('counts every agent/error occurrence, including repeated equal errors', () => {
    const standDowns: Array<{ memberId: AgentTeamMemberId; failures: number }> = []
    const coordinator = new RecoveryCoordinator({
      wake: () => {},
      onStandDown: (id, failures) => { standDowns.push({ memberId: id, failures }) },
    })
    for (let attempt = 0; attempt < RECOVERY_MAX_CONSECUTIVE_ERRORS - 1; attempt++) {
      coordinator.onError(memberId, 'fetch failed')
    }
    expect(vi.getTimerCount()).toBe(RECOVERY_MAX_CONSECUTIVE_ERRORS - 1)
    expect(standDowns).toEqual([])

    coordinator.onError(memberId, 'fetch failed')
    expect(standDowns).toEqual([{ memberId, failures: RECOVERY_MAX_CONSECUTIVE_ERRORS }])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('keeps one episode across changing messages and recoverable kinds', () => {
    const { coordinator, wakeups } = harness()
    coordinator.onError(memberId, 'ECONNRESET')
    vi.advanceTimersByTime(RECOVERY_DELAY_MS)
    coordinator.onError(memberId, 'HTTP 429')
    vi.advanceTimersByTime(RATE_LIMIT_BACKOFF_BASE_MS * 2)
    coordinator.onError(memberId, 'socket hang up')
    vi.advanceTimersByTime(RECOVERY_DELAY_MS)

    expect(wakeups).toEqual([memberId, memberId, memberId])
  })

  it('backs off rate-limit recovery linearly with the consecutive failure count', () => {
    const { coordinator, wakeups } = harness()
    // First rate-limit failure waits the backoff base (10s), not the fixed
    // transient delay.
    coordinator.onError(memberId, 'HTTP 429')
    vi.advanceTimersByTime(RATE_LIMIT_BACKOFF_BASE_MS)
    expect(wakeups).toEqual([memberId])
    // Second consecutive failure doubles the backoff (10s × 2 = 20s).
    coordinator.onError(memberId, 'HTTP 429')
    vi.advanceTimersByTime(RATE_LIMIT_BACKOFF_BASE_MS)
    expect(wakeups).toHaveLength(1)
    vi.advanceTimersByTime(RATE_LIMIT_BACKOFF_BASE_MS)
    expect(wakeups).toHaveLength(2)
  })

  it('re-arms recovery after stand-down when a later recoverable error arrives', () => {
    const { coordinator, wakeups } = harness()
    for (let attempt = 0; attempt < RECOVERY_MAX_CONSECUTIVE_ERRORS; attempt++) {
      coordinator.onError(memberId, 'fetch failed')
      vi.advanceTimersByTime(RECOVERY_DELAY_MS)
    }
    // The limit-th error stood the episode down: the five earlier ones woke,
    // the stand-down itself schedules nothing.
    expect(wakeups).toHaveLength(RECOVERY_MAX_CONSECUTIVE_ERRORS - 1)

    // Whatever woke the Member next (Inbox, supervision, the operator) put
    // it back to work; failing again re-arms recovery from a clean count.
    coordinator.onError(memberId, 'HTTP 429')
    // Re-armed episode: first failure waits the backoff base (10s).
    vi.advanceTimersByTime(RATE_LIMIT_BACKOFF_BASE_MS)
    expect(wakeups).toHaveLength(RECOVERY_MAX_CONSECUTIVE_ERRORS)
  })

  it('clears the consecutive error count when a turn ends cleanly', () => {
    const { coordinator, wakeups } = harness()
    coordinator.onError(memberId, 'ETIMEDOUT')
    vi.advanceTimersByTime(RECOVERY_DELAY_MS)
    coordinator.onCleanTurnEnd(memberId)

    coordinator.onError(memberId, 'ETIMEDOUT')
    vi.advanceTimersByTime(RECOVERY_DELAY_MS)
    expect(wakeups).toEqual([memberId, memberId])
  })

  it('cancels automatic recovery tracking when a non-recoverable error arrives', () => {
    const { coordinator, wakeups } = harness()
    coordinator.onError(memberId, 'fetch failed')
    coordinator.onError(memberId, 'context length exceeded')
    vi.advanceTimersByTime(RECOVERY_DELAY_MS * 3)
    expect(wakeups).toEqual([])
  })

  it('stops tracking when the wake target is gone', () => {
    const coordinator = new RecoveryCoordinator({
      wake: () => { throw new Error('member disposed') },
    })
    coordinator.onError(memberId, 'fetch failed')
    vi.advanceTimersByTime(RECOVERY_DELAY_MS)
    coordinator.onError(memberId, 'fetch failed')
    vi.advanceTimersByTime(RECOVERY_DELAY_MS)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('notifies stand-down exactly once per error run', () => {
    const standDowns: Array<{ memberId: AgentTeamMemberId; failures: number }> = []
    const coordinator = new RecoveryCoordinator({
      wake: () => {},
      onStandDown: (id, failures) => { standDowns.push({ memberId: id, failures }) },
      maxConsecutiveErrors: 2,
    })
    coordinator.onError(memberId, 'HTTP 429')
    vi.advanceTimersByTime(RECOVERY_DELAY_MS)
    coordinator.onError(memberId, 'HTTP 429')
    coordinator.onError(memberId, 'HTTP 429')
    expect(standDowns).toEqual([{ memberId, failures: 2 }])
  })

  it('dispose cancels every pending timer', () => {
    const { coordinator } = harness()
    coordinator.onError('member:a' as AgentTeamMemberId, 'fetch failed')
    coordinator.onError('member:b' as AgentTeamMemberId, 'HTTP 429')
    expect(vi.getTimerCount()).toBe(2)
    coordinator.dispose()
    expect(vi.getTimerCount()).toBe(0)
  })
})
