import type { ReasoningEffortId } from '@deepseek-ai/dsh-llm'
import type { Branded } from '@deepseek-ai/dsh-brand'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace'

/** Stable identifier of one Agent Team operation. */
export type AgentTeamOperationId = Branded<'AgentTeamOperationId'>

/** Caller-supplied idempotency identifier for one business operation. */
export type AgentTeamRequestId = Branded<'AgentTeamRequestId'>

/** Stable identifier of one uploaded composer attachment (cache, not archive). */
export type AgentTeamAttachmentId = Branded<'AgentTeamAttachmentId'>

/** Stable identifier of one immutable Team Topic. */
export type AgentTeamTopicName = Branded<'AgentTeamTopicName'>

/** Stable identifier of one Topic broadcast; its publishing operation id. */
export type AgentTeamTopicBroadcastId = Branded<'AgentTeamTopicBroadcastId'>

/** Last ledger sequence one Member has durably consumed from the Topic Bus. */
export type AgentTeamTopicCursor = number & Branded<'AgentTeamTopicCursor'>

/** Stable identifier of one Team member. */
export type AgentTeamMemberId = Branded<'AgentTeamMemberId'>

/** Stable identifier of one Workspace-scoped Channel. */
export type AgentTeamChannelRef = Branded<'AgentTeamChannelRef'>

/** Stable identifier of one immutable Message. */
export type AgentTeamMessageRef = Branded<'AgentTeamMessageRef'>

/** Stable identifier of one Task. */
export type AgentTeamTaskRef = Branded<'AgentTeamTaskRef'>

/** Stable identifier of one Thread. */
export type AgentTeamThreadRef = Branded<'AgentTeamThreadRef'>

/** Stable identifier of one Claim. */
export type AgentTeamClaimRef = Branded<'AgentTeamClaimRef'>

/** Stable identifier of one entry in a Member's private task queue. */
export type AgentTeamQueueEntryRef = Branded<'AgentTeamQueueEntryRef'>

/** Stable identifier of one public Thread Activity. */
export type AgentTeamActivityRef = Branded<'AgentTeamActivityRef'>

/**
 * Opaque, restorable reference to one completed-turn context checkpoint in a
 * Member's private Session lineage. Selection authority is the ref itself;
 * the human-readable name is display data only.
 */
export type AgentTeamContextCheckpointRef = Branded<'AgentTeamContextCheckpointRef'>

/** Stable identifier of one recorded interrupted session awaiting continuation. */
export type AgentTeamInterruptRef = Branded<'AgentTeamInterruptRef'>

/** Stable identifier of one leader-authored standing watch over another Member. */
export type AgentTeamMemberWatchRef = Branded<'AgentTeamMemberWatchRef'>

/**
 * Stable identifier of one deployment-wide Decision-model configuration. The
 * Host mints it (`decision-model:<uuid>`) when a configuration is created
 * without an id; a Client keeps an existing configuration's id across edits so
 * Member references survive a rename or a model-list change.
 */
export type AgentTeamDecisionModelProfileId = Branded<'AgentTeamDecisionModelProfileId'>

/**
 * One Decision-model connection configuration: a Human-given name plus the
 * ordered routes the decision calls may use. The first model answers first;
 * the rest are failover candidates tried in order when an earlier route fails
 * at the stream level. Members reference a configuration by its id through
 * the Member's `decisionModel` field, and the deployment-wide default
 * configuration backs `team_decide` when a Member names none.
 */
export interface AgentTeamDecisionModelProfile {
  readonly id: AgentTeamDecisionModelProfileId
  /** Human label, unique across configurations, 1..64 characters after trim. */
  readonly name: string
  /** Ordered routes: primary first, then up to four failover candidates. */
  readonly models: readonly AgentTeamModelSelection[]
}

/** How one interrupt left the pending stack. */
export type AgentTeamInterruptResolution = 'resumed' | 'released'

/**
 * One Member session that was stopped before its work completed and pinned
 * to a restorable context checkpoint: the durable pointer that lets the
 * Member (or its next generation after a context reset) pick the interrupted
 * work back up once whatever interrupted it is finished. The entry is
 * Member-scoped coordination bookkeeping — the semantic label and bounded
 * incomplete-state note describe what remains; the full private handoff
 * stays in the Member's own checkpoint lineage and memory, never here.
 */
export interface AgentTeamMemberInterrupt {
  readonly interruptRef: AgentTeamInterruptRef
  readonly memberId: AgentTeamMemberId
  readonly workspaceId: WorkspaceId
  /** The restorable checkpoint this work was pinned to; the resume cite. */
  readonly checkpointRef: AgentTeamContextCheckpointRef
  /** The checkpoint's owning Session at record time — lineage context, not a selection key. */
  readonly sessionId: SessionId
  /** Short semantic label naming the interrupted work. */
  readonly label: string
  /** Bounded summary of the incomplete state: where it stopped and what remains. */
  readonly incompleteState: string
  /** The Task the interrupted work served, when it served one. */
  readonly taskRef?: AgentTeamTaskRef
  /** The Thread the interrupted work belonged to, when it belonged to one. */
  readonly threadRef?: AgentTeamThreadRef
  /** Optional pointer into the Member's own private notes for the detailed state. */
  readonly notePath?: string
  /** Ledger sequence of the recording operation — the stack's durable order. */
  readonly recordedSequence: number
  readonly recordedAt: string
}

