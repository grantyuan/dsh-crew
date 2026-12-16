import { afterEach, describe, expect, it, vi } from 'vitest'
vi.setConfig({ testTimeout: 30_000 })
import { Context } from '@deepseek-ai/cordis'
import Storage from '@deepseek-ai/dsh-storage'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import { DomainFacility } from '@deepseek-ai/dsh-storage-domain'
import type { KvTable } from '@deepseek-ai/dsh-storage-domain'
import { SessionId } from '@deepseek-ai/dsh-session'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { MemoryMediaPool, MemoryStorageBackend } from './helpers/memory-backend.ts'
import AgentTeam from '../src/index.ts'
import { toolsFake } from './helpers/tools-fake.ts'
import { AgentTeamLedger, agentTeamHumanActor } from '../src/ledger.ts'
import type { AgentTeamAgentMember, AgentTeamChannelRef, AgentTeamMemberActor, AgentTeamMemberId, AgentTeamOperation, AgentTeamOperationId, AgentTeamRequestId, AgentTeamTask, AgentTeamTaskRef, AgentTeamThreadRef } from '../src/types.ts'

/**
 * The two read-side helpers behind the unaddressed-send context injection:
 * `threadActiveMembers` decides WHO gains the digest (claim owners and thread
 * followers, never idle or suspended Members), and `recentThreadActivity` is
 * the lightweight source for a wake notice's "recent thread activity" excerpt.
 */

const alpha = WorkspaceId('workspace:alpha')
const requestId = (value: string): AgentTeamRequestId => value as AgentTeamRequestId

interface TeamHarness {
  readonly ctx: Context
  readonly fiber: Awaited<ReturnType<Context['plugin']>>
  readonly facility: DomainFacility
}

const cleanups: Array<() => Promise<void>> = []
afterEach(async () => {
  await Promise.all(cleanups.splice(0).map(cleanup => cleanup()))
})

