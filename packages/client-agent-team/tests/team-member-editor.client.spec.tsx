// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import type { AgentTeamCurateMemberPromptRequest, AgentTeamCurateMemberPromptResult, AgentTeamMemberId, AgentTeamMemberPromptView, AgentTeamMemberResult, AgentTeamUpdateMemberRequest } from '@grantyuan/dsh-crew/types'
import { ContextPickerField, MemberPromptDialog, ModelPickerField, parseCompactionRatio, parseContextWindow } from '../src/client/TeamMemberEditor.tsx'
import { zh } from '../src/client/locales.ts'
import type { TeamModelCatalog } from '../src/client/slots.ts'

afterEach(cleanup)

const t = ((key: keyof typeof zh, params?: Record<string, string | number>) => {
  let value: string = zh[key]
  for (const [name, replacement] of Object.entries(params ?? {})) value = value.replace(`{${name}}`, String(replacement))
  return value
}) as Parameters<typeof ModelPickerField>[0]['t']

const CATALOG: TeamModelCatalog = {
  groups: [{ id: 'deepseek-official', name: 'DeepSeek', models: [{ id: 'deepseek-chat', name: 'DeepSeek Chat' }] }],
  failures: [],
}

const catalogOk = (): RemoteResult<TeamModelCatalog> => ({ ok: true, value: CATALOG }) as RemoteResult<TeamModelCatalog>
const catalogRefused = (message: string): RemoteResult<TeamModelCatalog> =>
  ({ ok: false, error: { message } }) as RemoteResult<TeamModelCatalog>

function renderPicker(loadModels: () => Promise<RemoteResult<TeamModelCatalog>>) {
  return render(
    <ModelPickerField model={undefined} onModelChange={() => {}} loadModels={loadModels} disabled={false} t={t} />,
  )
}

describe('ModelPickerField catalog load', () => {
  it('renders the trigger once the shared catalog resolves', async () => {
    const loadModels = vi.fn(async () => catalogOk())
    renderPicker(loadModels)
    expect(screen.getByText('正在加载模型目录…')).toBeTruthy()
    expect(await screen.findByRole('button', { name: '模型' })).toBeTruthy()
    expect(screen.queryByText('正在加载模型目录…')).toBeNull()
    expect(loadModels).toHaveBeenCalledTimes(1)
  })

  it('turns a synchronously refused read into a retryable error instead of endless loading', async () => {
    const loadModels = vi.fn((): Promise<RemoteResult<TeamModelCatalog>> => {
      throw new Error('remote.session is unavailable')
    })
    renderPicker(loadModels)
    expect(await screen.findByRole('alert')).toBeTruthy()
    expect(screen.getByRole('alert').textContent).toContain('remote.session is unavailable')
    expect(screen.queryByText('正在加载模型目录…')).toBeNull()
    expect(screen.queryByRole('button', { name: '模型' })).toBeNull()
  })

  it('retries a rejected read and renders the trigger once the retry resolves', async () => {
    const loadModels = vi.fn(async () => catalogOk())
    loadModels.mockRejectedValueOnce(new Error('transport died mid-call'))
    renderPicker(loadModels)
    expect(await screen.findByRole('alert')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '重试' }))
    expect(await screen.findByRole('button', { name: '模型' })).toBeTruthy()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(loadModels).toHaveBeenCalledTimes(2)
  })

  it('shares one in-flight read across concurrent mounts', async () => {
    let resolveLoad!: (result: RemoteResult<TeamModelCatalog>) => void
    const loadModels = vi.fn(() => new Promise<RemoteResult<TeamModelCatalog>>((resolve) => { resolveLoad = resolve }))
    renderPicker(loadModels)
    renderPicker(loadModels)
    await waitFor(() => { expect(loadModels).toHaveBeenCalledTimes(1) })
    resolveLoad(catalogOk())
    // React 19 flushes each mount's root in its own scheduler pass, so the
    // second trigger can land a tick after the first: poll for the settled
    // pair instead of resolving on the first one.
    await waitFor(() => { expect(screen.getAllByRole('button', { name: '模型' })).toHaveLength(2) })
    expect(loadModels).toHaveBeenCalledTimes(1)
  })

  it('opens with cached rows while revalidating in the background', async () => {
    const loadModels = vi.fn(async () => catalogOk())
    const first = renderPicker(loadModels)
    expect(await screen.findByRole('button', { name: '模型' })).toBeTruthy()
    first.unmount()
    let resolveSecond!: (result: RemoteResult<TeamModelCatalog>) => void
    loadModels.mockImplementationOnce(() => new Promise<RemoteResult<TeamModelCatalog>>((resolve) => { resolveSecond = resolve }))
    renderPicker(loadModels)
    // The revalidation is still pending, yet the warmed rows render at once.
    expect(screen.getByRole('button', { name: '模型' })).toBeTruthy()
    expect(screen.queryByText('正在加载模型目录…')).toBeNull()
    resolveSecond(catalogOk())
    await waitFor(() => { expect(loadModels).toHaveBeenCalledTimes(2) })
    expect(screen.getByRole('button', { name: '模型' })).toBeTruthy()
  })

  it('keeps the answered refusal visible with a retry entry', async () => {
    const loadModels = vi.fn(async () => catalogRefused('catalog unavailable'))
    renderPicker(loadModels)
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('catalog unavailable')
    expect(screen.getByRole('button', { name: '重试' })).toBeTruthy()
  })
})