/**
 * One standing watch a Team leader holds over another Member: the durable
 * instruction that the Host keeps sampling the target's runtime state and
 * reports what it observes back to the leader. The watch itself is durable
 * leader-authored coordination state; each observation it produces is an
 * ordinary Message fact from the Team Assistant, never a second authority.
 */
export interface AgentTeamMemberWatch {
  readonly watchRef: AgentTeamMemberWatchRef
  readonly leaderMemberId: AgentTeamMemberId
  readonly memberId: AgentTeamMemberId
  readonly workspaceId: WorkspaceId
  /** Sampling cadence in minutes while the watch stays active. */
  readonly intervalMinutes: number
  /** How long one unchanged state must last before the leader hears it as a stall. */
  readonly stalledMinutes: number
  /** Ledger sequence of the starting operation — the watch's durable order. */
  readonly startedSequence: number
  readonly startedAt: string
}

/** Process-local one-use authorization for one Human invitation. */
export type AgentTeamConfirmationToken = Branded<'AgentTeamConfirmationToken'>

/** Snapshot of the Human authority authorized for an operation. */
export interface AgentTeamHumanActor {
  readonly kind: 'human'
  readonly memberId: AgentTeamMemberId
  readonly handle: string
}

/**
 * Snapshot of the fixed Team Assistant authority: the Team Host's own
 * supervision voice. The Host alone constructs it, and it may only speak —
 * deliver Message facts — never administer. The Human actor stays reserved
 * for the real user's own sends.
 */
export interface AgentTeamAssistantActor {
  readonly kind: 'assistant'
  readonly memberId: AgentTeamMemberId
  readonly handle: string
}

/** Snapshot of the exact Agent Member authorized by its live Agent binding. */
export interface AgentTeamMemberActor {
  readonly kind: 'member'
  readonly memberId: AgentTeamMemberId
  readonly handle: string
}

export type AgentTeamActor = AgentTeamHumanActor | AgentTeamAssistantActor | AgentTeamMemberActor

/** One Member's global, self-declared interest in a public Topic. */
export interface AgentTeamTopicSubscription {
  readonly memberId: AgentTeamMemberId
  readonly handle: string
  readonly topic: AgentTeamTopicName
  readonly description: string
  readonly subscribedAt: string
  readonly updatedAt: string
}

/** One immutable broadcast and the recipient snapshot frozen by its commit. */
export interface AgentTeamTopicBroadcast {
  readonly broadcastId: AgentTeamTopicBroadcastId
  readonly sequence: number
  readonly occurredAt: string
  readonly sourceWorkspaceId: WorkspaceId
  readonly publisherMemberId: AgentTeamMemberId
  readonly topic: AgentTeamTopicName
  readonly body: string
  readonly recipientMemberIds: readonly AgentTeamMemberId[]
}

/** Public Topic directory row; no private Session or Workspace content is included. */
export interface AgentTeamTopicSummary {
  readonly topic: AgentTeamTopicName
  readonly subscriptions: readonly AgentTeamTopicSubscription[]
  readonly latestBroadcast?: AgentTeamTopicBroadcast
}

/** One durable broadcast waiting in a Member's Topic delivery stream. */
export interface AgentTeamTopicEvent {
  readonly broadcast: AgentTeamTopicBroadcast
  readonly cursor: AgentTeamTopicCursor
}

/** Provider route plus provider-owned model id one Member can be pinned to. */
export interface AgentTeamModelSelection {
  readonly provider: string
  readonly model: string
  /** Adapter-owned reasoning effort, or the model's provider/default behavior when absent. */
  readonly reasoningEffort?: ReasoningEffortId
}

/**
 * The recurrence one schedule window is effective on. The window expands only
 * on the days its recurrence matches — a non-matching day carries no window at
 * all (the Member stays pinned / free to run). Absent (or `daily`) means every
 * day, so stored schedules written before recurrences existed need no
 * migration and behave exactly as they did. All dates are interpreted in the
 * fixed Team coordination zone (UTC+8). Matching arithmetic lives in
 * `src/schedule-recurrence.ts` — the single authority both schedules share.
 */
