// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, waitFor, within } from '@testing-library/react'
import { usePinnedBrowserLanguages } from '@deepseek-ai/dsh-client-test-runtime'
import { runtimeWithTeam } from './harness.tsx'
import { STORAGE_KEY } from '../src/client/navigation.ts'

usePinnedBrowserLanguages('zh-CN')
afterEach(() => {
  cleanup()
  delete (window.HTMLElement.prototype as { scrollIntoView?: unknown }).scrollIntoView
})
beforeEach(() => {
  localStorage.clear()
  Object.defineProperty(window.HTMLElement.prototype, 'scrollIntoView', { configurable: true, writable: true, value: vi.fn() })
})

/** One topics row as the Host emits it; workspaceId tags the source Workspace. */
function topicRow(workspaceId: string, threadRef: string, overrides: Record<string, unknown> = {}): { readonly workspaceId: string } & Record<string, unknown> {
  return {
    workspaceId,
    channelRef: 'channel:engineering',
    channelName: 'engineering',
    threadRef,
    subject: 'Roll out the new billing flow',
    openedAt: '2026-09-12T08:00:00.000Z',
    lastOccurredAt: '2026-09-13T04:00:00.000Z',
    lastActor: { memberId: 'member:iris', name: 'iris' },
    messageCount: 4,
    participantCount: 2,
    participants: [{ memberId: 'member:human', name: 'human' }, { memberId: 'member:iris', name: 'iris' }],
    unreadCount: 1,
    iParticipated: true,
    needsHumanDecision: false,
    claimOwners: [],
    newestSequence: 9,
    ...overrides,
  }
}

/** One 「我的消息」 row; the sequence is the row's own ledger position. */
function messageRow(workspaceId: string, sequence: number, overrides: Record<string, unknown> = {}): { readonly workspaceId: string } & Record<string, unknown> {
  return {
    workspaceId,
    channelRef: 'channel:engineering',
    channelName: 'engineering',
    threadRef: 'thread:w1',
    threadSubject: 'Roll out the new billing flow',
    messageRef: `message:${sequence}`,
    sequence,
    occurredAt: '2026-09-13T04:00:00.000Z',
    sender: { memberId: 'member:builder', name: 'builder' },
    recipients: [{ memberId: 'member:human', name: 'human' }],
    excerpt: 'Decision needed on the rollout',
    direction: 'received',
    via: 'thread',
    processing: { state: 'pending', basis: 'derived', evidence: [] },
    ...overrides,
  }
}

/** The rows one panel currently shows, in DOM order. */
function rowsOf(view: { container: HTMLElement }, marker: string): readonly HTMLElement[] {
  return [...view.container.querySelectorAll<HTMLElement>(`[${marker}]`)]
}

/** The first 「我的消息」 row after the tab switch, waited into existence. */
async function firstMessageRow(b: Awaited<ReturnType<typeof runtimeWithTeam>>): Promise<HTMLElement> {
  return waitFor(() => {
    const found = rowsOf(b.view, 'data-team-messages-message')[0]
    expect(found).toBeTruthy()
    return found!
  })
}

async function openCenter(b: Awaited<ReturnType<typeof runtimeWithTeam>>): Promise<void> {
  const card = await b.view.findByRole('button', { name: '消息中心' })
  fireEvent.click(card)
  await waitFor(() => expect(b.view.container.querySelector('[data-team-messages]')).toBeTruthy())
}

