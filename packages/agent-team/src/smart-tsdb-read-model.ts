import type { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import type {
  AgentTeamActor,
  AgentTeamChannel,
  AgentTeamClaim,
  AgentTeamMemberId,
  AgentTeamMessage,
  AgentTeamMessageRef,
  AgentTeamTask,
  AgentTeamThread,
  AgentTeamThreadFact,
  AgentTeamThreadHistory,
  AgentTeamThreadHistoryRequest,
  AgentTeamThreadRef,
} from './types.ts'

/**
 * Optional, rebuildable discussion read model. Nothing in this module writes the
 * Team ledger. The source must supply already-normalized, replay-validated
 * snapshots; this adapter deliberately does not interpret Team operations.
 */
export const SMART_TSDB_SCHEMA_VERSION = 2 as const
export const SMART_TSDB_TABLES = {
  meta: 'agent_team_tsdb_meta',
  channels: 'agent_team_tsdb_channels',
  threads: 'agent_team_tsdb_threads',
  messages: 'agent_team_tsdb_messages',
  recipients: 'agent_team_tsdb_recipients',
  facts: 'agent_team_tsdb_facts',
  members: 'agent_team_tsdb_members',
  archive: 'agent_team_tsdb_archive',
} as const

export interface SmartTsdbThreadSnapshot {
  readonly workspaceId: WorkspaceId
  readonly channel: AgentTeamChannel
  readonly thread: AgentTeamThread
  readonly task?: AgentTeamTask
  readonly claims: readonly AgentTeamClaim[]
  readonly anchor: AgentTeamMessage
  readonly anchorMentions: readonly AgentTeamMemberId[]
}

export interface SmartTsdbArchiveMessage {
  readonly workspaceId: WorkspaceId
  readonly channelRef?: AgentTeamChannel['channelRef'] | undefined
  readonly channelName?: string | undefined
  readonly threadRef?: AgentTeamThreadRef | undefined
  readonly threadSubject?: string | undefined
  readonly taskRef?: AgentTeamTask['taskRef'] | undefined
  readonly messageRef?: AgentTeamMessageRef | undefined
  readonly dmOperationId?: string | undefined
  readonly sequence: number
  readonly occurredAt: string
  readonly sender: AgentTeamMemberId
  /** Current authoritative display name; pass the raw id when no roster name exists. */
  readonly senderName: string
  readonly recipients: readonly AgentTeamMemberId[]
  readonly body: string
  readonly via: 'thread' | 'dm'
}

/** Exactly one normalized ledger sequence, or a coalesced update through the source head. Empty effects still advance the watermark. */
export interface SmartTsdbOperationSnapshot {
  /** Replace every projected table in this transaction; used for a full authoritative rebuild. */
  readonly replace?: true
  readonly sequence: number
  /** Coalesce unobserved intermediate states; reads remain fenced until this sequence is committed. */
  readonly throughSequence?: number
  readonly threads?: readonly SmartTsdbThreadSnapshot[]
  readonly facts?: readonly AgentTeamThreadFact[]
  /** Removed Message facts (a deleted Human Message), including their recipient rows. */
  readonly removedMessageRefs?: readonly AgentTeamMessageRef[]
  /** Current public display facts for Members touched by this sequence. */
  readonly members?: readonly { readonly memberId: AgentTeamMemberId; readonly name: string }[]
  /** Current direct-message archive facts touched by this sequence. */
  readonly archiveMessages?: readonly SmartTsdbArchiveMessage[]
  readonly removedArchiveSequences?: readonly number[]
}

export type SmartTsdbLedgerSnapshot = Omit<SmartTsdbOperationSnapshot, 'sequence' | 'replace' | 'threads' | 'facts' | 'members' | 'archiveMessages'> & {
  readonly threads: readonly SmartTsdbThreadSnapshot[]
  readonly facts: readonly AgentTeamThreadFact[]
  readonly members: readonly { readonly memberId: AgentTeamMemberId; readonly name: string }[]
  readonly archiveMessages: readonly SmartTsdbArchiveMessage[]
}

export interface SmartTsdbSnapshotBatch {
  readonly snapshots: readonly SmartTsdbOperationSnapshot[]
  readonly latestSequence: number
}

export interface SmartTsdbThreadAuthorization {
  readonly workspaceId: WorkspaceId
  readonly threadRef: AgentTeamThreadRef
  readonly taskRef?: AgentTeamTask['taskRef']
}

/** Same paging and authorization inputs as the existing Human/Member Thread history. */
export type SmartTsdbMemberArchiveRequest = Omit<import('./types.ts').AgentTeamMessageCenterRequest, 'view'>

export interface SmartTsdbMemberMessageArchive {
  readonly messages: readonly SmartTsdbArchiveMessage[]
  readonly hasMore: boolean
  readonly cursor?: number
}

/**
 * Narrow authority seam. Authorization and fallback must delegate to the
 * existing ledger projection. Only normalized snapshots cross into smart-tsdb.
 */
export interface SmartTsdbReadModelSource {
  /** Stable identity of the authoritative ledger; a mismatch forces a full rebuild. */
  identity?(): string | Promise<string>
  currentSequence(): number | Promise<number>
  snapshots(afterSequence: number, limit: number): Promise<SmartTsdbSnapshotBatch> | SmartTsdbSnapshotBatch
  /** Confirm the durable watermark before a coalescing source advances its comparison baseline. */
  acknowledge?(throughSequence: number): void | Promise<void>
  authorizeThread(actor: AgentTeamActor, request: AgentTeamThreadHistoryRequest): Promise<SmartTsdbThreadAuthorization> | SmartTsdbThreadAuthorization
  authorizeArchive(actor: AgentTeamActor, request: SmartTsdbMemberArchiveRequest): Promise<{ readonly memberId: AgentTeamMemberId; readonly visibleChannelRefs: readonly AgentTeamChannel['channelRef'][] }> | { readonly memberId: AgentTeamMemberId; readonly visibleChannelRefs: readonly AgentTeamChannel['channelRef'][] }
  threadHistory(actor: AgentTeamActor, request: AgentTeamThreadHistoryRequest): Promise<AgentTeamThreadHistory> | AgentTeamThreadHistory
  memberArchive(actor: AgentTeamActor, request: SmartTsdbMemberArchiveRequest): Promise<SmartTsdbMemberMessageArchive> | SmartTsdbMemberMessageArchive
}

export interface SmartTsdbRow {
  readonly [column: string]: unknown
}

/** node-postgres-compatible extended-protocol query, including named prepared statements. */
export interface SmartTsdbPreparedQuery {
  readonly name: string
  readonly text: string
  readonly values?: readonly unknown[]
}

export interface SmartTsdbQueryResult {
  readonly rows: readonly SmartTsdbRow[]
  readonly rowCount?: number | null
}

export interface SmartTsdbPgSession {
  query(query: SmartTsdbPreparedQuery): Promise<SmartTsdbQueryResult>
  release(error?: Error | boolean): void | Promise<void>
}

export interface SmartTsdbPgPool {
  connect(): Promise<SmartTsdbPgSession>
}

export const SMART_TSDB_SCHEMA_SQL = [
  `CREATE TABLE IF NOT EXISTS ${SMART_TSDB_TABLES.meta} (
    singleton STRING PRIMARY KEY,
    schema_version INTEGER NOT NULL,
    applied_sequence BIGINT NOT NULL,
    ledger_id STRING
  ) ENGINE = COLUMN TYPE = REGULAR`,
  `CREATE TABLE IF NOT EXISTS ${SMART_TSDB_TABLES.channels} (
    channel_ref STRING PRIMARY KEY,
    workspace_id STRING NOT NULL,
    name STRING NOT NULL,
    state STRING NOT NULL
  ) ENGINE = COLUMN TYPE = REGULAR`,
  `CREATE TABLE IF NOT EXISTS ${SMART_TSDB_TABLES.threads} (
    thread_ref STRING PRIMARY KEY,
    workspace_id STRING NOT NULL,
    channel_ref STRING NOT NULL,
    task_ref STRING,
    revision BIGINT NOT NULL,
    task_json STRING,
    claims_json STRING NOT NULL,
    anchor_message_ref STRING NOT NULL,
    anchor_mentions_json STRING NOT NULL
  ) ENGINE = COLUMN TYPE = REGULAR`,
  `CREATE TABLE IF NOT EXISTS ${SMART_TSDB_TABLES.messages} (
    message_ref STRING PRIMARY KEY,
    workspace_id STRING NOT NULL,
    channel_ref STRING NOT NULL,
    thread_ref STRING NOT NULL,
    task_ref STRING,
    sender STRING NOT NULL,
    body STRING NOT NULL,
    attachments_json STRING,
    top_level BOOLEAN NOT NULL,
    sequence BIGINT NOT NULL,
    occurred_at STRING NOT NULL,
    recalled_at STRING,
    fact_sequence BIGINT NOT NULL
  ) ENGINE = COLUMN TYPE = REGULAR`,
  `CREATE TABLE IF NOT EXISTS ${SMART_TSDB_TABLES.recipients} (
    message_ref STRING NOT NULL,
    archive_key STRING,
    member_id STRING NOT NULL,
    sequence BIGINT NOT NULL,
    PRIMARY KEY (message_ref, member_id)
  ) ENGINE = COLUMN TYPE = REGULAR`,
  `CREATE TABLE IF NOT EXISTS ${SMART_TSDB_TABLES.facts} (
    fact_key STRING PRIMARY KEY,
    workspace_id STRING NOT NULL,
    thread_ref STRING NOT NULL,
    kind STRING NOT NULL,
    sequence BIGINT NOT NULL,
    occurred_at STRING NOT NULL,
    payload_json STRING NOT NULL
  ) ENGINE = COLUMN TYPE = REGULAR`,
  `CREATE TABLE IF NOT EXISTS ${SMART_TSDB_TABLES.members} (
    member_id STRING PRIMARY KEY,
    name STRING NOT NULL
  ) ENGINE = COLUMN TYPE = REGULAR`,
  `CREATE TABLE IF NOT EXISTS ${SMART_TSDB_TABLES.archive} (
    archive_key STRING PRIMARY KEY,
    sequence BIGINT NOT NULL,
    occurred_at STRING NOT NULL,
    occurred_at_ms BIGINT NOT NULL,
    workspace_id STRING NOT NULL,
    channel_ref STRING,
    channel_name STRING,
    thread_ref STRING,
    thread_subject STRING,
    task_ref STRING,
    dm_operation_id STRING,
    sender STRING NOT NULL,
    body STRING NOT NULL,
    via STRING NOT NULL,
    search_text STRING NOT NULL
  ) ENGINE = COLUMN TYPE = REGULAR`,
] as const

/** smart-tsdb Regular tables have physical single-column indexes only. */
export const SMART_TSDB_INDEX_SQL = [
  `CREATE INDEX IF NOT EXISTS idx_team_tsdb_channels_workspace ON ${SMART_TSDB_TABLES.channels} (workspace_id)`,
  `CREATE INDEX IF NOT EXISTS idx_team_tsdb_threads_workspace ON ${SMART_TSDB_TABLES.threads} (workspace_id)`,
  `CREATE INDEX IF NOT EXISTS idx_team_tsdb_threads_channel ON ${SMART_TSDB_TABLES.threads} (channel_ref)`,
  `CREATE INDEX IF NOT EXISTS idx_team_tsdb_messages_workspace ON ${SMART_TSDB_TABLES.messages} (workspace_id)`,
  `CREATE INDEX IF NOT EXISTS idx_team_tsdb_messages_thread ON ${SMART_TSDB_TABLES.messages} (thread_ref)`,
  `CREATE INDEX IF NOT EXISTS idx_team_tsdb_messages_sender ON ${SMART_TSDB_TABLES.messages} (sender)`,
  `CREATE INDEX IF NOT EXISTS idx_team_tsdb_messages_sequence ON ${SMART_TSDB_TABLES.messages} (sequence)`,
  `CREATE INDEX IF NOT EXISTS idx_team_tsdb_recipients_member ON ${SMART_TSDB_TABLES.recipients} (member_id)`,
  `CREATE INDEX IF NOT EXISTS idx_team_tsdb_recipients_sequence ON ${SMART_TSDB_TABLES.recipients} (sequence)`,
  `CREATE INDEX IF NOT EXISTS idx_team_tsdb_facts_thread ON ${SMART_TSDB_TABLES.facts} (thread_ref)`,
  `CREATE INDEX IF NOT EXISTS idx_team_tsdb_facts_sequence ON ${SMART_TSDB_TABLES.facts} (sequence)`,
  `CREATE INDEX IF NOT EXISTS idx_team_tsdb_facts_workspace ON ${SMART_TSDB_TABLES.facts} (workspace_id)`,
  `CREATE INDEX IF NOT EXISTS idx_team_tsdb_archive_workspace ON ${SMART_TSDB_TABLES.archive} (workspace_id)`,
  `CREATE INDEX IF NOT EXISTS idx_team_tsdb_archive_sender ON ${SMART_TSDB_TABLES.archive} (sender)`,
  `CREATE INDEX IF NOT EXISTS idx_team_tsdb_archive_channel ON ${SMART_TSDB_TABLES.archive} (channel_ref)`,
  `CREATE INDEX IF NOT EXISTS idx_team_tsdb_archive_sequence ON ${SMART_TSDB_TABLES.archive} (sequence)`,
] as const

export const SMART_TSDB_EXPECTED_COLUMNS = Object.fromEntries(Object.entries(SMART_TSDB_TABLES).map(([, table]) => [table, {
  [SMART_TSDB_TABLES.meta]: ['singleton', 'schema_version', 'applied_sequence', 'ledger_id'],
  [SMART_TSDB_TABLES.channels]: ['channel_ref', 'workspace_id', 'name', 'state'],
  [SMART_TSDB_TABLES.threads]: ['thread_ref', 'workspace_id', 'channel_ref', 'task_ref', 'revision', 'task_json', 'claims_json', 'anchor_message_ref', 'anchor_mentions_json'],
  [SMART_TSDB_TABLES.messages]: ['message_ref', 'workspace_id', 'channel_ref', 'thread_ref', 'task_ref', 'sender', 'body', 'attachments_json', 'top_level', 'sequence', 'occurred_at', 'recalled_at', 'fact_sequence'],
  [SMART_TSDB_TABLES.recipients]: ['message_ref', 'archive_key', 'member_id', 'sequence'],
  [SMART_TSDB_TABLES.facts]: ['fact_key', 'workspace_id', 'thread_ref', 'kind', 'sequence', 'occurred_at', 'payload_json'],
  [SMART_TSDB_TABLES.members]: ['member_id', 'name'],
  [SMART_TSDB_TABLES.archive]: ['archive_key', 'sequence', 'occurred_at', 'occurred_at_ms', 'workspace_id', 'channel_ref', 'channel_name', 'thread_ref', 'thread_subject', 'task_ref', 'dm_operation_id', 'sender', 'body', 'via', 'search_text'],
}[table] ?? []]))

export function smartTsdbFactKey(fact: AgentTeamThreadFact): string {
  return `${fact.kind === 'message' ? fact.message.threadRef : fact.activity.threadRef}:${fact.kind}:${fact.sequence}`
}

export function smartTsdbMessageValues(workspaceId: WorkspaceId, message: AgentTeamMessage, factSequence: number): readonly unknown[] {
  return [message.messageRef, workspaceId, message.channelRef, message.threadRef, message.taskRef ?? null, message.sender,
    message.body, message.attachments === undefined ? null : JSON.stringify(message.attachments), message.topLevel, message.sequence, message.occurredAt,
    message.recalledAt ?? null, factSequence]
}

export function smartTsdbArchiveMessageValues(message: SmartTsdbArchiveMessage): readonly unknown[] {
  const instant = Date.parse(message.occurredAt)
  if (Number.isNaN(instant)) throw new Error('smart-tsdb archive message occurredAt must be an ISO instant')
  return [message.messageRef ?? `dm:${message.dmOperationId}`, message.sequence, message.occurredAt, instant, message.workspaceId,
    message.channelRef ?? null, message.channelName ?? null, message.threadRef ?? null, message.threadSubject ?? null,
    message.taskRef ?? null, message.dmOperationId ?? null, message.sender, message.body, message.via]
}

export function smartTsdbJson<T>(value: unknown): T {
  return JSON.parse(String(value)) as T
}

export function smartTsdbNumber(value: unknown): number {
  const number = typeof value === 'bigint' ? Number(value) : Number(value)
  if (!Number.isSafeInteger(number)) throw new Error('smart-tsdb returned an unsafe sequence integer')
  return number
}
