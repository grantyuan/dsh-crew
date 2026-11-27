/**
 * Team-owned time-interval stop-run scheduling.
 *
 * A Member may carry a `stopSchedule`: an ordered list of `HH:MM` windows in
 * the fixed Team coordination zone (UTC+8) during which the Member must not
 * run — each effective on the days its recurrence matches (absent = every
 * day). This module owns the arithmetic — which window covers the current
 * instant, which boundaries sit inside the notice horizon, and which
 * boundary has just crossed — and the notice texts. The schedule and the
 * Member's stopState are durable facts; this coordinator only derives due
 * lifecycle actions from them. The Host commits graceful stop at T-30 and
 * asks for wrap-up, finalizes it at turn/end, forces it on the first pass at
 * or after the inclusive window start, and continues only schedule-created
 * vacation after the window ends.
 *
 * The monitor is a plain interval pass in the supervisor/watcher family,
 * mirroring the model-schedule monitor: each pass re-derives the boundary
 * picture from the schedule, so the boundary needs no armed timer — a Host
 * that was down across a start converges on the next pass while the window
 * stands. Ordinary resume notices retain their freshness bound; durable
 * schedule-owned stopState also converges from its request time after
 * arbitrary downtime. Lifecycle hooks are deliberately called again after a
 * restart: their durable request ids and stopState make them idempotent. Only
 * reminder delivery uses a process-local latch, so a restart may repeat a
 * reminder but never repeats a lifecycle fact.
 * @module @grantyuan/dsh-crew/stop-schedule
 */

import type {
  AgentTeamAgentMember,
  AgentTeamMemberStopSchedule,
  AgentTeamMemberStopWindow,
} from './types.ts'
import {
  MINUTES_PER_DAY,
  MS_PER_MINUTE,
  describeRecurrence,
  teamAbsoluteMinute,
  windowCoversAt,
  windowOccurrencesAround,
} from './schedule-recurrence.ts'

/** How often the monitor re-derives the boundary picture; matches the watch/liaison cadence. */
export const STOP_SCHEDULE_PASS_INTERVAL_MS = 30 * 1000

/** How far ahead a window start earns its wrap-up heads-up. */
export const STOP_SCHEDULE_NOTICE_AHEAD_MS = 30 * 60 * 1000

/**
 * How long after a window end an ordinary resume notice still converges. Past
 * this the crossing is history, not an event: a wrap window's previous-day end
 * would otherwise sit eligible through every covered minute and greet a
 * newly enabled window with a stale "you may start again". Durable
 * schedule-owned stopState uses its request time as an additional anchor.
 */
export const STOP_SCHEDULE_RESUME_STALE_MS = 60 * 60 * 1000

/** What one boundary means: the window begins (stop) or ends (resume). */
export type StopScheduleBoundaryKind = 'stop' | 'resume'

/** One boundary of one stop window occurrence, resolved to an epoch instant. */
export interface StopScheduleBoundary {
  /** The epoch instant the boundary sits on (aligned to the Team-zone minute). */
  readonly atMs: number
  /** Absolute Team-zone minute of the boundary — the once-per-boundary latch key part. */
  readonly absoluteMinute: number
  readonly kind: StopScheduleBoundaryKind
  /** The window the boundary belongs to (the notice names its bounds and recurrence). */
  readonly window: AgentTeamMemberStopWindow
}

/**
 * Window starts inside `(now, now + horizonMs]` — the moments a running
 * Member must be told (half an hour ahead) to wrap up. Window ends earn no
 * heads-up: the resume notice belongs AFTER the window, never before.
 * Starts come from the candidate-day occurrence spread, so only a matched
 * start day offers its boundary. Deduplicated by absolute minute:
 * overlapping windows starting together earn one heads-up, naming the first
 * window's bounds.
 */
