import { createHash } from 'node:crypto'
import type {
  AgentTeamActor,
  AgentTeamMemberId,
  AgentTeamMessage,
  AgentTeamThreadFact,
  AgentTeamThreadHistory,
  AgentTeamThreadHistoryRequest,
} from './types.ts'
import {
  SMART_TSDB_EXPECTED_COLUMNS,
  SMART_TSDB_INDEX_SQL,
  SMART_TSDB_SCHEMA_SQL,
  SMART_TSDB_SCHEMA_VERSION,
  SMART_TSDB_TABLES,
  smartTsdbArchiveMessageValues,
  smartTsdbFactKey,
  smartTsdbJson,
  smartTsdbMessageValues,
  smartTsdbNumber,
  type SmartTsdbMemberArchiveRequest,
  type SmartTsdbMemberMessageArchive,
  type SmartTsdbOperationSnapshot,
  type SmartTsdbPgPool,
  type SmartTsdbPgSession,
  type SmartTsdbReadModelSource,
  type SmartTsdbRow,
  type SmartTsdbSnapshotBatch,
  type SmartTsdbThreadSnapshot,
} from './smart-tsdb-read-model.ts'

export type SmartTsdbHealthState = 'disabled' | 'uninitialized' | 'healthy' | 'degraded'

export interface SmartTsdbHealth {
  readonly state: SmartTsdbHealthState
  readonly endpoint?: string | undefined
  readonly appliedSequence: number
  readonly sourceSequence?: number | undefined
  readonly lagOperations?: number | undefined
  readonly schemaVersion?: number | undefined
  readonly lastSuccessAt?: string | undefined
  readonly lastError?: string | undefined
  readonly fallbackReason?: 'disabled' | 'outage' | 'lag' | 'schema-mismatch' | 'not-initialized' | undefined
}

export interface SmartTsdbProjectorOptions {
  readonly enabled?: boolean
  /** Operator-configured PostgreSQL endpoint; consumed only by the supplied pool factory. */
  readonly endpoint?: string
  readonly poolFactory: (endpoint: string) => SmartTsdbPgPool
  readonly source: SmartTsdbReadModelSource
  readonly batchSize?: number
  /** Zero is fail-closed: any unapplied source operation selects the ledger projection. */
  readonly maxLagOperations?: number
  readonly now?: () => Date
}

export interface SmartTsdbComparison<T> {
  readonly equal: boolean
  readonly expected: T
  readonly actual: T
  readonly differences: readonly string[]
}

const META_KEY = 'agent-team'
const DEFAULT_BATCH_SIZE = 100
const ARCHIVE_SCAN_SIZE = 100

type FallbackReason = NonNullable<SmartTsdbHealth['fallbackReason']>

class SmartTsdbReadFailure extends Error {
  constructor(readonly reason: FallbackReason, message: string) {
    super(message)
  }
}

function schemaMismatch(message: string): SmartTsdbReadFailure {
  return new SmartTsdbReadFailure('schema-mismatch', message)
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function instant(value: unknown): string {
  const text = String(value)
  const parsed = new Date(text)
  if (Number.isNaN(parsed.getTime())) throw new Error(`smart-tsdb returned an invalid instant '${text}'`)
  return parsed.toISOString()
}

function integer(value: unknown, field: string, minimum: number, maximum: number): number {
  const number = typeof value === 'bigint' ? Number(value) : Number(value)
  if (!Number.isSafeInteger(number) || number < minimum || number > maximum) throw new Error(`${field} must be an integer between ${minimum} and ${maximum}`)
  return number
}

function validateArchiveRequest(request: SmartTsdbMemberArchiveRequest): void {
  const limit = integer(request.limit ?? 50, 'limit', 1, 100)
  void limit
  if (request.cursor !== undefined) integer(request.cursor, 'cursor', 1, Number.MAX_SAFE_INTEGER)
  const direction = request.direction ?? 'all'
  if (direction !== 'all' && direction !== 'sent' && direction !== 'received') throw new Error('direction must be sent, received, or all')
  for (const [field, value] of [['since', request.since], ['until', request.until]] as const) {
    if (value !== undefined && Number.isNaN(Date.parse(value))) throw new Error(`${field} must be an ISO instant`)
  }
}

/** Deterministic structural diff with stable paths; no timestamps or random ids enter the result. */
export function compareSmartTsdbRead<T>(expected: T, actual: T): SmartTsdbComparison<T> {
  const differences: string[] = []
  const compared = new WeakMap<object, WeakSet<object>>()
  const display = (value: unknown): string => {
    if (value === undefined) return 'undefined'
    if (typeof value === 'bigint') return `${value}n`
    return JSON.stringify(value) ?? String(value)
  }
  const walk = (left: unknown, right: unknown, path: string): void => {
    if (Object.is(left, right)) return
    if (typeof left !== typeof right || left === null || right === null) {
      differences.push(`${path}: ${display(left)} != ${display(right)}`)
      return
    }
    if (Array.isArray(left) || Array.isArray(right)) {
      if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) {
        differences.push(`${path}: array shape differs`)
        return
      }
      left.forEach((value, index) => walk(value, right[index], `${path}[${index}]`))
      return
    }
    if (typeof left !== 'object' || typeof right !== 'object') {
      differences.push(`${path}: ${display(left)} != ${display(right)}`)
      return
    }
    const partners = compared.get(left) ?? new WeakSet<object>()
    if (partners.has(right)) return
    partners.add(right)
    compared.set(left, partners)
    const leftRecord = left as Record<string, unknown>
    const rightRecord = right as Record<string, unknown>
    const keys = [...new Set([...Object.keys(leftRecord), ...Object.keys(rightRecord)])].sort()
    for (const key of keys) {
      if (!Object.hasOwn(leftRecord, key) || !Object.hasOwn(rightRecord, key)) {
        differences.push(`${path}.${key}: missing key != ${display(Object.hasOwn(rightRecord, key) ? rightRecord[key] : leftRecord[key])}`)
      } else {
        walk(leftRecord[key], rightRecord[key], `${path}.${key}`)
      }
    }
  }
  walk(expected, actual, '$')
  return { equal: differences.length === 0, expected, actual, differences }
}

