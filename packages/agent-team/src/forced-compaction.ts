/**
 * Team-wide staged compaction pressure.
 *
 * The shipped pressure design leaves context size to each Agent; this policy
 * owns the Team's program-driven reduction entry points, staged by the share
 * of the routed model's window the Agent's measured context reaches:
 *
 * - hint tier (default 0.8): at the pre-step boundary the policy hands back
 *   one advisory hint for the caller to inject into the step, so every round
 *   of a still-hot context is reminded that compaction is program-managed;
 * - force tier: the policy itself forces one reduction that keeps the most
 *   recent few requests verbatim and summarizes everything before them once
 *   the remaining window headroom falls below the engine's compression budget
 *   plus a fixed 5K buffer — equivalently, once usage exceeds
 *   (window − (compressionBudget + 5K)) / window — so the one-shot summary
 *   always has room to land; an engine that discloses no budget falls back to
 *   the configured force ratio. A reduction the engine rejects (or one that
 *   lands no surface change) retries with the compressed head grown — one
 *   fewer retained request per consecutive failure, roughly three more
 *   messages folded into the summary — until one lands or the tail reaches
 *   its one-request floor; the uncompressed tail always rides after the
 *   checkpoint summary so references continue;
 * - truncation tier: a turn that ended at the output-token cap earns the same
 *   keep-recent reduction through {@link ForcedCompactionPolicy.forceKeepRecentRequests},
 *   which the token-length error diagnosis and the child preset also call;
 * - stop tier: any other turn that ended without completing cleanly — a
 *   provider error, a block, an abort — earns the reduction through
 *   {@link ForcedCompactionPolicy.compactIfHot} while the measured context is
 *   hot, so a failure never leaves the killing context in place for the next
 *   attempt.
 *
 * The policy serves Members and delegated children alike: `memberForAgent` is
 * an optional log-label source, and any Agent whose scope supplies a
 * compaction engine is pressure-managed. Both proactive tiers are bounded —
 * one reduction and one hint per pressure episode, re-armed by a successful
 * assistant response or by usage falling back below the hint ratio — because
 * each surface rewrite invalidates the provider's prompt cache.
 * @module @grantyuan/dsh-crew/forced-compaction
 */
import type { Agent } from '@deepseek-ai/dsh-agent'
import { toolPairingBalancedBefore } from '@deepseek-ai/dsh-compaction'
import type { CompactionEngine, CompactionId } from '@deepseek-ai/dsh-compaction'
import { createUserMessage, type ContextFormed } from '@deepseek-ai/dsh-llm'
import { SessionLogOffset } from '@deepseek-ai/dsh-session'
import type { Session, SessionEvent, SessionSeq } from '@deepseek-ai/dsh-session'
import type { AgentTeamMemberId } from './types.ts'

/** How many of the most recent requests a forced reduction keeps verbatim. */
export const FORCED_COMPACTION_RETAIN_REQUESTS = 3
/**
 * The floor for the retained tail when consecutive failures grow the
 * compressed head: at least one request always rides verbatim after the
 * checkpoint summary, so a reduction never consumes the Member's most
 * recent exchange and references can continue.
 */
export const FORCED_COMPACTION_MIN_RETAIN_REQUESTS = 1

/**
 * The headroom buffer, above the compression budget, that the force trigger
 * reserves: compaction is forced once the measured context leaves less than
 * `compression budget + this buffer` of window headroom, so the one-shot
 * summary always has room to land before the context crowds it out.
 */
export const FORCE_COMPACTION_HEADROOM_BUFFER = 5000

/**
 * Producer attribution of an injected compaction-hint message. `kind` must be
 * producer-owned (Session format V4); the second member is the read-time
 * conversion's rename of this producer's released V3 history (`plugin:` + id,
 * `plugin` key dropped) — read-side only.
 */
declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    'wowyuarm-agent-team-compaction-hint': { kind: 'wowyuarm-agent-team-compaction-hint' } & ContextFormed
    'plugin:wowyuarm-agent-team-compaction-hint': { kind: 'plugin:wowyuarm-agent-team-compaction-hint' } & ContextFormed
  }
}

/**
 * The advisory hint the hint tier hands back for injection: it names the
 * measured pressure, states the program-managed force tier and its retention,
 * and tells the Agent what keeps the reduction lossless. The percentages are
 * the deployment's configured hint share and the force trigger's derived
 * share (the window headroom the compression budget plus buffer reserves), so
 * the hint never promises a number the policy will not honor.
 */