export function upcomingStopBoundaries(schedule: AgentTeamMemberStopSchedule, nowMs: number, horizonMs = STOP_SCHEDULE_NOTICE_AHEAD_MS): readonly StopScheduleBoundary[] {
  if (!schedule.enabled) return []
  const nowMinute = teamAbsoluteMinute(nowMs)
  const byMinute = new Map<number, StopScheduleBoundary>()
  for (const window of schedule.windows) {
    for (const occurrence of windowOccurrencesAround(window, nowMs)) {
      // Occurrence edges are exact Team-zone minute instants, so their
      // absolute Team-zone minute is a whole number, and the distance to now
      // is whole minutes on the same grid the latch keys use.
      const absoluteMinute = teamAbsoluteMinute(occurrence.startMs)
      const delta = absoluteMinute - nowMinute
      // delta <= 0: the window is already running or the start is gone — the
      // pass itself enforces the window from its start, so a heads-up now
      // would be a note after the fact.
      if (delta <= 0 || delta * MS_PER_MINUTE > horizonMs) continue
      if (!byMinute.has(absoluteMinute)) byMinute.set(absoluteMinute, { atMs: occurrence.startMs, absoluteMinute, kind: 'stop', window })
    }
  }
  return [...byMinute.values()].sort((a, b) => a.absoluteMinute - b.absoluteMinute)
}

/**
 * Occurrences whose graceful-stop lead or active window has arrived: from
 * thirty minutes before the start through the exclusive end. A Host that
 * restarts anywhere inside that span converges — before the start it asks
 * for wrap-up, from the start on it forces. An occurrence that already ended
 * owes nothing: the window is over, so stopping now would only cut into
 * running hours.
 */
export function dueStopBoundaries(schedule: AgentTeamMemberStopSchedule, nowMs: number, noticeAheadMs = STOP_SCHEDULE_NOTICE_AHEAD_MS): readonly StopScheduleBoundary[] {
  if (!schedule.enabled) return []
  const byMinute = new Map<number, StopScheduleBoundary>()
  for (const window of schedule.windows) {
    for (const occurrence of windowOccurrencesAround(window, nowMs)) {
      if (nowMs < occurrence.startMs - noticeAheadMs || nowMs >= occurrence.endMs) continue
      const absoluteMinute = teamAbsoluteMinute(occurrence.startMs)
      if (!byMinute.has(absoluteMinute)) byMinute.set(absoluteMinute, { atMs: occurrence.startMs, absoluteMinute, kind: 'stop', window })
    }
  }
  return [...byMinute.values()].sort((a, b) => a.absoluteMinute - b.absoluteMinute)
}

/**
 * The most recent crossing of every window boundary, resolved on the
 * candidate-day occurrence spread. A stop boundary is the start of the
 * occurrence that still covers the current minute (inside the window, the
 * stop expectation stands; start inclusive, so the start minute itself
 * counts); a resume boundary is the end of an occurrence that has just
 * ended — within {@link STOP_SCHEDULE_RESUME_STALE_MS} — while the window
 * no longer covers the moment through any occurrence. A schedule-owned
 * stopState may additionally supply its request time: an occurrence ending
 * at or after that time can converge the durable state after arbitrary
 * downtime. Deduplicated by absolute minute and kind: overlapping windows
 * crossing together earn one notice.
 */
