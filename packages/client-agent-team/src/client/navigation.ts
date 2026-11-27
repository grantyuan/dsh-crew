import type { SessionId } from '@deepseek-ai/dsh-session'
import type { WorkspaceId } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { AgentTeamChannelRef, AgentTeamMemberId, AgentTeamMessageRef, AgentTeamTaskRef, AgentTeamThreadRef } from '@grantyuan/dsh-crew/types'

export type TeamMode = 'conversation' | 'team'

/** The Team page a navigation face names — the leaf the right Sidebar lands as a tab. */
export type TeamTabFaceKind = 'overview' | 'tasks' | 'topics' | 'messages' | 'channel' | 'thread' | 'sessionHistory'

/**
 * The navigation face one Team page stands for. Read off the snapshot by
 * `faceOfSnapshot` when a move or a Team-mode entry lands a tab, so the
 * landing answers the same question the remembered page answers on a reload.
 */
export interface TeamTabFace {
  readonly kind: TeamTabFaceKind
  readonly workspaceId?: WorkspaceId
  readonly channelRef?: AgentTeamChannelRef
  readonly threadRef?: AgentTeamThreadRef
  readonly taskRef?: AgentTeamTaskRef
  readonly taskNumber?: number
  readonly threadOrigin?: TeamThreadOrigin
  readonly memberId?: AgentTeamMemberId
}

/** Read one navigation snapshot into the face its sidebar state names. */
export function faceOfSnapshot(snapshot: TeamNavigationSnapshot): TeamTabFace | undefined {
  if (snapshot.mode !== 'team') return undefined
  if (snapshot.tasks === true) return { kind: 'tasks' }
  if (snapshot.topics === true) return { kind: 'topics' }
  if (snapshot.messages === true) return { kind: 'messages', ...(snapshot.messageMemberId === undefined ? {} : { memberId: snapshot.messageMemberId }),
    ...(snapshot.messageMemberId !== undefined && snapshot.workspaceId !== undefined ? { workspaceId: snapshot.workspaceId } : {}) }
  if (snapshot.sessionHistory !== undefined) {
    return { kind: 'sessionHistory', memberId: snapshot.sessionHistory, ...(snapshot.workspaceId === undefined ? {} : { workspaceId: snapshot.workspaceId }) }
  }
  if (snapshot.threadRef !== undefined) {
    return {
      kind: 'thread',
      threadRef: snapshot.threadRef,
      ...(snapshot.workspaceId === undefined ? {} : { workspaceId: snapshot.workspaceId }),
      ...(snapshot.channelRef === undefined ? {} : { channelRef: snapshot.channelRef }),
      ...(snapshot.taskRef === undefined ? {} : { taskRef: snapshot.taskRef }),
      ...(snapshot.taskNumber === undefined ? {} : { taskNumber: snapshot.taskNumber }),
      ...(snapshot.threadOrigin === undefined ? {} : { threadOrigin: snapshot.threadOrigin }),
      ...(snapshot.messageMemberId === undefined ? {} : { memberId: snapshot.messageMemberId }),
    }
  }
  if (snapshot.channelRef !== undefined) {
    return { kind: 'channel', channelRef: snapshot.channelRef, ...(snapshot.workspaceId === undefined ? {} : { workspaceId: snapshot.workspaceId }) }
  }
  return { kind: 'overview', ...(snapshot.workspaceId === undefined ? {} : { workspaceId: snapshot.workspaceId }) }
}

/**
 * The Team list an open Thread was entered from. It decides where Back lands:
 * a Tasks or Message Center origin returns to that list, an absent origin
 * returns to the Thread's Channel through the Channel row path.
 */
export type TeamThreadOrigin = 'tasks' | 'messages'

