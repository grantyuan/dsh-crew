import { useEffect, useState } from 'react'
import { IconChevronDownOutlineRegular, IconFolderOpenRegular, IconInfoOutlineRegular, Menu, type MenuEntry } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { WorkspaceId } from '@deepseek-ai/dsh-api-workspace-controller/client'
import css from './sidebar.module.css'

/** One selectable Workspace, in the order the Workspace list already carries. */
export interface TeamWorkspaceChoice {
  readonly workspaceId: WorkspaceId
  readonly title: string
  readonly path: string
  readonly sessionIds: readonly string[]
  readonly createdAt: string
  readonly updatedAt: string
}

/**
 * The single-line Workspace selector that scopes the Team sidebar.
 *
 * The sections below it — Channels and Agents — belong to exactly one
 * Workspace, so a flat list of every Workspace above them states a global
 * scope over local content. Collapsing that list into one selector makes the
 * sidebar read as "you are in X, and here is X's content", and returns the
 * rows a low-frequency switch was holding. Nothing is hidden by the collapse:
 * Workspace rows carry no unread mark of their own, and the cross-Workspace
 * Tasks and Message Center cards stand above the selector — destinations that
 * outlive this scope, which is why they stay outside its reach.
 *
 * The trigger is a field rather than a row: the line that states where the
 * reader is must not read as the first entry of the Channels list below it,
 * and its accessible name states the Workspace it is showing, because that
 * value is otherwise unavailable to a reader who cannot see the field. The
 * menu is the only way to switch Workspaces, so it takes focus on open and
 * hands it back to the trigger on Escape.
 */
export function TeamWorkspaceSelector({ workspaces, selectedId, current, onSelect, t }: {
  readonly workspaces: readonly TeamWorkspaceChoice[]
  readonly selectedId: WorkspaceId | undefined
  /** The Team center shows the selected Workspace's overview (no Channel is open). */
  readonly current: boolean
  readonly onSelect: (workspaceId: WorkspaceId) => void
  readonly t: (key: 'empty' | 'workspaceSelectorWithValue' | 'workspaceInfo' | 'workspaceInfoWithValue'
    | 'workspaceInfoName' | 'workspaceInfoId' | 'workspaceInfoPath' | 'workspaceInfoSessions'
    | 'workspaceInfoSession' | 'workspaceInfoCreated' | 'workspaceInfoUpdated' | 'workspaceInfoNone',
  params?: { title?: string; count?: number }) => string
}) {
  const [open, setOpen] = useState(false)
  const [infoOpen, setInfoOpen] = useState(false)
  // A portaled Menu list is laid out `visibility: hidden` and placed by the
  // primitive's own layout effect, so its `autoFocus` effect runs one render
  // too early: `focus()` on a hidden row is a no-op. The menu would then open
  // with focus still on the trigger, and the primitive's arrow keys — which
  // index from `document.activeElement` — stay dead, leaving a keyboard reader
  // no way to reach another Workspace. Focusing the opened row once the list is
  // on screen restores what `autoFocus` is for; it does nothing when focus is
  // already inside the list.
  useEffect(() => {
    if (!open) return
    const frame = requestAnimationFrame(() => {
      // Portaled lists are children of the portal target, and the list this
      // open mounted is the last of them.
      const lists = document.querySelectorAll<HTMLElement>('body > [role="menu"]')
      const list = lists[lists.length - 1]
      if (list === undefined || list.contains(document.activeElement)) return
      list.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus()
    })
    return () => { cancelAnimationFrame(frame) }
  }, [open])
  const selected = workspaces.find(workspace => workspace.workspaceId === selectedId)
  // Nothing to state — no Workspace, or a selection the list no longer carries —
  // so the browser says that in the selector's own seat instead of a dead field.
  if (selected === undefined) return <p className={css.emptyState}>{t('empty')}</p>
  const items: MenuEntry[] = workspaces.map(workspace => ({
    id: workspace.workspaceId,
    label: workspace.title,
  }))
  const infoEntry = (id: string, label: string, value: string): MenuEntry => ({
    id,
    disabled: true,
    label: <span className={css.workspaceInfoRow}>
      <span className={css.workspaceInfoLabel}>{label}</span>
      <span className={css.workspaceInfoValue}>{value}</span>
    </span>,
  })
  const infoItems: MenuEntry[] = [
    { type: 'label', id: 'workspace-info-heading', text: t('workspaceInfo') },
    infoEntry('workspace-name', t('workspaceInfoName'), selected.title),
    infoEntry('workspace-id', t('workspaceInfoId'), selected.workspaceId),
    infoEntry('workspace-path', t('workspaceInfoPath'), selected.path),
    { type: 'separator', id: 'workspace-sessions-separator' },
    { type: 'label', id: 'workspace-sessions-heading', text: t('workspaceInfoSessions', { count: selected.sessionIds.length }) },
    ...(selected.sessionIds.length === 0
      ? [infoEntry('workspace-no-sessions', t('workspaceInfoSessions', { count: 0 }), t('workspaceInfoNone'))]
      : selected.sessionIds.map((sessionId, index) => infoEntry(`workspace-session-${index}`, t('workspaceInfoSession'), sessionId))),
    { type: 'separator', id: 'workspace-times-separator' },
    infoEntry('workspace-created', t('workspaceInfoCreated'), selected.createdAt || t('workspaceInfoNone')),
    infoEntry('workspace-updated', t('workspaceInfoUpdated'), selected.updatedAt || t('workspaceInfoNone')),
  ]
  return (
    <div className={css.workspaceSelectorRow}>
      <Menu
        open={open}
        portal
        autoFocus
        className={css.workspaceMenu}
        items={items}
        selectedIds={[selected.workspaceId]}
        onSelect={id => { setOpen(false); onSelect(id as WorkspaceId) }}
        onClose={() => { setOpen(false) }}
        anchor={(
          <button
            type="button"
            className={css.workspaceTrigger}
            data-team-workspace-trigger
            aria-label={t('workspaceSelectorWithValue', { title: selected.title })}
            aria-haspopup="menu"
            aria-expanded={open}
            aria-current={current ? 'page' : undefined}
            title={`${selected.title} · ${selected.path}`}
            onClick={() => { setOpen(value => !value) }}
          >
            <span className={css.workspaceIcon} aria-hidden="true"><IconFolderOpenRegular size={16} /></span>
            <span className={css.workspaceValue}>{selected.title}</span>
            <span className={`${css.workspaceChevron!} ${open ? css.workspaceChevronOpen! : ''}`} aria-hidden="true"><IconChevronDownOutlineRegular /></span>
          </button>
        )}
      />
      <Menu
        open={infoOpen}
        portal
        align="end"
        items={infoItems}
        listClassName={css.workspaceInfoMenu}
        onClose={() => { setInfoOpen(false) }}
        anchor={(
          <button
            type="button"
            className={css.workspaceInfoButton}
            aria-label={t('workspaceInfoWithValue', { title: selected.title })}
            aria-haspopup="menu"
            aria-expanded={infoOpen}
            title={t('workspaceInfo')}
            onClick={() => { setInfoOpen(value => !value) }}
          >
            <span aria-hidden="true"><IconInfoOutlineRegular size={16} /></span>
          </button>
        )}
      />
    </div>
  )
}
