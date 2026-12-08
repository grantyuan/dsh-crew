// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, waitFor, within } from '@testing-library/react'
import type { WorkspaceId } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { AgentTeamChannelRef, AgentTeamInbox, AgentTeamMemberId, AgentTeamMessageCenterRequest, AgentTeamTaskRef, AgentTeamThreadFavorite, AgentTeamThreadFavorites, AgentTeamThreadRef, AgentTeamView } from '@grantyuan/dsh-crew/types'
import type { TeamKey } from '../src/client/locales.ts'
import { zh } from '../src/client/locales.ts'
import { TeamDraftStore } from '../src/client/drafts.ts'
import { teamChannelAddress, teamThreadAddress } from '../src/client/team-address.ts'
import { TEAM_CHANNEL_KIND, TEAM_MESSAGES_KIND, TEAM_SESSION_HISTORY_KIND, TEAM_THREAD_KIND, TEAM_TOPICS_KIND } from '../src/client/team-tab-types.ts'
import { TeamSidebarTabBody } from '../src/client/TeamSidebarTabBody.tsx'
import type { TeamSidebarTabBodyProps } from '../src/client/slots.ts'

/**
 * The sidebar tab body is a thin resolver: the page under it must render what
 * the tab's own address and params name, never the navigation snapshot's
 * current face. These benches render the body with a stubbed tab occurrence
 * (the shipped Sidebar's store and panes are out of this package's scope) and
 * assert the mount reads land on the right Workspace, Channel, Thread, or
 * Member — including two Channel tabs living independently at once.
 */

const workspace = 'w1' as WorkspaceId

const EMPTY_VIEW = {
  humanMemberId: 'member:human',
  workspaces: [], channels: [], members: [], tasks: [], threads: [], taskNumbers: [],
  items: [], activeTaskThreads: [], claims: [], activities: [],
  cursor: 0, hasMore: false,
} as unknown as AgentTeamView

const EMPTY_INBOX = {
  humanMemberId: 'member:human', items: [], recent: [], totalUnreadCount: 0, totalDirectCount: 0,
} as unknown as AgentTeamInbox

// useSyncExternalStore re-entrants forever when getSnapshot returns a fresh
// object every read; both doubles hand back the same reference, like the real
// TeamNavigation and TeamHumanIdentity do.
const NAVIGATION_SNAPSHOT = { mode: 'team' as const, workspaceId: workspace }
const IDENTITY_SNAPSHOT = { status: 'ready', name: 'Yus', updateAvailable: false } as const
const WORKSPACES_STATE = { items: [{ workspaceId: 'w1', title: 'Alpha' }] }