describe('ContextPickerField', () => {
  it('renders the stored intent and commits the picked policy through the menu', async () => {
    const onPolicyChange = vi.fn()
    const onWindowTextChange = vi.fn()
    const onHintTextChange = vi.fn()
    const onForceTextChange = vi.fn()
    render(
      <ContextPickerField
        policy="fresh"
        onPolicyChange={onPolicyChange}
        windowText="96000"
        onWindowTextChange={onWindowTextChange}
        invalid={false}
        hintText="0.7"
        onHintTextChange={onHintTextChange}
        hintInvalid={false}
        forceText="0.9"
        onForceTextChange={onForceTextChange}
        forceInvalid={false}
        disabled={false}
        t={t}
      />,
    )
    expect(screen.getByRole('button', { name: '任务启动上下文' }).textContent).toBe('每个任务全新上下文')
    expect((screen.getByLabelText('上下文窗口覆盖') as HTMLInputElement).value).toBe('96000')
    expect((screen.getByLabelText('压缩提示比例') as HTMLInputElement).value).toBe('0.7')
    expect((screen.getByLabelText('强制压缩比例（回退）') as HTMLInputElement).value).toBe('0.9')
    expect(screen.queryByRole('alert')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '任务启动上下文' }))
    fireEvent.click(await within(document.body).findByRole('menuitem', { name: '延续当前上下文' }))
    expect(onPolicyChange).toHaveBeenCalledWith('continue')
    fireEvent.change(screen.getByLabelText('上下文窗口覆盖'), { target: { value: '128000' } })
    expect(onWindowTextChange).toHaveBeenCalledWith('128000')
    fireEvent.change(screen.getByLabelText('压缩提示比例'), { target: { value: '0.6' } })
    expect(onHintTextChange).toHaveBeenCalledWith('0.6')
    fireEvent.change(screen.getByLabelText('强制压缩比例（回退）'), { target: { value: '0.95' } })
    expect(onForceTextChange).toHaveBeenCalledWith('0.95')
  })

  it('states the invalid window in place of the hint and marks the field', () => {
    render(
      <ContextPickerField
        policy="continue"
        onPolicyChange={() => {}}
        windowText="100"
        onWindowTextChange={() => {}}
        invalid
        hintText=""
        onHintTextChange={() => {}}
        hintInvalid={false}
        forceText=""
        onForceTextChange={() => {}}
        forceInvalid={false}
        disabled={false}
        t={t}
      />,
    )
    expect(screen.getByRole('alert').textContent).toBe('上下文窗口必须是不小于 8192 的整数。')
    expect(screen.queryByText('以 token 计；只会收窄模型路由窗口，不会放大（最低 8192）。')).toBeNull()
    expect(screen.getByLabelText('上下文窗口覆盖').getAttribute('aria-invalid')).toBe('true')
  })
})