export function crossedStopBoundaries(schedule: AgentTeamMemberStopSchedule, nowMs: number, scheduleRequestedAtMs?: number): readonly StopScheduleBoundary[] {
  if (!schedule.enabled) return []
  const nowMinute = teamAbsoluteMinute(nowMs)
  const hasScheduleAnchor = scheduleRequestedAtMs !== undefined && Number.isFinite(scheduleRequestedAtMs)
  const byKey = new Map<string, StopScheduleBoundary>()
  for (const window of schedule.windows) {
    const covering = windowCoversAt(window, nowMs)
    const occurrences = [
      ...windowOccurrencesAround(window, nowMs),
      ...(hasScheduleAnchor ? windowOccurrencesAround(window, scheduleRequestedAtMs) : []),
    ]
    for (const occurrence of occurrences) {
      // The covering occurrence's start is the crossed stop edge — including
      // the start minute itself, where the edge is exact now (start inclusive).
      if (nowMs >= occurrence.startMs && nowMs < occurrence.endMs) {
        const boundary: StopScheduleBoundary = { atMs: occurrence.startMs, absoluteMinute: teamAbsoluteMinute(occurrence.startMs), kind: 'stop', window }
        const key = `${boundary.absoluteMinute}\u0000stop`
        if (!byKey.has(key)) byKey.set(key, boundary)
        continue
      }
      // An end just past, with the window no longer covering, is the resume
      // crossing — including the end minute itself, where the edge is exact
      // now (end exclusive).
      const delta = nowMinute - teamAbsoluteMinute(occurrence.endMs)
      const scheduleMayResume = hasScheduleAnchor && occurrence.endMs >= scheduleRequestedAtMs
      if (!covering && delta >= 0 && (delta * MS_PER_MINUTE <= STOP_SCHEDULE_RESUME_STALE_MS || scheduleMayResume)) {
        const boundary: StopScheduleBoundary = { atMs: occurrence.endMs, absoluteMinute: teamAbsoluteMinute(occurrence.endMs), kind: 'resume', window }
        const key = `${boundary.absoluteMinute}\u0000resume`
        if (!byKey.has(key)) byKey.set(key, boundary)
      }
    }
  }
  return [...byKey.values()].sort((a, b) => a.absoluteMinute - b.absoluteMinute)
}

/**
 * The recurrence phrase inside the window parenthetical, e.g.
 * `(22:00–06:00 Team time, on workdays)`. A plain daily window phrases as
 * nothing, so pre-recurrence notices render byte-identically to before.
 */
function windowRecurrenceSuffix(window: AgentTeamMemberStopWindow): string {
  const phrase = describeRecurrence(window.recurrence)
  return phrase === '' ? '' : `, ${phrase}`
}

/**
 * The wrap-up notice, delivered as far ahead of the window as the pass that
 * first sees it: posted in the Team Assistant's voice with the Member as the
 * only explicit recipient, it names the window, its recurrence, and the
 * moment, states the lead this Member actually has (a Host that starts inside
 * the horizon owes less than thirty minutes), and warns that the window start
 * is a hard deadline. It carries the full wrap-up contract — finish or park
 * the work, write the handover document, report progress and wrap-up status
 * to the Manager before finishing, and state the stop interval.
 */
export function stopScheduleWrapUpNoticeText(input: {
  readonly memberHandle: string
  readonly whenText: string
  readonly window: AgentTeamMemberStopWindow
  /** Whole minutes until the window starts. */
  readonly leadMinutes: number
}): string {
  const lines = [
    `@${input.memberHandle} Stop-run notice: your stop-run window (${input.window.start}–${input.window.end} Team time${windowRecurrenceSuffix(input.window)}) starts at ${input.whenText} — in ${input.leadMinutes} ${input.leadMinutes === 1 ? 'minute' : 'minutes'} you must stop running. If this turn is still running when the window starts, the Host stops it for you, so treat that moment as a hard deadline.`,
    `Before you stop: finish or safely park the work you are mid-way through (background jobs included); write a handover document into your private memory (current state, next steps, open risks, where everything lives); and before you finish, report your progress and wrap-up status to the Manager (your Team's designated leader), stating that you will be stopped from ${input.window.start} to ${input.window.end}.`,
  ]
  return lines.join('\n')
}

/**
 * The resume notice: the window has ended — the Member may start again, and
 * its first move is to ask the Manager how to carry out the follow-up work.
 */
export function stopScheduleResumeNoticeText(input: {
  readonly memberHandle: string
  readonly window: AgentTeamMemberStopWindow
}): string {
  const lines = [
    `@${input.memberHandle} Stop window ended: your stop-run window (${input.window.start}–${input.window.end} Team time${windowRecurrenceSuffix(input.window)}) has ended — you may start again.`,
    'Before resuming work, ask the Manager how to carry out the follow-up work: they hold your wrap-up report and the Team\'s current priorities.',
  ]
  return lines.join('\n')
}