export interface TeamNavigationSnapshot {
  mode: TeamMode
  workspaceId?: WorkspaceId
  channelRef?: AgentTeamChannelRef
  taskRef?: AgentTeamTaskRef
  threadRef?: AgentTeamThreadRef
  taskNumber?: number
  /**
   * Which Team list the open Thread was entered from. It is a durable
   * navigation fact: a Thread opened from the Tasks or Message Center list
   * returns to that list after a reload; a Thread entered from its Channel
   * carries no origin and returns there.
   */
  threadOrigin?: TeamThreadOrigin
  /**
   * One-shot locate anchor riding `threadRef`: the Message Center's 「定位」
   * opens the Thread and asks the timeline to scroll this fact into view and
   * flash it once. It is a durable navigation fact, so a reload replays it,
   * and every path that drops `threadRef` drops it with it.
   */
  focusSequence?: number
  /** Exact Human Message Center row that authorizes read-only archived Thread history. */
  locateMessageRef?: AgentTeamMessageRef
  /** Durable position of the Human Tasks page (a navigation fact, not an unread fact): selecting it clears the Channel/Thread faces, and a reload reopens the page. */
  tasks?: boolean
  /** Global Topic bus face; intentionally carries no Workspace identity. */
  topics?: boolean
  /**
   * Durable position of the Human Message Center page — every discussion in
   * the Workspace beside every Message sent to or by this person. Same face
   * discipline as `tasks`.
   */
  messages?: boolean
  /** Agent target of an incoming-message archive; retained while a located Thread is open so Back returns to the same archive. */
  messageMemberId?: AgentTeamMemberId
  /**
   * Durable position of one Member's session-history review page: the Human's
   * audit target survives a reload because the lineage read takes only the
   * branded Member id. Same face discipline as `tasks` and `messages`.
   */
  sessionHistory?: AgentTeamMemberId
  /** Runtime-only Member Session embedded in the conversation seat; never persisted. */
  memberSessionId?: SessionId
  /** Runtime-only session to restore when the Member view closes; never persisted. */
  returnToSessionId?: SessionId
}

const STORAGE_KEY = 'dsh.agent-team.navigation'

function readSnapshot(): TeamNavigationSnapshot {
  if (typeof localStorage === 'undefined') return { mode: 'conversation' }
  try {
    const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '') as Partial<TeamNavigationSnapshot>
    const hasThread = typeof parsed.threadRef === 'string'
    return {
      mode: parsed.mode === 'team' ? 'team' : 'conversation',
      ...(typeof parsed.workspaceId === 'string' ? { workspaceId: parsed.workspaceId as WorkspaceId } : {}),
      ...(typeof parsed.channelRef === 'string' ? { channelRef: parsed.channelRef as AgentTeamChannelRef } : {}),
      ...(parsed.tasks === true ? { tasks: true } : {}),
      ...(parsed.topics === true ? { topics: true } : {}),
      ...(parsed.messages === true ? { messages: true,
        ...(typeof parsed.messageMemberId === 'string' ? { messageMemberId: parsed.messageMemberId as AgentTeamMemberId } : {}) } : {}),
      ...(hasThread && parsed.threadOrigin === 'messages' && typeof parsed.messageMemberId === 'string'
        ? { messageMemberId: parsed.messageMemberId as AgentTeamMemberId }
        : {}),
      ...(typeof parsed.sessionHistory === 'string' ? { sessionHistory: parsed.sessionHistory as AgentTeamMemberId } : {}),
      ...(hasThread ? {
        threadRef: parsed.threadRef as AgentTeamThreadRef,
        // A build that still had the Inbox page persisted `threadOrigin: 'inbox'`;
        // the page is gone, so the origin degrades to the Message Center — the
        // closest surviving list — instead of an origin Back cannot honor.
        ...(parsed.threadOrigin === 'tasks' || parsed.threadOrigin === 'messages'
          ? { threadOrigin: parsed.threadOrigin }
          : parsed.threadOrigin === 'inbox' ? { threadOrigin: 'messages' as TeamThreadOrigin } : {}),
        ...(typeof parsed.taskRef === 'string' ? { taskRef: parsed.taskRef as AgentTeamTaskRef } : {}),
        ...(typeof parsed.taskNumber === 'number' && Number.isInteger(parsed.taskNumber) && parsed.taskNumber > 0 ? { taskNumber: parsed.taskNumber } : {}),
        ...(typeof parsed.focusSequence === 'number' && Number.isInteger(parsed.focusSequence) && parsed.focusSequence > 0 ? { focusSequence: parsed.focusSequence } : {}),
        ...(typeof parsed.locateMessageRef === 'string' ? { locateMessageRef: parsed.locateMessageRef as AgentTeamMessageRef } : {}),
      } : {}),
    }
  } catch {
    return { mode: 'conversation' }
  }
}