function bodyProps(tab: { readonly kind: string; readonly address: string; readonly params?: Record<string, unknown> | undefined }) {
  const remotes = {
    loadChannels: vi.fn(async () => ({ ok: true as const, value: EMPTY_VIEW })),
    loadMembers: vi.fn(async () => ({ ok: true as const, value: [] })),
    loadInbox: vi.fn(async () => ({ ok: true as const, value: EMPTY_INBOX })),
    loadTasks: vi.fn(async () => ({ ok: true as const, value: { tasks: [], taskNumbers: [] } })),
    topics: vi.fn(async () => ({ ok: true as const, value: { items: [] } })),
    topicBroadcasts: vi.fn(async () => ({ ok: true as const, value: { items: [], hasMore: false } })),
    revokeTopicSubscription: vi.fn(async () => ({ ok: true as const, value: { active: false } })),
    loadMessageCenter: vi.fn(async (request: AgentTeamMessageCenterRequest) => ({ ok: true as const, value: request.view === 'topics'
      ? { view: 'topics' as const, humanMemberId: 'member:human', topics: [], hasMore: false }
      : { view: 'messages' as const, humanMemberId: 'member:human', ...(request.memberId === undefined ? {} : { memberId: request.memberId }), messages: [], hasMore: false } })),
    // Union return type: the favorites benches below swap in a successful
    // projection to get the Thread header (and its star) to render.
    readThread: vi.fn(async (_request?: unknown): Promise<{ ok: true; value: Record<string, unknown> } | { ok: false; error: { message: string } }> => ({ ok: false, error: { message: 'bench' } })),
    loadThreadHistory: vi.fn(async () => ({ ok: false as const, error: { message: 'bench' } })),
    threadObservations: vi.fn(async () => ({ ok: true as const, value: { observations: [] } })),
    threadFavorites: vi.fn(async (): Promise<{ ok: true; value: AgentTeamThreadFavorites }> => ({ ok: true, value: { favorites: [], hasMore: false } })),
    setThreadFavorite: vi.fn(async () => ({ ok: true as const, value: { threadRef: 'thread:0', favorite: false } })),
    summarizeThread: vi.fn(async () => ({ ok: false as const, error: { message: 'bench' } })),
    putAttachment: vi.fn(async () => ({ ok: true as const, value: {} })),
    getAttachment: vi.fn(async () => ({ ok: false as const, error: { message: 'bench' } })),
    sendMessage: vi.fn(async () => ({ ok: true as const, value: {} })),
    joinChannel: vi.fn(async () => ({ ok: true as const, value: {} })),
    removeChannelMember: vi.fn(async () => ({ ok: true as const, value: {} })),
    reply: vi.fn(async () => ({ ok: true as const, value: {} })),
    editMessage: vi.fn(async () => ({ ok: true as const, value: {} })),
    recallMessage: vi.fn(async () => ({ ok: true as const, value: {} })),
    changeTask: vi.fn(async () => ({ ok: true as const, value: {} })),
    changeTasks: vi.fn(async () => ({ ok: true as const, value: {} })),
    promoteThread: vi.fn(async () => ({ ok: true as const, value: {} })),
    resolveTaskRefs: vi.fn(async () => ({ ok: true as const, value: {} })),
    resolveThreadRefs: vi.fn(async () => ({ ok: true as const, value: {} })),
    loadMemberSessions: vi.fn(async () => ({ ok: true as const, value: [] })),
    loadMemberSessionTranscript: vi.fn(async () => ({ ok: true as const, value: { events: [], cursor: 0, hasMore: false } })),
    loadExternalContext: vi.fn(async () => ({ ok: true as const, value: {} })),
  }
  // Stable snapshot references: useSyncExternalStore re-entrants forever when
  // getSnapshot returns a fresh object every read.
  const props = {
    useTabInfo: () => ({
      tab: {
        id: `tab:${tab.kind}:${tab.address}`,
        kind: tab.kind,
        contentId: tab.address,
        title: tab.kind,
        navigation: { address: tab.address, params: tab.params, revision: 1 },
        signal: new AbortController().signal,
      },
    }),
    useWorkspaces: (selector: (state: { items: readonly { workspaceId: string; title: string }[] }) => unknown) => selector(WORKSPACES_STATE),
    t: (key: TeamKey) => zh[key],
    navigation: { getSnapshot: () => NAVIGATION_SNAPSHOT, subscribe: () => () => {} },
    humanIdentity: { getSnapshot: () => IDENTITY_SNAPSHOT, subscribe: () => () => {} },
    subscribeChanges: () => () => {},
    drafts: new TeamDraftStore(),
    selectWorkspace: vi.fn(),
    selectThread: vi.fn(),
    selectChannel: vi.fn(),
    backFromThread: vi.fn(),
    backToChannels: vi.fn(),
    exitSessionHistory: vi.fn(),
    openMemberSession: vi.fn(),
    ...remotes,
  }
  return { props, remotes }
}

