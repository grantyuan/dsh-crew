import { afterEach, describe, expect, it, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import { Context } from '@deepseek-ai/cordis'
import Storage from '@deepseek-ai/dsh-storage'
import { DomainFacility } from '@deepseek-ai/dsh-storage-domain'
import type { KvTable } from '@deepseek-ai/dsh-storage-domain'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { AgentTeamLedger, agentTeamHumanActor } from '../src/ledger.ts'
import { createLedgerSmartTsdbSource } from '../src/ledger-smart-tsdb-source.ts'
import { agentTeamDomainSpec } from '../src/spec.ts'
import type { AgentTeamOperation, AgentTeamOperationId, AgentTeamRequestId } from '../src/types.ts'
import type { AgentTeamChannelRef, AgentTeamMemberId, AgentTeamMessageRef, AgentTeamThreadRef } from '../src/types.ts'
import { createSmartTsdbPgPool } from '../src/smart-tsdb-postgres.ts'
import { SMART_TSDB_TABLES, type SmartTsdbPreparedQuery, type SmartTsdbReadModelSource, type SmartTsdbSnapshotBatch } from '../src/smart-tsdb-read-model.ts'
import { compareSmartTsdbRead, SmartTsdbDiscussionProjector } from '../src/smart-tsdb-projector.ts'
import { MemoryStorageBackend } from './helpers/memory-backend.ts'

const cleanups: Array<() => Promise<void>> = []
afterEach(async () => { vi.restoreAllMocks(); await Promise.all(cleanups.splice(0).map(cleanup => cleanup())) })

// Point at a disposable Smart-TSDB PostgreSQL-wire server, never a shared database.
const endpoint = process.env.AGENT_TEAM_SMART_TSDB_INTEGRATION_URL?.trim()
const requestId = (value: string): AgentTeamRequestId => value as AgentTeamRequestId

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
  const workspaceId = WorkspaceId('workspace:integration')
  const human = agentTeamHumanActor()
  const channel = (await ledger.createChannel({ requestId: requestId('channel'), workspaceId,
    name: 'integration', description: '', memberIds: [], actor: human })).value.channel
  const sent = await ledger.sendMessage({ requestId: requestId('anchor'), workspaceId,
    channelRef: channel.channelRef, body: 'Integration anchor', actor: human })
  if (sent.value.kind !== 'committed' || sent.value.thread === undefined) throw new Error('expected a committed Thread')
  return { ledger, human, workspaceId, channel, request: { workspaceId, threadRef: sent.value.thread.threadRef } }
}

