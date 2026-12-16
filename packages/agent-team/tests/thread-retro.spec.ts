import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Storage from '@deepseek-ai/dsh-storage'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import { DomainFacility } from '@deepseek-ai/dsh-storage-domain'
import type { KvTable } from '@deepseek-ai/dsh-storage-domain'
import { SessionId } from '@deepseek-ai/dsh-session'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { MemoryMediaPool, MemoryStorageBackend } from './helpers/memory-backend.ts'
import AgentTeam, { AGENT_TEAM_ASSISTANT_MEMBER_ID } from '../src/index.ts'
import { toolsFake } from './helpers/tools-fake.ts'
import { AgentTeamLedger, agentTeamAssistantActor, agentTeamHumanActor } from '../src/ledger.ts'
import type { AgentTeamAgentMember, AgentTeamMemberActor, AgentTeamOperation, AgentTeamOperationId, AgentTeamRequestId, AgentTeamTask, AgentTeamThreadRef } from '../src/types.ts'

// The retro lane writes a thread-replied fact under the Host-owned Team
// Assistant identity, gated by a captured Human authority. These tests pin the
// gate, the idempotency, and the cold-replay durability of that fact.
vi.setConfig({ testTimeout: 30_000 })

interface TeamHarness {
  readonly ctx: Context
  readonly fiber: Awaited<ReturnType<Context['plugin']>>
  readonly facility: DomainFacility
}

const cleanups: Array<() => Promise<void>> = []
const alpha = WorkspaceId('workspace:retro')
const requestId = (value: string): AgentTeamRequestId => value as AgentTeamRequestId

afterEach(async () => {
  await Promise.all(cleanups.splice(0).map(cleanup => cleanup()))
})

