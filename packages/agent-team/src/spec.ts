import { z } from 'zod'
import type { ReasoningEffortId } from '@deepseek-ai/dsh-llm'
import type { AgentTeamMemberCapabilities, AgentTeamMemberModelSchedule, AgentTeamMemberStopSchedule, AgentTeamMemberStopWindow, AgentTeamModelScheduleWindow, AgentTeamModelSelection, AgentTeamScheduleRecurrence } from './types.ts'
import { isValidCalendarDateText, isValidYearlyDay } from './schedule-recurrence.ts'
import { agentTeamTopicBodySchema, agentTeamTopicDescriptionSchema, agentTeamTopicNameSchema } from './topics.ts'
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'
import type { SessionId, SessionSeq } from '@deepseek-ai/dsh-session'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import type {
  AgentTeamActivityRef,
  AgentTeamAttachmentId,
  AgentTeamChannelRef,
  AgentTeamClaimRef,
  AgentTeamContextCheckpointRef,
  AgentTeamDecisionModelProfileId,
  AgentTeamInterruptRef,
  AgentTeamMemberId,
  AgentTeamMemberWatchRef,
  AgentTeamMessageRef,
  AgentTeamOperation,
  AgentTeamQueueEntryRef,
  AgentTeamOperationId,
  AgentTeamRequestId,
  AgentTeamTaskRef,
  AgentTeamThreadRef,
} from './types.ts'

const operationIdSchema = z.string().regex(/^operation:[^:]+$/).transform(value => value as AgentTeamOperationId)
const requestIdSchema = z.string().min(1).transform(value => value as AgentTeamRequestId)
const memberIdSchema = z.string().regex(/^member:[^:]+$/).transform(value => value as AgentTeamMemberId)
const workspaceIdSchema = z.string().min(1).transform(value => value as WorkspaceId)
const sessionIdSchema = z.string().min(1).transform(value => value as SessionId)
const sessionSeqSchema = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).transform(value => value as SessionSeq)
const contextCheckpointRefSchema = z.string().regex(/^(context-checkpoint-[0-9a-f]{64}|team-boundary-[0-9a-f]{64})$/).transform(value => value as AgentTeamContextCheckpointRef)
const channelRefSchema = z.string().regex(/^channel:[^:]+$/).transform(value => value as AgentTeamChannelRef)
const messageRefSchema = z.string().regex(/^message:[^:]+$/).transform(value => value as AgentTeamMessageRef)
const taskRefSchema = z.string().regex(/^task:[^:]+$/).transform(value => value as AgentTeamTaskRef)
const threadRefSchema = z.string().regex(/^thread:[^:]+$/).transform(value => value as AgentTeamThreadRef)
const claimRefSchema = z.string().regex(/^claim:[^:]+$/).transform(value => value as AgentTeamClaimRef)
const queueEntryRefSchema = z.string().regex(/^entry:[^:]+$/).transform(value => value as AgentTeamQueueEntryRef)
const interruptRefSchema = z.string().regex(/^interrupt:[^:]+$/).transform(value => value as AgentTeamInterruptRef)
const activityRefSchema = z.string().regex(/^activity:[^:]+$/).transform(value => value as AgentTeamActivityRef)
const memberWatchRefSchema = z.string().regex(/^watch:[^:]+$/).transform(value => value as AgentTeamMemberWatchRef)
const attachmentIdSchema = z.string().min(1).transform(value => value as AgentTeamAttachmentId)
const decisionModelProfileIdSchema = z.string().regex(/^decision-model:[^:]+$/).transform(value => value as AgentTeamDecisionModelProfileId)

/**
 * Floor for one Member's durable context-window override. Small windows
 * cannot hold a Team turn's fixed prompt assembly, so the override stops
 * here instead of producing a budget the pressure policy would immediately
 * fail closed on.
 */
export const MEMBER_CONTEXT_WINDOW_FLOOR = 8192
/** Ordered backup routes one Member may pin at most. */
export const MEMBER_MODEL_FALLBACK_MAX = 4
/** Daily time windows one Member's model schedule may carry at most. */
export const MEMBER_MODEL_SCHEDULE_WINDOW_MAX = 6
/** Daily time windows one Member's stop schedule may carry at most. */
export const MEMBER_STOP_SCHEDULE_WINDOW_MAX = 6
/**
 * Half-open wall-clock time in the Team coordination zone (UTC+8): a
 * schedule window stamps `HH:MM` on a 24-hour day with no date component.
 * Exported because the ledger commit rule measures windows with the same
 * pattern the replay schema accepts.
 */
export const MODEL_SCHEDULE_TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/

const actorSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('human'), memberId: memberIdSchema, handle: z.string().min(1) }).strict(),
  z.object({ kind: z.literal('assistant'), memberId: memberIdSchema, handle: z.string().min(1) }).strict(),
  z.object({ kind: z.literal('member'), memberId: memberIdSchema, handle: z.string().min(1) }).strict(),
])

const operationBase = {
  sequence: z.number().int().positive(),
  operationId: operationIdSchema,
  requestId: requestIdSchema,
  occurredAt: z.string().datetime(),
  actor: actorSchema,
}

