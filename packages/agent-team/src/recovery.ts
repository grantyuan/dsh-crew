import type { AgentTeamMemberId } from './types.ts'

/**
 * Error families the automatic recovery may act on, matched by conservative
 * string signatures. Anything unclassifiable — including context-overflow and
 * auth failures, where retrying is pointless or harmful — stays manual.
 */
export type RecoverableErrorKind = 'transient network' | 'rate limiting'

const TRANSIENT_NETWORK_PATTERNS = [/fetch failed/i, /econnreset/i, /etimedout/i, /socket hang up/i]
// Quota exhaustion counts as rate limiting: providers phrase it without a 429
// (e.g. Alibaba Cloud Model Studio's "Allocated quota exceeded" with
// type `insufficient_quota`, or its localized "当前请求的额度已用尽"), and a
// delayed continue wakeup is the right remedy.
const RATE_LIMIT_PATTERNS = [
  /\b429\b/,
  /rate limit/i,
  /\b503\b/,
  /overloaded/i,
  /insufficient_quota/i,
  /quota (?:exceeded|limit)/i,
  // Localized (Chinese) quota-exhaustion phrasing: 额度/配额 + 用尽/不足/超出.
  /额度(?:已)?(?:用尽|不足|用完|超出)/,
  /配额(?:已)?(?:用尽|不足|超出)/,
]

export function classifyRecoverableError(message: string): RecoverableErrorKind | undefined {
  if (RATE_LIMIT_PATTERNS.some(pattern => pattern.test(message))) return 'rate limiting'
  if (TRANSIENT_NETWORK_PATTERNS.some(pattern => pattern.test(message))) return 'transient network'
  return undefined
}

export interface RecoveryCoordinatorOptions {
  /** Performs a delayed recovery wakeup; throwing means the Member is gone and tracking stops. */
  readonly wake: (memberId: AgentTeamMemberId) => void
  /**
   * Called each time an episode reaches its failure limit and stands down;
   * a later recoverable error re-arms the episode, so stand-down pauses
   * recovery instead of ending it.
   */
  readonly onStandDown?: (memberId: AgentTeamMemberId, consecutiveFailures: number) => void
  /** Delay between a transient-network error and its automatic recovery wakeup. */
  readonly delayMs?: number
  /**
   * Base unit of the rate-limiting backoff: the N-th consecutive rate-limit
   * error waits `rateLimitBackoffBaseMs × N` before its automatic recovery
   * wakeup (linear backoff). Defaults to {@link RATE_LIMIT_BACKOFF_BASE_MS}.
   */
  readonly rateLimitBackoffBaseMs?: number
  /** Consecutive recoverable errors allowed before automatic recovery stands down. */
  readonly maxConsecutiveErrors?: number
}

interface EpisodeState {
  consecutiveFailures: number
  timers: Set<ReturnType<typeof setTimeout>>
  stoodDown?: boolean | undefined
}

export const RECOVERY_DELAY_MS = 120_000
/**
 * Rate limiting and provider quota exhaustion back off linearly: the N-th
 * consecutive failure waits `RATE_LIMIT_BACKOFF_BASE_MS × N` before its
 * recovery wake (10s, 20s, 30s, …), so a Member retries a struggling route
 * with a growing pause instead of one fixed wait. A pinned fallback route
 * promotes after `MODEL_FAILOVER_THRESHOLD` failures; without one the Member
 * keeps retrying on this backoff until the episode stands down.
 */
export const RATE_LIMIT_BACKOFF_BASE_MS = 10_000
export const RECOVERY_MAX_CONSECUTIVE_ERRORS = 6

/**
 * Per-member automatic recovery episodes. An episode is every recoverable
 * `agent/error` occurrence until a clean turn end, regardless of error text
 * or family. Each occurrence below the limit schedules its own wakeup — a
 * fixed two minutes for transient network, a linear `10s × N` backoff for
 * rate limiting (N = consecutive failures) — and the limit-th stands the
 * episode down; stand-down pauses the episode, so a later recoverable error
 * (the Member woken by Inbox, supervision, or the operator and failing
 * again) re-arms recovery from a clean count instead of leaving the Member
 * stopped for good.
 */
export class RecoveryCoordinator {
  private readonly episodes = new Map<AgentTeamMemberId, EpisodeState>()
  private readonly wake: RecoveryCoordinatorOptions['wake']
  private readonly onStandDown: RecoveryCoordinatorOptions['onStandDown']
  private readonly delayMs: number
  private readonly rateLimitBackoffBaseMs: number
  private readonly maxConsecutiveErrors: number

  constructor(options: RecoveryCoordinatorOptions) {
    this.wake = options.wake
    this.onStandDown = options.onStandDown
    this.delayMs = options.delayMs ?? RECOVERY_DELAY_MS
    this.rateLimitBackoffBaseMs = options.rateLimitBackoffBaseMs ?? RATE_LIMIT_BACKOFF_BASE_MS
    this.maxConsecutiveErrors = options.maxConsecutiveErrors ?? RECOVERY_MAX_CONSECUTIVE_ERRORS
  }

  /** Observe one `agent/error` occurrence for a Member. */
  onError(memberId: AgentTeamMemberId, errorMessage: string): void {
    const kind = classifyRecoverableError(errorMessage)
    if (kind === undefined) {
      // A non-recoverable failure cancels anything pending: retrying cannot help.
      this.stopTracking(memberId)
      return
    }

    let episode = this.episodes.get(memberId)
    if (episode === undefined) {
      episode = { consecutiveFailures: 0, timers: new Set() }
      this.episodes.set(memberId, episode)
    }
    if (episode.stoodDown === true) {
      // A fresh recoverable error is a fresh run: whatever woke the Member
      // (Inbox, supervision, the operator) already put it back to work, so
      // recovery resumes rather than staying silently stopped.
      episode.stoodDown = false
      episode.consecutiveFailures = 0
    }

    episode.consecutiveFailures += 1
    if (episode.consecutiveFailures >= this.maxConsecutiveErrors) {
      this.cancelTimers(episode)
      episode.stoodDown = true
      this.onStandDown?.(memberId, episode.consecutiveFailures)
      return
    }

    // Rate limiting backs off linearly: the N-th consecutive failure waits
    // `backoffBase × N` (10s, 20s, 30s, …) before its recovery wake.
    const delayMs = kind === 'rate limiting' ? this.rateLimitBackoffBaseMs * episode.consecutiveFailures : this.delayMs
    const timer = setTimeout(() => {
      episode!.timers.delete(timer)
      try {
        this.wake(memberId)
      } catch {
        this.stopTracking(memberId)
      }
    }, delayMs)
    episode.timers.add(timer)
  }

  /** A turn ended cleanly (running→idle without an error): the episode is over. */
  onCleanTurnEnd(memberId: AgentTeamMemberId): void {
    this.stopTracking(memberId)
  }

  stopTracking(memberId: AgentTeamMemberId): void {
    const episode = this.episodes.get(memberId)
    if (episode === undefined) return
    this.cancelTimers(episode)
    this.episodes.delete(memberId)
  }

  dispose(): void {
    for (const episode of this.episodes.values()) this.cancelTimers(episode)
    this.episodes.clear()
  }

  private cancelTimers(episode: EpisodeState): void {
    for (const timer of episode.timers) clearTimeout(timer)
    episode.timers.clear()
  }
}
