/**
 * Team-owned output-truncation escalation.
 *
 * The response guard heals a Member that stops by itself mid-work. This policy
 * covers the stop the provider forces instead: a turn that ends at the
 * per-request output-token cap (`turn/end` reason `max-tokens`). The Member's
 * reply is cut off and the partial answer stays in its Session; the guard's
 * bounded in-loop nudges may spend themselves re-running one oversized answer
 * that hits the cap again, and when they stand down the Member simply sits
 * stopped — the same call the Web UI offers the Human as "send continue".
 * Escalation therefore wakes the Workspace's designated leader
 * (`member.leader`) to decide what happens to the Member: order a chunked
 * restart, reassign the work, or leave it stopped for the Human.
 *
 * Bounded auto-continue runs ahead of that decision: while the Member still
 * holds unfinished work and the episode has attempts left, the Host posts the
 * same "send continue" call the Web UI offers the Human — in the Team
 * Assistant's voice, into the Member's own Channel — so the Member resumes in
 * smaller chunks without waiting for the leader. A designated Leader's own
 * truncation stays the Human's call and earns no auto-continue, exactly like
 * the self-escalation skip below.
 *
 * One episode per Member: the truncation stop delivers once to every
 * Workspace where an enabled leader other than the Member herself is
 * designated, then latches per (Member, Workspace) for
 * {@link TRUNCATION_ESCALATION_COOLDOWN_MS} — a Member that keeps truncating
 * inside one window is the same unresolved situation, not new information. A
 * clean completed stop closes the episode, so the next truncation escalates
 * fresh. A Member with no eligible leader anywhere logs once per episode
 * instead of spamming every stop.
 *
 * Episodes and latches are process-local, exactly like the watcher's
 * counters, and every notice is an ordinary ledger Message, so a crash around
 * a delivery replays as a normal ledger. Deliberate boundary: the activation
 * tail-scan never re-opens a truncated turn across a restart — the cap is
 * reached while the Host is watching, and a Member restored over old
 * truncated work stays quiet until it moves again.
 * @module @grantyuan/dsh-crew/truncation-escalation
 */

import type { AgentTeamMemberId } from './types.ts'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace'

/** A repeat escalation for the same (Member, Workspace) never fires inside this window. */
export const TRUNCATION_ESCALATION_COOLDOWN_MS = 10 * 60 * 1000

/**
 * Stable first-line marker of the escalation notice. It names the notice in a
 * Channel and follows the watcher's and liaison's marker convention.
 */
export const TRUNCATION_ESCALATION_MARKER = 'Output truncation check:'

/** Bounded auto-continue attempts one Member gets per episode before the matter returns to its leader. */
export const TRUNCATION_AUTO_CONTINUE_LIMIT = 2

/**
 * Stable first-line marker of the auto-continue nudge. It names the nudge in a
 * Channel and follows the watcher's and liaison's marker convention.
 */
export const TRUNCATION_AUTO_CONTINUE_MARKER = 'Auto-continue:'

/** The enabled designated leader one escalation addresses. */
export interface TruncationLeader {
  readonly memberId: AgentTeamMemberId
  readonly handle: string
}

export interface TruncationEscalationOptions {
  /** The Workspaces one Member participates in, at stop time. */
  readonly workspacesOf: (memberId: AgentTeamMemberId) => readonly WorkspaceId[]
  /** The enabled designated leader of one Workspace, or undefined. */
  readonly leaderOf: (workspaceId: WorkspaceId) => TruncationLeader | undefined
  /** The Member's handle for message bodies; undefined once the Member left the roster. */
  readonly handleOf: (memberId: AgentTeamMemberId) => string | undefined
  /** Post the escalation notice for one leader. A throw is logged; the latch still holds. */
  readonly notify: (input: { readonly memberId: AgentTeamMemberId, readonly memberHandle: string, readonly workspaceId: WorkspaceId, readonly leader: TruncationLeader, readonly autoContinueExhausted: boolean }) => Promise<void>
  /** Whether the Member still holds unfinished work: an active Claim on an open Task in an active Channel. */
  readonly hasUnfinishedWork: (memberId: AgentTeamMemberId) => boolean
  /** Post the bounded auto-continue nudge into the Member's own Channel. A throw is logged; the attempt still counts. */
  readonly continueMember: (input: { readonly memberId: AgentTeamMemberId, readonly memberHandle: string, readonly workspaceId: WorkspaceId, readonly attempt: number }) => Promise<void>
  /** Log one coordinator diagnostic. */
  readonly log: (message: string) => void
  readonly cooldownMs?: number
  /** Clock seam for the cooldown; tests drive it directly. */
  readonly now?: () => number
}

