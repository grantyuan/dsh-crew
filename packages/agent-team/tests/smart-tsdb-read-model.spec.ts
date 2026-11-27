import { describe, expect, it, vi } from 'vitest'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import type {
  AgentTeamActor,
  AgentTeamActivityRef,
  AgentTeamChannel,
  AgentTeamChannelRef,
  AgentTeamClaimRef,
  AgentTeamMemberId,
  AgentTeamMessage,
  AgentTeamMessageRef,
  AgentTeamTask,
  AgentTeamTaskRef,
  AgentTeamThread,
  AgentTeamThreadFact,
  AgentTeamThreadHistory,
  AgentTeamThreadHistoryRequest,
  AgentTeamThreadRef,
} from '../src/types.ts'
import {
  SMART_TSDB_INDEX_SQL,
  SMART_TSDB_SCHEMA_SQL,
  SMART_TSDB_TABLES,
  smartTsdbArchiveMessageValues,
  smartTsdbFactKey,
  smartTsdbMessageValues,
  type SmartTsdbArchiveMessage,
  type SmartTsdbMemberArchiveRequest,
  type SmartTsdbMemberMessageArchive,
  type SmartTsdbOperationSnapshot,
  type SmartTsdbPgPool,
  type SmartTsdbPgSession,
  type SmartTsdbPreparedQuery,
  type SmartTsdbReadModelSource,
  type SmartTsdbRow,
} from '../src/smart-tsdb-read-model.ts'
import { compareSmartTsdbRead, SmartTsdbDiscussionProjector } from '../src/smart-tsdb-projector.ts'

const workspace = WorkspaceId('workspace:alpha')
const human = { kind: 'human', memberId: 'member:human' as AgentTeamMemberId, handle: 'human' } as AgentTeamActor
const scout = 'member:scout' as AgentTeamMemberId
const channelRef = 'channel:one' as AgentTeamChannelRef
const threadRef = 'thread:one' as AgentTeamThreadRef
const taskRef = 'task:one' as AgentTeamTaskRef
const anchorRef = 'message:anchor' as AgentTeamMessageRef
const replyRef = 'message:reply' as AgentTeamMessageRef
const at = (sequence: number): string => new Date(Date.UTC(2026, 0, 1, 0, 0, sequence)).toISOString()

const channel: AgentTeamChannel = { channelRef, workspaceId: workspace, name: 'Discussion', description: '', createdAtSequence: 2, state: 'active' }
const task: AgentTeamTask = { taskRef, channelRef, threadRef, status: 'todo', resolution: 'open' }
const thread: AgentTeamThread = { threadRef, taskRef, revision: 5 }
const anchor: AgentTeamMessage = { messageRef: anchorRef, channelRef, threadRef, taskRef, sender: human.memberId,
  body: 'Opening question', topLevel: true, sequence: 3, occurredAt: at(3) }
const reply: AgentTeamMessage = { messageRef: replyRef, channelRef, threadRef, taskRef, sender: scout,
  body: 'Scout answer 100%_ready', topLevel: false, sequence: 5, occurredAt: at(5) }
const activity = { kind: 'claim', sequence: 4 } as const
const anchorFact: AgentTeamThreadFact = { kind: 'message', sequence: 3, message: anchor, mentions: [scout], occurredAt: at(3) }
const activityFact: AgentTeamThreadFact = { kind: 'activity', sequence: 4, occurredAt: at(4), activity: {
  activityRef: 'activity:claim' as AgentTeamActivityRef, taskRef, threadRef, actor: scout, sequence: 4, kind: 'claim', claimRef: 'claim:one' as AgentTeamClaimRef,
} }
const replyFact: AgentTeamThreadFact = { kind: 'message', sequence: 5, message: reply, mentions: [], occurredAt: at(5) }
const facts = [anchorFact, activityFact, replyFact]
const threadSnapshot = { workspaceId: workspace, channel, thread, task, claims: [], anchor, anchorMentions: [scout] }
const archiveRows: SmartTsdbArchiveMessage[] = [
  { workspaceId: workspace, channelRef, channelName: channel.name, threadRef, threadSubject: 'Opening question', taskRef,
    messageRef: anchorRef, sequence: 3, occurredAt: at(3), sender: human.memberId, senderName: 'Human', recipients: [scout], body: anchor.body, via: 'thread' },
  { workspaceId: workspace, channelRef, channelName: channel.name, threadRef, threadSubject: 'Opening question', taskRef,
    messageRef: replyRef, sequence: 5, occurredAt: at(5), sender: scout, senderName: 'Scout', recipients: [], body: reply.body, via: 'thread' },
  { workspaceId: workspace, dmOperationId: 'operation:dm', sequence: 6, occurredAt: at(6), sender: scout, senderName: 'Scout',
    recipients: [human.memberId], body: 'Direct note', via: 'dm' },
]
const snapshots: SmartTsdbOperationSnapshot[] = [
  { sequence: 1, members: [{ memberId: human.memberId, name: 'Human' }] },
  { sequence: 2, members: [{ memberId: scout, name: 'Scout' }] },
  { sequence: 3, threads: [threadSnapshot], facts: [anchorFact], archiveMessages: [archiveRows[0]!] },
  { sequence: 4, threads: [{ ...threadSnapshot, thread: { ...thread, revision: 4 } }], facts: [activityFact] },
  { sequence: 5, threads: [threadSnapshot], facts: [replyFact], archiveMessages: [archiveRows[1]!] },
  { sequence: 6, archiveMessages: [archiveRows[2]!] },
]

