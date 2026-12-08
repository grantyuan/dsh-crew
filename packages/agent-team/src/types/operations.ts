import type { SessionId, SessionLogOffset, SessionSeq } from "@deepseek-ai/dsh-session"
import type { WorkspaceId } from "@deepseek-ai/dsh-workspace"
import type {
  AgentTeamAgentMember,
  AgentTeamChannel,
  AgentTeamChannelRef,
  AgentTeamContextCheckpointRef,
  AgentTeamInterruptRef,
  AgentTeamInterruptResolution,
  AgentTeamMemberInterrupt,
  AgentTeamMemberWatch,
  AgentTeamMemberWatchRef,
  AgentTeamMemberWorkStatus,
  AgentTeamOperationBase,
  AgentTeamClaim,
  AgentTeamClaimActivity,
  AgentTeamClaimsReleasedActivity,
  AgentTeamInboxDelta,
  AgentTeamMemberId,
  AgentTeamMentionRedirect,
  AgentTeamMessage,
  AgentTeamMessageRef,
  AgentTeamQueueEntry,
  AgentTeamQueueEntryRef,
  AgentTeamStoredMessage,
  AgentTeamStoredThreadReadFact,
  AgentTeamTask,
  AgentTeamTaskActivity,
  AgentTeamTaskRef,
  AgentTeamThread,
  AgentTeamThreadAttention,
  AgentTeamThreadRef,
  AgentTeamTopicBroadcastId,
  AgentTeamTopicName,
} from "./entities.ts"

/** The first durable operation in every Agent Team ledger. */
export interface AgentTeamInitializedOperation extends AgentTeamOperationBase {
  readonly previousOperationId: null
  readonly kind: 'team/initialized'
  readonly data: {
    readonly humanMemberId: AgentTeamMemberId
  }
}

/** Durable creation of one Channel with its atomic initial memberships. */
export interface AgentTeamChannelCreatedOperation extends AgentTeamOperationBase {
  readonly kind: 'team/channel-created'
  readonly data: {
    readonly workspaceId: WorkspaceId
    readonly channel: AgentTeamChannel
    readonly memberIds: readonly AgentTeamMemberId[]
  }
}

/** Durable Agent Member creation with optional initial Channel memberships. */
export interface AgentTeamMemberAddedOperation extends AgentTeamOperationBase {
  readonly kind: 'team/member-added'
  readonly data: {
    readonly member: AgentTeamAgentMember
    readonly channelRefs: readonly AgentTeamChannelRef[]
  }
}

/** Durable suspension of one existing Agent Member. */
export interface AgentTeamMemberSuspendedOperation extends AgentTeamOperationBase {
  readonly kind: 'team/member-suspended'
  readonly data: { readonly member: AgentTeamAgentMember }
}

/** Durable change to an Agent's vacation state; Session and context are unchanged. */
export interface AgentTeamMemberStopChangedOperation extends AgentTeamOperationBase {
  readonly kind: 'team/member-stop-changed'
  readonly data: {
    readonly member: AgentTeamAgentMember
    readonly claims: readonly AgentTeamClaim[]
    readonly activities: readonly AgentTeamClaimsReleasedActivity[]
    readonly tasks: readonly AgentTeamTask[]
    readonly threads: readonly AgentTeamThread[]
    readonly inbox: AgentTeamInboxDelta
  }
}

/** Durable re-enablement of one suspended Agent Member. */
export interface AgentTeamMemberResumedOperation extends AgentTeamOperationBase {
  readonly kind: 'team/member-resumed'
  readonly data: { readonly member: AgentTeamAgentMember }
}

/**
 * Durable archival of one Agent Member: the Member leaves every surface while
 * its Session log and private memory stay recoverable. Like removal, the
 * operation records the full cleanup snapshot — released Claims, public
 * release Activities, and the Member's Inbox delta — so replay recomputes the
 * same projection without runtime state.
 */
export interface AgentTeamMemberArchivedOperation extends AgentTeamOperationBase {
  readonly kind: 'team/member-archived'
  readonly data: {
    readonly member: AgentTeamAgentMember
    /** Claims released because this Member became hidden. */
    readonly claims: readonly AgentTeamClaim[]
    /** Public release summaries for the affected Threads. */
    readonly activities: readonly AgentTeamClaimsReleasedActivity[]
    readonly tasks: readonly AgentTeamTask[]
    readonly threads: readonly AgentTeamThread[]
    readonly inbox: AgentTeamInboxDelta
  }
}

/**
 * Audit record of one in-place Member session restart. The restart changes no
 * projection state — the Member keeps identity, transcript, and memory — so
 * apply() treats this operation as a marker only.
 */
