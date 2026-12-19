// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, waitFor, within } from '@testing-library/react'
import { usePinnedBrowserLanguages } from '@deepseek-ai/dsh-client-test-runtime'
import { runtimeWithTeam } from './harness.tsx'
import { STORAGE_KEY } from '../src/client/navigation.ts'

/** 0.1.7 selection read: the conversation follows the session holding the workspace service's `mainView` reference. */
function mainViewSessionId(b: Awaited<ReturnType<typeof runtimeWithTeam>>): string | undefined {
  return Object.values(b.runtime.sessions.list.getSnapshot().byId).find(session => (session.retainedBy.mainView ?? 0) > 0)?.id
}

usePinnedBrowserLanguages('zh-CN')
afterEach(cleanup)
beforeEach(() => { localStorage.clear() })

describe('Team agent surfaces', () => {
  it('stops gracefully, stops immediately, and continues the same session', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
    await b.view.findByText('worker')
    const sessionId = (await b.members({ workspaceId: 'w1' })).value.find(row => row.member.memberId === 'member:worker')?.member.sessionId
    fireEvent.click(b.view.getByRole('button', { name: 'worker 的操作' }))
    fireEvent.click(await within(document.body).findByRole('menuitem', { name: '停止' }))
    await waitFor(() => expect(b.view.queryByRole('alert')?.textContent ?? 'no alert').toBe('停止状态已更新。'))
    expect(b.changeMemberStopState).toHaveBeenLastCalledWith(expect.objectContaining({ memberId: 'member:worker', workspaceId: 'w1', action: 'stop' }))
    // A stopped Member keeps its Session alive, so the row stays openable:
    // clicking the Agent item still moves the conversation seat to it.
    expect(b.view.getByRole('button', { name: '打开 worker 的会话' }).hasAttribute('disabled')).toBe(false)
    expect((await b.members({ workspaceId: 'w1' })).value.find(row => row.member.memberId === 'member:worker')?.member.sessionId).toBe(sessionId)
    fireEvent.click(b.view.getByRole('button', { name: 'worker 的操作' }))
    fireEvent.click(await within(document.body).findByRole('menuitem', { name: '立即停止' }))
    await waitFor(() => expect(b.view.queryByRole('alert')?.textContent ?? 'no alert').toBe('停止状态已更新。'))
    expect(b.changeMemberStopState).toHaveBeenLastCalledWith(expect.objectContaining({ memberId: 'member:worker', action: 'stop-now' }))
    expect((await b.members({ workspaceId: 'w1' })).value.find(row => row.member.memberId === 'member:worker')?.member.stopState).toMatchObject({ mode: 'graceful', phase: 'stopped' })
    // While stopped the menu keeps the lifecycle pair plus the context reset:
    // 继续 resumes the same Session, 重置 renews it while it stays paused.
    fireEvent.click(b.view.getByRole('button', { name: 'worker 的操作' }))
    expect(within(document.body).getByRole('menuitem', { name: '继续' })).toBeTruthy()
    expect(within(document.body).getByRole('menuitem', { name: '重置' })).toBeTruthy()
    fireEvent.click(await within(document.body).findByRole('menuitem', { name: '继续' }))
    await waitFor(() => expect(b.view.queryByRole('alert')?.textContent ?? 'no alert').toBe('停止状态已更新。'))
    expect(b.changeMemberStopState).toHaveBeenLastCalledWith(expect.objectContaining({ memberId: 'member:worker', action: 'continue' }))
    expect(b.view.getByRole('button', { name: '打开 worker 的会话' }).hasAttribute('disabled')).toBe(false)
    expect(b.clearMemberContext).not.toHaveBeenCalled()
    expect(b.recoverMember).not.toHaveBeenCalled()
    const requestIds = b.changeMemberStopState.mock.calls.map(call => call[0].requestId)
    expect(requestIds).toHaveLength(3)
    expect(new Set(requestIds).size).toBe(3)
    expect((await b.members({ workspaceId: 'w1' })).value.find(row => row.member.memberId === 'member:worker')?.member.sessionId).toBe(sessionId)
    await b.runtime.dispose()
  })
  it('opens and resets a stopped Agent from its row while it stays paused', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
    await b.view.findByText('worker')
    const sessionId = (await b.members({ workspaceId: 'w1' })).value.find(row => row.member.memberId === 'member:worker')?.member.sessionId
    // The row click embeds the Member's Session in the seat, so the runtime
    // must hold it — the same precondition the card-open test sets up.
    await b.runtime.sessions.add({ id: sessionId as never, summary: { title: 'worker', cwd: '/work/alpha' } } as never)
    // Stop the Member: the lifecycle pair steers the durable vacation state.
    fireEvent.click(b.view.getByRole('button', { name: 'worker 的操作' }))
    fireEvent.click(await within(document.body).findByRole('menuitem', { name: '停止' }))
    await waitFor(() => expect(b.view.queryByRole('alert')?.textContent ?? 'no alert').toBe('停止状态已更新。'))
    // The stopped row stays clickable: the seat turns to the kept Session.
    fireEvent.click(b.view.getByRole('button', { name: '打开 worker 的会话' }))
    await waitFor(() => { expect(b.openSession).toHaveBeenCalledWith(sessionId) })
    // The stopped row menu keeps 重置 beside 继续; confirming renews the
    // context through the Host while the Member stays paused.
    fireEvent.click(b.view.getByRole('button', { name: 'worker 的操作' }))
    fireEvent.click(await within(document.body).findByRole('menuitem', { name: '重置' }))
    const resetDialog = b.view.getByRole('dialog', { name: '重置 Agent：worker' })
    expect(resetDialog.textContent).toContain('私有记忆不受影响')
    fireEvent.click(within(resetDialog).getByRole('button', { name: /^重置$/ }))
    await waitFor(() => {
      expect(b.clearMemberContext).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: 'w1', memberId: 'member:worker' }))
    })
    await b.runtime.dispose()
  })
  it('opens the selected Agent incoming-message archive from its row menu', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
    await b.view.findByText('worker')
    fireEvent.click(b.view.getByRole('button', { name: 'worker 的操作' }))
    fireEvent.click(await within(document.body).findByRole('menuitem', { name: '消息' }))
    await b.view.findByText('Agent 消息归档')
    expect(JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '')).toMatchObject({ messages: true, messageMemberId: 'member:worker' })
    await waitFor(() => expect(b.messageCenter).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: 'w1', view: 'messages', memberId: 'member:worker', direction: 'received' })))
    await b.runtime.dispose()
  })
  it('imports a global Member without copying it, retries the same join, and withdraws only here', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w2' })
    await b.view.findByText('builder')
    const trigger = b.view.getByRole('button', { name: '添加 Agent' })
    fireEvent.click(trigger)
    fireEvent.click(b.view.getByRole('button', { name: '从其他 Workspace 引入' }))
    const dialog = await b.view.findByRole('dialog', { name: '添加 Agent' })
    const worker = (await within(dialog).findByText('@worker')).closest('[data-team-member-row]') as HTMLElement
    expect(within(dialog).getAllByRole('button', { name: '引入' })).toHaveLength(4)
    const held = Promise.withResolvers<Awaited<ReturnType<typeof b.joinWorkspace>>>()
    b.joinWorkspace.mockReturnValueOnce(held.promise)
    fireEvent.click(within(worker).getByRole('button', { name: '引入' }))
    expect(within(worker).getByRole('button', { name: '引入中…' }).hasAttribute('disabled')).toBe(true)
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(b.view.getByRole('dialog', { name: '添加 Agent' })).toBeTruthy()
    held.resolve({ ok: false, error: { message: 'join connection lost' } } as never)
    expect((await within(dialog).findByRole('alert')).textContent).toContain('join connection lost')
    fireEvent.click(within(worker).getByRole('button', { name: '引入' }))
    await waitFor(() => expect(b.view.queryByRole('dialog')).toBeNull())
    expect(await b.view.findByText('worker')).toBeTruthy()
    expect(b.joinWorkspace).toHaveBeenLastCalledWith(expect.objectContaining({ memberId: 'member:worker', workspaceId: 'w2' }))
    expect(b.joinWorkspace.mock.calls[0]![0]).toEqual(b.joinWorkspace.mock.calls[1]![0])
    expect(b.addMember).not.toHaveBeenCalled()
    await waitFor(() => expect(document.activeElement).toBe(trigger))
    fireEvent.click(b.view.getByRole('button', { name: 'worker 的操作' }))
    fireEvent.click(await within(document.body).findByRole('menuitem', { name: '从此 Workspace 撤回' }))
    const confirmation = await b.view.findByRole('dialog', { name: '撤回 worker？' })
    expect(confirmation.textContent).toContain('其他 Workspace 的工作')
    expect(b.leaveWorkspace).not.toHaveBeenCalled()
    fireEvent.click(within(confirmation).getByRole('button', { name: '从此 Workspace 撤回' }))
    await waitFor(() => expect(b.view.queryByText('worker')).toBeNull())
    expect(b.leaveWorkspace).toHaveBeenCalledWith(expect.objectContaining({ memberId: 'member:worker', workspaceId: 'w2' }))
    expect(b.archiveMember).not.toHaveBeenCalled()
    expect((await b.members({ workspaceId: 'w1' })).value.some(row => row.member.memberId === 'member:worker')).toBe(true)
    await b.runtime.dispose()
  })

  it('shows import loading, read failure with retry, and a truthful empty state', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
    await b.view.findByText('builder')
    // Suspended Members are importable too: joining does not depend on
    // availability. The import roster shows them with their paused state.
    fireEvent.click(b.view.getByRole('button', { name: '添加 Agent' }))
    const suspended = { ...b.status('member:paused', 'w2', 'paused', 'unavailable'), workspaceIds: ['w2'] }
    Object.assign(suspended.member, { state: 'suspended' })
    b.members.mockResolvedValueOnce({ ok: true, value: [suspended] } as never)
    fireEvent.click(b.view.getByRole('button', { name: '从其他 Workspace 引入' }))
    const dialog = b.view.getByRole('dialog', { name: '添加 Agent' })
    expect(await within(dialog).findByText('@paused')).toBeTruthy()
    // The failure line replaces the roster without masquerading as empty.
    const held = Promise.withResolvers<Awaited<ReturnType<typeof b.members>>>()
    b.members.mockReturnValueOnce(held.promise)
    fireEvent.click(within(dialog).getByRole('button', { name: '创建 Agent' }))
    fireEvent.click(within(dialog).getByRole('button', { name: '从其他 Workspace 引入' }))
    held.resolve({ ok: false, error: { message: 'catalog offline' } } as never)
    expect((await within(dialog).findByRole('alert')).textContent).toContain('catalog offline')
    expect(within(dialog).queryByText('没有可引入的 Agent。')).toBeNull()
    // Retry issues a fresh read: an empty catalog renders the true empty state.
    b.members.mockResolvedValueOnce({ ok: true, value: [] })
    fireEvent.click(within(dialog).getByRole('button', { name: '重试' }))
    expect(await within(dialog).findByText('没有可引入的 Agent。')).toBeTruthy()
    fireEvent.keyDown(document, { key: 'Escape' })
    await waitFor(() => expect(b.view.queryByRole('dialog')).toBeNull())
    await b.runtime.dispose()
  })

  it('warns about other participations before global archive and preserves the dialog on failure', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
    await b.joinWorkspace({ memberId: 'member:worker', workspaceId: 'w2' })
    await b.view.findByText('worker')
    fireEvent.click(b.view.getByRole('button', { name: 'worker 的操作' }))
    fireEvent.click(await within(document.body).findByRole('menuitem', { name: '归档' }))
    const dialog = await b.view.findByRole('dialog', { name: '归档 Agent：worker' })
    expect(dialog.textContent).toContain('其他 1 个 Workspace')
    b.archiveMember.mockResolvedValueOnce({ ok: false, error: { message: 'archive offline' } } as never)
    fireEvent.click(within(dialog).getByRole('button', { name: '归档' }))
    expect((await within(dialog).findByRole('alert')).textContent).toContain('archive offline')
    fireEvent.click(within(dialog).getByRole('button', { name: '归档' }))
    await waitFor(() => expect(b.view.queryByText('worker')).toBeNull())
    expect(b.archiveMember.mock.calls[0]![0]).toEqual(b.archiveMember.mock.calls[1]![0])
    expect(b.leaveWorkspace).not.toHaveBeenCalled()
    await b.runtime.dispose()
  })

  it('renders agent rows draggable with the saved personal order folded in', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
    await waitFor(() => expect(b.view.container.querySelectorAll('[draggable="true"]').length).toBeGreaterThanOrEqual(4))
    const rows = b.view.container.querySelectorAll('[draggable="true"]')
    for (const row of rows) expect(row.querySelector('[class*="agentSelect"]')).not.toBeNull()
    await b.runtime.dispose()
  })

  it('enters Team with existing Workspaces and restores the shipped seats', async () => {
    const b = await runtimeWithTeam()
    expect(b.view.getByText('普通工作区')).toBeTruthy()
    // The conversation seat carries the shipped ConversationRoot; its
    // resident [data-composer-seat] node stands in for the old baseline text.
    expect(b.view.container.querySelector('[data-composer-seat]')).toBeTruthy()
    fireEvent.click(b.view.getByRole('button', { name: '团队' }))
    await waitFor(() => expect(document.documentElement.dataset.agentTeamMode).toBe('team'))
    expect(mainViewSessionId(b)).toBe('ordinary-session')
    expect(await b.view.findByRole('button', { name: /任务/ })).toBeTruthy()
    // The overview lands no tab now — the name stands once, on the selector.
    expect(b.view.getAllByText('Alpha')).toHaveLength(1)
    expect(b.view.queryByText('设置')).toBeNull()
    const membersTrigger = b.view.getByRole('button', { name: '成员' })
    const delayedMembers = Promise.withResolvers<Awaited<ReturnType<typeof b.members>>>()
    b.members.mockReturnValueOnce(delayedMembers.promise)
    fireEvent.click(membersTrigger)
    const membersDialog = await b.view.findByRole('dialog', { name: '成员' })
    expect(within(membersDialog).getByRole('status').textContent).toContain('正在加载 Agent')
    delayedMembers.resolve({ ok: true, value: [b.status('member:builder', 'w1', 'builder', 'available')] } as never)
    await waitFor(() => expect(within(membersDialog).getAllByText('@builder')).toHaveLength(2))
    expect(within(membersDialog).getByText('Alpha')).toBeTruthy()
    expect(within(membersDialog).getByText('Beta')).toBeTruthy()
    const membersContent = membersDialog.querySelector('[tabindex="-1"]')
    await waitFor(() => expect(document.activeElement).toBe(membersContent))
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(b.view.queryByRole('dialog', { name: '成员' })).toBeNull()
    await waitFor(() => expect(document.activeElement).toBe(membersTrigger))
    b.members.mockRejectedValueOnce(new Error('members transport failed'))
    fireEvent.click(membersTrigger)
    expect((await b.view.findByRole('alert')).textContent).toContain('members transport failed')
    fireEvent.keyDown(document, { key: 'Escape' })
    await waitFor(() => expect(document.activeElement).toBe(membersTrigger))

    fireEvent.click(b.view.getByRole('button', { name: '对话' }))
    await waitFor(() => expect(document.documentElement.dataset.agentTeamMode).toBeUndefined())
    expect(await b.view.findByText('普通工作区')).toBeTruthy()
    expect(b.view.container.querySelector('[data-composer-seat]')).toBeTruthy()
    expect(await b.view.findByText('设置')).toBeTruthy()
    expect(mainViewSessionId(b)).toBe('ordinary-session')
    await b.runtime.dispose()
  })

  it('loads Workspace Agents and creates a durable Member without optimistic rows', async () => {
    const b = await runtimeWithTeam({ initialChannels: true })
    fireEvent.click(b.view.getByRole('button', { name: '团队' }))
    // The agents panel is the readiness line: no page tab stands for the
    // overview, and the roster loads underneath the selector.
    expect(await b.view.findByText('builder')).toBeTruthy()
    expect(b.view.getByRole('img', { name: '空闲' })).toBeTruthy()
    expect(b.view.getByRole('img', { name: '工作中' })).toBeTruthy()
    expect(b.view.getByRole('img', { name: '错误: model failed' })).toBeTruthy()
    expect(b.view.getByRole('img', { name: '不可用: preset missing' })).toBeTruthy()
    expect(b.members).toHaveBeenCalledWith({ workspaceId: 'w1' })

    const addAgentTrigger = b.view.getByRole('button', { name: '添加 Agent' })
    fireEvent.click(addAgentTrigger)
    expect(b.view.getByRole('dialog', { name: '添加 Agent' })).toBeTruthy()
    const agentName = b.view.getByLabelText('名称')
    await waitFor(() => expect(document.activeElement).toBe(agentName))
    fireEvent.change(agentName, { target: { value: 'reviewer' } })
    fireEvent.change(b.view.getByLabelText(/说明/), { target: { value: 'Reviews changes' } })
    // Creation has no Channel page: the Member joins Channels later from the
    // Channel side and stays reachable through its DM view meanwhile.
    expect(b.view.queryByRole('button', { name: /初始频道/ })).toBeNull()
    b.addMember.mockResolvedValueOnce({ ok: false, error: { message: 'connection lost' } } as never)
    fireEvent.click(b.view.getByRole('button', { name: '创建 Agent' }))
    expect((await b.view.findByRole('alert')).textContent).toContain('connection lost')
    expect((b.view.getByLabelText('名称') as HTMLInputElement).value).toBe('reviewer')
    expect(b.view.queryByText('reviewer')).toBeNull()
    fireEvent.click(b.view.getByRole('button', { name: '创建 Agent' }))

    expect(await b.view.findByText('reviewer')).toBeTruthy()
    expect(b.addMember).toHaveBeenLastCalledWith(expect.objectContaining({
      workspaceId: 'w1', channelRefs: [], handle: 'reviewer', description: 'Reviews changes', presetId: 'team-member',
    }))
    expect(b.addMember.mock.calls[0]![0].requestId).toBe(b.addMember.mock.calls[1]![0].requestId)
    await waitFor(() => expect(document.activeElement).toBe(addAgentTrigger))
    fireEvent.click(addAgentTrigger)
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(b.view.queryByRole('dialog', { name: '添加 Agent' })).toBeNull()
    await waitFor(() => expect(document.activeElement).toBe(addAgentTrigger))
    await b.runtime.dispose()
  })

  it('creates an Agent with empty description, no Channels, and an optional model', async () => {
    const b = await runtimeWithTeam({ initialChannels: true })
    fireEvent.click(b.view.getByRole('button', { name: '团队' }))
    await b.view.findByText('builder')
    fireEvent.click(b.view.getByRole('button', { name: '添加 Agent' }))
    fireEvent.change(b.view.getByLabelText('名称'), { target: { value: 'bare' } })
    // Description stays empty; the placeholder marks it optional.
    expect(b.view.getByPlaceholderText('留空则暂无描述')).toBeTruthy()
    // Pick a model through the capped menu; pinning reveals the effort row.
    fireEvent.click(await b.view.findByRole('button', { name: '模型' }))
    fireEvent.click(await within(document.body).findByRole('menuitem', { name: 'DeepSeek Chat' }))
    fireEvent.click(b.view.getByRole('button', { name: /推理强度/ }))
    fireEvent.click(await within(document.body).findByRole('menuitem', { name: 'high' }))
    // No Channel picker exists at creation; Channels join later from the Channel side.
    expect(b.view.queryByText('选择初始频道')).toBeNull()
    fireEvent.click(b.view.getByRole('button', { name: '创建 Agent' }))
    expect(await b.view.findByText('bare')).toBeTruthy()
    expect(b.addMember).toHaveBeenLastCalledWith(expect.objectContaining({
      workspaceId: 'w1', handle: 'bare', description: '', presetId: 'team-member', channelRefs: [],
      model: { provider: 'deepseek-official', model: 'deepseek-chat', reasoningEffort: 'high' },
    }))
    await b.runtime.dispose()
  })

  it('creates a Channel atomically with selected available Members and manages committed membership', async () => {
    const b = await runtimeWithTeam()
    fireEvent.click(b.view.getByRole('button', { name: '团队' }))
    expect(await b.view.findByText('还没有频道')).toBeTruthy()
    fireEvent.click(b.view.getByRole('button', { name: '新建频道' }))
    fireEvent.change(b.view.getByLabelText('名称'), { target: { value: 'backend' } })
    fireEvent.change(b.view.getByLabelText(/说明/), { target: { value: 'API implementation' } })
    fireEvent.click(b.view.getByRole('button', { name: /初始成员/ }))
    const unavailable = await within(document.body).findByRole('menuitem', { name: /offline/ }) as HTMLButtonElement
    expect(unavailable.disabled).toBe(true)
    fireEvent.click(await within(document.body).findByRole('menuitem', { name: /builder/ }))
    b.createChannel.mockResolvedValueOnce({ ok: false, error: { message: 'connection lost' } } as never)
    fireEvent.click(b.view.getByRole('button', { name: '创建频道' }))
    expect((await b.view.findByRole('alert')).textContent).toContain('connection lost')
    fireEvent.click(b.view.getByRole('button', { name: '创建频道' }))

    expect(await b.view.findByText('# backend')).toBeTruthy()
    expect(b.createChannel).toHaveBeenLastCalledWith(expect.objectContaining({
      workspaceId: 'w1', name: 'backend', description: 'API implementation', memberIds: ['member:builder'],
    }))
    expect(b.createChannel.mock.calls[0]![0].requestId).toBe(b.createChannel.mock.calls[1]![0].requestId)
    fireEvent.click(b.view.getByRole('button', { name: '# backend' }))
    fireEvent.click(await b.view.findByRole('button', { name: '管理成员' }))
    const manager = b.view.getByRole('dialog', { name: '频道成员' })
    expect(within(manager).getByText('@builder')).toBeTruthy()
    fireEvent.click(within(manager).getByRole('button', { name: '移除' }))
    await waitFor(() => { expect(b.removeChannelMember).toHaveBeenCalledWith(expect.objectContaining({ memberId: 'member:builder' })) })
    await b.runtime.dispose()
  })

  it('edits Channel membership from the sidebar row menu with idempotent retries', async () => {
    const b = await runtimeWithTeam({ initialChannels: true })
    fireEvent.click(b.view.getByRole('button', { name: '团队' }))
    expect(await b.view.findByText('# engineering')).toBeTruthy()

    fireEvent.click(b.view.getByRole('button', { name: 'engineering 的操作' }))
    fireEvent.click(await b.view.findByRole('menuitem', { name: '编辑频道' }))
    const editor = b.view.getByRole('dialog', { name: '编辑频道' })
    expect(within(editor).getByText('@builder')).toBeTruthy()
    // The fixture starts with an empty membership: builder's row offers Add.
    const builderRow = within(editor).getByText('@builder').closest('div') as HTMLElement
    expect(within(builderRow).getByRole('button', { name: '添加' })).toBeTruthy()
    // Offline members cannot join from here; their row stays disabled.
    const offlineRow = within(editor).getByText('@offline').closest('div') as HTMLElement
    expect((within(offlineRow).getByRole('button', { name: '添加' }) as HTMLButtonElement).disabled).toBe(true)

    b.joinChannel.mockResolvedValueOnce({ ok: false, error: { message: 'membership failed' } } as never)
    fireEvent.click(within(builderRow).getByRole('button', { name: '添加' }))
    expect(within(builderRow).getByRole('button', { name: '更新中…' })).toBeTruthy()
    expect((await within(builderRow).findByRole('alert')).textContent).toContain('membership failed')
    fireEvent.click(within(builderRow).getByRole('button', { name: '添加' }))
    await waitFor(() => { expect(b.joinChannel).toHaveBeenCalledTimes(2) })
    // The retry reuses the committed direction's request id until success.
    expect(b.joinChannel.mock.calls[0]![0].requestId).toBe(b.joinChannel.mock.calls[1]![0].requestId)
    await waitFor(() => { expect(within(builderRow).getByRole('button', { name: '移除' })).toBeTruthy() })
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(b.view.queryByRole('dialog', { name: '编辑频道' })).toBeNull()
    await b.runtime.dispose()
  })

  it('renames Channel display facts from the editor and refreshes the row', async () => {
    const b = await runtimeWithTeam({ initialChannels: true })
    fireEvent.click(b.view.getByRole('button', { name: '团队' }))
    expect(await b.view.findByText('# engineering')).toBeTruthy()

    fireEvent.click(b.view.getByRole('button', { name: 'engineering 的操作' }))
    fireEvent.click(await b.view.findByRole('menuitem', { name: '编辑频道' }))
    const editor = b.view.getByRole('dialog', { name: '编辑频道' })
    // Save stays disabled until something actually changes.
    expect(((within(editor).getByRole('button', { name: '保存' }) as HTMLButtonElement)).disabled).toBe(true)
    fireEvent.change(within(editor).getByLabelText('名称'), { target: { value: 'platform' } })
    fireEvent.change(within(editor).getByLabelText(/说明/), { target: { value: 'Infrastructure work' } })
    fireEvent.click(within(editor).getByRole('button', { name: '保存' }))
    await waitFor(() => { expect(b.updateChannel).toHaveBeenCalledWith(expect.objectContaining({
      workspaceId: 'w1', channelRef: 'channel:engineering', name: 'platform', description: 'Infrastructure work',
    })) })
    // The committed rename rides the projection refresh, not an optimistic row edit.
    expect(await b.view.findByText('# platform')).toBeTruthy()
    expect(b.view.queryByText('# engineering')).toBeNull()
    fireEvent.keyDown(document, { key: 'Escape' })
    await b.runtime.dispose()
  })

  it('offers 恢复 and 重启 in the row menu only where they apply and routes both through the Host remote', async () => {
    const b = await runtimeWithTeam({ initialChannels: true })
    fireEvent.click(b.view.getByRole('button', { name: '团队' }))
    await b.view.findByText('builder')

    // A healthy Member's menu carries only the editor entry.
    fireEvent.click(b.view.getByRole('button', { name: 'builder 的操作' }))
    const healthyMenu = await within(document.body).findByRole('menu')
    expect(within(healthyMenu).getByRole('menuitem', { name: '编辑 Agent' })).toBeTruthy()
    expect(within(healthyMenu).queryAllByRole('menuitem', { name: '恢复' })).toEqual([])
    expect(within(healthyMenu).queryAllByRole('menuitem', { name: '重启' })).toEqual([])
    // The error Member additionally gets the recovery entry.
    fireEvent.click(b.view.getByRole('button', { name: 'failed 的操作' }))
    fireEvent.click(await within(document.body).findByRole('menuitem', { name: '恢复' }))
    await waitFor(() => {
      expect(b.recoverMember).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: 'w1', memberId: 'member:failed' }))
    })
    // The unavailable Member gets the restart entry for a failed activation.
    fireEvent.click(b.view.getByRole('button', { name: 'offline 的操作' }))
    fireEvent.click(await within(document.body).findByRole('menuitem', { name: '重启' }))
    await waitFor(() => {
      expect(b.recoverMember).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: 'w1', memberId: 'member:offline' }))
    })
    // A restart that leaves the Member unavailable surfaces the diagnostic on the row.
    const alert = await b.view.findByRole('alert')
    expect(alert.textContent).toContain('重启已执行，成员仍不可用：preset missing')
    // A transport rejection surfaces as the row alert too.
    b.recoverMember.mockRejectedValueOnce(new Error('connection lost'))
    fireEvent.click(b.view.getByRole('button', { name: 'offline 的操作' }))
    fireEvent.click(await within(document.body).findByRole('menuitem', { name: '重启' }))
    await waitFor(() => { expect(b.view.getByRole('alert').textContent).toContain('重启执行失败：connection lost') })
    await b.runtime.dispose()
  })

  it('offers 重启 to a Member mid-transition so the Host can complete an interrupted swap', async () => {
    const b = await runtimeWithTeam({ initialChannels: true })
    fireEvent.click(b.view.getByRole('button', { name: '团队' }))
    await b.view.findByText('builder')
    // A transition whose durable binding moved ahead of the live handle:
    // the row is unavailable with the transient 'rollover' diagnostic. The
    // restart action is offered — the Host's recovery read completes the
    // swap when it was interrupted and no-ops when it already settled.
    b.members.mockImplementation(async () => ({ ok: true, value: [
      b.status('member:builder', 'w1', 'builder', 'unavailable', { class: 'rollover', detail: 'context rollover in progress' }),
    ] }))
    b.publishChannelUpdate()
    fireEvent.click(await b.view.findByRole('button', { name: 'builder 的操作' }))
    fireEvent.click(await within(document.body).findByRole('menuitem', { name: '重启' }))
    await waitFor(() => {
      expect(b.recoverMember).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: 'w1', memberId: 'member:builder' }))
    })
    await b.runtime.dispose()
  })

  it('retires the manual clear-context action and follows a Member rollover exactly once', async () => {
    const b = await runtimeWithTeam({ initialChannels: true })
    fireEvent.click(b.view.getByRole('button', { name: '团队' }))
    await b.view.findByText('builder')

    // The retired manual clear-context escape hatch never returns under its
    // old label. The visible context actions are 重置 and 压缩 instead,
    // offered to every live Member (active availability) and withheld from an
    // unavailable one.
    for (const handle of ['builder', 'worker', 'failed', 'offline']) {
      fireEvent.click(b.view.getByRole('button', { name: `${handle} 的操作` }))
      const menu = await within(document.body).findByRole('menu')
      expect(within(menu).queryByRole('menuitem', { name: '从全新上下文开始' })).toBeNull()
      if (handle === 'offline') {
        expect(within(menu).queryByRole('menuitem', { name: '重置' })).toBeNull()
        expect(within(menu).queryByRole('menuitem', { name: '压缩' })).toBeNull()
      } else {
        expect(within(menu).getByRole('menuitem', { name: '重置' })).toBeTruthy()
        expect(within(menu).getByRole('menuitem', { name: '压缩' })).toBeTruthy()
      }
      fireEvent.keyDown(document, { key: 'Escape' })
    }

    // While no Member page is embedded, a rollover binding change never
    // redirects the conversation seat.
    // Prime the change stream: the first wake advances the probe loop so
    // later publishes reach the listener (no roster change is attached to it).
    b.publishChannelUpdate()
    await new Promise(resolve => setTimeout(resolve, 30))
    b.members.mockImplementation(async () => ({ ok: true, value: [
      b.status('member:builder', 'w1', 'builder', 'available'),
    ].map(entry => ({ ...entry, member: { ...entry.member, sessionId: 'session:builder-next' } })) }))
    b.publishChannelUpdate()
    // The roster now reports only builder on the new binding: wait for the
    // refresh to land (worker's row disappears) before opening the page.
    await waitFor(() => { expect(b.view.queryByRole('button', { name: '打开 worker 的会话' })).toBeNull() }, { timeout: 3000 })
    expect(b.openSession.mock.calls.some(([id]) => String(id).includes('builder-next'))).toBe(false)

    // Open the Member's live page: the conversation seat embeds the
    // post-rollover Session the roster now reports.
    await b.runtime.sessions.add({ id: 'session:builder-next' as never, summary: { title: 'builder', cwd: '/work/alpha' } } as never)
    fireEvent.click(b.view.getByRole('button', { name: '打开 builder 的会话' }))
    await waitFor(() => {
      expect(b.view.getByRole('button', { name: '打开 builder 的会话' }).getAttribute('aria-current')).toBe('page')
    })
    const opened = b.openSession.mock.calls.length

    // A rollover that lands while the commit window still reports the Member
    // unavailable does not redirect — the new Session does not exist for the
    // client yet.
    b.members.mockImplementation(async () => ({ ok: true, value: [
      { ...b.status('member:builder', 'w1', 'builder', 'unavailable', { class: 'rollover', detail: 'context rollover in progress' }), member: { ...b.status('member:builder', 'w1', 'builder', 'unavailable').member, sessionId: 'session:builder-next-2' } },
    ] }))
    b.publishChannelUpdate()
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(b.openSession.mock.calls.length).toBe(opened)

    // Navigating away during the commit window cancels the follow: leaving
    // the Member page (back onto a Channel) rebinds the seat, so the later
    // active refresh must not yank the pane onto the new Session.
    fireEvent.click(b.view.getByRole('button', { name: '# engineering' }))
    await waitFor(() => { expect(b.view.getByRole('button', { name: '打开 builder 的会话' }).getAttribute('aria-current')).toBe(null) })
    b.members.mockImplementation(async () => ({ ok: true, value: [
      b.status('member:builder', 'w1', 'builder', 'available'),
    ].map(entry => ({ ...entry, member: { ...entry.member, sessionId: 'session:builder-next-2' } })) }))
    b.publishChannelUpdate()
    await new Promise(resolve => setTimeout(resolve, 80))
    expect(b.openSession.mock.calls.filter(([id]) => String(id).includes('builder-next-2')).length).toBe(0)

    // Returning to the Member page after the rollover settled opens the
    // post-rollover generation directly — the observation baseline has
    // already absorbed the change, so no pending follow remains.
    await b.runtime.sessions.add({ id: 'session:builder-next-2' as never, summary: { title: 'builder', cwd: '/work/alpha' } } as never)
    fireEvent.click(b.view.getByRole('button', { name: '打开 builder 的会话' }))
    await waitFor(() => {
      expect(b.openSession.mock.calls.filter(([id]) => String(id).includes('builder-next-2')).length).toBe(1)
    })
    await b.runtime.dispose()
  })

  it('edits Agent identity and pins a Member model through the editor', async () => {
    const b = await runtimeWithTeam({ initialChannels: true })
    fireEvent.click(b.view.getByRole('button', { name: '团队' }))
    await b.view.findByText('builder')

    fireEvent.click(b.view.getByRole('button', { name: 'builder 的操作' }))
    fireEvent.click(await b.view.findByRole('menuitem', { name: '编辑 Agent' }))
    const editor = b.view.getByRole('dialog', { name: '编辑 Agent' })
    // The card rides the widened class: the shared Modal's 380px default
    // squeezes the route pickers and the schedule rows.
    expect(editor.className).toContain('dialogWide')
    // The Host catalog arrives session-independently; the picker rides the
    // shared Menu primitive with the default entry leading each open.
    const modelTrigger = await within(editor).findByRole('button', { name: '模型' })
    await waitFor(() => { expect(modelTrigger.textContent).toContain('跟随全局默认') })
    fireEvent.click(modelTrigger)
    const modelMenu = within(document.body).getByRole('menu')
    expect(within(modelMenu).getByText('DeepSeek')).toBeTruthy()
    fireEvent.click(within(modelMenu).getByRole('menuitem', { name: 'DeepSeek Reasoner' }))
    await waitFor(() => { expect(modelTrigger.textContent).toContain('DeepSeek Reasoner') })
    fireEvent.change(within(editor).getByLabelText('名称'), { target: { value: 'architect' } })
    fireEvent.change(within(editor).getByLabelText(/说明/), { target: { value: 'System design owner' } })
    fireEvent.click(within(editor).getByRole('button', { name: '保存' }))
    await waitFor(() => { expect(b.updateMember).toHaveBeenCalledWith(expect.objectContaining({
      memberId: 'member:builder', handle: 'architect', description: 'System design owner',
      model: { provider: 'deepseek-official', model: 'deepseek-reasoner' },
    })) })
    // The renamed handle reaches the roster through the refreshed projection.
    expect(await b.view.findByText('architect')).toBeTruthy()
    fireEvent.keyDown(document, { key: 'Escape' })
    await b.runtime.dispose()
  })

  it('opens the Member Session inside Team mode from the Agent card', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1', initialChannels: true })
    await b.runtime.sessions.add({ id: 'session:member:builder' as never, summary: { title: 'builder', cwd: '/work/alpha' } } as never)
    await b.view.findByText('builder')
    fireEvent.click(await b.view.findByRole('button', { name: '# engineering' }))
    expect(await b.view.findByRole('heading', { name: '# engineering' })).toBeTruthy()
    expect(document.documentElement.dataset.agentTeamMode).toBe('team')
    // The conversation seat is the shipped root in every Team state; the dock
    // holds the Team pages beside it.
    expect(b.view.container.querySelector('[data-phase]')).toBeTruthy()
    expect(b.view.container.querySelector('[data-team-channel]')).toBeTruthy()

    fireEvent.click(b.view.getByRole('button', { name: '打开 builder 的会话' }))
    await waitFor(() => {
      expect(b.openSession).toHaveBeenCalledWith('session:member:builder')
    })
    // The card stays inside Team mode: the chrome remains mounted, the dock
    // keeps the Channel page, and the conversation seat turns to the Member
    // Session through the shipped root.
    expect(document.documentElement.dataset.agentTeamMode).toBe('team')
    await waitFor(() => { expect(mainViewSessionId(b)).toBe('session:member:builder') })
    await waitFor(() => { expect(b.view.container.querySelector('[data-phase]')).toBeTruthy() })
    expect(b.view.container.querySelector('[data-team-channel]')).toBeTruthy()
    // The single positioning highlight moves to the selected Agent card; the
    // workspace overview row goes quiet.
    const card = b.view.getByRole('button', { name: '打开 builder 的会话' })
    await waitFor(() => { expect(card.getAttribute('aria-current')).toBe('page') })
    for (const row of b.view.container.querySelectorAll('[aria-current="page"]')) {
      expect(row).toBe(card)
    }

    // Explicit Team navigation closes the embedded Member view again: the
    // selection returns to the Human's own session, the Channel page takes the
    // dock's seat back, and the card yields the marker.
    fireEvent.click(await b.view.findByRole('button', { name: '# engineering' }))
    await waitFor(() => { expect(mainViewSessionId(b)).toBe('ordinary-session') })
    expect(b.view.container.querySelector('[data-team-channel]')).toBeTruthy()
    expect(card.getAttribute('aria-current')).toBeNull()
    await b.runtime.dispose()
  })

  it('lends the Agent card the marker while the Tasks page stands in the dock', async () => {
    // The Tasks page is a Team face the reader can be standing on when they open
    // an Agent, and the Member conversation takes the conversation seat beside
    // it rather than covering it: the page keeps its place in the dock while
    // exactly one sidebar row — the Agent card — wears the marker, and the
    // entry takes the marker back on the way out.
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1', initialChannels: true })
    await b.runtime.sessions.add({ id: 'session:member:builder' as never, summary: { title: 'builder', cwd: '/work/alpha' } } as never)
    await b.view.findByText('builder')
    const entry = b.view.getByRole('button', { name: '任务' })
    fireEvent.click(entry)
    await waitFor(() => { expect(b.view.container.querySelector('[data-team-tasks]')).toBeTruthy() })
    await waitFor(() => { expect(entry.getAttribute('aria-current')).toBe('page') })

    const card = b.view.getByRole('button', { name: '打开 builder 的会话' })
    fireEvent.click(card)
    await waitFor(() => { expect(mainViewSessionId(b)).toBe('session:member:builder') })
    // The page keeps its dock seat while the card alone is marked: the Tasks
    // entry is a remembered location, not a second current page.
    expect(b.view.container.querySelector('[data-team-tasks]')).toBeTruthy()
    await waitFor(() => { expect(card.getAttribute('aria-current')).toBe('page') })
    expect(entry.getAttribute('aria-current')).toBeNull()
    for (const row of b.view.container.querySelectorAll('[aria-current="page"]')) expect(row).toBe(card)

    // Re-selecting the Tasks page closes the embedded Member view and puts the
    // reader back on the page they were reading, marker and all.
    fireEvent.click(entry)
    await waitFor(() => { expect(entry.getAttribute('aria-current')).toBe('page') })
    expect(b.view.container.querySelector('[data-team-tasks]')).toBeTruthy()
    expect(card.getAttribute('aria-current')).toBeNull()
    await b.runtime.dispose()
  })

  it('rebinds the underlying session when leaving an embedded Member view, so an off-seat rollover never blanks the seat', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1', initialChannels: true })
    // Added without taking the selection: the Human's ordinary session stays
    // the workspace service's `mainView` retention, the way a real Member
    // session exists beside it on the Host.
    await b.runtime.sessions.add({ id: 'session:member:builder' as never, summary: { title: 'builder', cwd: '/work/alpha' } } as never)
    await b.view.findByText('builder')
    fireEvent.click(await b.view.findByRole('button', { name: '# engineering' }))

    // Enter the Member page: the seat embeds the Member session while the
    // underlying DSH current still points at the Human's ordinary session
    // only until open() moves it.
    fireEvent.click(b.view.getByRole('button', { name: '打开 builder 的会话' }))
    await waitFor(() => { expect(mainViewSessionId(b)).toBe('session:member:builder') })

    // Leaving the Member page through Team navigation must rebind the
    // underlying selection back to the Human's original session exactly once —
    // a stale Member retention would otherwise become the next entry's
    // return target.
    fireEvent.click(b.view.getByRole('button', { name: '# engineering' }))
    await waitFor(() => { expect(b.view.container.querySelector('[data-team-channel]')).toBeTruthy() })
    expect(mainViewSessionId(b)).toBe('ordinary-session')
    expect(b.openSession.mock.calls.filter(([id]) => id === 'ordinary-session')).toHaveLength(1)
    const seat = b.view.container.querySelector('[data-team-channel]') as HTMLElement

    // The later rollover disposal of the Member session is now invisible to
    // the seat: the selection was already rebound, so no undefined gap, no
    // remount.
    await b.runtime.sessions.remove('session:member:builder')
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(mainViewSessionId(b)).toBe('ordinary-session')
    expect(b.view.container.querySelector('[data-team-channel]')).toBe(seat)
    expect(b.view.getByRole('heading', { name: '# engineering' })).toBeTruthy()
    await b.runtime.dispose()
  })

  it('keeps the departed Member retention when the return target is gone, without reopening the dead id', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1', initialChannels: true })
    await b.runtime.sessions.add({ id: 'session:member:builder' as never, summary: { title: 'builder', cwd: '/work/alpha' } } as never)
    await b.view.findByText('builder')
    fireEvent.click(await b.view.findByRole('button', { name: '# engineering' }))
    fireEvent.click(b.view.getByRole('button', { name: '打开 builder 的会话' }))
    await waitFor(() => { expect(mainViewSessionId(b)).toBe('session:member:builder') })

    // The return target dies while the Member page is embedded (the Host
    // disposed the Human's ordinary session). 0.1.7 exposes no public clear,
    // so leaving the view keeps the departed Member retention behind the Team
    // seat; the member-session exclusion in the next capture keeps it from
    // becoming a false return target.
    await b.runtime.sessions.remove('ordinary-session')
    fireEvent.click(b.view.getByRole('button', { name: '# engineering' }))
    await waitFor(() => { expect(b.view.container.querySelector('[data-team-channel]')).toBeTruthy() })
    expect(mainViewSessionId(b)).toBe('session:member:builder')
    // The dead target is never opened: unknown ids fail loud in the service.
    expect(b.openSession).not.toHaveBeenCalledWith('ordinary-session')
    await b.runtime.dispose()
  })

  it('edits Agent facts without a Channel membership section', async () => {
    const b = await runtimeWithTeam({ initialChannels: true })
    fireEvent.click(b.view.getByRole('button', { name: '团队' }))
    await b.view.findByText('builder')

    fireEvent.click(b.view.getByRole('button', { name: 'builder 的操作' }))
    fireEvent.click(await b.view.findByRole('menuitem', { name: '编辑 Agent' }))
    const editor = b.view.getByRole('dialog', { name: '编辑 Agent' })
    // Channel membership is managed from the Channel side: the editor carries
    // only handle, description, and model.
    expect(within(editor).queryByRole('button', { name: '添加' })).toBeNull()
    expect(within(editor).queryByRole('button', { name: '移除' })).toBeNull()
    expect(within(editor).queryByText(/频道成员/)).toBeNull()
    expect(within(editor).getByLabelText('名称')).toBeTruthy()
    fireEvent.change(within(editor).getByLabelText(/说明/), { target: { value: 'Edited description' } })
    fireEvent.click(within(editor).getByRole('button', { name: '保存' }))
    await waitFor(() => { expect(b.updateMember).toHaveBeenCalledWith(expect.objectContaining({
      memberId: 'member:builder', handle: 'builder', description: 'Edited description',
    })) })
    await waitFor(() => expect(b.view.queryByRole('dialog', { name: '编辑 Agent' })).toBeNull())
    await b.runtime.dispose()
  })

})

