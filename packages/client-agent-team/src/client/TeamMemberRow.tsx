import { Button } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { AgentTeamClientMemberStatus } from '@grantyuan/dsh-crew/types'
import type { TeamSidebarProps } from './slots.ts'
import { TeamMemberAvatar } from './TeamMemberAvatar.tsx'
import { memberWorkStatus, workStatusLabel } from './TeamPresenceDot.tsx'
import css from './member-row.module.css'

/** One membership action: what it says and which Member it acts on. */
export interface TeamMemberAction {
  readonly label: string
  readonly onSelect: () => void
  readonly disabled?: boolean
}

/**
 * The one place a Member's identity is drawn: the presence-bearing avatar plus
 * the handle over its description. Read-only rosters, the rosters with a
 * membership action, and the sidebar Agent list all render this, so identity,
 * tone and truncation cannot drift between surfaces that show the same person.
 *
 * A fragment, not a row: each surface owns its own row element, hit target and
 * grid, and places this identity in that grid's first two tracks. The handle
 * spelling is the surface's call — rosters address Members the way the
 * composer does (`@handle`), the sidebar names them as the directory does.
 */
export function TeamMemberIdentity({ status, name, className, t }: {
  readonly status: AgentTeamClientMemberStatus
  /** Handle spelling for this surface; defaults to the mention form. */
  readonly name?: string | undefined
  /** Surface-local copy hook (sidebar line heights, dialog density). */
  readonly className?: string | undefined
  readonly t: TeamSidebarProps['t']
}) {
  return <>
    <TeamMemberAvatar status={status} t={t} />
    <span className={className === undefined ? css.copy : `${css.copy} ${className}`}>
      <span className={css.handle}>
        <strong>{name ?? `@${status.member.handle.replace(/^@/, '')}`}{status.member.leader === true && <small className={css.leader}>{t('leaderBadge')}</small>}</strong>
        <WorkStatusChip member={status.member} presence={status.presence} monitoring={status.monitoring} t={t} />
        {status.member.freeRequest !== undefined && <FreeRequestMarker name={status.member.handle.replace(/^@/, '')} t={t} />}
      </span>
      <small>{status.member.description}</small>
    </span>
  </>
}

/**
 * The pending free request, as the handle line's trailing marker beside the
 * work-status chip. The pending mark is the Host's durable fact — the row
 * reads it off the projection, never from a local write — so the marker
 * appears and clears only when the workspace wake refreshes the roster.
 */
function FreeRequestMarker({ name, t }: {
  readonly name: string
  readonly t: TeamSidebarProps['t']
}) {
  return <small className={css.freeRequest} title={t('freeRequestPending')} aria-label={t('freeRequestPendingAria', { name })}>{t('freeRequestPending')}</small>
}

/**
 * The Member's work status, as the handle line's trailing chip. The label keys
 * mirror AgentTeamMemberWorkStatus; the chip inherits the leader chip's
 * geometry and is muted for free, accented for busy.
 *
 * The declared `workStatus` only becomes `working` when a Human or Leader
 * message lands (Host-managed), so automatic wakes — queue delivery, schedule
 * start, Host kick — would leave a running Member showing 空闲. While the Host
 * projection reports a live turn (`presence: 'working'`), it overlays the
 * declared state; otherwise the chip shows what the Member declared.
 */
function WorkStatusChip({ member, presence, monitoring, t }: {
  readonly member: AgentTeamClientMemberStatus['member']
  readonly presence: AgentTeamClientMemberStatus['presence']
  readonly monitoring: AgentTeamClientMemberStatus['monitoring']
  readonly t: TeamSidebarProps['t']
}) {
  const status = memberWorkStatus(presence, member.workStatus, monitoring)
  return <small className={css.workStatus} data-status={status}>{workStatusLabel(status, t)}</small>
}

/**
 * The one roster row: identity, an optional membership action, and the row's
 * own failure line. The action is the row's only chrome, so the eye lands on
 * the handle first and on the action second. A read-only roster omits it and
 * the trailing track collapses, handing its width back to the description.
 */
export function TeamMemberRow({ status, action, error, className, t }: {
  readonly status: AgentTeamClientMemberStatus
  readonly action?: TeamMemberAction | undefined
  /** Transport failure for this row's last mutation, announced in place. */
  readonly error?: string | undefined
  /** Surface-local hook (dialog, sidebar, footer) for its own row rules. */
  readonly className?: string | undefined
  readonly t: TeamSidebarProps['t']
}) {
  return <div className={className === undefined ? css.row : `${css.row} ${className}`} data-team-member-row>
    <TeamMemberIdentity status={status} t={t} />
    {action !== undefined && <Button size="sm" variant="outline" className={css.action} disabled={action.disabled === true} onClick={action.onSelect}>{action.label}</Button>}
    {error !== undefined && <p className={css.error} role="alert">{error}</p>}
  </div>
}