export function compactionHintText(input: { readonly usageTokens: number, readonly contextWindow: number, readonly hintRatio: number, readonly ratio: number }): string {
  const percent = Math.round((input.usageTokens / input.contextWindow) * 100)
  return [
    `Context pressure: this conversation is using about ${percent}% of the routed model's ${input.contextWindow}-token window.`,
    `Compaction here is program-managed in stages: advisories begin at ${Math.round(input.hintRatio * 100)}% of the window, and at ${Math.round(input.ratio * 100)}% the system forces one reduction that keeps your ${FORCED_COMPACTION_RETAIN_REQUESTS} most recent exchanges verbatim and summarizes everything before them.`,
    'Keep large outputs in files rather than inline, and persist anything essential that must survive the reduction, so the summarized head stays lossless.',
  ].join(' ')
}

/** Build one injectable hint message from {@link compactionHintText}'s output. */
export function createCompactionHintMessage(text: string) {
  return createUserMessage({
    content: [{ type: 'text', text }],
    source: { kind: 'wowyuarm-agent-team-compaction-hint', form: 'instructions' },
  })
}

export interface ForcedCompactionPolicyOptions {
  /** Resolve the durable Member of one live Agent — an optional log-label
   * source: the policy also serves delegated children, which are not Members. */
  readonly memberForAgent?: (agent: Agent) => { readonly memberId: AgentTeamMemberId } | undefined
  /** Resolve the compaction engine scoped to one live Agent. */
  readonly compactionForAgent: (agent: Agent) => CompactionEngine | undefined
  /** Measure one Agent's current usage against its routed model's window. */
  readonly routeLimits: (agent: Agent) => Promise<{ readonly usageTokens: number; readonly contextWindow: number } | undefined>
  /** The share of the window that starts advisoring the Agent with the injected
   * hint, resolved per Agent: a Member's per-agent override, or the
   * deployment-wide default. */
  readonly hintRatio: (agent: Agent) => number
  /** The fallback share of the window that forces one proactive reduction when
   * the Agent's compression budget cannot be resolved, resolved per Agent: a
   * Member's per-agent override, or the deployment-wide default. The primary
   * force trigger reserves the budget plus {@link FORCE_COMPACTION_HEADROOM_BUFFER}
   * of window headroom (see {@link compressionBudget}). */
  readonly ratio: (agent: Agent) => number
  /** The compression budget — the summary generation cap — of one Agent's
   * compaction engine. The force trigger keeps this much window headroom plus
   * {@link FORCE_COMPACTION_HEADROOM_BUFFER} for the reduction; an engine that
   * discloses no budget falls back to the configured `ratio`. */
  readonly compressionBudget?: (agent: Agent) => number | undefined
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
  /**
   * Agents whose current pressure episode has already received its injected
   * hint: the hint tier fires once per episode, re-armed by a successful
   * assistant response or by usage falling back below the hint ratio, so a
   * still-hot context is advisored again on the next round.
   */
  private readonly hinted = new WeakSet<Agent>()
  /**
   * Structural skips already diagnosed for the current episode: an
   * unmeasurable route or a missing compaction service would otherwise
   * disable the trigger invisibly, so each is reported once per episode
   * instead of on every step.
   */
  private readonly skipped = new WeakSet<Agent>()
  /**
   * Agents whose current pressure episode already reported one evaluation
   * line: the trigger's measured usage, window, and threshold are logged once
   * per episode (when usage first crosses half the window) so an operator can
   * see the decision inputs, re-armed when usage falls back below half.
   */
  private readonly evalLogged = new WeakSet<Agent>()
  /**
   * Agents whose keep-recent reduction is armed for the next pre-step: the
   * stop and truncation tiers fire once the driver is quiescent, where the
   * engine's automatic region path has no open turn to enclose the compaction,
   * so the reduction is armed instead and lands at the next pre-step boundary —
   * before that attempt's first model request. The value is the retained-
   * request count the caller chose.
   */
  private readonly armed = new WeakMap<Agent, number>()
  /**
   * Consecutive failed compaction attempts per Agent: each failure keeps one
   * fewer recent request verbatim on the next attempt — growing the
   * compressed head by roughly three more messages each time, floored at
   * {@link FORCED_COMPACTION_MIN_RETAIN_REQUESTS} — so a reduction the engine
   * keeps rejecting as "not smaller than the shadowed content" eventually
   * covers enough context to land instead of retrying the same tiny region
   * forever. Reset by a landed reduction or a clean episode end.
   */
  private readonly compactionFailures = new WeakMap<Agent, number>()
  private disposed = false