function fallbackHistory(request: AgentTeamThreadHistoryRequest): AgentTeamThreadHistory {
  const before = request.beforeSequence ?? 7
  const selected = facts.filter(fact => fact.sequence < before)
  const page = selected.slice(-(request.limit ?? 20))
  return { task, thread, anchor, anchorMentions: [scout], claims: [], facts: page,
    cursor: page[0]?.sequence ?? before, hasMore: selected.length > page.length }
}

function fallbackArchive(request: SmartTsdbMemberArchiveRequest): SmartTsdbMemberMessageArchive {
  const needle = request.query?.trim().toLowerCase() || undefined
  const since = request.since === undefined ? undefined : Date.parse(request.since)
  const until = request.until === undefined ? undefined : Date.parse(request.until)
  const selected = archiveRows.filter(row => row.sequence < (request.cursor ?? Number.MAX_SAFE_INTEGER)
    && (row.sender === human.memberId || row.recipients.includes(human.memberId))
    && (request.direction === undefined || request.direction === 'all' || (request.direction === 'sent' ? row.sender === human.memberId : row.sender !== human.memberId))
    && (request.channelRef === undefined || row.via === 'dm' || row.channelRef === request.channelRef)
    && (row.via === 'dm' || row.channelRef === channelRef)
    && (since === undefined || Date.parse(row.occurredAt) >= since)
    && (until === undefined || Date.parse(row.occurredAt) <= until)
    && (needle === undefined || [row.body, row.threadSubject ?? '', row.senderName].some(value => value.toLowerCase().includes(needle))))
  const page = selected.slice(-(request.limit ?? 50)).reverse()
  return { messages: page, hasMore: selected.length > page.length, ...(page.length === 0 ? {} : { cursor: page.at(-1)!.sequence }) }
}

function source(latest = 6): SmartTsdbReadModelSource & { setLatest(value: number): void; setIdentity(value: string): void } {
  let current = latest
  let identity: string | undefined
  return {
    identity: () => identity ?? 'ledger:test',
    setIdentity: value => { identity = value },
    currentSequence: () => current,
    setLatest: value => { current = value },
    snapshots: async (after, limit) => ({ snapshots: snapshots.filter(snapshot => snapshot.sequence > after && snapshot.sequence <= current).slice(0, limit), latestSequence: current }),
    authorizeThread: async (_actor, request) => ({ workspaceId: workspace, threadRef: request.threadRef ?? threadRef, taskRef }),
    authorizeArchive: async () => ({ memberId: human.memberId, visibleChannelRefs: [channelRef] }),
    threadHistory: async (_actor, request) => fallbackHistory(request),
    memberArchive: async (_actor, request) => fallbackArchive(request),
  }
}

type Store = Map<string, SmartTsdbRow[]>

/** Focused in-memory extended-protocol fake. It implements only the adapter's documented SQL surface. */
class FakeSession implements SmartTsdbPgSession {
  readonly calls: SmartTsdbPreparedQuery[] = []
  private readonly prepared = new Map<string, string>()
  private snapshot: Store | undefined
  released = false

  constructor(readonly store: Store, private readonly state: FakeState) {}