const modelSelectionSchema = z.object({
  provider: z.string().min(1),
  model: z.string().min(1),
  reasoningEffort: z.string().min(1).transform(value => value as ReasoningEffortId).optional(),
}).strict().transform(({ provider, model, reasoningEffort }): AgentTeamModelSelection => ({
  provider,
  model,
  ...(reasoningEffort === undefined ? {} : { reasoningEffort }),
}))

// One window's recurrence: shape rules only, mirroring the commit gate —
// parameters must be integers in their declared ranges and dates must be
// real calendar shapes (the yearly February cap allows 29; a concrete
// anchor date must exist in its own year). What a shape MEANS on a day it
// does not produce — a short month's 31st, a non-leap 02-29 — is silence,
// not an error, and never checked here.
const scheduleRecurrenceSchema: z.ZodType<AgentTeamScheduleRecurrence> = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('daily') }).strict(),
  z.object({ kind: z.literal('workdays') }).strict(),
  z.object({
    kind: z.literal('everyDays'),
    intervalDays: z.number().int().min(1).max(366),
    anchorDate: z.string().refine(isValidCalendarDateText),
  }).strict(),
  z.object({ kind: z.literal('weekly'), weekdays: z.array(z.literal([1, 2, 3, 4, 5, 6, 7])).min(1) }).strict(),
  z.object({ kind: z.literal('monthly'), dayOfMonth: z.number().int().min(1).max(31) }).strict(),
  z.object({
    kind: z.literal('yearly'),
    month: z.number().int().min(1).max(12),
    day: z.number().int().min(1).max(31),
  }).strict().refine(({ month, day }) => isValidYearlyDay(month, day)),
])

// One time window of a Member's model schedule. Shape rules only —
// start/end ordering is deliberately NOT checked: a window whose end is at
// or before its start wraps past midnight (the equal case is rejected by the
// ledger commit, not the replay schema, so ledgers stay readable). The
// route inside rides the same pure-intent rule as `model`: provider/model
// strings are not validated against the live catalog at replay — a catalog
// change must never make an old ledger unreplayable. Recurrence is optional:
// ledgers written before it existed omit it and keep the every-day meaning.
const modelScheduleWindowSchema = z.object({
  start: z.string().regex(MODEL_SCHEDULE_TIME_PATTERN),
  end: z.string().regex(MODEL_SCHEDULE_TIME_PATTERN),
  selection: modelSelectionSchema,
  recurrence: scheduleRecurrenceSchema.optional(),
}).strict().transform(({ start, end, selection, recurrence }): AgentTeamModelScheduleWindow => ({
  start, end, selection,
  ...(recurrence === undefined ? {} : { recurrence }),
}))

const memberModelScheduleSchema = z.object({
  enabled: z.boolean(),
  windows: z.array(modelScheduleWindowSchema).max(MEMBER_MODEL_SCHEDULE_WINDOW_MAX),
}).strict().transform(({ enabled, windows }): AgentTeamMemberModelSchedule => ({ enabled, windows }))

// One stop-run window of a Member: the same window shape and recurrence as
// the model schedule's, with no route to carry. The enclosing field below is
// part of the durable contract — a replay shape that omits it would drop
// every record that carries a stop schedule at the next domain open.
const stopScheduleWindowSchema = z.object({
  start: z.string().regex(MODEL_SCHEDULE_TIME_PATTERN),
  end: z.string().regex(MODEL_SCHEDULE_TIME_PATTERN),
  recurrence: scheduleRecurrenceSchema.optional(),
}).strict().transform(({ start, end, recurrence }): AgentTeamMemberStopWindow => ({
  start, end,
  ...(recurrence === undefined ? {} : { recurrence }),
}))

const memberStopScheduleSchema = z.object({
  enabled: z.boolean(),
  windows: z.array(stopScheduleWindowSchema).max(MEMBER_STOP_SCHEDULE_WINDOW_MAX),
}).strict().transform(({ enabled, windows }): AgentTeamMemberStopSchedule => ({ enabled, windows }))

// Pure intent: allow-list entries are plain strings. They are never
// validated against a known-name set here — committing must survive Harness
// upgrades that rename or remove tools, so divergence is derived at
// activation instead (see AgentTeamCapabilityWarning).
const memberCapabilitiesSchema = z.object({
  // Deliberate interface reservation, no UI writes it today: Runtime Revision
  // manifests depend on this seam — do not remove during cleanup.
  tools: z.object({ allow: z.array(z.string().min(1)) }).strict().transform(omitUndefined).optional(),
  skills: z.object({ allow: z.array(z.string().min(1)) }).strict().transform(omitUndefined).optional(),
}).strict().transform(({ tools, skills }): AgentTeamMemberCapabilities => ({
  ...(tools === undefined ? {} : { tools }),
  ...(skills === undefined ? {} : { skills }),
}))

// Pure intent like capabilities: section names are plain strings, and the
// custom prompt's size is the prompt-profile work's rule, not the replay
// validator's — this layer round-trips the shape only.
const memberPromptProfileSchema = z.object({
  droppedSections: z.array(z.string().min(1)).optional(),
  customPrompt: z.string().optional(),
  autoPrune: z.boolean().optional(),
  autoExecutePrune: z.boolean().optional(),
}).strict().transform(omitUndefined)