export type AgentTeamScheduleRecurrence =
  | { readonly kind: 'daily' }
  /** Monday through Friday; no holiday exceptions (pure intent). */
  | { readonly kind: 'workdays' }
  /**
   * Every N days counting from the anchor date: the anchor day itself is
   * effective, then every `intervalDays`-th day after it; days before the
   * anchor never match. The 366-day cap bounds one interval at a single
   * leap year, so the window recurs at least once a year — a longer cadence
   * is the `yearly` kind's job, not a wider interval.
   */
  | { readonly kind: 'everyDays'; readonly intervalDays: number; readonly anchorDate: string }
  /** The listed ISO weekdays (1 = Monday … 7 = Sunday); at least one. */
  | { readonly kind: 'weekly'; readonly weekdays: readonly (1 | 2 | 3 | 4 | 5 | 6 | 7)[] }
  /** The given day of every month (1..31); a month without that day stays silent. */
  | { readonly kind: 'monthly'; readonly dayOfMonth: number }
  /** The given month (1..12) and day (1..31) of every year; 02-29 exists only in leap years. */
  | { readonly kind: 'yearly'; readonly month: number; readonly day: number }

/**
 * One time window of a Member's model schedule. `start` and `end` are
 * wall-clock times (`HH:MM`) in the fixed Team coordination zone (UTC+8),
 * `start` inclusive and `end` exclusive; a window whose `end` is at or before
 * its `start` (except the forbidden equal case) wraps past midnight — anchored
 * to its start day, so a wrap window that begins on a matched day runs to the
 * next day's `end`.
 */
export interface AgentTeamModelScheduleWindow {
  /** Team-zone wall-clock start `HH:MM` (inclusive). */
  readonly start: string
  /** Team-zone wall-clock end `HH:MM` (exclusive; wraps past midnight when ≤ start). */
  readonly end: string
  /** The route this window demands while it is the covering window. */
  readonly selection: AgentTeamModelSelection
  /** The days this window is effective on; absent = every day. */
  readonly recurrence?: AgentTeamScheduleRecurrence
}

/**
 * Durable time-interval model-routing intent of one Member: when enabled,
 * the Host's model-schedule monitor keeps the Member's live route on the
 * first covering window's selection on the days that window is effective,
 * and every actual change of the effective route is applied through a
 * context reset (a fresh Session that activates on the new route). Hours no
 * window covers follow the Member's pinned model (and the Host default) as
 * before. Windows are evaluated in order — the first cover wins; overlapping
 * windows are allowed and never silently merged.
 */
export interface AgentTeamMemberModelSchedule {
  readonly enabled: boolean
  readonly windows: readonly AgentTeamModelScheduleWindow[]
}

/**
 * One stop-run window of a Member. Bounds follow the model-schedule window
 * shape: `HH:MM` wall-clock times in the fixed Team coordination zone (UTC+8),
 * `start` inclusive and `end` exclusive, wrapping past midnight when `end` is
 * at or before `start` (the equal case is forbidden) — anchored to its start
 * day, so a wrap window that begins on a matched day runs to the next day's
 * `end`.
 */
export interface AgentTeamMemberStopWindow {
  /** Team-zone wall-clock start `HH:MM` (inclusive). */
  readonly start: string
  /** Team-zone wall-clock end `HH:MM` (exclusive; wraps past midnight when ≤ start). */
  readonly end: string
  /** The days this window is effective on; absent = every day. */
  readonly recurrence?: AgentTeamScheduleRecurrence
}

/**
 * Durable stop-run intent of one Member: when enabled, the Member must not
 * run inside the windows on the days they are effective — half an hour before
 * each window the Team Assistant tells a running Member to wrap its work up
 * (handover document, progress-and-wrap-up report to the Manager before
 * finishing, stating the stop interval). If the Member has not stopped when
 * the window starts, the Host immediately cancels its turn, makes it
 * unavailable, releases its Claims, and asks the Manager to reassign unfinished
 * work. Schedule-created vacation continues after the window ends; Human-owned
 * stop episodes are never schedule-auto-continued. Hours no window covers carry
 * no stop expectation. Windows are evaluated independently — overlapping
 * windows share one stop meaning, and a resume notice fires once per window end.
 */
export interface AgentTeamMemberStopSchedule {
  readonly enabled: boolean
  readonly windows: readonly AgentTeamMemberStopWindow[]
}

/**
 * Durable capability intent of one Member, carried verbatim on the Member
 * entity through every lifecycle operation. Pure intent: names are not
 * validated against any known-tool list at commit time, so a Harness upgrade
 * that renames or removes tools can never make an old ledger unreplayable.
 * Divergence surfaces at activation as runtime-derived warnings, never as
 * persisted facts (stale persisted warnings would lie after Host restart or
 * Harness upgrades).
 */
export interface AgentTeamMemberCapabilities {
  /**
   * Deliberate interface reservation, no UI writes it today: Runtime Revision
   * manifests depend on this seam — do not remove during cleanup.
   * Absent = the Member sees all standard tools; present = the activation
   * allow-list (unknown names drop with a warning; the Host always unions
   * the five Team tools over it).
   */
  readonly tools?: { readonly allow?: readonly string[] } | undefined
  /**
   * Absent = auto-load every skill in the Member's private skills directory;
   * present = only the listed skill names.
   */
  readonly skills?: { readonly allow?: readonly string[] } | undefined
}

/**
 * Durable prompt-shaping intent of one Member, carried verbatim like
 * capabilities. Pure intent: this layer round-trips the shape through the
 * ledger only — section filtering, custom-prompt registration, and pruning
 * are prompt-profile work and must not be derived here.
 */
