// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import type { AgentTeamClientMemberStatus, AgentTeamDecisionModelProfileId, AgentTeamDecisionModelProfilesView, AgentTeamMemberPromptView, AgentTeamMemberResult, AgentTeamUpdateMemberRequest } from '@grantyuan/dsh-crew/types'
import { AgentEditorDialog } from '../src/client/TeamMemberEditor.tsx'
import { zh } from '../src/client/locales.ts'
import type { TeamModelCatalog } from '../src/client/slots.ts'

const t = ((key: keyof typeof zh, params?: Record<string, string | number>) => {
  let value: string = zh[key]
  for (const [name, replacement] of Object.entries(params ?? {})) value = value.replace(`{${name}}`, String(replacement))
  return value
}) as Parameters<typeof AgentEditorDialog>[0]['t']

const CATALOG: TeamModelCatalog = {
  groups: [{ id: 'deepseek-official', name: 'DeepSeek', models: [{ id: 'deepseek-chat', name: 'DeepSeek Chat' }] }],
  failures: [],
}
const catalogOk = (): Promise<RemoteResult<TeamModelCatalog>> => Promise.resolve({ ok: true, value: CATALOG } as RemoteResult<TeamModelCatalog>)

const profileId = (value: string): AgentTeamDecisionModelProfileId => `decision-model:${value}` as AgentTeamDecisionModelProfileId

const PROFILES: AgentTeamDecisionModelProfilesView = {
  profiles: [
    { id: profileId('quick'), name: 'Quick decision', models: [{ provider: 'deepseek-official', model: 'deepseek-chat' }, { provider: 'qwen-official', model: 'qwen3.8-flash' }] },
    { id: profileId('deep'), name: 'Deep judgment', models: [{ provider: 'deepseek-official', model: 'deepseek-reasoner' }] },
  ],
}

function statusWith(overrides: Record<string, unknown>): AgentTeamClientMemberStatus {
  return {
    member: {
      memberId: 'member:builder', workspaceId: 'w1', handle: 'builder', description: 'builder description',
      presetId: 'team-member', state: 'enabled', sessionId: 'session:builder',
      ...overrides,
    },
    workspaceIds: ['w1'],
    availability: 'active',
    presence: 'available',
  } as unknown as AgentTeamClientMemberStatus
}

const loadPromptView = vi.fn(async (): Promise<RemoteResult<AgentTeamMemberPromptView>> => {
  throw new Error('not used')
})

function renderEditor(status: AgentTeamClientMemberStatus, view: AgentTeamDecisionModelProfilesView = PROFILES) {
  const loadDecisionModelProfiles = vi.fn(async (): Promise<RemoteResult<AgentTeamDecisionModelProfilesView>> => ({ ok: true, value: view }))
  const updateMemberMock = vi.fn(async (_request: AgentTeamUpdateMemberRequest) => ({ ok: true as const, value: { receipt: {}, status } }))
  const result = render(
    <AgentEditorDialog
      status={status}
      updateMember={updateMemberMock as unknown as (request: AgentTeamUpdateMemberRequest) => Promise<RemoteResult<AgentTeamMemberResult>>}
      loadPromptView={loadPromptView}
      curateMemberPrompt={loadPromptView as never}
      loadModels={catalogOk}
      loadDecisionModelProfiles={loadDecisionModelProfiles}
      onCommitted={vi.fn()}
      onClose={vi.fn()}
      t={t}
    />,
  )
  return { ...result, updateMember: updateMemberMock, loadDecisionModelProfiles }
}

afterEach(cleanup)

