import type { Context } from '@deepseek-ai/cordis'
import AgentTeam, { AGENT_TEAM_ASSISTANT_HANDLE, AGENT_TEAM_ASSISTANT_MEMBER_ID, AGENT_TEAM_RECALLED_BODY_TOMBSTONE, AgentTeamDmDeliveryError, agentTeamWorkStatusOf, markAgentTeamPreset } from '@grantyuan/dsh-crew/host'
import { formatTeamTimestamp } from '@grantyuan/dsh-crew/time-format'
import { registerContextTools } from './context-tools.ts'
import { member, service, workspaceOf, workspaceParam, type TeamToolAgent } from './host-access.ts'
import type { WorkspaceId } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type {
  AgentTeamChannelRef,
  AgentTeamClaimRef,
  AgentTeamMemberId,
  AgentTeamMemberWatchRef,
  AgentTeamMemberWatchSnapshot,
  AgentTeamQueueEntryItem,
  AgentTeamQueueEntryRef,
  AgentTeamRequestId,
  AgentTeamSupervisionStatus,
  AgentTeamTaskRef,
  AgentTeamThreadRef,
  AgentTeamTopicBroadcast,
  AgentTeamTopicName,
  AgentTeamTopicSubscription,
} from '@grantyuan/dsh-crew/types'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { AgentTeamContextAdvice } from '@grantyuan/dsh-crew/types'

export const name = 'wowyuarm-agent-team-tools'
export const inject = ['tools']

/** One shared bound for every bounded anchor subject a render shows. */
const SUBJECT_BOUND = 80

/** Model-facing view of one structured Thread activity fact, shared by read and history. */
interface ActivityFactView {
  readonly sequence: number
  readonly kind: 'activity'
  readonly activity: string
  readonly actor: string
  readonly taskRef: string
  readonly occurredAt?: string
  readonly claimRef?: string
  readonly claimRefs?: string[]
  readonly completedClaimRefs?: string[]
  readonly acceptedClaimRefs?: string[]
  readonly releasedClaimRefs?: string[]
  readonly unread?: boolean
  readonly direct?: boolean
}

/** Model-facing view of one message fact. */
interface MessageFactView {
  readonly sequence: number
  readonly kind: 'message'
  readonly body: string
  readonly sender: string
  readonly occurredAt?: string
  readonly mentions: string[]
  readonly unread?: boolean
  readonly direct?: boolean
}

type FactView = MessageFactView | ActivityFactView

/** Model-facing view of read-time context advice; absent fields mean unmeasured. */
interface ContextAdviceView {
  readonly usageTokens?: number
  readonly taskBoundaryThreshold?: number
  readonly handoffAt?: number
  readonly hardLimit?: number
  readonly action: string
  readonly guidance: string
}

/** Model-facing view of one Claim, shared by the read collision surface and claim outcomes. */
interface ClaimView {
  readonly claimRef: string
  readonly direction: string
  readonly state: string
  readonly owner: string
}

function claimView(claim: { readonly claimRef: AgentTeamClaimRef; readonly direction: string; readonly state: string; readonly owner: string }): ClaimView {
  return { claimRef: claim.claimRef, direction: claim.direction, state: claim.state, owner: claim.owner }
}

/**
 * The text form's landing Channel: an explicit ref wins; otherwise the first
 * active Channel the Leader and the target Member have both joined — the
 * Leader can only start a Thread where it holds membership, and the Member
 * must be in the Task's Channel for the queue to accept the entry at all.
 */
async function assignmentChannelFor(host: AgentTeam, agent: TeamToolAgent, workspaceId: WorkspaceId, memberId: AgentTeamMemberId, explicit?: string): Promise<AgentTeamChannelRef> {
  if (explicit !== undefined) return explicit as AgentTeamChannelRef
  const view = host.viewForAgent(agent, { workspaceId, topLevelOnly: true, includeActivities: false, direction: 'before' })
  const joinedBy = (id: AgentTeamMemberId) => new Set(view.members.filter(membership => membership.memberId === id).map(membership => membership.channelRef))
  const mine = joinedBy(host.memberForAgent(agent)!.memberId)
  const shared = view.channels.find(channel => channel.state === 'active' && mine.has(channel.channelRef) && joinedBy(memberId).has(channel.channelRef))
  if (shared === undefined) {
    throw new Error('no shared active Channel with the target Member; pass channelRef, or have the Member join one of yours first')
  }
  return shared.channelRef
}

/** Model-facing queue entry: the projection item trimmed to what the checklist renders. */
function queueEntryView(entry: AgentTeamQueueEntryItem) {
  return {
    entryRef: entry.entryRef as string,
    taskRef: entry.task.taskRef as string,
    taskNumber: entry.task.taskNumber,
    subject: entry.task.subject,
    ...(entry.note === undefined ? {} : { note: entry.note }),
    standing: entry.standing,
    addedBy: entry.addedBy as string,
  }
}

function activityFactView(
  sequence: number,
  activity: { readonly kind: string; readonly actor: string; readonly taskRef: AgentTeamTaskRef
    readonly claimRef?: AgentTeamClaimRef | undefined; readonly claimRefs?: readonly AgentTeamClaimRef[] | undefined
    readonly completedClaimRefs?: readonly AgentTeamClaimRef[] | undefined; readonly acceptedClaimRefs?: readonly AgentTeamClaimRef[] | undefined
    readonly releasedClaimRefs?: readonly AgentTeamClaimRef[] | undefined },
  markers?: { readonly unread: boolean; readonly direct: boolean } | undefined,
  occurredAt?: string | undefined,
): ActivityFactView {
  return {
    sequence, kind: 'activity', activity: activity.kind, actor: activity.actor, taskRef: activity.taskRef,
    ...(occurredAt === undefined ? {} : { occurredAt }),
    ...(activity.claimRef === undefined ? {} : { claimRef: activity.claimRef }),
    ...(activity.claimRefs === undefined || activity.claimRefs.length === 0 ? {} : { claimRefs: [...activity.claimRefs] }),
    ...(activity.completedClaimRefs === undefined || activity.completedClaimRefs.length === 0 ? {} : { completedClaimRefs: [...activity.completedClaimRefs] }),
    ...(activity.acceptedClaimRefs === undefined || activity.acceptedClaimRefs.length === 0 ? {} : { acceptedClaimRefs: [...activity.acceptedClaimRefs] }),
    ...(activity.releasedClaimRefs === undefined || activity.releasedClaimRefs.length === 0 ? {} : { releasedClaimRefs: [...activity.releasedClaimRefs] }),
    ...(markers === undefined ? {} : { unread: markers.unread, direct: markers.direct }),
  }
}

function adviceView(advice: AgentTeamContextAdvice): ContextAdviceView {
  return {
    ...(advice.usageTokens === undefined ? {} : { usageTokens: advice.usageTokens }),
    ...(advice.taskBoundaryThreshold === undefined ? {} : { taskBoundaryThreshold: advice.taskBoundaryThreshold }),
    ...(advice.handoffAt === undefined ? {} : { handoffAt: advice.handoffAt }),
    ...(advice.hardLimit === undefined ? {} : { hardLimit: advice.hardLimit }),
    action: advice.action, guidance: advice.guidance,
  }
}

/**
 * The one deterministic bounded subject, shared by directory rows and Thread
 * orientation: whitespace collapses to one line, then one bounded cut with an
 * explicit truncation mark. Directory, read, and history orientation must
 * never disagree about what a Thread is about.
 */
function boundedSubject(body: string): string {
  const collapsed = body.replaceAll(/\s+/gu, ' ').trim()
  return collapsed.length <= SUBJECT_BOUND ? collapsed : `${collapsed.slice(0, SUBJECT_BOUND - 1)}…`
}

/** Unread/direct markers sit on the fact line itself; a fact carrying neither renders neither. */
function factMarkers(fact: FactView): string {
  if (fact.unread === undefined) return ''
  if (fact.direct === true) return ' [direct]'
  if (fact.unread === true) return ' [unread]'
  return ''
}

/** The model-facing body of one possibly-recalled Message: a recalled instruction renders as the shared tombstone, never its withdrawn text. */
function messageBodyOf(message: { readonly body: string; readonly recalledAt?: string | undefined }): string {
  return message.recalledAt === undefined ? message.body : AGENT_TEAM_RECALLED_BODY_TOMBSTONE
}

/** Render one structured activity fact as a self-describing decision-surface line. */
function activityLine(fact: ActivityFactView): string {
  const segments = [`${fact.sequence}`, fact.actor, fact.activity]
  segments.push(`Task ${fact.taskRef}`)
  if (fact.claimRef !== undefined) segments.push(`Claim ${fact.claimRef}`)
  if (fact.claimRefs !== undefined) segments.push(`claims released ${fact.claimRefs.join(', ')}`)
  if (fact.completedClaimRefs !== undefined) segments.push(`completed claims ${fact.completedClaimRefs.join(', ')}`)
  if (fact.acceptedClaimRefs !== undefined) segments.push(`accepted claims ${fact.acceptedClaimRefs.join(', ')}`)
  if (fact.releasedClaimRefs !== undefined) segments.push(`released claims ${fact.releasedClaimRefs.join(', ')}`)
  return segments.join(' ')
}

/** The one hand-off line a fully drained read or a committed public mutation may render. */
function nextWriteLine(revision: number): string {
  return `Next write — baseRevision: ${revision} (copy exactly; never derive or cite).`
}