export interface AgentTeamMemberPromptProfile {
  /** Shared section names to drop from this Member's assembly (default: none). */
  readonly droppedSections?: readonly string[]
  /** Bounded custom role paragraph appended to the system prompt (max 8 KiB). */
  readonly customPrompt?: string
  /** Auto-prune long-unused tool-mapped sections at task start; default off. */
  readonly autoPrune?: boolean
  /**
   * Upgrade of `autoPrune`: the Host itself commits the window's zero-use
   * candidates as a durable member update at the task-start trigger, instead
   * of only notifying the Human inbox and listing them for confirmation.
   * Absent (default) is ask mode: candidates wait for Human confirmation.
   */
  readonly autoExecutePrune?: boolean
}

/**
 * The declared work state of one Member. `working` is Host-managed: it lands
 * only when a Human or designated Leader message reaches the Member, never
 * through a Member tool call. The other four are the Member's own declared
 * state through `team_set_status`.
 */
export type AgentTeamMemberWorkStatus = 'working' | 'busy' | 'idle' | 'waiting' | 'free'

/** The statuses a Member may set itself; `working` is never model-authored. */
export const AGENT_TEAM_SELF_STATUSES = ['busy', 'idle', 'waiting', 'free'] as const

/** The default declared state whenever a Member record omits the field. */
export const AGENT_TEAM_DEFAULT_WORK_STATUS: AgentTeamMemberWorkStatus = 'idle'

/** A durable vacation state that preserves the Member's live Session and context. */
export interface AgentTeamMemberStopState {
  readonly mode: 'graceful' | 'immediate'
  readonly phase: 'stopping' | 'stopped'
  readonly requestedBy: 'human' | 'schedule'
  readonly requestedAt: string
}

