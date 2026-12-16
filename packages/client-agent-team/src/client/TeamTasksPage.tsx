import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { AgentTeamClientMemberStatus, AgentTeamMemberId, AgentTeamTaskRef, AgentTeamTaskRow } from '@grantyuan/dsh-crew/types'
import type { WorkspaceId } from '@deepseek-ai/dsh-api-workspace-controller/client'
import { Button, IconChevronDownOutlineRegular, IconChevronLeftOutlineRegular, IconRefreshOutlineRegular, Input, MarkdownText, Menu, Modal } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { MarkdownLabels, MenuEntry } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { TeamPagePayload } from './slots.ts'
import { claimersLabel, formatAbsoluteTime, formatInboxTime, formatTaskStatus, stripAttachmentLines, taskStatusDot } from './team-formatters.ts'
import { namedAvatarOwners, TeamAvatarStack, type TeamAvatarHuman } from './TeamAvatarStack.tsx'
import { TeamRowMenu } from './TeamRowMenu.tsx'
import { TeamStateDot } from './TeamStateDot.tsx'
import { mintRequestId } from './requests.ts'
import createCss from './create.module.css'
import css from './conversation.module.css'
import rowsCss from './rows.module.css'
import taskCss from './tasks.module.css'

interface TeamTasksPageProps {
  /**
   * The browsed Workspace the board scopes to, resolved by the tab body from
   * the navigation snapshot (valid-or-first, the workspace browser's own rule).
   * Undefined draws the guide empty state and fires nothing.
   */
  readonly workspaceId?: WorkspaceId
  /** The browsed Workspace's title for the header; resolved beside workspaceId. */
  readonly workspaceTitle?: string
  readonly loadTasks: TeamPagePayload['loadTasks']
  /** Wake source while the page is open: one scope-less subscription, like the Message Center page. */
  readonly subscribeChanges: TeamPagePayload['subscribeChanges']
  /** Host batch resolution behind every board move: acceptance, closing, and reopening. */
  readonly changeTasks: TeamPagePayload['changeTasks']
  /** The Workspace roster behind the assignment dialog's Member picker. */
  readonly loadMembers: TeamPagePayload['loadMembers']
  /** Thread read ahead of the assignment reply: it satisfies the unread fence and yields the revision. */
  readonly readThread: TeamPagePayload['readThread']
  /** The Human reply lane the assignment request posts through, in the Task's own Thread. */
  readonly reply: TeamPagePayload['reply']
  readonly selectWorkspace: TeamPagePayload['selectWorkspace']
  readonly selectThread: TeamPagePayload['selectThread']
  /** The Human's display name, from the Client's one identity projection. */
  readonly humanName: string
  readonly humanAvatarUrl?: string | undefined
  readonly t: TeamPagePayload['t']
}

const OPEN_STATES = new Set(['todo', 'in_progress', 'in_review'])
const isOpen = (task: AgentTeamTaskRow): boolean => OPEN_STATES.has(task.status)

/** The one board lane a Task stands in, by its derived standing. */
type BoardColumnKey = 'todo' | 'in_progress' | 'in_review' | 'done'

interface BoardColumn {
  readonly key: BoardColumnKey
  readonly statuses: readonly string[]
  readonly titleKey: 'taskStatusTodo' | 'taskStatusInProgress' | 'taskStatusInReview' | 'tasksSectionDone'
}

/**
 * The board's four lanes in reading order. The open three are the ledger's
 * derived standing verbatim; the last lane gathers both terminal standings
 * under one "finished" roof, the card keeping its own done/closed dot.
 */
const BOARD_COLUMNS: readonly BoardColumn[] = [
  { key: 'todo', statuses: ['todo'], titleKey: 'taskStatusTodo' },
  { key: 'in_progress', statuses: ['in_progress'], titleKey: 'taskStatusInProgress' },
  { key: 'in_review', statuses: ['in_review'], titleKey: 'taskStatusInReview' },
  { key: 'done', statuses: ['done', 'closed'], titleKey: 'tasksSectionDone' },
]

const columnOf = (task: AgentTeamTaskRow): BoardColumn => BOARD_COLUMNS.find(column => column.statuses.includes(task.status)) ?? BOARD_COLUMNS[0]!

