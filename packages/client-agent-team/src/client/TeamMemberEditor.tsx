import { useEffect, useRef, useState } from 'react'
import type { AgentTeamClientMemberStatus, AgentTeamCurateMemberPromptProposal, AgentTeamDecisionModelProfile, AgentTeamDecisionModelProfileId, AgentTeamDecisionModelProfilesView, AgentTeamMemberId, AgentTeamMemberModelSchedule, AgentTeamMemberPromptProfile, AgentTeamMemberPromptSectionEntry, AgentTeamMemberPromptView, AgentTeamMemberStopSchedule, AgentTeamMemberStopWindow, AgentTeamModelScheduleWindow, AgentTeamModelSelection, AgentTeamUpdateMemberRequest } from '@grantyuan/dsh-crew/types'
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import type { TeamModelCatalog, TeamModelEffortOption, TeamModelProviderGroup, TeamSidebarProps } from './slots.ts'
import type { TeamKey } from './locales.ts'
import { Button, Checkbox, IconChevronDownOutlineRegular, IconChevronUpOutlineRegular, IconCloseOutlineRegular, Input, Menu, Modal } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { MenuEntry } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { mintRequestId } from './requests.ts'
import { useEditDialogSave } from './team-dialog-save.ts'
import { RecurrenceField, anyRecurrenceInvalid, normalizeRecurrenceDraft, recurrenceDraftInvalid, recurrenceStoredDraft } from './schedule-recurrence-field.tsx'
import type { RecurrenceDraft } from './schedule-recurrence-field.tsx'
import createCss from './create.module.css'
import css from './sidebar.module.css'

/** Model option key inside one editor; opaque and resolved against the loaded groups. */
function modelKey(provider: string, model: string): string {
  return `${provider}\u0000${model}`
}

/**
 * Shared Host catalog across the pickers: one in-flight read while pending,
 * last good value afterwards. Revalidation re-reads (a slow Host still
 * refreshes behind already-rendered rows), and a loader that starts throwing
 * keeps serving its last good value rather than blanking every picker.
 */
interface ModelCatalogCache {
  inflight?: Promise<RemoteResult<TeamModelCatalog>>
  value?: TeamModelCatalog
}

const modelCatalogCaches = new WeakMap<TeamSidebarProps['loadModels'], ModelCatalogCache>()

function peekCatalogGroups(loadModels: TeamSidebarProps['loadModels']): readonly TeamModelProviderGroup[] | undefined {
  return modelCatalogCaches.get(loadModels)?.value?.groups
}

function sharedCatalog(loadModels: TeamSidebarProps['loadModels']): Promise<RemoteResult<TeamModelCatalog>> {
  const cached = modelCatalogCaches.get(loadModels)
  if (cached?.inflight !== undefined) return cached.inflight
  const next = loadModels()
  const entry = cached ?? {}
  entry.inflight = next
  modelCatalogCaches.set(loadModels, entry)
  const forget = (result: RemoteResult<TeamModelCatalog> | undefined): void => {
    if (modelCatalogCaches.get(loadModels) === entry && entry.inflight === next) {
      delete entry.inflight
      if (result !== undefined && result.ok) entry.value = result.value
    }
  }
  next.then(
    (result) => { forget(result) },
    () => { forget(undefined) },
  )
  return next
}

/**
 * Best-effort warm of the shared catalog (the agents panel calls this while
 * the roster loads, so the pickers open with rows instead of paying the
 * first read on open). Failures belong to the picker's own error surface.
 */
export function warmModelCatalog(loadModels: TeamSidebarProps['loadModels']): void {
  try {
    void sharedCatalog(loadModels).catch(() => {
      // The picker that later reads surfaces the failure with its retry entry.
    })
  } catch {
    // Same: a synchronously refused warm leaves no trace; the picker reports it.
  }
}

/**
 * Shared provider/model dropdown for the create and edit forms. The option
 * list rides the shared Menu primitive (one leading "follow Host default"
 * row, then non-selectable provider headings) with a capped, internally
 * scrolling card so growing model catalogs cannot stretch the dialog. Mounts
 * open with the warmed value when one exists and revalidate behind it, so a
 * slow Host read delays a refresh — never the picker itself; a refused or
 * failed read with no warmed value renders a retryable error instead of
 * stranding the field on "loading".
 */
export function ModelPickerField({ model, onModelChange, loadModels, disabled, t, defaultLabel, fieldLabel, filterModel }: {
  readonly model: AgentTeamModelSelection | undefined
  readonly onModelChange: (choice: AgentTeamModelSelection | undefined) => void
  readonly loadModels: TeamSidebarProps['loadModels']
  /** Row label override; the shared picker names itself for the primary route. */
  readonly fieldLabel?: string
  readonly disabled: boolean
  readonly t: TeamSidebarProps['t']
  /** Overrides the follow-default option's label when the picker's fallback reads differently. */
  readonly defaultLabel?: string
  /**
   * Candidates failing this predicate are not offered as menu rows at all —
   * the Host would refuse the commit (a backup route may not repeat the
   * primary or another backup), and a silently ignored pick used to leave
   * the form undirtied with no feedback. The caller keeps its own current
   * value selectable.
   */
  readonly filterModel?: (candidate: { readonly provider: string; readonly model: string }) => boolean
}) {
  const [groups, setGroups] = useState<readonly TeamModelProviderGroup[] | undefined>(() => peekCatalogGroups(loadModels))
  const [modelsError, setModelsError] = useState<string>()
  const [reloadToken, setReloadToken] = useState(0)
  const [open, setModelOpen] = useState(false)
  const [effortOpen, setEffortOpen] = useState(false)
  useEffect(() => {
    let mounted = true
    let pending: Promise<RemoteResult<TeamModelCatalog>>
    try {
      pending = sharedCatalog(loadModels)
    } catch (error) {
      // A synchronously refused read (an undeclared remote, a dead scope)
      // used to strand the field on "loading" forever with no diagnostic;
      // surface it as the same retryable failure an answered refusal gets.
      // Last good rows stay rendered underneath, matching a refused answer.
      setModelsError(error instanceof Error ? error.message : String(error))
      return
    }
    void pending.then(
      (result) => {
        if (!mounted) return
        if (result.ok) {
          setGroups(result.value.groups)
          setModelsError(undefined)
        } else {
          setModelsError(result.error.message)
        }
      },
      (error: unknown) => {
        // A rejected read (a transport that died mid-call) previously fell
        // through as an unhandled rejection behind the same endless loading
        // line; it retries like any other failure.
        if (!mounted) return
        setModelsError(error instanceof Error ? error.message : String(error))
      },
    )
    return () => { mounted = false }
  }, [loadModels, reloadToken])

  const items: MenuEntry[] = [{ id: '', label: defaultLabel ?? t('modelFollowDefault') }]
  const byKey = new Map<string, { provider: string; id: string; name: string; efforts: readonly TeamModelEffortOption[] }>()
  for (const group of groups ?? []) {
    const offered = group.models.filter(entry => filterModel?.({ provider: group.id, model: entry.id }) ?? true)
    if (offered.length === 0) continue
    items.push({ type: 'label', id: `model-group:${group.id}`, text: group.name })
    for (const entry of offered) {
      const key = modelKey(group.id, entry.id)
      byKey.set(key, { provider: group.id, id: entry.id, name: entry.name, efforts: entry.reasoning?.efforts ?? [] })
      items.push({ id: key, label: entry.name })
    }
  }
  const selectedModelKey = model === undefined ? '' : modelKey(model.provider, model.model)
  const triggerLabel = model === undefined
    ? defaultLabel ?? t('modelFollowDefault')
    : byKey.get(selectedModelKey)?.name ?? `${model.provider} / ${model.model}`
  // The effort sub-row only makes sense for a pinned model with adapter-exposed
  // efforts; following the Host default inherits the operator's whole selection.
  const efforts = model === undefined ? [] : byKey.get(selectedModelKey)?.efforts ?? []
  const effortItems: MenuEntry[] = [{ id: '', label: t('effortFollowDefault') }, ...efforts.map(effort => ({ id: effort.id, label: effort.name }))]
  const selectedEffort = model?.reasoningEffort ?? ''
  const effortTriggerLabel = model === undefined || selectedEffort === ''
    ? t('effortFollowDefault')
    : efforts.find(effort => effort.id === selectedEffort)?.name ?? selectedEffort

  return <div className={createCss.field}>
    <span>{fieldLabel ?? t('memberModel')}</span>
    {groups === undefined && modelsError === undefined && <small className={css.editHint}>{t('modelsLoading')}</small>}
    {modelsError !== undefined && (
      <p className={css.editHint}>
        <span role="alert">{t('modelsLoadFailed', { message: modelsError })}</span>
        {' '}
        <Button
          size="sm"
          variant="outline"
          disabled={disabled}
          onClick={() => { setModelsError(undefined); setReloadToken(token => token + 1) }}
        >
          {t('retry')}
        </Button>
      </p>
    )}
    {groups !== undefined && (
      <Menu
        open={open}
        portal
        className={createCss.menuCap!}
        items={items}
        selectedId={selectedModelKey}
        onSelect={key => {
          setModelOpen(false)
          const choice = byKey.get(key)
          onModelChange(choice === undefined ? undefined : { provider: choice.provider, model: choice.id })
        }}
        onClose={() => { setModelOpen(false) }}
        anchor={
          <button
            type="button"
            className={createCss.selectTrigger!}
            aria-label={fieldLabel ?? t('memberModel')}
            aria-haspopup="menu"
            aria-expanded={open}
            disabled={disabled}
            onClick={() => { setModelOpen(value => !value) }}
          >
            <span className={createCss.selectValue}>{triggerLabel}</span>
            <span className={`${createCss.chevron!} ${open ? createCss.chevronOpen! : ''}`} aria-hidden><IconChevronDownOutlineRegular /></span>
          </button>
        }
      />
    )}
    {model !== undefined && efforts.length > 0 && (
      <Menu
        open={effortOpen}
        portal
        className={createCss.menuCap!}
        items={effortItems}
        selectedId={selectedEffort}
        onSelect={key => {
          setEffortOpen(false)
          onModelChange(key === ''
            ? { provider: model.provider, model: model.model }
            : { provider: model.provider, model: model.model, reasoningEffort: key as NonNullable<AgentTeamModelSelection['reasoningEffort']> })
        }}
        onClose={() => { setEffortOpen(false) }}
        anchor={
          <button
            type="button"
            className={createCss.selectTrigger!}
            aria-label={t('reasoningEffort')}
            aria-haspopup="menu"
            aria-expanded={effortOpen}
            disabled={disabled}
            onClick={() => { setEffortOpen(value => !value) }}
          >
            <span className={createCss.selectValue}>{`${t('reasoningEffort')} · ${effortTriggerLabel}`}</span>
            <span className={`${createCss.chevron!} ${effortOpen ? createCss.chevronOpen! : ''}`} aria-hidden><IconChevronDownOutlineRegular /></span>
          </button>
        }
      />
    )}
  </div>
}