async function harness(): Promise<TeamHarness> {
  const ctx = new Context()
  await ctx.plugin(Storage)
  ctx.storage.backend.register('memory', new MemoryStorageBackend(new MemoryMediaPool()))
  const facility = new DomainFacility(ctx, { backend: 'memory', routes: {} })
  ctx.storage.mount('domain', facility)
  ctx.provide('storageDomain', facility)
  ctx.provide('workspaceRegistry', {
    get: (id: WorkspaceId) => id === alpha ? { id, path: process.cwd(), attachSession: async () => {} } : undefined,
    list: () => [alpha].map(id => ({ id, path: process.cwd() })),
    archiveSession: async () => {},
  })
  ctx.provide('agents', { create: async () => { throw new Error('unused') }, resume: async () => { throw new Error('unused') } })
  ctx.provide('agentDefaultModel', { currentSelection: () => ({ provider: 'mock', model: 'mock' }) })
  ctx.provide('agentPresets', { mount: async () => { throw new Error('unused') } })
  ctx.provide('tools', toolsFake())
  // Inject-list requirement; these tests never assemble a prompt (no live sessions).
  ctx.provide('systemPrompt', { assemble: async () => ({ sections: [], contexts: [], tools: [], variables: [] }) })
  ctx.provide('sessionPersistence', { list: async () => [] })
  await ctx.plugin(PersistedSessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  const fiber = await ctx.plugin(AgentTeam)
  cleanups.push(async () => { await fiber.dispose(); await facility.closeAll() })
  return { ctx, fiber, facility }
}

function replayLedger(test: TeamHarness): AgentTeamLedger {
  return new AgentTeamLedger(test.facility.get('agent_team')!.table('operations') as unknown as KvTable<AgentTeamOperationId, AgentTeamOperation>)
}

function committed<T extends { readonly kind: string }>(result: T): Extract<T, { readonly kind: 'committed' }> {
  if (result.kind !== 'committed') throw new Error(`expected committed result, received ${result.kind}`)
  return result as Extract<T, { readonly kind: 'committed' }>
}

function withTask<T extends { readonly task?: AgentTeamTask | undefined }>(result: T): T & { readonly task: AgentTeamTask } {
  if (result.task === undefined) throw new Error('expected a Task overlay')
  return result as T & { readonly task: AgentTeamTask }
}

interface Actor {
  readonly member: AgentTeamAgentMember
  readonly actor: AgentTeamMemberActor
}

async function addMember(ledger: AgentTeamLedger, channelRef: AgentTeamChannelRef | undefined, seed: string): Promise<Actor> {
  const memberId = `member:${seed}` as AgentTeamMemberId
  const member: AgentTeamAgentMember = {
    memberId, sessionId: SessionId(`session:${memberId}`), workspaceId: alpha, handle: seed,
    description: 'Test Agent', presetId: 'team-member', privateMemoryPath: `/tmp/${memberId}`, state: 'enabled',
  }
  await ledger.addMember({ requestId: requestId(`add:${seed}`), actor: agentTeamHumanActor(), member,
    handle: member.handle, description: member.description, presetId: member.presetId, workspaceId: alpha,
    channelRefs: channelRef === undefined ? [] : [channelRef] })
  return { member, actor: { kind: 'member', memberId, handle: member.handle } }
}

interface ActivityFixture {
  readonly test: TeamHarness
  readonly ledger: AgentTeamLedger
  readonly worker: Actor
  readonly peer: Actor
  readonly lead: Actor
  readonly taskRef: AgentTeamTaskRef
  readonly threadRef: AgentTeamThreadRef
  readonly revision: number
}

/** One Channel, three Members, and one open Human-authored Task Thread. */
async function activityFixture(): Promise<ActivityFixture> {
  const test = await harness()
  const ledger = replayLedger(test)
  const channel = (await ledger.createChannel({ requestId: requestId('channel'), workspaceId: alpha,
    name: 'work', description: '', memberIds: [], actor: agentTeamHumanActor() })).value.channel
  const worker = await addMember(ledger, channel.channelRef, 'worker')
  const peer = await addMember(ledger, channel.channelRef, 'peer')
  const lead = await addMember(ledger, channel.channelRef, 'lead')
  const sent = withTask(committed((await ledger.sendMessage({ requestId: requestId('task'), workspaceId: alpha,
    channelRef: channel.channelRef, body: 'Migrate the schema', asTask: true, actor: agentTeamHumanActor() })).value))
  return { test, ledger, worker, peer, lead, taskRef: sent.task.taskRef, threadRef: sent.thread.threadRef, revision: sent.thread.revision }
}

describe('AgentTeam thread activity read helpers', () => {
  it('includes active claim owners and thread followers, excludes idle Members', async () => {
    const { ledger, worker, peer, lead, taskRef, threadRef, revision } = await activityFixture()
    // worker claims the Task: becomes an active claim owner (and auto-follows).
    await ledger.changeClaim({ requestId: requestId('claim-worker'), workspaceId: alpha, taskRef,
      baseRevision: revision, action: 'claim', direction: 'Take it', actor: worker.actor })
    // peer follows the Thread explicitly.
    await ledger.changeAttention({ requestId: requestId('follow-peer'), workspaceId: alpha, threadRef,
      action: 'follow', actor: peer.actor })
    // lead stays idle: no claim, no follow.

    const active = ledger.threadActiveMembers(alpha, threadRef)
    expect(active).toContain(worker.member.memberId)
    expect(active).toContain(peer.member.memberId)
    expect(active).not.toContain(lead.member.memberId)
  })

  it('excludes suspended Members even while they hold an active claim', async () => {
    const { ledger, worker, taskRef, threadRef, revision } = await activityFixture()
    await ledger.changeClaim({ requestId: requestId('claim-worker'), workspaceId: alpha, taskRef,
      baseRevision: revision, action: 'claim', direction: 'Take it', actor: worker.actor })
    await ledger.suspendMember({ requestId: requestId('suspend-worker'), memberId: worker.member.memberId, actor: agentTeamHumanActor() })

    const active = ledger.threadActiveMembers(alpha, threadRef)
    expect(active).not.toContain(worker.member.memberId)
  })

  it('returns recent thread activity oldest-first with resolved sender handles, capped', async () => {
    const { ledger, worker, threadRef, revision } = await activityFixture()
    // worker replies to the Human's Task message; the reply commits (no unread for worker).
    const replied = await ledger.reply({ requestId: requestId('reply-worker'), workspaceId: alpha, threadRef,
      body: 'worker reply', baseRevision: revision, actor: worker.actor })
    expect(replied.committed).toBe(true)

    expect(ledger.recentThreadActivity(threadRef)).toEqual([
      { sender: 'human', body: 'Migrate the schema' },
      { sender: 'worker', body: 'worker reply' },
    ])
    // The cap keeps only the most recent messages.
    expect(ledger.recentThreadActivity(threadRef, 1)).toEqual([
      { sender: 'worker', body: 'worker reply' },
    ])
  })
})
