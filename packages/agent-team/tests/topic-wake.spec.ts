import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import type { Agent, AgentHandle } from '@deepseek-ai/dsh-agent'
import Storage from '@deepseek-ai/dsh-storage'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import { SessionId } from '@deepseek-ai/dsh-session'
import { DomainFacility } from '@deepseek-ai/dsh-storage-domain'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import AgentTeam from '../src/index.ts'
import { toolsFake } from './helpers/tools-fake.ts'
import { AgentTeamLedger, agentTeamHumanActor } from '../src/ledger.ts'
import type { AgentTeamAgentMember, AgentTeamMemberId, AgentTeamRequestId, AgentTeamTopicName } from '../src/types.ts'
import { MemoryMediaPool, MemoryStorageBackend } from './helpers/memory-backend.ts'

const cleanups: Array<() => Promise<void>> = []
const alpha = WorkspaceId('workspace:alpha')
const beta = WorkspaceId('workspace:beta')
const requestId = (value: string): AgentTeamRequestId => value as AgentTeamRequestId
const topic = 'software.base.release' as AgentTeamTopicName

afterEach(async () => {
  await Promise.all(cleanups.splice(0).map(cleanup => cleanup()))
})

interface FakeAgent {
  readonly agent: Agent
  readonly followup: ReturnType<typeof vi.fn>
  readonly steer: ReturnType<typeof vi.fn>
  setStatus(status: 'idle' | 'running'): void
}

function fakeAgent(member: AgentTeamAgentMember): FakeAgent {
  const state = { status: 'idle' as 'idle' | 'running' }
  const followup = vi.fn()
  const steer = vi.fn()
  const agent = {
    id: member.sessionId,
    session: { id: member.sessionId },
    get status() { return state.status },
    inbox: { nextTurn: [], nextStep: [] },
    followup,
    steer,
  } as unknown as Agent
  return { agent, followup, steer, setStatus: status => { state.status = status } }
}