async function harness(pool = new MemoryMediaPool()): Promise<TeamHarness> {
  const ctx = new Context()
  await ctx.plugin(Storage)
  ctx.storage.backend.register('memory', new MemoryStorageBackend(pool))
  const facility = new DomainFacility(ctx, { backend: 'memory', routes: {} })
  ctx.storage.mount('domain', facility)
  ctx.provide('storageDomain', facility)
  ctx.provide('workspaceRegistry', {
    get: (id: WorkspaceId) => ({ id, path: process.cwd(), attachSession: async () => {}, archiveSession: async () => {} }),
    list: () => [{ id: alpha, path: process.cwd() }],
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

async function addLedgerMember(
  ledger: AgentTeamLedger,
  memberId = `member:agent-${crypto.randomUUID()}`,
): Promise<{ readonly member: AgentTeamAgentMember; readonly actor: AgentTeamMemberActor }> {
  const member: AgentTeamAgentMember = {
    memberId: memberId as never,
    sessionId: SessionId(`session:${memberId}`),
    workspaceId: alpha,
    handle: memberId.slice('member:'.length),
    description: 'Test Agent',
    presetId: 'team-member',
    privateMemoryPath: `/tmp/${memberId}`,
    state: 'enabled',
  }
  await ledger.addMember({ requestId: requestId(`add:${memberId}`), actor: agentTeamHumanActor(), member, handle: member.handle,
    description: member.description, presetId: member.presetId, workspaceId: alpha, channelRefs: [] })
  return { member, actor: { kind: 'member', memberId: member.memberId, handle: member.handle } }
}

interface RetroSetup {
  readonly test: TeamHarness
  readonly ledger: AgentTeamLedger
  readonly memberActor: AgentTeamMemberActor
  readonly threadRef: AgentTeamThreadRef
}

async function retroSetup(): Promise<RetroSetup> {
  const test = await harness()
  const ledger = replayLedger(test)
  const { member, actor } = await addLedgerMember(ledger)
  const channel = await ledger.createChannel({ requestId: requestId('retro-channel'), workspaceId: alpha, name: 'retro', description: '', memberIds: [member.memberId], actor: agentTeamHumanActor() })
  const sent = committed((await ledger.sendMessage({ requestId: requestId('retro-anchor'), workspaceId: alpha, channelRef: channel.value.channel.channelRef, body: 'Anchor the discussion to retro', asTask: false, actor })).value)
  return { test, ledger, memberActor: actor, threadRef: sent.thread.threadRef }
}

function assistantFacts(ledger: AgentTeamLedger, threadRef: AgentTeamThreadRef) {
  const history = ledger.threadHistory(agentTeamHumanActor(), { workspaceId: alpha, threadRef, limit: 100 })
  return history.facts.filter(fact => fact.kind === 'message' && fact.message.sender === AGENT_TEAM_ASSISTANT_MEMBER_ID)
}

describe('Thread retro conclusion lane', () => {
  it('records the Human-authorized retro conclusion under the Team Assistant identity', async () => {
    const { test, ledger, threadRef } = await retroSetup()
    const result = await ledger.threadRetroConclusion({
      requestId: requestId('retro-conclusion'), workspaceId: alpha, threadRef,
      body: 'Decision: ship. Reason: the scoped tool keeps the lane honest.',
      actor: agentTeamAssistantActor(), authorizedBy: agentTeamHumanActor(),
    })
    const done = committed(result.value)
    expect(done.message.sender).toBe(AGENT_TEAM_ASSISTANT_MEMBER_ID)
    expect(done.message.topLevel).toBe(false)
    expect(done.thread.revision).toBe(done.message.sequence)
    // A cold replay must see the same durable fact and pass the invariant fence.
    replayLedger(test).validate()
    const facts = assistantFacts(ledger, threadRef)
    expect(facts).toHaveLength(1)
    expect(facts[0]!.kind === 'message' ? facts[0]!.message.body : '').toContain('Decision: ship.')
  })

  it('replays the same request idempotently without a second fact', async () => {
    const { test, ledger, threadRef } = await retroSetup()
    const request = {
      requestId: requestId('retro-idempotent'), workspaceId: alpha, threadRef,
      body: 'Conclusion stays stable across retries.',
      actor: agentTeamAssistantActor(), authorizedBy: agentTeamHumanActor(),
    } as const
    const first = committed((await ledger.threadRetroConclusion(request)).value)
    const again = await ledger.threadRetroConclusion(request)
    expect(again.committed).toBe(false)
    expect(again.value).toMatchObject({ kind: 'committed', message: { messageRef: first.message.messageRef } })
    replayLedger(test).validate()
    expect(assistantFacts(ledger, threadRef)).toHaveLength(1)
  })

  it('rejects a request-id collision with a different body', async () => {
    const { ledger, threadRef } = await retroSetup()
    await ledger.threadRetroConclusion({
      requestId: requestId('retro-collision'), workspaceId: alpha, threadRef,
      body: 'First conclusion.', actor: agentTeamAssistantActor(), authorizedBy: agentTeamHumanActor(),
    })
    await expect(ledger.threadRetroConclusion({
      requestId: requestId('retro-collision'), workspaceId: alpha, threadRef,
      body: 'A different conclusion.', actor: agentTeamAssistantActor(), authorizedBy: agentTeamHumanActor(),
    })).rejects.toThrow(/reused with a different operation or payload/)
  })

  it('rejects a retro conclusion without Human authority', async () => {
    const { ledger, memberActor, threadRef } = await retroSetup()
    await expect(ledger.threadRetroConclusion({
      requestId: requestId('retro-no-human'), workspaceId: alpha, threadRef,
      body: 'Unauthorized conclusion.',
      actor: agentTeamAssistantActor(), authorizedBy: memberActor as never,
    })).rejects.toThrow(/Human authority/)
  })

  it('rejects a sender that is not the Team Assistant', async () => {
    const { ledger, memberActor, threadRef } = await retroSetup()
    await expect(ledger.threadRetroConclusion({
      requestId: requestId('retro-no-assistant'), workspaceId: alpha, threadRef,
      body: 'Member-voiced conclusion.',
      actor: memberActor as never, authorizedBy: agentTeamHumanActor(),
    })).rejects.toThrow(/Team Assistant authority/)
  })

  it('rejects an empty conclusion body', async () => {
    const { ledger, threadRef } = await retroSetup()
    await expect(ledger.threadRetroConclusion({
      requestId: requestId('retro-empty'), workspaceId: alpha, threadRef,
      body: '   ', actor: agentTeamAssistantActor(), authorizedBy: agentTeamHumanActor(),
    })).rejects.toThrow(/empty/)
  })

  it('rejects a retro conclusion on a closed Task until it reopens', async () => {
    const test = await harness()
    const ledger = replayLedger(test)
    const { member, actor } = await addLedgerMember(ledger)
    const channel = await ledger.createChannel({ requestId: requestId('closed-retro-channel'), workspaceId: alpha, name: 'retro', description: '', memberIds: [member.memberId], actor: agentTeamHumanActor() })
    const sent = withTask(committed((await ledger.sendMessage({ requestId: requestId('closed-retro-task'), workspaceId: alpha, channelRef: channel.value.channel.channelRef, body: 'Task to retro', asTask: true, actor })).value))
    committed((await ledger.changeTask({ requestId: requestId('closed-retro-close'), workspaceId: alpha, taskRef: sent.task.taskRef, action: 'close', baseRevision: sent.thread.revision, actor: agentTeamHumanActor() })).value)
    await expect(ledger.threadRetroConclusion({
      requestId: requestId('closed-retro-conclusion'), workspaceId: alpha, threadRef: sent.thread.threadRef,
      body: 'Late conclusion.', actor: agentTeamAssistantActor(), authorizedBy: agentTeamHumanActor(),
    })).rejects.toThrow(/reopen/)
  })
})
