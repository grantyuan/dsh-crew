import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type {
  AgentTeamClientMemberStatus,
  AgentTeamChannelRef,
  AgentTeamConfirmationToken,
  AgentTeamMemberId,
  AgentTeamMessageRef,
  AgentTeamModelSelection,
  AgentTeamRequestId,
  AgentTeamTaskRef,
  AgentTeamThreadFact,
  AgentTeamThreadHistory,
  AgentTeamThreadReadFact,
  AgentTeamThreadRef,
  AgentTeamView,
} from '@grantyuan/dsh-crew/types'
import type { WorkspaceId } from '@deepseek-ai/dsh-api-workspace-controller/client'
import { Button, DisclosureRow, IconChevronLeftOutlineRegular, IconChecklistOutlineRegular, IconRefreshOutlineRegular, Modal, Pill } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { TeamPagePayload } from './slots.ts'
import type { TeamThreadOrigin } from './navigation.ts'
import type { TeamDraftKey, TeamDraftStore } from './drafts.ts'
import { TeamComposer } from './TeamComposer.tsx'
import { diagnosticText, TeamPresenceDot } from './TeamPresenceDot.tsx'
import { TeamMessage } from './TeamMessage.tsx'
import { TeamRunDivider } from './TeamRunDivider.tsx'
import { TeamThreadDigest } from './TeamThreadDigest.tsx'
import { ModelPickerField } from './TeamMemberEditor.tsx'
import { firstSentence, formatActivity, formatClaimState, formatRiskClass, formatTaskStatus, formatTaskTitle, mentionNameOf, mentionNamesOf, mentionedMemberIds, replyQuoteSummary, taskStatusDot, type MentionHandle } from './team-formatters.ts'
import { TeamStateDot } from './TeamStateDot.tsx'
import { mintRequestId, uploadComposerFiles } from './requests.ts'
import { daySeparatorLabel, isRunGap, timelineDayKey } from './team-separators.ts'
import { useTimelineScroll } from './timeline-scroll.ts'
import { hostTaskRefLookup, jumpToTaskThread } from './refs.ts'
import { hostThreadRefLookup, jumpToThread } from './refs.ts'
import { rosterChannelName, rosterMember, TEAM_ASSISTANT_MEMBER_ID, TEAM_ASSISTANT_NAME } from './refs.ts'
import css from './conversation.module.css'
import threadCss from './thread.module.css'

interface TeamThreadPageProps {
  readonly workspaceId: WorkspaceId
  /** The Human's own display name and avatar, from the shared identity projection. */
  readonly humanName: string
  readonly humanAvatarUrl?: string | undefined
  readonly channelRef?: AgentTeamChannelRef
  readonly taskRef?: AgentTeamTaskRef
  readonly threadRef: AgentTeamThreadRef
  readonly taskNumber?: number
  /** The Team list this Thread was entered from, deciding where Back lands. */
  readonly threadOrigin?: TeamThreadOrigin
  /**
   * One-shot locate anchor from the Message Center: after the first read, the
   * timeline walks older history until this sequence is rendered, scrolls it
   * into view, and flashes it once. A sequence no page reaches states that it
   * could not be located instead of leaving a blank scroll.
   */
  readonly focusSequence?: number
  /** Exact Message Center capability; archived locate is history-only and read-only. */
  readonly locateMessageRef?: AgentTeamMessageRef
  readonly locateMemberId?: AgentTeamMemberId
  /**
   * Whether the seat currently shows this page. A hidden seat merges arriving
   * facts into the timeline but defers their durable read, so the unread stays
   * where the reader left it; showing the seat again runs the deferred read —
   * which carries the boundary capture — and lands the reader at the bottom.
   */
  readonly visible?: boolean
  readonly backFromThread: TeamPagePayload['backFromThread']
  readonly loadChannels: TeamPagePayload['loadChannels']
  readonly readThread: TeamPagePayload['readThread']
  readonly loadThreadHistory: TeamPagePayload['loadThreadHistory']
  readonly threadObservations: TeamPagePayload['threadObservations']
  /** Human bookmark reads/writes backing the header star. */
  readonly threadFavorites: TeamPagePayload['threadFavorites']
  readonly setThreadFavorite: TeamPagePayload['setThreadFavorite']
  readonly summarizeThread: TeamPagePayload['summarizeThread']
  readonly startThreadRetro: TeamPagePayload['startThreadRetro']
  readonly loadModels: TeamPagePayload['loadModels']
  readonly subscribeChanges: TeamPagePayload['subscribeChanges']
  readonly loadMembers: TeamPagePayload['loadMembers']
  readonly drafts: TeamDraftStore
  readonly getAttachment: TeamPagePayload['getAttachment']
  readonly reply: TeamPagePayload['reply']
  readonly editMessage: TeamPagePayload['editMessage']
  readonly recallMessage: TeamPagePayload['recallMessage']
  readonly changeTask: TeamPagePayload['changeTask']
  readonly promoteThread: TeamPagePayload['promoteThread']
  readonly putAttachment: TeamPagePayload['putAttachment']
  readonly selectChannel: TeamPagePayload['selectChannel']
  readonly selectThread: TeamPagePayload['selectThread']
  readonly resolveTaskRefs: TeamPagePayload['resolveTaskRefs']
  readonly resolveThreadRefs: TeamPagePayload['resolveThreadRefs']
  readonly openMemberSession: TeamPagePayload['openMemberSession']
  readonly openTaskboardCard?: TeamPagePayload['openTaskboardCard']
  readonly t: TeamPagePayload['t']
}

type ReadProjection = Awaited<ReturnType<TeamThreadPageProps['readThread']>> extends infer Result
  ? Result extends { ok: true; value: infer Value } ? Value : never
  : never

type ThreadFactKey = string

function factKey(fact: AgentTeamThreadFact): ThreadFactKey {
  return fact.kind === 'message' ? `message:${fact.message.messageRef}` : `activity:${fact.activity.activityRef}`
}

function messageFact(message: ReadProjection['anchor'], mentions: readonly AgentTeamMemberId[] = []): AgentTeamThreadFact {
  return { kind: 'message', sequence: message.sequence, message, mentions, occurredAt: message.occurredAt }
}

/** Archived locate has no durable read receipt or unread state to advance. */
function historyReadProjection(history: AgentTeamThreadHistory): ReadProjection {
  return {
    ...(history.task === undefined ? {} : { task: history.task }),
    thread: history.thread,
    anchor: history.anchor,
    anchorMentions: history.anchorMentions,
    claims: history.claims,
    facts: [],
    readThroughSequence: 0,
    remainingUnreadCount: 0,
    consumedDirectMarkers: [],
  }
}

/**
 * A fact owns its mention array, so the rendered name list is cached against
 * that array. Every roster refresh replaces the handles map with a fresh Map of
 * identical content, so the cache compares the resolved names rather than the
 * map identity: identity stays stable while the names are unchanged, which is
 * what keeps a memoized row from re-rendering on every refresh.
 */
const mentionNamesCache = new WeakMap<readonly AgentTeamMemberId[], readonly MentionHandle[]>()

function stableMentionNames(mentions: readonly AgentTeamMemberId[], handles: ReadonlyMap<AgentTeamMemberId, string>, humanName: string): readonly MentionHandle[] {
  const names = mentionNamesOf(mentions, handles, humanName)
  const cached = mentionNamesCache.get(mentions)
  if (cached !== undefined && cached.length === names.length && cached.every((name, index) => mentionNameOf(name) === mentionNameOf(names[index]!))) return cached
  mentionNamesCache.set(mentions, names)
  return names
}

function mergeFacts(...groups: readonly (readonly AgentTeamThreadFact[])[]): readonly AgentTeamThreadFact[] {
  const byKey = new Map<ThreadFactKey, AgentTeamThreadFact>()
  for (const group of groups) for (const fact of group) byKey.set(factKey(fact), fact)
  return [...byKey.values()].sort((left, right) => left.sequence - right.sequence)
}

function minSequence(facts: readonly AgentTeamThreadFact[]): number | undefined {
  return facts.reduce<number | undefined>((minimum, fact) => minimum === undefined ? fact.sequence : Math.min(minimum, fact.sequence), undefined)
}