/**
 * The Human Task board of the browsed Workspace: one `tasks` call per refresh
 * reads that one Workspace's rows into the four standing lanes of an agile
 * board — the tab body resolves which Workspace is browsed and hands it down,
 * so switching the sidebar selector reloads the board in place. The ledger's
 * standing is derived from Claims — the Human never writes a lane by hand —
 * so every board move maps onto the one Host write it really is:
 *
 * - dropping an open card on 已完成 (or its 验收 menu action) resolves the
 *   Task through the Host batch, which completes live Claims atomically;
 * - dragging a terminal card back out (or 重新打开) returns it to open
 *   standing, and its lane then re-derives from the surviving Claims;
 * - dropping a 待处理 card on 进行中 opens the assignment dialog: the
 *   request posts in the Human's voice into the Task's own Thread @-naming
 *   the chosen Member — the Member claims for itself (the only authority that
 *   can), and the card moves when the Claim lands.
 *
 * Sub-task trees stay visible as a `{done}/{total}` chip on the parent card —
 * the board is flat by design, one card per Task, so no Task hides inside
 * another lane. Open cards keep their selection checkbox and the multi-select
 * bar keeps its batch acceptance and closing. Dragging is the fast path; the
 * card menu carries the same actions for the keyboard, so nothing on this
 * board needs a pointer. Opening a card swaps the board for the in-page Task
 * detail (page-local state, no navigation of its own); selecting acknowledges
 * nothing and viewing acknowledges nothing.
 */