/**
 * The event-driven policy behind {@link truncationEscalationText}: called
 * from the Host's `turn/end` observation, it never runs a pass of its own.
 */
export class TruncationEscalator {
  private readonly latched = new Map<string, number>()
  private readonly missingLeaderLogged = new Set<AgentTeamMemberId>()
  /** Auto-continue attempts spent per Member inside the current episode. */
  private readonly autoContinues = new Map<AgentTeamMemberId, number>()
  /** The spent-attempts diagnostic fires once per Member episode, like the no-leader log. */
  private readonly autoContinueSpentLogged = new Set<AgentTeamMemberId>()
  private readonly cooldownMs: number
  private readonly now: () => number
  private disposed = false

  constructor(private readonly options: TruncationEscalationOptions) {
    this.cooldownMs = options.cooldownMs ?? TRUNCATION_ESCALATION_COOLDOWN_MS
    this.now = options.now ?? (() => Date.now())
  }

  /** Observe one output-token-cap stop: bounded auto-continue first, then escalate to the eligible leaders. */
  onTruncatedStop(memberId: AgentTeamMemberId): void {
    if (this.disposed) return
    const memberHandle = this.options.handleOf(memberId)
    if (memberHandle === undefined) {
      this.options.log(`truncation escalation: member '${memberId}' left the roster before it could be named`)
      return
    }
    const now = this.now()
    const workspaces = this.options.workspacesOf(memberId)
    // Bounded auto-continue runs ahead of the leader decision: the nudge is
    // the same "send continue" call the Web UI offers the Human, so the Host
    // makes it while the Member holds unfinished work and the episode has
    // attempts left. A designated Leader's own truncation stays the Human's
    // call and earns no auto-continue, exactly like the self-escalation skip.
    const isLeader = workspaces.some(workspaceId => this.options.leaderOf(workspaceId)?.memberId === memberId)
    const used = this.autoContinues.get(memberId) ?? 0
    const exhausted = !isLeader && used >= TRUNCATION_AUTO_CONTINUE_LIMIT
    if (exhausted) {
      if (!this.autoContinueSpentLogged.has(memberId)) {
        this.options.log(`truncation auto-continue: member '${memberHandle}' has spent all ${TRUNCATION_AUTO_CONTINUE_LIMIT} attempts this episode; the stop goes to its leader for a decision`)
        this.autoContinueSpentLogged.add(memberId)
      }
    } else if (!isLeader && this.options.hasUnfinishedWork(memberId)) {
      const continueWorkspace = workspaces[0]
      if (continueWorkspace !== undefined) {
        // The attempt counts before delivery: a Member whose nudge delivery
        // throws is still one spent attempt, and the next stop inside the
        // window must not hot-loop on failing sends.
        this.autoContinues.set(memberId, used + 1)
        void this.fireContinue(memberId, memberHandle, continueWorkspace, used + 1)
      }
    }
    let eligible = 0
    for (const workspaceId of workspaces) {
      const leader = this.options.leaderOf(workspaceId)
      // The designated Leader's own truncation earns no self-escalation: the
      // leader decides for others, and the leader's own recovery is the
      // Human's call, exactly like the liaison's rule for leader completions.
      if (leader === undefined || leader.memberId === memberId) continue
      eligible += 1
      const key = `${memberId}\u0000${workspaceId}`
      const at = this.latched.get(key)
      if (at !== undefined && now - at < this.cooldownMs) continue
      // Latch before delivery: a Member whose notice delivery throws is still
      // one unresolved situation, and the next stop inside the window must
      // not hot-loop on failing sends.
      this.latch(key, now)
      void this.fire(memberId, memberHandle, workspaceId, leader, exhausted)
    }
    if (eligible === 0 && !this.missingLeaderLogged.has(memberId)) {
      this.options.log(`truncation escalation: member '${memberHandle}' stopped at the output-token cap but no enabled Member other than itself is a designated leader in its Workspaces; nobody to escalate to`)
      this.missingLeaderLogged.add(memberId)
    }
  }

