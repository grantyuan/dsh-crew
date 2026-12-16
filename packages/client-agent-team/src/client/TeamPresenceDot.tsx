import { Tooltip } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { AgentTeamClientMemberStatus, AgentTeamMemberWorkStatus } from '@grantyuan/dsh-crew/types'
import type { TeamSidebarProps } from './slots.ts'
import { TeamStateDot } from './TeamStateDot.tsx'
import type { TeamStateDotState } from './TeamStateDot.tsx'
import css from './presence.module.css'

/**
 * The Member's work-status value for the row: a live turn (`presence: 'working'`)
 * overrides the declared state, and the derived `monitoring` flag (idle but
 * supervising a live child) overrides the declared idle/waiting state — both
 * exactly as the work-status chip does. Both the avatar badge label and the
 * chip read this, so the two surfaces cannot drift.
 */
export function memberWorkStatus(
  presence: AgentTeamClientMemberStatus['presence'],
  workStatus: AgentTeamMemberWorkStatus | undefined,
  monitoring?: boolean,
): AgentTeamMemberWorkStatus | 'monitoring' {
  if (presence === 'working') return 'working'
  if (monitoring === true) return 'monitoring'
  return workStatus ?? 'idle'
}

/** The human label for a work-status value, mirroring the chip's key scheme. */
export function workStatusLabel(workStatus: AgentTeamMemberWorkStatus | 'monitoring', t: TeamSidebarProps['t']): string {
  return t(`workStatus${workStatus.charAt(0).toUpperCase()}${workStatus.slice(1)}` as 'workStatusIdle')
}

export function presenceLabel(status: AgentTeamClientMemberStatus, t: TeamSidebarProps['t']): string {
  const label = status.presence === 'available' || status.presence === 'working'
    ? workStatusLabel(memberWorkStatus(status.presence, status.member.workStatus, status.monitoring), t)
    : status.presence === 'error' ? t('statusError') : t('statusUnavailable')
  return status.diagnostic === undefined ? label : `${label}: ${diagnosticText(status)}`
}

/** One line of human-readable diagnostic text: the reason, plus the refused artifact path when one was reported. */
export function diagnosticText(status: Pick<AgentTeamClientMemberStatus, 'diagnostic'>): string {
  const diagnostic = status.diagnostic
  if (diagnostic === undefined) return ''
  return diagnostic.location === undefined ? diagnostic.detail : `${diagnostic.detail} (${diagnostic.location.path})`
}

/** Shared presence → indicator mapping for dots and avatar badges. */
export function presenceDotState(presence: AgentTeamClientMemberStatus['presence']): TeamStateDotState {
  return presence === 'available' ? 'done' : presence === 'working' ? 'ongoing' : presence === 'error' ? 'error' : 'quiet'
}

export function TeamPresenceDot({ status, t }: {
  readonly status: AgentTeamClientMemberStatus
  readonly t: TeamSidebarProps['t']
}) {
  const label = presenceLabel(status, t)
  return (
    <Tooltip label={label} delayMs={300}>
      <span className={css.target} role="img" aria-label={label}>
        <TeamStateDot state={presenceDotState(status.presence)} />
      </span>
    </Tooltip>
  )
}
