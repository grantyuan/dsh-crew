import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {
  AgentTeamAddMemberRequest,
  AgentTeamArchiveChannelRequest,
  AgentTeamArchiveChannelResult,
  AgentTeamArchiveMemberRequest,
  AgentTeamArchiveMemberResult,
  AgentTeamChangeMemberStopStateRequest,
  AgentTeamChangeMemberStopStateResult,
  AgentTeamChannelRef,
  AgentTeamClientMemberStatus,
  AgentTeamClearMemberContextRequest,
  AgentTeamClearMemberContextResult,
  AgentTeamCompactMemberContextRequest,
  AgentTeamCompactMemberContextResult,
  AgentTeamCurateMemberPromptRequest,
  AgentTeamCurateMemberPromptResult,
  AgentTeamCreateChannelRequest,
  AgentTeamCreateChannelResult,
  AgentTeamDiagnoseMemberRequest,
  AgentTeamDiagnoseMemberResult,
  AgentTeamInbox,
  AgentTeamInboxRequest,
  AgentTeamJoinWorkspaceRequest,
  AgentTeamJoinWorkspaceResult,
  AgentTeamLeaveWorkspaceRequest,
  AgentTeamLeaveWorkspaceResult,
  AgentTeamJoinChannelRequest,
  AgentTeamJoinChannelResult,
  AgentTeamMessageCenter,
  AgentTeamMessageCenterRequest,
  AgentTeamGetAttachmentRequest,
  AgentTeamGetAttachmentResult,
  AgentTeamPutAttachmentRequest,
  AgentTeamPutAttachmentResult,
  AgentTeamMemberInterrupts,
  AgentTeamMemberInterruptsRequest,
  AgentTeamMemberFreeDecideRequest,
  AgentTeamDecideMemberFreeResult,
  AgentTeamMemberResult,
  AgentTeamMemberPromptView,
  AgentTeamMemberPromptViewRequest,
  AgentTeamMemberSessionsRequest,
  AgentTeamMemberSessionSummary,
  AgentTeamMemberSessionTranscript,
  AgentTeamMemberSessionTranscriptRequest,
  AgentTeamExternalContextRequest,
  AgentTeamExternalContextResult,
  AgentTeamAddMemberResult,
  AgentTeamRecoverMemberRequest,
  AgentTeamRecoverMemberResult,
  AgentTeamMembersRequest,
  AgentTeamRemoveChannelMemberRequest,
  AgentTeamRemoveChannelMemberResult,
  AgentTeamResolveMemberInterruptRequest,
  AgentTeamResolveMemberInterruptResult,
  AgentTeamEditMessageRequest,
  AgentTeamEditMessageResult,
  AgentTeamRecallMessageRequest,
  AgentTeamRecallMessageResult,
  AgentTeamReplyRequest,
  AgentTeamResolveTaskRefsRequest,
  AgentTeamResolveTaskRefsResult,
  AgentTeamResolveThreadRefsRequest,
  AgentTeamResolveThreadRefsResult,
  AgentTeamReplyResult,
  AgentTeamConfirmationRequired,
  AgentTeamSummarizeThreadRequest,
  AgentTeamSummarizeThreadResult,
  AgentTeamStartThreadRetroRequest,
  AgentTeamStartThreadRetroResult,
  AgentTeamThreadHistory,
  AgentTeamThreadHistoryRequest,
  AgentTeamThreadObservations,
  AgentTeamThreadObservationsRequest,
  AgentTeamThreadFavoriteSetRequest,
  AgentTeamThreadFavoriteSetResult,
  AgentTeamThreadFavorites,
  AgentTeamThreadFavoritesRequest,
  AgentTeamThreadReadRequest,
  AgentTeamThreadReadResult,
  AgentTeamTopicBroadcastsRequest,
  AgentTeamTopicBroadcastsResult,
  AgentTeamTopicListRequest,
  AgentTeamTopicListResult,
  AgentTeamTopicRevokeSubscriptionRequest,
  AgentTeamTopicUnsubscribeResult,
  AgentTeamPromoteThreadRequest,
  AgentTeamPromoteThreadResult,
  AgentTeamTaskRequest,
  AgentTeamTaskResult,
  AgentTeamTasks,
  AgentTeamTasksBatchRequest,
  AgentTeamTasksBatchResult,
  AgentTeamTasksRequest,
  AgentTeamMemberTasks,
  AgentTeamMemberTasksRequest,
  AgentTeamQueueAssignRequest,
  AgentTeamQueueAmendRequest,
  AgentTeamQueueReassignRequest,
  AgentTeamQueueResult,
  AgentTeamQueueReassignResult,
  AgentTeamSendMessageRequest,
  AgentTeamSendMessageResult,
  AgentTeamUpdateChannelRequest,
  AgentTeamUpdateChannelResult,
  AgentTeamUpdateMemberRequest,
  AgentTeamView,
  AgentTeamViewRequest,
} from '@grantyuan/dsh-crew/types'
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import type { TeamNavigationActions, TeamNavigationSnapshot } from './navigation.ts'
import type { TeamChangeListener, TeamChangeScope } from './team-changes.ts'
import type { TeamDraftStore } from './drafts.ts'
import type { TeamHumanIdentitySource } from './human-identity.ts'

