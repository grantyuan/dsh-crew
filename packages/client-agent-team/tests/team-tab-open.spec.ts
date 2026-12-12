import { describe, expect, it, vi } from 'vitest'
import type { SidebarRightNavigationParams } from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import type { WorkspaceId } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { AgentTeamChannelRef, AgentTeamMemberId, AgentTeamThreadRef } from '@grantyuan/dsh-crew/types'
import { teamChannelAddress, teamThreadAddress } from '../src/client/team-address.ts'
import { openTeamTabFor, type TeamTabOpenSidebarFace } from '../src/client/team-tab-open.ts'

const workspace = 'w1' as WorkspaceId
const channelRef = 'channel:engineering' as AgentTeamChannelRef
const threadRef = 'thread:9' as AgentTeamThreadRef
const memberId = 'member:iris' as AgentTeamMemberId

interface StandingTab {
  readonly id: string
  readonly kind: string
  readonly params?: SidebarRightNavigationParams
}

function recorder(standing: readonly StandingTab[] = []): {
  sidebarRight: TeamTabOpenSidebarFace
  openResource: ReturnType<typeof vi.fn>
  openTab: ReturnType<typeof vi.fn>
  focus: ReturnType<typeof vi.fn>
  toggleExpanded: ReturnType<typeof vi.fn>
  isExpanded: ReturnType<typeof vi.fn>
} {
  const openResource = vi.fn()
  const openTab = vi.fn()
  const focus = vi.fn()
  const toggleExpanded = vi.fn()
  const isExpanded = vi.fn(() => true)
  // The shipped tabsIn reads `this`; the mock throws without it so a destructured
  // call cannot pass silently (the real-app dup-tab failure mode this pins).
  const tabsIn = vi.fn(function (this: unknown) {
    if (this === undefined) throw new TypeError("Cannot read properties of undefined (reading 'adopted')")
    return standing
  })
  const sidebarRight = {
    mounted: { getSnapshot: () => 's1' },
    openResource,
    openTab,
    focus,
    isExpanded,
    toggleExpanded,
    tabsIn,
    tabDomain: {
      occurrence: vi.fn((sessionId: string, opts: { id: string }) => {
        const entry = standing.find(tab => tab.id === opts.id)
        if (entry === undefined) throw new Error(`sidebarRight: tab "${opts.id}" has no committed occurrence in session "${sessionId}"`)
        return { navigation: { getSnapshot: () => ({ address: 'standing', params: entry.params, revision: 0 }) } }
      }),
    },
  } as unknown as TeamTabOpenSidebarFace
  return { sidebarRight, openResource, openTab, focus, toggleExpanded, isExpanded }
}