describe('Team sidebar tab body', () => {
  afterEach(cleanup)

  it('renders the Channel its own address names, reading through it', async () => {
    const address = teamChannelAddress(workspace, 'channel:a' as AgentTeamChannelRef)
    const { props, remotes } = bodyProps({ kind: TEAM_CHANNEL_KIND, address })
    const { container } = render(<TeamSidebarTabBody {...(props as unknown as TeamSidebarTabBodyProps)} />)
    await waitFor(() => expect(remotes.loadChannels).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: 'w1', channelRef: 'channel:a' })))
    expect(container.querySelector('[data-team-welcome]')).toBeNull()
  })

  it('keeps two Channel tabs for two refs independent of one another', async () => {
    const first = bodyProps({ kind: TEAM_CHANNEL_KIND, address: teamChannelAddress(workspace, 'channel:a' as AgentTeamChannelRef) })
    const second = bodyProps({ kind: TEAM_CHANNEL_KIND, address: teamChannelAddress(workspace, 'channel:b' as AgentTeamChannelRef) })
    render(<TeamSidebarTabBody {...(first.props as unknown as TeamSidebarTabBodyProps)} />)
    render(<TeamSidebarTabBody {...(second.props as unknown as TeamSidebarTabBodyProps)} />)
    await waitFor(() => expect(first.remotes.loadChannels).toHaveBeenCalledWith(expect.objectContaining({ channelRef: 'channel:a' })))
    await waitFor(() => expect(second.remotes.loadChannels).toHaveBeenCalledWith(expect.objectContaining({ channelRef: 'channel:b' })))
    expect(first.remotes.loadChannels).not.toHaveBeenCalledWith(expect.objectContaining({ channelRef: 'channel:b' }))
  })

  it('rides the Thread address plus the channel/task context the open carried', async () => {
    const { props, remotes } = bodyProps({
      kind: TEAM_THREAD_KIND,
      address: teamThreadAddress(workspace, 'thread:9' as AgentTeamThreadRef),
      params: { channelRef: 'channel:a', taskNumber: 7 },
    })
    render(<TeamSidebarTabBody {...(props as unknown as TeamSidebarTabBodyProps)} />)
    await waitFor(() => expect(remotes.loadThreadHistory).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: 'w1', threadRef: 'thread:9' })))
    // The context the open carried rides the supplemental view read, not the
    // history request — same precedence the dock's tab gave it.
    await waitFor(() => expect(remotes.loadChannels).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: 'w1', threadRef: 'thread:9', channelRef: 'channel:a' })))
  })

  it('renders the global Topics page without forwarding the current Workspace', async () => {
    const { props, remotes } = bodyProps({ kind: TEAM_TOPICS_KIND, address: 'sidebar://page/team-topics' })
    const { container } = render(<TeamSidebarTabBody {...(props as unknown as TeamSidebarTabBodyProps)} />)
    await waitFor(() => expect(remotes.topics).toHaveBeenCalledWith({ limit: 50 }))
    await waitFor(() => expect(remotes.topicBroadcasts).toHaveBeenCalledWith({ limit: 50 }))
    expect(container.querySelector('[data-team-topics]')).not.toBeNull()
    expect(container.querySelector('[data-team-welcome]')).toBeNull()
  })

  it('renders a parameterized Agent Message Center from its own params', async () => {
    const { props, remotes } = bodyProps({ kind: TEAM_MESSAGES_KIND, address: 'sidebar://page/team-message-center', params: { memberId: 'member:iris', workspaceId: 'w1' } })
    remotes.loadMessageCenter.mockImplementation(async request => ({ ok: true as const, value: request.view === 'topics'
      ? { view: 'topics' as const, humanMemberId: 'member:human', topics: [], hasMore: false }
      : { view: 'messages' as const, humanMemberId: 'member:human', ...(request.memberId === undefined ? {} : { memberId: request.memberId }), messages: [], hasMore: false } }))
    const { container } = render(<TeamSidebarTabBody {...(props as unknown as TeamSidebarTabBodyProps)} />)
    await waitFor(() => expect(remotes.loadMessageCenter).toHaveBeenCalledWith(expect.objectContaining({
      workspaceId: 'w1', view: 'messages', memberId: 'member:iris', direction: 'received',
    })))
    expect(container.querySelector('[data-team-messages]')).not.toBeNull()
    expect(container.querySelector('[data-team-welcome]')).toBeNull()
  })

  it('opens a Member session history from its page params, and welcomes without them', async () => {
    const opened = bodyProps({ kind: TEAM_SESSION_HISTORY_KIND, address: 'sidebar://page/team-session-history', params: { memberId: 'member:iris', workspaceId: 'w1' } })
    const { container: openedBox } = render(<TeamSidebarTabBody {...(opened.props as unknown as TeamSidebarTabBodyProps)} />)
    await waitFor(() => expect(opened.remotes.loadMemberSessions).toHaveBeenCalledWith({ memberId: 'member:iris' }))
    expect(openedBox.querySelector('[data-team-welcome]')).toBeNull()
    const bare = bodyProps({ kind: TEAM_SESSION_HISTORY_KIND, address: 'sidebar://page/team-session-history', params: undefined })
    const { container: bareBox } = render(<TeamSidebarTabBody {...(bare.props as unknown as TeamSidebarTabBodyProps)} />)
    expect(bareBox.querySelector('[data-team-welcome]')).not.toBeNull()
  })

  it('draws the welcome surface for an unclaimed address or a kind no Team type registered', () => {
    const crossed = bodyProps({ kind: TEAM_CHANNEL_KIND, address: teamThreadAddress(workspace, 'thread:9' as AgentTeamThreadRef) })
    const { container: crossedBox } = render(<TeamSidebarTabBody {...(crossed.props as unknown as TeamSidebarTabBodyProps)} />)
    expect(crossedBox.querySelector('[data-team-welcome]')).not.toBeNull()
    const unknown = bodyProps({ kind: 'some-other-kinds-tab', address: 'dsh-resource://file/session/s1/a.md' })
    const { container: unknownBox } = render(<TeamSidebarTabBody {...(unknown.props as unknown as TeamSidebarTabBodyProps)} />)
    expect(unknownBox.querySelector('[data-team-welcome]')).not.toBeNull()
  })
})