/** Durable identity and lifecycle intent of one team-managed Agent. */
export interface AgentTeamAgentMember {
  readonly memberId: AgentTeamMemberId
  readonly sessionId: SessionId
  /**
   * Supervision succession edge: the Member this one replaced when supervision
   * archived an unrecoverable predecessor and put a same-role generation in its
   * place. Present only on handover successors; it widens this Member's Session
   * lineage to include the predecessor's history. Members written before the
   * edge existed omit the field.
   */
  readonly predecessorMemberId?: AgentTeamMemberId | undefined
  readonly workspaceId: WorkspaceId
  readonly handle: string
  readonly description: string
  readonly presetId: string
  /** Absent inherits the Host default model selection at every activation. */
  readonly model?: AgentTeamModelSelection | undefined
  /**
   * Durable time-interval routing intent; see AgentTeamMemberModelSchedule.
   * Members written before the schedule existed omit the field.
   */
  readonly modelSchedule?: AgentTeamMemberModelSchedule | undefined
  /**
   * Durable stop-run intent; see AgentTeamMemberStopSchedule. Members written
   * before the stop schedule existed omit the field.
   */
  readonly stopSchedule?: AgentTeamMemberStopSchedule | undefined
  /**
   * Route currently applied by the model schedule — never Human-authored,
   * written only by the `team/member-model-scheduled` operation the Host
   * monitor commits. While present it outranks the pinned `model` at
   * activation; the operation clears it (absent again) when the covering
   * window ends or the schedule is disabled. Members written before the
   * schedule existed omit the field.
   */
  readonly scheduledModel?: AgentTeamModelSelection | undefined
  /**
   * Ordered backup routes the Host fails over to when this Member's live route
   * keeps failing (three consecutive rate-limit/network errors move the
   * session to the next candidate). Absent (or empty) means no failover: the
   * route keeps retrying under recovery and supervision as before. Members
   * written before the fallback existed omit the field.
   */
  readonly modelFallbacks?: readonly AgentTeamModelSelection[] | undefined
  /**
   * The route that writes this Member's context-compaction summary. Absent
   * means "follow the Member's own route" — the working model summarizes its
   * own history, which is what every Member did before this field existed.
   * Set it to spend the summary on a cheaper or stronger model without
   * touching the route the Member works on; the setting covers every
   * compaction path (Human-initiated, the Member's own /compact, and the
   * Host's forced reduction). Members written before the field existed omit
   * it.
   */
  readonly compressionModel?: AgentTeamModelSelection | undefined
  /**
   * The Decision-model configuration this Member selects — the id of one
   * deployment-wide {@link AgentTeamDecisionModelProfile}. The configuration's
   * ordered routes answer the Member's `team_decide` calls and the
   * token-length-error diagnosis consults its primary model first. Absent
   * means the Member names no configuration: `team_decide` falls back to the
   * deployment-wide default configuration (then the Member's own route), and
   * the diagnosis falls through to the compression model and then the Team
   * Manager. Members written before the field existed omit it.
   */
  readonly decisionModel?: AgentTeamDecisionModelProfileId | undefined
  /** Durable capability intent; see AgentTeamMemberCapabilities. */
  readonly capabilities?: AgentTeamMemberCapabilities | undefined
  /** Durable prompt-shaping intent; see AgentTeamMemberPromptProfile. */
  readonly prompt?: AgentTeamMemberPromptProfile | undefined
  /** Host-internal namespace; never exposed through Client projections. */
  readonly privateMemoryPath: string
  /**
   * Durable designation as the Team's leader — the Member the Host's idle
   * continuation watcher nudges when every Agent is stopped with Tasks still
   * open. Members written before the designation existed omit the field.
   */
  readonly leader?: boolean | undefined
  /**
   * Durable virtual-member marker, set only by the external-agent gateway:
   * this Member owns no Session in this Host — not at creation, not after a
   * restart, not through resume/recover/supervision — and reaches the Team
   * only by polling the gateway. Members written before the gateway existed
   * omit the field.
   */
  readonly external?: boolean | undefined
  /**
   * Task-start context policy. `fresh` renews the Member's context through
   * the serialized lifecycle queue at every claim and Human atomic-start
   * boundary; absent (and `continue`) keeps the current Session across Task
   * boundaries. Members written before the policy existed omit the field.
   */
  readonly contextStartPolicy?: 'continue' | 'fresh' | undefined
  /**
   * Per-Member context-window override in tokens (integer, floor 8192). It
   * caps — never raises — the routed model's capacity inside the pressure
   * budget derivation; absent follows the route window.
   */
  readonly contextWindow?: number | undefined
  /**
   * Per-Member compaction hint ratio in (0, 1]: the share of the routed window
   * that, once reached, advisories the Member with the injected compaction
   * hint. Overrides the deployment-wide `compactionHintRatio` (default 0.8);
   * absent follows the deployment default. Members written before the field
   * existed omit it.
   */
  readonly compactionHintRatio?: number | undefined
  /**
   * Per-Member fallback forced-compaction ratio in (0, 1]: the share of the
   * routed window that forces one proactive reduction when the Member's
   * compression engine discloses no budget. Overrides the deployment-wide
   * `forcedCompactionRatio` (default 0.95); absent follows the deployment
   * default. The primary force trigger (window − budget − headroom buffer)
   * does not read this field. Members written before the field existed omit it.
   */
  readonly forcedCompactionRatio?: number | undefined
  /**
   * The Human's or the designated Leader's capability rating for this
   * Member, 1 (weakest) to 10 (strongest), used for task assignment and
   * assistance decisions. Absent means unrated. Written by the Human edit
   * (`updateMember`), by the Leader through the `team_rate` tool, and by the
   * opt-in automatic assessment — all landing on this one durable field.
   * Members written before the rating existed omit the field.
   */
  readonly capabilityScore?: number | undefined
  /**
   * Opt-in switch for the automatic capability assessment: when set on the
   * designated Leader, the Host periodically asks the Leader to re-evaluate
   * Members whose finished work has accumulated since the last assessment.
   * Meaningless on a non-Leader and ignored there. Members written before
   * the switch existed omit the field.
   */
  readonly autoCapabilityAssessment?: boolean | undefined
  /**
   * The Member's declared work state; see AgentTeamMemberWorkStatus. Absent
   * reads as `idle` — both legacy Member records and fresh additions omit the
   * field. Written only by the `team/member-status-changed` operation: by the
   * Member's own `team_set_status` call for the four self statuses, and by the
   * Host's delivery automation for `working`.
   */
  readonly workStatus?: AgentTeamMemberWorkStatus | undefined
  /**
   * The Member's pending free request. Present only while a self-declared
   * request for `free` awaits the Human's or Leader's decision: written by
   * the `team/member-free-requested` operation (which also moves the declared
   * status to `waiting`) and cleared by `team/member-free-decided`, whatever
   * it decides. One per Member — a second request is refused until the first
   * is decided. Members written before the request existed omit the field.
   */
  readonly freeRequest?: { readonly requestedAt: string } | undefined
  /** Present while the Member is taking a vacation or winding down its current turn. */
  readonly stopState?: AgentTeamMemberStopState | undefined
  /**
   * Durable lifecycle state. `enabled`/`suspended` are the reversible working
   * pair; `archived` hides the Member from every surface while keeping its
   * Session log and private memory recoverable (no restore entry point yet,
   * mirroring archived dsh sessions); `inactive` is irreversible removal with
   * data cleanup.
   */
  readonly state: 'enabled' | 'suspended' | 'inactive' | 'archived'
}

/**
 * Runtime-derived capability divergence between a Member's persisted intent
 * and the names known at activation time (for example after a Harness
 * upgrade renamed or removed a tool). Derived state only — never persisted;
 * recomputed at every activation so warnings never go stale.
 */
export interface AgentTeamCapabilityWarning {
  /** The persisted allow-list entry that resolved to no known capability. */
  readonly name: string
  /** Digest of the names that were known when the entry was dropped. */
  readonly knownNames: readonly string[]
}

/**
 * Host projection combining durable intent with process-local availability.
 * The optional diagnostic is structured: `class` routes which action actually
 * helps (restart heals, restart is useless, transient), `detail` is the
 * human-readable reason, and a refused session carries its artifact location.
 */