async function harness(pool = new MemoryMediaPool()) {
  const ctx = new Context()
  await ctx.plugin(Storage)
  ctx.storage.backend.register('memory', new MemoryStorageBackend(pool))
  const facility = new DomainFacility(ctx, { backend: 'memory', routes: {} })
  ctx.storage.mount('domain', facility)
  ctx.provide('storageDomain', facility)
  ctx.provide('workspaceRegistry', {
    get: (id: WorkspaceId) => [alpha, beta].includes(id) ? { id, path: process.cwd(), attachSession: async () => {} } : undefined,
    list: () => [alpha, beta].map(id => ({ id, path: process.cwd() })),
    archiveSession: async () => {},
  })
  ctx.provide('agents', { create: async () => { throw new Error('unused') }, resume: async () => { throw new Error('unused') } })
  ctx.provide('agentDefaultModel', { currentSelection: () => ({ provider: 'mock', model: 'mock' }) })
  ctx.provide('agentPresets', { mount: async () => { throw new Error('unused') } })
  ctx.provide('tools', toolsFake())
  ctx.provide('systemPrompt', { assemble: async () => ({ sections: [], contexts: [], tools: [], variables: {} }) })
  ctx.provide('sessionPersistence', { list: async () => [] })
  await ctx.plugin(PersistedSessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  const fiber = await ctx.plugin(AgentTeam)
  const cleanup = async (): Promise<void> => { await fiber.dispose(); await facility.closeAll() }
  cleanups.push(cleanup)
  const ledger = (ctx.agentTeam as unknown as { ledger: AgentTeamLedger }).ledger
  return { ctx, host: ctx.agentTeam, ledger, cleanup }
}

async function addMember(ledger: AgentTeamLedger, handle: string, workspaceId = alpha, external = false) {
  const memberId = `member:${handle}` as AgentTeamMemberId
  const member: AgentTeamAgentMember = {
    memberId,
    sessionId: SessionId(`session:${handle}`),
    workspaceId,
    handle,
    description: `${handle} work`,
    presetId: 'team-member',
    privateMemoryPath: `/tmp/${handle}`,
    state: 'enabled',
    ...(external ? { external: true } : {}),
  }
  await ledger.addMember({
    requestId: requestId(`add:${handle}`), actor: agentTeamHumanActor(), workspaceId, member,
    handle, description: member.description, presetId: member.presetId, channelRefs: [],
  })
  return member
}

function attach(host: AgentTeam, member: AgentTeamAgentMember, fake: FakeAgent): void {
  const handles = (host as unknown as { handles: Map<AgentTeamMemberId, AgentHandle> }).handles
  handles.set(member.memberId, { agent: fake.agent, dispose: vi.fn() } as unknown as AgentHandle)
}

async function subscribe(ledger: AgentTeamLedger, member: AgentTeamAgentMember): Promise<void> {
  await ledger.subscribeTopic({
    requestId: requestId(`sub:${member.handle}`),
    actor: { kind: 'member', memberId: member.memberId, handle: member.handle },
    topic,
    description: 'compatibility tests',
  })
}

function publish(host: AgentTeam, publisher: FakeAgent, body = 'v2.0.0', id = 'pub:1') {
  return host.publishTopicForAgent(publisher.agent, {
    requestId: requestId(id), workspaceId: alpha, topic, body,
  })
}

describe('AgentTeam Human Topic Remote', () => {
  it('reads the global directory and filtered broadcasts without a Workspace selector', async () => {
    const { host, ledger } = await harness()
    const publisherMember = await addMember(ledger, 'publisher')
    const subscriberMember = await addMember(ledger, 'subscriber', beta)
    const publisher = fakeAgent(publisherMember)
    attach(host, publisherMember, publisher)
    await subscribe(ledger, subscriberMember)
    await publish(host, publisher, '<script>alert(1)</script>')
    const remotes = host as unknown as {
      topics(request: { limit?: number }): { items: Array<{ topic: string; subscriptions: Array<{ handle: string; memberId: string; description: string }> }> }
      topicBroadcasts(request: { topic?: string; recipientMemberId?: string; sourceWorkspaceId?: string; from?: string; to?: string; limit?: number }): { items: Array<{ body: string; sourceWorkspaceId: string }>; hasMore: boolean }
    }

    expect(remotes.topics({ limit: 10 })).toEqual({ items: [{
      topic,
      subscriptions: [{ memberId: subscriberMember.memberId, handle: 'subscriber', topic, description: 'compatibility tests', subscribedAt: expect.any(String), updatedAt: expect.any(String) }],
      latestBroadcast: expect.objectContaining({ body: '<script>alert(1)</script>', sourceWorkspaceId: alpha }),
    }] })
    expect(remotes.topicBroadcasts({ topic, recipientMemberId: subscriberMember.memberId, sourceWorkspaceId: alpha, from: '2026-01-01T00:00:00.000Z', to: '2027-01-01T00:00:00.000Z', limit: 1 }).items)
      .toEqual([expect.objectContaining({ body: '<script>alert(1)</script>', sourceWorkspaceId: alpha })])
    expect(() => remotes.topicBroadcasts({ recipientMemberId: 'member:aaaaaa' as AgentTeamMemberId })).toThrow(/unknown Agent Member ref/)
  })

  it('revokes one Member subscription as the Human and emits only the committed receipt', async () => {
    const { host, ledger } = await harness()
    const subscriberMember = await addMember(ledger, 'subscriber', beta)
    await subscribe(ledger, subscriberMember)
    const publisherMember = await addMember(ledger, 'publisher')
    const publisher = fakeAgent(publisherMember)
    attach(host, publisherMember, publisher)
    await publish(host, publisher, 'before revocation')
    const emit = vi.spyOn(host as unknown as { emitCommitted(receipt: unknown): void }, 'emitCommitted')
    const revoke = (host as unknown as { revokeTopicSubscription(request: { requestId: string; memberId: string; topic: string }): Promise<{ active: boolean; receipt?: unknown }> }).revokeTopicSubscription.bind(host)

    await expect(revoke({ requestId: 'revoke:1', memberId: subscriberMember.memberId, topic })).resolves.toMatchObject({ active: false, receipt: expect.any(Object) })
    expect(ledger.topics().items[0]?.subscriptions).toEqual([])
    expect(emit).toHaveBeenCalledTimes(1)
    await expect(revoke({ requestId: 'revoke:1', memberId: subscriberMember.memberId, topic })).resolves.toMatchObject({ active: false })
    expect(emit).toHaveBeenCalledTimes(1)
  })

  it('does not expose Human subscribe, publish, poll, or ack methods', async () => {
    const { host } = await harness()
    const remotes = host as unknown as Record<string, unknown>
    expect(remotes).not.toHaveProperty('subscribeTopicForClient')
    expect(remotes).not.toHaveProperty('publishTopicForClient')
    expect(remotes).not.toHaveProperty('pollTopicEventsForClient')
    expect(remotes).not.toHaveProperty('ackTopicEventsForClient')
  })
})

describe('AgentTeam local Topic wake', () => {
  it('wakes a subscribed local Member once and leaves an unsubscribed Member alone', async () => {
    const { host, ledger } = await harness()
    const publisherMember = await addMember(ledger, 'publisher')
    const subscriberMember = await addMember(ledger, 'subscriber', beta)
    const otherMember = await addMember(ledger, 'other', beta)
    const publisher = fakeAgent(publisherMember)
    const subscriber = fakeAgent(subscriberMember)
    const other = fakeAgent(otherMember)
    attach(host, publisherMember, publisher)
    attach(host, subscriberMember, subscriber)
    attach(host, otherMember, other)
    await subscribe(ledger, subscriberMember)

    await publish(host, publisher, 'v2.0.0')
    await publish(host, publisher, 'v2.0.0')

    expect(subscriber.followup).toHaveBeenCalledTimes(1)
    expect(subscriber.steer).not.toHaveBeenCalled()
    expect(other.followup).not.toHaveBeenCalled()
    expect(other.steer).not.toHaveBeenCalled()
    const notice = JSON.stringify(subscriber.followup.mock.calls[0]?.[0])
    expect(notice).toContain('team_topic')
    expect(notice).toContain('poll')
    expect(notice).not.toContain('v2.0.0')
  })

  it('deduplicates a Member participating in multiple Workspaces', async () => {
    const { host, ledger } = await harness()
    const publisherMember = await addMember(ledger, 'publisher')
    const subscriberMember = await addMember(ledger, 'subscriber', beta)
    const publisher = fakeAgent(publisherMember)
    const subscriber = fakeAgent(subscriberMember)
    attach(host, publisherMember, publisher)
    attach(host, subscriberMember, subscriber)
    await subscribe(ledger, subscriberMember)
    await ledger.joinWorkspace({ requestId: requestId('join:alpha'), actor: agentTeamHumanActor(), memberId: subscriberMember.memberId, workspaceId: alpha })

    await publish(host, publisher)

    expect(subscriber.followup).toHaveBeenCalledTimes(1)
    expect(subscriber.steer).not.toHaveBeenCalled()
  })

  it('steers a running Member and keeps a failed wake pollable', async () => {
    const { host, ledger, ctx } = await harness()
    const publisherMember = await addMember(ledger, 'publisher')
    const subscriberMember = await addMember(ledger, 'subscriber', beta)
    const publisher = fakeAgent(publisherMember)
    const subscriber = fakeAgent(subscriberMember)
    subscriber.setStatus('running')
    subscriber.steer.mockImplementation(() => { throw new Error('wake failed') })
    attach(host, publisherMember, publisher)
    attach(host, subscriberMember, subscriber)
    await subscribe(ledger, subscriberMember)
    const warning = vi.spyOn(ctx.logger, 'warn')

    await expect(publish(host, publisher, 'still durable')).resolves.toMatchObject({ recipientCount: 1 })

    expect(subscriber.steer).toHaveBeenCalledTimes(1)
    expect(subscriber.followup).not.toHaveBeenCalled()
    expect(warning).toHaveBeenCalledWith(expect.stringContaining('wake failed'))
    ;(host as unknown as { recoverTopicWakes(): void }).recoverTopicWakes()
    expect(subscriber.steer).toHaveBeenCalledTimes(2)
    expect(subscriber.followup).not.toHaveBeenCalled()
    const events = host.pollTopicEventsForAgent(subscriber.agent)
    expect(events.events).toHaveLength(1)
    expect(events.events[0]?.broadcast.body).toBe('still durable')
  })

  it('does not wake stopped, archived, or external Members', async () => {
    const { host, ledger } = await harness()
    const publisherMember = await addMember(ledger, 'publisher')
    const stoppedMember = await addMember(ledger, 'stopped', beta)
    const archivedMember = await addMember(ledger, 'archived', beta)
    const externalMember = await addMember(ledger, 'external', beta, true)
    const publisher = fakeAgent(publisherMember)
    const stopped = fakeAgent(stoppedMember)
    const archived = fakeAgent(archivedMember)
    const external = fakeAgent(externalMember)
    attach(host, publisherMember, publisher)
    attach(host, stoppedMember, stopped)
    attach(host, archivedMember, archived)
    attach(host, externalMember, external)
    for (const member of [stoppedMember, archivedMember, externalMember]) await subscribe(ledger, member)
    await ledger.changeMemberStopState({ requestId: requestId('stop:stopped'), actor: agentTeamHumanActor(), workspaceId: beta, memberId: stoppedMember.memberId, action: 'stop-now' })
    await ledger.archiveMember({ requestId: requestId('archive:archived'), actor: agentTeamHumanActor(), memberId: archivedMember.memberId })

    await publish(host, publisher)

    for (const fake of [stopped, archived, external]) {
      expect(fake.followup).not.toHaveBeenCalled()
      expect(fake.steer).not.toHaveBeenCalled()
    }
  })

  it('recovers the latest unacknowledged broadcast once after a process restart', async () => {
    const pool = new MemoryMediaPool()
    const first = await harness(pool)
    const firstCleanup = first.cleanup
    const publisherMember = await addMember(first.ledger, 'publisher')
    const subscriberMember = await addMember(first.ledger, 'subscriber', beta)
    const publisher = fakeAgent(publisherMember)
    attach(first.host, publisherMember, publisher)
    await subscribe(first.ledger, subscriberMember)
    await publish(first.host, publisher, 'offline release')
    await firstCleanup()
    cleanups.splice(cleanups.indexOf(firstCleanup), 1)

    const second = await harness(pool)
    const subscriber = fakeAgent(subscriberMember)
    attach(second.host, subscriberMember, subscriber)
    const recover = (second.host as unknown as { recoverTopicWakes(): void }).recoverTopicWakes
    recover.call(second.host)
    recover.call(second.host)

    expect(subscriber.followup).toHaveBeenCalledTimes(1)
    expect(subscriber.steer).not.toHaveBeenCalled()
    expect(JSON.stringify(subscriber.followup.mock.calls[0]?.[0])).not.toContain('offline release')
  })

  it('does not recover a Topic notice after acknowledgement', async () => {
    const { host, ledger } = await harness()
    const publisherMember = await addMember(ledger, 'publisher')
    const subscriberMember = await addMember(ledger, 'subscriber', beta)
    const publisher = fakeAgent(publisherMember)
    const subscriber = fakeAgent(subscriberMember)
    attach(host, publisherMember, publisher)
    attach(host, subscriberMember, subscriber)
    await subscribe(ledger, subscriberMember)
    const published = await publish(host, publisher)
    await host.ackTopicEventsForAgent(subscriber.agent, {
      requestId: requestId('ack:subscriber'), throughSequence: published.broadcast.sequence,
    })
    subscriber.followup.mockClear()
    ;(host as unknown as { lastTopicNoticeSequence: Map<AgentTeamMemberId, number> }).lastTopicNoticeSequence.clear()

    ;(host as unknown as { recoverTopicWakes(): void }).recoverTopicWakes()

    expect(subscriber.followup).not.toHaveBeenCalled()
    expect(subscriber.steer).not.toHaveBeenCalled()
  })

  it('does not create Thread Inbox facts or unread work', async () => {
    const { host, ledger, ctx } = await harness()
    const publisherMember = await addMember(ledger, 'publisher')
    const subscriberMember = await addMember(ledger, 'subscriber', beta)
    const publisher = fakeAgent(publisherMember)
    const subscriber = fakeAgent(subscriberMember)
    attach(host, publisherMember, publisher)
    attach(host, subscriberMember, subscriber)
    await subscribe(ledger, subscriberMember)
    const before = ctx.agentTeam.inbox({ workspaceId: beta })

    await publish(host, publisher)

    expect(ctx.agentTeam.inbox({ workspaceId: beta })).toEqual(before)
    expect(ledger.notificationFacts(subscriberMember.memberId)).toEqual([])
  })
})
