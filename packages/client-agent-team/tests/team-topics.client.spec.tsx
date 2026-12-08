// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { AgentTeamMemberId, AgentTeamTopicBroadcast, AgentTeamTopicBroadcastId, AgentTeamTopicBroadcastsRequest, AgentTeamTopicListRequest, AgentTeamTopicName, AgentTeamTopicRevokeSubscriptionRequest, AgentTeamTopicSummary } from '@grantyuan/dsh-crew/types'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { TeamTopicsPage, type TeamTopicsPageProps } from '../src/client/TeamTopicsPage.tsx'
import topicsCss from '../src/client/topics.module.css'
import { zh } from '../src/client/locales.ts'

const topic = 'software.base.release' as AgentTeamTopicName
const subscriber = {
  memberId: 'member:builder' as AgentTeamMemberId, handle: 'builder', topic, description: '负责兼容性测试',
  subscribedAt: '2026-11-20T10:00:00.000Z', updatedAt: '2026-11-20T10:00:00.000Z',
} as const
const summary = { topic, subscriptions: [subscriber] } satisfies AgentTeamTopicSummary
const broadcast = {
  broadcastId: 'broadcast:1' as AgentTeamTopicBroadcastId, sequence: 9, occurredAt: '2026-11-20T12:00:00.000Z',
  sourceWorkspaceId: 'workspace:base' as WorkspaceId, publisherMemberId: 'member:publisher' as AgentTeamMemberId,
  topic, body: '<img src=x onerror=alert(1)>\n[v2.0.0](https://example.invalid/release)', recipientMemberIds: [subscriber.memberId],
} satisfies AgentTeamTopicBroadcast

function deferred<T>() {
  return Promise.withResolvers<T>()
}

function harness(options?: {
  topics?: (request: AgentTeamTopicListRequest) => Promise<unknown>
  broadcasts?: (request: AgentTeamTopicBroadcastsRequest) => Promise<unknown>
  revoke?: (request: AgentTeamTopicRevokeSubscriptionRequest) => Promise<unknown>
}) {
  const listeners = new Set<(update: { type: 'changed'; version: number } | { type: 'failed'; message: string }) => void>()
  const remotes = {
    topics: vi.fn(options?.topics ?? (async () => ({ ok: true as const, value: { items: [summary] } }))),
    topicBroadcasts: vi.fn(options?.broadcasts ?? (async () => ({ ok: true as const, value: { items: [broadcast], hasMore: false } }))),
    revokeTopicSubscription: vi.fn(options?.revoke ?? (async () => ({ ok: true as const, value: { active: false } }))),
    subscribeChanges: vi.fn((_scope: unknown, listener: (update: { type: 'changed'; version: number } | { type: 'failed'; message: string }) => void) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    }),
  }
  const props = { ...remotes, t: (key: keyof typeof zh, values: Record<string, string | number> = {}) => zh[key].replace(/\{(\w+)\}/g, (match, name: string) => String(values[name] ?? match)) } as unknown as TeamTopicsPageProps
  return { props, remotes, listeners, wake: () => { for (const listener of listeners) listener({ type: 'changed', version: 10 }) } }
}

afterEach(cleanup)