/** Task standing inline on a Thread identity line; absent on taskless Threads. */
function taskStanding(value: { taskRef?: string; status?: string; resolution?: string; taskNumber?: number }): string {
  if (value.taskRef === undefined) return ''
  return `${value.taskRef}${value.taskNumber === undefined ? '' : ` (#${value.taskNumber})`}${value.status === undefined ? '' : `, ${value.status}${value.resolution === undefined ? '' : `/${value.resolution}`}`}`
}

function requestId(agentId: string, callId: string): AgentTeamRequestId {
  return `agent-team:tool:${agentId}:${callId}` as AgentTeamRequestId
}

/**
 * One typed-rejection renderer parameterized by the mutation noun, shared by
 * team_message and team_claim. Outcome first, action-local recovery facts,
 * then the single recovery route: read the named Thread and reconsider — a
 * rejection carries no changed facts, so it never renders a numeric revision
 * or a next-write token.
 */
function rejectionLines(
  noun: 'message' | 'Claim mutation',
  value: { readonly kind: string; readonly threadRef?: string; readonly taskRef?: string; readonly unreadCount?: number; readonly directCount?: number; readonly memberIds?: string[] },
): string[] {
  const identity = [
    value.threadRef === undefined ? '' : value.threadRef,
    value.taskRef === undefined ? '' : value.taskRef,
  ].filter(part => part !== '').join(' · ')
  if (value.kind === 'unread_required') {
    return [
      'Not committed — unread_required.',
      `${identity}${identity === '' ? '' : ' · '}${value.unreadCount ?? 0} unread, ${value.directCount ?? 0} direct`,
      `Read the pending updates with team_thread read before reconsidering this ${noun}.`,
    ]
  }
  if (value.kind === 'stale_revision') {
    return [
      'Not committed — the Thread changed after your last read (stale_revision).',
      identity,
      `Read the Thread, reconsider the new facts, then retry this ${noun} with the token that read returns.`,
    ]
  }
  return [
    'Not committed — member_not_following.',
    `${(value.memberIds ?? []).join(', ')} not following${value.threadRef === undefined ? '' : ` ${value.threadRef}`}${value.taskRef === undefined ? '' : ` (${value.taskRef})`}; no message was added.`,
    'Only a Human can invite an unfollowed Agent — retry without mentioning them, or ask the Human.',
  ]
}

const teamInbox = defineTool({
  name: 'team_inbox',
  description: 'List your bounded Team Inbox across all joined Workspaces for triage: unread Thread summaries with counts, without message bodies and without marking anything read. Read a selected Thread with team_thread read; the inbox itself authorizes no mutation. This is your own unread queue; to see work others have in flight (whether or not you have unread on it), use the active-task-threads section of team_view.',
  parameters: { limit: { type: 'number' }, workspace: { type: 'string', description: 'Optional Workspace id filter. Omit to triage all your participations together.' } },
  output: {
    schema: { type: 'object', additionalProperties: false, properties: {
      totalUnreadCount: { type: 'number', required: true }, totalDirectCount: { type: 'number', required: true },
      items: { type: 'array', required: true, items: { type: 'object', additionalProperties: false, properties: {
        workspaceId: { type: 'string', required: true }, threadRef: { type: 'string', required: true }, channelRef: { type: 'string', required: true },
        taskRef: { type: 'string' }, status: { type: 'string' }, revision: { type: 'number', required: true }, unreadCount: { type: 'number', required: true }, directCount: { type: 'number', required: true },
        taskNumber: { type: 'number' }, newestOccurredAt: { type: 'string' },
      } } },
    } },
    // Triage surface only: totals plus both counters per row (direct renders
    // even when zero), a bounded-list conclusion so truncation can never read
    // as drained, and one route to the tool that can actually acknowledge the
    // work. No subject, no body, no revision label, no write token: the inbox
    // routes to a required current read, which supplies the write basis.
    render: (_args, value) => {
      if (value.items.length === 0) {
        return [{ type: 'text', text: value.totalUnreadCount > 0
          ? `Inbox — ${value.totalUnreadCount} unread update(s) on Threads beyond this bounded list — call again with a larger limit.`
          : 'Inbox empty — no unread Team work.' }]
      }
      const shown = value.items.reduce((sum, item) => sum + item.unreadCount, 0)
      return [{ type: 'text', text: [
        `Inbox — ${value.totalUnreadCount} unread update(s) total, ${value.totalDirectCount} direct, across ${value.items.length} Thread(s) shown${value.totalUnreadCount > shown ? `; ${value.totalUnreadCount - shown} more on Threads beyond this bounded list — call again with a larger limit.` : '.'}`,
        ...value.items.map(item => `${item.workspaceId} · ${item.threadRef}${item.channelRef === undefined ? '' : ` · ${item.channelRef}`}${item.taskRef === undefined ? '' : ` · ${taskStanding(item)}`} · ${item.unreadCount} unread, ${item.directCount} direct${item.newestOccurredAt === undefined ? '' : ` · newest ${formatTeamTimestamp(item.newestOccurredAt)}`}`),
        'Read a selected Thread with team_thread read. Listing changes no read state and supplies no write token.',
      ].join('\n') }]
    },
  },
  async execute(args, exec) {
    const agent = exec.agent
    if (agent === undefined) throw new Error('team_inbox requires an Agent session')
    const host = service(agent)
    const inbox = host.inboxForAgent(agent, { ...(args.workspace === undefined ? {} : { workspaceId: workspaceOf(args, agent) }), ...(args.limit === undefined ? {} : { limit: args.limit }) })
    return {
      totalUnreadCount: inbox.totalUnreadCount, totalDirectCount: inbox.totalDirectCount,
      items: inbox.items.map(item => {
        const taskNumber = item.taskNumber
        return { workspaceId: item.workspaceId, threadRef: item.thread.threadRef, channelRef: item.channelRef,
          ...(item.task === undefined ? {} : { taskRef: item.task.taskRef, status: item.task.status }),
          revision: item.thread.revision, unreadCount: item.unreadCount, directCount: item.directCount, newestOccurredAt: item.newestOccurredAt,
          ...(taskNumber === undefined ? {} : { taskNumber }) }
      }),
    }
  },
})

const teamThread = defineTool({
  name: 'team_thread',
  description: 'Read or manage your Attention on one Thread. read acknowledges one chronological batch of unread facts and is the only read-side source of a next-write token — and only once no unread remains; your own committed public mutations hand off the token as well. A read orients on the Thread anchor and that batch, never the whole Thread: a Member re-entering one it has read before gets no background at all, so the facts between are its own to page back to. history pages older facts without changing read state; status, follow, and unfollow change or report Attention only and render no Thread timeline. Prefer threadRef; taskRef is a compatibility alias when the Thread has a Task.',
  parameters: {
    action: { type: 'string', required: true, enum: ['status', 'follow', 'unfollow', 'read', 'history'] },
    threadRef: { type: 'string', description: "Full branded Thread ref exactly as returned by Team tools, including the 'thread:' prefix. An unambiguous abbreviation of the first 6+ UUID hex characters also resolves." },
    taskRef: { type: 'string', description: "Optional Task ref alias for released clients. Prefer threadRef; if both are given they must identify the same Thread." },
    beforeSequence: { type: 'number' }, limit: { type: 'number' }, workspace: workspaceParam,
  },
  output: {
    schema: { type: 'object', additionalProperties: false, properties: {
      workspaceId: { type: 'string', required: true }, channelRef: { type: 'string', required: true },
      kind: { type: 'string', required: true }, threadRef: { type: 'string', required: true }, taskRef: { type: 'string' },
      revision: { type: 'number', required: true }, status: { type: 'string' }, resolution: { type: 'string' }, taskNumber: { type: 'number' },
      following: { type: 'boolean', required: true }, readThroughSequence: { type: 'number' }, remainingUnreadCount: { type: 'number' }, earlierFactCount: { type: 'number' }, cursor: { type: 'number' }, hasMore: { type: 'boolean' },
      anchor: { type: 'object', required: true, additionalProperties: false, properties: {
        messageRef: { type: 'string', required: true }, sender: { type: 'string', required: true }, body: { type: 'string', required: true }, sequence: { type: 'number', required: true }, occurredAt: { type: 'string' },
      } },
      claims: { type: 'array', required: true, items: { type: 'object', additionalProperties: false, properties: {
        claimRef: { type: 'string', required: true }, direction: { type: 'string', required: true }, state: { type: 'string', required: true }, owner: { type: 'string', required: true },
      } } },
      facts: { type: 'array', required: true, items: { type: 'object', additionalProperties: false, properties: {
        sequence: { type: 'number', required: true }, kind: { type: 'string', required: true }, body: { type: 'string' }, sender: { type: 'string' }, occurredAt: { type: 'string' }, mentions: { type: 'array', items: { type: 'string' } }, activity: { type: 'string' }, actor: { type: 'string' }, taskRef: { type: 'string' }, claimRef: { type: 'string' }, claimRefs: { type: 'array', items: { type: 'string' } }, completedClaimRefs: { type: 'array', items: { type: 'string' } }, acceptedClaimRefs: { type: 'array', items: { type: 'string' } }, releasedClaimRefs: { type: 'array', items: { type: 'string' } }, unread: { type: 'boolean' }, direct: { type: 'boolean' },
      } } },
      contextAdvice: { type: 'object', additionalProperties: false, properties: {
        usageTokens: { type: 'number' }, taskBoundaryThreshold: { type: 'number' }, handoffAt: { type: 'number' }, hardLimit: { type: 'number' },
        action: { type: 'string', required: true }, guidance: { type: 'string', required: true },
      } },
    } },
    // Renders are the only channel a tool result reaches the model through.
    // status/follow/unfollow answer only the Attention question. read renders
    // outcome → context → orientation → active collision surface → facts →
    // watermark/advice, and hands off the opaque next-write token only when
    // no unread remains. history renders deep orientation and never the
    // current collision surface or any write token.
    render: (args, value) => {
      const standing = taskStanding(value)
      const source = `Workspace: ${value.workspaceId} · Channel: ${value.channelRef}`
      if (value.kind === 'status') {
        return [{ type: 'text', text: `${source}\nAttention status — ${value.following ? 'following' : 'not following'} ${value.threadRef}${standing === '' ? '' : ` · ${standing}`}.` }]
      }
      if (value.kind === 'follow' || value.kind === 'unfollow') {
        return [{ type: 'text', text: `${source}\nAttention changed — ${value.following ? 'now following' : 'no longer following'} ${value.threadRef}${standing === '' ? '' : ` · ${standing}`}.` }]
      }
      if (value.kind === 'history') {
        const facts = value.facts as FactView[]
        const lines = [source, `History for ${value.threadRef}${standing === '' ? '' : ` · ${standing}`}`]
        // First page (no beforeSequence supplied) orients on the full
        // anchor; a continuation orients on the shared bounded subject. An
        // anchor already selected as a fact never repeats.
        if (!facts.some(fact => fact.sequence === value.anchor.sequence)) {
          if (args.beforeSequence === undefined) lines.push('', `Anchor ${value.anchor.sequence}${value.anchor.occurredAt === undefined ? '' : ` ${formatTeamTimestamp(value.anchor.occurredAt)}`} [${value.anchor.sender}]`, value.anchor.body)
          else lines.push(`  — ${boundedSubject(value.anchor.body)}`)
        }
        lines.push('', 'Facts')
        if (facts.length === 0) lines.push('No facts before this cursor.')
        else lines.push(...facts.map(fact => factLine(fact)))
        lines.push('', `History cursor ${value.cursor}; hasMore=${value.hasMore ? 'true' : 'false'}${value.hasMore ? ' — older facts exist; page again with beforeSequence set to the cursor.' : ' — no older facts remain.'}`)
        return [{ type: 'text', text: lines.join('\n') }]
      }
      // kind === 'read': outcome → context → orientation → collision
      // surface → facts → watermark → token (iff nothing unread remains).
      const facts = value.facts as FactView[]
      const acknowledged = facts.filter(fact => fact.unread === true).length
      const remaining = value.remainingUnreadCount ?? 0
      // A read with nothing unread writes no durable operation, so the opening
      // line claims a commit only when unread facts were actually acknowledged.
      const lines = [
        source,
        acknowledged === 0
          ? `Read — no unread updates on ${value.threadRef}; nothing remains.`
          : `Read committed — acknowledged ${acknowledged} unread update(s) on ${value.threadRef}; ${remaining} remain.`,
        `${value.threadRef}${standing === '' ? '' : ` · ${standing}`} · ${value.following ? 'following' : 'not following'}`,
      ]
      // Orientation: A the anchor is one of the returned facts (renders as
      // that fact once, no separate anchor); B any Host-supplied background
      // fact carries positive `unread === false`, so the full anchor renders
      // before the facts; C otherwise (continuation or unfollowed ad-hoc
      // read) the shared bounded subject — never the full anchor.
      const anchorInFacts = facts.some(fact => fact.sequence === value.anchor.sequence)
      const hasBackground = facts.some(fact => fact.unread === false)
      if (!anchorInFacts && hasBackground) lines.push('', `Anchor ${value.anchor.sequence}${value.anchor.occurredAt === undefined ? '' : ` ${formatTeamTimestamp(value.anchor.occurredAt)}`} [${value.anchor.sender}]`, value.anchor.body)
      if (!anchorInFacts && !hasBackground) lines.push(`  — ${boundedSubject(value.anchor.body)}`)
      const activeClaims = value.claims.filter(claim => claim.state === 'active')
      if (activeClaims.length > 0) {
        lines.push('', 'Active Claims')
        for (const claim of activeClaims) lines.push(claimLine(claim))
      }
      lines.push('', 'Facts')
      if (facts.length === 0) lines.push('No new facts to acknowledge.')
      else lines.push(...facts.map(fact => factLine(fact)))
      lines.push('', `Read through sequence ${value.readThroughSequence}; ${remaining} unread update(s) remaining${remaining > 0 ? ' — call team_thread read again.' : '.'}`)
      // What this bounded read answered with is the newest batch; the span
      // before the watermark is the orientation it did not supply. Rendering
      // the count is what lets a returning reader see the size of that span
      // instead of assuming the batch is the Thread.
      const earlier = value.earlierFactCount ?? 0
      if (earlier > 0) lines.push(`Earlier facts: ${earlier} — read older ones with team_thread.history.`)
      if (value.contextAdvice !== undefined) lines.push('', ...adviceLines(value.contextAdvice))
      if (remaining === 0) lines.push('', nextWriteLine(value.revision))
      return [{ type: 'text', text: lines.join('\n') }]
    },
  },
  async execute(args, exec) {
    const agent = exec.agent
    if (agent === undefined) throw new Error('team_thread requires an Agent session')
    const host = service(agent)
    if (args.threadRef === undefined && args.taskRef === undefined) throw new Error('team_thread requires threadRef')
    const base = { workspaceId: workspaceOf(args, agent), ...(args.threadRef === undefined ? {} : { threadRef: args.threadRef as AgentTeamThreadRef }), ...(args.taskRef === undefined ? {} : { taskRef: args.taskRef as AgentTeamTaskRef }) }
    const taskNumberOf = (task: { taskRef: AgentTeamTaskRef } | undefined): { taskNumber?: number } => {
      if (task === undefined) return {}
      const resolved = host.resolveTaskRefs({ workspaceId: base.workspaceId, taskRefs: [task.taskRef] }).resolved[0]
      return resolved === undefined ? {} : { taskNumber: resolved.taskNumber }
    }
    if (args.action === 'status') {
      if (args.beforeSequence !== undefined || args.limit !== undefined) throw new Error('status does not accept history arguments')
      const status = host.attentionStatusForAgent(agent, base)
      const snapshot = host.threadHistoryForAgent(agent, { ...base, beforeSequence: 1, limit: 1 })
      return threadResult('status', base.workspaceId, snapshot, status.attention, [], taskNumberOf(snapshot.task))
    }
    if (args.action === 'follow' || args.action === 'unfollow') {
      if (args.beforeSequence !== undefined || args.limit !== undefined) throw new Error(`${args.action} does not accept history arguments`)
      const result = await host.changeAttentionForAgent(agent, { requestId: requestId(agent.id, exec.callId), ...base, action: args.action })
      const snapshot = host.threadHistoryForAgent(agent, { ...base, beforeSequence: 1, limit: 1 })
      return threadResult(args.action, base.workspaceId, snapshot, result.attention, [], taskNumberOf(snapshot.task))
    }
    if (args.action === 'history') {
      const history = host.threadHistoryForAgent(agent, { ...base, ...(args.beforeSequence === undefined ? {} : { beforeSequence: args.beforeSequence }), ...(args.limit === undefined ? {} : { limit: args.limit }) })
      const status = host.attentionStatusForAgent(agent, base)
      return threadResult('history', base.workspaceId, history, status.attention, history.facts.map(fact => fact.kind === 'message'
          ? { sequence: fact.sequence, kind: 'message', body: messageBodyOf(fact.message), sender: fact.message.sender, mentions: [...fact.mentions], occurredAt: fact.occurredAt }
          : activityFactView(fact.sequence, fact.activity, undefined, fact.occurredAt)), { cursor: history.cursor, hasMore: history.hasMore, ...taskNumberOf(history.task) })
    }
    if (args.beforeSequence !== undefined || args.limit !== undefined) throw new Error('read does not accept history arguments')
    const read = await host.readThreadForAgent(agent, { requestId: requestId(agent.id, exec.callId), ...base })
    return threadResult('read', base.workspaceId, read, read.attention, read.facts.map(entry => entry.fact.kind === 'message'
        ? { sequence: entry.fact.sequence, kind: 'message', body: messageBodyOf(entry.fact.message), sender: entry.fact.message.sender, mentions: [...entry.fact.mentions], unread: entry.unread, direct: entry.direct, occurredAt: entry.fact.occurredAt }
        : activityFactView(entry.fact.sequence, entry.fact.activity, { unread: entry.unread, direct: entry.direct }, entry.fact.occurredAt)), { readThroughSequence: read.readThroughSequence, remainingUnreadCount: read.remainingUnreadCount, ...(read.earlierFactCount === undefined ? {} : { earlierFactCount: read.earlierFactCount }), ...(read.contextAdvice === undefined ? {} : { contextAdvice: adviceView(read.contextAdvice) }), ...taskNumberOf(read.task) })
  },
})

/** One rendered fact line; markers are inline, never a separate ellipsis line. */
function factLine(fact: FactView): string {
  const at = fact.occurredAt === undefined ? '' : ` ${formatTeamTimestamp(fact.occurredAt)}`
  return fact.kind === 'message'
    ? `${fact.sequence}${at} [${fact.sender ?? 'unknown sender'}]${factMarkers(fact)} ${fact.body}`
    : `${activityLine(fact)}${at}${factMarkers(fact)}`
}

/** One collision-surface Claim line, shared by read and history-free listing. */
function claimLine(claim: { claimRef: string; owner: string; direction: string }): string {
  return `${claim.claimRef} — ${claim.owner}: ${claim.direction}`
}

function threadResult(
  kind: 'status' | 'follow' | 'unfollow' | 'read' | 'history',
  workspaceId: string,
  snapshot: Awaited<ReturnType<AgentTeam['readThreadForAgent']>> | ReturnType<AgentTeam['threadHistoryForAgent']>,
  attention: Awaited<ReturnType<AgentTeam['readThreadForAgent']>>['attention'],
  facts: FactView[],
  extra: { cursor?: number; hasMore?: boolean; readThroughSequence?: number; remainingUnreadCount?: number; earlierFactCount?: number; contextAdvice?: ContextAdviceView; taskNumber?: number } = {},
): { workspaceId: string; channelRef: string; anchor: { messageRef: string; sender: string; body: string; sequence: number; occurredAt?: string }; threadRef: string; revision: number; kind: string; following: boolean; taskRef?: string; status?: string; resolution?: string; taskNumber?: number; readThroughSequence?: number; remainingUnreadCount?: number; earlierFactCount?: number; cursor?: number; hasMore?: boolean; claims: ClaimView[]; facts: FactView[]; contextAdvice?: ContextAdviceView } {
  return {
    workspaceId, channelRef: snapshot.anchor.channelRef,
    kind, threadRef: snapshot.thread.threadRef, revision: snapshot.thread.revision,
    ...(snapshot.task === undefined ? {} : { taskRef: snapshot.task.taskRef, status: snapshot.task.status, resolution: snapshot.task.resolution }),
    ...(extra.taskNumber === undefined ? {} : { taskNumber: extra.taskNumber }),
    following: attention !== undefined,
    ...extra,
    ...(attention === undefined || extra.readThroughSequence !== undefined ? {} : { readThroughSequence: attention.readThroughSequence }),
    anchor: { messageRef: snapshot.anchor.messageRef, sender: snapshot.anchor.sender, body: messageBodyOf(snapshot.anchor), sequence: snapshot.anchor.sequence, occurredAt: snapshot.anchor.occurredAt },
    claims: snapshot.claims.map(claimView),
    facts,
  }
}

/** Render one read-time acceptance advice; unavailable never prints a fabricated number. */
function adviceLines(advice: ContextAdviceView): string[] {
  const measured = advice.usageTokens !== undefined && advice.taskBoundaryThreshold !== undefined && advice.handoffAt !== undefined && advice.hardLimit !== undefined
  const summary = measured
    ? `${advice.usageTokens!.toLocaleString('en-US')} tokens used; Task-boundary threshold ${advice.taskBoundaryThreshold!.toLocaleString('en-US')}; normal handoff at ${advice.handoffAt!.toLocaleString('en-US')}; hard limit ${advice.hardLimit!.toLocaleString('en-US')}.`
    : 'Context usage could not be measured for this acceptance.'
  return [`Context guidance — ${summary}`, `Action: ${advice.action}. ${advice.guidance}`]
}

const teamMessage = markAgentTeamPreset(defineTool({
  name: 'team_message',
  description: 'Start a top-level Thread, reply to an existing Thread, or send a direct message (DM). Read the Thread first: a reply needs the current next-write token from a fully drained team_thread read (or your own last committed mutation), and unread work rejects before staleness is even checked — and a mention only delivers its Message and restores Attention, never the Thread\'s earlier facts, so entering a Thread whose facts have left your context means reading back through it first. start defaults to a taskless Thread; pass asTask true to create a Task in the same send, and parentTaskRef (still with asTask true) to file that Task as a sub-task of an open Task in the same Channel. A top-level start may mention related Agents directly; in replies, only a Human can invite a Member the Thread has never carried. When you dispatch to a Member configured for a fresh context per task, the Host asks the model whether your Message continues that Member\'s recent work — but only while your Workspace has a designated Team Leader: a continuation is delivered into its live Session unread, while a new task renews the Member first so your Message lands in a clean context. Without a leader only the unambiguous seams renew (the Member\'s own claim, a Human atomic start, the Member\'s next dispatch after it finished normally), and every other dispatch rides into its live Session. Mention by writing `@Handle` in body — the `@` is required, matching ignores case, and each named Member is delivered to and renders as a mention chip; `@all` reaches every Member of the Channel. Naming a Member this Thread has never carried still commits, delivers nothing to that Member, and reports them under undeliveredMentions: ask the Human to invite them, or reach them with a dm. Naming a Member that has left the team never goes silent: the call is redirected to the Team leader — or, without one, to an enabled Channel Member — and reported under redirectedMentions, so follow up with the receiver instead of the departed name. dm sends a private direct message to one enabled Agent Member in your Workspace: use it for quick clarifications and status syncs — never for task work, decisions, or anything that needs team visibility or traceability (use a Thread); if a DM exchange with the same Member exceeds about 3 exchanges, move it to a Thread, because every DM costs the recipient a full agent turn.',
  parameters: {
    action: { type: 'string', required: true, enum: ['start', 'reply', 'dm'] },
    channelRef: { type: 'string', description: "Full branded Channel ref exactly as returned by Team tools, including the 'channel:' prefix. An unambiguous abbreviation of the first 6+ UUID hex characters also resolves." },
    threadRef: { type: 'string', description: "Full branded Thread ref exactly as returned by Team tools, including the 'thread:' prefix. An unambiguous abbreviation of the first 6+ UUID hex characters also resolves." },
    taskRef: { type: 'string', description: "Optional Task ref alias for reply on a Taskful Thread. Prefer threadRef; an unambiguous abbreviation of the first 6+ UUID hex characters also resolves." },
    memberRef: { type: 'string', description: "Full branded Member ref exactly as returned by Team tools, including the 'member:' prefix. An unambiguous abbreviation of the first 6+ UUID hex characters also resolves. Required for dm; the Member must be an enabled Agent in your Workspace (the Human cannot be DMed)." },
    asTask: { type: 'boolean', description: 'When true, start creates a Task with the Thread. Default false creates a taskless Thread.' },
    parentTaskRef: { type: 'string', description: "Optional with start and asTask true: the Task this start becomes a sub-task of — same Channel as the start, parent still open. Full branded Task ref exactly as returned by Team tools, including the 'task:' prefix; an unambiguous abbreviation of the first 6+ UUID hex characters also resolves." },
    keepContext: { type: 'boolean', description: "Optional override with start and reply. By default the Host decides with one model call — only while your Workspace has a designated Team Leader: the model scores how strongly your Message continues the mentioned fresh-context Member's recent work (its last five Messages plus the Task it most recently claimed), and 60% or above delivers it into that Member's live Session unread. Below the bar the Member is renewed first. A failed judgement keeps a Member that may still hold unfinished work and renews one that finished its last task normally. With no leader, only the unambiguous seams renew and every dispatch rides into the live Session. Pass true to skip the judgement and force the keep (you know the work needs the live context), and omit it otherwise — the judgement covers one delivery, so a later unrelated dispatch renews again. Each Member's policy is on its row under Members in team_view." },
    body: { type: 'string', required: true, description: "Markdown body. Lead with the conclusion or state. Mention the Human only when they must know or decide; when a decision is owed, say plainly what needs deciding and what happens by default if nobody answers — no fixed template. Keep it the shortest useful message for the recipients; mechanical detail follows below. Cite Team refs exactly as returned, as bare text with one colon (e.g. task:0f0a…) — never a double colon, never inside backticks or quotes. Unambiguous UUID abbreviations (first 6+ hex chars) also resolve. Mention a Member by writing `@Handle` (`@` required, case-insensitive) in the prose: that is what delivers the Message to them and renders the mention chip, and `@all` reaches the whole Channel." }, baseRevision: { type: 'number', description: "The next-write token from your latest fully drained team_thread read (or your own last committed mutation) on this Thread. Copy the explicitly rendered value verbatim; never increment, derive, compare, or cite it — it is an opaque concurrency token, not a fact about the Thread." },
    attachments: { type: 'array', items: { type: 'string' }, description: 'Absolute file paths to share, e.g. screenshots or generated artifacts; images render as thumbnails for recipients. The Host validates each path and copies the file into the attachment cache, and members also receive one cached path per attachment; if any path fails validation the whole send is rejected.' },
    workspace: workspaceParam,
  },
  output: {
    schema: { type: 'object', additionalProperties: false, properties: {
      kind: { type: 'string', required: true }, action: { type: 'string' }, taskRef: { type: 'string' }, threadRef: { type: 'string' }, revision: { type: 'number' },
      expectedRevision: { type: 'number' }, messageRef: { type: 'string' }, memberIds: { type: 'array', items: { type: 'string' } }, unreadCount: { type: 'number' }, directCount: { type: 'number' },
      recipientMemberId: { type: 'string' }, recipientHandle: { type: 'string' }, delivered: { type: 'boolean' }, deliveryNote: { type: 'string' }, occurredAt: { type: 'string' },
      undeliveredMentions: { type: 'array', items: { type: 'string' } },
      redirectedMentions: { type: 'array', items: { type: 'string' } },
    } },
    render: (_args, value) => {
      if (value.kind === 'dm-sent') {
        if (value.delivered === false) return [{ type: 'text', text: [
          `Recorded, not delivered — DM to @${value.recipientHandle} (${value.recipientMemberId}).`,
          'No automatic redelivery will occur; do not blindly send a duplicate.',
          `Reason: ${value.deliveryNote ?? 'the recipient session could not be woken'}`,
        ].join('\n') }]
        return [{ type: 'text', text: `Delivered — DM to @${value.recipientHandle} (${value.recipientMemberId})${value.occurredAt === undefined ? '' : ` at ${formatTeamTimestamp(value.occurredAt)}`}.` }]
      }
      if (value.kind === 'committed' && value.messageRef !== undefined && value.threadRef !== undefined && value.revision !== undefined) {
        return [{ type: 'text', text: [
          value.action === 'start' ? 'Committed — Thread created.' : 'Committed — reply added.',
          [value.messageRef, value.threadRef, ...(value.taskRef === undefined ? [] : [value.taskRef])].join(' · '),
          ...(value.occurredAt === undefined ? [] : [`Committed at ${formatTeamTimestamp(value.occurredAt)}`]),
          ...(value.undeliveredMentions === undefined || value.undeliveredMentions.length === 0 ? [] : [
            `Mention not delivered — ${value.undeliveredMentions.join(', ')} never took part in this Thread, so nothing reached them. Only a Human can invite a Member: reach them with a dm, or ask the Human.`,
          ]),
          ...(value.redirectedMentions === undefined || value.redirectedMentions.length === 0 ? [] : [
            `Mention redirected — ${value.redirectedMentions.join(', ')} has left the team, and the call went to the receiving Member instead. Follow up with the receiver; do not wait on the departed name.`,
          ]),
          nextWriteLine(value.revision),
        ].join('\n') }]
      }
      return [{ type: 'text', text: rejectionLines('message', value).join('\n') }]
    },
    // Minimal durable projection for the Host's context timeline: the
    // structured outcome identity (never the render text). The effect-anchor
    // fold reads `kind === 'committed'` + threadRef from the persisted
    // tool/result meta — a start's Thread is born here, in the result.
    presentationMeta: (_args, value): Record<string, string> => value.kind === 'committed' && value.threadRef !== undefined
      ? { kind: value.kind, threadRef: value.threadRef, ...(value.taskRef === undefined ? {} : { taskRef: value.taskRef }) }
      : { kind: value.kind },
  },
  async execute(args, exec) {
    const agent = exec.agent
    if (agent === undefined) throw new Error('team_message requires an Agent session')
    const host = service(agent)
    const rawPaths = args.attachments
    const attachmentPaths = Array.isArray(rawPaths) ? rawPaths.filter((entry): entry is string => typeof entry === 'string' && entry.trim() !== '') : undefined
    const paths = attachmentPaths !== undefined && attachmentPaths.length > 0 ? { attachmentPaths } : {}
    if (args.action === 'start') {
      if (args.channelRef === undefined || args.taskRef !== undefined || args.threadRef !== undefined || args.baseRevision !== undefined) throw new Error('start requires channelRef and does not accept threadRef, taskRef, or baseRevision')
      if (args.parentTaskRef !== undefined && args.asTask !== true) throw new Error('parentTaskRef requires asTask true — it names the open Task (same Channel) this start becomes a sub-task of')
      const result = await host.sendMessageForAgent(agent, { requestId: requestId(agent.id, exec.callId), workspaceId: workspaceOf(args, agent),
        channelRef: args.channelRef as never, body: args.body, asTask: args.asTask === true,
        ...(args.parentTaskRef === undefined ? {} : { parentTaskRef: args.parentTaskRef as never }),
        ...(args.keepContext === true ? { keepContext: true } : {}), ...paths })
      return messageOutcome(result, 'start')
    }
    if (args.action === 'dm') {
      if (args.memberRef === undefined || args.channelRef !== undefined || args.threadRef !== undefined || args.taskRef !== undefined
        || args.baseRevision !== undefined || args.asTask !== undefined || args.parentTaskRef !== undefined || args.keepContext !== undefined || attachmentPaths !== undefined) {
        throw new Error('dm requires memberRef and body only; it does not accept channelRef, threadRef, taskRef, baseRevision, asTask, parentTaskRef, keepContext, or attachments')
      }
      try {
        const result = await host.dmForAgent(agent, { requestId: requestId(agent.id, exec.callId), workspaceId: workspaceOf(args, agent),
          recipientMemberId: args.memberRef as AgentTeamMemberId, body: args.body })
        return { kind: 'dm-sent', recipientMemberId: result.recipient.memberId, recipientHandle: result.recipient.handle, delivered: true, occurredAt: result.receipt.occurredAt }
      } catch (error) {
        if (error instanceof AgentTeamDmDeliveryError) {
          return { kind: 'dm-sent', recipientMemberId: error.recipientMemberId, recipientHandle: error.recipientHandle, delivered: false, deliveryNote: error.message }
        }
        throw error
      }
    }
    const baseRevision = args.baseRevision
    if ((args.threadRef === undefined && args.taskRef === undefined) || args.channelRef !== undefined || args.asTask !== undefined || args.parentTaskRef !== undefined || typeof baseRevision !== 'number' || !Number.isSafeInteger(baseRevision) || baseRevision < 1) {
      throw new Error('reply requires threadRef and a positive baseRevision; drain the Thread with team_thread read and copy the token it renders, or reuse the one your own last committed mutation rendered')
    }
    const result = await host.replyForAgent(agent, { requestId: requestId(agent.id, exec.callId), workspaceId: workspaceOf(args, agent),
      ...(args.threadRef === undefined ? {} : { threadRef: args.threadRef as AgentTeamThreadRef }),
      ...(args.taskRef === undefined ? {} : { taskRef: args.taskRef as AgentTeamTaskRef }),
      ...(args.keepContext === true ? { keepContext: true } : {}),
      body: args.body, baseRevision, ...paths })
    return messageOutcome(result, 'reply')
  },
}))

function messageOutcome(result: Awaited<ReturnType<AgentTeam['sendMessageForAgent']>> | Awaited<ReturnType<AgentTeam['replyForAgent']>>, action: 'start' | 'reply') {
  if (result.kind === 'committed') {
    // A start always delivers to the Members it names — they begin following the
    // new Thread — so only a reply can report names the Thread has never carried.
    const undelivered = 'undeliveredMentions' in result ? result.undeliveredMentions : undefined
    const redirected = 'redirectedMentions' in result ? result.redirectedMentions : undefined
    return { kind: result.kind, action, threadRef: result.thread.threadRef,
      ...(result.task === undefined ? {} : { taskRef: result.task.taskRef }),
      revision: result.thread.revision, messageRef: result.message.messageRef, occurredAt: result.receipt.occurredAt,
      ...(undelivered === undefined || undelivered.length === 0 ? {} : { undeliveredMentions: [...undelivered] }),
      ...(redirected === undefined || redirected.length === 0 ? {} : { redirectedMentions: redirected.map(redirect => `@${redirect.handle} → @${redirect.deliveredToHandle}`) }) }
  }
  if (result.kind === 'member_not_following') return { kind: result.kind, memberIds: [...result.memberIds],
    ...(result.taskRef === undefined ? {} : { taskRef: result.taskRef }), ...(result.threadRef === undefined ? {} : { threadRef: result.threadRef, revision: result.revision }) }
  if (result.kind === 'unread_required') return { kind: result.kind, ...(result.taskRef === undefined ? {} : { taskRef: result.taskRef }), threadRef: result.threadRef,
    revision: result.revision, unreadCount: result.unreadCount, directCount: result.directCount }
  if (result.kind === 'stale_revision') return { kind: result.kind, ...(result.taskRef === undefined ? {} : { taskRef: result.taskRef }), threadRef: result.threadRef,
    expectedRevision: result.expectedRevision, revision: result.revision }
  throw new Error('Agents cannot receive invitation confirmations')
}

const teamSetStatus = markAgentTeamPreset(defineTool({
  name: 'team_set_status',
  description: 'Declare your own work status — how reachable you are, visible to the whole Team. `idle` when nothing is assigned to you; `waiting` when you have stopped to await another Member\'s or the Human\'s feedback and cannot progress; `free` when you are off duty between stretches or outside working time — free is approval-gated: this call submits a request instead of changing your status, you stay `waiting` and keep working while the Human or your designated leader decides it, and a denied request means you continue working (once granted, only the Human and your designated leader can reach you); `busy` when the Human or your leader asked you to hold a focused stretch and declined external messages — same reachability as free. `working` is not settable here: the Host lands it automatically whenever a Human or leader message reaches you. Close every turn whose owed work is delivered with one of idle, waiting, or free — that call is your turn\'s completion signal, and a stop without any tool call is treated as a faulty round.',
  parameters: {
    status: { type: 'string', required: true, enum: ['busy', 'idle', 'waiting', 'free'], description: 'The declared work status. idle = unassigned; waiting = blocked on someone else\'s feedback; free = request to go off duty — submitted for approval to the Human or your leader, and you keep working meanwhile; busy = focused stretch requested by the Human or leader, external messages declined.' },
    workspace: workspaceParam,
  },
  output: {
    schema: { type: 'object', additionalProperties: false, properties: {
      kind: { type: 'string', required: true }, status: { type: 'string', required: true }, memberId: { type: 'string' }, handle: { type: 'string' }, occurredAt: { type: 'string' },
    } },
    // `free` lands as a request, never a commit: the answer states the
    // routing and the keep-working discipline instead of a status change.
    render: (_args, value) => {
      if (value.kind === 'requested') {
        return [{ type: 'text', text: 'Free request submitted — awaiting approval from the Human or your Team leader; keep working meanwhile.' }]
      }
      return [{ type: 'text', text: `Status committed — @${value.handle} is now ${value.status}.` }]
    },
  },
  async execute(args, exec) {
    const agent = exec.agent
    if (agent === undefined) throw new Error('team_set_status requires an Agent session')
    const host = service(agent)
    const current = member(agent)
    const result = await host.setMemberStatusForAgent(agent, {
      requestId: requestId(agent.id, exec.callId),
      workspaceId: workspaceOf(args, agent),
      memberId: current.memberId,
      status: args.status,
    })
    return { kind: result.kind, status: result.status, memberId: result.member.memberId, handle: result.member.handle, occurredAt: result.receipt.occurredAt }
  },
}))

const teamAgreeAgentFree = defineTool({
  name: 'team_agree_agent_free',
  description: 'Decide a fellow Member\'s pending free request — the approval gate behind team_set_status\'s `free`. Only the designated leader of the Workspace may decide through this tool, and the ledger refuses any other caller; the Human decides the same requests in the Web Client. A request arrives as a Team Assistant notice naming the asking Member, who stays `waiting` and keeps working until you decide. decision=agree grants it: the Member is marked free — only the Human and its leader can reach it — until called back; decision=deny refuses it: the Member returns to idle and keeps working, so tell it directly when the timing matters. One pending request per Member, decided one call at a time.',
  parameters: {
    member: { type: 'string', required: true, description: "Full branded Member ref exactly as returned by Team tools, including the 'member:' prefix. An unambiguous abbreviation of the first 6+ UUID hex characters also resolves. The Member whose pending free request you are deciding." },
    decision: { type: 'string', required: true, enum: ['agree', 'deny'], description: 'agree grants the request — the Member becomes free until called back; deny refuses it — the Member returns to idle and keeps working.' },
    workspace: workspaceParam,
  },
  output: {
    schema: { type: 'object', additionalProperties: false, properties: {
      decision: { type: 'string', required: true }, memberId: { type: 'string', required: true }, handle: { type: 'string', required: true }, status: { type: 'string', required: true },
    } },
    render: (_args, value) => {
      const granted = value.decision === 'granted'
      return [{ type: 'text', text: [
        `Committed — @${value.handle}'s free request ${granted ? 'granted' : 'denied'}; @${value.handle} is now ${value.status}.`,
        ...(granted ? [] : ['The Member keeps working; it can ask again when genuinely off duty.']),
      ].join('\n') }]
    },
  },
  async execute(args, exec) {
    const agent = exec.agent
    if (agent === undefined) throw new Error('team_agree_agent_free requires an Agent session')
    const host = service(agent)
    const workspaceId = workspaceOf(args, agent)
    if (args.member === undefined) throw new Error('team_agree_agent_free requires member')
    if (args.decision !== 'agree' && args.decision !== 'deny') throw new Error('team_agree_agent_free decision must be agree or deny')
    const result = await host.agreeAgentFreeForAgent(agent, {
      requestId: requestId(agent.id, exec.callId), workspaceId, memberId: args.member as AgentTeamMemberId, decision: args.decision,
    })
    return { decision: result.decision, memberId: result.member.memberId, handle: result.member.handle, status: agentTeamWorkStatusOf(result.member) }
  },
})

const teamClaim = defineTool({
  name: 'team_claim',
  description: 'List or mutate your Direction Claims. A Claim is your one-sentence direction statement on a Task — "the angle I am taking" — so others can spot collisions and track progress: Tasks define scope (owned by Humans), Claims declare the angle (owned by you). Good direction: "Unify the four form dialogs on shared field components before wiring submits." Bad direction: a multi-paragraph plan with step order, file lists, or acceptance criteria — those belong in Thread messages, not the Claim. Mutations require the current next-write token from a fully drained team_thread read (or your own last committed mutation); list refreshes the collision surface only and authorizes no mutation.',
  parameters: {
    action: { type: 'string', required: true, enum: ['list', 'claim', 'done', 'release'] },
    taskRef: { type: 'string', required: true, description: "Full branded Task ref exactly as returned by Team tools, including the 'task:' prefix. An unambiguous abbreviation of the first 6+ UUID hex characters also resolves." },
    baseRevision: { type: 'number', description: "The next-write token from your latest fully drained team_thread read (or your own last committed mutation) on this Task's Thread. Copy the explicitly rendered value verbatim; never increment, derive, compare, or cite it — it is an opaque concurrency token, not a fact about the Task." }, direction: { type: 'string' },
    claimRef: { type: 'string', description: "Full branded Claim ref exactly as returned by team_claim, including the 'claim:' prefix. An unambiguous abbreviation of the first 6+ UUID hex characters also resolves." },
    workspace: workspaceParam,
  },
  output: {
    schema: { type: 'object', additionalProperties: false, properties: {
      kind: { type: 'string', required: true }, action: { type: 'string' }, taskRef: { type: 'string', required: true }, threadRef: { type: 'string', required: true },
      revision: { type: 'number', required: true }, expectedRevision: { type: 'number' }, status: { type: 'string', required: true },
      unreadCount: { type: 'number' }, directCount: { type: 'number' }, occurredAt: { type: 'string' },
      claim: { type: 'object', additionalProperties: false, properties: {
        claimRef: { type: 'string', required: true }, direction: { type: 'string', required: true }, state: { type: 'string', required: true }, owner: { type: 'string', required: true },
      } },
      claims: { type: 'array', required: true, items: { type: 'object', additionalProperties: false, properties: { claimRef: { type: 'string', required: true }, direction: { type: 'string', required: true }, state: { type: 'string', required: true }, owner: { type: 'string', required: true } } } },
    } },
    // A committed mutation renders the authoritative affected Claim first —
    // the Host result carries it; the full archive is never appended. list
    // renders the active collision surface and no write token: a current
    // Thread read remains the required mutation basis. Rejections share the
    // outcome-first recovery form and never a numeric revision.
    render: (_args, value) => {
      if (value.kind === 'listed') {
        const active = value.claims.filter(claim => claim.state === 'active')
        return [{ type: 'text', text: [
          `Claims for ${value.taskRef} · ${value.threadRef} · ${value.status}`,
          'Active Claims',
          ...(active.length === 0 ? ['No active Claims.'] : active.map(claim => claimLine(claim))),
        ].join('\n') }]
      }
      if (value.kind === 'committed' && value.claim !== undefined) {
        return [{ type: 'text', text: [
          `Committed — Claim ${value.action === 'claim' ? 'created' : value.action === 'done' ? 'completed' : 'released'}.`,
          `${value.claim.claimRef} · ${value.claim.state} — ${value.claim.owner}: ${value.claim.direction}`,
          `${value.threadRef} · ${value.taskRef} · ${value.status}`,
          ...(value.occurredAt === undefined ? [] : [`Committed at ${formatTeamTimestamp(value.occurredAt)}`]),
          nextWriteLine(value.revision),
        ].join('\n') }]
      }
      return [{ type: 'text', text: rejectionLines('Claim mutation', value).join('\n') }]
    },
  },
  async execute(args, exec) {
    const agent = exec.agent
    if (agent === undefined) throw new Error('team_claim requires an Agent session')
    const host = service(agent)
    const base = { workspaceId: workspaceOf(args, agent), taskRef: args.taskRef as AgentTeamTaskRef }
    if (args.action === 'list') {
      if (args.baseRevision !== undefined || args.direction !== undefined || args.claimRef !== undefined) throw new Error('list accepts only taskRef')
      const listed = host.listClaimsForAgent(agent, base)
      return { kind: 'listed', taskRef: listed.task.taskRef, threadRef: listed.thread.threadRef, revision: listed.thread.revision, status: listed.task.status,
        claims: listed.claims.map(claimView) }
    }
    const baseRevision = args.baseRevision
    if (typeof baseRevision !== 'number' || !Number.isSafeInteger(baseRevision) || baseRevision < 1) throw new Error('claim mutation requires a positive baseRevision; drain the Thread with team_thread read and copy the token it renders, or reuse the one your own last committed mutation rendered')
    if (args.action === 'claim' && (args.direction === undefined || args.claimRef !== undefined)) throw new Error('claim requires direction and does not accept claimRef')
    if ((args.action === 'done' || args.action === 'release') && (args.claimRef === undefined || args.direction !== undefined)) throw new Error(`${args.action} requires claimRef and does not accept direction`)
    const result = await host.changeClaimForAgent(agent, { requestId: requestId(agent.id, exec.callId), ...base, action: args.action,
      baseRevision, ...(args.direction === undefined ? {} : { direction: args.direction }), ...(args.claimRef === undefined ? {} : { claimRef: args.claimRef as AgentTeamClaimRef }) })
    // Structured compatibility: every mutation outcome re-reads the real
    // Claim archive and Task status, exactly as the parent version did —
    // the render layer is what omits the archive, never the structured value.
    const listed = host.listClaimsForAgent(agent, base)
    const claims = listed.claims.map(claimView)
    if (result.kind === 'committed') return { kind: result.kind, action: args.action, taskRef: result.task.taskRef, threadRef: result.thread.threadRef,
      revision: result.thread.revision, status: result.task.status, claim: claimView(result.claim), claims, occurredAt: result.receipt.occurredAt }
    if (result.kind === 'unread_required') return { kind: result.kind, taskRef: listed.task.taskRef, threadRef: result.threadRef,
      revision: result.revision, status: listed.task.status, unreadCount: result.unreadCount, directCount: result.directCount, claims }
    return { kind: result.kind, taskRef: listed.task.taskRef, threadRef: result.threadRef, expectedRevision: result.expectedRevision,
      revision: result.revision, status: listed.task.status, claims }
  },
})

const teamView = defineTool({
  name: 'team_view',
  description: 'Discover your authorized Team addresses: current Channels, a newest-first page of top-level Threads (each with its bounded anchor subject; Task standing inline on taskful rows), current Members — each Agent row carries its context-start policy (so before you dispatch you know whether a mentioned Member is renewed into a fresh context or reads your Message in its live Session) and the length of its private task queue (the Leader backlog view; contents stay in team_queue list) — and an「active task threads」section listing the work in flight right now — every in_progress / in_review Task Thread in your Channels, with its subject and the Members already on it. This is an address book, not a work queue: unread work lives in team_inbox, and a Thread is read with team_thread read. Consult the active-task-threads section when a Workspace change surprises you, or before you claim or commit, to tell in-flight work from a real conflict and avoid riding onto someone else\'s unpushed work — it is independent of your own unread. The cursor pages Thread rows only.',
  parameters: {
    channelRef: { type: 'string', description: "Full branded Channel ref exactly as returned by Team tools, including the 'channel:' prefix. An unambiguous abbreviation of the first 6+ UUID hex characters also resolves." },
    limit: { type: 'number' }, cursor: { type: 'number' }, workspace: workspaceParam,
  },
  output: {
    schema: { type: 'object', additionalProperties: false, properties: {
      channels: { type: 'array', required: true, items: { type: 'object', additionalProperties: false, properties: { channelRef: { type: 'string', required: true }, name: { type: 'string', required: true } } } },
      workspaceId: { type: 'string', required: true },
      workspaces: { type: 'array', required: true, items: { type: 'object', additionalProperties: false, properties: { workspaceId: { type: 'string', required: true }, title: { type: 'string' }, default: { type: 'boolean', required: true } } } },
      members: { type: 'array', required: true, items: { type: 'object', additionalProperties: false, properties: {
        memberId: { type: 'string', required: true }, kind: { type: 'string', required: true }, handle: { type: 'string', required: true }, description: { type: 'string', required: true }, presence: { type: 'string', required: true },
        contextStart: { type: 'string' },
        capabilityScore: { type: 'number' },
        queueCount: { type: 'number' },
      } } },
      threads: { type: 'array', required: true, items: { type: 'object', additionalProperties: false, properties: {
        threadRef: { type: 'string', required: true }, channelRef: { type: 'string', required: true }, revision: { type: 'number', required: true }, messageCount: { type: 'number', required: true }, subject: { type: 'string', required: true },
        taskRef: { type: 'string' }, status: { type: 'string' }, taskNumber: { type: 'number' }, lastActivityAt: { type: 'string' },
      } } },
      activeTaskThreads: { type: 'array', required: true, items: { type: 'object', additionalProperties: false, properties: {
        taskRef: { type: 'string', required: true }, threadRef: { type: 'string', required: true }, channelRef: { type: 'string', required: true }, status: { type: 'string', required: true }, subject: { type: 'string', required: true },
        taskNumber: { type: 'number' }, lastActivityAt: { type: 'string', required: true },
        members: { type: 'array', required: true, items: { type: 'object', additionalProperties: false, properties: { memberId: { type: 'string', required: true }, name: { type: 'string', required: true } } } },
      } } },
      tasks: { type: 'array', required: true, items: { type: 'object', additionalProperties: false, properties: { taskRef: { type: 'string', required: true }, threadRef: { type: 'string', required: true }, channelRef: { type: 'string', required: true }, status: { type: 'string', required: true }, revision: { type: 'number' } } } },
      cursor: { type: 'number', required: true }, hasMore: { type: 'boolean', required: true }, page: { type: 'string' },
    } },
    // Address book, newest Thread first: labelled sections, one bounded
    // anchor subject per Thread row, Task standing inline on its Thread (no
    // second Task index), and a footer that calls the value a Thread cursor.
    // Continuation pages repeat only Threads — Channels and Members are
    // current address context, not members of the Thread page. No message
    // count and no revision label: neither changes the next legal action,
    // which is reading, never writing from a directory snapshot.
    render: (_args, value) => {
      const continuation = value.page === 'threads'
      const lines: string[] = [`Workspace: ${value.workspaceId}`]
      if (!continuation) {
        lines.push('Team directory', '', 'Channels — current')
        if (value.channels.length === 0) lines.push('No authorized Channels.')
        else lines.push(...value.channels.map(channel => `${channel.channelRef} · ${channel.name}`))
        lines.push('')
      }
      lines.push('Threads')
      if (value.threads.length === 0) lines.push(`No top-level Threads${!continuation && value.channels.length === 1 ? ` in ${value.channels[0]!.channelRef}` : ''} at this cursor.`)
      else lines.push(...value.threads.map(thread => `${thread.threadRef} · ${thread.channelRef}${thread.taskRef === undefined ? ' · taskless' : ` · ${taskStanding(thread)}`} — ${thread.subject}${thread.lastActivityAt === undefined ? '' : ` · last activity ${formatTeamTimestamp(thread.lastActivityAt)}`}`))
      lines.push(`Thread cursor ${value.cursor}; hasMore=${value.hasMore ? 'true' : 'false'}${value.hasMore ? ' — older Thread anchors exist; page again with this cursor.' : ' — no older Threads remain.'}`)
      if (!continuation && value.workspaces.length > 1) {
        lines.push('', 'Workspaces — you participate in')
        lines.push(...value.workspaces.map(workspace => `${workspace.workspaceId}${workspace.title === undefined ? '' : ` · ${workspace.title}`}${workspace.default ? ' · default — your Session and cwd live here' : ' — address it with the workspace argument; file work needs absolute paths'}`))
      }
      if (!continuation) {
        lines.push('', 'Members — current')
        if (value.members.length === 0) lines.push('No visible Members.')
        else lines.push(...value.members.map(m => `${m.memberId} · @${m.handle} (${m.kind}, ${m.presence}${m.contextStart === undefined ? '' : `, ${m.contextStart}`}${m.capabilityScore === undefined ? '' : `, capability ${m.capabilityScore}/10`}${m.queueCount === undefined ? '' : `, ${m.queueCount} queued task${m.queueCount === 1 ? '' : 's'}`})${m.description === '' ? '' : ` — ${m.description}`}`))
        lines.push('', 'Active task threads — work in flight right now')
        if (value.activeTaskThreads.length === 0) lines.push('No task thread is in flight in this Workspace.')
        else lines.push(...value.activeTaskThreads.map(t => `${t.threadRef} · ${t.channelRef} · ${t.status}${t.taskNumber === undefined ? '' : ` · #${t.taskNumber}`}${t.members.length === 0 ? '' : ` · ${t.members.map(m => `@${m.name}`).join(', ')}`} — ${t.subject} · last activity ${formatTeamTimestamp(t.lastActivityAt)}`))
        lines.push('Use this when a Workspace change surprises you, or before you claim or commit — to see who is already on a Task rather than riding onto their in-flight work. It is not the unread queue; unread work still lives in team_inbox.')
      }
      return [{ type: 'text', text: lines.join('\n') }]
    },
  },
  async execute(args, exec) {
    const agent = exec.agent
    if (agent === undefined) throw new Error('team_view requires an Agent session')
    const host = service(agent)
    const workspaceId = workspaceOf(args, agent)
    const view = host.viewForAgent(agent, { workspaceId, ...(args.channelRef === undefined ? {} : { channelRef: args.channelRef as never }), ...(args.limit === undefined ? {} : { limit: args.limit }), ...(args.cursor === undefined ? {} : { cursor: args.cursor }), topLevelOnly: true, includeActivities: false, direction: 'before' })
    const visibleMemberIds = new Set(view.members.map(membership => membership.memberId))
    const queueCounts = new Map(host.queueCountsForAgent(agent, { workspaceId }).map(row => [row.memberId, row.queueCount] as const))
    return {
      workspaceId,
      workspaces: view.workspaces.map(participation => ({ workspaceId: participation.workspaceId,
        ...(participation.title === undefined ? {} : { title: participation.title }), default: participation.default })),
      channels: view.channels.map(channel => ({ channelRef: channel.channelRef, name: channel.name })),
      members: [
        { memberId: view.humanMemberId, kind: 'human', handle: host.humanHandle(), description: 'Human Team Member', presence: 'available' },
        { memberId: AGENT_TEAM_ASSISTANT_MEMBER_ID, kind: 'assistant', handle: AGENT_TEAM_ASSISTANT_HANDLE, description: 'Team Host supervision program — sends system notices; it reads nothing and cannot be messaged', presence: 'available' },
        ...host.members().filter(status => visibleMemberIds.has(status.member.memberId)).map(status => {
          const queueCount = queueCounts.get(status.member.memberId)
          return { memberId: status.member.memberId,
            kind: 'agent', handle: status.member.handle, description: status.member.description, presence: status.presence,
            contextStart: status.member.contextStartPolicy === 'fresh' ? 'fresh context per task' : 'continues its context',
            ...(status.member.capabilityScore === undefined ? {} : { capabilityScore: status.member.capabilityScore }),
            ...(queueCount === undefined ? {} : { queueCount }) }
        }),
      ],
      threads: view.items.map(item => {
        const thread = item.thread
        const task = item.task
        return { threadRef: thread.threadRef, channelRef: item.message.channelRef, revision: thread.revision, messageCount: item.messageCount,
          subject: boundedSubject(messageBodyOf(item.message)), lastActivityAt: item.lastActivityAt,
          ...(task === undefined ? {} : { taskRef: task.taskRef, status: task.status, ...(item.taskNumber === undefined ? {} : { taskNumber: item.taskNumber }) }) }
      }),
      // A Task's revision is its Thread's; it is omitted rather than reported as
      // `0` when the Task's Thread is outside this directory page's scope. A
      // fabricated revision would read as "this Thread has never been written".
      tasks: view.tasks.map(task => {
        const revision = view.threads.find(thread => thread.threadRef === task.threadRef)?.revision
        return { taskRef: task.taskRef, threadRef: task.threadRef, channelRef: task.channelRef, status: task.status,
          ...(revision === undefined ? {} : { revision }) }
      }),
      activeTaskThreads: view.activeTaskThreads.map(t => ({ taskRef: t.taskRef, threadRef: t.threadRef, channelRef: t.channelRef,
        status: t.status, subject: t.subject, lastActivityAt: t.lastActivityAt,
        ...(t.taskNumber === undefined ? {} : { taskNumber: t.taskNumber }),
        members: t.members.map(m => ({ memberId: m.memberId, name: m.name })) })),
      cursor: view.cursor, hasMore: view.hasMore,
      ...(args.cursor === undefined ? {} : { page: 'threads' as const }),
    }
  },
})

const teamSupervise = defineTool({
  name: 'team_supervise',
  description: 'Check or repair a fellow Member\'s health through team supervision. status reports what the periodic supervision pass reads about one Member: pass state (healthy / settling / stopped), presence, the recorded failure diagnostic, and how many times that Member errored inside the 20-minute window. reset forces an abnormal Member — stopped with an error, failing repeatedly, or hung — into the same fresh-context reset the Human menu performs: its Session renews from empty, its identity, settings, and private memory survive, and its previous log stays archived; the reset Member is privately noticed to re-orient from its private memory and recent Team history, and it asks its teammates about whatever stays unclear. reset refuses a healthy Member: supervision repairs only what is actually abnormal. After a reset, hand the Member fresh tasks — it needs no context re-share from you.',
  parameters: {
    action: { type: 'string', required: true, enum: ['status', 'reset'] },
    memberRef: { type: 'string', required: true, description: "Full branded Member ref exactly as returned by Team tools, including the 'member:' prefix. An unambiguous abbreviation of the first 6+ UUID hex characters also resolves. The target must be an enabled Agent Member of your Workspace; you cannot reset yourself." },
    workspace: workspaceParam,
  },
  output: {
    schema: { type: 'object', additionalProperties: false, properties: {
      action: { type: 'string', required: true },
      memberId: { type: 'string', required: true }, handle: { type: 'string', required: true },
      state: { type: 'string', required: true }, presence: { type: 'string', required: true },
      diagnostic: { type: 'string' }, recentFailureCount: { type: 'number', required: true }, failureWindowMinutes: { type: 'number', required: true },
    } },
    render: (_args, value) => {
      if (value.action === 'status') {
        return [{ type: 'text', text: [
          `Supervision status — @${value.handle} (${value.memberId})`,
          `State: ${value.state} · presence: ${value.presence} · failures in the last ${value.failureWindowMinutes} minutes: ${value.recentFailureCount}`,
          ...(value.diagnostic === undefined ? [] : [`Diagnostic: ${value.diagnostic}`]),
          value.state === 'stopped' || value.recentFailureCount > 0
            ? `This Member reads abnormal — a team_supervise reset gives it a fresh context (identity, settings, and private memory survive), then re-brief it on its work.`
            : 'No supervision action needed.',
        ].join('\n') }]
      }
      return [{ type: 'text', text: [
        `Committed — @${value.handle} (${value.memberId}) was reset to a fresh context.`,
        `Its identity, settings, and private memory survive; durable Team facts (Tasks, Claims, Channels) are unaffected; its previous session log is archived.`,
        'It remembers nothing from before the reset: the Host has privately noticed it to re-orient from its private memory and recent Team history, so hand it fresh work and it will ask you if anything stays unclear.',
      ].join('\n') }]
    },
  },
  async execute(args, exec) {
    const agent = exec.agent
    if (agent === undefined) throw new Error('team_supervise requires an Agent session')
    const host = service(agent)
    const workspaceId = workspaceOf(args, agent)
    if (args.action === 'status') {
      const status: AgentTeamSupervisionStatus = host.supervisionStatusForAgent(agent, { workspaceId, memberId: args.memberRef as AgentTeamMemberId })
      return { action: 'status', memberId: status.memberId, handle: status.handle, state: status.state, presence: status.presence,
        ...(status.diagnostic === undefined ? {} : { diagnostic: status.diagnostic }),
        recentFailureCount: status.recentFailureCount, failureWindowMinutes: status.failureWindowMinutes }
    }
    const result = await host.resetMemberForAgent(agent, { requestId: requestId(agent.id, exec.callId), workspaceId, memberId: args.memberRef as AgentTeamMemberId })
    const member = result.status.member
    return { action: 'reset', memberId: member.memberId, handle: member.handle, state: 'healthy', presence: result.status.presence,
      recentFailureCount: 0, failureWindowMinutes: 0 }
  },
})

/** One watch row as both list and status render it. */
interface WatchRow {
  readonly watchRef: string
  readonly memberId: string
  readonly handle: string
  readonly state: string
  readonly presence: string
  readonly diagnostic?: string
  readonly stateMinutes: number
  readonly contextTokens?: number
  readonly contextWindow?: number
  readonly turns: number
  readonly tasks: { readonly taskRef: string; readonly taskNumber?: number; readonly status: string; readonly subject: string }[]
  readonly intervalMinutes: number
  readonly stalledMinutes: number
}

/**
 * The sampled watch row schema, shared by the single `watch` object and the
 * `watches` list so both render one vocabulary. It stays a plain literal (no
 * helper function) because the tool's output type is inferred from these specs.
 */
const watchRowProperties = {
  watchRef: { type: 'string', required: true },
  memberId: { type: 'string', required: true },
  handle: { type: 'string', required: true },
  state: { type: 'string', required: true },
  presence: { type: 'string', required: true },
  diagnostic: { type: 'string' },
  stateMinutes: { type: 'number', required: true },
  contextTokens: { type: 'number' },
  contextWindow: { type: 'number' },
  turns: { type: 'number', required: true },
  tasks: { type: 'array', required: true, items: { type: 'object', additionalProperties: false, properties: {
    taskRef: { type: 'string', required: true }, taskNumber: { type: 'number' }, status: { type: 'string', required: true }, subject: { type: 'string', required: true },
  } } },
  intervalMinutes: { type: 'number', required: true },
  stalledMinutes: { type: 'number', required: true },
} as const

/** The roster handle for one Member ref, falling back to the ref itself once it left. */
function handleOfMember(host: AgentTeam, memberId: AgentTeamMemberId): string {
  return host.members().find(status => status.member.memberId === memberId)?.member.handle ?? memberId
}

/** One sampled snapshot as the flat row the schema declares. */
function watchRowOf(snapshot: AgentTeamMemberWatchSnapshot): WatchRow {
  return {
    watchRef: snapshot.watchRef,
    memberId: snapshot.memberId,
    handle: snapshot.handle,
    state: snapshot.state,
    presence: snapshot.presence,
    ...(snapshot.diagnostic === undefined ? {} : { diagnostic: snapshot.diagnostic }),
    stateMinutes: snapshot.stateMinutes,
    ...(snapshot.contextTokens === undefined ? {} : { contextTokens: snapshot.contextTokens }),
    ...(snapshot.contextWindow === undefined ? {} : { contextWindow: snapshot.contextWindow }),
    turns: snapshot.turns,
    tasks: snapshot.tasks.map(task => ({
      taskRef: task.taskRef, ...(task.taskNumber === undefined ? {} : { taskNumber: task.taskNumber }), status: task.status, subject: task.subject,
    })),
    intervalMinutes: snapshot.intervalMinutes,
    stalledMinutes: snapshot.stalledMinutes,
  }
}

/** One sampled row as the model reads it. */
function renderWatchRow(row: WatchRow): string[] {
  const context = row.contextTokens === undefined
    ? 'context unavailable'
    : row.contextWindow === undefined
      ? `${row.contextTokens} context tokens`
      : `${row.contextTokens}/${row.contextWindow} context tokens`
  return [
    `@${row.handle} (${row.memberId}) — ${row.state} · ${row.presence} for ${row.stateMinutes} minute(s)`,
    `  ${context} · ${row.turns} completed turn(s) · watching every ${row.intervalMinutes} minute(s), stall threshold ${row.stalledMinutes} minute(s)`,
    ...(row.diagnostic === undefined ? [] : [`  Diagnostic: ${row.diagnostic}`]),
    `  Running Tasks: ${row.tasks.length === 0 ? 'none' : row.tasks.map(task => `${task.taskRef}${task.taskNumber === undefined ? '' : ` (#${task.taskNumber})`} — ${task.status} — ${boundedSubject(task.subject)}`).join('; ')}`,
    `  watchRef: ${row.watchRef}`,
  ]
}

const teamWatch = defineTool({
  name: 'team_watch',
  description: 'Keep a standing watch over a fellow Member. Only the Team leader of the Workspace may watch: the ledger refuses any other caller. start places or retunes one watch over an enabled Agent Member with a sampling cadence (intervalMinutes, default 10, 1-240) and a stall threshold (stalledMinutes, default 5, 1-240); retuning the same Member replaces the existing watch instead of stacking a second one. While a watch is active the Host samples that Member on your cadence and posts a Team Assistant notice into your own Channel — so it lands in your Inbox like any other Team fact — when the Member changes state (healthy / settling / stopped, i.e. running, idle, failed, unavailable), when one state has lasted past your stall threshold, or when the Tasks it holds change. Each notice reports the supervision state, presence, failure diagnostic, context tokens against the route window, completed conversation turns across the whole rollover lineage, and the Tasks the Member is running. status samples one watched Member immediately; list shows every watch you hold with a fresh sample. The watch is durable: a restart keeps sampling. stop cancels one watch and the notices stop; a watch outlives no other authority — it never resets, interrupts, or messages the watched Member.',
  parameters: {
    action: { type: 'string', required: true, enum: ['start', 'stop', 'status', 'list'] },
    memberRef: { type: 'string', description: "Full branded Member ref exactly as returned by Team tools, including the 'member:' prefix. An unambiguous abbreviation of the first 6+ UUID hex characters also resolves. Required for start and status: the enabled Agent Member of your Workspace to watch. You cannot watch yourself." },
    watchRef: { type: 'string', description: "Full branded watch ref exactly as returned by team_watch, including the 'watch:' prefix. Required for stop; only the watch's own leader may cancel it." },
    intervalMinutes: { type: 'number', description: 'Sampling cadence in minutes for start: 1-240, default 10. Retuning an existing watch replaces its cadence.' },
    stalledMinutes: { type: 'number', description: 'How long one unchanged state must last before it is reported as a stall: 1-240, default 5. "Stopped for five minutes" is one notice, not one per pass.' },
    workspace: workspaceParam,
  },
  output: {
    schema: { type: 'object', additionalProperties: false, properties: {
      action: { type: 'string', required: true },
      // start and stop answer with the committed watch header; status answers
      // with one sampled row and list with many, all in the same vocabulary.
      watchRef: { type: 'string' },
      memberId: { type: 'string' },
      handle: { type: 'string' },
      intervalMinutes: { type: 'number' },
      stalledMinutes: { type: 'number' },
      watch: { type: 'object', additionalProperties: false, properties: watchRowProperties },
      watches: { type: 'array', items: { type: 'object', additionalProperties: false, properties: watchRowProperties } },
    } },
    render: (_args, value) => {
      if (value.action === 'start') {
        return [{ type: 'text', text: [
          `Committed — watching @${value.handle ?? ''} (${value.memberId ?? ''}) every ${value.intervalMinutes ?? 0} minute(s) with a ${value.stalledMinutes ?? 0}-minute stall threshold.`,
          `watchRef: ${value.watchRef ?? ''}`,
          'Notices arrive in your Inbox as Team Assistant messages when that Member changes state, stays in one state past the threshold, or changes the Tasks it holds.',
        ].join('\n') }]
      }
      if (value.action === 'stop') {
        return [{ type: 'text', text: [
          `Committed — stopped watching @${value.handle ?? ''} (${value.memberId ?? ''}); no further notices will be posted.`,
          `watchRef: ${value.watchRef ?? ''}`,
        ].join('\n') }]
      }
      if (value.action === 'status') {
        const row = value.watch
        return [{ type: 'text', text: row === undefined ? 'No watch sample is available.' : renderWatchRow(row).join('\n') }]
      }
      const watches = value.watches ?? []
      if (watches.length === 0) return [{ type: 'text', text: 'You hold no active watch in this Workspace. Place one with team_watch action=start memberRef=...' }]
      return [{ type: 'text', text: ['Your standing watches — current', ...watches.flatMap(row => renderWatchRow(row))].join('\n') }]
    },
  },
  async execute(args, exec) {
    const agent = exec.agent
    if (agent === undefined) throw new Error('team_watch requires an Agent session')
    const host = service(agent)
    const workspaceId = workspaceOf(args, agent)
    if (args.action === 'stop') {
      if (args.watchRef === undefined) throw new Error('team_watch action=stop requires watchRef')
      const result = await host.unwatchMemberForAgent(agent, { requestId: requestId(agent.id, exec.callId), workspaceId, watchRef: args.watchRef as AgentTeamMemberWatchRef })
      return { action: 'stop', watchRef: result.watchRef, memberId: result.memberId, handle: handleOfMember(host, result.memberId) }
    }
    if (args.action === 'status') {
      if (args.memberRef === undefined) throw new Error('team_watch action=status requires memberRef')
      const snapshot = await host.memberWatchSnapshotForAgent(agent, { workspaceId, memberId: args.memberRef as AgentTeamMemberId })
      return { action: 'status', watch: watchRowOf(snapshot) }
    }
    if (args.action === 'list') {
      const rows = []
      for (const watch of host.memberWatchesForAgent(agent, { workspaceId })) {
        try {
          rows.push(watchRowOf(await host.memberWatchSnapshotForAgent(agent, { workspaceId, memberId: watch.memberId })))
        } catch {
          // A Member that left the roster still holds its watch row: list it
          // plainly instead of dropping the watch from the leader's view.
          rows.push({ watchRef: watch.watchRef, memberId: watch.memberId, handle: watch.memberId, state: 'stopped', presence: 'unavailable',
            stateMinutes: 0, turns: 0, tasks: [], intervalMinutes: watch.intervalMinutes, stalledMinutes: watch.stalledMinutes })
        }
      }
      return { action: 'list', watches: rows }
    }
    if (args.memberRef === undefined) throw new Error('team_watch action=start requires memberRef')
    const result = await host.watchMemberForAgent(agent, {
      requestId: requestId(agent.id, exec.callId), workspaceId, memberId: args.memberRef as AgentTeamMemberId,
      ...(args.intervalMinutes === undefined ? {} : { intervalMinutes: args.intervalMinutes }),
      ...(args.stalledMinutes === undefined ? {} : { stalledMinutes: args.stalledMinutes }),
    })
    return { action: 'start', watchRef: result.watch.watchRef, memberId: result.watch.memberId,
      handle: handleOfMember(host, result.watch.memberId), intervalMinutes: result.watch.intervalMinutes, stalledMinutes: result.watch.stalledMinutes }
  },
})

const teamRate = defineTool({
  name: 'team_rate',
  description: 'Rate a fellow Member\'s capability from 1 (weakest) to 10 (strongest). Only the Team leader of the Workspace may rate, and never itself: the ledger refuses any other caller. action=set stores one whole-number score for an enabled Agent Member of your Workspace together with the reason it earned; action=clear returns the Member to unrated. The rating is one durable Member fact the Human and the automatic assessment (when the Human switched it on) also write, and team_view carries it on every Member row — consult it when you assign or reassign work, pair a weak score with more concrete instructions, and prefer your strongest-rated Members for the hardest Tasks.',
  parameters: {
    action: { type: 'string', required: true, enum: ['set', 'clear'] },
    memberRef: { type: 'string', required: true, description: "Full branded Member ref exactly as returned by Team tools, including the 'member:' prefix. An unambiguous abbreviation of the first 6+ UUID hex characters also resolves. The enabled Agent Member of your Workspace to rate; you cannot rate yourself." },
    score: { type: 'number', description: 'Whole number 1..10 for action=set: 10 is your strongest Member, 1 the weakest. Required for set, refused for clear.' },
    reason: { type: 'string', description: 'One line of why the Member earned this score; folded into the tool answer so the Human reads the judgement too.' },
    workspace: workspaceParam,
  },
  output: {
    schema: { type: 'object', additionalProperties: false, properties: {
      action: { type: 'string', required: true },
      memberId: { type: 'string', required: true },
      handle: { type: 'string', required: true },
      capabilityScore: { type: 'number' },
      reason: { type: 'string' },
    } },
    render: (_args, value) => {
      const score = value.capabilityScore === undefined ? 'unrated' : `${value.capabilityScore}/10`
      return [{ type: 'text', text: [
        `Committed — @${value.handle} (${value.memberId}) is now rated ${score}.`,
        ...(value.reason === undefined ? [] : [`Reason on record: ${value.reason}`]),
        'The rating rides the Member for assignment decisions; team_view shows it on the Member row.',
      ].join('\n') }]
    },
  },
  async execute(args, exec) {
    const agent = exec.agent
    if (agent === undefined) throw new Error('team_rate requires an Agent session')
    const host = service(agent)
    const workspaceId = workspaceOf(args, agent)
    if (args.memberRef === undefined) throw new Error('team_rate requires memberRef')
    if (args.action === 'set' && args.score === undefined) throw new Error('team_rate action=set requires score (1..10)')
    if (args.action === 'set' && (typeof args.score !== 'number' || !Number.isInteger(args.score) || args.score < 1 || args.score > 10)) {
      throw new Error('team_rate score must be a whole number from 1 to 10')
    }
    const member = await host.rateMemberForAgent(agent, {
      requestId: requestId(agent.id, exec.callId), workspaceId, memberId: args.memberRef as AgentTeamMemberId,
      ...(args.action === 'set' ? { score: args.score } : {}),
    })
    return { action: args.action, memberId: member.member.memberId, handle: member.member.handle,
      ...(member.member.capabilityScore === undefined ? {} : { capabilityScore: member.member.capabilityScore }),
      ...(args.reason === undefined ? {} : { reason: args.reason }) }
  },
})

/** The shared bounded job row, used by the single and list outputs alike. */
const jobRowProperties = {
  jobId: { type: 'string', required: true },
  name: { type: 'string', required: true },
  command: { type: 'string', required: true },
  status: { type: 'string', required: true },
  startedAt: { type: 'number', required: true },
  exitCode: { type: 'number' },
  ranSeconds: { type: 'number' },
  lastScriptMessage: { type: 'string' },
} as const

/** One job row as the tool renders it, newest state first. */
function renderJobRow(job: Record<string, unknown>): string[] {
  const status = String(job.status ?? 'running')
  const ran = job.ranSeconds === undefined ? '' : ` ran ${String(job.ranSeconds)}s`
  const exit = job.exitCode === undefined ? '' : ` exit ${String(job.exitCode)}`
  return [
    `- ${String(job.name ?? '')} (${String(job.jobId ?? '')}) — ${status}${exit}${ran}`,
    `  Command: ${String(job.command ?? '')}`,
    ...(job.lastScriptMessage === undefined ? [] : [`  Last report: ${String(job.lastScriptMessage)}`]),
  ]
}

const teamJob = defineTool({
  name: 'team_job',
  description: 'Run a long-lived command in the background and let Agent Team bring you back when it matters. start spawns the program (no shell is involved — pass bash or sh explicitly if you need one) with an optional name and cwd, and returns the jobRef plus, while the external gateway serves, the gatewayUrl and the one-time job token already exported to the child as AGENT_TEAM_JOB_TOKEN so the script can report progress with `node agent-team.mjs job message <text>` (or a direct POST to <gatewayUrl>/jobs/<jobRef>/message). Each report becomes an ordinary Message in your own voice in your Channel — teammates see it, and any @mention in it wakes exactly like normal Team traffic. When the process exits, the Host posts a completion notice (outcome, duration, last report, bounded output tail) into your Channel addressed to you, which wakes you to handle the result — you do not have to poll. status reads one job you own with its bounded output tail; list shows all your jobs and how many more you may start; cancel ends a running one. Jobs are per-Member and capped (a few live at once); they live in this Host process, so a Host restart ends them — long-lived work you must not lose belongs in a Task, not a job.',
  parameters: {
    action: { type: 'string', required: true, enum: ['start', 'status', 'list', 'cancel'] },
    jobRef: { type: 'string', description: "Full branded job ref exactly as team_job returned it, including the 'job:' prefix. Required for status and cancel; only the owning Member may read or cancel a job." },
    name: { type: 'string', description: 'Short Human-readable name for start, as notices and rows call the job (e.g. "nightly build").' },
    program: { type: 'string', description: 'start: the executable to run, e.g. "bash", "python3", "./scripts/nightly.sh". No shell parsing happens; pass a shell explicitly if you need pipelines.' },
    args: { type: 'array', items: { type: 'string' }, description: 'start: argument list for the program, passed verbatim without shell interpretation.' },
    cwd: { type: 'string', description: 'start: working directory for the command. Defaults to the Host process directory; pass your Workspace path to work where your Session does.' },
    workspace: workspaceParam,
  },
  output: {
    schema: { type: 'object', additionalProperties: false, properties: {
      action: { type: 'string', required: true },
      job: { type: 'object', additionalProperties: false, properties: jobRowProperties },
      jobs: { type: 'array', items: { type: 'object', additionalProperties: false, properties: jobRowProperties } },
      capacity: { type: 'number' },
      cancelled: { type: 'boolean' },
      gatewayUrl: { type: 'string' },
      messagingEnabled: { type: 'boolean' },
      outputTail: { type: 'string' },
    } },
    render: (_args, value) => {
      if (value.action === 'start') {
        const lines = [`Started background job ${value.job?.jobId ?? ''} — ${value.job?.name ?? ''} (${value.job?.command ?? ''}).`]
        if (value.messagingEnabled === true) {
          lines.push(`The script can report progress with: node agent-team.mjs job message "<text>" — it authenticates with AGENT_TEAM_JOB_TOKEN already in its environment, against ${value.gatewayUrl ?? 'the gateway'}.`)
        } else {
          lines.push('The external gateway is not serving, so the script cannot report in; you will still get the completion notice when it exits.')
        }
        lines.push('When the process exits you will be woken with a completion notice carrying the outcome and the output tail.')
        return [{ type: 'text', text: lines.join('\n') }]
      }
      if (value.action === 'cancel') {
        return [{ type: 'text', text: value.cancelled === true
          ? `Cancelled — job ${value.job?.jobId ?? ''} (${value.job?.name ?? ''}) is being ended; its completion notice follows.`
          : `Job ${value.job?.jobId ?? ''} had already ${value.job?.status ?? 'ended'}; nothing to cancel.` }]
      }
      if (value.action === 'status') {
        const tail = (value.outputTail ?? '').trim()
        return [{ type: 'text', text: [
          ...(value.job === undefined ? [] : renderJobRow(value.job)),
          tail === '' ? 'Output tail: (nothing captured yet)' : `Output tail:\n${tail}`,
        ].join('\n') }]
      }
      const jobs = value.jobs ?? []
      if (jobs.length === 0) return [{ type: 'text', text: `You have no background jobs. Start one with team_job action=start. Capacity: ${value.capacity ?? 0}.` }]
      return [{ type: 'text', text: [`Your background jobs — current (capacity left: ${value.capacity ?? 0})`, ...jobs.flatMap(renderJobRow)].join('\n') }]
    },
  },
  async execute(args, exec) {
    const agent = exec.agent
    if (agent === undefined) throw new Error('team_job requires an Agent session')
    const host = service(agent)
    const workspaceId = workspaceOf(args, agent)
    if (args.action === 'list') {
      const result = host.listJobsForAgent(agent, { workspaceId })
      return { action: 'list', jobs: [...result.jobs], capacity: result.capacity }
    }
    if (args.action === 'status') {
      if (args.jobRef === undefined) throw new Error('team_job action=status requires jobRef')
      const result = host.jobStatusForAgent(agent, { workspaceId, jobId: args.jobRef as never })
      return { action: 'status', job: result.job, outputTail: result.outputTail }
    }
    if (args.action === 'cancel') {
      if (args.jobRef === undefined) throw new Error('team_job action=cancel requires jobRef')
      const result = host.cancelJobForAgent(agent, { workspaceId, jobId: args.jobRef as never })
      return { action: 'cancel', job: result.job, cancelled: result.cancelled }
    }
    if (args.program === undefined || args.name === undefined) throw new Error('team_job action=start requires name and program')
    const result = await host.startJobForAgent(agent, {
      requestId: requestId(agent.id, exec.callId),
      workspaceId,
      name: args.name,
      program: args.program,
      ...(args.args === undefined ? {} : { args: args.args }),
      ...(args.cwd === undefined ? {} : { cwd: args.cwd }),
    })
    return { action: 'start', job: result.job, ...(result.gatewayUrl === undefined ? {} : { gatewayUrl: result.gatewayUrl }), messagingEnabled: result.messagingEnabled }
  },
})

const noMoreRemind = defineTool({
  name: 'no_more_remind',
  description: 'Stop the Host\'s periodic idle check-in for this Workspace. Call it only as the designated leader, after you have checked every unfinished Task/card and every unanswered or unhandled message or question — from Members, the Human, or external agents — in memory, history notes, the taskboard, and the task list, and finished the event/accident review plus the positive and negative notes or summary; or when the Human told you to stop. It changes no Team fact: new work and direct messages still wake Members normally.',
  parameters: {
    workspace: workspaceParam,
  },
  output: {
    schema: { type: 'object', additionalProperties: false, properties: {
      workspaceId: { type: 'string', required: true },
      stopped: { type: 'boolean', required: true },
    } },
    render: (_args, value) => [{ type: 'text', text: `Idle check-ins stopped for Workspace ${value.workspaceId}. New work and direct messages still wake the Team normally.` }],
  },
  async execute(args, exec) {
    const agent = exec.agent
    if (agent === undefined) throw new Error('no_more_remind requires an Agent session')
    const host = service(agent)
    const result = host.stopIdleRemindersForAgent(agent, { workspaceId: workspaceOf(args, agent) })
    return { workspaceId: result.workspaceId, stopped: result.stopped }
  },
})

const teamAssignGoal = defineTool({
  name: 'team_assign_goal',
  description: 'Assign a long-running goal to one of the Workspace\'s Members — Leader-only. A goal is a durable objective that the Host\'s goal-round driver continues the Member on across turns, automatically, until the Member completes or blocks it; it behaves exactly like a goal the Human assigned with /goal inside the Member\'s session. Use it when the Human or you decide a Member should own a multi-turn outcome end to end; the Member then tracks and completes the goal with its goal tools. One goal per Member at a time: an assignment is refused while the Member\'s current goal is still active, paused, or blocked. The Human can still assign or manage goals directly inside any Member session with /goal.',
  parameters: {
    memberRef: { type: 'string', required: true, description: "Full branded Member ref exactly as returned by Team tools, including the 'member:' prefix. The Member must be an enabled Agent Member of this Workspace." },
    objective: { type: 'string', required: true, description: 'The goal objective: one concrete, verifiable outcome the Member should work toward across turns.' },
    maxGoalRounds: { type: 'number', description: 'Optional cap on the automatic continuation rounds for this goal; omitted uses the deployment default.' },
    workspace: workspaceParam,
  },
  output: {
    schema: { type: 'object', additionalProperties: false, properties: {
      memberId: { type: 'string', required: true },
      goal: { type: 'object', required: true, additionalProperties: false, properties: {
        id: { type: 'string', required: true },
        revision: { type: 'number', required: true },
        objective: { type: 'string', required: true },
        phase: { type: 'string', required: true },
        maxGoalRounds: { type: 'number', required: true },
        activation: { type: 'string', required: true },
      } },
    } },
    render: (_args, value) => [{ type: 'text', text: `Assigned goal '${value.goal.id}' (revision ${value.goal.revision}, phase ${value.goal.phase}, ${value.goal.activation}) to Member ${value.memberId}. The Host's goal-round driver will continue the Member toward "${value.goal.objective}" automatically; the Member completes or blocks the goal with its goal tools.` }],
  },
  async execute(args, exec) {
    const agent = exec.agent
    if (agent === undefined) throw new Error('team_assign_goal requires an Agent session')
    const host = service(agent)
    const result = host.assignMemberGoalForAgent(agent, {
      workspaceId: workspaceOf(args, agent),
      memberRef: args.memberRef as AgentTeamMemberId,
      objective: args.objective,
      ...(args.maxGoalRounds === undefined ? {} : { maxGoalRounds: args.maxGoalRounds }),
    })
    return { memberId: result.memberId, goal: result.goal }
  },
})

const queueRow = (position: number, entry: { entryRef: string; taskRef: string; taskNumber: number; subject: string; note?: string; standing: string; addedBy: string }): string =>
  `${position}. ${entry.entryRef} · Task #${entry.taskNumber} "${entry.subject}" · ${entry.standing}${entry.note === undefined ? '' : ` — ${entry.note}`}`

const teamQueue = defineTool({
  name: 'team_queue',
  description: 'Read or manage a Member\'s private task queue — the ordered todo-list the Human and the Leader assign work through; you walk it top-down and the Host wakes you for the next entry when a hand-off or a release lands. list shows one Member\'s queue in execution order (pending / working / awaiting standings); without memberRef it is your own queue, and only the Leader may name another Member. assign, remove, modify, reorder, and reassign are Leader-only writes the ledger enforces: assign places work two ways — 1-6 open unclaimed Task refs (append, or insert at atIndex to rank them), or one freeform requirement text the Host mints into a real Task card atomically (an asTask start under your authority, landing in channelRef, defaulting to the first Channel you and the Member both joined); remove drops one pending entry; modify retunes one entry\'s note (omit note to clear it); reorder rewrites the whole pending order; reassign moves one pending entry to another Member\'s queue. You have no queue write of your own: never ask for one, and never re-derive priorities — if the queue looks wrong, tell the Leader. Before starting a new task, review your whole queue: propose merges or splits to the Leader and wait for confirmation before restructuring (splits become parentTaskRef sub-tasks you start with team_message).',
  parameters: {
    action: { type: 'string', required: true, enum: ['list', 'assign', 'remove', 'modify', 'reorder', 'reassign'] },
    memberRef: { type: 'string', description: "Full branded Member ref exactly as returned by Team tools, including the 'member:' prefix. list defaults to your own queue; a Leader names another Member to read or edit theirs. assign, remove, modify, reorder, and reassign require the queue-owning Member." },
    toMemberRef: { type: 'string', description: "reassign: the receiving Member — an enabled Agent Member of the Workspace that has joined the Task's Channel. Required for reassign." },
    taskRefs: { type: 'array', items: { type: 'string' }, description: "assign (refs form): open unclaimed Task refs (1-6), each exactly as Team tools returned them with the 'task:' prefix. Already-queued or started Tasks refuse." },
    text: { type: 'string', description: 'assign (text form): the requirement, research goal, or question to verify as one freeform string — pass this instead of taskRefs when no card exists. The Host creates the Task card atomically and queues it; a research goal is a real Task with the full lifecycle, never a lesser entry.' },
    channelRef: { type: 'string', description: "Full branded Channel ref exactly as returned by Team tools, including the 'channel:' prefix. assign text form: where the minted Task card lives. Defaults to the first Channel you and the target Member both joined." },
    note: { type: 'string', description: 'assign: one bounded note placed on every entry in this assignment (e.g. "unblock the release first"). modify: the replacement note; omit it to clear the entry\'s note.' },
    atIndex: { type: 'number', description: 'assign: zero-based insert position inside the target queue; omitted appends to the end. Queue position is execution order.' },
    entryRef: { type: 'string', description: "Full branded queue-entry ref exactly as team_queue list returned it, including the 'entry:' prefix. Required for remove and modify." },
    order: { type: 'array', items: { type: 'string' }, description: "reorder: the queue's full new order as entry refs — every current entry exactly once." },
    workspace: workspaceParam,
  },
  output: {
    schema: { type: 'object', additionalProperties: false, properties: {
      action: { type: 'string', required: true },
      kind: { type: 'string', required: true },
      memberId: { type: 'string' },
      toMemberId: { type: 'string' },
      reason: { type: 'string' },
      entries: { type: 'array', required: true, items: { type: 'object', additionalProperties: false, properties: {
        entryRef: { type: 'string', required: true }, taskRef: { type: 'string', required: true }, taskNumber: { type: 'number', required: true },
        subject: { type: 'string', required: true }, note: { type: 'string' }, standing: { type: 'string', required: true }, addedBy: { type: 'string', required: true },
      } } },
    } },
    // A queue reads like a checklist: numbered execution order, one standing
    // word per entry, the note inline. Writes answer with the resulting queue
    // so the Leader sees the ranking it just made without a second call.
    render: (_args, value) => {
      if (value.kind === 'refused') {
        return [{ type: 'text', text: [`Queue ${value.action} refused.`, value.reason ?? '', 'Fix the named condition (a started entry, a missing Channel membership, an already-queued Task) and retry, or hand the change to the Human.'].filter(line => line !== '').join('\n') }]
      }
      const entries = value.entries ?? []
      const rows = entries.map((entry, index) => queueRow(index + 1, entry))
      if (value.action === 'list') {
        const owner = value.memberId === undefined ? 'your' : 'the named Member\'s'
        return [{ type: 'text', text: entries.length === 0
          ? [`${owner.charAt(0).toUpperCase()}${owner.slice(1)} task queue is empty.`, 'The Human or the Leader places work here with team_queue assign; you never queue yourself.'].join('\n')
          : [`Task queue (${owner.trim()}s) — execution order, top is next:`, ...rows].join('\n') }]
      }
      return [{ type: 'text', text: [
        `Committed — queue ${value.action}.`,
        ...rows,
        'Assignments wake the Member with the routing notice; order and priorities stay a Leader or Human decision.',
      ].join('\n') }]
    },
  },
  async execute(args, exec) {
    const agent = exec.agent
    if (agent === undefined) throw new Error('team_queue requires an Agent session')
    const host = service(agent)
    const workspaceId = workspaceOf(args, agent)
    const parseEntryRefs = (refs: readonly string[] | undefined) => (refs ?? []).map(ref => ref as AgentTeamQueueEntryRef)
    try {
      if (args.action === 'list') {
        const entries = host.queueForAgent(agent, { workspaceId, ...(args.memberRef === undefined ? {} : { memberId: args.memberRef as AgentTeamMemberId }) })
        return { action: 'list', kind: 'listed', ...(args.memberRef === undefined ? {} : { memberId: args.memberRef }), entries: entries.map(queueEntryView) }
      }
      if (args.memberRef === undefined) throw new Error(`team_queue ${args.action} requires the queue-owning Member (memberRef)`)
      const memberId = args.memberRef as AgentTeamMemberId
      if (args.action === 'assign') {
        if (args.text === undefined && (args.taskRefs === undefined || args.taskRefs.length === 0)) {
          throw new Error('team_queue assign requires taskRefs or a freeform text')
        }
        if (args.text !== undefined && args.taskRefs !== undefined && args.taskRefs.length > 0) {
          throw new Error('team_queue assign takes taskRefs or text, not both')
        }
        if (args.text !== undefined) {
          // Text form: mint the card first (an ordinary asTask start under the
          // Leader's own authority — the same power team_message already
          // grants), then queue the minted ref. Two durable operations; if
          // the queueing refuses, the card stays on the board to retry from.
          const body = args.text.trim()
          if (body === '') throw new Error('team_queue assign text must not be blank')
          const channelRef = await assignmentChannelFor(host, agent, workspaceId, memberId, args.channelRef)
          const created = await host.sendMessageForAgent(agent, { requestId: requestId(agent.id, exec.callId),
            workspaceId, channelRef, body, asTask: true })
          if (created.kind !== 'committed' || created.task === undefined) {
            throw new Error('the asTask start committed without a Task overlay; nothing was queued')
          }
          const result = await host.queueAssignForAgent(agent, { requestId: requestId(agent.id, exec.callId), workspaceId, memberId,
            items: [{ taskRef: created.task.taskRef, ...(args.note === undefined ? {} : { note: args.note }) }] })
          return { action: 'assign', kind: 'committed', memberId, entries: result.queue.map(queueEntryView) }
        }
        const result = await host.queueAssignForAgent(agent, { requestId: requestId(agent.id, exec.callId), workspaceId, memberId,
          items: args.taskRefs!.map(taskRef => ({ taskRef: taskRef as AgentTeamTaskRef, ...(args.note === undefined ? {} : { note: args.note }) })),
          ...(args.atIndex === undefined ? {} : { atIndex: args.atIndex }) })
        return { action: 'assign', kind: 'committed', memberId, entries: result.queue.map(queueEntryView) }
      }
      if (args.action === 'remove') {
        if (args.entryRef === undefined) throw new Error('team_queue remove requires entryRef')
        const result = await host.queueAmendForAgent(agent, { requestId: requestId(agent.id, exec.callId), workspaceId, memberId, action: 'remove', entryRef: args.entryRef as AgentTeamQueueEntryRef })
        return { action: 'remove', kind: 'committed', memberId, entries: result.queue.map(queueEntryView) }
      }
      if (args.action === 'modify') {
        if (args.entryRef === undefined) throw new Error('team_queue modify requires entryRef')
        const result = await host.queueAmendForAgent(agent, { requestId: requestId(agent.id, exec.callId), workspaceId, memberId, action: 'modify',
          entryRef: args.entryRef as AgentTeamQueueEntryRef, ...(args.note === undefined ? {} : { note: args.note }) })
        return { action: 'modify', kind: 'committed', memberId, entries: result.queue.map(queueEntryView) }
      }
      if (args.action === 'reorder') {
        if (args.order === undefined || args.order.length === 0) throw new Error('team_queue reorder requires the full new order (order)')
        const result = await host.queueAmendForAgent(agent, { requestId: requestId(agent.id, exec.callId), workspaceId, memberId, action: 'reorder', order: parseEntryRefs(args.order) })
        return { action: 'reorder', kind: 'committed', memberId, entries: result.queue.map(queueEntryView) }
      }
      if (args.toMemberRef === undefined) throw new Error('team_queue reassign requires the receiving Member (toMemberRef)')
      if (args.entryRef === undefined) throw new Error('team_queue reassign requires entryRef')
      const result = await host.queueReassignForAgent(agent, { requestId: requestId(agent.id, exec.callId), workspaceId,
        entryRef: args.entryRef as AgentTeamQueueEntryRef, fromMemberId: memberId, toMemberId: args.toMemberRef as AgentTeamMemberId })
      return { action: 'reassign', kind: 'committed', memberId, toMemberId: result.toMemberId, entries: result.toQueue.map(queueEntryView) }
    } catch (error) {
      return { action: args.action, kind: 'refused', ...(args.memberRef === undefined ? {} : { memberId: args.memberRef }),
        reason: error instanceof Error ? error.message : String(error), entries: [] }
    }
  },
})

function topicSubscriptionView(subscription: AgentTeamTopicSubscription) {
  return {
    memberId: subscription.memberId,
    handle: subscription.handle,
    topic: subscription.topic,
    description: subscription.description,
    subscribedAt: subscription.subscribedAt,
    updatedAt: subscription.updatedAt,
  }
}

function topicBroadcastView(broadcast: AgentTeamTopicBroadcast) {
  return {
    broadcastId: broadcast.broadcastId,
    sequence: broadcast.sequence,
    occurredAt: broadcast.occurredAt,
    sourceWorkspaceId: broadcast.sourceWorkspaceId,
    publisherMemberId: broadcast.publisherMemberId,
    topic: broadcast.topic,
    body: broadcast.body,
    recipientMemberIds: [...broadcast.recipientMemberIds],
  }
}

const topicSubscriptionProperties = {
  memberId: { type: 'string', required: true },
  handle: { type: 'string', required: true },
  topic: { type: 'string', required: true },
  description: { type: 'string', required: true },
  subscribedAt: { type: 'string', required: true },
  updatedAt: { type: 'string', required: true },
} as const

const topicBroadcastProperties = {
  broadcastId: { type: 'string', required: true },
  sequence: { type: 'integer', required: true },
  occurredAt: { type: 'string', required: true },
  sourceWorkspaceId: { type: 'string', required: true },
  publisherMemberId: { type: 'string', required: true },
  topic: { type: 'string', required: true },
  body: { type: 'string', required: true },
  recipientMemberIds: { type: 'array', required: true, items: { type: 'string' } },
} as const

const topicActionFields = {
  list: ['action', 'cursor', 'limit'],
  sub: ['action', 'topic', 'description'],
  unsub: ['action', 'topic'],
  pub: ['action', 'workspace', 'topic', 'body'],
  poll: ['action', 'after', 'limit'],
  ack: ['action', 'throughSequence'],
} as const

type TopicAction = keyof typeof topicActionFields

function assertTopicActionFields(action: TopicAction, args: object): void {
  const allowed = topicActionFields[action] as readonly string[]
  for (const field of Object.keys(args)) {
    if (!allowed.includes(field)) throw new Error(`team_topic action=${action} does not accept ${field}`)
  }
}

const teamTopic = defineTool({
  name: 'team_topic',
  description: 'Use global public Topics to publish or subscribe across every Workspace without joining the publisher\'s Workspace. action=list inspects Topics, current subscriber identities and descriptions, and the latest broadcast; list changes nothing. action=sub opts your Member into one Topic globally (description required) and updates an existing subscription; action=unsub stops future delivery without deleting earlier broadcasts. action=pub publishes from one Workspace you participate in to the enabled or suspended Members subscribed at that instant, including stopped subscribers in your own and other Workspaces; inactive, archived, or removed Members are excluded. workspace is required when you participate in more than one. action=poll reads your durable at-least-once event stream after a sequence; action=ack advances only your Member cursor through a sequence you received. New subscriptions do not backfill old broadcasts. Delivery is readable even while offline, suspended, stopped, or after a failed wakeup, but model execution is not guaranteed; wakeup or poll tells you to poll, never carries the body.',
  parameters: {
    action: { type: 'string', required: true, enum: ['list', 'sub', 'unsub', 'pub', 'poll', 'ack'] },
    topic: { type: 'string', description: 'Public Topic name: lowercase dot- or hyphen-separated segments. Required for sub, unsub, and pub.' },
    description: { type: 'string', description: 'sub: what your Member will do with broadcasts on this Topic (required).' },
    workspace: workspaceParam,
    body: { type: 'string', description: 'pub: plain-text public broadcast body (required).' },
    cursor: { type: 'string', description: 'list: opaque nextCursor returned by the previous page.' },
    after: { type: 'integer', description: 'poll: return events after this sequence; omitted resumes from your durable ack cursor.' },
    limit: { type: 'integer', description: 'list or poll: page size 1..100, default 50.' },
    throughSequence: { type: 'integer', description: 'ack: highest event sequence you have handled.' },
  },
  output: {
    schema: { type: 'object', additionalProperties: false, properties: {
      action: { type: 'string', required: true },
      items: { type: 'array', items: { type: 'object', additionalProperties: false, properties: {
        topic: { type: 'string', required: true },
        subscriptions: { type: 'array', required: true, items: { type: 'object', additionalProperties: false, properties: topicSubscriptionProperties } },
        latestBroadcast: { type: 'object', additionalProperties: false, properties: topicBroadcastProperties },
      } } },
      nextCursor: { oneOf: [{ type: 'string' }, { type: 'integer' }] },
      subscription: { type: 'object', additionalProperties: false, properties: topicSubscriptionProperties },
      memberId: { type: 'string' },
      topic: { type: 'string' },
      active: { type: 'boolean' },
      broadcast: { type: 'object', additionalProperties: false, properties: topicBroadcastProperties },
      broadcastId: { type: 'string' },
      sequence: { type: 'integer' },
      recipientCount: { type: 'integer' },
      cursor: { type: 'integer' },
      events: { type: 'array', items: { type: 'object', additionalProperties: false, properties: {
        cursor: { type: 'integer', required: true },
        broadcast: { type: 'object', required: true, additionalProperties: false, properties: topicBroadcastProperties },
      } } },
      hasMore: { type: 'boolean' },
      throughSequence: { type: 'integer' },
    } },
    render: (_args, value) => {
      if (value.action === 'list') {
        const items = value.items ?? []
        if (items.length === 0) return [{ type: 'text', text: 'No public Topics exist yet. Subscribe with team_topic action=sub topic=... description=...; publishing creates the Topic.' }]
        return [{ type: 'text', text: [
          'Public Topics — global across Workspaces',
          ...items.flatMap(item => [
            item.topic,
            ...item.subscriptions.map(subscription => `  @${subscription.handle} (${subscription.memberId}) — ${subscription.description}`),
            ...(item.latestBroadcast === undefined ? [] : [`  latest broadcast: sequence ${item.latestBroadcast.sequence} · ${item.latestBroadcast.broadcastId}`]),
          ]),
          ...(value.nextCursor === undefined ? [] : [`nextCursor: ${String(value.nextCursor)}`]),
          'Listing changes no subscription. Use action=sub or action=unsub to change your own opt-in.',
        ].join('\n') }]
      }
      if (value.action === 'sub') {
        const subscription = value.subscription
        return [{ type: 'text', text: subscription === undefined
          ? 'Subscription result unavailable.'
          : [`Subscribed to ${subscription.topic} — @${subscription.handle} (${subscription.memberId})`, `Description: ${subscription.description}`, 'This opt-in is global and receives only future broadcasts. Poll with team_topic action=poll.'].join('\n') }]
      }
      if (value.action === 'unsub') {
        return [{ type: 'text', text: value.active === false
          ? `Unsubscribed from ${value.topic ?? ''}; earlier deliveries remain readable.`
          : `Subscription to ${value.topic ?? ''} is active.` }]
      }
      if (value.action === 'pub') {
        return [{ type: 'text', text: [
          `Published ${value.broadcast?.topic ?? value.topic ?? ''} — ${value.broadcastId ?? value.broadcast?.broadcastId ?? ''} · sequence ${value.sequence ?? value.broadcast?.sequence ?? 0} · ${value.recipientCount ?? value.broadcast?.recipientMemberIds.length ?? 0} recipient(s).`,
          'The recipient snapshot is durable. Delivery does not guarantee that a model executes now.',
        ].join('\n') }]
      }
      if (value.action === 'poll') {
        const events = value.events ?? []
        const lastSequence = events.length === 0 ? undefined : events[events.length - 1]!.cursor
        return [{ type: 'text', text: [
          events.length === 0 ? 'No Topic events at this cursor.' : 'Topic events — durable at-least-once readable delivery',
          ...events.map(event => [
            `${event.broadcast.topic} · sequence ${event.broadcast.sequence} · ${event.broadcast.broadcastId}`,
            `Publisher: ${event.broadcast.publisherMemberId} · source Workspace: ${event.broadcast.sourceWorkspaceId} · occurred: ${formatTeamTimestamp(event.broadcast.occurredAt)}`,
            `Body:\n${event.broadcast.body}`,
          ].join('\n')),
          `cursor: ${value.cursor ?? 0}${value.nextCursor === undefined ? '' : ` · nextCursor: ${value.nextCursor}`} · hasMore: ${value.hasMore === true ? 'true' : 'false'}`,
          lastSequence === undefined
            ? 'Delivery is at-least-once readable; no event is available to acknowledge.'
            : `After handling these events, call team_topic action=ack throughSequence=${lastSequence}. Delivery is at-least-once; wakeup does not guarantee model execution.`,
        ].join('\n') }]
      }
      return [{ type: 'text', text: `Acknowledged your Topic cursor through sequence ${value.throughSequence ?? 0}.` }]
    },
  },
  async execute(args, exec) {
    const agent = exec.agent
    if (agent === undefined) throw new Error('team_topic requires an Agent session')
    const action = args.action as TopicAction
    assertTopicActionFields(action, args)
    const host = service(agent)
    const id = requestId(agent.id, exec.callId)
    if (action === 'list') {
      const result = host.topicsForAgent(agent, {
        ...(args.cursor === undefined ? {} : { cursor: args.cursor }),
        ...(args.limit === undefined ? {} : { limit: args.limit }),
      })
      return { action, items: result.items.map(item => ({
        topic: item.topic,
        subscriptions: item.subscriptions.map(topicSubscriptionView),
        ...(item.latestBroadcast === undefined ? {} : { latestBroadcast: topicBroadcastView(item.latestBroadcast) }),
      })), ...(result.nextCursor === undefined ? {} : { nextCursor: result.nextCursor }) }
    }
    if (action === 'sub') {
      if (args.topic === undefined) throw new Error('team_topic action=sub requires topic')
      if (args.description === undefined) throw new Error('team_topic action=sub requires description')
      const result = await host.subscribeTopicForAgent(agent, { requestId: id, topic: args.topic as AgentTeamTopicName, description: args.description })
      return { action, subscription: topicSubscriptionView(result.subscription), active: result.active }
    }
    if (action === 'unsub') {
      if (args.topic === undefined) throw new Error('team_topic action=unsub requires topic')
      const result = await host.unsubscribeTopicForAgent(agent, { requestId: id, topic: args.topic as AgentTeamTopicName })
      return { action, memberId: result.memberId, topic: result.topic, active: result.active }
    }
    if (action === 'pub') {
      if (args.topic === undefined) throw new Error('team_topic action=pub requires topic')
      if (args.body === undefined) throw new Error('team_topic action=pub requires body')
      const result = await host.publishTopicForAgent(agent, { requestId: id, workspaceId: workspaceOf(args, agent), topic: args.topic as AgentTeamTopicName, body: args.body })
      return { action, broadcast: topicBroadcastView(result.broadcast), broadcastId: result.broadcast.broadcastId,
        sequence: result.broadcast.sequence, recipientCount: result.recipientCount }
    }
    if (action === 'poll') {
      const result = host.pollTopicEventsForAgent(agent, {
        ...(args.after === undefined ? {} : { after: args.after }),
        ...(args.limit === undefined ? {} : { limit: args.limit }),
      })
      return { action, cursor: result.cursor, events: result.events.map(event => ({ cursor: event.cursor, broadcast: topicBroadcastView(event.broadcast) })),
        hasMore: result.hasMore, ...(result.nextCursor === undefined ? {} : { nextCursor: result.nextCursor }) }
    }
    if (args.throughSequence === undefined) throw new Error('team_topic action=ack requires throughSequence')
    const result = await host.ackTopicEventsForAgent(agent, { requestId: id, throughSequence: args.throughSequence })
    return { action, throughSequence: result.throughSequence }
  },
})

export function apply(ctx: Context): void {
  ctx.tools.register(teamInbox)
  ctx.tools.register(teamThread)
  ctx.tools.register(teamMessage)
  ctx.tools.register(teamSetStatus)
  ctx.tools.register(teamAgreeAgentFree)
  ctx.tools.register(teamClaim)
  ctx.tools.register(teamQueue)
  ctx.tools.register(teamTopic)
  ctx.tools.register(teamView)
  ctx.tools.register(teamRate)
  ctx.tools.register(teamSupervise)
  ctx.tools.register(teamWatch)
  ctx.tools.register(teamJob)
  ctx.tools.register(noMoreRemind)
  ctx.tools.register(teamAssignGoal)
  registerContextTools(ctx)
}