  constructor(private readonly options: ForcedCompactionPolicyOptions) {}

  dispose(): void {
    this.disposed = true
  }

  /** A successful assistant response ends any open pressure episode: the next
   * round may hint and force afresh. */
  onAssistantMessage(agent: Agent): void {
    this.forced.delete(agent)
    this.hinted.delete(agent)
    this.skipped.delete(agent)
    this.compactionFailures.delete(agent)
  }

  /**
   * The retained-request count for one forced attempt: every consecutive
   * failure keeps one fewer recent request verbatim — folding roughly three
   * more messages into the compressed head — floored at
   * {@link FORCED_COMPACTION_MIN_RETAIN_REQUESTS} so the uncompressed tail
   * always rides after the checkpoint summary and references continue.
   */
  private escalatedRetain(agent: Agent, baseRetain: number): number {
    const failures = this.compactionFailures.get(agent) ?? 0
    return Math.max(FORCED_COMPACTION_MIN_RETAIN_REQUESTS, baseRetain - failures)
  }

  /** Record one failed or no-op reduction: the next attempt compresses a larger head. */
  private noteCompactionFailure(agent: Agent): void {
    this.compactionFailures.set(agent, (this.compactionFailures.get(agent) ?? 0) + 1)
  }

  /**
   * The staged pressure decision at the pre-step boundary. Returns the advisory
   * hint text the caller should inject into the step (undefined when usage sits
   * below the hint ratio or the episode already hinted), after applying the
   * force tier when usage reached the force ratio. The step proceeds
   * regardless — the reduction is an optimization, never a gate.
   */
  async onPreStep(agent: Agent, signal: AbortSignal): Promise<string | undefined> {
    if (this.disposed || signal.aborted) return undefined
    // Close any stale compaction lock before weighing the tiers: an
    // interrupted compaction would otherwise make every later reduction
    // fail as busy, whatever the measured pressure.
    this.repairCompactionLock(agent)
    const ratio = this.options.ratio(agent)
    const hintRatio = this.options.hintRatio(agent)
    // A ratio outside (0, 1] disables its tier entirely.
    if (!(ratio > 0) || ratio > 1 || !(hintRatio > 0) || hintRatio > 1) return undefined
    const label = this.labelFor(agent)
    const limits = await this.options.routeLimits(agent)
    if (limits === undefined) {
      // An unmeasurable route would disable the trigger invisibly: report it
      // once per episode instead of skipping every step in silence.
      this.diagnoseSkip(agent, label, 'its context could not be measured against the routed model window')
      return undefined
    }
    // The force trigger reserves headroom for the reduction itself: once the
    // remaining window headroom falls below the engine's compression budget
    // plus the fixed buffer — equivalently, once usage exceeds
    // (window − (budget + buffer)) / window — the policy forces one reduction
    // so the one-shot summary always has room to land. An engine that
    // discloses no budget falls back to the configured ratio.
    const budget = this.options.compressionBudget?.(agent)
    const forceThresholdTokens = budget === undefined || !Number.isFinite(budget) || budget < 0
      ? ratio * limits.contextWindow
      : limits.contextWindow - (budget + FORCE_COMPACTION_HEADROOM_BUFFER)
    const forceRatio = Math.min(1, Math.max(0, forceThresholdTokens / limits.contextWindow))
    // Report the decision inputs once per pressure episode (when usage first
    // reaches half the window), so an operator can see the measured usage,
    // window, and both tier thresholds the policy is weighing; re-armed below
    // half.
    if (limits.usageTokens >= 0.5 * limits.contextWindow && !this.evalLogged.has(agent)) {
      this.evalLogged.add(agent)
      this.options.log(`forced compaction eval for ${label}: usage=${limits.usageTokens} window=${limits.contextWindow} hint=${Math.round(hintRatio * limits.contextWindow)} force=${Math.round(forceThresholdTokens)} ${limits.usageTokens > forceThresholdTokens ? 'over' : 'under'} the force threshold`)
    } else if (limits.usageTokens < 0.5 * limits.contextWindow) {
      this.evalLogged.delete(agent)
    }
    if (limits.usageTokens < hintRatio * limits.contextWindow) {
      // Usage sits below the hint ratio: clear any stale episode markers so the
      // next overrun re-hints and re-forces.
      this.forced.delete(agent)
      this.hinted.delete(agent)
      this.skipped.delete(agent)
      this.armed.delete(agent)
      this.compactionFailures.delete(agent)
      return undefined
    }
    const engine = this.options.compactionForAgent(agent)
    if (engine === undefined) {
      // An Agent whose preset supplies no compaction service can never be
      // reduced: say so once per episode rather than staying silent.
      this.diagnoseSkip(agent, label, 'its preset supplies no compaction service')
      return undefined
    }
    // Force tier: one bounded reduction per pressure episode when usage
    // reaches the force ratio — or when a stop-tier observation armed the
    // keep-recent reduction for this Agent's next step. The episode marker is
    // set only when the reduction actually landed — a failed or no-op attempt
    // retries on the next step instead of sticking — so a hot context keeps
    // being managed round after round, whether or not a successful assistant
    // response re-armed the episode.
    const armedRetain = this.armed.get(agent)
    if ((armedRetain !== undefined || limits.usageTokens > forceThresholdTokens) && !this.forced.has(agent)) {
      const retain = this.escalatedRetain(agent, armedRetain ?? FORCED_COMPACTION_RETAIN_REQUESTS)
      const generation = agent.session.surface.replaceGeneration
      try {
        const range = selectForcedCompactionRange(agent.session, retain)
        if (range === undefined) {
          this.options.log(`forced compaction found no compactable range for ${label} yet (usage=${limits.usageTokens} window=${limits.contextWindow}); retrying on the next step`)
        } else {
          await engine.compactRegion(range.start, range.end, agent, signal)
          if (agent.session.surface.replaceGeneration > generation) {
            this.forced.add(agent)
            this.armed.delete(agent)
            this.compactionFailures.delete(agent)
            this.options.log(`${armedRetain === undefined ? 'forced' : 'keep-recent'} compaction kept the last ${retain} requests for ${label}`)
          } else {
            this.noteCompactionFailure(agent)
            this.options.log(`forced compaction landed no surface change for ${label}; retrying on the next step`)
          }
        }
      } catch (error) {
        this.noteCompactionFailure(agent)
        this.options.log(`forced compaction failed for ${label}: ${error instanceof Error ? error.message : String(error)}; retrying on the next step with the compressed head grown to the last ${this.escalatedRetain(agent, armedRetain ?? FORCED_COMPACTION_RETAIN_REQUESTS)} requests`)
      }
    }
    // Hint tier: hand the advisory back once per pressure episode; the caller
    // injects it into the step so every round of a hot context is reminded.
    // The force percentage the hint states is the trigger's derived share, so
    // it never promises a threshold the policy will not honor.
    if (!this.hinted.has(agent)) {
      this.hinted.add(agent)
      return compactionHintText({ usageTokens: limits.usageTokens, contextWindow: limits.contextWindow, hintRatio, ratio: forceRatio })
    }
    return undefined
  }

