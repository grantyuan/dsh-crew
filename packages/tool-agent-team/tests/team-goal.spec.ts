import { describe, expect, it } from 'vitest'
import type { ToolCallId } from '@deepseek-ai/dsh-llm'
import { renderText, teamTools } from './render-text.ts'
import type { TeamToolAgent } from '../src/host-access.ts'

/**
 * The leader-delegated goal contract at the tool layer: `team_assign_goal`
 * forwards the assignment to the Host facade (`assignMemberGoalForAgent`),
 * which owns the leader gate, the target validation, and the goal-service
 * call. The stub Host drives the body through the tool's own seam
 * (`agent.ctx.get('agentTeam')`); the real-host end-to-end lives in the
 * agent-team package.
 */

const tools = teamTools()

/** A fabricated Member session bound to a scripted Host service. */
function stubAgent(host: Record<string, unknown>): TeamToolAgent {
  return { id: 'session:stub', ctx: { get: (name: string) => name === 'agentTeam' ? host : undefined } } as unknown as TeamToolAgent
}

function exec(agent: TeamToolAgent): never {
  return { agent, callId: 'stub-call' as ToolCallId } as never
}

const member = { memberId: 'member:agent-asker', handle: 'asker', workStatus: 'waiting' }
const baseHost = {
  memberForAgent: () => member,
  workspacesForAgent: () => [{ workspaceId: 'workspace:alpha' }],
}

const goalValue = {
  memberId: 'member:agent-asker',
  goal: { id: 'goal-1234', revision: 1, objective: 'Ship the release notes', phase: 'active', maxGoalRounds: 256, activation: 'armed' },
}

describe('team_assign_goal renders and forwards the assignment', () => {
  it('the render names the goal, the Member, and the driver promise', () => {
    const text = renderText(tools.get('team_assign_goal')!, { memberRef: member.memberId, objective: goalValue.goal.objective }, goalValue)
    expect(text).toContain("Assigned goal 'goal-1234'")
    expect(text).toContain('revision 1, phase active, armed')
    expect(text).toContain('Member member:agent-asker')
    expect(text).toContain('Ship the release notes')
    expect(text).toContain('goal-round driver')
  })

  it('execute forwards the member, the objective, and the resolved workspace', async () => {
    const calls: unknown[] = []
    const host = {
      ...baseHost,
      assignMemberGoalForAgent: (_agent: unknown, request: unknown) => {
        calls.push(request)
        return goalValue
      },
    }
    const value = await tools.get('team_assign_goal')!.execute({ memberRef: member.memberId, objective: 'Ship the release notes' }, exec(stubAgent(host)))
    expect(calls).toEqual([{ workspaceId: 'workspace:alpha', memberRef: member.memberId, objective: 'Ship the release notes' }])
    expect(value).toMatchObject({ memberId: member.memberId, goal: { id: 'goal-1234', phase: 'active' } })
  })

  it('execute passes maxGoalRounds through only when the caller set it', async () => {
    const calls: Record<string, unknown>[] = []
    const host = {
      ...baseHost,
      assignMemberGoalForAgent: (_agent: unknown, request: Record<string, unknown>) => {
        calls.push(request)
        return goalValue
      },
    }
    await tools.get('team_assign_goal')!.execute({ memberRef: member.memberId, objective: 'Ship the release notes', maxGoalRounds: 12 }, exec(stubAgent(host)))
    await tools.get('team_assign_goal')!.execute({ memberRef: member.memberId, objective: 'Ship the release notes' }, exec(stubAgent(host)))
    expect(calls[0]).toMatchObject({ maxGoalRounds: 12 })
    expect('maxGoalRounds' in calls[1]!).toBe(false)
  })

  it('the Host leader gate surfaces to the caller verbatim', async () => {
    const host = {
      ...baseHost,
      assignMemberGoalForAgent: () => { throw new Error('only the designated Team leader can assign goals') },
    }
    await expect(tools.get('team_assign_goal')!.execute({ memberRef: member.memberId, objective: 'Ship the release notes' }, exec(stubAgent(host))))
      .rejects.toThrow('only the designated Team leader can assign goals')
  })

  it('the description teaches the leader gate, the one-goal rule, and the Human /goal lane', () => {
    const tool = tools.get('team_assign_goal')!
    expect(tool.description).toContain('Leader-only')
    expect(tool.description).toContain('goal-round driver')
    expect(tool.description).toContain('One goal per Member at a time')
    expect(tool.description).toContain('/goal')
    const parameters = tool.parameters as { properties?: Record<string, unknown>; required?: string[] }
    expect(parameters.required).toEqual(['memberRef', 'objective'])
    expect(Object.keys(parameters.properties ?? {}).sort()).toEqual(['maxGoalRounds', 'memberRef', 'objective', 'workspace'])
  })
})