function persistSnapshot(snapshot: TeamNavigationSnapshot): void {
  if (typeof localStorage === 'undefined') return
  try {
    const { mode, workspaceId, channelRef, taskRef, threadRef, taskNumber, threadOrigin, focusSequence, locateMessageRef, tasks, topics, messages, messageMemberId, sessionHistory } = snapshot
    localStorage.setItem(STORAGE_KEY, JSON.stringify({
      mode,
      ...(workspaceId === undefined ? {} : { workspaceId }),
      ...(channelRef === undefined ? {} : { channelRef }),
      ...(tasks === true ? { tasks: true } : {}),
      ...(topics === true ? { topics: true } : {}),
      ...(messages === true || (threadRef !== undefined && threadOrigin === 'messages')
        ? { ...(messages === true ? { messages: true } : {}), ...(messageMemberId === undefined ? {} : { messageMemberId }) }
        : {}),
      ...(sessionHistory === undefined ? {} : { sessionHistory }),
      ...(taskRef === undefined ? {} : { taskRef }),
      ...(threadRef === undefined ? {} : { threadRef }),
      ...(threadOrigin === undefined ? {} : { threadOrigin }),
      ...(taskNumber === undefined ? {} : { taskNumber }),
      ...(threadRef !== undefined && focusSequence !== undefined ? { focusSequence } : {}),
      ...(threadRef !== undefined && locateMessageRef !== undefined ? { locateMessageRef } : {}),
    }))
  } catch {
    // Local persistence is a convenience; private mode and quota failures do not block navigation.
  }
}

export interface TeamNavigationActions {
  enterTeam: () => void
  leaveTeam: () => void
  selectWorkspace: (workspaceId: WorkspaceId) => void
  selectChannel: (channelRef: AgentTeamChannelRef) => void
  selectThread: (threadRef: AgentTeamThreadRef, channelRef?: AgentTeamChannelRef, taskRef?: AgentTeamTaskRef, taskNumber?: number, origin?: TeamThreadOrigin, focusSequence?: number, locateMessageRef?: AgentTeamMessageRef, locateMemberId?: AgentTeamMemberId) => void
  /** Open the Human Tasks page; clears the Channel/Thread faces. */
  selectTasks: () => void
  /** Open the global public Topic bus; unrelated to the browsed Workspace. */
  selectTopics: () => void
  /** Open the Human Message Center, or a Human-only incoming archive for one Agent. */
  selectMessages: (memberId?: AgentTeamMemberId) => void
  /** Open one Member's session-history review page; clears the other Team faces. */
  selectSessionHistory: (memberId: AgentTeamMemberId) => void
  /** Leave the session-history page; the Workspace face underneath takes the seat back. */
  exitSessionHistory: () => void
  /**
   * Leave the open Thread for whichever Team list it was entered from: the
   * Tasks or Message Center list when the Thread carries that origin, its
   * Channel otherwise.
   */
  backFromThread: () => void
  /** Leave the selected Channel for the workspace Channel list; keeps mode and Workspace. */
  backToChannels: () => void
  /**
   * Swap the conversation seat to a Member Session while Team chrome stays
   * mounted. `returnToSessionId` is captured once — switching between Member
   * Sessions keeps the original target.
   */
  enterMemberSession: (sessionId: SessionId, returnToSessionId?: SessionId) => void
  /** Close the embedded Member Session view and return to the Team views. */
  exitMemberSession: () => void
}

/** Root-scoped Team mode state. Slot lifetimes subscribe to this source. */
export class TeamNavigation {
  private snapshot = readSnapshot()
  private readonly listeners = new Set<() => void>()

  readonly getSnapshot = (): TeamNavigationSnapshot => this.snapshot

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  actions(): TeamNavigationActions {
    return {
      enterTeam: () => { this.clearMemberSession(); this.setMode('team') },
      leaveTeam: () => { this.setMode('conversation') },
      selectWorkspace: workspaceId => { this.clearMemberSession(); this.setWorkspace(workspaceId) },
      selectChannel: channelRef => { this.clearMemberSession(); this.setChannel(channelRef) },
      selectThread: (threadRef, channelRef, taskRef, taskNumber, origin, focusSequence, locateMessageRef, locateMemberId) => { this.clearMemberSession(); this.setThread(threadRef, channelRef, taskRef, taskNumber, origin, focusSequence, locateMessageRef, locateMemberId) },
      selectTasks: () => { this.clearMemberSession(); this.setTasks() },
      selectTopics: () => { this.clearMemberSession(); this.setTopics() },
      selectMessages: memberId => { this.clearMemberSession(); this.setMessages(memberId) },
      selectSessionHistory: memberId => { this.clearMemberSession(); this.setSessionHistory(memberId) },
      exitSessionHistory: () => { this.clearSessionHistory() },
      backFromThread: () => { this.clearMemberSession(); this.leaveThread() },
      backToChannels: () => { this.clearMemberSession(); this.clearChannel() },
      enterMemberSession: (sessionId, returnToSessionId) => { this.setMemberSession(sessionId, returnToSessionId) },
      exitMemberSession: () => { this.clearMemberSession() },
    }
  }

  dispose(): void {
    this.listeners.clear()
  }

