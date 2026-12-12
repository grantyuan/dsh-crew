import type { AgentTeamMemberId, AgentTeamMessageRef } from '@grantyuan/dsh-crew/types'
import type { WorkspaceId } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { ISidebarRight, SidebarRightNavigationParams, TabRecord } from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import type { TeamNavigationActions, TeamTabFace, TeamThreadOrigin } from './navigation.ts'
import { teamChannelAddress, teamThreadAddress } from './team-address.ts'
import { TEAM_MESSAGES_KIND, TEAM_SESSION_HISTORY_KIND, TEAM_TASKS_KIND, TEAM_TOPICS_KIND, TeamSessionHistoryParams } from './team-tab-types.ts'

/**
 * The landing controller: one Team navigation face becomes one tab in the
 * shipped right Sidebar. Channels and Threads ride their `dsh-resource://team`
 * address (same address reveals the standing tab, different ones become tabs
 * beside each other); the list pages open as page types by kind; session history
 * and Agent message archives carry their branded Member id as page params. An overview face lands
 * no tab — the column keeps whatever the Human last stood on.
 *
 * The Member pages are `multiple: true`: every open gains a fresh contentId, so
 * the landing reveals the standing tab of the same Member when one stands
 * instead of piling a second copy beside it — Back from a Thread returns to the
 * page the Human left, not to a duplicate of it.
 *
 * Without a mounted Session surface the Sidebar's commands throw: that is the
 * documented no-session wiring state, not a Human error, so the landing is
 * swallowed here. The navigation snapshot still remembers the face, and the
 * Team-mode re-entry pass replays it once a Session stands again.
 */
/** One Thread open's navigation params: the context the leaf carries beside
 * its own identity, plus the one-shot locate anchor when the open is a
 * Message Center 「定位」. The anchor rides params, not the address: two opens
 * of one Thread are one tab, and a new anchor is a re-navigation. */
export interface TeamThreadOpenParams {
  readonly channelRef?: string
  readonly taskRef?: string
  readonly taskNumber?: number
  readonly threadOrigin?: TeamThreadOrigin
  readonly focusSequence?: number
  readonly locateMessageRef?: AgentTeamMessageRef
  readonly locateMemberId?: AgentTeamMemberId
}

/** The committed-tab lookup the standing-page reveal needs beside `openTab`:
 * the controller-only committed tabs of a Session and each tab's reconciled
 * navigation. A face without them never reveals — the plain open still runs. */
export interface TeamStandingTabLookup {
  /** The committed tabs of one Session; empty before that Session was adopted. */
  tabsIn(sessionId: string): readonly TabRecord[]
  /** One tab's committed navigation; throws while the tab has no occurrence. */
  tabDomain: {
    occurrence(sessionId: string, opts: { id: string }): { navigation: { getSnapshot(): { params?: SidebarRightNavigationParams } } }
  }
}

/** The Sidebar face the landing controller writes: the shipped public commands
 * plus, optionally, the committed-tab lookup that lets the Member pages reveal
 * a standing tab instead of piling a second one beside it. */
export type TeamTabOpenSidebarFace = ISidebarRight & Partial<TeamStandingTabLookup>

/** The params a Member page stands for: its Member identity, and the Workspace
 * scope the navigation happened to carry. */
interface TeamMemberPage {
  readonly memberId?: AgentTeamMemberId
  readonly workspaceId?: WorkspaceId
}

/**
 * The id of the standing tab of a `multiple: true` page that already stands
 * for the same page, or `undefined` when none does. Those kinds gain a fresh
 * contentId on every open, so address alone cannot tell two opens apart — the
 * Member identity does. A Workspace scope matches when either side omits it.
 */
export function standingTeamTabIdOf(
  tabs: readonly { readonly id: string; readonly kind: string }[],
  paramsOf: (tabId: string) => SidebarRightNavigationParams | undefined,
  kind: string,
  page: TeamMemberPage,
): string | undefined {
  for (const tab of tabs) {
    if (tab.kind !== kind) continue
    const standing = paramsOf(tab.id) as { readonly memberId?: string; readonly workspaceId?: string } | undefined
    if ((standing?.memberId ?? undefined) !== page.memberId) continue
    if (page.workspaceId !== undefined && standing?.workspaceId !== undefined && standing.workspaceId !== page.workspaceId) continue
    return tab.id
  }
  return undefined
}

/**
 * Reveal the standing tab of a Member page when one already stands for the
 * same page. A `multiple: true` kind gains a fresh contentId on every open, so
 * `openTab` would pile a second copy of the same page beside the first — Back
 * from a Thread it was opened from would land on a duplicate instead of the
 * page the Human left. Focus returns the standing page; a collapsed column
 * expands first, the way the open it replaces would. Returns `false` when no
 * standing tab matches, the lookup is missing, or the surface is not mounted —
 * the caller then opens a fresh page, exactly as before.
 */