describe.skipIf(endpoint === undefined || endpoint === '')('smart-tsdb real PostgreSQL-wire integration', () => {
  it('creates and validates the read-model schema with named statements', async () => {
    const pool = createSmartTsdbPgPool(endpoint!)
    const calls: SmartTsdbPreparedQuery[] = []
    const workspaceId = WorkspaceId('workspace:integration')
    const threadRef = 'thread:integration' as AgentTeamThreadRef
    const memberId = 'member:integration' as AgentTeamMemberId
    const source: SmartTsdbReadModelSource = {
      identity: () => 'ledger:integration',
      currentSequence: () => 0,
      snapshots: () => ({ snapshots: [], latestSequence: 0 }),
      authorizeThread: () => ({ workspaceId, threadRef }),
      authorizeArchive: () => ({ memberId, visibleChannelRefs: [] as AgentTeamChannelRef[] }),
      threadHistory: () => { throw new Error('unexpected ledger fallback') },
      memberArchive: () => { throw new Error('unexpected ledger fallback') },
    }
    const projector = new SmartTsdbDiscussionProjector({ enabled: true, endpoint: endpoint!, source,
      poolFactory: () => ({
        connect: async () => {
          const session = await pool.connect()
          return { query: query => { calls.push(query); return session.query(query) }, release: error => session.release(error) }
        },
      }) })
    try {
      expect(await projector.initialize()).toMatchObject({ state: 'healthy', appliedSequence: 0, schemaVersion: 2 })
      expect(calls.filter(call => call.text.startsWith('CREATE TABLE IF NOT EXISTS'))).toHaveLength(Object.keys(SMART_TSDB_TABLES).length)
      expect(calls.filter(call => call.text.startsWith('DESCRIBE'))).toHaveLength(Object.keys(SMART_TSDB_TABLES).length * 2)
      expect(calls.every(call => call.name.length > 0)).toBe(true)
    } finally {
      await pool.end()
    }
  }, 60_000)

  it('rebuilds, syncs, compares metadata, rolls back and deletes against a real ledger', async () => {
    const { ledger, human, workspaceId, request } = await seededLedger()
    const pool = createSmartTsdbPgPool(endpoint!)
    const calls: SmartTsdbPreparedQuery[] = []
    const query = async (statement: SmartTsdbPreparedQuery) => {
      const session = await pool.connect()
      try { return await session.query(statement) } finally { await session.release() }
    }
    const transport = {
      connect: async () => {
        const session = await pool.connect()
        return { query: (statement: SmartTsdbPreparedQuery) => { calls.push(statement); return session.query(statement) }, release: (error?: Error | boolean) => session.release(error) }
      },
    }
    const watermark = async (): Promise<number> => {
      const result = await query({ name: 'team_tsdb_integration_watermark', text: `SELECT applied_sequence FROM ${SMART_TSDB_TABLES.meta} WHERE singleton = $1`, values: ['agent-team'] })
      return Number(result.rows[0]?.applied_sequence)
    }
    let injectInvalidFact = false
    const ledgerSource = createLedgerSmartTsdbSource(ledger)
    const source: SmartTsdbReadModelSource = {
      ...ledgerSource,
      snapshots: async (after, limit): Promise<SmartTsdbSnapshotBatch> => {
        const batch = await ledgerSource.snapshots(after, limit)
        if (!injectInvalidFact || batch.snapshots.length === 0) return batch
        injectInvalidFact = false
        const anchor = ledger.threadHistory(human, request).anchor
        const invalid = { kind: 'message' as const, sequence: batch.snapshots[0]!.sequence,
          message: { ...anchor, messageRef: 'message:invalid' as AgentTeamMessageRef, threadRef: 'thread:missing' as AgentTeamThreadRef },
          mentions: [], occurredAt: anchor.occurredAt }
        return { ...batch, snapshots: batch.snapshots.map((snapshot, index) => index === 0
          ? { ...snapshot, facts: [...(snapshot.facts ?? []), invalid] }
          : snapshot) }
      },
    }
    const projector = new SmartTsdbDiscussionProjector({ enabled: true, endpoint: endpoint!, source, poolFactory: () => transport })
    try {
      expect(await projector.initialize()).toMatchObject({ state: 'degraded', fallbackReason: 'lag', appliedSequence: 0 })
      expect(await projector.sync()).toMatchObject({ state: 'healthy', lagOperations: 0, appliedSequence: ledger.currentSequence() })
      expect(calls.some(call => call.text === 'BEGIN')).toBe(true)
      expect(calls.some(call => call.text === 'COMMIT')).toBe(true)
      expect(calls.every(call => call.name.length > 0)).toBe(true)

      const expectedHistory = ledger.threadHistory(human, request)
      const historyFallback = vi.spyOn(ledger, 'threadHistory')
      const archiveFallback = vi.spyOn(source, 'memberArchive')
      expect(compareSmartTsdbRead(expectedHistory, await projector.threadHistory(human, request)).differences).toEqual([])
      expect(historyFallback).not.toHaveBeenCalled()
      const archiveRequest = { workspaceId, limit: 100 }
      expect(compareSmartTsdbRead(ledgerSource.memberArchive(human, archiveRequest), await projector.memberArchive(human, archiveRequest)).differences).toEqual([])
      expect(archiveFallback).not.toHaveBeenCalled()
      expect((await projector.health()).state).toBe('healthy')

      const beforeCas = await watermark()
      const cas = await query({ name: 'team_tsdb_integration_cas', text: `UPDATE ${SMART_TSDB_TABLES.meta} SET applied_sequence = $1 WHERE singleton = $2 AND applied_sequence = $3`,
        values: [beforeCas + 1, 'agent-team', -1] })
      expect(cas.rowCount).toBe(0)
      expect(await watermark()).toBe(beforeCas)

      const replied = await ledger.reply({ requestId: requestId('reply'), workspaceId, threadRef: request.threadRef,
        body: 'Incremental reply', baseRevision: expectedHistory.thread.revision, actor: human })
      if (replied.value.kind !== 'committed') throw new Error('expected a committed reply')
      expect(await projector.sync()).toMatchObject({ state: 'healthy', lagOperations: 0 })
      expect(compareSmartTsdbRead(ledger.threadHistory(human, request), await projector.threadHistory(human, request)).differences).toEqual([])

      const beforeRollback = await watermark()
      const rolledBack = await ledger.reply({ requestId: requestId('rollback-reply'), workspaceId, threadRef: request.threadRef,
        body: 'Must roll back', baseRevision: replied.value.thread.revision, actor: human })
      if (rolledBack.value.kind !== 'committed') throw new Error('expected a committed reply')
      injectInvalidFact = true
      const failed = await projector.sync()
      expect(failed).toMatchObject({ state: 'degraded', fallbackReason: 'lag' })
      expect(failed.lastError).toContain('unprojected Thread')
      expect(await watermark()).toBe(beforeRollback)
      expect(calls.some(call => call.text === 'ROLLBACK')).toBe(true)
      const afterRollback = await query({ name: 'team_tsdb_integration_rollback_rows', text: `SELECT message_ref FROM ${SMART_TSDB_TABLES.messages} WHERE message_ref = $1`, values: [rolledBack.value.message.messageRef] })
      expect(afterRollback.rows).toEqual([])
      expect(await projector.sync()).toMatchObject({ state: 'healthy', lagOperations: 0 })
      const afterRetry = await query({ name: 'team_tsdb_integration_retry_rows', text: `SELECT message_ref FROM ${SMART_TSDB_TABLES.messages} WHERE message_ref = $1`, values: [rolledBack.value.message.messageRef] })
      expect(afterRetry.rows).toHaveLength(1)

      const deleted = await ledger.recallMessage({ requestId: requestId('delete'), workspaceId,
        messageRef: replied.value.message.messageRef, mode: 'deleted', actor: human })
      expect(deleted.value.kind).toBe('committed')
      expect(await projector.sync()).toMatchObject({ state: 'healthy', lagOperations: 0 })
      const deletedRows = await query({ name: 'team_tsdb_integration_deleted', text: `SELECT message_ref FROM ${SMART_TSDB_TABLES.messages} WHERE message_ref = $1`, values: [replied.value.message.messageRef] })
      expect(deletedRows.rows).toEqual([])
      expect(compareSmartTsdbRead(ledger.threadHistory(human, request), await projector.threadHistory(human, request)).differences).toEqual([])
      expect(compareSmartTsdbRead(ledgerSource.memberArchive(human, archiveRequest), await projector.memberArchive(human, archiveRequest)).differences).toEqual([])

      vi.spyOn(ledger, 'readModelIdentity').mockReturnValue('ledger:integration:rebuild')
      const rebuiltSource = createLedgerSmartTsdbSource(ledger)
      const rebuilt = new SmartTsdbDiscussionProjector({ enabled: true, endpoint: endpoint!, source: rebuiltSource, poolFactory: () => transport })
      expect(await rebuilt.initialize()).toMatchObject({ state: 'degraded', fallbackReason: 'lag', appliedSequence: 0 })
      const cleared = await query({ name: 'team_tsdb_integration_rebuild_cleared', text: `SELECT message_ref FROM ${SMART_TSDB_TABLES.messages}` })
      expect(cleared.rows).toEqual([])
      expect(await rebuilt.sync()).toMatchObject({ state: 'healthy', lagOperations: 0 })
      expect(compareSmartTsdbRead(ledger.threadHistory(human, request), await rebuilt.threadHistory(human, request)).differences).toEqual([])
      expect(compareSmartTsdbRead(rebuiltSource.memberArchive(human, archiveRequest), await rebuilt.memberArchive(human, archiveRequest)).differences).toEqual([])
      expect((await rebuilt.health()).state).toBe('healthy')
    } finally {
      await pool.end()
    }
  }, 120_000)

  it('deletes a direct-message archive row and recipients with prepared statements', async () => {
    const pool = createSmartTsdbPgPool(endpoint!)
    const human = agentTeamHumanActor()
    const sender = 'member:dm-sender' as AgentTeamMemberId
    const dm = { workspaceId: WorkspaceId('workspace:integration'), dmOperationId: 'operation:dm-delete',
      sequence: 1, occurredAt: '2026-01-01T00:00:01.000Z', sender, senderName: 'DM Sender',
      recipients: [human.memberId], body: 'Disposable direct message', via: 'dm' as const }
    let archived = [dm]
    let currentSequence = 1
    const readErrors: unknown[] = []
    const archiveDeleteKeys: unknown[] = []
    const source: SmartTsdbReadModelSource = {
      identity: () => `ledger:dm-delete:${randomUUID()}`,
      currentSequence: () => currentSequence,
      snapshots: async after => ({ snapshots: after === 0
        ? [{ sequence: 1, members: [{ memberId: sender, name: dm.senderName }], archiveMessages: [dm] }]
        : [{ sequence: 2, removedArchiveSequences: [1] }], latestSequence: currentSequence }),
      authorizeThread: () => { throw new Error('unexpected Thread authorization') },
      authorizeArchive: () => ({ memberId: human.memberId, visibleChannelRefs: [] }),
      threadHistory: () => { throw new Error('unexpected Thread fallback') },
      memberArchive: () => ({ messages: archived, hasMore: false }),
    }
    const projector = new SmartTsdbDiscussionProjector({ enabled: true, endpoint: endpoint!, source,
      poolFactory: () => ({
        connect: async () => {
          const session = await pool.connect()
          return {
            query: async statement => {
              try {
                const result = await session.query(statement)
                if (statement.name === 'team_tsdb_archive_delete_keys') archiveDeleteKeys.push(result.rows)
                return result
              } catch (error) { readErrors.push(error); throw error }
            },
            release: error => session.release(error),
          }
        },
      }) })
    const request = { workspaceId: dm.workspaceId }
    const archiveFallback = vi.spyOn(source, 'memberArchive')
    try {
      const initialized = await projector.initialize()
      expect(initialized, JSON.stringify({ initialized, readErrors })).toMatchObject({ state: 'degraded', fallbackReason: 'lag', appliedSequence: 0 })
      const initial = await projector.sync()
      expect(readErrors).toEqual([])
      expect(initial, JSON.stringify({ initial, readErrors })).toMatchObject({ state: 'healthy' })
      expect((await projector.memberArchive(human, request)).messages).toEqual([dm])
      expect(readErrors).toEqual([])
      const inspect = async () => {
        const session = await pool.connect()
        try {
          const archive = await session.query({ name: 'team_tsdb_integration_dm_inspect_archive', text: `SELECT archive_key, sequence, dm_operation_id FROM ${SMART_TSDB_TABLES.archive} WHERE archive_key = $1`, values: ['dm:operation:dm-delete'] })
          const recipients = await session.query({ name: 'team_tsdb_integration_dm_inspect_recipients', text: `SELECT message_ref, archive_key, member_id, sequence FROM ${SMART_TSDB_TABLES.recipients} WHERE message_ref = $1 OR archive_key = $1`, values: ['dm:operation:dm-delete'] })
          return { archive: archive.rows, recipients: recipients.rows }
        } finally { session.release() }
      }
      expect(await inspect()).toEqual({
        archive: [{ archive_key: 'dm:operation:dm-delete', sequence: '1', dm_operation_id: 'operation:dm-delete' }],
        recipients: [{ message_ref: 'dm:operation:dm-delete', archive_key: 'dm:operation:dm-delete', member_id: human.memberId, sequence: '1' }],
      })
      currentSequence = 2
      archived = []
      expect((await projector.sync()).state).toBe('healthy')
      expect(archiveDeleteKeys.at(-1)).toEqual([{ archive_key: 'dm:operation:dm-delete' }])
      expect((await projector.memberArchive(human, request)).messages).toEqual([])
      expect(archiveFallback).not.toHaveBeenCalled()
      const session = await pool.connect()
      try {
        const archive = await session.query({ name: 'team_tsdb_integration_dm_archive', text: `SELECT archive_key FROM ${SMART_TSDB_TABLES.archive} WHERE archive_key = $1`, values: ['dm:operation:dm-delete'] })
        const recipients = await session.query({ name: 'team_tsdb_integration_dm_recipients', text: `SELECT member_id FROM ${SMART_TSDB_TABLES.recipients} WHERE archive_key = $1`, values: ['dm:operation:dm-delete'] })
        expect(archive.rows).toEqual([])
        expect(recipients.rows).toEqual([])
      } finally {
        session.release()
      }
    } finally {
      await pool.end()
    }
  }, 60_000)

  it('authenticates and executes a named parameterized query', async () => {
    const pool = createSmartTsdbPgPool(endpoint!)
    try {
      const session = await pool.connect()
      try {
        const result = await session.query({ name: 'team_tsdb_integration_probe', text: 'SELECT $1::INTEGER AS value', values: [42] })
        expect(Number(result.rows[0]?.value)).toBe(42)
      } finally {
        await session.release()
      }
    } finally {
      await pool.end()
    }
  }, 60_000)
})
