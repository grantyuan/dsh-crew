/**
 * The carried Member system prompt: what a context renewal (reset), a model
 * rollover, and a checkpoint return reuse from the retiring generation.
 *
 * Every fresh Member generation re-assembles its system prompt from the live
 * registry, and that assembly is not byte-stable across generations: sections
 * contributed by plugins and MCP servers come and go with the process state
 * between two generations, so the rebuilt prompt differs from the retired one
 * and the provider prefix cache behind the old prompt is voided on the very
 * first request of the new Session. The renewal paths therefore capture the
 * retiring generation's effective prompt — the fold of every `system/message`
 * event its surface committed, which is exactly the text the requests
 * carried — and the fresh generation freezes its assembly to that captured
 * text.
 *
 * 0.3.0 writes system changes as attributed section deltas: each event
 * carries one text block per section plus the section names it commits,
 * retires, or resets, so the effective prompt is the fold of all of them,
 * not a single head node. The capture is evidence, never a rebuild: the
 * text is read back verbatim (one complete carried section), so the new
 * Session's first request shares the retired generation's prompt prefix byte
 * for byte. The freeze lives on the fresh generation's agent scope until the
 * next prompt swap (`MemberRuntime` releases it on any live tool-policy,
 * role-paragraph, or section-drop re-apply) or until the generation itself
 * retires — the next renewal then captures the carried text again, keeping
 * every later generation byte-stable too.
 * @module @grantyuan/dsh-crew/member-prompt-carry
 */

import { SessionLogOffset } from '@deepseek-ai/dsh-session'
import type { Session, SessionEvent, SessionSeq } from '@deepseek-ai/dsh-session'

/**
 * Section name the carried prompt registers under during the freeze. Namespaced
 * like the shipped team sections so it cannot collide with any harness-owned,
 * preset-owned, or MCP-contributed name; protected against section drops (see
 * `PROTECTED_PROMPT_SECTIONS`).
 */
export const CARRIED_PROMPT_SECTION_NAME = 'team:carried-system-prompt'

/**
 * Placement of the carried freeze in the assembled section list. The freeze
 * registers one complete section, so the order only labels its canonical-
 * history placement; it continues the Member prompt family (Leader 10290,
 * Member 10300 in `MemberRuntime`).
 */
export const CARRIED_PROMPT_SECTION_ORDER = 10310

/** One committed section of the folded prompt. */
interface FoldedSection {
  readonly name: string
  readonly order: number
  readonly text: string
}

/** Text blocks of one system message event, joined the way the prompt renders them. */
function systemTextOf(event: SessionEvent<'system/message'>): string {
  // 0.3.0 stores one text block per section; renderPrompt trims each section
  // and joins the non-empty ones with blank lines, so the carry reproduces
  // exactly those bytes rather than only the head block.
  return event.data.message.content
    .map(block => (block.type === 'text' ? block.text.trim() : ''))
    .filter(text => text.length > 0)
    .join('\n\n')
}

/**
 * Fold one system message event into the committed-section map with the same
 * semantics the Host's admission projection applies: a reset starts fresh,
 * retired names leave the fold, and every active name keeps its attributed
 * text (the block its `contentIndex` names). An event without section
 * attribution — a legacy or imported whole-prompt write — contributes its
 * joined text as one plain section, in log order.
 */
function applySystemEvent(fold: Map<string, FoldedSection>, event: SessionEvent<'system/message'>, plainOrder: { next: number }): void {
  const message = event.data.message
  const source = message.source as { readonly sections?: readonly { readonly name: string; readonly order: number; readonly state: string; readonly contentIndex: number }[]; readonly reset?: boolean } | undefined
  if (source?.sections === undefined) {
    // A whole-prompt write without section attribution (a legacy or imported
    // head node): its text joins the fold as one contributed section, in log
    // order, rather than replacing the earlier contributions.
    const text = systemTextOf(event)
    if (text === '') return
    const name = `plain:${plainOrder.next}`
    fold.set(name, { name, order: plainOrder.next, text })
    plainOrder.next += 1
    return
  }
  if (source.reset === true) fold.clear()
  for (const section of source.sections) {
    if (section.state === 'retired') {
      fold.delete(section.name)
      continue
    }
    const block = message.content[section.contentIndex]
    fold.set(section.name, {
      name: section.name,
      order: section.order,
      text: block !== undefined && block.type === 'text' ? block.text.trim() : '',
    })
  }
}

