import { afterEach, describe, expect, it, vi } from 'vitest'
// Ledger-only suite: keep the same headroom as the other ledger suites.
vi.setConfig({ testTimeout: 30_000 })
import { Context } from '@deepseek-ai/cordis'
import Storage from '@deepseek-ai/dsh-storage'
import { DomainFacility } from '@deepseek-ai/dsh-storage-domain'
import type { KvTable } from '@deepseek-ai/dsh-storage-domain'
import { SessionId } from '@deepseek-ai/dsh-session'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { MemoryStorageBackend } from './helpers/memory-backend.ts'
import {
  AgentTeamDeliveryBlockedError,
  AgentTeamLedger,
  agentTeamAssistantActor,
  agentTeamHumanActor,
} from '../src/ledger.ts'
import type { AgentTeamLedgerOptions } from '../src/ledger.ts'
import { agentTeamDomainSpec } from '../src/spec.ts'
import type {
  AgentTeamChannelRef, AgentTeamMemberActor, AgentTeamMemberId,
  AgentTeamOperation, AgentTeamOperationId, AgentTeamRequestId,
} from '../src/types.ts'

/**
 * Member free request and approval: the ledger facts behind the free-approval
 * rule. Calling for `free` is no longer a plain status change — a Member
 * declares a request (status `waiting`, one pending `freeRequest` mark), and
 * the Human or the designated Leader decides it (granted → `free`, denied →
 * `idle`, the mark cleared either way). A granted Member is sealed by the
 * existing delivery gate; a denied Member is reachable again.
 */

const cleanups: Array<() => Promise<void>> = []
const alpha = WorkspaceId('workspace:alpha')
const beta = WorkspaceId('workspace:beta')
const requestId = (value: string): AgentTeamRequestId => value as AgentTeamRequestId
const human = agentTeamHumanActor()
const assistant = agentTeamAssistantActor()

afterEach(async () => {
  await Promise.all(cleanups.splice(0).map(cleanup => cleanup()))
})

