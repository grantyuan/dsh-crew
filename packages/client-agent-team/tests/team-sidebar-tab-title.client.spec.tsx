// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, waitFor } from '@testing-library/react'
import type { WorkspaceId } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { AgentTeamChannelRef, AgentTeamMemberId, AgentTeamThreadRef, AgentTeamView } from '@grantyuan/dsh-crew/types'
import type { TeamKey } from '../src/client/locales.ts'
import { zh } from '../src/client/locales.ts'
import { teamChannelAddress, teamThreadAddress } from '../src/client/team-address.ts'
import { TEAM_CHANNEL_KIND, TEAM_MESSAGES_KIND, TEAM_SESSION_HISTORY_KIND, TEAM_THREAD_KIND } from '../src/client/team-tab-types.ts'
import { TeamSidebarTabTitle } from '../src/client/TeamSidebarTabTitle.tsx'
import type { TeamSidebarTabTitleProps } from '../src/client/slots.ts'

/**
 * The tab chip is the only place a tab is named before it is opened, so the
 * title seat has to resolve what the tab IS: the Channel name behind the
 * address, the Thread's task number and opening-line gist, the Member handle
 * behind a Message Center or session-history tab. These benches render the
 * chip with a stubbed tab occurrence (the shipped Sidebar's store and panes
 * are out of this package's scope) and pin the resolved text, the static
 * fallback when a read fails or the fact is gone, and the one-read-per-identity
 * cache.
 */

const workspace = 'w1' as WorkspaceId

function channelView(channelRef: string, name: string) {
  return { channels: [{ channelRef, name }] } as unknown as AgentTeamView
}

function titleProps(tab: {
  readonly kind: string
  readonly address: string
  readonly params?: Record<string, unknown> | undefined
  readonly title: string
  readonly loadChannels?: ReturnType<typeof loadChannelsBench>
  readonly resolveThreadRefs?: ReturnType<typeof resolveThreadRefsBench>
  readonly loadMembers?: ReturnType<typeof loadMembersBench>
}) {
  const remotes = {
    loadChannels: tab.loadChannels ?? loadChannelsBench(),
    resolveThreadRefs: tab.resolveThreadRefs ?? resolveThreadRefsBench([]),
    loadMembers: tab.loadMembers ?? loadMembersBench([]),
  }
  const props = {
    useTabInfo: () => ({
      tab: {
        id: `tab:${tab.kind}:${tab.address}`,
        kind: tab.kind,
        contentId: tab.address,
        title: tab.title,
        navigation: { address: tab.address, params: tab.params, revision: 1 },
        signal: new AbortController().signal,
      },
    }),
    t: (key: TeamKey) => zh[key],
    ...remotes,
  }
  return { props, remotes }
}

function loadChannelsBench() {
  return vi.fn(async (_request?: unknown): Promise<{ ok: true; value: AgentTeamView } | { ok: false; error: { message: string } }> => ({ ok: false, error: { message: 'bench' } }))
}

function resolveThreadRefsBench(resolved: readonly Record<string, unknown>[]) {
  return vi.fn(async (_request?: unknown): Promise<{ ok: true; value: { resolved: readonly Record<string, unknown>[] } } | { ok: false; error: { message: string } }> => ({ ok: true, value: { resolved } }))
}

function loadMembersBench(members: readonly { readonly memberId: string; readonly handle: string }[]) {
  return vi.fn(async (_request?: unknown): Promise<{ ok: true; value: readonly Record<string, unknown>[] } | { ok: false; error: { message: string } }> => ({ ok: true, value: members.map(member => ({ member })) }))
}