export function TeamTasksPage({ workspaceId, workspaceTitle, loadTasks, subscribeChanges, changeTasks, loadMembers, readThread, reply, selectWorkspace, selectThread, humanName, humanAvatarUrl, t }: TeamTasksPageProps) {
  const [rows, setRows] = useState<readonly AgentTeamTaskRow[]>()
  // The Host names the Human's Member id on every payload; the page keeps it so
  // an owner chip that names the reader draws the one identity every seat draws.
  const [humanMemberId, setHumanMemberId] = useState<AgentTeamMemberId>()
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string>()
  // Only the first refresh owns the loading surface; later wakes refresh the
  // rendered rows in place instead of flashing them back to skeleton.
  const loadedRef = useRef(false)
  // Wakes and Workspace switches can start refreshes faster than their reads
  // answer, and an older read may not lose the race on its own: without a
  // ticket, a slow first read can land after a fast second and overwrite fresh
  // rows with stale standing — exactly the "the list disagrees with the Thread"
  // mismatch this page must never show. Only the newest refresh may write.
  const refreshTicket = useRef(0)

  const refresh = useCallback(async () => {
    if (workspaceId === undefined) return
    const ticket = ++refreshTicket.current
    if (!loadedRef.current) setLoading(true)
    const result = await loadTasks({ workspaceId })
    if (ticket !== refreshTicket.current) return
    if (result.ok) {
      setHumanMemberId(result.value.humanMemberId)
      setRows(result.value.tasks)
      setError(undefined)
    } else {
      setHumanMemberId(undefined)
      setRows([])
      setError(result.error.message)
    }
    loadedRef.current = true
    setLoading(false)
  }, [loadTasks, workspaceId])

  useEffect(() => { void refresh() }, [refresh])
  // No browsable Workspace: no stream and no request — the guide empty state
  // is the whole page until the selector names one.
  useEffect(() => {
    if (workspaceId === undefined) return
    return subscribeChanges(undefined, update => {
      if (update.type === 'failed') {
        setError(update.message)
        return
      }
      void refresh()
    })
  }, [subscribeChanges, refresh])

  // The selection holds full Task refs and survives wakes: rows refresh in
  // place, and the checkout keeps whatever it held unless the reader clears it.
  const [selected, setSelected] = useState<ReadonlySet<AgentTeamTaskRef>>(new Set())
  const [batchRunning, setBatchRunning] = useState(false)
  // One line of outcome feedback at a time — a committed count, the skipped
  // and failed summary the Host reported, or a transport error — cleared by
  // the next selection change or the next run.
  const [batchNote, setBatchNote] = useState<string>()
  // A Workspace switch retargets every write the checkout can drive, so the
  // held selection and its feedback clear instead of naming refs the new
  // board cannot own; the mount pass sets the same empty checkout it starts
  // with. The detail is board-local the same way: the switch returns to the
  // top of the new Workspace's board.
  useEffect(() => {
    setSelected(new Set())
    setBatchNote(undefined)
    setOpenTaskRef(undefined)
  }, [workspaceId])
  // The card being dragged and the lane currently highlighted as a legal drop.
  const [draggingRef, setDraggingRef] = useState<AgentTeamTaskRef>()
  const [dropColumn, setDropColumn] = useState<BoardColumnKey>()
  // The Task the in-page detail shows, held as a ref so every wake refresh
  // re-derives the row it names: the detail reads the refreshed row in place
  // instead of stranding a stale one. Page-local by design — no tab kind, no
  // navigation snapshot — so leaving the tab or refreshing returns to the board.
  const [openTaskRef, setOpenTaskRef] = useState<AgentTeamTaskRef>()

  const toggle = (taskRef: AgentTeamTaskRef, on: boolean): void => {
    setBatchNote(undefined)
    setSelected(prev => {
      const next = new Set(prev)
      if (on) next.add(taskRef)
      else next.delete(taskRef)
      return next
    })
  }

  /**
   * Resolve Tasks through the Host batch — the board's one resolution path.
   * Both the multi-select bar and every single-card move (menu action or drag)
   * land here, each Task its own durable operation inside the browsed
   * Workspace's one batch call.
   */
  const resolveTasks = async (action: 'accept' | 'close' | 'reopen', targets: readonly AgentTeamTaskRow[]): Promise<void> => {
    if (workspaceId === undefined || batchRunning || targets.length === 0) return
    setBatchRunning(true)
    setBatchNote(undefined)
    try {
      const result = await changeTasks({ requestId: mintRequestId(), workspaceId, taskRefs: targets.map(task => task.taskRef), action })
      if (!result.ok) {
        setBatchNote(result.error.message)
        return
      }
      const outcomes = result.value.outcomes
      const committed = outcomes.filter(outcome => outcome.kind === 'committed').length
      const skipped = outcomes.filter(outcome => outcome.kind === 'already_resolved').length
      const failedOutcomes = outcomes.filter(outcome => outcome.kind === 'failed')
      const parts: string[] = [committed > 0 ? t('tasksBatchCommitted', { count: committed }) : '']
      if (skipped > 0) parts.push(t('tasksBatchSkipped', { count: skipped }))
      if (failedOutcomes.length > 0) parts.push(t('tasksBatchFailed', { count: failedOutcomes.length, reason: failedOutcomes[0]!.reason }))
      setBatchNote(parts.filter(part => part !== '').join('；'))
      if (action !== 'reopen') setSelected(new Set())
      await refresh()
    } finally {
      setBatchRunning(false)
    }
  }

  const open = (task: AgentTeamTaskRow): void => {
    if (workspaceId === undefined) return
    selectWorkspace(workspaceId)
    selectThread(task.threadRef, task.channelRef, task.taskRef, task.taskNumber, 'tasks')
  }

  // The assignment dialog's target card; opening it loads the roster.
  const [assigning, setAssigning] = useState<AgentTeamTaskRow>()

  /**
   * A lane accepts a drop only where the drop names a real Host write:
   * acceptance into the finished lane, a reopen back out of it, or the
   * assignment request from 待处理 into 进行中. Every other pair would have
   * to move a lane by hand — standing is derived from Claims, so the drag
   * simply does not land there.
   */
  const acceptsDrop = (column: BoardColumn, task: AgentTeamTaskRow): boolean => {
    const from = columnOf(task).key
    if (from === column.key) return false
    if (column.key === 'done') return isOpen(task)
    if (!isOpen(task)) return true
    return task.status === 'todo' && column.key === 'in_progress'
  }

  const dropInto = (column: BoardColumn, task: AgentTeamTaskRow): void => {
    setDropColumn(undefined)
    setDraggingRef(undefined)
    if (column.key === 'done' && isOpen(task)) { void resolveTasks('accept', [task]); return }
    if (!isOpen(task) && column.key !== 'done') { void resolveTasks('reopen', [task]); return }
    if (task.status === 'todo' && column.key === 'in_progress') setAssigning(task)
  }

  const onMenuSelect = (id: string, task: AgentTeamTaskRow): void => {
    if (id === 'accept') void resolveTasks('accept', [task])
    else if (id === 'close') void resolveTasks('close', [task])
    else if (id === 'reopen') void resolveTasks('reopen', [task])
    else if (id === 'assign') setAssigning(task)
  }

  const all = rows ?? []
  // The detail's row, re-derived from the refreshed rows on every render. A
  // wake may resolve or archive the open Task elsewhere: once a successful
  // refresh no longer names it, the page returns to the board with one status
  // note instead of stranding a stale detail. A failed refresh keeps the
  // detail — its own error surface is already speaking.
  const openTask = openTaskRef === undefined ? undefined : all.find(task => task.taskRef === openTaskRef)
  useEffect(() => {
    if (openTaskRef === undefined || rows === undefined || error !== undefined) return
    if (rows.some(task => task.taskRef === openTaskRef)) return
    setOpenTaskRef(undefined)
    setBatchNote(t('tasksDetailVanished'))
  }, [openTaskRef, rows, error, t])
  // The board is flat, but a parent still answers "how much of the split
  // underneath me is finished": one chip per card with any sub-tree, counted
  // over the browsed Workspace's rows whatever lanes the children sit in.
  const progressByParent = useMemo(() => {
    const childrenOf = new Map<AgentTeamTaskRef, readonly AgentTeamTaskRow[]>()
    for (const task of all) {
      const parentRef = task.parentTaskRef
      if (parentRef === undefined) continue
      const bucket = [...(childrenOf.get(parentRef) ?? []), task]
      childrenOf.set(parentRef, bucket)
    }
    const memo = new Map<AgentTeamTaskRef, { readonly done: number, readonly total: number }>()
    const count = (parentRef: AgentTeamTaskRef): { readonly done: number, readonly total: number } => {
      const cached = memo.get(parentRef)
      if (cached !== undefined) return cached
      let done = 0
      let total = 0
      for (const child of childrenOf.get(parentRef) ?? []) {
        total += 1
        if (!isOpen(child)) done += 1
        const nested = count(child.taskRef)
        done += nested.done
        total += nested.total
      }
      const value = { done, total }
      memo.set(parentRef, value)
      return value
    }
    const progress = new Map<AgentTeamTaskRef, { readonly done: number, readonly total: number }>()
    for (const parentRef of childrenOf.keys()) progress.set(parentRef, count(parentRef))
    return progress
  }, [all])
  const human = humanMemberId === undefined
    ? undefined
    : { memberId: humanMemberId, name: humanName, ...(humanAvatarUrl === undefined ? {} : { avatarUrl: humanAvatarUrl }) } satisfies TeamAvatarHuman
  const openRows = all.filter(task => isOpen(task))

  return <main className={css.surface} data-team-tasks>
    <div className={css.surfaceHeader}>
      <header className={css.headerRow}>
        <div className={css.headerCopy}>
          <h1>{workspaceTitle === undefined ? t('tasksTitle') : t('tasksWorkspaceTitle', { workspace: workspaceTitle })}</h1>
          {rows !== undefined && all.length > 0 && <p className={rowsCss.headerMeta}>
            <span>{t('tasksHeaderOpen', { count: openRows.length })}</span>
          </p>}
        </div>
        <Button size="sm" variant="outline" icon={<IconRefreshOutlineRegular />} aria-label={t('pageRefresh')} title={t('pageRefresh')} disabled={workspaceId === undefined} onClick={() => { void refresh() }}>{t('pageRefresh')}</Button>
      </header>
    </div>
    <div className={css.timeline}>
      <div className={taskCss.boardContent}>
        {workspaceId === undefined
          ? <div className={css.emptySurface}>
              <div className={css.emptyState}>
                <strong>{t('tasksNoWorkspaceTitle')}</strong>
                <span>{t('tasksNoWorkspaceHint')}</span>
              </div>
            </div>
          : openTask !== undefined
            ? <TaskDetail
                task={openTask}
                human={human}
                workspaceId={workspaceId}
                readThread={readThread}
                batchRunning={batchRunning}
                batchNote={batchNote}
                onBack={() => { setOpenTaskRef(undefined) }}
                onAction={action => { void resolveTasks(action, [openTask]) }}
                onAssign={() => { setAssigning(openTask) }}
                onOpenThread={() => { open(openTask) }}
                t={t}
              />
            : <>
              {loading && rows === undefined && error === undefined && <div className={css.emptySurface}><p className={css.loadingState}><span className={css.loadingMark} aria-hidden="true" />{t('loadingTasks')}</p></div>}
              {!loading && rows === undefined && error !== undefined && <div className={css.errorState} role="alert"><span>{error}</span><Button size="sm" variant="outline" onClick={() => { void refresh() }}>{t('retry')}</Button></div>}
              {rows !== undefined && (all.length === 0
                ? <div className={css.emptySurface}>
                    <div className={css.emptyState}>
                      <strong>{t('tasksEmptyTitle')}</strong>
                      <span>{t('tasksEmptyHint')}</span>
                    </div>
                  </div>
                : <div className={taskCss.board}>
                    {BOARD_COLUMNS.map(column => {
                      const columnTasks = all.filter(task => column.statuses.includes(task.status))
                      const highlighted = dropColumn === column.key && draggingRef !== undefined
                        && all.some(task => task.taskRef === draggingRef && acceptsDrop(column, task))
                      return <section
                        key={column.key}
                        className={[taskCss.boardColumn, ...(highlighted ? [taskCss.dropReady] : [])].join(' ')}
                        data-board-column={column.key}
                        aria-label={`${t(column.titleKey)} ${columnTasks.length}`}
                        onDragOver={event => {
                          if (draggingRef === undefined) return
                          if (!all.some(task => task.taskRef === draggingRef && acceptsDrop(column, task))) return
                          event.preventDefault()
                          setDropColumn(column.key)
                        }}
                        onDragLeave={() => { if (dropColumn === column.key) setDropColumn(undefined) }}
                        onDrop={event => {
                          event.preventDefault()
                          const task = all.find(candidate => candidate.taskRef === draggingRef)
                          if (task === undefined) return
                          dropInto(column, task)
                        }}
                      >
                        <h2 className={taskCss.laneHead}>
                          <span className={taskCss.laneTitle}>{t(column.titleKey)}</span>
                          {' '}
                          <span className={taskCss.laneCount}>{columnTasks.length}</span>
                        </h2>
                        <div className={taskCss.columnCards}>
                          {columnTasks.length === 0 && <p className={taskCss.columnEmpty}>{t('tasksColumnEmpty')}</p>}
                          {columnTasks.map(task => <TaskCard
                            key={task.taskRef}
                            task={task}
                            progress={progressByParent.get(task.taskRef)}
                            human={human}
                            dragging={draggingRef === task.taskRef}
                            selected={selected.has(task.taskRef)}
                            selectable={isOpen(task)}
                            onToggle={toggle}
                            onOpen={() => { setOpenTaskRef(task.taskRef) }}
                            onDragStart={() => { setDraggingRef(task.taskRef) }}
                            onDragEnd={() => { setDraggingRef(undefined); setDropColumn(undefined) }}
                            menu={menuItems(task, t)}
                            onMenuSelect={id => { onMenuSelect(id, task) }}
                            t={t}
                          />)}
                        </div>
                      </section>
                    })}
                  </div>)}
            </>}
        {openTask === undefined && rows !== undefined && all.length > 0 && selected.size > 0 && <div className={taskCss.batchBar} role="toolbar" aria-label={t('tasksBatchSelected', { count: selected.size })}>
          <span className={taskCss.batchCount}>{t('tasksBatchSelected', { count: selected.size })}</span>
          <Button size="sm" variant="primary" disabled={batchRunning} onClick={() => { void resolveTasks('accept', all.filter(task => selected.has(task.taskRef))) }}>{t('tasksBatchAccept')}</Button>
          <Button size="sm" variant="outline" disabled={batchRunning} onClick={() => { void resolveTasks('close', all.filter(task => selected.has(task.taskRef))) }}>{t('tasksBatchClose')}</Button>
          <Button size="sm" variant="ghost" disabled={batchRunning} onClick={() => { setSelected(new Set()); setBatchNote(undefined) }}>{t('tasksBatchClear')}</Button>
          {(batchRunning || batchNote !== undefined) && <span className={taskCss.batchNote}>{batchRunning ? t('tasksBatchSubmitting') : batchNote}</span>}
        </div>}
        {/* A committed run clears its own selection, so its feedback would
            die with the bar; the note outlives it as one status line until
            the reader selects again. A failed run keeps its selection, so
            its note stays on the bar where the actions still are. A card
            move made without any selection shares the same status line —
            including the vanish note a wake can leave behind when the open
            detail's Task disappeared and the page returned to the board,
            which is why the line survives an emptied board too. */}
        {openTask === undefined && rows !== undefined && selected.size === 0 && !batchRunning && batchNote !== undefined && <p className={taskCss.batchNote} role="status">{batchNote}</p>}
        {rows !== undefined && error !== undefined && <p className={css.error} role="alert">{error}</p>}
      </div>
    </div>
    {assigning !== undefined && workspaceId !== undefined && <TaskAssignDialog
      task={assigning}
      workspaceId={workspaceId}
      loadMembers={loadMembers}
      readThread={readThread}
      reply={reply}
      onClose={() => { setAssigning(undefined) }}
      onSent={async name => {
        setAssigning(undefined)
        setBatchNote(t('tasksAssignSent', { name }))
        await refresh()
      }}
      t={t}
    />}
  </main>
}