export interface AgentTeamMemberSessionRestartedOperation extends AgentTeamOperationBase {
  readonly kind: 'team/member-session-restarted'
  readonly data: { readonly member: AgentTeamAgentMember }
}

/**
 * Legacy audit record of one in-place Member context clear (superseded by
 * `team/member-session-renewed`). The Host discarded the Member's persisted
 * Session log and recreated the live Session under the same sessionId.
 * Projection state is unchanged, so apply() treats this operation as a marker
 * only. Never written again; the schema and replay validation stay so
 * ledgers recorded before the renewal redesign keep replaying.
 */
export interface AgentTeamMemberContextClearedOperation extends AgentTeamOperationBase {
  readonly kind: 'team/member-context-cleared'
  readonly data: { readonly member: AgentTeamAgentMember }
}

/**
 * Durable transition of one Member onto a fresh Session: the Member keeps its
 * identity, memory, and binding while its sessionId moves to a newly created
 * Session whose first turn starts from an empty context. The previous Session
 * log stays on disk (archived from every grouping surface), and the new
 * Session header records the previous id as fork lineage.
 */
export interface AgentTeamMemberSessionRenewedOperation extends AgentTeamOperationBase {
  readonly kind: 'team/member-session-renewed'
  readonly data: {
    readonly member: AgentTeamAgentMember
    /** The Session the Member ran on before this renewal. */
    readonly previousSessionId: SessionId
  }
}

/**
 * Durable model-initiated rollover of one Member onto its next context
 * generation. The actor is the calling Member itself: the Host is the
 * executor, never a synthetic Human/system actor. The data records only the
 * verifiable envelope — session anchors, the successful handoff tool-result
 * sequence, and the trigger — because the private handoff prose stays in the
 * Member's own Session log, never in the Team ledger.
 */
export interface AgentTeamMemberSessionRolledOverOperation extends AgentTeamOperationBase {
  readonly kind: 'team/member-session-rolled-over'
  readonly data: {
    readonly member: AgentTeamAgentMember
    /** The Session the Member ran on before this rollover. */
    readonly previousSessionId: SessionId
    /** The fresh or seeded Session the Member transitions onto. */
    readonly newSessionId: SessionId
    /**
     * The Session a checkpoint return was seeded from. Absent on a fresh
     * rollover, where the new Session inherits no prefix and its lineage
     * parent is the previous active Session.
     */
    readonly sourceSessionId?: SessionId
    /**
     * Exclusive end of the seeded source prefix — its exact length in the
     * source log, from seq 0 through the checkpoint's `turn/end` inclusive.
     */
    readonly sourceThroughSeq?: SessionLogOffset
    /** Seq of the successful `context_rollover` tool result in the previous Session log. */
    readonly handoffEventSeq: SessionSeq
    /** The checkpoint a return was addressed to; absent on a fresh rollover. */
    readonly checkpointRef?: AgentTeamContextCheckpointRef
    /** Why the rollover happened: the model asked, or ('pressure') a historical Host order no longer produced. */
    readonly trigger: 'model' | 'pressure'
  }
}

/** Durable Human rename of one Channel's display facts; identity refs never change. */
export interface AgentTeamChannelUpdatedOperation extends AgentTeamOperationBase {
  readonly kind: 'team/channel-updated'
  readonly data: {
    readonly workspaceId: WorkspaceId
    readonly channel: AgentTeamChannel
  }
}

/** Durable Human edit of one Member's mutable facts (handle, description, model, prompt and context control). */
export interface AgentTeamMemberUpdatedOperation extends AgentTeamOperationBase {
  readonly kind: 'team/member-updated'
  readonly data: { readonly member: AgentTeamAgentMember }
}

/**
 * Durable move of one Member's schedule-applied route: the Host's
 * model-schedule monitor commits it when the effective route of the
 * Member's `modelSchedule` changes (a window boundary crossed, the schedule
 * edited or disabled). `member` carries the snapshot with the new
 * `scheduledModel`; an absent `scheduledModel` in that snapshot means the
 * Member fell back to its pinned model because no window covers (or the
 * schedule is off). The Human actor rides it because Host automations act
 * under delegated Human authority (like the context renewal and the
 * auto-prune commit) — the Client never sends it.
 */
export interface AgentTeamMemberModelScheduledOperation extends AgentTeamOperationBase {
  readonly kind: 'team/member-model-scheduled'
  readonly data: { readonly member: AgentTeamAgentMember }
}