describe('parseContextWindow', () => {
  it('maps the empty text to follow-the-route and gates everything below the floor', () => {
    expect(parseContextWindow('')).toBeUndefined()
    expect(parseContextWindow('  ')).toBeUndefined()
    expect(parseContextWindow('8192')).toBe(8192)
    expect(parseContextWindow('96000')).toBe(96000)
    expect(parseContextWindow('8191')).toBeNaN()
    expect(parseContextWindow('8192.5')).toBeNaN()
    expect(parseContextWindow('-1')).toBeNaN()
    expect(parseContextWindow('abc')).toBeNaN()
    expect(parseContextWindow('9'.repeat(400))).toBeNaN()
  })
})

describe('parseCompactionRatio', () => {
  it('maps the empty text to the deployment default and gates ratios outside (0, 1]', () => {
    expect(parseCompactionRatio('')).toBeUndefined()
    expect(parseCompactionRatio('  ')).toBeUndefined()
    expect(parseCompactionRatio('0.8')).toBe(0.8)
    expect(parseCompactionRatio('.95')).toBe(0.95)
    expect(parseCompactionRatio('1')).toBe(1)
    expect(parseCompactionRatio('0')).toBeNaN()
    expect(parseCompactionRatio('1.5')).toBeNaN()
    expect(parseCompactionRatio('-0.2')).toBeNaN()
    expect(parseCompactionRatio('abc')).toBeNaN()
  })
})

const promptMemberId = 'member:prompt-1' as AgentTeamMemberId

function promptView(overrides: Partial<AgentTeamMemberPromptView> = {}): AgentTeamMemberPromptView {
  return {
    memberId: promptMemberId,
    handle: 'builder',
    description: 'Builds changes',
    state: 'enabled',
    prompt: { customPrompt: 'Stored paragraph.' },
    ...overrides,
  }
}

const viewOk = (value: AgentTeamMemberPromptView): Promise<RemoteResult<AgentTeamMemberPromptView>> =>
  Promise.resolve({ ok: true, value } as RemoteResult<AgentTeamMemberPromptView>)
// A plain impl (not a shared vi.fn): each test wraps it in its own `vi.fn`, so
// call records never leak between tests.
const updateCommit = async (_request: AgentTeamUpdateMemberRequest): Promise<RemoteResult<AgentTeamMemberResult>> =>
  ({ ok: true, value: {} }) as unknown as RemoteResult<AgentTeamMemberResult>
// Default curation stub: a proposal that touches nothing, so existing edit-mode
// assertions stay about the save path. Curation tests override per test.
const curateNoop = async (): Promise<RemoteResult<AgentTeamCurateMemberPromptResult>> =>
  ({ ok: true, value: { proposal: {}, modelUsed: { provider: 'mock', model: 'mock' } } }) as unknown as RemoteResult<AgentTeamCurateMemberPromptResult>

describe('MemberPromptDialog stage mode', () => {
  it('stages a local paragraph with a live UTF-8 byte counter and refuses to apply an over-limit one', () => {
    const onApply = vi.fn()
    render(<MemberPromptDialog mode="stage" initialText="已有段落" onApply={onApply} onClose={() => {}} t={t} />)
    const box = screen.getByRole('textbox', { name: '自定义角色段落' }) as HTMLTextAreaElement
    expect(box.value).toBe('已有段落')
    // Four CJK characters measure 12 UTF-8 bytes, not 4 code units.
    expect(screen.getByText('12 / 8192 字节')).toBeTruthy()
    fireEvent.change(box, { target: { value: '段'.repeat(2731) } })
    expect(screen.getByRole('alert').textContent).toBe('超出 8192 字节上限（当前 8193 字节），请精简后再保存。')
    expect((screen.getByRole('button', { name: '应用' }) as HTMLButtonElement).disabled).toBe(true)
    expect(onApply).not.toHaveBeenCalled()
    fireEvent.change(box, { target: { value: '新段落' } })
    expect(screen.queryByRole('alert')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '应用' }))
    expect(onApply).toHaveBeenCalledWith('新段落')
  })
})

