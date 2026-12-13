/**
 * Team-owned subagent lifecycle tracking.
 *
 * The Harness delivers a subagent's settlement notice only to the direct parent
 * session that launched it, and only when the activation uses parent delivery.
 * That raw injection bypasses the Team ledger and Inbox, so the launching Member
 * has no durable record of how a subagent ended, and nothing recovers a
 * subagent that stopped abnormally.
 *
 * SubagentWatchMonitor observes the Harness 'subagent/start' and 'subagent/end'
 * lifecycle events and closes that gap:
 *
 * - Every run is tracked from start to end; activeRuns() exposes the live set.
 * - On every end — normal or abnormal — the launching Member (the root of the
 *   subagent tree) receives a settlement feedback notice in the Team Assistant
 *   voice. Normal vs abnormal is decided by whether the subagent reported back:
 *   stopReason 'completed' is the only normal ending; 'aborted', 'max-tokens',
 *   'error', 'refusal', or any future reason all count as abnormal.
 * - An abnormal ending additionally earns exactly one continue prompt that
 *   resumes the subagent's session so it can carry its task to completion. The
 *   continue is latched per run, so one exit never produces more than one resume.
 *
 * The monitor is event-driven and process-local: it never runs a pass of its
 * own, and durable facts stay in the Team ledger. Delivery failures are
 * contained and logged; they never starve other listeners.
 */

import type { AgentTeamMemberId } from './types.ts'

/**
 * Stable first-line marker of the settlement feedback notice. It names the
 * notice in a Channel and follows the watcher's and liaison's marker convention.
 */
export const SUBAGENT_SETTLEMENT_MARKER = 'Subagent settlement:'

/**
 * Stable first-line marker of the continue prompt that resumes an
 * abnormally-stopped subagent.
 */
export const SUBAGENT_CONTINUE_MARKER = 'Subagent continue:'

/** One tracked subagent run, as observed on 'subagent/start'. */
export interface SubagentWatchRun {
  readonly runId: string
  readonly provider: string
  /** The direct creator session of the run. */
  readonly parentSessionId: string
  /** The subagent's own session id. */
  readonly childSessionId: string
}

/** A run's ending, as observed on 'subagent/end'. */
export interface SubagentWatchEnd extends SubagentWatchRun {
  /**
   * The Harness stop reason. 'completed' is the only normal ending; every other
   * value — including future vocabulary extensions — counts as abnormal.
   */
  readonly stopReason: string
}

/** Input for the settlement feedback delivered to the launching Member. */
export interface SubagentSettlementInput {
  readonly memberId: AgentTeamMemberId
  readonly memberHandle: string
  readonly childName: string
  readonly run: SubagentWatchEnd
  readonly abnormal: boolean
  readonly continued: boolean
}

/** Input for the one-shot continue prompt that resumes an abnormal run. */
export interface SubagentContinueInput {
  readonly memberHandle: string
  readonly childName: string
  readonly run: SubagentWatchEnd
}

/** Host hooks the monitor calls; every fact is injected so it stays testable. */
export interface SubagentWatchOptions {
  /** The Member that owns the subagent tree from the run's direct creator. */
  readonly ownerOf: (run: SubagentWatchRun) => AgentTeamMemberId | undefined
  /** The Member's handle for message bodies; undefined once the Member left the roster. */
  readonly handleOf: (memberId: AgentTeamMemberId) => string | undefined
  /** Optional display name for the subagent; falls back to the child session id. */
  readonly nameOf?: (run: SubagentWatchRun) => string | undefined
  /** Post the settlement feedback to the launching Member. A throw is logged; the settle still counts. */
  readonly notify: (input: SubagentSettlementInput) => Promise<void>
  /** Resume the subagent with one continue prompt. A throw is logged; the settle still counts. */
  readonly continueRun: (input: SubagentContinueInput) => Promise<void>
  /** Log one coordinator diagnostic. */
  readonly log: (message: string) => void
}

/** Plain-language phrasing per Harness stop reason, mirroring the settlement summaries. */
function stopReasonPhrase(stopReason: string): string {
  switch (stopReason) {
    case 'completed':
      return 'finished its task'
    case 'aborted':
      return 'was stopped before it finished'
    case 'max-tokens':
      return 'ran out of output room before it finished'
    case 'error':
      return 'failed before it finished'
    case 'refusal':
      return 'declined the task'
    default:
      return `ended for an unexpected reason (${stopReason})`
  }
}