export interface TeamNavigationSource {
  getSnapshot: () => TeamNavigationSnapshot
  subscribe: (listener: () => void) => () => void
}

/** Subscribe to one projection scope's invalidation stream; disposal aborts the shared poll. */
export type SubscribeTeamChanges = (scope: TeamChangeScope, listener: TeamChangeListener) => () => void

/** One adapter-owned selectable reasoning effort of one model route. */
export interface TeamModelEffortOption {
  readonly id: string
  readonly name: string
}

/** One selectable model row inside one provider group of the Host catalog. */
export interface TeamModelOption {
  readonly id: string
  readonly name: string
  /** Selectable reasoning levels when the adapter exposes them. */
  readonly reasoning?: {
    readonly efforts: readonly TeamModelEffortOption[]
  }
}

/** Provider-grouped slice of the Host model catalog the editors render. */
export interface TeamModelProviderGroup {
  readonly id: string
  readonly name: string
  readonly models: readonly TeamModelOption[]
}

/** Host-scoped catalog load result; per-provider listing failures ride `failures`. */
export interface TeamModelCatalog {
  readonly groups: readonly TeamModelProviderGroup[]
  readonly failures: readonly { readonly id: string; readonly name: string; readonly message: string }[]
}

export type TeamSidebarProps = PropsRuntime<'sidebar.workspaces'>
  & PropsLocale<'team'>
  & TeamNavigationActions
  & {
    navigation: TeamNavigationSource
    loadMembers: (request: AgentTeamMembersRequest) => Promise<RemoteResult<readonly AgentTeamClientMemberStatus[]>>
    /** One Workspace's per-Member private task queues behind the Agents panel's queue dialog. */
    loadMemberTasks: (request: AgentTeamMemberTasksRequest) => Promise<RemoteResult<AgentTeamMemberTasks>>
    /** One Workspace's whole Task list behind the queue dialog's append picker. */
    loadTasks: (request: AgentTeamTasksRequest) => Promise<RemoteResult<AgentTeamTasks>>
    /** Human queue writes behind the Agents panel's queue dialog; refusals ride the error message. */
    queueAssign: (request: AgentTeamQueueAssignRequest) => Promise<RemoteResult<AgentTeamQueueResult>>
    queueAmend: (request: AgentTeamQueueAmendRequest) => Promise<RemoteResult<AgentTeamQueueResult>>
    queueReassign: (request: AgentTeamQueueReassignRequest) => Promise<RemoteResult<AgentTeamQueueReassignResult>>
    /**
     * Human decision on one Member's pending free request behind the Agents
     * panel's row menu; the human actor is injected Host-side and the row
     * refreshes from the commit wake, never from the click.
     */
    memberFreeDecide: (request: AgentTeamMemberFreeDecideRequest) => Promise<RemoteResult<AgentTeamDecideMemberFreeResult>>
    /**
     * Human-sent Message into one Channel — the Agents panel's consultation
     * lane (rare; queue writes go through the queue remotes above).
     */
    sendMessage: (request: AgentTeamSendMessageRequest) => Promise<RemoteResult<AgentTeamSendMessageResult>>
    subscribeChanges: SubscribeTeamChanges
    addMember: (request: AgentTeamAddMemberRequest) => Promise<RemoteResult<AgentTeamAddMemberResult>>
    loadChannels: (request: AgentTeamViewRequest) => Promise<RemoteResult<AgentTeamView>>
    createChannel: (request: AgentTeamCreateChannelRequest) => Promise<RemoteResult<AgentTeamCreateChannelResult>>
    updateChannel: (request: AgentTeamUpdateChannelRequest) => Promise<RemoteResult<AgentTeamUpdateChannelResult>>
    archiveChannel: (request: AgentTeamArchiveChannelRequest) => Promise<RemoteResult<AgentTeamArchiveChannelResult>>
    updateMember: (request: AgentTeamUpdateMemberRequest) => Promise<RemoteResult<AgentTeamMemberResult>>
    /** Fresh Host read behind the Prompt dialog: the stored profile plus the echo inputs its durable edit re-commits. */
    loadPromptView: (request: AgentTeamMemberPromptViewRequest) => Promise<RemoteResult<AgentTeamMemberPromptView>>
    changeMemberStopState: (request: AgentTeamChangeMemberStopStateRequest) => Promise<RemoteResult<AgentTeamChangeMemberStopStateResult>>
    recoverMember: (request: AgentTeamRecoverMemberRequest) => Promise<RemoteResult<AgentTeamRecoverMemberResult>>
    /**
     * Host clear-context remote: the visible "reset" row action renews the
     * Member's Session — identity, memory, and binding survive, the previous
     * log stays archived on disk, and the next turn starts with no history.
     */
    clearMemberContext: (request: AgentTeamClearMemberContextRequest) => Promise<RemoteResult<AgentTeamClearMemberContextResult>>
    /**
     * Host doctor dispatch: create or reuse the durable `doctor` Member, start
     * it on a fresh Session, and hand it the failed Member's transcript as
     * research material. The doctor reports its analysis to the Human.
     */
    diagnoseMember: (request: AgentTeamDiagnoseMemberRequest) => Promise<RemoteResult<AgentTeamDiagnoseMemberResult>>
    /**
     * Schedule an in-place compaction of the Member's live Session, optionally
     * naming the LLM that writes the summary. The Host acknowledges the
     * schedule; the compaction itself runs behind the Member's current
     * activity and never blocks later conversation.
     */
    compactMemberContext: (request: AgentTeamCompactMemberContextRequest) => Promise<RemoteResult<AgentTeamCompactMemberContextResult>>
    /**
     * One Member's pending interrupt stack, newest first, each entry carrying
     * the live lineage verdict the Host walks for it.
     */
    loadMemberInterrupts: (request: AgentTeamMemberInterruptsRequest) => Promise<RemoteResult<AgentTeamMemberInterrupts>>
    /** Human release of one pending interrupt; `resumed` stays the Host's own close. */
    releaseMemberInterrupt: (request: AgentTeamResolveMemberInterruptRequest) => Promise<RemoteResult<AgentTeamResolveMemberInterruptResult>>
    /**
     * One bounded propose-only LLM curation pass behind the Prompt dialog: the
     * Host assembles the Member's live section input and runs a single
     * completion with the Member's effective model. The proposal only ever
     * backfills the dialog's form — nothing persists until the Human saves
     * through the normal update path. The signal cancels an in-flight pass.
     */
    curateMemberPrompt: (request: AgentTeamCurateMemberPromptRequest, signal?: AbortSignal) => Promise<RemoteResult<AgentTeamCurateMemberPromptResult>>
    archiveMember: (request: AgentTeamArchiveMemberRequest) => Promise<RemoteResult<AgentTeamArchiveMemberResult>>
    joinWorkspace: (request: AgentTeamJoinWorkspaceRequest) => Promise<RemoteResult<AgentTeamJoinWorkspaceResult>>
    leaveWorkspace: (request: AgentTeamLeaveWorkspaceRequest) => Promise<RemoteResult<AgentTeamLeaveWorkspaceResult>>
    joinChannel: (request: AgentTeamJoinChannelRequest) => Promise<RemoteResult<AgentTeamJoinChannelResult>>
    removeChannelMember: (request: AgentTeamRemoveChannelMemberRequest) => Promise<RemoteResult<AgentTeamRemoveChannelMemberResult>>
    /** Session-independent Host model catalog (`llm.models`); needs no live Member. */
    loadModels: () => Promise<RemoteResult<TeamModelCatalog>>
    /** Embed the Member's Session conversation in the Team conversation seat. */
    openMemberSession: (sessionId: AgentTeamClientMemberStatus['member']['sessionId']) => void
    selectedChannelRef?: AgentTeamChannelRef
  }