/**
 * Optional A/B projector. It never mutates SQLite and every degraded read calls
 * the supplied ledger fallback. `disable()` is the complete rollback operation.
 */
export class SmartTsdbDiscussionProjector {
  private enabled: boolean
  private initialized = false
  private appliedSequence = 0
  private lastSuccessAt: string | undefined
  private lastError: string | undefined
  private fallbackReason: SmartTsdbHealth['fallbackReason']
  private tail: Promise<void> = Promise.resolve()
  private readonly batchSize: number
  private readonly maxLagOperations: number
  private readonly now: () => Date

  constructor(private readonly options: SmartTsdbProjectorOptions) {
    this.enabled = options.enabled ?? false
    this.batchSize = integer(options.batchSize ?? DEFAULT_BATCH_SIZE, 'batchSize', 1, 10_000)
    this.maxLagOperations = integer(options.maxLagOperations ?? 0, 'maxLagOperations', 0, Number.MAX_SAFE_INTEGER)
    this.now = options.now ?? (() => new Date())
    if (this.enabled && (options.endpoint === undefined || options.endpoint.trim() === '')) throw new Error('smart-tsdb endpoint is required when enabled')
  }

  enable(): void {
    if (this.options.endpoint === undefined || this.options.endpoint.trim() === '') throw new Error('smart-tsdb endpoint is required when enabled')
    this.enabled = true
    if (this.fallbackReason === 'disabled') this.fallbackReason = undefined
  }

  /** Rollback only changes routing. No SQLite or smart-tsdb data is deleted. */
  disable(): void {
    this.enabled = false
    this.fallbackReason = 'disabled'
  }

  async initialize(): Promise<SmartTsdbHealth> {
    if (!this.enabled) return this.health()
    return this.serialize(async () => {
      try {
        await this.initializeUnlocked()
      } catch (error) {
        this.degrade(error)
      }
      return this.health()
    })
  }

  /** Backfill incrementally in bounded transactions. Every source sequence must be contiguous. */
  async sync(): Promise<SmartTsdbHealth> {
    if (!this.enabled) return this.health()
    return this.serialize(async () => {
      try {
        if (!this.initialized) await this.initializeUnlocked()
        while (this.initialized) {
          const sourceSequence = integer(await this.options.source.currentSequence(), 'source sequence', 0, Number.MAX_SAFE_INTEGER)
          if (sourceSequence < this.appliedSequence) throw new Error('smart-tsdb watermark is ahead of the authoritative ledger')
          if (sourceSequence === this.appliedSequence) break
          const batch = await this.options.source.snapshots(this.appliedSequence, this.batchSize)
          if (batch.snapshots.length > this.batchSize) throw new Error('smart-tsdb source exceeded the configured batch size')
          if (batch.snapshots.length === 0) throw new Error('smart-tsdb source returned no snapshots before its watermark')
          this.validateBatch(batch, this.appliedSequence)
          await this.applyBatch(batch)
          const next = batch.snapshots.at(-1)!.throughSequence ?? batch.snapshots.at(-1)!.sequence
          this.appliedSequence = next
          await this.options.source.acknowledge?.(next)
          this.lastSuccessAt = this.now().toISOString()
          this.lastError = undefined
          this.fallbackReason = undefined
          if (batch.snapshots.length < this.batchSize && batch.latestSequence > this.appliedSequence) continue
          if (batch.latestSequence <= this.appliedSequence) break
        }
      } catch (error) {
        this.degrade(error)
      }
      return this.health()
    })
  }