describe('openTeamTabFor', () => {
  it('lands a Channel face by its address', () => {
    const { sidebarRight, openResource } = recorder()
    openTeamTabFor({ kind: 'channel', workspaceId: workspace, channelRef }, sidebarRight)
    expect(openResource).toHaveBeenCalledWith(teamChannelAddress(workspace, channelRef))
  })

  it('lands a Thread face with its context params and the locate anchor when given', () => {
    const { sidebarRight, openResource } = recorder()
    openTeamTabFor({ kind: 'thread', workspaceId: workspace, threadRef, channelRef, taskNumber: 7 }, sidebarRight, 42, 'message:42' as never)
    expect(openResource).toHaveBeenCalledWith(teamThreadAddress(workspace, threadRef), {
      params: { channelRef, taskNumber: 7, focusSequence: 42, locateMessageRef: 'message:42' },
    })
    openTeamTabFor({ kind: 'thread', workspaceId: workspace, threadRef, memberId }, sidebarRight, 42, 'message:42' as never)
    expect(openResource).toHaveBeenLastCalledWith(teamThreadAddress(workspace, threadRef), {
      params: { focusSequence: 42, locateMessageRef: 'message:42', locateMemberId: memberId },
    })
    openTeamTabFor({ kind: 'thread', workspaceId: workspace, threadRef }, sidebarRight)
    expect(openResource).toHaveBeenLastCalledWith(teamThreadAddress(workspace, threadRef), { params: {} })
  })

  it('opens list pages by kind and session history by its Member params', () => {
    const { sidebarRight, openTab } = recorder()
    openTeamTabFor({ kind: 'tasks' }, sidebarRight)
    openTeamTabFor({ kind: 'messages' }, sidebarRight)
    expect(openTab.mock.calls.map(call => call[0])).toEqual(['team-tasks', 'team-message-center'])
    openTeamTabFor({ kind: 'messages', memberId, workspaceId: workspace }, sidebarRight)
    expect(openTab).toHaveBeenLastCalledWith('team-message-center', { params: { memberId, workspaceId: workspace } })
    openTeamTabFor({ kind: 'sessionHistory', memberId, workspaceId: workspace }, sidebarRight)
    expect(openTab).toHaveBeenLastCalledWith('team-session-history', { params: { memberId, workspaceId: workspace } })
  })

  it('lands nothing for the overview face', () => {
    const { sidebarRight, openResource, openTab } = recorder()
    openTeamTabFor({ kind: 'overview', workspaceId: workspace }, sidebarRight)
    expect(openResource).not.toHaveBeenCalled()
    expect(openTab).not.toHaveBeenCalled()
  })

  it('swallows the no-session throw: the memory keeps the face for the replay', () => {
    const openResource = vi.fn(() => { throw new Error('sidebarRight: no session surface is mounted') })
    const openTab = vi.fn(() => { throw new Error('sidebarRight: no session surface is mounted') })
    const sidebarRight = { openResource, openTab } as unknown as TeamTabOpenSidebarFace
    expect(() => openTeamTabFor({ kind: 'thread', workspaceId: workspace, threadRef }, sidebarRight)).not.toThrow()
    expect(() => openTeamTabFor({ kind: 'tasks' }, sidebarRight)).not.toThrow()
  })

  it('lands nothing when the thread face lacks the Workspace its address needs', () => {
    const { sidebarRight, openResource } = recorder()
    openTeamTabFor({ kind: 'thread', threadRef }, sidebarRight, 5)
    openTeamTabFor({ kind: 'channel', channelRef }, sidebarRight)
    expect(openResource).not.toHaveBeenCalled()
  })

  it('reveals the standing Message Center tab instead of piling a second one', () => {
    const { sidebarRight, openTab, focus } = recorder([{ id: 't1', kind: 'team-message-center' }])
    openTeamTabFor({ kind: 'messages' }, sidebarRight)
    expect(focus).toHaveBeenCalledWith('t1')
    expect(openTab).not.toHaveBeenCalled()
  })

  it('matches a Member archive by its Member params and opens fresh for a foreign Member', () => {
    const { sidebarRight, openTab, focus } = recorder([
      { id: 't1', kind: 'team-message-center', params: { memberId } },
      { id: 'h1', kind: 'team-session-history', params: { memberId } },
    ])
    openTeamTabFor({ kind: 'messages', memberId, workspaceId: workspace }, sidebarRight)
    expect(focus).toHaveBeenCalledWith('t1')
    expect(openTab).not.toHaveBeenCalled()

    const other = recorder([{ id: 't1', kind: 'team-message-center', params: { memberId } }])
    openTeamTabFor({ kind: 'messages', memberId: 'member:builder' as AgentTeamMemberId }, other.sidebarRight)
    expect(other.focus).not.toHaveBeenCalled()
    expect(other.openTab).toHaveBeenCalledWith('team-message-center', { params: { memberId: 'member:builder' } })
  })

  it('reveals a standing session-history page by its Member params', () => {
    const { sidebarRight, openTab, focus } = recorder([{ id: 'h1', kind: 'team-session-history', params: { memberId } }])
    openTeamTabFor({ kind: 'sessionHistory', memberId }, sidebarRight)
    expect(focus).toHaveBeenCalledWith('h1')
    expect(openTab).not.toHaveBeenCalled()
  })

  it('expands a collapsed column before revealing a standing tab', () => {
    const { sidebarRight, focus, toggleExpanded, isExpanded } = recorder([{ id: 't1', kind: 'team-message-center' }])
    isExpanded.mockReturnValue(false)
    openTeamTabFor({ kind: 'messages' }, sidebarRight)
    expect(toggleExpanded).toHaveBeenCalled()
    expect(focus).toHaveBeenCalledWith('t1')
  })
})
