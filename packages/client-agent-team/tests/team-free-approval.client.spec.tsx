// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, waitFor, within } from '@testing-library/react'
import { usePinnedBrowserLanguages } from '@deepseek-ai/dsh-client-test-runtime'
import { runtimeWithTeam } from './harness.tsx'

usePinnedBrowserLanguages('zh-CN')
afterEach(cleanup)
beforeEach(() => { localStorage.clear() })

/** The default roster plus one builder row whose free request pends, as the Host's projection reports it. */
async function runtimeWithPendingRequest(): Promise<Awaited<ReturnType<typeof runtimeWithTeam>>> {
  const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
  b.seedMemberRows([
    b.status('member:builder', 'w1', 'builder', 'available', undefined, { workStatus: 'waiting', freeRequest: { requestedAt: '2026-11-20T01:00:00.000Z' } }),
    b.status('member:worker', 'w1', 'worker', 'working'),
    b.status('member:failed', 'w1', 'failed', 'error', { class: 'runtime', detail: 'model failed' }),
  ])
  // The seeded roster lands on a wake after the first paint: settle on the
  // pending marker so every test below reads the seeded row, never the
  // default one the mount rendered first.
  await waitFor(() => { expect(b.view.getAllByText('下班待审批')).toHaveLength(1) })
  return b
}

/** The Agent row identity line of one Member (marker + status chip live here). */
function agentRow(b: Awaited<ReturnType<typeof runtimeWithTeam>>, handle: string): Promise<HTMLElement> {
  return waitFor(() => {
    const row = b.view.getByText(handle).closest('[data-agent-row]')
    if (row === null) throw new Error(`no agent row for ${handle}`)
    return row as HTMLElement
  })
}