  async threadHistory(actor: AgentTeamActor, request: AgentTeamThreadHistoryRequest): Promise<AgentTeamThreadHistory> {
    const authorized = await this.options.source.authorizeThread(actor, request)
    const limit = integer(request.limit ?? 20, 'history limit', 1, 100)
    const fallback = (): Promise<AgentTeamThreadHistory> => Promise.resolve(this.options.source.threadHistory(actor, request))
    if (!this.enabled) return fallback()
    try {
      await this.readyForRead()
      const session = await this.connect()
      try {
        await this.validateSchema(session)
        const threadResult = await session.query({ name: 'team_tsdb_thread_read', text: `SELECT thread_ref, workspace_id, channel_ref, task_ref, revision, task_json, claims_json, anchor_message_ref, anchor_mentions_json FROM ${SMART_TSDB_TABLES.threads} WHERE thread_ref = $1 AND workspace_id = $2`, values: [authorized.threadRef, authorized.workspaceId] })
        const thread = threadResult.rows[0]
        if (thread === undefined || (authorized.taskRef !== undefined && thread.task_ref !== authorized.taskRef)) return fallback()
        let before = request.beforeSequence
        if (before === undefined) {
          const tail = await session.query({ name: 'team_tsdb_thread_tail', text: `SELECT MAX(sequence) AS tail FROM ${SMART_TSDB_TABLES.facts} WHERE thread_ref = $1 AND workspace_id = $2`, values: [authorized.threadRef, authorized.workspaceId] })
          before = tail.rows[0]?.tail == null ? 2 : smartTsdbNumber(tail.rows[0].tail) + 1
        }
        integer(before, 'beforeSequence', 1, Number.MAX_SAFE_INTEGER)
        const factsResult = await session.query({ name: 'team_tsdb_thread_facts', text: `SELECT payload_json FROM ${SMART_TSDB_TABLES.facts} WHERE thread_ref = $1 AND sequence < $2 ORDER BY sequence DESC LIMIT $3`, values: [authorized.threadRef, before, limit + 1] })
        const facts = factsResult.rows.slice(0, limit).map(row => smartTsdbJson<AgentTeamThreadFact>(row.payload_json)).reverse()
        const anchorResult = await session.query({ name: 'team_tsdb_anchor_read', text: `SELECT message_ref, workspace_id, channel_ref, thread_ref, task_ref, sender, body, attachments_json, top_level, sequence, occurred_at, recalled_at, fact_sequence FROM ${SMART_TSDB_TABLES.messages} WHERE message_ref = $1`, values: [thread.anchor_message_ref] })
        const anchor = anchorResult.rows[0]
        if (anchor === undefined) return fallback()
        const value: AgentTeamThreadHistory = {
          ...(thread.task_json == null ? {} : { task: smartTsdbJson(thread.task_json) }),
          thread: { threadRef: authorized.threadRef, revision: smartTsdbNumber(thread.revision), ...(thread.task_ref == null ? {} : { taskRef: thread.task_ref as NonNullable<AgentTeamThreadHistory['thread']['taskRef']> }) },
          anchor: rowToMessage(anchor),
          anchorMentions: smartTsdbJson<readonly AgentTeamMemberId[]>(thread.anchor_mentions_json),
          claims: smartTsdbJson(thread.claims_json),
          facts,
          cursor: facts[0]?.sequence ?? before,
          hasMore: factsResult.rows.length > limit,
        }
        this.readSucceeded()
        return value
      } finally {
        await session.release()
      }
    } catch (error) {
      this.degrade(error)
      return fallback()
    }
  }