  async query(query: SmartTsdbPreparedQuery) {
    this.calls.push(query)
    if (typeof query.name !== 'string' || !query.name || typeof query.text !== 'string') throw new Error('a named prepared statement is required')
    const previous = this.prepared.get(query.name)
    if (previous !== undefined && previous !== query.text) throw new Error('prepared statement changed text')
    this.prepared.set(query.name, query.text)
    if (this.state.failSql?.test(query.text)) throw new Error('injected query outage')
    if (query.text.includes(' LEFT JOIN ') || query.text.includes('EXISTS (SELECT')) throw new Error('Smart-TSDB does not support this archive query shape')
    const text = query.text.trim()
    const values = query.values ?? []
    if (text === 'BEGIN') { this.snapshot = structuredClone(this.store); return { rows: [], rowCount: 0 } }
    if (text === 'COMMIT') { this.snapshot = undefined; return { rows: [], rowCount: 0 } }
    if (text === 'ROLLBACK') {
      if (this.snapshot !== undefined) { this.store.clear(); for (const [key, rows] of this.snapshot) this.store.set(key, rows) }
      this.snapshot = undefined
      return { rows: [], rowCount: 0 }
    }
    if (text.startsWith('CREATE TABLE IF NOT EXISTS')) {
      const table = text.match(/CREATE TABLE IF NOT EXISTS (\w+)/)![1]!
      if (!this.store.has(table)) this.store.set(table, [])
      return { rows: [], rowCount: 0 }
    }
    if (text.startsWith('CREATE INDEX')) return { rows: [], rowCount: 0 }
    if (text.startsWith('DESCRIBE')) {
      const table = text.replace(/^DESCRIBE(?: TABLE)? /, '')
      const ddl = [...SMART_TSDB_SCHEMA_SQL, ...SMART_TSDB_INDEX_SQL].find(sql => sql.includes(`CREATE TABLE IF NOT EXISTS ${table}`))!
      const columns = ddl.split('\n').slice(1).map(line => line.trim().match(/^(\w+)\s+/)?.[1]).filter((value): value is string => value !== undefined && !['PRIMARY', 'ENGINE'].includes(value))
      return { rows: this.state.missingColumn === undefined ? columns.map(column_name => ({ column_name })) : columns.filter(column => column !== this.state.missingColumn).map(column_name => ({ column_name })) }
    }
    if (text === 'SELECT 1 AS ok') return { rows: [{ ok: 1 }], rowCount: 1 }
    if (text.startsWith('INSERT INTO')) return this.insert(text, values)
    if (text.startsWith('DELETE FROM')) return this.delete(text, values)
    if (text.startsWith('UPDATE')) return this.update(text, values)
    return this.select(text, values)
  }

  async release(error?: Error | boolean) {
    this.released = true
    if (error) this.state.releaseErrors.push(error)
  }