describe('Human free approval on the Agent row', () => {
  it('renders the pending marker only while a request pends, next to the work-status chip', async () => {
    const b = await runtimeWithPendingRequest()
    const builderRow = await agentRow(b, 'builder')
    // The pending mark is the Host's fact: the marker rides the row the chip
    // lives on, and nothing renders for the rows without one.
    expect(within(builderRow).getByText('下班待审批')).toBeTruthy()
    expect(within(builderRow).getByText('等待反馈')).toBeTruthy()
    const workerRow = await agentRow(b, 'worker')
    expect(within(workerRow).queryByText('下班待审批')).toBeNull()
    expect(within(document.body).getAllByText('下班待审批')).toHaveLength(1)
    await b.runtime.dispose()
  })

  it('offers 批准下班 / 拒绝下班 only for the pending agent row', async () => {
    const b = await runtimeWithPendingRequest()
    await agentRow(b, 'builder')
    fireEvent.click(b.view.getByRole('button', { name: 'builder 的操作' }))
    expect(within(document.body).getByRole('menuitem', { name: '批准下班' })).toBeTruthy()
    expect(within(document.body).getByRole('menuitem', { name: '拒绝下班' })).toBeTruthy()
    await b.runtime.dispose()

    // A row without a pending request never carries the decision entries.
    const plain = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
    await plain.view.findByText('worker')
    fireEvent.click(plain.view.getByRole('button', { name: 'worker 的操作' }))
    expect(within(document.body).queryByRole('menuitem', { name: '批准下班' })).toBeNull()
    expect(within(document.body).queryByRole('menuitem', { name: '拒绝下班' })).toBeNull()
    await plain.runtime.dispose()
  })

  it('reaches the approval entry by keyboard: arrows move focus onto the menu items', async () => {
    const b = await runtimeWithPendingRequest()
    await agentRow(b, 'builder')
    const trigger = b.view.getByRole('button', { name: 'builder 的操作' })
    trigger.focus()
    fireEvent.click(trigger)
    await within(document.body).findByRole('menuitem', { name: '批准下班' })
    // The shipped menu's arrow walk: from the trigger the first item takes
    // focus, so the decision entries are operable without a pointer.
    fireEvent.keyDown(document.body, { key: 'ArrowDown' })
    await waitFor(() => expect(document.activeElement?.getAttribute('role')).toBe('menuitem'))
    expect(document.activeElement?.textContent).toBe('批准下班')
    await b.runtime.dispose()
  })

  it('posts the decide remote and lets the wake — not the click — move the row', async () => {
    const b = await runtimeWithPendingRequest()
    const builderRow = await agentRow(b, 'builder')
    fireEvent.click(b.view.getByRole('button', { name: 'builder 的操作' }))
    fireEvent.click(await within(document.body).findByRole('menuitem', { name: '批准下班' }))
    await waitFor(() => expect(b.memberFreeDecide).toHaveBeenCalledTimes(1))
    const request = (b.memberFreeDecide.mock.calls[0] as unknown[])[0] as { requestId: string; workspaceId: string; memberId: string; decision: string }
    expect(request).toMatchObject({ workspaceId: 'w1', memberId: 'member:builder', decision: 'granted' })
    expect(typeof request.requestId).toBe('string')
    // Non-optimistic: the Host answered, but the row only moves when the
    // workspace wake delivers the committed projection — the marker and the
    // waiting chip stay exactly as they were right after the click.
    expect(within(builderRow).getByText('下班待审批')).toBeTruthy()
    expect(within(builderRow).getByText('等待反馈')).toBeTruthy()
    b.seedMemberRows([
      b.status('member:builder', 'w1', 'builder', 'available', undefined, { workStatus: 'free' }),
      b.status('member:worker', 'w1', 'worker', 'working'),
      b.status('member:failed', 'w1', 'failed', 'error', { class: 'runtime', detail: 'model failed' }),
    ])
    const refreshed = await agentRow(b, 'builder')
    await waitFor(() => expect(within(refreshed).queryByText('下班待审批')).toBeNull())
    expect(within(refreshed).getByText('下班')).toBeTruthy()
    // The committed acknowledgement follows the panel's usual feedback
    // lifetime: it stays until the next attempt, wake or no wake.
    expect(within(refreshed).getByText('已批准：builder 已下班。')).toBeTruthy()
    await b.runtime.dispose()
  })

  it('reports a refused decision in place and keeps the row pending', async () => {
    const b = await runtimeWithPendingRequest()
    const builderRow = await agentRow(b, 'builder')
    b.memberFreeDecide.mockRejectedValueOnce(new Error('gateway gone'))
    fireEvent.click(b.view.getByRole('button', { name: 'builder 的操作' }))
    fireEvent.click(await within(document.body).findByRole('menuitem', { name: '批准下班' }))
    await waitFor(() => expect(within(b.view.getByText('下班审批操作失败：gateway gone').closest('[data-agent-row]') as HTMLElement).getByText('下班待审批')).toBeTruthy())
    // The failure is the row's own, announced under it — not another row's.
    expect(within(builderRow).getByText('下班审批操作失败：gateway gone')).toBeTruthy()
    const workerRow = await agentRow(b, 'worker')
    expect(within(workerRow).queryByText('下班审批操作失败：gateway gone')).toBeNull()

    // A retried click replays the same requestId: the ledger resolves the
    // committed operation instead of double-writing it. The stale failure
    // line gives way when the retry's own committed answer lands.
    fireEvent.click(within(builderRow).getByRole('button', { name: 'builder 的操作' }))
    fireEvent.click(await within(document.body).findByRole('menuitem', { name: '批准下班' }))
    await waitFor(() => expect(b.memberFreeDecide).toHaveBeenCalledTimes(2))
    const first = (b.memberFreeDecide.mock.calls[0] as unknown[])[0] as { requestId: string }
    const second = (b.memberFreeDecide.mock.calls[1] as unknown[])[0] as { requestId: string }
    expect(second.requestId).toBe(first.requestId)
    await waitFor(() => expect(within(builderRow).getByText('已批准：builder 已下班。')).toBeTruthy())
    await b.runtime.dispose()
  })

  it('yields a stale failure line when the wake decides the request without this Human', async () => {
    const b = await runtimeWithPendingRequest()
    const builderRow = await agentRow(b, 'builder')
    b.memberFreeDecide.mockRejectedValueOnce(new Error('gateway gone'))
    fireEvent.click(b.view.getByRole('button', { name: 'builder 的操作' }))
    fireEvent.click(await within(document.body).findByRole('menuitem', { name: '批准下班' }))
    await waitFor(() => expect(within(builderRow).getByText('下班审批操作失败：gateway gone')).toBeTruthy())
    // A failure notice belongs to its pending cycle: the Leader (or another
    // Human) deciding the request elsewhere ends the cycle, and a leftover
    // failure must not contradict the row's committed state.
    b.seedMemberRows([
      b.status('member:builder', 'w1', 'builder', 'available', undefined, { workStatus: 'free' }),
      b.status('member:worker', 'w1', 'worker', 'working'),
      b.status('member:failed', 'w1', 'failed', 'error', { class: 'runtime', detail: 'model failed' }),
    ])
    await waitFor(() => expect(within(builderRow).queryByText('下班审批操作失败：gateway gone')).toBeNull())
    await b.runtime.dispose()
  })

  it('denies from the row menu: the ledger decision is denied and the feedback line lands', async () => {
    const b = await runtimeWithPendingRequest()
    await agentRow(b, 'builder')
    fireEvent.click(b.view.getByRole('button', { name: 'builder 的操作' }))
    fireEvent.click(await within(document.body).findByRole('menuitem', { name: '拒绝下班' }))
    await waitFor(() => expect(b.memberFreeDecide).toHaveBeenCalledTimes(1))
    expect((b.memberFreeDecide.mock.calls[0] as unknown[])[0]).toMatchObject({ memberId: 'member:builder', decision: 'denied' })
    // The Host's committed answer is acknowledged in place; the row itself
    // still waits for the wake (the seed above never cleared the mark).
    const builderRow = await agentRow(b, 'builder')
    await waitFor(() => expect(within(builderRow).getByText('已拒绝：builder 继续工作。')).toBeTruthy())
    await b.runtime.dispose()
  })

  it('keeps archived and removed members out of the approval surface entirely', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
    const gone = b.status('member:gone', 'w1', 'gone', 'unavailable', undefined, { workStatus: 'waiting', freeRequest: { requestedAt: '2026-11-20T01:00:00.000Z' } })
    b.seedMemberRows([
      b.status('member:builder', 'w1', 'builder', 'available'),
      // An archived Member whose pending mark somehow survives: the panel
      // hides archived rows, so neither the marker nor the menu can return.
      { ...gone, member: { ...gone.member, state: 'archived' } },
    ])
    await agentRow(b, 'builder')
    expect(b.view.queryByText('gone')).toBeNull()
    expect(b.view.queryByText('下班待审批')).toBeNull()
    await b.runtime.dispose()
  })
})
