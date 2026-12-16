import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { AgentTeamMemberId, AgentTeamRequestId, AgentTeamTopicBroadcast, AgentTeamTopicBroadcastsRequest, AgentTeamTopicListRequest, AgentTeamTopicName, AgentTeamTopicSubscription, AgentTeamTopicSummary } from '@grantyuan/dsh-crew/types'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { Button, IconRefreshOutlineRegular, Input, Modal } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { TeamPagePayload } from './slots.ts'
import { mintRequestId } from './requests.ts'
import { formatAbsoluteTime } from './team-formatters.ts'
import css from './topics.module.css'

const PAGE_LIMIT = 50

export interface TeamTopicsPageProps {
  readonly topics: TeamPagePayload['topics']
  readonly topicBroadcasts: TeamPagePayload['topicBroadcasts']
  readonly revokeTopicSubscription: TeamPagePayload['revokeTopicSubscription']
  readonly subscribeChanges: TeamPagePayload['subscribeChanges']
  readonly t: TeamPagePayload['t']
}

interface BroadcastFilters {
  readonly topic: string
  readonly recipientMemberId: string
  readonly sourceWorkspaceId: string
  readonly from: string
  readonly to: string
}

const EMPTY_FILTERS: BroadcastFilters = { topic: '', recipientMemberId: '', sourceWorkspaceId: '', from: '', to: '' }

function instant(value: string): string | undefined {
  if (value === '') return undefined
  const parsed = new Date(value)
  return Number.isNaN(parsed.getTime()) ? undefined : parsed.toISOString()
}

