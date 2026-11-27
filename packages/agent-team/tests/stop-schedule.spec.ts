import { describe, expect, it } from 'vitest'
import {
  StopScheduleMonitor,
  stopScheduleResumeNoticeText,
  stopScheduleWrapUpNoticeText,
  crossedStopBoundaries,
  upcomingStopBoundaries,
  STOP_SCHEDULE_NOTICE_AHEAD_MS,
  type StopScheduleBoundary,
  dueStopBoundaries,
} from '../src/stop-schedule.ts'
import type { AgentTeamAgentMember, AgentTeamMemberId, AgentTeamMemberStopSchedule, AgentTeamScheduleRecurrence } from '../src/types.ts'
import { SessionId } from '@deepseek-ai/dsh-session'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'

const alpha = WorkspaceId('workspace:alpha')

// Team zone is UTC+8: 2026-11-03T10:00:00Z is 18:00 Team time, minute 1080.
const AT_18_00_TEAM = Date.UTC(2026, 10, 3, 10, 0, 0)

const window = (start: string, end: string, recurrence?: AgentTeamScheduleRecurrence) => ({
  start,
  end,
  ...(recurrence === undefined ? {} : { recurrence }),
})
const scheduleOf = (enabled: boolean, ...windows: readonly ReturnType<typeof window>[]): AgentTeamMemberStopSchedule => ({ enabled, windows })

function member(overrides: { readonly memberId: string } & Partial<Omit<AgentTeamAgentMember, 'memberId'>>): AgentTeamAgentMember {
  return {
    sessionId: SessionId(`session:${overrides.memberId}`),
    workspaceId: alpha,
    handle: 'worker',
    description: '',
    presetId: 'team-member',
    privateMemoryPath: '/tmp/x',
    state: 'enabled',
    ...overrides,
    memberId: overrides.memberId as never,
  } as AgentTeamAgentMember
}

describe('upcomingStopBoundaries (the wrap-up heads-up picture)', () => {
  it('finds a window start inside the thirty-minute horizon', () => {
    const schedule = scheduleOf(true, window('22:00', '06:00'))
    const now = AT_18_00_TEAM + 4 * 60 * 60_000 // 22:04 Team: the 22:00 edge is today, already running
    const nextDay = now + 22 * 60 * 60_000 // 20:04 Team next day: 22:00 is 116 minutes ahead — outside
    expect(upcomingStopBoundaries(schedule, now)).toHaveLength(0)
    const soon = AT_18_00_TEAM + 3 * 60 * 60_000 + 30 * 60_000 // 21:30 Team: 22:00 is 30 minutes ahead
    const boundaries = upcomingStopBoundaries(schedule, soon)
    expect(boundaries).toHaveLength(1)
    expect(boundaries[0]?.kind).toBe('stop')
    expect(boundaries[0]?.window).toEqual(window('22:00', '06:00'))
    expect(upcomingStopBoundaries(schedule, nextDay)).toHaveLength(0)
  })

  it('ignores the start minute already running and a disabled schedule', () => {
    expect(upcomingStopBoundaries(scheduleOf(true, window('22:00', '06:00')), AT_18_00_TEAM + 4 * 60 * 60_000)).toHaveLength(0)
    expect(upcomingStopBoundaries(scheduleOf(false, window('22:00', '06:00')), AT_18_00_TEAM + 3 * 60 * 60_000 + 30 * 60_000)).toHaveLength(0)
  })

  it('deduplicates overlapping windows that start together, and never offers a resume heads-up', () => {
    const schedule = scheduleOf(true, window('18:00', '20:00'), window('18:00', '23:00'), window('23:00', '06:00'))
    const boundaries = upcomingStopBoundaries(schedule, AT_18_00_TEAM - 10 * 60_000)
    expect(boundaries).toHaveLength(1)
    expect(boundaries.every(boundary => boundary.kind === 'stop')).toBe(true)
  })

  it('offers no heads-up on days the window recurrence does not match', () => {
    const workday = scheduleOf(true, window('22:00', '06:00', { kind: 'workdays' }))
    // Friday 21:30 Team: the 22:00 start belongs to a workday.
    expect(upcomingStopBoundaries(workday, Date.parse('2026-11-06T21:30:00+08:00'))).toHaveLength(1)
    // Saturday 21:30 Team: no start at all.
    expect(upcomingStopBoundaries(workday, Date.parse('2026-11-07T21:30:00+08:00'))).toHaveLength(0)
  })
})

