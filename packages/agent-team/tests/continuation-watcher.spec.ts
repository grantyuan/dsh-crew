import { describe, expect, it, vi } from 'vitest'
import {
  TaskContinuationWatcher,
  continuationNudgeText,
  CONTINUATION_NUDGE_MARKER,
  CONTINUATION_INTERVAL_MS,
  CONTINUATION_QUIET_MS,
  CONTINUATION_REARM_MS,
} from '../src/continuation-watcher.ts'
import type { AgentTeamMemberId } from '../src/types.ts'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'

const builder = 'member:builder' as AgentTeamMemberId
const reviewer = 'member:reviewer' as AgentTeamMemberId
const alpha = WorkspaceId('workspace:alpha')
const beta = WorkspaceId('workspace:beta')

type Presence = 'available' | 'working' | 'error' | 'unavailable'

interface HarnessOptions {
  readonly members?: readonly AgentTeamMemberId[]
  readonly presence?: Partial<Record<AgentTeamMemberId, Presence>>
  readonly leaders?: Partial<Record<string, { readonly memberId: AgentTeamMemberId; readonly handle: string } | undefined>>
  /** Which Workspaces each Member participates in; drives membersInWorkspace. */
  readonly memberWorkspace?: Partial<Record<AgentTeamMemberId, readonly WorkspaceId[]>>
  /** Explicit per-Workspace positions; absent falls back to the global position. */
  readonly positions?: Partial<Record<string, number>>
  /** Every Workspace the watcher should scan; defaults to alpha. */
  readonly workspaces?: readonly WorkspaceId[]
  /** Scripted background activity: a scheduled task, background job, or subagent. */
  readonly liveWork?: boolean | (() => boolean | Promise<boolean>)
}

/** A watcher with scripted Host hooks: every fact is fixed until a test mutates it. */
function harness(options: HarnessOptions = {}) {
  const members = options.members ?? [builder]
  const presence = new Map<AgentTeamMemberId, Presence>(Object.entries(options.presence ?? { [builder]: 'available' }).map(([memberId, value]) => [memberId as AgentTeamMemberId, value as Presence]))
  const leaders = new Map(Object.entries(options.leaders ?? { [alpha]: { memberId: builder, handle: 'builder' } }))
  let ledgerPosition = 10
  const positions = new Map<string, number>(Object.entries(options.positions ?? {}).filter((entry): entry is [string, number] => entry[1] !== undefined))
  const workspaces = options.workspaces ?? (options.memberWorkspace === undefined ? [alpha] : [...new Set(Object.values(options.memberWorkspace).flatMap(value => value ?? []))])
  let liveWork = options.liveWork ?? false
  let notifyError: Error | undefined
  const notifications: Array<{ readonly workspaceId: WorkspaceId; readonly leader: { readonly memberId: AgentTeamMemberId; readonly handle: string } }> = []
  const logs: string[] = []
  const watcher = new TaskContinuationWatcher({
    watchList: () => members,
    workspaces: () => workspaces,
    membersInWorkspace: workspaceId => {
      const lookup = options.memberWorkspace
      if (lookup === undefined) return members
      return members.filter(memberId => lookup[memberId]?.includes(workspaceId) ?? false)
    },
    positionInWorkspace: workspaceId => positions.get(workspaceId) ?? ledgerPosition,
    presenceOf: memberId => presence.get(memberId) ?? 'unavailable',
    leaderOf: workspaceId => leaders.get(workspaceId),
    ledgerPosition: () => ledgerPosition,
    hasLiveWork: async () => typeof liveWork === 'function' ? await liveWork() : liveWork,
    notify: async input => {
      if (notifyError !== undefined) throw notifyError
      notifications.push(input)
    },
    log: message => { logs.push(message) },
  })
  return {
    watcher, notifications, logs,
    setPresence: (memberId: AgentTeamMemberId, value: Presence) => { presence.set(memberId, value) },
    setLiveWork: (next: boolean | (() => boolean | Promise<boolean>)) => { liveWork = next },
    commit: () => { ledgerPosition += 1 },
    commitIn: (workspaceId: WorkspaceId) => { positions.set(workspaceId, (positions.get(workspaceId) ?? ledgerPosition) + 1) },
    failDeliveries: (error: Error | undefined) => { notifyError = error },
  }
}

