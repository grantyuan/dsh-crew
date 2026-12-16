import { Fragment, memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { MarkdownText, Modal } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { MarkdownLabels } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { AgentTeamChannelRef, AgentTeamMemberId, AgentTeamMessageAttachment, AgentTeamMessageRef, AgentTeamTaskRef, AgentTeamThreadRef } from '@grantyuan/dsh-crew/types'
import type { TeamPagePayload } from './slots.ts'
import type { ResolvedMemberRef } from './refs.ts'
import { cachedAttachmentDataUrl, formatByteSize, loadAttachmentDataUrl } from './attachment-preview.ts'
import { cachedResolvedTaskRef, resolveUnknownTaskRefs, useResolvedTaskRefVersion, type ResolvedTaskRef } from './refs.ts'
import { cachedResolvedThreadRef, resolveUnknownThreadRefs, useResolvedThreadRefVersion, type ResolvedThreadRef } from './refs.ts'
import { formatMessageTime, isSingleBrandedRef, isSingleTaskboardRef, memberHue, planMessageBody, shouldClampMessage, splitBrandedRefs, splitMentionNames, splitTaskboardRefs, type MentionHandle } from './team-formatters.ts'
import { useAvatarImage } from './avatar-image.ts'
import { TEAM_ASSISTANT_MEMBER_ID } from './refs.ts'
import css from './conversation.module.css'

export interface TeamMessageProps {
  readonly senderName: string
  readonly memberId: AgentTeamMemberId
  /** Human input stays literal text; Agent output renders as Markdown. */
  readonly human: boolean
  readonly body: string
  readonly occurredAt?: string
  /** Structured mention handles of this Message; the only names that render as chips. */
  readonly mentionNames?: readonly MentionHandle[]
  readonly senderTitle?: string
  /** Continuation of one same-sender run: suppress repeated identity chrome. */
  readonly grouped?: boolean
  /** Continuation rows that carry their own footer chip render the time so the
      hairline-separated entry stays self-identifying. */
  readonly showGroupedTime?: boolean
  readonly attachments?: readonly AgentTeamMessageAttachment[] | undefined
  /** The Human's uploaded avatar; only the Human's own row draws it, and absent
   * or undecodable bytes draw the initial on the business-tinted chip. */
  readonly avatarUrl?: string | undefined
  /** Cache readback for thumbnails; absent on surfaces without the remotes. */
  readonly loadAttachment?: TeamPagePayload['getAttachment'] | undefined
  readonly t?: TeamPagePayload['t'] | undefined
  /** Resolve a branded ref found in the body; absent surfaces render refs as plain text. */
  readonly onOpenRef?: ((ref: string) => void) | undefined
  /** Host lookup turning task refs into human-facing numbers; absent keeps raw refs. */
  readonly onResolveTaskRefs?: ((taskRefs: readonly AgentTeamTaskRef[]) => Promise<readonly ResolvedTaskRef[]>) | undefined
  /** Host lookup turning thread refs into titled chips; absent keeps raw refs. */
  readonly onResolveThreadRefs?: ((threadRefs: readonly AgentTeamThreadRef[]) => Promise<readonly ResolvedThreadRef[]>) | undefined
  /** Roster name for one authored channel ref; absent or unknown keeps plain text. */
  readonly channelNameOf?: ((ref: AgentTeamChannelRef) => string | undefined) | undefined
  /** Roster facts for one authored member ref; absent or unknown keeps plain text. */
  readonly memberOf?: ((ref: AgentTeamMemberId) => ResolvedMemberRef | undefined) | undefined
  /** Agent-card session jump for member chips; absent renders them as plain text. */
  readonly onOpenMemberSession?: ((sessionId: SessionId) => void) | undefined
  /** Taskboard card jump for `t-…` ids in the body; absent renders them as plain
   * text. The id itself is the target — no Host lookup — so the chip paints at once. */
  readonly onOpenTaskboardCard?: ((taskId: string) => void) | undefined
  /** The Message this row renders; present whenever the row can be managed. */
  readonly messageRef?: AgentTeamMessageRef
  /** The Human may edit, retract, or delete this Message (own Messages only). */
  readonly editable?: boolean
  /** The Human may answer this Message in place (Agent rows only); the composer carries the quote. */
  readonly replyable?: boolean
  /** Open the edit dialog with this Message's current body; identity-stable at the page. */
  readonly onEditMessage?: ((messageRef: AgentTeamMessageRef, body: string) => void) | undefined
  /** Open the withdraw/delete confirmation for this Message; identity-stable at the page. */
  readonly onRecallMessage?: ((messageRef: AgentTeamMessageRef, mode: 'retracted' | 'deleted') => void) | undefined
  /** Anchor a reply to this Message; the page resolves the sender's roster facts itself. */
  readonly onReplyMessage?: ((messageRef: AgentTeamMessageRef, body: string, sender: AgentTeamMemberId) => void) | undefined
  /** The Human recalled this Message: every reader sees a tombstone, never the body. */
  readonly recalled?: boolean
  /**
   * The ledger sequence of the fact this row renders, so a locate pass can
   * find the row in the timeline DOM. Stable per fact, so it never breaks the
   * memo boundary.
   */
  readonly dataSequence?: number
  /** One-shot locate flash on this row; absent on every other row, so the memo holds. */
  readonly focused?: boolean
  readonly children?: ReactNode
}

/**
 * One chat message row with identity chrome and sender-appropriate rendering.
 *
 * Memoized because a timeline row is rendered by the page that owns the whole
 * Thread: the Task-ref subscription below lives inside this component, so
 * skipping a render here never detaches it. Callers must therefore keep the
 * props they derive per render (mention names, ref callbacks) identity-stable.
 */
export const TeamMessage = memo(function TeamMessage({ senderName, memberId, human, avatarUrl, body, occurredAt, mentionNames, senderTitle, grouped, showGroupedTime, attachments, loadAttachment, t, onOpenRef, onResolveTaskRefs, onResolveThreadRefs, channelNameOf, memberOf, onOpenMemberSession, onOpenTaskboardCard, messageRef, editable, replyable, onEditMessage, onRecallMessage, onReplyMessage, recalled, dataSequence, focused, children }: TeamMessageProps) {
  const avatarStyle = human ? undefined : { '--team-avatar-hue': memberHue(memberId) } as CSSProperties
  // Only the Human's own row may draw a picture: the profile owns those bytes,
  // and one seat painting the reader's face for another author would name two
  // people alike. A seat draws it while those bytes decode; anything else keeps
  // the initial, which is what the fallback promises.
  const identityImage = useAvatarImage(human ? avatarUrl : undefined)
  // The Team Assistant is the Host's system voice: its notices are fixed
  // plain-text blocks, so they render like Human input (literal, mentions
  // inline) while the avatar seat below stays the assistant's own.
  const literalSender = human || memberId === TEAM_ASSISTANT_MEMBER_ID
  // Literal bodies carry mention chips inline — Human input always, and
  // plain-prose Agent bodies where literal rendering loses nothing. Rich
  // Markdown keeps unmatched structured mentions in the trailing row.
  // The stored body carries machine-facing `[attachment] <path>` prompt lines;
  // humans see the attachment strip rendered from the message metadata instead.
  // One pure plan resolves the stored body into the rendering branch, the
  // trailing fallback rows, and the literal Task/Thread refs that resolve in place.
  const plan = planMessageBody(body, { human: literalSender, ...(mentionNames === undefined ? {} : { mentionNames }), canOpenRefs: onOpenRef !== undefined })
  const displayBody = plan.displayBody
  const { richAgentBody } = plan
  // Resolved refs re-label once the Host lookup lands; the version tokens
  // refresh literal links and rendered Markdown prose.
  const taskRefVersion = useResolvedTaskRefVersion()
  const threadRefVersion = useResolvedThreadRefVersion()
  const bodyTaskRefs = plan.taskRefs
  const bodyTaskRefKey = bodyTaskRefs.join(',')
  const bodyThreadRefs = plan.threadRefs
  const bodyThreadRefKey = bodyThreadRefs.join(',')
  useEffect(() => {
    if (onResolveTaskRefs !== undefined && bodyTaskRefKey !== '') void resolveUnknownTaskRefs(bodyTaskRefs, onResolveTaskRefs)
    if (onResolveThreadRefs !== undefined && bodyThreadRefKey !== '') void resolveUnknownThreadRefs(bodyThreadRefs, onResolveThreadRefs)
  }, [onResolveTaskRefs, onResolveThreadRefs, bodyTaskRefKey, bodyThreadRefKey, taskRefVersion, threadRefVersion])
  const taskLabel = useCallback((taskNumber: number): string => t?.('taskLabel', { number: taskNumber }) ?? `Task #${taskNumber}`, [t])
  // Thread chips carry the cited Thread's opening-line gist, so one taskless
  // Thread no longer reads exactly like the next. Unresolvable refs never
  // reach this label — they stay plain text (see renderRefs).
  const threadChipLabel = useCallback((title: string): string => {
    const base = t?.('threadLabel') ?? 'Thread'
    return title === '' ? base : `${base} · ${title}`
  }, [t])
  // Channel chips name the cited Channel; member chips name the cited Member
  // with a handle — deliberately distinct from `@mention` chips, which notify.
  const channelChipLabel = useCallback((name: string): string => t?.('channelLabel', { name }) ?? `Channel · ${name}`, [t])
  const memberChipLabel = useCallback((name: string): string => t?.('memberLabel', { name }) ?? `Member · @${name}`, [t])
  // Markdown chrome (code-copy buttons, footnotes heading) is locale copy the
  // cordis-free primitive receives via props. Stable per locale revision — a
  // fresh object per render would rebuild the component table every chunk.
  const markdownLabels = useMemo<MarkdownLabels>(() => ({
    code: { copyLabel: t?.('copyCode') ?? 'Copy', copiedLabel: t?.('copiedCode') ?? 'Copied' },
    footnotes: t?.('markdownFootnotes') ?? 'Footnotes',
  }), [t])
  // Long bodies start clamped behind the expand control. The default derives
  // from the body alone; the toggle itself is per-mount view state nothing
  // persists.
  const [expanded, setExpanded] = useState(false)
  const clampable = shouldClampMessage(displayBody)
  const clamped = clampable && !expanded
  const markdownRef = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const root = markdownRef.current
    if (!richAgentBody || root === null || (onOpenRef === undefined && onOpenTaskboardCard === undefined)) return
    const textNodes = markdownProseTextNodes(root)
    const styledRefCodes = markdownStyledRefCodeElements(root)
    const taskRefs = [...new Set([...textNodes.map(node => node.data), ...styledRefCodes.map(code => code.textContent ?? '')]
      .flatMap(text => splitBrandedRefs(text)
        .filter(segment => segment.ref?.startsWith('task:') === true)
        .map(segment => segment.ref as AgentTeamTaskRef)))]
    const threadRefs = [...new Set([...textNodes.map(node => node.data), ...styledRefCodes.map(code => code.textContent ?? '')]
      .flatMap(text => splitBrandedRefs(text)
        .filter(segment => segment.ref?.startsWith('thread:') === true)
        .map(segment => segment.ref as AgentTeamThreadRef)))]
    if (onResolveTaskRefs !== undefined && taskRefs.length > 0) void resolveUnknownTaskRefs(taskRefs, onResolveTaskRefs)
    if (onResolveThreadRefs !== undefined && threadRefs.length > 0) void resolveUnknownThreadRefs(threadRefs, onResolveThreadRefs)
    for (const code of styledRefCodes) renderResolvedMarkdownCodeRef(code, taskLabel, threadChipLabel, channelChipLabel, memberChipLabel, channelNameOf, memberOf)
    for (const node of textNodes) renderResolvedMarkdownText(node, mentionNames ?? [], taskLabel, threadChipLabel, channelChipLabel, memberChipLabel, channelNameOf, memberOf, onOpenTaskboardCard)
    for (const button of root.querySelectorAll<HTMLButtonElement>('button[data-task-ref]')) {
      const taskRef = button.dataset.taskRef as AgentTeamTaskRef | undefined
      const hit = taskRef === undefined ? undefined : cachedResolvedTaskRef(taskRef)
      if (taskRef !== undefined && hit !== undefined) button.textContent = taskLabel(hit.taskNumber)
    }
    for (const button of root.querySelectorAll<HTMLButtonElement>('button[data-thread-ref]')) {
      const threadRef = button.dataset.threadRef as AgentTeamThreadRef | undefined
      const hit = threadRef === undefined ? undefined : cachedResolvedThreadRef(threadRef)
      if (threadRef !== undefined && hit !== undefined) button.textContent = threadChipLabel(hit.title)
    }
  }, [richAgentBody, onOpenRef, onOpenTaskboardCard, onResolveTaskRefs, onResolveThreadRefs, taskRefVersion, threadRefVersion, taskLabel, threadChipLabel, channelChipLabel, memberChipLabel, channelNameOf, memberOf, mentionNames])
  useEffect(() => {
    const root = markdownRef.current
    if (!richAgentBody || root === null || (onOpenRef === undefined && onOpenTaskboardCard === undefined)) return
    const openTask = (event: Event): void => {
      const target = event.target
      if (!(target instanceof Element)) return
      const button = target.closest('button[data-ref], button[data-task-ref], button[data-thread-ref], button[data-member-session], button[data-taskboard-card]')
      if (button === null || !root.contains(button)) return
      if (button instanceof HTMLElement) {
        // Member chips carry their session, not a Team ref: the same jump
        // the agent card performs. Every other chip resolves to onOpenRef.
        const sessionId = button.dataset.memberSession as SessionId | undefined
        if (sessionId !== undefined) {
          onOpenMemberSession?.(sessionId)
          return
        }
        // Taskboard chips carry the card id, not a Team ref.
        const taskboardCard = button.dataset.taskboardCard
        if (taskboardCard !== undefined) {
          onOpenTaskboardCard?.(taskboardCard)
          return
        }
        const ref = button.dataset.ref ?? button.dataset.taskRef ?? button.dataset.threadRef
        if (ref !== undefined) onOpenRef?.(ref)
      }
    }
    root.addEventListener('click', openTask)
    return () => { root.removeEventListener('click', openTask) }
  }, [richAgentBody, onOpenRef, onOpenMemberSession, onOpenTaskboardCard])
  const bodyNode = plan.render === 'inline' && plan.inline !== undefined
    ? <div className={css.messageText}>
        {plan.inline.segments.map((segment, index) => segment.mention
          ? <span key={index} className={css.mention}>{segment.text}</span>
          : <Fragment key={index}>{renderRefs(segment.text, onOpenRef, onOpenTaskboardCard, onOpenMemberSession, taskLabel, threadChipLabel, channelChipLabel, memberChipLabel, channelNameOf, memberOf)}</Fragment>)}
      </div>
    : plan.render === 'literal'
      ? <div className={css.messageText}>{onOpenRef === undefined && onOpenTaskboardCard === undefined ? displayBody : renderRefs(displayBody, onOpenRef, onOpenTaskboardCard, onOpenMemberSession, taskLabel, threadChipLabel, channelChipLabel, memberChipLabel, channelNameOf, memberOf)}</div>
      : <div ref={markdownRef} className={css.messageMarkdown}><MarkdownText key={`${displayBody}:${onOpenRef === undefined ? 'literal' : 'refs'}`} text={displayBody} labels={markdownLabels} /></div>
  return (
    <article className={css.messageRow} data-human={human || undefined} data-grouped={grouped || undefined} data-sequence={dataSequence} data-focused={focused || undefined}>
      {identityImage.src === undefined
        ? <div className={css.messageIdentity} data-avatar="initial" style={avatarStyle} aria-hidden="true">{senderName.replace('@', '').slice(0, 1).toUpperCase()}</div>
        : <img className={css.messageIdentityImage} data-avatar="image" src={identityImage.src} alt="" aria-hidden="true" onError={identityImage.failed} />}
      <div className={css.messageBody}>
        {(!grouped || showGroupedTime === true) && (
          <div className={css.nameRow}>
            {!grouped && <strong {...(senderTitle === undefined ? {} : { title: senderTitle })}>{senderName}</strong>}
            {occurredAt !== undefined && <span className={css.messageTime}>{formatMessageTime(occurredAt)}</span>}
          </div>
        )}
        {/* A recalled instruction renders one tombstone for every reader: the
            stored body stays ledger-side for audit and never reaches the DOM. */}
        {recalled === true ? <div className={css.messageRecalled}>{t?.('messageRecalled') ?? 'This instruction was withdrawn'}</div> : <Fragment>
          {/* The wrapper stays mounted for every clampable body and only swaps
              its class: appearing/disappearing around bodyNode would remount the
              Markdown subtree and wipe the post-render ref/mention chips that the
              layout effects painted into it. It also carries data-document —
              the same >600-character rule that folds the body marks it for the
              document reading rhythm (conversation.module.css). */}
          {clampable ? <div data-document="" className={clamped ? css.messageClamp : undefined}>{bodyNode}</div> : bodyNode}
          {clampable && (
            <button type="button" className={css.messageExpand} data-message-expand="true" aria-expanded={expanded} onClick={() => { setExpanded(value => !value) }}>
              {expanded ? (t?.('collapseMessage') ?? 'Show less') : (t?.('expandMessage') ?? 'Show more')}
            </button>
          )}
          {(plan.fallbackNames.length > 0 || plan.fallbackRefs.length > 0) && (
            <div className={css.mentionsRow}>
              {plan.fallbackNames.map(name => <span key={name} className={css.mention}>@{name}</span>)}
              {plan.fallbackRefs.map(ref => {
                const resolved = cachedResolvedTaskRef(ref as AgentTeamTaskRef)
                const label = resolved !== undefined && ref.startsWith('task:') ? taskLabel(resolved.taskNumber) : ref
                return <button key={ref} type="button" className={css.refLink} title={ref} onClick={() => { onOpenRef!(ref) }}>{label}</button>
              })}
            </div>
          )}
          {attachments !== undefined && attachments.length > 0 && <TeamAttachmentStrip
            attachments={attachments}
            {...(loadAttachment === undefined ? {} : { loadAttachment })}
            {...(t === undefined ? {} : { t })}
          />}
        </Fragment>}
        {/* One hover action row for both management (own Messages) and reply
            (Agent rows). A recalled Message carries neither: its body is gone,
            so there is nothing left to answer or correct. */}
        {messageRef !== undefined && (editable === true || (replyable === true && recalled !== true)) && (
          <div className={css.messageActions}>
            {replyable === true && recalled !== true && onReplyMessage !== undefined && (
              <button type="button" className={css.messageAction} onClick={() => { onReplyMessage(messageRef, body, memberId) }}>{t?.('messageReply') ?? 'Reply'}</button>
            )}
            {editable === true && onEditMessage !== undefined && onRecallMessage !== undefined && (
              <Fragment>
                <button type="button" className={css.messageAction} onClick={() => { onEditMessage(messageRef, body) }}>{t?.('messageEdit') ?? 'Edit'}</button>
                <button type="button" className={css.messageAction} onClick={() => { onRecallMessage(messageRef, 'retracted') }}>{t?.('messageRecall') ?? 'Withdraw'}</button>
                <button type="button" className={css.messageAction} onClick={() => { onRecallMessage(messageRef, 'deleted') }}>{t?.('messageDelete') ?? 'Delete'}</button>
              </Fragment>
            )}
          </div>
        )}
        {children}
      </div>
    </article>
  )
})