describe('crossedStopBoundaries (the already-crossed picture)', () => {
  it('includes the stop edge only while the window covers the current minute', () => {
    const schedule = scheduleOf(true, window('17:00', '18:00'))
    const inside = crossedStopBoundaries(schedule, AT_18_00_TEAM - 30 * 60_000) // 17:30 Team
    expect(inside).toHaveLength(1)
    expect(inside[0]?.kind).toBe('stop')
    expect(inside[0]?.absoluteMinute).toBe(teamAbsoluteMinuteOf(AT_18_00_TEAM - 60 * 60_000))
    // The exact start minute covers (start inclusive): the crossing is now.
    const atStart = crossedStopBoundaries(schedule, Date.UTC(2026, 10, 3, 9, 0, 0))
    expect(atStart.some(boundary => boundary.kind === 'stop')).toBe(true)
    // After the end the stop edge drops out; the end minute itself is the
    // resume crossing (end exclusive, so the window no longer covers).
    const atEnd = crossedStopBoundaries(schedule, AT_18_00_TEAM)
    expect(atEnd.some(boundary => boundary.kind === 'stop')).toBe(false)
    expect(atEnd.map(boundary => boundary.kind)).toEqual(['resume'])
  })

  it('includes the resume edge once the window no longer covers', () => {
    const schedule = scheduleOf(true, window('09:00', '18:00'))
    const boundaries = crossedStopBoundaries(schedule, AT_18_00_TEAM)
    expect(boundaries).toHaveLength(1)
    expect(boundaries[0]?.kind).toBe('resume')
    expect(boundaries[0]?.window).toEqual(window('09:00', '18:00'))
    // Inside the window the resume edge has not crossed.
    expect(crossedStopBoundaries(schedule, AT_18_00_TEAM - 60 * 60_000).some(boundary => boundary.kind === 'resume')).toBe(false)
  })

  it('wraps past midnight and deduplicates windows that cross together', () => {
    const wrap = scheduleOf(true, window('22:00', '06:00'))
    // 03:00 Team is inside the wrap window: the stop edge crossed five hours ago.
    const inside = crossedStopBoundaries(wrap, Date.UTC(2026, 10, 3, 19, 0, 0))
    expect(inside.filter(boundary => boundary.kind === 'stop')).toHaveLength(1)
    // The previous day's end is history, not an event: it never re-qualifies
    // mid-window, so a freshly enabled or restarted Host does not greet the
    // running window with a stale "you may start again".
    expect(inside.filter(boundary => boundary.kind === 'resume')).toHaveLength(0)
    // 06:00 Team is the end: resume fires within its freshness bound, the stop edge does not.
    const atEnd = crossedStopBoundaries(wrap, Date.UTC(2026, 10, 3, 22, 0, 0))
    expect(atEnd).toHaveLength(1)
    expect(atEnd[0]?.kind).toBe('resume')
    // An end crossed more than an hour ago no longer earns the notice.
    const lateResume = crossedStopBoundaries(wrap, Date.UTC(2026, 10, 3, 23, 30, 0))
    expect(lateResume).toHaveLength(0)
    const shared = scheduleOf(true, window('09:00', '18:00'), window('09:30', '18:00'))
    expect(crossedStopBoundaries(shared, AT_18_00_TEAM)).toHaveLength(1)
    expect(crossedStopBoundaries(scheduleOf(false, window('09:00', '18:00')), AT_18_00_TEAM)).toHaveLength(0)
  })

  it('keeps a wrapping workday window running into Saturday morning but never starts it on Saturday night', () => {
    const workday = scheduleOf(true, window('22:00', '06:00', { kind: 'workdays' }))
    // Saturday 03:00 Team: Friday's occurrence still covers — the stop edge stands.
    expect(crossedStopBoundaries(workday, Date.parse('2026-11-07T03:00:00+08:00')).filter(boundary => boundary.kind === 'stop')).toHaveLength(1)
    // Saturday 23:00 Team: no Saturday occurrence ran, so neither edge fires.
    expect(crossedStopBoundaries(workday, Date.parse('2026-11-07T23:00:00+08:00'))).toHaveLength(0)
    // Sunday 03:00 Team: Saturday was not a workday — again nothing.
    expect(crossedStopBoundaries(workday, Date.parse('2026-11-08T03:00:00+08:00'))).toHaveLength(0)
  })

  it('fires the resume edge of a monthly window only after its active day', () => {
    const monthly = scheduleOf(true, window('09:00', '18:00', { kind: 'monthly', dayOfMonth: 15 }))
    expect(crossedStopBoundaries(monthly, Date.parse('2026-11-15T18:00:00+08:00')).map(boundary => boundary.kind)).toEqual(['resume'])
    expect(crossedStopBoundaries(monthly, Date.parse('2026-11-16T18:00:00+08:00'))).toHaveLength(0)
  })
})