const memberSchema = z.object({
  memberId: memberIdSchema,
  sessionId: sessionIdSchema,
  // Ledgers written before supervised succession existed omit the field; it
  // names the Member a replacement succeeded and is absent on originals.
  predecessorMemberId: memberIdSchema.optional(),
  workspaceId: workspaceIdSchema,
  handle: z.string().min(1),
  description: z.string(),
  presetId: z.string().min(1),
  // Ledgers written before per-Member model selection existed omit the field.
  model: modelSelectionSchema.optional(),
  // Ledgers written before route failover existed omit the field.
  modelFallbacks: z.array(modelSelectionSchema).max(MEMBER_MODEL_FALLBACK_MAX).optional(),
  // Ledgers written before the per-Member compression model existed omit the
  // field; absent reads as "summarize with the Member's own route".
  compressionModel: modelSelectionSchema.optional(),
  // Ledgers written before the per-Member decision model existed omit the
  // field; absent reads as "the Member names no Decision-model configuration:
  // team_decide falls back to the deployment-wide default, and the
  // token-error diagnosis falls through to the compression model".
  decisionModel: decisionModelProfileIdSchema.optional(),
  // Ledgers written before the time-interval schedule existed omit the field.
  modelSchedule: memberModelScheduleSchema.optional(),
  // Durable stop-run intent on the same window shape (with or without a
  // recurrence). The replay shape once omitted this field, so a restart
  // dropped every record that carried it — it is part of the durable
  // contract now, and its absence on old ledgers stays legal.
  stopSchedule: memberStopScheduleSchema.optional(),
  // Host-applied schedule route; written only by team/member-model-scheduled.
  scheduledModel: modelSelectionSchema.optional(),
  // Ledgers written before member capabilities existed omit the field.
  capabilities: memberCapabilitiesSchema.optional(),
  // Ledgers written before the leader designation existed omit the field.
  leader: z.boolean().optional(),
  // Ledgers written before the external-agent gateway existed omit the field.
  external: z.boolean().optional(),
  // Ledgers written before the prompt profile existed omit the field.
  prompt: memberPromptProfileSchema.optional(),
  // Ledgers written before the task-start policy existed omit the field.
  contextStartPolicy: z.union([z.literal('continue'), z.literal('fresh')]).optional(),
  contextWindow: z.number().int().min(MEMBER_CONTEXT_WINDOW_FLOOR).optional(),
  // Ledgers written before the capability rating existed omit the field.
  capabilityScore: z.number().int().min(1).max(10).optional(),
  // Ledgers written before the assessment switch existed omit the field.
  autoCapabilityAssessment: z.boolean().optional(),
  // Ledgers written before the declared work status existed omit the field.
  workStatus: z.union([z.literal('working'), z.literal('busy'), z.literal('idle'), z.literal('waiting'), z.literal('free')]).optional(),
  // The pending free request; written by team/member-free-requested and
  // cleared by team/member-free-decided. Ledgers written before the request
  // existed omit the field.
  freeRequest: z.object({ requestedAt: z.string().datetime() }).strict().optional(),
  stopState: z.object({
    mode: z.enum(['graceful', 'immediate']),
    phase: z.enum(['stopping', 'stopped']),
    requestedBy: z.enum(['human', 'schedule']),
    requestedAt: z.string().datetime(),
  }).strict().optional(),
  privateMemoryPath: z.string().min(1),
  state: z.union([z.literal('enabled'), z.literal('suspended'), z.literal('inactive'), z.literal('archived')]),
}).strict()

const channelSchema = z.object({
  channelRef: channelRefSchema,
  workspaceId: workspaceIdSchema,
  name: z.string().min(1),
  description: z.string(),
  createdAtSequence: z.number().int().positive(),
  // Ledgers written before Channel archival existed omit the field.
  state: z.enum(['active', 'archived']).default('active'),
}).strict()

// Ledgers written before message occurredAt or attachments existed store bare
// messages; the union schema below stamps occurredAt on load and leaves absent
// attachment metadata undefined, so old ledgers replay unchanged.
const attachmentSchema = z.object({
  attachmentId: attachmentIdSchema,
  name: z.string().min(1),
  byteSize: z.number().int().nonnegative(),
  mediaType: z.string().min(1),
}).strict()
function omitUndefined<T extends Record<string, unknown>>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined)) as T
}

const messageSchema = z.object({
  messageRef: messageRefSchema,
  channelRef: channelRefSchema,
  threadRef: threadRefSchema,
  taskRef: taskRefSchema.optional(),
  sender: memberIdSchema,
  body: z.string().min(1),
  attachments: z.array(attachmentSchema).optional(),
  topLevel: z.boolean(),
  sequence: z.number().int().positive(),
  occurredAt: z.string().datetime().optional(),
  recalledAt: z.string().datetime().optional(),
}).strict().transform(omitUndefined)

type StoredMessage = z.output<typeof messageSchema>

/** Stamp one bare stored message with the wrapping operation's occurrence instant; complete messages pass through unchanged. */
function stampMessage(occurredAt: string, message: StoredMessage): Omit<StoredMessage, 'occurredAt'> & { occurredAt: string } {
  const { occurredAt: stored } = message
  return stored === undefined ? { ...message, occurredAt } : { ...message, occurredAt: stored }
}