export interface AgentTeamAgentMemberStatus {
  readonly member: AgentTeamAgentMember
  readonly availability: 'active' | 'suspended' | 'inactive' | 'archived' | 'unavailable'
  readonly presence: 'available' | 'working' | 'error' | 'unavailable'
  readonly diagnostic?: AgentTeamMemberDiagnostic
  /**
   * Runtime-derived, activation-scoped capability warnings (see
   * AgentTeamCapabilityWarning); empty while capabilities resolve cleanly.
   */
  readonly capabilityWarnings?: readonly AgentTeamCapabilityWarning[] | undefined
  /**
   * Derived supervision state: true while the Member is not actively running a
   * turn but still owns live child work (a Team background job, a Session-owned
   * background job, or a running subagent). It lets a Client tell "idle but
   * monitoring running children" apart from genuinely idle; it is a projection
   * only — never persisted, and the declared `workStatus` vocabulary is
   * unchanged.
   */
  readonly monitoring?: boolean | undefined
}

/** Which action actually helps an unavailable or erroring Member; the diagnostic's policy axis. */
export type AgentTeamMemberDiagnosticClass =
  | 'session-refused' // deterministic format refusal of a Session the activation needed
  | 'session-unreadable' // missing, corrupt, io, or unknown Session read failure
  | 'preset-composition' // preset mount/validation failure (often an install/runtime split)
  | 'rollover' // transient context-rollover window
  | 'runtime' // live runtime or compaction failure
  | 'activation' // unclassified activation failure

/** One Member failure's structured reason; rendered, never persisted. */
export interface AgentTeamMemberDiagnostic {
  readonly class: AgentTeamMemberDiagnosticClass
  readonly detail: string
  /** The refused artifact's location, when a format refusal reported one. */
  readonly location?: { readonly kind: string; readonly path: string }
  /** The Session the failure is about, when it is about one. */
  readonly sessionId?: SessionId
}

/** Browser-safe Member identity with Host-only paths removed. */
export type AgentTeamClientMember = Omit<AgentTeamAgentMember, 'privateMemoryPath'>

/** Browser-safe lifecycle projection. */
export interface AgentTeamClientMemberStatus extends Omit<AgentTeamAgentMemberStatus, 'member'> {
  readonly member: AgentTeamClientMember
  readonly workspaceIds: readonly WorkspaceId[]
}

/** Human roster: omit Workspace to select from the global Member catalog. */
export interface AgentTeamMembersRequest {
  readonly workspaceId?: WorkspaceId
}

/** Look up navigation facts for branded Task refs found in message bodies. */
export interface AgentTeamResolveTaskRefsRequest {
  readonly workspaceId: WorkspaceId
  readonly taskRefs: readonly AgentTeamTaskRef[]
}

/** One resolved Task; refs that do not exist in the workspace are omitted. */
export interface AgentTeamResolvedTaskRef {
  readonly taskRef: AgentTeamTaskRef
  readonly channelRef: AgentTeamChannelRef
  readonly threadRef: AgentTeamThreadRef
  readonly taskNumber: number
}

export interface AgentTeamResolveTaskRefsResult {
  readonly resolved: readonly AgentTeamResolvedTaskRef[]
}

/** Look up navigation facts for branded Thread refs found in message bodies. */
export interface AgentTeamResolveThreadRefsRequest {
  readonly workspaceId: WorkspaceId
  readonly threadRefs: readonly AgentTeamThreadRef[]
}

/** One resolved Thread; refs that do not exist in the workspace are omitted. */
export interface AgentTeamResolvedThreadRef {
  readonly threadRef: AgentTeamThreadRef
  readonly channelRef: AgentTeamChannelRef
  readonly taskRef?: AgentTeamTaskRef
  readonly taskNumber?: number
  /** Opening-line gist distinguishing one Thread chip from another: first line, trimmed, capped at 40 characters. */
  readonly title: string
}

export interface AgentTeamResolveThreadRefsResult {
  readonly resolved: readonly AgentTeamResolvedThreadRef[]
}

export interface AgentTeamOperationBase {
  readonly sequence: number
  readonly operationId: AgentTeamOperationId
  readonly requestId: AgentTeamRequestId
  readonly occurredAt: string
  readonly actor: AgentTeamActor
  readonly previousOperationId: AgentTeamOperationId | null
}

/** One Workspace-scoped collaboration Channel. */
export interface AgentTeamChannel {
  readonly channelRef: AgentTeamChannelRef
  readonly workspaceId: WorkspaceId
  readonly name: string
  readonly description: string
  readonly createdAtSequence: number
  /**
   * Durable lifecycle state. `archived` hides the Channel and its Threads from
   * every surface while keeping all facts recoverable (no restore entry point
   * yet, mirroring archived dsh sessions). Ledgers written before Channel
   * archival existed omit the field; the record schema normalizes it to
   * `active` at load time.
   */
  readonly state: 'active' | 'archived'
}