/**
 * The event-driven policy behind {@link subagentSettlementText}: called from the
 * Host's subagent lifecycle observation, it never runs a pass of its own.
 */
export class SubagentWatchMonitor {
  private readonly active = new Map<string, SubagentWatchRun>()
  private readonly settled = new Map<string, SubagentWatchEnd>()
  private disposed = false

  constructor(private readonly options: SubagentWatchOptions) {}

  /** Record a run that has started. */
  onSubagentStart(run: SubagentWatchRun): void {
    if (this.disposed) return
    this.active.set(run.runId, run)
  }

  /**
   * Settle a run that has ended: the launching Member is notified on every end,
   * and an abnormal ending additionally earns one continue resume.
   */
  onSubagentEnd(end: SubagentWatchEnd): void {
    if (this.disposed) return
    if (this.settled.has(end.runId)) return
    this.settled.set(end.runId, end)
    this.active.delete(end.runId)

    const ownerId = this.options.ownerOf(end)
    if (ownerId === undefined) {
      this.options.log(`subagent watch: run ${end.runId} ended but no team member owns its tree; settlement feedback skipped.`)
      return
    }
    const memberHandle = this.options.handleOf(ownerId)
    if (memberHandle === undefined) {
      this.options.log(`subagent watch: the member owning run ${end.runId} left the roster; settlement feedback skipped.`)
      return
    }

    const abnormal = end.stopReason !== 'completed'
    const childName = this.options.nameOf?.(end) ?? end.childSessionId
    void this.fireSettlement({ memberId: ownerId, memberHandle, childName, run: end, abnormal, continued: abnormal })
    if (abnormal) {
      void this.fireContinue({ memberHandle, childName, run: end })
    }
  }

  /** The runs currently tracked as active, in start order. */
  activeRuns(): readonly SubagentWatchRun[] {
    return [...this.active.values()]
  }

  /** Retire the runs of a disposed session without settling them. */
  forgetSession(sessionId: string): void {
    for (const map of [this.active, this.settled] as const) {
      for (const [runId, recorded] of map) {
        if (recorded.parentSessionId === sessionId || recorded.childSessionId === sessionId) {
          map.delete(runId)
        }
      }
    }
  }

  dispose(): void {
    this.disposed = true
    this.active.clear()
    this.settled.clear()
  }

  private async fireSettlement(input: SubagentSettlementInput): Promise<void> {
    try {
      await this.options.notify(input)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      this.options.log(`subagent watch: settlement feedback for '${input.memberHandle}' failed: ${message}`)
    }
  }

  private async fireContinue(input: SubagentContinueInput): Promise<void> {
    try {
      await this.options.continueRun(input)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      this.options.log(`subagent watch: continue prompt for run ${input.run.runId} failed: ${message}`)
    }
  }
}

/** The settlement feedback notice posted to the launching Member's Channel. */
export function subagentSettlementText(input: {
  readonly memberHandle: string
  readonly childName: string
  readonly stopReason: string
  readonly abnormal: boolean
  readonly continued: boolean
}): string {
  const phrase = stopReasonPhrase(input.stopReason)
  if (!input.abnormal) {
    return `@${input.memberHandle} ${SUBAGENT_SETTLEMENT_MARKER} the subagent you launched (${input.childName}) ${phrase}. Its result is reported back to you; no action is needed unless you want to follow up or verify the result.`
  }
  const recovery = input.continued
    ? ' A single continue prompt has been sent to resume its work.'
    : ''
  return `@${input.memberHandle} ${SUBAGENT_SETTLEMENT_MARKER} the subagent you launched (${input.childName}) ended abnormally — it ${phrase}.${recovery} When it reports back, check the result and re-dispatch or adjust the task if it did not recover.`
}

/** The continue prompt that resumes an abnormally-stopped subagent's session. */
export function subagentContinuePromptText(input: { readonly stopReason: string }): string {
  return `${SUBAGENT_CONTINUE_MARKER} your previous run stopped before the task was complete (stop reason: ${input.stopReason}). Resume from where you stopped, finish the remaining work, and report the result back to the launching agent when done.`
}