/** Text nodes that Markdown rendered as prose rather than code or a link. */
function markdownProseTextNodes(root: HTMLElement): Text[] {
  const nodes: Text[] = []
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    const parent = node.parentElement
    if (parent === null) continue
    if (parent.closest('code, pre, a, button') !== null) continue
    // Mention chips from an earlier pass stay untouched, or each effect rerun
    // would wrap another chip around the last one.
    if (css.mention !== undefined && parent.closest(`[class~="${css.mention}"]`) !== null) continue
    nodes.push(node as Text)
  }
  return nodes
}

/** Code spans whose entire content is one branded ref or Taskboard card id: model styling around an identifier, not code. */
function markdownStyledRefCodeElements(root: HTMLElement): HTMLElement[] {
  const elements: HTMLElement[] = []
  for (const code of root.querySelectorAll<HTMLElement>('code')) {
    if (code.closest('pre, a, button') !== null) continue
    if (!isSingleBrandedRef(code.textContent ?? '') && !isSingleTaskboardRef(code.textContent ?? '')) continue
    elements.push(code)
  }
  return elements
}

/** One resolved Task-ref chip built outside React, matching the styled ref link. */
function resolvedTaskRefButton(taskRef: AgentTeamTaskRef, label: string): HTMLButtonElement {
  const button = document.createElement('button')
  button.type = 'button'
  if (css.refLink !== undefined) button.className = css.refLink
  button.dataset.taskRef = taskRef
  button.title = taskRef
  button.textContent = label
  return button
}

