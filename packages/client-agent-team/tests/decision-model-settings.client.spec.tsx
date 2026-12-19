// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import type { AgentTeamDecisionModelProfileId, AgentTeamDecisionModelProfilesView } from '@grantyuan/dsh-crew/types'
import { DecisionModelSettingsSection } from '../src/client/DecisionModelSettings.tsx'
import { zh } from '../src/client/locales.ts'
import type { TeamModelCatalog } from '../src/client/slots.ts'

const t = ((key: keyof typeof zh, params?: Record<string, string | number>) => {
  let value: string = zh[key]
  for (const [name, replacement] of Object.entries(params ?? {})) value = value.replace(`{${name}}`, String(replacement))
  return value
}) as Parameters<typeof DecisionModelSettingsSection>[0]['t']

/** One provider group so the configuration's model rows have something to render. */
const CATALOG: TeamModelCatalog = {
  groups: [{ id: 'deepseek-official', name: 'DeepSeek', models: [{ id: 'deepseek-chat', name: 'DeepSeek Chat' }, { id: 'deepseek-reasoner', name: 'DeepSeek Reasoner' }] }],
  failures: [],
}
const loadModels = vi.fn(async (): Promise<RemoteResult<TeamModelCatalog>> => ({ ok: true as const, value: CATALOG }))

const profileId = (value: string): AgentTeamDecisionModelProfileId => `decision-model:${value}` as AgentTeamDecisionModelProfileId

/**
 * Render the page over a mutable view: `saveProfiles` mirrors the Host's
 * whole-list commit — it mints ids for id-less entries and answers the
 * post-reconcile view, so the test can assert both the request and the
 * refreshed rows.
 */
function renderPage(initial: AgentTeamDecisionModelProfilesView, options?: { readonly failFirstLoad?: boolean }) {
  let current = initial
  let firstLoad = true
  const loadProfiles = vi.fn(async (): Promise<AgentTeamDecisionModelProfilesView> => {
    if (options?.failFirstLoad === true && firstLoad) {
      firstLoad = false
      throw new Error('host offline')
    }
    return current
  })
  const saveProfiles = vi.fn(async (draft: {
    profiles: readonly { id?: AgentTeamDecisionModelProfileId; name: string; models: AgentTeamDecisionModelProfilesView['profiles'][number]['models'] }[]
    defaultProfileId?: AgentTeamDecisionModelProfileId | null
  }): Promise<AgentTeamDecisionModelProfilesView> => {
    const profiles = draft.profiles.map((input, index) => ({
      id: input.id ?? profileId(`minted-${index}`),
      name: input.name,
      models: input.models,
    }))
    current = { profiles, ...(draft.defaultProfileId == null ? {} : { defaultProfileId: draft.defaultProfileId }) }
    return current
  })
  const view = render(
    <DecisionModelSettingsSection
      {...({
        close: () => {},
        t,
        loadProfiles,
        saveProfiles,
        loadModels,
      } as unknown as Parameters<typeof DecisionModelSettingsSection>[0])}
    />,
  )
  /** One configuration row by its id — the rows carry their identity as data. */
  const rowOf = (id: AgentTeamDecisionModelProfileId): HTMLElement => {
    const row = view.container.querySelector(`[data-decision-profile="${id}"]`)
    if (row === null) throw new Error(`row ${id} is not rendered`)
    return row as HTMLElement
  }
  return { ...view, loadProfiles, saveProfiles, rowOf, viewOf: () => current }
}

afterEach(cleanup)