/**
 * Render the folded sections the way `renderPrompt` renders an assembly:
 * ascending order, code-unit name order on ties, non-empty trimmed texts
 * joined with blank lines. The carried text reproduces the retiring
 * generation's rendered prompt byte for byte.
 */
function renderFolded(fold: ReadonlyMap<string, FoldedSection>): string {
  return [...fold.values()]
    .sort((a, b) => a.order - b.order || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    .map(section => section.text)
    .filter(text => text.length > 0)
    .join('\n\n')
}

/** Fold the surface's committed `system/message` events, or `undefined` when none committed. */
function carriedOfSystemEvents(events: Iterable<SessionEvent>): string | undefined {
  const fold = new Map<string, FoldedSection>()
  const plainOrder = { next: 0 }
  for (const event of events) {
    if (event.type !== 'system/message') continue
    applySystemEvent(fold, event, plainOrder)
  }
  if (fold.size === 0) return undefined
  const text = renderFolded(fold)
  return text === '' ? undefined : text
}

/**
 * The carried prompt of one live Session: the fold of every committed
 * `system/message` section across its surface. Reads through the Session's
 * own surface fold (`surface.nodes`), so resumed, seeded, and compacted
 * generations all report exactly what their requests carried. `undefined`
 * when the Session never committed a system section — a Member that has not
 * run a model step yet has nothing to carry.
 */
export function carriedSystemPromptOfSession(session: Session): string | undefined {
  const surfaceEvents: SessionEvent[] = []
  for (const seq of session.surface.nodes) {
    // `nodes` are event identities (SessionSeq); snapshotEvents takes log
    // offsets. Re-entering through the validating constructor keeps the two
    // number domains explicit (the seq = log.length contiguity contract).
    const event = session.snapshotEvents(SessionLogOffset(seq), SessionLogOffset(seq + 1))[0]
    if (event === undefined) break
    surfaceEvents.push(event)
  }
  return carriedOfSystemEvents(surfaceEvents)
}

/**
 * The carried prompt of one stored Session, folded from its own events: the
 * surface is rebuilt by applying every message event's `surfaceOp` (append,
 * replace-range), then the system sections fold like the live read. Crash
 * recovery captures through this path — the retiring generation is long
 * disposed, and only its log survives. A seeded generation's system sections
 * live in its inherited prefix, which its own events exclude; callers capture
 * from the seed events instead (see {@link carriedSystemPromptFromSeed}).
 */
export function carriedSystemPromptFromEvents(events: readonly SessionEvent[]): string | undefined {
  const surface: SessionSeq[] = []
  const bySeq = new Map<SessionSeq, SessionEvent>()
  for (const event of events) {
    if (event.surfaceOp === undefined) continue
    bySeq.set(event.seq, event)
    if (event.surfaceOp === 'append') {
      surface.push(event.seq)
      continue
    }
    const { startSeq, endSeq } = event.surfaceOp as { startSeq: SessionSeq; endSeq: SessionSeq }
    const start = surface.indexOf(startSeq)
    const end = surface.indexOf(endSeq)
    // A replace naming nodes this prefix does not hold cannot be folded from a
    // partial log (a seeded generation's own events never see its inherited
    // nodes); fail closed to no carry instead of guessing a surface.
    if (start < 0 || end < start) return undefined
    surface.splice(start, end - start + 1, event.seq)
  }
  return carriedOfSystemEvents(surface.flatMap(seq => {
    const event = bySeq.get(seq)
    return event === undefined ? [] : [event]
  }))
}

/**
 * The carried prompt of one seed prefix: the checkpoint return's inherited
 * events are a contiguous log prefix, so the section fold reads in log
 * order — the same rule the surface fold applies.
 */
export function carriedSystemPromptFromSeed(seed: readonly SessionEvent[]): string | undefined {
  return carriedOfSystemEvents(seed)
}