  async memberArchive(actor: AgentTeamActor, request: SmartTsdbMemberArchiveRequest): Promise<SmartTsdbMemberMessageArchive> {
    validateArchiveRequest(request)
    const authorized = await this.options.source.authorizeArchive(actor, request)
    const fallback = (): Promise<SmartTsdbMemberMessageArchive> => Promise.resolve(this.options.source.memberArchive(actor, request))
    if (!this.enabled) return fallback()
    try {
      await this.readyForRead()
      const session = await this.connect()
      try {
        await this.validateSchema(session)
        const limit = request.limit ?? 50
        let cursor = request.cursor ?? Number.MAX_SAFE_INTEGER
        const direction = request.direction ?? 'all'
        const conditions = ['workspace_id = $1', 'sequence < $2']
        const values: unknown[] = [request.workspaceId, cursor]
        const add = (value: unknown): number => { values.push(value); return values.length }
        if (direction !== 'all') conditions.push(`sender ${direction === 'sent' ? '=' : '<>'} $${add(authorized.memberId)}`)
        // A Channel filter constrains Thread visibility, never the DM stream.
        if (request.channelRef !== undefined) conditions.push(`(via = 'dm' OR channel_ref = $${add(request.channelRef)})`)
        if (authorized.visibleChannelRefs.length === 0) conditions.push("via = 'dm'")
        else {
          const refs = authorized.visibleChannelRefs.map(ref => `$${add(ref)}`).join(', ')
          conditions.push(`(via = 'dm' OR channel_ref IN (${refs}))`)
        }
        if (request.since !== undefined) conditions.push(`occurred_at_ms >= $${add(Date.parse(request.since))}`)
        if (request.until !== undefined) conditions.push(`occurred_at_ms <= $${add(Date.parse(request.until))}`)
        const scanLimitPlaceholder = add(ARCHIVE_SCAN_SIZE)
        const sql = `SELECT archive_key, sequence, occurred_at, workspace_id, channel_ref, channel_name, thread_ref, thread_subject, task_ref, dm_operation_id, sender, body, via, search_text FROM ${SMART_TSDB_TABLES.archive} WHERE ${conditions.join(' AND ')} ORDER BY sequence DESC LIMIT $${scanLimitPlaceholder}`
        const needle = request.query?.trim().toLowerCase() || undefined
        const matching: SmartTsdbRow[] = []
        // Normal smart-tsdb LIKE has wildcard semantics and no portable ESCAPE
        // clause here. Scan bounded sequence windows, then apply literal includes.
        while (matching.length <= limit) {
          values[1] = cursor
          const result = await session.query({ name: 'team_tsdb_archive_page', text: sql, values })
          const candidates = needle === undefined ? result.rows : result.rows.filter(row => String(row.search_text).includes(needle))
          let visible = candidates
          if (candidates.length > 0) {
            const keys = candidates.map(row => String(row.archive_key))
            const recipients = await session.query({ name: `team_tsdb_archive_visible_recipients_${keys.length}`, text: `SELECT archive_key, member_id FROM ${SMART_TSDB_TABLES.recipients} WHERE member_id = $1 AND archive_key IN (${keys.map((_, index) => `$${index + 2}`).join(', ')})`, values: [authorized.memberId, ...keys] })
            const received = new Set(recipients.rows.map(row => String(row.archive_key)))
            visible = candidates.filter(row => row.sender === authorized.memberId || received.has(String(row.archive_key)))
          }
          matching.push(...visible)
          if (result.rows.length < ARCHIVE_SCAN_SIZE) break
          cursor = smartTsdbNumber(result.rows.at(-1)!.sequence)
        }
        const selected = matching.slice(0, limit)
        const senderNames = new Map<string, string>()
        const senders = [...new Set(selected.map(row => String(row.sender)))]
        if (senders.length > 0) {
          const members = await session.query({ name: `team_tsdb_archive_sender_names_${senders.length}`, text: `SELECT member_id, name FROM ${SMART_TSDB_TABLES.members} WHERE member_id IN (${senders.map((_, index) => `$${index + 1}`).join(', ')})`, values: senders })
          for (const row of members.rows) senderNames.set(String(row.member_id), String(row.name))
        }
        const messages: Array<SmartTsdbMemberMessageArchive['messages'][number]> = selected.map(row => ({
          workspaceId: request.workspaceId,
          ...(row.channel_ref == null ? {} : { channelRef: row.channel_ref as SmartTsdbMemberMessageArchive['messages'][number]['channelRef'] }),
          ...(row.channel_name == null ? {} : { channelName: String(row.channel_name) }),
          ...(row.thread_ref == null ? {} : { threadRef: row.thread_ref as SmartTsdbMemberMessageArchive['messages'][number]['threadRef'] }),
          ...(row.thread_subject == null ? {} : { threadSubject: String(row.thread_subject) }),
          ...(row.task_ref == null ? {} : { taskRef: row.task_ref as SmartTsdbMemberMessageArchive['messages'][number]['taskRef'] }),
          ...(row.dm_operation_id == null ? {} : { dmOperationId: String(row.dm_operation_id) }),
          ...(row.dm_operation_id != null ? {} : { messageRef: row.archive_key as SmartTsdbMemberMessageArchive['messages'][number]['messageRef'] }),
          sequence: smartTsdbNumber(row.sequence), occurredAt: instant(row.occurred_at), sender: row.sender as AgentTeamMemberId,
          senderName: senderNames.get(String(row.sender)) ?? String(row.sender),
          recipients: [], body: String(row.body), via: row.via as 'thread' | 'dm',
        }))
        const keys = selected.map(row => String(row.archive_key))
        if (keys.length > 0) {
          const recipients = await session.query({ name: 'team_tsdb_archive_recipients', text: `SELECT archive_key, member_id FROM ${SMART_TSDB_TABLES.recipients} WHERE archive_key IN (${keys.map((_, index) => `$${index + 1}`).join(', ')}) ORDER BY archive_key, member_id`, values: keys })
          const byKey = new Map<string, AgentTeamMemberId[]>()
          for (const row of recipients.rows) {
            const key = String(row.archive_key)
            byKey.set(key, [...(byKey.get(key) ?? []), row.member_id as AgentTeamMemberId])
          }
          for (let index = 0; index < messages.length; index += 1) {
            const key = String(selected[index]!.archive_key)
            messages[index] = { ...messages[index]!, recipients: byKey.get(key) ?? [] }
          }
        }
        this.readSucceeded()
        return { messages, hasMore: matching.length > limit, ...(messages.length === 0 ? {} : { cursor: messages.at(-1)!.sequence }) }
      } finally {
        await session.release()
      }
    } catch (error) {
      this.degrade(error)
      return fallback()
    }
  }

  async health(): Promise<SmartTsdbHealth> {
    if (!this.enabled) return { state: 'disabled', appliedSequence: this.appliedSequence, fallbackReason: 'disabled' }
    if (!this.initialized) {
      return this.fallbackReason === 'outage' || this.fallbackReason === 'schema-mismatch'
        ? this.localHealth()
        : { state: 'uninitialized', appliedSequence: this.appliedSequence, endpoint: this.options.endpoint, lastError: this.lastError, fallbackReason: this.fallbackReason ?? 'not-initialized' }
    }
    try {
      const session = await this.connect()
      try {
        await this.validateSchema(session)
      } finally {
        await session.release()
      }
      const sourceSequence = integer(await this.options.source.currentSequence(), 'source sequence', 0, Number.MAX_SAFE_INTEGER)
      const lagOperations = sourceSequence - this.appliedSequence
      if (lagOperations < 0) throw new Error('smart-tsdb watermark is ahead of the authoritative ledger')
      if (lagOperations > this.maxLagOperations && this.fallbackReason !== 'schema-mismatch') this.fallbackReason = 'lag'
      else if (lagOperations <= this.maxLagOperations && (this.fallbackReason === 'lag' || this.fallbackReason === 'outage')) {
        this.fallbackReason = undefined
        this.lastError = undefined
      }
      return { state: this.fallbackReason === undefined ? 'healthy' : 'degraded', endpoint: this.options.endpoint,
        appliedSequence: this.appliedSequence, sourceSequence, lagOperations, schemaVersion: SMART_TSDB_SCHEMA_VERSION,
        lastSuccessAt: this.lastSuccessAt, lastError: this.lastError, fallbackReason: this.fallbackReason }
    } catch (error) {
      this.degrade(error)
      return this.localHealth()
    }
  }

