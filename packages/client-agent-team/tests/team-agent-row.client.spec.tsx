// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, within } from '@testing-library/react'
import { usePinnedBrowserLanguages } from '@deepseek-ai/dsh-client-test-runtime'
import { runtimeWithTeam } from './harness.tsx'

usePinnedBrowserLanguages('zh-CN')
afterEach(cleanup)
beforeEach(() => { localStorage.clear() })

/** Open the sidebar Agent row menu for builder. */
async function openRowMenu(b: Awaited<ReturnType<typeof runtimeWithTeam>>): Promise<void> {
  await b.view.findByText('builder')
  fireEvent.click(b.view.getByRole('button', { name: 'builder 的操作' }))
}

describe('Agent row menu', () => {
  it('offers the lifecycle actions without the task-queue and pending-interrupts entries', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
    await openRowMenu(b)
    for (const label of ['编辑 Agent', '停止', '立即停止', '重置', '压缩', '历史会话', '消息', '归档']) {
      expect(await within(document.body).findByRole('menuitem', { name: label })).toBeTruthy()
    }
    expect(within(document.body).queryByRole('menuitem', { name: '任务队列' })).toBeNull()
    expect(within(document.body).queryByRole('menuitem', { name: '已暂停任务' })).toBeNull()
    await b.runtime.dispose()
  })

  it('no longer renders the working-queue strip on the row', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
    await b.view.findByText('builder')
    expect(b.view.queryByRole('button', { name: '查看 builder 的任务队列' })).toBeNull()
    await b.runtime.dispose()
  })

  it('keeps reset available for a stopped Member and offers continue to resume it', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
    await openRowMenu(b)
    fireEvent.click(await within(document.body).findByRole('menuitem', { name: '停止' }))
    // The stop moves the row to the stopped variant: continue plus reset.
    await openRowMenu(b)
    expect(await within(document.body).findByRole('menuitem', { name: '继续' })).toBeTruthy()
    expect(await within(document.body).findByRole('menuitem', { name: '重置' })).toBeTruthy()
    expect(within(document.body).queryByRole('menuitem', { name: '任务队列' })).toBeNull()
    await b.runtime.dispose()
  })
})