/**
 * The data and callback payload every Team page body reads, carried by the
 * dock's `rightbar` seat. The pages are seat-agnostic: the dock hosts them as
 * tab bodies, so the payload is the dock seat's own share and the dock's props
 * add only the layout store and the presentation report on top.
 */
export type TeamPagePayload = PropsRuntime<'rightbar'> & PropsLocale<'team'> & TeamNavigationActions & {
  navigation: TeamNavigationSource
  /** Keyed composer draft cache; one store per Client context. */
  drafts: TeamDraftStore
  /** The Human's own identity: the display name and avatar every seat that names or draws them reads. */
  humanIdentity: TeamHumanIdentitySource
  loadChannels: (request: AgentTeamViewRequest) => Promise<RemoteResult<AgentTeamView>>
  readThread: (request: AgentTeamThreadReadRequest) => Promise<RemoteResult<AgentTeamThreadReadResult>>
  loadThreadHistory: (request: AgentTeamThreadHistoryRequest) => Promise<RemoteResult<AgentTeamThreadHistory>>
  subscribeChanges: SubscribeTeamChanges
  putAttachment: (request: AgentTeamPutAttachmentRequest) => Promise<RemoteResult<AgentTeamPutAttachmentResult>>
  getAttachment: (request: AgentTeamGetAttachmentRequest) => Promise<RemoteResult<AgentTeamGetAttachmentResult>>
  sendMessage: (request: AgentTeamSendMessageRequest) => Promise<RemoteResult<AgentTeamSendMessageResult>>
  joinChannel: (request: AgentTeamJoinChannelRequest) => Promise<RemoteResult<AgentTeamJoinChannelResult>>
  removeChannelMember: (request: AgentTeamRemoveChannelMemberRequest) => Promise<RemoteResult<AgentTeamRemoveChannelMemberResult>>
  reply: (request: AgentTeamReplyRequest) => Promise<RemoteResult<AgentTeamReplyResult | AgentTeamConfirmationRequired>>
  /** Human correction of one Human-sent Message; the Host force-stops its running executors first. */
  editMessage: (request: AgentTeamEditMessageRequest) => Promise<RemoteResult<AgentTeamEditMessageResult>>
  /** Human retraction or deletion of one Human-sent Message, with the same force-stop guarantee. */
  recallMessage: (request: AgentTeamRecallMessageRequest) => Promise<RemoteResult<AgentTeamRecallMessageResult>>
  changeTask: (request: AgentTeamTaskRequest) => Promise<RemoteResult<AgentTeamTaskResult>>
  changeTasks: (request: AgentTeamTasksBatchRequest) => Promise<RemoteResult<AgentTeamTasksBatchResult>>
  promoteThread: (request: AgentTeamPromoteThreadRequest) => Promise<RemoteResult<AgentTeamPromoteThreadResult>>
  resolveTaskRefs: (request: AgentTeamResolveTaskRefsRequest) => Promise<RemoteResult<AgentTeamResolveTaskRefsResult>>
  resolveThreadRefs: (request: AgentTeamResolveThreadRefsRequest) => Promise<RemoteResult<AgentTeamResolveThreadRefsResult>>
  loadMembers: (request: AgentTeamMembersRequest) => Promise<RemoteResult<readonly AgentTeamClientMemberStatus[]>>
  /** Human direct-only Inbox slice; the Channel page reads the per-Thread unread counts off it. */
  loadInbox: (request: AgentTeamInboxRequest) => Promise<RemoteResult<AgentTeamInbox>>
  /** Human Task list of one Workspace; the Tasks board issues one call per refresh for the browsed Workspace. */
  loadTasks: (request: AgentTeamTasksRequest) => Promise<RemoteResult<AgentTeamTasks>>
  /** Human-only Message Center read: discussions or addressed Messages; the page merges one call per visible Workspace. */
  loadMessageCenter: (request: AgentTeamMessageCenterRequest) => Promise<RemoteResult<AgentTeamMessageCenter>>
  /** Global public Topic directory and broadcast archive; neither is Workspace-scoped. */
  topics: (request: AgentTeamTopicListRequest) => Promise<RemoteResult<AgentTeamTopicListResult>>
  topicBroadcasts: (request: AgentTeamTopicBroadcastsRequest) => Promise<RemoteResult<AgentTeamTopicBroadcastsResult>>
  /** Human-only revocation of one Member's future Topic subscription. */
  revokeTopicSubscription: (request: AgentTeamTopicRevokeSubscriptionRequest) => Promise<RemoteResult<AgentTeamTopicUnsubscribeResult>>
  /** Human-only Thread Attention observations; the Thread composer ranks the returned followers first. */
  threadObservations: (request: AgentTeamThreadObservationsRequest) => Promise<RemoteResult<AgentTeamThreadObservations>>
  /** Human-only Thread bookmark list; the Channel page renders the 收藏 view from it. */
  threadFavorites: (request: AgentTeamThreadFavoritesRequest) => Promise<RemoteResult<AgentTeamThreadFavorites>>
  /** Human-only favorite toggle for one Thread; commits a ledger operation unless it matches current state. */
  setThreadFavorite: (request: AgentTeamThreadFavoriteSetRequest) => Promise<RemoteResult<AgentTeamThreadFavoriteSetResult>>
  /** Human one-shot plain-language Thread digest: propose-only, commits nothing. */
  summarizeThread: (request: AgentTeamSummarizeThreadRequest, signal?: AbortSignal) => Promise<RemoteResult<AgentTeamSummarizeThreadResult>>
  /** Human one-shot Thread retro (复盘): spins up an analyst Session in the Thread's Workspace; its scoped tool records the conclusion back into the Thread. */
  startThreadRetro: (request: AgentTeamStartThreadRetroRequest) => Promise<RemoteResult<AgentTeamStartThreadRetroResult>>
  /** Host model catalog for the retro model picker; session-independent, so suspended Members stay selectable too. */
  loadModels: () => Promise<RemoteResult<TeamModelCatalog>>
  /** Agent-card session jump, shared by every slot; message member chips reuse it. */
  openMemberSession: (sessionId: AgentTeamClientMemberStatus['member']['sessionId']) => void
  /** Taskboard card jump shared by every slot; message chips with a `t-…` id reuse it. Absent when the Taskboard plugin is not loaded. */
  openTaskboardCard?: (taskId: string) => void
  /**
   * Host read behind the session-history page: every Session generation the
   * Member has run, newest first, folded from the stored `parentSession`
   * lineage. An unreadable ancestor rides as a metadata-less entry and ends
   * the walk.
   */
  loadMemberSessions: (request: AgentTeamMemberSessionsRequest) => Promise<RemoteResult<readonly AgentTeamMemberSessionSummary[]>>
  /**
   * One bounded transcript page of one lineage generation: the generation's
   * own events, newest tail first, older pages reached through the returned
   * cursor. Reads are Team-owned and never activate or write the Session.
   */
  loadMemberSessionTranscript: (request: AgentTeamMemberSessionTranscriptRequest) => Promise<RemoteResult<AgentTeamMemberSessionTranscript>>
  /**
   * One external Member's latest heartbeat snapshot (activity note + the
   * bounded recent turns of its own harness conversation). Refused for any
   * non-external Member; the session-history page renders it in place of the
   * generation list for those rows.
   */
  loadExternalContext: (request: AgentTeamExternalContextRequest) => Promise<RemoteResult<AgentTeamExternalContextResult>>
}