/** Backup routes one Member may pin, in failover order. */
export const MODEL_FALLBACK_MAX = 4

/**
 * The ordered backup-route editor shared by the create and edit forms: one
 * row per pinned candidate (movable up, removable) plus one trailing picker
 * that appends the next candidate. The list rides the same absent-clears
 * discipline as `model`: an empty list clears the failover pin. The ledger
 * refuses a candidate that repeats the primary or another backup, so those
 * candidates never appear in a picker here — a row's own current value stays
 * selectable even when history left it invalid.
 */
export function ModelFallbackPickerField({ fallbacks, onChange, primary, loadModels, disabled, t }: {
  readonly fallbacks: readonly AgentTeamModelSelection[]
  readonly onChange: (next: readonly AgentTeamModelSelection[]) => void
  readonly primary: AgentTeamModelSelection | undefined
  readonly loadModels: TeamSidebarProps['loadModels']
  readonly disabled: boolean
  readonly t: TeamSidebarProps['t']
}) {
  const sameRoute = (a: { readonly provider: string; readonly model: string }, b: { readonly provider: string; readonly model: string }): boolean =>
    a.provider === b.provider && a.model === b.model
  const replaceAt = (index: number, choice: AgentTeamModelSelection | undefined): void => {
    if (choice === undefined) { onChange(fallbacks.filter((_, entryIndex) => entryIndex !== index)); return }
    onChange(fallbacks.map((entry, entryIndex) => entryIndex === index ? choice : entry))
  }
  const moveUp = (index: number): void => {
    if (index === 0) return
    const next = [...fallbacks]
    const [moved] = next.splice(index, 1)
    next.splice(index - 1, 0, moved!)
    onChange(next)
  }
  /** Valid for row `index` (undefined = the trailing add picker): its own value, or a route nothing else pins. */
  const candidateAllowed = (index: number | undefined, candidate: { readonly provider: string; readonly model: string }): boolean => {
    const own = index === undefined ? undefined : fallbacks[index]
    if (own !== undefined && sameRoute(own, candidate)) return true
    if (primary !== undefined && sameRoute(primary, candidate)) return false
    return fallbacks.every((entry, entryIndex) => entryIndex === index || !sameRoute(entry, candidate))
  }
  return <div className={createCss.field}>
    <span>{t('modelFallbacks')}</span>
    <small className={css.editHint}>{t('modelFallbacksHint')}</small>
    {fallbacks.map((fallback, index) => <div key={`${fallback.provider}\u0000${fallback.model}`} className={createCss.fallbackRow}>
      <ModelPickerField
        model={fallback}
        fieldLabel={t('modelFallbackCandidate', { index: index + 1 })}
        onModelChange={choice => { replaceAt(index, choice) }}
        loadModels={loadModels}
        disabled={disabled}
        t={t}
        filterModel={candidate => candidateAllowed(index, candidate)}
      />
      <button type="button" className={createCss.fallbackAction!} aria-label={t('modelFallbackMoveUp')} disabled={disabled || index === 0} onClick={() => { moveUp(index) }}>
        <IconChevronUpOutlineRegular size={14} />
      </button>
      <button type="button" className={createCss.fallbackAction!} aria-label={t('modelFallbackRemove')} disabled={disabled} onClick={() => { onChange(fallbacks.filter((_, entryIndex) => entryIndex !== index)) }}>
        <IconCloseOutlineRegular size={14} />
      </button>
    </div>)}
    {fallbacks.length < MODEL_FALLBACK_MAX && <ModelPickerField
      model={undefined}
      fieldLabel={t('modelFallbackAdd')}
      defaultLabel={t('modelFallbackAdd')}
      onModelChange={choice => {
        if (choice === undefined) return
        onChange([...fallbacks, choice])
      }}
      loadModels={loadModels}
      disabled={disabled}
      t={t}
      filterModel={candidate => candidateAllowed(undefined, candidate)}
    />}
  </div>
}

/**
 * Decision-model configuration picker: the Member selects one of the
 * deployment-wide configurations (or none) instead of a raw route. The list
 * rides the same read-then-revalidate discipline as the model pickers — one
 * in-flight read while pending, a refused or failed read with no loaded rows
 * renders a retryable error instead of stranding the field on "loading". A
 * selection naming a configuration that no longer exists degrades to a
 * "missing configuration" trigger instead of failing the dialog.
 */
export function DecisionModelProfilePickerField({ value, onChange, loadDecisionModelProfiles, disabled, t }: {
  readonly value: AgentTeamDecisionModelProfileId | undefined
  readonly onChange: (choice: AgentTeamDecisionModelProfileId | undefined) => void
  readonly loadDecisionModelProfiles: TeamSidebarProps['loadDecisionModelProfiles']
  readonly disabled: boolean
  readonly t: TeamSidebarProps['t']
}) {
  const [profiles, setProfiles] = useState<readonly AgentTeamDecisionModelProfile[] | undefined>(undefined)
  const [profilesError, setProfilesError] = useState<string>()
  const [reloadToken, setReloadToken] = useState(0)
  const [open, setOpen] = useState(false)
  useEffect(() => {
    let mounted = true
    let pending: Promise<RemoteResult<AgentTeamDecisionModelProfilesView>>
    try {
      pending = loadDecisionModelProfiles()
    } catch (error) {
      // A synchronously refused read surfaces as the same retryable failure
      // an answered refusal gets; the field never sits on "loading" forever.
      setProfilesError(error instanceof Error ? error.message : String(error))
      return
    }
    void pending.then(
      (result) => {
        if (!mounted) return
        if (result.ok) {
          setProfiles(result.value.profiles)
          setProfilesError(undefined)
        } else {
          setProfilesError(result.error.message)
        }
      },
      (error: unknown) => {
        if (!mounted) return
        setProfilesError(error instanceof Error ? error.message : String(error))
      },
    )
    return () => { mounted = false }
  }, [loadDecisionModelProfiles, reloadToken])

  const selected = profiles?.find(profile => profile.id === value)
  const items: MenuEntry[] = [
    { id: '', label: t('agentDecisionModelNone') },
    ...(profiles ?? []).map(profile => ({ id: profile.id as string, label: profile.name })),
  ]
  const triggerLabel = value === undefined
    ? t('agentDecisionModelNone')
    : selected?.name ?? t('agentDecisionModelMissing')
  return <div className={createCss.field}>
    <span>{t('agentDecisionModel')}</span>
    {profiles === undefined && profilesError === undefined && <small className={css.editHint}>{t('decisionModelsLoading')}</small>}
    {profilesError !== undefined && (
      <p className={css.editHint}>
        <span role="alert">{t('decisionModelsLoadFailed', { message: profilesError })}</span>
        {' '}
        <Button
          size="sm"
          variant="outline"
          disabled={disabled}
          onClick={() => { setProfilesError(undefined); setReloadToken(token => token + 1) }}
        >
          {t('retry')}
        </Button>
      </p>
    )}
    {profiles !== undefined && (
      <Menu
        open={open}
        portal
        className={createCss.menuCap!}
        items={items}
        selectedId={value ?? ''}
        onSelect={key => {
          setOpen(false)
          onChange(key === '' ? undefined : key as AgentTeamDecisionModelProfileId)
        }}
        onClose={() => { setOpen(false) }}
        anchor={
          <button
            type="button"
            className={createCss.selectTrigger!}
            aria-label={t('agentDecisionModel')}
            aria-haspopup="menu"
            aria-expanded={open}
            disabled={disabled}
            onClick={() => { setOpen(value => !value) }}
          >
            <span className={createCss.selectValue}>{triggerLabel}</span>
            <span className={`${createCss.chevron!} ${open ? createCss.chevronOpen! : ''}`} aria-hidden><IconChevronDownOutlineRegular /></span>
          </button>
        }
      />
    )}
    {selected !== undefined && <small className={css.editHint}>{t('agentDecisionModelRoutes', { routes: selected.models.map(model => `${model.provider}/${model.model}`).join(' → ') })}</small>}
    {value !== undefined && selected === undefined && profiles !== undefined && (
      <small className={css.editHint} role="alert">{t('agentDecisionModelMissingHint')}</small>
    )}
    {profiles !== undefined && profiles.length === 0 && (
      <small className={css.editHint}>{t('agentDecisionModelEmptyHint')}</small>
    )}
    <small className={css.editHint}>{t('agentDecisionModelHint')}</small>
  </div>
}

/** At most this many daily windows one Member schedule may carry (the Host commit rule). */
export const MODEL_SCHEDULE_WINDOW_MAX = 6
const scheduleTimePattern = /^([01]\d|2[0-3]):[0-5]\d$/

/**
 * One schedule window under edit: minute-precision `HH:MM` strings in the
 * Team zone (UTC+8), the route the window demands, and the days the window is
 * effective on (the shared recurrence draft; `daily` sends no field). A
 * wholly untouched window is a blank line, not a configuration draft, and
 * drops out of the submitted schedule.
 */
export interface ModelScheduleWindowDraft {
  readonly start: string
  readonly end: string
  readonly selection: AgentTeamModelSelection | undefined
  readonly recurrence: RecurrenceDraft
}

export interface ModelScheduleDraft {
  readonly enabled: boolean
  readonly windows: readonly ModelScheduleWindowDraft[]
}

