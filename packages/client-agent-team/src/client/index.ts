import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type { ISessions } from '@deepseek-ai/dsh-api-session-controller/client'
import type {
  AgentTeamAddMemberRequest,
  AgentTeamArchiveChannelRequest,
  AgentTeamArchiveMemberRequest,
  AgentTeamClientMemberStatus,
  AgentTeamInboxRequest,
  AgentTeamMessageCenterRequest,
  AgentTeamTopicBroadcastsRequest,
  AgentTeamTopicListRequest,
  AgentTeamTopicRevokeSubscriptionRequest,
  AgentTeamSendMessageRequest,
  AgentTeamSummarizeThreadRequest,
  AgentTeamStartThreadRetroRequest,
  AgentTeamThreadHistoryRequest,
  AgentTeamThreadObservationsRequest,
  AgentTeamThreadFavoriteSetRequest,
  AgentTeamThreadFavoritesRequest,
  AgentTeamThreadReadRequest,
  AgentTeamCreateChannelRequest,
  AgentTeamGetAttachmentRequest,
  AgentTeamJoinWorkspaceRequest,
  AgentTeamLeaveWorkspaceRequest,
  AgentTeamJoinChannelRequest,
  AgentTeamMembersRequest,
  AgentTeamMemberPromptViewRequest,
  AgentTeamPromoteThreadRequest,
  AgentTeamPutAttachmentRequest,
  AgentTeamRecoverMemberRequest,
  AgentTeamChangeMemberStopStateRequest,
  AgentTeamClearMemberContextRequest,
  AgentTeamCompactMemberContextRequest,
  AgentTeamMemberSessionsRequest,
  AgentTeamMemberSessionTranscriptRequest,
  AgentTeamExternalContextRequest,
  AgentTeamCurateMemberPromptRequest,
  AgentTeamDiagnoseMemberRequest,
  AgentTeamRemoveChannelMemberRequest,
  AgentTeamReplyRequest,
  AgentTeamEditMessageRequest,
  AgentTeamRecallMessageRequest,
  AgentTeamResolveTaskRefsRequest,
  AgentTeamResolveThreadRefsRequest,
  AgentTeamTaskRequest,
  AgentTeamTasksBatchRequest,
  AgentTeamTasksRequest,
  AgentTeamMemberFreeDecideRequest,
  AgentTeamUpdateChannelRequest,
  AgentTeamUpdateMemberRequest,
  AgentTeamDecisionModelProfileId,
  AgentTeamDecisionModelProfileInput,
  AgentTeamDecisionModelProfilesView,
  AgentTeamModelSelection,
  AgentTeamViewRequest,
} from '@grantyuan/dsh-crew/types'
import agentTeamRemote from '@grantyuan/dsh-crew/remote'
import type {} from '@deepseek-ai/dsh-client-connection/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings-general/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import { HumanSettingsSection } from './HumanSettingsSection.tsx'
import { DecisionModelSettingsSection } from './DecisionModelSettings.tsx'
import { TeamHumanIdentity } from './human-identity.ts'
import { TeamEnvironmentCheck } from './environment-check.ts'
import { bytesToBase64 } from './attachment-preview.ts'
import { faceOfSnapshot, TeamNavigation } from './navigation.ts'
import { TeamChangeStream, TeamReadStream, type TeamChangeListener, type TeamChangeScope } from './team-changes.ts'
import { TeamDraftStore } from './drafts.ts'
import { TeamFooterAction } from './TeamFooterAction.tsx'
import { TeamMembersAction } from './TeamMembersAction.tsx'
import { TeamHumanToast } from './TeamHumanToast.tsx'
import { openTeamTabFor, withTeamSidebarTabs } from './team-tab-open.ts'
import { TeamSidebarTabBody } from './TeamSidebarTabBody.tsx'
import { TeamSidebarTabTitle } from './TeamSidebarTabTitle.tsx'
import { TEAM_TAB_IDS, TEAM_TITLE_IDS, teamTabDefinitions } from './team-tab-types.ts'
import { TeamTabCarryOver } from './team-tab-carryover.ts'
import { TeamWorkspaceBrowser } from './TeamWorkspaceBrowser.tsx'
import { en, zh, type TeamKey } from './locales.ts'

export type { TeamMode, TeamNavigationActions, TeamNavigationSnapshot } from './navigation.ts'
export type { TeamKey } from './locales.ts'
export { faceOfSnapshot, type TeamTabFace, type TeamTabFaceKind, TeamNavigation } from './navigation.ts'