/**
 * The in-page Task detail: the board swaps itself out for this view while one
 * Task is open, and the back control swaps it back. One bounded read fetches
 * the Thread whose anchor Message carries the Task body; the body renders
 * through the shared `MarkdownText` pipeline inside the same message-markdown
 * typography the Thread page speaks, so headings, lists, code, tables, quotes,
 * and rules all display formatted. The Thread message row's post-render
 * ref-chip pass is TeamMessage-internal plumbing over the resolved-refs
 * caches this page does not carry, so refs in the body render as plain text
 * here — 打开完整 Thread is the place to read them as chips. The working
 * actions stay in place (the same resolve path and assignment dialog the
 * board drives), and every wake refresh re-derives the row the page holds,
 * so an accept inside the detail moves its own header in place.
 */
function TaskDetail({ task, human, workspaceId, readThread, batchRunning, batchNote, onBack, onAction, onAssign, onOpenThread, t }: {
  readonly task: AgentTeamTaskRow
  readonly human: TeamAvatarHuman | undefined
  readonly workspaceId: WorkspaceId
  readonly readThread: TeamPagePayload['readThread']
  readonly batchRunning: boolean
  readonly batchNote: string | undefined
  readonly onBack: () => void
  readonly onAction: (action: 'accept' | 'close' | 'reopen') => void
  readonly onAssign: () => void
  readonly onOpenThread: () => void
  readonly t: TeamPagePayload['t']
}) {
  const [body, setBody] = useState<string>()
  const [error, setError] = useState<string>()
  const [loading, setLoading] = useState(true)
  // One read per open; the retry control bumps the ticket to re-run it.
  const [loadTicket, setLoadTicket] = useState(0)
  useEffect(() => {
    let mounted = true
    setLoading(true)
    setError(undefined)
    setBody(undefined)
    void (async () => {
      try {
        const result = await readThread({ requestId: mintRequestId(), workspaceId, threadRef: task.threadRef })
        if (!mounted) return
        if (result.ok) {
          // The same display strip the message rows apply: machine-facing
          // attachment prompt lines never render, and a body made only of
          // them keeps its raw form.
          const stripped = stripAttachmentLines(result.value.anchor.body)
          setBody(stripped === '' ? result.value.anchor.body : stripped)
        } else setError(result.error.message)
      } catch (cause) {
        if (mounted) setError(cause instanceof Error ? cause.message : String(cause))
      } finally {
        if (mounted) setLoading(false)
      }
    })()
    return () => { mounted = false }
  }, [readThread, workspaceId, task.threadRef, loadTicket])
  // Markdown chrome (code-copy buttons, footnotes heading) is locale copy the
  // cordis-free primitive receives via props — the same labels object the
  // message rows build; stable per locale revision.
  const markdownLabels = useMemo<MarkdownLabels>(() => ({
    code: { copyLabel: t('copyCode'), copiedLabel: t('copiedCode') },
    footnotes: t('markdownFootnotes'),
  }), [t])
  const owners = namedAvatarOwners(task.claimOwners, human)
  return <section className={taskCss.detail} data-task-detail aria-label={t('taskLabel', { number: task.taskNumber })}>
    <div className={taskCss.detailBack}>
      <Button size="sm" icon={<IconChevronLeftOutlineRegular />} onClick={onBack}>{t('backToBoard')}</Button>
    </div>
    <div className={taskCss.detailHead}>
      <span className={taskCss.cardNumber}>{t('taskLabel', { number: task.taskNumber })}</span>
      <TeamStateDot state={taskStatusDot(task.status)} />
      <span className={taskCss.cardStatus}>{formatTaskStatus(task.status, t)}</span>
      {owners.length > 0 && <span className={taskCss.rowOwners}>
        <TeamAvatarStack owners={owners} label={claimersLabel(owners, t)} human={human} />
      </span>}
    </div>
    <div className={taskCss.detailActions}>
      {isOpen(task)
        ? <>
            <Button size="sm" variant="primary" disabled={batchRunning} onClick={() => { onAction('accept') }}>{t('acceptTask')}</Button>
            <Button size="sm" variant="outline" disabled={batchRunning} onClick={() => { onAction('close') }}>{t('closeTask')}</Button>
            {task.status === 'todo' && <Button size="sm" variant="outline" disabled={batchRunning} onClick={onAssign}>{t('tasksAssign')}</Button>}
          </>
        : <Button size="sm" variant="outline" disabled={batchRunning} onClick={() => { onAction('reopen') }}>{t('reopenTask')}</Button>}
      <Button size="sm" variant="ghost" onClick={onOpenThread}>{t('openFullThread')}</Button>
      {(batchRunning || batchNote !== undefined) && <span className={taskCss.batchNote} role="status">{batchRunning ? t('tasksBatchSubmitting') : batchNote}</span>}
    </div>
    {loading && <p className={css.loadingState}><span className={css.loadingMark} aria-hidden="true" />{t('tasksDetailLoading')}</p>}
    {!loading && error !== undefined && <div className={css.errorState} role="alert"><span>{t('tasksDetailLoadFailed', { message: error })}</span><Button size="sm" variant="outline" onClick={() => { setLoadTicket(value => value + 1) }}>{t('retry')}</Button></div>}
    {!loading && error === undefined && body !== undefined && <div className={taskCss.detailBody}>
      {/* The message-markdown typography is scoped under the message body
          wrapper the timeline rows carry, so the detail wears the same two
          classes for the same sheet. */}
      <div className={css.messageBody}>
        <div className={css.messageMarkdown}><MarkdownText text={body} labels={markdownLabels} /></div>
      </div>
    </div>}
  </section>
}