/** The stored schedule (or absent) as an editable draft. */
export function scheduleStoredDraft(stored: AgentTeamMemberModelSchedule | undefined): ModelScheduleDraft {
  if (stored === undefined) return { enabled: false, windows: [] }
  return { enabled: stored.enabled, windows: stored.windows.map(w => ({ start: w.start, end: w.end, selection: w.selection, recurrence: recurrenceStoredDraft(w.recurrence) })) }
}

/**
 * The ledger stores strict `HH:MM` (its schema regex has no room for a
 * single-digit hour), but a Human naturally types `9:00` — the editor accepts
 * the lenient shape and pads it to the stored form, so the Host never sees
 * what its own rule would refuse.
 */
function normalizeScheduleTimeText(text: string): string {
  const match = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(text.trim())
  return match === null ? text.trim() : `${match[1]!.padStart(2, '0')}:${match[2]!}`
}

/**
 * Complete, well-formed windows only: an incomplete row (missing bound, bad
 * format, equal bounds, no model, or incomplete recurrence parameters) never
 * reaches the ledger — the editor blocks submission while one exists, and the
 * normalization drops it as a second guard so a stale draft can't smuggle a
 * rejected commit. Lenient inputs (`9:00`, `2026-1-5`) pad to the stored
 * shapes first, so the Host-side strict patterns measure only what they
 * defined. A `daily` recurrence sends no field, keeping stored schedules
 * byte-identical under the dialog's JSON compare.
 */
export function normalizeScheduleDraft(draft: ModelScheduleDraft): AgentTeamMemberModelSchedule {
  const windows: AgentTeamModelScheduleWindow[] = []
  for (const w of draft.windows) {
    const start = normalizeScheduleTimeText(w.start)
    const end = normalizeScheduleTimeText(w.end)
    if (!scheduleTimePattern.test(start) || !scheduleTimePattern.test(end) || start === end) continue
    if (w.selection === undefined || recurrenceDraftInvalid(w.recurrence)) continue
    const recurrence = normalizeRecurrenceDraft(w.recurrence)
    windows.push({ start, end, selection: w.selection, ...(recurrence === undefined ? {} : { recurrence }) })
  }
  return { enabled: draft.enabled, windows }
}

/**
 * True while any touched window's time bounds or route are incomplete, or the
 * enabled schedule would carry no window at all. A row counts as complete
 * here once its times and model stand — its recurrence parameters are the
 * recurrence rule's business, so an everyDays row missing its interval
 * reports that rule, not this one.
 */
export function scheduleTimesInvalid(draft: ModelScheduleDraft): boolean {
  const complete = (w: ModelScheduleWindowDraft): boolean => {
    const start = normalizeScheduleTimeText(w.start)
    const end = normalizeScheduleTimeText(w.end)
    return scheduleTimePattern.test(start) && scheduleTimePattern.test(end) && start !== end && w.selection !== undefined
  }
  const partial = draft.windows.some(w => {
    if (w.start.trim() === '' && w.end.trim() === '' && w.selection === undefined && w.recurrence.kind === 'daily') return false
    return !complete(w)
  })
  return partial || (draft.enabled && !draft.windows.some(complete))
}

/** True while any touched window is incomplete or the enabled schedule would demand nothing. */
export function scheduleDraftInvalid(draft: ModelScheduleDraft): boolean {
  return scheduleTimesInvalid(draft) || anyRecurrenceInvalid(draft.windows)
}

/**
 * The time-interval model schedule editor: the enable switch, one row per
 * window (Team-zone start and end, the route the window demands through the
 * shared picker, and the days it is effective on through the shared
 * recurrence editor), and the applied-route line that shows what the
 * schedule currently overrides. The row order is the resolution
 * priority — the first covering window wins — and a window whose end is at
 * or before its start wraps past midnight. Every actual switch lands through
 * the agent's 重置 on the Host; this editor only writes the durable intent.
 */
export function ModelScheduleField({ draft, onChange, applied, loadModels, disabled, t }: {
  readonly draft: ModelScheduleDraft
  readonly onChange: (next: ModelScheduleDraft) => void
  /** The route the Host's schedule currently applies, or undefined when following the pin. */
  readonly applied: AgentTeamModelSelection | undefined
  readonly loadModels: TeamSidebarProps['loadModels']
  readonly disabled: boolean
  readonly t: TeamSidebarProps['t']
}) {
  const replaceAt = (index: number, patch: Partial<ModelScheduleWindowDraft>): void => {
    onChange({ ...draft, windows: draft.windows.map((window, entryIndex) => entryIndex === index ? { ...window, ...patch } : window) })
  }
  return <div className={createCss.field}>
    <span>{t('modelScheduleTitle')}</span>
    <small className={css.editHint}>{t('modelScheduleHint')}</small>
    <Checkbox checked={draft.enabled} onChange={next => { onChange({ ...draft, enabled: next }) }} disabled={disabled} label={t('modelScheduleEnable')} />
    {applied !== undefined && <small className={css.editHint}>{t('modelScheduleApplied', { route: `${applied.provider}/${applied.model}` })}</small>}
    {draft.windows.map((window, index) => <div key={index} className={createCss.scheduleEntry}>
      <div className={createCss.scheduleRow}>
        <label className={createCss.scheduleTime}>
          <span>{t('modelScheduleStart')}</span>
          <Input className={createCss.scheduleInput!} value={window.start} placeholder="09:00" inputMode="numeric" maxLength={5} aria-label={`${t('modelScheduleWindowLabel', { index: index + 1 })} ${t('modelScheduleStart')}`} onChange={event => replaceAt(index, { start: event.target.value })} disabled={disabled} />
        </label>
        <label className={createCss.scheduleTime}>
          <span>{t('modelScheduleEnd')}</span>
          <Input className={createCss.scheduleInput!} value={window.end} placeholder="18:00" inputMode="numeric" maxLength={5} aria-label={`${t('modelScheduleWindowLabel', { index: index + 1 })} ${t('modelScheduleEnd')}`} onChange={event => replaceAt(index, { end: event.target.value })} disabled={disabled} />
        </label>
        <ModelPickerField
          model={window.selection}
          fieldLabel={t('modelScheduleWindowLabel', { index: index + 1 })}
          // A window must demand a concrete route (the ledger refuses a
          // follow-default window), so the idle trigger reads as the missing
          // choice instead of the primary picker's legitimate "follow default".
          defaultLabel={t('modelSchedulePickModel')}
          onModelChange={choice => replaceAt(index, { selection: choice })}
          loadModels={loadModels}
          disabled={disabled}
          t={t}
        />
        <button type="button" className={createCss.fallbackAction!} aria-label={t('modelScheduleRemove', { index: index + 1 })} disabled={disabled} onClick={() => { onChange({ ...draft, windows: draft.windows.filter((_, entryIndex) => entryIndex !== index) }) }}>
          <IconCloseOutlineRegular size={14} />
        </button>
      </div>
      <RecurrenceField
        draft={window.recurrence}
        onChange={next => replaceAt(index, { recurrence: next })}
        windowLabel={t('modelScheduleWindowLabel', { index: index + 1 })}
        disabled={disabled}
        t={t}
      />
    </div>)}
    {draft.windows.length < MODEL_SCHEDULE_WINDOW_MAX && <Button variant="outline" className={createCss.scheduleAdd!} disabled={disabled} onClick={() => { onChange({ ...draft, windows: [...draft.windows, { start: '', end: '', selection: undefined, recurrence: { kind: 'daily' } }] }) }}>{t('modelScheduleAdd')}</Button>}
    {scheduleTimesInvalid(draft) && <p className={createCss.error} role="alert">{t('modelScheduleInvalidRule')}</p>}
    {anyRecurrenceInvalid(draft.windows) && <p className={createCss.error} role="alert">{t('recurrenceInvalidRule')}</p>}
  </div>
}

/** At most this many daily windows one Member stop schedule may carry (the Host commit rule). */
export const STOP_SCHEDULE_WINDOW_MAX = 6

/**
 * One stop schedule under edit: minute-precision `HH:MM` strings in the Team
 * zone (UTC+8) — a plain time span, no route — plus the days the window is
 * effective on (the shared recurrence draft; `daily` sends no field). A
 * wholly untouched window is a blank line, not a configuration draft, and
 * drops out of the submitted schedule.
 */
export interface StopScheduleWindowDraft {
  readonly start: string
  readonly end: string
  readonly recurrence: RecurrenceDraft
}

export interface StopScheduleDraft {
  readonly enabled: boolean
  readonly windows: readonly StopScheduleWindowDraft[]
}

/** The stored stop schedule (or absent) as an editable draft. */
export function stopScheduleStoredDraft(stored: AgentTeamMemberStopSchedule | undefined): StopScheduleDraft {
  if (stored === undefined) return { enabled: false, windows: [] }
  return { enabled: stored.enabled, windows: stored.windows.map(w => ({ start: w.start, end: w.end, recurrence: recurrenceStoredDraft(w.recurrence) })) }
}

/**
 * Complete, well-formed windows only: an incomplete row (missing bound, bad
 * format, equal bounds, or incomplete recurrence parameters) never reaches
 * the ledger — the editor blocks submission while one exists, and the
 * normalization drops it as a second guard so a stale draft can't smuggle a
 * rejected commit. A `daily` recurrence sends no field, keeping stored
 * schedules byte-identical under the dialog's JSON compare.
 */
export function normalizeStopScheduleDraft(draft: StopScheduleDraft): AgentTeamMemberStopSchedule {
  const windows: AgentTeamMemberStopWindow[] = []
  for (const w of draft.windows) {
    const start = normalizeScheduleTimeText(w.start)
    const end = normalizeScheduleTimeText(w.end)
    if (!scheduleTimePattern.test(start) || !scheduleTimePattern.test(end) || start === end) continue
    if (recurrenceDraftInvalid(w.recurrence)) continue
    const recurrence = normalizeRecurrenceDraft(w.recurrence)
    windows.push({ start, end, ...(recurrence === undefined ? {} : { recurrence }) })
  }
  return { enabled: draft.enabled, windows }
}