/** One resolved Thread-ref chip built outside React, matching the styled ref link. */
function resolvedThreadRefButton(threadRef: AgentTeamThreadRef, label: string): HTMLButtonElement {
  const button = document.createElement('button')
  button.type = 'button'
  if (css.refLink !== undefined) button.className = css.refLink
  button.dataset.threadRef = threadRef
  button.title = threadRef
  button.textContent = label
  return button
}

/** One roster-resolved Channel chip built outside React, matching the styled ref link. */
function resolvedChannelRefButton(channelRef: AgentTeamChannelRef, label: string): HTMLButtonElement {
  const button = document.createElement('button')
  button.type = 'button'
  if (css.refLink !== undefined) button.className = css.refLink
  button.dataset.ref = channelRef
  button.title = channelRef
  button.textContent = label
  return button
}

/**
 * One roster-resolved Member chip built outside React. Openable Members jump
 * to their session through the delegated click listener; everyone else gets
 * a labelled but inert span, never a link-shaped misfire.
 */
function resolvedMemberRefChip(memberRef: AgentTeamMemberId, label: string, sessionId?: SessionId): HTMLElement {
  if (sessionId === undefined) {
    const span = document.createElement('span')
    span.title = memberRef
    span.textContent = label
    return span
  }
  const button = document.createElement('button')
  button.type = 'button'
  if (css.refLink !== undefined) button.className = css.refLink
  button.dataset.memberSession = sessionId
  button.title = memberRef
  button.textContent = label
  return button
}

