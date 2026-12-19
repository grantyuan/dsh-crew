import { useEffect, useState } from 'react'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {
  AgentTeamDecisionModelProfile,
  AgentTeamDecisionModelProfileId,
  AgentTeamDecisionModelProfileInput,
  AgentTeamDecisionModelProfilesView,
  AgentTeamModelSelection,
} from '@grantyuan/dsh-crew/types'
import { Button, IconChevronUpOutlineRegular, IconCloseOutlineRegular, Input, Modal } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { ModelPickerField } from './TeamMemberEditor.tsx'
import type { TeamSidebarProps } from './slots.ts'
import createCss from './create.module.css'
import css from './human-settings.module.css'

/**
 * The standalone Decision-models settings page: one section of its own that
 * manages the deployment-wide decision-model configurations — the
 * connection-style configs (a name plus an ordered route list) that Members
 * select in their agent settings and that `team_decide` falls back to.
 *
 * The page owns no durable fact: every edit (add, edit, remove, default
 * switch) commits the COMPLETE list plus the default through the one
 * `setDecisionModelProfiles` remote, so the Host always receives a whole
 * draft and the page always re-reads the post-reconcile view after a save.
 */

/** At most this many ordered routes one configuration may carry — the primary plus four failover candidates; mirrors the Host commit rule. */
const DECISION_PROFILE_MODEL_MAX = 5

export interface DecisionModelSettingsInjected {
  /** Read the whole configuration list plus the default; throws with the Host's own reason when refused. */
  loadProfiles: () => Promise<AgentTeamDecisionModelProfilesView>
  /** Commit the complete draft in one write; resolves with the post-reconcile view. */
  saveProfiles: (draft: {
    profiles: readonly AgentTeamDecisionModelProfileInput[]
    defaultProfileId?: AgentTeamDecisionModelProfileId | null
  }) => Promise<AgentTeamDecisionModelProfilesView>
  /** Host model catalog for the configuration's model rows; session-independent. */
  loadModels: TeamSidebarProps['loadModels']
}

export type DecisionModelSettingsProps = PropsRuntime<'settings.section'> & PropsLocale<'team'> & DecisionModelSettingsInjected

/** One configuration under edit in the dialog: an absent id marks a new configuration. */
interface ProfileDraft {
  readonly id?: AgentTeamDecisionModelProfileId
  name: string
  models: readonly AgentTeamModelSelection[]
}

/** The ordered route chain as display text: `provider/model`, failover candidates behind arrows. */
function modelChainText(models: readonly AgentTeamModelSelection[]): string {
  return models.map(model => `${model.provider}/${model.model}`).join(' → ')
}

