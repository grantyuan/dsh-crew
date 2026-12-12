import type { SidebarRightNavigationParams, TabRecord } from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import {
  TEAM_CHANNEL_KIND,
  TEAM_MESSAGES_KIND,
  TEAM_SESSION_HISTORY_KIND,
  TEAM_TASKS_KIND,
  TEAM_THREAD_KIND,
  TEAM_TOPICS_KIND,
  type TeamMessageCenterParams,
  type TeamSessionHistoryParams,
} from './team-tab-types.ts'

/**
 * Carry the Team tabs across on-screen Session switches.
 *
 * The shipped right Sidebar keeps one surface per Session: when the center pane
 * moves to another Session, the column swaps to that Session's own surface and
 * the Team tabs the Human was reading disappear. This pass carries the Team
 * tabs of the departing Session onto the arriving Session's surface, so the
 * right column keeps showing the same Team pages while the Human moves between
 * the Team conversation and a Member's conversation.
 *
 * The pass is conservative in every direction:
 * - it runs only while Team mode is active — outside it the shipped per-Session
 *   behavior is the product;
 * - it runs only when the departing column was expanded — an open expands the
 *   arriving column too, and a closed column stays closed;
 * - tabs the arriving Session already stands for (same identity, same params)
 *   are never duplicated, and tabs the Human closed on the arriving Session
 *   during this run are not resurrected;
 * - a pass that cannot open on the arriving Session within its frame budget
 *   abandons itself when a newer switch moves the screen on.
 *
 * Nothing here is durable: a page reload restores each Session's own surface
 * from the Sidebar's own persistence, and this pass starts fresh.
 */

/** The Team tab kinds the carry recognizes: the six pages the plugin owns. */
export type CarriedTeamTabKind =
  | typeof TEAM_CHANNEL_KIND
  | typeof TEAM_THREAD_KIND
  | typeof TEAM_TASKS_KIND
  | typeof TEAM_TOPICS_KIND
  | typeof TEAM_MESSAGES_KIND
  | typeof TEAM_SESSION_HISTORY_KIND

export const TEAM_CARRY_TAB_KINDS: readonly CarriedTeamTabKind[] = [
  TEAM_CHANNEL_KIND,
  TEAM_THREAD_KIND,
  TEAM_TASKS_KIND,
  TEAM_TOPICS_KIND,
  TEAM_MESSAGES_KIND,
  TEAM_SESSION_HISTORY_KIND,
]

/** One Team tab captured from a departing Session, ready to be reopened elsewhere. */
export interface CarriedTeamTab {
  readonly kind: CarriedTeamTabKind
  /** For Channel/Thread the whole `dsh-resource://team/...` address; for pages, the committed contentId. */
  readonly address: string
  /** The opener's navigation params, when the tab's occurrence still knows them. */
  readonly params: SidebarRightNavigationParams | undefined
}

/**
 * The Sidebar face the carry reads and writes: a subset of the controller's
 * public surface (`ctx.sidebarRight` satisfies it through the wiring adapter in
 * `index.ts`), so the pass stays testable without a Session.
 */
export interface CarryOverSidebarFace {
  /** The Session the Sidebar surface is mounted on right now, if any. */
  onScreenSession(): string | undefined
  /** The committed tabs of one Session; empty before that Session was adopted. */
  tabsIn(sessionId: string): readonly TabRecord[]
  openResource(address: string, options?: { readonly params?: SidebarRightNavigationParams }): void
  openTab(kind: string, options?: { readonly params?: SidebarRightNavigationParams }): void
  /** Whether the right column is expanded right now. */
  isExpanded(): boolean
  /** Register a close listener for one tab kind; returns its disposer. */
  registerCloseHandler(kind: string, handler: (sessionId: string, tab: TabRecord) => void): () => void
}

/**
 * Capture one committed tab record into a carry item, or `undefined` when it is
 * not a Team tab or cannot stand on its own. A session-history page without its
 * Member id renders the welcome surface, so carrying it would seed an empty
 * tab; it is skipped instead.
 */