/** Stamp every bare stored message that carries its instant inside the same operation; Thread reads resolve cross-operation instants in the ledger. */
function stampOperationMessages(operation: z.output<typeof storedAgentTeamOperationSchema>): AgentTeamOperation {
  if (operation.kind === 'team/message-sent') {
    return { ...operation, data: { ...operation.data, message: stampMessage(operation.occurredAt, operation.data.message) } } as AgentTeamOperation
  }
  if (operation.kind === 'team/thread-replied') {
    return { ...operation, data: { ...operation.data, message: stampMessage(operation.occurredAt, operation.data.message) } } as AgentTeamOperation
  }
  return operation as AgentTeamOperation
}

const taskSchema = z.object({
  taskRef: taskRefSchema,
  channelRef: channelRefSchema,
  threadRef: threadRefSchema,
  status: z.union([z.literal('todo'), z.literal('in_progress'), z.literal('in_review'), z.literal('done'), z.literal('closed')]),
  resolution: z.union([z.literal('open'), z.literal('accepted'), z.literal('closed')]),
  // Ledgers written before Agent-split sub-tasks existed omit the field.
  parentTaskRef: taskRefSchema.optional(),
}).strict().transform(omitUndefined)

const threadSchema = z.object({
  threadRef: threadRefSchema,
  taskRef: taskRefSchema.optional(),
  revision: z.number().int().positive(),
}).strict().transform(omitUndefined)

const attentionSchema = z.object({
  memberId: memberIdSchema,
  threadRef: threadRefSchema,
  startSequence: z.number().int().positive(),
  readThroughSequence: z.number().int().nonnegative(),
}).strict()

const attentionKeySchema = z.object({
  memberId: memberIdSchema,
  threadRef: threadRefSchema,
}).strict()

const directMarkerSchema = z.object({
  memberId: memberIdSchema,
  threadRef: threadRefSchema,
  messageRef: messageRefSchema,
  sequence: z.number().int().positive(),
}).strict()

const activityMarkerSchema = z.object({
  memberId: memberIdSchema,
  threadRef: threadRefSchema,
  activityRef: activityRefSchema,
  sequence: z.number().int().positive(),
}).strict()

const inboxDeltaSchema = z.object({
  attention: z.object({
    set: z.array(attentionSchema),
    removed: z.array(attentionKeySchema),
  }).strict(),
  directMarkers: z.object({
    added: z.array(directMarkerSchema),
    removed: z.array(directMarkerSchema),
  }).strict(),
  activityMarkers: z.object({
    added: z.array(activityMarkerSchema),
    removed: z.array(activityMarkerSchema),
  }).strict(),
}).strict()

const claimSchema = z.object({
  claimRef: claimRefSchema,
  taskRef: taskRefSchema,
  threadRef: threadRefSchema,
  owner: memberIdSchema,
  direction: z.string().min(1),
  normalizedDirection: z.string().min(1),
  state: z.union([z.literal('active'), z.literal('done'), z.literal('released')]),
}).strict()

/**
 * Shape-only queue entry: the note bound is a commit rule (the ledger rejects
 * an oversized note before it is written), not a replay rule.
 */
const queueEntrySchema = z.object({
  entryRef: queueEntryRefSchema,
  taskRef: taskRefSchema,
  note: z.string().min(1).optional(),
  addedBy: memberIdSchema,
  addedAt: z.string().datetime(),
}).strict().transform(omitUndefined)

const activityBase = {
  activityRef: activityRefSchema,
  taskRef: taskRefSchema,
  threadRef: threadRefSchema,
  actor: memberIdSchema,
  sequence: z.number().int().positive(),
}

const claimActivitySchema = z.object({
  ...activityBase,
  kind: z.union([z.literal('claim'), z.literal('done'), z.literal('release')]),
  claimRef: claimRefSchema,
}).strict()

const taskActivitySchema = z.object({
  ...activityBase,
  kind: z.union([z.literal('promote'), z.literal('accept'), z.literal('close'), z.literal('reopen')]),
  releasedClaimRefs: z.array(claimRefSchema).min(1).optional(),
  completedClaimRefs: z.array(claimRefSchema).min(1).optional(),
  acceptedClaimRefs: z.array(claimRefSchema).optional(),
}).strict()

const claimsReleasedActivitySchema = z.object({
  ...activityBase,
  kind: z.literal('claims_released'),
  claimRefs: z.array(claimRefSchema).min(1),
}).strict()

const activitySchema = z.discriminatedUnion('kind', [claimActivitySchema, taskActivitySchema, claimsReleasedActivitySchema])

const threadFactSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('message'), sequence: z.number().int().positive(), message: messageSchema,
    mentions: z.array(memberIdSchema), occurredAt: z.string().datetime().optional() }).strict(),
  z.object({ kind: z.literal('activity'), sequence: z.number().int().positive(), activity: activitySchema,
    occurredAt: z.string().datetime().optional() }).strict(),
])

const readFactSchema = z.object({
  fact: threadFactSchema,
  unread: z.boolean(),
  direct: z.boolean(),
}).strict()