/** A Taskboard card chip built outside React: the id is its own link target, so no resolution state is needed. */
function taskboardCardButton(taskId: string): HTMLButtonElement {
  const button = document.createElement('button')
  button.type = 'button'
  if (css.refLink !== undefined) button.className = css.refLink
  button.dataset.taskboardCard = taskId
  button.title = taskId
  button.textContent = taskId
  return button
}

/** Replace a whole-ref code span with its resolved chip once known. */
function renderResolvedMarkdownCodeRef(code: HTMLElement, taskLabel: (taskNumber: number) => string, threadChipLabel: (title: string) => string, channelChipLabel: (name: string) => string, memberChipLabel: (name: string) => string, channelNameOf: ((ref: AgentTeamChannelRef) => string | undefined) | undefined, memberOf: ((ref: AgentTeamMemberId) => ResolvedMemberRef | undefined) | undefined): void {
  const content = (code.textContent ?? '').trim()
  // A card id needs no Host lookup: paint the chip straight away.
  if (isSingleTaskboardRef(content)) {
    code.replaceWith(taskboardCardButton(content.toLowerCase()))
    return
  }
  const segments = splitBrandedRefs(content)
  const segment = segments.length === 1 ? segments[0]! : undefined
  const ref = segment?.ref
  if (ref === undefined) return
  // Task and Thread refs need Host resolution before becoming human-readable
  // links; Channel and Member refs resolve against the loaded rosters, and
  // anything the roster does not know stays untouched plain text.
  if (ref.startsWith('task:')) {
    const resolved = cachedResolvedTaskRef(ref as AgentTeamTaskRef)
    if (resolved === undefined) return
    code.replaceWith(resolvedTaskRefButton(ref as AgentTeamTaskRef, taskLabel(resolved.taskNumber)))
    return
  }
  if (ref.startsWith('thread:')) {
    const resolved = cachedResolvedThreadRef(ref as AgentTeamThreadRef)
    if (resolved === undefined) return
    code.replaceWith(resolvedThreadRefButton(ref as AgentTeamThreadRef, threadChipLabel(resolved.title)))
    return
  }
  if (ref.startsWith('channel:')) {
    const name = channelNameOf?.(ref as AgentTeamChannelRef)
    if (name === undefined) return
    code.replaceWith(resolvedChannelRefButton(ref as AgentTeamChannelRef, channelChipLabel(name)))
    return
  }
  if (ref.startsWith('member:')) {
    const resolved = memberOf?.(ref as AgentTeamMemberId)
    if (resolved === undefined) return
    code.replaceWith(resolvedMemberRefChip(ref as AgentTeamMemberId, memberChipLabel(resolved.handle), resolved.openable ? resolved.sessionId : undefined))
  }
}