/** One durable Channel membership fact derived from the operation ledger. */
export interface AgentTeamChannelMembership {
  readonly channelRef: AgentTeamChannelRef
  readonly memberId: AgentTeamMemberId
}

/** One immutable top-level or reply Message. */
export interface AgentTeamMessageAttachment {
  readonly attachmentId: AgentTeamAttachmentId
  readonly name: string
  readonly byteSize: number
  readonly mediaType: string
}

export interface AgentTeamMessage {
  readonly messageRef: AgentTeamMessageRef
  readonly channelRef: AgentTeamChannelRef
  readonly threadRef: AgentTeamThreadRef
  /** Absent on Messages committed while the Thread had no Task; promotion does not rewrite prior Messages. */
  readonly taskRef?: AgentTeamTaskRef
  readonly sender: AgentTeamMemberId
  readonly body: string
  readonly attachments?: readonly AgentTeamMessageAttachment[] | undefined
  readonly topLevel: boolean
  readonly sequence: number
  /** Wall-clock instant of the wrapping ledger operation; pre-occurredAt ledgers normalize on replay. */
  readonly occurredAt: string
  /**
   * Wall-clock instant of the Human retraction that recalled this Message,
   * stamped by the `team/message-recalled` operation. Absent on live Messages;
   * present means the instruction is dead — the body stays for audit while
   * every reader renders a tombstone instead of the text.
   */
  readonly recalledAt?: string | undefined
}

/** Task overlay created by an atomic start or Human promotion. */
export interface AgentTeamTask {
  readonly taskRef: AgentTeamTaskRef
  readonly channelRef: AgentTeamChannelRef
  readonly threadRef: AgentTeamThreadRef
  readonly status: 'todo' | 'in_progress' | 'in_review' | 'done' | 'closed'
  readonly resolution: 'open' | 'accepted' | 'closed'
  /**
   * Parent Task when this Task was created as an Agent-split sub-task.
   * Ledgers written before sub-tasks existed omit the field; the parent lives
   * in the same Channel and is resolved at creation time only.
   */
  readonly parentTaskRef?: AgentTeamTaskRef | undefined
}

/** Current projection of one collaboration Thread. */
export interface AgentTeamThread {
  readonly threadRef: AgentTeamThreadRef
  /** Present after atomic Task creation or Human promotion; absent on taskless Threads. */
  readonly taskRef?: AgentTeamTaskRef
  /** Last public Message, Claim, or Task-resolution sequence. */
  readonly revision: number
}

/**
 * A Member's current attention period for one Thread.
 *
 * Its absence means the Member is not following. Read state is compact: all
 * follower-visible facts from `startSequence` through `readThroughSequence`
 * are acknowledged, except for sparse direct markers retained separately.
 */
export interface AgentTeamThreadAttention {
  readonly memberId: AgentTeamMemberId
  readonly threadRef: AgentTeamThreadRef
  readonly startSequence: number
  readonly readThroughSequence: number
}

/** Identity of one Member × Thread attention period. */
export interface AgentTeamThreadAttentionKey {
  readonly memberId: AgentTeamMemberId
  readonly threadRef: AgentTeamThreadRef
}

/**
 * One call a Message body aimed at a departed Member (`inactive`/`archived`),
 * recorded with the live Member that received the call instead. Durable on the
 * Message operation so retries and result derivation report the same facts.
 */
export interface AgentTeamMentionRedirect {
  /** The departed Member the body named. */
  readonly memberId: AgentTeamMemberId
  /** The departed Member's handle, as the canonical spelling the scan matched. */
  readonly handle: string
  /** The live Member the call was redirected to. */
  readonly deliveredToMemberId: AgentTeamMemberId
  /** The receiving Member's handle. */
  readonly deliveredToHandle: string
}

/** Sparse direct-priority marker for one structured Message mention. */
export interface AgentTeamDirectMarker {
  readonly memberId: AgentTeamMemberId
  readonly threadRef: AgentTeamThreadRef
  readonly messageRef: AgentTeamMessageRef
  readonly sequence: number
}

/** Sparse marker retaining a relevant Task or Claim Activity after Attention ends. */
export interface AgentTeamActivityMarker {
  readonly memberId: AgentTeamMemberId
  readonly threadRef: AgentTeamThreadRef
  readonly activityRef: AgentTeamActivityRef
  readonly sequence: number
}

/** Durable changes to private Member inbox state carried by one operation. */
export interface AgentTeamInboxDelta {
  readonly attention: {
    /** New or replacement current Attention records. */
    readonly set: readonly AgentTeamThreadAttention[]
    /** Attention periods ended by this operation. */
    readonly removed: readonly AgentTeamThreadAttentionKey[]
  }
  readonly directMarkers: {
    readonly added: readonly AgentTeamDirectMarker[]
    readonly removed: readonly AgentTeamDirectMarker[]
  }
  readonly activityMarkers: {
    readonly added: readonly AgentTeamActivityMarker[]
    readonly removed: readonly AgentTeamActivityMarker[]
  }
}