describe('TaskContinuationWatcher pass policy', () => {
  it('nudges the leader once after the quiet hold, then stays latched', async () => {
    const { watcher, notifications } = harness()
    await watcher.runPass(0)
    await watcher.runPass(CONTINUATION_QUIET_MS - 1)
    expect(notifications).toEqual([])
    await watcher.runPass(CONTINUATION_QUIET_MS)
    expect(notifications).toEqual([
      { workspaceId: alpha, leader: { memberId: builder, handle: 'builder' } },
    ])
    // Time alone never re-arms: the leader stays quiet, so no further nudges.
    await watcher.runPass(CONTINUATION_QUIET_MS + CONTINUATION_INTERVAL_MS)
    await watcher.runPass(CONTINUATION_QUIET_MS + 10 * CONTINUATION_INTERVAL_MS)
    expect(notifications).toHaveLength(1)
  })

  it('fires without any open Task: the check-in asks for a full sweep, not a Task list', async () => {
    const { watcher, notifications } = harness()
    await watcher.runPass(0)
    await watcher.runPass(CONTINUATION_QUIET_MS)
    expect(notifications).toHaveLength(1)
  })

  it('re-arms when an Agent actually works again, and holds through its turn', async () => {
    const { watcher, notifications, setPresence, commit } = harness()
    await watcher.runPass(0)
    await watcher.runPass(CONTINUATION_QUIET_MS)
    expect(notifications).toHaveLength(1)
    // The leader wakes, works, and its turn's writes land; then it stops.
    setPresence(builder, 'working')
    await watcher.runPass(CONTINUATION_QUIET_MS + CONTINUATION_INTERVAL_MS)
    commit()
    await watcher.runPass(CONTINUATION_QUIET_MS + 2 * CONTINUATION_INTERVAL_MS)
    setPresence(builder, 'available')
    // The stop itself may land no write: the hold arms at the first all-idle pass.
    await watcher.runPass(CONTINUATION_QUIET_MS + 3 * CONTINUATION_INTERVAL_MS)
    expect(notifications).toHaveLength(1)
    await watcher.runPass(CONTINUATION_QUIET_MS + 3 * CONTINUATION_INTERVAL_MS + CONTINUATION_QUIET_MS)
    expect(notifications).toHaveLength(2)
  })

  it('holds while a background job, subagent, or scheduled task is live', async () => {
    const { watcher, notifications, setLiveWork } = harness({ liveWork: true })
    for (let pass = 0; pass < 5; pass += 1) await watcher.runPass(pass * CONTINUATION_QUIET_MS)
    expect(notifications).toEqual([])
    // When the autonomous work ends, a fresh quiet hold starts.
    setLiveWork(false)
    await watcher.runPass(5 * CONTINUATION_QUIET_MS)
    expect(notifications).toEqual([])
    await watcher.runPass(5 * CONTINUATION_QUIET_MS + CONTINUATION_QUIET_MS)
    expect(notifications).toHaveLength(1)
  })

  it('does not re-arm a delivered check-in just because background work ran', async () => {
    const { watcher, notifications, setLiveWork } = harness()
    await watcher.runPass(0)
    await watcher.runPass(CONTINUATION_QUIET_MS)
    expect(notifications).toHaveLength(1)
    // Background work makes the Team busy, so the latch holds rather than
    // re-arming; once it ends, the leader is still inside the re-arm window.
    setLiveWork(true)
    await watcher.runPass(CONTINUATION_QUIET_MS + CONTINUATION_INTERVAL_MS)
    setLiveWork(false)
    await watcher.runPass(CONTINUATION_QUIET_MS + 2 * CONTINUATION_INTERVAL_MS)
    expect(notifications).toHaveLength(1)
  })

  it('restarts the quiet hold on any ledger commit while idle', async () => {
    const { watcher, notifications, commit } = harness()
    await watcher.runPass(0)
    // A Human read lands mid-hold: the stretch restarts from that instant.
    await watcher.runPass(CONTINUATION_QUIET_MS - 1_000)
    commit()
    await watcher.runPass(CONTINUATION_QUIET_MS)
    expect(notifications).toEqual([])
    await watcher.runPass(CONTINUATION_QUIET_MS + CONTINUATION_QUIET_MS - 1_000)
    expect(notifications).toEqual([])
    await watcher.runPass(CONTINUATION_QUIET_MS + 2 * CONTINUATION_QUIET_MS - 1_000)
    expect(notifications).toHaveLength(1)
  })

  it('never fires while a Member is working, erroring, or unavailable', async () => {
    for (const presence of ['working', 'error', 'unavailable'] as const) {
      const { watcher, notifications, setPresence } = harness({ presence: { [builder]: presence } })
      for (let pass = 0; pass < 5; pass += 1) await watcher.runPass(pass * CONTINUATION_QUIET_MS)
      expect(notifications).toEqual([])
      // Coming back to available arms a fresh hold; it needs the full quiet.
      setPresence(builder, 'available')
      await watcher.runPass(5 * CONTINUATION_QUIET_MS)
      expect(notifications).toEqual([])
      await watcher.runPass(5 * CONTINUATION_QUIET_MS + CONTINUATION_QUIET_MS)
      expect(notifications).toHaveLength(1)
    }
  })

  it('does not fire with no watched Members', async () => {
    const empty = harness({ members: [] })
    for (let pass = 0; pass < 5; pass += 1) await empty.watcher.runPass(pass * CONTINUATION_QUIET_MS)
    expect(empty.notifications).toEqual([])
  })

  it('nudges each designated leader in every Workspace', async () => {
    const { watcher, notifications } = harness({
      members: [builder, reviewer],
      presence: { [builder]: 'available', [reviewer]: 'available' },
      workspaces: [alpha, beta],
      leaders: {
        [alpha]: { memberId: builder, handle: 'builder' },
        [beta]: { memberId: reviewer, handle: 'reviewer' },
      },
    })
    await watcher.runPass(0)
    await watcher.runPass(CONTINUATION_QUIET_MS)
    expect(notifications.map(notification => [notification.workspaceId, notification.leader.handle])).toEqual([['workspace:alpha', 'builder'], ['workspace:beta', 'reviewer']])
  })

  it('logs a missing leader once per episode, not once per pass', async () => {
    const { watcher, notifications, logs } = harness({ leaders: {} })
    await watcher.runPass(0)
    await watcher.runPass(CONTINUATION_QUIET_MS)
    expect(notifications).toEqual([])
    expect(logs.filter(log => log.includes('no enabled Member is designated leader'))).toHaveLength(1)
    // Later quiet passes do not repeat the diagnostic; the episode resets only
    // when the idle stretch restarts, and time alone is not such a restart.
    await watcher.runPass(CONTINUATION_QUIET_MS + CONTINUATION_INTERVAL_MS)
    expect(logs.filter(log => log.includes('no enabled Member is designated leader'))).toHaveLength(1)
  })

  it('a failed delivery is logged instead of thrown, and retries on the next pass', async () => {
    const test = harness()
    test.failDeliveries(new Error('no Channel to deliver'))
    await test.watcher.runPass(0)
    await test.watcher.runPass(CONTINUATION_QUIET_MS)
    expect(test.notifications).toEqual([])
    expect(test.logs.some(log => log.includes('continuation nudge for leader') && log.includes('no Channel to deliver'))).toBe(true)
    // Nothing was delivered, so nothing latched: the very next pass retries.
    test.failDeliveries(undefined)
    await test.watcher.runPass(CONTINUATION_QUIET_MS + CONTINUATION_INTERVAL_MS)
    expect(test.notifications).toHaveLength(1)
  })

  it('does not start a second pass while one is still running', async () => {
    const gate = Promise.withResolvers<void>()
    let deliveries = 0
    const watcher = new TaskContinuationWatcher({
      watchList: () => [builder],
      workspaces: () => [alpha],
      presenceOf: () => 'available',
      leaderOf: () => ({ memberId: builder, handle: 'builder' }),
      ledgerPosition: () => 1,
      notify: async () => { deliveries += 1; await gate.promise },
      log: () => {},
    })
    const first = watcher.runPass(0)
    await first
    const gated = watcher.runPass(CONTINUATION_QUIET_MS)
    await vi.waitFor(() => { expect(deliveries).toBe(1) })
    await watcher.runPass(CONTINUATION_QUIET_MS + 1)
    expect(deliveries).toBe(1)
    gate.resolve()
    await gated
    // The latch committed with the first delivery; the next pass stays quiet.
    await watcher.runPass(CONTINUATION_QUIET_MS + 2)
    expect(deliveries).toBe(1)
  })

  it('does not let one Workspace working stall another Workspace\'s reminder', async () => {
    // builder (alpha) is idle; reviewer (beta) is working. The beta activity
    // must not stop alpha from firing after its own quiet hold.
    const { watcher, notifications } = harness({
      members: [builder, reviewer],
      presence: { [builder]: 'available', [reviewer]: 'working' },
      memberWorkspace: { [builder]: [alpha], [reviewer]: [beta] },
      leaders: {
        [alpha]: { memberId: builder, handle: 'builder' },
        [beta]: { memberId: reviewer, handle: 'reviewer' },
      },
    })
    await watcher.runPass(0)
    await watcher.runPass(CONTINUATION_QUIET_MS)
    // Only alpha fires; beta stays held because its own member is working.
    expect(notifications.map(notification => notification.workspaceId)).toEqual([alpha])
  })

  it('does not reset another Workspace\'s hold when one Workspace writes', async () => {
    const { watcher, notifications, commitIn } = harness({
      members: [builder, reviewer],
      presence: { [builder]: 'available', [reviewer]: 'available' },
      memberWorkspace: { [builder]: [alpha], [reviewer]: [beta] },
      positions: { [alpha]: 100, [beta]: 200 },
      leaders: {
        [alpha]: { memberId: builder, handle: 'builder' },
        [beta]: { memberId: reviewer, handle: 'reviewer' },
      },
    })
    await watcher.runPass(0)
    // beta writes, moving only beta's position.
    commitIn(beta)
    await watcher.runPass(CONTINUATION_QUIET_MS - 1)
    // alpha's hold was untouched by beta's write, so it fires on schedule.
    await watcher.runPass(CONTINUATION_QUIET_MS)
    expect(notifications.map(notification => notification.workspaceId)).toEqual([alpha])
  })

  it('restarts only its own hold when its own Workspace writes while idle', async () => {
    const { watcher, notifications, commitIn } = harness({
      positions: { [alpha]: 50 },
      leaders: { [alpha]: { memberId: builder, handle: 'builder' } },
    })
    await watcher.runPass(0)
    commitIn(alpha)
    // The write restarts the hold when the next pass observes it.
    await watcher.runPass(CONTINUATION_QUIET_MS - 1)
    expect(notifications).toEqual([])
    // Still within the restarted hold, so the original quiet deadline passes muted.
    await watcher.runPass(CONTINUATION_QUIET_MS)
    expect(notifications).toEqual([])
    // A full quiet elapses from the restarted hold before it fires.
    await watcher.runPass(CONTINUATION_QUIET_MS + CONTINUATION_QUIET_MS - 1)
    expect(notifications).toHaveLength(1)
  })

  it('time alone re-arms a check-in the leader left unheard', async () => {
    const { watcher, notifications } = harness()
    await watcher.runPass(0)
    await watcher.runPass(CONTINUATION_QUIET_MS)
    expect(notifications).toHaveLength(1)
    // Still quiet shortly after: the latch holds within the re-arm window.
    await watcher.runPass(CONTINUATION_QUIET_MS + CONTINUATION_INTERVAL_MS)
    expect(notifications).toHaveLength(1)
    // Past CONTINUATION_REARM_MS of silence, still all-idle, time alone
    // re-arms and the next quiet elapse nudges again.
    await watcher.runPass(CONTINUATION_QUIET_MS + CONTINUATION_REARM_MS + 1)
    expect(notifications).toHaveLength(2)
  })

  it('suppressed Workspaces stay quiet for the process lifetime', async () => {
    const { watcher, notifications } = harness()
    await watcher.runPass(0)
    await watcher.runPass(CONTINUATION_QUIET_MS)
    expect(notifications).toHaveLength(1)
    watcher.suppress(alpha)
    // Even a full re-arm window and a fresh idle stretch must not revive it.
    await watcher.runPass(CONTINUATION_QUIET_MS + CONTINUATION_REARM_MS + 1)
    await watcher.runPass(CONTINUATION_QUIET_MS + 5 * CONTINUATION_REARM_MS)
    expect(notifications).toHaveLength(1)
  })

  it('suppresses only the Workspace the leader stopped', async () => {
    const { watcher, notifications } = harness({
      members: [builder, reviewer],
      presence: { [builder]: 'available', [reviewer]: 'available' },
      workspaces: [alpha, beta],
      leaders: {
        [alpha]: { memberId: builder, handle: 'builder' },
        [beta]: { memberId: reviewer, handle: 'reviewer' },
      },
    })
    await watcher.runPass(0)
    await watcher.runPass(CONTINUATION_QUIET_MS)
    expect(notifications).toHaveLength(2)
    watcher.suppress(alpha)
    // Alpha's next re-arm is silenced; beta still checks in on its own clock.
    await watcher.runPass(CONTINUATION_QUIET_MS + CONTINUATION_REARM_MS + 1)
    expect(notifications.map(notification => notification.workspaceId)).toEqual([alpha, beta, beta])
  })

  it('logs a compact diagnostic for a Workspace that does not fire', async () => {
    const { watcher, logs } = harness()
    await watcher.runPass(0)
    expect(logs.some(log => log.includes('continuation watcher diagnostics') && log.includes('workspace:alpha') && log.includes('live-work=false'))).toBe(true)
  })

  it('reports live background work in the diagnostic', async () => {
    const { watcher, logs } = harness({ liveWork: true })
    await watcher.runPass(0)
    expect(logs.some(log => log.includes('live-work=true'))).toBe(true)
  })
})

describe('continuationNudgeText', () => {
  it('names the leader with the idle marker and the full sweep, without listing Tasks', () => {
    const text = continuationNudgeText({ leaderHandle: 'builder' })
    expect(text).toContain(`@builder ${CONTINUATION_NUDGE_MARKER}`)
    expect(text).toContain('Idle check-in: every Agent is stopped and no background job, subagent, or scheduled task is running.')
    expect(text).toContain('memory, history notes, the taskboard, and the task list')
    expect(text).toContain('unanswered or unhandled messages and questions from Members, the Human, or external agents')
    expect(text).toContain('Do not update or sync documentation or code during this check.')
    expect(text).toContain('review events and accidents')
    expect(text).toContain('call no_more_remind to end these reminders')
    expect(text).not.toContain('task:alpha-1')
  })
})