  private insert(text: string, values: readonly unknown[]) {
    const match = text.match(/INSERT INTO (\w+) \(([^)]+)\) VALUES \(([^)]+)\)/)!
    const table = match[1]!
    const columns = match[2]!.split(', ')
    const placeholders = match[3]!.split(', ')
    if (columns.length !== placeholders.length) throw new Error(`insert arity mismatch for ${table}`)
    const row = Object.fromEntries(columns.map((column, index) => {
      const placeholder = placeholders[index]!
      if (!/^\$\d+$/.test(placeholder)) throw new Error('fake requires bound insert values')
      return [column, values[Number(placeholder.slice(1)) - 1]]
    }))
    const conflict = text.match(/ON CONFLICT \(([^)]+)\)/)
    const conflictColumns = conflict?.[1]?.split(', ')
    const rows = this.store.get(table)!
    const existing = conflictColumns === undefined ? undefined : rows.findIndex(candidate =>
      conflictColumns.every(column => candidate[column] === row[column]),
    )
    if (existing !== undefined && existing >= 0) rows[existing] = { ...rows[existing], ...row }
    else rows.push(row)
    return { rows: [], rowCount: 1 }
  }

  private delete(text: string, values: readonly unknown[]) {
    const match = text.match(/DELETE FROM (\w+)(?: WHERE (.*))?$/)!
    const table = match[1]!
    const condition = match[2]
    const rows = this.store.get(table)!
    if (condition === undefined) {
      this.store.set(table, [])
      return { rows: [], rowCount: rows.length }
    }
    let deleted = 0
    const kept = rows.filter(row => {
      if (condition.includes(' IN (SELECT')) throw new Error('Smart-TSDB does not support this DELETE subquery')
      const remove = condition === 'message_ref = $1 OR archive_key = $1' ? row.message_ref === values[0] || row.archive_key === values[0]
          : condition === 'archive_key = $1 AND dm_operation_id IS NULL' ? row.archive_key === values[0] && row.dm_operation_id == null
            : condition === 'fact_key = $1' ? row.fact_key === values[0]
            : condition === 'dm_operation_id IS NOT NULL AND sequence >= $1 AND sequence <= $1' ? row.dm_operation_id != null && Number(row.sequence) === Number(values[0])
            : condition === 'dm_operation_id IS NOT NULL AND sequence = $1' ? row.dm_operation_id != null && row.sequence === values[0]
            : row[condition.split(' = ')[0]!] === values[0]
      if (remove) deleted += 1
      return !remove
    })
    this.store.set(table, kept)
    return { rows: [], rowCount: deleted }
  }

  private update(text: string, values: readonly unknown[]) {
    const match = text.match(/UPDATE (\w+) SET (.+) WHERE (.+)$/)!
    const rows = this.store.get(match[1]!)!
    const assignments = match[2]!.split(', ')
    const conditions = match[3]!.split(' AND ')
    let updated = 0
    for (const row of rows) {
      if (!conditions.every(condition => {
        const field = condition.split(' = ')[0]!
        return row[field] === values[Number(condition.split(' = ')[1]!.slice(1)) - 1]
      })) continue
      for (const assignment of assignments) {
        const [field, placeholder] = assignment.split(' = ')
        const target = row as Record<string, unknown>
        target[field!] = values[Number(placeholder!.slice(1)) - 1]
      }
      updated += 1
    }
    return { rows: [], rowCount: updated }
  }

  private select(text: string, values: readonly unknown[]) {
    if (text.includes('SELECT schema_version,') && text.includes('applied_sequence')) return { rows: this.store.get(SMART_TSDB_TABLES.meta)!.filter(row => row.singleton === values[0]), rowCount: 1 }
    if (text.includes('SELECT applied_sequence')) return { rows: this.store.get(SMART_TSDB_TABLES.meta)!.filter(row => row.singleton === values[0]), rowCount: 1 }
    if (text.includes('SELECT workspace_id') && text.includes('FROM agent_team_tsdb_threads')) return { rows: this.store.get(SMART_TSDB_TABLES.threads)!.filter(row => row.thread_ref === values[0]), rowCount: 1 }
    if (text.includes('SELECT thread_ref, workspace_id')) return { rows: this.store.get(SMART_TSDB_TABLES.threads)!.filter(row => row.thread_ref === values[0] && row.workspace_id === values[1]), rowCount: 1 }
    if (text.includes('SELECT MAX(sequence) AS tail')) return { rows: [{ tail: Math.max(0, ...this.store.get(SMART_TSDB_TABLES.facts)!.filter(row => row.thread_ref === values[0] && row.workspace_id === values[1]).map(row => Number(row.sequence))) }], rowCount: 1 }
    if (text.includes('SELECT payload_json')) {
      const rows = this.store.get(SMART_TSDB_TABLES.facts)!.filter(row => row.thread_ref === values[0] && Number(row.sequence) < Number(values[1])).sort((a, b) => Number(b.sequence) - Number(a.sequence)).slice(0, Number(values[2]))
      return { rows, rowCount: rows.length }
    }
    if (text.includes('SELECT message_ref, workspace_id')) return { rows: this.store.get(SMART_TSDB_TABLES.messages)!.filter(row => row.message_ref === values[0]), rowCount: 1 }
    if (text.includes('SELECT thread_ref, fact_sequence')) return { rows: this.store.get(SMART_TSDB_TABLES.messages)!.filter(row => row.message_ref === values[0]), rowCount: 1 }
    if (text.includes('SELECT archive_key, member_id') && text.includes('WHERE member_id = $1 AND archive_key IN')) {
      const keys = new Set(values.slice(1).map(String))
      return { rows: this.store.get(SMART_TSDB_TABLES.recipients)!.filter(row => row.member_id === values[0] && keys.has(String(row.archive_key))), rowCount: 1 }
    }
    if (text.includes('SELECT member_id, name') && text.includes(`FROM ${SMART_TSDB_TABLES.members}`)) {
      const ids = new Set(values.map(String))
      return { rows: this.store.get(SMART_TSDB_TABLES.members)!.filter(row => ids.has(String(row.member_id))), rowCount: 1 }
    }
    if (text.includes('SELECT archive_key, member_id')) {
      const keys = new Set(values.map(String))
      return { rows: this.store.get(SMART_TSDB_TABLES.recipients)!.filter(row => keys.has(String(row.archive_key))), rowCount: 1 }
    }
    if (text.includes('SELECT archive_key') && text.includes('dm_operation_id IS NOT NULL')) {
      const rows = this.store.get(SMART_TSDB_TABLES.archive)!.filter(row => row.dm_operation_id != null && Number(row.sequence) === Number(values[0]))
      return { rows, rowCount: rows.length }
    }
    if (text.includes(`FROM ${SMART_TSDB_TABLES.archive} WHERE`)) {
      const rows = this.store.get(SMART_TSDB_TABLES.archive)!.filter(row => this.archiveMatches(row, text, values)).sort((a, b) => Number(b.sequence) - Number(a.sequence))
      const limit = Number(values.at(-1))
      return { rows: rows.slice(0, limit).map(row => ({ ...row, sender_name: this.store.get(SMART_TSDB_TABLES.members)!.find(member => member.member_id === row.sender)?.name ?? row.sender })), rowCount: rows.length }
    }
    throw new Error('unsupported fake SQL: ' + text)
  }

  private archiveMatches(row: SmartTsdbRow, text: string, values: readonly unknown[]): boolean {
    let index = 2
    const next = (): unknown => values[index++]
    if (row.workspace_id !== values[0] || Number(row.sequence) >= Number(values[1])) return false
    if (/(?:AND|WHERE) sender = \$/.test(text) && row.sender !== next()) return false
    if (/(?:AND|WHERE) sender <> \$/.test(text) && row.sender === next()) return false
    if (text.includes('channel_ref = $')) {
      const selectedChannel = next()
      if (row.via !== 'dm' && row.channel_ref !== selectedChannel) return false
    }
    if (text.includes('channel_ref IN ($')) {
      const placeholders = text.match(/channel_ref IN \(([^)]+)\)/)![1]!
      const refs = [...placeholders.matchAll(/\$(\d+)/g)].map(match => values[Number(match[1]) - 1])
      index += refs.length
      if (row.via !== 'dm' && !refs.includes(row.channel_ref)) return false
    } else if (text.includes("AND via = 'dm'") && row.via !== 'dm') return false
    if (text.includes('occurred_at_ms >= $') && Number(row.occurred_at_ms) < Number(next())) return false
    if (text.includes('occurred_at_ms <= $') && Number(row.occurred_at_ms) > Number(next())) return false
    if (text.includes("state = 'active'") && row.via !== 'dm' && this.store.get(SMART_TSDB_TABLES.channels)!.find(channel => channel.channel_ref === row.channel_ref)?.state !== 'active') return false
    return true
  }
}

