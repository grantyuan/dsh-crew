import { useSyncExternalStore } from 'react'
import type { WorkspaceId } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { TeamSidebarTabBodyProps } from './slots.ts'
import { useHumanIdentity } from './human-identity.ts'
import {
  TEAM_CHANNEL_KIND,
  TEAM_MESSAGES_KIND,
  TEAM_SESSION_HISTORY_KIND,
  TEAM_TASKS_KIND,
  TEAM_TOPICS_KIND,
  TEAM_THREAD_KIND,
  teamTabTargetOf,
} from './team-tab-types.ts'
import { WelcomeSurface } from './TeamWelcomeSurface.tsx'
import { TeamChannelPage } from './TeamChannelPage.tsx'
import { TeamMessageCenterPage } from './TeamMessageCenterPage.tsx'
import { TeamSessionHistoryPage } from './TeamSessionHistoryPage.tsx'
import { TeamTasksPage } from './TeamTasksPage.tsx'
import { TeamThreadPage } from './TeamThreadPage.tsx'
import { TeamTopicsPage } from './TeamTopicsPage.tsx'

/**
 * One Team tab body in the shipped right Sidebar: the page the tab stands for,
 * resolved from the tab's own address and navigation params — never from the
 * navigation snapshot's current face, so tabs for different Channels or
 * Threads work independently side by side. The browsed Workspace of the
 * snapshot only stands in where an open carried no Workspace at all (a page
 * seeded from the guide); an unresolvable tab draws the welcome surface.
 *
 * The dock's `TeamPageSurface` dispatch is the second caller of the same pages
 * with the same named props; while the dock still exists the two stay mirrors,
 * and the dock retires with its contract ticket.
 */