  /**
   * A Member leaving the roster retires its episode exactly like a clean stop:
   * the cooldown latches and the no-leader mark must not sit keyed by a dead
   * Member's id for the life of the process.
   */
  forgetMember(memberId: AgentTeamMemberId): void {
    this.onCleanStop(memberId)
  }

  /** A clean completed stop closes the Member's episode: the next truncation is a fresh event. */
  onCleanStop(memberId: AgentTeamMemberId): void {
    this.missingLeaderLogged.delete(memberId)
    this.autoContinues.delete(memberId)
    this.autoContinueSpentLogged.delete(memberId)
    const prefix = `${memberId}\u0000`
    for (const key of [...this.latched.keys()]) {
      if (key.startsWith(prefix)) this.latched.delete(key)
    }
  }

  dispose(): void {
    this.disposed = true
    this.latched.clear()
    this.missingLeaderLogged.clear()
    this.autoContinues.clear()
    this.autoContinueSpentLogged.clear()
  }

  private latch(key: string, now: number): void {
    this.latched.set(key, now)
  }

  /** Fire-and-forget a delivery: a throw is logged, never rethrown into the event listener. */
  private async fire(memberId: AgentTeamMemberId, memberHandle: string, workspaceId: WorkspaceId, leader: TruncationLeader, autoContinueExhausted: boolean): Promise<void> {
    try {
      await this.options.notify({ memberId, memberHandle, workspaceId, leader, autoContinueExhausted })
    } catch (error) {
      this.options.log(`truncation escalation for leader '${leader.handle}' about member '${memberHandle}' failed in workspace '${workspaceId}': ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  /** Fire-and-forget a continue delivery: a throw is logged, never rethrown into the event listener. */
  private async fireContinue(memberId: AgentTeamMemberId, memberHandle: string, workspaceId: WorkspaceId, attempt: number): Promise<void> {
    try {
      await this.options.continueMember({ memberId, memberHandle, workspaceId, attempt })
    } catch (error) {
      this.options.log(`truncation auto-continue for member '${memberHandle}' failed in workspace '${workspaceId}': ${error instanceof Error ? error.message : String(error)}`)
    }
  }
}

/**
 * The escalation notice: posted by the Host in the Team Assistant's voice into
 * the leader's Channel, it names the truncated Member and states the one
 * expectation — the leader decides what happens to it. The `@` mention
 * delivers through the ordinary Inbox path, waking the leader into a turn.
 */
export function truncationEscalationText(input: { readonly leaderHandle: string, readonly memberHandle: string, readonly autoContinueExhausted?: boolean }): string {
  const exhausted = input.autoContinueExhausted === true
    ? 'The bounded auto-continue attempts are already spent, so resuming the same way will only hit the cap again. '
    : ''
  return `@${input.leaderHandle} ${TRUNCATION_ESCALATION_MARKER} ${input.memberHandle} stopped at the output-token cap: its reply was truncated and the partial answer is preserved in its Session. As the designated Team leader the decision is yours — mention ${input.memberHandle} to have it resume the work in smaller chunks (write output into files or post it part by part so it does not hit the cap again), reassign its unfinished work to another Member, or leave it stopped for the Human. ${exhausted}Keep each Task's status current so the Human can follow progress.`
}

/**
 * The bounded auto-continue nudge: posted by the Host in the Team Assistant's
 * voice into the truncated Member's own Channel with the Member as the only
 * explicit recipient — the ordinary Inbox path wakes it into a turn where its
 * preserved partial answer and the nudge let it resume the work in smaller
 * chunks, the same call the Web UI offers the Human as "send continue".
 */
export function truncationAutoContinueText(input: { readonly memberHandle: string, readonly attempt: number }): string {
  return `@${input.memberHandle} ${TRUNCATION_AUTO_CONTINUE_MARKER} your previous reply hit the output-token cap and was cut off; the partial answer is preserved in your Session. Continue the unfinished work now, but produce the output in smaller chunks — write results into files or post them part by part — so the reply does not hit the cap again. (Auto-continue attempt ${input.attempt} of ${TRUNCATION_AUTO_CONTINUE_LIMIT}; once the attempts are spent the matter goes to the Team leader for a decision.)`
}
