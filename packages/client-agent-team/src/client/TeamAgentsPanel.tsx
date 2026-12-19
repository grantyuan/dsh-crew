import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type {
  AgentTeamAddMemberRequest,
  AgentTeamClientMemberStatus,
  AgentTeamModelSelection,
  AgentTeamRequestId,
} from '@grantyuan/dsh-crew/types'
import type { WorkspaceId } from '@deepseek-ai/dsh-api-workspace-controller/client'
import { Button, IconCheckCircleOutlineRegular, IconCloseCircleFillRegular, IconArchiveOutlineRegular, IconClockOutlineRegular, IconEditOutlineRegular, IconGaugeOutlineRegular, IconInspectOutlineRegular, IconNewChatOutlineRegular, IconPauseOutlineRegular, IconPlayOutlineRegular, IconPlusOutlineRegular, IconRefreshOutlineRegular, Input, Modal, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { MenuEntry } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { TeamSidebarProps } from './slots.ts'
import { TeamMemberIdentity } from './TeamMemberRow.tsx'
import { SortableRow, useSidebarRowDrag } from './sidebar-drag.tsx'
import { moveSidebarItem, useSidebarOrder } from './sidebar-order.ts'
import { useSidebarSectionOpen, setSidebarSectionOpen } from './sidebar-sections.ts'
import { mintRequestId } from './requests.ts'
import { diagnosticText } from './TeamPresenceDot.tsx'
import { TeamRowMenu } from './TeamRowMenu.tsx'
import { TeamSidebarSection } from './TeamSidebarSection.tsx'
import { AgentEditorDialog, ContextPickerField, MemberPromptDialog, ModelFallbackPickerField, ModelPickerField, parseCompactionRatio, parseContextWindow, sameModel, warmModelCatalog } from './TeamMemberEditor.tsx'
import { TeamAgentImport } from './TeamAgentImport.tsx'
import createCss from './create.module.css'
import css from './sidebar.module.css'

interface TeamAgentsPanelProps {
  readonly workspaceId: WorkspaceId
  readonly loadMembers: TeamSidebarProps['loadMembers']
  /** Human free-approval decision behind the Agent row menu. */
  readonly memberFreeDecide: TeamSidebarProps['memberFreeDecide']
  readonly subscribeChanges: TeamSidebarProps['subscribeChanges']
  readonly addMember: TeamSidebarProps['addMember']
  readonly updateMember: TeamSidebarProps['updateMember']
  readonly loadPromptView: TeamSidebarProps['loadPromptView']
  readonly curateMemberPrompt: TeamSidebarProps['curateMemberPrompt']
  readonly changeMemberStopState: TeamSidebarProps['changeMemberStopState']
  readonly selectMessages: TeamSidebarProps['selectMessages']
  readonly recoverMember: TeamSidebarProps['recoverMember']
  readonly clearMemberContext: TeamSidebarProps['clearMemberContext']
  readonly compactMemberContext: TeamSidebarProps['compactMemberContext']
  readonly selectSessionHistory: TeamSidebarProps['selectSessionHistory']
  readonly diagnoseMember: TeamSidebarProps['diagnoseMember']
  readonly archiveMember: TeamSidebarProps['archiveMember']
  readonly joinWorkspace: TeamSidebarProps['joinWorkspace']
  readonly leaveWorkspace: TeamSidebarProps['leaveWorkspace']
  readonly loadModels: TeamSidebarProps['loadModels']
  /** The deployment-wide Decision-model configurations behind the editor's configuration picker. */
  readonly loadDecisionModelProfiles: TeamSidebarProps['loadDecisionModelProfiles']
  /** The Member Session currently embedded in the conversation seat, if any. */
  readonly memberSessionId?: AgentTeamClientMemberStatus['member']['sessionId']
  readonly openMemberSession: TeamSidebarProps['openMemberSession']
  readonly onCreatingChange: (request: AgentTeamAddMemberRequest, creating: boolean) => void
  readonly t: TeamSidebarProps['t']
}

export function TeamAgentsPanel({ workspaceId, loadMembers, memberFreeDecide, subscribeChanges, addMember, updateMember, loadPromptView, curateMemberPrompt, changeMemberStopState, selectMessages, recoverMember, clearMemberContext, compactMemberContext, selectSessionHistory, diagnoseMember, archiveMember, joinWorkspace, leaveWorkspace, loadModels, loadDecisionModelProfiles, memberSessionId, openMemberSession, onCreatingChange, t }: TeamAgentsPanelProps) {
  const [members, setMembers] = useState<readonly AgentTeamClientMemberStatus[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string>()
  const [formOpen, setFormOpen] = useState(false)
  const [importing, setImporting] = useState(false)
  const [handle, setHandle] = useState('')
  const [description, setDescription] = useState('')
  const [model, setModel] = useState<AgentTeamModelSelection | undefined>(undefined)
  const [fallbacks, setFallbacks] = useState<readonly AgentTeamModelSelection[]>([])
  const [policy, setPolicy] = useState<'continue' | 'fresh'>('continue')
  const [windowText, setWindowText] = useState('')
  const [hintText, setHintText] = useState('')
  const [forceText, setForceText] = useState('')
  const [promptText, setPromptText] = useState('')
  const [promptOpen, setPromptOpen] = useState(false)
  const parsedWindow = parseContextWindow(windowText)
  const windowInvalid = Number.isNaN(parsedWindow)
  const parsedHint = parseCompactionRatio(hintText)
  const hintInvalid = Number.isNaN(parsedHint)
  const parsedForce = parseCompactionRatio(forceText)
  const forceInvalid = Number.isNaN(parsedForce)
  const [creating, setCreating] = useState(false)
  const [retryRequest, setRetryRequest] = useState<AgentTeamAddMemberRequest>()
  const triggerRef = useRef<HTMLButtonElement>(null)
  // Same presentation-preference ordering as the Channels list; the drag
  // commits through one shared mutation.
  const agentRefs = useMemo(() => members.map(status => status.member.memberId), [members])
  const orderedAgentRefs = useSidebarOrder(workspaceId, 'agents', agentRefs)
  const orderedMembers = useMemo(() => {
    const byId = new Map(members.map(status => [status.member.memberId, status]))
    return orderedAgentRefs.map(memberId => byId.get(memberId)).filter(status => status !== undefined)
  }, [orderedAgentRefs, members])
  const applyMove = (movedRef: typeof agentRefs[number], targetRef: typeof agentRefs[number], marker: 'before' | 'after'): void => {
    void moveSidebarItem(workspaceId, 'agents', orderedAgentRefs, movedRef, targetRef, marker)
  }
  const drag = useSidebarRowDrag({ refs: orderedAgentRefs, onCommit: applyMove })
  const sectionOpen = useSidebarSectionOpen(workspaceId, 'agents')

  // Observed old→new Session binding per Member while this panel is
  // mounted. A model-initiated rollover moves the binding without any
  // Client action; when the conversation seat is showing the Member's
  // previous live Session, the panel follows to the new one exactly once —
  // but only after the refreshed status is actually active, so the commit
  // window (binding moved, new Session not yet live) never redirects to a
  // Session that does not exist. The follow requires the seat to still show
  // the previous Session at completion as well: a rollover observed while
  // unavailable stays pending, and navigating away before it completes
  // cancels the follow instead of pulling the pane back.
  const observedSessionIds = useRef(new Map<string, AgentTeamClientMemberStatus['member']['sessionId']>())
  const pendingFollows = useRef(new Map<string, { readonly previousSessionId: AgentTeamClientMemberStatus['member']['sessionId']; readonly nextSessionId: AgentTeamClientMemberStatus['member']['sessionId'] }>())
  // The seat's embedded Session id rides a ref: the change subscription may
  // deliver an invalidation through a refresh closure captured before the
  // seat rebinds, and the follow decision must always read the live value.
  const seatSessionIdRef = useRef(memberSessionId)
  seatSessionIdRef.current = memberSessionId
  const openMemberSessionRef = useRef(openMemberSession)
  openMemberSessionRef.current = openMemberSession
  const followRollover = useCallback((statuses: readonly AgentTeamClientMemberStatus[]) => {
    for (const status of statuses) {
      const memberId = status.member.memberId
      const observed = observedSessionIds.current.get(memberId)
      if (observed === undefined) {
        observedSessionIds.current.set(memberId, status.member.sessionId)
        continue
      }
      if (observed !== status.member.sessionId) {
        observedSessionIds.current.set(memberId, status.member.sessionId)
        // Only the exact previous live page follows; browsing an older
        // archive or another Member stays untouched. A binding change seen
        // before any page is embedded is still recorded so the observation
        // baseline stays current.
        const seatSessionId = seatSessionIdRef.current
        if (seatSessionId !== undefined && observed === seatSessionId) pendingFollows.current.set(memberId, { previousSessionId: observed, nextSessionId: status.member.sessionId })
        else pendingFollows.current.delete(memberId)
      }
      const pending = pendingFollows.current.get(memberId)
      if (pending !== undefined && pending.nextSessionId === status.member.sessionId && status.availability === 'active') {
        // The seat must still show the followed Member's previous Session at
        // completion too: the commit window can outlive the user's patience,
        // and navigating away (or onto another Member/archive view) cancels
        // the follow instead of yanking the pane back onto the new Session.
        const seatSessionId = seatSessionIdRef.current
        pendingFollows.current.delete(memberId)
        if (seatSessionId !== undefined && seatSessionId === pending.previousSessionId) openMemberSessionRef.current(pending.nextSessionId)
      }
    }
  }, [])

  // Only the first refresh owns the loading surface; presence wakes (Agent
  // running/idle) ride the dedicated scope and refresh rows in place.
  const loadedRef = useRef(false)
  const refresh = useCallback(async () => {
    if (!loadedRef.current) setLoading(true)
    try {
      const result = await loadMembers({ workspaceId })
      if (result.ok) {
        // Archived Members are hidden from every surface; the row disappears
        // the moment the workspace-scope wake delivers the archived state.
        const next = result.value.filter(status => status.member.state !== 'inactive' && status.member.state !== 'archived')
        setMembers(next)
        followRollover(next)
        setError(undefined)
        loadedRef.current = true
      } else {
        setError(result.error.message)
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    }
    setLoading(false)
  }, [loadMembers, workspaceId, followRollover])

  useEffect(() => { void refresh() }, [refresh])
  // Warm the Host model catalog while the roster loads, so the create and
  // edit pickers open with rows instead of paying the first read on open.
  // Mount-scoped (not per refresh): presence wakes must not refetch it.
  useEffect(() => { warmModelCatalog(loadModels) }, [loadModels])
  useEffect(() => subscribeChanges({ kind: 'workspace', workspaceId }, update => {
    if (update.type === 'failed') {
      setError(update.message)
      return
    }
    // The section stays mounted across Channel creation, so the Member roster
    // rides every workspace invalidation.
    void refresh()
  }), [subscribeChanges, refresh, workspaceId])
  // Presence transitions commit nothing: the Host wakes only this scope, so
  // the green dots stay live without any catalog refetch.
  useEffect(() => subscribeChanges({ kind: 'presence', workspaceId }, update => {
    if (update.type === 'failed') {
      setError(update.message)
      return
    }
    void refresh()
  }), [subscribeChanges, refresh, workspaceId])

  const closeForm = () => {
    if (creating) return
    setFormOpen(false)
    queueMicrotask(() => { triggerRef.current?.focus() })
  }

  const provision = async (request: AgentTeamAddMemberRequest) => {
    setCreating(true)
    onCreatingChange(request, true)
    setError(undefined)
    setRetryRequest(request)
    try {
      const result = await addMember(request)
      if (result.ok) {
        const committed = { ...result.value.status, workspaceIds: result.value.workspaceIds }
        setMembers(current => {
          const retained = current.filter(status => status.member.memberId !== committed.member.memberId)
          return committed.member.state === 'inactive' || committed.member.state === 'archived' ? retained : [...retained, committed]
        })
        setHandle('')
        setDescription('')
        setModel(undefined)
        setFallbacks([])
        setPolicy('continue')
        setWindowText('')
        setHintText('')
        setForceText('')
        setPromptText('')
        setFormOpen(false)
        if (result.value.status.presence === 'unavailable') {
          setError(diagnosticText(result.value.status) || t('statusUnavailable'))
        } else {
          setRetryRequest(undefined)
        }
        queueMicrotask(() => { triggerRef.current?.focus() })
      } else {
        await refresh()
        setError(result.error.message)
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setCreating(false)
      onCreatingChange(request, false)
    }
  }

  const submit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const normalizedHandle = handle.trim()
    const normalizedDescription = description.trim()
    if (normalizedHandle.length === 0 || creating || windowInvalid || hintInvalid || forceInvalid) return
    const stagedPrompt = promptText.trim() === '' ? undefined : promptText
    const sameRequest = retryRequest !== undefined && retryRequest.workspaceId === workspaceId
      && retryRequest.handle === normalizedHandle && retryRequest.description === normalizedDescription
      && sameModel(retryRequest.model, model)
      && (retryRequest.contextStartPolicy ?? 'continue') === policy
      && retryRequest.contextWindow === parsedWindow
      && retryRequest.compactionHintRatio === parsedHint
      && retryRequest.forcedCompactionRatio === parsedForce
      && (retryRequest.prompt?.customPrompt ?? undefined) === stagedPrompt
      && retryRequest.channelRefs.length === 0
    void provision(sameRequest ? retryRequest : {
      requestId: mintRequestId(),
      workspaceId,
      handle: normalizedHandle,
      description: normalizedDescription,
      presetId: 'team-member',
      // No initial Channels at creation: the Member joins Channels later from
      // the Channel side and stays reachable through its DM view meanwhile.
      channelRefs: [],
      ...(model === undefined ? {} : { model }),
      ...(fallbacks.length === 0 ? {} : { modelFallbacks: fallbacks }),
      // Same absent-clears mapping as the editor: the fresh policy is only
      // sent when picked, and an empty window input means "follow the route
      // window".
      ...(policy === 'fresh' ? { contextStartPolicy: policy } : {}),
      ...(parsedWindow === undefined ? {} : { contextWindow: parsedWindow }),
      ...(parsedHint === undefined ? {} : { compactionHintRatio: parsedHint }),
      ...(parsedForce === undefined ? {} : { forcedCompactionRatio: parsedForce }),
      // The staged paragraph rides the member-added commit; an empty or blank
      // one stays absent — the same shape the Host's normalization stores.
      ...(stagedPrompt === undefined ? {} : { prompt: { customPrompt: stagedPrompt } }),
    })
  }

  return (
    <div className={css.panel}>
      <Modal
        open={formOpen}
        onClose={closeForm}
        title={t('addAgent')}
        closeLabel={t('close')}
        className={createCss.dialogWide!}
        contentClassName={createCss.dialogContent!}
        footer={<><Button variant="outline" disabled={creating} onClick={closeForm}>{t('cancel')}</Button>{!importing && <Button type="submit" form="team-agent-create-form" variant="primary" disabled={creating || handle.trim().length === 0 || windowInvalid}>{creating ? t('creatingAgent') : t('createAgent')}</Button>}</>}
      >
        <Button className={createCss.modeSwitch!} variant="outline" disabled={creating} aria-expanded={importing} onClick={() => { setImporting(value => !value); setError(undefined) }}>{importing ? t('createAgent') : t('importAgentTitle')}</Button>
        {formOpen && importing ? <TeamAgentImport workspaceId={workspaceId} loadMembers={loadMembers} joinWorkspace={joinWorkspace} onPending={setCreating} onJoined={async () => { await refresh(); setFormOpen(false); queueMicrotask(() => { triggerRef.current?.focus() }) }} t={t} /> : <form id="team-agent-create-form" className={createCss.form} onSubmit={submit}>
          <label className={createCss.field}>
            <span>{t('agentName')}</span>
            <Input className={createCss.input!} value={handle} onChange={event => { setHandle(event.target.value); setRetryRequest(undefined) }} disabled={creating} autoFocus />
          </label>
          <label className={createCss.field}>
            <span>{t('agentDescription')}{t('optionalSuffix')}</span>
            <Input className={createCss.input!} value={description} placeholder={t('agentDescriptionPlaceholder')} onChange={event => { setDescription(event.target.value); setRetryRequest(undefined) }} disabled={creating} />
          </label>
          <ModelPickerField model={model} onModelChange={choice => { setModel(choice); setRetryRequest(undefined) }} loadModels={loadModels} disabled={creating} t={t} />
          <ModelFallbackPickerField fallbacks={fallbacks} onChange={next => { setFallbacks(next); setRetryRequest(undefined) }} primary={model} loadModels={loadModels} disabled={creating} t={t} />
          <ContextPickerField
            policy={policy}
            onPolicyChange={next => { setPolicy(next); setRetryRequest(undefined) }}
            windowText={windowText}
            onWindowTextChange={text => { setWindowText(text); setRetryRequest(undefined) }}
            invalid={windowInvalid}
            hintText={hintText}
            onHintTextChange={text => { setHintText(text); setRetryRequest(undefined) }}
            hintInvalid={hintInvalid}
            forceText={forceText}
            onForceTextChange={text => { setForceText(text); setRetryRequest(undefined) }}
            forceInvalid={forceInvalid}
            disabled={creating}
            t={t}
          />
          <div className={createCss.field}>
            <span>{t('memberPrompt')}</span>
            <Button variant="outline" disabled={creating} onClick={() => { setPromptOpen(true) }}>{t('memberPromptEdit')}</Button>
            <small className={css.editHint}>{t('memberPromptHint')}</small>
          </div>
          {formOpen && error !== undefined && <p className={createCss.error} role="alert">{error}</p>}
        </form>}
      </Modal>
      {formOpen && promptOpen && (
        <MemberPromptDialog
          mode="stage"
          initialText={promptText}
          onApply={next => { setPromptText(next); setRetryRequest(undefined) }}
          onClose={() => { setPromptOpen(false) }}
          t={t}
        />
      )}
      <TeamSidebarSection
        title={t('agents')}
        open={sectionOpen}
        onToggle={open => { setSidebarSectionOpen(workspaceId, 'agents', open) }}
        actions={(
          <Tooltip label={t('addAgent')} delayMs={500}>
            <button ref={triggerRef} type="button" className={css.iconButton} aria-label={t('addAgent')} onClick={() => { setError(undefined); setImporting(false); setFormOpen(true) }}>
              <IconPlusOutlineRegular size={14} />
            </button>
          </Tooltip>
        )}
      >
        {loading && members.length === 0 && <p className={css.emptyState}>{t('loadingAgents')}</p>}
        {/* `members` is empty both before the first successful load and after a
            failed one, so the empty claim additionally requires a clear error. */}
        {!loading && error === undefined && members.length === 0 && <p className={css.emptyState}>{t('emptyAgents')}</p>}
        <div className={css.agentList}>
          {orderedMembers.map(status => (
            <SortableRow key={status.member.memberId} drag={drag} orderKey={status.member.memberId}>
              <AgentRow workspaceId={workspaceId} leaveWorkspace={leaveWorkspace} status={status} {...(memberSessionId === undefined ? {} : { current: status.member.sessionId === memberSessionId })} updateMember={updateMember} loadPromptView={loadPromptView} curateMemberPrompt={curateMemberPrompt} changeMemberStopState={changeMemberStopState} selectMessages={selectMessages} recoverMember={recoverMember} clearMemberContext={clearMemberContext} compactMemberContext={compactMemberContext} selectSessionHistory={selectSessionHistory} diagnoseMember={diagnoseMember} archiveMember={archiveMember} loadModels={loadModels} loadDecisionModelProfiles={loadDecisionModelProfiles} openMemberSession={openMemberSession} memberFreeDecide={memberFreeDecide} onUpdated={refresh} t={t} />
            </SortableRow>
          ))}
        </div>
      </TeamSidebarSection>
      {!formOpen && error !== undefined && (
        <div className={css.retryError} role="alert">
          <span>{error}</span>
          {retryRequest !== undefined && <button type="button" className={css.textButton} disabled={creating} onClick={() => { setFormOpen(true) }}>{t('retry')}</button>}
        </div>
      )}
    </div>
  )
}

/**
 * One sidebar Agent row: the select button opens the Member's own Session
 * conversation page, the avatar carries identity plus the presence badge, and
 * the row menu opens the editor.
 */
function AgentRow({ workspaceId, leaveWorkspace, status, current, updateMember, loadPromptView, curateMemberPrompt, changeMemberStopState, selectMessages, recoverMember, clearMemberContext, compactMemberContext, selectSessionHistory, diagnoseMember, archiveMember, loadModels, loadDecisionModelProfiles, openMemberSession, memberFreeDecide, onUpdated, t }: {
  readonly workspaceId: WorkspaceId
  readonly leaveWorkspace: TeamSidebarProps['leaveWorkspace']
  readonly status: AgentTeamClientMemberStatus
  /** This Member's Session is the one embedded in the conversation seat. */
  readonly current?: boolean
  readonly updateMember: TeamSidebarProps['updateMember']
  readonly loadPromptView: TeamSidebarProps['loadPromptView']
  readonly curateMemberPrompt: TeamSidebarProps['curateMemberPrompt']
  readonly changeMemberStopState: TeamSidebarProps['changeMemberStopState']
  readonly selectMessages: TeamSidebarProps['selectMessages']
  readonly recoverMember: TeamSidebarProps['recoverMember']
  readonly clearMemberContext: TeamSidebarProps['clearMemberContext']
  readonly compactMemberContext: TeamSidebarProps['compactMemberContext']
  readonly selectSessionHistory: TeamSidebarProps['selectSessionHistory']
  readonly diagnoseMember: TeamSidebarProps['diagnoseMember']
  readonly archiveMember: TeamSidebarProps['archiveMember']
  readonly loadModels: TeamSidebarProps['loadModels']
  /** The deployment-wide Decision-model configurations behind the editor's configuration picker. */
  readonly loadDecisionModelProfiles: TeamSidebarProps['loadDecisionModelProfiles']
  readonly openMemberSession: TeamSidebarProps['openMemberSession']
  /** Human free-approval decision behind this row's menu while a request pends. */
  readonly memberFreeDecide: TeamSidebarProps['memberFreeDecide']
  readonly onUpdated: () => Promise<void> | void
  readonly t: TeamSidebarProps['t']
}) {
  const [menuOpen, setMenuOpen] = useState(false)
  const [editing, setEditing] = useState(false)
  const [archiving, setArchiving] = useState(false)
  const [resetting, setResetting] = useState(false)
  const [compacting, setCompacting] = useState(false)
  const [rowAlert, setRowAlert] = useState<string>()
  const [archivePending, setArchivePending] = useState(false)
  const [resetPending, setResetPending] = useState(false)
  const [compactPending, setCompactPending] = useState(false)
  const [diagnosePending, setDiagnosePending] = useState(false)
  const [compactModel, setCompactModel] = useState<AgentTeamModelSelection | undefined>(undefined)
  const [stopPending, setStopPending] = useState(false)
  const archiveRequest = useRef<ReturnType<typeof mintRequestId> | undefined>(undefined)
  const withdrawing = workspaceId !== status.member.workspaceId
  const changeStopState = async (action: 'stop' | 'stop-now' | 'continue'): Promise<void> => {
    if (stopPending) return
    setStopPending(true)
    setRowAlert(undefined)
    try {
      const result = await changeMemberStopState({ requestId: mintRequestId(), workspaceId: status.member.workspaceId, memberId: status.member.memberId, action })
      if (!result.ok) throw new Error(result.error.message)
      await onUpdated()
      const released = result.value.releasedClaims.length
      setRowAlert(released === 0 ? t('stopStateChanged') : t('stopClaimsReleased', { count: released }))
    } catch (cause) {
      setRowAlert(t('stopStateFailed', { message: cause instanceof Error ? cause.message : String(cause) }))
    } finally {
      setStopPending(false)
    }
  }
  // Both row actions ride the same runtime remote: the Host steers a live
  // session, rebuilds an orphaned composition, or re-runs a failed activation.
  const recover = async (): Promise<void> => {
    try {
      const result = await recoverMember({
        requestId: mintRequestId(),
        workspaceId: status.member.workspaceId,
        memberId: status.member.memberId,
      })
      await onUpdated()
      if (!result.ok) {
        setRowAlert(t('restartFailed', { message: result.error.message }))
        return
      }
      if (result.value.status.availability === 'unavailable') {
        setRowAlert(t('restartStillUnavailable', { diagnostic: diagnosticText(result.value.status) || t('statusUnavailable') }))
        return
      }
      setRowAlert(undefined)
      // A page opened while the Member was down predates the live Session;
      // re-selecting is a no-op when already bound and rebinds when stale.
      if (current === true) openMemberSession(status.member.sessionId)
    } catch (cause) {
      setRowAlert(t('restartFailed', { message: cause instanceof Error ? cause.message : String(cause) }))
    }
  }
  const archive = async (): Promise<void> => {
    if (archivePending) return
    setArchivePending(true)
    setRowAlert(undefined)
    archiveRequest.current ??= mintRequestId()
    const request = { requestId: archiveRequest.current, memberId: status.member.memberId }
    try {
      const result = withdrawing ? await leaveWorkspace({ ...request, workspaceId }) : await archiveMember(request)
      if (!result.ok) throw new Error(result.error.message)
      setArchiving(false)
      archiveRequest.current = undefined
      await onUpdated()
    } catch (cause) {
      setRowAlert(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setArchivePending(false)
    }
  }
  const reset = async (): Promise<void> => {
    if (resetPending) return
    setResetPending(true)
    setRowAlert(undefined)
    try {
      const result = await clearMemberContext({
        requestId: mintRequestId(),
        workspaceId: status.member.workspaceId,
        memberId: status.member.memberId,
      })
      if (!result.ok) throw new Error(result.error.message)
      setResetting(false)
      await onUpdated()
      // The seat may still show the retired Session; rebind it to the renewed one.
      if (current === true) openMemberSession(result.value.status.member.sessionId)
    } catch (cause) {
      setRowAlert(t('resetAgentFailed', { message: cause instanceof Error ? cause.message : String(cause) }))
    } finally {
      setResetPending(false)
    }
  }
  const compact = async (): Promise<void> => {
    if (compactPending) return
    setCompactPending(true)
    setRowAlert(undefined)
    try {
      const result = await compactMemberContext({
        requestId: mintRequestId(),
        workspaceId: status.member.workspaceId,
        memberId: status.member.memberId,
        ...(compactModel === undefined ? {} : { model: compactModel }),
      })
      if (!result.ok) throw new Error(result.error.message)
      setCompacting(false)
      // Schedule-time acknowledgement only: the Host runs the compaction
      // behind the Member's current activity, and the conversation surface
      // shows the committed summary once it lands.
      setRowAlert(t('compactAgentScheduled'))
      await onUpdated()
    } catch (cause) {
      setRowAlert(t('compactAgentFailed', { message: cause instanceof Error ? cause.message : String(cause) }))
    } finally {
      setCompactPending(false)
    }
  }
  // The Host creates or reuses the durable `doctor` Member, starts it on a
  // fresh Session, and hands it the failed Member's transcript as research
  // material; the doctor reports its analysis to the Human.
  const diagnose = async (): Promise<void> => {
    if (diagnosePending) return
    setDiagnosePending(true)
    setRowAlert(undefined)
    try {
      const result = await diagnoseMember({
        requestId: mintRequestId(),
        workspaceId: status.member.workspaceId,
        memberId: status.member.memberId,
      })
      if (!result.ok) throw new Error(result.error.message)
      setRowAlert(t('analyzeAgentDispatched', { name: status.member.handle }))
      await onUpdated()
    } catch (cause) {
      setRowAlert(t('analyzeAgentFailed', { message: cause instanceof Error ? cause.message : String(cause) }))
    } finally {
      setDiagnosePending(false)
    }
  }
  // The Human's free-approval decision. Each menu entry posts the decide
  // remote under its own stable requestId — a failed click replays the same
  // ledger operation instead of double-writing, and the ids live only while
  // this request pends — and the click itself moves nothing: the committed
  // answer lands as the row's feedback line, while the marker and the
  // work-status chip wait for the workspace wake to deliver the refreshed
  // projection, exactly like every other Member-scoped commit here. A
  // committed acknowledgement stays until the next attempt (the panel's
  // usual feedback lifetime); a failure notice belongs to its pending cycle
  // and yields the moment the wake decides the request one way or another.
  const freeRequestPending = status.member.freeRequest !== undefined
  const freeDecisionRequestIds = useRef<Partial<Record<'granted' | 'denied', AgentTeamRequestId>>>({})
  const [freeDecisionNotice, setFreeDecisionNotice] = useState<{ kind: 'committed' | 'failed'; text: string }>()
  useEffect(() => {
    // The idempotency ids belong to one pending cycle: the wake clearing the
    // mark ends the cycle, and the next request mints fresh ids.
    if (!freeRequestPending) {
      freeDecisionRequestIds.current = {}
      setFreeDecisionNotice(current => current?.kind === 'failed' ? undefined : current)
    }
  }, [freeRequestPending])
  const decideFree = async (decision: 'granted' | 'denied'): Promise<void> => {
    setFreeDecisionNotice(undefined)
    let requestId = freeDecisionRequestIds.current[decision]
    if (requestId === undefined) {
      requestId = mintRequestId()
      freeDecisionRequestIds.current[decision] = requestId
    }
    try {
      const result = await memberFreeDecide({
        requestId,
        workspaceId: status.member.workspaceId,
        memberId: status.member.memberId,
        decision,
      })
      if (!result.ok) {
        setFreeDecisionNotice({ kind: 'failed', text: t('freeDecisionFailed', { message: result.error.message }) })
        return
      }
      // Both committed and resolved are durable ledger answers — resolved
      // replays this same request's recorded decision — so the feedback names
      // the Host's decision, never the requested one.
      setFreeDecisionNotice({ kind: 'committed', text: t(result.value.decision === 'granted' ? 'freeDecisionApprovedCommitted' : 'freeDecisionDeniedCommitted', { name: status.member.handle.replace(/^@/, '') }) })
    } catch (cause) {
      setFreeDecisionNotice({ kind: 'failed', text: t('freeDecisionFailed', { message: cause instanceof Error ? cause.message : String(cause) }) })
    }
  }
  return (
    <>
      <div className={css.agentRow} data-agent-row data-menu-open={menuOpen || undefined}>
        {/* A stopped Member keeps its Session alive, so the row stays openable
            while stopped — the stop lifecycle is steered from the row menu. */}
        <button type="button" className={css.agentSelect} aria-label={t('openAgentSession', { name: status.member.handle })} aria-current={current ? 'page' : undefined} disabled={status.availability !== 'active'} onClick={() => { openMemberSession(status.member.sessionId) }}>
          <TeamMemberIdentity status={status} name={status.member.handle.replace(/^@/, '')} className={css.agentCopy} t={t} />
        </button>
        <span className={css.rowMenu}>
          <TeamRowMenu
            label={t('actionsAgent', { name: status.member.handle })}
            items={[
              // The pending free request is the row's one blocking decision:
              // while it pends the approval pair leads the menu, and without
              // a pending request none of it renders — the Human row and
              // settled members never see these entries.
              ...(freeRequestPending ? [
                { id: 'approveFree', label: t('approveAgentFree'), icon: <IconCheckCircleOutlineRegular /> },
                { id: 'denyFree', label: t('denyAgentFree'), icon: <IconCloseCircleFillRegular /> },
                { type: 'separator', id: 'freeDecisionSep' } as MenuEntry,
              ] : []),
              { id: 'edit', label: t('editAgent'), icon: <IconEditOutlineRegular /> },
              ...(status.presence === 'error' ? [
                { id: 'resume', label: t('resumeAgent'), icon: <IconPlayOutlineRegular /> },
                { id: 'diagnose', label: t('analyzeAgent'), icon: <IconInspectOutlineRegular /> },
              ] : []),
              ...(status.member.stopState !== undefined ? [
                { id: 'continue', label: t('continueAgent'), icon: <IconPlayOutlineRegular /> },
                ...(status.member.stopState.phase === 'stopping' ? [{ id: 'stop-now', label: t('stopNowAgent'), icon: <IconCloseCircleFillRegular /> }] : []),
              ] : status.member.state === 'enabled' ? [
                { id: 'stop', label: t('stopAgent'), icon: <IconPauseOutlineRegular /> },
                { id: 'stop-now', label: t('stopNowAgent'), icon: <IconCloseCircleFillRegular /> },
              ] : []),
              ...(status.availability === 'unavailable' && status.member.stopState === undefined ? [{ id: 'restart', label: t('restartAgent'), icon: <IconRefreshOutlineRegular /> }] : []),
              // Both context actions need a live Member Session: the Host
              // rollover replaces the active log, and compaction is scheduled
              // behind the active Agent's current activity. A stopped Member
              // keeps its Session, so reset stays available while stopped —
              // the renewal starts the Member again from the fresh context.
              ...(status.availability === 'active' && status.member.stopState === undefined ? [
                { id: 'reset', label: t('resetAgent'), icon: <IconNewChatOutlineRegular /> },
                { id: 'compact', label: t('compactAgent'), icon: <IconGaugeOutlineRegular /> },
              ] : status.member.stopState !== undefined ? [
                { id: 'reset', label: t('resetAgent'), icon: <IconNewChatOutlineRegular /> },
              ] : []),
              // Session history reads the stored lineage: it works for every
              // lifecycle state, because archived logs survive suspensions
              // and renewals alike.
              { id: 'history', label: t('sessionHistory'), icon: <IconClockOutlineRegular /> },
              { id: 'messages', label: t('agentMessages'), icon: <IconInspectOutlineRegular /> },
              { id: 'archive', label: t(withdrawing ? 'withdrawAgent' : 'archiveAgent'), icon: <IconArchiveOutlineRegular size={16} />, danger: true },
            ]}
            onSelect={(id) => {
              if (id === 'edit') setEditing(true)
              else if (id === 'archive') setArchiving(true)
              else if (id === 'reset') setResetting(true)
              else if (id === 'history') selectSessionHistory(status.member.memberId)
              else if (id === 'messages') selectMessages(status.member.memberId)
              else if (id === 'compact') {
                setCompactModel(undefined)
                setCompacting(true)
              }
              else if (id === 'stop' || id === 'stop-now' || id === 'continue') void changeStopState(id)
              else if (id === 'diagnose') void diagnose()
              else if (id === 'approveFree') void decideFree('granted')
              else if (id === 'denyFree') void decideFree('denied')
              else void recover()
            }}
            onOpenChange={setMenuOpen}
          />
        </span>
        {freeDecisionNotice !== undefined && <div className={`${css.rowAlert} ${css.freeDecisionNotice}`} role="alert">{freeDecisionNotice.text}</div>}
      </div>
      {!archiving && !resetting && !compacting && !stopPending && rowAlert !== undefined && <div className={css.rowAlert} role="alert">{rowAlert}</div>}
      {resetting && (
        <Modal
          open
          onClose={() => { if (!resetPending) setResetting(false) }}
          title={t('resetAgentTitle', { name: status.member.handle })}
          closeLabel={t('close')}
          contentClassName={createCss.dialogContent!}
          footer={<>
            <Button variant="outline" disabled={resetPending} onClick={() => { setResetting(false) }}>{t('cancel')}</Button>
            <Button variant="primary" disabled={resetPending} onClick={() => { void reset() }}>{t('resetAgentConfirm')}</Button>
          </>}
        >
          <p className={createCss.error}>{t('resetAgentNotice', { name: status.member.handle })}</p>
          {rowAlert !== undefined && <p className={createCss.error} role="alert">{rowAlert}</p>}
        </Modal>
      )}
      {compacting && (
        <Modal
          open
          onClose={() => { if (!compactPending) setCompacting(false) }}
          title={t('compactAgentTitle', { name: status.member.handle })}
          closeLabel={t('close')}
          contentClassName={createCss.dialogContent!}
          footer={<>
            <Button variant="outline" disabled={compactPending} onClick={() => { setCompacting(false) }}>{t('cancel')}</Button>
            <Button variant="primary" disabled={compactPending} onClick={() => { void compact() }}>{compactPending ? t('compactAgentRunning') : t('compactAgentRun')}</Button>
          </>}
        >
          <p className={createCss.error}>{t('compactAgentNotice', { name: status.member.handle })}</p>
          <ModelPickerField model={compactModel} onModelChange={setCompactModel} loadModels={loadModels} disabled={compactPending} t={t} defaultLabel={t('compactModelFollowSession')} />
          {rowAlert !== undefined && <p className={createCss.error} role="alert">{rowAlert}</p>}
        </Modal>
      )}
      {archiving && (
        <Modal
          open
          onClose={() => { if (!archivePending) setArchiving(false) }}
          title={t(withdrawing ? 'withdrawAgentTitle' : 'archiveAgentTitle', { name: status.member.handle })}
          closeLabel={t('close')}
          contentClassName={createCss.dialogContent!}
          footer={<>
            <Button variant="outline" disabled={archivePending} onClick={() => { setArchiving(false) }}>{t('cancel')}</Button>
            <Button variant="primary" disabled={archivePending} onClick={() => { void archive() }}>{t(withdrawing ? 'withdrawAgent' : 'archiveAgentConfirm')}</Button>
          </>}
        >
          <p className={createCss.error}>{t(withdrawing ? 'withdrawAgentNotice' : 'archiveAgentNotice', { name: status.member.handle })}</p>
          {!withdrawing && status.workspaceIds.length > 1 && <p>{t('archiveOtherWorkspaces', { count: status.workspaceIds.length - 1 })}</p>}
          {rowAlert !== undefined && <p className={createCss.error} role="alert">{rowAlert}</p>}
        </Modal>
      )}
      {editing && (
        <AgentEditorDialog
          status={status}
          updateMember={updateMember}
          loadPromptView={loadPromptView}
          curateMemberPrompt={curateMemberPrompt}
          loadModels={loadModels}
          loadDecisionModelProfiles={loadDecisionModelProfiles}
          onCommitted={onUpdated}
          onClose={() => { setEditing(false) }}
          t={t}
        />
      )}
    </>
  )
}