describe('dueStopBoundaries (restart-safe stop and force enforcement)', () => {
  it('covers the whole wrap-up lead, including the exact T-30 edge', () => {
    const schedule = scheduleOf(true, window('22:00', '06:00'))
    const start = Date.parse('2026-11-03T22:00:00+08:00')
    expect(dueStopBoundaries(schedule, start - STOP_SCHEDULE_NOTICE_AHEAD_MS - 1)).toHaveLength(0)
    expect(dueStopBoundaries(schedule, start - STOP_SCHEDULE_NOTICE_AHEAD_MS)).toHaveLength(1)
    expect(dueStopBoundaries(schedule, start - 1)).toHaveLength(1)
    expect(dueStopBoundaries(schedule, start)[0]?.atMs).toBe(start)
    expect(dueStopBoundaries(schedule, Date.parse('2026-11-04T06:00:00+08:00'))).toHaveLength(0)
  })

  it('keeps overnight, workday, inclusive-start, and exclusive-end arithmetic', () => {
    const schedule = scheduleOf(true, window('22:00', '06:00', { kind: 'workdays' }))
    expect(dueStopBoundaries(schedule, Date.parse('2026-11-07T03:00:00+08:00'))[0]?.atMs)
      .toBe(Date.parse('2026-11-06T22:00:00+08:00'))
    expect(dueStopBoundaries(schedule, Date.parse('2026-11-07T06:00:00+08:00'))).toHaveLength(0)
    expect(dueStopBoundaries(schedule, Date.parse('2026-11-07T21:30:00+08:00'))).toHaveLength(0)
  })
})

function teamAbsoluteMinuteOf(atMs: number): number {
  return Math.floor((atMs + 8 * 60 * 60_000) / 60_000)
}

/**
 * A monitor with scripted Host hooks and a Member list the test can move.
 * The isRunning/isMidTurn answers are the Host's live-session facts; the
 * pass consumes them per boundary exactly as the delivery rules require.
 */
function monitorHarness(members: () => readonly AgentTeamAgentMember[]) {
  const notices: Array<{ readonly memberId: AgentTeamMemberId; readonly body: string }> = []
  const logs: string[] = []
  const stops: Array<{ readonly memberId: AgentTeamMemberId; readonly startMs: number }> = []
  const forces: Array<{ readonly memberId: AgentTeamMemberId; readonly startMs: number }> = []
  const escalations: Array<{ readonly memberId: AgentTeamMemberId; readonly startMs: number }> = []
  const resumes: Array<{ readonly memberId: AgentTeamMemberId; readonly endMs: number }> = []
  const flags = {
    running: true,
    notifyError: undefined as Error | undefined,
    forceError: undefined as Error | undefined,
    forceCommitted: false,
    onStartStop: undefined as ((subject: AgentTeamAgentMember, boundary: StopScheduleBoundary) => void) | undefined,
    onForceStop: undefined as ((subject: AgentTeamAgentMember, boundary: StopScheduleBoundary) => void) | undefined,
    onResume: undefined as ((subject: AgentTeamAgentMember, boundary: StopScheduleBoundary) => void) | undefined,
  }
  const monitor = new StopScheduleMonitor({
    members,
    isRunning: () => flags.running,
    startStop: async (subject, boundary) => {
      const current = members().find(item => item.memberId === subject.memberId)
      if (current?.stopState === undefined) {
        stops.push({ memberId: subject.memberId, startMs: boundary.atMs })
        flags.onStartStop?.(subject, boundary)
      }
    },
    forceStop: async (subject, boundary) => {
      if (subject.stopState?.phase === 'stopped' && !flags.forceCommitted) return false
      forces.push({ memberId: subject.memberId, startMs: boundary.atMs })
      if (flags.forceError !== undefined) throw flags.forceError
      flags.forceCommitted = true
      flags.onForceStop?.(subject, boundary)
      return true
    },
    escalate: async (subject, boundary) => { escalations.push({ memberId: subject.memberId, startMs: boundary.atMs }) },
    resume: async (subject, boundary) => {
      resumes.push({ memberId: subject.memberId, endMs: boundary.atMs })
      flags.onResume?.(subject, boundary)
    },
    notify: async (memberId, body) => {
      if (flags.notifyError !== undefined) throw flags.notifyError
      notices.push({ memberId: memberId.memberId, body })
    },
    log: message => { logs.push(message) },
  })
  return { monitor, notices, logs, flags, stops, forces, escalations, resumes }
}