export function TeamThreadPage(props: TeamThreadPageProps) {
  const {
    workspaceId, humanName, humanAvatarUrl, channelRef, taskRef, threadRef, taskNumber, threadOrigin, focusSequence, locateMessageRef, locateMemberId, visible = true, backFromThread, selectChannel, selectThread, resolveTaskRefs, resolveThreadRefs, openMemberSession, openTaskboardCard, putAttachment,
    loadChannels, readThread, loadThreadHistory, threadObservations, threadFavorites, setThreadFavorite, summarizeThread, startThreadRetro,
    subscribeChanges, loadMembers, loadModels, drafts, getAttachment, reply, editMessage, recallMessage, changeTask, promoteThread, t,
  } = props
  const threadRequest = { threadRef, ...(taskRef === undefined ? {} : { taskRef }) }
  const historyRequest = { workspaceId, ...threadRequest, ...(locateMessageRef === undefined ? {} : { locateMessageRef }), ...(locateMemberId === undefined ? {} : { locateMemberId }) }
  const archivedLocate = locateMessageRef !== undefined
  const [projection, setProjection] = useState<ReadProjection>()
  const [channelView, setChannelView] = useState<AgentTeamView>()
  const [members, setMembers] = useState<readonly AgentTeamClientMemberStatus[]>([])
  // Current Thread followers; the composer ranks them first because a mention
  // to a follower delivers directly instead of entering the invite detour.
  const [followerIds, setFollowerIds] = useState<ReadonlySet<AgentTeamMemberId>>(() => new Set())
  const [currentFacts, setCurrentFacts] = useState<readonly AgentTeamThreadFact[]>([])
  const [olderFacts, setOlderFacts] = useState<readonly AgentTeamThreadFact[]>([])
  const [readFacts, setReadFacts] = useState<readonly AgentTeamThreadReadFact[]>([])
  // The boundary fixes once per open: the first read that sees unread facts
  // decides where "this open's updates" begin. Later automatic reads advance
  // the watermark and come back unflagged; they must not erase the boundary
  // the reader has already seen.
  const [boundarySequence, setBoundarySequence] = useState<number>()
  const [historyCursor, setHistoryCursor] = useState<number>()
  const [historyHasMore, setHistoryHasMore] = useState(false)
  // The Message Center's locate pass. One-shot per mount: after the first read
  // lands, walk older history until the anchored sequence is rendered, then
  // scroll that row into view and flash it once. A sequence the walk cannot
  // reach — a recalled row, or history that never contains it — states that it
  // could not be located instead of leaving the reader on a silent scroll.
  const [focusedSequence, setFocusedSequence] = useState<number>()
  const [focusMissing, setFocusMissing] = useState(false)
  const focusTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const focusRanRef = useRef(false)
  const olderFactsRef = useRef<readonly AgentTeamThreadFact[]>([])
  // Seat visibility flips without a remount, and the wake handler is a stale
  // closure: it reads visibility through this ref, while `deferredReadRef`
  // holds the durable read that hiding deferred.
  const visibleRef = useRef(visible)
  const deferredReadRef = useRef(false)
  const applyOlderFacts = (facts: readonly AgentTeamThreadFact[]): void => {
    olderFactsRef.current = mergeFacts(olderFactsRef.current, facts)
    setOlderFacts(olderFactsRef.current)
  }
  // A bounded read acknowledges at most 20 unread facts; larger backlogs need
  // continuation reads. Reads also never self-wake a change scope, so a
  // backlog beyond a handful of batches would otherwise linger forever. The
  // cap stops a pathological feed (facts arriving faster than they are read)
  // from looping without bound; the error surface keeps the remainder visible.
  const MAX_AUTO_READ_ROUNDS = 50
  const [autoReadExhausted, setAutoReadExhausted] = useState(false)
  const [newFactsCount, setNewFactsCount] = useState(0)
  // The reply draft lives in the keyed draft cache: view switches unmount
  // this page, and a refresh must not cost the half-written message either.
  // The composer owns the subscription — this page only reads a snapshot when
  // it sends, so typing never re-renders the timeline.
  const draftKey: TeamDraftKey = `thread:${threadRef}`
  const [claimsOpen, setClaimsOpen] = useState(false)
  // Early acceptance: the Human may accept while Claims are still open; the
  // confirm dialog lists exactly what will be completed with the Task.
  const [confirmingAccept, setConfirmingAccept] = useState(false)
  useEffect(() => {
    if (confirmingAccept && projection?.task?.resolution === 'accepted') setConfirmingAccept(false)
  }, [confirmingAccept, projection?.task?.resolution])
  const [replyRequestId, setReplyRequestId] = useState<AgentTeamRequestId>()
  const [confirmation, setConfirmation] = useState<AgentTeamConfirmationToken>()
  const [statusMessage, setStatusMessage] = useState<string>()
  const [pending, setPending] = useState(false)
  // Label source for the promote/accept buttons only: a reply send also raises
  // the shared `pending` gate, and must not retitle those buttons.
  const [mutating, setMutating] = useState<'promote' | 'accept' | undefined>()
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string>()
  const mountedRef = useRef(false)
  // Star state: unknown until the first favorites read lands, so the button
  // stays disabled instead of flashing the wrong glyph.
  const [favorited, setFavorited] = useState(false)
  const [favoriteLoaded, setFavoriteLoaded] = useState(false)
  const [favoritePending, setFavoritePending] = useState(false)
  // Thread retro (复盘): the Human starts an independent analysis Session; the
  // picker stays undefined until a choice, so the Host routes to its digest
  // default (leader model, then the first pinned Member, then the Host default).
  const [retroOpen, setRetroOpen] = useState(false)
  const [retroModel, setRetroModel] = useState<AgentTeamModelSelection | undefined>(undefined)
  const [retroBusy, setRetroBusy] = useState(false)
  const [retroError, setRetroError] = useState<string>()
  const submitRetro = async (): Promise<void> => {
    setRetroBusy(true)
    setRetroError(undefined)
    try {
      const result = await startThreadRetro({ workspaceId, threadRef, ...(retroModel === undefined ? {} : { model: retroModel }) })
      if (result.ok) {
        setRetroOpen(false)
        openMemberSession(result.value.sessionId)
      } else {
        setRetroError(result.error.message)
      }
    } catch (error) {
      setRetroError(error instanceof Error ? error.message : String(error))
    } finally {
      setRetroBusy(false)
    }
  }
  const currentFactsRef = useRef<readonly AgentTeamThreadFact[]>([])
  const sequenceRef = useRef(0)
  const readRequestIdRef = useRef<AgentTeamRequestId>(mintRequestId())
  const projectionRef = useRef<ReadProjection | undefined>(undefined)
  const mutationRequests = useRef(new Map<string, AgentTeamRequestId>())
  const threadLastFact = currentFacts[currentFacts.length - 1]
  const timeline = useTimelineScroll(`${currentFacts.length}:${olderFacts.length}:${threadLastFact === undefined ? '' : factKey(threadLastFact)}`)

  const updateProjection = (next: ReadProjection): void => {
    projectionRef.current = next
    setProjection(next)
    setReadFacts(next.facts)
    setBoundarySequence(current => {
      if (current !== undefined) return current
      const incoming = next.facts.filter(fact => fact.unread)
      return incoming.length === 0 ? current : minSequence(incoming.map(fact => fact.fact))
    })
    const anchor = messageFact(next.anchor, next.anchorMentions)
    const batch = [anchor, ...next.facts.map(fact => fact.fact)]
    setCurrentFacts(current => {
      const merged = mergeFacts(current, batch)
      currentFactsRef.current = merged
      return merged
    })
  }

  // Continue a bounded read while unread facts remain. Each round must mint a
  // fresh requestId: the Host replays a repeated id from its idempotency
  // cache, which would return the same batch forever. The loop terminates on
  // a zero remainder, a failed read (the existing error surface offers
  // retry), a superseding sequence, or the round cap.
  const drainUnread = async (): Promise<void> => {
    for (let round = 1; round <= MAX_AUTO_READ_ROUNDS; round += 1) {
      const snapshot = projectionRef.current
      if (snapshot === undefined || snapshot.remainingUnreadCount <= 0) return
      const beforeSequence = sequenceRef.current
      if (!await readCurrent(true)) return
      // A newer read or remount owns the tail now; it drains the remainder.
      if (!mountedRef.current || sequenceRef.current !== beforeSequence + 1) return
      // A stalled remainder (Host fault) must not spin the loop.
      if (projectionRef.current?.remainingUnreadCount === snapshot.remainingUnreadCount) return
    }
    setAutoReadExhausted(true)
  }

  // Star membership is a human bookmark, not thread state: one read per mount
  // decides the glyph, and the toggle is non-optimistic so a rejected write
  // leaves the star where it was.
  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const result = await threadFavorites({ workspaceId, limit: 100 })
        if (cancelled || !mountedRef.current) return
        if (!result.ok) return
        setFavorited(result.value.favorites.some(favorite => favorite.threadRef === threadRef))
        setFavoriteLoaded(true)
      } catch {
        // A failed read leaves the star disabled rather than lying about state.
      }
    })()
    return () => { cancelled = true }
  }, [threadRef, workspaceId, threadFavorites])

  const toggleFavorite = async (): Promise<void> => {
    if (favoritePending || !favoriteLoaded) return
    const next = !favorited
    setFavoritePending(true)
    try {
      const result = await setThreadFavorite({ requestId: mintRequestId(), workspaceId, threadRef, favorite: next })
      if (!mountedRef.current) return
      if (result.ok) setFavorited(next)
      else setStatusMessage(result.error.message)
    } catch (cause) {
      if (mountedRef.current) setStatusMessage(cause instanceof Error ? cause.message : String(cause))
    } finally {
      if (mountedRef.current) setFavoritePending(false)
    }
  }

  const readCurrent = async (newRequest = false): Promise<boolean> => {
    if (!mountedRef.current) return false
    if (newRequest) readRequestIdRef.current = mintRequestId()
    const sequence = sequenceRef.current + 1
    sequenceRef.current = sequence
    setLoading(true)
    try {
      if (archivedLocate) {
        const result = await loadThreadHistory({ ...historyRequest, limit: 20 })
        if (!mountedRef.current || sequence !== sequenceRef.current) return false
        if (!result.ok) { setError(result.error.message); return false }
        updateProjection(historyReadProjection(result.value))
        setCurrentFacts(current => {
          const merged = mergeFacts(current, result.value.facts)
          currentFactsRef.current = merged
          return merged
        })
        setHistoryCursor(result.value.cursor)
        setHistoryHasMore(result.value.hasMore)
        setError(undefined)
        return true
      }
      const result = await readThread({ requestId: readRequestIdRef.current, workspaceId, ...threadRequest })
      if (!mountedRef.current || sequence !== sequenceRef.current) return false
      if (!result.ok) { setError(result.error.message); return false }
      updateProjection(result.value)
      setError(undefined)
      return true
    } catch (cause) {
      if (mountedRef.current && sequence === sequenceRef.current) setError(cause instanceof Error ? cause.message : String(cause))
      return false
    } finally {
      if (mountedRef.current && sequence === sequenceRef.current) setLoading(false)
    }
  }

  /** One roster + view read. Answers false once the page is gone. */
  const applySupplemental = async (): Promise<boolean> => {
    try {
      const [loadedMembers, loadedView] = await Promise.all([
        loadMembers({ workspaceId }),
        loadChannels(archivedLocate
          ? { workspaceId, includeActivities: false, limit: 1 }
          : { workspaceId, ...(channelRef === undefined ? {} : { channelRef }), threadRef, includeActivities: false, limit: 1 }),
      ])
      if (!mountedRef.current) return false
      if (loadedMembers.ok) setMembers(loadedMembers.value)
      if (loadedView.ok) setChannelView(loadedView.value)
      const failure = [loadedMembers, loadedView].find(result => !result.ok)
      if (failure !== undefined && !failure.ok) setError(failure.error.message)
      return true
    } catch (cause) {
      if (mountedRef.current) setError(cause instanceof Error ? cause.message : String(cause))
      return mountedRef.current
    }
  }

  const supplementalRef = useRef<Promise<void> | undefined>(undefined)
  const supplementalPendingRef = useRef(false)
  const refreshSupplemental = (): Promise<void> => {
    supplementalPendingRef.current = true
    if (supplementalRef.current !== undefined) return supplementalRef.current
    const round = (async () => {
      // Collect synchronous scope notifications before issuing the shared read.
      await Promise.resolve()
      while (mountedRef.current && supplementalPendingRef.current) {
        supplementalPendingRef.current = false
        if (!await applySupplemental()) return
      }
    })().finally(() => {
      if (supplementalRef.current === round) supplementalRef.current = undefined
    })
    supplementalRef.current = round
    return round
  }

  const refreshPassiveFacts = async (): Promise<void> => {
    try {
      const result = await loadThreadHistory({ ...historyRequest, limit: 100 })
      if (!mountedRef.current || !result.ok) return
      const incoming = result.value.facts
      const shown = currentFactsRef.current
      if (shown.length === 0) return
      const known = new Set(shown.map(fact => factKey(fact)))
      // Facts older than everything already rendered are backfill of the
      // wider history window this fetch uses, not new updates; counting
      // them would re-flag already-read messages after every change wake.
      const newestShown = shown.reduce((maximum, fact) => Math.max(maximum, fact.sequence), 0)
      const additions = incoming.filter(fact => !known.has(factKey(fact)) && fact.sequence > newestShown)
      setCurrentFacts(current => {
        const merged = mergeFacts(current, incoming)
        currentFactsRef.current = merged
        return merged
      })
      setProjection(current => {
        const next = current === undefined ? current : { ...current, ...(result.value.task === undefined ? {} : { task: result.value.task }), thread: result.value.thread, claims: result.value.claims }
        if (next !== undefined) projectionRef.current = next
        return next
      })
      if (additions.length === 0 || archivedLocate) return
      // Every arrival while the Thread is open is acknowledged durably: the
      // timeline renders it either way, and the Human has no manual read
      // action anymore. The count only feeds the pure jump hint for a reader
      // away from the tail; a bottom-pinned reader already sees the arrivals.
      if (!timeline.isPinned()) setNewFactsCount(current => current + additions.length)
      // A hidden seat merges the arrivals without reading them: the durable
      // read — and the boundary it captures — waits for the seat to show the
      // page again, so the unread stays where the reader left it.
      if (!visibleRef.current) { deferredReadRef.current = true; return }
      // The acknowledgment outcome does not change what is on screen: a
      // failed read surfaces through the error surface, not through the count.
      await readCurrent(true)
    } catch {
      // A passive refresh is an invalidation convenience; the next explicit action rereads Host state.
    }
  }

  // The ref the wake handler's stale closure reads: visibility flips without a
  // remount, so the ref must keep step with the prop rather than the value the
  // mount render saw.
  useEffect(() => { visibleRef.current = visible }, [visible])

  // Returning to the seat restores what hiding costs: the reader lands at the
  // latest fact, and the arrivals merged while hidden get their durable read —
  // the boundary capture and the automatic drain ride along with it.
  useEffect(() => {
    if (!visible) return
    timeline.scrollToBottom()
    if (!deferredReadRef.current) return
    deferredReadRef.current = false
    void (async () => {
      if (await readCurrent(true)) await drainUnread()
    })()
  }, [visible])

  // Follower ranking is an enhancement, not a page fact: a failed observation
  // read leaves the roster order in place instead of surfacing an error.
  const refreshFollowers = async (): Promise<void> => {
    if (archivedLocate) return
    try {
      const result = await threadObservations({ workspaceId, ...threadRequest })
      if (!mountedRef.current || !result.ok) return
      setFollowerIds(new Set(result.value.followers))
    } catch {
      // The next thread-scope wake retries; ranking falls back to roster order.
    }
  }

  useEffect(() => {
    mountedRef.current = true
    // The previous mount's supplemental round must not answer for this one.
    supplementalRef.current = undefined
    supplementalPendingRef.current = false
    projectionRef.current = undefined
    setProjection(undefined)
    setChannelView(undefined)
    setMembers([])
    setFollowerIds(new Set())
    setCurrentFacts([])
    currentFactsRef.current = []
    setOlderFacts([])
    olderFactsRef.current = []
    setReadFacts([])
    setBoundarySequence(undefined)
    setHistoryCursor(undefined)
    setHistoryHasMore(false)
    setAutoReadExhausted(false)
    setNewFactsCount(0)
    setError(undefined)
    setStatusMessage(undefined)
    setFocusedSequence(undefined)
    setFocusMissing(false)
    focusRanRef.current = false
    clearTimeout(focusTimerRef.current)
    const sequence = sequenceRef.current + 1
    sequenceRef.current = sequence
    setLoading(true)
    void (async () => {
      if (archivedLocate) {
        try {
          const history = await loadThreadHistory({ ...historyRequest, limit: 20 })
          if (!mountedRef.current || sequence !== sequenceRef.current) return
          if (!history.ok) { setError(history.error.message); setLoading(false); return }
          updateProjection(historyReadProjection(history.value))
          setCurrentFacts(current => {
            const merged = mergeFacts(current, history.value.facts)
            currentFactsRef.current = merged
            return merged
          })
          setHistoryCursor(history.value.cursor)
          setHistoryHasMore(history.value.hasMore)
          timeline.scrollToBottom()
          setError(undefined)
          setLoading(false)
        } catch (cause) {
          if (mountedRef.current && sequence === sequenceRef.current) {
            setError(cause instanceof Error ? cause.message : String(cause))
            setLoading(false)
          }
        }
        return
      }
      // One parallel round covers the whole first paint. The durable read no
      // longer wakes any change scope; only the subscription baseline can
      // request a catch-up while this first paint is loading.
      const [read, history, observations] = await Promise.all([
        readThread({ requestId: readRequestIdRef.current, workspaceId, ...threadRequest }),
        loadThreadHistory({ ...historyRequest, limit: 20 }).catch(() => undefined),
        threadObservations({ workspaceId, ...threadRequest }).catch(() => undefined),
      ])
      if (!mountedRef.current || sequence !== sequenceRef.current) return
      if (!read.ok) {
        setError(read.error.message)
        setLoading(false)
        return
      }
      updateProjection(read.value)
      // The Thread opens at the latest fact; the unread boundary stays
      // rendered as information, but reading is automatic from here on.
      timeline.scrollToBottom()
      if (history !== undefined && history.ok) {
        setCurrentFacts(current => {
          const merged = mergeFacts(current, history.value.facts)
          currentFactsRef.current = merged
          return merged
        })
        setHistoryCursor(history.value.cursor)
        setHistoryHasMore(history.value.hasMore)
      }
      if (observations !== undefined && observations.ok) setFollowerIds(new Set(observations.value.followers))
      setError(undefined)
      setLoading(false)
      await drainUnread()
    })()
    void refreshSupplemental()
    const disposers = [
      subscribeChanges({ kind: 'thread', threadRef }, update => {
        if (!mountedRef.current) return
        if (update.type === 'failed') { setError(update.message); return }
        void refreshPassiveFacts()
        // Attention changes wake this scope too; keep the mention ranking current.
        void refreshFollowers()
      }),
      subscribeChanges({ kind: 'workspace', workspaceId }, update => {
        if (!mountedRef.current) return
        if (update.type === 'failed') { setError(update.message); return }
        void refreshSupplemental()
      }),
      // Presence transitions commit nothing: only the member rows move, so
      // the roster refresh rides the same supplemental fetch as workspace
      // membership changes, leaving the timeline untouched.
      subscribeChanges({ kind: 'presence', workspaceId }, update => {
        if (!mountedRef.current) return
        if (update.type === 'failed') { setError(update.message); return }
        void refreshSupplemental()
      }),
    ]
    return () => {
      mountedRef.current = false
      sequenceRef.current += 1
      clearTimeout(focusTimerRef.current)
      for (const dispose of disposers) dispose()
    }
  }, [workspaceId, taskRef, threadRef, locateMessageRef, locateMemberId])

  // Returning to the bottom is the reader's answer to the jump hint: the
  // arrivals are on screen, their durable read already happened (or will be
  // retried by the next change wake), and the hint has nothing left to say.
  useEffect(() => {
    if (newFactsCount > 0 && timeline.isPinned()) setNewFactsCount(0)
  }, [newFactsCount, currentFacts, olderFacts, timeline])

  // The hint answers "where is the tail?"; the moment the reader is back
  // within the follow margin — by the jump click or their own scroll — it
  // must go away even when no render follows that position change.
  const handleTimelineScroll = (): void => {
    timeline.onScroll()
    if (timeline.isPinned()) setNewFactsCount(0)
  }

  const loadOlder = async (): Promise<void> => {
    if (historyHasMore === false && historyCursor === undefined) return
    const beforeSequence = historyCursor ?? minSequence(currentFactsRef.current)
    if (beforeSequence === undefined) return
    setLoading(true)
    try {
      const result = await loadThreadHistory({ ...historyRequest, beforeSequence, limit: 20 })
      if (!mountedRef.current) return
      if (!result.ok) { setError(result.error.message); return }
      applyOlderFacts(result.value.facts)
      setHistoryCursor(result.value.cursor)
      setHistoryHasMore(result.value.hasMore)
      setError(undefined)
    } catch (cause) {
      if (mountedRef.current) setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      if (mountedRef.current) setLoading(false)
    }
  }

  // The locate pass the Message Center's 「定位」 asks for. It waits for the
  // first read, pages older history until the anchored sequence is rendered or
  // the Host reports the actual beginning, then scrolls the row to the middle
  // of the viewport and flashes it once. The pass owns the viewport from its
  // first page: the follow margin would scroll back to the tail on every
  // prepended page otherwise. Each request stays bounded at 100 facts.
  useEffect(() => {
    if (focusSequence === undefined || focusRanRef.current) return
    if (loading || projection === undefined) return
    focusRanRef.current = true
    void (async () => {
      timeline.unpin()
      let cursor: number | undefined
      let located = false
      while (true) {
        const loaded = [...olderFactsRef.current, ...currentFactsRef.current]
        if (loaded.some(fact => fact.sequence === focusSequence)) { located = true; break }
        const before = cursor ?? focusSequence + 1
        if (before === undefined) break
        let result: Awaited<ReturnType<typeof loadThreadHistory>>
        try {
          result = await loadThreadHistory({ ...historyRequest, beforeSequence: before, limit: 100 })
        } catch { break }
        if (!mountedRef.current || !result.ok) break
        applyOlderFacts(result.value.facts)
        cursor = result.value.cursor
        if (result.value.facts.some(fact => fact.sequence === focusSequence)) { located = true; break }
        if (!result.value.hasMore || result.value.facts.length === 0 || cursor >= before) break
      }
      if (!mountedRef.current) return
      if (!located) { setFocusMissing(true); return }
      // React 19 may defer the prepend commit past the first frame, so the
      // located row can be absent when the frame callback runs: retry across
      // frames until the row exists, and only then fall back to the missing
      // flag — the scroll and one-shot flash stay exactly as strong.
      const scrollFocusedRow = (attempt: number): void => {
        if (!mountedRef.current) return
        const row = timeline.ref.current?.querySelector<HTMLElement>(`[data-sequence="${focusSequence}"]`)
        if (row !== undefined && row !== null) {
          row.scrollIntoView({ block: 'center' })
          setFocusedSequence(focusSequence)
          focusTimerRef.current = setTimeout(() => { setFocusedSequence(current => current === focusSequence ? undefined : current) }, 2600)
          return
        }
        if (attempt < 8) requestAnimationFrame(() => scrollFocusedRow(attempt + 1))
        else setFocusMissing(true)
      }
      requestAnimationFrame(() => scrollFocusedRow(0))
    })()
    // The one-shot ref keeps re-runs of this effect no-ops; teardown rides the
    // page's own `mountedRef`, like every other async pass here.
  }, [focusSequence, loading, projection, workspaceId, taskRef, threadRef, locateMessageRef, locateMemberId])

  const activeProjection = projection
  const task = activeProjection?.task
  const thread = activeProjection?.thread
  const resolvedTaskNumber = taskNumber ?? channelView?.taskNumbers.find(entry => entry.taskRef === task?.taskRef)?.taskNumber
  const taskTitle = activeProjection === undefined ? undefined : formatTaskTitle(activeProjection.anchor.body)
  const taskClaims = activeProjection?.claims ?? []
  const effectiveChannelRef = task?.channelRef ?? channelRef
  const channelMemberIds = useMemo(() => new Set(channelView?.members.filter(item => item.channelRef === effectiveChannelRef).map(item => item.memberId) ?? []), [channelView, effectiveChannelRef])
  const channelMembers = members.filter(status => channelMemberIds.size === 0 || channelMemberIds.has(status.member.memberId))
  const mentionHandlesMap = useMemo(() => new Map(members.map(status => [status.member.memberId, status.member.handle.replace(/^@/, '')])), [members])
  const unreadIndex = useMemo(() => {
    const all = mergeFacts(
      ...(activeProjection === undefined ? [] : [[messageFact(activeProjection.anchor, activeProjection.anchorMentions)]]),
      readFacts.map(fact => fact.fact),
      currentFacts,
    )
    return boundarySequence === undefined ? -1 : all.findIndex(fact => fact.sequence >= boundarySequence)
  }, [activeProjection?.anchor, boundarySequence, readFacts, currentFacts])

  const memberName = (memberId: AgentTeamMemberId): string => {
    if (memberId === channelView?.humanMemberId) return humanName
    if (memberId === TEAM_ASSISTANT_MEMBER_ID) return TEAM_ASSISTANT_NAME
    const status = members.find(candidate => candidate.member.memberId === memberId)
    return status === undefined ? t('memberUnknown') : `@${status.member.handle}`
  }

  const messageSender = (fact: AgentTeamThreadFact): AgentTeamMemberId | undefined =>
    fact.kind === 'message' ? fact.message.sender : undefined

  const [pendingFiles, setPendingFiles] = useState<readonly File[]>([])

  // Branded-ref navigation for message bodies: channel refs hop to the
  // Channel; thread and task refs cited here resolve through the Host and
  // jump to their home Channel. Unresolvable refs never become links (see
  // TeamMessage), so this path only fires for refs the Host already confirmed.
  // Identity-stable: a fresh closure per render would defeat TeamMessage's memo.
  const openRef = useCallback((ref: string): void => {
    if (ref.startsWith('channel:') && ref !== channelRef) {
      selectChannel(ref as AgentTeamChannelRef)
      return
    }
    if (ref.startsWith('thread:') && ref !== threadRef) {
      // Another Thread cited here: resolve its home Channel and jump.
      jumpToThread(resolveThreadRefs, workspaceId, ref as AgentTeamThreadRef, selectThread)
      return
    }
    if (ref.startsWith('task:') && ref !== taskRef) {
      // Another Task cited here: resolve its home Channel and jump.
      jumpToTaskThread(resolveTaskRefs, workspaceId, ref as AgentTeamTaskRef, selectThread)
    }
  }, [channelRef, threadRef, taskRef, workspaceId, selectChannel, selectThread, resolveTaskRefs, resolveThreadRefs])

  const lookupTaskRefs = useMemo(() => hostTaskRefLookup(resolveTaskRefs, workspaceId), [resolveTaskRefs, workspaceId])
  const lookupThreadRefs = useMemo(() => hostThreadRefLookup(resolveThreadRefs, workspaceId), [resolveThreadRefs, workspaceId])
  // Roster chips resolve synchronously from loaded data: channel names from
  // the Channel view, member facts from the member list. Anything outside the
  // loaded window stays plain text — the same rule unresolvable Task/Thread
  // refs follow. The lookups key on roster content, not array identity: every
  // refresh hands over fresh arrays, and the memoized rows must survive
  // change bursts that leave the roster itself untouched.
  const rosterKey = useMemo(() => [
    (channelView?.channels ?? []).map(channel => `${channel.channelRef}=${channel.name}=${channel.state}`).join(','),
    members.map(status => `${status.member.memberId}=${status.member.handle}=${status.member.sessionId}=${status.availability}`).join(','),
    channelView?.humanMemberId ?? '',
  ].join(';'), [channelView, members])
  const channelNameOf = useMemo(() => {
    const channels = channelView?.channels ?? []
    return (ref: AgentTeamChannelRef): string | undefined => rosterChannelName(channels, ref)
  }, [rosterKey])
  const memberOf = useMemo(() => {
    const humanMemberId = channelView?.humanMemberId
    return (ref: AgentTeamMemberId) => rosterMember(members, humanMemberId, humanName, ref)
  }, [rosterKey, humanName])

  // Human correction flows over the Human's own Messages. Both dialogs are
  // page-scoped: the timeline stays a pure renderer, and each commit rides the
  // Thread-scope change subscription back into a fresh read.
  const [editing, setEditing] = useState<{ readonly messageRef: AgentTeamMessageRef; readonly body: string }>()
  const [editBusy, setEditBusy] = useState(false)
  const [editError, setEditError] = useState<string>()
  const [recalling, setRecalling] = useState<{ readonly messageRef: AgentTeamMessageRef; readonly mode: 'retracted' | 'deleted' }>()
  const [recallBusy, setRecallBusy] = useState(false)
  const [recallError, setRecallError] = useState<string>()
  // The Message the composer currently answers: the chip names it above the
  // draft, and the send prepends the quote so the Agent reads which Message
  // the answer resolves. Page state — a view switch remounts the page and the
  // answer dies with it, never leaking into another Thread's draft.
  const [replyTarget, setReplyTarget] = useState<{ readonly handle: string; readonly summary: string }>()

  const openEditMessage = useCallback((messageRef: AgentTeamMessageRef, body: string) => {
    setEditError(undefined)
    setEditing({ messageRef, body })
  }, [])

  const openRecallMessage = useCallback((messageRef: AgentTeamMessageRef, mode: 'retracted' | 'deleted') => {
    setRecallError(undefined)
    setRecalling({ messageRef, mode })
  }, [])

  // Identity-stable for the memoized rows: the sender's handle resolves from
  // the loaded roster at pick time, so the quote names who the answer reaches.
  // The lookup reads a ref because every supplemental round delivers a fresh
  // roster array, and a callback identity tied to it would re-render every
  // memoized row on each unrelated change.
  const replyLookupRef = useRef({ channelView, humanName, members, t })
  replyLookupRef.current = { channelView, humanName, members, t }
  const openReplyMessage = useCallback((_messageRef: AgentTeamMessageRef, body: string, sender: AgentTeamMemberId) => {
    const lookup = replyLookupRef.current
    const handle = sender === lookup.channelView?.humanMemberId ? lookup.humanName
      : sender === TEAM_ASSISTANT_MEMBER_ID ? TEAM_ASSISTANT_NAME
      : lookup.members.find(candidate => candidate.member.memberId === sender)?.member.handle ?? lookup.t('memberUnknown')
    setReplyTarget({ handle, summary: replyQuoteSummary(body) })
  }, [])

  const submitEdit = async (): Promise<void> => {
    if (editing === undefined || editBusy) return
    setEditBusy(true)
    setEditError(undefined)
    try {
      const result = await editMessage({ requestId: mintRequestId(), workspaceId, messageRef: editing.messageRef, body: editing.body })
      if (!result.ok) { setEditError(result.error.message); return }
      setEditing(undefined)
    } catch (cause) {
      setEditError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setEditBusy(false)
    }
  }

  const submitRecall = async (): Promise<void> => {
    if (recalling === undefined || recallBusy) return
    setRecallBusy(true)
    setRecallError(undefined)
    try {
      const result = await recallMessage({ requestId: mintRequestId(), workspaceId, messageRef: recalling.messageRef, mode: recalling.mode })
      if (!result.ok) { setRecallError(result.error.message); return }
      setRecalling(undefined)
    } catch (cause) {
      setRecallError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setRecallBusy(false)
    }
  }

  const renderFact = (fact: AgentTeamThreadFact, grouped = false) => {
    if (fact.kind === 'message') {
      const sender = memberName(fact.message.sender)
      const senderStatus = members.find(candidate => candidate.member.memberId === fact.message.sender)
      const human = fact.message.sender === channelView?.humanMemberId
      return <TeamMessage
        key={factKey(fact)}
        senderName={sender}
        memberId={fact.message.sender}
        human={human}
        {...(human && humanAvatarUrl !== undefined ? { avatarUrl: humanAvatarUrl } : {})}
        body={fact.message.body}
        attachments={fact.message.attachments}
        loadAttachment={getAttachment}
        t={t}
        occurredAt={fact.message.occurredAt}
        mentionNames={stableMentionNames(fact.mentions, mentionHandlesMap, humanName)}
        onOpenRef={openRef}
        onResolveTaskRefs={lookupTaskRefs}
        onResolveThreadRefs={lookupThreadRefs}
        channelNameOf={channelNameOf}
        memberOf={memberOf}
        onOpenMemberSession={openMemberSession}
        onOpenTaskboardCard={openTaskboardCard}
        grouped={grouped}
        messageRef={fact.message.messageRef}
        editable={!archivedLocate && human && fact.message.recalledAt === undefined}
        replyable={!archivedLocate && !human && fact.message.recalledAt === undefined}
        onEditMessage={openEditMessage}
        onRecallMessage={openRecallMessage}
        onReplyMessage={openReplyMessage}
        recalled={fact.message.recalledAt !== undefined}
        dataSequence={fact.sequence}
        {...(fact.sequence === focusedSequence ? { focused: true } : {})}
        {...(senderStatus === undefined ? {} : { senderTitle: senderStatus.member.description })}
      />
    }
    return <p className={threadCss.activityRow} key={factKey(fact)}><span className={threadCss.activityMark} aria-hidden="true" /><span className={threadCss.activityText}>{formatActivity(fact.activity, { t, actorName: memberName, claims: taskClaims })}</span></p>
  }

  /** One run = one same-sender reply turn; activities, the unread boundary, and day changes break runs. */
  const renderFactBlocks = (facts: readonly AgentTeamThreadFact[], boundaryIndex: number | undefined): ReactNode[] => {
    const nodes: ReactNode[] = []
    let run: AgentTeamThreadFact[] = []
    let lastDay: string | undefined
    const flushRun = () => {
      if (run.length > 0) {
        nodes.push(
          <div className={css.messageRun} key={`run-${factKey(run[0]!)}`}>
            {run.map((entry, entryIndex) => {
              const previous = entryIndex > 0 ? run[entryIndex - 1] : undefined
              const turnGap = entry.kind === 'message' && isRunGap(previous?.kind === 'message' ? previous.message.occurredAt : undefined, entry.message.occurredAt)
              return <Fragment key={factKey(entry)}>
                {turnGap && <TeamRunDivider occurredAt={entry.message.occurredAt} />}
                {renderFact(entry, entryIndex > 0)}
              </Fragment>
            })}
          </div>,
        )
      }
      run = []
    }
    facts.forEach((fact, index) => {
      const occurredAt = fact.kind === 'message' ? fact.message.occurredAt : undefined
      if (occurredAt !== undefined) {
        const day = timelineDayKey(occurredAt)
        if (lastDay !== undefined && day !== lastDay) {
          flushRun()
          nodes.push(<p className={threadCss.daySeparator} key={`day-${index}`}><span>{daySeparatorLabel(occurredAt)}</span></p>)
        }
        lastDay = day
      }
      // The boundary separates this open's updates from the live timeline, so
      // it breaks the run like an activity or a day change — it must fire even
      // when the fact at its index would continue the previous same-sender run.
      if (boundaryIndex === index) {
        flushRun()
        nodes.push(<p key={`boundary-${index}`} className={threadCss.unreadBoundary} role="separator"><span>{t('unreadBoundary')}</span></p>)
      }
      const sender = messageSender(fact)
      if (sender !== undefined && run.length > 0 && sender === messageSender(run[run.length - 1]!)) {
        run.push(fact)
        return
      }
      flushRun()
      if (sender !== undefined) run.push(fact)
      else nodes.push(<Fragment key={factKey(fact)}>{renderFact(fact)}</Fragment>)
    })
    flushRun()
    return nodes
  }

  const refreshAfterFence = async (): Promise<void> => {
    timeline.scrollToBottom()
    await readCurrent(true)
    await refreshSupplemental()
    await drainUnread()
  }

  const convertToTask = async (): Promise<void> => {
    if (archivedLocate || pending || thread === undefined || task !== undefined) return
    setPending(true)
    setMutating('promote')
    setError(undefined)
    const key = 'promote'
    const requestId = mutationRequests.current.get(key) ?? mintRequestId()
    mutationRequests.current.set(key, requestId)
    try {
      const result = await promoteThread({ requestId, workspaceId, threadRef, baseRevision: thread.revision })
      if (!result.ok) { setError(result.error.message); return }
      if (result.value.kind === 'committed') {
        mutationRequests.current.delete(key)
        const committed = result.value as Extract<typeof result.value, { kind: 'committed' }>
        setProjection(current => current === undefined ? current
          : { ...current, task: committed.task, thread: committed.thread })
        setCurrentFacts(current => {
          const merged = mergeFacts(current, [{ kind: 'activity', sequence: committed.activity.sequence, activity: committed.activity, occurredAt: committed.receipt.occurredAt }])
          currentFactsRef.current = merged
          return merged
        })
        await readCurrent(true)
        await refreshSupplemental()
      } else if (result.value.kind === 'unread_required') {
        setError(t('unreadRequired', { count: result.value.unreadCount }))
        mutationRequests.current.delete(key)
        await refreshAfterFence()
      } else {
        setError(t('staleRevision'))
        mutationRequests.current.delete(key)
        await refreshPassiveFacts()
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setPending(false)
      setMutating(undefined)
    }
  }

  const mutateTask = async (action: 'accept' | 'close' | 'reopen'): Promise<void> => {
    if (archivedLocate || pending || task === undefined || thread === undefined) return
    setPending(true)
    if (action === 'accept') setMutating('accept')
    setError(undefined)
    const key = `task:${action}`
    const requestId = mutationRequests.current.get(key) ?? mintRequestId()
    mutationRequests.current.set(key, requestId)
    try {
      const result = await changeTask({ requestId, workspaceId, taskRef: task.taskRef, action, baseRevision: thread.revision })
      if (!result.ok) { setError(result.error.message); return }
      if (result.value.kind === 'committed') {
        mutationRequests.current.delete(key)
        const committed = result.value as Extract<typeof result.value, { kind: 'committed' }>
        setProjection(current => current === undefined ? current : { ...current, task: committed.task, thread: committed.thread, claims: committed.claims })
        setCurrentFacts(current => {
          const merged = mergeFacts(current, [{ kind: 'activity', sequence: committed.activity.sequence, activity: committed.activity, occurredAt: committed.receipt.occurredAt }])
          currentFactsRef.current = merged
          return merged
        })
        await readCurrent(true)
        await refreshSupplemental()
      } else if (result.value.kind === 'unread_required') {
        setError(t('unreadRequired', { count: result.value.unreadCount }))
        mutationRequests.current.delete(key)
        await refreshAfterFence()
      } else {
        setError(t('staleRevision'))
        mutationRequests.current.delete(key)
        await refreshPassiveFacts()
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setPending(false)
      setMutating(undefined)
    }
  }

  // Editing the draft invalidates one-shot send state: a confirmation token,
  // the retained requestId, and the status line. Every setter returns the same
  // state when there is nothing to clear, so a keystroke does not re-render the
  // timeline now that the composer owns the draft.
  const clearSendState = useCallback((): void => {
    setConfirmation(current => current === undefined ? current : undefined)
    setReplyRequestId(current => current === undefined ? current : undefined)
    setStatusMessage(current => current === undefined ? current : undefined)
  }, [])

  const sendReply = async (): Promise<void> => {
    // Read the draft at send time: this page no longer subscribes to it, so a
    // captured render value would be stale after the composer's own edits.
    const { draft, recipients } = drafts.getSnapshot(draftKey)
    if (archivedLocate || pending || thread === undefined || draft.trim() === '') return
    // The quoted target travels inside the body, so the Host's own mention
    // scan resolves the answer to the Agent that wrote the quoted Message.
    const replyPrefix = replyTarget === undefined ? '' : t('replyQuotePrefix', { handle: replyTarget.handle, summary: replyTarget.summary })
    const body = `${replyPrefix}${draft.trim()}`
    const id = replyRequestId ?? mintRequestId()
    setReplyRequestId(id)
    setPending(true)
    setError(undefined)
    try {
      // Upload chosen files first; any failure aborts the reply with the
      // existing error surface and keeps the chips for a retry.
      const upload = await uploadComposerFiles(putAttachment, workspaceId, pendingFiles)
      if (!upload.ok) {
        setError(upload.error)
        return
      }
      const attachmentIds = upload.attachmentIds
      const result = await reply({ requestId: id, workspaceId, threadRef, ...(task === undefined ? {} : { taskRef: task.taskRef }), body, baseRevision: thread.revision, recipients: [...recipients].sort(), ...(attachmentIds.length === 0 ? {} : { attachments: attachmentIds }), ...(confirmation === undefined ? {} : { confirmationToken: confirmation }) })
      if (!result.ok) {
        setError(result.error.message)
        return
      }
      if (result.value.kind === 'committed') {
        const committed = result.value as Extract<typeof result.value, { kind: 'committed' }>
        // The optimistic row chips what the Host is about to report: a
        // hand-typed `@Handle` delivers exactly like a picked recipient, and the
        // committed facts replace this row as soon as they arrive. The quoted
        // prefix is part of the body, so its handle counts here too.
        const optimisticMentions = [...new Set([...recipients, ...mentionedMemberIds(body, channelMembers)])].sort()
        setCurrentFacts(current => {
          const merged = mergeFacts(current, [{ kind: 'message', sequence: committed.message.sequence, message: committed.message, mentions: optimisticMentions, occurredAt: committed.receipt.occurredAt }])
          currentFactsRef.current = merged
          return merged
        })
        setProjection(current => current === undefined ? current : { ...current, ...(committed.task === undefined ? {} : { task: committed.task }), thread: committed.thread })
        drafts.clear(draftKey)
        setPendingFiles([])
        setReplyTarget(undefined)
        setReplyRequestId(undefined)
        setConfirmation(undefined)
        setStatusMessage(undefined)
        await refreshSupplemental()
      } else if (result.value.kind === 'confirmation_required') {
        setConfirmation(result.value.confirmationToken)
        setStatusMessage(t('mentionConfirmation'))
      } else if (result.value.kind === 'unread_required') {
        setError(t('unreadRequired', { count: result.value.unreadCount }))
        setConfirmation(undefined)
        setStatusMessage(undefined)
        setReplyRequestId(undefined)
        await refreshAfterFence()
      } else if (result.value.kind === 'stale_revision') {
        setError(t('staleRevision'))
        setConfirmation(undefined)
        setStatusMessage(undefined)
        setReplyRequestId(undefined)
        await refreshPassiveFacts()
      } else {
        setError(t('memberNotFollowing', { ids: result.value.memberIds.map(memberId => `@${members.find(candidate => candidate.member.memberId === memberId)?.member.handle ?? memberId}`).join(', ') }))
        setConfirmation(undefined)
        setStatusMessage(undefined)
        setReplyRequestId(undefined)
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally { setPending(false) }
  }

  const currentFactsWithAnchor = mergeFacts(activeProjection === undefined ? [] : [messageFact(activeProjection.anchor, activeProjection.anchorMentions)], currentFacts)
  const unreadBoundary = unreadIndex >= 0 ? unreadIndex : undefined
  // One row per erroring Member holding a live Claim. The row shows the
  // diagnostic's structured class — the localizable axis — beside the first
  // sentence of the Host's own reason; the full English text moves to the
  // row's title.
  const risks = taskClaims.filter(claim => claim.state === 'active').flatMap(claim => {
    const status = members.find(candidate => candidate.member.memberId === claim.owner)
    if (status?.presence !== 'error') return []
    const risk = formatRiskClass(status, t)
    const detail = diagnosticText(status)
    return [{
      claim, status, ...risk,
      reason: detail === '' ? t('statusError') : firstSentence(detail),
      full: detail === '' ? t('statusError') : detail,
    }]
  })
  // The Team list this Thread was entered from owns the Back target: Tasks or
  // Message Center returns to that list, a Channel origin returns to its
  // timeline, and a Thread restored without either returns further.
  const backLabel = threadOrigin === 'tasks' ? t('backToTasks')
    : threadOrigin === 'messages' ? t('backToMessages')
    : channelRef === undefined ? t('backToWorkspace')
    : t('backToChannel')

  return <main className={css.surface} data-team-thread={threadRef}>
    <div className={css.surfaceHeader}>
      <div className={css.backRow}><Button size="sm" icon={<IconChevronLeftOutlineRegular />} onClick={backFromThread}>{backLabel}</Button></div>
      {/* The locate pass reports a sequence it could not reach here, above an
          otherwise normal timeline — the Thread still opens and reads. */}
      {focusMissing && <p className={threadCss.focusMissing} role="status">{t('messagesLocateFailed')}</p>}
      <header className={css.headerRow}>
        <div className={css.headerCopy}>
          <div className={threadCss.titleLine}>
            <h1>{task === undefined ? t('threadLabel') : t('taskLabel', { number: resolvedTaskNumber ?? '…' })}</h1>
            {task !== undefined && <Pill><TeamStateDot size={8} state={taskStatusDot(task.status)} />{formatTaskStatus(task.status, t)}</Pill>}
          </div>
          {taskTitle !== undefined && taskTitle !== '' && <p className={threadCss.taskTitle} title={taskTitle}>{taskTitle}</p>}
        </div>
        {!archivedLocate && task === undefined && thread !== undefined && <div className={css.headerActions}>
          <Button size="sm" variant="primary" disabled={pending} onClick={() => { void convertToTask() }}>{mutating === 'promote' ? t('promotingTask') : t('promoteToTask')}</Button>
        </div>}
        {/* Open tasks act here; an accepted Thread keeps its header reopen. Reopen for a
            closed Thread lives only in the composer-slot closed notice. */}
        {!archivedLocate && task !== undefined && thread !== undefined && task.resolution !== 'closed' && <div className={css.headerActions}>
          {(() => {
            const activeClaims = projection?.claims.filter(claim => claim.taskRef === task.taskRef && claim.state === 'active') ?? []
            const earlyAccept = task.resolution === 'open' && task.status === 'in_progress' && activeClaims.length > 0
            // todo Tasks accept directly: the work finished outside the
            // ledger, so there is nothing to confirm and no Claims to list.
            if (!(task.status === 'in_review' || task.status === 'todo' || earlyAccept) || task.resolution !== 'open') return null
            return <Button size="sm" variant="primary" disabled={pending}
              onClick={() => { if (earlyAccept) { setConfirmingAccept(true) } else { void mutateTask('accept') } }}>{t('acceptTask')}</Button>
          })()}
          {task.resolution === 'open'
            ? <Button size="sm" variant="outline" disabled={pending} onClick={() => { void mutateTask('close') }}>{t('closeTask')}</Button>
            : <Button size="sm" variant="primary" disabled={pending} onClick={() => { void mutateTask('reopen') }}>{t('reopenTask')}</Button>}
        </div>}
        {!archivedLocate && thread !== undefined && <div className={css.headerActions}>
          <Button size="sm" variant="outline" icon={<IconRefreshOutlineRegular />} aria-label={t('pageRefresh')} title={t('pageRefresh')} onClick={() => { void readCurrent(true) }}>{t('pageRefresh')}</Button>
          <Button size="sm" variant="outline" disabled={favoritePending || !favoriteLoaded}
            aria-pressed={favorited}
            aria-label={favorited ? t('unfavoriteThread') : t('favoriteThread')}
            icon={<span aria-hidden="true">{favorited ? '★' : '☆'}</span>}
            onClick={() => { void toggleFavorite() }}>
            {favoritePending ? t('favoritingThread') : favorited ? t('unfavoriteThread') : t('favoriteThread')}
          </Button>
          <Button size="sm" variant="outline" disabled={pending || retroBusy}
            aria-label={t('retroButton')}
            onClick={() => { setRetroError(undefined); setRetroOpen(true) }}>
            {retroBusy ? t('retroStarting') : t('retroButton')}
          </Button>
        </div>}
      </header>
      {risks.length > 0 && <section className={threadCss.riskSection} aria-label={t('runtimeRisk')}>
        <h2>{t('runtimeRisk')}</h2>
        {risks.map(({ claim, status, label, sentenceKey, reason, full }) => <p className={threadCss.riskRow} key={claim.claimRef}>
          <TeamPresenceDot status={status} t={t} />
          <span title={full}><strong className={threadCss.riskClass}>{label}</strong> · {t(sentenceKey, { member: status.member.handle })} — {reason}</span>
        </p>)}
      </section>}
      {task !== undefined && thread !== undefined && (() => {
        // Recomputed here so the confirm list never shows stale rows.
        const activeClaims = projection?.claims.filter(claim => claim.taskRef === task.taskRef && claim.state === 'active') ?? []
        return <Modal
          open={confirmingAccept}
          onClose={() => { if (!pending) setConfirmingAccept(false) }}
          title={t('acceptEarlyTitle')}
          closeLabel={t('cancel')}
          footer={<>
            <Button variant="outline" disabled={pending} onClick={() => { setConfirmingAccept(false) }}>{t('cancel')}</Button>
            <Button variant="primary" disabled={pending} onClick={() => { void mutateTask('accept') }}>{mutating === 'accept' ? t('acceptingTask') : t('acceptTask')}</Button>
          </>}
        >
          <p className={css.confirmBody}>{t('acceptEarlyBody', { count: activeClaims.length })}</p>
          <ul className={css.confirmList}>
            {activeClaims.map(claim => (
              <li key={claim.claimRef}>{memberName(claim.owner)} · {claim.direction}</li>
            ))}
          </ul>
        </Modal>
      })()}
      {/* The Thread retro dialog: one analysis-model pick, then the Host spins up
          an independent Session whose scoped tool records the conclusion back here. */}
      {retroOpen && (
        <Modal
          open={retroOpen}
          onClose={() => { if (!retroBusy) setRetroOpen(false) }}
          title={t('retroTitle')}
          closeLabel={t('cancel')}
          footer={<>
            <Button variant="outline" disabled={retroBusy} onClick={() => { setRetroOpen(false) }}>{t('cancel')}</Button>
            <Button variant="primary" disabled={retroBusy} onClick={() => { void submitRetro() }}>
              {retroBusy ? t('retroStarting') : t('retroStart')}
            </Button>
          </>}
        >
          <p className={css.confirmBody}>{t('retroHint')}</p>
          <ModelPickerField
            model={retroModel}
            onModelChange={setRetroModel}
            loadModels={loadModels}
            disabled={retroBusy}
            t={t}
            fieldLabel={t('retroModelLabel')}
          />
          {retroError !== undefined && <p className={css.confirmBody} role="alert">{retroError}</p>}
        </Modal>
      )}
      {/* The Human's edit dialog: one open textarea over the current body; the
          commit re-delivers the corrected instruction to everyone who read it. */}
      <Modal
        open={editing !== undefined}
        onClose={() => { if (!editBusy) setEditing(undefined) }}
        title={t('editMessageTitle')}
        closeLabel={t('cancel')}
        footer={<>
          <Button variant="outline" disabled={editBusy} onClick={() => { setEditing(undefined) }}>{t('cancel')}</Button>
          <Button variant="primary" disabled={editBusy || editing === undefined || editing.body.trim() === ''} onClick={() => { void submitEdit() }}>{editBusy ? t('editMessageSaving') : t('editMessageSave')}</Button>
        </>}
      >
        <textarea
          className={css.messageEditArea}
          value={editing?.body ?? ''}
          rows={5}
          aria-label={t('editMessageTitle')}
          disabled={editBusy}
          onChange={event => { setEditError(undefined); setEditing(current => current === undefined ? current : { ...current, body: event.target.value }) }}
        />
        {editError !== undefined && <p className={css.confirmBody} role="alert">{editError}</p>}
      </Modal>
      {/* The withdraw/delete confirmation: both stop the instruction's running
          executors immediately; deletion additionally removes the row. */}
      <Modal
        open={recalling !== undefined}
        onClose={() => { if (!recallBusy) setRecalling(undefined) }}
        title={recalling?.mode === 'deleted' ? t('deleteMessageTitle') : t('recallMessageTitle')}
        closeLabel={t('cancel')}
        footer={<>
          <Button variant="outline" disabled={recallBusy} onClick={() => { setRecalling(undefined) }}>{t('cancel')}</Button>
          <Button variant="primary" disabled={recallBusy} onClick={() => { void submitRecall() }}>
            {recallBusy ? (recalling?.mode === 'deleted' ? t('deleteMessageDeleting') : t('recallMessageRecalling'))
              : recalling?.mode === 'deleted' ? t('deleteMessageConfirm') : t('recallMessageConfirm')}
          </Button>
        </>}
      >
        <p className={css.confirmBody}>{recalling?.mode === 'deleted' ? t('deleteMessageBody') : t('recallMessageBody')}</p>
        {recallError !== undefined && <p className={css.confirmBody} role="alert">{recallError}</p>}
      </Modal>
      {task !== undefined && thread !== undefined && <section className={threadCss.workSection} aria-label={t('claims')}>
        <DisclosureRow
          expandOnRowClick
          expandable
          open={claimsOpen}
          onToggle={() => { setClaimsOpen(current => !current) }}
          icon={<IconChecklistOutlineRegular size={14} />}
          title={`${t('claims')} · ${taskClaims.length}`}
        >
          <div className={threadCss.claimList}>
            {taskClaims.length === 0 && <p className={threadCss.emptyClaims}>{t('noClaims')}</p>}
            {taskClaims.map(claim => {
              const ownerStatus = members.find(status => status.member.memberId === claim.owner)
              return <article className={`${threadCss.claimRow}${claim.state === 'done' ? ` ${threadCss.claimRowDone}` : ''}`} key={claim.claimRef}>
                {ownerStatus === undefined ? <span /> : <TeamPresenceDot status={ownerStatus} t={t} />}
                <strong className={threadCss.claimOwner} title={memberName(claim.owner)}>{memberName(claim.owner)}</strong>
                <span className={threadCss.claimDirection}>{claim.direction}</span>
                <small className={threadCss.claimState}>{formatClaimState(claim.state, t)}</small>
              </article>
            })}
          </div>
        </DisclosureRow>
      </section>}
    </div>

    <section ref={timeline.ref} onScroll={handleTimelineScroll} className={css.timeline} aria-label={t('timelineLabel')}>
      <div className={css.timelineContent}>
        {/* The plain-language recap opens the scroll column itself — the first
            block of the very Thread it explains, so it reads top-down with the
            conversation and its async growth stays inside the scroller that
            keeps a bottom-pinned reader pinned. */}
        {!archivedLocate && projection !== undefined && thread !== undefined && <TeamThreadDigest
          workspaceId={workspaceId}
          threadRef={threadRef}
          {...(projection.task === undefined ? {} : { taskRef: projection.task.taskRef })}
          revision={thread.revision}
          summarizeThread={summarizeThread}
          reply={reply}
          disabled={pending}
          t={t}
        />}
        {loading && projection === undefined && error === undefined && <div className={css.emptySurface}><p className={css.loadingState}><span className={css.loadingMark} aria-hidden="true" />{t('loadingThread')}</p></div>}
        {projection === undefined && error !== undefined && <div className={css.errorState} role="alert"><span>{error}</span><Button size="sm" variant="outline" onClick={() => { void readCurrent() }}>{t('retry')}</Button></div>}
        {olderFacts.length > 0 && <section className={threadCss.historySection} aria-label={t('olderHistory')}><h2>{t('olderHistory')}</h2>{renderFactBlocks(olderFacts, undefined)}</section>}
        {historyHasMore && <div className={css.timelineAction}><Button size="sm" onClick={() => { void loadOlder() }}>{t('loadOlder')}</Button></div>}
        {currentFactsWithAnchor.length > 0 && <section className={threadCss.publicSection}>
          {renderFactBlocks(currentFactsWithAnchor, unreadBoundary)}
        </section>}
        {autoReadExhausted && <div className={css.timelineAction} role="alert">
          <span>{t('autoReadIncomplete')}</span>
          <Button size="sm" onClick={() => { setAutoReadExhausted(false); void drainUnread() }} disabled={loading}>{t('retry')}</Button>
        </div>}
        {newFactsCount > 0 && <div className={threadCss.newUpdates} role="status">
          <button type="button" className={threadCss.newUpdatesJump} onClick={() => { setNewFactsCount(0); timeline.scrollToBottom() }}>{t('newUpdatesJump', { count: newFactsCount })}</button>
        </div>}
      </div>
    </section>

    {projection !== undefined && thread !== undefined && !archivedLocate ? (
      task?.resolution === 'closed'
        ? <div className={threadCss.closedBar} data-team-closed>
            {error !== undefined && <p className={css.error} role="alert">{error}</p>}
            <div className={threadCss.closedNotice}>
              <span>{t('taskClosedNotice')}</span>
              <Button size="sm" variant="outline" disabled={pending} onClick={() => { void mutateTask('reopen') }}>{t('reopenTask')}</Button>
            </div>
          </div>
        : <TeamComposer
      key={draftKey}
      members={channelMembers}
      followerMemberIds={followerIds}
      drafts={drafts}
      draftKey={draftKey}
      pending={pending}
      {...(statusMessage === undefined ? {} : { confirmation: statusMessage })}
      {...(error === undefined ? {} : { error })}
      onEdit={clearSendState}
      onSubmit={() => { void sendReply() }}
      placeholder={t('replyPlaceholder')}
      {...(replyTarget === undefined ? {} : { replyTarget })}
      onCancelReplyTarget={() => { setReplyTarget(undefined) }}
      pendingFiles={pendingFiles}
      onFilesChange={setPendingFiles}
      t={t}
    />
    ) : <div />}
  </main>
}
