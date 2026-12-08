// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, waitFor, within } from '@testing-library/react'
import { usePinnedBrowserLanguages } from '@deepseek-ai/dsh-client-test-runtime'
import { runtimeWithTeam } from './harness.tsx'
import { STORAGE_KEY } from '../src/client/navigation.ts'

usePinnedBrowserLanguages('zh-CN')
afterEach(cleanup)
beforeEach(() => { localStorage.clear() })

/** One Task-list row as the Host projects it; workspaceId tags the source Workspace. */
function taskRow(workspaceId: string, taskRef: string, overrides: Record<string, unknown> = {}): { readonly workspaceId: string; readonly row: Record<string, unknown> } {
  return {
    workspaceId,
    row: {
      taskRef,
      threadRef: taskRef.replace('task:', 'thread:'),
      channelRef: 'channel:engineering',
      taskNumber: Number(taskRef.replace('task:', '')),
      status: 'in_progress',
      resolution: 'open',
      subject: 'Ship the rollout',
      claimOwners: [],
      lastActivityAt: '2026-09-13T04:00:00.000Z',
      ...overrides,
    },
  }
}

describe('Team Tasks surfaces', () => {
  it('scopes the board to the browsed workspace: one load per refresh, no other workspace merges in, no workspace prefix on rows', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
    b.seedTasks([taskRow('w1', 'task:1'), taskRow('w2', 'task:5')])
    fireEvent.click(await b.view.findByRole('button', { name: '任务' }))
    await b.view.findByRole('button', { name: /^Task #1 进行中/ })
    // One refresh issues exactly one call, and it names the browsed Workspace:
    // the cross-workspace merge is gone, so Beta's Task never lands here.
    await waitFor(() => expect(b.tasks).toHaveBeenCalledTimes(1))
    expect(b.tasks).toHaveBeenCalledWith({ workspaceId: 'w1' })
    expect(b.tasks).not.toHaveBeenCalledWith({ workspaceId: 'w2' })
    expect(b.view.queryByRole('button', { name: /^Task #5/ })).toBeNull()
    // The card opens with its Task number — no workspace-title prefix.
    expect(b.view.getByRole('button', { name: /^Task #1 进行中/ })).toBeTruthy()
    // The header names the browsed Workspace beside the title.
    expect(b.view.getByRole('heading', { name: '任务 · Alpha' })).toBeTruthy()
    await b.runtime.dispose()
  })

  it('re-reads the board only when its 刷新 button is clicked', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
    b.seedTasks([taskRow('w1', 'task:1')])
    fireEvent.click(await b.view.findByRole('button', { name: '任务' }))
    await b.view.findByRole('button', { name: /^Task #1 进行中/ })
    // The first entry loads once; re-entering or waiting never re-reads on
    // its own — the click is the only re-read.
    await waitFor(() => expect(b.tasks).toHaveBeenCalledTimes(1))
    fireEvent.click(b.view.getByRole('button', { name: '刷新' }))
    await waitFor(() => expect(b.tasks).toHaveBeenCalledTimes(2))
    expect(b.tasks).toHaveBeenLastCalledWith({ workspaceId: 'w1' })
    await b.runtime.dispose()
  })

  it('reloads the board for the workspace the selector switches to while the tab is open', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
    b.seedTasks([taskRow('w1', 'task:1'), taskRow('w2', 'task:5')])
    fireEvent.click(await b.view.findByRole('button', { name: '任务' }))
    await b.view.findByRole('button', { name: /^Task #1 进行中/ })
    // Switch through the selector's own menu — the real sidebar path; the
    // portaled list can be re-rendered between query and click, so the
    // interaction retries until the navigation snapshot actually moves.
    fireEvent.click(await b.view.findByRole('button', { name: '工作区，Alpha' }))
    await waitFor(() => {
      fireEvent.click(within(document.body).getByRole('menuitem', { name: 'Beta' }))
      expect(b.runtime.ctx.teamNavigation.getSnapshot().workspaceId).toBe('w2')
    })
    // The board reloads in place for the new Workspace — the refresh ticket
    // guards the overlap — the header follows the selector, and Alpha's rows
    // are gone.
    await waitFor(() => expect(b.tasks).toHaveBeenLastCalledWith({ workspaceId: 'w2' }))
    await b.view.findByRole('button', { name: /^Task #5 进行中/ })
    expect(b.view.queryByRole('button', { name: /^Task #1 进行中/ })).toBeNull()
    expect(b.view.getByRole('heading', { name: '任务 · Beta' })).toBeTruthy()
    await b.runtime.dispose()
  })

  it('draws the guide empty state and sends no request when no workspace is browsable', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
    // The saved selection names no visible workspace any more: nothing is
    // browsable, so the page guides instead of loading.
    await b.runtime.workspaces.update(draft => { draft.items = [] as never })
    fireEvent.click(await b.view.findByRole('button', { name: '任务' }))
    expect(await b.view.findByText('选择工作区后查看其任务')).toBeTruthy()
    expect(b.view.getByText('先在侧边栏选择一个工作区')).toBeTruthy()
    expect(b.tasks).not.toHaveBeenCalled()
    await b.runtime.dispose()
  })

  it('selects open rows, shows the batch bar, and resolves the selection through one changeTasks call', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
    b.seedTasks([taskRow('w1', 'task:1'), taskRow('w1', 'task:2')])
    fireEvent.click(await b.view.findByRole('button', { name: '任务' }))
    // The checkbox sits outside the row button, so a select never opens the
    // Thread; the bar names the running count the checkboxes hold.
    fireEvent.click(await b.view.findByRole('checkbox', { name: '选择任务 1' }))
    fireEvent.click(b.view.getByRole('checkbox', { name: '选择任务 2' }))
    const bar = await b.view.findByRole('toolbar', { name: '已选 2 项' })
    expect(within(bar).getByText('已选 2 项')).toBeTruthy()
    fireEvent.click(within(bar).getByRole('button', { name: '验收所选' }))
    await waitFor(() => expect(b.changeTasks).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceId: 'w1', taskRefs: ['task:1', 'task:2'], action: 'accept' })))
    // The accepted rows move to the done section, the selection clears with the
    // bar, and the note names what the batch committed as one status line.
    await waitFor(() => expect(b.view.getByRole('heading', { name: /已完成/ })).toBeTruthy())
    expect(b.view.queryByRole('toolbar')).toBeNull()
    expect(b.view.queryByRole('checkbox', { name: '选择任务 1' })).toBeNull()
    expect(b.view.getByRole('status').textContent).toBe('已提交 2 项')
    await b.runtime.dispose()
  })

  it('reports already-resolved rows in the note while the rest commits', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
    b.seedTasks([taskRow('w1', 'task:1'), taskRow('w1', 'task:2')])
    fireEvent.click(await b.view.findByRole('button', { name: '任务' }))
    fireEvent.click(await b.view.findByRole('checkbox', { name: '选择任务 1' }))
    fireEvent.click(b.view.getByRole('checkbox', { name: '选择任务 2' }))
    const bar = await b.view.findByRole('toolbar', { name: '已选 2 项' })
    b.changeTasks.mockResolvedValueOnce({ ok: true as const, value: { outcomes: [
      { kind: 'committed' as const, taskRef: 'task:1', receipt: {}, task: {}, thread: {}, activity: {} },
      { kind: 'already_resolved' as const, taskRef: 'task:2' },
    ] } } as never)
    fireEvent.click(within(bar).getByRole('button', { name: '验收所选' }))
    // One line, both facts: what committed and what the Host refused to touch.
    expect(await b.view.findByText('已提交 1 项；1 项已是终态，未变更')).toBeTruthy()
    await b.runtime.dispose()
  })

  it('keeps the selection and shows the failure when the batch call itself fails', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
    b.seedTasks([taskRow('w1', 'task:1')])
    fireEvent.click(await b.view.findByRole('button', { name: '任务' }))
    fireEvent.click(await b.view.findByRole('checkbox', { name: '选择任务 1' }))
    const bar = await b.view.findByRole('toolbar', { name: '已选 1 项' })
    b.changeTasks.mockResolvedValueOnce({ ok: false as const, error: { message: 'transport down' } } as never)
    fireEvent.click(within(bar).getByRole('button', { name: '关闭所选' }))
    // A failed run commits nothing, so the checkout survives: the reader can
    // retry the same selection without rebuilding it.
    expect(await within(bar).findByText('transport down')).toBeTruthy()
    expect(b.view.getByRole('checkbox', { name: '选择任务 1' })).toBeTruthy()
    await b.runtime.dispose()
  })

  it('opens a card into the in-page detail and jumps to the Thread only through 打开完整 Thread', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1', seededMessages: [{ body: 'Thread opener', occurredAt: '2026-09-13T04:00:00.000Z' }], seedTaskRef: 'task:1', seedThreadRef: 'thread:1' })
    b.seedTasks([taskRow('w1', 'task:1')])
    fireEvent.click(await b.view.findByRole('button', { name: '任务' }))
    // The card body click opens the detail in page: the board swaps out, one
    // readThread answers with the anchor body, and the navigation snapshot
    // never moves — page-local state, so leaving the tab or refreshing
    // returns to the board.
    fireEvent.click(await b.view.findByRole('button', { name: /Ship the rollout/ }))
    const detail = await b.view.findByRole('region', { name: 'Task #1' })
    await waitFor(() => expect(b.readThread).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: 'w1', threadRef: 'thread:1' })))
    expect(await within(detail).findByText('Thread opener')).toBeTruthy()
    const snapshot = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '')
    expect(snapshot).toMatchObject({ mode: 'team', workspaceId: 'w1' })
    expect(snapshot).not.toHaveProperty('threadRef')
    expect(snapshot).not.toHaveProperty('threadOrigin')
    // The explicit jump is the only Thread door: the Workspace is selected,
    // then the Thread carries the Tasks origin — the persisted location names
    // the Thread and remembers the board behind it.
    fireEvent.click(within(detail).getByRole('button', { name: '打开完整 Thread' }))
    await waitFor(() => expect(JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '')).toMatchObject({ mode: 'team', workspaceId: 'w1', channelRef: 'channel:engineering', threadRef: 'thread:1', threadOrigin: 'tasks' }))
    // Back goes to the Tasks board this Thread was entered from.
    fireEvent.click(await b.view.findByRole('button', { name: '返回任务列表' }))
    await waitFor(() => expect(JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '')).toMatchObject({ mode: 'team', workspaceId: 'w1', tasks: true }))
    expect(JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '')).not.toHaveProperty('threadRef')
    expect(JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '')).not.toHaveProperty('threadOrigin')
    await b.view.findByRole('button', { name: /Ship the rollout/ })
    expect(b.view.container.querySelector('[data-team-tasks]')).toBeTruthy()
    await b.runtime.dispose()
  })

  it('keeps the checkbox and the card menu from opening the detail', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
    b.seedTasks([taskRow('w1', 'task:1', { status: 'todo' })])
    fireEvent.click(await b.view.findByRole('button', { name: '任务' }))
    // The checkbox sits outside the row button: a select never opens the detail.
    fireEvent.click(await b.view.findByRole('checkbox', { name: '选择任务 1' }))
    expect(b.view.container.querySelector('[data-task-detail]')).toBeNull()
    expect(b.view.getByRole('toolbar', { name: '已选 1 项' })).toBeTruthy()
    // The menu resolves through the Host batch — its own click, still no detail.
    fireEvent.click(b.view.getByRole('button', { name: 'Task #1 的操作' }))
    fireEvent.click(await within(document.body).findByRole('menuitem', { name: '验收' }))
    await waitFor(() => expect(b.changeTasks).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceId: 'w1', taskRefs: ['task:1'], action: 'accept' })))
    expect(b.view.container.querySelector('[data-task-detail]')).toBeNull()
    await b.runtime.dispose()
  })

  it('renders the anchor body through the Markdown pipeline: heading, list, code, and table', async () => {
    const body = [
      '# 详情渲染验收',
      '',
      '- 第一条:列表渲染',
      '- 第二条:也渲染',
      '',
      '```bash',
      'npm run build',
      '```',
      '',
      '| 列 | 值 |',
      '| --- | --- |',
      '| 构建 | 通过 |',
    ].join('\n')
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1', seededMessages: [{ body, occurredAt: '2026-09-13T04:00:00.000Z' }], seedTaskRef: 'task:1', seedThreadRef: 'thread:1' })
    b.seedTasks([taskRow('w1', 'task:1')])
    fireEvent.click(await b.view.findByRole('button', { name: '任务' }))
    fireEvent.click(await b.view.findByRole('button', { name: /Ship the rollout/ }))
    const detail = await b.view.findByRole('region', { name: 'Task #1' })
    // The anchor body renders as real Markdown DOM inside the same
    // message-markdown wrapper the Thread page speaks — elements, not text.
    await waitFor(() => expect(detail.querySelector('[class*="messageMarkdown"] h1')?.textContent).toBe('详情渲染验收'))
    expect(detail.querySelectorAll('[class*="messageMarkdown"] li')).toHaveLength(2)
    expect(detail.querySelector('[class*="messageMarkdown"] pre code')).not.toBeNull()
    expect(detail.querySelector('[class*="messageMarkdown"] table')).not.toBeNull()
    await b.runtime.dispose()
  })

  it('returns to the board from the detail through the back control', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1', seededMessages: [{ body: 'Thread opener', occurredAt: '2026-09-13T04:00:00.000Z' }], seedTaskRef: 'task:1', seedThreadRef: 'thread:1' })
    b.seedTasks([taskRow('w1', 'task:1')])
    fireEvent.click(await b.view.findByRole('button', { name: '任务' }))
    fireEvent.click(await b.view.findByRole('button', { name: /Ship the rollout/ }))
    const detail = await b.view.findByRole('region', { name: 'Task #1' })
    fireEvent.click(within(detail).getByRole('button', { name: '返回看板' }))
    expect(b.view.container.querySelector('[data-task-detail]')).toBeNull()
    // The lanes are the board's own regions; they answer again.
    await b.view.findByRole('region', { name: '进行中 1' })
    await b.runtime.dispose()
  })

  it('accepts from the detail through the same resolve path and re-derives the row in place', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
    b.seedTasks([taskRow('w1', 'task:1')])
    fireEvent.click(await b.view.findByRole('button', { name: '任务' }))
    fireEvent.click(await b.view.findByRole('button', { name: /Ship the rollout/ }))
    const detail = await b.view.findByRole('region', { name: 'Task #1' })
    fireEvent.click(within(detail).getByRole('button', { name: '验收' }))
    await waitFor(() => expect(b.changeTasks).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceId: 'w1', taskRefs: ['task:1'], action: 'accept' })))
    // The detail stays open and re-derives the refreshed row: the standing
    // word moves to the finished lane's, and the actions fold to reopen.
    expect(await within(detail).findByText('已完成')).toBeTruthy()
    expect(within(detail).getByRole('button', { name: '重新打开' })).toBeTruthy()
    expect(within(detail).queryByRole('button', { name: '验收' })).toBeNull()
    await b.runtime.dispose()
  })

  it('returns to the board with a note when a wake resolves the open task elsewhere', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
    b.seedTasks([taskRow('w1', 'task:1')])
    fireEvent.click(await b.view.findByRole('button', { name: '任务' }))
    fireEvent.click(await b.view.findByRole('button', { name: /Ship the rollout/ }))
    await b.view.findByRole('region', { name: 'Task #1' })
    // The Host resolved the Task outside this page: the next refresh lands
    // without the row, the detail closes, and the board says so.
    b.seedTasks([])
    expect((await b.view.findByRole('status')).textContent).toBe('任务已不在看板上')
    expect(b.view.container.querySelector('[data-task-detail]')).toBeNull()
    await b.runtime.dispose()
  })

  it('surfaces a failed detail read with retry and recovers through it', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1', seededMessages: [{ body: 'Thread opener', occurredAt: '2026-09-13T04:00:00.000Z' }], seedTaskRef: 'task:1', seedThreadRef: 'thread:1' })
    b.seedTasks([taskRow('w1', 'task:1')])
    b.readThread.mockResolvedValueOnce({ ok: false as const, error: { message: 'thread read refused' } } as never)
    fireEvent.click(await b.view.findByRole('button', { name: '任务' }))
    fireEvent.click(await b.view.findByRole('button', { name: /Ship the rollout/ }))
    expect(await b.view.findByText('任务内容加载失败：thread read refused')).toBeTruthy()
    fireEvent.click(b.view.getByRole('button', { name: '重试' }))
    // The retry re-issues the read; the bench's next answer is the seeded one.
    expect(await b.view.findByText('Thread opener')).toBeTruthy()
    await b.runtime.dispose()
  })

  it('lays the board out by derived standing with a count per lane and the three-line card anatomy', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
    b.seedTasks([
      taskRow('w1', 'task:1', { status: 'todo' }),
      taskRow('w1', 'task:2', { status: 'in_progress', claimOwners: [{ memberId: 'member:builder', name: 'builder' }] }),
      taskRow('w1', 'task:3', { status: 'in_review' }),
      taskRow('w1', 'task:4', { status: 'done', resolution: 'accepted' }),
      taskRow('w1', 'task:5', { status: 'closed', resolution: 'closed' }),
      // A split step under Task #1: the parent's footer carries the tree as a
      // done/total chip — the board is flat, so the tree rides the card.
      taskRow('w1', 'task:6', { status: 'todo', parentTaskRef: 'task:1' }),
    ])
    fireEvent.click(await b.view.findByRole('button', { name: '任务' }))
    // The board renders after the per-Workspace reads answer; wait on a lane
    // first, then address the lanes by their stable column keys.
    await b.view.findByRole('region', { name: /待处理/ })
    const laneFor = (key: string): HTMLElement => {
      const lane = b.view.container.querySelector<HTMLElement>(`[data-board-column="${key}"]`)
      if (lane === null) throw new Error(`missing lane ${key}`)
      return lane
    }
    // Every lane renders — empty ones say so — and each card sits in the lane
    // its derived standing names, one card per Task. The card's head line names
    // its standing, which separates it from its own overflow menu label.
    expect(within(laneFor('todo')).getByRole('button', { name: /^Task #1 待处理/ })).toBeTruthy()
    expect(within(laneFor('in_progress')).getByRole('button', { name: /^Task #2 进行中/ })).toBeTruthy()
    expect(within(laneFor('in_review')).getByRole('button', { name: /^Task #3 待验收/ })).toBeTruthy()
    expect(within(laneFor('done')).getByRole('button', { name: /^Task #4 已完成/ })).toBeTruthy()
    expect(within(laneFor('done')).getByRole('button', { name: /^Task #5 已关闭/ })).toBeTruthy()
    for (const key of ['todo', 'in_progress', 'in_review', 'done']) {
      expect(within(laneFor(key)).queryByText('暂无任务')).toBeNull()
    }
    // Each lane header is a real heading naming the lane and how much it holds.
    expect(within(laneFor('in_progress')).getByRole('heading', { name: '进行中 1' })).toBeTruthy()
    // The card anatomy: the head line carries the Task number chip and the
    // standing word, the subject is plain text on its own line, and the footer
    // carries the owners' stack and the relative instant. The drag contract
    // rides the same button: the ref and standing attributes stay on it.
    const card = within(laneFor('todo')).getByRole('button', { name: /^Task #1 待处理/ })
    expect(within(card).getByText('Task #1')).toBeTruthy()
    expect(within(card).getByText('待处理')).toBeTruthy()
    expect(within(card).getByText('Ship the rollout')).toBeTruthy()
    expect(within(card).getByText('子任务 0/1')).toBeTruthy()
    expect(card.getAttribute('data-task-ref')).toBe('task:1')
    expect(card.getAttribute('data-task-status')).toBe('todo')
    expect(card.querySelector('time')).not.toBeNull()
    // The owner stack speaks the shared identity label in the footer.
    const ownerCard = within(laneFor('in_progress')).getByRole('button', { name: /^Task #2 进行中/ })
    expect(within(ownerCard).getByRole('img', { name: '由 @builder 处理' })).toBeTruthy()
    // Terminal cards render no checkbox — the checkout is for open work only.
    expect(within(laneFor('done')).queryByRole('checkbox')).toBeNull()
    await b.runtime.dispose()
  })

  it('drops an open card onto the finished lane to accept it through the Host batch', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
    b.seedTasks([taskRow('w1', 'task:1', { status: 'in_review' })])
    fireEvent.click(await b.view.findByRole('button', { name: '任务' }))
    const card = await b.view.findByRole('button', { name: /Ship the rollout/ })
    fireEvent.dragStart(card)
    const doneLane = await b.view.findByRole('region', { name: '已完成 0' })
    fireEvent.dragOver(doneLane, { dataTransfer: { dropEffect: 'move' } })
    fireEvent.drop(doneLane, { dataTransfer: { dropEffect: 'move' } })
    await waitFor(() => expect(b.changeTasks).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceId: 'w1', taskRefs: ['task:1'], action: 'accept' })))
    // The batch note line names the single committed move.
    expect(await b.view.findByRole('status')).toBeTruthy()
    await b.runtime.dispose()
  })

  it('drops a finished card back out to reopen it', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
    b.seedTasks([taskRow('w1', 'task:1', { status: 'done', resolution: 'accepted' })])
    fireEvent.click(await b.view.findByRole('button', { name: '任务' }))
    const card = await b.view.findByRole('button', { name: /Ship the rollout/ })
    fireEvent.dragStart(card)
    const todoLane = await b.view.findByRole('region', { name: '待处理 0' })
    fireEvent.dragOver(todoLane, { dataTransfer: { dropEffect: 'move' } })
    fireEvent.drop(todoLane, { dataTransfer: { dropEffect: 'move' } })
    await waitFor(() => expect(b.changeTasks).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceId: 'w1', taskRefs: ['task:1'], action: 'reopen' })))
    await b.runtime.dispose()
  })

  it('drops a to-do card onto In progress to open the assignment request, which posts into the Task Thread', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1', seededMessages: [{ body: 'Thread opener', occurredAt: '2026-09-13T04:00:00.000Z' }], seedTaskRef: 'task:1', seedThreadRef: 'thread:1' })
    b.seedTasks([taskRow('w1', 'task:1', { status: 'todo' })])
    fireEvent.click(await b.view.findByRole('button', { name: '任务' }))
    const card = await b.view.findByRole('button', { name: /Ship the rollout/ })
    fireEvent.dragStart(card)
    const lane = await b.view.findByRole('region', { name: '进行中 0' })
    fireEvent.dragOver(lane, { dataTransfer: { dropEffect: 'move' } })
    fireEvent.drop(lane, { dataTransfer: { dropEffect: 'move' } })
    // The dialog opens; the claim stays the Member's own commitment, so the
    // request names them in the Task's Thread instead of moving the lane.
    const dialog = await b.view.findByRole('dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: '选择成员' }))
    fireEvent.click(await within(document.body).findByRole('menuitem', { name: 'builder' }))
    fireEvent.click(within(dialog).getByRole('button', { name: '发送指派请求' }))
    await waitFor(() => expect(b.readThread).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceId: 'w1', threadRef: 'thread:1' })))
    await waitFor(() => expect(b.reply).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceId: 'w1', taskRef: 'task:1', body: expect.stringContaining('@builder') })))
    expect(await b.view.findByText('已向 builder 发出认领请求')).toBeTruthy()
    await b.runtime.dispose()
  })
})