/** Replace resolved Task/Thread/Channel/Member refs and structured mention handles in one prose text node without changing Markdown structure. */
function renderResolvedMarkdownText(node: Text, mentionNames: readonly MentionHandle[], taskLabel: (taskNumber: number) => string, threadChipLabel: (title: string) => string, channelChipLabel: (name: string) => string, memberChipLabel: (name: string) => string, channelNameOf: ((ref: AgentTeamChannelRef) => string | undefined) | undefined, memberOf: ((ref: AgentTeamMemberId) => ResolvedMemberRef | undefined) | undefined, onOpenTaskboardCard: ((taskId: string) => void) | undefined): void {
  let changed = false
  const fragment = document.createDocumentFragment()
  for (const refSegment of splitBrandedRefs(node.data)) {
    if (refSegment.ref === undefined) {
      for (const taskboardSegment of splitTaskboardRefs(refSegment.text)) {
        if (taskboardSegment.taskboardCard !== undefined) {
          if (onOpenTaskboardCard !== undefined) {
            changed = true
            fragment.append(taskboardCardButton(taskboardSegment.taskboardCard))
          } else {
            fragment.append(taskboardSegment.text)
          }
          continue
        }
        for (const mentionSegment of splitMentionNames(taskboardSegment.text, mentionNames).segments) {
          if (!mentionSegment.mention) {
            fragment.append(mentionSegment.text)
            continue
          }
          changed = true
          const chip = document.createElement('span')
          if (css.mention !== undefined) chip.className = css.mention
          chip.textContent = mentionSegment.text
          fragment.append(chip)
        }
      }
      continue
    }
    // Task and Thread refs need Host resolution before becoming human-readable
    // links; Channel and Member refs resolve against the loaded rosters.
    // Unresolvable refs stay plain text so prose never misfires as a link.
    if (refSegment.ref.startsWith('task:')) {
      const resolved = cachedResolvedTaskRef(refSegment.ref as AgentTeamTaskRef)
      if (resolved === undefined) {
        fragment.append(refSegment.text)
        continue
      }
      changed = true
      fragment.append(resolvedTaskRefButton(refSegment.ref as AgentTeamTaskRef, taskLabel(resolved.taskNumber)))
    } else if (refSegment.ref.startsWith('thread:')) {
      const resolved = cachedResolvedThreadRef(refSegment.ref as AgentTeamThreadRef)
      if (resolved === undefined) {
        fragment.append(refSegment.text)
        continue
      }
      changed = true
      fragment.append(resolvedThreadRefButton(refSegment.ref as AgentTeamThreadRef, threadChipLabel(resolved.title)))
    } else if (refSegment.ref.startsWith('channel:')) {
      const name = channelNameOf?.(refSegment.ref as AgentTeamChannelRef)
      if (name === undefined) {
        fragment.append(refSegment.text)
        continue
      }
      changed = true
      fragment.append(resolvedChannelRefButton(refSegment.ref as AgentTeamChannelRef, channelChipLabel(name)))
    } else if (refSegment.ref.startsWith('member:')) {
      const resolved = memberOf?.(refSegment.ref as AgentTeamMemberId)
      if (resolved === undefined) {
        fragment.append(refSegment.text)
        continue
      }
      changed = true
      fragment.append(resolvedMemberRefChip(refSegment.ref as AgentTeamMemberId, memberChipLabel(resolved.handle), resolved.openable ? resolved.sessionId : undefined))
    } else {
      fragment.append(refSegment.text)
    }
  }
  if (changed) node.replaceWith(fragment)
}

