import { useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import type {
  AgentTeamChannelRef,
  AgentTeamMemberId,
  AgentTeamThreadRef,
} from '@grantyuan/dsh-crew/types'
import type { WorkspaceId } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { TeamSidebarTabTitleProps } from './slots.ts'
import type { TeamKey } from './locales.ts'
import type { TeamTabTarget } from './team-tab-types.ts'
import { teamTabTargetOf, TEAM_CHANNEL_KIND, TEAM_MESSAGES_KIND, TEAM_SESSION_HISTORY_KIND, TEAM_THREAD_KIND } from './team-tab-types.ts'

/**
 * A tab chip's live title: what the tab IS, named by its content.
 *
 * The registry captures a static title per kind at open time, so every open
 * Channel read 「频道」 and every Thread read 「Thread」 — several tabs of the
 * same kind became indistinguishable. The title seat lets each kind name
 * itself: this component resolves the address (or params) the tab opened
 * with into a content name and shows it; until a name resolves — or when one
 * cannot — the chip keeps the registry's static title.
 *
 * The resolution is one read per identity, cached for the Client context: a
 * renamed Channel or a re-opened Thread costs at most the next open. Titles
 * are not subscribed live, matching the registry's capture-at-open contract.
 */

/** One resolved identity: locale-free text plus the suffix key it still needs. */
interface ResolvedTabTitle {
  /** Display text that does not depend on the language (Channel name, Thread gist, Member handle). */
  readonly identity: string
  /** Set when the chip text still reads 「identity · <suffix>」 in the current language. */
  readonly suffixKey?: TeamKey
}

/** Resolved identity per tab identity key; module-level so it survives Session changes and remounts. */
const resolvedTitles = new Map<string, ResolvedTabTitle>()

function channelTitleKey(workspaceId: string, channelRef: AgentTeamChannelRef): string {
  return `channel:${workspaceId}:${channelRef}`
}

function threadTitleKey(workspaceId: string, threadRef: AgentTeamThreadRef): string {
  return `thread:${workspaceId}:${threadRef}`
}

function memberTitleKey(memberId: AgentTeamMemberId): string {
  return `member:${memberId}`
}

/** Resolve one tab target into its locale-free identity; undefined when the read fails or the fact is gone. */
async function resolveTabTitle(
  target: TeamTabTarget,
  remotes: Pick<TeamSidebarTabTitleProps, 'loadChannels' | 'resolveThreadRefs' | 'loadMembers'>,
): Promise<ResolvedTabTitle | undefined> {
  switch (target.kind) {
    case TEAM_CHANNEL_KIND: {
      const result = await remotes.loadChannels({ workspaceId: target.workspaceId, channelRef: target.channelRef, includeActivities: false, limit: 1 })
      if (!result.ok) return undefined
      const channel = result.value.channels.find(item => item.channelRef === target.channelRef)
      return channel === undefined ? undefined : { identity: `# ${channel.name}` }
    }
    case TEAM_THREAD_KIND: {
      const result = await remotes.resolveThreadRefs({ workspaceId: target.workspaceId, threadRefs: [target.threadRef] })
      if (!result.ok) return undefined
      const resolved = result.value.resolved[0]
      if (resolved === undefined) return undefined
      const number = resolved.taskNumber === undefined ? '' : `#${resolved.taskNumber} `
      return { identity: `${number}${resolved.title}` }
    }
    case TEAM_MESSAGES_KIND: {
      if (target.memberId === undefined) return undefined
      return memberTitle(target.memberId, target.workspaceId, remotes, 'messagesTitle')
    }
    case TEAM_SESSION_HISTORY_KIND: {
      return memberTitle(target.memberId, target.workspaceId, remotes, 'historyTab')
    }
    default:
      return undefined
  }
}

async function memberTitle(
  memberId: AgentTeamMemberId,
  workspaceId: WorkspaceId | undefined,
  remotes: Pick<TeamSidebarTabTitleProps, 'loadMembers'>,
  suffixKey: TeamKey,
): Promise<ResolvedTabTitle | undefined> {
  const result = await remotes.loadMembers(workspaceId === undefined ? {} : { workspaceId })
  if (!result.ok) return undefined
  const status = result.value.find(item => item.member.memberId === memberId)
  return status === undefined ? undefined : { identity: status.member.handle, suffixKey }
}

/**
 * The chip title for one Team tab occurrence.
 * @param props - the title seat's kit plus the three resolution reads.
 * @returns the resolved content name, or the registry's static title until it resolves.
 */
export function TeamSidebarTabTitle(props: TeamSidebarTabTitleProps): ReactNode {
  const { useTabInfo, t } = props
  const { tab } = useTabInfo()
  const [resolved, setResolved] = useState<ResolvedTabTitle | undefined>(() => {
    const target = teamTabTargetOf({ kind: tab.kind, address: tab.contentId, params: tab.navigation.params })
    const key = target === undefined ? undefined : titleKeyOf(target)
    return key === undefined ? undefined : resolvedTitles.get(key)
  })

  useEffect(() => {
    const target = teamTabTargetOf({ kind: tab.kind, address: tab.contentId, params: tab.navigation.params })
    if (target === undefined) return
    const key = titleKeyOf(target)
    if (key === undefined) return
    const cached = resolvedTitles.get(key)
    if (cached !== undefined) {
      setResolved(cached)
      return
    }
    let cancelled = false
    void (async () => {
      try {
        const resolved = await resolveTabTitle(target, props)
        if (cancelled || resolved === undefined) return
        resolvedTitles.set(key, resolved)
        setResolved(resolved)
      } catch {
        // A failed chip name keeps the static title; the body below owns the error surface.
      }
    })()
    return () => { cancelled = true }
    // One mount per tab occurrence: kind, address and params never change while the chip lives.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab.kind, tab.contentId, tab.navigation.params])

  if (resolved === undefined) return <>{tab.title}</>
  if (resolved.suffixKey === undefined) return <>{resolved.identity}</>
  return <>{resolved.identity} · {t(resolved.suffixKey)}</>
}

/** The cache identity of a target; undefined for the kinds this chip never registers (Tasks, Topics). */
function titleKeyOf(target: TeamTabTarget): string | undefined {
  switch (target.kind) {
    case TEAM_CHANNEL_KIND:
      return channelTitleKey(target.workspaceId, target.channelRef)
    case TEAM_THREAD_KIND:
      return threadTitleKey(target.workspaceId, target.threadRef)
    case TEAM_MESSAGES_KIND:
      return target.memberId === undefined ? undefined : memberTitleKey(target.memberId)
    case TEAM_SESSION_HISTORY_KIND:
      return memberTitleKey(target.memberId)
    default:
      return undefined
  }
}
