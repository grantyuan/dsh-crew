import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
// Every test here boots a Host over a throwaway tree, and the windows lane has
// stretched one cold replay to 2.7s against vitest's 5s default (worst of 11 CI
// runs, 2026-09-17..21). The SQLite case below keeps its own 30s argument.
vi.setConfig({ testTimeout: 30_000 })
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import Storage from '@deepseek-ai/dsh-storage'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import { DomainFacility } from '@deepseek-ai/dsh-storage-domain'
import type { KvTable } from '@deepseek-ai/dsh-storage-domain'
import { SqliteStorageBackend } from '../src/vendor/storage-sqlite/index.ts'
import { SessionId } from '@deepseek-ai/dsh-session'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { MemoryMediaPool, MemoryStorageBackend } from './helpers/memory-backend.ts'
import { snapshotReadData, receiptReadData } from './helpers/legacy-thread-read.ts'
import AgentTeam, { AGENT_TEAM_ASSISTANT_HANDLE, AGENT_TEAM_ASSISTANT_MEMBER_ID, AGENT_TEAM_HUMAN_HANDLE, AGENT_TEAM_HUMAN_MEMBER_ID, AGENT_TEAM_INITIALIZE_REQUEST_ID } from '../src/index.ts'
import { toolsFake } from './helpers/tools-fake.ts'
import { AgentTeamLedger, agentTeamAssistantActor, agentTeamHumanActor, isThreadReadSnapshot, MAX_PENDING_INTERRUPTS } from '../src/ledger.ts'
import { agentTeamDomainSpec } from '../src/spec.ts'
import * as agentTeamInvariant from '../src/invariant.ts'
import type { AgentTeamAgentMember, AgentTeamChannelRef, AgentTeamContextCheckpointRef, AgentTeamMemberActor, AgentTeamMemberId, AgentTeamMemberModelSchedule, AgentTeamMemberStopSchedule, AgentTeamOperation, AgentTeamOperationId, AgentTeamRequestId, AgentTeamScheduleRecurrence, AgentTeamTask, AgentTeamTaskRef, AgentTeamThreadReadData, AgentTeamThreadReadOperation, AgentTeamThreadReadReceipt, AgentTeamThreadReadResult, AgentTeamThreadRef, AgentTeamTopicName } from '../src/types.ts'

interface TeamHarness {
  readonly ctx: Context
  readonly fiber: Awaited<ReturnType<Context['plugin']>>
  readonly facility: DomainFacility
}

const cleanups: Array<() => Promise<void>> = []
const alpha = WorkspaceId('workspace:alpha')
const beta = WorkspaceId('workspace:beta')
const requestId = (value: string): AgentTeamRequestId => value as AgentTeamRequestId

afterEach(async () => {
  await Promise.all(cleanups.splice(0).map(cleanup => cleanup()))
})

async function harness(pool = new MemoryMediaPool(), workspaceIds = [alpha]): Promise<TeamHarness> {
  const ctx = new Context()
  await ctx.plugin(Storage)
  ctx.storage.backend.register('memory', new MemoryStorageBackend(pool))
  const facility = new DomainFacility(ctx, { backend: 'memory', routes: {} })
  ctx.storage.mount('domain', facility)
  ctx.provide('storageDomain', facility)
  ctx.provide('workspaceRegistry', {
    get: (id: WorkspaceId) => workspaceIds.includes(id) ? { id, path: process.cwd(), attachSession: async () => {} } : undefined,
    list: () => workspaceIds.map(id => ({ id, path: process.cwd() })),
    archiveSession: async () => {},
  })
  ctx.provide('agents', { create: async () => { throw new Error('unused') }, resume: async () => { throw new Error('unused') } })
  ctx.provide('agentDefaultModel', { currentSelection: () => ({ provider: 'mock', model: 'mock' }) })
  ctx.provide('agentPresets', { mount: async () => { throw new Error('unused') } })
  ctx.provide('tools', toolsFake())
  // Inject-list requirement; these tests never assemble a prompt (no live sessions).
  ctx.provide('systemPrompt', { assemble: async () => ({ sections: [], contexts: [], tools: [], variables: {} }) })
  ctx.provide('sessionPersistence', { list: async () => [] })
  await ctx.plugin(PersistedSessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  const fiber = await ctx.plugin(AgentTeam)
  cleanups.push(async () => { await fiber.dispose(); await facility.closeAll() })
  return { ctx, fiber, facility }
}

async function sqliteHarness(path: string): Promise<TeamHarness> {
  const ctx = new Context()
  await ctx.plugin(Storage)
  const backend = new SqliteStorageBackend({ path, journalMode: 'delete' })
  ctx.storage.backend.register('sqlite', backend)
  const facility = new DomainFacility(ctx, { backend: 'sqlite', routes: {} })
  ctx.storage.mount('domain', facility)
  ctx.provide('storageDomain', facility)
  ctx.provide('workspaceRegistry', { get: (id: WorkspaceId) => ({ id, path: process.cwd(), attachSession: async () => {}, archiveSession: async () => {} }), list: () => [] })
  ctx.provide('agents', { create: async () => { throw new Error('unused') }, resume: async () => { throw new Error('unused') } })
  ctx.provide('agentDefaultModel', { currentSelection: () => ({ provider: 'mock', model: 'mock' }) })
  ctx.provide('agentPresets', { mount: async () => { throw new Error('unused') } })
  ctx.provide('tools', toolsFake())
  // Inject-list requirement; these tests never assemble a prompt (no live sessions).
  ctx.provide('systemPrompt', { assemble: async () => ({ sections: [], contexts: [], tools: [], variables: {} }) })
  ctx.provide('sessionPersistence', { list: async () => [] })
  await ctx.plugin(PersistedSessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  const fiber = await ctx.plugin(AgentTeam)
  cleanups.push(async () => { await fiber.dispose(); await facility.closeAll(); await backend.close() })
  return { ctx, fiber, facility }
}

function storedPool(records: Array<[string, unknown]>, version: number = agentTeamDomainSpec.version): MemoryMediaPool {
  const pool = new MemoryMediaPool()
  pool.versions.set('agent_team', version)
  pool.media.set('agent_team', { tables: new Map([['operations', new Map(records)]]), global: null })
  return pool
}

function committed<T extends { readonly kind: string }>(result: T): Extract<T, { readonly kind: 'committed' }> {
  if (result.kind !== 'committed') throw new Error(`expected committed result, received ${result.kind}`)
  return result as Extract<T, { readonly kind: 'committed' }>
}

function withTask<T extends { readonly task?: AgentTeamTask }>(result: T): T & { readonly task: AgentTeamTask } {
  if (result.task === undefined) throw new Error('expected Task overlay')
  return result as T & { readonly task: AgentTeamTask }
}

function replayLedger(test: TeamHarness): AgentTeamLedger {
  return new AgentTeamLedger(test.facility.get('agent_team')!.table('operations') as unknown as KvTable<AgentTeamOperationId, AgentTeamOperation>)
}

/**
 * cordis 4.2 aggregates synchronous listener failures into an
 * `AggregateError` ("one or more listeners … failed"); unwrap it back to the
 * listener messages so an emit assertion can still name the original fault.
 */
function emitRaisedMessages(raised: unknown): string {
  if (!(raised instanceof AggregateError)) return raised instanceof Error ? raised.message : String(raised)
  return raised.errors.map(error => (error instanceof Error ? error.message : String(error))).join('\n')
}

async function addLedgerMember(
  ledger: AgentTeamLedger,
  channelRef: string | undefined,
  memberId = `member:agent-${crypto.randomUUID()}`,
  description = 'Test Agent',
  handle = memberId.slice('member:'.length),
): Promise<{ readonly member: AgentTeamAgentMember; readonly actor: AgentTeamMemberActor }> {
  const member: AgentTeamAgentMember = {
    memberId: memberId as never,
    sessionId: SessionId(`session:${memberId}`),
    workspaceId: alpha,
    handle,
    description,
    presetId: 'team-member',
    privateMemoryPath: `/tmp/${memberId}`,
    state: 'enabled',
  }
  await ledger.addMember({ requestId: requestId(`add:${memberId}`), actor: agentTeamHumanActor(), member, handle: member.handle,
    description: member.description, presetId: member.presetId, workspaceId: alpha,
    channelRefs: channelRef === undefined ? [] : [channelRef as never] })
  return { member, actor: { kind: 'member', memberId: member.memberId, handle: member.handle } }
}

describe('AgentTeam durable stop state', () => {
  it('keeps the Session and identity across graceful stop, continue, and cold replay', async () => {
    const test = await harness()
    const ledger = replayLedger(test)
    const { member } = await addLedgerMember(ledger, undefined)
    const peer = await addLedgerMember(ledger, undefined, 'member:stop-peer', '', 'peer')
    const request = { requestId: requestId('stop'), workspaceId: alpha, memberId: member.memberId, action: 'stop' as const, actor: agentTeamHumanActor() }
    const channel = await ledger.createChannel({ requestId: requestId('stop-channel'), workspaceId: alpha, name: 'work', description: '', memberIds: [member.memberId, peer.member.memberId], actor: agentTeamHumanActor() })
    const stopped = await ledger.changeMemberStopState(request)
    expect(stopped.value.member).toMatchObject({ sessionId: member.sessionId, state: 'enabled', stopState: { phase: 'stopping', mode: 'graceful', requestedBy: 'human' } })
    expect((await ledger.changeMemberStopState(request)).committed).toBe(false)
    await expect(ledger.sendMessage({ requestId: requestId('member-wake'), workspaceId: alpha, channelRef: channel.value.channel.channelRef, body: 'wake', recipients: [member.memberId], asTask: false, actor: peer.actor })).rejects.toThrow(/stopped/)
    const continued = await ledger.changeMemberStopState({ requestId: requestId('continue'), workspaceId: alpha, memberId: member.memberId, action: 'continue', actor: agentTeamHumanActor() })
    expect(continued.value.member.sessionId).toBe(member.sessionId)
    expect(continued.value.member.stopState).toBeUndefined()
    const replay = replayLedger(test)
    expect(replay.getMember(member.memberId)).toEqual(continued.value.member)
    replay.validate()
  })
  it('replays a stop request from a joined Workspace without changing its identity', async () => {
    const test = await harness(new MemoryMediaPool(), [alpha, beta])
    const ledger = replayLedger(test)
    const { member } = await addLedgerMember(ledger, undefined)
    await ledger.joinWorkspace({ requestId: requestId('joined-stop-join'), workspaceId: beta, memberId: member.memberId, actor: agentTeamHumanActor() })
    const request = { requestId: requestId('joined-stop'), workspaceId: beta, memberId: member.memberId, action: 'stop-now' as const, actor: agentTeamHumanActor() }
    const first = await ledger.changeMemberStopState(request)

    const replay = await ledger.changeMemberStopState(request)
    expect(replay.committed).toBe(false)
    expect(replay.value).toEqual(first.value)
    expect(ledger.getMember(member.memberId)).toMatchObject({ workspaceId: alpha, stopState: { phase: 'stopped' } })
    replayLedger(test).validate()
  })
  it('replays a joined-Workspace stop after the Member leaves that Workspace', async () => {
    const test = await harness(new MemoryMediaPool(), [alpha, beta])
    const ledger = replayLedger(test)
    const { member } = await addLedgerMember(ledger, undefined)
    await ledger.joinWorkspace({ requestId: requestId('left-stop-join'), workspaceId: beta, memberId: member.memberId, actor: agentTeamHumanActor() })
    const request = { requestId: requestId('left-stop'), workspaceId: beta, memberId: member.memberId, action: 'stop-now' as const, actor: agentTeamHumanActor() }
    const first = await ledger.changeMemberStopState(request)
    await ledger.leaveWorkspace({ requestId: requestId('left-stop-leave'), workspaceId: beta, memberId: member.memberId, actor: agentTeamHumanActor() })

    const replay = await ledger.changeMemberStopState(request)
    expect(replay.committed).toBe(false)
    expect(replay.value).toEqual(first.value)
    expect(ledger.workspacesOf(member.memberId)).toEqual([alpha])
    replayLedger(test).validate()
  })
  it('rejects graceful finalization when the queued current episode differs from expectedRequestedAt', async () => {
    const test = await harness()
    const ledger = replayLedger(test)
    const { member } = await addLedgerMember(ledger, undefined)
    const first = await ledger.changeMemberStopState({ requestId: requestId('episode-mismatch-first'), workspaceId: alpha, memberId: member.memberId, action: 'stop', actor: agentTeamHumanActor() })
    const continued = ledger.changeMemberStopState({ requestId: requestId('episode-mismatch-continue'), workspaceId: alpha, memberId: member.memberId, action: 'continue', actor: agentTeamHumanActor() })
    const finalization = expect(ledger.changeMemberStopState({
      requestId: requestId('episode-mismatch-finish'), workspaceId: alpha, memberId: member.memberId, action: 'stop-now', actor: agentTeamHumanActor(),
      expectedRequestedAt: first.value.member.stopState!.requestedAt,
    })).rejects.toThrow(/different operation or payload/)
    await continued
    const current = ledger.getMember(member.memberId)
    expect(current).toBeDefined()
    expect(current!.stopState).toBeUndefined()

    await finalization
    expect(ledger.getMember(member.memberId)).toEqual(current)
    replayLedger(test).validate()
  })
  it('finalizes only the expected graceful episode', async () => {
    const test = await harness()
    const ledger = replayLedger(test)
    const { member } = await addLedgerMember(ledger, undefined)
    const stopping = await ledger.changeMemberStopState({ requestId: requestId('expected-finish-stop'), workspaceId: alpha, memberId: member.memberId, action: 'stop', actor: agentTeamHumanActor() })
    const expectedRequestedAt = stopping.value.member.stopState!.requestedAt
    const request = { requestId: requestId('expected-finish'), workspaceId: alpha, memberId: member.memberId, action: 'stop-now' as const, actor: agentTeamHumanActor(), expectedRequestedAt }
    const stopped = await ledger.changeMemberStopState(request)
    expect(stopped.committed).toBe(true)
    expect(stopped.value.member.stopState).toEqual({ mode: 'graceful', phase: 'stopped', requestedBy: 'human', requestedAt: expectedRequestedAt })
    expect((await ledger.changeMemberStopState(request)).committed).toBe(false)
    replayLedger(test).validate()
  })
  it('keeps an old stop-now request id replay-safe after continue and a new episode', async () => {
    const test = await harness()
    const ledger = replayLedger(test)
    const { member } = await addLedgerMember(ledger, undefined)
    const request = { requestId: requestId('old-immediate'), workspaceId: alpha, memberId: member.memberId, action: 'stop-now' as const, actor: agentTeamHumanActor() }
    const first = await ledger.changeMemberStopState(request)
    await ledger.changeMemberStopState({ requestId: requestId('old-immediate-continue'), workspaceId: alpha, memberId: member.memberId, action: 'continue', actor: agentTeamHumanActor() })
    const second = await ledger.changeMemberStopState({ requestId: requestId('old-immediate-new'), workspaceId: alpha, memberId: member.memberId, action: 'stop', actor: agentTeamHumanActor() })
    const current = ledger.getMember(member.memberId)
    expect(current).toBeDefined()

    const replay = await ledger.changeMemberStopState({ ...request, expectedRequestedAt: first.value.member.stopState!.requestedAt })
    expect(replay.committed).toBe(false)
    expect(replay.value).toEqual(first.value)
    expect(ledger.getMember(member.memberId)).toEqual(current)
    expect(current!.stopState?.requestedAt).toBe(second.value.member.stopState?.requestedAt)
    replayLedger(test).validate()
  })
  it('rejects replay when expectedRequestedAt names a different episode than the recorded operation', async () => {
    const test = await harness()
    const ledger = replayLedger(test)
    const { member } = await addLedgerMember(ledger, undefined)
    const request = { requestId: requestId('replay-episode'), workspaceId: alpha, memberId: member.memberId, action: 'stop-now' as const, actor: agentTeamHumanActor() }
    await ledger.changeMemberStopState(request)
    await expect(ledger.changeMemberStopState({ ...request, expectedRequestedAt: '2000-01-01T00:00:00.000Z' })).rejects.toThrow(/request id 'replay-episode' was reused with a different operation or payload/)
    replayLedger(test).validate()
  })
  it('lets Human stop-now take ownership of a schedule-created stopping episode', async () => {
    const test = await harness()
    const ledger = replayLedger(test)
    const { member } = await addLedgerMember(ledger, undefined)
    const scheduled = await ledger.changeMemberStopState({ requestId: requestId('takeover-schedule-stop'), workspaceId: alpha, memberId: member.memberId, action: 'stop', actor: agentTeamHumanActor(), requestedBy: 'schedule' })
    const scheduledRequestedAt = scheduled.value.member.stopState!.requestedAt
    const takeover = await ledger.changeMemberStopState({
      requestId: requestId('takeover-human-stop'), workspaceId: alpha, memberId: member.memberId, action: 'stop-now', actor: agentTeamHumanActor(),
      expectedRequestedAt: scheduledRequestedAt,
    })
    expect(takeover.committed).toBe(true)
    expect(takeover.value.member.stopState).toEqual({ mode: 'immediate', phase: 'stopped', requestedBy: 'human', requestedAt: expect.any(String) })
    expect(takeover.value.member.stopState!.requestedAt).not.toBe(scheduledRequestedAt)

    await expect(ledger.changeMemberStopState({
      requestId: requestId('takeover-schedule-force'), workspaceId: alpha, memberId: member.memberId, action: 'stop-now', actor: agentTeamHumanActor(), requestedBy: 'schedule',
      expectedRequestedAt: scheduledRequestedAt,
    })).rejects.toThrow(/different operation or payload/)
    expect(ledger.getMember(member.memberId)!.stopState).toEqual(takeover.value.member.stopState)
    replayLedger(test).validate()
  })
  it('preserves ownership when Human completes an already-stopped schedule episode', async () => {
    const test = await harness()
    const ledger = replayLedger(test)
    const { member } = await addLedgerMember(ledger, undefined)
    await ledger.changeMemberStopState({ requestId: requestId('stopped-schedule-graceful'), workspaceId: alpha, memberId: member.memberId, action: 'stop', actor: agentTeamHumanActor(), requestedBy: 'schedule' })
    const scheduled = await ledger.changeMemberStopState({ requestId: requestId('stopped-schedule-force'), workspaceId: alpha, memberId: member.memberId, action: 'stop-now', actor: agentTeamHumanActor(), requestedBy: 'schedule' })
    const repeated = await ledger.changeMemberStopState({ requestId: requestId('stopped-schedule-human'), workspaceId: alpha, memberId: member.memberId, action: 'stop-now', actor: agentTeamHumanActor(), expectedRequestedAt: scheduled.value.member.stopState!.requestedAt })
    expect(repeated.value.member.stopState).toEqual(scheduled.value.member.stopState)
    expect(repeated.value.member.stopState).toMatchObject({ mode: 'graceful', phase: 'stopped', requestedBy: 'schedule' })
    replayLedger(test).validate()
  })
  it('blocks even the designated Leader from waking a stopped Member', async () => {
    const test = await harness()
    const ledger = replayLedger(test)
    const { member } = await addLedgerMember(ledger, undefined)
    const leader = await addLedgerMember(ledger, undefined, 'member:stop-leader', '', 'leader')
    await ledger.updateMember({ requestId: requestId('stop-designate'), memberId: leader.member.memberId, handle: leader.member.handle, description: leader.member.description, leader: true, actor: agentTeamHumanActor() })
    const channel = await ledger.createChannel({ requestId: requestId('leader-stop-channel'), workspaceId: alpha, name: 'work', description: '', memberIds: [member.memberId, leader.member.memberId], actor: agentTeamHumanActor() })
    await ledger.changeMemberStopState({ requestId: requestId('leader-stop'), workspaceId: alpha, memberId: member.memberId, action: 'stop-now', actor: agentTeamHumanActor() })
    await expect(ledger.sendMessage({ requestId: requestId('leader-stop-wake'), workspaceId: alpha, channelRef: channel.value.channel.channelRef, body: 'wake', recipients: [member.memberId], asTask: false, actor: leader.actor })).rejects.toThrow(/stopped/)
    await expect(ledger.sendMessage({ requestId: requestId('stopped-send'), workspaceId: alpha, channelRef: channel.value.channel.channelRef, body: 'work', recipients: [leader.member.memberId], asTask: false, actor: { kind: 'member', memberId: member.memberId, handle: member.handle } })).rejects.toThrow(/enabled Member authority/)
  })
  it('releases every active Claim when immediate stop completes', async () => {
    const test = await harness()
    const ledger = replayLedger(test)
    const { member, actor } = await addLedgerMember(ledger, undefined)
    const channel = await ledger.createChannel({ requestId: requestId('claim-stop-channel'), workspaceId: alpha, name: 'work', description: '', memberIds: [member.memberId], actor: agentTeamHumanActor() })
    const sent = withTask(committed((await ledger.sendMessage({ requestId: requestId('claim-stop-task'), workspaceId: alpha, channelRef: channel.value.channel.channelRef, body: 'Unfinished task', asTask: true, actor })).value))
    await ledger.changeClaim({ requestId: requestId('claim-stop-claim'), workspaceId: alpha, taskRef: sent.task.taskRef, baseRevision: sent.thread.revision, action: 'claim', direction: 'Implement', actor })
    await ledger.changeMemberStopState({ requestId: requestId('claim-stop'), workspaceId: alpha, memberId: member.memberId, action: 'stop-now', actor: agentTeamHumanActor() })
    const claims = await ledger.listClaims(agentTeamHumanActor(), { workspaceId: alpha, taskRef: sent.task.taskRef })
    expect(claims.claims).toMatchObject([{ owner: member.memberId, state: 'released' }])
    expect(ledger.tasksForWorkspace({ workspaceId: alpha }).tasks.find(task => task.taskRef === sent.task.taskRef)?.status).toBe('todo')
    replayLedger(test).validate()
  })
  it('retains Claims while stopping gracefully, releases them on completion, and does not reclaim on continue', async () => {
    const test = await harness()
    const ledger = replayLedger(test)
    const { member, actor } = await addLedgerMember(ledger, undefined)
    const channel = await ledger.createChannel({ requestId: requestId('graceful-claim-channel'), workspaceId: alpha, name: 'work', description: '', memberIds: [member.memberId], actor: agentTeamHumanActor() })
    const sent = withTask(committed((await ledger.sendMessage({ requestId: requestId('graceful-claim-task'), workspaceId: alpha, channelRef: channel.value.channel.channelRef, body: 'Unfinished task', asTask: true, actor })).value))
    await ledger.changeClaim({ requestId: requestId('graceful-claim-claim'), workspaceId: alpha, taskRef: sent.task.taskRef, baseRevision: sent.thread.revision, action: 'claim', direction: 'Implement', actor })
    const stopping = await ledger.changeMemberStopState({ requestId: requestId('graceful-claim-stop'), workspaceId: alpha, memberId: member.memberId, action: 'stop', actor: agentTeamHumanActor() })
    expect(stopping.value.releasedClaims).toEqual([])
    expect((await ledger.listClaims(agentTeamHumanActor(), { workspaceId: alpha, taskRef: sent.task.taskRef })).claims[0]?.state).toBe('active')
    const stopped = await ledger.changeMemberStopState({ requestId: requestId('graceful-claim-finish'), workspaceId: alpha, memberId: member.memberId, action: 'stop-now', actor: agentTeamHumanActor() })
    expect(stopped.value.releasedClaims).toHaveLength(1)
    expect(stopped.value.member.stopState).toMatchObject({ mode: 'graceful', phase: 'stopped' })
    await ledger.changeMemberStopState({ requestId: requestId('graceful-claim-continue'), workspaceId: alpha, memberId: member.memberId, action: 'continue', actor: agentTeamHumanActor() })
    expect((await ledger.listClaims(actor, { workspaceId: alpha, taskRef: sent.task.taskRef })).claims[0]?.state).toBe('released')
    replayLedger(test).validate()
  })
  it('keeps wrap-up Team operations available while stopping and rejects them once stopped', async () => {
    const test = await harness()
    const ledger = replayLedger(test)
    const { member, actor } = await addLedgerMember(ledger, undefined)
    const channel = await ledger.createChannel({ requestId: requestId('wrap-up-channel'), workspaceId: alpha, name: 'work', description: '', memberIds: [member.memberId], actor: agentTeamHumanActor() })
    const sent = withTask(committed((await ledger.sendMessage({ requestId: requestId('wrap-up-task'), workspaceId: alpha, channelRef: channel.value.channel.channelRef, body: 'Unfinished task', asTask: true, actor })).value))
    const claimed = committed((await ledger.changeClaim({ requestId: requestId('wrap-up-claim'), workspaceId: alpha, taskRef: sent.task.taskRef, baseRevision: sent.thread.revision, action: 'claim', direction: 'Implement', actor })).value)
    const reviewed = committed((await ledger.changeClaim({ requestId: requestId('wrap-up-review-claim'), workspaceId: alpha, taskRef: sent.task.taskRef, baseRevision: claimed.thread.revision, action: 'claim', direction: 'Review', actor })).value)
    await ledger.changeMemberStopState({ requestId: requestId('wrap-up-stop'), workspaceId: alpha, memberId: member.memberId, action: 'stop', actor: agentTeamHumanActor() })

    expect(() => ledger.inbox(actor, { workspaceId: alpha })).not.toThrow()
    await expect(ledger.readThread({ requestId: requestId('wrap-up-read'), workspaceId: alpha, taskRef: sent.task.taskRef, actor })).resolves.toMatchObject({ committed: false, value: { thread: { threadRef: sent.thread.threadRef } } })
    await expect(ledger.setMemberStatus({ requestId: requestId('wrap-up-status'), workspaceId: alpha, memberId: member.memberId, status: 'idle', actor })).resolves.toMatchObject({ committed: true })
    const replied = committed((await ledger.reply({ requestId: requestId('wrap-up-report'), workspaceId: alpha, taskRef: sent.task.taskRef, body: 'Wrap-up report: work remains', baseRevision: reviewed.thread.revision, recipients: [AGENT_TEAM_HUMAN_MEMBER_ID], actor })).value)
    const done = committed((await ledger.changeClaim({ requestId: requestId('wrap-up-complete'), workspaceId: alpha, taskRef: sent.task.taskRef, claimRef: reviewed.claim.claimRef, baseRevision: replied.thread.revision, action: 'done', actor })).value)
    await expect(ledger.changeClaim({ requestId: requestId('wrap-up-release'), workspaceId: alpha, taskRef: sent.task.taskRef, claimRef: claimed.claim.claimRef, baseRevision: done.thread.revision, action: 'release', actor })).resolves.toMatchObject({ committed: true })
    expect((await ledger.listClaims(actor, { workspaceId: alpha, taskRef: sent.task.taskRef })).claims).toEqual(expect.arrayContaining([
      expect.objectContaining({ claimRef: claimed.claim.claimRef, state: 'released' }),
      expect.objectContaining({ claimRef: reviewed.claim.claimRef, state: 'done' }),
    ]))

    await ledger.changeMemberStopState({ requestId: requestId('wrap-up-stopped'), workspaceId: alpha, memberId: member.memberId, action: 'stop-now', actor: agentTeamHumanActor(), expectedRequestedAt: ledger.getMember(member.memberId)!.stopState!.requestedAt })
    await expect(ledger.setMemberStatus({ requestId: requestId('after-stop-status'), workspaceId: alpha, memberId: member.memberId, status: 'idle', actor })).rejects.toThrow(/lacks enabled Member authority/)
    expect(() => ledger.inbox(actor, { workspaceId: alpha })).toThrow(/lacks enabled Member authority/)
    await expect(ledger.readThread({ requestId: requestId('after-stop-read'), workspaceId: alpha, taskRef: sent.task.taskRef, actor })).rejects.toThrow(/lacks enabled Member authority/)
    replayLedger(test).validate()
  })
  it('rejects moving a stopped Member back into graceful stopping', async () => {
    const test = await harness()
    const ledger = replayLedger(test)
    const { member } = await addLedgerMember(ledger, undefined)
    await ledger.changeMemberStopState({ requestId: requestId('stopped-regression-stop'), workspaceId: alpha, memberId: member.memberId, action: 'stop-now', actor: agentTeamHumanActor() })
    await expect(ledger.changeMemberStopState({ requestId: requestId('stopped-regression-stop-again'), workspaceId: alpha, memberId: member.memberId, action: 'stop', actor: agentTeamHumanActor() })).rejects.toThrow(/already stopped/)
  })
  it('rejects a forged stop snapshot that changes another Member fact', async () => {
    const test = await harness()
    const ledger = replayLedger(test)
    const { member } = await addLedgerMember(ledger, undefined)
    await ledger.changeMemberStopState({ requestId: requestId('forged-stop-fact'), workspaceId: alpha, memberId: member.memberId, action: 'stop', actor: agentTeamHumanActor() })
    const records = [...test.facility.get('agent_team')!.table('operations').entries()].map(([id, operation]) => {
      const typed = operation as AgentTeamOperation
      if (typed.kind !== 'team/member-stop-changed') return [id, typed] as [string, unknown]
      return [id, { ...typed, data: { ...typed.data, member: { ...typed.data.member, leader: true } } }] as [string, unknown]
    })
    await expect(harness(storedPool(records))).rejects.toThrow(/invalid Member stop transition/)
  })
  it('rejects a forged graceful completion timestamp', async () => {
    const test = await harness()
    const ledger = replayLedger(test)
    const { member } = await addLedgerMember(ledger, undefined)
    const stopping = await ledger.changeMemberStopState({ requestId: requestId('forged-stop-phase-start'), workspaceId: alpha, memberId: member.memberId, action: 'stop', actor: agentTeamHumanActor() })
    await ledger.changeMemberStopState({ requestId: requestId('forged-stop-phase-finish'), workspaceId: alpha, memberId: member.memberId, action: 'stop-now', actor: agentTeamHumanActor() })
    const records = [...test.facility.get('agent_team')!.table('operations').entries()].map(([id, operation]) => {
      const typed = operation as AgentTeamOperation
      if (typed.kind !== 'team/member-stop-changed') return [id, typed] as [string, unknown]
      if (typed.data.member.stopState?.phase === 'stopped') {
        return [id, { ...typed, data: { ...typed.data, member: { ...typed.data.member, stopState: { ...typed.data.member.stopState, requestedAt: '2099-01-01T00:00:00.000Z' } } } }] as [string, unknown]
      }
      return [id, { ...typed, data: { ...typed.data, member: { ...typed.data.member, stopState: { ...typed.data.member.stopState!, requestedAt: '2000-01-01T00:00:00.000Z' } } } }] as [string, unknown]
    })
    expect(stopping.value.member.stopState?.requestedAt).toBeDefined()
    await expect(harness(storedPool(records))).rejects.toThrow(/invalid Member stop transition/)
  })
})

describe('AgentTeam durable Thread Attention ledger', () => {
  it('replays Workspace participation without moving the default Workspace or Session', async () => {
    const test = await harness(new MemoryMediaPool(), [alpha, beta])
    const ledger = replayLedger(test)
    const { member, actor } = await addLedgerMember(ledger, undefined)
    const joinRequest = { requestId: requestId('workspace-join'), workspaceId: beta, memberId: member.memberId, actor: agentTeamHumanActor() }
    expect(ledger.workspacesOf(member.memberId)).toEqual([alpha])
    expect(() => ledger.view({ workspaceId: beta }, member.memberId)).toThrow(/another Workspace/)
    const joined = await ledger.joinWorkspace(joinRequest)
    expect(joined.committed).toBe(true)
    expect((await ledger.joinWorkspace(joinRequest)).committed).toBe(false)
    await expect(ledger.joinWorkspace({ ...joinRequest, workspaceId: alpha })).rejects.toThrow()
    expect(ledger.getMember(member.memberId)).toEqual(member)
    expect(ledger.view({ workspaceId: beta }, member.memberId).workspaces).toEqual([
      { workspaceId: alpha, default: true }, { workspaceId: beta, default: false },
    ])
    const channel = (await ledger.createChannel({ requestId: requestId('joined-channel'), workspaceId: beta,
      name: 'joined', description: '', memberIds: [member.memberId], actor: agentTeamHumanActor() })).value.channel
    const sent = committed((await ledger.sendMessage({ requestId: requestId('joined-message'), workspaceId: beta,
      channelRef: channel.channelRef, body: 'Working in beta', asTask: false, actor })).value)
    expect(sent.message.sender).toBe(member.memberId)
    const replay = replayLedger(test)
    expect(replay.workspacesOf(member.memberId)).toEqual([alpha, beta])
    expect(replay.getMember(member.memberId)).toEqual(member)
    expect(replay.view({ workspaceId: beta }, member.memberId).channels).toContainEqual(channel)
    replay.validate()
  })

  it('withdraws only the target Workspace and rejects subsequent work there', async () => {
    const test = await harness(new MemoryMediaPool(), [alpha, beta])
    const ledger = replayLedger(test)
    const { member, actor } = await addLedgerMember(ledger, undefined)
    await ledger.joinWorkspace({ requestId: requestId('join-beta'), workspaceId: beta, memberId: member.memberId, actor: agentTeamHumanActor() })
    const claims = []
    for (const workspaceId of [alpha, beta]) {
      const channel = (await ledger.createChannel({ requestId: requestId(`channel-${workspaceId}`), workspaceId,
        name: 'work', description: '', memberIds: [member.memberId], actor: agentTeamHumanActor() })).value.channel
      const sent = withTask(committed((await ledger.sendMessage({ requestId: requestId(`message-${workspaceId}`), workspaceId,
        channelRef: channel.channelRef, body: 'Task', asTask: true, actor })).value))
      const claim = committed((await ledger.changeClaim({ requestId: requestId(`claim-${workspaceId}`), workspaceId,
        taskRef: sent.task.taskRef, baseRevision: sent.thread.revision, action: 'claim', direction: 'Implement', actor })).value)
      claims.push({ workspaceId, channel, sent, claim })
    }
    const leaveRequest = { requestId: requestId('leave-beta'), workspaceId: beta, memberId: member.memberId, actor: agentTeamHumanActor() }
    const left = await ledger.leaveWorkspace(leaveRequest)
    expect(left.value.releasedClaims.map(claim => claim.claimRef)).toEqual([claims[1]!.claim.claim.claimRef])
    expect(left.value.removedAttention).toContainEqual({ memberId: member.memberId, threadRef: claims[1]!.sent.thread.threadRef })
    expect((await ledger.leaveWorkspace(leaveRequest)).committed).toBe(false)
    expect(ledger.workspacesOf(member.memberId)).toEqual([alpha])
    expect(ledger.getMember(member.memberId)).toEqual(member)
    expect(ledger.listClaims(actor, { workspaceId: alpha, taskRef: claims[0]!.sent.task.taskRef }).claims[0]?.state).toBe('active')
    expect(() => ledger.view({ workspaceId: beta }, member.memberId)).toThrow(/another Workspace/)
    expect(ledger.view({ workspaceId: beta }).members).not.toContainEqual({ channelRef: claims[1]!.channel.channelRef, memberId: member.memberId })
    await expect(ledger.reply({ requestId: requestId('reply-after-leave'), workspaceId: beta,
      threadRef: claims[1]!.sent.thread.threadRef, baseRevision: claims[1]!.claim.thread.revision, body: 'Late reply', actor })).rejects.toThrow(/another Workspace/)
    await expect(ledger.leaveWorkspace({ ...leaveRequest, requestId: requestId('leave-default'), workspaceId: alpha })).rejects.toThrow(/default Workspace/)
    const replay = replayLedger(test)
    expect(replay.workspacesOf(member.memberId)).toEqual([alpha])
    replay.validate()
    await replay.joinWorkspace({ ...leaveRequest, requestId: requestId('rejoin-beta') })
    expect(replay.view({ workspaceId: beta }, member.memberId).channels).toEqual([])
  })

  it('checks handle collisions across all participations, including suspended Members', async () => {
    const test = await harness(new MemoryMediaPool(), [alpha, beta])
    const ledger = replayLedger(test)
    const first = await addLedgerMember(ledger, undefined, 'member:first', '', 'builder')
    const second = await addLedgerMember(ledger, undefined, 'member:second', '', 'reviewer')
    await ledger.suspendMember({ requestId: requestId('suspend'), memberId: first.member.memberId, actor: agentTeamHumanActor() })
    await ledger.joinWorkspace({ requestId: requestId('join-first'), workspaceId: beta, memberId: first.member.memberId, actor: agentTeamHumanActor() })
    expect(ledger.getMember(first.member.memberId)?.state).toBe('suspended')
    const other = { ...second.member, memberId: 'member:beta-peer' as AgentTeamAgentMember['memberId'], workspaceId: beta, sessionId: SessionId('session:beta-peer') }
    await ledger.addMember({ requestId: requestId('beta-peer'), workspaceId: beta, member: other,
      handle: 'peer', description: '', presetId: 'team-member', channelRefs: [], actor: agentTeamHumanActor() })
    await expect(ledger.updateMember({ requestId: requestId('rename-collision'), memberId: first.member.memberId,
      handle: 'PEER', description: '', actor: agentTeamHumanActor() })).rejects.toThrow(/already active/)
    await ledger.updateMember({ requestId: requestId('rename-second'), memberId: second.member.memberId,
      handle: 'peer', description: '', actor: agentTeamHumanActor() })
    await expect(ledger.joinWorkspace({ requestId: requestId('join-collision'), workspaceId: beta,
      memberId: second.member.memberId, actor: agentTeamHumanActor() })).rejects.toThrow(/already active/)
    replayLedger(test).validate()
  })

  it('boots a v1 empty Team and rejects old ledger media', async () => {
    const pool = new MemoryMediaPool()
    const first = await harness(pool)
    expect(first.ctx.agentTeam.status()).toEqual({ initialized: true, sequence: 1, operationCount: 1, channelCount: 0, agentMemberCount: 0, humanMemberId: AGENT_TEAM_HUMAN_MEMBER_ID })
    const records = [...pool.media.get('agent_team')!.tables.get('operations')!.values()]
    await first.fiber.dispose()
    const replay = await first.ctx.plugin(AgentTeam)
    expect(first.ctx.agentTeam.status()).toMatchObject({ sequence: 1 })
    expect([...pool.media.get('agent_team')!.tables.get('operations')!.values()]).toEqual(records)
    await replay.dispose()
    await expect(harness(storedPool([], 9))).rejects.toThrow(/stamped v9, descriptor wants v1/)
  })

  it('creates a top-level Task, starts creator Attention, and returns no own unread work', async () => {
    const test = await harness()
    const channel = await test.ctx.agentTeam.createChannel({ requestId: requestId('channel'), workspaceId: alpha, name: 'engineering', description: 'Engineering work' })
    const sent = withTask(committed(await test.ctx.agentTeam.sendMessage({ asTask: true, requestId: requestId('start'), workspaceId: alpha, channelRef: channel.channel.channelRef, body: 'Investigate the regression' })))
    expect(sent).toMatchObject({ message: { topLevel: true, sender: AGENT_TEAM_HUMAN_MEMBER_ID }, task: { status: 'todo' }, attention: [expect.objectContaining({ memberId: AGENT_TEAM_HUMAN_MEMBER_ID, startSequence: sent.message.sequence, readThroughSequence: sent.message.sequence - 1 })] })
    // The creator's own Message is not unread for them, and the Thread they
    // started is already theirs to step back into: participation — writing a
    // Message there — is what admits the recent slice, so it is in the tail
    // from its first Message on, with nobody else in it yet.
    expect(test.ctx.agentTeam.inbox({ workspaceId: alpha })).toMatchObject({ items: [], totalUnreadCount: 0, totalDirectCount: 0,
      recent: [expect.objectContaining({ thread: expect.objectContaining({ threadRef: sent.task.threadRef }) })] })
    const attention = await test.ctx.agentTeam.changeAttention({ requestId: requestId('unfollow'), workspaceId: alpha, taskRef: sent.task.taskRef, action: 'unfollow' })
    expect(attention.attention).toBeUndefined()
    await expect(test.ctx.agentTeam.changeAttention({ requestId: requestId('again'), workspaceId: alpha, taskRef: sent.task.taskRef, action: 'unfollow' })).rejects.toThrow(/already unfollowed/)
    // Unfollowing stops the notifications, not the record: the Thread stays in
    // the tail of a reader who wrote in it.
    expect(test.ctx.agentTeam.inbox({ workspaceId: alpha })).toMatchObject({ recent: [expect.objectContaining({ thread: expect.objectContaining({ threadRef: sent.task.threadRef }) })] })
  })

  it('accepts a Task early and completes active Claims inside the same operation', async () => {
    const test = await harness()
    const channel = await test.ctx.agentTeam.createChannel({ requestId: requestId('channel'), workspaceId: alpha, name: 'engineering', description: 'Engineering work' })
    const started = withTask(committed(await test.ctx.agentTeam.sendMessage({ asTask: true, requestId: requestId('start'), workspaceId: alpha, channelRef: channel.channel.channelRef, body: 'Task' })))
    const ledger = replayLedger(test)
    const { member, actor } = await addLedgerMember(ledger, channel.channel.channelRef)
    const claimed = committed((await ledger.changeClaim({ requestId: requestId('claim'), workspaceId: alpha, taskRef: started.task.taskRef,
      action: 'claim', direction: 'review', baseRevision: started.thread.revision, actor })).value)
    expect(claimed.task.status).toBe('in_progress')

    const afterClaimRead = (await ledger.readThread({ requestId: requestId('read1'), workspaceId: alpha, taskRef: started.task.taskRef,
      actor: agentTeamHumanActor() })).value
    const accepted = committed((await ledger.changeTask({ requestId: requestId('accept'), workspaceId: alpha, taskRef: started.task.taskRef,
      action: 'accept', baseRevision: afterClaimRead.thread.revision, actor: agentTeamHumanActor() })).value)
    expect(accepted.task).toMatchObject({ status: 'done', resolution: 'accepted' })
    expect(accepted.claims).toHaveLength(1)
    expect(accepted.claims[0]).toMatchObject({ claimRef: claimed.claim.claimRef, owner: member.memberId, state: 'done' })
    expect(accepted.activity.kind).toBe('accept')
    expect(accepted.activity.completedClaimRefs).toEqual([claimed.claim.claimRef])

    // The completed Claim's owner wakes with an activity marker telling them
    // the Human accepted over their open Claim.
    const inbox = ledger.inbox(actor, { workspaceId: alpha })
    expect(inbox.totalUnreadCount).toBeGreaterThan(0)

    // Cold replay reproduces the same markers and validates the transition.
    const cold = replayLedger(test)
    expect(() => cold.validate()).not.toThrow()
    const replayed = cold.inbox(actor, { workspaceId: alpha })
    expect(replayed.items.map(item => item.thread.threadRef)).toEqual(inbox.items.map(item => item.thread.threadRef))
  })

  it('accepts an unclaimed todo Task directly and stays honest about the empty Claim list', async () => {
    const test = await harness()
    const channel = await test.ctx.agentTeam.createChannel({ requestId: requestId('channel'), workspaceId: alpha, name: 'engineering', description: 'Engineering work' })
    const started = withTask(committed(await test.ctx.agentTeam.sendMessage({ asTask: true, requestId: requestId('start'), workspaceId: alpha, channelRef: channel.channel.channelRef, body: 'Task' })))
    expect(started.task.status).toBe('todo')
    const ledger = replayLedger(test)

    const accepted = committed((await ledger.changeTask({ requestId: requestId('accept'), workspaceId: alpha, taskRef: started.task.taskRef,
      action: 'accept', baseRevision: started.thread.revision, actor: agentTeamHumanActor() })).value)
    // Direct acceptance of work finished outside the ledger: no Claims to
    // complete, so the activity carries no completion list. The acceptance
    // list is still written (explicitly empty): it is the durable
    // discriminator every done Claim owner is notified from, even when the
    // list is empty, and its presence distinguishes new accepts from legacy
    // records that carry neither list.
    expect(accepted.task).toMatchObject({ status: 'done', resolution: 'accepted' })
    expect(accepted.claims).toEqual([])
    expect(accepted.activity.kind).toBe('accept')
    expect(accepted.activity.completedClaimRefs).toBeUndefined()
    expect(accepted.activity.acceptedClaimRefs).toEqual([])

    const view = ledger.view({ workspaceId: alpha })
    expect(view.activities).toEqual([expect.objectContaining({ kind: 'accept', taskRef: started.task.taskRef })])
    expect(view.tasks.find(task => task.taskRef === started.task.taskRef)).toMatchObject({ status: 'done', resolution: 'accepted' })
    expect(ledger.inbox(agentTeamHumanActor(), { workspaceId: alpha })).toMatchObject({ items: [], totalUnreadCount: 0, totalDirectCount: 0,
      recent: [expect.objectContaining({ thread: expect.objectContaining({ threadRef: started.task.threadRef }) })] })
    // Cold replay reproduces the same projection and validates the transition.
    const cold = replayLedger(test)
    expect(() => cold.validate()).not.toThrow()
    expect(cold.view({ workspaceId: alpha }).tasks.find(task => task.taskRef === started.task.taskRef)).toMatchObject({ status: 'done', resolution: 'accepted' })
  })

  it('notifies every done Claim owner on a normal accept and dedupes multi-claim owners into one marker', async () => {
    const test = await harness()
    const channel = await test.ctx.agentTeam.createChannel({ requestId: requestId('channel'), workspaceId: alpha, name: 'engineering', description: 'Engineering work' })
    const started = withTask(committed(await test.ctx.agentTeam.sendMessage({ asTask: true, requestId: requestId('start'), workspaceId: alpha, channelRef: channel.channel.channelRef, body: 'Task' })))
    const ledger = replayLedger(test)
    const { actor } = await addLedgerMember(ledger, channel.channel.channelRef, 'member:agent-ship', 'ship')
    const { actor: actorTwo } = await addLedgerMember(ledger, channel.channel.channelRef, 'member:agent-fix', 'fix')
    // Two Claims: the same owner finished one earlier (normal flow, the claim
    // was done BEFORE the accept), another member still holds an active one.
    const firstRead = (await ledger.readThread({ requestId: requestId('read-claim-1'), workspaceId: alpha, taskRef: started.task.taskRef, actor })).value
    const firstClaim = committed((await ledger.changeClaim({ requestId: requestId('claim-1'), workspaceId: alpha, taskRef: started.task.taskRef,
      action: 'claim', direction: 'one', baseRevision: firstRead.thread.revision, actor })).value)
    const readDone1 = (await ledger.readThread({ requestId: requestId('read-done-1'), workspaceId: alpha, taskRef: started.task.taskRef, actor })).value
    committed((await ledger.changeClaim({ requestId: requestId('done-1'), workspaceId: alpha, taskRef: started.task.taskRef,
      action: 'done', claimRef: firstClaim.claim.claimRef, baseRevision: readDone1.thread.revision, actor })).value)
    const secondRead = (await ledger.readThread({ requestId: requestId('read-claim-2'), workspaceId: alpha, taskRef: started.task.taskRef, actor: actorTwo })).value
    const activeClaim = committed((await ledger.changeClaim({ requestId: requestId('claim-2'), workspaceId: alpha, taskRef: started.task.taskRef,
      action: 'claim', direction: 'two', baseRevision: secondRead.thread.revision, actor: actorTwo })).value)
    // The finished owner claims a second direction and finishes it too: both
    // done Claims belong to the same owner and must produce ONE marker.
    const thirdRead = (await ledger.readThread({ requestId: requestId('read-claim-3'), workspaceId: alpha, taskRef: started.task.taskRef, actor })).value
    const secondOwnClaim = committed((await ledger.changeClaim({ requestId: requestId('claim-3'), workspaceId: alpha, taskRef: started.task.taskRef,
      action: 'claim', direction: 'three', baseRevision: thirdRead.thread.revision, actor })).value)
    const readDone3 = (await ledger.readThread({ requestId: requestId('read-done-3'), workspaceId: alpha, taskRef: started.task.taskRef, actor })).value
    committed((await ledger.changeClaim({ requestId: requestId('done-3'), workspaceId: alpha, taskRef: started.task.taskRef,
      action: 'done', claimRef: secondOwnClaim.claim.claimRef, baseRevision: readDone3.thread.revision, actor })).value)

    const humanRead = (await ledger.readThread({ requestId: requestId('human-read-accept'), workspaceId: alpha, taskRef: started.task.taskRef,
      actor: agentTeamHumanActor() })).value
    const accepted = committed((await ledger.changeTask({ requestId: requestId('normal-accept'), workspaceId: alpha, taskRef: started.task.taskRef,
      action: 'accept', baseRevision: humanRead.thread.revision, actor: agentTeamHumanActor() })).value)
    // Early acceptance still completes the active Claim; the acceptance list
    // covers every done Claim at commit time — both the pre-finished pair and
    // the atomically completed one.
    expect(accepted.activity.completedClaimRefs).toEqual([activeClaim.claim.claimRef])
    expect(accepted.activity.acceptedClaimRefs).toEqual([firstClaim.claim.claimRef, activeClaim.claim.claimRef, secondOwnClaim.claim.claimRef].sort())

    // The previously-done owner wakes from a normal accept — the old ledger
    // stayed silent here — with exactly one unread item for this Thread.
    const inbox = ledger.inbox(actor, { workspaceId: alpha })
    expect(inbox.totalUnreadCount).toBe(1)
    expect(inbox.items[0]?.thread.threadRef).toBe(started.task.threadRef)
    const cold = replayLedger(test)
    expect(() => cold.validate()).not.toThrow()
    expect(cold.inbox(actor, { workspaceId: alpha }).totalUnreadCount).toBe(1)
  })

  it('cold-replays a legacy plain accept without the acceptance discriminator and keeps it silent', async () => {
    // The pre-discriminator ledger shape: a plain accept whose activity
    // carries NEITHER claim list and whose inbox delta is empty. The
    // validator must verify this shape exactly as recorded — computing the
    // marker recipients from today's all-done rule would fail the replay of
    // every existing ledger. The done owner has unfollowed after finishing
    // (legal once its Claim is no longer active), so the accept marker is
    // its only possible wake: the discriminator is what makes the
    // difference between the new shape (1 unread) and the legacy shape
    // (silent, exactly as recorded).
    const pool = new MemoryMediaPool()
    const test = await harness(pool)
    const channel = await test.ctx.agentTeam.createChannel({ requestId: requestId('channel'), workspaceId: alpha, name: 'engineering', description: 'Engineering work' })
    const started = withTask(committed(await test.ctx.agentTeam.sendMessage({ asTask: true, requestId: requestId('start'), workspaceId: alpha, channelRef: channel.channel.channelRef, body: 'Task' })))
    const ledger = replayLedger(test)
    const { actor } = await addLedgerMember(ledger, channel.channel.channelRef, 'member:agent-done', 'done-owner')
    const memberRead = (await ledger.readThread({ requestId: requestId('member-legacy-read'), workspaceId: alpha, taskRef: started.task.taskRef, actor })).value
    const claim = committed((await ledger.changeClaim({ requestId: requestId('legacy-claim'), workspaceId: alpha, taskRef: started.task.taskRef,
      action: 'claim', direction: 'legacy', baseRevision: memberRead.thread.revision, actor })).value)
    const readDone = (await ledger.readThread({ requestId: requestId('legacy-done-read'), workspaceId: alpha, taskRef: started.task.taskRef, actor })).value
    committed((await ledger.changeClaim({ requestId: requestId('legacy-done'), workspaceId: alpha, taskRef: started.task.taskRef,
      action: 'done', claimRef: claim.claim.claimRef, baseRevision: readDone.thread.revision, actor })).value)
    // The finished owner steps back from the Thread before the accept. The
    // attention change does not advance the Thread revision, so the accept
    // below still bases on the human read.
    const unfollowed = (await ledger.changeAttention({ requestId: requestId('legacy-unfollow'), workspaceId: alpha, taskRef: started.task.taskRef,
      action: 'unfollow', actor })).value
    expect(unfollowed.attention).toBeUndefined()
    const humanRead = (await ledger.readThread({ requestId: requestId('legacy-human-read'), workspaceId: alpha, taskRef: started.task.taskRef,
      actor: agentTeamHumanActor() })).value
    const accepted = committed((await ledger.changeTask({ requestId: requestId('legacy-accept'), workspaceId: alpha, taskRef: started.task.taskRef,
      action: 'accept', baseRevision: humanRead.thread.revision, actor: agentTeamHumanActor() })).value)
    expect(accepted.activity.completedClaimRefs).toBeUndefined()
    expect(accepted.activity.acceptedClaimRefs).toEqual([claim.claim.claimRef])
    // New-shape accept: the unfollowed done owner still learns about the
    // acceptance through the discriminator's marker; assert that here so
    // the rewrite below is a real downgrade to the legacy shape.
    expect(ledger.inbox(actor, { workspaceId: alpha }).totalUnreadCount).toBe(1)

    // Rewrite the recorded operation to the legacy shape: strip the
    // discriminator and empty the inbox delta, as an old ledger recorded it.
    const records = [...pool.media.get('agent_team')!.tables.get('operations')!.entries()]
    await test.fiber.dispose()
    cleanups.pop()
    const legacy = records.map(([key, operation]) => {
      if (typeof operation !== 'object' || operation === null || (operation as AgentTeamOperation).kind !== 'team/task-changed') return [key, operation] as [string, unknown]
      const changed = operation as Extract<AgentTeamOperation, { kind: 'team/task-changed' }>
      if (changed.data.activity.activityRef !== accepted.activity.activityRef) return [key, operation] as [string, unknown]
      const { acceptedClaimRefs: _stripped, ...activity } = changed.data.activity as { acceptedClaimRefs?: unknown }
      return [key, { ...changed, data: { ...changed.data, activity, inbox: { attention: { set: [], removed: [] }, directMarkers: { added: [], removed: [] }, activityMarkers: { added: [], removed: [] } } } }] as [string, unknown]
    })
    const revived = await harness(storedPool(legacy))
    expect(() => replayLedger(revived).validate()).not.toThrow()
    // Legacy plain accept: the unfollowed done owner stays silent, exactly
    // as recorded — no discriminator, no marker, no ordinary visibility.
    const revivedLedger = replayLedger(revived)
    expect(revivedLedger.inbox(actor, { workspaceId: alpha }).totalUnreadCount).toBe(0)
  })

  it('records DMs as audit-only operations with idempotent retries and unchanged projections', async () => {
    const test = await harness()
    const channel = await test.ctx.agentTeam.createChannel({ requestId: requestId('channel'), workspaceId: alpha, name: 'engineering', description: 'Engineering work' })
    const ledger = replayLedger(test)
    const sender = await addLedgerMember(ledger, channel.channel.channelRef, 'member:sender', 'sender')
    const receiver = await addLedgerMember(ledger, channel.channel.channelRef, 'member:receiver', 'receiver')

    const before = ledger.view({ workspaceId: alpha })
    const beforeInbox = ledger.inbox(receiver.actor, { workspaceId: alpha })
    const beforeStatus = ledger.status()

    const dm = (await ledger.sendDm({ requestId: requestId('dm-1'), workspaceId: alpha,
      recipientMemberId: receiver.member.memberId, body: 'quick check: is the build green?', actor: sender.actor })).value
    expect(dm.receipt).toMatchObject({ sequence: beforeStatus.sequence + 1 })
    expect(dm.recipient.memberId).toBe(receiver.member.memberId)

    // Audit-only: no Thread, Task, Message, or channel membership appears.
    const after = ledger.view({ workspaceId: alpha })
    expect(after.threads).toHaveLength(before.threads.length)
    expect(after.items).toHaveLength(before.items.length)
    expect(after.claims).toHaveLength(before.claims.length)
    // No Inbox semantics: unread/direct counts stay untouched for both sides.
    expect(ledger.inbox(receiver.actor, { workspaceId: alpha })).toEqual(beforeInbox)
    expect(ledger.inbox(sender.actor, { workspaceId: alpha })).toEqual({ humanMemberId: AGENT_TEAM_HUMAN_MEMBER_ID, items: [], recent: [], totalUnreadCount: 0, totalDirectCount: 0 })

    // Idempotent retry: same requestId resolves the same receipt, no second append.
    const retry = (await ledger.sendDm({ requestId: requestId('dm-1'), workspaceId: alpha,
      recipientMemberId: receiver.member.memberId, body: 'quick check: is the build green?', actor: sender.actor })).value
    expect(retry.receipt).toEqual(dm.receipt)
    expect(ledger.status().operationCount).toBe(beforeStatus.operationCount + 1)

    // The adjacent-context lookup finds the exchange in both directions.
    expect(ledger.dmHistoryBetween(receiver.member.sessionId, sender.member.memberId)).toContain('quick check')
    expect(ledger.dmHistoryBetween(sender.member.sessionId, receiver.member.memberId)).toContain('quick check')

    // Cold replay validates the audit-only record.
    const cold = replayLedger(test)
    expect(() => cold.validate()).not.toThrow()
    expect(cold.dmHistoryBetween(receiver.member.sessionId, sender.member.memberId)).toContain('quick check')
  })

  it('rejects DMs to other Workspaces, the Human, and the sender itself', async () => {
    const test = await harness(new MemoryMediaPool(), [alpha, beta])
    const channel = await test.ctx.agentTeam.createChannel({ requestId: requestId('channel'), workspaceId: alpha, name: 'engineering', description: 'Engineering work' })
    // A second Workspace with its own Member: cross-workspace DM must fail.
    const betaChannel = await test.ctx.agentTeam.createChannel({ requestId: requestId('beta-channel'), workspaceId: beta, name: 'beta', description: '' })
    const ledger = replayLedger(test)
    const sender = await addLedgerMember(ledger, channel.channel.channelRef, 'member:sender', 'sender')
    const betaLedgerMember = {
      memberId: 'member:beta-peer' as never,
      sessionId: SessionId('session:beta-peer'),
      workspaceId: beta,
      handle: 'beta-peer', description: 'Beta peer', presetId: 'team-member',
      privateMemoryPath: '/tmp/beta-peer', state: 'enabled' as const,
    }
    await ledger.addMember({ requestId: requestId('add-beta'), actor: agentTeamHumanActor(), member: betaLedgerMember, handle: betaLedgerMember.handle,
      description: betaLedgerMember.description, presetId: betaLedgerMember.presetId, workspaceId: beta,
      channelRefs: [betaChannel.channel.channelRef] })
    const receiver = await addLedgerMember(ledger, channel.channel.channelRef, 'member:receiver', 'receiver')

    await expect(ledger.sendDm({ requestId: requestId('dm-cross'), workspaceId: alpha,
      recipientMemberId: 'member:beta-peer' as never, body: 'hi', actor: sender.actor })).rejects.toThrow(/not in Workspace/)
    await expect(ledger.sendDm({ requestId: requestId('dm-human'), workspaceId: alpha,
      recipientMemberId: AGENT_TEAM_HUMAN_MEMBER_ID, body: 'hi', actor: sender.actor })).rejects.toThrow(/Agent Member/)
    await expect(ledger.sendDm({ requestId: requestId('dm-self'), workspaceId: alpha,
      recipientMemberId: sender.member.memberId, body: 'hi', actor: sender.actor })).rejects.toThrow(/themselves/)
    await expect(ledger.sendDm({ requestId: requestId('dm-empty'), workspaceId: alpha,
      recipientMemberId: receiver.member.memberId, body: '   ', actor: sender.actor })).rejects.toThrow(/empty/)
  })

  it('closes an unclaimed todo Task through the close path, not acceptance', async () => {
    const test = await harness()
    const channel = await test.ctx.agentTeam.createChannel({ requestId: requestId('channel'), workspaceId: alpha, name: 'engineering', description: 'Engineering work' })
    const started = withTask(committed(await test.ctx.agentTeam.sendMessage({ asTask: true, requestId: requestId('start'), workspaceId: alpha, channelRef: channel.channel.channelRef, body: 'Task' })))
    const ledger = replayLedger(test)
    const closed = committed((await ledger.changeTask({ requestId: requestId('close'), workspaceId: alpha, taskRef: started.task.taskRef,
      action: 'close', baseRevision: started.thread.revision, actor: agentTeamHumanActor() })).value)
    expect(closed.task).toMatchObject({ status: 'closed', resolution: 'closed' })
    expect(closed.activity.kind).toBe('close')
    const reopened = committed((await ledger.changeTask({ requestId: requestId('reopen'), workspaceId: alpha, taskRef: started.task.taskRef,
      action: 'reopen', baseRevision: closed.thread.revision, actor: agentTeamHumanActor() })).value)
    expect(reopened.task).toMatchObject({ status: 'todo', resolution: 'open' })
  })

  it('resolves branded Task refs to navigation facts and omits unknown refs', async () => {
    const test = await harness()
    const channel = await test.ctx.agentTeam.createChannel({ requestId: requestId('channel'), workspaceId: alpha, name: 'engineering', description: 'Engineering work' })
    const first = withTask(committed(await test.ctx.agentTeam.sendMessage({ asTask: true, requestId: requestId('first'), workspaceId: alpha, channelRef: channel.channel.channelRef, body: 'first task' })))
    const second = withTask(committed(await test.ctx.agentTeam.sendMessage({ asTask: true, requestId: requestId('second'), workspaceId: alpha, channelRef: channel.channel.channelRef, body: 'second task' })))
    const resolved = test.ctx.agentTeam.resolveTaskRefs({ workspaceId: alpha, taskRefs: [first.task.taskRef, second.task.taskRef, 'task:00000000-0000-4000-8000-000000000000' as AgentTeamTaskRef] })
    expect(resolved.resolved).toEqual([
      { taskRef: first.task.taskRef, channelRef: channel.channel.channelRef, threadRef: first.thread.threadRef, taskNumber: 1 },
      { taskRef: second.task.taskRef, channelRef: channel.channel.channelRef, threadRef: second.thread.threadRef, taskNumber: 2 },
    ])
    // Display numbers are per home Channel: a second Channel's first Task
    // resolves as #1 even though it is the workspace's third Task, and a
    // Channel-less view (inbox renders) numbers it the same way.
    const other = await test.ctx.agentTeam.createChannel({ requestId: requestId('other'), workspaceId: alpha, name: 'audit', description: 'Audit trail' })
    const audit = withTask(committed(await test.ctx.agentTeam.sendMessage({ asTask: true, requestId: requestId('audit'), workspaceId: alpha, channelRef: other.channel.channelRef, body: 'audit task' })))
    const crossChannel = test.ctx.agentTeam.resolveTaskRefs({ workspaceId: alpha, taskRefs: [audit.task.taskRef, second.task.taskRef] })
    expect(crossChannel.resolved).toEqual([
      { taskRef: audit.task.taskRef, channelRef: other.channel.channelRef, threadRef: audit.thread.threadRef, taskNumber: 1 },
      { taskRef: second.task.taskRef, channelRef: channel.channel.channelRef, threadRef: second.thread.threadRef, taskNumber: 2 },
    ])
    const channelless = test.ctx.agentTeam.view({ workspaceId: alpha })
    expect(channelless.taskNumbers).toContainEqual({ taskRef: audit.task.taskRef, taskNumber: 1 })
    expect(channelless.taskNumbers).toContainEqual({ taskRef: second.task.taskRef, taskNumber: 2 })
    // An unregistered workspace is rejected before any lookup.
    expect(() => test.ctx.agentTeam.resolveTaskRefs({ workspaceId: beta, taskRefs: [first.task.taskRef] })).toThrow(/unknown Workspace/)
  })

  it('resolves branded Thread refs to navigation facts and omits unknown refs', async () => {
    const test = await harness()
    const channel = await test.ctx.agentTeam.createChannel({ requestId: requestId('thread-refs-channel'), workspaceId: alpha, name: 'engineering', description: 'Engineering work' })
    const first = committed(await test.ctx.agentTeam.sendMessage({ asTask: false, requestId: requestId('thread-refs-first'), workspaceId: alpha, channelRef: channel.channel.channelRef, body: 'alpha discussion opens here' }))
    const second = committed(await test.ctx.agentTeam.sendMessage({ asTask: false, requestId: requestId('thread-refs-second'), workspaceId: alpha, channelRef: channel.channel.channelRef, body: 'beta discussion opens here' }))
    const started = withTask(committed(await test.ctx.agentTeam.sendMessage({ asTask: true, requestId: requestId('thread-refs-task'), workspaceId: alpha, channelRef: channel.channel.channelRef, body: 'task work' })))
    // Taskless Threads resolve with their opening-line title and no Task
    // overlay; taskful Threads carry the Task home alongside the same title.
    // Unknown refs are omitted so message bodies render them as plain text.
    const resolved = test.ctx.agentTeam.resolveThreadRefs({ workspaceId: alpha, threadRefs: [first.thread.threadRef, second.thread.threadRef, started.thread.threadRef, 'thread:00000000-0000-4000-8000-000000000000' as AgentTeamThreadRef] })
    expect(resolved.resolved).toEqual([
      { threadRef: first.thread.threadRef, channelRef: channel.channel.channelRef, title: 'alpha discussion opens here' },
      { threadRef: second.thread.threadRef, channelRef: channel.channel.channelRef, title: 'beta discussion opens here' },
      { threadRef: started.thread.threadRef, channelRef: channel.channel.channelRef, taskRef: started.task.taskRef, taskNumber: 1, title: 'task work' },
    ])
    // The abbreviated spelling from the report (8 hex chars) resolves when
    // unambiguous, answering with the full ref the click path navigates by.
    const abbreviated = `thread:${first.thread.threadRef.slice('thread:'.length).replaceAll('-', '').slice(0, 8).toLowerCase()}` as AgentTeamThreadRef
    expect(test.ctx.agentTeam.resolveThreadRefs({ workspaceId: alpha, threadRefs: [abbreviated] }).resolved).toEqual([
      { threadRef: first.thread.threadRef, channelRef: channel.channel.channelRef, title: 'alpha discussion opens here' },
    ])
    // The same abbreviation addresses the bounded Thread view: the filter
    // compares the resolved full key, not the authored spelling (task #17 root
    // cause — an empty view here is what made chip clicks silently no-op).
    expect(test.ctx.agentTeam.view({ workspaceId: alpha, threadRef: abbreviated }).items).toHaveLength(1)
    // An unregistered workspace is rejected before any lookup.
    expect(() => test.ctx.agentTeam.resolveThreadRefs({ workspaceId: beta, threadRefs: [first.thread.threadRef] })).toThrow(/unknown Workspace/)
  })

  it('caps resolved Thread chip titles at 40 characters', async () => {
    const test = await harness()
    const channel = await test.ctx.agentTeam.createChannel({ requestId: requestId('thread-title-channel'), workspaceId: alpha, name: 'engineering', description: 'Engineering work' })
    const exact = `x${'y'.repeat(38)}z`
    const exactThread = committed(await test.ctx.agentTeam.sendMessage({ asTask: false, requestId: requestId('thread-title-exact'), workspaceId: alpha, channelRef: channel.channel.channelRef, body: exact }))
    // A 40-character opening line passes through untouched; anything longer
    // is cut to 39 characters plus the mark so chips share the line with prose.
    expect(test.ctx.agentTeam.resolveThreadRefs({ workspaceId: alpha, threadRefs: [exactThread.thread.threadRef] }).resolved).toEqual([
      { threadRef: exactThread.thread.threadRef, channelRef: channel.channel.channelRef, title: exact },
    ])
    const longThread = committed(await test.ctx.agentTeam.sendMessage({ asTask: false, requestId: requestId('thread-title-long'), workspaceId: alpha, channelRef: channel.channel.channelRef, body: `${'a'.repeat(100)}\nsecond line` }))
    expect(test.ctx.agentTeam.resolveThreadRefs({ workspaceId: alpha, threadRefs: [longThread.thread.threadRef] }).resolved).toEqual([
      { threadRef: longThread.thread.threadRef, channelRef: channel.channel.channelRef, title: `${'a'.repeat(39)}…` },
    ])
  })

  it('adds an Agent with initial Channel membership and persists no Inbox delivery facts', async () => {
    const test = await harness()
    const channel = await test.ctx.agentTeam.createChannel({ requestId: requestId('channel'), workspaceId: alpha, name: 'engineering', description: 'Engineering work' })
    const member = await test.ctx.agentTeam.addMember({ requestId: requestId('member'), workspaceId: alpha, handle: 'reviewer', description: 'Reviews changes', presetId: 'team-member', channelRefs: [channel.channel.channelRef] })
    expect(member.status.member).toMatchObject({ workspaceId: alpha, handle: 'reviewer' })
    expect(test.ctx.agentTeam.view({ workspaceId: alpha }).members).toEqual([{ channelRef: channel.channel.channelRef, memberId: member.status.member.memberId }])
    const records = [...(test.facility.get('agent_team')?.table('operations').entries() ?? [])].map(([, operation]) => JSON.stringify(operation))
    expect(records.join('\n')).not.toContain('delivery')
    expect(records.join('\n')).not.toContain('follow-changed')
  })

  // The Remote edge builds the durable Member from the request's own fields;
  // a field it forgets is silently lost at creation — the backup routes once
  // were, and the editor then read an empty list back.
  it('carries the pinned backup routes through addMember', async () => {
    const test = await harness()
    const member = await test.ctx.agentTeam.addMember({
      requestId: requestId('member'), workspaceId: alpha, handle: 'reviewer', description: 'Reviews changes', presetId: 'team-member', channelRefs: [],
      model: { provider: 'deepseek-official', model: 'deepseek-chat' },
      modelFallbacks: [{ provider: 'deepseek-official', model: 'deepseek-reasoner' }],
    })
    expect(member.status.member.modelFallbacks).toEqual([{ provider: 'deepseek-official', model: 'deepseek-reasoner' }])
    const roster = test.ctx.agentTeam.membersForClient({ workspaceId: alpha })
    expect(roster.find(entry => entry.member.handle === 'reviewer')?.member.modelFallbacks).toEqual([{ provider: 'deepseek-official', model: 'deepseek-reasoner' }])
  })

  it('opens a persisted Member with no initial Channels in a fresh Host', async () => {
    const first = await harness()
    const ledger = replayLedger(first)
    await addLedgerMember(ledger, undefined, 'member:bare', '')
    const records = [...first.facility.get('agent_team')!.table('operations').entries()] as Array<[string, unknown]>
    const revived = await harness(storedPool(records))
    expect(revived.ctx.agentTeam.status()).toMatchObject({ agentMemberCount: 1 })
    expect(() => replayLedger(revived).validate()).not.toThrow()
  })

  it('opens a persisted Channel with no initial Members in a fresh Host', async () => {
    const first = await harness()
    await first.ctx.agentTeam.createChannel({ requestId: requestId('bare-channel'), workspaceId: alpha, name: 'ops', description: '' })
    const records = [...first.facility.get('agent_team')!.table('operations').entries()] as Array<[string, unknown]>
    const revived = await harness(storedPool(records))
    expect(revived.ctx.agentTeam.status()).toMatchObject({ channelCount: 1, agentMemberCount: 0 })
    expect(() => replayLedger(revived).validate()).not.toThrow()
  })

  // A supervised succession appends a `team/member-added` record whose Member
  // names the one it succeeded. That record has to survive the durable read
  // boundary on the next boot, or the whole `agent_team` Domain open rejects
  // and the Host refuses to start.
  it('opens a persisted succession Member that names its predecessor in a fresh Host', async () => {
    const first = await harness()
    const ledger = replayLedger(first)
    await ledger.addMember({
      requestId: requestId('succession'), actor: agentTeamHumanActor(), workspaceId: alpha,
      handle: 'builder-2', description: 'Successor', presetId: 'team-member', channelRefs: [],
      member: {
        memberId: 'member:successor' as never, sessionId: SessionId('session:successor'),
        predecessorMemberId: 'member:predecessor' as never, workspaceId: alpha, handle: 'builder-2',
        description: 'Successor', presetId: 'team-member', privateMemoryPath: '/tmp/successor', state: 'enabled',
      },
    })
    const records = [...first.facility.get('agent_team')!.table('operations').entries()] as Array<[string, unknown]>
    const revived = await harness(storedPool(records))
    expect(revived.ctx.agentTeam.status()).toMatchObject({ agentMemberCount: 1 })
    expect(revived.ctx.agentTeam.members()[0]!.member.predecessorMemberId).toBe('member:predecessor')
    expect(() => replayLedger(revived).validate()).not.toThrow()
  })

  it('starts Agent Attention and direct Inbox delivery after a top-level mention without confirmation', async () => {
    const test = await harness()
    const channel = await test.ctx.agentTeam.createChannel({ requestId: requestId('channel'), workspaceId: alpha, name: 'engineering', description: 'Engineering work' })
    const ledger = replayLedger(test)
    const { member, actor } = await addLedgerMember(ledger, channel.channel.channelRef, 'member:builder')
    const before = ledger.status().sequence
    const sent = withTask(committed((await ledger.sendMessage({ asTask: true, requestId: requestId('mention'), workspaceId: alpha, channelRef: channel.channel.channelRef,
      body: 'Please investigate this', recipients: [member.memberId], actor: agentTeamHumanActor() })).value))
    expect(ledger.status().sequence).toBe(before + 1)
    expect(sent.attention).toEqual(expect.arrayContaining([expect.objectContaining({ memberId: member.memberId,
      startSequence: sent.message.sequence, readThroughSequence: sent.message.sequence - 1 })]))
    expect(sent.directMarkers).toEqual([expect.objectContaining({ memberId: member.memberId, messageRef: sent.message.messageRef })])
    expect(ledger.inbox(actor, { workspaceId: alpha })).toMatchObject({ totalUnreadCount: 1, totalDirectCount: 1,
      items: [expect.objectContaining({ task: expect.objectContaining({ taskRef: sent.task.taskRef }), directCount: 1 })] })
    ledger.validate()
    expect(replayLedger(test).inbox(actor, { workspaceId: alpha })).toMatchObject({ totalUnreadCount: 1, totalDirectCount: 1 })
  })

  it('redirects a call naming a departed Member to the designated Team leader', async () => {
    const test = await harness()
    const channel = await test.ctx.agentTeam.createChannel({ requestId: requestId('channel'), workspaceId: alpha, name: 'engineering', description: 'Engineering work' })
    const ledger = replayLedger(test)
    const manager = await addLedgerMember(ledger, channel.channel.channelRef, 'member:manager')
    await ledger.updateMember({ requestId: requestId('designate'), memberId: manager.member.memberId, handle: manager.member.handle,
      description: manager.member.description, leader: true, actor: agentTeamHumanActor() })
    const { actor: coderActor } = await addLedgerMember(ledger, channel.channel.channelRef, 'member:coder')
    const ghost = await addLedgerMember(ledger, channel.channel.channelRef, 'member:ghost')
    await ledger.removeMember({ requestId: requestId('depart'), memberId: ghost.member.memberId, actor: agentTeamHumanActor() })

    const sent = committed((await ledger.sendMessage({ requestId: requestId('call'), workspaceId: alpha, channelRef: channel.channel.channelRef,
      body: '@ghost 请审查', asTask: false, actor: coderActor })).value)
    expect(sent.redirectedMentions).toEqual([expect.objectContaining({ memberId: ghost.member.memberId, handle: 'ghost',
      deliveredToMemberId: manager.member.memberId, deliveredToHandle: 'manager' })])
    // The body keeps the authored name — the redirect is a delivery fact, not
    // a rewrite — and the call wakes the leader as a direct mention.
    expect(sent.message.body).toBe('@ghost 请审查')
    expect(sent.directMarkers).toEqual([expect.objectContaining({ memberId: manager.member.memberId, messageRef: sent.message.messageRef })])
    expect(ledger.inbox(manager.actor, { workspaceId: alpha })).toMatchObject({ totalUnreadCount: 1, totalDirectCount: 1 })
    ledger.validate()
    const cold = replayLedger(test)
    cold.validate()
    expect(cold.inbox(manager.actor, { workspaceId: alpha })).toMatchObject({ totalUnreadCount: 1, totalDirectCount: 1 })
  })

  it('draws a deterministic enabled delegate when the team has no leader', async () => {
    const test = await harness()
    const channel = await test.ctx.agentTeam.createChannel({ requestId: requestId('channel'), workspaceId: alpha, name: 'engineering', description: 'Engineering work' })
    const ledger = replayLedger(test)
    const manager = await addLedgerMember(ledger, channel.channel.channelRef, 'member:manager')
    const reviewer = await addLedgerMember(ledger, channel.channel.channelRef, 'member:reviewer')
    const { member: coder, actor: coderActor } = await addLedgerMember(ledger, channel.channel.channelRef, 'member:coder')
    const ghost = await addLedgerMember(ledger, channel.channel.channelRef, 'member:ghost')
    await ledger.removeMember({ requestId: requestId('depart'), memberId: ghost.member.memberId, actor: agentTeamHumanActor() })
    const pool = [manager.member.memberId, reviewer.member.memberId]

    const drawn = committed((await ledger.sendMessage({ requestId: requestId('draw'), workspaceId: alpha, channelRef: channel.channel.channelRef,
      body: '@ghost review this', asTask: false, actor: coderActor })).value)
    expect(drawn.redirectedMentions?.[0]?.deliveredToMemberId).toEqual(expect.any(String))
    expect(pool).toContain(drawn.redirectedMentions![0]!.deliveredToMemberId)
    // The draw hashes the request id, so a retry re-derives the same delegate
    // and the collision check sees the identical recipient list.
    const retried = await ledger.sendMessage({ requestId: requestId('draw'), workspaceId: alpha, channelRef: channel.channel.channelRef,
      body: '@ghost review this', asTask: false, actor: coderActor })
    expect(retried.committed).toBe(false)
    expect(committed(retried.value).redirectedMentions).toEqual(drawn.redirectedMentions)
    // A suspended Member leaves the draw: with the other one parked, the call
    // goes to whoever remains enabled, every time.
    await ledger.suspendMember({ requestId: requestId('park-manager'), memberId: manager.member.memberId, actor: agentTeamHumanActor() })
    for (const nonce of ['one', 'two', 'three', 'four']) {
      const parked = committed((await ledger.sendMessage({ requestId: requestId(`draw-${nonce}`), workspaceId: alpha, channelRef: channel.channel.channelRef,
        body: '@ghost review this', asTask: false, actor: coderActor })).value)
      expect(parked.redirectedMentions![0]!.deliveredToMemberId).toBe(reviewer.member.memberId)
    }
    ledger.validate()
  })

  it('spreads the leaderless draw across the enabled pool', async () => {
    const test = await harness()
    const channel = await test.ctx.agentTeam.createChannel({ requestId: requestId('channel'), workspaceId: alpha, name: 'engineering', description: 'Engineering work' })
    const ledger = replayLedger(test)
    const manager = await addLedgerMember(ledger, channel.channel.channelRef, 'member:manager')
    const reviewer = await addLedgerMember(ledger, channel.channel.channelRef, 'member:reviewer')
    const { actor: coderActor } = await addLedgerMember(ledger, channel.channel.channelRef, 'member:coder')
    const ghost = await addLedgerMember(ledger, channel.channel.channelRef, 'member:ghost')
    await ledger.removeMember({ requestId: requestId('depart'), memberId: ghost.member.memberId, actor: agentTeamHumanActor() })
    const seen = new Set<AgentTeamMemberId>()
    for (let nonce = 0; nonce < 24; nonce += 1) {
      const sent = committed((await ledger.sendMessage({ requestId: requestId(`spread-${nonce}`), workspaceId: alpha, channelRef: channel.channel.channelRef,
        body: '@ghost 请审查', asTask: false, actor: coderActor })).value)
      seen.add(sent.redirectedMentions![0]!.deliveredToMemberId)
    }
    expect([...seen].sort()).toEqual([manager.member.memberId, reviewer.member.memberId].sort())
    ledger.validate()
  })

  it('delivers a departed-Member call in a reply without the Human invitation gate', async () => {
    const test = await harness()
    const channel = await test.ctx.agentTeam.createChannel({ requestId: requestId('channel'), workspaceId: alpha, name: 'engineering', description: 'Engineering work' })
    const ledger = replayLedger(test)
    const manager = await addLedgerMember(ledger, channel.channel.channelRef, 'member:manager')
    await ledger.updateMember({ requestId: requestId('designate'), memberId: manager.member.memberId, handle: manager.member.handle,
      description: manager.member.description, leader: true, actor: agentTeamHumanActor() })
    const { actor: coderActor } = await addLedgerMember(ledger, channel.channel.channelRef, 'member:coder')
    const ghost = await addLedgerMember(ledger, channel.channel.channelRef, 'member:ghost')
    await ledger.removeMember({ requestId: requestId('depart'), memberId: ghost.member.memberId, actor: agentTeamHumanActor() })

    const started = withTask(committed((await ledger.sendMessage({ requestId: requestId('anchor'), workspaceId: alpha, channelRef: channel.channel.channelRef,
      body: 'Release checklist', asTask: true, actor: coderActor })).value))
    // The leader never took part in this Thread: a fresh invite would be
    // Human-gated, but the redirect is delivery, so it lands directly.
    const replied = committed((await ledger.reply({ requestId: requestId('ping'), workspaceId: alpha, taskRef: started.task.taskRef,
      body: '@ghost 请审查', baseRevision: started.thread.revision, actor: coderActor })).value)
    expect(replied.redirectedMentions).toEqual([expect.objectContaining({ memberId: ghost.member.memberId, deliveredToMemberId: manager.member.memberId })])
    expect(replied.undeliveredMentions).toBeUndefined()
    expect(replied.directMarkers).toEqual([expect.objectContaining({ memberId: manager.member.memberId, messageRef: replied.message.messageRef })])
    expect(replied.attention).toEqual(expect.arrayContaining([expect.objectContaining({ memberId: manager.member.memberId })]))
    // The same shape answers a Human sender: no confirmation round-trip for a
    // redirect, so the reply commits on the first write.
    const humanReply = (await ledger.reply({ requestId: requestId('human-ping'), workspaceId: alpha, taskRef: started.task.taskRef,
      body: '@ghost 请审查', baseRevision: replied.thread.revision, actor: agentTeamHumanActor() })).value
    expect(humanReply.kind).toBe('committed')
    ledger.validate()
  })

  it('resolves a reused handle to its live holder and leaves other names as prose', async () => {
    const test = await harness()
    const channel = await test.ctx.agentTeam.createChannel({ requestId: requestId('channel'), workspaceId: alpha, name: 'engineering', description: 'Engineering work' })
    const ledger = replayLedger(test)
    const manager = await addLedgerMember(ledger, channel.channel.channelRef, 'member:manager')
    await ledger.updateMember({ requestId: requestId('designate'), memberId: manager.member.memberId, handle: manager.member.handle,
      description: manager.member.description, leader: true, actor: agentTeamHumanActor() })
    const { actor: coderActor } = await addLedgerMember(ledger, channel.channel.channelRef, 'member:coder')
    const ghost = await addLedgerMember(ledger, channel.channel.channelRef, 'member:ghost')
    await ledger.removeMember({ requestId: requestId('depart'), memberId: ghost.member.memberId, actor: agentTeamHumanActor() })
    // Removal frees the handle for reuse: the live holder answers the name, and
    // the departed one draws no redirect.
    const successor = await addLedgerMember(ledger, channel.channel.channelRef, 'member:ghost-2', 'Ghost work', 'ghost')
    const reused = committed((await ledger.sendMessage({ requestId: requestId('reused'), workspaceId: alpha, channelRef: channel.channel.channelRef,
      body: '@ghost 请审查', asTask: false, actor: coderActor })).value)
    expect(reused.redirectedMentions).toBeUndefined()
    expect(reused.directMarkers).toEqual([expect.objectContaining({ memberId: successor.member.memberId, messageRef: reused.message.messageRef })])
    // Unknown names and code-spelled names stay prose exactly as before.
    const unknown = committed((await ledger.sendMessage({ requestId: requestId('unknown'), workspaceId: alpha, channelRef: channel.channel.channelRef,
      body: '@nowobody 请审查', asTask: false, actor: coderActor })).value)
    expect(unknown.redirectedMentions).toBeUndefined()
    expect(unknown.directMarkers).toEqual([])
    const quoted = committed((await ledger.sendMessage({ requestId: requestId('quoted'), workspaceId: alpha, channelRef: channel.channel.channelRef,
      body: '提过 `@ghost` 一句，不算呼叫', asTask: false, actor: coderActor })).value)
    expect(quoted.redirectedMentions).toBeUndefined()
    expect(quoted.directMarkers).toEqual([])
    ledger.validate()
  })

  it('redirects a call to an archived Member and keeps prose when nobody is left', async () => {
    const test = await harness()
    const channel = await test.ctx.agentTeam.createChannel({ requestId: requestId('channel'), workspaceId: alpha, name: 'engineering', description: 'Engineering work' })
    const ledger = replayLedger(test)
    const manager = await addLedgerMember(ledger, channel.channel.channelRef, 'member:manager')
    await ledger.updateMember({ requestId: requestId('designate'), memberId: manager.member.memberId, handle: manager.member.handle,
      description: manager.member.description, leader: true, actor: agentTeamHumanActor() })
    const { actor: coderActor } = await addLedgerMember(ledger, channel.channel.channelRef, 'member:coder')
    const ghost = await addLedgerMember(ledger, channel.channel.channelRef, 'member:ghost')
    await ledger.archiveMember({ requestId: requestId('archive-ghost'), memberId: ghost.member.memberId, actor: agentTeamHumanActor() })
    const archived = committed((await ledger.sendMessage({ requestId: requestId('call-archived'), workspaceId: alpha, channelRef: channel.channel.channelRef,
      body: '@ghost 请审查', asTask: false, actor: coderActor })).value)
    expect(archived.redirectedMentions).toEqual([expect.objectContaining({ memberId: ghost.member.memberId, deliveredToMemberId: manager.member.memberId })])
    expect(archived.directMarkers).toEqual([expect.objectContaining({ memberId: manager.member.memberId, messageRef: archived.message.messageRef })])
    // With no enabled Member left besides the author, the call stays prose —
    // the redirect never parks work on the Human or the sender.
    const solo = await harness()
    const soloChannel = await solo.ctx.agentTeam.createChannel({ requestId: requestId('channel'), workspaceId: alpha, name: 'solo', description: 'Solo work' })
    const soloLedger = replayLedger(solo)
    const soloAuthor = await addLedgerMember(soloLedger, soloChannel.channel.channelRef, 'member:lone')
    const soloGhost = await addLedgerMember(soloLedger, soloChannel.channel.channelRef, 'member:gone')
    await soloLedger.removeMember({ requestId: requestId('solo-depart'), memberId: soloGhost.member.memberId, actor: agentTeamHumanActor() })
    const prose = committed((await soloLedger.sendMessage({ requestId: requestId('solo-call'), workspaceId: alpha, channelRef: soloChannel.channel.channelRef,
      body: '@gone 请审查', asTask: false, actor: soloAuthor.actor })).value)
    expect(prose.redirectedMentions).toBeUndefined()
    expect(prose.directMarkers).toEqual([])
    ledger.validate()
    soloLedger.validate()
  })

  it('replays a redirected call recorded before departed-Member redirects existed', async () => {
    const test = await harness()
    const channel = await test.ctx.agentTeam.createChannel({ requestId: requestId('channel'), workspaceId: alpha, name: 'engineering', description: 'Engineering work' })
    const ledger = replayLedger(test)
    const manager = await addLedgerMember(ledger, channel.channel.channelRef, 'member:manager')
    await ledger.updateMember({ requestId: requestId('designate'), memberId: manager.member.memberId, handle: manager.member.handle,
      description: manager.member.description, leader: true, actor: agentTeamHumanActor() })
    const { actor: coderActor } = await addLedgerMember(ledger, channel.channel.channelRef, 'member:coder')
    const ghost = await addLedgerMember(ledger, channel.channel.channelRef, 'member:ghost')
    await ledger.removeMember({ requestId: requestId('depart'), memberId: ghost.member.memberId, actor: agentTeamHumanActor() })
    committed((await ledger.sendMessage({ requestId: requestId('call'), workspaceId: alpha, channelRef: channel.channel.channelRef,
      body: '@ghost 请审查', asTask: false, actor: coderActor })).value)
    ledger.validate()
    // Ledgers written before a departed-name call started redirecting carry
    // no annotation, and the delivery rode the mentions alone: the record
    // names no receiver, starts no receiver Attention, adds no direct marker.
    // That legacy shape stays legal on load and replays exactly as written.
    const records = [...test.facility.get('agent_team')!.table('operations').entries()].map(([id, operation]) => {
      const typed = operation as AgentTeamOperation
      if (typed.kind !== 'team/message-sent' && typed.kind !== 'team/thread-replied') return [id, typed] as [string, unknown]
      const receiver = typed.data.redirectedMentions?.[0]?.deliveredToMemberId
      if (receiver === undefined) return [id, typed] as [string, unknown]
      const { redirectedMentions: _redirected, ...data } = typed.data
      return [id, { ...typed, data: { ...data, mentions: data.mentions.filter(memberId => memberId !== receiver),
        inbox: { ...data.inbox, attention: { ...data.inbox.attention,
          set: data.inbox.attention.set.filter(entry => entry.memberId !== receiver) },
          directMarkers: { ...data.inbox.directMarkers,
            added: data.inbox.directMarkers.added.filter(marker => marker.memberId !== receiver) } } } }] as [string, unknown]
    })
    const legacy = await harness(storedPool(records))
    const legacyLedger = replayLedger(legacy)
    expect(() => legacyLedger.validate()).not.toThrow()
    expect(legacyLedger.inbox(manager.actor, { workspaceId: alpha })).toMatchObject({ items: [], totalUnreadCount: 0 })
  })

  it('reads a live Member name that extends a departed name as the live Member, never as the departed one', async () => {
    const test = await harness()
    const channel = await test.ctx.agentTeam.createChannel({ requestId: requestId('channel'), workspaceId: alpha, name: 'engineering', description: 'Engineering work' })
    const ledger = replayLedger(test)
    const manager = await addLedgerMember(ledger, channel.channel.channelRef, 'member:manager')
    await ledger.updateMember({ requestId: requestId('designate'), memberId: manager.member.memberId, handle: manager.member.handle,
      description: manager.member.description, leader: true, actor: agentTeamHumanActor() })
    const { member: successor } = await addLedgerMember(ledger, channel.channel.channelRef, 'member:architect-4', 'Builds', '架构师-4')
    const ghost = await addLedgerMember(ledger, channel.channel.channelRef, 'member:architect', 'Builds', '架构师')
    await ledger.removeMember({ requestId: requestId('depart'), memberId: ghost.member.memberId, actor: agentTeamHumanActor() })

    // A teammate naming the successor by their own name resolves live: the
    // departed base name it extends stays prose, so no ghost receiver is
    // paged beside the real one.
    const { actor: peerActor } = await addLedgerMember(ledger, channel.channel.channelRef, 'member:peer')
    const named = committed((await ledger.sendMessage({ requestId: requestId('call-successor'), workspaceId: alpha, channelRef: channel.channel.channelRef,
      body: '@架构师-4 请复审 R3.3', asTask: false, actor: peerActor })).value)
    expect(named.redirectedMentions).toBeUndefined()
    expect(named.directMarkers).toEqual([expect.objectContaining({ memberId: successor.memberId })])

    // Writing the departed name itself still pages its receiver — the exact
    // call is a real departed-name redirect, prefix shadowing changes only
    // extended names.
    const departed = committed((await ledger.sendMessage({ requestId: requestId('call-departed'), workspaceId: alpha, channelRef: channel.channel.channelRef,
      body: '@架构师 请审查旧稿', asTask: false, actor: peerActor })).value)
    expect(departed.redirectedMentions).toEqual([expect.objectContaining({ memberId: ghost.member.memberId, handle: '架构师',
      deliveredToMemberId: manager.member.memberId, deliveredToHandle: 'manager' })])
    ledger.validate()
    const cold = replayLedger(test)
    cold.validate()
    expect(cold.getMember(successor.memberId)?.handle).toBe('架构师-4')
  })

  it('replays a permissive-era redirect annotation for an extended live name, and refuses anything looser', async () => {
    const test = await harness()
    const channel = await test.ctx.agentTeam.createChannel({ requestId: requestId('channel'), workspaceId: alpha, name: 'engineering', description: 'Engineering work' })
    const ledger = replayLedger(test)
    const manager = await addLedgerMember(ledger, channel.channel.channelRef, 'member:manager')
    await ledger.updateMember({ requestId: requestId('designate'), memberId: manager.member.memberId, handle: manager.member.handle,
      description: manager.member.description, leader: true, actor: agentTeamHumanActor() })
    const { member: successor, actor: successorActor } = await addLedgerMember(ledger, channel.channel.channelRef, 'member:architect-4', 'Builds', '架构师-4')
    const ghost = await addLedgerMember(ledger, channel.channel.channelRef, 'member:architect', 'Builds', '架构师')
    await ledger.removeMember({ requestId: requestId('depart'), memberId: ghost.member.memberId, actor: agentTeamHumanActor() })

    // The shadowed derivation commits no annotation for the extended name.
    // Records written by the permissive derivation of the earlier build DID
    // carry one — plus the receiver they paged — and replay keeps accepting
    // exactly that shape: mentions and delivery extended by the derived
    // receiver, annotation equal to the legacy derivation.
    const named = committed((await ledger.sendMessage({ requestId: requestId('era-call'), workspaceId: alpha, channelRef: channel.channel.channelRef,
      body: '@架构师-4 请复审 R3.3', asTask: true, actor: successorActor })).value)
    expect(named.redirectedMentions).toBeUndefined()
    const receiver = manager.member.memberId
    const records = [...test.facility.get('agent_team')!.table('operations').entries()].map(([id, operation]) => {
      const typed = operation as AgentTeamOperation
      if (typed.kind !== 'team/message-sent' || typed.data.message.messageRef !== named.message.messageRef) return [id, typed] as [string, unknown]
      const message = typed.data.message
      return [id, { ...typed, data: { ...typed.data,
        mentions: [...typed.data.mentions, receiver].sort(),
        redirectedMentions: [{ memberId: ghost.member.memberId, handle: ghost.member.handle, deliveredToMemberId: receiver, deliveredToHandle: manager.member.handle }],
        inbox: { ...typed.data.inbox, attention: { ...typed.data.inbox.attention,
          set: [...typed.data.inbox.attention.set, { memberId: receiver, threadRef: message.threadRef, startSequence: message.sequence, readThroughSequence: message.sequence - 1 }] },
          directMarkers: { ...typed.data.inbox.directMarkers,
            added: [...typed.data.inbox.directMarkers.added, { memberId: receiver, threadRef: message.threadRef, messageRef: message.messageRef, sequence: message.sequence }] } } } }] as [string, unknown]
    })
    const permissive = await harness(storedPool(records))
    const permissiveLedger = replayLedger(permissive)
    expect(() => permissiveLedger.validate()).not.toThrow()
    expect(permissiveLedger.inbox(manager.actor, { workspaceId: alpha })).toMatchObject({ totalUnreadCount: 1, totalDirectCount: 1 })

    // The tolerance buys exactly the permissive shape: an annotation naming a
    // receiver no derivation of any era would draw stays a forgery.
    const forged = records.map(([id, operation]) => {
      const typed = operation as AgentTeamOperation
      if (typed.kind !== 'team/message-sent' || typed.data.redirectedMentions === undefined) return [id, typed] as [string, unknown]
      return [id, { ...typed, data: { ...typed.data, redirectedMentions: [{ memberId: ghost.member.memberId, handle: ghost.member.handle, deliveredToMemberId: successor.memberId, deliveredToHandle: successor.handle }] } }] as [string, unknown]
    })
    await expect(harness(storedPool(forged))).rejects.toThrow(/invalid Message mention redirect/)
  })

  it('rejects a redirected call whose annotation names a receiver the body does not justify', async () => {
    const test = await harness()
    const channel = await test.ctx.agentTeam.createChannel({ requestId: requestId('channel'), workspaceId: alpha, name: 'engineering', description: 'Engineering work' })
    const ledger = replayLedger(test)
    const manager = await addLedgerMember(ledger, channel.channel.channelRef, 'member:manager')
    await ledger.updateMember({ requestId: requestId('designate'), memberId: manager.member.memberId, handle: manager.member.handle,
      description: manager.member.description, leader: true, actor: agentTeamHumanActor() })
    const { actor: coderActor } = await addLedgerMember(ledger, channel.channel.channelRef, 'member:coder')
    const ghost = await addLedgerMember(ledger, channel.channel.channelRef, 'member:ghost')
    await ledger.removeMember({ requestId: requestId('depart'), memberId: ghost.member.memberId, actor: agentTeamHumanActor() })
    committed((await ledger.sendMessage({ requestId: requestId('call'), workspaceId: alpha, channelRef: channel.channel.channelRef,
      body: '@ghost 请审查', asTask: false, actor: coderActor })).value)
    // A forged record that keeps the redirect-era delivery but points the
    // annotation at a receiver the re-derived scan does not justify.
    const records = [...test.facility.get('agent_team')!.table('operations').entries()].map(([id, operation]) => {
      const typed = operation as AgentTeamOperation
      if ((typed.kind !== 'team/message-sent' && typed.kind !== 'team/thread-replied')
        || typed.data.redirectedMentions === undefined) return [id, typed] as [string, unknown]
      return [id, { ...typed, data: { ...typed.data, redirectedMentions: typed.data.redirectedMentions.map(redirect =>
        ({ ...redirect, deliveredToMemberId: coderActor.memberId })) } }] as [string, unknown]
    })
    await expect(harness(storedPool(records))).rejects.toThrow(/invalid Message mention redirect/)
  })

  it('serves the Human Inbox with row previews and whole-unread totals', async () => {
    const test = await harness()
    const channel = await test.ctx.agentTeam.createChannel({ requestId: requestId('channel'), workspaceId: alpha, name: 'engineering', description: 'Engineering work' })
    // One ledger instance commits and projects every step below: a second
    // instance's state is its construction-time replay, so mixing instances
    // would resolve refs against a stale snapshot.
    const ledger = replayLedger(test)
    const { actor } = await addLedgerMember(ledger, channel.channel.channelRef, 'member:builder')

    // A followed Thread carrying BOTH an unread mention and ordinary follow
    // unread: one row, and the badge counts every unread fact on it.
    const followed = withTask(committed((await ledger.sendMessage({ asTask: true, requestId: requestId('followed'), workspaceId: alpha, channelRef: channel.channel.channelRef, body: 'Followed thread anchor', actor: agentTeamHumanActor() })).value))
    const mentioned = committed((await ledger.reply({ requestId: requestId('mention'), workspaceId: alpha, taskRef: followed.task.taskRef, body: 'Decision needed on the rollout', baseRevision: followed.thread.revision, recipients: [AGENT_TEAM_HUMAN_MEMBER_ID], actor })).value)
    const ordinary = committed((await ledger.reply({ requestId: requestId('ordinary'), workspaceId: alpha, taskRef: followed.task.taskRef, body: 'Ordinary progress reply', baseRevision: mentioned.thread.revision, actor })).value)

    // An unfollowed Thread whose fresh mention must still surface: direct
    // markers never depended on Human follow. Its anchor's first line exceeds
    // the 120-character preview bound the Thread page applies to Task titles.
    const unfollowed = withTask(committed((await ledger.sendMessage({ asTask: true, requestId: requestId('unfollowed'), workspaceId: alpha, channelRef: channel.channel.channelRef, body: `${'x'.repeat(130)}\nsecond line`, actor: agentTeamHumanActor() })).value))
    await ledger.changeAttention({ requestId: requestId('unfollow'), workspaceId: alpha, taskRef: unfollowed.task.taskRef, action: 'unfollow', actor: agentTeamHumanActor() })
    committed((await ledger.reply({ requestId: requestId('ping'), workspaceId: alpha, taskRef: unfollowed.task.taskRef, body: 'Blocking on your call', baseRevision: unfollowed.thread.revision, recipients: [AGENT_TEAM_HUMAN_MEMBER_ID], actor })).value)

    const inbox = ledger.inbox(agentTeamHumanActor(), { workspaceId: alpha })
    // Rows: both Threads carry one mention, so newest unread first — the ping
    // (seq 8) over the followed Thread's ordinary reply (seq 5).
    expect(inbox.items.map(item => item.thread.threadRef)).toEqual([unfollowed.task.threadRef, followed.task.threadRef])
    // The badge counts every unread fact, mentions included rather than alone.
    expect(inbox.totalUnreadCount).toBe(3)
    expect(inbox.totalDirectCount).toBe(2)
    expect(inbox.items[1]).toMatchObject({
      channelRef: channel.channel.channelRef, channelName: 'engineering', taskNumber: 1,
      directCount: 1, unreadCount: 2, previewText: 'Followed thread anchor',
      needsHumanDecision: true, latestReplyActor: { memberId: 'member:builder', name: 'builder' },
    })
    expect(inbox.items[0]).toMatchObject({
      channelName: 'engineering', taskNumber: 2, directCount: 1, unreadCount: 1,
      previewText: `${'x'.repeat(119)}…`,
      needsHumanDecision: true, latestReplyActor: { memberId: 'member:builder', name: 'builder' },
    })
    expect(inbox.items[0]?.newestOccurredAt).not.toBe('')
    // The row's own clocks: the anchor's instant is the creation time, and the
    // newest reply after it is the reply clock nobody has answered yet.
    expect(inbox.items[1]?.createdOccurredAt).toBe(followed.message.occurredAt)
    expect(inbox.items[1]?.latestReplyOccurredAt).toBe(ordinary.message.occurredAt)
    const cold = replayLedger(test)
    expect(cold.inbox(agentTeamHumanActor(), { workspaceId: alpha }).totalUnreadCount).toBe(3)

    // The durable Thread read consumes the mention marker and the unread
    // behind it, so the next call no longer offers the Thread — while the
    // followed Thread keeps both its mention and its ordinary unread.
    await ledger.readThread({ requestId: requestId('read'), workspaceId: alpha, taskRef: unfollowed.task.taskRef, actor: agentTeamHumanActor() })
    const after = ledger.inbox(agentTeamHumanActor(), { workspaceId: alpha })
    expect(after.items.map(item => item.thread.threadRef)).toEqual([followed.task.threadRef])
    expect(after.totalUnreadCount).toBe(2)
    expect(after.totalDirectCount).toBe(1)
  })

  it('serves pure follow unread on the same data', async () => {
    const test = await harness()
    const channel = await test.ctx.agentTeam.createChannel({ requestId: requestId('channel'), workspaceId: alpha, name: 'engineering', description: 'Engineering work' })
    const ledger = replayLedger(test)
    const { actor } = await addLedgerMember(ledger, channel.channel.channelRef, 'member:builder')
    // The Human creates the Thread and therefore follows it; the Agent's reply
    // carries NO mentions parameter, so the only unread it produces is the
    // ordinary follow unread — which is exactly what the Inbox now admits,
    // with no mention marker behind it.
    const started = withTask(committed((await ledger.sendMessage({ asTask: true, requestId: requestId('start'), workspaceId: alpha, channelRef: channel.channel.channelRef, body: 'Pure follow thread anchor', actor: agentTeamHumanActor() })).value))
    committed((await ledger.reply({ requestId: requestId('progress'), workspaceId: alpha, taskRef: started.task.taskRef, body: 'Ordinary progress, nobody mentioned', baseRevision: started.thread.revision, actor })).value)

    const inbox = ledger.inbox(agentTeamHumanActor(), { workspaceId: alpha })
    expect(inbox.totalUnreadCount).toBe(1)
    expect(inbox.totalDirectCount).toBe(0)
    expect(inbox.items).toHaveLength(1)
    expect(inbox.items[0]).toMatchObject({ thread: { threadRef: started.task.threadRef }, unreadCount: 1, directCount: 0 })
    expect(replayLedger(test).inbox(agentTeamHumanActor(), { workspaceId: alpha })).toEqual(inbox)
  })

  it('flags what waits on a Human decision and clears the flag once the Human speaks last', async () => {
    const test = await harness()
    const channel = await test.ctx.agentTeam.createChannel({ requestId: requestId('channel'), workspaceId: alpha, name: 'engineering', description: 'Engineering work' })
    const ledger = replayLedger(test)
    const { member, actor } = await addLedgerMember(ledger, channel.channel.channelRef, 'member:builder')
    const started = withTask(committed((await ledger.sendMessage({ asTask: true, requestId: requestId('start'), workspaceId: alpha, channelRef: channel.channel.channelRef, body: 'Rollout plan', actor: agentTeamHumanActor() })).value))
    // The anchor alone waits on nobody — the Human wrote the only line — and a
    // Thread with no reply carries no reply clock at all, only its creation one.
    const open = ledger.inbox(agentTeamHumanActor(), { workspaceId: alpha })
    expect(open.items).toHaveLength(0)
    const anchorRow = open.recent.find(item => item.thread.threadRef === started.task.threadRef)
    expect(anchorRow).toMatchObject({ needsHumanDecision: false, createdOccurredAt: started.message.occurredAt })
    expect(anchorRow?.latestReplyOccurredAt).toBeUndefined()
    expect(anchorRow?.latestReplyActor).toBeUndefined()
    // A Message naming the Human opens the decision flag on the queue row.
    const asked = committed((await ledger.reply({ requestId: requestId('ask'), workspaceId: alpha, taskRef: started.task.taskRef, body: 'Approve A or B?', baseRevision: started.thread.revision, recipients: [AGENT_TEAM_HUMAN_MEMBER_ID], actor })).value)
    expect(ledger.inbox(agentTeamHumanActor(), { workspaceId: alpha }).items[0]).toMatchObject({
      needsHumanDecision: true, latestReplyOccurredAt: asked.message.occurredAt,
      latestReplyActor: { memberId: member.memberId, name: 'builder' },
    })
    // The Human reads and answers: the Thread no longer waits, and the flag
    // stays false on the row's new home in the 「最近活跃」 slice too.
    const humanRead = (await ledger.readThread({ requestId: requestId('answer-read'), workspaceId: alpha, taskRef: started.task.taskRef, actor: agentTeamHumanActor() })).value
    const answered = committed((await ledger.reply({ requestId: requestId('answer'), workspaceId: alpha, taskRef: started.task.taskRef, body: 'Go with A', baseRevision: humanRead.thread.revision, actor: agentTeamHumanActor() })).value)
    const answeredInbox = ledger.inbox(agentTeamHumanActor(), { workspaceId: alpha })
    const answeredRow = [...answeredInbox.items, ...answeredInbox.recent].find(item => item.thread.threadRef === started.task.threadRef)
    expect(answeredRow).toMatchObject({ needsHumanDecision: false, latestReplyOccurredAt: answered.message.occurredAt })
    // A mention that asks for nothing decides no more than a CC does: the
    // report addressed to the Human still lights the unread row, never the chip.
    const reported = committed((await ledger.reply({ requestId: requestId('report'), workspaceId: alpha, taskRef: started.task.taskRef, body: 'Rollout report: 5% shipped, no action needed', baseRevision: answered.thread.revision, recipients: [AGENT_TEAM_HUMAN_MEMBER_ID], actor })).value)
    const reportedInbox = ledger.inbox(agentTeamHumanActor(), { workspaceId: alpha })
    const reportedRow = [...reportedInbox.items, ...reportedInbox.recent].find(item => item.thread.threadRef === started.task.threadRef)
    expect(reportedRow).toMatchObject({ needsHumanDecision: false, latestReplyOccurredAt: reported.message.occurredAt })
    // The Member's next line actually asks for the call: the flag flips again.
    const askedAgain = committed((await ledger.reply({ requestId: requestId('ask-again'), workspaceId: alpha, taskRef: started.task.taskRef, body: '是否按计划推进 50% 灰度？请定夺', baseRevision: reported.thread.revision, recipients: [AGENT_TEAM_HUMAN_MEMBER_ID], actor })).value)
    const askedInbox = ledger.inbox(agentTeamHumanActor(), { workspaceId: alpha })
    const askedRow = [...askedInbox.items, ...askedInbox.recent].find(item => item.thread.threadRef === started.task.threadRef)
    expect(askedRow).toMatchObject({ needsHumanDecision: true, latestReplyOccurredAt: askedAgain.message.occurredAt })
    // A Claim going done moves the open Task to in_review — awaiting the
    // Human's acceptance is a decision the row must surface again.
    const memberRead = (await ledger.readThread({ requestId: requestId('member-read'), workspaceId: alpha, taskRef: started.task.taskRef, actor })).value
    const claim = committed((await ledger.changeClaim({ requestId: requestId('claim'), workspaceId: alpha, taskRef: started.task.taskRef, action: 'claim', direction: 'Ship A', baseRevision: memberRead.thread.revision, actor })).value)
    const readDone = (await ledger.readThread({ requestId: requestId('done-read'), workspaceId: alpha, taskRef: started.task.taskRef, actor })).value
    committed((await ledger.changeClaim({ requestId: requestId('done'), workspaceId: alpha, taskRef: started.task.taskRef, action: 'done', claimRef: claim.claim.claimRef, baseRevision: readDone.thread.revision, actor })).value)
    const reviewInbox = ledger.inbox(agentTeamHumanActor(), { workspaceId: alpha })
    const reviewRow = [...reviewInbox.items, ...reviewInbox.recent].find(item => item.thread.threadRef === started.task.threadRef)
    expect(reviewRow?.task?.status).toBe('in_review')
    expect(reviewRow).toMatchObject({ needsHumanDecision: true })
    ledger.validate()
  })

  it('keeps the later follow watermark when an older direct marker is consumed', async () => {
    const test = await harness()
    const channel = await test.ctx.agentTeam.createChannel({ requestId: requestId('channel'), workspaceId: alpha, name: 'engineering', description: 'Engineering work' })
    const started = withTask(committed(await test.ctx.agentTeam.sendMessage({ asTask: true, requestId: requestId('start'), workspaceId: alpha, channelRef: channel.channel.channelRef, body: 'Task' })))
    const ledger = replayLedger(test)
    const { actor } = await addLedgerMember(ledger, channel.channel.channelRef)
    const unfollowed = (await ledger.changeAttention({ requestId: requestId('unfollow'), workspaceId: alpha, taskRef: started.task.taskRef,
      action: 'unfollow', actor: agentTeamHumanActor() })).value
    const mentioned = committed((await ledger.reply({ requestId: requestId('mention'), workspaceId: alpha, taskRef: started.task.taskRef,
      body: 'Please check this', baseRevision: unfollowed.thread.revision, recipients: [AGENT_TEAM_HUMAN_MEMBER_ID], actor })).value)
    const ordinary = committed((await ledger.reply({ requestId: requestId('ordinary'), workspaceId: alpha, taskRef: started.task.taskRef,
      body: 'Later reply', baseRevision: mentioned.thread.revision, actor })).value)
    const followed = (await ledger.changeAttention({ requestId: requestId('follow'), workspaceId: alpha, taskRef: started.task.taskRef,
      action: 'follow', actor: agentTeamHumanActor() })).value
    const read = (await ledger.readThread({ requestId: requestId('read'), workspaceId: alpha, taskRef: started.task.taskRef,
      actor: agentTeamHumanActor() })).value
    expect(followed.attention).toMatchObject({ readThroughSequence: ordinary.message.sequence })
    expect(read.readThroughSequence).toBe(ordinary.message.sequence)
    expect(read.consumedDirectMarkers).toEqual([expect.objectContaining({ messageRef: mentioned.message.messageRef })])
    expect(ledger.inbox(agentTeamHumanActor(), { workspaceId: alpha })).toEqual({ humanMemberId: AGENT_TEAM_HUMAN_MEMBER_ID, items: [],
      recent: [expect.objectContaining({ thread: expect.objectContaining({ threadRef: started.task.threadRef }), unreadCount: 0, directCount: 0 })],
      totalUnreadCount: 0, totalDirectCount: 0 })
    const replay = replayLedger(test)
    expect(replay.inbox(agentTeamHumanActor(), { workspaceId: alpha })).toEqual({ humanMemberId: AGENT_TEAM_HUMAN_MEMBER_ID, items: [],
      recent: [expect.objectContaining({ thread: expect.objectContaining({ threadRef: started.task.threadRef }), unreadCount: 0, directCount: 0 })],
      totalUnreadCount: 0, totalDirectCount: 0 })
  })

  it('moves a participated Thread from the unread queue into the Human recent slice once it is read', async () => {
    const test = await harness()
    const channel = await test.ctx.agentTeam.createChannel({ requestId: requestId('channel'), workspaceId: alpha, name: 'engineering', description: 'Engineering work' })
    const started = withTask(committed(await test.ctx.agentTeam.sendMessage({ asTask: true, requestId: requestId('start'), workspaceId: alpha, channelRef: channel.channel.channelRef, body: 'Rollout plan' })))
    const ledger = replayLedger(test)
    const { actor } = await addLedgerMember(ledger, channel.channel.channelRef)
    committed((await ledger.reply({ requestId: requestId('reply'), workspaceId: alpha, taskRef: started.task.taskRef, body: 'On it', baseRevision: started.thread.revision, actor })).value)
    // One Thread is never in both slices: while the reply is unread the row is
    // the queue's, and the tail admits nothing.
    expect(ledger.inbox(agentTeamHumanActor(), { workspaceId: alpha })).toMatchObject({ items: [expect.objectContaining({ unreadCount: 1 })], recent: [] })
    await ledger.readThread({ requestId: requestId('read'), workspaceId: alpha, taskRef: started.task.taskRef, actor: agentTeamHumanActor() })
    const inbox = ledger.inbox(agentTeamHumanActor(), { workspaceId: alpha })
    expect(inbox).toMatchObject({ items: [], totalUnreadCount: 0,
      recent: [expect.objectContaining({ channelName: 'engineering', taskNumber: 1, previewText: 'Rollout plan', unreadCount: 0, directCount: 0,
        thread: expect.objectContaining({ threadRef: started.task.threadRef }) })] })
    expect(replayLedger(test).inbox(agentTeamHumanActor(), { workspaceId: alpha })).toEqual(inbox)
    // The tail is a Human surface: an Agent's Inbox stays exactly its unread
    // queue however much that Agent took part in the Thread.
    expect(ledger.inbox(actor, { workspaceId: alpha })).toMatchObject({ recent: [] })
  })

  it('admits every Thread the reader wrote in and nothing they only arrived at', async () => {
    const test = await harness()
    const channel = await test.ctx.agentTeam.createChannel({ requestId: requestId('channel'), workspaceId: alpha, name: 'engineering', description: 'Engineering work' })
    const ledger = replayLedger(test)
    const { actor } = await addLedgerMember(ledger, channel.channel.channelRef)
    // Three Threads, three ways a Human reader meets one. Their own Thread with
    // nobody else in it is theirs from the start; somebody else's Thread they
    // replied to is theirs too — a reply follows it, while the tail's admission
    // rule stays participation rather than Attention; and a Thread they were
    // told about but never wrote in stays out, because participation, not
    // arrival, is the admission rule.
    const alone = committed((await ledger.sendMessage({ requestId: requestId('alone'), workspaceId: alpha, channelRef: channel.channel.channelRef, body: 'Notes to self', actor: agentTeamHumanActor() })).value)
    const theirs = committed((await ledger.sendMessage({ requestId: requestId('theirs'), workspaceId: alpha, channelRef: channel.channel.channelRef, body: 'Agent thread', actor })).value)
    committed((await ledger.reply({ requestId: requestId('join'), workspaceId: alpha, threadRef: theirs.thread.threadRef, body: 'Looking now', baseRevision: theirs.thread.revision, actor: agentTeamHumanActor() })).value)
    const told = committed((await ledger.sendMessage({ requestId: requestId('told'), workspaceId: alpha, channelRef: channel.channel.channelRef, body: 'Status only', recipients: [AGENT_TEAM_HUMAN_MEMBER_ID], actor })).value)
    for (const [name, threadRef] of [['alone', alone.thread.threadRef], ['theirs', theirs.thread.threadRef], ['told', told.thread.threadRef]] as const) {
      await ledger.readThread({ requestId: requestId(`read-${name}`), workspaceId: alpha, threadRef, actor: agentTeamHumanActor() })
    }
    const inbox = ledger.inbox(agentTeamHumanActor(), { workspaceId: alpha })
    expect(inbox.items).toEqual([])
    // Newest activity first: the reader's reply on somebody else's Thread is the
    // freshest, their own unanswered Thread follows.
    expect(inbox.recent.map(item => item.thread.threadRef)).toEqual([theirs.thread.threadRef, alone.thread.threadRef])
    // A row draws the actor by name, and the Human is the one Member the Agent
    // roster never holds: the row reads the runtime display name instead of
    // falling back to the durable id, and a rename moves it without touching
    // that id.
    expect(inbox.recent.map(item => item.newestActor)).toEqual([
      { memberId: AGENT_TEAM_HUMAN_MEMBER_ID, name: AGENT_TEAM_HUMAN_HANDLE },
      { memberId: AGENT_TEAM_HUMAN_MEMBER_ID, name: AGENT_TEAM_HUMAN_HANDLE },
    ])
    ledger.setHumanDisplayHandle('Ada')
    expect(ledger.inbox(agentTeamHumanActor(), { workspaceId: alpha }).recent.map(item => item.newestActor))
      .toEqual([{ memberId: AGENT_TEAM_HUMAN_MEMBER_ID, name: 'Ada' }, { memberId: AGENT_TEAM_HUMAN_MEMBER_ID, name: 'Ada' }])
    expect(replayLedger(test).inbox(agentTeamHumanActor(), { workspaceId: alpha })).toEqual(inbox)
  })

  it('starts the Human following a Thread they answer, so the Agent next word lands in their Inbox', async () => {
    const test = await harness()
    const channel = await test.ctx.agentTeam.createChannel({ requestId: requestId('channel'), workspaceId: alpha, name: 'engineering', description: 'Engineering work' })
    const ledger = replayLedger(test)
    const { actor } = await addLedgerMember(ledger, channel.channel.channelRef)
    // An Agent opens the Thread and answers in it. Neither word is the
    // Human's: they hold no Attention there and nobody named them, so the
    // Thread sits in neither slice.
    const opened = committed((await ledger.sendMessage({ requestId: requestId('opened'), workspaceId: alpha, channelRef: channel.channel.channelRef, body: 'Draft plan', actor })).value)
    const working = committed((await ledger.reply({ requestId: requestId('working'), workspaceId: alpha, threadRef: opened.thread.threadRef, body: 'Working on it', baseRevision: opened.thread.revision, actor })).value)
    expect(ledger.inbox(agentTeamHumanActor(), { workspaceId: alpha })).toMatchObject({ items: [], recent: [] })
    // Writing in a Thread is taking part in it: the Human's answer starts
    // their own Attention at its sequence, so it is not unread for its author
    // and the Thread's only Human admission is the participation the tail
    // already reads.
    const joined = committed((await ledger.reply({ requestId: requestId('answer'), workspaceId: alpha, threadRef: opened.thread.threadRef, body: 'Go ahead', baseRevision: working.thread.revision, actor: agentTeamHumanActor() })).value)
    expect(ledger.inbox(agentTeamHumanActor(), { workspaceId: alpha })).toMatchObject({ items: [], recent: [expect.objectContaining({ thread: expect.objectContaining({ threadRef: opened.thread.threadRef }), unreadCount: 0 })] })
    // The Agent answers again — the answer the Human has to read, and the one
    // the Thread they answered would have buried before this rule.
    await ledger.readThread({ requestId: requestId('agent-catch-up'), workspaceId: alpha, threadRef: opened.thread.threadRef, actor })
    committed((await ledger.reply({ requestId: requestId('answered'), workspaceId: alpha, threadRef: opened.thread.threadRef, body: 'Plan is ready', baseRevision: joined.thread.revision, actor })).value)
    const inbox = ledger.inbox(agentTeamHumanActor(), { workspaceId: alpha })
    expect(inbox.items).toEqual([expect.objectContaining({ thread: expect.objectContaining({ threadRef: opened.thread.threadRef }),
      previewText: 'Draft plan', unreadCount: 1, directCount: 0 })])
    expect(inbox.totalUnreadCount).toBe(1)
    // The row is the ledger's, not a live-index artifact.
    expect(replayLedger(test).inbox(agentTeamHumanActor(), { workspaceId: alpha })).toEqual(inbox)
    // Reading it moves the Thread to the tail, where the Human's reply is what
    // admits it.
    await ledger.readThread({ requestId: requestId('human-read'), workspaceId: alpha, threadRef: opened.thread.threadRef, actor: agentTeamHumanActor() })
    expect(ledger.inbox(agentTeamHumanActor(), { workspaceId: alpha })).toMatchObject({ items: [], totalUnreadCount: 0,
      recent: [expect.objectContaining({ thread: expect.objectContaining({ threadRef: opened.thread.threadRef }), unreadCount: 0 })] })
  })

  it('answers every reply the Human writes in one Thread, not just the first', async () => {
    const test = await harness()
    const channel = await test.ctx.agentTeam.createChannel({ requestId: requestId('channel'), workspaceId: alpha, name: 'engineering', description: 'Engineering work' })
    const ledger = replayLedger(test)
    const { actor } = await addLedgerMember(ledger, channel.channel.channelRef)
    const opened = committed((await ledger.sendMessage({ requestId: requestId('opened'), workspaceId: alpha, channelRef: channel.channel.channelRef, body: 'Draft plan', actor })).value)
    // A Human's first answer starts their Attention in the Thread. Every answer
    // after it has to keep landing: the first one commits, and a replay that
    // rejected the record would latch the invariant and fail the second commit
    // long after the reply itself looked fine.
    const first = committed((await ledger.reply({ requestId: requestId('first'), workspaceId: alpha, threadRef: opened.thread.threadRef,
      body: 'Go ahead', baseRevision: opened.thread.revision, actor: agentTeamHumanActor() })).value)
    expect(first.thread.revision).toBeGreaterThan(opened.thread.revision)
    const second = committed((await ledger.reply({ requestId: requestId('second'), workspaceId: alpha, threadRef: opened.thread.threadRef,
      body: 'Also check the budget', baseRevision: first.thread.revision, actor: agentTeamHumanActor() })).value)
    const third = committed((await ledger.reply({ requestId: requestId('third'), workspaceId: alpha, threadRef: opened.thread.threadRef,
      body: 'And the timeline', baseRevision: second.thread.revision, actor: agentTeamHumanActor() })).value)
    expect([first.message.body, second.message.body, third.message.body]).toEqual(['Go ahead', 'Also check the budget', 'And the timeline'])
    expect(third.thread.revision).toBe(third.message.sequence)
    const revived = replayLedger(test)
    expect(() => revived.validate()).not.toThrow()
    // The replayed ledger holds all three words, newest last, and the Thread
    // revision the last reply committed.
    expect(revived.inbox(agentTeamHumanActor(), { workspaceId: alpha }).recent).toEqual([
      expect.objectContaining({ previewText: 'Draft plan', unreadCount: 0,
        thread: expect.objectContaining({ threadRef: opened.thread.threadRef, revision: third.thread.revision }) }),
    ])
  })

  it('keeps answering quoted replies that mention the Agent', async () => {
    const test = await harness()
    const channel = await test.ctx.agentTeam.createChannel({ requestId: requestId('channel'), workspaceId: alpha, name: 'engineering', description: 'Engineering work' })
    const ledger = replayLedger(test)
    const { member, actor } = await addLedgerMember(ledger, channel.channel.channelRef)
    const opened = committed((await ledger.sendMessage({ requestId: requestId('opened'), workspaceId: alpha, channelRef: channel.channel.channelRef, body: 'Draft plan', actor })).value)
    const working = committed((await ledger.reply({ requestId: requestId('working'), workspaceId: alpha, threadRef: opened.thread.threadRef, body: 'Plan is ready', baseRevision: opened.thread.revision, actor })).value)
    // The reply button quotes the message it answers, and that quote names the
    // sender — a mention the Host delivers to. The Human is already following
    // the Thread after their first answer, so the second one carries no fresh
    // start-attention for them and must still replay.
    const quote = `回复 @${member.handle} 的消息「Plan is ready」`
    const first = committed((await ledger.reply({ requestId: requestId('h1'), workspaceId: alpha, threadRef: working.thread.threadRef,
      body: `${quote}：thanks`, baseRevision: working.thread.revision, actor: agentTeamHumanActor() })).value)
    const second = committed((await ledger.reply({ requestId: requestId('h2'), workspaceId: alpha, threadRef: working.thread.threadRef,
      body: `${quote}：one more thing`, baseRevision: first.thread.revision, actor: agentTeamHumanActor() })).value)
    expect(second.message.body).toBe(`${quote}：one more thing`)
    expect(replayLedger(test).inbox(agentTeamHumanActor(), { workspaceId: alpha })).toEqual(ledger.inbox(agentTeamHumanActor(), { workspaceId: alpha }))
    expect(() => replayLedger(test).validate()).not.toThrow()
  })

  it('replays a Human reply recorded before the sender started following the Thread', async () => {
    const test = await harness()
    const channel = await test.ctx.agentTeam.createChannel({ requestId: requestId('channel'), workspaceId: alpha, name: 'engineering', description: 'Engineering work' })
    const ledger = replayLedger(test)
    const { actor } = await addLedgerMember(ledger, channel.channel.channelRef)
    const opened = committed((await ledger.sendMessage({ requestId: requestId('opened'), workspaceId: alpha, channelRef: channel.channel.channelRef, body: 'Draft plan', actor })).value)
    committed((await ledger.reply({ requestId: requestId('answer'), workspaceId: alpha, threadRef: opened.thread.threadRef,
      body: 'Go ahead', baseRevision: opened.thread.revision, actor: agentTeamHumanActor() })).value)
    // Ledgers written before Human replies started following the replied Thread
    // carry the reply without the sender's start-attention, and the projection
    // replays them that way. A durable ledger still has to load, so the older
    // shape stays legal; only a shape matching neither era is a forgery.
    const records = [...test.facility.get('agent_team')!.table('operations').entries()].map(([id, operation]) => {
      const typed = operation as AgentTeamOperation
      if (typed.kind !== 'team/thread-replied' || typed.actor.kind !== 'human') return [id, typed] as [string, unknown]
      return [id, { ...typed, data: { ...typed.data, inbox: { ...typed.data.inbox, attention: { ...typed.data.inbox.attention,
        set: typed.data.inbox.attention.set.filter(entry => entry.memberId !== AGENT_TEAM_HUMAN_MEMBER_ID) } } } }] as [string, unknown]
    })
    const legacy = await harness(storedPool(records))
    const legacyLedger = replayLedger(legacy)
    expect(() => legacyLedger.validate()).not.toThrow()
    expect(legacyLedger.inbox(agentTeamHumanActor(), { workspaceId: alpha })).toMatchObject({ items: [], totalUnreadCount: 0 })
  })

  it('rejects a Human reply that carries neither the current nor the legacy inbox shape', async () => {
    const test = await harness()
    const channel = await test.ctx.agentTeam.createChannel({ requestId: requestId('channel'), workspaceId: alpha, name: 'engineering', description: 'Engineering work' })
    const ledger = replayLedger(test)
    const { actor } = await addLedgerMember(ledger, channel.channel.channelRef)
    const opened = committed((await ledger.sendMessage({ requestId: requestId('opened'), workspaceId: alpha, channelRef: channel.channel.channelRef, body: 'Draft plan', actor })).value)
    committed((await ledger.reply({ requestId: requestId('answer'), workspaceId: alpha, threadRef: opened.thread.threadRef,
      body: 'Go ahead', baseRevision: opened.thread.revision, actor: agentTeamHumanActor() })).value)
    // A forged record that invents a start-attention of its own, matching
    // neither the writer's shape nor the era before it.
    const records = [...test.facility.get('agent_team')!.table('operations').entries()].map(([id, operation]) => {
      const typed = operation as AgentTeamOperation
      if (typed.kind !== 'team/thread-replied' || typed.actor.kind !== 'human') return [id, typed] as [string, unknown]
      return [id, { ...typed, data: { ...typed.data, inbox: { ...typed.data.inbox, attention: { ...typed.data.inbox.attention,
        set: [...typed.data.inbox.attention.set, { memberId: AGENT_TEAM_ASSISTANT_MEMBER_ID, threadRef: typed.data.message.threadRef,
          startSequence: typed.data.message.sequence, readThroughSequence: typed.data.message.sequence - 1 }] } } } }] as [string, unknown]
    })
    await expect(harness(storedPool(records))).rejects.toThrow(/invalid Message inbox projection/)
  })

  it('bounds the Human recent slice to the ten newest participated Threads', async () => {
    const test = await harness()
    const channel = await test.ctx.agentTeam.createChannel({ requestId: requestId('channel'), workspaceId: alpha, name: 'engineering', description: 'Engineering work' })
    const ledger = replayLedger(test)
    const { actor } = await addLedgerMember(ledger, channel.channel.channelRef)
    for (let index = 0; index < 11; index += 1) {
      const started = committed((await ledger.sendMessage({ requestId: requestId(`start-${index}`), workspaceId: alpha, channelRef: channel.channel.channelRef, body: `Thread ${index}`, actor: agentTeamHumanActor() })).value)
      committed((await ledger.reply({ requestId: requestId(`reply-${index}`), workspaceId: alpha, threadRef: started.thread.threadRef, body: 'Ack', baseRevision: started.thread.revision, actor })).value)
      await ledger.readThread({ requestId: requestId(`read-${index}`), workspaceId: alpha, threadRef: started.thread.threadRef, actor: agentTeamHumanActor() })
    }
    const inbox = ledger.inbox(agentTeamHumanActor(), { workspaceId: alpha })
    expect(inbox.recent).toHaveLength(10)
    expect(inbox.recent[0]).toMatchObject({ previewText: 'Thread 10', unreadCount: 0 })
    expect(inbox.recent.some(item => item.previewText === 'Thread 0')).toBe(false)
  })

  it('lists every active Task Thread in the view radar for an Agent reader, whoever took part', async () => {
    const test = await harness()
    const channel = await test.ctx.agentTeam.createChannel({ requestId: requestId('channel'), workspaceId: alpha, name: 'engineering', description: 'Engineering work' })
    const ledger = replayLedger(test)
    const { member, actor } = await addLedgerMember(ledger, channel.channel.channelRef)
    const { actor: bystander } = await addLedgerMember(ledger, channel.channel.channelRef, 'member:bystander', 'Bystander', 'Bystander')
    // A claimed Task (in_progress), a done Task still in review, and an untouched
    // Task with no Claim. The radar should carry the first two and drop the third.
    const claimed = withTask(committed((await ledger.sendMessage({ asTask: true, requestId: requestId('claimed'), workspaceId: alpha, channelRef: channel.channel.channelRef, body: 'Claimed work', actor: agentTeamHumanActor() })).value))
    committed((await ledger.changeClaim({ requestId: requestId('claim'), workspaceId: alpha, taskRef: claimed.task.taskRef, action: 'claim', direction: 'building it', baseRevision: claimed.thread.revision, actor })).value)
    const reviewed = withTask(committed((await ledger.sendMessage({ asTask: true, requestId: requestId('reviewed'), workspaceId: alpha, channelRef: channel.channel.channelRef, body: 'Reviewed work', actor: agentTeamHumanActor() })).value))
    const reviewClaim = committed((await ledger.changeClaim({ requestId: requestId('review-claim'), workspaceId: alpha, taskRef: reviewed.task.taskRef, action: 'claim', direction: 'reviewing it', baseRevision: reviewed.thread.revision, actor })).value)
    committed((await ledger.changeClaim({ requestId: requestId('review-done'), workspaceId: alpha, taskRef: reviewed.task.taskRef, action: 'done', claimRef: reviewClaim.claim.claimRef, baseRevision: reviewClaim.thread.revision, actor })).value)
    withTask(committed((await ledger.sendMessage({ asTask: true, requestId: requestId('idle'), workspaceId: alpha, channelRef: channel.channel.channelRef, body: 'Idle work', actor: agentTeamHumanActor() })).value))
    // The bystander never wrote in either active Thread, yet the radar surfaces
    // both to them: admission is the Task being active, not participation.
    const radar = ledger.view({ workspaceId: alpha, topLevelOnly: true, includeActivities: false, direction: 'before' }, bystander.memberId).activeTaskThreads
    expect(radar.map(row => row.threadRef).sort()).toEqual([claimed.task.threadRef, reviewed.task.threadRef].sort())
    const claimedRow = radar.find(row => row.threadRef === claimed.task.threadRef)!
    expect(claimedRow).toMatchObject({ status: 'in_progress', subject: 'Claimed work', taskNumber: 1 })
    expect(claimedRow.members.map(m => m.memberId)).toEqual([member.memberId])
    expect(radar.find(row => row.threadRef === reviewed.task.threadRef)).toMatchObject({ status: 'in_review', subject: 'Reviewed work' })
  })

  it('keeps an active Task Thread in the radar even while the reader has it unread', async () => {
    const test = await harness()
    const channel = await test.ctx.agentTeam.createChannel({ requestId: requestId('channel'), workspaceId: alpha, name: 'engineering', description: 'Engineering work' })
    const ledger = replayLedger(test)
    const { actor } = await addLedgerMember(ledger, channel.channel.channelRef)
    const { actor: reader } = await addLedgerMember(ledger, channel.channel.channelRef, 'member:reader', 'Reader', 'Reader')
    const started = withTask(committed((await ledger.sendMessage({ asTask: true, requestId: requestId('start'), workspaceId: alpha, channelRef: channel.channel.channelRef, body: 'Active task', recipients: [reader.memberId], actor })).value))
    committed((await ledger.changeClaim({ requestId: requestId('claim'), workspaceId: alpha, taskRef: started.task.taskRef, action: 'claim', direction: 'on it', baseRevision: started.thread.revision, actor })).value)
    // The reader was mentioned and has an unread on this Thread — the unread
    // queue carries it, and so does the radar, independently.
    const inbox = ledger.inbox(reader, { workspaceId: alpha })
    expect(inbox.items.some(item => item.thread.threadRef === started.task.threadRef)).toBe(true)
    const radar = ledger.view({ workspaceId: alpha, topLevelOnly: true, includeActivities: false, direction: 'before' }, reader.memberId).activeTaskThreads
    expect(radar.map(row => row.threadRef)).toEqual([started.task.threadRef])
  })

  it('excludes archived-Channel Tasks and isolates Workspaces in the view radar', async () => {
    const test = await harness(new MemoryMediaPool(), [alpha, beta])
    const ledger = replayLedger(test)
    const { member, actor } = await addLedgerMember(ledger, undefined)
    await ledger.joinWorkspace({ requestId: requestId('join-beta'), workspaceId: beta, memberId: member.memberId, actor: agentTeamHumanActor() })
    const alphaChannel = (await ledger.createChannel({ requestId: requestId('alpha-ch'), workspaceId: alpha, name: 'alpha', description: '', memberIds: [member.memberId], actor: agentTeamHumanActor() })).value.channel
    const betaChannel = (await ledger.createChannel({ requestId: requestId('beta-ch'), workspaceId: beta, name: 'beta', description: '', memberIds: [member.memberId], actor: agentTeamHumanActor() })).value.channel
    const betaTask = withTask(committed((await ledger.sendMessage({ asTask: true, requestId: requestId('beta-task'), workspaceId: beta, channelRef: betaChannel.channelRef, body: 'Beta work', actor })).value))
    committed((await ledger.changeClaim({ requestId: requestId('beta-claim'), workspaceId: beta, taskRef: betaTask.task.taskRef, action: 'claim', direction: 'beta angle', baseRevision: betaTask.thread.revision, actor })).value)
    // Beta's active Task does not leak into the alpha radar.
    expect(ledger.view({ workspaceId: alpha, topLevelOnly: true, direction: 'before' }, member.memberId).activeTaskThreads).toEqual([])
    // An active Task whose Channel is then archived leaves the radar.
    const alphaTask = withTask(committed((await ledger.sendMessage({ asTask: true, requestId: requestId('alpha-task'), workspaceId: alpha, channelRef: alphaChannel.channelRef, body: 'Alpha work', actor })).value))
    committed((await ledger.changeClaim({ requestId: requestId('alpha-claim'), workspaceId: alpha, taskRef: alphaTask.task.taskRef, action: 'claim', direction: 'alpha angle', baseRevision: alphaTask.thread.revision, actor })).value)
    expect(ledger.view({ workspaceId: alpha, topLevelOnly: true, direction: 'before' }, member.memberId).activeTaskThreads.map(row => row.threadRef)).toEqual([alphaTask.task.threadRef])
    await ledger.archiveChannel({ requestId: requestId('alpha-arch'), workspaceId: alpha, channelRef: alphaChannel.channelRef, actor: agentTeamHumanActor() })
    expect(ledger.view({ workspaceId: alpha, topLevelOnly: true, direction: 'before' }, member.memberId).activeTaskThreads).toEqual([])
  })

  it('leaves the view radar empty when no Task has an active Claim', async () => {
    const test = await harness()
    const channel = await test.ctx.agentTeam.createChannel({ requestId: requestId('channel'), workspaceId: alpha, name: 'engineering', description: 'Engineering work' })
    const ledger = replayLedger(test)
    const { actor } = await addLedgerMember(ledger, channel.channel.channelRef)
    // A taskful Thread with no Claim stays at todo and never enters the radar.
    withTask(committed((await ledger.sendMessage({ asTask: true, requestId: requestId('todo'), workspaceId: alpha, channelRef: channel.channel.channelRef, body: 'Unclaimed task', actor })).value))
    expect(ledger.view({ workspaceId: alpha, topLevelOnly: true, direction: 'before' }, actor.memberId).activeTaskThreads).toEqual([])
  })

  it('does not duplicate a direct marker when follow starts after the marker', async () => {
    const test = await harness()
    const channel = await test.ctx.agentTeam.createChannel({ requestId: requestId('channel'), workspaceId: alpha, name: 'engineering', description: 'Engineering work' })
    const started = withTask(committed(await test.ctx.agentTeam.sendMessage({ asTask: true, requestId: requestId('start'), workspaceId: alpha, channelRef: channel.channel.channelRef, body: 'Task' })))
    const ledger = replayLedger(test)
    const { actor } = await addLedgerMember(ledger, channel.channel.channelRef)
    const unfollowed = (await ledger.changeAttention({ requestId: requestId('unfollow'), workspaceId: alpha, taskRef: started.task.taskRef,
      action: 'unfollow', actor: agentTeamHumanActor() })).value
    const mentioned = committed((await ledger.reply({ requestId: requestId('mention'), workspaceId: alpha, taskRef: started.task.taskRef,
      body: 'Please check this', baseRevision: unfollowed.thread.revision, recipients: [AGENT_TEAM_HUMAN_MEMBER_ID], actor })).value)
    const followed = (await ledger.changeAttention({ requestId: requestId('follow'), workspaceId: alpha, taskRef: started.task.taskRef,
      action: 'follow', actor: agentTeamHumanActor() })).value
    const read = (await ledger.readThread({ requestId: requestId('read'), workspaceId: alpha, taskRef: started.task.taskRef,
      actor: agentTeamHumanActor() })).value
    expect(mentioned.directMarkers).toEqual([expect.objectContaining({ memberId: AGENT_TEAM_HUMAN_MEMBER_ID })])
    expect(followed.attention).toBeDefined()
    expect(read.facts.filter(fact => fact.fact.kind === 'message' && fact.fact.message.messageRef === mentioned.message.messageRef)).toHaveLength(1)
  })

  it('returns Human-only follow observations without changing public Thread facts or Inbox state', async () => {
    const test = await harness()
    const channel = await test.ctx.agentTeam.createChannel({ requestId: requestId('channel'), workspaceId: alpha, name: 'engineering', description: 'Engineering work' })
    const started = withTask(committed(await test.ctx.agentTeam.sendMessage({ asTask: true, requestId: requestId('start'), workspaceId: alpha, channelRef: channel.channel.channelRef, body: 'Task' })))
    await test.ctx.agentTeam.changeAttention({ requestId: requestId('unfollow'), workspaceId: alpha, taskRef: started.task.taskRef, action: 'unfollow' })
    await test.ctx.agentTeam.changeAttention({ requestId: requestId('follow'), workspaceId: alpha, taskRef: started.task.taskRef, action: 'follow' })

    expect(test.ctx.agentTeam.threadObservations({ workspaceId: alpha, taskRef: started.task.taskRef })).toEqual({
      items: [
        expect.objectContaining({ memberId: AGENT_TEAM_HUMAN_MEMBER_ID, action: 'unfollow', taskRef: started.task.taskRef }),
        expect.objectContaining({ memberId: AGENT_TEAM_HUMAN_MEMBER_ID, action: 'follow', taskRef: started.task.taskRef }),
      ],
      // The observation history keeps both transitions; followers is the current state they lead to.
      followers: [AGENT_TEAM_HUMAN_MEMBER_ID],
    })
    expect(test.ctx.agentTeam.view({ workspaceId: alpha, threadRef: started.thread.threadRef }).activities).toEqual([])
    // Observations are Inbox-invisible: they change who gets notified, never
    // which Threads a reader took part in, so the Thread the Human started is
    // still the tail's only row after the unfollow/follow pair.
    expect(test.ctx.agentTeam.inbox({ workspaceId: alpha })).toMatchObject({ items: [], totalUnreadCount: 0, totalDirectCount: 0,
      recent: [expect.objectContaining({ thread: expect.objectContaining({ threadRef: started.task.threadRef }) })] })
  })

  it('invites an unfollowed Agent only after Human confirmation and leaves old history background-only', async () => {
    const test = await harness()
    const channel = await test.ctx.agentTeam.createChannel({ requestId: requestId('channel'), workspaceId: alpha, name: 'engineering', description: 'Engineering work' })
    const member = await test.ctx.agentTeam.addMember({ requestId: requestId('member'), workspaceId: alpha, handle: 'reviewer', description: 'Reviews changes', presetId: 'team-member', channelRefs: [channel.channel.channelRef] })
    const started = withTask(committed(await test.ctx.agentTeam.sendMessage({ asTask: true, requestId: requestId('start'), workspaceId: alpha, channelRef: channel.channel.channelRef, body: 'Old task' })))
    const history = committed(await test.ctx.agentTeam.reply({ requestId: requestId('history'), workspaceId: alpha, taskRef: started.task.taskRef, body: 'Old discussion', baseRevision: started.thread.revision }))
    const held = await test.ctx.agentTeam.reply({ requestId: requestId('invite'), workspaceId: alpha, taskRef: started.task.taskRef, body: 'Please review this', baseRevision: history.thread.revision, recipients: [member.status.member.memberId] })
    expect(held).toMatchObject({ kind: 'confirmation_required', recipients: [member.status.member.memberId] })
    expect(test.ctx.agentTeam.status().sequence).toBe(history.receipt.sequence)
    if (held.kind !== 'confirmation_required') throw new Error('expected invitation confirmation')
    const invite = committed(await test.ctx.agentTeam.reply({ requestId: requestId('invite-confirmed'), workspaceId: alpha, taskRef: started.task.taskRef, body: 'Please review this', baseRevision: history.thread.revision, recipients: [member.status.member.memberId], confirmationToken: held.confirmationToken }))
    expect(invite.attention).toEqual([expect.objectContaining({ memberId: member.status.member.memberId, startSequence: invite.message.sequence })])
    expect(invite.directMarkers).toEqual([expect.objectContaining({ memberId: member.status.member.memberId, messageRef: invite.message.messageRef })])
    expect(test.ctx.agentTeam.view({ workspaceId: alpha, threadRef: started.thread.threadRef }).items.map(item => item.message.body))
      .toEqual(['Old task', 'Old discussion', 'Please review this'])
  })

  it('reports how much of a Thread a bounded read left behind, so a returning reader can size what it has not read', async () => {
    const test = await harness()
    const channel = await test.ctx.agentTeam.createChannel({ requestId: requestId('channel'), workspaceId: alpha, name: 'engineering', description: 'Engineering work' })
    const started = withTask(committed(await test.ctx.agentTeam.sendMessage({ asTask: true, requestId: requestId('start'), workspaceId: alpha, channelRef: channel.channel.channelRef, body: 'Thread anchor' })))
    committed(await test.ctx.agentTeam.reply({ requestId: requestId('history'), workspaceId: alpha, taskRef: started.task.taskRef, body: 'Older discussion', baseRevision: started.thread.revision }))
    const ledger = replayLedger(test)
    const { actor } = await addLedgerMember(ledger, channel.channel.channelRef, 'member:reviewer', 'Reviews changes', 'reviewer')
    // Joining takes the watermark to the tail, so the two facts already in the
    // Thread stay behind an Attention period this member has never read through.
    const joined = (await ledger.changeAttention({ requestId: requestId('follow'), workspaceId: alpha, taskRef: started.task.taskRef, action: 'follow', actor })).value
    expect(joined.attention).toMatchObject({ readThroughSequence: 4 })

    // The Thread moves on, and this member is answered with the background
    // window plus the new fact — while the count states the span behind both.
    const moved = committed((await ledger.reply({ requestId: requestId('moved-on'), workspaceId: alpha, taskRef: started.task.taskRef, body: 'Two days later', baseRevision: joined.thread.revision, actor: agentTeamHumanActor() })).value)
    const returning = (await ledger.readThread({ requestId: requestId('returning-read'), workspaceId: alpha, taskRef: started.task.taskRef, actor })).value
    expect(returning.facts.filter(entry => entry.unread).map(entry => entry.fact.sequence)).toEqual([moved.receipt.sequence])
    // Two facts exist before that batch; both are inside the response's own
    // background window, which is why the count is measured from what the
    // response starts at rather than from the watermark it advances to.
    expect(returning.earlierFactCount).toBe(2)
  })

  it('a read that reached a Thread\'s first fact reports nothing left behind it', async () => {
    const test = await harness()
    const channel = await test.ctx.agentTeam.createChannel({ requestId: requestId('channel'), workspaceId: alpha, name: 'engineering', description: 'Engineering work' })
    const started = withTask(committed(await test.ctx.agentTeam.sendMessage({ asTask: true, requestId: requestId('start'), workspaceId: alpha, channelRef: channel.channel.channelRef, body: 'Only task' })))
    // The Thread holds one fact and this read acknowledges it, so the span
    // before what it was shown is empty and the render stays silent about it.
    const read = await test.ctx.agentTeam.readThread({ requestId: requestId('read'), workspaceId: alpha, taskRef: started.task.taskRef })
    expect(read.earlierFactCount).toBe(0)
  })

  it('gates existing Thread mutations on unread work before revision and makes reads idempotent', async () => {
    const test = await harness()
    const channel = await test.ctx.agentTeam.createChannel({ requestId: requestId('channel'), workspaceId: alpha, name: 'engineering', description: 'Engineering work' })
    const started = withTask(committed(await test.ctx.agentTeam.sendMessage({ asTask: true, requestId: requestId('start'), workspaceId: alpha, channelRef: channel.channel.channelRef, body: 'Task' })))
    const ledger = replayLedger(test)
    const { actor } = await addLedgerMember(ledger, channel.channel.channelRef)
    const follow = await ledger.changeAttention({ requestId: requestId('agent-follow'), workspaceId: alpha, taskRef: started.task.taskRef, action: 'follow', actor })
    expect(follow.value.attention).toMatchObject({ readThroughSequence: started.thread.revision })
    const update = committed((await ledger.reply({ requestId: requestId('human-update'), workspaceId: alpha, taskRef: started.task.taskRef,
      body: 'New evidence', baseRevision: started.thread.revision, actor: agentTeamHumanActor() })).value)
    const blocked = (await ledger.reply({ requestId: requestId('blocked'), workspaceId: alpha, taskRef: started.task.taskRef,
      body: 'Reply without read', baseRevision: started.thread.revision, actor })).value
    expect(blocked).toMatchObject({ kind: 'unread_required', revision: update.thread.revision })
    const readRequest = { requestId: requestId('agent-read'), workspaceId: alpha, taskRef: started.task.taskRef, actor }
    const first = (await ledger.readThread(readRequest)).value
    expect(first.facts).toContainEqual(expect.objectContaining({ unread: true, fact: expect.objectContaining({ sequence: update.message.sequence }) }))
    // A retry republishes the original receipt — one durable record, one
    // watermark advance — and answers with the picture the current projection
    // derives, which the first read already drained.
    const retry = (await ledger.readThread(readRequest)).value
    expect(retry.receipt).toEqual(first.receipt)
    expect(retry.readThroughSequence).toBe(first.readThroughSequence)
    expect(retry.remainingUnreadCount).toBe(0)
    expect(retry.facts).toEqual([])
    expect([...test.facility.get('agent_team')!.table('operations').entries()]
      .filter(([, operation]) => (operation as AgentTeamOperation).kind === 'team/thread-read')).toHaveLength(1)
    const stale = (await ledger.reply({ requestId: requestId('stale'), workspaceId: alpha, taskRef: started.task.taskRef,
      body: 'Reply with obsolete revision', baseRevision: started.thread.revision, actor })).value
    expect(stale).toMatchObject({ kind: 'stale_revision', revision: update.thread.revision })
    expect(committed((await ledger.reply({ requestId: requestId('current'), workspaceId: alpha, taskRef: started.task.taskRef,
      body: 'Reply after read', baseRevision: update.thread.revision, actor })).value).message.body).toBe('Reply after read')
    ledger.validate()
  })

  it('makes a 21-update read continue explicit with a remaining unread count', async () => {
    const test = await harness()
    const channel = await test.ctx.agentTeam.createChannel({ requestId: requestId('channel'), workspaceId: alpha, name: 'engineering', description: 'Engineering work' })
    const started = withTask(committed(await test.ctx.agentTeam.sendMessage({ asTask: true, requestId: requestId('start'), workspaceId: alpha, channelRef: channel.channel.channelRef, body: 'Task' })))
    const ledger = replayLedger(test)
    const { actor } = await addLedgerMember(ledger, channel.channel.channelRef)
    const followed = await ledger.changeAttention({ requestId: requestId('follow-21'), workspaceId: alpha, taskRef: started.task.taskRef, action: 'follow', actor })
    let revision = followed.value.attention?.readThroughSequence ?? started.thread.revision
    for (let index = 0; index < 21; index++) {
      const sent = committed((await ledger.reply({ requestId: requestId(`update-21-${index}`), workspaceId: alpha, taskRef: started.task.taskRef,
        body: `Update ${index + 1}`, baseRevision: revision, actor: agentTeamHumanActor() })).value)
      revision = sent.thread.revision
    }
    const firstRequest = { requestId: requestId('read-21-first'), workspaceId: alpha, taskRef: started.task.taskRef, actor }
    const first = (await ledger.readThread(firstRequest)).value
    expect(first.facts.filter(fact => fact.unread)).toHaveLength(20)
    expect(first.remainingUnreadCount).toBe(1)
    // The retry changes nothing durable, so it answers from the current
    // projection: the 21st update is still the one unread fact and the receipt
    // stays exactly the one the first read committed — a continuation a frozen
    // picture could not show.
    const retry = (await ledger.readThread(firstRequest)).value
    expect(retry.receipt).toEqual(first.receipt)
    expect(retry.facts.filter(fact => fact.unread)).toHaveLength(1)
    expect(retry.remainingUnreadCount).toBe(0)
    // A fresh read of that unchanged state derives the identical picture and
    // commits it as the explicit continuation.
    const second = (await ledger.readThread({ requestId: requestId('read-21-second'), workspaceId: alpha, taskRef: started.task.taskRef, actor })).value
    const { receipt: _retryReceipt, ...retryPicture } = retry
    const { receipt: _secondReceipt, ...secondPicture } = second
    expect(retryPicture).toEqual(secondPicture)
    expect(second.remainingUnreadCount).toBe(0)
  })

  it('counts remaining unread from the reader own marker state, not the whole ledger', async () => {
    const test = await harness()
    const channel = await test.ctx.agentTeam.createChannel({ requestId: requestId('channel'), workspaceId: alpha, name: 'engineering', description: 'Engineering work' })
    const started = withTask(committed(await test.ctx.agentTeam.sendMessage({ asTask: true, requestId: requestId('start'), workspaceId: alpha, channelRef: channel.channel.channelRef, body: 'First task' })))
    const other = withTask(committed(await test.ctx.agentTeam.sendMessage({ asTask: true, requestId: requestId('start-other'), workspaceId: alpha, channelRef: channel.channel.channelRef, body: 'Second task' })))
    const ledger = replayLedger(test)
    const { actor: reader } = await addLedgerMember(ledger, channel.channel.channelRef)
    const { actor: bystander } = await addLedgerMember(ledger, channel.channel.channelRef)
    await ledger.changeAttention({ requestId: requestId('follow-first'), workspaceId: alpha, taskRef: started.task.taskRef, action: 'follow', actor: reader })
    await ledger.changeAttention({ requestId: requestId('follow-second'), workspaceId: alpha, taskRef: other.task.taskRef, action: 'follow', actor: reader })
    // Following keeps the mention a plain marker: an unfollowed Member would
    // need a confirmation token, which is a different contract.
    await ledger.changeAttention({ requestId: requestId('follow-bystander'), workspaceId: alpha, taskRef: started.task.taskRef, action: 'follow', actor: bystander })
    // Every marker lives in exactly one Thread and belongs to exactly one
    // Member, so reading one Thread must consume that reader's own marker and
    // leave the other Thread's and the other Member's alone. The remaining
    // count is the reader-visible consequence of that consumption.
    let firstRevision = started.thread.revision
    const mentioned = committed((await ledger.reply({ requestId: requestId('mention-reader'), workspaceId: alpha, taskRef: started.task.taskRef,
      body: 'Check this', baseRevision: firstRevision, recipients: [reader.memberId], actor: agentTeamHumanActor() })).value)
    firstRevision = mentioned.thread.revision
    const bystanderMention = committed((await ledger.reply({ requestId: requestId('mention-bystander'), workspaceId: alpha, taskRef: started.task.taskRef,
      body: 'And this one', baseRevision: firstRevision, recipients: [bystander.memberId], actor: agentTeamHumanActor() })).value)
    firstRevision = bystanderMention.thread.revision
    const update = committed((await ledger.reply({ requestId: requestId('update'), workspaceId: alpha, taskRef: started.task.taskRef,
      body: 'Ordinary update', baseRevision: firstRevision, actor: agentTeamHumanActor() })).value)
    firstRevision = update.thread.revision
    committed((await ledger.reply({ requestId: requestId('mention-other-thread'), workspaceId: alpha, taskRef: other.task.taskRef,
      body: 'Mention in the other Thread', baseRevision: other.thread.revision, recipients: [reader.memberId], actor: agentTeamHumanActor() })).value)

    const first = await ledger.readThread({ requestId: requestId('read-first'), workspaceId: alpha, taskRef: started.task.taskRef, actor: reader })
    expect(first.committed).toBe(true)
    expect(first.value.remainingUnreadCount).toBe(0)
    expect(first.value.facts.filter(fact => fact.unread && fact.direct)).toHaveLength(1)

    // The other Thread still holds its own marker: reading the first Thread
    // consumed nothing outside the reader's own Attention row and markers.
    const second = await ledger.readThread({ requestId: requestId('read-second'), workspaceId: alpha, taskRef: other.task.taskRef, actor: reader })
    expect(second.committed).toBe(true)
    expect(second.value.remainingUnreadCount).toBe(0)
    expect(second.value.facts.filter(fact => fact.unread && fact.direct)).toHaveLength(1)
    expect((await ledger.readThread({ requestId: requestId('read-second-again'), workspaceId: alpha, taskRef: other.task.taskRef, actor: reader })).committed).toBe(false)

    // The bystander's marker in the first Thread is untouched by the reader's read.
    const bystanderView = await ledger.readThread({ requestId: requestId('read-bystander'), workspaceId: alpha, taskRef: started.task.taskRef, actor: bystander })
    expect(bystanderView.committed).toBe(true)
    expect(bystanderView.value.remainingUnreadCount).toBe(0)
    expect(bystanderView.value.facts.filter(fact => fact.unread && fact.direct)).toHaveLength(1)
    ledger.validate()
  })

  it('releases Claims and clears Attention on close without restoring it on reopen', async () => {
    const test = await harness()
    const channel = await test.ctx.agentTeam.createChannel({ requestId: requestId('channel'), workspaceId: alpha, name: 'engineering', description: 'Engineering work' })
    const started = withTask(committed(await test.ctx.agentTeam.sendMessage({ asTask: true, requestId: requestId('start'), workspaceId: alpha, channelRef: channel.channel.channelRef, body: 'Task' })))
    const ledger = replayLedger(test)
    const { actor } = await addLedgerMember(ledger, channel.channel.channelRef)
    const claim = committed((await ledger.changeClaim({ requestId: requestId('claim'), workspaceId: alpha, taskRef: started.task.taskRef,
      action: 'claim', direction: 'review', baseRevision: started.thread.revision, actor })).value)
    expect(claim.attention).toMatchObject({ memberId: actor.memberId })
    const humanRead = (await ledger.readThread({ requestId: requestId('human-read'), workspaceId: alpha, taskRef: started.task.taskRef,
      actor: agentTeamHumanActor() })).value
    const closed = committed((await ledger.changeTask({ requestId: requestId('close'), workspaceId: alpha, taskRef: started.task.taskRef,
      action: 'close', baseRevision: humanRead.thread.revision, actor: agentTeamHumanActor() })).value)
    expect(closed).toMatchObject({ task: { resolution: 'closed', status: 'closed' }, claims: [expect.objectContaining({ claimRef: claim.claim.claimRef, state: 'released' })] })
    expect(ledger.attentionStatus(actor, { workspaceId: alpha, taskRef: started.task.taskRef }).attention).toBeUndefined()
    expect(ledger.inbox(actor, { workspaceId: alpha })).toMatchObject({ totalUnreadCount: 1, items: [
      expect.objectContaining({ task: expect.objectContaining({ taskRef: started.task.taskRef }), unreadCount: 1 }),
    ] })
    const terminalRead = (await ledger.readThread({ requestId: requestId('terminal-read'), workspaceId: alpha,
      taskRef: started.task.taskRef, actor })).value
    expect(terminalRead.facts).toEqual(expect.arrayContaining([
      expect.objectContaining({ unread: true, fact: expect.objectContaining({ kind: 'activity', activity: expect.objectContaining({ kind: 'close' }) }) }),
    ]))
    expect(ledger.inbox(actor, { workspaceId: alpha }).totalUnreadCount).toBe(0)
    const reopened = committed((await ledger.changeTask({ requestId: requestId('reopen'), workspaceId: alpha, taskRef: started.task.taskRef,
      action: 'reopen', baseRevision: closed.thread.revision, actor: agentTeamHumanActor() })).value)
    expect(reopened.task).toMatchObject({ resolution: 'open', status: 'todo' })
    expect(ledger.attentionStatus(actor, { workspaceId: alpha, taskRef: started.task.taskRef }).attention).toBeUndefined()
    ledger.validate()
  })

  it('retains a later reopen update for Members that have not read the close', async () => {
    const test = await harness()
    const channel = await test.ctx.agentTeam.createChannel({ requestId: requestId('reopen-channel'), workspaceId: alpha,
      name: 'engineering', description: 'Engineering work' })
    const started = withTask(committed(await test.ctx.agentTeam.sendMessage({ asTask: true, requestId: requestId('reopen-start'), workspaceId: alpha,
      channelRef: channel.channel.channelRef, body: 'Task' })))
    const ledger = replayLedger(test)
    const { actor } = await addLedgerMember(ledger, channel.channel.channelRef)
    await ledger.changeAttention({ requestId: requestId('reopen-follow'), workspaceId: alpha, taskRef: started.task.taskRef,
      action: 'follow', actor })
    const humanRead = (await ledger.readThread({ requestId: requestId('reopen-human-read'), workspaceId: alpha,
      taskRef: started.task.taskRef, actor: agentTeamHumanActor() })).value
    const closed = committed((await ledger.changeTask({ requestId: requestId('reopen-close'), workspaceId: alpha,
      taskRef: started.task.taskRef, action: 'close', baseRevision: humanRead.thread.revision, actor: agentTeamHumanActor() })).value)
    committed((await ledger.changeTask({ requestId: requestId('reopen-again'), workspaceId: alpha, taskRef: started.task.taskRef,
      action: 'reopen', baseRevision: closed.thread.revision, actor: agentTeamHumanActor() })).value)

    expect(ledger.inbox(actor, { workspaceId: alpha })).toMatchObject({ totalUnreadCount: 2, items: [
      expect.objectContaining({ task: expect.objectContaining({ resolution: 'open' }), unreadCount: 2 }),
    ] })
    const read = (await ledger.readThread({ requestId: requestId('reopen-member-read'), workspaceId: alpha,
      taskRef: started.task.taskRef, actor })).value
    expect(read.facts.filter(fact => fact.unread).map(fact => fact.fact.kind === 'activity' ? fact.fact.activity.kind : 'message'))
      .toEqual(['close', 'reopen'])
    expect(ledger.inbox(actor, { workspaceId: alpha }).totalUnreadCount).toBe(0)
  })

  it.each(['channel', 'team'] as const)('replays terminal Activity marker cleanup after %s removal', async (scope) => {
    const test = await harness()
    const channel = await test.ctx.agentTeam.createChannel({ requestId: requestId(`cleanup-${scope}-channel`), workspaceId: alpha,
      name: `cleanup-${scope}`, description: 'Cleanup replay' })
    const started = withTask(committed(await test.ctx.agentTeam.sendMessage({ asTask: true, requestId: requestId(`cleanup-${scope}-start`), workspaceId: alpha,
      channelRef: channel.channel.channelRef, body: 'Task' })))
    const ledger = replayLedger(test)
    const { member, actor } = await addLedgerMember(ledger, channel.channel.channelRef)
    await ledger.changeAttention({ requestId: requestId(`cleanup-${scope}-follow`), workspaceId: alpha,
      taskRef: started.task.taskRef, action: 'follow', actor })
    const humanRead = (await ledger.readThread({ requestId: requestId(`cleanup-${scope}-human-read`), workspaceId: alpha,
      taskRef: started.task.taskRef, actor: agentTeamHumanActor() })).value
    committed((await ledger.changeTask({ requestId: requestId(`cleanup-${scope}-close`), workspaceId: alpha,
      taskRef: started.task.taskRef, action: 'close', baseRevision: humanRead.thread.revision, actor: agentTeamHumanActor() })).value)
    expect(ledger.inbox(actor, { workspaceId: alpha }).totalUnreadCount).toBe(1)

    if (scope === 'channel') {
      await ledger.removeChannelMember({ requestId: requestId('cleanup-channel-remove'), workspaceId: alpha,
        channelRef: channel.channel.channelRef, memberId: member.memberId, actor: agentTeamHumanActor() })
    } else {
      await ledger.removeMember({ requestId: requestId('cleanup-team-remove'),
        memberId: member.memberId, actor: agentTeamHumanActor() })
    }
    ledger.validate()
    const records = [...test.facility.get('agent_team')!.table('operations').entries()] as Array<[string, unknown]>
    const replayed = await harness(storedPool(records))
    expect(() => replayLedger(replayed).validate()).not.toThrow()
  })

  it('cleans a removed Member Attention on taskless Threads of the Channel and replays', async () => {
    const test = await harness()
    const channel = await test.ctx.agentTeam.createChannel({ requestId: requestId('taskless-remove-channel'), workspaceId: alpha, name: 'engineering', description: 'Engineering work' })
    const ledger = replayLedger(test)
    const { member, actor } = await addLedgerMember(ledger, channel.channel.channelRef)
    const chat = committed((await ledger.sendMessage({ requestId: requestId('taskless-remove-chat'), workspaceId: alpha, channelRef: channel.channel.channelRef,
      body: 'plain conversation', asTask: false, actor: agentTeamHumanActor(), recipients: [actor.memberId] })).value)

    const removed = (await ledger.removeChannelMember({ requestId: requestId('taskless-remove'), workspaceId: alpha,
      channelRef: channel.channel.channelRef, memberId: member.memberId, actor: agentTeamHumanActor() })).value
    const operation = ledger.getOperation(removed.receipt.operationId)!
    expect(operation.kind === 'team/channel-member-removed' ? operation.data.inbox.attention.removed : [])
      .toEqual(expect.arrayContaining([{ memberId: member.memberId, threadRef: chat.thread.threadRef }]))
    ledger.validate()

    const records = [...test.facility.get('agent_team')!.table('operations').entries()] as Array<[string, unknown]>
    const replayed = await harness(storedPool(records))
    expect(() => replayLedger(replayed)).not.toThrow()
  })

  it('repairs a legacy Channel member-removal record that omitted taskless-Thread cleanup on load', async () => {
    const test = await harness()
    const channel = await test.ctx.agentTeam.createChannel({ requestId: requestId('legacy-remove-channel'), workspaceId: alpha, name: 'engineering', description: 'Engineering work' })
    const ledger = replayLedger(test)
    const { member, actor } = await addLedgerMember(ledger, channel.channel.channelRef)
    const chat = committed((await ledger.sendMessage({ requestId: requestId('legacy-remove-chat'), workspaceId: alpha, channelRef: channel.channel.channelRef,
      body: 'plain conversation', asTask: false, actor: agentTeamHumanActor(), recipients: [actor.memberId] })).value)
    const removed = (await ledger.removeChannelMember({ requestId: requestId('legacy-remove'), workspaceId: alpha,
      channelRef: channel.channel.channelRef, memberId: member.memberId, actor: agentTeamHumanActor() })).value
    // Rewrite the removal to the 0.1.7-0.1.9 shape: cleanup scoped to taskful Threads only.
    const records = [...test.facility.get('agent_team')!.table('operations').entries()].map(([id, operation]) => {
      const typed = operation as AgentTeamOperation
      if (typed.kind !== 'team/channel-member-removed') return [id, typed] as [string, unknown]
      const dropTaskless = (entries: readonly { threadRef: string }[]) => entries.filter(entry => entry.threadRef !== chat.thread.threadRef)
      return [id, { ...typed, data: { ...typed.data, inbox: {
        attention: { set: [], removed: dropTaskless(typed.data.inbox.attention.removed) },
        directMarkers: { added: [], removed: dropTaskless(typed.data.inbox.directMarkers.removed) },
        activityMarkers: { added: [], removed: dropTaskless(typed.data.inbox.activityMarkers.removed) },
      } } }] as [string, unknown]
    })
    const legacy = await harness(storedPool(records))
    const legacyLedger = replayLedger(legacy)
    expect(() => legacyLedger.validate()).not.toThrow()
    const repaired = legacyLedger.getOperation(removed.receipt.operationId)!
    expect(repaired.kind === 'team/channel-member-removed' ? repaired.data.inbox.attention.removed : [])
      .toEqual(expect.arrayContaining([{ memberId: member.memberId, threadRef: chat.thread.threadRef }]))
  })

  it('rejects a structurally valid Thread read receipt with a forged watermark during replay', async () => {
    const test = await harness()
    const channel = await test.ctx.agentTeam.createChannel({ requestId: requestId('channel'), workspaceId: alpha, name: 'engineering', description: 'Engineering work' })
    const started = withTask(committed(await test.ctx.agentTeam.sendMessage({ asTask: true, requestId: requestId('start'), workspaceId: alpha,
      channelRef: channel.channel.channelRef, body: 'Task' })))
    const updated = committed(await test.ctx.agentTeam.reply({ requestId: requestId('update'), workspaceId: alpha,
      taskRef: started.task.taskRef, body: 'Unread update', baseRevision: started.thread.revision }))
    const ledger = replayLedger(test)
    const { actor } = await addLedgerMember(ledger, channel.channel.channelRef)
    await ledger.reply({ requestId: requestId('agent-update'), workspaceId: alpha, taskRef: started.task.taskRef,
      body: 'Unread agent update', baseRevision: updated.thread.revision, actor })
    // The Human has an unseen reply, so this read advances the watermark and
    // commits the record the replay below must reject once it is forged.
    await ledger.readThread({ requestId: requestId('read'), workspaceId: alpha, taskRef: started.task.taskRef, actor: agentTeamHumanActor() })
    const records = [...test.facility.get('agent_team')!.table('operations').entries()].map(([id, operation]) => {
      const typed = operation as AgentTeamOperation
      if (typed.kind !== 'team/thread-read' || isThreadReadSnapshot(typed.data)) return [id, typed] as [string, unknown]
      // Watermark and the Attention row that carries it are forged together, so
      // no consistency check inside the record can catch this: only the
      // independent derivation from the record's own prior projection can.
      const forgedWatermark = updated.thread.revision + 100
      const attention = { ...typed.data.inbox.attention.set[0]!, readThroughSequence: forgedWatermark }
      return [id, { ...typed, data: { ...typed.data, readThroughSequence: forgedWatermark,
        inbox: { ...typed.data.inbox, attention: { ...typed.data.inbox.attention, set: [attention] } } } }] as [string, unknown]
    })
    await expect(harness(storedPool(records))).rejects.toThrow(/invalid Thread read receipt/)
  })

  it('rejects a pre-receipt Thread read snapshot with a forged watermark during replay', async () => {
    const test = await harness()
    const channel = await test.ctx.agentTeam.createChannel({ requestId: requestId('channel'), workspaceId: alpha, name: 'engineering', description: 'Engineering work' })
    const started = withTask(committed(await test.ctx.agentTeam.sendMessage({ asTask: true, requestId: requestId('start'), workspaceId: alpha,
      channelRef: channel.channel.channelRef, body: 'Task' })))
    const updated = committed(await test.ctx.agentTeam.reply({ requestId: requestId('update'), workspaceId: alpha,
      taskRef: started.task.taskRef, body: 'Unread update', baseRevision: started.thread.revision }))
    const ledger = replayLedger(test)
    const { actor } = await addLedgerMember(ledger, channel.channel.channelRef)
    await ledger.reply({ requestId: requestId('agent-update'), workspaceId: alpha, taskRef: started.task.taskRef,
      body: 'Unread agent update', baseRevision: updated.thread.revision, actor })
    const read = (await ledger.readThread({ requestId: requestId('read'), workspaceId: alpha, taskRef: started.task.taskRef, actor: agentTeamHumanActor() })).value
    const records = [...test.facility.get('agent_team')!.table('operations').entries()].map(([id, operation]) => {
      const typed = operation as AgentTeamOperation
      if (typed.kind !== 'team/thread-read' || isThreadReadSnapshot(typed.data)) return [id, typed] as [string, unknown]
      // The legacy form still loads and still gets the full derivation, so the
      // same forgery must be caught there — a snapshot is not a trusted record
      // just because it is old.
      const data = snapshotReadData(typed.data, read)
      const forgedWatermark = updated.thread.revision + 100
      return [id, { ...typed, data: { ...data, readThroughSequence: forgedWatermark,
        attention: { ...data.attention!, readThroughSequence: forgedWatermark },
        inbox: { ...data.inbox, attention: { ...data.inbox.attention, set: [{ ...data.attention!, readThroughSequence: forgedWatermark }] } } } }] as [string, unknown]
    })
    await expect(harness(storedPool(records))).rejects.toThrow(/invalid Thread read projection/)
  })

  it('rejects forged member cleanup snapshots during replay', async () => {
    const test = await harness()
    const channel = await test.ctx.agentTeam.createChannel({ requestId: requestId('channel'), workspaceId: alpha, name: 'engineering', description: 'Engineering work' })
    const member = await test.ctx.agentTeam.addMember({ requestId: requestId('member'), workspaceId: alpha, handle: 'reviewer', description: 'Reviews changes', presetId: 'team-member', channelRefs: [channel.channel.channelRef] })
    const started = withTask(committed(await test.ctx.agentTeam.sendMessage({ asTask: true, requestId: requestId('start'), workspaceId: alpha, channelRef: channel.channel.channelRef, body: 'Task' })))
    await test.ctx.agentTeam.removeChannelMember({ requestId: requestId('remove'), workspaceId: alpha, channelRef: channel.channel.channelRef, memberId: member.status.member.memberId })
    const records = [...test.facility.get('agent_team')!.table('operations').entries()].map(([id, operation]) => {
      const typed = operation as AgentTeamOperation
      if (typed.kind !== 'team/channel-member-removed') return [id, typed] as [string, unknown]
      return [id, { ...typed, data: { ...typed.data, tasks: [started.task] } }] as [string, unknown]
    })
    await expect(harness(storedPool(records))).rejects.toThrow(/invalid released Claim Task or Thread projection/)
  })

  it('rejects a forged direct marker that does not match its Message during replay', async () => {
    const test = await harness()
    const channel = await test.ctx.agentTeam.createChannel({ requestId: requestId('channel'), workspaceId: alpha, name: 'engineering', description: 'Engineering work' })
    const started = withTask(committed(await test.ctx.agentTeam.sendMessage({ asTask: true, requestId: requestId('start'), workspaceId: alpha, channelRef: channel.channel.channelRef, body: 'Task' })))
    const ledger = replayLedger(test)
    const { actor } = await addLedgerMember(ledger, channel.channel.channelRef)
    const followed = await ledger.changeAttention({ requestId: requestId('follow'), workspaceId: alpha, taskRef: started.task.taskRef, action: 'follow', actor })
    committed((await ledger.reply({ requestId: requestId('mention'), workspaceId: alpha, taskRef: started.task.taskRef, body: 'Check this', baseRevision: followed.value.thread.revision, recipients: [actor.memberId], actor: agentTeamHumanActor() })).value)
    const records = [...test.facility.get('agent_team')!.table('operations').entries()].map(([id, operation]) => {
      const typed = operation as AgentTeamOperation
      if (typed.kind !== 'team/thread-replied') return [id, typed] as [string, unknown]
      const marker = typed.data.inbox.directMarkers.added[0]!
      return [id, { ...typed, data: { ...typed.data, inbox: { ...typed.data.inbox, directMarkers: {
        ...typed.data.inbox.directMarkers, added: [{ ...marker, sequence: marker.sequence + 1 }],
      } } } }] as [string, unknown]
    })
    await expect(harness(storedPool(records))).rejects.toThrow(/invalid direct marker addition/)
  })

  it('rejects a direct marker that resolves only against a later record during replay', async () => {
    const test = await harness()
    const channel = await test.ctx.agentTeam.createChannel({ requestId: requestId('channel'), workspaceId: alpha, name: 'engineering', description: 'Engineering work' })
    const started = withTask(committed(await test.ctx.agentTeam.sendMessage({ asTask: true, requestId: requestId('start'), workspaceId: alpha, channelRef: channel.channel.channelRef, body: 'Task' })))
    const ledger = replayLedger(test)
    const { actor } = await addLedgerMember(ledger, channel.channel.channelRef)
    const followed = await ledger.changeAttention({ requestId: requestId('follow'), workspaceId: alpha, taskRef: started.task.taskRef, action: 'follow', actor })
    const mentioned = committed((await ledger.reply({ requestId: requestId('mention'), workspaceId: alpha, taskRef: started.task.taskRef, body: 'Check this', baseRevision: followed.value.thread.revision, recipients: [actor.memberId], actor: agentTeamHumanActor() })).value)
    const later = committed((await ledger.reply({ requestId: requestId('later'), workspaceId: alpha, taskRef: started.task.taskRef, body: 'Later update', baseRevision: mentioned.thread.revision, actor: agentTeamHumanActor() })).value)
    // The marker is rewritten to a Message that is real, in the same Thread, with
    // the sequence it carries — everything a linear scan of the ledger's whole
    // Message set would accept. Only resolution against the state replayed up to
    // this record rejects it, which is what the marker lookup must stay bound to.
    const records = [...test.facility.get('agent_team')!.table('operations').entries()].map(([id, operation]) => {
      const typed = operation as AgentTeamOperation
      if (typed.kind !== 'team/thread-replied') return [id, typed] as [string, unknown]
      const marker = typed.data.inbox.directMarkers.added[0]
      if (marker === undefined) return [id, typed] as [string, unknown]
      return [id, { ...typed, data: { ...typed.data, inbox: { ...typed.data.inbox, directMarkers: {
        ...typed.data.inbox.directMarkers, added: [{ ...marker, messageRef: later.message.messageRef, sequence: later.message.sequence }],
      } } } }] as [string, unknown]
    })
    await expect(harness(storedPool(records))).rejects.toThrow(/invalid direct marker addition/)
  })

  // The only case that boots two SQLite-backed Hosts over one file, so it pays
  // cold start, a full replay and a validate twice. Windows runners vary from
  // 465ms to over 5s on identical code, so it needs headroom over the default.
  it('replays an Agent Attention read watermark from SQLite across a Host restart', async () => {
    const root = await mkdtemp(join(tmpdir(), 'agent-team-sqlite-'))
    cleanups.push(() => rm(root, { recursive: true, force: true }))
    const path = join(root, 'team.sqlite')
    const first = await sqliteHarness(path)
    const channel = await first.ctx.agentTeam.createChannel({ requestId: requestId('channel'), workspaceId: alpha, name: 'engineering', description: 'Engineering work' })
    const started = withTask(committed(await first.ctx.agentTeam.sendMessage({ asTask: true, requestId: requestId('start'), workspaceId: alpha, channelRef: channel.channel.channelRef, body: 'Persistent task' })))
    const ledger = replayLedger(first)
    const { actor } = await addLedgerMember(ledger, channel.channel.channelRef)
    await ledger.changeAttention({ requestId: requestId('follow'), workspaceId: alpha, taskRef: started.task.taskRef, action: 'follow', actor })
    const update = committed((await ledger.reply({ requestId: requestId('update'), workspaceId: alpha, taskRef: started.task.taskRef,
      body: 'Persistent update', baseRevision: started.thread.revision, actor: agentTeamHumanActor() })).value)
    const read = (await ledger.readThread({ requestId: requestId('read'), workspaceId: alpha, taskRef: started.task.taskRef, actor })).value
    expect(read.readThroughSequence).toBe(update.thread.revision)
    await first.fiber.dispose(); await first.facility.closeAll()
    const second = await sqliteHarness(path)
    const replay = replayLedger(second)
    expect(replay.inbox(actor, { workspaceId: alpha })).toEqual({ humanMemberId: AGENT_TEAM_HUMAN_MEMBER_ID, items: [], recent: [], totalUnreadCount: 0, totalDirectCount: 0 })
    expect(second.ctx.agentTeam.view({ workspaceId: alpha, threadRef: started.thread.threadRef }).items.map(item => item.message.body)).toEqual(['Persistent task', 'Persistent update'])
    expect(replay.attentionStatus(actor, { workspaceId: alpha, taskRef: started.task.taskRef }).attention).toMatchObject({ readThroughSequence: update.thread.revision })
    replay.validate()
    second.ctx.agentTeam.validateLedger()
  }, 30_000)

  it('normalizes bare pre-occurredAt messages with the wrapping operation instant during replay', async () => {
    const test = await harness()
    const channel = await test.ctx.agentTeam.createChannel({ requestId: requestId('channel'), workspaceId: alpha, name: 'engineering', description: 'Engineering work' })
    const started = withTask(committed(await test.ctx.agentTeam.sendMessage({ asTask: true, requestId: requestId('start'), workspaceId: alpha, channelRef: channel.channel.channelRef, body: 'Legacy' })))
    const ledger = replayLedger(test)
    const read = (await ledger.readThread({ requestId: requestId('read'), workspaceId: alpha, taskRef: started.task.taskRef, actor: agentTeamHumanActor() })).value
    const records = [...test.facility.get('agent_team')!.table('operations').entries()].map(([id, operation]) => {
      const typed = operation as AgentTeamOperation
      if (typed.kind === 'team/message-sent') {
        const { occurredAt: _dropped, ...message } = typed.data.message
        return [id, { ...typed, data: { ...typed.data, message } }] as [string, unknown]
      }
      if (typed.kind === 'team/thread-read' && !isThreadReadSnapshot(typed.data)) {
        // Rewrite the committed receipt as the snapshot a pre-B2 ledger holds,
        // then strip every message instant only the load path can restore.
        const data = snapshotReadData(typed.data, read)
        const { occurredAt: _anchorDropped, ...anchor } = data.anchor
        const facts = data.facts.map(fact => fact.fact.kind === 'message'
          ? (() => {
            const { occurredAt: _factDropped, ...message } = fact.fact.message
            return { ...fact, fact: { kind: 'message' as const, sequence: fact.fact.sequence, message } }
          })()
          : fact)
        return [id, { ...typed, data: { ...data, anchor, facts } }] as [string, unknown]
      }
      return [id, typed] as [string, unknown]
    })
    const storedMessage = records.map(([, operation]) => operation as AgentTeamOperation)
      .find(operation => operation.kind === 'team/message-sent')!
    const revived = await harness(storedPool(records))
    const view = revived.ctx.agentTeam.view({ workspaceId: alpha, threadRef: started.thread.threadRef })
    expect(view.items.map(item => item.message.body)).toEqual(['Legacy'])
    expect(view.items[0]!.message.occurredAt).toBe(storedMessage.occurredAt)
    expect(() => replayLedger(revived).validate()).not.toThrow()
  })

  it('normalizes bare pre-occurredAt Activity facts with their committing operation instant during replay', async () => {
    const test = await harness()
    const channel = await test.ctx.agentTeam.createChannel({ requestId: requestId('channel'), workspaceId: alpha, name: 'engineering', description: 'Engineering work' })
    const started = withTask(committed(await test.ctx.agentTeam.sendMessage({ asTask: true, requestId: requestId('start'), workspaceId: alpha, channelRef: channel.channel.channelRef, body: 'Legacy task' })))
    const ledger = replayLedger(test)
    const { member, actor } = await addLedgerMember(ledger, channel.channel.channelRef)
    const claimed = committed((await ledger.changeClaim({ requestId: requestId('claim'), workspaceId: alpha, taskRef: started.task.taskRef,
      action: 'claim', direction: 'review', baseRevision: started.thread.revision, actor })).value)
    const memberReadId = requestId('member-read-claim')
    const humanReadId = requestId('human-read-claim')
    const memberRead = (await ledger.readThread({ requestId: memberReadId, workspaceId: alpha, taskRef: started.task.taskRef, actor })).value
    const humanRead = (await ledger.readThread({ requestId: humanReadId, workspaceId: alpha, taskRef: started.task.taskRef, actor: agentTeamHumanActor() })).value
    // Each read answers with the picture of its own moment, so a stored snapshot
    // can only be rebuilt from the picture of the read that wrote it.
    const pictures = new Map<AgentTeamRequestId, Omit<AgentTeamThreadReadResult, 'receipt'>>([
      [memberReadId, memberRead],
      [humanReadId, humanRead],
    ])
    const accepted = committed((await ledger.changeTask({ requestId: requestId('accept'), workspaceId: alpha, taskRef: started.task.taskRef,
      action: 'accept', baseRevision: claimed.thread.revision, actor: agentTeamHumanActor() })).value)
    const records = [...test.facility.get('agent_team')!.table('operations').entries()].map(([id, operation]) => {
      const typed = operation as AgentTeamOperation
      if (typed.kind === 'team/thread-read' && !isThreadReadSnapshot(typed.data)) {
        // Rewrite the committed receipt as the snapshot a pre-B2 ledger holds,
        // then strip every fact instant only the load path can restore.
        const data = snapshotReadData(typed.data, pictures.get(typed.requestId)!)
        const facts = data.facts.map(fact => {
          if (fact.fact.kind === 'message') {
            const { occurredAt: _factDropped, ...message } = fact.fact.message
            return { ...fact, fact: { kind: 'message' as const, sequence: fact.fact.sequence, message, mentions: fact.fact.mentions } }
          }
          const { occurredAt: _envelopeDropped, ...activityFact } = fact.fact
          return { ...fact, fact: { kind: 'activity' as const, sequence: activityFact.sequence, activity: activityFact.activity } }
        })
        return [id, { ...typed, data: { ...data, facts } }] as [string, unknown]
      }
      return [id, typed] as [string, unknown]
    })
    const revived = await harness(storedPool(records))
    const replayed = replayLedger(revived)
    expect(() => replayed.validate()).not.toThrow()
    const read = (await replayed.readThread({ requestId: requestId('revived-read'), workspaceId: alpha, taskRef: started.task.taskRef, actor })).value
    expect(read.facts.filter(fact => fact.unread).map(fact => fact.fact.kind === 'activity' ? fact.fact.activity.kind : 'message')).toEqual(['accept'])
    expect(read.facts.find(fact => fact.fact.kind === 'activity' && fact.unread)!.fact.occurredAt).toBe(accepted.receipt.occurredAt)
    expect(read.attention).toMatchObject({ memberId: member.memberId, readThroughSequence: read.readThroughSequence })
  })

  it('fails loud on malformed durable records and an invariant catches projection divergence', async () => {
    await expect(harness(storedPool([['operation:bad', { sequence: 'one' }]]))).rejects.toThrow(/does not match its schema/)
    const test = await harness()
    await test.ctx.plugin(agentTeamInvariant)
    const domain = test.facility.get('agent_team')!
    const table = domain.table('operations')
    const [id, operation] = [...table.entries()][0]!
    await table.put(id, { ...(operation as AgentTeamOperation), sequence: 2 })
    const receipt = { operationId: id as AgentTeamOperationId, requestId: AGENT_TEAM_INITIALIZE_REQUEST_ID, sequence: 2, occurredAt: (operation as AgentTeamOperation).occurredAt }
    // The commit path records and schedules; the replay runs after the I/O
    // turn, so the divergence surfaces as the latched failure the next commit
    // raises on a caller-owned frame.
    const logError = vi.spyOn(test.ctx.logger, 'error').mockImplementation(() => {})
    test.ctx.emit('agent-team/committed', { receipt })
    await new Promise(resolve => setImmediate(resolve))
    expect(logError).toHaveBeenCalledWith(expect.stringContaining('diverged'))
    try {
      test.ctx.emit('agent-team/committed', { receipt })
      expect.unreachable('the latched divergence must raise on the caller frame')
    } catch (raised) {
      expect(emitRaisedMessages(raised)).toMatch(/invariant violated/)
    }
    logError.mockRestore()
  })

  it('keeps the commit-path replay off the commit call and coalesces a burst', async () => {
    const test = await harness()
    await test.ctx.plugin(agentTeamInvariant)
    const validate = vi.spyOn(test.ctx.agentTeam, 'validateLedger')
    validate.mockClear()
    const [id, operation] = [...test.facility.get('agent_team')!.table('operations').entries()][0]!
    const receipt = { operationId: id as AgentTeamOperationId, requestId: AGENT_TEAM_INITIALIZE_REQUEST_ID, sequence: 1, occurredAt: (operation as AgentTeamOperation).occurredAt }
    test.ctx.emit('agent-team/committed', { receipt })
    test.ctx.emit('agent-team/committed', { receipt })
    expect(validate).not.toHaveBeenCalled()
    await new Promise(resolve => setImmediate(resolve))
    expect(validate).toHaveBeenCalledTimes(1)
    validate.mockRestore()
  })

  it('adopts the boot record-level replay at the invariant mount', async () => {
    // An existing profile boots by replaying its records; initialize() commits
    // only on a fresh one, so seed the storage to reach the case that matters.
    const seeded = await harness()
    const channel = await seeded.ctx.agentTeam.createChannel({ requestId: requestId('channel'), workspaceId: alpha, name: 'engineering', description: 'Engineering work' })
    await seeded.ctx.agentTeam.sendMessage({ requestId: requestId('start'), workspaceId: alpha, channelRef: channel.channel.channelRef, body: 'Task' })
    const records = [...seeded.facility.get('agent_team')!.table('operations').entries()]
    const test = await harness(storedPool(records as Array<[string, unknown]>))
    const entries = vi.spyOn(test.facility.get('agent_team')!.table('operations'), 'entries')
    await test.ctx.plugin(agentTeamInvariant)
    // The constructor already re-derived every durable record against its own
    // scratch projection; the mount must not read and re-derive it again.
    expect(entries).not.toHaveBeenCalled()
    entries.mockRestore()
  })

  it('replays the durable records at the mount once a commit landed after boot', async () => {
    const seeded = await harness()
    const records = [...seeded.facility.get('agent_team')!.table('operations').entries()]
    const test = await harness(storedPool(records as Array<[string, unknown]>))
    await test.ctx.agentTeam.createChannel({ requestId: requestId('channel'), workspaceId: alpha, name: 'engineering', description: 'Engineering work' })
    const entries = vi.spyOn(test.facility.get('agent_team')!.table('operations'), 'entries')
    await test.ctx.plugin(agentTeamInvariant)
    // A commit invalidates the boot conclusion, so the mount reads the table again.
    expect(entries).toHaveBeenCalledTimes(1)
    entries.mockRestore()
  })

  it('fails closed at the mount when a commit excludes adoption and the records are invalid', async () => {
    const test = await harness()
    await test.ctx.agentTeam.createChannel({ requestId: requestId('channel'), workspaceId: alpha, name: 'engineering', description: 'Engineering work' })
    const table = test.facility.get('agent_team')!.table('operations')
    const [id, operation] = [...table.entries()].at(-1)!
    await table.put(id, { ...(operation as AgentTeamOperation), sequence: 9 })
    expect(() => test.ctx.agentTeam.validateLedgerAtMount()).toThrow(/expected sequence 2, found 9/)
  })

  it('keeps the mount adoption one-shot and every later validation a full replay', async () => {
    const seeded = await harness()
    const records = [...seeded.facility.get('agent_team')!.table('operations').entries()]
    const test = await harness(storedPool(records as Array<[string, unknown]>))
    await test.ctx.plugin(agentTeamInvariant)
    const table = test.facility.get('agent_team')!.table('operations')
    const [id, operation] = [...table.entries()][0]!
    await table.put(id, { ...(operation as AgentTeamOperation), sequence: 2 })
    const entries = vi.spyOn(table, 'entries')
    // The adopted conclusion is spent: the next mount check has no boot replay
    // left to reuse, so it replays the durable records and reports the
    // divergence it finds there.
    expect(() => test.ctx.agentTeam.validateLedgerAtMount()).toThrow(/expected sequence 1, found 2/)
    expect(entries).toHaveBeenCalledTimes(1)
    entries.mockRestore()
  })

  it('releases the deferred failure once a replay comes back clean', async () => {
    const settle = (): Promise<void> => new Promise(resolve => setImmediate(resolve))
    const test = await harness()
    await test.ctx.plugin(agentTeamInvariant)
    const table = test.facility.get('agent_team')!.table('operations')
    const [id, operation] = [...table.entries()][0]!
    const receipt = { operationId: id as AgentTeamOperationId, requestId: AGENT_TEAM_INITIALIZE_REQUEST_ID, sequence: 2, occurredAt: (operation as AgentTeamOperation).occurredAt }
    await table.put(id, { ...(operation as AgentTeamOperation), sequence: 2 })
    test.ctx.emit('agent-team/committed', { receipt })
    await settle()
    try {
      test.ctx.emit('agent-team/committed', { receipt })
      expect.unreachable('the latched divergence must raise on the caller frame')
    } catch (raised) {
      expect(emitRaisedMessages(raised)).toMatch(/invariant violated/)
    }
    await table.put(id, operation)
    // Whatever the commit above did, the next replay reads the repaired ledger.
    try { test.ctx.emit('agent-team/committed', { receipt }) } catch { /* still latched */ }
    await settle()
    expect(() => test.ctx.emit('agent-team/committed', { receipt })).not.toThrow()
  })

  it('rejects cross-Workspace refs and preserves durability before projection mutation', async () => {
    const pool = new MemoryMediaPool()
    const test = await harness(pool, [alpha, beta])
    pool.failNextWrites = 1
    await expect(test.ctx.agentTeam.createChannel({ requestId: requestId('failed'), workspaceId: alpha, name: 'engineering', description: 'Engineering work' })).rejects.toThrow(/injected write failure/)
    expect(test.ctx.agentTeam.status()).toMatchObject({ channelCount: 0, sequence: 1 })
    const channel = await test.ctx.agentTeam.createChannel({ requestId: requestId('channel'), workspaceId: alpha, name: 'engineering', description: 'Engineering work' })
    expect(() => test.ctx.agentTeam.view({ workspaceId: beta, channelRef: channel.channel.channelRef })).toThrow(/does not belong to Workspace/)
  })

  it('explains a missing branded prefix when a Task ref lookup fails', async () => {
    const test = await harness()
    const channel = await test.ctx.agentTeam.createChannel({ requestId: requestId('channel'), workspaceId: alpha, name: 'engineering', description: 'Engineering work' })
    const started = withTask(committed(await test.ctx.agentTeam.sendMessage({ asTask: true, requestId: requestId('start'), workspaceId: alpha, channelRef: channel.channel.channelRef, body: 'Task' })))
    const bare = started.task.taskRef.replace(/^task:/, '') as AgentTeamTaskRef
    await expect(test.ctx.agentTeam.readThread({ requestId: requestId('read'), workspaceId: alpha, taskRef: bare })).rejects.toThrow(/unknown Task ref '.+' A Task ref must start with 'task:'/)
    await expect(test.ctx.agentTeam.threadHistory({ workspaceId: alpha, taskRef: bare })).rejects.toThrow(/must start with 'task:'/)
    expect(() => test.ctx.agentTeam.view({ workspaceId: alpha, channelRef: 'engineering' as never })).toThrow(/unknown Channel ref 'engineering' A Channel ref must start with 'channel:'/)
    const ledger = replayLedger(test)
    const { actor } = await addLedgerMember(ledger, channel.channel.channelRef)
    const claimed = committed((await ledger.changeClaim({ requestId: requestId('claim'), workspaceId: alpha,
      taskRef: started.task.taskRef, action: 'claim', direction: 'review', baseRevision: started.thread.revision, actor })).value)
    await expect(ledger.changeClaim({ requestId: requestId('done'), workspaceId: alpha, taskRef: started.task.taskRef,
      action: 'done', baseRevision: claimed.thread.revision, claimRef: 'abc' as never, actor })).rejects.toThrow(/unknown Claim ref 'abc' A Claim ref must start with 'claim:'/)
    await expect(test.ctx.agentTeam.readThread({ requestId: requestId('read'), workspaceId: alpha, taskRef: started.task.taskRef })).resolves.toBeDefined()
  })

  it('resolves unambiguous UUID-prefix refs across ledger entry points', async () => {
    const test = await harness()
    const channel = await test.ctx.agentTeam.createChannel({ requestId: requestId('channel'), workspaceId: alpha, name: 'engineering', description: 'Engineering work' })
    const started = withTask(committed(await test.ctx.agentTeam.sendMessage({ asTask: true, requestId: requestId('start'), workspaceId: alpha, channelRef: channel.channel.channelRef, body: 'Task' })))
    const taskRef = started.task.taskRef
    const threadRef = started.thread.threadRef
    // Plain 6-hex prefix, a hyphenated truncated form, and the full ref all resolve.
    const taskPrefix = `${taskRef.slice(0, 'task:'.length + 6)}` as never
    const hyphenated = `${taskRef.slice(0, taskRef.indexOf('-') + 7)}` as never
    const threadPrefix = `${threadRef.slice(0, threadRef.indexOf('-') + 7)}` as never
    await expect(test.ctx.agentTeam.readThread({ requestId: requestId('read-prefix'), workspaceId: alpha, taskRef: taskPrefix })).resolves.toBeDefined()
    await expect(test.ctx.agentTeam.threadHistory({ workspaceId: alpha, taskRef: taskPrefix })).resolves.toBeDefined()
    await expect(test.ctx.agentTeam.readThread({ requestId: requestId('read-hyphen'), workspaceId: alpha, taskRef: hyphenated })).resolves.toBeDefined()
    await expect(test.ctx.agentTeam.readThread({ requestId: requestId('read-thread'), workspaceId: alpha, threadRef: threadPrefix })).resolves.toBeDefined()
    const ledger = replayLedger(test)
    const { actor } = await addLedgerMember(ledger, channel.channel.channelRef)
    const claimed = committed((await ledger.changeClaim({ requestId: requestId('claim-prefix'), workspaceId: alpha,
      taskRef: taskPrefix, action: 'claim', direction: 'review', baseRevision: started.thread.revision, actor })).value)
    await expect(ledger.changeClaim({ requestId: requestId('done-prefix'), workspaceId: alpha, taskRef: taskPrefix,
      action: 'done', baseRevision: claimed.thread.revision, claimRef: `${claimed.claim.claimRef.slice(0, 'claim:'.length + 10)}` as never, actor })).resolves.toBeDefined()
  })

  it('rejects refs that are too short, unknown, or from another Workspace', async () => {
    const test = await harness(undefined, [alpha, beta])
    const channel = await test.ctx.agentTeam.createChannel({ requestId: requestId('channel'), workspaceId: alpha, name: 'engineering', description: 'Engineering work' })
    const started = withTask(committed(await test.ctx.agentTeam.sendMessage({ asTask: true, requestId: requestId('start'), workspaceId: alpha, channelRef: channel.channel.channelRef, body: 'Task' })))
    const taskRef = started.task.taskRef
    const shortPrefix = `${taskRef.slice(0, 'task:'.length + 5)}` as never
    await expect(test.ctx.agentTeam.readThread({ requestId: requestId('read-short'), workspaceId: alpha, taskRef: shortPrefix }))
      .rejects.toThrow(/unknown Task ref '.+' A Task ref needs at least 6 hex characters/)
    await expect(test.ctx.agentTeam.readThread({ requestId: requestId('read-miss'), workspaceId: alpha, taskRef: 'task:deadbe' as never }))
      .rejects.toThrow(/No Task matches this UUID prefix/)
    await expect(test.ctx.agentTeam.readThread({ requestId: requestId('read-beta'), workspaceId: beta, taskRef: `${taskRef.slice(0, 'task:'.length + 6)}` as never }))
      .rejects.toThrow(/does not belong to Workspace/)
  })

  it('reports ambiguous abbreviated refs with candidate full refs', async () => {
    const test = await harness()
    const channel = await test.ctx.agentTeam.createChannel({ requestId: requestId('channel'), workspaceId: alpha, name: 'engineering', description: 'Engineering work' })
    let refs = 0
    const ledger = new AgentTeamLedger(test.facility.get('agent_team')!.table('operations') as unknown as KvTable<AgentTeamOperationId, AgentTeamOperation>, {
      ref: kind => `${kind}:aaaaaa${String(refs++).padStart(2, '0')}-0000-0000-0000-000000000000` as never,
    })
    const { actor } = await addLedgerMember(ledger, channel.channel.channelRef)
    await ledger.sendMessage({ requestId: requestId('first'), workspaceId: alpha, channelRef: channel.channel.channelRef, body: 'First', actor })
    await ledger.sendMessage({ requestId: requestId('second'), workspaceId: alpha, channelRef: channel.channel.channelRef, body: 'Second', actor })
    await expect(ledger.readThread({ requestId: requestId('amb'), workspaceId: alpha, taskRef: 'task:aaaaaa' as never, actor }))
      .rejects.toThrow(/ambiguous Task ref 'task:aaaaaa' matches 'task:aaaaaa\d\d-0000-0000-0000-000000000000', 'task:aaaaaa\d\d-0000-0000-0000-000000000000'; reuse a longer prefix or the full ref exactly as returned by Team tools/)
    await expect(ledger.readThread({ requestId: requestId('amb-thread'), workspaceId: alpha, threadRef: 'thread:aaaaaa' as never, actor }))
      .rejects.toThrow(/ambiguous Thread ref 'thread:aaaaaa' matches/)
  })

  it('keeps archived Channel Task and Thread refs unreachable under abbreviation', async () => {
    const test = await harness()
    const channel = await test.ctx.agentTeam.createChannel({ requestId: requestId('channel'), workspaceId: alpha, name: 'engineering', description: 'Engineering work' })
    const started = withTask(committed(await test.ctx.agentTeam.sendMessage({ asTask: true, requestId: requestId('start'), workspaceId: alpha, channelRef: channel.channel.channelRef, body: 'Task' })))
    const ledger = replayLedger(test)
    await ledger.archiveChannel({ requestId: requestId('ch-arch'), workspaceId: alpha, channelRef: channel.channel.channelRef, actor: agentTeamHumanActor() })
    const taskPrefix = `${started.task.taskRef.slice(0, 'task:'.length + 6)}` as never
    const threadPrefix = `${started.thread.threadRef.slice(0, 'thread:'.length + 6)}` as never
    await expect(ledger.readThread({ requestId: requestId('read-task'), workspaceId: alpha, taskRef: taskPrefix, actor: agentTeamHumanActor() })).rejects.toThrow(/archived/)
    await expect(ledger.readThread({ requestId: requestId('read-thread'), workspaceId: alpha, threadRef: threadPrefix, actor: agentTeamHumanActor() })).rejects.toThrow(/archived/)
    expect(ledger.resolveTaskRefs(alpha, [taskPrefix])).toEqual([])
  })

  it('creates a taskless Thread, keeps Inbox visible, and promotes with a Task activity', async () => {
    const test = await harness()
    const channel = await test.ctx.agentTeam.createChannel({ requestId: requestId('channel'), workspaceId: alpha, name: 'engineering', description: 'Engineering work' })
    const ledger = replayLedger(test)
    const { actor } = await addLedgerMember(ledger, channel.channel.channelRef)
    const sent = committed((await ledger.sendMessage({
      requestId: requestId('chat'), workspaceId: alpha, channelRef: channel.channel.channelRef,
      body: 'plain conversation', asTask: false, actor: agentTeamHumanActor(), recipients: [actor.memberId],
    })).value)
    expect(sent.task).toBeUndefined()
    expect(sent.thread.taskRef).toBeUndefined()
    expect(sent.message.taskRef).toBeUndefined()
    expect(sent.message.topLevel).toBe(true)
    const inbox = ledger.inbox(actor, { workspaceId: alpha })
    expect(inbox.totalDirectCount).toBe(1)
    expect(inbox.items[0]!.task).toBeUndefined()
    expect(inbox.items[0]!.thread.threadRef).toBe(sent.thread.threadRef)
    await expect(ledger.changeClaim({ requestId: requestId('claim'), workspaceId: alpha, taskRef: 'task:missing' as AgentTeamTaskRef,
      action: 'claim', direction: 'work', baseRevision: sent.thread.revision, actor })).rejects.toThrow(/unknown Task/)
    const later = withTask(committed((await ledger.sendMessage({ asTask: true, requestId: requestId('later-task'),
      workspaceId: alpha, channelRef: channel.channel.channelRef, body: 'later Task', actor: agentTeamHumanActor() })).value))
    const promoted = committed((await ledger.promoteThread({
      requestId: requestId('promote'), workspaceId: alpha, threadRef: sent.thread.threadRef,
      baseRevision: sent.thread.revision, actor: agentTeamHumanActor(),
    })).value)
    expect(promoted.task.status).toBe('todo')
    expect(promoted.thread.taskRef).toBe(promoted.task.taskRef)
    expect(promoted.activity).toMatchObject({ kind: 'promote', taskRef: promoted.task.taskRef, threadRef: sent.thread.threadRef, actor: AGENT_TEAM_HUMAN_MEMBER_ID })
    const after = ledger.inbox(actor, { workspaceId: alpha })
    expect(after.items[0]!.task?.taskRef).toBe(promoted.task.taskRef)
    const notificationFacts = ledger.notificationFacts(actor.memberId, { workspaceId: alpha })
    const promotedNotification = notificationFacts.find(entry => entry.item.thread.threadRef === sent.thread.threadRef)
    expect(promotedNotification?.facts.some(entry => entry.fact.kind === 'activity' && entry.fact.activity.kind === 'promote')).toBe(true)
    const history = ledger.threadHistory(actor, { workspaceId: alpha, threadRef: sent.thread.threadRef })
    expect(history.anchor.messageRef).toBe(sent.message.messageRef)
    expect(history.facts.map(fact => fact.kind === 'message' ? fact.message.body : fact.activity.kind)).toEqual([
      'plain conversation', 'promote',
    ])
    const view = ledger.view({ workspaceId: alpha, channelRef: channel.channel.channelRef, topLevelOnly: true, includeActivities: false })
    const promotedItem = view.items.find(item => item.thread.threadRef === sent.thread.threadRef)
    expect(promotedItem?.message.taskRef).toBeUndefined()
    expect(promotedItem?.task?.taskRef).toBe(promoted.task.taskRef)
    expect(promotedItem?.taskNumber).toBe(2)
    expect(view.taskNumbers).toEqual(expect.arrayContaining([
      expect.objectContaining({ taskRef: later.task.taskRef, taskNumber: 1 }),
      expect.objectContaining({ taskRef: promoted.task.taskRef, taskNumber: 2 }),
    ]))
    expect(ledger.affectedMembersOf(replayLedger(test).getOperation(promoted.receipt.operationId)!)).toEqual(expect.arrayContaining([actor.memberId]))
    expect(() => replayLedger(test).validate()).not.toThrow()
  })
})

describe('AgentTeam Member archival ledger', () => {
  it('archives a Member: claims release, attention clears, view hides, removal still available', async () => {
    const test = await harness()
    const channel = await test.ctx.agentTeam.createChannel({ requestId: requestId('archive-channel'), workspaceId: alpha, name: 'engineering', description: 'Engineering work' })
    const started = withTask(committed(await test.ctx.agentTeam.sendMessage({ asTask: true, requestId: requestId('archive-start'), workspaceId: alpha, channelRef: channel.channel.channelRef, body: 'Task' })))
    const ledger = replayLedger(test)
    const { member, actor } = await addLedgerMember(ledger, channel.channel.channelRef)
    committed((await ledger.changeClaim({ requestId: requestId('archive-claim'), workspaceId: alpha, taskRef: started.task.taskRef,
      action: 'claim', direction: 'review', baseRevision: started.thread.revision, actor })).value)
    expect(ledger.view({ workspaceId: alpha }).members).toEqual([expect.objectContaining({ memberId: member.memberId })])
    expect(ledger.view({ workspaceId: alpha }).tasks[0]).toMatchObject({ status: 'in_progress' })
    const archived = (await ledger.archiveMember({ requestId: requestId('archive'), memberId: member.memberId, actor: agentTeamHumanActor() })).value
    expect(archived.member.state).toBe('archived')
    expect(archived.member.sessionId).toBe(member.sessionId)
    expect(archived.releasedClaims).toEqual([expect.objectContaining({ claimRef: expect.any(String), owner: member.memberId, state: 'released' })])
    expect(archived.removedAttention).toEqual([expect.objectContaining({ memberId: member.memberId, threadRef: started.thread.threadRef })])

    // Hidden from the view members projection; the released claim drops the
    // Task back to todo; the archived Member's attention and markers are gone.
    expect(ledger.view({ workspaceId: alpha }).members).toEqual([])
    expect(ledger.view({ workspaceId: alpha }).tasks[0]).toMatchObject({ status: 'todo' })
    const activity = ledger.view({ workspaceId: alpha }).activities.find(fact => fact.kind === 'claims_released')
    expect(activity).toMatchObject({ kind: 'claims_released', actor: member.memberId })

    // Guards: double archive, suspend/resume, edit, mention, and DM all reject.
    await expect(ledger.archiveMember({ requestId: requestId('archive-again'), memberId: member.memberId, actor: agentTeamHumanActor() })).rejects.toThrow(/already archived/)
    await expect(ledger.suspendMember({ requestId: requestId('archive-suspend'), memberId: member.memberId, actor: agentTeamHumanActor() })).rejects.toThrow(/already archived/)
    await expect(ledger.resumeMember({ requestId: requestId('archive-resume'), memberId: member.memberId, actor: agentTeamHumanActor() })).rejects.toThrow(/already archived/)
    await expect(ledger.updateMember({ requestId: requestId('archive-edit'), memberId: member.memberId, handle: member.handle, description: 'new', actor: agentTeamHumanActor() })).rejects.toThrow(/archived and can no longer be edited/)
    const second = await addLedgerMember(ledger, channel.channel.channelRef, 'member:blocker')
    await expect(ledger.sendMessage({ requestId: requestId('archive-mention'), workspaceId: alpha, channelRef: channel.channel.channelRef,
      body: 'ping', recipients: [member.memberId], actor: agentTeamHumanActor() })).rejects.toThrow(/not authorized for Channel/)
    await expect(ledger.sendDm({ requestId: requestId('archive-dm'), workspaceId: alpha, recipientMemberId: member.memberId,
      body: 'still there?', actor: second.actor })).rejects.toThrow(/archived; DM delivery requires an enabled Member/)

    // Removal stays available from archived: the data hygiene path.
    const removed = (await ledger.removeMember({ requestId: requestId('archive-remove'), memberId: member.memberId, actor: agentTeamHumanActor() })).value
    expect(removed.member.state).toBe('inactive')
    ledger.validate()
  })

  it('archives a suspended Member and replays archival across a cold restart', async () => {
    const test = await harness()
    const channel = await test.ctx.agentTeam.createChannel({ requestId: requestId('susp-archive-channel'), workspaceId: alpha, name: 'engineering', description: 'Engineering Work' })
    const ledger = replayLedger(test)
    const { member } = await addLedgerMember(ledger, channel.channel.channelRef)
    await ledger.suspendMember({ requestId: requestId('susp-archive-suspend'), memberId: member.memberId, actor: agentTeamHumanActor() })
    const archived = (await ledger.archiveMember({ requestId: requestId('susp-archive'), memberId: member.memberId, actor: agentTeamHumanActor() })).value
    expect(archived.member.state).toBe('archived')
    ledger.validate()
    const records = [...test.facility.get('agent_team')!.table('operations').entries()] as Array<[string, unknown]>
    const replayed = await harness(storedPool(records))
    expect(() => replayLedger(replayed).validate()).not.toThrow()
    const cold = replayLedger(replayed)
    expect(cold.getMember(member.memberId)?.state).toBe('archived')
  })

  it('rejects a forged archival release snapshot during replay', async () => {
    const test = await harness()
    const channel = await test.ctx.agentTeam.createChannel({ requestId: requestId('forge-archive-channel'), workspaceId: alpha, name: 'engineering', description: 'Engineering work' })
    const started = withTask(committed(await test.ctx.agentTeam.sendMessage({ asTask: true, requestId: requestId('forge-archive-start'), workspaceId: alpha, channelRef: channel.channel.channelRef, body: 'Task' })))
    const ledger = replayLedger(test)
    const { member, actor } = await addLedgerMember(ledger, channel.channel.channelRef)
    committed((await ledger.changeClaim({ requestId: requestId('forge-archive-claim'), workspaceId: alpha, taskRef: started.task.taskRef,
      action: 'claim', direction: 'review', baseRevision: started.thread.revision, actor })).value)
    await ledger.archiveMember({ requestId: requestId('forge-archive'), memberId: member.memberId, actor: agentTeamHumanActor() })
    const records = [...test.facility.get('agent_team')!.table('operations').entries()].map(([id, operation]) => {
      const typed = operation as AgentTeamOperation
      if (typed.kind !== 'team/member-archived') return [id, typed] as [string, unknown]
      return [id, { ...typed, data: { ...typed.data, claims: [] } }] as [string, unknown]
    })
    await expect(harness(storedPool(records))).rejects.toThrow(/invalid released Claim projection/)
  })

  it('archives a Member that also follows a taskless Thread: attention clears there too', async () => {
    const test = await harness()
    const channel = await test.ctx.agentTeam.createChannel({ requestId: requestId('taskless-archive-channel'), workspaceId: alpha, name: 'engineering', description: 'Engineering work' })
    // One taskful Thread (for the Claim) and one taskless Thread the Member
    // follows: leaving must clear Attention on BOTH, not just taskful ones —
    // the replay validator scopes cleanup to every Thread.
    const started = withTask(committed(await test.ctx.agentTeam.sendMessage({ asTask: true, requestId: requestId('taskless-archive-task'), workspaceId: alpha, channelRef: channel.channel.channelRef, body: 'Task' })))
    const ledger = replayLedger(test)
    const plain = committed((await ledger.sendMessage({ requestId: requestId('taskless-archive-plain'), workspaceId: alpha,
      channelRef: channel.channel.channelRef, body: 'Plain conversation', asTask: false, actor: agentTeamHumanActor() })).value)
    const { member, actor } = await addLedgerMember(ledger, channel.channel.channelRef)
    committed((await ledger.changeClaim({ requestId: requestId('taskless-archive-claim'), workspaceId: alpha, taskRef: started.task.taskRef,
      action: 'claim', direction: 'review', baseRevision: started.thread.revision, actor })).value)
    await ledger.changeAttention({ requestId: requestId('taskless-archive-follow'), workspaceId: alpha,
      threadRef: plain.thread.threadRef, action: 'follow', actor })
    const archived = (await ledger.archiveMember({ requestId: requestId('taskless-archive'), memberId: member.memberId, actor: agentTeamHumanActor() })).value
    expect(archived.removedAttention.map(entry => entry.threadRef).sort())
      .toEqual([plain.thread.threadRef, started.task.threadRef].sort())
    // The commit and the replay validator agree: cold replay validates clean.
    ledger.validate()
    const records = [...test.facility.get('agent_team')!.table('operations').entries()] as Array<[string, unknown]>
    const replayed = await harness(storedPool(records))
    expect(() => replayLedger(replayed).validate()).not.toThrow()
  })

  it('rejects a forged Member departure inbox during replay', async () => {
    const test = await harness()
    const channel = await test.ctx.agentTeam.createChannel({ requestId: requestId('forge-member-inbox-channel'), workspaceId: alpha, name: 'engineering', description: 'Engineering work' })
    const started = withTask(committed(await test.ctx.agentTeam.sendMessage({ asTask: true, requestId: requestId('forge-member-inbox-task'), workspaceId: alpha, channelRef: channel.channel.channelRef, body: 'Task' })))
    const ledger = replayLedger(test)
    const plain = committed((await ledger.sendMessage({ requestId: requestId('forge-member-inbox-plain'), workspaceId: alpha,
      channelRef: channel.channel.channelRef, body: 'Plain conversation', asTask: false, actor: agentTeamHumanActor() })).value)
    const { member, actor } = await addLedgerMember(ledger, channel.channel.channelRef)
    committed((await ledger.changeClaim({ requestId: requestId('forge-member-inbox-claim'), workspaceId: alpha, taskRef: started.task.taskRef,
      action: 'claim', direction: 'review', baseRevision: started.thread.revision, actor })).value)
    await ledger.changeAttention({ requestId: requestId('forge-member-inbox-follow'), workspaceId: alpha,
      threadRef: plain.thread.threadRef, action: 'follow', actor })
    await ledger.archiveMember({ requestId: requestId('forge-member-inbox-archive'), memberId: member.memberId, actor: agentTeamHumanActor() })
    // The Channel archival path's own message is pinned by its test above; this
    // is the only place the Member-scoped wording and filter are asserted at all.
    const records = [...test.facility.get('agent_team')!.table('operations').entries()].map(([id, operation]) => {
      const typed = operation as AgentTeamOperation
      if (typed.kind !== 'team/member-archived') return [id, typed] as [string, unknown]
      const removed = typed.data.inbox.attention.removed.filter(entry => entry.threadRef !== plain.thread.threadRef)
      // Fail closed: a forge that removed nothing would vacuously "pass".
      expect(removed).toHaveLength(typed.data.inbox.attention.removed.length - 1)
      return [id, { ...typed, data: { ...typed.data, inbox: { ...typed.data.inbox, attention: { ...typed.data.inbox.attention, removed } } } }] as [string, unknown]
    })
    await expect(harness(storedPool(records))).rejects.toThrow(/invalid Member inbox cleanup/)
  })
})

describe('AgentTeam Channel archival ledger', () => {
  it('archives a Channel: every owner releases, attention clears, view hides, mutations reject', async () => {
    const test = await harness()
    const channel = await test.ctx.agentTeam.createChannel({ requestId: requestId('ch-arch-channel'), workspaceId: alpha, name: 'engineering', description: 'Engineering work' })
    const channelRef = channel.channel.channelRef
    const started = withTask(committed(await test.ctx.agentTeam.sendMessage({ asTask: true, requestId: requestId('ch-arch-start'), workspaceId: alpha, channelRef, body: 'Task' })))
    const ledger = replayLedger(test)
    const first = await addLedgerMember(ledger, channelRef, 'member:first')
    const second = await addLedgerMember(ledger, channelRef, 'member:second')
    const firstClaim = committed((await ledger.changeClaim({ requestId: requestId('ch-arch-claim-1'), workspaceId: alpha, taskRef: started.task.taskRef,
      action: 'claim', direction: 'first direction', baseRevision: started.thread.revision, actor: first.actor })).value)
    committed((await ledger.changeClaim({ requestId: requestId('ch-arch-claim-2'), workspaceId: alpha, taskRef: started.task.taskRef,
      action: 'claim', direction: 'second direction', baseRevision: firstClaim.thread.revision, actor: second.actor })).value)
    expect(ledger.view({ workspaceId: alpha }).tasks[0]).toMatchObject({ status: 'in_progress' })
    expect(ledger.view({ workspaceId: alpha }).channels).toEqual([expect.objectContaining({ channelRef })])

    const archived = (await ledger.archiveChannel({ requestId: requestId('ch-arch'), workspaceId: alpha, channelRef, actor: agentTeamHumanActor() })).value
    expect(archived.channel).toMatchObject({ channelRef, state: 'archived' })
    expect(archived.releasedClaims).toHaveLength(2)
    expect(archived.releasedClaims.map(claim => claim.owner).sort()).toEqual([first.member.memberId, second.member.memberId].sort())

    // Hidden from view: channel, threads, and tasks all leave the projection.
    // The per-owner release activities stay as durable audit facts on the
    // hidden Threads (replay validation in the cold-restart test recomputes
    // them exactly).
    expect(ledger.view({ workspaceId: alpha }).channels).toEqual([])
    expect(ledger.view({ workspaceId: alpha }).threads).toEqual([])
    expect(ledger.view({ workspaceId: alpha }).tasks).toEqual([])
    const operation = ledger.getOperation(archived.receipt.operationId)!
    expect(operation.kind === 'team/channel-archived' ? operation.data.activities.map(activity => activity.actor).sort()
      : []).toEqual([first.member.memberId, second.member.memberId].sort())

    // Idempotent retry; mutation guards reject with the archived message.
    const again = (await ledger.archiveChannel({ requestId: requestId('ch-arch'), workspaceId: alpha, channelRef, actor: agentTeamHumanActor() })).value
    expect(again.receipt.operationId).toBe(archived.receipt.operationId)
    await expect(ledger.archiveChannel({ requestId: requestId('ch-arch-2'), workspaceId: alpha, channelRef, actor: agentTeamHumanActor() })).rejects.toThrow(/already archived/)
    await expect(ledger.updateChannel({ requestId: requestId('ch-arch-rename'), workspaceId: alpha, channelRef, name: 'renamed', description: '', actor: agentTeamHumanActor() })).rejects.toThrow(/archived and no longer accepts Team work/)
    await expect(ledger.sendMessage({ requestId: requestId('ch-arch-send'), workspaceId: alpha, channelRef, body: 'hello', actor: agentTeamHumanActor() })).rejects.toThrow(/archived and no longer accepts Team work/)
    await expect(ledger.joinChannel({ requestId: requestId('ch-arch-join'), workspaceId: alpha, channelRef, memberId: first.member.memberId, actor: agentTeamHumanActor() })).rejects.toThrow(/archived and no longer accepts Team work/)
    // A brand-new Member cannot be created into the archived Channel, and
    // existing Members (Memberships survive archival) cannot follow or
    // mutate its Tasks.
    await expect((async () => addLedgerMember(ledger, channelRef, 'member:third'))()).rejects.toThrow(/archived and no longer accepts Team work/)
    await expect(ledger.changeAttention({ requestId: requestId('ch-arch-follow'), workspaceId: alpha, taskRef: started.task.taskRef,
      action: 'follow', actor: first.actor })).rejects.toThrow(/archived and no longer accepts Team work/)
    await expect(ledger.changeTask({ requestId: requestId('ch-arch-close'), workspaceId: alpha, taskRef: started.task.taskRef,
      action: 'close', baseRevision: started.thread.revision, actor: agentTeamHumanActor() })).rejects.toThrow(/archived and no longer accepts Team work/)
    ledger.validate()
  })

  it('replays Channel archival across a cold restart', async () => {
    const test = await harness()
    const channel = await test.ctx.agentTeam.createChannel({ requestId: requestId('ch-replay-channel'), workspaceId: alpha, name: 'engineering', description: 'Engineering work' })
    const started = withTask(committed(await test.ctx.agentTeam.sendMessage({ asTask: true, requestId: requestId('ch-replay-start'), workspaceId: alpha, channelRef: channel.channel.channelRef, body: 'Task' })))
    const ledger = replayLedger(test)
    const { actor } = await addLedgerMember(ledger, channel.channel.channelRef)
    committed((await ledger.changeClaim({ requestId: requestId('ch-replay-claim'), workspaceId: alpha, taskRef: started.task.taskRef,
      action: 'claim', direction: 'review', baseRevision: started.thread.revision, actor })).value)
    await ledger.archiveChannel({ requestId: requestId('ch-replay-archive'), workspaceId: alpha, channelRef: channel.channel.channelRef, actor: agentTeamHumanActor() })
    ledger.validate()
    const records = [...test.facility.get('agent_team')!.table('operations').entries()] as Array<[string, unknown]>
    const replayed = await harness(storedPool(records))
    expect(() => replayLedger(replayed).validate()).not.toThrow()
    expect(replayLedger(replayed).view({ workspaceId: alpha }).channels).toEqual([])
  })

  it('normalizes legacy channel records without state to active on load', async () => {
    const test = await harness()
    const channel = await test.ctx.agentTeam.createChannel({ requestId: requestId('ch-legacy-channel'), workspaceId: alpha, name: 'engineering', description: 'Engineering work' })
    committed(await test.ctx.agentTeam.sendMessage({ asTask: true, requestId: requestId('ch-legacy-start'), workspaceId: alpha, channelRef: channel.channel.channelRef, body: 'Task' }))
    const records = [...test.facility.get('agent_team')!.table('operations').entries()].map(([id, operation]) => {
      const typed = operation as AgentTeamOperation
      if (typed.kind !== 'team/channel-created') return [id, typed] as [string, unknown]
      const { state: _state, ...legacyChannel } = typed.data.channel
      return [id, { ...typed, data: { ...typed.data, channel: legacyChannel } }] as [string, unknown]
    })
    const legacy = await harness(storedPool(records))
    const legacyLedger = replayLedger(legacy)
    expect(() => legacyLedger.validate()).not.toThrow()
    expect(legacyLedger.view({ workspaceId: alpha }).channels[0]).toMatchObject({ channelRef: channel.channel.channelRef, state: 'active' })
  })

  it('rejects a forged Channel archival snapshot during replay', async () => {
    const test = await harness()
    const channel = await test.ctx.agentTeam.createChannel({ requestId: requestId('ch-forge-channel'), workspaceId: alpha, name: 'engineering', description: 'Engineering work' })
    const started = withTask(committed(await test.ctx.agentTeam.sendMessage({ asTask: true, requestId: requestId('ch-forge-start'), workspaceId: alpha, channelRef: channel.channel.channelRef, body: 'Task' })))
    const ledger = replayLedger(test)
    const { actor } = await addLedgerMember(ledger, channel.channel.channelRef)
    committed((await ledger.changeClaim({ requestId: requestId('ch-forge-claim'), workspaceId: alpha, taskRef: started.task.taskRef,
      action: 'claim', direction: 'review', baseRevision: started.thread.revision, actor })).value)
    await ledger.archiveChannel({ requestId: requestId('ch-forge-archive'), workspaceId: alpha, channelRef: channel.channel.channelRef, actor: agentTeamHumanActor() })
    const records = [...test.facility.get('agent_team')!.table('operations').entries()].map(([id, operation]) => {
      const typed = operation as AgentTeamOperation
      if (typed.kind !== 'team/channel-archived') return [id, typed] as [string, unknown]
      return [id, { ...typed, data: { ...typed.data, claims: [] } }] as [string, unknown]
    })
    await expect(harness(storedPool(records))).rejects.toThrow(/invalid released Claim projection/)
  })

  it('archives a Channel containing a taskless Thread: cleanup covers it and cold restart replays', async () => {
    const test = await harness()
    const channel = await test.ctx.agentTeam.createChannel({ requestId: requestId('taskless-arch-channel'), workspaceId: alpha, name: 'engineering', description: 'Engineering work' })
    const channelRef = channel.channel.channelRef
    const ledger = replayLedger(test)
    const { actor } = await addLedgerMember(ledger, channelRef)
    // A taskless Thread carries Human and Member Attention that archival must clear.
    const chat = committed((await ledger.sendMessage({ requestId: requestId('taskless-arch-chat'), workspaceId: alpha, channelRef,
      body: 'plain conversation', asTask: false, actor: agentTeamHumanActor(), recipients: [actor.memberId] })).value)
    // A taskful Thread keeps the archival snapshot meaningful (claim release).
    const started = withTask(committed((await ledger.sendMessage({ requestId: requestId('taskless-arch-start'), workspaceId: alpha, channelRef,
      body: 'Task', actor: agentTeamHumanActor() })).value))
    committed((await ledger.changeClaim({ requestId: requestId('taskless-arch-claim'), workspaceId: alpha, taskRef: started.task.taskRef,
      action: 'claim', direction: 'work', baseRevision: started.thread.revision, actor })).value)

    const archived = (await ledger.archiveChannel({ requestId: requestId('taskless-arch-archive'), workspaceId: alpha, channelRef, actor: agentTeamHumanActor() })).value
    const operation = ledger.getOperation(archived.receipt.operationId)!
    const removed = operation.kind === 'team/channel-archived' ? operation.data.inbox.attention.removed : []
    expect(removed.map(entry => entry.threadRef)).toEqual(expect.arrayContaining([chat.thread.threadRef, started.thread.threadRef]))
    ledger.validate()

    // Cold restart: replay must accept the archive snapshot it wrote itself.
    const records = [...test.facility.get('agent_team')!.table('operations').entries()] as Array<[string, unknown]>
    const replayed = await harness(storedPool(records))
    expect(() => replayLedger(replayed)).not.toThrow()
    expect(replayLedger(replayed).view({ workspaceId: alpha }).channels).toEqual([])
  })

  it('repairs a legacy Channel archival record that omitted taskless-Thread cleanup on load', async () => {
    const test = await harness()
    const channel = await test.ctx.agentTeam.createChannel({ requestId: requestId('legacy-arch-channel'), workspaceId: alpha, name: 'engineering', description: 'Engineering work' })
    const ledger = replayLedger(test)
    const { actor } = await addLedgerMember(ledger, channel.channel.channelRef)
    const chat = committed((await ledger.sendMessage({ requestId: requestId('legacy-arch-chat'), workspaceId: alpha, channelRef: channel.channel.channelRef,
      body: 'plain conversation', asTask: false, actor: agentTeamHumanActor(), recipients: [actor.memberId] })).value)
    const archived = (await ledger.archiveChannel({ requestId: requestId('legacy-arch-archive'), workspaceId: alpha, channelRef: channel.channel.channelRef, actor: agentTeamHumanActor() })).value
    // Rewrite the archive to the 0.1.7-0.1.9 shape: cleanup scoped to taskful Threads only.
    const records = [...test.facility.get('agent_team')!.table('operations').entries()].map(([id, operation]) => {
      const typed = operation as AgentTeamOperation
      if (typed.kind !== 'team/channel-archived') return [id, typed] as [string, unknown]
      const dropTaskless = (removed: readonly { threadRef: string }[]) => removed.filter(entry => entry.threadRef !== chat.thread.threadRef)
      return [id, { ...typed, data: { ...typed.data, inbox: {
        attention: { set: [], removed: dropTaskless(typed.data.inbox.attention.removed) },
        directMarkers: { added: [], removed: dropTaskless(typed.data.inbox.directMarkers.removed) },
        activityMarkers: { added: [], removed: dropTaskless(typed.data.inbox.activityMarkers.removed) },
      } } }] as [string, unknown]
    })
    const legacy = await harness(storedPool(records))
    const legacyLedger = replayLedger(legacy)
    expect(() => legacyLedger.validate()).not.toThrow()
    const repaired = legacyLedger.getOperation(archived.receipt.operationId)!
    expect(repaired.kind === 'team/channel-archived' ? repaired.data.inbox.attention.removed.map(entry => entry.threadRef) : [])
      .toContain(chat.thread.threadRef)
  })

  it('still rejects a forged Channel archival inbox during replay', async () => {
    const test = await harness()
    const channel = await test.ctx.agentTeam.createChannel({ requestId: requestId('forged-inbox-channel'), workspaceId: alpha, name: 'engineering', description: 'Engineering work' })
    const ledger = replayLedger(test)
    const { actor } = await addLedgerMember(ledger, channel.channel.channelRef)
    committed((await ledger.sendMessage({ requestId: requestId('forged-inbox-chat'), workspaceId: alpha, channelRef: channel.channel.channelRef,
      body: 'plain conversation', asTask: false, actor: agentTeamHumanActor(), recipients: [actor.memberId] })).value)
    const started = withTask(committed((await ledger.sendMessage({ requestId: requestId('forged-inbox-start'), workspaceId: alpha, channelRef: channel.channel.channelRef,
      body: 'Task', actor: agentTeamHumanActor() })).value))
    committed((await ledger.changeClaim({ requestId: requestId('forged-inbox-claim'), workspaceId: alpha, taskRef: started.task.taskRef,
      action: 'claim', direction: 'work', baseRevision: started.thread.revision, actor })).value)
    await ledger.archiveChannel({ requestId: requestId('forged-inbox-archive'), workspaceId: alpha, channelRef: channel.channel.channelRef, actor: agentTeamHumanActor() })
    // Forge the opposite omission (drop a taskful-Thread cleanup entry): not the legacy shape, so it must still fail.
    const records = [...test.facility.get('agent_team')!.table('operations').entries()].map(([id, operation]) => {
      const typed = operation as AgentTeamOperation
      if (typed.kind !== 'team/channel-archived') return [id, typed] as [string, unknown]
      return [id, { ...typed, data: { ...typed.data, inbox: {
        ...typed.data.inbox,
        attention: { set: [], removed: typed.data.inbox.attention.removed.filter(entry => entry.threadRef !== started.thread.threadRef) },
      } } }] as [string, unknown]
    })
    await expect(harness(storedPool(records))).rejects.toThrow(/invalid Channel archival inbox cleanup/)
  })
})

describe('AgentTeam archived read surfaces', () => {
  it('hides archived-Channel Tasks from ref resolution and rejects direct thread reads', async () => {
    const test = await harness()
    const channel = await test.ctx.agentTeam.createChannel({ requestId: requestId('reads-channel'), workspaceId: alpha, name: 'engineering', description: 'Engineering work' })
    const started = withTask(committed(await test.ctx.agentTeam.sendMessage({ asTask: true, requestId: requestId('reads-start'), workspaceId: alpha, channelRef: channel.channel.channelRef, body: 'Task' })))
    const ledger = replayLedger(test)
    const { actor } = await addLedgerMember(ledger, channel.channel.channelRef)
    await ledger.changeAttention({ requestId: requestId('reads-follow'), workspaceId: alpha, taskRef: started.task.taskRef, action: 'follow', actor })
    await ledger.readThread({ requestId: requestId('reads-read'), workspaceId: alpha, taskRef: started.task.taskRef, actor: agentTeamHumanActor() })
    // Pre-archival everything resolves and reads.
    expect(ledger.resolveTaskRefs(alpha, [started.task.taskRef])).toHaveLength(1)
    expect(ledger.threadHistory(actor, { workspaceId: alpha, taskRef: started.task.taskRef })).toMatchObject({ thread: { threadRef: started.thread.threadRef } })
    expect(ledger.threadObservations(agentTeamHumanActor(), { workspaceId: alpha, threadRef: started.thread.threadRef })).toBeTruthy()

    await ledger.archiveChannel({ requestId: requestId('reads-archive'), workspaceId: alpha, channelRef: channel.channel.channelRef, actor: agentTeamHumanActor() })

    // Archived Channels do not exist on Team API surfaces: refs stop
    // resolving and every ref-addressed read rejects with the explicit
    // archived error instead of an unknown-ref disguise.
    expect(ledger.resolveTaskRefs(alpha, [started.task.taskRef])).toEqual([])
    await expect(ledger.readThread({ requestId: requestId('reads-read-2'), workspaceId: alpha, taskRef: started.task.taskRef, actor: agentTeamHumanActor() })).rejects.toThrow(/archived and no longer accepts Team work/)
    expect(() => ledger.threadHistory(actor, { workspaceId: alpha, taskRef: started.task.taskRef })).toThrow(/archived and no longer accepts Team work/)
    expect(() => ledger.threadObservations(agentTeamHumanActor(), { workspaceId: alpha, threadRef: started.thread.threadRef })).toThrow(/archived and no longer accepts Team work/)
    expect(() => ledger.view({ workspaceId: alpha, threadRef: started.thread.threadRef })).toThrow(/archived and no longer accepts Team work/)
    await expect(ledger.changeAttention({ requestId: requestId('reads-unfollow'), workspaceId: alpha, taskRef: started.task.taskRef, action: 'unfollow', actor })).rejects.toThrow(/archived and no longer accepts Team work/)
    expect(() => ledger.listClaims(actor, { workspaceId: alpha, taskRef: started.task.taskRef })).toThrow(/archived and no longer accepts Team work/)

    // The durable layer stays whole: replay validates every pre-archival
    // read against the then-active Channel, and the facts survive intact.
    ledger.validate()
    const records = [...test.facility.get('agent_team')!.table('operations').entries()] as Array<[string, unknown]>
    const replayed = await harness(storedPool(records))
    expect(() => replayLedger(replayed).validate()).not.toThrow()
    const cold = replayLedger(replayed)
    expect(cold.getTask(started.task.taskRef)).toMatchObject({ taskRef: started.task.taskRef })
    expect(cold.resolveTaskRefs(alpha, [started.task.taskRef])).toEqual([])
  })

  it('excludes archived-Channel Threads from every Inbox slice', async () => {
    const test = await harness()
    const channel = await test.ctx.agentTeam.createChannel({ requestId: requestId('inbox-channel'), workspaceId: alpha, name: 'engineering', description: 'Engineering work' })
    const started = withTask(committed(await test.ctx.agentTeam.sendMessage({ asTask: true, requestId: requestId('inbox-start'), workspaceId: alpha, channelRef: channel.channel.channelRef, body: 'Task' })))
    const ledger = replayLedger(test)
    const { actor } = await addLedgerMember(ledger, channel.channel.channelRef)
    await ledger.readThread({ requestId: requestId('inbox-read'), workspaceId: alpha, taskRef: started.task.taskRef, actor: agentTeamHumanActor() })
    // Pre-archival the participated Thread is the Human recent tail's.
    expect(ledger.inbox(agentTeamHumanActor(), { workspaceId: alpha })).toMatchObject({ items: [],
      recent: [expect.objectContaining({ thread: expect.objectContaining({ threadRef: started.thread.threadRef }) })] })

    await ledger.archiveChannel({ requestId: requestId('inbox-archive'), workspaceId: alpha, channelRef: channel.channel.channelRef, actor: agentTeamHumanActor() })

    // Archived Channels do not exist on Team API surfaces: neither the unread
    // queue nor the Human recent tail names their Threads, for the Human or
    // for a Member, and the picture survives a cold restart.
    expect(ledger.inbox(agentTeamHumanActor(), { workspaceId: alpha })).toEqual({ humanMemberId: AGENT_TEAM_HUMAN_MEMBER_ID, items: [], recent: [], totalUnreadCount: 0, totalDirectCount: 0 })
    expect(ledger.inbox(actor, { workspaceId: alpha })).toEqual({ humanMemberId: AGENT_TEAM_HUMAN_MEMBER_ID, items: [], recent: [], totalUnreadCount: 0, totalDirectCount: 0 })
    expect(ledger.memberInbox(actor, {})).toEqual({ humanMemberId: AGENT_TEAM_HUMAN_MEMBER_ID, items: [], recent: [], totalUnreadCount: 0, totalDirectCount: 0 })
    expect(replayLedger(test).inbox(agentTeamHumanActor(), { workspaceId: alpha })).toEqual({ humanMemberId: AGENT_TEAM_HUMAN_MEMBER_ID, items: [], recent: [], totalUnreadCount: 0, totalDirectCount: 0 })
  })
})

describe('AgentTeam Member session rollover ledger command', () => {
  it('commits a model-actor rollover, moves exactly the sessionId, and keeps every other fact', async () => {
    const pool = new MemoryMediaPool()
    const test = await harness(pool)
    const ledger = replayLedger(test)
    const { member, actor } = await addLedgerMember(ledger, undefined)
    const newSessionId = SessionId(`agent-team-rollover-${crypto.randomUUID()}`)
    const rolled = (await ledger.rolloverMemberSession({
      requestId: requestId('rollover'), workspaceId: alpha, memberId: member.memberId, actor,
      previousSessionId: member.sessionId, newSessionId, handoffEventSeq: 42 as never, trigger: 'model',
    })).value
    expect(rolled.member.sessionId).toBe(newSessionId)
    expect(rolled.member).toMatchObject({ memberId: member.memberId, handle: member.handle, state: 'enabled', privateMemoryPath: member.privateMemoryPath })
    expect(ledger.getMember(member.memberId)?.sessionId).toBe(newSessionId)
    // The durable envelope records anchors and trigger, never handoff prose.
    const operation = [...pool.media.get('agent_team')!.tables.get('operations')!.values() as Iterable<AgentTeamOperation>]
      .find(op => op.kind === 'team/member-session-rolled-over')
    expect(operation).toMatchObject({
      kind: 'team/member-session-rolled-over',
      data: { previousSessionId: member.sessionId, newSessionId, handoffEventSeq: 42, trigger: 'model' },
    })
    if (operation?.kind !== 'team/member-session-rolled-over') throw new Error('expected rollover operation')
    expect(operation.data.member.sessionId).toBe(newSessionId)
    expect(operation.data.sourceSessionId).toBeUndefined()
    expect(operation.data.checkpointRef).toBeUndefined()
    expect(() => replayLedger(test).validate()).not.toThrow()
  })

  it('rejects another Member, a stale previous binding, human actors, and mismatched replay data', async () => {
    const test = await harness()
    const ledger = replayLedger(test)
    const { member, actor } = await addLedgerMember(ledger, undefined)
    const { actor: other } = await addLedgerMember(ledger, undefined, `member:agent-${crypto.randomUUID()}`)
    const newSessionId = SessionId(`agent-team-rollover-${crypto.randomUUID()}`)
    // A Member cannot roll over another Member's Session.
    await expect(ledger.rolloverMemberSession({
      requestId: requestId('cross'), workspaceId: alpha, memberId: member.memberId, actor: other,
      previousSessionId: member.sessionId, newSessionId, handoffEventSeq: 7 as never, trigger: 'model',
    })).rejects.toThrow(/cannot roll over another Member/)
    // Human authority is reserved for renewals; the rollover is Member-authored.
    await expect(ledger.rolloverMemberSession({
      requestId: requestId('human'), workspaceId: alpha, memberId: member.memberId, actor: agentTeamHumanActor() as never,
      previousSessionId: member.sessionId, newSessionId, handoffEventSeq: 7 as never, trigger: 'model',
    })).rejects.toThrow(/requires Member authority/)
    // The previous binding must still be current at commit time.
    await expect(ledger.rolloverMemberSession({
      requestId: requestId('stale'), workspaceId: alpha, memberId: member.memberId, actor,
      previousSessionId: SessionId('agent-team-stale'), newSessionId, handoffEventSeq: 7 as never, trigger: 'model',
    })).rejects.toThrow(/no longer bound/)
    const rolled = (await ledger.rolloverMemberSession({
      requestId: requestId('rollover'), workspaceId: alpha, memberId: member.memberId, actor,
      previousSessionId: member.sessionId, newSessionId, handoffEventSeq: 7 as never, trigger: 'pressure',
    })).value
    // An exact retry resolves the recorded outcome with the same receipt.
    const again = (await ledger.rolloverMemberSession({
      requestId: requestId('rollover'), workspaceId: alpha, memberId: member.memberId, actor,
      previousSessionId: member.sessionId, newSessionId, handoffEventSeq: 7 as never, trigger: 'pressure',
    })).value
    expect(again.receipt.operationId).toBe(rolled.receipt.operationId)
    // The same requestId with different data collides instead of resolving.
    await expect(ledger.rolloverMemberSession({
      requestId: requestId('rollover'), workspaceId: alpha, memberId: member.memberId, actor,
      previousSessionId: member.sessionId, newSessionId, handoffEventSeq: 9 as never, trigger: 'model',
    })).rejects.toThrow(/request id/)
    expect(() => replayLedger(test).validate()).not.toThrow()
  })

  it('requires checkpoint seed fields to appear together and replays a seeded rollover', async () => {
    const pool = new MemoryMediaPool()
    const test = await harness(pool)
    const ledger = replayLedger(test)
    const { member, actor } = await addLedgerMember(ledger, undefined)
    const newSessionId = SessionId(`agent-team-rollover-${crypto.randomUUID()}`)
    // A through sequence without a source Session is incomplete lineage.
    await expect(ledger.rolloverMemberSession({
      requestId: requestId('orphan-seq'), workspaceId: alpha, memberId: member.memberId, actor,
      previousSessionId: member.sessionId, newSessionId, handoffEventSeq: 5 as never, trigger: 'model',
      sourceThroughSeq: 30 as never,
    })).rejects.toThrow(/requires a source Session/)
    // A checkpoint ref without a source Session is likewise incomplete.
    await expect(ledger.rolloverMemberSession({
      requestId: requestId('orphan-ref'), workspaceId: alpha, memberId: member.memberId, actor,
      previousSessionId: member.sessionId, newSessionId, handoffEventSeq: 5 as never, trigger: 'model',
      checkpointRef: 'context-checkpoint:abc' as never,
    })).rejects.toThrow(/must appear together/)
    const rolled = (await ledger.rolloverMemberSession({
      requestId: requestId('seeded'), workspaceId: alpha, memberId: member.memberId, actor,
      previousSessionId: member.sessionId, newSessionId, handoffEventSeq: 5 as never, trigger: 'model',
      sourceSessionId: member.sessionId, sourceThroughSeq: 30 as never, checkpointRef: 'context-checkpoint:abc' as never,
    })).value
    expect(rolled.member.sessionId).toBe(newSessionId)
    const operation = [...pool.media.get('agent_team')!.tables.get('operations')!.values() as Iterable<AgentTeamOperation>]
      .find(op => op.kind === 'team/member-session-rolled-over')
    if (operation?.kind !== 'team/member-session-rolled-over') throw new Error('expected seeded rollover operation')
    expect(operation.data.sourceSessionId).toBe(member.sessionId)
    expect(operation.data.sourceThroughSeq).toBe(30)
    expect(operation.data.checkpointRef).toBe('context-checkpoint:abc')
    expect(() => replayLedger(test).validate()).not.toThrow()
  })

  it('rejects a forged rollover that moves more than the sessionId during replay', async () => {
    const pool = new MemoryMediaPool()
    const first = await harness(pool)
    const ledger = replayLedger(first)
    const { member, actor } = await addLedgerMember(ledger, undefined)
    const newSessionId = SessionId(`agent-team-rollover-${crypto.randomUUID()}`)
    await ledger.rolloverMemberSession({
      requestId: requestId('rollover'), workspaceId: alpha, memberId: member.memberId, actor,
      previousSessionId: member.sessionId, newSessionId, handoffEventSeq: 1 as never, trigger: 'model',
    })
    const records = [...pool.media.get('agent_team')!.tables.get('operations')!.entries()]
    await first.fiber.dispose()
    cleanups.pop()
    // Forge the recorded member snapshot: the handle changed alongside the
    // sessionId, which a real rollover never does.
    const forged = records.map(([key, operation]) => {
      if (typeof operation !== 'object' || operation === null || (operation as AgentTeamOperation).kind !== 'team/member-session-rolled-over') return [key, operation] as [string, unknown]
      const rolled = operation as Extract<AgentTeamOperation, { kind: 'team/member-session-rolled-over' }>
      return [key, { ...rolled, data: { ...rolled.data, member: { ...rolled.data.member, handle: 'impostor' } } }] as [string, unknown]
    })
    await expect(harness(storedPool(forged))).rejects.toThrow(/invalid Member session rollover/)
  })
})

describe('AgentTeam Member interrupt stack ledger', () => {
  const checkpointAt = (marker: string): AgentTeamContextCheckpointRef => {
    let hash = 2166136261
    for (const char of marker) hash = ((hash ^ char.charCodeAt(0)) * 16777619) >>> 0
    return (`context-checkpoint-${hash.toString(16).padStart(8, '0').repeat(8)}`) as AgentTeamContextCheckpointRef
  }

  async function recordInterrupt(
    ledger: AgentTeamLedger,
    member: AgentTeamAgentMember,
    actor: AgentTeamMemberActor,
    marker: string,
    overrides: { readonly label?: string; readonly incompleteState?: string } = {},
  ) {
    return ledger.recordMemberInterrupt({
      requestId: requestId(`interrupt:${marker}`),
      workspaceId: alpha,
      memberId: member.memberId,
      actor,
      sessionId: member.sessionId,
      checkpointRef: checkpointAt(marker),
      label: overrides.label ?? `Paused ${marker}`,
      incompleteState: overrides.incompleteState ?? `Step ${marker} unfinished`,
    })
  }

  it('records pending interrupts newest-first, replays the stack, and closes entries on release', async () => {
    const test = await harness()
    const ledger = replayLedger(test)
    const { member, actor } = await addLedgerMember(ledger, undefined)
    const first = await recordInterrupt(ledger, member, actor, 'first')
    expect(first.committed).toBe(true)
    const second = await recordInterrupt(ledger, member, actor, 'second')
    expect(second.committed).toBe(true)
    expect(ledger.pendingInterruptsForMember(member.memberId).map(interrupt => interrupt.label)).toEqual([
      'Paused second', 'Paused first',
    ])
    expect(ledger.pendingInterruptForCheckpoint(member.memberId, checkpointAt('first'))?.interruptRef).toBe(first.value.interrupt.interruptRef)
    // An exact retry by requestId resolves the recorded outcome, not a second entry.
    const retried = await ledger.recordMemberInterrupt({
      requestId: requestId('interrupt:first'), workspaceId: alpha, memberId: member.memberId, actor,
      sessionId: member.sessionId, checkpointRef: checkpointAt('first'),
      label: 'Paused first', incompleteState: 'Step first unfinished',
    })
    expect(retried.committed).toBe(false)
    expect(retried.value.receipt.operationId).toBe(first.value.receipt.operationId)
    // Re-pinning the same checkpoint under a fresh requestId joins the original entry.
    const repinned = await ledger.recordMemberInterrupt({
      requestId: requestId('interrupt:first-again'), workspaceId: alpha, memberId: member.memberId, actor,
      sessionId: member.sessionId, checkpointRef: checkpointAt('first'),
      label: 'Paused first again', incompleteState: 'Same anchor',
    })
    expect(repinned.committed).toBe(false)
    expect(repinned.value.interrupt.interruptRef).toBe(first.value.interrupt.interruptRef)
    expect(ledger.pendingInterruptsForMember(member.memberId)).toHaveLength(2)
    const replay = replayLedger(test)
    expect(replay.pendingInterruptsForMember(member.memberId).map(interrupt => interrupt.label)).toEqual([
      'Paused second', 'Paused first',
    ])
    replay.validate()
    const released = await ledger.resolveMemberInterrupt({
      requestId: requestId('interrupt-release:first'), workspaceId: alpha, memberId: member.memberId,
      actor, interruptRef: first.value.interrupt.interruptRef, resolution: 'released', reason: 'Obsoleted',
    })
    expect(released.committed).toBe(true)
    expect(ledger.pendingInterruptsForMember(member.memberId).map(interrupt => interrupt.interruptRef)).toEqual([second.value.interrupt.interruptRef])
    expect(replayLedger(test).pendingInterruptsForMember(member.memberId).map(interrupt => interrupt.interruptRef)).toEqual([second.value.interrupt.interruptRef])
    replayLedger(test).validate()
  })

  it('enforces Member authority, session binding, and payload bounds on recording', async () => {
    const test = await harness()
    const ledger = replayLedger(test)
    const { member, actor } = await addLedgerMember(ledger, undefined)
    const { member: peer, actor: peerActor } = await addLedgerMember(ledger, undefined)
    await expect(ledger.recordMemberInterrupt({
      requestId: requestId('interrupt:human'), workspaceId: alpha, memberId: member.memberId,
      actor: agentTeamHumanActor() as never, sessionId: member.sessionId, checkpointRef: checkpointAt('h'),
      label: 'Human pin', incompleteState: 'Not allowed',
    })).rejects.toThrow(/Member authority/)
    await expect(ledger.recordMemberInterrupt({
      requestId: requestId('interrupt:cross'), workspaceId: alpha, memberId: member.memberId,
      actor: peerActor, sessionId: member.sessionId, checkpointRef: checkpointAt('c'),
      label: 'Cross pin', incompleteState: 'Not allowed',
    })).rejects.toThrow(/another Member/)
    await expect(ledger.recordMemberInterrupt({
      requestId: requestId('interrupt:stale'), workspaceId: alpha, memberId: member.memberId,
      actor, sessionId: SessionId('session:detached'), checkpointRef: checkpointAt('s'),
      label: 'Stale session', incompleteState: 'Unbound',
    })).rejects.toThrow(/no longer bound/)
    await expect(recordInterrupt(ledger, member, actor, 'blank', { label: '   ' })).rejects.toThrow(/label/)
    await expect(recordInterrupt(ledger, member, actor, 'long', { incompleteState: 'x'.repeat(2001) })).rejects.toThrow(/incompleteState/)
    await expect(ledger.recordMemberInterrupt({
      requestId: requestId('interrupt:ghost-task'), workspaceId: alpha, memberId: member.memberId, actor,
      sessionId: member.sessionId, checkpointRef: checkpointAt('g'),
      label: 'Ghost task', incompleteState: 'Unknown ref', taskRef: 'task:missing' as never,
    })).rejects.toThrow(/unknown Task/)
    expect(ledger.pendingInterruptsForMember(member.memberId)).toEqual([])
    // A peer recording its own interrupt stays on its own stack.
    const pinned = await recordInterrupt(ledger, peer, peerActor, 'peer')
    expect(pinned.committed).toBe(true)
    expect(ledger.pendingInterruptsForMember(member.memberId)).toEqual([])
    expect(ledger.pendingInterruptsForMember(peer.memberId)).toHaveLength(1)
  })

  it('caps the pending stack and keeps resolution owned by the entry Member', async () => {
    const test = await harness()
    const ledger = replayLedger(test)
    const { member, actor } = await addLedgerMember(ledger, undefined)
    const { member: peer, actor: peerActor } = await addLedgerMember(ledger, undefined)
    const entries = []
    for (let index = 0; index < MAX_PENDING_INTERRUPTS; index += 1) {
      entries.push((await recordInterrupt(ledger, member, actor, `cap-${index}`)).value.interrupt)
    }
    await expect(recordInterrupt(ledger, member, actor, 'overflow')).rejects.toThrow(/pending interrupts/)
    await expect(ledger.resolveMemberInterrupt({
      requestId: requestId('interrupt:cross-resolve'), workspaceId: alpha, memberId: peer.memberId,
      actor: peerActor, interruptRef: entries[0]!.interruptRef, resolution: 'released',
    })).rejects.toThrow(/another Member/)
    const resumed = await ledger.resolveMemberInterrupt({
      requestId: requestId('interrupt:resume-cap-7'), workspaceId: alpha, memberId: member.memberId,
      actor, interruptRef: entries[7]!.interruptRef, resolution: 'resumed',
    })
    expect(resumed.committed).toBe(true)
    expect(resumed.value.resolution).toBe('resumed')
    expect(ledger.pendingInterruptsForMember(member.memberId)).toHaveLength(MAX_PENDING_INTERRUPTS - 1)
    // Re-resolving the same entry fails: it is no longer pending.
    await expect(ledger.resolveMemberInterrupt({
      requestId: requestId('interrupt:twice'), workspaceId: alpha, memberId: member.memberId,
      actor, interruptRef: entries[7]!.interruptRef, resolution: 'released',
    })).rejects.toThrow(/not pending|No Interrupt matches/)
    // The Human may release a Member's entry through the Client surface.
    const humanReleased = await ledger.resolveMemberInterrupt({
      requestId: requestId('interrupt:human-release'), workspaceId: alpha, memberId: member.memberId,
      actor: agentTeamHumanActor(), interruptRef: entries[6]!.interruptRef, resolution: 'released', reason: 'Dropped by Human',
    })
    expect(humanReleased.committed).toBe(true)
    expect(ledger.pendingInterruptsForMember(member.memberId)).toHaveLength(MAX_PENDING_INTERRUPTS - 2)
    expect(() => replayLedger(test).validate()).not.toThrow()
  })

  it('ties an interrupt to its Task and Thread, rejecting refs from different Threads', async () => {
    const test = await harness()
    const ledger = replayLedger(test)
    const { member, actor } = await addLedgerMember(ledger, undefined)
    const channel = (await ledger.createChannel({ requestId: requestId('interrupt-channel'), workspaceId: alpha,
      name: 'work', description: '', memberIds: [member.memberId], actor: agentTeamHumanActor() })).value.channel
    const sent = withTask(committed((await ledger.sendMessage({ requestId: requestId('interrupt-message'), workspaceId: alpha,
      channelRef: channel.channelRef, body: 'Interrupted work', asTask: true, actor })).value))
    const other = withTask(committed((await ledger.sendMessage({ requestId: requestId('interrupt-other'), workspaceId: alpha,
      channelRef: channel.channelRef, body: 'Other thread', asTask: true, actor })).value))
    await expect(ledger.recordMemberInterrupt({
      requestId: requestId('interrupt:mismatch'), workspaceId: alpha, memberId: member.memberId, actor,
      sessionId: member.sessionId, checkpointRef: checkpointAt('mismatch'),
      label: 'Mismatched refs', incompleteState: 'Task and Thread differ',
      taskRef: sent.task.taskRef, threadRef: other.thread.threadRef,
    })).rejects.toThrow(/different Threads/)
    const pinned = await ledger.recordMemberInterrupt({
      requestId: requestId('interrupt:tasked'), workspaceId: alpha, memberId: member.memberId, actor,
      sessionId: member.sessionId, checkpointRef: checkpointAt('tasked'),
      label: 'Tasked pause', incompleteState: 'Blocked on review',
      taskRef: sent.task.taskRef, threadRef: sent.thread.threadRef, notePath: 'notes/pause.md',
    })
    expect(pinned.committed).toBe(true)
    expect(pinned.value.interrupt).toMatchObject({ taskRef: sent.task.taskRef, threadRef: sent.thread.threadRef, notePath: 'notes/pause.md' })
    expect(() => replayLedger(test).validate()).not.toThrow()
  })
})

describe('AgentTeam durable Thread read progress', () => {
  /**
   * A live facility holding one committed Human Thread read — a reply from a
   * Member the Human had not seen — plus the picture that read answered with,
   * which the legacy snapshot form needs to rebuild the record it used to write.
   */
  async function committedHumanRead(): Promise<{ readonly test: TeamHarness; readonly read: AgentTeamThreadReadResult; readonly records: Array<[string, unknown]> }> {
    const test = await harness()
    const channel = await test.ctx.agentTeam.createChannel({ requestId: requestId('channel'), workspaceId: alpha, name: 'engineering', description: 'Engineering work' })
    const sent = withTask(committed(await test.ctx.agentTeam.sendMessage({ asTask: true, requestId: requestId('start'), workspaceId: alpha, channelRef: channel.channel.channelRef, body: 'Investigate the regression' })))
    const writer = replayLedger(test)
    const { actor } = await addLedgerMember(writer, channel.channel.channelRef)
    let revision = sent.thread.revision
    for (const body of ['Working on it', 'Pushed a fix']) {
      revision = committed((await writer.reply({ requestId: requestId(body), workspaceId: alpha, taskRef: sent.task.taskRef, body, baseRevision: revision, actor })).value).thread.revision
    }
    const outcome = await writer.readThread({ requestId: requestId('human-read'), workspaceId: alpha, taskRef: sent.task.taskRef, actor: agentTeamHumanActor() })
    if (!outcome.committed) throw new Error('expected the Human read to commit a receipt')
    return { test, read: outcome.value, records: [...test.facility.get('agent_team')!.table('operations').entries()] as Array<[string, unknown]> }
  }

  /** Rewrite every slim Thread read record of one ledger through `shape`. */
  function reshapeReads(records: Array<[string, unknown]>, shape: (operation: AgentTeamThreadReadOperation) => AgentTeamThreadReadData): Array<[string, unknown]> {
    return records.map(([id, operation]) => {
      const typed = operation as AgentTeamOperation
      if (typed.kind !== 'team/thread-read') return [id, typed] as [string, unknown]
      return [id, { ...typed, data: shape(typed) }] as [string, unknown]
    })
  }

  it('answers a Thread with nothing unread for its reader without writing a receipt', async () => {
    const test = await harness()
    const channel = await test.ctx.agentTeam.createChannel({ requestId: requestId('channel'), workspaceId: alpha, name: 'engineering', description: 'Engineering work' })
    const sent = withTask(committed(await test.ctx.agentTeam.sendMessage({ asTask: true, requestId: requestId('start'), workspaceId: alpha, channelRef: channel.channel.channelRef, body: 'Investigate the regression' })))
    const table = test.facility.get('agent_team')!.table('operations')
    const committedOperations = table.size
    const commits: unknown[] = []
    test.ctx.on('agent-team/committed', payload => commits.push(payload))

    // The creator's own opening is never unread for the creator, so this read
    // has no watermark to advance and no marker to consume.
    const read = await test.ctx.agentTeam.readThread({ requestId: requestId('read-nothing'), workspaceId: alpha, taskRef: sent.task.taskRef })

    // Nothing changed, so nothing is written: no record, no commit event (and
    // therefore no deferred replay), and no receipt for an operation that does
    // not exist.
    expect(table.size).toBe(committedOperations)
    expect(commits).toEqual([])
    expect(read.receipt).toBeUndefined()
    // The picture is still the whole Thread state, not a stub: a no-op read
    // shares the committed read's derivation.
    expect(read.task).toEqual(sent.task)
    expect(read.thread).toEqual(sent.thread)
    expect(read.anchor.messageRef).toBe(sent.message.messageRef)
    expect(read.remainingUnreadCount).toBe(0)
    expect(read.facts.some(fact => fact.unread)).toBe(false)
  })

  it('keeps the watermark a progress read advanced across a restart', async () => {
    const test = await harness()
    const channel = await test.ctx.agentTeam.createChannel({ requestId: requestId('channel'), workspaceId: alpha, name: 'engineering', description: 'Engineering work' })
    const sent = withTask(committed(await test.ctx.agentTeam.sendMessage({ asTask: true, requestId: requestId('start'), workspaceId: alpha, channelRef: channel.channel.channelRef, body: 'Investigate the regression' })))
    const writer = replayLedger(test)
    const { actor } = await addLedgerMember(writer, channel.channel.channelRef)
    committed((await writer.reply({ requestId: requestId('agent-reply'), workspaceId: alpha, taskRef: sent.task.taskRef, body: 'Working on it', baseRevision: sent.thread.revision, actor })).value)

    // A reply the reader has not seen is real progress: it commits a watermark.
    const first = await writer.readThread({ requestId: requestId('human-read'), workspaceId: alpha, taskRef: sent.task.taskRef, actor: agentTeamHumanActor() })
    expect(first.committed).toBe(true)
    expect(first.value.remainingUnreadCount).toBe(0)
    const records = [...test.facility.get('agent_team')!.table('operations').entries()]

    const revived = await harness(storedPool(records as Array<[string, unknown]>))
    const reader = replayLedger(revived)
    const again = await reader.readThread({ requestId: requestId('human-read-after-restart'), workspaceId: alpha, taskRef: sent.task.taskRef, actor: agentTeamHumanActor() })

    // The acknowledged reply stayed acknowledged: a restart that lost the
    // recorded progress would have to write it again here.
    expect(again.value.remainingUnreadCount).toBe(0)
    expect(again.committed).toBe(false)
  })

  it('drains unread replies by remainingUnreadCount and stops writing once caught up', async () => {
    const test = await harness()
    const channel = await test.ctx.agentTeam.createChannel({ requestId: requestId('channel'), workspaceId: alpha, name: 'engineering', description: 'Engineering work' })
    const sent = withTask(committed(await test.ctx.agentTeam.sendMessage({ asTask: true, requestId: requestId('start'), workspaceId: alpha, channelRef: channel.channel.channelRef, body: 'Investigate the regression' })))
    const writer = replayLedger(test)
    const { actor } = await addLedgerMember(writer, channel.channel.channelRef)
    let revision = sent.thread.revision
    for (const body of ['first reply', 'second reply', 'third reply']) {
      const replied = committed((await writer.reply({ requestId: requestId(body), workspaceId: alpha, taskRef: sent.task.taskRef, body, baseRevision: revision, actor })).value)
      revision = replied.thread.revision
    }

    const reader = replayLedger(test)
    const table = test.facility.get('agent_team')!.table('operations')
    let rounds = 0
    while (rounds < 10) {
      const read = await reader.readThread({ requestId: requestId(`drain-${rounds}`), workspaceId: alpha, taskRef: sent.task.taskRef, actor: agentTeamHumanActor() })
      if (!read.committed) throw new Error('expected every unread round to commit')
      rounds += 1
      if (read.value.remainingUnreadCount === 0) break
    }
    expect(rounds).toBeGreaterThan(0)
    expect((await reader.readThread({ requestId: requestId('drain-final'), workspaceId: alpha, taskRef: sent.task.taskRef, actor: agentTeamHumanActor() })).value.remainingUnreadCount).toBe(0)

    // Caught up: the drain stops on the unread count, and the next read writes
    // nothing at all — including a retry of that same request id, which is not
    // a durable operation and so is answered from the current projection.
    const settled = table.size
    const extra = await reader.readThread({ requestId: requestId('drain-extra'), workspaceId: alpha, taskRef: sent.task.taskRef, actor: agentTeamHumanActor() })
    expect(extra.committed).toBe(false)
    expect(extra.value.receipt).toBeUndefined()
    const retry = await reader.readThread({ requestId: requestId('drain-extra'), workspaceId: alpha, taskRef: sent.task.taskRef, actor: agentTeamHumanActor() })
    expect(retry.committed).toBe(false)
    expect(retry.value.remainingUnreadCount).toBe(0)
    expect(table.size).toBe(settled)
  })

  it('stores a committing read as the slim receipt: progress and its Inbox, with no Thread picture', async () => {
    const { records, read } = await committedHumanRead()
    const record = records.map(([, operation]) => operation as AgentTeamOperation).find(operation => operation.kind === 'team/thread-read')
    if (record?.kind !== 'team/thread-read') throw new Error('expected a durable Thread read record')

    // The durable content is exactly the progress the read made and the Inbox
    // delta it consumed. The Thread, its facts, the anchor, the Attention row
    // and the count it left behind are projection state a replay re-derives for
    // every surface that needs them, so freezing them here only adds weight
    // nothing reads back.
    expect(isThreadReadSnapshot(record.data)).toBe(false)
    expect(Object.keys(record.data).sort()).toEqual(['inbox', 'memberId', 'readThroughSequence', 'taskRef', 'threadRef', 'workspaceId'])
    expect(record.data.readThroughSequence).toBe(read.readThroughSequence)
    expect(record.data.inbox).toEqual(expect.objectContaining({ attention: expect.objectContaining({ set: expect.any(Array) }) }))
  })

  it('refuses to open a slim Thread read record that grows a picture field or loses its watermark', async () => {
    const { records } = await committedHumanRead()
    const record = records.map(([, operation]) => operation as AgentTeamOperation).find(operation => operation.kind === 'team/thread-read')
    if (record?.kind !== 'team/thread-read' || isThreadReadSnapshot(record.data)) throw new Error('expected one slim Thread read record')
    const attention = record.data.inbox.attention.set[0]
    if (attention === undefined) throw new Error('expected the read to record an Attention advance')

    // Both forms are strict and disjoint, so a stored record parses as exactly
    // one of them. A field that only the frozen picture form ever carried is
    // therefore not "extra data" a newer reader may ignore: it makes the record
    // neither form, and the whole domain refuses to open rather than guess.
    await expect(harness(storedPool(reshapeReads(records, operation => ({ ...operation.data as AgentTeamThreadReadReceipt, attention }))))).rejects.toThrow(/does not match its schema/)
    // Progress is the receipt's whole content, so a read that reports none is
    // not a receipt either.
    await expect(harness(storedPool(reshapeReads(records, operation => {
      const { readThroughSequence: _dropped, ...rest } = operation.data as AgentTeamThreadReadReceipt
      return rest as AgentTeamThreadReadData
    })))).rejects.toThrow(/does not match its schema/)
  })

  it('rejects a slim Thread read receipt that under-reports the progress it made or the Task it belongs to', async () => {
    const { records } = await committedHumanRead()
    // Forging the watermark down keeps the record internally consistent — the
    // Inbox delta still advances Attention to the real watermark — so only the
    // independent derivation from the record's own prior projection can catch
    // a read that claims less progress than the ledger already gave it.
    await expect(harness(storedPool(reshapeReads(records, operation => ({
      ...operation.data as AgentTeamThreadReadReceipt, readThroughSequence: (operation.data as AgentTeamThreadReadReceipt).readThroughSequence - 1,
    }))))).rejects.toThrow(/invalid Thread read receipt/)
    // Identity is derived too: a Task Thread read that drops the Task it
    // belongs to would otherwise shrink its own claim unchecked, because the
    // Thread alone still resolves the same read.
    await expect(harness(storedPool(reshapeReads(records, operation => {
      const { taskRef: _dropped, ...rest } = operation.data as AgentTeamThreadReadReceipt
      return rest as AgentTeamThreadReadData
    })))).rejects.toThrow(/invalid Thread read receipt/)
  })

  it('rejects a legacy Thread read snapshot whose recorded facts were trimmed', async () => {
    const { read, records } = await committedHumanRead()
    const snapshots = reshapeReads(records, operation => snapshotReadData(operation.data as AgentTeamThreadReadReceipt, read))
    const stored = snapshots.map(([, operation]) => operation as AgentTeamOperation).find(operation => operation.kind === 'team/thread-read')
    if (stored?.kind !== 'team/thread-read' || !isThreadReadSnapshot(stored.data)) throw new Error('expected one legacy Thread read snapshot')
    expect(stored.data.facts.length).toBeGreaterThan(1)

    // A snapshot is not a trusted record just because it is old: the legacy
    // form still gets the full picture derivation, so trimming one fact the
    // read answered with is a forged projection, not a smaller record.
    await expect(harness(storedPool(reshapeReads(records, operation => {
      const snapshot = snapshotReadData(operation.data as AgentTeamThreadReadReceipt, read)
      return { ...snapshot, facts: snapshot.facts.slice(0, -1) }
    })))).rejects.toThrow(/invalid Thread read projection/)
  })

  it('opens and validates a legacy Thread read snapshot without rewriting one stored byte', async () => {
    const { read, records } = await committedHumanRead()
    const snapshots = reshapeReads(records, operation => snapshotReadData(operation.data as AgentTeamThreadReadReceipt, read))
    const pool = storedPool(snapshots)
    const revived = await harness(pool)
    revived.ctx.agentTeam.validateLedger()

    // Loading normalizes the projection, never the record: an installation that
    // upgrades keeps every ledger byte it already committed, and the legacy
    // read stays a legacy read.
    expect([...pool.media.get('agent_team')!.tables.get('operations')!.entries()]).toEqual(snapshots)
    const stored = [...pool.media.get('agent_team')!.tables.get('operations')!.values()]
      .map(operation => operation as AgentTeamOperation).find(operation => operation.kind === 'team/thread-read')
    if (stored?.kind !== 'team/thread-read') throw new Error('expected the Thread read record to survive the boot')
    expect(isThreadReadSnapshot(stored.data)).toBe(true)
  })

  it('replays frozen snapshots and slim receipts into the same projections, mixed or uniform', async () => {
    const test = await harness()
    const channel = await test.ctx.agentTeam.createChannel({ requestId: requestId('channel'), workspaceId: alpha, name: 'engineering', description: 'Engineering work' })
    const sent = withTask(committed(await test.ctx.agentTeam.sendMessage({ asTask: true, requestId: requestId('start'), workspaceId: alpha, channelRef: channel.channel.channelRef, body: 'Investigate the regression' })))
    const writer = replayLedger(test)
    const { actor } = await addLedgerMember(writer, channel.channel.channelRef)
    await writer.changeAttention({ requestId: requestId('follow'), workspaceId: alpha, taskRef: sent.task.taskRef, action: 'follow', actor })
    const claimed = committed((await writer.changeClaim({ requestId: requestId('claim'), workspaceId: alpha, taskRef: sent.task.taskRef,
      action: 'claim', direction: 'read the regression', baseRevision: sent.thread.revision, actor })).value)
    committed((await writer.reply({ requestId: requestId('agent-reply'), workspaceId: alpha, taskRef: sent.task.taskRef,
      body: 'Working on it', baseRevision: claimed.thread.revision, actor })).value)
    const humanReadId = requestId('human-read')
    const memberReadId = requestId('member-read')
    // The Human drains the claim and the reply, replies in turn, and the Member
    // drains that: two committed reads over one Thread, at different points.
    const humanOutcome = await writer.readThread({ requestId: humanReadId, workspaceId: alpha, taskRef: sent.task.taskRef, actor: agentTeamHumanActor() })
    if (!humanOutcome.committed) throw new Error('expected the Human read to commit a receipt')
    committed((await writer.reply({ requestId: requestId('human-reply'), workspaceId: alpha, taskRef: sent.task.taskRef,
      body: 'Please continue', baseRevision: humanOutcome.value.readThroughSequence, actor: agentTeamHumanActor() })).value)
    const memberOutcome = await writer.readThread({ requestId: memberReadId, workspaceId: alpha, taskRef: sent.task.taskRef, actor })
    if (!memberOutcome.committed) throw new Error('expected the Member read to commit a receipt')
    const pictures = new Map<AgentTeamRequestId, Omit<AgentTeamThreadReadResult, 'receipt'>>([[humanReadId, humanOutcome.value], [memberReadId, memberOutcome.value]])
    const base = [...test.facility.get('agent_team')!.table('operations').entries()] as Array<[string, unknown]>
    const asSnapshot = (operation: AgentTeamThreadReadOperation): AgentTeamThreadReadData => isThreadReadSnapshot(operation.data)
      ? operation.data : snapshotReadData(operation.data, pictures.get(operation.requestId)!)
    const asReceipt = (operation: AgentTeamThreadReadOperation): AgentTeamThreadReadData => isThreadReadSnapshot(operation.data)
      ? receiptReadData(operation.data) : operation.data

    // Three ledgers that record the same two reads three ways: the pre-slim
    // shape, the slim shape, and one of each. Every other record is identical.
    const variants = [reshapeReads(base, asSnapshot), reshapeReads(base, asReceipt),
      reshapeReads(base, operation => operation.requestId === humanReadId ? asSnapshot(operation) : asReceipt(operation))]
    const summary = (instance: TeamHarness) => {
      const ledger = replayLedger(instance)
      return {
        status: instance.ctx.agentTeam.status(),
        view: instance.ctx.agentTeam.view({ workspaceId: alpha, threadRef: sent.thread.threadRef }),
        inbox: ledger.inbox(actor, { workspaceId: alpha }),
        attention: ledger.attentionStatus(actor, { workspaceId: alpha, taskRef: sent.task.taskRef }),
        history: ledger.threadHistory(actor, { workspaceId: alpha, taskRef: sent.task.taskRef }),
      }
    }
    const booted: unknown[] = []
    for (const records of variants) {
      const revived = await harness(storedPool(records))
      replayLedger(revived).validate()
      booted.push(summary(revived))
    }
    expect(booted[0]).toBeDefined()
    expect(booted[1]).toEqual(booted[0])
    expect(booted[2]).toEqual(booted[0])
  })
})

describe('body-authored mentions', () => {
  /** One Channel and every write in it run through the same ledger projection. */
  async function channelOf(test: TeamHarness) {
    const ledger = replayLedger(test)
    const created = (await ledger.createChannel({ requestId: requestId('channel'), actor: agentTeamHumanActor(), workspaceId: alpha,
      name: 'engineering', description: 'Engineering work' })).value
    return { ledger, channelRef: created.channel.channelRef }
  }

  /** A Member with a readable handle and a realistic branded id. */
  const enroll = (ledger: AgentTeamLedger, channelRef: string, handle: string) =>
    addLedgerMember(ledger, channelRef, `member:${crypto.randomUUID()}`, 'Test Agent', handle)

  const start = async (ledger: AgentTeamLedger, channelRef: string, body: string) =>
    withTask(committed((await ledger.sendMessage({ requestId: requestId(`start:${crypto.randomUUID()}`), actor: agentTeamHumanActor(),
      asTask: true, workspaceId: alpha, channelRef: channelRef as never, body })).value))

  it('drops a body mention the Thread has never carried and reports it as undelivered', async () => {
    const test = await harness()
    const { ledger, channelRef } = await channelOf(test)
    const sent = await start(ledger, channelRef, 'Investigate the regression')
    const author = await enroll(ledger, channelRef, 'author')
    const stranger = await enroll(ledger, channelRef, 'stranger')

    // A text mention never fails the write. Inviting a Member into an existing
    // Thread stays a Human decision, so the named Member is reported instead.
    const reply = committed((await ledger.reply({ requestId: requestId('reply'), workspaceId: alpha, taskRef: sent.task.taskRef,
      body: '@stranger, please look at this', baseRevision: sent.thread.revision, actor: author.actor })).value)
    expect(reply.message.body).toBe('@stranger, please look at this')
    expect(reply.undeliveredMentions).toEqual([stranger.member.memberId])
    expect(reply.directMarkers).toEqual([])
    expect(ledger.attentionStatus(stranger.actor, { workspaceId: alpha, threadRef: sent.thread.threadRef }).attention).toBeUndefined()
    expect(ledger.inbox(stranger.actor, { workspaceId: alpha })).toEqual({ humanMemberId: AGENT_TEAM_HUMAN_MEMBER_ID, items: [], recent: [], totalUnreadCount: 0, totalDirectCount: 0 })
  })

  it('delivers to a Member the Thread already carried, even after it unfollowed', async () => {
    const test = await harness()
    const { ledger, channelRef } = await channelOf(test)
    const peer = await enroll(ledger, channelRef, 'peer')
    const author = await enroll(ledger, channelRef, 'author')

    // A body mention on a new Thread enrolls the peer: they follow it.
    const sent = await start(ledger, channelRef, '@peer, please join')
    expect(ledger.attentionStatus(peer.actor, { workspaceId: alpha, taskRef: sent.task.taskRef }).attention).toBeDefined()
    await ledger.changeAttention({ requestId: requestId('unfollow'), workspaceId: alpha, taskRef: sent.task.taskRef, action: 'unfollow', actor: peer.actor })
    expect(ledger.attentionStatus(peer.actor, { workspaceId: alpha, taskRef: sent.task.taskRef }).attention).toBeUndefined()

    // Having taken part once is what makes the mention deliverable: re-joining a
    // Thread a Member already belonged to is not an invitation.
    const reply = committed((await ledger.reply({ requestId: requestId('reply'), workspaceId: alpha, taskRef: sent.task.taskRef,
      body: '@peer, back on this please', baseRevision: sent.thread.revision, actor: author.actor })).value)
    expect(reply.undeliveredMentions).toBeUndefined()
    expect(reply.directMarkers).toEqual([expect.objectContaining({ memberId: peer.member.memberId })])
    expect(ledger.attentionStatus(peer.actor, { workspaceId: alpha, threadRef: sent.thread.threadRef }).attention).toBeDefined()
    expect(ledger.inbox(peer.actor, { workspaceId: alpha })).toMatchObject({ totalUnreadCount: 1, totalDirectCount: 1 })
  })

  it('keeps the Human confirmation step for a body mention, then delivers once confirmed', async () => {
    const test = await harness()
    const { ledger, channelRef } = await channelOf(test)
    const sent = await start(ledger, channelRef, 'Investigate the regression')
    const stranger = await enroll(ledger, channelRef, 'stranger')

    const held = (await ledger.reply({ requestId: requestId('reply'), workspaceId: alpha, taskRef: sent.task.taskRef,
      body: '@stranger, please look', baseRevision: sent.thread.revision, actor: agentTeamHumanActor() })).value
    if (held.kind !== 'confirmation_required') throw new Error(`expected confirmation, received ${held.kind}`)
    // Nothing commits while the Human has not confirmed, and the Flow survives
    // re-resolution of the same body.
    expect(ledger.attentionStatus(stranger.actor, { workspaceId: alpha, threadRef: sent.thread.threadRef }).attention).toBeUndefined()

    const invited = committed((await ledger.reply({ requestId: requestId('reply-confirmed'), workspaceId: alpha, taskRef: sent.task.taskRef,
      body: '@stranger, please look', baseRevision: sent.thread.revision, actor: agentTeamHumanActor(), confirmationToken: held.confirmationToken })).value)
    expect(invited.directMarkers).toEqual([expect.objectContaining({ memberId: stranger.member.memberId })])
    expect(ledger.attentionStatus(stranger.actor, { workspaceId: alpha, threadRef: sent.thread.threadRef }).attention).toBeDefined()
  })

  it('expands @all to the roster as of that write', async () => {
    const test = await harness()
    const { ledger, channelRef } = await channelOf(test)
    const first = await enroll(ledger, channelRef, 'first')
    const second = await enroll(ledger, channelRef, 'second')

    const sent = committed((await ledger.sendMessage({ requestId: requestId('all'), actor: agentTeamHumanActor(), workspaceId: alpha,
      channelRef: channelRef as never, body: '@all, standup in ten minutes' })).value)
    const late = await enroll(ledger, channelRef, 'late')

    // The expansion is snapshotted into the operation: a Member who joins the
    // Channel afterwards is not retroactively addressed by this write.
    expect(sent.directMarkers.map(marker => marker.memberId).sort()).toEqual([first.member.memberId, second.member.memberId].sort())
    expect(ledger.inbox(late.actor, { workspaceId: alpha })).toEqual({ humanMemberId: AGENT_TEAM_HUMAN_MEMBER_ID, items: [], recent: [], totalUnreadCount: 0, totalDirectCount: 0 })
  })

  it('merges explicit recipients with body mentions without duplicating a Member', async () => {
    const test = await harness()
    const { ledger, channelRef } = await channelOf(test)
    const first = await enroll(ledger, channelRef, 'first')
    const second = await enroll(ledger, channelRef, 'second')

    const sent = committed((await ledger.sendMessage({ requestId: requestId('merge'), actor: agentTeamHumanActor(), workspaceId: alpha,
      channelRef: channelRef as never, body: '@first please look', recipients: [first.member.memberId, second.member.memberId] })).value)
    expect(sent.directMarkers.map(marker => marker.memberId).sort()).toEqual([first.member.memberId, second.member.memberId].sort())
  })

  it('keeps @human deliverable after the human renames, under any casing', async () => {
    const test = await harness()
    const { ledger, channelRef } = await channelOf(test)
    const sent = await start(ledger, channelRef, 'Investigate the regression')
    const author = await enroll(ledger, channelRef, 'author')
    ledger.setHumanDisplayHandle('YuCreate')

    // The historic literal survives as a permanent alias: every casing reaches
    // the same human, and the inbox counts it as a direct mention.
    const aliased = committed((await ledger.reply({ requestId: requestId('reply-alias'), workspaceId: alpha, taskRef: sent.task.taskRef,
      body: '@human and @Human, heads up', baseRevision: sent.thread.revision, actor: author.actor })).value)
    expect(aliased.undeliveredMentions).toBeUndefined()
    expect(aliased.directMarkers.map(marker => marker.memberId)).toEqual([AGENT_TEAM_HUMAN_MEMBER_ID])
    expect(ledger.inbox(agentTeamHumanActor(), { workspaceId: alpha })).toMatchObject({ totalDirectCount: 1 })

    const renamed = committed((await ledger.reply({ requestId: requestId('reply-renamed'), workspaceId: alpha, taskRef: sent.task.taskRef,
      body: '@YuCreate, same thing', baseRevision: aliased.thread.revision, actor: author.actor })).value)
    expect(renamed.directMarkers.map(marker => marker.memberId)).toEqual([AGENT_TEAM_HUMAN_MEMBER_ID])

    // Both names in one body still notify the human exactly once.
    const both = committed((await ledger.reply({ requestId: requestId('reply-both'), workspaceId: alpha, taskRef: sent.task.taskRef,
      body: '@human aka @YuCreate, once please', baseRevision: renamed.thread.revision, actor: author.actor })).value)
    expect(both.directMarkers.map(marker => marker.memberId)).toEqual([AGENT_TEAM_HUMAN_MEMBER_ID])
    expect(ledger.inbox(agentTeamHumanActor(), { workspaceId: alpha })).toMatchObject({ totalDirectCount: 3 })
  })

  it('reserves the historic human literal against agent handles even after a rename', async () => {
    const test = await harness()
    const { ledger, channelRef } = await channelOf(test)
    ledger.setHumanDisplayHandle('YuCreate')
    await expect(enroll(ledger, channelRef, 'human')).rejects.toThrow('reserved human alias')
    await expect(enroll(ledger, channelRef, 'Human')).rejects.toThrow('reserved human alias')
  })
})

describe('AgentTeam Task list and sub-task ledger', () => {
  const engineeringChannel = async (test: TeamHarness): Promise<AgentTeamChannelRef> => {
    const channel = await test.ctx.agentTeam.createChannel({ requestId: requestId(`channel:${crypto.randomUUID()}`), workspaceId: alpha, name: 'engineering', description: 'Engineering work' })
    return channel.channel.channelRef
  }

  const startTask = async (ledger: AgentTeamLedger, channelRef: AgentTeamChannelRef, actor: AgentTeamMemberActor, id: string, body: string, parentTaskRef?: AgentTeamTaskRef) =>
    withTask(committed((await ledger.sendMessage({ requestId: requestId(id), workspaceId: alpha, channelRef, body, asTask: true, ...(parentTaskRef === undefined ? {} : { parentTaskRef }), actor })).value))

  it('files a sub-task under an open parent in the same Channel and projects both lists', async () => {
    const test = await harness()
    const channelRef = await engineeringChannel(test)
    const ledger = replayLedger(test)
    const { actor } = await addLedgerMember(ledger, channelRef)
    const parent = await startTask(ledger, channelRef, actor, 'parent', 'Investigate the regression')
    const child = await startTask(ledger, channelRef, actor, 'child', 'Sub: collect stack traces', parent.task.taskRef)
    expect(child.task.parentTaskRef).toBe(parent.task.taskRef)
    expect(parent.task.parentTaskRef).toBeUndefined()

    const tasks = ledger.tasksForWorkspace({ workspaceId: alpha })
    expect(tasks.humanMemberId).toBe(AGENT_TEAM_HUMAN_MEMBER_ID)
    expect(tasks.tasks.map(row => [row.taskNumber, row.subject, row.parentTaskRef ?? null])).toEqual([
      [1, 'Investigate the regression', null],
      [2, 'Sub: collect stack traces', parent.task.taskRef],
    ])
    const watch = ledger.incompleteTasksForWatch()
    expect(watch.map(row => row.taskRef).sort()).toEqual([parent.task.taskRef, child.task.taskRef].sort())
    expect(watch.every(row => row.workspaceId === alpha)).toBe(true)

    // Claiming the child moves its derived status and names its owner without
    // touching the parent row.
    await ledger.changeClaim({ requestId: requestId('claim'), workspaceId: alpha, taskRef: child.task.taskRef,
      action: 'claim', direction: 'Implement', baseRevision: child.thread.revision, actor })
    const rows = ledger.tasksForWorkspace({ workspaceId: alpha }).tasks
    expect(rows.find(row => row.taskRef === child.task.taskRef)).toMatchObject({ status: 'in_progress', parentTaskRef: parent.task.taskRef,
      claimOwners: [expect.objectContaining({ memberId: actor.memberId })] })
    expect(rows.find(row => row.taskRef === parent.task.taskRef)?.status).toBe('todo')
    expect(ledger.incompleteTasksForWatch().find(row => row.taskRef === child.task.taskRef)?.status).toBe('in_progress')
    replayLedger(test).validate()
  })

  it('stops counting an in_review Task as watcher work while the Human list keeps showing it', async () => {
    const test = await harness()
    const channelRef = await engineeringChannel(test)
    const ledger = replayLedger(test)
    const { actor } = await addLedgerMember(ledger, channelRef)
    const task = await startTask(ledger, channelRef, actor, 'task', 'Awaiting acceptance')
    const reviewClaim = committed((await ledger.changeClaim({ requestId: requestId('review-claim'), workspaceId: alpha, taskRef: task.task.taskRef,
      action: 'claim', direction: 'reviewing it', baseRevision: task.thread.revision, actor })).value)
    committed((await ledger.changeClaim({ requestId: requestId('review-done'), workspaceId: alpha, taskRef: task.task.taskRef,
      action: 'done', claimRef: reviewClaim.claim.claimRef, baseRevision: reviewClaim.thread.revision, actor })).value)
    // in_review awaits Human acceptance, so it is open to the Human list yet
    // absent from the watcher's work set: a stopped Team must not be nudged
    // about a Task only the Human can move.
    expect(ledger.tasksForWorkspace({ workspaceId: alpha }).tasks[0]).toMatchObject({ status: 'in_review' })
    expect(ledger.incompleteTasksForWatch()).toEqual([])
    replayLedger(test).validate()
  })

  it('rejects a sub-task whose parent is unknown, cross-Channel, or closed', async () => {
    const test = await harness()
    const channelRef = await engineeringChannel(test)
    const ledger = replayLedger(test)
    const { actor } = await addLedgerMember(ledger, channelRef)
    const parent = await startTask(ledger, channelRef, actor, 'parent', 'Parent')
    await expect(ledger.sendMessage({ requestId: requestId('sub-unknown'), workspaceId: alpha, channelRef, body: 'Sub',
      asTask: true, parentTaskRef: 'task:deadbe' as never, actor })).rejects.toThrow(/unknown Task 'task:deadbe'/)
    await expect(ledger.sendMessage({ requestId: requestId('sub-taskless'), workspaceId: alpha, channelRef, body: 'Sub',
      asTask: false, parentTaskRef: parent.task.taskRef, actor })).rejects.toThrow(/parentTaskRef requires a Task creation/)

    const other = (await ledger.createChannel({ requestId: requestId('other'), workspaceId: alpha,
      name: 'audit', description: '', memberIds: [actor.memberId], actor: agentTeamHumanActor() })).value.channel
    await expect(ledger.sendMessage({ requestId: requestId('sub-cross'), workspaceId: alpha, channelRef: other.channelRef,
      body: 'Sub', asTask: true, parentTaskRef: parent.task.taskRef, actor })).rejects.toThrow(/a sub-task must live in its parent's Channel/)

    await ledger.changeTask({ requestId: requestId('close'), workspaceId: alpha, taskRef: parent.task.taskRef,
      action: 'close', baseRevision: parent.thread.revision, actor: agentTeamHumanActor() })
    await expect(ledger.sendMessage({ requestId: requestId('sub-closed'), workspaceId: alpha, channelRef, body: 'Sub',
      asTask: true, parentTaskRef: parent.task.taskRef, actor })).rejects.toThrow(/is closed; reopen it before adding sub-tasks/)
    replayLedger(test).validate()
  })

  it('resolves an abbreviated parentTaskRef and stores the full ref', async () => {
    const test = await harness()
    const channelRef = await engineeringChannel(test)
    const ledger = replayLedger(test)
    const { actor } = await addLedgerMember(ledger, channelRef)
    const parent = await startTask(ledger, channelRef, actor, 'parent', 'Parent')
    const prefix = `${parent.task.taskRef.slice(0, 'task:'.length + 6)}` as never
    const child = await startTask(ledger, channelRef, actor, 'child', 'Sub', prefix)
    expect(child.task.parentTaskRef).toBe(parent.task.taskRef)
  })

  it('replays a sub-task send idempotently and treats a different parent as a collision', async () => {
    const test = await harness()
    const channelRef = await engineeringChannel(test)
    const ledger = replayLedger(test)
    const { actor } = await addLedgerMember(ledger, channelRef)
    const first = await startTask(ledger, channelRef, actor, 'first', 'First')
    const second = await startTask(ledger, channelRef, actor, 'second', 'Second')
    const send = { requestId: requestId('sub'), workspaceId: alpha, channelRef, body: 'Sub', asTask: true, parentTaskRef: first.task.taskRef, actor }
    const child = await startTask(ledger, channelRef, actor, 'sub', 'Sub', first.task.taskRef)
    const retry = await ledger.sendMessage(send)
    expect(retry.committed).toBe(false)
    expect(retry.value.kind === 'committed' ? retry.value.task?.taskRef : undefined).toBe(child.task.taskRef)
    await expect(ledger.sendMessage({ ...send, parentTaskRef: second.task.taskRef })).rejects.toThrow(/was reused with a different operation or payload/)
    replayLedger(test).validate()
  })

  it('keeps finished statuses off the watcher list and archived Channels off the Task list', async () => {
    const test = await harness()
    const channelRef = await engineeringChannel(test)
    const ledger = replayLedger(test)
    const { actor } = await addLedgerMember(ledger, channelRef)
    const accepted = await startTask(ledger, channelRef, actor, 'accepted', 'Accepted')
    const closed = await startTask(ledger, channelRef, actor, 'closed', 'Closed')
    const archived = await startTask(ledger, channelRef, actor, 'archived', 'Archived')
    await ledger.changeTask({ requestId: requestId('accept'), workspaceId: alpha, taskRef: accepted.task.taskRef,
      action: 'accept', baseRevision: accepted.thread.revision, actor: agentTeamHumanActor() })
    await ledger.changeTask({ requestId: requestId('close'), workspaceId: alpha, taskRef: closed.task.taskRef,
      action: 'close', baseRevision: closed.thread.revision, actor: agentTeamHumanActor() })

    const before = ledger.tasksForWorkspace({ workspaceId: alpha }).tasks
    expect(before.map(row => row.status)).toEqual(['done', 'closed', 'todo'])
    expect(ledger.incompleteTasksForWatch().map(row => row.taskRef)).toEqual([archived.task.taskRef])

    await ledger.archiveChannel({ requestId: requestId('ch-arch'), workspaceId: alpha, channelRef, actor: agentTeamHumanActor() })
    expect(ledger.tasksForWorkspace({ workspaceId: alpha }).tasks).toEqual([])
    expect(ledger.incompleteTasksForWatch()).toEqual([])
    replayLedger(test).validate()
  })

  it('projects a Member finished directions and completed tasks, never its open or untouched work', async () => {
    const test = await harness()
    const channelRef = await engineeringChannel(test)
    const ledger = replayLedger(test)
    const { actor } = await addLedgerMember(ledger, channelRef)
    const accepted = await startTask(ledger, channelRef, actor, 'accepted', 'Ship the parser')
    const closed = await startTask(ledger, channelRef, actor, 'closed', 'Retire the old flag')
    const active = await startTask(ledger, channelRef, actor, 'active', 'Still in flight')
    await startTask(ledger, channelRef, actor, 'untouched', 'Never claimed')
    // Before any Claim the Member has authored every Thread but finished none:
    // participation counts what it touched, the finished and completed slices
    // stay empty.
    expect(ledger.completedWorkForMember(actor.memberId)).toMatchObject({
      finishedDirections: [], completedTasks: [], participatedThreadCount: 4,
    })

    const finishClaim = async (task: Awaited<ReturnType<typeof startTask>>, direction: string) => {
      const claimed = committed((await ledger.changeClaim({ requestId: requestId(`claim:${direction}`), workspaceId: alpha,
        taskRef: task.task.taskRef, action: 'claim', direction, baseRevision: task.thread.revision, actor })).value)
      committed((await ledger.changeClaim({ requestId: requestId(`done:${direction}`), workspaceId: alpha, taskRef: task.task.taskRef,
        action: 'done', claimRef: claimed.claim.claimRef, baseRevision: claimed.thread.revision, actor })).value)
    }
    await finishClaim(accepted, 'Implement parsing')
    await finishClaim(closed, 'Retire the flag')
    // The third Task keeps only an active Claim and the fourth stayed
    // untouched, so neither contributes finished or completed work.
    await ledger.changeClaim({ requestId: requestId('claim-active'), workspaceId: alpha, taskRef: active.task.taskRef,
      action: 'claim', direction: 'Keep probing', baseRevision: active.thread.revision, actor })
    // A done Claim is finished work wherever its Task landed; the Human then
    // resolves the first as accepted and the second as closed.
    await ledger.changeTasks({ requestId: requestId('resolve-accepted'), workspaceId: alpha,
      taskRefs: [accepted.task.taskRef], action: 'accept', actor: agentTeamHumanActor() })
    await ledger.changeTasks({ requestId: requestId('resolve-closed'), workspaceId: alpha,
      taskRefs: [closed.task.taskRef], action: 'close', actor: agentTeamHumanActor() })

    const work = ledger.completedWorkForMember(actor.memberId)
    expect(work.finishedDirections.map(row => [row.taskNumber, row.direction, row.subject])).toEqual([
      [1, 'Implement parsing', 'Ship the parser'],
      [2, 'Retire the flag', 'Retire the old flag'],
    ])
    expect(work.completedTasks.map(row => [row.taskNumber, row.resolution, row.subject])).toEqual([
      [1, 'accepted', 'Ship the parser'],
      [2, 'closed', 'Retire the old flag'],
    ])
    expect(work.participatedThreadCount).toBe(4)
    replayLedger(test).validate()
  })

  it('designates the Team leader, keeps it across absent edits, and replays the designation', async () => {
    const test = await harness()
    const channelRef = await engineeringChannel(test)
    const ledger = replayLedger(test)
    const { member } = await addLedgerMember(ledger, channelRef)
    const base = { memberId: member.memberId, handle: member.handle, description: member.description, actor: agentTeamHumanActor() }
    expect((await ledger.updateMember({ ...base, requestId: requestId('designate'), leader: true })).value.member.leader).toBe(true)
    // An edit that omits the flag keeps the stored designation, unlike model
    // and capabilities whose absence clears their override.
    expect((await ledger.updateMember({ ...base, requestId: requestId('rename'), description: 'Updated description' })).value.member.leader).toBe(true)
    expect((await ledger.updateMember({ ...base, requestId: requestId('clear'), leader: false })).value.member.leader).toBe(false)
    await ledger.updateMember({ ...base, requestId: requestId('redesignate'), leader: true })
    expect(replayLedger(test).getMember(member.memberId)?.leader).toBe(true)
    replayLedger(test).validate()
  })

  it('resolves a batch of Tasks in one turn without demanding Thread reads', async () => {
    const test = await harness()
    const channelRef = await engineeringChannel(test)
    const ledger = replayLedger(test)
    const { actor } = await addLedgerMember(ledger, channelRef)
    const first = await startTask(ledger, channelRef, actor, 'batch-1', 'First')
    const second = await startTask(ledger, channelRef, actor, 'batch-2', 'Second')
    // The Human never read either Thread: the batch selection over the Host's
    // own Task list is its own intent, so unread work does not defer it.
    const batch = await ledger.changeTasks({ requestId: requestId('batch'), workspaceId: alpha,
      taskRefs: [first.task.taskRef, second.task.taskRef], action: 'accept', actor: agentTeamHumanActor() })
    expect(batch.committed).toBe(true)
    expect(batch.value.outcomes.map(outcome => outcome.kind)).toEqual(['committed', 'committed'])
    expect(ledger.tasksForWorkspace({ workspaceId: alpha }).tasks.map(row => row.status)).toEqual(['done', 'done'])
    expect(ledger.incompleteTasksForWatch()).toEqual([])
    replayLedger(test).validate()
  })

  it('reopens a batch of terminal Tasks without demanding Thread reads', async () => {
    const test = await harness()
    const channelRef = await engineeringChannel(test)
    const ledger = replayLedger(test)
    const { actor } = await addLedgerMember(ledger, channelRef)
    const first = await startTask(ledger, channelRef, actor, 'reopen-1', 'First')
    const second = await startTask(ledger, channelRef, actor, 'reopen-2', 'Second')
    await ledger.changeTasks({ requestId: requestId('accept-for-reopen'), workspaceId: alpha,
      taskRefs: [first.task.taskRef, second.task.taskRef], action: 'accept', actor: agentTeamHumanActor() })
    const reopened = await ledger.changeTasks({ requestId: requestId('batch-reopen'), workspaceId: alpha,
      taskRefs: [first.task.taskRef, second.task.taskRef], action: 'reopen', actor: agentTeamHumanActor() })
    expect(reopened.committed).toBe(true)
    expect(reopened.value.outcomes.map(outcome => outcome.kind)).toEqual(['committed', 'committed'])
    expect(ledger.tasksForWorkspace({ workspaceId: alpha }).tasks.map(row => row.status)).toEqual(['todo', 'todo'])
    // Reopening open standing is the batch's already-resolved arm, not a refusal.
    const idempotent = await ledger.changeTasks({ requestId: requestId('batch-reopen-open'), workspaceId: alpha,
      taskRefs: [first.task.taskRef], action: 'reopen', actor: agentTeamHumanActor() })
    expect(idempotent.value.outcomes.map(outcome => outcome.kind)).toEqual(['already_resolved'])
    replayLedger(test).validate()
  })

  it('reports refused Tasks in the batch without blocking the rest', async () => {
    const test = await harness()
    const channelRef = await engineeringChannel(test)
    const ledger = replayLedger(test)
    const { actor } = await addLedgerMember(ledger, channelRef)
    const resolved = await startTask(ledger, channelRef, actor, 'resolved', 'Already accepted')
    await ledger.changeTask({ requestId: requestId('accept-one'), workspaceId: alpha, taskRef: resolved.task.taskRef,
      action: 'accept', baseRevision: resolved.thread.revision, actor: agentTeamHumanActor() })
    const kept = await startTask(ledger, channelRef, actor, 'kept', 'Still open')
    const unknown = 'task:00000000-0000-4000-8000-000000000000' as AgentTeamTaskRef
    const batch = await ledger.changeTasks({ requestId: requestId('batch-mixed'), workspaceId: alpha,
      taskRefs: [resolved.task.taskRef, unknown, kept.task.taskRef], action: 'accept', actor: agentTeamHumanActor() })
    expect(batch.value.outcomes.map(outcome => outcome.kind)).toEqual(['already_resolved', 'failed', 'committed'])
    const refused = batch.value.outcomes.find(outcome => outcome.kind === 'failed')
    expect(refused !== undefined && refused.reason).toMatch(/unknown Task ref/)
    expect(ledger.tasksForWorkspace({ workspaceId: alpha }).tasks.map(row => row.status)).toEqual(['done', 'done'])
    replayLedger(test).validate()
  })

  it('replays a retried batch idempotently and rejects a reused batch id with a different action', async () => {
    const test = await harness()
    const channelRef = await engineeringChannel(test)
    const ledger = replayLedger(test)
    const { actor } = await addLedgerMember(ledger, channelRef)
    const first = await startTask(ledger, channelRef, actor, 'retry-1', 'First')
    const second = await startTask(ledger, channelRef, actor, 'retry-2', 'Second')
    const batchRequest = { requestId: requestId('batch-retry'), workspaceId: alpha,
      taskRefs: [first.task.taskRef, second.task.taskRef], action: 'accept' as const, actor: agentTeamHumanActor() }
    await ledger.changeTasks(batchRequest)
    const position = ledger.positionInWorkspace(alpha)
    const retry = await ledger.changeTasks(batchRequest)
    expect(retry.committed).toBe(false)
    expect(retry.value.outcomes.map(outcome => outcome.kind)).toEqual(['committed', 'committed'])
    // A replay commits no new operations: the per-Workspace position is unmoved.
    expect(ledger.positionInWorkspace(alpha)).toBe(position)
    expect(ledger.incompleteTasksForWatch()).toEqual([])
    await expect(ledger.changeTasks({ ...batchRequest, action: 'close' })).rejects.toThrow(/was reused with a different operation or payload/)
    replayLedger(test).validate()
  })
})

describe('AgentTeam per-Workspace durable position', () => {
  it('attributes committed operations to their Workspace and replays the counts', async () => {
    const test = await harness(new MemoryMediaPool(), [alpha, beta])
    const ledger = replayLedger(test)
    const { member, actor } = await addLedgerMember(ledger, undefined)
    // Member lifecycle records count under the Member's default Workspace.
    expect(ledger.positionInWorkspace(alpha)).toBe(1)
    expect(ledger.positionInWorkspace(beta)).toBe(0)

    const alphaChannel = (await ledger.createChannel({ requestId: requestId('ch-a'), workspaceId: alpha, name: 'a', description: '', memberIds: [member.memberId], actor: agentTeamHumanActor() })).value.channel
    await ledger.sendMessage({ requestId: requestId('msg-a'), workspaceId: alpha, channelRef: alphaChannel.channelRef, body: 'A', asTask: false, actor })
    // channel-created and message-sent both carry data.workspaceId = alpha.
    expect(ledger.positionInWorkspace(alpha)).toBe(3)
    expect(ledger.positionInWorkspace(beta)).toBe(0)

    // joinWorkspace counts under beta (its own data.workspaceId).
    await ledger.joinWorkspace({ requestId: requestId('join-beta'), workspaceId: beta, memberId: member.memberId, actor: agentTeamHumanActor() })
    expect(ledger.positionInWorkspace(beta)).toBe(1)
    // A member edit counts under the Member's default Workspace, not beta.
    await ledger.updateMember({ requestId: requestId('upd'), memberId: member.memberId, handle: member.handle, description: 'updated', actor: agentTeamHumanActor() })
    expect(ledger.positionInWorkspace(alpha)).toBe(4)
    expect(ledger.positionInWorkspace(beta)).toBe(1)

    // Replay rebuilds identical counts (no separate durable store).
    const replay = replayLedger(test)
    expect(replay.positionInWorkspace(alpha)).toBe(ledger.positionInWorkspace(alpha))
    expect(replay.positionInWorkspace(beta)).toBe(ledger.positionInWorkspace(beta))
    replay.validate()
  })
})

describe('AgentTeam Team Assistant actor', () => {
  it('delivers a system notice in its own voice, waking the @human mention it could never carry before', async () => {
    const test = await harness()
    const ledger = replayLedger(test)
    const channel = (await ledger.createChannel({ requestId: requestId('channel'), workspaceId: alpha, name: 'ops', description: '', memberIds: [], actor: agentTeamHumanActor() })).value.channel
    const sent = committed((await ledger.sendMessage({ requestId: requestId('notice'), workspaceId: alpha,
      channelRef: channel.channelRef, body: `Supervision retirement — @${AGENT_TEAM_HUMAN_HANDLE} please reassign the items.`, asTask: false, actor: agentTeamAssistantActor() })).value)
    expect(sent.message.sender).toBe(AGENT_TEAM_ASSISTANT_MEMBER_ID)
    expect(sent.directMarkers).toEqual([expect.objectContaining({ memberId: AGENT_TEAM_HUMAN_MEMBER_ID })])
    // The direct mention puts the ask on the Human's Inbox like any other
    // addressed Message — the reason these notices stopped riding Human voice.
    const inbox = ledger.inbox(agentTeamHumanActor(), { workspaceId: alpha })
    expect(inbox.totalDirectCount).toBe(1)
    // The assistant-voice operation replays exactly like any other Message.
    const replay = replayLedger(test)
    expect(replay.threadHistory(agentTeamHumanActor(), { workspaceId: alpha, threadRef: sent.message.threadRef }).facts[0])
      .toMatchObject({ kind: 'message', message: { sender: AGENT_TEAM_ASSISTANT_MEMBER_ID } })
    replay.validate()
  })

  it('is a speak-only authority: admin and reply lanes refuse it, and a forged identity fails', async () => {
    const test = await harness()
    const ledger = replayLedger(test)
    const { member } = await addLedgerMember(ledger, undefined)
    const channel = (await ledger.createChannel({ requestId: requestId('channel'), workspaceId: alpha, name: 'ops', description: '', memberIds: [member.memberId], actor: agentTeamHumanActor() })).value.channel
    await expect(ledger.createChannel({ requestId: requestId('forge-channel'), workspaceId: alpha, name: 'x', description: '', memberIds: [], actor: agentTeamAssistantActor() as never })).rejects.toThrow(/lacks Human authority/)
    const started = withTask(committed((await ledger.sendMessage({ requestId: requestId('start'), workspaceId: alpha, channelRef: channel.channelRef, body: 'Work', asTask: true, actor: { kind: 'member', memberId: member.memberId, handle: member.handle } })).value))
    await expect(ledger.reply({ requestId: requestId('forge-reply'), workspaceId: alpha, taskRef: started.task.taskRef,
      baseRevision: started.thread.revision, body: 'reply', actor: agentTeamAssistantActor() as never })).rejects.toThrow(/unknown Agent Member/)
    await expect(ledger.sendMessage({ requestId: requestId('forge-id'), workspaceId: alpha, channelRef: channel.channelRef,
      body: 'forged', asTask: false, actor: { kind: 'assistant', memberId: 'member:human' as never, handle: 'Team Assistant' } })).rejects.toThrow(/lacks Team Assistant authority/)
  })

  it('reserves its handle against the Member @ namespace', async () => {
    const test = await harness()
    const ledger = replayLedger(test)
    await expect(addLedgerMember(ledger, undefined, 'member:impostor', '', 'Team Assistant')).rejects.toThrow(/collides with the Team Assistant/)
    await expect(addLedgerMember(ledger, undefined, 'member:impostor-2', '', 'team assistant')).rejects.toThrow(/collides with the Team Assistant/)
  })
})
describe('AgentTeam leader Member watch', () => {
  // The Channel must exist before the replay: a replayed ledger only sees the
  // records already in the table.
  const designWatch = async (test: TeamHarness) => {
    const channel = (await test.ctx.agentTeam.createChannel({ requestId: requestId(`channel:${crypto.randomUUID()}`), workspaceId: alpha, name: 'watch', description: 'Watch work' })).channel.channelRef
    const ledger = replayLedger(test)
    const leaderMember = await addLedgerMember(ledger, channel, 'member:leader', 'Leader', 'leader')
    const target = await addLedgerMember(ledger, channel, 'member:watched', 'Watched', 'watched')
    await ledger.updateMember({ requestId: requestId('designate-leader'), memberId: leaderMember.member.memberId,
      handle: leaderMember.member.handle, description: leaderMember.member.description, actor: agentTeamHumanActor(), leader: true })
    return { ledger, channel, leader: leaderMember.actor, target }
  }

  it('lets the Leader place, retune, list and cancel one durable watch', async () => {
    const test = await harness()
    const { ledger, leader, target } = await designWatch(test)
    const placed = (await ledger.watchMember({ requestId: requestId('watch-1'), workspaceId: alpha,
      memberId: target.member.memberId, actor: leader })).value
    expect(placed.watch).toMatchObject({ leaderMemberId: leader.memberId, memberId: target.member.memberId, workspaceId: alpha,
      intervalMinutes: 10, stalledMinutes: 5 })
    expect(placed.receipt.sequence).toBeGreaterThan(0)
    expect(ledger.watchesForLeader(leader.memberId, alpha)).toEqual([placed.watch])
    expect(ledger.activeWatches()).toEqual([placed.watch])
    // Retuning the same pair replaces the slot instead of stacking a second watch.
    const retuned = (await ledger.watchMember({ requestId: requestId('watch-2'), workspaceId: alpha,
      memberId: target.member.memberId, intervalMinutes: 30, stalledMinutes: 15, actor: leader })).value
    expect(retuned.watch.intervalMinutes).toBe(30)
    expect(retuned.watch.watchRef).not.toBe(placed.watch.watchRef)
    expect(ledger.watchesForLeader(leader.memberId, alpha)).toEqual([retuned.watch])
    expect(ledger.activeWatches()).toEqual([retuned.watch])
    // A cancelled watch leaves the durable read entirely.
    const stopped = (await ledger.unwatchMember({ requestId: requestId('unwatch-1'), workspaceId: alpha,
      watchRef: retuned.watch.watchRef, actor: leader })).value
    expect(stopped).toMatchObject({ watchRef: retuned.watch.watchRef, memberId: target.member.memberId })
    expect(ledger.watchesForLeader(leader.memberId, alpha)).toEqual([])
    expect(ledger.activeWatches()).toEqual([])
    // The replay of the same records reaches the same projection.
    const replay = replayLedger(test)
    expect(replay.activeWatches()).toEqual([])
    replay.validate()
  })

  it('keeps the watch across a restart and reports it from the replayed ledger', async () => {
    const test = await harness()
    const { ledger, leader, target } = await designWatch(test)
    const placed = (await ledger.watchMember({ requestId: requestId('watch-restart'), workspaceId: alpha,
      memberId: target.member.memberId, intervalMinutes: 20, stalledMinutes: 8, actor: leader })).value
    // A second ledger over the same records reads the standing watch back.
    const replay = replayLedger(test)
    expect(replay.activeWatches()).toEqual([placed.watch])
    expect(replay.watchesForLeader(leader.memberId, alpha)).toEqual([placed.watch])
    replay.validate()
  })

  it('retires the standing watch when the watched Member is suspended, archived, or removed', async () => {
    const test = await harness()
    const { ledger, leader, target } = await designWatch(test)
    const placed = (await ledger.watchMember({ requestId: requestId('watch-suspend'), workspaceId: alpha,
      memberId: target.member.memberId, actor: leader })).value
    expect(ledger.activeWatches()).toEqual([placed.watch])
    // Suspension is the same departure from the enabled set starting a watch
    // refused: the standing instruction retires with it, projection-side.
    await ledger.suspendMember({ requestId: requestId('suspend-watched'), memberId: target.member.memberId, actor: agentTeamHumanActor() })
    expect(ledger.activeWatches()).toEqual([])
    // The Leader's own listing is the read that tells it; the retired ref is
    // not a watch anyone can cancel a second time.
    expect(ledger.watchesForLeader(leader.memberId, alpha)).toEqual([])
    await expect(ledger.unwatchMember({ requestId: requestId('stop-retired'), workspaceId: alpha,
      watchRef: placed.watch.watchRef, actor: leader })).rejects.toThrow(/unknown Member watch/)
    // Resume does not resurrect: re-watching is the Leader's own call.
    await ledger.resumeMember({ requestId: requestId('resume-watched'), memberId: target.member.memberId, actor: agentTeamHumanActor() })
    expect(ledger.activeWatches()).toEqual([])
    const reopened = (await ledger.watchMember({ requestId: requestId('watch-archive'), workspaceId: alpha,
      memberId: target.member.memberId, actor: leader })).value
    await ledger.archiveMember({ requestId: requestId('archive-watched'), memberId: target.member.memberId, actor: agentTeamHumanActor() })
    expect(ledger.activeWatches()).toEqual([])
    await ledger.removeMember({ requestId: requestId('remove-watched'), memberId: target.member.memberId, actor: agentTeamHumanActor() })
    expect(ledger.activeWatches()).toEqual([])
    const replay = replayLedger(test)
    expect(replay.activeWatches()).toEqual([])
    replay.validate()
  })

  it("retires every watch naming the Leader that left, on either side of the pair", async () => {
    const test = await harness()
    const { ledger, leader, target } = await designWatch(test)
    await ledger.watchMember({ requestId: requestId('watch-leader-gone'), workspaceId: alpha,
      memberId: target.member.memberId, actor: leader })
    expect(ledger.activeWatches()).toHaveLength(1)
    // Nobody is left to hear the reports: the Leader's own departure retires
    // the watches it placed, exactly like the target's.
    await ledger.removeMember({ requestId: requestId('remove-leader'), memberId: leader.memberId, actor: agentTeamHumanActor() })
    expect(ledger.activeWatches()).toEqual([])
    const replay = replayLedger(test)
    expect(replay.activeWatches()).toEqual([])
    replay.validate()
  })

  it('refuses a watch from anyone but the Leader, over itself, or over a non-Agent', async () => {
    const test = await harness()
    const { ledger, leader, target } = await designWatch(test)
    const member = await addLedgerMember(ledger, undefined, 'member:plain', 'Plain', 'plain')
    await expect(ledger.watchMember({ requestId: requestId('not-leader'), workspaceId: alpha,
      memberId: target.member.memberId, actor: member.actor })).rejects.toThrow(/only the Team Leader can watch Members/)
    await expect(ledger.watchMember({ requestId: requestId('human-leader'), workspaceId: alpha,
      memberId: target.member.memberId, actor: agentTeamHumanActor() as never })).rejects.toThrow(/requires Member authority/)
    await expect(ledger.watchMember({ requestId: requestId('self-watch'), workspaceId: alpha,
      memberId: leader.memberId, actor: leader })).rejects.toThrow(/the Leader cannot watch itself/)
    await expect(ledger.watchMember({ requestId: requestId('human-target'), workspaceId: alpha,
      memberId: AGENT_TEAM_HUMAN_MEMBER_ID, actor: leader })).rejects.toThrow(/watch target must be an Agent Member/)
    await expect(ledger.watchMember({ requestId: requestId('unknown-target'), workspaceId: alpha,
      memberId: 'member:nobody' as never, actor: leader })).rejects.toThrow(/unknown Agent Member/)
    await expect(ledger.watchMember({ requestId: requestId('bad-interval'), workspaceId: alpha,
      memberId: target.member.memberId, intervalMinutes: 0, actor: leader })).rejects.toThrow(/intervalMinutes must be an integer between 1 and 240/)
    await expect(ledger.watchMember({ requestId: requestId('bad-stalled'), workspaceId: alpha,
      memberId: target.member.memberId, stalledMinutes: 241, actor: leader })).rejects.toThrow(/stalledMinutes must be an integer between 1 and 240/)
    // Only the watching Leader may cancel, and only its own watch.
    const placed = (await ledger.watchMember({ requestId: requestId('watch-owner'), workspaceId: alpha,
      memberId: target.member.memberId, actor: leader })).value
    await expect(ledger.unwatchMember({ requestId: requestId('stranger-stop'), workspaceId: alpha,
      watchRef: placed.watch.watchRef, actor: member.actor })).rejects.toThrow(/only the Team Leader can watch Members/)
    await expect(ledger.unwatchMember({ requestId: requestId('unknown-stop'), workspaceId: alpha,
      watchRef: 'watch:nobody' as never, actor: leader })).rejects.toThrow(/unknown Member watch/)
    await expect(ledger.unwatchMember({ requestId: requestId('blank-reason'), workspaceId: alpha,
      watchRef: placed.watch.watchRef, reason: '   ', actor: leader })).rejects.toThrow(/cancellation reason must not be empty/)
  })

  it('replays one watch request idempotently and rejects a second request that disagrees', async () => {
    const test = await harness()
    const { ledger, leader, target } = await designWatch(test)
    const request = { requestId: requestId('watch-replay'), workspaceId: alpha, memberId: target.member.memberId, actor: leader }
    const first = await ledger.watchMember(request)
    const again = await ledger.watchMember(request)
    expect(first.committed).toBe(true)
    expect(again.committed).toBe(false)
    expect(again.value.watch.watchRef).toBe(first.value.watch.watchRef)
    expect(ledger.activeWatches()).toHaveLength(1)
    await expect(ledger.watchMember({ ...request, intervalMinutes: 45 })).rejects.toThrow(/request id .* reused/)
    const stopRequest = { requestId: requestId('unwatch-replay'), workspaceId: alpha, watchRef: first.value.watch.watchRef, actor: leader }
    expect((await ledger.unwatchMember(stopRequest)).committed).toBe(true)
    expect((await ledger.unwatchMember(stopRequest)).value.memberId).toBe(target.member.memberId)
    await expect(ledger.unwatchMember({ ...stopRequest, reason: 'later' })).rejects.toThrow(/request id .* reused/)
  })

  it('rejects a forged watch record at replay', async () => {
    const test = await harness()
    const { ledger, leader, target } = await designWatch(test)
    await ledger.watchMember({ requestId: requestId('watch-forge'), workspaceId: alpha, memberId: target.member.memberId, actor: leader })
    const records = [...test.facility.get('agent_team')!.table('operations').entries()]
    const forge = async (mutate: (operation: AgentTeamOperation) => AgentTeamOperation) => {
      const tampered = records.map(([id, operation]) => [id, mutate(operation as AgentTeamOperation)] as [string, unknown])
      await expect(harness(storedPool(tampered))).rejects.toThrow(/invalid Member watch/)
    }
    // A watch stamped by a non-leader actor.
    await forge(operation => operation.kind !== 'team/member-watch-started' ? operation : {
      ...operation,
      actor: { kind: 'member', memberId: target.member.memberId, handle: target.member.handle },
    })
    // A watch whose stamping does not match its own operation.
    await forge(operation => operation.kind !== 'team/member-watch-started' ? operation : {
      ...operation,
      data: { ...operation.data, watch: { ...operation.data.watch, startedSequence: 99 } },
    })
  })

  it('pins backup LLM routes, replaces and clears them, and preserves them across a renewal', async () => {
    const test = await harness()
    const channel = await test.ctx.agentTeam.createChannel({ requestId: requestId('channel'), workspaceId: alpha, name: 'engineering', description: 'Engineering work' })
    const ledger = replayLedger(test)
    const { member } = await addLedgerMember(ledger, channel.channel.channelRef)
    const base = { memberId: member.memberId, handle: member.handle, description: member.description, actor: agentTeamHumanActor() }
    const primary = { provider: 'deepseek', model: 'deepseek-flash' }
    const backupOne = { provider: 'qwen', model: 'qwen3.8-flash' }
    const backupTwo = { provider: 'qwen', model: 'qwen3.8-27b' }
    const pinned = await ledger.updateMember({ ...base, requestId: requestId('pin-fallbacks'), model: primary, modelFallbacks: [backupOne, backupTwo] })
    expect(pinned.value.member.modelFallbacks).toEqual([backupOne, backupTwo])
    // An edit that omits the list clears the pin (absent-clears, like model).
    const cleared = await ledger.updateMember({ ...base, requestId: requestId('clear-fallbacks'), model: primary })
    expect(cleared.value.member.modelFallbacks).toBeUndefined()
    // A backup repeating the primary is refused: it would "fail over" onto the
    // route that just failed.
    await expect(ledger.updateMember({ ...base, requestId: requestId('dup-primary'), model: primary, modelFallbacks: [primary] })).rejects.toThrow(/must differ from the primary/)
    await expect(ledger.updateMember({ ...base, requestId: requestId('dup-entry'), model: primary, modelFallbacks: [backupOne, backupOne] })).rejects.toThrow(/must be distinct/)
    // Re-pin, then renew the Session: the failover pin is a durable fact the
    // renewal must carry unchanged.
    await ledger.updateMember({ ...base, requestId: requestId('re-pin'), model: primary, modelFallbacks: [backupOne, backupTwo] })
    const renewed = await ledger.renewMemberSession({ requestId: requestId('renew-fallbacks'), memberId: member.memberId, workspaceId: alpha, actor: agentTeamHumanActor(), sessionId: SessionId(`session:renewed-${crypto.randomUUID()}`) })
    expect(renewed.value.member.modelFallbacks).toEqual([backupOne, backupTwo])
    expect(renewed.value.member.sessionId).not.toBe(member.sessionId)
    expect(replayLedger(test).getMember(member.memberId)?.modelFallbacks).toEqual([backupOne, backupTwo])
    replayLedger(test).validate()
  })
})

describe('AgentTeam Member model schedule', () => {
  const deepseek = { provider: 'deepseek', model: 'deepseek-flash' }
  const qwen = { provider: 'qwen', model: 'qwen3.8-flash' }

  it('stores a schedule through addMember, edits it absent-clears, and keeps the applied route across plain edits', async () => {
    const test = await harness()
    const ledger = replayLedger(test)
    const added = await ledger.addMember({
      requestId: requestId('add-scheduled'), actor: agentTeamHumanActor(), workspaceId: alpha,
      handle: 'worker', description: 'Day-shift Agent', presetId: 'team-member', channelRefs: [],
      member: {
        memberId: 'member:scheduled' as never, sessionId: SessionId('session:scheduled'), workspaceId: alpha,
        handle: 'worker', description: 'Day-shift Agent', presetId: 'team-member', privateMemoryPath: '/tmp/scheduled', state: 'enabled',
        modelSchedule: { enabled: true, windows: [{ start: '09:00', end: '18:00', selection: deepseek }, { start: '18:00', end: '23:00', selection: qwen }] },
      } as AgentTeamAgentMember,
    })
    expect(added.value.member.modelSchedule).toEqual({ enabled: true, windows: [{ start: '09:00', end: '18:00', selection: deepseek }, { start: '18:00', end: '23:00', selection: qwen }] })
    const base = { handle: 'worker', description: 'Day-shift Agent', actor: agentTeamHumanActor() }
    // A schedule edit echoes intent; omitting the field clears it (absent-clears, like `model`).
    const retuned = await ledger.updateMember({ ...base, requestId: requestId('schedule-retune'), memberId: 'member:scheduled' as never, modelSchedule: { enabled: false, windows: [{ start: '22:00', end: '06:00', selection: deepseek }] } })
    expect(retuned.value.member.modelSchedule).toEqual({ enabled: false, windows: [{ start: '22:00', end: '06:00', selection: deepseek }] })
    // The applied route is monitor-owned: a plain Human edit carries it unchanged.
    const applied = await ledger.scheduleMemberModel({ requestId: requestId('apply-qwen'), memberId: 'member:scheduled' as never, selection: qwen, actor: agentTeamHumanActor() })
    expect(applied.value.member.scheduledModel).toEqual(qwen)
    await ledger.updateMember({ ...base, requestId: requestId('plain-edit'), memberId: 'member:scheduled' as never })
    expect(ledger.getMember('member:scheduled' as never)?.scheduledModel).toEqual(qwen)
    const cleared = await ledger.updateMember({ ...base, requestId: requestId('schedule-clear'), memberId: 'member:scheduled' as never })
    expect(cleared.value.member.modelSchedule).toBeUndefined()
    expect(cleared.value.member.scheduledModel).toEqual(qwen)
    const replay = replayLedger(test)
    expect(replay.getMember('member:scheduled' as never)?.modelSchedule).toBeUndefined()
    expect(replay.getMember('member:scheduled' as never)?.scheduledModel).toEqual(qwen)
    replay.validate()
  })

  it('rejects malformed schedules at the commit gate', async () => {
    const test = await harness()
    const ledger = replayLedger(test)
    const { member } = await addLedgerMember(ledger, undefined, 'member:strict', 'strict')
    const base = { handle: member.handle, description: member.description, actor: agentTeamHumanActor(), memberId: member.memberId }
    const windowOf = (start: string, end: string) => ({ start, end, selection: deepseek })
    await expect(ledger.updateMember({ ...base, requestId: requestId('bad-time'), modelSchedule: { enabled: true, windows: [windowOf('9:00', '18:00')] } })).rejects.toThrow(/HH:MM/)
    await expect(ledger.updateMember({ ...base, requestId: requestId('degenerate'), modelSchedule: { enabled: true, windows: [windowOf('09:00', '09:00')] } })).rejects.toThrow(/must not equal/)
    await expect(ledger.updateMember({ ...base, requestId: requestId('too-many'), modelSchedule: { enabled: true, windows: Array.from({ length: 7 }, (_unused, i) => windowOf(`${String(i).padStart(2, '0')}:00`, `${String(i).padStart(2, '0')}:30`)) } })).rejects.toThrow(/at most 6/)
  })

  it('stores a stop schedule through a member edit, edits it absent-clears, and replays it', async () => {
    const test = await harness()
    const ledger = replayLedger(test)
    const { member } = await addLedgerMember(ledger, undefined, 'member:stop-sched', 'stop-sched')
    const base = { handle: member.handle, description: member.description, actor: agentTeamHumanActor(), memberId: member.memberId }
    const night = { enabled: true, windows: [{ start: '22:00', end: '06:00' }] }
    const stored = await ledger.updateMember({ ...base, requestId: requestId('stop-store'), stopSchedule: night })
    expect(stored.value.member.stopSchedule).toEqual(night)
    // An absent field clears the stored intent, like `modelSchedule`.
    const cleared = await ledger.updateMember({ ...base, requestId: requestId('stop-clear') })
    expect(cleared.value.member.stopSchedule).toBeUndefined()
    await ledger.updateMember({ ...base, requestId: requestId('stop-restore'), stopSchedule: night })
    const replay = replayLedger(test)
    expect(replay.getMember('member:stop-sched' as never)?.stopSchedule).toEqual(night)
    replay.validate()
  })

  it('rejects malformed stop schedules at the commit gate and collides a differing retry', async () => {
    const test = await harness()
    const ledger = replayLedger(test)
    const { member } = await addLedgerMember(ledger, undefined, 'member:stop-strict', 'stop-strict')
    const base = { handle: member.handle, description: member.description, actor: agentTeamHumanActor(), memberId: member.memberId }
    await expect(ledger.updateMember({ ...base, requestId: requestId('stop-bad-time'), stopSchedule: { enabled: true, windows: [{ start: '9:00', end: '18:00' }] } })).rejects.toThrow(/HH:MM/)
    await expect(ledger.updateMember({ ...base, requestId: requestId('stop-degenerate'), stopSchedule: { enabled: true, windows: [{ start: '09:00', end: '09:00' }] } })).rejects.toThrow(/must not equal/)
    await expect(ledger.updateMember({ ...base, requestId: requestId('stop-too-many'), stopSchedule: { enabled: true, windows: Array.from({ length: 7 }, (_unused, i) => ({ start: `${String(i).padStart(2, '0')}:00`, end: `${String(i).padStart(2, '0')}:30` })) } })).rejects.toThrow(/at most 6/)
    const day = { enabled: true, windows: [{ start: '09:00', end: '18:00' }] }
    const night = { enabled: true, windows: [{ start: '22:00', end: '06:00' }] }
    await ledger.updateMember({ ...base, requestId: requestId('stop-edit-once'), stopSchedule: day })
    await ledger.updateMember({ ...base, requestId: requestId('stop-edit-once'), stopSchedule: day }) // idempotent replay
    await expect(ledger.updateMember({ ...base, requestId: requestId('stop-edit-once'), stopSchedule: night })).rejects.toThrow(/reused with a different/)
  })

  it('stores every recurrence kind on both schedules, freezes them, and replays them intact', async () => {
    const test = await harness()
    const ledger = replayLedger(test)
    const { member } = await addLedgerMember(ledger, undefined, 'member:recurring', 'recurring')
    const base = { handle: member.handle, description: member.description, actor: agentTeamHumanActor(), memberId: member.memberId }
    const patterns = [
      { kind: 'daily' },
      { kind: 'workdays' },
      { kind: 'everyDays', intervalDays: 3, anchorDate: '2026-11-03' },
      { kind: 'weekly', weekdays: [1, 3, 5] },
      { kind: 'monthly', dayOfMonth: 31 },
      { kind: 'yearly', month: 2, day: 29 },
    ] as const
    const stored = await ledger.updateMember({
      ...base, requestId: requestId('recurring-store'),
      modelSchedule: { enabled: true, windows: patterns.map(pattern => ({ start: '09:00', end: '18:00', selection: deepseek, recurrence: pattern })) },
      stopSchedule: { enabled: true, windows: patterns.map(pattern => ({ start: '22:00', end: '06:00', recurrence: pattern })) },
    })
    const weekly = stored.value.member.modelSchedule?.windows.find(entry => entry.recurrence?.kind === 'weekly')?.recurrence
    expect(weekly).toEqual({ kind: 'weekly', weekdays: [1, 3, 5] })
    expect(Object.isFrozen(stored.value.member.modelSchedule?.windows)).toBe(true)
    expect(Object.isFrozen(weekly)).toBe(true)
    expect(Object.isFrozen((weekly as { weekdays: readonly number[] }).weekdays)).toBe(true)
    const replay = replayLedger(test)
    const replayed = replay.getMember('member:recurring' as never)
    expect(replayed?.modelSchedule?.windows.map(entry => entry.recurrence)).toEqual(patterns)
    expect(replayed?.stopSchedule?.windows.map(entry => entry.recurrence)).toEqual(patterns)
    replay.validate()
  })

  it('rejects impossible recurrences at the commit gate on both schedules', async () => {
    const test = await harness()
    const ledger = replayLedger(test)
    const { member } = await addLedgerMember(ledger, undefined, 'member:recurring-strict', 'recurring-strict')
    const base = { handle: member.handle, description: member.description, actor: agentTeamHumanActor(), memberId: member.memberId }
    const model = (recurrence: unknown) => ({ enabled: true, windows: [{ start: '09:00', end: '18:00', selection: deepseek, recurrence: recurrence as AgentTeamScheduleRecurrence }] })
    const stop = (recurrence: unknown) => ({ enabled: true, windows: [{ start: '09:00', end: '18:00', recurrence: recurrence as AgentTeamScheduleRecurrence }] })
    const cases: ReadonlyArray<{ readonly recurrence: unknown; readonly error: RegExp }> = [
      { recurrence: { kind: 'weekly', weekdays: [] }, error: /at least one weekday/ },
      { recurrence: { kind: 'weekly', weekdays: [1, 1] }, error: /must not repeat a weekday/ },
      { recurrence: { kind: 'weekly', weekdays: [8] }, error: /ISO weekdays/ },
      { recurrence: { kind: 'everyDays', intervalDays: 0, anchorDate: '2026-11-03' }, error: /intervalDays/ },
      { recurrence: { kind: 'everyDays', intervalDays: 2, anchorDate: '2026-02-30' }, error: /calendar date/ },
      { recurrence: { kind: 'monthly', dayOfMonth: 32 }, error: /dayOfMonth/ },
      { recurrence: { kind: 'yearly', month: 2, day: 30 }, error: /must exist in the month/ },
      { recurrence: { kind: 'hourly' }, error: /kind must be one of/ },
    ]
    for (const [index, { recurrence, error }] of cases.entries()) {
      await expect(ledger.updateMember({ ...base, requestId: requestId(`bad-recurrence-model-${index}`), modelSchedule: model(recurrence) })).rejects.toThrow(error)
      await expect(ledger.updateMember({ ...base, requestId: requestId(`bad-recurrence-stop-${index}`), stopSchedule: stop(recurrence) })).rejects.toThrow(error)
    }
    // A leap-day yearly rule is expressible; 02-29 in a common year simply never matches.
    await expect(ledger.updateMember({ ...base, requestId: requestId('leap-day'), modelSchedule: model({ kind: 'yearly', month: 2, day: 29 }) })).resolves.toBeDefined()
  })

  it('collides a retried schedule edit carrying different intent', async () => {
    const test = await harness()
    const ledger = replayLedger(test)
    const { member } = await addLedgerMember(ledger, undefined, 'member:collide', 'collide')
    const edit = { handle: member.handle, description: member.description, actor: agentTeamHumanActor(), memberId: member.memberId }
    const day = { enabled: true, windows: [{ start: '09:00', end: '18:00', selection: deepseek }] }
    const night = { enabled: true, windows: [{ start: '18:00', end: '23:00', selection: qwen }] }
    await ledger.updateMember({ ...edit, requestId: requestId('edit-once'), modelSchedule: day })
    await ledger.updateMember({ ...edit, requestId: requestId('edit-once'), modelSchedule: day }) // idempotent replay
    await expect(ledger.updateMember({ ...edit, requestId: requestId('edit-once'), modelSchedule: night })).rejects.toThrow(/reused with a different/)
  })

  it('stores every recurrence kind, freezes them deep, and replays them across a restart', async () => {
    const pool = new MemoryMediaPool()
    const first = await harness(pool)
    const ledger = replayLedger(first)
    const { member } = await addLedgerMember(ledger, undefined, 'member:recurrent', 'recurrent')
    const base = { handle: member.handle, description: member.description, actor: agentTeamHumanActor(), memberId: member.memberId }
    const modelSchedule: AgentTeamMemberModelSchedule = { enabled: true, windows: [
      { start: '09:00', end: '18:00', selection: deepseek, recurrence: { kind: 'daily' } },
      { start: '09:00', end: '18:00', selection: deepseek, recurrence: { kind: 'workdays' } },
      { start: '22:00', end: '06:00', selection: qwen, recurrence: { kind: 'everyDays', intervalDays: 3, anchorDate: '2024-02-29' } },
      { start: '10:00', end: '16:00', selection: qwen, recurrence: { kind: 'weekly', weekdays: [1, 3, 5] } },
      { start: '10:00', end: '12:00', selection: deepseek, recurrence: { kind: 'monthly', dayOfMonth: 31 } },
      { start: '10:00', end: '12:00', selection: deepseek, recurrence: { kind: 'yearly', month: 2, day: 29 } },
    ] }
    const stopSchedule: AgentTeamMemberStopSchedule = { enabled: true, windows: [{ start: '22:00', end: '06:00', recurrence: { kind: 'workdays' } }] }
    const stored = await ledger.updateMember({ ...base, requestId: requestId('recurrence-store'), modelSchedule, stopSchedule })
    expect(stored.value.member.modelSchedule).toEqual(modelSchedule)
    expect(stored.value.member.stopSchedule).toEqual(stopSchedule)
    // The commit freezes the recurrence shapes deep: every window's recurrence
    // object, and the weekly weekday list inside it, is immutable intent.
    const storedModel = ledger.getMember(member.memberId)?.modelSchedule
    const storedStop = ledger.getMember(member.memberId)?.stopSchedule
    for (const window of storedModel?.windows ?? []) expect(Object.isFrozen(window.recurrence)).toBe(true)
    const weeklyWindow = storedModel?.windows.find(window => window.recurrence?.kind === 'weekly')
    if (weeklyWindow?.recurrence?.kind !== 'weekly') throw new Error('expected the weekly recurrence window to be stored')
    expect(Object.isFrozen(weeklyWindow.recurrence.weekdays)).toBe(true)
    expect(Object.isFrozen(storedStop?.windows[0]?.recurrence)).toBe(true)
    // Restart over the same medium: the fresh domain open replays the
    // recurrence-carrying records through the durable schema — both schedules.
    await first.fiber.dispose()
    cleanups.pop()
    const second = await harness(pool)
    const revived = replayLedger(second)
    expect(revived.getMember(member.memberId)?.modelSchedule).toEqual(modelSchedule)
    expect(revived.getMember(member.memberId)?.stopSchedule).toEqual(stopSchedule)
    revived.validate()
  })

  it('rejects malformed recurrences at the commit gate for both schedules', async () => {
    const test = await harness()
    const ledger = replayLedger(test)
    const { member } = await addLedgerMember(ledger, undefined, 'member:recurrence-strict', 'recurrence-strict')
    const base = { handle: member.handle, description: member.description, actor: agentTeamHumanActor(), memberId: member.memberId }
    const recurrenceOf = (value: unknown): AgentTeamScheduleRecurrence => value as AgentTeamScheduleRecurrence
    const badRecurrences: readonly { readonly recurrence: AgentTeamScheduleRecurrence; readonly message: RegExp }[] = [
      { recurrence: recurrenceOf({ kind: 'weekdays' }), message: /kind/ },
      { recurrence: recurrenceOf({ kind: 'everyDays', intervalDays: 0, anchorDate: '2026-11-10' }), message: /intervalDays/ },
      { recurrence: recurrenceOf({ kind: 'everyDays', intervalDays: 367, anchorDate: '2026-11-10' }), message: /intervalDays/ },
      { recurrence: recurrenceOf({ kind: 'everyDays', intervalDays: 2.5, anchorDate: '2026-11-10' }), message: /intervalDays/ },
      { recurrence: recurrenceOf({ kind: 'everyDays', intervalDays: 3, anchorDate: '2026-02-30' }), message: /anchorDate/ },
      { recurrence: recurrenceOf({ kind: 'everyDays', intervalDays: 3, anchorDate: '20261110' }), message: /anchorDate/ },
      { recurrence: recurrenceOf({ kind: 'weekly', weekdays: [] }), message: /weekday/ },
      { recurrence: recurrenceOf({ kind: 'weekly', weekdays: [0, 1] }), message: /weekday/ },
      { recurrence: recurrenceOf({ kind: 'weekly', weekdays: [1, 8] }), message: /weekday/ },
      { recurrence: recurrenceOf({ kind: 'weekly', weekdays: [3, 3] }), message: /weekday/ },
      { recurrence: recurrenceOf({ kind: 'monthly', dayOfMonth: 0 }), message: /dayOfMonth/ },
      { recurrence: recurrenceOf({ kind: 'monthly', dayOfMonth: 32 }), message: /dayOfMonth/ },
      { recurrence: recurrenceOf({ kind: 'yearly', month: 0, day: 15 }), message: /yearly/ },
      { recurrence: recurrenceOf({ kind: 'yearly', month: 13, day: 15 }), message: /yearly/ },
      { recurrence: recurrenceOf({ kind: 'yearly', month: 2, day: 30 }), message: /yearly/ },
      { recurrence: recurrenceOf({ kind: 'yearly', month: 4, day: 31 }), message: /yearly/ },
    ]
    for (const [index, bad] of badRecurrences.entries()) {
      await expect(ledger.updateMember({
        ...base, requestId: requestId(`recurrence-model-${index}`),
        modelSchedule: { enabled: true, windows: [{ start: '09:00', end: '18:00', selection: deepseek, recurrence: bad.recurrence }] },
      })).rejects.toThrow(bad.message)
      await expect(ledger.updateMember({
        ...base, requestId: requestId(`recurrence-stop-${index}`),
        stopSchedule: { enabled: true, windows: [{ start: '09:00', end: '18:00', recurrence: bad.recurrence }] },
      })).rejects.toThrow(bad.message)
    }
    // The pattern rule, not the intent rule: 02-29 commits and merely stays
    // silent in non-leap years (the arithmetic tests own that behavior).
    await expect(ledger.updateMember({
      ...base, requestId: requestId('recurrence-leap-day'),
      modelSchedule: { enabled: true, windows: [{ start: '00:00', end: '23:59', selection: deepseek, recurrence: { kind: 'yearly', month: 2, day: 29 } }] },
    })).resolves.toBeDefined()
  })

  it('rejects a stored ledger whose recurrence drifts past the replay shape', async () => {
    const pool = new MemoryMediaPool()
    const first = await harness(pool)
    const ledger = replayLedger(first)
    const { member } = await addLedgerMember(ledger, undefined, 'member:recurrence-durable', 'recurrence-durable')
    const base = { handle: member.handle, description: member.description, actor: agentTeamHumanActor(), memberId: member.memberId }
    await ledger.updateMember({
      ...base, requestId: requestId('recurrence-durable-store'),
      modelSchedule: { enabled: true, windows: [{ start: '09:00', end: '18:00', selection: deepseek, recurrence: { kind: 'workdays' } }] },
      stopSchedule: { enabled: true, windows: [{ start: '22:00', end: '06:00', recurrence: { kind: 'everyDays', intervalDays: 3, anchorDate: '2026-11-10' } }] },
    })
    const records = [...pool.media.get('agent_team')!.tables.get('operations')!.entries()]
    await first.fiber.dispose()
    cleanups.pop()
    // Control: the untouched records reopen cleanly, so the rejections below
    // are the recurrence's doing, not the forging's.
    const control = await harness(storedPool(structuredClone(records)))
    expect(replayLedger(control).getMember(member.memberId)?.modelSchedule).toBeDefined()
    await control.fiber.dispose()
    cleanups.pop()
    // The replay schema must stay at least as strict as the commit gate: a
    // record carrying a recurrence the gate would refuse must fail the next
    // domain open, on both schedule surfaces, never silently load.
    const recurrenceOf = (value: unknown): AgentTeamScheduleRecurrence => value as AgentTeamScheduleRecurrence
    const forgedWith = (bad: AgentTeamScheduleRecurrence): Array<[string, unknown]> =>
      structuredClone(records).map(([key, operation]) => {
        if (typeof operation !== 'object' || operation === null || (operation as AgentTeamOperation).kind !== 'team/member-updated') return [key, operation] as [string, unknown]
        const updated = operation as Extract<AgentTeamOperation, { kind: 'team/member-updated' }>
        const member = updated.data.member
        const model = member.modelSchedule
        const stop = member.stopSchedule
        return [key, { ...updated, data: { ...updated.data, member: {
          ...member,
          ...(model === undefined ? {} : { modelSchedule: { ...model, windows: model.windows.map(window => ({ ...window, recurrence: bad })) } }),
          ...(stop === undefined ? {} : { stopSchedule: { ...stop, windows: stop.windows.map(window => ({ ...window, recurrence: bad })) } }),
        } } }] as [string, unknown]
      })
    for (const bad of [
      recurrenceOf({ kind: 'weekdays' }),
      recurrenceOf({ kind: 'everyDays', intervalDays: 0, anchorDate: '2026-11-10' }),
      recurrenceOf({ kind: 'yearly', month: 2, day: 30 }),
    ]) {
      await expect(harness(storedPool(forgedWith(bad)))).rejects.toThrow(/does not match its schema/)
    }
  })

  it('lands the applied route as an auditable operation with idempotent retries and cold convergence', async () => {
    const test = await harness()
    const ledger = replayLedger(test)
    const { member } = await addLedgerMember(ledger, undefined, 'member:shifted', 'shifted')
    const first = await ledger.scheduleMemberModel({ requestId: requestId('shift-qwen'), memberId: member.memberId, selection: qwen, actor: agentTeamHumanActor() })
    expect(first.value.member.scheduledModel).toEqual(qwen)
    const retry = await ledger.scheduleMemberModel({ requestId: requestId('shift-qwen'), memberId: member.memberId, selection: qwen, actor: agentTeamHumanActor() })
    expect(retry.committed).toBe(false)
    expect(retry.value.member.scheduledModel).toEqual(qwen)
    await expect(ledger.scheduleMemberModel({ requestId: requestId('shift-qwen'), memberId: member.memberId, selection: deepseek, actor: agentTeamHumanActor() })).rejects.toThrow(/reused with a different/)
    const operations = [...(test.facility.get('agent_team')!.table('operations') as unknown as Map<string, AgentTeamOperation>).entries()].map(([, operation]) => operation).filter(operation => operation.kind === 'team/member-model-scheduled')
    expect(operations).toHaveLength(1)
    // The switch names no Inbox or Thread: it moves a routing fact, not a Team conversation.
    expect(ledger.changeScopesOf(operations[0]!)).toEqual([{ kind: 'workspace', workspaceId: alpha }])
    const cleared = await ledger.scheduleMemberModel({ requestId: requestId('shift-back'), memberId: member.memberId, actor: agentTeamHumanActor() })
    expect(cleared.value.member.scheduledModel).toBeUndefined()
    // A suspended Member carries no live route to move.
    await ledger.suspendMember({ requestId: requestId('suspend-shifted'), memberId: member.memberId, actor: agentTeamHumanActor() })
    await expect(ledger.scheduleMemberModel({ requestId: requestId('shift-suspended'), memberId: member.memberId, selection: qwen, actor: agentTeamHumanActor() })).rejects.toThrow(/only enabled Members/)
    const replay = replayLedger(test)
    replay.validate()
    expect(replay.getMember(member.memberId)?.scheduledModel).toBeUndefined()
  })

  it('fails replay when a schedule operation smuggles another field into its snapshot', async () => {
    const test = await harness()
    const ledger = replayLedger(test)
    const { member } = await addLedgerMember(ledger, undefined, 'member:sneaky', 'sneaky')
    await ledger.scheduleMemberModel({ requestId: requestId('sneak-apply'), memberId: member.memberId, selection: qwen, actor: agentTeamHumanActor() })
    const records = [...(test.facility.get('agent_team')!.table('operations') as unknown as Map<string, AgentTeamOperation>).entries()]
    await test.fiber.dispose()
    cleanups.pop()
    const tampered = records.map(([key, operation]) => operation.kind !== 'team/member-model-scheduled'
      ? [key, operation] as [string, unknown]
      : [key, { ...operation, data: { member: { ...operation.data.member, handle: 'renamed-by-the-monitor' } } }] as [string, unknown])
    await expect(harness(storedPool(tampered))).rejects.toThrow(/invalid Member schedule update/)
  })

  it('wires the live Host: the monitor lands route changes on the ledger and posts one heads-up per boundary', async () => {
    const test = await harness()
    const channel = await test.ctx.agentTeam.createChannel({ requestId: requestId('channel-schedule'), workspaceId: alpha, name: 'engineering', description: 'Engineering work' })
    // The Member must stand in the HOST's projection (the test's replay
    // ledger shares the table, not the memory), so it joins through the
    // Remote; the harness has no model adapter and the activation fails —
    // the durable enabled Member stands regardless, with no live handle.
    try {
      await test.ctx.agentTeam.addMember({ requestId: requestId('add-wired'), workspaceId: alpha, handle: 'wired', description: 'Wired Agent', presetId: 'team-member', channelRefs: [channel.channel.channelRef] })
    } catch {
      // Activation without a live adapter is expected here.
    }
    const host = test.ctx.agentTeam as unknown as {
      applyScheduledSwitch: (member: AgentTeamAgentMember, desired: unknown) => Promise<boolean>
      modelScheduleMonitor: { runPass: (now: number) => Promise<void> }
    }
    const stored = () => replayLedger(test).listMembers().find(entry => entry.handle === 'wired')!
    const scheduleOperations = () => [...(test.facility.get('agent_team')!.table('operations') as unknown as Map<string, AgentTeamOperation>).entries()].map(([, operation]) => operation)
      .filter((operation: AgentTeamOperation) => operation.kind === 'team/member-model-scheduled').length
    expect(await host.applyScheduledSwitch(stored(), qwen)).toBe(true)
    expect(stored().scheduledModel).toEqual(qwen)
    const afterSwitch = scheduleOperations()
    // The full-day window demands the route already applied: a pass moves nothing.
    await test.ctx.agentTeam.updateMember({ requestId: requestId('wire-schedule'), memberId: stored().memberId, handle: 'wired', description: 'Wired Agent', modelSchedule: { enabled: true, windows: [{ start: '00:00', end: '23:59', selection: qwen }] } })
    await host.modelScheduleMonitor.runPass(Date.UTC(2026, 10, 3, 4, 0, 0))
    expect(scheduleOperations()).toBe(afterSwitch)
    // Disabling the schedule demands the pinned route back: the next pass clears the applied route.
    await test.ctx.agentTeam.updateMember({ requestId: requestId('wire-schedule-off'), memberId: stored().memberId, handle: 'wired', description: 'Wired Agent', modelSchedule: { enabled: false, windows: [{ start: '00:00', end: '23:59', selection: qwen }] } })
    await host.modelScheduleMonitor.runPass(Date.UTC(2026, 10, 3, 4, 0, 0) + 30_000)
    expect(scheduleOperations()).toBe(afterSwitch + 1)
    expect(stored().scheduledModel).toBeUndefined()
    // Ten minutes ahead of a route-changing boundary the Assistant posts one
    // heads-up into the Member's Channel — once, not once per pass.
    await test.ctx.agentTeam.updateMember({ requestId: requestId('wire-schedule-remind'), memberId: stored().memberId, handle: 'wired', description: 'Wired Agent', modelSchedule: { enabled: true, windows: [{ start: '09:00', end: '18:00', selection: qwen }] } })
    const beforeBoundary = Date.UTC(2026, 10, 3, 0, 52, 0) // 08:52 Team time
    await host.modelScheduleMonitor.runPass(beforeBoundary)
    const assistantMessages = () => [...(test.facility.get('agent_team')!.table('operations') as unknown as Map<string, AgentTeamOperation>).entries()].map(([, operation]) => operation)
      .filter((operation: AgentTeamOperation) => operation.kind === 'team/message-sent').length
    const afterFirstPass = assistantMessages()
    expect(afterFirstPass).toBeGreaterThanOrEqual(1)
    await host.modelScheduleMonitor.runPass(beforeBoundary + 30_000)
    expect(assistantMessages()).toBe(afterFirstPass)
    replayLedger(test).validate()
  })

  it('keeps Claims owned by the Member across a reset: the fresh session finishes them by identity, never a session id', async () => {
    const test = await harness()
    const channel = await test.ctx.agentTeam.createChannel({ requestId: requestId('channel-claim-reset'), workspaceId: alpha, name: 'engineering', description: 'Engineering work' })
    const ledger = replayLedger(test)
    const { member, actor } = await addLedgerMember(ledger, channel.channel.channelRef, 'member:claim-holder', 'holder')
    const started = withTask(committed((await ledger.sendMessage({ requestId: requestId('claim-reset-start'), workspaceId: alpha, channelRef: channel.channel.channelRef, body: 'Claim reset check', asTask: true, actor })).value))
    const read = (await ledger.readThread({ requestId: requestId('read-claim'), workspaceId: alpha, taskRef: started.task.taskRef, actor })).value
    const claimed = committed((await ledger.changeClaim({ requestId: requestId('claim'), workspaceId: alpha, taskRef: started.task.taskRef,
      action: 'claim', direction: 'build it', baseRevision: read.thread.revision, actor })).value)
    expect(claimed.claim).toMatchObject({ owner: member.memberId, state: 'active' })
    const card = () => ledger.tasksForWorkspace({ workspaceId: alpha }).tasks.find(row => row.taskRef === started.task.taskRef)
    expect(card()).toMatchObject({ status: 'in_progress' })
    // The reset (the same renewal the model-schedule switch lands through)
    // moves ONLY the sessionId: identity, handle, and the Claim survive, so
    // the board card stays owned by the Member — never orphaned to a stale
    // session id, never released by the switch.
    const renewed = await ledger.renewMemberSession({ requestId: requestId('reset-holder'), workspaceId: alpha, memberId: member.memberId,
      sessionId: SessionId(`session:reset-${crypto.randomUUID()}`), actor: agentTeamHumanActor() })
    expect(renewed.committed).toBe(true)
    expect(renewed.value.member.sessionId).not.toBe(member.sessionId)
    expect(renewed.value.member.handle).toBe(member.handle)
    expect(card()).toMatchObject({ status: 'in_progress' })
    // The fresh generation resolves to the same Member through its live
    // binding, so its done lands on the SAME claim ref, matched by owner
    // identity — the card leaves In progress through the Member's own finish.
    const freshActor: AgentTeamMemberActor = { kind: 'member', memberId: member.memberId, handle: member.handle }
    const readFresh = (await ledger.readThread({ requestId: requestId('read-fresh'), workspaceId: alpha, taskRef: started.task.taskRef, actor: freshActor })).value
    const done = committed((await ledger.changeClaim({ requestId: requestId('done-fresh'), workspaceId: alpha, taskRef: started.task.taskRef,
      action: 'done', claimRef: claimed.claim.claimRef, baseRevision: readFresh.thread.revision, actor: freshActor })).value)
    expect(done.claim).toMatchObject({ claimRef: claimed.claim.claimRef, owner: member.memberId, state: 'done' })
    expect(card()).toMatchObject({ status: 'in_review' })
    const owners = card()!.claimOwners.map(owner => owner.memberId)
    expect(owners).toEqual([member.memberId])
    replayLedger(test).validate()
  })
})

describe('AgentTeam unaddressed Human sends', () => {
  it('delivers an unaddressed Human send to the in-channel designated Leader as an implicit recipient', async () => {
    const test = await harness()
    const channel = await test.ctx.agentTeam.createChannel({ requestId: requestId('channel-unaddr'), workspaceId: alpha, name: 'engineering', description: 'Engineering work' })
    const ledger = replayLedger(test)
    const leader = await addLedgerMember(ledger, channel.channel.channelRef, 'member:lead', 'lead')
    const worker = await addLedgerMember(ledger, channel.channel.channelRef, 'member:worker', 'worker')
    await ledger.updateMember({ requestId: requestId('designate-lead'), memberId: leader.member.memberId, handle: leader.member.handle, description: leader.member.description, leader: true, actor: agentTeamHumanActor() })
    // Nobody is named: the Leader receives the send as if @-mentioned, the
    // Worker hears nothing, and the body is stored verbatim.
    const sent = committed((await ledger.sendMessage({ requestId: requestId('unaddr'), workspaceId: alpha, channelRef: channel.channel.channelRef, body: 'please take a look at the build', asTask: false, actor: agentTeamHumanActor() })).value)
    expect(sent.directMarkers.map(marker => marker.memberId)).toEqual([leader.member.memberId])
    expect(sent.message.body).toBe('please take a look at the build')
    // An authored mention keeps delivery exactly as authored.
    const addressed = committed((await ledger.sendMessage({ requestId: requestId('addr'), workspaceId: alpha, channelRef: channel.channel.channelRef, body: `@worker please look`, asTask: false, actor: agentTeamHumanActor() })).value)
    expect(addressed.directMarkers.map(marker => marker.memberId)).toEqual([worker.member.memberId])
    // An explicit recipient names the target, so the rule stays out.
    const explicit = committed((await ledger.sendMessage({ requestId: requestId('expl'), workspaceId: alpha, channelRef: channel.channel.channelRef, body: 'plain words', recipients: [worker.member.memberId], asTask: false, actor: agentTeamHumanActor() })).value)
    expect(explicit.directMarkers.map(marker => marker.memberId)).toEqual([worker.member.memberId])
    replayLedger(test).validate()
  })

  it('leaves an unaddressed send undelivered when no designated Leader hears the Channel', async () => {
    const test = await harness()
    const channel = await test.ctx.agentTeam.createChannel({ requestId: requestId('channel-nolead'), workspaceId: alpha, name: 'engineering', description: 'Engineering work' })
    const ledger = replayLedger(test)
    await addLedgerMember(ledger, channel.channel.channelRef, 'member:plain', 'plain')
    const sent = committed((await ledger.sendMessage({ requestId: requestId('unaddr-nolead'), workspaceId: alpha, channelRef: channel.channel.channelRef, body: 'anyone there?', asTask: false, actor: agentTeamHumanActor() })).value)
    expect(sent.directMarkers).toEqual([])
    replayLedger(test).validate()
  })

  it('points an out-of-channel Leader at an unaddressed send through the Assistant voice', async () => {
    const test = await harness()
    const workChannel = await test.ctx.agentTeam.createChannel({ requestId: requestId('channel-work'), workspaceId: alpha, name: 'work', description: 'Work' })
    const leaderChannel = await test.ctx.agentTeam.createChannel({ requestId: requestId('channel-lead'), workspaceId: alpha, name: 'leads', description: 'Leads' })
    // The Members must stand in the HOST's projection for the Host-side
    // pointer to see them, so they join through the Remote; the harness has
    // no model adapter and activation fails — the durable Member stands.
    const addRemote = async (id: string, handle: string, channelRef: string): Promise<AgentTeamMemberId> => {
      try {
        const added = await test.ctx.agentTeam.addMember({ requestId: requestId(id), workspaceId: alpha, handle, description: `${handle} agent`, presetId: 'team-member', channelRefs: [channelRef as never] })
        return added.status.member.memberId
      } catch {
        return test.ctx.agentTeam.membersForClient({ workspaceId: alpha }).find(status => status.member.handle === handle)!.member.memberId
      }
    }
    const leaderId = await addRemote('add-out-lead', 'out-lead', leaderChannel.channel.channelRef)
    await addRemote('add-out-worker', 'out-worker', workChannel.channel.channelRef)
    await test.ctx.agentTeam.updateMember({ requestId: requestId('designate-out'), memberId: leaderId, handle: 'out-lead', description: 'out-lead agent', leader: true })
    const logWarn = vi.spyOn(test.ctx.logger, 'warn').mockImplementation(() => {})
    await test.ctx.agentTeam.sendMessage({ requestId: requestId('unaddr-out'), workspaceId: alpha, channelRef: workChannel.channel.channelRef, body: 'hello team, who can take this?', asTask: false })
    // The ledger delivered to nobody (the Leader cannot hear that Channel);
    // the Host posts the pointer into the Leader's own Channel.
    await new Promise(resolve => setImmediate(resolve))
    await new Promise(resolve => setImmediate(resolve))
    expect(logWarn.mock.calls.map(call => String(call[0])).filter(text => text.includes('unaddressed'))).toEqual([])
    const sent = [...(test.facility.get('agent_team')!.table('operations') as unknown as Map<string, AgentTeamOperation>).entries()].map(([, operation]) => operation)
    expect(sent.filter(operation => operation.kind === 'team/message-sent' && operation.data.mentions.includes(leaderId) && operation.actor.kind === 'assistant')).toHaveLength(1)
    const notice = sent.find(operation => operation.kind === 'team/message-sent' && operation.actor.kind === 'assistant' && operation.data.mentions.includes(leaderId)) as Extract<AgentTeamOperation, { kind: 'team/message-sent' }>
    expect(notice.data.message.body).toContain('@out-lead')
    expect(notice.data.message.body).toContain('hello team, who can take this?')
    expect(notice.data.message.channelRef).toBe(leaderChannel.channel.channelRef)
    replayLedger(test).validate()
  })
})

describe('AgentTeam capability ratings', () => {
  it('stores the rating through updateMember with keep/null/number semantics and refuses out-of-range scores', async () => {
    const test = await harness()
    const ledger = replayLedger(test)
    const { member } = await addLedgerMember(ledger, undefined, 'member:rated', 'rated')
    const base = { handle: member.handle, description: member.description, actor: agentTeamHumanActor(), memberId: member.memberId }
    // Absent keeps (the Leader's team_rate writes the same field), null clears, a number sets.
    await ledger.updateMember({ ...base, requestId: requestId('score-set'), capabilityScore: 8 })
    expect(ledger.getMember(member.memberId)?.capabilityScore).toBe(8)
    await ledger.updateMember({ ...base, requestId: requestId('score-keep'), description: 'still rated' })
    expect(ledger.getMember(member.memberId)?.capabilityScore).toBe(8)
    await ledger.updateMember({ ...base, requestId: requestId('score-clear'), capabilityScore: null })
    expect(ledger.getMember(member.memberId)?.capabilityScore).toBeUndefined()
    await expect(ledger.updateMember({ ...base, requestId: requestId('score-low'), capabilityScore: 0 })).rejects.toThrow(/1 to 10/)
    await expect(ledger.updateMember({ ...base, requestId: requestId('score-high'), capabilityScore: 11 })).rejects.toThrow(/1 to 10/)
    await ledger.updateMember({ ...base, requestId: requestId('score-again'), capabilityScore: 3, autoCapabilityAssessment: true })
    expect(ledger.getMember(member.memberId)).toMatchObject({ capabilityScore: 3, autoCapabilityAssessment: true })
    replayLedger(test).validate()
  })

  it('lets the designated Leader rate another Member through team_rate and refuses everyone else', async () => {
    const test = await harness()
    const channel = await test.ctx.agentTeam.createChannel({ requestId: requestId('channel-rate'), workspaceId: alpha, name: 'engineering', description: 'Engineering work' })
    const ledger = replayLedger(test)
    const leader = await addLedgerMember(ledger, channel.channel.channelRef, 'member:rate-lead', 'rate-lead')
    const target = await addLedgerMember(ledger, channel.channel.channelRef, 'member:rate-target', 'rate-target')
    await ledger.updateMember({ requestId: requestId('designate-rate'), memberId: leader.member.memberId, handle: leader.member.handle, description: leader.member.description, leader: true, actor: agentTeamHumanActor() })
    // The Leader's own member actor is the durable author of the rating.
    const rated = await ledger.changeMemberCapability({ requestId: requestId('rate-8'), workspaceId: alpha, memberId: target.member.memberId, score: 8, actor: leader.actor })
    expect(rated.value.member.capabilityScore).toBe(8)
    expect(replayLedger(test).getMember(target.member.memberId)?.capabilityScore).toBe(8)
    // Self-rating and non-Leader calls are refused; the score survives them.
    await expect(ledger.changeMemberCapability({ requestId: requestId('rate-self'), workspaceId: alpha, memberId: leader.member.memberId, score: 10, actor: leader.actor })).rejects.toThrow(/cannot rate itself/)
    await expect(ledger.changeMemberCapability({ requestId: requestId('rate-outsider'), workspaceId: alpha, memberId: target.member.memberId, score: 5, actor: target.actor })).rejects.toThrow(/only the Team Leader/)
    expect(ledger.getMember(target.member.memberId)?.capabilityScore).toBe(8)
    // The automatic assessment path rides the Human actor; absent score clears.
    await ledger.changeMemberCapability({ requestId: requestId('rate-auto'), workspaceId: alpha, memberId: target.member.memberId, actor: agentTeamHumanActor() })
    expect(ledger.getMember(target.member.memberId)?.capabilityScore).toBeUndefined()
    await expect(ledger.changeMemberCapability({ requestId: requestId('rate-bad'), workspaceId: alpha, memberId: target.member.memberId, score: 12, actor: agentTeamHumanActor() })).rejects.toThrow(/1 to 10/)
    const operations = [...(test.facility.get('agent_team')!.table('operations') as unknown as Map<string, AgentTeamOperation>).entries()].map(([, operation]) => operation).filter(operation => operation.kind === 'team/member-capability-changed')
    expect(operations).toHaveLength(2)
    replayLedger(test).validate()
  })

  it('fails replay when a capability change smuggles another field into its snapshot', async () => {
    const test = await harness()
    const channel = await test.ctx.agentTeam.createChannel({ requestId: requestId('channel-sneak-cap'), workspaceId: alpha, name: 'engineering', description: 'Engineering work' })
    const ledger = replayLedger(test)
    const leader = await addLedgerMember(ledger, channel.channel.channelRef, 'member:sneak-cap-lead', 'sneak-cap-lead')
    const target = await addLedgerMember(ledger, channel.channel.channelRef, 'member:sneak-cap', 'sneak-cap')
    await ledger.updateMember({ requestId: requestId('designate-sneak-cap'), memberId: leader.member.memberId, handle: leader.member.handle, description: leader.member.description, leader: true, actor: agentTeamHumanActor() })
    await ledger.changeMemberCapability({ requestId: requestId('sneak-cap-apply'), workspaceId: alpha, memberId: target.member.memberId, score: 7, actor: leader.actor })
    const records = [...(test.facility.get('agent_team')!.table('operations') as unknown as Map<string, AgentTeamOperation>).entries()]
    await test.fiber.dispose()
    cleanups.pop()
    const tampered = records.map(([key, operation]) => operation.kind !== 'team/member-capability-changed'
      ? [key, operation] as [string, unknown]
      : [key, { ...operation, data: { member: { ...operation.data.member, handle: 'renamed-by-the-rater' } } }] as [string, unknown])
    await expect(harness(storedPool(tampered))).rejects.toThrow(/invalid Member capability update/)
  })

  it('counts finished work per Member since a sequence for the automatic assessment', async () => {
    const test = await harness()
    const channel = await test.ctx.agentTeam.createChannel({ requestId: requestId('channel-work-since'), workspaceId: alpha, name: 'engineering', description: 'Engineering work' })
    const ledger = replayLedger(test)
    const { member, actor } = await addLedgerMember(ledger, channel.channel.channelRef, 'member:worker-since', 'worker-since')
    const started = withTask(committed((await ledger.sendMessage({ requestId: requestId('work-since-start'), workspaceId: alpha, channelRef: channel.channel.channelRef, body: 'Work since check', asTask: true, actor })).value))
    const read = (await ledger.readThread({ requestId: requestId('work-since-read'), workspaceId: alpha, taskRef: started.task.taskRef, actor })).value
    const claimed = committed((await ledger.changeClaim({ requestId: requestId('work-since-claim'), workspaceId: alpha, taskRef: started.task.taskRef,
      action: 'claim', direction: 'build', baseRevision: read.thread.revision, actor })).value)
    const before = ledger.completedWorkSince(member.memberId, 0)
    expect(before.finished).toBe(0)
    const readDone = (await ledger.readThread({ requestId: requestId('work-since-read-done'), workspaceId: alpha, taskRef: started.task.taskRef, actor })).value
    await ledger.changeClaim({ requestId: requestId('work-since-done'), workspaceId: alpha, taskRef: started.task.taskRef,
      action: 'done', claimRef: claimed.claim.claimRef, baseRevision: readDone.thread.revision, actor })
    const after = ledger.completedWorkSince(member.memberId, 0)
    expect(after.finished).toBe(1)
    expect(after.taskRefs).toEqual([started.task.taskRef])
    // The Human accepting the work also counts as the Member's finished work.
    const readAccept = (await ledger.readThread({ requestId: requestId('work-since-read-accept'), workspaceId: alpha, taskRef: started.task.taskRef, actor: agentTeamHumanActor() })).value
    await ledger.changeTask({ requestId: requestId('work-since-accept'), workspaceId: alpha, taskRef: started.task.taskRef,
      action: 'accept', baseRevision: readAccept.thread.revision, actor: agentTeamHumanActor() })
    expect(ledger.completedWorkSince(member.memberId, 0).finished).toBe(2)
    // Work before the cursor is invisible to the next assessment window.
    expect(ledger.completedWorkSince(member.memberId, ledger.position()).finished).toBe(0)
  })
})

describe('AgentTeam question analysis records', () => {
  it('records an analysis for a Human question and refuses strangers, with cold convergence', async () => {
    const test = await harness()
    const channel = await test.ctx.agentTeam.createChannel({ requestId: requestId('channel-q'), workspaceId: alpha, name: 'engineering', description: 'Engineering work' })
    const ledger = replayLedger(test)
    const { actor } = await addLedgerMember(ledger, channel.channel.channelRef, 'member:q-worker', 'q-worker')
    const sent = committed((await ledger.sendMessage({ requestId: requestId('q-send-1'), workspaceId: alpha, channelRef: channel.channel.channelRef, body: '发布方案该如何选择?', asTask: false, actor: agentTeamHumanActor() })).value)
    const analysis = await ledger.recordQuestionAnalysis({ requestId: requestId('q-analyze'), workspaceId: alpha,
      threadRef: sent.thread.threadRef, messageRef: sent.message.messageRef, digest: '发布方案的选择',
      similar: [], conflict: false, actor: agentTeamHumanActor() })
    expect(analysis.committed).toBe(true)
    expect(ledger.questionAnalyses(alpha)).toHaveLength(1)
    expect(ledger.humanTopLevelMessages(alpha)).toHaveLength(1)
    // A retried identical analysis resolves; a stranger message is refused.
    const retry = await ledger.recordQuestionAnalysis({ requestId: requestId('q-analyze'), workspaceId: alpha,
      threadRef: sent.thread.threadRef, messageRef: sent.message.messageRef, digest: '发布方案的选择', similar: [], conflict: false, actor: agentTeamHumanActor() })
    expect(retry.committed).toBe(false)
    // A member-actor stranger is refused at the Human-authority fence first.
    await expect(ledger.recordQuestionAnalysis({ requestId: requestId('q-analyze-agent'), workspaceId: alpha,
      threadRef: sent.thread.threadRef, messageRef: sent.message.messageRef, digest: 'x', similar: [], conflict: false,
      actor })).rejects.toThrow(/Human authority/)
    // The retry-collision assert fires on changed payload with the same requestId.
    await expect(ledger.recordQuestionAnalysis({ requestId: requestId('q-analyze'), workspaceId: alpha,
      threadRef: sent.thread.threadRef, messageRef: sent.message.messageRef, digest: 'changed', similar: [], conflict: true, actor: agentTeamHumanActor() })).rejects.toThrow(/reused with a different/)
    const cold = replayLedger(test)
    expect(cold.questionAnalyses(alpha)).toHaveLength(1)
    cold.validate()
  })
})

describe('AgentTeam Member Topic facade', () => {
  const topic = 'software.base.release' as AgentTeamTopicName

  function bindAgents(test: TeamHarness, members: readonly AgentTeamAgentMember[]): Agent[] {
    const agents = members.map(member => ({ id: member.sessionId }) as unknown as Agent)
    const ledger = (test.ctx.agentTeam as unknown as { ledger: AgentTeamLedger }).ledger
    vi.spyOn(test.ctx.agentTeam, 'memberForAgent').mockImplementation(candidate => {
      const index = agents.indexOf(candidate)
      return index === -1 ? undefined : ledger.getMember(members[index]!.memberId)
    })
    return agents
  }

  function bindAgent(test: TeamHarness, member: AgentTeamAgentMember): Agent {
    return bindAgents(test, [member])[0]!
  }

  it('resolves one global Member identity across list, subscribe, publish, poll, unsubscribe, and ack', async () => {
    const test = await harness(undefined, [alpha, beta])
    const ledger = (test.ctx.agentTeam as unknown as { ledger: AgentTeamLedger }).ledger
    const { member: publisher } = await addLedgerMember(ledger, undefined, 'member:topic-publisher', '', 'publisher')
    const { member: subscriber } = await addLedgerMember(ledger, undefined, 'member:topic-subscriber', '', 'subscriber')
    await ledger.joinWorkspace({ requestId: requestId('topic-subscriber-join-beta'), memberId: subscriber.memberId, workspaceId: beta, actor: agentTeamHumanActor() })
    const [publisherAgent, subscriberAgent] = bindAgents(test, [publisher, subscriber]) as [Agent, Agent]
    const committed: unknown[] = []
    test.ctx.on('agent-team/committed', event => { committed.push(event.receipt) })

    expect(test.ctx.agentTeam.topicsForAgent(subscriberAgent).items).toEqual([])
    const subscribed = await test.ctx.agentTeam.subscribeTopicForAgent(subscriberAgent, {
      requestId: requestId('topic-sub'), topic, description: 'compatibility tests',
    })
    expect(subscribed.subscription).toMatchObject({ memberId: subscriber.memberId, handle: 'subscriber', description: 'compatibility tests' })
    expect(committed).toHaveLength(1)
    expect(test.ctx.agentTeam.topicsForAgent(publisherAgent).items[0]?.subscriptions).toEqual([
      expect.objectContaining({ memberId: subscriber.memberId, handle: 'subscriber', description: 'compatibility tests' }),
    ])

    const published = await test.ctx.agentTeam.publishTopicForAgent(publisherAgent, {
      requestId: requestId('topic-pub'), workspaceId: alpha, topic, body: 'v2.0.0',
    })
    expect(published.recipientCount).toBe(1)
    expect(published.broadcast.recipientMemberIds).toEqual([subscriber.memberId])
    expect(committed).toHaveLength(2)
    const polled = test.ctx.agentTeam.pollTopicEventsForAgent(subscriberAgent)
    expect(polled.events.map(event => event.broadcast.body)).toEqual(['v2.0.0'])
    const acknowledged = await test.ctx.agentTeam.ackTopicEventsForAgent(subscriberAgent, {
      requestId: requestId('topic-ack'), throughSequence: polled.nextCursor!,
    })
    expect(acknowledged.throughSequence).toBe(published.broadcast.sequence)
    expect(test.ctx.agentTeam.pollTopicEventsForAgent(subscriberAgent).events).toEqual([])
    expect(committed).toHaveLength(3)

    const unsubscribed = await test.ctx.agentTeam.unsubscribeTopicForAgent(subscriberAgent, {
      requestId: requestId('topic-unsub'), topic,
    })
    expect(unsubscribed.active).toBe(false)
    expect(test.ctx.agentTeam.topicsForAgent(publisherAgent).items[0]?.subscriptions).toEqual([])
    expect(committed).toHaveLength(4)
  })

  it('emits a committed Topic notification only once across identical subscribe, unsubscribe, and ack retries', async () => {
    const test = await harness(undefined, [alpha, beta])
    const ledger = (test.ctx.agentTeam as unknown as { ledger: AgentTeamLedger }).ledger
    const { member } = await addLedgerMember(ledger, undefined, 'member:topic-notifications', '', 'notifications')
    const agent = bindAgent(test, member)
    const committed: unknown[] = []
    test.ctx.on('agent-team/committed', event => { committed.push(event.receipt) })
    const subscription = { requestId: requestId('topic-sub-retry'), topic, description: 'retry tests' }
    await test.ctx.agentTeam.subscribeTopicForAgent(agent, subscription)
    await test.ctx.agentTeam.subscribeTopicForAgent(agent, subscription)
    const unsubscription = { requestId: requestId('topic-unsub-retry'), topic }
    await test.ctx.agentTeam.unsubscribeTopicForAgent(agent, unsubscription)
    await test.ctx.agentTeam.unsubscribeTopicForAgent(agent, unsubscription)
    const acknowledgement = { requestId: requestId('topic-ack-retry'), throughSequence: 0 }
    await test.ctx.agentTeam.ackTopicEventsForAgent(agent, acknowledgement)
    await test.ctx.agentTeam.ackTopicEventsForAgent(agent, acknowledgement)

    expect(committed).toHaveLength(3)
  })

  it('requires source Workspace participation and emits only the first identical commit', async () => {
    const test = await harness(undefined, [alpha, beta])
    const ledger = (test.ctx.agentTeam as unknown as { ledger: AgentTeamLedger }).ledger
    const { member } = await addLedgerMember(ledger, undefined, 'member:topic-source', '', 'source')
    const agent = bindAgent(test, member)
    const committed: unknown[] = []
    test.ctx.on('agent-team/committed', event => { committed.push(event.receipt) })

    await expect(test.ctx.agentTeam.publishTopicForAgent(agent, {
      requestId: requestId('topic-wrong-workspace'), workspaceId: beta, topic, body: 'wrong source',
    })).rejects.toThrow(/another Workspace/)
    const request = { requestId: requestId('topic-source-pub'), workspaceId: alpha, topic, body: 'release' }
    const first = await test.ctx.agentTeam.publishTopicForAgent(agent, request)
    const retry = await test.ctx.agentTeam.publishTopicForAgent(agent, request)
    expect(retry.broadcast).toEqual(first.broadcast)
    expect(committed).toHaveLength(1)

    const beforeNoop = ledger.currentSequence()
    const noop = await test.ctx.agentTeam.unsubscribeTopicForAgent(agent, { requestId: requestId('topic-noop-unsub'), topic })
    expect(noop).toMatchObject({ active: false, receipt: expect.any(Object) })
    expect(ledger.currentSequence()).toBe(beforeNoop + 1)
    expect(committed).toHaveLength(2)
  })

  it('refuses global Topic mutations once Host disposal starts', async () => {
    const test = await harness()
    const ledger = (test.ctx.agentTeam as unknown as { ledger: AgentTeamLedger }).ledger
    const { member } = await addLedgerMember(ledger, undefined, 'member:topic-disposing', '', 'disposing')
    const agent = bindAgent(test, member)
    const host = test.ctx.agentTeam
    const disposal = test.fiber.dispose()
    await vi.waitFor(() => {
      expect((host as unknown as { accepting: boolean }).accepting).toBe(false)
    })

    await expect(host.subscribeTopicForAgent(agent, {
      requestId: requestId('topic-disposing-sub'), topic, description: 'too late',
    })).rejects.toThrow(/shutting down/)
    await expect(host.unsubscribeTopicForAgent(agent, {
      requestId: requestId('topic-disposing-unsub'), topic,
    })).rejects.toThrow(/shutting down/)
    await expect(host.ackTopicEventsForAgent(agent, {
      requestId: requestId('topic-disposing-ack'), throughSequence: 0,
    })).rejects.toThrow(/shutting down/)
    await disposal
  })

  it('rejects non-Members and stopped Members from Topic writes', async () => {
    const test = await harness()
    const ledger = (test.ctx.agentTeam as unknown as { ledger: AgentTeamLedger }).ledger
    const { member } = await addLedgerMember(ledger, undefined, 'member:topic-stopped', '', 'stopped')
    const agent = bindAgent(test, member)
    const stranger = { id: 'session:ordinary' } as unknown as Agent
    await expect(test.ctx.agentTeam.subscribeTopicForAgent(stranger, {
      requestId: requestId('topic-stranger'), topic, description: 'not a Member',
    })).rejects.toThrow(/not an active Team Member/)

    await ledger.changeMemberStopState({
      requestId: requestId('topic-stop'), workspaceId: alpha, memberId: member.memberId, action: 'stop-now', actor: agentTeamHumanActor(),
    })
    await expect(test.ctx.agentTeam.subscribeTopicForAgent(agent, {
      requestId: requestId('topic-stopped-sub'), topic, description: 'too late',
    })).rejects.toThrow(/enabled Member authority/)
    await expect(test.ctx.agentTeam.publishTopicForAgent(agent, {
      requestId: requestId('topic-stopped-pub'), workspaceId: alpha, topic, body: 'too late',
    })).rejects.toThrow(/enabled Member authority/)
  })
})