/**
 * Durable capability-rating change for one Member: the Human edit commits it
 * under the Human actor, the designated Leader commits it through the
 * `team_rate` tool under the Leader's own member actor, and the opt-in
 * automatic assessment commits it under the delegated Human actor (the
 * auto-prune precedent). `member` carries the snapshot with the new
 * `capabilityScore`; an absent one in that snapshot means the rating was
 * cleared back to unrated. The snapshot moves exactly this one field.
 */
export interface AgentTeamMemberCapabilityChangedOperation extends AgentTeamOperationBase {
  readonly kind: 'team/member-capability-changed'
  readonly data: { readonly member: AgentTeamAgentMember }
}

/**
 * Durable declared work-status change of one Member (`working`/`busy`/`idle`/
 * `waiting`/`free`). The actor is the Member itself — through its own
 * `team_set_status` call for the four self statuses, or through the Host's
 * delivery automation committing `working` on the recipient's behalf when a
 * Human or designated Leader message reaches it (the rollover precedent: the
 * Host is the executor, the Member is the actor). The data moves exactly this
 * one field; unlike the lifecycle operations it carries no Member snapshot,
 * because a status change rides every task close and a full snapshot per
 * change would bloat the ledger.
 */
export interface AgentTeamMemberStatusChangedOperation extends AgentTeamOperationBase {
  readonly kind: 'team/member-status-changed'
  readonly data: {
    readonly memberId: AgentTeamMemberId
    readonly workspaceId: WorkspaceId
    readonly status: AgentTeamMemberWorkStatus
    readonly previous: AgentTeamMemberWorkStatus
  }
}

/**
 * Durable record of one Member's self-declared request for `free`. Under the
 * free-approval rule the request never lands `free` itself: it moves the
 * declared status to `waiting`, stamps the Member's one pending `freeRequest`
 * mark, and only the following `team/member-free-decided` operation may grant
 * it. The actor is the Member itself; `requestedAt` is the committing
 * operation's own instant and `previous` records the declared state the
 * request replaced.
 */
export interface AgentTeamMemberFreeRequestedOperation extends AgentTeamOperationBase {
  readonly kind: 'team/member-free-requested'
  readonly data: {
    readonly memberId: AgentTeamMemberId
    readonly workspaceId: WorkspaceId
    readonly requestedAt: string
    readonly previous: AgentTeamMemberWorkStatus
  }
}

/**
 * Durable Human-or-Leader decision on one Member's pending free request:
 * granted commits the `free` status, denied commits `idle`, and either way
 * the pending `freeRequest` mark clears so the Member can ask again. The
 * actor rides the queue-administration branch — the Human, or the
 * Workspace's designated Leader Member. `requestedAt` echoes the stamp of
 * the pending request being decided and `previous` the declared state the
 * decision replaces; the move touches exactly those two Member fields.
 */
export interface AgentTeamMemberFreeDecidedOperation extends AgentTeamOperationBase {
  readonly kind: 'team/member-free-decided'
  readonly data: {
    readonly memberId: AgentTeamMemberId
    readonly workspaceId: WorkspaceId
    readonly decision: 'granted' | 'denied'
    readonly requestedAt: string
    readonly previous: AgentTeamMemberWorkStatus
  }
}

/**
 * Durable record of one semantic question analysis: after the Human posted
 * a top-level message that reads as a question, the Host compared it with
 * the Human's own past top-level messages (one bounded model call) and
 * records what the comparison found. `digest` states the question's subject;
 * `similar` names the past Messages that asked the same thing again — the
 * durable importance raise; `conflict` marks that the question contradicts
 * or reopens an earlier one, which is the trigger for the Host's intent ask.
 * The operation records an analysis, never a decision: the Human's answer to
 * an intent ask is their own next Message. Committed under the Human actor
 * (the delegated automation authority).
 */
export interface AgentTeamQuestionAnalyzedOperation extends AgentTeamOperationBase {
  readonly kind: 'team/question-analyzed'
  readonly data: {
    readonly workspaceId: WorkspaceId
    readonly threadRef: AgentTeamThreadRef
    readonly messageRef: AgentTeamMessageRef
    readonly digest: string
    readonly similar: readonly { readonly messageRef: AgentTeamMessageRef; readonly threadRef: AgentTeamThreadRef; readonly digest: string }[]
    readonly conflict: boolean
  }
}

/** Durable addition of one Agent Member to one Channel. */
export interface AgentTeamChannelMemberAddedOperation extends AgentTeamOperationBase {
  readonly kind: 'team/channel-member-added'
  readonly data: {
    readonly workspaceId: WorkspaceId
    readonly channelRef: AgentTeamChannelRef
    readonly memberId: AgentTeamMemberId
  }
}

