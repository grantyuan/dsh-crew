import { describe, expect, it } from 'vitest'
import type { ToolCallId } from '@deepseek-ai/dsh-llm'
import { renderText, teamTools } from './render-text.ts'
import type { TeamToolAgent } from '../src/host-access.ts'

const tools = teamTools()
const member = { memberId: 'member:topic-agent', handle: 'topic-agent', sessionId: 'session:topic-agent', state: 'enabled' }
const subscription = {
  memberId: member.memberId,
  handle: member.handle,
  topic: 'software.base.release',
  description: 'compatibility tests',
  subscribedAt: '2026-11-27T00:00:00.000Z',
  updatedAt: '2026-11-27T00:00:00.000Z',
}
const broadcast = {
  broadcastId: 'operation:topic-publish',
  sequence: 12,
  occurredAt: '2026-11-27T00:01:00.000Z',
  sourceWorkspaceId: 'workspace:alpha',
  publisherMemberId: 'member:publisher',
  topic: subscription.topic,
  body: 'v2.0.0\nRun the compatibility suite.',
  recipientMemberIds: [member.memberId],
}

function stubAgent(host: Record<string, unknown>): TeamToolAgent {
  return { id: member.sessionId, ctx: { get: (name: string) => name === 'agentTeam' ? host : undefined } } as unknown as TeamToolAgent
}

function exec(agent: TeamToolAgent, callId = 'topic-call'): never {
  return { agent, callId: callId as ToolCallId } as never
}

function topicTool() {
  const tool = tools.get('team_topic')
  if (tool === undefined) throw new Error('team_topic is not registered')
  return tool
}

const baseHost = {
  memberForAgent: () => member,
  workspacesForAgent: () => [{ workspaceId: 'workspace:alpha' }],
}