  /** Report one structural skip per episode: the trigger is active but a piece
   * of its input is missing, so it cannot reduce until that input appears. */
  private diagnoseSkip(agent: Agent, label: string, reason: string): void {
    if (this.skipped.has(agent)) return
    this.skipped.add(agent)
    this.options.log(`forced compaction skipped for ${label}: ${reason}`)
  }

  /** The log label of one Agent: its Member id when it is a Member, else its
   * Session id — a delegated child is not a Member. */
  private labelFor(agent: Agent): string {
    return this.options.memberForAgent?.(agent)?.memberId ?? agent.session.id
  }

  /**
   * The stop-tier reduction: one program-forced keep-recent reduction when a
   * turn ended without completing cleanly and the measured context is hot —
   * at or above the hint ratio — so the next attempt starts with headroom
   * instead of inheriting the context that killed the turn. A cold context
   * needs no reduction: a provider failure alone does not justify rewriting
   * the surface. Returns whether the surface changed.
   */
  async compactIfHot(agent: Agent, signal: AbortSignal): Promise<boolean> {
    if (this.disposed) return false
    const hintRatio = this.options.hintRatio(agent)
    if (!(hintRatio > 0) || hintRatio > 1) return false
    const limits = await this.options.routeLimits(agent)
    if (limits === undefined) return false
    if (limits.usageTokens < hintRatio * limits.contextWindow) return false
    return this.forceKeepRecentRequests(agent, signal)
  }