  private localHealth(): SmartTsdbHealth {
    return { state: this.fallbackReason === undefined ? 'healthy' : 'degraded', endpoint: this.options.endpoint,
      appliedSequence: this.appliedSequence, schemaVersion: SMART_TSDB_SCHEMA_VERSION,
      lastSuccessAt: this.lastSuccessAt, lastError: this.lastError, fallbackReason: this.fallbackReason }
  }

  private async readyForRead(): Promise<void> {
    if (this.fallbackReason === 'schema-mismatch') throw new Error(this.lastError ?? 'smart-tsdb schema mismatch')
    if (!this.initialized) await this.initializeUnlocked()
    const sourceSequence = integer(await this.options.source.currentSequence(), 'source sequence', 0, Number.MAX_SAFE_INTEGER)
    const lag = sourceSequence - this.appliedSequence
    if (lag < 0) throw new Error('smart-tsdb watermark is ahead of the authoritative ledger')
    if (lag > this.maxLagOperations) {
      this.fallbackReason = 'lag'
      throw new SmartTsdbReadFailure('lag', `smart-tsdb lag ${lag} exceeds ${this.maxLagOperations}`)
    }
    if (this.fallbackReason === 'lag') {
      this.fallbackReason = undefined
      this.lastError = undefined
    }
  }

  private async initializeUnlocked(): Promise<void> {
    const session = await this.connect()
    let transaction = false
    try {
      await this.assertSchema(session)
      const identity = await this.options.source.identity?.()
      const result = await session.query({ name: 'team_tsdb_meta_read_init', text: `SELECT schema_version, ledger_id, applied_sequence FROM ${SMART_TSDB_TABLES.meta} WHERE singleton = $1`, values: [META_KEY] })
      const row = result.rows[0]
      if (row === undefined) {
        await session.query({ name: 'team_tsdb_meta_insert', text: `INSERT INTO ${SMART_TSDB_TABLES.meta} (singleton, schema_version, applied_sequence, ledger_id) VALUES ($1, $2, $3, $4)`, values: [META_KEY, SMART_TSDB_SCHEMA_VERSION, 0, identity ?? null] })
        this.appliedSequence = 0
      } else {
        if (smartTsdbNumber(row.schema_version) !== SMART_TSDB_SCHEMA_VERSION) throw schemaMismatch(`smart-tsdb schema version ${String(row.schema_version)} is incompatible`)
        if (identity !== undefined && row.ledger_id !== identity) {
          await session.query({ name: 'team_tsdb_rebuild_begin', text: 'BEGIN' })
          transaction = true
          for (const table of Object.values(SMART_TSDB_TABLES)) {
            if (table !== SMART_TSDB_TABLES.meta) await session.query({ name: `team_tsdb_rebuild_${table}`, text: `DELETE FROM ${table}` })
          }
          await session.query({ name: 'team_tsdb_rebuild_meta', text: `UPDATE ${SMART_TSDB_TABLES.meta} SET applied_sequence = $1, ledger_id = $2 WHERE singleton = $3`, values: [0, identity, META_KEY] })
          await session.query({ name: 'team_tsdb_rebuild_commit', text: 'COMMIT' })
          transaction = false
          this.appliedSequence = 0
        } else {
          this.appliedSequence = smartTsdbNumber(row.applied_sequence)
        }
      }
      this.initialized = true
      this.lastError = undefined
      this.fallbackReason = undefined
      this.lastSuccessAt = this.now().toISOString()
    } catch (error) {
      if (transaction) {
        try { await session.query({ name: 'team_tsdb_rebuild_rollback', text: 'ROLLBACK' }) } catch { /* preserve the original failure */ }
      }
      throw error
    } finally {
      await session.release()
    }
  }

  private async assertSchema(session: SmartTsdbPgSession): Promise<void> {
    for (const sql of [...SMART_TSDB_SCHEMA_SQL, ...SMART_TSDB_INDEX_SQL]) {
      const digest = createHash('sha256').update(sql).digest('hex').slice(0, 16)
      await session.query({ name: `team_tsdb_ddl_${digest}`, text: sql })
    }
    await this.validateSchema(session)
  }