  private setMode(mode: TeamMode): void {
    if (this.snapshot.mode === mode) return
    this.snapshot = { ...this.snapshot, mode }
    this.commit()
  }

  private setMemberSession(sessionId: SessionId, returnToSessionId?: SessionId): void {
    // Re-selecting the active Member keeps the original return target.
    if (this.snapshot.memberSessionId === sessionId && this.snapshot.mode === 'team') return
    const { memberSessionId: _memberSessionId, ...base } = this.snapshot
    this.snapshot = {
      ...base,
      mode: 'team',
      memberSessionId: sessionId,
      ...(returnToSessionId === undefined ? {} : { returnToSessionId }),
    }
    this.commit()
  }

  /** Any explicit Team navigation or the footer leave closes a Member view. */
  private clearMemberSession(): void {
    if (this.snapshot.memberSessionId === undefined && this.snapshot.returnToSessionId === undefined) return
    const { memberSessionId: _memberSessionId, returnToSessionId: _returnToSessionId, ...base } = this.snapshot
    this.snapshot = base
    this.commit()
  }

  private setWorkspace(workspaceId: WorkspaceId): void {
    if (this.snapshot.workspaceId === workspaceId && this.snapshot.tasks !== true && this.snapshot.topics !== true && this.snapshot.messages !== true && this.snapshot.sessionHistory === undefined) return
    const { channelRef: _channelRef, taskRef: _taskRef, threadRef: _threadRef, taskNumber: _taskNumber, threadOrigin: _threadOrigin, focusSequence: _focusSequence, locateMessageRef: _locateMessageRef, tasks: _tasks, topics: _topics, messages: _messages, messageMemberId: _messageMemberId, sessionHistory: _sessionHistory, ...base } = this.snapshot
    this.snapshot = { ...base, workspaceId }
    this.commit()
  }

  private setChannel(channelRef: AgentTeamChannelRef): void {
    if (this.snapshot.channelRef === channelRef && this.snapshot.threadRef === undefined && this.snapshot.tasks !== true && this.snapshot.topics !== true && this.snapshot.messages !== true && this.snapshot.sessionHistory === undefined) return
    const { taskRef: _taskRef, threadRef: _threadRef, taskNumber: _taskNumber, threadOrigin: _threadOrigin, focusSequence: _focusSequence, locateMessageRef: _locateMessageRef, tasks: _tasks, topics: _topics, messages: _messages, messageMemberId: _messageMemberId, sessionHistory: _sessionHistory, ...base } = this.snapshot
    this.snapshot = { ...base, channelRef }
    this.commit()
  }

  /** The Tasks page is a face, not workspace content: selecting a Workspace leaves it. */
  private setTasks(): void {
    if (this.snapshot.tasks === true && this.snapshot.channelRef === undefined && this.snapshot.threadRef === undefined && this.snapshot.messages !== true && this.snapshot.topics !== true && this.snapshot.sessionHistory === undefined) return
    const { channelRef: _channelRef, taskRef: _taskRef, threadRef: _threadRef, taskNumber: _taskNumber, threadOrigin: _threadOrigin, focusSequence: _focusSequence, locateMessageRef: _locateMessageRef, messages: _messages, topics: _topics, messageMemberId: _messageMemberId, sessionHistory: _sessionHistory, ...base } = this.snapshot
    this.snapshot = { ...base, tasks: true }
    this.commit()
  }

  /** The global Topic bus owns the seat until another Team face is selected. */
  private setTopics(): void {
    if (this.snapshot.topics === true && this.snapshot.channelRef === undefined && this.snapshot.threadRef === undefined && this.snapshot.tasks !== true && this.snapshot.messages !== true && this.snapshot.sessionHistory === undefined) return
    const { channelRef: _channelRef, taskRef: _taskRef, threadRef: _threadRef, taskNumber: _taskNumber, threadOrigin: _threadOrigin, focusSequence: _focusSequence, locateMessageRef: _locateMessageRef, tasks: _tasks, messages: _messages, messageMemberId: _messageMemberId, sessionHistory: _sessionHistory, ...base } = this.snapshot
    this.snapshot = { ...base, topics: true }
    this.commit()
  }