/**
 * The Thread star and the channel 收藏 view ride the same Human-private
 * favorites read/write pair. These benches drive the real pages through the
 * tab body with stubbed remotes: the star toggles non-optimistically off the
 * favorites read, and the favorites list loads once on the first switch to the
 * segment, then only on demand.
 */
describe('Thread favorites', () => {
  afterEach(cleanup)

  const favoriteRow: AgentTeamThreadFavorite = {
    workspaceId: workspace, channelRef: 'channel:a' as AgentTeamChannelRef, channelName: 'a',
    threadRef: 'thread:9' as AgentTeamThreadRef, taskRef: 'task:9' as AgentTeamTaskRef, taskNumber: 9,
    subject: 'Seeded discussion', favoritedAt: '2026-12-08T00:00:00.000Z',
    lastOccurredAt: '2026-12-08T00:00:00.000Z', messageCount: 2, favoritedSequence: 1,
  }

  function threadHeaderProps(threadFavoritesValue?: AgentTeamThreadFavorites) {
    const { props, remotes } = bodyProps({
      kind: TEAM_THREAD_KIND,
      address: teamThreadAddress(workspace, 'thread:9' as AgentTeamThreadRef),
      params: { channelRef: 'channel:a' },
    })
    remotes.readThread.mockImplementation(async () => ({ ok: true as const, value: {
      task: undefined,
      thread: { threadRef: 'thread:9', taskRef: undefined, revision: 1 },
      anchor: { messageRef: 'message:1', channelRef: 'channel:a', threadRef: 'thread:9', taskRef: undefined, sender: 'member:human', body: 'seed', topLevel: true, sequence: 1, occurredAt: '2026-12-08T00:00:00.000Z' },
      anchorMentions: [], claims: [], facts: [], cursor: 0, hasMore: false,
    } }))
    if (threadFavoritesValue !== undefined) {
      remotes.threadFavorites.mockImplementation(async () => ({ ok: true as const, value: threadFavoritesValue }))
    }
    return { props, remotes }
  }

  it('stars an unstarred Thread from the thread header and flips the label', async () => {
    const { props, remotes } = threadHeaderProps()
    const { container } = render(<TeamSidebarTabBody {...(props as unknown as TeamSidebarTabBodyProps)} />)
    const star = await waitFor(() => {
      const button = container.querySelector<HTMLButtonElement>('button[aria-pressed]')
      expect(button, 'the header star').not.toBeNull()
      // The star stays disabled until the favorites read lands.
      expect(button!.disabled).toBe(false)
      return button!
    })
    expect(star.getAttribute('aria-pressed')).toBe('false')
    expect(star.getAttribute('aria-label')).toBe('收藏')
    fireEvent.click(star)
    await waitFor(() => expect(remotes.setThreadFavorite).toHaveBeenCalledWith(expect.objectContaining({
      workspaceId: 'w1', threadRef: 'thread:9', favorite: true,
    })))
    await waitFor(() => expect(star.getAttribute('aria-pressed')).toBe('true'))
    expect(star.getAttribute('aria-label')).toBe('取消收藏')
  })

  it('shows an already-starred Thread as pressed and un-stars it on click', async () => {
    const { props, remotes } = threadHeaderProps({ favorites: [favoriteRow], hasMore: false })
    const { container } = render(<TeamSidebarTabBody {...(props as unknown as TeamSidebarTabBodyProps)} />)
    const star = await waitFor(() => {
      const button = container.querySelector<HTMLButtonElement>('button[aria-pressed]')
      expect(button, 'the header star').not.toBeNull()
      expect(button!.disabled).toBe(false)
      return button!
    })
    expect(star.getAttribute('aria-pressed')).toBe('true')
    expect(star.getAttribute('aria-label')).toBe('取消收藏')
    fireEvent.click(star)
    await waitFor(() => expect(remotes.setThreadFavorite).toHaveBeenCalledWith(expect.objectContaining({
      workspaceId: 'w1', threadRef: 'thread:9', favorite: false,
    })))
    await waitFor(() => expect(star.getAttribute('aria-pressed')).toBe('false'))
  })

  it('loads the channel favorites list on the first switch only, then on demand', async () => {
    const { props, remotes } = bodyProps({ kind: TEAM_CHANNEL_KIND, address: teamChannelAddress(workspace, 'channel:a' as AgentTeamChannelRef) })
    remotes.threadFavorites.mockImplementation(async () => ({ ok: true as const, value: { favorites: [favoriteRow], hasMore: false } }))
    const { container } = render(<TeamSidebarTabBody {...(props as unknown as TeamSidebarTabBodyProps)} />)
    // The timeline is the first view: entering the channel reads no favorites.
    await waitFor(() => expect(remotes.loadChannels).toHaveBeenCalled())
    expect(remotes.threadFavorites).not.toHaveBeenCalled()
    fireEvent.click(container.querySelector('#team-channel-view-favorites')!)
    await waitFor(() => expect(remotes.threadFavorites).toHaveBeenCalledTimes(1))
    expect(remotes.threadFavorites).toHaveBeenCalledWith({ workspaceId: 'w1', channelRef: 'channel:a', limit: 100 })
    const panel = await waitFor(() => {
      const node = container.querySelector('#team-channel-view-favorites-panel')
      expect(node, 'the favorites panel').not.toBeNull()
      return node as HTMLElement
    })
    expect(within(panel).getByText('Seeded discussion')).not.toBeNull()
    // The refresh button re-reads on demand.
    fireEvent.click(within(panel).getByRole('button', { name: '刷新收藏' }))
    await waitFor(() => expect(remotes.threadFavorites).toHaveBeenCalledTimes(2))
    // Switching away and back does not re-read: the tried flag owns first entry.
    fireEvent.click(container.querySelector('#team-channel-view-timeline')!)
    expect(remotes.threadFavorites).toHaveBeenCalledTimes(2)
    fireEvent.click(container.querySelector('#team-channel-view-favorites')!)
    expect(remotes.threadFavorites).toHaveBeenCalledTimes(2)
  })

  it('opens a favorite row in its Thread and un-stars it in place', async () => {
    const { props, remotes } = bodyProps({ kind: TEAM_CHANNEL_KIND, address: teamChannelAddress(workspace, 'channel:a' as AgentTeamChannelRef) })
    remotes.threadFavorites.mockImplementation(async () => ({ ok: true as const, value: { favorites: [favoriteRow], hasMore: false } }))
    const { container } = render(<TeamSidebarTabBody {...(props as unknown as TeamSidebarTabBodyProps)} />)
    fireEvent.click(container.querySelector('#team-channel-view-favorites')!)
    const panel = await waitFor(() => {
      const node = container.querySelector('#team-channel-view-favorites-panel')
      expect(node, 'the favorites panel').not.toBeNull()
      return node as HTMLElement
    })
    const rowButton = within(panel).getByText('Seeded discussion').closest('button')
    expect(rowButton, 'the favorite row opens its Thread').not.toBeNull()
    fireEvent.click(rowButton!)
    expect(props.selectThread).toHaveBeenCalledWith('thread:9', 'channel:a', 'task:9', 9)
    const unstar = within(panel).getByRole('button', { name: '取消收藏' })
    fireEvent.click(unstar)
    await waitFor(() => expect(remotes.setThreadFavorite).toHaveBeenCalledWith(expect.objectContaining({
      workspaceId: 'w1', threadRef: 'thread:9', favorite: false,
    })))
    await waitFor(() => expect(within(panel).queryByText('Seeded discussion')).toBeNull())
  })
})