describe('Team archival surfaces', () => {
  it('archives an Agent from the row menu behind a destructive confirm', async () => {
    const b = await runtimeWithTeam({ initialChannels: true })
    fireEvent.click(b.view.getByRole('button', { name: '团队' }))
    await b.view.findByText('builder')

    // The danger entry sits in every Member's row menu.
    fireEvent.click(b.view.getByRole('button', { name: 'builder 的操作' }))
    fireEvent.click(await within(document.body).findByRole('menuitem', { name: '归档' }))
    expect(b.view.getByRole('dialog', { name: '归档 Agent：builder' })).toBeTruthy()
    // The notice states the recoverability contract: data kept, no restore
    // entry point yet.
    expect(b.view.getByRole('dialog', { name: '归档 Agent：builder' }).textContent).toContain('暂无恢复入口')
    expect(b.archiveMember).not.toHaveBeenCalled()
    // Cancel closes without routing.
    fireEvent.click(b.view.getByRole('button', { name: '取消' }))
    expect(b.view.queryByRole('dialog', { name: '归档 Agent：builder' })).toBeNull()
    expect(b.archiveMember).not.toHaveBeenCalled()
    // Confirm routes the durable archive; the archived state arrives through
    // the workspace refetch and the row disappears.
    fireEvent.click(b.view.getByRole('button', { name: 'builder 的操作' }))
    fireEvent.click(await within(document.body).findByRole('menuitem', { name: '归档' }))
    fireEvent.click(await b.view.findByRole('button', { name: /^归档$/ }))
    await waitFor(() => {
      expect(b.archiveMember).toHaveBeenCalledWith(expect.objectContaining({ memberId: 'member:builder' }))
    })
    await b.publishChannelUpdate()
    await waitFor(() => expect(b.view.queryByRole('button', { name: 'builder 的操作' })).toBeNull())
    await b.runtime.dispose()
  })

  it('resets an Agent session and schedules a compaction from the row menu', async () => {
    const b = await runtimeWithTeam({ initialChannels: true })
    fireEvent.click(b.view.getByRole('button', { name: '团队' }))
    await b.view.findByText('builder')

    // 重置 confirm: cancel routes nothing; confirm renews the Member's
    // Session through the Host rollover.
    fireEvent.click(b.view.getByRole('button', { name: 'builder 的操作' }))
    fireEvent.click(await within(document.body).findByRole('menuitem', { name: '重置' }))
    const resetDialog = b.view.getByRole('dialog', { name: '重置 Agent：builder' })
    expect(resetDialog.textContent).toContain('私有记忆不受影响')
    expect(b.clearMemberContext).not.toHaveBeenCalled()
    fireEvent.click(within(resetDialog).getByRole('button', { name: '取消' }))
    expect(b.view.queryByRole('dialog', { name: '重置 Agent：builder' })).toBeNull()
    fireEvent.click(b.view.getByRole('button', { name: 'builder 的操作' }))
    fireEvent.click(await within(document.body).findByRole('menuitem', { name: '重置' }))
    fireEvent.click(await b.view.findByRole('button', { name: /^重置$/ }))
    await waitFor(() => {
      expect(b.clearMemberContext).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: 'w1', memberId: 'member:builder' }))
    })

    // 压缩 picks the summarizing LLM: the default follows the session's
    // routed model; picking one pins it into the request. The Host schedules
    // the run behind the Member's current activity, so the dialog closes with
    // a schedule acknowledgement instead of waiting for the reduction.
    fireEvent.click(b.view.getByRole('button', { name: 'builder 的操作' }))
    fireEvent.click(await within(document.body).findByRole('menuitem', { name: '压缩' }))
    const compactDialog = b.view.getByRole('dialog', { name: '压缩 Agent：builder' })
    const modelTrigger = await within(compactDialog).findByRole('button', { name: '模型' })
    await waitFor(() => { expect(modelTrigger.textContent).toContain('跟随会话当前模型') })
    fireEvent.click(modelTrigger)
    fireEvent.click(within(document.body).getByRole('menuitem', { name: 'DeepSeek Reasoner' }))
    fireEvent.click(within(compactDialog).getByRole('button', { name: '开始压缩' }))
    await waitFor(() => {
      expect(b.compactMemberContext).toHaveBeenCalledWith(expect.objectContaining({
        workspaceId: 'w1', memberId: 'member:builder', model: { provider: 'deepseek-official', model: 'deepseek-reasoner' },
      }))
    })
    await waitFor(() => { expect(b.view.getByRole('alert').textContent).toContain('已提交压缩') })
    await b.runtime.dispose()
  })

  it('browses the Member session lineage read-only on the session-history page', async () => {
    const b = await runtimeWithTeam({ initialChannels: true })
    fireEvent.click(b.view.getByRole('button', { name: '团队' }))
    await b.view.findByText('builder')

    // 历史会话 takes the conversation seat with the stored-lineage page: the
    // live generation leads and its tail loads without ever activating or
    // writing a Session.
    fireEvent.click(b.view.getByRole('button', { name: 'builder 的操作' }))
    fireEvent.click(await within(document.body).findByRole('menuitem', { name: '历史会话' }))
    await b.view.findByText('历史会话：builder')
    const page = b.view.container.querySelector('[data-team-session-history]') as HTMLElement
    expect(page).toBeTruthy()
    await waitFor(() => expect(b.memberSessions).toHaveBeenCalledWith({ memberId: 'member:builder' }))
    expect(within(page).getByRole('button', { name: /当前会话/ }).textContent).toContain('30 条事件')
    await within(page).findByText('transcript tail of session-current')
    expect(within(page).getByRole('button', { name: /会话 #2/ }).textContent).toContain('120 条事件')

    // The lanes render as authored Markdown, not folded lines: the system
    // instruction and Team relay rows carry their labels, and the relay's
    // emphasis renders as markup instead of staying literal `**`.
    expect(within(page).getByText('系统指令')).toBeTruthy()
    expect(within(page).getByText('团队消息')).toBeTruthy()
    expect(within(page).getByText('quick check').closest('strong')).toBeTruthy()

    // The bounded tail offers one page of earlier history; loading it
    // prepends the older page and retires the control once none remains.
    fireEvent.click(within(page).getByRole('button', { name: '加载更早内容' }))
    await waitFor(() => expect(b.memberSessionTranscript).toHaveBeenCalledWith({ memberId: 'member:builder', sessionId: 'session-current', beforeSeq: 98 }))
    await within(page).findByText('the earliest page')
    await waitFor(() => expect(within(page).queryByRole('button', { name: '加载更早内容' })).toBeNull())

    // Selecting the archived generation re-reads that generation's own tail.
    fireEvent.click(within(page).getByRole('button', { name: /会话 #2/ }))
    await within(page).findByText('transcript tail of session-archived')
    await waitFor(() => expect(b.memberSessionTranscript).toHaveBeenCalledWith({ memberId: 'member:builder', sessionId: 'session-archived' }))

    // 返回 clears the durable face and closes the page's own tab: session
    // history has no Team page underneath it, so leaving means the tab goes.
    fireEvent.click(within(page).getByRole('button', { name: '返回' }))
    await waitFor(() => expect(b.view.container.querySelector('[data-team-session-history]')).toBeNull())
    await b.runtime.dispose()
  })

  it('lands the session-history page on the newest readable generation, never fetching an unreadable binding', async () => {
    const b = await runtimeWithTeam({ initialChannels: true })
    // A context transition in flight: the Host reports the newest binding as
    // an unreadable entry (no metadata) with readable archived ancestors
    // behind it. The page must not auto-select what it cannot read.
    b.memberSessions.mockImplementation(async () => ({
      ok: true as const,
      value: [
        { sessionId: 'session-pending', isCurrent: true },
        { sessionId: 'session-archived', isCurrent: false, createdAt: 1_729_000_000_000, eventCount: 120 },
      ],
    }))
    fireEvent.click(b.view.getByRole('button', { name: '团队' }))
    await b.view.findByText('builder')
    fireEvent.click(b.view.getByRole('button', { name: 'builder 的操作' }))
    fireEvent.click(await within(document.body).findByRole('menuitem', { name: '历史会话' }))
    await b.view.findByText('历史会话：builder')
    const page = b.view.container.querySelector('[data-team-session-history]') as HTMLElement
    // The archived readable generation serves the transcript instead.
    await within(page).findByText('transcript tail of session-archived')
    expect(b.memberSessionTranscript.mock.calls.every(([request]) => request.sessionId !== 'session-pending')).toBe(true)
    // Its rail row stays selectable-shaped but disabled, labeled unreadable.
    const currentRow = within(page).getByRole('button', { name: /当前会话/ }) as HTMLButtonElement
    expect(currentRow.disabled).toBe(true)
    expect(currentRow.textContent).toContain('归档日志不可读')
    fireEvent.click(within(page).getByRole('button', { name: '返回' }))
    await b.runtime.dispose()
  })

  it('labels a generation inherited across a succession edge with its retired predecessor', async () => {
    const b = await runtimeWithTeam({ initialChannels: true })
    // A supervision succession: the successor's own live generation plus the
    // Session carried over from the retired predecessor, which the Host marks
    // with the predecessor's handle.
    b.memberSessions.mockImplementation(async () => ({
      ok: true as const,
      value: [
        { sessionId: 'session-current', isCurrent: true, createdAt: 1_729_999_000_000, eventCount: 30 },
        { sessionId: 'session-predecessor', isCurrent: false, createdAt: 1_729_000_000_000, eventCount: 120, predecessorHandle: 'builder' },
      ],
    }))
    fireEvent.click(b.view.getByRole('button', { name: '团队' }))
    await b.view.findByText('builder')
    fireEvent.click(b.view.getByRole('button', { name: 'builder 的操作' }))
    fireEvent.click(await within(document.body).findByRole('menuitem', { name: '历史会话' }))
    await b.view.findByText('历史会话：builder')
    const page = b.view.container.querySelector('[data-team-session-history]') as HTMLElement
    // The inherited row is labeled by its retired owner's handle, not as an
    // anonymous "#2" generation, and its transcript opens on demand.
    const inheritedRow = await within(page).findByRole('button', { name: /继承自 builder/ })
    expect(inheritedRow.textContent).toContain('120 条事件')
    expect(within(page).queryByRole('button', { name: /会话 #2/ })).toBeNull()
    fireEvent.click(inheritedRow)
    await within(page).findByText('transcript tail of session-predecessor')
    await waitFor(() => expect(b.memberSessionTranscript).toHaveBeenCalledWith({ memberId: 'member:builder', sessionId: 'session-predecessor' }))
    await b.runtime.dispose()
  })

  it('states honestly when no session generation is readable yet', async () => {
    const b = await runtimeWithTeam({ initialChannels: true })
    b.memberSessions.mockImplementation(async () => ({
      ok: true as const,
      value: [{ sessionId: 'session-pending', isCurrent: true }],
    }))
    fireEvent.click(b.view.getByRole('button', { name: '团队' }))
    await b.view.findByText('builder')
    fireEvent.click(b.view.getByRole('button', { name: 'builder 的操作' }))
    fireEvent.click(await within(document.body).findByRole('menuitem', { name: '历史会话' }))
    const page = b.view.container.querySelector('[data-team-session-history]') as HTMLElement
    await within(page).findByText(/暂无可读的会话世代/)
    expect(b.memberSessionTranscript).not.toHaveBeenCalled()
    await b.runtime.dispose()
  })

  it('persists the session-history face and retires it on Back', async () => {
    const b = await runtimeWithTeam({ initialChannels: true })
    fireEvent.click(b.view.getByRole('button', { name: '团队' }))
    await b.view.findByText('builder')
    fireEvent.click(b.view.getByRole('button', { name: 'builder 的操作' }))
    fireEvent.click(await within(document.body).findByRole('menuitem', { name: '历史会话' }))
    await b.view.findByText('历史会话：builder')
    // The audit target is a durable navigation fact: the branded Member id
    // rides the same snapshot the other faces write, so a reload reopens it.
    expect(JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '')).toMatchObject({ mode: 'team', sessionHistory: 'member:builder' })
    const page = b.view.container.querySelector('[data-team-session-history]') as HTMLElement
    fireEvent.click(within(page).getByRole('button', { name: '返回' }))
    await waitFor(() => expect(JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '')).not.toHaveProperty('sessionHistory'))
    await b.runtime.dispose()
  })

  it('replaces the rail empty claims with one error line when the connection drops', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
    const readChannels = b.viewChannels.getMockImplementation()!
    const readMembers = b.members.getMockImplementation()!
    await b.view.findByText('还没有频道')
    // The opening probe consumes the first publish silently, so the second one
    // is what refreshes the mounted Panels — here with an emptied roster.
    b.publishChannelUpdate()
    b.members.mockResolvedValue({ ok: true, value: [] } as never)
    b.publishChannelUpdate()
    await b.view.findByText('还没有 Agent')

    // The Host connection drops: each Panel reports the failure on the rail,
    // and a failed load must not additionally read as an empty workspace. The
    // reads fail too, exactly as they do when the transport is gone.
    b.viewChannels.mockResolvedValue({ ok: false, error: { message: 'transport down' } } as never)
    b.members.mockResolvedValue({ ok: false, error: { message: 'transport down' } } as never)
    b.failChanges()
    expect((await b.view.findAllByText('transport down')).length).toBeGreaterThanOrEqual(2)
    expect(b.view.queryByText('还没有频道')).toBeNull()
    expect(b.view.queryByText('还没有 Agent')).toBeNull()

    // The transport returns and the wake that follows carries a new version:
    // the still-mounted rail drops the error line and picks up the Channel
    // created while it was cut off — no remount, no page reload.
    b.seedChannel({ channelRef: 'channel:recovery', workspaceId: 'w1', name: 'recovery', description: 'created while cut off', createdAtSequence: 2 })
    b.viewChannels.mockImplementation(readChannels)
    b.members.mockImplementation(readMembers)
    b.recoverChanges()
    await b.view.findByRole('button', { name: '# recovery' })
    expect(b.view.queryByText('transport down')).toBeNull()
    await b.runtime.dispose()
  })

  it('archives a Channel from the row menu behind a destructive confirm', async () => {
    const b = await runtimeWithTeam({ initialChannels: true })
    fireEvent.click(b.view.getByRole('button', { name: '团队' }))
    await b.view.findByText('# engineering')

    fireEvent.click(b.view.getByRole('button', { name: 'engineering 的操作' }))
    fireEvent.click(await within(document.body).findByRole('menuitem', { name: '归档频道' }))
    expect(b.view.getByRole('dialog', { name: '归档频道：engineering' })).toBeTruthy()
    expect(b.view.getByRole('dialog', { name: '归档频道：engineering' }).textContent).toContain('暂无恢复入口')
    expect(b.archiveChannel).not.toHaveBeenCalled()
    fireEvent.click(b.view.getByRole('button', { name: '取消' }))
    expect(b.view.queryByRole('dialog', { name: '归档频道：engineering' })).toBeNull()
    fireEvent.click(b.view.getByRole('button', { name: 'engineering 的操作' }))
    fireEvent.click(await within(document.body).findByRole('menuitem', { name: '归档频道' }))
    fireEvent.click(await b.view.findByRole('button', { name: /^归档频道$/ }))
    await waitFor(() => {
      expect(b.archiveChannel).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: 'w1', channelRef: 'channel:engineering' }))
    })
    await b.publishChannelUpdate()
    await waitFor(() => expect(b.view.queryByRole('button', { name: 'engineering 的操作' })).toBeNull())
    await b.runtime.dispose()
  })
})