describe('StopScheduleMonitor passes', () => {
  // One pass may legitimately deliver several kinds at once (a window-end
  // resume can still sit inside the latch window while the next start earns
  // its heads-up); every assertion names its kind through the body marker.
  const wrapUps = (notices: readonly { readonly body: string }[]): readonly string[] => notices.map(notice => notice.body).filter(body => body.includes('Stop-run notice'))
  const resumes = (notices: readonly { readonly body: string }[]): readonly string[] => notices.map(notice => notice.body).filter(body => body.includes('Stop window ended'))

  it('delivers the wrap-up heads-up to a running Member once per boundary', async () => {
    const members = (): readonly AgentTeamAgentMember[] => [member({
      memberId: 'member:stop',
      stopSchedule: scheduleOf(true, window('22:00', '06:00')),
    })]
    const hooks = monitorHarness(members)
    const soon = AT_18_00_TEAM + 3 * 60 * 60_000 + 30 * 60_000 // 21:30 Team; 22:00 in 30 minutes
    await hooks.monitor.runPass(soon)
    const wrapUps0 = wrapUps(hooks.notices)
    expect(wrapUps0).toHaveLength(1)
    expect(wrapUps0[0]).toContain('@worker')
    expect(wrapUps0[0]).toContain('22:00')
    await hooks.monitor.runPass(soon + 30_000)
    expect(wrapUps(hooks.notices)).toHaveLength(1) // latched per boundary
  })

  it('never delivers the wrap-up heads-up to a Member without a live Session', async () => {
    const members = (): readonly AgentTeamAgentMember[] => [member({
      memberId: 'member:stopped',
      stopSchedule: scheduleOf(true, window('22:00', '06:00')),
    })]
    const hooks = monitorHarness(members)
    hooks.flags.running = false
    await hooks.monitor.runPass(AT_18_00_TEAM + 3 * 60 * 60_000 + 30 * 60_000)
    expect(wrapUps(hooks.notices)).toHaveLength(0)
    // The Member starts running while the boundary is still ahead: the
    // not-yet-crossed heads-up still belongs to it.
    hooks.flags.running = true
    await hooks.monitor.runPass(AT_18_00_TEAM + 3 * 60 * 60_000 + 31 * 60_000)
    expect(wrapUps(hooks.notices)).toHaveLength(1)
  })

  it('forces a still-stopping Member at the inclusive window start instead of reminding it', async () => {
    const start = AT_18_00_TEAM - 60 * 60_000 // 17:00 Team
    const members = (): readonly AgentTeamAgentMember[] => [member({
      memberId: 'member:busy',
      stopSchedule: scheduleOf(true, window('17:00', '19:00')),
      stopState: { mode: 'graceful', phase: 'stopping', requestedBy: 'schedule', requestedAt: new Date(start).toISOString() },
    })]
    const hooks = monitorHarness(members)
    // A Member whose Session is live only now still gets the wrap-up notice,
    // worded for the little time it has left.
    await hooks.monitor.runPass(start - 1)
    expect(hooks.forces).toHaveLength(0)
    expect(wrapUps(hooks.notices)).toEqual([expect.stringContaining('in 1 minute you must stop running')])
    // The window start is the deadline itself: the force lands on the first
    // pass at or after it, and no further notice asks the Member to stop.
    await hooks.monitor.runPass(start)
    expect(hooks.forces).toHaveLength(1)
    expect(hooks.escalations).toHaveLength(1)
    expect(hooks.notices).toHaveLength(1)
  })

  it('delivers the resume notice after the window ends, running or not', async () => {
    const members = (): readonly AgentTeamAgentMember[] => [member({
      memberId: 'member:resume',
      stopSchedule: scheduleOf(true, window('09:00', '18:00')),
    })]
    const hooks = monitorHarness(members)
    hooks.flags.running = false
    await hooks.monitor.runPass(AT_18_00_TEAM)
    const resumes0 = resumes(hooks.notices)
    expect(resumes0).toHaveLength(1)
    expect(resumes0[0]).toContain('ask the Manager')
    await hooks.monitor.runPass(AT_18_00_TEAM + 30_000)
    expect(resumes(hooks.notices)).toHaveLength(1) // latched per boundary
  })

  it('retries a failed notice on the next pass instead of losing the boundary', async () => {
    const members = (): readonly AgentTeamAgentMember[] => [member({
      memberId: 'member:retry',
      stopSchedule: scheduleOf(true, window('09:00', '18:00')),
    })]
    const hooks = monitorHarness(members)
    hooks.flags.notifyError = new Error('gateway down')
    await hooks.monitor.runPass(AT_18_00_TEAM)
    expect(hooks.notices).toHaveLength(0)
    expect(hooks.logs.some(line => line.includes('gateway down'))).toBe(true)
    hooks.flags.notifyError = undefined
    await hooks.monitor.runPass(AT_18_00_TEAM + 30_000)
    expect(resumes(hooks.notices)).toHaveLength(1)
  })

  it('starts durable graceful stop at T-30 even without a live session, then delivers the wrap-up', async () => {
    const members = (): readonly AgentTeamAgentMember[] => [member({
      memberId: 'member:lead', stopSchedule: scheduleOf(true, window('22:00', '06:00')),
    })]
    const hooks = monitorHarness(members)
    hooks.flags.running = false
    await hooks.monitor.runPass(Date.parse('2026-11-03T21:30:00+08:00'))
    expect(hooks.stops).toHaveLength(1)
    expect(wrapUps(hooks.notices)).toHaveLength(0)
    hooks.flags.running = true
    await hooks.monitor.runPass(Date.parse('2026-11-03T21:31:00+08:00'))
    expect(wrapUps(hooks.notices)).toHaveLength(1)
    // The notice names the lead the Member actually has left, not the nominal thirty minutes.
    expect(wrapUps(hooks.notices)[0]).toContain('in 29 minutes you must stop running')
  })

  it('forces at the inclusive window start only, escalates unfinished work, and retries a failed force', async () => {
    const start = AT_18_00_TEAM - 60 * 60_000 // 17:00 Team
    const members = (): readonly AgentTeamAgentMember[] => [member({
      memberId: 'member:force', stopSchedule: scheduleOf(true, window('17:00', '19:00')),
      stopState: { mode: 'graceful', phase: 'stopping', requestedBy: 'schedule', requestedAt: new Date(start).toISOString() },
    })]
    const hooks = monitorHarness(members)
    await hooks.monitor.runPass(start - 1)
    expect(hooks.forces).toHaveLength(0)
    hooks.flags.forceError = new Error('cancel failed')
    await hooks.monitor.runPass(start)
    expect(hooks.forces).toHaveLength(1)
    expect(hooks.escalations).toHaveLength(0)
    expect(hooks.logs.some(line => line.includes('cancel failed'))).toBe(true)
    hooks.flags.forceError = undefined
    await hooks.monitor.runPass(start + 30_000)
    expect(hooks.escalations).toHaveLength(1)
  })

  it('does not escalate a Member that finished gracefully before the window started', async () => {
    const start = AT_18_00_TEAM - 60 * 60_000 // 17:00 Team
    const members = (): readonly AgentTeamAgentMember[] => [member({
      memberId: 'member:graceful', stopSchedule: scheduleOf(true, window('17:00', '19:00')),
      stopState: { mode: 'graceful', phase: 'stopped', requestedBy: 'schedule', requestedAt: new Date(start - 30 * 60_000).toISOString() },
    })]
    const hooks = monitorHarness(members)
    await hooks.monitor.runPass(start)
    expect(hooks.forces).toHaveLength(0)
    expect(hooks.escalations).toHaveLength(0)
  })

  it('converges from durable requestedAt on a fresh monitor and never auto-continues Human vacation', async () => {
    let current = member({
      memberId: 'member:restart', stopSchedule: scheduleOf(true, window('17:00', '19:00')),
      stopState: { mode: 'graceful', phase: 'stopping', requestedBy: 'schedule', requestedAt: new Date(AT_18_00_TEAM - 60 * 60_000).toISOString() },
    })
    const hooks = monitorHarness(() => [current])
    hooks.flags.onStartStop = subject => {
      current = { ...subject, stopState: { mode: 'graceful', phase: 'stopping', requestedBy: 'schedule', requestedAt: new Date(subject.stopState?.requestedAt ?? AT_18_00_TEAM - 90 * 60_000).toISOString() } }
    }
    hooks.flags.onForceStop = subject => { current = { ...subject, stopState: { ...subject.stopState!, phase: 'stopped' } } }
    hooks.flags.onResume = subject => { current = { ...subject, stopState: undefined } }
    await hooks.monitor.runPass(AT_18_00_TEAM - 30 * 60_000)
    expect(hooks.escalations).toHaveLength(1)
    current = { ...current, stopState: { ...current.stopState!, phase: 'stopping' } }
    const restarted = monitorHarness(() => [current])
    restarted.flags.onResume = hooks.flags.onResume
    await restarted.monitor.runPass(AT_18_00_TEAM)
    expect(restarted.forces.map(force => new Date(force.startMs).toISOString())).toEqual([new Date(AT_18_00_TEAM - 60 * 60_000).toISOString()])
    expect(restarted.escalations).toHaveLength(1)
    await restarted.monitor.runPass(Date.parse('2026-11-03T19:00:00+08:00'))
    expect(restarted.resumes).toHaveLength(1)
    expect(resumes(restarted.notices)).toHaveLength(1)

    current = { ...current, stopState: { mode: 'immediate', phase: 'stopped', requestedBy: 'human', requestedAt: new Date(AT_18_00_TEAM - 60 * 60_000).toISOString() } }
    const human = monitorHarness(() => [current])
    await human.monitor.runPass(Date.parse('2026-11-03T19:00:00+08:00'))
    expect(human.resumes).toHaveLength(1) // Host converges and leaves Human vacation intact
    expect(resumes(human.notices)).toHaveLength(0)
  })

  it('does not resume while an overlapping stop window still covers the instant', async () => {
    const members = (): readonly AgentTeamAgentMember[] => [member({
      memberId: 'member:overlap', stopSchedule: scheduleOf(true, window('09:00', '17:30'), window('17:00', '19:00')),
      stopState: { mode: 'graceful', phase: 'stopped', requestedBy: 'schedule', requestedAt: new Date(AT_18_00_TEAM - 9 * 60 * 60_000).toISOString() },
    })]
    const hooks = monitorHarness(members)
    await hooks.monitor.runPass(AT_18_00_TEAM)
    expect(hooks.resumes).toHaveLength(0)
    await hooks.monitor.runPass(Date.parse('2026-11-03T19:00:00+08:00'))
    expect(hooks.resumes).toHaveLength(1)
  })

  it('converges schedule-owned stopState after arbitrary downtime once all overlapping coverage has ended', async () => {
    let current = member({
      memberId: 'member:long-downtime', stopSchedule: scheduleOf(true, window('09:00', '17:30'), window('17:00', '19:00')),
      stopState: { mode: 'graceful', phase: 'stopped', requestedBy: 'schedule', requestedAt: new Date(Date.parse('2026-11-03T08:30:00+08:00')).toISOString() },
    })
    const hooks = monitorHarness(() => [current])
    hooks.flags.onResume = subject => { current = { ...subject, stopState: undefined } }
    await hooks.monitor.runPass(Date.parse('2026-11-10T17:45:00+08:00'))
    expect(hooks.resumes).toHaveLength(0)
    expect(current.stopState?.requestedBy).toBe('schedule')

    await hooks.monitor.runPass(Date.parse('2026-11-11T21:00:00+08:00'))
    expect(hooks.resumes).toEqual([{ memberId: current.memberId, endMs: Date.parse('2026-11-11T19:00:00+08:00') }])
    expect(current.stopState).toBeUndefined()
    expect(resumes(hooks.notices)).toHaveLength(1)
    await hooks.monitor.runPass(Date.parse('2026-11-11T21:30:00+08:00'))
    expect(hooks.resumes).toHaveLength(1)
    expect(resumes(hooks.notices)).toHaveLength(1)
  })

  it('forces and escalates a stopping episode whose whole window elapsed during downtime before resuming', async () => {
    let current = member({
      memberId: 'member:missed-force', stopSchedule: scheduleOf(true, window('17:00', '19:00')),
      stopState: { mode: 'graceful', phase: 'stopping', requestedBy: 'schedule', requestedAt: '2026-11-03T08:30:00.000Z' },
    })
    const hooks = monitorHarness(() => [current])
    hooks.flags.onForceStop = subject => { current = { ...subject, stopState: { ...subject.stopState!, phase: 'stopped' } } }
    hooks.flags.onResume = subject => {
      expect(hooks.forces).toHaveLength(1)
      expect(hooks.escalations).toHaveLength(1)
      current = { ...subject, stopState: undefined }
    }
    await hooks.monitor.runPass(Date.parse('2026-11-03T20:00:00+08:00'))
    expect(hooks.forces).toEqual([{ memberId: current.memberId, startMs: Date.parse('2026-11-03T17:00:00+08:00') }])
    expect(hooks.escalations).toEqual([{ memberId: current.memberId, startMs: Date.parse('2026-11-03T17:00:00+08:00') }])
    expect(hooks.resumes).toEqual([{ memberId: current.memberId, endMs: Date.parse('2026-11-03T19:00:00+08:00') }])
    expect(current.stopState).toBeUndefined()
  })

  it('forces a Human-owned stopping episode missed during downtime without transferring its ownership', async () => {
    let current = member({
      memberId: 'member:missed-human-force', stopSchedule: scheduleOf(true, window('17:00', '19:00')),
      stopState: { mode: 'graceful', phase: 'stopping', requestedBy: 'human', requestedAt: '2026-11-03T08:30:00.000Z' },
    })
    const hooks = monitorHarness(() => [current])
    hooks.flags.onForceStop = subject => { current = { ...subject, stopState: { ...subject.stopState!, phase: 'stopped' } } }
    await hooks.monitor.runPass(Date.parse('2026-11-03T20:00:00+08:00'))
    expect(hooks.forces).toHaveLength(1)
    expect(hooks.escalations).toHaveLength(1)
    expect(current.stopState).toMatchObject({ phase: 'stopped', requestedBy: 'human' })
  })

  it('does not resume while the missed force-stop still fails after downtime', async () => {
    const current = member({
      memberId: 'member:missed-force-retry', stopSchedule: scheduleOf(true, window('17:00', '19:00')),
      stopState: { mode: 'graceful', phase: 'stopping', requestedBy: 'schedule', requestedAt: '2026-11-03T08:30:00.000Z' },
    })
    const hooks = monitorHarness(() => [current])
    hooks.flags.forceError = new Error('cancel failed')
    await hooks.monitor.runPass(Date.parse('2026-11-03T20:00:00+08:00'))
    expect(hooks.forces).toHaveLength(1)
    expect(hooks.escalations).toHaveLength(0)
    expect(hooks.resumes).toHaveLength(0)
    expect(current.stopState?.phase).toBe('stopping')
  })

  it('does not let a previous-day resume undo a later T-30 schedule stop', async () => {
    let current = member({
      memberId: 'member:next-lead', stopSchedule: scheduleOf(true, window('22:00', '06:00'), window('06:30', '07:00')),
      stopState: { mode: 'graceful', phase: 'stopping', requestedBy: 'schedule', requestedAt: new Date(Date.parse('2026-11-03T21:30:00+08:00')).toISOString() },
    })
    const hooks = monitorHarness(() => [current])
    hooks.flags.onForceStop = subject => { current = { ...subject, stopState: { ...subject.stopState!, phase: 'stopped' } } }
    hooks.flags.onResume = subject => { current = { ...subject, stopState: undefined } }
    await hooks.monitor.runPass(Date.parse('2026-11-04T06:00:00+08:00'))
    expect(hooks.resumes).toHaveLength(0)
    expect(current.stopState?.requestedAt).toBe('2026-11-03T13:30:00.000Z')

    // The second window opens half an hour later: the still-stopping Member is
    // forced at its start, not at its end.
    await hooks.monitor.runPass(Date.parse('2026-11-04T06:30:00+08:00'))
    expect(hooks.forces.map(force => new Date(force.startMs).toISOString())).toEqual(['2026-11-03T22:30:00.000Z'])
    expect(hooks.escalations).toHaveLength(1)

    await hooks.monitor.runPass(Date.parse('2026-11-04T07:00:00+08:00'))
    expect(hooks.resumes).toEqual([{ memberId: current.memberId, endMs: Date.parse('2026-11-03T23:00:00.000Z') }])
    expect(current.stopState).toBeUndefined()
  })

  it('keeps ordinary stale resumes silent and never clears Human-owned state after long downtime', async () => {
    const ordinary = member({ memberId: 'member:ordinary-stale', stopSchedule: scheduleOf(true, window('09:00', '18:00')) })
    const ordinaryHooks = monitorHarness(() => [ordinary])
    await ordinaryHooks.monitor.runPass(Date.parse('2026-11-11T12:00:00+08:00'))
    expect(ordinaryHooks.resumes).toHaveLength(0)
    expect(resumes(ordinaryHooks.notices)).toHaveLength(0)

    let human = member({
      memberId: 'member:human-stale', stopSchedule: scheduleOf(true, window('09:00', '18:00')),
      stopState: { mode: 'immediate', phase: 'stopped', requestedBy: 'human', requestedAt: new Date(Date.parse('2026-11-03T08:30:00+08:00')).toISOString() },
    })
    const humanHooks = monitorHarness(() => [human])
    humanHooks.flags.onResume = subject => { human = { ...subject, stopState: undefined } }
    await humanHooks.monitor.runPass(Date.parse('2026-11-11T12:00:00+08:00'))
    expect(humanHooks.resumes).toHaveLength(0)
    expect(human.stopState?.requestedBy).toBe('human')
    expect(resumes(humanHooks.notices)).toHaveLength(0)
  })

  it('skips suspended, archived, external, and schedule-less Members', async () => {
    const current = [
      member({ memberId: 'member:susp', state: 'suspended', stopSchedule: scheduleOf(true, window('09:00', '18:00')) }),
      member({ memberId: 'member:arch', state: 'archived', stopSchedule: scheduleOf(true, window('09:00', '18:00')) }),
      member({ memberId: 'member:ext', external: true, stopSchedule: scheduleOf(true, window('09:00', '18:00')) }),
      member({ memberId: 'member:plain' }),
    ]
    const hooks = monitorHarness(() => current)
    await hooks.monitor.runPass(AT_18_00_TEAM)
    expect(hooks.notices).toHaveLength(0)
  })
})