/** Durable removal of one Agent Member from one Channel and Channel-scoped cleanup. */
export interface AgentTeamChannelMemberRemovedOperation extends AgentTeamOperationBase {
  readonly kind: 'team/channel-member-removed'
  readonly data: {
    readonly workspaceId: WorkspaceId
    readonly channelRef: AgentTeamChannelRef
    readonly memberId: AgentTeamMemberId
    /** Claims released because this Member lost Channel authority. */
    readonly claims: readonly AgentTeamClaim[]
    /** Public release summaries for the affected Threads. */
    readonly activities: readonly AgentTeamClaimsReleasedActivity[]
    readonly tasks: readonly AgentTeamTask[]
    readonly threads: readonly AgentTeamThread[]
    readonly inbox: AgentTeamInboxDelta
  }
}

/**
 * Durable addition of one Workspace to an Agent Member's participation set.
 * Participation is a pure relation: it carries no Session and no execution
 * semantics — the Member's Session stays rooted in its default Workspace
 * (`member.workspaceId`, fixed at creation) and collaboration in the joined
 * Workspace is ledger work addressed by the workspaceId.
 */
export interface AgentTeamMemberWorkspaceJoinedOperation extends AgentTeamOperationBase {
  readonly kind: 'team/member-workspace-joined'
  readonly data: {
    readonly workspaceId: WorkspaceId
    readonly memberId: AgentTeamMemberId
  }
}

/**
 * Durable withdrawal of one non-default Workspace participation: the Member
 * loses Workspace authority while its identity, Session, and remaining
 * participations survive untouched. Every active Claim the Member holds on
 * the Workspace's Threads releases with public Activities, and its Attention
 * and markers for those Threads clear — a Member that no longer participates
 * must not leave Tasks stuck in progress or phantom unread counts behind it.
 */
export interface AgentTeamMemberWorkspaceLeftOperation extends AgentTeamOperationBase {
  readonly kind: 'team/member-workspace-left'
  readonly data: {
    readonly workspaceId: WorkspaceId
    readonly memberId: AgentTeamMemberId
    /** Claims released because this Member lost Workspace authority. */
    readonly claims: readonly AgentTeamClaim[]
    /** Public release summaries for the affected Threads. */
    readonly activities: readonly AgentTeamClaimsReleasedActivity[]
    readonly tasks: readonly AgentTeamTask[]
    readonly threads: readonly AgentTeamThread[]
    readonly inbox: AgentTeamInboxDelta
  }
}

/**
 * Durable archival of one Channel: the Channel and its Threads leave every
 * surface while all facts stay recoverable. Every active Claim on the
 * Channel's Threads releases (any owner), and every affected Member's
 * Attention and markers for those Threads clear — a hidden Channel must not
 * leave Tasks stuck in progress or phantom unread counts.
 */
export interface AgentTeamChannelArchivedOperation extends AgentTeamOperationBase {
  readonly kind: 'team/channel-archived'
  readonly data: {
    readonly workspaceId: WorkspaceId
    /** The Channel with its state moved to `archived`. */
    readonly channel: AgentTeamChannel
    /** Claims released across every Member with an active Claim here. */
    readonly claims: readonly AgentTeamClaim[]
    /** Public release summaries for the affected Threads. */
    readonly activities: readonly AgentTeamClaimsReleasedActivity[]
    readonly tasks: readonly AgentTeamTask[]
    readonly threads: readonly AgentTeamThread[]
    /** Attention and marker cleanup for every affected Member. */
    readonly inbox: AgentTeamInboxDelta
  }
}

/** Durable top-level Message, Thread, optional Task, and initial inbox facts. */
export interface AgentTeamMessageSentOperation extends AgentTeamOperationBase {
  readonly kind: 'team/message-sent'
  readonly data: {
    readonly workspaceId: WorkspaceId
    readonly mentions: readonly AgentTeamMemberId[]
    readonly message: AgentTeamMessage
    readonly task?: AgentTeamTask
    readonly thread: AgentTeamThread
    readonly inbox: AgentTeamInboxDelta
    /** Calls the body aimed at departed Members, with the live receivers. */
    readonly redirectedMentions?: readonly AgentTeamMentionRedirect[]
  }
}