/**
 * True while any touched window's time bounds are incomplete, or the enabled
 * schedule would stop nothing. A row counts as complete here once its times
 * stand — its recurrence parameters are the recurrence rule's business.
 */
export function stopScheduleTimesInvalid(draft: StopScheduleDraft): boolean {
  const complete = (w: StopScheduleWindowDraft): boolean => {
    const start = normalizeScheduleTimeText(w.start)
    const end = normalizeScheduleTimeText(w.end)
    return scheduleTimePattern.test(start) && scheduleTimePattern.test(end) && start !== end
  }
  const partial = draft.windows.some(w => {
    if (w.start.trim() === '' && w.end.trim() === '' && w.recurrence.kind === 'daily') return false
    return !complete(w)
  })
  return partial || (draft.enabled && !draft.windows.some(complete))
}

/** True while any touched window is incomplete or the enabled schedule would stop nothing. */
export function stopScheduleDraftInvalid(draft: StopScheduleDraft): boolean {
  return stopScheduleTimesInvalid(draft) || anyRecurrenceInvalid(draft.windows)
}

/**
 * The stop-run schedule editor: the enable switch and one row per window
 * (Team-zone start and end only — no route — plus the days the window is
 * effective on through the shared recurrence editor). Inside a window the
 * Member must not run: the Host's stop-schedule monitor delivers the
 * half-an-hour wrap-up heads-up, the boundary-stop reminder, and the resume
 * notice with the ask-the-Manager instruction. This editor only writes the
 * durable intent.
 */
export function StopScheduleField({ draft, onChange, disabled, t }: {
  readonly draft: StopScheduleDraft
  readonly onChange: (next: StopScheduleDraft) => void
  readonly disabled: boolean
  readonly t: TeamSidebarProps['t']
}) {
  const replaceAt = (index: number, patch: Partial<StopScheduleWindowDraft>): void => {
    onChange({ ...draft, windows: draft.windows.map((window, entryIndex) => entryIndex === index ? { ...window, ...patch } : window) })
  }
  return <div className={createCss.field}>
    <span>{t('stopScheduleTitle')}</span>
    <small className={css.editHint}>{t('stopScheduleHint')}</small>
    <Checkbox checked={draft.enabled} onChange={next => { onChange({ ...draft, enabled: next }) }} disabled={disabled} label={t('stopScheduleEnable')} />
    {draft.windows.map((window, index) => <div key={index} className={createCss.scheduleRow}>
      <label className={createCss.scheduleTime}>
        <span>{t('stopScheduleStart')}</span>
        <Input className={createCss.scheduleInput!} value={window.start} placeholder="22:00" inputMode="numeric" maxLength={5} aria-label={`${t('stopScheduleWindowLabel', { index: index + 1 })} ${t('stopScheduleStart')}`} onChange={event => replaceAt(index, { start: event.target.value })} disabled={disabled} />
      </label>
      <label className={createCss.scheduleTime}>
        <span>{t('stopScheduleEnd')}</span>
        <Input className={createCss.scheduleInput!} value={window.end} placeholder="08:00" inputMode="numeric" maxLength={5} aria-label={`${t('stopScheduleWindowLabel', { index: index + 1 })} ${t('stopScheduleEnd')}`} onChange={event => replaceAt(index, { end: event.target.value })} disabled={disabled} />
      </label>
      <button type="button" className={createCss.fallbackAction!} aria-label={t('stopScheduleRemove', { index: index + 1 })} disabled={disabled} onClick={() => { onChange({ ...draft, windows: draft.windows.filter((_, entryIndex) => entryIndex !== index) }) }}>
        <IconCloseOutlineRegular size={14} />
      </button>
      <RecurrenceField
        draft={window.recurrence}
        onChange={next => replaceAt(index, { recurrence: next })}
        windowLabel={t('stopScheduleWindowLabel', { index: index + 1 })}
        disabled={disabled}
        t={t}
      />
    </div>)}
    {draft.windows.length < STOP_SCHEDULE_WINDOW_MAX && <Button variant="outline" className={createCss.scheduleAdd!} disabled={disabled} onClick={() => { onChange({ ...draft, windows: [...draft.windows, { start: '', end: '', recurrence: { kind: 'daily' } }] }) }}>{t('stopScheduleAdd')}</Button>}
    {stopScheduleTimesInvalid(draft) && <p className={createCss.error} role="alert">{t('stopScheduleInvalidRule')}</p>}
    {anyRecurrenceInvalid(draft.windows) && <p className={createCss.error} role="alert">{t('recurrenceInvalidRule')}</p>}
  </div>
}

/**
 * Parses the capability-score text shared by the edit dialog: empty means
 * "clear the rating back to unrated" (the `null` payload), a whole number
 * from 1 to 10 is a valid rating, and anything else parses to NaN — the
 * caller's invalid sentinel that blocks submission. The dialog omits the
 * field entirely when the text equals the stored rating, because omitted
 * keeps it (the Leader's `team_rate` writes the same field).
 */
export function parseCapabilityScore(text: string, stored: number | undefined): number | null | undefined {
  const trimmed = text.trim()
  if (trimmed === '') return null
  if (!/^\d+$/.test(trimmed)) return Number.NaN
  const parsed = Number(trimmed)
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 10) return Number.NaN
  return parsed === stored ? undefined : parsed
}

/**
 * Parses the context-window override text shared by the create and edit
 * forms: empty means "follow the route window" (an absent field), a whole
 * number at the 8192 floor is a valid override, and anything else parses to
 * NaN — the caller's invalid sentinel that blocks submission. NaN stays
 * typed as a number so the payload spread needs no extra narrowing.
 */
export function parseContextWindow(text: string): number | undefined {
  const trimmed = text.trim()
  if (trimmed.length === 0) return undefined
  if (!/^\d+$/.test(trimmed)) return Number.NaN
  const parsed = Number(trimmed)
  return Number.isSafeInteger(parsed) && parsed >= 8192 ? parsed : Number.NaN
}

/**
 * Parse one compaction-tier ratio override. Empty means "follow the
 * deployment default" (absent field); a number must sit in (0, 1] or the form
 * renders the invalid alert and stays unsubmitted.
 */
export function parseCompactionRatio(text: string): number | undefined {
  const trimmed = text.trim()
  if (trimmed.length === 0) return undefined
  if (!/^\d*\.?\d+$/.test(trimmed)) return Number.NaN
  const parsed = Number(trimmed)
  return parsed > 0 && parsed <= 1 ? parsed : Number.NaN
}

/**
 * The UTF-8 byte bound of one custom role paragraph. Mirrors the Host's
 * ledger commit rule, so this live counter agrees with the Host for CJK
 * prose too: the bytes the user sees are the bytes the commit measures.
 */
export const MEMBER_PROMPT_MAX_BYTES = 8192

const promptByteEncoder = new TextEncoder()

/** UTF-8 byte length of one paragraph — the measure the Host commit rule and this counter share. */
export function utf8ByteLength(text: string): number {
  return promptByteEncoder.encode(text).length
}

/** The shared paragraph field: one textarea plus the live UTF-8 byte counter (or its over-limit alert). */
function PromptParagraphField({ text, onTextChange, disabled, t }: {
  readonly text: string
  readonly onTextChange: (text: string) => void
  readonly disabled: boolean
  readonly t: TeamSidebarProps['t']
}) {
  const bytes = utf8ByteLength(text)
  const over = bytes > MEMBER_PROMPT_MAX_BYTES
  return <div className={createCss.field}>
    <textarea
      className={createCss.textArea!}
      rows={6}
      value={text}
      placeholder={t('promptPlaceholder')}
      aria-label={t('promptDialogTitle')}
      aria-invalid={over || undefined}
      data-modal-autofocus
      onChange={event => onTextChange(event.target.value)}
      disabled={disabled}
    />
    {over
      ? <p className={css.editHint} role="alert">{t('promptBytesOver', { count: bytes, limit: MEMBER_PROMPT_MAX_BYTES })}</p>
      : <small className={css.editHint}>{t('promptBytes', { count: bytes, limit: MEMBER_PROMPT_MAX_BYTES })}</small>}
  </div>
}

/**
 * Create-form staging of the custom role paragraph: the paragraph lives in
 * the create form's local state until the member-added commit — nothing
 * durable happens here, Apply hands the draft back and closes.
 */
function StagePromptDialog({ initialText, onApply, onClose, t }: {
  readonly initialText: string
  readonly onApply: (text: string) => void
  readonly onClose: () => void
  readonly t: TeamSidebarProps['t']
}) {
  const [text, setText] = useState(initialText)
  const over = utf8ByteLength(text) > MEMBER_PROMPT_MAX_BYTES
  return (
    <Modal
      open
      onClose={onClose}
      title={t('promptDialogTitle')}
      closeLabel={t('close')}
      contentClassName={createCss.dialogContent!}
      footer={<>
        <Button variant="outline" onClick={onClose}>{t('cancel')}</Button>
        <Button variant="primary" disabled={over} onClick={() => { onApply(text); onClose() }}>{t('promptApply')}</Button>
      </>}
    >
      <PromptParagraphField text={text} onTextChange={setText} disabled={false} t={t} />
    </Modal>
  )
}

/**
 * One row of the Prompt dialog's section list: the section's keep/drop toggle
 * beside its byte size, its in-window mapped-call count, and its inert marks.
 * Protected rows always speak "kept" and refuse drops; a stale residue row (a
 * stored drop the live assembly no longer knows) stays re-checkable to purge
 * the inert name, and once purged renders checked but disabled — there is no
 * live section left to drop. Prose-only rows carry the "no automatic signal"
 * badge; the long-unused badge marks a live, kept section whose mapped tools
 * saw no calls inside the usage window.
 */