/**
 * The sidebar tab body's props: the same seat-agnostic page payload the dock
 * hosts, minus the right column's owner geometry, met by the tab seat's own
 * standard kit — `useTabInfo` gives the occurrence its address, params, and
 * revision. The pages never read the seat: the body adapter resolves the tab's
 * refs and passes named props down, so a tab shows what its own open carried
 * even while the Human browses elsewhere.
 */
export type TeamSidebarTabBodyProps = Omit<TeamPagePayload, 'width' | 'viewportWidth' | 'canShow'>
  & PropsRuntime<'sidebar.right.pane.tab'>

/**
 * The tab chip's live title: the three reads that turn a tab's address or
 * params into the content name the chip should show (a Channel's name, a
 * Thread's opening-line gist, a Member's handle). The chip keeps the
 * registry's static title until one of these resolves.
 */
export type TeamSidebarTabTitleProps = PropsRuntime<'sidebar.right.pane.tab.title'>
  & PropsLocale<'team'>
  & {
    readonly loadChannels: (request: AgentTeamViewRequest) => Promise<RemoteResult<AgentTeamView>>
    readonly resolveThreadRefs: (request: AgentTeamResolveThreadRefsRequest) => Promise<RemoteResult<AgentTeamResolveThreadRefsResult>>
    readonly loadMembers: (request: AgentTeamMembersRequest) => Promise<RemoteResult<readonly AgentTeamClientMemberStatus[]>>
  }

/**
 * The Human's new-message banner: a frame-level overlay seat that watches the
 * same durable Inbox the Channel page's unread counts read and toasts each new
 * direct arrival. It mounts in both modes, so it needs the navigation actions
 * and the read surface, nothing more.
 */
export type TeamToastProps = PropsRuntime<'shell.overlay'> & PropsLocale<'team'> & TeamNavigationActions & {
  navigation: TeamNavigationSource
  loadInbox: (request: AgentTeamInboxRequest) => Promise<RemoteResult<AgentTeamInbox>>
  subscribeChanges: SubscribeTeamChanges
  subscribeReads: (listener: () => void) => () => void
}

export type TeamSettingsProps = PropsRuntime<'sidebar.settings'> & PropsLocale<'team'> & {
  loadMemberGroups: () => Promise<readonly TeamMemberGroup[]>
}

export interface TeamMemberGroup {
  readonly workspaceId: string
  readonly workspaceTitle: string
  readonly members: readonly AgentTeamClientMemberStatus[]
}

export type TeamFooterProps = PropsRuntime<'sidebar.footer.action'> & PropsLocale<'team'> & TeamNavigationActions & {
  navigation: TeamNavigationSource
}
