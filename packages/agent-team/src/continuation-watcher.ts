/**
 * Team-owned idle continuation policy.
 *
 * The supervisor repairs broken Members; this policy covers the opposite
 * failure: every Agent healthy and stopped normally, yet work may still be
 * unfinished outside the Task list. Left alone, a Team can idle forever
 * because the last turn ended without anyone checking the remaining loose
 * ends. Every pass reads the same facts, and only their combination commits:
 *
 * - every enabled Agent reads `available` presence — stopped normally, not
 *   working, not erroring, not unavailable (the supervisor's territory);
 * - no background job, subagent, or scheduled task is still running;
 * - that shape has held without any ledger write for
 *   {@link CONTINUATION_QUIET_MS} — a hold that rides out the normal gaps
 *   between turns, a Human actively reading, and a leader mid-handoff.
 *
 * When it commits, the Host posts one idle check-in into the designated
 * leader's Channel (`member.leader`). The check-in does not enumerate Tasks:
 * it asks the leader to look for unfinished Tasks, cards, and unanswered or
 * unhandled messages in memory, history notes, the taskboard, and the task
 * list, and to review and record the episode. The mention delivers through the
 * ordinary Inbox path, so the leader wakes into a normal turn — exactly like
 * being mentioned by a teammate.
 *
 * Every Workspace keeps its own independent quiet hold, so one Workspace's
 * working Agent or ledger writes never stall or reset another's reminder.
 * Latches keep a delivered check-in quiet until something meaningful changes —
 * an Agent works again, or the check-in has sat unheard past
 * {@link CONTINUATION_REARM_MS}, when time alone re-arms it for the next quiet
 * period. A leader that has verified everything and been told to stand down
 * calls the `no_more_remind` tool, which suppresses this Workspace's reminders
 * for the process lifetime. A Workspace with no designated leader logs once per
 * episode instead of spamming every pass.
 *
 * Counters are process-local by design, exactly like the supervisor's: the
 * check-in itself is an ordinary ledger operation, so a crash around it
 * replays as a normal ledger and never as a half-faked Team fact.
 * @module @grantyuan/dsh-crew/continuation-watcher
 */

import type { AgentTeamMemberId } from './types.ts'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace'

/** How long one continuation pass runs once the Host has restored its Members. */
export const CONTINUATION_INTERVAL_MS = 60 * 1000

/**
 * How long the all-idle, no-ledger-writes shape must hold before one check-in
 * commits. Long enough that a leader finishing a turn, a Human reading, or a
 * handoff in flight resets the hold instead of racing it.
 */
export const CONTINUATION_QUIET_MS = 2 * 60 * 1000

/**
 * Time-based check-in re-arm: how long a delivered check-in stays latched even
 * though the leader never worked. Time alone re-arms past this window, so a
 * leader that ignores its reminder is reminded again instead of the watcher
 * going permanently quiet. The leader ends this loop explicitly with
 * `no_more_remind`.
 */
export const CONTINUATION_REARM_MS = 10 * 60 * 1000

/** One open Task as the completion liaison names it (the idle check-in itself no longer lists Tasks). */
export interface ContinuationTask {
  readonly workspaceId: WorkspaceId
  readonly taskRef: string
  readonly taskNumber: number
  readonly status: string
  readonly subject: string
}

/** The designated leader one check-in addresses. */
export interface ContinuationLeader {
  readonly memberId: AgentTeamMemberId
  readonly handle: string
}

export interface ContinuationWatcherOptions {
  /** Every enabled Agent Member: the watch list. Kept for back-compat; the per-Workspace runs prefer {@link membersInWorkspace}. */
  readonly watchList: () => readonly AgentTeamMemberId[]
  /** Current presence of one watched Member. */
  readonly presenceOf: (memberId: AgentTeamMemberId) => 'available' | 'working' | 'error' | 'unavailable'
  /** Every Workspace that currently has enabled Members, at pass time. */
  readonly workspaces: () => readonly WorkspaceId[]
  /** The enabled designated leader of one Workspace, or undefined. */
  readonly leaderOf: (workspaceId: WorkspaceId) => ContinuationLeader | undefined
  /** The durable ledger position; any commit resets the quiet hold (global). */
  readonly ledgerPosition: () => number
  /** Whether any background job, subagent, or scheduled task is still running for one Workspace. */
  readonly hasLiveWork?: (workspaceId: WorkspaceId) => boolean | Promise<boolean>
  /** Deliver one check-in; a throw is logged and retried on a later episode. */
  readonly notify: (input: { readonly workspaceId: WorkspaceId; readonly leader: ContinuationLeader }) => Promise<void>
  /** Log one coordinator diagnostic. */
  readonly log: (message: string) => void
  readonly intervalMs?: number
  readonly quietMs?: number
  /** The enabled Members of one Workspace; defaults to {@link watchList}. */
  readonly membersInWorkspace?: (workspaceId: WorkspaceId) => readonly AgentTeamMemberId[]
  /** Committed-operation count of one Workspace; defaults to {@link ledgerPosition}. */
  readonly positionInWorkspace?: (workspaceId: WorkspaceId) => number
  /** Time-based check-in re-arm window; defaults to {@link CONTINUATION_REARM_MS}. */
  readonly rearmMs?: number
}