/** The card menu is the keyboard path for everything a drag can do. */
function menuItems(task: AgentTeamTaskRow, t: TeamPagePayload['t']): readonly MenuEntry[] {
  if (!isOpen(task)) return [{ id: 'reopen', label: t('reopenTask') }]
  const entries: MenuEntry[] = [{ id: 'accept', label: t('acceptTask') }]
  if (task.status === 'todo') entries.push({ id: 'assign', label: t('tasksAssign') })
  entries.push({ id: 'close', label: t('closeTask') })
  return entries
}

/**
 * One Task card, the board's own three-line anatomy: a head line naming the
 * Task (number chip, standing dot and word), the subject clamped to two lines,
 * and a footer carrying the people and facts — owner stack, relative instant,
 * sub-tree progress chip. The card is also the drag handle for a lane move, and
 * it carries the overflow menu holding the same moves for the keyboard. The
 * checkbox stays outside the row button and the menu stops its own clicks, so
 * selecting, opening, and dragging never collide. The subject stays plain text:
 * the Task body's Markdown rendering is the detail view's job, not the card's.
 */
function TaskCard({ task, progress, human, dragging, selected, selectable, onToggle, onOpen, onDragStart, onDragEnd, menu, onMenuSelect, t }: {
  readonly task: AgentTeamTaskRow
  readonly progress?: { readonly done: number, readonly total: number } | undefined
  readonly human: TeamAvatarHuman | undefined
  readonly dragging: boolean
  readonly selected: boolean
  readonly selectable: boolean
  readonly onToggle: (taskRef: AgentTeamTaskRef, on: boolean) => void
  readonly onOpen: () => void
  readonly onDragStart: () => void
  readonly onDragEnd: () => void
  readonly menu: readonly MenuEntry[]
  readonly onMenuSelect: (id: string) => void
  readonly t: TeamPagePayload['t']
}) {
  const owners = namedAvatarOwners(task.claimOwners, human)
  const rowButton = <button
    type="button"
    className={taskCss.card}
    draggable
    onDragStart={event => {
      // The native dataTransfer is null where a test double never builds one
      // (jsdom) and a real DragEvent without an init payload; the page tracks
      // the drag in state anyway, so the payload is best-effort for real DnD.
      if (event.dataTransfer) {
        event.dataTransfer.setData('text/plain', task.taskRef)
        event.dataTransfer.effectAllowed = 'move'
      }
      onDragStart()
    }}
    onDragEnd={onDragEnd}
    onClick={onOpen}
    data-task-ref={task.taskRef}
    data-task-status={task.status}
  >
    <span className={taskCss.cardHead}>
      <span className={taskCss.cardNumber}>{t('taskLabel', { number: task.taskNumber })}</span>
      {' '}
      <TeamStateDot state={taskStatusDot(task.status)} />
      {' '}
      <span className={taskCss.cardStatus}>{formatTaskStatus(task.status, t)}</span>
    </span>
    <span className={taskCss.cardSubject}>{task.subject}</span>
    <span className={taskCss.cardFooter}>
      {owners.length > 0 && <span className={taskCss.rowOwners}>
        <TeamAvatarStack owners={owners} label={claimersLabel(owners, t)} human={human} />
      </span>}
      <time className={taskCss.cardTime} dateTime={task.lastActivityAt} title={formatAbsoluteTime(task.lastActivityAt)}>{formatInboxTime(task.lastActivityAt, t)}</time>
      {progress !== undefined && <span className={taskCss.cardProgress}>{t('tasksSubtaskProgress', { done: progress.done, total: progress.total })}</span>}
    </span>
  </button>
  return <div className={[taskCss.cardShell, ...(dragging ? [taskCss.cardDragging] : [])].join(' ')}>
    {selectable && <input
      type="checkbox"
      className={taskCss.rowCheck}
      aria-label={t('tasksSelectRow', { number: task.taskNumber })}
      checked={selected}
      onChange={event => { onToggle(task.taskRef, event.target.checked) }}
    />}
    {rowButton}
    <span className={taskCss.cardMenu}>
      <TeamRowMenu label={t('tasksMenuLabel', { number: task.taskNumber })} items={menu} onSelect={onMenuSelect} />
    </span>
  </div>
}

