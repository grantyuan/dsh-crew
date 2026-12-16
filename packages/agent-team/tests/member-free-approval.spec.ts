import { mkdtemp, mkdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
// Every test here boots a whole Host harness over a throwaway tree; the shared
// boot keeps the file at one boot total. Carry the slow-lane headroom the other
// harness suites use.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 })
import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import Include from '@deepseek-ai/cordis-plugin-include'
import Group from '@deepseek-ai/cordis-plugin-group'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import type { Agent } from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import AgentPreset from '@deepseek-ai/dsh-agent-preset'
import AgentPresetRegistry from '@deepseek-ai/dsh-agent-preset-registry'
import LlmRuntime, { ToolCallId, LlmAdapter } from '@deepseek-ai/dsh-llm'
import type { GenerateOptions, StreamChunk } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import SessionStore from '@deepseek-ai/dsh-session-store'
import * as JsonlSessionPersistence from '@deepseek-ai/dsh-session-persistence-jsonl'
import Storage from '@deepseek-ai/dsh-storage'
import { DomainFacility, type KvTable } from '@deepseek-ai/dsh-storage-domain'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import * as NativeToolExecutor from '@deepseek-ai/dsh-tool-registry-native'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import AgentTeam, { AGENT_TEAM_HUMAN_MEMBER_ID } from '../src/index.ts'
import { AgentTeamLedger } from '../src/ledger.ts'
import { freeRequestNotice, freeDecisionNotice } from '../src/free-request.ts'
import type {
  AgentTeamChannelRef, AgentTeamMemberId, AgentTeamOperation, AgentTeamOperationId, AgentTeamRequestId,
} from '../src/types.ts'
import { MemoryStorageBackend } from './helpers/memory-backend.ts'
import { executeToolCall } from './helpers/tool-call.ts'

/**
 * The free-approval rule at the Host facade: `team_set_status('free')` is
 * intercepted into the ledger request op (never a status commit), the new
 * leader path decides it end-to-end, and the two Host notices — the request
 * wake to the Human + designated Leader under the Assistant's voice, the
 * decision wake to the Member under the deciding actor's authority — ride the
 * ordinary message-sent facts this file asserts on.
 */

const sharedCleanups: Array<() => Promise<void>> = []
/** Per-test disposers (logger spies): drained after each test. */
let testCleanups: Array<() => Promise<void> | void> = []
const originalDshHome = process.env.DSH_HOME
const requestId = (value: string): AgentTeamRequestId => value as AgentTeamRequestId

afterEach(async () => {
  await Promise.all(testCleanups.splice(0).map(cleanup => cleanup()))
})

afterAll(async () => {
  await Promise.all(sharedCleanups.splice(0).map(cleanup => cleanup()))
  if (originalDshHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = originalDshHome
})

class EmptyAdapter extends LlmAdapter {
  override resolveModel(provider: string, model: string) { return Promise.resolve({ provider, id: model, name: model, context: { contextWindow: 320_000 } }) }
  async * stream(_options: GenerateOptions): AsyncIterable<StreamChunk> { yield* [] }
}

async function buildSharedHarness(): Promise<{
  readonly ctx: Context
  readonly workspaces: Map<WorkspaceId, { id: WorkspaceId; path: string; attachSession: () => Promise<void> }>
  readonly facility: DomainFacility
  readonly project: string
}> {
  const root = await mkdtemp(join(tmpdir(), 'dsh-crew-free-approval-'))
  const project = join(root, 'project')
  const persistence = join(root, 'sessions')
  await Promise.all([mkdir(project), mkdir(persistence)])
  process.env.DSH_HOME = join(root, 'dsh-home')
  // The real Team tool package rides the preset, so the tool-visible text and
  // the preset roster validation (which must know team_agree_agent_free) run
  // exactly as shipped.
  const teamMemberPlugins = [
    { id: 'member-context', name: '@grantyuan/dsh-crew/member-context' },
    { id: 'team-tools', name: '@grantyuan/dsh-crew/tools' },
  ]

  const ctx = new Context()
  ctx.baseUrl = pathToFileURL(resolve(import.meta.dirname, '../../../')).href + '/'
  await ctx.plugin(Loader)
  ctx.loader.builtins.include = Include
  ctx.loader.builtins.group = Group
  await ctx.plugin(LlmRuntime)
  // The commit wakes run real Member turns; the empty adapter keeps them
  // deterministic (a faulting generation is fine — the notices are the facts).
  ctx.llm.registerAdapter(['mock'], new EmptyAdapter())
  await ctx.plugin(SessionStore)
  await ctx.plugin(PersistedSessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(NativeToolExecutor)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(AgentLoop, { agents: [] })
  ctx.provide('agentDefaultModel', { currentSelection: () => ({ provider: 'mock', model: 'mock' }) })
  ctx.provide('tokenMeter', { measure: () => ({ totalTokens: 0 }) })
  await ctx.plugin(JsonlSessionPersistence, { root: persistence })
  await ctx.plugin(AgentPresetRegistry, { default: 'team-member' })
  await ctx.plugin(AgentPreset, { id: 'team-member', plugins: teamMemberPlugins })
  await ctx.plugin(Storage)
  ctx.storage.backend.register('memory', new MemoryStorageBackend())
  const facility = new DomainFacility(ctx, { backend: 'memory', routes: {} })
  ctx.storage.mount('domain', facility)
  ctx.provide('storageDomain', facility)
  // One Workspace per fixture: the designated-Leader lookup is per Workspace,
  // so sharing one across tests would point every notice at the first test's
  // Leader and let wakes and supervision noise cross test rosters.
  const workspaces = new Map<WorkspaceId, { id: WorkspaceId; path: string; attachSession: () => Promise<void> }>()
  ctx.provide('workspaceRegistry', {
    get: (id: WorkspaceId) => workspaces.get(id),
    list: () => [...workspaces.values()],
    archiveSession: async () => {},
  })
  await ctx.plugin(AgentTeam)
  sharedCleanups.push(async () => { await ctx.fiber.dispose(); await facility.closeAll(); await rm(root, { recursive: true, force: true }) })
  return { ctx, workspaces, facility, project }
}

// Isolation invariant: the shared ledger never forgets, so every handle and
// requestId is unique per test (t1..t8 prefixes).
let shared: Awaited<ReturnType<typeof buildSharedHarness>>

beforeAll(async () => {
  shared = await buildSharedHarness()
})

function operationsTable(): KvTable<AgentTeamOperationId, AgentTeamOperation> {
  return shared.facility.get('agent_team')!.table('operations') as unknown as KvTable<AgentTeamOperationId, AgentTeamOperation>
}

function operationsOfKind(kind: AgentTeamOperation['kind']): AgentTeamOperation[] {
  return [...operationsTable().entries()].map(([, operation]) => operation)
    .filter(operation => operation.kind === kind)
    .sort((left, right) => left.sequence - right.sequence)
}

/** A cold ledger over the same table: sequential-replay validation must accept the stored records. */
function replayedLedger(): AgentTeamLedger {
  return new AgentTeamLedger(operationsTable())
}

interface MemberFacts {
  readonly memberId: AgentTeamMemberId
  readonly sessionId: SessionId
}

async function addMember(workspaceId: WorkspaceId, channelRef: AgentTeamChannelRef, handle: string, leader = false): Promise<MemberFacts> {
  const added = await shared.ctx.agentTeam.addMember({
    requestId: requestId(`add-${handle}`), workspaceId, handle, description: 'Free-approval member',
    presetId: 'team-member', channelRefs: [channelRef],
  })
  expect(added.status.availability, JSON.stringify(added.status)).toBe('active')
  if (leader) {
    await shared.ctx.agentTeam.updateMember({ requestId: requestId(`designate-${handle}`),
      memberId: added.status.member.memberId, handle: added.status.member.handle, description: added.status.member.description, leader: true })
  }
  return { memberId: added.status.member.memberId, sessionId: added.status.member.sessionId }
}

function liveAgent(facts: MemberFacts): Agent {
  const agent = shared.ctx.agents.get(facts.sessionId)
  expect(agent).toBeDefined()
  return agent!
}

/** One fresh roster row — its own Workspace, one shared Channel, a designated Leader, and a plain bystander. */
async function freeApprovalFixture(seed: string): Promise<{
  readonly workspaceId: WorkspaceId
  readonly asker: MemberFacts
  readonly lead: MemberFacts
  readonly bystander: MemberFacts
}> {
  const workspaceId = WorkspaceId(`workspace:${seed}`)
  shared.workspaces.set(workspaceId, { id: workspaceId, path: shared.project, attachSession: async () => {} })
  const channel = await shared.ctx.agentTeam.createChannel({ requestId: requestId(`channel-${seed}`), workspaceId,
    name: `work-${seed}`, description: '', memberIds: [] })
  const channelRef = channel.channel.channelRef
  const asker = await addMember(workspaceId, channelRef, `${seed}-asker`)
  const lead = await addMember(workspaceId, channelRef, `${seed}-lead`, true)
  const bystander = await addMember(workspaceId, channelRef, `${seed}-peer`)
  return { workspaceId, asker, lead, bystander }
}

/** The Member one operation names — the member-scoped facts this suite filters on. */
function operationMemberId(operation: AgentTeamOperation): AgentTeamMemberId | undefined {
  return (operation.data as { readonly memberId?: AgentTeamMemberId }).memberId
}

/** The message-sent facts, narrowed to what the notice assertions need. */
interface NoticeFact {
  readonly actor: AgentTeamOperation['actor']
  readonly workspaceId: WorkspaceId
  readonly mentions: readonly AgentTeamMemberId[]
  readonly body: string
}

function noticeFact(operation: AgentTeamOperation): NoticeFact {
  const data = operation.data as { readonly workspaceId: WorkspaceId; readonly mentions: readonly AgentTeamMemberId[]; readonly message: { readonly body: string } }
  return { actor: operation.actor, workspaceId: data.workspaceId, mentions: data.mentions, body: data.message.body }
}

/** The free-request wake: the Assistant-voiced notice naming the Human and the Leader. */
function requestNoticeOperations(handle: string): NoticeFact[] {
  return operationsOfKind('team/message-sent').map(noticeFact)
    .filter(notice => notice.actor.kind === 'assistant' && notice.body === freeRequestNotice(handle))
}

/** The decision wake for one Member: the deciding actor's notice carrying the fixed prose. */
function decisionNoticeOperations(handle: string, decision: 'granted' | 'denied'): NoticeFact[] {
  return operationsOfKind('team/message-sent').map(noticeFact)
    .filter(notice => notice.body === freeDecisionNotice(handle, decision))
}

/** The notice rides a fire-and-forget announce behind the ledger's serialized queue, so the test polls until it lands. */
async function waitForNotice<T>(found: () => readonly T[]): Promise<T> {
  await vi.waitFor(() => expect(found()).toHaveLength(1), { timeout: 10_000, interval: 100 })
  return found()[0]!
}

describe('Agent Team free approval facade', () => {
  it('routes team_set_status free into the request op: waiting status, pending mark, no status commit', async () => {
    const { workspaceId, asker } = await freeApprovalFixture('t1')
    const agent = liveAgent(asker)
    const committedReceipts: string[] = []
    const off = shared.ctx.on('agent-team/committed', ({ receipt }: { receipt: { operationId: string } }) => {
      committedReceipts.push(receipt.operationId)
    })
    testCleanups.push(() => { off() })

    const result = await shared.ctx.agentTeam.setMemberStatusForAgent(agent, {
      requestId: requestId('t1-free'), workspaceId, memberId: asker.memberId, status: 'free',
    })
    // The tool-visible answer is the request routing, not a committed status.
    expect(result.kind).toBe('requested')
    if (result.kind !== 'requested') throw new Error('expected the requested branch')
    expect(result.status).toBe('waiting')
    expect(result.member.workStatus).toBe('waiting')
    expect(result.member.freeRequest).toEqual({ requestedAt: result.receipt.occurredAt })

    // The ledger holds the request fact and never a status change for this call.
    const requests = operationsOfKind('team/member-free-requested').filter(operation => operationMemberId(operation) === asker.memberId)
    expect(requests).toHaveLength(1)
    expect(requests[0]).toMatchObject({
      actor: { kind: 'member', memberId: asker.memberId },
      data: { memberId: asker.memberId, workspaceId, previous: 'idle' },
    })
    expect(operationsOfKind('team/member-status-changed').filter(operation => operationMemberId(operation) === asker.memberId)).toHaveLength(0)
    // The commit wake rides the same seam `setMemberStatus` uses.
    expect(committedReceipts).toEqual([result.receipt.operationId])
    expect(replayedLedger().getMember(asker.memberId)?.workStatus).toBe('waiting')
  })

  it('announces the request to the Human and the designated Leader under the Assistant voice', async () => {
    const { workspaceId, asker, lead } = await freeApprovalFixture('t2')
    const agent = liveAgent(asker)
    await shared.ctx.agentTeam.setMemberStatusForAgent(agent, {
      requestId: requestId('t2-free'), workspaceId, memberId: asker.memberId, status: 'free',
    })
    const notice = await waitForNotice(() => requestNoticeOperations('t2-asker'))
    expect(notice.actor).toMatchObject({ kind: 'assistant' })
    expect(notice.workspaceId).toBe(workspaceId)
    // Explicit recipients: the Human plus the Workspace's designated leader.
    expect(notice.mentions).toContain(AGENT_TEAM_HUMAN_MEMBER_ID)
    expect(notice.mentions).toContain(lead.memberId)
  })

  it('answers the tool call with the request-submitted text and refuses a second pending request', async () => {
    const { workspaceId, asker } = await freeApprovalFixture('t3')
    const agent = liveAgent(asker)
    const called = await executeToolCall(shared.ctx.tools, agent, ToolCallId('t3-free-call'), 'team_set_status',
      { status: 'free', workspace: workspaceId })
    expect(called.isError, JSON.stringify(called.content)).toBe(false)
    const text = called.content.map(block => block.type === 'text' ? block.text : '').join('\n')
    expect(text).toContain('Free request submitted — awaiting approval from the Human or your Team leader; keep working meanwhile.')
    expect(text).not.toContain('Status committed')

    await expect(shared.ctx.agentTeam.setMemberStatusForAgent(agent, {
      requestId: requestId('t3-free-again'), workspaceId, memberId: asker.memberId, status: 'free',
    })).rejects.toThrow(/pending free request/)
    expect(operationsOfKind('team/member-free-requested').filter(operation => operationMemberId(operation) === asker.memberId)).toHaveLength(1)
  })

  it('the designated leader agrees end-to-end: free lands, the mark clears, the notice rides the leader authority', async () => {
    const { workspaceId, asker, lead } = await freeApprovalFixture('t4')
    await shared.ctx.agentTeam.setMemberStatusForAgent(liveAgent(asker), {
      requestId: requestId('t4-free'), workspaceId, memberId: asker.memberId, status: 'free',
    })

    const decided = await shared.ctx.agentTeam.agreeAgentFreeForAgent(liveAgent(lead), {
      requestId: requestId('t4-agree'), workspaceId, memberId: asker.memberId, decision: 'agree',
    })
    expect(decided.kind).toBe('committed')
    expect(decided.decision).toBe('granted')
    expect(decided.member.workStatus).toBe('free')
    expect(decided.member.freeRequest).toBeUndefined()

    const decisions = operationsOfKind('team/member-free-decided').filter(operation => operationMemberId(operation) === asker.memberId)
    expect(decisions).toHaveLength(1)
    expect(decisions[0]).toMatchObject({
      actor: { kind: 'member', memberId: lead.memberId },
      data: { memberId: asker.memberId, workspaceId, decision: 'granted', previous: 'waiting' },
    })

    // The decision wake is the deciding Leader's own message to the Member;
    // the stored op (deciding actor + direct mention) is the delivery proof.
    const notice = await waitForNotice(() => decisionNoticeOperations('t4-asker', 'granted'))
    expect(notice.actor).toMatchObject({ kind: 'member', memberId: lead.memberId })
    expect(notice.mentions).toContain(asker.memberId)
    // The notice reports the approval, it does not resume the Member: the
    // granted Member stays sealed `free` — no delivery flip, no status fact.
    expect(replayedLedger().getMember(asker.memberId)?.workStatus).toBe('free')
    expect(operationsOfKind('team/member-status-changed').filter(operation => operationMemberId(operation) === asker.memberId)).toHaveLength(0)
  })

  it('the designated leader denies end-to-end: idle again, and the notice says to continue working', async () => {
    const { workspaceId, asker, lead } = await freeApprovalFixture('t5')
    await shared.ctx.agentTeam.setMemberStatusForAgent(liveAgent(asker), {
      requestId: requestId('t5-free'), workspaceId, memberId: asker.memberId, status: 'free',
    })

    const decided = await shared.ctx.agentTeam.agreeAgentFreeForAgent(liveAgent(lead), {
      requestId: requestId('t5-deny'), workspaceId, memberId: asker.memberId, decision: 'deny',
    })
    expect(decided.decision).toBe('denied')
    expect(decided.member.workStatus).toBe('idle')
    expect(decided.member.freeRequest).toBeUndefined()

    const notice = await waitForNotice(() => decisionNoticeOperations('t5-asker', 'denied'))
    expect(notice.actor).toMatchObject({ kind: 'member', memberId: lead.memberId })
    expect(notice.mentions).toContain(asker.memberId)
    // The denied Member stays at the committed `idle` — reachable and working.
    expect(replayedLedger().getMember(asker.memberId)?.workStatus).toBe('idle')
    expect(operationsOfKind('team/member-status-changed').filter(operation => operationMemberId(operation) === asker.memberId)).toHaveLength(0)
  })

  it('a non-leader member cannot decide through the tool path and commits nothing', async () => {
    const { workspaceId, asker, bystander } = await freeApprovalFixture('t6')
    await shared.ctx.agentTeam.setMemberStatusForAgent(liveAgent(asker), {
      requestId: requestId('t6-free'), workspaceId, memberId: asker.memberId, status: 'free',
    })
    await expect(shared.ctx.agentTeam.agreeAgentFreeForAgent(liveAgent(bystander), {
      requestId: requestId('t6-agree'), workspaceId, memberId: asker.memberId, decision: 'agree',
    })).rejects.toThrow(/only the Human or the designated Team leader can decide a Member's free request/)
    expect(operationsOfKind('team/member-free-decided').filter(operation => operationMemberId(operation) === asker.memberId)).toHaveLength(0)
    expect(decisionNoticeOperations('t6-asker', 'granted')).toHaveLength(0)
    expect(replayedLedger().getMember(asker.memberId)?.workStatus).toBe('waiting')
  })

  it('the facade boundary refuses a decision value outside the agree/deny pair', async () => {
    const { workspaceId, asker, lead } = await freeApprovalFixture('t7')
    await shared.ctx.agentTeam.setMemberStatusForAgent(liveAgent(asker), {
      requestId: requestId('t7-free'), workspaceId, memberId: asker.memberId, status: 'free',
    })
    await expect(shared.ctx.agentTeam.agreeAgentFreeForAgent(liveAgent(lead), {
      requestId: requestId('t7-bad'), workspaceId, memberId: asker.memberId, decision: 'granted' as 'agree',
    })).rejects.toThrow(/'granted' is not a free decision; a decision is 'agree' or 'deny'/)
    expect(operationsOfKind('team/member-free-decided').filter(operation => operationMemberId(operation) === asker.memberId)).toHaveLength(0)
  })

  it('a sealed approver cannot crash the committed request: the notice fails silently', async () => {
    const { workspaceId, asker, lead } = await freeApprovalFixture('t8')
    // The designated Leader seals itself busy: the Assistant can no longer
    // reach it with the request notice.
    await shared.ctx.agentTeam.setMemberStatusForAgent(liveAgent(lead), {
      requestId: requestId('t8-busy'), workspaceId, memberId: lead.memberId, status: 'busy',
    })
    const warnings: string[] = []
    const original = shared.ctx.logger.warn.bind(shared.ctx.logger)
    shared.ctx.logger.warn = (message: unknown, ...rest: unknown[]) => { warnings.push(String(message)); original(message, ...rest) }
    testCleanups.push(() => { shared.ctx.logger.warn = original })

    const result = await shared.ctx.agentTeam.setMemberStatusForAgent(liveAgent(asker), {
      requestId: requestId('t8-free'), workspaceId, memberId: asker.memberId, status: 'free',
    })
    expect(result.kind).toBe('requested')
    expect(operationsOfKind('team/member-free-requested').filter(operation => operationMemberId(operation) === asker.memberId)).toHaveLength(1)
    // The sealed leader suppressed the notice, and the failure only logged.
    await vi.waitFor(() => {
      expect(warnings.some(message => message.includes('free request notice') && message.includes('was not delivered'))).toBe(true)
    })
    expect(requestNoticeOperations('t8-asker')).toHaveLength(0)
    expect(replayedLedger().getMember(asker.memberId)?.workStatus).toBe('waiting')
  })

  it('the leader tool call renders the committed decision through the real tool', async () => {
    const { workspaceId, asker, lead, bystander } = await freeApprovalFixture('t9')
    await shared.ctx.agentTeam.setMemberStatusForAgent(liveAgent(asker), {
      requestId: requestId('t9-free'), workspaceId, memberId: asker.memberId, status: 'free',
    })
    const decided = await executeToolCall(shared.ctx.tools, liveAgent(lead), ToolCallId('t9-agree'), 'team_agree_agent_free',
      { member: asker.memberId, decision: 'agree', workspace: workspaceId })
    expect(decided.isError, JSON.stringify(decided.content)).toBe(false)
    const text = decided.content.map(block => block.type === 'text' ? block.text : '').join('\n')
    expect(text).toContain("Committed — @t9-asker's free request granted")
    expect(text).toContain('is now free')

    // Missing and invalid params refuse before any ledger call: the declared
    // schema's violations are the model-facing text.
    const missingMember = await executeToolCall(shared.ctx.tools, liveAgent(lead), ToolCallId('t9-missing'), 'team_agree_agent_free',
      { decision: 'agree', workspace: workspaceId })
    expect(missingMember.isError).toBe(true)
    expect(missingMember.content.map(block => block.type === 'text' ? block.text : '').join('\n')).toContain('missing required property "member"')
    const badDecision = await executeToolCall(shared.ctx.tools, liveAgent(lead), ToolCallId('t9-bad'), 'team_agree_agent_free',
      { member: bystander.memberId, decision: 'granted', workspace: workspaceId })
    expect(badDecision.isError).toBe(true)
    expect(badDecision.content.map(block => block.type === 'text' ? block.text : '').join('\n')).toContain('must be one of')

    // The ledger's authority line surfaces verbatim through the tool error.
    const refused = await executeToolCall(shared.ctx.tools, liveAgent(bystander), ToolCallId('t9-refused'), 'team_agree_agent_free',
      { member: asker.memberId, decision: 'agree', workspace: workspaceId })
    expect(refused.isError).toBe(true)
    expect(refused.content.map(block => block.type === 'text' ? block.text : '').join('\n'))
      .toContain("only the Human or the designated Team leader can decide a Member's free request")
  })

  it('the Human remote decides without a designated leader: human actor injected, the notice rides the Member Channel', async () => {
    // No designated Leader exists here: the member-actor branch would refuse,
    // so only the injected human authority can carry this decision.
    const workspaceId = WorkspaceId('workspace:t10')
    shared.workspaces.set(workspaceId, { id: workspaceId, path: shared.project, attachSession: async () => {} })
    const channel = await shared.ctx.agentTeam.createChannel({ requestId: requestId('channel-t10'), workspaceId,
      name: 'work-t10', description: '', memberIds: [] })
    const asker = await addMember(workspaceId, channel.channel.channelRef, 't10-asker')
    await shared.ctx.agentTeam.setMemberStatusForAgent(liveAgent(asker), {
      requestId: requestId('t10-free'), workspaceId, memberId: asker.memberId, status: 'free',
    })

    const decided = await shared.ctx.agentTeam.memberFreeDecide({
      requestId: requestId('t10-grant'), workspaceId, memberId: asker.memberId, decision: 'granted',
    })
    expect(decided.kind).toBe('committed')
    expect(decided.decision).toBe('granted')
    expect(decided.member.workStatus).toBe('free')
    expect(decided.member.freeRequest).toBeUndefined()

    const decisions = operationsOfKind('team/member-free-decided').filter(operation => operationMemberId(operation) === asker.memberId)
    expect(decisions).toHaveLength(1)
    // The Client sent no actor: the Remote injected the Human's authority.
    expect(decisions[0]).toMatchObject({
      actor: { kind: 'human' },
      data: { memberId: asker.memberId, workspaceId, decision: 'granted', previous: 'waiting' },
    })
    const notice = await waitForNotice(() => decisionNoticeOperations('t10-asker', 'granted'))
    expect(notice.actor).toMatchObject({ kind: 'human' })
    expect(notice.workspaceId).toBe(workspaceId)
    expect(notice.mentions).toContain(asker.memberId)
    expect(replayedLedger().getMember(asker.memberId)?.workStatus).toBe('free')
  })

  it('the browser-safe roster projection carries the pending request, and a Human denial clears it', async () => {
    const { workspaceId, asker } = await freeApprovalFixture('t11')
    await shared.ctx.agentTeam.setMemberStatusForAgent(liveAgent(asker), {
      requestId: requestId('t11-free'), workspaceId, memberId: asker.memberId, status: 'free',
    })
    // The pending mark rides the member entity, so the browser-safe Omit
    // projection passes it through untouched: the row's marker reads this.
    const pending = shared.ctx.agentTeam.membersForClient({ workspaceId })
      .find(status => status.member.memberId === asker.memberId)
    expect(pending?.member.workStatus).toBe('waiting')
    expect(pending?.member.freeRequest).toEqual({ requestedAt: expect.any(String) })
    expect(pending?.member).not.toHaveProperty('privateMemoryPath')

    const denied = await shared.ctx.agentTeam.memberFreeDecide({
      requestId: requestId('t11-deny'), workspaceId, memberId: asker.memberId, decision: 'denied',
    })
    expect(denied.decision).toBe('denied')
    expect(denied.member.workStatus).toBe('idle')
    const cleared = shared.ctx.agentTeam.membersForClient({ workspaceId })
      .find(status => status.member.memberId === asker.memberId)
    expect(cleared?.member.freeRequest).toBeUndefined()
    expect(cleared?.member.workStatus).toBe('idle')
    const notice = await waitForNotice(() => decisionNoticeOperations('t11-asker', 'denied'))
    expect(notice.actor).toMatchObject({ kind: 'human' })
    expect(notice.mentions).toContain(asker.memberId)
  })
})