/** Options wiring one monitor onto its Host. */
export interface StopScheduleMonitorOptions {
  /** Every stored Member (any state); the pass narrows to enabled non-external Agent Members. */
  readonly members: () => readonly AgentTeamAgentMember[]
  /** Whether the Member's Session is live (idle or mid-turn) — only a live Session earns the wrap-up notice. */
  readonly isRunning: (member: AgentTeamAgentMember) => boolean
  /** Commit schedule-created graceful stop; the Host makes this idempotent from durable state. */
  readonly startStop: (member: AgentTeamAgentMember, boundary: StopScheduleBoundary) => Promise<void>
  /** Enforce the inclusive window start and return whether this occurrence still owes an escalation notice. */
  readonly forceStop: (member: AgentTeamAgentMember, boundary: StopScheduleBoundary) => Promise<boolean>
  /** Deliver the unfinished-Task/reassignment escalation; the Host deduplicates its durable request. */
  readonly escalate: (member: AgentTeamAgentMember, boundary: StopScheduleBoundary) => Promise<void>
  /** Clear schedule-created vacation only; the Host leaves Human-created stopState intact. */
  readonly resume: (member: AgentTeamAgentMember, boundary: StopScheduleBoundary) => Promise<void>
  /** Deliver one notice in the Team Assistant's voice; a throw retries the same boundary next pass. */
  readonly notify: (member: AgentTeamAgentMember, body: string) => Promise<void>
  /** Renders one boundary instant for the wrap-up notice; defaults to the ISO instant. */
  readonly formatWhen?: (atMs: number) => string
  /** Log one coordinator diagnostic. */
  readonly log: (message: string) => void
  readonly intervalMs?: number
  readonly noticeAheadMs?: number
}

export class StopScheduleMonitor {
  private readonly intervalMs: number
  private readonly noticeAheadMs: number
  private readonly formatWhen: (atMs: number) => string
  private timer: ReturnType<typeof setInterval> | undefined
  private passRunning = false
  private disposed = false
  /** Delivered notices, keyed Member + kind + absolute boundary minute; pruned past one day and a half-day. */
  private readonly delivered = new Map<string, number>()

