import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Storage from '@deepseek-ai/dsh-storage'
import { DomainFacility } from '@deepseek-ai/dsh-storage-domain'
import type { KvTable } from '@deepseek-ai/dsh-storage-domain'
import { SessionId } from '@deepseek-ai/dsh-session'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { MemoryMediaPool, MemoryStorageBackend } from './helpers/memory-backend.ts'
import { AgentTeamLedger, agentTeamHumanActor } from '../src/ledger.ts'
import { agentTeamDomainSpec } from '../src/spec.ts'
import type {
  AgentTeamMemberActor,
  AgentTeamMemberId,
  AgentTeamOperation,
  AgentTeamOperationId,
  AgentTeamRequestId,
  AgentTeamTopicBroadcast,
  AgentTeamTopicName,
} from '../src/types.ts'

const cleanups: Array<() => Promise<void>> = []
const alpha = WorkspaceId('workspace:alpha')
const beta = WorkspaceId('workspace:beta')
const requestId = (value: string): AgentTeamRequestId => value as AgentTeamRequestId
const topic = (value: string): AgentTeamTopicName => value as AgentTeamTopicName
const human = agentTeamHumanActor()

afterEach(async () => {
  await Promise.all(cleanups.splice(0).map(cleanup => cleanup()))
})

async function openLedger() {
  let tick = 0
  const ctx = new Context()
  await ctx.plugin(Storage)
  ctx.storage.backend.register('memory', new MemoryStorageBackend(new MemoryMediaPool()))
  const facility = new DomainFacility(ctx, { backend: 'memory', routes: {} })
  ctx.storage.mount('domain', facility)
  ctx.provide('storageDomain', facility)
  cleanups.push(async () => { await facility.closeAll() })
  const domain = await ctx.storageDomain.open(agentTeamDomainSpec)
  const table = domain.table('operations') as unknown as KvTable<AgentTeamOperationId, AgentTeamOperation>
  const ledger = new AgentTeamLedger(table, { occurredAt: () => new Date(Date.UTC(2026, 0, 1, 0, 0, tick++)).toISOString() })
  return { ledger, table }
}

function actor(memberId: string): AgentTeamMemberActor {
  return { kind: 'member', memberId: memberId as AgentTeamMemberId, handle: memberId.slice('member:'.length) }
}

async function addMember(ledger: AgentTeamLedger, name: string, workspaceId = alpha): Promise<AgentTeamMemberActor> {
  const memberId = `member:${name}` as AgentTeamMemberId
  await ledger.addMember({
    requestId: requestId(`add:${name}`), actor: human, workspaceId, handle: name,
    description: `${name} work`, presetId: 'team-member', channelRefs: [],
    member: {
      memberId, sessionId: SessionId(`session:${name}`), workspaceId, handle: name,
      description: `${name} work`, presetId: 'team-member', privateMemoryPath: `/tmp/${name}`, state: 'enabled',
    },
  })
  return actor(memberId)
}

async function seed() {
  const opened = await openLedger()
  await opened.ledger.initialize()
  const publisher = await addMember(opened.ledger, 'publisher', alpha)
  const subscriber = await addMember(opened.ledger, 'subscriber', beta)
  const other = await addMember(opened.ledger, 'other', beta)
  return { ...opened, publisher, subscriber, other }
}