export function carriedTeamTabOf(
  tab: { readonly id: string; readonly kind: string; readonly contentId: string },
  params: SidebarRightNavigationParams | undefined,
): CarriedTeamTab | undefined {
  switch (tab.kind) {
    case TEAM_CHANNEL_KIND:
    case TEAM_THREAD_KIND:
      return { kind: tab.kind, address: tab.contentId, params }
    case TEAM_TASKS_KIND:
    case TEAM_TOPICS_KIND:
      // List pages take no params: each deduplicates per pane on its own.
      return { kind: tab.kind, address: tab.contentId, params: undefined }
    case TEAM_MESSAGES_KIND:
      // A Message Center tab without params is the Human's own center.
      return { kind: tab.kind, address: tab.contentId, params }
    case TEAM_SESSION_HISTORY_KIND:
      if ((params as TeamSessionHistoryParams | undefined)?.memberId === undefined) return undefined
      return { kind: tab.kind, address: tab.contentId, params }
    default:
      return undefined
  }
}

/**
 * The identity a carried tab is deduplicated by. Resources by their whole
 * address (the address is the content identity); the two list pages by kind;
 * the Member pages by their params — a `multiple: true` page without a pattern
 * gains a fresh contentId on every open, so address alone cannot tell two
 * Member archives apart.
 */
export function carriedTabKeyOf(tab: CarriedTeamTab): string {
  switch (tab.kind) {
    case TEAM_CHANNEL_KIND:
    case TEAM_THREAD_KIND:
      return `${tab.kind}:${tab.address}`
    case TEAM_MESSAGES_KIND: {
      const params = tab.params as TeamMessageCenterParams | undefined
      return `${TEAM_MESSAGES_KIND}:${params?.memberId ?? ''}:${params?.workspaceId ?? ''}`
    }
    case TEAM_SESSION_HISTORY_KIND: {
      const params = tab.params as TeamSessionHistoryParams | undefined
      return `${TEAM_SESSION_HISTORY_KIND}:${params?.memberId ?? ''}:${params?.workspaceId ?? ''}`
    }
    default:
      return tab.kind
  }
}

/** How many frames one carry waits for the arriving Session's store to be adopted. */
const CARRY_ATTEMPTS = 30
/** Frames past the switch before the first expanded-state sample. */
const SAMPLE_FRAMES = 3
/** Re-sample interval while a Session stays on screen, so late expands and collapses still correct the sample. */
const SAMPLE_INTERVAL = 30

export interface TeamTabCarryOverDeps {
  /** The navigation params one committed tab carries, when its occurrence is still known. */
  readonly paramsOf: (sessionId: string, tabId: string) => SidebarRightNavigationParams | undefined
  readonly isTeamMode: () => boolean
  readonly schedule: (fn: () => void) => void
}

/**
 * The carry pass itself: stateless between switches except for two runtime-only
 * records — each Session's latest expanded-state sample, and the tab identities
 * the Human closed per Session during this run.
 */
export class TeamTabCarryOver {
  private readonly expansionSamples = new Map<string, boolean>()
  private readonly closedHere = new Map<string, Set<string>>()
  private readonly closeDisposers: (() => void)[] = []

  constructor(
    private readonly face: CarryOverSidebarFace,
    private readonly deps: TeamTabCarryOverDeps,
  ) {}

  /**
   * Remember which Team tabs the Human closed on each Session, so a later carry
   * does not resurrect them. The Sidebar runs the handler before removal, so
   * the tab's occurrence still knows its params at that moment.
   */
  registerCloseHandlers(): void {
    for (const kind of TEAM_CARRY_TAB_KINDS) {
      this.closeDisposers.push(this.face.registerCloseHandler(kind, (sessionId, tab) => {
        const captured = carriedTeamTabOf(tab, this.deps.paramsOf(sessionId, tab.id))
        if (captured === undefined) return
        const closed = this.closedHere.get(sessionId) ?? new Set<string>()
        closed.add(carriedTabKeyOf(captured))
        this.closedHere.set(sessionId, closed)
      }))
    }
  }

  dispose(): void {
    for (const dispose of this.closeDisposers.splice(0)) dispose()
  }

  /**
   * One on-screen Session change: sample the arriving Session's expanded state,
   * then carry the departing Session's Team tabs over. A departure the carry
   * never sampled defaults to carrying — the shipped behavior already expands
   * the arriving column on any open, so carrying is the conservative direction.
   */
  onScreenChanged(from: string | undefined, to: string | undefined): void {
    if (from === to) return
    if (to !== undefined) this.scheduleExpansionSample(to)
    if (from === undefined || to === undefined) return
    if (!this.deps.isTeamMode()) return
    if (this.expansionSamples.get(from) === false) return
    this.carryTo(to, this.capture(from))
  }

