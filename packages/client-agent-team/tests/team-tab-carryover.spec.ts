import { describe, expect, it } from 'vitest'
import type { SidebarRightNavigationParams, TabRecord } from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import {
  carriedTabKeyOf,
  carriedTeamTabOf,
  TEAM_CARRY_TAB_KINDS,
  TeamTabCarryOver,
  type CarryOverSidebarFace,
} from '../src/client/team-tab-carryover.ts'

const channelAddress = 'dsh-resource://team/channel/w1/general'

/** Records every open attempt and lets a test fire the registered close handlers. */
class FakeSidebar implements CarryOverSidebarFace {
  screen: string | undefined = undefined
  expanded = true
  readonly tabs = new Map<string, { id: string; kind: string; contentId: string }[]>()
  readonly params = new Map<string, unknown>()
  readonly opened: { via: 'resource' | 'tab'; target: string; params?: unknown }[] = []
  openThrows = 0
  readonly closeHandlers = new Map<string, ((sessionId: string, tab: TabRecord) => void)[]>()

  onScreenSession(): string | undefined {
    return this.screen
  }

  tabsIn(sessionId: string): readonly TabRecord[] {
    const tabs = this.tabs.get(sessionId)
    if (tabs === undefined) throw new Error(`no surface for ${sessionId}`)
    return tabs.map(tab => ({ id: tab.id as never, kind: tab.kind, contentId: tab.contentId, title: '' }))
  }

  openResource(address: string, options?: { readonly params?: SidebarRightNavigationParams }): void {
    this.record('resource', address, options?.params)
  }

  openTab(kind: string, options?: { readonly params?: SidebarRightNavigationParams }): void {
    this.record('tab', kind, options?.params)
  }

  isExpanded(): boolean {
    return this.expanded
  }

  registerCloseHandler(kind: string, handler: (sessionId: string, tab: TabRecord) => void): () => void {
    const handlers = this.closeHandlers.get(kind) ?? []
    handlers.push(handler)
    this.closeHandlers.set(kind, handlers)
    return () => {
      const index = handlers.indexOf(handler)
      if (index >= 0) handlers.splice(index, 1)
    }
  }

  /** Fire the close handlers for one tab, as the Sidebar does before removal. */
  closeTab(sessionId: string, tab: TabRecord): void {
    for (const handler of this.closeHandlers.get(tab.kind) ?? []) handler(sessionId as never, tab)
  }

  private record(via: 'resource' | 'tab', target: string, params: SidebarRightNavigationParams | undefined): void {
    if (this.openThrows > 0) {
      this.openThrows -= 1
      throw new Error('sidebarRight: no session surface is mounted')
    }
    this.opened.push({ via, target, params })
  }
}

/** A bounded frame scheduler: `runFrames` pops exactly that many tasks. */
class FakeClock {
  private readonly queue: (() => void)[] = []
  readonly schedule = (fn: () => void): void => {
    this.queue.push(fn)
  }
  runFrames(frames: number): void {
    for (let index = 0; index < frames; index++) this.queue.shift()?.()
  }
}

function makeCarryOver(
  face: FakeSidebar,
  options?: { readonly teamMode?: boolean },
): { carry: TeamTabCarryOver; clock: FakeClock } {
  const clock = new FakeClock()
  const carry = new TeamTabCarryOver(face, {
    paramsOf: (sessionId, tabId) => face.params.get(`${sessionId}|${tabId}`) as SidebarRightNavigationParams | undefined,
    isTeamMode: () => options?.teamMode ?? true,
    schedule: clock.schedule,
  })
  return { carry, clock }
}

function faceWithChannelTab(sessionId: string): FakeSidebar {
  const face = new FakeSidebar()
  face.screen = sessionId
  face.tabs.set(sessionId, [{ id: 'tab-1', kind: 'team-channel', contentId: channelAddress }])
  face.params.set(`${sessionId}|tab-1`, { channelRef: 'general' })
  return face
}

function faceOn(sessionId: string): FakeSidebar {
  const face = new FakeSidebar()
  face.screen = sessionId
  face.tabs.set(sessionId, [])
  return face
}