  private async validateSchema(session: SmartTsdbPgSession): Promise<void> {
    for (const table of Object.values(SMART_TSDB_TABLES)) {
      const result = await session.query({ name: 'team_tsdb_describe_' + table, text: `DESCRIBE ${table}` })
      const columns = new Set(result.rows.map(row => String(row.column_name ?? row.name ?? row.column ?? '')))
      const expected = SMART_TSDB_EXPECTED_COLUMNS[table as keyof typeof SMART_TSDB_EXPECTED_COLUMNS] ?? []
      const missing = expected.filter(column => !columns.has(column))
      const unexpected = [...columns].filter(column => column !== '' && !expected.includes(column))
      if (missing.length > 0 || unexpected.length > 0) {
        throw schemaMismatch(`smart-tsdb schema mismatch for ${table}:${missing.length > 0 ? ` missing ${missing.join(', ')}` : ''}${unexpected.length > 0 ? ` unexpected ${unexpected.join(', ')}` : ''}`)
      }
      if (result.rows.some(row => row.is_tag === true || row.is_tag === 1 || String(row.is_tag).toLowerCase() === 'true')) throw schemaMismatch(`smart-tsdb schema mismatch for ${table}: expected Regular non-tag columns`)
    }
  }

  private validateBatch(batch: SmartTsdbSnapshotBatch, after: number): void {
    for (let index = 0; index < batch.snapshots.length; index += 1) {
      const snapshot = batch.snapshots[index]!
      if (!Number.isSafeInteger(snapshot.sequence) || snapshot.sequence <= 0 || snapshot.sequence !== after + index + 1) throw new Error('smart-tsdb snapshots must be contiguous and ordered')
    }
    const last = batch.snapshots.at(-1)
    if (last?.throughSequence !== undefined && (batch.snapshots.length !== 1 || !Number.isSafeInteger(last.throughSequence)
      || last.throughSequence < last.sequence || last.throughSequence > batch.latestSequence)) {
      throw new Error('smart-tsdb coalesced snapshots must cover one ordered range through the source watermark')
    }
    if (!Number.isSafeInteger(batch.latestSequence) || batch.latestSequence < (last?.throughSequence ?? last?.sequence ?? after)) throw new Error('invalid smart-tsdb source watermark')
  }

  private async applyBatch(batch: SmartTsdbSnapshotBatch): Promise<void> {
    const session = await this.connect()
    let transaction = false
    try {
      await session.query({ name: 'team_tsdb_begin', text: 'BEGIN' })
      transaction = true
      const watermark = await session.query({ name: 'team_tsdb_watermark_lock', text: `SELECT applied_sequence FROM ${SMART_TSDB_TABLES.meta} WHERE singleton = $1`, values: [META_KEY] })
      if (smartTsdbNumber(watermark.rows[0]?.applied_sequence) !== this.appliedSequence) throw new Error('smart-tsdb watermark changed concurrently')
      for (const snapshot of batch.snapshots) await this.applySnapshot(session, snapshot)
      const last = batch.snapshots.at(-1)!
      const next = last.throughSequence ?? last.sequence
      const updated = await session.query({ name: 'team_tsdb_watermark_commit', text: `UPDATE ${SMART_TSDB_TABLES.meta} SET applied_sequence = $1 WHERE singleton = $2 AND applied_sequence = $3`, values: [next, META_KEY, this.appliedSequence] })
      if (updated.rowCount !== 1) throw new Error('smart-tsdb watermark compare-and-set failed')
      await session.query({ name: 'team_tsdb_commit', text: 'COMMIT' })
      transaction = false
    } catch (error) {
      if (transaction) {
        try { await session.query({ name: 'team_tsdb_rollback', text: 'ROLLBACK' }) } catch { /* preserve the original failure */ }
      }
      throw error
    } finally {
      await session.release()
    }
  }

  private async applySnapshot(session: SmartTsdbPgSession, snapshot: SmartTsdbOperationSnapshot): Promise<void> {
    if (snapshot.replace === true) {
      for (const table of Object.values(SMART_TSDB_TABLES)) {
        if (table !== SMART_TSDB_TABLES.meta) await session.query({ name: `team_tsdb_rebuild_${table}`, text: `DELETE FROM ${table}` })
      }
    }
    for (const entry of snapshot.threads ?? []) await this.applyThread(session, entry)
    for (const fact of snapshot.facts ?? []) await this.applyFact(session, fact)
    for (const messageRef of snapshot.removedMessageRefs ?? []) {
      const prior = await session.query({ name: 'team_tsdb_removed_message', text: `SELECT thread_ref, fact_sequence FROM ${SMART_TSDB_TABLES.messages} WHERE message_ref = $1`, values: [messageRef] })
      const row = prior.rows[0]
      await session.query({ name: 'team_tsdb_delete_recipients', text: `DELETE FROM ${SMART_TSDB_TABLES.recipients} WHERE message_ref = $1`, values: [messageRef] })
      await session.query({ name: 'team_tsdb_delete_message_archive', text: `DELETE FROM ${SMART_TSDB_TABLES.archive} WHERE archive_key = $1 AND dm_operation_id IS NULL`, values: [messageRef] })
      await session.query({ name: 'team_tsdb_delete_message', text: `DELETE FROM ${SMART_TSDB_TABLES.messages} WHERE message_ref = $1`, values: [messageRef] })
      if (row !== undefined) {
        await session.query({ name: 'team_tsdb_delete_fact', text: `DELETE FROM ${SMART_TSDB_TABLES.facts} WHERE fact_key = $1`, values: [`${String(row.thread_ref)}:message:${smartTsdbNumber(row.fact_sequence)}`] })
      }
    }
    for (const member of snapshot.members ?? []) {
      await session.query({ name: 'team_tsdb_member_upsert', text: `INSERT INTO ${SMART_TSDB_TABLES.members} (member_id, name) VALUES ($1, $2) ON CONFLICT (member_id) DO UPDATE SET name = EXCLUDED.name`, values: [member.memberId, member.name] })
    }
    for (const message of snapshot.archiveMessages ?? []) await this.applyArchiveMessage(session, message)
    for (const sequence of snapshot.removedArchiveSequences ?? []) {
      // Smart-TSDB 0.4 can return no rows for a lone BIGINT equality predicate; ranges are reliable.
      const archives = await session.query({ name: 'team_tsdb_archive_delete_keys', text: `SELECT archive_key FROM ${SMART_TSDB_TABLES.archive} WHERE dm_operation_id IS NOT NULL AND sequence >= $1 AND sequence <= $1`, values: [sequence] })
      for (const row of archives.rows) {
        // DM archive keys are also the recipient message_ref (the reliable delete key).
        await session.query({ name: 'team_tsdb_archive_delete_recipients', text: `DELETE FROM ${SMART_TSDB_TABLES.recipients} WHERE message_ref = $1`, values: [row.archive_key] })
      }
      await session.query({ name: 'team_tsdb_archive_delete', text: `DELETE FROM ${SMART_TSDB_TABLES.archive} WHERE dm_operation_id IS NOT NULL AND sequence >= $1 AND sequence <= $1`, values: [sequence] })
    }
  }

