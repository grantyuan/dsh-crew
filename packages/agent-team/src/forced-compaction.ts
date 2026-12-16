/**
 * Team-wide forced compaction.
 *
 * The shipped pressure design leaves context size to each Member; this policy
 * owns the Team's reduction entry points: a proactive one — when a Member's
 * measured context reaches the configured share of its routed model's window,
 * the Host forces one reduction that keeps the most recent few requests
 * verbatim — and a reactive one the token-length error diagnosis calls for a
 * Member without an explicit compression model. The proactive trigger is
 * bounded — one forced compaction per pressure episode, re-armed once usage
 * falls back below the ratio — because each surface rewrite invalidates the
 * provider's prompt cache.
 * @module @grantyuan/dsh-crew/forced-compaction
 */
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { CompactionEngine } from '@deepseek-ai/dsh-compaction'
import { SessionLogOffset } from '@deepseek-ai/dsh-session'
import type { Session, SessionSeq } from '@deepseek-ai/dsh-session'
import type { AgentTeamMemberId } from './types.ts'

/** How many of the most recent requests a forced reduction keeps verbatim. */
export const FORCED_COMPACTION_RETAIN_REQUESTS = 3

export interface ForcedCompactionPolicyOptions {
  /** Resolve the durable Member of one live Agent. */
  readonly memberForAgent: (agent: Agent) => { readonly memberId: AgentTeamMemberId } | undefined
  /** Resolve the Member-scoped compaction engine. */
  readonly compactionForAgent: (agent: Agent) => CompactionEngine | undefined
  /** Measure one Agent's current usage against its routed model's window. */
  readonly routeLimits: (agent: Agent) => Promise<{ readonly usageTokens: number; readonly contextWindow: number } | undefined>
  /** The global forced-compaction ratio (share of the window that forces). */
  readonly ratio: () => number
  /** Log one coordinator diagnostic. */
  readonly log: (message: string) => void
}

export class ForcedCompactionPolicy {
  /**
   * Agents whose current pressure episode has already forced one reduction.
   * Process-only by design, Weak-keyed like the overflow ladder: an Agent is
   * re-created per Member generation, and a strong key would pin every disposed
   * Agent's object graph. Re-armed by a successful assistant response or by
   * usage falling back below the ratio.
   */
  private readonly forced = new WeakSet<Agent>()
  private disposed = false

  constructor(private readonly options: ForcedCompactionPolicyOptions) {}

  dispose(): void {
    this.disposed = true
  }

  /** A successful assistant response ends any open forced-compaction episode. */
  onAssistantMessage(agent: Agent): void {
    this.forced.delete(agent)
  }

  /**
   * Forced compaction at the pre-step boundary: one bounded reduction per
   * pressure episode. Returns nothing — the step proceeds regardless; the
   * reduction is an optimization, never a gate.
   */
  async onPreStep(agent: Agent, signal: AbortSignal): Promise<void> {
    if (this.disposed || signal.aborted) return
    const ratio = this.options.ratio()
    // A ratio outside (0, 1] disables the proactive trigger entirely.
    if (!(ratio > 0) || ratio > 1) return
    const member = this.options.memberForAgent(agent)
    if (member === undefined) return
    const limits = await this.options.routeLimits(agent)
    if (limits === undefined) return
    if (limits.usageTokens < ratio * limits.contextWindow) {
      // Usage sits below the ratio: clear any stale episode marker so the next
      // overrun forces again.
      this.forced.delete(agent)
      return
    }
    // Over the ratio: skip only while this pressure episode already forced one
    // reduction; the marker above re-arms it once usage drops back below.
    if (this.forced.has(agent)) return
    const engine = this.options.compactionForAgent(agent)
    if (engine === undefined) return
    this.forced.add(agent)
    const generation = agent.session.surface.replaceGeneration
    try {
      const range = selectForcedCompactionRange(agent.session, FORCED_COMPACTION_RETAIN_REQUESTS)
      if (range === undefined) return
      await engine.compactRegion(range.start, range.end, agent, signal)
      if (agent.session.surface.replaceGeneration > generation) {
        this.options.log(`forced compaction kept the last ${FORCED_COMPACTION_RETAIN_REQUESTS} requests for member ${member.memberId}`)
      }
    } catch (error) {
      this.options.log(`forced compaction failed for member ${member.memberId}: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  /**
   * The reactive keep-recent reduction: compact everything before the most
   * recent `retainRequests` request boundaries and keep those requests
   * verbatim as the session's forward content. The token-length error
   * diagnosis calls this for a Member without an explicit compression model;
   * the Member-scoped engine then resolves the summarizer default (the
   * Member's own routed model). Returns whether the surface actually changed.
   */
  async forceKeepRecentRequests(agent: Agent, signal: AbortSignal, retainRequests: number = FORCED_COMPACTION_RETAIN_REQUESTS): Promise<boolean> {
    if (this.disposed) return false
    const member = this.options.memberForAgent(agent)
    if (member === undefined) return false
    const engine = this.options.compactionForAgent(agent)
    if (engine === undefined) return false
    const generation = agent.session.surface.replaceGeneration
    try {
      const range = selectForcedCompactionRange(agent.session, retainRequests)
      if (range === undefined) return false
      await engine.compactRegion(range.start, range.end, agent, signal)
      if (agent.session.surface.replaceGeneration > generation) {
        this.options.log(`keep-recent compaction kept the last ${retainRequests} requests for member ${member.memberId}`)
        return true
      }
      return false
    } catch (error) {
      this.options.log(`keep-recent compaction failed for member ${member.memberId}: ${error instanceof Error ? error.message : String(error)}`)
      return false
    }
  }
}

/**
 * The inclusive surface span a forced reduction compacts: everything before the
 * most recent {@link retainRequests} request boundaries, so those requests and
 * everything after them stay verbatim. Returns undefined when the surface is
 * too small to reduce (fewer than one request, or no room before the first kept
 * request).
 */
function selectForcedCompactionRange(
  session: Session,
  retainRequests: number,
): { readonly start: SessionSeq; readonly end: SessionSeq } | undefined {
  const nodes = session.surface.nodes
  if (nodes.length === 0) return undefined
  let kept = 0
  let boundaryIndex = nodes.length
  for (let i = nodes.length - 1; i >= 0; i--) {
    const seq = nodes[i]
    if (seq === undefined) continue
    const event = session.snapshotEvents(SessionLogOffset(seq), SessionLogOffset(seq + 1))[0]
    if (event?.type === 'user/message') {
      kept += 1
      boundaryIndex = i
      if (kept >= retainRequests) break
    }
  }
  if (kept === 0 || boundaryIndex === 0) return undefined
  const start = nodes[0]
  const end = nodes[boundaryIndex - 1]
  if (start === undefined || end === undefined) return undefined
  return { start, end }
}