interface WorkspaceState {
  /** When this Workspace's current all-idle stretch began; undefined while any Member works, errors, or is unavailable. */
  idleSince: number | undefined
  /** A check-in committed for this episode; a working Agent or {@link CONTINUATION_REARM_MS} of silence re-arms it. */
  nudged: boolean
  /** When the last check-in landed; time-based re-arm measures back from here. */
  nudgedAt: number | undefined
  /** Missing-leader diagnostics are logged once per episode, not every pass. */
  missingLeaderLogged: boolean
  /** This Workspace's durable position as of the last pass; only its own writes restart the hold. */
  lastLedgerPosition: number
}

export class TaskContinuationWatcher {
  private readonly intervalMs: number
  private readonly quietMs: number
  private readonly rearmMs: number
  private timer: ReturnType<typeof setInterval> | undefined
  private passRunning = false
  private disposed = false
  /** Per-Workspace, independent idle/armed state, so one Workspace's activity never stalls another's reminder. */
  private readonly states = new Map<WorkspaceId, WorkspaceState>()
  /** Workspaces whose leader ended the reminder loop with `no_more_remind`. */
  private readonly suppressed = new Set<WorkspaceId>()

  constructor(private readonly options: ContinuationWatcherOptions) {
    this.intervalMs = options.intervalMs ?? CONTINUATION_INTERVAL_MS
    this.quietMs = options.quietMs ?? CONTINUATION_QUIET_MS
    this.rearmMs = options.rearmMs ?? CONTINUATION_REARM_MS
  }

  /** Begin the periodic pass; called once the Host has restored every Member. */
  start(): void {
    if (this.disposed || this.timer !== undefined) return
    this.timer = setInterval(() => { void this.runPass() }, this.intervalMs)
    this.timer.unref?.()
  }

  dispose(): void {
    this.disposed = true
    if (this.timer !== undefined) clearInterval(this.timer)
    this.timer = undefined
  }

  /**
   * Stop check-ins for one Workspace for this process's lifetime. The leader
   * calls this after verifying the Team has nothing left, or when the Human
   * told it to stand down; ordinary direct messages still wake Members.
   */
  suppress(workspaceId: WorkspaceId): void {
    this.suppressed.add(workspaceId)
    this.states.delete(workspaceId)
  }

  /** The enabled Members of one Workspace, defaulting to the global watch list. */
  private membersIn(workspaceId: WorkspaceId): readonly AgentTeamMemberId[] {
    return this.options.membersInWorkspace !== undefined
      ? this.options.membersInWorkspace(workspaceId)
      : this.options.watchList()
  }

  /** The committed-operation position of one Workspace, defaulting to the global position. */
  private positionIn(workspaceId: WorkspaceId): number {
    return this.options.positionInWorkspace !== undefined
      ? this.options.positionInWorkspace(workspaceId)
      : this.options.ledgerPosition()
  }

  /**
   * One continuation pass. Overlapping passes are skipped rather than queued,
   * exactly like the supervision pass: the deliver step is serialized on the
   * Host's send path anyway.
   */
  async runPass(now = Date.now()): Promise<void> {
    if (this.disposed || this.passRunning) return
    this.passRunning = true
    try {
      const workspaces = this.options.workspaces()
      const known = new Set(workspaces)
      // Forget progress for Workspaces that no longer have enabled Members.
      for (const workspaceId of [...this.states.keys()]) {
        if (!known.has(workspaceId)) this.states.delete(workspaceId)
      }
      for (const workspaceId of workspaces) {
        if (this.suppressed.has(workspaceId)) continue
        await this.passForWorkspace(now, workspaceId)
      }
    } finally {
      this.passRunning = false
    }
  }

