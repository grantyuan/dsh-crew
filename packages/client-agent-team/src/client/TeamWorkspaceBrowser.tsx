import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { IconAgentPresetOutlineRegular, IconBrowseOutlineRegular, IconChecklistOutlineRegular, IconListPenOutlineRegular, IconShareOutlineRegular, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { AgentTeamAddMemberRequest } from '@grantyuan/dsh-crew/types'
import type { TeamSidebarProps } from './slots.ts'
import { TeamWorkspaceSelector } from './TeamWorkspaceSelector.tsx'
import { TeamAgentsPanel } from './TeamAgentsPanel.tsx'
import { TeamChannelsPanel } from './TeamChannelsPanel.tsx'
import css from './sidebar.module.css'

type SidebarSection = 'channels' | 'agents'

export function TeamWorkspaceBrowser({ wide, expandSidebar, navigation, selectWorkspace, selectChannel, selectThread, selectTasks, selectTopics, selectMessages, selectSessionHistory, t, useWorkspaces, loadMembers, loadMemberTasks, loadTasks, queueAssign, queueAmend, queueReassign, memberFreeDecide, subscribeChanges, addMember, loadChannels, createChannel, updateChannel, archiveChannel, updateMember, loadPromptView, curateMemberPrompt, changeMemberStopState, recoverMember, clearMemberContext, compactMemberContext, loadMemberInterrupts, releaseMemberInterrupt, diagnoseMember, archiveMember, joinWorkspace, leaveWorkspace, joinChannel, removeChannelMember, loadModels, openMemberSession, sendMessage }: TeamSidebarProps) {
  const navigationState = useSyncExternalStore(navigation.subscribe, navigation.getSnapshot, navigation.getSnapshot)
  const workspaces = useWorkspaces(state => state.items)
  const selected = navigationState.workspaceId
  const selectedExists = selected !== undefined && workspaces.some(workspace => workspace.workspaceId === selected)
  const selectedId = selectedExists ? selected : workspaces[0]?.workspaceId
  // Exactly one sidebar row carries aria-current='page': the open Channel while
  // one is set, the selected Agent card while a Member Session view is open,
  // otherwise the browsed Workspace's overview. The selected row keeps its
  // quiet folder tint (data-selected) in every case. The Tasks, Topics, and
  // Message Center cards take the marker while their page stands, and stand down while
  // the embedded Member Session covers that page: the page stays the remembered
  // face underneath — closing the overlay returns to it, marker included —
  // but the card is not a second current page while an Agent holds the seat.
  const overviewIsCurrent = navigationState.channelRef === undefined && navigationState.memberSessionId === undefined && navigationState.tasks !== true && navigationState.topics !== true && navigationState.messages !== true && navigationState.sessionHistory === undefined
  const tasksIsCurrent = navigationState.tasks === true && navigationState.memberSessionId === undefined
  const topicsIsCurrent = navigationState.topics === true && navigationState.memberSessionId === undefined
  const messagesIsCurrent = navigationState.messages === true && navigationState.memberSessionId === undefined
  const [creatingAgents, setCreatingAgents] = useState<readonly AgentTeamAddMemberRequest[]>([])
  // The cards' landing is the Sidebar's own: the wrapped navigation actions
  // open or reveal the page's tab and the Sidebar expands its column for it.
  // Rail icons request expansion and name the section to reveal once wide.
  const [pendingSection, setPendingSection] = useState<SidebarSection>()
  const channelsRef = useRef<HTMLDivElement>(null)
  const agentsRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    // The Tasks, Topics, Message Center, and session-history pages are global faces and
    // need no selected Workspace, so the auto-select must not yank the seat
    // back to a Workspace overview.
    if (navigationState.tasks === true || navigationState.topics === true || navigationState.messages === true || navigationState.sessionHistory !== undefined) return
    if (navigationState.mode === 'team' && selectedId !== undefined && selectedId !== selected) {
      selectWorkspace(selectedId)
    }
  }, [navigationState.tasks, navigationState.topics, navigationState.messages, navigationState.sessionHistory, navigationState.mode, selected, selectedId, selectWorkspace])

  useEffect(() => {
    if (!wide || pendingSection === undefined) return
    const node = pendingSection === 'agents' ? agentsRef.current : channelsRef.current
    setPendingSection(undefined)
    queueMicrotask(() => { node?.querySelector<HTMLButtonElement>('button')?.focus() })
  }, [wide, pendingSection])

  if (!wide) {
    return <nav className={css.railWorkspace} aria-label={t('workspaceSections')}>
      <Tooltip label={t('tasksTitle')} side="right">
        <button type="button" className={css.railButton} aria-label={t('tasksTitle')} aria-current={tasksIsCurrent ? 'page' : undefined} onClick={() => { selectTasks(); expandSidebar() }}>
          <IconChecklistOutlineRegular size={16} />
        </button>
      </Tooltip>
      <Tooltip label={t('topicsTitle')} side="right">
        <button type="button" className={css.railButton} aria-label={t('topicsTitle')} aria-current={topicsIsCurrent ? 'page' : undefined} onClick={() => { selectTopics(); expandSidebar() }}>
          <IconShareOutlineRegular size={16} />
        </button>
      </Tooltip>
      <Tooltip label={t('messagesTitle')} side="right">
        <button type="button" className={css.railButton} aria-label={t('messagesTitle')} aria-current={messagesIsCurrent ? 'page' : undefined} onClick={() => { selectMessages(); expandSidebar() }}>
          <IconBrowseOutlineRegular size={16} />
        </button>
      </Tooltip>
      <Tooltip label={t('channels')} side="right">
        <button type="button" className={css.railButton} aria-label={t('channels')} onClick={() => { setPendingSection('channels'); expandSidebar() }}>
          <IconListPenOutlineRegular size={16} />
        </button>
      </Tooltip>
      <Tooltip label={t('agents')} side="right">
        <button type="button" className={css.railButton} aria-label={t('agents')} onClick={() => { setPendingSection('agents'); expandSidebar() }}>
          <IconAgentPresetOutlineRegular size={16} />
        </button>
      </Tooltip>
    </nav>
  }

  return <section className={css.workspaceBrowser} aria-label={t('workspaces')}>
    {/* The Team's cross-Workspace list pages stand above the selector rather
        than inside the scope that selector names. */}
    <button type="button" className={css.tasksCard} aria-label={t('tasksTitle')} aria-current={tasksIsCurrent ? 'page' : undefined} onClick={() => { selectTasks() }}>
      <IconChecklistOutlineRegular size={16} />
      <span className={css.cardLabel}>{t('tasksTitle')}</span>
    </button>
    <button type="button" className={css.topicsCard} aria-label={t('topicsTitle')} aria-current={topicsIsCurrent ? 'page' : undefined} onClick={() => { selectTopics() }}>
      <IconShareOutlineRegular size={16} />
      <span className={css.cardLabel}>{t('topicsTitle')}</span>
    </button>
    <button type="button" className={css.messagesCard} aria-label={t('messagesTitle')} aria-current={messagesIsCurrent ? 'page' : undefined} onClick={() => { selectMessages() }}>
      <IconBrowseOutlineRegular size={16} />
      <span className={css.cardLabel}>{t('messagesTitle')}</span>
    </button>
    <TeamWorkspaceSelector workspaces={workspaces} selectedId={selectedId} current={overviewIsCurrent} onSelect={selectWorkspace} t={t} />
    {selectedId !== undefined && <div className={css.workspaceSection}>
      <div ref={channelsRef}>
        <TeamChannelsPanel key={selectedId} workspaceId={selectedId} loadMembers={loadMembers} loadChannels={loadChannels} subscribeChanges={subscribeChanges} createChannel={createChannel} updateChannel={updateChannel} archiveChannel={archiveChannel} joinChannel={joinChannel} removeChannelMember={removeChannelMember} creatingAgents={creatingAgents.filter(request => request.workspaceId === selectedId)} {...(navigationState.memberSessionId !== undefined || navigationState.channelRef === undefined ? {} : { selectedChannelRef: navigationState.channelRef })} selectChannel={selectChannel} t={t} />
      </div>
      <div ref={agentsRef}>
        <TeamAgentsPanel key={selectedId} workspaceId={selectedId} loadMembers={loadMembers} loadMemberTasks={loadMemberTasks} loadTasks={loadTasks} queueAssign={queueAssign} queueAmend={queueAmend} queueReassign={queueReassign} memberFreeDecide={memberFreeDecide} joinChannel={joinChannel} sendMessage={sendMessage} subscribeChanges={subscribeChanges} addMember={addMember} updateMember={updateMember} loadPromptView={loadPromptView} curateMemberPrompt={curateMemberPrompt} changeMemberStopState={changeMemberStopState} selectMessages={selectMessages} recoverMember={recoverMember} clearMemberContext={clearMemberContext} compactMemberContext={compactMemberContext} loadMemberInterrupts={loadMemberInterrupts} releaseMemberInterrupt={releaseMemberInterrupt} selectSessionHistory={selectSessionHistory} diagnoseMember={diagnoseMember} archiveMember={archiveMember} joinWorkspace={joinWorkspace} leaveWorkspace={leaveWorkspace} loadChannels={loadChannels} loadModels={loadModels} selectThread={selectThread} {...(navigationState.memberSessionId === undefined ? {} : { memberSessionId: navigationState.memberSessionId })} openMemberSession={openMemberSession} onCreatingChange={(request, creating) => { setCreatingAgents(current => creating ? [...current.filter(item => item.requestId !== request.requestId), request] : current.filter(item => item.requestId !== request.requestId)) }} t={t} />
      </div>
    </div>}
  </section>
}