const NS = 'team'

export const inject = [
  'slots', 'workspaces', 'locale', 'remote', 'remote.models', 'sessions', 'connection', 'conversation', 'uiWorkspace', 'sidebarRightTabs', 'sidebarRight',
]

/**
 * 0.1.7 moved the conversation selection into the workspace service: the
 * rendered session is the one holding its `mainView` reference (the shipped
 * consumers read the same projection), so the Team client reads the selection
 * through retention instead of a service-owned `current`.
 */
function currentMainSessionId(ctx: ClientContext): AgentTeamClientMemberStatus['member']['sessionId'] | undefined {
  const sessions = ctx.sessions as unknown as ISessions
  return Object.values(sessions.list.getSnapshot().byId)
    .find(session => (session.retainedBy.mainView ?? 0) > 0)?.id
}

/**
 * Session ids this client opened as Member views, per client instance. The
 * 0.1.7 workspace service exposes no clear, so a dead return target leaves
 * the departed Member selection in place; excluding Member sessions from the
 * next capture keeps that stale selection from becoming a false return
 * target.
 */
const openedMemberSessions = new WeakMap<ClientContext, Set<string>>()

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    team: TeamKey
  }
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    teamNavigation: TeamNavigation
    teamDrafts: TeamDraftStore
  }
}

function registerModeShadow<T extends object>(
  ctx: ClientContext,
  navigation: TeamNavigation,
  name: 'sidebar.workspaces' | 'sidebar.settings',
  component: T,
  inject: () => Record<string, unknown>,
): void {
  ctx.slots.inject(name, () => {
    let dispose: (() => void) | undefined
    const reconcile = (): void => {
      // Team mode owns its two seats outright. The frame's center stays the
      // shipped conversation seat — the Human's session, or an embedded
      // Member's — and the right column stays the shipped Sidebar: the Team
      // pages live in its tabs.
      const active = navigation.getSnapshot().mode === 'team'
      if (active && dispose === undefined) {
        dispose = ctx.slots.register({
          name,
          priority: -100,
          locale: NS,
          inject,
        } as never, component as never)
      } else if (!active && dispose !== undefined) {
        dispose()
        dispose = undefined
      }
    }
    const unsubscribe = navigation.subscribe(reconcile)
    reconcile()
    return () => {
      unsubscribe()
      dispose?.()
      dispose = undefined
    }
  })
}