/** One Direction Claim retained as Task progress history. */
export interface AgentTeamClaim {
  readonly claimRef: AgentTeamClaimRef
  readonly taskRef: AgentTeamTaskRef
  readonly threadRef: AgentTeamThreadRef
  readonly owner: AgentTeamMemberId
  readonly direction: string
  readonly normalizedDirection: string
  readonly state: 'active' | 'done' | 'released'
}

/**
 * One entry in a Member's private task queue: the durable, ordered assignment
 * layer the Human and the Leader write and the Member walks in sequence. An
 * entry references one open Task (the sole work authority) and adds only who
 * assigned it and a bounded note — execution standing derives from the Task's
 * Claims, never from a second state machine. Array position inside the
 * Member's queue is the execution order, and only the Human and a Leader may
 * change it.
 */
export interface AgentTeamQueueEntry {
  readonly entryRef: AgentTeamQueueEntryRef
  readonly taskRef: AgentTeamTaskRef
  /** Bounded assignment note shown with the entry; absent when none was given. */
  readonly note?: string | undefined
  /** The Human or Leader Member that placed the assignment. */
  readonly addedBy: AgentTeamMemberId
  /** Wall-clock instant of the committing queue operation. */
  readonly addedAt: string
}

interface AgentTeamActivityBase {
  readonly activityRef: AgentTeamActivityRef
  readonly taskRef: AgentTeamTaskRef
  readonly threadRef: AgentTeamThreadRef
  readonly actor: AgentTeamMemberId
  readonly sequence: number
}

export interface AgentTeamClaimActivity extends AgentTeamActivityBase {
  readonly kind: 'claim' | 'done' | 'release'
  readonly claimRef: AgentTeamClaimRef
}

export interface AgentTeamTaskActivity extends AgentTeamActivityBase {
  readonly kind: 'promote' | 'accept' | 'close' | 'reopen'
  /** Claims atomically released by close; absent for other Task transitions. */
  readonly releasedClaimRefs?: readonly AgentTeamClaimRef[] | undefined
  /** Active claims the Human acceptance completed alongside the Task; absent when none were active. */
  readonly completedClaimRefs?: readonly AgentTeamClaimRef[] | undefined
  /**
   * Every done Claim at acceptance time, including pre-finished ones — the
   * durable discriminator accept markers deliver from. Always present on
   * new accepts (possibly empty); legacy records predate it and keep the
   * completed-only wake semantics.
   */
  readonly acceptedClaimRefs?: readonly AgentTeamClaimRef[] | undefined
}

/** One automatic, public release summary caused by a membership lifecycle action. */
export interface AgentTeamClaimsReleasedActivity extends AgentTeamActivityBase {
  readonly kind: 'claims_released'
  readonly claimRefs: readonly AgentTeamClaimRef[]
}

/** One ordered public Thread Activity. */
export type AgentTeamActivity = AgentTeamClaimActivity | AgentTeamTaskActivity | AgentTeamClaimsReleasedActivity

/** One public, revisioned fact in a Thread timeline. */
export type AgentTeamThreadFact =
  | {
    readonly kind: 'message'
    readonly sequence: number
    readonly message: AgentTeamMessage
    /** Structured Member refs from the originating send operation; empty when the Message mentions nobody. */
    readonly mentions: readonly AgentTeamMemberId[]
    /** Wall-clock instant of the committing ledger operation; message facts read through to their Message. */
    readonly occurredAt: string
  }
  | { readonly kind: 'activity'; readonly sequence: number; readonly activity: AgentTeamActivity
    /** Wall-clock instant of the committing ledger operation; activities have no instant of their own. */
    readonly occurredAt: string }

/** One fact returned by a durable Thread read. */
export interface AgentTeamThreadReadFact {
  readonly fact: AgentTeamThreadFact
  /** This fact was part of the unread batch advanced by this read. */
  readonly unread: boolean
  /** This fact carries one of the recipient's structured direct mentions. */
  readonly direct: boolean
}

/** Stored form of a Message inside durable operations; pre-occurredAt ledgers omit it and normalize on load. */
export type AgentTeamStoredMessage = Omit<AgentTeamMessage, 'occurredAt'> & { readonly occurredAt?: string | undefined }

/** Stored form of one Thread timeline fact; mirrors AgentTeamThreadFact with stored messages. */
export type AgentTeamStoredThreadFact =
  | { readonly kind: 'message'; readonly sequence: number; readonly message: AgentTeamStoredMessage;
    readonly mentions: readonly AgentTeamMemberId[]
    /** Ledger-operation instant; pre-envelope ledgers omit it and normalize on load. */
    readonly occurredAt?: string | undefined }
  | { readonly kind: 'activity'; readonly sequence: number; readonly activity: AgentTeamActivity
    /** Ledger-operation instant; pre-envelope ledgers omit it and normalize on load. */
    readonly occurredAt?: string | undefined }

/** Stored form of one durable Thread read fact. */
export interface AgentTeamStoredThreadReadFact {
  readonly fact: AgentTeamStoredThreadFact
  readonly unread: boolean
  readonly direct: boolean
}