function PromptSectionRow({ section, dropped, candidate, onToggle, disabled, t }: {
  readonly section: AgentTeamMemberPromptSectionEntry
  readonly dropped: boolean
  /** Zero mapped calls inside the usage window on a live, protected-free, kept section. */
  readonly candidate: boolean
  /** Receives the section name and the requested drop state (true = remove from the next assembly). */
  readonly onToggle: (name: string, drop: boolean) => void
  readonly disabled: boolean
  readonly t: TeamSidebarProps['t']
}) {
  return (
    <li className={createCss.sectionRow!} data-team-prompt-section={section.name}>
      {/* The checkbox speaks "kept": a live section renders checked, dropping
          unchecks it, and a purged stale residue stays checked but disabled. */}
      <Checkbox
        checked={section.isProtected || !dropped}
        disabled={disabled || section.isProtected || (section.stale && !dropped)}
        label={section.name}
        onChange={next => onToggle(section.name, !next)}
      />
      {section.chars !== undefined && <small className={css.editHint}>{t('promptSectionBytes', { count: section.chars })}</small>}
      {!section.proseOnly && section.usage !== undefined && <small className={css.editHint}>{t('promptSectionUsage', { count: section.usage })}</small>}
      {section.isProtected && <span className={createCss.badge!}>{t('promptSectionProtected')}</span>}
      {section.stale && <span className={createCss.badge!}>{t('promptSectionStale')}</span>}
      {!section.isProtected && !section.stale && section.proseOnly && <span className={createCss.badge!}>{t('promptSectionNoSignal')}</span>}
      {candidate && <span className={createCss.badge!}>{t('promptSectionUnused')}</span>}
    </li>
  )
}

/**
 * Durable edit of one Member's custom role paragraph: a fresh
 * memberPromptView read fills the textarea, the section list, and the
 * auto-prune switches, and the save commits one echo-complete member update —
 * absent-clears makes echoing the stored model/capabilities/context overrides
 * mandatory, and the other prompt subfields merge from the read plus the
 * section toggles instead of being replaced. The auto-prune confirm surface
 * (the Host's candidate list) commits through the same payload path, merging
 * the candidates into the drops. A non-enabled Member renders read-only, and
 * a Member without a live session renders no section list at all.
 */