  /** The committed Team tabs of one Session, ready to reopen elsewhere. */
  capture(sessionId: string): CarriedTeamTab[] {
    const carried: CarriedTeamTab[] = []
    for (const tab of this.tabsOf(sessionId)) {
      const captured = carriedTeamTabOf(tab, this.deps.paramsOf(sessionId, tab.id))
      if (captured !== undefined) carried.push(captured)
    }
    return carried
  }

  private carryTo(sessionId: string, carried: readonly CarriedTeamTab[]): void {
    const keys = this.identityKeys(sessionId)
    const closed = this.closedHere.get(sessionId)
    const pending = carried.filter(tab => {
      const key = carriedTabKeyOf(tab)
      return !keys.has(key) && (closed === undefined || !closed.has(key))
    })
    if (pending.length > 0) this.openPending(sessionId, pending, CARRY_ATTEMPTS)
  }

  /** The identity keys the Session already stands for, params included. */
  private identityKeys(sessionId: string): Set<string> {
    const keys = new Set<string>()
    for (const tab of this.capture(sessionId)) keys.add(carriedTabKeyOf(tab))
    return keys
  }

  /**
   * Open the pending tabs on the arriving Session, one per frame, retrying
   * while its store has not been adopted yet (the open throws until then).
   * Identity is re-checked every frame: a tab an earlier attempt already
   * opened, or one the Human closed mid-carry, is no longer pending. A newer
   * switch abandons the pass — it carries the tabs itself.
   */
  private openPending(sessionId: string, pending: CarriedTeamTab[], attempts: number): void {
    const remaining = [...pending]
    const step = (left: number): void => {
      if (left <= 0 || remaining.length === 0 || this.face.onScreenSession() !== sessionId) return
      const keys = this.identityKeys(sessionId)
      const closed = this.closedHere.get(sessionId)
      for (let index = remaining.length - 1; index >= 0; index--) {
        const tab = remaining[index]
        if (tab === undefined) continue
        const key = carriedTabKeyOf(tab)
        if (keys.has(key) || closed?.has(key)) remaining.splice(index, 1)
      }
      if (remaining.length === 0) return
      const next = remaining[0]
      if (next !== undefined && this.openOne(next)) remaining.shift()
      this.deps.schedule(() => step(left - 1))
    }
    this.deps.schedule(() => step(attempts))
  }

  /** One open attempt; `false` means the arriving store is not adopted yet. */
  private openOne(tab: CarriedTeamTab): boolean {
    const options = tab.params === undefined ? undefined : { params: tab.params }
    try {
      switch (tab.kind) {
        case TEAM_CHANNEL_KIND:
        case TEAM_THREAD_KIND:
          this.face.openResource(tab.address, options)
          return true
        case TEAM_TASKS_KIND:
        case TEAM_TOPICS_KIND:
          this.face.openTab(tab.kind)
          return true
        default:
          this.face.openTab(tab.kind, options)
          return true
      }
    } catch {
      return false
    }
  }

  private tabsOf(sessionId: string): readonly TabRecord[] {
    try {
      return this.face.tabsIn(sessionId)
    } catch {
      // A Session whose store was never adopted has no tabs to read.
      return []
    }
  }

  /**
   * Sample the column's expanded state while a Session is on screen: first a
   * few frames after the switch (the store may not be adopted yet), then again
   * on an interval, so an expand or collapse the Human makes later still
   * corrects the sample the next switch reads. The poll ends by itself once
   * the Session leaves the screen.
   */
  private scheduleExpansionSample(sessionId: string): void {
    let frames = SAMPLE_FRAMES
    const tick = (): void => {
      if (this.face.onScreenSession() !== sessionId) return
      if (frames > 0) {
        frames -= 1
        this.deps.schedule(tick)
        return
      }
      try {
        this.expansionSamples.set(sessionId, this.face.isExpanded())
      } catch {
        // Not adopted yet: no sample this round; an unsampled departure carries.
      }
      frames = SAMPLE_INTERVAL
      this.deps.schedule(tick)
    }
    this.deps.schedule(tick)
  }
}