describe('Team sidebar tab titles', () => {
  afterEach(cleanup)

  it('names a Channel tab with the channel it opened on', async () => {
    const channelRef = 'channel:eng' as AgentTeamChannelRef
    const loadChannels = vi.fn(async () => ({ ok: true as const, value: channelView('channel:eng', 'Engineering') }))
    const { props } = titleProps({
      kind: TEAM_CHANNEL_KIND,
      address: teamChannelAddress(workspace, channelRef),
      title: '频道',
      loadChannels,
    })
    const { container } = render(<TeamSidebarTabTitle {...(props as unknown as TeamSidebarTabTitleProps)} />)
    expect(container.textContent).toBe('频道')
    await waitFor(() => expect(container.textContent).toBe('# Engineering'))
    expect(loadChannels).toHaveBeenCalledWith({ workspaceId: 'w1', channelRef: 'channel:eng', includeActivities: false, limit: 1 })
  })

  it('names a Thread tab with its task number and opening-line gist', async () => {
    const threadRef = 'thread:9' as AgentTeamThreadRef
    const { props } = titleProps({
      kind: TEAM_THREAD_KIND,
      address: teamThreadAddress(workspace, threadRef),
      title: 'Thread',
      resolveThreadRefs: resolveThreadRefsBench([{ threadRef: 'thread:9', taskNumber: 7, title: 'First line gist' }]),
    })
    const { container } = render(<TeamSidebarTabTitle {...(props as unknown as TeamSidebarTabTitleProps)} />)
    await waitFor(() => expect(container.textContent).toBe('#7 First line gist'))
  })

  it('names a Thread tab without a task number by its gist alone', async () => {
    const threadRef = 'thread:11' as AgentTeamThreadRef
    const { props } = titleProps({
      kind: TEAM_THREAD_KIND,
      address: teamThreadAddress(workspace, threadRef),
      title: 'Thread',
      resolveThreadRefs: resolveThreadRefsBench([{ threadRef: 'thread:11', title: 'Standalone discussion' }]),
    })
    const { container } = render(<TeamSidebarTabTitle {...(props as unknown as TeamSidebarTabTitleProps)} />)
    await waitFor(() => expect(container.textContent).toBe('Standalone discussion'))
  })

  it('keeps the static title when the fact is gone or the read fails', async () => {
    const gone = titleProps({
      kind: TEAM_CHANNEL_KIND,
      address: teamChannelAddress(workspace, 'channel:archived' as AgentTeamChannelRef),
      title: '频道',
      loadChannels: vi.fn(async () => ({ ok: true as const, value: channelView('channel:other', 'Other') })),
    })
    const goneView = render(<TeamSidebarTabTitle {...(gone.props as unknown as TeamSidebarTabTitleProps)} />)
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(goneView.container.textContent).toBe('频道')
    cleanup()

    const failed = titleProps({
      kind: TEAM_CHANNEL_KIND,
      address: teamChannelAddress(workspace, 'channel:down' as AgentTeamChannelRef),
      title: '频道',
      loadChannels: vi.fn(async () => ({ ok: false as const, error: { message: 'bench' } })),
    })
    const failedView = render(<TeamSidebarTabTitle {...(failed.props as unknown as TeamSidebarTabTitleProps)} />)
    await waitFor(() => expect(failed.remotes.loadChannels).toHaveBeenCalled())
    expect(failedView.container.textContent).toBe('频道')
  })

  it('names a Message Center tab with the member handle and the page kind', async () => {
    const memberId = 'member:iris' as AgentTeamMemberId
    const { props, remotes } = titleProps({
      kind: TEAM_MESSAGES_KIND,
      address: 'sidebar://page/team-message-center',
      params: { memberId, workspaceId: workspace },
      title: '消息中心',
      loadMembers: loadMembersBench([{ memberId: 'member:iris', handle: 'iris' }]),
    })
    const { container } = render(<TeamSidebarTabTitle {...(props as unknown as TeamSidebarTabTitleProps)} />)
    await waitFor(() => expect(container.textContent).toBe('iris · 消息中心'))
    expect(remotes.loadMembers).toHaveBeenCalledWith({ workspaceId: 'w1' })
  })

  it('names a session-history tab with the member handle and the page kind', async () => {
    const memberId = 'member:kai' as AgentTeamMemberId
    const { props } = titleProps({
      kind: TEAM_SESSION_HISTORY_KIND,
      address: 'sidebar://page/team-session-history',
      params: { memberId, workspaceId: workspace },
      title: '会话记录',
      loadMembers: loadMembersBench([{ memberId: 'member:kai', handle: 'kai' }]),
    })
    const { container } = render(<TeamSidebarTabTitle {...(props as unknown as TeamSidebarTabTitleProps)} />)
    await waitFor(() => expect(container.textContent).toBe('kai · 会话记录'))
  })

  it('resolves each identity once and reuses the name for later occurrences', async () => {
    const channelRef = 'channel:cachetest' as AgentTeamChannelRef
    const address = teamChannelAddress(workspace, channelRef)
    const first = titleProps({ kind: TEAM_CHANNEL_KIND, address, title: '频道', loadChannels: vi.fn(async () => ({ ok: true as const, value: channelView('channel:cachetest', 'Cache Test') })) })
    const firstView = render(<TeamSidebarTabTitle {...(first.props as unknown as TeamSidebarTabTitleProps)} />)
    await waitFor(() => expect(firstView.container.textContent).toBe('# Cache Test'))
    cleanup()

    // A later occurrence of the same identity (remount, Session change, re-open)
    // reads the cache instead of the Host again.
    const second = titleProps({ kind: TEAM_CHANNEL_KIND, address, title: '频道', loadChannels: vi.fn(async () => ({ ok: true as const, value: channelView('channel:cachetest', 'Renamed Later') })) })
    const secondView = render(<TeamSidebarTabTitle {...(second.props as unknown as TeamSidebarTabTitleProps)} />)
    expect(secondView.container.textContent).toBe('# Cache Test')
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(second.remotes.loadChannels).not.toHaveBeenCalled()
    expect(secondView.container.textContent).toBe('# Cache Test')
  })
})