function EditPromptDialog({ memberId, loadPromptView, curateMemberPrompt, updateMember, onCommitted, onClose, t }: {
  readonly memberId: AgentTeamMemberId
  readonly loadPromptView: TeamSidebarProps['loadPromptView']
  readonly curateMemberPrompt: TeamSidebarProps['curateMemberPrompt']
  readonly updateMember: TeamSidebarProps['updateMember']
  /** Receives the committed prompt profile (undefined = cleared) once the update lands. */
  readonly onCommitted: (prompt: AgentTeamMemberPromptProfile | undefined) => Promise<void> | void
  readonly onClose: () => void
  readonly t: TeamSidebarProps['t']
}) {
  const [view, setView] = useState<AgentTeamMemberPromptView>()
  const [loadError, setLoadError] = useState<string>()
  const [reloadToken, setReloadToken] = useState(0)
  const [text, setText] = useState('')
  const [drops, setDrops] = useState<readonly string[]>([])
  const [autoPrune, setAutoPrune] = useState(false)
  const [autoExecutePrune, setAutoExecutePrune] = useState(false)
  const [requirements, setRequirements] = useState('')
  const [curating, setCurating] = useState(false)
  const [curateError, setCurateError] = useState<string>()
  // The skills allow-list the dialog will save: seeded from the stored
  // capabilities (reference-equal until a curation backfill replaces it), so
  // an untouched dialog keeps echoing the stored capabilities verbatim.
  const [skillsAllow, setSkillsAllow] = useState<readonly string[]>()
  const curateAbortRef = useRef<AbortController | undefined>(undefined)
  useEffect(() => {
    let mounted = true
    setLoadError(undefined)
    loadPromptView({ memberId }).then(
      result => {
        if (!mounted) return
        if (result.ok) {
          setView(result.value)
          setText(result.value.prompt?.customPrompt ?? '')
          setDrops(result.value.prompt?.droppedSections ?? [])
          setAutoPrune(result.value.prompt?.autoPrune ?? false)
          setAutoExecutePrune(result.value.prompt?.autoExecutePrune ?? false)
          setSkillsAllow(result.value.capabilities?.skills?.allow)
        } else {
          setLoadError(result.error.message)
        }
      },
      (cause: unknown) => {
        if (!mounted) return
        setLoadError(cause instanceof Error ? cause.message : String(cause))
      },
    )
    return () => { mounted = false }
  }, [loadPromptView, memberId, reloadToken])
  // A closed or reloaded dialog must not keep an in-flight curation pass alive.
  useEffect(() => () => curateAbortRef.current?.abort(), [])
  // The profile this dialog's update will have committed, handed to
  // onCommitted after the Host confirms — the still-open editor dialog echoes
  // it instead of a row snapshot that may predate the commit.
  const committedRef = useRef<AgentTeamMemberPromptProfile | undefined>(undefined)
  const { saving, error, pendingRequest, save } = useEditDialogSave({
    save: updateMember,
    onCommitted: () => onCommitted(committedRef.current),
    onClose,
  })
  if (view === undefined) {
    return (
      <Modal
        open
        onClose={onClose}
        title={t('promptDialogTitle')}
        closeLabel={t('close')}
        contentClassName={createCss.dialogContent!}
        footer={<Button variant="outline" onClick={onClose}>{t('cancel')}</Button>}
      >
        {loadError === undefined
          ? <p className={createCss.state}>{t('promptLoading')}</p>
          : (
            <div className={createCss.failure}>
              <p className={createCss.error} role="alert">{t('promptLoadFailed', { message: loadError })}</p>
              <Button size="sm" variant="outline" onClick={() => setReloadToken(token => token + 1)}>{t('retry')}</Button>
            </div>
          )}
      </Modal>
    )
  }
  const stored = view.prompt
  const paragraph = text.trim() === '' ? undefined : text
  const over = utf8ByteLength(text) > MEMBER_PROMPT_MAX_BYTES
  const readonly = view.state !== 'enabled'
  const toggleDrop = (name: string, drop: boolean): void => {
    pendingRequest.current = undefined
    setDrops(current => drop ? [...current, name] : current.filter(existing => existing !== name))
  }
  // Propose-only backfill: a finished curation pass fills the form for the
  // Human's review and edits — nothing persists until the normal save path
  // runs. Existing drops survive (the proposal adds, never un-drops), and a
  // proposed drop is applied only for rows this dialog can render as
  // droppable (present and non-protected — the Host already filtered both,
  // but this dialog's section snapshot may lag the live assembly).
  const applyProposal = (proposal: AgentTeamCurateMemberPromptProposal): void => {
    pendingRequest.current = undefined
    if (proposal.droppedSectionNames !== undefined) {
      const droppable = new Set(view.sections?.filter(section => !section.isProtected).map(section => section.name) ?? [])
      const proposed = proposal.droppedSectionNames.filter(name => droppable.has(name))
      if (proposed.length > 0) setDrops(current => [...new Set([...current, ...proposed])].sort())
    }
    if (proposal.customPrompt !== undefined) setText(proposal.customPrompt)
    if (proposal.skillsAllow !== undefined) setSkillsAllow(proposal.skillsAllow)
  }
  const curate = (): void => {
    if (curating || saving || readonly) return
    const controller = new AbortController()
    curateAbortRef.current = controller
    setCurating(true)
    setCurateError(undefined)
    void curateMemberPrompt({ memberId: view.memberId, requirements }, controller.signal).then(
      result => {
        if (controller.signal.aborted) return
        curateAbortRef.current = undefined
        setCurating(false)
        if (result.ok) applyProposal(result.value.proposal)
        else setCurateError(result.error.message)
      },
      (cause: unknown) => {
        if (controller.signal.aborted) return
        curateAbortRef.current = undefined
        setCurating(false)
        setCurateError(cause instanceof Error ? cause.message : String(cause))
      },
    )
  }
  const stopCurating = (): void => {
    curateAbortRef.current?.abort()
    curateAbortRef.current = undefined
    setCurating(false)
  }
  // Merge, never replace: the stored profile's other subfields survive an
  // edit that only touches the paragraph, the toggled section list replaces
  // the stored drops (toggling everything back off stores an absent field),
  // the auto-prune switches echo from local state (an off switch clears a
  // stored on), and a profile left without any field stores as absent.
  const buildPrompt = (dropList: readonly string[]): AgentTeamMemberPromptProfile | undefined =>
    paragraph === undefined && stored === undefined && dropList.length === 0 && !autoPrune && !autoExecutePrune
      ? undefined
      : {
        ...(dropList.length === 0 ? {} : { droppedSections: dropList }),
        ...(paragraph === undefined ? {} : { customPrompt: paragraph }),
        ...(autoPrune ? { autoPrune: true } : {}),
        ...(autoExecutePrune ? { autoExecutePrune: true } : {}),
      }
  const mergedPrompt = buildPrompt(drops)
  const storedDrops = stored?.droppedSections ?? []
  const dropsChanged = drops.length !== storedDrops.length || drops.some(name => !storedDrops.includes(name))
  // Content compare (order included): the stored reference only matches while
  // the dialog never backfilled, so an equal-list check keeps idempotency.
  const storedSkillsAllow = view.capabilities?.skills?.allow
  const skillsAllowChanged = skillsAllow !== storedSkillsAllow
    && (skillsAllow ?? []).join('\u0000') !== (storedSkillsAllow ?? []).join('\u0000')
  const dirty = paragraph !== stored?.customPrompt || dropsChanged
    || autoPrune !== (stored?.autoPrune ?? false)
    || autoExecutePrune !== (stored?.autoExecutePrune ?? false)
    || skillsAllowChanged
  const commit = async (prompt: AgentTeamMemberPromptProfile | undefined): Promise<void> => {
    // A full-auto sweep can commit while this dialog stands open; the stale
    // local echo must never restore what the Host already dropped. Re-read
    // the stored drop list right before saving and merge it in — but as a
    // diff against this dialog's own open-time read: a name the Human
    // re-checked stays restored, a newly unchecked name stays dropped, and a
    // sweep that landed after the read stays dropped because the untouched
    // echo proposes neither. A plain union cannot tell a re-check from an
    // untouched stale row, and would silently undo the restore this dialog
    // exists to perform. A failed re-read saves the local list unchanged; the
    // update itself surfaces any real failure. The residual edge is two dialogs
    // open on the same member at once: each reconciles only against what it
    // saw, so they remain last-writer-wins — the inherent limit of a diff over
    // echo-complete reads.
    let reconciled = prompt
    if (prompt !== undefined) {
      const fresh = await loadPromptView({ memberId: view.memberId })
      if (fresh.ok) {
        const formDrops = prompt.droppedSections ?? []
        const removedByHuman = (stored?.droppedSections ?? []).filter(name => !formDrops.includes(name))
        const merged = [...new Set([...(fresh.value.prompt?.droppedSections ?? []), ...formDrops])]
          .filter(name => !removedByHuman.includes(name))
          .sort()
        if (merged.some(name => !formDrops.includes(name))) {
          reconciled = { ...prompt, droppedSections: merged }
          setDrops(merged)
        }
      }
    }
    const payload = {
      requestId: mintRequestId(),
      memberId: view.memberId,
      handle: view.handle,
      description: view.description,
      ...(reconciled === undefined ? {} : { prompt: reconciled }),
      // Echo the stored overrides: an absent field would clear them, and this
      // dialog edits the paragraph, the section list, the auto-prune switches,
      // and the curated skills allow-list only. A backfilled allow-list merges
      // over the stored capabilities — the other subfields (tools.allow)
      // survive untouched; an untouched list keeps the stored object itself.
      ...(view.model === undefined ? {} : { model: view.model }),
      ...(view.modelFallbacks === undefined || view.modelFallbacks.length === 0 ? {} : { modelFallbacks: view.modelFallbacks }),
      ...(skillsAllow === undefined || skillsAllow === storedSkillsAllow
        ? (view.capabilities === undefined ? {} : { capabilities: view.capabilities })
        : { capabilities: { ...view.capabilities, skills: { allow: skillsAllow } } }),
      ...(view.contextStartPolicy === undefined ? {} : { contextStartPolicy: view.contextStartPolicy }),
      ...(view.contextWindow === undefined ? {} : { contextWindow: view.contextWindow }),
    }
    const previous = pendingRequest.current
    const samePending = previous !== undefined && previous.memberId === payload.memberId
      && previous.handle === payload.handle && previous.description === payload.description
      && (previous.prompt === undefined) === (payload.prompt === undefined)
      && JSON.stringify(previous.prompt?.droppedSections ?? []) === JSON.stringify(payload.prompt?.droppedSections ?? [])
      && previous.prompt?.autoPrune === payload.prompt?.autoPrune
      && previous.prompt?.autoExecutePrune === payload.prompt?.autoExecutePrune
      && previous.prompt?.customPrompt === payload.prompt?.customPrompt
      && previous.model === payload.model && previous.capabilities === payload.capabilities
      && JSON.stringify(previous.modelFallbacks ?? []) === JSON.stringify(payload.modelFallbacks ?? [])
      && (previous.contextStartPolicy ?? undefined) === (payload.contextStartPolicy ?? undefined)
      && (previous.contextWindow ?? undefined) === (payload.contextWindow ?? undefined)
    committedRef.current = reconciled
    await save(samePending ? previous : payload)
  }
  const submit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (saving || readonly || over || !dirty) return
    void commit(mergedPrompt)
  }
  // The confirm surface commits the dialog's current profile with the Host's
  // candidate list merged into the drops (deduped, sorted) — the same
  // echo-complete shape as the save button, so no second commit path exists.
  // The upgrade additionally turns both auto-prune switches on in the
  // committed profile.
  const confirmPrune = (upgrade: boolean): void => {
    if (saving || readonly || over || view.pruneCandidates === undefined) return
    const merged = [...new Set([...drops, ...view.pruneCandidates])].sort()
    const base = buildPrompt(merged)
    // Unreachable: the candidate list is non-empty, so the built profile
    // always carries the merged drops.
    if (base === undefined) return
    void commit(upgrade ? { ...base, autoPrune: true, autoExecutePrune: true } : base)
  }
  return (
    <Modal
      open
      onClose={onClose}
      title={t('promptDialogTitle')}
      description={`@${view.handle}`}
      closeLabel={t('close')}
      contentClassName={createCss.dialogContent!}
      footer={<>
        <Button variant="outline" disabled={saving} onClick={onClose}>{t('cancel')}</Button>
        <Button type="submit" form="team-member-prompt-form" variant="primary" disabled={saving || readonly || over || !dirty}>{saving ? t('editSaving') : t('editSave')}</Button>
      </>}
    >
      <form id="team-member-prompt-form" className={createCss.form} onSubmit={event => { void submit(event) }}>
        {readonly && <p className={createCss.notice}>{t('promptReadonly')}</p>}
        <div className={createCss.field}>
          <span>{t('promptSectionsTitle')}</span>
          {view.sections === undefined
            ? <small className={css.editHint}>{t('promptSectionsUnavailable')}</small>
            : view.sections.length === 0
              ? <small className={css.editHint}>{t('promptSectionsEmpty')}</small>
              : (
                <ul className={createCss.sectionList!}>
                  {view.sections.map(section => (
                    <PromptSectionRow
                      key={section.name}
                      section={section}
                      dropped={drops.includes(section.name)}
                      candidate={section.usage === 0 && !section.proseOnly && !section.isProtected && !section.stale && !drops.includes(section.name)}
                      onToggle={toggleDrop}
                      disabled={saving || readonly}
                      t={t}
                    />
                  ))}
                </ul>
              )}
          {view.usagePartial === true && <small className={css.editHint}>{t('promptUsagePartial')}</small>}
          <small className={css.editHint}>{t('promptSectionsHint')}</small>
          {!readonly && view.pruneCandidates !== undefined && view.pruneCandidates.length > 0 && (
            <div className={createCss.prunePanel!} data-team-prompt-prune role="group" aria-label={t('promptPruneTitle')}>
              <span>{t('promptPruneTitle')}</span>
              <small className={css.editHint}>{t('promptPruneHint')}</small>
              <ul className={createCss.sectionList!}>
                {view.pruneCandidates.map(name => <li key={name}>{name}</li>)}
              </ul>
              <div className={createCss.pruneActions!}>
                <Button size="sm" variant="primary" disabled={saving || over} onClick={() => confirmPrune(false)}>{t('promptPruneConfirm')}</Button>
                <Button size="sm" variant="outline" disabled={saving || over} onClick={() => confirmPrune(true)}>{t('promptPruneConfirmAuto')}</Button>
              </div>
            </div>
          )}
        </div>
        {!readonly && (
          <div className={createCss.field} data-team-prompt-curate role="group" aria-label={t('promptCurateTitle')}>
            <span>{t('promptCurateTitle')}</span>
            <small className={css.editHint}>{t('promptCurateHint')}</small>
            <textarea
              className={createCss.textArea!}
              rows={3}
              value={requirements}
              placeholder={t('promptCuratePlaceholder')}
              aria-label={t('promptCurateRequirements')}
              onChange={event => { setRequirements(event.target.value); setCurateError(undefined) }}
              disabled={saving || curating}
            />
            <div className={createCss.pruneActions!}>
              <Button
                size="sm"
                variant="outline"
                disabled={saving || curating || requirements.trim() === '' || view.sections === undefined || view.sections.length === 0}
                onClick={curate}
              >
                {t('promptCurateButton')}
              </Button>
              {curating && <Button size="sm" variant="outline" onClick={stopCurating}>{t('promptCurateStop')}</Button>}
              {curating && <small className={css.editHint}>{t('promptCurateCurating')}</small>}
            </div>
            {curateError !== undefined && <p className={createCss.error} role="alert">{t('promptCurateFailed', { message: curateError })}</p>}
            {skillsAllow !== undefined && skillsAllow !== storedSkillsAllow && (
              <div className={createCss.prunePanel!} data-team-prompt-curate-skills role="group" aria-label={t('promptCurateSkills')}>
                <span>{t('promptCurateSkills')}</span>
                <small className={css.editHint}>{t('promptCurateSkillsHint')}</small>
                <ul className={createCss.sectionList!}>
                  {skillsAllow.map(name => <li key={name}>{name}</li>)}
                </ul>
                <div className={createCss.pruneActions!}>
                  <Button size="sm" variant="outline" disabled={saving} onClick={() => setSkillsAllow(storedSkillsAllow)}>{t('promptCurateSkillsRevert')}</Button>
                </div>
              </div>
            )}
          </div>
        )}
        <PromptParagraphField text={text} onTextChange={next => { pendingRequest.current = undefined; setText(next) }} disabled={saving || readonly} t={t} />
        <div className={createCss.field}>
          <Checkbox
            checked={autoPrune}
            disabled={saving || readonly}
            label={t('promptAutoPrune')}
            onChange={next => { pendingRequest.current = undefined; setAutoPrune(next); if (!next) setAutoExecutePrune(false) }}
          />
          <small className={css.editHint}>{t('promptAutoPruneHint')}</small>
          <Checkbox
            checked={autoExecutePrune}
            disabled={saving || readonly || !autoPrune}
            label={t('promptAutoExecutePrune')}
            onChange={next => { pendingRequest.current = undefined; setAutoExecutePrune(next) }}
          />
          <small className={css.editHint}>{t('promptAutoExecutePruneHint')}</small>
        </div>
        {error !== undefined && <p className={createCss.error} role="alert">{error}</p>}
      </form>
    </Modal>
  )
}

/**
 * One Prompt dialog behind both entry points: the create form stages a local
 * paragraph (`stage` mode — nothing durable until the member-added commit),
 * the editor commits a durable echo-complete member update (`edit` mode).
 */
export function MemberPromptDialog(props: {
  readonly t: TeamSidebarProps['t']
  readonly onClose: () => void
} & (
  | {
    readonly mode: 'stage'
    readonly initialText: string
    readonly onApply: (text: string) => void
  }
  | {
    readonly mode: 'edit'
    readonly memberId: AgentTeamMemberId
    readonly loadPromptView: TeamSidebarProps['loadPromptView']
    readonly curateMemberPrompt: TeamSidebarProps['curateMemberPrompt']
    readonly updateMember: TeamSidebarProps['updateMember']
    readonly onCommitted: (prompt: AgentTeamMemberPromptProfile | undefined) => Promise<void> | void
  }
)) {
  if (props.mode === 'stage') {
    return <StagePromptDialog initialText={props.initialText} onApply={props.onApply} onClose={props.onClose} t={props.t} />
  }
  return (
    <EditPromptDialog
      memberId={props.memberId}
      loadPromptView={props.loadPromptView}
      curateMemberPrompt={props.curateMemberPrompt}
      updateMember={props.updateMember}
      onCommitted={props.onCommitted}
      onClose={props.onClose}
      t={props.t}
    />
  )
}