/** Render one literal text run, linkifying branded refs and Taskboard card ids when an opener is available. */
function renderRefs(text: string, onOpenRef: ((ref: string) => void) | undefined, onOpenTaskboardCard: ((taskId: string) => void) | undefined, onOpenMemberSession: ((sessionId: SessionId) => void) | undefined, taskLabel: (taskNumber: number) => string, threadChipLabel: (title: string) => string, channelChipLabel: (name: string) => string, memberChipLabel: (name: string) => string, channelNameOf: ((ref: AgentTeamChannelRef) => string | undefined) | undefined, memberOf: ((ref: AgentTeamMemberId) => ResolvedMemberRef | undefined) | undefined): ReactNode {
  if (onOpenRef === undefined && onOpenTaskboardCard === undefined) return text
  return splitBrandedRefs(text).map((segment, index) => {
    if (segment.ref === undefined) {
      // Taskboard ids need no resolution: chip them whenever a card opener exists.
      if (onOpenTaskboardCard === undefined) return <Fragment key={index}>{segment.text}</Fragment>
      return (
        <Fragment key={index}>
          {splitTaskboardRefs(segment.text).map((taskboardSegment, taskboardIndex) => taskboardSegment.taskboardCard === undefined
            ? <Fragment key={taskboardIndex}>{taskboardSegment.text}</Fragment>
            : <button key={taskboardIndex} type="button" className={css.refLink} title={taskboardSegment.taskboardCard} onClick={() => { onOpenTaskboardCard(taskboardSegment.taskboardCard!) }}>{taskboardSegment.taskboardCard}</button>)}
        </Fragment>
      )
    }
    if (onOpenRef === undefined) return <Fragment key={index}>{segment.text}</Fragment>
    // Task and Thread refs link only once the Host confirms them; Channel and
    // Member refs link once the loaded roster knows them. Anything unknown
    // stays plain text so prose never misfires as a link.
    if (segment.ref.startsWith('task:')) {
      const resolved = cachedResolvedTaskRef(segment.ref as AgentTeamTaskRef)
      if (resolved === undefined) return <Fragment key={index}>{segment.text}</Fragment>
      return <button key={index} type="button" className={css.refLink} title={segment.ref} onClick={() => { onOpenRef(segment.ref!) }}>{taskLabel(resolved.taskNumber)}</button>
    }
    if (segment.ref.startsWith('thread:')) {
      const resolved = cachedResolvedThreadRef(segment.ref as AgentTeamThreadRef)
      if (resolved === undefined) return <Fragment key={index}>{segment.text}</Fragment>
      return <button key={index} type="button" className={css.refLink} title={segment.ref} onClick={() => { onOpenRef(segment.ref!) }}>{threadChipLabel(resolved.title)}</button>
    }
    if (segment.ref.startsWith('channel:')) {
      const name = channelNameOf?.(segment.ref as AgentTeamChannelRef)
      if (name === undefined) return <Fragment key={index}>{segment.text}</Fragment>
      return <button key={index} type="button" className={css.refLink} title={segment.ref} onClick={() => { onOpenRef(segment.ref!) }}>{channelChipLabel(name)}</button>
    }
    if (segment.ref.startsWith('member:')) {
      const resolved = memberOf?.(segment.ref as AgentTeamMemberId)
      if (resolved === undefined) return <Fragment key={index}>{segment.text}</Fragment>
      // Known but not openable (suspended Members, the Human): a labelled
      // span, informative without promising a jump that cannot happen.
      if (!resolved.openable || resolved.sessionId === undefined || onOpenMemberSession === undefined) {
        return <span key={index} title={segment.ref}>{memberChipLabel(resolved.handle)}</span>
      }
      const sessionId = resolved.sessionId
      return <button key={index} type="button" className={css.refLink} title={segment.ref} onClick={() => { onOpenMemberSession(sessionId) }}>{memberChipLabel(resolved.handle)}</button>
    }
    return <Fragment key={index}>{segment.text}</Fragment>
  })
}