describe('MemberPromptDialog edit mode', () => {
  it('loads the stored paragraph, commits an echo-complete update, and reports the merged profile', async () => {
    const loadPromptView = vi.fn(() => viewOk(promptView({ prompt: { droppedSections: ['skills'], customPrompt: 'Stored paragraph.', autoPrune: true } })))
    const updateMember = vi.fn(updateCommit)
    const onCommitted = vi.fn()
    render(
      <MemberPromptDialog
        mode="edit"
        memberId={promptMemberId}
        loadPromptView={loadPromptView}
        curateMemberPrompt={vi.fn(curateNoop)}
        updateMember={updateMember}
        onCommitted={onCommitted}
        onClose={() => {}}
        t={t}
      />,
    )
    const box = await screen.findByRole('textbox', { name: '自定义角色段落' }) as HTMLTextAreaElement
    expect(box.value).toBe('Stored paragraph.')
    fireEvent.change(box, { target: { value: 'New paragraph.' } })
    fireEvent.click(screen.getByRole('button', { name: '保存' }))
    await waitFor(() => expect(updateMember).toHaveBeenCalledTimes(1))
    const request = updateMember.mock.calls[0]![0] as AgentTeamUpdateMemberRequest
    // Merge, never replace: the other profile subfields survive a paragraph
    // edit, and absent-clears makes the stored echo inputs ride the commit.
    expect(request.prompt).toEqual({ droppedSections: ['skills'], customPrompt: 'New paragraph.', autoPrune: true })
    expect(request.handle).toBe('builder')
    expect(request.description).toBe('Builds changes')
    expect(onCommitted).toHaveBeenCalledWith({ droppedSections: ['skills'], customPrompt: 'New paragraph.', autoPrune: true })
  })

  it('merges drops committed while the dialog stood open instead of restoring them', async () => {
    // A full-auto sweep commits droppedSections while the dialog stands open:
    // the open read is stale, so the save re-reads the stored drops first and
    // merges them in — the stale echo never resurrects what the Host removed.
    const staleView = promptView({ prompt: { customPrompt: 'Stored paragraph.', autoPrune: true } })
    const sweptView = promptView({ prompt: { droppedSections: ['tool:bash'], customPrompt: 'Stored paragraph.', autoPrune: true } })
    const loadPromptView = vi.fn()
      .mockImplementationOnce(() => viewOk(staleView))
      .mockImplementation(() => viewOk(sweptView))
    const updateMember = vi.fn(updateCommit)
    const onCommitted = vi.fn()
    render(
      <MemberPromptDialog
        mode="edit"
        memberId={promptMemberId}
        loadPromptView={loadPromptView}
        curateMemberPrompt={vi.fn(curateNoop)}
        updateMember={updateMember}
        onCommitted={onCommitted}
        onClose={() => {}}
        t={t}
      />,
    )
    const box = await screen.findByRole('textbox', { name: '自定义角色段落' }) as HTMLTextAreaElement
    fireEvent.change(box, { target: { value: 'New paragraph.' } })
    fireEvent.click(screen.getByRole('button', { name: '保存' }))
    await waitFor(() => expect(updateMember).toHaveBeenCalledTimes(1))
    expect(loadPromptView).toHaveBeenCalledTimes(2)
    const request = updateMember.mock.calls[0]![0] as AgentTeamUpdateMemberRequest
    // The Host's sweep drop rides the echo even though the stale dialog never
    // saw it; the Human's paragraph edit survives alongside it.
    expect(request.prompt).toEqual({ droppedSections: ['tool:bash'], customPrompt: 'New paragraph.', autoPrune: true })
    expect(onCommitted).toHaveBeenCalledWith({ droppedSections: ['tool:bash'], customPrompt: 'New paragraph.', autoPrune: true })
  })

  it('restores a re-checked drop instead of replaying it from the pre-save re-read', async () => {
    // The dialog opened while the drop was already stored: the Human's
    // explicit re-check is a diff against that open-time read, so the fresh
    // re-read must not replay the stored drop over it. Only names the
    // untouched echo proposes neither way — a Host sweep landing after the
    // open — merge in; that direction is pinned by the sweep test above.
    const droppedView = viewOk(promptView({
      sections: [{ name: 'harness:identity', dropped: true, isProtected: false, stale: false, proseOnly: true }],
      prompt: { customPrompt: 'Stored paragraph.', droppedSections: ['harness:identity'] },
    }))
    const loadPromptView = vi.fn(() => Promise.resolve(droppedView))
    const updateMember = vi.fn(updateCommit)
    const onCommitted = vi.fn()
    render(
      <MemberPromptDialog
        mode="edit"
        memberId={promptMemberId}
        loadPromptView={loadPromptView}
        curateMemberPrompt={vi.fn(curateNoop)}
        updateMember={updateMember}
        onCommitted={onCommitted}
        onClose={() => {}}
        t={t}
      />,
    )
    const identity = await screen.findByRole('checkbox', { name: 'harness:identity' }) as HTMLInputElement
    expect(identity.checked).toBe(false)
    fireEvent.click(identity)
    fireEvent.click(screen.getByRole('button', { name: '保存' }))
    await waitFor(() => expect(updateMember).toHaveBeenCalledTimes(1))
    expect(loadPromptView).toHaveBeenCalledTimes(2)
    const request = updateMember.mock.calls[0]![0] as AgentTeamUpdateMemberRequest
    // The re-check clears the stored drop; the untouched paragraph echoes.
    expect(request.prompt).toEqual({ customPrompt: 'Stored paragraph.' })
    expect(onCommitted).toHaveBeenCalledWith({ customPrompt: 'Stored paragraph.' })
  })

  it('saves the local list unchanged when the pre-save re-read fails', async () => {
    const loadPromptView = vi.fn()
      .mockImplementationOnce(() => viewOk(promptView({ prompt: { customPrompt: 'Stored paragraph.' } })))
      .mockImplementation(() => Promise.resolve({ ok: false, error: { message: 'read refused' } }) as Promise<RemoteResult<AgentTeamMemberPromptView>>)
    const updateMember = vi.fn(updateCommit)
    render(
      <MemberPromptDialog
        mode="edit"
        memberId={promptMemberId}
        loadPromptView={loadPromptView}
        curateMemberPrompt={vi.fn(curateNoop)}
        updateMember={updateMember}
        onCommitted={() => {}}
        onClose={() => {}}
        t={t}
      />,
    )
    const box = await screen.findByRole('textbox', { name: '自定义角色段落' }) as HTMLTextAreaElement
    fireEvent.change(box, { target: { value: 'New paragraph.' } })
    fireEvent.click(screen.getByRole('button', { name: '保存' }))
    await waitFor(() => expect(updateMember).toHaveBeenCalledTimes(1))
    const request = updateMember.mock.calls[0]![0] as AgentTeamUpdateMemberRequest
    expect(request.prompt).toEqual({ customPrompt: 'New paragraph.' })
  })

  it('keeps the save disabled while the paragraph is untouched', async () => {
    const loadPromptView = vi.fn(() => viewOk(promptView({ prompt: { customPrompt: 'Stored paragraph.' } })))
    render(
      <MemberPromptDialog
        mode="edit"
        memberId={promptMemberId}
        loadPromptView={loadPromptView}
        curateMemberPrompt={vi.fn(curateNoop)}
        updateMember={vi.fn(updateCommit)}
        onCommitted={() => {}}
        onClose={() => {}}
        t={t}
      />,
    )
    await screen.findByRole('textbox', { name: '自定义角色段落' })
    expect((screen.getByRole('button', { name: '保存' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('keeps the save disabled while the paragraph exceeds the byte limit', async () => {
    const loadPromptView = vi.fn(() => viewOk(promptView()))
    const updateMember = vi.fn(updateCommit)
    render(
      <MemberPromptDialog
        mode="edit"
        memberId={promptMemberId}
        loadPromptView={loadPromptView}
        curateMemberPrompt={vi.fn(curateNoop)}
        updateMember={updateMember}
        onCommitted={() => {}}
        onClose={() => {}}
        t={t}
      />,
    )
    const box = await screen.findByRole('textbox', { name: '自定义角色段落' }) as HTMLTextAreaElement
    fireEvent.change(box, { target: { value: '段'.repeat(2731) } })
    expect(screen.getByRole('alert').textContent).toBe('超出 8192 字节上限（当前 8193 字节），请精简后再保存。')
    expect((screen.getByRole('button', { name: '保存' }) as HTMLButtonElement).disabled).toBe(true)
    expect(updateMember).not.toHaveBeenCalled()
  })

  it('renders a non-enabled Member read-only with the save disabled', async () => {
    const loadPromptView = vi.fn(() => viewOk(promptView({ state: 'suspended' })))
    const updateMember = vi.fn(updateCommit)
    render(
      <MemberPromptDialog
        mode="edit"
        memberId={promptMemberId}
        loadPromptView={loadPromptView}
        curateMemberPrompt={vi.fn(curateNoop)}
        updateMember={updateMember}
        onCommitted={() => {}}
        onClose={() => {}}
        t={t}
      />,
    )
    const box = await screen.findByRole('textbox', { name: '自定义角色段落' }) as HTMLTextAreaElement
    expect(box.hasAttribute('disabled')).toBe(true)
    expect(screen.getByText('该成员当前不是启用状态，段落以只读展示。')).toBeTruthy()
    expect((screen.getByRole('button', { name: '保存' }) as HTMLButtonElement).disabled).toBe(true)
    expect(updateMember).not.toHaveBeenCalled()
  })

  it('renders the read failure with a retry entry that reloads the view', async () => {
    const loadPromptView = vi.fn(() => Promise.resolve({ ok: false, error: { message: 'read refused' } }) as Promise<RemoteResult<AgentTeamMemberPromptView>>)
    render(
      <MemberPromptDialog
        mode="edit"
        memberId={promptMemberId}
        loadPromptView={loadPromptView}
        curateMemberPrompt={vi.fn(curateNoop)}
        updateMember={updateCommit}
        onCommitted={() => {}}
        onClose={() => {}}
        t={t}
      />,
    )
    expect(await screen.findByRole('alert')).toBeTruthy()
    expect(screen.getByRole('alert').textContent).toBe('段落读取失败：read refused')
    expect(screen.queryByRole('textbox', { name: '自定义角色段落' })).toBeNull()
    loadPromptView.mockImplementation(() => viewOk(promptView()))
    fireEvent.click(screen.getByRole('button', { name: '重试' }))
    expect(await screen.findByRole('textbox', { name: '自定义角色段落' })).toBeTruthy()
    expect(loadPromptView).toHaveBeenCalledTimes(2)
  })
})

const curateSections = [
  { name: 'usage:prose', dropped: false, isProtected: false, stale: false, proseOnly: true },
  { name: 'team:member-prompt', dropped: false, isProtected: true, stale: false, proseOnly: true },
  { name: 'usage:mapped', dropped: false, isProtected: false, stale: false, proseOnly: false, usage: 3 },
]

const curateResult = (proposal: Record<string, unknown>): Promise<RemoteResult<AgentTeamCurateMemberPromptResult>> =>
  Promise.resolve({ ok: true, value: { proposal, modelUsed: { provider: 'mock', model: 'mock' } } } as unknown as RemoteResult<AgentTeamCurateMemberPromptResult>)

describe('MemberPromptDialog curation backfill', () => {
  it('backfills the form from a finished proposal and merges the skills allow into the save', async () => {
    const loadPromptView = vi.fn(() => viewOk(promptView({
      sections: curateSections,
      capabilities: { tools: { allow: ['ordinary_tool'] } },
    })))
    const curateMemberPrompt = vi.fn((_request: AgentTeamCurateMemberPromptRequest, _signal?: AbortSignal) => curateResult({
      droppedSectionNames: ['usage:prose', 'team:member-prompt', 'ghost:section'],
      skillsAllow: ['member-memory-manager'],
      customPrompt: 'Curated paragraph.',
    }))
    const updateMember = vi.fn(updateCommit)
    render(
      <MemberPromptDialog
        mode="edit"
        memberId={promptMemberId}
        loadPromptView={loadPromptView}
        curateMemberPrompt={curateMemberPrompt}
        updateMember={updateMember}
        onCommitted={() => {}}
        onClose={() => {}}
        t={t}
      />,
    )
    const requirements = await screen.findByRole('textbox', { name: '策划要求' }) as HTMLTextAreaElement
    expect((screen.getByRole('button', { name: '使用 LLM 策划' }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.change(requirements, { target: { value: '精简段落' } })
    fireEvent.click(screen.getByRole('button', { name: '使用 LLM 策划' }))
    await waitFor(() => expect(curateMemberPrompt).toHaveBeenCalledTimes(1))
    expect(curateMemberPrompt.mock.calls[0]![0]).toEqual({ memberId: promptMemberId, requirements: '精简段落' })

    expect(await screen.findByText('建议启用的技能')).toBeTruthy()
    expect((screen.getByRole('textbox', { name: '自定义角色段落' }) as HTMLTextAreaElement).value).toBe('Curated paragraph.')
    // The row checkbox speaks "kept": the proposed drop unchecks the droppable
    // row, while protected and unrenderable names never leave it checked-kept
    // state — the protected row always renders checked.
    expect((screen.getByRole('checkbox', { name: 'usage:prose' }) as HTMLInputElement).checked).toBe(false)
    expect((screen.getByRole('checkbox', { name: 'team:member-prompt' }) as HTMLInputElement).checked).toBe(true)

    fireEvent.click(screen.getByRole('button', { name: '保存' }))
    await waitFor(() => expect(updateMember).toHaveBeenCalledTimes(1))
    const request = updateMember.mock.calls[0]![0] as AgentTeamUpdateMemberRequest
    // Merge, never overwrite: the stored tools.allow survives the curated
    // skills.allow riding the same capabilities echo.
    expect(request.capabilities).toEqual({ tools: { allow: ['ordinary_tool'] }, skills: { allow: ['member-memory-manager'] } })
    expect(request.prompt).toEqual({ customPrompt: 'Curated paragraph.', droppedSections: ['usage:prose'] })
  })

  it('adds proposed drops without un-dropping the Human\'s existing ones', async () => {
    const loadPromptView = vi.fn(() => viewOk(promptView({
      sections: curateSections,
      prompt: { customPrompt: 'Stored paragraph.', droppedSections: ['usage:mapped'] },
    })))
    const curateMemberPrompt = vi.fn(() => curateResult({ droppedSectionNames: ['usage:prose', 'team:member-prompt'] }))
    render(
      <MemberPromptDialog
        mode="edit"
        memberId={promptMemberId}
        loadPromptView={loadPromptView}
        curateMemberPrompt={curateMemberPrompt}
        updateMember={vi.fn(updateCommit)}
        onCommitted={() => {}}
        onClose={() => {}}
        t={t}
      />,
    )
    await screen.findByRole('textbox', { name: '自定义角色段落' })
    // The row checkbox speaks "kept": a stored drop renders unchecked.
    expect((screen.getByRole('checkbox', { name: 'usage:mapped' }) as HTMLInputElement).checked).toBe(false)
    fireEvent.change(screen.getByRole('textbox', { name: '策划要求' }), { target: { value: 'trim' } })
    fireEvent.click(screen.getByRole('button', { name: '使用 LLM 策划' }))
    await waitFor(() => expect((screen.getByRole('checkbox', { name: 'usage:prose' }) as HTMLInputElement).checked).toBe(false))
    expect((screen.getByRole('checkbox', { name: 'usage:mapped' }) as HTMLInputElement).checked).toBe(false)
    expect((screen.getByRole('checkbox', { name: 'team:member-prompt' }) as HTMLInputElement).checked).toBe(true)
  })

  it('renders a refused pass as a dialog error and allows an immediate retry', async () => {
    const loadPromptView = vi.fn(() => viewOk(promptView({ sections: curateSections })))
    const curateMemberPrompt = vi.fn()
      .mockImplementationOnce(async () => ({ ok: false, error: { message: 'no LLM service is available for curation' } }))
      .mockImplementation(() => curateResult({ customPrompt: 'Draft.' }))
    render(
      <MemberPromptDialog
        mode="edit"
        memberId={promptMemberId}
        loadPromptView={loadPromptView}
        curateMemberPrompt={curateMemberPrompt}
        updateMember={vi.fn(updateCommit)}
        onCommitted={() => {}}
        onClose={() => {}}
        t={t}
      />,
    )
    const requirements = await screen.findByRole('textbox', { name: '策划要求' }) as HTMLTextAreaElement
    fireEvent.change(requirements, { target: { value: 'trim' } })
    fireEvent.click(screen.getByRole('button', { name: '使用 LLM 策划' }))
    expect(await screen.findByRole('alert').then(alert => alert.textContent)).toBe('策划失败：no LLM service is available for curation')
    fireEvent.click(screen.getByRole('button', { name: '使用 LLM 策划' }))
    await waitFor(() => expect(curateMemberPrompt).toHaveBeenCalledTimes(2))
    expect((screen.getByRole('textbox', { name: '自定义角色段落' }) as HTMLTextAreaElement).value).toBe('Draft.')
  })

  it('stops an in-flight pass and ignores a late completion after the abort', async () => {
    const loadPromptView = vi.fn(() => viewOk(promptView({ sections: curateSections })))
    let resolveLater!: (value: RemoteResult<AgentTeamCurateMemberPromptResult>) => void
    const curateMemberPrompt = vi.fn(() => new Promise<RemoteResult<AgentTeamCurateMemberPromptResult>>(resolve => { resolveLater = resolve }))
    render(
      <MemberPromptDialog
        mode="edit"
        memberId={promptMemberId}
        loadPromptView={loadPromptView}
        curateMemberPrompt={curateMemberPrompt}
        updateMember={vi.fn(updateCommit)}
        onCommitted={() => {}}
        onClose={() => {}}
        t={t}
      />,
    )
    const requirements = await screen.findByRole('textbox', { name: '策划要求' }) as HTMLTextAreaElement
    fireEvent.change(requirements, { target: { value: 'trim' } })
    fireEvent.click(screen.getByRole('button', { name: '使用 LLM 策划' }))
    fireEvent.click(await screen.findByRole('button', { name: '停止' }))
    expect(screen.queryByRole('button', { name: '停止' })).toBeNull()
    expect(requirements.disabled).toBe(false)
    resolveLater({ ok: true, value: { proposal: { customPrompt: 'Late.' }, modelUsed: { provider: 'mock', model: 'mock' } } } as unknown as RemoteResult<AgentTeamCurateMemberPromptResult>)
    await waitFor(() => expect(curateMemberPrompt).toHaveBeenCalledTimes(1))
    expect((screen.getByRole('textbox', { name: '自定义角色段落' }) as HTMLTextAreaElement).value).toBe('Stored paragraph.')
  })

  it('reverts the proposed skills list and returns the save to its clean state', async () => {
    const loadPromptView = vi.fn(() => viewOk(promptView({
      sections: curateSections,
      capabilities: { tools: { allow: ['ordinary_tool'] } },
    })))
    const curateMemberPrompt = vi.fn(() => curateResult({ skillsAllow: ['member-memory-manager'] }))
    render(
      <MemberPromptDialog
        mode="edit"
        memberId={promptMemberId}
        loadPromptView={loadPromptView}
        curateMemberPrompt={curateMemberPrompt}
        updateMember={vi.fn(updateCommit)}
        onCommitted={() => {}}
        onClose={() => {}}
        t={t}
      />,
    )
    await screen.findByRole('textbox', { name: '自定义角色段落' })
    fireEvent.change(screen.getByRole('textbox', { name: '策划要求' }), { target: { value: 'trim' } })
    fireEvent.click(screen.getByRole('button', { name: '使用 LLM 策划' }))
    expect(await screen.findByText('建议启用的技能')).toBeTruthy()
    expect((screen.getByRole('button', { name: '保存' }) as HTMLButtonElement).disabled).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: '还原' }))
    expect(screen.queryByText('建议启用的技能')).toBeNull()
    // Nothing else changed, so the revert returns the dialog to its clean echo.
    expect((screen.getByRole('button', { name: '保存' }) as HTMLButtonElement).disabled).toBe(true)
  })
})
