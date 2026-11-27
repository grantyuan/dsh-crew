import { afterEach, describe, expect, it, vi } from 'vitest'
// A Storage-backed Host boot costs seconds per test; keep headroom like the
// other ledger suites rather than betting on runner throughput.
vi.setConfig({ testTimeout: 30_000 })
import { execFile, spawn } from 'node:child_process'
import { createServer } from 'node:http'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { Context } from '@deepseek-ai/cordis'
import Storage from '@deepseek-ai/dsh-storage'
import { DomainFacility } from '@deepseek-ai/dsh-storage-domain'
import type { KvTable } from '@deepseek-ai/dsh-storage-domain'
import { SessionId } from '@deepseek-ai/dsh-session'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { MemoryMediaPool, MemoryStorageBackend } from './helpers/memory-backend.ts'
import { AgentTeamExternalApi } from '../src/external-api.ts'
import type { AgentTeamExternalCore } from '../src/external-api.ts'
import { AgentTeamLedger, agentTeamHumanActor } from '../src/ledger.ts'
import type { AgentTeamLedgerOptions } from '../src/ledger.ts'
import { agentTeamDomainSpec } from '../src/spec.ts'
import type {
  AgentTeamChannelRef, AgentTeamMemberActor, AgentTeamMemberId, AgentTeamOperation,
  AgentTeamOperationId, AgentTeamRequestId,
} from '../src/types.ts'

/**
 * An external Member is a durable roster entry whose session never activates:
 * it reaches the same ledger the internal members do, only through the gateway.
 * These tests pin the ledger semantics an external member relies on (creation
 * reach, unread accumulation, the read→token→write loop, DM history) and one
 * end-to-end run of the shipped client script against the gateway.
 */

const cleanups: Array<() => Promise<void>> = []
const alpha = WorkspaceId('workspace:alpha')
const requestId = (value: string): AgentTeamRequestId => value as AgentTeamRequestId
const human = agentTeamHumanActor()

afterEach(async () => {
  await Promise.all(cleanups.splice(0).map(cleanup => cleanup()))
})

async function openLedger(): Promise<{ readonly ledger: AgentTeamLedger; readonly table: KvTable<AgentTeamOperationId, AgentTeamOperation> }> {
  let tick = 0
  const options: AgentTeamLedgerOptions = { occurredAt: () => new Date(Date.UTC(2026, 0, 1, 0, 0, tick++)).toISOString() }
  const ctx = new Context()
  await ctx.plugin(Storage)
  ctx.storage.backend.register('memory', new MemoryStorageBackend(new MemoryMediaPool()))
  const facility = new DomainFacility(ctx, { backend: 'memory', routes: {} })
  ctx.storage.mount('domain', facility)
  ctx.provide('storageDomain', facility)
  cleanups.push(async () => { await facility.closeAll() })
  const domain = await ctx.storageDomain.open(agentTeamDomainSpec)
  const table = domain.table('operations') as unknown as KvTable<AgentTeamOperationId, AgentTeamOperation>
  return { ledger: new AgentTeamLedger(table, options), table }
}

function memberActor(memberId: string, handle: string): AgentTeamMemberActor {
  return { kind: 'member', memberId: memberId as AgentTeamMemberId, handle }
}

const scoutId = 'member:agent-scout' as AgentTeamMemberId
const externalId = 'member:agent-visitor' as AgentTeamMemberId
const scout = memberActor(scoutId, 'scout')
const visitor = memberActor(externalId, 'visitor')

function agentMember(memberId: AgentTeamMemberId, handle: string) {
  return { memberId, sessionId: SessionId('session:' + memberId), workspaceId: alpha, handle,
    description: handle + ' work', presetId: 'team-member', privateMemoryPath: '/tmp/' + handle,
    state: 'enabled' as const }
}

async function seedTeam(ledger: AgentTeamLedger): Promise<AgentTeamChannelRef> {
  await ledger.initialize()
  const channel = (await ledger.createChannel({ requestId: requestId('channel-a'), workspaceId: alpha,
    name: 'alpha-one', description: 'Alpha one', memberIds: [], actor: human })).value.channel
  await ledger.addMember({ requestId: requestId('member-scout'), workspaceId: alpha, handle: 'scout',
    description: 'Scout work', presetId: 'team-member', channelRefs: [channel.channelRef], actor: human,
    member: agentMember(scoutId, 'scout') })
  return channel.channelRef
}

async function addExternalMember(ledger: AgentTeamLedger, channelRefs: readonly AgentTeamChannelRef[]): Promise<void> {
  await ledger.addMember({ requestId: requestId('member-visitor'), workspaceId: alpha, handle: 'visitor',
    description: 'An external harness agent', presetId: 'team-member', channelRefs: [...channelRefs], actor: human,
    member: { ...agentMember(externalId, 'visitor'), external: true } })
}

