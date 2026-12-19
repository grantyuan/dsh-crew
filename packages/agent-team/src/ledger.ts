import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import type { KvTable } from '@deepseek-ai/dsh-storage-domain'
import type { SessionId, SessionLogOffset, SessionSeq } from '@deepseek-ai/dsh-session'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import type { SmartTsdbArchiveMessage, SmartTsdbLedgerSnapshot, SmartTsdbThreadAuthorization, SmartTsdbThreadSnapshot } from './smart-tsdb-read-model.ts'
import type {
  AgentTeamActivity,
  AgentTeamActivityMarker,
  AgentTeamQuestionAnalysisRecord,
  AgentTeamActivityRef,
  AgentTeamAddMemberRequest,
  AgentTeamAttachmentId,
  AgentTeamAgentMember,
  AgentTeamArchiveChannelRequest,
  AgentTeamArchiveChannelResult,
  AgentTeamArchiveMemberRequest,
  AgentTeamArchiveMemberResult,
  AgentTeamChannel,
  AgentTeamChangeScope,
  AgentTeamChannelArchivedOperation,
  AgentTeamChannelCreatedOperation,
  AgentTeamChannelMemberAddedOperation,
  AgentTeamChannelMemberRemovedOperation,
  AgentTeamChannelRef,
  AgentTeamChannelUpdatedOperation,
  AgentTeamContextCheckpointRef,
  AgentTeamClaim,
  AgentTeamClaimActivity,
  AgentTeamClaimsReleasedActivity,
  AgentTeamClaimChangedOperation,
  AgentTeamClaimList,
  AgentTeamClaimRequest,
  AgentTeamClaimResult,
  AgentTeamClaimRef,
  AgentTeamCompletedDirection,
  AgentTeamCompletedTask,
  AgentTeamCompletedWork,
  AgentTeamConfirmationRequired,
  AgentTeamConfirmationToken,
  AgentTeamCreateChannelRequest,
  AgentTeamCreateChannelResult,
  AgentTeamDirectMarker,
  AgentTeamDmRequest,
  AgentTeamActiveTaskThread,
  AgentTeamDmResult,
  AgentTeamDmSentOperation,
  AgentTeamAssistantActor,
  AgentTeamHumanActor,
  AgentTeamInbox,
  AgentTeamInboxActor,
  AgentTeamInboxRequest,
  AgentTeamInboxDelta,
  AgentTeamInboxItem,
  AgentTeamInitializedOperation,
  AgentTeamInterruptRef,
  AgentTeamInterruptResolution,
  AgentTeamJoinChannelRequest,
  AgentTeamJoinChannelResult,
  AgentTeamMemberActor,
  AgentTeamMemberAddedOperation,
  AgentTeamMemberArchivedOperation,
  AgentTeamMemberCapabilities,
  AgentTeamMemberId,
  AgentTeamModelSelection,
  AgentTeamMemberInterrupt,
  AgentTeamMemberInterruptRecordedOperation,
  AgentTeamMemberInterruptResolvedOperation,
  AgentTeamMemberModelSchedule,
  AgentTeamMemberModelScheduledOperation,
  AgentTeamMemberStopSchedule,
  AgentTeamScheduleRecurrence,
  AgentTeamMemberCapabilityChangedOperation,
  AgentTeamMemberStatusChangedOperation,
  AgentTeamMemberFreeRequestedOperation,
  AgentTeamMemberFreeDecidedOperation,
  AgentTeamMemberWorkStatus,
  AgentTeamQuestionAnalyzedOperation,
  AgentTeamMemberPromptProfile,
  AgentTeamMemberRemovedOperation,
  AgentTeamMemberResumedOperation,
  AgentTeamMemberSessionRenewedOperation,
  AgentTeamMemberSessionRolledOverOperation,
  AgentTeamMemberSessionRestartedOperation,
  AgentTeamMemberStopChangedOperation,
  AgentTeamMemberSuspendedOperation,
  AgentTeamMemberTaskQueue,
  AgentTeamMemberTasks,
  AgentTeamMemberTasksRequest,
  AgentTeamMemberUpdatedOperation,
  AgentTeamMemberWatch,
  AgentTeamMemberWatchRef,
  AgentTeamMemberWatchStartedOperation,
  AgentTeamMemberWatchStoppedOperation,
  AgentTeamUnwatchMemberRequest,
  AgentTeamUnwatchMemberResult,
  AgentTeamWatchMemberRequest,
  AgentTeamWatchMemberResult,
  AgentTeamMemberWorkspaceJoinedOperation,
  AgentTeamMemberWorkspaceLeftOperation,
  AgentTeamMessage,
  AgentTeamMessageCenter,
  AgentTeamMessageCenterMessages,
  AgentTeamMessageCenterRequest,
  AgentTeamMessageContext,
  AgentTeamMessageProcessing,
  AgentTeamMessageProcessingEvidence,
  AgentTeamMessageRow,
  AgentTeamTopicRow,
  AgentTeamMessageRef,
  AgentTeamMentionRedirect,
  AgentTeamMessageSentOperation,
  AgentTeamMessageEditedOperation,
  AgentTeamMessageRecalledOperation,
  AgentTeamEditMessageRequest,
  AgentTeamEditMessageResult,
  AgentTeamRecallMessageRequest,
  AgentTeamRecallMessageResult,
  AgentTeamOperation,
  AgentTeamOperationId,
  AgentTeamOperationReceipt,
  AgentTeamRemoveChannelMemberRequest,
  AgentTeamRemoveChannelMemberResult,
  AgentTeamJoinWorkspaceRequest,
  AgentTeamJoinWorkspaceResult,
  AgentTeamLeaveWorkspaceRequest,
  AgentTeamLeaveWorkspaceResult,
  AgentTeamRemoveMemberRequest,
  AgentTeamRemoveMemberResult,
  AgentTeamReplyRequest,
  AgentTeamReplyResult,
  AgentTeamRequestId,
  AgentTeamResolvedTaskRef,
  AgentTeamResolvedThreadRef,
  AgentTeamMessageAttachment,
  AgentTeamSendMessageRequest,
  AgentTeamSendMessageResult,
  AgentTeamChangeMemberStopStateRequest,
  AgentTeamChangeMemberStopStateResult,
  AgentTeamSetMemberStateRequest,
  AgentTeamSetMemberStatusRequest,
  AgentTeamSetMemberStatusResult,
  AgentTeamRequestMemberFreeResult,
  AgentTeamDecideMemberFreeResult,
  AgentTeamStaleRevision,
  AgentTeamStatus,
  AgentTeamStoredMessage,
  AgentTeamStoredThreadFact,
  AgentTeamTask,
  AgentTeamTaskActivity,
  AgentTeamTaskChangedOperation,
  AgentTeamTaskRequest,
  AgentTeamTaskResult,
  AgentTeamTaskRef,
  AgentTeamTaskRow,
  AgentTeamTasks,
  AgentTeamTasksBatchRequest,
  AgentTeamTaskBatchOutcome,
  AgentTeamTasksBatchResult,
  AgentTeamTasksRequest,
  AgentTeamThread,
  AgentTeamThreadAttention,
  AgentTeamThreadAttentionChangedOperation,
  AgentTeamThreadAttentionKey,
  AgentTeamThreadAttentionRequest,
  AgentTeamThreadAttentionResult,
  AgentTeamThreadAttentionStatus,
  AgentTeamThreadFact,
  AgentTeamThreadFavorite,
  AgentTeamThreadFavoriteSetOperation,
  AgentTeamThreadFavoriteSetRequest,
  AgentTeamThreadFavoriteSetResult,
  AgentTeamThreadFavorites,
  AgentTeamThreadFavoritesRequest,
  AgentTeamThreadHistory,
  AgentTeamThreadHistoryRequest,
  AgentTeamThreadReadFact,
  AgentTeamThreadReadData,
  AgentTeamThreadReadOperation,
  AgentTeamThreadReadReceipt,
  AgentTeamThreadReadRequest,
  AgentTeamThreadReadResult,
  AgentTeamThreadReadSnapshot,
  AgentTeamThreadObservations,
  AgentTeamThreadObservationsRequest,
  AgentTeamThreadRef,
  AgentTeamThreadPromotedOperation,
  AgentTeamTopicAckRequest,
  AgentTeamTopicAckResult,
  AgentTeamTopicBroadcast,
  AgentTeamTopicBroadcastId,
  AgentTeamTopicBroadcastsRequest,
  AgentTeamTopicBroadcastsResult,
  AgentTeamTopicCursor,
  AgentTeamTopicEvent,
  AgentTeamTopicEventsAcknowledgedOperation,
  AgentTeamTopicListRequest,
  AgentTeamTopicListResult,
  AgentTeamTopicName,
  AgentTeamTopicPollRequest,
  AgentTeamTopicPollResult,
  AgentTeamTopicPublishRequest,
  AgentTeamTopicPublishResult,
  AgentTeamTopicPublishedOperation,
  AgentTeamTopicRevokeSubscriptionRequest,
  AgentTeamTopicSubscribeRequest,
  AgentTeamTopicSubscribeResult,
  AgentTeamTopicSubscribedOperation,
  AgentTeamTopicSubscription,
  AgentTeamTopicSummary,
  AgentTeamTopicUnsubscribeRequest,
  AgentTeamTopicUnsubscribeResult,
  AgentTeamTopicUnsubscribedOperation,
  AgentTeamPromoteThreadRequest,
  AgentTeamPromoteThreadResult,
  AgentTeamQueueEntry,
  AgentTeamQueueEntryRef,
  AgentTeamQueueAssignedOperation,
  AgentTeamQueueAmendedOperation,
  AgentTeamQueueReassignedOperation,
  AgentTeamQueueAssignRequest,
  AgentTeamQueueAmendRequest,
  AgentTeamQueueReassignRequest,
  AgentTeamQueueEntryItem,
  AgentTeamQueueResult,
  AgentTeamQueueReassignResult,
  AgentTeamThreadRepliedOperation,
  AgentTeamUnreadRequired,
  AgentTeamUpdateChannelRequest,
  AgentTeamUpdateChannelResult,
  AgentTeamUpdateMemberRequest,
  AgentTeamView,
  AgentTeamViewRequest,
} from './types.ts'
import { AGENT_TEAM_DEFAULT_WORK_STATUS, AGENT_TEAM_SELF_STATUSES } from './types/entities.ts'
import { MEMBER_CONTEXT_WINDOW_FLOOR, MEMBER_MODEL_FALLBACK_MAX, MEMBER_MODEL_SCHEDULE_WINDOW_MAX, MEMBER_STOP_SCHEDULE_WINDOW_MAX, MODEL_SCHEDULE_TIME_PATTERN } from './spec.ts'
import { assertScheduleRecurrence } from './schedule-recurrence.ts'
import { formatTeamTimestamp } from './time-format.ts'
import { resolveBodyMentions, scanBodyHandles } from './mentions.ts'
import type { AgentTeamBodyMentionCandidate } from './mentions.ts'
import { decodeTopicCursor, encodeTopicCursor, parseTopicBody, parseTopicDescription, parseTopicLimit, parseTopicName, parseTopicSequence, topicCursor } from './topics.ts'

/** Stable Human Member identity shared by every replay of one dshHome Team. */
export const AGENT_TEAM_HUMAN_MEMBER_ID = 'member:human' as AgentTeamMemberId

/**
 * Stable Team Assistant identity: the one voice the Team Host's supervision
 * program speaks through. It is a fixed virtual identity like the Human's —
 * never a roster Member with a Session — and the Host alone constructs its
 * actor, so no Remote caller can speak as it.
 */
export const AGENT_TEAM_ASSISTANT_MEMBER_ID = 'member:assistant' as AgentTeamMemberId

/**
 * The Team Assistant's display handle. Reserved in the Member @ namespace so
 * no Agent can take the name the system notices arrive under.
 */
export const AGENT_TEAM_ASSISTANT_HANDLE = 'Team Assistant'

/**
 * The handle the Human is addressed by in Message bodies. The body parser and
 * the Member directory both read this one constant, so a configurable display
 * name has a single place to land instead of a hard-coded literal per surface.
 */
export const AGENT_TEAM_HUMAN_HANDLE = 'human'

/** One superseded-instance failure text: the fence, not the ledger content, refused this call. */
export const AGENT_TEAM_AUTHORITY_LOST_MESSAGE = 'agent-team ledger lost write authority to a newer host; this instance is superseded and commits nothing further'

/** Idempotency identity of the one Host bootstrap operation. */
export const AGENT_TEAM_INITIALIZE_REQUEST_ID = 'agent-team:initialize:v1' as AgentTeamRequestId

const HUMAN_ACTOR: AgentTeamHumanActor = Object.freeze({
  kind: 'human',
  memberId: AGENT_TEAM_HUMAN_MEMBER_ID,
  handle: AGENT_TEAM_HUMAN_HANDLE,
})

/** Resolve the one Human authority owned by this Team. */
export function agentTeamHumanActor(): AgentTeamHumanActor {
  return HUMAN_ACTOR
}

const ASSISTANT_ACTOR: AgentTeamAssistantActor = Object.freeze({
  kind: 'assistant',
  memberId: AGENT_TEAM_ASSISTANT_MEMBER_ID,
  handle: AGENT_TEAM_ASSISTANT_HANDLE,
})

/** Resolve the one Team Assistant authority the Host's supervision speaks through. */
export function agentTeamAssistantActor(): AgentTeamAssistantActor {
  return ASSISTANT_ACTOR
}

/**
 * The declared work status of one Member record; absent reads as `idle`, both
 * for legacy ledger records and for fresh Members that never declared yet.
 */
export function agentTeamWorkStatusOf(member: AgentTeamAgentMember): AgentTeamMemberWorkStatus {
  return member.workStatus ?? AGENT_TEAM_DEFAULT_WORK_STATUS
}

/**
 * A send was refused pre-commit because a target Member is free or busy and
 * the sender is neither the Human nor that Member's designated Team leader.
 * Nothing was written to the ledger; the sender can retry against a reachable
 * Member or wait for the blocked one to declare idle or waiting.
 */
export class AgentTeamDeliveryBlockedError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'AgentTeamDeliveryBlockedError'
  }
}

/** Caller-owned payload of the idempotent Team initialization request. */
export interface AgentTeamInitializeRequest {
  readonly requestId: AgentTeamRequestId
  readonly actor: AgentTeamHumanActor
  readonly humanMemberId: AgentTeamMemberId
}

export interface AgentTeamAuthorizedCreateChannelRequest extends AgentTeamCreateChannelRequest {
  readonly actor: AgentTeamHumanActor
}

export interface AgentTeamAuthorizedAddMemberRequest extends AgentTeamAddMemberRequest {
  readonly actor: AgentTeamHumanActor
  readonly member: AgentTeamAgentMember
}

export interface AgentTeamAuthorizedSetMemberStateRequest extends AgentTeamSetMemberStateRequest {
  readonly actor: AgentTeamHumanActor
}

export interface AgentTeamAuthorizedChangeMemberStopStateRequest extends AgentTeamChangeMemberStopStateRequest {
  readonly actor: AgentTeamHumanActor
  readonly requestedBy?: 'human' | 'schedule'
  readonly expectedRequestedAt?: string
}

/**
 * Ledger-authorized declared work-status change: the actor is the Member
 * itself — its own `team_set_status` call, or the Host's delivery automation
 * committing `working` on the recipient's behalf.
 */
export interface AgentTeamAuthorizedSetMemberStatusRequest extends AgentTeamSetMemberStatusRequest {
  readonly actor: AgentTeamMemberActor
}

/** Ledger-authorized free request from the Member itself. */
export interface AgentTeamAuthorizedRequestMemberFreeRequest {
  readonly requestId: AgentTeamRequestId
  readonly workspaceId: WorkspaceId
  readonly actor: AgentTeamMemberActor
}

/** Ledger-authorized free decision from the Human or designated Leader. */
export interface AgentTeamAuthorizedDecideMemberFreeRequest {
  readonly requestId: AgentTeamRequestId
  readonly workspaceId: WorkspaceId
  readonly memberId: AgentTeamMemberId
  readonly decision: 'granted' | 'denied'
  readonly actor: AgentTeamHumanActor | AgentTeamMemberActor
}

/** Host-authorized intent to move one enabled Member onto a fresh Session id. */
export interface AgentTeamAuthorizedRenewMemberSessionRequest {
  readonly requestId: AgentTeamRequestId
  readonly workspaceId: WorkspaceId
  readonly memberId: AgentTeamMemberId
  /** The freshly minted Session the Member transitions onto. */
  readonly sessionId: SessionId
  readonly actor: AgentTeamHumanActor
}

/**
 * Host-authorized intent to move one Member's schedule-applied route: the
 * model-schedule monitor commits it when the effective route derived from
 * the Member's `modelSchedule` changes. Absent `selection` clears the
 * applied route back to the Member's pinned model. Never a Client request —
 * the Human Remote for schedule edits is `updateMember` carrying the intent.
 */
export interface AgentTeamAuthorizedScheduleMemberModelRequest {
  readonly requestId: AgentTeamRequestId
  readonly memberId: AgentTeamMemberId
  /** The route to apply; absent clears `scheduledModel` back to inheritance. */
  readonly selection?: AgentTeamModelSelection
  readonly actor: AgentTeamHumanActor
}

/**
 * Host-authorized record of one semantic question analysis: the delegated
 * Human actor commits what the bounded model comparison found about one
 * Human top-level question against the Human's own past questions. `similar`
 * names past Messages that asked the same thing again; `conflict` marks a
 * contradiction or a reopened decision.
 */
export interface AgentTeamAuthorizedRecordQuestionAnalysisRequest {
  readonly requestId: AgentTeamRequestId
  readonly workspaceId: WorkspaceId
  readonly threadRef: AgentTeamThreadRef
  readonly messageRef: AgentTeamMessageRef
  readonly digest: string
  readonly similar: readonly { readonly messageRef: AgentTeamMessageRef; readonly digest: string }[]
  readonly conflict: boolean
  /** The delegated Human actor commits the analysis; a member-actor stranger is refused at the fence. */
  readonly actor: AgentTeamHumanActor | AgentTeamMemberActor
}

/**
 * Host-authorized intent to move one Member's capability rating: the
 * designated Leader (through `team_rate`, rating another Member) or the
 * Human actor riding a delegated Host automation (the opt-in automatic
 * assessment). Absent `score` clears the rating back to unrated.
 */
export interface AgentTeamAuthorizedChangeMemberCapabilityRequest {
  readonly requestId: AgentTeamRequestId
  readonly workspaceId: WorkspaceId
  readonly memberId: AgentTeamMemberId
  /** The rating to store, 1..10; absent clears `capabilityScore`. */
  readonly score?: number
  readonly actor: AgentTeamHumanActor | AgentTeamMemberActor
}

/**
 * Member-authored intent to continue in its next private context generation.
 * The requestId and new Session id derive stably from the successful
 * `context_rollover` tool call so crash replay converges on one operation.
 */
export interface AgentTeamAuthorizedRolloverMemberSessionRequest {
  readonly requestId: AgentTeamRequestId
  readonly workspaceId: WorkspaceId
  readonly memberId: AgentTeamMemberId
  /** The calling Member; must be the target Member itself. */
  readonly actor: AgentTeamMemberActor
  /** The Session the Member must still be bound to at commit time. */
  readonly previousSessionId: SessionId
  /** The next generation Session, derived from the successful tool call. */
  readonly newSessionId: SessionId
  /** Seq of the successful `context_rollover` tool result in the previous Session log. */
  readonly handoffEventSeq: SessionSeq
  /** Why the rollover happened: the model asked, or ('pressure') a historical Host order no longer produced. */
  readonly trigger: 'model' | 'pressure'
  /** Seed source Session for a checkpoint return; absent on a fresh rollover. */
  readonly sourceSessionId?: SessionId
  /** Exclusive end of the seeded source prefix (its exact length in the source log). */
  readonly sourceThroughSeq?: SessionLogOffset
  /** The checkpoint a return was addressed to; absent on a fresh rollover. */
  readonly checkpointRef?: AgentTeamContextCheckpointRef
}

/**
 * How many pending interrupts one Member may hold. The stack bounds the
 * resume queue the Host nudges at completion; deeper nesting means the
 * Member has been interrupted more times than it can meaningfully pick
 * back up, so a full stack rejects until one is resolved.
 */
export const MAX_PENDING_INTERRUPTS = 8

/**
 * How many entries one Member's private task queue may hold. The queue is
 * the Human's and the Leader's routing surface, not a backlog dump: a deeper
 * list means more work was assigned than the Member can meaningfully walk
 * in order, so a full queue rejects until entries complete or are removed.
 */
export const MAX_QUEUE_ENTRIES = 20

/** Open Tasks one queue assignment may place at once; deeper batches belong on the Task board. */
export const MAX_QUEUE_ASSIGN_ITEMS = 6

/** Assignment note bound: one queue entry names how to do the work, not the work itself. */
export const QUEUE_NOTE_MAX_CHARS = 200

/** Label and incomplete-state bounds: resume pointers stay compact, notes live in the Member's own memory. */
export const INTERRUPT_LABEL_MAX_CHARS = 120

/**
 * Watch cadence bounds. A watch is a leader's standing instruction, not a
 * polling loop the target can feel: sampling below one minute would cost more
 * than the state it observes, and a cadence above four hours would outlive the
 * turn it was meant to cover.
 */
export const MEMBER_WATCH_DEFAULT_INTERVAL_MINUTES = 10
export const MEMBER_WATCH_MIN_INTERVAL_MINUTES = 1
export const MEMBER_WATCH_MAX_INTERVAL_MINUTES = 240

/** Stall bounds: how long one unchanged state must last before the leader is told it stalled. */
export const MEMBER_WATCH_DEFAULT_STALLED_MINUTES = 5
export const MEMBER_WATCH_MIN_STALLED_MINUTES = 1
export const MEMBER_WATCH_MAX_STALLED_MINUTES = 240
export const INTERRUPT_STATE_MAX_CHARS = 2000

/** Member-authored intent to pin an unfinished session onto a restorable checkpoint. */
export interface AgentTeamAuthorizedRecordInterruptRequest {
  readonly requestId: AgentTeamRequestId
  readonly workspaceId: WorkspaceId
  readonly memberId: AgentTeamMemberId
  /** The calling Member; must be the target Member itself. */
  readonly actor: AgentTeamMemberActor
  /** The Member's currently bound Session — the entry pins its context. */
  readonly sessionId: SessionId
  readonly checkpointRef: AgentTeamContextCheckpointRef
  readonly label: string
  readonly incompleteState: string
  readonly taskRef?: AgentTeamTaskRef
  readonly threadRef?: AgentTeamThreadRef
  readonly notePath?: string
}

/**
 * Intent to close one pending interrupt. The Member itself releases an
 * entry, or the Host records the `resumed` close inside a checkpoint-return
 * transition; the Human releases one through the Client surface.
 */
export interface AgentTeamAuthorizedResolveInterruptRequest {
  readonly requestId: AgentTeamRequestId
  readonly workspaceId: WorkspaceId
  readonly memberId: AgentTeamMemberId
  readonly actor: AgentTeamHumanActor | AgentTeamMemberActor
  readonly interruptRef: AgentTeamInterruptRef
  readonly resolution: AgentTeamInterruptResolution
  readonly reason?: string
}

export interface AgentTeamAuthorizedJoinChannelRequest extends AgentTeamJoinChannelRequest {
  readonly actor: AgentTeamHumanActor
}
export interface AgentTeamAuthorizedRemoveChannelMemberRequest extends AgentTeamRemoveChannelMemberRequest {
  readonly actor: AgentTeamHumanActor
}

export interface AgentTeamAuthorizedJoinWorkspaceRequest extends AgentTeamJoinWorkspaceRequest {
  readonly actor: AgentTeamHumanActor
}

export interface AgentTeamAuthorizedLeaveWorkspaceRequest extends AgentTeamLeaveWorkspaceRequest {
  readonly actor: AgentTeamHumanActor
}

export interface AgentTeamAuthorizedSendMessageRequest extends AgentTeamSendMessageRequest {
  readonly actor: AgentTeamHumanActor | AgentTeamAssistantActor | AgentTeamMemberActor
  /** Metadata the Host resolved from the attachment cache before the append. */
  readonly resolvedAttachments?: readonly AgentTeamMessageAttachment[] | undefined
}

export interface AgentTeamAuthorizedReplyRequest extends AgentTeamReplyRequest {
  readonly actor: AgentTeamHumanActor | AgentTeamMemberActor
  /** Metadata the Host resolved from the attachment cache before the append. */
  readonly resolvedAttachments?: readonly AgentTeamMessageAttachment[] | undefined
}

/**
 * The Team Assistant's one reply lane: extend a Thread the Assistant itself
 * anchored, so a recurring Host notice (a continuation nudge, a report check)
 * restates the current facts in the same Thread instead of minting a new one
 * per episode. The Thread revision is resolved under the ledger lock — the
 * Host has no stale-revision retry — and only live Member mentions ride the
 * body (no invitation gate exists for the Host voice).
 */
export interface AgentTeamAuthorizedAssistantReplyRequest {
  readonly requestId: AgentTeamRequestId
  readonly workspaceId: WorkspaceId
  readonly threadRef: AgentTeamThreadRef
  readonly body: string
  readonly recipients?: readonly AgentTeamMemberId[]
  readonly actor: AgentTeamAssistantActor
}

/**
 * Human-authorized Thread retro conclusion: the Team Assistant posts the
 * conclusion of a Human-started 复盘 (retrospective) session back into the
 * Thread under discussion. Unlike {@link AgentTeamAuthorizedAssistantReplyRequest}
 * there is no anchor gate — the authority is the Human who started the retro
 * ({@link authorizedBy}, asserted durable), while the message sender stays the
 * fixed Team Assistant identity so the conclusion reads as Host output, not as
 * a Member's or the Human's own words.
 */
export interface AgentTeamThreadRetroConclusionRequest {
  readonly requestId: AgentTeamRequestId
  readonly workspaceId: WorkspaceId
  readonly threadRef: AgentTeamThreadRef
  readonly body: string
  readonly recipients?: readonly AgentTeamMemberId[]
  readonly actor: AgentTeamAssistantActor
  readonly authorizedBy: AgentTeamHumanActor
}

export interface AgentTeamAuthorizedClaimRequest extends AgentTeamClaimRequest {
  readonly actor: AgentTeamHumanActor | AgentTeamMemberActor
}

export interface AgentTeamAuthorizedTaskRequest extends AgentTeamTaskRequest {
  readonly actor: AgentTeamHumanActor
}

export interface AgentTeamAuthorizedTasksBatchRequest extends AgentTeamTasksBatchRequest {
  readonly actor: AgentTeamHumanActor
}

export interface AgentTeamAuthorizedQueueAssignRequest extends AgentTeamQueueAssignRequest {
  readonly actor: AgentTeamHumanActor | AgentTeamMemberActor
}

export interface AgentTeamAuthorizedQueueAmendRequest extends AgentTeamQueueAmendRequest {
  readonly actor: AgentTeamHumanActor | AgentTeamMemberActor
}

export interface AgentTeamAuthorizedQueueReassignRequest extends AgentTeamQueueReassignRequest {
  readonly actor: AgentTeamHumanActor | AgentTeamMemberActor
}

export interface AgentTeamAuthorizedPromoteThreadRequest extends AgentTeamPromoteThreadRequest {
  readonly actor: AgentTeamHumanActor
}

export interface AgentTeamAuthorizedThreadAttentionRequest extends AgentTeamThreadAttentionRequest {
  readonly actor: AgentTeamHumanActor | AgentTeamMemberActor
}

export interface AgentTeamAuthorizedThreadReadRequest extends AgentTeamThreadReadRequest {
  readonly actor: AgentTeamHumanActor | AgentTeamMemberActor
}

export interface AgentTeamAuthorizedEditMessageRequest extends AgentTeamEditMessageRequest {
  readonly actor: AgentTeamHumanActor
}

export interface AgentTeamAuthorizedRecallMessageRequest extends AgentTeamRecallMessageRequest {
  readonly actor: AgentTeamHumanActor
}

export interface AgentTeamAuthorizedRemoveMemberRequest extends AgentTeamRemoveMemberRequest {
  readonly actor: AgentTeamHumanActor
}

export interface AgentTeamAuthorizedArchiveMemberRequest extends AgentTeamArchiveMemberRequest {
  readonly actor: AgentTeamHumanActor
}

export interface AgentTeamAuthorizedUpdateChannelRequest extends AgentTeamUpdateChannelRequest {
  readonly actor: AgentTeamHumanActor
}

export interface AgentTeamAuthorizedArchiveChannelRequest extends AgentTeamArchiveChannelRequest {
  readonly actor: AgentTeamHumanActor
}

export interface AgentTeamAuthorizedUpdateMemberRequest extends AgentTeamUpdateMemberRequest {
  readonly actor: AgentTeamHumanActor
}

export interface AgentTeamAuthorizedDmRequest extends AgentTeamDmRequest {
  readonly actor: AgentTeamMemberActor
}

export interface AgentTeamAuthorizedTopicSubscribeRequest extends AgentTeamTopicSubscribeRequest {
  readonly actor: AgentTeamMemberActor
}

export interface AgentTeamAuthorizedTopicUnsubscribeRequest extends AgentTeamTopicUnsubscribeRequest {
  readonly actor: AgentTeamMemberActor
}

export interface AgentTeamAuthorizedTopicPublishRequest extends AgentTeamTopicPublishRequest {
  readonly actor: AgentTeamMemberActor
}

export interface AgentTeamAuthorizedTopicAckRequest extends AgentTeamTopicAckRequest {
  readonly actor: AgentTeamMemberActor
}

export interface AgentTeamAuthorizedTopicRevokeSubscriptionRequest extends AgentTeamTopicRevokeSubscriptionRequest {
  readonly actor: AgentTeamHumanActor
}

export interface AgentTeamAuthorizedThreadFavoriteSetRequest extends AgentTeamThreadFavoriteSetRequest {
  readonly actor: AgentTeamHumanActor
}

export interface AgentTeamAuthorizedWatchMemberRequest extends AgentTeamWatchMemberRequest {
  readonly actor: AgentTeamMemberActor
}

export interface AgentTeamAuthorizedUnwatchMemberRequest extends AgentTeamUnwatchMemberRequest {
  readonly actor: AgentTeamMemberActor
}

/** Construction hooks used to make durable operation creation deterministic in tests. */
export interface AgentTeamLedgerOptions {
  readonly operationId?: () => AgentTeamOperationId
  readonly occurredAt?: () => string
  readonly ref?: (kind: 'channel' | 'message' | 'task' | 'thread' | 'claim' | 'entry' | 'activity' | 'interrupt' | 'watch') => string
  /**
   * Single-writer fence (see ledger-fence.ts): consulted before every queued
   * ledger call. A false answer means another host claimed the ledger's write
   * authority, so this instance marks itself superseded and refuses further
   * calls instead of interleaving a fork. Absent means an unfenced ledger,
   * which is every in-process test and any host that does not wire the fence.
   */
  readonly ownsAuthority?: () => Promise<boolean>
}

/** Internal append result indicating whether this call committed a new record. */
export interface AgentTeamLedgerResult<T> {
  readonly value: T
  readonly committed: boolean
}

/**
 * Outcome of one Thread read. A read that committed always carries the receipt
 * of the operation it wrote; a read that committed nothing — an already-read
 * Thread — answers with the current picture instead, and only a retry of a
 * read that did commit still carries that original receipt.
 */
export type AgentTeamThreadReadOutcome =
  | { readonly value: AgentTeamThreadReadResult & { readonly receipt: AgentTeamOperationReceipt }; readonly committed: true }
  | { readonly value: AgentTeamThreadReadResult; readonly committed: false }

interface AgentTeamDurableMemberResult {
  readonly receipt: AgentTeamOperationReceipt
  readonly member: AgentTeamAgentMember
}

export type { AgentTeamDurableMemberResult }

interface Confirmation {
  readonly actor: AgentTeamMemberId
  readonly workspaceId: WorkspaceId
  readonly channelRef: AgentTeamChannelRef
  readonly taskRef?: AgentTeamTaskRef
  readonly threadRef?: AgentTeamThreadRef
  readonly body: string
  readonly recipients: readonly AgentTeamMemberId[]
  /** Whether each recipient was following when confirmation was issued. */
  readonly attention: readonly boolean[]
  readonly memberStates: readonly AgentTeamAgentMember['state'][]
}

/**
 * Everything one Thread read durably claims, plus the projection state the
 * picture derivation needs. `unread` and `attentionBefore` are derivation
 * inputs, not durable content: the receipt written to the ledger is the
 * watermark, the Inbox delta and the Thread they belong to.
 */
interface PreparedReadReceipt {
  readonly task?: AgentTeamTask | undefined
  readonly thread: AgentTeamThread
  readonly unread: readonly AgentTeamThreadReadFact[]
  readonly attentionBefore?: AgentTeamThreadAttention | undefined
  readonly readThroughSequence: number
  readonly attention?: AgentTeamThreadAttention | undefined
  readonly consumedDirectMarkers: readonly AgentTeamDirectMarker[]
  readonly inbox: AgentTeamInboxDelta
}

interface PreparedRead extends PreparedReadReceipt {
  readonly claims: readonly AgentTeamClaim[]
  readonly anchor: AgentTeamMessage
  readonly anchorMentions: readonly AgentTeamMemberId[]
  readonly facts: readonly AgentTeamThreadReadFact[]
  readonly remainingUnreadCount: number
  readonly earlierFactCount: number
}

interface AgentTeamRecipientMessage {
  readonly kind: 'message' | 'dm'
  readonly ref: AgentTeamMessageRef | AgentTeamOperationId
  readonly sequence: number
  readonly occurredAt: string
}

interface Projection {
  readonly byRequest: Map<AgentTeamRequestId, AgentTeamOperation>
  readonly byOperation: Map<AgentTeamOperationId, AgentTeamOperation>
  readonly ordered: AgentTeamOperation[]
  readonly channels: Map<AgentTeamChannelRef, AgentTeamChannel>
  readonly members: Map<AgentTeamMemberId, AgentTeamAgentMember>
  /** Member ↔ Workspace participation relation: the Workspace authorization set, seeded by member-added with the Member's default Workspace. */
  readonly participations: Map<AgentTeamMemberId, Set<WorkspaceId>>
  readonly memberships: Map<AgentTeamChannelRef, Set<AgentTeamMemberId>>
  readonly claims: Map<AgentTeamClaimRef, AgentTeamClaim>
  readonly tasks: Map<AgentTeamTaskRef, AgentTeamTask>
  readonly threads: Map<AgentTeamThreadRef, AgentTeamThread>
  readonly attention: Map<string, AgentTeamThreadAttention>
  readonly directMarkers: Map<string, AgentTeamDirectMarker>
  readonly activityMarkers: Map<string, AgentTeamActivityMarker>
  /** Derived read indexes; rebuilt by replay, never a second durable authority. */
  readonly orderedFacts: AgentTeamThreadFact[]
  readonly factsByThread: Map<AgentTeamThreadRef, AgentTeamThreadFact[]>
  /** Owning Channel of each Thread, established by the anchor Message and immutable afterwards. */
  readonly channelRefByThread: Map<AgentTeamThreadRef, AgentTeamChannelRef>
  /** Structured mention refs per Message, derived from the originating send operations. */
  readonly mentionsByMessage: Map<AgentTeamMessageRef, readonly AgentTeamMemberId[]>
  /** Historical delivered Messages and DMs per recipient, in ledger order; independent of later reads and unfollows. */
  readonly messagesByRecipient: Map<AgentTeamMemberId, AgentTeamRecipientMessage[]>
  /** Reverse delivery index used to render actual archive recipients and remove deleted Message facts. */
  readonly recipientsByMessage: Map<AgentTeamMessageRef, readonly AgentTeamMemberId[]>
  readonly messageCountByThread: Map<AgentTeamThreadRef, number>
  /** Ref index over the Message facts, written by `appendMessageFact` alone. */
  readonly messagesByRef: Map<AgentTeamMessageRef, AgentTeamMessage>
  /** Latest Message per Thread and each Message's nearest earlier other-author target. */
  readonly lastMessageByThread: Map<AgentTeamThreadRef, AgentTeamMessageRef>
  readonly replyTargetByMessage: Map<AgentTeamMessageRef, AgentTeamMessageRef>
  readonly attentionByThread: Map<AgentTeamThreadRef, Set<AgentTeamMemberId>>
  /** Latest retired Session id per Member, from the most recent renewal or rollover record. */
  readonly previousSessions: Map<AgentTeamMemberId, SessionId>
  /** Latest rollover seed envelope per Member, keyed to its target Session; absent on fresh rollovers and renewals. */
  readonly rolloverSeeds: Map<AgentTeamMemberId, { readonly targetSessionId: SessionId; readonly sourceSessionId: SessionId; readonly sourceThroughSeq: SessionLogOffset; readonly checkpointRef: AgentTeamContextCheckpointRef }>
  /** Pending interrupted sessions awaiting continuation, keyed by ref; the per-Member stack order is `interruptsByMember`. */
  readonly interrupts: Map<AgentTeamInterruptRef, AgentTeamMemberInterrupt>
  /** One Member's pending interrupt refs, oldest recorded first; the resume order is this list reversed. */
  readonly interruptsByMember: Map<AgentTeamMemberId, AgentTeamInterruptRef[]>
  /** Top-level anchor Message per Thread; the first topLevel Message wins, like the linear scan it replaces. */
  readonly anchorByThread: Map<AgentTeamThreadRef, AgentTeamMessage>
  /** Display ordinal per Task, in per-Channel creation order; workspace filtering happens at read time. */
  readonly taskNumberByTask: Map<AgentTeamTaskRef, number>
  readonly taskCountByChannel: Map<AgentTeamChannelRef, number>
  /** Threads each Member follows — the reverse of attentionByThread, for per-reader Inbox candidates. */
  readonly attentionThreadsByMember: Map<AgentTeamMemberId, Set<AgentTeamThreadRef>>
  /** Threads each Member has written a Message in; participation is what the recent slice admits. */
  readonly threadsByWriter: Map<AgentTeamMemberId, Set<AgentTeamThreadRef>>
  /** Direct markers bucketed per recipient Member and Thread, kept sorted by sequence. */
  readonly directMarkersByMember: Map<AgentTeamMemberId, Map<AgentTeamThreadRef, AgentTeamDirectMarker[]>>
  /** Activity markers bucketed per recipient Member and Thread, kept sorted by sequence. */
  readonly activityMarkersByMember: Map<AgentTeamMemberId, Map<AgentTeamThreadRef, AgentTeamActivityMarker[]>>
  /** Replay-order Attention observations per Thread, appended by committed Inbox deltas only. */
  readonly observationsByThread: Map<AgentTeamThreadRef, AgentTeamAttentionObservation[]>
  /** Active leader watches, keyed by watch ref; the pair index below enforces one watch per leader/target pair. */
  readonly watches: Map<AgentTeamMemberWatchRef, AgentTeamMemberWatch>
  /** One watch per (leader, target, Workspace): the pair index a second start retunes instead of duplicating. */
  readonly watchByPair: Map<string, AgentTeamMemberWatchRef>
  /** Per-Member private task queues, keyed like `watchByPair` (member, Workspace); execution order is array order. */
  readonly queues: Map<string, AgentTeamQueueEntry[]>
  /** Task occupancy index: the Member whose queue references each queued Task. One Task sits in at most one queue. */
  readonly queueByTask: Map<AgentTeamTaskRef, AgentTeamMemberId>
  /** The durable question analyses, keyed by the analyzed Human Message. */
  readonly questionAnalysesByMessage: Map<AgentTeamMessageRef, AgentTeamQuestionAnalyzedOperation>
  /** Current Member-global Topic subscriptions, derived from the operation log. */
  readonly topicSubscriptions: Map<AgentTeamTopicName, Map<AgentTeamMemberId, AgentTeamTopicSubscription>>
  /** Immutable Topic broadcasts and their per-topic ledger ordering. */
  readonly topicBroadcasts: Map<AgentTeamTopicBroadcastId, AgentTeamTopicBroadcast>
  readonly topicBroadcastIdsByName: Map<AgentTeamTopicName, readonly AgentTeamTopicBroadcastId[]>
  /** Frozen recipient deliveries per Member, independent of later unsubscribe. */
  readonly memberTopicBroadcasts: Map<AgentTeamMemberId, readonly AgentTeamTopicBroadcast[]>
  /** Private monotonic Topic consumption cursor per Member. */
  readonly topicCursors: Map<AgentTeamMemberId, AgentTeamTopicCursor>
  /** Human-private Thread favorites per starring Member, keyed by favorited Thread; rebuilt by replay. */
  readonly threadFavorites: Map<AgentTeamMemberId, Map<AgentTeamThreadRef, AgentTeamThreadFavoriteMark>>
}

/** Minimal replay-time Attention observation; the read projection adds the current Task ref. */
interface AgentTeamAttentionObservation {
  readonly sequence: number
  readonly memberId: AgentTeamMemberId
  readonly action: 'follow' | 'unfollow'
}

/** Minimal replay-time favorite mark; the read projection enriches it with Channel and Task context. */
interface AgentTeamThreadFavoriteMark {
  readonly favoritedAt: string
  readonly sequence: number
}

function emptyProjection(): Projection {
  return { byRequest: new Map(), byOperation: new Map(), ordered: [], channels: new Map(), members: new Map(), participations: new Map(), memberships: new Map(),
    claims: new Map(), tasks: new Map(), threads: new Map(), attention: new Map(), directMarkers: new Map(), activityMarkers: new Map(),
    orderedFacts: [], factsByThread: new Map(), channelRefByThread: new Map(), mentionsByMessage: new Map(), messageCountByThread: new Map(),
    messagesByRef: new Map(), lastMessageByThread: new Map(), replyTargetByMessage: new Map(),
    messagesByRecipient: new Map(), recipientsByMessage: new Map(),
    attentionByThread: new Map(), previousSessions: new Map(), rolloverSeeds: new Map(),
    interrupts: new Map(), interruptsByMember: new Map(),
    anchorByThread: new Map(), taskNumberByTask: new Map(), taskCountByChannel: new Map(), attentionThreadsByMember: new Map(),
    threadsByWriter: new Map(),
    directMarkersByMember: new Map(), activityMarkersByMember: new Map(), observationsByThread: new Map(),
    watches: new Map(), watchByPair: new Map(), queues: new Map(), queueByTask: new Map(), questionAnalysesByMessage: new Map(),
    topicSubscriptions: new Map(), topicBroadcasts: new Map(), topicBroadcastIdsByName: new Map(), memberTopicBroadcasts: new Map(), topicCursors: new Map<AgentTeamMemberId, AgentTeamTopicCursor>(),
    threadFavorites: new Map<AgentTeamMemberId, Map<AgentTeamThreadRef, AgentTeamThreadFavoriteMark>>() }
}

/**
 * Identity of one leader/target/Workspace watch slot. A leader retunes its
 * standing watch through the same slot rather than stacking a second one, so
 * the pair — not the watch ref — is what the projection indexes.
 */
function memberWatchPairKey(leaderMemberId: AgentTeamMemberId, memberId: AgentTeamMemberId, workspaceId: WorkspaceId): string {
  return `${leaderMemberId}\u0000${memberId}\u0000${workspaceId}`
}

/**
 * Identity of one Member/Workspace queue slot. A Member walks one ordered
 * queue per Workspace it participates in, so the pair — not the entries — is
 * what the projection indexes.
 */
function memberQueueKey(memberId: AgentTeamMemberId, workspaceId: WorkspaceId): string {
  return `${memberId}\u0000${workspaceId}`
}

/**
 * FNV-1a over one string, as an unsigned 32-bit digest. The ledger must never
 * draw on ambient randomness — every committed fact has to re-derive
 * identically on retry and replay — so pseudo-random picks (the departed-
 * mention delegate) hash a stable input instead.
 */
function fnv1a(value: string): number {
  let hash = 0x811c9dc5
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193)
  }
  return hash >>> 0
}

/** Exhaustiveness guard for the closed operation union: adding a kind must update every dispatch. */
function assertUnhandledKind(operation: never): never {
  throw new Error(`agent-team ledger does not handle operation kind '${(operation as AgentTeamOperation).kind}'`)
}

/**
 * Opening-line preview for a Human Inbox row: the Thread anchor's first line,
 * trimmed, then capped at 120 characters with an explicit mark — the same bound
 * the Thread page applies to its Task title, so the row and the page it opens
 * never disagree about what a Thread is about.
 */
function boundedInboxPreview(body: string): string {
  const firstLine = body.split('\n', 1)[0]?.trim() ?? ''
  return firstLine.length > 120 ? `${firstLine.slice(0, 119)}…` : firstLine
}

/**
 * The one tombstone behind every recalled-instruction render: after a recall the
 * body survives in the ledger for audit only, so every derived surface —
 * directory subjects, inbox gists, model-facing fact lines — shows this instead
 * of the withdrawn text. Exported because the model-facing tool renders from the
 * same constant rather than coining its own.
 */
export const AGENT_TEAM_RECALLED_BODY_TOMBSTONE = '[instruction withdrawn by the user]'

/** Bounded preview of a Thread anchor's body, collapsing to the tombstone once the Human recalled that anchor. */
function boundedAnchorPreview(anchor: AgentTeamMessage): string {
  return anchor.recalledAt === undefined ? boundedInboxPreview(anchor.body) : AGENT_TEAM_RECALLED_BODY_TOMBSTONE
}

/**
 * The excerpt a search row shows: the first body line carrying the needle,
 * trimmed and capped at the same 120-character bound every other preview uses,
 * so a hit is quoted exactly as the row's own excerpt would render it.
 */
function boundedMatchExcerpt(body: string, needle: string): string {
  for (const line of body.split('\n')) {
    const trimmed = line.trim()
    if (trimmed.toLowerCase().includes(needle)) return trimmed.length > 120 ? `${trimmed.slice(0, 119)}…` : trimmed
  }
  return boundedInboxPreview(body)
}

/**
 * Whether a Human-addressed Message asks the Human for a call — the phrase
 * test behind the row's 待你决策 chip. Naming the Human alone is not a
 * decision request: reports, notices and CC-style mentions light the unread
 * badge, never this chip. The list is deliberately conservative — bare
 * decision nouns (决策/批准/验收, decision/approve/your call) plus
 * same-sentence request shapes (请…确认, 需要…决定, awaiting your review) —
 * because this is a deterministic coarse filter over facts only; the semantic
 * judge is the Thread digest, which reads the whole transcript when the panel
 * opens and asks the decision there.
 */
const HUMAN_DECISION_ASKS: readonly RegExp[] = [
  /决策|定夺|拍板|批准|审批|否决|验收|是否/,
  /请[^。！？!?]{0,12}(决定|确认|选择|答复)/,
  /需要[^。！？!?]{0,12}(决定|确认|选择|批准)/,
  /等待?你?[^。！？!?]{0,12}(决定|决策|确认|验收|答复)/,
  /待[^。！？!?]{0,8}(确认|验收|决定|决策)/,
  /\b(decision|decide|approve|approval|confirm|acceptance|veto|your call)\b|sign[- ]?off|awaiting[ a-z]{0,10}(decision|confirmation|review|acceptance|call)/i,
]

function namesHumanDecisionAsk(body: string): boolean {
  return HUMAN_DECISION_ASKS.some(pattern => pattern.test(body))
}

/**
 * Chip title for a resolved Thread ref: the same opening-line gist as the
 * Inbox preview, but capped at 40 characters — a chip shares its line with
 * prose, so the 120-character row bound would crowd the message out.
 */
function boundedThreadTitle(body: string): string {
  const firstLine = body.split('\n', 1)[0]?.trim() ?? ''
  return firstLine.length > 40 ? `${firstLine.slice(0, 39)}…` : firstLine
}

/**
 * How many Threads one Workspace's 「最近活跃」 slice may carry. It bounds what
 * the Host hands over, not what the reader sees: the Client merges every
 * visible Workspace's slice and trims the merged list to its own visible bound
 * (`RECENT_ROWS_LIMIT`), which must stay at or below this one so no Workspace
 * is cut short before the merge. The unread slice keeps its own `limit`
 * request field.
 */
const RECENT_INBOX_LIMIT = 10

/**
 * Whether one operation's Inbox delta would change nothing. A read that finds
 * no unread fact for its reader and no marker to consume produces exactly this
 * delta, which is why such a read is a no-op rather than a durable operation.
 */
function isEmptyInboxDelta(delta: AgentTeamInboxDelta): boolean {
  return delta.attention.set.length === 0 && delta.attention.removed.length === 0
    && delta.directMarkers.added.length === 0 && delta.directMarkers.removed.length === 0
    && delta.activityMarkers.added.length === 0 && delta.activityMarkers.removed.length === 0
}

/**
 * Which of the two durable Thread-read forms one record holds. Both schemas are
 * strict and structurally disjoint — only the pre-receipt snapshot carries the
 * Thread picture — so `thread` decides it for every stored record.
 */
export function isThreadReadSnapshot(data: AgentTeamThreadReadData): data is AgentTeamThreadReadSnapshot {
  return 'thread' in data
}

/** The Thread and optional Task one read targeted, whichever form the record holds. */
export function threadReadTargetOf(data: AgentTeamThreadReadData): { readonly threadRef: AgentTeamThreadRef; readonly taskRef?: AgentTeamTaskRef | undefined } {
  return isThreadReadSnapshot(data)
    ? { threadRef: data.thread.threadRef, ...(data.task === undefined ? {} : { taskRef: data.task.taskRef }) }
    : { threadRef: data.threadRef, ...(data.taskRef === undefined ? {} : { taskRef: data.taskRef }) }
}

/** Deep-freeze a Member capability overlay; absent stays absent. */
function freezeCapabilities(capabilities: AgentTeamMemberCapabilities | undefined): { capabilities?: AgentTeamMemberCapabilities } {
  if (capabilities === undefined) return {}
  const freezeAllow = (allow: readonly string[] | undefined): { allow?: readonly string[] } =>
    allow === undefined ? {} : { allow: Object.freeze([...allow]) }
  return {
    capabilities: Object.freeze({
      ...(capabilities.tools === undefined ? {} : { tools: Object.freeze(freezeAllow(capabilities.tools.allow)) }),
      ...(capabilities.skills === undefined ? {} : { skills: Object.freeze(freezeAllow(capabilities.skills.allow)) }),
    }),
  }
}

/** Deep-freeze a Member prompt profile; absent stays absent. */
function freezePromptProfile(prompt: AgentTeamMemberPromptProfile | undefined): { prompt?: AgentTeamMemberPromptProfile } {
  if (prompt === undefined) return {}
  return {
    prompt: Object.freeze({
      ...(prompt.droppedSections === undefined ? {} : { droppedSections: Object.freeze([...prompt.droppedSections]) }),
      ...(prompt.customPrompt === undefined ? {} : { customPrompt: prompt.customPrompt }),
      ...(prompt.autoPrune === undefined ? {} : { autoPrune: prompt.autoPrune }),
      ...(prompt.autoExecutePrune === undefined ? {} : { autoExecutePrune: prompt.autoExecutePrune }),
    }),
  }
}

/** Deep-freeze one window recurrence; the weekday list freezes with it. */
function freezeScheduleRecurrence(recurrence: AgentTeamScheduleRecurrence): AgentTeamScheduleRecurrence {
  switch (recurrence.kind) {
    case 'daily':
      return Object.freeze({ kind: 'daily' })
    case 'workdays':
      return Object.freeze({ kind: 'workdays' })
    case 'everyDays':
      return Object.freeze({ kind: 'everyDays', intervalDays: recurrence.intervalDays, anchorDate: recurrence.anchorDate })
    case 'weekly':
      return Object.freeze({ kind: 'weekly', weekdays: Object.freeze([...recurrence.weekdays]) })
    case 'monthly':
      return Object.freeze({ kind: 'monthly', dayOfMonth: recurrence.dayOfMonth })
    case 'yearly':
      return Object.freeze({ kind: 'yearly', month: recurrence.month, day: recurrence.day })
  }
  // The commit gate rejects anything outside the declared kinds before a
  // freeze can run; a fall-through here would store a parameterless
  // recurrence instead of failing loudly.
  throw new Error('cannot freeze a recurrence whose kind is not one of the declared six')
}

/** Deep-freeze a Member model schedule overlay; absent stays absent. */
function freezeModelSchedule(schedule: AgentTeamMemberModelSchedule | undefined): { modelSchedule?: AgentTeamMemberModelSchedule } {
  if (schedule === undefined) return {}
  return {
    modelSchedule: Object.freeze({
      enabled: schedule.enabled,
      windows: Object.freeze(schedule.windows.map(window => Object.freeze({
        start: window.start,
        end: window.end,
        selection: Object.freeze({ ...window.selection }),
        ...(window.recurrence === undefined ? {} : { recurrence: freezeScheduleRecurrence(window.recurrence) }),
      }))),
    }),
  }
}

/** Deep-freeze a Member stop schedule overlay; absent stays absent. */
function freezeStopSchedule(schedule: AgentTeamMemberStopSchedule | undefined): { stopSchedule?: AgentTeamMemberStopSchedule } {
  if (schedule === undefined) return {}
  return {
    stopSchedule: Object.freeze({
      enabled: schedule.enabled,
      windows: Object.freeze(schedule.windows.map(window => Object.freeze({
        start: window.start,
        end: window.end,
        ...(window.recurrence === undefined ? {} : { recurrence: freezeScheduleRecurrence(window.recurrence) }),
      }))),
    }),
  }
}

/** The custom role paragraph is bounded in UTF-8 bytes, so CJK prose costs what it ships. */
const MEMBER_PROMPT_MAX_BYTES = 8192

/** One shared encoder: the commit rule, its diagnostics, and retries measure identically. */
const promptBytes = new TextEncoder()

function customPromptByteLength(text: string): number {
  return promptBytes.encode(text).length
}

/**
 * Normalize one Remote-supplied prompt profile for storage: a whitespace-only
 * custom paragraph is the empty paragraph and stores as an absent field, so
 * "no paragraph" has one durable representation. The other subfields ride
 * verbatim; a profile left without any field stores as absent. The
 * whitespace→absent rule is mirrored — never varied — by the runtime
 * registration guard (member-runtime.ts) and the Client dialog mapping
 * (TeamMemberEditor.tsx); this ledger rule is the authority.
 */
function normalizePromptProfile(prompt: AgentTeamMemberPromptProfile | undefined): AgentTeamMemberPromptProfile | undefined {
  if (prompt === undefined) return undefined
  const normalized = {
    ...(prompt.droppedSections === undefined ? {} : { droppedSections: prompt.droppedSections }),
    ...(prompt.customPrompt === undefined || prompt.customPrompt.trim() === '' ? {} : { customPrompt: prompt.customPrompt }),
    ...(prompt.autoPrune === undefined ? {} : { autoPrune: prompt.autoPrune }),
    ...(prompt.autoExecutePrune === undefined ? {} : { autoExecutePrune: prompt.autoExecutePrune }),
  }
  return Object.keys(normalized).length === 0 ? undefined : normalized
}

/** Replay and append logic behind the Agent Team service interface. */
export class AgentTeamLedger {
  /** Live projection; record validation replays build independent Projection values instead. */
  private readonly state: Projection = emptyProjection()
  private readonly confirmations = new Map<AgentTeamConfirmationToken, Confirmation>()
  private readonly createOperationId: () => AgentTeamOperationId
  private readonly createOccurredAt: () => string
  private readonly createRef: (kind: 'channel' | 'message' | 'task' | 'thread' | 'claim' | 'entry' | 'activity' | 'interrupt' | 'watch') => string
  private operationTail: Promise<void> = Promise.resolve()
  /**
   * Runtime human display name. Durable identity stays `member:human`; only
   * the handle read by @ matching and handle-uniqueness follows this value.
   * The Host syncs it from the `agent-team-human` settings namespace; the
   * ledger never persists it, so a rename affects only later resolutions.
   */
  private humanHandle: string = AGENT_TEAM_HUMAN_HANDLE
  /**
   * Head of the durable records the constructor's record-level replay
   * validated, adoptable once by the invariant mount. See `validateAtMount`.
   */
  private bootValidation: { readonly records: number; readonly lastSequence: number; readonly lastOperationId: AgentTeamOperationId | null } | undefined
  /**
   * Sequence of the newest committed record that invalidated the shared
   * projection — the durable position the Client's change cursors compare
   * against, rebuilt by replay like every other index.
   *
   * Records whose commit is private read progress or audit-only
   * (`changeScopesOf` derives no scope for them) never move it, so one
   * Member's Thread read cannot make a parked Client believe that something it
   * watches changed. Being a ledger position rather than a process counter, it
   * also stays monotone across a restart.
   */
  private projectionVersion = 0
  /**
   * Committed-operation count per Workspace, maintained incrementally on every
   * live apply and rebuilt by replay. It is written only when `applyTo` targets
   * the live state, so a record-validation scratch projection never disturbs it.
   * The idle-continuation watcher compares it between passes to tell whether a
   * single Workspace's own activity reset its quiet hold — the global position
   * cannot, because any other Workspace's writes move that too.
   */
  private readonly workspacePositionCache = new Map<WorkspaceId, number>()

  private readonly ownsAuthority: (() => Promise<boolean>) | undefined
  /** Latched once the fence answers false: later calls fail without re-reading the lock. */
  private authorityLost = false

  constructor(
    private readonly table: KvTable<AgentTeamOperationId, AgentTeamOperation>,
    options: AgentTeamLedgerOptions = {},
  ) {
    this.createOperationId = options.operationId ?? (() => `operation:${randomUUID()}` as AgentTeamOperationId)
    this.createOccurredAt = options.occurredAt ?? (() => new Date().toISOString())
    this.createRef = options.ref ?? (kind => `${kind}:${randomUUID()}`)
    this.ownsAuthority = options.ownsAuthority
    this.replay()
    const head = this.state.ordered.at(-1)
    this.bootValidation = Object.freeze({
      records: this.state.ordered.length,
      lastSequence: head?.sequence ?? 0,
      lastOperationId: head?.operationId ?? null,
    })
  }

  /** Current human display name for @ matching and uniqueness checks. */
  humanDisplayHandle(): string {
    return this.humanHandle
  }

  /**
   * Sync the runtime human display name from Host settings. Never persisted:
   * a rename affects only later @ resolutions and handle checks.
   */
  setHumanDisplayHandle(handle: string): void {
    const name = handle.normalize('NFKC').trim()
    if (name !== '') this.humanHandle = name
  }

  initialize(request: AgentTeamInitializeRequest = {
    requestId: AGENT_TEAM_INITIALIZE_REQUEST_ID,
    actor: HUMAN_ACTOR,
    humanMemberId: AGENT_TEAM_HUMAN_MEMBER_ID,
  }): Promise<AgentTeamLedgerResult<AgentTeamOperationReceipt>> {
    return this.enqueue(async () => {
      const existing = this.state.byRequest.get(request.requestId)
      if (existing !== undefined) {
        this.assertSameInitialization(existing, request)
        return this.resolved(this.receipt(existing))
      }
      if (this.state.ordered.length !== 0) throw new Error('agent-team ledger has operations but no initialization request')
      const operation: AgentTeamInitializedOperation = Object.freeze({
        sequence: 1,
        operationId: this.createOperationId(),
        requestId: request.requestId,
        occurredAt: this.createOccurredAt(),
        actor: Object.freeze({ ...request.actor }),
        previousOperationId: null,
        kind: 'team/initialized',
        data: Object.freeze({ humanMemberId: request.humanMemberId }),
      })
      await this.table.put(operation.operationId, operation)
      this.apply(operation)
      return this.committed(this.receipt(operation))
    })
  }

  createChannel(request: AgentTeamAuthorizedCreateChannelRequest): Promise<AgentTeamLedgerResult<AgentTeamCreateChannelResult>> {
    return this.enqueue(async () => {
      const existing = this.state.byRequest.get(request.requestId)
      if (existing !== undefined) {
        this.assertSameChannelCreation(existing, request, this.normalizeUnique(request.memberIds, 'initial Channel members'))
        return this.resolved(this.channelResult(existing))
      }
      this.assertHumanActor(request.actor)
      const name = request.name.trim()
      const description = request.description.trim()
      if (name === '') throw new Error('channel name must not be empty')
      const memberIds = this.normalizeUnique(request.memberIds, 'initial Channel members')
      for (const memberId of memberIds) this.assertJoinableMember(request.workspaceId, memberId)
      const sequence = this.nextSequence()
      const channel: AgentTeamChannel = Object.freeze({
        channelRef: this.ref('channel'), workspaceId: request.workspaceId, name, description, createdAtSequence: sequence, state: 'active' as const,
      })
      const operation: AgentTeamChannelCreatedOperation = Object.freeze({
        ...this.operationBase(request, sequence), kind: 'team/channel-created',
        data: Object.freeze({ workspaceId: request.workspaceId, channel, memberIds }),
      })
      await this.table.put(operation.operationId, operation)
      this.apply(operation)
      return this.committed(this.channelResult(operation))
    })
  }

  /** Human rename of one Channel's display facts; identity refs are immutable. */
  updateChannel(request: AgentTeamAuthorizedUpdateChannelRequest): Promise<AgentTeamLedgerResult<AgentTeamUpdateChannelResult>> {
    return this.enqueue(async () => {
      const existing = this.state.byRequest.get(request.requestId)
      if (existing !== undefined) {
        this.assertSameChannelUpdate(existing, request)
        return this.resolved(this.channelUpdateResult(existing))
      }
      this.assertHumanActor(request.actor)
      const name = request.name.trim()
      const description = request.description.trim()
      if (name === '') throw new Error('channel name must not be empty')
      const channel = Object.freeze({ ...this.requireActiveChannel(request.workspaceId, request.channelRef), name, description })
      const operation: AgentTeamChannelUpdatedOperation = Object.freeze({
        ...this.operationBase(request, this.nextSequence()), kind: 'team/channel-updated',
        data: Object.freeze({ workspaceId: request.workspaceId, channel }),
      })
      await this.table.put(operation.operationId, operation)
      this.apply(operation)
      return this.committed(this.channelUpdateResult(operation))
    })
  }

  addMember(request: AgentTeamAuthorizedAddMemberRequest): Promise<AgentTeamLedgerResult<AgentTeamDurableMemberResult>> {
    return this.enqueue(async () => {
      const existing = this.state.byRequest.get(request.requestId)
      if (existing !== undefined) {
        this.assertSameMemberAdd(existing, request)
        return this.resolved(this.memberResult(existing))
      }
      this.assertHumanActor(request.actor)
      const handle = request.handle.trim()
      const description = request.description.trim()
      const presetId = request.presetId.trim()
      if (handle === '') throw new Error('member handle must not be empty')
      if (presetId === '') throw new Error('member preset must not be empty')
      // Description and initial Channels are optional: a Member with neither is
      // still drivable through its DM view, and joins Channels later.
      const channelRefs = this.normalizeUnique(request.channelRefs, 'initial Member Channels')
      for (const channelRef of channelRefs) this.requireActiveChannel(request.workspaceId, channelRef)
      this.assertHandleAvailable(request.workspaceId, handle)
      this.assertModelSelection(request.member.model)
      this.assertModelSelection(request.member.compressionModel)
      this.assertDecisionModelProfileRef(request.member.decisionModel)
      this.assertModelSchedule(request.member.modelSchedule)
      if (request.member.capabilityScore !== undefined) this.assertCapabilityScore(request.member.capabilityScore)
      this.assertCapabilities(request.member.capabilities)
      this.assertContextControl(request.member.contextStartPolicy, request.member.contextWindow, request.member.compactionHintRatio, request.member.forcedCompactionRatio)
      this.assertPromptProfile(request.member.prompt)
      // The request's raw prompt must not ride the identity spread: a blank
      // paragraph normalizes to an absent field, and the profile spread below
      // cannot remove a key the identity spread already planted.
      const { prompt: _requestPrompt, modelSchedule: _requestSchedule, ...requestMemberWithoutPrompt } = request.member
      this.assertModelFallbacks(request.member.modelFallbacks, request.member.model)
      const member = Object.freeze({
        ...requestMemberWithoutPrompt, handle, description, presetId, state: 'enabled' as const,
        ...(request.member.model === undefined ? {} : { model: Object.freeze({ ...request.member.model }) }),
        ...(request.member.modelFallbacks === undefined || request.member.modelFallbacks.length === 0 ? {} : { modelFallbacks: Object.freeze(request.member.modelFallbacks.map(fallback => Object.freeze({ ...fallback }))) }),
        ...(request.member.compressionModel === undefined ? {} : { compressionModel: Object.freeze({ ...request.member.compressionModel }) }),
        ...(request.member.decisionModel === undefined ? {} : { decisionModel: request.member.decisionModel }),
        ...freezeModelSchedule(request.member.modelSchedule),
        ...freezeCapabilities(request.member.capabilities),
        ...freezePromptProfile(normalizePromptProfile(request.member.prompt)),
        ...(request.member.contextStartPolicy === undefined ? {} : { contextStartPolicy: request.member.contextStartPolicy }),
        ...(request.member.contextWindow === undefined ? {} : { contextWindow: request.member.contextWindow }),
      })
      const operation: AgentTeamMemberAddedOperation = Object.freeze({
        ...this.operationBase(request, this.nextSequence()), kind: 'team/member-added',
        data: Object.freeze({ member, channelRefs }),
      })
      await this.table.put(operation.operationId, operation)
      this.apply(operation)
      return this.committed(this.memberResult(operation))
    })
  }

  /** Human edit of one Member's mutable facts; identity, preset, and lifecycle state are preserved. */
  updateMember(request: AgentTeamAuthorizedUpdateMemberRequest): Promise<AgentTeamLedgerResult<AgentTeamDurableMemberResult>> {
    return this.enqueue(async () => {
      const existing = this.state.byRequest.get(request.requestId)
      if (existing !== undefined) {
        this.assertSameMemberUpdate(existing, request)
        return this.resolved(this.memberResult(existing))
      }
      this.assertHumanActor(request.actor)
      const prior = this.requireMember(request.memberId)
      if (prior.state === 'inactive') throw new Error(`Agent Member '${prior.memberId}' is inactive and can no longer be edited`)
      if (prior.state === 'archived') throw new Error(`Agent Member '${prior.memberId}' is archived and can no longer be edited`)
      const handle = request.handle.trim()
      const description = request.description.trim()
      if (handle === '') throw new Error('member handle must not be empty')
      if (handle !== prior.handle) for (const workspaceId of this.workspacesOf(prior.memberId)) this.assertHandleAvailable(workspaceId, handle, prior.memberId)
      this.assertModelSelection(request.model)
      this.assertModelSelection(request.compressionModel)
      this.assertDecisionModelProfileRef(request.decisionModel)
      this.assertModelFallbacks(request.modelFallbacks, request.model)
      this.assertModelSchedule(request.modelSchedule)
      this.assertStopSchedule(request.stopSchedule)
      this.assertCapabilities(request.capabilities)
      this.assertContextControl(request.contextStartPolicy, request.contextWindow, request.compactionHintRatio, request.forcedCompactionRatio)
      this.assertPromptProfile(request.prompt)
      if (request.capabilityScore !== undefined && request.capabilityScore !== null) this.assertCapabilityScore(request.capabilityScore)
      // An absent model or capabilities field must CLEAR any override
      // (inherit the Host default / full standard capability surface);
      // spreading `prior` verbatim would silently keep the pinned value.
      // `scheduledModel` deliberately stays on the identity spread: a Human
      // edit never moves the schedule-applied route — the monitor owns that
      // field, and its next pass reconciles it against the edited intent.
      // The capability rating and the assessment switch keep the stored
      // value when omitted (like `leader`): the Leader's `team_rate` and the
      // automatic assessment write the same fields, and an edit that does
      // not mention them must not wipe them.
      const { model: _priorModel, modelFallbacks: _priorFallbacks, compressionModel: _priorCompression, decisionModel: _priorDecision, modelSchedule: _priorSchedule, stopSchedule: _priorStopSchedule, capabilityScore: _priorScore, autoCapabilityAssessment: _priorAssessment, capabilities: _priorCapabilities, prompt: _priorPrompt, contextStartPolicy: _priorPolicy, contextWindow: _priorWindow, compactionHintRatio: _priorHintRatio, forcedCompactionRatio: _priorForceRatio, ...priorWithoutOverlays } = prior
      const nextScore = request.capabilityScore === undefined ? prior.capabilityScore
        : request.capabilityScore === null ? undefined
        : request.capabilityScore
      const member = Object.freeze({
        ...priorWithoutOverlays, handle, description,
        ...(request.model === undefined ? {} : { model: Object.freeze({ ...request.model }) }),
        ...(request.modelFallbacks === undefined || request.modelFallbacks.length === 0 ? {} : { modelFallbacks: Object.freeze(request.modelFallbacks.map(fallback => Object.freeze({ ...fallback }))) }),
        ...(request.compressionModel === undefined ? {} : { compressionModel: Object.freeze({ ...request.compressionModel }) }),
        ...(request.decisionModel === undefined ? {} : { decisionModel: request.decisionModel }),
        ...freezeModelSchedule(request.modelSchedule),
        ...freezeStopSchedule(request.stopSchedule),
        ...freezeCapabilities(request.capabilities),
        ...freezePromptProfile(normalizePromptProfile(request.prompt)),
        ...(request.contextStartPolicy === undefined ? {} : { contextStartPolicy: request.contextStartPolicy }),
        ...(request.contextWindow === undefined ? {} : { contextWindow: request.contextWindow }),
        ...(request.compactionHintRatio === undefined ? {} : { compactionHintRatio: request.compactionHintRatio }),
        ...(request.forcedCompactionRatio === undefined ? {} : { forcedCompactionRatio: request.forcedCompactionRatio }),
        ...(nextScore === undefined ? {} : { capabilityScore: nextScore }),
        ...(request.autoCapabilityAssessment === undefined ? {} : { autoCapabilityAssessment: request.autoCapabilityAssessment }),
        ...(request.leader === undefined ? {} : { leader: request.leader }),
      })
      const operation: AgentTeamMemberUpdatedOperation = Object.freeze({
        ...this.operationBase(request, this.nextSequence()), kind: 'team/member-updated',
        data: Object.freeze({ member }),
      })
      await this.table.put(operation.operationId, operation)
      this.apply(operation)
      return this.committed(this.memberResult(operation))
    })
  }

  /**
   * Move one Member's schedule-applied route. The model-schedule monitor
   * commits this when the effective route of the Member's `modelSchedule`
   * changes — at a window boundary, on a schedule edit the monitor notices,
   * or when the covering window lapses and the Member falls back to its
   * pinned model. This write only records the durable routing fact; the Host
   * applies it to the live Session through the context-renewal path (the
   * same reset the Human menu uses), so every route switch starts a fresh
   * generation activating on the new route.
   */
  scheduleMemberModel(request: AgentTeamAuthorizedScheduleMemberModelRequest): Promise<AgentTeamLedgerResult<AgentTeamDurableMemberResult>> {
    return this.enqueue(async () => {
      const existing = this.state.byRequest.get(request.requestId)
      if (existing !== undefined) {
        this.assertSameMemberModelScheduled(existing, request)
        return this.resolved(this.memberResult(existing))
      }
      this.assertHumanActor(request.actor)
      const prior = this.requireMember(request.memberId)
      if (prior.state !== 'enabled') throw new Error(`Agent Member '${prior.handle}' is ${prior.state}; only enabled Members carry a schedule route`)
      if (request.selection !== undefined) this.assertModelSelection(request.selection)
      const { scheduledModel: _priorScheduled, ...priorWithoutScheduled } = prior
      const member = Object.freeze({
        ...priorWithoutScheduled,
        ...(request.selection === undefined ? {} : { scheduledModel: Object.freeze({ ...request.selection }) }),
      })
      const operation: AgentTeamMemberModelScheduledOperation = Object.freeze({
        ...this.operationBase(request, this.nextSequence()), kind: 'team/member-model-scheduled',
        data: Object.freeze({ member }),
      })
      await this.table.put(operation.operationId, operation)
      this.apply(operation)
      return this.committed(this.memberResult(operation))
    })
  }

  /**
   * Move one Member's capability rating. The Human edit commits through
   * `updateMember`; this is the Leader-tool and automatic-assessment path —
   * the actor is either the Workspace's designated Leader (rating another
   * Member through `team_rate`, never itself) or the Human actor riding a
   * delegated Host automation. The write moves exactly the rating field.
   */
  changeMemberCapability(request: AgentTeamAuthorizedChangeMemberCapabilityRequest): Promise<AgentTeamLedgerResult<AgentTeamDurableMemberResult>> {
    return this.enqueue(async () => {
      const existing = this.state.byRequest.get(request.requestId)
      if (existing !== undefined) {
        this.assertSameMemberCapabilityChanged(existing, request)
        return this.resolved(this.memberResult(existing))
      }
      const target = this.requireMember(request.memberId)
      if (request.actor.kind === 'human') {
        this.assertHumanActor(request.actor)
      } else {
        const leader = this.assertWatchLeader(request.actor, request.workspaceId)
        if (leader.memberId === target.memberId) throw new Error('the Team Leader cannot rate itself')
        if (target.workspaceId !== request.workspaceId) throw new Error(`Agent Member '${target.handle}' is not in Workspace '${request.workspaceId}'`)
      }
      if (target.state !== 'enabled') throw new Error(`Agent Member '${target.handle}' is ${target.state}; only enabled Members carry a capability rating`)
      if (target.external === true) throw new Error(`Agent Member '${target.handle}' is virtual; capability ratings apply to Agents this Host runs`)
      if (request.score !== undefined) this.assertCapabilityScore(request.score)
      const { capabilityScore: _priorScore, ...priorWithoutScore } = target
      const member = Object.freeze({
        ...priorWithoutScore,
        ...(request.score === undefined ? {} : { capabilityScore: request.score }),
      })
      const operation: AgentTeamMemberCapabilityChangedOperation = Object.freeze({
        ...this.operationBase(request, this.nextSequence()), kind: 'team/member-capability-changed',
        data: Object.freeze({ member }),
      })
      await this.table.put(operation.operationId, operation)
      this.apply(operation)
      return this.committed(this.memberResult(operation))
    })
  }

  memberStopEpisodeSequence(memberId: AgentTeamMemberId, requestedAt: string): number | undefined {
    let episodeStart: number | undefined
    for (let index = this.state.ordered.length - 1; index >= 0; index -= 1) {
      const operation = this.state.ordered[index]!
      if (operation.kind !== 'team/member-stop-changed' || operation.data.member.memberId !== memberId) continue
      const operationRequestedAt = operation.data.member.stopState?.requestedAt
      if (operationRequestedAt === requestedAt) {
        episodeStart = operation.sequence
        continue
      }
      if (episodeStart !== undefined) return episodeStart
      if (operationRequestedAt === undefined) return undefined
    }
    return episodeStart
  }

  changeMemberStopState(request: AgentTeamAuthorizedChangeMemberStopStateRequest): Promise<AgentTeamLedgerResult<AgentTeamChangeMemberStopStateResult>> {
    return this.enqueue(async () => {
      const existing = this.state.byRequest.get(request.requestId)
      if (existing !== undefined) {
        this.assertSameMemberStopState(existing, request)
        return this.resolved(this.memberStopResult(existing))
      }
      this.assertHumanActor(request.actor)
      this.assertActorForWorkspace(request.actor, request.workspaceId)
      const member = this.requireMember(request.memberId)
      if (member.state !== 'enabled') throw new Error(`Agent Member '${member.memberId}' is ${member.state}`)
      if (!this.participatesIn(member.memberId, request.workspaceId)) throw new Error('Member cannot mutate another Workspace')
      const requestedBy = request.requestedBy ?? 'human'
      const previous = member.stopState
      if (request.expectedRequestedAt !== undefined && previous?.requestedAt !== request.expectedRequestedAt) this.throwRequestCollision(request.requestId)
      if (previous?.phase === 'stopped' && request.action === 'stop') throw new Error(`Agent Member '${member.handle}' is already stopped`)
      const humanTakesOverSchedule = request.action === 'stop-now' && requestedBy === 'human'
        && previous?.phase === 'stopping' && previous.requestedBy === 'schedule'
      const stopState = request.action === 'continue' ? undefined : Object.freeze({
        mode: humanTakesOverSchedule ? 'immediate' as const : previous?.mode ?? (request.action === 'stop-now' ? 'immediate' as const : 'graceful' as const),
        phase: request.action === 'stop' ? 'stopping' as const : 'stopped' as const,
        requestedBy: humanTakesOverSchedule ? 'human' as const : previous?.requestedBy ?? requestedBy,
        requestedAt: humanTakesOverSchedule
          ? this.nextStopEpisodeRequestedAt(previous.requestedAt)
          : previous?.requestedAt ?? this.nextStopEpisodeRequestedAt(this.latestStopEpisodeRequestedAt(member.memberId)),
      })
      const sequence = this.nextSequence()
      const releasedClaims = stopState?.phase === 'stopped'
        ? [...this.state.claims.values()].filter(claim => claim.owner === member.memberId && claim.state === 'active')
          .map(claim => Object.freeze({ ...claim, state: 'released' as const }))
        : []
      const projectedClaims = new Map(this.state.claims)
      for (const claim of releasedClaims) projectedClaims.set(claim.claimRef, claim)
      const activities = this.releaseSummaries(releasedClaims, member.memberId, sequence)
      const threads = this.threadsForActivities(activities)
      const tasks = this.tasksForClaims(releasedClaims, projectedClaims)
      const inbox = this.removeMemberThreadInbox(member.memberId, new Set(threads.map(thread => thread.threadRef)))
      const next = Object.freeze({ ...member, ...(stopState === undefined ? { stopState: undefined } : { stopState }) })
      if (!this.assertValidMemberStopTransition(member, next)) throw new Error('invalid Member stop transition')
      const operation: AgentTeamMemberStopChangedOperation = Object.freeze({ ...this.operationBase(request, sequence), kind: 'team/member-stop-changed', data: Object.freeze({ member: next, claims: Object.freeze(releasedClaims), activities, tasks, threads, inbox }) })
      await this.table.put(operation.operationId, operation)
      this.apply(operation)
      this.confirmations.clear()
      return this.committed(this.memberStopResult(operation))
    })
  }

  suspendMember(request: AgentTeamAuthorizedSetMemberStateRequest): Promise<AgentTeamLedgerResult<AgentTeamDurableMemberResult>> {
    return this.setMemberState(request, 'suspended')
  }

  /**
   * Record one semantic question analysis. The Host's automation commits it
   * under the Human actor after the bounded model comparison lands; the
   * operation is the durable "this question was seen before" fact — the
   * intent ask on conflict and the importance raise to the Leader ride the
   * ordinary assistant Messages the Host posts beside it. Replay validates
   * the analyzed Message against the same projection the write ran on.
   */
  recordQuestionAnalysis(request: AgentTeamAuthorizedRecordQuestionAnalysisRequest): Promise<AgentTeamLedgerResult<AgentTeamQuestionAnalysisRecord>> {
    return this.enqueue(async () => {
      const existing = this.state.byRequest.get(request.requestId)
      if (existing !== undefined) {
        this.assertSameQuestionAnalyzed(existing, request)
        return this.resolved(this.questionAnalysisRecord(existing))
      }
      this.assertHumanActor(request.actor)
      const message = this.state.messagesByRef.get(request.messageRef)
      if (message === undefined || message.channelRef === undefined) throw new Error(`unknown Message '${request.messageRef}' for the question analysis`)
      if (message.sender !== AGENT_TEAM_HUMAN_MEMBER_ID) throw new Error('question analysis applies to a Human Message only')
      const channel = this.state.channels.get(message.channelRef)
      if (channel === undefined || channel.workspaceId !== request.workspaceId) throw new Error(`Message '${request.messageRef}' is not in Workspace '${request.workspaceId}'`)
      if (message.threadRef !== request.threadRef) throw new Error(`Message '${request.messageRef}' does not live in Thread '${request.threadRef}'`)
      const similar = request.similar.map(entry => {
        const past = this.state.messagesByRef.get(entry.messageRef)
        if (past === undefined || past.sender !== AGENT_TEAM_HUMAN_MEMBER_ID) throw new Error(`similar entry '${entry.messageRef}' is not a past Human Message`)
        return Object.freeze({ messageRef: entry.messageRef, threadRef: past.threadRef, digest: entry.digest })
      })
      const operation: AgentTeamQuestionAnalyzedOperation = Object.freeze({
        ...this.operationBase(request, this.nextSequence()), kind: 'team/question-analyzed',
        data: Object.freeze({
          workspaceId: request.workspaceId, threadRef: message.threadRef, messageRef: request.messageRef,
          digest: request.digest, similar, conflict: request.conflict,
        }),
      })
      await this.table.put(operation.operationId, operation)
      this.apply(operation)
      return this.committed(this.questionAnalysisRecord(operation))
    })
  }

  /** The recorded analyses of one Workspace, newest first, bounded. */
  questionAnalyses(workspaceId: WorkspaceId, limit = 50): readonly AgentTeamQuestionAnalysisRecord[] {
    return Object.freeze([...this.state.questionAnalysesByMessage.values()]
      .filter(operation => operation.data.workspaceId === workspaceId)
      .sort((left, right) => right.sequence - left.sequence)
      .slice(0, Math.max(1, limit))
      .map(operation => this.questionAnalysisRecord(operation)))
  }

  /**
   * The Human's past top-level Messages of one Workspace, newest first and
   * bounded — the comparison pool the question analysis reads. Each entry is
   * one anchor message with a bounded excerpt; the analysis op references
   * them by messageRef, never by invented identity.
   */
  humanTopLevelMessages(workspaceId: WorkspaceId, limit = 30): readonly { readonly messageRef: AgentTeamMessageRef; readonly threadRef: AgentTeamThreadRef; readonly sequence: number; readonly occurredAt: string; readonly excerpt: string }[] {
    const humanMemberId = this.initialization().data.humanMemberId
    const entries: { readonly messageRef: AgentTeamMessageRef; readonly threadRef: AgentTeamThreadRef; readonly sequence: number; readonly occurredAt: string; readonly excerpt: string }[] = []
    for (let index = this.state.orderedFacts.length - 1; index >= 0 && entries.length < limit; index -= 1) {
      const fact = this.state.orderedFacts[index]!
      if (fact.kind !== 'message') continue
      const message = fact.message
      if (!message.topLevel || message.sender !== humanMemberId || message.recalledAt !== undefined) continue
      const channel = this.state.channels.get(message.channelRef)
      if (channel === undefined || channel.workspaceId !== workspaceId || channel.state !== 'active') continue
      entries.push(Object.freeze({
        messageRef: message.messageRef, threadRef: message.threadRef, sequence: message.sequence,
        occurredAt: message.occurredAt ?? '',
        excerpt: message.body.slice(0, 160),
      }))
    }
    return Object.freeze(entries)
  }

  resumeMember(request: AgentTeamAuthorizedSetMemberStateRequest): Promise<AgentTeamLedgerResult<AgentTeamDurableMemberResult>> {
    return this.setMemberState(request, 'enabled')
  }

  /**
   * Declare one enabled Member's own work status. The actor is the Member
   * itself — through its `team_set_status` tool call, or the Host's delivery
   * automation committing `working` on the recipient's behalf. `working` is
   * never a requestable value: it lands only through that automation. An exact
   * retry resolves to the recorded outcome; a same-status rewrite stays a
   * legitimate durable fact (the declaration moment is audit-worthy).
   */
  setMemberStatus(request: AgentTeamAuthorizedSetMemberStatusRequest): Promise<AgentTeamLedgerResult<AgentTeamSetMemberStatusResult>> {
    return this.commitMemberStatus(request, request.status, AGENT_TEAM_SELF_STATUSES)
  }

  /**
   * The delivery automation's `working` commit: the Host lands the recipient's
   * `working` status under the recipient's own member authority when a Human
   * or designated leader message reaches it. Never reachable through the
   * Member-facing `setMemberStatus`.
   */
  setMemberStatusByDelivery(request: {
    readonly requestId: AgentTeamRequestId
    readonly workspaceId: WorkspaceId
    readonly memberId: AgentTeamMemberId
    readonly actor: AgentTeamMemberActor
  }): Promise<AgentTeamLedgerResult<AgentTeamSetMemberStatusResult>> {
    return this.commitMemberStatus(request, 'working', ['working'])
  }

  private commitMemberStatus(
    request: {
      readonly requestId: AgentTeamRequestId
      readonly workspaceId: WorkspaceId
      readonly memberId: AgentTeamMemberId
      readonly actor: AgentTeamMemberActor
    },
    status: AgentTeamMemberWorkStatus,
    allowed: readonly string[],
  ): Promise<AgentTeamLedgerResult<AgentTeamSetMemberStatusResult>> {
    return this.enqueue(async () => {
      const existing = this.state.byRequest.get(request.requestId)
      if (existing !== undefined) {
        this.assertSameMemberStatus(existing, request)
        const resolved = this.memberStatusResult(existing)
        return this.resolved(Object.freeze({ ...resolved, kind: 'resolved' as const }))
      }
      if (!allowed.includes(status)) {
        throw new Error(`'${status}' is not a settable status; working is managed by the Host`)
      }
      const member = this.assertMemberActor(request.actor)
      if (member.memberId !== request.memberId) throw new Error('a Member may only declare its own status')
      if (!this.participatesIn(request.memberId, request.workspaceId)) throw new Error(`Agent Member '${request.memberId}' is not in Workspace '${request.workspaceId}'`)
      const operation: AgentTeamMemberStatusChangedOperation = Object.freeze({
        ...this.operationBase(request, this.nextSequence()), kind: 'team/member-status-changed',
        data: Object.freeze({
          memberId: request.memberId, workspaceId: request.workspaceId,
          status, previous: agentTeamWorkStatusOf(member),
        }),
      })
      await this.table.put(operation.operationId, operation)
      this.apply(operation)
      return this.committed(this.memberStatusResult(operation))
    })
  }

  /** Move the declaring Member to `waiting` and record its one pending free request. */
  requestMemberFree(request: AgentTeamAuthorizedRequestMemberFreeRequest): Promise<AgentTeamLedgerResult<AgentTeamRequestMemberFreeResult>> {
    return this.enqueue(async () => {
      const existing = this.state.byRequest.get(request.requestId)
      if (existing !== undefined) {
        this.assertSameMemberFreeRequested(existing, request)
        const resolved = this.memberFreeRequestResult(existing)
        return this.resolved(Object.freeze({ ...resolved, kind: 'resolved' as const }))
      }
      const member = this.assertMemberActor(request.actor)
      if (!this.participatesIn(member.memberId, request.workspaceId)) throw new Error(`Agent Member '${member.memberId}' is not in Workspace '${request.workspaceId}'`)
      if (member.freeRequest !== undefined) throw new Error(`Agent Member '${member.handle}' already has a pending free request; wait for it to be decided`)
      if (agentTeamWorkStatusOf(member) === 'free') throw new Error(`Agent Member '${member.handle}' is already free; no request is needed`)
      const base = this.operationBase(request, this.nextSequence())
      const operation: AgentTeamMemberFreeRequestedOperation = Object.freeze({
        ...base, kind: 'team/member-free-requested',
        data: Object.freeze({
          memberId: member.memberId, workspaceId: request.workspaceId,
          requestedAt: base.occurredAt, previous: agentTeamWorkStatusOf(member),
        }),
      })
      await this.table.put(operation.operationId, operation)
      this.apply(operation)
      return this.committed(this.memberFreeRequestResult(operation))
    })
  }

  /** Resolve a pending free request as `free` or `idle` and clear its pending mark. */
  decideMemberFree(request: AgentTeamAuthorizedDecideMemberFreeRequest): Promise<AgentTeamLedgerResult<AgentTeamDecideMemberFreeResult>> {
    return this.enqueue(async () => {
      const existing = this.state.byRequest.get(request.requestId)
      if (existing !== undefined) {
        this.assertSameMemberFreeDecided(existing, request)
        const resolved = this.memberFreeDecisionResult(existing)
        return this.resolved(Object.freeze({ ...resolved, kind: 'resolved' as const }))
      }
      if (request.decision !== 'granted' && request.decision !== 'denied') {
        throw new Error(`'${request.decision}' is not a free decision; a decision is 'granted' or 'denied'`)
      }
      const target = this.requireMember(request.memberId)
      if (request.actor.kind === 'human') {
        this.assertHumanActor(request.actor)
      } else {
        const authorized = this.assertActorForWorkspace(request.actor, request.workspaceId)
        if (this.requireMember(authorized.memberId).leader !== true) {
          throw new Error('only the Human or the designated Team leader can decide a Member\'s free request')
        }
      }
      if (target.state !== 'enabled') throw new Error(`Agent Member '${target.handle}' is ${target.state}; only enabled Members carry a pending free request`)
      if (!this.participatesIn(target.memberId, request.workspaceId)) throw new Error(`Agent Member '${target.memberId}' is not in Workspace '${request.workspaceId}'`)
      if (target.freeRequest === undefined) throw new Error(`Agent Member '${target.handle}' has no pending free request`)
      const base = this.operationBase(request, this.nextSequence())
      const operation: AgentTeamMemberFreeDecidedOperation = Object.freeze({
        ...base, kind: 'team/member-free-decided',
        data: Object.freeze({
          memberId: target.memberId, workspaceId: request.workspaceId, decision: request.decision,
          requestedAt: target.freeRequest.requestedAt, previous: agentTeamWorkStatusOf(target),
        }),
      })
      await this.table.put(operation.operationId, operation)
      this.apply(operation)
      return this.committed(this.memberFreeDecisionResult(operation))
    })
  }

  /**
   * Move one enabled Member onto a fresh Session: the durable operation
   * records the sessionId transition while identity, memory, and binding
   * survive. The Host disposes the old handle and archives the previous
   * Session log around this write, so the next turn starts empty.
   */
  renewMemberSession(request: AgentTeamAuthorizedRenewMemberSessionRequest): Promise<AgentTeamLedgerResult<AgentTeamDurableMemberResult>> {
    return this.enqueue(async () => {
      const existing = this.state.byRequest.get(request.requestId)
      if (existing !== undefined) {
        this.assertSameMemberSessionRenewed(existing, request)
        return this.resolved(this.memberResult(existing))
      }
      this.assertHumanActor(request.actor)
      const prior = this.requireMember(request.memberId)
      if (prior.state !== 'enabled') throw new Error(`Agent Member '${prior.handle}' is ${prior.state}; only enabled Members can start from a new context`)
      if (prior.sessionId === request.sessionId) throw new Error(`Agent Member '${prior.handle}' already runs Session '${request.sessionId}'`)
      // A context reset starts the Member again immediately: the fresh
      // generation drops any durable stop episode and declares the ready
      // work status, so the reset wakes it into its post-reset information
      // recovery instead of leaving it paused under the old episode.
      const member = Object.freeze({ ...prior, sessionId: request.sessionId, stopState: undefined, workStatus: 'waiting' as const })
      const operation: AgentTeamMemberSessionRenewedOperation = Object.freeze({
        ...this.operationBase(request, this.nextSequence()), kind: 'team/member-session-renewed',
        data: Object.freeze({ member, previousSessionId: prior.sessionId }),
      })
      await this.table.put(operation.operationId, operation)
      this.apply(operation)
      return this.committed(this.memberResult(operation))
    })
  }

  /**
   * Move one enabled Member onto its next context generation as itself. The
   * actor is the calling Member — the Host executes the transition but is
   * never the business actor — and the durable data records only the
   * verifiable envelope (previous/new Session anchors, the successful handoff
   * tool-result seq, checkpoint seed lineage, trigger). The private handoff
   * prose stays in the Member's own Session log. An exact retry resolves to
   * the recorded outcome; the same requestId with different data collides.
   */
  rolloverMemberSession(request: AgentTeamAuthorizedRolloverMemberSessionRequest): Promise<AgentTeamLedgerResult<AgentTeamDurableMemberResult>> {
    return this.enqueue(async () => {
      const existing = this.state.byRequest.get(request.requestId)
      if (existing !== undefined) {
        this.assertSameMemberSessionRolledOver(existing, request)
        return this.resolved(this.memberResult(existing))
      }
      if (request.actor.kind !== 'member') throw new Error('Member session rollover requires Member authority')
      const prior = this.requireMember(request.memberId)
      if (request.actor.memberId !== request.memberId) throw new Error(`Agent Member '${prior.handle}' cannot roll over another Member's Session`)
      if (prior.state !== 'enabled') throw new Error(`Agent Member '${prior.handle}' is ${prior.state}; only enabled Members can roll over their Session`)
      if (prior.sessionId === request.newSessionId) throw new Error(`Agent Member '${prior.handle}' already runs Session '${request.newSessionId}'`)
      if (prior.sessionId !== request.previousSessionId) throw new Error(`Agent Member '${prior.handle}' is no longer bound to Session '${request.previousSessionId}'`)
      if ((request.checkpointRef !== undefined) !== (request.sourceSessionId !== undefined)) throw new Error('rollover checkpoint fields must appear together')
      if (request.sourceSessionId !== undefined && request.sourceThroughSeq === undefined) throw new Error('rollover checkpoint seed requires a through sequence')
      if (request.sourceThroughSeq !== undefined && request.sourceSessionId === undefined) throw new Error('rollover through sequence requires a source Session')
      const member = Object.freeze({ ...prior, sessionId: request.newSessionId })
      const operation: AgentTeamMemberSessionRolledOverOperation = Object.freeze({
        ...this.operationBase(request, this.nextSequence()), kind: 'team/member-session-rolled-over',
        data: Object.freeze({
          member,
          previousSessionId: request.previousSessionId,
          newSessionId: request.newSessionId,
          handoffEventSeq: request.handoffEventSeq,
          trigger: request.trigger,
          ...(request.sourceSessionId === undefined ? {} : { sourceSessionId: request.sourceSessionId }),
          ...(request.sourceThroughSeq === undefined ? {} : { sourceThroughSeq: request.sourceThroughSeq }),
          ...(request.checkpointRef === undefined ? {} : { checkpointRef: request.checkpointRef }),
        }),
      })
      await this.table.put(operation.operationId, operation)
      this.apply(operation)
      return this.committed(this.memberResult(operation))
    })
  }

  /**
   * Pin one Member's unfinished session onto a restorable checkpoint. The
   * actor is the interrupted Member itself — the Host records this only
   * through its running turn — and the durable data carries the resume
   * pointer plus the bounded semantic description; the full private state
   * stays in the Member's own Session log and memory. One pending entry per
   * (Member, checkpoint): a repeated record of the same anchor resolves to
   * the entry already on the stack rather than duplicating it. An exact
   * retry by requestId resolves to the recorded outcome.
   */
  recordMemberInterrupt(request: AgentTeamAuthorizedRecordInterruptRequest): Promise<AgentTeamLedgerResult<{ readonly receipt: AgentTeamOperationReceipt; readonly interrupt: AgentTeamMemberInterrupt }>> {
    return this.enqueue(async () => {
      const existing = this.state.byRequest.get(request.requestId)
      if (existing !== undefined) {
        this.assertSameMemberInterruptRecorded(existing, request)
        return this.resolved(this.interruptResult(existing))
      }
      if (request.actor.kind !== 'member') throw new Error('Interrupt recording requires Member authority')
      const prior = this.requireMember(request.memberId)
      if (request.actor.memberId !== request.memberId) throw new Error(`Agent Member '${prior.handle}' cannot record an interrupt for another Member`)
      if (prior.state !== 'enabled') throw new Error(`Agent Member '${prior.handle}' is ${prior.state}; only enabled Members can record interrupts`)
      if (prior.sessionId !== request.sessionId) throw new Error(`Agent Member '${prior.handle}' is no longer bound to Session '${request.sessionId}'`)
      if (!this.participatesIn(request.memberId, request.workspaceId)) throw new Error(`Agent Member '${prior.handle}' does not participate in workspace '${request.workspaceId}'`)
      const label = request.label.trim()
      const incompleteState = request.incompleteState.trim()
      if (label === '' || label.length > INTERRUPT_LABEL_MAX_CHARS) throw new Error(`interrupt label must be non-empty and at most ${INTERRUPT_LABEL_MAX_CHARS} characters`)
      if (incompleteState === '' || incompleteState.length > INTERRUPT_STATE_MAX_CHARS) throw new Error(`interrupt incompleteState must be non-empty and at most ${INTERRUPT_STATE_MAX_CHARS} characters`)
      if (request.taskRef !== undefined && !this.state.tasks.has(this.requireRefKey(this.state.tasks, request.taskRef, 'task', 'Task'))) throw new Error(`unknown Task '${request.taskRef}'`)
      if (request.threadRef !== undefined && !this.state.threads.has(this.requireRefKey(this.state.threads, request.threadRef, 'thread', 'Thread'))) throw new Error(`unknown Thread '${request.threadRef}'`)
      const resolvedTaskRef = request.taskRef === undefined ? undefined : this.requireRefKey(this.state.tasks, request.taskRef, 'task', 'Task')
      const resolvedThreadRef = request.threadRef === undefined ? undefined : this.requireRefKey(this.state.threads, request.threadRef, 'thread', 'Thread')
      if (resolvedTaskRef !== undefined && resolvedThreadRef !== undefined) {
        const task = this.state.tasks.get(resolvedTaskRef)
        if (task?.threadRef !== resolvedThreadRef) throw new Error('interrupt taskRef and threadRef name different Threads')
      }
      // One resume pointer per anchor: re-recording the same checkpoint is
      // the retry of a lost response, not a second pending continuation —
      // the original recording operation answers it.
      const alreadyPinned = this.pendingInterruptsForMember(request.memberId).find(interrupt => interrupt.checkpointRef === request.checkpointRef)
      if (alreadyPinned !== undefined) {
        const recorded = this.state.ordered[alreadyPinned.recordedSequence - 1]
        if (recorded === undefined) throw new Error(`interrupt '${alreadyPinned.interruptRef}' names a missing recording operation`)
        return this.resolved(this.interruptResult(recorded))
      }
      if (this.pendingInterruptsForMember(request.memberId).length >= MAX_PENDING_INTERRUPTS) throw new Error(`Agent Member '${prior.handle}' already holds ${MAX_PENDING_INTERRUPTS} pending interrupts; release one before recording another`)
      const base = this.operationBase(request, this.nextSequence())
      const interrupt: AgentTeamMemberInterrupt = Object.freeze({
        interruptRef: this.ref('interrupt'),
        memberId: request.memberId,
        workspaceId: request.workspaceId,
        checkpointRef: request.checkpointRef,
        sessionId: request.sessionId,
        label,
        incompleteState,
        ...(resolvedTaskRef === undefined ? {} : { taskRef: resolvedTaskRef }),
        ...(resolvedThreadRef === undefined ? {} : { threadRef: resolvedThreadRef }),
        ...(request.notePath === undefined ? {} : { notePath: request.notePath }),
        recordedSequence: base.sequence,
        recordedAt: base.occurredAt,
      })
      const operation: AgentTeamMemberInterruptRecordedOperation = Object.freeze({
        ...base, kind: 'team/member-interrupt-recorded',
        data: Object.freeze({ workspaceId: request.workspaceId, interrupt }),
      })
      await this.table.put(operation.operationId, operation)
      this.apply(operation)
      return this.committed(this.interruptResult(operation))
    })
  }

  /**
   * Close one pending interrupt. `resumed` is written by the Host inside the
   * checkpoint-return transition that consumed the entry; `released` closes
   * it without returning — by the Member itself, or by the Human through the
   * Client. The pending stack forgets the entry; the operation stays for
   * replay, so the ledger keeps the whole interrupt history without a
   * second store.
   */
  resolveMemberInterrupt(request: AgentTeamAuthorizedResolveInterruptRequest): Promise<AgentTeamLedgerResult<{ readonly receipt: AgentTeamOperationReceipt; readonly interruptRef: AgentTeamInterruptRef; readonly resolution: AgentTeamInterruptResolution }>> {
    return this.enqueue(async () => {
      const existing = this.state.byRequest.get(request.requestId)
      if (existing !== undefined) {
        this.assertSameMemberInterruptResolved(existing, request)
        return this.resolved(this.interruptResolveResult(existing))
      }
      if (request.actor.kind === 'member') {
        this.assertMemberActor(request.actor)
      } else {
        this.assertHumanActor(request.actor)
      }
      const interruptRefKey = this.requireRefKey(this.state.interrupts, request.interruptRef, 'interrupt', 'Interrupt')
      const pending = this.state.interrupts.get(interruptRefKey)
      if (pending === undefined) throw new Error(`Interrupt '${request.interruptRef}' is not pending — it was already resolved or never recorded`)
      if (pending.memberId !== request.memberId) throw new Error(`Interrupt '${request.interruptRef}' belongs to another Member`)
      const reason = request.reason?.trim()
      if (reason !== undefined && (reason === '' || reason.length > INTERRUPT_LABEL_MAX_CHARS)) throw new Error(`interrupt reason must be a non-empty string of at most ${INTERRUPT_LABEL_MAX_CHARS} characters`)
      const operation: AgentTeamMemberInterruptResolvedOperation = Object.freeze({
        ...this.operationBase(request, this.nextSequence()), kind: 'team/member-interrupt-resolved',
        data: Object.freeze({
          workspaceId: pending.workspaceId,
          interruptRef: request.interruptRef,
          memberId: request.memberId,
          resolution: request.resolution,
          ...(reason === undefined || reason === '' ? {} : { reason }),
        }),
      })
      await this.table.put(operation.operationId, operation)
      this.apply(operation)
      return this.committed(this.interruptResolveResult(operation))
    })
  }

  /** The Member's pending interrupts, newest recorded first — the order the resume protocol walks. */
  pendingInterruptsForMember(memberId: AgentTeamMemberId): readonly AgentTeamMemberInterrupt[] {
    return Object.freeze((this.state.interruptsByMember.get(memberId) ?? [])
      .map(ref => this.state.interrupts.get(ref))
      .filter((interrupt): interrupt is AgentTeamMemberInterrupt => interrupt !== undefined)
      .reverse())
  }

  /** The pending interrupt pinned to one checkpoint ref, if any — the join the resume transition closes through. */
  pendingInterruptForCheckpoint(memberId: AgentTeamMemberId, checkpointRef: AgentTeamContextCheckpointRef): AgentTeamMemberInterrupt | undefined {
    return this.pendingInterruptsForMember(memberId).find(interrupt => interrupt.checkpointRef === checkpointRef)
  }

  getMember(memberId: AgentTeamMemberId): AgentTeamAgentMember | undefined {
    return this.state.members.get(memberId)
  }

  /**
   * The retired Session this Member most recently left through a renewal or
   * rollover — the lineage parent a crash between the durable binding commit
   * and the new Session's activation must reconstruct a handoff from. Read
   * from the audit projection; the Member record itself only names the
   * current Session.
   */
  previousSessionForMember(memberId: AgentTeamMemberId): SessionId | undefined {
    return this.state.previousSessions.get(memberId)
  }

  /**
   * The latest session transition this Member committed: the retired Session
   * and the target it moved onto, through either a renewal or a rollover.
   * Crash recovery binds carried-input redelivery to the recorded target —
   * the CURRENT Session being that target proves the old generation's
   * unconsumed input still belongs here, regardless of whether the handoff
   * itself already landed.
   */
  lastTransitionForMember(memberId: AgentTeamMemberId): { readonly previousSessionId: SessionId; readonly targetSessionId: SessionId } | undefined {
    const previousSessionId = this.state.previousSessions.get(memberId)
    const member = this.state.members.get(memberId)
    if (previousSessionId === undefined || member === undefined) return undefined
    return { previousSessionId, targetSessionId: member.sessionId }
  }

  /**
   * The Thread a Task overlay lives on, or undefined for an unknown or
   * archived-Channel Task. Read-only input for attributing claim-mutation
   * boundaries to the Thread whose context they entered.
   */
  threadForTask(taskRef: AgentTeamTaskRef): AgentTeamThreadRef | undefined {
    const task = this.state.tasks.get(taskRef)
    if (task === undefined) return undefined
    return this.state.channels.get(task.channelRef)?.state === 'archived' ? undefined : task.threadRef
  }

  /**
   * The enabled Members already active on one Thread: those holding an active
   * Claim whose Task lives on it, plus those following it. This is the
   * read-only input for offering an unaddressed send's context to the Members
   * who would benefit without an explicit @-mention, a long delay, or a fresh
   * Human prompt.
   */
  threadActiveMembers(workspaceId: WorkspaceId, threadRef: AgentTeamThreadRef): readonly AgentTeamMemberId[] {
    const active = new Set<AgentTeamMemberId>()
    for (const claim of this.state.claims.values()) {
      if (claim.threadRef === threadRef && claim.state === 'active') active.add(claim.owner)
    }
    for (const memberId of this.state.attentionByThread.get(threadRef) ?? []) active.add(memberId)
    return Object.freeze([...active].filter(memberId => {
      const member = this.state.members.get(memberId)
      return member !== undefined && member.state === 'enabled' && this.participatesIn(memberId, workspaceId)
    }))
  }

  /**
   * The most recent message facts on one Thread, oldest-first and capped: the
   * lightweight source for a wake notice's "recent thread activity" excerpt.
   * Senders render as the Human handle or the Member's handle so the excerpt
   * reads as conversation without decoding refs.
   */
  recentThreadActivity(threadRef: AgentTeamThreadRef, limit = 3): readonly { readonly sender: string; readonly body: string }[] {
    const messages = this.threadFacts(threadRef)
      .filter((fact): fact is Extract<AgentTeamThreadFact, { kind: 'message' }> => fact.kind === 'message')
      .slice(-limit)
    return Object.freeze(messages.map(fact => Object.freeze({
      sender: fact.message.sender === AGENT_TEAM_HUMAN_MEMBER_ID
        ? this.humanDisplayHandle()
        : this.state.members.get(fact.message.sender)?.handle ?? fact.message.sender,
      body: fact.message.body,
    })))
  }

  /**
   * The seed envelope of this Member's most recent rollover, when that
   * rollover was a checkpoint return: the recorded source Session, the
   * exclusive end of its seeded prefix, and the checkpoint ref. A fresh
   * rollover clears the envelope. Crash recovery reads this to rebuild the
   * child generation from the recorded seed instead of an empty context.
   */
  rolloverSeedForMember(memberId: AgentTeamMemberId, targetSessionId: SessionId): { readonly sourceSessionId: SessionId; readonly sourceThroughSeq: SessionLogOffset; readonly checkpointRef: AgentTeamContextCheckpointRef } | undefined {
    const seed = this.state.rolloverSeeds.get(memberId)
    // Bind the envelope to its recorded target: a later renewal or fresh
    // rollover that reused or replaced the binding must never consume an
    // older generation's seed.
    return seed?.targetSessionId === targetSessionId ? seed : undefined
  }

  /**
   * Count one Member's active Claims on open Tasks in active Channels — the
   * read-only input to the checkpoint single-Thread coverage guard: with
   * more than one, a rewind cannot be proven to stay inside one Thread.
   */
  activeClaimCountForMember(memberId: AgentTeamMemberId): number {
    return this.activeClaimsForMember(memberId).length
  }

  /**
   * One Member's active Claims on open Tasks in active Channels, oldest
   * first — the read-only input for the retirement notice's released-Claims
   * list.
   */
  activeClaimsForMember(memberId: AgentTeamMemberId): readonly AgentTeamClaim[] {
    const active: AgentTeamClaim[] = []
    for (const claim of this.state.claims.values()) {
      if (claim.owner !== memberId || claim.state !== 'active') continue
      const task = this.state.tasks.get(claim.taskRef)
      if (task === undefined || task.resolution !== 'open') continue
      if (this.state.channels.get(task.channelRef)?.state === 'archived') continue
      active.push(claim)
    }
    return active.sort((a, b) => a.claimRef.localeCompare(b.claimRef))
  }

  /**
   * The finished work one Member left behind, derived from operations — the
   * read-only input to the supervision retirement notice. Directions are the
   * Member's `done` Claims, Tasks are the ones those Claims finished and the
   * Human then accepted or closed, and participation counts the Threads the
   * Member wrote a Message in or held a Claim on. Archived Channels stay in
   * the record: the notice is a historical account, not a live work surface.
   */
  completedWorkForMember(memberId: AgentTeamMemberId): AgentTeamCompletedWork {
    const numbers = this.state.taskNumberByTask
    const finishedDirections: AgentTeamCompletedDirection[] = []
    const completedTasks = new Map<AgentTeamTaskRef, AgentTeamCompletedTask>()
    const threads = new Set<AgentTeamThreadRef>(this.state.threadsByWriter.get(memberId) ?? [])
    for (const claim of this.state.claims.values()) {
      if (claim.owner !== memberId) continue
      threads.add(claim.threadRef)
      if (claim.state !== 'done') continue
      const task = this.state.tasks.get(claim.taskRef)
      const subject = task === undefined ? '' : boundedAnchorPreview(this.threadAnchor(task.threadRef))
      finishedDirections.push(Object.freeze({
        direction: claim.direction,
        taskRef: claim.taskRef,
        taskNumber: numbers.get(claim.taskRef) ?? 0,
        subject,
      }))
      if (task !== undefined && (task.resolution === 'accepted' || task.resolution === 'closed')) {
        completedTasks.set(task.taskRef, Object.freeze({
          taskRef: task.taskRef,
          taskNumber: numbers.get(task.taskRef) ?? 0,
          subject,
          resolution: task.resolution,
        }))
      }
    }
    finishedDirections.sort((left, right) => left.taskNumber - right.taskNumber || left.taskRef.localeCompare(right.taskRef))
    const tasks = [...completedTasks.values()].sort((left, right) => left.taskNumber - right.taskNumber || left.taskRef.localeCompare(right.taskRef))
    return Object.freeze({
      finishedDirections: Object.freeze(finishedDirections),
      completedTasks: Object.freeze(tasks),
      participatedThreadCount: threads.size,
    })
  }

  listMembers(): readonly AgentTeamAgentMember[] {
    return Object.freeze([...this.state.members.values()])
  }

  /**
   * The durable ledger position: the count of committed operations. Unlike the
   * Client-facing projection version it moves on every commit, including
   * private read progress — the idle-continuation watcher compares it between
   * passes so any Team activity resets the quiet hold.
   */
  position(): number {
    return this.state.ordered.length
  }

  /**
   * Committed operations attributable to one Workspace. Unlike {@link position}
   * this moves only when that Workspace's own operations commit, so the
   * continuation watcher's per-Workspace quiet holds can ignore activity in
   * unrelated Workspaces. Member lifecycle records count under the Member's
   * default Workspace (`member.workspaceId`), matching how their brand scopes.
   */
  positionInWorkspace(workspaceId: WorkspaceId): number {
    return this.workspacePositionCache.get(workspaceId) ?? 0
  }

  /**
   * The Workspaces one committed operation belongs to. Operations that carry an
   * explicit `data.workspaceId` are scoped there directly; Member lifecycle
   * records fall back to the Member's default Workspace (`data.member.workspaceId`).
   * `team/initialized` belongs to no Workspace.
   */
  private operationWorkspaces(operation: AgentTeamOperation): readonly WorkspaceId[] {
    switch (operation.kind) {
      case 'team/initialized':
      case 'team/topic-subscribed':
      case 'team/topic-unsubscribed':
      case 'team/topic-published':
      case 'team/topic-events-acknowledged':
        return []
      case 'team/member-added':
      case 'team/member-suspended':
      case 'team/member-stop-changed':
      case 'team/member-resumed':
      case 'team/member-session-restarted':
      case 'team/member-context-cleared':
      case 'team/member-session-renewed':
      case 'team/member-session-rolled-over':
      case 'team/member-updated':
      case 'team/member-model-scheduled':
      case 'team/member-capability-changed':
      case 'team/member-archived':
      case 'team/member-removed':
        return [operation.data.member.workspaceId]
      default:
        // Every remaining kind carries `data.workspaceId` directly.
        return [operation.data.workspaceId]
    }
  }

  /**
   * Every active Channel of one Workspace, oldest first. Read-only enumeration
   * for the external-agent join grant: a Member that never gets a live session
   * cannot ask to join Channels later, so creation seeds the same reach a
   * Human-invited Member would have been given.
   */
  channelsInWorkspace(workspaceId: WorkspaceId): readonly AgentTeamChannel[] {
    const channels: AgentTeamChannel[] = []
    for (const channel of this.state.channels.values()) {
      if (channel.workspaceId !== workspaceId || channel.state !== 'active') continue
      channels.push(channel)
    }
    return Object.freeze(channels.sort((a, b) => a.createdAtSequence - b.createdAtSequence))
  }

  /**
   * The active Channels one Member belongs to inside one Workspace, oldest
   * first. Read-only projection over the membership index — the supervised
   * handover uses it to give a replacement the same reach its predecessor had.
   */
  channelsForMember(memberId: AgentTeamMemberId, workspaceId: WorkspaceId): readonly AgentTeamChannelRef[] {
    const channels: AgentTeamChannel[] = []
    for (const channel of this.state.channels.values()) {
      if (channel.workspaceId !== workspaceId || channel.state !== 'active') continue
      if (this.state.memberships.get(channel.channelRef)?.has(memberId) !== true) continue
      channels.push(channel)
    }
    return Object.freeze(channels.sort((a, b) => a.createdAtSequence - b.createdAtSequence).map(channel => channel.channelRef))
  }

  /**
   * The enabled Agent Members of one Channel, sorted for deterministic order.
   * Read-only projection over the membership index — broadcast notices
   * (supervised handover, context reset) use it to reach every live Member the
   * notice concerns; the Human is addressed through the `@human` body mention
   * instead, and the sender is excluded by the caller.
   */
  enabledChannelMembers(channelRef: AgentTeamChannelRef): readonly AgentTeamMemberId[] {
    const members: AgentTeamMemberId[] = []
    for (const memberId of this.state.memberships.get(channelRef) ?? []) {
      if (memberId === AGENT_TEAM_HUMAN_MEMBER_ID) continue
      if (this.state.members.get(memberId)?.state !== 'enabled') continue
      members.push(memberId)
    }
    return Object.freeze(members.sort())
  }

  joinChannel(request: AgentTeamAuthorizedJoinChannelRequest): Promise<AgentTeamLedgerResult<AgentTeamJoinChannelResult>> {
    return this.enqueue(async () => {
      const existing = this.state.byRequest.get(request.requestId)
      if (existing !== undefined) {
        this.assertSameChannelJoin(existing, request)
        return this.resolved(this.joinResult(existing))
      }
      this.assertHumanActor(request.actor)
      const channel = this.requireActiveChannel(request.workspaceId, request.channelRef)
      const member = this.requireMember(request.memberId)
      if (!this.participatesIn(member.memberId, request.workspaceId)) throw new Error('Agent Member does not participate in the Channel\'s Workspace')
      if (member.state !== 'enabled') throw new Error(`Agent Member '${member.memberId}' is ${member.state}; only enabled Members can join a Channel`)
      if (this.isChannelMember(channel.channelRef, member.memberId)) throw new Error(`Agent Member '${member.memberId}' already belongs to Channel '${channel.channelRef}'`)
      const operation: AgentTeamChannelMemberAddedOperation = Object.freeze({
        ...this.operationBase(request, this.nextSequence()), kind: 'team/channel-member-added',
        data: Object.freeze({ workspaceId: request.workspaceId, channelRef: channel.channelRef, memberId: member.memberId }),
      })
      await this.table.put(operation.operationId, operation)
      this.apply(operation)
      return this.committed(this.joinResult(operation))
    })
  }

  removeChannelMember(
    request: AgentTeamAuthorizedRemoveChannelMemberRequest,
  ): Promise<AgentTeamLedgerResult<AgentTeamRemoveChannelMemberResult>> {
    return this.enqueue(async () => {
      const existing = this.state.byRequest.get(request.requestId)
      if (existing !== undefined) {
        this.assertSameChannelMemberRemoval(existing, request)
        return this.resolved(this.channelMemberRemovalResult(existing))
      }
      this.assertHumanActor(request.actor)
      const channel = this.requireChannel(request.workspaceId, request.channelRef)
      const member = this.requireMember(request.memberId)
      if (!this.participatesIn(member.memberId, channel.workspaceId) || !this.isChannelMember(channel.channelRef, member.memberId)) {
        throw new Error(`Agent Member '${member.memberId}' is not a member of Channel '${channel.channelRef}'`)
      }
      const threadRefs = this.channelThreadRefs(channel.channelRef)
      const releasedClaims = [...this.state.claims.values()]
        .filter(claim => claim.owner === member.memberId && claim.state === 'active' && threadRefs.has(claim.threadRef))
        .map(claim => Object.freeze({ ...claim, state: 'released' as const }))
      const nextClaims = new Map(this.state.claims)
      for (const claim of releasedClaims) nextClaims.set(claim.claimRef, claim)
      const sequence = this.nextSequence()
      const activities = this.releaseSummaries(releasedClaims, member.memberId, sequence)
      const threads = this.threadsForActivities(activities)
      const tasks = this.tasksForClaims(releasedClaims, nextClaims)
      const inbox = this.removeMemberThreadInbox(member.memberId, threadRefs)
      const operation: AgentTeamChannelMemberRemovedOperation = Object.freeze({
        ...this.operationBase(request, sequence), kind: 'team/channel-member-removed',
        data: Object.freeze({ workspaceId: request.workspaceId, channelRef: channel.channelRef, memberId: member.memberId,
          claims: Object.freeze(releasedClaims), activities, tasks, threads, inbox }),
      })
      await this.table.put(operation.operationId, operation)
      this.apply(operation)
      return this.committed(this.channelMemberRemovalResult(operation))
    })
  }

  /**
   * Join one Agent Member to one additional Workspace. Participation is a
   * pure relation — no Session is created or moved; the Member's Session
   * stays rooted in its default Workspace and collaboration in the joined
   * Workspace is ledger work addressed by the workspaceId.
   */
  joinWorkspace(request: AgentTeamAuthorizedJoinWorkspaceRequest): Promise<AgentTeamLedgerResult<AgentTeamJoinWorkspaceResult>> {
    return this.enqueue(async () => {
      const existing = this.state.byRequest.get(request.requestId)
      if (existing !== undefined) {
        this.assertSameWorkspaceJoin(existing, request)
        return this.resolved(this.workspaceJoinResult(existing))
      }
      this.assertHumanActor(request.actor)
      const member = this.requireMember(request.memberId)
      if (member.state === 'inactive') throw new Error(`Agent Member '${member.memberId}' is inactive and cannot join a Workspace`)
      if (member.state === 'archived') throw new Error(`Agent Member '${member.memberId}' is archived and cannot join a Workspace`)
      if (this.participatesIn(member.memberId, request.workspaceId)) throw new Error(`Agent Member '${member.memberId}' already participates in Workspace '${request.workspaceId}'`)
      // Handles resolve per Workspace: a second live Member with the same
      // handle in the target would make mentions ambiguous there.
      this.assertHandleAvailable(request.workspaceId, member.handle)
      const operation: AgentTeamMemberWorkspaceJoinedOperation = Object.freeze({
        ...this.operationBase(request, this.nextSequence()), kind: 'team/member-workspace-joined',
        data: Object.freeze({ workspaceId: request.workspaceId, memberId: member.memberId }),
      })
      await this.table.put(operation.operationId, operation)
      this.apply(operation)
      return this.committed(this.workspaceJoinResult(operation))
    })
  }

  /**
   * Withdraw one Agent Member from one of its non-default Workspaces. The
   * default Workspace cannot be left — ending it is the archive path. Every
   * active Claim the Member holds on the Workspace's Threads releases with
   * public Activities, its Attention and markers on those Threads clear, and
   * its Channel memberships there end; identity, Session, and remaining
   * participations are untouched.
   */
  leaveWorkspace(request: AgentTeamAuthorizedLeaveWorkspaceRequest): Promise<AgentTeamLedgerResult<AgentTeamLeaveWorkspaceResult>> {
    return this.enqueue(async () => {
      const existing = this.state.byRequest.get(request.requestId)
      if (existing !== undefined) {
        this.assertSameWorkspaceLeave(existing, request)
        return this.resolved(this.workspaceLeaveResult(existing))
      }
      this.assertHumanActor(request.actor)
      const member = this.requireMember(request.memberId)
      if (member.state === 'inactive') throw new Error(`Agent Member '${member.memberId}' is already inactive`)
      if (member.state === 'archived') throw new Error(`Agent Member '${member.memberId}' is already archived`)
      if (request.workspaceId === member.workspaceId) throw new Error(`Agent Member '${member.memberId}' cannot leave its default Workspace '${request.workspaceId}'; archive the Member instead`)
      if (!this.participatesIn(member.memberId, request.workspaceId)) throw new Error(`Agent Member '${member.memberId}' does not participate in Workspace '${request.workspaceId}'`)
      const threadRefs = this.workspaceThreadRefs(request.workspaceId)
      const releasedClaims = [...this.state.claims.values()]
        .filter(claim => claim.owner === member.memberId && claim.state === 'active' && threadRefs.has(claim.threadRef))
        .map(claim => Object.freeze({ ...claim, state: 'released' as const }))
      const projectedClaims = new Map(this.state.claims)
      for (const claim of releasedClaims) projectedClaims.set(claim.claimRef, claim)
      const sequence = this.nextSequence()
      const activities = this.releaseSummaries(releasedClaims, member.memberId, sequence)
      const threads = this.threadsForActivities(activities)
      const tasks = this.tasksForClaims(releasedClaims, projectedClaims)
      const inbox = this.removeMemberThreadInbox(member.memberId, threadRefs)
      const operation: AgentTeamMemberWorkspaceLeftOperation = Object.freeze({
        ...this.operationBase(request, sequence), kind: 'team/member-workspace-left',
        data: Object.freeze({ workspaceId: request.workspaceId, memberId: member.memberId,
          claims: Object.freeze(releasedClaims), activities, tasks, threads, inbox }),
      })
      await this.table.put(operation.operationId, operation)
      this.apply(operation)
      return this.committed(this.workspaceLeaveResult(operation))
    })
  }

  /**
   * Archive one Channel: hidden from every surface, facts kept recoverable.
   * Every active Claim on the Channel's Threads releases with one public
   * Activity per (owner, Thread), and every Member's Attention and markers
   * for those Threads clear — a hidden Channel must not leave Tasks stuck in
   * progress behind it or phantom unread counts.
   */
  archiveChannel(request: AgentTeamAuthorizedArchiveChannelRequest): Promise<AgentTeamLedgerResult<AgentTeamArchiveChannelResult>> {
    return this.enqueue(async () => {
      const existing = this.state.byRequest.get(request.requestId)
      if (existing !== undefined) {
        this.assertSameChannelArchival(existing, request)
        return this.resolved(this.channelArchivalResult(existing))
      }
      this.assertHumanActor(request.actor)
      const channel = this.requireChannel(request.workspaceId, request.channelRef)
      if (channel.state === 'archived') throw new Error(`Channel '${channel.channelRef}' is already archived`)
      const nextChannel = Object.freeze({ ...channel, state: 'archived' as const })
      const threadRefs = this.channelThreadRefs(channel.channelRef)
      const releasedClaims = [...this.state.claims.values()]
        .filter(claim => claim.state === 'active' && threadRefs.has(claim.threadRef))
        .map(claim => Object.freeze({ ...claim, state: 'released' as const }))
      const nextClaims = new Map(this.state.claims)
      for (const claim of releasedClaims) nextClaims.set(claim.claimRef, claim)
      const sequence = this.nextSequence()
      const owners = [...new Set(releasedClaims.map(claim => claim.owner))].sort()
      const activities = Object.freeze(owners.flatMap(owner => this.releaseSummaries(releasedClaims.filter(claim => claim.owner === owner), owner, sequence)))
      const threads = this.threadsForActivities(activities)
      const tasks = this.tasksForClaims(releasedClaims, nextClaims)
      const inbox = this.channelArchivalInbox(threadRefs)
      const operation: AgentTeamChannelArchivedOperation = Object.freeze({
        ...this.operationBase(request, sequence), kind: 'team/channel-archived',
        data: Object.freeze({ workspaceId: request.workspaceId, channel: nextChannel,
          claims: Object.freeze(releasedClaims), activities, tasks, threads, inbox }),
      })
      await this.table.put(operation.operationId, operation)
      this.apply(operation)
      return this.committed(this.channelArchivalResult(operation))
    })
  }

  sendMessage(request: AgentTeamAuthorizedSendMessageRequest): Promise<AgentTeamLedgerResult<AgentTeamSendMessageResult>> {
    return this.enqueue(async () => {
      // The Team Assistant enters here alone: the Host's supervision voice may
      // only deliver top-level Messages, never touch any other lane.
      const requestedActor = request.actor
      const actor = requestedActor.kind === 'assistant'
        ? (this.assertAssistantActor(requestedActor), requestedActor)
        : this.assertActorForWorkspace(requestedActor, request.workspaceId)
      const channel = this.requireActiveChannel(request.workspaceId, request.channelRef)
      if (actor.kind === 'member') this.requireMemberChannel(this.requireMember(actor.memberId), channel.channelRef)
      const body = request.body.trim()
      if (body === '') throw new Error('message body must not be empty')
      // Recipients are resolved before the request-id lookup: the stored
      // operation carries the merged set, so a retry has to re-derive the same
      // list for the collision check to prove it is the same request.
      const redirects = this.redirectedMentions(actor.memberId, channel, body, request.requestId)
      const recipients = this.withImplicitLeaderDelivery(actor,
        this.mergeMentionRecipients(this.mergeBodyMentions(actor.memberId, channel.channelRef, body, this.normalizeRecipients(request.actor, request.recipients)), redirects), channel)
      const parentTaskRef = this.resolveParentTaskRef(request, channel.channelRef)
      const existing = this.state.byRequest.get(request.requestId)
      if (existing !== undefined) {
        this.assertSameMessage(existing, request, recipients, parentTaskRef)
        return this.resolved(this.messageResult(existing))
      }
      this.assertMentionTargets(channel, recipients)
      this.assertDeliveryReachable(actor, request.workspaceId, recipients)
      // Top-level Task creation is open to every actor: mentioned Members join
      // the new Thread as followers. Only existing-Thread invitations stay
      // Human-gated (reply path).
      const sequence = this.nextSequence()
      const base = this.operationBase(request, sequence)
      const asTask = request.asTask !== false
      const threadRef = this.ref('thread')
      const taskRef = asTask ? this.ref('task') : undefined
      const task = taskRef === undefined ? undefined
        : Object.freeze({ taskRef, channelRef: channel.channelRef, threadRef, status: 'todo' as const, resolution: 'open' as const,
          ...(parentTaskRef === undefined ? {} : { parentTaskRef }) })
      const thread: AgentTeamThread = Object.freeze({ threadRef, ...(taskRef === undefined ? {} : { taskRef }), revision: sequence })
      const message: AgentTeamMessage = Object.freeze({
        messageRef: this.ref('message'), channelRef: channel.channelRef, threadRef, ...(taskRef === undefined ? {} : { taskRef }),
        sender: request.actor.memberId, body,
        ...(request.resolvedAttachments === undefined ? {} : { attachments: request.resolvedAttachments }),
        topLevel: true, sequence, occurredAt: base.occurredAt,
      })
      const started = [this.startAttention(request.actor.memberId, threadRef, sequence),
        ...recipients.filter(memberId => this.state.members.has(memberId))
          .map(memberId => this.startAttention(memberId, threadRef, sequence))]
      const inbox = this.messageInboxDelta(message, request.actor.memberId, recipients, started)
      const operation: AgentTeamMessageSentOperation = Object.freeze({
        ...base, kind: 'team/message-sent',
        data: Object.freeze({ workspaceId: request.workspaceId, mentions: recipients, message,
          ...(task === undefined ? {} : { task }), thread, inbox,
          ...(redirects.length === 0 ? {} : { redirectedMentions: redirects }) }),
      })
      await this.table.put(operation.operationId, operation)
      this.apply(operation)
      return this.committed(this.messageResult(operation))
    })
  }

  reply(request: AgentTeamAuthorizedReplyRequest): Promise<AgentTeamLedgerResult<AgentTeamReplyResult>> {
    return this.enqueue(async () => {
      const actor = this.assertActorForWorkspace(request.actor, request.workspaceId)
      const { task, thread, channelRef } = this.threadContextForActor(actor, request.workspaceId, request)
      const body = request.body.trim()
      if (body === '') throw new Error('message body must not be empty')
      const channel = this.requireChannel(request.workspaceId, channelRef)
      const redirects = this.redirectedMentions(actor.memberId, channel, body, request.requestId)
      const recipients = this.mergeMentionRecipients(this.mergeBodyMentions(actor.memberId, channelRef, body, this.normalizeRecipients(actor, request.recipients)), redirects)
      const redirectTargets = new Set(redirects.map(redirect => redirect.deliveredToMemberId))
      const existing = this.state.byRequest.get(request.requestId)
      if (existing !== undefined) {
        this.assertSameReply(existing, request, recipients)
        return this.resolved(this.replyResult(existing, this.undeliverableRecipients(actor, thread.threadRef, recipients, redirectTargets)))
      }
      this.assertMentionTargets(channel, recipients)
      this.assertDeliveryReachable(actor, request.workspaceId, recipients)
      const deferred = this.deferredThreadWrite(actor.memberId, task, thread, request.baseRevision)
      if (deferred !== undefined) return this.resolved(deferred)
      if (task?.resolution === 'closed') throw new Error(`Task '${task.taskRef}' is closed; reopen it before replying`)
      // An Agent cannot invite into an existing Thread, so a body mention the
      // Thread has never carried is dropped and reported back rather than
      // failing the send. The Human keeps the confirmation step, which is what
      // actually grants the invitation. A redirect is delivery, not an
      // invitation: the departed Member's call reaches its receiver without
      // that gate, so the receiver is exempt here and still gains Attention.
      const undelivered = this.undeliverableRecipients(actor, thread.threadRef, recipients, redirectTargets)
      const delivered = undelivered.length === 0 ? recipients : recipients.filter(memberId => !undelivered.includes(memberId))
      const unfollowedAgents = delivered.filter(memberId => this.state.members.has(memberId) && !this.isFollowing(thread.threadRef, memberId))
      const invited = unfollowedAgents.filter(memberId => redirectTargets.has(memberId) === false)
      // A Member that once took part in this Thread is delivered to directly:
      // re-joining a Thread it already belongs to is not an invitation.
      if (invited.length > 0 && actor.kind === 'human' && request.confirmationToken === undefined) {
        return this.resolved(this.issueConfirmation(request.actor, request.workspaceId, channelRef, body, delivered, task, thread))
      }
      if (request.confirmationToken !== undefined) {
        this.consumeConfirmation(request.confirmationToken, request.actor, request.workspaceId, channelRef,
          task, thread, body, delivered)
      }
      const sequence = this.nextSequence()
      const base = this.operationBase(request, sequence)
      const message: AgentTeamMessage = Object.freeze({
        messageRef: this.ref('message'), channelRef, threadRef: thread.threadRef,
        ...(task === undefined ? {} : { taskRef: task.taskRef }), sender: request.actor.memberId, body,
        ...(request.resolvedAttachments === undefined ? {} : { attachments: request.resolvedAttachments }),
        topLevel: false, sequence, occurredAt: base.occurredAt,
      })
      const nextThread: AgentTeamThread = Object.freeze({ ...thread, revision: sequence })
      // Writing in a Thread is taking part in it: a Human who replies to a
      // Thread an Agent opened starts following it, so the Agent's next answer
      // reaches the Human's Inbox. The reply itself is never unread for its
      // own author (`visibleToFollower`), so this only admits what comes after.
      const humanJoined = actor.kind === 'human' && !this.isFollowing(thread.threadRef, actor.memberId)
      const started = [
        ...(humanJoined ? [this.startAttention(actor.memberId, thread.threadRef, sequence)] : []),
        ...unfollowedAgents.map(memberId => this.startAttention(memberId, thread.threadRef, sequence)),
      ]
      const inbox = this.messageInboxDelta(message, request.actor.memberId, delivered, started)
      const operation: AgentTeamThreadRepliedOperation = Object.freeze({
        ...base, kind: 'team/thread-replied',
        data: Object.freeze({ workspaceId: request.workspaceId, baseRevision: request.baseRevision,
          mentions: delivered, message, ...(task === undefined ? {} : { task }), thread: nextThread, inbox,
          ...(redirects.length === 0 ? {} : { redirectedMentions: redirects }) }),
      })
      await this.table.put(operation.operationId, operation)
      this.apply(operation)
      return this.committed(this.replyResult(operation, undelivered))
    })
  }

  /**
   * The Team Assistant's one reply lane: extend a Thread the Assistant itself
   * anchored, so a recurring Host notice restates the current facts inside its
   * existing chain instead of minting a new Thread per episode. The anchor
   * sender is the authority boundary — the Assistant never enters a Thread a
   * Member or the Human started — and the Thread revision is resolved under
   * the ledger lock, so no stale-revision lane exists for the Host to retry.
   * Unfollowed named Members are pulled into the Thread exactly like a member
   * reply would (a newly designated leader picks up the chain), and the
   * unread-write guard does not apply: the Assistant has no Session to read
   * with, and its own Threads carry no fact it authored unread to itself.
   */
  assistantReply(request: AgentTeamAuthorizedAssistantReplyRequest): Promise<AgentTeamLedgerResult<AgentTeamReplyResult>> {
    return this.enqueue(async () => {
      this.assertAssistantActor(request.actor)
      const body = request.body.trim()
      if (body === '') throw new Error('message body must not be empty')
      const { task, thread, channelRef } = this.threadContextFrom(this.state, request.workspaceId, { threadRef: request.threadRef })
      const anchor = this.threadAnchor(thread.threadRef)
      if (anchor.sender !== AGENT_TEAM_ASSISTANT_MEMBER_ID) throw new Error(`the Team Assistant may only reply into a Thread it anchored itself ('${thread.threadRef}' was anchored by '${anchor.sender}')`)
      const channel = this.requireActiveChannel(request.workspaceId, channelRef)
      // Recipients are resolved before the request-id lookup, so a retry
      // re-derives the same stored list for the collision check.
      const redirects = this.redirectedMentions(request.actor.memberId, channel, body, request.requestId)
      const recipients = this.mergeMentionRecipients(this.mergeBodyMentions(request.actor.memberId, channel.channelRef, body, this.normalizeRecipients(request.actor, request.recipients)), redirects)
      const existing = this.state.byRequest.get(request.requestId)
      if (existing !== undefined) {
        if (existing.kind !== 'team/thread-replied' || existing.data.workspaceId !== request.workspaceId
          || existing.data.thread.threadRef !== request.threadRef || existing.data.message.body !== body
          || !this.sameList(existing.data.mentions, recipients)) this.throwRequestCollision(request.requestId)
        return this.resolved(this.replyResult(existing))
      }
      this.assertMentionTargets(channel, recipients)
      this.assertDeliveryReachable(request.actor, request.workspaceId, recipients)
      if (task?.resolution === 'closed') throw new Error(`Task '${task.taskRef}' is closed; reopen it before replying`)
      const sequence = this.nextSequence()
      const base = this.operationBase(request, sequence)
      const message: AgentTeamMessage = Object.freeze({
        messageRef: this.ref('message'), channelRef, threadRef: thread.threadRef,
        ...(task === undefined ? {} : { taskRef: task.taskRef }), sender: request.actor.memberId, body,
        topLevel: false, sequence, occurredAt: base.occurredAt,
      })
      const nextThread: AgentTeamThread = Object.freeze({ ...thread, revision: sequence })
      // A named Member that never took part in this chain joins it here: the
      // Host voice carries the same invite-by-delivery rule a member reply
      // does, minus the Human confirmation gate the Assistant never needs.
      const started = recipients
        .filter(memberId => this.state.members.has(memberId) && !this.isFollowing(thread.threadRef, memberId))
        .map(memberId => this.startAttention(memberId, thread.threadRef, sequence))
      const inbox = this.messageInboxDelta(message, request.actor.memberId, recipients, started)
      const operation: AgentTeamThreadRepliedOperation = Object.freeze({
        ...base, kind: 'team/thread-replied',
        data: Object.freeze({ workspaceId: request.workspaceId, baseRevision: thread.revision,
          mentions: recipients, message, ...(task === undefined ? {} : { task }), thread: nextThread, inbox,
          ...(redirects.length === 0 ? {} : { redirectedMentions: redirects }) }),
      })
      await this.table.put(operation.operationId, operation)
      this.apply(operation)
      return this.committed(this.replyResult(operation))
    })
  }

  /**
   * Post one Human-authorized Thread retro conclusion under the Team Assistant
   * identity. Mirrors {@link assistantReply} minus the anchor gate: the Human
   * who started the 复盘 session is the authority (`authorizedBy`), asserted
   * durable here, and the conclusion lands in the Thread under discussion.
   * Recipients, inbox delta, and the committed operation are identical to a
   * member reply, so projections and wakes derive unchanged.
   */
  threadRetroConclusion(request: AgentTeamThreadRetroConclusionRequest): Promise<AgentTeamLedgerResult<AgentTeamReplyResult>> {
    return this.enqueue(async () => {
      this.assertAssistantActor(request.actor)
      this.assertHumanActor(request.authorizedBy)
      const body = request.body.trim()
      if (body === '') throw new Error('message body must not be empty')
      const { task, thread, channelRef } = this.threadContextFrom(this.state, request.workspaceId, { threadRef: request.threadRef })
      const channel = this.requireActiveChannel(request.workspaceId, channelRef)
      // Recipients are resolved before the request-id lookup, so a retry
      // re-derives the same stored list for the collision check.
      const redirects = this.redirectedMentions(request.actor.memberId, channel, body, request.requestId)
      const recipients = this.mergeMentionRecipients(this.mergeBodyMentions(request.actor.memberId, channel.channelRef, body, this.normalizeRecipients(request.actor, request.recipients)), redirects)
      const existing = this.state.byRequest.get(request.requestId)
      if (existing !== undefined) {
        if (existing.kind !== 'team/thread-replied' || existing.data.workspaceId !== request.workspaceId
          || existing.data.thread.threadRef !== request.threadRef || existing.data.message.body !== body
          || !this.sameList(existing.data.mentions, recipients)) this.throwRequestCollision(request.requestId)
        return this.resolved(this.replyResult(existing))
      }
      this.assertMentionTargets(channel, recipients)
      this.assertDeliveryReachable(request.actor, request.workspaceId, recipients)
      if (task?.resolution === 'closed') throw new Error(`Task '${task.taskRef}' is closed; reopen it before recording a retro conclusion`)
      const sequence = this.nextSequence()
      const base = this.operationBase(request, sequence)
      const message: AgentTeamMessage = Object.freeze({
        messageRef: this.ref('message'), channelRef, threadRef: thread.threadRef,
        ...(task === undefined ? {} : { taskRef: task.taskRef }), sender: request.actor.memberId, body,
        topLevel: false, sequence, occurredAt: base.occurredAt,
      })
      const nextThread: AgentTeamThread = Object.freeze({ ...thread, revision: sequence })
      const started = recipients
        .filter(memberId => this.state.members.has(memberId) && !this.isFollowing(thread.threadRef, memberId))
        .map(memberId => this.startAttention(memberId, thread.threadRef, sequence))
      const inbox = this.messageInboxDelta(message, request.actor.memberId, recipients, started)
      const operation: AgentTeamThreadRepliedOperation = Object.freeze({
        ...base, kind: 'team/thread-replied',
        data: Object.freeze({ workspaceId: request.workspaceId, baseRevision: thread.revision,
          mentions: recipients, message, ...(task === undefined ? {} : { task }), thread: nextThread, inbox,
          ...(redirects.length === 0 ? {} : { redirectedMentions: redirects }) }),
      })
      await this.table.put(operation.operationId, operation)
      this.apply(operation)
      return this.committed(this.replyResult(operation))
    })
  }

  /**
   * Newest-first Thread anchors the Team Assistant authored in one Workspace,
   * bounded: the Host's notice lanes scan these for their own markers to
   * decide whether the next delivery extends an existing chain or opens one.
   * Only active-Channel anchors carry; the body is the untruncated anchor
   * text the marker match needs.
   */
  assistantThreadAnchorsInWorkspace(workspaceId: WorkspaceId, limit = 100): readonly {
    readonly messageRef: AgentTeamMessageRef
    readonly threadRef: AgentTeamThreadRef
    readonly channelRef: AgentTeamChannelRef
    readonly taskRef?: AgentTeamTaskRef
    readonly body: string
    readonly sequence: number
    readonly occurredAt: string
  }[] {
    const entries: { readonly messageRef: AgentTeamMessageRef; readonly threadRef: AgentTeamThreadRef; readonly channelRef: AgentTeamChannelRef; readonly taskRef?: AgentTeamTaskRef; readonly body: string; readonly sequence: number; readonly occurredAt: string }[] = []
    for (let index = this.state.orderedFacts.length - 1; index >= 0 && entries.length < limit; index -= 1) {
      const fact = this.state.orderedFacts[index]!
      if (fact.kind !== 'message') continue
      const message = fact.message
      if (!message.topLevel || message.sender !== AGENT_TEAM_ASSISTANT_MEMBER_ID) continue
      const channel = this.state.channels.get(message.channelRef)
      if (channel === undefined || channel.workspaceId !== workspaceId || channel.state !== 'active') continue
      entries.push(Object.freeze({
        messageRef: message.messageRef, threadRef: message.threadRef, channelRef: message.channelRef,
        ...(message.taskRef === undefined ? {} : { taskRef: message.taskRef }),
        body: message.body, sequence: message.sequence, occurredAt: message.occurredAt ?? '',
      }))
    }
    return Object.freeze(entries)
  }

  /**
   * Human correction of one Human-sent Message. The Message identity never
   * moves; the body is replaced and every mentioned Member who already read
   * the old body gets a fresh direct marker, so the corrected instruction is
   * re-delivered as unread work instead of diverging silently from what the
   * Members saw.
   */
  editMessage(request: AgentTeamAuthorizedEditMessageRequest): Promise<AgentTeamLedgerResult<AgentTeamEditMessageResult>> {
    return this.enqueue(async () => {
      const existing = this.state.byRequest.get(request.requestId)
      if (existing !== undefined) {
        this.assertSameMessageEdit(existing, request)
        return this.resolved(this.messageEditResult(existing))
      }
      this.assertHumanActor(request.actor)
      const prior = this.state.messagesByRef.get(request.messageRef)
      if (prior === undefined) throw new Error(`unknown Message '${request.messageRef}'`)
      this.assertThreadChannelActive(prior.channelRef)
      if (prior.sender !== this.initialization().data.humanMemberId) throw new Error('only your own Messages can be edited')
      if (prior.recalledAt !== undefined) throw new Error('a recalled Message cannot be edited')
      const body = request.body.trim()
      if (body === '') throw new Error('message body must not be empty')
      if (body === prior.body) throw new Error('the edited body is identical to the current body')
      const sequence = this.nextSequence()
      const message: AgentTeamMessage = Object.freeze({ ...prior, body })
      const threadPrior = this.requireThread(prior.threadRef)
      const thread: AgentTeamThread = Object.freeze({ ...threadPrior, revision: sequence })
      const inbox = this.editRedeliveryDeltaFrom(this.state, prior)
      const operation: AgentTeamMessageEditedOperation = Object.freeze({
        ...this.operationBase(request, sequence), kind: 'team/message-edited',
        data: Object.freeze({ workspaceId: request.workspaceId, message, thread, inbox }),
      })
      await this.table.put(operation.operationId, operation)
      this.apply(operation)
      return this.committed(this.messageEditResult(operation))
    })
  }

  /**
   * Human retraction or deletion of one Human-sent Message. Both modes stamp
   * `recalledAt`, remove every direct marker the Message still holds, and
   * advance the Thread revision; `deleted` additionally removes the fact from
   * every timeline surface. The Thread anchor is undeletable — it defines the
   * Thread's identity on every projection that reads it, and retraction hides
   * its body while keeping the Thread meaningful.
   */
  recallMessage(request: AgentTeamAuthorizedRecallMessageRequest): Promise<AgentTeamLedgerResult<AgentTeamRecallMessageResult>> {
    return this.enqueue(async () => {
      const existing = this.state.byRequest.get(request.requestId)
      if (existing !== undefined) {
        this.assertSameMessageRecall(existing, request)
        return this.resolved(this.messageRecallResult(existing))
      }
      this.assertHumanActor(request.actor)
      const prior = this.state.messagesByRef.get(request.messageRef)
      if (prior === undefined) throw new Error(`unknown Message '${request.messageRef}'`)
      this.assertThreadChannelActive(prior.channelRef)
      if (prior.sender !== this.initialization().data.humanMemberId) throw new Error('only your own Messages can be recalled')
      if (prior.recalledAt !== undefined) throw new Error(`Message '${request.messageRef}' is already recalled`)
      if (request.mode === 'deleted' && this.state.anchorByThread.get(prior.threadRef)?.messageRef === prior.messageRef) {
        throw new Error('the anchor Message of a Thread cannot be deleted; retract it instead')
      }
      const sequence = this.nextSequence()
      const base = this.operationBase(request, sequence)
      // The recall stamp is the operation's own instant, so replay validation
      // can re-derive the snapshot exactly instead of trusting a free field.
      const message: AgentTeamMessage = Object.freeze({ ...prior, recalledAt: base.occurredAt })
      const threadPrior = this.requireThread(prior.threadRef)
      const thread: AgentTeamThread = Object.freeze({ ...threadPrior, revision: sequence })
      const inbox = this.recallCleanupDeltaFrom(this.state, prior)
      const operation: AgentTeamMessageRecalledOperation = Object.freeze({
        ...base, kind: 'team/message-recalled',
        data: Object.freeze({ workspaceId: request.workspaceId, mode: request.mode, message, thread, inbox }),
      })
      await this.table.put(operation.operationId, operation)
      this.apply(operation)
      return this.committed(this.messageRecallResult(operation))
    })
  }

  promoteThread(request: AgentTeamAuthorizedPromoteThreadRequest): Promise<AgentTeamLedgerResult<AgentTeamPromoteThreadResult>> {
    return this.enqueue(async () => {
      const existing = this.state.byRequest.get(request.requestId)
      if (existing !== undefined) {
        this.assertSamePromotion(existing, request)
        return this.resolved(this.promotionResult(existing))
      }
      this.assertHumanActor(request.actor)
      const { task: existingTask, thread, channelRef } = this.threadContextForActor(request.actor, request.workspaceId, request)
      if (existingTask !== undefined) throw new Error(`Thread '${thread.threadRef}' already has Task '${existingTask.taskRef}'`)
      const deferred = this.deferredThreadWrite(request.actor.memberId, undefined, thread, request.baseRevision)
      if (deferred !== undefined) return this.resolved(deferred)
      const sequence = this.nextSequence()
      const base = this.operationBase(request, sequence)
      const taskRef = this.ref('task')
      const task: AgentTeamTask = Object.freeze({ taskRef, channelRef, threadRef: thread.threadRef, status: 'todo', resolution: 'open' })
      const nextThread: AgentTeamThread = Object.freeze({ threadRef: thread.threadRef, taskRef, revision: sequence })
      const activity: AgentTeamTaskActivity = Object.freeze({ activityRef: this.ref('activity'), kind: 'promote',
        taskRef, threadRef: thread.threadRef, actor: request.actor.memberId, sequence })
      const inbox = this.promoteThreadInbox(activity, thread.threadRef)
      const operation: AgentTeamThreadPromotedOperation = Object.freeze({
        ...base, kind: 'team/thread-promoted',
        data: Object.freeze({ workspaceId: request.workspaceId, baseRevision: request.baseRevision,
          activity, task, thread: nextThread, inbox }),
      })
      await this.table.put(operation.operationId, operation)
      this.apply(operation)
      return this.committed(this.promotionResult(operation))
    })
  }

  changeClaim(request: AgentTeamAuthorizedClaimRequest): Promise<AgentTeamLedgerResult<AgentTeamClaimResult>> {
    return this.enqueue(async () => {
      const existing = this.state.byRequest.get(request.requestId)
      if (existing !== undefined) {
        this.assertSameClaim(existing, request)
        return this.resolved(this.claimResult(existing))
      }
      const actor = this.assertActorForWorkspace(request.actor, request.workspaceId)
      const { task, thread } = this.threadForActor(actor, request.workspaceId, request.taskRef)
      const deferred = this.deferredThreadWrite(actor.memberId, task, thread, request.baseRevision)
      if (deferred !== undefined) return this.resolved(deferred)
      if (task.resolution !== 'open') throw new Error(`Task '${task.taskRef}' is ${task.status}; reopen it before changing Claims`)
      if (actor.kind !== 'member') throw new Error('Human cannot change an Agent Claim')
      // Queue occupancy: an assigned Task routes to its queued Member. Another
      // Member taking it would defeat the routing decision, so only the
      // queue's owner (or a task queued to nobody) may claim.
      const queueOwner = this.state.queueByTask.get(task.taskRef)
      if (request.action === 'claim' && queueOwner !== undefined && queueOwner !== actor.memberId) {
        const owner = this.requireMember(queueOwner)
        throw new Error(`Task '${task.taskRef}' is queued for @${owner.handle}; only the queued Member can claim it`)
      }
      let claim: AgentTeamClaim
      let kind: AgentTeamClaimChangedOperation['kind']
      let activityKind: AgentTeamClaimActivity['kind']
      if (request.action === 'claim') {
        if (request.claimRef !== undefined) throw new Error('claim action does not accept claimRef')
        const direction = request.direction?.trim() ?? ''
        const normalizedDirection = this.normalizeDirection(direction)
        if (normalizedDirection === '') throw new Error('claim direction must not be empty')
        if ([...this.state.claims.values()].some(candidate => candidate.taskRef === task.taskRef
          && candidate.state === 'active' && candidate.normalizedDirection === normalizedDirection)) {
          throw new Error(`Direction '${direction}' already has an active Claim`)
        }
        claim = Object.freeze({ claimRef: this.ref('claim'), taskRef: task.taskRef, threadRef: task.threadRef,
          owner: actor.memberId, direction, normalizedDirection, state: 'active' })
        kind = 'team/claim-created'
        activityKind = 'claim'
      } else {
        if (request.direction !== undefined) throw new Error(`${request.action} action does not accept direction`)
        const previous = request.claimRef === undefined ? undefined : this.state.claims.get(this.requireRefKey(this.state.claims, request.claimRef, 'claim', 'Claim'))
        if (previous === undefined) {
          throw new Error(`unknown Claim '${request.claimRef ?? ''}'${request.claimRef === undefined ? '' : this.unknownRefHint(request.claimRef, 'claim', 'Claim')}`)
        }
        if (previous.taskRef !== task.taskRef || previous.owner !== actor.memberId) {
          throw new Error('Member can modify only its own Claim on this Task')
        }
        if (previous.state !== 'active') throw new Error(`Claim '${previous.claimRef}' is already ${previous.state}`)
        claim = Object.freeze({ ...previous, state: request.action === 'done' ? 'done' : 'released' })
        kind = request.action === 'done' ? 'team/claim-done' : 'team/claim-released'
        activityKind = request.action
      }
      const sequence = this.nextSequence()
      const projected = new Map(this.state.claims).set(claim.claimRef, claim)
      const nextTask: AgentTeamTask = Object.freeze({ ...task, status: this.deriveTaskStatus(task.taskRef, projected.values()) })
      const nextThread: AgentTeamThread = Object.freeze({ ...thread, revision: sequence })
      const activity: AgentTeamClaimActivity = Object.freeze({
        activityRef: this.ref('activity'), kind: activityKind, taskRef: task.taskRef,
        threadRef: task.threadRef, actor: actor.memberId, claimRef: claim.claimRef, sequence,
      })
      const ownAttention = request.action === 'claim' && actor.kind === 'member' && !this.isFollowing(thread.threadRef, actor.memberId)
        ? [this.startAttention(actor.memberId, thread.threadRef, sequence)] : []
      const inbox = this.inboxDelta(ownAttention)
      const operation: AgentTeamClaimChangedOperation = Object.freeze({
        ...this.operationBase(request, sequence), kind,
        data: Object.freeze({ workspaceId: request.workspaceId, baseRevision: request.baseRevision,
          activity, claim, task: nextTask, thread: nextThread, inbox }),
      }) as AgentTeamClaimChangedOperation
      await this.table.put(operation.operationId, operation)
      this.apply(operation)
      return this.committed(this.claimResult(operation))
    })
  }

  changeTask(request: AgentTeamAuthorizedTaskRequest): Promise<AgentTeamLedgerResult<AgentTeamTaskResult>> {
    return this.enqueue(async () => {
      const existing = this.state.byRequest.get(request.requestId)
      if (existing !== undefined) {
        this.assertSameTask(existing, request)
        return this.resolved(this.taskResult(existing))
      }
      this.assertHumanActor(request.actor)
      const { task, thread } = this.threadForActor(request.actor, request.workspaceId, request.taskRef)
      const deferred = this.deferredThreadWrite(request.actor.memberId, task, thread, request.baseRevision)
      if (deferred !== undefined) return this.resolved(deferred)
      return this.committed(await this.commitTaskChange(request, task, thread))
    })
  }

  /**
   * The one Task-resolution commit behind both Human write paths — the
   * Thread-page single write (which has already cleared the unread and
   * baseRevision fences) and the Human batch (whose selection is its own
   * intent). Guards, Claim transitions, and the team/task-changed operation
   * live here exactly once; a refused transition throws and each caller
   * reports that in its own shape.
   */
  private async commitTaskChange(request: AgentTeamAuthorizedTaskRequest, task: AgentTeamTask, thread: AgentTeamThread): Promise<Extract<AgentTeamTaskResult, { kind: 'committed' }>> {
    if (request.action === 'accept' && task.resolution !== 'open') throw new Error(`Task '${task.taskRef}' is already ${task.resolution}`)
    if (request.action === 'close' && task.resolution === 'closed') throw new Error(`Task '${task.taskRef}' is already closed`)
    // Acceptance normally waits for every Claim to finish (in_review);
    // a Human may also accept early while work is in progress, which then
    // completes the still-active Claims inside the same atomic operation.
    // A never-claimed todo Task may be accepted directly as well: work
    // finished outside the ledger is declared complete by the Human.
    if (request.action === 'accept' && task.status !== 'in_review' && task.status !== 'in_progress' && task.status !== 'todo') {
      throw new Error(`Task '${task.taskRef}' must be in_review, in_progress, or todo before acceptance`)
    }
    const priorActiveClaims = [...this.state.claims.values()].filter(claim => claim.taskRef === task.taskRef && claim.state === 'active')
    if (request.action === 'accept' && task.status === 'in_progress' && priorActiveClaims.length === 0) {
      throw new Error(`Task '${task.taskRef}' has no active Claims to complete for early acceptance`)
    }
    if (request.action === 'reopen' && task.resolution === 'open') throw new Error(`Task '${task.taskRef}' is already open`)
    const sequence = this.nextSequence()
    const claims = [...this.state.claims.values()].filter(claim => claim.taskRef === task.taskRef).map(claim =>
      request.action === 'close' && claim.state === 'active' ? Object.freeze({ ...claim, state: 'released' as const })
        : request.action === 'accept' && claim.state === 'active' ? Object.freeze({ ...claim, state: 'done' as const })
          : claim)
    const releasedClaims = claims.filter(claim => claim.state === 'released' && this.state.claims.get(claim.claimRef)?.state === 'active')
    const completedClaims = claims.filter(claim => claim.state === 'done' && this.state.claims.get(claim.claimRef)?.state === 'active')
    // Every done Claim at commit time — pre-finished and atomically
    // completed alike — is the acceptance discriminator: the one list
    // accept markers deliver from, so a normal accept no longer stays
    // silent about the Members whose work it accepted. Sorted lexically
    // so replay validation compares stably regardless of claim-ref
    // generation order.
    const acceptedClaims = request.action === 'accept'
      ? claims.filter(claim => claim.state === 'done').sort((left, right) => left.claimRef.localeCompare(right.claimRef))
      : []
    const resolution = request.action === 'reopen' ? 'open' as const : request.action === 'accept' ? 'accepted' as const : 'closed' as const
    const status = resolution === 'accepted' ? 'done' as const : resolution === 'closed' ? 'closed' as const
      : this.deriveTaskStatus(task.taskRef, claims)
    const nextTask: AgentTeamTask = Object.freeze({ ...task, resolution, status })
    const nextThread: AgentTeamThread = Object.freeze({ ...thread, revision: sequence })
    const activity: AgentTeamTaskActivity = Object.freeze({ activityRef: this.ref('activity'), kind: request.action,
      taskRef: task.taskRef, threadRef: task.threadRef, actor: request.actor.memberId, sequence,
      ...(releasedClaims.length === 0 ? {} : { releasedClaimRefs: Object.freeze(releasedClaims.map(claim => claim.claimRef)) }),
      ...(completedClaims.length === 0 ? {} : { completedClaimRefs: Object.freeze(completedClaims.map(claim => claim.claimRef)) }),
      ...(request.action === 'accept' ? { acceptedClaimRefs: Object.freeze(acceptedClaims.map(claim => claim.claimRef)) } : {}) })
    const inbox = request.action === 'close'
      ? this.closeThreadInbox(activity, thread.threadRef)
      : request.action === 'reopen'
        ? this.reopenThreadInbox(activity, thread.threadRef)
        : this.acceptThreadInbox(activity, thread.threadRef, acceptedClaims.map(claim => claim.owner))
    const operation: AgentTeamTaskChangedOperation = Object.freeze({
      ...this.operationBase(request, sequence), kind: 'team/task-changed',
      data: Object.freeze({ workspaceId: request.workspaceId, baseRevision: request.baseRevision,
        activity, task: nextTask, thread: nextThread, claims: Object.freeze(claims), inbox }),
    })
    await this.table.put(operation.operationId, operation)
    this.apply(operation)
    return this.taskResult(operation)
  }

  /**
   * Human batch resolution: every requested Task resolves inside one
   * serialized turn, each as its own team/task-changed operation whose
   * requestId derives from the batch's, so a retried batch replays the
   * committed Tasks instead of re-committing them. The Host resolves each
   * Thread's revision at commit time, and the unread and baseRevision fences
   * that guard a Thread-page write do not apply here: the selection comes
   * from the Task list the Host itself projected, so demanding a prior read
   * of every Thread would end the batch before it began. One refused Task
   * never blocks the rest — its outcome carries the ledger's own reason, and
   * an already-resolved Task is reported as such rather than as an error.
   */
  async changeTasks(request: AgentTeamAuthorizedTasksBatchRequest): Promise<AgentTeamLedgerResult<AgentTeamTasksBatchResult>> {
    return await this.enqueue(async () => {
      this.assertHumanActor(request.actor)
      const outcomes: AgentTeamTaskBatchOutcome[] = []
      let committedAny = false
      for (const taskRef of new Set(request.taskRefs)) {
        const perTaskRequestId = `${request.requestId}:${taskRef}` as AgentTeamRequestId
        const existing = this.state.byRequest.get(perTaskRequestId)
        if (existing !== undefined) {
          // A retried batch keeps its identity per Task, so the replay check
          // compares everything the client authored — action, Workspace, Task
          // — but not baseRevision, which the Host resolved, not the client.
          if (existing.kind !== 'team/task-changed' || !this.sameActor(existing.actor, request.actor)
            || existing.data.workspaceId !== request.workspaceId || existing.data.task.taskRef !== taskRef
            || existing.data.activity.kind !== request.action) this.throwRequestCollision(request.requestId)
          outcomes.push(Object.freeze({ kind: 'committed', taskRef, receipt: this.receipt(existing), task: existing.data.task, thread: existing.data.thread, activity: existing.data.activity }))
          continue
        }
        try {
          const { task, thread } = this.threadForActor(request.actor, request.workspaceId, taskRef)
          if ((request.action === 'accept' && task.resolution !== 'open')
            || (request.action === 'close' && task.resolution === 'closed')
            || (request.action === 'reopen' && task.resolution === 'open')) {
            outcomes.push(Object.freeze({ kind: 'already_resolved', taskRef, task }))
            continue
          }
          const committed = await this.commitTaskChange(
            Object.freeze({ requestId: perTaskRequestId, workspaceId: request.workspaceId, taskRef, action: request.action, baseRevision: thread.revision, actor: request.actor }),
            task, thread)
          committedAny = true
          outcomes.push(Object.freeze({ kind: 'committed', taskRef, receipt: committed.receipt, task: committed.task, thread: committed.thread, activity: committed.activity }))
        } catch (error) {
          outcomes.push(Object.freeze({ kind: 'failed', taskRef, reason: error instanceof Error ? error.message : String(error) }))
        }
      }
      // A fully replayed retry commits nothing new, exactly like a replayed
      // single write; a mixed one reports committed at the result level and
      // its per-Task outcomes tell the two apart.
      return committedAny
        ? this.committed(Object.freeze({ outcomes: Object.freeze(outcomes) }))
        : this.resolved(Object.freeze({ outcomes: Object.freeze(outcomes) }))
    })
  }

  /**
   * Queue open Tasks onto one Member's private task queue: append, or insert
   * at an explicit position when the Human or Leader ranks the work. Queue
   * authority is Human-or-Leader; the target Member itself has no queue write.
   * Occupancy follows from the assignment: once a Task is queued, only its
   * queued Member may claim it.
   */
  queueAssign(request: AgentTeamAuthorizedQueueAssignRequest): Promise<AgentTeamLedgerResult<AgentTeamQueueResult>> {
    return this.enqueue(async () => {
      const existing = this.state.byRequest.get(request.requestId)
      if (existing !== undefined) {
        this.assertSameQueueAssign(existing, request)
        return this.resolved(this.queueResult(existing))
      }
      this.assertQueueActor(request.actor, request.workspaceId)
      const member = this.requireQueueMember(request.memberId, request.workspaceId)
      if (request.items.length === 0) throw new Error('queue assignment must carry at least one Task')
      if (request.items.length > MAX_QUEUE_ASSIGN_ITEMS) throw new Error(`queue assignment carries at most ${MAX_QUEUE_ASSIGN_ITEMS} Tasks per request`)
      const key = memberQueueKey(member.memberId, request.workspaceId)
      const queue = this.state.queues.get(key) ?? []
      if (request.atIndex !== undefined && (!Number.isInteger(request.atIndex) || request.atIndex < 0)) {
        throw new Error('queue atIndex must be a non-negative integer position')
      }
      if (request.atIndex !== undefined && request.atIndex > queue.length) {
        throw new Error(`queue atIndex ${request.atIndex} is past the end of the ${queue.length}-entry queue`)
      }
      if (queue.length + request.items.length > MAX_QUEUE_ENTRIES) {
        throw new Error(`queueing ${request.items.length} more Tasks would exceed the ${MAX_QUEUE_ENTRIES}-entry queue limit for '${member.handle}'`)
      }
      const seen = new Set<string>()
      for (const item of request.items) {
        if (seen.has(item.taskRef)) throw new Error(`Task '${item.taskRef}' appears twice in one assignment`)
        seen.add(item.taskRef)
        const task = this.state.tasks.get(this.requireRefKey(this.state.tasks, item.taskRef, 'task', 'Task'))
        if (task === undefined) throw new Error(`unknown Task '${item.taskRef}'`)
        if (this.workspaceOfTask(task) !== request.workspaceId) throw new Error(`Task '${item.taskRef}' does not live in Workspace '${request.workspaceId}'`)
        if (task.resolution !== 'open' || this.deriveResolvedTaskStatus(task, this.state.claims.values()) !== 'todo') {
          throw new Error(`Task '${item.taskRef}' is ${this.deriveResolvedTaskStatus(task, this.state.claims.values())}; only open todo Tasks can be queued`)
        }
        const queuedFor = this.state.queueByTask.get(task.taskRef)
        if (queuedFor !== undefined) {
          throw new Error(`Task '${item.taskRef}' is already queued for '${this.requireMember(queuedFor).handle}'`)
        }
        if (!this.isChannelMember(task.channelRef, member.memberId)) {
          throw new Error(`Member '${member.handle}' has not joined Channel '${task.channelRef}', so it cannot read or claim '${item.taskRef}'`)
        }
        if (item.note !== undefined && (item.note.trim() === '' || item.note.trim().length > QUEUE_NOTE_MAX_CHARS)) {
          throw new Error(`queue note must be non-empty and at most ${QUEUE_NOTE_MAX_CHARS} characters`)
        }
      }
      const base = this.operationBase(request, this.nextSequence())
      const entries = request.items.map(item => Object.freeze({
        entryRef: this.ref('entry'),
        taskRef: item.taskRef,
        ...(item.note === undefined ? {} : { note: item.note.trim() }),
        addedBy: request.actor.memberId,
        addedAt: base.occurredAt,
      })) as AgentTeamQueueEntry[]
      const operation: AgentTeamQueueAssignedOperation = Object.freeze({
        ...base, kind: 'team/queue-assigned',
        data: Object.freeze({
          workspaceId: request.workspaceId, memberId: member.memberId, entries: Object.freeze(entries),
          ...(request.atIndex === undefined ? {} : { atIndex: request.atIndex }),
        }),
      })
      await this.table.put(operation.operationId, operation)
      this.apply(operation)
      return this.committed(this.queueResult(operation))
    })
  }

  /**
   * Amend one Member's queue in place: remove a pending entry, retune one
   * entry's note, or reorder the whole queue. Removal and reordering touch
   * pending entries only — a claimed or handed-off entry is the Task
   * lifecycle's to retire, not the queue's.
   */
  queueAmend(request: AgentTeamAuthorizedQueueAmendRequest): Promise<AgentTeamLedgerResult<AgentTeamQueueResult>> {
    return this.enqueue(async () => {
      const existing = this.state.byRequest.get(request.requestId)
      if (existing !== undefined) {
        this.assertSameQueueAmend(existing, request)
        return this.resolved(this.queueResult(existing))
      }
      this.assertQueueActor(request.actor, request.workspaceId)
      const member = this.requireQueueMember(request.memberId, request.workspaceId)
      const key = memberQueueKey(member.memberId, request.workspaceId)
      const queue = this.state.queues.get(key)
      if (queue === undefined || queue.length === 0) throw new Error(`Member '${member.handle}' holds no task queue here`)
      if (request.action === 'remove') {
        if (request.entryRef === undefined) throw new Error('queue remove requires the entry to remove')
        const entry = this.requireQueueEntry(queue, request.entryRef)
        if (this.queueEntryStanding(entry) !== 'pending') throw new Error(`queue entry '${entry.entryRef}' is already started; release or resolve its Task first`)
      } else if (request.action === 'modify') {
        if (request.entryRef === undefined) throw new Error('queue modify requires the entry to retune')
        this.requireQueueEntry(queue, request.entryRef)
        if (request.note !== undefined && (request.note.trim() === '' || request.note.trim().length > QUEUE_NOTE_MAX_CHARS)) {
          throw new Error(`queue note must be non-empty and at most ${QUEUE_NOTE_MAX_CHARS} characters`)
        }
      } else {
        if (request.order === undefined) throw new Error('queue reorder requires the full new order')
        if (request.order.length !== queue.length
          || new Set(request.order).size !== queue.length
          || !queue.every(entry => request.order!.includes(entry.entryRef))) {
          throw new Error('queue reorder must be a permutation of the queue\'s current entries')
        }
      }
      const operation: AgentTeamQueueAmendedOperation = Object.freeze({
        ...this.operationBase(request, this.nextSequence()), kind: 'team/queue-amended',
        data: Object.freeze({
          workspaceId: request.workspaceId, memberId: member.memberId, action: request.action,
          ...(request.entryRef === undefined ? {} : { entryRef: request.entryRef }),
          ...(request.action === 'modify' ? { note: request.note?.trim() } : {}),
          ...(request.order === undefined ? {} : { order: Object.freeze(request.order) }),
        }),
      })
      await this.table.put(operation.operationId, operation)
      this.apply(operation)
      return this.committed(this.queueResult(operation))
    })
  }

  /**
   * Move one pending queue entry from one Member's queue to another's in one
   * atomic operation — the Human reassignment path. Both members must be able
   * to serve the Task: the target joins the Task's Channel or the move
   * refuses, so a queue entry never routes work its Member cannot read.
   */
  queueReassign(request: AgentTeamAuthorizedQueueReassignRequest): Promise<AgentTeamLedgerResult<AgentTeamQueueReassignResult>> {
    return this.enqueue(async () => {
      const existing = this.state.byRequest.get(request.requestId)
      if (existing !== undefined) {
        this.assertSameQueueReassign(existing, request)
        return this.resolved(this.queueReassignResult(existing))
      }
      this.assertQueueActor(request.actor, request.workspaceId)
      if (request.fromMemberId === request.toMemberId) throw new Error('queue reassignment needs two different Members')
      const from = this.requireQueueMember(request.fromMemberId, request.workspaceId)
      const to = this.requireQueueMember(request.toMemberId, request.workspaceId)
      const fromQueue = this.state.queues.get(memberQueueKey(from.memberId, request.workspaceId))
      if (fromQueue === undefined) throw new Error(`Member '${from.handle}' holds no task queue here`)
      const entry = this.requireQueueEntry(fromQueue, request.entryRef)
      if (this.queueEntryStanding(entry) !== 'pending') {
        throw new Error(`queue entry '${entry.entryRef}' is already started; release or resolve its Task before reassigning`)
      }
      const task = this.state.tasks.get(this.requireRefKey(this.state.tasks, entry.taskRef, 'task', 'Task'))!
      if (!this.isChannelMember(task.channelRef, to.memberId)) {
        throw new Error(`Member '${to.handle}' has not joined Channel '${task.channelRef}', so it cannot read or claim '${entry.taskRef}'`)
      }
      const toQueue = this.state.queues.get(memberQueueKey(to.memberId, request.workspaceId)) ?? []
      if (toQueue.length + 1 > MAX_QUEUE_ENTRIES) {
        throw new Error(`queueing one more Task would exceed the ${MAX_QUEUE_ENTRIES}-entry queue limit for '${to.handle}'`)
      }
      const operation: AgentTeamQueueReassignedOperation = Object.freeze({
        ...this.operationBase(request, this.nextSequence()), kind: 'team/queue-reassigned',
        data: Object.freeze({ workspaceId: request.workspaceId, entry, fromMemberId: from.memberId, toMemberId: to.memberId }),
      })
      await this.table.put(operation.operationId, operation)
      this.apply(operation)
      return this.committed(this.queueReassignResult(operation))
    })
  }

  removeMember(request: AgentTeamAuthorizedRemoveMemberRequest): Promise<AgentTeamLedgerResult<AgentTeamRemoveMemberResult>> {
    return this.enqueue(async () => {
      const existing = this.state.byRequest.get(request.requestId)
      if (existing !== undefined) {
        this.assertSameRemoval(existing, request)
        return this.resolved(this.removalResult(existing))
      }
      this.assertHumanActor(request.actor)
      const member = this.requireMember(request.memberId)
      if (member.state === 'inactive') throw new Error(`Agent Member '${member.memberId}' is already inactive`)
      const nextMember = Object.freeze({ ...member, state: 'inactive' as const })
      const releasedClaims = [...this.state.claims.values()].filter(claim => claim.owner === member.memberId && claim.state === 'active')
        .map(claim => Object.freeze({ ...claim, state: 'released' as const }))
      const projectedClaims = new Map(this.state.claims)
      for (const claim of releasedClaims) projectedClaims.set(claim.claimRef, claim)
      const sequence = this.nextSequence()
      const activities = this.releaseSummaries(releasedClaims, member.memberId, sequence)
      const threads = this.threadsForActivities(activities)
      const tasks = this.tasksForClaims(releasedClaims, projectedClaims)
      // The Member leaves entirely, so Attention and markers clear on every
      // Thread — taskless ones too — matching the replay validator's scope.
      const threadRefs = new Set(this.state.threads.keys())
      const inbox = this.removeMemberThreadInbox(member.memberId, threadRefs)
      const operation: AgentTeamMemberRemovedOperation = Object.freeze({
        ...this.operationBase(request, sequence), kind: 'team/member-removed',
        data: Object.freeze({ member: nextMember, claims: Object.freeze(releasedClaims), activities, tasks, threads, inbox }),
      })
      await this.table.put(operation.operationId, operation)
      this.apply(operation)
      this.confirmations.clear()
      return this.committed(this.removalResult(operation))
    })
  }

  /**
   * Archive one Member: hidden from every surface, data kept recoverable.
   * The release shape matches removal — active Claims release with public
   * Activities and the Member's Attention/markers clear — because a hidden
   * Member must not leave Tasks stuck in progress or phantom unread counts.
   */
  archiveMember(request: AgentTeamAuthorizedArchiveMemberRequest): Promise<AgentTeamLedgerResult<AgentTeamArchiveMemberResult>> {
    return this.enqueue(async () => {
      const existing = this.state.byRequest.get(request.requestId)
      if (existing !== undefined) {
        this.assertSameArchival(existing, request)
        return this.resolved(this.archivalResult(existing))
      }
      this.assertHumanActor(request.actor)
      const member = this.requireMember(request.memberId)
      if (member.state === 'inactive') throw new Error(`Agent Member '${member.memberId}' is already inactive`)
      if (member.state === 'archived') throw new Error(`Agent Member '${member.memberId}' is already archived`)
      const nextMember = Object.freeze({ ...member, state: 'archived' as const })
      const releasedClaims = [...this.state.claims.values()].filter(claim => claim.owner === member.memberId && claim.state === 'active')
        .map(claim => Object.freeze({ ...claim, state: 'released' as const }))
      const projectedClaims = new Map(this.state.claims)
      for (const claim of releasedClaims) projectedClaims.set(claim.claimRef, claim)
      const sequence = this.nextSequence()
      const activities = this.releaseSummaries(releasedClaims, member.memberId, sequence)
      const threads = this.threadsForActivities(activities)
      const tasks = this.tasksForClaims(releasedClaims, projectedClaims)
      // The Member leaves entirely, so Attention and markers clear on every
      // Thread — taskless ones too — matching the replay validator's scope.
      const threadRefs = new Set(this.state.threads.keys())
      const inbox = this.removeMemberThreadInbox(member.memberId, threadRefs)
      const operation: AgentTeamMemberArchivedOperation = Object.freeze({
        ...this.operationBase(request, sequence), kind: 'team/member-archived',
        data: Object.freeze({ member: nextMember, claims: Object.freeze(releasedClaims), activities, tasks, threads, inbox }),
      })
      await this.table.put(operation.operationId, operation)
      this.apply(operation)
      this.confirmations.clear()
      return this.committed(this.archivalResult(operation))
    })
  }

  changeAttention(
    request: AgentTeamAuthorizedThreadAttentionRequest,
  ): Promise<AgentTeamLedgerResult<AgentTeamThreadAttentionResult>> {
    return this.enqueue(async () => {
      const existing = this.state.byRequest.get(request.requestId)
      if (existing !== undefined) {
        this.assertSameAttention(existing, request)
        return this.resolved(this.attentionResult(existing))
      }
      const actor = this.assertActorForWorkspace(request.actor, request.workspaceId)
      const { task, thread } = this.threadContextForActor(actor, request.workspaceId, request)
      const current = this.attentionFor(actor.memberId, thread.threadRef)
      if (request.action === 'follow') {
        if (task?.resolution === 'closed') throw new Error(`Task '${task.taskRef}' is closed; reopen it before following`)
        if (current !== undefined) throw new Error(`Member is already following Thread '${thread.threadRef}'`)
        const attention = this.followAttention(actor.memberId, thread.threadRef)
        const operation: AgentTeamThreadAttentionChangedOperation = Object.freeze({
          ...this.operationBase(request, this.nextSequence()), kind: 'team/thread-attention-changed',
          data: Object.freeze({ workspaceId: request.workspaceId, action: 'follow', memberId: actor.memberId,
            ...(task === undefined ? {} : { task }), thread, inbox: this.inboxDelta([attention]) }),
        })
        await this.table.put(operation.operationId, operation)
        this.apply(operation)
        return this.committed(this.attentionResult(operation))
      }
      if (current === undefined) throw new Error(`Member is already unfollowed from Thread '${thread.threadRef}'`)
      if (task !== undefined && this.hasActiveClaim(actor.memberId, task.taskRef)) throw new Error('Member cannot unfollow while owning an active Claim')
      const operation: AgentTeamThreadAttentionChangedOperation = Object.freeze({
        ...this.operationBase(request, this.nextSequence()), kind: 'team/thread-attention-changed',
        data: Object.freeze({ workspaceId: request.workspaceId, action: 'unfollow', memberId: actor.memberId,
          ...(task === undefined ? {} : { task }), thread, inbox: this.inboxDelta([], [{ memberId: actor.memberId, threadRef: thread.threadRef }], [], this.directMarkersFor(actor.memberId, thread.threadRef)) }),
      })
      await this.table.put(operation.operationId, operation)
      this.apply(operation)
      return this.committed(this.attentionResult(operation))
    })
  }

  subscribeTopic(request: AgentTeamAuthorizedTopicSubscribeRequest): Promise<AgentTeamLedgerResult<AgentTeamTopicSubscribeResult>> {
    return this.enqueue(async () => {
      const existing = this.state.byRequest.get(request.requestId)
      if (existing !== undefined) {
        this.assertSameTopicSubscription(existing, request)
        if (existing.kind !== 'team/topic-subscribed') throw new Error(`requestId collision for Topic subscription: '${request.requestId}'`)
        return this.resolved(this.topicSubscriptionResult(existing))
      }
      const member = this.assertMemberActor(request.actor)
      const topic = parseTopicName(request.topic)
      const description = parseTopicDescription(request.description)
      const operation: AgentTeamTopicSubscribedOperation = Object.freeze({
        ...this.operationBase(request, this.nextSequence()), kind: 'team/topic-subscribed',
        data: Object.freeze({ memberId: member.memberId, topic, description }),
      })
      await this.table.put(operation.operationId, operation)
      this.apply(operation)
      return this.committed(this.topicSubscriptionResult(operation))
    })
  }

  unsubscribeTopic(request: AgentTeamAuthorizedTopicUnsubscribeRequest): Promise<AgentTeamLedgerResult<AgentTeamTopicUnsubscribeResult>> {
    return this.enqueue(async () => {
      const existing = this.state.byRequest.get(request.requestId)
      if (existing !== undefined) {
        this.assertSameTopicSubscription(existing, request)
        if (existing.kind !== 'team/topic-unsubscribed') throw new Error(`requestId collision for Topic subscription: '${request.requestId}'`)
        return this.resolved(this.topicUnsubscriptionResult(existing))
      }
      const member = this.assertMemberActor(request.actor)
      const topic = parseTopicName(request.topic)
      const operation: AgentTeamTopicUnsubscribedOperation = Object.freeze({
        ...this.operationBase(request, this.nextSequence()), kind: 'team/topic-unsubscribed',
        data: Object.freeze({ memberId: member.memberId, topic }),
      })
      await this.table.put(operation.operationId, operation)
      this.apply(operation)
      return this.committed(this.topicUnsubscriptionResult(operation))
    })
  }

  revokeTopicSubscription(request: AgentTeamAuthorizedTopicRevokeSubscriptionRequest): Promise<AgentTeamLedgerResult<AgentTeamTopicUnsubscribeResult>> {
    return this.enqueue(async () => {
      const existing = this.state.byRequest.get(request.requestId)
      if (existing !== undefined) {
        this.assertSameTopicRevocation(existing, request)
        if (existing.kind !== 'team/topic-unsubscribed') throw new Error(`requestId collision for Topic revocation: '${request.requestId}'`)
        return this.resolved(this.topicUnsubscriptionResult(existing))
      }
      this.assertHumanActor(request.actor)
      this.requireMember(request.memberId)
      const topic = parseTopicName(request.topic)
      const operation: AgentTeamTopicUnsubscribedOperation = Object.freeze({
        ...this.operationBase(request, this.nextSequence()), kind: 'team/topic-unsubscribed',
        data: Object.freeze({ memberId: request.memberId, topic }),
      })
      await this.table.put(operation.operationId, operation)
      this.apply(operation)
      return this.committed(this.topicUnsubscriptionResult(operation))
    })
  }

  setThreadFavorite(request: AgentTeamAuthorizedThreadFavoriteSetRequest): Promise<AgentTeamLedgerResult<AgentTeamThreadFavoriteSetResult>> {
    return this.enqueue(async () => {
      const existing = this.state.byRequest.get(request.requestId)
      if (existing !== undefined) {
        this.assertSameThreadFavorite(existing, request)
        if (existing.kind !== 'team/thread-favorite-set') throw new Error(`requestId collision for Thread favorite: '${request.requestId}'`)
        return this.resolved(this.threadFavoriteResult(existing))
      }
      this.assertHumanActor(request.actor)
      const thread = this.state.threads.get(request.threadRef)
      const channelRef = thread === undefined ? undefined : this.channelRefForThread(request.threadRef)
      const channel = channelRef === undefined ? undefined : this.state.channels.get(channelRef)
      if (thread === undefined || channelRef === undefined || channel === undefined
        || channel.workspaceId !== request.workspaceId) throw new Error('invalid Thread favorite target')
      const priorMark = this.state.threadFavorites.get(request.actor.memberId)?.get(request.threadRef)
      if (request.favorite === (priorMark !== undefined)) {
        // A no-op toggle commits nothing; the reply still reports the desired state.
        return this.resolved(Object.freeze({ threadRef: request.threadRef, favorite: request.favorite }))
      }
      const operation: AgentTeamThreadFavoriteSetOperation = Object.freeze({
        ...this.operationBase(request, this.nextSequence()), kind: 'team/thread-favorite-set',
        data: Object.freeze({ workspaceId: request.workspaceId, memberId: request.actor.memberId, threadRef: request.threadRef, favorite: request.favorite }),
      })
      await this.table.put(operation.operationId, operation)
      this.apply(operation)
      return this.committed(this.threadFavoriteResult(operation))
    })
  }

  publishTopic(request: AgentTeamAuthorizedTopicPublishRequest): Promise<AgentTeamLedgerResult<AgentTeamTopicPublishResult>> {
    return this.enqueue(async () => {
      const existing = this.state.byRequest.get(request.requestId)
      if (existing !== undefined) {
        this.assertSameTopicPublication(existing, request)
        if (existing.kind !== 'team/topic-published') throw new Error(`requestId collision for Topic publication: '${request.requestId}'`)
        return this.resolved(this.topicPublicationResult(existing))
      }
      const member = this.assertActorForWorkspace(request.actor, request.workspaceId)
      if (member.kind !== 'member') throw new Error('agent-team Topic publish requires Member authority')
      const topic = parseTopicName(request.topic)
      const body = parseTopicBody(request.body)
      const recipientMemberIds = [...(this.state.topicSubscriptions.get(topic)?.values() ?? [])]
        .filter(subscription => {
          const recipient = this.state.members.get(subscription.memberId)
          return (recipient?.state === 'enabled' || recipient?.state === 'suspended') && recipient.sessionId !== undefined
        })
        .map(subscription => subscription.memberId)
      const operation: AgentTeamTopicPublishedOperation = Object.freeze({
        ...this.operationBase(request, this.nextSequence()), kind: 'team/topic-published',
        data: Object.freeze({ sourceWorkspaceId: request.workspaceId, publisherMemberId: member.memberId,
          topic, body, recipientMemberIds: Object.freeze(recipientMemberIds) }),
      })
      await this.table.put(operation.operationId, operation)
      this.apply(operation)
      return this.committed(this.topicPublicationResult(operation))
    })
  }

  ackTopicEvents(request: AgentTeamAuthorizedTopicAckRequest): Promise<AgentTeamLedgerResult<AgentTeamTopicAckResult>> {
    return this.enqueue(async () => {
      const existing = this.state.byRequest.get(request.requestId)
      if (existing !== undefined) {
        this.assertSameTopicAcknowledgement(existing, request)
        if (existing.kind !== 'team/topic-events-acknowledged') throw new Error(`requestId collision for Topic acknowledgement: '${request.requestId}'`)
        return this.resolved(this.topicAcknowledgementResult(existing))
      }
      const member = this.assertMemberActor(request.actor)
      const throughSequence = parseTopicSequence(request.throughSequence)
      if (throughSequence > this.currentSequence()) throw new Error(`Topic acknowledgement sequence exceeds ledger tail ${this.currentSequence()}`)
      const current = this.state.topicCursors.get(member.memberId) ?? topicCursor(0)
      if (throughSequence < current) throw new Error('Topic acknowledgement cursor cannot move backwards')
      const operation: AgentTeamTopicEventsAcknowledgedOperation = Object.freeze({
        ...this.operationBase(request, this.nextSequence()), kind: 'team/topic-events-acknowledged',
        data: Object.freeze({ memberId: member.memberId, throughSequence }),
      })
      await this.table.put(operation.operationId, operation)
      this.apply(operation)
      return this.committed(this.topicAcknowledgementResult(operation))
    })
  }

  pollTopicEvents(actor: AgentTeamMemberActor, request: AgentTeamTopicPollRequest = {}): AgentTeamTopicPollResult {
    const member = this.requireMember(actor.memberId)
    if (member.handle !== actor.handle) throw new Error('agent-team operation lacks Member identity authority')
    const after = parseTopicSequence(request.after ?? 0)
    if (after > this.currentSequence()) throw new Error(`Topic cursor exceeds ledger tail ${this.currentSequence()}`)
    const limit = parseTopicLimit(request.limit)
    const cursor = this.state.topicCursors.get(actor.memberId) ?? topicCursor(0)
    const start = Math.max(after, cursor)
    const deliveries = this.state.memberTopicBroadcasts.get(actor.memberId) ?? []
    const events = deliveries
      .filter(broadcast => broadcast.sequence > start)
      .slice(0, limit)
      .map(broadcast => Object.freeze({ broadcast, cursor: topicCursor(broadcast.sequence) }))
    const last = events.at(-1)
    return Object.freeze({ cursor, ...(last === undefined ? {} : { nextCursor: last.cursor }), events: Object.freeze(events), hasMore: last !== undefined && last.broadcast.sequence < (deliveries.at(-1)?.sequence ?? 0) })
  }

  topics(request: AgentTeamTopicListRequest = {}): AgentTeamTopicListResult {
    const limit = parseTopicLimit(request.limit)
    const cursor = decodeTopicCursor<{ topic?: unknown }>(request.cursor)
    if (cursor !== undefined && (typeof cursor !== 'object' || cursor === null || Array.isArray(cursor) || typeof cursor.topic !== 'string')) {
      throw new Error('Invalid Topic pagination cursor')
    }
    const after = cursor?.topic as string | undefined
    if (after !== undefined) parseTopicName(after)
    const names = new Set<AgentTeamTopicName>(this.state.topicSubscriptions.keys())
    for (const broadcast of this.state.topicBroadcasts.values()) names.add(broadcast.topic)
    const ordered = [...names].sort().filter(name => after === undefined || name > after)
    const selected = ordered.slice(0, limit)
    const items = selected.map(name => {
      const subscriptions = [...(this.state.topicSubscriptions.get(name)?.values() ?? [])].flatMap(subscription => {
        const member = this.state.members.get(subscription.memberId)
        return member?.state === 'enabled' ? [Object.freeze({ ...subscription, handle: member.handle })] : []
      })
      const latest = (this.state.topicBroadcastIdsByName.get(name) ?? []).at(-1)
      const broadcast = latest === undefined ? undefined : this.state.topicBroadcasts.get(latest)
      return Object.freeze({ topic: name, subscriptions: Object.freeze(subscriptions), ...(broadcast === undefined ? {} : { latestBroadcast: broadcast }) })
    })
    const next = items.at(-1)?.topic
    return Object.freeze({ items: Object.freeze(items), ...(ordered.length > selected.length && next !== undefined ? { nextCursor: encodeTopicCursor({ topic: next }) } : {}) })
  }

  topicBroadcasts(request: AgentTeamTopicBroadcastsRequest = {}): AgentTeamTopicBroadcastsResult {
    const limit = parseTopicLimit(request.limit)
    const topic = request.topic === undefined ? undefined : parseTopicName(request.topic)
    if (request.recipientMemberId !== undefined) this.requireMember(request.recipientMemberId)
    const from = request.from === undefined ? undefined : this.topicBoundaryTime(request.from, 'from')
    const to = request.to === undefined ? undefined : this.topicBoundaryTime(request.to, 'to')
    if (from !== undefined && to !== undefined && from > to) throw new Error('Topic broadcast from time must not exceed to time')
    const cursor = decodeTopicCursor<{ sequence?: unknown }>(request.cursor)
    if (cursor !== undefined && (typeof cursor !== 'object' || cursor === null || Array.isArray(cursor) || typeof cursor.sequence !== 'number')) {
      throw new Error('Invalid Topic pagination cursor')
    }
    const after = cursor === undefined ? Number.POSITIVE_INFINITY : parseTopicSequence(cursor.sequence as number)
    const items = [...this.state.topicBroadcasts.values()]
      .filter(broadcast => broadcast.sequence < after
        && (topic === undefined || broadcast.topic === topic)
        && (request.recipientMemberId === undefined || broadcast.recipientMemberIds.includes(request.recipientMemberId))
        && (request.sourceWorkspaceId === undefined || broadcast.sourceWorkspaceId === request.sourceWorkspaceId)
        && (from === undefined || broadcast.occurredAt >= from)
        && (to === undefined || broadcast.occurredAt <= to))
      .sort((left, right) => right.sequence - left.sequence)
    const selected = items.slice(0, limit)
    const next = selected.at(-1)?.sequence
    return Object.freeze({ items: Object.freeze(selected), hasMore: items.length > selected.length,
      ...(items.length > selected.length && next !== undefined ? { nextCursor: encodeTopicCursor({ sequence: next }) } : {}) })
  }

  private topicBoundaryTime(value: string, name: string): string {
    const parsed = Date.parse(value)
    if (!Number.isFinite(parsed)) throw new Error(`Invalid Topic broadcast ${name} time`)
    return new Date(parsed).toISOString()
  }

  private assertSameTopicSubscription(existing: AgentTeamOperation, request: AgentTeamAuthorizedTopicSubscribeRequest | AgentTeamAuthorizedTopicUnsubscribeRequest): void {
    if (existing.kind !== 'team/topic-subscribed' && existing.kind !== 'team/topic-unsubscribed') throw new Error(`requestId collision for Topic subscription: '${request.requestId}'`)
    if (existing.actor.kind !== 'member' || existing.actor.memberId !== request.actor.memberId || existing.actor.handle !== request.actor.handle || existing.data.memberId !== request.actor.memberId || existing.data.topic !== request.topic) {
      throw new Error(`requestId collision for Topic subscription: '${request.requestId}'`)
    }
    if (existing.kind === 'team/topic-subscribed' && (!('description' in request) || existing.data.description !== request.description)) throw new Error(`requestId collision for Topic subscription: '${request.requestId}'`)
  }

  private assertSameTopicRevocation(existing: AgentTeamOperation, request: AgentTeamAuthorizedTopicRevokeSubscriptionRequest): void {
    if (existing.kind !== 'team/topic-unsubscribed' || existing.actor.kind !== 'human' || existing.actor.memberId !== request.actor.memberId || existing.data.memberId !== request.memberId || existing.data.topic !== request.topic) {
      throw new Error(`requestId collision for Topic revocation: '${request.requestId}'`)
    }
  }

  private assertSameTopicPublication(existing: AgentTeamOperation, request: AgentTeamAuthorizedTopicPublishRequest): void {
    if (existing.kind !== 'team/topic-published' || existing.actor.kind !== 'member' || existing.actor.memberId !== request.actor.memberId || existing.actor.handle !== request.actor.handle
      || existing.data.sourceWorkspaceId !== request.workspaceId || existing.data.publisherMemberId !== request.actor.memberId || existing.data.topic !== request.topic || existing.data.body !== request.body) {
      throw new Error(`requestId collision for Topic publication: '${request.requestId}'`)
    }
  }

  private assertSameTopicAcknowledgement(existing: AgentTeamOperation, request: AgentTeamAuthorizedTopicAckRequest): void {
    if (existing.kind !== 'team/topic-events-acknowledged' || existing.actor.kind !== 'member' || existing.actor.memberId !== request.actor.memberId || existing.actor.handle !== request.actor.handle
      || existing.data.memberId !== request.actor.memberId || existing.data.throughSequence !== request.throughSequence) {
      throw new Error(`requestId collision for Topic acknowledgement: '${request.requestId}'`)
    }
  }

  private assertSameThreadFavorite(existing: AgentTeamOperation, request: AgentTeamAuthorizedThreadFavoriteSetRequest): void {
    if (existing.kind !== 'team/thread-favorite-set' || existing.actor.kind !== 'human' || existing.actor.memberId !== request.actor.memberId
      || existing.data.workspaceId !== request.workspaceId || existing.data.memberId !== request.actor.memberId
      || existing.data.threadRef !== request.threadRef || existing.data.favorite !== request.favorite) {
      throw new Error(`requestId collision for Thread favorite: '${request.requestId}'`)
    }
  }

  private threadFavoriteResult(operation: AgentTeamThreadFavoriteSetOperation): AgentTeamThreadFavoriteSetResult {
    return Object.freeze({ receipt: this.receipt(operation), threadRef: operation.data.threadRef, favorite: operation.data.favorite,
      ...(operation.data.favorite ? { favoritedAt: operation.occurredAt } : {}) })
  }

  private topicSubscriptionResult(operation: AgentTeamTopicSubscribedOperation): AgentTeamTopicSubscribeResult {
    const member = this.requireMember(operation.data.memberId)
    return Object.freeze({ receipt: this.receipt(operation), subscription: Object.freeze({
      memberId: operation.data.memberId, handle: member.handle, topic: operation.data.topic,
      description: operation.data.description, subscribedAt: operation.occurredAt, updatedAt: operation.occurredAt,
    }), active: member.state === 'enabled' })
  }

  private topicUnsubscriptionResult(operation: AgentTeamTopicUnsubscribedOperation): AgentTeamTopicUnsubscribeResult {
    return Object.freeze({ receipt: this.receipt(operation), memberId: operation.data.memberId, topic: operation.data.topic, active: false })
  }

  private topicPublicationResult(operation: AgentTeamTopicPublishedOperation): AgentTeamTopicPublishResult {
    const broadcast = this.topicBroadcast(operation)
    return Object.freeze({ receipt: this.receipt(operation), broadcast, recipientCount: broadcast.recipientMemberIds.length })
  }

  private topicAcknowledgementResult(operation: AgentTeamTopicEventsAcknowledgedOperation): AgentTeamTopicAckResult {
    return Object.freeze({ receipt: this.receipt(operation), throughSequence: topicCursor(operation.data.throughSequence) })
  }

  private topicBroadcast(operation: AgentTeamTopicPublishedOperation): AgentTeamTopicBroadcast {
    return Object.freeze({ broadcastId: operation.operationId as unknown as AgentTeamTopicBroadcastId, sequence: operation.sequence,
      occurredAt: operation.occurredAt, sourceWorkspaceId: operation.data.sourceWorkspaceId,
      publisherMemberId: operation.data.publisherMemberId, topic: operation.data.topic, body: operation.data.body,
      recipientMemberIds: Object.freeze([...operation.data.recipientMemberIds]) })
  }

  /**
   * Append one Member-to-Member direct message as an audit-only operation.
   * A DM is pure delivery: no Channel, Thread, revision, attention, or
   * markers change, so apply() is a marker and no projection state moves.
   */
  sendDm(request: AgentTeamAuthorizedDmRequest): Promise<AgentTeamLedgerResult<AgentTeamDmResult>> {
    return this.enqueue(async () => {
      const existing = this.state.byRequest.get(request.requestId)
      if (existing !== undefined) {
        this.assertSameDm(existing, request)
        return this.resolved(this.dmResult(existing))
      }
      // Only an enabled Member in this Workspace may send a DM; the Human is
      // not a sendable peer, and Members in other Workspaces are unreachable.
      const sender = this.assertActorForWorkspace(request.actor, request.workspaceId)
      if (sender.kind !== 'member') throw new Error('agent-team DM requires Member authority')
      const body = request.body.trim()
      if (body === '') throw new Error('DM body must not be empty')
      const recipient = this.requireMember(request.recipientMemberId)
      if (!this.participatesIn(recipient.memberId, request.workspaceId)) throw new Error(`Agent Member '${recipient.memberId}' is not in Workspace '${request.workspaceId}'`)
      if (recipient.state !== 'enabled') throw new Error(`Agent Member '${recipient.memberId}' is ${recipient.state}; DM delivery requires an enabled Member`)
      if (recipient.memberId === AGENT_TEAM_HUMAN_MEMBER_ID || !recipient.sessionId) throw new Error('DM recipient must be an Agent Member')
      if (recipient.memberId === sender.memberId) throw new Error('Members cannot DM themselves')
      this.assertDeliveryReachable(sender, request.workspaceId, [recipient.memberId])
      const operation: AgentTeamDmSentOperation = Object.freeze({
        ...this.operationBase(request, this.nextSequence()), kind: 'team/dm-sent',
        data: Object.freeze({ workspaceId: request.workspaceId, senderMemberId: sender.memberId,
          recipientMemberId: recipient.memberId, body }),
      })
      await this.table.put(operation.operationId, operation)
      this.apply(operation)
      return this.committed(this.dmResult(operation))
    })
  }

  /**
   * Place or retune one leader's standing watch over another Member.
   *
   * The watch is durable Team coordination state, so it is an ordinary ledger
   * operation: a restart re-reads who is watching whom instead of forgetting
   * the leader's standing instruction. Retuning an existing watch for the same
   * pair replaces it in place, which keeps one slot per pair no matter how
   * often a leader adjusts the cadence.
   */
  watchMember(request: AgentTeamAuthorizedWatchMemberRequest): Promise<AgentTeamLedgerResult<AgentTeamWatchMemberResult>> {
    return this.enqueue(async () => {
      const existing = this.state.byRequest.get(request.requestId)
      if (existing !== undefined) {
        this.assertSameWatchStart(existing, request)
        return this.resolved(this.watchResult(existing))
      }
      const leader = this.assertWatchLeader(request.actor, request.workspaceId)
      // The Human is not addressable through the Agent Member ref shape, so it is
      // refused before the lookup: the caller's mistake is the target kind, not
      // a malformed ref.
      if (request.memberId === AGENT_TEAM_HUMAN_MEMBER_ID) throw new Error('watch target must be an Agent Member')
      const target = this.requireMember(request.memberId)
      if (!target.sessionId) throw new Error('watch target must be an Agent Member')
      if (target.memberId === leader.memberId) throw new Error('the Leader cannot watch itself')
      if (!this.participatesIn(target.memberId, request.workspaceId)) throw new Error(`Agent Member '${target.memberId}' is not in Workspace '${request.workspaceId}'`)
      if (target.state !== 'enabled') throw new Error(`Agent Member '${target.memberId}' is ${target.state}; watching requires an enabled Member`)
      const intervalMinutes = this.watchMinutes(request.intervalMinutes, MEMBER_WATCH_DEFAULT_INTERVAL_MINUTES, MEMBER_WATCH_MIN_INTERVAL_MINUTES, MEMBER_WATCH_MAX_INTERVAL_MINUTES, 'intervalMinutes')
      const stalledMinutes = this.watchMinutes(request.stalledMinutes, MEMBER_WATCH_DEFAULT_STALLED_MINUTES, MEMBER_WATCH_MIN_STALLED_MINUTES, MEMBER_WATCH_MAX_STALLED_MINUTES, 'stalledMinutes')
      // The entity carries the operation's own sequence and timestamp, so it is
      // built from the operation base rather than minted separately: replay
      // validates that the stamping matches the recording operation.
      const operationBase = this.operationBase(request, this.nextSequence())
      const watch: AgentTeamMemberWatch = Object.freeze({
        watchRef: this.ref('watch') as AgentTeamMemberWatchRef,
        leaderMemberId: leader.memberId, memberId: target.memberId, workspaceId: request.workspaceId,
        intervalMinutes, stalledMinutes, startedSequence: operationBase.sequence, startedAt: operationBase.occurredAt,
      })
      const operation: AgentTeamMemberWatchStartedOperation = Object.freeze({
        ...operationBase, kind: 'team/member-watch-started',
        data: Object.freeze({ workspaceId: request.workspaceId, watch }),
      })
      await this.table.put(operation.operationId, operation)
      this.apply(operation)
      return this.committed(this.watchResult(operation))
    })
  }

  /** Cancel one leader's watch; only the watch's own leader may stop it. */
  unwatchMember(request: AgentTeamAuthorizedUnwatchMemberRequest): Promise<AgentTeamLedgerResult<AgentTeamUnwatchMemberResult>> {
    return this.enqueue(async () => {
      const existing = this.state.byRequest.get(request.requestId)
      if (existing !== undefined) {
        this.assertSameWatchStop(existing, request)
        return this.resolved(this.unwatchResult(existing))
      }
      const watch = this.state.watches.get(request.watchRef)
      if (watch === undefined) throw new Error(`unknown Member watch '${request.watchRef}'`)
      this.assertWatchLeader(request.actor, request.workspaceId)
      if (watch.leaderMemberId !== request.actor.memberId) throw new Error('only the watching Leader can cancel this watch')
      if (watch.workspaceId !== request.workspaceId) throw new Error(`Member watch '${request.watchRef}' is not in Workspace '${request.workspaceId}'`)
      const reason = request.reason?.trim()
      if (request.reason !== undefined && reason === '') throw new Error('watch cancellation reason must not be empty')
      const operation: AgentTeamMemberWatchStoppedOperation = Object.freeze({
        ...this.operationBase(request, this.nextSequence()), kind: 'team/member-watch-stopped',
        data: Object.freeze({
          workspaceId: request.workspaceId, watchRef: watch.watchRef, leaderMemberId: watch.leaderMemberId, memberId: watch.memberId,
          ...(reason === undefined ? {} : { reason }),
        }),
      })
      await this.table.put(operation.operationId, operation)
      this.apply(operation)
      return this.committed(this.unwatchResult(operation))
    })
  }

  /** Active watches one leader placed, newest first; the panel's own read. */
  watchesForLeader(leaderMemberId: AgentTeamMemberId, workspaceId?: WorkspaceId): readonly AgentTeamMemberWatch[] {
    return Object.freeze([...this.state.watches.values()]
      .filter(watch => watch.leaderMemberId === leaderMemberId && (workspaceId === undefined || watch.workspaceId === workspaceId))
      .sort((left, right) => right.startedSequence - left.startedSequence))
  }

  /** Every active watch, oldest first: the monitor's per-pass work list. */
  activeWatches(): readonly AgentTeamMemberWatch[] {
    return Object.freeze([...this.state.watches.values()].sort((left, right) => left.startedSequence - right.startedSequence))
  }

  /**
   * Bounded adjacent context for a DM relay: the truncated body of the most
   * recent earlier DM between the two sessions, newest first. Returns
   * undefined when this is their first exchange. `excluding` skips the
   * operation id of the DM being delivered right now, so the context line is
   * the adjacent prior exchange rather than a self-reference. Direction
   * labels are from the reader's perspective: the reader is the recipient of
   * the DM being delivered, so messages the reader sent are `you → them`.
   */
  dmHistoryBetween(senderSessionId: SessionId, recipientMemberId: AgentTeamMemberId, excluding?: AgentTeamOperationId): string | undefined {
    const sender = [...this.state.members.values()].find(member => member.sessionId === senderSessionId)
    if (sender === undefined) return undefined
    return this.dmHistoryBetweenMembers(sender.memberId, recipientMemberId, excluding)
  }

  /**
   * The rendered one-line most recent earlier DM between two Members, newest
   * first — the memberId-keyed form the external gateway's DM relay reads, since
   * an external sender has no live Session id to resolve. Returns undefined
   * when this is their first exchange. `excluding` skips the operation id of
   * the DM being delivered right now, so the context line is the adjacent
   * prior exchange rather than a self-reference. Direction labels are from the
   * reader's perspective: the reader is the recipient of the DM being
   * delivered, so messages the reader sent are `you → them`.
   */
  dmHistoryBetweenMembers(senderMemberId: AgentTeamMemberId, recipientMemberId: AgentTeamMemberId, excluding?: AgentTeamOperationId): string | undefined {
    for (let index = this.state.ordered.length - 1; index >= 0; index -= 1) {
      const operation = this.state.ordered[index]!
      if (operation.kind !== 'team/dm-sent' || operation.operationId === excluding) continue
      const pair = operation.data.senderMemberId === senderMemberId && operation.data.recipientMemberId === recipientMemberId
      const mirror = operation.data.senderMemberId === recipientMemberId && operation.data.recipientMemberId === senderMemberId
      if (!pair && !mirror) continue
      // pair: the other Member sent it to the reader → (them → you);
      // mirror: the reader sent it to the other Member → (you → them).
      const direction = pair ? 'them → you' : 'you → them'
      const truncated = operation.data.body.length > 160 ? `${operation.data.body.slice(0, 160)}…` : operation.data.body
      return `(${direction}, at ${formatTeamTimestamp(operation.occurredAt)}) ${truncated}`
    }
    return undefined
  }

  /**
   * One Member's DM history, ascending, bounded: the poll surface an external
   * Member consumes its direct messages through. DMs never enter the Inbox
   * projection (they are not Thread facts), and an external Member has no live
   * session for the point-to-point relay, so this query — with the caller's
   * own high-water sequence cursor — is the only way it ever sees one.
   * `afterSequence` is exclusive; the result reports where to resume.
   */
  dmsForMember(memberId: AgentTeamMemberId, request: { readonly workspaceId?: WorkspaceId; readonly afterSequence?: number; readonly limit?: number }): {
    readonly dms: readonly { readonly operationId: AgentTeamOperationId; readonly sequence: number; readonly occurredAt: string; readonly direction: 'in' | 'out'; readonly peerMemberId: AgentTeamMemberId; readonly body: string }[]
    readonly hasMore: boolean
  } {
    const afterSequence = request.afterSequence ?? 0
    const limit = request.limit ?? 20
    const dms: { operationId: AgentTeamOperationId; sequence: number; occurredAt: string; direction: 'in' | 'out'; peerMemberId: AgentTeamMemberId; body: string }[] = []
    let hasMore = false
    for (const operation of this.state.ordered) {
      if (operation.kind !== 'team/dm-sent' || operation.sequence <= afterSequence) continue
      const incoming = operation.data.recipientMemberId === memberId
      const outgoing = operation.data.senderMemberId === memberId
      if (incoming === false && outgoing === false) continue
      if (request.workspaceId !== undefined && operation.data.workspaceId !== request.workspaceId) continue
      if (dms.length >= limit) {
        hasMore = true
        break
      }
      dms.push(Object.freeze({
        operationId: operation.operationId,
        sequence: operation.sequence,
        occurredAt: operation.occurredAt,
        direction: incoming ? 'in' : 'out',
        peerMemberId: incoming ? operation.data.senderMemberId : operation.data.recipientMemberId,
        body: operation.data.body,
      }))
    }
    return Object.freeze({ dms: Object.freeze(dms), hasMore })
  }

  /**
   * The ledger boundary to scan a Member's post-completion report from when
   * the completion itself is a Session timestamp rather than an operation:
   * the sequence of the last operation committed at or before the given
   * `occurredAt` (ISO strings compare lexicographically). Sequence 0 means
   * nothing was committed that early — everything in the log follows the stop.
   */
  positionAtOccurredAt(occurredAt: string): number {
    for (let index = this.state.ordered.length - 1; index >= 0; index -= 1) {
      const operation = this.state.ordered[index]!
      if (operation.occurredAt <= occurredAt) return operation.sequence
    }
    return 0
  }

  /**
   * Whether one Member addressed the Leader since a ledger position: a
   * Channel message or Thread reply it sent whose delivered mentions name the
   * Leader, or a DM from it to the Leader. The completion liaison reads this
   * to decide whether a finished Member reported; the scan walks the ordered
   * log backwards and stops at the first operation older than the boundary.
   */
  memberReportedToSince(memberId: AgentTeamMemberId, leaderId: AgentTeamMemberId, sinceSequence: number): boolean {
    for (let index = this.state.ordered.length - 1; index >= 0; index -= 1) {
      const operation = this.state.ordered[index]!
      if (operation.sequence <= sinceSequence) return false
      if (operation.kind === 'team/message-sent' || operation.kind === 'team/thread-replied') {
        if (operation.data.message.sender === memberId && operation.data.mentions.includes(leaderId)) return true
      } else if (operation.kind === 'team/dm-sent') {
        if (operation.data.senderMemberId === memberId && operation.data.recipientMemberId === leaderId) return true
      }
    }
    return false
  }

  /**
   * The finished work one Member accumulated after `sinceSequence`: the
   * count of its own Claims marked done (the Member's own completion marker)
   * plus the Tasks accepted while its Claims were still active (the Human
   * finished the work for it). Bounded to the Members' own refs, so a busy
   * Team's tail scan stays cheap; this is the evidence the automatic
   * capability assessment reads. Newest refs first, capped.
   */
  completedWorkSince(memberId: AgentTeamMemberId, sinceSequence: number, limit = 8): { readonly finished: number; readonly taskRefs: readonly AgentTeamTaskRef[] } {
    const taskRefs: AgentTeamTaskRef[] = []
    let finished = 0
    for (let index = this.state.ordered.length - 1; index >= 0 && taskRefs.length < limit; index -= 1) {
      const operation = this.state.ordered[index]!
      if (operation.sequence <= sinceSequence) break
      if (operation.kind === 'team/claim-done' && operation.data.claim.owner === memberId) {
        finished += 1
        if (!taskRefs.includes(operation.data.claim.taskRef)) taskRefs.push(operation.data.claim.taskRef)
        continue
      }
      if (operation.kind === 'team/task-changed' && operation.data.activity.kind === 'accept') {
        const acceptedMemberClaims = operation.data.claims.filter(claim => claim.owner === memberId)
        if (acceptedMemberClaims.length > 0) {
          finished += acceptedMemberClaims.length
          if (!taskRefs.includes(operation.data.task.taskRef)) taskRefs.push(operation.data.task.taskRef)
        }
      }
    }
    return { finished, taskRefs }
  }

  /**
   * The Member's recent authored Message bodies, newest first, bounded — the
   * history window the Host's dispatch-relevance judgement reads. The scan
   * walks the ordered log backwards and stops once the window fills, the same
   * shape the liaison's report scan pays.
   */
  recentMemberMessageBodies(memberId: AgentTeamMemberId, limit: number): readonly string[] {
    const bodies: string[] = []
    for (let index = this.state.ordered.length - 1; index >= 0 && bodies.length < limit; index -= 1) {
      const message = this.authoredMessageOf(this.state.ordered[index]!)
      if (message !== undefined && message.sender === memberId) bodies.push(message.body)
    }
    return Object.freeze(bodies)
  }

  /**
   * The content of the Task the Member most recently took part in: the anchor
   * Message of the Thread behind its newest Claim — the Task's opening body,
   * which is what an incoming assignment is measured against. Taking part means
   * claiming, so a Member that finished a Task without posting in its Thread
   * still has one; undefined when it never claimed anything.
   */
  latestTaskContentOf(memberId: AgentTeamMemberId): string | undefined {
    for (let index = this.state.ordered.length - 1; index >= 0; index -= 1) {
      const operation = this.state.ordered[index]!
      if (operation.kind !== 'team/claim-created') continue
      if (operation.data.claim.owner !== memberId) continue
      return this.threadAnchor(operation.data.claim.threadRef).body
    }
    return undefined
  }

  /** The Message one send/reply operation authored; every other kind has none. */
  private authoredMessageOf(operation: AgentTeamOperation): AgentTeamMessage | undefined {
    return operation.kind === 'team/message-sent' || operation.kind === 'team/thread-replied' ? operation.data.message : undefined
  }

  attentionStatus(actor: AgentTeamHumanActor | AgentTeamMemberActor, request: {
    workspaceId: WorkspaceId
    threadRef?: AgentTeamThreadRef | undefined
    taskRef?: AgentTeamTaskRef | undefined
  }): AgentTeamThreadAttentionStatus {
    const authorized = this.assertActorForWorkspace(actor, request.workspaceId)
    const { task, thread } = this.threadContextForActor(authorized, request.workspaceId, request)
    const attention = this.attentionFor(authorized.memberId, thread.threadRef)
    return Object.freeze({ ...(task === undefined ? {} : { task }), thread, ...(attention === undefined ? {} : { attention }) })
  }

  inbox(actor: AgentTeamHumanActor | AgentTeamMemberActor, request: AgentTeamInboxRequest): AgentTeamInbox {
    const authorized = this.assertActorForWorkspace(actor, request.workspaceId)
    return this.inboxForWorkspaces(authorized, [request.workspaceId], request.limit)
  }

  memberInbox(actor: AgentTeamMemberActor, request: { readonly limit?: number }): AgentTeamInbox {
    const workspaces = this.workspacesOf(actor.memberId)
    for (const workspaceId of workspaces) this.assertActorForWorkspace(actor, workspaceId)
    return this.inboxForWorkspaces(actor, workspaces, request.limit)
  }

  private inboxForWorkspaces(authorized: AgentTeamHumanActor | AgentTeamMemberActor, workspaceIds: readonly WorkspaceId[], requestedLimit?: number): AgentTeamInbox {
    const limit = requestedLimit ?? 50
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new Error('inbox limit must be an integer between 1 and 100')
    // One unread slice serves every reader: Threads the reader follows or
    // holds a marker on, admitted whenever they hold an unread fact — mentions
    // are counted inside it (`directCount`), never a separate admission rule.
    // Every row carries its rendering material — Channel display name, Task
    // ordinal, opening line, and the person the row's instant came from — so the
    // Client renders a row without a Channel or Member view per row. Carrying
    // the opening line on the agent-facing projection is
    // safe: model-visible notifications read the refs and the facts, never this.
    // A Human reader additionally receives the separate 「最近活跃」 slice below;
    // `items` stays exactly the unread queue for every reader, so the badge
    // totals and the agent-facing `team_inbox` result cannot drift with it.
    const taskNumbers = new Map(workspaceIds.flatMap(workspaceId => [...this.taskNumbers(workspaceId)]))
    const items: AgentTeamInboxItem[] = []
    const unreadThreads = new Set<AgentTeamThreadRef>()
    for (const threadRef of this.inboxCandidateThreads(authorized.memberId)) {
      const thread = this.state.threads.get(threadRef)
      if (thread === undefined) continue
      const channelRef = this.channelRefForThread(thread.threadRef)
      if (channelRef === undefined) continue
      const channel = this.state.channels.get(channelRef)
      if (channel === undefined || !workspaceIds.includes(channel.workspaceId)) continue
      // Archived Channels do not exist on Team API surfaces: their Threads
      // reach neither Inbox slice, matching ref resolution and the feed.
      if (channel.state === 'archived') continue
      const workspaceId = channel.workspaceId
      if (authorized.kind === 'member' && !this.isChannelMember(channelRef, authorized.memberId)) continue
      const unread = this.unreadFor(authorized.memberId, thread.threadRef)
      if (unread.length === 0) continue
      unreadThreads.add(thread.threadRef)
      const task = thread.taskRef === undefined ? undefined : this.state.tasks.get(thread.taskRef)
      const directCount = unread.filter(item => item.direct).length
      const attention = this.attentionFor(authorized.memberId, thread.threadRef)
      // Same snapshot, same source as newestSequence: the instant hangs off
      // the newest unread fact itself, never a second lookup that could
      // observe a different commit between the two reads.
      const newest = unread.at(-1)!.fact
      const taskNumber = task === undefined ? undefined : taskNumbers.get(task.taskRef)
      items.push(Object.freeze({ workspaceId, channelRef,
        channelName: this.state.channels.get(channelRef)?.name ?? '',
        ...(task === undefined ? {} : { task }), ...(taskNumber === undefined ? {} : { taskNumber }), thread,
        unreadCount: unread.length, directCount,
        previewText: boundedAnchorPreview(this.threadAnchor(thread.threadRef)),
        ...this.inboxThreadClock(thread.threadRef, task),
        newestSequence: newest.sequence, newestOccurredAt: newest.occurredAt,
        newestActor: this.inboxActorFor(newest), claimOwners: this.liveClaimOwners(task),
        ...(attention === undefined ? {} : { attention }) }))
    }
    items.sort((left, right) => right.directCount - left.directCount || right.newestSequence - left.newestSequence || left.thread.threadRef.localeCompare(right.thread.threadRef))
    const selected = items.slice(0, limit)
    const recent = authorized.kind === 'human'
      ? this.recentInboxItems(authorized.memberId, workspaceIds[0]!, unreadThreads, taskNumbers)
      : Object.freeze([] as AgentTeamInboxItem[])
    return Object.freeze({ humanMemberId: this.initialization().data.humanMemberId,
      items: Object.freeze(selected), recent,
      totalUnreadCount: items.reduce((sum, item) => sum + item.unreadCount, 0),
      totalDirectCount: items.reduce((sum, item) => sum + item.directCount, 0) })
  }

  /**
   * The one person a row names: whoever committed the fact that row's instant
   * came from — a Message's sender, an activity's actor — resolved to the handle
   * the row draws. Resolving it here is what spares every Client row a Member
   * view of its own, and a Member the roster no longer names still reads as
   * themselves through their raw id rather than as nobody.
   */
  private inboxActorFor(fact: AgentTeamThreadFact): AgentTeamInboxActor {
    return this.memberActor(fact.kind === 'message' ? fact.message.sender : fact.activity.actor)
  }

  /**
   * The row-drawing form of one Member for surfaces outside the ledger's own
   * projections — the Host's Thread digest resolves author names through this
   * same path, so a name never reads differently on two surfaces.
   */
  actorFor(memberId: AgentTeamMemberId): AgentTeamInboxActor {
    return this.memberActor(memberId)
  }

  /**
   * The clock and decision material every row shows: when the Thread opened,
   * who last replied and when, and whether it still waits on the Human. The
   * decision flag is a Thread fact, not a reader fact — an open Task awaiting
   * acceptance, or the newest Message that named the Human asked for a call
   * (see `namesHumanDecisionAsk`) and came after the Human's own last word —
   * so an Agent reading its own Inbox never flips the same Thread on its own
   * mentions.
   */
  private inboxThreadClock(threadRef: AgentTeamThreadRef, task: AgentTeamTask | undefined): {
    readonly createdOccurredAt: string
    readonly latestReplyOccurredAt?: string
    readonly latestReplyActor?: AgentTeamInboxActor
    readonly needsHumanDecision: boolean
  } {
    const anchor = this.threadAnchor(threadRef)
    const humanMemberId = this.initialization().data.humanMemberId
    let latestReply: AgentTeamMessage | undefined
    let awaitingHuman = false
    for (const fact of this.threadFacts(threadRef)) {
      if (fact.kind !== 'message') continue
      if (fact.sequence > anchor.sequence) latestReply = fact.message
      if (fact.message.sender === humanMemberId) awaitingHuman = false
      else if (fact.mentions.includes(humanMemberId)) awaitingHuman = namesHumanDecisionAsk(fact.message.body)
    }
    const awaitingReview = task !== undefined && task.resolution === 'open' && task.status === 'in_review'
    return {
      createdOccurredAt: anchor.occurredAt,
      ...(latestReply === undefined ? {} : { latestReplyOccurredAt: latestReply.occurredAt, latestReplyActor: this.memberActor(latestReply.sender) }),
      needsHumanDecision: awaitingHuman || awaitingReview,
    }
  }

  /**
   * One Member as a row draws them: the id carries the identity hue, the handle
   * the initial. The Human is the one Member the Agent roster never holds, so
   * their row reads the runtime display name rather than falling back to the
   * durable `member:human` id — the same name every other seat and @ matching
   * already use.
   */
  private memberActor(memberId: AgentTeamMemberId): AgentTeamInboxActor {
    if (memberId === this.initialization().data.humanMemberId) return Object.freeze({ memberId, name: this.humanHandle })
    if (memberId === AGENT_TEAM_ASSISTANT_MEMBER_ID) return Object.freeze({ memberId, name: AGENT_TEAM_ASSISTANT_HANDLE })
    return Object.freeze({ memberId, name: this.state.members.get(memberId)?.handle ?? memberId })
  }

  /**
   * The people a Task still has on it, resolved the way a row draws them: owners
   * of its live Claims, in claim order, deduped. A released Claim is not work,
   * and a done or closed Task keeps its Claims as history rather than as
   * presence — deliberately the same rule the Channel feed applies to the same
   * Task, so 「谁在这个 Task 上」 never acquires a second definition.
   */
  private liveClaimOwners(task: AgentTeamTask | undefined): readonly AgentTeamInboxActor[] {
    if (task === undefined || (task.status !== 'in_progress' && task.status !== 'in_review')) return Object.freeze([] as AgentTeamInboxActor[])
    const owners: AgentTeamMemberId[] = []
    for (const claim of this.claimsForTask(task.taskRef)) {
      if (claim.state === 'released' || owners.includes(claim.owner)) continue
      owners.push(claim.owner)
    }
    return Object.freeze(owners.map(owner => this.memberActor(owner)))
  }

  /**
   * The Human Inbox's 「最近活跃」 slice: the Threads this reader has written in
   * — the durable way back into work instead of a mention-only queue.
   * Participation is the whole admission rule: a reader who replied to somebody
   * else's Thread is here whether or not they follow it, and so is one who
   * started a Thread nobody has answered yet, because starting one is writing
   * its anchor. Attention deliberately plays no part — it decides what notifies
   * a reader (a reply does not implicitly follow a Thread), and reading it here
   * as well is what once hid every Thread a reader had replied to without
   * following. A Thread the reader later unfollowed stays: they did take part
   * in it, and unfollowing stops the notifications, not the record. Every
   * Thread still holding unread is excluded because the queue above already
   * carries it, and the slice is newest-activity first, bounded by
   * `RECENT_INBOX_LIMIT`. Rows are the same shape as unread rows with every
   * count at zero — they are the same row to render.
   */
  private recentInboxItems(memberId: AgentTeamMemberId, workspaceId: WorkspaceId,
    unreadThreads: ReadonlySet<AgentTeamThreadRef>, taskNumbers: ReadonlyMap<AgentTeamTaskRef, number>): readonly AgentTeamInboxItem[] {
    const recent: AgentTeamInboxItem[] = []
    for (const threadRef of this.state.threadsByWriter.get(memberId) ?? []) {
      if (unreadThreads.has(threadRef)) continue
      const thread = this.state.threads.get(threadRef)
      if (thread === undefined) continue
      const channelRef = this.channelRefForThread(thread.threadRef)
      if (channelRef === undefined) continue
      const channel = this.state.channels.get(channelRef)
      if (channel === undefined || channel.workspaceId !== workspaceId) continue
      // Archived Channels do not exist on Team API surfaces, so their Threads
      // are no way back into work either — participation ends at archival.
      if (channel.state === 'archived') continue
      const facts = this.state.factsByThread.get(thread.threadRef) ?? []
      const newest = facts.at(-1)
      if (newest === undefined) continue
      const task = thread.taskRef === undefined ? undefined : this.state.tasks.get(thread.taskRef)
      const taskNumber = task === undefined ? undefined : taskNumbers.get(task.taskRef)
      recent.push(Object.freeze({ workspaceId, channelRef,
        channelName: this.state.channels.get(channelRef)?.name ?? '',
        ...(task === undefined ? {} : { task }), ...(taskNumber === undefined ? {} : { taskNumber }), thread,
        unreadCount: 0, directCount: 0,
        previewText: boundedAnchorPreview(this.threadAnchor(thread.threadRef)),
        ...this.inboxThreadClock(thread.threadRef, task),
        newestSequence: newest.sequence, newestOccurredAt: newest.occurredAt,
        newestActor: this.inboxActorFor(newest), claimOwners: this.liveClaimOwners(task) }))
    }
    recent.sort((left, right) => right.newestSequence - left.newestSequence || left.thread.threadRef.localeCompare(right.thread.threadRef))
    return Object.freeze(recent.slice(0, RECENT_INBOX_LIMIT))
  }

  /**
   * Threads that can hold unread facts for one reader, from the per-reader
   * derived indexes: Attention follows plus direct and activity markers.
   * Every unread source is covered — ordinary unread requires Attention, and
   * marker unread requires a marker — so no full Thread scan is needed.
   */
  private inboxCandidateThreads(memberId: AgentTeamMemberId): Iterable<AgentTeamThreadRef> {
    const refs = new Set<AgentTeamThreadRef>()
    for (const source of [this.state.attentionThreadsByMember.get(memberId), this.state.directMarkersByMember.get(memberId), this.state.activityMarkersByMember.get(memberId)]) {
      for (const threadRef of source?.keys() ?? []) refs.add(threadRef)
    }
    return refs
  }

  /** Model-visible notification material derived from the recipient's current durable unread state. */
  notificationFacts(memberId: AgentTeamMemberId, request?: AgentTeamInboxRequest): readonly {
    readonly item: AgentTeamInboxItem
    readonly facts: readonly AgentTeamThreadReadFact[]
  }[] {
    const member = this.requireMember(memberId)
    if (request !== undefined && !this.participatesIn(memberId, request.workspaceId)) throw new Error('Member cannot inspect another Workspace')
    const actor = { kind: 'member' as const, memberId, handle: member.handle }
    const inbox = request === undefined ? this.memberInbox(actor, {}) : this.inbox(actor, request)
    return Object.freeze(inbox.items.map(item => Object.freeze({ item,
      facts: this.unreadFor(memberId, item.thread.threadRef) })))
  }

  readThread(request: AgentTeamAuthorizedThreadReadRequest): Promise<AgentTeamThreadReadOutcome> {
    return this.enqueue(async () => {
      const existing = this.state.byRequest.get(request.requestId)
      if (existing !== undefined) {
        this.assertSameThreadRead(existing, request)
        // A retry reports the original receipt with the picture the current
        // projection derives, and never advances a watermark a second time.
        const current = this.prepareRead(existing.data.memberId, existing.data.workspaceId, request)
        return Object.freeze({ value: Object.freeze({ receipt: this.receipt(existing), ...this.readPicture(current) }), committed: false })
      }
      const actor = this.assertActorForWorkspace(request.actor, request.workspaceId)
      const prepared = this.prepareRead(actor.memberId, request.workspaceId, request)
      // A read whose Inbox delta is empty writes nothing: the watermark does
      // not advance and no marker is consumed. It answers with the same picture
      // and no receipt, so the caller learns "no operation" from the result's
      // committed flag, never from a sequence this read did not write.
      if (isEmptyInboxDelta(prepared.inbox)) return Object.freeze({ value: this.readPicture(prepared), committed: false })
      // The record carries progress, not the picture: the Thread, its facts,
      // the anchor and the reader's Attention are projection state every replay
      // already holds.
      const data: AgentTeamThreadReadReceipt = Object.freeze({ workspaceId: request.workspaceId, memberId: actor.memberId,
        threadRef: prepared.thread.threadRef, ...(prepared.task === undefined ? {} : { taskRef: prepared.task.taskRef }),
        readThroughSequence: prepared.readThroughSequence, inbox: prepared.inbox })
      const operation: AgentTeamThreadReadOperation = Object.freeze({
        ...this.operationBase(request, this.nextSequence()), kind: 'team/thread-read', data,
      })
      await this.table.put(operation.operationId, operation)
      this.apply(operation)
      return Object.freeze({ value: Object.freeze({ receipt: this.receipt(operation), ...this.readPicture(prepared) }), committed: true })
    })
  }

  threadObservations(actor: AgentTeamHumanActor, request: AgentTeamThreadObservationsRequest): AgentTeamThreadObservations {
    this.assertHumanActor(actor)
    const { task, thread } = this.threadContextForActor(actor, request.workspaceId, request)
    const limit = request.limit ?? 50
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new Error('observation limit must be an integer between 1 and 100')
    const threadRef = thread.threadRef
    // Both slices are replay-derived: the observation log is appended by
    // committed Inbox deltas in ledger order, and the live follower set is
    // the same Attention index the follow history converges to.
    const observations = (this.state.observationsByThread.get(threadRef) ?? []).slice(-limit)
      .map(event => Object.freeze({ sequence: event.sequence, threadRef, ...(task === undefined ? {} : { taskRef: task.taskRef }),
        memberId: event.memberId, action: event.action }))
    return Object.freeze({ items: Object.freeze(observations), followers: Object.freeze([...this.state.attentionByThread.get(threadRef) ?? []]) })
  }

  threadFavorites(actor: AgentTeamHumanActor, request: AgentTeamThreadFavoritesRequest): AgentTeamThreadFavorites {
    this.assertHumanActor(actor)
    const limit = request.limit ?? 50
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new Error('favorite limit must be an integer between 1 and 100')
    const cursor = request.cursor ?? Number.MAX_SAFE_INTEGER
    if (!Number.isSafeInteger(cursor) || cursor < 1) throw new Error('favorite cursor must be a positive integer')
    const marks = this.state.threadFavorites.get(actor.memberId)
    if (marks === undefined || marks.size === 0) return Object.freeze({ favorites: Object.freeze([]), hasMore: false })
    const taskNumbers = this.taskNumbers(request.workspaceId)
    const rows: AgentTeamThreadFavorite[] = []
    for (const [threadRef, mark] of marks) {
      const thread = this.state.threads.get(threadRef)
      if (thread === undefined) continue
      const channelRef = this.channelRefForThread(threadRef)
      if (channelRef === undefined) continue
      const channel = this.state.channels.get(channelRef)
      if (channel === undefined || channel.workspaceId !== request.workspaceId) continue
      if (request.channelRef !== undefined && channel.channelRef !== request.channelRef) continue
      const task = thread.taskRef === undefined ? undefined : this.state.tasks.get(thread.taskRef)
      const facts = this.threadFacts(threadRef)
      const newest = facts.at(-1)
      rows.push(Object.freeze({
        workspaceId: request.workspaceId, channelRef, channelName: channel.name, threadRef,
        ...(task === undefined ? {} : { taskRef: task.taskRef }),
        ...(task === undefined ? {} : { taskNumber: taskNumbers.get(task.taskRef) ?? 0 }),
        subject: boundedAnchorPreview(this.threadAnchor(threadRef)), favoritedAt: mark.favoritedAt,
        lastOccurredAt: newest === undefined ? mark.favoritedAt : newest.occurredAt,
        messageCount: this.state.messageCountByThread.get(threadRef) ?? 0,
        favoritedSequence: mark.sequence,
      }))
    }
    const ordered = rows.sort((left, right) => right.favoritedSequence - left.favoritedSequence || left.threadRef.localeCompare(right.threadRef))
      .filter(row => row.favoritedSequence < cursor)
    const page = ordered.slice(0, limit)
    return Object.freeze({ favorites: Object.freeze(page), hasMore: ordered.length > page.length,
      ...(page.length === 0 ? {} : { cursor: page.at(-1)!.favoritedSequence }) })
  }

  /** Every operation carrying an inbox delta drives the Inbox projection; the payload shape decides, not a per-kind list. */
  private attentionDelta(operation: AgentTeamOperation): AgentTeamInboxDelta | undefined {
    return 'inbox' in operation.data ? operation.data.inbox : undefined
  }

  /** Attachment ids referenced by any stored Message — the GC's keep-set oracle. */
  referencedAttachmentIds(): Set<AgentTeamAttachmentId> {
    const referenced = new Set<AgentTeamAttachmentId>()
    for (const fact of this.state.orderedFacts) {
      if (fact.kind !== 'message') continue
      for (const attachment of fact.message.attachments ?? []) referenced.add(attachment.attachmentId)
    }
    return referenced
  }

  /** Durable head used only as the rebuildable read model's lag fence. */
  currentSequence(): number {
    return this.state.ordered.at(-1)?.sequence ?? 0
  }

  /** Stable ownership identity prevents a shared smart-tsdb database from serving another ledger. */
  readModelIdentity(): string {
    return this.initialization().operationId
  }

  /** Complete normalized discussion projection for an atomic smart-tsdb rebuild. */
  smartTsdbSnapshot(): SmartTsdbLedgerSnapshot {
    const threads: SmartTsdbThreadSnapshot[] = []
    const archiveMessages: SmartTsdbArchiveMessage[] = []
    for (const thread of this.state.threads.values()) {
      const channelRef = this.channelRefForThread(thread.threadRef)
      if (channelRef === undefined) continue
      const channel = this.state.channels.get(channelRef)
      if (channel === undefined) continue
      const anchor = this.threadAnchor(thread.threadRef)
      const task = thread.taskRef === undefined ? undefined : this.state.tasks.get(thread.taskRef)
      threads.push({ workspaceId: channel.workspaceId, channel, thread,
        ...(task === undefined ? {} : { task }),
        claims: task === undefined ? [] : this.claimsForTask(task.taskRef), anchor,
        anchorMentions: this.state.mentionsByMessage.get(anchor.messageRef) ?? [],
      })
      for (const fact of this.threadFacts(thread.threadRef)) {
        if (fact.kind !== 'message') continue
        const message = fact.message
        archiveMessages.push({ workspaceId: channel.workspaceId, channelRef, channelName: channel.name,
          threadRef: thread.threadRef, threadSubject: boundedAnchorPreview(anchor),
          ...(task === undefined ? {} : { taskRef: task.taskRef }), messageRef: message.messageRef,
          sequence: fact.sequence, occurredAt: fact.occurredAt, sender: message.sender,
          senderName: this.memberActor(message.sender).name,
          recipients: this.state.recipientsByMessage.get(message.messageRef) ?? [], body: message.body, via: 'thread',
        })
      }
    }
    for (const operation of this.state.ordered) {
      if (operation.kind !== 'team/dm-sent') continue
      const data = operation.data
      archiveMessages.push({ workspaceId: data.workspaceId, dmOperationId: operation.operationId,
        sequence: operation.sequence, occurredAt: operation.occurredAt, sender: data.senderMemberId,
        senderName: this.memberActor(data.senderMemberId).name, recipients: [data.recipientMemberId], body: data.body, via: 'dm',
      })
    }
    const members = new Map<AgentTeamMemberId, string>([
      [this.initialization().data.humanMemberId, this.humanHandle],
      [AGENT_TEAM_ASSISTANT_MEMBER_ID, AGENT_TEAM_ASSISTANT_HANDLE],
      ...Array.from(this.state.members.values(), member => [member.memberId, member.handle] as const),
    ])
    return { threads, facts: [...this.state.orderedFacts], members: [...members].map(([memberId, name]) => ({ memberId, name })), archiveMessages }
  }

  threadHistoryAuthorization(actor: AgentTeamHumanActor | AgentTeamMemberActor, request: AgentTeamThreadHistoryRequest): SmartTsdbThreadAuthorization {
    const authorized = this.assertActorForWorkspace(actor, request.workspaceId)
    const { task, thread } = this.threadContextForActor(authorized, request.workspaceId, request)
    const limit = request.limit ?? 20
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new Error('history limit must be an integer between 1 and 100')
    const before = request.beforeSequence ?? this.currentTail(thread.threadRef) + 1
    if (!Number.isInteger(before) || before < 1) throw new Error('beforeSequence must be a positive integer')
    return { workspaceId: request.workspaceId, threadRef: thread.threadRef,
      ...(task === undefined ? {} : { taskRef: task.taskRef }) }
  }

  threadHistory(actor: AgentTeamHumanActor | AgentTeamMemberActor, request: AgentTeamThreadHistoryRequest): AgentTeamThreadHistory {
    const authorized = this.assertActorForWorkspace(actor, request.workspaceId)
    const locateMessageRef = request.locateMessageRef
    const { task, thread } = locateMessageRef === undefined
      ? this.threadContextForActor(authorized, request.workspaceId, request)
      : this.threadContextForMessageLocate(authorized, request.workspaceId, { ...request, locateMessageRef })
    const limit = request.limit ?? 20
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new Error('history limit must be an integer between 1 and 100')
    const before = request.beforeSequence ?? this.currentTail(thread.threadRef) + 1
    if (!Number.isInteger(before) || before < 1) throw new Error('beforeSequence must be a positive integer')
    const all = this.threadFacts(thread.threadRef)
    const end = this.firstFactAtOrAfter(all, before)
    const facts = all.slice(Math.max(0, end - limit), end)
    const anchor = this.threadAnchor(thread.threadRef)
    return Object.freeze({ ...(task === undefined ? {} : { task }), thread, anchor, anchorMentions: this.state.mentionsByMessage.get(anchor.messageRef) ?? [],
      claims: task === undefined ? Object.freeze([]) : this.claimsForTask(task.taskRef), facts: Object.freeze(facts),
      cursor: facts.length === 0 ? before : facts[0]!.sequence, hasMore: end > facts.length })
  }



  /**
   * The Message Center projection: every Thread this reader can see, or this
   * person's own received and sent Messages. Read-only and replay-derived: it
   * writes no fact, and every processing trace it reports quotes a ledger
   * signal rather than inventing a confirmation nobody recorded.
   */
  messageCenter(actor: AgentTeamHumanActor | AgentTeamMemberActor, request: AgentTeamMessageCenterRequest): AgentTeamMessageCenter {
    const authorized = this.assertActorForWorkspace(actor, request.workspaceId)
    const limit = request.limit ?? 50
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new Error('message center limit must be an integer between 1 and 100')
    const cursor = request.cursor ?? Number.MAX_SAFE_INTEGER
    if (!Number.isInteger(cursor) || cursor < 1) throw new Error('message center cursor must be a positive integer')
    const direction = request.direction ?? 'all'
    if (direction !== 'received' && direction !== 'sent' && direction !== 'all') throw new Error('message center direction must be received, sent, or all')
    if (request.memberId !== undefined) {
      if (actor.kind !== 'human') throw new Error('only the Human can read an Agent message archive')
      if (request.view !== 'messages') throw new Error('memberId requires the messages view')
      if (request.direction !== undefined && request.direction !== 'received') throw new Error('Agent message archives are incoming-only')
      const target = this.state.members.get(request.memberId)
      if (target === undefined || target.state !== 'enabled' || !this.participatesIn(target.memberId, request.workspaceId)) {
        throw new Error(`Agent Member '${request.memberId}' is not an enabled Agent Member in Workspace '${request.workspaceId}'`)
      }
    }
    const needle = request.query?.trim().toLowerCase() || undefined
    const since = this.messageCenterInstant(request.since, 'since')
    const until = this.messageCenterInstant(request.until, 'until')
    const selectedArchive = request.memberId !== undefined
    // A Member's incoming history survives Channel archival; ordinary Center views still require the explicit opt-in.
    const channelFilter = request.channelRef === undefined ? undefined
      : (request.includeArchived === true || selectedArchive ? this.requireChannel(request.workspaceId, request.channelRef) : this.requireActiveChannel(request.workspaceId, request.channelRef)).channelRef
    const visibleChannels = new Map<AgentTeamChannelRef, AgentTeamChannel>()
    for (const channel of this.state.channels.values()) {
      if (channel.workspaceId !== request.workspaceId) continue
      if (channelFilter !== undefined && channel.channelRef !== channelFilter) continue
      if (!selectedArchive && channel.state === 'archived' && request.includeArchived !== true) continue
      if (authorized.kind === 'member' && !this.isChannelMember(channel.channelRef, authorized.memberId)) continue
      visibleChannels.set(channel.channelRef, channel)
    }
    const taskNumbers = this.taskNumbers(request.workspaceId)
    const humanMemberId = this.initialization().data.humanMemberId
    const memberId = authorized.memberId
    if (request.memberId !== undefined) {
      return this.agentMessageCenter(request, request.memberId, visibleChannels, taskNumbers, humanMemberId,
        needle, since, until, cursor, limit)
    }
    if (request.view === 'topics') {
      const rows: AgentTeamTopicRow[] = []
      for (const thread of this.state.threads.values()) {
        const channelRef = this.channelRefForThread(thread.threadRef)
        if (channelRef === undefined) continue
        const channel = visibleChannels.get(channelRef)
        if (channel === undefined) continue
        const facts = this.threadFacts(thread.threadRef)
        const newest = facts.at(-1)
        if (newest === undefined) continue
        if (!this.messageCenterInRange(since, until, newest.occurredAt)) continue
        const anchor = this.threadAnchor(thread.threadRef)
        const task = thread.taskRef === undefined ? undefined : this.state.tasks.get(thread.taskRef)
        const matchExcerpt = this.messageCenterTopicMatch(anchor, facts, needle)
        if (needle !== undefined && matchExcerpt === undefined) continue
        const senders = new Set<AgentTeamMemberId>()
        const participants: AgentTeamInboxActor[] = []
        for (const fact of facts) {
          if (fact.kind !== 'message') continue
          if (senders.has(fact.message.sender)) continue
          senders.add(fact.message.sender)
          participants.push(this.memberActor(fact.message.sender))
        }
        const clock = this.inboxThreadClock(thread.threadRef, task)
        rows.push(Object.freeze({
          workspaceId: request.workspaceId, channelRef, channelName: channel.name, threadRef: thread.threadRef,
          ...(task === undefined ? {} : { taskRef: task.taskRef }),
          ...(task === undefined ? {} : { taskNumber: taskNumbers.get(task.taskRef) ?? 0 }),
          subject: boundedAnchorPreview(anchor), openedAt: anchor.occurredAt, lastOccurredAt: newest.occurredAt,
          lastActor: this.inboxActorFor(newest), messageCount: this.state.messageCountByThread.get(thread.threadRef) ?? 0,
          participantCount: participants.length, participants, unreadCount: this.unreadFor(memberId, thread.threadRef).length,
          iParticipated: this.state.threadsByWriter.get(memberId)?.has(thread.threadRef) === true,
          needsHumanDecision: clock.needsHumanDecision, claimOwners: this.liveClaimOwners(task),
          ...(matchExcerpt === undefined ? {} : { matchExcerpt }), newestSequence: newest.sequence,
        }))
      }
      // Sequences and instants are both monotonic in the ledger, so ordering by
      // the newest fact's sequence *is* ordering by its instant — and it keeps
      // the paging key the cursor already speaks.
      const ordered = rows.sort((left, right) => right.newestSequence - left.newestSequence || left.threadRef.localeCompare(right.threadRef))
        .filter(row => row.newestSequence < cursor)
      const page = ordered.slice(0, limit)
      return Object.freeze({ view: 'topics', humanMemberId, topics: Object.freeze(page), hasMore: ordered.length > page.length,
        ...(page.length === 0 ? {} : { cursor: page.at(-1)!.newestSequence }) })
    }
    const rows: AgentTeamMessageRow[] = []
    let factIndex = this.state.orderedFacts.length - 1
    let operationIndex = this.state.ordered.length - 1
    while (rows.length <= limit) {
      let fact = this.state.orderedFacts[factIndex]
      while (fact !== undefined && (fact.kind !== 'message' || fact.sequence >= cursor)) {
        factIndex -= 1
        fact = this.state.orderedFacts[factIndex]
      }
      let operation = this.state.ordered[operationIndex]
      while (operation !== undefined && (operation.kind !== 'team/dm-sent'
        || operation.data.workspaceId !== request.workspaceId || operation.sequence >= cursor)) {
        operationIndex -= 1
        operation = this.state.ordered[operationIndex]
      }
      if (fact === undefined && operation === undefined) break
      if (operation !== undefined && (fact === undefined || operation.sequence > fact.sequence)) {
        operationIndex -= 1
        const data = operation.data
        const sent = data.senderMemberId === memberId
        if (sent || data.recipientMemberId === memberId) {
          if ((direction === 'all' || direction === (sent ? 'sent' : 'received'))
            && this.messageCenterInRange(since, until, operation.occurredAt)) {
            const partner = this.memberActor(sent ? data.recipientMemberId : data.senderMemberId)
            let matchExcerpt: string | undefined
            if (needle !== undefined) {
              if (data.body.toLowerCase().includes(needle)) matchExcerpt = boundedMatchExcerpt(data.body, needle)
              else if (!partner.name.toLowerCase().includes(needle)) continue
            }
            rows.push(Object.freeze({
              workspaceId: request.workspaceId, sequence: operation.sequence, occurredAt: operation.occurredAt,
              sender: this.memberActor(data.senderMemberId), recipients: Object.freeze([partner]),
              excerpt: boundedInboxPreview(data.body), direction: sent ? 'sent' : 'received', via: 'dm',
              dmOperationId: operation.operationId, dmPartner: partner,
              ...(matchExcerpt === undefined ? {} : { matchExcerpt }),
            }))
          }
        }
        continue
      }
      factIndex -= 1
      if (fact === undefined || fact.kind !== 'message') continue
      const message = fact.message
      const channel = visibleChannels.get(message.channelRef)
      if (channel === undefined) continue
      const sent = message.sender === memberId
      // A Message belongs to this view because it named this reader or because
      // this reader wrote it; nothing else is 「我的消息」.
      if (!sent && !(this.state.mentionsByMessage.get(message.messageRef) ?? []).includes(memberId)) continue
      if (direction !== 'all' && direction !== (sent ? 'sent' : 'received')) continue
      if (!this.messageCenterInRange(since, until, fact.occurredAt)) continue
      const anchor = this.threadAnchor(message.threadRef)
      const threadSubject = boundedAnchorPreview(anchor)
      const matchExcerpt = this.messageCenterBodyMatch(message, threadSubject, needle)
      if (needle !== undefined && matchExcerpt === undefined) continue
      const task = anchor.taskRef === undefined ? undefined : this.state.tasks.get(anchor.taskRef)
      const replyContext = message.sequence === anchor.sequence ? undefined : this.messageReplyContext(message, anchor)
      rows.push(Object.freeze({
        workspaceId: request.workspaceId, channelRef: message.channelRef, channelName: channel.name,
        threadRef: message.threadRef, threadSubject,
        archived: channel.state === 'archived',
        ...(task === undefined ? {} : { taskRef: task.taskRef }),
        ...(task === undefined ? {} : { taskNumber: taskNumbers.get(task.taskRef) ?? 0 }),
        messageRef: message.messageRef, sequence: fact.sequence, occurredAt: fact.occurredAt,
        sender: this.memberActor(message.sender),
        recipients: Object.freeze((this.state.mentionsByMessage.get(message.messageRef) ?? []).map(recipient => this.memberActor(recipient))),
        excerpt: this.messageExcerpt(message), direction: sent ? 'sent' : 'received', via: 'thread',
        ...(replyContext === undefined ? {} : { replyContext }),
        ...(sent ? { processing: this.messageProcessing(this.threadFacts(message.threadRef), message, memberId) } : {}),
        ...(matchExcerpt === undefined ? {} : { matchExcerpt }),
      }))
    }
    const page = rows.slice(0, limit)
    return Object.freeze({ view: 'messages', humanMemberId, messages: Object.freeze(page), hasMore: rows.length > page.length,
      ...(page.length === 0 ? {} : { cursor: page.at(-1)!.sequence }) })
  }

  /** Bounded newest-first read over the replay-derived recipient index, shared by Thread Messages and DMs. */
  private agentMessageCenter(
    request: AgentTeamMessageCenterRequest,
    memberId: AgentTeamMemberId,
    visibleChannels: ReadonlyMap<AgentTeamChannelRef, AgentTeamChannel>,
    taskNumbers: ReadonlyMap<AgentTeamTaskRef, number>,
    humanMemberId: AgentTeamMemberId,
    needle: string | undefined,
    since: number | undefined,
    until: number | undefined,
    cursor: number,
    limit: number,
  ): AgentTeamMessageCenterMessages {
    const rows: AgentTeamMessageRow[] = []
    const entries = this.state.messagesByRecipient.get(memberId) ?? []
    for (let index = entries.length - 1; index >= 0; index -= 1) {
      const entry = entries[index]!
      if (entry.sequence >= cursor || !this.messageCenterInRange(since, until, entry.occurredAt)) continue
      if (entry.kind === 'message') {
        const message = this.state.messagesByRef.get(entry.ref as AgentTeamMessageRef)
        if (message === undefined) continue
        const channel = visibleChannels.get(message.channelRef)
        if (channel === undefined) continue
        const anchor = this.threadAnchor(message.threadRef)
        const threadSubject = boundedAnchorPreview(anchor)
        const matchExcerpt = this.messageCenterBodyMatch(message, threadSubject, needle)
        if (needle !== undefined && matchExcerpt === undefined) continue
        const task = anchor.taskRef === undefined ? undefined : this.state.tasks.get(anchor.taskRef)
        const replyContext = message.sequence === anchor.sequence ? undefined : this.messageReplyContext(message, anchor)
        rows.push(Object.freeze({
          workspaceId: request.workspaceId, channelRef: message.channelRef, channelName: channel.name,
          threadRef: message.threadRef, threadSubject,
          archived: channel.state === 'archived',
          ...(task === undefined ? {} : { taskRef: task.taskRef }),
          ...(task === undefined ? {} : { taskNumber: taskNumbers.get(task.taskRef) ?? 0 }),
          messageRef: message.messageRef, sequence: entry.sequence, occurredAt: entry.occurredAt,
          sender: this.memberActor(message.sender),
          recipients: Object.freeze((this.state.recipientsByMessage.get(message.messageRef) ?? []).map(recipient => this.memberActor(recipient))),
          excerpt: this.messageExcerpt(message), direction: 'received', via: 'thread',
          ...(replyContext === undefined ? {} : { replyContext }),
          ...(matchExcerpt === undefined ? {} : { matchExcerpt }),
        }))
      } else {
        const operation = this.state.byOperation.get(entry.ref as AgentTeamOperationId)
        if (operation?.kind !== 'team/dm-sent' || operation.data.workspaceId !== request.workspaceId) continue
        const data = operation.data
        const partner = this.memberActor(data.senderMemberId)
        let matchExcerpt: string | undefined
        if (needle !== undefined) {
          if (data.body.toLowerCase().includes(needle)) matchExcerpt = boundedMatchExcerpt(data.body, needle)
          else if (!partner.name.toLowerCase().includes(needle)) continue
        }
        rows.push(Object.freeze({
          workspaceId: request.workspaceId, sequence: entry.sequence, occurredAt: entry.occurredAt,
          sender: partner, recipients: Object.freeze([this.memberActor(memberId)]),
          excerpt: boundedInboxPreview(data.body), direction: 'received', via: 'dm',
          dmOperationId: operation.operationId, dmPartner: partner,
          ...(matchExcerpt === undefined ? {} : { matchExcerpt }),
        }))
      }
      if (rows.length > limit) break
    }
    const page = rows.slice(0, limit)
    return Object.freeze({ view: 'messages', humanMemberId, memberId, messages: Object.freeze(page), hasMore: rows.length > page.length,
      ...(page.length === 0 ? {} : { cursor: page.at(-1)!.sequence }) })
  }

  /** A bound the caller wrote as an instant, rejected rather than silently ignored when unparseable. */
  private messageCenterInstant(value: string | undefined, field: 'since' | 'until'): number | undefined {
    if (value === undefined) return undefined
    const instant = Date.parse(value)
    if (Number.isNaN(instant)) throw new Error('message center ' + field + ' must be an ISO instant')
    return instant
  }

  private messageCenterInRange(since: number | undefined, until: number | undefined, occurredAt: string): boolean {
    const instant = Date.parse(occurredAt)
    if (Number.isNaN(instant)) return false
    if (since !== undefined && instant < since) return false
    return until === undefined || instant <= until
  }

  /** The search hit on a Thread: its subject, a Thread-id lookup, else the first Message line carrying the term. */
  private messageCenterTopicMatch(anchor: AgentTeamMessage, facts: readonly AgentTeamThreadFact[], needle: string | undefined): string | undefined {
    if (needle === undefined) return undefined
    const subject = boundedAnchorPreview(anchor)
    if (anchor.recalledAt === undefined && anchor.body.toLowerCase().includes(needle)) return subject
    // Thread-id lookup: the row IS this Thread, so a bare or prefixed id substring finds it even when no body repeats the id.
    if (anchor.threadRef.toLowerCase().includes(needle)) return subject
    for (const fact of facts) {
      if (fact.kind !== 'message') continue
      if (fact.message.recalledAt === undefined && fact.message.body.toLowerCase().includes(needle)) return boundedMatchExcerpt(fact.message.body, needle)
      if (this.memberActor(fact.message.sender).name.toLowerCase().includes(needle)) return this.messageExcerpt(fact.message)
    }
    return undefined
  }

  /** The search hit on one Message: its body, its Thread id, its sender, or the Thread subject it lives under. */
  private messageCenterBodyMatch(message: AgentTeamMessage, threadSubject: string, needle: string | undefined): string | undefined {
    if (needle === undefined) return undefined
    if (message.recalledAt === undefined && message.body.toLowerCase().includes(needle)) return boundedMatchExcerpt(message.body, needle)
    // Thread-id lookup: every Message of the Thread carries the id, so the id finds the whole conversation.
    if (message.threadRef.toLowerCase().includes(needle)) return threadSubject
    if (this.memberActor(message.sender).name.toLowerCase().includes(needle)) return this.messageExcerpt(message)
    return threadSubject.toLowerCase().includes(needle) ? threadSubject : undefined
  }

  /** A recalled body never renders; the row keeps the tombstone the timeline uses. */
  private messageExcerpt(message: AgentTeamMessage): string {
    return message.recalledAt === undefined ? boundedInboxPreview(message.body) : AGENT_TEAM_RECALLED_BODY_TOMBSTONE
  }

  /**
   * The neighbour a Message answers. The ledger holds no Message-level reply
   * pointer, so this names the nearest earlier Message from someone else, and
   * falls back to the Thread's opening line: a derived relation, labelled as
   * one, never a claimed exact target.
   */
  private messageReplyContext(message: AgentTeamMessage, anchor: AgentTeamMessage): AgentTeamMessageContext {
    const targetRef = this.state.replyTargetByMessage.get(message.messageRef)
    const previous = targetRef === undefined ? undefined : this.state.messagesByRef.get(targetRef)
    const context = previous ?? anchor
    return Object.freeze({ relation: previous === undefined ? 'thread-anchor' : 'previous-in-thread',
      sender: this.memberActor(context.sender),
      excerpt: previous === undefined ? boundedAnchorPreview(anchor) : this.messageExcerpt(context), messageRef: context.messageRef })
  }

  /**
   * How far this reader's own Message has been picked up, derived from facts
   * already in the ledger: a recipient's read watermark, a later reply in the
   * Thread, a later Claim, and a later Task acceptance or close. No
   * acknowledgement record exists, so `basis` stays `derived` and the state is
   * the strongest signal present, never a person's confirmation.
   */
  private messageProcessing(facts: readonly AgentTeamThreadFact[], message: AgentTeamMessage, memberId: AgentTeamMemberId): AgentTeamMessageProcessing {
    const evidence: AgentTeamMessageProcessingEvidence[] = []
    for (const recipient of this.state.mentionsByMessage.get(message.messageRef) ?? []) {
      const attention = this.attentionFor(recipient, message.threadRef)
      if (attention !== undefined && attention.readThroughSequence >= message.sequence) {
        evidence.push(Object.freeze({ kind: 'read', memberId: recipient }))
      }
    }
    let replied = false
    let claimed = false
    let closed = false
    for (const fact of facts) {
      if (fact.sequence <= message.sequence) continue
      if (fact.kind === 'message') {
        if (replied || fact.message.sender === memberId) continue
        replied = true
        evidence.push(Object.freeze({ kind: 'replied', messageRef: fact.message.messageRef, occurredAt: fact.occurredAt }))
        continue
      }
      const activity = fact.activity
      if (activity.kind === 'claim') {
        if (claimed) continue
        claimed = true
        evidence.push(Object.freeze({ kind: 'claimed', taskRef: activity.taskRef, occurredAt: fact.occurredAt }))
      } else if (activity.kind === 'accept' || activity.kind === 'close') {
        if (closed) continue
        closed = true
        evidence.push(Object.freeze({ kind: 'task-closed', taskRef: activity.taskRef, occurredAt: fact.occurredAt }))
      }
    }
    const state = closed ? 'resolved' : (replied || claimed || evidence.length > 0) ? 'acknowledged' : 'pending'
    return Object.freeze({ state, basis: 'derived', evidence: Object.freeze(evidence) })
  }
  listClaims(actor: AgentTeamHumanActor | AgentTeamMemberActor, request: { workspaceId: WorkspaceId; taskRef: AgentTeamTaskRef }): AgentTeamClaimList {
    const authorized = this.assertActorForWorkspace(actor, request.workspaceId)
    const { task, thread } = this.threadForActor(authorized, request.workspaceId, request.taskRef)
    return Object.freeze({ task, thread, claims: this.claimsForTask(task.taskRef) })
  }

  getTask(taskRef: AgentTeamTaskRef): AgentTeamTask | undefined {
    return this.state.tasks.get(taskRef)
  }

  /** One Task's Workspace ordinal — the display number the queue notices name. */
  taskNumberOf(taskRef: AgentTeamTaskRef, workspaceId: WorkspaceId): number {
    return this.taskNumbers(workspaceId).get(taskRef) ?? 0
  }

  /** The Member whose queue holds one Task, or undefined when it is queued nowhere — the occupancy read behind the advance gate. */
  queueOwnerOf(taskRef: AgentTeamTaskRef): AgentTeamMemberId | undefined {
    return this.state.queueByTask.get(taskRef)
  }

  getClaim(claimRef: AgentTeamClaimRef): AgentTeamClaim | undefined {
    return this.state.claims.get(claimRef)
  }

  /** Navigation facts for message-body Thread refs; unknown refs are omitted. */
  resolveThreadRefs(workspaceId: WorkspaceId, threadRefs: readonly AgentTeamThreadRef[]): AgentTeamResolvedThreadRef[] {
    const numbers = this.taskNumbers(workspaceId)
    const resolved: AgentTeamResolvedThreadRef[] = []
    for (const threadRef of threadRefs) {
      const key = this.uniqueRefKey(this.state.threads, threadRef, 'thread')
      const thread = key === undefined ? undefined : this.state.threads.get(key)
      const channelRef = thread === undefined ? undefined : this.channelRefForThread(thread.threadRef)
      const channel = channelRef === undefined ? undefined : this.state.channels.get(channelRef)
      // Same archival rule as tasks: archived Channels do not exist on Team
      // API surfaces, so their Threads stop resolving and message bodies
      // render the refs as plain non-navigable text.
      if (thread === undefined || channelRef === undefined || channel?.workspaceId !== workspaceId || channel?.state === 'archived') continue
      const task = thread.taskRef === undefined ? undefined : this.state.tasks.get(thread.taskRef)
      resolved.push(Object.freeze({
        threadRef: thread.threadRef,
        channelRef,
        ...(task === undefined ? {} : { taskRef: task.taskRef, taskNumber: numbers.get(task.taskRef) ?? 0 }),
        title: boundedThreadTitle(this.threadAnchor(thread.threadRef).body),
      }))
    }
    return resolved
  }

  /** Navigation facts for message-body Task refs; unknown refs are omitted. */
  resolveTaskRefs(workspaceId: WorkspaceId, taskRefs: readonly AgentTeamTaskRef[]): AgentTeamResolvedTaskRef[] {
    const numbers = this.taskNumbers(workspaceId)
    const resolved: AgentTeamResolvedTaskRef[] = []
    for (const taskRef of taskRefs) {
      const key = this.uniqueRefKey(this.state.tasks, taskRef, 'task')
      const task = key === undefined ? undefined : this.state.tasks.get(key)
      const channel = task === undefined ? undefined : this.state.channels.get(task.channelRef)
      // Archived Channels do not exist on Team API surfaces: their Tasks stop
      // resolving, so live message bodies render the refs as plain
      // non-navigable text through the existing unknown-ref path.
      if (task === undefined || channel?.workspaceId !== workspaceId || channel?.state === 'archived') continue
      resolved.push(Object.freeze({ taskRef: task.taskRef, channelRef: task.channelRef, threadRef: task.threadRef, taskNumber: numbers.get(task.taskRef) ?? 0 }))
    }
    return resolved
  }

  /**
   * The Human Task list projection: every Task in the Workspace, its home
   * Channel ordinal order, with the facts one row draws without a per-row
   * Member or Thread view. Status follows the one derived rule the results
   * and radar use, so the list never disagrees with a Thread heading about
   * where a Task stands. Sub-task trees assemble client-side from
   * `parentTaskRef`; the ledger stays flat, exactly like the projection it
   * derives from.
   */
  tasksForWorkspace(request: AgentTeamTasksRequest): AgentTeamTasks {
    const numbers = this.taskNumbers(request.workspaceId)
    const rows = [...this.state.tasks.values()]
      .filter(task => this.workspaceOfTask(task) === request.workspaceId)
      .map(task => this.taskRowFor(task, numbers))
      .sort((left, right) => left.taskNumber - right.taskNumber || left.taskRef.localeCompare(right.taskRef))
    const initialization = this.initialization()
    return Object.freeze({ humanMemberId: initialization.data.humanMemberId, tasks: Object.freeze(rows) })
  }

  /**
   * The per-Member private task-queue projection: one queue per visible Agent
   * Member of the Workspace. Each queue is the Member's durable ordered
   * todo-list (index 0 = next), every entry carrying its Task row and the
   * execution standing derived from the Task's own Claims — the queue keeps
   * no second state. Entries whose Task resolved leave the projection.
   */
  memberTasksForWorkspace(request: AgentTeamMemberTasksRequest): AgentTeamMemberTasks {
    const queues: AgentTeamMemberTaskQueue[] = []
    for (const member of this.state.members.values()) {
      if (member.state === 'inactive' || member.state === 'archived') continue
      if (!this.participatesIn(member.memberId, request.workspaceId)) continue
      queues.push(Object.freeze({ memberId: member.memberId, entries: this.queueItemsFor(member.memberId, request.workspaceId) }))
    }
    queues.sort((left, right) => left.memberId.localeCompare(right.memberId))
    const initialization = this.initialization()
    return Object.freeze({ humanMemberId: initialization.data.humanMemberId, queues: Object.freeze(queues) })
  }

  /**
   * Open Tasks across every Workspace for the Host's idle continuation
   * watcher; not an RPC surface. Status follows the same derived rule as the
   * Task list, but the watcher's open set stops at `in_review`: a Task that
   * finished its Claims now waits for Human acceptance, which is not work to
   * remind stopped Agents about, so the watcher and the Human Task list
   * intentionally disagree about that one status.
   */
  /**
   * The next pending queue entry for one Member, in execution order — the
   * advance read behind the Host's automatic queue wakes. `skipTaskRef`
   * passes over one Task (the entry a Member just released, which returned to
   * `pending` but must not be re-prompted in the same breath); a resolved or
   * hidden Task's entry cannot appear here because apply already dropped it.
   */
  nextQueueEntryForMember(memberId: AgentTeamMemberId, workspaceId: WorkspaceId, skipTaskRef?: AgentTeamTaskRef): { readonly taskRef: AgentTeamTaskRef; readonly taskNumber: number; readonly subject: string; readonly note?: string } | undefined {
    const queue = this.state.queues.get(memberQueueKey(memberId, workspaceId))
    if (queue === undefined) return undefined
    const numbers = this.taskNumbers(workspaceId)
    for (const entry of queue) {
      if (entry.taskRef === skipTaskRef) continue
      if (this.queueEntryStanding(entry) !== 'pending') continue
      const task = this.state.tasks.get(entry.taskRef)
      if (task === undefined) continue
      return Object.freeze({
        taskRef: entry.taskRef,
        taskNumber: numbers.get(entry.taskRef) ?? 0,
        subject: boundedAnchorPreview(this.threadAnchor(task.threadRef)),
        ...(entry.note === undefined ? {} : { note: entry.note }),
      })
    }
    return undefined
  }

  incompleteTasksForWatch(): readonly (AgentTeamTaskRow & { readonly workspaceId: WorkspaceId })[] {
    return [...this.state.tasks.values()].flatMap(task => {
      const workspaceId = this.workspaceOfTask(task)
      if (workspaceId === undefined) return []
      const row = this.taskRowFor(task, this.state.taskNumberByTask)
      return row.status === 'todo' || row.status === 'in_progress'
        ? [Object.freeze({ ...row, workspaceId })]
        : []
    })
  }

  /** The Workspace one Task lives in, or undefined when its Channel is archived (hidden from every surface). */
  private workspaceOfTask(task: AgentTeamTask): WorkspaceId | undefined {
    const channel = this.state.channels.get(task.channelRef)
    return channel === undefined || channel.state === 'archived' ? undefined : channel.workspaceId
  }

  /** One Task-list row; the single mapping behind the Human read and the watcher. */
  private taskRowFor(task: AgentTeamTask, numbers: ReadonlyMap<AgentTeamTaskRef, number>): AgentTeamTaskRow {
    const newest = (this.state.factsByThread.get(task.threadRef) ?? []).at(-1)
    return Object.freeze({
      taskRef: task.taskRef,
      threadRef: task.threadRef,
      channelRef: task.channelRef,
      taskNumber: numbers.get(task.taskRef) ?? 0,
      status: this.deriveResolvedTaskStatus(task, this.state.claims.values()),
      resolution: task.resolution,
      subject: boundedAnchorPreview(this.threadAnchor(task.threadRef)),
      ...(task.parentTaskRef === undefined ? {} : { parentTaskRef: task.parentTaskRef }),
      claimOwners: this.liveClaimOwners(task),
      lastActivityAt: newest?.occurredAt ?? '',
    })
  }

  view(request: AgentTeamViewRequest, memberId?: AgentTeamMemberId): AgentTeamView {
    const limit = request.limit ?? 20
    const direction = request.direction ?? 'after'
    const cursor = request.cursor ?? 0
    if (direction !== 'after' && direction !== 'before') throw new Error('direction must be after or before')
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new Error('limit must be an integer between 1 and 100')
    if (!Number.isInteger(cursor) || cursor < 0) throw new Error('cursor must be a non-negative integer sequence')
    if (memberId !== undefined) {
      const member = this.requireMember(memberId)
      if (!this.participatesIn(member.memberId, request.workspaceId)) throw new Error('Member cannot view another Workspace')
    }
    // Validation above accepts unique UUID abbreviations, so resolve both
    // filters to full keys once: comparing the authored spelling in the fact
    // filters below matches nothing and returns an empty view that every
    // caller reads as "no such thread" (task #17).
    const channelRefFilter = request.channelRef === undefined
      ? undefined
      : this.requireActiveChannel(request.workspaceId, request.channelRef).channelRef
    if (channelRefFilter !== undefined) {
      if (memberId !== undefined && !this.isChannelMember(channelRefFilter, memberId)) throw new Error(`Agent Member '${memberId}' is not authorized for Channel '${request.channelRef}'`)
    }
    let threadRefFilter: AgentTeamThreadRef | undefined
    if (request.threadRef !== undefined) {
      const thread = this.requireThread(request.threadRef)
      threadRefFilter = thread.threadRef
      const channelRef = this.channelRefForThread(thread.threadRef)
      if (channelRef === undefined) throw new Error(`unknown Thread ref '${request.threadRef}'`)
      if (this.state.channels.get(channelRef)?.workspaceId !== request.workspaceId) throw new Error(`Thread '${request.threadRef}' does not belong to Workspace '${request.workspaceId}'`)
      this.assertThreadChannelActive(channelRef)
      if (channelRefFilter !== undefined && channelRef !== channelRefFilter) throw new Error(`Thread '${request.threadRef}' does not belong to Channel '${request.channelRef}'`)
      if (memberId !== undefined && !this.isChannelMember(channelRef, memberId)) throw new Error(`Agent Member '${memberId}' is not authorized for Channel '${channelRef}'`)
    }
    const channels = [...this.state.channels.values()].filter(channel => channel.workspaceId === request.workspaceId
      && channel.state !== 'archived'
      && (memberId === undefined || this.isChannelMember(channel.channelRef, memberId)))
    const channelRefs = new Set(channels.map(channel => channel.channelRef))
    const before = request.cursor ?? this.state.ordered.length + 1
    const matches = (fact: AgentTeamThreadFact): boolean => {
      const threadRef = fact.kind === 'message' ? fact.message.threadRef : fact.activity.threadRef
      const channelRef = this.channelRefForThread(threadRef)
      if (channelRef === undefined || !channelRefs.has(channelRef)) return false
      if (channelRefFilter !== undefined && channelRef !== channelRefFilter) return false
      if (threadRefFilter !== undefined && threadRef !== threadRefFilter) return false
      if (request.topLevelOnly && (fact.kind !== 'message' || !fact.message.topLevel)) return false
      if (request.includeActivities === false && fact.kind === 'activity') return false
      return direction === 'before' ? fact.sequence < before : fact.sequence > cursor
    }
    // Walk from the end the direction starts at and stop once `limit` matches
    // are collected plus one more proves `hasMore` — `limit` bounds only the
    // returned items, never the scan below a single extra match. A sidebar
    // asking for one item no longer sweeps the whole fact ledger.
    const selected: AgentTeamThreadFact[] = []
    let hasMore = false
    if (direction === 'before') {
      for (let index = this.state.orderedFacts.length - 1; index >= 0; index -= 1) {
        const fact = this.state.orderedFacts[index]!
        if (!matches(fact)) continue
        if (selected.length < limit) selected.push(fact)
        else { hasMore = true; break }
      }
      selected.reverse()
    } else {
      for (const fact of this.state.orderedFacts) {
        if (!matches(fact)) continue
        if (selected.length < limit) selected.push(fact)
        else { hasMore = true; break }
      }
    }
    const visibleTasks = [...this.state.tasks.values()].filter(task => channelRefs.has(task.channelRef)
      && (channelRefFilter === undefined || task.channelRef === channelRefFilter)
      && (threadRefFilter === undefined || task.threadRef === threadRefFilter))
    const taskNumbers = this.taskNumbers(request.workspaceId)
    const items = selected.filter((fact): fact is Extract<AgentTeamThreadFact, { kind: 'message' }> => fact.kind === 'message').map(fact => {
      const message = fact.message
      const thread = this.requireThread(message.threadRef)
      const task = thread.taskRef === undefined ? undefined : this.state.tasks.get(thread.taskRef)
      const facts = this.state.factsByThread.get(thread.threadRef) ?? []
      return Object.freeze({ message, mentions: fact.mentions, ...(task === undefined ? {} : { task, taskNumber: taskNumbers.get(task.taskRef) ?? 0 }), thread,
        claimOwners: this.liveClaimOwners(task),
        messageCount: this.state.messageCountByThread.get(thread.threadRef) ?? 0,
        lastActivityAt: facts.at(-1)?.occurredAt ?? '' })
    })
    const initialization = this.initialization()
    const nextCursor = selected.length === 0 ? cursor : direction === 'before' ? selected[0]!.sequence : selected.at(-1)!.sequence
    return Object.freeze({
      humanMemberId: initialization.data.humanMemberId,
      workspaces: Object.freeze(memberId === undefined ? [] : this.workspacesOfFrom(this.state, memberId)
        .map(workspaceId => Object.freeze({ workspaceId, default: workspaceId === this.state.members.get(memberId)?.workspaceId }))),
      channels: Object.freeze(channels),
      members: Object.freeze([...this.state.memberships.entries()].filter(([channelRef]) => channelRefs.has(channelRef)).flatMap(([channelRef, ids]) =>
        [...ids].filter(id => {
          const state = this.state.members.get(id)?.state
          return state !== 'inactive' && state !== 'archived'
        }).sort().map(memberId => Object.freeze({ channelRef, memberId })))),
      tasks: Object.freeze(visibleTasks),
      threads: Object.freeze([...this.state.threads.values()].filter(thread => {
        const channelRef = this.channelRefForThread(thread.threadRef)
        return channelRef !== undefined && channelRefs.has(channelRef)
          && (channelRefFilter === undefined || channelRef === channelRefFilter)
          && (threadRefFilter === undefined || thread.threadRef === threadRefFilter)
      })),
      taskNumbers: Object.freeze(visibleTasks.map(task => Object.freeze({ taskRef: task.taskRef, taskNumber: taskNumbers.get(task.taskRef) ?? 0 }))),
      items: Object.freeze(items),
      activeTaskThreads: this.activeTaskThreads(visibleTasks, taskNumbers),
      claims: this.claimsForVisibleTasks(visibleTasks),
      activities: Object.freeze(selected.filter((fact): fact is Extract<AgentTeamThreadFact, { kind: 'activity' }> => fact.kind === 'activity').map(fact => fact.activity)),
      cursor: nextCursor,
      hasMore,
    })
  }

  status(): AgentTeamStatus {
    const initialization = this.initialization()
    return Object.freeze({ initialized: true, sequence: this.state.ordered.length, operationCount: this.state.ordered.length,
      channelCount: this.state.channels.size, agentMemberCount: this.state.members.size, humanMemberId: initialization.data.humanMemberId })
  }

  validate(): void {
    this.validateRecords(this.sortedRecords())
  }

  /**
   * Validate the durable ledger for the invariant's mount check, reusing the
   * constructor's record-level replay once instead of paying a second identical
   * one at startup.
   *
   * The adoption is gated on the operations table's single-writer identity —
   * this ledger's commit path is the only caller of `table.put` — so an
   * unchanged record count, head sequence and head operation id mean a
   * mount-time replay would re-derive precisely the records the constructor
   * already re-derived against its own scratch projection. Any commit between
   * construction and mount, and every later call, falls back to the full
   * replay. The check is never narrowed: the reused conclusion is still that
   * same independent replay of every durable record.
   */
  validateAtMount(): void {
    const boot = this.bootValidation
    this.bootValidation = undefined
    const head = this.state.ordered.at(-1)
    if (boot !== undefined
      && boot.records === this.state.ordered.length
      && boot.lastSequence === (head?.sequence ?? 0)
      && boot.lastOperationId === (head?.operationId ?? null)) return
    this.validate()
  }

  hasCommitted(requestId: AgentTeamRequestId): boolean {
    return this.state.byRequest.has(requestId)
  }

  /** Return one stored committed operation by id. */
  getOperation(operationId: AgentTeamOperationId): AgentTeamOperation | undefined {
    return this.state.byOperation.get(operationId)
  }

  /**
   * Claim releases are thread-visible facts: an open Channel page and every
   * affected Thread page must refetch alongside the workspace-wide change. Each
   * released activity contributes its own Thread scope plus the Channel that
   * owns its Task, deduplicated against the caller's initial scopes — which is
   * why the caller passes them in rather than the helper inventing them.
   */
  private withReleasedActivityScopes(
    scopes: AgentTeamChangeScope[],
    tasks: readonly AgentTeamTask[],
    activities: readonly AgentTeamClaimsReleasedActivity[],
  ): AgentTeamChangeScope[] {
    const channelByTask = new Map(tasks.map(task => [task.taskRef, task.channelRef]))
    for (const activity of activities) {
      scopes.push({ kind: 'thread', threadRef: activity.threadRef })
      const channelRef = channelByTask.get(activity.taskRef)
      if (channelRef !== undefined && !scopes.some(scope => scope.kind === 'channel' && scope.channelRef === channelRef)) {
        scopes.push({ kind: 'channel', channelRef })
      }
    }
    return scopes
  }

  /** One workspace change scope per Workspace the Member participates in — member-level commits wake every panel that lists it. */
  private memberWorkspaceScopes(memberId: AgentTeamMemberId): AgentTeamChangeScope[] {
    return [...(this.state.participations.get(memberId) ?? [])].map(workspaceId => ({ kind: 'workspace' as const, workspaceId }))
  }

  /**
   * Durable position of the newest shared-projection commit: the version every
   * change waiter outside the presence scope observes. It only moves when a
   * commit has scopes somebody could refetch (`changeScopesOf`), never for
   * private read progress or an audit-only record.
   */
  projectionSequence(): number {
    return this.projectionVersion
  }

  /** Scopes whose projections one committed operation invalidates; undefined wakes every waiter. */
  changeScopesOf(operation: AgentTeamOperation): readonly AgentTeamChangeScope[] | undefined {
    switch (operation.kind) {
      case 'team/initialized':
        return undefined
      case 'team/channel-created':
        return [{ kind: 'workspace', workspaceId: operation.data.workspaceId }]
      case 'team/question-analyzed':
        // The analysis is a Workspace-level fact for the Human's question
        // history; it revises no Thread projection.
        return [{ kind: 'workspace', workspaceId: operation.data.workspaceId }]
      case 'team/channel-updated':
        // The rename is visible in the sidebar list and any open Channel/Thread header.
        return [{ kind: 'workspace', workspaceId: operation.data.workspaceId }, { kind: 'channel', channelRef: operation.data.channel.channelRef }]
      case 'team/member-added':
      case 'team/member-suspended':
      case 'team/member-resumed':
      case 'team/member-session-restarted':
      case 'team/member-context-cleared':
      case 'team/member-session-renewed':
      case 'team/member-session-rolled-over':
      case 'team/member-updated':
      case 'team/member-model-scheduled':
      case 'team/member-capability-changed':
      case 'team/member-removed':
        return this.memberWorkspaceScopes(operation.data.member.memberId)
      case 'team/member-interrupt-recorded':
        return this.memberWorkspaceScopes(operation.data.interrupt.memberId)
      case 'team/member-interrupt-resolved':
        return this.memberWorkspaceScopes(operation.data.memberId)
      case 'team/member-status-changed':
      case 'team/member-free-requested':
      case 'team/member-free-decided':
        // The declared status and pending free request are visible on every
        // panel that lists the Member, but move no shared Thread projection.
        return this.memberWorkspaceScopes(operation.data.memberId)
      case 'team/member-archived':
        return this.withReleasedActivityScopes(
          this.memberWorkspaceScopes(operation.data.member.memberId),
          operation.data.tasks,
          operation.data.activities,
        )
      case 'team/member-stop-changed':
        return this.withReleasedActivityScopes(this.memberWorkspaceScopes(operation.data.member.memberId), operation.data.tasks, operation.data.activities)
      case 'team/member-workspace-joined':
        return [{ kind: 'workspace', workspaceId: operation.data.workspaceId }]
      case 'team/member-workspace-left':
        return this.withReleasedActivityScopes(
          [{ kind: 'workspace', workspaceId: operation.data.workspaceId }],
          operation.data.tasks,
          operation.data.activities,
        )
      case 'team/channel-member-added':
        return [{ kind: 'workspace', workspaceId: operation.data.workspaceId }, { kind: 'channel', channelRef: operation.data.channelRef }]
      case 'team/channel-member-removed':
        return this.withReleasedActivityScopes(
          [
            { kind: 'workspace', workspaceId: operation.data.workspaceId },
            { kind: 'channel', channelRef: operation.data.channelRef },
          ],
          operation.data.tasks,
          operation.data.activities,
        )
      case 'team/channel-archived': {
        const scopes: AgentTeamChangeScope[] = [
          { kind: 'workspace', workspaceId: operation.data.workspaceId },
          { kind: 'channel', channelRef: operation.data.channel.channelRef },
        ]
        for (const activity of operation.data.activities) scopes.push({ kind: 'thread', threadRef: activity.threadRef })
        return scopes
      }
      case 'team/message-sent':
      case 'team/thread-replied':
        return [{ kind: 'channel', channelRef: operation.data.message.channelRef }, { kind: 'thread', threadRef: operation.data.message.threadRef }]
      case 'team/message-edited':
      case 'team/message-recalled':
        return [{ kind: 'channel', channelRef: operation.data.message.channelRef }, { kind: 'thread', threadRef: operation.data.message.threadRef }]
      case 'team/thread-promoted':
        return [{ kind: 'channel', channelRef: operation.data.task.channelRef }, { kind: 'thread', threadRef: operation.data.thread.threadRef }]
      case 'team/claim-created':
      case 'team/claim-done':
      case 'team/claim-released':
        // Claim transitions change the Task's standing and therefore the
        // Members panel's workspace-scoped queue projection.
        return [{ kind: 'workspace', workspaceId: operation.data.workspaceId }, { kind: 'channel', channelRef: operation.data.task.channelRef }, { kind: 'thread', threadRef: operation.data.thread.threadRef }]
      case 'team/task-changed':
        return [{ kind: 'channel', channelRef: operation.data.task.channelRef }, { kind: 'thread', threadRef: operation.data.thread.threadRef }]
      case 'team/queue-assigned':
      case 'team/queue-amended':
      case 'team/queue-reassigned':
        // A queue is Workspace-scoped coordination state: the Agents panel's
        // queue dialog is what refetches it, and no Thread projection moves.
        return [{ kind: 'workspace', workspaceId: operation.data.workspaceId }]
      case 'team/thread-attention-changed':
        return [{ kind: 'thread', threadRef: operation.data.thread.threadRef }]
      case 'team/thread-read':
        // A read advances only the reader's private watermark; no projection
        // visible to other participants changes, so nobody is woken.
        return []
      case 'team/thread-favorite-set':
        // A favorite is the starring Human's private bookmark: no shared
        // projection moves, so nobody is woken — the client refetches the
        // favorites page on demand.
        return []
      case 'team/dm-sent':
        // DMs are durable archive deliveries even though they create no Thread.
        return [{ kind: 'workspace', workspaceId: operation.data.workspaceId }]
      case 'team/topic-published':
      case 'team/topic-subscribed':
      case 'team/topic-unsubscribed':
        return [{ kind: 'topics' }]
      case 'team/topic-events-acknowledged':
        return []
      case 'team/member-watch-started':
      case 'team/member-watch-stopped':
        // A watch is leader-private coordination state: the Workspace scope is
        // what lets the leader's own panel refetch it, and no other Member has
        // anything to re-read.
        return [{ kind: 'workspace', workspaceId: operation.data.workspaceId }]
      default:
        return assertUnhandledKind(operation)
    }
  }

  /** Members whose Inbox projection may have changed; the Host notifies only live ones. */
  affectedMembersOf(operation: AgentTeamOperation): readonly AgentTeamMemberId[] {
    if (operation.kind === 'team/topic-subscribed' || operation.kind === 'team/topic-unsubscribed'
      || operation.kind === 'team/topic-published' || operation.kind === 'team/topic-events-acknowledged'
      || operation.kind === 'team/thread-favorite-set') return []
    const members = new Set<AgentTeamMemberId>()
    const delta = this.attentionDelta(operation)
    if (delta !== undefined) {
      for (const attention of delta.attention.set) members.add(attention.memberId)
      for (const key of delta.attention.removed) members.add(key.memberId)
      for (const marker of delta.directMarkers.added) members.add(marker.memberId)
      for (const marker of delta.directMarkers.removed) members.add(marker.memberId)
      for (const marker of delta.activityMarkers.added) members.add(marker.memberId)
      for (const marker of delta.activityMarkers.removed) members.add(marker.memberId)
    }
    for (const threadRef of this.touchedThreadRefs(operation)) {
      for (const follower of this.state.attentionByThread.get(threadRef) ?? []) members.add(follower)
    }
    if (operation.kind === 'team/member-workspace-joined' || operation.kind === 'team/member-workspace-left') members.add(operation.data.memberId)
    if (operation.kind === 'team/member-watch-started') {
      members.add(operation.data.watch.leaderMemberId)
      members.add(operation.data.watch.memberId)
    }
    if (operation.kind === 'team/member-watch-stopped') {
      members.add(operation.data.leaderMemberId)
      members.add(operation.data.memberId)
    }
    if (operation.actor.kind === 'member') members.add(operation.actor.memberId)
    return [...members]
  }

  /**
   * Members that may be executing a Human Message right now: mentioned by it
   * and having read through it, so its body has already reached them. The Host
   * force-stops the running subset before an edit or recall emits its wake;
   * mention-less readers cannot be told apart from other followers, and the
   * Human itself never executes.
   */
  executorsOfMessage(messageRef: AgentTeamMessageRef): readonly AgentTeamMemberId[] {
    const message = this.state.messagesByRef.get(messageRef)
    if (message === undefined) return []
    return (this.state.mentionsByMessage.get(messageRef) ?? []).filter(memberId => {
      if (memberId === AGENT_TEAM_HUMAN_MEMBER_ID) return false
      const attention = this.attentionForFrom(this.state, memberId, message.threadRef)
      return attention !== undefined && attention.readThroughSequence >= message.sequence
    })
  }

  private touchedThreadRefs(operation: AgentTeamOperation): readonly AgentTeamThreadRef[] {
    switch (operation.kind) {
      case 'team/message-sent':
      case 'team/thread-replied':
      case 'team/message-edited':
      case 'team/message-recalled':
        return [operation.data.message.threadRef]
      case 'team/thread-promoted':
        return [operation.data.activity.threadRef]
      case 'team/claim-created':
      case 'team/claim-done':
      case 'team/claim-released':
      case 'team/task-changed':
      case 'team/thread-attention-changed':
        return [operation.data.thread.threadRef]
      case 'team/channel-member-removed':
      case 'team/channel-archived':
      case 'team/member-removed':
      case 'team/member-archived':
      case 'team/member-stop-changed':
      case 'team/member-workspace-left':
        return operation.data.activities.map(activity => activity.threadRef)
      case 'team/initialized':
      case 'team/channel-created':
      case 'team/channel-updated':
      case 'team/member-added':
      case 'team/member-workspace-joined':
      case 'team/member-suspended':
      case 'team/member-resumed':
      case 'team/member-session-restarted':
      case 'team/member-context-cleared':
      case 'team/member-session-renewed':
      case 'team/member-session-rolled-over':
      case 'team/member-updated':
      case 'team/member-model-scheduled':
      case 'team/member-capability-changed':
      case 'team/member-status-changed':
      case 'team/member-free-requested':
      case 'team/member-free-decided':
      case 'team/question-analyzed':
      case 'team/channel-member-added':
      case 'team/thread-read':
      case 'team/thread-favorite-set':
      case 'team/dm-sent':
      case 'team/topic-subscribed':
      case 'team/topic-unsubscribed':
      case 'team/topic-published':
      case 'team/topic-events-acknowledged':
      case 'team/member-interrupt-recorded':
      case 'team/member-interrupt-resolved':
      case 'team/member-watch-started':
      case 'team/member-watch-stopped':
      case 'team/queue-assigned':
      case 'team/queue-amended':
      case 'team/queue-reassigned':
        return []
      default:
        return assertUnhandledKind(operation)
    }
  }

  private replay(): void {
    const records = this.sortedRecords()
    this.validateRecords(records)
    for (const [, operation] of records) this.apply(operation)
  }

  private validateRecords(records: readonly [AgentTeamOperationId, AgentTeamOperation][]): void {
    const projection = emptyProjection()
    const operationIds = new Set<AgentTeamOperationId>()
    const requestIds = new Set<AgentTeamRequestId>()
    const refs = new Set<string>()
    let previous: AgentTeamOperationId | null = null
    for (const [index, [key, operation]] of records.entries()) {
      const sequence = index + 1
      if (key !== operation.operationId) throw new Error(`agent-team operation key '${key}' differs from record id '${operation.operationId}'`)
      if (operation.sequence !== sequence) throw new Error(`agent-team ledger expected sequence ${sequence}, found ${operation.sequence}`)
      if (operation.previousOperationId !== previous) throw new Error(`agent-team operation ${sequence} has a broken previous-operation link`)
      if (operationIds.has(operation.operationId)) throw new Error(`agent-team ledger repeats operation id '${operation.operationId}'`)
      if (requestIds.has(operation.requestId)) throw new Error(`agent-team ledger repeats request id '${operation.requestId}'`)
      if (sequence === 1) this.assertInitializationRecord(operation)
      else this.validateOperation(operation, projection, refs)
      this.applyTo(projection, operation)
      operationIds.add(operation.operationId)
      requestIds.add(operation.requestId)
      previous = operation.operationId
    }
  }

  private validateOperation(operation: AgentTeamOperation, projection: Projection, refs: Set<string>): void {
    const human = projection.ordered[0]
    if (human === undefined || human.kind !== 'team/initialized') throw new Error('agent-team ledger has no Human Member')
    const humanMemberId = human.data.humanMemberId
    const assertHuman = (): void => {
      // memberId is the durable Human authority; the handle is display-only
      // and may carry a configured name (old records carry the historic
      // literal), so replay never judges it here.
      if (operation.actor.kind !== 'human' || operation.actor.memberId !== humanMemberId) {
        throw new Error(`agent-team operation ${operation.sequence} has invalid Human authority`)
      }
    }
    const assertMember = (): AgentTeamAgentMember => {
      if (operation.actor.kind !== 'member') throw new Error(`agent-team operation ${operation.sequence} requires Member authority`)
      const member = projection.members.get(operation.actor.memberId)
      if (member === undefined || member.state !== 'enabled' || member.handle !== operation.actor.handle) {
        throw new Error(`agent-team operation ${operation.sequence} has invalid Member authority`)
      }
      return member
    }
    const assertAssistant = (): void => {
      if (operation.actor.kind !== 'assistant' || operation.actor.memberId !== AGENT_TEAM_ASSISTANT_MEMBER_ID) {
        throw new Error(`agent-team operation ${operation.sequence} has invalid Team Assistant authority`)
      }
    }
    if (operation.kind === 'team/initialized') throw new Error('agent-team initialization must be first')
    if (operation.kind === 'team/channel-created') {
      assertHuman()
      const { channel, memberIds } = operation.data
      if (projection.channels.has(channel.channelRef) || channel.createdAtSequence !== operation.sequence || channel.workspaceId !== operation.data.workspaceId) throw new Error('invalid Channel creation')
      this.addRef(refs, channel.channelRef)
      const unique = new Set(memberIds)
      if (unique.size !== memberIds.length) throw new Error('invalid initial Channel members')
      for (const memberId of memberIds) {
        const member = projection.members.get(memberId)
        if (member === undefined || !this.participatesInFrom(projection, member.memberId, channel.workspaceId) || member.state !== 'enabled') throw new Error('invalid initial Channel Member')
      }
      return
    }
    if (operation.kind === 'team/member-added') {
      assertHuman()
      const { member, channelRefs } = operation.data
      if (projection.members.has(member.memberId) || new Set(channelRefs).size !== channelRefs.length) throw new Error('invalid Member creation')
      this.addRef(refs, member.memberId)
      for (const channelRef of channelRefs) {
        const channel = projection.channels.get(channelRef)
        if (channel === undefined || channel.workspaceId !== member.workspaceId) throw new Error('invalid initial Member Channel')
      }
      return
    }
    if (operation.kind === 'team/member-suspended' || operation.kind === 'team/member-resumed') {
      assertHuman()
      const prior = projection.members.get(operation.data.member.memberId)
      const expected = operation.kind === 'team/member-suspended' ? 'enabled' : 'suspended'
      const next = operation.kind === 'team/member-suspended' ? 'suspended' : 'enabled'
      if (prior === undefined || prior.state !== expected || operation.data.member.state !== next || !this.sameMemberIdentity(prior, operation.data.member)) throw new Error('invalid Member lifecycle transition')
      return
    }
    if (operation.kind === 'team/member-stop-changed') {
      assertHuman()
      const prior = projection.members.get(operation.data.member.memberId)
      const next = operation.data.member
      if (prior === undefined || prior.state !== 'enabled' || next.state !== 'enabled' || !this.assertValidMemberStopTransition(prior, next)) throw new Error('invalid Member stop transition')
      const threadRefs = next.stopState?.phase === 'stopped' ? new Set(operation.data.threads.map(thread => thread.threadRef)) : new Set<AgentTeamThreadRef>()
      this.validateReleaseCleanup(operation.data, projection, prior.memberId, threadRefs, operation.sequence, refs)
      return
    }
    if (operation.kind === 'team/member-session-restarted') {
      assertHuman()
      const prior = projection.members.get(operation.data.member.memberId)
      // The restart records the unchanged Member: same identity, still enabled.
      if (prior === undefined || prior.state !== 'enabled' || !this.sameMemberIdentity(prior, operation.data.member)) throw new Error('invalid Member restart')
      return
    }
    if (operation.kind === 'team/member-context-cleared') {
      assertHuman()
      const prior = projection.members.get(operation.data.member.memberId)
      // Legacy in-place clear: the recorded Member is unchanged, and the
      // projection deliberately does not change either.
      if (prior === undefined || prior.state !== 'enabled' || !this.sameMemberIdentity(prior, operation.data.member)) throw new Error('invalid Member context clear')
      return
    }
    if (operation.kind === 'team/member-session-renewed') {
      assertHuman()
      const prior = projection.members.get(operation.data.member.memberId)
      // The renewal moves exactly the sessionId: the prior Member must be
      // enabled on the recorded previous Session, and every other fact must
      // carry over unchanged.
      if (prior === undefined || prior.state !== 'enabled'
        || prior.sessionId !== operation.data.previousSessionId
        || operation.data.member.sessionId === operation.data.previousSessionId
        || !this.sameMemberFacts(prior, operation.data.member)) throw new Error('invalid Member session renewal')
      return
    }
    if (operation.kind === 'team/member-session-rolled-over') {
      // The rollover's business actor is the calling Member itself; the Host
      // only executes the recorded transition. Authorization is self-scoped:
      // the actor must be the enabled target Member on its currently bound
      // Session, and the recorded transition moves exactly the sessionId.
      const actorMember = assertMember()
      const prior = projection.members.get(operation.data.member.memberId)
      if (actorMember.memberId !== operation.data.member.memberId) throw new Error('rolled-over Member must match its actor')
      if (prior === undefined || prior.state !== 'enabled'
        || prior.sessionId !== operation.data.previousSessionId
        || operation.data.member.sessionId !== operation.data.newSessionId
        || operation.data.member.sessionId === operation.data.previousSessionId
        || !this.sameMemberFacts(prior, operation.data.member)) throw new Error('invalid Member session rollover')
      if (operation.data.sourceSessionId !== undefined && operation.data.sourceThroughSeq === undefined) throw new Error('rolled-over checkpoint seed requires a through sequence')
      if (operation.data.sourceThroughSeq !== undefined && operation.data.sourceSessionId === undefined) throw new Error('rolled-over through sequence requires a source Session')
      if ((operation.data.checkpointRef !== undefined) !== (operation.data.sourceSessionId !== undefined)) throw new Error('rolled-over checkpoint fields must appear together')
      return
    }
    if (operation.kind === 'team/member-interrupt-recorded') {
      // Self-scoped like the rollover: only the Member itself can pin its
      // interrupted session, and only while it runs in the pinned Session.
      const actorMember = assertMember()
      const { workspaceId, interrupt } = operation.data
      if (actorMember.memberId !== interrupt.memberId) throw new Error('interrupted Member must be the actor')
      if (interrupt.recordedSequence !== operation.sequence || interrupt.recordedAt !== operation.occurredAt) throw new Error('invalid interrupt recording stamping')
      if (!this.participatesInFrom(projection, interrupt.memberId, workspaceId) || interrupt.workspaceId !== workspaceId) throw new Error('invalid interrupt recording Workspace')
      const prior = projection.members.get(interrupt.memberId)
      if (prior === undefined || prior.state !== 'enabled' || prior.sessionId !== interrupt.sessionId) throw new Error('invalid interrupt recording Session binding')
      if (interrupt.label.trim() !== interrupt.label || interrupt.label === ''
        || interrupt.incompleteState.trim() !== interrupt.incompleteState || interrupt.incompleteState === '') throw new Error('invalid interrupt description')
      if (interrupt.taskRef !== undefined) {
        const task = projection.tasks.get(interrupt.taskRef)
        if (task === undefined) throw new Error('interrupt names an unknown Task')
        if (interrupt.threadRef !== undefined && task.threadRef !== interrupt.threadRef) throw new Error('interrupt Task and Thread disagree')
      }
      if (interrupt.threadRef !== undefined && !projection.threads.has(interrupt.threadRef)) throw new Error('interrupt names an unknown Thread')
      this.addRef(refs, interrupt.interruptRef)
      if (projection.interrupts.has(interrupt.interruptRef)) throw new Error('interrupt recording repeats a pending ref')
      const pending = projection.interruptsByMember.get(interrupt.memberId) ?? []
      if (pending.length >= MAX_PENDING_INTERRUPTS) throw new Error('interrupt recording exceeds the pending stack')
      if (pending.some(ref => projection.interrupts.get(ref)?.checkpointRef === interrupt.checkpointRef)) throw new Error('interrupt recording re-pins a pending checkpoint')
      return
    }
    if (operation.kind === 'team/member-interrupt-resolved') {
      const { interruptRef, memberId, workspaceId } = operation.data
      const pending = projection.interrupts.get(interruptRef)
      if (pending === undefined) throw new Error('interrupt resolution names no pending entry')
      if (pending.memberId !== memberId || pending.workspaceId !== workspaceId) throw new Error('interrupt resolution names another Member')
      if (operation.actor.kind === 'member') {
        const actorMember = assertMember()
        if (actorMember.memberId !== memberId) throw new Error('interrupt resolution actor must be the owning Member')
      } else {
        assertHuman()
      }
      return
    }
    if (operation.kind === 'team/channel-updated') {
      assertHuman()
      const prior = projection.channels.get(operation.data.channel.channelRef)
      if (prior === undefined || prior.workspaceId !== operation.data.workspaceId
        || operation.data.channel.workspaceId !== prior.workspaceId || operation.data.channel.createdAtSequence !== prior.createdAtSequence
        || operation.data.channel.state !== prior.state) {
        throw new Error('invalid Channel update')
      }
      return
    }
    if (operation.kind === 'team/member-updated') {
      assertHuman()
      const prior = projection.members.get(operation.data.member.memberId)
      if (prior === undefined || prior.state === 'inactive' || prior.state === 'archived' || operation.data.member.state !== prior.state
        || operation.data.member.sessionId !== prior.sessionId || operation.data.member.workspaceId !== prior.workspaceId
        || operation.data.member.presetId !== prior.presetId
        || operation.data.member.privateMemoryPath !== prior.privateMemoryPath) throw new Error('invalid Member update')
      // The renamed handle must stay unique among the live Members sharing any Workspace participation.
      const normalized = operation.data.member.handle.normalize('NFKC').trim().toLowerCase()
      for (const other of projection.members.values()) {
        if (other.memberId !== prior.memberId && other.state !== 'inactive' && this.participationOverlapFrom(projection, other.memberId, prior.memberId)
          && other.handle.normalize('NFKC').trim().toLowerCase() === normalized) throw new Error('invalid Member update handle')
      }
      // Replay-time human collision uses the Host-synced runtime name; the
      // default keeps old ledgers (written before configurable names) valid.
      // A stored rename that now collides fails replay loudly rather than
      // silently forking the @ namespace, so the operator renames first.
      if (normalized === this.humanHandle.normalize('NFKC').trim().toLowerCase()) throw new Error('invalid Member update handle')
      return
    }
    if (operation.kind === 'team/member-model-scheduled') {
      assertHuman()
      const prior = projection.members.get(operation.data.member.memberId)
      if (prior === undefined || prior.state !== 'enabled' || operation.data.member.state !== prior.state) throw new Error('invalid Member schedule update')
      // The schedule operation moves exactly one field. Everything else in
      // the snapshot must equal the prior Member, so a ledger can never
      // smuggle a Human edit (handle, pin, prompt…) inside a monitor write.
      const { scheduledModel: _priorScheduled, ...priorRest } = prior
      const { scheduledModel: _nextScheduled, ...nextRest } = operation.data.member
      if (!isDeepStrictEqual(priorRest, nextRest)) throw new Error('invalid Member schedule update')
      return
    }
    if (operation.kind === 'team/member-capability-changed') {
      // The Human edit and the delegated automatic assessment ride the Human
      // actor; the Leader's own `team_rate` write rides the Leader's member
      // actor — resolved against the same replay projection the write ran on.
      if (operation.actor.kind === 'human') assertHuman()
      else {
        assertMember()
        const leader = projection.members.get(operation.actor.memberId)
        if (leader === undefined || leader.leader !== true || leader.state !== 'enabled') throw new Error('invalid Member capability update')
      }
      const prior = projection.members.get(operation.data.member.memberId)
      if (prior === undefined || prior.state !== 'enabled' || operation.data.member.state !== prior.state) throw new Error('invalid Member capability update')
      // The rating operation moves exactly one field; a leader cannot rate
      // itself, and a ledger can never smuggle another edit inside the write.
      const { capabilityScore: _priorScore, ...priorRest } = prior
      const { capabilityScore: _nextScore, ...nextRest } = operation.data.member
      if (!isDeepStrictEqual(priorRest, nextRest)) throw new Error('invalid Member capability update')
      if (operation.actor.kind === 'member' && operation.actor.memberId === prior.memberId) throw new Error('invalid Member capability update')
      return
    }
    if (operation.kind === 'team/member-status-changed') {
      // The status actor is the Member itself: its own `team_set_status` call,
      // or the Host's delivery automation committing `working` under the
      // recipient's member authority. `working` is never requestable, the
      // actor must be the Member the status moves, and the recorded previous
      // must match the replay projection's declared state at that instant.
      const member = assertMember()
      if (member.memberId !== operation.data.memberId) throw new Error('invalid Member status change')
      if (!this.participatesInFrom(projection, operation.data.memberId, operation.data.workspaceId)) throw new Error('invalid Member status change')
      if (operation.data.status !== 'working' && !(AGENT_TEAM_SELF_STATUSES as readonly string[]).includes(operation.data.status)) throw new Error('invalid Member status change')
      if (agentTeamWorkStatusOf(member) !== operation.data.previous) throw new Error('invalid Member status change')
      return
    }
    if (operation.kind === 'team/member-free-requested') {
      const member = assertMember()
      if (member.memberId !== operation.data.memberId) throw new Error('invalid Member free request')
      if (!this.participatesInFrom(projection, operation.data.memberId, operation.data.workspaceId)) throw new Error('invalid Member free request')
      if (member.freeRequest !== undefined) throw new Error('invalid Member free request')
      if (agentTeamWorkStatusOf(member) === 'free') throw new Error('invalid Member free request')
      if (agentTeamWorkStatusOf(member) !== operation.data.previous) throw new Error('invalid Member free request')
      if (operation.data.requestedAt !== operation.occurredAt) throw new Error('invalid Member free request')
      return
    }
    if (operation.kind === 'team/member-free-decided') {
      if (operation.actor.kind === 'human') assertHuman()
      else if (!this.participatesInFrom(projection, operation.actor.memberId, operation.data.workspaceId)
        || assertMember().leader !== true) throw new Error('invalid Member free decision')
      const target = projection.members.get(operation.data.memberId)
      if (target === undefined || target.state !== 'enabled') throw new Error('invalid Member free decision')
      if (!this.participatesInFrom(projection, operation.data.memberId, operation.data.workspaceId)) throw new Error('invalid Member free decision')
      if (operation.data.decision !== 'granted' && operation.data.decision !== 'denied') throw new Error('invalid Member free decision')
      if (target.freeRequest === undefined || target.freeRequest.requestedAt !== operation.data.requestedAt) throw new Error('invalid Member free decision')
      if (agentTeamWorkStatusOf(target) !== operation.data.previous) throw new Error('invalid Member free decision')
      return
    }
    if (operation.kind === 'team/question-analyzed') {
      assertHuman()
      const message = projection.messagesByRef.get(operation.data.messageRef)
      if (message === undefined || message.sender !== AGENT_TEAM_HUMAN_MEMBER_ID || message.threadRef !== operation.data.threadRef) throw new Error('invalid question analysis')
      const channel = projection.channels.get(message.channelRef)
      if (channel === undefined || channel.workspaceId !== operation.data.workspaceId) throw new Error('invalid question analysis')
      for (const entry of operation.data.similar) {
        const past = projection.messagesByRef.get(entry.messageRef)
        if (past === undefined || past.sender !== AGENT_TEAM_HUMAN_MEMBER_ID || past.sequence >= message.sequence) throw new Error('invalid question analysis')
      }
      return
    }
    if (operation.kind === 'team/channel-member-added') {
      assertHuman()
      const channel = projection.channels.get(operation.data.channelRef)
      const member = projection.members.get(operation.data.memberId)
      if (channel === undefined || member === undefined || !this.participatesInFrom(projection, member.memberId, channel.workspaceId) || operation.data.workspaceId !== channel.workspaceId || projection.memberships.get(channel.channelRef)?.has(member.memberId)) throw new Error('invalid Channel membership')
      return
    }
    if (operation.kind === 'team/channel-member-removed') {
      assertHuman()
      const channel = projection.channels.get(operation.data.channelRef)
      const member = projection.members.get(operation.data.memberId)
      if (channel === undefined || member === undefined || operation.data.workspaceId !== channel.workspaceId
        || !this.participatesInFrom(projection, member.memberId, channel.workspaceId) || !projection.memberships.get(channel.channelRef)?.has(member.memberId)) throw new Error('invalid Channel membership removal')
      const threadRefs = new Set([...projection.threads.keys()].filter(threadRef => this.channelRefForThreadFrom(projection, threadRef) === channel.channelRef))
      this.validateReleaseCleanup(operation.data, projection, member.memberId, threadRefs, operation.sequence, refs)
      return
    }
    if (operation.kind === 'team/member-workspace-joined') {
      assertHuman()
      const member = projection.members.get(operation.data.memberId)
      if (member === undefined || member.state === 'inactive' || member.state === 'archived'
        || this.participatesInFrom(projection, member.memberId, operation.data.workspaceId)) throw new Error('invalid Workspace join')
      this.assertHandleAvailableFrom(projection, operation.data.workspaceId, member.handle)
      return
    }
    if (operation.kind === 'team/member-workspace-left') {
      assertHuman()
      const member = projection.members.get(operation.data.memberId)
      if (member === undefined || member.state === 'inactive' || member.state === 'archived'
        || operation.data.workspaceId === member.workspaceId
        || !this.participatesInFrom(projection, member.memberId, operation.data.workspaceId)) throw new Error('invalid Workspace leave')
      const threadRefs = this.workspaceThreadRefsFrom(projection, operation.data.workspaceId)
      this.validateReleaseCleanup(operation.data, projection, member.memberId, threadRefs, operation.sequence, refs)
      return
    }
    if (operation.kind === 'team/channel-archived') {
      assertHuman()
      const prior = projection.channels.get(operation.data.channel.channelRef)
      if (prior === undefined || prior.state !== 'active' || operation.data.channel.state !== 'archived'
        || operation.data.channel.workspaceId !== prior.workspaceId || operation.data.workspaceId !== prior.workspaceId
        || operation.data.channel.name !== prior.name || operation.data.channel.description !== prior.description
        || operation.data.channel.createdAtSequence !== prior.createdAtSequence) throw new Error('invalid Channel archival')
      const threadRefs = new Set([...projection.threads.keys()].filter(threadRef => this.channelRefForThreadFrom(projection, threadRef) === prior.channelRef))
      this.validateReleaseCleanup(operation.data, projection, undefined, threadRefs, operation.sequence, refs)
      return
    }
    if (operation.kind === 'team/member-removed') {
      assertHuman()
      const prior = projection.members.get(operation.data.member.memberId)
      if (prior === undefined || prior.state === 'inactive' || operation.data.member.state !== 'inactive' || !this.sameMemberIdentity(prior, operation.data.member)) throw new Error('invalid Member removal')
      const threadRefs = new Set(projection.threads.keys())
      this.validateReleaseCleanup(operation.data, projection, prior.memberId, threadRefs, operation.sequence, refs)
      return
    }
    if (operation.kind === 'team/member-archived') {
      assertHuman()
      const prior = projection.members.get(operation.data.member.memberId)
      if (prior === undefined || (prior.state !== 'enabled' && prior.state !== 'suspended') || operation.data.member.state !== 'archived' || !this.sameMemberIdentity(prior, operation.data.member)) throw new Error('invalid Member archival')
      const threadRefs = new Set(projection.threads.keys())
      this.validateReleaseCleanup(operation.data, projection, prior.memberId, threadRefs, operation.sequence, refs)
      return
    }
    if (operation.kind === 'team/thread-attention-changed') {
      const actor = operation.actor.kind === 'member' ? assertMember() : (assertHuman(), undefined)
      if (operation.data.memberId !== operation.actor.memberId) throw new Error('Attention operation has wrong actor')
      const thread = projection.threads.get(operation.data.thread.threadRef)
      const task = operation.data.task
      const currentTask = thread?.taskRef === undefined ? undefined : projection.tasks.get(thread.taskRef)
      const channelRef = thread === undefined ? undefined : this.channelRefForThreadFrom(projection, thread.threadRef)
      if (thread === undefined || channelRef === undefined || !this.sameThread(thread, operation.data.thread)
        || (task === undefined ? currentTask !== undefined : currentTask === undefined || !this.sameTask(currentTask, task) || thread.taskRef !== task.taskRef)
        || (actor !== undefined && !projection.memberships.get(channelRef)?.has(actor.memberId))) throw new Error('invalid Attention operation')
      const current = this.attentionForFrom(projection, operation.data.memberId, thread.threadRef)
      if ((operation.data.action === 'follow' && (task?.resolution === 'closed' || current !== undefined))
        || (operation.data.action === 'unfollow' && (current === undefined || (task !== undefined && this.hasActiveClaimFrom(projection, operation.data.memberId, task.taskRef))))) {
        throw new Error('invalid Attention transition')
      }
      const expected = operation.data.action === 'follow'
        ? this.inboxDelta([this.followAttentionFrom(projection, operation.data.memberId, thread.threadRef)])
        : this.inboxDelta([], [{ memberId: operation.data.memberId, threadRef: thread.threadRef }], [], this.directMarkersForFrom(projection, operation.data.memberId, thread.threadRef))
      if (!isDeepStrictEqual(operation.data.inbox, expected)) throw new Error('invalid Attention projection')
      this.validateInboxDelta(operation.data.inbox, projection, refs)
      return
    }
    if (operation.kind === 'team/thread-read') {
      if (operation.actor.kind === 'member') assertMember(); else assertHuman()
      const data = operation.data
      if (data.memberId !== operation.actor.memberId) throw new Error('Thread read has wrong actor')
      const target = threadReadTargetOf(data)
      if (isThreadReadSnapshot(data)) {
        // The pre-receipt form froze the whole picture, so its expected value
        // is re-derived the same way it was written: from this record's prior
        // projection only, never from the live one. That shape stays frozen —
        // a field added after it, like the orientation count, is not compared
        // here, because no stored legacy record carries it and inventing one
        // would reject every upgrade of a ledger written before the field.
        const expected = this.prepareReadFrom(projection, data.memberId, data.workspaceId, target)
        const expectedData = Object.freeze({ workspaceId: data.workspaceId, memberId: data.memberId,
          ...(expected.task === undefined ? {} : { task: expected.task }), thread: expected.thread, claims: expected.claims, anchor: expected.anchor,
          anchorMentions: expected.anchorMentions, facts: expected.facts,
          readThroughSequence: expected.readThroughSequence, remainingUnreadCount: expected.remainingUnreadCount,
          ...(expected.attention === undefined ? {} : { attention: expected.attention }), inbox: expected.inbox })
        if (!isDeepStrictEqual(data, expectedData)) throw new Error('invalid Thread read projection')
      } else {
        // A receipt claims progress and its Inbox delta, nothing else, so the
        // independent derivation stops there too: the picture and the unread
        // count left behind are projection state a replay re-derives for the
        // surfaces that need them, not content of this record. The Task ref is
        // derived rather than copied back, so a Task Thread read cannot drop
        // the Task it belongs to and shrink its own claim unchecked.
        const expected = this.prepareReadReceiptFrom(projection, data.memberId, data.workspaceId, target)
        const expectedData = Object.freeze({ workspaceId: data.workspaceId, memberId: data.memberId, threadRef: data.threadRef,
          ...(expected.task === undefined ? {} : { taskRef: expected.task.taskRef }),
          readThroughSequence: expected.readThroughSequence, inbox: expected.inbox })
        if (!isDeepStrictEqual(data, expectedData)) throw new Error('invalid Thread read receipt')
      }
      this.validateInboxDelta(data.inbox, projection, refs)
      return
    }
    if (operation.kind === 'team/thread-favorite-set') {
      assertHuman()
      const data = operation.data
      if (data.memberId !== operation.actor.memberId) throw new Error('Thread favorite has wrong actor')
      const thread = projection.threads.get(data.threadRef)
      const channelRef = thread === undefined ? undefined : this.channelRefForThreadFrom(projection, data.threadRef)
      const channel = channelRef === undefined ? undefined : projection.channels.get(channelRef)
      if (thread === undefined || channelRef === undefined || channel === undefined
        || channel.workspaceId !== data.workspaceId) throw new Error('invalid Thread favorite target')
      // A committed favorite only ever flips state: starring requires the
      // Thread to be unstarred at this record's prior projection, and an
      // un-star requires the mark to exist. A no-op toggle commits nothing.
      const priorMark = projection.threadFavorites.get(data.memberId)?.get(data.threadRef)
      if (data.favorite ? priorMark !== undefined : priorMark === undefined) throw new Error('invalid Thread favorite transition')
      return
    }
    if (operation.kind === 'team/thread-promoted') {
      assertHuman()
      const { activity, task, thread } = operation.data
      const priorThread = projection.threads.get(thread.threadRef)
      const channelRef = priorThread === undefined ? undefined : this.channelRefForThreadFrom(projection, thread.threadRef)
      if (priorThread === undefined || priorThread.taskRef !== undefined || projection.tasks.has(task.taskRef)
        || channelRef === undefined || task.channelRef !== channelRef
        || projection.channels.get(channelRef)?.workspaceId !== operation.data.workspaceId
        || operation.data.baseRevision !== priorThread.revision
        || task.status !== 'todo' || task.resolution !== 'open'
        || thread.revision !== operation.sequence || task.threadRef !== thread.threadRef || thread.taskRef !== task.taskRef
        || !this.sameThread(thread, { ...priorThread, taskRef: task.taskRef, revision: operation.sequence })
        || activity.kind !== 'promote' || activity.sequence !== operation.sequence || activity.actor !== operation.actor.memberId
        || activity.taskRef !== task.taskRef || activity.threadRef !== thread.threadRef) throw new Error('invalid Thread promotion')
      this.addRef(refs, task.taskRef)
      this.addRef(refs, activity.activityRef)
      const expectedInbox = this.promoteThreadInboxFrom(projection, activity, thread.threadRef)
      if (!isDeepStrictEqual(operation.data.inbox, expectedInbox)) throw new Error('invalid Promotion inbox projection')
      this.validateInboxDelta(operation.data.inbox, projection, refs, [], [], [activity])
      return
    }
    if (operation.kind === 'team/message-sent' || operation.kind === 'team/thread-replied') {
      // A Member sender must clear its Channel membership; the Human and the
      // Team Assistant speak across Channels without one.
      const actor = operation.actor.kind === 'member' ? assertMember()
        : operation.actor.kind === 'assistant' ? (assertAssistant(), undefined)
        : (assertHuman(), undefined)
      const { message, task, thread } = operation.data
      const channel = projection.channels.get(message.channelRef)
      if (channel === undefined || channel.workspaceId !== operation.data.workspaceId || message.sender !== operation.actor.memberId
        || message.sequence !== operation.sequence || thread.revision !== operation.sequence
        || message.threadRef !== thread.threadRef
        || (task === undefined ? message.taskRef !== undefined || thread.taskRef !== undefined
          : message.taskRef !== task.taskRef || thread.taskRef !== task.taskRef || task.threadRef !== thread.threadRef || task.channelRef !== channel.channelRef)
        || (actor !== undefined && !projection.memberships.get(channel.channelRef)?.has(actor.memberId))) throw new Error('invalid Message operation')
      if (operation.kind === 'team/message-sent') {
        if (!message.topLevel || projection.threads.has(thread.threadRef) || (task !== undefined && projection.tasks.has(task.taskRef))) {
          throw new Error('invalid top-level Message operation')
        }
        this.addRef(refs, thread.threadRef)
        if (task !== undefined) this.addRef(refs, task.taskRef)
      } else {
        const priorThread = projection.threads.get(thread.threadRef)
        const priorTask = task === undefined ? undefined : projection.tasks.get(task.taskRef)
        if (message.topLevel || priorThread === undefined || operation.data.baseRevision !== priorThread.revision
          || priorThread.taskRef !== thread.taskRef
          || (task === undefined ? priorTask !== undefined : priorTask === undefined || !this.sameTask(priorTask, task))) {
          throw new Error('invalid Thread reply')
        }
      }
      this.addRef(refs, message.messageRef)
      this.validateMentions(operation.data.mentions, message, projection)
      this.validateMentionRedirects(operation, projection)
      this.validateInboxDelta(operation.data.inbox, projection, refs, [thread.threadRef], [message])
      this.validateMessageInbox(operation, projection)
      return
    }
    if (operation.kind === 'team/message-edited' || operation.kind === 'team/message-recalled') {
      assertHuman()
      const { message, thread, inbox } = operation.data
      const recalled = operation.kind === 'team/message-recalled'
      const prior = projection.messagesByRef.get(message.messageRef)
      const priorThread = projection.threads.get(thread.threadRef)
      const channel = projection.channels.get(message.channelRef)
      if (prior === undefined || priorThread === undefined || channel === undefined) {
        throw new Error(recalled ? 'invalid Message recall' : 'invalid Message edit')
      }
      // The snapshot must be exactly the prior Message with only the Human
      // correction applied — the new body for an edit, the recall stamp (the
      // operation's own instant) for a recall. Anything else that moved is a
      // forged or drifted record, and no new entity refs are minted here.
      const expectedMessage = recalled ? { ...prior, recalledAt: operation.occurredAt } : { ...prior, body: message.body }
      if (channel.workspaceId !== operation.data.workspaceId || channel.state === 'archived'
        || prior.sender !== humanMemberId || prior.recalledAt !== undefined
        || !isDeepStrictEqual(message, expectedMessage)
        || (recalled ? message.body !== prior.body : message.body === prior.body)
        || thread.threadRef !== prior.threadRef || !isDeepStrictEqual(thread, { ...priorThread, revision: operation.sequence })
        || (recalled && operation.data.mode === 'deleted'
          && projection.anchorByThread.get(prior.threadRef)?.messageRef === prior.messageRef)) {
        throw new Error(recalled ? 'invalid Message recall' : 'invalid Message edit')
      }
      const expectedInbox = recalled ? this.recallCleanupDeltaFrom(projection, prior) : this.editRedeliveryDeltaFrom(projection, prior)
      if (!isDeepStrictEqual(inbox, expectedInbox)) throw new Error(recalled ? 'invalid recall inbox projection' : 'invalid edit inbox projection')
      this.validateInboxDelta(inbox, projection, refs)
      return
    }
    if (operation.kind === 'team/claim-created' || operation.kind === 'team/claim-done' || operation.kind === 'team/claim-released') {
      const actor = operation.actor.kind === 'member' ? assertMember() : (assertHuman(), undefined)
      const { task, thread, claim, activity } = operation.data
      const priorTask = projection.tasks.get(task.taskRef)
      const priorThread = projection.threads.get(thread.threadRef)
      if (priorTask === undefined || priorThread === undefined || priorThread.revision !== operation.data.baseRevision
        || !this.sameTaskIdentity(priorTask, task) || task.threadRef !== thread.threadRef || task.taskRef !== thread.taskRef
        || thread.revision !== operation.sequence || activity.sequence !== operation.sequence || activity.actor !== operation.actor.memberId
        || activity.taskRef !== task.taskRef || activity.threadRef !== thread.threadRef || activity.claimRef !== claim.claimRef
        || (actor !== undefined && !projection.memberships.get(task.channelRef)?.has(actor.memberId))) throw new Error('invalid Claim operation')
      const creates = operation.kind === 'team/claim-created'
      const expectedKind = creates ? 'claim' : operation.kind === 'team/claim-done' ? 'done' : 'release'
      if (activity.kind !== expectedKind || claim.taskRef !== task.taskRef || claim.threadRef !== thread.threadRef) throw new Error('invalid Claim activity')
      if (operation.actor.kind !== 'member') throw new Error('invalid Claim authority')
      if ((creates && projection.claims.has(claim.claimRef))
        || (creates && claim.owner !== operation.actor.memberId) || (creates && claim.state !== 'active')) throw new Error('invalid Claim creation')
      const previousClaim = projection.claims.get(claim.claimRef)
      if (!creates && (previousClaim === undefined || previousClaim.state !== 'active' || !this.sameClaimIdentity(previousClaim, claim)
        || (operation.actor.kind === 'member' && previousClaim.owner !== operation.actor.memberId)
        || claim.state !== (operation.kind === 'team/claim-done' ? 'done' : 'released'))) throw new Error('invalid Claim transition')
      if (task.status !== this.deriveResolvedTaskStatus(task, new Map(projection.claims).set(claim.claimRef, claim).values())) throw new Error('invalid Claim Task status')
      this.addRef(refs, activity.activityRef)
      if (creates) this.addRef(refs, claim.claimRef)
      const expectedInbox = creates && !this.isFollowingFrom(projection, thread.threadRef, operation.actor.memberId)
        ? this.inboxDelta([this.startAttention(operation.actor.memberId, thread.threadRef, operation.sequence)])
        : this.inboxDelta()
      if (!isDeepStrictEqual(operation.data.inbox, expectedInbox)) throw new Error('invalid Claim inbox projection')
      this.validateInboxDelta(operation.data.inbox, projection, refs)
      return
    }
    if (operation.kind === 'team/task-changed') {
      assertHuman()
      const { task, thread, activity } = operation.data
      const priorTask = projection.tasks.get(task.taskRef)
      const priorThread = projection.threads.get(thread.threadRef)
      if (priorTask === undefined || priorThread === undefined || priorThread.revision !== operation.data.baseRevision
        || task.threadRef !== thread.threadRef || !this.sameThread(thread, { ...priorThread, revision: operation.sequence })
        || activity.sequence !== operation.sequence || activity.actor !== operation.actor.memberId
        || activity.taskRef !== task.taskRef || activity.threadRef !== thread.threadRef) throw new Error('invalid Task operation')
      const expectedResolution = activity.kind === 'accept' ? 'accepted' : activity.kind === 'close' ? 'closed' : 'open'
      const expectedStatus = expectedResolution === 'accepted' ? 'done' : expectedResolution === 'closed' ? 'closed'
        : this.deriveTaskStatus(task.taskRef, operation.data.claims)
      const expectedCompletedClaimRefs = operation.data.claims
        .filter(claim => projection.claims.get(claim.claimRef)?.state === 'active' && claim.state === 'done')
        .map(claim => claim.claimRef)
      // New-shape accepts carry the acceptance discriminator: every done
      // Claim at commit time, sorted. Legacy accepts predate it; the
      // recorded wake semantics for them stay completed-only (the old rule)
      // so every existing ledger replays unchanged.
      const expectedAcceptedClaimRefs = operation.data.claims
        .filter(claim => claim.state === 'done')
        .map(claim => claim.claimRef)
        .sort((left, right) => left.localeCompare(right))
      if (task.resolution !== expectedResolution || task.status !== expectedStatus
        || (activity.kind !== 'close' && activity.releasedClaimRefs !== undefined)
        || (activity.kind !== 'accept' && activity.completedClaimRefs !== undefined)
        || (activity.kind !== 'accept' && activity.acceptedClaimRefs !== undefined)
        || (activity.kind === 'close' && !this.sameList(activity.releasedClaimRefs ?? [], operation.data.claims
          .filter(claim => projection.claims.get(claim.claimRef)?.state === 'active' && claim.state === 'released')
          .map(claim => claim.claimRef)))
        || !this.sameList(activity.completedClaimRefs ?? [], expectedCompletedClaimRefs)
        || (activity.kind === 'accept' && activity.acceptedClaimRefs !== undefined
          && !this.sameList(activity.acceptedClaimRefs, expectedAcceptedClaimRefs))) {
        throw new Error('invalid Task state transition')
      }
      const priorClaims = [...projection.claims.values()].filter(claim => claim.taskRef === task.taskRef).sort((left, right) => left.claimRef.localeCompare(right.claimRef))
      const operationClaims = [...operation.data.claims].sort((left, right) => left.claimRef.localeCompare(right.claimRef))
      if (priorClaims.length !== operationClaims.length || priorClaims.some((claim, index) => claim.claimRef !== operationClaims[index]?.claimRef)) throw new Error('invalid Task Claim set')
      for (const claim of operationClaims) {
        const previousClaim = projection.claims.get(claim.claimRef)
        if (previousClaim === undefined || !this.sameClaimIdentity(previousClaim, claim)) throw new Error('invalid Task Claim identity')
        const legal = activity.kind === 'close'
          ? (previousClaim.state === 'active' ? claim.state === 'released' : claim.state === previousClaim.state)
          : activity.kind === 'accept'
            ? (previousClaim.state === 'active' ? claim.state === 'done' : claim.state === previousClaim.state)
            : claim.state === previousClaim.state
        if (!legal) throw new Error('invalid Task Claim transition')
      }
      this.addRef(refs, activity.activityRef)
      const expectedInbox = activity.kind === 'close'
        ? this.closeThreadInboxFrom(projection, activity, thread.threadRef)
        : activity.kind === 'reopen'
          ? this.reopenThreadInboxFrom(projection, activity, thread.threadRef)
          // Presence of the discriminator picks the wake rule: new accepts
          // wake every done owner; legacy records keep the completed-only
          // delta exactly as recorded.
          : this.acceptThreadInboxFrom(projection, activity, thread.threadRef,
            activity.acceptedClaimRefs !== undefined ? activity.acceptedClaimRefs : expectedCompletedClaimRefs)
      if (!isDeepStrictEqual(operation.data.inbox, expectedInbox)) throw new Error('invalid Task inbox projection')
      this.validateInboxDelta(operation.data.inbox, projection, refs, [], [], [activity])
      return
    }
    if (operation.kind === 'team/dm-sent') {
      const sender = assertMember()
      const recipient = projection.members.get(operation.data.recipientMemberId)
      if (recipient === undefined || !this.participatesInFrom(projection, recipient.memberId, operation.data.workspaceId)
        || recipient.state !== 'enabled' || recipient.memberId === AGENT_TEAM_HUMAN_MEMBER_ID
        || operation.data.senderMemberId !== sender.memberId
        || operation.data.recipientMemberId === sender.memberId
        || operation.data.body.trim() === '' || operation.data.body !== operation.data.body.trim()) {
        throw new Error('invalid DM operation')
      }
      return
    }
    if (operation.kind === 'team/topic-subscribed' || operation.kind === 'team/topic-unsubscribed') {
      const { memberId, topic } = operation.data
      const member = projection.members.get(memberId)
      if (operation.actor.kind === 'member') {
        const actor = assertMember()
        if (actor.memberId !== memberId) throw new Error('Topic subscription actor must match its Member')
      } else {
        assertHuman()
        if (operation.kind !== 'team/topic-unsubscribed' || member === undefined || memberId === humanMemberId || memberId === AGENT_TEAM_ASSISTANT_MEMBER_ID) throw new Error('invalid Topic subscription revocation')
      }
      if (member === undefined || (operation.kind === 'team/topic-subscribed' && member.state !== 'enabled')) throw new Error('invalid Topic subscription target')
      if (operation.kind === 'team/topic-unsubscribed' && operation.actor.kind === 'member' && member.state !== 'enabled') throw new Error('invalid Topic unsubscription authority')
      return
    }
    if (operation.kind === 'team/topic-published') {
      const publisher = assertMember()
      if (publisher.stopState?.phase === 'stopped' || !this.participatesInFrom(projection, publisher.memberId, operation.data.sourceWorkspaceId)
        || operation.data.publisherMemberId !== publisher.memberId) throw new Error('invalid Topic publisher authority')
      const expectedRecipients = [...(projection.topicSubscriptions.get(operation.data.topic)?.values() ?? [])]
        .filter(subscription => {
          const member = projection.members.get(subscription.memberId)
          return (member?.state === 'enabled' || member?.state === 'suspended') && member.sessionId !== undefined
        })
        .map(subscription => subscription.memberId)
      if (!this.sameList(operation.data.recipientMemberIds, expectedRecipients)) throw new Error('invalid Topic recipient snapshot')
      this.addRef(refs, operation.operationId as unknown as AgentTeamTopicBroadcastId)
      return
    }
    if (operation.kind === 'team/topic-events-acknowledged') {
      const member = assertMember()
      const current = projection.topicCursors.get(member.memberId) ?? 0
      if (member.memberId !== operation.data.memberId || operation.data.throughSequence < current
        || operation.data.throughSequence >= operation.sequence) throw new Error('invalid Topic acknowledgement cursor')
      return
    }
    if (operation.kind === 'team/member-watch-started') {
      // A watch is leadership authority, not membership authority: only the
      // Workspace's own leader may place one, and only over an Agent Member it
      // can actually observe.
      const leader = assertMember()
      const { watch } = operation.data
      if (leader.leader !== true || watch.leaderMemberId !== leader.memberId) throw new Error('invalid Member watch start')
      const target = projection.members.get(watch.memberId)
      if (watch.workspaceId !== operation.data.workspaceId
        || target === undefined || !this.participatesInFrom(projection, target.memberId, watch.workspaceId)
        || target.state !== 'enabled' || target.memberId === AGENT_TEAM_HUMAN_MEMBER_ID
        || target.memberId === leader.memberId
        || watch.startedSequence !== operation.sequence || watch.startedAt !== operation.occurredAt
        || !Number.isInteger(watch.intervalMinutes) || watch.intervalMinutes < MEMBER_WATCH_MIN_INTERVAL_MINUTES || watch.intervalMinutes > MEMBER_WATCH_MAX_INTERVAL_MINUTES
        || !Number.isInteger(watch.stalledMinutes) || watch.stalledMinutes < MEMBER_WATCH_MIN_STALLED_MINUTES || watch.stalledMinutes > MEMBER_WATCH_MAX_STALLED_MINUTES) {
        throw new Error('invalid Member watch start')
      }
      // A repeated pair is a retune, not a conflict: the apply step replaces the
      // slot in place, so one leader holds exactly one watch per target.
      this.addRef(refs, watch.watchRef)
      return
    }
    if (operation.kind === 'team/member-watch-stopped') {
      const leader = assertMember()
      const watch = projection.watches.get(operation.data.watchRef)
      if (leader.leader !== true || watch === undefined
        || watch.leaderMemberId !== leader.memberId
        || operation.data.leaderMemberId !== watch.leaderMemberId
        || operation.data.memberId !== watch.memberId
        || operation.data.workspaceId !== watch.workspaceId
        || (operation.data.reason !== undefined && (operation.data.reason.trim() === '' || operation.data.reason !== operation.data.reason.trim()))) {
        throw new Error('invalid Member watch stop')
      }
      return
    }
    if (operation.kind === 'team/queue-assigned' || operation.kind === 'team/queue-amended' || operation.kind === 'team/queue-reassigned') {
      // Queue authority mirrors the commit rule: the Human, or a Leader Member.
      // The target is always an enabled Agent Member of the Workspace — never
      // the Human or the Team Assistant.
      if (operation.actor.kind === 'human') assertHuman()
      else if (assertMember().leader !== true) throw new Error(`agent-team operation ${operation.sequence} requires Human or Leader queue authority`)
      const validQueueMember = (memberId: AgentTeamMemberId): void => {
        if (memberId === humanMemberId || memberId === AGENT_TEAM_ASSISTANT_MEMBER_ID) throw new Error('invalid queue member')
        const member = projection.members.get(memberId)
        if (member === undefined || member.state !== 'enabled' || !this.participatesInFrom(projection, memberId, operation.data.workspaceId)) {
          throw new Error('invalid queue member')
        }
      }
      // The standing rule replay re-derives: only a Task with no Claims is
      // queue-mutable, exactly like the commit path's `queueEntryStanding`.
      const queueStandingOf = (entry: AgentTeamQueueEntry): 'pending' | 'working' | 'awaiting' => {
        const task = projection.tasks.get(entry.taskRef)
        if (task === undefined) return 'pending'
        const status = this.deriveTaskStatus(entry.taskRef, projection.claims.values())
        if (task.resolution !== 'open') return 'pending'
        return status === 'in_progress' ? 'working' : status === 'in_review' ? 'awaiting' : 'pending'
      }
      const noteOk = (note: string | undefined): boolean =>
        note === undefined || (note !== '' && note === note.trim() && note.length <= QUEUE_NOTE_MAX_CHARS)
      if (operation.kind === 'team/queue-assigned') {
        validQueueMember(operation.data.memberId)
        const { entries, atIndex } = operation.data
        if (entries.length === 0 || entries.length > MAX_QUEUE_ASSIGN_ITEMS) throw new Error('invalid queue assignment size')
        const key = memberQueueKey(operation.data.memberId, operation.data.workspaceId)
        const queue = projection.queues.get(key) ?? []
        if (atIndex !== undefined && (!Number.isInteger(atIndex) || atIndex < 0 || atIndex > queue.length)) throw new Error('invalid queue insert position')
        if (queue.length + entries.length > MAX_QUEUE_ENTRIES) throw new Error('invalid queue assignment size')
        const seenTasks = new Set<string>()
        for (const entry of entries) {
          if (entry.addedBy !== operation.actor.memberId || entry.addedAt !== operation.occurredAt || !noteOk(entry.note)) {
            throw new Error('invalid queue entry stamping')
          }
          if (seenTasks.has(entry.taskRef)) throw new Error('invalid queue assignment Task set')
          seenTasks.add(entry.taskRef)
          this.addRef(refs, entry.entryRef)
          const task = projection.tasks.get(entry.taskRef)
          if (task === undefined || task.resolution !== 'open'
            || this.deriveTaskStatus(entry.taskRef, projection.claims.values()) !== 'todo') {
            throw new Error('invalid queue assignment Task')
          }
          const channel = projection.channels.get(task.channelRef)
          if (channel === undefined || channel.workspaceId !== operation.data.workspaceId || channel.state === 'archived'
            || !this.isChannelMemberFrom(projection, task.channelRef, operation.data.memberId)) {
            throw new Error('invalid queue assignment Channel authority')
          }
          if (projection.queueByTask.has(entry.taskRef)) throw new Error('invalid queue assignment occupancy')
        }
        return
      }
      if (operation.kind === 'team/queue-amended') {
        validQueueMember(operation.data.memberId)
        const queue = projection.queues.get(memberQueueKey(operation.data.memberId, operation.data.workspaceId))
        if (queue === undefined || queue.length === 0) throw new Error('invalid queue amend target')
        if (operation.data.action === 'remove') {
          const entry = queue.find(candidate => candidate.entryRef === operation.data.entryRef)
          if (entry === undefined || queueStandingOf(entry) !== 'pending') throw new Error('invalid queue remove')
        } else if (operation.data.action === 'modify') {
          const entry = queue.find(candidate => candidate.entryRef === operation.data.entryRef)
          if (entry === undefined || !noteOk(operation.data.note)) throw new Error('invalid queue modify')
        } else {
          const order = operation.data.order
          if (order === undefined || order.length !== queue.length || new Set(order).size !== queue.length
            || !queue.every(entry => order.includes(entry.entryRef))) throw new Error('invalid queue reorder')
        }
        return
      }
      validQueueMember(operation.data.fromMemberId)
      validQueueMember(operation.data.toMemberId)
      if (operation.data.fromMemberId === operation.data.toMemberId) throw new Error('invalid queue reassignment pair')
      const fromQueue = projection.queues.get(memberQueueKey(operation.data.fromMemberId, operation.data.workspaceId))
      const entry = fromQueue?.find(candidate => candidate.entryRef === operation.data.entry.entryRef)
      const recorded = operation.data.entry
      if (entry === undefined || entry.taskRef !== recorded.taskRef || entry.note !== recorded.note
        || entry.addedBy !== recorded.addedBy || entry.addedAt !== recorded.addedAt
        || queueStandingOf(entry) !== 'pending') {
        throw new Error('invalid queue reassignment entry')
      }
      const task = projection.tasks.get(recorded.taskRef)
      if (task === undefined || !this.isChannelMemberFrom(projection, task.channelRef, operation.data.toMemberId)) {
        throw new Error('invalid queue reassignment Channel authority')
      }
      const toQueue = projection.queues.get(memberQueueKey(operation.data.toMemberId, operation.data.workspaceId)) ?? []
      if (toQueue.length + 1 > MAX_QUEUE_ENTRIES) throw new Error('invalid queue reassignment capacity')
      return
    }
    assertUnhandledKind(operation)
  }

  /**
   * Validation of one operation's Inbox delta against the projection it was
   * derived from.
   *
   * Direct marker references resolve through the replay-derived Message index:
   * this runs once per inbox-carrying record, so a rescan of the Message list
   * here would make every record cost the whole ledger. The index is written by
   * the same fact appends that build `factsByThread`, so a lookup sees exactly
   * the records replayed before this one and can never reach a Message that
   * arrives later — which is why the operation's own entity, not yet in the
   * projection, needs the `additional*` fallbacks. The commit path resolved the
   * projection first and then its own record, and that precedence is kept.
   */
  private validateInboxDelta(
    delta: AgentTeamInboxDelta,
    projection: Projection,
    _refs: Set<string>,
    additionalThreadRefs: readonly AgentTeamThreadRef[] = [],
    additionalMessages: readonly AgentTeamMessage[] = [],
    additionalActivities: readonly AgentTeamActivity[] = [],
  ): void {
    const attentionKeys = new Set<string>()
    for (const attention of delta.attention.set) {
      if ((!projection.threads.has(attention.threadRef) && !additionalThreadRefs.includes(attention.threadRef)) || attention.startSequence < 1
        || attention.readThroughSequence < attention.startSequence - 1) {
        throw new Error('invalid Attention delta')
      }
      const key = this.attentionKey(attention.memberId, attention.threadRef)
      if (attentionKeys.has(key)) throw new Error('repeated Attention delta')
      attentionKeys.add(key)
    }
    for (const key of delta.attention.removed) {
      if (attentionKeys.has(this.attentionKey(key.memberId, key.threadRef))) throw new Error('conflicting Attention delta')
    }
    const markerKeys = new Set<string>()
    for (const marker of delta.directMarkers.added) {
      const key = this.directMarkerKey(marker)
      if (markerKeys.has(key) || projection.directMarkers.has(key)) throw new Error('invalid direct marker addition')
      markerKeys.add(key)
      const message = projection.messagesByRef.get(marker.messageRef) ?? additionalMessages.find(candidate => candidate.messageRef === marker.messageRef)
      if (message === undefined || message.threadRef !== marker.threadRef || message.sequence !== marker.sequence
        || !this.validMentionTarget(projection, message.channelRef, marker.memberId)) throw new Error('invalid direct marker addition')
    }
    for (const marker of delta.directMarkers.removed) {
      const key = this.directMarkerKey(marker)
      if (markerKeys.has(key) || !projection.directMarkers.has(key)) throw new Error('invalid direct marker removal')
      markerKeys.add(key)
      const current = projection.directMarkers.get(key)!
      const message = projection.messagesByRef.get(marker.messageRef) ?? additionalMessages.find(candidate => candidate.messageRef === marker.messageRef)
      if (!isDeepStrictEqual(current, marker) || message === undefined || message.threadRef !== marker.threadRef
        || message.sequence !== marker.sequence || !this.validMentionTarget(projection, message.channelRef, marker.memberId)) {
        throw new Error('invalid direct marker removal')
      }
    }
    const activityMarkerKeys = new Set<string>()
    for (const marker of delta.activityMarkers.added) {
      const key = this.activityMarkerKey(marker)
      // Every activity marker is minted for the activity the same record
      // carries (promotion, close, reopen, acceptance), and a removal never
      // looks an activity up, so this record's own list is the whole
      // resolution space: scanning recorded activities would add nothing.
      const activity = additionalActivities.find(candidate => candidate.activityRef === marker.activityRef)
      if (activityMarkerKeys.has(key) || projection.activityMarkers.has(key) || activity === undefined
        || activity.threadRef !== marker.threadRef || activity.sequence !== marker.sequence) throw new Error('invalid activity marker addition')
      activityMarkerKeys.add(key)
    }
    for (const marker of delta.activityMarkers.removed) {
      const key = this.activityMarkerKey(marker)
      if (activityMarkerKeys.has(key) || !isDeepStrictEqual(projection.activityMarkers.get(key), marker)) {
        throw new Error('invalid activity marker removal')
      }
      activityMarkerKeys.add(key)
    }
  }

  /**
   * Replay validation of one departure's release snapshot against the
   * projection it was derived from. `memberId` scopes everything to a single
   * departing Member; `undefined` validates every owner, which is what
   * archiving a whole Channel releases. The two scopes differ in exactly four
   * ways, all of them visible here rather than spread over two copies:
   *
   * 1. released Claims are owner-filtered for a Member, unfiltered for a Channel;
   * 2. Activities group per (owner, Thread) with owners sorted, which for a
   *    single departing Member collapses to one Activity per Thread — the shape
   *    the commit path writes;
   * 3. the inbox cleanup covers the departing Member's Attention and markers, or
   *    every Member's on the archived Channel's Threads;
   * 4. the failure message names which of the two paths lost its cleanup.
   */
  private validateReleaseCleanup(
    data: AgentTeamChannelMemberRemovedOperation['data'] | AgentTeamMemberRemovedOperation['data']
      | AgentTeamMemberArchivedOperation['data'] | AgentTeamChannelArchivedOperation['data']
      | AgentTeamMemberWorkspaceLeftOperation['data'] | AgentTeamMemberStopChangedOperation['data'],
    projection: Projection,
    memberId: AgentTeamMemberId | undefined,
    threadRefs: ReadonlySet<AgentTeamThreadRef>,
    sequence: number,
    refs: Set<string>,
  ): void {
    const releasedClaims = [...projection.claims.values()]
      .filter(claim => (memberId === undefined || claim.owner === memberId) && claim.state === 'active' && threadRefs.has(claim.threadRef))
      .map(claim => Object.freeze({ ...claim, state: 'released' as const }))
    if (data.claims.length !== releasedClaims.length || data.claims.some((claim, index) => {
      const expected = releasedClaims[index]
      return expected === undefined || !this.sameClaim(expected, claim)
    })) throw new Error('invalid released Claim projection')

    // One Activity per (owner, Thread), owners sorted like the commit path.
    const byOwner = new Map<AgentTeamMemberId, Map<AgentTeamThreadRef, AgentTeamClaim[]>>()
    for (const claim of releasedClaims) {
      const byThread = byOwner.get(claim.owner) ?? new Map<AgentTeamThreadRef, AgentTeamClaim[]>()
      byOwner.set(claim.owner, byThread)
      byThread.set(claim.threadRef, [...(byThread.get(claim.threadRef) ?? []), claim])
    }
    const expectedActivities = [...byOwner.keys()].sort().flatMap(owner =>
      [...byOwner.get(owner)!.entries()].map(([threadRef, claims]) => ({
        kind: 'claims_released' as const, taskRef: claims[0]!.taskRef, threadRef, actor: owner, sequence,
        claimRefs: claims.map(claim => claim.claimRef).sort(),
      })))
    if (data.activities.length !== expectedActivities.length || data.activities.some((activity, index) => {
      const expected = expectedActivities[index]
      return expected === undefined || activity.kind !== expected.kind || activity.taskRef !== expected.taskRef
        || activity.threadRef !== expected.threadRef || activity.actor !== expected.actor || activity.sequence !== expected.sequence
        || !this.sameList(activity.claimRefs, expected.claimRefs)
    })) throw new Error('invalid released Claim activities')
    for (const claim of data.claims) {
      const prior = projection.claims.get(claim.claimRef)
      if (prior === undefined) throw new Error('invalid released Claim reference')
    }
    for (const activity of data.activities) this.addRef(refs, activity.activityRef)

    const projectedClaims = new Map(projection.claims)
    for (const claim of releasedClaims) projectedClaims.set(claim.claimRef, claim)
    const expectedTasks = [...new Set(releasedClaims.map(claim => claim.taskRef))].map(taskRef => {
      const task = projection.tasks.get(taskRef)!
      return Object.freeze({ ...task, status: this.deriveResolvedTaskStatus(task, projectedClaims.values()) })
    })
    const expectedThreads = expectedActivities.map(activity => {
      const thread = projection.threads.get(activity.threadRef)!
      return Object.freeze({ ...thread, revision: sequence })
    })
    if (!isDeepStrictEqual(data.tasks, expectedTasks) || !isDeepStrictEqual(data.threads, expectedThreads)) {
      throw new Error('invalid released Claim Task or Thread projection')
    }

    const expectedAttention = [...projection.attention.values()]
      .filter(attention => (memberId === undefined || attention.memberId === memberId) && threadRefs.has(attention.threadRef))
      .map(attention => ({ memberId: attention.memberId, threadRef: attention.threadRef }))
    const expectedMarkers = [...projection.directMarkers.values()]
      .filter(marker => (memberId === undefined || marker.memberId === memberId) && threadRefs.has(marker.threadRef))
    const expectedActivityMarkers = [...projection.activityMarkers.values()]
      .filter(marker => (memberId === undefined || marker.memberId === memberId) && threadRefs.has(marker.threadRef))
    const expectedInbox = this.inboxDelta([], expectedAttention, [], expectedMarkers, [], expectedActivityMarkers)
    if (!isDeepStrictEqual(data.inbox, expectedInbox)) {
      throw new Error(memberId === undefined ? 'invalid Channel archival inbox cleanup' : 'invalid Member inbox cleanup')
    }
    this.validateInboxDelta(data.inbox, projection, refs)
  }

  private validateMessageInbox(operation: AgentTeamMessageSentOperation | AgentTeamThreadRepliedOperation, projection: Projection): void {
    const { message, mentions } = operation.data
    const mentionedAgents = mentions.filter(memberId => projection.members.has(memberId))
    // Top-level mentions are open to every actor; only a Member reply may not
    // pull an unfollowed Member into an existing Thread. A redirect receiver
    // is exempt — the departed Member's call is delivery, not an invitation —
    // and the exemption is paid for by the re-derived redirect record.
    const redirectTargets = new Set((operation.data.redirectedMentions ?? []).map(redirect => redirect.deliveredToMemberId))
    if (operation.actor.kind === 'member' && operation.kind === 'team/thread-replied'
      && mentionedAgents.some(memberId => !redirectTargets.has(memberId)
        && !this.everParticipatedFrom(projection, message.threadRef, memberId))) {
      throw new Error('invalid Agent mention projection')
    }
    const expected = this.messageInboxExpectation(operation, projection, true)
    if (isDeepStrictEqual(operation.data.inbox, expected)) return
    // Ledgers written before a Human reply started following the replied
    // Thread carry no sender start-attention, and the projection replays them
    // exactly as written — the reply leaves the sender unfollowed, which is
    // what every later record of that era was written against. That legacy
    // shape stays legal on load; anything else is a forgery.
    const legacy = this.messageInboxExpectation(operation, projection, false)
    if (!isDeepStrictEqual(operation.data.inbox, legacy)) throw new Error('invalid Message inbox projection')
  }

  /**
   * The inbox delta a Message send or Thread reply must carry: a start-attention
   * per unfollowed recipient plus one direct marker per mention. A top-level
   * send starts every mentioned Member; a reply only starts unfollowed ones.
   * Since Human replies started following the replied Thread, the current
   * writer adds the sender's start-attention; `humanJoinsReplyThread` selects
   * that shape against the legacy one that left the sender unfollowed.
   */
  private messageInboxExpectation(
    operation: AgentTeamMessageSentOperation | AgentTeamThreadRepliedOperation,
    projection: Projection,
    humanJoinsReplyThread: boolean,
  ): AgentTeamInboxDelta {
    const { message, mentions } = operation.data
    const mentionedAgents = mentions.filter(memberId => projection.members.has(memberId))
    const started = operation.kind === 'team/message-sent'
      ? [this.startAttention(message.sender, message.threadRef, message.sequence),
        ...mentionedAgents.map(memberId => this.startAttention(memberId, message.threadRef, message.sequence))]
      : [
        ...(humanJoinsReplyThread && operation.actor.kind === 'human'
          && !this.isFollowingFrom(projection, message.threadRef, operation.actor.memberId)
          ? [this.startAttention(operation.actor.memberId, message.threadRef, message.sequence)]
          : []),
        ...mentionedAgents.filter(memberId => !this.isFollowingFrom(projection, message.threadRef, memberId))
          .map(memberId => this.startAttention(memberId, message.threadRef, message.sequence)),
      ]
    const markers = mentions.map(memberId => Object.freeze({ memberId, threadRef: message.threadRef,
      messageRef: message.messageRef, sequence: message.sequence }))
    return this.inboxDelta(started, [], markers)
  }

  private validateMentions(
    mentions: readonly AgentTeamMemberId[],
    message: AgentTeamMessage,
    projection: Projection,
  ): void {
    if (mentions.includes(message.sender) || !this.sameList(mentions, [...new Set(mentions)].sort())) throw new Error('invalid Message mentions')
    for (const memberId of mentions) if (!this.validMentionTarget(projection, message.channelRef, memberId)) throw new Error('invalid Message mention target')
  }

  private validMentionTarget(projection: Projection, channelRef: AgentTeamChannelRef, memberId: AgentTeamMemberId): boolean {
    if (memberId === AGENT_TEAM_HUMAN_MEMBER_ID) return true
    const member = projection.members.get(memberId)
    const channelWorkspaceId = projection.channels.get(channelRef)?.workspaceId
    return member !== undefined && member.state !== 'inactive' && member.state !== 'archived'
      && channelWorkspaceId !== undefined && this.participatesInFrom(projection, memberId, channelWorkspaceId)
      && this.isChannelMemberFrom(projection, channelRef, memberId)
  }

  /**
   * The stored redirect facts must be exactly what the same scan re-derives
   * against the pre-operation projection. The exemption this record earns in
   * `validateMessageInbox` (a Member reply pulling a fresh receiver into the
   * Thread) is only legal when a real departed-name call in the body pays for
   * it, so the ledger re-derives rather than trusting the annotation.
   *
   * Ledgers written before a departed-name call started redirecting carry no
   * annotation, and the projection replays them exactly as written — the
   * delivery rode the mentions alone, which is what every later record of
   * that era was written against. That legacy shape stays legal on load, and
   * it claims no exemption in `validateMessageInbox`; only a present
   * annotation is held to the re-derivation, so anything else is a forgery.
   *
   * One narrower era rides the same tolerance: records written while the
   * departed-name scan still matched handle prefixes (`@架构师-4` reading as
   * the departed `@架构师` it extends) store redirects the shadowed
   * derivation no longer produces. They were legal under the derivation of
   * their era, so replay accepts exactly the permissive shape —
   * {@linkcode redirectedMentionsFromLegacy} — and nothing looser.
   */
  private validateMentionRedirects(
    operation: AgentTeamMessageSentOperation | AgentTeamThreadRepliedOperation,
    projection: Projection,
  ): void {
    const stored = operation.data.redirectedMentions
    if (stored === undefined) return
    const channel = projection.channels.get(operation.data.message.channelRef)
    if (channel === undefined) throw new Error('invalid Message mention redirect')
    const expected = this.redirectedMentionsFrom(projection, operation.actor.memberId, channel,
      operation.data.message.body, operation.requestId)
    if (isDeepStrictEqual(stored, expected)) return
    const legacyExpected = this.redirectedMentionsFromLegacy(projection, operation.actor.memberId, channel,
      operation.data.message.body, operation.requestId)
    if (!isDeepStrictEqual(stored, legacyExpected)) throw new Error('invalid Message mention redirect')
  }

  private apply(operation: AgentTeamOperation): void {
    this.applyTo(this.state, operation)
    // Live apply only: the record-validation replay re-derives each record
    // against its own scratch projection, so a scope derivation there would be
    // discarded.
    const scopes = this.changeScopesOf(operation)
    if (scopes === undefined || scopes.length !== 0) this.projectionVersion = operation.sequence
  }

  private applyTo(target: Projection, operation: AgentTeamOperation): void {
    target.ordered.push(operation)
    if (target === this.state) {
      // Incremental per-Workspace counts for live applies only; the record-
      // validation replay targets a scratch projection and must not disturb them.
      for (const workspaceId of this.operationWorkspaces(operation)) {
        this.workspacePositionCache.set(workspaceId, (this.workspacePositionCache.get(workspaceId) ?? 0) + 1)
      }
    }
    target.byRequest.set(operation.requestId, operation)
    target.byOperation.set(operation.operationId, operation)
    if (operation.kind === 'team/initialized') return
    if (operation.kind === 'team/channel-created') {
      target.channels.set(operation.data.channel.channelRef, operation.data.channel)
      target.memberships.set(operation.data.channel.channelRef, new Set(operation.data.memberIds))
      return
    }
    if (operation.kind === 'team/member-added') {
      target.members.set(operation.data.member.memberId, operation.data.member)
      // Creation seeds the first Workspace participation; member.workspaceId
      // stays the default Workspace the Session roots in, immutable after add.
      target.participations.set(operation.data.member.memberId, new Set([operation.data.member.workspaceId]))
      for (const channelRef of operation.data.channelRefs) this.addMembership(target, channelRef, operation.data.member.memberId)
      return
    }
    if (operation.kind === 'team/member-suspended' || operation.kind === 'team/member-resumed' || operation.kind === 'team/member-stop-changed') {
      target.members.set(operation.data.member.memberId, operation.data.member)
      if (operation.kind === 'team/member-suspended') this.retireWatchesFor(target, operation.data.member.memberId)
      if (operation.kind === 'team/member-stop-changed') this.applyReleaseSnapshot(target, operation, operation.data, operation.occurredAt)
      return
    }
    if (operation.kind === 'team/member-session-restarted') {
      // Audit-only: identity, transcript, and memory are untouched, so the
      // projection deliberately does not change.
      return
    }
    if (operation.kind === 'team/member-context-cleared') {
      // Legacy audit-only marker: identity, memory path, and binding were
      // untouched; the Host recreated the live Session empty under the same id.
      return
    }
    if (operation.kind === 'team/member-session-renewed') {
      target.members.set(operation.data.member.memberId, operation.data.member)
      target.previousSessions.set(operation.data.member.memberId, operation.data.previousSessionId)
      // A Human-side renewal is always a fresh start: a stale checkpoint
      // seed from an earlier rollover must never re-seed it.
      target.rolloverSeeds.delete(operation.data.member.memberId)
      return
    }
    if (operation.kind === 'team/member-session-rolled-over') {
      target.members.set(operation.data.member.memberId, operation.data.member)
      target.previousSessions.set(operation.data.member.memberId, operation.data.previousSessionId)
      // A checkpoint return records its seed envelope: a crash between this
      // commit and the new Session's activation rebuilds the child from the
      // recorded source instead of an empty context.
      const { sourceSessionId, sourceThroughSeq, checkpointRef } = operation.data
      if (sourceSessionId !== undefined && sourceThroughSeq !== undefined && checkpointRef !== undefined) {
        target.rolloverSeeds.set(operation.data.member.memberId, { targetSessionId: operation.data.newSessionId, sourceSessionId, sourceThroughSeq, checkpointRef })
      } else {
        target.rolloverSeeds.delete(operation.data.member.memberId)
      }
      return
    }
    if (operation.kind === 'team/member-interrupt-recorded') {
      target.interrupts.set(operation.data.interrupt.interruptRef, operation.data.interrupt)
      const stack = target.interruptsByMember.get(operation.data.interrupt.memberId) ?? []
      stack.push(operation.data.interrupt.interruptRef)
      target.interruptsByMember.set(operation.data.interrupt.memberId, stack)
      return
    }
    if (operation.kind === 'team/member-interrupt-resolved') {
      // The pending stack forgets the entry; the recording operation stays in
      // the ordered log, so the durable history is never rewritten.
      target.interrupts.delete(operation.data.interruptRef)
      const stack = target.interruptsByMember.get(operation.data.memberId)
      if (stack !== undefined) {
        const index = stack.indexOf(operation.data.interruptRef)
        if (index >= 0) stack.splice(index, 1)
        if (stack.length === 0) target.interruptsByMember.delete(operation.data.memberId)
      }
      return
    }
    if (operation.kind === 'team/channel-updated') {
      target.channels.set(operation.data.channel.channelRef, operation.data.channel)
      return
    }
    if (operation.kind === 'team/question-analyzed') {
      target.questionAnalysesByMessage.set(operation.data.messageRef, operation)
      return
    }
    if (operation.kind === 'team/member-model-scheduled') {
      target.members.set(operation.data.member.memberId, operation.data.member)
      return
    }
    if (operation.kind === 'team/member-capability-changed') {
      target.members.set(operation.data.member.memberId, operation.data.member)
      return
    }
    if (operation.kind === 'team/member-status-changed') {
      const member = target.members.get(operation.data.memberId)
      if (member !== undefined) target.members.set(operation.data.memberId, Object.freeze({ ...member, workStatus: operation.data.status }))
      return
    }
    if (operation.kind === 'team/member-free-requested') {
      const member = target.members.get(operation.data.memberId)
      if (member !== undefined) {
        target.members.set(operation.data.memberId, Object.freeze({
          ...member, workStatus: 'waiting', freeRequest: { requestedAt: operation.data.requestedAt },
        }))
      }
      return
    }
    if (operation.kind === 'team/member-free-decided') {
      const member = target.members.get(operation.data.memberId)
      if (member !== undefined) {
        const { freeRequest: _pending, ...withoutPendingRequest } = member
        target.members.set(operation.data.memberId, Object.freeze({
          ...withoutPendingRequest,
          workStatus: operation.data.decision === 'granted' ? 'free' : 'idle',
        }))
      }
      return
    }
    if (operation.kind === 'team/member-updated') {
      target.members.set(operation.data.member.memberId, operation.data.member)
      return
    }
    if (operation.kind === 'team/channel-member-added') {
      this.addMembership(target, operation.data.channelRef, operation.data.memberId)
      return
    }
    if (operation.kind === 'team/channel-member-removed') {
      target.memberships.get(operation.data.channelRef)?.delete(operation.data.memberId)
      this.dropQueueEntriesForChannel(target, operation.data.memberId, operation.data.channelRef)
      this.applyReleaseSnapshot(target, operation, operation.data, operation.occurredAt)
      return
    }
    if (operation.kind === 'team/member-workspace-joined') {
      const workspaces = target.participations.get(operation.data.memberId) ?? new Set<WorkspaceId>()
      workspaces.add(operation.data.workspaceId)
      target.participations.set(operation.data.memberId, workspaces)
      return
    }
    if (operation.kind === 'team/member-workspace-left') {
      target.participations.get(operation.data.memberId)?.delete(operation.data.workspaceId)
      // Departure ends Channel memberships inside the left Workspace — unlike
      // archival, which keeps them hidden for a possible restore.
      for (const channel of target.channels.values()) {
        if (channel.workspaceId === operation.data.workspaceId) target.memberships.get(channel.channelRef)?.delete(operation.data.memberId)
      }
      this.dropMemberQueue(target, operation.data.memberId, operation.data.workspaceId)
      this.applyReleaseSnapshot(target, operation, operation.data, operation.occurredAt)
      return
    }
    if (operation.kind === 'team/channel-archived') {
      // Archival keeps Memberships: hidden state, not departure — a future
      // restore returns every Member to the Channel. Visibility filters by
      // channel state instead.
      target.channels.set(operation.data.channel.channelRef, operation.data.channel)
      this.dropQueuesForArchivedChannel(target, operation.data.channel.channelRef)
      this.applyReleaseSnapshot(target, operation, operation.data, operation.occurredAt)
      return
    }
    if (operation.kind === 'team/member-removed') {
      target.members.set(operation.data.member.memberId, operation.data.member)
      for (const membership of target.memberships.values()) membership.delete(operation.data.member.memberId)
      this.retireWatchesFor(target, operation.data.member.memberId)
      this.dropAllMemberQueues(target, operation.data.member.memberId)
      this.applyReleaseSnapshot(target, operation, operation.data, operation.occurredAt)
      return
    }
    if (operation.kind === 'team/member-archived') {
      // Archival keeps Memberships: hidden state, not departure — a future
      // restore returns the Member to its Channels. Visibility filters by
      // member state instead. The watch is not membership though: an archived
      // Member leaves the enabled set its watch demanded, so its standing
      // watches retire here and a restored Member is re-watched explicitly.
      // The queue is not membership either: an archived Member holds no
      // pending work, and a restored Member is re-assigned explicitly.
      target.members.set(operation.data.member.memberId, operation.data.member)
      this.retireWatchesFor(target, operation.data.member.memberId)
      this.dropAllMemberQueues(target, operation.data.member.memberId)
      this.applyReleaseSnapshot(target, operation, operation.data, operation.occurredAt)
      return
    }
    if (operation.kind === 'team/thread-promoted') {
      this.appendActivityFact(target, operation.data.activity, operation.occurredAt)
      target.tasks.set(operation.data.task.taskRef, operation.data.task)
      target.threads.set(operation.data.thread.threadRef, operation.data.thread)
      this.recordTaskNumber(target, operation.data.task)
      this.recordAttentionObservations(target, operation, operation.data.inbox)
      this.applyInboxDelta(target, operation.data.inbox)
      return
    }
    if (operation.kind === 'team/message-sent' || operation.kind === 'team/thread-replied') {
      const { message, mentions } = operation.data
      const recipients = this.deliveredMessageRecipients(target, operation)
      target.mentionsByMessage.set(message.messageRef, Object.freeze([...mentions]))
      this.appendMessageFact(target, message, mentions, recipients, message.occurredAt ?? operation.occurredAt)
      if (operation.data.task !== undefined) target.tasks.set(operation.data.task.taskRef, operation.data.task)
      target.threads.set(operation.data.thread.threadRef, operation.data.thread)
      if (message.topLevel) {
        target.channelRefByThread.set(message.threadRef, message.channelRef)
        // The anchor is the Thread's first topLevel Message; a later topLevel
        // Message (none today) must not displace it, matching the linear scan.
        if (!target.anchorByThread.has(message.threadRef)) target.anchorByThread.set(message.threadRef, message)
      }
      // Only message-sent mints a Task ordinal; thread-replied may echo the
      // Task without renumbering it, like the operation scan it replaces.
      if (operation.kind === 'team/message-sent' && operation.data.task !== undefined) this.recordTaskNumber(target, operation.data.task)
      this.recordAttentionObservations(target, operation, operation.data.inbox)
      this.applyInboxDelta(target, operation.data.inbox)
      return
    }
    if (operation.kind === 'team/message-edited' || operation.kind === 'team/message-recalled') {
      if (operation.kind === 'team/message-recalled' && operation.data.mode === 'deleted') {
        this.removeMessageFact(target, operation.data.message)
      } else {
        // An edit rewrites the fact body in place; a retraction keeps the fact
        // for audit and stamps the tombstone. Either way a Thread anchor keeps
        // its seat, now showing the corrected body or the tombstone.
        this.replaceMessageFact(target, operation.data.message)
        if (target.anchorByThread.get(operation.data.message.threadRef)?.messageRef === operation.data.message.messageRef) {
          target.anchorByThread.set(operation.data.message.threadRef, operation.data.message)
        }
      }
      target.threads.set(operation.data.thread.threadRef, operation.data.thread)
      this.recordAttentionObservations(target, operation, operation.data.inbox)
      this.applyInboxDelta(target, operation.data.inbox)
      return
    }
    if (operation.kind === 'team/claim-created' || operation.kind === 'team/claim-done' || operation.kind === 'team/claim-released') {
      target.claims.set(operation.data.claim.claimRef, operation.data.claim)
      this.appendActivityFact(target, operation.data.activity, operation.occurredAt)
      target.tasks.set(operation.data.task.taskRef, operation.data.task)
      target.threads.set(operation.data.thread.threadRef, operation.data.thread)
      this.recordAttentionObservations(target, operation, operation.data.inbox)
      this.applyInboxDelta(target, operation.data.inbox)
      return
    }
    if (operation.kind === 'team/task-changed') {
      for (const claim of operation.data.claims) target.claims.set(claim.claimRef, claim)
      this.appendActivityFact(target, operation.data.activity, operation.occurredAt)
      target.tasks.set(operation.data.task.taskRef, operation.data.task)
      target.threads.set(operation.data.thread.threadRef, operation.data.thread)
      // A Task that leaves open standing leaves its queue entries with it.
      if (operation.data.task.resolution !== 'open') this.dropQueueEntriesForTask(target, operation.data.task.taskRef)
      this.recordAttentionObservations(target, operation, operation.data.inbox)
      this.applyInboxDelta(target, operation.data.inbox)
      return
    }
    if (operation.kind === 'team/thread-attention-changed' || operation.kind === 'team/thread-read') {
      this.recordAttentionObservations(target, operation, operation.data.inbox)
      this.applyInboxDelta(target, operation.data.inbox)
      return
    }
    if (operation.kind === 'team/topic-subscribed') {
      const subscriptions = target.topicSubscriptions.get(operation.data.topic) ?? new Map<AgentTeamMemberId, AgentTeamTopicSubscription>()
      const previous = subscriptions.get(operation.data.memberId)
      const member = target.members.get(operation.data.memberId)
      if (member === undefined) throw new Error('Topic subscription has no Member')
      subscriptions.set(operation.data.memberId, Object.freeze({ memberId: operation.data.memberId,
        handle: member.handle, topic: operation.data.topic, description: operation.data.description,
        subscribedAt: previous?.subscribedAt ?? operation.occurredAt, updatedAt: operation.occurredAt }))
      target.topicSubscriptions.set(operation.data.topic, subscriptions)
      return
    }
    if (operation.kind === 'team/topic-unsubscribed') {
      const subscriptions = target.topicSubscriptions.get(operation.data.topic)
      subscriptions?.delete(operation.data.memberId)
      if (subscriptions?.size === 0) target.topicSubscriptions.delete(operation.data.topic)
      return
    }
    if (operation.kind === 'team/topic-published') {
      const broadcast = this.topicBroadcast(operation)
      target.topicBroadcasts.set(broadcast.broadcastId, broadcast)
      const broadcasts = target.topicBroadcastIdsByName.get(broadcast.topic) ?? []
      target.topicBroadcastIdsByName.set(broadcast.topic, Object.freeze([...broadcasts, broadcast.broadcastId]))
      for (const memberId of broadcast.recipientMemberIds) {
        const deliveries = target.memberTopicBroadcasts.get(memberId) ?? []
        target.memberTopicBroadcasts.set(memberId, Object.freeze([...deliveries, broadcast]))
      }
      return
    }
    if (operation.kind === 'team/topic-events-acknowledged') {
      target.topicCursors.set(operation.data.memberId, topicCursor(operation.data.throughSequence))
      return
    }
    if (operation.kind === 'team/thread-favorite-set') {
      const { memberId, threadRef } = operation.data
      const marks = target.threadFavorites.get(memberId) ?? new Map<AgentTeamThreadRef, AgentTeamThreadFavoriteMark>()
      if (operation.data.favorite) {
        marks.set(threadRef, Object.freeze({ favoritedAt: operation.occurredAt, sequence: operation.sequence }))
      } else {
        marks.delete(threadRef)
      }
      if (marks.size === 0) target.threadFavorites.delete(memberId)
      else target.threadFavorites.set(memberId, marks)
      return
    }
    if (operation.kind === 'team/dm-sent') {
      this.indexRecipientMessage(target, Object.freeze({ kind: 'dm', ref: operation.operationId,
        sequence: operation.sequence, occurredAt: operation.occurredAt }), [operation.data.recipientMemberId])
      return
    }
    if (operation.kind === 'team/member-watch-started') {
      const watch = operation.data.watch
      const pair = memberWatchPairKey(watch.leaderMemberId, watch.memberId, watch.workspaceId)
      // Retuning one pair replaces its previous watch in place: a leader holds
      // one standing instruction per target, never a stack of cadences.
      const previous = target.watchByPair.get(pair)
      if (previous !== undefined) target.watches.delete(previous)
      target.watches.set(watch.watchRef, watch)
      target.watchByPair.set(pair, watch.watchRef)
      return
    }
    if (operation.kind === 'team/member-watch-stopped') {
      const watch = target.watches.get(operation.data.watchRef)
      if (watch === undefined) return
      target.watches.delete(operation.data.watchRef)
      target.watchByPair.delete(memberWatchPairKey(watch.leaderMemberId, watch.memberId, watch.workspaceId))
      return
    }
    if (operation.kind === 'team/queue-assigned') {
      const key = memberQueueKey(operation.data.memberId, operation.data.workspaceId)
      const queue = target.queues.get(key) ?? []
      const at = Math.min(operation.data.atIndex ?? queue.length, queue.length)
      queue.splice(at, 0, ...operation.data.entries)
      target.queues.set(key, queue)
      for (const entry of operation.data.entries) target.queueByTask.set(entry.taskRef, operation.data.memberId)
      return
    }
    if (operation.kind === 'team/queue-amended') {
      const key = memberQueueKey(operation.data.memberId, operation.data.workspaceId)
      const queue = target.queues.get(key)
      if (queue === undefined) return
      if (operation.data.action === 'remove') {
        const index = queue.findIndex(entry => entry.entryRef === operation.data.entryRef)
        if (index >= 0) {
          const [removed] = queue.splice(index, 1)
          if (removed !== undefined && !queue.some(remaining => remaining.taskRef === removed.taskRef)) target.queueByTask.delete(removed.taskRef)
        }
        return
      }
      if (operation.data.action === 'modify') {
        const entry = queue.find(candidate => candidate.entryRef === operation.data.entryRef)
        if (entry !== undefined) {
          const next = Object.freeze({ ...entry, note: operation.data.note })
          queue.splice(queue.indexOf(entry), 1, next)
        }
        return
      }
      // Reorder: the operation carries the full new order, so replaying in
      // ledger sequence reproduces it regardless of how prior applies left
      // the array.
      const order = operation.data.order ?? []
      const byRef = new Map(queue.map(entry => [entry.entryRef, entry] as const))
      const reordered = order.map(entryRef => byRef.get(entryRef)).filter(entry => entry !== undefined)
      for (const entry of queue) if (!order.includes(entry.entryRef)) reordered.push(entry)
      target.queues.set(key, reordered)
      return
    }
    if (operation.kind === 'team/queue-reassigned') {
      const { entry, fromMemberId, toMemberId, workspaceId } = operation.data
      const fromQueue = target.queues.get(memberQueueKey(fromMemberId, workspaceId))
      if (fromQueue !== undefined) {
        const index = fromQueue.findIndex(candidate => candidate.entryRef === entry.entryRef)
        if (index >= 0) fromQueue.splice(index, 1)
      }
      const toKey = memberQueueKey(toMemberId, workspaceId)
      const toQueue = target.queues.get(toKey) ?? []
      toQueue.push(entry)
      target.queues.set(toKey, toQueue)
      target.queueByTask.set(entry.taskRef, toMemberId)
      return
    }
    assertUnhandledKind(operation)
  }

  /**
   * Retire every watch one endpoint can no longer serve: a watch stands only
   * while both its Leader and its target are enabled Members — starting one
   * requires it, so losing that state ends it. The release is projection-side,
   * not a second durable operation: the Leader's own watch listing is the read
   * that tells it the watch is gone, and the monitor's reconcile pass drops
   * the retired ref's sampling memory with it.
   */
  private retireWatchesFor(target: Projection, memberId: AgentTeamMemberId): void {
    for (const [watchRef, watch] of [...target.watches]) {
      if (watch.leaderMemberId !== memberId && watch.memberId !== memberId) continue
      target.watches.delete(watchRef)
      target.watchByPair.delete(memberWatchPairKey(watch.leaderMemberId, watch.memberId, watch.workspaceId))
    }
  }

  /**
   * Drop every queue entry referencing one Task. A resolved Task leaves no
   * queue entry behind it — the queue holds pending work only, and the Task's
   * own lifecycle is the sole authority on when that ends. Projection-side
   * like watch retirement, never a second durable operation.
   */
  private dropQueueEntriesForTask(target: Projection, taskRef: AgentTeamTaskRef): void {
    for (const [key, queue] of [...target.queues]) {
      if (!queue.some(entry => entry.taskRef === taskRef)) continue
      const next = queue.filter(entry => entry.taskRef !== taskRef)
      if (next.length === 0) target.queues.delete(key)
      else target.queues.set(key, next)
      target.queueByTask.delete(taskRef)
    }
  }

  /** Drop one Member's queue entries whose Task lives in one Channel — the Member lost the authority to read or claim that work. */
  private dropQueueEntriesForChannel(target: Projection, memberId: AgentTeamMemberId, channelRef: AgentTeamChannelRef): void {
    for (const key of [...target.queues.keys()]) {
      if (!key.startsWith(`${memberId}\u0000`)) continue
      const queue = target.queues.get(key)!
      const next = queue.filter(entry => target.tasks.get(entry.taskRef)?.channelRef !== channelRef)
      if (next.length === queue.length) continue
      for (const entry of queue) {
        if (!next.some(remaining => remaining.taskRef === entry.taskRef) && target.queueByTask.get(entry.taskRef) === memberId) {
          target.queueByTask.delete(entry.taskRef)
        }
      }
      if (next.length === 0) target.queues.delete(key)
      else target.queues.set(key, next)
    }
  }

  /** Drop one Member's whole queue for one Workspace — the Member withdrew its participation there. */
  private dropMemberQueue(target: Projection, memberId: AgentTeamMemberId, workspaceId: WorkspaceId): void {
    const key = memberQueueKey(memberId, workspaceId)
    const queue = target.queues.get(key)
    if (queue === undefined) return
    for (const entry of queue) {
      if (target.queueByTask.get(entry.taskRef) === memberId) target.queueByTask.delete(entry.taskRef)
    }
    target.queues.delete(key)
  }

  /** Drop every queue slot one Member holds: an archived or removed Member holds no pending work. */
  private dropAllMemberQueues(target: Projection, memberId: AgentTeamMemberId): void {
    for (const key of [...target.queues.keys()]) {
      if (!key.startsWith(`${memberId}\u0000`)) continue
      this.dropMemberQueue(target, memberId, key.slice(memberId.length + 1) as WorkspaceId)
    }
  }

  /** Drop every Member's queue entries whose Task lives in one Channel (archival hides the work from every surface). */
  private dropQueuesForArchivedChannel(target: Projection, channelRef: AgentTeamChannelRef): void {
    for (const memberId of new Set([...target.queueByTask.values()])) {
      this.dropQueueEntriesForChannel(target, memberId, channelRef)
    }
  }

  /**
   * Replay the departure snapshot a releasing operation carries. The order is
   * replay semantics, not style: Claims land before the Activities that
   * reference them, and Tasks/Threads before the inbox delta that reads them.
   * Each caller still applies its own identifying writes (member, membership,
   * channel) around this call.
   */
  private applyReleaseSnapshot(
    target: Projection,
    operation: AgentTeamOperation,
    data: {
      readonly claims: readonly AgentTeamClaim[]
      readonly activities: readonly AgentTeamClaimsReleasedActivity[]
      readonly tasks: readonly AgentTeamTask[]
      readonly threads: readonly AgentTeamThread[]
      readonly inbox: AgentTeamInboxDelta
    },
    occurredAt: string,
  ): void {
    for (const claim of data.claims) target.claims.set(claim.claimRef, claim)
    for (const activity of data.activities) this.appendActivityFact(target, activity, occurredAt)
    for (const task of data.tasks) target.tasks.set(task.taskRef, task)
    for (const thread of data.threads) target.threads.set(thread.threadRef, thread)
    this.recordAttentionObservations(target, operation, data.inbox)
    this.applyInboxDelta(target, data.inbox)
  }

  /** Facts arrive in ledger sequence order, so global and per-thread lists stay sorted by append only. */
  /** Delivery at the instant before this operation applies: mentions plus existing/new followers, never the author. */
  private deliveredMessageRecipients(
    target: Projection,
    operation: AgentTeamMessageSentOperation | AgentTeamThreadRepliedOperation,
  ): readonly AgentTeamMemberId[] {
    const { message, mentions, inbox } = operation.data
    const recipients = new Set<AgentTeamMemberId>(mentions)
    for (const memberId of target.attentionByThread.get(message.threadRef) ?? []) recipients.add(memberId)
    for (const attention of inbox.attention.set) {
      if (attention.threadRef === message.threadRef) recipients.add(attention.memberId)
    }
    recipients.delete(message.sender)
    return Object.freeze([...recipients].sort())
  }

  private indexRecipientMessage(target: Pick<Projection, 'messagesByRecipient' | 'recipientsByMessage'>, entry: AgentTeamRecipientMessage, recipients: readonly AgentTeamMemberId[]): void {
    for (const memberId of recipients) {
      const messages = target.messagesByRecipient.get(memberId) ?? []
      messages.push(entry)
      target.messagesByRecipient.set(memberId, messages)
    }
    if (entry.kind === 'message') target.recipientsByMessage.set(entry.ref as AgentTeamMessageRef, Object.freeze([...recipients]))
  }

  private appendMessageFact(
    target: Pick<Projection, 'orderedFacts' | 'factsByThread' | 'messageCountByThread' | 'messagesByRef' | 'lastMessageByThread' | 'replyTargetByMessage' | 'messagesByRecipient' | 'recipientsByMessage' | 'threadsByWriter'>,
    message: AgentTeamMessage,
    mentions: readonly AgentTeamMemberId[],
    recipients: readonly AgentTeamMemberId[],
    occurredAt: string,
  ): void {
    this.indexRecipientMessage(target, Object.freeze({ kind: 'message', ref: message.messageRef,
      sequence: message.sequence, occurredAt }), recipients)
    const fact: AgentTeamThreadFact = Object.freeze({ kind: 'message', sequence: message.sequence, message, mentions, occurredAt })
    target.orderedFacts.push(fact)
    const facts = target.factsByThread.get(message.threadRef) ?? []
    facts.push(fact)
    target.factsByThread.set(message.threadRef, facts)
    target.messageCountByThread.set(message.threadRef, (target.messageCountByThread.get(message.threadRef) ?? 0) + 1)
    // The ref index is written in this same step, so it is exactly the set of
    // replayed Messages: a validator lookup can never reach a later record.
    target.messagesByRef.set(message.messageRef, message)
    const previousRef = target.lastMessageByThread.get(message.threadRef)
    const previous = previousRef === undefined ? undefined : target.messagesByRef.get(previousRef)
    const replyTargetRef = previous === undefined ? undefined
      : previous.sender === message.sender ? target.replyTargetByMessage.get(previousRef!) : previousRef
    if (replyTargetRef !== undefined) target.replyTargetByMessage.set(message.messageRef, replyTargetRef)
    target.lastMessageByThread.set(message.threadRef, message.messageRef)
    // Participation is indexed per writer as the fact lands, so the Human
    // recent slice asks who wrote where without scanning the whole ledger.
    const written = target.threadsByWriter.get(message.sender) ?? new Set<AgentTeamThreadRef>()
    written.add(message.threadRef)
    target.threadsByWriter.set(message.sender, written)
  }

  private reindexMessageReplies(
    target: Pick<Projection, 'factsByThread' | 'messagesByRef' | 'lastMessageByThread' | 'replyTargetByMessage'>,
    threadRef: AgentTeamThreadRef,
  ): void {
    target.lastMessageByThread.delete(threadRef)
    let previousRef: AgentTeamMessageRef | undefined
    for (const fact of target.factsByThread.get(threadRef) ?? []) {
      if (fact.kind !== 'message') continue
      const message = fact.message
      target.replyTargetByMessage.delete(message.messageRef)
      const previous = previousRef === undefined ? undefined : target.messagesByRef.get(previousRef)
      if (previous !== undefined && previousRef !== undefined) {
        const replyTargetRef = previous.sender === message.sender
          ? target.replyTargetByMessage.get(previousRef) : previousRef
        if (replyTargetRef !== undefined) target.replyTargetByMessage.set(message.messageRef, replyTargetRef)
      }
      target.lastMessageByThread.set(threadRef, message.messageRef)
      previousRef = message.messageRef
    }
  }

  private appendActivityFact(target: Pick<Projection, 'orderedFacts' | 'factsByThread'>, activity: AgentTeamActivity, occurredAt: string): void {
    const fact: AgentTeamThreadFact = Object.freeze({ kind: 'activity', sequence: activity.sequence, activity, occurredAt })
    target.orderedFacts.push(fact)
    const facts = target.factsByThread.get(activity.threadRef) ?? []
    facts.push(fact)
    target.factsByThread.set(activity.threadRef, facts)
  }

  /** In-place swap of one Message fact: the identity and sequence never move, so list order survives. */
  private replaceMessageFact(
    target: Pick<Projection, 'orderedFacts' | 'factsByThread' | 'messagesByRef'>,
    message: AgentTeamMessage,
  ): void {
    const facts = target.factsByThread.get(message.threadRef)
    const fact = facts?.find(candidate => candidate.kind === 'message' && candidate.message.messageRef === message.messageRef)
    if (facts === undefined || fact === undefined || fact.kind !== 'message') {
      throw new Error(`Message '${message.messageRef}' is missing from the projection`)
    }
    const next: AgentTeamThreadFact = Object.freeze({ ...fact, message })
    const orderedIndex = target.orderedFacts.indexOf(fact)
    if (orderedIndex < 0) throw new Error(`Message '${message.messageRef}' is missing from the ledger fact order`)
    target.orderedFacts[orderedIndex] = next
    facts[facts.indexOf(fact)] = next
    target.messagesByRef.set(message.messageRef, message)
  }

  /** Erase one Message fact from every timeline surface; the ledger record itself stays for audit. */
  private removeMessageFact(
    target: Pick<Projection, 'orderedFacts' | 'factsByThread' | 'messageCountByThread' | 'messagesByRef' | 'lastMessageByThread' | 'replyTargetByMessage' | 'mentionsByMessage' | 'messagesByRecipient' | 'recipientsByMessage'>,
    message: AgentTeamMessage,
  ): void {
    const facts = target.factsByThread.get(message.threadRef) ?? []
    const index = facts.findIndex(candidate => candidate.kind === 'message' && candidate.message.messageRef === message.messageRef)
    const fact = facts[index]
    if (fact === undefined || fact.kind !== 'message') {
      throw new Error(`Message '${message.messageRef}' is missing from the projection`)
    }
    facts.splice(index, 1)
    if (facts.length === 0) target.factsByThread.delete(message.threadRef)
    const orderedIndex = target.orderedFacts.indexOf(fact)
    if (orderedIndex < 0) throw new Error(`Message '${message.messageRef}' is missing from the ledger fact order`)
    target.orderedFacts.splice(orderedIndex, 1)
    target.messageCountByThread.set(message.threadRef, Math.max(0, (target.messageCountByThread.get(message.threadRef) ?? 1) - 1))
    target.messagesByRef.delete(message.messageRef)
    target.mentionsByMessage.delete(message.messageRef)
    for (const memberId of target.recipientsByMessage.get(message.messageRef) ?? []) {
      const remaining = (target.messagesByRecipient.get(memberId) ?? []).filter(entry => entry.ref !== message.messageRef)
      if (remaining.length === 0) target.messagesByRecipient.delete(memberId)
      else target.messagesByRecipient.set(memberId, remaining)
    }
    target.recipientsByMessage.delete(message.messageRef)
    target.replyTargetByMessage.delete(message.messageRef)
    this.reindexMessageReplies(target, message.threadRef)
  }

  /** Display ordinals are a per-Channel creation counter; the workspace filter happens at read time. */
  private recordTaskNumber(target: Projection, task: AgentTeamTask): void {
    const ordinal = (target.taskCountByChannel.get(task.channelRef) ?? 0) + 1
    target.taskCountByChannel.set(task.channelRef, ordinal)
    target.taskNumberByTask.set(task.taskRef, ordinal)
  }

  /**
   * Replay-order Attention observations, appended from committed Inbox deltas
   * only (the hypothetical read projection applies its delta directly). The
   * follow/unfollow decision mirrors the full replay scan it replaces: a
   * removal records only when Attention existed, and a set records unless it
   * is the Thread-creating Message (initial Attention) or merely advances the
   * same follow's watermark. Removals are evaluated before sets, exactly like
   * the scan's loop order.
   */
  private recordAttentionObservations(target: Projection, operation: AgentTeamOperation, delta: AgentTeamInboxDelta): void {
    if (delta.attention.removed.length === 0 && delta.attention.set.length === 0) return
    const retired = new Set<string>()
    for (const key of delta.attention.removed) {
      retired.add(this.attentionKey(key.memberId, key.threadRef))
      if (!target.attention.has(this.attentionKey(key.memberId, key.threadRef))) continue
      this.appendObservation(target, key.threadRef, { sequence: operation.sequence, memberId: key.memberId, action: 'unfollow' })
    }
    for (const next of delta.attention.set) {
      const key = this.attentionKey(next.memberId, next.threadRef)
      const prior = retired.has(key) ? undefined : target.attention.get(key)
      if (operation.kind === 'team/message-sent' || (prior !== undefined && prior.startSequence === next.startSequence)) continue
      this.appendObservation(target, next.threadRef, { sequence: operation.sequence, memberId: next.memberId, action: 'follow' })
    }
  }

  private appendObservation(target: Projection, threadRef: AgentTeamThreadRef, observation: AgentTeamAttentionObservation): void {
    const observations = target.observationsByThread.get(threadRef) ?? []
    observations.push(Object.freeze(observation))
    target.observationsByThread.set(threadRef, observations)
  }

  private applyInboxDelta(target: Projection, delta: AgentTeamInboxDelta): void {
    for (const key of delta.attention.removed) {
      target.attention.delete(this.attentionKey(key.memberId, key.threadRef))
      const followers = target.attentionByThread.get(key.threadRef)
      if (followers !== undefined) {
        followers.delete(key.memberId)
        if (followers.size === 0) target.attentionByThread.delete(key.threadRef)
      }
      const threads = target.attentionThreadsByMember.get(key.memberId)
      if (threads !== undefined) {
        threads.delete(key.threadRef)
        if (threads.size === 0) target.attentionThreadsByMember.delete(key.memberId)
      }
    }
    for (const attention of delta.attention.set) {
      target.attention.set(this.attentionKey(attention.memberId, attention.threadRef), attention)
      const followers = target.attentionByThread.get(attention.threadRef) ?? new Set<AgentTeamMemberId>()
      followers.add(attention.memberId)
      target.attentionByThread.set(attention.threadRef, followers)
      const threads = target.attentionThreadsByMember.get(attention.memberId) ?? new Set<AgentTeamThreadRef>()
      threads.add(attention.threadRef)
      target.attentionThreadsByMember.set(attention.memberId, threads)
    }
    for (const marker of delta.directMarkers.removed) {
      target.directMarkers.delete(this.directMarkerKey(marker))
      this.removeBucketedMarker(target.directMarkersByMember, marker.memberId, marker.threadRef, this.directMarkerKey(marker), candidate => this.directMarkerKey(candidate))
    }
    for (const marker of delta.directMarkers.added) {
      target.directMarkers.set(this.directMarkerKey(marker), marker)
      this.insertBucketedMarker(target.directMarkersByMember, marker.memberId, marker.threadRef, marker)
    }
    for (const marker of delta.activityMarkers.removed) {
      target.activityMarkers.delete(this.activityMarkerKey(marker))
      this.removeBucketedMarker(target.activityMarkersByMember, marker.memberId, marker.threadRef, this.activityMarkerKey(marker), candidate => this.activityMarkerKey(candidate))
    }
    for (const marker of delta.activityMarkers.added) {
      target.activityMarkers.set(this.activityMarkerKey(marker), marker)
      this.insertBucketedMarker(target.activityMarkersByMember, marker.memberId, marker.threadRef, marker)
    }
  }

  /** Insert into the Member's Thread bucket keeping the sequence order the read path must see. */
  private insertBucketedMarker<M extends { readonly sequence: number }>(
    index: Map<AgentTeamMemberId, Map<AgentTeamThreadRef, M[]>>,
    memberId: AgentTeamMemberId,
    threadRef: AgentTeamThreadRef,
    marker: M,
  ): void {
    const threads = index.get(memberId) ?? new Map<AgentTeamThreadRef, M[]>()
    index.set(memberId, threads)
    const bucket = threads.get(threadRef) ?? []
    threads.set(threadRef, bucket)
    let position = bucket.length
    while (position > 0 && bucket[position - 1]!.sequence > marker.sequence) position -= 1
    bucket.splice(position, 0, marker)
  }

  private removeBucketedMarker<M>(
    index: Map<AgentTeamMemberId, Map<AgentTeamThreadRef, M[]>>,
    memberId: AgentTeamMemberId,
    threadRef: AgentTeamThreadRef,
    key: string,
    identityOf: (marker: M) => string,
  ): void {
    const threads = index.get(memberId)
    const bucket = threads?.get(threadRef)
    if (bucket === undefined) return
    const position = bucket.findIndex(item => identityOf(item) === key)
    if (position >= 0) bucket.splice(position, 1)
    if (bucket.length === 0) {
      threads!.delete(threadRef)
      if (threads!.size === 0) index.delete(memberId)
    }
  }

  private prepareRead(memberId: AgentTeamMemberId, workspaceId: WorkspaceId, request: { threadRef?: AgentTeamThreadRef | undefined; taskRef?: AgentTeamTaskRef | undefined }): PreparedRead {
    return this.prepareReadFrom(this.state, memberId, workspaceId, request)
  }

  /**
   * Derive the durable receipt of one Thread read from a prior projection: the
   * Thread it targeted, the watermark it reaches, the Attention row it writes
   * and the Inbox delta it consumes. This is the whole durable content of a
   * receipt-shaped read and the only thing `validateRecords` re-derives for
   * one; the picture derivation below builds on the same result, so the two can
   * never drift.
   */
  private prepareReadReceiptFrom(projection: Projection, memberId: AgentTeamMemberId, workspaceId: WorkspaceId, request: { threadRef?: AgentTeamThreadRef | undefined; taskRef?: AgentTeamTaskRef | undefined }): PreparedReadReceipt {
    const { task, thread, channelRef } = this.threadContextFrom(projection, workspaceId, request)
    if (memberId !== AGENT_TEAM_HUMAN_MEMBER_ID) {
      const member = projection.members.get(memberId)
      if (member === undefined || !projection.memberships.get(channelRef)?.has(member.memberId)) {
        throw new Error(`Agent Member '${memberId}' is not authorized for Channel '${channelRef}'`)
      }
    }
    const attention = this.attentionForFrom(projection, memberId, thread.threadRef)
    const unread = this.unreadForFrom(projection, memberId, thread.threadRef)
    const unreadFacts = unread.slice(0, 20)
    // Direct markers are sparse acknowledgements, not part of the contiguous
    // follower watermark. Consuming an old marker after a later follow must
    // never move that watermark backwards.
    const ordinaryUnread = unreadFacts.filter(item => item.fact.sequence >= (attention?.startSequence ?? Number.MAX_SAFE_INTEGER)
      && this.visibleToFollower(item.fact, memberId))
    const readThroughSequence = Math.max(attention?.readThroughSequence ?? 0, ordinaryUnread.at(-1)?.fact.sequence ?? 0)
    const nextAttention = attention === undefined || readThroughSequence === attention.readThroughSequence ? []
      : [Object.freeze({ ...attention, readThroughSequence })]
    const consumedDirectMarkers = new Set(unreadFacts.flatMap(item => item.direct && item.fact.kind === 'message'
      ? [this.directMarkerKey({ memberId, threadRef: thread.threadRef, messageRef: item.fact.message.messageRef })] : []))
    const consumed = this.directMarkersForFrom(projection, memberId, thread.threadRef)
      .filter(marker => consumedDirectMarkers.has(this.directMarkerKey(marker)))
    const activityMarkers = this.activityMarkersForFrom(projection, memberId, thread.threadRef)
      .filter(marker => unreadFacts.some(item => item.fact.kind === 'activity' && item.fact.activity.activityRef === marker.activityRef))
    const inbox = this.inboxDelta(nextAttention, [], [], consumed, [], activityMarkers)
    return Object.freeze({ ...(task === undefined ? {} : { task }), thread, unread,
      ...(attention === undefined ? {} : { attentionBefore: attention }), readThroughSequence,
      ...(attention === undefined ? {} : { attention: nextAttention[0] ?? attention }),
      consumedDirectMarkers: Object.freeze(consumed), inbox })
  }

  /** Derive the only legal durable result of one Thread read from a prior projection. */
  private prepareReadFrom(projection: Projection, memberId: AgentTeamMemberId, workspaceId: WorkspaceId, request: { threadRef?: AgentTeamThreadRef | undefined; taskRef?: AgentTeamTaskRef | undefined }): PreparedRead {
    const receipt = this.prepareReadReceiptFrom(projection, memberId, workspaceId, request)
    const { task, thread } = receipt
    const anchor = this.threadAnchorFrom(projection, thread.threadRef)
    // The first read of a Thread after following also shows the bounded
    // background that preceded the follow, so a reader sees what they joined.
    const firstRead = receipt.attentionBefore !== undefined && receipt.attentionBefore.readThroughSequence < receipt.attentionBefore.startSequence
    const unreadFactKeys = new Set(receipt.unread.map(item => this.threadFactKey(item.fact)))
    const background = firstRead
      ? this.threadFactsFrom(projection, thread.threadRef)
        .filter((fact): fact is Extract<AgentTeamThreadFact, { kind: 'message' }> => fact.kind === 'message'
          && fact.sequence < receipt.attentionBefore!.startSequence)
        .map(fact => Object.freeze({ kind: 'message' as const, sequence: fact.sequence, message: fact.message,
          mentions: projection.mentionsByMessage.get(fact.message.messageRef) ?? [],
          occurredAt: this.occurredAtForFactFrom(projection, fact.sequence, fact.message.occurredAt) }))
        .filter(fact => !unreadFactKeys.has(this.threadFactKey(fact))).slice(-12)
      : []
    const combined = [...background.map(fact => this.readFactFrom(projection, memberId, fact, false)), ...receipt.unread.slice(0, 20)]
      .sort((left, right) => left.fact.sequence - right.fact.sequence)
    const remainingUnreadCount = this.remainingUnreadAfter(projection, memberId, receipt)
    // What this bounded read leaves behind it: the Thread facts that precede the
    // watermark it reaches, which is where this reader now stands in the Thread
    // and how much of it that position has never shown it. Anchoring on the
    // watermark rather than on the response's own oldest fact is what keeps a
    // returning reader honest — the background window starts at the Thread's
    // first fact whenever the Thread is short enough to fit it, so measuring
    // from the response would report nothing behind a reader that has in fact
    // never read the Thread. Derived from the projection the read resolved
    // against, like every other field of this picture, so a replay re-derives
    // the same number.
    const earlierFactCount = this.threadFactsFrom(projection, thread.threadRef)
      .filter(fact => fact.sequence < receipt.readThroughSequence).length
    return Object.freeze({ ...receipt, claims: task === undefined ? Object.freeze([]) : this.claimsForTaskFrom(projection, task.taskRef), anchor,
      anchorMentions: projection.mentionsByMessage.get(anchor.messageRef) ?? [],
      facts: Object.freeze(combined), remainingUnreadCount, earlierFactCount })
  }

  private readFactFrom(projection: Projection, memberId: AgentTeamMemberId, fact: AgentTeamThreadFact, unread: boolean): AgentTeamThreadReadFact {
    return Object.freeze({ fact, unread, direct: fact.kind === 'message'
      && projection.directMarkers.has(this.directMarkerKey({ memberId, threadRef: fact.message.threadRef,
        messageRef: fact.message.messageRef, sequence: fact.sequence })) })
  }

  private unreadFor(memberId: AgentTeamMemberId, threadRef: AgentTeamThreadRef): readonly AgentTeamThreadReadFact[] {
    return this.unreadForFrom(this.state, memberId, threadRef)
  }

  private unreadForFrom(projection: Projection, memberId: AgentTeamMemberId, threadRef: AgentTeamThreadRef): readonly AgentTeamThreadReadFact[] {
    const attention = this.attentionForFrom(projection, memberId, threadRef)
    const directKeys = new Set(this.directMarkersForFrom(projection, memberId, threadRef).map(marker => this.directMarkerKey(marker)))
    const activityKeys = new Set(this.activityMarkersForFrom(projection, memberId, threadRef).map(marker => this.activityMarkerKey(marker)))
    const result: AgentTeamThreadReadFact[] = []
    for (const fact of this.threadFactsFrom(projection, threadRef)) {
      if (this.isUnreadFact(fact, memberId, threadRef, attention, directKeys, activityKeys)) {
        result.push(this.readFactFrom(projection, memberId, fact, true))
      }
    }
    return Object.freeze(result)
  }

  /**
   * The single authority on "this fact is unread for this reader". The picture
   * derivation and the remaining-count derivation both go through it, so the
   * count a read reports can never disagree with the facts it lists. Marker
   * membership arrives as key sets: the caller may be looking at a state the
   * projection has not applied yet.
   */
  private isUnreadFact(
    fact: AgentTeamThreadFact,
    memberId: AgentTeamMemberId,
    threadRef: AgentTeamThreadRef,
    attention: AgentTeamThreadAttention | undefined,
    directKeys: ReadonlySet<string>,
    activityKeys: ReadonlySet<string>,
  ): boolean {
    // A recalled instruction is dead: its fact may remain for audit, but it is
    // never unread work again, whatever stale markers it still carries.
    if (fact.kind === 'message' && fact.message.recalledAt !== undefined) return false
    const marker = fact.kind === 'message' && directKeys.has(this.directMarkerKey({ memberId, threadRef,
      messageRef: fact.message.messageRef, sequence: fact.sequence }))
    const activityMarker = fact.kind === 'activity' && activityKeys.has(this.activityMarkerKey({ memberId, threadRef,
      activityRef: fact.activity.activityRef, sequence: fact.sequence }))
    const ordinary = attention !== undefined && fact.sequence >= attention.startSequence
      && fact.sequence > attention.readThroughSequence && this.visibleToFollower(fact, memberId)
    return marker || activityMarker || ordinary
  }

  /**
   * Unread count once this read's own Inbox delta has been applied, derived
   * without materializing a hypothetical projection. The delta can only touch
   * the reader's own Attention row and its own marker keys in one Thread, and
   * every lookup in `isUnreadFact` is scoped to that same (member, Thread)
   * pair, so the post-delta state is the Attention row the receipt already
   * derived plus those marker keys with the delta's own removals and additions
   * applied.
   */
  private remainingUnreadAfter(projection: Projection, memberId: AgentTeamMemberId, receipt: PreparedReadReceipt): number {
    const threadRef = receipt.thread.threadRef
    const directKeys = new Set(this.directMarkersForFrom(projection, memberId, threadRef).map(marker => this.directMarkerKey(marker)))
    for (const marker of receipt.inbox.directMarkers.removed) directKeys.delete(this.directMarkerKey(marker))
    for (const marker of receipt.inbox.directMarkers.added) directKeys.add(this.directMarkerKey(marker))
    const activityKeys = new Set(this.activityMarkersForFrom(projection, memberId, threadRef).map(marker => this.activityMarkerKey(marker)))
    for (const marker of receipt.inbox.activityMarkers.removed) activityKeys.delete(this.activityMarkerKey(marker))
    for (const marker of receipt.inbox.activityMarkers.added) activityKeys.add(this.activityMarkerKey(marker))
    let count = 0
    for (const fact of this.threadFactsFrom(projection, threadRef)) {
      if (this.isUnreadFact(fact, memberId, threadRef, receipt.attention, directKeys, activityKeys)) count += 1
    }
    return count
  }

  private visibleToFollower(fact: AgentTeamThreadFact, memberId: AgentTeamMemberId): boolean {
    const sender = fact.kind === 'message' ? fact.message.sender : fact.activity.actor
    return sender !== memberId
  }

  private firstFactAtOrAfter(facts: readonly AgentTeamThreadFact[], sequence: number): number {
    let low = 0
    let high = facts.length
    while (low < high) {
      const middle = Math.floor((low + high) / 2)
      if (facts[middle]!.sequence < sequence) low = middle + 1
      else high = middle
    }
    return low
  }

  private threadFacts(threadRef: AgentTeamThreadRef): readonly AgentTeamThreadFact[] {
    return this.threadFactsFrom(this.state, threadRef)
  }

  private threadFactsFrom(projection: Projection, threadRef: AgentTeamThreadRef): readonly AgentTeamThreadFact[] {
    return projection.factsByThread.get(threadRef) ?? []
  }

  /**
   * The one per-fact instant projection: a fact's wall-clock time is the
   * occurredAt of the ledger operation that committed it, looked up by
   * sequence inside the same read snapshot. Every agent-facing surface
   * (Thread facts, notifications, DM history, mutation results) resolves
   * through this single path, never a second parallel lookup.
   */
  private occurredAtForFactFrom(projection: Projection, sequence: number, fallback?: string | undefined): string {
    if (fallback !== undefined) return fallback
    // Facts arrive in ledger sequence order and `ordered` is append-only, so
    // the entry at index sequence - 1 is the committing operation. The index
    // read is guarded for hypothetical projections whose prefix has not yet
    // caught up; those callers always pass an explicit fallback instead.
    const operation = projection.ordered[sequence - 1]
    return operation?.occurredAt ?? ''
  }

  private messageInboxDelta(
    message: AgentTeamMessage,
    sender: AgentTeamMemberId,
    mentions: readonly AgentTeamMemberId[],
    attention: readonly AgentTeamThreadAttention[],
  ): AgentTeamInboxDelta {
    const markers = mentions.map(memberId => Object.freeze({ memberId, threadRef: message.threadRef,
      messageRef: message.messageRef, sequence: message.sequence }))
    return this.inboxDelta(attention, [], markers)
  }

  /**
   * The edit re-delivery delta: direct markers re-added exactly for the
   * mentioned Members who have already read through the Message. Members who
   * never read it keep their original marker and will simply read the new
   * body; re-adding for them would collide with the live marker.
   */
  private editRedeliveryDeltaFrom(projection: Projection, message: AgentTeamMessage): AgentTeamInboxDelta {
    const readThrough = (memberId: AgentTeamMemberId): boolean => {
      const attention = this.attentionForFrom(projection, memberId, message.threadRef)
      return attention !== undefined && attention.readThroughSequence >= message.sequence
    }
    const readded = (projection.mentionsByMessage.get(message.messageRef) ?? [])
      .filter(memberId => readThrough(memberId))
      .map(memberId => Object.freeze({ memberId, threadRef: message.threadRef,
        messageRef: message.messageRef, sequence: message.sequence }))
    return this.inboxDelta([], [], readded)
  }

  /** The recall cleanup delta: every direct marker still held on the Message, removed. */
  private recallCleanupDeltaFrom(projection: Projection, message: AgentTeamMessage): AgentTeamInboxDelta {
    const removed = [...projection.directMarkers.values()]
      .filter(marker => marker.messageRef === message.messageRef)
      .map(marker => Object.freeze({ ...marker }))
    return this.inboxDelta([], [], [], removed)
  }

  private closeThreadInbox(activity: AgentTeamTaskActivity, threadRef: AgentTeamThreadRef): AgentTeamInboxDelta {
    return this.closeThreadInboxFrom(this.state, activity, threadRef)
  }

  private closeThreadInboxFrom(projection: Projection, activity: AgentTeamTaskActivity, threadRef: AgentTeamThreadRef): AgentTeamInboxDelta {
    const recipients = [...projection.attention.values()]
      .filter(attention => attention.threadRef === threadRef && attention.memberId !== activity.actor)
      .map(attention => attention.memberId)
    const removed = [...projection.attention.values()].filter(attention => attention.threadRef === threadRef)
      .map(attention => Object.freeze({ memberId: attention.memberId, threadRef: attention.threadRef }))
    const activityMarkers = recipients.map(memberId => Object.freeze({ memberId, threadRef,
      activityRef: activity.activityRef, sequence: activity.sequence }))
    return this.inboxDelta([], removed, [], [...projection.directMarkers.values()].filter(marker => marker.threadRef === threadRef),
      activityMarkers, [...projection.activityMarkers.values()].filter(marker => marker.threadRef === threadRef))
  }

  /**
   * Acceptance notifies every done Claim owner — pre-finished (the normal
   * flow) and atomically completed (early acceptance) alike — through
   * activity markers regardless of whether they still follow the Thread.
   * The actor never notifies itself. Legacy records without the acceptance
   * discriminator keep the old completed-only wake semantics on replay.
   */
  private acceptThreadInbox(activity: AgentTeamTaskActivity, threadRef: AgentTeamThreadRef, acceptedOwners: readonly AgentTeamMemberId[]): AgentTeamInboxDelta {
    if (acceptedOwners.length === 0) return this.inboxDelta()
    const recipients = [...new Set(acceptedOwners)].filter(memberId => memberId !== activity.actor)
    const markers = recipients.map(memberId => Object.freeze({ memberId, threadRef,
      activityRef: activity.activityRef, sequence: activity.sequence }))
    return this.inboxDelta([], [], [], [], markers)
  }

  private acceptThreadInboxFrom(projection: Projection, activity: AgentTeamTaskActivity, threadRef: AgentTeamThreadRef, claimRefs: readonly AgentTeamClaimRef[]): AgentTeamInboxDelta {
    if (claimRefs.length === 0) return this.inboxDelta()
    const owners = claimRefs.map(claimRef => projection.claims.get(claimRef)?.owner).filter(owner => owner !== undefined)
    return this.acceptThreadInbox(activity, threadRef, owners)
  }

  private reopenThreadInbox(activity: AgentTeamTaskActivity, threadRef: AgentTeamThreadRef): AgentTeamInboxDelta {
    return this.reopenThreadInboxFrom(this.state, activity, threadRef)
  }

  private reopenThreadInboxFrom(projection: Projection, activity: AgentTeamTaskActivity, threadRef: AgentTeamThreadRef): AgentTeamInboxDelta {
    const recipients = new Set([...projection.activityMarkers.values()]
      .filter(marker => marker.threadRef === threadRef).map(marker => marker.memberId))
    const markers = [...recipients].map(memberId => Object.freeze({ memberId, threadRef,
      activityRef: activity.activityRef, sequence: activity.sequence }))
    return this.inboxDelta([], [], [], [], markers)
  }

  /** Promotion wakes every current follower; the Human actor never follows, so no recipient filter is needed. */
  private promoteThreadInbox(activity: AgentTeamTaskActivity, threadRef: AgentTeamThreadRef): AgentTeamInboxDelta {
    return this.promoteThreadInboxFrom(this.state, activity, threadRef)
  }

  private promoteThreadInboxFrom(projection: Projection, activity: AgentTeamTaskActivity, threadRef: AgentTeamThreadRef): AgentTeamInboxDelta {
    const markers = [...projection.attention.values()]
      .filter(attention => attention.threadRef === threadRef && attention.memberId !== activity.actor)
      .map(attention => Object.freeze({ memberId: attention.memberId, threadRef,
        activityRef: activity.activityRef, sequence: activity.sequence }))
    return this.inboxDelta([], [], [], [], markers)
  }

  private removeMemberThreadInbox(memberId: AgentTeamMemberId, threadRefs: ReadonlySet<AgentTeamThreadRef>): AgentTeamInboxDelta {
    return this.removeMemberThreadInboxFrom(this.state, memberId, threadRefs)
  }

  private removeMemberThreadInboxFrom(projection: Projection, memberId: AgentTeamMemberId, threadRefs: ReadonlySet<AgentTeamThreadRef>): AgentTeamInboxDelta {
    const removed = [...projection.attention.values()].filter(attention => attention.memberId === memberId && threadRefs.has(attention.threadRef))
      .map(attention => Object.freeze({ memberId, threadRef: attention.threadRef }))
    const markers = [...projection.directMarkers.values()].filter(marker => marker.memberId === memberId && threadRefs.has(marker.threadRef))
    const activityMarkers = [...projection.activityMarkers.values()].filter(marker => marker.memberId === memberId && threadRefs.has(marker.threadRef))
    return this.inboxDelta([], removed, [], markers, [], activityMarkers)
  }

  /** Attention and marker cleanup for EVERY Member on the given Threads. */
  private channelArchivalInbox(threadRefs: ReadonlySet<AgentTeamThreadRef>): AgentTeamInboxDelta {
    return this.channelArchivalInboxFrom(this.state, threadRefs)
  }

  private channelArchivalInboxFrom(projection: Projection, threadRefs: ReadonlySet<AgentTeamThreadRef>): AgentTeamInboxDelta {
    const removed = [...projection.attention.values()].filter(attention => threadRefs.has(attention.threadRef))
      .map(attention => Object.freeze({ memberId: attention.memberId, threadRef: attention.threadRef }))
    const markers = [...projection.directMarkers.values()].filter(marker => threadRefs.has(marker.threadRef))
    const activityMarkers = [...projection.activityMarkers.values()].filter(marker => threadRefs.has(marker.threadRef))
    return this.inboxDelta([], removed, [], markers, [], activityMarkers)
  }

  private inboxDelta(
    set: readonly AgentTeamThreadAttention[] = [],
    removed: readonly AgentTeamThreadAttentionKey[] = [],
    addedMarkers: readonly AgentTeamDirectMarker[] = [],
    removedMarkers: readonly AgentTeamDirectMarker[] = [],
    addedActivityMarkers: readonly AgentTeamActivityMarker[] = [],
    removedActivityMarkers: readonly AgentTeamActivityMarker[] = [],
  ): AgentTeamInboxDelta {
    return Object.freeze({
      attention: Object.freeze({ set: Object.freeze(set), removed: Object.freeze(removed) }),
      directMarkers: Object.freeze({ added: Object.freeze(addedMarkers), removed: Object.freeze(removedMarkers) }),
      activityMarkers: Object.freeze({ added: Object.freeze(addedActivityMarkers), removed: Object.freeze(removedActivityMarkers) }),
    })
  }

  private startAttention(memberId: AgentTeamMemberId, threadRef: AgentTeamThreadRef, startSequence: number): AgentTeamThreadAttention {
    return Object.freeze({ memberId, threadRef, startSequence, readThroughSequence: Math.max(0, startSequence - 1) })
  }

  private followAttention(memberId: AgentTeamMemberId, threadRef: AgentTeamThreadRef): AgentTeamThreadAttention {
    return this.followAttentionFrom(this.state, memberId, threadRef)
  }

  private followAttentionFrom(projection: Projection, memberId: AgentTeamMemberId, threadRef: AgentTeamThreadRef): AgentTeamThreadAttention {
    const tail = this.threadFactsFrom(projection, threadRef).at(-1)?.sequence ?? 1
    return Object.freeze({ memberId, threadRef, startSequence: tail + 1, readThroughSequence: tail })
  }

  private currentTail(threadRef: AgentTeamThreadRef): number {
    return this.threadFacts(threadRef).at(-1)?.sequence ?? 1
  }

  private attentionFor(memberId: AgentTeamMemberId, threadRef: AgentTeamThreadRef): AgentTeamThreadAttention | undefined {
    return this.attentionForFrom(this.state, memberId, threadRef)
  }

  private attentionForFrom(projection: Projection, memberId: AgentTeamMemberId, threadRef: AgentTeamThreadRef): AgentTeamThreadAttention | undefined {
    return projection.attention.get(this.attentionKey(memberId, threadRef))
  }

  private isFollowing(threadRef: AgentTeamThreadRef, memberId: AgentTeamMemberId): boolean {
    return this.attentionFor(memberId, threadRef) !== undefined
  }

  private isFollowingFrom(projection: Projection, threadRef: AgentTeamThreadRef, memberId: AgentTeamMemberId): boolean {
    return this.attentionForFrom(projection, memberId, threadRef) !== undefined
  }

  private directMarkersFor(memberId: AgentTeamMemberId, threadRef: AgentTeamThreadRef): readonly AgentTeamDirectMarker[] {
    return this.directMarkersForFrom(this.state, memberId, threadRef)
  }

  private directMarkersForFrom(projection: Projection, memberId: AgentTeamMemberId, threadRef: AgentTeamThreadRef): readonly AgentTeamDirectMarker[] {
    // A frozen copy, not the live bucket: callers may hand the array to an
    // Inbox delta that freezes it, which must not freeze the derived index.
    const markers = projection.directMarkersByMember.get(memberId)?.get(threadRef)
    return markers === undefined ? [] : Object.freeze([...markers])
  }

  private activityMarkersForFrom(projection: Projection, memberId: AgentTeamMemberId, threadRef: AgentTeamThreadRef): readonly AgentTeamActivityMarker[] {
    const markers = projection.activityMarkersByMember.get(memberId)?.get(threadRef)
    return markers === undefined ? [] : Object.freeze([...markers])
  }

  private issueConfirmation(
    actor: AgentTeamHumanActor | AgentTeamMemberActor,
    workspaceId: WorkspaceId,
    channelRef: AgentTeamChannelRef,
    body: string,
    recipients: readonly AgentTeamMemberId[],
    task?: AgentTeamTask,
    thread?: AgentTeamThread,
  ): AgentTeamConfirmationRequired {
    if (actor.kind !== 'human') throw new Error('only Human may invite an unfollowed Agent')
    for (const [token, confirmation] of this.confirmations) if (confirmation.actor === actor.memberId) this.confirmations.delete(token)
    const confirmationToken = `confirmation:${randomUUID()}` as AgentTeamConfirmationToken
    this.confirmations.set(confirmationToken, Object.freeze({ actor: actor.memberId, workspaceId, channelRef,
      ...(task === undefined ? {} : { taskRef: task.taskRef }), ...(thread === undefined ? {} : { threadRef: thread.threadRef }),
      body, recipients, attention: recipients.map(memberId => thread !== undefined && this.isFollowing(thread.threadRef, memberId)),
      memberStates: recipients.map(memberId => this.state.members.get(memberId)?.state ?? 'enabled') }))
    return Object.freeze({ kind: 'confirmation_required', confirmationToken, workspaceId, channelRef,
      recipients: Object.freeze(recipients.filter(memberId => this.state.members.has(memberId) && (thread === undefined || !this.isFollowing(thread.threadRef, memberId)))),
      ...(task === undefined ? {} : { taskRef: task.taskRef }), ...(thread === undefined ? {} : { threadRef: thread.threadRef, revision: thread.revision }) })
  }

  private consumeConfirmation(
    token: AgentTeamConfirmationToken,
    actor: AgentTeamHumanActor | AgentTeamMemberActor,
    workspaceId: WorkspaceId,
    channelRef: AgentTeamChannelRef,
    task: AgentTeamTask | undefined,
    thread: AgentTeamThread | undefined,
    body: string,
    recipients: readonly AgentTeamMemberId[],
  ): void {
    const confirmation = this.confirmations.get(token)
    this.confirmations.delete(token)
    const attention = recipients.map(memberId => thread !== undefined && this.isFollowing(thread.threadRef, memberId))
    const states = recipients.map(memberId => this.state.members.get(memberId)?.state ?? 'enabled')
    if (confirmation === undefined || confirmation.actor !== actor.memberId || confirmation.workspaceId !== workspaceId
      || confirmation.channelRef !== channelRef || confirmation.taskRef !== task?.taskRef || confirmation.threadRef !== thread?.threadRef
      || confirmation.body !== body || !this.sameList(confirmation.recipients, recipients)
      || !this.sameList(confirmation.attention, attention) || !this.sameList(confirmation.memberStates, states)) {
      throw new Error('confirmation token is invalid or expired')
    }
  }

  private assertMentionTargets(channel: AgentTeamChannel, recipients: readonly AgentTeamMemberId[]): void {
    for (const memberId of recipients) {
      if (memberId === AGENT_TEAM_HUMAN_MEMBER_ID) continue
      const member = this.requireMember(memberId)
      if (member.state === 'inactive' || member.state === 'archived' || !this.participatesIn(member.memberId, channel.workspaceId) || !this.isChannelMember(channel.channelRef, memberId)) {
        throw new Error(`Agent Member '${memberId}' is not authorized for Channel '${channel.channelRef}'`)
      }
    }
  }

  private unreadRequired(task: AgentTeamTask | undefined, thread: AgentTeamThread, unread: readonly AgentTeamThreadReadFact[]): AgentTeamUnreadRequired {
    return Object.freeze({ kind: 'unread_required', ...(task === undefined ? {} : { taskRef: task.taskRef }), threadRef: thread.threadRef,
      revision: thread.revision, unreadCount: unread.length, directCount: unread.filter(item => item.direct).length })
  }

  private staleRevision(task: AgentTeamTask | undefined, thread: AgentTeamThread, expectedRevision: number): AgentTeamStaleRevision {
    return Object.freeze({ kind: 'stale_revision', ...(task === undefined ? {} : { taskRef: task.taskRef }), threadRef: thread.threadRef,
      expectedRevision, revision: thread.revision })
  }

  private releaseSummaries(
    claims: readonly AgentTeamClaim[],
    actor: AgentTeamMemberId,
    sequence: number,
  ): readonly AgentTeamClaimsReleasedActivity[] {
    const byThread = new Map<AgentTeamThreadRef, AgentTeamClaim[]>()
    for (const claim of claims) {
      const grouped = byThread.get(claim.threadRef) ?? []
      grouped.push(claim)
      byThread.set(claim.threadRef, grouped)
    }
    return Object.freeze([...byThread.entries()].map(([threadRef, grouped]) => Object.freeze({ activityRef: this.ref('activity'),
      kind: 'claims_released' as const, taskRef: grouped[0]!.taskRef, threadRef, actor, sequence,
      claimRefs: Object.freeze(grouped.map(claim => claim.claimRef).sort()) })))
  }

  private threadsForActivities(activities: readonly AgentTeamClaimsReleasedActivity[]): readonly AgentTeamThread[] {
    return Object.freeze(activities.map(activity => Object.freeze({ ...this.requireThread(activity.threadRef), revision: activity.sequence })))
  }

  private claimsForTask(taskRef: AgentTeamTaskRef): readonly AgentTeamClaim[] {
    return this.claimsForTaskFrom(this.state, taskRef)
  }

  private claimsForTaskFrom(projection: Projection, taskRef: AgentTeamTaskRef): readonly AgentTeamClaim[] {
    return Object.freeze([...projection.claims.values()].filter(claim => claim.taskRef === taskRef))
  }

  private claimsForVisibleTasks(tasks: readonly AgentTeamTask[]): readonly AgentTeamClaim[] {
    const refs = new Set(tasks.map(task => task.taskRef))
    return Object.freeze([...this.state.claims.values()].filter(claim => refs.has(claim.taskRef)))
  }

  /**
   * The team_view「活跃 task thread」radar for a Workspace: every visible Task
   * still in flight — in_progress or in_review, the two states a live Claim
   * keeps a Task in — newest activity first. Unlike `recentInboxItems`, this is
   * not a participation slice: admission is the Task being active in a Channel
   * the reader can see, whether or not the reader wrote in it, and a Thread
   * still holding the reader's unread is not excluded. Rows carry the same
   * `liveClaimOwners`口径 the Inbox and Channel feed already use, so 「谁在这个
   * Task 上」 never gains a second definition. Archived Channels are already
   * absent from `visibleTasks`, so their Tasks never reach here.
   */
  private activeTaskThreads(visibleTasks: readonly AgentTeamTask[],
    taskNumbers: ReadonlyMap<AgentTeamTaskRef, number>): readonly AgentTeamActiveTaskThread[] {
    const rows: { row: AgentTeamActiveTaskThread; sequence: number }[] = []
    for (const task of visibleTasks) {
      if (task.status !== 'in_progress' && task.status !== 'in_review') continue
      const thread = this.state.threads.get(task.threadRef)
      if (thread === undefined) continue
      const newest = (this.state.factsByThread.get(thread.threadRef) ?? []).at(-1)
      if (newest === undefined) continue
      const taskNumber = taskNumbers.get(task.taskRef)
      rows.push({
        row: Object.freeze({ taskRef: task.taskRef, threadRef: thread.threadRef, channelRef: task.channelRef,
          ...(taskNumber === undefined ? {} : { taskNumber }), status: task.status,
          subject: boundedAnchorPreview(this.threadAnchor(thread.threadRef)),
          members: this.liveClaimOwners(task), lastActivityAt: newest.occurredAt }),
        sequence: newest.sequence,
      })
    }
    rows.sort((left, right) => right.sequence - left.sequence || left.row.threadRef.localeCompare(right.row.threadRef))
    return Object.freeze(rows.map(entry => entry.row))
  }

  private tasksForClaims(claims: readonly AgentTeamClaim[], projected: ReadonlyMap<AgentTeamClaimRef, AgentTeamClaim>): readonly AgentTeamTask[] {
    return Object.freeze([...new Set(claims.map(claim => claim.taskRef))].map(taskRef => {
      const task = this.state.tasks.get(taskRef)!
      return Object.freeze({ ...task, status: this.deriveResolvedTaskStatus(task, projected.values()) })
    }))
  }

  /** Resolve one Task's Thread for a workspace-authorized actor; Member actors must belong to the Task's Channel. */
  private threadForActor(actor: AgentTeamHumanActor | AgentTeamMemberActor, workspaceId: WorkspaceId, taskRef: AgentTeamTaskRef): { readonly task: AgentTeamTask; readonly thread: AgentTeamThread } {
    const task = this.requireTask(workspaceId, taskRef)
    const thread = this.requireThread(task.threadRef)
    // Archived Channels do not exist on Team API surfaces: their Tasks and
    // Claims are unreachable for reads (listClaims) as for writes.
    this.assertThreadChannelActive(task.channelRef)
    if (actor.kind === 'member') this.requireMemberChannel(this.requireMember(actor.memberId), task.channelRef)
    return { task, thread }
  }

  /** Business outcomes that defer a thread write: unread work first, then a stale revision. */
  private deferredThreadWrite(actorMemberId: AgentTeamMemberId, task: AgentTeamTask | undefined, thread: AgentTeamThread, baseRevision: number): AgentTeamUnreadRequired | AgentTeamStaleRevision | undefined {
    const unread = this.unreadFor(actorMemberId, thread.threadRef)
    if (unread.length > 0) return this.unreadRequired(task, thread, unread)
    if (baseRevision !== thread.revision) return this.staleRevision(task, thread, baseRevision)
    return undefined
  }

  /** Commit projections shared by the Message-sent and Thread-replied results. */
  private committedMessageResult(operation: AgentTeamMessageSentOperation | AgentTeamThreadRepliedOperation, undelivered: readonly AgentTeamMemberId[] = []) {
    const redirected = operation.data.redirectedMentions ?? []
    return { kind: 'committed' as const, receipt: this.receipt(operation), message: operation.data.message,
      ...(operation.data.task === undefined ? {} : { task: operation.data.task }), thread: operation.data.thread, attention: operation.data.inbox.attention.set,
      directMarkers: operation.data.inbox.directMarkers.added,
      ...(undelivered.length === 0 ? {} : { undeliveredMentions: undelivered }),
      ...(redirected.length === 0 ? {} : { redirectedMentions: redirected }) }
  }

  private threadAnchor(threadRef: AgentTeamThreadRef): AgentTeamMessage {
    return this.threadAnchorFrom(this.state, threadRef)
  }

  private threadAnchorFrom(projection: Projection, threadRef: AgentTeamThreadRef): AgentTeamMessage {
    const anchor = projection.anchorByThread.get(threadRef)
    if (anchor === undefined) throw new Error(`Thread '${threadRef}' has no anchor Message`)
    return anchor
  }

  private threadFactKey(fact: AgentTeamThreadFact): string {
    return fact.kind === 'message' ? `message:${fact.message.messageRef}` : `activity:${fact.activity.activityRef}`
  }

  /**
   * Display numbers for Tasks: one counter per home Channel, in creation
   * order. This is the single numbering authority — Channel cards, Thread
   * headings, cross-channel ref resolution, and inbox renders all show the
   * ordinal the Task holds inside its own Channel. The ordinals are derived
   * at replay time (`taskNumberByTask`); this read only filters them to one
   * Workspace.
   */
  private taskNumbers(workspaceId: WorkspaceId): Map<AgentTeamTaskRef, number> {
    const numbers = new Map<AgentTeamTaskRef, number>()
    for (const [taskRef, taskNumber] of this.state.taskNumberByTask) {
      const task = this.state.tasks.get(taskRef)
      if (task === undefined || this.state.channels.get(task.channelRef)?.workspaceId !== workspaceId) continue
      numbers.set(taskRef, taskNumber)
    }
    return numbers
  }

  private hasActiveClaim(memberId: AgentTeamMemberId, taskRef: AgentTeamTaskRef): boolean {
    return this.hasActiveClaimFrom(this.state, memberId, taskRef)
  }

  private hasActiveClaimFrom(projection: Projection, memberId: AgentTeamMemberId, taskRef: AgentTeamTaskRef): boolean {
    return [...projection.claims.values()].some(claim => claim.owner === memberId && claim.taskRef === taskRef && claim.state === 'active')
  }

  private deriveResolvedTaskStatus(task: AgentTeamTask, claims: Iterable<AgentTeamClaim>): AgentTeamTask['status'] {
    return task.resolution === 'accepted' ? 'done' : task.resolution === 'closed' ? 'closed' : this.deriveTaskStatus(task.taskRef, claims)
  }

  private deriveTaskStatus(taskRef: AgentTeamTaskRef, claims: Iterable<AgentTeamClaim>): AgentTeamTask['status'] {
    const relevant = [...claims].filter(claim => claim.taskRef === taskRef)
    if (relevant.some(claim => claim.state === 'active')) return 'in_progress'
    if (relevant.some(claim => claim.state === 'done')) return 'in_review'
    return 'todo'
  }

  private setMemberState(request: AgentTeamAuthorizedSetMemberStateRequest, state: 'enabled' | 'suspended'): Promise<AgentTeamLedgerResult<AgentTeamDurableMemberResult>> {
    return this.enqueue(async () => {
      const existing = this.state.byRequest.get(request.requestId)
      if (existing !== undefined) {
        this.assertSameMemberState(existing, request, state)
        return this.resolved(this.memberResult(existing))
      }
      this.assertHumanActor(request.actor)
      const member = this.requireMember(request.memberId)
      const prior = state === 'suspended' ? 'enabled' : 'suspended'
      if (member.state !== prior) throw new Error(`Agent Member '${member.memberId}' is already ${member.state}`)
      const next = Object.freeze({ ...member, state })
      const operation: AgentTeamMemberSuspendedOperation | AgentTeamMemberResumedOperation = state === 'suspended'
        ? Object.freeze({ ...this.operationBase(request, this.nextSequence()), kind: 'team/member-suspended', data: Object.freeze({ member: next }) })
        : Object.freeze({ ...this.operationBase(request, this.nextSequence()), kind: 'team/member-resumed', data: Object.freeze({ member: next }) })
      await this.table.put(operation.operationId, operation)
      this.apply(operation)
      this.confirmations.clear()
      return this.committed(this.memberResult(operation))
    })
  }

  private assertActorForWorkspace(actor: AgentTeamHumanActor | AgentTeamMemberActor, workspaceId: WorkspaceId): AgentTeamHumanActor | AgentTeamMemberActor {
    if (actor.kind === 'human') {
      this.assertHumanActor(actor)
      return actor
    }
    const member = this.assertMemberActor(actor)
    if (!this.participatesIn(member.memberId, workspaceId)) throw new Error('Member cannot mutate another Workspace')
    return actor
  }

  private assertHumanActor(actor: AgentTeamHumanActor | AgentTeamAssistantActor | AgentTeamMemberActor): void {
    const initialization = this.initialization()
    // memberId is the durable Human authority; the handle is display-only.
    if (actor.kind !== 'human' || actor.memberId !== initialization.data.humanMemberId) {
      throw new Error('agent-team operation lacks Human authority')
    }
  }

  private assertAssistantActor(actor: AgentTeamAssistantActor): void {
    // The Team Assistant is a fixed Host-owned identity: only the exact
    // constant passes, and no operation kind ever widens it to administer.
    if (actor.kind !== 'assistant' || actor.memberId !== AGENT_TEAM_ASSISTANT_MEMBER_ID) {
      throw new Error('agent-team operation lacks Team Assistant authority')
    }
  }

  private assertMemberActor(actor: AgentTeamMemberActor): AgentTeamAgentMember {
    const member = this.requireMember(actor.memberId)
    if (member.state !== 'enabled' || member.stopState?.phase === 'stopped' || member.handle !== actor.handle) throw new Error('agent-team operation lacks enabled Member authority')
    return member
  }

  /**
   * The free/busy delivery gate. While a Member is `free` or `busy`, only the
   * Human and its Workspace's designated Team leader may reach it — Team
   * Assistant notices and other Members' sends are refused pre-commit, so a
   * blocked send leaves no ledger fact at all. Enforced inside the ledger
   * because mention targets are derived under the ledger lock; the Host never
   * sees the raw body.
   */
  private assertDeliveryReachable(actor: AgentTeamHumanActor | AgentTeamAssistantActor | AgentTeamMemberActor, workspaceId: WorkspaceId, recipientIds: readonly AgentTeamMemberId[]): void {
    if (actor.kind === 'human') return
    const senderMemberId = actor.kind === 'member' ? actor.memberId : undefined
    const blocked = recipientIds.filter(memberId => {
      if (memberId === AGENT_TEAM_HUMAN_MEMBER_ID || memberId === AGENT_TEAM_ASSISTANT_MEMBER_ID) return false
      if (senderMemberId !== undefined && memberId === senderMemberId) return false
      const member = this.state.members.get(memberId)
      if (member === undefined || member.state !== 'enabled') return false
      return member.stopState !== undefined || agentTeamWorkStatusOf(member) === 'busy' || agentTeamWorkStatusOf(member) === 'free'
    })
    if (blocked.length === 0) return
    const stopped = blocked.filter(memberId => this.state.members.get(memberId)?.stopState !== undefined)
    if (stopped.length > 0) {
      const named = stopped.map(memberId => {
        const member = this.state.members.get(memberId)!
        return `@${member.handle} (${member.stopState?.phase})`
      }).join(', ')
      throw new AgentTeamDeliveryBlockedError(`${named}: stopped Members cannot accept work. Continue the Member or choose another recipient.`)
    }
    if (senderMemberId !== undefined && senderMemberId === this.designatedLeaderIdIn(workspaceId)) return
    const named = blocked.map(memberId => {
      const member = this.state.members.get(memberId)
      return member === undefined ? memberId : `@${member.handle} (${agentTeamWorkStatusOf(member)})`
    }).join(', ')
    throw new AgentTeamDeliveryBlockedError(`${named}: busy or free Members accept only Human or designated Leader messages.`)
  }

  /** The enabled designated leader of one Workspace, per the ledger projection. */
  private designatedLeaderIdIn(workspaceId: WorkspaceId): AgentTeamMemberId | undefined {
    for (const member of this.state.members.values()) {
      if (member.state === 'enabled' && member.stopState === undefined && member.leader === true && this.participatesIn(member.memberId, workspaceId)) return member.memberId
    }
    return undefined
  }

  /** Shortest accepted UUID abbreviation after the branded prefix. */
  private static readonly MIN_REF_UUID_PREFIX = 6

  private isRefAbbreviationTail(tail: string): boolean {
    return tail.length >= AgentTeamLedger.MIN_REF_UUID_PREFIX && /^[0-9a-f]+$/i.test(tail)
  }

  /**
   * Full map key for one branded ref, tolerating a unique UUID abbreviation.
   * Exact refs win; an abbreviated ref (prefix plus at least 6 hex chars,
   * hyphens ignored) resolves only when it matches exactly one key. Returns
   * undefined for unknown or ambiguous refs so lenient callers can degrade
   * without throwing.
   */
  private uniqueRefKey<TKey extends string>(map: ReadonlyMap<TKey, unknown>, ref: string, prefix: string): TKey | undefined {
    if (map.has(ref as TKey)) return ref as TKey
    const tail = ref.startsWith(`${prefix}:`) ? ref.slice(prefix.length + 1).replaceAll('-', '') : undefined
    if (tail === undefined || !this.isRefAbbreviationTail(tail)) return undefined
    const lower = tail.toLowerCase()
    const candidates = [...map.keys()].filter(key => key.slice(prefix.length + 1).replaceAll('-', '').startsWith(lower))
    return candidates.length === 1 ? candidates[0] : undefined
  }

  /** uniqueRefKey with the established unknown/ambiguous error contract and hints. */
  private requireRefKey<TKey extends string>(map: ReadonlyMap<TKey, unknown>, ref: string, prefix: string, label: string): TKey {
    const key = this.uniqueRefKey(map, ref, prefix)
    if (key !== undefined) return key
    const tail = ref.startsWith(`${prefix}:`) ? ref.slice(prefix.length + 1).replaceAll('-', '') : undefined
    if (tail !== undefined && this.isRefAbbreviationTail(tail)) {
      const lower = tail.toLowerCase()
      const candidates = [...map.keys()].filter(candidate => candidate.slice(prefix.length + 1).replaceAll('-', '').startsWith(lower))
      if (candidates.length > 1) {
        throw new Error(`ambiguous ${label} ref '${ref}' matches ${candidates.map(candidate => `'${candidate}'`).join(', ')}; reuse a longer prefix or the full ref exactly as returned by Team tools`)
      }
    }
    throw new Error(`unknown ${label} ref '${ref}'${this.unknownRefHint(ref, prefix, label)}`)
  }

  /** Agents strip the branded prefix or abbreviate UUIDs when echoing refs; point at the fix instead of a bare lookup failure. */
  private unknownRefHint(ref: string, prefix: string, label: string): string {
    if (!ref.startsWith(`${prefix}:`)) {
      return ` A ${label} ref must start with '${prefix}:'; reuse the full ref exactly as returned by Team tools ('${prefix}:${ref}').`
    }
    const tail = ref.slice(prefix.length + 1).replaceAll('-', '')
    return this.isRefAbbreviationTail(tail)
      ? ` No ${label} matches this UUID prefix; reuse the full ref exactly as returned by Team tools.`
      : ` A ${label} ref needs at least 6 hex characters after '${prefix}:', or the full ref exactly as returned by Team tools.`
  }

  private requireTask(workspaceId: WorkspaceId, taskRef: AgentTeamTaskRef): AgentTeamTask {
    const task = this.state.tasks.get(this.requireRefKey(this.state.tasks, taskRef, 'task', 'Task'))
    if (task === undefined) throw new Error(`unknown Task ref '${taskRef}'${this.unknownRefHint(taskRef, 'task', 'Task')}`)
    if (this.state.channels.get(task.channelRef)?.workspaceId !== workspaceId) throw new Error(`Task '${taskRef}' does not belong to Workspace '${workspaceId}'`)
    return task
  }

  private requireThread(threadRef: AgentTeamThreadRef): AgentTeamThread {
    const thread = this.state.threads.get(this.requireRefKey(this.state.threads, threadRef, 'thread', 'Thread'))
    if (thread === undefined) throw new Error(`unknown Thread ref '${threadRef}'${this.unknownRefHint(threadRef, 'thread', 'Thread')}`)
    return thread
  }

  private channelRefForThread(threadRef: AgentTeamThreadRef): AgentTeamChannelRef | undefined {
    return this.channelRefForThreadFrom(this.state, threadRef)
  }

  /** The Channel one Thread lives in, for Host-side routing reads. */
  threadChannelRef(threadRef: AgentTeamThreadRef): AgentTeamChannelRef | undefined {
    return this.channelRefForThread(threadRef)
  }

  private channelRefForThreadFrom(projection: Projection, threadRef: AgentTeamThreadRef): AgentTeamChannelRef | undefined {
    return projection.channelRefByThread.get(threadRef)
  }

  private threadContextForActor(
    actor: AgentTeamHumanActor | AgentTeamMemberActor,
    workspaceId: WorkspaceId,
    request: { threadRef?: AgentTeamThreadRef | undefined; taskRef?: AgentTeamTaskRef | undefined },
  ): { readonly task?: AgentTeamTask; readonly thread: AgentTeamThread; readonly channelRef: AgentTeamChannelRef } {
    const resolved = this.threadContextFrom(this.state, workspaceId, request)
    if (actor.kind === 'member') this.requireMemberChannel(this.requireMember(actor.memberId), resolved.channelRef)
    return resolved
  }

  private threadContextForMessageLocate(
    actor: AgentTeamHumanActor | AgentTeamMemberActor,
    workspaceId: WorkspaceId,
    request: AgentTeamThreadHistoryRequest & { readonly locateMessageRef: AgentTeamMessageRef },
  ): { readonly task?: AgentTeamTask; readonly thread: AgentTeamThread; readonly channelRef: AgentTeamChannelRef } {
    this.assertHumanActor(actor)
    const context = this.threadContextFrom(this.state, workspaceId, request, { allowArchived: true })
    const message = this.state.messagesByRef.get(request.locateMessageRef)
    if (message === undefined) throw new Error(`unknown Message ref '${request.locateMessageRef}'`)
    if (message.threadRef !== context.thread.threadRef || message.channelRef !== context.channelRef) {
      throw new Error(`Message '${request.locateMessageRef}' does not belong to Thread '${context.thread.threadRef}'`)
    }
    if (message.recalledAt !== undefined) throw new Error(`Message '${request.locateMessageRef}' was recalled`)
    const humanMemberId = this.initialization().data.humanMemberId
    if (request.locateMemberId !== undefined) {
      const target = this.state.members.get(request.locateMemberId)
      if (target === undefined || target.state !== 'enabled' || !this.participatesIn(target.memberId, workspaceId)
        || !(this.state.recipientsByMessage.get(message.messageRef) ?? []).includes(target.memberId)) {
        throw new Error(`Message '${request.locateMessageRef}' is not available in the selected Agent archive`)
      }
    } else if (message.sender !== humanMemberId && !(this.state.mentionsByMessage.get(message.messageRef) ?? []).includes(humanMemberId)) {
      throw new Error(`Message '${request.locateMessageRef}' is not available in the Human Message Center`)
    }
    return context
  }

  private threadContextFrom(
    projection: Projection,
    workspaceId: WorkspaceId,
    request: { threadRef?: AgentTeamThreadRef | undefined; taskRef?: AgentTeamTaskRef | undefined },
    options: { readonly allowArchived?: boolean } = {},
  ): { readonly task?: AgentTeamTask; readonly thread: AgentTeamThread; readonly channelRef: AgentTeamChannelRef } {
    if (request.threadRef === undefined && request.taskRef === undefined) throw new Error('Thread addressing requires threadRef or taskRef')
    let thread: AgentTeamThread | undefined
    let task: AgentTeamTask | undefined
    if (request.threadRef !== undefined) {
      const threadKey = this.requireRefKey(projection.threads, request.threadRef, 'thread', 'Thread')
      thread = projection.threads.get(threadKey)
      if (thread === undefined) throw new Error(`unknown Thread ref '${request.threadRef}'${this.unknownRefHint(request.threadRef, 'thread', 'Thread')}`)
      task = thread.taskRef === undefined ? undefined : projection.tasks.get(thread.taskRef)
    }
    if (request.taskRef !== undefined) {
      const taskKey = this.requireRefKey(projection.tasks, request.taskRef, 'task', 'Task')
      const byTask = projection.tasks.get(taskKey)
      if (byTask === undefined) throw new Error(`unknown Task ref '${request.taskRef}'${this.unknownRefHint(request.taskRef, 'task', 'Task')}`)
      if (task !== undefined && task.taskRef !== byTask.taskRef) throw new Error(`Task '${request.taskRef}' does not belong to Thread '${request.threadRef}'`)
      if (thread !== undefined && byTask.threadRef !== thread.threadRef) throw new Error(`Task '${request.taskRef}' does not belong to Thread '${thread.threadRef}'`)
      task = byTask
      thread = projection.threads.get(byTask.threadRef)
      if (thread === undefined) throw new Error(`unknown Thread ref '${byTask.threadRef}'`)
    }
    if (thread === undefined) throw new Error('unknown Thread')
    const channelRef = this.channelRefForThreadFrom(projection, thread.threadRef)
    if (channelRef === undefined) throw new Error(`Thread '${thread.threadRef}' has no Channel`)
    if (projection.channels.get(channelRef)?.workspaceId !== workspaceId) throw new Error(`Thread '${thread.threadRef}' does not belong to Workspace '${workspaceId}'`)
    // Archived Channels do not exist on Team API surfaces: their Threads are
    // unreachable by ref, for reads as for writes. Replay stays honest —
    // operations predating the archival resolve against the then-active
    // Channel because replay applies in sequence.
    // Only an exact Message Center locate capability may bypass this guard;
    // every bare ref-addressed read and every mutation still rejects archival.
    if (options.allowArchived !== true && projection.channels.get(channelRef)?.state === 'archived') {
      throw new Error(`Channel '${channelRef}' is archived and no longer accepts Team work`)
    }
    if (task !== undefined && task.channelRef !== channelRef) throw new Error(`Task '${task.taskRef}' does not belong to Thread '${thread.threadRef}'`)
    return { ...(task === undefined ? {} : { task }), thread, channelRef }
  }

  private requireChannel(workspaceId: WorkspaceId, channelRef: AgentTeamChannelRef): AgentTeamChannel {
    const channel = this.state.channels.get(this.requireRefKey(this.state.channels, channelRef, 'channel', 'Channel'))
    if (channel === undefined) throw new Error(`unknown Channel ref '${channelRef}'${this.unknownRefHint(channelRef, 'channel', 'Channel')}`)
    if (channel.workspaceId !== workspaceId) throw new Error(`Channel '${channelRef}' does not belong to Workspace '${workspaceId}'`)
    return channel
  }

  /** Guard for every mutating or Channel-scoped surface flow: archived Channels reject. */
  private requireActiveChannel(workspaceId: WorkspaceId, channelRef: AgentTeamChannelRef): AgentTeamChannel {
    const channel = this.requireChannel(workspaceId, channelRef)
    if (channel.state === 'archived') throw new Error(`Channel '${channelRef}' is archived and no longer accepts Team work`)
    return channel
  }

  /** Thread-mutation guard: the Channel owning the Thread must still be active. */
  private assertThreadChannelActive(channelRef: AgentTeamChannelRef): void {
    if (this.state.channels.get(channelRef)?.state === 'archived') {
      throw new Error(`Channel '${channelRef}' is archived and no longer accepts Team work`)
    }
  }

  private requireMember(memberId: AgentTeamMemberId): AgentTeamAgentMember {
    const member = this.state.members.get(this.requireRefKey(this.state.members, memberId, 'member', 'Agent Member'))
    if (member === undefined) throw new Error(`unknown Agent Member '${memberId}'`)
    return member
  }

  /** Queue authority: the Human, or a Leader Member participating in the Workspace. The Assistant never administers. */
  private assertQueueActor(actor: AgentTeamHumanActor | AgentTeamMemberActor, workspaceId: WorkspaceId): void {
    const authorized = this.assertActorForWorkspace(actor, workspaceId)
    if (authorized.kind === 'member') {
      const member = this.assertMemberActor(authorized)
      if (member.leader !== true) {
        throw new Error(`Agent Member '${member.handle}' is not the Leader; only the Human or the Leader manages Member queues`)
      }
    }
  }

  /** The queue's owner: an enabled Agent Member (never the Human or the Team Assistant) participating in the Workspace. */
  private requireQueueMember(memberId: AgentTeamMemberId, workspaceId: WorkspaceId): AgentTeamAgentMember {
    if (memberId === AGENT_TEAM_HUMAN_MEMBER_ID || memberId === AGENT_TEAM_ASSISTANT_MEMBER_ID) {
      throw new Error('task queues belong to Agent Members only')
    }
    const member = this.requireMember(memberId)
    if (member.state !== 'enabled') throw new Error(`Agent Member '${member.handle}' is ${member.state}; only enabled Members carry a task queue`)
    if (!this.participatesIn(memberId, workspaceId)) throw new Error(`Agent Member '${member.handle}' does not participate in workspace '${workspaceId}'`)
    return member
  }

  private requireQueueEntry(queue: readonly AgentTeamQueueEntry[], entryRef: AgentTeamQueueEntryRef): AgentTeamQueueEntry {
    const entry = queue.find(candidate => candidate.entryRef === entryRef)
    if (entry === undefined) throw new Error(`unknown queue entry '${entryRef}' for this Member's queue`)
    return entry
  }

  /**
   * The queue entry's execution standing, derived from the Task's own Claims —
   * the queue keeps no second state machine. `pending` is the only standing a
   * queue mutation may touch; `working` and `awaiting` retire through the Task
   * lifecycle instead.
   */
  private queueEntryStanding(entry: AgentTeamQueueEntry): 'pending' | 'working' | 'awaiting' {
    const task = this.state.tasks.get(entry.taskRef)
    if (task === undefined) return 'pending'
    const status = this.deriveResolvedTaskStatus(task, this.state.claims.values())
    if (status === 'in_progress') return 'working'
    if (status === 'in_review') return 'awaiting'
    return 'pending'
  }

  private requireMemberChannel(member: AgentTeamAgentMember, channelRef: AgentTeamChannelRef): void {
    if (!this.isChannelMember(channelRef, member.memberId)) throw new Error(`Agent Member '${member.memberId}' is not authorized for Channel '${channelRef}'`)
  }

  private isChannelMember(channelRef: AgentTeamChannelRef, memberId: AgentTeamMemberId): boolean {
    return this.state.memberships.get(channelRef)?.has(memberId) === true
  }

  private isChannelMemberFrom(projection: Projection, channelRef: AgentTeamChannelRef, memberId: AgentTeamMemberId): boolean {
    return projection.memberships.get(channelRef)?.has(memberId) === true
  }

  /** Every Thread of the Channel, taskful or taskless — the scope both cleanup validators replay against. */
  private channelThreadRefs(channelRef: AgentTeamChannelRef): Set<AgentTeamThreadRef> {
    return this.channelThreadRefsFrom(this.state, channelRef)
  }

  private channelThreadRefsFrom(projection: Projection, channelRef: AgentTeamChannelRef): Set<AgentTeamThreadRef> {
    return new Set([...projection.threads.keys()].filter(threadRef => this.channelRefForThreadFrom(projection, threadRef) === channelRef))
  }

  /** The Workspace authorization question: does this Member participate in this Workspace. */
  participatesIn(memberId: AgentTeamMemberId, workspaceId: WorkspaceId): boolean {
    return this.participatesInFrom(this.state, memberId, workspaceId)
  }

  private participatesInFrom(projection: Projection, memberId: AgentTeamMemberId, workspaceId: WorkspaceId): boolean {
    return projection.participations.get(memberId)?.has(workspaceId) === true
  }

  /** Every Workspace the Member participates in: the default first, then the rest sorted. */
  workspacesOf(memberId: AgentTeamMemberId): readonly WorkspaceId[] {
    return Object.freeze(this.workspacesOfFrom(this.state, memberId))
  }

  private participatedInAt(memberId: AgentTeamMemberId, workspaceId: WorkspaceId, sequence: number): boolean {
    for (let index = this.state.ordered.length - 1; index >= 0; index -= 1) {
      const operation = this.state.ordered[index]!
      if (operation.sequence > sequence) continue
      if (operation.kind === 'team/member-added' && operation.data.member.memberId === memberId) return operation.data.member.workspaceId === workspaceId
      if (operation.kind === 'team/member-workspace-joined'
        && operation.data.memberId === memberId && operation.data.workspaceId === workspaceId) return true
      if (operation.kind === 'team/member-workspace-left'
        && operation.data.memberId === memberId && operation.data.workspaceId === workspaceId) return false
    }
    return false
  }

  private workspacesOfFrom(projection: Projection, memberId: AgentTeamMemberId): WorkspaceId[] {
    const member = projection.members.get(memberId)
    if (member === undefined) return []
    const rest = [...(projection.participations.get(memberId) ?? new Set<WorkspaceId>())]
      .filter(workspaceId => workspaceId !== member.workspaceId).sort()
    return [member.workspaceId, ...rest]
  }

  /** Whether two Members share at least one Workspace participation — the handle-uniqueness scope. */
  private participationOverlapFrom(projection: Projection, leftMemberId: AgentTeamMemberId, rightMemberId: AgentTeamMemberId): boolean {
    const left = projection.participations.get(leftMemberId)
    const right = projection.participations.get(rightMemberId)
    if (left === undefined || right === undefined) return false
    for (const workspaceId of left) if (right.has(workspaceId)) return true
    return false
  }

  /** Every Thread in the Workspace — the scope a Workspace leave replays its cleanup against. */
  private workspaceThreadRefs(workspaceId: WorkspaceId): Set<AgentTeamThreadRef> {
    return this.workspaceThreadRefsFrom(this.state, workspaceId)
  }

  private workspaceThreadRefsFrom(projection: Projection, workspaceId: WorkspaceId): Set<AgentTeamThreadRef> {
    return new Set([...projection.threads.keys()].filter(threadRef => {
      const channelRef = this.channelRefForThreadFrom(projection, threadRef)
      return channelRef !== undefined && projection.channels.get(channelRef)?.workspaceId === workspaceId
    }))
  }

  private assertJoinableMember(workspaceId: WorkspaceId, memberId: AgentTeamMemberId): void {
    const member = this.requireMember(memberId)
    if (!this.participatesIn(memberId, workspaceId)) throw new Error(`Agent Member '${memberId}' does not participate in Workspace '${workspaceId}'`)
    if (member.state !== 'enabled') throw new Error(`Agent Member '${memberId}' is ${member.state}; only enabled Members can join a Channel`)
  }

  private normalizeRecipients(actor: AgentTeamHumanActor | AgentTeamAssistantActor | AgentTeamMemberActor, recipients: readonly AgentTeamMemberId[] | undefined): readonly AgentTeamMemberId[] {
    const normalized = this.normalizeUnique(recipients, 'recipient set')
    if (normalized.includes(actor.memberId)) throw new Error('sender cannot be a recipient intent')
    return normalized
  }

  private normalizeUnique<T extends string>(values: readonly T[] | undefined, label: string): readonly T[] {
    const unique = new Set(values ?? [])
    if (unique.size !== (values?.length ?? 0)) throw new Error(`${label} contains duplicate Member refs`)
    return Object.freeze([...unique].sort())
  }

  /**
   * Names a Message body may address in one Channel: every live Member of that
   * Channel plus the Human. A name outside this set stays prose, which is what
   * keeps an incidental name-drop from reaching someone the Channel cannot
   * deliver to.
   *
   * The Human is reachable under two names: the current display handle and the
   * permanent `human` alias, so a rename never silently orphans `@human`
   * (matching ignores case, and chips render the display name either way).
   * The alias yields when another candidate already answers to it, so one
   * written name never notifies two different Members; enrollment reserves the
   * literal, so that yield only ever covers data predating the reservation.
   */
  private mentionCandidatesFor(channelRef: AgentTeamChannelRef): readonly AgentTeamBodyMentionCandidate[] {
    return this.mentionCandidatesFrom(this.state, channelRef)
  }

  /** The candidate projection over one caller-supplied projection — replay validation re-derives through it. */
  private mentionCandidatesFrom(projection: Projection, channelRef: AgentTeamChannelRef): readonly AgentTeamBodyMentionCandidate[] {
    const candidates: AgentTeamBodyMentionCandidate[] = [{ memberId: AGENT_TEAM_HUMAN_MEMBER_ID, handle: this.humanHandle }]
    for (const member of projection.members.values()) {
      if (member.state === 'inactive' || member.state === 'archived') continue
      if (!this.isChannelMemberFrom(projection, channelRef, member.memberId)) continue
      candidates.push({ memberId: member.memberId, handle: member.handle })
    }
    if (this.humanHandle.normalize('NFKC').trim().toLowerCase() !== AGENT_TEAM_HUMAN_HANDLE
      && !candidates.some(candidate => candidate.handle.normalize('NFKC').trim().toLowerCase() === AGENT_TEAM_HUMAN_HANDLE)) {
      candidates.push({ memberId: AGENT_TEAM_HUMAN_MEMBER_ID, handle: AGENT_TEAM_HUMAN_HANDLE })
    }
    return Object.freeze(candidates)
  }

  /**
   * Merge the `@Handle` mentions authored in `body` into an explicit recipient
   * set. Body mentions are the primary channel now: an Agent has no recipient
   * parameter to forget, and the same scan serves Human input typed by hand.
   * The result stays a plain recipient set, so every downstream projection —
   * delivery markers, chip rendering, confirmation — is unchanged.
   */
  private mergeBodyMentions(
    sender: AgentTeamMemberId,
    channelRef: AgentTeamChannelRef,
    body: string,
    explicit: readonly AgentTeamMemberId[],
  ): readonly AgentTeamMemberId[] {
    const candidates = this.mentionCandidatesFor(channelRef)
    const resolution = resolveBodyMentions(body, candidates, sender)
    // `@all` stands for its expansion as of this write: the Member set is
    // snapshotted into the recipient list, so a later roster change cannot
    // retroactively alter what this operation delivered.
    const authored = resolution.all ? candidates.map(candidate => candidate.memberId) : resolution.memberIds
    const merged = new Set([...explicit, ...authored])
    merged.delete(sender)
    return Object.freeze([...merged].sort())
  }

  /**
   * Calls a body aims at departed Members (`inactive`/`archived`): the live
   * candidate scan never resolves them, so the call would sit as prose and
   * wake nobody. Each such call is redirected to the Team leader — or, when
   * no enabled leader sits in the Channel, to one enabled Channel Member
   * drawn by request-id hash, because a retry re-derives the merged
   * recipients for the collision check and must draw the same delegate. The
   * Human is never a delegate, a departed Member is never addressed, and a
   * handle a live Member now answers to resolves to that Member instead.
   * Without any enabled Channel Member left the call stays prose, as before.
   * Every input — roster, memberships, body scan, and the request id stored
   * on the operation — is ledger state or pure, so record validation
   * re-derives the identical list against its own projection.
   */
  private redirectedMentions(
    sender: AgentTeamMemberId,
    channel: AgentTeamChannel,
    body: string,
    requestId: AgentTeamRequestId,
  ): readonly AgentTeamMentionRedirect[] {
    return this.redirectedMentionsFrom(this.state, sender, channel, body, requestId)
  }

  /**
   * The redirect derivation commits write and replay validates against: a
   * departed name is called only where the body genuinely names it. The
   * departed handle is scanned alone, but an occurrence the live Channel
   * names already own is shadowed — `@架构师-4` is the live Member it
   * names, never the departed `@架构师` it extends, and `@ghost` belongs to
   * the live holder of a reused handle. Only an occurrence outside every
   * live-owned span stays a real departed-name call.
   */
  private redirectedMentionsFrom(
    projection: Projection,
    sender: AgentTeamMemberId,
    channel: AgentTeamChannel,
    body: string,
    requestId: AgentTeamRequestId,
  ): readonly AgentTeamMentionRedirect[] {
    const liveMatches = scanBodyHandles(body,
      this.mentionCandidatesFrom(projection, channel.channelRef).map(candidate => candidate.handle))
    const called = [...projection.members.values()].filter(member =>
      (member.state === 'inactive' || member.state === 'archived')
      && member.memberId !== sender
      && this.participatesInFrom(projection, member.memberId, channel.workspaceId)
      && scanBodyHandles(body, [member.handle]).some(match =>
        !liveMatches.some(live => match.start >= live.start && match.end <= live.end)))
    if (called.length === 0) return Object.freeze([])
    const pool = [...(projection.memberships.get(channel.channelRef) ?? new Set<AgentTeamMemberId>())]
      .filter(memberId => memberId !== sender && memberId !== AGENT_TEAM_HUMAN_MEMBER_ID
        && projection.members.get(memberId)?.state === 'enabled')
      .sort()
    const leaders = pool.filter(memberId => projection.members.get(memberId)?.leader === true)
    const delegates = leaders.length > 0 ? leaders : pool
    if (delegates.length === 0) return Object.freeze([])
    const deliveredTo = delegates[fnv1a(requestId) % delegates.length]!
    return Object.freeze(called.map(member => Object.freeze({
      memberId: member.memberId, handle: member.handle,
      deliveredToMemberId: deliveredTo, deliveredToHandle: projection.members.get(deliveredTo)!.handle,
    })))
  }

  /**
   * The derivation builds before prefix shadowing wrote: each departed handle
   * was scanned alone, so `@架构师-4` matched the departed `@架构师` it
   * prefixes whenever no live Member carried the exact base name. Replay keeps
   * accepting exactly this shape for records of that era
   * ({@linkcode validateMentionRedirects}); commits never produce it again.
   */
  private redirectedMentionsFromLegacy(
    projection: Projection,
    sender: AgentTeamMemberId,
    channel: AgentTeamChannel,
    body: string,
    requestId: AgentTeamRequestId,
  ): readonly AgentTeamMentionRedirect[] {
    const normalize = (handle: string): string => handle.normalize('NFKC').trim().toLowerCase()
    const liveHandles = new Set(scanBodyHandles(body,
      this.mentionCandidatesFrom(projection, channel.channelRef).map(candidate => candidate.handle)).map(match => normalize(match.handle)))
    const called = [...projection.members.values()].filter(member =>
      (member.state === 'inactive' || member.state === 'archived')
      && member.memberId !== sender
      && this.participatesInFrom(projection, member.memberId, channel.workspaceId)
      && liveHandles.has(normalize(member.handle)) === false
      && scanBodyHandles(body, [member.handle]).length > 0)
    if (called.length === 0) return Object.freeze([])
    const pool = [...(projection.memberships.get(channel.channelRef) ?? new Set<AgentTeamMemberId>())]
      .filter(memberId => memberId !== sender && memberId !== AGENT_TEAM_HUMAN_MEMBER_ID
        && projection.members.get(memberId)?.state === 'enabled')
      .sort()
    const leaders = pool.filter(memberId => projection.members.get(memberId)?.leader === true)
    const delegates = leaders.length > 0 ? leaders : pool
    if (delegates.length === 0) return Object.freeze([])
    const deliveredTo = delegates[fnv1a(requestId) % delegates.length]!
    return Object.freeze(called.map(member => Object.freeze({
      memberId: member.memberId, handle: member.handle,
      deliveredToMemberId: deliveredTo, deliveredToHandle: projection.members.get(deliveredTo)!.handle,
    })))
  }

  /** The recipient set a send commits with: the live mentions plus every redirect receiver. */
  private mergeMentionRecipients(
    mentions: readonly AgentTeamMemberId[],
    redirects: readonly AgentTeamMentionRedirect[],
  ): readonly AgentTeamMemberId[] {
    return Object.freeze([...new Set([...mentions, ...redirects.map(redirect => redirect.deliveredToMemberId)])].sort())
  }

  /**
   * An unaddressed Human send is still Team business. When the Human's
   * top-level Message names no Agent — no authored mention, no `@all`, no
   * explicit recipient, no departed-Member redirect — it is delivered to the
   * designated enabled Leader of the Channel (first by enrollment) exactly as
   * if the Human had @-mentioned them: the body is never rewritten, the
   * delivery rides the ordinary direct-marker path, and the Leader wakes into
   * a normal turn to route the work. A send that already names anyone stays
   * exactly as authored, and a Channel with no such Leader delivers to
   * nobody — the Host may still point the Leader at it out of band.
   */
  private withImplicitLeaderDelivery(
    actor: AgentTeamHumanActor | AgentTeamAssistantActor | AgentTeamMemberActor,
    recipients: readonly AgentTeamMemberId[],
    channel: AgentTeamChannel,
  ): readonly AgentTeamMemberId[] {
    if (actor.kind !== 'human') return recipients
    if (recipients.some(memberId => this.state.members.has(memberId))) return recipients
    const memberships = this.state.memberships.get(channel.channelRef)
    if (memberships === undefined) return recipients
    for (const memberId of memberships) {
      if (memberId === actor.memberId || memberId === AGENT_TEAM_HUMAN_MEMBER_ID) continue
      const member = this.state.members.get(memberId)
      if (member === undefined || member.state !== 'enabled' || member.leader !== true) continue
      return Object.freeze([...recipients, memberId].sort())
    }
    return recipients
  }

  /**
   * Whether one Member has ever held Attention on one Thread. Committed Inbox
   * deltas append a follow/unfollow observation, and the live index covers the
   * Thread-creating Message whose initial Attention is never observed — so the
   * two together answer "was this Member ever part of this Thread" without
   * adding a second durable authority.
   */
  private everParticipated(threadRef: AgentTeamThreadRef, memberId: AgentTeamMemberId): boolean {
    return this.everParticipatedFrom(this.state, threadRef, memberId)
  }

  private everParticipatedFrom(projection: Projection, threadRef: AgentTeamThreadRef, memberId: AgentTeamMemberId): boolean {
    if (this.isFollowingFrom(projection, threadRef, memberId)) return true
    return (projection.observationsByThread.get(threadRef) ?? []).some(observation => observation.memberId === memberId)
  }

  /**
   * Split the Agent recipients an existing Thread cannot deliver to: those the
   * body named that the Thread has never carried. The send still commits — a
   * text mention must never fail the write — and the author is told through the
   * result, because inviting a Member into an existing Thread stays a Human
   * decision. Redirect receivers are exempt: the departed Member's call must
   * land even though its receiver may be new to the Thread.
   */
  private undeliverableRecipients(
    actor: AgentTeamHumanActor | AgentTeamMemberActor,
    threadRef: AgentTeamThreadRef,
    recipients: readonly AgentTeamMemberId[],
    exempt: ReadonlySet<AgentTeamMemberId> = new Set(),
  ): readonly AgentTeamMemberId[] {
    if (actor.kind !== 'member') return Object.freeze([])
    return Object.freeze(recipients.filter(memberId => !exempt.has(memberId)
      && this.state.members.has(memberId) && !this.everParticipated(threadRef, memberId)))
  }

  private normalizeDirection(direction: string): string {
    return direction.normalize('NFKC').trim().replace(/\s+/gu, ' ').toLowerCase()
  }

  private assertHandleAvailable(workspaceId: WorkspaceId, handle: string, exceptMemberId?: AgentTeamMemberId): void {
    this.assertHandleAvailableFrom(this.state, workspaceId, handle, exceptMemberId)
  }

  private assertHandleAvailableFrom(projection: Projection, workspaceId: WorkspaceId, handle: string, exceptMemberId?: AgentTeamMemberId): void {
    const normalized = handle.normalize('NFKC').trim().toLowerCase()
    if ([...projection.members.values()].some(member => member.memberId !== exceptMemberId && member.state !== 'inactive'
      && this.participatesInFrom(projection, member.memberId, workspaceId)
      && member.handle.normalize('NFKC').trim().toLowerCase() === normalized)) {
      throw new Error(`Agent Member handle '${handle}' is already active in Workspace '${workspaceId}'`)
    }
    // The human display name shares the @ namespace: an agent handle colliding
    // with it would make body mentions ambiguous, so it is reserved globally.
    // The ledger's runtime humanHandle is the single source; replay uses the
    // Host-synced value, and the default equals the historic literal.
    // The historic literal itself is reserved permanently alongside it: `@human`
    // is the documented permanent alias for the Human, so it must never belong
    // to an agent even after a rename moves the display name elsewhere.
    const humanNormalized = this.humanHandle.normalize('NFKC').trim().toLowerCase()
    if (humanNormalized !== '' && normalized === humanNormalized) {
      throw new Error(`Agent Member handle '${handle}' collides with the human display name`)
    }
    // The Team Assistant's handle is reserved for the same reason: system
    // notices arrive under that name, and an Agent wearing it would forge
    // the Host's voice in every body mention.
    if (normalized === AGENT_TEAM_ASSISTANT_HANDLE.normalize('NFKC').trim().toLowerCase()) {
      throw new Error(`Agent Member handle '${handle}' collides with the Team Assistant`)
    }
    if (normalized === AGENT_TEAM_HUMAN_HANDLE) {
      throw new Error(`Agent Member handle '${handle}' collides with the reserved human alias`)
    }
  }

  /** Provider route and model id are exact identifiers; only whitespace-only values are rejected. */
  private assertModelSelection(model: AgentTeamUpdateMemberRequest['model']): void {
    if (model === undefined) return
    if (model.provider.trim() === '' || model.model.trim() === '') throw new Error('member model selection must name a provider route and a model id')
  }

  /**
   * The Member's Decision-model selection is a configuration reference, not a
   * route: only a whitespace-only value is rejected here — whether the id
   * names a kept configuration is the Host's judgement (it owns the settings),
   * checked at the write seam before the ledger runs.
   */
  private assertDecisionModelProfileRef(id: AgentTeamUpdateMemberRequest['decisionModel']): void {
    if (id === undefined) return
    if (typeof id !== 'string' || id.trim() === '') throw new Error('the member decision-model selection must name a decision-model configuration id')
  }

  /**
   * The ordered backup routes: each must name a provider and a model, the list
   * stays under the pinned cap, and no entry may repeat the primary route or
   * another entry (a duplicated candidate would burn a failover step on a
   * route that just failed).
   */
  private assertModelFallbacks(fallbacks: readonly AgentTeamModelSelection[] | undefined, primary?: AgentTeamModelSelection): void {
    if (fallbacks === undefined || fallbacks.length === 0) return
    if (fallbacks.length > MEMBER_MODEL_FALLBACK_MAX) throw new Error(`a Member may pin at most ${MEMBER_MODEL_FALLBACK_MAX} backup routes`)
    const seen = new Set<string>()
    for (const fallback of fallbacks) {
      if (fallback.provider.trim() === '' || fallback.model.trim() === '') throw new Error('member backup route must name a provider route and a model id')
      const key = `${fallback.provider}\u0000${fallback.model}`
      if (seen.has(key)) throw new Error('member backup routes must be distinct')
      // A backup naming the primary would "fail over" onto the route that
      // just failed: a wasted promotion step the Human should see rejected.
      if (primary !== undefined && fallback.provider === primary.provider && fallback.model === primary.model) {
        throw new Error('a member backup route must differ from the primary route')
      }
      seen.add(key)
    }
  }

  /**
   * Schedule commit rule: `HH:MM` window bounds in the Team zone, a bounded
   * ordered window list, a non-degenerate window — `start` equals `end`
   * would be both always-covering and never-covering depending on reading,
   * so the Human must express an all-day window as two half-open windows —
   * and a valid recurrence shape when the window carries one. Route strings
   * follow the same pure-intent rule as `model` and fallbacks: non-blank
   * names only, catalog existence is asserted at the Remote edge
   * (`assertModelRoute`) and re-derived at activation, never persisted.
   */
  private assertModelSchedule(schedule: AgentTeamUpdateMemberRequest['modelSchedule']): void {
    if (schedule === undefined) return
    if (schedule.windows.length > MEMBER_MODEL_SCHEDULE_WINDOW_MAX) {
      throw new Error(`a Member model schedule may carry at most ${MEMBER_MODEL_SCHEDULE_WINDOW_MAX} windows`)
    }
    for (const window of schedule.windows) {
      if (!MODEL_SCHEDULE_TIME_PATTERN.test(window.start) || !MODEL_SCHEDULE_TIME_PATTERN.test(window.end)) {
        throw new Error('member model schedule window bounds must be HH:MM times')
      }
      if (window.start === window.end) throw new Error('a member model schedule window start must not equal its end')
      assertScheduleRecurrence(window.recurrence, 'model schedule')
      this.assertModelSelection(window.selection)
    }
  }

  /**
   * Stop schedule commit rule: the same window shape, bounds, and recurrence
   * shape as the model schedule, with no route to assert — a stop window is
   * a plain time span.
   */
  private assertStopSchedule(schedule: AgentTeamUpdateMemberRequest['stopSchedule']): void {
    if (schedule === undefined) return
    if (schedule.windows.length > MEMBER_STOP_SCHEDULE_WINDOW_MAX) {
      throw new Error(`a Member stop schedule may carry at most ${MEMBER_STOP_SCHEDULE_WINDOW_MAX} windows`)
    }
    for (const window of schedule.windows) {
      if (!MODEL_SCHEDULE_TIME_PATTERN.test(window.start) || !MODEL_SCHEDULE_TIME_PATTERN.test(window.end)) {
        throw new Error('member stop schedule window bounds must be HH:MM times')
      }
      if (window.start === window.end) throw new Error('a member stop schedule window start must not equal its end')
      assertScheduleRecurrence(window.recurrence, 'stop schedule')
    }
  }

  /**
   * Capability allow-list entries are exact identifiers (skill names,
   * reserved tool names); only whitespace-only values are rejected. Unknown
   * names are intent, not errors — committing must stay replayable across
   * Harness upgrades, so divergence is derived at activation instead.
   */
  private assertCapabilities(capabilities: AgentTeamUpdateMemberRequest['capabilities']): void {
    for (const surface of [capabilities?.tools?.allow, capabilities?.skills?.allow]) {
      if (surface === undefined) continue
      if (surface.some(name => name.trim() === '')) throw new Error('capability allow-list names must not be empty')
    }
  }

  /** The task-start policy is the closed continue/fresh pair; the window override is an integer floored at 8192 tokens. */
  private assertContextControl(contextStartPolicy: AgentTeamUpdateMemberRequest['contextStartPolicy'], contextWindow: AgentTeamUpdateMemberRequest['contextWindow'], compactionHintRatio?: number, forcedCompactionRatio?: number): void {
    if (contextStartPolicy !== undefined && contextStartPolicy !== 'continue' && contextStartPolicy !== 'fresh') {
      throw new Error(`member context start policy must be 'continue' or 'fresh', received '${String(contextStartPolicy)}'`)
    }
    if (contextWindow !== undefined && (!Number.isInteger(contextWindow) || contextWindow < MEMBER_CONTEXT_WINDOW_FLOOR)) {
      throw new Error(`member context window override must be an integer of at least ${MEMBER_CONTEXT_WINDOW_FLOOR} tokens`)
    }
    if (compactionHintRatio !== undefined && !(compactionHintRatio > 0 && compactionHintRatio <= 1)) {
      throw new Error(`member compaction hint ratio must be a number in (0, 1], received '${String(compactionHintRatio)}'`)
    }
    if (forcedCompactionRatio !== undefined && !(forcedCompactionRatio > 0 && forcedCompactionRatio <= 1)) {
      throw new Error(`member forced compaction ratio must be a number in (0, 1], received '${String(forcedCompactionRatio)}'`)
    }
  }

  /**
   * Prompt profile commit rule: section names must be non-blank and the custom
   * paragraph must fit the UTF-8 byte bound, measured on the normalized form
   * that will be stored. The replay schema stays shape-only, so a tightened
   * commit rule can never make an old ledger unreplayable.
   */
  private assertPromptProfile(prompt: AgentTeamUpdateMemberRequest['prompt']): void {
    const normalized = normalizePromptProfile(prompt)
    if (normalized?.droppedSections?.some(name => name.trim() === '')) throw new Error('prompt profile section names must not be empty')
    if (normalized?.autoPrune !== undefined && typeof normalized.autoPrune !== 'boolean') throw new Error('prompt profile autoPrune must be a boolean')
    if (normalized?.autoExecutePrune !== undefined && typeof normalized.autoExecutePrune !== 'boolean') throw new Error('prompt profile autoExecutePrune must be a boolean')
    const customPrompt = normalized?.customPrompt
    if (customPrompt !== undefined && customPromptByteLength(customPrompt) > MEMBER_PROMPT_MAX_BYTES) {
      throw new Error(`custom prompt paragraph must not exceed ${MEMBER_PROMPT_MAX_BYTES} UTF-8 bytes`)
    }
  }

  private initialization(): AgentTeamInitializedOperation {
    const operation = this.state.ordered[0]
    if (operation === undefined) throw new Error('agent-team ledger is not initialized')
    this.assertInitializationRecord(operation)
    return operation
  }

  private assertInitializationRecord(operation: AgentTeamOperation): asserts operation is AgentTeamInitializedOperation {
    if (operation.kind !== 'team/initialized' || operation.sequence !== 1 || operation.previousOperationId !== null
      || operation.actor.kind !== 'human' || operation.actor.memberId !== operation.data.humanMemberId) {
      throw new Error('agent-team initialization operation has an invalid payload')
    }
  }

  private assertSameInitialization(operation: AgentTeamOperation, request: AgentTeamInitializeRequest): asserts operation is AgentTeamInitializedOperation {
    if (operation.kind !== 'team/initialized' || !this.sameActor(operation.actor, request.actor) || operation.data.humanMemberId !== request.humanMemberId) this.throwRequestCollision(request.requestId)
  }

  private assertSameChannelCreation(operation: AgentTeamOperation, request: AgentTeamAuthorizedCreateChannelRequest, memberIds: readonly AgentTeamMemberId[]): asserts operation is AgentTeamChannelCreatedOperation {
    if (operation.kind !== 'team/channel-created' || !this.sameActor(operation.actor, request.actor)
      || operation.data.workspaceId !== request.workspaceId || operation.data.channel.name !== request.name.trim()
      || operation.data.channel.description !== request.description.trim() || !this.sameList(operation.data.memberIds, memberIds)) this.throwRequestCollision(request.requestId)
  }

  private assertSameMemberAdd(operation: AgentTeamOperation, request: AgentTeamAuthorizedAddMemberRequest): asserts operation is AgentTeamMemberAddedOperation {
    if (operation.kind !== 'team/member-added' || !this.sameActor(operation.actor, request.actor)
      || operation.data.member.workspaceId !== request.workspaceId || operation.data.member.handle !== request.handle.trim()
      || operation.data.member.description !== request.description.trim() || operation.data.member.presetId !== request.presetId.trim()
      || !isDeepStrictEqual(operation.data.member.model ?? undefined, request.member.model ?? undefined)
      || !isDeepStrictEqual(operation.data.member.compressionModel ?? undefined, request.member.compressionModel ?? undefined)
      || !isDeepStrictEqual(operation.data.member.decisionModel ?? undefined, request.member.decisionModel ?? undefined)
      || !isDeepStrictEqual(operation.data.member.modelSchedule ?? undefined, request.member.modelSchedule ?? undefined)
      || !isDeepStrictEqual(operation.data.member.capabilities ?? undefined, request.member.capabilities ?? undefined)
      || !isDeepStrictEqual(operation.data.member.prompt ?? undefined, normalizePromptProfile(request.member.prompt))
      || (operation.data.member.contextStartPolicy ?? undefined) !== (request.member.contextStartPolicy ?? undefined)
      || (operation.data.member.contextWindow ?? undefined) !== (request.member.contextWindow ?? undefined)
      || (operation.data.member.compactionHintRatio ?? undefined) !== (request.member.compactionHintRatio ?? undefined)
      || (operation.data.member.forcedCompactionRatio ?? undefined) !== (request.member.forcedCompactionRatio ?? undefined)
      || !this.sameList(operation.data.channelRefs, this.normalizeUnique(request.channelRefs, 'initial Member Channels'))) this.throwRequestCollision(request.requestId)
  }

  private assertSameMemberState(operation: AgentTeamOperation, request: AgentTeamAuthorizedSetMemberStateRequest, state: 'enabled' | 'suspended'): asserts operation is AgentTeamMemberSuspendedOperation | AgentTeamMemberResumedOperation {
    const kind = state === 'suspended' ? 'team/member-suspended' : 'team/member-resumed'
    if (operation.kind !== kind || !this.sameActor(operation.actor, request.actor) || operation.data.member.memberId !== request.memberId) this.throwRequestCollision(request.requestId)
  }

  private assertSameMemberStatus(operation: AgentTeamOperation, request: {
    readonly requestId: AgentTeamRequestId
    readonly workspaceId: WorkspaceId
    readonly memberId: AgentTeamMemberId
    readonly actor: AgentTeamMemberActor
    readonly status?: AgentTeamMemberWorkStatus
  }): asserts operation is AgentTeamMemberStatusChangedOperation {
    if (operation.kind !== 'team/member-status-changed' || !this.sameActor(operation.actor, request.actor)
      || operation.data.memberId !== request.memberId || operation.data.workspaceId !== request.workspaceId
      || (request.status !== undefined && operation.data.status !== request.status)) this.throwRequestCollision(request.requestId)
  }

  private assertSameMemberFreeRequested(operation: AgentTeamOperation, request: AgentTeamAuthorizedRequestMemberFreeRequest): asserts operation is AgentTeamMemberFreeRequestedOperation {
    if (operation.kind !== 'team/member-free-requested' || !this.sameActor(operation.actor, request.actor)
      || operation.data.workspaceId !== request.workspaceId) this.throwRequestCollision(request.requestId)
  }

  private assertSameMemberFreeDecided(operation: AgentTeamOperation, request: AgentTeamAuthorizedDecideMemberFreeRequest): asserts operation is AgentTeamMemberFreeDecidedOperation {
    if (operation.kind !== 'team/member-free-decided' || !this.sameActor(operation.actor, request.actor)
      || operation.data.memberId !== request.memberId || operation.data.workspaceId !== request.workspaceId
      || operation.data.decision !== request.decision) this.throwRequestCollision(request.requestId)
  }

  private assertSameMemberSessionRenewed(operation: AgentTeamOperation, request: AgentTeamAuthorizedRenewMemberSessionRequest): asserts operation is AgentTeamMemberSessionRenewedOperation {
    if (operation.kind !== 'team/member-session-renewed' || !this.sameActor(operation.actor, request.actor)
      || operation.data.member.memberId !== request.memberId || operation.data.member.sessionId !== request.sessionId) this.throwRequestCollision(request.requestId)
  }

  private assertSameMemberInterruptRecorded(operation: AgentTeamOperation, request: AgentTeamAuthorizedRecordInterruptRequest): asserts operation is AgentTeamMemberInterruptRecordedOperation {
    if (operation.kind !== 'team/member-interrupt-recorded' || !this.sameActor(operation.actor, request.actor)
      || operation.data.workspaceId !== request.workspaceId
      || operation.data.interrupt.memberId !== request.memberId
      || operation.data.interrupt.sessionId !== request.sessionId
      || operation.data.interrupt.checkpointRef !== request.checkpointRef
      || operation.data.interrupt.label !== request.label.trim()
      || operation.data.interrupt.incompleteState !== request.incompleteState.trim()) this.throwRequestCollision(request.requestId)
  }

  private assertSameMemberInterruptResolved(operation: AgentTeamOperation, request: AgentTeamAuthorizedResolveInterruptRequest): asserts operation is AgentTeamMemberInterruptResolvedOperation {
    if (operation.kind !== 'team/member-interrupt-resolved' || !this.sameActor(operation.actor, request.actor)
      || operation.data.interruptRef !== request.interruptRef
      || operation.data.memberId !== request.memberId
      || operation.data.resolution !== request.resolution) this.throwRequestCollision(request.requestId)
  }

  private assertSameMemberSessionRolledOver(operation: AgentTeamOperation, request: AgentTeamAuthorizedRolloverMemberSessionRequest): asserts operation is AgentTeamMemberSessionRolledOverOperation {
    if (operation.kind !== 'team/member-session-rolled-over' || !this.sameActor(operation.actor, request.actor)
      || operation.data.member.memberId !== request.memberId || operation.data.member.sessionId !== request.newSessionId
      || operation.data.previousSessionId !== request.previousSessionId || operation.data.handoffEventSeq !== request.handoffEventSeq
      || operation.data.trigger !== request.trigger
      || operation.data.sourceSessionId !== request.sourceSessionId
      || operation.data.sourceThroughSeq !== request.sourceThroughSeq
      || operation.data.checkpointRef !== request.checkpointRef) this.throwRequestCollision(request.requestId)
  }

  private assertSameChannelUpdate(operation: AgentTeamOperation, request: AgentTeamAuthorizedUpdateChannelRequest): asserts operation is AgentTeamChannelUpdatedOperation {
    if (operation.kind !== 'team/channel-updated' || !this.sameActor(operation.actor, request.actor)
      || operation.data.workspaceId !== request.workspaceId || operation.data.channel.channelRef !== request.channelRef
      || operation.data.channel.name !== request.name.trim() || operation.data.channel.description !== request.description.trim()) this.throwRequestCollision(request.requestId)
  }

  private assertSameMemberUpdate(operation: AgentTeamOperation, request: AgentTeamAuthorizedUpdateMemberRequest): asserts operation is AgentTeamMemberUpdatedOperation {
    if (operation.kind !== 'team/member-updated' || !this.sameActor(operation.actor, request.actor)
      || operation.data.member.memberId !== request.memberId || operation.data.member.handle !== request.handle.trim()
      || operation.data.member.description !== request.description.trim()
      || !isDeepStrictEqual(operation.data.member.model ?? undefined, request.model ?? undefined)
      // Empty and absent list the same stored shape (the assembly drops an
      // empty fallback list), so the collision check normalizes both to
      // undefined before comparing. The schedule is echoed whole: an empty
      // window list is a distinct stored shape from an absent schedule.
      || !isDeepStrictEqual(operation.data.member.modelFallbacks ?? undefined, (request.modelFallbacks === undefined || request.modelFallbacks.length === 0 ? undefined : request.modelFallbacks))
      || !isDeepStrictEqual(operation.data.member.compressionModel ?? undefined, request.compressionModel ?? undefined)
      || !isDeepStrictEqual(operation.data.member.decisionModel ?? undefined, request.decisionModel ?? undefined)
      || !isDeepStrictEqual(operation.data.member.modelSchedule ?? undefined, request.modelSchedule ?? undefined)
      || !isDeepStrictEqual(operation.data.member.stopSchedule ?? undefined, request.stopSchedule ?? undefined)
      || !isDeepStrictEqual(operation.data.member.capabilityScore ?? undefined, request.capabilityScore === undefined ? (operation.data.member.capabilityScore ?? undefined) : (request.capabilityScore === null ? undefined : request.capabilityScore))
      || (operation.data.member.autoCapabilityAssessment ?? undefined) !== (request.autoCapabilityAssessment ?? undefined)
      || !isDeepStrictEqual(operation.data.member.capabilities ?? undefined, request.capabilities ?? undefined)
      || !isDeepStrictEqual(operation.data.member.prompt ?? undefined, normalizePromptProfile(request.prompt))
      || (operation.data.member.contextStartPolicy ?? undefined) !== (request.contextStartPolicy ?? undefined)
      || (operation.data.member.contextWindow ?? undefined) !== (request.contextWindow ?? undefined)
      || (operation.data.member.compactionHintRatio ?? undefined) !== (request.compactionHintRatio ?? undefined)
      || (operation.data.member.forcedCompactionRatio ?? undefined) !== (request.forcedCompactionRatio ?? undefined)
      || (operation.data.member.leader ?? undefined) !== (request.leader ?? undefined)) this.throwRequestCollision(request.requestId)
  }

  private assertSameMemberModelScheduled(operation: AgentTeamOperation, request: AgentTeamAuthorizedScheduleMemberModelRequest): asserts operation is AgentTeamMemberModelScheduledOperation {
    if (operation.kind !== 'team/member-model-scheduled' || !this.sameActor(operation.actor, request.actor)
      || operation.data.member.memberId !== request.memberId
      || !isDeepStrictEqual(operation.data.member.scheduledModel ?? undefined, request.selection ?? undefined)) this.throwRequestCollision(request.requestId)
  }

  private assertSameMemberCapabilityChanged(operation: AgentTeamOperation, request: AgentTeamAuthorizedChangeMemberCapabilityRequest): asserts operation is AgentTeamMemberCapabilityChangedOperation {
    if (operation.kind !== 'team/member-capability-changed' || !this.sameActor(operation.actor, request.actor)
      || operation.data.member.memberId !== request.memberId
      || !isDeepStrictEqual(operation.data.member.capabilityScore ?? undefined, request.score ?? undefined)) this.throwRequestCollision(request.requestId)
  }

  private assertSameQuestionAnalyzed(operation: AgentTeamOperation, request: AgentTeamAuthorizedRecordQuestionAnalysisRequest): asserts operation is AgentTeamQuestionAnalyzedOperation {
    if (operation.kind !== 'team/question-analyzed' || !this.sameActor(operation.actor, request.actor)
      || operation.data.workspaceId !== request.workspaceId || operation.data.messageRef !== request.messageRef
      || operation.data.threadRef !== request.threadRef || operation.data.digest !== request.digest
      || operation.data.conflict !== request.conflict
      || operation.data.similar.length !== request.similar.length
      || operation.data.similar.some((entry, index) => request.similar[index] === undefined
        || entry.messageRef !== request.similar[index]!.messageRef || entry.digest !== request.similar[index]!.digest)) {
      this.throwRequestCollision(request.requestId)
    }
  }

  private questionAnalysisRecord(operation: AgentTeamQuestionAnalyzedOperation): AgentTeamQuestionAnalysisRecord {
    return Object.freeze({
      receipt: this.receipt(operation),
      workspaceId: operation.data.workspaceId,
      threadRef: operation.data.threadRef,
      messageRef: operation.data.messageRef,
      digest: operation.data.digest,
      similar: operation.data.similar,
      conflict: operation.data.conflict,
    })
  }

  /** The capability rating is a whole 1..10 number; unrated is the absence. */
  private assertCapabilityScore(score: number): void {
    if (!Number.isInteger(score) || score < 1 || score > 10) throw new Error('a Member capability score must be a whole number from 1 to 10')
  }

  private assertSameChannelJoin(operation: AgentTeamOperation, request: AgentTeamAuthorizedJoinChannelRequest): asserts operation is AgentTeamChannelMemberAddedOperation {
    if (operation.kind !== 'team/channel-member-added' || !this.sameActor(operation.actor, request.actor)
      || operation.data.workspaceId !== request.workspaceId || operation.data.channelRef !== request.channelRef || operation.data.memberId !== request.memberId) this.throwRequestCollision(request.requestId)
  }

  private assertSameChannelMemberRemoval(operation: AgentTeamOperation, request: AgentTeamAuthorizedRemoveChannelMemberRequest): asserts operation is AgentTeamChannelMemberRemovedOperation {
    if (operation.kind !== 'team/channel-member-removed' || !this.sameActor(operation.actor, request.actor)
      || operation.data.workspaceId !== request.workspaceId || operation.data.channelRef !== request.channelRef || operation.data.memberId !== request.memberId) this.throwRequestCollision(request.requestId)
  }

  private assertSameWorkspaceJoin(operation: AgentTeamOperation, request: AgentTeamAuthorizedJoinWorkspaceRequest): asserts operation is AgentTeamMemberWorkspaceJoinedOperation {
    if (operation.kind !== 'team/member-workspace-joined' || !this.sameActor(operation.actor, request.actor)
      || operation.data.workspaceId !== request.workspaceId || operation.data.memberId !== request.memberId) this.throwRequestCollision(request.requestId)
  }

  private assertSameWorkspaceLeave(operation: AgentTeamOperation, request: AgentTeamAuthorizedLeaveWorkspaceRequest): asserts operation is AgentTeamMemberWorkspaceLeftOperation {
    if (operation.kind !== 'team/member-workspace-left' || !this.sameActor(operation.actor, request.actor)
      || operation.data.workspaceId !== request.workspaceId || operation.data.memberId !== request.memberId) this.throwRequestCollision(request.requestId)
  }

  private assertSameChannelArchival(operation: AgentTeamOperation, request: AgentTeamAuthorizedArchiveChannelRequest): asserts operation is AgentTeamChannelArchivedOperation {
    if (operation.kind !== 'team/channel-archived' || !this.sameActor(operation.actor, request.actor)
      || operation.data.workspaceId !== request.workspaceId || operation.data.channel.channelRef !== request.channelRef) this.throwRequestCollision(request.requestId)
  }

  private assertSameDm(operation: AgentTeamOperation, request: AgentTeamAuthorizedDmRequest): asserts operation is AgentTeamDmSentOperation {
    if (operation.kind !== 'team/dm-sent' || !this.sameActor(operation.actor, request.actor)
      || operation.data.workspaceId !== request.workspaceId
      || operation.data.senderMemberId !== request.actor.memberId
      || operation.data.recipientMemberId !== request.recipientMemberId
      || operation.data.body !== request.body.trim()) this.throwRequestCollision(request.requestId)
  }

  private dmResult(operation: AgentTeamDmSentOperation): AgentTeamDmResult {
    return Object.freeze({ receipt: this.receipt(operation), recipient: this.requireMember(operation.data.recipientMemberId) })
  }

  private assertSameWatchStart(operation: AgentTeamOperation, request: AgentTeamAuthorizedWatchMemberRequest): asserts operation is AgentTeamMemberWatchStartedOperation {
    if (operation.kind !== 'team/member-watch-started' || !this.sameActor(operation.actor, request.actor)
      || operation.data.workspaceId !== request.workspaceId
      || operation.data.watch.leaderMemberId !== request.actor.memberId
      || operation.data.watch.memberId !== request.memberId
      || operation.data.watch.intervalMinutes !== (request.intervalMinutes ?? MEMBER_WATCH_DEFAULT_INTERVAL_MINUTES)
      || operation.data.watch.stalledMinutes !== (request.stalledMinutes ?? MEMBER_WATCH_DEFAULT_STALLED_MINUTES)) this.throwRequestCollision(request.requestId)
  }

  private assertSameWatchStop(operation: AgentTeamOperation, request: AgentTeamAuthorizedUnwatchMemberRequest): asserts operation is AgentTeamMemberWatchStoppedOperation {
    if (operation.kind !== 'team/member-watch-stopped' || !this.sameActor(operation.actor, request.actor)
      || operation.data.workspaceId !== request.workspaceId
      || operation.data.watchRef !== request.watchRef
      || operation.data.reason !== request.reason?.trim()) this.throwRequestCollision(request.requestId)
  }

  private watchResult(operation: AgentTeamMemberWatchStartedOperation): AgentTeamWatchMemberResult {
    return Object.freeze({ receipt: this.receipt(operation), watch: operation.data.watch })
  }

  private unwatchResult(operation: AgentTeamMemberWatchStoppedOperation): AgentTeamUnwatchMemberResult {
    return Object.freeze({ receipt: this.receipt(operation), watchRef: operation.data.watchRef, memberId: operation.data.memberId })
  }

  /** Leadership authority for a watch: an enabled leader of this Workspace, and nobody else. */
  private assertWatchLeader(actor: AgentTeamMemberActor, workspaceId: WorkspaceId): AgentTeamAgentMember {
    if (this.assertActorForWorkspace(actor, workspaceId).kind !== 'member') throw new Error('agent-team Member watch requires Member authority')
    const member = this.requireMember(actor.memberId)
    if (member.leader !== true) throw new Error('only the Team Leader can watch Members')
    return member
  }

  private watchMinutes(value: number | undefined, fallback: number, min: number, max: number, field: string): number {
    const minutes = value ?? fallback
    if (!Number.isInteger(minutes) || minutes < min || minutes > max) throw new Error(`${field} must be an integer between ${min} and ${max}`)
    return minutes
  }

  private assertSameMessage(operation: AgentTeamOperation, request: AgentTeamAuthorizedSendMessageRequest, recipients: readonly AgentTeamMemberId[], parentTaskRef: AgentTeamTaskRef | undefined): asserts operation is AgentTeamMessageSentOperation {
    if (operation.kind !== 'team/message-sent' || !this.sameActor(operation.actor, request.actor)
      || operation.data.workspaceId !== request.workspaceId || operation.data.message.channelRef !== request.channelRef
      || operation.data.message.body !== request.body.trim() || !this.sameList(operation.data.mentions, recipients)
      || !this.sameList(operation.data.message.attachments?.map(attachment => attachment.attachmentId) ?? [], request.attachments ?? [])
      || (request.asTask !== false) !== (operation.data.task !== undefined)
      || operation.data.task?.parentTaskRef !== parentTaskRef) this.throwRequestCollision(request.requestId)
  }

  private assertSameMessageEdit(operation: AgentTeamOperation, request: AgentTeamAuthorizedEditMessageRequest): asserts operation is AgentTeamMessageEditedOperation {
    if (operation.kind !== 'team/message-edited' || !this.sameActor(operation.actor, request.actor)
      || operation.data.workspaceId !== request.workspaceId || operation.data.message.messageRef !== request.messageRef
      || operation.data.message.body !== request.body.trim()) this.throwRequestCollision(request.requestId)
  }

  private assertSameMessageRecall(operation: AgentTeamOperation, request: AgentTeamAuthorizedRecallMessageRequest): asserts operation is AgentTeamMessageRecalledOperation {
    if (operation.kind !== 'team/message-recalled' || !this.sameActor(operation.actor, request.actor)
      || operation.data.workspaceId !== request.workspaceId || operation.data.message.messageRef !== request.messageRef
      || operation.data.mode !== request.mode) this.throwRequestCollision(request.requestId)
  }

  /**
   * Resolve the optional sub-task parent of a Task creation: full or
   * unambiguous abbreviated ref, in this Workspace, same Channel as the new
   * Task, and still open. Cross-Channel parents would fork the per-Channel
   * numbering a Task row shows, so they are refused instead of silently
   * renumbered; a closed parent takes no new sub-tasks.
   */
  private resolveParentTaskRef(request: AgentTeamAuthorizedSendMessageRequest, channelRef: AgentTeamChannelRef): AgentTeamTaskRef | undefined {
    if (request.parentTaskRef === undefined) return undefined
    if (request.asTask === false) throw new Error('parentTaskRef requires a Task creation; omit asTask:false or drop parentTaskRef')
    const key = this.uniqueRefKey(this.state.tasks, request.parentTaskRef, 'task')
    const parent = key === undefined ? undefined : this.state.tasks.get(key)
    if (parent === undefined) throw new Error(`unknown Task '${request.parentTaskRef}'${this.unknownRefHint(request.parentTaskRef, 'task', 'Task')}`)
    const parentChannel = this.state.channels.get(parent.channelRef)
    if (parentChannel === undefined || parentChannel.workspaceId !== request.workspaceId || parentChannel.state === 'archived') {
      throw new Error(`Task '${parent.taskRef}' is not available in this Workspace`)
    }
    if (parent.channelRef !== channelRef) {
      throw new Error(`a sub-task must live in its parent's Channel: '${parent.taskRef}' is in '${parent.channelRef}', this send targets '${channelRef}'`)
    }
    if (parent.resolution === 'closed') throw new Error(`Task '${parent.taskRef}' is closed; reopen it before adding sub-tasks`)
    return parent.taskRef
  }

  private assertSameReply(operation: AgentTeamOperation, request: AgentTeamAuthorizedReplyRequest, recipients: readonly AgentTeamMemberId[]): asserts operation is AgentTeamThreadRepliedOperation {
    if (operation.kind !== 'team/thread-replied' || !this.sameActor(operation.actor, request.actor)
      || operation.data.workspaceId !== request.workspaceId
      || (request.threadRef !== undefined && operation.data.thread.threadRef !== request.threadRef)
      || (request.taskRef !== undefined && operation.data.task?.taskRef !== request.taskRef)
      || (request.threadRef === undefined && request.taskRef === undefined)
      || operation.data.message.body !== request.body.trim() || operation.data.baseRevision !== request.baseRevision
      || !this.sameList(operation.data.mentions, recipients)) this.throwRequestCollision(request.requestId)
  }

  private assertSamePromotion(operation: AgentTeamOperation, request: AgentTeamAuthorizedPromoteThreadRequest): asserts operation is AgentTeamThreadPromotedOperation {
    if (operation.kind !== 'team/thread-promoted' || !this.sameActor(operation.actor, request.actor)
      || operation.data.workspaceId !== request.workspaceId
      || operation.data.thread.threadRef !== request.threadRef
      || operation.data.baseRevision !== request.baseRevision) {
      this.throwRequestCollision(request.requestId)
    }
  }

  private assertSameClaim(operation: AgentTeamOperation, request: AgentTeamAuthorizedClaimRequest): asserts operation is AgentTeamClaimChangedOperation {
    const kind = request.action === 'claim' ? 'team/claim-created' : request.action === 'done' ? 'team/claim-done' : 'team/claim-released'
    if (operation.kind !== kind || !this.sameActor(operation.actor, request.actor) || operation.data.workspaceId !== request.workspaceId
      || operation.data.task.taskRef !== request.taskRef || operation.data.baseRevision !== request.baseRevision
      || (request.action === 'claim' ? operation.data.claim.direction !== request.direction?.trim() : operation.data.claim.claimRef !== request.claimRef)) this.throwRequestCollision(request.requestId)
  }

  private assertSameTask(operation: AgentTeamOperation, request: AgentTeamAuthorizedTaskRequest): asserts operation is AgentTeamTaskChangedOperation {
    if (operation.kind !== 'team/task-changed' || !this.sameActor(operation.actor, request.actor)
      || operation.data.workspaceId !== request.workspaceId || operation.data.task.taskRef !== request.taskRef
      || operation.data.baseRevision !== request.baseRevision || operation.data.activity.kind !== request.action) this.throwRequestCollision(request.requestId)
  }

  private assertSameQueueAssign(operation: AgentTeamOperation, request: AgentTeamAuthorizedQueueAssignRequest): asserts operation is AgentTeamQueueAssignedOperation {
    if (operation.kind !== 'team/queue-assigned' || !this.sameActor(operation.actor, request.actor)
      || operation.data.workspaceId !== request.workspaceId || operation.data.memberId !== request.memberId
      || operation.data.entries.length !== request.items.length
      || operation.data.entries.some((entry, index) => entry.taskRef !== request.items[index]?.taskRef)
      || operation.data.atIndex !== request.atIndex) this.throwRequestCollision(request.requestId)
  }

  private assertSameQueueAmend(operation: AgentTeamOperation, request: AgentTeamAuthorizedQueueAmendRequest): asserts operation is AgentTeamQueueAmendedOperation {
    if (operation.kind !== 'team/queue-amended' || !this.sameActor(operation.actor, request.actor)
      || operation.data.workspaceId !== request.workspaceId || operation.data.memberId !== request.memberId
      || operation.data.action !== request.action
      || (request.entryRef !== undefined && operation.data.entryRef !== request.entryRef)
      || (request.action === 'modify' && (operation.data.note ?? undefined) !== (request.note?.trim() ?? undefined))
      || (request.action === 'reorder' && (operation.data.order?.join('\u0000') ?? '') !== (request.order?.join('\u0000') ?? ''))) {
      this.throwRequestCollision(request.requestId)
    }
  }

  private assertSameQueueReassign(operation: AgentTeamOperation, request: AgentTeamAuthorizedQueueReassignRequest): asserts operation is AgentTeamQueueReassignedOperation {
    if (operation.kind !== 'team/queue-reassigned' || !this.sameActor(operation.actor, request.actor)
      || operation.data.workspaceId !== request.workspaceId || operation.data.entry.entryRef !== request.entryRef
      || operation.data.fromMemberId !== request.fromMemberId || operation.data.toMemberId !== request.toMemberId) {
      this.throwRequestCollision(request.requestId)
    }
  }

  private assertSameRemoval(operation: AgentTeamOperation, request: AgentTeamAuthorizedRemoveMemberRequest): asserts operation is AgentTeamMemberRemovedOperation {
    if (operation.kind !== 'team/member-removed' || !this.sameActor(operation.actor, request.actor)
      || operation.data.member.memberId !== request.memberId) this.throwRequestCollision(request.requestId)
  }

  private assertSameArchival(operation: AgentTeamOperation, request: AgentTeamAuthorizedArchiveMemberRequest): asserts operation is AgentTeamMemberArchivedOperation {
    if (operation.kind !== 'team/member-archived' || !this.sameActor(operation.actor, request.actor)
      || operation.data.member.memberId !== request.memberId) this.throwRequestCollision(request.requestId)
  }

  private assertSameAttention(operation: AgentTeamOperation, request: AgentTeamAuthorizedThreadAttentionRequest): asserts operation is AgentTeamThreadAttentionChangedOperation {
    if (operation.kind !== 'team/thread-attention-changed' || !this.sameActor(operation.actor, request.actor)
      || operation.data.workspaceId !== request.workspaceId
      || (request.threadRef !== undefined && operation.data.thread.threadRef !== request.threadRef)
      || (request.taskRef !== undefined && operation.data.task?.taskRef !== request.taskRef)
      || (request.threadRef === undefined && request.taskRef === undefined)
      || operation.data.action !== request.action) this.throwRequestCollision(request.requestId)
  }

  private assertSameThreadRead(operation: AgentTeamOperation, request: AgentTeamAuthorizedThreadReadRequest): asserts operation is AgentTeamThreadReadOperation {
    if (operation.kind !== 'team/thread-read' || !this.sameActor(operation.actor, request.actor)
      || operation.data.workspaceId !== request.workspaceId
      || (request.threadRef !== undefined && threadReadTargetOf(operation.data).threadRef !== request.threadRef)
      || (request.taskRef !== undefined && threadReadTargetOf(operation.data).taskRef !== request.taskRef)
      || (request.threadRef === undefined && request.taskRef === undefined)) this.throwRequestCollision(request.requestId)
  }

  private sameTask(left: AgentTeamTask, right: AgentTeamTask): boolean {
    return this.sameTaskIdentity(left, right) && left.status === right.status && left.resolution === right.resolution
  }

  private sameTaskIdentity(left: AgentTeamTask, right: AgentTeamTask): boolean {
    return left.taskRef === right.taskRef && left.channelRef === right.channelRef && left.threadRef === right.threadRef
  }

  private sameClaim(left: AgentTeamClaim, right: AgentTeamClaim): boolean {
    return this.sameClaimIdentity(left, right) && left.state === right.state
  }

  private sameClaimIdentity(left: AgentTeamClaim, right: AgentTeamClaim): boolean {
    return left.claimRef === right.claimRef && left.taskRef === right.taskRef && left.threadRef === right.threadRef
      && left.owner === right.owner && left.direction === right.direction && left.normalizedDirection === right.normalizedDirection
  }

  private sameThread(left: AgentTeamThread, right: AgentTeamThread): boolean {
    return left.threadRef === right.threadRef && left.taskRef === right.taskRef && left.revision === right.revision
  }

  private sameMemberIdentity(left: AgentTeamAgentMember, right: AgentTeamAgentMember): boolean {
    return left.memberId === right.memberId && left.sessionId === right.sessionId && left.workspaceId === right.workspaceId
      && left.handle === right.handle && left.description === right.description && left.presetId === right.presetId
      && isDeepStrictEqual(left.model ?? undefined, right.model ?? undefined)
      && isDeepStrictEqual(left.modelFallbacks ?? undefined, right.modelFallbacks ?? undefined)
      && left.privateMemoryPath === right.privateMemoryPath
  }

  /** sameMemberIdentity minus the sessionId: every durable Member fact a session renewal must carry over unchanged. */
  private sameMemberFacts(left: AgentTeamAgentMember, right: AgentTeamAgentMember): boolean {
    return left.memberId === right.memberId && left.workspaceId === right.workspaceId
      && left.handle === right.handle && left.description === right.description && left.presetId === right.presetId
      && isDeepStrictEqual(left.model ?? undefined, right.model ?? undefined)
      && isDeepStrictEqual(left.modelFallbacks ?? undefined, right.modelFallbacks ?? undefined)
      && left.privateMemoryPath === right.privateMemoryPath
  }

  private sameActor(left: AgentTeamHumanActor | AgentTeamAssistantActor | AgentTeamMemberActor, right: AgentTeamHumanActor | AgentTeamAssistantActor | AgentTeamMemberActor): boolean {
    return left.kind === right.kind && left.memberId === right.memberId && left.handle === right.handle
  }

  private latestStopEpisodeRequestedAt(memberId: AgentTeamMemberId): string | undefined {
    for (let index = this.state.ordered.length - 1; index >= 0; index -= 1) {
      const operation = this.state.ordered[index]!
      if (operation.kind === 'team/member-stop-changed'
        && operation.data.member.memberId === memberId
        && operation.data.member.stopState !== undefined) return operation.data.member.stopState.requestedAt
    }
    return undefined
  }

  private nextStopEpisodeRequestedAt(previousRequestedAt?: string): string {
    const requestedAt = this.createOccurredAt()
    return previousRequestedAt === undefined || Date.parse(requestedAt) > Date.parse(previousRequestedAt)
      ? requestedAt
      : new Date(Date.parse(previousRequestedAt) + 1).toISOString()
  }

  private assertValidMemberStopTransition(prior: AgentTeamAgentMember, next: AgentTeamAgentMember): boolean {
    const { stopState: before, ...priorFacts } = prior
    const { stopState: after, ...nextFacts } = next
    if (!isDeepStrictEqual(priorFacts, nextFacts)) return false
    if (after === undefined || before === undefined) return true
    if (before.phase === 'stopping' && before.requestedBy === 'schedule'
      && after.mode === 'immediate' && after.phase === 'stopped' && after.requestedBy === 'human'
      && after.requestedAt !== before.requestedAt) return true
    if (before.mode !== after.mode || before.requestedBy !== after.requestedBy || before.requestedAt !== after.requestedAt) return false
    if (before.phase === 'stopped') return after.phase === 'stopped'
    return after.phase === 'stopping' || after.phase === 'stopped'
  }

  private sameList<T>(left: readonly T[], right: readonly T[]): boolean {
    return left.length === right.length && left.every((value, index) => value === right[index])
  }

  private attentionKey(memberId: AgentTeamMemberId, threadRef: AgentTeamThreadRef): string {
    return `${memberId}\u0000${threadRef}`
  }

  private directMarkerKey(marker: Pick<AgentTeamDirectMarker, 'memberId' | 'threadRef' | 'messageRef'> & Partial<Pick<AgentTeamDirectMarker, 'sequence'>>): string {
    return `${marker.memberId}\u0000${marker.threadRef}\u0000${marker.messageRef}`
  }

  private activityMarkerKey(marker: Pick<AgentTeamActivityMarker, 'memberId' | 'threadRef' | 'activityRef'> & Partial<Pick<AgentTeamActivityMarker, 'sequence'>>): string {
    return `${marker.memberId}\u0000${marker.threadRef}\u0000${marker.activityRef}`
  }

  private addMembership(target: Pick<Projection, 'memberships'>, channelRef: AgentTeamChannelRef, memberId: AgentTeamMemberId): void {
    const members = target.memberships.get(channelRef) ?? new Set<AgentTeamMemberId>()
    members.add(memberId)
    target.memberships.set(channelRef, members)
  }

  private addRef(refs: Set<string>, ref: string): void {
    if (refs.has(ref)) throw new Error(`agent-team ledger repeats entity ref '${ref}'`)
    refs.add(ref)
  }

  private throwRequestCollision(requestId: AgentTeamRequestId): never {
    throw new Error(`agent-team request id '${requestId}' was reused with a different operation or payload`)
  }

  private channelResult(operation: AgentTeamChannelCreatedOperation): AgentTeamCreateChannelResult {
    return Object.freeze({ receipt: this.receipt(operation), channel: operation.data.channel, memberIds: operation.data.memberIds })
  }

  private channelUpdateResult(operation: AgentTeamChannelUpdatedOperation): AgentTeamUpdateChannelResult {
    return Object.freeze({ receipt: this.receipt(operation), channel: operation.data.channel })
  }

  private memberResult(operation: AgentTeamMemberAddedOperation | AgentTeamMemberSuspendedOperation | AgentTeamMemberResumedOperation | AgentTeamMemberSessionRestartedOperation | AgentTeamMemberSessionRenewedOperation | AgentTeamMemberSessionRolledOverOperation | AgentTeamMemberUpdatedOperation | AgentTeamMemberModelScheduledOperation | AgentTeamMemberCapabilityChangedOperation): AgentTeamDurableMemberResult {
    return Object.freeze({ receipt: this.receipt(operation), member: operation.data.member })
  }

  private memberStopResult(operation: AgentTeamMemberStopChangedOperation): AgentTeamChangeMemberStopStateResult {
    return Object.freeze({ receipt: this.receipt(operation), member: operation.data.member, releasedClaims: operation.data.claims })
  }

  private assertSameMemberStopState(operation: AgentTeamOperation, request: AgentTeamAuthorizedChangeMemberStopStateRequest): asserts operation is AgentTeamMemberStopChangedOperation {
    if (operation.kind !== 'team/member-stop-changed' || operation.data.member.memberId !== request.memberId
      || !this.participatedInAt(operation.data.member.memberId, request.workspaceId, operation.sequence) || operation.actor.kind !== 'human'
      || operation.actor.memberId !== request.actor.memberId || operation.requestId !== request.requestId) this.throwRequestCollision(request.requestId)
    const expected = request.action === 'continue' ? undefined : request.action === 'stop' ? 'stopping' : 'stopped'
    if ((operation.data.member.stopState?.phase) !== expected
      || operation.data.member.stopState?.requestedBy !== (request.requestedBy ?? 'human')
      || (request.expectedRequestedAt !== undefined && operation.data.member.stopState?.requestedAt !== request.expectedRequestedAt)) this.throwRequestCollision(request.requestId)
  }

  private memberStatusResult(operation: AgentTeamMemberStatusChangedOperation): AgentTeamSetMemberStatusResult {
    const member = this.requireMember(operation.data.memberId)
    return Object.freeze({ kind: 'committed', receipt: this.receipt(operation), member, status: operation.data.status })
  }

  private memberFreeRequestResult(operation: AgentTeamMemberFreeRequestedOperation): AgentTeamRequestMemberFreeResult {
    const member = this.requireMember(operation.data.memberId)
    return Object.freeze({ kind: 'committed', receipt: this.receipt(operation), member })
  }

  private memberFreeDecisionResult(operation: AgentTeamMemberFreeDecidedOperation): AgentTeamDecideMemberFreeResult {
    const member = this.requireMember(operation.data.memberId)
    return Object.freeze({ kind: 'committed', receipt: this.receipt(operation), member, decision: operation.data.decision })
  }

  /** The recorded value of one interrupt operation; the same shape the stack query and the replay return. */
  private interruptValue(operation: AgentTeamOperation): AgentTeamMemberInterrupt {
    if (operation.kind !== 'team/member-interrupt-recorded') throw new Error('interrupt result requires a recording operation')
    return operation.data.interrupt
  }

  private interruptResult(operation: AgentTeamOperation): { readonly receipt: AgentTeamOperationReceipt; readonly interrupt: AgentTeamMemberInterrupt } {
    return Object.freeze({ receipt: this.receipt(operation), interrupt: this.interruptValue(operation) })
  }

  private interruptResolveResult(operation: AgentTeamOperation): { readonly receipt: AgentTeamOperationReceipt; readonly interruptRef: AgentTeamInterruptRef; readonly resolution: AgentTeamInterruptResolution } {
    if (operation.kind !== 'team/member-interrupt-resolved') throw new Error('interrupt result requires a resolving operation')
    return Object.freeze({ receipt: this.receipt(operation), interruptRef: operation.data.interruptRef, resolution: operation.data.resolution })
  }

  private joinResult(operation: AgentTeamChannelMemberAddedOperation): AgentTeamJoinChannelResult {
    return Object.freeze({ receipt: this.receipt(operation), channelRef: operation.data.channelRef, memberId: operation.data.memberId })
  }

  /** One Member's queue as the Client and tools render it: projection items carrying Task rows and standings. */
  private queueItemsFor(memberId: AgentTeamMemberId, workspaceId: WorkspaceId): readonly AgentTeamQueueEntryItem[] {
    const queue = this.state.queues.get(memberQueueKey(memberId, workspaceId)) ?? []
    const numbers = this.taskNumbers(workspaceId)
    return Object.freeze(queue.map(entry => this.queueItemFor(entry, numbers)))
  }

  private queueItemFor(entry: AgentTeamQueueEntry, numbers: ReadonlyMap<AgentTeamTaskRef, number>): AgentTeamQueueEntryItem {
    const task = this.state.tasks.get(entry.taskRef)
    if (task === undefined) throw new Error(`queue entry '${entry.entryRef}' references missing Task '${entry.taskRef}'`)
    return Object.freeze({
      entryRef: entry.entryRef,
      task: this.taskRowFor(task, numbers),
      ...(entry.note === undefined ? {} : { note: entry.note }),
      addedBy: entry.addedBy,
      addedAt: entry.addedAt,
      standing: this.queueEntryStanding(entry),
    })
  }

  private queueResult(operation: AgentTeamQueueAssignedOperation | AgentTeamQueueAmendedOperation): Extract<AgentTeamQueueResult, { kind: 'committed' }> {
    return Object.freeze({ kind: 'committed', receipt: this.receipt(operation), memberId: operation.data.memberId,
      queue: this.queueItemsFor(operation.data.memberId, operation.data.workspaceId) })
  }

  private queueReassignResult(operation: AgentTeamQueueReassignedOperation): Extract<AgentTeamQueueReassignResult, { kind: 'committed' }> {
    return Object.freeze({ kind: 'committed', receipt: this.receipt(operation),
      entry: this.queueItemFor(operation.data.entry, this.taskNumbers(operation.data.workspaceId)),
      fromMemberId: operation.data.fromMemberId, toMemberId: operation.data.toMemberId,
      toQueue: this.queueItemsFor(operation.data.toMemberId, operation.data.workspaceId) })
  }

  private channelMemberRemovalResult(operation: AgentTeamChannelMemberRemovedOperation): AgentTeamRemoveChannelMemberResult {
    return Object.freeze({ receipt: this.receipt(operation), channelRef: operation.data.channelRef, memberId: operation.data.memberId,
      releasedClaims: operation.data.claims, removedAttention: operation.data.inbox.attention.removed })
  }

  private workspaceJoinResult(operation: AgentTeamMemberWorkspaceJoinedOperation): AgentTeamJoinWorkspaceResult {
    return Object.freeze({ receipt: this.receipt(operation), memberId: operation.data.memberId, workspaceId: operation.data.workspaceId })
  }

  private workspaceLeaveResult(operation: AgentTeamMemberWorkspaceLeftOperation): AgentTeamLeaveWorkspaceResult {
    return Object.freeze({ receipt: this.receipt(operation), memberId: operation.data.memberId, workspaceId: operation.data.workspaceId,
      releasedClaims: operation.data.claims, removedAttention: operation.data.inbox.attention.removed })
  }

  private channelArchivalResult(operation: AgentTeamChannelArchivedOperation): AgentTeamArchiveChannelResult {
    return Object.freeze({ receipt: this.receipt(operation), channel: operation.data.channel,
      releasedClaims: operation.data.claims })
  }

  private messageResult(operation: AgentTeamMessageSentOperation): Extract<AgentTeamSendMessageResult, { kind: 'committed' }> {
    return Object.freeze(this.committedMessageResult(operation))
  }

  private replyResult(operation: AgentTeamThreadRepliedOperation, undelivered: readonly AgentTeamMemberId[] = []): Extract<AgentTeamReplyResult, { kind: 'committed' }> {
    return Object.freeze(this.committedMessageResult(operation, undelivered))
  }

  /** Ledger-side results stop short of `stoppedMembers`: the Host force-stop loop owns that field. */
  private messageEditResult(operation: AgentTeamMessageEditedOperation): AgentTeamEditMessageResult {
    return Object.freeze({ kind: 'committed', receipt: this.receipt(operation), message: operation.data.message, thread: operation.data.thread })
  }

  private messageRecallResult(operation: AgentTeamMessageRecalledOperation): AgentTeamRecallMessageResult {
    return Object.freeze({ kind: 'committed', receipt: this.receipt(operation), message: operation.data.message, thread: operation.data.thread })
  }

  private claimResult(operation: AgentTeamClaimChangedOperation): Extract<AgentTeamClaimResult, { kind: 'committed' }> {
    const attention = operation.data.inbox.attention.set.find(candidate => candidate.memberId === operation.data.claim.owner)
    const base = { kind: 'committed' as const, receipt: this.receipt(operation), activity: operation.data.activity,
      claim: operation.data.claim, task: operation.data.task, thread: operation.data.thread }
    return attention === undefined ? Object.freeze(base) : Object.freeze({ ...base, attention })
  }

  private taskResult(operation: AgentTeamTaskChangedOperation): Extract<AgentTeamTaskResult, { kind: 'committed' }> {
    return Object.freeze({ kind: 'committed', receipt: this.receipt(operation), activity: operation.data.activity,
      task: operation.data.task, thread: operation.data.thread, claims: operation.data.claims })
  }

  private attentionResult(operation: AgentTeamThreadAttentionChangedOperation): AgentTeamThreadAttentionResult {
    return Object.freeze({ receipt: this.receipt(operation), ...(operation.data.task === undefined ? {} : { task: operation.data.task }), thread: operation.data.thread,
      ...(operation.data.inbox.attention.set[0] === undefined ? {} : { attention: operation.data.inbox.attention.set[0] }) })
  }

  private promotionResult(operation: AgentTeamThreadPromotedOperation): Extract<AgentTeamPromoteThreadResult, { kind: 'committed' }> {
    return Object.freeze({ kind: 'committed', receipt: this.receipt(operation), activity: operation.data.activity,
      task: operation.data.task, thread: operation.data.thread })
  }

  /**
   * The Thread picture a read answers with, derived from the projection the
   * read resolved against. Committed reads, no-op reads and retries all share
   * this one derivation, so a read that writes nothing still returns the same
   * Attention, facts, watermark and unread count a committed one would.
   */
  private readPicture(prepared: PreparedRead): Omit<AgentTeamThreadReadResult, 'receipt'> {
    return Object.freeze({ ...(prepared.task === undefined ? {} : { task: prepared.task }), thread: prepared.thread,
      claims: prepared.claims, anchor: prepared.anchor, anchorMentions: prepared.anchorMentions, facts: prepared.facts,
      readThroughSequence: prepared.readThroughSequence, remainingUnreadCount: prepared.remainingUnreadCount,
      earlierFactCount: prepared.earlierFactCount,
      ...(prepared.attention === undefined ? {} : { attention: prepared.attention }),
      consumedDirectMarkers: prepared.inbox.directMarkers.removed })
  }

  private receipt(operation: AgentTeamOperation): AgentTeamOperationReceipt {
    return Object.freeze({ operationId: operation.operationId, requestId: operation.requestId, sequence: operation.sequence, occurredAt: operation.occurredAt })
  }

  private removalResult(operation: AgentTeamMemberRemovedOperation): AgentTeamRemoveMemberResult {
    return Object.freeze({ receipt: this.receipt(operation), member: operation.data.member,
      releasedClaims: operation.data.claims, removedAttention: operation.data.inbox.attention.removed })
  }

  private archivalResult(operation: AgentTeamMemberArchivedOperation): AgentTeamArchiveMemberResult {
    return Object.freeze({ receipt: this.receipt(operation), member: operation.data.member,
      releasedClaims: operation.data.claims, removedAttention: operation.data.inbox.attention.removed })
  }

  private operationBase(request: { readonly requestId: AgentTeamRequestId; readonly actor: AgentTeamHumanActor | AgentTeamAssistantActor | AgentTeamMemberActor }, sequence: number) {
    return { sequence, operationId: this.createOperationId(), requestId: request.requestId, occurredAt: this.createOccurredAt(),
      actor: Object.freeze({ ...request.actor }), previousOperationId: this.state.ordered.at(-1)?.operationId ?? null }
  }

  private nextSequence(): number {
    if (this.state.ordered.length === 0) throw new Error('agent-team ledger is not initialized')
    return this.state.ordered.length + 1
  }

  private ref(kind: 'channel'): AgentTeamChannelRef
  private ref(kind: 'message'): AgentTeamMessageRef
  private ref(kind: 'task'): AgentTeamTaskRef
  private ref(kind: 'thread'): AgentTeamThreadRef
  private ref(kind: 'claim'): AgentTeamClaimRef
  private ref(kind: 'entry'): AgentTeamQueueEntryRef
  private ref(kind: 'activity'): AgentTeamActivityRef
  private ref(kind: 'interrupt'): AgentTeamInterruptRef
  private ref(kind: 'watch'): AgentTeamMemberWatchRef
  private ref(kind: 'channel' | 'message' | 'task' | 'thread' | 'claim' | 'entry' | 'activity' | 'interrupt' | 'watch') {
    return this.createRef(kind)
  }

  private committed<T>(value: T): AgentTeamLedgerResult<T> { return Object.freeze({ value, committed: true }) }
  private resolved<T>(value: T): AgentTeamLedgerResult<T> { return Object.freeze({ value, committed: false }) }

  private sortedRecords(): Array<[AgentTeamOperationId, AgentTeamOperation]> {
    const records = [...this.table.entries()].sort((left, right) => left[1].sequence - right[1].sequence)
    const occurrences = new Map<AgentTeamMessageRef, string>()
    const instants = new Map<number, string>()
    for (const [, operation] of records) {
      instants.set(operation.sequence, operation.occurredAt)
      if (operation.kind === 'team/message-sent' || operation.kind === 'team/thread-replied') {
        occurrences.set(operation.data.message.messageRef, operation.data.message.occurredAt ?? operation.occurredAt)
      }
    }
    // Replay against a scratch projection while normalizing, so a legacy
    // cleanup repair sees the same state its validator will.
    const projection = emptyProjection()
    return records.map(([id, operation]) => {
      const normalized = this.repairLegacyChannelCleanup(this.normalizeOperation(operation, occurrences, instants), projection)
      this.applyTo(projection, normalized)
      return [id, normalized]
    })
  }

  /**
   * Repairs releases up to 0.1.9 whose Channel archival and Channel
   * member-removal inbox cleanup was scoped to taskful Threads only (the
   * collector read the Task projection), so archiving or member removal in a
   * Channel holding a taskless Thread with Attention or markers wrote an
   * incomplete inbox and every later load rejected the record, leaving the
   * profile unable to boot. Records carrying exactly that legacy cleanup are
   * repaired in memory the same way pre-envelope Thread reads are; any other
   * inbox still fails validation, so a forgery is not silently accepted.
   */
  private repairLegacyChannelCleanup(operation: AgentTeamOperation, projection: Projection): AgentTeamOperation {
    if (operation.kind === 'team/channel-archived') {
      const channelRef = operation.data.channel.channelRef
      const expected = this.channelArchivalInboxFrom(projection, this.channelThreadRefsFrom(projection, channelRef))
      if (!isDeepStrictEqual(operation.data.inbox, expected)
        && isDeepStrictEqual(operation.data.inbox, this.channelArchivalInboxFrom(projection, this.legacyChannelThreadRefs(projection, channelRef)))) {
        return { ...operation, data: { ...operation.data, inbox: expected } }
      }
      return operation
    }
    if (operation.kind === 'team/channel-member-removed') {
      const { channelRef, memberId } = operation.data
      const expected = this.removeMemberThreadInboxFrom(projection, memberId, this.channelThreadRefsFrom(projection, channelRef))
      if (!isDeepStrictEqual(operation.data.inbox, expected)
        && isDeepStrictEqual(operation.data.inbox, this.removeMemberThreadInboxFrom(projection, memberId, this.legacyChannelThreadRefs(projection, channelRef)))) {
        return { ...operation, data: { ...operation.data, inbox: expected } }
      }
      return operation
    }
    return operation
  }

  /** The pre-fix Channel Thread scope: only Threads carrying a Task. */
  private legacyChannelThreadRefs(projection: Projection, channelRef: AgentTeamChannelRef): Set<AgentTeamThreadRef> {
    return new Set([...projection.tasks.values()].filter(task => task.channelRef === channelRef).map(task => task.threadRef))
  }

  /**
   * Ledgers written before message occurredAt existed store bare messages;
   * snapshot-shaped Thread reads resolve instants from the originating
   * operations. A receipt-shaped read carries no message at all, so it passes
   * through untouched — the load path must never touch a shape it does not
   * have, and it never writes either form back.
   */
  private normalizeOperation(operation: AgentTeamOperation, occurrences: Map<AgentTeamMessageRef, string>, instants: Map<number, string>): AgentTeamOperation {
    if (operation.kind !== 'team/thread-read' || !isThreadReadSnapshot(operation.data)) return operation
    const data = operation.data
    const stamp = (message: AgentTeamStoredMessage): AgentTeamMessage => (
      message.occurredAt === undefined
        ? { ...message, occurredAt: occurrences.get(message.messageRef) ?? operation.occurredAt }
        : { ...message, occurredAt: message.occurredAt }
    )
    const stampEnvelope = (envelope: AgentTeamStoredThreadFact): AgentTeamThreadFact => envelope.kind === 'message'
      ? { kind: 'message', sequence: envelope.sequence, message: stamp(envelope.message), mentions: envelope.mentions,
        occurredAt: envelope.occurredAt ?? envelope.message.occurredAt ?? occurrences.get(envelope.message.messageRef) ?? operation.occurredAt }
      : { kind: 'activity', sequence: envelope.sequence, activity: envelope.activity,
        occurredAt: envelope.occurredAt ?? instants.get(envelope.sequence) ?? operation.occurredAt }
    const facts = data.facts.map((fact): AgentTeamThreadReadFact => (
      { ...fact, fact: stampEnvelope(fact.fact) }
    ))
    return { ...operation, data: { ...data, anchor: stamp(data.anchor), facts } }
  }

  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const guarded = this.ownsAuthority === undefined
      ? operation
      : async () => {
          if (this.authorityLost) throw new Error(AGENT_TEAM_AUTHORITY_LOST_MESSAGE)
          if (!(await this.ownsAuthority!())) {
            this.authorityLost = true
            throw new Error(AGENT_TEAM_AUTHORITY_LOST_MESSAGE)
          }
          return operation()
        }
    const result = this.operationTail.then(guarded)
    this.operationTail = result.then(() => {}, () => {})
    return result
  }
}