function failure(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** Global, read-only Human view of the public Topic bus, with Human-only revocation. */
export function TeamTopicsPage({ topics, topicBroadcasts, revokeTopicSubscription, subscribeChanges, t }: TeamTopicsPageProps) {
  const [directory, setDirectory] = useState<readonly AgentTeamTopicSummary[]>()
  const [broadcasts, setBroadcasts] = useState<readonly AgentTeamTopicBroadcast[]>()
  const [directoryCursor, setDirectoryCursor] = useState<string>()
  const [broadcastCursor, setBroadcastCursor] = useState<string>()
  const [hasMoreBroadcasts, setHasMoreBroadcasts] = useState(false)
  const [directoryLoading, setDirectoryLoading] = useState(true)
  const [broadcastLoading, setBroadcastLoading] = useState(true)
  const [loadingMoreDirectory, setLoadingMoreDirectory] = useState(false)
  const [loadingMoreBroadcasts, setLoadingMoreBroadcasts] = useState(false)
  const [directoryError, setDirectoryError] = useState<string>()
  const [broadcastError, setBroadcastError] = useState<string>()
  const [filterInput, setFilterInput] = useState<BroadcastFilters>(EMPTY_FILTERS)
  const [filters, setFilters] = useState<BroadcastFilters>(EMPTY_FILTERS)
  const [revoking, setRevoking] = useState<AgentTeamTopicSubscription>()
  const [revokePending, setRevokePending] = useState(false)
  const [revokeError, setRevokeError] = useState<string>()
  const revokeRequestId = useRef<AgentTeamRequestId | undefined>(undefined)
  const directoryTicket = useRef(0)
  const broadcastTicket = useRef(0)
  const directoryRef = useRef<readonly AgentTeamTopicSummary[] | undefined>(undefined)
  const broadcastsRef = useRef<readonly AgentTeamTopicBroadcast[] | undefined>(undefined)
  const directoryCursorRef = useRef<string | undefined>(undefined)
  const broadcastCursorRef = useRef<string | undefined>(undefined)

  const broadcastRequest = useMemo<AgentTeamTopicBroadcastsRequest>(() => {
    const from = instant(filters.from)
    const to = instant(filters.to)
    return {
      limit: PAGE_LIMIT,
      ...(filters.topic === '' ? {} : { topic: filters.topic as AgentTeamTopicName }),
      ...(filters.recipientMemberId === '' ? {} : { recipientMemberId: filters.recipientMemberId as AgentTeamMemberId }),
      ...(filters.sourceWorkspaceId === '' ? {} : { sourceWorkspaceId: filters.sourceWorkspaceId as WorkspaceId }),
      ...(from === undefined ? {} : { from }),
      ...(to === undefined ? {} : { to }),
    }
  }, [filters])
  const filterKey = JSON.stringify(broadcastRequest)

  const loadDirectory = useCallback(async (append: boolean): Promise<void> => {
    const ticket = ++directoryTicket.current
    if (append) setLoadingMoreDirectory(true)
    else if (directoryRef.current === undefined) setDirectoryLoading(true)
    const request: AgentTeamTopicListRequest = { limit: PAGE_LIMIT, ...(append && directoryCursorRef.current !== undefined ? { cursor: directoryCursorRef.current } : {}) }
    try {
      const result = await topics(request)
      if (ticket !== directoryTicket.current) return
      if (!result.ok) {
        setDirectoryError(result.error.message)
        return
      }
      const previous = append ? directoryRef.current ?? [] : []
      const merged = [...previous, ...result.value.items.filter(item => !previous.some(existing => existing.topic === item.topic))]
      directoryRef.current = merged
      directoryCursorRef.current = result.value.nextCursor
      setDirectory(merged)
      setDirectoryCursor(result.value.nextCursor)
      setDirectoryError(undefined)
    } catch (error) {
      if (ticket === directoryTicket.current) setDirectoryError(failure(error))
    } finally {
      if (ticket === directoryTicket.current) {
        setDirectoryLoading(false)
        setLoadingMoreDirectory(false)
      }
    }
  }, [topics])

  const loadBroadcasts = useCallback(async (append: boolean): Promise<void> => {
    const ticket = ++broadcastTicket.current
    if (append) setLoadingMoreBroadcasts(true)
    else if (broadcastsRef.current === undefined) setBroadcastLoading(true)
    const request: AgentTeamTopicBroadcastsRequest = { ...broadcastRequest, ...(append && broadcastCursorRef.current !== undefined ? { cursor: broadcastCursorRef.current } : {}) }
    try {
      const result = await topicBroadcasts(request)
      if (ticket !== broadcastTicket.current) return
      if (!result.ok) {
        setBroadcastError(result.error.message)
        return
      }
      const previous = append ? broadcastsRef.current ?? [] : []
      const merged = [...previous, ...result.value.items.filter(item => !previous.some(existing => existing.broadcastId === item.broadcastId))]
      broadcastsRef.current = merged
      broadcastCursorRef.current = result.value.nextCursor
      setBroadcasts(merged)
      setBroadcastCursor(result.value.nextCursor)
      setHasMoreBroadcasts(result.value.hasMore)
      setBroadcastError(undefined)
    } catch (error) {
      if (ticket === broadcastTicket.current) setBroadcastError(failure(error))
    } finally {
      if (ticket === broadcastTicket.current) {
        setBroadcastLoading(false)
        setLoadingMoreBroadcasts(false)
      }
    }
  }, [topicBroadcasts, broadcastRequest])

  useEffect(() => {
    directoryRef.current = undefined
    directoryCursorRef.current = undefined
    setDirectory(undefined)
    setDirectoryCursor(undefined)
    setDirectoryError(undefined)
    void loadDirectory(false)
  }, [loadDirectory])

  useEffect(() => {
    broadcastsRef.current = undefined
    broadcastCursorRef.current = undefined
    setBroadcasts(undefined)
    setBroadcastCursor(undefined)
    setBroadcastError(undefined)
    void loadBroadcasts(false)
  }, [filterKey, loadBroadcasts])

  const refreshRef = useRef({ directory: loadDirectory, broadcasts: loadBroadcasts })
  refreshRef.current = { directory: loadDirectory, broadcasts: loadBroadcasts }
  useEffect(() => subscribeChanges({ kind: 'topics' }, update => {
    if (update.type === 'failed') {
      setDirectoryError(update.message)
      return
    }
    void refreshRef.current.directory(false)
    void refreshRef.current.broadcasts(false)
  }), [subscribeChanges])

  useEffect(() => () => {
    directoryTicket.current += 1
    broadcastTicket.current += 1
  }, [])

  const closeRevoke = (): void => {
    if (revokePending) return
    setRevoking(undefined)
    setRevokeError(undefined)
    revokeRequestId.current = undefined
  }

  const confirmRevoke = async (): Promise<void> => {
    if (revoking === undefined || revokePending) return
    setRevokePending(true)
    setRevokeError(undefined)
    revokeRequestId.current ??= mintRequestId()
    try {
      const result = await revokeTopicSubscription({ requestId: revokeRequestId.current, memberId: revoking.memberId, topic: revoking.topic })
      if (!result.ok) {
        setRevokeError(t('topicsRevokeFailed', { message: result.error.message }))
        return
      }
      await loadDirectory(false)
      setRevoking(undefined)
      revokeRequestId.current = undefined
    } catch (error) {
      setRevokeError(t('topicsRevokeFailed', { message: failure(error) }))
    } finally {
      setRevokePending(false)
    }
  }

  const errors = [directoryError, broadcastError].filter((message): message is string => message !== undefined)
  const loading = directoryLoading || broadcastLoading

  return <main className={css.page} data-team-topics>
    <header className={css.header}>
      <div className={css.headerTop}>
        <div>
          <h1>{t('topicsTitle')}</h1>
          <p>{t('topicsDescription')}</p>
        </div>
        <Button size="sm" variant="outline" icon={<IconRefreshOutlineRegular />} aria-label={t('pageRefresh')} title={t('pageRefresh')} onClick={() => { void loadDirectory(false); void loadBroadcasts(false) }}>{t('pageRefresh')}</Button>
      </div>
      <p className={css.hint}>{t('topicsReadOnlyHint')}</p>
    </header>

    {errors.length > 0 && <div className={css.error} role="alert">{errors.map((message, index) => <p key={`${message}:${index}`}>{t('topicsLoadFailed', { message })}</p>)}</div>}
    {loading && <p className={css.state} role="status">{t('topicsLoading')}</p>}

    <section className={css.list} data-team-topic-list aria-labelledby="team-topic-directory-title">
      <div className={css.sectionHeading}>
        <h2 id="team-topic-directory-title">{t('topicsDirectory')}</h2>
        {directoryCursor !== undefined && <Button variant="outline" disabled={loadingMoreDirectory} onClick={() => { void loadDirectory(true) }}>{t('topicsLoadMore')}</Button>}
      </div>
      {!loading && directoryError !== undefined && directory === undefined && <Button variant="outline" onClick={() => { void loadDirectory(false) }}>{t('retry')}</Button>}
      {!loading && directoryError === undefined && directory?.length === 0 && <div className={css.empty}><h3>{t('topicsEmptyTitle')}</h3><p>{t('topicsEmptyHint')}</p></div>}
      {directory?.map(item => <article className={css.card} key={item.topic}>
        <h3 className={css.topic}>{item.topic}</h3>
        {item.subscriptions.length === 0 ? <p className={css.state}>{t('topicsNoSubscribers')}</p> : <ul className={css.subscribers}>
          {item.subscriptions.map(subscription => <li key={subscription.memberId}>
            <div className={css.subscriberHeading}>
              <div><strong>{subscription.handle}</strong><span className={css.identifier}>{t('topicsSubscriberId', { id: subscription.memberId })}</span></div>
              <Button variant="outline" aria-label={t('topicsRevoke', { name: subscription.handle })} onClick={() => { setRevoking(subscription); setRevokeError(undefined); revokeRequestId.current = undefined }}>{t('topicsRevoke', { name: subscription.handle })}</Button>
            </div>
            <p className={css.description}>{subscription.description}</p>
          </li>)}
        </ul>}
      </article>)}
    </section>

    <section className={css.list} data-team-topic-list aria-labelledby="team-topic-broadcasts-title">
      <div className={css.sectionHeading}><h2 id="team-topic-broadcasts-title">{t('topicsBroadcasts')}</h2></div>
      <form className={css.filters} onSubmit={event => { event.preventDefault(); setFilters({ ...filterInput, topic: filterInput.topic.trim(), recipientMemberId: filterInput.recipientMemberId.trim(), sourceWorkspaceId: filterInput.sourceWorkspaceId.trim() }) }}>
        <label><span>{t('topicsTopic')}</span><Input value={filterInput.topic} onChange={event => { setFilterInput(value => ({ ...value, topic: event.target.value })) }} /></label>
        <label><span>{t('topicsSubscriber')}</span><Input value={filterInput.recipientMemberId} onChange={event => { setFilterInput(value => ({ ...value, recipientMemberId: event.target.value })) }} /></label>
        <label><span>{t('topicsSourceWorkspace')}</span><Input value={filterInput.sourceWorkspaceId} onChange={event => { setFilterInput(value => ({ ...value, sourceWorkspaceId: event.target.value })) }} /></label>
        <label><span>{t('topicsFrom')}</span><Input type="datetime-local" value={filterInput.from} onChange={event => { setFilterInput(value => ({ ...value, from: event.target.value })) }} /></label>
        <label><span>{t('topicsTo')}</span><Input type="datetime-local" value={filterInput.to} onChange={event => { setFilterInput(value => ({ ...value, to: event.target.value })) }} /></label>
        <div className={css.filterActions}>
          <Button type="submit" variant="primary">{t('topicsApply')}</Button>
          <Button type="button" variant="outline" onClick={() => { setFilterInput(EMPTY_FILTERS); setFilters(EMPTY_FILTERS) }}>{t('topicsClear')}</Button>
        </div>
      </form>
      {hasMoreBroadcasts && broadcastCursor !== undefined && <Button variant="outline" disabled={loadingMoreBroadcasts} onClick={() => { void loadBroadcasts(true) }}>{t('topicsLoadMore')}</Button>}
      {!loading && broadcastError !== undefined && broadcasts === undefined && <Button variant="outline" onClick={() => { void loadBroadcasts(false) }}>{t('retry')}</Button>}
      {!loading && broadcastError === undefined && broadcasts?.length === 0 && <div className={css.empty}><h3>{t('topicsNoBroadcastsTitle')}</h3><p>{t('topicsNoBroadcastsHint')}</p></div>}
      {broadcasts?.map(broadcast => <article className={css.card} key={broadcast.broadcastId}>
        <h3 className={css.topic}>{broadcast.topic}</h3>
        <div className={css.metadata}>
          <span>{t('topicsPublishedBy', { name: broadcast.publisherMemberId })}</span>
          <span>{t('topicsSource', { id: broadcast.sourceWorkspaceId })}</span>
          <time dateTime={broadcast.occurredAt}>{formatAbsoluteTime(broadcast.occurredAt)}</time>
        </div>
        <pre className={css.body}>{broadcast.body}</pre>
      </article>)}
    </section>

    {revoking !== undefined && <Modal
      open
      onClose={closeRevoke}
      title={t('topicsRevokeTitle', { name: revoking.handle })}
      description={t('topicsRevokeDescription', { name: revoking.handle, topic: revoking.topic })}
      closeLabel={t('close')}
      className={css.dialog!}
      footer={<>
        <Button variant="outline" disabled={revokePending} onClick={closeRevoke}>{t('cancel')}</Button>
        <Button variant="primary" disabled={revokePending} onClick={() => { void confirmRevoke() }}>{revokePending ? t('topicsRevoking') : t('topicsRevokeConfirm')}</Button>
      </>}
    >
      {revokeError !== undefined && <p className={css.error} role="alert">{revokeError}</p>}
    </Modal>}
  </main>
}