describe('Team Message Center surfaces', () => {
  it('groups topics by Workspace and Channel and opens a row Thread with the messages origin', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
    b.seedMessageCenterTopics([topicRow('w1', 'thread:w1'), topicRow('w2', 'thread:w2', { subject: 'Second workspace topic' })])
    await openCenter(b)
    // The Workspace is one heading and the Channel a nested one, so no row
    // repeats either name; the counts ride the headings, not the rows.
    expect(b.view.getByRole('heading', { name: /Alpha/ })).toBeTruthy()
    expect(b.view.getByRole('heading', { name: /Beta/ })).toBeTruthy()
    expect(b.view.getAllByRole('heading', { name: /engineering/ })).toHaveLength(2)
    const rows = rowsOf(b.view, 'data-team-messages-topic')
    expect(rows).toHaveLength(2)
    expect(rows[0]!.textContent).toContain('Roll out the new billing flow')
    expect(rows[1]!.textContent).toContain('Second workspace topic')
    expect(rows[0]!.textContent).toContain('我参与过')

    // A topic row opens its Thread with the Message Center as the origin, so
    // Back lands back here instead of on a Workspace overview.
    fireEvent.click(rows[0]!)
    await waitFor(() => expect(JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '')).toMatchObject({ threadRef: 'thread:w1', threadOrigin: 'messages' }))
    await b.runtime.dispose()
  })

  it('re-reads the center only when its 刷新 button is clicked', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
    b.seedMessageCenterMessages([messageRow('w1', 9)])
    await openCenter(b)
    // One read per visible Workspace (w1 Alpha + w2 Beta), and the first
    // entry is the only load; the click is the only re-read.
    await waitFor(() => expect(b.messageCenter).toHaveBeenCalledTimes(2))
    fireEvent.click(b.view.getByRole('button', { name: '刷新' }))
    await waitFor(() => expect(b.messageCenter).toHaveBeenCalledTimes(4))
    await b.runtime.dispose()
  })

  it('lists the addressed and sent Messages newest first with their processing trace', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
    b.seedMessageCenterMessages([
      messageRow('w1', 12, { direction: 'sent', sender: { memberId: 'member:human', name: 'human' } }),
      messageRow('w1', 9, { processing: { state: 'acknowledged', basis: 'derived', evidence: [{ kind: 'read', memberId: 'member:builder' }] } }),
      messageRow('w1', 7, { via: 'dm', dmPartner: { memberId: 'member:builder', name: 'builder' }, channelRef: undefined, channelName: undefined, threadRef: undefined, threadSubject: undefined, messageRef: undefined, dmOperationId: 'op:1' }),
    ])
    await openCenter(b)
    fireEvent.click(b.view.getByRole('tab', { name: '我的消息' }))
    const rows = await waitFor(() => {
      const found = rowsOf(b.view, 'data-team-messages-message')
      expect(found).toHaveLength(3)
      return found
    })
    // One global order, the ledger's own: newest sequence first. The direct
    // Message rides its own Channel group, so the two Thread rows are judged
    // in their own order and the DM row only by its lane.
    const threadRows = rows.filter(row => row.textContent.includes('私信') === false)
    expect(threadRows.map(row => row.getAttribute('data-direction'))).toEqual(['sent', 'received'])
    expect(threadRows[0]!.textContent).toContain('我发出的')
    expect(threadRows[1]!.textContent).toContain('发给我的')
    // The derived trace renders as a pill, worded as a state the reader can
    // act on; the ledger basis stays an inference, never a confirmation.
    expect(threadRows[0]!.textContent).toContain('待处理')
    expect(threadRows[1]!.textContent).toContain('已响应')
    // A direct Message names its lane and offers no Thread lane at all: no
    // locate and no inline reply, because the ledger holds no Thread for it.
    const dmRow = rows.find(row => row.textContent.includes('私信'))!
    expect(dmRow).toBeTruthy()
    expect(dmRow.querySelectorAll('button')).toHaveLength(0)
    await b.runtime.dispose()
  })

  it('pins the direction filter on the 「我发出的」 tab and releases it on 「我的消息」', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
    b.seedMessageCenterMessages([
      messageRow('w1', 12, { direction: 'sent', sender: { memberId: 'member:human', name: 'human' } }),
      messageRow('w1', 9),
      messageRow('w1', 5, { direction: 'sent', sender: { memberId: 'member:human', name: 'human' } }),
    ])
    await openCenter(b)
    fireEvent.click(b.view.getByRole('tab', { name: '我发出的' }))
    // The pinned face reads back only what this person wrote, the way
    // the Host's own direction filter would.
    const rows = await waitFor(() => {
      const found = rowsOf(b.view, 'data-team-messages-message')
      expect(found).toHaveLength(2)
      return found
    })
    expect(rows.every(row => row.getAttribute('data-direction') === 'sent')).toBe(true)
    // The tab and the dropdown are two controls over one state: the
    // dropdown follows the pinned tab, and choosing another direction
    // moves the tab back.
    expect((b.view.getByLabelText('方向') as HTMLSelectElement).value).toBe('sent')
    await waitFor(() => expect(b.messageCenter).toHaveBeenCalledWith(expect.objectContaining({ view: 'messages', direction: 'sent' })))
    fireEvent.click(b.view.getByRole('tab', { name: '我的消息' }))
    await waitFor(() => expect(rowsOf(b.view, 'data-team-messages-message')).toHaveLength(3))
    expect((b.view.getByLabelText('方向') as HTMLSelectElement).value).toBe('all')
    await b.runtime.dispose()
  })

  it('shares one search box across tabs and passes the query to both reads', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
    b.seedMessageCenterTopics([topicRow('w1', 'thread:w1')])
    b.seedMessageCenterMessages([messageRow('w1', 5)])
    await openCenter(b)
    const callsBefore = b.messageCenter.mock.calls.length
    fireEvent.change(b.view.getByLabelText('搜索'), { target: { value: 'rollout' } })
    // The debounced query reaches the Host for the face on screen…
    await waitFor(() => {
      const applied = b.messageCenter.mock.calls.slice(callsBefore).map(([request]) => request as { query?: string; view: string })
      expect(applied.some(request => request.view === 'topics' && request.query === 'rollout')).toBe(true)
    })
    // …and switching faces re-reads with the same query: the box is one
    // filter over two views, not two filters.
    const callsAtSwitch = b.messageCenter.mock.calls.length
    fireEvent.click(b.view.getByRole('tab', { name: '我的消息' }))
    await waitFor(() => {
      const applied = b.messageCenter.mock.calls.slice(callsAtSwitch).map(([request]) => request as { query?: string; view: string })
      expect(applied.some(request => request.view === 'messages' && request.query === 'rollout')).toBe(true)
    })
    expect((b.view.getByLabelText('搜索') as HTMLInputElement).value).toBe('rollout')
    await b.runtime.dispose()
  })

  it('scopes a selected Channel filter to its owning Workspace', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1', initialChannels: true })
    b.viewChannels.mockImplementation(async (request: { workspaceId: string }) => ({ ok: true as const, value: {
      humanMemberId: 'member:human',
      channels: request.workspaceId === 'w1'
        ? [{ channelRef: 'channel:engineering', workspaceId: 'w1', name: 'engineering', description: '', createdAtSequence: 1 }]
        : [{ channelRef: 'channel:beta', workspaceId: 'w2', name: 'beta', description: '', createdAtSequence: 2 }],
      members: [], tasks: [], threads: [], taskNumbers: [], items: [], claims: [], activities: [], cursor: 0, hasMore: false,
    } }))
    b.seedMessageCenterTopics([topicRow('w1', 'thread:w1'), topicRow('w2', 'thread:w2', { channelRef: 'channel:beta', channelName: 'beta' })])
    await openCenter(b)
    const filter = b.view.getByLabelText('频道')
    await waitFor(() => expect(within(filter).queryByRole('option', { name: 'beta' })).toBeTruthy())
    b.messageCenter.mockClear()
    fireEvent.change(filter, { target: { value: 'channel:engineering' } })
    await waitFor(() => {
      const applied = b.messageCenter.mock.calls.map(([request]) => request)
      expect(applied).toEqual([expect.objectContaining({ workspaceId: 'w1', channelRef: 'channel:engineering' })])
    })
    await waitFor(() => expect(rowsOf(b.view, 'data-team-messages-topic')).toHaveLength(1))
    expect(rowsOf(b.view, 'data-team-messages-topic')[0]!.textContent).toContain('Roll out the new billing flow')
    await b.runtime.dispose()
  })

  it('opens an Agent incoming archive with sender grouping, exact locate, and no DM discussion or reply lane', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1', messageMemberId: 'member:iris' })
    b.seedMessageCenterMessages([
      messageRow('w1', 12, { archived: true, sender: { memberId: 'member:builder', name: 'builder' } }),
      messageRow('w1', 9, { sender: { memberId: 'member:human', name: 'Yus' } }),
      messageRow('w1', 7, { via: 'dm', sender: { memberId: 'member:scout', name: 'scout' }, dmPartner: { memberId: 'member:scout', name: 'scout' }, channelRef: undefined, channelName: undefined, threadRef: undefined, threadSubject: undefined, messageRef: undefined, dmOperationId: 'op:1' }),
    ])
    await b.view.findByRole('heading', { name: 'Agent 消息归档' })
    const rows = await waitFor(() => {
      const found = rowsOf(b.view, 'data-team-messages-message')
      expect(found).toHaveLength(3)
      return found
    })
    expect(b.messageCenter).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: 'w1', view: 'messages', memberId: 'member:iris', direction: 'received' }))
    expect(b.view.queryByRole('tab', { name: '所有讨论' })).toBeNull()
    expect(b.view.queryByLabelText('方向')).toBeNull()
    expect(rows.map(row => row.textContent?.includes('builder'))).toEqual([true, false, false])
    const threadRow = rows[0]!
    expect(within(threadRow).queryByRole('button', { name: '回复' })).toBeNull()
    const dmRow = rows[2]!
    expect(dmRow.querySelectorAll('button')).toHaveLength(0)

    fireEvent.click(b.view.getByRole('tab', { name: '按发送者' }))
    expect(b.view.getByRole('heading', { name: /builder/ })).toBeTruthy()
    expect(b.view.getByRole('heading', { name: /Yus/ })).toBeTruthy()
    expect(b.view.getByRole('heading', { name: /scout/ })).toBeTruthy()
    fireEvent.click(b.view.getByRole('tab', { name: '按时间线' }))
    const timelineRows = await waitFor(() => {
      const found = rowsOf(b.view, 'data-team-messages-message')
      expect(found).toHaveLength(3)
      return found
    })
    const target = { kind: 'message', sequence: 12, occurredAt: '2026-09-13T04:00:00.000Z', message: {
      messageRef: 'message:12', channelRef: 'channel:engineering', threadRef: 'thread:w1',
      sender: 'member:builder', body: 'Archived Agent-only report', topLevel: true, sequence: 12, occurredAt: '2026-09-13T04:00:00.000Z',
    }, mentions: [] }
    b.loadThreadHistory.mockImplementation(async request => {
      expect(request).toMatchObject({ locateMessageRef: 'message:12', locateMemberId: 'member:iris' })
      return { ok: true as const, value: {
        thread: { threadRef: 'thread:w1', revision: 12 }, anchor: target.message, anchorMentions: [], claims: [],
        facts: [target], cursor: 12, hasMore: false,
      } } as never
    })
    fireEvent.click(within(timelineRows[0]!).getByRole('button', { name: '定位到讨论' }))
    await waitFor(() => expect(b.loadThreadHistory).toHaveBeenCalledWith(expect.objectContaining({
      locateMessageRef: 'message:12', locateMemberId: 'member:iris',
    })))
    await waitFor(() => expect(JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '')).toMatchObject({
      threadRef: 'thread:w1', threadOrigin: 'messages', focusSequence: 12, messageMemberId: 'member:iris',
    }))
    fireEvent.click(await b.view.findByRole('button', { name: '返回消息中心' }))
    await b.view.findByRole('heading', { name: 'Agent 消息归档' })
    await waitFor(() => expect(b.messageCenter).toHaveBeenCalledWith(expect.objectContaining({ memberId: 'member:iris', direction: 'received' })))
    await b.runtime.dispose()
  })

  it('passes archive search and continuation cursors through the same bounded read', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1', messageMemberId: 'member:iris' })
    b.messageCenter.mockImplementation(async request => ({ ok: true as const, value: {
      view: 'messages' as const, humanMemberId: 'member:human', memberId: 'member:iris' as import('@grantyuan/dsh-crew/types').AgentTeamMemberId, hasMore: request.cursor === undefined,
      ...(request.cursor === undefined ? { cursor: 12 } : {}),
      messages: [messageRow('w1', request.cursor === undefined ? 12 : 9, { sender: { memberId: 'member:builder', name: 'builder' } })],
    } }))
    await b.view.findByRole('heading', { name: 'Agent 消息归档' })
    await firstMessageRow(b)
    fireEvent.change(b.view.getByLabelText('搜索'), { target: { value: 'needle' } })
    await waitFor(() => expect(b.messageCenter).toHaveBeenCalledWith(expect.objectContaining({ query: 'needle', memberId: 'member:iris' })))
    fireEvent.click(await b.view.findByRole('button', { name: '加载更多' }))
    await waitFor(() => expect(b.messageCenter).toHaveBeenCalledWith(expect.objectContaining({ cursor: 12, query: 'needle', memberId: 'member:iris' })))
    await waitFor(() => expect(rowsOf(b.view, 'data-team-messages-message')).toHaveLength(2))
    await b.runtime.dispose()
  })

  it('renders the failed read with a retry and the empty read with its own words', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
    b.failMessageCenter('ledger offline')
    await openCenter(b)
    // A face that never arrived is a refusal, not an empty queue: it carries
    // the Host's own message and a retry.
    const alert = await b.view.findByRole('alert')
    expect(alert.textContent).toContain('读取消息中心失败：ledger offline')
    const retry = b.view.getByRole('button', { name: '重试' })
    b.failMessageCenter(undefined)
    b.seedMessageCenterTopics([topicRow('w1', 'thread:w1')])
    fireEvent.click(retry)
    await waitFor(() => expect(b.view.getByRole('heading', { name: /Alpha/ })).toBeTruthy())
    // An arrived face with no rows says what emptiness means, per tab.
    fireEvent.click(b.view.getByRole('tab', { name: '我的消息' }))
    await waitFor(() => expect(b.view.getByText('还没有你的消息')).toBeTruthy())
    await b.runtime.dispose()
  })

  it('locates a message row in its Thread through the persisted sequence anchor', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
    b.seedMessageCenterMessages([messageRow('w1', 12)])
    await openCenter(b)
    fireEvent.click(b.view.getByRole('tab', { name: '我的消息' }))
    const row = await firstMessageRow(b)
    fireEvent.click(within(row).getByRole('button', { name: '定位到讨论' }))
    // The anchor is a durable navigation fact: the Thread page walks its
    // history to this sequence, and a reload replays the same scroll.
    await waitFor(() => expect(JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '')).toMatchObject({
      threadRef: 'thread:w1', threadOrigin: 'messages', focusSequence: 12,
    }))
    // The same open lands the Thread tab through the Sidebar face, and the
    // anchor rides the tab's params so the body can hand it to the page.
    await waitFor(() => expect(b.openResource).toHaveBeenCalledWith(
      expect.stringContaining('dsh-resource://team/thread/'),
      expect.objectContaining({ params: expect.objectContaining({ focusSequence: 12 }) }),
    ))
    await waitFor(() => expect(b.view.container.querySelector('[data-team-tab="team-thread"]')).not.toBeNull())
    await b.runtime.dispose()
  })

  it('locates an authorized archived Message through a read-only history capability', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1', initialChannels: true,
      seededMessages: [{ body: 'latest active seed', occurredAt: '2026-09-13T05:00:00.000Z' }],
    })
    const prototype = window.HTMLElement.prototype as { scrollIntoView?: (options?: { block?: string }) => void }
    const originalScrollIntoView = prototype.scrollIntoView
    const scrollIntoView = vi.fn()
    prototype.scrollIntoView = scrollIntoView
    try {
      const target = { kind: 'message', sequence: 1, occurredAt: '2026-09-13T04:00:00.000Z', message: {
        messageRef: 'message:12', channelRef: 'channel:engineering', threadRef: 'thread:1', taskRef: 'task:1',
        sender: 'member:builder', body: 'archived locate target', topLevel: false, sequence: 1, occurredAt: '2026-09-13T04:00:00.000Z',
      }, mentions: ['member:human'] }
      const anchor = { messageRef: 'message:latest', channelRef: 'channel:engineering', threadRef: 'thread:1', taskRef: 'task:1',
        sender: 'member:human', body: 'latest active seed', topLevel: true, sequence: 2, occurredAt: '2026-09-13T05:00:00.000Z' }
      b.readThread.mockResolvedValue({ ok: false as const, error: { message: 'Channel is archived and no longer accepts Team work' } })
      b.threadObservations.mockResolvedValue({ ok: false as const, error: { message: 'Channel is archived and no longer accepts Team work' } } as never)
      b.loadThreadHistory.mockImplementation(async (request: { locateMessageRef?: string }) => {
        if (request.locateMessageRef !== 'message:12') return { ok: false as const, error: { message: 'Channel is archived and no longer accepts Team work' } } as never
        return { ok: true as const, value: {
          task: { taskRef: 'task:1', channelRef: 'channel:engineering', threadRef: 'thread:1', status: 'todo', resolution: 'open' },
          thread: { threadRef: 'thread:1', taskRef: 'task:1', revision: 2 }, anchor, anchorMentions: [], claims: [],
          facts: [target], cursor: 1, hasMore: false,
        } } as never
      })
      b.seedMessageCenterMessages([messageRow('w1', 1, { archived: true, threadRef: 'thread:1', messageRef: 'message:12' })])
      await openCenter(b)
      fireEvent.click(b.view.getByRole('tab', { name: '我的消息' }))
      await waitFor(() => expect(b.messageCenter).toHaveBeenCalledWith(expect.objectContaining({ view: 'messages', includeArchived: true })))
      const row = await firstMessageRow(b)
      b.viewChannels.mockClear()
      fireEvent.click(within(row).getByRole('button', { name: '定位到讨论' }))
      await waitFor(() => expect(JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '')).toMatchObject({
        threadRef: 'thread:1', threadOrigin: 'messages', focusSequence: 1, locateMessageRef: 'message:12',
      }))
      await waitFor(() => expect(b.openResource).toHaveBeenCalledWith(
        expect.stringContaining('dsh-resource://team/thread/'),
        expect.objectContaining({ params: expect.objectContaining({ focusSequence: 1, locateMessageRef: 'message:12' }) }),
      ))
      expect(await b.view.findByText('archived locate target')).toBeTruthy()
      await waitFor(() => expect(scrollIntoView).toHaveBeenCalledWith({ block: 'center' }))
      expect(b.readThread).not.toHaveBeenCalled()
      expect(b.threadObservations).not.toHaveBeenCalled()
      expect(b.loadThreadHistory).toHaveBeenCalledWith(expect.objectContaining({ locateMessageRef: 'message:12' }))
      expect(b.view.queryByRole('textbox', { name: '消息内容' })).toBeNull()
      expect(b.view.queryByRole('textbox', { name: '回复' })).toBeNull()
      expect(b.view.queryByRole('button', { name: '验收' })).toBeNull()
      for (const [request] of b.viewChannels.mock.calls) {
        expect(request).not.toHaveProperty('channelRef')
        expect(request).not.toHaveProperty('threadRef')
      }
    } finally {
      if (originalScrollIntoView === undefined) delete prototype.scrollIntoView
      else prototype.scrollIntoView = originalScrollIntoView
      await b.runtime.dispose()
    }
  })

  it('answers a row inline through the reply path and reports the commit on the row', async () => {
    // The bench Thread backing the reply: readThread anchors the revision on it.
    const b = await runtimeWithTeam({
      mode: 'team', workspaceId: 'w1', initialChannels: true,
      seededMessages: [{ body: 'seeded opener', occurredAt: '2026-09-12T00:00:00.000Z', sender: 'agent' as const }],
    })
    b.seedMessageCenterMessages([messageRow('w1', 12)])
    await openCenter(b)
    fireEvent.click(b.view.getByRole('tab', { name: '我的消息' }))
    const row = await firstMessageRow(b)
    fireEvent.click(within(row).getByRole('button', { name: '回复' }))
    const area = await b.view.findByRole('textbox', { name: '回复' })
    fireEvent.change(area, { target: { value: 'on it now' } })
    const readsBeforeSend = b.readThread.mock.calls.length
    // Enter sends: the keyboard completes the whole reply.
    fireEvent.keyDown(area, { key: 'Enter' })
    await waitFor(() => expect(b.reply).toHaveBeenCalled())
    // The reply anchors on the Thread's current revision, names the row's
    // sender, and commits the typed body.
    const request = b.reply.mock.calls.at(-1)![0] as { threadRef: string; body: string; baseRevision: number; recipients: readonly string[] }
    expect(request.threadRef).toBe('thread:w1')
    expect(request.body).toBe('on it now')
    expect(request.baseRevision).toBe(2)
    expect(request.recipients).toEqual(['member:builder'])
    expect(b.readThread.mock.calls.length).toBe(readsBeforeSend + 1)
    // The commit closes the composer, states the outcome on the row, and
    // re-reads so the 「我发出的」 row appears without a manual refresh.
    await waitFor(() => expect(within(row).queryByText('回复已发出')).toBeTruthy())
    expect(b.view.queryByRole('textbox', { name: '回复' })).toBeNull()
    await waitFor(() => expect(b.messageCenter.mock.calls.length).toBeGreaterThan(0))
    await b.runtime.dispose()
  })

  it('keeps the composer open with the failure on a refused reply', async () => {
    const b = await runtimeWithTeam({
      mode: 'team', workspaceId: 'w1', initialChannels: true,
      seededMessages: [{ body: 'seeded opener', occurredAt: '2026-09-12T00:00:00.000Z', sender: 'agent' as const }],
    })
    b.seedMessageCenterMessages([messageRow('w1', 12)])
    await openCenter(b)
    fireEvent.click(b.view.getByRole('tab', { name: '我的消息' }))
    const row = await firstMessageRow(b)
    b.reply.mockImplementationOnce(async () => ({ ok: false as const, error: { message: 'ledger offline' } }) as unknown as Awaited<ReturnType<typeof b.reply>>)
    fireEvent.click(within(row).getByRole('button', { name: '回复' }))
    const area = await b.view.findByRole('textbox', { name: '回复' })
    fireEvent.change(area, { target: { value: 'still here' } })
    fireEvent.click(b.view.getByRole('button', { name: '发送回复' }))
    const alert = await b.view.findByRole('alert')
    expect(alert.textContent).toBe('回复失败：ledger offline')
    // The draft and the composer survive the refusal: the reader edits and
    // resends instead of retyping.
    expect((b.view.getByRole('textbox', { name: '回复' }) as HTMLTextAreaElement).value).toBe('still here')
    await b.runtime.dispose()
  })
})