describe('AgentTeam Topic ledger', () => {
  it('keeps one global subscription per Member and exposes its description', async () => {
    const { ledger, subscriber } = await seed()
    await ledger.subscribeTopic({ requestId: requestId('sub:1'), actor: subscriber, topic: topic('software.base.release'), description: 'compatibility tests' })
    const updated = await ledger.subscribeTopic({ requestId: requestId('sub:2'), actor: subscriber, topic: topic('software.base.release'), description: 'upgrade tests' })

    expect(updated.value.subscription).toMatchObject({ memberId: subscriber.memberId, description: 'upgrade tests' })
    expect(ledger.topics().items).toEqual([expect.objectContaining({
      topic: 'software.base.release',
      subscriptions: [expect.objectContaining({ memberId: subscriber.memberId, description: 'upgrade tests' })],
    })])
  })

  it('freezes recipients at publish time and deduplicates the source Workspace', async () => {
    const { ledger, publisher, subscriber } = await seed()
    await ledger.subscribeTopic({ requestId: requestId('sub:1'), actor: subscriber, topic: topic('software.base.release'), description: 'tests' })
    await ledger.subscribeTopic({ requestId: requestId('sub:2'), actor: publisher, topic: topic('software.base.release'), description: 'maintainer' })
    await ledger.joinWorkspace({ requestId: requestId('join:alpha'), actor: human, memberId: subscriber.memberId, workspaceId: alpha })

    const published = await ledger.publishTopic({ requestId: requestId('pub:1'), actor: publisher, workspaceId: alpha, topic: topic('software.base.release'), body: 'v2.0.0' })
    expect(published.value.recipientCount).toBe(2)
    expect(published.value.broadcast.recipientMemberIds).toEqual([subscriber.memberId, publisher.memberId])
    expect(published.value.broadcast.broadcastId).toBe(published.value.receipt.operationId)

    await ledger.unsubscribeTopic({ requestId: requestId('unsub:1'), actor: subscriber, topic: topic('software.base.release') })
    const next = await ledger.publishTopic({ requestId: requestId('pub:2'), actor: publisher, workspaceId: alpha, topic: topic('software.base.release'), body: 'v2.0.1' })
    expect(next.value.broadcast.recipientMemberIds).toEqual([publisher.memberId])
  })

  it('does not backfill old broadcasts and retains deliveries after unsubscribe', async () => {
    const { ledger, publisher, subscriber } = await seed()
    await ledger.subscribeTopic({ requestId: requestId('sub:1'), actor: subscriber, topic: topic('software.base.release'), description: 'tests' })
    const first = await ledger.publishTopic({ requestId: requestId('pub:1'), actor: publisher, workspaceId: alpha, topic: topic('software.base.release'), body: 'v2.0.0' })
    await ledger.unsubscribeTopic({ requestId: requestId('unsub:1'), actor: subscriber, topic: topic('software.base.release') })

    expect(ledger.pollTopicEvents(subscriber).events.map(event => event.broadcast.broadcastId)).toEqual([first.value.broadcast.broadcastId])
    await ledger.subscribeTopic({ requestId: requestId('sub:2'), actor: subscriber, topic: topic('software.base.release'), description: 'tests again' })
    expect(ledger.pollTopicEvents(subscriber).events.map(event => event.broadcast.broadcastId)).toEqual([first.value.broadcast.broadcastId])
  })

  it('publishes successfully without subscribers and rejects request collisions', async () => {
    const { ledger, publisher } = await seed()
    const request = { requestId: requestId('pub:empty'), actor: publisher, workspaceId: alpha, topic: topic('software.base.release'), body: 'v2.0.0' }
    const first = await ledger.publishTopic(request)
    const retry = await ledger.publishTopic(request)
    expect(first.value.recipientCount).toBe(0)
    expect(first.committed).toBe(true)
    expect(retry.committed).toBe(false)
    expect(retry.value.broadcast).toEqual(first.value.broadcast)
    await expect(ledger.publishTopic({ ...request, body: 'different' })).rejects.toThrow(/requestId.*collision|collision.*requestId/i)
    expect(ledger.topics().items[0]?.latestBroadcast?.body).toBe('v2.0.0')
  })

  it('advances a monotonic cursor and rejects backwards or future acknowledgements', async () => {
    const { ledger, publisher, subscriber } = await seed()
    await ledger.subscribeTopic({ requestId: requestId('sub:1'), actor: subscriber, topic: topic('software.base.release'), description: 'tests' })
    const first = await ledger.publishTopic({ requestId: requestId('pub:1'), actor: publisher, workspaceId: alpha, topic: topic('software.base.release'), body: 'one' })
    const second = await ledger.publishTopic({ requestId: requestId('pub:2'), actor: publisher, workspaceId: alpha, topic: topic('software.base.release'), body: 'two' })
    expect(ledger.pollTopicEvents(subscriber, { limit: 1 })).toMatchObject({ hasMore: true, nextCursor: first.value.broadcast.sequence })

    await ledger.ackTopicEvents({ requestId: requestId('ack:1'), actor: subscriber, throughSequence: first.value.broadcast.sequence })
    expect(ledger.pollTopicEvents(subscriber).events.map(event => event.broadcast.broadcastId)).toEqual([second.value.broadcast.broadcastId])
    await expect(ledger.ackTopicEvents({ requestId: requestId('ack:back'), actor: subscriber, throughSequence: first.value.broadcast.sequence - 1 })).rejects.toThrow(/backwards|cursor/i)
    await expect(ledger.ackTopicEvents({ requestId: requestId('ack:future'), actor: subscriber, throughSequence: ledger.currentSequence() + 1 })).rejects.toThrow(/tail|sequence/i)
  })

  it('rejects invalid topic, description, body, and pagination input', async () => {
    const { ledger, publisher, subscriber } = await seed()
    await expect(ledger.subscribeTopic({ requestId: requestId('sub:bad'), actor: subscriber, topic: topic('Bad Topic'), description: 'tests' })).rejects.toThrow(/topic/i)
    await expect(ledger.subscribeTopic({ requestId: requestId('sub:long'), actor: subscriber, topic: topic('software.base.release'), description: '界'.repeat(171) })).rejects.toThrow(/512/i)
    await expect(ledger.publishTopic({ requestId: requestId('pub:long'), actor: publisher, workspaceId: alpha, topic: topic('software.base.release'), body: '界'.repeat(2731) })).rejects.toThrow(/8192/i)
    expect(() => ledger.topics({ limit: 0 })).toThrow(/limit/i)
    expect(() => ledger.pollTopicEvents(subscriber, { after: -1 })).toThrow(/sequence|cursor/i)
  })

  it('keeps suspended and stopped subscribers eligible for future durable delivery', async () => {
    const { ledger, table, publisher, subscriber } = await seed()
    await ledger.subscribeTopic({ requestId: requestId('sub:lifecycle'), actor: subscriber, topic: topic('software.base.release'), description: 'tests' })
    await ledger.suspendMember({ requestId: requestId('suspend:subscriber'), actor: human, memberId: subscriber.memberId })
    const suspended = await ledger.publishTopic({ requestId: requestId('pub:suspended'), actor: publisher, workspaceId: alpha, topic: topic('software.base.release'), body: 'while suspended' })

    expect(suspended.value.broadcast.recipientMemberIds).toEqual([subscriber.memberId])
    await ledger.resumeMember({ requestId: requestId('resume:subscriber'), actor: human, memberId: subscriber.memberId })
    await ledger.changeMemberStopState({ requestId: requestId('stop:subscriber'), actor: human, workspaceId: beta, memberId: subscriber.memberId, action: 'stop-now' })
    const stopped = await ledger.publishTopic({ requestId: requestId('pub:stopped'), actor: publisher, workspaceId: alpha, topic: topic('software.base.release'), body: 'while stopped' })

    expect(stopped.value.broadcast.recipientMemberIds).toEqual([subscriber.memberId])
    expect(ledger.pollTopicEvents(subscriber).events.map(event => event.broadcast.body)).toEqual(['while suspended', 'while stopped'])
    const replayed = new AgentTeamLedger(table)
    expect(replayed.pollTopicEvents(subscriber)).toEqual(ledger.pollTopicEvents(subscriber))
  })

  it('durably reserves request ids for no-op unsubscriptions, revocations, and acknowledgements', async () => {
    const { ledger, table, publisher, subscriber } = await seed()
    const absent = topic('software.absent.release')
    const unsubscribed = await ledger.unsubscribeTopic({ requestId: requestId('unsub:noop'), actor: subscriber, topic: absent })
    expect(unsubscribed).toMatchObject({ committed: true, value: { active: false } })
    await expect(ledger.subscribeTopic({ requestId: requestId('unsub:noop'), actor: subscriber, topic: absent, description: 'conflict' })).rejects.toThrow(/collision/i)

    const revoked = await ledger.revokeTopicSubscription({ requestId: requestId('revoke:noop'), actor: human, memberId: subscriber.memberId, topic: absent })
    expect(revoked).toMatchObject({ committed: true, value: { active: false } })
    await expect(ledger.revokeTopicSubscription({ requestId: requestId('revoke:noop'), actor: human, memberId: publisher.memberId, topic: absent })).rejects.toThrow(/collision/i)

    const acknowledged = await ledger.ackTopicEvents({ requestId: requestId('ack:noop'), actor: subscriber, throughSequence: 0 })
    expect(acknowledged).toMatchObject({ committed: true, value: { throughSequence: 0 } })
    await expect(ledger.ackTopicEvents({ requestId: requestId('ack:noop'), actor: publisher, throughSequence: 0 })).rejects.toThrow(/collision/i)

    const replayed = new AgentTeamLedger(table)
    await expect(replayed.unsubscribeTopic({ requestId: requestId('unsub:noop'), actor: subscriber, topic: absent })).resolves.toMatchObject({ committed: false, value: { active: false } })
    await expect(replayed.revokeTopicSubscription({ requestId: requestId('revoke:noop'), actor: human, memberId: subscriber.memberId, topic: absent })).resolves.toMatchObject({ committed: false, value: { active: false } })
    await expect(replayed.ackTopicEvents({ requestId: requestId('ack:noop'), actor: subscriber, throughSequence: 0 })).resolves.toMatchObject({ committed: false, value: { throughSequence: 0 } })
    await expect(replayed.subscribeTopic({ requestId: requestId('unsub:noop'), actor: subscriber, topic: absent, description: 'conflict' })).rejects.toThrow(/collision/i)
  })

  it('excludes removed Members from future snapshots but keeps prior deliveries readable', async () => {
    const { ledger, publisher, subscriber } = await seed()
    await ledger.subscribeTopic({ requestId: requestId('sub:1'), actor: subscriber, topic: topic('software.base.release'), description: 'tests' })
    const first = await ledger.publishTopic({ requestId: requestId('pub:1'), actor: publisher, workspaceId: alpha, topic: topic('software.base.release'), body: 'one' })
    await ledger.removeMember({ requestId: requestId('remove:1'), actor: human, memberId: subscriber.memberId })
    const second = await ledger.publishTopic({ requestId: requestId('pub:2'), actor: publisher, workspaceId: alpha, topic: topic('software.base.release'), body: 'two' })

    expect(second.value.broadcast.recipientMemberIds).toEqual([])
    expect(ledger.pollTopicEvents(subscriber).events.map(event => event.broadcast.broadcastId)).toEqual([first.value.broadcast.broadcastId])
  })

  it('requires source Workspace participation without requiring recipient participation', async () => {
    const { ledger, publisher, subscriber } = await seed()
    await ledger.subscribeTopic({ requestId: requestId('sub:1'), actor: subscriber, topic: topic('software.base.release'), description: 'tests' })
    const gamma = WorkspaceId('workspace:gamma')
    await expect(ledger.publishTopic({ requestId: requestId('pub:no-access'), actor: publisher, workspaceId: gamma, topic: topic('software.base.release'), body: 'v2' })).rejects.toThrow(/workspace/i)
    const published = await ledger.publishTopic({ requestId: requestId('pub:cross'), actor: publisher, workspaceId: alpha, topic: topic('software.base.release'), body: 'v2' })
    expect(published.value.broadcast.recipientMemberIds).toEqual([subscriber.memberId])
  })

  it('replays subscriptions, broadcasts, and cursors from storage', async () => {
    const { ledger, table, publisher, subscriber } = await seed()
    await ledger.subscribeTopic({ requestId: requestId('sub:1'), actor: subscriber, topic: topic('software.base.release'), description: 'tests' })
    const published = await ledger.publishTopic({ requestId: requestId('pub:1'), actor: publisher, workspaceId: alpha, topic: topic('software.base.release'), body: 'v2.0.0' })
    await ledger.ackTopicEvents({ requestId: requestId('ack:1'), actor: subscriber, throughSequence: published.value.broadcast.sequence })

    const replayed = new AgentTeamLedger(table)
    expect(replayed.topics()).toEqual(ledger.topics())
    expect(replayed.pollTopicEvents(subscriber)).toEqual(ledger.pollTopicEvents(subscriber))
    expect(replayed.topicBroadcasts({ topic: topic('software.base.release') }).items).toEqual([published.value.broadcast])
  })

  it('allows only the Human to revoke a subscription and emits shared change scopes', async () => {
    const { ledger, publisher, subscriber, other } = await seed()
    const subscribed = await ledger.subscribeTopic({ requestId: requestId('sub:scope'), actor: subscriber, topic: topic('software.base.release'), description: 'tests' })
    const published = await ledger.publishTopic({ requestId: requestId('pub:scope'), actor: publisher, workspaceId: alpha, topic: topic('software.base.release'), body: 'v2' })
    const acknowledged = await ledger.ackTopicEvents({ requestId: requestId('ack:scope'), actor: subscriber, throughSequence: published.value.broadcast.sequence })

    expect(ledger.changeScopesOf(ledger.getOperation(subscribed.value.receipt!.operationId)!)).toEqual([{ kind: 'topics' }])
    expect(ledger.affectedMembersOf(ledger.getOperation(subscribed.value.receipt!.operationId)!)).toEqual([])
    expect(ledger.changeScopesOf(ledger.getOperation(published.value.receipt.operationId)!)).toEqual([{ kind: 'topics' }])
    expect(ledger.changeScopesOf(ledger.getOperation(acknowledged.value.receipt!.operationId)!)).toEqual([])
    await expect(ledger.revokeTopicSubscription({ requestId: requestId('revoke:denied'), actor: other as never, memberId: subscriber.memberId, topic: topic('software.base.release') })).rejects.toThrow(/Human|authority/i)

    const revoked = await ledger.revokeTopicSubscription({ requestId: requestId('revoke:1'), actor: human, memberId: subscriber.memberId, topic: topic('software.base.release') })
    expect(revoked.value.active).toBe(false)
    expect(ledger.topics().items[0]?.subscriptions).toEqual([])
    expect(ledger.pollTopicEvents(subscriber).events).toEqual([])
  })

  it('rejects malformed cursors and cross-action request id reuse without writing operations', async () => {
    const { ledger, subscriber } = await seed()
    const before = ledger.position()
    expect(() => ledger.topics({ cursor: 'not-a-cursor' })).toThrow(/cursor/i)
    expect(() => ledger.topicBroadcasts({ cursor: Buffer.from('{}').toString('base64url') })).toThrow(/cursor/i)
    await ledger.subscribeTopic({ requestId: requestId('sub:collision'), actor: subscriber, topic: topic('software.base.release'), description: 'tests' })
    const after = ledger.position()
    await expect(ledger.unsubscribeTopic({ requestId: requestId('sub:collision'), actor: subscriber, topic: topic('software.base.release') })).rejects.toThrow(/collision/i)
    expect(ledger.position()).toBe(after)
    expect(before).toBeLessThan(after)
  })

  it('returns stable paginated directory and broadcast pages', async () => {
    const { ledger, publisher, subscriber } = await seed()
    await ledger.subscribeTopic({ requestId: requestId('sub:1'), actor: subscriber, topic: topic('software.base.release'), description: 'tests' })
    await ledger.subscribeTopic({ requestId: requestId('sub:2'), actor: subscriber, topic: topic('software.other.release'), description: 'other' })
    await ledger.publishTopic({ requestId: requestId('pub:1'), actor: publisher, workspaceId: alpha, topic: topic('software.base.release'), body: 'one' })
    await ledger.publishTopic({ requestId: requestId('pub:2'), actor: publisher, workspaceId: alpha, topic: topic('software.base.release'), body: 'two' })

    const first = ledger.topics({ limit: 1 })
    const second = ledger.topics({ limit: 1, ...(first.nextCursor === undefined ? {} : { cursor: first.nextCursor }) })
    expect(first.items).toHaveLength(1)
    expect(second.items).toHaveLength(1)
    expect(second.nextCursor).toBeUndefined()
    const broadcasts = ledger.topicBroadcasts({ topic: topic('software.base.release'), limit: 1 })
    expect(broadcasts.items.map((broadcast: AgentTeamTopicBroadcast) => broadcast.body)).toEqual(['two'])
    expect(broadcasts.hasMore).toBe(true)
  })
})
