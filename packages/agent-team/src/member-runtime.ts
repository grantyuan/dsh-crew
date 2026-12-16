/**
 * Per-Member runtime state extracted from the Agent Team Host service: the
 * cohesive per-Member maps and methods that must dispose together across
 * activation, edit, suspend, and removal — the tool-policy restriction seam,
 * the custom role paragraph section, the private skill selection/provider
 * mounts, capability warnings, and private-memory provisioning.
 *
 * This class is Host-side by design: its turn-boundary wait subscribes to
 * Host-level agent events, and every traceable-service registration goes
 * through contexts the Host already owns. The service keeps orchestration
 * (ledger, handles, notifications, recovery); this module owns per-Member
 * runtime invariants.
 *
 * @module @grantyuan/dsh-crew/member-runtime
 */

import { cp, mkdir, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Context } from '@deepseek-ai/cordis'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { Agent, AgentHandle } from '@deepseek-ai/dsh-agent'
import { scopeOf } from '@deepseek-ai/dsh-scope'
import { dshHomePath } from '@deepseek-ai/dsh-home-paths'
import type {
  AgentTeamAgentMember,
  AgentTeamCapabilityWarning,
  AgentTeamMemberCapabilities,
  AgentTeamMemberId,
  AgentTeamMemberPromptProfile,
} from './types.ts'
import * as memberSkills from './member-skills.ts'
import type { MemberSkillSelectionRef } from './member-skills.ts'
import { CARRIED_PROMPT_SECTION_NAME, CARRIED_PROMPT_SECTION_ORDER } from './member-prompt-carry.ts'

/**
 * Read-only core skills shipped beside the preset (the meta skill first:
 * its description routes any skill-management work to itself). Resolved
 * from this module's emitted location so it follows the installed plugin,
 * like the preset roster's own root.
 */
export const BUNDLED_SKILLS_DIRECTORY = resolve(dirname(fileURLToPath(import.meta.url)), '../core-skills')

/** Model-facing capabilities every Team-enabled preset must publish. */
export const AGENT_TEAM_TOOL_NAMES = Object.freeze([
  'team_inbox',
  'team_thread',
  'team_message',
  'team_set_status',
  'team_agree_agent_free',
  'team_claim',
  'team_queue',
  'team_view',
  'team_rate',
  'team_supervise',
  'team_watch',
  'team_job',
  'team_topic',
  'no_more_remind',
  'team_assign_goal',
  'team_decide',
  'context_rollover',
  'context_checkpoint',
  'context_timeline',
  'context_interrupt',
] as const)

/**
 * Section name one Member's custom role paragraph registers under. Namespaced
 * like the shipped team sections so it cannot collide with any harness-owned
 * or preset-owned name.
 */
export const MEMBER_PROMPT_SECTION_NAME = 'team:member-prompt'

/**
 * Section name the designated Leader's standing workflow guidance registers
 * under. It is the Leader's non-blocking dispatch discipline, independent of
 * any custom role paragraph: dispatch, end the turn, wake on Inbox notices.
 */
export const LEADER_PROMPT_SECTION_NAME = 'team:leader-prompt'

/**
 * Names the section-drop seam refuses, fixed in one place for both the
 * runtime listener and the view. The custom role paragraph is the paragraph
 * editor's own authority (a drop toggle must not fight the textarea), and the
 * Team tools' guidance sections follow the Harness tool convention
 * (`tool:<name>`) — tool-agent-team registers none today (its guidance rides
 * tool descriptions in `assembly.tools`), so those entries are a fixed forward
 * defense should guidance sections ever ship. The deployment persona prefix
 * is appended at the check, so Harness persona renames stay covered. The
 * carried system prompt is the frozen verbatim reuse a renewal captured: it
 * is not a curatable section, and dropping it would silently unfreeze the
 * generation instead of removing one topic.
 */
const PROTECTED_PROMPT_SECTIONS: ReadonlySet<string> = new Set([
  MEMBER_PROMPT_SECTION_NAME,
  LEADER_PROMPT_SECTION_NAME,
  CARRIED_PROMPT_SECTION_NAME,
  ...AGENT_TEAM_TOOL_NAMES.map(toolName => `tool:${toolName}`),
])

/** Whether one section name refuses drops at the seam and renders "protected". */
export function isProtectedPromptSection(name: string): boolean {
  return name.startsWith('deployment:persona-') || PROTECTED_PROMPT_SECTIONS.has(name)
}

const sectionByteEncoder = new TextEncoder()