describe('Decision-models settings page', () => {
  it('offers the empty state and adds the first configuration through the whole-list commit', async () => {
    const b = renderPage({ profiles: [] })
    await b.findByText(zh.decisionModelsEmptyTitle)
    expect(b.getByText(zh.decisionModelsIntro)).toBeTruthy()
    fireEvent.click(b.getByRole('button', { name: zh.decisionModelsAdd }))
    const dialog = await b.findByRole('dialog', { name: zh.decisionProfileCreateTitle })
    // The name and the ordered route list are the two configuration facts.
    fireEvent.change(within(dialog).getByLabelText(zh.decisionProfileName), { target: { value: '  快速决策  ' } })
    // Save stays blocked until at least one model stands.
    expect((within(dialog).getByRole('button', { name: zh.decisionProfileSave }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(within(dialog).getByRole('button', { name: zh.decisionProfileAddModel }))
    fireEvent.click(await within(document.body).findByRole('menuitem', { name: 'DeepSeek Chat' }))
    // The picked route renders as the first ordered row; its move-up stays
    // disabled at the head of the chain.
    expect((within(dialog).getByRole('button', { name: zh.decisionProfileMoveUp.replace('{index}', '1') }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(within(dialog).getByRole('button', { name: zh.decisionProfileSave }))
    await waitFor(() => {
      expect(b.saveProfiles).toHaveBeenCalledWith({
        profiles: [{ name: '快速决策', models: [{ provider: 'deepseek-official', model: 'deepseek-chat' }] }],
        defaultProfileId: null,
      })
    })
    // The dialog closes on the post-reconcile view: the saved row renders its
    // name and the ordered route chain.
    await b.findByText('快速决策')
    expect(b.getByText('deepseek-official/deepseek-chat')).toBeTruthy()
    expect(b.queryByRole('dialog', { name: zh.decisionProfileCreateTitle })).toBeNull()
  })

  it('edits a kept configuration without losing its identity and switches the default', async () => {
    const kept = profileId('kept')
    const b = renderPage({
      profiles: [
        { id: kept, name: 'Quick decision', models: [{ provider: 'deepseek-official', model: 'deepseek-chat' }] },
        { id: profileId('deep'), name: 'Deep judgment', models: [{ provider: 'deepseek-official', model: 'deepseek-reasoner' }] },
      ],
    })
    await b.findByText('Quick decision')
    expect(b.getByText('deepseek-official/deepseek-reasoner')).toBeTruthy()
    // Edit the kept configuration: the dialog seeds from the stored row and
    // the commit carries its id, so Member references survive the edit.
    fireEvent.click(within(b.rowOf(kept)).getByRole('button', { name: zh.decisionProfileEdit }))
    const dialog = await b.findByRole('dialog', { name: zh.decisionProfileEditTitle })
    expect((within(dialog).getByLabelText(zh.decisionProfileName) as HTMLInputElement).value).toBe('Quick decision')
    fireEvent.change(within(dialog).getByLabelText(zh.decisionProfileName), { target: { value: 'Quick decision v2' } })
    fireEvent.click(within(dialog).getByRole('button', { name: zh.decisionProfileAddModel }))
    fireEvent.click(await within(document.body).findByRole('menuitem', { name: 'DeepSeek Reasoner' }))
    fireEvent.click(within(dialog).getByRole('button', { name: zh.decisionProfileSave }))
    await waitFor(() => {
      expect(b.saveProfiles).toHaveBeenCalledWith({
        profiles: [
          { id: kept, name: 'Quick decision v2', models: [{ provider: 'deepseek-official', model: 'deepseek-chat' }, { provider: 'deepseek-official', model: 'deepseek-reasoner' }] },
          { id: profileId('deep'), name: 'Deep judgment', models: [{ provider: 'deepseek-official', model: 'deepseek-reasoner' }] },
        ],
        defaultProfileId: null,
      })
    })
    await b.findByText('Quick decision v2')
    // Switch the default to the second configuration: one whole-list commit
    // that keeps every row and names the new default.
    fireEvent.click(within(b.rowOf(profileId('deep'))).getByRole('button', { name: zh.decisionProfileSetDefault }))
    await waitFor(() => {
      expect(b.saveProfiles).toHaveBeenLastCalledWith({
        profiles: [
          { id: kept, name: 'Quick decision v2', models: [{ provider: 'deepseek-official', model: 'deepseek-chat' }, { provider: 'deepseek-official', model: 'deepseek-reasoner' }] },
          { id: profileId('deep'), name: 'Deep judgment', models: [{ provider: 'deepseek-official', model: 'deepseek-reasoner' }] },
        ],
        defaultProfileId: profileId('deep'),
      })
    })
    await waitFor(() => { expect(b.getByText(zh.decisionProfileDefaultBadge)).toBeTruthy() })
    // The default row's own "set default" stays disabled; the other's enables.
    expect((within(b.rowOf(profileId('deep'))).getByRole('button', { name: zh.decisionProfileSetDefault }) as HTMLButtonElement).disabled).toBe(true)
    expect((within(b.rowOf(kept)).getByRole('button', { name: zh.decisionProfileSetDefault }) as HTMLButtonElement).disabled).toBe(false)
  })

  it('deletes a configuration behind a confirm and clears the default with it', async () => {
    const kept = profileId('kept')
    const b = renderPage({
      profiles: [
        { id: kept, name: 'Quick decision', models: [{ provider: 'deepseek-official', model: 'deepseek-chat' }], },
        { id: profileId('deep'), name: 'Deep judgment', models: [{ provider: 'deepseek-official', model: 'deepseek-reasoner' }] },
      ],
      defaultProfileId: kept,
    })
    await b.findByText('Quick decision')
    expect(b.getByText(zh.decisionProfileDefaultBadge)).toBeTruthy()
    // Delete the defaulted configuration: the confirm names it, and the
    // commit drops the row and clears the default that named it.
    fireEvent.click(within(b.rowOf(kept)).getByRole('button', { name: zh.decisionProfileDelete }))
    const dialog = await b.findByRole('dialog', { name: zh.decisionProfileDeleteTitle.replace('{name}', 'Quick decision') })
    expect(dialog.textContent).toContain('Quick decision')
    fireEvent.click(within(dialog).getByRole('button', { name: zh.decisionProfileDeleteConfirm }))
    await waitFor(() => {
      expect(b.saveProfiles).toHaveBeenCalledWith({
        profiles: [
          { id: profileId('deep'), name: 'Deep judgment', models: [{ provider: 'deepseek-official', model: 'deepseek-reasoner' }] },
        ],
        defaultProfileId: null,
      })
    })
    await waitFor(() => { expect(b.queryByText('Quick decision')).toBeNull() })
    expect(b.queryByText(zh.decisionProfileDefaultBadge)).toBeNull()
  })

  it('reports a failed first read and retries into the loaded page', async () => {
    const b = renderPage({ profiles: [] }, { failFirstLoad: true })
    const alert = await b.findByRole('alert')
    expect(alert.textContent).toContain('host offline')
    expect(b.getByRole('button', { name: zh.retry })).toBeTruthy()
    fireEvent.click(b.getByRole('button', { name: zh.retry }))
    await b.findByText(zh.decisionModelsEmptyTitle)
    expect(b.loadProfiles).toHaveBeenCalledTimes(2)
  })
})