/**
 * Shared task-start context block for the create and edit forms: one Menu
 * row choosing between the continue and fresh start policies plus a numeric
 * context-window override that can only narrow the route window. An empty
 * window input means "follow the route window" and maps to an absent field;
 * an unparsable one renders the invalid alert and keeps the form unsubmitted.
 */
export function ContextPickerField({ policy, onPolicyChange, windowText, onWindowTextChange, invalid, hintText, onHintTextChange, hintInvalid, forceText, onForceTextChange, forceInvalid, disabled, t }: {
  readonly policy: 'continue' | 'fresh'
  readonly onPolicyChange: (policy: 'continue' | 'fresh') => void
  readonly windowText: string
  readonly onWindowTextChange: (text: string) => void
  /** Renders the invalid-window alert in place of the hint line. */
  readonly invalid: boolean
  readonly hintText: string
  readonly onHintTextChange: (text: string) => void
  readonly hintInvalid: boolean
  readonly forceText: string
  readonly onForceTextChange: (text: string) => void
  readonly forceInvalid: boolean
  readonly disabled: boolean
  readonly t: TeamSidebarProps['t']
}) {
  const [open, setPolicyOpen] = useState(false)
  const items: MenuEntry[] = [
    { id: 'continue', label: t('contextPolicyContinue') },
    { id: 'fresh', label: t('contextPolicyFresh') },
  ]
  const triggerLabel = policy === 'fresh' ? t('contextPolicyFresh') : t('contextPolicyContinue')
  return <div className={createCss.field}>
    <span>{t('memberContextPolicy')}</span>
    <Menu
      open={open}
      portal
      className={createCss.menuCap!}
      items={items}
      selectedId={policy}
      onSelect={key => {
        setPolicyOpen(false)
        if (key === 'continue' || key === 'fresh') onPolicyChange(key)
      }}
      onClose={() => { setPolicyOpen(false) }}
      anchor={
        <button
          type="button"
          className={createCss.selectTrigger!}
          aria-label={t('memberContextPolicy')}
          aria-haspopup="menu"
          aria-expanded={open}
          disabled={disabled}
          onClick={() => { setPolicyOpen(value => !value) }}
        >
          <span className={createCss.selectValue}>{triggerLabel}</span>
          <span className={`${createCss.chevron!} ${open ? createCss.chevronOpen! : ''}`} aria-hidden><IconChevronDownOutlineRegular /></span>
        </button>
      }
    />
    <small className={css.editHint}>{t('memberContextPolicyHint')}</small>
    <span>{t('memberContextWindow')}</span>
    <Input
      className={createCss.input!}
      type="number"
      min={8192}
      step={1}
      value={windowText}
      placeholder={t('contextWindowPlaceholder')}
      aria-label={t('memberContextWindow')}
      aria-invalid={invalid || undefined}
      onChange={event => onWindowTextChange(event.target.value)}
      disabled={disabled}
    />
    {invalid
      ? <p className={css.editHint} role="alert">{t('contextWindowInvalid')}</p>
      : <small className={css.editHint}>{t('memberContextWindowHint')}</small>}
    <span>{t('memberCompactionHintRatio')}</span>
    <Input
      className={createCss.input!}
      type="number"
      min={0.05}
      max={1}
      step={0.05}
      value={hintText}
      placeholder={t('compactionHintRatioPlaceholder')}
      aria-label={t('memberCompactionHintRatio')}
      aria-invalid={hintInvalid || undefined}
      onChange={event => onHintTextChange(event.target.value)}
      disabled={disabled}
    />
    {hintInvalid
      ? <p className={css.editHint} role="alert">{t('compactionHintRatioInvalid')}</p>
      : <small className={css.editHint}>{t('memberCompactionHintRatioHint')}</small>}
    <span>{t('memberForcedCompactionRatio')}</span>
    <Input
      className={createCss.input!}
      type="number"
      min={0.05}
      max={1}
      step={0.05}
      value={forceText}
      placeholder={t('forcedCompactionRatioPlaceholder')}
      aria-label={t('memberForcedCompactionRatio')}
      aria-invalid={forceInvalid || undefined}
      onChange={event => onForceTextChange(event.target.value)}
      disabled={disabled}
    />
    {forceInvalid
      ? <p className={css.editHint} role="alert">{t('forcedCompactionRatioInvalid')}</p>
      : <small className={css.editHint}>{t('memberForcedCompactionRatioHint')}</small>}
  </div>
}

/**
 * Agent editor: handle, description, per-Member model selection, the
 * Decision-model configuration choice, and the task-start context control
 * commit through one durable update. Channel membership is managed from the
 * Channel side, not here.
 */