/** Durable existing-Thread reply and any invitation/direct-mention facts. */
export interface AgentTeamThreadRepliedOperation extends AgentTeamOperationBase {
  readonly kind: 'team/thread-replied'
  readonly data: {
    readonly workspaceId: WorkspaceId
    readonly baseRevision: number
    readonly mentions: readonly AgentTeamMemberId[]
    readonly message: AgentTeamMessage
    readonly task?: AgentTeamTask
    readonly thread: AgentTeamThread
    readonly inbox: AgentTeamInboxDelta
    /** Calls the body aimed at departed Members, with the live receivers. */
    readonly redirectedMentions?: readonly AgentTeamMentionRedirect[]
  }
}

/** Durable Human promotion of a taskless Thread into a real Task, announced by a structured Task activity. */
export interface AgentTeamThreadPromotedOperation extends AgentTeamOperationBase {
  readonly kind: 'team/thread-promoted'
  readonly data: {
    readonly workspaceId: WorkspaceId
    readonly baseRevision: number
    readonly activity: AgentTeamTaskActivity
    readonly task: AgentTeamTask
    readonly thread: AgentTeamThread
    readonly inbox: AgentTeamInboxDelta
  }
}

export interface AgentTeamClaimOperationData {
  readonly workspaceId: WorkspaceId
  readonly baseRevision: number
  readonly activity: AgentTeamClaimActivity
  readonly claim: AgentTeamClaim
  readonly task: AgentTeamTask
  readonly thread: AgentTeamThread
  readonly inbox: AgentTeamInboxDelta
}

export interface AgentTeamClaimCreatedOperation extends AgentTeamOperationBase {
  readonly kind: 'team/claim-created'
  readonly data: AgentTeamClaimOperationData
}

export interface AgentTeamClaimDoneOperation extends AgentTeamOperationBase {
  readonly kind: 'team/claim-done'
  readonly data: AgentTeamClaimOperationData
}

export interface AgentTeamClaimReleasedOperation extends AgentTeamOperationBase {
  readonly kind: 'team/claim-released'
  readonly data: AgentTeamClaimOperationData
}

export type AgentTeamClaimChangedOperation =
  | AgentTeamClaimCreatedOperation
  | AgentTeamClaimDoneOperation
  | AgentTeamClaimReleasedOperation

/**
 * Durable assignment of one or more open Tasks to one Member's private task
 * queue. The actor is the Human or a Leader Member; the entries are stamped
 * here and the apply side splices them at `atIndex` (absent appends). Queue
 * order is the execution order, so this one operation is how the assigned
 * Member's next work is decided.
 */
export interface AgentTeamQueueAssignedOperation extends AgentTeamOperationBase {
  readonly kind: 'team/queue-assigned'
  readonly data: {
    readonly workspaceId: WorkspaceId
    readonly memberId: AgentTeamMemberId
    /** The full stamped entries this operation placed, in placement order. */
    readonly entries: readonly AgentTeamQueueEntry[]
    /** Insert position inside the Member's queue; absent (or past-the-end) appends. */
    readonly atIndex?: number
  }
}

/**
 * Durable in-place amendment of one Member's private task queue: remove one
 * pending entry, retune one entry's note, or reorder the whole queue. Only
 * pending entries (Tasks still unclaimed) may be removed or reordered —
 * started work leaves the queue through its own Task lifecycle instead.
 */
export interface AgentTeamQueueAmendedOperation extends AgentTeamOperationBase {
  readonly kind: 'team/queue-amended'
  readonly data: {
    readonly workspaceId: WorkspaceId
    readonly memberId: AgentTeamMemberId
    readonly action: 'remove' | 'modify' | 'reorder'
    /** The entry removed or retuned (remove/modify). */
    readonly entryRef?: AgentTeamQueueEntryRef
    /** The replacement note (modify); absent clears the note. */
    readonly note?: string | undefined
    /** The queue's full new order (reorder) — a permutation of the current entry refs. */
    readonly order?: readonly AgentTeamQueueEntryRef[]
  }
}

/**
 * Durable atomic reassignment of one pending queue entry from one Member's
 * queue to another's — Human reassignment or a Leader moving work between
 * Agents. One operation owns the move, so no replay order ever shows the
 * entry in both queues or neither.
 */
export interface AgentTeamQueueReassignedOperation extends AgentTeamOperationBase {
  readonly kind: 'team/queue-reassigned'
  readonly data: {
    readonly workspaceId: WorkspaceId
    /** The entry as it moved — identity, note, and original assignment provenance survive. */
    readonly entry: AgentTeamQueueEntry
    readonly fromMemberId: AgentTeamMemberId
    readonly toMemberId: AgentTeamMemberId
  }
}