describe('external member ledger semantics', () => {
  it('enumerates active channels oldest-first for the join grant', async () => {
    const { ledger } = await openLedger()
    await ledger.initialize()
    const first = (await ledger.createChannel({ requestId: requestId('c1'), workspaceId: alpha,
      name: 'one', description: '', memberIds: [], actor: human })).value.channel
    const second = (await ledger.createChannel({ requestId: requestId('c2'), workspaceId: alpha,
      name: 'two', description: '', memberIds: [], actor: human })).value.channel
    await ledger.createChannel({ requestId: requestId('cb'), workspaceId: 'workspace:beta' as never,
      name: 'beta', description: '', memberIds: [], actor: human })
    await ledger.archiveChannel({ requestId: requestId('c2-archive'), workspaceId: alpha,
      channelRef: second.channelRef, actor: human })
    expect(ledger.channelsInWorkspace(alpha).map(channel => channel.channelRef)).toEqual([first.channelRef])
  })

  it('keeps the external marker durable across a restart replay and a roster edit', async () => {
    const { ledger, table } = await openLedger()
    const channelRef = await seedTeam(ledger)
    await addExternalMember(ledger, [channelRef])
    expect(ledger.getMember(externalId)?.external).toBe(true)

    // A Human roster edit must not strip the marker: absent-clears applies to
    // the overlay fields only, and the identity spread keeps the rest.
    await ledger.updateMember({ requestId: requestId('update-visitor'),
      memberId: externalId, handle: 'visitor', description: 'An external harness agent',
      actor: human })
    expect(ledger.getMember(externalId)?.external).toBe(true)

    // The restart shape: a fresh ledger over the same durable table replays
    // the whole operation chain and reads the same virtual member — enabled,
    // external, and exactly the row the restore loop must skip.
    const replayed = new AgentTeamLedger(table)
    await replayed.initialize()
    expect(replayed.getMember(externalId)?.external).toBe(true)
    expect(replayed.getMember(externalId)?.state).toBe('enabled')
  })

  it('grants a created external member its channels and accumulates mentions as unread', async () => {    const { ledger } = await openLedger()
    const channelRef = await seedTeam(ledger)
    await addExternalMember(ledger, [channelRef])
    expect(ledger.participatesIn(externalId, alpha)).toBe(true)
    expect(ledger.channelsForMember(externalId, alpha)).toEqual([channelRef])

    // An unaddressed thread message stays out of the external inbox; a direct
    // mention lands as unread with the direct marker, ready to be polled.
    await ledger.sendMessage({ requestId: requestId('start-unaddressed'), workspaceId: alpha,
      channelRef, body: 'general chatter', actor: scout })
    const quiet = ledger.inbox(visitor, { workspaceId: alpha })
    expect(quiet.totalUnreadCount).toBe(0)
    await ledger.sendMessage({ requestId: requestId('start-addressed'), workspaceId: alpha,
      channelRef, body: '@visitor planning sync at three', actor: scout })
    const inbox = ledger.inbox(visitor, { workspaceId: alpha })
    expect(inbox.totalUnreadCount).toBe(1)
    expect(inbox.totalDirectCount).toBe(1)
  })

  it('redirects an external call naming a departed Member to the Team leader', async () => {
    const { ledger } = await openLedger()
    const channelRef = await seedTeam(ledger)
    await addExternalMember(ledger, [channelRef])
    await ledger.addMember({ requestId: requestId('member-manager'), workspaceId: alpha, handle: 'manager',
      description: 'Manager work', presetId: 'team-member', channelRefs: [channelRef], actor: human,
      member: { ...agentMember('member:agent-manager' as AgentTeamMemberId, 'manager'), leader: true } })
    await ledger.addMember({ requestId: requestId('member-architect'), workspaceId: alpha, handle: 'architect',
      description: 'Architecture work', presetId: 'team-member', channelRefs: [channelRef], actor: human,
      member: agentMember('member:agent-architect' as AgentTeamMemberId, 'architect') })
    await ledger.removeMember({ requestId: requestId('architect-departed'), memberId: 'member:agent-architect' as AgentTeamMemberId, actor: human })

    // The reported shape: an external harness posts a review request naming a
    // Member that already left. The call must not sit unread — the leader
    // receives it as a direct mention, exactly as a live addressee would.
    const sent = (await ledger.sendMessage({ requestId: requestId('external-call'), workspaceId: alpha, channelRef,
      body: '@architect 请审查；没有负责人就转给 manager', asTask: false, actor: visitor })).value
    if (sent.kind !== 'committed') throw new Error('external call must commit')
    expect(sent.redirectedMentions).toEqual([expect.objectContaining({ memberId: 'member:agent-architect' as AgentTeamMemberId,
      handle: 'architect', deliveredToMemberId: 'member:agent-manager' as AgentTeamMemberId, deliveredToHandle: 'manager' })])
    expect(sent.directMarkers).toEqual([expect.objectContaining({ memberId: 'member:agent-manager' as AgentTeamMemberId })])
    expect(ledger.inbox(memberActor('member:agent-manager', 'manager'), { workspaceId: alpha })).toMatchObject({ totalUnreadCount: 1, totalDirectCount: 1 })
    // The scout was not addressed and stays out of anyone's unread; only the
    // leader holds the direct marker, so the wake goes to exactly one session.
    expect(ledger.inbox(scout, { workspaceId: alpha }).totalDirectCount).toBe(0)
    ledger.validate()
  })

  it('runs the read → token → write loop and rejects a premature reply', async () => {
    const { ledger } = await openLedger()
    const channelRef = await seedTeam(ledger)
    await addExternalMember(ledger, [channelRef])
    const start = await ledger.sendMessage({ requestId: requestId('start-1'), workspaceId: alpha,
      channelRef, body: '@visitor please look at this', actor: scout })
    if (start.value.kind !== 'committed') throw new Error('expected committed start')
    const threadRef = start.value.thread.threadRef

    // The unread gate fires before anything else: no reply without a drain.
    const premature = await ledger.reply({ requestId: requestId('reply-premature'), workspaceId: alpha,
      threadRef, body: 'too eager', baseRevision: start.value.thread.revision, actor: visitor })
    expect(premature.value.kind).toBe('unread_required')

    const read = await ledger.readThread({ requestId: requestId('read-1'), workspaceId: alpha,
      threadRef, actor: visitor })
    expect(read.value.facts.length).toBeGreaterThan(0)
    expect(read.value.remainingUnreadCount).toBe(0)
    expect(read.value.thread.revision).toBeGreaterThan(0)

    const reply = await ledger.reply({ requestId: requestId('reply-1'), workspaceId: alpha,
      threadRef, body: 'looked — all clear', baseRevision: read.value.thread.revision, actor: visitor })
    expect(reply.value.kind).toBe('committed')
    // The internal teammate now holds the unread side of the exchange.
    expect(ledger.inbox(scout, { workspaceId: alpha }).totalUnreadCount).toBeGreaterThan(0)
  })

  it('renders adjacent DM history between members by id, honoring the excluding cursor', async () => {
    const { ledger } = await openLedger()
    const channelRef = await seedTeam(ledger)
    await addExternalMember(ledger, [channelRef])
    const dm = await ledger.sendDm({ requestId: requestId('dm-1'), workspaceId: alpha,
      recipientMemberId: scoutId, body: 'quick sync?', actor: visitor })
    // Direction labels read from the recipient's perspective: visitor sent it, so scout reads "them → you".
    const history = ledger.dmHistoryBetweenMembers(externalId, scoutId)
    expect(history).toContain('quick sync?')
    expect(history).toContain('them → you')
    expect(ledger.dmHistoryBetweenMembers(externalId, scoutId, dm.value.receipt.operationId)).toBeUndefined()
    // The session-keyed form still resolves the same exchange for live members.
    expect(ledger.dmHistoryBetween(SessionId('session:' + externalId), scoutId)).toContain('quick sync?')
  })

  it('polls DM history per member with an exclusive sequence cursor', async () => {
    const { ledger } = await openLedger()
    const channelRef = await seedTeam(ledger)
    await addExternalMember(ledger, [channelRef])
    await ledger.sendDm({ requestId: requestId('dm-in'), workspaceId: alpha, recipientMemberId: externalId, body: 'first inbound', actor: scout })
    const out = await ledger.sendDm({ requestId: requestId('dm-out'), workspaceId: alpha, recipientMemberId: scoutId, body: 'outbound reply', actor: visitor })
    await ledger.sendDm({ requestId: requestId('dm-in-2'), workspaceId: alpha, recipientMemberId: externalId, body: 'second inbound', actor: scout })

    // Both directions, ascending, direction-labeled; peers resolve to scout.
    const all = ledger.dmsForMember(externalId, { workspaceId: alpha })
    expect(all.dms.map(entry => entry.direction)).toEqual(['in', 'out', 'in'])
    expect(all.dms.map(entry => entry.body)).toEqual(['first inbound', 'outbound reply', 'second inbound'])
    expect(all.dms.every(entry => entry.peerMemberId === scoutId)).toBe(true)
    expect(all.hasMore).toBe(false)

    // The cursor is exclusive; the limit reports hasMore.
    const afterFirst = ledger.dmsForMember(externalId, { workspaceId: alpha, afterSequence: all.dms[0]!.sequence })
    expect(afterFirst.dms.map(entry => entry.body)).toEqual(['outbound reply', 'second inbound'])
    const bounded = ledger.dmsForMember(externalId, { workspaceId: alpha, afterSequence: all.dms[0]!.sequence, limit: 1 })
    expect(bounded.dms.map(entry => entry.body)).toEqual(['outbound reply'])
    expect(bounded.hasMore).toBe(true)
    expect(ledger.dmsForMember(externalId, { workspaceId: alpha, afterSequence: out.value.receipt.sequence }).dms.map(entry => entry.body)).toEqual(['second inbound'])
    // The other side of the pair sees the same three; strangers see none.
    expect(ledger.dmsForMember(scoutId, { workspaceId: alpha }).dms).toHaveLength(3)
    expect(ledger.dmsForMember('member:agent-stranger' as AgentTeamMemberId, { workspaceId: alpha }).dms).toHaveLength(0)
  })
})