/** One message's attachment strip: image thumbnails with a large view, or name chips when bytes are gone. */
function TeamAttachmentStrip({ attachments, loadAttachment, t }: {
  readonly attachments: readonly AgentTeamMessageAttachment[]
  readonly loadAttachment?: TeamPagePayload['getAttachment'] | undefined
  readonly t?: TeamPagePayload['t'] | undefined
}) {
  const [zoomed, setZoomed] = useState<AgentTeamMessageAttachment>()
  return <div className={css.attachmentStrip}>
    {attachments.map(attachment => <TeamAttachment
      key={attachment.attachmentId}
      attachment={attachment}
      {...(loadAttachment === undefined ? {} : { loadAttachment })}
      {...(t === undefined ? {} : { t })}
      onZoom={setZoomed}
    />)}
    {zoomed !== undefined && <Modal open {...(css.attachmentModal === undefined ? {} : { className: css.attachmentModal })} title={zoomed.name} closeLabel={t?.('close') ?? 'Close'} onClose={() => { setZoomed(undefined) }}>
      <img className={css.attachmentZoom} src={cachedAttachmentDataUrl(zoomed.attachmentId) ?? undefined} alt={zoomed.name} />
    </Modal>}
  </div>
}

function TeamAttachment({ attachment, loadAttachment, t, onZoom }: {
  readonly attachment: AgentTeamMessageAttachment
  readonly loadAttachment?: TeamPagePayload['getAttachment'] | undefined
  readonly t?: TeamPagePayload['t'] | undefined
  readonly onZoom: (attachment: AgentTeamMessageAttachment) => void
}) {
  const wantsPreview = loadAttachment !== undefined && attachment.mediaType.startsWith('image/')
  const [dataUrl, setDataUrl] = useState<string | null | undefined>(wantsPreview ? cachedAttachmentDataUrl(attachment.attachmentId) : null)
  useEffect(() => {
    if (!wantsPreview || dataUrl !== undefined) return
    let mounted = true
    void loadAttachmentDataUrl(loadAttachment, attachment).then(url => { if (mounted) setDataUrl(url) })
    return () => { mounted = false }
  }, [wantsPreview, dataUrl, loadAttachment, attachment])
  const expired = t?.('attachmentExpired') ?? 'File no longer cached'
  if (wantsPreview && dataUrl !== null) {
    return <button type="button" className={css.attachmentThumb} aria-label={t?.('viewImage', { name: attachment.name }) ?? attachment.name} title={attachment.name} onClick={() => { onZoom(attachment) }}>
      <img src={dataUrl} alt={attachment.name} />
    </button>
  }
  return <span className={css.attachmentChip} title={wantsPreview ? expired : `${attachment.name} · ${formatByteSize(attachment.byteSize)}`}>
    <span className={css.attachmentChipName}>{attachment.name}</span>
    <span className={css.attachmentChipSize}>{wantsPreview ? expired : formatByteSize(attachment.byteSize)}</span>
  </span>
}