const claimOperation = (kind: 'team/claim-created' | 'team/claim-done' | 'team/claim-released') => z.object({
  ...operationBase,
  previousOperationId: operationIdSchema.nullable(),
  kind: z.literal(kind),
  data: z.object({
    workspaceId: workspaceIdSchema,
    baseRevision: z.number().int().positive(),
    activity: claimActivitySchema,
    claim: claimSchema,
    task: taskSchema,
    thread: threadSchema,
    inbox: inboxDeltaSchema,
  }).strict(),
}).strict()

/**
 * The five departure-fact collections a releasing operation persists. All four
 * release kinds carry this snapshot under their own `kind` literal and their own
 * identifying fields; the durable half that must stay identical lives here once,
 * so a new release kind cannot silently drop or invent a field.
 */
const releaseSnapshotFields = {
  claims: z.array(claimSchema),
  activities: z.array(claimsReleasedActivitySchema),
  tasks: z.array(taskSchema),
  threads: z.array(threadSchema),
  inbox: inboxDeltaSchema,
}

/** The receipt form every new read writes: the progress it made and the Inbox delta it consumed. */
const threadReadReceiptDataSchema = z.object({
  workspaceId: workspaceIdSchema,
  memberId: memberIdSchema,
  threadRef: threadRefSchema,
  taskRef: taskRefSchema.optional(),
  readThroughSequence: z.number().int().nonnegative(),
  inbox: inboxDeltaSchema,
}).strict().transform(omitUndefined)

/**
 * The pre-receipt Thread-read snapshot. Still accepted so a ledger written
 * before the receipt form keeps opening; both shapes are strict, so a stored
 * record parses as exactly one of them.
 */
const threadReadSnapshotDataSchema = z.object({
  workspaceId: workspaceIdSchema,
  memberId: memberIdSchema,
  task: taskSchema.optional(),
  thread: threadSchema,
  claims: z.array(claimSchema),
  anchor: messageSchema,
  anchorMentions: z.array(memberIdSchema),
  facts: z.array(readFactSchema),
  readThroughSequence: z.number().int().nonnegative(),
  remainingUnreadCount: z.number().int().nonnegative(),
  earlierFactCount: z.number().int().nonnegative().optional(),
  attention: attentionSchema.optional(),
  inbox: inboxDeltaSchema,
}).strict().transform(omitUndefined)

/** One departed-name call with the live Member that received it instead. */
const mentionRedirectSchema = z.object({
  memberId: memberIdSchema,
  handle: z.string().min(1),
  deliveredToMemberId: memberIdSchema,
  deliveredToHandle: z.string().min(1),
}).strict()