  /**
   * The keep-recent reduction shared by the truncation tier and the reactive
   * path: compact everything before the most recent `retainRequests` request
   * boundaries and keep those requests verbatim as the session's forward
   * content. Consecutive failures grow the compressed head — each failure
   * keeps one fewer request verbatim, floored at
   * {@link FORCED_COMPACTION_MIN_RETAIN_REQUESTS} — so a rejected reduction
   * retries with more context summarized instead of repeating the same span.
   * The turn-end truncation observation, the child preset, and the token-length
   * error diagnosis call this for an Agent without an explicit compression
   * model; the scoped engine then resolves the summarizer default (the
   * Agent's own routed model). Returns whether the surface changed.
   */
  async forceKeepRecentRequests(agent: Agent, signal: AbortSignal, retainRequests: number = FORCED_COMPACTION_RETAIN_REQUESTS): Promise<boolean> {
    if (this.disposed) return false
    // The reactive paths fire outside a pre-step, where nothing else closes a
    // stale lock: repair it here too so the reduction is not rejected as busy.
    this.repairCompactionLock(agent)
    const engine = this.options.compactionForAgent(agent)
    if (engine === undefined) return false
    const label = this.labelFor(agent)
    // The engine's automatic region path must be enclosed in an open turn; an
    // idle Agent's keep-recent reduction is armed for its next pre-step
    // instead, where it lands before that attempt's first model request.
    if (!this.openTurnExists(agent.session)) {
      this.armed.set(agent, retainRequests)
      this.options.log(`armed keep-recent compaction (last ${retainRequests} requests) for ${label}'s next step`)
      return false
    }
    const retain = this.escalatedRetain(agent, retainRequests)
    const generation = agent.session.surface.replaceGeneration
    try {
      const range = selectForcedCompactionRange(agent.session, retain)
      if (range === undefined) return false
      await engine.compactRegion(range.start, range.end, agent, signal)
      if (agent.session.surface.replaceGeneration > generation) {
        this.compactionFailures.delete(agent)
        this.options.log(`keep-recent compaction kept the last ${retain} requests for ${label}`)
        return true
      }
      this.noteCompactionFailure(agent)
      return false
    } catch (error) {
      this.noteCompactionFailure(agent)
      this.options.log(`keep-recent compaction failed for ${label}: ${error instanceof Error ? error.message : String(error)}`)
      return false
    }
  }