  constructor(private readonly options: StopScheduleMonitorOptions) {
    this.intervalMs = options.intervalMs ?? STOP_SCHEDULE_PASS_INTERVAL_MS
    this.noticeAheadMs = options.noticeAheadMs ?? STOP_SCHEDULE_NOTICE_AHEAD_MS
    this.formatWhen = options.formatWhen ?? (atMs => new Date(atMs).toISOString())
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

  private async deliver(member: AgentTeamAgentMember, key: string, boundary: StopScheduleBoundary, body: string): Promise<void> {
    try {
      await this.options.notify(member, body)
      this.delivered.set(key, boundary.absoluteMinute)
    } catch (error) {
      this.options.log(`stop schedule notice for member '${member.handle}' failed: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  private currentMember(memberId: AgentTeamAgentMember['memberId']): AgentTeamAgentMember | undefined {
    return this.options.members().find(member => member.memberId === memberId)
  }

  private async lifecycle(action: () => Promise<unknown>, description: string): Promise<void> {
    try { await action() } catch (error) {
      this.options.log(`stop schedule ${description} failed: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  /**
   * One schedule pass. Overlapping passes are skipped rather than queued.
   * Lifecycle hooks run before their notices and are safe to retry: durable
   * stopState/request ids, not the reminder latch, provide convergence.
   */
  async runPass(now = Date.now()): Promise<void> {
    if (this.disposed || this.passRunning) return
    this.passRunning = true
    try {
      for (const member of this.options.members()) {
        if (member.state !== 'enabled' || member.external === true) continue
        const schedule = member.stopSchedule
        if (schedule === undefined || !schedule.enabled) continue
        let forcedThisPass = false
        const dueBoundaries = dueStopBoundaries(schedule, now, this.noticeAheadMs)
        for (const boundary of dueBoundaries) {
          await this.lifecycle(() => this.options.startStop(member, boundary), `graceful stop for member '${member.handle}'`)
          // Before the start the pass only asks for wrap-up. From the start on
          // it enforces: a Host that arrives inside the window still commits
          // the durable stop first and forces on this same pass.
          if (now >= boundary.atMs) {
            if (forcedThisPass) continue
            forcedThisPass = await this.lifecycleForce(member, boundary)
            if (forcedThisPass) await this.lifecycle(() => this.options.escalate(member, boundary), `escalation for member '${member.handle}'`)
            continue
          }
          const current = this.currentMember(member.memberId) ?? member
          const scheduleMayNotice = current.stopState === undefined || current.stopState.requestedBy === 'schedule'
          const wrapKey = `${member.memberId}\u0000wrap\u0000${boundary.absoluteMinute}`
          if (scheduleMayNotice && this.options.isRunning(current) && !this.delivered.has(wrapKey)) {
            await this.deliver(current, wrapKey, boundary, stopScheduleWrapUpNoticeText({
              memberHandle: current.handle,
              whenText: this.formatWhen(boundary.atMs),
              window: boundary.window,
              leadMinutes: Math.max(1, Math.round((boundary.atMs - now) / MS_PER_MINUTE)),
            }))
          }
        }
        // A crossing from one overlapping window must not reopen a Member
        // while any other occurrence still covers this instant.
        if (schedule.windows.some(window => windowCoversAt(window, now))) continue
        const current = this.currentMember(member.memberId) ?? member
        const stopRequestedAtMs = current.stopState === undefined ? undefined : Date.parse(current.stopState.requestedAt)
        // If the Host was down from a wrap-up request until after the window
        // ended, there is no active occurrence left to force in this pass. The
        // durable episode still owes its deadline enforcement before resume.
        const missedForceBoundary = current.stopState?.phase === 'stopping'
          && stopRequestedAtMs !== undefined && Number.isFinite(stopRequestedAtMs)
          && !dueBoundaries.some(boundary => boundary.atMs > now)
          ? dueStopBoundaries(schedule, stopRequestedAtMs, this.noticeAheadMs)
            .filter(boundary => boundary.atMs <= now && !windowCoversAt(boundary.window, now))
            .at(-1)
          : undefined
        if (missedForceBoundary !== undefined) {
          const forced = await this.lifecycleForce(current, missedForceBoundary)
          if (!forced) continue
          await this.lifecycle(() => this.options.escalate(current, missedForceBoundary), `escalation for member '${current.handle}'`)
        }
        const scheduleRequestedAtMs = current.stopState?.requestedBy === 'schedule'
          ? Date.parse(current.stopState.requestedAt)
          : undefined
        // A fresh T-30 stop intent must not be cleared by the stale end of the
        // previous occurrence before the newly due window has even started.
        if (scheduleRequestedAtMs !== undefined && Number.isFinite(scheduleRequestedAtMs) && dueBoundaries.some(boundary => boundary.atMs > now)) continue
        const resumeBoundary = crossedStopBoundaries(schedule, now, scheduleRequestedAtMs).filter(item => item.kind === 'resume').at(-1)
        if (resumeBoundary !== undefined) {
          const boundary = resumeBoundary
          await this.lifecycle(() => this.options.resume(member, boundary), `continue for member '${member.handle}'`)
          const resumed = this.currentMember(member.memberId) ?? member
          if (resumed.stopState !== undefined) continue
          const key = `${member.memberId}\u0000resume\u0000${boundary.absoluteMinute}`
          if (this.delivered.has(key)) continue
          await this.deliver(resumed, key, boundary, stopScheduleResumeNoticeText({ memberHandle: resumed.handle, window: boundary.window }))
        }
      }
      const nowMinute = teamAbsoluteMinute(now)
      for (const [key, absoluteMinute] of this.delivered) {
        if (nowMinute - absoluteMinute > MINUTES_PER_DAY + 720) this.delivered.delete(key)
      }
    } finally {
      this.passRunning = false
    }
  }

  private async lifecycleForce(member: AgentTeamAgentMember, boundary: StopScheduleBoundary): Promise<boolean> {
    try { return await this.options.forceStop(member, boundary) } catch (error) {
      this.options.log(`stop schedule force-stop for member '${member.handle}' failed: ${error instanceof Error ? error.message : String(error)}`)
      return false
    }
  }
}