/** Closed Agent Team operation union before occurrence stamping. */
const storedAgentTeamOperationSchema = z.discriminatedUnion('kind', [
  z.object({
    ...operationBase,
    previousOperationId: z.null(),
    kind: z.literal('team/initialized'),
    data: z.object({ humanMemberId: memberIdSchema }).strict(),
  }).strict(),
  z.object({
    ...operationBase,
    previousOperationId: operationIdSchema.nullable(),
    kind: z.literal('team/channel-created'),
    data: z.object({
      workspaceId: workspaceIdSchema,
      channel: channelSchema,
      memberIds: z.array(memberIdSchema),
    }).strict(),
  }).strict(),
  z.object({
    ...operationBase,
    previousOperationId: operationIdSchema.nullable(),
    kind: z.literal('team/member-added'),
    data: z.object({ member: memberSchema, channelRefs: z.array(channelRefSchema) }).strict(),
  }).strict(),
  z.object({
    ...operationBase,
    previousOperationId: operationIdSchema.nullable(),
    kind: z.literal('team/member-suspended'),
    data: z.object({ member: memberSchema }).strict(),
  }).strict(),
  z.object({
    ...operationBase,
    previousOperationId: operationIdSchema.nullable(),
    kind: z.literal('team/member-stop-changed'),
    data: z.object({ member: memberSchema, ...releaseSnapshotFields }).strict(),
  }).strict(),
  z.object({
    ...operationBase,
    previousOperationId: operationIdSchema.nullable(),
    kind: z.literal('team/member-resumed'),
    data: z.object({ member: memberSchema }).strict(),
  }).strict(),
  z.object({
    ...operationBase,
    previousOperationId: operationIdSchema.nullable(),
    kind: z.literal('team/member-archived'),
    data: z.object({
      member: memberSchema,
      ...releaseSnapshotFields,
    }).strict(),
  }).strict(),
  z.object({
    ...operationBase,
    previousOperationId: operationIdSchema.nullable(),
    kind: z.literal('team/member-session-restarted'),
    data: z.object({ member: memberSchema }).strict(),
  }).strict(),
  z.object({
    ...operationBase,
    previousOperationId: operationIdSchema.nullable(),
    kind: z.literal('team/member-context-cleared'),
    data: z.object({ member: memberSchema }).strict(),
  }).strict(),
  z.object({
    ...operationBase,
    previousOperationId: operationIdSchema.nullable(),
    kind: z.literal('team/member-session-renewed'),
    data: z.object({ member: memberSchema, previousSessionId: sessionIdSchema }).strict(),
  }).strict(),
  z.object({
    ...operationBase,
    previousOperationId: operationIdSchema.nullable(),
    kind: z.literal('team/member-session-rolled-over'),
    data: z.object({
      member: memberSchema,
      previousSessionId: sessionIdSchema,
      newSessionId: sessionIdSchema,
      sourceSessionId: sessionIdSchema.optional(),
      sourceThroughSeq: sessionSeqSchema.optional(),
      handoffEventSeq: sessionSeqSchema,
      checkpointRef: contextCheckpointRefSchema.optional(),
      trigger: z.enum(['model', 'pressure']),
    }).strict(),
  }).strict(),
  z.object({
    ...operationBase,
    previousOperationId: operationIdSchema.nullable(),
    kind: z.literal('team/channel-updated'),
    data: z.object({ workspaceId: workspaceIdSchema, channel: channelSchema }).strict(),
  }).strict(),
  z.object({
    ...operationBase,
    previousOperationId: operationIdSchema.nullable(),
    kind: z.literal('team/member-updated'),
    data: z.object({ member: memberSchema }).strict(),
  }).strict(),
  z.object({
    ...operationBase,
    previousOperationId: operationIdSchema.nullable(),
    kind: z.literal('team/member-model-scheduled'),
    data: z.object({ member: memberSchema }).strict(),
  }).strict(),
  z.object({
    ...operationBase,
    previousOperationId: operationIdSchema.nullable(),
    kind: z.literal('team/member-capability-changed'),
    data: z.object({ member: memberSchema }).strict(),
  }).strict(),
  z.object({
    ...operationBase,
    previousOperationId: operationIdSchema.nullable(),
    kind: z.literal('team/member-status-changed'),
    data: z.object({
      memberId: memberIdSchema,
      workspaceId: workspaceIdSchema,
      status: z.union([z.literal('working'), z.literal('busy'), z.literal('idle'), z.literal('waiting'), z.literal('free')]),
      previous: z.union([z.literal('working'), z.literal('busy'), z.literal('idle'), z.literal('waiting'), z.literal('free')]),
    }).strict(),
  }).strict(),
  z.object({
    ...operationBase,
    previousOperationId: operationIdSchema.nullable(),
    kind: z.literal('team/member-free-requested'),
    data: z.object({
      memberId: memberIdSchema,
      workspaceId: workspaceIdSchema,
      requestedAt: z.string().datetime(),
      previous: z.union([z.literal('working'), z.literal('busy'), z.literal('idle'), z.literal('waiting'), z.literal('free')]),
    }).strict(),
  }).strict(),
  z.object({
    ...operationBase,
    previousOperationId: operationIdSchema.nullable(),
    kind: z.literal('team/member-free-decided'),
    data: z.object({
      memberId: memberIdSchema,
      workspaceId: workspaceIdSchema,
      decision: z.union([z.literal('granted'), z.literal('denied')]),
      requestedAt: z.string().datetime(),
      previous: z.union([z.literal('working'), z.literal('busy'), z.literal('idle'), z.literal('waiting'), z.literal('free')]),
    }).strict(),
  }).strict(),
  z.object({
    ...operationBase,
    previousOperationId: operationIdSchema.nullable(),
    kind: z.literal('team/question-analyzed'),
    data: z.object({
      workspaceId: workspaceIdSchema,
      threadRef: threadRefSchema,
      messageRef: messageRefSchema,
      digest: z.string().min(1).max(200),
      similar: z.array(z.object({ messageRef: messageRefSchema, threadRef: threadRefSchema, digest: z.string().min(1).max(200) }).strict()).max(10),
      conflict: z.boolean(),
    }).strict(),
  }).strict(),
  z.object({
    ...operationBase,
    previousOperationId: operationIdSchema.nullable(),
    kind: z.literal('team/channel-member-added'),
    data: z.object({ workspaceId: workspaceIdSchema, channelRef: channelRefSchema, memberId: memberIdSchema }).strict(),
  }).strict(),
  z.object({
    ...operationBase,
    previousOperationId: operationIdSchema.nullable(),
    kind: z.literal('team/channel-member-removed'),
    data: z.object({
      workspaceId: workspaceIdSchema,
      channelRef: channelRefSchema,
      memberId: memberIdSchema,
      ...releaseSnapshotFields,
    }).strict(),
  }).strict(),
  z.object({
    ...operationBase,
    previousOperationId: operationIdSchema.nullable(),
    kind: z.literal('team/member-workspace-joined'),
    data: z.object({
      workspaceId: workspaceIdSchema,
      memberId: memberIdSchema,
    }).strict(),
  }).strict(),
  z.object({
    ...operationBase,
    previousOperationId: operationIdSchema.nullable(),
    kind: z.literal('team/member-workspace-left'),
    data: z.object({
      workspaceId: workspaceIdSchema,
      memberId: memberIdSchema,
      ...releaseSnapshotFields,
    }).strict(),
  }).strict(),
  z.object({
    ...operationBase,
    previousOperationId: operationIdSchema.nullable(),
    kind: z.literal('team/channel-archived'),
    data: z.object({
      workspaceId: workspaceIdSchema,
      channel: channelSchema,
      ...releaseSnapshotFields,
    }).strict(),
  }).strict(),
  z.object({
    ...operationBase,
    previousOperationId: operationIdSchema.nullable(),
    kind: z.literal('team/message-sent'),
    data: z.object({
      workspaceId: workspaceIdSchema,
      mentions: z.array(memberIdSchema),
      message: messageSchema,
      task: taskSchema.optional(),
      thread: threadSchema,
      inbox: inboxDeltaSchema,
      // Ledgers written before a departed-name call started redirecting omit
      // the field; the replay re-derivation owns the era distinction.
      redirectedMentions: z.array(mentionRedirectSchema).optional(),
    }).strict().transform(omitUndefined),
  }).strict(),
  z.object({
    ...operationBase,
    previousOperationId: operationIdSchema.nullable(),
    kind: z.literal('team/thread-replied'),
    data: z.object({
      workspaceId: workspaceIdSchema,
      baseRevision: z.number().int().positive(),
      mentions: z.array(memberIdSchema),
      message: messageSchema,
      task: taskSchema.optional(),
      thread: threadSchema,
      inbox: inboxDeltaSchema,
      redirectedMentions: z.array(mentionRedirectSchema).optional(),
    }).strict().transform(omitUndefined),
  }).strict(),
  z.object({
    ...operationBase,
    previousOperationId: operationIdSchema.nullable(),
    kind: z.literal('team/message-edited'),
    data: z.object({
      workspaceId: workspaceIdSchema,
      message: messageSchema,
      thread: threadSchema,
      inbox: inboxDeltaSchema,
    }).strict(),
  }).strict(),
  z.object({
    ...operationBase,
    previousOperationId: operationIdSchema.nullable(),
    kind: z.literal('team/message-recalled'),
    data: z.object({
      workspaceId: workspaceIdSchema,
      mode: z.enum(['retracted', 'deleted']),
      message: messageSchema,
      thread: threadSchema,
      inbox: inboxDeltaSchema,
    }).strict(),
  }).strict(),
  z.object({
    ...operationBase,
    previousOperationId: operationIdSchema.nullable(),
    kind: z.literal('team/thread-promoted'),
    data: z.object({
      workspaceId: workspaceIdSchema,
      baseRevision: z.number().int().positive(),
      activity: taskActivitySchema,
      task: taskSchema,
      thread: threadSchema,
      inbox: inboxDeltaSchema,
    }).strict(),
  }).strict(),
  claimOperation('team/claim-created'),
  claimOperation('team/claim-done'),
  claimOperation('team/claim-released'),
  z.object({
    ...operationBase,
    previousOperationId: operationIdSchema.nullable(),
    kind: z.literal('team/queue-assigned'),
    data: z.object({
      workspaceId: workspaceIdSchema,
      memberId: memberIdSchema,
      entries: z.array(queueEntrySchema),
      atIndex: z.number().int().nonnegative().optional(),
    }).strict().transform(omitUndefined),
  }).strict(),
  z.object({
    ...operationBase,
    previousOperationId: operationIdSchema.nullable(),
    kind: z.literal('team/queue-amended'),
    data: z.object({
      workspaceId: workspaceIdSchema,
      memberId: memberIdSchema,
      action: z.union([z.literal('remove'), z.literal('modify'), z.literal('reorder')]),
      entryRef: queueEntryRefSchema.optional(),
      note: z.string().min(1).optional(),
      order: z.array(queueEntryRefSchema).optional(),
    }).strict().transform(omitUndefined),
  }).strict(),
  z.object({
    ...operationBase,
    previousOperationId: operationIdSchema.nullable(),
    kind: z.literal('team/queue-reassigned'),
    data: z.object({
      workspaceId: workspaceIdSchema,
      entry: queueEntrySchema,
      fromMemberId: memberIdSchema,
      toMemberId: memberIdSchema,
    }).strict(),
  }).strict(),
  z.object({
    ...operationBase,
    previousOperationId: operationIdSchema.nullable(),
    kind: z.literal('team/task-changed'),
    data: z.object({
      workspaceId: workspaceIdSchema,
      baseRevision: z.number().int().positive(),
      activity: taskActivitySchema,
      task: taskSchema,
      thread: threadSchema,
      claims: z.array(claimSchema),
      inbox: inboxDeltaSchema,
    }).strict(),
  }).strict(),
  z.object({
    ...operationBase,
    previousOperationId: operationIdSchema.nullable(),
    kind: z.literal('team/thread-attention-changed'),
    data: z.object({
      workspaceId: workspaceIdSchema,
      action: z.union([z.literal('follow'), z.literal('unfollow')]),
      memberId: memberIdSchema,
      task: taskSchema.optional(),
      thread: threadSchema,
      inbox: inboxDeltaSchema,
    }).strict().transform(omitUndefined),
  }).strict(),
  z.object({
    ...operationBase,
    previousOperationId: operationIdSchema.nullable(),
    kind: z.literal('team/thread-read'),
    data: z.union([threadReadReceiptDataSchema, threadReadSnapshotDataSchema]),
  }).strict(),
  z.object({
    ...operationBase,
    previousOperationId: operationIdSchema.nullable(),
    kind: z.literal('team/member-removed'),
    data: z.object({
      member: memberSchema,
      ...releaseSnapshotFields,
    }).strict(),
  }).strict(),
  z.object({
    ...operationBase,
    previousOperationId: operationIdSchema.nullable(),
    kind: z.literal('team/dm-sent'),
    data: z.object({
      workspaceId: workspaceIdSchema,
      senderMemberId: memberIdSchema,
      recipientMemberId: memberIdSchema,
      body: z.string().min(1),
    }).strict(),
  }).strict(),
  z.object({
    ...operationBase,
    previousOperationId: operationIdSchema.nullable(),
    kind: z.literal('team/member-interrupt-recorded'),
    data: z.object({
      workspaceId: workspaceIdSchema,
      interrupt: z.object({
        interruptRef: interruptRefSchema,
        memberId: memberIdSchema,
        workspaceId: workspaceIdSchema,
        checkpointRef: contextCheckpointRefSchema,
        sessionId: sessionIdSchema,
        label: z.string().min(1),
        incompleteState: z.string().min(1),
        taskRef: taskRefSchema.optional(),
        threadRef: threadRefSchema.optional(),
        notePath: z.string().min(1).optional(),
        recordedSequence: z.number().int().positive(),
        recordedAt: z.string().datetime(),
      }).strict().transform(omitUndefined),
    }).strict(),
  }).strict(),
  z.object({
    ...operationBase,
    previousOperationId: operationIdSchema.nullable(),
    kind: z.literal('team/member-interrupt-resolved'),
    data: z.object({
      workspaceId: workspaceIdSchema,
      interruptRef: interruptRefSchema,
      memberId: memberIdSchema,
      resolution: z.enum(['resumed', 'released']),
      reason: z.string().min(1).optional(),
    }).strict().transform(omitUndefined),
  }).strict(),
  z.object({
    ...operationBase,
    previousOperationId: operationIdSchema.nullable(),
    kind: z.literal('team/member-watch-started'),
    data: z.object({
      workspaceId: workspaceIdSchema,
      watch: z.object({
        watchRef: memberWatchRefSchema,
        leaderMemberId: memberIdSchema,
        memberId: memberIdSchema,
        workspaceId: workspaceIdSchema,
        intervalMinutes: z.number().int().positive(),
        stalledMinutes: z.number().int().positive(),
        startedSequence: z.number().int().positive(),
        startedAt: z.string().datetime(),
      }).strict().transform(omitUndefined),
    }).strict(),
  }).strict(),
  z.object({
    ...operationBase,
    previousOperationId: operationIdSchema.nullable(),
    kind: z.literal('team/member-watch-stopped'),
    data: z.object({
      workspaceId: workspaceIdSchema,
      watchRef: memberWatchRefSchema,
      leaderMemberId: memberIdSchema,
      memberId: memberIdSchema,
      reason: z.string().min(1).optional(),
    }).strict().transform(omitUndefined),
  }).strict(),
  z.object({
    ...operationBase,
    previousOperationId: operationIdSchema.nullable(),
    kind: z.literal('team/topic-subscribed'),
    data: z.object({
      memberId: memberIdSchema,
      topic: agentTeamTopicNameSchema,
      description: agentTeamTopicDescriptionSchema,
    }).strict(),
  }).strict(),
  z.object({
    ...operationBase,
    previousOperationId: operationIdSchema.nullable(),
    kind: z.literal('team/topic-unsubscribed'),
    data: z.object({ memberId: memberIdSchema, topic: agentTeamTopicNameSchema }).strict(),
  }).strict(),
  z.object({
    ...operationBase,
    previousOperationId: operationIdSchema.nullable(),
    kind: z.literal('team/topic-published'),
    data: z.object({
      sourceWorkspaceId: workspaceIdSchema,
      publisherMemberId: memberIdSchema,
      topic: agentTeamTopicNameSchema,
      body: agentTeamTopicBodySchema,
      recipientMemberIds: z.array(memberIdSchema),
    }).strict(),
  }).strict(),
  z.object({
    ...operationBase,
    previousOperationId: operationIdSchema.nullable(),
    kind: z.literal('team/topic-events-acknowledged'),
    data: z.object({
      memberId: memberIdSchema,
      throughSequence: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
    }).strict(),
  }).strict(),
  z.object({
    ...operationBase,
    previousOperationId: operationIdSchema.nullable(),
    kind: z.literal('team/thread-favorite-set'),
    data: z.object({
      workspaceId: workspaceIdSchema,
      memberId: memberIdSchema,
      threadRef: threadRefSchema,
      favorite: z.boolean(),
    }).strict(),
  }).strict(),
])

/** Durable validator for the closed Agent Team operation union; ledgers written before message occurredAt existed normalize on load. */
export const agentTeamOperationSchema: z.ZodType<AgentTeamOperation> = storedAgentTeamOperationSchema.transform(stampOperationMessages)

/** Versioned durable Agent Team declaration; v1 is the first public ledger format and older local media reject at open. */
export const agentTeamDomainSpec = defineDomain({
  name: 'agent_team',
  version: 1,
  tables: {
    operations: domainTable<AgentTeamOperationId, AgentTeamOperation>(agentTeamOperationSchema),
  },
})