/**
 * The assignment dialog: pick a Member from the Workspace roster and send one
 * Human reply into the Task's own Thread @-naming them, asking them to claim
 * it. The request never moves standing by itself — the Claim is the Member's
 * own commitment, so the card moves when they claim, not when this dialog
 * closes. The reply needs the Thread read first (the unread fence) and its
 * current revision, which that same read returns.
 */
function TaskAssignDialog({ task, workspaceId, loadMembers, readThread, reply, onClose, onSent, t }: {
  readonly task: AgentTeamTaskRow
  readonly workspaceId: WorkspaceId
  readonly loadMembers: TeamPagePayload['loadMembers']
  readonly readThread: TeamPagePayload['readThread']
  readonly reply: TeamPagePayload['reply']
  readonly onClose: () => void
  readonly onSent: (name: string) => Promise<void> | void
  readonly t: TeamPagePayload['t']
}) {
  const [members, setMembers] = useState<readonly AgentTeamClientMemberStatus[]>()
  const [membersError, setMembersError] = useState<string>()
  const [targetId, setTargetId] = useState<string>()
  const [pickerOpen, setPickerOpen] = useState(false)
  const [note, setNote] = useState('')
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string>()
  useEffect(() => {
    let mounted = true
    void loadMembers({ workspaceId }).then(result => {
      if (!mounted) return
      if (result.ok) setMembers(result.value)
      else setMembersError(result.error.message)
    })
    return () => { mounted = false }
  }, [loadMembers, workspaceId])
  // Any enabled Agent Member of the Workspace may be asked; the Human and
  // departed rows never answer an assignment.
  const targets = (members ?? []).filter(member => member.member.state === 'enabled' && member.member.memberId !== 'member:human')
  const target = targets.find(member => member.member.memberId === targetId)
  const bodyBase = t('tasksAssignBodyTemplate', {
    handle: target?.member.handle ?? '',
    label: t('taskLabel', { number: task.taskNumber }),
    subject: task.subject,
  })
  const send = async (): Promise<void> => {
    if (target === undefined || sending) return
    setSending(true)
    setError(undefined)
    try {
      // The reply fence needs the reader caught up and the revision in hand;
      // one bounded read answers both, exactly like opening the Thread does.
      const read = await readThread({ requestId: mintRequestId(), workspaceId, threadRef: task.threadRef })
      if (!read.ok) throw new Error(read.error.message)
      const result = await reply({
        requestId: mintRequestId(),
        workspaceId,
        taskRef: task.taskRef,
        body: [bodyBase, ...(note.trim() === '' ? [] : [note.trim()])].join('\n'),
        baseRevision: read.value.thread.revision,
      })
      if (!result.ok) throw new Error(result.error.message)
      if (result.value.kind !== 'committed') throw new Error(result.value.kind)
      await onSent(target.member.handle)
    } catch (cause) {
      setError(t('tasksAssignFailed', { message: cause instanceof Error ? cause.message : String(cause) }))
    } finally {
      setSending(false)
    }
  }
  return <Modal
    open
    onClose={onClose}
    title={t('tasksAssignTitle', { number: task.taskNumber })}
    description={task.subject}
    closeLabel={t('close')}
    contentClassName={createCss.dialogContent!}
    footer={<>
      <Button variant="outline" disabled={sending} onClick={onClose}>{t('cancel')}</Button>
      <Button variant="primary" disabled={sending || target === undefined} onClick={() => { void send() }}>{sending ? t('tasksAssignSending') : t('tasksAssignSend')}</Button>
    </>}
  >
    <div className={createCss.form}>
      <p className={createCss.notice}>{t('tasksAssignHint')}</p>
      <div className={createCss.field}>
        <span>{t('tasksAssignMember')}</span>
        <Menu
          open={pickerOpen}
          portal
          className={createCss.menuCap!}
          items={targets.map(member => ({ id: member.member.memberId, label: member.member.handle.replace(/^@/, '') }))}
          selectedIds={targetId === undefined ? [] : [targetId]}
          onSelect={id => { setTargetId(id); setPickerOpen(false) }}
          onClose={() => { setPickerOpen(false) }}
          anchor={
            <button
              type="button"
              className={createCss.selectTrigger!}
              aria-label={t('tasksAssignMember')}
              aria-haspopup="menu"
              aria-expanded={pickerOpen}
              disabled={sending || (members !== undefined && targets.length === 0)}
              onClick={() => { setPickerOpen(value => !value) }}
            >
              <span className={createCss.selectValue}>{target === undefined ? t('tasksAssignMember') : target.member.handle.replace(/^@/, '')}</span>
              <span className={`${createCss.chevron!} ${pickerOpen ? createCss.chevronOpen! : ''}`} aria-hidden><IconChevronDownOutlineRegular /></span>
            </button>
          }
        />
      </div>
      <label className={createCss.field}>
        <span>{t('tasksAssignNoteLabel')}</span>
        <Input value={note} onChange={event => { setNote(event.target.value) }} disabled={sending} />
      </label>
      {membersError !== undefined && <p className={createCss.error} role="alert">{membersError}</p>}
      {members !== undefined && membersError === undefined && targets.length === 0 && <p className={createCss.error} role="alert">{t('tasksAssignMemberNone')}</p>}
      {error !== undefined && <p className={createCss.error} role="alert">{error}</p>}
    </div>
  </Modal>
}