describe('team_topic Member actions', () => {
  it('lists the global Topic directory with subscriber identities and descriptions', async () => {
    const calls: unknown[] = []
    const host = {
      ...baseHost,
      topicsForAgent: (_agent: unknown, request: unknown) => {
        calls.push(request)
        return { items: [{ topic: subscription.topic, subscriptions: [subscription], latestBroadcast: broadcast }], nextCursor: 'next-page' }
      },
    }
    const value = await topicTool().execute({ action: 'list', cursor: 'page-one', limit: 20 }, exec(stubAgent(host)))
    expect(calls).toEqual([{ cursor: 'page-one', limit: 20 }])
    expect(value).toMatchObject({ action: 'list', nextCursor: 'next-page', items: [{ topic: subscription.topic }] })
    const text = renderText(topicTool(), { action: 'list' }, value)
    expect(text).toContain('software.base.release')
    expect(text).toContain('@topic-agent (member:topic-agent)')
    expect(text).toContain('compatibility tests')
    expect(text).toContain('nextCursor: next-page')
  })

  it('subscribes once per Member and updates the description through the Host', async () => {
    const calls: unknown[] = []
    const host = {
      ...baseHost,
      subscribeTopicForAgent: async (_agent: unknown, request: unknown) => {
        calls.push(request)
        return { receipt: { operationId: 'operation:sub', sequence: 10 }, subscription, active: true }
      },
    }
    const value = await topicTool().execute({ action: 'sub', topic: subscription.topic, description: subscription.description }, exec(stubAgent(host)))
    expect(calls).toEqual([{
      requestId: 'agent-team:tool:session:topic-agent:topic-call',
      topic: subscription.topic,
      description: subscription.description,
    }])
    expect(value).toMatchObject({ action: 'sub', active: true, subscription: { memberId: member.memberId } })
    expect(renderText(topicTool(), { action: 'sub' }, value)).toContain('Subscribed to software.base.release')
  })

  it('unsubscribes without inventing a Workspace or actor', async () => {
    const calls: unknown[] = []
    const host = {
      ...baseHost,
      unsubscribeTopicForAgent: async (_agent: unknown, request: unknown) => {
        calls.push(request)
        return { memberId: member.memberId, topic: subscription.topic, active: false }
      },
    }
    const value = await topicTool().execute({ action: 'unsub', topic: subscription.topic }, exec(stubAgent(host)))
    expect(calls).toEqual([{
      requestId: 'agent-team:tool:session:topic-agent:topic-call',
      topic: subscription.topic,
    }])
    expect(value).toMatchObject({ action: 'unsub', active: false, topic: subscription.topic })
  })

  it('publishes from the sole participation and returns the durable recipient snapshot', async () => {
    const calls: unknown[] = []
    const host = {
      ...baseHost,
      publishTopicForAgent: async (_agent: unknown, request: unknown) => {
        calls.push(request)
        return { receipt: { operationId: broadcast.broadcastId, sequence: broadcast.sequence }, broadcast, recipientCount: 1 }
      },
    }
    const value = await topicTool().execute({ action: 'pub', topic: subscription.topic, body: broadcast.body }, exec(stubAgent(host)))
    expect(calls).toEqual([{
      requestId: 'agent-team:tool:session:topic-agent:topic-call',
      workspaceId: 'workspace:alpha',
      topic: subscription.topic,
      body: broadcast.body,
    }])
    expect(value).toMatchObject({ action: 'pub', broadcastId: broadcast.broadcastId, sequence: 12, recipientCount: 1 })
    const text = renderText(topicTool(), { action: 'pub' }, value)
    expect(text).toContain('Published software.base.release')
    expect(text).toContain('1 recipient(s)')
  })

  it('requires an explicit source Workspace when the Member participates in more than one', async () => {
    const host = {
      ...baseHost,
      workspacesForAgent: () => [{ workspaceId: 'workspace:alpha' }, { workspaceId: 'workspace:beta' }],
      publishTopicForAgent: async () => { throw new Error('the Host must not be reached') },
    }
    await expect(topicTool().execute({ action: 'pub', topic: subscription.topic, body: 'release' }, exec(stubAgent(host))))
      .rejects.toThrow(/workspace is required/)
  })

  it('polls durable events and renders the body as plain text with at-least-once ack guidance', async () => {
    const calls: unknown[] = []
    const host = {
      ...baseHost,
      pollTopicEventsForAgent: (_agent: unknown, request: unknown) => {
        calls.push(request)
        return { cursor: 0, nextCursor: 12, events: [{ broadcast, cursor: 12 }], hasMore: false }
      },
    }
    const value = await topicTool().execute({ action: 'poll', after: 0, limit: 10 }, exec(stubAgent(host)))
    expect(calls).toEqual([{ after: 0, limit: 10 }])
    expect(value).toMatchObject({ action: 'poll', cursor: 0, nextCursor: 12, hasMore: false })
    const text = renderText(topicTool(), { action: 'poll' }, value)
    expect(text).toContain('sequence 12')
    expect(text).toContain('software.base.release')
    expect(text).toContain(`Body:\n${broadcast.body}`)
    expect(text).toContain('at-least-once')
    expect(text).toContain('team_topic action=ack throughSequence=12')
  })

  it('acknowledges only the calling Member cursor', async () => {
    const calls: unknown[] = []
    const host = {
      ...baseHost,
      ackTopicEventsForAgent: async (_agent: unknown, request: unknown) => {
        calls.push(request)
        return { receipt: { operationId: 'operation:ack', sequence: 13 }, throughSequence: 12 }
      },
    }
    const value = await topicTool().execute({ action: 'ack', throughSequence: 12 }, exec(stubAgent(host)))
    expect(calls).toEqual([{
      requestId: 'agent-team:tool:session:topic-agent:topic-call',
      throughSequence: 12,
    }])
    expect(value).toMatchObject({ action: 'ack', throughSequence: 12 })
  })

  it('rejects fields that belong to another action before reaching the Host', async () => {
    const host = {
      ...baseHost,
      topicsForAgent: () => { throw new Error('the Host must not be reached') },
      subscribeTopicForAgent: async () => { throw new Error('the Host must not be reached') },
      unsubscribeTopicForAgent: async () => { throw new Error('the Host must not be reached') },
      publishTopicForAgent: async () => { throw new Error('the Host must not be reached') },
      pollTopicEventsForAgent: () => { throw new Error('the Host must not be reached') },
      ackTopicEventsForAgent: async () => { throw new Error('the Host must not be reached') },
    }
    const agent = stubAgent(host)
    await expect(topicTool().execute({ action: 'list', topic: subscription.topic }, exec(agent))).rejects.toThrow(/action=list.*topic/)
    await expect(topicTool().execute({ action: 'sub', topic: subscription.topic, description: 'tests', body: 'wrong' }, exec(agent))).rejects.toThrow(/action=sub.*body/)
    await expect(topicTool().execute({ action: 'unsub', topic: subscription.topic, workspace: 'workspace:alpha' }, exec(agent))).rejects.toThrow(/action=unsub.*workspace/)
    await expect(topicTool().execute({ action: 'pub', topic: subscription.topic, body: 'release', after: 1 }, exec(agent))).rejects.toThrow(/action=pub.*after/)
    await expect(topicTool().execute({ action: 'poll', throughSequence: 12 }, exec(agent))).rejects.toThrow(/action=poll.*throughSequence/)
    await expect(topicTool().execute({ action: 'ack', throughSequence: 12, limit: 10 }, exec(agent))).rejects.toThrow(/action=ack.*limit/)
  })

  it('requires each action-specific field and refuses a missing Agent session', async () => {
    const agent = stubAgent(baseHost)
    await expect(topicTool().execute({ action: 'sub', description: 'tests' }, exec(agent))).rejects.toThrow(/requires topic/)
    await expect(topicTool().execute({ action: 'sub', topic: subscription.topic }, exec(agent))).rejects.toThrow(/requires description/)
    await expect(topicTool().execute({ action: 'pub', topic: subscription.topic }, exec(agent))).rejects.toThrow(/requires body/)
    await expect(topicTool().execute({ action: 'ack' }, exec(agent))).rejects.toThrow(/requires throughSequence/)
    await expect(topicTool().execute({ action: 'list' }, { callId: 'no-agent' as ToolCallId } as never)).rejects.toThrow(/requires an Agent session/)
  })

  it('documents global opt-in delivery, public visibility, and durable catch-up', () => {
    const tool = topicTool()
    expect(tool.description).toContain('global')
    expect(tool.description).toContain('subscribe')
    expect(tool.description).toContain('at-least-once')
    expect(tool.description).toContain('ack')
    const parameters = tool.parameters as { properties?: Record<string, { enum?: string[] }>; required?: string[] }
    expect(parameters.required).toEqual(['action'])
    expect(parameters.properties?.action?.enum).toEqual(['list', 'sub', 'unsub', 'pub', 'poll', 'ack'])
  })
})