  private async applyThread(session: SmartTsdbPgSession, entry: SmartTsdbThreadSnapshot): Promise<void> {
    const { channel, thread } = entry
    await session.query({ name: 'team_tsdb_channel_upsert', text: `INSERT INTO ${SMART_TSDB_TABLES.channels} (channel_ref, workspace_id, name, state) VALUES ($1, $2, $3, $4) ON CONFLICT (channel_ref) DO UPDATE SET workspace_id = EXCLUDED.workspace_id, name = EXCLUDED.name, state = EXCLUDED.state`, values: [channel.channelRef, channel.workspaceId, channel.name, channel.state] })
    await session.query({ name: 'team_tsdb_thread_upsert', text: `INSERT INTO ${SMART_TSDB_TABLES.threads} (thread_ref, workspace_id, channel_ref, task_ref, revision, task_json, claims_json, anchor_message_ref, anchor_mentions_json) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) ON CONFLICT (thread_ref) DO UPDATE SET workspace_id = EXCLUDED.workspace_id, channel_ref = EXCLUDED.channel_ref, task_ref = EXCLUDED.task_ref, revision = EXCLUDED.revision, task_json = EXCLUDED.task_json, claims_json = EXCLUDED.claims_json, anchor_message_ref = EXCLUDED.anchor_message_ref, anchor_mentions_json = EXCLUDED.anchor_mentions_json`, values: [thread.threadRef, entry.workspaceId, channel.channelRef, thread.taskRef ?? null, thread.revision, entry.task === undefined ? null : JSON.stringify(entry.task), JSON.stringify(entry.claims), entry.anchor.messageRef, JSON.stringify(entry.anchorMentions)] })
  }

  private async applyFact(session: SmartTsdbPgSession, fact: AgentTeamThreadFact): Promise<void> {
    const threadRef = fact.kind === 'message' ? fact.message.threadRef : fact.activity.threadRef
    const payload = JSON.stringify(fact)
    const key = smartTsdbFactKey(fact)
    // Workspace is resolved from the already-projected Thread, never guessed from a ref.
    const thread = await session.query({ name: 'team_tsdb_fact_workspace', text: `SELECT workspace_id FROM ${SMART_TSDB_TABLES.threads} WHERE thread_ref = $1`, values: [threadRef] })
    const resolvedWorkspace = thread.rows[0]?.workspace_id
    if (resolvedWorkspace === undefined) throw new Error(`smart-tsdb fact names an unprojected Thread '${threadRef}'`)
    await session.query({ name: 'team_tsdb_fact_upsert', text: `INSERT INTO ${SMART_TSDB_TABLES.facts} (fact_key, workspace_id, thread_ref, kind, sequence, occurred_at, payload_json) VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT (fact_key) DO UPDATE SET workspace_id = EXCLUDED.workspace_id, thread_ref = EXCLUDED.thread_ref, kind = EXCLUDED.kind, sequence = EXCLUDED.sequence, occurred_at = EXCLUDED.occurred_at, payload_json = EXCLUDED.payload_json`, values: [key, resolvedWorkspace, threadRef, fact.kind, fact.sequence, fact.occurredAt, payload] })
    if (fact.kind !== 'message') return
    const message = fact.message
    await session.query({ name: 'team_tsdb_message_upsert', text: `INSERT INTO ${SMART_TSDB_TABLES.messages} (message_ref, workspace_id, channel_ref, thread_ref, task_ref, sender, body, attachments_json, top_level, sequence, occurred_at, recalled_at, fact_sequence) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) ON CONFLICT (message_ref) DO UPDATE SET workspace_id = EXCLUDED.workspace_id, channel_ref = EXCLUDED.channel_ref, thread_ref = EXCLUDED.thread_ref, task_ref = EXCLUDED.task_ref, sender = EXCLUDED.sender, body = EXCLUDED.body, attachments_json = EXCLUDED.attachments_json, top_level = EXCLUDED.top_level, sequence = EXCLUDED.sequence, occurred_at = EXCLUDED.occurred_at, recalled_at = EXCLUDED.recalled_at, fact_sequence = EXCLUDED.fact_sequence`, values: smartTsdbMessageValues(resolvedWorkspace as Parameters<typeof smartTsdbMessageValues>[0], message, fact.sequence) })
    await session.query({ name: 'team_tsdb_recipient_replace', text: `DELETE FROM ${SMART_TSDB_TABLES.recipients} WHERE message_ref = $1`, values: [message.messageRef] })
    for (const memberId of fact.mentions) {
      await session.query({ name: 'team_tsdb_recipient_insert', text: `INSERT INTO ${SMART_TSDB_TABLES.recipients} (message_ref, member_id, sequence) VALUES ($1, $2, $3) ON CONFLICT (message_ref, member_id) DO UPDATE SET sequence = EXCLUDED.sequence`, values: [message.messageRef, memberId, message.sequence] })
    }
  }