describe('agent editor decision-model configuration picker', () => {
  it('offers the saved configurations plus the none choice and commits the picked id', async () => {
    const b = renderEditor(statusWith({}))
    // The field reads the deployment-wide configurations, not a raw route.
    await waitFor(() => { expect(b.loadDecisionModelProfiles).toHaveBeenCalledTimes(1) })
    const trigger = screen.getByRole('button', { name: zh.agentDecisionModel })
    expect(trigger.textContent).toContain(zh.agentDecisionModelNone)
    fireEvent.click(trigger)
    expect(await within(document.body).findByRole('menuitem', { name: 'Quick decision' })).toBeTruthy()
    expect(within(document.body).getByRole('menuitem', { name: 'Deep judgment' })).toBeTruthy()
    // Pick a configuration: the trigger names it and the hint shows its ordered routes.
    fireEvent.click(await within(document.body).findByRole('menuitem', { name: 'Quick decision' }))
    expect(trigger.textContent).toContain('Quick decision')
    expect(screen.getByText(zh.agentDecisionModelRoutes.replace('{routes}', 'deepseek-official/deepseek-chat → qwen-official/qwen3.8-flash'))).toBeTruthy()
    // Save stays blocked until something else changes; the dirty flag comes
    // from the selection itself, so save now commits the picked id.
    const save = screen.getByRole('button', { name: '保存' }) as HTMLButtonElement
    expect(save.disabled).toBe(false)
    fireEvent.click(save)
    await waitFor(() => {
      expect(b.updateMember).toHaveBeenCalledWith(expect.objectContaining({
        memberId: 'member:builder', handle: 'builder', description: 'builder description',
        decisionModel: profileId('quick'),
      }))
    })
  })

  it('commits the cleared selection when the Member names no configuration', async () => {
    const b = renderEditor(statusWith({ decisionModel: profileId('deep') }))
    await waitFor(() => { expect(b.loadDecisionModelProfiles).toHaveBeenCalledTimes(1) })
    const trigger = screen.getByRole('button', { name: zh.agentDecisionModel })
    expect(trigger.textContent).toContain('Deep judgment')
    expect(screen.getByText(zh.agentDecisionModelRoutes.replace('{routes}', 'deepseek-official/deepseek-reasoner'))).toBeTruthy()
    fireEvent.click(trigger)
    fireEvent.click(await within(document.body).findByRole('menuitem', { name: zh.agentDecisionModelNone }))
    const save = screen.getByRole('button', { name: '保存' }) as HTMLButtonElement
    expect(save.disabled).toBe(false)
    fireEvent.click(save)
    await waitFor(() => {
      const request = (b.updateMember.mock.calls[0] as unknown[])[0] as AgentTeamUpdateMemberRequest
      expect(request.decisionModel).toBeUndefined()
      // The echo-complete edit still carries the other stored facts it owns.
      expect(request.handle).toBe('builder')
    })
  })

  it('degrades a dangling selection honestly instead of failing the dialog', async () => {
    const b = renderEditor(statusWith({ decisionModel: profileId('gone') }))
    await waitFor(() => { expect(b.loadDecisionModelProfiles).toHaveBeenCalledTimes(1) })
    const trigger = screen.getByRole('button', { name: zh.agentDecisionModel })
    expect(trigger.textContent).toContain(zh.agentDecisionModelMissing)
    expect(screen.getByText(zh.agentDecisionModelMissingHint)).toBeTruthy()
    // The dialog still opens and the pickers stay usable.
    expect(screen.getByRole('dialog')).toBeTruthy()
  })

  it('explains the none choice while no configurations exist yet', async () => {
    const b = renderEditor(statusWith({}), { profiles: [] })
    await waitFor(() => { expect(b.loadDecisionModelProfiles).toHaveBeenCalledTimes(1) })
    const trigger = screen.getByRole('button', { name: zh.agentDecisionModel })
    expect(trigger.textContent).toContain(zh.agentDecisionModelNone)
    expect(screen.getByText(zh.agentDecisionModelEmptyHint)).toBeTruthy()
    expect(screen.getByRole('dialog')).toBeTruthy()
  })

  it('surfaces a failed configuration read with a retry that reloads the list', async () => {
    let calls = 0
    const loadDecisionModelProfiles = vi.fn(async (): Promise<RemoteResult<AgentTeamDecisionModelProfilesView>> => {
      calls += 1
      return calls === 1
        ? { ok: false, error: { message: 'host offline' } } as RemoteResult<AgentTeamDecisionModelProfilesView>
        : { ok: true, value: PROFILES }
    })
    render(
      <AgentEditorDialog
        status={statusWith({})}
        updateMember={vi.fn()}
        loadPromptView={loadPromptView}
        curateMemberPrompt={loadPromptView as never}
        loadModels={catalogOk}
        loadDecisionModelProfiles={loadDecisionModelProfiles}
        onCommitted={vi.fn()}
        onClose={vi.fn()}
        t={t}
      />,
    )
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('host offline')
    fireEvent.click(screen.getByRole('button', { name: zh.retry }))
    await waitFor(() => { expect(loadDecisionModelProfiles).toHaveBeenCalledTimes(2) })
    await waitFor(() => { expect(screen.getByRole('button', { name: zh.agentDecisionModel }).textContent).toContain(zh.agentDecisionModelNone) })
  })
})