/** Durable Human Task-resolution change. */
export interface AgentTeamTaskChangedOperation extends AgentTeamOperationBase {
  readonly kind: 'team/task-changed'
  readonly data: {
    readonly workspaceId: WorkspaceId
    readonly baseRevision: number
    readonly activity: AgentTeamTaskActivity
    readonly task: AgentTeamTask
    readonly thread: AgentTeamThread
    readonly claims: readonly AgentTeamClaim[]
    readonly inbox: AgentTeamInboxDelta
  }
}

/** Durable personal Attention follow or unfollow; it does not revise the Thread. */
export interface AgentTeamThreadAttentionChangedOperation extends AgentTeamOperationBase {
  readonly kind: 'team/thread-attention-changed'
  readonly data: {
    readonly workspaceId: WorkspaceId
    readonly action: 'follow' | 'unfollow'
    readonly memberId: AgentTeamMemberId
    readonly task?: AgentTeamTask
    readonly thread: AgentTeamThread
    readonly inbox: AgentTeamInboxDelta
  }
}

/**
 * Durable content of one Thread read: the watermark it advanced to and the
 * Inbox delta it consumed. Everything else the read answered with — the Thread,
 * its facts, the anchor, the reader's Attention, the unread count it left — is
 * derived from the projection at read time and re-derived on every replay.
 */
export interface AgentTeamThreadReadReceipt {
  readonly workspaceId: WorkspaceId
  readonly memberId: AgentTeamMemberId
  readonly threadRef: AgentTeamThreadRef
  readonly taskRef?: AgentTeamTaskRef | undefined
  readonly readThroughSequence: number
  readonly inbox: AgentTeamInboxDelta
}

/**
 * The pre-receipt form: the whole Thread picture the read answered with, frozen
 * into the record. Ledgers written before the receipt form still hold these and
 * keep loading unchanged — normalized and validated in place, never rewritten.
 *
 * The picture is no longer read back to answer anything: a repeated read reports
 * the original receipt with a picture derived from the current projection, so
 * these fields keep old records validating rather than serving responses.
 */
export interface AgentTeamThreadReadSnapshot {
  readonly workspaceId: WorkspaceId
  readonly memberId: AgentTeamMemberId
  /** The Task this legacy read targeted. */
  readonly task?: AgentTeamTask | undefined
  readonly thread: AgentTeamThread
  readonly claims: readonly AgentTeamClaim[]
  readonly anchor: AgentTeamStoredMessage
  /** Structured Member refs of the anchor Message, from its originating send operation. */
  readonly anchorMentions: readonly AgentTeamMemberId[]
  readonly facts: readonly AgentTeamStoredThreadReadFact[]
  readonly readThroughSequence: number
  /** Number of unread facts left after this bounded read. */
  readonly remainingUnreadCount: number
  /** The reader's post-read Attention snapshot, when the reader follows. */
  readonly attention?: AgentTeamThreadAttention | undefined
  readonly inbox: AgentTeamInboxDelta
}

/** Both durable Thread-read forms: the receipt every new read writes, and the legacy snapshot. */
export type AgentTeamThreadReadData = AgentTeamThreadReadReceipt | AgentTeamThreadReadSnapshot

/** Durable one-batch read and direct-marker consumption. It does not revise the Thread. */
export interface AgentTeamThreadReadOperation extends AgentTeamOperationBase {
  readonly kind: 'team/thread-read'
  readonly data: AgentTeamThreadReadData
}

/** Durable irreversible Member removal and global inbox cleanup. */
export interface AgentTeamMemberRemovedOperation extends AgentTeamOperationBase {
  readonly kind: 'team/member-removed'
  readonly data: {
    readonly member: AgentTeamAgentMember
    /** Claims released because this Member became inactive. */
    readonly claims: readonly AgentTeamClaim[]
    /** Public release summaries for the affected Threads. */
    readonly activities: readonly AgentTeamClaimsReleasedActivity[]
    readonly tasks: readonly AgentTeamTask[]
    readonly threads: readonly AgentTeamThread[]
    readonly inbox: AgentTeamInboxDelta
  }
}

/**
 * Durable audit record of one Member-to-Member direct message. A DM is pure
 * delivery: it creates no Channel/Thread/revision, no Inbox attention, and no
 * markers. The ledger records it for audit, idempotent retries, and post-
 * compaction traceability; the wake itself is a transient runtime effect.
 */
export interface AgentTeamDmSentOperation extends AgentTeamOperationBase {
  readonly kind: 'team/dm-sent'
  readonly data: {
    readonly workspaceId: WorkspaceId
    readonly senderMemberId: AgentTeamMemberId
    readonly recipientMemberId: AgentTeamMemberId
    readonly body: string
  }
}