  private async passForWorkspace(now: number, workspaceId: WorkspaceId): Promise<void> {
    let state = this.states.get(workspaceId)
    if (state === undefined) {
      state = { idleSince: undefined, nudged: false, nudgedAt: undefined, missingLeaderLogged: false, lastLedgerPosition: -1 }
      this.states.set(workspaceId, state)
    }
    const members = this.membersIn(workspaceId)
    const liveWork = await this.options.hasLiveWork?.(workspaceId) ?? false
    // Background work makes the Team effectively busy: it is the reason the
    // reminder must wait, even though every Agent Session reads `available`.
    const working = liveWork || members.some(memberId => this.options.presenceOf(memberId) === 'working')
    const position = this.positionIn(workspaceId)
    // Re-arm on meaningful change: an Agent actually working again, or a
    // check-in that has sat unheard for {@link rearmMs} — time re-arms so a
    // leader that stays stopped is still reminded, just not every quiet period
    // in a row. `no_more_remind` suppresses the Workspace entirely instead.
    if (working || (state.nudged && state.nudgedAt !== undefined && now - state.nudgedAt > this.rearmMs)) {
      state.nudged = false
      state.nudgedAt = undefined
    }
    // The per-Workspace quiet hold (re)starts when that Workspace's own all-idle
    // stretch begins and restarts only on that Workspace's own commits — activity
    // in unrelated Workspaces must never stall or restretch it.
    const allIdle = members.length > 0 && !liveWork && members.every(memberId => this.options.presenceOf(memberId) === 'available')
    if (!allIdle) {
      state.idleSince = undefined
      state.missingLeaderLogged = false
    } else if (state.idleSince === undefined || position !== state.lastLedgerPosition) {
      state.idleSince = now
      state.missingLeaderLogged = false
    }
    state.lastLedgerPosition = position

    const leader = this.options.leaderOf(workspaceId)
    let fired = false
    if (allIdle && state.idleSince !== undefined && !state.nudged && now - state.idleSince >= this.quietMs) {
      if (leader === undefined) {
        if (!state.missingLeaderLogged) {
          this.options.log(`continuation watcher: workspace '${workspaceId}' is idle but no enabled Member is designated leader; nobody to nudge`)
          state.missingLeaderLogged = true
        }
      } else {
        try {
          await this.options.notify({ workspaceId, leader })
          fired = true
          state.nudged = true
          state.nudgedAt = now
        } catch (error) {
          this.options.log(`continuation nudge for leader '${leader.handle}' failed in workspace '${workspaceId}': ${error instanceof Error ? error.message : String(error)}`)
        }
      }
    }
    if (!fired) this.logHoldReason(now, workspaceId, members, allIdle, liveWork, state)
  }

  /** One compact diagnostic line per non-firing pass, so host logs show which condition blocks a reminder. */
  private logHoldReason(now: number, workspaceId: WorkspaceId, members: readonly AgentTeamMemberId[], allIdle: boolean, liveWork: boolean, state: WorkspaceState): void {
    const available = members.reduce((count, memberId) => this.options.presenceOf(memberId) === 'available' ? count + 1 : count, 0)
    const holdRemainingMs = allIdle && state.idleSince !== undefined
      ? Math.max(0, this.quietMs - (now - state.idleSince))
      : undefined
    this.options.log(
      `continuation watcher diagnostics: workspace '${workspaceId}' members=${members.length} available=${available} all-idle=${allIdle}` +
      ` live-work=${liveWork} holdRemainingMs=${holdRemainingMs ?? '-'} nudged=${state.nudged}`,
    )
  }
}

/**
 * The stable first line of every idle check-in, carried verbatim into the
 * posted Message. The Inbox notification projection matches it to recognize
 * check-ins whose newer delivery has superseded them, so the generator and
 * that matcher share one definition.
 */
export const CONTINUATION_NUDGE_MARKER = 'Idle check-in: every Agent is stopped and no background job, subagent, or scheduled task is running.'

/**
 * The idle check-in: posted by the Host in the Team Assistant's voice into the
 * leader's Channel, it names the leader and states the one expectation — check
 * the remaining loose ends, do not keep changing the repository, and end the
 * reminder loop explicitly once everything is verified. The `@` mention is
 * what delivers the Message and wakes the leader.
 */
export function continuationNudgeText(input: {
  readonly leaderHandle: string
}): string {
  return [
    `@${input.leaderHandle} ${CONTINUATION_NUDGE_MARKER}`,
    'Before standing down, check for unfinished work in memory, history notes, the taskboard, and the task list: open Tasks and cards, plus unanswered or unhandled messages and questions from Members, the Human, or external agents.',
    'Do not update or sync documentation or code during this check. Also review events and accidents, and record or summarize the positive and negative findings worth keeping.',
    'If everything is done, or the Human told you to stop, call no_more_remind to end these reminders.',
  ].join('\n')
}