  /**
   * Close a stale compaction lock before any reduction is attempted: an
   * interrupted compaction — a process restart mid-summarization — leaves an
   * unmatched `compaction/start` that would reject every later compaction as
   * busy forever. The repair is log-only and idempotent per bracket, so it is
   * safe to call on every step.
   */
  private repairCompactionLock(agent: Agent): void {
    try {
      const repaired = repairStaleCompactionLock(agent.session)
      if (repaired !== undefined) {
        this.options.log(`recovered stale compaction lock for ${this.labelFor(agent)}: closed the interrupted bracket (turn ${String(repaired.turn)})`)
      }
    } catch (error) {
      this.options.log(`compaction lock recovery failed for ${this.labelFor(agent)}: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  /**
   * Whether the session's newest turn boundary left a turn open, mirroring the
   * engine's own entry-state inspection: the latest `turn/start` without its
   * `turn/end` is the open turn, and a session whose log ends at a `turn/end`
   * (or carries no turn events) is idle.
   */
  private openTurnExists(session: Session): boolean {
    const events = session.ownEvents()
    for (let i = events.length - 1; i >= 0; i--) {
      const type = events[i]?.type
      if (type === 'turn/start') return true
      if (type === 'turn/end') return false
    }
    return false
  }
}

/**
 * The inclusive surface span a forced reduction compacts: everything before the
 * most recent {@link retainRequests} conversation boundaries, so those requests
 * and everything after them stay verbatim. The span follows the engine's own
 * selection rules: a protected initial system message never joins the range,
 * and neither cut may split a step's tool-call/result pair. Injected context
 * messages never consume a retained request (see {@link isConversationBoundary});
 * they stay visible inside the kept region and are re-provided by their
 * producers when shadowed. Returns undefined when the surface is too small to
 * reduce (fewer than one request, or no room before the first kept request).
 */
function selectForcedCompactionRange(
  session: Session,
  retainRequests: number,
): { readonly start: SessionSeq; readonly end: SessionSeq } | undefined {
  const nodes = session.surface.nodes
  if (nodes.length === 0) return undefined
  const eventAt = (index: number) => {
    const seq = nodes[index]
    if (seq === undefined) return undefined
    return session.snapshotEvents(SessionLogOffset(seq), SessionLogOffset(seq + 1))[0]
  }
  // The engine protects the initial system message: the range starts at the
  // first non-system surface node (index 0 only when no system head exists).
  const firstIdx = eventAt(0)?.type === 'system/message' ? 1 : 0
  let kept = 0
  let boundaryIndex = nodes.length
  for (let i = nodes.length - 1; i >= firstIdx; i--) {
    if (isConversationBoundary(eventAt(i))) {
      kept += 1
      boundaryIndex = i
      if (kept >= retainRequests) break
    }
  }
  if (kept === 0 || boundaryIndex <= firstIdx) return undefined
  // Walk the kept region's start back to a balanced cut: the engine rejects a
  // range whose trailing cut would split a step's tool-call/result pair.
  while (boundaryIndex > firstIdx && !toolPairingBalancedBefore(session, nodes[boundaryIndex]!)) {
    boundaryIndex -= 1
  }
  if (boundaryIndex <= firstIdx) return undefined
  const start = nodes[firstIdx]
  const end = nodes[boundaryIndex - 1]
  if (start === undefined || end === undefined) return undefined
  return { start, end }
}

/**
 * Context forms whose messages their producers re-provide after compaction
 * (workspace instructions such as AGENTS.md, skill catalogs, memory blocks,
 * runtime snapshots, recalls): they are standing context, not conversation, so
 * they never consume one of the retained requests.
 */
const INJECTED_CONTEXT_FORMS = new Set(['instructions', 'catalog', 'snapshot', 'notice', 'recall'])

/**
 * Whether one surface event is a real conversation request boundary: a
 * `user/message` that is not program-injected standing context. Form-less
 * messages and `relay` — human turns and delegated work relays — are
 * conversations; the instruction-like forms are re-provided by their producers
 * and merely ride along inside the kept region.
 */
function isConversationBoundary(event: SessionEvent | undefined): boolean {
  if (event === undefined || event.type !== 'user/message') return false
  // The event data is a UserMessage whose source may predate the form
  // vocabulary — and test fakes omit the data entirely — so the form is read
  // defensively.
  const source = (event.data as { readonly source?: { readonly form?: string } } | undefined)?.source
  const form = source?.form
  return form === undefined || form === 'relay' || !INJECTED_CONTEXT_FORMS.has(form)
}

/**
 * Close a stale compaction lock. The engine holds a durable lock from
 * `compaction/start` until its `compaction/end`; an interrupted compaction —
 * a process restart mid-summarization — leaves the opening marker unmatched,
 * and every later compaction is then rejected as busy forever. Mirroring the
 * engine's own entry-state rule, a seed boundary newer than the opening marker
 * already re-parents it to an earlier lifecycle, so only an unmatched marker
 * with no newer seed is stale. The repair appends the matching log-only
 * `compaction/end`, which releases the lock without touching the surface.
 * @param session - session whose log carries the compaction bracket.
 * @returns the repaired bracket's owner, or undefined when nothing is stale.
 */
export function repairStaleCompactionLock(
  session: Session,
): { readonly compactionId: CompactionId; readonly turn: number | null } | undefined {
  const events = session.ownEvents()
  let newerSeedSeen = false
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const event = events[i]
    if (event === undefined) continue
    if (event.type === 'session/end-seed') {
      // A seed newer than any marker re-parents the lock already; keep
      // scanning only for the newest compaction marker.
      newerSeedSeen = true
      continue
    }
    if (event.type === 'compaction/start') {
      if (newerSeedSeen) return undefined
      const { compactionId, sourceCommandId, turn } = event.data
      session.append('compaction/end', {
        compactionId,
        ...(sourceCommandId === undefined ? {} : { sourceCommandId }),
        turn,
        error: 'recovered an interrupted compaction: the opening marker never closed',
      })
      return { compactionId, turn }
    }
    if (event.type === 'compaction/end') return undefined // the newest bracket closed cleanly
  }
  return undefined
}