export function TeamSidebarTabBody(props: TeamSidebarTabBodyProps) {
  const { useTabInfo, useWorkspaces, t, navigation, humanIdentity, ...pages } = props
  const { tab } = useTabInfo()
  const navigationState = useSyncExternalStore(navigation.subscribe, navigation.getSnapshot, navigation.getSnapshot)
  const identity = useHumanIdentity(humanIdentity)
  const humanName = identity.name ?? t('human')
  const humanAvatarProps = identity.avatarUrl === undefined ? {} : { humanAvatarUrl: identity.avatarUrl }
  const workspaceItems = useWorkspaces(state => state.items)
  const target = teamTabTargetOf({ kind: tab.kind, address: tab.contentId, params: tab.navigation.params })
  if (target === undefined) {
    const fallbackId = navigationState.workspaceId
    const fallbackTitle = fallbackId === undefined ? undefined : workspaceItems.find(workspace => workspace.workspaceId === fallbackId)?.title
    return <WelcomeSurface {...(fallbackId === undefined ? {} : { workspaceId: fallbackId })} {...(fallbackTitle === undefined ? {} : { workspaceTitle: fallbackTitle })} t={t} />
  }
  switch (target.kind) {
    case TEAM_TASKS_KIND: {
      // The board scopes itself to the browsed Workspace: the snapshot's id
      // when it names a real workspace, else the first visible one — the same
      // valid-or-first rule the workspace browser's selectedId speaks. The
      // body re-renders on every snapshot commit, so switching the sidebar
      // selector with the tab open hands the page the new Workspace and the
      // board reloads in place.
      const tasksWorkspaceId = workspaceItems.some(workspace => workspace.workspaceId === navigationState.workspaceId)
        ? navigationState.workspaceId
        : workspaceItems[0]?.workspaceId
      const tasksWorkspaceTitle = workspaceItems.find(workspace => workspace.workspaceId === tasksWorkspaceId)?.title
      return <TeamTasksPage key={tab.id} {...(tasksWorkspaceId === undefined ? {} : { workspaceId: tasksWorkspaceId })} {...(tasksWorkspaceTitle === undefined ? {} : { workspaceTitle: tasksWorkspaceTitle })} loadTasks={pages.loadTasks} subscribeChanges={pages.subscribeChanges} selectWorkspace={pages.selectWorkspace} selectThread={pages.selectThread} changeTasks={pages.changeTasks} loadMembers={pages.loadMembers} readThread={pages.readThread} reply={pages.reply} humanName={humanName} {...humanAvatarProps} t={t} />
    }
    case TEAM_TOPICS_KIND:
      return <TeamTopicsPage key={tab.id} topics={pages.topics} topicBroadcasts={pages.topicBroadcasts} revokeTopicSubscription={pages.revokeTopicSubscription} subscribeChanges={pages.subscribeChanges} t={t} />
    case TEAM_MESSAGES_KIND: {
      const workspaceId = target.workspaceId ?? navigationState.workspaceId
      return <TeamMessageCenterPage key={tab.id} {...(target.memberId === undefined ? {} : { memberId: target.memberId })} {...(target.memberId !== undefined && workspaceId === undefined ? {} : { workspaceId })} useWorkspaces={useWorkspaces} loadMessageCenter={pages.loadMessageCenter} loadChannels={pages.loadChannels} readThread={pages.readThread} reply={pages.reply} subscribeChanges={pages.subscribeChanges} selectWorkspace={pages.selectWorkspace} selectThread={pages.selectThread} humanName={humanName} {...humanAvatarProps} t={t} />
    }
    case TEAM_SESSION_HISTORY_KIND: {
      const workspaceId: WorkspaceId | undefined = target.workspaceId ?? navigationState.workspaceId
      // Leaving the review page closes its own tab: unlike a Thread's Back —
      // which lands on the list or Channel the Thread came from — session
      // history has no page underneath it, so the tab is what the Human left.
      return <TeamSessionHistoryPage key={tab.id} memberId={target.memberId} {...(workspaceId === undefined ? {} : { workspaceId })} loadMembers={pages.loadMembers} loadMemberSessions={pages.loadMemberSessions} loadMemberSessionTranscript={pages.loadMemberSessionTranscript} loadExternalContext={pages.loadExternalContext} exitSessionHistory={() => {
        pages.exitSessionHistory()
        tab.actions.close()
      }} t={t} />
    }
    case TEAM_THREAD_KIND:
      return <TeamThreadPage key={tab.id} humanName={humanName} {...humanAvatarProps} workspaceId={target.workspaceId} visible={tab.visible} putAttachment={pages.putAttachment} threadRef={target.threadRef} {...(target.threadOrigin === undefined ? {} : { threadOrigin: target.threadOrigin })} {...(target.focusSequence === undefined ? {} : { focusSequence: target.focusSequence })} {...(target.locateMessageRef === undefined ? {} : { locateMessageRef: target.locateMessageRef })} {...(target.locateMemberId === undefined ? {} : { locateMemberId: target.locateMemberId })} backFromThread={pages.backFromThread} selectChannel={pages.selectChannel} selectThread={pages.selectThread} resolveTaskRefs={pages.resolveTaskRefs} resolveThreadRefs={pages.resolveThreadRefs} openMemberSession={pages.openMemberSession} openTaskboardCard={pages.openTaskboardCard} {...(target.channelRef === undefined ? {} : { channelRef: target.channelRef })} {...(target.taskRef === undefined ? {} : { taskRef: target.taskRef })} {...(target.taskNumber === undefined ? {} : { taskNumber: target.taskNumber })} drafts={pages.drafts} getAttachment={pages.getAttachment} readThread={pages.readThread} loadChannels={pages.loadChannels} loadThreadHistory={pages.loadThreadHistory} threadObservations={pages.threadObservations} threadFavorites={pages.threadFavorites} setThreadFavorite={pages.setThreadFavorite} summarizeThread={pages.summarizeThread} startThreadRetro={pages.startThreadRetro} loadModels={pages.loadModels} subscribeChanges={pages.subscribeChanges} loadMembers={pages.loadMembers} reply={pages.reply} editMessage={pages.editMessage} recallMessage={pages.recallMessage} changeTask={pages.changeTask} promoteThread={pages.promoteThread} t={t} />
    case TEAM_CHANNEL_KIND:
      return <TeamChannelPage key={tab.id} humanName={humanName} {...humanAvatarProps} workspaceId={target.workspaceId} channelRef={target.channelRef} visible={tab.visible} drafts={pages.drafts} putAttachment={pages.putAttachment} getAttachment={pages.getAttachment} loadChannels={pages.loadChannels} subscribeChanges={pages.subscribeChanges} loadMembers={pages.loadMembers} loadInbox={pages.loadInbox} threadFavorites={pages.threadFavorites} setThreadFavorite={pages.setThreadFavorite} sendMessage={pages.sendMessage} joinChannel={pages.joinChannel} removeChannelMember={pages.removeChannelMember} selectThread={pages.selectThread} selectChannel={pages.selectChannel} backToChannels={pages.backToChannels} resolveTaskRefs={pages.resolveTaskRefs} resolveThreadRefs={pages.resolveThreadRefs} openMemberSession={pages.openMemberSession} openTaskboardCard={pages.openTaskboardCard} t={t} />
  }
}