function applyUi(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'agent-team: dictionaries')

  const navigation = new TeamNavigation()
  const disposeNavigation = ctx.reflect.provide('teamNavigation', navigation)
  const drafts = new TeamDraftStore()
  const disposeDrafts = ctx.reflect.provide('teamDrafts', drafts)
  // The Human's own identity: one projection every seat reads, refreshed once
  // after a profile write so a rename reaches the timeline and the member refs
  // without a reload. Reads are demand-driven — the first seat that subscribes
  // starts the read. The profile page writes back through the Team Remote, so
  // the Client never names the Host's own profile entry.
  const humanIdentity = new TeamHumanIdentity({
    loadProfile: () => ctx.remote.agentTeam.humanProfile({}),
    loadAvatarUrl: async (avatarRef: string) => {
      // Avatar bytes ride the dedicated avatar Remote (never the TTL-bound
      // attachment cache); a data URL is what an `<img>` seat can show directly.
      const result = await ctx.remote.agentTeam.getHumanAvatar({ avatarRef })
      if (!result.ok || !result.value.mediaType.startsWith('image/')) return null
      return `data:${result.value.mediaType};base64,${result.value.bytesBase64}`
    },
  })
  // The local environment check: a fact about this installation rather than
  // about the Human, so it is its own projection and never a field of the
  // identity above. Read once, on the first subscriber, and never written back.
  const environment = new TeamEnvironmentCheck({
    loadEnvironment: () => ctx.remote.agentTeam.environment({}),
  })
  ctx.effect(() => () => {
    navigation.dispose()
    drafts.dispose()
    humanIdentity.dispose()
    environment.dispose()
    void disposeNavigation()
    void disposeDrafts()
  }, 'agent-team: navigation service')

  // Embedding a Member's conversation selects its Session through the shipped
  // workspace service. The return target is captured on first entry only —
  // switching between Member Sessions keeps pointing at the Human's original
  // session — and each departed Member session is remembered (runtime-only) so
  // the next Team entry can reopen the conversation the Human last had open.
  /**
   * The right column itself must not move when a Member takes the main seat.
   * The shipped Sidebar keeps one layout per Session and a Session's surface
   * starts collapsed, so the swap would otherwise collapse a column the Human
   * holds open (and seed nothing inside it). Only the conversation's own tabs
   * — the files opened through it, its subagent views — follow the Member;
   * the held open state is carried onto the arriving surface, and a closed
   * column stays closed. The restore waits one frame past the swap's commit:
   * the arriving seat adopts its Sidebar store during that commit, and the
   * write refuses (and the read answers collapsed) until then.
   */
  const holdSidebarRightAcrossMemberSwap = (heldOpen: boolean): void => {
    // A plain environment (wiring tests run outside a browser) has no frame
    // clock; a timer stands in, and the write itself stays the readiness check.
    const schedule = (fn: () => void): void => {
      if (typeof requestAnimationFrame === 'function') requestAnimationFrame(fn)
      else setTimeout(fn, 16)
    }
    const step = (attempts: number): void => {
      if (attempts <= 0) return
      schedule(() => {
        try {
          if (ctx.sidebarRight.isExpanded() !== heldOpen) ctx.sidebarRight.toggleExpanded()
        } catch {
          // The arriving seat has not adopted its store yet; try the next frame.
          step(attempts - 1)
        }
      })
    }
    step(10)
  }

  let lastMemberSessionId: AgentTeamClientMemberStatus['member']['sessionId'] | undefined
  const openMemberSessionImpl = (sessionId: AgentTeamClientMemberStatus['member']['sessionId']): void => {
    const snapshot = navigation.getSnapshot()
    const current = currentMainSessionId(ctx)
    const memberSessions = openedMemberSessions.get(ctx) ?? new Set<string>()
    openedMemberSessions.set(ctx, memberSessions)
    memberSessions.add(sessionId)
    const returnTo = snapshot.memberSessionId === undefined && current !== undefined && current !== sessionId && !memberSessions.has(current) ? current : undefined
    // A wiring state without a full Sidebar face (the shipped commands throw
    // there too) has no column state to hold; the restore tolerates it the
    // same way.
    let heldOpen = false
    try { heldOpen = ctx.sidebarRight.isExpanded() } catch { /* no Sidebar face mounted */ }
    navigation.actions().enterMemberSession(sessionId, returnTo)
    ctx.uiWorkspace.openSession(sessionId)
    holdSidebarRightAcrossMemberSwap(heldOpen)
  }

  // The one restore owner: leaving an embedded Member Session view must
  // rebind the underlying selection, or the departed Member session stays the
  // workspace service's `mainView` retention into the next Member entry's
  // return-target capture. Takeover is conditional — only when the selection
  // still IS the departed Member session — so a selection someone else made
  // in the meantime survives. A dead return target keeps the departed
  // selection: 0.1.7 exposes no public clear, and the retention is inert
  // behind the Team seat until the next open.
  ctx.effect(() => {
    let previous = navigation.getSnapshot()
    const restore = (): void => {
      const snapshot = navigation.getSnapshot()
      const departed = previous.memberSessionId
      const returnTo = previous.returnToSessionId
      previous = snapshot
      if (departed === undefined || snapshot.memberSessionId !== undefined) return
      lastMemberSessionId = departed
      if (currentMainSessionId(ctx) !== departed) return
      if (returnTo !== undefined && (ctx.sessions as unknown as ISessions).list.getSnapshot().byId[returnTo] !== undefined) ctx.uiWorkspace.openSession(returnTo)
    }
    const unsubscribe = navigation.subscribe(restore)
    return () => {
      unsubscribe()
      restore()
    }
  }, 'agent-team: member session restore')

  // The last Team page the Human clicked comes back on the next Team entry.
  // The durable faces ride the navigation snapshot; the one runtime-only face —
  // the embedded Member conversation — is remembered here and reopened only
  // when that Session still exists, so a renewed or removed Member simply
  // leaves the underlying face in the seat.
  ctx.effect(() => {
    let previous = navigation.getSnapshot()
    const reenter = (): void => {
      const snapshot = navigation.getSnapshot()
      const wasTeam = previous.mode === 'team'
      previous = snapshot
      if (wasTeam || snapshot.mode !== 'team' || snapshot.memberSessionId !== undefined) return
      const last = lastMemberSessionId
      if (last === undefined) return
      lastMemberSessionId = undefined
      if ((ctx.sessions as unknown as ISessions).list.getSnapshot().byId[last] === undefined) return
      openMemberSessionImpl(last)
    }
    const unsubscribe = navigation.subscribe(reenter)
    return () => {
      unsubscribe()
    }
  }, 'agent-team: member conversation reentry')

  const changes = new TeamChangeStream(ctx.remote)
  ctx.effect(() => () => changes.dispose(), 'agent-team: change subscriptions')
  // The Harness resumes a live generation across reconnects, but a stream that
  // already ended for good is this layer's to rebuild — and a new Host generation
  // is the one moment the scope it was waiting for can be there again.
  ctx.on('connection/reset', () => { changes.recover() })
  const reads = new TeamReadStream()

  const loadMemberGroups = async () => {
    const workspaces = ctx.workspaces.list.getSnapshot().items
    const groups = await Promise.all(workspaces.map(async workspace => {
      const result = await ctx.remote.agentTeam.members({ workspaceId: workspace.workspaceId })
      if (!result.ok) throw new Error(result.error.message)
      // The members modal is a listing surface: archived Members are hidden
      // everywhere, and removed (inactive) ones never belong in a roster.
      const members = result.value.filter(status => status.member.state !== 'inactive' && status.member.state !== 'archived')
      return { workspaceId: workspace.workspaceId, workspaceTitle: workspace.title, members }
    }))
    return groups.filter(group => group.members.length > 0)
  }

  // Remote bindings shared by every Team seat; the sidebar tab bodies extend
  // them with the Thread-level writes the pages carry.
  const sharedRemotes = {
    loadChannels: (request: AgentTeamViewRequest) => ctx.remote.agentTeam.view(request),
    loadInbox: (request: AgentTeamInboxRequest) => ctx.remote.agentTeam.inbox(request),
    loadTasks: (request: AgentTeamTasksRequest) => ctx.remote.agentTeam.tasks(request),
    loadMessageCenter: (request: AgentTeamMessageCenterRequest) => ctx.remote.agentTeam.messageCenter(request),
    topics: (request: AgentTeamTopicListRequest) => ctx.remote.agentTeam.topics(request),
    topicBroadcasts: (request: AgentTeamTopicBroadcastsRequest) => ctx.remote.agentTeam.topicBroadcasts(request),
    revokeTopicSubscription: (request: AgentTeamTopicRevokeSubscriptionRequest) => ctx.remote.agentTeam.revokeTopicSubscription(request),
    subscribeReads: (listener: () => void) => reads.subscribe(listener),
    subscribeChanges: (scope: TeamChangeScope, listener: TeamChangeListener) => changes.subscribe(scope, listener),
    drafts,
    humanIdentity,
    loadMembers: (request: AgentTeamMembersRequest) => ctx.remote.agentTeam.members(request),
    // Human free decisions are durable writes; the row refresh waits for the
    // workspace-scoped commit wake rather than moving optimistically here.
    memberFreeDecide: (request: AgentTeamMemberFreeDecideRequest) => ctx.remote.agentTeam.memberFreeDecide(request),
    // The Agents panel's consultation lane stays available to the pages: one
    // Human Message naming the Task and the requested taker.
    sendMessage: (request: AgentTeamSendMessageRequest) => ctx.remote.agentTeam.sendMessage(request),
    joinChannel: (request: AgentTeamJoinChannelRequest) => ctx.remote.agentTeam.joinChannel(request),
    removeChannelMember: (request: AgentTeamRemoveChannelMemberRequest) => ctx.remote.agentTeam.removeChannelMember(request),
    updateChannel: (request: AgentTeamUpdateChannelRequest) => ctx.remote.agentTeam.updateChannel(request),
    archiveChannel: (request: AgentTeamArchiveChannelRequest) => ctx.remote.agentTeam.archiveChannel(request),
    updateMember: (request: AgentTeamUpdateMemberRequest) => ctx.remote.agentTeam.updateMember(request),
    loadPromptView: (request: AgentTeamMemberPromptViewRequest) => ctx.remote.agentTeam.memberPromptView(request),
    changeMemberStopState: (request: AgentTeamChangeMemberStopStateRequest) => ctx.remote.agentTeam.changeMemberStopState(request),
    recoverMember: (request: AgentTeamRecoverMemberRequest) => ctx.remote.agentTeam.recoverMember(request),
    clearMemberContext: (request: AgentTeamClearMemberContextRequest) => ctx.remote.agentTeam.clearMemberContext(request),
    diagnoseMember: (request: AgentTeamDiagnoseMemberRequest) => ctx.remote.agentTeam.diagnoseMember(request),
    compactMemberContext: (request: AgentTeamCompactMemberContextRequest) => ctx.remote.agentTeam.compactMemberContext(request),
    loadMemberSessions: (request: AgentTeamMemberSessionsRequest) => ctx.remote.agentTeam.memberSessions(request),
    loadMemberSessionTranscript: (request: AgentTeamMemberSessionTranscriptRequest) => ctx.remote.agentTeam.memberSessionTranscript(request),
    loadExternalContext: (request: AgentTeamExternalContextRequest) => ctx.remote.agentTeam.externalContext(request),
    // The in-flight curation pass stays cancellable: the dialog's stop button
    // aborts through this signal, all the way to the Host's completion.
    curateMemberPrompt: (request: AgentTeamCurateMemberPromptRequest, signal?: AbortSignal) => ctx.remote.agentTeam.curateMemberPrompt(request, signal),
    archiveMember: (request: AgentTeamArchiveMemberRequest) => ctx.remote.agentTeam.archiveMember(request),
    joinWorkspace: (request: AgentTeamJoinWorkspaceRequest) => ctx.remote.agentTeam.joinWorkspace(request),
    leaveWorkspace: (request: AgentTeamLeaveWorkspaceRequest) => ctx.remote.agentTeam.leaveWorkspace(request),
    // The Host-scoped catalog needs no live Member, so suspended ones stay editable too.
    loadModels: () => ctx.remote.models.catalog(),
    // The deployment-wide Decision-model configurations: the agent editor's
    // configuration picker reads them through the same RemoteResult shape as
    // the model catalog, so a failed read renders its retryable error.
    loadDecisionModelProfiles: () => ctx.remote.agentTeam.decisionModelProfiles(),
    openMemberSession: openMemberSessionImpl,
  }
  // The tab bodies render the same pages the conversation seat used to, so
  // they carry the same Thread-level remotes — including the durable read
  // that consumes this reader's mention markers (the Host's changes stream
  // never wakes on reads, so the Human's badge refreshes from the read itself).
  const pageRemotes = {
    ...sharedRemotes,
    readThread: async (request: AgentTeamThreadReadRequest) => {
      const result = await ctx.remote.agentTeam.readThread(request)
      if (result.ok) reads.bump()
      return result
    },
    loadThreadHistory: (request: AgentTeamThreadHistoryRequest) => ctx.remote.agentTeam.threadHistory(request),
    threadObservations: (request: AgentTeamThreadObservationsRequest) => ctx.remote.agentTeam.threadObservations(request),
    threadFavorites: (request: AgentTeamThreadFavoritesRequest) => ctx.remote.agentTeam.threadFavorites(request),
    setThreadFavorite: (request: AgentTeamThreadFavoriteSetRequest) => ctx.remote.agentTeam.setThreadFavorite(request),
    summarizeThread: (request: AgentTeamSummarizeThreadRequest, signal?: AbortSignal) => ctx.remote.agentTeam.summarizeThread(request, signal),
    startThreadRetro: (request: AgentTeamStartThreadRetroRequest) => ctx.remote.agentTeam.startThreadRetro(request),
    putAttachment: (request: AgentTeamPutAttachmentRequest) => ctx.remote.agentTeam.putAttachment(request),
    getAttachment: (request: AgentTeamGetAttachmentRequest) => ctx.remote.agentTeam.getAttachment(request),
    reply: (request: AgentTeamReplyRequest) => ctx.remote.agentTeam.reply(request),
    editMessage: (request: AgentTeamEditMessageRequest) => ctx.remote.agentTeam.editMessage(request),
    recallMessage: (request: AgentTeamRecallMessageRequest) => ctx.remote.agentTeam.recallMessage(request),
    changeTask: (request: AgentTeamTaskRequest) => ctx.remote.agentTeam.changeTask(request),
    changeTasks: (request: AgentTeamTasksBatchRequest) => ctx.remote.agentTeam.changeTasks(request),
    promoteThread: (request: AgentTeamPromoteThreadRequest) => ctx.remote.agentTeam.promoteThread(request),
    resolveTaskRefs: (request: AgentTeamResolveTaskRefsRequest) => ctx.remote.agentTeam.resolveTaskRefs(request),
    resolveThreadRefs: (request: AgentTeamResolveThreadRefsRequest) => ctx.remote.agentTeam.resolveThreadRefs(request),
    // Taskboard card deep link: the Taskboard plugin owns the 'taskboard' tab
    // kind, so the cast carries a param shape its own params map may not declare.
    openTaskboardCard: (taskId: string) => {
      try {
        ctx.sidebarRight.openTab('taskboard', { params: { taskId } } as never)
      } catch {
        // No session yet (or the plugin is absent): the chip simply does nothing.
      }
    },
  }

  // The one landing seam: every sidebar entry point and in-page jump moves
  // the navigation snapshot first (memory stays the authority for what Team
  // mode reopens), then opens or reveals the tab that face names in the
  // shipped right Sidebar. The footer's mode switches land nothing directly —
  // the re-entry pass below replays the remembered face on entering Team mode.
  const landCurrentFace = (): void => {
    const snapshot = navigation.getSnapshot()
    const face = faceOfSnapshot(snapshot)
    if (face !== undefined) openTeamTabFor(face, ctx.sidebarRight, face.kind === 'thread' ? snapshot.focusSequence : undefined, face.kind === 'thread' ? snapshot.locateMessageRef : undefined)
  }
  const tabLandingActions = withTeamSidebarTabs(navigation.actions(), landCurrentFace)

  ctx.slots.inject('sidebar.footer.action', () => ctx.slots.register({
    name: 'sidebar.footer.action',
    id: 'agent-team',
    order: 100,
    locale: NS,
    inject: () => ({
      navigation,
      ...navigation.actions(),
      // The footer is the only surface that leaves Team mode; closing the
      // embedded Member Session view rebinds the underlying selection through
      // the same root-scope restore owner, so there is exactly one restore
      // path and no double open.
      leaveTeam: () => {
        navigation.actions().exitMemberSession()
        navigation.actions().leaveTeam()
      },
    }),
  }, TeamFooterAction as never))

  registerModeShadow(ctx, navigation, 'sidebar.workspaces', TeamWorkspaceBrowser as never, () => ({
    navigation,
    ...tabLandingActions,
    ...sharedRemotes,
    addMember: (request: AgentTeamAddMemberRequest) => ctx.remote.agentTeam.addMember(request),
    createChannel: (request: AgentTeamCreateChannelRequest) => ctx.remote.agentTeam.createChannel(request),
  }))
  registerModeShadow(ctx, navigation, 'sidebar.settings', TeamMembersAction as never, () => ({ loadMemberGroups }))

  // Entering Team mode reopens the last page the Human stood on, as a tab in
  // the shipped Sidebar: the durable faces ride the navigation snapshot, the
  // embedded Member conversation stays its own runtime-only memory. Leaving
  // Team mode asks for nothing back — the Sidebar keeps its own per-Session
  // tabs, exactly as it does outside Team.
  ctx.effect(() => {
    let previous = navigation.getSnapshot()
    const onMove = (): void => {
      const snapshot = navigation.getSnapshot()
      const entered = previous.mode !== 'team' && snapshot.mode === 'team' && snapshot.memberSessionId === undefined
      previous = snapshot
      if (entered) landCurrentFace()
    }
    // A boot restored into Team mode is that mode's entry for this run: the
    // remembered page lands as a tab too. The Sidebar's own per-Session
    // persistence may already hold it; the landing reveal is idempotent.
    if (previous.mode === 'team' && previous.memberSessionId === undefined) landCurrentFace()
    const unsubscribe = navigation.subscribe(onMove)
    return () => {
      unsubscribe()
    }
  }, 'agent-team: team mode tab reentry')

  // The Team pages' second home: tab types in the shipped right Sidebar,
  // registered for the plugin's whole lifetime and not mode-shadowed — a tab
  // the Human opened in Team mode must keep its body when the sidebar moves
  // between sessions, and the page bodies hold no Team facts. Stage one
  // contributes the types themselves; stage two the bodies, keyed by each
  // definition's own id.
  ctx.effect(() => {
    const disposers = teamTabDefinitions(key => ctx.locale.bind(NS)(key)).map(definition => ctx.sidebarRightTabs.register(definition))
    return () => {
      for (const dispose of disposers) dispose()
    }
  }, 'agent-team: right-sidebar tab types')
  ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab', () => {
    const tabInject = () => ({ navigation, ...tabLandingActions, ...pageRemotes })
    const disposers = TEAM_TAB_IDS.map(key => ctx.slots.register({
      name: 'sidebar.right.pane.tab',
      key,
      locale: NS,
      inject: tabInject,
    } as never, TeamSidebarTabBody as never))
    return () => {
      for (const dispose of disposers) dispose()
    }
  }), 'agent-team: right-sidebar tab bodies')
  // The chip's live title: a Channel shows its own name, a Thread its
  // opening-line gist, one Agent's Message Center and session history its
  // handle — the static per-kind title stays as the fallback until a name
  // resolves. Tasks and Topics are already specific and register no title.
  ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab.title', () => {
    const titleInject = () => ({
      loadChannels: pageRemotes.loadChannels,
      resolveThreadRefs: pageRemotes.resolveThreadRefs,
      loadMembers: pageRemotes.loadMembers,
    })
    const disposers = TEAM_TITLE_IDS.map(key => ctx.slots.register({
      name: 'sidebar.right.pane.tab.title',
      key,
      locale: NS,
      inject: titleInject,
    } as never, TeamSidebarTabTitle as never))
    return () => {
      for (const dispose of disposers) dispose()
    }
  }), 'agent-team: right-sidebar tab titles')

  // The right column follows the Team pages, not the center Session: when the
  // conversation moves to another Session — a Member's view, or any Session in
  // the left sidebar — the Team tabs the Human was reading ride over to the
  // arriving Session's surface instead of being replaced by it. The pass is
  // runtime-only: a page reload restores each Session's own surface from the
  // Sidebar's persistence. The rules live in team-tab-carryover.ts.
  const carryOver = new TeamTabCarryOver(
    {
      onScreenSession: () => ctx.sidebarRight.mounted.getSnapshot(),
      tabsIn: sessionId => ctx.sidebarRight.tabsIn(sessionId as never),
      openResource: (address, options) => ctx.sidebarRight.openResource(address, options as never),
      openTab: (kind, options) => ctx.sidebarRight.openTab(kind, options as never),
      isExpanded: () => ctx.sidebarRight.isExpanded(),
      registerCloseHandler: (kind, handler) => ctx.sidebarRight.registerCloseHandler(kind, handler),
    },
    {
      paramsOf: (sessionId, tabId) => {
        try {
          return ctx.sidebarRight.tabDomain.occurrence(sessionId as never, { id: tabId as never }).navigation.getSnapshot().params
        } catch {
          // No committed occurrence yet (a Session whose store never adopted): the tab carries without params.
          return undefined
        }
      },
      isTeamMode: () => navigation.getSnapshot().mode === 'team',
      schedule: fn => {
        if (typeof requestAnimationFrame === 'function') requestAnimationFrame(fn)
        else setTimeout(fn, 16)
      },
    },
  )
  carryOver.registerCloseHandlers()
  ctx.effect(() => {
    let previous = ctx.sidebarRight.mounted.getSnapshot()
    const unsubscribe = ctx.sidebarRight.mounted.subscribe(() => {
      const current = ctx.sidebarRight.mounted.getSnapshot()
      const from = previous
      previous = current
      carryOver.onScreenChanged(from, current)
    })
    return () => {
      unsubscribe()
      carryOver.dispose()
    }
  }, 'agent-team: team tab carryover')

  // The Human's new-message banner rides the frame's overlay seat, mounted in
  // both modes: an assistant notice or a teammate mention addressed to the
  // Human slides a ten-second banner across the window, and its action jumps
  // to the Thread (entering Team mode when needed). The reads it watches are
  // the same durable Inbox the sidebar badge sums.
  ctx.slots.inject('shell.overlay', () => ctx.slots.register({
    name: 'shell.overlay',
    id: 'agent-team-human-toast',
    locale: NS,
    inject: () => ({
      navigation,
      ...tabLandingActions,
      loadInbox: (request: AgentTeamInboxRequest) => ctx.remote.agentTeam.inbox(request),
      subscribeChanges: (scope: TeamChangeScope, listener: TeamChangeListener) => changes.subscribe(scope, listener),
      subscribeReads: (listener: () => void) => reads.subscribe(listener),
    }),
  }, TeamHumanToast as never))

  // The Human profile page: one settings section, ordered between General (0)
  // and Models (10) so identity sits near the top. Writes go through the Team
  // Remote, which answers with the Host's own rejection reason (a name
  // collides, an empty one), and the shared identity re-reads afterwards, so a
  // rename lands in the timeline and the member refs at the same moment the
  // page shows it.
  ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section',
    id: 'team-human',
    order: 5,
    label: () => ctx.locale.bind(NS)('humanSettingsNav'),
    locale: NS,
    inject: () => ({
      identity: humanIdentity,
      environment,
      gateway: {
        read: async () => {
          const read = await ctx.remote.agentTeam.gatewayConfig()
          if (!read.ok) throw new Error(read.error.message)
          return read.value
        },
        save: async (patch: { enabled?: boolean; port?: number; token?: string }) => {
          const saved = await ctx.remote.agentTeam.setGatewayConfig(patch)
          if (!saved.ok) throw new Error(saved.error.message)
          return saved.value
        },
      },
      forcedCompaction: {
        read: async () => {
          const read = await ctx.remote.agentTeam.forcedCompactionConfig()
          if (!read.ok) throw new Error(read.error.message)
          return read.value
        },
        save: async (ratio: number) => {
          const saved = await ctx.remote.agentTeam.setForcedCompactionConfig({ ratio })
          if (!saved.ok) throw new Error(saved.error.message)
          return saved.value
        },
      },
      saveName: async (name: string) => {
        const saved = await ctx.remote.agentTeam.setHumanProfile({ name })
        if (!saved.ok) return saved.error.message
        await humanIdentity.refresh()
        return undefined
      },
      uploadAvatar: async (file: File) => {
        const put = await ctx.remote.agentTeam.putHumanAvatar({
          name: file.name,
          ...(file.type === '' ? {} : { mediaType: file.type }),
          bytesBase64: bytesToBase64(new Uint8Array(await file.arrayBuffer())),
        })
        if (!put.ok) return put.error.message
        const saved = await ctx.remote.agentTeam.setHumanProfile({ avatarRef: put.value.avatarRef })
        if (!saved.ok) return saved.error.message
        await humanIdentity.refresh()
        return undefined
      },
      removeAvatar: async () => {
        const { avatarRef } = humanIdentity.getSnapshot()
        if (avatarRef === undefined) return undefined
        // Bytes first, then the reference: a failed clear leaves a readable
        // avatar instead of a reference to bytes nobody can load.
        await ctx.remote.agentTeam.removeHumanAvatar({ avatarRef })
        const cleared = await ctx.remote.agentTeam.setHumanProfile({ avatarRef: null })
        if (!cleared.ok) return cleared.error.message
        await humanIdentity.refresh()
        return undefined
      },
    }),
  }, HumanSettingsSection as never))

  // The standalone Decision-models page: one settings section of its own,
  // ordered right after the Human profile. It manages the deployment-wide
  // decision-model configurations — the connection-style configs the agent
  // editor's picker offers per Member and `team_decide` falls back to. Every
  // edit commits the whole list through one remote, so the page always holds
  // and saves a complete draft.
  ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section',
    id: 'team-decision-models',
    order: 6,
    label: () => ctx.locale.bind(NS)('decisionModelsNav'),
    locale: NS,
    inject: () => ({
      loadProfiles: async (): Promise<AgentTeamDecisionModelProfilesView> => {
        const read = await ctx.remote.agentTeam.decisionModelProfiles()
        if (!read.ok) throw new Error(read.error.message)
        return read.value
      },
      saveProfiles: async (draft: {
        profiles: readonly AgentTeamDecisionModelProfileInput[]
        defaultProfileId?: AgentTeamDecisionModelProfileId | null
      }): Promise<AgentTeamDecisionModelProfilesView> => {
        const saved = await ctx.remote.agentTeam.setDecisionModelProfiles(draft)
        if (!saved.ok) throw new Error(saved.error.message)
        return saved.value
      },
      loadModels: sharedRemotes.loadModels,
    }),
  }, DecisionModelSettingsSection as never))
}

export async function apply(ctx: ClientContext): Promise<void> {
  const disposeRemote = await ctx.remote.$mount(agentTeamRemote)
  ctx.effect(() => () => { void disposeRemote() }, 'agent-team: remote')
  ctx.inject(['remote.agentTeam'], ready => { applyUi(ready as ClientContext) })
}
