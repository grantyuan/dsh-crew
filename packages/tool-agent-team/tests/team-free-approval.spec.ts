import { describe, expect, it } from 'vitest'
import type { ToolCallId } from '@deepseek-ai/dsh-llm'
import { renderText, teamTools, occurrences } from './render-text.ts'
import type { TeamToolAgent } from '../src/host-access.ts'

/**
 * The free-approval contract at the tool layer: `team_set_status('free')`
 * answers the request routing (never "committed"), the new
 * `team_agree_agent_free` renders the committed decision, and the
 * descriptions teach the full approval flow. Executes run against a stub
 * Host — the tool's own seam (`agent.ctx.get('agentTeam')`) is the one
 * resolution path, so a scripted service drives the body without a harness;
 * the real-host end-to-end lives in the agent-team package.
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

describe('team_set_status free routes to the request flow', () => {
  it('the requested answer renders submission and waiting, never a committed status', () => {
    const tool = tools.get('team_set_status')!
    const value = { kind: 'requested', status: 'waiting', memberId: 'member:agent-asker', handle: 'asker', occurredAt: '2026-11-20T00:00:00.000Z' }
    const text = renderText(tool, { status: 'free' }, value)
    expect(text).toBe('Free request submitted — awaiting approval from the Human or your Team leader; keep working meanwhile.')
    expect(text).not.toContain('Status committed')
    expect(text).not.toContain('now free')
  })

  it('plain declarations keep the committed render', () => {
    const text = renderText(tools.get('team_set_status')!, { status: 'idle' },
      { kind: 'committed', status: 'idle', memberId: 'member:agent-asker', handle: 'asker', occurredAt: '2026-11-20T00:00:00.000Z' })
    expect(text).toBe('Status committed — @asker is now idle.')
  })

  it('execute passes free through to the Host facade and answers the requested branch', async () => {
    const calls: unknown[] = []
    const host = {
      ...baseHost,
      setMemberStatusForAgent: async (_agent: unknown, request: { status: string }) => {
        calls.push(request)
        return { kind: 'requested', receipt: { occurredAt: '2026-11-20T00:00:00.000Z' }, member, status: 'waiting' }
      },
    }
    const agent = stubAgent(host)
    const value = await tools.get('team_set_status')!.execute({ status: 'free' }, exec(agent))
    expect(calls).toEqual([{ requestId: 'agent-team:tool:session:stub:stub-call', workspaceId: 'workspace:alpha', memberId: member.memberId, status: 'free' }])
    expect(value).toMatchObject({ kind: 'requested', status: 'waiting', handle: 'asker' })
    expect(renderText(tools.get('team_set_status')!, { status: 'free' }, value)).toContain('Free request submitted')
  })

  it('execute still routes non-free statuses as ordinary declarations', async () => {
    const calls: unknown[] = []
    const host = {
      ...baseHost,
      setMemberStatusForAgent: async (_agent: unknown, request: { status: string }) => {
        calls.push(request)
        return { kind: 'committed', receipt: { occurredAt: '2026-11-20T00:00:00.000Z' }, member: { ...member, workStatus: 'busy' }, status: 'busy' }
      },
    }
    const value = await tools.get('team_set_status')!.execute({ status: 'busy' }, exec(stubAgent(host)))
    expect(calls).toHaveLength(1)
    expect(value).toMatchObject({ kind: 'committed', status: 'busy' })
  })

  it('the description teaches the approval gate; the enum stays the four self statuses', () => {
    const tool = tools.get('team_set_status')!
    expect(tool.description).toContain('approval')
    expect(tool.description).toContain('keep working')
    expect(tool.description).toContain('denied')
    // `working` is still not settable: the Host lands it on delivery.
    expect(tool.description).toContain('`working` is not settable')
    const parameters = tool.parameters as { properties?: Record<string, { enum?: string[] }>; required?: string[] }
    expect(parameters.properties?.status?.enum).toEqual(['busy', 'idle', 'waiting', 'free'])
    expect(parameters.required).toEqual(['status'])
  })
})

describe('team_agree_agent_free decides a pending request', () => {
  it('a granted decision renders the member, the outcome, and the resulting free status', () => {
    const text = renderText(tools.get('team_agree_agent_free')!, { member: 'member:agent-asker', decision: 'agree' },
      { decision: 'granted', memberId: 'member:agent-asker', handle: 'asker', status: 'free' })
    expect(text).toContain("Committed — @asker's free request granted")
    expect(text).toContain('@asker is now free')
    expect(text).not.toContain('denied')
  })

  it('a denied decision renders idle and the keep-working discipline', () => {
    const text = renderText(tools.get('team_agree_agent_free')!, { member: 'member:agent-asker', decision: 'deny' },
      { decision: 'denied', memberId: 'member:agent-asker', handle: 'asker', status: 'idle' })
    expect(text).toContain("Committed — @asker's free request denied")
    expect(text).toContain('@asker is now idle')
    expect(text).toContain('keeps working')
    expect(occurrences(text, 'Committed')).toBe(1)
  })

  it('execute forwards the agree/deny decision verbatim and renders the committed outcome', async () => {
    const calls: unknown[] = []
    const host = {
      ...baseHost,
      agreeAgentFreeForAgent: async (_agent: unknown, request: { decision: string }) => {
        calls.push(request)
        return { kind: 'committed', receipt: { occurredAt: '2026-11-20T00:00:00.000Z' }, member: { ...member, workStatus: 'free' }, decision: 'granted' }
      },
    }
    const agent = stubAgent(host)
    const value = await tools.get('team_agree_agent_free')!.execute({ member: member.memberId, decision: 'agree' }, exec(agent))
    expect(calls).toEqual([{
      requestId: 'agent-team:tool:session:stub:stub-call', workspaceId: 'workspace:alpha',
      memberId: member.memberId, decision: 'agree',
    }])
    expect(value).toMatchObject({ decision: 'granted', handle: 'asker', status: 'free' })
  })

  it('a non-leader caller surfaces the ledger refusal verbatim as the tool error', async () => {
    const host = {
      ...baseHost,
      agreeAgentFreeForAgent: async () => {
        throw new Error("only the Human or the designated Team leader can decide a Member's free request")
      },
    }
    await expect(tools.get('team_agree_agent_free')!.execute({ member: member.memberId, decision: 'deny' }, exec(stubAgent(host))))
      .rejects.toThrow("only the Human or the designated Team leader can decide a Member's free request")
  })

  it('missing member and a decision outside the agree/deny pair refuse before any Host call', async () => {
    const host = { ...baseHost, agreeAgentFreeForAgent: async () => { throw new Error('the Host must not be reached') } }
    const agent = stubAgent(host)
    // The declared schema refuses the malformed shapes before the body runs.
    await expect(tools.get('team_agree_agent_free')!.execute({ decision: 'agree' }, exec(agent)))
      .rejects.toThrow('missing required property "member"')
    await expect(tools.get('team_agree_agent_free')!.execute({ member: member.memberId, decision: 'granted' }, exec(agent)))
      .rejects.toThrow('must be one of')
  })

  it('the description states the leader-only tool authority, the Web Client path, and the denied discipline', () => {
    const tool = tools.get('team_agree_agent_free')!
    expect(tool.description).toContain('designated leader')
    expect(tool.description).toContain('Web Client')
    expect(tool.description).toContain('keeps working')
    const parameters = tool.parameters as { properties?: Record<string, { enum?: string[] }>; required?: string[] }
    expect(parameters.required).toEqual(expect.arrayContaining(['member', 'decision']))
    expect(parameters.properties?.decision?.enum).toEqual(['agree', 'deny'])
  })
})