interface FakeState {
  outage: boolean
  failSql?: RegExp
  missingColumn?: string
  releaseErrors: unknown[]
}

function transport(latest = 6) {
  const store: Store = new Map()
  const state: FakeState = { outage: false, releaseErrors: [] }
  const sessions: FakeSession[] = []
  const endpoints: string[] = []
  const pool: SmartTsdbPgPool = {
    connect: async () => {
      if (state.outage) throw new Error('connection refused')
      const session = new FakeSession(store, state)
      sessions.push(session)
      return session
    },
  }
  const authority = source(latest)
  const projector = new SmartTsdbDiscussionProjector({ enabled: true, endpoint: 'postgres://local:5433/team', poolFactory: endpoint => { endpoints.push(endpoint); return pool }, source: authority, batchSize: 2, now: () => new Date(at(10)) })
  return { projector, pool, store, state, sessions, endpoints, authority }
}

describe('smart-tsdb optional discussion read model', () => {
  it('emits regular columnar DDL and only single-column physical indexes', () => {
    expect(SMART_TSDB_SCHEMA_SQL).toHaveLength(8)
    for (const sql of SMART_TSDB_SCHEMA_SQL) expect(sql).toContain('ENGINE = COLUMN TYPE = REGULAR')
    for (const sql of SMART_TSDB_INDEX_SQL) {
      const columns = sql.match(/\(([^)]+)\)/)![1]!.split(',')
      expect(columns).toHaveLength(1)
    }
    expect(SMART_TSDB_INDEX_SQL.some(sql => sql.includes('(thread_ref, sequence)'))).toBe(false)
  })

  it('maps normalized messages and recipients without inventing operation semantics', () => {
    expect(smartTsdbFactKey(anchorFact)).toBe('thread:one:message:3')
    expect(smartTsdbMessageValues(workspace, anchor, 3)).toEqual([anchorRef, workspace, channelRef, threadRef, taskRef,
      human.memberId, anchor.body, null, true, 3, at(3), null, 3])
    expect(smartTsdbArchiveMessageValues(archiveRows[2]!)).toEqual(['dm:operation:dm', 6, at(6), Date.parse(at(6)), workspace,
      null, null, null, null, null, 'operation:dm', scout, 'Direct note', 'dm'])
  })

  it('backfills in prepared transactional batches and matches Thread history pagination', async () => {
    const { projector, sessions, endpoints, authority } = transport(5)
    const initialized = await projector.initialize()
    expect(initialized).toMatchObject({ state: 'degraded', fallbackReason: 'lag', lagOperations: 5 })
    expect(endpoints).toEqual(['postgres://local:5433/team', 'postgres://local:5433/team'])
    const synced = await projector.sync()
    expect(synced).toMatchObject({ state: 'healthy', lagOperations: 0 })
    const writes = sessions.flatMap(session => session.calls)
    expect(writes.filter(call => call.text === 'BEGIN')).toHaveLength(3)
    expect(writes.filter(call => call.text === 'COMMIT')).toHaveLength(3)
    expect(writes.every(call => call.name.length > 0)).toBe(true)
    expect(sessions.every(session => session.released)).toBe(true)
    await projector.sync()
    expect(sessions.flatMap(session => session.calls).filter(call => call.text === 'BEGIN')).toHaveLength(3)

    const request = { workspaceId: workspace, threadRef }
    const expected = fallbackHistory(request)
    expect(compareSmartTsdbRead(expected, await projector.threadHistory(human, request)).equal).toBe(true)
    const older = { ...request, beforeSequence: 5, limit: 1 }
    expect(compareSmartTsdbRead(fallbackHistory(older), await projector.threadHistory(human, older)).equal).toBe(true)
    authority.setLatest(5)
  })

  it('keeps the applied watermark and rolls back an interrupted batch', async () => {
    const { projector, store, state, authority } = transport(5)
    await projector.initialize()
    await projector.sync()
    const committed = store.get(SMART_TSDB_TABLES.meta)![0]!.applied_sequence
    const committedStore = structuredClone(store)
    authority.setLatest(6)
    authority.snapshots = async after => ({ snapshots: after === 5 ? [{ sequence: 6, facts: [replyFact] }] : [], latestSequence: 6 })
    state.failSql = /INSERT INTO agent_team_tsdb_facts/
    const health = await projector.sync()
    expect(health.state).toBe('degraded')
    expect(store.get(SMART_TSDB_TABLES.meta)![0]!.applied_sequence).toBe(committed)
    expect(store).toEqual(committedStore)
  })

  it('falls back on outage and excessive lag, and disable is a non-destructive rollback', async () => {
    const { projector, state, authority, store } = transport(5)
    await projector.initialize()
    await projector.sync()
    const fallback = vi.spyOn(authority, 'threadHistory')
    state.outage = true
    expect(await projector.threadHistory(human, { workspaceId: workspace, threadRef })).toEqual(fallbackHistory({ workspaceId: workspace, threadRef }))
    expect(fallback).toHaveBeenCalledOnce()
    expect((await projector.health()).fallbackReason).toBe('outage')
    state.outage = false
    authority.setLatest(6)
    expect(await projector.threadHistory(human, { workspaceId: workspace, threadRef })).toEqual(fallbackHistory({ workspaceId: workspace, threadRef }))
    expect((await projector.health()).fallbackReason).toBe('lag')
    projector.disable()
    const before = structuredClone([...store])
    expect((await projector.health()).state).toBe('disabled')
    await projector.threadHistory(human, { workspaceId: workspace, threadRef })
    expect([...store]).toEqual(before)
  })

  it('treats schema drift as a fallback rather than an acceptance dependency', async () => {
    const { projector, state } = transport(5)
    await projector.initialize()
    state.missingColumn = 'anchor_mentions_json'
    const health = await projector.initialize()
    expect(health.state).toBe('degraded')
    expect(health.fallbackReason).toBe('schema-mismatch')
    expect(await projector.threadHistory(human, { workspaceId: workspace, threadRef })).toEqual(fallbackHistory({ workspaceId: workspace, threadRef }))
  })

  it('normalizes Smart-TSDB timestamp text to the ledger ISO representation', async () => {
    const { pool, authority } = transport(6)
    const normalizingPool: SmartTsdbPgPool = {
      connect: async () => {
        const session = await pool.connect()
        return {
          query: async statement => {
            const result = await session.query(statement)
            return { ...result, rows: result.rows.map(row => Object.fromEntries(Object.entries(row).map(([key, value]) => [
              key, (key === 'occurred_at' || key === 'recalled_at') && typeof value === 'string' ? value.replace('Z', '+00:00') : value,
            ]))) }
          },
          release: error => session.release(error),
        }
      },
    }
    const projector = new SmartTsdbDiscussionProjector({ enabled: true, endpoint: 'postgres://local:5433/team',
      poolFactory: () => normalizingPool, source: authority, batchSize: 2 })
    await projector.sync()
    const request = { workspaceId: workspace, threadRef }
    expect(compareSmartTsdbRead(fallbackHistory(request), await projector.threadHistory(human, request)).differences).toEqual([])
    const archiveRequest: SmartTsdbMemberArchiveRequest = { workspaceId: workspace }
    expect(compareSmartTsdbRead(fallbackArchive(archiveRequest), await projector.memberArchive(human, archiveRequest)).differences).toEqual([])
  })

  it('matches the Member archive across direction, cursor, recipients and DMs', async () => {
    const { projector } = transport()
    await projector.sync()
    const request: SmartTsdbMemberArchiveRequest = { workspaceId: workspace, limit: 2 }
    expect(compareSmartTsdbRead(fallbackArchive(request), await projector.memberArchive(human, request)).equal).toBe(true)
    const received: SmartTsdbMemberArchiveRequest = { workspaceId: workspace, direction: 'received', cursor: 6 }
    expect(compareSmartTsdbRead(fallbackArchive(received), await projector.memberArchive(human, received)).equal).toBe(true)
    const next: SmartTsdbMemberArchiveRequest = { workspaceId: workspace, cursor: 6 }
    expect(compareSmartTsdbRead(fallbackArchive(next), await projector.memberArchive(human, next)).equal).toBe(true)
    const filtered: SmartTsdbMemberArchiveRequest = { workspaceId: workspace, channelRef, query: 'scout' }
    expect(compareSmartTsdbRead(fallbackArchive(filtered), await projector.memberArchive(human, filtered)).equal).toBe(true)
    const literal: SmartTsdbMemberArchiveRequest = { workspaceId: workspace, query: '%' }
    expect(compareSmartTsdbRead(fallbackArchive(literal), await projector.memberArchive(human, literal)).equal).toBe(true)
    const instant: SmartTsdbMemberArchiveRequest = { workspaceId: workspace, since: '2026-01-01T01:00:05+01:00', until: at(5) }
    expect(compareSmartTsdbRead(fallbackArchive(instant), await projector.memberArchive(human, instant)).equal).toBe(true)
  })

  it('removes a deleted Message from history and the archive in the same transaction', async () => {
    const { projector, store, authority } = transport(5)
    await projector.sync()
    authority.setLatest(6)
    authority.snapshots = async (after) => ({
      snapshots: after === 5 ? [{ sequence: 6, removedMessageRefs: [replyRef] }] : [],
      latestSequence: 6,
    })
    expect((await projector.sync()).lagOperations).toBe(0)
    expect(store.get(SMART_TSDB_TABLES.messages)!.map(row => row.message_ref)).toEqual([anchorRef])
    expect(store.get(SMART_TSDB_TABLES.archive)!.some(row => row.archive_key === replyRef)).toBe(false)
    expect(store.get(SMART_TSDB_TABLES.facts)!.some(row => row.fact_key === 'thread:one:message:5')).toBe(false)
    expect(compareSmartTsdbRead(
      { ...fallbackHistory({ workspaceId: workspace, threadRef }), facts: [anchorFact, activityFact] },
      await projector.threadHistory(human, { workspaceId: workspace, threadRef }),
    ).equal).toBe(true)
  })

  it('deletes a direct-message archive row and its recipients by archive key', async () => {
    const { projector, store, authority } = transport(6)
    await projector.sync()
    authority.setLatest(7)
    authority.snapshots = async after => ({
      snapshots: after === 6 ? [{ sequence: 7, removedArchiveSequences: [6] }] : [],
      latestSequence: 7,
    })
    expect((await projector.sync()).lagOperations).toBe(0)
    expect(store.get(SMART_TSDB_TABLES.archive)!.map(row => row.archive_key)).toEqual([anchorRef, replyRef])
    expect(store.get(SMART_TSDB_TABLES.recipients)!.some(row => row.archive_key === 'dm:operation:dm')).toBe(false)
  })

  it('keeps schema mismatch authoritative across an outage and clears disabled routing on enable', async () => {
    const { projector, state } = transport(5)
    await projector.initialize()
    state.missingColumn = 'anchor_mentions_json'
    expect((await projector.initialize()).fallbackReason).toBe('schema-mismatch')
    state.outage = true
    expect((await projector.health()).fallbackReason).toBe('schema-mismatch')
    projector.disable()
    projector.enable()
    expect((await projector.health()).state).not.toBe('disabled')
  })

  it('rejects invalid source watermarks and oversized snapshot batches', async () => {
    const first = transport(5)
    first.authority.currentSequence = () => Number.NaN
    expect((await first.projector.sync()).fallbackReason).toBe('outage')
    const second = transport(5)
    await second.projector.initialize()
    second.authority.snapshots = async () => ({ snapshots: snapshots.slice(0, 3), latestSequence: 5 })
    expect((await second.projector.sync()).lastError).toContain('batch size')
    expect(second.store.get(SMART_TSDB_TABLES.meta)![0]!.applied_sequence).toBe(0)
  })

  it('replaces a rebuild snapshot atomically instead of retaining removed rows', async () => {
    const { projector, store, authority } = transport()
    await projector.sync()
    authority.setLatest(7)
    authority.snapshots = async after => ({
      snapshots: after === 6 ? [{ sequence: 7, replace: true, threads: [threadSnapshot], facts: [anchorFact],
        members: [{ memberId: human.memberId, name: 'Human' }], archiveMessages: [archiveRows[0]!] }] : [],
      latestSequence: 7,
    })
    expect((await projector.sync()).lagOperations).toBe(0)
    expect(store.get(SMART_TSDB_TABLES.messages)!.map(row => row.message_ref)).toEqual([anchorRef])
    expect(store.get(SMART_TSDB_TABLES.archive)!.map(row => row.archive_key)).toEqual([anchorRef])
    expect(store.get(SMART_TSDB_TABLES.members)!.map(row => row.member_id)).toEqual([human.memberId])
  })

  it('rebuilds instead of trusting a watermark from a different ledger', async () => {
    const first = transport()
    first.authority.setIdentity('ledger:one')
    await first.projector.sync()
    expect(first.store.get(SMART_TSDB_TABLES.messages)).toHaveLength(2)

    const secondSource = source()
    secondSource.setIdentity('ledger:two')
    const second = new SmartTsdbDiscussionProjector({ enabled: true, endpoint: 'postgres://local:5433/team',
      poolFactory: () => first.pool, source: secondSource, batchSize: 2 })
    const initialized = await second.initialize()
    expect(initialized).toMatchObject({ state: 'degraded', fallbackReason: 'lag', appliedSequence: 0 })
    expect(first.store.get(SMART_TSDB_TABLES.messages)).toEqual([])
    expect(first.store.get(SMART_TSDB_TABLES.meta)![0]).toMatchObject({ ledger_id: 'ledger:two', applied_sequence: 0 })
    expect((await second.sync()).state).toBe('healthy')
    expect(compareSmartTsdbRead(fallbackHistory({ workspaceId: workspace, threadRef }),
      await second.threadHistory(human, { workspaceId: workspace, threadRef })).equal).toBe(true)
  })

  it('produces deterministic structural A/B differences', () => {
    const first = compareSmartTsdbRead({ rows: [1, 2] }, { rows: [1, 3] })
    const second = compareSmartTsdbRead({ rows: [1, 2] }, { rows: [1, 3] })
    expect(first).toEqual(second)
    expect(first.equal).toBe(false)
    expect(first.differences).toEqual(['$.rows[1]: 2 != 3'])
    expect(compareSmartTsdbRead({ present: undefined }, {}).equal).toBe(false)
    expect(compareSmartTsdbRead({ value: 1n }, { value: 2n }).differences).toEqual(['$.value: 1n != 2n'])
  })
})