export function AgentEditorDialog({ status, updateMember, loadPromptView, curateMemberPrompt, loadModels, loadDecisionModelProfiles, onCommitted, onClose, t }: {
  readonly status: AgentTeamClientMemberStatus
  readonly updateMember: TeamSidebarProps['updateMember']
  readonly loadPromptView: TeamSidebarProps['loadPromptView']
  readonly curateMemberPrompt: TeamSidebarProps['curateMemberPrompt']
  readonly loadModels: TeamSidebarProps['loadModels']
  readonly loadDecisionModelProfiles: TeamSidebarProps['loadDecisionModelProfiles']
  readonly onCommitted: () => Promise<void> | void
  readonly onClose: () => void
  readonly t: TeamSidebarProps['t']
}) {
  const memberId = status.member.memberId
  const [handle, setHandle] = useState(status.member.handle)
  const [description, setDescription] = useState(status.member.description)
  const [model, setModel] = useState<AgentTeamModelSelection | undefined>(status.member.model)
  const [compressionModel, setCompressionModel] = useState<AgentTeamModelSelection | undefined>(status.member.compressionModel)
  const [decisionModel, setDecisionModel] = useState<AgentTeamDecisionModelProfileId | undefined>(status.member.decisionModel)
  const [fallbacks, setFallbacks] = useState<readonly AgentTeamModelSelection[]>(status.member.modelFallbacks ?? [])
  const [leader, setLeader] = useState(status.member.leader === true)
  const [promptOpen, setPromptOpen] = useState(false)
  // The profile the Prompt dialog last committed, kept separate from the row
  // snapshot: between the dialog's durable commit and the next roster
  // refresh, `status` still holds the older profile and echoing it would
  // silently revert the paragraph. Undefined means the dialog has not run.
  const [promptEcho, setPromptEcho] = useState<{ readonly prompt: AgentTeamMemberPromptProfile | undefined }>()
  const [policy, setPolicy] = useState<'continue' | 'fresh'>(status.member.contextStartPolicy ?? 'continue')
  const [windowText, setWindowText] = useState(status.member.contextWindow === undefined ? '' : String(status.member.contextWindow))
  const [hintText, setHintText] = useState(status.member.compactionHintRatio === undefined ? '' : String(status.member.compactionHintRatio))
  const [forceText, setForceText] = useState(status.member.forcedCompactionRatio === undefined ? '' : String(status.member.forcedCompactionRatio))
  const [schedule, setSchedule] = useState<ModelScheduleDraft>(() => scheduleStoredDraft(status.member.modelSchedule))
  const [stopSchedule, setStopSchedule] = useState<StopScheduleDraft>(() => stopScheduleStoredDraft(status.member.stopSchedule))
  const [capabilityText, setCapabilityText] = useState(status.member.capabilityScore === undefined ? '' : String(status.member.capabilityScore))
  const [autoAssessment, setAutoAssessment] = useState(status.member.autoCapabilityAssessment === true)
  const { saving, error, pendingRequest, save } = useEditDialogSave({
    save: updateMember,
    onCommitted,
    onClose,
  })
  const storedLeader = status.member.leader === true
  const parsedWindow = parseContextWindow(windowText)
  const windowInvalid = Number.isNaN(parsedWindow)
  const parsedHint = parseCompactionRatio(hintText)
  const hintInvalid = Number.isNaN(parsedHint)
  const parsedForce = parseCompactionRatio(forceText)
  const forceInvalid = Number.isNaN(parsedForce)
  const scheduleInvalid = scheduleDraftInvalid(schedule)
  const schedulePayload = normalizeScheduleDraft(schedule)
  const scheduleChanged = JSON.stringify(schedulePayload) !== JSON.stringify(status.member.modelSchedule ?? { enabled: false, windows: [] })
  // A stored schedule must always be echoed (absent-clears); an absent one
  // is only sent once the draft actually differs from nothing.
  const scheduleSend = status.member.modelSchedule !== undefined || scheduleChanged
  const stopScheduleInvalid = stopScheduleDraftInvalid(stopSchedule)
  const stopSchedulePayload = normalizeStopScheduleDraft(stopSchedule)
  const stopScheduleChanged = JSON.stringify(stopSchedulePayload) !== JSON.stringify(status.member.stopSchedule ?? { enabled: false, windows: [] })
  const stopScheduleSend = status.member.stopSchedule !== undefined || stopScheduleChanged
  const storedCapability = status.member.capabilityScore
  const capabilityParsed = parseCapabilityScore(capabilityText, storedCapability)
  const capabilityInvalid = Number.isNaN(capabilityParsed)
  // undefined means the text equals the stored rating: omitted keeps it, so
  // an edit that never touched the rating cannot disturb the Leader's writes.
  const capabilitySend = capabilityParsed === undefined
    ? {}
    : capabilityParsed === null
      ? (storedCapability === undefined ? {} : { capabilityScore: null })
      : { capabilityScore: capabilityParsed }
  const capabilityChanged = 'capabilityScore' in capabilitySend
  const autoAssessmentChanged = autoAssessment !== (status.member.autoCapabilityAssessment === true)
  const dirty = handle.trim() !== status.member.handle || description.trim() !== status.member.description
    || !sameModel(model, status.member.model) || !sameModel(compressionModel, status.member.compressionModel) || decisionModel !== status.member.decisionModel || leader !== storedLeader
    || policy !== (status.member.contextStartPolicy ?? 'continue') || parsedWindow !== status.member.contextWindow
    || parsedHint !== status.member.compactionHintRatio || parsedForce !== status.member.forcedCompactionRatio
    || JSON.stringify(fallbacks) !== JSON.stringify(status.member.modelFallbacks ?? [])
    || scheduleChanged
    || stopScheduleChanged
    || capabilityChanged || autoAssessmentChanged
  const submit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const normalizedHandle = handle.trim()
    const normalizedDescription = description.trim()
    if (saving || !dirty || normalizedHandle.length === 0 || windowInvalid || hintInvalid || forceInvalid || scheduleInvalid || stopScheduleInvalid || capabilityInvalid) return
    const payload = {
      memberId,
      handle: normalizedHandle,
      description: normalizedDescription,
      ...(model === undefined ? {} : { model }),
      ...(compressionModel === undefined ? {} : { compressionModel }),
      ...(decisionModel === undefined ? {} : { decisionModel }),
      // The editor owns the backup list: an emptied list clears the pin
      // (absent-clears, like `model`), a non-empty one rides in order.
      ...(fallbacks.length === 0 ? {} : { modelFallbacks: fallbacks }),
      ...(scheduleSend ? { modelSchedule: schedulePayload } : {}),
      ...(stopScheduleSend ? { stopSchedule: stopSchedulePayload } : {}),
      ...capabilitySend,
      ...(autoAssessmentChanged ? { autoCapabilityAssessment: autoAssessment } : {}),
      // The editor owns no capabilities UI, but an absent field would clear a
      // Remote-written override; echo the stored intent through the edit.
      ...(status.member.capabilities === undefined ? {} : { capabilities: status.member.capabilities }),
      // Same echo for the prompt profile: the Prompt dialog commits its own
      // durable edit and hands back the committed profile, so this editor
      // echoes the newer of that commit and the row snapshot — an edit never
      // clears the paragraph by omission.
      ...(promptEcho !== undefined
        ? (promptEcho.prompt === undefined ? {} : { prompt: promptEcho.prompt })
        : (status.member.prompt === undefined ? {} : { prompt: status.member.prompt })),
      // The policy is only sent when fresh: under absent-clears, omitting it
      // both clears a stored fresh policy and keeps an absent one when the
      // picker reads continue. An empty window input means the same for the
      // override.
      ...(policy === 'fresh' ? { contextStartPolicy: policy } : {}),
      ...(parsedWindow === undefined ? {} : { contextWindow: parsedWindow }),
      ...(parsedHint === undefined ? {} : { compactionHintRatio: parsedHint }),
      ...(parsedForce === undefined ? {} : { forcedCompactionRatio: parsedForce }),
      // Absent keeps the stored designation on the Host, so the edit always
      // echoes this checkbox rather than clearing it by omission.
      leader,
    }
    const samePending = pendingRequest.current !== undefined && pendingRequest.current.memberId === payload.memberId
      && pendingRequest.current.handle === payload.handle && pendingRequest.current.description === payload.description
      && sameModel(pendingRequest.current.model, model)
      && sameModel(pendingRequest.current.compressionModel, compressionModel)
      && (pendingRequest.current.decisionModel ?? undefined) === (decisionModel ?? undefined)
      && JSON.stringify(pendingRequest.current.modelFallbacks ?? []) === JSON.stringify(fallbacks)
      && (pendingRequest.current.contextStartPolicy ?? 'continue') === policy
      && pendingRequest.current.contextWindow === parsedWindow
      && pendingRequest.current.compactionHintRatio === parsedHint
      && pendingRequest.current.forcedCompactionRatio === parsedForce
      && (pendingRequest.current.leader ?? false) === leader
      && JSON.stringify(pendingRequest.current.modelSchedule ?? null) === JSON.stringify(scheduleSend ? schedulePayload : null)
      && JSON.stringify(pendingRequest.current.stopSchedule ?? null) === JSON.stringify(stopScheduleSend ? stopSchedulePayload : null)
      && (pendingRequest.current.capabilityScore ?? undefined) === (capabilitySend as { capabilityScore?: number | null }).capabilityScore
      && (pendingRequest.current.autoCapabilityAssessment ?? undefined) === (autoAssessmentChanged ? autoAssessment : undefined)
    const request: AgentTeamUpdateMemberRequest = samePending ? pendingRequest.current! : {
      requestId: mintRequestId(),
      ...payload,
    }
    await save(request)
  }

  return (
    <Modal
      open
      onClose={onClose}
      title={t('editAgent')}
      description={`@${status.member.handle}`}
      closeLabel={t('close')}
      className={createCss.dialogWide!}
      contentClassName={createCss.dialogContent!}
      footer={<><Button variant="outline" disabled={saving} onClick={onClose}>{t('cancel')}</Button><Button type="submit" form="team-agent-edit-form" variant="primary" disabled={saving || !dirty || handle.trim().length === 0 || windowInvalid || scheduleInvalid || stopScheduleInvalid || capabilityInvalid}>{saving ? t('editSaving') : t('editSave')}</Button></>}
    >
      <form id="team-agent-edit-form" className={createCss.form} onSubmit={event => { void submit(event) }}>
        <label className={createCss.field}>
          <span>{t('agentName')}</span>
          <Input className={createCss.input!} value={handle} onChange={event => { setHandle(event.target.value); pendingRequest.current = undefined }} disabled={saving} autoFocus />
        </label>
        <label className={createCss.field}>
          <span>{t('agentDescription')}{t('optionalSuffix')}</span>
          <Input className={createCss.input!} value={description} placeholder={t('agentDescriptionPlaceholder')} onChange={event => { setDescription(event.target.value); pendingRequest.current = undefined }} disabled={saving} />
        </label>
        <ModelPickerField model={model} onModelChange={choice => { pendingRequest.current = undefined; setModel(choice) }} loadModels={loadModels} disabled={saving} t={t} />
        <ModelPickerField model={compressionModel} onModelChange={choice => { pendingRequest.current = undefined; setCompressionModel(choice) }} loadModels={loadModels} disabled={saving} t={t} fieldLabel={t('agentCompressionModel')} defaultLabel={t('agentCompressionModelFollowDefault')} />
        <DecisionModelProfilePickerField value={decisionModel} onChange={choice => { pendingRequest.current = undefined; setDecisionModel(choice) }} loadDecisionModelProfiles={loadDecisionModelProfiles} disabled={saving} t={t} />
        <ModelFallbackPickerField fallbacks={fallbacks} onChange={next => { pendingRequest.current = undefined; setFallbacks(next) }} primary={model} loadModels={loadModels} disabled={saving} t={t} />
        <ModelScheduleField
          draft={schedule}
          onChange={next => { pendingRequest.current = undefined; setSchedule(next) }}
          applied={status.member.scheduledModel}
          loadModels={loadModels}
          disabled={saving}
          t={t}
        />
        <StopScheduleField
          draft={stopSchedule}
          onChange={next => { pendingRequest.current = undefined; setStopSchedule(next) }}
          disabled={saving}
          t={t}
        />
        <ContextPickerField
          policy={policy}
          onPolicyChange={next => { pendingRequest.current = undefined; setPolicy(next) }}
          windowText={windowText}
          onWindowTextChange={text => { pendingRequest.current = undefined; setWindowText(text) }}
          invalid={windowInvalid}
          hintText={hintText}
          onHintTextChange={text => { pendingRequest.current = undefined; setHintText(text) }}
          hintInvalid={hintInvalid}
          forceText={forceText}
          onForceTextChange={text => { pendingRequest.current = undefined; setForceText(text) }}
          forceInvalid={forceInvalid}
          disabled={saving}
          t={t}
        />
        <div className={createCss.field}>
          <span>{t('memberPrompt')}</span>
          <Button variant="outline" disabled={saving} onClick={() => { setPromptOpen(true) }}>{t('memberPromptEdit')}</Button>
          <small className={css.editHint}>{t('memberPromptHint')}</small>
        </div>
        <Checkbox checked={leader} onChange={next => { pendingRequest.current = undefined; setLeader(next) }} disabled={saving} label={t('memberLeader')} title={t('memberLeaderHint')} />
        <label className={createCss.field}>
          <span>{t('memberCapability')}</span>
          <Input
            className={createCss.input!}
            value={capabilityText}
            placeholder={t('memberCapabilityPlaceholder')}
            inputMode="numeric"
            onChange={event => { pendingRequest.current = undefined; setCapabilityText(event.target.value) }}
            disabled={saving}
          />
          <small className={css.editHint}>{t('memberCapabilityHint')}</small>
        </label>
        {leader && <Checkbox checked={autoAssessment} onChange={next => { pendingRequest.current = undefined; setAutoAssessment(next) }} disabled={saving} label={t('memberCapabilityAuto')} title={t('memberCapabilityAutoHint')} />}
        {capabilityInvalid && <p className={createCss.error} role="alert">{t('memberCapabilityInvalid')}</p>}
        {error !== undefined && <p className={createCss.error} role="alert">{error}</p>}
      </form>
      {promptOpen && (
        <MemberPromptDialog
          mode="edit"
          memberId={memberId}
          loadPromptView={loadPromptView}
          curateMemberPrompt={curateMemberPrompt}
          updateMember={updateMember}
          onCommitted={prompt => {
            setPromptEcho({ prompt })
            // The dialog's durable commit supersedes any failed editor retry
            // request still held for idempotent replay — replaying it would
            // carry the pre-commit prompt echo.
            pendingRequest.current = undefined
            return onCommitted()
          }}
          onClose={() => { setPromptOpen(false) }}
          t={t}
        />
      )}
    </Modal>
  )
}

export function sameModel(left: AgentTeamModelSelection | undefined, right: AgentTeamModelSelection | undefined): boolean {
  if (left === undefined && right === undefined) return true
  if (left === undefined || right === undefined) return false
  return left.provider === right.provider && left.model === right.model && left.reasoningEffort === right.reasoningEffort
}