/** UTF-8 byte length of one prompt section — the same measure the paragraph editor's counter uses. */
export function promptSectionByteLength(text: string): number {
  return sectionByteEncoder.encode(text).length
}

/** Escape one tool name for a whole-word text match; tool names are plain identifiers. */
function escapeToolName(name: string): string {
  return name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * Map assembled sections to the tool names their text mentions (whole-word
 * match against one scope's current tool surface). The shared primitive behind
 * the Prompt dialog's "no automatic signal" badge: a section with no mapped
 * tool is prose-only. Ticket 04's usage counts extend this mapping, so the
 * shape (section name → matched tool names) is the contract to keep.
 */
export function sectionToolMapping(
  sections: ReadonlyArray<{ readonly name: string; readonly text: string }>,
  toolNames: readonly string[],
): ReadonlyMap<string, readonly string[]> {
  const matchers = toolNames.map(toolName => ({ toolName, pattern: new RegExp(`\\b${escapeToolName(toolName)}\\b`) }))
  const mapping = new Map<string, string[]>()
  for (const section of sections) {
    mapping.set(section.name, matchers.filter(({ pattern }) => pattern.test(section.text)).map(({ toolName }) => toolName))
  }
  return mapping
}

/**
 * Placement after every harness-owned section: the deployment persona suffix,
 * the last centrally allocated row, sits at 10200, so a human-written role
 * paragraph reads as the Member's own closing word.
 */
export const MEMBER_PROMPT_SECTION_ORDER = 10300

/**
 * The Leader's guidance sits just before the custom role paragraph (10300) so
 * the standing dispatch discipline frames whatever role paragraph follows.
 */
export const LEADER_PROMPT_SECTION_ORDER = 10290

/**
 * The designated Leader's non-blocking workflow: dispatch work and end the
 * turn rather than holding the session thread, then wake on the Host's Inbox
 * notices. Keeps the main thread free so Members can always message the
 * Leader back.
 */
export const LEADER_PROMPT_GUIDANCE = 'Team Leader: dispatch work with team_message, team_queue, or team_assign_goal and then end your turn — never block the session thread waiting on a Member. Members answer in the Thread and the Host wakes you through Inbox notices, so route replies without polling; use team_watch to follow long-running work event-driven. Resolve a Member\'s open question with team_decide rather than holding the thread.'

/** Copy a Remote-supplied capability overlay into owned frozen storage. */
export function deepCopyCapabilities(capabilities: AgentTeamMemberCapabilities): AgentTeamMemberCapabilities {
  const copyAllow = (allow: readonly string[] | undefined): { allow?: readonly string[] } =>
    allow === undefined ? {} : { allow: [...allow] }
  return {
    ...(capabilities.tools === undefined ? {} : { tools: copyAllow(capabilities.tools.allow) }),
    ...(capabilities.skills === undefined ? {} : { skills: copyAllow(capabilities.skills.allow) }),
  }
}

/** Copy a Remote-supplied prompt profile into owned frozen storage. */
export function deepCopyPrompt(prompt: AgentTeamMemberPromptProfile): AgentTeamMemberPromptProfile {
  return {
    ...(prompt.droppedSections === undefined ? {} : { droppedSections: [...prompt.droppedSections] }),
    ...(prompt.customPrompt === undefined ? {} : { customPrompt: prompt.customPrompt }),
    ...(prompt.autoPrune === undefined ? {} : { autoPrune: prompt.autoPrune }),
    ...(prompt.autoExecutePrune === undefined ? {} : { autoExecutePrune: prompt.autoExecutePrune }),
  }
}

/**
 * Filesystem directory segment for one Member's private memory namespace.
 * The `member:<uuid>` ref is a durable ledger identity and must never appear
 * in a path: Windows rejects `:` in a path segment (NTFS parses it as an
 * Alternate Data Stream separator), which made Member activation fail at its
 * first `mkdir` on Windows (issue #7).
 */
export function memberMemoryDirectoryName(memberId: AgentTeamMemberId): string {
  return memberId.replaceAll(':', '-')
}

/** The sanitized absolute private-memory path for one Member, regardless of what the ledger recorded. */
export function memberMemoryDirectoryPath(member: Pick<AgentTeamAgentMember, 'memberId' | 'privateMemoryPath'>): string {
  // Sanitize per segment: only a segment that actually contains the ledger's
  // member identity colon needs rewriting, and the recorded final segment is
  // the only place it can appear. The drive-letter colon of a Windows
  // absolute prefix is not a member identity and must survive untouched, so
  // a colon-free final segment keeps the recorded path verbatim even when
  // earlier segments carry colons.
  const separator = Math.max(member.privateMemoryPath.lastIndexOf('/'), member.privateMemoryPath.lastIndexOf('\\'))
  const finalSegment = separator === -1 ? member.privateMemoryPath : member.privateMemoryPath.slice(separator + 1)
  if (!finalSegment.includes(':')) return member.privateMemoryPath
  const prefix = separator === -1 ? '' : member.privateMemoryPath.slice(0, separator + 1)
  return prefix + memberMemoryDirectoryName(member.memberId)
}

/** Everything the runtime needs from its owning Host service. */
export interface MemberRuntimeDeps {
  /** Host context for agent events, tool schemas, and the workspace registry. */
  readonly ctx: Context
  /** Resolve one Member's live agent context, or throw when it has none. */
  readonly liveMemberContext: (memberId: AgentTeamMemberId) => Context
  /** Agent ids with a turn in flight; shared by reference with the service. */
  readonly runningAgents: ReadonlySet<SessionId>
}

/** Per-Member runtime state; the four maps dispose together with each Member. */
export class MemberRuntime {
  /**
   * Live per-Member tool restriction disposers, mirroring modelSelections:
   * activation registers, disposal paths release, edits swap at a turn
   * boundary. Deliberate interface reservation: the restriction seam is the
   * primitive future Runtime Revision manifests orchestrate — do not remove
   * during cleanup.
   */
  private readonly memberRestrictions = new Map<AgentTeamMemberId, () => void>()
  /**
   * Runtime-derived capability warnings, recomputed at every activation (like
   * memberFailures, keyed by Member and never persisted): persisted warnings
   * would lie after a Host restart or a Harness upgrade renames tools.
   */
  private readonly capabilityWarnings = new Map<AgentTeamMemberId, readonly AgentTeamCapabilityWarning[]>()
  /** Live skill selection refs let capability edits re-filter the catalog without disposing the Session. */
  private readonly skillSelections = new Map<AgentTeamMemberId, MemberSkillSelectionRef>()
  /** Per-Member private skill provider disposers; released with the Member's agent scope. */
  private readonly skillProviderDisposals = new Map<AgentTeamMemberId, () => void>()
  /** Live per-Member custom role paragraph disposers; released with the Member's agent scope. */
  private readonly memberPromptSections = new Map<AgentTeamMemberId, () => void>()
  private readonly memberLeaderPromptSections = new Map<AgentTeamMemberId, () => void>()
  /** Live per-Member section-drop waterfall disposers; released with the Member's agent scope. */
  private readonly memberSectionDrops = new Map<AgentTeamMemberId, () => void>()
  /** Live per-Member carried-prompt freeze disposers; released with the Member's agent scope. */
  private readonly memberCarriedPrompts = new Map<AgentTeamMemberId, () => void>()
  /**
   * The last custom role paragraph text applied to a live Member generation,
   * kept across generation releases — {@link MemberRuntime.forgetMember} is
   * generation-scoped and must not clear it, because renewal retires the old
   * generation before the fresh one compares its carried capture against this
   * text. Only {@link MemberRuntime.cleanupRemovedMember} (irreversible member
   * removal) clears the entry.
   */
  private readonly memberPromptAppliedText = new Map<AgentTeamMemberId, string>()

  constructor(private readonly deps: MemberRuntimeDeps) {}

  /** One Member's live capability warnings, if any; runtime-derived, never persisted. */
  capabilityWarningsFor(memberId: AgentTeamMemberId): readonly AgentTeamCapabilityWarning[] | undefined {
    return this.capabilityWarnings.get(memberId)
  }

  /**
   * Apply one Member's persisted tool allow-list as a scoped restriction on
   * the freshly composed preset surface, and derive activation-time warnings
   * for entries the current tool surface no longer knows. Runs inside setup
   * BEFORE validateMemberPreset so the validation observes the restricted
   * view (the Host always unions the five Team tools over the configured
   * list). Deliberate interface reservation: this restriction seam is the
   * primitive future Runtime Revision manifests orchestrate — do not remove
   * during cleanup.
   */
  applyMemberToolPolicy(agentCtx: Context, member: AgentTeamAgentMember): void {
    const configured = member.capabilities?.tools?.allow
    if (configured === undefined) {
      this.capabilityWarnings.delete(member.memberId)
      return
    }
    // Drop names the current surface does not know rather than failing the
    // activation: a Harness upgrade renaming a tool must not make the Member
    // unavailable. The warning carries the known-name digest so a distant
    // future reader can diagnose the drift.
    const known = this.deps.ctx.tools.getAll(scopeOf(agentCtx)).map(tool => tool.name)
    const knownSet = new Set(known)
    const dropped = configured.filter(name => !knownSet.has(name))
    this.setCapabilityWarnings(member.memberId, dropped.map(name => ({ name, knownNames: known })))
    const allow = [...new Set([...configured.filter(name => knownSet.has(name)), ...AGENT_TEAM_TOOL_NAMES])]
    if (allow.length === 0) return
    // tools.restrict() requires a scoped context and rejects names outside
    // the inherited surface; both errors surface as this Member's activation
    // failure without touching any other Member.
    const dispose = agentCtx.tools.restrict({ allow })
    this.memberRestrictions.set(member.memberId, dispose)
  }

  /** Swap a live Member's tool policy at a turn boundary: dispose the old restriction, apply the new. */
  reapplyMemberToolPolicy(member: AgentTeamAgentMember): void {
    this.releaseCarriedPrompt(member.memberId)
    this.releaseMemberToolPolicy(member.memberId)
    this.applyMemberToolPolicy(this.deps.liveMemberContext(member.memberId), member)
  }

  /** Release one Member's restriction disposer and warning state; safe to call twice. */
  releaseMemberToolPolicy(memberId: AgentTeamMemberId): void {
    const dispose = this.memberRestrictions.get(memberId)
    if (dispose !== undefined) {
      this.memberRestrictions.delete(memberId)
      dispose()
    }
    this.capabilityWarnings.delete(memberId)
  }

  private setCapabilityWarnings(memberId: AgentTeamMemberId, warnings: readonly AgentTeamCapabilityWarning[]): void {
    if (warnings.length === 0) this.capabilityWarnings.delete(memberId)
    else this.capabilityWarnings.set(memberId, Object.freeze([...warnings]))
  }

  /**
   * Register one Member's prompt sections on the freshly composed agent scope.
   * A designated Leader always gets the standing non-blocking dispatch
   * guidance; the custom role paragraph (when present) joins it as the
   * Member's own closing word. Scoping is the isolation: both sections join
   * only this Member's assembled prompt, never a sibling Member or an
   * ordinary Session. A blank stored paragraph registers only the Leader
   * guidance.
   */
  applyMemberPromptSection(agentCtx: Context, member: AgentTeamAgentMember): void {
    if (member.leader === true) {
      this.memberLeaderPromptSections.set(member.memberId, agentCtx.systemPrompt.section({
        name: LEADER_PROMPT_SECTION_NAME,
        order: LEADER_PROMPT_SECTION_ORDER,
        text: LEADER_PROMPT_GUIDANCE,
      }))
    }
    const customPrompt = member.prompt?.customPrompt
    if (customPrompt === undefined || customPrompt.trim() === '') return
    this.memberPromptAppliedText.set(member.memberId, customPrompt)
    this.memberPromptSections.set(member.memberId, agentCtx.systemPrompt.section({
      name: MEMBER_PROMPT_SECTION_NAME,
      order: MEMBER_PROMPT_SECTION_ORDER,
      text: customPrompt,
    }))
  }

  /** Swap a live Member's role paragraph: release the old section, then re-register from the stored profile. */
  reapplyMemberPromptSection(member: AgentTeamAgentMember): void {
    this.releaseCarriedPrompt(member.memberId)
    this.releaseMemberPromptSection(member.memberId)
    this.applyMemberPromptSection(this.deps.liveMemberContext(member.memberId), member)
  }

  /** Release one Member's prompt-section disposers (custom paragraph and Leader guidance); safe to call twice. */
  releaseMemberPromptSection(memberId: AgentTeamMemberId): void {
    const dispose = this.memberPromptSections.get(memberId)
    if (dispose !== undefined) {
      this.memberPromptSections.delete(memberId)
      dispose()
    }
    const leaderDispose = this.memberLeaderPromptSections.get(memberId)
    if (leaderDispose !== undefined) {
      this.memberLeaderPromptSections.delete(memberId)
      leaderDispose()
    }
  }

  /**
   * Whether one Member's carried prompt evidence still reflects the Member's
   * current prompt shape. The activation freeze replaces every assembled
   * section with the captured text, so freezing a capture that predates a
   * prompt-shape edit would mask that edit for the whole fresh generation:
   * the activation declines the freeze and rebuilds from live inputs instead.
   *
   * A capture reflects the shape when it contains the Member's current
   * paragraph verbatim, or — when the paragraph is gone — does not contain
   * the last paragraph the live generation applied. Paragraphs containing
   * prompt placeholders render interpolated, so their captures never match
   * verbatim; those Members simply always rebuild, which is correct.
   */
  carriedPromptReflectsMemberPrompt(member: AgentTeamAgentMember, carried: string): boolean {
    const current = member.prompt?.customPrompt
    if (current !== undefined && current.trim() !== '') return carried.includes(current)
    const lastApplied = this.memberPromptAppliedText.get(member.memberId)
    return lastApplied === undefined || !carried.includes(lastApplied)
  }

  /**
   * Register one Member's dropped-section filter on the freshly composed agent
   * scope: a scoped `system-prompt/assemble` waterfall listener that removes
   * the Member's dropped sections from the authoritative assembly before it
   * flows on. Scoping is the isolation — siblings and ordinary sessions
   * assemble untouched. The filter applies only to assemblies that belong to
   * a turn (the loop assembles every model step with the turn's signal —
   * `assembleContextFor`'s contract), so read-side assemblies — the Prompt
   * dialog's view read, diagnostics — see the full list and a dropped section
   * stays visible and toggleable there. Protected names are refused here at
   * consumption, so a stale ledger that still carries one can never drop it,
   * and a stored list that leaves nothing droppable registers nothing.
   */
  applyMemberSectionDrops(agentCtx: Context, member: AgentTeamAgentMember): void {
    const requested = member.prompt?.droppedSections
    if (requested === undefined || requested.length === 0) return
    const dropped = new Set(requested.filter(name => !isProtectedPromptSection(name)))
    if (dropped.size === 0) return
    this.memberSectionDrops.set(member.memberId, agentCtx.on('system-prompt/assemble', (assembly, context, next) => {
      if (context.signal === undefined) return next()
      assembly.sections = assembly.sections.filter(section => !dropped.has(section.name))
      return next()
    }))
  }

  /** Swap a live Member's drop list at a turn boundary: release the old listener, then re-register from the stored profile. */
  reapplyMemberSectionDrops(member: AgentTeamAgentMember): void {
    this.releaseCarriedPrompt(member.memberId)
    this.releaseMemberSectionDrops(member.memberId)
    this.applyMemberSectionDrops(this.deps.liveMemberContext(member.memberId), member)
  }

  /**
   * Freeze one freshly activated generation's system prompt to the text its
   * retiring generation carried: one `complete` section registered on the
   * agent scope with the captured prompt as its literal (`interpolate:
   * false`) text, so every assembly — read-side ones included — restores it
   * as the sole prompt section and the rendered prompt reproduces the
   * previous generation's bytes exactly; the provider prefix cache behind
   * that prompt survives the renewal. Registered LAST in setup, after the
   * restriction and drop seams: the carried text already embeds whatever
   * those seams contributed when the captured generation assembled, and the
   * complete section is the final authority over the section list. Disposing
   * it releases the freeze; the next assembly then rebuilds from live inputs
   * and retires the name in its admission delta.
   */
  applyCarriedSystemPrompt(agentCtx: Context, memberId: AgentTeamMemberId, carried: string): void {
    this.releaseCarriedPrompt(memberId)
    // The 0.3.0-native primitive: a `complete` section is restored as the sole
    // prompt section of every assembly, and its disposal retires the name in
    // the next admission delta — so a released freeze leaves no stale section
    // behind in the committed fold the carry extraction reads.
    this.memberCarriedPrompts.set(memberId, agentCtx.systemPrompt.section({
      name: CARRIED_PROMPT_SECTION_NAME,
      order: CARRIED_PROMPT_SECTION_ORDER,
      text: carried,
      interpolate: false,
      complete: true,
    }))
  }

  /**
   * Release one Member's carried-prompt freeze; safe to call twice. Any live
   * prompt-shaping swap (tool policy, role paragraph, section drops) releases
   * it first: the Human's edit must reach the next assembly, so the generation
   * rebuilds from current inputs and the next renewal captures the rebuilt
   * prompt as its carry.
   */
  releaseCarriedPrompt(memberId: AgentTeamMemberId): void {
    const dispose = this.memberCarriedPrompts.get(memberId)
    if (dispose === undefined) return
    this.memberCarriedPrompts.delete(memberId)
    dispose()
  }

  /** Release one Member's section-drop disposer; safe to call twice. */
  releaseMemberSectionDrops(memberId: AgentTeamMemberId): void {
    const dispose = this.memberSectionDrops.get(memberId)
    if (dispose !== undefined) {
      this.memberSectionDrops.delete(memberId)
      dispose()
    }
  }

  /**
   * Wait until one live Member's current turn ends or its Session is
   * disposed. While the Agent runs, the current turn keeps its schemas and
   * catalog; the swap happens once idle, so the next step recomputes schemas
   * from the new restriction and the durable replacement skill catalog from
   * the new selection, with the same Session and history surviving.
   * Suspend/remove during the wait resolves it — the disposed handle released
   * the old restriction already and no disposer leaks. Returns whether any
   * wait happened, so the caller can re-check the handle afterwards.
   */
  async awaitTurnBoundary(active: AgentHandle): Promise<boolean> {
    if (!this.deps.runningAgents.has(active.agent.id)) return false
    await new Promise<void>(resolve => {
      const disposers: Array<() => void> = []
      const settle = (): void => {
        for (const dispose of disposers.splice(0)) dispose()
        resolve()
      }
      disposers.push(
        this.deps.ctx.on('agent/status', (payload: { agent: Agent; status: string }) => {
          if (payload.agent !== active.agent) return
          // A turn that ends — clean idle or error — is the boundary; the
          // next step recomputes schemas from the new restriction.
          if (payload.status !== 'running') settle()
        }),
        // Disposal (suspend/remove/reactivation) resolves the wait: the old
        // restriction went with the disposed scope, so only the ledger
        // intent remains to apply at the next activation.
        this.deps.ctx.on('session/disposed', (session: { id: SessionId }) => {
          if (session.id === active.agent.session.id) settle()
        }),
      )
    })
    return true
  }

  /**
   * Register the Member-private skill provider on the created agent's exact
   * scope layer (the traceable-service seam, like the tool restriction):
   * bundled read-only core skills plus this Member's own private directory,
   * with the live selection ref that later capability edits swap in place.
   * The sanitized directory is authoritative: activateMember migrated any
   * legacy colon directory onto it before the provider mounted.
   */
  mountMemberSkillProvider(member: AgentTeamAgentMember, agentCtx: Context, selection: MemberSkillSelectionRef): void {
    this.skillProviderDisposals.set(member.memberId, memberSkills.mountMemberSkillProvider(agentCtx, {
      skillsDirectory: join(memberMemoryDirectoryPath(member), 'skills'),
      bundledSkillsDirectory: BUNDLED_SKILLS_DIRECTORY,
      selection,
    }))
    this.skillSelections.set(member.memberId, selection)
  }

  /** Live-apply a capability edit to a registered selection; a no-op when none exists. */
  swapSkillSelection(memberId: AgentTeamMemberId, allow: readonly string[] | undefined): void {
    this.skillSelections.get(memberId)?.swap(allow)
  }

  /**
   * Provision one Member's private memory namespace: notes/, skills/, and a
   * first-run memory.md scaffold. The Member-private skills directory starts
   * empty; the per-Member provider scans exactly this root (default roots
   * excluded).
   *
   * Existing installs recorded the pre-fix colon directory in the ledger, and
   * `privateMemoryPath` is a durable Member fact the renewal path cannot
   * rewrite: when the legacy directory exists it is renamed onto the sanitized
   * path once (same-parent rename, atomic), so existing private memory
   * survives instead of being silently orphaned. A recorded path that names a
   * different DSH home is never acted on — see `migrateLegacyMemoryDirectory`.
   *
   * A colon-form twin directory is also merged when it exists: a Member may
   * have written files under the ledger identity spelling (the branded
   * `member:<uuid>` ref is what every Team tool result shows, so a
   * hand-assembled path carries the colon). Linux accepts the segment
   * silently — two directories for one Member — while Windows would have
   * failed the write outright. The twin is never a durable-Member-Fact
   * candidate: only the files the Member actually wrote there are worth
   * keeping, and `memory.md` cannot merge, so the sanitized copy always wins
   * and twin-only notes/skills are moved in without overwriting.
   */
  async initializePrivateMemory(path: string, legacyPath?: string): Promise<void> {
    if (legacyPath !== undefined && legacyPath !== path) {
      const migration = await migrateLegacyMemoryDirectory(legacyPath, path)
      // A refusal means the record names a directory in ANOTHER DSH home: this
      // process provisions the Member fresh here instead of taking that
      // directory out of its own home.
      if (migration === 'refused-foreign-home') this.deps.ctx.logger.warn(`agent-team: refused to migrate the recorded Member private memory '${legacyPath}' into '${path}': they are not in the same directory, so the recorded directory names a different DSH home and is left untouched`)
    }
    const twinPath = twinMemoryDirectoryPath(path)
    if (twinPath !== undefined) await mergeTwinMemoryDirectory(twinPath, path)
    await mkdir(join(path, 'notes'), { recursive: true })
    await mkdir(join(path, 'skills'), { recursive: true })
    try {
      await writeFile(join(path, 'memory.md'), '# Member memory\n\nA bounded routing index: identity, durable rules, what is in hand, and one line per topic cluster.\nWriting, compaction, and retirement rules: the bundled `member-memory-manager` skill.\n\n## Identity and role\n- <what this Member owns, and does not own>\n\n## Durable rules\n- <only rules that must bind every step; one line each>\n\n## In hand\n- <overwrite as work moves; this section never accumulates history>\n\n## Notes index\n- <cluster>: `notes/<cluster>/README.md`\n', { flag: 'wx' })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    }
  }

  /** Irreversibly remove one Member: archive its Session and delete its private namespace. */
  async cleanupRemovedMember(member: AgentTeamAgentMember): Promise<void> {
    // The ledger path may still name the legacy colon directory (never
    // activated after the fix): remove both spellings; rm is force-tolerant
    // of the one that does not exist. Every target must sit inside THIS
    // process's members root: the recorded path is a durable absolute fact,
    // and a process resolving another DSH home (an isolated test home, a
    // second instance) would otherwise delete the directory that fact names —
    // the real Member's private memory.
    const sanitized = memberMemoryDirectoryPath(member)
    const targets = sanitized === member.privateMemoryPath ? [sanitized] : [sanitized, member.privateMemoryPath]
    const owned = targets.filter(target => isInsideMembersRoot(target))
    const refused = targets.filter(target => !isInsideMembersRoot(target))
    if (refused.length > 0) this.deps.ctx.logger.warn(`agent-team: refused to delete recorded Member private memory outside this DSH home: ${refused.map(target => `'${target}'`).join(', ')}`)
    const results = await Promise.allSettled([
      this.deps.ctx.workspaceRegistry.archiveSession(member.sessionId),
      ...owned.map(target => rm(target, { recursive: true, force: true })),
    ])
    const failures = results.flatMap(result => result.status === 'rejected' ? [result.reason] : [])
    if (failures.length > 0) throw new AggregateError(failures, `failed to clean up removed Member '${member.memberId}'`)
    this.memberPromptAppliedText.delete(member.memberId)
  }

  /** Drop one Member's transient selection/disposer state after its handle is gone; safe to call twice. */
  forgetMember(memberId: AgentTeamMemberId): void {
    this.skillSelections.delete(memberId)
    const providerDispose = this.skillProviderDisposals.get(memberId)
    if (providerDispose !== undefined) {
      this.skillProviderDisposals.delete(memberId)
      providerDispose()
    }
    this.releaseMemberToolPolicy(memberId)
    this.releaseMemberPromptSection(memberId)
    this.releaseMemberSectionDrops(memberId)
    this.releaseCarriedPrompt(memberId)
  }

  /** Dispose every registered per-Member seam; service shutdown only. */
  disposeAll(): void {
    this.skillSelections.clear()
    for (const dispose of this.skillProviderDisposals.values()) dispose()
    this.skillProviderDisposals.clear()
    for (const dispose of this.memberRestrictions.values()) dispose()
    this.memberRestrictions.clear()
    for (const dispose of this.memberPromptSections.values()) dispose()
    this.memberPromptSections.clear()
    for (const dispose of this.memberLeaderPromptSections.values()) dispose()
    this.memberLeaderPromptSections.clear()
    for (const dispose of this.memberSectionDrops.values()) dispose()
    this.memberSectionDrops.clear()
    for (const dispose of this.memberCarriedPrompts.values()) dispose()
    this.memberCarriedPrompts.clear()
    this.memberPromptAppliedText.clear()
    this.capabilityWarnings.clear()
  }
}

/**
 * One-time in-place migration of a pre-fix colon-named private memory
 * directory onto its sanitized path. A sanitized target that already exists
 * wins (idempotent across restarts and partially migrated installs); a legacy
 * source that never existed is simply the fresh-install case.
 *
 * The rename is confined to one parent directory, which is what the migration
 * has always meant: the recorded path is a durable absolute fact, so a process
 * resolving a different DSH home (an isolated test home, a second instance, a
 * moved home) holds a sanitized target in ITS tree while the record still names
 * the real one. Renaming across trees would take a Member's whole private
 * memory out of its home — silently, since only the next session notices an
 * empty index. Such a source is left exactly where it is, and only that
 * refusal is reported back: every other outcome needs nothing from the caller.
 */
async function migrateLegacyMemoryDirectory(legacyPath: string, path: string): Promise<'refused-foreign-home' | undefined> {
  let legacy: Awaited<ReturnType<typeof stat>>
  try {
    legacy = await stat(legacyPath)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
  if (!legacy.isDirectory()) throw new Error(`legacy Member memory path '${legacyPath}' exists but is not a directory`)
  if (dirname(legacyPath) !== dirname(path)) return 'refused-foreign-home'
  try {
    await stat(path)
    return undefined // Sanitized directory already present: migration already done or a new install.
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
  await rename(legacyPath, path)
  return undefined
}

/**
 * Whether one absolute path names a Member directory inside THIS process's
 * members root. Only such a path is this process's to delete: a recorded path
 * may name the same Member in another DSH home, where the removal happening
 * here has no authority.
 */
function isInsideMembersRoot(candidate: string): boolean {
  const fromRoot = relative(dshHomePath('agent-team', 'members'), resolve(candidate))
  // '' is the members root itself and '..' escapes it: only a real descendant is authorized.
  return fromRoot.length > 0 && !fromRoot.startsWith('..') && !isAbsolute(fromRoot)
}

/** The colon-form twin path of one sanitized Member memory directory, when the segment form admits one. */
function twinMemoryDirectoryPath(sanitizedPath: string): string | undefined {
  const separator = Math.max(sanitizedPath.lastIndexOf('/'), sanitizedPath.lastIndexOf('\\'))
  const prefix = separator === -1 ? '' : sanitizedPath.slice(0, separator + 1)
  const finalSegment = separator === -1 ? sanitizedPath : sanitizedPath.slice(separator + 1)
  // Only the exact sanitized identity segment (`member-<uuid>`) has a colon
  // twin (`member:<uuid>`); any other segment shape has no identity mapping.
  if (!/^member-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(finalSegment)) return undefined
  return `${prefix}member:${finalSegment.slice('member-'.length)}`
}

/** The colon-twin trace name for one conflicting file: `note.md` → `note.colon-twin.md`. */
function colonTwinTraceName(name: string): string {
  const dot = name.lastIndexOf('.')
  return dot <= 0 ? `${name}.colon-twin` : `${name.slice(0, dot)}.colon-twin${name.slice(dot)}`
}

/**
 * Merge a hand-created colon-form twin directory into the sanitized Member
 * memory directory. Unlike the ledger legacy migration this is a merge, not a
 * rename: the sanitized directory is the Member's live root (the injected
 * paths and the skill provider point at it), so on a same-path conflict the
 * live root's copy wins and the twin's losing copy is preserved beside it
 * under a `.colon-twin` name instead of being silently discarded. Twin-only
 * files move in under their own names; the emptied twin directory is then
 * removed so the drift cannot silently recur.
 */
async function mergeTwinMemoryDirectory(twinPath: string, path: string): Promise<void> {
  let twin: Awaited<ReturnType<typeof stat>>
  try {
    twin = await stat(twinPath)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    return
  }
  if (!twin.isDirectory()) return
  await mergeDirectoryContents(twinPath, path)
  await rm(twinPath, { recursive: true, force: true })
}

/** Recursively move every twin file into the live root; an existing live file wins, its twin copy traced beside it. */
async function mergeDirectoryContents(source: string, target: string): Promise<void> {
  await mkdir(target, { recursive: true })
  for (const entry of await readdir(source, { withFileTypes: true })) {
    const sourcePath = join(source, entry.name)
    const targetPath = join(target, entry.name)
    if (entry.isDirectory()) {
      await mergeDirectoryContents(sourcePath, targetPath)
    } else if (entry.isFile()) {
      // rename(2) silently REPLACES an existing target on POSIX (the EEXIST
      // error only exists on Windows, where the colon twin cannot exist at
      // all), so a collision must be detected, not caught: probe the target
      // first. Activation is the single serialized writer, so the
      // probe-to-rename window has no concurrent writer to race.
      let liveFilePresent = true
      try {
        await stat(targetPath)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
        liveFilePresent = false
      }
      // The live root stays authoritative; the twin's losing copy stays
      // traceable beside it instead of being silently discarded.
      await rename(sourcePath, liveFilePresent ? join(target, colonTwinTraceName(entry.name)) : targetPath)
    }
  }
}
