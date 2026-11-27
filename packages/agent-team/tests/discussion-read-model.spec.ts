import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Storage from '@deepseek-ai/dsh-storage'
import { DomainFacility } from '@deepseek-ai/dsh-storage-domain'
import type { KvTable } from '@deepseek-ai/dsh-storage-domain'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import AgentTeam from '../src/index.ts'
import { AgentTeamLedger, agentTeamHumanActor } from '../src/ledger.ts'
import { TeamDiscussionReadModel } from '../src/discussion-read-model.ts'
import { createLedgerSmartTsdbSource } from '../src/ledger-smart-tsdb-source.ts'
import type { SmartTsdbOperationSnapshot } from '../src/smart-tsdb-read-model.ts'
import { agentTeamDomainSpec } from '../src/spec.ts'
import { MemoryStorageBackend } from './helpers/memory-backend.ts'
import type { AgentTeamOperation, AgentTeamOperationId, AgentTeamRequestId, AgentTeamThreadHistoryRequest } from '../src/types.ts'

const cleanups: Array<() => Promise<void>> = []
const workspace = WorkspaceId('workspace:alpha')
const human = agentTeamHumanActor()
const requestId = (value: string): AgentTeamRequestId => value as AgentTeamRequestId

afterEach(async () => {
  await Promise.all(cleanups.splice(0).map(cleanup => cleanup()))
})

async function seededLedger() {
  const ctx = new Context()
  await ctx.plugin(Storage)
  ctx.storage.backend.register('memory', new MemoryStorageBackend())
  const facility = new DomainFacility(ctx, { backend: 'memory', routes: {} })
  ctx.storage.mount('domain', facility)
  ctx.provide('storageDomain', facility)
  cleanups.push(async () => { await facility.closeAll() })
  const domain = await ctx.storageDomain.open(agentTeamDomainSpec)
  const table = domain.table('operations') as unknown as KvTable<AgentTeamOperationId, AgentTeamOperation>
  const ledger = new AgentTeamLedger(table)
  await ledger.initialize()
  const channel = (await ledger.createChannel({ requestId: requestId('channel'), workspaceId: workspace,
    name: 'discussion', description: '', memberIds: [], actor: human })).value.channel
  const sent = await ledger.sendMessage({ requestId: requestId('message'), workspaceId: workspace,
    channelRef: channel.channelRef, body: 'A durable discussion', actor: human })
  if (sent.value.kind !== 'committed' || sent.value.thread === undefined) throw new Error('expected a Thread')
  return { ledger, channel, request: { workspaceId: workspace, threadRef: sent.value.thread.threadRef } satisfies AgentTeamThreadHistoryRequest }
}

describe('Team discussion read-model routing', () => {
  it('keeps ledger routing while smart-tsdb support is paused', async () => {
    const { ledger } = await seededLedger()
    expect(TeamDiscussionReadModel.fromEnvironment(ledger, {})).toBeUndefined()
    expect(TeamDiscussionReadModel.fromEnvironment(ledger, { AGENT_TEAM_DISCUSSION_READ_MODEL: 'ledger' })).toBeUndefined()
    expect(TeamDiscussionReadModel.fromEnvironment(ledger, { AGENT_TEAM_DISCUSSION_READ_MODEL: 'smart-tsdb' })).toBeUndefined()
    expect(TeamDiscussionReadModel.fromEnvironment(ledger, {
      AGENT_TEAM_DISCUSSION_READ_MODEL: 'smart-tsdb',
      AGENT_TEAM_SMART_TSDB_URL: 'postgres://local/team',
    })).toBeUndefined()
    expect(() => TeamDiscussionReadModel.fromEnvironment(ledger, { AGENT_TEAM_DISCUSSION_READ_MODEL: 'unsupported' })).toThrow('unsupported')
  })

  it('falls back to the ledger on connection failure and closes its pool', async () => {
    const { ledger, request } = await seededLedger()
    const end = vi.fn(async () => {})
    const model = new TeamDiscussionReadModel(ledger, { endpoint: 'postgres://local/team', syncIntervalMs: 60_000,
      poolFactory: () => ({ connect: async () => { throw new Error('connection refused') }, end }) })
    expect((await model.start()).fallbackReason).toBe('outage')
    expect(await model.threadHistory(human, request)).toEqual(ledger.threadHistory(human, request))
    await model.stop()
    expect(end).toHaveBeenCalledTimes(1)
  })

  it('coalesces real ledger changes into a committed incremental snapshot', async () => {
    const { ledger, channel, request } = await seededLedger()
    const source = createLedgerSmartTsdbSource(ledger)
    const first = await source.snapshots(0, 100)
    expect(first.snapshots).toHaveLength(1)
    expect(first.snapshots[0]).toMatchObject({ replace: true, sequence: 1 })
    expect(source.acknowledge).toBeTypeOf('function')
    source.acknowledge!(first.latestSequence)

    await ledger.reply({ requestId: requestId('reply'), workspaceId: workspace, threadRef: request.threadRef,
      body: 'A follow-up', baseRevision: ledger.threadHistory(human, request).thread.revision, actor: human })
    const second = await source.snapshots(first.latestSequence, 100)
    expect(second.latestSequence).toBe(ledger.currentSequence())
    expect(second.snapshots).toHaveLength(1)
    const delta = second.snapshots[0] as SmartTsdbOperationSnapshot & { throughSequence?: number }
    expect(delta.replace).toBeUndefined()
    expect(delta.throughSequence).toBe(second.latestSequence)
    expect(delta.threads).toHaveLength(1)
    expect(delta.facts).toHaveLength(1)
    expect(delta.facts?.[0]).toMatchObject({ kind: 'message', message: { body: 'A follow-up' } })
    expect(delta.archiveMessages).toHaveLength(1)
    expect(delta.archiveMessages?.[0]).toMatchObject({ body: 'A follow-up', channelRef: channel.channelRef })

    const retry = await source.snapshots(first.latestSequence, 100)
    expect(retry.snapshots[0]).toMatchObject({ threads: [{ thread: { threadRef: request.threadRef } }], facts: [{ kind: 'message' }] })
    source.acknowledge!(second.latestSequence)

    const third = await source.snapshots(second.latestSequence, 100)
    expect(third.snapshots).toEqual([])
  })

  it('authorizes a Thread without materializing its full history', async () => {
    const { ledger, request } = await seededLedger()
    const source = createLedgerSmartTsdbSource(ledger)
    const taskRef = ledger.threadHistory(human, request).task?.taskRef
    const history = vi.spyOn(ledger, 'threadHistory').mockImplementation(() => { throw new Error('full history should not be read') })
    expect(source.authorizeThread(human, request)).toEqual({ workspaceId: workspace, threadRef: request.threadRef, taskRef })
    expect(history).not.toHaveBeenCalled()
  })

  it('routes the Human Thread Remote through the optional model', async () => {
    const { ledger, request } = await seededLedger()
    const expected = ledger.threadHistory(human, request)
    const threadHistory = vi.fn(async () => expected)
    const host = Object.create(AgentTeam.prototype) as unknown as {
      discussionReadModel: { threadHistory: typeof threadHistory }
      requireWorkspace: () => void
      requireLedger: () => never
      threadHistory: (request: AgentTeamThreadHistoryRequest) => Promise<typeof expected>
    }
    host.discussionReadModel = { threadHistory }
    host.requireWorkspace = () => {}
    host.requireLedger = () => { throw new Error('the read model should own this read') }
    expect(await host.threadHistory(request)).toEqual(expected)
    expect(threadHistory).toHaveBeenCalledWith(human, request)
  })
})