describe('client script end-to-end', () => {
  /**
   * The gateway core the script runs against: the same member-keyed ledger
   * calls the Host's ForMember methods make, without a live Host to bind
   * them to. This is the test seam's adapter, not a second authority —
   * production wires the real Host object in.
   */
  function ledgerCore(ledger: AgentTeamLedger): AgentTeamExternalCore {
    const actorOf = (memberId: AgentTeamMemberId): AgentTeamMemberActor => {
      const member = ledger.getMember(memberId)
      if (member === undefined) throw new Error(`unknown member '${memberId}'`)
      return { kind: 'member', memberId: member.memberId, handle: member.handle }
    }
    return {
      workspacesForExternalClient: () => [{ workspaceId: alpha, path: '/work/alpha', title: 'Alpha', sessionIds: [], createdAt: '', updatedAt: '' }],
      addExternalMember: async request => {
        const memberId = `member:${randomUUID()}` as AgentTeamMemberId
        const member = { ...agentMember(memberId, request.handle), external: true }
        const result = await ledger.addMember({
          requestId: request.requestId, workspaceId: request.workspaceId, handle: request.handle,
          description: request.description ?? '', presetId: member.presetId,
          channelRefs: request.channelRefs ?? ledger.channelsInWorkspace(request.workspaceId).map(channel => channel.channelRef),
          actor: human, member,
        })
        return { receipt: result.value.receipt, status: { member: result.value.member, availability: 'unavailable', presence: 'unavailable' }, workspaceIds: ledger.workspacesOf(memberId) } as never
      },
      inboxForMember: (memberId, request) => ledger.inbox(actorOf(memberId), request),
      viewForMember: (memberId, request) => ledger.view(request, memberId),
      readThreadForMember: async (memberId, request) => (await ledger.readThread({ ...request, actor: actorOf(memberId) })).value,
      threadHistoryForMember: (memberId, request) => ledger.threadHistory(actorOf(memberId), request),
      sendMessageForMember: async (memberId, request) => (await ledger.sendMessage({ ...request, actor: actorOf(memberId) })).value,
      replyForMember: async (memberId, request) => (await ledger.reply({ ...request, actor: actorOf(memberId) })).value,
      heartbeatForMember: async (memberId, request) => {
        const member = ledger.getMember(memberId)
        if (member === undefined || member.external !== true) throw new Error(`Agent Member '${memberId}' is not an external member`)
        return { lastBeatAt: new Date().toISOString(), ...(request.note === undefined ? {} : { note: request.note }), ...(request.entries === undefined ? {} : { entries: request.entries }) }
      },
      presenceForMember: (memberId, workspaceId) => {
        const member = ledger.getMember(memberId)
        if (member === undefined || member.external !== true || !ledger.participatesIn(memberId, workspaceId)) throw new Error('not an external participant')
        return {
          ...(member.stopState === undefined ? {} : { stopState: member.stopState }),
          ...(member.stopState?.phase === 'stopping' ? { stopNotice: 'Graceful stop requested. Finish the current task and report unfinished work.' } : {}),
        }
      },
      completeExternalMemberStop: async (memberId, request) => {
        const member = ledger.getMember(memberId)
        if (member === undefined || member.external !== true || !ledger.participatesIn(memberId, request.workspaceId)) throw new Error('not an external participant')
        if (member.stopState === undefined || member.stopState.requestedAt !== request.expectedRequestedAt) throw new Error('different stop episode')
        return (await ledger.changeMemberStopState({
          requestId: requestId(`external-stop-${memberId}-${request.expectedRequestedAt}`), workspaceId: request.workspaceId,
          memberId, action: 'stop-now', actor: human, requestedBy: member.stopState.requestedBy,
          expectedRequestedAt: request.expectedRequestedAt,
        })).value
      },
      dmsForMember: (memberId, request) => ledger.dmsForMember(memberId, request),
      dmForMember: async (memberId, request) => (await ledger.sendDm({ ...request, actor: actorOf(memberId) })).value,
      topicsForMember: (memberId, request) => {
        actorOf(memberId)
        return ledger.topics(request)
      },
      subscribeTopicForMember: async (memberId, request) => (await ledger.subscribeTopic({ ...request, actor: actorOf(memberId) })).value,
      unsubscribeTopicForMember: async (memberId, request) => (await ledger.unsubscribeTopic({ ...request, actor: actorOf(memberId) })).value,
      publishTopicForMember: async (memberId, request) => (await ledger.publishTopic({ ...request, actor: actorOf(memberId) })).value,
      pollTopicEventsForMember: (memberId, request) => ledger.pollTopicEvents(actorOf(memberId), request),
      ackTopicEventsForMember: async (memberId, request) => (await ledger.ackTopicEvents({ ...request, actor: actorOf(memberId) })).value,
      jobMessageForJob: async (jobId: string) => ({ kind: 'recorded', jobId, deliveredTo: 'channel' } as never),
    }
  }

  const run = promisify(execFile)
  const scriptPath = join(import.meta.dirname, '../external-client/agent-team.mjs')

  async function startClientServer(handle: (request: IncomingMessage, response: ServerResponse) => void | Promise<void>): Promise<string> {
    const server = createServer((request, response) => {
      void handle(request, response)
    })
    await new Promise<void>(resolveListen => server.listen(0, '127.0.0.1', resolveListen))
    cleanups.push(() => new Promise<void>((resolveClose, rejectClose) => server.close(error => error ? rejectClose(error) : resolveClose())))
    const address = server.address()
    if (address === null || typeof address === 'string') throw new Error('client server did not bind')
    return `http://127.0.0.1:${address.port}`
  }

  function respond(response: ServerResponse, body: unknown): void {
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end(JSON.stringify(body))
  }

  it('merges concurrent heartbeat and message-cursor state updates', async () => {
    let heartbeatCalls = 0
    let announceFirstHeartbeat!: () => void
    const firstHeartbeat = new Promise<void>(resolve => { announceFirstHeartbeat = resolve })
    let releaseFirstHeartbeat!: () => void
    const heartbeatGate = new Promise<void>(resolve => { releaseFirstHeartbeat = resolve })
    const url = await startClientServer((request, response) => {
      if (request.url?.endsWith('/members')) {
        respond(response, { workspaceId: alpha, workspacePath: '/work/alpha', memberId: 'member:visitor', token: 'member-secret', handle: 'visitor' })
      } else if (request.url?.endsWith('/presence')) {
        respond(response, {})
      } else if (request.url?.endsWith('/inbox')) {
        respond(response, { items: [], totalUnreadCount: 0 })
      } else if (request.url?.includes('/dms?')) {
        respond(response, { dms: [{ sequence: 7, direction: 'in', peerMemberId: scoutId, body: 'keep this cursor', occurredAt: '' }], hasMore: false })
      } else if (request.url?.includes('/topic-events?')) {
        respond(response, { cursor: 0, events: [], hasMore: false })
      } else if (request.url?.endsWith('/heartbeat')) {
        if (heartbeatCalls++ === 0) {
          announceFirstHeartbeat()
          void heartbeatGate.then(() => respond(response, { lastBeatAt: '' }))
        } else {
          respond(response, { lastBeatAt: '' })
        }
      } else {
        response.writeHead(404)
        response.end()
      }
    })
    const directory = await mkdtemp(join(tmpdir(), 'agent-team-client-'))
    cleanups.push(() => rm(directory, { recursive: true, force: true }))
    const stateFile = join(directory, 'state.json')
    await run(process.execPath, [scriptPath, 'join', '--url', url, '--workspace', alpha,
      '--token', 'test-secret', '--handle', 'visitor', '--state', stateFile])

    const heartbeat = run(process.execPath, [scriptPath, 'heartbeat', '--state', stateFile, '--note', 'working'])
    await firstHeartbeat
    const watch = run(process.execPath, [scriptPath, 'watch', '--state', stateFile, '--interval', '1', '--timeout', '5'])
    await vi.waitFor(async () => {
      const state = JSON.parse(await readFile(stateFile, 'utf8')) as { lastDmSequence?: number }
      expect(state.lastDmSequence).toBe(7)
    }, { timeout: 5000 })
    releaseFirstHeartbeat()
    await Promise.all([heartbeat, watch])

    const state = JSON.parse(await readFile(stateFile, 'utf8')) as { lastDmSequence?: number; lastHeartbeat?: { note?: string } }
    expect(state.lastDmSequence).toBe(7)
    expect(state.lastHeartbeat?.note).toBe('working')
    expect((await stat(stateFile)).mode & 0o777).toBe(0o600)
    expect(await readdir(directory)).toEqual(['state.json'])
  })

  it('reclaims a lock abandoned before its owner record was written', async () => {
    const url = await startClientServer((request, response) => {
      if (request.url?.endsWith('/members')) {
        respond(response, { workspaceId: alpha, memberId: 'member:visitor', token: 'member-secret', handle: 'visitor' })
      } else {
        respond(response, {})
      }
    })
    const directory = await mkdtemp(join(tmpdir(), 'agent-team-client-'))
    cleanups.push(() => rm(directory, { recursive: true, force: true }))
    const stateFile = join(directory, 'state.json')
    await run(process.execPath, [scriptPath, 'join', '--url', url, '--workspace', alpha,
      '--token', 'test-secret', '--handle', 'visitor', '--state', stateFile])
    await mkdir(`${stateFile}.lock`)

    await run(process.execPath, [scriptPath, 'heartbeat', '--state', stateFile, '--note', 'recover'], { timeout: 8000 })
    expect(await readdir(directory)).toEqual(['state.json'])
  })

  it('joins, wakes on a teammate message, and replies with the drained token', async () => {
    const { ledger } = await openLedger()
    const channelRef = await seedTeam(ledger)
    const api = await new AgentTeamExternalApi(ledgerCore(ledger), { port: 0, token: 'test-secret' }).start()
    cleanups.push(() => api.stop())
    const port = api.boundPort
    if (port === undefined) throw new Error('gateway did not bind')
    const stateFile = join(await mkdtemp(join(tmpdir(), 'agent-team-client-')), 'state.json')
    cleanups.push(() => rm(stateFile, { force: true }))

    const joinOut = await run(process.execPath, [scriptPath, 'join',
      '--url', `http://127.0.0.1:${port}`, '--workspace', alpha, '--token', 'test-secret',
      '--handle', 'visitor', '--description', 'script test', '--state', stateFile])
    const joined = JSON.parse(joinOut.stdout) as { kind: string; memberId: string }
    const stored = JSON.parse(await readFile(stateFile, 'utf8')) as { memberId: string; token: string }
    expect(joined.kind).toBe('joined')
    expect(joined.memberId).toBe(stored.memberId)
    expect(stored.token).not.toBe('')
    expect(joinOut.stdout).not.toContain(stored.token)
    expect((await stat(stateFile)).mode & 0o777).toBe(0o600)

    // Quiet before traffic; the wake prints facts plus the write token.
    const quiet = await run(process.execPath, [scriptPath, 'watch', '--interval', '1', '--timeout', '2', '--state', stateFile])
    expect(JSON.parse(quiet.stdout)).toMatchObject({ kind: 'quiet' })

    await ledger.sendMessage({ requestId: requestId('wake'), workspaceId: alpha, channelRef,
      body: '@visitor hello from the team', actor: scout })
    const wake = await run(process.execPath, [scriptPath, 'watch', '--interval', '1', '--timeout', '20', '--state', stateFile])
    const wakeBody = JSON.parse(wake.stdout) as { kind: string; reads: { threadRef: string; baseRevision: number; facts: { body: string }[] }[] }
    expect(wakeBody.kind).toBe('messages')
    expect(wakeBody.reads[0]!.facts.some(fact => fact.body.includes('hello from the team'))).toBe(true)

    const reply = await run(process.execPath, [scriptPath, 'send', 'reply',
      '--thread', wakeBody.reads[0]!.threadRef, '--base-revision', String(wakeBody.reads[0]!.baseRevision),
      '--body', 'ack from the external harness', '--state', stateFile])
    expect(JSON.parse(reply.stdout)).toMatchObject({ kind: 'committed' })
    expect(ledger.inbox(scout, { workspaceId: alpha }).totalUnreadCount).toBeGreaterThan(0)

    // A thread ref also round-trips through the explicit read command.
    const read = await run(process.execPath, [scriptPath, 'read', '--thread', wakeBody.reads[0]!.threadRef, '--state', stateFile])
    expect(JSON.parse(read.stdout)).toMatchObject({ thread: { threadRef: wakeBody.reads[0]!.threadRef } })
  })

  it('discovers Workspaces and joins by path with a canonical state identity', async () => {
    const { ledger } = await openLedger()
    await seedTeam(ledger)
    const api = await new AgentTeamExternalApi(ledgerCore(ledger), { port: 0, token: 'test-secret' }).start()
    cleanups.push(() => api.stop())
    const port = api.boundPort
    if (port === undefined) throw new Error('gateway did not bind')
    const home = await mkdtemp(join(tmpdir(), 'agent-team-home-'))
    cleanups.push(() => rm(home, { recursive: true, force: true }))
    const env = { ...process.env, HOME: home }
    const url = `http://127.0.0.1:${port}`

    const listed = JSON.parse((await run(process.execPath, [scriptPath, 'workspaces', '--url', url, '--token', 'test-secret'])).stdout)
    expect(listed.workspaces).toEqual([expect.objectContaining({ workspaceId: alpha, path: '/work/alpha', title: 'Alpha' })])

    const joined = JSON.parse((await run(process.execPath, [scriptPath, 'join', '--url', url,
      '--workspace', '/work/alpha', '--token', 'test-secret', '--handle', 'path-visitor'], { env })).stdout)
    expect(joined).toMatchObject({ workspaceId: alpha, workspacePath: '/work/alpha' })
    expect(joined.stateFile).toContain('workspace_alpha.path-visitor.json')

    const viewed = JSON.parse((await run(process.execPath, [scriptPath, 'view',
      '--workspace', '/work/alpha', '--handle', 'path-visitor'], { env })).stdout)
    expect(viewed.workspaces).toEqual([expect.objectContaining({ workspaceId: alpha, default: true })])
  })

  it('keeps serving after a wake and sends heartbeats without explicit beats', async () => {
    const { ledger } = await openLedger()
    const channelRef = await seedTeam(ledger)
    const core = ledgerCore(ledger)
    const heartbeatForMember = vi.fn(core.heartbeatForMember)
    core.heartbeatForMember = heartbeatForMember
    const api = await new AgentTeamExternalApi(core, { port: 0, token: 'test-secret' }).start()
    cleanups.push(() => api.stop())
    const port = api.boundPort
    if (port === undefined) throw new Error('gateway did not bind')
    const stateFile = join(await mkdtemp(join(tmpdir(), 'agent-team-client-')), 'state.json')
    cleanups.push(() => rm(stateFile, { force: true }))
    await run(process.execPath, [scriptPath, 'join', '--url', `http://127.0.0.1:${port}`,
      '--workspace', alpha, '--token', 'test-secret', '--handle', 'persistent', '--state', stateFile])

    const child = spawn(process.execPath, [scriptPath, 'serve', '--interval', '1', '--heartbeat-seconds', '1', '--state', stateFile],
      { stdio: ['ignore', 'pipe', 'pipe'] })
    cleanups.push(async () => { if (child.exitCode === null) child.kill() })
    let output = ''
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', chunk => { output += chunk })
    await vi.waitFor(() => { expect(heartbeatForMember).toHaveBeenCalled() }, { timeout: 5000 })
    await run(process.execPath, [scriptPath, 'heartbeat', '--state', stateFile, '--note', 'actively working'])
    const explicitBeatCount = heartbeatForMember.mock.calls.length
    await vi.waitFor(() => {
      expect(heartbeatForMember.mock.calls.slice(explicitBeatCount).some(([, request]) => request.note === 'actively working')).toBe(true)
    }, { timeout: 5000 })

    await ledger.sendMessage({ requestId: requestId('serve-wake'), workspaceId: alpha, channelRef,
      body: '@persistent keep serving', actor: scout })
    await vi.waitFor(() => { expect(output).toContain('"kind": "messages"') }, { timeout: 5000 })
    await vi.waitFor(() => { expect(heartbeatForMember.mock.calls.length).toBeGreaterThanOrEqual(2) }, { timeout: 5000 })
    expect(child.exitCode).toBeNull()
  })

  it('keeps serving after a transient wake-read failure', async () => {
    const { ledger } = await openLedger()
    const channelRef = await seedTeam(ledger)
    const api = await new AgentTeamExternalApi(ledgerCore(ledger), { port: 0, token: 'test-secret' }).start()
    cleanups.push(() => api.stop())
    const apiPort = api.boundPort
    if (apiPort === undefined) throw new Error('gateway did not bind')
    let failedReads = 0
    const proxy = createServer(async (request, response) => {
      if (request.url?.endsWith('/threads/read') && failedReads++ === 0) {
        response.writeHead(503, { 'content-type': 'application/json' })
        response.end(JSON.stringify({ error: { message: 'temporary read failure' } }))
        return
      }
      const upstream = await fetch(`http://127.0.0.1:${apiPort}${request.url}`, {
        method: request.method ?? 'GET',
        headers: request.headers as Record<string, string>,
        ...(request.method === 'GET' ? {} : { body: await new Promise<string>(resolveRead => {
          let body = ''
          request.setEncoding('utf8')
          request.on('data', chunk => { body += chunk })
          request.on('end', () => resolveRead(body))
        }) }),
      })
      response.writeHead(upstream.status, Object.fromEntries(upstream.headers))
      response.end(Buffer.from(await upstream.arrayBuffer()))
    })
    await new Promise<void>(resolveListen => proxy.listen(0, '127.0.0.1', resolveListen))
    cleanups.push(() => new Promise<void>((resolveClose, rejectClose) => proxy.close(error => error ? rejectClose(error) : resolveClose())))
    const address = proxy.address()
    if (address === null || typeof address === 'string') throw new Error('proxy did not bind')
    const stateFile = join(await mkdtemp(join(tmpdir(), 'agent-team-client-')), 'state.json')
    cleanups.push(() => rm(stateFile, { force: true }))
    await run(process.execPath, [scriptPath, 'join', '--url', `http://127.0.0.1:${address.port}`,
      '--workspace', alpha, '--token', 'test-secret', '--handle', 'retrying', '--state', stateFile])

    const child = spawn(process.execPath, [scriptPath, 'serve', '--interval', '1', '--heartbeat-seconds', '30', '--state', stateFile],
      { stdio: ['ignore', 'pipe', 'pipe'] })
    cleanups.push(async () => { if (child.exitCode === null) child.kill() })
    let output = ''
    let errors = ''
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', chunk => { output += chunk })
    child.stderr.on('data', chunk => { errors += chunk })

    await ledger.sendMessage({ requestId: requestId('retry-wake'), workspaceId: alpha, channelRef,
      body: '@retrying survive a transient read failure', actor: scout })
    await vi.waitFor(() => { expect(errors).toContain('"kind": "retry"') }, { timeout: 5000 })
    await vi.waitFor(() => { expect(output).toContain('"kind": "messages"') }, { timeout: 5000 })
    expect(output).toContain('survive a transient read failure')
    expect(failedReads).toBeGreaterThanOrEqual(2)
    expect(child.exitCode).toBeNull()
  })

  it('observes and completes an external graceful stop through the shipped client', async () => {
    const { ledger } = await openLedger()
    await seedTeam(ledger)
    const api = await new AgentTeamExternalApi(ledgerCore(ledger), { port: 0, token: 'test-secret' }).start()
    cleanups.push(() => api.stop())
    const port = api.boundPort
    if (port === undefined) throw new Error('gateway did not bind')
    const stateFile = join(await mkdtemp(join(tmpdir(), 'agent-team-client-')), 'state.json')
    cleanups.push(() => rm(stateFile, { force: true }))
    const joined = JSON.parse((await run(process.execPath, [scriptPath, 'join',
      '--url', `http://127.0.0.1:${port}`, '--workspace', alpha, '--token', 'test-secret',
      '--handle', 'winding-down', '--state', stateFile])).stdout) as { memberId: string }
    const memberId = joined.memberId as AgentTeamMemberId
    const first = await ledger.changeMemberStopState({ requestId: requestId('client-external-stop'),
      workspaceId: alpha, memberId, action: 'stop', actor: human })

    const presence = JSON.parse((await run(process.execPath, [scriptPath, 'presence', '--state', stateFile])).stdout)
    expect(presence).toMatchObject({ stopState: { phase: 'stopping', requestedAt: first.value.member.stopState!.requestedAt } })
    expect(presence.stopNotice).toContain('Graceful stop requested')
    const completed = JSON.parse((await run(process.execPath, [scriptPath, 'stop-complete',
      '--requested-at', presence.stopState.requestedAt, '--state', stateFile])).stdout)
    expect(completed).toMatchObject({ member: { stopState: { phase: 'stopped' } } })

    await ledger.changeMemberStopState({ requestId: requestId('client-external-continue'),
      workspaceId: alpha, memberId, action: 'continue', actor: human })
    const newer = await ledger.changeMemberStopState({ requestId: requestId('client-external-new-stop'),
      workspaceId: alpha, memberId, action: 'stop-now', actor: human })
    const stale = await run(process.execPath, [scriptPath, 'stop-complete',
      '--requested-at', first.value.member.stopState!.requestedAt, '--state', stateFile]).catch(error => error)
    expect(String(stale.stderr)).toContain('different stop episode')
    expect(ledger.getMember(memberId)?.stopState).toEqual(newer.value.member.stopState)
  })

  it('keeps a stopped server heartbeat alive without reading wakes until Human recovery', async () => {
    const { ledger } = await openLedger()
    const channelRef = await seedTeam(ledger)
    const core = ledgerCore(ledger)
    const readThreadForMember = vi.fn(core.readThreadForMember)
    const inboxForMember = vi.fn(core.inboxForMember)
    const heartbeatForMember = vi.fn(core.heartbeatForMember)
    core.readThreadForMember = readThreadForMember
    core.inboxForMember = inboxForMember
    core.heartbeatForMember = heartbeatForMember
    const api = await new AgentTeamExternalApi(core, { port: 0, token: 'test-secret' }).start()
    cleanups.push(() => api.stop())
    const port = api.boundPort
    if (port === undefined) throw new Error('gateway did not bind')
    const stateFile = join(await mkdtemp(join(tmpdir(), 'agent-team-client-')), 'state.json')
    cleanups.push(() => rm(stateFile, { force: true }))
    const joined = JSON.parse((await run(process.execPath, [scriptPath, 'join',
      '--url', `http://127.0.0.1:${port}`, '--workspace', alpha, '--token', 'test-secret',
      '--handle', 'vacation', '--state', stateFile])).stdout) as { memberId: string }
    const memberId = joined.memberId as AgentTeamMemberId
    const queued = await ledger.sendMessage({ requestId: requestId('stopped-serve-queued'), workspaceId: alpha,
      channelRef, body: '@vacation queued before the stop', recipients: [memberId], actor: scout })
    if (queued.value.kind !== 'committed') throw new Error('expected queued message')
    await ledger.changeMemberStopState({ requestId: requestId('stopped-serve-stop'),
      workspaceId: alpha, memberId, action: 'stop', actor: human })

    const child = spawn(process.execPath, [scriptPath, 'serve', '--interval', '1', '--heartbeat-seconds', '1', '--state', stateFile],
      { stdio: ['ignore', 'pipe', 'pipe'] })
    cleanups.push(async () => { if (child.exitCode === null) child.kill() })
    let output = ''
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', chunk => { output += chunk })
    await vi.waitFor(() => { expect(output).toContain('"kind": "stop-request"') }, { timeout: 5000 })
    await vi.waitFor(() => { expect(heartbeatForMember.mock.calls.length).toBeGreaterThanOrEqual(2) }, { timeout: 5000 })
    expect(inboxForMember).not.toHaveBeenCalled()
    expect(readThreadForMember).not.toHaveBeenCalled()
    expect(output).not.toContain('"kind": "messages"')
    expect(output.match(/"kind": "stop-request"/gu)).toHaveLength(1)
    expect(child.exitCode).toBeNull()

    const presence = JSON.parse((await run(process.execPath, [scriptPath, 'presence', '--state', stateFile])).stdout)
    await run(process.execPath, [scriptPath, 'stop-complete', '--requested-at', presence.stopState.requestedAt, '--state', stateFile])
    const recovery = await ledger.sendMessage({ requestId: requestId('stopped-serve-human'), workspaceId: alpha,
      channelRef, body: '@vacation resume with this Human request', recipients: [memberId], actor: human })
    if (recovery.value.kind !== 'committed') throw new Error('expected Human recovery')
    // This ledger-backed adapter has no live Host dispatch; the real Host clears
    // the episode as part of the same Human delivery.
    await ledger.changeMemberStopState({ requestId: requestId('stopped-serve-human-continue'),
      workspaceId: alpha, memberId, action: 'continue', actor: human })
    expect(ledger.getMember(memberId)?.stopState).toBeUndefined()

    await vi.waitFor(() => { expect(output).toContain('"kind": "messages"') }, { timeout: 5000 })
    expect(output).toContain('queued before the stop')
    expect(output).toContain('resume with this Human request')
    expect(child.exitCode).toBeNull()
  })

  it('keeps two joined agents independent with per-handle state files', async () => {
    const { ledger } = await openLedger()
    const channelRef = await seedTeam(ledger)
    const api = await new AgentTeamExternalApi(ledgerCore(ledger), { port: 0, token: 'test-secret' }).start()
    cleanups.push(() => api.stop())
    const port = api.boundPort
    if (port === undefined) throw new Error('gateway did not bind')
    // A hermetic HOME: the default per-handle state path resolves under it.
    const home = await mkdtemp(join(tmpdir(), 'agent-team-home-'))
    cleanups.push(() => rm(home, { recursive: true, force: true }))
    const env = { ...process.env, HOME: home }

    const joinArgs = ['join', '--url', `http://127.0.0.1:${port}`, '--workspace', alpha, '--token', 'test-secret']
    const joinA = await run(process.execPath, [scriptPath, ...joinArgs, '--handle', 'visitor-a'], { env })
    const joinB = await run(process.execPath, [scriptPath, ...joinArgs, '--handle', 'visitor-b'], { env })
    const stateA = JSON.parse(joinA.stdout) as { memberId: string; stateFile: string }
    const stateB = JSON.parse(joinB.stdout) as { memberId: string; stateFile: string }
    // Two joins, two identities and distinct state files — never one shared id.
    expect(stateA.memberId).not.toBe(stateB.memberId)
    expect(stateA).not.toHaveProperty('token')
    expect(stateB).not.toHaveProperty('token')
    expect(stateA.stateFile).not.toBe(stateB.stateFile)
    const tokenA = JSON.parse(await readFile(stateA.stateFile, 'utf8')).token as string
    const tokenB = JSON.parse(await readFile(stateB.stateFile, 'utf8')).token as string
    expect(tokenA).not.toBe(tokenB)

    // The mention routes to the member it names; B's watch stays quiet while
    // A's wakes with the facts.
    await ledger.sendMessage({ requestId: requestId('to-a'), workspaceId: alpha, channelRef,
      body: '@visitor-a only you', actor: scout })
    const quietB = await run(process.execPath, [scriptPath, 'watch', '--workspace', alpha, '--handle', 'visitor-b', '--interval', '1', '--timeout', '2'], { env })
    expect(JSON.parse(quietB.stdout)).toMatchObject({ kind: 'quiet' })
    const wakeA = await run(process.execPath, [scriptPath, 'watch', '--workspace', alpha, '--handle', 'visitor-a', '--interval', '1', '--timeout', '20'], { env })
    const wakeBody = JSON.parse(wakeA.stdout) as { kind: string; reads: { threadRef: string; baseRevision: number; facts: { body: string }[] }[] }
    expect(wakeBody.kind).toBe('messages')
    expect(wakeBody.reads[0]!.facts.some(fact => fact.body.includes('only you'))).toBe(true)

    // A replies under its own resolved identity (no --state, just --handle).
    const reply = await run(process.execPath, [scriptPath, 'send', 'reply',
      '--workspace', alpha, '--handle', 'visitor-a',
      '--thread', wakeBody.reads[0]!.threadRef, '--base-revision', String(wakeBody.reads[0]!.baseRevision),
      '--body', 'ack from visitor-a'], { env })
    expect(JSON.parse(reply.stdout)).toMatchObject({ kind: 'committed' })
    expect(ledger.inbox(scout, { workspaceId: alpha }).totalUnreadCount).toBeGreaterThan(0)
  })

  it('syncs a heartbeat snapshot and caches it for the watch piggyback', async () => {
    const { ledger } = await openLedger()
    const channelRef = await seedTeam(ledger)
    const api = await new AgentTeamExternalApi(ledgerCore(ledger), { port: 0, token: 'test-secret' }).start()
    cleanups.push(() => api.stop())
    const port = api.boundPort
    if (port === undefined) throw new Error('gateway did not bind')
    const stateFile = join(await mkdtemp(join(tmpdir(), 'agent-team-client-')), 'state.json')
    cleanups.push(() => rm(stateFile, { force: true }))

    const joinOut = await run(process.execPath, [scriptPath, 'join', '--url', `http://127.0.0.1:${port}`, '--workspace', alpha,
      '--token', 'test-secret', '--handle', 'visitor', '--state', stateFile])
    const joined = JSON.parse(joinOut.stdout) as { memberId: string }

    // A heartbeat without any payload refuses before any round trip.
    const empty = await run(process.execPath, [scriptPath, 'heartbeat', '--state', stateFile]).catch(error => error)
    expect(String(empty.stderr)).toContain('heartbeat requires --note')

    const beat = await run(process.execPath, [scriptPath, 'heartbeat', '--state', stateFile,
      '--note', 'fixing the login bug',
      '--entries', JSON.stringify([{ role: 'user', text: 'fix login' }, { role: 'assistant', text: 'on it' }])])
    const beatBody = JSON.parse(beat.stdout) as { lastBeatAt: string; note?: string }
    expect(beatBody.lastBeatAt).toBeDefined()
    expect(beatBody.note).toBe('fixing the login bug')
    // The snapshot rides the state file, so a later watch keeps presence fresh
    // with the same payload without the model doing anything.
    const state = JSON.parse(await readFile(stateFile, 'utf8')) as { lastHeartbeat?: { note?: string } }
    expect(state.lastHeartbeat?.note).toBe('fixing the login bug')

    // A quiet watch with the cached snapshot still exits quiet — the beats are
    // invisible to the inbox (they are not Team messages).
    const quiet = await run(process.execPath, [scriptPath, 'watch', '--interval', '1', '--timeout', '2', '--state', stateFile])
    expect(JSON.parse(quiet.stdout)).toMatchObject({ kind: 'quiet' })
    expect(ledger.inbox(memberActor(joined.memberId, 'visitor'), { workspaceId: alpha }).totalUnreadCount).toBe(0)
  })

  it('wakes on a DM addressed to it even with an empty inbox', async () => {
    const { ledger } = await openLedger()
    const channelRef = await seedTeam(ledger)
    const api = await new AgentTeamExternalApi(ledgerCore(ledger), { port: 0, token: 'test-secret' }).start()
    cleanups.push(() => api.stop())
    const port = api.boundPort
    if (port === undefined) throw new Error('gateway did not bind')
    const stateFile = join(await mkdtemp(join(tmpdir(), 'agent-team-client-')), 'state.json')
    cleanups.push(() => rm(stateFile, { force: true }))

    const joinOut = await run(process.execPath, [scriptPath, 'join', '--url', `http://127.0.0.1:${port}`, '--workspace', alpha,
      '--token', 'test-secret', '--handle', 'visitor', '--state', stateFile])
    const joined = JSON.parse(joinOut.stdout) as { memberId: string }

    // The bug this pins: a DM never enters the Inbox projection, and the
    // external member has no live session for the relay — the watch must
    // surface it anyway, or the message is invisible to a poller forever.
    await ledger.sendDm({ requestId: requestId('dm-wake'), workspaceId: alpha, recipientMemberId: joined.memberId as never, body: 'direct question for you', actor: scout })
    const wake = await run(process.execPath, [scriptPath, 'watch', '--interval', '1', '--timeout', '20', '--state', stateFile])
    const wakeBody = JSON.parse(wake.stdout) as { kind: string; reads: unknown[]; dms: { from: string; body: string }[] }
    expect(wakeBody.kind).toBe('messages')
    expect(wakeBody.reads).toEqual([])
    expect(wakeBody.dms).toHaveLength(1)
    expect(wakeBody.dms[0]).toMatchObject({ from: scoutId, body: 'direct question for you' })

    // The cursor advanced with the wake: the next watch is quiet again.
    const state = JSON.parse(await readFile(stateFile, 'utf8')) as { lastDmSequence?: number }
    expect(state.lastDmSequence).toBeGreaterThan(0)
    const quiet = await run(process.execPath, [scriptPath, 'watch', '--interval', '1', '--timeout', '2', '--state', stateFile])
    expect(JSON.parse(quiet.stdout)).toMatchObject({ kind: 'quiet' })

    // The standalone dms command still lists history on demand.
    const listed = await run(process.execPath, [scriptPath, 'dms', '--state', stateFile])
    expect(JSON.parse(listed.stdout).dms).toHaveLength(1)
  })

  it('exposes every Topic command through the authenticated gateway and keeps cursors independent', async () => {
    const { ledger } = await openLedger()
    await seedTeam(ledger)
    const api = await new AgentTeamExternalApi(ledgerCore(ledger), { port: 0, token: 'test-secret' }).start()
    cleanups.push(() => api.stop())
    const port = api.boundPort
    if (port === undefined) throw new Error('gateway did not bind')
    const stateFile = join(await mkdtemp(join(tmpdir(), 'agent-team-client-')), 'state.json')
    cleanups.push(() => rm(stateFile, { force: true }))
    const joined = JSON.parse((await run(process.execPath, [scriptPath, 'join',
      '--url', `http://127.0.0.1:${port}`, '--workspace', alpha, '--token', 'test-secret',
      '--handle', 'topic-reader', '--state', stateFile])).stdout) as { memberId: string }
    const memberId = joined.memberId as AgentTeamMemberId

    expect(JSON.parse((await run(process.execPath, [scriptPath, 'topic', 'list', '--state', stateFile])).stdout)).toEqual({ items: [] })
    expect(JSON.parse((await run(process.execPath, [scriptPath, 'topic', 'sub',
      '--topic', 'software.release', '--description', 'verify compatibility', '--state', stateFile])).stdout))
      .toMatchObject({ active: true, subscription: { memberId, description: 'verify compatibility' } })
    const published = JSON.parse((await run(process.execPath, [scriptPath, 'topic', 'pub',
      '--topic', 'software.release', '--body', 'version 2 is ready', '--state', stateFile])).stdout) as {
      broadcast: { sequence: number }
    }
    expect(ledger.topicBroadcasts({ topic: 'software.release' as never, limit: 1 }).items[0]?.body).toBe('version 2 is ready')
    const polled = JSON.parse((await run(process.execPath, [scriptPath, 'topic', 'events',
      '--after', '0', '--limit', '10', '--state', stateFile])).stdout) as {
      events: { broadcast: { sequence: number; body: string } }[]
    }
    expect(polled.events).toEqual([expect.objectContaining({ broadcast: expect.objectContaining({ sequence: published.broadcast.sequence, body: 'version 2 is ready' }) })])
    expect(JSON.parse((await run(process.execPath, [scriptPath, 'topic', 'ack',
      '--through', String(published.broadcast.sequence), '--state', stateFile])).stdout))
      .toMatchObject({ throughSequence: published.broadcast.sequence })
    expect(JSON.parse((await run(process.execPath, [scriptPath, 'topic', 'unsub',
      '--topic', 'software.release', '--state', stateFile])).stdout)).toMatchObject({ active: false, memberId })
    expect(ledger.pollTopicEvents(memberActor(memberId, 'topic-reader'), { after: published.broadcast.sequence }).events).toEqual([])
    await ledger.publishTopic({ requestId: requestId('after-unsub'), workspaceId: alpha,
      topic: 'software.release' as never, body: 'not for former subscribers', actor: scout })
    expect(ledger.pollTopicEvents(memberActor(memberId, 'topic-reader'), { after: published.broadcast.sequence }).events).toEqual([])
  })

  it('keeps Topic cursor saves monotonic when concurrent acknowledgements finish out of order', async () => {
    let releaseFirst!: () => void
    const firstGate = new Promise<void>(resolve => { releaseFirst = resolve })
    const url = await startClientServer((request, response) => {
      if (request.url?.endsWith('/members')) {
        respond(response, { workspaceId: alpha, memberId: 'member:visitor', token: 'member-secret', handle: 'visitor' })
      } else if (request.url?.endsWith('/topic-events/ack')) {
        let body = ''
        request.setEncoding('utf8')
        request.on('data', chunk => { body += chunk })
        request.on('end', async () => {
          const throughSequence = JSON.parse(body).throughSequence
          if (throughSequence === 7) await firstGate
          respond(response, { throughSequence })
        })
      } else {
        response.writeHead(404)
        response.end()
      }
    })
    const directory = await mkdtemp(join(tmpdir(), 'agent-team-client-'))
    cleanups.push(() => rm(directory, { recursive: true }))
    const stateFile = join(directory, 'state.json')
    await run(process.execPath, [scriptPath, 'join', '--url', url, '--workspace', alpha,
      '--token', 'test-secret', '--handle', 'visitor', '--state', stateFile])

    const first = run(process.execPath, [scriptPath, 'topic', 'ack', '--through', '7', '--state', stateFile])
    await vi.waitFor(async () => {
      const state = JSON.parse(await readFile(stateFile, 'utf8'))
      expect(state).not.toHaveProperty('lastTopicSequence')
    })
    const second = await run(process.execPath, [scriptPath, 'topic', 'ack', '--through', '9', '--state', stateFile])
    expect(JSON.parse(second.stdout)).toMatchObject({ throughSequence: 9 })
    releaseFirst()
    await first
    expect(JSON.parse(await readFile(stateFile, 'utf8'))).toMatchObject({ lastTopicSequence: 9 })
  })

  it('emits Topic wakes independently and advances only the Topic cursor after a successful ack', async () => {
    const broadcast = (sequence: number) => ({
      broadcastId: `broadcast:${sequence}`, sequence, occurredAt: '', sourceWorkspaceId: alpha,
      publisherMemberId: scoutId, topic: 'software.release', body: `release ${sequence}`, recipientMemberIds: ['member:visitor'],
    })
    let acknowledged = 0
    let ackCalls = 0
    const url = await startClientServer((request, response) => {
      if (request.url?.endsWith('/members')) {
        respond(response, { workspaceId: alpha, memberId: 'member:visitor', token: 'member-secret', handle: 'visitor' })
      } else if (request.url?.endsWith('/presence')) {
        respond(response, {})
      } else if (request.url?.endsWith('/inbox')) {
        respond(response, { items: [], totalUnreadCount: 0 })
      } else if (request.url?.includes('/dms?')) {
        respond(response, { dms: [], hasMore: false })
      } else if (request.url?.includes('/topic-events?')) {
        const after = Number(new URL(request.url, url).searchParams.get('after') ?? 0)
        const events = [7, 9].filter(sequence => sequence > Math.max(after, acknowledged)).map(sequence => ({ broadcast: broadcast(sequence), cursor: sequence }))
        const last = events.at(-1)!
        respond(response, { cursor: acknowledged, ...(events.length > 0 ? { nextCursor: last.cursor } : {}), events, hasMore: false })
      } else if (request.url?.endsWith('/topic-events/ack')) {
        let body = ''
        request.setEncoding('utf8')
        request.on('data', chunk => { body += chunk })
        request.on('end', () => {
          if (ackCalls++ === 0) {
            response.writeHead(503, { 'content-type': 'application/json' })
            response.end(JSON.stringify({ error: { message: 'ack temporarily unavailable' } }))
            return
          }
          acknowledged = JSON.parse(body).throughSequence
          respond(response, { throughSequence: acknowledged })
        })
      } else if (request.url?.endsWith('/heartbeat')) {
        respond(response, { lastBeatAt: '' })
      } else {
        response.writeHead(404)
        response.end()
      }
    })
    const directory = await mkdtemp(join(tmpdir(), 'agent-team-client-'))
    cleanups.push(() => rm(directory, { recursive: true }))
    const stateFile = join(directory, 'state.json')
    await run(process.execPath, [scriptPath, 'join', '--url', url, '--workspace', alpha,
      '--token', 'test-secret', '--handle', 'visitor', '--state', stateFile])

    const failed = await run(process.execPath, [scriptPath, 'watch', '--interval', '1', '--timeout', '5', '--state', stateFile]).catch(error => error)
    expect(String(failed.stderr)).toContain('ack temporarily unavailable')
    expect(JSON.parse(failed.stdout)).toMatchObject({ kind: 'topic-events', events: [{ cursor: 7 }, { cursor: 9 }] })
    expect(JSON.parse(await readFile(stateFile, 'utf8'))).not.toHaveProperty('lastTopicSequence')

    const recovered = await run(process.execPath, [scriptPath, 'watch', '--interval', '1', '--timeout', '5', '--state', stateFile])
    expect(JSON.parse(recovered.stdout)).toMatchObject({ kind: 'topic-events', events: [{ cursor: 7 }, { cursor: 9 }] })
    const state = JSON.parse(await readFile(stateFile, 'utf8')) as { lastTopicSequence?: number; lastDmSequence?: number }
    expect(state.lastTopicSequence).toBe(9)
    expect(state.lastDmSequence).toBeUndefined()
    const quiet = await run(process.execPath, [scriptPath, 'watch', '--interval', '1', '--timeout', '2', '--state', stateFile])
    expect(JSON.parse(quiet.stdout)).toMatchObject({ kind: 'quiet' })
  })
})
