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
  AgentTeamChannelRef,
  AgentTeamMemberActor,
  AgentTeamMemberId,
  AgentTeamOperation,
  AgentTeamOperationId,
  AgentTeamRequestId,
  AgentTeamThreadRef,
} from '../src/types.ts'

/**
 * The Human Thread favorite mark (goal item 2): a Human-private bookmark that
 * commits a ledger operation, wakes nobody, and survives replay. These tests
 * pin the toggle semantics (no-op commits nothing, requestId dedupe replays
 * the first receipt), the target/workspace guards, ordering, pagination, the
 * channel filter, and replay equivalence through a fresh ledger.
 */

const cleanups: Array<() => Promise<void>> = []
const alpha = WorkspaceId('workspace:alpha')
const beta = WorkspaceId('workspace:beta')
const requestId = (value: string): AgentTeamRequestId => value as AgentTeamRequestId
const thread = (value: string): AgentTeamThreadRef => value as AgentTeamThreadRef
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

function memberActor(memberId: string, handle: string): AgentTeamMemberActor {
  return { kind: 'member', memberId: memberId as AgentTeamMemberId, handle }
}

async function seed() {
  const opened = await openLedger()
  await opened.ledger.initialize()
  const scout = 'member:scout' as AgentTeamMemberId
  await opened.ledger.addMember({
    requestId: requestId('add:scout'), actor: human, workspaceId: alpha, handle: 'scout',
    description: 'Scout work', presetId: 'team-member', channelRefs: [],
    member: {
      memberId: scout, sessionId: SessionId('session:scout'), workspaceId: alpha, handle: 'scout',
      description: 'Scout work', presetId: 'team-member', privateMemoryPath: '/tmp/scout', state: 'enabled',
    },
  })
  return opened
}

/** One committed task Thread per label; returns its refs. */
async function startThread(
  ledger: AgentTeamLedger,
  label: string,
  channelRef: AgentTeamChannelRef,
  workspaceId: WorkspaceId,
) {
  const started = await ledger.sendMessage({
    asTask: true, requestId: requestId(`start-${label}`), workspaceId, channelRef,
    body: `Task ${label}\nsecond line`, actor: human,
  })
  if (started.value.kind !== 'committed') throw new Error(`expected committed start for ${label}`)
  return {
    threadRef: started.value.thread.threadRef,
    taskRef: started.value.task!.taskRef,
    messageRef: started.value.message.messageRef,
    sequence: started.value.message.sequence,
  }
}