function revealStandingTeamTab(
  sidebarRight: TeamTabOpenSidebarFace,
  kind: string,
  page: TeamMemberPage,
): boolean {
  const { tabDomain } = sidebarRight
  if (sidebarRight.tabsIn === undefined || tabDomain === undefined) return false
  try {
    const sessionId = sidebarRight.mounted.getSnapshot()
    if (sessionId === undefined) return false
    // A method call, never a destructured one: the shipped tabsIn reads `this`.
    const standing = sidebarRight.tabsIn(sessionId)
    const tabId = standingTeamTabIdOf(standing, id => {
      try {
        return tabDomain.occurrence(sessionId, { id }).navigation.getSnapshot().params
      } catch {
        return undefined
      }
    }, kind, page)
    if (tabId === undefined) return false
    if (!sidebarRight.isExpanded()) sidebarRight.toggleExpanded()
    sidebarRight.focus(tabId as never)
    return true
  } catch {
    // A missing occurrence or a surface that went away mid-lookup: the fresh open is the answer.
    return false
  }
}

export function openTeamTabFor(face: TeamTabFace, sidebarRight: TeamTabOpenSidebarFace, focusSequence?: number, locateMessageRef?: AgentTeamMessageRef): void {
  try {
    switch (face.kind) {
      case 'channel':
        if (face.workspaceId !== undefined && face.channelRef !== undefined) sidebarRight.openResource(teamChannelAddress(face.workspaceId, face.channelRef))
        break
      case 'thread':
        if (face.workspaceId !== undefined && face.threadRef !== undefined) {
          sidebarRight.openResource(teamThreadAddress(face.workspaceId, face.threadRef), {
            params: {
              ...(face.channelRef === undefined ? {} : { channelRef: face.channelRef }),
              ...(face.taskRef === undefined ? {} : { taskRef: face.taskRef }),
              ...(face.taskNumber === undefined ? {} : { taskNumber: face.taskNumber }),
              ...(face.threadOrigin === undefined ? {} : { threadOrigin: face.threadOrigin }),
              ...(focusSequence === undefined ? {} : { focusSequence }),
              ...(locateMessageRef === undefined ? {} : { locateMessageRef }),
              ...(locateMessageRef === undefined || face.memberId === undefined ? {} : { locateMemberId: face.memberId }),
            } satisfies TeamThreadOpenParams as never,
          })
        }
        break
      case 'tasks':
        sidebarRight.openTab(TEAM_TASKS_KIND)
        break
      case 'topics':
        sidebarRight.openTab(TEAM_TOPICS_KIND)
        break
      case 'messages': {
        const page: TeamMemberPage | undefined = face.memberId === undefined ? undefined : {
          memberId: face.memberId,
          ...(face.workspaceId === undefined ? {} : { workspaceId: face.workspaceId }),
        }
        if (revealStandingTeamTab(sidebarRight, TEAM_MESSAGES_KIND, page ?? {})) break
        sidebarRight.openTab(TEAM_MESSAGES_KIND, page === undefined ? undefined : { params: page })
        break
      }
      case 'sessionHistory': {
        if (face.memberId !== undefined) {
          const page: TeamSessionHistoryParams = { memberId: face.memberId, ...(face.workspaceId === undefined ? {} : { workspaceId: face.workspaceId }) }
          if (!revealStandingTeamTab(sidebarRight, TEAM_SESSION_HISTORY_KIND, page)) {
            sidebarRight.openTab(TEAM_SESSION_HISTORY_KIND, { params: page })
          }
        }
        break
      }
      case 'overview':
        break
    }
  } catch {
    // No Session surface is mounted; the remembered face waits for the replay.
  }
}

/**
 * The navigation actions whose every move names a page that should stand in
 * the Sidebar: the raw snapshot write lands first (the memory stays the
 * authority for what Team mode reopens), then the landing pass opens or reveals
 * the tab the moved-to face names. Workspace selection and the Member-session
 * overlays are excluded: they browse or swap the center, they do not name a
 * page to open. `backFromThread` rides through — its face is the origin list or
 * the Channel, and revealing that standing tab is exactly Back's meaning.
 */
export function withTeamSidebarTabs(actions: TeamNavigationActions, land: () => void): TeamNavigationActions {
  return {
    ...actions,
    selectChannel: channelRef => {
      actions.selectChannel(channelRef)
      land()
    },
    selectThread: (threadRef, channelRef, taskRef, taskNumber, origin, focusSequence, locateMessageRef, locateMemberId) => {
      actions.selectThread(threadRef, channelRef, taskRef, taskNumber, origin, focusSequence, locateMessageRef, locateMemberId)
      land()
    },
    selectTasks: () => {
      actions.selectTasks()
      land()
    },
    selectTopics: () => {
      actions.selectTopics()
      land()
    },
    selectMessages: memberId => {
      actions.selectMessages(memberId)
      land()
    },
    selectSessionHistory: memberId => {
      actions.selectSessionHistory(memberId)
      land()
    },
    backFromThread: () => {
      actions.backFromThread()
      land()
    },
  }
}
