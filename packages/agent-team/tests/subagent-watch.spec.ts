import { describe, expect, it } from 'vitest'
import {
  SubagentWatchMonitor,
  subagentContinuePromptText,
  subagentSettlementText,
  SUBAGENT_CONTINUE_MARKER,
  SUBAGENT_SETTLEMENT_MARKER,
  type SubagentContinueInput,
  type SubagentSettlementInput,
  type SubagentWatchEnd,
  type SubagentWatchRun,
} from '../src/subagent-watch.ts'
import type { AgentTeamMemberId } from '../src/types.ts'

const builder = 'member:builder' as AgentTeamMemberId
const childSession = 'session:child-alpha'
const runId = 'run:00000000-0000-0000-0000-000000000001'

interface HarnessOptions {
  readonly noOwner?: boolean
  readonly handles?: Partial<Record<AgentTeamMemberId, string | undefined>>
  readonly names?: Partial<Record<string, string | undefined>>
}

function run(overrides: Partial<SubagentWatchRun> = {}): SubagentWatchRun {
  return {
    runId,
    provider: 'spawn',
    parentSessionId: 'session:builder',
    childSessionId: childSession,
    ...overrides,
  }
}

function end(stopReason: string, overrides: Partial<SubagentWatchRun> = {}): SubagentWatchEnd {
  return { ...run(overrides), stopReason }
}

/** A monitor with scripted Host hooks: every fact is fixed until a test mutates it. */
function harness(options: HarnessOptions = {}) {
  const handles = new Map<AgentTeamMemberId, string | undefined>(
    Object.entries(options.handles ?? { [builder]: 'builder' }).map(([memberId, value]) => [memberId as AgentTeamMemberId, value as string | undefined]),
  )
  const names = new Map<string, string | undefined>(
    Object.entries(options.names ?? { [childSession]: 'alpha-worker' }),
  )
  let notifyError: Error | undefined
  let continueError: Error | undefined
  const notifications: SubagentSettlementInput[] = []
  const continues: SubagentContinueInput[] = []
  const logs: string[] = []
  const monitor = new SubagentWatchMonitor({
    ownerOf: () => (options.noOwner === true ? undefined : builder),
    handleOf: memberId => handles.get(memberId),
    nameOf: recorded => names.get(recorded.childSessionId),
    notify: async input => {
      if (notifyError !== undefined) throw notifyError
      notifications.push(input)
    },
    continueRun: async input => {
      if (continueError !== undefined) throw continueError
      continues.push(input)
    },
    log: message => { logs.push(message) },
  })
  return {
    monitor, notifications, continues, logs,
    failNotify: (error: Error | undefined) => { notifyError = error },
    failContinue: (error: Error | undefined) => { continueError = error },
  }
}

const drain = (): Promise<void> => new Promise(resolve => { setImmediate(resolve) })

