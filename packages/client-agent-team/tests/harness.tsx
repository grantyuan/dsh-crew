import { RemoteStream, RemoteStreamCarrierError } from '@deepseek-ai/dsh-api-gateway/client'
import type { AgentTeamChangesRequest, AgentTeamMemberFreeDecideRequest, AgentTeamMemberStopState, AgentTeamMessageCenterRequest, AgentTeamThreadFavoriteSetRequest, AgentTeamThreadFavoritesRequest, AgentTeamThreadHistoryRequest, AgentTeamTopicBroadcastsRequest, AgentTeamTopicListRequest, AgentTeamTopicRevokeSubscriptionRequest, AgentTeamViewRequest } from '@grantyuan/dsh-crew/types'
import { vi } from 'vitest'
import { useState, useSyncExternalStore } from 'react'
import type { WorkspaceId } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { AgentTeamAddMemberRequest, AgentTeamCreateChannelRequest, AgentTeamMemberDiagnostic, AgentTeamReplyRequest, AgentTeamSendMessageRequest, AgentTeamTask } from '@grantyuan/dsh-crew/types'
import { COMMON_NS, LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { en as commonEn, zh as commonZh } from '@deepseek-ai/dsh-client-locale/src/locales/index.ts'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { SlotTestRuntime, stubConfigForm, syncedConfig } from '@deepseek-ai/dsh-client-test-runtime'
import type { PropsRenderSlots } from '@deepseek-ai/dsh-client-ui-slots/client'
import { apply as applySidebar, inject as injectSidebar } from '@deepseek-ai/dsh-client-ui-sidebar/client'
import { apply as applyContextMenu, inject as injectContextMenu } from '@deepseek-ai/dsh-client-ui-context-menu/client'
import { apply as applyConversation, inject as injectConversation } from '@deepseek-ai/dsh-client-ui-conversation/client'
import { apply, inject } from '../src/client/index.ts'

// jsdom has no ResizeObserver; the shipped ConversationRoot publishes the
// composer seat's height through one on every mount.
class ResizeObserverStub {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}
vi.stubGlobal('ResizeObserver', ResizeObserverStub)

// jsdom has no FontFaceSet either; the 0.3.0 control-row layout subscribes to
// font loading through document.fonts on every composer mount, and the
// missing API crashed the conversation slot into its error boundary.
if (document.fonts === undefined) {
  Object.defineProperty(document, 'fonts', {
    value: { addEventListener(): void {}, removeEventListener(): void {} },
    configurable: true,
  })
}

type FrameProps = PropsRenderSlots<'sidebar' | 'main' | 'rightbar' | 'shell.overlay'>
function Frame({ renderSlot }: FrameProps) {
  const [collapsed, setCollapsed] = useState(false)
  return <>
    <button type="button" data-test-control onClick={() => { setCollapsed(value => !value) }}>Toggle fixture sidebar</button>
    {renderSlot('sidebar', { collapsed, width: collapsed ? 56 : 280, drawer: false, animating: false })}
    {renderSlot('main', {}, { entryKey: 'conversation' })}
    {renderSlot('rightbar', { width: 400, viewportWidth: 1440, canShow: true })}
    {renderSlot('shell.overlay', {})}
  </>
}

function BaselineWorkspace() { return <div data-baseline-workspaces>普通工作区</div> }
function BaselineSettings() { return <div data-baseline-settings>设置</div> }
interface HumanProfileSeed {
  readonly name?: string
  readonly avatarRef?: string
  readonly version?: string
  readonly repoUrl?: string
  readonly updateAvailable?: boolean
  readonly latestVersion?: string
}

interface EnvironmentSeed {
  readonly verdict?: 'ok' | 'out-of-range' | 'undetermined'
  readonly reason?: string
  readonly bundleVersion?: string
  readonly dshVersion?: string
  readonly certifiedDshVersion?: string
  readonly supportRange?: { readonly lower: string; readonly upper: string }
}

interface SeededMessage {
  readonly body: string
  readonly occurredAt: string
  readonly sender?: 'human' | 'agent'
  readonly mentions?: readonly string[]
}

export async function runtimeWithTeam(options?: {
  mode?: 'team'
  workspaceId?: string
  messageMemberId?: string
  initialChannels?: boolean
  remainingUnreadCounts?: readonly number[]
  seededMessages?: readonly SeededMessage[]
  seedTaskRef?: string
  seedThreadRef?: string
  seedTaskStatus?: AgentTeamTask['status']
  seedFollowers?: readonly string[]
  seedFavoriteThreadRefs?: readonly string[]
  humanProfile?: HumanProfileSeed
  humanProfileFailure?: string
  environment?: EnvironmentSeed
  environmentFailure?: string
}) {
  if (options?.mode !== undefined) {
    localStorage.setItem('dsh.agent-team.navigation', JSON.stringify({
      mode: options.mode,
      ...(options.workspaceId === undefined ? {} : { workspaceId: options.workspaceId }),
      ...(options.messageMemberId === undefined ? {} : { messages: true, messageMemberId: options.messageMemberId }),
    }))
  }
  const runtime = await SlotTestRuntime.create()
  const locale = new LocaleRuntime(runtime.ctx)
  // rc.1: shipped sidebar chrome (brand row) reads the common namespace.
  locale.register(COMMON_NS, { zh: commonZh, en: commonEn })
  runtime.ctx.provide('locale', locale)
  runtime.slots.installLocale(locale)
  // The dock reports its presentation through the same face ui-sidebar-right
  // uses; the bench records the reports so specs can assert them.
  const openRightbar = vi.fn()
  const closeRightbar = vi.fn()
  runtime.ctx.provide('layout', { toggleSidebar: vi.fn(), openRightbar, closeRightbar, panelInfo: { getSnapshot: () => ({ activePanelId: null }), subscribe: () => () => {} } })
  // rc.2: the shipped layout and sidebar inject 'shortcuts'. The takeover bench
  // mounts both, so it provides an empty command catalog for the sidebar's
  // keycap reads and a registrer that only reports success — no keyboard
  // adapter exists behind either.
  runtime.ctx.provide('shortcuts', {
    runtime: 'web',
    catalog: createSnapshotStore<readonly never[]>([]),
    register: () => () => {},
  } as never)
  // rc.1: the shipped sidebar injects 'uiWorkspace'; the takeover bench
  // provides a minimal navigation double whose openSession mirrors the
  // shipped selection contract — retire the previous `mainView` reference,
  // retain the next — so retention-based reads see one main session.
  let mainReference: { release(): void } | undefined
  const openSession = vi.fn((sessionId: string): void => {
    mainReference?.release()
    mainReference = runtime.sessions.retain(sessionId as never, { source: 'mainView' })
  })
  runtime.ctx.provide('uiWorkspace', { startSession: vi.fn(), connectWorkspace: vi.fn(async () => 'ordinary-session'), openSession })
  // The Team registers its pages as tab types in the shipped right Sidebar;
  // the bench records the stage-one definitions instead of the Sidebar's
  // registry — its claim ranking and seats belong to Harness — so specs can
  // assert what types the plugin contributed and with what copy.
  const tabTypes: { readonly id: string; readonly kind: string; readonly title: (address: string) => string; readonly canOpen?: (address: string) => boolean; readonly patterns?: readonly string[]; readonly guide?: readonly { id: string; order: number; title: () => string }[] }[] = []
  // The Team's landing controller drives the Sidebar through its navigation
  // face. The bench does not mount the shipped Sidebar: this double applies
  // the same open semantics — reveal by identity, else append and make active,
  // pages deduplicate per kind (session history per Member) — onto a tab
  // store, and the TabHost below renders every open tab's body through the
  // keyed `sidebar.right.pane.tab` seat the Team registers, so page specs read
  // the same bodies production renders while `openResource`/`openTab` stay
  // assertable through their call records. `teamTabs()` reads the store.
  interface BenchTab {
    readonly id: string
    readonly key: string
    readonly kind: string
    readonly contentId: string
    readonly params: unknown
    readonly revision: number
  }
  const tabStore = createSnapshotStore<{ readonly tabs: readonly BenchTab[]; readonly activeId?: string }>({ tabs: [] })
  const throwOpens = { active: false }
  let tabSequence = 0
  const upsertTab = (identity: string, kind: string, contentId: string, params: unknown): void => {
    if (throwOpens.active) throw new Error('sidebarRight: no session surface is mounted')
    const state = tabStore.getSnapshot()
    const existing = state.tabs.find(tab => tab.key === identity)
    if (existing !== undefined) {
      tabStore.set({ activeId: existing.id, tabs: state.tabs.map(tab => tab.key === identity ? { ...tab, revision: tab.revision + 1, ...(params === undefined ? {} : { params }) } : tab) })
      return
    }
    const id = `bench-tab-${++tabSequence}`
    tabStore.set({ activeId: id, tabs: [...state.tabs, { id, key: identity, kind, contentId, params, revision: 1 }] })
  }
  const closeTab = (id: string): void => {
    const state = tabStore.getSnapshot()
    const index = state.tabs.findIndex(tab => tab.id === id)
    if (index < 0) return
    const tabs = state.tabs.filter(tab => tab.id !== id)
    const nextActive = tabs[Math.max(0, index - 1)]?.id
    tabStore.set({ tabs, ...(nextActive === undefined ? {} : { activeId: nextActive }) })
  }
  const openResource = vi.fn((address: string, options?: { kind?: string; params?: unknown }) => {
    const kind = address.startsWith('dsh-resource://team/channel/') ? 'team-channel'
      : address.startsWith('dsh-resource://team/thread/') ? 'team-thread'
        : options?.kind ?? ''
    if (kind !== 'team-channel' && kind !== 'team-thread') throw new Error(`bench openResource: unexpected address "${address}"`)
    upsertTab(`${kind}:${address}`, kind, address, options?.params)
  })
  const openTab = vi.fn((kind: string, options?: { params?: unknown }) => {
    if (kind === 'team-session-history') {
      const params = options?.params as { memberId?: string } | undefined
      upsertTab(`${kind}:${params?.memberId ?? ''}`, kind, `sidebar://page/${kind}`, params)
      return
    }
    if (kind === 'team-tasks' || kind === 'team-message-center' || kind === 'team-topics') {
      const params = options?.params as { memberId?: string } | undefined
      upsertTab(params?.memberId === undefined ? kind : `${kind}:${params.memberId}`, kind, `sidebar://page/${kind}`, params)
      return
    }
    throw new Error(`bench openTab: unexpected kind "${kind}"`)
  })
  // The Member-session swap reads the column's held open state and restores it
  // after the arriving Session's commit; specs shape both through these mocks.
  const isExpanded = vi.fn(() => true)
  const toggleExpanded = vi.fn()
  // Team-tab carryover reads committed tabs, occurrence params, and close
  // handlers off the controller; the bench serves them from the tab store.
  const closeHandlers = new Map<string, (sessionId: string, tab: { readonly id: string }) => void>()
  const registerCloseHandler = vi.fn((kind: string, handler: (sessionId: string, tab: { readonly id: string }) => void) => {
    if (closeHandlers.has(kind)) throw new Error(`sidebarRight: close handler for "${kind}" already registered`)
    closeHandlers.set(kind, handler)
    return () => { closeHandlers.delete(kind) }
  })
  // The shipped tabsIn reads `this`; the mock throws without it so a destructured
  // call cannot pass silently (the real-app dup-tab failure mode this pins).
  const tabsIn = vi.fn(function (this: unknown) {
    if (this === undefined) throw new TypeError("Cannot read properties of undefined (reading 'adopted')")
    return tabStore.getSnapshot().tabs.map(tab => ({ id: tab.id, kind: tab.kind, contentId: tab.contentId }))
  })
  const tabDomain = {
    occurrence: vi.fn((sessionId: string, { id }: { id: string }) => {
      const tab = tabStore.getSnapshot().tabs.find(candidate => candidate.id === id)
      if (tab === undefined) throw new Error(`sidebarRight: tab "${id}" has no committed occurrence in session "${sessionId}"`)
      return { navigation: { getSnapshot: () => ({ address: tab.contentId, params: tab.params, revision: tab.revision }) } }
    }),
  }
  runtime.ctx.provide('sidebarRight', {
    openResource,
    openTab,
    mounted: { getSnapshot: () => 'ordinary-session', subscribe: () => () => {} },
    close: vi.fn(),
    active: vi.fn(() => undefined),
    // Focus activates the standing tab the way the controller does, so a
    // reveal instead of a fresh open still switches what the bench renders.
    focus: vi.fn((id: string) => {
      const state = tabStore.getSnapshot()
      if (state.tabs.some(tab => tab.id === id)) tabStore.set({ ...state, activeId: id })
    }),
    isExpanded,
    toggleExpanded,
    split: vi.fn(),
    float: vi.fn(),
    dock: vi.fn(),
    registerCloseHandler,
    tabsIn,
    tabDomain,
  } as never)
  runtime.ctx.provide('sidebarRightTabs', {
    register: (definition: (typeof tabTypes)[number]) => {
      tabTypes.push(definition)
      return () => {
        const index = tabTypes.indexOf(definition)
        if (index >= 0) tabTypes.splice(index, 1)
      }
    },
    get: (kind: string) => tabTypes.find(definition => definition.kind === kind),
    entries: () => tabTypes,
    candidates: (address: string) => tabTypes.filter(definition => definition.canOpen?.(address) ?? false),
    claim: (address: string) => { throw new Error(`bench claim: ${address}`) },
    guide: () => tabTypes.flatMap(definition => definition.guide ?? []),
    subscribe: () => () => {},
  } as never)
  // The shipped conversation reads the developer-tools switch and per-domain
  // config scopes through the config-form registry.
  const developerTools = createSnapshotStore(true)
  runtime.ctx.provide('configForms', {
    developerTools: {
      enabled: developerTools,
      setEnabled: async (enabled: boolean) => { developerTools.set(enabled) },
    },
    get: () => stubConfigForm().scope,
  } as never)
  runtime.ctx.provide('conversation', {
    input: { for: () => ({ submit: vi.fn() }) },
    createDraftImages: () => [],
    draftImages: () => [],
    releaseDraftImage: () => {},
    releaseDraftImages: () => {},
    updateQueue: vi.fn(async () => {}),
    cancel: vi.fn(async () => {}),
    loadOlder: vi.fn(async () => {}),
    send: vi.fn(async () => {}),
    // The composer bar's session branch reads fileUploads as an observable
    // hook source (a by-id record, like the real service) and resolves draft
    // attachments synchronously; without live uploads the empty record is the
    // truth the bar renders.
    fileUploads: { getSnapshot: () => ({}), subscribe: () => () => {} },
    resolveDraftAttachments: () => [],
    releaseDraftAttachment: () => {},
  } as never)
  const status = (memberId: string, workspaceId: string, handle: string, presence: 'available' | 'working' | 'error' | 'unavailable', diagnostic?: AgentTeamMemberDiagnostic, memberOverrides?: { workStatus?: 'working' | 'busy' | 'idle' | 'waiting' | 'free'; freeRequest?: { requestedAt: string }; stopState?: AgentTeamMemberStopState | undefined }) => ({
    member: {
      memberId, workspaceId, handle, description: `${handle} description`,
      presetId: 'team-member', state: 'enabled', sessionId: `session:${memberId}`,
      ...(memberOverrides?.workStatus === undefined ? {} : { workStatus: memberOverrides.workStatus }),
      ...(memberOverrides?.freeRequest === undefined ? {} : { freeRequest: memberOverrides.freeRequest }),
      ...(memberOverrides?.stopState === undefined ? {} : { stopState: memberOverrides.stopState }),
    },
    workspaceIds: [workspaceId],
    availability: presence === 'unavailable' ? 'unavailable' : 'active',
    presence,
    ...(diagnostic === undefined ? {} : { diagnostic }),
  })
  let memberRows = [
    status('member:builder', 'w1', 'builder', 'available'),
    status('member:worker', 'w1', 'worker', 'working'),
    status('member:failed', 'w1', 'failed', 'error', { class: 'runtime', detail: 'model failed' }),
    status('member:offline', 'w1', 'offline', 'unavailable', { class: 'preset-composition', detail: 'preset missing' }),
    status('member:builder-beta', 'w2', 'builder', 'available'),
  ]
  const members = vi.fn(async ({ workspaceId }: { workspaceId?: string }) => ({ ok: true, value: memberRows.filter(entry => workspaceId === undefined || entry.workspaceIds.includes(workspaceId)) }))
  const joinWorkspace = vi.fn(async (request: { memberId: string; workspaceId: string }) => {
    const member = memberRows.find(entry => entry.member.memberId === request.memberId)!
    if (!member.workspaceIds.includes(request.workspaceId)) member.workspaceIds.push(request.workspaceId)
    return { ok: true as const, value: {} }
  })
  const leaveWorkspace = vi.fn(async (request: { memberId: string; workspaceId: string }) => {
    const member = memberRows.find(entry => entry.member.memberId === request.memberId)!
    member.workspaceIds = member.workspaceIds.filter(id => id !== request.workspaceId)
    return { ok: true as const, value: {} }
  })
  const addMember = vi.fn(async (request: AgentTeamAddMemberRequest) => ({ ok: true, value: {
    receipt: {},
    status: {
      member: {
        memberId: 'member:new', workspaceId: request.workspaceId, handle: request.handle, description: request.description,
        presetId: request.presetId, state: 'enabled', sessionId: 'session:new',
      },
      availability: 'active', presence: 'available',
    },
    workspaceIds: [request.workspaceId],
  } }))
  let channels: Array<Record<string, unknown>> = options?.initialChannels === true
    ? [{ channelRef: 'channel:engineering', workspaceId: 'w1', name: 'engineering', description: 'Engineering work', createdAtSequence: 1 }]
    : []
  let memberships: Array<Record<string, unknown>> = []
  const seedTaskRef = options?.seedTaskRef ?? 'task:1'
  const seedThreadRef = options?.seedThreadRef ?? 'thread:1'
  let viewItems: Array<Record<string, unknown>> = (options?.seededMessages ?? []).map((seed, index) => ({
    message: { messageRef: `message:seed-${index}`, channelRef: 'channel:engineering', threadRef: seedThreadRef, taskRef: seedTaskRef, sender: seed.sender === 'agent' ? 'member:builder' : 'member:human', body: seed.body, topLevel: true, sequence: index + 1, occurredAt: seed.occurredAt },
    mentions: seed.mentions ?? [],
    task: { taskRef: seedTaskRef, channelRef: 'channel:engineering', threadRef: seedThreadRef,
      status: options?.seedTaskStatus ?? 'todo', resolution: 'open' },
    thread: { threadRef: seedThreadRef, taskRef: seedTaskRef, revision: 2 },
    taskNumber: 1,
    // A seed carries no Claims, so the Host would project no owners either.
    claimOwners: [],
    messageCount: 1,
    // A seed is the only fact on its Thread, so the newest fact instant is the
    // Message's own: the feed reads that equality as "no follow-up yet".
    lastActivityAt: seed.occurredAt,
  }))
  let viewClaims: Array<Record<string, unknown>> = []
  let viewActivities: Array<Record<string, unknown>> = []
  const viewChannels = vi.fn(async (request: AgentTeamViewRequest) => ({ ok: true, value: {
    humanMemberId: 'member:human', channels, members: memberships,
    tasks: viewItems.flatMap(item => item.task === undefined ? [] : [item.task]), threads: viewItems.length === 0 ? [] : [viewItems[0]!.thread],
    taskNumbers: viewItems.flatMap(item => item.task === undefined || item.taskNumber === undefined ? [] : [{ taskRef: (item.task as { taskRef: string }).taskRef, taskNumber: item.taskNumber }]),
    items: request.threadRef !== undefined || !request.topLevelOnly ? viewItems : viewItems.filter(item => (item.message as { topLevel?: boolean }).topLevel), claims: viewClaims, activities: request.topLevelOnly ? [] : viewActivities, cursor: 0, hasMore: false,
  } }))
  const createChannel = vi.fn(async (request: AgentTeamCreateChannelRequest) => {
    const channel = { channelRef: 'channel:new', workspaceId: request.workspaceId, name: request.name,
      description: request.description, createdAtSequence: 1 }
    channels = [...channels, channel]
    memberships = (request.memberIds ?? []).map(memberId => ({ channelRef: channel.channelRef, memberId }))
    return { ok: true, value: { receipt: {}, channel, memberIds: request.memberIds ?? [] } }
  })
  const joinChannel = vi.fn(async (request: { requestId: string; channelRef: string; memberId: string }) => {
    memberships = [...memberships, { channelRef: request.channelRef, memberId: request.memberId }]
    return { ok: true, value: {} }
  })
  const removeChannelMember = vi.fn(async (request: { requestId: string; channelRef: string; memberId: string }) => {
    memberships = memberships.filter(item => item.channelRef !== request.channelRef || item.memberId !== request.memberId)
    return { ok: true, value: {} }
  })
  const updateChannel = vi.fn(async (request: { requestId: string; workspaceId: string; channelRef: string; name: string; description: string }) => {
    channels = channels.map(channel => channel.channelRef === request.channelRef
      ? { ...channel, name: request.name, description: request.description } : channel)
    return { ok: true as const, value: { receipt: {}, channel: channels.find(channel => channel.channelRef === request.channelRef) } }
  })
  const updateMember = vi.fn(async (request: { requestId: string; memberId: string; handle: string; description: string; model?: { provider: string; model: string } }) => {
    memberRows = memberRows.map(entry => entry.member.memberId === request.memberId
      ? { ...entry, member: { ...entry.member, handle: request.handle, description: request.description, ...(request.model === undefined ? {} : { model: request.model }) } }
      : entry)
    const status = memberRows.find(entry => entry.member.memberId === request.memberId)
    return { ok: true as const, value: { receipt: {}, ...(status === undefined ? {} : { status }) } }
  })
  const changeMemberStopState = vi.fn(async (request: { requestId: string; memberId: string; action: 'stop' | 'stop-now' | 'continue' }) => {
    memberRows = memberRows.map(entry => {
      if (entry.member.memberId !== request.memberId) return entry
      const previousStopState = entry.member.stopState
      const { stopState: _stopState, ...continuedMember } = entry.member
      const member = request.action === 'continue' ? continuedMember : { ...entry.member, stopState: { mode: previousStopState?.mode ?? (request.action === 'stop-now' ? 'immediate' as const : 'graceful' as const), phase: request.action === 'stop' ? 'stopping' as const : 'stopped' as const, requestedBy: previousStopState?.requestedBy ?? 'human' as const, requestedAt: previousStopState?.requestedAt ?? new Date().toISOString() } }
      return { ...entry, member, availability: 'active', presence: request.action === 'continue' ? 'available' : 'unavailable' }
    })
    return { ok: true as const, value: { receipt: {}, member: memberRows.find(entry => entry.member.memberId === request.memberId)?.member, releasedClaims: [] } }
  })
  const recoverMember = vi.fn(async (request: { requestId: string; memberId: string }) => ({
    ok: true as const,
    value: { status: memberRows.find(entry => entry.member.memberId === request.memberId) },
  }))
  // The Host moves a renewed Member onto a freshly minted Session id, so the
  // mock transitions the row the way the real renewal does.
  let renewCounter = 0
  const clearMemberContext = vi.fn(async (request: { requestId: string; memberId: string }) => {
    renewCounter += 1
    memberRows = memberRows.map(entry => entry.member.memberId === request.memberId
      ? { ...entry, member: { ...entry.member, sessionId: `${entry.member.sessionId}-renewed-${renewCounter}` } }
      : entry)
    return {
      ok: true as const,
      value: { receipt: {}, status: memberRows.find(entry => entry.member.memberId === request.memberId) },
    }
  })
  // The Host schedules the context compaction behind the Member's current
  // activity and returns the unchanged status immediately; the mock records
  // the request so tests can assert the chosen summarization model.
  const compactMemberContext = vi.fn(async (request: { requestId: string; memberId: string; model?: unknown }) => ({
    ok: true as const,
    value: { receipt: {}, status: memberRows.find(entry => entry.member.memberId === request.memberId) },
  }))
  // The session-history page's two reads: the lineage walk answers with a
  // fixed live generation plus one archived ancestor, and the transcript
  // pages the tail first with one earlier page behind the cursor. The tail
  // carries one multi-line entry per lane (system instructions, a Team
  // relay, an assistant reply) so the page's Markdown rendering is what
  // runs under the test.
  // A structurally loose view of one Session generation: specs drive unreadable
  // generations (no metadata) and succession-inherited ones, and a plain string
  // id keeps the mock free of the branded SessionId the page only passes through.
  interface MockMemberSessionSummary {
    readonly sessionId: string
    readonly isCurrent: boolean
    readonly predecessorHandle?: string | undefined
    readonly createdAt?: number | undefined
    readonly eventCount?: number | undefined
  }
  const memberSessions = vi.fn(async (_request: { memberId: string }): Promise<{ ok: true; value: readonly MockMemberSessionSummary[] }> => ({
    ok: true as const,
    value: [
      { sessionId: 'session-current', isCurrent: true, createdAt: 1_729_999_000_000, eventCount: 30 },
      { sessionId: 'session-archived', isCurrent: false, createdAt: 1_729_000_000_000, eventCount: 120 },
    ],
  }))
  const memberSessionTranscript = vi.fn(async (request: { memberId: string; sessionId: string; beforeSeq?: number }) => ({
    ok: true as const,
    value: request.beforeSeq === undefined
      ? {
          entries: [
            { seq: 98, time: 1_729_000_000_300, role: 'system', text: 'You are an Agent Team Member.\n\n# Loop discipline' },
            { seq: 99, time: 1_729_000_000_400, role: 'team', text: 'Direct message from @builder:\n**quick check**: is the build green?' },
            { seq: 100, time: 1_729_000_000_500, role: 'assistant', text: `transcript tail of ${request.sessionId}` },
          ],
          hasEarlier: true,
          nextBeforeSeq: 98,
        }
      : { entries: [{ seq: 10, time: 1_729_000_000_100, role: 'user', text: 'the earliest page' }], hasEarlier: false },
  }))
  // Archival hides the row: the mock transitions the member the way the real
  // archiveMember remote does (state archived, availability archived).
  const archiveMember = vi.fn(async (request: { requestId: string; memberId: string }) => {
    memberRows = memberRows.map(entry => entry.member.memberId === request.memberId
      ? { ...entry, member: { ...entry.member, state: 'archived' }, availability: 'archived', presence: 'unavailable' }
      : entry)
    const archived = memberRows.find(entry => entry.member.memberId === request.memberId)
    return {
      ok: true as const,
      value: { receipt: {}, member: archived?.member, releasedClaims: [], removedAttention: [] },
    }
  })
  // Channel archival hides the row from every view; the mock drops it like
  // the Host's workspace-scoped wake refetch would.
  const archiveChannel = vi.fn(async (request: { requestId: string; workspaceId: string; channelRef: string }) => {
    const archived = channels.find(channel => channel.channelRef === request.channelRef)
    channels = channels.filter(channel => channel.channelRef !== request.channelRef)
    return { ok: true as const, value: { receipt: {}, channel: archived, releasedClaims: [] } }
  })
  const modelCatalog = vi.fn(async () => ({ ok: true as const, value: {
    groups: [{ id: 'deepseek-official', name: 'DeepSeek', models: [
      { id: 'deepseek-chat', name: 'DeepSeek Chat', reasoning: { efforts: [{ id: 'low', name: 'low' }, { id: 'high', name: 'high' }] } },
      { id: 'deepseek-reasoner', name: 'DeepSeek Reasoner' },
    ] }],
    failures: [],
  } }))
  const putAttachment = vi.fn(async (request: { requestId: string; name: string; mediaType?: string; bytesBase64: string }) => ({
    ok: true as const,
    value: { attachmentId: `attachment:${putAttachmentCounter += 1}`, path: `/cache/${request.name}`, name: request.name, byteSize: request.bytesBase64.length, mediaType: request.mediaType ?? 'application/octet-stream' },
  }))
  let putAttachmentCounter = 0
  const getAttachment = vi.fn(async (request: { attachmentId: string }) => {
    if (request.attachmentId === 'attachment:2') return { ok: false as const, error: new Error('no longer cached') }
    return { ok: true as const, value: { name: 'x', mediaType: 'image/png', byteSize: 8, bytesBase64: 'aGVsbG8=' } }
  })
  let sentMessageCount = 0
  const sendMessage = vi.fn(async (request: AgentTeamSendMessageRequest) => {
    sentMessageCount += 1
    const sequence = 1 + sentMessageCount
    const asTask = request.asTask === true
    const task = asTask ? { taskRef: 'task:1', channelRef: request.channelRef, threadRef: 'thread:1', status: 'todo', resolution: 'open' } : undefined
    const thread = { threadRef: 'thread:1', ...(asTask ? { taskRef: 'task:1' } : {}), revision: sequence }
    const attachments = request.attachments === undefined ? [] : request.attachments.map(id => ({ attachmentId: id, name: `file-${id}.png`, byteSize: 8, mediaType: 'image/png' }))
    const message = { messageRef: `message:${sequence}`, channelRef: request.channelRef, threadRef: 'thread:1', ...(asTask ? { taskRef: 'task:1' } : {}), sender: 'member:human', body: request.body, ...(attachments.length === 0 ? {} : { attachments }), topLevel: true, sequence, occurredAt: '2026-08-21T10:00:00.000Z' }
    viewItems = [{ message, mentions: [], ...(task === undefined ? {} : { task, taskNumber: 1 }), thread, claimOwners: [], messageCount: 1, lastActivityAt: message.occurredAt }]
    return { ok: true as const, value: { kind: 'committed' as const, receipt: {}, message, ...(task === undefined ? {} : { task }), thread, attention: [], directMarkers: [] } }
  })
  let changeVersion = 0
  let changeFailure: string | undefined
  const generationListeners = new Set<() => void>()
  const changeWaiters = new Set<{ request: AgentTeamChangesRequest; wake(): void }>()
  const wakeAll = (): void => {
    changeVersion += 1
    for (const waiter of changeWaiters) waiter.wake()
  }
  const publishPresence = (): void => {
    changeVersion += 1
    for (const waiter of changeWaiters) if (waiter.request.scope?.kind === 'presence') waiter.wake()
  }
  const connection = {
    generation: {
      getSnapshot: () => changeFailure === undefined ? {} as never : undefined,
      subscribe: (listener: () => void) => { generationListeners.add(listener); return () => { generationListeners.delete(listener) } },
    },
  }
  const reply = vi.fn(async (request: AgentTeamReplyRequest) => {
    const top = viewItems[0]!
    const message = { ...(top.message as object), messageRef: 'message:human-reply', sender: 'member:human', body: request.body, topLevel: false, sequence: request.baseRevision + 1 }
    const thread = { ...(top.thread as object), revision: request.baseRevision + 1 }
    viewItems = [{ ...top, thread, mentions: [], messageCount: 2 }, { ...top, message, thread, mentions: [], messageCount: 2 }]
    return { ok: true as const, value: { kind: 'committed', receipt: {}, message, task: top.task, thread, attention: [], directMarkers: [] } }
  })
  const promoteThread = vi.fn(async (request: { requestId: string; workspaceId: string; threadRef: string; baseRevision: number }) => {
    const top = viewItems.find(item => (item.thread as { threadRef: string }).threadRef === request.threadRef) ?? viewItems[0]
    if (top === undefined) return { ok: false as const, error: { message: 'thread missing' } }
    const task = { taskRef: 'task:1', channelRef: 'channel:engineering', threadRef: request.threadRef, status: 'todo', resolution: 'open' }
    const thread = { ...(top.thread as object), taskRef: task.taskRef, revision: request.baseRevision + 1 }
    const activity = { activityRef: 'activity:promoted', kind: 'promote' as const, taskRef: task.taskRef, threadRef: request.threadRef, actor: 'member:human', sequence: request.baseRevision + 1 }
    // A promoted Task is brand-new with no Claims, so the Host projects no owners.
    viewItems = viewItems.map(item => ({ ...item, task, thread, taskNumber: 1, claimOwners: [] }))
    return { ok: true as const, value: { kind: 'committed' as const, receipt: {}, activity, task, thread } }
  })
  const changeTask = vi.fn(async (request: { action: 'accept' | 'close' | 'reopen' }) => {
    const top = viewItems[0]!
    const task = { ...(top.task as object),
      status: request.action === 'reopen' ? 'todo' : request.action === 'accept' ? 'done' : 'closed',
      resolution: request.action === 'reopen' ? 'open' : request.action === 'accept' ? 'accepted' : 'closed' }
    const thread = { ...(top.thread as object), revision: (top.thread as { revision: number }).revision + 1 }
    // Accept, close, and reopen all land outside the live statuses, so the
    // Host projects no owners after any of them.
    viewItems = viewItems.map(item => ({ ...item, task, thread, claimOwners: [] }))
    return { ok: true as const, value: { kind: 'committed', receipt: {}, activity: { activityRef: `activity:${request.action}`, taskRef: 'task:1', threadRef: 'thread:1', actor: 'member:human', kind: request.action, sequence: (thread.revision as number) + 10 }, task, thread, claims: viewClaims } }
  })
  // Each read consumes the queue head as its remainingUnreadCount: the page's
  // auto-drain loop keeps issuing fresh-requestId reads until a zero, so the
  // queue supplies every round the way the Host's bounded batches would.
  const remainingUnreadCounts = [...(options?.remainingUnreadCounts ?? [])]
  const readThread = vi.fn(async ({ requestId, taskRef, threadRef }: { requestId?: string; taskRef?: string; threadRef?: string }) => {
    void requestId
    const top = viewItems.find(item => (threadRef !== undefined && (item.thread as { threadRef: string }).threadRef === threadRef)
      || (taskRef !== undefined && (item.task as { taskRef?: string } | undefined)?.taskRef === taskRef)) ?? viewItems[0]
    if (top === undefined) return { ok: false as const, error: { message: 'thread missing' } }
    const remainingUnreadCount = remainingUnreadCounts.length > 0 ? remainingUnreadCounts.shift()! : 0
    // A durable read consumes this reader's mention markers: the Inbox double
    // drops the rows of the Thread that was read, like the Host's projection.
    // The Thread asked for names those rows even when the bench holds no view
    // of it — an Inbox row is its own Thread, and a read of one is exactly what
    // empties it — so the fallback view only stands in for a task-only read.
    const readThreadRef = threadRef ?? (top.thread as { threadRef?: string }).threadRef
    inboxRows = inboxRows.filter(row => ((row.item as { thread?: { threadRef?: string } }).thread?.threadRef) !== readThreadRef)
    return { ok: true as const, value: {
      receipt: {}, task: top.task, thread: top.thread, claims: viewClaims,
      anchor: top.message, anchorMentions: [], facts: [...viewItems.map(item => ({ fact: { kind: 'message' as const, sequence: (item.message as { sequence: number }).sequence, message: item.message, mentions: (item as { mentions?: string[] }).mentions ?? [] }, unread: false, direct: false })), ...viewActivities.map(activity => ({ fact: { kind: 'activity' as const, sequence: activity.sequence as number, activity }, unread: false, direct: false }))],
      readThroughSequence: (top.thread as { revision: number }).revision, remainingUnreadCount, consumedDirectMarkers: [],
    } }
  })
  const loadThreadHistory = vi.fn(async ({ taskRef, threadRef }: AgentTeamThreadHistoryRequest) => {
    const top = viewItems.find(item => (threadRef !== undefined && (item.thread as { threadRef: string }).threadRef === threadRef)
      || (taskRef !== undefined && (item.task as { taskRef?: string } | undefined)?.taskRef === taskRef)) ?? viewItems[0]
    if (top === undefined) return { ok: false as const, error: { message: 'thread missing' } }
    return { ok: true as const, value: { task: top.task, thread: top.thread, anchor: top.message, anchorMentions: [], claims: viewClaims, facts: [], cursor: 0, hasMore: false } }
  })
  // The Human author follows every seeded Thread; tests override the set to
  // drive the mention-candidate ranking.
  const threadFollowers = [...(options?.seedFollowers ?? ['member:human'])]
  const threadObservations = vi.fn(async ({ taskRef, threadRef }: { taskRef?: string; threadRef?: string }) => {
    void taskRef
    void threadRef
    return { ok: true as const, value: { items: [], followers: threadFollowers } }
  })
  // Human-private Thread bookmarks. Tests seed the set; the toggle mock mutates
  // it so star state and the favorites list stay consistent inside one test.
  const favoriteThreadRefs = new Set(options?.seedFavoriteThreadRefs ?? [])
  const threadFavorites = vi.fn(async (request: AgentTeamThreadFavoritesRequest) => {
    const favorites = [...favoriteThreadRefs].map((threadRef, index) => {
      const item = viewItems.find(candidate => (candidate.thread as { threadRef?: string } | undefined)?.threadRef === threadRef)
      const message = item?.message as { channelRef?: string; occurredAt?: string } | undefined
      const task = item?.task as { taskRef?: string } | undefined
      return {
        workspaceId: request.workspaceId,
        channelRef: message?.channelRef ?? request.channelRef ?? 'channel:engineering',
        channelName: 'engineering',
        threadRef,
        ...(task?.taskRef === undefined ? {} : { taskRef: task.taskRef, taskNumber: (item?.taskNumber as number | undefined) ?? 1 }),
        subject: `Seeded discussion ${threadRef}`,
        favoritedAt: message?.occurredAt ?? '2026-12-08T00:00:00.000Z',
        lastOccurredAt: message?.occurredAt ?? '2026-12-08T00:00:00.000Z',
        messageCount: (item?.messageCount as number | undefined) ?? 1,
        favoritedSequence: index + 1,
      }
    })
    return { ok: true as const, value: { favorites, hasMore: false } }
  })
  const setThreadFavorite = vi.fn(async (request: AgentTeamThreadFavoriteSetRequest) => {
    if (request.favorite) favoriteThreadRefs.add(request.threadRef)
    else favoriteThreadRefs.delete(request.threadRef)
    return { ok: true as const, value: { threadRef: request.threadRef, favorite: request.favorite } }
  })
  const resolveTaskRefs = vi.fn(async (request: { workspaceId: string; taskRefs: readonly string[] }) => {
    const numbers = new Map(viewItems.flatMap((item, index) => {
      const taskRef = (item.task as { taskRef?: string } | undefined)?.taskRef
      return taskRef === undefined ? [] : [[taskRef, index + 1] as const]
    }))
    // One Host-known Task lives outside the loaded channel timeline, so the
    // click fallback path has something real to resolve.
    const known = new Map(viewItems.flatMap(item => {
      const taskRef = (item.task as { taskRef?: string } | undefined)?.taskRef
      return taskRef === undefined ? [] : [[taskRef, item] as const]
    }))
    known.set('task:9c1b02aa-5d3e-4f0a-8b7c-1e2d3f4a5b6c', {
      task: { taskRef: 'task:9c1b02aa-5d3e-4f0a-8b7c-1e2d3f4a5b6c', channelRef: 'channel:engineering', threadRef: 'thread:9c1b02aa-5d3e-4f0a-8b7c-1e2d3f4a5b6d', status: 'todo', resolution: 'open' },
    })
    const resolved = request.taskRefs.flatMap(taskRef => {
      const item = known.get(taskRef) ?? [...known.values()].find(candidate => {
        const candidateRef = (candidate.task as { taskRef?: string } | undefined)?.taskRef
        return candidateRef !== undefined && candidateRef.startsWith(taskRef)
      })
      if (item === undefined) return []
      const task = item.task as { taskRef: string; channelRef: string; threadRef: string }
      return [{ taskRef: task.taskRef, channelRef: task.channelRef, threadRef: task.threadRef, taskNumber: numbers.get(task.taskRef) ?? 2 }]
    })
    return { ok: true as const, value: { resolved } }
  })
  // The Human Inbox double: rows are tagged per Workspace, and one call shape
  // serves every surface that reads the Inbox — the Human toast and the
  // Channel feed's Thread entries. It returns the Host's two slices: `items`
  // is the unread queue (mentions inside it, not alone, so `totalUnreadCount`
  // is the whole unread total while `directCount` stays the row's own mention
  // count), and a row seeded with no unread stands for the recent tail the
  // Host admits by participation instead.
  let inboxRows: Array<{ readonly workspaceId: string; readonly item: Record<string, unknown> }> = []
  const inbox = vi.fn(async ({ workspaceId }: { workspaceId: string }) => {
    const scoped = inboxRows.filter(row => row.workspaceId === workspaceId)
    const holdsUnread = (row: { readonly item: Record<string, unknown> }): boolean => ((row.item as { unreadCount?: number }).unreadCount ?? 0) > 0
    const items = scoped.filter(holdsUnread).map(row => row.item)
    const recent = scoped.filter(row => !holdsUnread(row)).map(row => row.item)
    const unread = items.reduce((sum, item) => sum + ((item as { unreadCount?: number }).unreadCount ?? 0), 0)
    const direct = items.reduce((sum, item) => sum + ((item as { directCount?: number }).directCount ?? 0), 0)
    return { ok: true as const, value: { humanMemberId: 'member:human', items, recent, totalUnreadCount: unread, totalDirectCount: direct } }
  })
  const seedInbox = (rows: ReadonlyArray<{ readonly workspaceId: string } & Record<string, unknown>>): void => {
    inboxRows = rows.map(row => ({ workspaceId: row.workspaceId, item: row as Record<string, unknown> }))
    wakeAll()
  }
  // The Message Center double: one read shape answers both faces, tagged per
  // Workspace like the Inbox double. Rows carry the whole Host row so specs
  // assert what the projection says (sender, processing evidence, reply
  // context) rather than a reshaped bench-only summary.
  let messageCenterTopics: Array<{ readonly workspaceId: string; readonly row: Record<string, unknown> }> = []
  let messageCenterMessages: Array<{ readonly workspaceId: string; readonly row: Record<string, unknown> }> = []
  let messageCenterFailure: string | undefined
  const messageCenter = vi.fn(async (request: AgentTeamMessageCenterRequest) => {
    const { workspaceId, view } = request
    if (messageCenterFailure !== undefined) return { ok: false as const, error: { message: messageCenterFailure } }
    if (view === 'topics') {
      const topics = messageCenterTopics.filter(entry => entry.workspaceId === workspaceId).map(entry => entry.row)
      return { ok: true as const, value: { view: 'topics' as const, humanMemberId: 'member:human', topics, hasMore: false } }
    }
    // The Host filters by direction (the ledger messageCenter); the double
    // mirrors that, so a pinned-direction face reads back what that face
    // would really show instead of the whole bench.
    const direction = request.direction
    const messages = messageCenterMessages
      .filter(entry => entry.workspaceId === workspaceId)
      .filter(entry => direction === undefined || direction === 'all' || (entry.row as { direction?: string }).direction === direction)
      .map(entry => entry.row)
    return { ok: true as const, value: { view: 'messages' as const, humanMemberId: 'member:human', ...(request.memberId === undefined ? {} : { memberId: request.memberId }), messages, hasMore: false } }
  })
  /** Seed the discussion rows every Message Center topics read answers with. */
  const seedMessageCenterTopics = (rows: ReadonlyArray<{ readonly workspaceId: string } & Record<string, unknown>>): void => {
    messageCenterTopics = rows.map(row => ({ workspaceId: row.workspaceId, row: row as Record<string, unknown> }))
    wakeAll()
  }
  /** Seed the message rows every Message Center messages read answers with. */
  const seedMessageCenterMessages = (rows: ReadonlyArray<{ readonly workspaceId: string } & Record<string, unknown>>): void => {
    messageCenterMessages = rows.map(row => ({ workspaceId: row.workspaceId, row: row as Record<string, unknown> }))
    wakeAll()
  }
  /** Make the next Message Center reads refuse, or clear the refusal. */
  const failMessageCenter = (message?: string): void => {
    messageCenterFailure = message
  }
  // The digest double: opening a Thread asks for a recap, and every bench
  // answer is seeded here. The default is a quiet no-decision digest so
  // Thread specs never trip on the panel; `seedDigest` reshapes it and
  // `failDigest` refuses the call the way an unavailable route would.
  let digestValue: Record<string, unknown> = { summary: '测试速览', keyPoints: [], needsHumanDecision: false }
  let digestFailing = false
  const summarizeThread = vi.fn(async () => digestFailing
    ? { ok: false as const, error: { message: 'digest unavailable' } }
    : { ok: true as const, value: { digest: digestValue, modelUsed: { provider: 'test', model: 'test-model' }, revision: 5 } })
  /** Seed the digest the next Thread opening answers with. */
  const seedDigest = (next: Record<string, unknown>): void => {
    digestValue = { ...digestValue, ...next }
    digestFailing = false
  }
  /** Make the next digest reads refuse, or clear the refusal. */
  const failDigest = (failing = true): void => {
    digestFailing = failing
  }
  // The Human Task-list double: one `tasks` call per browsed Workspace reads
  // the seeded rows, and `changeTasks` mutates them the way the ledger's
  // per-Task commits would — accept lands a row in done, close in closed — so
  // the batch bar drives the page through the same remote the Host serves.
  let taskRows: Array<{ workspaceId: string; row: Record<string, unknown> }> = []
  const tasks = vi.fn(async ({ workspaceId }: { workspaceId: string }) => ({
    ok: true as const,
    value: { humanMemberId: 'member:human', tasks: taskRows.filter(entry => entry.workspaceId === workspaceId).map(entry => entry.row) },
  }))
  const changeTasks = vi.fn(async (request: { workspaceId: string; taskRefs: readonly string[]; action: 'accept' | 'close' | 'reopen' }) => {
    const outcomes = request.taskRefs.map(taskRef => {
      const entry = taskRows.find(candidate => candidate.workspaceId === request.workspaceId && candidate.row.taskRef === taskRef)
      if (entry === undefined) return { kind: 'failed' as const, taskRef, reason: `unknown Task ref '${taskRef}'` }
      // The board's reopen returns a terminal row to open standing — the
      // ledger re-derives the lane from the surviving Claims, and the double
      // projects that as a todo row the way an unclaimed reopen reads.
      entry.row = request.action === 'reopen'
        ? { ...entry.row, status: 'todo', resolution: 'open' }
        : { ...entry.row, status: request.action === 'accept' ? 'done' : 'closed', resolution: request.action === 'accept' ? 'accepted' : 'closed' }
      return { kind: 'committed' as const, taskRef, receipt: {}, task: {}, thread: {}, activity: {} }
    })
    wakeAll()
    return { ok: true as const, value: { outcomes } }
  })
  /** Seed the Task list every Workspace read answers with. */
  const seedTasks = (rows: ReadonlyArray<{ workspaceId: string; row: Record<string, unknown> }>): void => {
    taskRows = [...rows]
    wakeAll()
  }
  // The per-Member working-queue double: the Agents panel reads it next to the
  // roster on every refresh, and `seedMemberTasks` shapes the queues the rows'
  // task line and the queue dialog render. A row without a workspaceId answers
  // every Workspace read, so single-Workspace specs need no scoping.
  let memberTaskQueues: ReadonlyArray<{ workspaceId?: string; queue: Record<string, unknown> }> = []
  const memberTasks = vi.fn(async ({ workspaceId }: { workspaceId: string }) => ({
    ok: true as const,
    value: { humanMemberId: 'member:human', queues: memberTaskQueues.filter(entry => entry.workspaceId === undefined || entry.workspaceId === workspaceId).map(entry => entry.queue) },
  }))
  /** Seed the per-Member working queues every Workspace read answers with. */
  const seedMemberTasks = (rows: ReadonlyArray<{ workspaceId?: string; queue: Record<string, unknown> }>): void => {
    memberTaskQueues = rows.map(({ workspaceId, queue }) => (workspaceId === undefined ? { queue } : { workspaceId, queue }))
    wakeAll()
  }
  // The Agents panel's queue-dialog write doubles: committed answers whose
  // only job is to let the spec assert the exact ledger request the dialog
  // authored — the projection refresh comes from the seeded memberTasks read.
  const queueAssign = vi.fn(async () => ({ ok: true as const, value: { kind: 'committed' as const, receipt: {}, memberId: '', queue: [] } }))
  const queueAmend = vi.fn(async () => ({ ok: true as const, value: { kind: 'committed' as const, receipt: {}, memberId: '', queue: [] } }))
  const queueReassign = vi.fn(async () => ({ ok: true as const, value: { kind: 'committed' as const, receipt: {}, entry: {}, fromMemberId: '', toMemberId: '', toQueue: [] } }))
  // The Human free-approval double: the Host injects its own actor, commits
  // the ledger decision, and the Member row moves only through the workspace
  // wake. The double moves the seeded row exactly the committed operation
  // would (granted → free, denied → idle, mark cleared) but never wakes the
  // change stream — specs fire `seedMemberRows` themselves, which is what
  // proves the row never flips on the click.
  const memberFreeDecide = vi.fn(async (request: AgentTeamMemberFreeDecideRequest) => {
    memberRows = memberRows.map(entry => {
      if (entry.member.memberId !== request.memberId) return entry
      // The pending mark is dropped, not set to undefined: an optional that
      // stays absent is what the projection (and exactOptionalPropertyTypes)
      // expects of a cleared mark.
      const { freeRequest: _cleared, ...member } = entry.member
      return {
        ...entry,
        member: { ...member, workStatus: request.decision === 'granted' ? 'free' as const : 'idle' as const },
      }
    })
    const member = memberRows.find(entry => entry.member.memberId === request.memberId)
    return { ok: true as const, value: { kind: 'committed' as const, receipt: {}, member: member?.member ?? {}, decision: request.decision } }
  })
  /** Replace the roster every members read answers with, then wake the workspaces — the production refresh path after a Member-scoped commit. */
  const seedMemberRows = (rows: ReadonlyArray<Record<string, unknown>>): void => {
    memberRows = rows as typeof memberRows
    wakeAll()
  }
  const changes = vi.fn(async function* (request: AgentTeamChangesRequest, signal?: AbortSignal) {
    let pending = false
    let resume: (() => void) | undefined
    const waiter = { request, wake: () => { pending = true; resume?.() } }
    const abort = () => resume?.()
    changeWaiters.add(waiter)
    signal?.addEventListener('abort', abort, { once: true })
    try {
      if (changeFailure !== undefined) throw new RemoteStreamCarrierError(changeFailure)
      yield { version: changeVersion }
      while (!signal?.aborted) {
        if (!pending) await new Promise<void>(resolve => { resume = resolve })
        resume = undefined
        if (signal?.aborted) return
        if (changeFailure !== undefined) throw new RemoteStreamCarrierError(changeFailure)
        pending = false
        yield { version: changeVersion }
      }
    } finally {
      changeWaiters.delete(waiter)
      signal?.removeEventListener('abort', abort)
    }
  })
  const failChanges = (message = 'transport down'): void => { changeFailure = message; wakeAll() }
  const recoverChanges = (): void => {
    changeFailure = undefined
    for (const listener of generationListeners) listener()
  }
  const publishAgentReply = () => {
    const top = viewItems[0]!
    // The reply and the Claim it carries are newer facts than the opener, so
    // the Thread's newest instant moves: that difference is what the feed's
    // "last activity" reads.
    const activityAt = '2026-08-21T10:03:00.000Z'
    viewClaims = [{ claimRef: 'claim:1', taskRef: 'task:1', threadRef: 'thread:1', owner: 'member:builder', direction: 'Implement API', normalizedDirection: 'implement api', state: 'active' }]
    // The feed reads owners off the item the way the Host projects them — the
    // active Claim's owner while its Task is still live — so the fake carries
    // the same owners instead of leaving the seeded empty set behind.
    const taskStatus = (top.task as { status?: string } | undefined)?.status
    const claimOwners = taskStatus === 'in_progress' || taskStatus === 'in_review'
      ? [{ memberId: 'member:builder', name: 'builder' }]
      : []
    viewItems = [{ ...top, messageCount: 2, lastActivityAt: activityAt, claimOwners }, { ...top, messageCount: 2, lastActivityAt: activityAt, claimOwners, message: { ...(top.message as object), messageRef: 'message:reply', sender: 'member:builder', body: 'agent reply', topLevel: false, sequence: 3, occurredAt: activityAt } }]
    viewActivities = [{ activityRef: 'activity:claim', taskRef: 'task:1', threadRef: 'thread:1', actor: 'member:builder', kind: 'claim', claimRef: 'claim:1', sequence: 4 }]
    wakeAll()
  }
  /** Simulates an externally driven channel/membership commit reaching every workspace waiter. */
  const seedChannel = (channel: Record<string, unknown>) => { channels = [...channels, channel] }
  const publishChannelUpdate = () => { wakeAll() }
  // The Human profile doubles: the profile page and every seat that names or
  // draws the Human read the same Remotes, and the Host writes the page makes
  // land in the same seeded value — so one rename visibly moves the page, the
  // timeline, and the member refs together.
  let humanProfileValue: { name: string; avatarRef?: string; version: string; repoUrl: string; updateAvailable: boolean; latestVersion?: string } = {
    name: 'human',
    version: '0.1.13',
    repoUrl: 'https://github.com/grantyuan/dsh-crew',
    updateAvailable: false,
    ...options?.humanProfile,
  }
  // Both seeded before the Team Client mounts, so the first demand-driven read
  // answers with exactly what the test asked for.
  let humanProfileFailure: string | undefined = options?.humanProfileFailure
  let humanProfileWriteFailure: string | undefined
  const humanProfile = vi.fn(async () => humanProfileFailure === undefined
    ? { ok: true as const, value: { ...humanProfileValue } }
    : { ok: false as const, error: { message: humanProfileFailure } })
  const getHumanAvatar = vi.fn(async (_request: { avatarRef: string }) => ({
    ok: true as const,
    value: { name: 'avatar.png', mediaType: 'image/png', byteSize: 3, bytesBase64: 'AAAA' },
  }))
  const putHumanAvatar = vi.fn(async (_request: { name: string; mediaType?: string; bytesBase64: string }) => ({
    ok: true as const,
    value: { avatarRef: 'avatar:1', path: '/human/v1/avatar:1/avatar.png', name: 'avatar.png', byteSize: 3, mediaType: 'image/png' },
  }))
  const removeHumanAvatar = vi.fn(async (_request: { avatarRef: string }) => ({ ok: true as const, value: { removed: true } }))
  // The Host owns the profile write and answers with the resolved name +
  // avatarRef, so the bench refuses exactly where the Host refuses: before
  // anything is stored.
  const setHumanProfile = vi.fn(async (request: { name?: string; avatarRef?: string | null }) => {
    if (humanProfileWriteFailure !== undefined) return { ok: false as const, error: { message: humanProfileWriteFailure } }
    if (typeof request.name === 'string') humanProfileValue = { ...humanProfileValue, name: request.name }
    if (request.avatarRef === null) {
      const { avatarRef: _avatarRef, ...rest } = humanProfileValue
      humanProfileValue = rest
    } else if (typeof request.avatarRef === 'string') humanProfileValue = { ...humanProfileValue, avatarRef: request.avatarRef }
    const { version: _version, repoUrl: _repoUrl, updateAvailable: _updateAvailable, latestVersion: _latestVersion, ...profile } = humanProfileValue
    return { ok: true as const, value: profile }
  })
  /** Seed the Human profile every identity read answers with. */
  const seedHumanProfile = (next: Partial<typeof humanProfileValue>): void => {
    humanProfileValue = { ...humanProfileValue, ...next }
  }
  /** Make the next profile reads fail, or clear the failure. */
  const failHumanProfile = (message?: string): void => {
    humanProfileFailure = message
  }
  /** Make the next profile writes fail, or clear the failure. */
  const failHumanProfileWrite = (message?: string): void => {
    humanProfileWriteFailure = message
  }
  // The environment check double: one read, no write, seeded before the Team
  // Client mounts because its projection reads on the first subscriber.
  let environmentValue: EnvironmentSeed & { readonly verdict: 'ok' | 'out-of-range' | 'undetermined' } = {
    verdict: 'ok',
    bundleVersion: '0.1.15',
    dshVersion: '0.1.7-rc.1',
    certifiedDshVersion: '0.1.7-rc.1',
    supportRange: { lower: '0.1.7-rc.1', upper: '0.1.8' },
    ...options?.environment,
  }
  let environmentFailure: string | undefined = options?.environmentFailure
  const environment = vi.fn(async () => environmentFailure === undefined
    ? { ok: true as const, value: { ...environmentValue } }
    : { ok: false as const, error: { message: environmentFailure } })
  /** Seed the environment report every check read answers with. */
  const seedEnvironment = (next: Partial<typeof environmentValue>): void => {
    environmentValue = { ...environmentValue, ...next }
  }
  /** Make the next environment reads fail, or clear the failure. */
  const failEnvironment = (message?: string): void => {
    environmentFailure = message
  }

  // rc.1: the runtime owns one TestRemote; the bench scripts the namespaces
  // the mounted features reach (remote.<name> injects included) and attaches
  // the change-stream and generated-remote-mount faces the shipped double
  // refuses by contract.
  const topics = vi.fn(async (_request: AgentTeamTopicListRequest) => ({ ok: true as const, value: { items: [] } }))
  const topicBroadcasts = vi.fn(async (_request: AgentTeamTopicBroadcastsRequest) => ({ ok: true as const, value: { items: [], hasMore: false } }))
  const revokeTopicSubscription = vi.fn(async (_request: AgentTeamTopicRevokeSubscriptionRequest) => ({ ok: true as const, value: { active: false } }))
  const wakeTopics = (): void => {
    changeVersion += 1
    for (const waiter of changeWaiters) if (waiter.request.scope?.kind === 'topics') waiter.wake()
  }
  runtime.remote.provideNamespaces({
    models: { catalog: modelCatalog },
    agentTeam: { members, joinWorkspace, leaveWorkspace, addMember, view: viewChannels, inbox, messageCenter, tasks, memberTasks, queueAssign, queueAmend, queueReassign, memberFreeDecide, readThread, threadHistory: loadThreadHistory, threadObservations, threadFavorites, setThreadFavorite, summarizeThread, putAttachment, getAttachment, createChannel, updateChannel, archiveChannel, updateMember, changeMemberStopState, recoverMember, clearMemberContext, compactMemberContext, memberSessions, memberSessionTranscript, archiveMember, joinChannel, removeChannelMember, sendMessage, reply, changeTask, changeTasks, promoteThread, resolveTaskRefs, changes, environment, humanProfile, setHumanProfile, putHumanAvatar, getHumanAvatar, removeHumanAvatar, topics, topicBroadcasts, revokeTopicSubscription },
  })
  Object.assign(runtime.remote, {
    $stream: <T,>(options: ConstructorParameters<typeof RemoteStream<T>>[1]) => new RemoteStream(connection, options),
    $mount: async () => async () => {},
  })
  runtime.ctx.provide('connection', { isLoopback: true, generation: { getSnapshot: () => ({}) }, state: { getSnapshot: () => ({}) }, rpc: {}, reconnect: vi.fn(), registerGenerationSource: vi.fn(), start: vi.fn(), stop: vi.fn() })
  await runtime.sessions.add({ id: 'ordinary-session', summary: { title: 'Ordinary', cwd: '/work/alpha' } })
  // The workspace service restores the Human's saved selection at boot; the
  // bench seeds the same `mainView` retention so return-target captures see
  // a live selection.
  mainReference = runtime.sessions.retain('ordinary-session' as never, { source: 'mainView' })
  await runtime.workspaces.update((draft) => {
    draft.items = [
      { workspaceId: 'w1' as WorkspaceId, title: 'Alpha', path: '/work/alpha', sessionIds: ['session:alpha-1', 'session:alpha-2'], createdAt: '2026-01-02T03:04:05.000Z', updatedAt: '2026-02-03T04:05:06.000Z' },
      { workspaceId: 'w2' as WorkspaceId, title: 'Beta', path: '/work/beta', sessionIds: [], createdAt: '2026-03-04T05:06:07.000Z', updatedAt: '2026-03-05T06:07:08.000Z' },
    ] as never
  })
  await runtime.root.declare({
    sidebar: { kind: 'single', scope: 'root' },
    main: { kind: 'keyed', scope: 'root' },
    rightbar: { kind: 'single', scope: 'root' },
    'shell.overlay': { kind: 'list', scope: 'root' },
  } as never, Frame as never)
  // The right column stays unclaimed by the Team now; the bench occupies it
  // with the TabHost. The host declares the keyed tab seat as its own
  // children (render authority per SlotCore), dispatches one occurrence per
  // open tab, and fakes only the tabInfo hook the shipped Sidebar would bind.
  type TeamTabHostProps = PropsRenderSlots<'sidebar.right.pane.tab'>
  function TeamTabHost({ renderSlot }: TeamTabHostProps) {
    const state = useSyncExternalStore(tabStore.subscribe, tabStore.getSnapshot, tabStore.getSnapshot)
    // Only the active tab's body mounts — the shipped Sidebar's default
    // (keepMounted off), and what the dock did with one pane: inactive tab
    // bodies are absent from the DOM, so page queries address one surface.
    const active = state.tabs.find(tab => tab.id === state.activeId)
    if (active === undefined) return <section data-team-tab-host />
    return <section data-team-tab-host>
      <div data-team-tab={active.kind} data-team-tab-revision={String(active.revision)}>
        {renderSlot('sidebar.right.pane.tab', {}, {
          entryKey: `agent-team.${active.kind}`,
          hookContext: {
            tab: { id: active.id, kind: active.kind, contentId: active.contentId, title: active.kind, navigation: { address: active.contentId, params: active.params, revision: active.revision }, signal: new AbortController().signal },
            actions: { close: () => { closeTab(active.id) }, bindCommands: () => () => {}, openResource, openTab },
          } as never,
        })}
      </div>
    </section>
  }
  runtime.slots.register({
    name: 'rightbar',
    children: {
      'sidebar.right.pane.tab': {
        kind: 'keyed',
        scope: 'session',
        inject: { hooks: { tabInfo: (_standard: unknown, context: { readonly tab: unknown; readonly actions?: unknown }) => () => ({ tab: { ...context.tab as object, actions: context.actions } }) } },
      },
    },
  } as never, TeamTabHost as never)
  // rc.2.2 moves the Session header's context-menu trigger behind the shipped
  // context-menu module's standard-root props; the bench mounts the real
  // module so the conversation seat receives the production hook.
  await runtime.mount({ inject: [...injectContextMenu], apply: applyContextMenu }, syncedConfig({ resolutionTimeoutMs: 1000 }))
  await runtime.mount({ inject: [...injectSidebar], apply: applySidebar })
  // The shipped ConversationRoot occupies the conversation seat — the same
  // surface production mounts — so member-session specs assert the
  // session-maybe seat's adoption semantics (remount on no-session) through
  // real element identity of the root's [data-phase] node.
  await runtime.mount({ inject: [...injectConversation], apply: applyConversation }, syncedConfig({ busyEnter: 'queue', maxConcurrentFileUploads: 2 }))
  const disposeWorkspace = runtime.slots.register({ name: 'sidebar.workspaces', priority: 0 }, BaselineWorkspace as never)
  const disposeSettings = runtime.slots.register({ name: 'sidebar.settings', priority: 0 }, BaselineSettings as never)
  const team = await runtime.mount({ inject: [...inject], apply })
  const view = runtime.renderRoot()
  return { runtime, team, view, sidebarTabTypes: tabTypes, openResource, openTab, teamTabs: () => tabStore.getSnapshot().tabs, failSidebarOpens: (active: boolean) => { throwOpens.active = active }, disposeWorkspace, disposeSettings, openRightbar, closeRightbar, sidebarColumn: { isExpanded, toggleExpanded }, members, humanProfile, setHumanProfile, getHumanAvatar, putHumanAvatar, removeHumanAvatar, seedHumanProfile, failHumanProfile, failHumanProfileWrite, environment, seedEnvironment, failEnvironment, joinWorkspace, leaveWorkspace, addMember, status, viewChannels, createChannel, updateChannel, archiveChannel, putAttachment, getAttachment, updateMember, changeMemberStopState, recoverMember, clearMemberContext, compactMemberContext, memberSessions, memberSessionTranscript, archiveMember, modelCatalog, joinChannel, removeChannelMember, sendMessage, reply, changeTask, changeTasks, promoteThread, resolveTaskRefs, publishAgentReply, publishPresence, seedChannel, publishChannelUpdate, failChanges, recoverChanges, readThread, loadThreadHistory, threadObservations, threadFavorites, setThreadFavorite, changes, inbox, seedInbox, messageCenter, seedMessageCenterTopics, seedMessageCenterMessages, failMessageCenter, tasks, seedTasks, memberTasks, seedMemberTasks, topics, topicBroadcasts, revokeTopicSubscription, wakeTopics, queueAssign, queueAmend, queueReassign, memberFreeDecide, seedMemberRows, openSession, summarizeThread, seedDigest, failDigest }
}