  /** Same face discipline as Tasks: the Message Center owns the seat while its flag stands. */
  private setMessages(memberId?: AgentTeamMemberId): void {
    if (this.snapshot.messages === true && this.snapshot.messageMemberId === memberId && this.snapshot.channelRef === undefined && this.snapshot.threadRef === undefined && this.snapshot.tasks !== true && this.snapshot.sessionHistory === undefined) return
    const { channelRef: _channelRef, taskRef: _taskRef, threadRef: _threadRef, taskNumber: _taskNumber, threadOrigin: _threadOrigin, focusSequence: _focusSequence, locateMessageRef: _locateMessageRef, tasks: _tasks, topics: _topics, messages: _messages, messageMemberId: _messageMemberId, sessionHistory: _sessionHistory, ...base } = this.snapshot
    this.snapshot = { ...base, messages: true, ...(memberId === undefined ? {} : { messageMemberId: memberId }) }
    this.commit()
  }

  /** Same face discipline as the Team list pages: one Member's history page owns the seat while its flag stands. */
  private setSessionHistory(memberId: AgentTeamMemberId): void {
    if (this.snapshot.sessionHistory === memberId && this.snapshot.channelRef === undefined && this.snapshot.threadRef === undefined && this.snapshot.messages !== true) return
    const { channelRef: _channelRef, taskRef: _taskRef, threadRef: _threadRef, taskNumber: _taskNumber, threadOrigin: _threadOrigin, focusSequence: _focusSequence, locateMessageRef: _locateMessageRef, tasks: _tasks, topics: _topics, messages: _messages, messageMemberId: _messageMemberId, ...base } = this.snapshot
    this.snapshot = { ...base, sessionHistory: memberId }
    this.commit()
  }

  private clearSessionHistory(): void {
    if (this.snapshot.sessionHistory === undefined) return
    const { sessionHistory: _sessionHistory, ...base } = this.snapshot
    this.snapshot = base
    this.commit()
  }

  private clearChannel(): void {
    const { channelRef: _channelRef, ...base } = this.snapshot
    if (this.snapshot.channelRef === undefined) return
    this.snapshot = base
    this.commit()
  }

  private setThread(threadRef: AgentTeamThreadRef | undefined, channelRef?: AgentTeamChannelRef, taskRef?: AgentTeamTaskRef, taskNumber?: number, origin?: TeamThreadOrigin, focusSequence?: number, locateMessageRef?: AgentTeamMessageRef, locateMemberId?: AgentTeamMemberId): void {
    const archiveMemberId = locateMemberId ?? (origin === 'messages' ? this.snapshot.messageMemberId : undefined)
    if (this.snapshot.threadRef === threadRef && this.snapshot.taskRef === taskRef && this.snapshot.channelRef === channelRef && this.snapshot.taskNumber === taskNumber && this.snapshot.threadOrigin === origin && this.snapshot.focusSequence === focusSequence && this.snapshot.locateMessageRef === locateMessageRef && this.snapshot.messageMemberId === archiveMemberId && this.snapshot.tasks !== true && this.snapshot.topics !== true && this.snapshot.messages !== true && this.snapshot.sessionHistory === undefined) return
    if (threadRef === undefined) {
      const { taskRef: _taskRef, threadRef: _threadRef, taskNumber: _taskNumber, threadOrigin: _threadOrigin, focusSequence: _focusSequence, locateMessageRef: _locateMessageRef, messageMemberId: _messageMemberId, sessionHistory: _sessionHistory, ...base } = this.snapshot
      this.snapshot = base
    } else {
      const { channelRef: _channelRef, taskRef: _taskRef, threadRef: _threadRef, taskNumber: _taskNumber, threadOrigin: _threadOrigin, focusSequence: _focusSequence, locateMessageRef: _locateMessageRef, messageMemberId: _messageMemberId, tasks: _tasks, topics: _topics, messages: _messages, sessionHistory: _sessionHistory, ...base } = this.snapshot
      this.snapshot = {
        ...base,
        threadRef,
        ...(archiveMemberId === undefined ? {} : { messageMemberId: archiveMemberId }),
        ...(channelRef === undefined ? {} : { channelRef }),
        ...(taskRef === undefined ? {} : { taskRef }),
        ...(taskNumber === undefined ? {} : { taskNumber }),
        ...(origin === undefined ? {} : { threadOrigin: origin }),
        ...(focusSequence === undefined ? {} : { focusSequence }),
        ...(locateMessageRef === undefined ? {} : { locateMessageRef }),
      }
    }
    this.commit()
  }

  /** Back from the open Thread to the list it was entered from, else its Channel. */
  private leaveThread(): void {
    const origin = this.snapshot.threadOrigin
    if (origin === 'tasks') { this.setTasks(); return }
    if (origin === 'messages') { this.setMessages(this.snapshot.messageMemberId); return }
    this.setThread(undefined)
  }

  private commit(): void {
    persistSnapshot(this.snapshot)
    for (const listener of this.listeners) listener()
  }

}

export { STORAGE_KEY }