describe('carriedTeamTabOf', () => {
  it('captures a channel tab with its whole address and params', () => {
    const params = { channelRef: 'general' } as never
    expect(carriedTeamTabOf({ id: 't1', kind: 'team-channel', contentId: channelAddress }, params))
      .toEqual({ kind: 'team-channel', address: channelAddress, params })
  })

  it('captures a thread tab the same way', () => {
    const address = 'dsh-resource://team/thread/w1/t9'
    expect(carriedTeamTabOf({ id: 't2', kind: 'team-thread', contentId: address }, undefined))
      .toEqual({ kind: 'team-thread', address, params: undefined })
  })

  it('keeps the list pages kind-only, without opener params', () => {
    const params = { channelRef: 'general' } as never
    expect(carriedTeamTabOf({ id: 't3', kind: 'team-tasks', contentId: 'dsh-resource://team/tasks' }, params))
      .toEqual({ kind: 'team-tasks', address: 'dsh-resource://team/tasks', params: undefined })
    expect(carriedTeamTabOf({ id: 't4', kind: 'team-topics', contentId: 'dsh-resource://team/topics' }, params))
      .toEqual({ kind: 'team-topics', address: 'dsh-resource://team/topics', params: undefined })
  })

  it('keeps a Message Center tab without params and skips a history page without its Member id', () => {
    expect(carriedTeamTabOf({ id: 't5', kind: 'team-message-center', contentId: 'dsh-resource://team/messages' }, undefined))
      .toEqual({ kind: 'team-message-center', address: 'dsh-resource://team/messages', params: undefined })
    expect(carriedTeamTabOf({ id: 't6', kind: 'team-session-history', contentId: 'dsh-resource://team/history/x' }, undefined)).toBeUndefined()
    const memberParams = { memberId: 'member:iris' } as never
    expect(carriedTeamTabOf({ id: 't6', kind: 'team-session-history', contentId: 'dsh-resource://team/history/x' }, memberParams))
      .toEqual({ kind: 'team-session-history', address: 'dsh-resource://team/history/x', params: memberParams })
  })

  it('drops foreign tab kinds', () => {
    expect(carriedTeamTabOf({ id: 't7', kind: 'conversation', contentId: 'z' }, undefined)).toBeUndefined()
  })
})

describe('carriedTabKeyOf', () => {
  it('keys resources by kind and whole address', () => {
    expect(carriedTabKeyOf({ kind: 'team-thread', address: 'dsh-resource://team/thread/w1/t9', params: undefined }))
      .toBe('team-thread:dsh-resource://team/thread/w1/t9')
  })

  it('keys the list pages by kind alone', () => {
    expect(carriedTabKeyOf({ kind: 'team-tasks', address: 'a', params: undefined })).toBe('team-tasks')
    expect(carriedTabKeyOf({ kind: 'team-topics', address: 'b', params: undefined })).toBe('team-topics')
  })

  it('keys Member pages by their params, so two archives never collide', () => {
    expect(carriedTabKeyOf({ kind: 'team-message-center', address: 'a', params: { memberId: 'member:iris', workspaceId: 'w1' } as never }))
      .toBe('team-message-center:member:iris:w1')
    expect(carriedTabKeyOf({ kind: 'team-message-center', address: 'a/x', params: { memberId: 'member:jack', workspaceId: 'w2' } as never }))
      .toBe('team-message-center:member:jack:w2')
    expect(carriedTabKeyOf({ kind: 'team-message-center', address: 'a/y', params: undefined }))
      .toBe('team-message-center::')
    expect(carriedTabKeyOf({ kind: 'team-session-history', address: 'b', params: { memberId: 'member:iris' } as never }))
      .toBe('team-session-history:member:iris:')
  })
})

