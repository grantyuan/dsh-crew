import { describe, expect, it } from 'vitest'
import {
  SubagentWatchMonitor,
  subagentContinuePromptText,
  subagentEscalationText,
  subagentSettlementText,
  SUBAGENT_CONTINUE_MARKER,
  SUBAGENT_ESCALATION_MARKER,
  SUBAGENT_RETRY_MAX,
  SUBAGENT_SETTLEMENT_MARKER,
  type SubagentContinueInput,
  type SubagentEscalationInput,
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
  let escalateError: Error | undefined
  const notifications: SubagentSettlementInput[] = []
  const continues: SubagentContinueInput[] = []
  const escalations: SubagentEscalationInput[] = []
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
    escalate: async input => {
      if (escalateError !== undefined) throw escalateError
      escalations.push(input)
    },
    log: message => { logs.push(message) },
  })
  return {
    monitor, notifications, continues, escalations, logs,
    failNotify: (error: Error | undefined) => { notifyError = error },
    failContinue: (error: Error | undefined) => { continueError = error },
    failEscalate: (error: Error | undefined) => { escalateError = error },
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
      // A distinct child per stop reason: each is its own subagent earning its
      // own single continue, not retries of one child.
      const recorded = run({ runId: `run:00000000-0000-0000-0000-00000000000${index + 2}`, childSessionId: `session:child-${index}` })
      monitor.onSubagentStart(recorded)
      monitor.onSubagentEnd({ ...recorded, stopReason })
    })
    await drain()
    expect(notifications).toHaveLength(4)
    expect(notifications.every(input => input.abnormal && input.continued)).toBe(true)
    expect(continues).toHaveLength(4)
    expect(continues.map(input => input.run.stopReason)).toEqual(reasons)
    expect(monitor.activeRuns()).toEqual([])
  })

  it('caps the resumes per child at the retry budget, then escalates instead of resuming', async () => {
    const { monitor, notifications, continues, escalations } = harness()
    // Four abnormal endings over the SAME child (each a fresh residency epoch /
    // run id): the first three earn a continue, the fourth escalates.
    const stopReasons = ['error', 'max-tokens', 'aborted', 'error']
    stopReasons.forEach((stopReason, index) => {
      const recorded = run({ runId: `run:00000000-0000-0000-0000-00000000001${index}` })
      monitor.onSubagentStart(recorded)
      monitor.onSubagentEnd({ ...recorded, stopReason })
    })
    await drain()
    // The first three abnormal ends each settle (with a resume); the fourth
    // escalates instead of settling, so three settlement notices total.
    expect(notifications).toHaveLength(SUBAGENT_RETRY_MAX)
    expect(continues).toHaveLength(SUBAGENT_RETRY_MAX)
    expect(escalations).toHaveLength(1)
    expect(escalations[0]?.retries).toBe(SUBAGENT_RETRY_MAX)
    expect(escalations[0]?.run.stopReason).toBe('error')
    expect(escalations[0]?.memberId).toBe(builder)
    // A fifth end over the same child keeps escalating rather than resuming.
    monitor.onSubagentStart(run({ runId: 'run:00000000-0000-0000-0000-00000000009' }))
    monitor.onSubagentEnd({ ...run({ runId: 'run:00000000-0000-0000-0000-00000000009' }), stopReason: 'error' })
    await drain()
    expect(continues).toHaveLength(SUBAGENT_RETRY_MAX)
    expect(escalations).toHaveLength(2)
    expect(notifications).toHaveLength(SUBAGENT_RETRY_MAX)
  })

  it('resets the retry budget after a normal completion so a later failure resumes again', async () => {
    const { monitor, continues, escalations } = harness()
    // Two abnormal ends spend part of the budget...
    monitor.onSubagentStart(run({ runId: 'run:00000000-0000-0000-0000-00000000001' }))
    monitor.onSubagentEnd({ ...run({ runId: 'run:00000000-0000-0000-0000-00000000001' }), stopReason: 'error' })
    monitor.onSubagentStart(run({ runId: 'run:00000000-0000-0000-0000-00000000002' }))
    monitor.onSubagentEnd({ ...run({ runId: 'run:00000000-0000-0000-0000-00000000002' }), stopReason: 'error' })
    // ...then a normal completion clears it...
    monitor.onSubagentStart(run({ runId: 'run:00000000-0000-0000-0000-00000000003' }))
    monitor.onSubagentEnd({ ...run({ runId: 'run:00000000-0000-0000-0000-00000000003' }), stopReason: 'completed' })
    // ...so a later abnormal end resumes afresh instead of escalating.
    monitor.onSubagentStart(run({ runId: 'run:00000000-0000-0000-0000-00000000004' }))
    monitor.onSubagentEnd({ ...run({ runId: 'run:00000000-0000-0000-0000-00000000004' }), stopReason: 'error' })
    await drain()
    expect(continues).toHaveLength(3)
    expect(escalations).toHaveLength(0)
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

  it('a failed escalation delivery is logged and does not throw', async () => {
    const { monitor, escalations, logs, failEscalate } = harness()
    failEscalate(new Error('channel unreachable'))
    // Spend the whole retry budget so the fourth end escalates.
    for (let index = 0; index <= SUBAGENT_RETRY_MAX; index += 1) {
      const runId = `run:00000000-0000-0000-0000-0000000001${index}`
      monitor.onSubagentStart(run({ runId }))
      monitor.onSubagentEnd({ ...run({ runId }), stopReason: 'error' })
    }
    await drain()
    expect(escalations).toEqual([])
    expect(logs.some(message => message.includes('escalation') && message.includes('failed'))).toBe(true)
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

describe('subagentEscalationText', () => {
  it('names the member, the subagent, the spent retries, and the re-dispatch ask', () => {
    const text = subagentEscalationText({
      memberHandle: 'builder',
      childName: 'alpha-worker',
      stopReason: 'error',
      retries: 3,
    })
    expect(text.startsWith(`@builder ${SUBAGENT_ESCALATION_MARKER}`)).toBe(true)
    expect(text).toContain('alpha-worker')
    expect(text).toContain('after 3 retry attempts')
    expect(text).toContain('failed before it finished')
    expect(text).toContain('re-dispatch or adjust the task')
    // No leader resolved: no leader mention.
    expect(text).not.toContain('Team leader')
  })

  it('cc the designated leader for review when one is resolved', () => {
    const text = subagentEscalationText({
      memberHandle: 'builder',
      leaderHandle: 'architect',
      childName: 'alpha-worker',
      stopReason: 'max-tokens',
      retries: 3,
    })
    expect(text).toContain('ran out of output room before it finished')
    expect(text).toContain('@architect')
    expect(text).toContain('Team leader')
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