describe('stop schedule notice texts', () => {
  it('carries the wrap-up contract: stop time, the hard deadline, handover, Manager report, stated interval', () => {
    const text = stopScheduleWrapUpNoticeText({ memberHandle: 'worker', whenText: '2026-11-03T22:00:00+08:00', window: window('22:00', '06:00'), leadMinutes: 30 })
    expect(text).toContain('@worker')
    expect(text).toContain('in 30 minutes you must stop running')
    expect(text).toContain('the Host stops it for you')
    expect(text).toContain('handover document')
    expect(text).toContain('Manager')
    expect(text).toContain('from 22:00 to 06:00')
    expect(text).toContain('(22:00–06:00 Team time) starts at')
    const workday = stopScheduleWrapUpNoticeText({ memberHandle: 'worker', whenText: '2026-11-03T22:00:00+08:00', window: window('22:00', '06:00', { kind: 'workdays' }), leadMinutes: 30 })
    expect(workday).toContain('(22:00–06:00 Team time, on workdays)')
  })

  it('states the lead the Member actually has, never less than one minute', () => {
    const late = stopScheduleWrapUpNoticeText({ memberHandle: 'worker', whenText: '2026-11-03T22:00:00+08:00', window: window('22:00', '06:00'), leadMinutes: 7 })
    expect(late).toContain('in 7 minutes you must stop running')
    const last = stopScheduleWrapUpNoticeText({ memberHandle: 'worker', whenText: '2026-11-03T22:00:00+08:00', window: window('22:00', '06:00'), leadMinutes: 1 })
    expect(last).toContain('in 1 minute you must stop running')
  })

  it('names the resume instruction', () => {
    const resume = stopScheduleResumeNoticeText({ memberHandle: 'worker', window: window('22:00', '06:00') })
    expect(resume).toContain('you may start again')
    expect(resume).toContain('ask the Manager')
  })

  it('keeps the notice horizon at thirty minutes before the window', () => {
    expect(STOP_SCHEDULE_NOTICE_AHEAD_MS).toBe(30 * 60 * 1000)
  })
})

// A boundary type import guard: the shape stays part of the module contract.
export type { StopScheduleBoundary }