describe('TeamTabCarryOver', () => {
  it('carries the departing Session Team tabs to the arriving one, with params', () => {
    const face = faceWithChannelTab('sess-a')
    const { carry, clock } = makeCarryOver(face)
    face.screen = 'sess-b'
    face.tabs.set('sess-b', [])
    carry.onScreenChanged('sess-a', 'sess-b')
    clock.runFrames(6)
    expect(face.opened).toEqual([{ via: 'resource', target: channelAddress, params: { channelRef: 'general' } }])
  })

  it('carries by default when the departure was never sampled', () => {
    const face = faceWithChannelTab('sess-a')
    const { carry, clock } = makeCarryOver(face)
    face.screen = 'sess-b'
    face.tabs.set('sess-b', [])
    carry.onScreenChanged('sess-a', 'sess-b')
    clock.runFrames(6)
    expect(face.opened).toHaveLength(1)
  })

  it('does not duplicate a tab the arriving Session already stands for', () => {
    const face = faceWithChannelTab('sess-a')
    const { carry, clock } = makeCarryOver(face)
    face.screen = 'sess-b'
    face.tabs.set('sess-b', [{ id: 'tab-9', kind: 'team-channel', contentId: channelAddress }])
    face.params.set('sess-b|tab-9', { channelRef: 'general' })
    carry.onScreenChanged('sess-a', 'sess-b')
    clock.runFrames(6)
    expect(face.opened).toEqual([])
  })

  it('does not resurrect a tab the Human closed on the arriving Session', () => {
    const face = faceWithChannelTab('sess-a')
    const { carry, clock } = makeCarryOver(face)
    carry.registerCloseHandlers()
    expect(TEAM_CARRY_TAB_KINDS.every(kind => (face.closeHandlers.get(kind) ?? []).length === 1)).toBe(true)
    face.closeTab('sess-b', { id: 'tab-9', kind: 'team-channel', contentId: channelAddress, title: '' } as never)
    face.screen = 'sess-b'
    face.tabs.set('sess-b', [])
    carry.onScreenChanged('sess-a', 'sess-b')
    clock.runFrames(6)
    expect(face.opened).toEqual([])
  })

  it('does not carry when the departing column was collapsed', () => {
    const face = faceWithChannelTab('sess-a')
    face.expanded = false
    const { carry, clock } = makeCarryOver(face)
    // Sample A's collapsed column first, as a real switch would.
    carry.onScreenChanged(undefined, 'sess-a')
    clock.runFrames(4)
    face.screen = 'sess-b'
    face.tabs.set('sess-b', [])
    carry.onScreenChanged('sess-a', 'sess-b')
    clock.runFrames(6)
    expect(face.opened).toEqual([])
  })

  it('re-samples while the Session stays on screen, so a later collapse still stops the carry', () => {
    const face = faceWithChannelTab('sess-a')
    const { carry, clock } = makeCarryOver(face)
    carry.onScreenChanged(undefined, 'sess-a')
    clock.runFrames(4) // first sample lands: expanded
    face.expanded = false
    clock.runFrames(31) // re-sample lands on the interval: collapsed
    face.screen = 'sess-b'
    face.tabs.set('sess-b', [])
    carry.onScreenChanged('sess-a', 'sess-b')
    clock.runFrames(6)
    expect(face.opened).toEqual([])
  })

  it('stays out of the way outside Team mode', () => {
    const face = faceWithChannelTab('sess-a')
    const { carry, clock } = makeCarryOver(face, { teamMode: false })
    face.screen = 'sess-b'
    face.tabs.set('sess-b', [])
    carry.onScreenChanged('sess-a', 'sess-b')
    clock.runFrames(6)
    expect(face.opened).toEqual([])
  })

  it('retries while the arriving store has not been adopted yet', () => {
    const face = faceWithChannelTab('sess-a')
    face.openThrows = 2
    const { carry, clock } = makeCarryOver(face)
    face.screen = 'sess-b'
    face.tabs.set('sess-b', [])
    carry.onScreenChanged('sess-a', 'sess-b')
    clock.runFrames(8)
    expect(face.openThrows).toBe(0)
    expect(face.opened).toEqual([{ via: 'resource', target: channelAddress, params: { channelRef: 'general' } }])
  })

  it('abandons the pass when a newer switch moves the screen on', () => {
    const face = faceWithChannelTab('sess-a')
    face.openThrows = 100
    const { carry, clock } = makeCarryOver(face)
    face.screen = 'sess-b'
    face.tabs.set('sess-b', [])
    carry.onScreenChanged('sess-a', 'sess-b')
    // A newer switch lands before any open succeeds.
    face.screen = 'sess-c'
    face.tabs.set('sess-c', [])
    clock.runFrames(10)
    expect(face.opened).toEqual([])
  })

  it('does not carry a session-history page that has no Member id', () => {
    const face = faceOn('sess-a')
    face.tabs.set('sess-a', [{ id: 'tab-h', kind: 'team-session-history', contentId: 'dsh-resource://team/history/none' }])
    face.params.set('sess-a|tab-h', { workspaceId: 'w1' })
    const { carry, clock } = makeCarryOver(face)
    face.screen = 'sess-b'
    face.tabs.set('sess-b', [])
    carry.onScreenChanged('sess-a', 'sess-b')
    clock.runFrames(6)
    expect(face.opened).toEqual([])
  })

  it('reopens a Member archive through the tab kind, with its params', () => {
    const face = faceOn('sess-a')
    face.tabs.set('sess-a', [{ id: 'tab-m', kind: 'team-message-center', contentId: 'dsh-resource://team/messages/iris' }])
    face.params.set('sess-a|tab-m', { memberId: 'member:iris', workspaceId: 'w1' })
    const { carry, clock } = makeCarryOver(face)
    face.screen = 'sess-b'
    face.tabs.set('sess-b', [])
    carry.onScreenChanged('sess-a', 'sess-b')
    clock.runFrames(6)
    expect(face.opened).toEqual([{ via: 'tab', target: 'team-message-center', params: { memberId: 'member:iris', workspaceId: 'w1' } }])
  })

  it('reopens the list pages without params', () => {
    const face = faceOn('sess-a')
    face.tabs.set('sess-a', [
      { id: 'tab-k', kind: 'team-tasks', contentId: 'dsh-resource://team/tasks' },
      { id: 'tab-p', kind: 'team-topics', contentId: 'dsh-resource://team/topics' },
    ])
    const { carry, clock } = makeCarryOver(face)
    face.screen = 'sess-b'
    face.tabs.set('sess-b', [])
    carry.onScreenChanged('sess-a', 'sess-b')
    clock.runFrames(6)
    expect(face.opened).toEqual([
      { via: 'tab', target: 'team-tasks', params: undefined },
      { via: 'tab', target: 'team-topics', params: undefined },
    ])
  })

  it('disposes its close handlers', () => {
    const face = faceOn('sess-a')
    const { carry } = makeCarryOver(face)
    carry.registerCloseHandlers()
    expect(face.closeHandlers.get('team-channel')?.length).toBe(1)
    carry.dispose()
    expect(face.closeHandlers.get('team-channel')?.length).toBe(0)
  })
})