describe('TeamTopicsPage', () => {
  it('reads the global directory and broadcasts independently and renders untrusted bodies as text', async () => {
    const h = harness()
    render(<TeamTopicsPage {...h.props} />)
    expect(screen.getByRole('status').textContent).toContain('正在加载')
    expect(await screen.findAllByText('software.base.release')).toHaveLength(2)
    expect(screen.getByText('builder')).toBeTruthy()
    expect(screen.getByText('Member ID：member:builder')).toBeTruthy()
    expect(screen.getByText('负责兼容性测试')).toBeTruthy()
    expect(screen.getByText('来源 Workspace：workspace:base')).toBeTruthy()
    expect(screen.getByText('发布者 Member ID：member:publisher')).toBeTruthy()
    expect(document.querySelector('pre')?.textContent).toBe(broadcast.body)
    expect(document.querySelector('img[src="x"]')).toBeNull()
    expect(document.querySelector(`a[href="https://example.invalid/release"]`)).toBeNull()
    expect(h.remotes.topics).toHaveBeenCalledWith({ limit: 50 })
    expect(h.remotes.topicBroadcasts).toHaveBeenCalledWith({ limit: 50 })
    expect(h.remotes.subscribeChanges).toHaveBeenCalledWith({ kind: 'topics' }, expect.any(Function))
  })

  it('re-reads both lists only when its 刷新 button is clicked', async () => {
    const h = harness()
    render(<TeamTopicsPage {...h.props} />)
    await screen.findByText('负责兼容性测试')
    await waitFor(() => expect(h.remotes.topics).toHaveBeenCalledTimes(1))
    expect(h.remotes.topicBroadcasts).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: '刷新' }))
    await waitFor(() => expect(h.remotes.topics).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(h.remotes.topicBroadcasts).toHaveBeenCalledTimes(2))
  })

  it('paginates each list with its own cursor and forwards all broadcast filters', async () => {
    const h = harness({
      topics: vi.fn(async (request: AgentTeamTopicListRequest) => ({ ok: true as const, value: { items: [summary], ...(request.cursor === undefined ? { nextCursor: 'topic-next' } : {}) } })),
      broadcasts: vi.fn(async (request: AgentTeamTopicBroadcastsRequest) => ({ ok: true as const, value: { items: [broadcast], hasMore: request.cursor === undefined, ...(request.cursor === undefined ? { nextCursor: 'broadcast-next' } : {}) } })),
    })
    render(<TeamTopicsPage {...h.props} />)
    await screen.findByText('负责兼容性测试')
    const sections = document.querySelectorAll('[data-team-topic-list]')
    fireEvent.click(within(sections[0] as HTMLElement).getByRole('button', { name: '加载更多' }))
    await waitFor(() => expect(h.remotes.topics).toHaveBeenLastCalledWith({ limit: 50, cursor: 'topic-next' }))
    expect(h.remotes.topicBroadcasts).toHaveBeenCalledTimes(1)
    fireEvent.click(within(sections[1] as HTMLElement).getByRole('button', { name: '加载更多' }))
    await waitFor(() => expect(h.remotes.topicBroadcasts).toHaveBeenLastCalledWith({ limit: 50, cursor: 'broadcast-next' }))

    fireEvent.change(screen.getByLabelText('主题'), { target: { value: topic } })
    fireEvent.change(screen.getByLabelText('订阅者 Member ID'), { target: { value: 'member:builder' } })
    fireEvent.change(screen.getByLabelText('来源 Workspace ID'), { target: { value: 'workspace:base' } })
    fireEvent.change(screen.getByLabelText('起始时间'), { target: { value: '2026-11-20T00:00' } })
    fireEvent.change(screen.getByLabelText('截止时间'), { target: { value: '2026-11-21T00:00' } })
    fireEvent.click(screen.getByRole('button', { name: '应用筛选' }))
    await waitFor(() => expect(h.remotes.topicBroadcasts).toHaveBeenLastCalledWith(expect.objectContaining({
      topic, recipientMemberId: 'member:builder', sourceWorkspaceId: 'workspace:base',
      from: new Date('2026-11-20T00:00').toISOString(), to: new Date('2026-11-21T00:00').toISOString(), limit: 50,
    })))
  })

  it('drops an older response when a filter refresh overtakes it', async () => {
    const first = deferred<unknown>()
    const h = harness({ broadcasts: vi.fn().mockImplementationOnce(() => first.promise).mockResolvedValue({ ok: true as const, value: { items: [], hasMore: false } }) })
    render(<TeamTopicsPage {...h.props} />)
    await screen.findByText('负责兼容性测试')
    fireEvent.change(screen.getByLabelText('主题'), { target: { value: topic } })
    fireEvent.click(screen.getByRole('button', { name: '应用筛选' }))
    await waitFor(() => expect(h.remotes.topicBroadcasts).toHaveBeenCalledTimes(2))
    first.resolve({ ok: true as const, value: { items: [broadcast], hasMore: false } })
    await waitFor(() => expect(screen.queryByText('publisher')).toBeNull())
    expect(screen.getByText('还没有广播')).toBeTruthy()
  })

  it('refreshes both lists only on the Topics change scope', async () => {
    const h = harness()
    render(<TeamTopicsPage {...h.props} />)
    await screen.findByText('负责兼容性测试')
    expect(h.remotes.topics).toHaveBeenCalledTimes(1)
    expect(h.remotes.topicBroadcasts).toHaveBeenCalledTimes(1)
    h.wake()
    await waitFor(() => expect(h.remotes.topics).toHaveBeenCalledTimes(2))
    expect(h.remotes.topicBroadcasts).toHaveBeenCalledTimes(2)
  })

  it('opens a bounded accessible confirmation from a focused button, cancels with Escape, and restores focus', async () => {
    const h = harness()
    render(<TeamTopicsPage {...h.props} />)
    const trigger = await screen.findByRole('button', { name: '撤销 builder 的订阅' })
    trigger.focus()
    expect(document.activeElement).toBe(trigger)
    fireEvent.click(trigger)
    const dialog = await screen.findByRole('dialog', { name: '撤销 builder 的订阅？' })
    expect(dialog.classList.contains(topicsCss.dialog!)).toBe(true)
    expect(dialog.textContent).toContain('software.base.release')
    expect(dialog.textContent).toContain('builder')
    fireEvent.keyDown(dialog, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(document.activeElement).toBe(trigger)
    expect(h.remotes.revokeTopicSubscription).not.toHaveBeenCalled()
  })

  it('keeps the subscription while revoke is pending or refused, then reloads after commit', async () => {
    const pending = deferred<unknown>()
    const h = harness({ revoke: vi.fn().mockImplementationOnce(() => pending.promise).mockResolvedValueOnce({ ok: true as const, value: { active: false } }) })
    render(<TeamTopicsPage {...h.props} />)
    fireEvent.click(await screen.findByRole('button', { name: '撤销 builder 的订阅' }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: '确认撤销' }))
    await waitFor(() => expect(h.remotes.revokeTopicSubscription).toHaveBeenCalledWith(expect.objectContaining({ memberId: 'member:builder', topic, requestId: expect.any(String) })))
    expect(screen.getByText('负责兼容性测试')).toBeTruthy()
    expect(within(dialog).getByRole('button', { name: '撤销中…' }).hasAttribute('disabled')).toBe(true)
    pending.resolve({ ok: false as const, error: { message: 'Permission denied' } })
    expect((await within(dialog).findByRole('alert')).textContent).toContain('Permission denied')
    expect(screen.getByText('负责兼容性测试')).toBeTruthy()
    fireEvent.click(within(dialog).getByRole('button', { name: '确认撤销' }))
    await waitFor(() => expect(h.remotes.revokeTopicSubscription).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await waitFor(() => expect(h.remotes.topics).toHaveBeenCalledTimes(2))
    expect(h.remotes.topicBroadcasts).toHaveBeenCalledTimes(1)
  })

  it('retries failed directory and broadcast reads independently', async () => {
    let directoryFailed = true
    let broadcastsFailed = true
    const h = harness({
      topics: vi.fn(async () => directoryFailed
        ? { ok: false as const, error: { message: 'directory unavailable' } }
        : { ok: true as const, value: { items: [summary] } }),
      broadcasts: vi.fn(async () => broadcastsFailed
        ? { ok: false as const, error: { message: 'broadcasts unavailable' } }
        : { ok: true as const, value: { items: [broadcast], hasMore: false } }),
    })
    render(<TeamTopicsPage {...h.props} />)
    await screen.findByRole('alert')
    const sections = document.querySelectorAll('[data-team-topic-list]')
    directoryFailed = false
    fireEvent.click(within(sections[0] as HTMLElement).getByRole('button', { name: '重试' }))
    await screen.findByText('负责兼容性测试')
    expect(h.remotes.topics).toHaveBeenCalledTimes(2)
    expect(h.remotes.topicBroadcasts).toHaveBeenCalledTimes(1)
    broadcastsFailed = false
    fireEvent.click(within(sections[1] as HTMLElement).getByRole('button', { name: '重试' }))
    await screen.findByText('发布者 Member ID：member:publisher')
    expect(h.remotes.topics).toHaveBeenCalledTimes(2)
    expect(h.remotes.topicBroadcasts).toHaveBeenCalledTimes(2)
  })

  it('shows loading, empty, error and permission states without inventing write controls', async () => {
    const h = harness({
      topics: vi.fn(async () => ({ ok: false as const, error: { message: 'Topics are unavailable' } })),
      broadcasts: vi.fn(async () => ({ ok: false as const, error: { message: 'Forbidden' } })),
    })
    const { unmount } = render(<TeamTopicsPage {...h.props} />)
    expect((await screen.findByRole('alert')).textContent).toContain('Topics are unavailable')
    expect(screen.getByRole('alert').textContent).toContain('Forbidden')
    expect(screen.queryByRole('button', { name: '订阅' })).toBeNull()
    expect(screen.queryByRole('button', { name: '发布' })).toBeNull()
    expect(screen.queryByRole('button', { name: '确认消费' })).toBeNull()
    unmount()

    const empty = harness({ topics: async () => ({ ok: true as const, value: { items: [] } }), broadcasts: async () => ({ ok: true as const, value: { items: [], hasMore: false } }) })
    render(<TeamTopicsPage {...empty.props} />)
    expect(await screen.findByText('还没有主题')).toBeTruthy()
    expect(screen.getByText('还没有广播')).toBeTruthy()
  })
})
