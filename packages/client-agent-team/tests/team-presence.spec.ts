/**
 * The row diagnostic is the only place the Client says why an unavailable
 * Member is unavailable; the restart affordance now covers every unavailable
 * state (including a transition the Host could not finish — its recovery read
 * completes the swap). The verdict here is projection-derived and pure, so it
 * is pinned in this file; `team-mode-agents.client.spec.tsx` covers the row
 * menu that consumes it, and the artifact path a refusal carries is asserted
 * below.
 */
import { describe, expect, it } from 'vitest'
import type { AgentTeamClientMemberStatus, AgentTeamMemberDiagnostic, AgentTeamMemberWorkStatus } from '@grantyuan/dsh-crew/types'
import { zh } from '../src/client/locales.ts'
import type { TeamSidebarProps } from '../src/client/slots.ts'
import { diagnosticText, memberWorkStatus, presenceLabel } from '../src/client/TeamPresenceDot.tsx'

const t = ((key: keyof typeof zh, params?: Record<string, string | number>) => {
  let value: string = zh[key]
  for (const [name, replacement] of Object.entries(params ?? {})) value = value.replace(`{${name}}`, String(replacement))
  return value
}) as TeamSidebarProps['t']

/** An unavailable Member carrying only the diagnostic facts these verdicts read. */
function unavailable(diagnostic?: AgentTeamMemberDiagnostic): AgentTeamClientMemberStatus {
  return { presence: 'unavailable', ...(diagnostic === undefined ? {} : { diagnostic }) } as unknown as AgentTeamClientMemberStatus
}

/** A Member carrying the presence and declared work status these verdicts read. */
function statusWith(presence: AgentTeamClientMemberStatus['presence'], workStatus?: AgentTeamMemberWorkStatus): AgentTeamClientMemberStatus {
  return { presence, member: { workStatus } } as unknown as AgentTeamClientMemberStatus
}

describe('Member row diagnostics', () => {
  it('renders the refused artifact path beside the reason', () => {
    const refused = unavailable({
      class: 'session-refused',
      detail: 'cannot safely transform unclassified message source',
      location: { kind: 'jsonl', path: '/tmp/sessions/x/session.v0.jsonl.zstd' },
    })
    expect(diagnosticText(refused)).toBe('cannot safely transform unclassified message source (/tmp/sessions/x/session.v0.jsonl.zstd)')
    expect(diagnosticText(unavailable({ class: 'runtime', detail: 'boom' }))).toBe('boom')
    expect(diagnosticText(unavailable())).toBe('')
  })

  it('labels an unavailable Member with the reason, not a bare state', () => {
    expect(presenceLabel(unavailable(), t)).toBe('不可用')
    expect(presenceLabel(unavailable({ class: 'session-refused', detail: 'refused' }), t)).toBe('不可用: refused')
  })
})

describe('Member status labels', () => {
  it('labels a live Member with its work status, matching the row chip', () => {
    expect(presenceLabel(statusWith('available'), t)).toBe('空闲')
    expect(presenceLabel(statusWith('available', 'busy'), t)).toBe('专注')
    expect(presenceLabel(statusWith('available', 'waiting'), t)).toBe('等待反馈')
    expect(presenceLabel(statusWith('available', 'free'), t)).toBe('下班')
    expect(presenceLabel(statusWith('working'), t)).toBe('工作中')
    expect(presenceLabel(statusWith('working', 'idle'), t)).toBe('工作中')
  })

  it('labels an error Member with the error state', () => {
    expect(presenceLabel(statusWith('error'), t)).toBe('错误')
  })

  it('appends the diagnostic to the work-status label', () => {
    const busy = { ...statusWith('available', 'busy'), diagnostic: { class: 'runtime', detail: 'boom' } } as AgentTeamClientMemberStatus
    expect(presenceLabel(busy, t)).toBe('专注: boom')
  })

  it('lets a live turn override the declared work status', () => {
    expect(memberWorkStatus('working', 'idle')).toBe('working')
    expect(memberWorkStatus('available', 'busy')).toBe('busy')
    expect(memberWorkStatus('available', undefined)).toBe('idle')
  })
})