  private async applyArchiveMessage(session: SmartTsdbPgSession, message: import('./smart-tsdb-read-model.ts').SmartTsdbArchiveMessage): Promise<void> {
    const key = message.messageRef ?? `dm:${message.dmOperationId}`
    const values = smartTsdbArchiveMessageValues(message)
    await session.query({ name: 'team_tsdb_archive_upsert', text: `INSERT INTO ${SMART_TSDB_TABLES.archive} (archive_key, sequence, occurred_at, occurred_at_ms, workspace_id, channel_ref, channel_name, thread_ref, thread_subject, task_ref, dm_operation_id, sender, body, via, search_text) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15) ON CONFLICT (archive_key) DO UPDATE SET sequence = EXCLUDED.sequence, occurred_at = EXCLUDED.occurred_at, occurred_at_ms = EXCLUDED.occurred_at_ms, workspace_id = EXCLUDED.workspace_id, channel_ref = EXCLUDED.channel_ref, channel_name = EXCLUDED.channel_name, thread_ref = EXCLUDED.thread_ref, thread_subject = EXCLUDED.thread_subject, task_ref = EXCLUDED.task_ref, dm_operation_id = EXCLUDED.dm_operation_id, sender = EXCLUDED.sender, body = EXCLUDED.body, via = EXCLUDED.via, search_text = EXCLUDED.search_text`, values: [...values, [message.body, message.threadSubject ?? '', message.senderName].join('\n').toLowerCase()] })
    await session.query({ name: 'team_tsdb_archive_recipient_replace', text: `DELETE FROM ${SMART_TSDB_TABLES.recipients} WHERE message_ref = $1 OR archive_key = $1`, values: [key] })
    for (const memberId of message.recipients) {
      await session.query({ name: 'team_tsdb_archive_recipient_insert', text: `INSERT INTO ${SMART_TSDB_TABLES.recipients} (message_ref, archive_key, member_id, sequence) VALUES ($1, $1, $2, $3) ON CONFLICT (message_ref, member_id) DO UPDATE SET sequence = EXCLUDED.sequence`, values: [key, memberId, message.sequence] })
    }
  }

  private readSucceeded(): void {
    this.lastSuccessAt = this.now().toISOString()
    this.lastError = undefined
    if (this.fallbackReason !== 'schema-mismatch') this.fallbackReason = undefined
  }

  private degrade(error: unknown): void {
    const reason = error instanceof SmartTsdbReadFailure ? error.reason : 'outage'
    if (this.fallbackReason === 'schema-mismatch' && reason !== 'schema-mismatch') return
    if (this.fallbackReason === 'outage' && reason === 'lag') return
    this.lastError = errorText(error)
    this.fallbackReason = reason
  }

  private async connect(): Promise<SmartTsdbPgSession> {
    return (await this.options.poolFactory(this.options.endpoint!).connect())
  }

  private serialize<T>(work: () => Promise<T>): Promise<T> {
    const result = this.tail.then(work, work)
    this.tail = result.then(() => undefined, () => undefined)
    return result
  }
}

function rowToMessage(row: import('./smart-tsdb-read-model.ts').SmartTsdbRow): AgentTeamMessage {
  return {
    messageRef: row.message_ref as AgentTeamMessage['messageRef'], channelRef: row.channel_ref as AgentTeamMessage['channelRef'],
    threadRef: row.thread_ref as AgentTeamMessage['threadRef'], ...(row.task_ref == null ? {} : { taskRef: row.task_ref as NonNullable<AgentTeamMessage['taskRef']> }),
    sender: row.sender as AgentTeamMessage['sender'], body: String(row.body),
    ...(row.attachments_json == null ? {} : { attachments: smartTsdbJson<AgentTeamMessage['attachments']>(row.attachments_json) }),
    topLevel: Boolean(row.top_level), sequence: smartTsdbNumber(row.sequence), occurredAt: instant(row.occurred_at),
    ...(row.recalled_at == null ? {} : { recalledAt: instant(row.recalled_at) }),
  }
}