async function openLedger(): Promise<{ readonly ledger: AgentTeamLedger; readonly table: KvTable<AgentTeamOperationId, AgentTeamOperation> }> {
  let tick = 0
  const options: AgentTeamLedgerOptions = { occurredAt: () => new Date(Date.UTC(2026, 0, 1, 0, 0, tick++)).toISOString() }
  const ctx = new Context()
  await ctx.plugin(Storage)
  ctx.storage.backend.register('memory', new MemoryStorageBackend())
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
const plannerId = 'member:agent-planner' as AgentTeamMemberId
const visitorId = 'member:agent-visitor' as AgentTeamMemberId
const scout = memberActor(scoutId, 'scout')
const planner = memberActor(plannerId, 'planner')
const visitor = memberActor(visitorId, 'visitor')

function agentMember(memberId: AgentTeamMemberId, handle: string, leader = false) {
  return { memberId, sessionId: SessionId('session:' + memberId), workspaceId: alpha, handle,
    description: handle + ' work', presetId: 'team-member', privateMemoryPath: '/tmp/' + handle,
    state: 'enabled' as const, ...(leader ? { leader: true } : {}) }
}

async function seedTeam(ledger: AgentTeamLedger): Promise<AgentTeamChannelRef> {
  await ledger.initialize()
  const channel = (await ledger.createChannel({ requestId: requestId('channel-a'), workspaceId: alpha,
    name: 'alpha-one', description: 'Alpha one', memberIds: [], actor: human })).value.channel
  await ledger.addMember({ requestId: requestId('member-scout'), workspaceId: alpha, handle: 'scout',
    description: 'Scout work', presetId: 'team-member', channelRefs: [channel.channelRef], actor: human,
    member: agentMember(scoutId, 'scout') })
  await ledger.addMember({ requestId: requestId('member-planner'), workspaceId: alpha, handle: 'planner',
    description: 'Planner work', presetId: 'team-member', channelRefs: [channel.channelRef], actor: human,
    member: agentMember(plannerId, 'planner', true) })
  await ledger.addMember({ requestId: requestId('member-visitor'), workspaceId: alpha, handle: 'visitor',
    description: 'Visitor work', presetId: 'team-member', channelRefs: [channel.channelRef], actor: human,
    member: agentMember(visitorId, 'visitor') })
  return channel.channelRef
}

function operationsOfKind(table: KvTable<AgentTeamOperationId, AgentTeamOperation>, kind: AgentTeamOperation['kind']): AgentTeamOperation[] {
  return [...table.entries()].map(([, operation]) => operation)
    .filter(operation => operation.kind === kind)
    .sort((left, right) => left.sequence - right.sequence)
}

describe('Member free request ledger facts', () => {
  it('commits the self-declared request: waiting status, pending mark, previous recorded', async () => {
    const { ledger, table } = await openLedger()
    await seedTeam(ledger)
    const request = await ledger.requestMemberFree({ requestId: requestId('free-ask'), workspaceId: alpha, actor: scout })
    if (request.value.kind !== 'committed') throw new Error('expected committed request')
    expect(request.value.member.workStatus).toBe('waiting')
    expect(request.value.member.freeRequest).toEqual({ requestedAt: request.value.receipt.occurredAt })
    // The declared status before the request proves the default is idle, and
    // the request stamp is the committing operation's own instant.
    const recorded = operationsOfKind(table, 'team/member-free-requested').at(-1)
    expect(recorded).toMatchObject({
      actor: { kind: 'member', memberId: scoutId },
      data: { memberId: scoutId, workspaceId: alpha, previous: 'idle', requestedAt: recorded?.occurredAt },
    })
  })

  it('refuses a second request while one is pending and a request while already free', async () => {
    const { ledger } = await openLedger()
    await seedTeam(ledger)
    const first = await ledger.requestMemberFree({ requestId: requestId('free-ask-1'), workspaceId: alpha, actor: scout })
    expect(first.value.kind).toBe('committed')
    await expect(ledger.requestMemberFree({ requestId: requestId('free-ask-2'), workspaceId: alpha, actor: scout }))
      .rejects.toThrow(/pending free request/)
    // The ledger-level self statuses keep their current allowed set, so a
    // Member can reach `free` directly here; a free Member needs no request.
    await ledger.setMemberStatus({ requestId: requestId('status-free'), workspaceId: alpha, memberId: visitorId, actor: visitor, status: 'free' })
    await expect(ledger.requestMemberFree({ requestId: requestId('free-ask-3'), workspaceId: alpha, actor: visitor }))
      .rejects.toThrow(/already free/)
  })

  it('refuses an imposter handle, a non-Member identity, and a Member outside the Workspace', async () => {
    const { ledger } = await openLedger()
    await seedTeam(ledger)
    await expect(ledger.requestMemberFree({ requestId: requestId('free-ask-imposter'), workspaceId: alpha,
      actor: { kind: 'member', memberId: scoutId, handle: 'imposter' } as AgentTeamMemberActor }))
      .rejects.toThrow(/lacks enabled Member authority/)
    await expect(ledger.requestMemberFree({ requestId: requestId('free-ask-human'), workspaceId: alpha,
      actor: { kind: 'member', memberId: human.memberId, handle: human.handle } as AgentTeamMemberActor }))
      .rejects.toThrow(/unknown Agent Member/)
    await expect(ledger.requestMemberFree({ requestId: requestId('free-ask-beta'), workspaceId: beta, actor: scout }))
      .rejects.toThrow(/is not in Workspace/)
  })

  it('resolves an exact retry and collides on a reused request id', async () => {
    const { ledger, table } = await openLedger()
    await seedTeam(ledger)
    const first = await ledger.requestMemberFree({ requestId: requestId('free-retry'), workspaceId: alpha, actor: scout })
    const position = ledger.position()
    const retry = await ledger.requestMemberFree({ requestId: requestId('free-retry'), workspaceId: alpha, actor: scout })
    expect(retry.value.kind).toBe('resolved')
    if (first.value.kind !== 'committed' || retry.value.kind !== 'resolved') throw new Error('expected committed then resolved')
    expect(retry.value.receipt.operationId).toBe(first.value.receipt.operationId)
    expect(ledger.position()).toBe(position)
    await expect(ledger.requestMemberFree({ requestId: requestId('free-retry'), workspaceId: beta, actor: scout }))
      .rejects.toThrow(/was reused with a different operation or payload/)
    expect(operationsOfKind(table, 'team/member-free-requested')).toHaveLength(1)
  })
})

describe('Member free decision ledger facts', () => {
  it('the Human grants: free committed, the pending mark cleared, and the Member sealed to strangers', async () => {
    const { ledger, table } = await openLedger()
    const channelRef = await seedTeam(ledger)
    await ledger.requestMemberFree({ requestId: requestId('grant-ask'), workspaceId: alpha, actor: scout })
    const position = ledger.position()
    const decided = await ledger.decideMemberFree({ requestId: requestId('grant-decide'), workspaceId: alpha, memberId: scoutId, decision: 'granted', actor: human })
    if (decided.value.kind !== 'committed') throw new Error('expected committed decision')
    expect(decided.value.decision).toBe('granted')
    expect(decided.value.member.workStatus).toBe('free')
    expect(decided.value.member.freeRequest).toBeUndefined()
    const recorded = operationsOfKind(table, 'team/member-free-decided').at(-1)
    expect(recorded).toMatchObject({ actor: { kind: 'human' }, data: { memberId: scoutId, decision: 'granted', previous: 'waiting' } })
    // The granted Member is sealed by the existing delivery gate: an
    // Assistant send is refused pre-commit and leaves no ledger fact.
    await expect(ledger.sendMessage({ requestId: requestId('grant-seal'), workspaceId: alpha, channelRef, body: 'Assistant notice', actor: assistant, recipients: [scoutId] }))
      .rejects.toThrow(AgentTeamDeliveryBlockedError)
    expect(ledger.position()).toBe(position + 1)
  })

  it('the designated Leader grants on the same authority branch', async () => {
    const { ledger } = await openLedger()
    await seedTeam(ledger)
    await ledger.requestMemberFree({ requestId: requestId('leader-ask'), workspaceId: alpha, actor: scout })
    const decided = await ledger.decideMemberFree({ requestId: requestId('leader-decide'), workspaceId: alpha, memberId: scoutId, decision: 'granted', actor: planner })
    expect(decided.value.kind).toBe('committed')
    if (decided.value.kind !== 'committed') throw new Error('expected committed decision')
    expect(decided.value.member.workStatus).toBe('free')
    expect(decided.value.member.freeRequest).toBeUndefined()
  })

  it('denies into idle and the Member is reachable again', async () => {
    const { ledger } = await openLedger()
    const channelRef = await seedTeam(ledger)
    await ledger.requestMemberFree({ requestId: requestId('deny-ask'), workspaceId: alpha, actor: scout })
    const denied = await ledger.decideMemberFree({ requestId: requestId('deny-decide'), workspaceId: alpha, memberId: scoutId, decision: 'denied', actor: human })
    expect(denied.value.kind).toBe('committed')
    if (denied.value.kind !== 'committed') throw new Error('expected committed decision')
    expect(denied.value.decision).toBe('denied')
    expect(denied.value.member.workStatus).toBe('idle')
    expect(denied.value.member.freeRequest).toBeUndefined()
    const send = await ledger.sendMessage({ requestId: requestId('deny-reach'), workspaceId: alpha, channelRef, body: 'Back to work', actor: assistant, recipients: [scoutId] })
    expect(send.value.kind).toBe('committed')
    // The cleared mark lets the Member ask again.
    const again = await ledger.requestMemberFree({ requestId: requestId('deny-ask-2'), workspaceId: alpha, actor: scout })
    expect(again.value.kind).toBe('committed')
  })

  it('refuses a non-leader Member, a decide without a pending request, and a foreign Workspace', async () => {
    const { ledger } = await openLedger()
    await seedTeam(ledger)
    await expect(ledger.decideMemberFree({ requestId: requestId('deny-visitor'), workspaceId: alpha, memberId: scoutId, decision: 'granted', actor: visitor }))
      .rejects.toThrow(/only the Human or the designated Team leader/)
    await expect(ledger.decideMemberFree({ requestId: requestId('deny-nothing'), workspaceId: alpha, memberId: scoutId, decision: 'granted', actor: human }))
      .rejects.toThrow(/no pending free request/)
    await ledger.requestMemberFree({ requestId: requestId('deny-beta-ask'), workspaceId: alpha, actor: scout })
    await expect(ledger.decideMemberFree({ requestId: requestId('deny-beta'), workspaceId: beta, memberId: scoutId, decision: 'granted', actor: human }))
      .rejects.toThrow(/is not in Workspace/)
  })

  it('the designated Leader may decide its own pending request by design', async () => {
    const { ledger } = await openLedger()
    await seedTeam(ledger)
    const asked = await ledger.requestMemberFree({ requestId: requestId('self-ask'), workspaceId: alpha, actor: planner })
    expect(asked.value.kind).toBe('committed')
    const decided = await ledger.decideMemberFree({ requestId: requestId('self-decide'), workspaceId: alpha, memberId: plannerId, decision: 'granted', actor: planner })
    expect(decided.value.kind).toBe('committed')
    if (decided.value.kind !== 'committed') throw new Error('expected committed decision')
    expect(decided.value.member.workStatus).toBe('free')
    expect(decided.value.member.freeRequest).toBeUndefined()
  })

  it('refuses a decision value outside the granted/denied pair before any authority check', async () => {
    const { ledger } = await openLedger()
    await seedTeam(ledger)
    // The literal guard fires ahead of the authority and pending-request
    // checks, so a JS caller cannot commit an undecidable value.
    await expect(ledger.decideMemberFree({ requestId: requestId('bad-decision'), workspaceId: alpha, memberId: scoutId, decision: 'agree' as 'granted', actor: human }))
      .rejects.toThrow(/'agree' is not a free decision; a decision is 'granted' or 'denied'/)
  })

  it('decides in a joined Workspace: participation, not the default Workspace, is the scope', async () => {
    const { ledger } = await openLedger()
    await seedTeam(ledger)
    await ledger.joinWorkspace({ requestId: requestId('join-beta'), workspaceId: beta, memberId: scoutId, actor: human })
    const asked = await ledger.requestMemberFree({ requestId: requestId('beta-ask'), workspaceId: beta, actor: scout })
    expect(asked.value.kind).toBe('committed')
    const decided = await ledger.decideMemberFree({ requestId: requestId('beta-decide'), workspaceId: beta, memberId: scoutId, decision: 'granted', actor: human })
    expect(decided.value.kind).toBe('committed')
    if (decided.value.kind !== 'committed') throw new Error('expected committed decision')
    expect(decided.value.member.workStatus).toBe('free')
    expect(decided.value.member.freeRequest).toBeUndefined()
  })

  it('resolves an exact decide retry and collides on a flipped decision', async () => {
    const { ledger } = await openLedger()
    await seedTeam(ledger)
    await ledger.requestMemberFree({ requestId: requestId('retry-ask'), workspaceId: alpha, actor: scout })
    const first = await ledger.decideMemberFree({ requestId: requestId('retry-decide'), workspaceId: alpha, memberId: scoutId, decision: 'granted', actor: human })
    const position = ledger.position()
    const retry = await ledger.decideMemberFree({ requestId: requestId('retry-decide'), workspaceId: alpha, memberId: scoutId, decision: 'granted', actor: human })
    expect(retry.value.kind).toBe('resolved')
    if (first.value.kind !== 'committed' || retry.value.kind !== 'resolved') throw new Error('expected committed then resolved')
    expect(retry.value.receipt.operationId).toBe(first.value.receipt.operationId)
    expect(ledger.position()).toBe(position)
    await expect(ledger.decideMemberFree({ requestId: requestId('retry-decide'), workspaceId: alpha, memberId: scoutId, decision: 'denied', actor: human }))
      .rejects.toThrow(/was reused with a different operation or payload/)
  })
})

describe('Free request replay validation', () => {
  it('replays the stored chain into an identical projection for both operations', async () => {
    const { ledger, table } = await openLedger()
    await seedTeam(ledger)
    await ledger.requestMemberFree({ requestId: requestId('replay-ask'), workspaceId: alpha, actor: scout })
    await ledger.decideMemberFree({ requestId: requestId('replay-deny'), workspaceId: alpha, memberId: scoutId, decision: 'denied', actor: planner })
    const before = ledger.listMembers()
    // A cold ledger over the same table validates the stored chain during
    // its constructor replay and lands on the same projection.
    const replayed = new AgentTeamLedger(table)
    expect(replayed.listMembers()).toEqual(before)
  })

  it('rejects a forged request whose previous does not match the projection', async () => {
    const { ledger, table } = await openLedger()
    await seedTeam(ledger)
    await ledger.requestMemberFree({ requestId: requestId('forge-ask'), workspaceId: alpha, actor: scout })
    await ledger.decideMemberFree({ requestId: requestId('forge-deny'), workspaceId: alpha, memberId: scoutId, decision: 'denied', actor: human })
    // Chain the forged operation onto the real head so the structural checks
    // pass and the semantic validation is what fails.
    const head = [...table.entries()].map(([, operation]) => operation).sort((a, b) => a.sequence - b.sequence).at(-1)!
    const forged: AgentTeamOperation = {
      kind: 'team/member-free-requested',
      sequence: head.sequence + 1,
      operationId: 'operation:forged-free' as AgentTeamOperationId,
      requestId: requestId('forged-free'),
      occurredAt: new Date(Date.UTC(2026, 0, 1, 1, 0, 0)).toISOString(),
      actor: { ...scout },
      previousOperationId: head.operationId,
      data: { memberId: scoutId, workspaceId: alpha, requestedAt: new Date(Date.UTC(2026, 0, 1, 1, 0, 0)).toISOString(), previous: 'working' },
    }
    await table.put(forged.operationId, forged)
    expect(() => new AgentTeamLedger(table)).toThrow(/invalid Member free request/)
  })

  it('rejects a forged decide with no pending request', async () => {
    const { ledger, table } = await openLedger()
    await seedTeam(ledger)
    const head = [...table.entries()].map(([, operation]) => operation).sort((a, b) => a.sequence - b.sequence).at(-1)!
    const forged: AgentTeamOperation = {
      kind: 'team/member-free-decided',
      sequence: head.sequence + 1,
      operationId: 'operation:forged-decide' as AgentTeamOperationId,
      requestId: requestId('forged-decide'),
      occurredAt: new Date(Date.UTC(2026, 0, 1, 1, 0, 0)).toISOString(),
      actor: { ...human },
      previousOperationId: head.operationId,
      data: { memberId: scoutId, workspaceId: alpha, decision: 'granted', requestedAt: head.occurredAt, previous: 'idle' },
    }
    await table.put(forged.operationId, forged)
    // No pending request exists in the replay projection at that instant.
    expect(() => new AgentTeamLedger(table)).toThrow(/invalid Member free decision/)
  })

  it('rejects a forged decide whose stamp does not bind to the pending request', async () => {
    const { ledger, table } = await openLedger()
    await seedTeam(ledger)
    await ledger.requestMemberFree({ requestId: requestId('stamp-ask'), workspaceId: alpha, actor: scout })
    const head = [...table.entries()].map(([, operation]) => operation).sort((a, b) => a.sequence - b.sequence).at(-1)!
    const forged: AgentTeamOperation = {
      kind: 'team/member-free-decided',
      sequence: head.sequence + 1,
      operationId: 'operation:forged-stamp' as AgentTeamOperationId,
      requestId: requestId('forged-stamp'),
      occurredAt: new Date(Date.UTC(2026, 0, 1, 1, 0, 0)).toISOString(),
      actor: { ...human },
      previousOperationId: head.operationId,
      data: { memberId: scoutId, workspaceId: alpha, decision: 'granted', requestedAt: new Date(Date.UTC(2025, 11, 31)).toISOString(), previous: 'waiting' },
    }
    await table.put(forged.operationId, forged)
    expect(() => new AgentTeamLedger(table)).toThrow(/invalid Member free decision/)
  })
})

describe('Free request change scopes', () => {
  it('wakes the Member workspaces and moves no Thread projection', async () => {
    const { ledger, table } = await openLedger()
    await seedTeam(ledger)
    await ledger.requestMemberFree({ requestId: requestId('scope-ask'), workspaceId: alpha, actor: scout })
    await ledger.decideMemberFree({ requestId: requestId('scope-decide'), workspaceId: alpha, memberId: scoutId, decision: 'granted', actor: human })
    const asked = operationsOfKind(table, 'team/member-free-requested').at(-1)!
    const decided = operationsOfKind(table, 'team/member-free-decided').at(-1)!
    expect(ledger.changeScopesOf(asked)).toEqual([{ kind: 'workspace', workspaceId: alpha }])
    expect(ledger.changeScopesOf(decided)).toEqual([{ kind: 'workspace', workspaceId: alpha }])
  })
})