describe('AgentTeam Thread favorites', () => {
  it('stars a Thread for the Human and lists it with its Thread context', async () => {
    const { ledger } = await seed()
    const channel = (await ledger.createChannel({ requestId: requestId('channel-a'), workspaceId: alpha, name: 'alpha-one', description: 'Alpha one', memberIds: [], actor: human })).value.channel
    const started = await startThread(ledger, 'alpha-0', channel.channelRef, alpha)

    const starred = await ledger.setThreadFavorite({ requestId: requestId('fav:1'), workspaceId: alpha, threadRef: started.threadRef, favorite: true, actor: human })
    expect(starred.committed).toBe(true)
    expect(starred.value).toMatchObject({ threadRef: started.threadRef, favorite: true })
    expect(starred.value.favoritedAt).toBeDefined()
    expect(starred.value.receipt).toBeDefined()

    const listed = ledger.threadFavorites(human, { workspaceId: alpha })
    expect(listed.favorites).toHaveLength(1)
    expect(listed.favorites[0]).toMatchObject({
      workspaceId: alpha,
      channelRef: channel.channelRef,
      channelName: 'alpha-one',
      threadRef: started.threadRef,
      taskRef: started.taskRef,
      taskNumber: 1,
      subject: 'Task alpha-0',
      favoritedAt: starred.value.favoritedAt,
      messageCount: 1,
    })
    expect(listed.hasMore).toBe(false)
    // The messageCenter paging contract hands back a cursor whenever the page is non-empty.
    expect(listed.cursor).toBe(listed.favorites[0]!.favoritedSequence)
  })

  it('un-stars again and commits nothing when the toggle matches the current state', async () => {
    const { ledger } = await seed()
    const channel = (await ledger.createChannel({ requestId: requestId('channel-a'), workspaceId: alpha, name: 'alpha-one', description: 'Alpha one', memberIds: [], actor: human })).value.channel
    const started = await startThread(ledger, 'alpha-0', channel.channelRef, alpha)

    await ledger.setThreadFavorite({ requestId: requestId('fav:on'), workspaceId: alpha, threadRef: started.threadRef, favorite: true, actor: human })
    const removed = await ledger.setThreadFavorite({ requestId: requestId('fav:off'), workspaceId: alpha, threadRef: started.threadRef, favorite: false, actor: human })
    expect(removed.committed).toBe(true)
    expect(removed.value.receipt).toBeDefined()
    expect(removed.value.favoritedAt).toBeUndefined()
    expect(ledger.threadFavorites(human, { workspaceId: alpha }).favorites).toEqual([])

    // Same state as the current mark: idempotent no-op, no receipt, no commit.
    const noOp = await ledger.setThreadFavorite({ requestId: requestId('fav:off-again'), workspaceId: alpha, threadRef: started.threadRef, favorite: false, actor: human })
    expect(noOp.committed).toBe(false)
    expect(noOp.value.receipt).toBeUndefined()
    expect(noOp.value).toMatchObject({ threadRef: started.threadRef, favorite: false })
  })

  it('replays a repeated requestId without committing twice', async () => {
    const { ledger } = await seed()
    const channel = (await ledger.createChannel({ requestId: requestId('channel-a'), workspaceId: alpha, name: 'alpha-one', description: 'Alpha one', memberIds: [], actor: human })).value.channel
    const started = await startThread(ledger, 'alpha-0', channel.channelRef, alpha)

    const request = { requestId: requestId('fav:dup'), workspaceId: alpha, threadRef: started.threadRef, favorite: true, actor: human }
    const first = await ledger.setThreadFavorite(request)
    const retry = await ledger.setThreadFavorite(request)
    expect(first.committed).toBe(true)
    expect(retry.committed).toBe(false)
    expect(retry.value).toEqual(first.value)
    expect(retry.value.receipt?.operationId).toBe(first.value.receipt?.operationId)
    expect(ledger.threadFavorites(human, { workspaceId: alpha }).favorites).toHaveLength(1)
  })

  it('rejects unknown Threads and Threads from another Workspace', async () => {
    const { ledger } = await seed()
    const alphaChannel = (await ledger.createChannel({ requestId: requestId('channel-a'), workspaceId: alpha, name: 'alpha-one', description: 'Alpha one', memberIds: [], actor: human })).value.channel
    const betaChannel = (await ledger.createChannel({ requestId: requestId('channel-c'), workspaceId: beta, name: 'beta-one', description: 'Beta one', memberIds: [], actor: human })).value.channel
    const betaThread = await startThread(ledger, 'beta-0', betaChannel.channelRef, beta)

    await expect(ledger.setThreadFavorite({ requestId: requestId('fav:missing'), workspaceId: alpha, threadRef: thread('thread:nope'), favorite: true, actor: human })).rejects.toThrow(/invalid Thread favorite target/)
    await expect(ledger.setThreadFavorite({ requestId: requestId('fav:cross'), workspaceId: alpha, threadRef: betaThread.threadRef, favorite: true, actor: human })).rejects.toThrow(/invalid Thread favorite target/)
    expect(ledger.threadFavorites(human, { workspaceId: alpha }).favorites).toEqual([])

    // The same Thread is favoriteable from its own Workspace.
    const fromHome = await ledger.setThreadFavorite({ requestId: requestId('fav:home'), workspaceId: beta, threadRef: betaThread.threadRef, favorite: true, actor: human })
    expect(fromHome.committed).toBe(true)
  })

  it('rejects a Member actor without Human authority', async () => {
    const { ledger } = await seed()
    const channel = (await ledger.createChannel({ requestId: requestId('channel-a'), workspaceId: alpha, name: 'alpha-one', description: 'Alpha one', memberIds: [], actor: human })).value.channel
    const started = await startThread(ledger, 'alpha-0', channel.channelRef, alpha)
    const scout = memberActor('member:scout', 'scout')

    await expect(ledger.setThreadFavorite({
      requestId: requestId('fav:member'), workspaceId: alpha, threadRef: started.threadRef, favorite: true,
      actor: scout as unknown as ReturnType<typeof agentTeamHumanActor>,
    })).rejects.toThrow(/Human authority/)
  })

  it('sorts newest favorite first and paginates with a sequence cursor', async () => {
    const { ledger } = await seed()
    const channel = (await ledger.createChannel({ requestId: requestId('channel-a'), workspaceId: alpha, name: 'alpha-one', description: 'Alpha one', memberIds: [], actor: human })).value.channel
    const first = await startThread(ledger, 'alpha-0', channel.channelRef, alpha)
    const second = await startThread(ledger, 'alpha-1', channel.channelRef, alpha)
    const third = await startThread(ledger, 'alpha-2', channel.channelRef, alpha)

    await ledger.setThreadFavorite({ requestId: requestId('fav:1'), workspaceId: alpha, threadRef: first.threadRef, favorite: true, actor: human })
    await ledger.setThreadFavorite({ requestId: requestId('fav:2'), workspaceId: alpha, threadRef: second.threadRef, favorite: true, actor: human })
    await ledger.setThreadFavorite({ requestId: requestId('fav:3'), workspaceId: alpha, threadRef: third.threadRef, favorite: true, actor: human })

    const pageOne = ledger.threadFavorites(human, { workspaceId: alpha, limit: 2 })
    expect(pageOne.favorites.map(favorite => favorite.threadRef)).toEqual([third.threadRef, second.threadRef])
    expect(pageOne.hasMore).toBe(true)
    expect(pageOne.cursor).toBe(pageOne.favorites[1]!.favoritedSequence)

    const pageTwo = ledger.threadFavorites(human, { workspaceId: alpha, limit: 2, cursor: pageOne.cursor! })
    expect(pageTwo.favorites.map(favorite => favorite.threadRef)).toEqual([first.threadRef])
    expect(pageTwo.hasMore).toBe(false)
    expect(pageTwo.cursor).toBe(pageTwo.favorites[0]!.favoritedSequence)
  })

  it('filters by channelRef and survives replay through a fresh ledger', async () => {
    const { ledger, table } = await seed()
    const alphaChannel = (await ledger.createChannel({ requestId: requestId('channel-a'), workspaceId: alpha, name: 'alpha-one', description: 'Alpha one', memberIds: [], actor: human })).value.channel
    const betaChannel = (await ledger.createChannel({ requestId: requestId('channel-b'), workspaceId: alpha, name: 'alpha-two', description: 'Alpha two', memberIds: [], actor: human })).value.channel
    const alphaThread = await startThread(ledger, 'alpha-0', alphaChannel.channelRef, alpha)
    const betaThread = await startThread(ledger, 'alpha-1', betaChannel.channelRef, alpha)
    await ledger.setThreadFavorite({ requestId: requestId('fav:1'), workspaceId: alpha, threadRef: alphaThread.threadRef, favorite: true, actor: human })
    await ledger.setThreadFavorite({ requestId: requestId('fav:2'), workspaceId: alpha, threadRef: betaThread.threadRef, favorite: true, actor: human })

    const filtered = ledger.threadFavorites(human, { workspaceId: alpha, channelRef: betaChannel.channelRef })
    expect(filtered.favorites.map(favorite => favorite.threadRef)).toEqual([betaThread.threadRef])

    const replayed = new AgentTeamLedger(table)
    expect(replayed.threadFavorites(human, { workspaceId: alpha })).toEqual(ledger.threadFavorites(human, { workspaceId: alpha }))
  })
})