/**
 * Durable Human edit of one Human-sent Message's body. The Message keeps its
 * identity, sequence, attachments, and original instant; only the body moves.
 * Members who already read the old body receive the corrected instruction
 * again through the re-delivery markers in the inbox delta, so an edit of an
 * executing instruction re-drives the work instead of silently diverging.
 */
export interface AgentTeamMessageEditedOperation extends AgentTeamOperationBase {
  readonly kind: 'team/message-edited'
  readonly data: {
    readonly workspaceId: WorkspaceId
    /** The updated Message snapshot: identical facts except the new body. */
    readonly message: AgentTeamMessage
    /** The Thread with its revision advanced to this operation's sequence. */
    readonly thread: AgentTeamThread
    /** Re-delivery delta: direct markers re-added for mentioned Members who had already read the Message. */
    readonly inbox: AgentTeamInboxDelta
  }
}

/**
 * Durable Human retraction (`retracted`) or deletion (`deleted`) of one
 * Human-sent Message. A retraction keeps the fact visible as a tombstone —
 * the body stays recorded for audit while every reader renders it recalled —
 * and a deletion removes the fact from every timeline surface, ledger audit
 * aside. Both clear every Member's unread state for the Message, so a
 * recalled instruction can never wake or re-drive work.
 */
export interface AgentTeamMessageRecalledOperation extends AgentTeamOperationBase {
  readonly kind: 'team/message-recalled'
  readonly data: {
    readonly workspaceId: WorkspaceId
    /** `retracted` keeps a tombstone fact; `deleted` removes the fact outright. */
    readonly mode: 'retracted' | 'deleted'
    /** The Message snapshot with its `recalledAt` stamped to this operation's instant. */
    readonly message: AgentTeamMessage
    /** The Thread with its revision advanced to this operation's sequence. */
    readonly thread: AgentTeamThread
    /** Cleanup delta: every direct marker still held on the Message is removed. */
    readonly inbox: AgentTeamInboxDelta
  }
}

/**
 * Durable record of one interrupted Member session pinned to a restorable
 * checkpoint. The actor is the interrupted Member itself: the Host records
 * the entry only through its running turn. The private detail (handoff prose,
 * notes, verified-vs-trusted split) stays in the Member's own Session log and
 * memory; the ledger carries only the resume pointer and the bounded
 * description that lets the Member and the Human see what is still owed.
 */
export interface AgentTeamMemberInterruptRecordedOperation extends AgentTeamOperationBase {
  readonly kind: 'team/member-interrupt-recorded'
  readonly data: {
    readonly workspaceId: WorkspaceId
    /** The full recorded entry, sequence- and instant-stamped by this operation. */
    readonly interrupt: AgentTeamMemberInterrupt
  }
}

/**
 * Durable close of one pending interrupt: `resumed` when a checkpoint-return
 * rollover citing its exact ref committed (the Host records this itself in
 * the transition), `released` when the Member or the Human closed it without
 * returning. The pending stack forgets the entry; the record stays for replay.
 */
export interface AgentTeamMemberInterruptResolvedOperation extends AgentTeamOperationBase {
  readonly kind: 'team/member-interrupt-resolved'
  readonly data: {
    readonly workspaceId: WorkspaceId
    readonly interruptRef: AgentTeamInterruptRef
    readonly memberId: AgentTeamMemberId
    readonly resolution: AgentTeamInterruptResolution
    /** Bounded one-line reason shown with the audit trail; absent on Host-recorded resumes. */
    readonly reason?: string
  }
}

/**
 * Durable start (or retune) of one leader's standing watch over a Member.
 * The watch is leader-authored coordination state, so the actor must be the
 * Workspace's leader; the Host's later observations are ordinary Messages.
 */
export interface AgentTeamMemberWatchStartedOperation extends AgentTeamOperationBase {
  readonly kind: 'team/member-watch-started'
  readonly data: {
    readonly workspaceId: WorkspaceId
    /** The full watch entry, sequence- and instant-stamped by this operation. */
    readonly watch: AgentTeamMemberWatch
  }
}

/** Durable end of one standing watch; the record stays for replay. */
export interface AgentTeamMemberWatchStoppedOperation extends AgentTeamOperationBase {
  readonly kind: 'team/member-watch-stopped'
  readonly data: {
    readonly workspaceId: WorkspaceId
    readonly watchRef: AgentTeamMemberWatchRef
    readonly leaderMemberId: AgentTeamMemberId
    readonly memberId: AgentTeamMemberId
    /** Bounded one-line reason shown with the audit trail. */
    readonly reason?: string
  }
}