describe('SubagentWatchMonitor lifecycle feedback', () => {
  it('records a run on start and settles it once on a normal completed end', async () => {
    const { monitor, notifications, continues } = harness()
    monitor.onSubagentStart(run())
    expect(monitor.activeRuns()).toEqual([run()])
    monitor.onSubagentEnd(end('completed'))
    await drain()
    expect(notifications).toEqual([
      {
        memberId: builder,
        memberHandle: 'builder',
        childName: 'alpha-worker',
        run: end('completed'),
        abnormal: false,
        continued: false,
      },
    ])
    expect(continues).toEqual([])
    expect(monitor.activeRuns()).toEqual([])
  })

  it('notifies the launching member and sends one continue on an abnormal end', async () => {
    const { monitor, notifications, continues } = harness()
    monitor.onSubagentStart(run())
    monitor.onSubagentEnd(end('error'))
    await drain()
    expect(notifications).toHaveLength(1)
    expect(notifications[0]?.abnormal).toBe(true)
    expect(notifications[0]?.continued).toBe(true)
    expect(notifications[0]?.memberId).toBe(builder)
    expect(continues).toHaveLength(1)
    expect(continues[0]?.run.stopReason).toBe('error')
  })

  it('treats every non-completed stop reason as abnormal and continues once each', async () => {
    const { monitor, notifications, continues } = harness()
    const reasons = ['aborted', 'max-tokens', 'error', 'refusal']
    reasons.forEach((stopReason, index) => {
      const recorded = run({ runId: `run:00000000-0000-0000-0000-00000000000${index + 2}` })
      monitor.onSubagentStart(recorded)
      monitor.onSubagentEnd({ ...recorded, stopReason })
    })
    await drain()
    expect(notifications).toHaveLength(4)
    expect(notifications.every(input => input.abnormal && input.continued)).toBe(true)
    expect(continues).toHaveLength(4)
    expect(continues.map(input => input.run.stopReason)).toEqual(reasons)
  })

  it('settles each run exactly once even if the end is observed twice', async () => {
    const { monitor, notifications, continues } = harness()
    monitor.onSubagentStart(run())
    monitor.onSubagentEnd(end('error'))
    monitor.onSubagentEnd(end('error'))
    await drain()
    expect(notifications).toHaveLength(1)
    expect(continues).toHaveLength(1)
  })

  it('tracks the run as active between start and end', () => {
    const { monitor } = harness()
    monitor.onSubagentStart(run())
    expect(monitor.activeRuns()).toHaveLength(1)
    monitor.forgetSession('session:builder')
    expect(monitor.activeRuns()).toEqual([])
  })

  it('logs and skips feedback when no team member owns the run', () => {
    const { monitor, notifications, continues, logs } = harness({ noOwner: true })
    monitor.onSubagentStart(run())
    monitor.onSubagentEnd(end('error'))
    expect(notifications).toEqual([])
    expect(continues).toEqual([])
    expect(logs).toHaveLength(1)
    expect(logs[0]).toContain('no team member')
  })

  it('logs when the owning member left the roster', () => {
    const { monitor, notifications, continues, logs } = harness({ handles: { [builder]: undefined } })
    monitor.onSubagentStart(run())
    monitor.onSubagentEnd(end('error'))
    expect(notifications).toEqual([])
    expect(continues).toEqual([])
    expect(logs).toHaveLength(1)
    expect(logs[0]).toContain('left the roster')
  })

  it('falls back to the child session id when no name is resolved', () => {
    const { monitor, notifications } = harness({ names: { [childSession]: undefined } })
    monitor.onSubagentStart(run())
    monitor.onSubagentEnd(end('completed'))
    expect(notifications[0]?.childName).toBe(childSession)
  })

  it('a failed notify delivery is logged and does not throw', async () => {
    const { monitor, notifications, logs, failNotify } = harness()
    failNotify(new Error('channel unreachable'))
    monitor.onSubagentStart(run())
    monitor.onSubagentEnd(end('completed'))
    await drain()
    expect(notifications).toEqual([])
    expect(logs).toHaveLength(1)
    expect(logs[0]).toContain('failed')
  })

  it('a failed continue delivery is logged and the settle still counts', async () => {
    const { monitor, continues, logs, failContinue } = harness()
    failContinue(new Error('resume unavailable'))
    monitor.onSubagentStart(run())
    monitor.onSubagentEnd(end('error'))
    await drain()
    expect(continues).toEqual([])
    expect(logs.some(message => message.includes('continue') && message.includes('failed'))).toBe(true)
    // The settle is not refunded: the same run ending again stays quiet.
    monitor.onSubagentEnd(end('error'))
    expect(continues).toEqual([])
  })

  it('dispose silences later ends', () => {
    const { monitor, notifications, continues } = harness()
    monitor.dispose()
    monitor.onSubagentStart(run())
    monitor.onSubagentEnd(end('error'))
    expect(notifications).toEqual([])
    expect(continues).toEqual([])
  })
})

describe('subagentSettlementText', () => {
  it('names the member, the subagent, and the normal outcome', () => {
    const text = subagentSettlementText({
      memberHandle: 'builder',
      childName: 'alpha-worker',
      stopReason: 'completed',
      abnormal: false,
      continued: false,
    })
    expect(text.startsWith(`@builder ${SUBAGENT_SETTLEMENT_MARKER}`)).toBe(true)
    expect(text).toContain('alpha-worker')
    expect(text).toContain('finished its task')
    expect(text).not.toContain('abnormally')
  })

  it('describes the abnormal stop and the continue it earned', () => {
    const text = subagentSettlementText({
      memberHandle: 'builder',
      childName: 'alpha-worker',
      stopReason: 'error',
      abnormal: true,
      continued: true,
    })
    expect(text.startsWith(`@builder ${SUBAGENT_SETTLEMENT_MARKER}`)).toBe(true)
    expect(text).toContain('ended abnormally')
    expect(text).toContain('failed before it finished')
    expect(text).toContain('continue prompt has been sent')
    expect(text).toContain('alpha-worker')
  })
})

describe('subagentContinuePromptText', () => {
  it('instructs the subagent to resume and report back', () => {
    const text = subagentContinuePromptText({ stopReason: 'max-tokens' })
    expect(text.startsWith(SUBAGENT_CONTINUE_MARKER)).toBe(true)
    expect(text).toContain('Resume')
    expect(text).toContain('max-tokens')
    expect(text).toContain('report the result back')
  })
})