export function DecisionModelSettingsSection(props: DecisionModelSettingsProps) {
  const { t } = props
  // Undefined means the first read has not landed; the draft states (dialog,
  // delete confirm) stay separate so a background refresh never clobbers an
  // open editor.
  const [view, setView] = useState<AgentTeamDecisionModelProfilesView | undefined>(undefined)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [reloadToken, setReloadToken] = useState(0)
  const [saving, setSaving] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const [dialog, setDialog] = useState<ProfileDraft | undefined>(undefined)
  const [deleting, setDeleting] = useState<AgentTeamDecisionModelProfile | undefined>(undefined)

  useEffect(() => {
    let alive = true
    setLoadError(null)
    props.loadProfiles().then(loaded => {
      if (alive) { setView(loaded); setLoadError(null) }
    }).catch(error => {
      if (alive) setLoadError(error instanceof Error ? error.message : String(error))
    })
    return () => { alive = false }
  }, [props.loadProfiles, reloadToken])

  /** Commit the complete list in one write; a failed write keeps the page on the loaded view and reports the Host's reason. */
  const commit = async (profiles: readonly AgentTeamDecisionModelProfileInput[], defaultProfileId: AgentTeamDecisionModelProfileId | null): Promise<boolean> => {
    if (saving) return false
    setSaving(true)
    setNotice(null)
    try {
      const saved = await props.saveProfiles({ profiles, defaultProfileId })
      setView(saved)
      return true
    } catch (error) {
      setNotice(t('decisionModelsSaveFailed', { message: error instanceof Error ? error.message : String(error) }))
      return false
    } finally {
      setSaving(false)
    }
  }

  const draftToInput = (draft: ProfileDraft): AgentTeamDecisionModelProfileInput => ({
    ...(draft.id === undefined ? {} : { id: draft.id }),
    name: draft.name.trim(),
    models: draft.models,
  })

  // The dialog's save: an id-less draft appends a new configuration, a
  // present id replaces the kept one; the default rides along unchanged.
  const submitDialog = async (): Promise<void> => {
    if (dialog === undefined || view === undefined || saving) return
    const name = dialog.name.trim()
    if (name === '' || dialog.models.length === 0) return
    const replaced = view.profiles.map(profile =>
      profile.id === dialog.id ? draftToInput(dialog) : { id: profile.id, name: profile.name, models: profile.models })
    const profiles = dialog.id === undefined ? [...replaced, draftToInput(dialog)] : replaced
    const done = await commit(profiles, view.defaultProfileId ?? null)
    if (done) setDialog(undefined)
  }

  // The delete confirm: removing the default also clears it — a configuration
  // the page no longer keeps cannot stay the deployment-wide fallback.
  const confirmDelete = async (): Promise<void> => {
    if (deleting === undefined || view === undefined || saving) return
    const profiles = view.profiles
      .filter(profile => profile.id !== deleting.id)
      .map(profile => ({ id: profile.id, name: profile.name, models: profile.models }))
    const done = await commit(profiles, view.defaultProfileId === deleting.id ? null : view.defaultProfileId ?? null)
    if (done) setDeleting(undefined)
  }

  const setDefault = async (profile: AgentTeamDecisionModelProfile): Promise<void> => {
    if (view === undefined || saving) return
    await commit(view.profiles.map(p => ({ id: p.id, name: p.name, models: p.models })), profile.id)
  }

  const dialogInvalid = dialog === undefined || dialog.name.trim() === '' || dialog.models.length === 0

  return (
    <div className={css.section}>
      <h2 className={css.heading}>{t('decisionModelsTitle')}</h2>
      <p className={css.intro}>{t('decisionModelsIntro')}</p>
      <div className={css.rows}>
        {loadError !== null ? (
          <div className={css.row}>
            <div className={css.rowText}>
              <p className={css.notice} role="alert">{t('decisionModelsLoadFailed', { message: loadError })}</p>
            </div>
            <div className={css.controls}>
              <Button variant="outline" onClick={() => { setReloadToken(token => token + 1) }}>{t('retry')}</Button>
            </div>
          </div>
        ) : view === undefined ? (
          <div className={css.row}>
            <div className={css.rowText}>
              <p className={css.state} role="status">{t('decisionModelsLoading')}</p>
            </div>
          </div>
        ) : (
          <>
            {view.profiles.length === 0 && (
              <div className={css.row}>
                <div className={css.rowText}>
                  <div className={css.title}>{t('decisionModelsEmptyTitle')}</div>
                  <div className={css.desc}>{t('decisionModelsEmptyHint')}</div>
                </div>
                <div className={css.controls}>
                  <Button variant="primary" onClick={() => { setDialog({ name: '', models: [] }) }}>{t('decisionModelsAdd')}</Button>
                </div>
              </div>
            )}
            {view.profiles.map(profile => {
              const isDefault = view.defaultProfileId === profile.id
              return (
                <div key={profile.id} className={`${css.row} ${css.decisionRow}`} data-decision-profile={profile.id}>
                  <div className={css.rowText}>
                    <div className={css.title}>
                      {profile.name}
                      {isDefault && <span className={createCss.badge!}>{t('decisionProfileDefaultBadge')}</span>}
                    </div>
                    <div className={css.desc}>{modelChainText(profile.models)}</div>
                  </div>
                  <div className={css.controls}>
                    <Button variant="outline" disabled={saving} onClick={() => { setDialog({ id: profile.id, name: profile.name, models: profile.models }) }}>{t('decisionProfileEdit')}</Button>
                    <Button variant="outline" disabled={saving || isDefault} onClick={() => { void setDefault(profile) }}>{t('decisionProfileSetDefault')}</Button>
                    <Button variant="outline" disabled={saving} onClick={() => { setDeleting(profile) }}>{t('decisionProfileDelete')}</Button>
                  </div>
                </div>
              )
            })}
            {view.profiles.length > 0 && (
              <div className={css.row}>
                <div className={css.controls}>
                  <Button variant="primary" disabled={saving} onClick={() => { setDialog({ name: '', models: [] }) }}>{t('decisionModelsAdd')}</Button>
                </div>
              </div>
            )}
          </>
        )}
      </div>
      {notice !== null && <p className={css.notice} role="alert">{notice}</p>}
      {dialog !== undefined && (
        <Modal
          open
          onClose={() => { if (!saving) setDialog(undefined) }}
          title={dialog.id === undefined ? t('decisionProfileCreateTitle') : t('decisionProfileEditTitle')}
          closeLabel={t('close')}
          contentClassName={createCss.dialogContent!}
          footer={<>
            <Button variant="outline" disabled={saving} onClick={() => { setDialog(undefined) }}>{t('cancel')}</Button>
            <Button variant="primary" disabled={saving || dialogInvalid} onClick={() => { void submitDialog() }}>{t('decisionProfileSave')}</Button>
          </>}
        >
          <div className={createCss.field}>
            <span>{t('decisionProfileName')}</span>
            <Input
              className={createCss.input!}
              value={dialog.name}
              placeholder={t('decisionProfileNamePlaceholder')}
              aria-label={t('decisionProfileName')}
              maxLength={64}
              disabled={saving}
              autoFocus
              onChange={event => { setDialog({ ...dialog, name: event.target.value }) }}
            />
            <small className={css.desc}>{t('decisionProfileNameHint')}</small>
          </div>
          <div className={createCss.field}>
            <span>{t('decisionProfileModels')}</span>
            <small className={css.desc}>{t('decisionProfileModelsHint')}</small>
            {dialog.models.map((model, index) => (
              <div key={index} className={createCss.fallbackRow}>
                <ModelPickerField
                  model={model}
                  fieldLabel={t('decisionProfileModelLabel', { index: index + 1 })}
                  defaultLabel={t('decisionProfilePickModel')}
                  onModelChange={choice => {
                    // The picker's leading "unset" row removes the route here,
                    // the same absent-clears discipline as the fallback rows.
                    setDialog({
                      ...dialog,
                      models: choice === undefined
                        ? dialog.models.filter((_, entryIndex) => entryIndex !== index)
                        : dialog.models.map((entry, entryIndex) => entryIndex === index ? choice : entry),
                    })
                  }}
                  loadModels={props.loadModels}
                  disabled={saving}
                  t={t}
                />
                <button
                  type="button"
                  className={createCss.fallbackAction!}
                  aria-label={t('decisionProfileMoveUp', { index: index + 1 })}
                  disabled={saving || index === 0}
                  onClick={() => {
                    const next = [...dialog.models]
                    const [moved] = next.splice(index, 1)
                    next.splice(index - 1, 0, moved!)
                    setDialog({ ...dialog, models: next })
                  }}
                >
                  <IconChevronUpOutlineRegular size={14} />
                </button>
                <button
                  type="button"
                  className={createCss.fallbackAction!}
                  aria-label={t('decisionProfileRemoveModel', { index: index + 1 })}
                  disabled={saving}
                  onClick={() => { setDialog({ ...dialog, models: dialog.models.filter((_, entryIndex) => entryIndex !== index) }) }}
                >
                  <IconCloseOutlineRegular size={14} />
                </button>
              </div>
            ))}
            {dialog.models.length < DECISION_PROFILE_MODEL_MAX && (
              <ModelPickerField
                model={undefined}
                fieldLabel={t('decisionProfileAddModel')}
                defaultLabel={t('decisionProfileAddModel')}
                onModelChange={choice => {
                  if (choice === undefined) return
                  setDialog({ ...dialog, models: [...dialog.models, choice] })
                }}
                loadModels={props.loadModels}
                disabled={saving}
                t={t}
              />
            )}
            {dialog.models.length === 0 && <small className={css.notice} role="status">{t('decisionProfileModelsEmptyHint')}</small>}
          </div>
        </Modal>
      )}
      {deleting !== undefined && (
        <Modal
          open
          onClose={() => { if (!saving) setDeleting(undefined) }}
          title={t('decisionProfileDeleteTitle', { name: deleting.name })}
          closeLabel={t('close')}
          contentClassName={createCss.dialogContent!}
          footer={<>
            <Button variant="outline" disabled={saving} onClick={() => { setDeleting(undefined) }}>{t('cancel')}</Button>
            <Button variant="primary" disabled={saving} onClick={() => { void confirmDelete() }}>{saving ? t('humanSettingsSaving') : t('decisionProfileDeleteConfirm')}</Button>
          </>}
        >
          <p className={css.desc}>{t('decisionProfileDeleteNotice', { name: deleting.name })}</p>
          <p className={css.desc}>{t('decisionProfileDeleteMembers')}</p>
        </Modal>
      )}
    </div>
  )
}