/** Durable creation or description update of one Member-global Topic subscription. */
export interface AgentTeamTopicSubscribedOperation extends AgentTeamOperationBase {
  readonly kind: 'team/topic-subscribed'
  readonly data: {
    readonly memberId: AgentTeamMemberId
    readonly topic: AgentTeamTopicName
    readonly description: string
  }
}

/** Durable cancellation of one Member-global Topic subscription. */
export interface AgentTeamTopicUnsubscribedOperation extends AgentTeamOperationBase {
  readonly kind: 'team/topic-unsubscribed'
  readonly data: {
    readonly memberId: AgentTeamMemberId
    readonly topic: AgentTeamTopicName
  }
}

/** Durable Topic broadcast with its immutable recipient snapshot. */
export interface AgentTeamTopicPublishedOperation extends AgentTeamOperationBase {
  readonly kind: 'team/topic-published'
  readonly data: {
    readonly sourceWorkspaceId: WorkspaceId
    readonly publisherMemberId: AgentTeamMemberId
    readonly topic: AgentTeamTopicName
    readonly body: string
    readonly recipientMemberIds: readonly AgentTeamMemberId[]
  }
}

/** Private, monotonic Topic consumption progress for one Member. */
export interface AgentTeamTopicEventsAcknowledgedOperation extends AgentTeamOperationBase {
  readonly kind: 'team/topic-events-acknowledged'
  readonly data: {
    readonly memberId: AgentTeamMemberId
    readonly throughSequence: number
  }
}

/**
 * Human-private Thread favorite toggle. Like the Thread read it carries no
 * Inbox delta and wakes no Member; the durable mark belongs to the reader.
 */
export interface AgentTeamThreadFavoriteSetOperation extends AgentTeamOperationBase {
  readonly kind: 'team/thread-favorite-set'
  readonly data: {
    readonly workspaceId: WorkspaceId
    readonly memberId: AgentTeamMemberId
    readonly threadRef: AgentTeamThreadRef
    readonly favorite: boolean
  }
}

/** Closed union of durable Agent Team operations. */
export type AgentTeamOperation =
  | AgentTeamInitializedOperation
  | AgentTeamChannelCreatedOperation
  | AgentTeamMemberAddedOperation
  | AgentTeamMemberSuspendedOperation
  | AgentTeamMemberStopChangedOperation
  | AgentTeamMemberResumedOperation
  | AgentTeamMemberArchivedOperation
  | AgentTeamMemberSessionRestartedOperation
  | AgentTeamMemberContextClearedOperation
  | AgentTeamMemberSessionRenewedOperation
  | AgentTeamMemberSessionRolledOverOperation
  | AgentTeamChannelUpdatedOperation
  | AgentTeamMemberUpdatedOperation
  | AgentTeamMemberModelScheduledOperation
  | AgentTeamMemberCapabilityChangedOperation
  | AgentTeamMemberStatusChangedOperation
  | AgentTeamMemberFreeRequestedOperation
  | AgentTeamMemberFreeDecidedOperation
  | AgentTeamQuestionAnalyzedOperation
  | AgentTeamChannelMemberAddedOperation
  | AgentTeamChannelMemberRemovedOperation
  | AgentTeamMemberWorkspaceJoinedOperation
  | AgentTeamMemberWorkspaceLeftOperation
  | AgentTeamChannelArchivedOperation
  | AgentTeamMessageSentOperation
  | AgentTeamThreadRepliedOperation
  | AgentTeamMessageEditedOperation
  | AgentTeamMessageRecalledOperation
  | AgentTeamThreadPromotedOperation
  | AgentTeamClaimCreatedOperation
  | AgentTeamClaimDoneOperation
  | AgentTeamClaimReleasedOperation
  | AgentTeamQueueAssignedOperation
  | AgentTeamQueueAmendedOperation
  | AgentTeamQueueReassignedOperation
  | AgentTeamTaskChangedOperation
  | AgentTeamThreadAttentionChangedOperation
  | AgentTeamThreadReadOperation
  | AgentTeamMemberRemovedOperation
  | AgentTeamDmSentOperation
  | AgentTeamMemberInterruptRecordedOperation
  | AgentTeamMemberInterruptResolvedOperation
  | AgentTeamMemberWatchStartedOperation
  | AgentTeamMemberWatchStoppedOperation
  | AgentTeamTopicSubscribedOperation
  | AgentTeamTopicUnsubscribedOperation
  | AgentTeamTopicPublishedOperation
  | AgentTeamTopicEventsAcknowledgedOperation
  | AgentTeamThreadFavoriteSetOperation

