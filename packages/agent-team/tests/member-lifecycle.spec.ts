import { changeBaseline, nextChange } from './helpers/change-stream.ts'
import { CloseUpgradeState, isPlainStopClose, statusCloseChunks } from './helpers/scripted-close.ts'
import { executeToolCall } from './helpers/tool-call.ts'
import { access, mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve, basename, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
// Slow CI machines (windows lane) can stretch multi-generation rollover
// chains past the default per-test budget. Every test here boots a real
// Host harness and waits on asynchronous session transitions, so both this
// per-test budget and the waitFor deadline below (kept equal) need headroom.
vi.setConfig({ testTimeout: 60_000 })

import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import Include from '@deepseek-ai/cordis-plugin-include'
import Group from '@deepseek-ai/cordis-plugin-group'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import AgentPresetPlugin from '@deepseek-ai/dsh-agent-preset'
import AgentPresetRegistry, { type AgentPreset, type PresetDefinition } from '@deepseek-ai/dsh-agent-preset-registry'
import LlmRuntime, { ToolCallId, createUserMessage, LlmAdapter, type ContextFormed } from '@deepseek-ai/dsh-llm'
import type { GenerateOptions, StreamChunk } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import SessionStore from '@deepseek-ai/dsh-session-store'
import * as JsonlSessionPersistence from '@deepseek-ai/dsh-session-persistence-jsonl'
import { SessionFormatUnsupportedError } from '@deepseek-ai/dsh-session-persistence'
import SessionTitle from '@deepseek-ai/dsh-session-title'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import Storage from '@deepseek-ai/dsh-storage'
import { DomainFacility, type KvTable } from '@deepseek-ai/dsh-storage-domain'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import * as NativeToolExecutor from '@deepseek-ai/dsh-tool-registry-native'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import AgentTeam, { AGENT_TEAM_ASSISTANT_MEMBER_ID, AGENT_TEAM_HUMAN_MEMBER_ID, AGENT_TEAM_TOOL_NAMES, isTsxDevMode, markAgentTeamPreset, teamPresetScopeMismatchMessage } from '../src/index.ts'
import { checkpointRefFor, foldTeamContextProjection } from '../src/context-projection.ts'
import { AGENT_TEAM_PLUGIN_ID, continuationCheckpointRefOf, handoffOf, isCheckpointContinuationMessage, isHandoffMessage } from '../src/context-source.ts'
import { RECOVERY_DELAY_MS } from '../src/recovery.ts'
import { RELEVANCE_JUDGE_SYSTEM_PREFIX } from '../src/context-relevance.ts'
import { CONTINUATION_NUDGE_MARKER, CONTINUATION_QUIET_MS, CONTINUATION_REARM_MS, continuationNudgeText } from '../src/continuation-watcher.ts'
import { LIAISON_COOLDOWN_MS, LIAISON_REPORT_GRACE_MS } from '../src/completion-liaison.ts'
import type { AgentTeamChannelRef, AgentTeamClaimRef, AgentTeamMemberId, AgentTeamOperation, AgentTeamOperationId, AgentTeamRequestId, AgentTeamThreadRef, AgentTeamAgentMember } from '../src/types.ts'
import type { StopScheduleBoundary } from '../src/stop-schedule.ts'
import { AgentTeamLedger, agentTeamHumanActor } from '../src/ledger.ts'
import { carriedSystemPromptFromEvents } from '../src/member-prompt-carry.ts'
import { MemoryStorageBackend } from './helpers/memory-backend.ts'

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    'runtime-context': { kind: 'runtime-context' } & ContextFormed
  }
}

const cleanups: Array<() => Promise<void>> = []
const originalDshHome = process.env.DSH_HOME
const requestId = (value: string): AgentTeamRequestId => value as AgentTeamRequestId
/** The real Host ledger, exposed only to install deterministic commit-failure seams in tests. */
function hostLedger(ctx: Context): AgentTeamLedger {
  return (ctx.agentTeam as unknown as { ledger: AgentTeamLedger }).ledger
}
/** A cold ledger over the same table: sequential-replay validation must accept the stored records. */
function replayLedger(facility: DomainFacility): AgentTeamLedger {
  return new AgentTeamLedger(facility.get('agent_team')!.table('operations') as unknown as KvTable<AgentTeamOperationId, AgentTeamOperation>)
}
/** The ENOENT shape the JSONL backend raises when a walk hits a win32 staging directory mid-rename. */
const persistenceRaceError = (): Error =>
  Object.assign(new Error("scandir ENOENT: transient win32 staging directory raced the walk (test seam)"), { code: 'ENOENT' })

afterEach(async () => {
  await Promise.all(cleanups.splice(0).map(cleanup => cleanup()))
  if (originalDshHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = originalDshHome
})

class EmptyAdapter extends LlmAdapter {
  // The pressure policy resolves the current route's context capacity through
  // the LLM service; the mock route reports a large window so ordinary turns
  // stay below every budget.
  override resolveModel(provider: string, model: string) { return Promise.resolve({ provider, id: model, name: model, context: { contextWindow: 320_000 } }) }
  // Scripted turns must honor the Member loop-discipline contract: a text-only
  // round without a terminal team_set_status declaration reads as a guard
  // fault and would open a continue turn no test budgets for. The declaration
  // round and its closing text are two separate model calls.
  protected readonly closeUpgrade = new CloseUpgradeState()
  async * stream(_options: GenerateOptions): AsyncIterable<StreamChunk> {
    const pending = this.closeUpgrade.takePendingClose()
    if (pending !== undefined) {
      for (const chunk of pending) yield chunk
      return
    }
    for (const chunk of this.closeUpgrade.holdClosingText(textResponse('Done.'))) yield chunk
  }
}

class ScriptedAdapter extends EmptyAdapter {
  readonly requests: GenerateOptions[] = []
  /** Session ids that produced each recorded request, aligned with `requests`. */
  readonly requestSessions: Array<string | undefined> = []
  private readonly responses: StreamChunk[][] = []
  private readonly rawQueue: StreamChunk[][] = []
  /** Context window per model name; the pressure route probe drives this. */
  resolveModelWindow: (model: string) => number = () => 320_000
  /** Default per-request output cap per model; the pressure budget reserve reads this. */
  resolveMaxTokens: (model: string) => number | undefined = () => undefined

  override resolveModel(provider: string, model: string) {
    const defaultMaxTokens = this.resolveMaxTokens(model)
    return Promise.resolve({ provider, id: model, name: model, ...(defaultMaxTokens === undefined ? {} : { defaultMaxTokens }), context: { contextWindow: this.resolveModelWindow(model) } })
  }

  enqueue(response: StreamChunk[]): void {
    this.responses.push(response)
  }

  /** Bypasses the close upgrade: intentionally faulty rounds must stay faulty. */
  enqueueRaw(response: StreamChunk[]): void {
    this.rawQueue.push(response)
  }

  /**
   * Model requests excluding the closing text rounds that the close upgrade
   * holds: a scripted close costs one extra model request (the terminal
   * declaration) whose round carries no scripted intent, so turn-count
   * assertions keep measuring the scripted rounds.
   */
  get workRequests(): GenerateOptions[] {
    return this.requests.filter((_, index) => !this.closingRequestIndexes.has(index))
  }

  private readonly closingRequestIndexes = new Set<number>()

  override async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    const pending = this.closeUpgrade.takePendingClose()
    const index = this.requests.length
    this.requests.push(options)
    this.requestSessions.push((options as { sessionId?: string }).sessionId)
    // The closing text round held by the previous call's declaration is
    // served verbatim: it ends the turn as a healthy completed stop.
    if (pending !== undefined) {
      this.closingRequestIndexes.add(index)
      for (const chunk of pending) yield chunk
      return
    }
    // Raw responses (intentionally faulty rounds) never upgrade; queued
    // responses upgrade a legacy text close into the declaration round.
    const raw = this.rawQueue.shift()
    if (raw !== undefined) {
      for (const chunk of raw) yield chunk
      return
    }
    const response = this.responses.shift()
    if (response === undefined) throw new Error('ScriptedAdapter response queue is empty')
    // Legacy single-text closes upgrade to the declaration round plus the
    // held closing text, keeping every scripted close a healthy stop.
    if (isPlainStopClose(response)) {
      for (const chunk of this.closeUpgrade.holdClosingText(response)) yield chunk
      return
    }
    for (const chunk of response) yield chunk
  }
}

/**
 * The Host's dispatch-relevance call rides the same provider as Member turns, so
 * this subclass answers it from a separate verdict queue keyed on the judge's own
 * system line: relevance tests set the model's score without guessing how many
 * Member turns happen to land in between.
 */
class JudgingAdapter extends ScriptedAdapter {
  /** The system prompt of each relevance call, in order; its length is the call count. */
  readonly judgements: string[] = []
  private readonly verdicts: StreamChunk[][] = []

  /** Queue one model verdict for the next relevance call. */
  verdict(score: number | string): void {
    this.verdicts.push(textResponse(typeof score === 'number' ? `{"relevance": ${score}}` : score))
  }

  override async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    const system = typeof options.system === 'string' ? options.system : ''
    if (!system.includes(RELEVANCE_JUDGE_SYSTEM_PREFIX)) {
      yield* super.stream(options)
      return
    }
    this.requests.push(options)
    this.judgements.push(system)
    const verdict = this.verdicts.shift() ?? textResponse('{"relevance": 0}')
    for (const chunk of verdict) yield chunk
  }
}

/**
 * Answers the retirement recap digest from its own queue keyed on the digest
 * system line, so recap tests never budget the Member's own turns: every other
 * call stays the empty harness's healthy `Done.` round. The digest reply is the
 * bounded JSON the parser expects.
 */
class GatedAdapter extends ScriptedAdapter {
  readonly started = Promise.withResolvers<void>()
  readonly release = Promise.withResolvers<void>()
  private calls = 0

  /**
   * 1-based model-call number whose stream blocks until `release`; default 1.
   * `abruptRelease` serves nothing after the gate: the force-stop tests kill
   * the turn while it is parked, and serving the closing declaration there
   * would let the stop-reminder wake consume the held text into the session
   * the stop was meant to keep clean.
   */
  constructor(private readonly gateAt = 1, private readonly options: { abruptRelease?: boolean } = {}) { super() }

  override async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    this.calls += 1
    // The closing text round held by the previous call's declaration is
    // served verbatim, ahead of the gate check.
    const pending = this.closeUpgrade.takePendingClose()
    if (pending !== undefined) {
      this.requests.push(options)
      for (const chunk of pending) yield chunk
      return
    }
    if (this.calls !== this.gateAt) {
      yield* super.stream(options)
      return
    }
    this.requests.push(options)
    this.started.resolve()
    await this.release.promise
    if (this.options.abruptRelease) throw new Error('aborted mid-flight by the force stop (test seam)')
    for (const chunk of this.closeUpgrade.holdClosingText(textResponse('Initial work finished.'))) yield chunk
  }
}

/**
 * Two independent park points keyed on call order: the first parked call holds
 * its Member's running turn (the handle disposal waits for the loop to
 * settle), the second parks a dispatch judgement. Staging a judgement that
 * outlives its Team needs both live at once, which the single-gate adapters
 * cannot express.
 */
class TwoGateAdapter extends ScriptedAdapter {
  readonly gates = [0, 1].map(() => ({ started: Promise.withResolvers<void>(), release: Promise.withResolvers<void>() }))
  private calls = 0

  override async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    const pending = this.closeUpgrade.takePendingClose()
    if (pending !== undefined) {
      this.requests.push(options)
      for (const chunk of pending) yield chunk
      return
    }
    const gate = this.gates[this.calls]
    this.calls += 1
    if (gate === undefined) {
      yield* super.stream(options)
      return
    }
    this.requests.push(options)
    gate.started.resolve()
    await gate.release.promise
    for (const chunk of this.closeUpgrade.holdClosingText(textResponse('Acknowledged.'))) yield chunk
  }
}

function toolCallResponse(rawCallId: string, name: string, args: object): StreamChunk[] {
  const id = ToolCallId(rawCallId)
  const argumentsJson = JSON.stringify(args)
  return [
    { type: 'block-start', index: 0, blockType: 'tool-call' },
    { type: 'tool-call-delta', index: 0, id, name, argumentsDelta: argumentsJson },
    { type: 'block-end', index: 0, block: { type: 'tool-call', id, name, arguments: argumentsJson } },
    { type: 'usage', usage: { inputTokens: 10, outputTokens: 5 } },
    { type: 'finish', reason: { kind: 'tool-calls' } },
  ]
}

function textResponse(text: string): StreamChunk[] {
  // The final text round of a scripted close; the adapter prepends the
  // terminal team_set_status declaration (see withClosingStatus) so the
  // response guard reads the turn as healthy. The token accounting stays on
  // the scripted body so pressure-budget tuning is untouched.
  return [
    { type: 'block-start', index: 0, blockType: 'text' },
    { type: 'text-delta', index: 0, text },
    { type: 'block-end', index: 0, block: { type: 'text', text } },
    { type: 'usage', usage: { inputTokens: 10, outputTokens: text.length } },
    { type: 'finish', reason: { kind: 'stop' } },
  ]
}

function truncatedResponse(text: string): StreamChunk[] {
  // The provider-forced stop shape: the same text close cut off at the
  // per-request output cap, so the turn ends at reason `max-tokens`.
  return [
    { type: 'block-start', index: 0, blockType: 'text' },
    { type: 'text-delta', index: 0, text },
    { type: 'block-end', index: 0, block: { type: 'text', text } },
    { type: 'usage', usage: { inputTokens: 10, outputTokens: text.length } },
    { type: 'finish', reason: { kind: 'max-tokens' } },
  ]
}

function waitForIdle(ctx: Context, agent: NonNullable<ReturnType<Context['agents']['get']>>): Promise<void> {
  // State-aware: an agent already idle resolves immediately; the event
  // listener only covers agents that still have a transition ahead.
  if (agent.status === 'idle') return Promise.resolve()
  return new Promise(resolve => {
    const dispose = ctx.on('agent/status', ({ agent: subject, status }) => {
      if (subject !== agent || status !== 'idle') return
      dispose()
      resolve()
    })
  })
}

type PersistenceBackend = 'jsonl'

/**
 * The real roster with one test seam: agents armed here resolve no preset
 * composition, exactly as members composed before a bundle-row reload do.
 * Agents composed after arming resolve normally, so a re-activation heals.
 * While `failingMount` is set, preset mounts throw, as a Host restart against
 * a broken preset would, leaving an enabled Member without a live session.
 */
class TestablePresets extends AgentPresetRegistry {
  readonly orphaned = new WeakSet<Context>()
  failingMount = false

  override composedPreset(agentCtx: Context): string | undefined {
    if (this.orphaned.has(agentCtx)) return undefined
    return super.composedPreset(agentCtx)
  }

  override async mount(agentCtx: Context, id?: string): Promise<AgentPreset> {
    if (this.failingMount) throw new Error(`preset '${id ?? 'default'}' failed to load (test seam)`)
    return super.mount(agentCtx, id)
  }
}

async function realHarness(
  adapter: LlmAdapter = new EmptyAdapter(),
  persistenceBackend: PersistenceBackend = 'jsonl',
  reopen?: { readonly root: string },
  options?: { readonly realMeter?: boolean; readonly decisionModelProfiles?: string; readonly decisionModelDefaultProfileId?: string },
): Promise<{
  readonly ctx: Context
  readonly workspaceId: WorkspaceId
  readonly root: string
  readonly project: string
  readonly workspaces: Map<WorkspaceId, { id: WorkspaceId; path: string; attachSession: () => Promise<void> }>
  readonly teamFiber: Awaited<ReturnType<Context['plugin']>>
  /** Sessions the fake workspace registry archived, in archive order. */
  readonly archived: readonly SessionId[]
  readonly presets: TestablePresets
  /** Writable fake meter pressure; tests drive the thresholds through it. */
  readonly pressureState: { usageTokens: number; bySession: Map<string, number>; failFor: Set<string> }
  /** Writable fake owned-jobs list; tests drive the rollover guard through it. */
  readonly jobsState: { jobs: Array<{ id: string; label: string; status: string; reported: boolean }> }
}> {
  const root = reopen?.root ?? await mkdtemp(join(tmpdir(), 'dsh-crew-member-'))
  const project = join(root, 'project')
  const persistence = join(root, 'sessions')
  if (reopen === undefined) await Promise.all([mkdir(project), mkdir(persistence)])
  process.env.DSH_HOME = join(root, 'dsh-home')
  // The preset's compaction row points at a real file with a file: URL, so
  // its health check and the `compaction` service are both genuine. The
  // forced-reduction entry point replaces the older span with one checkpoint
  // message, so the surface generation advances like a real engine's.
  const compactionStub = join(root, 'compaction-stub.mjs')
  await writeFile(compactionStub, [
    "export const name = 'test-compaction'",
    "export function apply(scope) { scope.provide('compaction', { compactNow: async () => null, compactIfNeeded: async () => null, compactRegion: async (start, end, agent) => { const shadowed = agent.session.surface.nodes.filter(seq => seq >= start && seq <= end).slice(1); if (shadowed.length === 0) return null; agent.session.append([['user/message', { id: 'msg-stub-checkpoint', role: 'user', content: [{ type: 'text', text: 'Stub compaction checkpoint.' }], source: { kind: 'user' } }, { surfaceOp: { op: 'replace', startSeq: shadowed[0], endSeq: shadowed[shadowed.length - 1] }, sourceEventSeqs: shadowed }]]); return null } }) }",
    '',
  ].join('\n'))
  // The team-member definition as one declarative row, the same shape the
  // shipped cordis.patch.yml declares; bare internal loader names resolve
  // through the self-linked node_modules.
  const teamMemberPlugins: PresetDefinition['plugins'] = [
    { id: 'member-context', name: '@grantyuan/dsh-crew/member-context' },
    { id: 'member-time-context', name: '@grantyuan/dsh-crew/member-time-context' },
    { id: 'team-tools', name: '@grantyuan/dsh-crew/tools' },
    { id: 'compaction', name: 'cordis:group', group: true, isolate: { compaction: true }, config: [
      { id: 'compaction-stub', name: pathToFileURL(compactionStub).href },
    ] },
  ]

  const ctx = new Context()
  // rc.1: preset health resolves package rows by walking node_modules above
  // ctx.baseUrl — point at this repository, where the harness and bundle
  // packages are linked, as a real profile install would.
  ctx.baseUrl = pathToFileURL(resolve(import.meta.dirname, '../../../')).href + '/'
  await ctx.plugin(Loader)
  ctx.loader.builtins.include = Include
  ctx.loader.builtins.group = Group
  await ctx.plugin(LlmRuntime)
  ctx.llm.registerAdapter(['mock'], adapter)
  await ctx.plugin(SessionStore)
  // The preset registry injects 'sessionProjections'; the roster stays PENDING without it.
  await ctx.plugin(PersistedSessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  // rc.3 moved tool execution out of the tools service: mount the native
  // executor the same way the deployment's agent-tool-presentation row does.
  await ctx.plugin(NativeToolExecutor)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(AgentLoop, { agents: [] })
  ctx.provide('agentDefaultModel', { currentSelection: () => ({ provider: 'mock', model: 'mock' }) })
  // The Team pressure policy reads the token meter at every Member pre-step,
  // and manual compaction measures through the same Host seam; tests that
  // need pressure control override this with a writable fake. The fake keeps
  // the real measurement's `nodes` shape (empty: nothing priced) so compaction
  // reads it as a surface with nothing compactable. A `realMeter` harness
  // mounts the shipped TokenMeter instead, so a test can exercise the real
  // measurement path end to end.
  const pressureState = { usageTokens: 0, bySession: new Map<string, number>(), failFor: new Set<string>() }
  if (options?.realMeter === true) {
    const { default: TokenMeter } = await import('@deepseek-ai/dsh-token-meter')
    await ctx.plugin(TokenMeter)
  } else {
    ctx.provide('tokenMeter', { measure: (session: { id: string }): { totalTokens: number; nodes: readonly never[] } => {
      if (pressureState.failFor.has(session.id)) throw new Error('meter unavailable for this session')
      return { totalTokens: pressureState.bySession.get(session.id) ?? pressureState.usageTokens, nodes: [] }
    } })
  }
  // The rollover job guard reads the member-scoped jobs registry; a writable
  // fake lets tests drive owned-job states.
  const jobsState: { jobs: Array<{ id: string; label: string; status: string; reported: boolean }> } = { jobs: [] }
  ctx.provide('jobs', { list: () => jobsState.jobs })
  if (persistenceBackend === 'jsonl') await ctx.plugin(JsonlSessionPersistence, { root: persistence })
  await ctx.plugin(SessionTitle, { fallbackMaxWords: 5, fallbackMaxBytes: 40, maxTitleBytes: 80 })
  // The registry injects 'sessionProjections'; the roster stays PENDING without it.
  await ctx.plugin(TestablePresets, { default: 'team-member' })
  await ctx.plugin(AgentPresetPlugin, { id: 'team-member', plugins: teamMemberPlugins })
  await ctx.plugin(Storage)
  ctx.storage.backend.register('memory', new MemoryStorageBackend())
  const facility = new DomainFacility(ctx, { backend: 'memory', routes: {} })
  ctx.storage.mount('domain', facility)
  ctx.provide('storageDomain', facility)
  const workspaceId = WorkspaceId('workspace:member-test')
  const archived: SessionId[] = []
  const workspaces = new Map([[workspaceId, { id: workspaceId, path: project, attachSession: async () => {} }]])
  ctx.provide('workspaceRegistry', {
    get: (id: WorkspaceId) => workspaces.get(id),
    list: () => [],
    archiveSession: async (sessionId: SessionId) => { archived.push(sessionId) },
  })
  const teamFiber = await ctx.plugin(AgentTeam, {
    ...(options?.decisionModelProfiles === undefined ? {} : { decisionModelProfiles: options.decisionModelProfiles }),
    ...(options?.decisionModelDefaultProfileId === undefined ? {} : { decisionModelDefaultProfileId: options.decisionModelDefaultProfileId }),
  })
  cleanups.push(async () => { await ctx.fiber.dispose(); await facility.closeAll(); await rm(root, { recursive: true, force: true }) })
  return { ctx, workspaceId, root, project, workspaces, teamFiber, archived, presets: ctx.agentPresets as TestablePresets, pressureState, jobsState }
}

describe('Agent Team Member lifecycle', () => {
  it.each(['stop-now', 'stop'] as const)('continues the same Session when a Human prompts a %s Member directly', async action => {
    const adapter = new ScriptedAdapter()
    const { ctx, workspaceId } = await realHarness(adapter)
    const added = await ctx.agentTeam.addMember({ requestId: requestId(`prompt-${action}-add`), workspaceId,
      handle: 'builder', description: '', presetId: 'team-member', channelRefs: [] })
    const memberId = added.status.member.memberId
    const sessionId = added.status.member.sessionId
    const agent = ctx.agents.get(sessionId)!
    await ctx.agentTeam.changeMemberStopState({ requestId: requestId(`prompt-${action}-stop`), workspaceId, memberId, action })
    await vi.waitFor(() => expect(ctx.agentTeam.members().find(row => row.member.memberId === memberId)?.member.stopState?.phase).toBe('stopped'))

    adapter.enqueue(textResponse('Resumed from the Human message.'))
    const message = createUserMessage({ content: [{ type: 'text', text: 'Please continue.' }], source: { kind: 'user', rpcId: 'direct-human-recovery' as never } })
    agent.followup(message)
    await vi.waitFor(() => expect(JSON.stringify(adapter.workRequests.at(-1)?.messages)).toContain('Please continue.'))
    await agent.whenIdle()

    expect(ctx.agents.get(sessionId)).toBe(agent)
    expect(ctx.agentTeam.members().find(row => row.member.memberId === memberId)).toMatchObject({
      availability: 'active', member: { sessionId, stopState: undefined },
    })
    expect(JSON.stringify(adapter.workRequests.at(-1)?.messages)).toContain('Please continue.')
  })

  it('does not wake a stopped Member for a producer notice injected directly into its Session', async () => {
    const adapter = new ScriptedAdapter()
    const { ctx, workspaceId } = await realHarness(adapter)
    const added = await ctx.agentTeam.addMember({ requestId: requestId('notice-block-add'), workspaceId,
      handle: 'builder', description: '', presetId: 'team-member', channelRefs: [] })
    const memberId = added.status.member.memberId
    const agent = ctx.agents.get(added.status.member.sessionId)!
    await ctx.agentTeam.changeMemberStopState({ requestId: requestId('notice-block-stop'), workspaceId, memberId, action: 'stop-now' })

    const notice = createUserMessage({ content: [{ type: 'text', text: 'Automatic wake.' }],
      source: { kind: AGENT_TEAM_PLUGIN_ID, form: 'notice', summary: 'Automatic wake' } })
    agent.followup(notice)
    await agent.whenIdle()

    expect(adapter.workRequests).toHaveLength(0)
    expect(agent.inbox.nextTurn.map(message => message.id)).toContain(notice.id)
    expect(ctx.agentTeam.members().find(row => row.member.memberId === memberId)?.member.stopState?.phase).toBe('stopped')
  })

  it('finalizes an idle Human menu Stop without starting a model turn', async () => {
    const adapter = new ScriptedAdapter()
    const { ctx, workspaceId } = await realHarness(adapter)
    const added = await ctx.agentTeam.addMember({ requestId: requestId('idle-stop-add'), workspaceId,
      handle: 'builder', description: '', presetId: 'team-member', channelRefs: [] })
    const memberId = added.status.member.memberId
    const agent = ctx.agents.get(added.status.member.sessionId)!
    expect(agent.status).toBe('idle')

    const stopped = await ctx.agentTeam.changeMemberStopState({ requestId: requestId('idle-menu-stop'), workspaceId, memberId, action: 'stop' })

    expect(stopped.member.stopState?.phase).toBe('stopped')
    expect(agent.status).toBe('idle')
    expect(adapter.requests).toHaveLength(0)
    expect(agent.inbox.nextTurn).toHaveLength(0)
  })

  it('forces one proactive compaction at the pre-step boundary when measured context reaches the ratio', async () => {
    const adapter = new ScriptedAdapter()
    const { ctx, workspaceId, pressureState } = await realHarness(adapter)
    const added = await ctx.agentTeam.addMember({ requestId: requestId('forced-add'), workspaceId,
      handle: 'builder', description: '', presetId: 'team-member', channelRefs: [] })
    const memberId = added.status.member.memberId
    const sessionId = added.status.member.sessionId
    const agent = ctx.agents.get(sessionId)!
    // Drive the fake meter over the default 0.95 force ratio of the mock
    // route's window (320,000 tokens): 310,000 prices at ~97%.
    pressureState.usageTokens = 310_000
    const logs: string[] = []
    vi.spyOn(console, 'warn').mockImplementation(((...parts: unknown[]) => { logs.push(parts.map(String).join(' ')) }) as never)
    // Five turns so the surface carries enough request boundaries for the
    // keep-recent range: injected context messages (memory blocks, catalogs,
    // hints) no longer consume a retained request, so the reduction needs
    // five real conversations — three kept verbatim, the rest compactable —
    // wherever the loop lands the admitted message.
    for (let turn = 0; turn < 5; turn += 1) adapter.enqueue(textResponse(`Turn ${turn + 1} continues.`))
    for (let turn = 0; turn < 5; turn += 1) {
      agent.followup(createUserMessage({ content: [{ type: 'text', text: `Keep going ${turn + 1}.` }], source: { kind: 'user' } }))
      await agent.whenIdle()
    }
    // The pre-step boundary forced one keep-recent reduction once the surface
    // carried enough boundaries: the policy logged it, and the session carries
    // the stub engine's checkpoint replacement over the older span.
    expect(logs.join('\n')).toContain(`forced compaction kept the last 3 requests for ${memberId}`)
    expect(agent.session.ownEvents().some(event => event.type === 'user/message'
      && JSON.stringify(event).includes('Stub compaction checkpoint.'))).toBe(true)
  })

  it('forces proactive compaction through the shipped token meter when measured context reaches the ratio', async () => {
    const adapter = new ScriptedAdapter()
    // A small route window so the real measurement crosses the 0.95 force
    // ratio within a few turns; the scripted usage chunks
    // (`outputTokens: text.length`) and the assembled surface both price well
    // over the threshold here.
    adapter.resolveModelWindow = () => 400
    const { ctx, workspaceId } = await realHarness(adapter, 'jsonl', undefined, { realMeter: true })
    const added = await ctx.agentTeam.addMember({ requestId: requestId('real-meter-add'), workspaceId,
      handle: 'builder', description: '', presetId: 'team-member', channelRefs: [] })
    const memberId = added.status.member.memberId
    const sessionId = added.status.member.sessionId
    const agent = ctx.agents.get(sessionId)!
    const logs: string[] = []
    vi.spyOn(console, 'warn').mockImplementation(((...parts: unknown[]) => { logs.push(parts.map(String).join(' ')) }) as never)
    // Five turns so the surface carries enough request boundaries for the
    // keep-recent range wherever the loop lands the admitted message.
    const body = 'Steady progress on the builder role: the implementation holds, the checks stay green, and the next bounded step is already scoped. '
    for (let turn = 0; turn < 5; turn += 1) adapter.enqueue(textResponse(body.repeat(2)))
    for (let turn = 0; turn < 5; turn += 1) {
      agent.followup(createUserMessage({ content: [{ type: 'text', text: `Continue the build, turn ${turn + 1}.` }], source: { kind: 'user' } }))
      await agent.whenIdle()
    }
    // The real TokenMeter feeds the same trigger: once the measured context
    // reaches the force ratio and the surface carries enough boundaries, the
    // policy forces one keep-recent reduction and logs it.
    expect(logs.join('\n')).toContain(`forced compaction kept the last 3 requests for ${memberId}`)
    expect(agent.session.ownEvents().some(event => event.type === 'user/message'
      && JSON.stringify(event).includes('Stub compaction checkpoint.'))).toBe(true)
  })

  it('forces the truncation-tier keep-recent reduction when a turn ends at the output-token cap', async () => {
    const adapter = new ScriptedAdapter()
    const { ctx, workspaceId } = await realHarness(adapter)
    const added = await ctx.agentTeam.addMember({ requestId: requestId('truncation-tier-add'), workspaceId,
      handle: 'builder', description: '', presetId: 'team-member', channelRefs: [] })
    const memberId = added.status.member.memberId
    const sessionId = added.status.member.sessionId
    const agent = ctx.agents.get(sessionId)!
    const logs: string[] = []
    vi.spyOn(console, 'warn').mockImplementation(((...parts: unknown[]) => { logs.push(parts.map(String).join(' ')) }) as never)
    // Four working turns so the surface carries enough request boundaries for
    // the keep-recent range; the last round is cut off at the output cap.
    for (let turn = 0; turn < 3; turn += 1) adapter.enqueue(textResponse(`Turn ${turn + 1} continues.`))
    adapter.enqueue(truncatedResponse('The final answer that gets cut off mid-sent'))
    // A bounded continue the response guard may open after the truncated stop,
    // and the next attempt that lands the armed keep-recent reduction at its
    // pre-step boundary.
    adapter.enqueue(textResponse('The bounded continue after the truncation.'))
    adapter.enqueue(textResponse('The next attempt starts with headroom.'))
    for (let turn = 0; turn < 4; turn += 1) {
      agent.followup(createUserMessage({ content: [{ type: 'text', text: `Keep going ${turn + 1}.` }], source: { kind: 'user' } }))
      await agent.whenIdle()
    }
    // The truncated stop armed the keep-recent reduction at the idle boundary
    // (the engine's automatic region path needs an open turn): the next turn's
    // pre-step lands it before that attempt's first model request.
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'Keep going 5.' }], source: { kind: 'user' } }))
    await agent.whenIdle()
    // The truncation tier: the program forces the keep-recent reduction
    // itself once the driver is quiescent — the Member never decides to
    // compact, and the reduction lands on the truncated turn's session.
    await vi.waitUntil(() => logs.join('\n').includes(`keep-recent compaction kept the last 3 requests for ${memberId}`))
    expect(agent.session.ownEvents().some(event => event.type === 'user/message'
      && JSON.stringify(event).includes('Stub compaction checkpoint.'))).toBe(true)
  })

  it('forces the stop-tier keep-recent reduction when a turn fails while the context is hot', async () => {
    const adapter = new ScriptedAdapter()
    const { ctx, workspaceId, pressureState } = await realHarness(adapter)
    const added = await ctx.agentTeam.addMember({ requestId: requestId('stop-tier-add'), workspaceId,
      handle: 'builder', description: '', presetId: 'team-member', channelRefs: [] })
    const memberId = added.status.member.memberId
    const sessionId = added.status.member.sessionId
    const agent = ctx.agents.get(sessionId)!
    const logs: string[] = []
    vi.spyOn(console, 'warn').mockImplementation(((...parts: unknown[]) => { logs.push(parts.map(String).join(' ')) }) as never)
    // Drive the fake meter so the measured context is hot (~94% of the mock
    // route's 320,000-token window) yet still under the force tier: the only
    // reduction observable here comes from the stop tier.
    pressureState.usageTokens = 300_000
    // Three working turns so the surface carries enough request boundaries
    // for the keep-recent range; the fourth turn gets no enqueued response, so
    // its model request fails and the turn ends on a plain error.
    for (let turn = 0; turn < 3; turn += 1) adapter.enqueue(textResponse(`Turn ${turn + 1} continues.`))
    for (let turn = 0; turn < 4; turn += 1) {
      agent.followup(createUserMessage({ content: [{ type: 'text', text: `Keep going ${turn + 1}.` }], source: { kind: 'user' } }))
      await agent.whenIdle()
    }
    // The failed stop armed the keep-recent reduction at the idle boundary:
    // the next turn's pre-step lands it before that attempt's first request.
    adapter.enqueue(textResponse('The next attempt starts with headroom.'))
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'Keep going 5.' }], source: { kind: 'user' } }))
    await agent.whenIdle()
    // The stop tier: the failed hot turn earned the program-forced keep-recent
    // reduction once the driver was quiescent — no truncation, no ratio
    // crossing, the provider failure itself is what reduced the context.
    await vi.waitUntil(() => logs.join('\n').includes(`keep-recent compaction kept the last 3 requests for ${memberId}`), { timeout: 15_000 })
    expect(agent.session.ownEvents().some(event => event.type === 'user/message'
      && JSON.stringify(event).includes('Stub compaction checkpoint.'))).toBe(true)
  })

  it('prices a route that discloses no context window against the fallback budget instead of skipping the trigger', async () => {
    // A route that names neither a context window nor an output cap: the
    // pressure budget must fall back to the conservative window, so the
    // forced-compaction trigger still decides on the measured usage instead
    // of reporting the route unmeasurable and skipping in silence.
    class NoWindowAdapter extends ScriptedAdapter {
      override resolveModel(provider: string, model: string) {
        // Discloses neither a context window nor an output cap: the pressure
        // budget must fall back to the conservative window.
        return Promise.resolve({ provider, id: model, name: model } as {
          context: { contextWindow: number }; defaultMaxTokens?: number; provider: string; id: string; name: string
        })
      }
    }
    const adapter = new NoWindowAdapter()
    const { ctx, workspaceId } = await realHarness(adapter)
    const added = await ctx.agentTeam.addMember({ requestId: requestId('fallback-window-add'), workspaceId,
      handle: 'builder', description: '', presetId: 'team-member', channelRefs: [] })
    const memberId = added.status.member.memberId
    const sessionId = added.status.member.sessionId
    const agent = ctx.agents.get(sessionId)!
    const logs: string[] = []
    vi.spyOn(console, 'warn').mockImplementation(((...parts: unknown[]) => { logs.push(parts.map(String).join(' ')) }) as never)
    for (let turn = 0; turn < 3; turn += 1) adapter.enqueue(textResponse(`Turn ${turn + 1} continues.`))
    for (let turn = 0; turn < 3; turn += 1) {
      agent.followup(createUserMessage({ content: [{ type: 'text', text: `Keep going ${turn + 1}.` }], source: { kind: 'user' } }))
      await agent.whenIdle()
    }
    // The unmeasurable-route diagnostic must stay absent: the usage figure is
    // measurable, so the unknown window prices against the fallback budget.
    expect(logs.join('\n')).not.toContain('could not be measured')
    // The Member stays live and usable on the fallback-priced budget.
    expect(ctx.agentTeam.members().find(row => row.member.memberId === memberId)?.availability).toBe('active')
  })

  it('does not cancel a newer stop episode when an old Stop Now request is replayed', async () => {
    const adapter = new GatedAdapter()
    const { ctx, workspaceId } = await realHarness(adapter)
    const added = await ctx.agentTeam.addMember({ requestId: requestId('replay-stop-add'), workspaceId,
      handle: 'builder', description: '', presetId: 'team-member', channelRefs: [] })
    const memberId = added.status.member.memberId
    const agent = ctx.agents.get(added.status.member.sessionId)!
    const oldStop = { requestId: requestId('replay-old-stop'), workspaceId, memberId, action: 'stop-now' as const }
    await ctx.agentTeam.changeMemberStopState(oldStop)
    await ctx.agentTeam.changeMemberStopState({ requestId: requestId('replay-continue'), workspaceId, memberId, action: 'continue' })

    adapter.enqueue(textResponse('Working in the newer episode.'))
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'Start newer work.' }], source: { kind: 'user' } }))
    await adapter.started.promise
    const newer = await ctx.agentTeam.changeMemberStopState({ requestId: requestId('replay-new-stop'), workspaceId, memberId, action: 'stop' })
    const cancel = vi.spyOn(agent, 'cancel')
    try {
      await ctx.agentTeam.changeMemberStopState(oldStop)

      expect(cancel).not.toHaveBeenCalled()
      expect(ctx.agentTeam.members().find(row => row.member.memberId === memberId)?.member.stopState?.requestedAt)
        .toBe(newer.member.stopState?.requestedAt)
      expect(agent.status).toBe('running')
    } finally {
      adapter.release.resolve()
    }
    await agent.whenIdle()
    await vi.waitFor(() => expect(ctx.agentTeam.members().find(row => row.member.memberId === memberId)?.member.stopState?.phase).toBe('stopped'))
  })

  it('lets a direct Human continuation win over a racing graceful-stop finalization', async () => {
    const adapter = new GatedAdapter()
    const { ctx, workspaceId } = await realHarness(adapter)
    const added = await ctx.agentTeam.addMember({ requestId: requestId('finalize-race-add'), workspaceId,
      handle: 'builder', description: '', presetId: 'team-member', channelRefs: [] })
    const memberId = added.status.member.memberId
    const agent = ctx.agents.get(added.status.member.sessionId)!
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'Begin work.' }], source: { kind: 'user' } }))
    await adapter.started.promise
    const stopping = await ctx.agentTeam.changeMemberStopState({ requestId: requestId('finalize-race-stop'), workspaceId, memberId, action: 'stop' })
    const requestedAt = stopping.member.stopState!.requestedAt

    const ledger = hostLedger(ctx)
    const changeStop = ledger.changeMemberStopState.bind(ledger)
    const finalizationStarted = Promise.withResolvers<void>()
    const releaseFinalization = Promise.withResolvers<void>()
    vi.spyOn(ledger, 'changeMemberStopState').mockImplementation(async request => {
      if (request.action === 'stop-now' && request.requestId.startsWith('member-turn-stop:')) {
        finalizationStarted.resolve()
        await releaseFinalization.promise
      }
      return changeStop(request)
    })
    const host = ctx.agentTeam as unknown as {
      finalizeGracefulStop(memberId: AgentTeamMemberId, expectedRequestedAt?: string): Promise<void>
    }
    const finalization = host.finalizeGracefulStop(memberId, requestedAt)
    await finalizationStarted.promise
    try {
      adapter.enqueue(textResponse('The Human continuation won.'))
      agent.steer(createUserMessage({ content: [{ type: 'text', text: 'Continue directly.' }], source: { kind: 'user' } }))
      adapter.release.resolve()
      await vi.waitFor(() => expect(ctx.agentTeam.members().find(row => row.member.memberId === memberId)?.member.stopState).toBeUndefined())
    } finally {
      adapter.release.resolve()
      releaseFinalization.resolve()
    }
    await finalization
    await agent.whenIdle()

    expect(ctx.agentTeam.members().find(row => row.member.memberId === memberId)?.member.stopState).toBeUndefined()
    expect(JSON.stringify(adapter.requests.at(-1)?.messages)).toContain('Continue directly.')
  })

  it('admits only the graceful-stop notice from a mixed peer and system batch and parks the removed input', async () => {
    const adapter = new GatedAdapter()
    const { ctx, workspaceId } = await realHarness(adapter)
    const added = await ctx.agentTeam.addMember({ requestId: requestId('mixed-stop-add'), workspaceId,
      handle: 'builder', description: '', presetId: 'team-member', channelRefs: [] })
    const memberId = added.status.member.memberId
    const agent = ctx.agents.get(added.status.member.sessionId)!
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'Begin work.' }], source: { kind: 'user' } }))
    await adapter.started.promise
    await ctx.agentTeam.changeMemberStopState({ requestId: requestId('mixed-stop-request'), workspaceId, memberId, action: 'stop' })

    const peer = createUserMessage({ content: [{ type: 'text', text: 'PEER-SECRET: do not expose while stopping.' }],
      source: { kind: AGENT_TEAM_PLUGIN_ID, form: 'notice', summary: 'Peer work arrived' } })
    const system = createUserMessage({ content: [{ type: 'text', text: 'SYSTEM-SECRET: do not expose while stopping.' }],
      source: { kind: 'runtime-context', form: 'snapshot', sections: [{ name: 'Peer system context', text: 'SYSTEM-SECRET: do not expose while stopping.' }] } })
    agent.steer(peer)
    agent.inject(system)
    adapter.enqueue(textResponse('Winding down.'))
    adapter.release.resolve()

    await vi.waitFor(() => expect(adapter.requests.length).toBeGreaterThanOrEqual(2))
    const windingDownRequest = JSON.stringify(adapter.requests[1]!.messages)
    expect(windingDownRequest).toContain('Graceful stop requested')
    expect(windingDownRequest).not.toContain('PEER-SECRET')
    expect(windingDownRequest).not.toContain('SYSTEM-SECRET')
    await agent.whenIdle()
    await vi.waitFor(() => expect(ctx.agentTeam.members().find(row => row.member.memberId === memberId)?.member.stopState?.phase).toBe('stopped'))
    expect(agent.inbox.nextTurn.map(message => message.id)).toEqual(expect.arrayContaining([peer.id, system.id]))
  })

  it.each(['send', 'reply'] as const)('keeps a stopped recipient stopped until a Human %s is durable and can finish continuation on retry', async method => {
    const adapter = new ScriptedAdapter()
    const { ctx, workspaceId } = await realHarness(adapter)
    const channel = await ctx.agentTeam.createChannel({ requestId: requestId(`durable-${method}-channel`), workspaceId, name: 'engineering', description: 'Engineering work' })
    const added = await ctx.agentTeam.addMember({ requestId: requestId(`durable-${method}-add`), workspaceId,
      handle: 'builder', description: '', presetId: 'team-member', channelRefs: [channel.channel.channelRef] })
    const memberId = added.status.member.memberId
    const agent = ctx.agents.get(added.status.member.sessionId)!
    let initialThread: { readonly threadRef: AgentTeamThreadRef; readonly revision: number } | undefined
    if (method === 'reply') {
      adapter.enqueue(textResponse('Initial instruction consumed.'))
      const initial = await ctx.agentTeam.sendMessage({ asTask: false, requestId: requestId('durable-reply-initial'), workspaceId,
        channelRef: channel.channel.channelRef, body: 'Initial instruction', recipients: [memberId] })
      if (initial.kind !== 'committed') throw new Error('expected the initial reply Thread to commit')
      initialThread = initial.thread
      await agent.whenIdle()
    }
    await ctx.agentTeam.changeMemberStopState({ requestId: requestId(`durable-${method}-stop`), workspaceId, memberId, action: 'stop-now' })

    const ledger = hostLedger(ctx)
    const sendRequest = { asTask: false, requestId: requestId(`durable-${method}-request`), workspaceId,
      channelRef: channel.channel.channelRef, body: 'Durable Human work', recipients: [memberId] }
    const invoke = () => {
      if (method === 'send') return ctx.agentTeam.sendMessage(sendRequest)
      if (initialThread === undefined) throw new Error('expected the initial reply Thread')
      return ctx.agentTeam.reply({ requestId: sendRequest.requestId, workspaceId, threadRef: initialThread.threadRef,
        baseRevision: initialThread.revision, body: sendRequest.body, recipients: [memberId] })
    }
    const commitSpy = vi.spyOn(ledger, method === 'send' ? 'sendMessage' : 'reply').mockRejectedValueOnce(new Error('message commit failed'))
    const beforeFailure = ledger.position()
    await expect(invoke()).rejects.toThrow('message commit failed')
    expect(ledger.position()).toBe(beforeFailure)
    expect(ledger.getMember(memberId)?.stopState?.phase).toBe('stopped')
    commitSpy.mockRestore()

    const changeStop = ledger.changeMemberStopState.bind(ledger)
    let failContinuation = true
    vi.spyOn(ledger, 'changeMemberStopState').mockImplementation(async changeRequest => {
      if (changeRequest.action === 'continue' && failContinuation) {
        failContinuation = false
        throw new Error('continuation failed after message commit')
      }
      return changeStop(changeRequest)
    })
    await expect(invoke()).rejects.toThrow('continuation failed after message commit')
    expect(ledger.position()).toBeGreaterThan(beforeFailure)
    expect(ctx.agentTeam.view({ workspaceId }).items.some(item => item.message.body === 'Durable Human work')).toBe(true)
    expect(ledger.getMember(memberId)?.stopState?.phase).toBe('stopped')

    adapter.enqueue(textResponse('Durable work consumed.'))
    const retried = await invoke()
    expect(retried.kind).toBe('committed')
    expect(ledger.getMember(memberId)?.stopState).toBeUndefined()
    await agent.whenIdle()
    expect(JSON.stringify(adapter.workRequests.at(-1)?.messages)).toContain('Durable Human work')
  })

  it('retries scheduled force cancellation after the durable stop commit', async () => {
    const adapter = new GatedAdapter(1, { abruptRelease: true })
    const { ctx, workspaceId } = await realHarness(adapter)
    const added = await ctx.agentTeam.addMember({ requestId: requestId('force-cancel-retry-add'), workspaceId,
      handle: 'builder', description: '', presetId: 'team-member', channelRefs: [] })
    const memberId = added.status.member.memberId
    const agent = ctx.agents.get(added.status.member.sessionId)!
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'Begin work.' }], source: { kind: 'user' } }))
    await adapter.started.promise
    const stopping = await ctx.agentTeam.changeMemberStopState({ requestId: requestId('force-cancel-retry-stop'), workspaceId, memberId, action: 'stop' })
    const requestedAt = stopping.member.stopState!.requestedAt
    const boundary: StopScheduleBoundary = {
      atMs: Date.parse(requestedAt) + 30 * 60_000,
      absoluteMinute: Math.floor((Date.parse(requestedAt) + 30 * 60_000) / 60_000),
      kind: 'stop',
      window: { start: '00:00', end: '01:00' },
    }
    const host = ctx.agentTeam as unknown as {
      forceScheduledStop(member: AgentTeamAgentMember, boundary: StopScheduleBoundary): Promise<boolean>
    }
    const hostEffects = ctx.agentTeam as unknown as {
      recovery: { stopTracking(memberId: string): void }
      emitCommitted(receipt: unknown, replay?: boolean): void
    }
    const stopTracking = vi.spyOn(hostEffects.recovery, 'stopTracking')
    const emitCommitted = vi.spyOn(hostEffects, 'emitCommitted')
    const cancel = vi.spyOn(agent, 'cancel').mockImplementationOnce(() => { throw new Error('cancel failed') })
    try {
      await expect(host.forceScheduledStop(added.status.member, boundary)).rejects.toThrow('cancel failed')
      expect(ctx.agentTeam.members().find(status => status.member.memberId === memberId)?.member.stopState?.phase).toBe('stopped')
      expect(agent.status).toBe('running')
      expect(stopTracking).toHaveBeenCalledWith(memberId)
      expect(emitCommitted).toHaveBeenCalled()

      expect(await host.forceScheduledStop(added.status.member, boundary)).toBe(true)
      expect(cancel).toHaveBeenCalledTimes(2)
      adapter.release.resolve()
      await vi.waitFor(() => expect(agent.status).toBe('idle'))
    } finally {
      adapter.release.resolve()
      cancel.mockRestore()
      stopTracking.mockRestore()
      emitCommitted.mockRestore()
    }
    await waitForIdle(ctx, agent)
  })

  it('finalizes an internal graceful stop when no live Session remains and releases its Claims', async () => {
    const { ctx, workspaceId } = await realHarness()
    const channel = await ctx.agentTeam.createChannel({ requestId: requestId('sessionless-stop-channel'), workspaceId, name: 'internal', description: 'Internal work' })
    const added = await ctx.agentTeam.addMember({ requestId: requestId('sessionless-stop-add'), workspaceId,
      handle: 'builder', description: 'Internal worker', presetId: 'team-member', channelRefs: [channel.channel.channelRef] })
    const memberId = added.status.member.memberId
    const ledger = hostLedger(ctx)
    const actor = { kind: 'member' as const, memberId, handle: 'builder' }
    const started = await ledger.sendMessage({ requestId: requestId('sessionless-stop-task'), workspaceId,
      channelRef: channel.channel.channelRef, body: 'Internal work to hand over', asTask: true,
      recipients: [memberId], actor: agentTeamHumanActor() })
    if (started.value.kind !== 'committed') throw new Error('expected internal Task to commit')
    await ledger.readThread({ requestId: requestId('sessionless-stop-read'), workspaceId,
      threadRef: started.value.thread.threadRef, actor })
    await ledger.changeClaim({ requestId: requestId('sessionless-stop-claim'), workspaceId,
      taskRef: started.value.task!.taskRef, baseRevision: started.value.thread.revision,
      action: 'claim', direction: 'implements', actor })

    const handles = (ctx.agentTeam as unknown as { handles: Map<AgentTeamMemberId, unknown> }).handles
    handles.delete(memberId)

    const stopped = await ctx.agentTeam.changeMemberStopState({ requestId: requestId('sessionless-stop-request'),
      workspaceId, memberId, action: 'stop' })
    expect(stopped.member.stopState?.phase).toBe('stopped')
    expect(stopped.member.sessionId).toBe(added.status.member.sessionId)
    expect(stopped.releasedClaims).toHaveLength(1)
    expect(ledger.activeClaimsForMember(memberId)).toHaveLength(0)
  })

  it('finalizes a scheduled graceful stop when an internal Member has no live Session', async () => {
    const { ctx, workspaceId } = await realHarness()
    const added = await ctx.agentTeam.addMember({ requestId: requestId('sessionless-schedule-add'), workspaceId,
      handle: 'builder', description: '', presetId: 'team-member', channelRefs: [] })
    const memberId = added.status.member.memberId
    const handles = (ctx.agentTeam as unknown as { handles: Map<AgentTeamMemberId, unknown> }).handles
    handles.delete(memberId)
    const host = ctx.agentTeam as unknown as {
      startScheduledStop(member: typeof added.status.member, boundary: StopScheduleBoundary): Promise<void>
    }
    const atMs = Date.now()
    await host.startScheduledStop(added.status.member, {
      atMs, absoluteMinute: Math.floor(atMs / 60_000), kind: 'stop', window: { start: '00:00', end: '01:00' },
    })

    const stopped = ctx.agentTeam.members().find(row => row.member.memberId === memberId)!.member
    expect(stopped.stopState).toMatchObject({ phase: 'stopped', requestedBy: 'schedule' })
    expect(stopped.sessionId).toBe(added.status.member.sessionId)
  })

  it('completes an external graceful stop atomically and releases its Claims', async () => {
    const { ctx, workspaceId } = await realHarness()
    const channel = await ctx.agentTeam.createChannel({ requestId: requestId('external-stop-channel'), workspaceId, name: 'external', description: 'External work' })
    const added = await ctx.agentTeam.addExternalMember({ requestId: requestId('external-stop-add'), workspaceId,
      handle: 'remote', description: 'External worker', channelRefs: [channel.channel.channelRef] })
    const memberId = added.status.member.memberId
    const ledger = hostLedger(ctx)
    const actor = { kind: 'member' as const, memberId, handle: 'remote' }
    const started = await ledger.sendMessage({ requestId: requestId('external-stop-task'), workspaceId,
      channelRef: channel.channel.channelRef, body: 'External work to hand over', asTask: true,
      recipients: [memberId], actor: agentTeamHumanActor() })
    if (started.value.kind !== 'committed') throw new Error('expected external Task to commit')
    await ledger.readThread({ requestId: requestId('external-stop-read'), workspaceId,
      threadRef: started.value.thread.threadRef, actor })
    await ledger.changeClaim({ requestId: requestId('external-stop-claim'), workspaceId,
      taskRef: started.value.task!.taskRef, baseRevision: started.value.thread.revision,
      action: 'claim', direction: 'implements', actor })

    const stopping = await ctx.agentTeam.changeMemberStopState({ requestId: requestId('external-stop-request'),
      workspaceId, memberId, action: 'stop' })
    expect(stopping.member.stopState?.phase).toBe('stopping')
    expect(ledger.activeClaimsForMember(memberId)).toHaveLength(1)
    const presence = ctx.agentTeam.presenceForMember(memberId, workspaceId)
    expect(presence.stopState).toEqual(stopping.member.stopState)
    expect(presence.stopNotice).toContain('Graceful stop requested')

    const expectedRequestedAt = presence.stopState!.requestedAt
    const stopped = await ctx.agentTeam.completeExternalMemberStop(memberId, { workspaceId, expectedRequestedAt })
    expect(stopped.member.stopState?.phase).toBe('stopped')
    expect(stopped.member.sessionId).toBe(added.status.member.sessionId)
    expect(stopped.releasedClaims).toHaveLength(1)
    expect(ledger.activeClaimsForMember(memberId)).toHaveLength(0)
    const repeated = await ctx.agentTeam.completeExternalMemberStop(memberId, { workspaceId, expectedRequestedAt })
    expect(repeated.receipt.operationId).toBe(stopped.receipt.operationId)
    expect(ctx.agentTeam.presenceForMember(memberId, workspaceId).stopState?.phase).toBe('stopped')
  })

  it('does not let a stale external completion overwrite a newer stop episode', async () => {
    const { ctx, workspaceId } = await realHarness()
    const added = await ctx.agentTeam.addExternalMember({ requestId: requestId('external-stale-add'),
      workspaceId, handle: 'remote-stale', description: '', channelRefs: [] })
    const memberId = added.status.member.memberId
    const first = await ctx.agentTeam.changeMemberStopState({ requestId: requestId('external-stale-stop'),
      workspaceId, memberId, action: 'stop' })
    await ctx.agentTeam.changeMemberStopState({ requestId: requestId('external-stale-continue'),
      workspaceId, memberId, action: 'continue' })
    const newer = await ctx.agentTeam.changeMemberStopState({ requestId: requestId('external-stale-new-stop'),
      workspaceId, memberId, action: 'stop-now' })

    await expect(ctx.agentTeam.completeExternalMemberStop(memberId, {
      workspaceId, expectedRequestedAt: first.member.stopState!.requestedAt,
    })).rejects.toThrow('different stop episode')
    expect(ctx.agentTeam.presenceForMember(memberId, workspaceId).stopState)
      .toEqual(newer.member.stopState)
  })

  it('does not let a Human delivery continuation overwrite a newer concurrent stop', async () => {
    const adapter = new ScriptedAdapter()
    const { ctx, workspaceId } = await realHarness(adapter)
    const channel = await ctx.agentTeam.createChannel({ requestId: requestId('concurrent-delivery-channel'), workspaceId, name: 'engineering', description: 'Engineering work' })
    const added = await ctx.agentTeam.addMember({ requestId: requestId('concurrent-delivery-add'), workspaceId,
      handle: 'builder', description: '', presetId: 'team-member', channelRefs: [channel.channel.channelRef] })
    const memberId = added.status.member.memberId
    await ctx.agentTeam.changeMemberStopState({ requestId: requestId('concurrent-delivery-stop'), workspaceId, memberId, action: 'stop-now' })
    const ledger = hostLedger(ctx)
    const changeStop = ledger.changeMemberStopState.bind(ledger)
    let newer: Awaited<ReturnType<typeof changeStop>> | undefined
    const continuation = vi.spyOn(ledger, 'changeMemberStopState').mockImplementationOnce(async changeRequest => {
      if (changeRequest.action !== 'continue') return changeStop(changeRequest)
      await changeStop({
        requestId: requestId('concurrent-delivery-intermediate-continue'), workspaceId, memberId,
        action: 'continue', actor: agentTeamHumanActor(),
      })
      newer = await changeStop({
        requestId: requestId('concurrent-delivery-newer-stop'), workspaceId, memberId,
        action: 'stop-now', actor: agentTeamHumanActor(),
      })
      return changeStop(changeRequest)
    })
    const delivered = await ctx.agentTeam.sendMessage({
      asTask: false, requestId: requestId('concurrent-delivery-message'), workspaceId,
      channelRef: channel.channel.channelRef, body: 'Recover the stopped Member.', recipients: [memberId],
    })
    continuation.mockRestore()

    expect(delivered.kind).toBe('committed')
    expect(ctx.agentTeam.members().find(status => status.member.memberId === memberId)?.member.stopState)
      .toEqual(newer?.value.member.stopState)
  })

  it('does not let a stale Human Message retry clear a newer stop episode', async () => {
    const adapter = new ScriptedAdapter()
    const { ctx, workspaceId } = await realHarness(adapter)
    const channel = await ctx.agentTeam.createChannel({ requestId: requestId('stale-delivery-channel'), workspaceId, name: 'engineering', description: 'Engineering work' })
    const added = await ctx.agentTeam.addMember({ requestId: requestId('stale-delivery-add'), workspaceId,
      handle: 'builder', description: '', presetId: 'team-member', channelRefs: [channel.channel.channelRef] })
    const memberId = added.status.member.memberId
    await ctx.agentTeam.changeMemberStopState({ requestId: requestId('stale-delivery-stop'), workspaceId, memberId, action: 'stop-now' })
    const request = { asTask: false, requestId: requestId('stale-delivery-message'), workspaceId,
      channelRef: channel.channel.channelRef, body: 'Recover the stopped Member.', recipients: [memberId] }
    const ledger = hostLedger(ctx)
    const changeStop = ledger.changeMemberStopState.bind(ledger)
    const continuation = vi.spyOn(ledger, 'changeMemberStopState').mockImplementationOnce(async changeRequest => {
      if (changeRequest.action === 'continue') throw new Error('continuation failed')
      return changeStop(changeRequest)
    })
    await expect(ctx.agentTeam.sendMessage(request)).rejects.toThrow('continuation failed')
    continuation.mockRestore()

    await ctx.agentTeam.changeMemberStopState({ requestId: requestId('stale-delivery-continue'), workspaceId, memberId, action: 'continue' })
    const newer = await ctx.agentTeam.changeMemberStopState({ requestId: requestId('stale-delivery-new-stop'), workspaceId, memberId, action: 'stop-now' })
    const retried = await ctx.agentTeam.sendMessage(request)

    expect(retried.kind).toBe('committed')
    expect(ctx.agentTeam.members().find(status => status.member.memberId === memberId)?.member.stopState?.requestedAt)
      .toBe(newer.member.stopState?.requestedAt)
  })

  it('does not let a stale Human Message retry clear a newer stop episode from the same millisecond', async () => {
    const clock = vi.spyOn(Date.prototype, 'toISOString').mockReturnValue('2026-11-26T02:00:00.000Z')
    try {
      const adapter = new ScriptedAdapter()
      const { ctx, workspaceId } = await realHarness(adapter)
      const channel = await ctx.agentTeam.createChannel({ requestId: requestId('same-ms-channel'), workspaceId, name: 'engineering', description: 'Engineering work' })
      const added = await ctx.agentTeam.addMember({ requestId: requestId('same-ms-add'), workspaceId,
        handle: 'builder', description: '', presetId: 'team-member', channelRefs: [channel.channel.channelRef] })
      const memberId = added.status.member.memberId
      await ctx.agentTeam.changeMemberStopState({ requestId: requestId('same-ms-stop'), workspaceId, memberId, action: 'stop-now' })
      const request = { asTask: false, requestId: requestId('same-ms-message'), workspaceId,
        channelRef: channel.channel.channelRef, body: 'Recover the stopped Member.', recipients: [memberId] }
      const ledger = hostLedger(ctx)
      const changeStop = ledger.changeMemberStopState.bind(ledger)
      const continuation = vi.spyOn(ledger, 'changeMemberStopState').mockImplementationOnce(async changeRequest => {
        if (changeRequest.action === 'continue') throw new Error('continuation failed')
        return changeStop(changeRequest)
      })
      await expect(ctx.agentTeam.sendMessage(request)).rejects.toThrow('continuation failed')
      continuation.mockRestore()

      await ctx.agentTeam.changeMemberStopState({ requestId: requestId('same-ms-continue'), workspaceId, memberId, action: 'continue' })
      const newer = await ctx.agentTeam.changeMemberStopState({ requestId: requestId('same-ms-new-stop'), workspaceId, memberId, action: 'stop-now' })
      await ctx.agentTeam.sendMessage(request)

      expect(ctx.agentTeam.members().find(status => status.member.memberId === memberId)?.member.stopState)
        .toEqual(newer.member.stopState)
    } finally {
      clock.mockRestore()
    }
  })

  it('retries a Human delivery committed while its graceful stop episode was stopping', async () => {
    const adapter = new GatedAdapter(1)
    const { ctx, workspaceId } = await realHarness(adapter)
    const channel = await ctx.agentTeam.createChannel({ requestId: requestId('finalized-delivery-channel'), workspaceId, name: 'engineering', description: 'Engineering work' })
    const added = await ctx.agentTeam.addMember({ requestId: requestId('finalized-delivery-add'), workspaceId,
      handle: 'builder', description: '', presetId: 'team-member', channelRefs: [channel.channel.channelRef] })
    const memberId = added.status.member.memberId
    const agent = ctx.agents.get(added.status.member.sessionId)!
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'Begin work.' }], source: { kind: 'user' } }))
    await adapter.started.promise
    await ctx.agentTeam.changeMemberStopState({ requestId: requestId('finalized-delivery-stop'), workspaceId, memberId, action: 'stop' })
    const request = { asTask: false, requestId: requestId('finalized-delivery-message'), workspaceId,
      channelRef: channel.channel.channelRef, body: 'Recover after this episode finishes.', recipients: [memberId] }
    const ledger = hostLedger(ctx)
    const changeStop = ledger.changeMemberStopState.bind(ledger)
    const continuation = vi.spyOn(ledger, 'changeMemberStopState').mockImplementationOnce(async changeRequest => {
      if (changeRequest.action === 'continue') throw new Error('continuation failed')
      return changeStop(changeRequest)
    })
    try {
      await expect(ctx.agentTeam.sendMessage(request)).rejects.toThrow('continuation failed')
    } finally {
      continuation.mockRestore()
      adapter.release.resolve()
    }
    await vi.waitFor(() => expect(ledger.getMember(memberId)?.stopState?.phase).toBe('stopped'))

    const retried = await ctx.agentTeam.sendMessage(request)

    expect(retried.kind).toBe('committed')
    expect(ledger.getMember(memberId)?.stopState).toBeUndefined()
    await waitForIdle(ctx, agent)
    expect(JSON.stringify(adapter.workRequests.at(-1)?.messages)).toContain('Recover after this episode finishes.')
  })

  it('forces a Human-owned graceful stop at the scheduled deadline without taking ownership', async () => {
    const adapter = new GatedAdapter(1, { abruptRelease: true })
    const { ctx, workspaceId } = await realHarness(adapter)
    const added = await ctx.agentTeam.addMember({ requestId: requestId('human-schedule-add'), workspaceId,
      handle: 'builder', description: '', presetId: 'team-member', channelRefs: [] })
    const memberId = added.status.member.memberId
    const agent = ctx.agents.get(added.status.member.sessionId)!
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'Begin work.' }], source: { kind: 'user' } }))
    await adapter.started.promise
    const stopping = await ctx.agentTeam.changeMemberStopState({ requestId: requestId('human-schedule-stop'), workspaceId, memberId, action: 'stop' })
    const requestedAt = stopping.member.stopState!.requestedAt
    const boundary: StopScheduleBoundary = {
      atMs: Date.parse(requestedAt) + 30 * 60_000,
      absoluteMinute: Math.floor((Date.parse(requestedAt) + 30 * 60_000) / 60_000),
      kind: 'stop',
      window: { start: '00:00', end: '01:00' },
    }
    const host = ctx.agentTeam as unknown as {
      forceScheduledStop(member: AgentTeamAgentMember, boundary: StopScheduleBoundary): Promise<boolean>
    }
    try {
      expect(await host.forceScheduledStop(added.status.member, boundary)).toBe(true)
      expect(ctx.agentTeam.members().find(status => status.member.memberId === memberId)?.member.stopState)
        .toMatchObject({ mode: 'graceful', phase: 'stopped', requestedBy: 'human', requestedAt })
      adapter.release.resolve()
      await waitForIdle(ctx, agent)
      expect(ctx.agents.get(added.status.member.sessionId)).toBe(agent)
    } finally {
      adapter.release.resolve()
    }
  })

  it.each(['stop', 'stop-now'] as const)('resumes a %s Member from a Human message in a joined Workspace', async action => {
    const adapter = new ScriptedAdapter()
    const { ctx, workspaceId, project, root, workspaces } = await realHarness(adapter)
    const otherId = WorkspaceId('workspace:joined')
    workspaces.set(otherId, { id: otherId, path: join(root, 'other-project'), attachSession: async () => {} })
    const added = await ctx.agentTeam.addMember({ requestId: requestId(`joined-${action}-add`), workspaceId,
      handle: 'builder', description: '', presetId: 'team-member', channelRefs: [] })
    const memberId = added.status.member.memberId
    const sessionId = added.status.member.sessionId
    const agent = ctx.agents.get(sessionId)!
    await ctx.agentTeam.joinWorkspace({ requestId: requestId(`joined-${action}-join`), workspaceId: otherId, memberId })
    await vi.waitFor(() => expect(adapter.workRequests.length).toBeGreaterThan(0))
    await agent.whenIdle()
    const channel = await ctx.agentTeam.createChannel({ requestId: requestId(`joined-${action}-channel`), workspaceId: otherId, name: 'engineering', description: 'Engineering work' })
    await ctx.agentTeam.joinChannel({ requestId: requestId(`joined-${action}-channel-join`), workspaceId: otherId, channelRef: channel.channel.channelRef, memberId })
    await ctx.agentTeam.changeMemberStopState({ requestId: requestId(`joined-${action}-stop`), workspaceId, memberId, action })

    adapter.enqueue(textResponse('Resumed from the joined Workspace.'))
    const sent = await ctx.agentTeam.sendMessage({ asTask: false, keepContext: true, requestId: requestId(`joined-${action}-message`), workspaceId: otherId,
      channelRef: channel.channel.channelRef, body: 'Continue from the joined Workspace.', recipients: [memberId] })
    expect(sent.kind).toBe('committed')
    await agent.whenIdle()

    expect(ctx.agentTeam.members().find(status => status.member.memberId === memberId)).toMatchObject({
      availability: 'active', member: { sessionId, workspaceId, stopState: undefined },
    })
    expect(ctx.agents.get(sessionId)).toBe(agent)
    expect(agent.session.header.cwd).toBe(project)
    expect(JSON.stringify(adapter.workRequests.at(-1)?.messages)).toContain('Continue from the joined Workspace.')
  })

  it('reports released joined-Workspace work without a default-Workspace Channel', async () => {
    const adapter = new ScriptedAdapter()
    const { ctx, workspaceId, root, workspaces } = await realHarness(adapter)
    const otherId = WorkspaceId('workspace:joined')
    workspaces.set(otherId, { id: otherId, path: join(root, 'other-project'), attachSession: async () => {} })
    const added = await ctx.agentTeam.addMember({ requestId: requestId('joined-escalation-add'), workspaceId,
      handle: 'builder', description: '', presetId: 'team-member', channelRefs: [] })
    const memberId = added.status.member.memberId
    const agent = ctx.agents.get(added.status.member.sessionId)!
    await ctx.agentTeam.joinWorkspace({ requestId: requestId('joined-escalation-join'), workspaceId: otherId, memberId })
    const channel = await ctx.agentTeam.createChannel({ requestId: requestId('joined-escalation-channel'), workspaceId: otherId, name: 'engineering', description: 'Engineering work' })
    await ctx.agentTeam.joinChannel({ requestId: requestId('joined-escalation-channel-join'), workspaceId: otherId, channelRef: channel.channel.channelRef, memberId })
    const manager = await ctx.agentTeam.addMember({ requestId: requestId('joined-escalation-manager'), workspaceId: otherId,
      handle: 'manager', description: 'Reassigns work', presetId: 'team-member', channelRefs: [channel.channel.channelRef] })
    await ctx.agentTeam.updateMember({ requestId: requestId('joined-escalation-leader'), memberId: manager.status.member.memberId,
      handle: manager.status.member.handle, description: manager.status.member.description, leader: true })
    adapter.enqueue(textResponse('Initial joined work consumed.'))
    const started = await ctx.agentTeam.sendMessage({ asTask: true, keepContext: true, requestId: requestId('joined-escalation-task'), workspaceId: otherId,
      channelRef: channel.channel.channelRef, body: 'Ship the joined Workspace feature.', recipients: [memberId] })
    if (started.kind !== 'committed') throw new Error('expected committed joined Workspace Task')
    await agent.whenIdle()
    await ctx.agentTeam.readThreadForAgent(agent, { requestId: requestId('joined-escalation-read'), workspaceId: otherId, taskRef: started.task!.taskRef })
    const claimed = await ctx.agentTeam.changeClaimForAgent(agent, { requestId: requestId('joined-escalation-claim'), workspaceId: otherId,
      taskRef: started.task!.taskRef, action: 'claim', direction: 'implements the joined Workspace feature', baseRevision: started.thread.revision })
    if (claimed.kind !== 'committed') throw new Error('expected committed joined Workspace Claim')
    const stopped = await ctx.agentTeam.changeMemberStopState({ requestId: requestId('joined-escalation-stop'), workspaceId, memberId, action: 'stop-now' })
    const host = ctx.agentTeam as unknown as {
      escalateScheduledStop(member: AgentTeamAgentMember, receipt: typeof stopped.receipt): Promise<void>
    }
    await host.escalateScheduledStop(added.status.member, stopped.receipt)
    await host.escalateScheduledStop(added.status.member, stopped.receipt)

    const reports = ctx.agentTeam.view({ workspaceId: otherId }).items
      .map(item => item.message.body).filter(body => body.includes('Stop deadline reached'))
    expect(reports).toHaveLength(1)
    expect(reports[0]).toContain('Member builder did not finish')
    expect(reports[0]).toContain(started.task!.taskRef)
    expect(reports[0]).toContain('@manager')
    expect(reports[0]).toContain('@human')
    expect(reports[0]).toContain('Unfinished Tasks needing reassignment')
  })

  it('scopes scheduled escalation task details to their Workspace', async () => {
    const adapter = new ScriptedAdapter()
    const { ctx, workspaceId, root, workspaces } = await realHarness(adapter)
    const otherId = WorkspaceId('workspace:escalation-scope')
    workspaces.set(otherId, { id: otherId, path: join(root, 'other-project'), attachSession: async () => {} })
    const added = await ctx.agentTeam.addMember({ requestId: requestId('escalation-scope-add'), workspaceId,
      handle: 'builder', description: '', presetId: 'team-member', channelRefs: [] })
    const memberId = added.status.member.memberId
    await ctx.agentTeam.joinWorkspace({ requestId: requestId('escalation-scope-join'), workspaceId: otherId, memberId })
    const alphaChannel = await ctx.agentTeam.createChannel({ requestId: requestId('escalation-scope-alpha-channel'), workspaceId, name: 'alpha', description: '' })
    const betaChannel = await ctx.agentTeam.createChannel({ requestId: requestId('escalation-scope-beta-channel'), workspaceId: otherId, name: 'beta', description: '' })
    await ctx.agentTeam.joinChannel({ requestId: requestId('escalation-scope-alpha-join'), workspaceId, channelRef: alphaChannel.channel.channelRef, memberId })
    await ctx.agentTeam.joinChannel({ requestId: requestId('escalation-scope-beta-join'), workspaceId: otherId, channelRef: betaChannel.channel.channelRef, memberId })
    const manager = await ctx.agentTeam.addMember({ requestId: requestId('escalation-scope-manager'), workspaceId: otherId,
      handle: 'manager', description: 'Reassigns work', presetId: 'team-member', channelRefs: [betaChannel.channel.channelRef] })
    await ctx.agentTeam.updateMember({ requestId: requestId('escalation-scope-leader'), memberId: manager.status.member.memberId,
      handle: manager.status.member.handle, description: manager.status.member.description, leader: true })
    const ledger = hostLedger(ctx)
    const actor = { kind: 'member' as const, memberId, handle: 'builder' }
    const alphaTask = await ledger.sendMessage({ asTask: true, requestId: requestId('escalation-scope-alpha-task'), workspaceId,
      channelRef: alphaChannel.channel.channelRef, body: 'Alpha-only work', recipients: [memberId], actor: agentTeamHumanActor() })
    const betaTask = await ledger.sendMessage({ asTask: true, requestId: requestId('escalation-scope-beta-task'), workspaceId: otherId,
      channelRef: betaChannel.channel.channelRef, body: 'Beta-only work', recipients: [memberId], actor: agentTeamHumanActor() })
    if (alphaTask.value.kind !== 'committed' || betaTask.value.kind !== 'committed') throw new Error('expected both Tasks to commit')
    for (const [taskWorkspace, task] of [[workspaceId, alphaTask.value], [otherId, betaTask.value]] as const) {
      await ledger.readThread({ requestId: requestId(`escalation-scope-read-${taskWorkspace}`), workspaceId: taskWorkspace,
        threadRef: task.thread.threadRef, actor })
      const claimed = await ledger.changeClaim({ requestId: requestId(`escalation-scope-claim-${taskWorkspace}`), workspaceId: taskWorkspace,
        taskRef: task.task!.taskRef, baseRevision: task.thread.revision, action: 'claim', direction: 'implements', actor })
      if (claimed.value.kind !== 'committed') throw new Error('expected Claim to commit')
    }
    const stopped = await ctx.agentTeam.changeMemberStopState({ requestId: requestId('escalation-scope-stop'), workspaceId, memberId, action: 'stop-now' })
    const host = ctx.agentTeam as unknown as {
      escalateScheduledStop(member: AgentTeamAgentMember, receipt: typeof stopped.receipt): Promise<void>
    }
    await host.escalateScheduledStop(added.status.member, stopped.receipt)

    const alphaReports = ctx.agentTeam.view({ workspaceId }).items.map(item => item.message.body).filter(body => body.includes('Stop deadline reached'))
    const betaReports = ctx.agentTeam.view({ workspaceId: otherId }).items.map(item => item.message.body).filter(body => body.includes('Stop deadline reached'))
    expect(alphaReports).toHaveLength(1)
    expect(betaReports).toHaveLength(1)
    expect(alphaReports[0]).toContain(alphaTask.value.task!.taskRef)
    expect(alphaReports[0]).not.toContain(betaTask.value.task!.taskRef)
    expect(betaReports[0]).toContain(betaTask.value.task!.taskRef)
    expect(betaReports[0]).not.toContain(alphaTask.value.task!.taskRef)
  })

  it('continues other Workspace escalations when a Leader has no reporting Channel', async () => {
    const adapter = new ScriptedAdapter()
    const { ctx, workspaceId, root, workspaces } = await realHarness(adapter)
    const blockedId = WorkspaceId('workspace:escalation-blocked')
    const readyId = WorkspaceId('workspace:escalation-ready')
    workspaces.set(blockedId, { id: blockedId, path: join(root, 'blocked-project'), attachSession: async () => {} })
    workspaces.set(readyId, { id: readyId, path: join(root, 'ready-project'), attachSession: async () => {} })
    const added = await ctx.agentTeam.addMember({ requestId: requestId('escalation-channel-add'), workspaceId,
      handle: 'builder', description: '', presetId: 'team-member', channelRefs: [] })
    const memberId = added.status.member.memberId
    for (const target of [blockedId, readyId]) {
      await ctx.agentTeam.joinWorkspace({ requestId: requestId(`escalation-channel-join-${target}`), workspaceId: target, memberId })
    }
    const blockedChannel = await ctx.agentTeam.createChannel({ requestId: requestId('escalation-blocked-channel'), workspaceId: blockedId, name: 'blocked', description: '' })
    const readyChannel = await ctx.agentTeam.createChannel({ requestId: requestId('escalation-ready-channel'), workspaceId: readyId, name: 'ready', description: '' })
    await ctx.agentTeam.joinChannel({ requestId: requestId('escalation-blocked-builder'), workspaceId: blockedId, channelRef: blockedChannel.channel.channelRef, memberId })
    await ctx.agentTeam.joinChannel({ requestId: requestId('escalation-ready-builder'), workspaceId: readyId, channelRef: readyChannel.channel.channelRef, memberId })
    const blockedManager = await ctx.agentTeam.addMember({ requestId: requestId('escalation-blocked-manager'), workspaceId: blockedId,
      handle: 'blocked-manager', description: '', presetId: 'team-member', channelRefs: [] })
    const readyManager = await ctx.agentTeam.addMember({ requestId: requestId('escalation-ready-manager'), workspaceId: readyId,
      handle: 'ready-manager', description: '', presetId: 'team-member', channelRefs: [readyChannel.channel.channelRef] })
    for (const manager of [blockedManager, readyManager]) {
      await ctx.agentTeam.updateMember({ requestId: requestId(`escalation-channel-leader-${manager.status.member.handle}`), memberId: manager.status.member.memberId,
        handle: manager.status.member.handle, description: manager.status.member.description, leader: true })
    }
    const ledger = hostLedger(ctx)
    const actor = { kind: 'member' as const, memberId, handle: 'builder' }
    for (const [target, channel] of [[blockedId, blockedChannel], [readyId, readyChannel]] as const) {
      const sent = await ledger.sendMessage({ asTask: true, requestId: requestId(`escalation-channel-task-${target}`), workspaceId: target,
        channelRef: channel.channel.channelRef, body: `Work in ${target}`, recipients: [memberId], actor: agentTeamHumanActor() })
      if (sent.value.kind !== 'committed') throw new Error('expected Task to commit')
      await ledger.readThread({ requestId: requestId(`escalation-channel-read-${target}`), workspaceId: target,
        threadRef: sent.value.thread.threadRef, actor })
      const claimed = await ledger.changeClaim({ requestId: requestId(`escalation-channel-claim-${target}`), workspaceId: target,
        taskRef: sent.value.task!.taskRef, baseRevision: sent.value.thread.revision, action: 'claim', direction: 'implements', actor })
      if (claimed.value.kind !== 'committed') throw new Error('expected Claim to commit')
    }
    const stopped = await ctx.agentTeam.changeMemberStopState({ requestId: requestId('escalation-channel-stop'), workspaceId, memberId, action: 'stop-now' })
    const host = ctx.agentTeam as unknown as {
      escalateScheduledStop(member: AgentTeamAgentMember, receipt: typeof stopped.receipt): Promise<void>
    }
    const reports = (target: WorkspaceId) => ctx.agentTeam.view({ workspaceId: target }).items
      .map(item => item.message.body).filter(body => body.includes('Stop deadline reached'))

    await expect(host.escalateScheduledStop(added.status.member, stopped.receipt)).rejects.toThrow(/no Channel/)
    expect(reports(readyId)).toHaveLength(1)
    expect(reports(blockedId)).toHaveLength(0)

    await ctx.agentTeam.joinChannel({ requestId: requestId('escalation-blocked-manager-join'), workspaceId: blockedId,
      channelRef: blockedChannel.channel.channelRef, memberId: blockedManager.status.member.memberId })
    await host.escalateScheduledStop(added.status.member, stopped.receipt)
    expect(reports(readyId)).toHaveLength(1)
    expect(reports(blockedId)).toHaveLength(1)
    expect(reports(blockedId)[0]).toContain('@blocked-manager')
  })

  it('enforces a stop schedule end to end: graceful stop at T-30, force with escalation at the window start, continue after the window', async () => {
    // Call 1 is the builder's Task turn; it parks at the gate so the Member is
    // still mid-turn when its window starts — the case the schedule must stop.
    const adapter = new GatedAdapter(1, { abruptRelease: true })
    const { ctx, workspaceId } = await realHarness(adapter)
    const channel = await ctx.agentTeam.createChannel({ requestId: requestId('schedule-enforce-channel'), workspaceId, name: 'engineering', description: 'Engineering work' })
    const builder = await ctx.agentTeam.addMember({ requestId: requestId('schedule-enforce-builder'), workspaceId, handle: 'builder', description: 'Builds changes', presetId: 'team-member', channelRefs: [channel.channel.channelRef] })
    const writer = await ctx.agentTeam.addMember({ requestId: requestId('schedule-enforce-writer'), workspaceId, handle: 'writer', description: 'Writes docs', presetId: 'team-member', channelRefs: [channel.channel.channelRef] })
    const builderAgent = ctx.agents.get(builder.status.member.sessionId)!
    const writerAgent = ctx.agents.get(writer.status.member.sessionId)!
    const builderId = builder.status.member.memberId
    const writerId = writer.status.member.memberId
    // The window opens on the next whole minute at least half an hour ahead, so
    // every pass below runs on a clock the test chooses while the durable
    // request times stay behind the window start on the real clock.
    const startMs = Math.ceil(Date.now() / 60_000) * 60_000 + 30 * 60_000
    const teamClock = (atMs: number): string => new Date(atMs + 8 * 3600_000).toISOString().slice(11, 16)
    const stopSchedule = { enabled: true, windows: [{ start: teamClock(startMs), end: teamClock(startMs + 60 * 60_000) }] }
    for (const added of [builder, writer]) {
      await ctx.agentTeam.updateMember({ requestId: requestId(`schedule-enforce-schedule-${added.status.member.handle}`), memberId: added.status.member.memberId,
        handle: added.status.member.handle, description: added.status.member.description, stopSchedule })
    }
    const runPass = (now: number): Promise<void> =>
      (ctx.agentTeam as unknown as { stopScheduleMonitor: { runPass(now?: number): Promise<void> } }).stopScheduleMonitor.runPass(now)
    const stopStateOf = (memberId: AgentTeamMemberId) => ctx.agentTeam.members().find(status => status.member.memberId === memberId)?.member.stopState
    const bodiesContaining = (text: string): readonly string[] => ctx.agentTeam.view({ workspaceId }).items
      .map(item => item.message.body).filter(body => body.includes(text))

    // The Task's own first line calls the builder by name: the escalation
    // quotes it without re-addressing the Member it reports on.
    const started = await ctx.agentTeam.sendMessage({ asTask: true, requestId: requestId('schedule-enforce-task'), workspaceId,
      channelRef: channel.channel.channelRef, body: '@builder Ship the export path', recipients: [builderId] })
    if (started.kind !== 'committed') throw new Error(`expected committed start, received ${started.kind}`)
    await adapter.started.promise
    await ctx.agentTeam.readThreadForAgent(builderAgent, { requestId: requestId('schedule-enforce-read'), workspaceId, taskRef: started.task!.taskRef })
    const claimed = await ctx.agentTeam.changeClaimForAgent(builderAgent, { requestId: requestId('schedule-enforce-claim'), workspaceId,
      taskRef: started.task!.taskRef, action: 'claim', direction: 'implements the export path', baseRevision: started.thread.revision })
    if (claimed.kind !== 'committed') throw new Error(`expected committed claim, received ${claimed.kind}`)

    // The writer is idle, so its wrap-up turn is one scripted close.
    adapter.enqueue(textResponse('Handover written.'))
    try {
      // T-30: both Members move into schedule-owned graceful stop. The writer
      // wraps up and is on vacation before the window opens.
      await runPass(startMs - 30 * 60_000 + 1_000)
      expect(stopStateOf(builderId)).toMatchObject({ phase: 'stopping', mode: 'graceful', requestedBy: 'schedule' })
      expect(builderAgent.status).toBe('running')
      await vi.waitFor(() => { expect(stopStateOf(writerId)).toMatchObject({ phase: 'stopped', requestedBy: 'schedule' }) })
      await writerAgent.whenIdle()
      expect(JSON.stringify(writerAgent.session.ownEvents())).toContain('Stop-run notice')
      expect(bodiesContaining('Stop deadline reached')).toHaveLength(0)

      // The window starts while the builder is still winding down: it is
      // stopped now, not half an hour later, and the Human hears about it.
      await runPass(startMs + 1_000)
      await vi.waitFor(() => { expect(stopStateOf(builderId)).toMatchObject({ phase: 'stopped', mode: 'graceful', requestedBy: 'schedule' }) })
      adapter.release.resolve()
      await builderAgent.whenIdle()
      const ledger = hostLedger(ctx)
      expect((await ledger.listClaims(agentTeamHumanActor(), { workspaceId, taskRef: started.task!.taskRef })).claims)
        .toMatchObject([{ owner: builderId, state: 'released' }])
      expect(ledger.tasksForWorkspace({ workspaceId }).tasks.find(task => task.taskRef === started.task!.taskRef)?.status).toBe('todo')
      // The report names the stopped Member and quotes its Task without
      // addressing either: a stopped Member refuses every non-Human delivery,
      // so an `@` here would have the whole report refused.
      const escalations = bodiesContaining('Stop deadline reached')
      expect(escalations).toHaveLength(1)
      expect(escalations[0]).toContain('Member builder did not finish')
      expect(escalations[0]).toContain('＠builder')
      expect(escalations[0]).not.toMatch(/(?<!＠)@builder/)
      expect(escalations[0]).toContain('Unfinished Tasks needing reassignment')
      expect(escalations[0]).toContain(started.task!.taskRef)
      // The writer finished in time: it was neither forced nor reported.
      expect(escalations[0]).not.toContain('writer')

      // After the window both schedule-owned stops continue, each with its resume notice.
      adapter.enqueue(textResponse('Back from the stop window.'))
      adapter.enqueue(textResponse('Back from the stop window.'))
      await runPass(startMs + 60 * 60_000 + 1_000)
      await vi.waitFor(() => {
        expect(stopStateOf(builderId)).toBeUndefined()
        expect(stopStateOf(writerId)).toBeUndefined()
      })
      expect(bodiesContaining('Stop window ended')).toHaveLength(2)
      await vi.waitFor(() => {
        expect(builderAgent.status).toBe('idle')
        expect(writerAgent.status).toBe('idle')
      })
    } finally {
      adapter.release.resolve()
    }
  })

  it('works in a joined Workspace through the existing live Session and withdraws without disposing it', async () => {
    const adapter = new ScriptedAdapter()
    const { ctx, workspaceId, project, root, workspaces, archived } = await realHarness(adapter)
    const otherId = WorkspaceId('workspace:joined')
    workspaces.set(otherId, { id: otherId, path: join(root, 'other-project'), attachSession: async () => {} })
    const added = await ctx.agentTeam.addMember({ requestId: requestId('global-add'), workspaceId,
      handle: 'builder', description: '', presetId: 'team-member', channelRefs: [] })
    expect(added.status.availability, JSON.stringify(added.status)).toBe('active')
    const memberId = added.status.member.memberId
    const agent = ctx.agents.get(added.status.member.sessionId)!
    await ctx.agentTeam.joinWorkspace({ requestId: requestId('global-join'), workspaceId: otherId, memberId })
    expect(ctx.agentTeam.membersForClient({ workspaceId: otherId }).map(status => status.member.memberId)).toEqual([memberId])
    // The committed join wakes the idle Member once; the notice names the Workspace and the unchanged Session.
    adapter.enqueue(textResponse('Acknowledged the participation change.'))
    await agent.whenIdle()
    expect(adapter.workRequests).toHaveLength(1)
    const noticeRequest = JSON.stringify(adapter.workRequests[0]!.messages)
    expect(noticeRequest).toContain('Team participation changed')
    expect(noticeRequest).toContain(otherId)
    expect(noticeRequest).toContain('Your Session and cwd have not moved')
    for (const [name, args] of [
      ['team_view', {}],
      ['team_thread', { action: 'status', threadRef: 'thread:missing' }],
      ['team_message', { action: 'start', channelRef: 'channel:missing', body: 'Do not route implicitly' }],
      ['team_claim', { action: 'list', taskRef: 'task:missing' }],
    ] as const) {
      const omitted = await executeToolCall(ctx.tools, agent, ToolCallId(`global-missing-${name}`), name, args)
      expect(omitted.isError).toBe(true)
      if (!omitted.isError) throw new Error('Expected an explicit Workspace requirement')
      expect(omitted.error.message).toContain('workspace is required')
      expect(omitted.error.message).toContain(workspaceId)
      expect(omitted.error.message).toContain(otherId)
    }
    const channel = await ctx.agentTeam.createChannel({ requestId: requestId('global-channel'), workspaceId: otherId,
      name: 'work', description: '', memberIds: [memberId] })
    const result = await executeToolCall(ctx.tools, agent, ToolCallId('global-start'), 'team_message',
      { action: 'start', workspace: otherId, channelRef: channel.channel.channelRef, body: 'Working in joined checkout' })
    expect(result.isError, result.isError ? result.error.message : '').toBe(false)
    expect(ctx.agentTeam.view({ workspaceId: otherId }).items[0]?.message.body).toBe('Working in joined checkout')
    expect(agent.session.header.cwd).toBe(project)
    expect(ctx.agents.get(added.status.member.sessionId)).toBe(agent)
    await ctx.agentTeam.leaveWorkspace({ requestId: requestId('global-leave'), workspaceId: otherId, memberId })
    expect(ctx.agentTeam.membersForClient({ workspaceId: otherId })).toEqual([])
    expect(ctx.agents.get(added.status.member.sessionId)).toBe(agent)
    expect(ctx.agentTeam.memberForAgent(agent)).toEqual(added.status.member)
    expect(archived).toEqual([])
    expect(() => ctx.agentTeam.viewForAgent(agent, { workspaceId: otherId })).toThrow(/another Workspace/)
    ctx.agentTeam.validateLedger()
  })

  it('archives a Member: session disposed and archived, private memory kept, claims released', async () => {
    const { ctx, workspaceId, archived } = await realHarness()
    const channel = await ctx.agentTeam.createChannel({ requestId: requestId('archive-channel'), workspaceId, name: 'engineering', description: 'Engineering work' })
    const added = await ctx.agentTeam.addMember({ requestId: requestId('archive-add'), workspaceId, handle: 'builder', description: 'Builds the implementation', presetId: 'team-member', channelRefs: [channel.channel.channelRef] })
    const memberId = added.status.member.memberId
    await writeFile(join(added.status.member.privateMemoryPath, 'notes', 'kept.md'), 'persistent note')

    // Give the Member an active Claim so the release cleanup is observable
    // end-to-end.
    const started = await ctx.agentTeam.sendMessage({ asTask: true, requestId: requestId('archive-task'), workspaceId, channelRef: channel.channel.channelRef, body: 'Build the feature', recipients: [memberId] })
    if (started.kind !== 'committed') throw new Error(`expected committed start, received ${started.kind}`)
    const live = ctx.agents.get(added.status.member.sessionId)!
    await ctx.agentTeam.readThreadForAgent(live, { requestId: requestId('archive-read'), workspaceId, taskRef: started.task!.taskRef })
    const claimed = await ctx.agentTeam.changeClaimForAgent(live, { requestId: requestId('archive-claim'), workspaceId, taskRef: started.task!.taskRef, action: 'claim', direction: 'implements the feature', baseRevision: started.thread.revision })
    if (claimed.kind !== 'committed') throw new Error(`expected committed claim, received ${claimed.kind}`)
    expect(claimed.task.status).toBe('in_progress')

    const result = await ctx.agentTeam.archiveMember({ requestId: requestId('archive'), memberId })
    expect(result.member.state).toBe('archived')
    expect(result.member.sessionId).toBe(added.status.member.sessionId)
    expect(result.releasedClaims).toEqual([expect.objectContaining({ owner: memberId, state: 'released' })])
    expect(result.removedAttention).toEqual([expect.objectContaining({ memberId, threadRef: started.task!.threadRef })])

    // Runtime effects: the live session is disposed and its Session archived
    // from grouping surfaces; private memory stays on disk.
    expect(ctx.agents.get(added.status.member.sessionId)).toBeUndefined()
    expect(archived).toContain(added.status.member.sessionId)
    await expect(access(join(added.status.member.privateMemoryPath, 'notes', 'kept.md'))).resolves.toBeUndefined()
    expect(ctx.agentTeam.members().find(status => status.member.memberId === memberId)).toMatchObject({ availability: 'archived', presence: 'unavailable' })

    // The released Claim drops the Task back to todo in the shared view.
    const view = ctx.agentTeam.view({ workspaceId })
    expect(view.tasks.find(task => task.taskRef === started.task!.taskRef)).toMatchObject({ status: 'todo' })
    expect(view.members).toEqual([])

    // Idempotent retry returns the same receipt; removal from archived stays
    // available as the data hygiene path and deletes the private namespace.
    const again = await ctx.agentTeam.archiveMember({ requestId: requestId('archive'), memberId })
    expect(again.receipt.operationId).toBe(result.receipt.operationId)
    const removed = await ctx.agentTeam.removeMember({ requestId: requestId('archive-remove'), memberId })
    expect(removed.member.state).toBe('inactive')
    await expect(access(added.status.member.privateMemoryPath)).rejects.toThrow()
    expect(() => ctx.agentTeam.validateLedger()).not.toThrow()
  })

  it('creates, suspends, resumes, and removes an exact Team-owned Agent session', async () => {
    const { ctx, workspaceId, root, project } = await realHarness()
    const channel = await ctx.agentTeam.createChannel({ requestId: requestId('channel'), workspaceId, name: 'engineering', description: 'Engineering work' })
    const added = await ctx.agentTeam.addMember({ requestId: requestId('add'), workspaceId, handle: 'builder', description: 'Builds the implementation', presetId: 'team-member', channelRefs: [channel.channel.channelRef] })
    expect(added.status.availability).toBe('active')
    expect(added.status.member.privateMemoryPath).toBe(join(root, 'dsh-home', 'agent-team', 'members', added.status.member.memberId.replaceAll(':', '-')))
    // The first-run scaffold states the index's four sections and routes the
    // writing rules to the bundled skill instead of restating them.
    const scaffold = await readFile(join(added.status.member.privateMemoryPath, 'memory.md'), 'utf8')
    expect(scaffold).toContain('# Member memory')
    expect(scaffold).toContain('## Identity and role')
    expect(scaffold).toContain('## Durable rules')
    expect(scaffold).toContain('## In hand')
    expect(scaffold).toContain('## Notes index')
    expect(scaffold).toContain('the bundled `member-memory-manager` skill')
    await expect(access(join(added.status.member.privateMemoryPath, 'notes'))).resolves.toBeUndefined()
    const live = ctx.agents.get(added.status.member.sessionId)
    expect(live?.session.header.cwd).toBe(project)
    expect(live?.session.ownEvents()).toContainEqual(expect.objectContaining({ type: 'sandbox/mode', data: { mode: 'danger-full-access' } }))
    expect(ctx.agentTeam.memberForAgent(live!)).toEqual(added.status.member)
    expect(ctx.agentTeam.membersForClient({ workspaceId })[0]?.member).not.toHaveProperty('privateMemoryPath')
    const sessionTitle = ctx.get('sessionTitle')
    expect(sessionTitle?.get(live!.session)).toMatchObject({ title: 'builder', source: { kind: 'user' } })

    const suspended = await ctx.agentTeam.suspendMember({ requestId: requestId('suspend'), memberId: added.status.member.memberId })
    expect(suspended.status.availability).toBe('suspended')
    expect(ctx.agents.get(added.status.member.sessionId)).toBeUndefined()
    const resumed = await ctx.agentTeam.resumeMember({ requestId: requestId('resume'), memberId: added.status.member.memberId })
    expect(resumed.status.availability).toBe('active')
    expect(resumed.status.member.sessionId).toBe(added.status.member.sessionId)
    const resumedLive = ctx.agents.get(added.status.member.sessionId)
    expect(sessionTitle?.get(resumedLive!.session)).toMatchObject({ title: 'builder', source: { kind: 'user' } })

    const removed = await ctx.agentTeam.removeMember({ requestId: requestId('remove'), memberId: added.status.member.memberId })
    expect(removed.member.state).toBe('inactive')
    expect(ctx.agents.get(added.status.member.sessionId)).toBeUndefined()
    await expect(access(added.status.member.privateMemoryPath)).rejects.toThrow()
  })

  it('renews an enabled Member onto a fresh session: new sessionId, archived previous log, memory and binding survive', async () => {
    const adapter = new ScriptedAdapter()
    const { ctx, workspaceId, archived } = await realHarness(adapter)
    const channel = await ctx.agentTeam.createChannel({ requestId: requestId('clear-channel'), workspaceId, name: 'engineering', description: 'Engineering work' })
    const added = await ctx.agentTeam.addMember({ requestId: requestId('clear-add'), workspaceId, handle: 'builder', description: 'Builds the implementation', presetId: 'team-member', channelRefs: [channel.channel.channelRef] })
    const liveBefore = ctx.agents.get(added.status.member.sessionId)!
    // Give the Member a real turn so the clear has a transcript to erase.
    adapter.enqueue(textResponse('Initial work finished.'))
    // Listener-only wait: the Member is idle right after activation, so a
    // state-aware helper would resolve before the send's wake turn runs and
    // the request-count assertion below would race.
    const idle = new Promise<void>(resolve => {
      const dispose = ctx.on('agent/status', ({ agent: subject, status }) => {
        if (subject !== liveBefore || status !== 'idle') return
        dispose()
        resolve()
      })
    })
    const started = await ctx.agentTeam.sendMessage({ asTask: true, requestId: requestId('clear-task'), workspaceId, channelRef: channel.channel.channelRef, body: 'Build the initial feature', recipients: [added.status.member.memberId] })
    if (started.kind !== 'committed') throw new Error(`expected committed start, received ${started.kind}`)
    await idle
    expect(adapter.workRequests).toHaveLength(1)
    expect(liveBefore.session.ownEvents().some(event => event.type === 'user/message' || event.type === 'turn/start')).toBe(true)
    // Consume the durable unread so the Member settles to available; the clear
    // guard requires an idle Member.
    await ctx.agentTeam.readThreadForAgent(liveBefore, { requestId: requestId('clear-read'), workspaceId, taskRef: started.task!.taskRef })
    const deadline = Date.now() + 3000
    while (Date.now() < deadline
      && ctx.agentTeam.members().find(member => member.member.memberId === added.status.member.memberId)!.presence !== 'available') {
      await new Promise(resolve => setTimeout(resolve, 25))
    }
    expect(ctx.agentTeam.members().find(member => member.member.memberId === added.status.member.memberId)!.presence).toBe('available')
    await writeFile(join(added.status.member.privateMemoryPath, 'notes', 'kept.md'), 'persistent note')

    // The Host's private reset notice opens the fresh Session's first turn,
    // so one scripted reply is budgeted for it.
    adapter.enqueue(textResponse('Re-oriented from the Team history.'))
    const cleared = await ctx.agentTeam.clearMemberContext({ requestId: requestId('clear'), workspaceId, memberId: added.status.member.memberId })
    expect(cleared.status.availability).toBe('active')
    expect(cleared.status.presence).toBe('working')
    expect(cleared.status.member.sessionId).not.toBe(added.status.member.sessionId)

    // The old live Session is disposed; the Member now runs a fresh handle
    // under a new id with an empty conversation (the constructor seed marker
    // is the only event left) and fork lineage back to the previous Session.
    expect(ctx.agents.get(added.status.member.sessionId)).toBeUndefined()
    const liveAfter = ctx.agents.get(cleared.status.member.sessionId)!
    expect(liveAfter).not.toBe(liveBefore)
    expect(liveAfter.session.header.cwd).toBe(liveBefore.session.header.cwd)
    expect(liveAfter.session.header.parentSession).toBe(added.status.member.sessionId)
    // The fresh transcript inherits nothing from the previous conversation:
    // after its notice turn settles, the Host's private reset notice is the
    // only conversation the new Session has ever carried (beside the per-turn
    // runtime injections), and the earlier Task body stays in the archived log.
    await liveAfter.whenIdle()
    const freshUserTexts = liveAfter.session.ownEvents()
      .filter(event => event.type === 'user/message')
      .map(event => JSON.stringify(event))
    expect(freshUserTexts.filter(text => text.includes('Context reset notice'))).toHaveLength(1)
    expect(freshUserTexts.every(text => !text.includes('Build the initial feature'))).toBe(true)
    const sessionTitle = ctx.get('sessionTitle')
    expect(sessionTitle?.get(liveAfter.session)).toMatchObject({ title: 'builder', source: { kind: 'user' } })

    // The previous Session log survives on disk (only archived from grouping
    // surfaces), so the Member's history stays queryable. Disposal drains the
    // log asynchronously, so wait for the artifact to materialize; the walk
    // itself races the backend's transient win32 staging entries (ENOENT), so
    // retry those too.
    const listSessionIds = async (): Promise<Set<SessionId>> => {
      for (let attempt = 0; ; attempt += 1) {
        try {
          return new Set((await ctx.sessionPersistence.list()).map(snapshot => snapshot.header.id))
        } catch (error) {
          if (attempt >= 3 || (error as NodeJS.ErrnoException | null)?.code !== 'ENOENT') throw error
          await new Promise(resolve => setTimeout(resolve, 25))
        }
      }
    }
    const flushDeadline = Date.now() + 3000
    while (Date.now() < flushDeadline && !(await listSessionIds()).has(added.status.member.sessionId)) {
      await new Promise(resolve => setTimeout(resolve, 25))
    }
    expect((await listSessionIds()).has(added.status.member.sessionId)).toBe(true)
    expect(archived).toContain(added.status.member.sessionId)
    expect(archived).not.toContain(cleared.status.member.sessionId)

    // Private memory and the workspace binding survive. The Member's own
    // closing declaration moves the transient work status after the renewal,
    // so the comparison covers everything but that status.
    await expect(access(join(added.status.member.privateMemoryPath, 'notes', 'kept.md'))).resolves.toBeUndefined()
    const { workStatus: _liveStatus, ...liveFacts } = ctx.agentTeam.memberForAgent(liveAfter)!
    const { workStatus: _clearedStatus, ...clearedFacts } = cleared.status.member
    expect(liveFacts).toEqual(clearedFacts)

    // The renewal replays cleanly and dedupes by request.
    expect(() => ctx.agentTeam.validateLedger()).not.toThrow()
    const again = await ctx.agentTeam.clearMemberContext({ requestId: requestId('clear'), workspaceId, memberId: added.status.member.memberId })
    expect(again.receipt.operationId).toBe(cleared.receipt.operationId)
    expect(again.status.member.sessionId).toBe(cleared.status.member.sessionId)

    // Guards: unknown and suspended Members cannot clear.
    await expect(ctx.agentTeam.clearMemberContext({ requestId: requestId('clear-unknown'), workspaceId, memberId: 'member:missing' as AgentTeamMemberId })).rejects.toThrow(/unknown Member/)
    await ctx.agentTeam.suspendMember({ requestId: requestId('clear-suspend'), memberId: added.status.member.memberId })
    await expect(ctx.agentTeam.clearMemberContext({ requestId: requestId('clear-suspended'), workspaceId, memberId: added.status.member.memberId }))
      .rejects.toThrow(/only enabled Members can start from a new context/)
  })

  it('renews a stopped Member back to an immediately working generation', async () => {
    const adapter = new ScriptedAdapter()
    const { ctx, workspaceId } = await realHarness(adapter)
    const added = await ctx.agentTeam.addMember({ requestId: requestId('reset-stop-add'), workspaceId,
      handle: 'builder', description: '', presetId: 'team-member', channelRefs: [] })
    const memberId = added.status.member.memberId
    // Stop the Member: the durable episode keeps its Session alive but paused.
    await ctx.agentTeam.changeMemberStopState({ requestId: requestId('reset-stop'), workspaceId, memberId, action: 'stop-now' })
    await vi.waitFor(() => expect(ctx.agentTeam.members().find(row => row.member.memberId === memberId)?.member.stopState?.phase).toBe('stopped'))

    // The Host's private reset notice opens the fresh Session's first turn,
    // so one scripted reply is budgeted for it.
    adapter.enqueue(textResponse('Re-oriented from the Team history.'))
    const cleared = await ctx.agentTeam.clearMemberContext({ requestId: requestId('reset-stop-clear'), workspaceId, memberId })
    // A reset starts the Member again immediately: the fresh generation drops
    // the stop episode, declares the ready work status, and wakes into its
    // post-reset information recovery.
    expect(cleared.status.member.stopState).toBeUndefined()
    expect(cleared.status.member.workStatus).toBe('waiting')
    expect(cleared.status.availability).toBe('active')
    expect(cleared.status.presence).toBe('working')
    const liveAfter = ctx.agents.get(cleared.status.member.sessionId)!
    await liveAfter.whenIdle()
    const freshUserTexts = liveAfter.session.ownEvents()
      .filter(event => event.type === 'user/message')
      .map(event => JSON.stringify(event))
    expect(freshUserTexts.filter(text => text.includes('Context reset notice'))).toHaveLength(1)
  })

  it('notices the reset Member privately and posts nothing to the Channels after a manual clear', async () => {
    const adapter = new ScriptedAdapter()
    const { ctx, workspaceId } = await realHarness(adapter)
    const channel = await ctx.agentTeam.createChannel({ requestId: requestId('reset-channel'), workspaceId, name: 'engineering', description: 'Engineering work' })
    const added = await ctx.agentTeam.addMember({ requestId: requestId('reset-add'), workspaceId, handle: 'builder', description: 'Builds the implementation', presetId: 'team-member', channelRefs: [channel.channel.channelRef] })
    const peer = await ctx.agentTeam.addMember({ requestId: requestId('reset-peer'), workspaceId, handle: 'watcher', description: 'Works alongside', presetId: 'team-member', channelRefs: [channel.channel.channelRef] })
    const peerAgent = ctx.agents.get(peer.status.member.sessionId)!
    expect(ctx.agentTeam.inboxForAgent(peerAgent, { workspaceId }).totalDirectCount).toBe(0)

    adapter.enqueue(textResponse('I will re-orient from memory and Team history.'))
    const cleared = await ctx.agentTeam.clearMemberContext({ requestId: requestId('reset-clear'), workspaceId, memberId: added.status.member.memberId })
    expect(cleared.status.availability).toBe('active')

    // The reset stays private: nothing was announced on the Channel and the
    // fellow Member received no mention to re-brief against.
    const view = ctx.agentTeam.view({ workspaceId })
    expect(view.items.some(item => item.message.body.includes('Context reset notice'))).toBe(false)
    expect(ctx.agentTeam.inboxForAgent(peerAgent, { workspaceId }).totalDirectCount).toBe(0)
    // The renewed Member itself woke on the re-orientation notice in its fresh Session.
    const resetAgent = ctx.agents.get(cleared.status.member.sessionId)!
    await resetAgent.whenIdle()
    const request = JSON.stringify(adapter.requests[0]!.messages)
    expect(request).toContain('Context reset notice: your Session was just reset by the Human')
    expect(request).toContain('team_view')
    expect(request).toContain('team_inbox')
    expect(request).toContain('team_thread')
    expect(request).toContain('ask the teammates concerned')
    expect(() => ctx.agentTeam.validateLedger()).not.toThrow()
  })

  it('surfaces an orphaned preset composition and rebuilds the Member on resume', async () => {
    const { ctx, workspaceId, presets } = await realHarness()
    const added = await ctx.agentTeam.addMember({ requestId: requestId('add'), workspaceId, handle: 'builder', description: 'Builds the implementation', presetId: 'team-member', channelRefs: [] })
    expect(added.status.presence).toBe('available')
    const live = ctx.agents.get(added.status.member.sessionId)!
    expect(ctx.agentPresets.serviceFor(live, 'compaction')).toBeDefined()

    // Arm the orphan seam: this agent now resolves no preset composition,
    // as members composed before a bundle-row reload do after it.
    presets.orphaned.add(live.ctx)
    const orphaned = ctx.agentTeam.members().find(member => member.member.memberId === added.status.member.memberId)!
    expect(orphaned.presence).toBe('error')
    expect(orphaned.diagnostic).toMatchObject({ class: 'preset-composition' })
    expect(orphaned.diagnostic?.detail).toContain('preset composition was lost')

    const recovered = await ctx.agentTeam.recoverMember({ requestId: requestId('recover'), workspaceId, memberId: added.status.member.memberId })
    expect(recovered.status.presence).toBe('available')
    const rebuilt = ctx.agents.get(added.status.member.sessionId)!
    expect(rebuilt).not.toBe(live)
    expect(ctx.agentPresets.serviceFor(rebuilt, 'compaction')).toBeDefined()
    expect(ctx.tools.getAll(rebuilt).length).toBeGreaterThan(0)
  })

  it('renews an error Member from a new context, healing the broken composition', async () => {
    const { ctx, workspaceId, presets, archived } = await realHarness()
    const added = await ctx.agentTeam.addMember({ requestId: requestId('add'), workspaceId, handle: 'builder', description: 'Builds the implementation', presetId: 'team-member', channelRefs: [] })
    const live = ctx.agents.get(added.status.member.sessionId)!

    // An error Member keeps its live idle handle, so starting from a new
    // context must work for it too — and doubles as a recovery path.
    presets.orphaned.add(live.ctx)
    const orphaned = ctx.agentTeam.members().find(member => member.member.memberId === added.status.member.memberId)!
    expect(orphaned.presence).toBe('error')

    const cleared = await ctx.agentTeam.clearMemberContext({ requestId: requestId('clear'), workspaceId, memberId: added.status.member.memberId })
    // The renewal is healthy, and the private reset notice immediately opens
    // the fresh Session's first turn, so the Member reads working at the seam.
    expect(cleared.status.presence).toBe('working')
    expect(cleared.status.member.sessionId).not.toBe(added.status.member.sessionId)
    expect(archived).toContain(added.status.member.sessionId)
    const renewed = ctx.agents.get(cleared.status.member.sessionId)!
    expect(renewed).not.toBe(live)
    await renewed.whenIdle()
    const healed = ctx.agentTeam.members().find(member => member.member.memberId === added.status.member.memberId)!
    expect(healed.presence).toBe('available')
    expect(ctx.agentPresets.serviceFor(renewed, 'compaction')).toBeDefined()
    expect(ctx.tools.getAll(renewed).length).toBeGreaterThan(0)
  })

  it('schedules a member context compaction behind the current activity', async () => {
    const { ctx, workspaceId } = await realHarness()
    const added = await ctx.agentTeam.addMember({ requestId: requestId('add'), workspaceId, handle: 'builder', description: 'Builds the implementation', presetId: 'team-member', channelRefs: [] })
    expect(added.status.presence).toBe('available')

    // Scheduling returns immediately with the Member's current status; the
    // reduction itself runs behind the Member's idle boundary in the
    // background. The fresh session holds nothing compactable, so the run
    // drains without touching the summarizer and the Member stays healthy.
    const scheduled = await ctx.agentTeam.compactMemberContext({ requestId: requestId('compact'), workspaceId, memberId: added.status.member.memberId })
    expect(scheduled.status.presence).toBe('available')
    const deadline = Date.now() + 2000
    while (Date.now() < deadline) {
      const member = ctx.agentTeam.members().find(member => member.member.memberId === added.status.member.memberId)!
      if (member.presence !== 'available') throw new Error(`compaction run turned the Member ${member.presence}: ${member.diagnostic?.detail ?? ''}`)
      await new Promise(resolve => setTimeout(resolve, 50))
    }
    expect(ctx.agentTeam.members().find(member => member.member.memberId === added.status.member.memberId)!.presence).toBe('available')

    // Guards: unknown and suspended Members cannot schedule a compaction.
    await expect(ctx.agentTeam.compactMemberContext({ requestId: requestId('compact-unknown'), workspaceId, memberId: 'member:missing' as AgentTeamMemberId })).rejects.toThrow(/unknown Member/)
    await ctx.agentTeam.suspendMember({ requestId: requestId('compact-suspend'), memberId: added.status.member.memberId })
    await expect(ctx.agentTeam.compactMemberContext({ requestId: requestId('compact-suspended'), workspaceId, memberId: added.status.member.memberId }))
      .rejects.toThrow(/only enabled Members can compact their context/)
  })

  it('restarts a Member whose activation failed and rejects restart for suspended Members', async () => {
    const { ctx, workspaceId, presets } = await realHarness()
    presets.failingMount = true
    const added = await ctx.agentTeam.addMember({ requestId: requestId('add'), workspaceId, handle: 'builder', description: 'Builds the implementation', presetId: 'team-member', channelRefs: [] })
    expect(added.status.availability).toBe('unavailable')
    expect(added.status.presence).toBe('unavailable')
    expect(added.status.diagnostic).toMatchObject({ class: 'preset-composition' })
    expect(added.status.diagnostic?.detail).toContain('failed to load')
    expect(ctx.agents.get(added.status.member.sessionId)).toBeUndefined()

    presets.failingMount = false
    const restarted = await ctx.agentTeam.recoverMember({ requestId: requestId('restart'), workspaceId, memberId: added.status.member.memberId })
    expect(restarted.status.availability).toBe('active')
    expect(restarted.status.member.sessionId).toBe(added.status.member.sessionId)
    const live = ctx.agents.get(restarted.status.member.sessionId)!
    expect(ctx.tools.getAll(live).length).toBeGreaterThan(0)
    // Restart is runtime-only: the durable ledger stays replay-consistent.
    expect(() => ctx.agentTeam.validateLedger()).not.toThrow()

    await ctx.agentTeam.suspendMember({ requestId: requestId('suspend'), memberId: added.status.member.memberId })
    await expect(ctx.agentTeam.recoverMember({ requestId: requestId('restart-suspended'), workspaceId, memberId: added.status.member.memberId }))
      .rejects.toThrow('only enabled Members can be restarted')
  })

  it('resumes a suspended Member without consulting the persistence tree walk', async () => {
    const { ctx, workspaceId } = await realHarness()
    const added = await ctx.agentTeam.addMember({ requestId: requestId('resume-add'), workspaceId, handle: 'restorer', description: 'Restores the exact session', presetId: 'team-member', channelRefs: [] })
    expect(added.status.availability).toBe('active')
    const memberId = added.status.member.memberId
    await ctx.agentTeam.suspendMember({ requestId: requestId('resume-suspend'), memberId })

    // The Host retires the suspended log fire-and-forget, and the JSONL
    // backend publishes its win32 directories through transient staging
    // entries; a tree walk concurrent with that retirement sees ENOENT. The
    // resume path must rely on agents.resume() waiting for the retirement
    // instead of re-listing, so any consult here fails the test loudly.
    ctx.sessionPersistence.list = async () => { throw persistenceRaceError() }
    const resumed = await ctx.agentTeam.resumeMember({ requestId: requestId('resume-resume'), memberId })
    expect(resumed.status.availability, JSON.stringify(resumed.status)).toBe('active')
    expect(ctx.agents.get(resumed.status.member.sessionId)).toBeDefined()
  })

  it('retries a transient persistence walk failure while restarting a Member', async () => {
    const { ctx, workspaceId, teamFiber } = await realHarness()
    await ctx.agentTeam.addMember({ requestId: requestId('retry-add'), workspaceId, handle: 'retrier', description: 'Survives a transient walk failure', presetId: 'team-member', channelRefs: [] })

    // Host restart remounts the plugin and the startup restore walks the
    // persistence tree once for every Member. The previous generation's
    // retirement is still draining in the background; that walk sees the
    // JSONL backend's transient staging entries as ENOENT. One injected
    // failure must not fail the restore: the idempotent read retries and
    // activation proceeds on whichever branch the second read supports.
    await teamFiber.dispose()
    await new Promise(resolve => setImmediate(resolve))
    const realList = ctx.sessionPersistence.list.bind(ctx.sessionPersistence)
    let consulted = 0
    ctx.sessionPersistence.list = async () => {
      consulted += 1
      if (consulted === 1) throw persistenceRaceError()
      return realList()
    }
    await ctx.plugin(AgentTeam)
    const restored = await waitFor(() => {
      const status = ctx.agentTeam.members().find(item => item.member.handle === 'retrier')
      return status !== undefined && status.availability === 'active' ? status : undefined
    })
    expect(restored.member.handle).toBe('retrier')
    expect(consulted).toBe(2)
  })

  it('creates a Member with no description and no Channels and lights delivery on join', async () => {
    const { ctx, workspaceId, teamFiber } = await realHarness()
    const bare = await ctx.agentTeam.addMember({ requestId: requestId('bare'), workspaceId, handle: 'bare', description: '', presetId: 'team-member', channelRefs: [] })
    expect(bare.status.availability).toBe('active')
    expect(bare.status.member.description).toBe('')
    // The invariant companion replays the same durable record shape; an empty
    // initial Channel list is valid and must not be rejected as divergent.
    expect(() => ctx.agentTeam.validateLedger()).not.toThrow()
    await teamFiber.dispose()
    await ctx.plugin(AgentTeam)
    expect(ctx.agentTeam.status().agentMemberCount).toBe(1)
    const agent = ctx.agents.get(bare.status.member.sessionId)!
    expect(agent).toBeDefined()

    // A message to an empty Channel commits with an empty notification set.
    const channel = await ctx.agentTeam.createChannel({ requestId: requestId('bare-channel'), workspaceId, name: 'ops', description: 'Ops work' })
    const before = await ctx.agentTeam.sendMessage({ asTask: true, requestId: requestId('pre-join'), workspaceId, channelRef: channel.channel.channelRef, body: 'Posted before anyone joined' })
    expect(before.kind).toBe('committed')
    expect(ctx.agentTeam.inboxForAgent(agent, { workspaceId })).toEqual({ humanMemberId: AGENT_TEAM_HUMAN_MEMBER_ID, items: [], recent: [], totalUnreadCount: 0, totalDirectCount: 0 })

    // Joining a Channel lights the whole delivery chain for later mentions.
    await ctx.agentTeam.joinChannel({ requestId: requestId('join'), workspaceId, channelRef: channel.channel.channelRef, memberId: bare.status.member.memberId })
    const after = await ctx.agentTeam.sendMessage({ asTask: true, requestId: requestId('post-join'), workspaceId, channelRef: channel.channel.channelRef, body: 'Pinged after joining', recipients: [bare.status.member.memberId] })
    expect(after.kind).toBe('committed')
    if (after.kind !== 'committed') throw new Error(`expected committed post-join mention, received ${after.kind}`)
    expect(ctx.agentTeam.inboxForAgent(agent, { workspaceId })).toMatchObject({ totalUnreadCount: 1, totalDirectCount: 1,
      items: [expect.objectContaining({ task: expect.objectContaining({ taskRef: after.task!.taskRef }), directCount: 1 })] })
  })

  it('requires referenced Channel authority and rejects an incomplete Team preset before publication', async () => {
    const { ctx, workspaceId } = await realHarness()
    const channel = await ctx.agentTeam.createChannel({ requestId: requestId('channel'), workspaceId, name: 'engineering', description: 'Engineering work' })
    await expect(ctx.agentTeam.addMember({ requestId: requestId('wrong-workspace'), workspaceId, handle: 'wrong', description: 'Wrong channel', presetId: 'team-member', channelRefs: ['channel:missing' as AgentTeamChannelRef] })).rejects.toThrow(/unknown Channel/)
    const first = await ctx.agentTeam.addMember({ requestId: requestId('first'), workspaceId, handle: 'first', description: 'First', presetId: 'team-member', channelRefs: [channel.channel.channelRef] })
    await expect(ctx.agentTeam.addMember({ requestId: requestId('duplicate'), workspaceId, handle: 'FIRST', description: 'Duplicate', presetId: 'team-member', channelRefs: [channel.channel.channelRef] })).rejects.toThrow(/already active/)
    expect(first.status.member.state).toBe('enabled')
  })

  it('dispatches the doctor with the failed Member\'s Channel reach so the diagnosis can be traced there', async () => {
    const adapter = new ScriptedAdapter()
    const { ctx, workspaceId } = await realHarness(adapter)
    const channel = await ctx.agentTeam.createChannel({ requestId: requestId('doctor-channel'), workspaceId, name: 'engineering', description: 'Engineering work' })
    const added = await ctx.agentTeam.addMember({ requestId: requestId('doctor-builder'), workspaceId, handle: 'builder', description: 'Builds the implementation', presetId: 'team-member', channelRefs: [channel.channel.channelRef] })
    const builderId = added.status.member.memberId

    // First dispatch: a fresh doctor is created, lands in the failed Member's
    // Channel, and its steer carries the Channel trace contract.
    adapter.enqueue(textResponse('Root cause identified.'))
    const dispatched = await ctx.agentTeam.diagnoseMember({ requestId: requestId('diagnose-1'), workspaceId, memberId: builderId })
    expect(dispatched.status.member.handle).toBe('doctor')
    const doctorId = dispatched.status.member.memberId
    const doctorAgent = ctx.agents.get(dispatched.status.member.sessionId)!
    expect(doctorAgent).toBeDefined()
    await doctorAgent.whenIdle()
    const steer = JSON.stringify(adapter.requests[0]!.messages)
    expect(steer).toContain('You are the Team\'s doctor')
    expect(steer).toContain('Another Member, `builder`')
    expect(steer).toContain(channel.channel.channelRef)
    expect(ctx.agentTeam.view({ workspaceId }).members).toContainEqual({ channelRef: channel.channel.channelRef, memberId: doctorId })
    // The granted membership is live sending authority: the doctor commits a
    // trace Thread without a Human invitation.
    const traced = await executeToolCall(ctx.tools, doctorAgent, ToolCallId('doctor-trace'), 'team_message',
      { action: 'start', workspace: workspaceId, channelRef: channel.channel.channelRef, body: 'Diagnosis: root cause identified' })
    expect(traced.isError, traced.isError ? traced.error.message : '').toBe(false)

    // Reuse path: a second dispatch renews the doctor's context, backfills the
    // Channel it could not know about, and posts no context-reset notice.
    const secondChannel = await ctx.agentTeam.createChannel({ requestId: requestId('doctor-channel-2'), workspaceId, name: 'ops', description: 'Ops work' })
    const peer = await ctx.agentTeam.addMember({ requestId: requestId('doctor-peer'), workspaceId, handle: 'watcher', description: 'Watches the ops work', presetId: 'team-member', channelRefs: [secondChannel.channel.channelRef] })
    adapter.enqueue(textResponse('Second diagnosis done.'))
    const redispatched = await ctx.agentTeam.diagnoseMember({ requestId: requestId('diagnose-2'), workspaceId, memberId: peer.status.member.memberId })
    expect(redispatched.status.member.memberId).toBe(doctorId)
    expect(redispatched.status.member.sessionId).not.toBe(dispatched.status.member.sessionId)
    const renewedAgent = ctx.agents.get(redispatched.status.member.sessionId)!
    await renewedAgent.whenIdle()
    expect(ctx.agentTeam.view({ workspaceId }).members.filter(fact => fact.memberId === doctorId)).toEqual([
      { channelRef: channel.channel.channelRef, memberId: doctorId },
      { channelRef: secondChannel.channel.channelRef, memberId: doctorId },
    ])
    const tracedAgain = await executeToolCall(ctx.tools, renewedAgent, ToolCallId('doctor-trace-2'), 'team_message',
      { action: 'start', workspace: workspaceId, channelRef: secondChannel.channel.channelRef, body: 'Ops diagnosis recorded' })
    expect(tracedAgain.isError, tracedAgain.isError ? tracedAgain.error.message : '').toBe(false)
    expect(ctx.agentTeam.view({ workspaceId }).items.some(item => item.message.body.includes('Context reset notice'))).toBe(false)
    ctx.agentTeam.validateLedger()
  })

  it('runs the five-tool pull protocol through one live Team Member', async () => {
    const { ctx, workspaceId } = await realHarness()
    const channel = await ctx.agentTeam.createChannel({ requestId: requestId('protocol-channel'), workspaceId, name: 'engineering', description: 'Engineering work' })
    const builder = await ctx.agentTeam.addMember({ requestId: requestId('protocol-builder'), workspaceId, handle: 'builder', description: 'Builds changes', presetId: 'team-member', channelRefs: [channel.channel.channelRef] })
    const reviewer = await ctx.agentTeam.addMember({ requestId: requestId('protocol-reviewer'), workspaceId, handle: 'reviewer', description: 'Reviews changes', presetId: 'team-member', channelRefs: [channel.channel.channelRef] })
    const agent = ctx.agents.get(builder.status.member.sessionId)!
    let callNumber = 0
    const call = async (name: string, args: unknown) => {
      const result = await executeToolCall(ctx.tools, agent, ToolCallId(`team-protocol-${++callNumber}`), name, args)
      expect(result.isError, `${name} ${JSON.stringify(args)}: ${result.isError ? result.error.message : 'ok'}`).toBe(false)
      expect(result.concludesTurn).toBeUndefined()
      if (result.isError) throw new Error(result.error.message)
      return result.value as Record<string, any>
    }

    const discovered = await call('team_view', {})
    expect(discovered.channels).toEqual([{ channelRef: channel.channel.channelRef, name: 'engineering' }])
    expect(discovered.members).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'human' }),
      expect.objectContaining({ memberId: builder.status.member.memberId, handle: 'builder' }),
      expect.objectContaining({ memberId: reviewer.status.member.memberId, handle: 'reviewer' }),
    ]))
    expect(discovered).not.toHaveProperty('items')
    expect(ctx.tools.getAll(agent).every(schema => !Object.hasOwn(schema.parameters.properties ?? {}, 'workspaceId'))).toBe(true)

    // team_view enumerates every top-level Thread of joined Channels, taskless
    // included, without message bodies: a Member who joined late and was never
    // mentioned can discover prior discussions and address them by ref (issue #2).
    const beforeThreads = await call('team_view', {})
    expect(beforeThreads.threads).toEqual([])
    const plainStart = await call('team_message', { action: 'start', channelRef: channel.channel.channelRef, body: 'Agent-led taskless discussion' })
    expect(plainStart).toMatchObject({ kind: 'committed' })
    const taskfulStart = await call('team_message', { action: 'start', asTask: true, channelRef: channel.channel.channelRef, body: 'Agent-led task with work' })
    expect(taskfulStart).toMatchObject({ kind: 'committed' })
    await call('team_message', { action: 'reply', threadRef: plainStart.threadRef, body: 'One follow-up reply', baseRevision: plainStart.revision })
    const threadDirectory = await call('team_view', {})
    expect(threadDirectory.threads).toHaveLength(2)
    const taskless = threadDirectory.threads.find((thread: { threadRef: string }) => thread.threadRef === plainStart.threadRef)
    expect(taskless).toMatchObject({ channelRef: channel.channel.channelRef, messageCount: 2 })
    expect(taskless.taskRef).toBeUndefined()
    const taskful = threadDirectory.threads.find((thread: { threadRef: string }) => thread.threadRef === taskfulStart.threadRef)
    expect(taskful).toMatchObject({ channelRef: channel.channel.channelRef, messageCount: 1, taskRef: taskfulStart.taskRef, status: 'todo' })
    expect(typeof taskful.taskNumber).toBe('number')
    // Directory entries stay address-book summaries: each Thread row carries
    // its bounded anchor subject (the approved output enrichment), and reply
    // bodies still never leak — only the anchor becomes the subject.
    expect(taskless.subject).toBe('Agent-led taskless discussion')
    expect(JSON.stringify(threadDirectory.threads)).not.toContain('One follow-up reply')
    // A second Member who joined after both Threads started sees them too.
    const lateJoinerAgent = ctx.agents.get(reviewer.status.member.sessionId)!
    const lateJoinerView = await executeToolCall(ctx.tools, lateJoinerAgent, ToolCallId(`team-protocol-${++callNumber}`), 'team_view', {}).then(result => {
      expect(result.isError).toBe(false)
      return result.value as Record<string, any>
    })
    expect(lateJoinerView.threads.map((thread: { threadRef: string }) => thread.threadRef)).toEqual(expect.arrayContaining([plainStart.threadRef, taskfulStart.threadRef]))
    // Threads in a Channel the Member has not joined stay invisible.
    const privateChannel = await ctx.agentTeam.createChannel({ requestId: requestId('protocol-private'), workspaceId, name: 'private', description: 'Unjoined' })
    const privateStart = await ctx.agentTeam.sendMessage({ requestId: requestId('protocol-private-start'), workspaceId, channelRef: privateChannel.channel.channelRef, body: 'Taskless discussion outside membership' })
    expect(privateStart).toMatchObject({ kind: 'committed' })
    const privateThreadRef = (privateStart as { thread: { threadRef: string } }).thread.threadRef
    const afterPrivate = await call('team_view', {})
    expect(afterPrivate.threads.some((thread: { threadRef: string }) => thread.threadRef === privateThreadRef)).toBe(false)
    expect(afterPrivate.channels.some((entry: { channelRef: string }) => entry.channelRef === privateChannel.channel.channelRef)).toBe(false)

    // team_message attachments: the tool passes absolute paths, the Host
    // validates and copies them into the cache, and the committed message
    // carries the same metadata and prompt lines as a manual upload.
    const shotPath = join(process.env.DSH_HOME!, 'protocol-shot.png')
    await writeFile(shotPath, Buffer.from('png-bytes'))
    const shotMessage = await call('team_message', { action: 'start', channelRef: channel.channel.channelRef,
      body: 'Agent-created task with a screenshot', attachments: [shotPath] })
    expect(shotMessage).toMatchObject({ kind: 'committed' })
    const shotThreadRef = (shotMessage as { threadRef: string }).threadRef
    const shotHistory = await ctx.agentTeam.threadHistory({ workspaceId, threadRef: shotThreadRef as never })
    const shotFact = shotHistory.facts.find(fact => fact.kind === 'message' && fact.message.attachments !== undefined)
    expect(shotFact).toBeDefined()
    expect(shotHistory.facts.some(fact => fact.kind === 'message' && new RegExp(`\\[attachment\\] .*attachments${sep === '/' ? '\\/' : '\\\\'}v1${sep === '/' ? '\\/' : '\\\\'}`).test(fact.message?.body ?? ''))).toBe(true)
    const rejected = await executeToolCall(ctx.tools, agent, ToolCallId(`team-protocol-bad-${++callNumber}`), 'team_message',
      { action: 'start', channelRef: channel.channel.channelRef, body: 'Never committed', attachments: ['relative/shot.png'] })
    expect(rejected.isError).toBe(true)
    expect(rejected.error?.message ?? rejected.value).toMatch(/must be absolute/)
    expect((await ctx.agentTeam.threadHistory({ workspaceId, threadRef: shotThreadRef as never })).facts.some(fact => fact.kind === 'message' && fact.message?.body === 'Never committed')).toBe(false)

    const agentStarted = await call('team_message', { action: 'start', channelRef: channel.channel.channelRef,
      body: 'Agent-created task for @human' })
    expect(agentStarted).toMatchObject({ kind: 'committed' })
    expect(ctx.agentTeam.inbox({ workspaceId })).toMatchObject({ totalDirectCount: 1,
      items: [expect.objectContaining({ directCount: 1 })] })
    expect(await call('team_thread', { action: 'unfollow', threadRef: agentStarted.threadRef })).toMatchObject({ kind: 'unfollow', following: false })
    expect(await call('team_thread', { action: 'follow', threadRef: agentStarted.threadRef })).toMatchObject({ kind: 'follow', following: true })

    const enrolled = await call('team_message', { action: 'start', channelRef: channel.channel.channelRef,
      body: 'Agent-led task for @reviewer' })
    expect(enrolled).toMatchObject({ kind: 'committed', threadRef: expect.any(String) })
    const enrolledThreadRef = (enrolled as { threadRef: string }).threadRef
    const reviewerAgent = ctx.agents.get(reviewer.status.member.sessionId)!
    const reviewerInbox = ctx.agentTeam.inboxForAgent(reviewerAgent, { workspaceId })
    expect(reviewerInbox).toMatchObject({ totalDirectCount: 1,
      items: [expect.objectContaining({ thread: expect.objectContaining({ threadRef: enrolledThreadRef }), directCount: 1 })] })
    expect(reviewerInbox.items[0]!.task).toBeUndefined()
    expect(ctx.agentTeam.attentionStatusForAgent(reviewerAgent, { workspaceId, threadRef: enrolledThreadRef as never }).attention).toBeDefined()

    const started = await ctx.agentTeam.sendMessage({ asTask: true, requestId: requestId('protocol-task'), workspaceId, channelRef: channel.channel.channelRef, body: 'Investigate the pull protocol' })
    if (started.kind !== 'committed') throw new Error(`expected committed start, received ${started.kind}`)
    const background = await ctx.agentTeam.reply({ requestId: requestId('protocol-background'), workspaceId, taskRef: started.task!.taskRef, body: 'Older context', baseRevision: started.thread.revision })
    if (background.kind !== 'committed') throw new Error(`expected committed background, received ${background.kind}`)
    const held = await ctx.agentTeam.reply({ requestId: requestId('protocol-invite'), workspaceId, taskRef: started.task!.taskRef, body: 'Builder, please investigate', baseRevision: background.thread.revision, recipients: [builder.status.member.memberId] })
    if (held.kind !== 'confirmation_required') throw new Error(`expected confirmation, received ${held.kind}`)
    const invitation = await ctx.agentTeam.reply({ requestId: requestId('protocol-invite-confirmed'), workspaceId, taskRef: started.task!.taskRef, body: 'Builder, please investigate', baseRevision: background.thread.revision, recipients: [builder.status.member.memberId], confirmationToken: held.confirmationToken })
    if (invitation.kind !== 'committed') throw new Error(`expected committed invitation, received ${invitation.kind}`)

    const inbox = await call('team_inbox', {})
    expect(inbox).toMatchObject({ totalDirectCount: 1, items: [expect.objectContaining({ taskRef: started.task!.taskRef, directCount: 1 })] })
    expect(JSON.stringify(inbox)).not.toContain('Builder, please investigate')

    const firstRead = await call('team_thread', { action: 'read', taskRef: started.task!.taskRef })
    expect(firstRead).toMatchObject({
      kind: 'read', taskRef: started.task!.taskRef, status: 'todo', resolution: 'open', following: true,
      anchor: { body: 'Investigate the pull protocol' }, claims: [],
    })
    expect(firstRead.facts).toEqual(expect.arrayContaining([
      expect.objectContaining({ body: 'Older context', unread: false }),
      expect.objectContaining({ body: 'Builder, please investigate', unread: true, direct: true }),
    ]))

    const update = await ctx.agentTeam.reply({ requestId: requestId('protocol-update'), workspaceId, taskRef: started.task!.taskRef, body: 'New evidence', baseRevision: invitation.thread.revision })
    if (update.kind !== 'committed') throw new Error(`expected committed update, received ${update.kind}`)
    expect(await call('team_message', { action: 'reply', taskRef: started.task!.taskRef, body: 'Premature reply', baseRevision: invitation.thread.revision }))
      .toMatchObject({ kind: 'unread_required', revision: update.thread.revision, unreadCount: 1 })
    await call('team_thread', { action: 'read', taskRef: started.task!.taskRef })
    expect(await call('team_message', { action: 'reply', taskRef: started.task!.taskRef, body: 'Stale reply', baseRevision: invitation.thread.revision }))
      .toMatchObject({ kind: 'stale_revision', expectedRevision: invitation.thread.revision, revision: update.thread.revision })
    const reply = await call('team_message', { action: 'reply', taskRef: started.task!.taskRef, body: 'Current reply', baseRevision: update.thread.revision })
    expect(reply).toMatchObject({ kind: 'committed', taskRef: started.task!.taskRef })

    // A reply naming an Agent who has never taken part in this Thread commits:
    // a text mention never fails the write, nothing reaches that Agent, and
    // the result reports the undelivered name — inviting a Member into an
    // existing Thread stays a Human decision. Asserted at execute/result level,
    // not only through a hand-written render fixture.
    const dropped = await call('team_message', { action: 'reply', taskRef: started.task!.taskRef, body: '@reviewer, please look', baseRevision: reply.revision })
    expect(dropped).toMatchObject({ kind: 'committed', taskRef: started.task!.taskRef, threadRef: started.thread.threadRef,
      undeliveredMentions: [reviewer.status.member.memberId] })
    expect(ctx.agentTeam.inboxForAgent(reviewerAgent, { workspaceId }).items.map(item => item.thread.threadRef)).toEqual([enrolledThreadRef])

    expect(await call('team_thread', { action: 'unfollow', taskRef: started.task!.taskRef })).toMatchObject({ following: false })
    const claim = await call('team_claim', { action: 'claim', taskRef: started.task!.taskRef, direction: 'implementation', baseRevision: dropped.revision })
    // A committed Claim mutation returns the authoritative affected Claim;
    // the structured claims archive and Task status stay real (compat) —
    // the render is what omits the archive, never the structured value.
    expect(claim).toMatchObject({ kind: 'committed', action: 'claim', threadRef: started.thread.threadRef, status: 'in_progress',
      claim: expect.objectContaining({ owner: builder.status.member.memberId, direction: 'implementation', state: 'active' }),
      claims: [expect.objectContaining({ owner: builder.status.member.memberId, direction: 'implementation', state: 'active' })] })
    expect(await call('team_thread', { action: 'status', taskRef: started.task!.taskRef })).toMatchObject({ following: true })
    expect(await call('team_claim', { action: 'list', taskRef: started.task!.taskRef })).toMatchObject({ kind: 'listed', claims: [expect.objectContaining({ direction: 'implementation' })] })
    const done = await call('team_claim', { action: 'done', taskRef: started.task!.taskRef, claimRef: claim.claim.claimRef, baseRevision: claim.revision })
    expect(done).toMatchObject({ kind: 'committed', action: 'done', status: 'in_review', claim: expect.objectContaining({ state: 'done' }),
      claims: [expect.objectContaining({ direction: 'implementation', state: 'done' })] })
    const secondClaim = await call('team_claim', { action: 'claim', taskRef: started.task!.taskRef, direction: 'follow-up', baseRevision: done.revision })
    const released = await call('team_claim', { action: 'release', taskRef: started.task!.taskRef, claimRef: secondClaim.claim.claimRef, baseRevision: secondClaim.revision })
    expect(released).toMatchObject({ kind: 'committed', action: 'release', claim: expect.objectContaining({ direction: 'follow-up', state: 'released' }),
      claims: [expect.objectContaining({ direction: 'implementation', state: 'done' }), expect.objectContaining({ direction: 'follow-up', state: 'released' })] })

    const humanReadAfterClaims = await ctx.agentTeam.readThread({ requestId: requestId('protocol-human-read-after-claims'), workspaceId,
      taskRef: started.task!.taskRef })
    const unreadAfterClaims = await ctx.agentTeam.reply({ requestId: requestId('protocol-history-unread'), workspaceId,
      taskRef: started.task!.taskRef, body: 'Unread during history', baseRevision: humanReadAfterClaims.thread.revision })
    if (unreadAfterClaims.kind !== 'committed') throw new Error(`expected committed history update, received ${unreadAfterClaims.kind}`)
    const history = await call('team_thread', { action: 'history', taskRef: started.task!.taskRef, limit: 2 })
    expect(history).toMatchObject({ kind: 'history', anchor: { body: 'Investigate the pull protocol' }, claims: expect.arrayContaining([expect.objectContaining({ direction: 'implementation' })]) })
    expect(typeof history.cursor).toBe('number')
    expect(await call('team_inbox', {})).toMatchObject({ totalUnreadCount: 1, items: [expect.objectContaining({ taskRef: started.task!.taskRef })] })
    expect(await call('team_message', { action: 'reply', taskRef: started.task!.taskRef, body: 'History did not read', baseRevision: unreadAfterClaims.thread.revision }))
      .toMatchObject({ kind: 'unread_required', unreadCount: 1 })
    await call('team_thread', { action: 'read', taskRef: started.task!.taskRef })
    expect(await call('team_inbox', {})).toMatchObject({ totalUnreadCount: 0, items: [] })
  })

  it('delivers a direct message through the tool and injects it into the live recipient session', async () => {
    const adapter = new ScriptedAdapter()
    const { ctx, workspaceId } = await realHarness(adapter)
    const channel = await ctx.agentTeam.createChannel({ requestId: requestId('dm-channel'), workspaceId, name: 'engineering', description: 'Engineering work' })
    const builder = await ctx.agentTeam.addMember({ requestId: requestId('dm-builder'), workspaceId, handle: 'builder', description: 'Builds changes', presetId: 'team-member', channelRefs: [channel.channel.channelRef] })
    const reviewer = await ctx.agentTeam.addMember({ requestId: requestId('dm-reviewer'), workspaceId, handle: 'reviewer', description: 'Reviews changes', presetId: 'team-member', channelRefs: [channel.channel.channelRef] })
    const sender = ctx.agents.get(builder.status.member.sessionId)!
    const recipient = ctx.agents.get(reviewer.status.member.sessionId)!
    let callNumber = 0
    const call = async (name: string, args: unknown) => {
      const result = await executeToolCall(ctx.tools, sender, ToolCallId(`team-dm-${++callNumber}`), name, args)
      expect(result.isError).toBe(false)
      if (result.isError) throw new Error(result.error.message)
      return result.value as Record<string, any>
    }

    // The recipient's model answers briefly; the DM relay is one user turn.
    const sent = await call('team_message', { action: 'dm', memberRef: reviewer.status.member.memberId, body: 'quick check: is the build green?' })
    expect(sent).toMatchObject({ kind: 'dm-sent', recipientMemberId: reviewer.status.member.memberId, recipientHandle: 'reviewer', delivered: true })

    // The injected relay carries the DM body, the sender attribution, and the
    // plugin relay source; it is durable in the recipient's session log.
    adapter.enqueue(textResponse('Build is green.'))
    await waitForIdle(ctx, recipient)
    const relay = recipient.session.ownEvents().findLast(event => event.type === 'user/message'
      && (event.data as { source?: { form?: string } }).source?.form === 'relay')
    expect(relay).toBeDefined()
    const relayData = relay!.data as { content: Array<{ type: string; text: string }>; source: { kind: string; form: string } }
    expect(relayData.source).toMatchObject({ kind: AGENT_TEAM_PLUGIN_ID, form: 'relay' })
    expect(relayData.content[0]!.text).toContain('Direct message from @builder')
    expect(relayData.content[0]!.text).toContain('quick check: is the build green?')

    // Audit-only: no Thread or Message appears in the Channel, and neither
    // Member's Inbox gains unread work from the DM.
    const view = ctx.agentTeam.view({ workspaceId })
    expect(view.threads).toHaveLength(0)
    expect(view.items).toHaveLength(0)
    expect(ctx.agentTeam.inboxForAgent(recipient, { workspaceId })).toEqual({ humanMemberId: AGENT_TEAM_HUMAN_MEMBER_ID, items: [], recent: [], totalUnreadCount: 0, totalDirectCount: 0 })
    expect(() => ctx.agentTeam.validateLedger()).not.toThrow()

    // A second DM carries the bounded adjacent context of the first exchange:
    // the context line cites the prior DM's body, never the one being sent.
    // Direction is from the reader's perspective: the cited DM came from the
    // other Member (the sender), so the reviewer reads (them → you).
    const second = await call('team_message', { action: 'dm', memberRef: reviewer.status.member.memberId, body: 'still green?' })
    expect(second).toMatchObject({ kind: 'dm-sent', delivered: true })
    adapter.enqueue(textResponse('Still green.'))
    await waitForIdle(ctx, recipient)
    const relays = recipient.session.ownEvents().filter(event => event.type === 'user/message'
      && (event.data as { source?: { form?: string } }).source?.form === 'relay')
    expect(relays).toHaveLength(2)
    const secondText = (relays[1]!.data as { content: Array<{ type: string; text: string }> }).content[0]!.text
    expect(secondText).toContain('most recent prior DM')
    expect(secondText).toMatch(/\(them → you, at [^)]+\+08:00\) quick check: is the build green\?/)
    expect(secondText.slice(secondText.indexOf('[most recent prior DM'))).not.toContain('still green?')

    // A reply DM in the mirror direction: the builder now reads the reviewer's
    // prior DM, which the reader received from the other Member — but the
    // latest prior exchange from the reader's own side is the builder's own
    // 'still green?', so the reader (builder) reads (you → them).
    adapter.enqueue(textResponse('Thanks.'))
    const replyFromReviewer = await executeToolCall(ctx.tools, recipient, ToolCallId(`team-dm-mirror-${++callNumber}`), 'team_message',
      { action: 'dm', memberRef: builder.status.member.memberId, body: 'yes, all green' })
    expect(replyFromReviewer.isError).toBe(false)
    adapter.enqueue(textResponse('Noted.'))
    await waitForIdle(ctx, sender)
    const senderRelays = sender.session.ownEvents().filter(event => event.type === 'user/message'
      && (event.data as { source?: { form?: string } }).source?.form === 'relay')
    expect(senderRelays).toHaveLength(1)
    const mirrorText = (senderRelays[0]!.data as { content: Array<{ type: string; text: string }> }).content[0]!.text
    expect(mirrorText).toMatch(/\(you → them, at [^)]+\+08:00\) still green\?/)

    // Parameter matrix: human recipients, unknown Members, and stray fields.
    const bad = await executeToolCall(ctx.tools, sender, ToolCallId(`team-dm-bad-${++callNumber}`), 'team_message',
      { action: 'dm', memberRef: AGENT_TEAM_HUMAN_MEMBER_ID, body: 'hi' })
    expect(bad.isError).toBe(true)
    expect(bad.error?.message ?? '').toMatch(/Agent Member/)
    const unknown = await executeToolCall(ctx.tools, sender, ToolCallId(`team-dm-unknown-${++callNumber}`), 'team_message',
      { action: 'dm', memberRef: 'member:nobody', body: 'hi' })
    expect(unknown.isError).toBe(true)
    const stray = await executeToolCall(ctx.tools, sender, ToolCallId(`team-dm-stray-${++callNumber}`), 'team_message',
      { action: 'dm', memberRef: reviewer.status.member.memberId, body: 'hi', channelRef: channel.channel.channelRef })
    expect(stray.isError).toBe(true)
    expect(stray.error?.message ?? '').toMatch(/does not accept/)

    // A suspended peer is not a sendable target: the ledger rejects the send
    // outright (nothing is recorded), which is the pre-delivery guard.
    await ctx.agentTeam.suspendMember({ requestId: requestId('dm-suspend'), memberId: reviewer.status.member.memberId })
    const suspended = await executeToolCall(ctx.tools, sender, ToolCallId(`team-dm-suspended-${++callNumber}`), 'team_message',
      { action: 'dm', memberRef: reviewer.status.member.memberId, body: 'are you back?' })
    expect(suspended.isError).toBe(true)
    expect(suspended.error?.message ?? '').toMatch(/suspended/)
    expect(() => ctx.agentTeam.validateLedger()).not.toThrow()

    // Missing live session: an enabled Member whose handle is gone records
    // the DM durably but surfaces the structured delivery error to the sender.
    await ctx.agentTeam.resumeMember({ requestId: requestId('dm-resume'), memberId: reviewer.status.member.memberId })
    ctx.agentTeam['handles'].delete(reviewer.status.member.memberId)
    await expect(ctx.agentTeam.dmForAgent(sender, { requestId: requestId('dm-undelivered'), workspaceId,
      recipientMemberId: reviewer.status.member.memberId, body: 'are you back?' })).rejects.toMatchObject({ name: 'AgentTeamDmDeliveryError', recipientHandle: 'reviewer' })
    expect(() => ctx.agentTeam.validateLedger()).not.toThrow()
  })

  it('injects one durable clock snapshot at turn start and stays quiet within the refresh interval', async () => {
    const adapter = new ScriptedAdapter()
    const { ctx, workspaceId } = await realHarness(adapter)
    const channel = await ctx.agentTeam.createChannel({ requestId: requestId('clock-channel'), workspaceId, name: 'engineering', description: 'Engineering work' })
    const builder = await ctx.agentTeam.addMember({ requestId: requestId('clock-builder'), workspaceId, handle: 'builder', description: 'Builds changes', presetId: 'team-member', channelRefs: [channel.channel.channelRef] })
    const agent = ctx.agents.get(builder.status.member.sessionId)!
    const started = await ctx.agentTeam.sendMessage({ asTask: true, requestId: requestId('clock-start'), workspaceId, channelRef: channel.channel.channelRef,
      body: 'Drive the clock', recipients: [builder.status.member.memberId] })
    if (started.kind !== 'committed') throw new Error(`expected committed start, received ${started.kind}`)

    // One real, tool-dense Member turn from the direct-mention wake: two
    // tool steps, then the closing text. The turn's first step appends one
    // durable clock snapshot; the quick follow-up steps fall inside the
    // default refresh interval and stay quiet, so the whole turn produces
    // exactly one snapshot line.
    adapter.enqueue(toolCallResponse('clock-tool-1', 'team_view', {}))
    adapter.enqueue(toolCallResponse('clock-tool-2', 'team_inbox', {}))
    adapter.enqueue(textResponse('Clock observed.'))
    await waitForIdle(ctx, agent)
    expect(adapter.workRequests).toHaveLength(3)
    const first = JSON.stringify(adapter.requests[0]!.messages)
    // The snapshot is model-visible inside the turn's first request.
    expect(first).toContain('Team clock sampled while preparing turn ')
    expect(first).toContain('Team collaboration timestamps use UTC+8.')
    const last = JSON.stringify(adapter.requests[2]!.messages)
    // The closing step still carries the turn's single snapshot in history.
    const lastSnapshots = adapter.requests[2]!.messages.filter(message =>
      (message as { source?: { kind?: string } }).source?.kind === 'wowyuarm-agent-team-member-time-context')
    expect(lastSnapshots).toHaveLength(1)
    expect(last).toContain('Team clock sampled while preparing turn ')
    const snapshots = agent.session.ownEvents().filter(event => event.type === 'user/message'
      && (event.data as { source?: { kind?: string; form?: string } }).source?.kind === 'wowyuarm-agent-team-member-time-context')
    expect(snapshots).toHaveLength(1)
    const data = snapshots[0]!.data as { content: Array<{ type: string; text: string }>; source: { kind: string; form: string; sections?: unknown[] } }
    expect(data.source.form).toBe('snapshot')
    // ContextFormed snapshot messages must carry sections.
    expect(Array.isArray(data.source.sections)).toBe(true)
    const text = data.content[0]!.text
    expect(text).toContain('Team clock sampled while preparing turn ')
    expect(text).toMatch(/Elapsed since the preceding model-visible event: (unavailable|[0-9dhms ]+)\./)
    expect(text).toMatch(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+08:00/)
    // Absolute instants only: no relative time vocabulary.
    expect(text).not.toContain(' ago')
    expect(() => ctx.agentTeam.validateLedger()).not.toThrow()
  })

  it('returns a rejected Team result to the next model step without ending the turn', async () => {
    const adapter = new ScriptedAdapter()
    const { ctx, workspaceId } = await realHarness(adapter)
    const channel = await ctx.agentTeam.createChannel({ requestId: requestId('loop-channel'), workspaceId, name: 'engineering', description: 'Engineering work' })
    const builder = await ctx.agentTeam.addMember({ requestId: requestId('loop-builder'), workspaceId, handle: 'builder', description: 'Builds changes', presetId: 'team-member', channelRefs: [channel.channel.channelRef] })
    const agent = ctx.agents.get(builder.status.member.sessionId)!
    const started = await ctx.agentTeam.sendMessage({ asTask: true, requestId: requestId('loop-start'), workspaceId, channelRef: channel.channel.channelRef, body: 'Investigate the rejection flow' })
    if (started.kind !== 'committed') throw new Error(`expected committed start, received ${started.kind}`)
    await ctx.agentTeam.changeAttentionForAgent(agent, { requestId: requestId('loop-follow'), workspaceId,
      taskRef: started.task!.taskRef, action: 'follow' })
    const firstRead = await ctx.agentTeam.readThreadForAgent(agent, { requestId: requestId('loop-read'), workspaceId,
      taskRef: started.task!.taskRef })
    const update = await ctx.agentTeam.reply({ requestId: requestId('loop-update'), workspaceId,
      taskRef: started.task!.taskRef, body: 'Newer context arrived @builder', baseRevision: firstRead.thread.revision })
    if (update.kind !== 'committed') throw new Error(`expected committed update, received ${update.kind}`)

    adapter.enqueue(toolCallResponse('model-team-view', 'team_view', {}))
    adapter.enqueue(toolCallResponse('model-team-rejected', 'team_message', { action: 'reply',
      taskRef: started.task!.taskRef, body: 'Premature reply', baseRevision: update.thread.revision }))
    adapter.enqueue(textResponse('I will read the Thread before replying.'))

    // The committed Human update names the Member, and that Direct marker
    // wakes them point-to-point; the wake carries the model steps under test.
    const idle = waitForIdle(ctx, agent)
    await idle

    expect(adapter.workRequests).toHaveLength(3)
    const afterRejection = JSON.stringify(adapter.requests[2]!.messages)
    expect(afterRejection).toContain(started.task!.taskRef)
    expect(afterRejection).toContain('unread_required')
    const results = agent.session.ownEvents().filter(event => event.type === 'tool/result')
    // team_view, the rejected team_message step, and the closing
    // team_set_status declaration each record one tool result.
    expect(results).toHaveLength(3)
    // 0.1.7 carries the outcome on the message, not inside a tool-result block.
    expect(results.map(result => (result.data.message as { isError?: boolean }).isError)).toEqual([false, false, false])
  })

  it('coalesces updates and delivers a running Member hint only at the next step boundary', async () => {
    const adapter = new GatedAdapter()
    const { ctx, workspaceId } = await realHarness(adapter)
    const channel = await ctx.agentTeam.createChannel({ requestId: requestId('safe-channel'), workspaceId, name: 'engineering', description: 'Engineering work' })
    const builder = await ctx.agentTeam.addMember({ requestId: requestId('safe-builder'), workspaceId, handle: 'builder', description: 'Builds changes', presetId: 'team-member', channelRefs: [channel.channel.channelRef] })
    const agent = ctx.agents.get(builder.status.member.sessionId)!
    const started = await ctx.agentTeam.sendMessage({ asTask: true, requestId: requestId('safe-task'), workspaceId, channelRef: channel.channel.channelRef, body: 'Investigate safe delivery' })
    if (started.kind !== 'committed') throw new Error(`expected committed start, received ${started.kind}`)
    await ctx.agentTeam.changeAttentionForAgent(agent, { requestId: requestId('safe-follow'), workspaceId, taskRef: started.task!.taskRef, action: 'follow' })
    let revision = (await ctx.agentTeam.readThread({ requestId: requestId('safe-human-read'), workspaceId, taskRef: started.task!.taskRef })).thread.revision
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'Start ordinary project work.' }], source: { kind: 'user' } }))
    await adapter.started.promise

    // The updates name the Member: waking is point-to-point, so an addressed
    // reply is what reaches a running Member — as one coalesced hint at the
    // next step boundary, never as two mid-turn injections.
    const first = await ctx.agentTeam.reply({ requestId: requestId('safe-update-1'), workspaceId, taskRef: started.task!.taskRef, body: 'First hidden update @builder', baseRevision: revision })
    if (first.kind !== 'committed') throw new Error(`expected committed reply, received ${first.kind}`)
    revision = first.thread.revision
    const second = await ctx.agentTeam.reply({ requestId: requestId('safe-update-2'), workspaceId, taskRef: started.task!.taskRef, body: 'Second hidden update @builder', baseRevision: revision })
    if (second.kind !== 'committed') throw new Error(`expected committed reply, received ${second.kind}`)
    expect(adapter.requests).toHaveLength(1)
    adapter.enqueue(textResponse('I will triage Team Inbox next.'))
    adapter.release.resolve()
    await agent.whenIdle()

    expect(adapter.requests).toHaveLength(2)
    const safeBoundaryRequest = JSON.stringify(adapter.requests[1]!.messages)
    expect(safeBoundaryRequest).toContain('Team Inbox has unread work')
    expect(safeBoundaryRequest).toContain(started.task!.taskRef)
    // Both updates are addressed, so each renders as its own Direct mention
    // inside the one coalesced hint — never as two hints.
    expect(safeBoundaryRequest.match(/Direct Team mention/g)).toHaveLength(2)
    expect(safeBoundaryRequest).toContain('First hidden update')
    expect(safeBoundaryRequest).toContain('Second hidden update')
    const hints = agent.session.ownEvents().filter(event => event.type === 'user/message'
      && JSON.stringify(event.data).includes('Team Inbox has unread work'))
    expect(hints).toHaveLength(1)
  })

  it('wakes an idle Member with a direct mention body and source', async () => {
    const adapter = new ScriptedAdapter()
    const { ctx, workspaceId } = await realHarness(adapter)
    const channel = await ctx.agentTeam.createChannel({ requestId: requestId('top-level-wake-channel'), workspaceId, name: 'engineering', description: 'Engineering work' })
    const builder = await ctx.agentTeam.addMember({ requestId: requestId('top-level-wake-builder'), workspaceId, handle: 'builder', description: 'Builds changes', presetId: 'team-member', channelRefs: [channel.channel.channelRef] })
    const agent = ctx.agents.get(builder.status.member.sessionId)!
    const committed = await ctx.agentTeam.sendMessage({ asTask: true, requestId: requestId('top-level-wake'), workspaceId, channelRef: channel.channel.channelRef,
      body: 'Please investigate the top-level wake path', recipients: [builder.status.member.memberId] })
    expect(committed.kind).toBe('committed')
    expect(adapter.requests).toHaveLength(0)

    adapter.enqueue(textResponse('I will inspect the mentioned Task.'))
    if (committed.kind !== 'committed') throw new Error(`expected committed top-level mention, received ${committed.kind}`)
    expect(ctx.agentTeam.inboxForAgent(agent, { workspaceId })).toMatchObject({ totalUnreadCount: 1, totalDirectCount: 1,
      items: [expect.objectContaining({ task: expect.objectContaining({ taskRef: committed.task!.taskRef }), directCount: 1 })] })
    await agent.whenIdle()
    expect(adapter.workRequests).toHaveLength(1)
    const request = JSON.stringify(adapter.workRequests[0]!.messages)
    expect(request).toContain('Direct Team mention')
    expect(request).toContain('Please investigate the top-level wake path')
    // The rendered sender line, not the 'member:human' ids elsewhere in the request.
    expect(request).toContain('From: human')
    expect(request).toContain(committed.task!.taskRef)
    // The notification states the absolute commit instant in UTC+8.
    expect(request).toContain('Occurred at: ')
    expect(request).toMatch(/Occurred at: \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+08:00/)
  })

  it('force-stops the running executor the moment the Human edits the instruction it already read', async () => {
    // Call 1 performs the durable read (the watermark passes the instruction);
    // call 2 is the gated work turn that the edit must interrupt mid-flight.
    const adapter = new GatedAdapter(2, { abruptRelease: true })
    const { ctx, workspaceId } = await realHarness(adapter)
    const channel = await ctx.agentTeam.createChannel({ requestId: requestId('edit-stop-channel'), workspaceId, name: 'engineering', description: 'Engineering work' })
    const builder = await ctx.agentTeam.addMember({ requestId: requestId('edit-stop-builder'), workspaceId, handle: 'builder', description: 'Builds changes', presetId: 'team-member', channelRefs: [channel.channel.channelRef] })
    const agent = ctx.agents.get(builder.status.member.sessionId)!
    const memberId = builder.status.member.memberId
    const committed = await ctx.agentTeam.sendMessage({ asTask: false, requestId: requestId('edit-stop-send'), workspaceId, channelRef: channel.channel.channelRef, body: 'Please investigate the export path @builder' })
    if (committed.kind !== 'committed') throw new Error(`expected committed send, received ${committed.kind}`)
    adapter.enqueue(toolCallResponse('edit-stop-read', 'team_thread', { action: 'read', threadRef: committed.thread.threadRef }))
    await adapter.started.promise

    const edited = await ctx.agentTeam.editMessage({ requestId: requestId('edit-stop-edit'), workspaceId, messageRef: committed.message.messageRef, body: 'Edited instruction: investigate the import path' })
    expect(edited).toMatchObject({ kind: 'committed', stoppedMembers: [memberId] })
    // The stop aborts the active turn: the gated model round never completes,
    // and the member leaves its running state without producing work for the
    // stale instruction.
    adapter.release.resolve()
    await agent.whenIdle()
    expect(JSON.stringify(agent.session.ownEvents())).not.toContain('Initial work finished.')

    // The commit re-delivers the corrected instruction: the member wakes again
    // and its next turn shows the edited body, not the withdrawn one.
    adapter.enqueue(textResponse('On it — import path it is.'))
    await vi.waitFor(() => {
      expect(adapter.requests.slice(2).some(request => JSON.stringify(request.messages).includes('Edited instruction: investigate the import path'))).toBe(true)
    })
    await agent.whenIdle()

    // An idempotent retry answers without stopping anything a second time.
    const retry = await ctx.agentTeam.editMessage({ requestId: requestId('edit-stop-edit'), workspaceId, messageRef: committed.message.messageRef, body: 'Edited instruction: investigate the import path' })
    expect(retry).toMatchObject({ kind: 'committed', stoppedMembers: [] })
  })

  it('force-stops the running executor on recall, tells it plainly, and lets its queued work continue', async () => {
    const adapter = new GatedAdapter(2, { abruptRelease: true })
    const { ctx, workspaceId } = await realHarness(adapter)
    const channel = await ctx.agentTeam.createChannel({ requestId: requestId('recall-stop-channel'), workspaceId, name: 'engineering', description: 'Engineering work' })
    const builder = await ctx.agentTeam.addMember({ requestId: requestId('recall-stop-builder'), workspaceId, handle: 'builder', description: 'Builds changes', presetId: 'team-member', channelRefs: [channel.channel.channelRef] })
    const agent = ctx.agents.get(builder.status.member.sessionId)!
    const memberId = builder.status.member.memberId
    const committed = await ctx.agentTeam.sendMessage({ asTask: false, requestId: requestId('recall-stop-send'), workspaceId, channelRef: channel.channel.channelRef, body: 'Please deploy the staging build @builder' })
    if (committed.kind !== 'committed') throw new Error(`expected committed send, received ${committed.kind}`)
    adapter.enqueue(toolCallResponse('recall-stop-read', 'team_thread', { action: 'read', threadRef: committed.thread.threadRef }))
    await adapter.started.promise

    // A second instruction joins the queue while the first one runs: the
    // recall must stop only the first, leaving this one in effect.
    const second = await ctx.agentTeam.sendMessage({ asTask: false, requestId: requestId('recall-stop-second'), workspaceId, channelRef: channel.channel.channelRef, body: 'Second instruction: file the incident report @builder' })
    expect(second.kind).toBe('committed')

    const recalled = await ctx.agentTeam.recallMessage({ requestId: requestId('recall-stop-recall'), workspaceId, messageRef: committed.message.messageRef, mode: 'retracted' })
    expect(recalled).toMatchObject({ kind: 'committed', stoppedMembers: [memberId], message: { recalledAt: expect.any(String) } })
    adapter.release.resolve()
    await agent.whenIdle()
    expect(JSON.stringify(agent.session.ownEvents())).not.toContain('Initial work finished.')

    // The withdrawal notice is plain language, and the queued second
    // instruction rides the same continuation instead of dying with the recall.
    adapter.enqueue(textResponse('Understood — filing the report now.'))
    await vi.waitFor(() => {
      const continuation = adapter.requests.slice(2).map(request => JSON.stringify(request.messages)).join('\n')
      expect(continuation).toContain('withdrawn the instruction')
      expect(continuation).toContain('Second instruction: file the incident report')
    })
    await agent.whenIdle()
  })

  it('delivers an agent-created top-level mention to the mentioned Member', async () => {
    const adapter = new ScriptedAdapter()
    const { ctx, workspaceId } = await realHarness(adapter)
    const channel = await ctx.agentTeam.createChannel({ requestId: requestId('peer-channel'), workspaceId, name: 'engineering', description: 'Engineering work' })
    const starter = await ctx.agentTeam.addMember({ requestId: requestId('peer-starter'), workspaceId, handle: 'starter', description: 'Starts work', presetId: 'team-member', channelRefs: [channel.channel.channelRef] })
    const peer = await ctx.agentTeam.addMember({ requestId: requestId('peer-peer'), workspaceId, handle: 'peer', description: 'Peers in', presetId: 'team-member', channelRefs: [channel.channel.channelRef] })
    const starterAgent = ctx.agents.get(starter.status.member.sessionId)!
    const peerAgent = ctx.agents.get(peer.status.member.sessionId)!
    let callNumber = 0
    const call = async (name: string, args: unknown) => {
      const result = await executeToolCall(ctx.tools, starterAgent, ToolCallId(`peer-mention-${++callNumber}`), name, args)
      if (result.isError) throw new Error(result.error.message)
      return result.value as Record<string, any>
    }

    const started = await call('team_message', { action: 'start', channelRef: channel.channel.channelRef,
      body: '@peer please verify the export path' })
    expect(started).toMatchObject({ kind: 'committed' })

    expect(ctx.agentTeam.inboxForAgent(peerAgent, { workspaceId })).toMatchObject({ totalUnreadCount: 1, totalDirectCount: 1,
      items: [expect.objectContaining({ thread: expect.objectContaining({ threadRef: started.threadRef }), directCount: 1 })] })
    expect(ctx.agentTeam.inboxForAgent(peerAgent, { workspaceId }).items[0]!.task).toBeUndefined()

    adapter.enqueue(textResponse('I will verify the export path.'))
    await peerAgent.whenIdle()
    expect(adapter.workRequests).toHaveLength(1)
    const request = JSON.stringify(adapter.workRequests[0]!.messages)
    expect(request).toContain('Direct Team mention')
    expect(request).toContain('@peer please verify the export path')
    expect(request).toContain('starter')
    expect(request).toContain(started.threadRef)
    expect(request).not.toContain('Task undefined')
    expect(request).toContain('relevant workspace and threadRef')
    expect(request).toMatch(/Occurred at: \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+08:00/)
  })

  it('bounds automatic direct context while retaining omitted Messages in durable Inbox', async () => {
    const adapter = new GatedAdapter()
    const { ctx, workspaceId } = await realHarness(adapter)
    const channel = await ctx.agentTeam.createChannel({ requestId: requestId('bounded-channel'), workspaceId,
      name: 'engineering', description: 'Engineering work' })
    const builder = await ctx.agentTeam.addMember({ requestId: requestId('bounded-builder'), workspaceId, handle: 'builder',
      description: 'Builds changes', presetId: 'team-member', channelRefs: [channel.channel.channelRef] })
    const agent = ctx.agents.get(builder.status.member.sessionId)!
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'Continue current project work.' }], source: { kind: 'user' } }))
    await adapter.started.promise

    const started = []
    for (let index = 1; index <= 5; index++) {
      const body = `${`x${index}`.repeat(4_500)}\nDIRECT-END-${index}`
      const result = await ctx.agentTeam.sendMessage({ asTask: true, requestId: requestId(`bounded-direct-${index}`), workspaceId,
        channelRef: channel.channel.channelRef, body, recipients: [builder.status.member.memberId] })
      if (result.kind !== 'committed') throw new Error(`expected committed direct Message, received ${result.kind}`)
      started.push(result)
    }
    expect(ctx.agentTeam.inboxForAgent(agent, { workspaceId })).toMatchObject({ totalUnreadCount: 5, totalDirectCount: 5 })

    adapter.enqueue(textResponse('I will inspect the routed Team work.'))
    adapter.release.resolve()
    await agent.whenIdle()
    const request = JSON.stringify(adapter.requests[1]!.messages)
    expect(request).toContain('More unread work remains in team_inbox')
    expect(request).not.toContain('DIRECT-END-5')

    const omitted = await ctx.agentTeam.readThreadForAgent(agent, { requestId: requestId('bounded-read-omitted'), workspaceId,
      taskRef: started[4]!.task!.taskRef })
    expect(omitted.facts).toEqual(expect.arrayContaining([
      expect.objectContaining({ direct: true, fact: expect.objectContaining({ kind: 'message', message: expect.objectContaining({ body: expect.stringContaining('DIRECT-END-5') }) }) }),
    ]))
  })

  it('supersedes earlier Host recurring notices and renders only the newest of each kind in the hint', async () => {
    const adapter = new GatedAdapter()
    const { ctx, workspaceId } = await realHarness(adapter)
    const channel = await ctx.agentTeam.createChannel({ requestId: requestId('supersede-channel'), workspaceId,
      name: 'engineering', description: 'Engineering work' })
    const builder = await ctx.agentTeam.addMember({ requestId: requestId('supersede-builder'), workspaceId, handle: 'builder',
      description: 'Builds changes', presetId: 'team-member', channelRefs: [channel.channel.channelRef] })
    const agent = ctx.agents.get(builder.status.member.sessionId)!
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'Continue current project work.' }], source: { kind: 'user' } }))
    await adapter.started.promise

    const send = async (tag: string, body: string): Promise<void> => {
      const result = await ctx.agentTeam.sendMessage({ requestId: requestId(`supersede-${tag}`), workspaceId,
        channelRef: channel.channel.channelRef, body, recipients: [builder.status.member.memberId] })
      if (result.kind !== 'committed') throw new Error(`expected committed Message, received ${result.kind}`)
    }
    const nudge = (subject: string): string => `${continuationNudgeText({ leaderHandle: 'builder' })}\n${subject}`
    const resetNotice = (token: string): string => `Context reset notice: my Session was just reset by the Human, and I am starting from an empty context. (${token})`
    // Two superseded deliveries, then each kind's newest, then one ordinary
    // direct mention: the coalesced hint must carry only the current state.
    await send('nudge-old', nudge('STALE-NUDGE-TASK'))
    await send('reset-old', resetNotice('STALE-RESET-TOKEN'))
    await send('nudge-new', nudge('CURRENT-NUDGE-TASK'))
    await send('reset-new', resetNotice('CURRENT-RESET-TOKEN'))
    await send('mention', 'Please review the surviving mention')

    adapter.enqueue(textResponse('I will triage the bounded notices.'))
    adapter.release.resolve()
    await agent.whenIdle()
    const request = JSON.stringify(adapter.requests[1]!.messages)
    expect(request).toContain('Direct Team mention')
    expect(request).toContain('Please review the surviving mention')
    expect(request).toContain('CURRENT-NUDGE-TASK')
    expect(request).toContain(CONTINUATION_NUDGE_MARKER)
    expect(request).toContain('CURRENT-RESET-TOKEN')
    expect(request).not.toContain('STALE-NUDGE-TASK')
    expect(request).not.toContain('STALE-RESET-TOKEN')
    expect(request).toContain('Superseded Team notices are omitted from this context')
    expect(request).toContain('1 earlier continuation check')
    expect(request).toContain('1 earlier context-reset notice')
    // The superseded Messages stay durable Inbox facts, only the bounded
    // notification context drops them.
    expect(ctx.agentTeam.inboxForAgent(agent, { workspaceId })).toMatchObject({ totalUnreadCount: 5, totalDirectCount: 5 })
  })

  it('wakes an affected Member with a Task close and released Claim summary', async () => {
    const adapter = new ScriptedAdapter()
    const { ctx, workspaceId } = await realHarness(adapter)
    const channel = await ctx.agentTeam.createChannel({ requestId: requestId('task-update-channel'), workspaceId, name: 'engineering', description: 'Engineering work' })
    const builder = await ctx.agentTeam.addMember({ requestId: requestId('task-update-builder'), workspaceId, handle: 'builder', description: 'Builds changes', presetId: 'team-member', channelRefs: [channel.channel.channelRef] })
    const agent = ctx.agents.get(builder.status.member.sessionId)!
    const started = await ctx.agentTeam.sendMessage({ asTask: true, requestId: requestId('task-update-start'), workspaceId,
      channelRef: channel.channel.channelRef, body: 'Prepare a close notification test' })
    if (started.kind !== 'committed') throw new Error(`expected committed start, received ${started.kind}`)
    await ctx.agentTeam.changeAttentionForAgent(agent, { requestId: requestId('task-update-follow'), workspaceId,
      taskRef: started.task!.taskRef, action: 'follow' })
    const initialRead = await ctx.agentTeam.readThreadForAgent(agent, { requestId: requestId('task-update-agent-read'), workspaceId,
      taskRef: started.task!.taskRef })
    const claim = await ctx.agentTeam.changeClaimForAgent(agent, { requestId: requestId('task-update-claim'), workspaceId,
      taskRef: started.task!.taskRef, action: 'claim', direction: 'browser verification', baseRevision: initialRead.thread.revision })
    expect(claim).toMatchObject({ kind: 'committed', claim: { state: 'active' } })
    if (claim.kind !== 'committed') throw new Error(`expected committed Claim, received ${claim.kind}`)
    const humanRead = await ctx.agentTeam.readThread({ requestId: requestId('task-update-human-read'), workspaceId,
      taskRef: started.task!.taskRef })

    adapter.enqueue(textResponse('I will stop work on the closed Task.'))
    const closed = await ctx.agentTeam.changeTask({ requestId: requestId('task-update-close'), workspaceId,
      taskRef: started.task!.taskRef, action: 'close', baseRevision: humanRead.thread.revision })
    expect(closed).toMatchObject({ kind: 'committed', task: { resolution: 'closed' }, claims: [
      expect.objectContaining({ claimRef: claim.claim.claimRef, state: 'released' }),
    ] })
    await agent.whenIdle()

    expect(adapter.workRequests).toHaveLength(1)
    const request = JSON.stringify(adapter.workRequests[0]!.messages)
    expect(request).toContain('Team Task update')
    expect(request).toContain(`human close Task ${started.task!.taskRef}`)
    expect(request).toContain(claim.claim.claimRef)
    expect(request).toContain('Released Claims')
  })

  it('leaves unaddressed Thread chatter unread until the next direct delivery, which then omits its body', async () => {
    const adapter = new ScriptedAdapter()
    const { ctx, workspaceId } = await realHarness(adapter)
    const channel = await ctx.agentTeam.createChannel({ requestId: requestId('wake-channel'), workspaceId, name: 'engineering', description: 'Engineering work' })
    const builder = await ctx.agentTeam.addMember({ requestId: requestId('wake-builder'), workspaceId, handle: 'builder', description: 'Builds changes', presetId: 'team-member', channelRefs: [channel.channel.channelRef] })
    const agent = ctx.agents.get(builder.status.member.sessionId)!
    const started = await ctx.agentTeam.sendMessage({ asTask: true, requestId: requestId('wake-task'), workspaceId, channelRef: channel.channel.channelRef, body: 'Investigate the wake path' })
    if (started.kind !== 'committed') throw new Error(`expected committed start, received ${started.kind}`)
    await ctx.agentTeam.changeAttentionForAgent(agent, { requestId: requestId('wake-follow'), workspaceId, taskRef: started.task!.taskRef, action: 'follow' })
    const humanRead = await ctx.agentTeam.readThread({ requestId: requestId('wake-human-read'), workspaceId, taskRef: started.task!.taskRef })
    const first = await ctx.agentTeam.reply({ requestId: requestId('wake-reply-1'), workspaceId, taskRef: started.task!.taskRef, body: 'Please inspect the durable wake.', baseRevision: humanRead.thread.revision })
    if (first.kind !== 'committed') throw new Error(`expected committed reply, received ${first.kind}`)
    // Point-to-point waking: an update that names nobody stays pure unread —
    // it counts in the Inbox projection but spends no model turn.
    expect(adapter.requests).toHaveLength(0)

    adapter.enqueue(textResponse('I will triage both updates.'))
    const second = await ctx.agentTeam.reply({ requestId: requestId('wake-reply-2'), workspaceId, taskRef: started.task!.taskRef, body: 'A second update should coalesce. @builder', baseRevision: first.thread.revision })
    if (second.kind !== 'committed') throw new Error(`expected committed reply, received ${second.kind}`)
    await agent.whenIdle()
    expect(adapter.workRequests).toHaveLength(1)
    const request = JSON.stringify(adapter.workRequests[0]!.messages)
    // the direct mention and the coalesced unread count arrive together…
    expect(request).toContain('Team Inbox has unread work')
    expect(request).toContain('1 unread update')
    expect(request).toContain('A second update should coalesce.')
    // …while the unaddressed chatter rides along as body-free bookkeeping.
    expect(request).not.toContain('Please inspect the durable wake.')
  })

  it('recovers a needed hint from durable unread state on Member resume', async () => {
    const adapter = new ScriptedAdapter()
    const { ctx, workspaceId } = await realHarness(adapter)
    const channel = await ctx.agentTeam.createChannel({ requestId: requestId('resume-channel'), workspaceId, name: 'engineering', description: 'Engineering work' })
    const builder = await ctx.agentTeam.addMember({ requestId: requestId('resume-builder'), workspaceId, handle: 'builder', description: 'Builds changes', presetId: 'team-member', channelRefs: [channel.channel.channelRef] })
    const agent = ctx.agents.get(builder.status.member.sessionId)!
    const started = await ctx.agentTeam.sendMessage({ asTask: true, requestId: requestId('resume-task'), workspaceId, channelRef: channel.channel.channelRef, body: 'Investigate resume recovery' })
    if (started.kind !== 'committed') throw new Error(`expected committed start, received ${started.kind}`)
    await ctx.agentTeam.changeAttentionForAgent(agent, { requestId: requestId('resume-follow'), workspaceId, taskRef: started.task!.taskRef, action: 'follow' })
    const humanRead = await ctx.agentTeam.readThread({ requestId: requestId('resume-human-read'), workspaceId, taskRef: started.task!.taskRef })
    await ctx.agentTeam.suspendMember({ requestId: requestId('resume-suspend'), memberId: builder.status.member.memberId })
    const update = await ctx.agentTeam.reply({ requestId: requestId('resume-update'), workspaceId, taskRef: started.task!.taskRef, body: 'Unread while suspended', baseRevision: humanRead.thread.revision })
    if (update.kind !== 'committed') throw new Error(`expected committed reply, received ${update.kind}`)

    adapter.enqueue(textResponse('I will inspect recovered Inbox work.'))
    await ctx.agentTeam.resumeMember({ requestId: requestId('resume-enable'), memberId: builder.status.member.memberId })
    const resumed = ctx.agents.get(builder.status.member.sessionId)!
    await resumed.whenIdle()
    expect(adapter.workRequests).toHaveLength(1)
    const request = JSON.stringify(adapter.workRequests[0]!.messages)
    expect(request).toContain('Team Inbox has unread work')
    expect(request).not.toContain('Unread while suspended')
  })

  it('keeps the automatic recovery instruction with durable Inbox routing', async () => {
    vi.useFakeTimers()
    try {
      const adapter = new ScriptedAdapter()
      const { ctx, workspaceId } = await realHarness(adapter)
      const channel = await ctx.agentTeam.createChannel({ requestId: requestId('automatic-recovery-channel'), workspaceId, name: 'engineering', description: 'Engineering work' })
      const builder = await ctx.agentTeam.addMember({ requestId: requestId('automatic-recovery-builder'), workspaceId, handle: 'builder', description: 'Builds changes', presetId: 'team-member', channelRefs: [channel.channel.channelRef] })
      const agent = ctx.agents.get(builder.status.member.sessionId)!
      const started = await ctx.agentTeam.sendMessage({ asTask: true, requestId: requestId('automatic-recovery-task'), workspaceId, channelRef: channel.channel.channelRef, body: 'Investigate automatic recovery' })
      if (started.kind !== 'committed') throw new Error(`expected committed start, received ${started.kind}`)
      await ctx.agentTeam.changeAttentionForAgent(agent, { requestId: requestId('automatic-recovery-follow'), workspaceId, taskRef: started.task!.taskRef, action: 'follow' })
      const humanRead = await ctx.agentTeam.readThread({ requestId: requestId('automatic-recovery-read'), workspaceId, taskRef: started.task!.taskRef })
      const update = await ctx.agentTeam.reply({ requestId: requestId('automatic-recovery-update'), workspaceId, taskRef: started.task!.taskRef, body: 'Unread through automatic recovery', baseRevision: humanRead.thread.revision })
      if (update.kind !== 'committed') throw new Error(`expected committed update, received ${update.kind}`)
      await agent.whenIdle()
      ctx.emit('agent/error', { agent, turn: 2, step: 1, error: new Error('fetch failed') })

      adapter.enqueue(textResponse('I will continue the interrupted work.'))
      await vi.advanceTimersByTimeAsync(RECOVERY_DELAY_MS)
      await agent.whenIdle()

      const request = JSON.stringify(adapter.requests.at(-1)!.messages)
      expect(request).toContain('temporary service error')
      expect(request).toContain('Please continue the work you were doing before the error.')
      expect(request).toContain('Team Inbox has unread work')
      expect(request).toContain(started.task!.taskRef)
      expect(request).not.toContain('Unread through automatic recovery')
      expect(request).not.toMatch(/operator asked|automatic recovery|attempt|stop|handoff/i)
    } finally {
      vi.useRealTimers()
    }
  })

  it('re-arms recovery when a Member is restored over an error-turn tail', async () => {
    vi.useFakeTimers()
    try {
      // The model stream fails on a rate-limit-shaped error on every attempt,
      // so every recorded turn end is an error turn the recovery policy owns.
      class QuotaFailingAdapter extends ScriptedAdapter {
        override async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
          this.requests.push(options)
          this.requestSessions.push((options as { sessionId?: string }).sessionId)
          throw new Error('429: Allocated quota exceeded')
        }
      }
      const adapter = new QuotaFailingAdapter()
      const { ctx, workspaceId, teamFiber } = await realHarness(adapter)
      const channel = await ctx.agentTeam.createChannel({ requestId: requestId('boot-error-channel'), workspaceId, name: 'engineering', description: 'Boot error recovery' })
      const builder = await ctx.agentTeam.addMember({ requestId: requestId('boot-error-builder'), workspaceId, handle: 'builder', description: 'Dies on an error turn', presetId: 'team-member', channelRefs: [channel.channel.channelRef] })
      const started = await ctx.agentTeam.sendMessage({ asTask: true, requestId: requestId('boot-error-task'), workspaceId, channelRef: channel.channel.channelRef, body: 'Investigate the boot error tail' })
      if (started.kind !== 'committed') throw new Error(`expected committed start, received ${started.kind}`)
      // The committed Task alone does not open the turn in the harness; the
      // followup drives it, and the always-failing stream ends it as an
      // error turn. Settle by walking fake time in chunks — the retry
      // backoff is the loop's own — and stop right after the error turn end
      // lands, before the recovery wake (end + 120s) or the continuation
      // watcher's quiet hold can reopen the log. The tail the restart reads
      // must be the error turn itself.
      const agent = ctx.agents.get(builder.status.member.sessionId)!
      agent.followup(createUserMessage({ content: [{ type: 'text', text: 'Start the assigned work.' }], source: { kind: 'user' } }))
      for (let i = 0; i < 60; i++) {
        if (agent.session.ownEvents().some(event => event.type === 'turn/end')) break
        await vi.advanceTimersByTimeAsync(10_000)
      }
      expect(agent.session.ownEvents().some(event => event.type === 'turn/end')).toBe(true)

      // Restart over the persisted Session: the boot restore must
      // re-establish the runtime failure diagnostic the previous generation's
      // error left (the recover entrance reads it) and hand the error turn
      // back to the recovery policy, whose episode state died with the old
      // process instead of silently dropping ownership.
      const disposed = teamFiber.dispose()
      await vi.advanceTimersByTimeAsync(1_000)
      await disposed
      await ctx.plugin(AgentTeam)
      const restored = ctx.agentTeam.members().find(item => item.member.handle === 'builder')
      expect(restored?.presence).toBe('error')
      expect(restored?.diagnostic).toMatchObject({ class: 'runtime', detail: '429: Allocated quota exceeded' })

      // The re-armed recovery policy wakes the restored Member after its
      // delay with the automatic resume instruction. Pump fake time in
      // chunks until the wake's own turn reaches the model — the wake and
      // the turn it opens are separate hops — then assert the instruction.
      let request = ''
      for (let i = 0; i < 60; i++) {
        request = JSON.stringify(adapter.requests.at(-1)?.messages ?? [])
        if (request.includes('Your previous turn ended early')) break
        await vi.advanceTimersByTimeAsync(10_000)
      }
      expect(request).toContain('Your previous turn ended early due to a temporary service error')
      expect(request).toContain('Please continue the work you were doing before the error.')
    } finally {
      vi.useRealTimers()
    }
  })

  it('cancels an automatic wakeup when a Member is suspended before the delay', async () => {
    vi.useFakeTimers()
    try {
      const adapter = new ScriptedAdapter()
      const { ctx, workspaceId } = await realHarness(adapter)
      const builder = await ctx.agentTeam.addMember({ requestId: requestId('suspend-recovery-builder'), workspaceId, handle: 'builder', description: 'Builds changes', presetId: 'team-member', channelRefs: [] })
      const agent = ctx.agents.get(builder.status.member.sessionId)!

      ctx.emit('agent/error', { agent, turn: 1, step: 1, error: new Error('fetch failed') })
      await ctx.agentTeam.suspendMember({ requestId: requestId('suspend-recovery'), memberId: builder.status.member.memberId })
      await vi.advanceTimersByTimeAsync(RECOVERY_DELAY_MS)

      expect(adapter.requests).toEqual([])
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps the manual recovery instruction with durable Inbox routing and cancels the pending wakeup', async () => {
    vi.useFakeTimers()
    try {
      const adapter = new ScriptedAdapter()
      const { ctx, workspaceId } = await realHarness(adapter)
      const channel = await ctx.agentTeam.createChannel({ requestId: requestId('manual-recovery-channel'), workspaceId, name: 'engineering', description: 'Engineering work' })
      const builder = await ctx.agentTeam.addMember({ requestId: requestId('manual-recovery-builder'), workspaceId, handle: 'builder', description: 'Builds changes', presetId: 'team-member', channelRefs: [channel.channel.channelRef] })
      const agent = ctx.agents.get(builder.status.member.sessionId)!
      const started = await ctx.agentTeam.sendMessage({ asTask: true, requestId: requestId('manual-recovery-task'), workspaceId, channelRef: channel.channel.channelRef, body: 'Investigate manual recovery' })
      if (started.kind !== 'committed') throw new Error(`expected committed start, received ${started.kind}`)
      await ctx.agentTeam.changeAttentionForAgent(agent, { requestId: requestId('manual-recovery-follow'), workspaceId, taskRef: started.task!.taskRef, action: 'follow' })
      const humanRead = await ctx.agentTeam.readThread({ requestId: requestId('manual-recovery-read'), workspaceId, taskRef: started.task!.taskRef })
      const update = await ctx.agentTeam.reply({ requestId: requestId('manual-recovery-update'), workspaceId, taskRef: started.task!.taskRef, body: 'Unread through manual recovery', baseRevision: humanRead.thread.revision })
      if (update.kind !== 'committed') throw new Error(`expected committed update, received ${update.kind}`)
      await agent.whenIdle()

      adapter.enqueue(textResponse('I will continue the interrupted work.'))
      // The recovery round below closes on the marker with the Task still
      // open in a leaderless Workspace — the completion liaison's push wakes
      // a third round, answered here.
      adapter.enqueue(textResponse('Acknowledged.'))
      await ctx.agentTeam.recoverMember({ requestId: requestId('manual-recovery'), workspaceId, memberId: builder.status.member.memberId })
      await agent.whenIdle()
      await vi.advanceTimersByTimeAsync(0)
      await vi.advanceTimersByTimeAsync(RECOVERY_DELAY_MS)

      // requests: [0] the manual recovery instruction, [1] the liaison Task
      // push past the grace window. The follow-arrival reply names no one, so
      // point-to-point waking leaves it as unread chatter — no round of its
      // own — and the cancelled automatic wakeup adds none either. The
      // liaison push rides an async wake chain: wait for it to reach the
      // adapter before counting the settled rounds.
      await vi.waitFor(() => expect(adapter.workRequests.length).toBeGreaterThanOrEqual(2), { timeout: 500 })
      expect(adapter.workRequests).toHaveLength(2)
      const request = JSON.stringify(adapter.workRequests[0]!.messages)
      expect(request).toContain('The operator asked you to resume after the previous turn ended early.')
      expect(request).not.toContain('temporary service error')
      expect(request).toContain('Please continue the work you were doing before the error.')
      expect(request).toContain('Team Inbox has unread work')
      expect(request).toContain(started.task!.taskRef)
      expect(request).not.toContain('Unread through manual recovery')
      expect(request).not.toMatch(/automatic recovery|attempt|stop|handoff/i)
      const push = JSON.stringify(adapter.workRequests[1]!.messages)
      expect(push).toContain('Task push (no Team leader designated)')
      expect(push).toContain(started.task!.taskRef)
    } finally {
      vi.useRealTimers()
    }
  })

  it('reissues a durable hint when a failed Member starts recovery work', async () => {
    const adapter = new ScriptedAdapter()
    const { ctx, workspaceId } = await realHarness(adapter)
    const channel = await ctx.agentTeam.createChannel({ requestId: requestId('error-channel'), workspaceId, name: 'engineering', description: 'Engineering work' })
    const builder = await ctx.agentTeam.addMember({ requestId: requestId('error-builder'), workspaceId, handle: 'builder', description: 'Builds changes', presetId: 'team-member', channelRefs: [channel.channel.channelRef] })
    const agent = ctx.agents.get(builder.status.member.sessionId)!
    const started = await ctx.agentTeam.sendMessage({ asTask: true, requestId: requestId('error-task'), workspaceId, channelRef: channel.channel.channelRef, body: 'Investigate error recovery' })
    if (started.kind !== 'committed') throw new Error(`expected committed start, received ${started.kind}`)
    await ctx.agentTeam.changeAttentionForAgent(agent, { requestId: requestId('error-follow'), workspaceId, taskRef: started.task!.taskRef, action: 'follow' })
    const humanRead = await ctx.agentTeam.readThread({ requestId: requestId('error-human-read'), workspaceId, taskRef: started.task!.taskRef })
    const update = await ctx.agentTeam.reply({ requestId: requestId('error-update'), workspaceId, taskRef: started.task!.taskRef, body: 'Unread through runtime error', baseRevision: humanRead.thread.revision })
    if (update.kind !== 'committed') throw new Error(`expected committed reply, received ${update.kind}`)
    // Point-to-point waking leaves the unaddressed reply as unread only, so
    // the Member fails on an ordinary turn instead: the empty scripted queue
    // throws mid-turn and puts the presence in `error` either way.
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'Kick off a round.' }], source: { kind: 'user' } }))
    await agent.whenIdle()
    expect(ctx.agentTeam.members().find(status => status.member.memberId === builder.status.member.memberId)?.presence).toBe('error')

    adapter.enqueue(textResponse('I will recover by inspecting Team Inbox.'))
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'Recover now.' }], source: { kind: 'user' } }))
    await agent.whenIdle()
    const request = JSON.stringify(adapter.requests.at(-1)!.messages)
    expect(request).toContain('Team Inbox has unread work')
    expect(request).not.toContain('Unread through runtime error')
  })

  it('reissues a needed hint from durable unread state after Host remount', async () => {
    const adapter = new ScriptedAdapter()
    const { ctx, workspaceId, teamFiber } = await realHarness(adapter)
    const channel = await ctx.agentTeam.createChannel({ requestId: requestId('remount-channel'), workspaceId, name: 'engineering', description: 'Engineering work' })
    const builder = await ctx.agentTeam.addMember({ requestId: requestId('remount-builder'), workspaceId, handle: 'builder', description: 'Builds changes', presetId: 'team-member', channelRefs: [channel.channel.channelRef] })
    const agent = ctx.agents.get(builder.status.member.sessionId)!
    const started = await ctx.agentTeam.sendMessage({ asTask: true, requestId: requestId('remount-task'), workspaceId, channelRef: channel.channel.channelRef, body: 'Investigate remount recovery' })
    if (started.kind !== 'committed') throw new Error(`expected committed start, received ${started.kind}`)
    await ctx.agentTeam.changeAttentionForAgent(agent, { requestId: requestId('remount-follow'), workspaceId, taskRef: started.task!.taskRef, action: 'follow' })
    const humanRead = await ctx.agentTeam.readThread({ requestId: requestId('remount-human-read'), workspaceId, taskRef: started.task!.taskRef })
    const update = await ctx.agentTeam.reply({ requestId: requestId('remount-update'), workspaceId, taskRef: started.task!.taskRef, body: 'Unread across Host remount', baseRevision: humanRead.thread.revision })
    if (update.kind !== 'committed') throw new Error(`expected committed reply, received ${update.kind}`)
    await agent.whenIdle()
    expect(ctx.agentTeam.inboxForAgent(agent, { workspaceId }).totalUnreadCount).toBe(1)

    adapter.enqueue(textResponse('I will inspect remounted Inbox work.'))
    await teamFiber.dispose()
    await ctx.plugin(AgentTeam)
    const restored = ctx.agents.get(builder.status.member.sessionId)!
    await restored.whenIdle()
    const lastRequest = JSON.stringify(adapter.requests.at(-1)!.messages)
    expect(lastRequest).toContain('Team Inbox has unread work')
    expect(lastRequest).not.toContain('Unread across Host remount')
  })

  it('validates the final Team tool marker during unpublished setup', async () => {
    expect(AGENT_TEAM_TOOL_NAMES).toEqual(['team_inbox', 'team_thread', 'team_message', 'team_set_status', 'team_agree_agent_free', 'team_claim', 'team_queue', 'team_view', 'team_rate', 'team_supervise', 'team_watch', 'team_job', 'team_topic', 'no_more_remind', 'team_assign_goal', 'team_decide', 'context_rollover', 'context_checkpoint', 'context_timeline', 'context_interrupt'])
    const definition = markAgentTeamPreset({ name: 'team_message' })
    expect(Reflect.get(definition, Symbol.for('@grantyuan/dsh-crew.preset'))).toBe(true)
  })

  it('surfaces an actionable diagnostic for the tsx source-mode dsh-scope mismatch', () => {
    const message = teamPresetScopeMismatchMessage(true)
    expect(message).toContain('selected preset is not team-enabled')
    expect(message).toContain('running from source via tsx')
    expect(message).toContain('compiled CLI')
    const generic = teamPresetScopeMismatchMessage(false)
    expect(generic).toContain('different physical copies')
    expect(generic).toContain('pnpm install')
  })

  it('detects the tsx loader in the process launch flags', () => {
    const originalArgv = process.execArgv
    const originalNodeOptions = process.env.NODE_OPTIONS
    try {
      process.env.NODE_OPTIONS = '--import tsx/esm'
      expect(isTsxDevMode()).toBe(true)
      process.env.NODE_OPTIONS = undefined
      process.execArgv = ['--import', 'tsx/esm']
      expect(isTsxDevMode()).toBe(true)
      process.execArgv = []
      expect(isTsxDevMode()).toBe(false)
    } finally {
      process.execArgv = originalArgv
      if (originalNodeOptions === undefined) delete process.env.NODE_OPTIONS
      else process.env.NODE_OPTIONS = originalNodeOptions
    }
  })

  it('keeps a persisted Member session active after switching its model and restarting', async () => {
    const adapter = new ScriptedAdapter()
    const { ctx, workspaceId, teamFiber } = await realHarness(adapter)
    const added = await ctx.agentTeam.addMember({
      requestId: requestId('persisted-model-add'), workspaceId, handle: 'builder',
      description: 'Builds the implementation', presetId: 'team-member', channelRefs: [],
      model: { provider: 'mock', model: 'initial-model' },
    })
    const agent = ctx.agents.get(added.status.member.sessionId)!
    adapter.enqueue(textResponse('initial response'))
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'Create a persisted transcript.' }], source: { kind: 'user' } }))
    await agent.whenIdle()

    const edited = await ctx.agentTeam.updateMember({
      requestId: requestId('persisted-model-edit'), memberId: added.status.member.memberId,
      handle: 'builder', description: 'Builds the implementation',
      model: { provider: 'mock', model: 'switched-model' },
    })
    expect(edited.status.availability).toBe('active')

    // Host restart on the persisted Session: the switched selection, not the
    // creation-time model, drives the reactivated Agent.
    await ctx.agentTeam.suspendMember({ requestId: requestId('persisted-model-suspend'), memberId: added.status.member.memberId })
    await teamFiber.dispose()
    await new Promise(resolve => setImmediate(resolve))
    await ctx.plugin(AgentTeam)
    await ctx.agentTeam.resumeMember({ requestId: requestId('persisted-model-resume'), memberId: added.status.member.memberId })
    const resumed = await waitFor(() => {
      const restarted = ctx.agents.get(added.status.member.sessionId)
      return restarted !== undefined && restarted.status === 'idle' ? restarted : undefined
    })
    adapter.enqueue(textResponse('after the restart.'))
    resumed.followup(createUserMessage({ content: [{ type: 'text', text: 'Use the switched model after the restart.' }], source: { kind: 'user' } }))
    await resumed.whenIdle()
    expect(adapter.requests.at(-1)).toMatchObject({ provider: 'mock', model: 'switched-model' })
    expect(ctx.agentTeam.members().find(entry => entry.member.memberId === added.status.member.memberId)!.availability).toBe('active')
  })

  it('applies Member model edits to a live Agent immediately and keeps pinned selections across restarts', async () => {
    const adapter = new ScriptedAdapter()
    const { ctx, workspaceId } = await realHarness(adapter)
    const createSpy = vi.spyOn(ctx.agents, 'create')
    const resumeSpy = vi.spyOn(ctx.agents, 'resume')
    // Activation goes through create or resume depending on whether the
    // Session transcript has been persisted yet; both carry agentOptions.
    const lastActivationOptions = () => {
      const call = resumeSpy.mock.calls.at(-1) ?? createSpy.mock.calls.at(-1)
      expect(call).toBeDefined()
      return call![0]!.agentOptions
    }
    const clearActivationSpies = () => { createSpy.mockClear(); resumeSpy.mockClear() }
    const channel = await ctx.agentTeam.createChannel({ requestId: requestId('model-channel'), workspaceId, name: 'engineering', description: 'Engineering work' })
    const added = await ctx.agentTeam.addMember({
      requestId: requestId('model-add'), workspaceId, handle: 'builder',
      description: 'Builds the implementation', presetId: 'team-member',
      channelRefs: [channel.channel.channelRef], model: { provider: 'mock', model: 'pinned-model' },
    })
    const liveAgent = () => ctx.agents.get(added.status.member.sessionId)!
    // Creation activates with the pinned selection instead of the Host default.
    expect(added.status.member.model).toEqual({ provider: 'mock', model: 'pinned-model' })
    expect(lastActivationOptions()).toMatchObject({ provider: 'mock', model: 'pinned-model' })
    const liveBeforeEdit = liveAgent()

    // Editing the model on the ACTIVE Member updates the live selection in
    // place — the same Session id remains usable by the Web Composer.
    clearActivationSpies()
    const edited = await ctx.agentTeam.updateMember({
      requestId: requestId('re-model'), memberId: added.status.member.memberId,
      handle: 'builder', description: 'Builds the implementation',
      model: { provider: 'mock', model: 'switched-model' },
    })
    expect(edited.status.availability).toBe('active')
    expect(edited.status.member.sessionId).toBe(added.status.member.sessionId)
    expect(liveAgent()).toBe(liveBeforeEdit)
    expect(createSpy).not.toHaveBeenCalled()
    expect(resumeSpy).not.toHaveBeenCalled()
    adapter.enqueue(textResponse('switched response'))
    liveAgent().followup(createUserMessage({ content: [{ type: 'text', text: 'Use the switched model.' }], source: { kind: 'user' } }))
    await liveAgent().whenIdle()
    expect(adapter.requests.at(-1)).toMatchObject({ provider: 'mock', model: 'switched-model' })

    // A display-only edit that re-states the current pin leaves the live
    // Agent untouched; an edit that OMITS model clears the override (below).
    clearActivationSpies()
    await ctx.agentTeam.updateMember({ requestId: requestId('desc-only'), memberId: added.status.member.memberId, handle: 'builder', description: 'Builds things', model: { provider: 'mock', model: 'switched-model' } })
    expect(createSpy).not.toHaveBeenCalled()
    expect(resumeSpy).not.toHaveBeenCalled()
    expect(resumeSpy).not.toHaveBeenCalled()

    // Clearing the override updates the same live Agent back to the Host default.
    clearActivationSpies()
    const cleared = await ctx.agentTeam.updateMember({ requestId: requestId('clear-model'), memberId: added.status.member.memberId, handle: 'builder', description: 'Builds things' })
    expect(cleared.status.member.model).toBeUndefined()
    expect(cleared.status.availability).toBe('active')
    expect(createSpy).not.toHaveBeenCalled()
    expect(resumeSpy).not.toHaveBeenCalled()

    // A pinned selection survives suspend/resume without any further edit.
    await ctx.agentTeam.updateMember({ requestId: requestId('repin'), memberId: added.status.member.memberId, handle: 'builder', description: 'Builds things', model: { provider: 'mock', model: 'pinned-again' } })
    await ctx.agentTeam.suspendMember({ requestId: requestId('suspend'), memberId: added.status.member.memberId })
    clearActivationSpies()
    const resumed = await ctx.agentTeam.resumeMember({ requestId: requestId('resume'), memberId: added.status.member.memberId })
    expect(resumed.status.member.model).toEqual({ provider: 'mock', model: 'pinned-again' })
    expect(lastActivationOptions()).toMatchObject({ provider: 'mock', model: 'pinned-again' })
  })
})

describe('Agent Team fresh context_rollover rollover (ticket 01)', () => {
  it('rolls a Member over end to end: handoff first, fresh Session, archive, facts survive', async () => {
    const adapter = new ScriptedAdapter()
    const { ctx, workspaceId, archived, pressureState } = await realHarness(adapter)
    const channel = await ctx.agentTeam.createChannel({ requestId: requestId('rollover-channel'), workspaceId, name: 'engineering', description: 'Engineering work' })
    const added = await ctx.agentTeam.addMember({ requestId: requestId('rollover-add'), workspaceId, handle: 'builder', description: 'Builds the implementation', presetId: 'team-member', channelRefs: [channel.channel.channelRef] })
    const previousSessionId = added.status.member.sessionId
    const memberId = added.status.member.memberId
    await writeFile(join(added.status.member.privateMemoryPath, 'notes', 'kept.md'), 'persistent note')

    // One direct prompt drives a turn whose only tool call is context_rollover.
    const handoff = 'Objective: land the parser feature. Verified: tests pass. Next: run the browser check.'
    adapter.enqueue(toolCallResponse('call-nc', 'context_rollover', { handoff }))
    // The generation after the rollover consumes the handoff and replies.
    adapter.enqueue(textResponse('Continuing from the handoff.'))
    const liveBefore = ctx.agents.get(previousSessionId)!
    // The retired generation's own source shape, captured while it is still
    // live: this is exactly what the timeline hands the Host to price a row.
    const retiredSource = {
      sessionId: previousSessionId,
      header: liveBefore.session.header,
      inheritedEventCount: liveBefore.session.inheritedEventCount,
      events: liveBefore.session.ownEvents(),
    }
    liveBefore.followup(createUserMessage({ content: [{ type: 'text', text: 'Please hand off now.' }], source: { kind: 'user' } }))

    // The rollover completes asynchronously after the containing turn ends.
    const renewedStatus = await waitFor(() => {
      const current = ctx.agentTeam.members().find(status => status.member.memberId === memberId)
      return current !== undefined && current.member.sessionId !== previousSessionId ? current : undefined
    })
    const newSessionId = renewedStatus.member.sessionId

    // Fresh generation: nothing inherited from the old log, and the lineage
    // parent points at the previous active Session. The swap's commit order is
    // binding flip → retire (dispose + archive) → activate, and only the flip
    // is published first, so the previous Agent's disappearance still races
    // this probe; wait for it instead of sampling straight after the flip.
    await waitFor(() => ctx.agents.get(previousSessionId) === undefined ? true : undefined)
    // The ledger binding flips before the new Session activates; wait for
    // the published handle AND the delivered handoff — the swap commits the
    // binding first, activates and steers the handoff afterwards.
    const liveAfter = await waitFor(() => ctx.agents.get(newSessionId)!)
    expect(liveAfter).not.toBe(liveBefore)
    expect(liveAfter.session.header.parentSession).toBe(previousSessionId)
    expect(liveAfter.session.inheritedEventCount).toBe(0)
    await waitFor(() => liveAfter.session.ownEvents().some(event => event.type === 'user/message') ? true : undefined)
    const ownEvents = liveAfter.session.ownEvents()
    // The only pre-handoff events are the constructor seed marker; the
    // handoff leads every model-facing event of the new generation.
    const firstUserIndex = ownEvents.findIndex(event => event.type === 'user/message')
    expect(ownEvents.slice(0, firstUserIndex).some(event => event.type === 'tool/call' || event.type === 'assistant/message')).toBe(false)

    // The old Session archived; private memory and binding survive.
    expect(archived).toContain(previousSessionId)
    expect(archived).not.toContain(newSessionId)
    await expect(access(join(added.status.member.privateMemoryPath, 'notes', 'kept.md'))).resolves.toBeUndefined()
    expect(ctx.agentTeam.memberForAgent(liveAfter)?.sessionId).toBe(newSessionId)

    // The durable ledger records the Member-actor rollover and replays cleanly.
    expect(() => ctx.agentTeam.validateLedger()).not.toThrow()
    // The handoff message is the first model-facing context of the new generation.
    const firstUserEvent = liveAfter.session.ownEvents().find(event => event.type === 'user/message')
    expect(firstUserEvent?.type).toBe('user/message')
    if (firstUserEvent?.type !== 'user/message') throw new Error('expected handoff user message')
    expect(firstUserEvent.data.source).toMatchObject({ kind: AGENT_TEAM_PLUGIN_ID, form: 'snapshot' })
    expect(handoffOf(firstUserEvent.data)).toMatchObject({
      previousSessionId, newSessionId, trigger: 'model',
    })
    expect(firstUserEvent.data.content[0]).toMatchObject({ type: 'text' })
    const handoffText = (firstUserEvent.data.content[0] as { text: string }).text
    expect(handoffText).toContain(handoff)
    // The generation consumed the handoff and answered.
    expect(adapter.requests.length).toBeGreaterThanOrEqual(2)

    // The timeline folds its sources with the same configuration the
    // projection folds with, legacy rollover alias included.
    const foldConfig = ctx.agentTeam.contextFoldConfig()
    expect(foldConfig.rolloverToolNames).toContain('context_rollover')
    expect(foldConfig.checkpointToolName).toBe('context_checkpoint')

    // A live source is priced in the live Session's own tokens and a retired one
    // through its own detached replay — never the current generation's.
    pressureState.bySession.set(newSessionId, 777)
    pressureState.bySession.set(previousSessionId, 4242)
    expect(ctx.agentTeam.measureContextSourceForAgent(liveAfter, {
      sessionId: newSessionId,
      header: liveAfter.session.header,
      inheritedEventCount: liveAfter.session.inheritedEventCount,
      events: liveAfter.session.ownEvents(),
    })).toBe(777)
    expect(ctx.agentTeam.measureContextSourceForAgent(liveAfter, retiredSource)).toBe(4242)
  })

  it('an ordinary Session never receives the context_rollover tool', async () => {
    const adapter = new ScriptedAdapter()
    const { ctx } = await realHarness(adapter)
    const plain = await ctx.agents.create({ sessionId: SessionId('plain-session'), meta: { cwd: process.cwd() } })
    try {
      const names = ctx.tools.getAll(plain.agent).map(tool => tool.name)
      expect(names).not.toContain('context_rollover')
      expect(names).not.toContain('team_message')
    } finally {
      await plain.dispose()
    }
  })

  it('fails a checkpointRef rollover whose ref resolves nowhere, leaving the Member recoverable', async () => {
    const adapter = new ScriptedAdapter()
    const { ctx, workspaceId } = await realHarness(adapter)
    const channel = await ctx.agentTeam.createChannel({ requestId: requestId('cpref-channel'), workspaceId, name: 'engineering', description: 'Engineering work' })
    const added = await ctx.agentTeam.addMember({ requestId: requestId('cpref-add'), workspaceId, handle: 'builder', description: 'Builds the implementation', presetId: 'team-member', channelRefs: [channel.channel.channelRef] })
    const memberId = added.status.member.memberId
    const sessionId = added.status.member.sessionId

    // A well-formed ref that resolves to no checkpoint in the Member's
    // lineage rejects at the tool boundary: the engine's gate answers from the
    // timeline the Member can read and refuses before any Host call, so the
    // failure is model-visible as an error result instead of a fake
    // `scheduled` whose async swap always fails. No pending intent, no turn
    // conclusion, and the Member stays bound — recoverable by construction.
    const vanishedRef = checkpointRefFor(sessionId, 'call-that-never-recorded')
    const live = ctx.agents.get(sessionId)!
    adapter.enqueue(toolCallResponse('call-cp-ref', 'context_rollover', { handoff: 'attempted checkpoint return', checkpointRef: vanishedRef }))
    adapter.enqueue(textResponse('the anchor does not resolve; picking another path.'))
    live.followup(createUserMessage({ content: [{ type: 'text', text: 'try returning to a checkpoint' }], source: { kind: 'user' } }))
    await waitForIdle(ctx, live)
    await new Promise(resolve => setTimeout(resolve, 100))

    const current = ctx.agentTeam.members().find(status => status.member.memberId === memberId)!
    expect(current.member.sessionId).toBe(sessionId)
    expect(() => ctx.agentTeam.validateLedger()).not.toThrow()
    // The rejection is durable and model-visible, and no pending intent was
    // recorded from the refused call. The sentence belongs to the engine; what
    // the contract needs is an error result that names the ref the model cited,
    // which is what lets the next attempt drop it.
    const refused = live.session.ownEvents().find(event => {
      if (event.type !== 'tool/result') return false
      return event.data.message.isError === true && JSON.stringify(event.data.message.content).includes(vanishedRef)
    })
    expect(refused).toBeDefined()
    const poisoned = foldTeamContextProjection(live.session.ownEvents(), { sessionId: live.session.id, inheritedEventCount: live.session.inheritedEventCount })
    expect(poisoned.pending).toBeNull()

    // An explicit later-turn fresh rollover still succeeds: the refused
    // checkpoint call left nothing locked.
    adapter.enqueue(toolCallResponse('call-cp-ref-retry', 'context_rollover', { handoff: 'explicit fresh retry after the refused return' }))
    // The generation the retry swaps in consumes the handoff and answers.
    adapter.enqueue(textResponse('Continuing from the fresh retry handoff.'))
    live.followup(createUserMessage({ content: [{ type: 'text', text: 'roll over fresh instead' }], source: { kind: 'user' } }))
    const renewed = await waitFor(() => {
      const status = ctx.agentTeam.members().find(entry => entry.member.memberId === memberId)
      return status !== undefined && status.member.sessionId !== sessionId ? status : undefined
    })
    expect(renewed.member.sessionId).not.toBe(sessionId)
    expect(() => ctx.agentTeam.validateLedger()).not.toThrow()
  })

  it('recovers from a transition that fails at the commit seam after a successful rollover result', async () => {
    const adapter = new ScriptedAdapter()
    const { ctx, workspaceId, jobsState } = await realHarness(adapter)
    const channel = await ctx.agentTeam.createChannel({ requestId: requestId('seam-channel'), workspaceId, name: 'engineering', description: 'Engineering work' })
    const added = await ctx.agentTeam.addMember({ requestId: requestId('seam-add'), workspaceId, handle: 'builder', description: 'Builds the implementation', presetId: 'team-member', channelRefs: [channel.channel.channelRef] })
    const memberId = added.status.member.memberId
    const sessionId = added.status.member.sessionId
    const live = ctx.agents.get(sessionId)!

    // A rollover that PASSES tool-time validation can still fail at the
    // lifecycle commit seam: a job may start between the tool result and the
    // swap. Inject exactly that TOCTOU window through the seam the real Host
    // rechecks — the turn/end observer fires after the successful result is
    // durable and before the coordinator's idle-waited swap runs.
    let injected = false
    const disposeObserver = ctx.on('session/event', (session, event) => {
      if (session.id !== sessionId || event.type !== 'turn/end' || injected) return
      injected = true
      jobsState.jobs = [{ id: 'bash-seam', label: 'racing job', status: 'running', reported: false }]
    })
    adapter.enqueue(toolCallResponse('call-seam-nc', 'context_rollover', { handoff: 'seam-failing fresh rollover' }))
    live.followup(createUserMessage({ content: [{ type: 'text', text: 'roll over while a job races the seam' }], source: { kind: 'user' } }))
    // The turn ends; the swap runs after idle and fails at the seam guard,
    // leaving the old generation bound and a SPENT pending intent in the
    // projection — the recoverable poison state.
    await waitForIdle(ctx, live)
    await new Promise(resolve => setTimeout(resolve, 100))
    disposeObserver()
    expect(injected).toBe(true)

    const current = ctx.agentTeam.members().find(status => status.member.memberId === memberId)!
    expect(current.member.sessionId).toBe(sessionId)
    expect(() => ctx.agentTeam.validateLedger()).not.toThrow()
    const poisoned = foldTeamContextProjection(live.session.ownEvents(), { sessionId: live.session.id, inheritedEventCount: live.session.inheritedEventCount })
    expect(poisoned.pending).toMatchObject({ toolCallId: 'call-seam-nc' })
    expect(poisoned.pending?.turnEndSeq).not.toBe(-1)

    // The blocking job settles; an explicit later-turn fresh rollover must
    // replace the spent pending intent and complete the swap.
    jobsState.jobs = []
    adapter.enqueue(toolCallResponse('call-seam-retry', 'context_rollover', { handoff: 'explicit fresh retry after the seam failure' }))
    // The generation the retry swaps in consumes the handoff and answers.
    adapter.enqueue(textResponse('Continuing from the fresh retry handoff.'))
    live.followup(createUserMessage({ content: [{ type: 'text', text: 'the job settled; roll over fresh now' }], source: { kind: 'user' } }))
    // First gate: the retry's successful result must land durably and REPLACE
    // the spent pending intent in the projection — the poison state is
    // provably undone at the fold before the binding moves.
    const replaced = await waitFor(() => {
      const state = foldTeamContextProjection(live.session.ownEvents(), { sessionId: live.session.id, inheritedEventCount: live.session.inheritedEventCount })
      return state.pending?.toolCallId === 'call-seam-retry' && state.pending.turnEndSeq !== -1 ? state : undefined
    })
    expect(replaced.pending).toMatchObject({ handoff: 'explicit fresh retry after the seam failure' })

    const renewed = await waitFor(() => {
      const status = ctx.agentTeam.members().find(entry => entry.member.memberId === memberId)
      return status !== undefined && status.member.sessionId !== sessionId ? status : undefined
    })
    expect(renewed.member.sessionId).not.toBe(sessionId)
    expect(() => ctx.agentTeam.validateLedger()).not.toThrow()
  })

  it('rejects any supplied non-string checkpointRef value at the tool boundary', async () => {
    const adapter = new ScriptedAdapter()
    const { ctx, workspaceId } = await realHarness(adapter)
    const channel = await ctx.agentTeam.createChannel({ requestId: requestId('cpref2-channel'), workspaceId, name: 'engineering', description: 'Engineering work' })
    const added = await ctx.agentTeam.addMember({ requestId: requestId('cpref2-add'), workspaceId, handle: 'builder', description: 'Builds the implementation', presetId: 'team-member', channelRefs: [channel.channel.channelRef] })
    const memberId = added.status.member.memberId
    const sessionId = added.status.member.sessionId
    const live = ctx.agents.get(sessionId)!

    // A declared parameter carries its schema validation (a non-string
    // rejects at the execute boundary with a harness validator message), and
    // the body adds the blank-string check the schema cannot express. Either
    // layer rejecting is correct: no value may be silently treated as an
    // absent ref, because absent means fresh.
    const supplied: Array<string | number | null> = [7, null, '']
    for (const [attempt, value] of supplied.entries()) {
      adapter.enqueue(toolCallResponse(`call-cp-any-${attempt}`, 'context_rollover', { handoff: `attempt ${attempt}`, checkpointRef: value }))
      adapter.enqueue(textResponse(`attempt ${attempt} rejected; continuing.`))
      live.followup(createUserMessage({ content: [{ type: 'text', text: `try checkpointRef ${JSON.stringify(value)}` }], source: { kind: 'user' } }))
      await waitForIdle(ctx, live)
    }

    const current = ctx.agentTeam.members().find(status => status.member.memberId === memberId)!
    expect(current.member.sessionId).toBe(sessionId)
    const results = live.session.ownEvents().filter(event => event.type === 'tool/result')
    const rejections = results.filter(event => {
      if (event.type !== 'tool/result') return false
      const text = JSON.stringify(event.data.message.content)
      return text.includes('checkpointRef must be a non-empty string when supplied') || text.includes('\\"checkpointRef\\" must be a string')
    })
    expect(rejections).toHaveLength(supplied.length)
    expect(() => ctx.agentTeam.validateLedger()).not.toThrow()
  })

  it('rejects malformed relatedFiles entries instead of seeding the handoff envelope with undefined fields', async () => {
    const adapter = new ScriptedAdapter()
    const { ctx, workspaceId } = await realHarness(adapter)
    const channel = await ctx.agentTeam.createChannel({ requestId: requestId('badfiles-channel'), workspaceId, name: 'engineering', description: 'Engineering work' })
    const added = await ctx.agentTeam.addMember({ requestId: requestId('badfiles-add'), workspaceId, handle: 'builder', description: 'Builds the implementation', presetId: 'team-member', channelRefs: [channel.channel.channelRef] })
    const memberId = added.status.member.memberId
    const sessionId = added.status.member.sessionId
    const live = ctx.agents.get(sessionId)!

    // Tool argument validation is layered: the Harness schema validator
    // rejects missing/non-string/object violations at the execute boundary,
    // and the tool's own execute check catches the blank string the schema
    // cannot express.
    const malformed: Array<Record<string, unknown> | null> = [
      { reason: 'missing path' },
      { path: 'src/index.ts', reason: 7 },
      null,
      { path: '   ', reason: 'blank path' },
    ]
    for (const [attempt, entry] of malformed.entries()) {
      adapter.enqueue(toolCallResponse(`call-bad-files-${attempt}`, 'context_rollover', { handoff: `attempt ${attempt}`, relatedFiles: [entry] }))
      adapter.enqueue(textResponse(`attempt ${attempt} rejected; continuing.`))
      live.followup(createUserMessage({ content: [{ type: 'text', text: `try malformed relatedFiles ${attempt}` }], source: { kind: 'user' } }))
      await waitForIdle(ctx, live)
    }

    // Every malformed call rejected: the binding never moved, no rollover
    // operation committed, and each attempt surfaced an explicit error. Each
    // attempt submits a single-entry array, so every error addresses
    // relatedFiles[0]. Defense is layered: the Harness schema validator
    // rejects missing/non-string/object violations at the boundary, and the
    // tool's own execute check catches the blank string the schema cannot
    // express.
    const current = ctx.agentTeam.members().find(status => status.member.memberId === memberId)!
    expect(current.member.sessionId).toBe(sessionId)
    const results = live.session.ownEvents().filter(event => event.type === 'tool/result')
    if (process.env.DSH_DEBUG_TOOL_RESULTS !== undefined) {
      for (const event of results) {
        if (event.type !== 'tool/result') continue
        console.log('TOOL_RESULT', JSON.stringify(event.data.message.content).slice(0, 220))
      }
    }
    const expectedDetails: Array<string> = [
      'missing required property "relatedFiles[0].path"',
      '"relatedFiles[0].reason" must be a string',
      '"relatedFiles[0]" must be an object',
      'context_rollover relatedFiles[0].path must be a non-empty string',
    ]
    for (const [attempt, detail] of expectedDetails.entries()) {
      const rejected = results.find(event => {
        if (event.type !== 'tool/result') return false
        return JSON.stringify(event.data.message.content).includes(JSON.stringify(detail).slice(1, -1))
      })
      expect(rejected, `attempt ${attempt} (${JSON.stringify(malformed[attempt])}) should reject with ${detail}`).toBeDefined()
    }
    expect(() => ctx.agentTeam.validateLedger()).not.toThrow()
  })
})

/**
 * Wait until the predicate holds or the deadline passes. The default budget
 * mirrors the file-level testTimeout: multi-generation rollover chains take
 * real driver turns on slow CI machines and can exceed a tight 5s poll.
 */
async function waitFor<T>(probe: () => T | undefined, timeoutMs = 60_000): Promise<T> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const value = probe()
    if (value !== undefined) return value
    if (Date.now() > deadline) throw new Error('waitFor: condition not met before the deadline')
    await new Promise(resolve => setTimeout(resolve, 25))
  }
}

/**
 * Wait until every given Session id has been archived. Archiving rides
 * retirement, which a rollover publishes only after its durable binding flip,
 * so observing the flip (or a later generation's registration) can still
 * sample the archive list too early. The assertion stays exactly as strong —
 * an id that is never archived still fails — but stops depending on the order
 * inside the commit sequence.
 */
async function waitForArchived(archived: readonly SessionId[], ...sessionIds: readonly SessionId[]): Promise<void> {
  await waitFor(() => sessionIds.every(sessionId => archived.includes(sessionId)) ? true : undefined)
}

  it('carries later direct input across a rollover and rederives Team notices from the ledger', async () => {
    const adapter = new ScriptedAdapter()
    const { ctx, workspaceId } = await realHarness(adapter)
    const channel = await ctx.agentTeam.createChannel({ requestId: requestId('gate-channel'), workspaceId, name: 'engineering', description: 'Engineering work' })
    const added = await ctx.agentTeam.addMember({ requestId: requestId('gate-add'), workspaceId, handle: 'builder', description: 'Builds the implementation', presetId: 'team-member', channelRefs: [channel.channel.channelRef] })
    const previousSessionId = added.status.member.sessionId
    const memberId = added.status.member.memberId

    adapter.enqueue(toolCallResponse('call-nc', 'context_rollover', { handoff: 'handoff for the gate test' }))
    adapter.enqueue(textResponse('Continuing after the handoff.'))
    const liveBefore = ctx.agents.get(previousSessionId)!
    liveBefore.followup(createUserMessage({ content: [{ type: 'text', text: 'Start the rollover.' }], source: { kind: 'user' } }))

    // Deterministic race injection: deliver the later direct input inside the
    // old generation's own turn/end observer — after turn-stopping, at the
    // boundary where a queued follow-up can slip in between turn end and
    // idle convergence, before the driver converges or opens a new turn.
    // The turn/end observer fires inside the append publication, so the
    // injected follow-up defers one microtask — the same discipline the Host
    // uses for steer-from-observer — while still landing deterministically
    // before the driver can converge to idle or open a new turn.
    const raced = Promise.withResolvers<void>()
    let injected = false
    const disposeObserver = ctx.on('session/event', (session, event) => {
      if (session.id !== previousSessionId || event.type !== 'turn/end' || injected) return
      injected = true
      queueMicrotask(() => {
        liveBefore.followup(createUserMessage({ content: [{ type: 'text', text: 'Direct follow-up that arrived during the transition.' }], source: { kind: 'user' } }))
        raced.resolve()
      })
    })
    // The ledger binding moves first, activation follows; wait for the new
    // generation's live handle before asserting on it (the commit window's
    // readiness semantics are locked separately below).
    const newSessionId = await waitFor(() => {
      const current = ctx.agentTeam.members().find(status => status.member.memberId === memberId)
      return current !== undefined && current.member.sessionId !== previousSessionId ? current.member.sessionId : undefined
    })
    const liveAfter = await waitFor(() => ctx.agents.get(newSessionId)!)

    // Old-generation invariant: the rollover turn is the only turn that ran a
    // step; the racing follow-up never reached a second model request.
    const oldEvents = liveBefore.session.ownEvents()
    expect(oldEvents.filter(event => event.type === 'step/start').length).toBe(1)
    disposeObserver()
    await raced.promise

    // The carried input is delivered after the handoff; wait for the new
    // generation to surface it before asserting.
    await waitFor(() => {
      const surfaced = liveAfter.session.ownEvents().filter(event => event.type === 'user/message')
      return surfaced.some(event => JSON.stringify((event as { data: { content: readonly unknown[] } }).data.content).includes('Direct follow-up that arrived during the transition')) ? surfaced : undefined
    })
    const userEvents = liveAfter.session.ownEvents().filter(event => event.type === 'user/message')
    const bodies = userEvents.map(event => (event as { data: { content: ReadonlyArray<{ type: string; text?: string }> } }).data.content
      .filter(block => block.type === 'text').map(block => block.text ?? '').join(''))
    const followUpCount = bodies.filter(body => body.includes('Direct follow-up that arrived during the transition')).length
    expect(followUpCount).toBe(1)
    const handoffIndex = bodies.findIndex(body => body.includes('handoff for the gate test'))
    const followUpIndex = bodies.findIndex(body => body.includes('Direct follow-up'))
    expect(handoffIndex).toBeGreaterThanOrEqual(0)
    expect(followUpIndex).toBeGreaterThan(handoffIndex)
  })

  it('rolls the same Member over twice with identical result sequences without id collisions', async () => {
    const adapter = new ScriptedAdapter()
    const { ctx, workspaceId, archived } = await realHarness(adapter)
    const channel = await ctx.agentTeam.createChannel({ requestId: requestId('twice-channel'), workspaceId, name: 'engineering', description: 'Engineering work' })
    const added = await ctx.agentTeam.addMember({ requestId: requestId('twice-add'), workspaceId, handle: 'builder', description: 'Builds the implementation', presetId: 'team-member', channelRefs: [channel.channel.channelRef] })
    const memberId = added.status.member.memberId
    const firstSessionId = added.status.member.sessionId

    // Both generations call context_rollover as their first tool call with the
    // same provider call id, so the folded result seq repeats exactly.
    adapter.enqueue(toolCallResponse('same-call-id', 'context_rollover', { handoff: 'first handoff' }))
    adapter.enqueue(textResponse('first continuation.'))
    ctx.agents.get(firstSessionId)!.followup(createUserMessage({ content: [{ type: 'text', text: 'first' }], source: { kind: 'user' } }))
    const first = await waitFor(() => {
      const current = ctx.agentTeam.members().find(status => status.member.memberId === memberId)
      return current !== undefined && current.member.sessionId !== firstSessionId ? current : undefined
    })
    const secondSessionId = first.member.sessionId

    // Generation 2: wait for the ledger flip AND the new agent's
    // registration before steering input at it — the flip precedes the
    // retire/activate span, so the agent is not yet in ctx.agents when
    // members() first reports the new sessionId.
    adapter.enqueue(toolCallResponse('same-call-id', 'context_rollover', { handoff: 'second handoff' }))
    adapter.enqueue(textResponse('second continuation.'))
    const secondSessionAgent = await waitFor(() => ctx.agents.get(secondSessionId))
    secondSessionAgent.followup(createUserMessage({ content: [{ type: 'text', text: 'second' }], source: { kind: 'user' } }))
    const second = await waitFor(() => {
      const current = ctx.agentTeam.members().find(status => status.member.memberId === memberId)
      return current !== undefined && current.member.sessionId !== secondSessionId ? current : undefined
    })

    // Distinct generations, both archives preserved, and the ledger holds
    // exactly two rollover operations with distinct ids. Archiving rides
    // retirement, which follows the durable flip, so wait for both archives
    // rather than sampling the list straight after the flip.
    expect(second.member.sessionId).not.toBe(firstSessionId)
    expect(second.member.sessionId).not.toBe(secondSessionId)
    await waitForArchived(archived, firstSessionId, secondSessionId)
    expect(archived).not.toContain(second.member.sessionId)
    expect(() => ctx.agentTeam.validateLedger()).not.toThrow()
  })

  it('derives bounded url-safe rollover identities from hostile provider call ids', async () => {
    const adapter = new ScriptedAdapter()
    const { ctx, workspaceId } = await realHarness(adapter)
    const channel = await ctx.agentTeam.createChannel({ requestId: requestId('hostile-channel'), workspaceId, name: 'engineering', description: 'Engineering work' })
    const added = await ctx.agentTeam.addMember({ requestId: requestId('hostile-add'), workspaceId, handle: 'builder', description: 'Builds the implementation', presetId: 'team-member', channelRefs: [channel.channel.channelRef] })
    const memberId = added.status.member.memberId
    const firstSessionId = added.status.member.sessionId

    // Path metacharacters, traversal segments, control characters, and an
    // unbounded length are all legal provider call ids; none of them may
    // reach the derived Session id, and the `:` separator merge must not
    // collide `x:y` with `x-y`.
    const hostileCallId = `../..\\x07${'\u0000'.repeat(3)}~ ${'a'.repeat(5000)}:tail`
    adapter.enqueue(toolCallResponse(hostileCallId, 'context_rollover', { handoff: 'hostile id handoff' }))
    adapter.enqueue(textResponse('continuing after the hostile id.'))
    ctx.agents.get(firstSessionId)!.followup(createUserMessage({ content: [{ type: 'text', text: 'roll over now' }], source: { kind: 'user' } }))
    const first = await waitFor(() => {
      const current = ctx.agentTeam.members().find(status => status.member.memberId === memberId)
      return current !== undefined && current.member.sessionId !== firstSessionId ? current : undefined
    })
    const hostileSessionId = first.member.sessionId
    // Bounded and url-safe: a fixed prefix plus one sha256 hex digest, never
    // the provider id verbatim.
    expect(hostileSessionId).toMatch(/^agent-team-rollover-[0-9a-f]{64}$/)
    expect(hostileSessionId).not.toContain('..')
    expect(hostileSessionId.length).toBeLessThan(120)

    // The `:` merge collision: `x:y` and `x-y` must derive distinct
    // generations even though a naive `replaceAll(':', '-')` would alias them.
    const secondSessionId = hostileSessionId
    // The ledger flip precedes the retire/activate span: wait for the new
    // agent's registration, not just the members() projection.
    adapter.enqueue(toolCallResponse('x:y', 'context_rollover', { handoff: 'colon pair' }))
    adapter.enqueue(textResponse('colon continuation.'))
    const secondSessionAgent = await waitFor(() => ctx.agents.get(secondSessionId))
    secondSessionAgent.followup(createUserMessage({ content: [{ type: 'text', text: 'colon' }], source: { kind: 'user' } }))
    const colon = await waitFor(() => {
      const current = ctx.agentTeam.members().find(status => status.member.memberId === memberId)
      return current !== undefined && current.member.sessionId !== secondSessionId ? current : undefined
    })
    const thirdSessionId = colon.member.sessionId
    // Same flip-to-registration window as above: wait for the agent itself.
    adapter.enqueue(toolCallResponse('x-y', 'context_rollover', { handoff: 'dash pair' }))
    adapter.enqueue(textResponse('dash continuation.'))
    const thirdSessionAgent = await waitFor(() => ctx.agents.get(thirdSessionId))
    thirdSessionAgent.followup(createUserMessage({ content: [{ type: 'text', text: 'dash' }], source: { kind: 'user' } }))
    const dash = await waitFor(() => {
      const current = ctx.agentTeam.members().find(status => status.member.memberId === memberId)
      return current !== undefined && current.member.sessionId !== thirdSessionId ? current : undefined
    })
    expect(dash.member.sessionId).not.toBe(thirdSessionId)
    expect(dash.member.sessionId).toMatch(/^agent-team-rollover-[0-9a-f]{64}$/)
    expect(() => ctx.agentTeam.validateLedger()).not.toThrow()
  })

  it('delivers the handoff first even when unread Team facts exist at rollover time', async () => {
    const adapter = new ScriptedAdapter()
    const { ctx, workspaceId } = await realHarness(adapter)
    const channel = await ctx.agentTeam.createChannel({ requestId: requestId('unread-channel'), workspaceId, name: 'engineering', description: 'Engineering work' })
    const added = await ctx.agentTeam.addMember({ requestId: requestId('unread-add'), workspaceId, handle: 'builder', description: 'Builds the implementation', presetId: 'team-member', channelRefs: [channel.channel.channelRef] })
    const memberId = added.status.member.memberId
    const previousSessionId = added.status.member.sessionId

    // An unread Team fact lands while the rollover turn is still settling:
    // its Inbox notice would ordinarily wake the next turn first, so this is
    // the discriminating window for handoff-first delivery.
    const started = await ctx.agentTeam.sendMessage({ asTask: true, requestId: requestId('unread-task'), workspaceId, channelRef: channel.channel.channelRef, body: 'Unread work that must not preempt the handoff', recipients: [memberId] })
    if (started.kind !== 'committed') throw new Error(`expected committed start, received ${started.kind}`)
    adapter.enqueue(textResponse('acknowledged.'))
    const live = ctx.agents.get(previousSessionId)!
    await waitForIdle(ctx, live)
    await ctx.agentTeam.readThreadForAgent(live, { requestId: requestId('unread-read'), workspaceId, taskRef: started.task!.taskRef })

    adapter.enqueue(toolCallResponse('call-nc', 'context_rollover', { handoff: 'handoff under unread pressure' }))
    adapter.enqueue(textResponse('continuing.'))
    live.followup(createUserMessage({ content: [{ type: 'text', text: 'hand off now' }], source: { kind: 'user' } }))
    // Once the rollover intent is durable, a fresh unread fact arrives; its
    // notice steers the old inbox, which the admission gate must hold back
    // while the handoff leads the new generation.
    const seenResult = Promise.withResolvers<void>()
    let seen = false
    const disposeSeen = ctx.on('session/event', (session, event) => {
      if (session.id !== previousSessionId || event.type !== 'tool/result' || seen) return
      seen = true
      seenResult.resolve()
    })
    await seenResult.promise
    disposeSeen()
    const update = await ctx.agentTeam.reply({ requestId: requestId('unread-update'), workspaceId, taskRef: started.task!.taskRef, body: 'Second unread update', baseRevision: (await ctx.agentTeam.readThreadForAgent(live, { requestId: requestId('unread-read-2'), workspaceId, taskRef: started.task!.taskRef })).thread.revision })
    if (update.kind !== 'committed') throw new Error(`expected committed update, received ${update.kind}`)

    const renewed = await waitFor(() => {
      const current = ctx.agentTeam.members().find(status => status.member.memberId === memberId)
      return current !== undefined && current.member.sessionId !== previousSessionId ? current : undefined
    })
    // The flip precedes the retire/activate span: wait for the new agent's
    // registration before reading its session log.
    const liveAfter = await waitFor(() => ctx.agents.get(renewed.member.sessionId))
    await waitFor(() => liveAfter.session.ownEvents().some(event => event.type === 'user/message') ? true : undefined)
    // The first model-facing user message of the new generation is the
    // handoff snapshot, not the rederived Team Inbox notice.
    const firstUser = liveAfter.session.ownEvents().find(event => event.type === 'user/message')
    expect(firstUser?.type).toBe('user/message')
    if (firstUser?.type !== 'user/message') throw new Error('expected first user message')
    expect(firstUser.data.source).toMatchObject({ kind: AGENT_TEAM_PLUGIN_ID, form: 'snapshot' })
    // The rederived Inbox still arrives afterwards — unread work is not lost.
    await waitFor(() => {
      const events = liveAfter.session.ownEvents().filter(event => event.type === 'user/message')
      return events.some(event => JSON.stringify((event as { data: { content: readonly unknown[] } }).data.content).includes('Team Inbox has unread work')) ? true : undefined
    })
  })

  it('never reports the new Session as active during the rollover commit window', async () => {
    const adapter = new ScriptedAdapter()
    const { ctx, workspaceId } = await realHarness(adapter)
    const channel = await ctx.agentTeam.createChannel({ requestId: requestId('window-channel'), workspaceId, name: 'engineering', description: 'Engineering work' })
    const added = await ctx.agentTeam.addMember({ requestId: requestId('window-add'), workspaceId, handle: 'builder', description: 'Builds the implementation', presetId: 'team-member', channelRefs: [channel.channel.channelRef] })
    const memberId = added.status.member.memberId
    const previousSessionId = added.status.member.sessionId

    adapter.enqueue(toolCallResponse('call-nc', 'context_rollover', { handoff: 'window handoff' }))
    adapter.enqueue(textResponse('continuing.'))
    ctx.agents.get(previousSessionId)!.followup(createUserMessage({ content: [{ type: 'text', text: 'hand off' }], source: { kind: 'user' } }))

    // Observe the exact commit window: the durable rollover operation is
    // visible while the old generation still runs and the new Session does
    // not exist yet. The Member must not report the new binding as active.
    const windowProbe = Promise.withResolvers<void>()
    let probed = false
    const disposeCommitted = ctx.on('agent-team/committed', () => {
      if (probed) return
      const status = ctx.agentTeam.members().find(entry => entry.member.memberId === memberId)
      if (status === undefined || status.member.sessionId === previousSessionId) return
      probed = true
      expect(status.availability).not.toBe('active')
      expect(status.presence).toBe('unavailable')
      expect(status.diagnostic).toMatchObject({ class: 'rollover', detail: 'context rollover in progress' })
      windowProbe.resolve()
    })
    const renewedSessionId = await waitFor(() => {
      const current = ctx.agentTeam.members().find(status => status.member.memberId === memberId)
      return current !== undefined && current.member.sessionId !== previousSessionId ? current.member.sessionId : undefined
    })
    await waitFor(() => ctx.agents.get(renewedSessionId)!)
    disposeCommitted()
    await windowProbe.promise
    // Once activation completes, the same Member reports active again.
    const settled = ctx.agentTeam.members().find(entry => entry.member.memberId === memberId)!
    expect(settled.member.sessionId).toBe(renewedSessionId)
    expect(settled.availability).toBe('active')
  })

describe('Agent Team checkpoint selection and return (ticket 02)', () => {
  it('records a checkpoint at turn N and continues quietly in turn N+1 without an extra model request', async () => {
    const adapter = new ScriptedAdapter()
    const { ctx, workspaceId } = await realHarness(adapter)
    const channel = await ctx.agentTeam.createChannel({ requestId: requestId('cp-channel'), workspaceId, name: 'engineering', description: 'Engineering work' })
    const added = await ctx.agentTeam.addMember({ requestId: requestId('cp-add'), workspaceId, handle: 'builder', description: 'Builds the implementation', presetId: 'team-member', channelRefs: [channel.channel.channelRef] })
    const sessionId = added.status.member.sessionId
    const live = ctx.agents.get(sessionId)!

    // The checkpoint tool result lands in turn 1; concludeTurn closes the
    // turn; the quiet Host continuation opens turn 2; its reply completes it.
    // The scripted adapter answers exactly one model request per turn, so a
    // checkpoint may not add any request beyond the ordinary continuation.
    adapter.enqueue(toolCallResponse('call-cp-1', 'context_checkpoint', { name: 'before-rewrite' }))
    adapter.enqueue(textResponse('continuing after the checkpoint.'))
    const requestCountBefore = adapter.workRequests.length
    live.followup(createUserMessage({ content: [{ type: 'text', text: 'record a checkpoint' }], source: { kind: 'user' } }))
    // Wait until the continuation turn's reply lands, then for true idle.
    await waitFor(() => live.session.ownEvents().some(event => event.type === 'assistant/message') ? true : undefined)
    await live.whenIdle()

    const events = live.session.ownEvents()
    const turns = events.filter(event => event.type === 'turn/start').map(event => (event as { data: { turn: number } }).data.turn)
    expect(turns).toEqual([1, 2])
    // Exactly two model requests: the checkpoint turn and the continuation
    // (the closing declaration rounds sit outside the work-request count).
    expect(adapter.workRequests.length - requestCountBefore).toBe(2)
    // The continuation is the quiet Host notice, delivered as the first
    // message of turn 2.
    const turn2Index = events.findIndex(event => event.type === 'turn/start' && (event as { data: { turn: number } }).data.turn === 2)
    const afterTurn2 = events.slice(turn2Index + 1)
    const firstUser = afterTurn2.find(event => event.type === 'user/message')
    expect(firstUser?.type).toBe('user/message')
    if (firstUser?.type !== 'user/message') throw new Error('expected continuation user message')
    expect(firstUser.data.source).toMatchObject({ kind: AGENT_TEAM_PLUGIN_ID, form: 'snapshot' })
    expect(continuationCheckpointRefOf(firstUser.data)).toBeDefined()
  })

  it('records a checkpoint alongside sibling calls with results settling in model order', async () => {
    const adapter = new ScriptedAdapter()
    const { ctx, workspaceId } = await realHarness(adapter)
    const channel = await ctx.agentTeam.createChannel({ requestId: requestId('sib-channel'), workspaceId, name: 'engineering', description: 'Engineering work' })
    const added = await ctx.agentTeam.addMember({ requestId: requestId('sib-add'), workspaceId, handle: 'builder', description: 'Builds the implementation', presetId: 'team-member', channelRefs: [channel.channel.channelRef] })
    const sessionId = added.status.member.sessionId
    const live = ctx.agents.get(sessionId)!

    // One step carrying two tool calls: the checkpoint plus a sibling
    // team_view. Both results commit in model order before the turn closes,
    // and the checkpoint anchor is that shared turn end. A single streamed
    // response carries both call blocks on distinct block indexes.
    const cpId = ToolCallId('call-sib-cp')
    const viewId = ToolCallId('call-sib-view')
    const cpArguments = JSON.stringify({ name: 'with-sibling' })
    const viewArguments = JSON.stringify({})
    const both = [
      { type: 'block-start', index: 0, blockType: 'tool-call' } as const,
      { type: 'tool-call-delta', index: 0, id: cpId, name: 'context_checkpoint', argumentsDelta: cpArguments } as never,
      { type: 'block-end', index: 0, block: { type: 'tool-call', id: cpId, name: 'context_checkpoint', arguments: cpArguments } } as never,
      { type: 'block-start', index: 1, blockType: 'tool-call' } as const,
      { type: 'tool-call-delta', index: 1, id: viewId, name: 'team_view', argumentsDelta: viewArguments } as never,
      { type: 'block-end', index: 1, block: { type: 'tool-call', id: viewId, name: 'team_view', arguments: viewArguments } } as never,
      { type: 'usage', usage: { inputTokens: 10, outputTokens: 5 } } as const,
      { type: 'finish', reason: { kind: 'tool-calls' } } as const,
    ]
    adapter.enqueue([...both] as never)
    adapter.enqueue(textResponse('both settled.'))
    live.followup(createUserMessage({ content: [{ type: 'text', text: 'checkpoint with a sibling' }], source: { kind: 'user' } }))
    await live.whenIdle()

    const events = live.session.ownEvents()
    const turnEnds = events.filter(event => event.type === 'turn/end')
    expect(turnEnds).toHaveLength(1)
    const results = events.filter(event => event.type === 'tool/result')
    expect(results.length).toBe(2)
    const state = foldTeamContextProjection(events, { sessionId: live.session.id })
    expect(state.checkpoints).toHaveLength(1)
    expect(state.checkpoints[0]!.turnEndSeq).toBe(turnEnds[0]!.seq)
  })

  it('a failed or dangling checkpoint call produces no checkpoint and no quiet follow-up', async () => {
    const adapter = new ScriptedAdapter()
    const { ctx, workspaceId } = await realHarness(adapter)
    const channel = await ctx.agentTeam.createChannel({ requestId: requestId('failcp-channel'), workspaceId, name: 'engineering', description: 'Engineering work' })
    const added = await ctx.agentTeam.addMember({ requestId: requestId('failcp-add'), workspaceId, handle: 'builder', description: 'Builds the implementation', presetId: 'team-member', channelRefs: [channel.channel.channelRef] })
    const sessionId = added.status.member.sessionId
    const live = ctx.agents.get(sessionId)!

    // Malformed arguments (missing name) reject at the schema layer; the
    // turn completes with no checkpoint and no continuation turn opens.
    adapter.enqueue(toolCallResponse('call-fail-cp', 'context_checkpoint', {}))
    adapter.enqueue(textResponse('the checkpoint was rejected; continuing.'))
    live.followup(createUserMessage({ content: [{ type: 'text', text: 'try a broken checkpoint' }], source: { kind: 'user' } }))
    await waitForIdle(ctx, live)
    await new Promise(resolve => setTimeout(resolve, 60))

    const events = live.session.ownEvents()
    const turns = events.filter(event => event.type === 'turn/start')
    expect(turns).toHaveLength(1)
    const state = foldTeamContextProjection(events, { sessionId: live.session.id })
    expect(state.checkpoints).toHaveLength(0)
    expect(state.continuations).toHaveLength(0)
  })

  it('returns the bounded structural timeline with restorable checkpoints and priced boundaries', async () => {
    const adapter = new ScriptedAdapter()
    const { ctx, workspaceId } = await realHarness(adapter)
    const channel = await ctx.agentTeam.createChannel({ requestId: requestId('tl-channel'), workspaceId, name: 'engineering', description: 'Engineering work' })
    const added = await ctx.agentTeam.addMember({ requestId: requestId('tl-add'), workspaceId, handle: 'builder', description: 'Builds the implementation', presetId: 'team-member', channelRefs: [channel.channel.channelRef] })
    const sessionId = added.status.member.sessionId
    const live = ctx.agents.get(sessionId)!

    // Record two checkpoints, then read the timeline through the tool. Each
    // checkpoint turn is followed by a quiet continuation turn, so wait for
    // the continuation's reply before recording the next anchor.
    const continuationReplies = (text: string) => () => live.session.ownEvents().some(event => {
      if (event.type !== 'assistant/message') return false
      return JSON.stringify(event.data.message.content).includes(text)
    }) ? true : undefined
    adapter.enqueue(toolCallResponse('call-tl-cp1', 'context_checkpoint', { name: 'first anchor' }))
    adapter.enqueue(textResponse('one.'))
    live.followup(createUserMessage({ content: [{ type: 'text', text: 'checkpoint one' }], source: { kind: 'user' } }))
    await waitFor(continuationReplies('one.'))
    await live.whenIdle()
    adapter.enqueue(toolCallResponse('call-tl-cp2', 'context_checkpoint', { name: 'second anchor' }))
    adapter.enqueue(textResponse('two.'))
    live.followup(createUserMessage({ content: [{ type: 'text', text: 'checkpoint two' }], source: { kind: 'user' } }))
    await waitFor(continuationReplies('two.'))
    await live.whenIdle()

    const timeline = await ctx.agentTeam.contextTimelineForAgent(live, { memberId: added.status.member.memberId })
    expect(timeline.items.length).toBeGreaterThanOrEqual(2)
    const refs = timeline.items.map(item => item.checkpointRef)
    expect(refs).toContain(checkpointRefFor(sessionId, 'call-tl-cp1'))
    expect(refs).toContain(checkpointRefFor(sessionId, 'call-tl-cp2'))
    // Newest first, head present, every agent checkpoint restorable.
    const first = timeline.items.find(item => item.checkpointRef === checkpointRefFor(sessionId, 'call-tl-cp1'))!
    const second = timeline.items.find(item => item.checkpointRef === checkpointRefFor(sessionId, 'call-tl-cp2'))!
    expect(first.restorable).toBe(true)
    expect(second.restorable).toBe(true)
    expect(timeline.items.findIndex(item => item.checkpointRef === checkpointRefFor(sessionId, 'call-tl-cp2'))).toBeLessThan(timeline.items.findIndex(item => item.checkpointRef === checkpointRefFor(sessionId, 'call-tl-cp1')))
    const head = timeline.items.find(item => item.source === 'head')
    expect(head).toBeDefined()
    expect(head!.restorable).toBe(false)
    // A current-generation anchor's discarded estimate is the measured usage
    // beyond the anchor (the suffix a return would drop), never the whole
    // current usage; retained + discarded equals the measurement.
    expect(first.discardedTokens).toBe(Math.max(0, timeline.usageTokens - first.retainedTokens))
    expect(first.retainedTokens + first.discardedTokens).toBeLessThanOrEqual(timeline.usageTokens)
    // The limit bounds the list.
    const limited = await ctx.agentTeam.contextTimelineForAgent(live, { memberId: added.status.member.memberId, limit: 1 })
    expect(limited.items).toHaveLength(1)
  })

  it('marks the timeline incomplete at an unreadable ancestor without touching Member availability', async () => {
    const adapter = new ScriptedAdapter()
    const { ctx, workspaceId } = await realHarness(adapter)
    const channel = await ctx.agentTeam.createChannel({ requestId: requestId('tl-inc-channel'), workspaceId, name: 'engineering', description: 'Engineering Work' })
    const added = await ctx.agentTeam.addMember({ requestId: requestId('tl-inc-add'), workspaceId, handle: 'builder', description: 'Builds the implementation', presetId: 'team-member', channelRefs: [channel.channel.channelRef] })
    const memberId = added.status.member.memberId
    const firstSessionId = added.status.member.sessionId

    // Generation 1 runs a turn, then a fresh rollover archives it as the
    // new generation's lineage ancestor.
    const live = ctx.agents.get(firstSessionId)!
    adapter.enqueue(textResponse('gen1 work.'))
    live.followup(createUserMessage({ content: [{ type: 'text', text: 'gen1 work' }], source: { kind: 'user' } }))
    await waitFor(() => live.session.ownEvents().some(event => event.type === 'assistant/message') ? true : undefined)
    await live.whenIdle()
    adapter.enqueue(toolCallResponse('call-tl-inc-nc', 'context_rollover', { handoff: 'gen2 handoff' }))
    adapter.enqueue(textResponse('gen2 starting.'))
    live.followup(createUserMessage({ content: [{ type: 'text', text: 'roll over' }], source: { kind: 'user' } }))
    const renewed = await waitFor(() => {
      const current = ctx.agentTeam.members().find(status => status.member.memberId === memberId)
      return current !== undefined && current.member.sessionId !== firstSessionId ? current : undefined
    })
    const next = await waitFor(() => ctx.agents.get(renewed.member.sessionId)!)
    await waitFor(() => next.session.ownEvents().some(event => event.type === 'user/message') ? true : undefined)
    await next.whenIdle()

    // The archived ancestor becomes unreadable: the timeline must record
    // where and why history stopped instead of silently ending, and the
    // Member's availability must not change — an ancestor read is history,
    // not a current-binding fact.
    const realOpen = ctx.sessionPersistence.open.bind(ctx.sessionPersistence)
    ctx.sessionPersistence.open = async (id, access, options) => {
      if (id === firstSessionId) throw new SessionFormatUnsupportedError('cannot safely transform unclassified message source (test seam)')
      return realOpen(id, access, options)
    }
    const timeline = await ctx.agentTeam.contextTimelineForAgent(next, { memberId, limit: 24 })
    expect(timeline.incompleteFrom).toMatchObject({ sessionId: firstSessionId, reason: expect.stringMatching(/^refused: /) })
    expect(timeline.items.length).toBeGreaterThan(0)
    // A generation opens on its handoff boundary: it is read with Team's own
    // source vocabulary and is never a return target, so a return into the
    // generation's opening is refused with a reason that names the source.
    const handoff = timeline.items.find(item => item.source === 'handoff')
    expect(handoff).toMatchObject({ name: 'context handoff', restorable: false, reason: "source 'handoff' is not a restorable checkpoint" })
    const status = ctx.agentTeam.members().find(entry => entry.member.memberId === memberId)!
    expect(status.availability).toBe('active')
    expect(status.presence).not.toBe('unavailable')
  })

  it('returns to a checkpoint through context_rollover: exact seed prefix, handoff first, seed lineage', async () => {
    const adapter = new ScriptedAdapter()
    const { ctx, workspaceId, archived } = await realHarness(adapter)
    const channel = await ctx.agentTeam.createChannel({ requestId: requestId('ret-channel'), workspaceId, name: 'engineering', description: 'Engineering work' })
    const added = await ctx.agentTeam.addMember({ requestId: requestId('ret-add'), workspaceId, handle: 'builder', description: 'Builds the implementation', presetId: 'team-member', channelRefs: [channel.channel.channelRef] })
    const memberId = added.status.member.memberId
    const firstSessionId = added.status.member.sessionId

    // Turn 1 records the anchor; the continuation answers; turn 3+ makes
    // noise worth discarding; then the model returns to the anchor. Wait on
    // the continuation's reply text so the anchor turn is fully resolved
    // before its prefix is captured.
    adapter.enqueue(toolCallResponse('call-ret-cp', 'context_checkpoint', { name: 'good state' }))
    adapter.enqueue(textResponse('anchored.'))
    const live = ctx.agents.get(firstSessionId)!
    live.followup(createUserMessage({ content: [{ type: 'text', text: 'record the anchor' }], source: { kind: 'user' } }))
    await waitFor(() => live.session.ownEvents().some(event => {
      if (event.type !== 'assistant/message') return false
      return JSON.stringify(event.data.message.content).includes('anchored.')
    }) ? true : undefined)
    await live.whenIdle()
    const anchorEvents = live.session.ownEvents().length
    const anchorTurnEndSeq = foldTeamContextProjection(live.session.ownEvents(), { sessionId: live.session.id }).checkpoints[0]!.turnEndSeq

    adapter.enqueue(textResponse('noisy branch work.'))
    live.followup(createUserMessage({ content: [{ type: 'text', text: 'now make some noise' }], source: { kind: 'user' } }))
    await waitFor(() => live.session.ownEvents().filter(event => event.type === 'assistant/message').length >= 2 ? true : undefined)
    await live.whenIdle()
    expect(live.session.ownEvents().length).toBeGreaterThan(anchorEvents)

    // Return to the anchor with a handoff bridging the discarded branch.
    adapter.enqueue(toolCallResponse('call-ret-nc', 'context_rollover', { handoff: 'The noisy branch failed; resume from the anchor.', checkpointRef: checkpointRefFor(firstSessionId, 'call-ret-cp') }))
    adapter.enqueue(textResponse('resumed from the anchor.'))
    live.followup(createUserMessage({ content: [{ type: 'text', text: 'return to the anchor' }], source: { kind: 'user' } }))
    const renewed = await waitFor(() => {
      const current = ctx.agentTeam.members().find(status => status.member.memberId === memberId)
      return current !== undefined && current.member.sessionId !== firstSessionId ? current : undefined
    })
    const newSessionId = renewed.member.sessionId
    const next = await waitFor(() => ctx.agents.get(newSessionId)!)

    // Seeded lineage: parent is the seed source (the same Session here),
    // isSeeded is set, and the inherited prefix is exactly the anchor cut.
    expect(next.session.header.parentSession).toBe(firstSessionId)
    expect(next.session.inheritedEventCount).toBe(anchorTurnEndSeq + 1)
    const own = next.session.ownEvents()
    const inherited = next.session.snapshotEvents(0 as never, next.session.inheritedEventCount)
    // The inherited prefix ends on the anchor's turn end; nothing later.
    expect(inherited.at(-1)!.seq).toBe(anchorTurnEndSeq)
    // The handoff is the first own model-facing context. The binding flip
    // precedes the handoff delivery (the swap steers it after activation);
    // wait for the delivered event before asserting on it. Probe ownEvents()
    // fresh each round — the snapshot taken above predates the handoff append
    // whenever the agent registers before the steering lands, and polling a
    // stale snapshot would never observe it.
    await waitFor(() => next.session.ownEvents().some(event => event.type === 'user/message') ? true : undefined)
    const firstUser = next.session.ownEvents().find(event => event.type === 'user/message')
    expect(firstUser?.type).toBe('user/message')
    if (firstUser?.type !== 'user/message') throw new Error('expected handoff')
    expect(handoffOf(firstUser.data)).toMatchObject({ checkpointRef: checkpointRefFor(firstSessionId, 'call-ret-cp') })
    expect((firstUser.data.content[0] as { text: string }).text).toContain('resume from the anchor')
    // Inherited historical intent stays inert: the inherited prefix's
    // checkpoint history is visible, but no continuation or rollover is
    // rescheduled from it.
    const state = foldTeamContextProjection(own, { sessionId: next.session.id, inheritedEventCount: next.session.inheritedEventCount })
    expect(state.pending).toBeNull()
    expect(state.continuations).toHaveLength(0)
    // The old generation archived; the ledger records the seed fields.
    await waitForArchived(archived, firstSessionId)
    expect(() => ctx.agentTeam.validateLedger()).not.toThrow()
  })
})

describe('Agent Team checkpoint lineage (ticket 02 ancestors)', () => {
  it('returns to a checkpoint in an archived ancestor: seed from the ancestor, archive only the previous active', async () => {
    const adapter = new ScriptedAdapter()
    const { ctx, workspaceId, archived } = await realHarness(adapter)
    const channel = await ctx.agentTeam.createChannel({ requestId: requestId('anc-channel'), workspaceId, name: 'engineering', description: 'Engineering work' })
    const added = await ctx.agentTeam.addMember({ requestId: requestId('anc-add'), workspaceId, handle: 'builder', description: 'Builds the implementation', presetId: 'team-member', channelRefs: [channel.channel.channelRef] })
    const memberId = added.status.member.memberId
    const firstSessionId = added.status.member.sessionId

    // Generation 1: record the anchor, let its continuation settle.
    adapter.enqueue(toolCallResponse('call-anc-cp', 'context_checkpoint', { name: 'gen1 anchor' }))
    adapter.enqueue(textResponse('gen1 anchored.'))
    const gen1 = ctx.agents.get(firstSessionId)!
    gen1.followup(createUserMessage({ content: [{ type: 'text', text: 'record the gen1 anchor' }], source: { kind: 'user' } }))
    await waitFor(() => gen1.session.ownEvents().some(event => {
      if (event.type !== 'assistant/message') return false
      return JSON.stringify(event.data.message.content).includes('gen1 anchored.')
    }) ? true : undefined)
    await gen1.whenIdle()

    // Fresh rollover into generation 2 (no checkpoint): the anchor stays in
    // generation 1, which becomes an archived ancestor.
    adapter.enqueue(toolCallResponse('call-anc-fresh', 'context_rollover', { handoff: 'gen2 handoff' }))
    adapter.enqueue(textResponse('gen2 running.'))
    gen1.followup(createUserMessage({ content: [{ type: 'text', text: 'roll over fresh' }], source: { kind: 'user' } }))
    const gen2Status = await waitFor(() => {
      const current = ctx.agentTeam.members().find(status => status.member.memberId === memberId)
      return current !== undefined && current.member.sessionId !== firstSessionId ? current : undefined
    })
    const secondSessionId = gen2Status.member.sessionId
    const gen2 = await waitFor(() => ctx.agents.get(secondSessionId)!)
    await waitFor(() => gen2.session.ownEvents().some(event => event.type === 'user/message') ? true : undefined)
    await gen2.whenIdle()
    expect(archived).toContain(firstSessionId)

    // Generation 2 makes noise, then returns to the archived ancestor's
    // anchor. The seed source is generation 1 (the ancestor), while the
    // previous active Session (generation 2) archives separately.
    adapter.enqueue(textResponse('gen2 noise.'))
    gen2.followup(createUserMessage({ content: [{ type: 'text', text: 'gen2 noise' }], source: { kind: 'user' } }))
    await waitFor(() => gen2.session.ownEvents().filter(event => event.type === 'assistant/message').length >= 2 ? true : undefined)
    await gen2.whenIdle()

    adapter.enqueue(toolCallResponse('call-anc-return', 'context_rollover', { handoff: 'Return to the gen1 anchor; the gen2 branch is discarded.', checkpointRef: checkpointRefFor(firstSessionId, 'call-anc-cp') }))
    adapter.enqueue(textResponse('resumed from the ancestor anchor.'))
    gen2.followup(createUserMessage({ content: [{ type: 'text', text: 'return to the ancestor anchor' }], source: { kind: 'user' } }))
    const gen3Status = await waitFor(() => {
      const current = ctx.agentTeam.members().find(status => status.member.memberId === memberId)
      return current !== undefined && current.member.sessionId !== secondSessionId ? current : undefined
    })
    const thirdSessionId = gen3Status.member.sessionId
    const gen3 = await waitFor(() => ctx.agents.get(thirdSessionId)!)

    // Lineage: the seed parent is the archived ancestor (generation 1),
    // and both the ancestor and the previous active generation stay
    // archived — the ledger keeps them distinct.
    expect(gen3.session.header.parentSession).toBe(firstSessionId)
    expect(gen3.session.inheritedEventCount).toBeGreaterThan(0)
    await waitForArchived(archived, firstSessionId, secondSessionId)
    expect(archived).not.toContain(thirdSessionId)
    // The inherited prefix is exactly the ancestor's anchor cut.
    const gen1Fold = foldTeamContextProjection(gen1.session.ownEvents(), { sessionId: firstSessionId })
    const anchor = gen1Fold.checkpoints.find(entry => entry.checkpointRef === checkpointRefFor(firstSessionId, 'call-anc-cp'))!
    expect(gen3.session.inheritedEventCount).toBe(anchor.turnEndSeq + 1)
    // The handoff is the first own model-facing context of generation 3.
    // The binding flip precedes the handoff delivery; wait for the event.
    await waitFor(() => gen3.session.ownEvents().some(event => event.type === 'user/message') ? true : undefined)
    const firstOwnUser = gen3.session.ownEvents().find(event => event.type === 'user/message')
    expect(firstOwnUser?.type).toBe('user/message')
    if (firstOwnUser?.type !== 'user/message') throw new Error('expected handoff')
    expect(handoffOf(firstOwnUser.data)).toMatchObject({ checkpointRef: checkpointRefFor(firstSessionId, 'call-anc-cp') })
    expect(() => ctx.agentTeam.validateLedger()).not.toThrow()
  })

  it('delivers a checkpoint continuation exactly once across Host restarts', async () => {
    const adapter = new ScriptedAdapter()
    const { ctx, workspaceId, teamFiber: initialFiber } = await realHarness(adapter)
    const channel = await ctx.agentTeam.createChannel({ requestId: requestId('repair-channel'), workspaceId, name: 'engineering', description: 'Engineering work' })
    const added = await ctx.agentTeam.addMember({ requestId: requestId('repair-add'), workspaceId, handle: 'builder', description: 'Builds the implementation', presetId: 'team-member', channelRefs: [channel.channel.channelRef] })
    const sessionId = added.status.member.sessionId

    // Record a checkpoint; its quiet continuation may deliver before or
    // after the crash point — the discriminating invariant is that restarts
    // never duplicate it, because the projection's delivery record is
    // durable and the repair path reads it before scheduling.
    adapter.enqueue(toolCallResponse('call-repair-cp', 'context_checkpoint', { name: 'pre-crash anchor' }))
    const live = ctx.agents.get(sessionId)!
    live.followup(createUserMessage({ content: [{ type: 'text', text: 'checkpoint before the crash' }], source: { kind: 'user' } }))
    await waitFor(() => foldTeamContextProjection(live.session.ownEvents(), { sessionId: live.session.id }).checkpoints.some(entry => entry.turnEndSeq !== -1) ? true : undefined)
    await live.whenIdle()
    await new Promise(resolve => setTimeout(resolve, 50))
    const deliveredBeforeRestart = live.session.ownEvents().filter(event => event.type === 'user/message'
      && isCheckpointContinuationMessage(event.data)).length
    expect(deliveredBeforeRestart).toBeLessThanOrEqual(1)

    // Host restart on the same harness: the plugin remounts, the persisted
    // session replays, and the repair path may deliver one continuation for
    // a resolved-but-undelivered checkpoint — never a second one on top of
    // a delivered record. Each remount returns its own fiber; dispose the
    // current one, not the stale first-generation handle.
    adapter.enqueue(textResponse('repaired continuation.'))
    await ctx.agentTeam.suspendMember({ requestId: requestId('repair-suspend'), memberId: added.status.member.memberId })
    await initialFiber.dispose()
    await new Promise(resolve => setImmediate(resolve))
    const secondFiber = await ctx.plugin(AgentTeam)
    await ctx.agentTeam.resumeMember({ requestId: requestId('repair-resume'), memberId: added.status.member.memberId })
    const resumed = await waitFor(() => {
      const agent = ctx.agents.get(sessionId)
      return agent !== undefined && agent.status === 'idle' ? agent : undefined
    })
    await waitFor(() => resumed.session.ownEvents().some(event => event.type === 'user/message'
      && isCheckpointContinuationMessage(event.data)) ? true : undefined)
    await resumed.whenIdle()
    const continuations = resumed.session.ownEvents().filter(event => event.type === 'user/message'
      && isCheckpointContinuationMessage(event.data))
    expect(continuations).toHaveLength(1)

    // Restarting again does not duplicate the delivered continuation: the
    // projection's delivery record is durable.
    await ctx.agentTeam.suspendMember({ requestId: requestId('repair-suspend2'), memberId: added.status.member.memberId })
    await secondFiber.dispose()
    await new Promise(resolve => setImmediate(resolve))
    await ctx.plugin(AgentTeam)
    await ctx.agentTeam.resumeMember({ requestId: requestId('repair-resume2'), memberId: added.status.member.memberId })
    const resumed2 = await waitFor(() => {
      const agent = ctx.agents.get(sessionId)
      return agent !== undefined && agent.status === 'idle' ? agent : undefined
    })
    await new Promise(resolve => setTimeout(resolve, 150))
    const continuations2 = resumed2.session.ownEvents().filter(event => event.type === 'user/message'
      && isCheckpointContinuationMessage(event.data))
    expect(continuations2).toHaveLength(1)
  })
})

describe('Agent Team pressure policy integration (ticket 03)', () => {
  it('task acceptance no longer schedules standalone auto compaction', async () => {
    const adapter = new ScriptedAdapter()
    const { ctx, workspaceId, pressureState } = await realHarness(adapter)
    const channel = await ctx.agentTeam.createChannel({ requestId: requestId('noauto-channel'), workspaceId, name: 'engineering', description: 'Engineering work' })
    const added = await ctx.agentTeam.addMember({ requestId: requestId('noauto-add'), workspaceId, handle: 'builder', description: 'Builds the implementation', presetId: 'team-member', channelRefs: [channel.channel.channelRef] })
    const memberId = added.status.member.memberId
    pressureState.usageTokens = 0
    const started = await ctx.agentTeam.sendMessage({ asTask: true, requestId: requestId('noauto-task'), workspaceId, channelRef: channel.channel.channelRef, body: 'Investigate the release', recipients: [memberId] })
    if (started.kind !== 'committed') throw new Error(`expected committed start, received ${started.kind}`)
    const live = ctx.agents.get(added.status.member.sessionId)!
    await waitForIdle(ctx, live)
    const read = await ctx.agentTeam.readThreadForAgent(live, { requestId: requestId('noauto-read'), workspaceId, taskRef: started.task!.taskRef })
    const claim = await ctx.agentTeam.changeClaimForAgent(live, { requestId: requestId('noauto-claim'), workspaceId, taskRef: started.task!.taskRef, action: 'claim', baseRevision: read.thread.revision, direction: 'own the fix' })
    if (claim.kind !== 'committed') throw new Error(`expected committed claim, received ${claim.kind}`)
    const humanRead = await ctx.agentTeam.readThread({ requestId: requestId('noauto-human-read'), workspaceId, taskRef: started.task!.taskRef })
    const accepted = await ctx.agentTeam.changeTask({ requestId: requestId('noauto-accept'), workspaceId, taskRef: started.task!.taskRef, action: 'accept', baseRevision: humanRead.thread.revision })
    if (accepted.kind !== 'committed') throw new Error(`expected committed accept, received ${accepted.kind}`)
    // The Member stays available with no compaction failure: acceptance is
    // a semantic cue, never an unconditional summarization job. The
    // compaction diagnostic surface is empty (no memberFailures entry).
    const status = ctx.agentTeam.members().find(entry => entry.member.memberId === memberId)!
    expect(status.availability).toBe('active')
    expect(status.presence === 'available' || status.presence === 'working').toBe(true)
    expect(() => ctx.agentTeam.validateLedger()).not.toThrow()
  })

  it('enriches an unread accept read with three-tier context advice priced by the current route', async () => {
    const adapter = new ScriptedAdapter()
    const { ctx, workspaceId, pressureState } = await realHarness(adapter)
    const channel = await ctx.agentTeam.createChannel({ requestId: requestId('advice-channel'), workspaceId, name: 'engineering', description: 'Engineering work' })
    const added = await ctx.agentTeam.addMember({ requestId: requestId('advice-add'), workspaceId, handle: 'builder', description: 'Builds the implementation', presetId: 'team-member', channelRefs: [channel.channel.channelRef] })
    const memberId = added.status.member.memberId
    const started = await ctx.agentTeam.sendMessage({ asTask: true, requestId: requestId('advice-task'), workspaceId, channelRef: channel.channel.channelRef, body: 'Ship the feature', recipients: [memberId] })
    if (started.kind !== 'committed') throw new Error(`expected committed start, received ${started.kind}`)
    const live = ctx.agents.get(added.status.member.sessionId)!
    await waitForIdle(ctx, live)
    const memberRead = await ctx.agentTeam.readThreadForAgent(live, { requestId: requestId('advice-member-read'), workspaceId, taskRef: started.task!.taskRef })
    const claimed = await ctx.agentTeam.changeClaimForAgent(live, { requestId: requestId('advice-claim'), workspaceId, taskRef: started.task!.taskRef, action: 'claim', baseRevision: memberRead.thread.revision, direction: 'own it' })
    if (claimed.kind !== 'committed') throw new Error(`expected committed claim, received ${claimed.kind}`)
    const readDone = await ctx.agentTeam.readThreadForAgent(live, { requestId: requestId('advice-done-read'), workspaceId, taskRef: started.task!.taskRef })
    const done = await ctx.agentTeam.changeClaimForAgent(live, { requestId: requestId('advice-done'), workspaceId, taskRef: started.task!.taskRef, action: 'done', claimRef: (claimed as { claim: { claimRef: AgentTeamClaimRef } }).claim.claimRef, baseRevision: readDone.thread.revision })
    if (done.kind !== 'committed') throw new Error(`expected committed done, received ${done.kind}`)
    const humanRead = await ctx.agentTeam.readThread({ requestId: requestId('advice-human-read'), workspaceId, taskRef: started.task!.taskRef })
    const accepted = await ctx.agentTeam.changeTask({ requestId: requestId('advice-accept'), workspaceId, taskRef: started.task!.taskRef, action: 'accept', baseRevision: humanRead.thread.revision })
    if (accepted.kind !== 'committed') throw new Error(`expected committed accept, received ${accepted.kind}`)

    // Tier boundary: 186,367 (just below the task-boundary threshold — 64%
    // of the 291,200 handoff budget priced by this 320K window route) keeps
    // the context.
    pressureState.usageTokens = 186_367
    const keep = await ctx.agentTeam.readThreadForAgent(live, { requestId: requestId('advice-read-keep'), workspaceId, taskRef: started.task!.taskRef })
    expect(keep.contextAdvice).toMatchObject({ action: 'keep', usageTokens: 186_367, taskBoundaryThreshold: 186_368, handoffAt: 291_200 })
    expect(keep.contextAdvice?.guidance).toContain('do not create a redundant checkpoint')

    // A repeat read after the unread batch was consumed carries no advice:
    // one acceptance advises once, through the read that acknowledged it.
    const repeat = await ctx.agentTeam.readThreadForAgent(live, { requestId: requestId('advice-read-repeat'), workspaceId, taskRef: started.task!.taskRef })
    expect(repeat.contextAdvice).toBeUndefined()

    // 186,368 exactly: advise a fresh rollover after closeout. Each tier is
    // priced through its own acceptance: the Task is reopened and accepted
    // again so the acknowledging read re-establishes the trigger.
    pressureState.usageTokens = 186_368
    const reopenedForRollover = await ctx.agentTeam.changeTask({ requestId: requestId('advice-reopen-rollover'), workspaceId, taskRef: started.task!.taskRef, action: 'reopen', baseRevision: repeat.thread.revision })
    if (reopenedForRollover.kind !== 'committed') throw new Error(`expected committed reopen, received ${reopenedForRollover.kind}`)
    const memberReadRollover = await ctx.agentTeam.readThreadForAgent(live, { requestId: requestId('advice-member-read-rollover'), workspaceId, taskRef: started.task!.taskRef })
    const claimedRollover = await ctx.agentTeam.changeClaimForAgent(live, { requestId: requestId('advice-claim-rollover'), workspaceId, taskRef: started.task!.taskRef, action: 'claim', baseRevision: memberReadRollover.thread.revision, direction: 'own it for rollover' })
    if (claimedRollover.kind !== 'committed') throw new Error(`expected committed claim, received ${claimedRollover.kind}`)
    const readDoneRollover = await ctx.agentTeam.readThreadForAgent(live, { requestId: requestId('advice-done-read-rollover'), workspaceId, taskRef: started.task!.taskRef })
    const doneRollover = await ctx.agentTeam.changeClaimForAgent(live, { requestId: requestId('advice-done-rollover'), workspaceId, taskRef: started.task!.taskRef, action: 'done', claimRef: (claimedRollover as { claim: { claimRef: AgentTeamClaimRef } }).claim.claimRef, baseRevision: readDoneRollover.thread.revision })
    if (doneRollover.kind !== 'committed') throw new Error(`expected committed done, received ${doneRollover.kind}`)
    const humanReadRollover = await ctx.agentTeam.readThread({ requestId: requestId('advice-human-read-rollover'), workspaceId, taskRef: started.task!.taskRef })
    const acceptedRollover = await ctx.agentTeam.changeTask({ requestId: requestId('advice-accept-rollover'), workspaceId, taskRef: started.task!.taskRef, action: 'accept', baseRevision: humanReadRollover.thread.revision })
    if (acceptedRollover.kind !== 'committed') throw new Error(`expected committed accept, received ${acceptedRollover.kind}`)
    const rollover = await ctx.agentTeam.readThreadForAgent(live, { requestId: requestId('advice-read-rollover'), workspaceId, taskRef: started.task!.taskRef })
    expect(rollover.contextAdvice?.action).toBe('rollover')
    expect(rollover.contextAdvice?.guidance).toContain('context_rollover')

    // At the handoff budget the tier escalates to handoff-now.
    pressureState.usageTokens = 291_200
    const rolloverRepeat = await ctx.agentTeam.readThreadForAgent(live, { requestId: requestId('advice-read-rollover-repeat'), workspaceId, taskRef: started.task!.taskRef })
    expect(rolloverRepeat.contextAdvice).toBeUndefined()
    const reopened = await ctx.agentTeam.changeTask({ requestId: requestId('advice-reopen'), workspaceId, taskRef: started.task!.taskRef, action: 'reopen', baseRevision: rolloverRepeat.thread.revision })
    if (reopened.kind !== 'committed') throw new Error(`expected committed reopen, received ${reopened.kind}`)
    const memberRead2 = await ctx.agentTeam.readThreadForAgent(live, { requestId: requestId('advice-member-read-2'), workspaceId, taskRef: started.task!.taskRef })
    const claimed2 = await ctx.agentTeam.changeClaimForAgent(live, { requestId: requestId('advice-claim-2'), workspaceId, taskRef: started.task!.taskRef, action: 'claim', baseRevision: memberRead2.thread.revision, direction: 'own it again' })
    if (claimed2.kind !== 'committed') throw new Error(`expected committed claim, received ${claimed2.kind}`)
    const readDone2 = await ctx.agentTeam.readThreadForAgent(live, { requestId: requestId('advice-done-read-2'), workspaceId, taskRef: started.task!.taskRef })
    const done2 = await ctx.agentTeam.changeClaimForAgent(live, { requestId: requestId('advice-done-2'), workspaceId, taskRef: started.task!.taskRef, action: 'done', claimRef: (claimed2 as { claim: { claimRef: AgentTeamClaimRef } }).claim.claimRef, baseRevision: readDone2.thread.revision })
    if (done2.kind !== 'committed') throw new Error(`expected committed done, received ${done2.kind}`)
    const humanRead2 = await ctx.agentTeam.readThread({ requestId: requestId('advice-human-read-2'), workspaceId, taskRef: started.task!.taskRef })
    const accepted2 = await ctx.agentTeam.changeTask({ requestId: requestId('advice-accept-2'), workspaceId, taskRef: started.task!.taskRef, action: 'accept', baseRevision: humanRead2.thread.revision })
    if (accepted2.kind !== 'committed') throw new Error(`expected committed accept, received ${accepted2.kind}`)
    const handoffNow = await ctx.agentTeam.readThreadForAgent(live, { requestId: requestId('advice-read-now'), workspaceId, taskRef: started.task!.taskRef })
    expect(handoffNow.contextAdvice?.action).toBe('handoff-now')

    // A reopen-after-accept that is still unread must NOT advise: the Task is
    // open again, the acceptance no longer stands.
    const reopened2 = await ctx.agentTeam.changeTask({ requestId: requestId('advice-reopen-2'), workspaceId, taskRef: started.task!.taskRef, action: 'reopen', baseRevision: handoffNow.thread.revision })
    if (reopened2.kind !== 'committed') throw new Error(`expected committed reopen, received ${reopened2.kind}`)
    const staleAcceptRead = await ctx.agentTeam.readThreadForAgent(live, { requestId: requestId('advice-read-stale'), workspaceId, taskRef: started.task!.taskRef })
    expect(staleAcceptRead.contextAdvice).toBeUndefined()

    expect(() => ctx.agentTeam.validateLedger()).not.toThrow()
  })

  it('prices the accept advice threshold from a narrow route and degrades to unavailable when measurement fails', async () => {
    const adapter = new ScriptedAdapter()
    const { ctx, workspaceId, pressureState } = await realHarness(adapter)
    const channel = await ctx.agentTeam.createChannel({ requestId: requestId('narrow-advice-channel'), workspaceId, name: 'engineering', description: 'Engineering work' })
    const added = await ctx.agentTeam.addMember({ requestId: requestId('narrow-advice-add'), workspaceId, handle: 'builder', description: 'Builds the implementation', presetId: 'team-member', channelRefs: [channel.channel.channelRef] })
    const memberId = added.status.member.memberId
    adapter.resolveModelWindow = (model: string) => model === 'narrow' ? 112_000 : 320_000
    await ctx.agentTeam.updateMember({ requestId: requestId('narrow-advice-pin'), memberId, handle: 'builder', description: 'Builds the implementation', model: { provider: 'mock', model: 'narrow' } })
    pressureState.usageTokens = 0
    const started = await ctx.agentTeam.sendMessage({ asTask: true, requestId: requestId('narrow-advice-task'), workspaceId, channelRef: channel.channel.channelRef, body: 'Ship it', recipients: [memberId] })
    if (started.kind !== 'committed') throw new Error(`expected committed start, received ${started.kind}`)
    const live = ctx.agents.get(added.status.member.sessionId)!
    await waitForIdle(ctx, live)
    const memberRead = await ctx.agentTeam.readThreadForAgent(live, { requestId: requestId('narrow-advice-read-claim'), workspaceId, taskRef: started.task!.taskRef })
    const claimed = await ctx.agentTeam.changeClaimForAgent(live, { requestId: requestId('narrow-advice-claim'), workspaceId, taskRef: started.task!.taskRef, action: 'claim', baseRevision: memberRead.thread.revision, direction: 'narrow route' })
    if (claimed.kind !== 'committed') throw new Error(`expected committed claim, received ${claimed.kind}`)
    const readDone = await ctx.agentTeam.readThreadForAgent(live, { requestId: requestId('narrow-advice-read-done'), workspaceId, taskRef: started.task!.taskRef })
    const done = await ctx.agentTeam.changeClaimForAgent(live, { requestId: requestId('narrow-advice-done'), workspaceId, taskRef: started.task!.taskRef, action: 'done', claimRef: (claimed as { claim: { claimRef: AgentTeamClaimRef } }).claim.claimRef, baseRevision: readDone.thread.revision })
    if (done.kind !== 'committed') throw new Error(`expected committed done, received ${done.kind}`)
    const humanRead = await ctx.agentTeam.readThread({ requestId: requestId('narrow-advice-human-read'), workspaceId, taskRef: started.task!.taskRef })
    const accepted = await ctx.agentTeam.changeTask({ requestId: requestId('narrow-advice-accept'), workspaceId, taskRef: started.task!.taskRef, action: 'accept', baseRevision: humanRead.thread.revision })
    if (accepted.kind !== 'committed') throw new Error(`expected committed accept, received ${accepted.kind}`)

    // Narrow route (112K window → 96K hard limit → 88K handoff, since the
    // 4% reserve 4,480 floors to the 8K minimum): the task-boundary is 64% of
    // that handoff budget = 56,320 — 56,319 keeps, and a fixed 128K would be
    // unreachable on this route entirely.
    pressureState.usageTokens = 56_319
    const keep = await ctx.agentTeam.readThreadForAgent(live, { requestId: requestId('narrow-advice-read-keep'), workspaceId, taskRef: started.task!.taskRef })
    expect(keep.contextAdvice).toMatchObject({ action: 'keep', taskBoundaryThreshold: 56_320 })
    expect(keep.contextAdvice?.usageTokens).toBe(56_319)

    // Meter failure degrades to an explicit unavailable advice, never a
    // fabricated threshold verdict and never a failed read.
    const reopened = await ctx.agentTeam.changeTask({ requestId: requestId('narrow-advice-reopen'), workspaceId, taskRef: started.task!.taskRef, action: 'reopen', baseRevision: keep.thread.revision })
    if (reopened.kind !== 'committed') throw new Error(`expected committed reopen, received ${reopened.kind}`)
    const memberRead2 = await ctx.agentTeam.readThreadForAgent(live, { requestId: requestId('narrow-advice-read-2'), workspaceId, taskRef: started.task!.taskRef })
    const claimed2 = await ctx.agentTeam.changeClaimForAgent(live, { requestId: requestId('narrow-advice-claim-2'), workspaceId, taskRef: started.task!.taskRef, action: 'claim', baseRevision: memberRead2.thread.revision, direction: 'again' })
    if (claimed2.kind !== 'committed') throw new Error(`expected committed claim, received ${claimed2.kind}`)
    const readDone2 = await ctx.agentTeam.readThreadForAgent(live, { requestId: requestId('narrow-advice-read-done-2'), workspaceId, taskRef: started.task!.taskRef })
    const done2 = await ctx.agentTeam.changeClaimForAgent(live, { requestId: requestId('narrow-advice-done-2'), workspaceId, taskRef: started.task!.taskRef, action: 'done', claimRef: (claimed2 as { claim: { claimRef: AgentTeamClaimRef } }).claim.claimRef, baseRevision: readDone2.thread.revision })
    if (done2.kind !== 'committed') throw new Error(`expected committed done, received ${done2.kind}`)
    const humanRead2 = await ctx.agentTeam.readThread({ requestId: requestId('narrow-advice-human-read-2'), workspaceId, taskRef: started.task!.taskRef })
    const accepted2 = await ctx.agentTeam.changeTask({ requestId: requestId('narrow-advice-accept-2'), workspaceId, taskRef: started.task!.taskRef, action: 'accept', baseRevision: humanRead2.thread.revision })
    if (accepted2.kind !== 'committed') throw new Error(`expected committed accept, received ${accepted2.kind}`)
    pressureState.failFor.add(added.status.member.sessionId)
    const degraded = await ctx.agentTeam.readThreadForAgent(live, { requestId: requestId('narrow-advice-read-degraded'), workspaceId, taskRef: started.task!.taskRef })
    // The read still succeeded (durable watermark advanced) with an
    // explicit unavailable advice instead of numbers.
    expect(degraded.thread.revision).toBeGreaterThanOrEqual(accepted2.thread.revision)
    expect(degraded.contextAdvice?.action).toBe('unavailable')
    expect(() => ctx.agentTeam.validateLedger()).not.toThrow()
  })

  it('wakes a normal-accept contributor with both the accepted and completed Claim semantics', async () => {
    const adapter = new ScriptedAdapter()
    const { ctx, workspaceId } = await realHarness(adapter)
    const channel = await ctx.agentTeam.createChannel({ requestId: requestId('notify-channel'), workspaceId, name: 'engineering', description: 'Engineering work' })
    const builder = await ctx.agentTeam.addMember({ requestId: requestId('notify-builder'), workspaceId, handle: 'builder', description: 'Builds changes', presetId: 'team-member', channelRefs: [channel.channel.channelRef] })
    const reviewer = await ctx.agentTeam.addMember({ requestId: requestId('notify-reviewer'), workspaceId, handle: 'reviewer', description: 'Reviews changes', presetId: 'team-member', channelRefs: [channel.channel.channelRef] })
    const started = await ctx.agentTeam.sendMessage({ asTask: true, requestId: requestId('notify-task'), workspaceId, channelRef: channel.channel.channelRef, body: 'Ship both semantics', recipients: [builder.status.member.memberId, reviewer.status.member.memberId] })
    if (started.kind !== 'committed') throw new Error(`expected committed start, received ${started.kind}`)
    const builderAgent = ctx.agents.get(builder.status.member.sessionId)!
    const reviewerAgent = ctx.agents.get(reviewer.status.member.sessionId)!
    adapter.enqueue(textResponse('builder saw the task.'))
    adapter.enqueue(textResponse('reviewer saw the task.'))
    await waitForIdle(ctx, builderAgent)
    await waitForIdle(ctx, reviewerAgent)
    // Advance both members' read watermarks so their initial-start unread
    // facts are consumed: a member with no unread facts is not woken by the
    // other member's Claim mutations, which keeps the scripted wake turns
    // below attributable to exactly one member at a time.
    await ctx.agentTeam.readThreadForAgent(builderAgent, { requestId: requestId('notify-builder-initial-read'), workspaceId, taskRef: started.task!.taskRef })
    await ctx.agentTeam.readThreadForAgent(reviewerAgent, { requestId: requestId('notify-reviewer-initial-read'), workspaceId, taskRef: started.task!.taskRef })

    // builder: finished its Claim before the accept (normal flow). Each
    // mutation wakes only the OTHER following member with an unread
    // activity (a member's own activity is never unread to itself), so one
    // scripted response per commit suffices; the mutating member itself
    // stays idle and the helper resolves immediately for it.
    adapter.enqueue(textResponse('reviewer saw the claim.'))
    const builderRead = await ctx.agentTeam.readThreadForAgent(builderAgent, { requestId: requestId('notify-builder-read'), workspaceId, taskRef: started.task!.taskRef })
    const builderClaim = await ctx.agentTeam.changeClaimForAgent(builderAgent, { requestId: requestId('notify-builder-claim'), workspaceId, taskRef: started.task!.taskRef, action: 'claim', baseRevision: builderRead.thread.revision, direction: 'implement' })
    if (builderClaim.kind !== 'committed') throw new Error(`expected committed claim, received ${builderClaim.kind}`)
    await waitForIdle(ctx, builderAgent)
    await waitForIdle(ctx, reviewerAgent)
    // Consume the claim activity so later wake turns stay attributable to
    // exactly one mutation at a time.
    await ctx.agentTeam.readThreadForAgent(reviewerAgent, { requestId: requestId('notify-reviewer-claim-read'), workspaceId, taskRef: started.task!.taskRef })
    adapter.enqueue(textResponse('reviewer saw the completion.'))
    const builderRead2 = await ctx.agentTeam.readThreadForAgent(builderAgent, { requestId: requestId('notify-builder-read-2'), workspaceId, taskRef: started.task!.taskRef })
    const builderDone = await ctx.agentTeam.changeClaimForAgent(builderAgent, { requestId: requestId('notify-builder-done'), workspaceId, taskRef: started.task!.taskRef, action: 'done', claimRef: (builderClaim as { claim: { claimRef: AgentTeamClaimRef } }).claim.claimRef, baseRevision: builderRead2.thread.revision })
    if (builderDone.kind !== 'committed') throw new Error(`expected committed done, received ${builderDone.kind}`)
    await waitForIdle(ctx, builderAgent)
    await waitForIdle(ctx, reviewerAgent)
    await ctx.agentTeam.readThreadForAgent(reviewerAgent, { requestId: requestId('notify-reviewer-done-read'), workspaceId, taskRef: started.task!.taskRef })
    // reviewer: still holds an active Claim at accept time (early accept).
    adapter.enqueue(textResponse('builder saw the review claim.'))
    const reviewerRead = await ctx.agentTeam.readThreadForAgent(reviewerAgent, { requestId: requestId('notify-reviewer-read'), workspaceId, taskRef: started.task!.taskRef })
    const reviewerClaim = await ctx.agentTeam.changeClaimForAgent(reviewerAgent, { requestId: requestId('notify-reviewer-claim'), workspaceId, taskRef: started.task!.taskRef, action: 'claim', baseRevision: reviewerRead.thread.revision, direction: 'review' })
    if (reviewerClaim.kind !== 'committed') throw new Error(`expected committed claim, received ${reviewerClaim.kind}`)
    await waitForIdle(ctx, reviewerAgent)
    await waitForIdle(ctx, builderAgent)
    await ctx.agentTeam.readThreadForAgent(builderAgent, { requestId: requestId('notify-builder-review-read'), workspaceId, taskRef: started.task!.taskRef })

    const humanRead = await ctx.agentTeam.readThread({ requestId: requestId('notify-human-read'), workspaceId, taskRef: started.task!.taskRef })
    adapter.enqueue(textResponse('I saw the acceptance.'))
    adapter.enqueue(textResponse('I saw the atomic completion.'))
    // Register the idle waits BEFORE the commit as pure event listeners:
    // both members are idle now and the helper would resolve immediately,
    // so a dedicated listener-only wait is required to observe the wake
    // turns the acceptance is about to start.
    const idleAfterWake = (agent: { id: string }): Promise<void> => new Promise(resolve => {
      const dispose = ctx.on('agent/status', ({ agent: subject, status }) => {
        if (subject !== agent || status !== 'idle') return
        dispose()
        resolve()
      })
    })
    const builderIdle = idleAfterWake(builderAgent)
    const reviewerIdle = idleAfterWake(reviewerAgent)
    const accepted = await ctx.agentTeam.changeTask({ requestId: requestId('notify-accept'), workspaceId, taskRef: started.task!.taskRef, action: 'accept', baseRevision: humanRead.thread.revision })
    if (accepted.kind !== 'committed') throw new Error(`expected committed accept, received ${accepted.kind}`)

    // Both contributors wake; the notice for the already-done owner names
    // the acceptance of its done Claim, the early-completed one names the
    // atomic completion. The two agents share one adapter, so attribute the
    // wake requests by the responding session's own history, not by queue
    // position: each agent's last request is the accept wake turn.
    await builderIdle
    await reviewerIdle
    const builderClaimRef = (builderClaim as { claim: { claimRef: string } }).claim.claimRef
    const reviewerClaimRef = (reviewerClaim as { claim: { claimRef: string } }).claim.claimRef
    // Attribute the wake requests by agent id (the request's sessionId is
    // the agent's session id), not by adapter queue position: the two agents
    // share one adapter and their turns interleave.
    const requestsFor = (agent: { id: string }): string[] =>
      adapter.requestSessions.map((sessionId, at) => sessionId === agent.id ? at : -1)
        .filter(at => at >= 0).map(at => JSON.stringify(adapter.requests[at]!.messages))
    const builderRequest = requestsFor(builderAgent).at(-1)!
    const reviewerRequest = requestsFor(reviewerAgent).at(-1)!
    expect(builderRequest).toContain('accept')
    expect(builderRequest).toContain(builderClaimRef)
    expect(reviewerRequest).toContain(reviewerClaimRef)
    expect(() => ctx.agentTeam.validateLedger()).not.toThrow()
  })

  it('names the atomic completion without an empty finished-Claim clause when the only Claim was early-accepted', async () => {
    const adapter = new ScriptedAdapter()
    const { ctx, workspaceId } = await realHarness(adapter)
    const channel = await ctx.agentTeam.createChannel({ requestId: requestId('emptyclause-channel'), workspaceId, name: 'engineering', description: 'Engineering work' })
    const builder = await ctx.agentTeam.addMember({ requestId: requestId('emptyclause-add'), workspaceId, handle: 'builder', description: 'Builds changes', presetId: 'team-member', channelRefs: [channel.channel.channelRef] })
    const started = await ctx.agentTeam.sendMessage({ asTask: true, requestId: requestId('emptyclause-task'), workspaceId, channelRef: channel.channel.channelRef, body: 'Ship the early accept', recipients: [builder.status.member.memberId] })
    if (started.kind !== 'committed') throw new Error(`expected committed start, received ${started.kind}`)
    const builderAgent = ctx.agents.get(builder.status.member.sessionId)!
    adapter.enqueue(textResponse('builder saw the task.'))
    await waitForIdle(ctx, builderAgent)
    await ctx.agentTeam.readThreadForAgent(builderAgent, { requestId: requestId('emptyclause-initial-read'), workspaceId, taskRef: started.task!.taskRef })
    // The owner still holds an ACTIVE Claim at accept time (early accept):
    // the accept completes it atomically, so acceptedOwn === completedOwn
    // for this reader. The combined-semantics branch must not then render
    // an empty "finished Claim" list — regression against the review
    // finding on commit afd2c16.
    const claimed = await ctx.agentTeam.changeClaimForAgent(builderAgent, { requestId: requestId('emptyclause-claim'), workspaceId, taskRef: started.task!.taskRef, action: 'claim', baseRevision: started.thread.revision, direction: 'implement' })
    if (claimed.kind !== 'committed') throw new Error(`expected committed claim, received ${claimed.kind}`)
    const humanRead = await ctx.agentTeam.readThread({ requestId: requestId('emptyclause-human-read'), workspaceId, taskRef: started.task!.taskRef })
    adapter.enqueue(textResponse('builder saw the atomic completion.'))
    const builderIdle = new Promise<void>(resolve => {
      const dispose = ctx.on('agent/status', ({ agent: subject, status }) => {
        if (subject !== builderAgent || status !== 'idle') return
        dispose()
        resolve()
      })
    })
    const accepted = await ctx.agentTeam.changeTask({ requestId: requestId('emptyclause-accept'), workspaceId, taskRef: started.task!.taskRef, action: 'accept', baseRevision: humanRead.thread.revision })
    if (accepted.kind !== 'committed') throw new Error(`expected committed accept, received ${accepted.kind}`)
    await builderIdle
    const claimRef = (claimed as { claim: { claimRef: string } }).claim.claimRef
    const builderRequest = JSON.stringify(adapter.requests.at(-1)!.messages)
    expect(builderRequest).toContain('accept')
    // The single-Claim early-accept owner gets the completed semantics
    // alone, naming the Claim the acceptance completed — never an empty
    // "finished Claim" clause.
    expect(builderRequest).toContain('your open Claim')
    expect(builderRequest).toContain(claimRef)
    expect(builderRequest).toContain('was completed with it')
    expect(builderRequest).not.toContain('finished Claim')
    expect(builderRequest).not.toMatch(/Claim\s{2,}/)
    expect(() => ctx.agentTeam.validateLedger()).not.toThrow()
  })

  it('derives the context budgets from the Member\'s current pinned route, honoring route changes', async () => {
    const adapter = new ScriptedAdapter()
    const { ctx, workspaceId } = await realHarness(adapter)
    const channel = await ctx.agentTeam.createChannel({ requestId: requestId('route-channel'), workspaceId, name: 'engineering', description: 'Engineering work' })
    const added = await ctx.agentTeam.addMember({ requestId: requestId('route-add'), workspaceId, handle: 'builder', description: 'Builds the implementation', presetId: 'team-member', channelRefs: [channel.channel.channelRef] })
    const memberId = added.status.member.memberId
    const live = ctx.agents.get(added.status.member.sessionId)!

    // Pin a narrow-window route: the budgets follow the pinned selection at
    // the next pricing even though nothing has been requested through it yet
    // (112K window → 96K hard limit, 88K handoff — the 4% reserve floors to
    // 8K here), not the default route's 304K/291.2K.
    await ctx.agentTeam.updateMember({ requestId: requestId('route-edit'), memberId, handle: 'builder', description: 'Builds the implementation', model: { provider: 'mock', model: 'narrow' } })
    adapter.resolveModelWindow = (model: string) => model === 'narrow' ? 112_000 : 320_000
    const timeline = await ctx.agentTeam.contextTimelineForAgent(live, { memberId })
    expect(timeline.hardLimit).toBe(96_000)
    expect(timeline.handoffAt).toBe(88_000)
    expect(() => ctx.agentTeam.validateLedger()).not.toThrow()
  })

  it('reserves the route-disclosed default output cap when pricing the context budget', async () => {
    const adapter = new ScriptedAdapter()
    const { ctx, workspaceId } = await realHarness(adapter)
    // The same 320K route now discloses a 64K default per-request output cap:
    // the budget prices 256,000 hard / 243,200 handoff (window − 64K − 12.8K),
    // not the undisclosed 304,000 / 291,200 — a request that may spend 64K on
    // the answer cannot also fill the window with context.
    adapter.resolveMaxTokens = () => 64_000
    const channel = await ctx.agentTeam.createChannel({ requestId: requestId('maxtok-channel'), workspaceId, name: 'engineering', description: 'Engineering work' })
    const added = await ctx.agentTeam.addMember({ requestId: requestId('maxtok-add'), workspaceId, handle: 'builder', description: 'Builds the implementation', presetId: 'team-member', channelRefs: [channel.channel.channelRef] })
    const live = ctx.agents.get(added.status.member.sessionId)!
    const timeline = await ctx.agentTeam.contextTimelineForAgent(live, { memberId: added.status.member.memberId })
    expect(timeline.hardLimit).toBe(256_000)
    expect(timeline.handoffAt).toBe(243_200)
    expect(() => ctx.agentTeam.validateLedger()).not.toThrow()
  })
})

describe('Agent Team recovery hardening (ticket 04)', () => {
  it('refuses context_rollover while the Member owns jobs that would not survive the switch', async () => {
    const adapter = new ScriptedAdapter()
    const { ctx, workspaceId, jobsState } = await realHarness(adapter)
    const channel = await ctx.agentTeam.createChannel({ requestId: requestId('jobs-channel'), workspaceId, name: 'engineering', description: 'Engineering work' })
    const added = await ctx.agentTeam.addMember({ requestId: requestId('jobs-add'), workspaceId, handle: 'builder', description: 'Builds the implementation', presetId: 'team-member', channelRefs: [channel.channel.channelRef] })
    const sessionId = added.status.member.sessionId
    const live = ctx.agents.get(sessionId)!

    // A running job blocks the rollover; the rejection names it.
    jobsState.jobs = [{ id: 'bash-1', label: 'long build', status: 'running', reported: false }]
    adapter.enqueue(toolCallResponse('call-jobs-nc-1', 'context_rollover', { handoff: 'blocked by a running job' }))
    adapter.enqueue(textResponse('collecting the job first.'))
    live.followup(createUserMessage({ content: [{ type: 'text', text: 'try switching with a running job' }], source: { kind: 'user' } }))
    await live.whenIdle()
    const firstResult = live.session.ownEvents().findLast(event => event.type === 'tool/result' && JSON.stringify((event as { data: { message: { content: unknown } } }).data.message.content).includes('long build'))
    expect(firstResult).toBeDefined()

    // A terminal-but-unreported job also blocks: disposal would discard its
    // unreported output.
    jobsState.jobs = [{ id: 'bash-2', label: 'finished silently', status: 'completed', reported: false }]
    adapter.enqueue(toolCallResponse('call-jobs-nc-2', 'context_rollover', { handoff: 'blocked by unreported output' }))
    adapter.enqueue(textResponse('reading the output first.'))
    live.followup(createUserMessage({ content: [{ type: 'text', text: 'try again with unreported output' }], source: { kind: 'user' } }))
    await live.whenIdle()
    const secondResult = live.session.ownEvents().findLast(event => event.type === 'tool/result' && JSON.stringify((event as { data: { message: { content: unknown } } }).data.message.content).includes('finished silently'))
    expect(secondResult).toBeDefined()

    // A reported terminal job does not block: the Member may switch.
    jobsState.jobs = [{ id: 'bash-3', label: 'reported done', status: 'completed', reported: true }]
    adapter.enqueue(toolCallResponse('call-jobs-nc-3', 'context_rollover', { handoff: 'clean switch' }))
    adapter.enqueue(textResponse('switched.'))
    live.followup(createUserMessage({ content: [{ type: 'text', text: 'try now that everything is reported' }], source: { kind: 'user' } }))
    const renewed = await waitFor(() => {
      const current = ctx.agentTeam.members().find(status => status.member.memberId === added.status.member.memberId)
      return current !== undefined && current.member.sessionId !== sessionId ? current : undefined
    })
    expect(renewed.member.sessionId).not.toBe(sessionId)
    expect(() => ctx.agentTeam.validateLedger()).not.toThrow()
  })

  it('keeps a delivered rollover handoff durable across a Host restart without duplicating it', async () => {
    const adapter = new ScriptedAdapter()
    const { ctx, workspaceId, teamFiber: initialFiber } = await realHarness(adapter)
    const channel = await ctx.agentTeam.createChannel({ requestId: requestId('hfix-channel'), workspaceId, name: 'engineering', description: 'Engineering work' })
    const added = await ctx.agentTeam.addMember({ requestId: requestId('hfix-add'), workspaceId, handle: 'builder', description: 'Builds the implementation', presetId: 'team-member', channelRefs: [channel.channel.channelRef] })
    const memberId = added.status.member.memberId
    const firstSessionId = added.status.member.sessionId

    // One fresh rollover whose handoff delivers normally.
    adapter.enqueue(toolCallResponse('call-hfix-nc', 'context_rollover', { handoff: 'the reconstructed handoff text' }))
    adapter.enqueue(textResponse('continuing.'))
    const live = ctx.agents.get(firstSessionId)!
    live.followup(createUserMessage({ content: [{ type: 'text', text: 'roll over' }], source: { kind: 'user' } }))
    const renewed = await waitFor(() => {
      const current = ctx.agentTeam.members().find(status => status.member.memberId === memberId)
      return current !== undefined && current.member.sessionId !== firstSessionId ? current : undefined
    })
    const next = await waitFor(() => ctx.agents.get(renewed.member.sessionId)!)
    await waitFor(() => next.session.ownEvents().some(event => event.type === 'user/message') ? true : undefined)
    await next.whenIdle()
    expect(archivedHandoffs(next)).toHaveLength(1)

    // Host restart on the same ledger and Session store: the delivered
    // handoff is durable in the new Session's own log, and the restart must
    // not reconstruct a second one on top of it. This is also the race the
    // write-behind retire drain runs against — the persisted decision goes
    // through inspection (which awaits the drain), never a bare listing.
    await ctx.agentTeam.suspendMember({ requestId: requestId('hfix-suspend'), memberId })
    await initialFiber.dispose()
    await new Promise(resolve => setImmediate(resolve))
    await ctx.plugin(AgentTeam)
    await ctx.agentTeam.resumeMember({ requestId: requestId('hfix-resume'), memberId })
    const resumedStatus = await waitFor(() => {
      const status = ctx.agentTeam.members().find(entry => entry.member.memberId === memberId)
      return status !== undefined && status.availability === 'active' ? status : undefined
    })
    const resumed = await waitFor(() => ctx.agents.get(resumedStatus.member.sessionId)!)
    await resumed.whenIdle()
    await new Promise(resolve => setTimeout(resolve, 100))
    expect(resumed.session.id).toBe(renewed.member.sessionId)
    expect(archivedHandoffs(resumed)).toHaveLength(1)
    expect(() => ctx.agentTeam.validateLedger()).not.toThrow()
  })

  it('reconstructs the handoff when a restart lands between the rollover commit and its delivery', async () => {
    const adapter = new ScriptedAdapter()
    const { ctx, workspaceId, presets, teamFiber: initialFiber } = await realHarness(adapter)
    const channel = await ctx.agentTeam.createChannel({ requestId: requestId('hgap-channel'), workspaceId, name: 'engineering', description: 'Engineering work' })
    const added = await ctx.agentTeam.addMember({ requestId: requestId('hgap-add'), workspaceId, handle: 'builder', description: 'Builds the implementation', presetId: 'team-member', channelRefs: [channel.channel.channelRef] })
    const memberId = added.status.member.memberId
    const firstSessionId = added.status.member.sessionId

    // Crash the rollover between its durable ledger commit and the handoff
    // delivery: the new Session's activation fails (preset mount throws), so
    // the binding is committed, the old generation is retired, and the
    // handoff never lands in any log. The ledger's previous-Session record
    // is the only remaining lineage fact.
    presets.failingMount = true
    adapter.enqueue(toolCallResponse('call-hgap-nc', 'context_rollover', { handoff: 'the handoff that never delivered' }))
    adapter.enqueue(textResponse('rolling over into the crash.'))
    const live = ctx.agents.get(firstSessionId)!
    live.followup(createUserMessage({ content: [{ type: 'text', text: 'roll over now' }], source: { kind: 'user' } }))
    const committed = await waitFor(() => {
      const current = ctx.agentTeam.members().find(status => status.member.memberId === memberId)
      return current !== undefined && current.member.sessionId !== firstSessionId
        && current.availability === 'unavailable'
        && current.diagnostic?.class === 'preset-composition' ? current : undefined
    })
    expect(committed.member.sessionId).not.toBe(firstSessionId)
    expect(ctx.agents.get(committed.member.sessionId)).toBeUndefined()
    expect(ctx.agents.get(firstSessionId)).toBeUndefined()

    // Host restart on the same ledger: activation of the never-materialized
    // Session goes through the create path with the ledger lineage, and the
    // missing handoff is reconstructed from the previous Session's durable
    // pending intent — delivered exactly once, before anything else.
    presets.failingMount = false
    adapter.enqueue(textResponse('picked up from the reconstructed handoff.'))
    await initialFiber.dispose()
    await new Promise(resolve => setImmediate(resolve))
    await ctx.plugin(AgentTeam)
    const restarted = await waitFor(() => {
      const status = ctx.agentTeam.members().find(entry => entry.member.memberId === memberId)
      return status !== undefined && status.availability === 'active' ? status : undefined
    })
    const resumed = await waitFor(() => ctx.agents.get(restarted.member.sessionId)!)
    await resumed.whenIdle()
    await waitFor(() => archivedHandoffs(resumed).length > 0 ? true : undefined)
    await resumed.whenIdle()
    await new Promise(resolve => setTimeout(resolve, 100))
    expect(archivedHandoffs(resumed)).toHaveLength(1)
    const handoff = archivedHandoffs(resumed)[0] as { data: { content: Array<{ type: string; text: string }> } }
    expect(handoff.data.content[0]?.text).toContain('the handoff that never delivered')
    // The reconstructed Session carries its lineage for future restarts.
    expect(resumed.session.header.parentSession).toBe(firstSessionId)
    expect(() => ctx.agentTeam.validateLedger()).not.toThrow()
  })

  it('reconstructs a recorded checkpoint seed when a crash lands between the rollover commit and the new Session', async () => {
    const adapter = new ScriptedAdapter()
    const { ctx, workspaceId, presets, teamFiber: initialFiber } = await realHarness(adapter)
    const channel = await ctx.agentTeam.createChannel({ requestId: requestId('seedcut-channel'), workspaceId, name: 'engineering', description: 'Engineering work' })
    const added = await ctx.agentTeam.addMember({ requestId: requestId('seedcut-add'), workspaceId, handle: 'builder', description: 'Builds the implementation', presetId: 'team-member', channelRefs: [channel.channel.channelRef] })
    const memberId = added.status.member.memberId
    const firstSessionId = added.status.member.sessionId

    // Record the anchor, then make noise past it.
    adapter.enqueue(toolCallResponse('call-seedcut-cp', 'context_checkpoint', { name: 'stable anchor' }))
    adapter.enqueue(textResponse('anchored.'))
    const live = ctx.agents.get(firstSessionId)!
    live.followup(createUserMessage({ content: [{ type: 'text', text: 'record the anchor' }], source: { kind: 'user' } }))
    await waitFor(() => foldTeamContextProjection(live.session.ownEvents(), { sessionId: live.session.id }).checkpoints.some(entry => entry.turnEndSeq !== -1) ? true : undefined)
    await live.whenIdle()
    const anchorTurnEndSeq = foldTeamContextProjection(live.session.ownEvents(), { sessionId: live.session.id }).checkpoints[0]!.turnEndSeq

    adapter.enqueue(textResponse('noise past the anchor.'))
    live.followup(createUserMessage({ content: [{ type: 'text', text: 'make some noise' }], source: { kind: 'user' } }))
    await waitFor(() => live.session.ownEvents().filter(event => event.type === 'assistant/message').length >= 2 ? true : undefined)
    await live.whenIdle()

    // Checkpoint return whose activation crashes after the ledger commit:
    // the recorded seed envelope (source Session, exclusive prefix length,
    // checkpoint ref) is the only surviving seed fact.
    presets.failingMount = true
    adapter.enqueue(toolCallResponse('call-seedcut-nc', 'context_rollover', { handoff: 'resume from the anchor', checkpointRef: checkpointRefFor(firstSessionId, 'call-seedcut-cp') }))
    adapter.enqueue(textResponse('returning to the anchor.'))
    live.followup(createUserMessage({ content: [{ type: 'text', text: 'return to the anchor' }], source: { kind: 'user' } }))
    await waitFor(() => {
      const current = ctx.agentTeam.members().find(status => status.member.memberId === memberId)
      return current !== undefined && current.member.sessionId !== firstSessionId
        && current.availability === 'unavailable'
        && current.diagnostic?.class === 'preset-composition' ? current : undefined
    })

    // Host restart: the never-materialized Session is recreated from the
    // ledger's recorded seed — never a blank child.
    presets.failingMount = false
    adapter.enqueue(textResponse('resumed from the recorded seed.'))
    await initialFiber.dispose()
    await new Promise(resolve => setImmediate(resolve))
    await ctx.plugin(AgentTeam)
    const restarted = await waitFor(() => {
      const status = ctx.agentTeam.members().find(entry => entry.member.memberId === memberId)
      return status !== undefined && status.availability === 'active' ? status : undefined
    })
    const resumed = await waitFor(() => ctx.agents.get(restarted.member.sessionId)!)
    await waitFor(() => archivedHandoffs(resumed).length > 0 ? true : undefined)
    await resumed.whenIdle()
    await new Promise(resolve => setTimeout(resolve, 100))

    // Seeded child, not blank: the lineage parent is the seed source (the
    // same Session here) and the inherited prefix is exactly the recorded
    // exclusive cut through the anchor's turn end.
    expect(resumed.session.header.parentSession).toBe(firstSessionId)
    expect(resumed.session.header.isSeeded).toBe(true)
    expect(resumed.session.inheritedEventCount).toBe(anchorTurnEndSeq + 1)
    const inherited = resumed.session.snapshotEvents(0 as never, resumed.session.inheritedEventCount)
    expect(inherited.at(-1)!.seq).toBe(anchorTurnEndSeq)
    expect(inherited.length).toBeGreaterThan(0)
    // The handoff is reconstructed exactly once on top of the seed.
    expect(archivedHandoffs(resumed)).toHaveLength(1)
    const handoff = archivedHandoffs(resumed)[0] as { data: { content: Array<{ type: string; text: string }> } }
    expect(handoff.data.content[0]?.text).toContain('resume from the anchor')
    expect(() => ctx.agentTeam.validateLedger()).not.toThrow()
  })

  it('redelivers the old generation\'s carried input after a crash between the rollover commit and the new Session', async () => {
    const adapter = new ScriptedAdapter()
    const { ctx, workspaceId, presets, teamFiber: initialFiber } = await realHarness(adapter)
    const channel = await ctx.agentTeam.createChannel({ requestId: requestId('carry-channel'), workspaceId, name: 'engineering', description: 'Engineering work' })
    const added = await ctx.agentTeam.addMember({ requestId: requestId('carry-add'), workspaceId, handle: 'builder', description: 'Builds the implementation', presetId: 'team-member', channelRefs: [channel.channel.channelRef] })
    const memberId = added.status.member.memberId
    const firstSessionId = added.status.member.sessionId

    // Crash the rollover after its commit; the racing direct input lands in
    // the old generation's inbox after the intent (durable splice → carried
    // candidate in the old fold) and must survive the crash.
    presets.failingMount = true
    adapter.enqueue(toolCallResponse('call-carry-nc', 'context_rollover', { handoff: 'the crash handoff' }))
    adapter.enqueue(textResponse('rolling into the crash.'))
    const live = ctx.agents.get(firstSessionId)!
    let injected = false
    const disposeObserver = ctx.on('session/event', (session, event) => {
      if (session.id !== firstSessionId || event.type !== 'turn/end' || injected) return
      injected = true
      queueMicrotask(() => {
        live.followup(createUserMessage({ content: [{ type: 'text', text: 'Direct input that arrived right before the crash.' }], source: { kind: 'user' } }))
      })
    })
    live.followup(createUserMessage({ content: [{ type: 'text', text: 'roll over into the crash' }], source: { kind: 'user' } }))
    const committed = await waitFor(() => {
      const current = ctx.agentTeam.members().find(status => status.member.memberId === memberId)
      return current !== undefined && current.member.sessionId !== firstSessionId
        && current.availability === 'unavailable'
        && current.diagnostic?.class === 'preset-composition' ? current : undefined
    })
    disposeObserver()
    expect(injected).toBe(true)
    expect(ctx.agents.get(committed.member.sessionId)).toBeUndefined()

    // Host restart: the recreated generation receives the reconstructed
    // handoff first, then the carried direct input behind it — exactly once,
    // never before the handoff.
    presets.failingMount = false
    adapter.enqueue(textResponse('carrying on after the crash.'))
    adapter.enqueue(textResponse('handled the carried input.'))
    await initialFiber.dispose()
    await new Promise(resolve => setImmediate(resolve))
    await ctx.plugin(AgentTeam)
    const restarted = await waitFor(() => {
      const status = ctx.agentTeam.members().find(entry => entry.member.memberId === memberId)
      return status !== undefined && status.availability === 'active' ? status : undefined
    })
    const resumed = await waitFor(() => ctx.agents.get(restarted.member.sessionId)!)
    await waitFor(() => {
      const bodies = resumed.session.ownEvents().filter(event => event.type === 'user/message')
        .map(event => JSON.stringify((event as { data: { content: readonly unknown[] } }).data.content))
      return bodies.some(body => body.includes('Direct input that arrived right before the crash')) ? true : undefined
    })
    await resumed.whenIdle()
    await new Promise(resolve => setTimeout(resolve, 100))

    const userEvents = resumed.session.ownEvents().filter(event => event.type === 'user/message')
    const bodies = userEvents.map(event => (event as { data: { content: ReadonlyArray<{ type: string; text?: string }> } }).data.content
      .filter(block => block.type === 'text').map(block => block.text ?? '').join(''))
    const carried = bodies.filter(body => body.includes('Direct input that arrived right before the crash'))
    expect(carried).toHaveLength(1)
    const carriedIndex = bodies.findIndex(body => body.includes('Direct input that arrived right before the crash'))
    const handoffPos = bodies.findIndex(body => body.includes('Context handoff'))
    expect(handoffPos).toBeGreaterThanOrEqual(0)
    expect(carriedIndex).toBeGreaterThan(handoffPos)
    expect(archivedHandoffs(resumed)).toHaveLength(1)
    expect(() => ctx.agentTeam.validateLedger()).not.toThrow()
  })

  it('finishes a spent rollover intent at activation when a restart lands after the turn ended but before the swap', async () => {
    // The crash window no other test reaches: the rollover result is durable,
    // the containing turn HAS ended, the lifecycle commit seam refused the
    // swap, and the process died before any retry. Activation then replays the
    // Session, re-derives the spent intent, and must complete the transition
    // itself — commenting the recovery hook out of the activation path leaves
    // every other test in this suite green, so this case is its only guard.
    const adapter = new ScriptedAdapter()
    const { ctx, workspaceId, jobsState, teamFiber: initialFiber } = await realHarness(adapter)
    const channel = await ctx.agentTeam.createChannel({ requestId: requestId('recb-channel'), workspaceId, name: 'engineering', description: 'Engineering work' })
    const added = await ctx.agentTeam.addMember({ requestId: requestId('recb-add'), workspaceId, handle: 'builder', description: 'Builds the implementation', presetId: 'team-member', channelRefs: [channel.channel.channelRef] })
    const memberId = added.status.member.memberId
    const sessionId = added.status.member.sessionId
    const live = ctx.agents.get(sessionId)!

    // A job that starts between the durable result and the swap makes the seam
    // refuse the transition, leaving a SPENT pending intent in the projection
    // while the old generation stays bound — the recoverable poison state.
    const disposeObserver = ctx.on('session/event', (session, event) => {
      if (session.id !== sessionId || event.type !== 'turn/end') return
      jobsState.jobs = [{ id: 'bash-recb', label: 'racing job', status: 'running', reported: false }]
    })
    adapter.enqueue(toolCallResponse('call-recb-nc', 'context_rollover', { handoff: 'the handoff a restart must finish' }))
    live.followup(createUserMessage({ content: [{ type: 'text', text: 'roll over while a job races the seam' }], source: { kind: 'user' } }))
    await waitForIdle(ctx, live)
    await new Promise(resolve => setTimeout(resolve, 100))
    disposeObserver()

    const poisoned = foldTeamContextProjection(live.session.ownEvents(), { sessionId: live.session.id, inheritedEventCount: live.session.inheritedEventCount })
    expect(poisoned.pending).toMatchObject({ toolCallId: 'call-recb-nc', handoff: 'the handoff a restart must finish' })
    expect(poisoned.pending?.turnEndSeq).not.toBe(-1)
    expect(ctx.agentTeam.members().find(status => status.member.memberId === memberId)!.member.sessionId).toBe(sessionId)

    // Host restart over the same ledger and Session store, with the job
    // settled: activation alone must finish the interrupted transition.
    jobsState.jobs = []
    adapter.enqueue(textResponse('continuing after the recovered swap.'))
    await initialFiber.dispose()
    await new Promise(resolve => setImmediate(resolve))
    await ctx.plugin(AgentTeam)

    const renewed = await waitFor(() => {
      const status = ctx.agentTeam.members().find(entry => entry.member.memberId === memberId)
      return status !== undefined && status.member.sessionId !== sessionId ? status : undefined
    })
    const next = await waitFor(() => ctx.agents.get(renewed.member.sessionId)!)
    await waitFor(() => next.session.ownEvents().some(event => event.type === 'user/message') ? true : undefined)
    await next.whenIdle()
    await new Promise(resolve => setTimeout(resolve, 100))

    // The recovered swap delivers the ORIGINAL intent's handoff exactly once.
    const delivered = next.session.ownEvents().flatMap(event => event.type === 'user/message' && isHandoffMessage(event.data) ? [handoffOf(event.data)] : [])
    expect(delivered).toHaveLength(1)
    expect(delivered[0]?.previousSessionId).toBe(sessionId)
    expect(delivered[0]?.newSessionId).toBe(renewed.member.sessionId)
    expect(delivered[0]?.sections.find(section => section.name === 'HANDOFF')?.text).toBe('the handoff a restart must finish')
    expect(archivedHandoffs(next)).toHaveLength(1)
    expect(() => ctx.agentTeam.validateLedger()).not.toThrow()
  })

  it('skips the carried-input replay once the current generation already ran, even when the previous Session log is corrupt', async () => {
    const adapter = new ScriptedAdapter()
    const { ctx, workspaceId, presets, teamFiber: initialFiber } = await realHarness(adapter)
    const channel = await ctx.agentTeam.createChannel({ requestId: requestId('p1-channel'), workspaceId, name: 'engineering', description: 'Engineering work' })
    const added = await ctx.agentTeam.addMember({ requestId: requestId('p1-add'), workspaceId, handle: 'p1member', description: 'P1 replay skip', presetId: 'team-member', channelRefs: [channel.channel.channelRef] })
    const memberId = added.status.member.memberId
    const previousSessionId = added.status.member.sessionId

    // Crash the rollover after its commit with racing direct input in the old
    // generation's inbox (durable splice -> carried candidate).
    presets.failingMount = true
    adapter.enqueue(toolCallResponse('call-p1-nc', 'context_rollover', { handoff: 'the P1 crash handoff' }))
    adapter.enqueue(textResponse('rolling into the P1 crash.'))
    const live = ctx.agents.get(previousSessionId)!
    let injected = false
    const disposeObserver = ctx.on('session/event', (session, event) => {
      if (session.id !== previousSessionId || event.type !== 'turn/end' || injected) return
      injected = true
      queueMicrotask(() => {
        live.followup(createUserMessage({ content: [{ type: 'text', text: 'P1 carried input.' }], source: { kind: 'user' } }))
      })
    })
    live.followup(createUserMessage({ content: [{ type: 'text', text: 'roll over into the P1 crash' }], source: { kind: 'user' } }))
    await waitFor(() => {
      const current = ctx.agentTeam.members().find(status => status.member.memberId === memberId)
      return current !== undefined && current.member.sessionId !== previousSessionId
        && current.availability === 'unavailable'
        && current.diagnostic?.class === 'preset-composition' ? current : undefined
    })
    disposeObserver()
    expect(injected).toBe(true)
    const currentSessionId = ctx.agentTeam.members().find(status => status.member.memberId === memberId)!.member.sessionId

    // First restart: the current generation heals, runs the handoff turn, and
    // receives the carried input exactly once — it now has own turn activity.
    presets.failingMount = false
    adapter.enqueue(textResponse('carrying on after the P1 crash.'))
    adapter.enqueue(textResponse('handled the P1 carried input.'))
    await initialFiber.dispose()
    await new Promise(resolve => setImmediate(resolve))
    const secondFiber = await ctx.plugin(AgentTeam)
    const firstRestart = await waitFor(() => {
      const status = ctx.agentTeam.members().find(entry => entry.member.memberId === memberId)
      return status !== undefined && status.availability === 'active' ? status : undefined
    })
    expect(firstRestart.member.sessionId).toBe(currentSessionId)
    const firstRestartAgent = await waitFor(() => ctx.agents.get(currentSessionId)!)
    await waitFor(() => firstRestartAgent.session.ownEvents().some(event => event.type === 'turn/start') ? true : undefined)
    await firstRestartAgent.whenIdle()

    // The retired previous Session now reads as corrupt. The current
    // generation already ran, so activation must skip the previous-Session
    // inspect entirely instead of failing closed on every restart.
    const realOpen = ctx.sessionPersistence.open.bind(ctx.sessionPersistence)
    let inspectedPrevious = 0
    const info = vi.spyOn(ctx.logger, 'info')
    ctx.sessionPersistence.open = async (id, access, options) => {
      if (id === previousSessionId) {
        inspectedPrevious += 1
        throw new Error('corrupt session log: seq gap in committed region at line 2 (expected 3, got 2)')
      }
      return realOpen(id, access, options)
    }
    // Retire the Session cleanly before the restart, as a Host restart would
    // find it: a raw fiber dispose races the JSONL retirement drain and can
    // recreate the Session blank, which would mask the P1 skip behind the
    // create path.
    await ctx.agentTeam.suspendMember({ requestId: requestId('p1-suspend'), memberId })
    await secondFiber.dispose()
    await new Promise(resolve => setImmediate(resolve))
    await ctx.plugin(AgentTeam)
    adapter.enqueue(textResponse('p1 resumed after the corrupt previous Session.'))
    await ctx.agentTeam.resumeMember({ requestId: requestId('p1-resume'), memberId })
    const restarted = await waitFor(() => {
      const status = ctx.agentTeam.members().find(entry => entry.member.memberId === memberId)
      return status !== undefined && status.availability === 'active' ? status : undefined
    })
    expect(restarted.member.sessionId).toBe(currentSessionId)
    expect(restarted.diagnostic).toBeUndefined()
    expect(inspectedPrevious).toBe(0)
    expect(info.mock.calls.some(args => String(args[0]).includes('skipping carried-input replay'))).toBe(true)
    info.mockRestore()

    // No redelivery: the carried input stays at exactly one occurrence.
    const resumed = await waitFor(() => ctx.agents.get(currentSessionId)!)
    await resumed.whenIdle()
    const bodies = resumed.session.ownEvents().filter(event => event.type === 'user/message')
      .map(event => JSON.stringify((event as { data: { content: readonly unknown[] } }).data.content))
    expect(bodies.filter(body => body.includes('P1 carried input.'))).toHaveLength(1)
  })

  it('fails open with a warning when the previous Session log is corrupt and the new generation never ran', async () => {
    const adapter = new ScriptedAdapter()
    const { ctx, workspaceId, presets, teamFiber: initialFiber } = await realHarness(adapter)
    const channel = await ctx.agentTeam.createChannel({ requestId: requestId('p2-channel'), workspaceId, name: 'engineering', description: 'Engineering work' })
    const added = await ctx.agentTeam.addMember({ requestId: requestId('p2-add'), workspaceId, handle: 'p2member', description: 'P2 fail-open', presetId: 'team-member', channelRefs: [channel.channel.channelRef] })
    const memberId = added.status.member.memberId
    const previousSessionId = added.status.member.sessionId

    // Crash the rollover after its commit with racing direct input in the old
    // generation's inbox: the new Session never runs before the restart.
    presets.failingMount = true
    adapter.enqueue(toolCallResponse('call-p2-nc', 'context_rollover', { handoff: 'the P2 crash handoff' }))
    adapter.enqueue(textResponse('rolling into the P2 crash.'))
    const live = ctx.agents.get(previousSessionId)!
    let injected = false
    const disposeObserver = ctx.on('session/event', (session, event) => {
      if (session.id !== previousSessionId || event.type !== 'turn/end' || injected) return
      injected = true
      queueMicrotask(() => {
        live.followup(createUserMessage({ content: [{ type: 'text', text: 'P2 carried input that must be skipped.' }], source: { kind: 'user' } }))
      })
    })
    live.followup(createUserMessage({ content: [{ type: 'text', text: 'roll over into the P2 crash' }], source: { kind: 'user' } }))
    await waitFor(() => {
      const current = ctx.agentTeam.members().find(status => status.member.memberId === memberId)
      return current !== undefined && current.member.sessionId !== previousSessionId
        && current.availability === 'unavailable'
        && current.diagnostic?.class === 'preset-composition' ? current : undefined
    })
    disposeObserver()
    expect(injected).toBe(true)

    // The retired previous Session is corrupt; the fresh current Session has
    // no own turn activity, so the replay's inspect hits the corruption and
    // must fail open with a warning instead of blocking activation.
    const realOpen = ctx.sessionPersistence.open.bind(ctx.sessionPersistence)
    const warn = vi.spyOn(ctx.logger, 'warn')
    ctx.sessionPersistence.open = async (id, access, options) => {
      if (id === previousSessionId) throw new Error('corrupt session log: seq gap in committed region at line 2 (expected 3, got 2)')
      return realOpen(id, access, options)
    }
    presets.failingMount = false
    adapter.enqueue(textResponse('carrying on after the P2 crash.'))
    await initialFiber.dispose()
    await new Promise(resolve => setImmediate(resolve))
    await ctx.plugin(AgentTeam)
    const restarted = await waitFor(() => {
      const status = ctx.agentTeam.members().find(entry => entry.member.memberId === memberId)
      return status !== undefined && status.availability === 'active' ? status : undefined
    })
    expect(restarted.diagnostic).toBeUndefined()
    const resumed = await waitFor(() => ctx.agents.get(restarted.member.sessionId)!)
    const replayWarnings = warn.mock.calls.map(args => String(args[0])).filter(text => text.includes('skipping the replay'))
    expect(replayWarnings.length).toBeGreaterThan(0)
    expect(replayWarnings.some(text => text.includes(previousSessionId) && text.includes('p2member'))).toBe(true)
    // The corrupt Session's carried input is deliberately skipped: the direct
    // input that would have ridden behind the handoff never surfaces.
    await resumed.whenIdle()
    const bodies = resumed.session.ownEvents().filter(event => event.type === 'user/message')
      .map(event => JSON.stringify((event as { data: { content: readonly unknown[] } }).data.content))
    expect(bodies.some(body => body.includes('P2 carried input that must be skipped.'))).toBe(false)
    warn.mockRestore()
  })

  it('fails open with a warning when the previous Session is refused by the session-format migration', async () => {
    const adapter = new ScriptedAdapter()
    const { ctx, workspaceId, presets, teamFiber: initialFiber } = await realHarness(adapter)
    const channel = await ctx.agentTeam.createChannel({ requestId: requestId('p4-channel'), workspaceId, name: 'engineering', description: 'Engineering work' })
    const added = await ctx.agentTeam.addMember({ requestId: requestId('p4-add'), workspaceId, handle: 'p4member', description: 'P4 format refusal', presetId: 'team-member', channelRefs: [channel.channel.channelRef] })
    const memberId = added.status.member.memberId
    const previousSessionId = added.status.member.sessionId

    // Same crash shape as the corruption case: the rollover committed, the new
    // Session never ran, and direct input was racing in the old generation.
    presets.failingMount = true
    adapter.enqueue(toolCallResponse('call-p4-nc', 'context_rollover', { handoff: 'the P4 refusal handoff' }))
    adapter.enqueue(textResponse('rolling into the P4 crash.'))
    const live = ctx.agents.get(previousSessionId)!
    live.followup(createUserMessage({ content: [{ type: 'text', text: 'roll over into the P4 crash' }], source: { kind: 'user' } }))
    await waitFor(() => {
      const current = ctx.agentTeam.members().find(status => status.member.memberId === memberId)
      return current !== undefined && current.member.sessionId !== previousSessionId
        && current.availability === 'unavailable'
        && current.diagnostic?.class === 'preset-composition' ? current : undefined
    })

    // The retired Session is refused by the candidate's own migration audit:
    // deterministic, so no retry can ever read it. Activation must fail open
    // with a warning rather than leave the Member permanently unavailable.
    const realOpen = ctx.sessionPersistence.open.bind(ctx.sessionPersistence)
    const warn = vi.spyOn(ctx.logger, 'warn')
    ctx.sessionPersistence.open = async (id, access, options) => {
      if (id === previousSessionId) throw new SessionFormatUnsupportedError('cannot safely transform unclassified message source; source v0 artifact remains unchanged (test seam)')
      return realOpen(id, access, options)
    }
    presets.failingMount = false
    adapter.enqueue(textResponse('carrying on after the P4 refusal.'))
    await initialFiber.dispose()
    await new Promise(resolve => setImmediate(resolve))
    await ctx.plugin(AgentTeam)
    const restarted = await waitFor(() => {
      const status = ctx.agentTeam.members().find(entry => entry.member.memberId === memberId)
      return status !== undefined && status.availability === 'active' ? status : undefined
    })
    expect(restarted.diagnostic).toBeUndefined()
    const replayWarnings = warn.mock.calls.map(args => String(args[0])).filter(text => text.includes('refused by the session-format migration'))
    expect(replayWarnings.length).toBeGreaterThan(0)
    expect(replayWarnings.some(text => text.includes(previousSessionId) && text.includes('p4member'))).toBe(true)
    warn.mockRestore()
  })

  it('keeps the carried-input replay fail-closed for a non-corruption unreadable previous Session', async () => {
    const adapter = new ScriptedAdapter()
    const { ctx, workspaceId, presets, teamFiber: initialFiber } = await realHarness(adapter)
    const channel = await ctx.agentTeam.createChannel({ requestId: requestId('p2f-channel'), workspaceId, name: 'engineering', description: 'Engineering work' })
    const added = await ctx.agentTeam.addMember({ requestId: requestId('p2f-add'), workspaceId, handle: 'p2fmember', description: 'P2 fail-closed boundary', presetId: 'team-member', channelRefs: [channel.channel.channelRef] })
    const memberId = added.status.member.memberId
    const previousSessionId = added.status.member.sessionId

    // Same crash shape as the fail-open case, but the unreadable cause is a
    // missing file (ENOENT), not log corruption: the bounded fail-open must
    // NOT apply, and activation stays blocked with a diagnostic.
    presets.failingMount = true
    adapter.enqueue(toolCallResponse('call-p2f-nc', 'context_rollover', { handoff: 'the fail-closed handoff' }))
    adapter.enqueue(textResponse('rolling into the fail-closed crash.'))
    const live = ctx.agents.get(previousSessionId)!
    live.followup(createUserMessage({ content: [{ type: 'text', text: 'roll over into the fail-closed crash' }], source: { kind: 'user' } }))
    await waitFor(() => {
      const current = ctx.agentTeam.members().find(status => status.member.memberId === memberId)
      return current !== undefined && current.member.sessionId !== previousSessionId
        && current.availability === 'unavailable'
        && current.diagnostic?.class === 'preset-composition' ? current : undefined
    })

    const realOpen = ctx.sessionPersistence.open.bind(ctx.sessionPersistence)
    ctx.sessionPersistence.open = async (id, access, options) => {
      if (id === previousSessionId) throw Object.assign(new Error(`ENOENT: no such file or directory, scandir 'sessions/${previousSessionId}' (test seam)`), { code: 'ENOENT' })
      return realOpen(id, access, options)
    }
    presets.failingMount = false
    adapter.enqueue(textResponse('this turn must never run.'))
    await initialFiber.dispose()
    await new Promise(resolve => setImmediate(resolve))
    await ctx.plugin(AgentTeam)
    const failed = await waitFor(() => {
      const status = ctx.agentTeam.members().find(entry => entry.member.memberId === memberId)
      return status !== undefined && status.availability === 'unavailable' && status.diagnostic?.class === 'session-unreadable' ? status : undefined
    })
    expect(failed.member.sessionId).not.toBe(previousSessionId)
    expect(ctx.agents.get(failed.member.sessionId)).toBeUndefined()
  })

  it('blocks activation with a session-refused diagnostic when the current binding is refused, and a restart replays the deterministic refusal', async () => {
    const adapter = new ScriptedAdapter()
    const { ctx, workspaceId, teamFiber: initialFiber } = await realHarness(adapter)
    const channel = await ctx.agentTeam.createChannel({ requestId: requestId('ref-channel'), workspaceId, name: 'engineering', description: 'Engineering work' })
    const added = await ctx.agentTeam.addMember({ requestId: requestId('ref-add'), workspaceId, handle: 'refused', description: 'Refused binding', presetId: 'team-member', channelRefs: [channel.channel.channelRef] })
    const memberId = added.status.member.memberId
    const sessionId = added.status.member.sessionId
    expect(added.status.availability).toBe('active')

    // The Member's own current Session becomes deterministically refused.
    // A Host restart re-activates from the persisted binding and must block
    // with the structured refusal diagnostic — not a raw error string.
    const realOpen = ctx.sessionPersistence.open.bind(ctx.sessionPersistence)
    ctx.sessionPersistence.open = async (id, access, options) => {
      if (id === sessionId) throw new SessionFormatUnsupportedError('cannot safely transform unclassified message source (test seam)')
      return realOpen(id, access, options)
    }
    await initialFiber.dispose()
    await new Promise(resolve => setImmediate(resolve))
    await ctx.plugin(AgentTeam)
    const blocked = await waitFor(() => {
      const status = ctx.agentTeam.members().find(entry => entry.member.memberId === memberId)
      return status !== undefined && status.availability === 'unavailable' ? status : undefined
    })
    expect(blocked.diagnostic).toMatchObject({ class: 'session-refused', sessionId, detail: 'cannot safely transform unclassified message source (test seam)' })

    // No write-side repair pass exists anymore: the read-time conversion owns
    // V3 history, and this bundle no longer authors the refused wrapper
    // shape. A restart therefore re-runs the activation, which replays the
    // deterministic refusal and reports it again — never silently, and never
    // claiming the refusal was healed.
    const recovered = await ctx.agentTeam.recoverMember({ requestId: requestId('ref-recover'), workspaceId, memberId })
    expect(recovered.status.availability).toBe('unavailable')
    expect(recovered.status.diagnostic).toMatchObject({ class: 'session-refused', sessionId, detail: 'cannot safely transform unclassified message source (test seam)' })
    expect(ctx.agents.get(sessionId)).toBeUndefined()
  })

  it('recovers a member by re-running activation once the refusal is gone', async () => {
    const adapter = new ScriptedAdapter()
    const { ctx, workspaceId, teamFiber: initialFiber } = await realHarness(adapter)
    const channel = await ctx.agentTeam.createChannel({ requestId: requestId('heal-channel'), workspaceId, name: 'engineering', description: 'Engineering work' })
    const added = await ctx.agentTeam.addMember({ requestId: requestId('heal-add'), workspaceId, handle: 'healing', description: 'Heal retry', presetId: 'team-member', channelRefs: [channel.channel.channelRef] })
    const memberId = added.status.member.memberId
    const sessionId = added.status.member.sessionId

    const realOpen = ctx.sessionPersistence.open.bind(ctx.sessionPersistence)
    ctx.sessionPersistence.open = async (id, access, options) => {
      if (id === sessionId) throw new SessionFormatUnsupportedError('cannot safely transform unclassified message source (test seam)')
      return realOpen(id, access, options)
    }
    await initialFiber.dispose()
    await new Promise(resolve => setImmediate(resolve))
    await ctx.plugin(AgentTeam)
    await waitFor(() => {
      const status = ctx.agentTeam.members().find(entry => entry.member.memberId === memberId)
      return status !== undefined && status.availability === 'unavailable' ? status : undefined
    })

    // The refusal was transient (an out-of-band repair removed it): the
    // restart retry path re-runs the activation, which now succeeds.
    ctx.sessionPersistence.open = realOpen
    const recovered = await ctx.agentTeam.recoverMember({ requestId: requestId('heal-recover'), workspaceId, memberId })
    expect(recovered.status.availability).toBe('active')
    expect(recovered.status.diagnostic).toBeUndefined()
  })

  it('logs a warning with the member handle when activation fails', async () => {
    const adapter = new ScriptedAdapter()
    const { ctx, workspaceId, presets, teamFiber: initialFiber } = await realHarness(adapter)
    const channel = await ctx.agentTeam.createChannel({ requestId: requestId('p3-channel'), workspaceId, name: 'engineering', description: 'Engineering work' })
    const added = await ctx.agentTeam.addMember({ requestId: requestId('p3-add'), workspaceId, handle: 'p3member', description: 'P3 failure visibility', presetId: 'team-member', channelRefs: [channel.channel.channelRef] })
    const memberId = added.status.member.memberId

    // A restart against a broken preset fails the activation; the operator
    // must see the member handle in a warning line, not only in the status
    // diagnostic.
    presets.failingMount = true
    const warn = vi.spyOn(ctx.logger, 'warn')
    await initialFiber.dispose()
    await new Promise(resolve => setImmediate(resolve))
    await ctx.plugin(AgentTeam)
    await waitFor(() => {
      const status = ctx.agentTeam.members().find(entry => entry.member.memberId === memberId)
      return status !== undefined && status.availability === 'unavailable' && status.diagnostic?.class === 'preset-composition' ? status : undefined
    })
    const failures = warn.mock.calls.map(args => String(args[0])).filter(text => text.includes('activation failed'))
    expect(failures.length).toBeGreaterThan(0)
    expect(failures.some(text => text.includes('p3member'))).toBe(true)
    warn.mockRestore()
  })

  it('offers a delivered single-Thread Team boundary as a default checkpoint and rejects multi-Thread boundaries', async () => {
    const adapter = new ScriptedAdapter()
    const { ctx, workspaceId, archived } = await realHarness(adapter)
    const channel = await ctx.agentTeam.createChannel({ requestId: requestId('tbound-channel'), workspaceId, name: 'engineering', description: 'Engineering work' })
    const added = await ctx.agentTeam.addMember({ requestId: requestId('tbound-add'), workspaceId, handle: 'builder', description: 'Builds the implementation', presetId: 'team-member', channelRefs: [channel.channel.channelRef] })
    const memberId = added.status.member.memberId
    const sessionId = added.status.member.sessionId
    const live = ctx.agents.get(sessionId)!

    // Thread A: a direct mention wakes the Member; the delivered notice
    // quotes `Thread: <ref>` — one Thread's facts enter the context.
    const started = await ctx.agentTeam.sendMessage({ requestId: requestId('tbound-a'), workspaceId, channelRef: channel.channel.channelRef, body: 'Builder, thread A work', recipients: [memberId] })
    if (started.kind !== 'committed') throw new Error(`expected committed send, received ${started.kind}`)
    const threadA = started.thread.threadRef
    adapter.enqueue(textResponse('thread A acknowledged.'))
    await waitFor(() => live.session.ownEvents().some(event => event.type === 'user/message'
      && JSON.stringify((event as { data: { content: readonly unknown[] } }).data.content).includes('thread A work')) ? true : undefined)
    await live.whenIdle()

    // The timeline marks the Thread-A delivery boundary as a selectable
    // default checkpoint with exactly that Thread attributed.
    const timelineA = await ctx.agentTeam.contextTimelineForAgent(live, { memberId })
    const boundaryA = timelineA.items.find(item => item.source === 'team-boundary')
    expect(boundaryA).toBeDefined()
    expect(boundaryA!.affectedThreads).toEqual([threadA])
    expect(boundaryA!.restorable).toBe(true)

    // Thread B arrives later: its boundary's RETAINED prefix spans both
    // Threads, so it must not be selectable — the reason says so.
    const second = await ctx.agentTeam.sendMessage({ requestId: requestId('tbound-b'), workspaceId, channelRef: channel.channel.channelRef, body: 'Builder, thread B work', recipients: [memberId] })
    if (second.kind !== 'committed') throw new Error(`expected committed send, received ${second.kind}`)
    const threadB = second.thread.threadRef
    adapter.enqueue(textResponse('thread B acknowledged.'))
    await waitFor(() => live.session.ownEvents().some(event => event.type === 'user/message'
      && JSON.stringify((event as { data: { content: readonly unknown[] } }).data.content).includes('thread B work')) ? true : undefined)
    await live.whenIdle()
    const timelineB = await ctx.agentTeam.contextTimelineForAgent(live, { memberId })
    const boundaries = timelineB.items.filter(item => item.source === 'team-boundary')
    // The newest boundary (thread B delivery) retains both Threads.
    const newest = boundaries.find(item => item.affectedThreads.includes(threadB))
    expect(newest).toBeDefined()
    expect(newest!.restorable).toBe(false)
    expect(newest!.reason).toContain('multiple Threads')
    // The older single-Thread boundary stays restorable with its one Thread.
    const older = boundaries.find(item => item.affectedThreads.length === 1)
    expect(older).toBeDefined()
    expect(older!.restorable).toBe(true)
    expect(older!.checkpointRef).toBe(boundaryA!.checkpointRef)

    // Return through the single-Thread boundary: exact seed prefix, handoff
    // first, and the discarded suffix carries the thread-B noise.
    adapter.enqueue(toolCallResponse('call-tbound-nc', 'context_rollover', { handoff: 'Back to the thread-A anchor.', checkpointRef: boundaryA!.checkpointRef }))
    adapter.enqueue(textResponse('returned to the thread-A boundary.'))
    live.followup(createUserMessage({ content: [{ type: 'text', text: 'return to the thread-A boundary' }], source: { kind: 'user' } }))
    const renewed = await waitFor(() => {
      const current = ctx.agentTeam.members().find(status => status.member.memberId === memberId)
      return current !== undefined && current.member.sessionId !== sessionId ? current : undefined
    })
    const next = await waitFor(() => ctx.agents.get(renewed.member.sessionId)!)
    await waitFor(() => next.session.ownEvents().some(event => event.type === 'user/message') ? true : undefined)
    await next.whenIdle()
    // Seeded at the boundary's completed-turn cut, in the same Session.
    expect(next.session.header.parentSession).toBe(sessionId)
    expect(next.session.header.isSeeded).toBe(true)
    expect(next.session.inheritedEventCount).toBeGreaterThan(0)
    const inherited = next.session.snapshotEvents(0 as never, next.session.inheritedEventCount)
    // The retained prefix still contains thread A's delivered facts…
    expect(JSON.stringify(inherited)).toContain('thread A work')
    // …and discards everything after the boundary, including thread B.
    expect(JSON.stringify(inherited)).not.toContain('thread B work')
    expect(archived).toContain(sessionId)
    expect(() => ctx.agentTeam.validateLedger()).not.toThrow()
  })

  it('keeps default-boundary refs distinct across generations with the same event seq', async () => {
    const adapter = new ScriptedAdapter()
    const { ctx, workspaceId } = await realHarness(adapter)
    const channel = await ctx.agentTeam.createChannel({ requestId: requestId('xseq-channel'), workspaceId, name: 'engineering', description: 'Engineering work' })
    const added = await ctx.agentTeam.addMember({ requestId: requestId('xseq-add'), workspaceId, handle: 'builder', description: 'Builds the implementation', presetId: 'team-member', channelRefs: [channel.channel.channelRef] })
    const memberId = added.status.member.memberId
    const firstSessionId = added.status.member.sessionId

    // Generation 1 receives a direct mention; its notice delivery becomes a
    // team boundary at some event seq in generation 1.
    const first = await ctx.agentTeam.sendMessage({ requestId: requestId('xseq-a'), workspaceId, channelRef: channel.channel.channelRef, body: 'Gen1 thread work', recipients: [memberId] })
    if (first.kind !== 'committed') throw new Error(`expected committed send, received ${first.kind}`)
    const live = ctx.agents.get(firstSessionId)!
    adapter.enqueue(textResponse('gen1 acknowledged.'))
    await waitFor(() => live.session.ownEvents().some(event => event.type === 'user/message'
      && JSON.stringify((event as { data: { content: readonly unknown[] } }).data.content).includes('Gen1 thread work')) ? true : undefined)
    await live.whenIdle()

    // Fresh rollover; generation 2 receives its own mention whose notice
    // delivery lands at the SAME event seq (both generations start at 0).
    adapter.enqueue(toolCallResponse('call-xseq-nc', 'context_rollover', { handoff: 'gen2 handoff' }))
    adapter.enqueue(textResponse('gen2 starting.'))
    live.followup(createUserMessage({ content: [{ type: 'text', text: 'roll over' }], source: { kind: 'user' } }))
    const renewed = await waitFor(() => {
      const current = ctx.agentTeam.members().find(status => status.member.memberId === memberId)
      return current !== undefined && current.member.sessionId !== firstSessionId ? current : undefined
    })
    const secondSessionId = renewed.member.sessionId
    const next = await waitFor(() => ctx.agents.get(secondSessionId)!)
    await waitFor(() => next.session.ownEvents().some(event => event.type === 'user/message') ? true : undefined)
    await next.whenIdle()

    const second = await ctx.agentTeam.sendMessage({ requestId: requestId('xseq-b'), workspaceId, channelRef: channel.channel.channelRef, body: 'Gen2 thread work', recipients: [memberId] })
    if (second.kind !== 'committed') throw new Error(`expected committed send, received ${second.kind}`)
    adapter.enqueue(textResponse('gen2 acknowledged.'))
    await waitFor(() => next.session.ownEvents().some(event => event.type === 'user/message'
      && JSON.stringify((event as { data: { content: readonly unknown[] } }).data.content).includes('Gen2 thread work')) ? true : undefined)
    await next.whenIdle()

    // The generation-2 timeline walks the archived ancestor: BOTH
    // generations' boundaries appear with distinct refs (no `seen`
    // deduplication swallowing the ancestor), and returning through the
    // ancestor's ref seeds from the ANCESTOR's events, not generation 2's.
    const timeline = await ctx.agentTeam.contextTimelineForAgent(next, { memberId, limit: 24 })
    const boundaries = timeline.items.filter(item => item.source === 'team-boundary')
    expect(boundaries.length).toBeGreaterThanOrEqual(2)
    const refs = boundaries.map(item => item.checkpointRef)
    expect(new Set(refs).size).toBe(refs.length)
    // Each boundary names its own source Session; their refs must differ
    // even when the two deliveries anchor at the same event seq in their
    // own Sessions.
    const gen2Boundary = boundaries.find(item => item.sourceSessionId === secondSessionId)
    const gen1Boundary = boundaries.find(item => item.sourceSessionId === firstSessionId)
    expect(gen1Boundary).toBeDefined()
    expect(gen2Boundary).toBeDefined()
    expect(gen1Boundary!.checkpointRef).not.toBe(gen2Boundary!.checkpointRef)

    // Returning through the ancestor boundary seeds generation 1's prefix:
    // the retained context contains the gen1 delivery and NOT gen2's.
    adapter.enqueue(toolCallResponse('call-xseq-return', 'context_rollover', { handoff: 'Back to the gen1 anchor.', checkpointRef: gen1Boundary!.checkpointRef }))
    adapter.enqueue(textResponse('returned to gen1.'))
    next.followup(createUserMessage({ content: [{ type: 'text', text: 'return to gen1' }], source: { kind: 'user' } }))
    const returned = await waitFor(() => {
      const current = ctx.agentTeam.members().find(status => status.member.memberId === memberId)
      return current !== undefined && current.member.sessionId !== secondSessionId ? current : undefined
    })
    const third = await waitFor(() => ctx.agents.get(returned.member.sessionId)!)
    await waitFor(() => third.session.ownEvents().some(event => event.type === 'user/message') ? true : undefined)
    await third.whenIdle()
    const inherited = third.session.snapshotEvents(0 as never, third.session.inheritedEventCount)
    expect(JSON.stringify(inherited)).toContain('Gen1 thread work')
    expect(JSON.stringify(inherited)).not.toContain('Gen2 thread work')
    expect(() => ctx.agentTeam.validateLedger()).not.toThrow()
  })

  it('rejects a second consecutive start boundary as multi-Thread — preserved, not a defect', async () => {
    const adapter = new ScriptedAdapter()
    const { ctx, workspaceId } = await realHarness(adapter)
    const channel = await ctx.agentTeam.createChannel({ requestId: requestId('twostart-channel'), workspaceId, name: 'engineering', description: 'Engineering work' })
    const added = await ctx.agentTeam.addMember({ requestId: requestId('twostart-add'), workspaceId, handle: 'builder', description: 'Builds the implementation', presetId: 'team-member', channelRefs: [channel.channel.channelRef] })
    const memberId = added.status.member.memberId
    const sessionId = added.status.member.sessionId
    const live = ctx.agents.get(sessionId)!

    // A delivered mention seeds Thread A's first-arrival boundary; then the
    // Member starts a second Thread B of its own. Thread B's start boundary
    // retains facts from BOTH Threads, so it must be refused — the
    // multi-Thread rejection is the designed behavior (a return would drop
    // the other Thread's knowledge), never something to "fix".
    const notice = await ctx.agentTeam.sendMessage({ requestId: requestId('twostart-a'), workspaceId, channelRef: channel.channel.channelRef, body: 'Thread A context', recipients: [memberId] })
    if (notice.kind !== 'committed') throw new Error(`expected committed send, received ${notice.kind}`)
    adapter.enqueue(textResponse('thread A context read.'))
    await waitFor(() => live.session.ownEvents().some(event => event.type === 'user/message'
      && JSON.stringify((event as { data: { content: readonly unknown[] } }).data.content).includes('Thread A context')) ? true : undefined)
    await live.whenIdle()

    await ctx.agentTeam.readThreadForAgent(live, { requestId: requestId('twostart-read'), workspaceId, threadRef: notice.thread.threadRef })
    adapter.enqueue(toolCallResponse('call-twostart-b', 'team_message', { action: 'start', channelRef: channel.channel.channelRef, body: 'Member starts thread B' }))
    adapter.enqueue(textResponse('started thread B.'))
    live.followup(createUserMessage({ content: [{ type: 'text', text: 'start thread B' }], source: { kind: 'user' } }))
    await waitForIdle(ctx, live)
    await new Promise(resolve => setTimeout(resolve, 50))

    const timeline = await ctx.agentTeam.contextTimelineForAgent(live, { memberId, limit: 24 })
    const boundaries = timeline.items.filter(item => item.source === 'team-boundary')
    // The start of Thread B is labeled by action class.
    const startBoundary = boundaries.find(item => item.name === 'Team message')
    expect(startBoundary).toBeDefined()
    // Its retained prefix spans both Threads' facts, so it is refused.
    expect(startBoundary!.affectedThreads).toContain(notice.thread.threadRef)
    expect(startBoundary!.restorable).toBe(false)
    expect(startBoundary!.reason).toContain('multiple Threads')
    // The first-arrival boundary of Thread A stays single-Thread and restorable.
    const firstArrival = boundaries.find(item => item.affectedThreads.length === 1)
    expect(firstArrival).toBeDefined()
    expect(firstArrival!.restorable).toBe(true)
    expect(() => ctx.agentTeam.validateLedger()).not.toThrow()
  })

  it('attributes a claim-mutation boundary through its Task and rejects the cross-Thread mix', async () => {
    const adapter = new ScriptedAdapter()
    const { ctx, workspaceId } = await realHarness(adapter)
    const channel = await ctx.agentTeam.createChannel({ requestId: requestId('mix-channel'), workspaceId, name: 'engineering', description: 'Engineering work' })
    const added = await ctx.agentTeam.addMember({ requestId: requestId('mix-add'), workspaceId, handle: 'builder', description: 'Builds the implementation', presetId: 'team-member', channelRefs: [channel.channel.channelRef] })
    const memberId = added.status.member.memberId
    const sessionId = added.status.member.sessionId
    const live = ctx.agents.get(sessionId)!

    // Thread A delivers a notice first; then the Member claims a Task on a
    // DIFFERENT Thread B. The claim boundary must attribute BOTH Threads
    // (A's delivered facts + B's claimed Task) and refuse selection — the
    // old notice-text-only attribution would have wrongly seen one Thread.
    const notice = await ctx.agentTeam.sendMessage({ requestId: requestId('mix-a'), workspaceId, channelRef: channel.channel.channelRef, body: 'Thread A context', recipients: [memberId] })
    if (notice.kind !== 'committed') throw new Error(`expected committed send, received ${notice.kind}`)
    adapter.enqueue(textResponse('thread A context read.'))
    await waitFor(() => live.session.ownEvents().some(event => event.type === 'user/message'
      && JSON.stringify((event as { data: { content: readonly unknown[] } }).data.content).includes('Thread A context')) ? true : undefined)
    await live.whenIdle()

    const started = await ctx.agentTeam.sendMessage({ asTask: true, requestId: requestId('mix-b-task'), workspaceId, channelRef: channel.channel.channelRef, body: 'Task B on another thread', recipients: [memberId] })
    if (started.kind !== 'committed') throw new Error(`expected committed start, received ${started.kind}`)
    const read = await ctx.agentTeam.readThreadForAgent(live, { requestId: requestId('mix-b-read'), workspaceId, taskRef: started.task!.taskRef })
    adapter.enqueue(toolCallResponse('call-mix-claim', 'team_claim', { action: 'claim', taskRef: started.task!.taskRef, baseRevision: read.thread.revision, direction: 'own task B' }))
    adapter.enqueue(textResponse('claimed task B.'))
    live.followup(createUserMessage({ content: [{ type: 'text', text: 'claim task B' }], source: { kind: 'user' } }))
    await live.whenIdle()
    await new Promise(resolve => setTimeout(resolve, 50))

    const timeline = await ctx.agentTeam.contextTimelineForAgent(live, { memberId, limit: 24 })
    const boundaries = timeline.items.filter(item => item.source === 'team-boundary')
    // The claim boundary (newest team boundary) carries both Threads.
    const claimBoundary = boundaries[0]
    expect(claimBoundary).toBeDefined()
    expect(claimBoundary!.affectedThreads).toContain(notice.thread.threadRef)
    expect(claimBoundary!.affectedThreads).toContain(started.thread.threadRef)
    expect(claimBoundary!.restorable).toBe(false)
    expect(claimBoundary!.reason).toContain('multiple Threads')
    // And the boundary is refused as a return target.
    adapter.enqueue(toolCallResponse('call-mix-return', 'context_rollover', { handoff: 'cross-thread attempt', checkpointRef: claimBoundary!.checkpointRef }))
    adapter.enqueue(textResponse('the return was refused.'))
    live.followup(createUserMessage({ content: [{ type: 'text', text: 'try returning' }], source: { kind: 'user' } }))
    await waitForIdle(ctx, live)
    await new Promise(resolve => setTimeout(resolve, 100))
    const current = ctx.agentTeam.members().find(status => status.member.memberId === memberId)!
    expect(current.member.sessionId).toBe(sessionId)
    expect(() => ctx.agentTeam.validateLedger()).not.toThrow()
  })

  it('delivers handoff, carried input, then the rederived Inbox in order across a live swap', async () => {
    const adapter = new ScriptedAdapter()
    const { ctx, workspaceId } = await realHarness(adapter)
    const channel = await ctx.agentTeam.createChannel({ requestId: requestId('order-channel'), workspaceId, name: 'engineering', description: 'Engineering work' })
    const added = await ctx.agentTeam.addMember({ requestId: requestId('order-add'), workspaceId, handle: 'builder', description: 'Builds the implementation', presetId: 'team-member', channelRefs: [channel.channel.channelRef] })
    const memberId = added.status.member.memberId
    const firstSessionId = added.status.member.sessionId

    // Unread Team facts exist at rollover time AND racing direct input
    // arrives in the transition window: the new generation must read the
    // handoff first, the carried input second, and the rederived Inbox
    // third — the steer lane may never leapfrog the carried messages.
    const unread = await ctx.agentTeam.sendMessage({ requestId: requestId('order-unread'), workspaceId, channelRef: channel.channel.channelRef, body: 'Unread thread facts before the swap', recipients: [memberId] })
    if (unread.kind !== 'committed') throw new Error(`expected committed send, received ${unread.kind}`)

    // Response budget: the pre-swap Inbox wake, the rollover tool turn, the
    // carried-input turn, and the sequenced Inbox turn each consume one.
    adapter.enqueue(textResponse('reading the unread facts first.'))
    adapter.enqueue(toolCallResponse('call-order-nc', 'context_rollover', { handoff: 'order handoff' }))
    adapter.enqueue(textResponse('carrying the input over.'))
    adapter.enqueue(textResponse('inbox turn after the carried input.'))
    const live = ctx.agents.get(firstSessionId)!
    let injected = false
    const disposeObserver = ctx.on('session/event', (session, event) => {
      if (session.id !== firstSessionId || event.type !== 'turn/end' || injected) return
      // Only the rollover turn counts: the pending intent must already be
      // durable, or the injected input would be consumed by that same turn
      // instead of riding behind the handoff.
      const state = foldTeamContextProjection(live.session.ownEvents(), { sessionId: live.session.id })
      if (state.pending === null) return
      injected = true
      queueMicrotask(() => {
        live.followup(createUserMessage({ content: [{ type: 'text', text: 'Carried direct input in the transition window.' }], source: { kind: 'user' } }))
      })
    })
    live.followup(createUserMessage({ content: [{ type: 'text', text: 'roll over now' }], source: { kind: 'user' } }))
    const renewed = await waitFor(() => {
      const current = ctx.agentTeam.members().find(status => status.member.memberId === memberId)
      return current !== undefined && current.member.sessionId !== firstSessionId ? current : undefined
    })
    const next = await waitFor(() => ctx.agents.get(renewed.member.sessionId)!)
    disposeObserver()
    await waitFor(() => {
      const bodies = next.session.ownEvents().filter(event => event.type === 'user/message')
        .map(event => JSON.stringify((event as { data: { content: readonly unknown[] } }).data.content))
      return bodies.some(body => body.includes('Team Inbox has unread work')) ? true : undefined
    })
    await next.whenIdle()
    await new Promise(resolve => setTimeout(resolve, 100))

    const bodies = next.session.ownEvents().filter(event => event.type === 'user/message')
      .map(event => (event as { data: { content: ReadonlyArray<{ type: string; text?: string }> } }).data.content
        .filter(block => block.type === 'text').map(block => block.text ?? '').join(''))
    const handoffIndex = bodies.findIndex(body => body.includes('order handoff'))
    const carriedIndex = bodies.findIndex(body => body.includes('Carried direct input in the transition window'))
    const inboxIndex = bodies.findIndex(body => body.includes('Team Inbox has unread work'))
    expect(handoffIndex).toBeGreaterThanOrEqual(0)
    expect(carriedIndex).toBeGreaterThan(handoffIndex)
    expect(inboxIndex).toBeGreaterThan(carriedIndex)
    expect(() => ctx.agentTeam.validateLedger()).not.toThrow()
  })

  it('does not duplicate carried input that a restart replays from a pending inbox splice, and keeps delivery order', async () => {
    // Call 1 is the pre-crash rollover turn; call 2 is the recovered
    // handoff turn — gated mid-request so the carried input stays observably
    // PENDING (spliced, unclaimed, unsurfaced) while the handoff turn runs.
    const adapter = new GatedAdapter(2)
    const { ctx, workspaceId, presets, teamFiber: initialFiber } = await realHarness(adapter)
    const channel = await ctx.agentTeam.createChannel({ requestId: requestId('pendc-channel'), workspaceId, name: 'engineering', description: 'Engineering work' })
    const added = await ctx.agentTeam.addMember({ requestId: requestId('pendc-add'), workspaceId, handle: 'builder', description: 'Builds the implementation', presetId: 'team-member', channelRefs: [channel.channel.channelRef] })
    const memberId = added.status.member.memberId
    const firstSessionId = added.status.member.sessionId

    // Crash the rollover after its commit with racing direct input in the
    // old generation's inbox (durable splice → carried candidate).
    presets.failingMount = true
    adapter.enqueue(toolCallResponse('call-pendc-nc', 'context_rollover', { handoff: 'the pending-carried handoff' }))
    adapter.enqueue(textResponse('rolling into the crash.'))
    const live = ctx.agents.get(firstSessionId)!
    let injected = false
    const disposeObserver = ctx.on('session/event', (session, event) => {
      if (session.id !== firstSessionId || event.type !== 'turn/end' || injected) return
      const state = foldTeamContextProjection(live.session.ownEvents(), { sessionId: live.session.id })
      if (state.pending === null) return
      injected = true
      queueMicrotask(() => {
        live.followup(createUserMessage({ content: [{ type: 'text', text: 'Pending-splice carried input.' }], source: { kind: 'user' } }))
      })
    })
    live.followup(createUserMessage({ content: [{ type: 'text', text: 'roll over into the crash' }], source: { kind: 'user' } }))
    await waitFor(() => {
      const current = ctx.agentTeam.members().find(status => status.member.memberId === memberId)
      return current !== undefined && current.member.sessionId !== firstSessionId
        && current.availability === 'unavailable'
        && current.diagnostic?.class === 'preset-composition' ? current : undefined
    })
    disposeObserver()
    expect(injected).toBe(true)
    const newSessionId = ctx.agentTeam.members().find(status => status.member.memberId === memberId)!.member.sessionId

    // First restart: recovery steers the handoff (call 2, gated mid-request)
    // and the carried input rides the follow-up lane behind it. While the
    // handoff model call blocks, the carried input is provably in the
    // PENDING state: queued in the live inbox, claimed by no turn, surfaced
    // as no `user/message` — the exact claim-before-surface seam a crash
    // between the two turns would hit.
    presets.failingMount = false
    await initialFiber.dispose()
    await new Promise(resolve => setImmediate(resolve))
    const secondFiber = await ctx.plugin(AgentTeam)
    const firstRestart = await waitFor(() => {
      const status = ctx.agentTeam.members().find(entry => entry.member.memberId === memberId)
      return status !== undefined && status.availability === 'active' ? status : undefined
    })
    expect(firstRestart.member.sessionId).toBe(newSessionId)
    await adapter.started.promise
    const firstRestartAgent = (await waitFor(() => ctx.agents.get(newSessionId)!))!
    const pendingCarried = [...firstRestartAgent.inbox.nextStep, ...firstRestartAgent.inbox.nextTurn]
      .filter(message => JSON.stringify(message.content).includes('Pending-splice carried input'))
    const surfacedCarried = firstRestartAgent.session.ownEvents().filter(event => event.type === 'user/message'
      && JSON.stringify((event as { data: { content: readonly unknown[] } }).data.content).includes('Pending-splice carried input'))
    expect(pendingCarried.length).toBeGreaterThanOrEqual(1)
    expect(surfacedCarried).toHaveLength(0)

    // Release the gate: the handoff turn completes, the carried turn claims
    // and surfaces the input exactly once. A crash HERE would replay the
    // splice; a later restart must never duplicate the delivered message.
    adapter.release.resolve()
    await waitFor(() => {
      const surfaced = firstRestartAgent.session.ownEvents().filter(event => event.type === 'user/message')
        .map(event => JSON.stringify((event as { data: { content: readonly unknown[] } }).data.content))
      return surfaced.some(body => body.includes('Pending-splice carried input')) ? true : undefined
    })
    await firstRestartAgent.whenIdle()

    // Second Host restart after the carried input landed: delivered-id
    // dedupe keeps it at exactly one, and the order stays stable.
    await ctx.agentTeam.suspendMember({ requestId: requestId('pendc-suspend'), memberId })
    await secondFiber.dispose()
    await new Promise(resolve => setImmediate(resolve))
    await ctx.plugin(AgentTeam)
    adapter.enqueue(textResponse('carried input handled.'))
    await ctx.agentTeam.resumeMember({ requestId: requestId('pendc-resume'), memberId })
    const resumed = await waitFor(() => {
      const agent = ctx.agents.get(newSessionId)
      return agent !== undefined && agent.status === 'idle' ? agent : undefined
    })
    await resumed.whenIdle()
    await new Promise(resolve => setTimeout(resolve, 100))

    const bodies = resumed.session.ownEvents().filter(event => event.type === 'user/message')
      .map(event => (event as { data: { content: ReadonlyArray<{ type: string; text?: string }> } }).data.content
        .filter(block => block.type === 'text').map(block => block.text ?? '').join(''))
    const carried = bodies.filter(body => body.includes('Pending-splice carried input'))
    expect(carried).toHaveLength(1)
    const handoffPos = bodies.findIndex(body => body.includes('the pending-carried handoff'))
    const carriedPos = bodies.findIndex(body => body.includes('Pending-splice carried input'))
    expect(handoffPos).toBeGreaterThanOrEqual(0)
    expect(carriedPos).toBeGreaterThan(handoffPos)
    expect(() => ctx.agentTeam.validateLedger()).not.toThrow()
  })

  it('rejects returning a small current child to an ancestor seed priced above the handoff budget', async () => {
    const adapter = new ScriptedAdapter()
    const { ctx, workspaceId, pressureState } = await realHarness(adapter)
    const channel = await ctx.agentTeam.createChannel({ requestId: requestId('biga-channel'), workspaceId, name: 'engineering', description: 'Engineering work' })
    const added = await ctx.agentTeam.addMember({ requestId: requestId('biga-add'), workspaceId, handle: 'builder', description: 'Builds the implementation', presetId: 'team-member', channelRefs: [channel.channel.channelRef] })
    const memberId = added.status.member.memberId
    const firstSessionId = added.status.member.sessionId

    // Generation 1's only work turn records an anchor while "large": the
    // meter reads far above the handoff budget for GENERATION 1's own
    // replayed measurement. The current generation stays small (5K) so only
    // the source-replayed pricing can catch the oversized ancestor seed —
    // the old current-usage pricing would have estimated a few thousand
    // tokens and waved the return through.
    pressureState.usageTokens = 5_000
    adapter.enqueue(toolCallResponse('call-biga-cp', 'context_checkpoint', { name: 'big anchor' }))
    adapter.enqueue(textResponse('big anchor recorded.'))
    const live = ctx.agents.get(firstSessionId)!
    live.followup(createUserMessage({ content: [{ type: 'text', text: 'record the big anchor' }], source: { kind: 'user' } }))
    await waitFor(() => foldTeamContextProjection(live.session.ownEvents(), { sessionId: live.session.id }).checkpoints.some(entry => entry.turnEndSeq !== -1) ? true : undefined)
    await live.whenIdle()

    // Fresh rollover into a small generation 2: the current child is cheap,
    // but the ANCESTOR's anchor retains the ancestor's real size.
    adapter.enqueue(toolCallResponse('call-biga-nc', 'context_rollover', { handoff: 'small fresh generation' }))
    adapter.enqueue(textResponse('small generation running.'))
    live.followup(createUserMessage({ content: [{ type: 'text', text: 'roll over fresh' }], source: { kind: 'user' } }))
    const renewed = await waitFor(() => {
      const current = ctx.agentTeam.members().find(status => status.member.memberId === memberId)
      return current !== undefined && current.member.sessionId !== firstSessionId ? current : undefined
    })
    const next = await waitFor(() => ctx.agents.get(renewed.member.sessionId)!)
    await waitFor(() => next.session.ownEvents().some(event => event.type === 'user/message') ? true : undefined)
    await next.whenIdle()
    // The ancestor grew large by the time it is REPLAYED — no live
    // generation sees the big number; only the source-replayed pricing
    // (timeline and return guard) reads it. Scaled to the anchor's retained
    // share, one million still prices far above the 320K route's 291,200
    // handoff budget.
    pressureState.bySession.set(firstSessionId, 1_000_000)

    // The timeline prices the ancestor anchor against the ANCESTOR's own
    // measurement (replayed through the meter): the retained estimate stays
    // above the handoff budget even though the current generation is tiny.
    const timeline = await ctx.agentTeam.contextTimelineForAgent(next, { memberId })
    const anchor = timeline.items.find(item => item.checkpointRef === checkpointRefFor(firstSessionId, 'call-biga-cp'))
    expect(anchor).toBeDefined()
    expect(anchor!.restorable).toBe(false)
    expect(anchor!.reason).toContain('handoff budget')
    // And the return is refused: a small child must not adopt an
    // over-budget ancestor seed.
    adapter.enqueue(toolCallResponse('call-biga-return', 'context_rollover', { handoff: 'attempt the big return', checkpointRef: anchor!.checkpointRef }))
    adapter.enqueue(textResponse('the big return was refused.'))
    next.followup(createUserMessage({ content: [{ type: 'text', text: 'try returning to the big anchor' }], source: { kind: 'user' } }))
    await waitForIdle(ctx, next)
    await new Promise(resolve => setTimeout(resolve, 100))
    const current = ctx.agentTeam.members().find(status => status.member.memberId === memberId)!
    expect(current.member.sessionId).toBe(renewed.member.sessionId)
    expect(() => ctx.agentTeam.validateLedger()).not.toThrow()
  })

  it('fails closed when the ancestor seed source cannot be measured', async () => {
    const adapter = new ScriptedAdapter()
    const { ctx, workspaceId, pressureState } = await realHarness(adapter)
    const channel = await ctx.agentTeam.createChannel({ requestId: requestId('unmeas-channel'), workspaceId, name: 'engineering', description: 'Engineering work' })
    const added = await ctx.agentTeam.addMember({ requestId: requestId('unmeas-add'), workspaceId, handle: 'builder', description: 'Builds the implementation', presetId: 'team-member', channelRefs: [channel.channel.channelRef] })
    const memberId = added.status.member.memberId
    const firstSessionId = added.status.member.sessionId

    // Generation 1 records an anchor; a fresh rollover follows.
    adapter.enqueue(toolCallResponse('call-unmeas-cp', 'context_checkpoint', { name: 'ancestor anchor' }))
    adapter.enqueue(textResponse('anchor recorded.'))
    const live = ctx.agents.get(firstSessionId)!
    live.followup(createUserMessage({ content: [{ type: 'text', text: 'record the anchor' }], source: { kind: 'user' } }))
    await waitFor(() => foldTeamContextProjection(live.session.ownEvents(), { sessionId: live.session.id }).checkpoints.some(entry => entry.turnEndSeq !== -1) ? true : undefined)
    await live.whenIdle()

    adapter.enqueue(toolCallResponse('call-unmeas-nc', 'context_rollover', { handoff: 'fresh generation' }))
    adapter.enqueue(textResponse('fresh generation running.'))
    live.followup(createUserMessage({ content: [{ type: 'text', text: 'roll over fresh' }], source: { kind: 'user' } }))
    const renewed = await waitFor(() => {
      const current = ctx.agentTeam.members().find(status => status.member.memberId === memberId)
      return current !== undefined && current.member.sessionId !== firstSessionId ? current : undefined
    })
    const next = await waitFor(() => ctx.agents.get(renewed.member.sessionId)!)
    await waitFor(() => next.session.ownEvents().some(event => event.type === 'user/message') ? true : undefined)
    await next.whenIdle()

    // The ancestor's measurement now fails (the meter throws for it): the
    // ancestor anchor must become non-restorable with an explicit reason —
    // never priced as zero — and the return must be refused outright.
    pressureState.failFor.add(firstSessionId)
    const timeline = await ctx.agentTeam.contextTimelineForAgent(next, { memberId })
    const anchor = timeline.items.find(item => item.checkpointRef === checkpointRefFor(firstSessionId, 'call-unmeas-cp'))
    expect(anchor).toBeDefined()
    expect(anchor!.restorable).toBe(false)
    expect(anchor!.reason).toContain('cannot be measured')

    adapter.enqueue(toolCallResponse('call-unmeas-return', 'context_rollover', { handoff: 'attempt the unmeasurable return', checkpointRef: anchor!.checkpointRef }))
    adapter.enqueue(textResponse('the unmeasurable return was refused.'))
    next.followup(createUserMessage({ content: [{ type: 'text', text: 'try returning to the unmeasurable anchor' }], source: { kind: 'user' } }))
    await waitForIdle(ctx, next)
    await new Promise(resolve => setTimeout(resolve, 100))
    const current = ctx.agentTeam.members().find(status => status.member.memberId === memberId)!
    expect(current.member.sessionId).toBe(renewed.member.sessionId)
    expect(() => ctx.agentTeam.validateLedger()).not.toThrow()
  })

  /** Count handoff-sourced user messages in one agent's own log. */
  function archivedHandoffs(agent: ReturnType<Context['agents']['get']>): readonly unknown[] {
    return agent!.session.ownEvents().filter(event => event.type === 'user/message'
      && isHandoffMessage(event.data))
  }
})
describe('Agent Team Member private memory directory sanitization (issue #7)', () => {
  it('derives a Windows-safe directory segment without touching the member ref', async () => {
    const { memberMemoryDirectoryName } = await import('../src/member-runtime.ts')
    const memberId = 'member:9d903b7c-0f9f-4d7c-8be9-3f5c0f8f1a2b' as AgentTeamMemberId
    expect(memberMemoryDirectoryName(memberId)).toBe('member-9d903b7c-0f9f-4d7c-8be9-3f5c0f8f1a2b')
    // No path-segment-forbidden characters remain on any platform.
    expect(memberMemoryDirectoryName(memberId)).not.toContain(':')
  })

  it('sanitizes only the final segment of a legacy colon path on any platform', async () => {
    // F8: the fallback must be segment arithmetic, not whole-string length
    // math on the memberId. A Windows drive-letter prefix keeps its colon; a
    // recorded path whose final segment is not the memberId no longer
    // crashes and still resolves to the member's sanitized directory.
    const { memberMemoryDirectoryPath } = await import('../src/member-runtime.ts')
    const memberId = 'member:1a2b3c4d-0000-4000-8000-000000000001' as AgentTeamMemberId
    expect(memberMemoryDirectoryPath({ memberId, privateMemoryPath: '/home/yu/.dsh/agent-team/members/member:1a2b3c4d-0000-4000-8000-000000000001' }))
      .toBe('/home/yu/.dsh/agent-team/members/member-1a2b3c4d-0000-4000-8000-000000000001')
    expect(memberMemoryDirectoryPath({ memberId, privateMemoryPath: 'C:\\Users\\team\\.dsh\\agent-team\\members\\member:1a2b3c4d-0000-4000-8000-000000000001' }))
      .toBe('C:\\Users\\team\\.dsh\\agent-team\\members\\member-1a2b3c4d-0000-4000-8000-000000000001')
    // A colon-free final segment keeps the recorded path verbatim even when
    // earlier segments carry the Windows drive-letter colon — a member
    // record without a memberId never reaches the rewrite branch.
    expect(memberMemoryDirectoryPath({ memberId: undefined as never, privateMemoryPath: 'C:\\Users\\RUNNER~1\\AppData\\Local\\Temp\\team-member-memory-x' }))
      .toBe('C:\\Users\\RUNNER~1\\AppData\\Local\\Temp\\team-member-memory-x')
    expect(memberMemoryDirectoryPath({ memberId, privateMemoryPath: 'C:\\dsh-homes\\team\\.dsh\\agent-team\\members\\a1' }))
      .toBe('C:\\dsh-homes\\team\\.dsh\\agent-team\\members\\a1')
    // A colon in the final segment without any separator collapses to the
    // sanitized member name.
    expect(memberMemoryDirectoryPath({ memberId, privateMemoryPath: 'member:1a2b3c4d-0000-4000-8000-000000000001' }))
      .toBe('member-1a2b3c4d-0000-4000-8000-000000000001')
  })

  it('provisions new Members under a colon-free private memory path', async () => {
    const { ctx, workspaceId } = await realHarness()
    await ctx.agentTeam.createChannel({ requestId: requestId('san-channel'), workspaceId, name: 'engineering', description: 'Engineering work' })
    const added = await ctx.agentTeam.addMember({ requestId: requestId('san-add'), workspaceId, handle: 'builder', description: 'Builds the implementation', presetId: 'team-member', channelRefs: [] })
    const member = added.status.member
    expect(member.memberId).toContain(':')
    // The colon-free guarantee is about the directory segment: a Windows
    // absolute prefix still carries its drive-letter colon (F7b).
    const recordedDirectory = member.privateMemoryPath.replaceAll('\\', '/')
    expect(basename(recordedDirectory)).not.toContain(':')
    expect(recordedDirectory).toContain(member.memberId.replaceAll(':', '-'))
    await expect(access(join(member.privateMemoryPath, 'notes'))).resolves.toBeUndefined()
    await expect(access(join(member.privateMemoryPath, 'skills'))).resolves.toBeUndefined()
    await expect(access(join(member.privateMemoryPath, 'memory.md'))).resolves.toBeUndefined()
    expect(() => ctx.agentTeam.validateLedger()).not.toThrow()
  })

  it('migrates a legacy colon directory onto the sanitized path on activation, preserving memory', async () => {
    const { ctx } = await realHarness()
    // Exercise the migration seam directly with a synthetic pre-fix Member
    // record: the ledger recorded the colon path and the colon directory
    // holds the Member's existing private memory. On Windows the colon
    // directory cannot be constructed at all (NTFS parses it as an ADS
    // separator), so the legacy record there is the path-only form (F7c).
    const memberId = 'member:1a2b3c4d-0000-4000-8000-000000000001' as AgentTeamMemberId
    const parent = join(process.env.DSH_HOME!, 'agent-team', 'members')
    const legacyPath = join(parent, memberId)
    const sanitized = join(parent, memberId.replaceAll(':', '-'))
    const legacyDirectoryExists = process.platform !== 'win32'
    if (legacyDirectoryExists) {
      await mkdir(join(legacyPath, 'notes'), { recursive: true })
      await writeFile(join(legacyPath, 'notes', 'kept.md'), 'persistent note')
      await writeFile(join(legacyPath, 'memory.md'), '# Member memory\n\n## Stable facts\n- legacy fact\n')
    }

    const { MemberRuntime } = await import('../src/member-runtime.ts')
    const runtime = new MemberRuntime({ ctx: ctx as never, liveMemberContext: () => { throw new Error('unused') }, runningAgents: new Set() })
    await runtime.initializePrivateMemory(sanitized, legacyPath)

    if (legacyDirectoryExists) {
      // The sanitized directory now holds the migrated memory; the colon
      // directory is gone (renamed, not copied).
      await expect(readFile(join(sanitized, 'notes', 'kept.md'), 'utf8')).resolves.toBe('persistent note')
      await expect(readFile(join(sanitized, 'memory.md'), 'utf8')).resolves.toContain('legacy fact')
      await expect(access(legacyPath)).rejects.toThrow()
    } else {
      // Windows: no legacy directory could exist, so activation provisions
      // the sanitized directory from scratch without throwing.
      await expect(access(join(sanitized, 'notes'))).resolves.toBeUndefined()
    }

    // Re-running activation is idempotent: sanitized wins, no throw.
    await runtime.initializePrivateMemory(sanitized, legacyPath)
    if (legacyDirectoryExists) {
      await expect(readFile(join(sanitized, 'notes', 'kept.md'), 'utf8')).resolves.toBe('persistent note')
    }
  })

  it('refuses to migrate recorded private memory that lives under another DSH home', async () => {
    const { ctx, root } = await realHarness()
    // The recorded path is a durable absolute fact. In a process resolving a
    // different DSH home (an isolated test home, a second instance) the
    // sanitized target lands in THAT home while the record still names the real
    // Member directory; renaming across trees took one whole private memory out
    // of ~/.dsh on 2026-09-13, silently. The live harness keeps DSH_HOME at
    // <root>/dsh-home, so <root>/other-home is a foreign home.
    const memberId = 'member:1a2b3c4d-0000-4000-8000-000000000003' as AgentTeamMemberId
    const legacyPath = join(root, 'other-home', 'agent-team', 'members', memberId.replaceAll(':', '-'))
    await mkdir(join(legacyPath, 'notes'), { recursive: true })
    await writeFile(join(legacyPath, 'notes', 'kept.md'), 'real private memory')
    const sanitized = join(process.env.DSH_HOME!, 'agent-team', 'members', memberId.replaceAll(':', '-'))

    const { MemberRuntime } = await import('../src/member-runtime.ts')
    const runtime = new MemberRuntime({ ctx: ctx as never, liveMemberContext: () => { throw new Error('unused') }, runningAgents: new Set() })
    await runtime.initializePrivateMemory(sanitized, legacyPath)

    // The foreign directory is untouched — not moved, and not copied either: a
    // copy would leak the Member's private memory into the foreign home.
    await expect(readFile(join(legacyPath, 'notes', 'kept.md'), 'utf8')).resolves.toBe('real private memory')
    await expect(access(join(legacyPath, 'memory.md'))).rejects.toThrow()
    // This home still provisions the Member, from scratch and in place.
    await expect(readFile(join(sanitized, 'memory.md'), 'utf8')).resolves.toContain('# Member memory')
    await expect(access(join(sanitized, 'notes'))).resolves.toBeUndefined()
  })

  it('deletes recorded private memory only inside this DSH home', async () => {
    const { ctx, root, archived } = await realHarness()
    const { MemberRuntime } = await import('../src/member-runtime.ts')
    const runtime = new MemberRuntime({ ctx: ctx as never, liveMemberContext: () => { throw new Error('unused') }, runningAgents: new Set() })

    // A removal running under another DSH home must not delete the directory
    // the record names: that is the real Member's private memory, and this is
    // the shape that wiped three live directories on 2026-08-23.
    const foreignId = 'member:1a2b3c4d-0000-4000-8000-000000000004' as AgentTeamMemberId
    // Containment is about the location, not the spelling: this arm only needs
    // a directory outside this process's members root, so it uses the sanitized
    // name — win32 cannot create a colon directory at all (the colon is an NTFS
    // alternate-data-stream separator, so mkdir reports ENOENT). The colon
    // spelling is covered by the same-home arm below, gated to the platforms
    // that can hold such a directory.
    const foreignPath = join(root, 'other-home', 'agent-team', 'members', foreignId.replaceAll(':', '-'))
    await mkdir(join(foreignPath, 'notes'), { recursive: true })
    await writeFile(join(foreignPath, 'notes', 'kept.md'), 'real private memory')
    await runtime.cleanupRemovedMember({ memberId: foreignId, sessionId: SessionId('session:probe-foreign-cleanup'), privateMemoryPath: foreignPath } as never)
    await expect(readFile(join(foreignPath, 'notes', 'kept.md'), 'utf8')).resolves.toBe('real private memory')

    // Same home: both the recorded legacy colon directory and its sanitized
    // spelling are this process's to remove.
    const parent = join(process.env.DSH_HOME!, 'agent-team', 'members')
    const localId = 'member:1a2b3c4d-0000-4000-8000-000000000005' as AgentTeamMemberId
    const colonPath = join(parent, localId)
    const sanitizedPath = join(parent, localId.replaceAll(':', '-'))
    const colonDirectoryExists = process.platform !== 'win32'
    if (colonDirectoryExists) await mkdir(join(colonPath, 'notes'), { recursive: true })
    await mkdir(join(sanitizedPath, 'notes'), { recursive: true })
    await runtime.cleanupRemovedMember({ memberId: localId, sessionId: SessionId('session:probe-local-cleanup'), privateMemoryPath: colonPath } as never)
    await expect(access(sanitizedPath)).rejects.toThrow()
    if (colonDirectoryExists) await expect(access(colonPath)).rejects.toThrow()

    // The refusal is scoped to the filesystem: both Sessions are archived.
    expect(archived).toEqual([SessionId('session:probe-foreign-cleanup'), SessionId('session:probe-local-cleanup')])
  })

  it('merges a hand-created colon twin directory into the sanitized root on activation', async () => {
    // The twin is NOT the ledger legacy directory: it is a directory the
    // Member's own tool call created under the identity-ref spelling after
    // the sanitized root already existed (the live Vera incident: 6 days of
    // colon-form habit, the fix-migration renamed the old root, then a fresh
    // colon write created a new twin beside it). No ledger path names it, so
    // only activation-time twin detection can find it.
    const { ctx } = await realHarness()
    const memberId = 'member:1a2b3c4d-0000-4000-8000-000000000002' as AgentTeamMemberId
    const parent = join(process.env.DSH_HOME!, 'agent-team', 'members')
    const sanitized = join(parent, memberId.replaceAll(':', '-'))
    const twin = join(parent, memberId)
    const twinDirectoryExists = process.platform !== 'win32'
    // The live root pre-exists (the injected paths and skill provider point
    // at it) with its own memory.md and one note the twin does not know.
    await mkdir(join(sanitized, 'notes'), { recursive: true })
    await writeFile(join(sanitized, 'memory.md'), '# Member memory\n\n## Stable facts\n- live root fact\n')
    await writeFile(join(sanitized, 'notes', 'live-only.md'), 'live root note')
    if (twinDirectoryExists) {
      await mkdir(join(twin, 'notes'), { recursive: true })
      await writeFile(join(twin, 'notes', 'twin-only.md'), 'twin note')
      await writeFile(join(twin, 'memory.md'), '# Member memory\n\n## Stable facts\n- twin fact\n')
      // A nested twin-only skill survives the merge at its own relative path.
      await mkdir(join(twin, 'skills', 'probe'), { recursive: true })
      await writeFile(join(twin, 'skills', 'probe', 'SKILL.md'), 'twin skill')
    }

    const { MemberRuntime } = await import('../src/member-runtime.ts')
    const runtime = new MemberRuntime({ ctx: ctx as never, liveMemberContext: () => { throw new Error('unused') }, runningAgents: new Set() })
    // No legacyPath argument: the ledger never recorded the twin.
    await runtime.initializePrivateMemory(sanitized)

    if (twinDirectoryExists) {
      // Content preservation: every twin-only file moved into the live root.
      await expect(readFile(join(sanitized, 'notes', 'twin-only.md'), 'utf8')).resolves.toBe('twin note')
      await expect(readFile(join(sanitized, 'skills', 'probe', 'SKILL.md'), 'utf8')).resolves.toBe('twin skill')
      await expect(readFile(join(sanitized, 'notes', 'live-only.md'), 'utf8')).resolves.toBe('live root note')
      // Conflict resolution is explicit: the live root's memory.md wins; the
      // twin's losing copy stays traceable beside it, never silently dropped.
      await expect(readFile(join(sanitized, 'memory.md'), 'utf8')).resolves.toContain('live root fact')
      await expect(readFile(join(sanitized, 'memory.colon-twin.md'), 'utf8')).resolves.toContain('twin fact')
      // The twin directory itself is gone: the drift cannot silently recur.
      await expect(access(twin)).rejects.toThrow()
    }

    // Idempotent: a second activation without any twin present is a no-op
    // and keeps every merged file.
    await runtime.initializePrivateMemory(sanitized)
    if (twinDirectoryExists) {
      await expect(readFile(join(sanitized, 'notes', 'twin-only.md'), 'utf8')).resolves.toBe('twin note')
      await expect(readFile(join(sanitized, 'memory.md'), 'utf8')).resolves.toContain('live root fact')
      await expect(access(join(sanitized, 'notes'))).resolves.toBeUndefined()
    }
  })
})

describe('Agent Team presence-scope invalidation (issue #21)', () => {
  /** Resolve only after a macrotask so a premature wake-up cannot hide behind microtasks. */
  async function staysPending(promise: Promise<unknown>, ms = 15): Promise<boolean> {
    let settled = false
    void promise.then(() => { settled = true }, () => { settled = true })
    await new Promise(resolve => setTimeout(resolve, ms))
    return !settled
  }

  it('wakes only presence waiters on Agent running/idle and leaves workspace and scope-less waiters parked', async () => {
    const { ctx, workspaceId } = await realHarness(new EmptyAdapter())
    const builder = await ctx.agentTeam.addMember({ requestId: requestId('presence-builder'), workspaceId, handle: 'builder', description: 'Builds changes', presetId: 'team-member', channelRefs: [] })
    const agent = ctx.agents.get(builder.status.member.sessionId)!
    // Presence versions are their own domain, so a presence waiter is parked
    // with a cursor sampled from the presence scope itself.
    const presenceBaseline = await changeBaseline(ctx.agentTeam, { kind: 'presence', workspaceId })
    const presenceWaiter = nextChange(ctx.agentTeam, { kind: 'presence', workspaceId })
    const workspaceWaiter = nextChange(ctx.agentTeam, { kind: 'workspace', workspaceId })
    const unscopedWaiter = nextChange(ctx.agentTeam)
    expect(await staysPending(presenceWaiter)).toBe(true)

    // A turn start (running) and its end (idle) change no durable projection:
    // only the presence waiter wakes, in both directions, and each wake
    // advances that one domain.
    ctx.emit('agent/status', { agent, status: 'running' })
    const runningWake = await presenceWaiter
    expect(runningWake.version).toBeGreaterThan(presenceBaseline.version)
    expect(await staysPending(workspaceWaiter)).toBe(true)
    expect(await staysPending(unscopedWaiter)).toBe(true)

    const idleWaiter = nextChange(ctx.agentTeam, { kind: 'presence', workspaceId })
    ctx.emit('agent/status', { agent, status: 'idle' })
    expect((await idleWaiter).version).toBeGreaterThan(runningWake.version)

    // A ledger commit still reaches the workspace and scope-less waiters, and
    // a fresh presence waiter stays parked through it — and it leaves the
    // projection cursors alone: channel creation must refresh the sidebar
    // catalog, never the presence rows.
    const committedWaiter = nextChange(ctx.agentTeam, { kind: 'presence', workspaceId })
    const committedWorkspaceWaiter = nextChange(ctx.agentTeam, { kind: 'workspace', workspaceId })
    await ctx.agentTeam.createChannel({ requestId: requestId('presence-channel'), workspaceId, name: 'presence-check', description: 'Presence work' })
    expect(await committedWorkspaceWaiter).toMatchObject({ version: expect.any(Number) })
    expect(await staysPending(committedWaiter)).toBe(true)
  })

  it('reports Agent runtime failures through the presence scope only', async () => {
    const { ctx, workspaceId } = await realHarness(new EmptyAdapter())
    const builder = await ctx.agentTeam.addMember({ requestId: requestId('presence-error-builder'), workspaceId, handle: 'builder', description: 'Builds changes', presetId: 'team-member', channelRefs: [] })
    const agent = ctx.agents.get(builder.status.member.sessionId)!
    const presenceBaseline = await changeBaseline(ctx.agentTeam, { kind: 'presence', workspaceId })
    const presenceWaiter = nextChange(ctx.agentTeam, { kind: 'presence', workspaceId })
    const unscopedWaiter = nextChange(ctx.agentTeam)
    expect(await staysPending(presenceWaiter)).toBe(true)

    ctx.emit('agent/error', { agent, turn: 1, step: 1, error: new Error('fetch failed') })
    const failureWake = await presenceWaiter
    expect(failureWake.version).toBeGreaterThan(presenceBaseline.version)
    expect(await staysPending(unscopedWaiter)).toBe(true)
  })
})

describe('Agent Team change version domains', () => {
  /** Resolve only after a macrotask so a premature wake-up cannot hide behind microtasks. */
  async function staysPending(promise: Promise<unknown>, ms = 15): Promise<boolean> {
    let settled = false
    void promise.then(() => { settled = true }, () => { settled = true })
    await new Promise(resolve => setTimeout(resolve, ms))
    return !settled
  }

  it('answers no parked Client when a Member read of its own Thread makes progress', async () => {
    const { ctx, workspaceId } = await realHarness(new EmptyAdapter())
    const channel = await ctx.agentTeam.createChannel({ requestId: requestId('domain-channel'), workspaceId, name: 'engineering', description: 'Version domains' })
    const added = await ctx.agentTeam.addMember({ requestId: requestId('domain-add'), workspaceId, handle: 'builder', description: 'Reads work', presetId: 'team-member', channelRefs: [channel.channel.channelRef] })
    const live = ctx.agents.get(added.status.member.sessionId)!
    const started = await ctx.agentTeam.sendMessage({ asTask: true, requestId: requestId('domain-task'), workspaceId, channelRef: channel.channel.channelRef, body: 'Unread work', recipients: [added.status.member.memberId] })
    if (started.kind !== 'committed') throw new Error(`expected committed start, received ${started.kind}`)
    // The direct delivery auto-commits the Member's working status; that
    // ledger op reaches the unscoped domain, so drain the Member's activity
    // before the baseline or the parked-Client checks race it.
    await live.whenIdle()

    const baseline = (await changeBaseline(ctx.agentTeam)).version
    const clients = Array.from({ length: 10 }, (_unused, index) => index % 2 === 0
      ? nextChange(ctx.agentTeam)
      : nextChange(ctx.agentTeam, { kind: 'thread' as const, threadRef: started.thread.threadRef }))
    expect(await Promise.all(clients.map(client => staysPending(client)))).toEqual(clients.map(() => true))

    // One private read that really commits: the Human's anchor is unread for
    // this Member, so a durable thread-read record is appended.
    const read = await ctx.agentTeam.readThreadForAgent(live, { requestId: requestId('domain-read'), workspaceId, taskRef: started.task!.taskRef })
    expect(read.receipt).toBeDefined()
    expect(read.remainingUnreadCount).toBe(0)

    // The record exists, and still no cursor moved: a private read is not a
    // projection change, so no parked Client is answered by it.
    expect((await changeBaseline(ctx.agentTeam)).version).toBe(baseline)
    expect(await Promise.all(clients.map(client => staysPending(client)))).toEqual(clients.map(() => true))

    // A real Thread change still reaches every parked Client, at the durable
    // position of the commit itself.
    const reply = await ctx.agentTeam.reply({ requestId: requestId('domain-reply'), workspaceId, taskRef: started.task!.taskRef, body: 'Update', baseRevision: started.thread.revision })
    if (reply.kind !== 'committed') throw new Error(`expected committed reply, received ${reply.kind}`)
    expect(await clients[1]!).toMatchObject({ version: reply.receipt.sequence })
    expect(await clients[0]!).toMatchObject({ version: reply.receipt.sequence })
  })

  it('wakes a presence waiter holding another domain cursor without moving any projection cursor', async () => {
    const { ctx, workspaceId } = await realHarness(new EmptyAdapter())
    const added = await ctx.agentTeam.addMember({ requestId: requestId('domain-presence-add'), workspaceId, handle: 'builder', description: 'Builds changes', presetId: 'team-member', channelRefs: [] })
    const agent = ctx.agents.get(added.status.member.sessionId)!
    const projection = (await changeBaseline(ctx.agentTeam)).version

    // A cursor taken from the projection domain must never park a presence
    // scope: a presence wake is an edge, not a position comparison.
    const presence = nextChange(ctx.agentTeam, { kind: 'presence', workspaceId })
    expect(await staysPending(presence)).toBe(true)

    ctx.emit('agent/status', { agent, status: 'running' })
    expect(await presence).toMatchObject({ version: expect.any(Number) })

    // The edge left every projection cursor exactly where it was.
    expect((await changeBaseline(ctx.agentTeam)).version).toBe(projection)
    expect(await staysPending(nextChange(ctx.agentTeam))).toBe(true)
  })
})

describe('Member supervision reset', () => {
  /** The shared supervision input: one Channel Member holding an active Claim. */
  async function setupClaimedMember(ctx: Context, workspaceId: WorkspaceId, prefix: string) {
    const channel = await ctx.agentTeam.createChannel({ requestId: requestId(`${prefix}-channel`), workspaceId, name: 'engineering', description: 'Engineering work' })
    const added = await ctx.agentTeam.addMember({ requestId: requestId(`${prefix}-add`), workspaceId, handle: 'builder', description: 'Builds the implementation', presetId: 'team-member', channelRefs: [channel.channel.channelRef] })
    const memberId = added.status.member.memberId
    const agent = ctx.agents.get(added.status.member.sessionId)!
    const started = await ctx.agentTeam.sendMessage({ asTask: true, requestId: requestId(`${prefix}-task`), workspaceId, channelRef: channel.channel.channelRef, body: 'Build the feature', recipients: [memberId] })
    if (started.kind !== 'committed') throw new Error(`expected committed start, received ${started.kind}`)
    await ctx.agentTeam.readThreadForAgent(agent, { requestId: requestId(`${prefix}-read`), workspaceId, taskRef: started.task!.taskRef })
    const claimed = await ctx.agentTeam.changeClaimForAgent(agent, { requestId: requestId(`${prefix}-claim`), workspaceId, taskRef: started.task!.taskRef, action: 'claim', direction: 'implements the feature', baseRevision: started.thread.revision })
    if (claimed.kind !== 'committed') throw new Error(`expected committed claim, received ${claimed.kind}`)
    // Supervision never observes a Member mid-turn it just woke for the Task:
    // every pass it runs from here is a real judgement, not a settling skip.
    await waitForIdle(ctx, agent)
    return { channel, added, memberId, agent, taskRef: started.task!.taskRef }
  }

  /** Every `team/member-archived` operation in the durable ledger, in commit order. */
  function archivedMemberOperations(ctx: Context): unknown[] {
    return [...ctx.storageDomain.get('agent_team')!.table('operations').entries() as Iterable<[string, AgentTeamOperation]>]
      .filter(([, operation]) => operation.kind === 'team/member-archived')
  }

  /** The Channel messages announcing a supervision reset, in commit order. */
  function resetNotices(ctx: Context, workspaceId: WorkspaceId): Array<{ readonly sender: string; readonly body: string }> {
    return ctx.agentTeam.view({ workspaceId }).items.map(item => item.message)
      .filter(message => message.body.includes('Supervision reset'))
      .map(message => ({ sender: message.sender, body: message.body }))
  }

  it('resets a three-error Member in place: same identity and handle, memory and Claims kept, no archive, no replacement', async () => {
    const { ctx, workspaceId } = await realHarness()
    const { added, memberId, taskRef } = await setupClaimedMember(ctx, workspaceId, 'supervise-reset')
    await writeFile(join(added.status.member.privateMemoryPath, 'notes', 'design.md'), 'memory survives a reset')

    // 'HTTP 500' is deliberately outside the recoverable families: the
    // recovery coordinator ignores these occurrences, and only supervision's
    // own streak counter reacts.
    for (let failure = 0; failure < 3; failure += 1) {
      ctx.emit('agent/error', { agent: ctx.agents.get(added.status.member.sessionId)!, turn: 1, step: 1, error: new Error('HTTP 500 backend exploded') })
    }

    // The give-up is the reset: the Host immediately performs the same
    // fresh-context renewal the Human menu performs — the Member keeps its
    // memberId, handle, and Claims, starts a fresh Session, and is privately
    // noticed to re-orient.
    const previousSessionId = added.status.member.sessionId
    await vi.waitFor(() => {
      const status = ctx.agentTeam.members().find(status => status.member.memberId === memberId)
      expect(status, JSON.stringify(ctx.agentTeam.members().map(entry => entry.member.handle))).toBeDefined()
      expect(status!.member.sessionId).not.toBe(previousSessionId)
      expect(status).toMatchObject({ availability: 'active' })
    })

    // Identity is untouched: same memberId, same handle, same enabled state,
    // and the private memory directory with its notes survived the reset.
    const status = ctx.agentTeam.members().find(status => status.member.memberId === memberId)!
    expect(status.member.handle).toBe('builder')
    expect(status.member.state).toBe('enabled')
    await expect(readFile(join(status.member.privateMemoryPath, 'notes', 'design.md'), 'utf8')).resolves.toBe('memory survives a reset')
    expect(ctx.agentTeam.view({ workspaceId }).tasks.find(task => task.taskRef === taskRef)).toMatchObject({ status: 'in_progress' })

    // One Channel notice announces the reset and the Human take-over ask; no
    // replacement exists to inherit anything.
    await vi.waitFor(() => { expect(resetNotices(ctx, workspaceId)).toHaveLength(1) })
    const [notice] = resetNotices(ctx, workspaceId)
    expect(notice!.sender).toBe(AGENT_TEAM_ASSISTANT_MEMBER_ID)
    expect(notice!.body).toContain('Supervision reset — builder')
    expect(notice!.body).toContain('builder failed 3 turns in a row without finishing any of them.')
    expect(notice!.body).toContain('Nothing was archived and no replacement was created')
    expect(notice!.body).toContain('@human')

    // The reset committed as an ordinary member-session renewal: no
    // `team/member-archived` operation exists anywhere in the ledger.
    expect(archivedMemberOperations(ctx)).toEqual([])
    expect(ctx.agentTeam.members().map(status => status.member.handle)).toEqual(['builder'])
    expect(() => ctx.agentTeam.validateLedger()).not.toThrow()
  })

  it('keeps the reset announcement when the retiring generation becomes idle during renewal', async () => {
    const { ctx, workspaceId } = await realHarness()
    const { added, memberId, agent } = await setupClaimedMember(ctx, workspaceId, 'supervise-reset-idle-race')
    const host = ctx.agentTeam as unknown as {
      renewMemberContextNow(memberId: AgentTeamMemberId, requestId: AgentTeamRequestId, resetBy: string): Promise<unknown>
      escalateSupervisedMember(memberId: AgentTeamMemberId, trigger: 'abnormal-stop', restartAttempts: number): Promise<void>
    }
    const renew = host.renewMemberContextNow.bind(host)
    vi.spyOn(host, 'renewMemberContextNow').mockImplementation(async (...args) => {
      ctx.emit('agent/status', { agent, status: 'idle' })
      return renew(...args)
    })

    await host.escalateSupervisedMember(memberId, 'abnormal-stop', 3)

    expect(ctx.agentTeam.members().find(status => status.member.memberId === memberId)!.member.sessionId)
      .not.toBe(added.status.member.sessionId)
    expect(resetNotices(ctx, workspaceId)).toHaveLength(1)
  })

  it('keeps the reset announcement when a status read observes the retiring generation as healthy', async () => {
    const { ctx, workspaceId } = await realHarness()
    const { added, memberId, agent } = await setupClaimedMember(ctx, workspaceId, 'supervise-reset-status-race')
    const host = ctx.agentTeam as unknown as {
      renewMemberContextNow(memberId: AgentTeamMemberId, requestId: AgentTeamRequestId, resetBy: string): Promise<unknown>
      escalateSupervisedMember(memberId: AgentTeamMemberId, trigger: 'abnormal-stop', restartAttempts: number): Promise<void>
    }
    const renew = host.renewMemberContextNow.bind(host)
    let observedState: string | undefined
    vi.spyOn(host, 'renewMemberContextNow').mockImplementation(async (...args) => {
      observedState = ctx.agentTeam.supervisionStatusForAgent(agent, { workspaceId, memberId }).state
      return renew(...args)
    })

    await host.escalateSupervisedMember(memberId, 'abnormal-stop', 3)

    expect(observedState).toBe('healthy')
    expect(ctx.agentTeam.members().find(status => status.member.memberId === memberId)!.member.sessionId)
      .not.toBe(added.status.member.sessionId)
    expect(resetNotices(ctx, workspaceId)).toHaveLength(1)
  })

  it('keeps a resetting escalation when a periodic pass observes a healthy retiring generation', async () => {
    const { ctx, workspaceId } = await realHarness()
    const { added, memberId, agent } = await setupClaimedMember(ctx, workspaceId, 'supervise-reset-pass-race')
    const host = ctx.agentTeam as unknown as {
      renewMemberContextNow(memberId: AgentTeamMemberId, requestId: AgentTeamRequestId, resetBy: string): Promise<unknown>
      escalateSupervisedMember(memberId: AgentTeamMemberId, trigger: 'abnormal-stop', restartAttempts: number): Promise<void>
    }
    const renew = host.renewMemberContextNow.bind(host)
    const renewalStarted = Promise.withResolvers<void>()
    const releaseRenewal = Promise.withResolvers<void>()
    vi.spyOn(host, 'renewMemberContextNow').mockImplementation(async (...args) => {
      renewalStarted.resolve()
      await releaseRenewal.promise
      return renew(...args)
    })
    const escalation = host.escalateSupervisedMember(memberId, 'abnormal-stop', 3)
    try {
      await renewalStarted.promise
      ctx.emit('agent/status', { agent, status: 'idle' })
      await ctx.agentTeam.runSupervisionPass()
    } finally {
      releaseRenewal.resolve()
    }
    await escalation

    expect(ctx.agentTeam.members().find(status => status.member.memberId === memberId)!.member.sessionId)
      .not.toBe(added.status.member.sessionId)
    expect(resetNotices(ctx, workspaceId)).toHaveLength(1)
  })

  it('resets a Member that fails three turns in a row instead of nudging it on', async () => {
    const { ctx, workspaceId } = await realHarness()
    const { added, memberId, agent, taskRef } = await setupClaimedMember(ctx, workspaceId, 'supervise-oversize')

    // The dev-judy shape, under the failure-streak policy: the route's own
    // preflight compression cannot bring the context under the model window,
    // so every turn ends with the same refusal. Supervision never reads the
    // diagnostic — only the plain failure count matters — and three
    // consecutive failed turns with no clean one in between spend the streak:
    // the Host resets the context instead of nudging the Member back into
    // the same wall.
    ctx.emit('agent/error', { agent, turn: 1, step: 1, error: new Error('context ~105899 tokens exceeds the model window 112500 (model=Qwen3.8-27B), with 0 compressible range(s) still visible') })
    ctx.emit('agent/error', { agent, turn: 2, step: 1, error: new Error('502: {"type":"server_error","code":"preflight_compress_failed","message":"context ~127173 tokens exceeds the model window 112500; raise the model context window or restart the session"}') })
    const previousSessionId = added.status.member.sessionId
    ctx.emit('agent/error', { agent, turn: 3, step: 1, error: new Error('context ~128001 tokens exceeds the model window 112500 (model=Qwen3.8-27B), with 0 compressible range(s) still visible') })

    await vi.waitFor(() => {
      const status = ctx.agentTeam.members().find(status => status.member.memberId === memberId)
      expect(status!.member.sessionId).not.toBe(previousSessionId)
      expect(status).toMatchObject({ availability: 'active' })
    })
    // A reset, not a handover: exactly the one reset notice was broadcast, the
    // roster is unchanged, and the claimed Task stays with the same Member in
    // its fresh generation.
    expect(resetNotices(ctx, workspaceId)).toHaveLength(1)
    expect(ctx.agentTeam.members().map(status => status.member.handle)).toEqual(['builder'])
    expect(ctx.agentTeam.view({ workspaceId }).tasks.find(task => task.taskRef === taskRef)).toMatchObject({ status: 'in_progress' })
    expect(() => ctx.agentTeam.validateLedger()).not.toThrow()
  })

  it('latches a Member its reset cannot heal: no archive, no replacement, no reset loop', async () => {
    const { ctx, workspaceId, presets } = await realHarness()
    const { added, memberId } = await setupClaimedMember(ctx, workspaceId, 'supervise-latch')
    const agent = ctx.agents.get(added.status.member.sessionId)!

    // The Member is stopped in a way no bring-up can repair: its live
    // composition orphaned (presence error) and every re-mount fails.
    presets.orphaned.add(agent.ctx)
    presets.failingMount = true
    for (let pass = 0; pass < 3; pass += 1) {
      await ctx.agentTeam.runSupervisionPass()
      const rebuilt = ctx.agents.get(added.status.member.sessionId)
      if (rebuilt !== undefined) await waitForIdle(ctx, rebuilt)
    }
    // The budget was spent on bring-ups, not on anything destructive: the
    // roster still holds exactly the one Member.
    expect(ctx.agentTeam.members().map(status => status.member.handle)).toEqual(['builder'])

    // The fourth pass is the give-up: the Host privately attempts the reset on
    // the wedged generation (on this broken mount it cannot produce a live
    // context) and announces it once. The fifth pass closes the chain into the
    // exhausted latch; every pass after that spends nothing — no nudge, no
    // retry, no second reset.
    await ctx.agentTeam.runSupervisionPass()
    await vi.waitFor(() => { expect(resetNotices(ctx, workspaceId)).toHaveLength(1) })
    const boundSessionIdAfterReset = ctx.agentTeam.members().find(status => status.member.memberId === memberId)!.member.sessionId
    await ctx.agentTeam.runSupervisionPass()
    for (let pass = 0; pass < 5; pass += 1) await ctx.agentTeam.runSupervisionPass()

    const statuses = ctx.agentTeam.members()
    const latched = statuses.find(status => status.member.memberId === memberId)!
    expect(latched.member).toMatchObject({ handle: 'builder', state: 'enabled' })
    expect(statuses.map(status => status.member.handle)).toEqual(['builder'])
    // No replacement generation was ever minted, and nothing was archived.
    expect(statuses.find(status => status.member.handle === 'builder-2')).toBeUndefined()
    expect(archivedMemberOperations(ctx)).toEqual([])
    // Exactly one reset fired: the durable binding sits where the give-up left
    // it and never moves again, so the Member carries no loop's worth of
    // Session generations.
    const sessions = await ctx.agentTeam.memberSessions({ memberId })
    expect(sessions[0]!.sessionId).toBe(boundSessionIdAfterReset)
    expect(resetNotices(ctx, workspaceId)).toHaveLength(1)
    expect(() => ctx.agentTeam.validateLedger()).not.toThrow()
  })

  it('a clean turn clears the exhausted latch and supervision watches the Member again', async () => {
    const { ctx, workspaceId } = await realHarness()
    const { added, memberId } = await setupClaimedMember(ctx, workspaceId, 'supervise-unlatch')

    // Streak → reset (the reset heals the roster state) → an immediate error
    // on the fresh generation keeps the Member reading abnormal while the
    // chain's next step is judged → the reset did not heal it → exhausted.
    const firstAgent = ctx.agents.get(added.status.member.sessionId)!
    for (let failure = 0; failure < 3; failure += 1) {
      ctx.emit('agent/error', { agent: firstAgent, turn: 1, step: 1, error: new Error('HTTP 500 backend exploded') })
    }
    const firstSessionId = added.status.member.sessionId
    await vi.waitFor(() => {
      const status = ctx.agentTeam.members().find(status => status.member.memberId === memberId)
      expect(status!.member.sessionId).not.toBe(firstSessionId)
    })
    const secondSessionId = ctx.agentTeam.members().find(status => status.member.memberId === memberId)!.member.sessionId
    const secondAgent = await waitFor(() => ctx.agents.get(secondSessionId))

    ctx.emit('agent/error', { agent: secondAgent, turn: 1, step: 1, error: new Error('HTTP 500 backend exploded') })
    await ctx.agentTeam.runSupervisionPass()
    // Latched: further errors open no new escalation and move no Session.
    for (let failure = 0; failure < 3; failure += 1) {
      ctx.emit('agent/error', { agent: secondAgent!, turn: 2, step: 1, error: new Error('HTTP 500 backend exploded') })
    }
    await ctx.agentTeam.runSupervisionPass()
    await ctx.agentTeam.runSupervisionPass()
    expect(ctx.agentTeam.members().find(status => status.member.memberId === memberId)!.member.sessionId).toBe(secondSessionId)

    // The Member turns cleanly: a clean turn ends the latch.
    ctx.emit('agent/status', { agent: secondAgent!, status: 'running' })
    ctx.emit('agent/status', { agent: secondAgent!, status: 'idle' })
    // ...and supervision watches again: a fresh three-error streak escalates
    // and resets the Member once more, same identity, new Session.
    for (let failure = 0; failure < 3; failure += 1) {
      ctx.emit('agent/error', { agent: secondAgent!, turn: 4, step: 1, error: new Error('HTTP 500 backend exploded') })
    }
    await waitFor(() => {
      const status = ctx.agentTeam.members().find(status => status.member.memberId === memberId)
      return status !== undefined && status.member.sessionId !== secondSessionId ? status : undefined
    })
    expect(ctx.agentTeam.members().map(status => status.member.handle)).toEqual(['builder'])
    expect(archivedMemberOperations(ctx)).toEqual([])
    expect(() => ctx.agentTeam.validateLedger()).not.toThrow()
  })

  it('a Human clear-context clears the exhausted latch and supervision watches the Member again', async () => {
    const { ctx, workspaceId } = await realHarness()
    const { added, memberId } = await setupClaimedMember(ctx, workspaceId, 'supervise-human-latch')

    // Streak → reset → an immediate error on the fresh generation keeps the
    // Member reading abnormal across the chain's next step → exhausted.
    const firstAgent = ctx.agents.get(added.status.member.sessionId)!
    for (let failure = 0; failure < 3; failure += 1) {
      ctx.emit('agent/error', { agent: firstAgent, turn: 1, step: 1, error: new Error('HTTP 500 backend exploded') })
    }
    const firstSessionId = added.status.member.sessionId
    await vi.waitFor(() => {
      const status = ctx.agentTeam.members().find(status => status.member.memberId === memberId)
      expect(status!.member.sessionId).not.toBe(firstSessionId)
    })
    const secondSessionId = ctx.agentTeam.members().find(status => status.member.memberId === memberId)!.member.sessionId
    const secondAgent = await waitFor(() => ctx.agents.get(secondSessionId))
    ctx.emit('agent/error', { agent: secondAgent, turn: 1, step: 1, error: new Error('HTTP 500 backend exploded') })
    await ctx.agentTeam.runSupervisionPass()
    await waitForIdle(ctx, secondAgent)

    // The Human acts: one manual clear-context renews the Member again (same
    // identity, fresh Session) and ends the exhausted latch.
    await ctx.agentTeam.clearMemberContext({ requestId: requestId('supervise-human-clear'), workspaceId, memberId })
    const clearedSessionId = ctx.agentTeam.members().find(status => status.member.memberId === memberId)!.member.sessionId
    expect(clearedSessionId).not.toBe(secondSessionId)
    const clearedAgent = ctx.agents.get(clearedSessionId)
    expect(clearedAgent).toBeDefined()

    // Supervision watches again: a fresh streak escalates and resets once more.
    for (let failure = 0; failure < 3; failure += 1) {
      ctx.emit('agent/error', { agent: clearedAgent!, turn: 1, step: 1, error: new Error('HTTP 500 backend exploded') })
    }
    await vi.waitFor(() => {
      const status = ctx.agentTeam.members().find(status => status.member.memberId === memberId)
      expect(status!.member.sessionId).not.toBe(clearedSessionId)
    })
    expect(ctx.agentTeam.members().map(status => status.member.handle)).toEqual(['builder'])
    expect(archivedMemberOperations(ctx)).toEqual([])
    expect(() => ctx.agentTeam.validateLedger()).not.toThrow()
  })
})
describe('Agent Team member context control (ticket 01)', () => {
  it('renews a fresh-start Member at the atomic-start and claim boundaries and never renews a continue Member', async () => {
    const adapter = new ScriptedAdapter()
    const { ctx, workspaceId, archived } = await realHarness(adapter)
    const channel = await ctx.agentTeam.createChannel({ requestId: requestId('ctx-channel'), workspaceId, name: 'engineering', description: 'Engineering work' })
    const fresh = await ctx.agentTeam.addMember({ requestId: requestId('ctx-add-fresh'), workspaceId, handle: 'scout', description: 'Starts fresh per task', presetId: 'team-member', channelRefs: [channel.channel.channelRef], contextStartPolicy: 'fresh' })
    const steady = await ctx.agentTeam.addMember({ requestId: requestId('ctx-add-steady'), workspaceId, handle: 'keeper', description: 'Continues across tasks', presetId: 'team-member', channelRefs: [channel.channel.channelRef] })
    const freshId = fresh.status.member.memberId
    const steadyId = steady.status.member.memberId
    const freshSession0 = fresh.status.member.sessionId
    const steadySession0 = steady.status.member.sessionId

    // The mention wake, the reset-notice wake, and the re-notification wake
    // each consume one scripted turn; the buffer absorbs the scheduling order.
    for (let turn = 0; turn < 8; turn += 1) adapter.enqueue(textResponse('Acknowledged.'))

    // Atomic start: the Human's taskful message mentioning both Members
    // renews the fresh-start Member's context and leaves the other alone.
    const started = await ctx.agentTeam.sendMessage({ requestId: requestId('ctx-start'), workspaceId, channelRef: channel.channel.channelRef, body: 'Investigate the flaky test', recipients: [freshId, steadyId], asTask: true })
    if (started.kind !== 'committed') throw new Error(`expected committed start, received ${started.kind}`)
    const taskRef = started.task!.taskRef
    const freshSession1 = await waitFor(() => {
      const current = ctx.agentTeam.members().find(status => status.member.memberId === freshId)
      return current !== undefined && current.member.sessionId !== freshSession0 ? current.member.sessionId : undefined
    })
    const freshNext = await waitFor(() => ctx.agents.get(freshSession1)!)
    await waitForArchived(archived, freshSession0)
    expect(ctx.agentTeam.members().find(status => status.member.memberId === steadyId)?.member.sessionId).toBe(steadySession0)
    expect(archived).not.toContain(steadySession0)

    // Claim boundary: the fresh Member's new generation claims through the
    // ledger, and the scheduled reset waits for its idle boundary.
    const freshRead = await ctx.agentTeam.readThreadForAgent(freshNext, { requestId: requestId('ctx-fresh-read'), workspaceId, taskRef })
    const freshClaim = await ctx.agentTeam.changeClaimForAgent(freshNext, { requestId: requestId('ctx-fresh-claim'), workspaceId, taskRef, action: 'claim', baseRevision: freshRead.thread.revision, direction: 'own the fix' })
    if (freshClaim.kind !== 'committed') throw new Error(`expected committed claim, received ${freshClaim.kind}`)
    const freshSession2 = await waitFor(() => {
      const current = ctx.agentTeam.members().find(status => status.member.memberId === freshId)
      return current !== undefined && current.member.sessionId !== freshSession1 ? current.member.sessionId : undefined
    })
    await waitFor(() => ctx.agents.get(freshSession2)!)
    await waitForArchived(archived, freshSession1)

    // The continue Member runs the same boundaries without any renewal.
    const steadyStarted = await ctx.agentTeam.sendMessage({ requestId: requestId('ctx-start-2'), workspaceId, channelRef: channel.channel.channelRef, body: 'Polish the docs', recipients: [steadyId], asTask: true })
    if (steadyStarted.kind !== 'committed') throw new Error(`expected committed start, received ${steadyStarted.kind}`)
    const steadyLive = ctx.agents.get(steadySession0)!
    await waitForIdle(ctx, steadyLive)
    const steadyRead = await ctx.agentTeam.readThreadForAgent(steadyLive, { requestId: requestId('ctx-steady-read'), workspaceId, taskRef: steadyStarted.task!.taskRef })
    const steadyClaim = await ctx.agentTeam.changeClaimForAgent(steadyLive, { requestId: requestId('ctx-steady-claim'), workspaceId, taskRef: steadyStarted.task!.taskRef, action: 'claim', baseRevision: steadyRead.thread.revision, direction: 'assist the fix' })
    if (steadyClaim.kind !== 'committed') throw new Error(`expected committed claim, received ${steadyClaim.kind}`)
    // A wrongly scheduled reset would commit well within this window.
    await new Promise(resolve => setTimeout(resolve, 500))
    expect(ctx.agentTeam.members().find(status => status.member.memberId === steadyId)?.member.sessionId).toBe(steadySession0)
    expect(archived).not.toContain(steadySession0)
    expect(() => ctx.agentTeam.validateLedger()).not.toThrow()
  })

  it('does not renew a fresh-start Member whose policy is edited to continue before the boundary reset commits', async () => {
    const adapter = new GatedAdapter()
    const { ctx, workspaceId, archived } = await realHarness(adapter)
    const channel = await ctx.agentTeam.createChannel({ requestId: requestId('edit-channel'), workspaceId, name: 'engineering', description: 'Engineering work' })
    const added = await ctx.agentTeam.addMember({ requestId: requestId('edit-add'), workspaceId, handle: 'scout', description: 'Starts fresh per task', presetId: 'team-member', channelRefs: [channel.channel.channelRef], contextStartPolicy: 'fresh' })
    const memberId = added.status.member.memberId
    const session0 = added.status.member.sessionId
    const agent = ctx.agents.get(session0)!
    // A recipients-less taskful message files the claim target without
    // waking anyone, so the gated call below is the Member's first turn.
    const started = await ctx.agentTeam.sendMessage({ requestId: requestId('edit-task'), workspaceId, channelRef: channel.channel.channelRef, body: 'Investigate the flaky test', asTask: true })
    if (started.kind !== 'committed') throw new Error(`expected committed start, received ${started.kind}`)

    // Hold the Member mid-turn and claim inside the running turn: the reset
    // parks at the turn boundary. Editing the policy to continue before that
    // boundary commits must leave the reset with nothing to renew — at the
    // boundary re-read or, should an edit overtake it, inside the queued body.
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'work the task' }], source: { kind: 'user' } }))
    await adapter.started.promise
    const read = await ctx.agentTeam.readThreadForAgent(agent, { requestId: requestId('edit-read'), workspaceId, taskRef: started.task!.taskRef })
    const claim = await ctx.agentTeam.changeClaimForAgent(agent, { requestId: requestId('edit-claim'), workspaceId, taskRef: started.task!.taskRef, action: 'claim', baseRevision: read.thread.revision, direction: 'own the fix' })
    if (claim.kind !== 'committed') throw new Error(`expected committed claim, received ${claim.kind}`)
    const edited = await ctx.agentTeam.updateMember({ requestId: requestId('edit-policy'), memberId, handle: 'scout', description: 'Starts fresh per task', contextStartPolicy: 'continue' })
    expect(edited.status.member.contextStartPolicy).toBe('continue')

    adapter.release.resolve()
    await waitForIdle(ctx, agent)
    // A wrongly surviving reset would commit well within this window.
    await new Promise(resolve => setTimeout(resolve, 500))
    expect(ctx.agentTeam.members().find(status => status.member.memberId === memberId)?.member.sessionId).toBe(session0)
    expect(archived).not.toContain(session0)
    expect(() => ctx.agentTeam.validateLedger()).not.toThrow()
  })

  it('renews a fresh Member only at new-task assignment: Claim done and Task acceptance never renew', async () => {
    const adapter = new ScriptedAdapter()
    const { ctx, workspaceId, archived } = await realHarness(adapter)
    const channel = await ctx.agentTeam.createChannel({ requestId: requestId('endkeep-channel'), workspaceId, name: 'engineering', description: 'Engineering work' })
    const fresh = await ctx.agentTeam.addMember({ requestId: requestId('endkeep-add'), workspaceId, handle: 'scout', description: 'Starts fresh per task', presetId: 'team-member', channelRefs: [channel.channel.channelRef], contextStartPolicy: 'fresh' })
    const memberId = fresh.status.member.memberId
    for (let turn = 0; turn < 8; turn += 1) adapter.enqueue(textResponse('Acknowledged.'))
    const sessionOf = (): SessionId => ctx.agentTeam.members().find(status => status.member.memberId === memberId)!.member.sessionId

    // Assignment boundary one: the Human's atomic start renews the fresh Member.
    const started = await ctx.agentTeam.sendMessage({ asTask: true, requestId: requestId('endkeep-start'), workspaceId, channelRef: channel.channel.channelRef, body: 'Investigate the flaky test', recipients: [memberId] })
    if (started.kind !== 'committed') throw new Error(`expected committed start, received ${started.kind}`)
    const session1 = await waitFor(() => sessionOf() !== fresh.status.member.sessionId ? sessionOf() : undefined)
    const live1 = await waitFor(() => ctx.agents.get(session1)!)
    await waitForIdle(ctx, live1)

    // Assignment boundary two: the Member's own Claim renews it again.
    const read = await ctx.agentTeam.readThreadForAgent(live1, { requestId: requestId('endkeep-read'), workspaceId, taskRef: started.task!.taskRef })
    const claimed = await ctx.agentTeam.changeClaimForAgent(live1, { requestId: requestId('endkeep-claim'), workspaceId, taskRef: started.task!.taskRef, action: 'claim', baseRevision: read.thread.revision, direction: 'own the fix' })
    if (claimed.kind !== 'committed') throw new Error(`expected committed claim, received ${claimed.kind}`)
    const session2 = await waitFor(() => sessionOf() !== session1 ? sessionOf() : undefined)
    const live2 = await waitFor(() => ctx.agents.get(session2)!)

    // Completion is NOT an assignment: marking the Claim done and the Human
    // accepting the Task must leave the working Session (with its fresh
    // completion summary in the live log) untouched.
    await waitForIdle(ctx, live2)
    const doneRead = await ctx.agentTeam.readThreadForAgent(live2, { requestId: requestId('endkeep-done-read'), workspaceId, taskRef: started.task!.taskRef })
    const done = await ctx.agentTeam.changeClaimForAgent(live2, { requestId: requestId('endkeep-done'), workspaceId, taskRef: started.task!.taskRef, action: 'done', claimRef: (claimed as { claim: { claimRef: AgentTeamClaimRef } }).claim.claimRef, baseRevision: doneRead.thread.revision })
    if (done.kind !== 'committed') throw new Error(`expected committed done, received ${done.kind}`)
    const humanRead = await ctx.agentTeam.readThread({ requestId: requestId('endkeep-human-read'), workspaceId, taskRef: started.task!.taskRef })
    const accepted = await ctx.agentTeam.changeTask({ requestId: requestId('endkeep-accept'), workspaceId, taskRef: started.task!.taskRef, action: 'accept', baseRevision: humanRead.thread.revision })
    if (accepted.kind !== 'committed') throw new Error(`expected committed accept, received ${accepted.kind}`)
    // A wrongly scheduled completion-time renewal would commit well inside this window.
    await new Promise(resolve => setTimeout(resolve, 500))
    expect(sessionOf()).toBe(session2)
    expect(archived).not.toContain(session2)
    expect(() => ctx.agentTeam.validateLedger()).not.toThrow()
  })

  it('advises a fresh-start Member to keep the context after acceptance instead of rolling over', async () => {
    const adapter = new ScriptedAdapter()
    const { ctx, workspaceId, pressureState } = await realHarness(adapter)
    const channel = await ctx.agentTeam.createChannel({ requestId: requestId('freshadvice-channel'), workspaceId, name: 'engineering', description: 'Engineering work' })
    const fresh = await ctx.agentTeam.addMember({ requestId: requestId('freshadvice-add'), workspaceId, handle: 'scout', description: 'Starts fresh per task', presetId: 'team-member', channelRefs: [channel.channel.channelRef], contextStartPolicy: 'fresh' })
    const memberId = fresh.status.member.memberId
    for (let turn = 0; turn < 10; turn += 1) adapter.enqueue(textResponse('Acknowledged.'))
    const started = await ctx.agentTeam.sendMessage({ asTask: true, requestId: requestId('freshadvice-start'), workspaceId, channelRef: channel.channel.channelRef, body: 'Ship the feature', recipients: [memberId] })
    if (started.kind !== 'committed') throw new Error(`expected committed start, received ${started.kind}`)
    const sessionOf = (): SessionId => ctx.agentTeam.members().find(status => status.member.memberId === memberId)!.member.sessionId
    const session1 = await waitFor(() => sessionOf() !== fresh.status.member.sessionId ? sessionOf() : undefined)
    const live1 = await waitFor(() => ctx.agents.get(session1)!)
    await waitForIdle(ctx, live1)
    const memberRead = await ctx.agentTeam.readThreadForAgent(live1, { requestId: requestId('freshadvice-read'), workspaceId, taskRef: started.task!.taskRef })
    const claimed = await ctx.agentTeam.changeClaimForAgent(live1, { requestId: requestId('freshadvice-claim'), workspaceId, taskRef: started.task!.taskRef, action: 'claim', baseRevision: memberRead.thread.revision, direction: 'own it' })
    if (claimed.kind !== 'committed') throw new Error(`expected committed claim, received ${claimed.kind}`)
    const session2 = await waitFor(() => sessionOf() !== session1 ? sessionOf() : undefined)
    const live2 = await waitFor(() => ctx.agents.get(session2)!)
    await waitForIdle(ctx, live2)
    const doneRead = await ctx.agentTeam.readThreadForAgent(live2, { requestId: requestId('freshadvice-doneread'), workspaceId, taskRef: started.task!.taskRef })
    const done = await ctx.agentTeam.changeClaimForAgent(live2, { requestId: requestId('freshadvice-done'), workspaceId, taskRef: started.task!.taskRef, action: 'done', claimRef: (claimed as { claim: { claimRef: AgentTeamClaimRef } }).claim.claimRef, baseRevision: doneRead.thread.revision })
    if (done.kind !== 'committed') throw new Error(`expected committed done, received ${done.kind}`)
    const humanRead = await ctx.agentTeam.readThread({ requestId: requestId('freshadvice-human'), workspaceId, taskRef: started.task!.taskRef })
    const accepted = await ctx.agentTeam.changeTask({ requestId: requestId('freshadvice-accept'), workspaceId, taskRef: started.task!.taskRef, action: 'accept', baseRevision: humanRead.thread.revision })
    if (accepted.kind !== 'committed') throw new Error(`expected committed accept, received ${accepted.kind}`)

    // Usage at the task-boundary tier would advise a rollover for a continue
    // Member; a fresh Member instead keeps the live Session so the Human can
    // still read its completion summary — the next assignment is its reset.
    pressureState.usageTokens = 190_000
    const advising = await ctx.agentTeam.readThreadForAgent(live2, { requestId: requestId('freshadvice-advice'), workspaceId, taskRef: started.task!.taskRef })
    expect(advising.contextAdvice?.action).toBe('keep')
    expect(advising.contextAdvice?.guidance).toContain('fresh-start Task policy')
    expect(advising.contextAdvice?.guidance).not.toContain('context_rollover')
    expect(() => ctx.agentTeam.validateLedger()).not.toThrow()
  })

  it('lists a reset Member\'s session lineage and reads archived transcripts on demand', async () => {
    const adapter = new ScriptedAdapter()
    const { ctx, workspaceId } = await realHarness(adapter)
    const channel = await ctx.agentTeam.createChannel({ requestId: requestId('lineage-channel'), workspaceId, name: 'engineering', description: 'Engineering work' })
    const added = await ctx.agentTeam.addMember({ requestId: requestId('lineage-add'), workspaceId, handle: 'builder', description: 'Builds the implementation', presetId: 'team-member', channelRefs: [channel.channel.channelRef] })
    const memberId = added.status.member.memberId
    const firstSession = added.status.member.sessionId
    const live = ctx.agents.get(firstSession)!
    adapter.enqueue(textResponse('Initial work finished.'))
    // Listener-only wait: the Member is idle right after activation, so a
    // state-aware helper would resolve before the send's wake turn runs.
    const idle = new Promise<void>(resolve => {
      const dispose = ctx.on('agent/status', ({ agent: subject, status }) => {
        if (subject !== live || status !== 'idle') return
        dispose()
        resolve()
      })
    })
    const started = await ctx.agentTeam.sendMessage({ asTask: true, requestId: requestId('lineage-task'), workspaceId, channelRef: channel.channel.channelRef, body: 'Build the initial feature', recipients: [memberId] })
    if (started.kind !== 'committed') throw new Error(`expected committed start, received ${started.kind}`)
    await idle
    await ctx.agentTeam.readThreadForAgent(live, { requestId: requestId('lineage-read'), workspaceId, taskRef: started.task!.taskRef })
    // Settle to available before the clear: the renewal guard refuses a
    // Member that is still running.
    const settleDeadline = Date.now() + 3000
    while (Date.now() < settleDeadline
      && ctx.agentTeam.members().find(entry => entry.member.memberId === memberId)!.presence !== 'available') {
      await new Promise(resolve => setTimeout(resolve, 25))
    }

    // Before any renewal the lineage is exactly the live generation.
    const before = await ctx.agentTeam.memberSessions({ memberId })
    expect(before).toHaveLength(1)
    expect(before[0]!.sessionId).toBe(firstSession)
    expect(before[0]!.isCurrent).toBe(true)

    adapter.enqueue(textResponse('Re-oriented.'))
    const cleared = await ctx.agentTeam.clearMemberContext({ requestId: requestId('lineage-clear'), workspaceId, memberId })
    const secondSession = cleared.status.member.sessionId
    const liveAfter = ctx.agents.get(secondSession)!
    await liveAfter.whenIdle()

    const after = await ctx.agentTeam.memberSessions({ memberId })
    expect(after).toHaveLength(2)
    expect(after[0]!.sessionId).toBe(secondSession)
    expect(after[0]!.isCurrent).toBe(true)
    expect(after[1]!.sessionId).toBe(firstSession)
    expect(after[1]!.isCurrent).toBe(false)
    expect(typeof after[1]!.createdAt).toBe('number')
    expect(typeof after[1]!.eventCount).toBe('number')
    // A Member with no succession edge labels nothing: every generation is its
    // own, so no entry claims an inherited predecessor's handle.
    expect(after.every(entry => entry.predecessorHandle === undefined)).toBe(true)

    // The archived generation serves its own transcript: the original Task
    // body is there, and the child generation's reset notice is not.
    const oldPage = await ctx.agentTeam.memberSessionTranscript({ memberId, sessionId: firstSession })
    expect(JSON.stringify(oldPage.entries)).toContain('Build the initial feature')
    expect(oldPage.entries.some(entry => entry.text.includes('Context reset notice'))).toBe(false)
    expect(oldPage.hasEarlier).toBe(false)
    // The current generation serves the notice, never the inherited prefix.
    // The reset notice rides the Host-injected lane (the plugin's own source
    // attribution), so it reads as a notice, not as Human input.
    const newPage = await ctx.agentTeam.memberSessionTranscript({ memberId, sessionId: secondSession })
    expect(newPage.entries.some(entry => entry.role === 'notice' && entry.text.includes('Context reset notice'))).toBe(true)
    expect(JSON.stringify(newPage.entries)).not.toContain('Build the initial feature')

    // A Session outside this Member's lineage is refused outright.
    await expect(ctx.agentTeam.memberSessionTranscript({ memberId, sessionId: SessionId('agent-team-not-a-lineage') })).rejects.toThrow(/not in the lineage/)
  })

  it('keeps archived history readable when the renewed Session never materialized', async () => {
    const adapter = new ScriptedAdapter()
    const { ctx, workspaceId, presets } = await realHarness(adapter)
    const channel = await ctx.agentTeam.createChannel({ requestId: requestId('lostgen-channel'), workspaceId, name: 'engineering', description: 'Engineering work' })
    const added = await ctx.agentTeam.addMember({ requestId: requestId('lostgen-add'), workspaceId, handle: 'builder', description: 'Builds the implementation', presetId: 'team-member', channelRefs: [channel.channel.channelRef] })
    const memberId = added.status.member.memberId
    const firstSession = added.status.member.sessionId
    const live = ctx.agents.get(firstSession)!
    adapter.enqueue(textResponse('Initial work finished.'))
    const idle = new Promise<void>(resolve => {
      const dispose = ctx.on('agent/status', ({ agent: subject, status }) => {
        if (subject !== live || status !== 'idle') return
        dispose()
        resolve()
      })
    })
    const started = await ctx.agentTeam.sendMessage({ asTask: true, requestId: requestId('lostgen-task'), workspaceId, channelRef: channel.channel.channelRef, body: 'Build the initial feature', recipients: [memberId] })
    if (started.kind !== 'committed') throw new Error(`expected committed start, received ${started.kind}`)
    await idle
    await live.whenIdle()
    // Settle to available before the clear: the renewal guard refuses a
    // Member that is still running.
    const settleDeadline = Date.now() + 3000
    while (Date.now() < settleDeadline
      && ctx.agentTeam.members().find(entry => entry.member.memberId === memberId)!.presence !== 'available') {
      await new Promise(resolve => setTimeout(resolve, 25))
    }

    // A Human reset commits the durable renewal, then the fresh Session's
    // activation fails: the ledger binding names a Session that never lands
    // on disk — the exact shape the session-history read used to answer with
    // a bare "could not be read" and no ancestors at all.
    presets.failingMount = true
    await expect(ctx.agentTeam.clearMemberContext({ requestId: requestId('lostgen-clear'), workspaceId, memberId })).rejects.toThrow(/failed to start a new context/)
    const bound = ctx.agentTeam.members().find(entry => entry.member.memberId === memberId)!
    expect(bound.availability).toBe('unavailable')
    expect(bound.member.sessionId).not.toBe(firstSession)

    // History stays auditable: the unreadable current entry degrades honestly,
    // and the walk continues at the predecessor the ledger recorded, so the
    // archived generation's own transcript still answers.
    const generations = await ctx.agentTeam.memberSessions({ memberId })
    expect(generations.map(generation => generation.sessionId)).toEqual([bound.member.sessionId, firstSession])
    expect(generations[0]!.isCurrent).toBe(true)
    expect(generations[0]!.createdAt).toBeUndefined()
    expect(typeof generations[1]!.createdAt).toBe('number')
    const oldPage = await ctx.agentTeam.memberSessionTranscript({ memberId, sessionId: firstSession })
    expect(JSON.stringify(oldPage.entries)).toContain('Build the initial feature')
    // An unreadable current Session is still outside every transcript read:
    // the page never fetches a log the Host could not open.
    await expect(ctx.agentTeam.memberSessionTranscript({ memberId, sessionId: bound.member.sessionId })).rejects.toThrow(/could not be read/)
  })

  it('clamps the context budget to a Member window override without ever raising the route window', async () => {
    const adapter = new ScriptedAdapter()
    const { ctx, workspaceId } = await realHarness(adapter)
    const channel = await ctx.agentTeam.createChannel({ requestId: requestId('clamp-channel'), workspaceId, name: 'engineering', description: 'Engineering work' })
    const lower = await ctx.agentTeam.addMember({ requestId: requestId('clamp-lower'), workspaceId, handle: 'smol', description: 'Small window', presetId: 'team-member', channelRefs: [channel.channel.channelRef], contextWindow: 100_000 })
    const raised = await ctx.agentTeam.addMember({ requestId: requestId('clamp-raise'), workspaceId, handle: 'greedy', description: 'Big window', presetId: 'team-member', channelRefs: [channel.channel.channelRef], contextWindow: 400_000 })

    // The 100k override caps the 320k route: the budgets price against 100k
    // (84k hard limit, 76k handoff — the 4% reserve floors to 8k here), not
    // the bare route's 304k/291.2k.
    const smol = ctx.agents.get(lower.status.member.sessionId)!
    const smolTimeline = await ctx.agentTeam.contextTimelineForAgent(smol, { memberId: lower.status.member.memberId })
    expect(smolTimeline.hardLimit).toBe(84_000)
    expect(smolTimeline.handoffAt).toBe(76_000)

    // An override above the route capacity never raises the budget: the
    // 400k-override Member still reads the 320k route (effective min).
    const greedy = ctx.agents.get(raised.status.member.sessionId)!
    const greedyTimeline = await ctx.agentTeam.contextTimelineForAgent(greedy, { memberId: raised.status.member.memberId })
    expect(greedyTimeline.hardLimit).toBe(304_000)
    expect(greedyTimeline.handoffAt).toBe(291_200)
  })

  function faultyTextResponse(text: string): StreamChunk[] {
    return [
      { type: 'block-start', index: 0, blockType: 'text' },
      { type: 'text-delta', index: 0, text },
      { type: 'block-end', index: 0, block: { type: 'text', text } },
      { type: 'usage', usage: { inputTokens: 10, outputTokens: text.length } },
      { type: 'finish', reason: { kind: 'stop' } },
    ]
  }

  it('re-arms and reminds an abnormal stop even after the in-loop nudge budget stood down', async () => {
    const adapter = new ScriptedAdapter()
    const { ctx, workspaceId } = await realHarness(adapter)
    const channel = await ctx.agentTeam.createChannel({ requestId: requestId('stoplane-channel'), workspaceId, name: 'engineering', description: 'Engineering work' })
    const added = await ctx.agentTeam.addMember({ requestId: requestId('stoplane-add'), workspaceId, handle: 'drifter', description: 'Trails off mid-task', presetId: 'team-member', channelRefs: [channel.channel.channelRef] })
    const agent = ctx.agents.get(added.status.member.sessionId)!
    // Four consecutive faulty rounds exhaust the three-nudge in-loop budget;
    // the fifth scripted response — the terminal declaration plus its closing
    // text — can only be reached when the stop lane reminds the Member after
    // the stand-down. These are raw enqueues: a trail-off text stop must stay
    // a fault, never upgrade into a declaration round.
    for (let round = 0; round < 4; round += 1) adapter.enqueueRaw(faultyTextResponse(`Let me keep checking the build: round ${round}`))
    adapter.enqueue(textResponse('Everything is delivered.'))
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'work the task' }], source: { kind: 'user' } }))
    await waitFor(() => (adapter.requests.length >= 5 ? adapter.requests.length : undefined))
    await waitForIdle(ctx, agent)
    const guardNotices = agent.session.ownEvents().filter(event => event.type === 'user/message'
      && (event.data as { source?: { summary?: string } }).source?.summary === 'Response guard: continue the incomplete turn')
    expect(guardNotices.length).toBeGreaterThanOrEqual(4)
    expect(JSON.stringify(agent.session.ownEvents())).toContain('Everything is delivered')
  })

  it('renews an armed fresh Member before delivering a teammate\'s dispatch mention', async () => {
    const adapter = new JudgingAdapter()
    const { ctx, workspaceId, archived } = await realHarness(adapter)
    const channel = await ctx.agentTeam.createChannel({ requestId: requestId('armdisp-channel'), workspaceId, name: 'engineering', description: 'Engineering work' })
    const mgr = await ctx.agentTeam.addMember({ requestId: requestId('armdisp-mgr'), workspaceId, handle: 'manager', description: 'Dispatches work', presetId: 'team-member', channelRefs: [channel.channel.channelRef] })
    const worker = await ctx.agentTeam.addMember({ requestId: requestId('armdisp-worker'), workspaceId, handle: 'worker', description: 'Executes dispatched work', presetId: 'team-member', channelRefs: [channel.channel.channelRef], contextStartPolicy: 'fresh' })
    const workerId = worker.status.member.memberId
    const workerSession0 = worker.status.member.sessionId
    for (let turn = 0; turn < 6; turn += 1) adapter.enqueue(textResponse('Acknowledged.'))
    const sessionOf = (): SessionId => ctx.agentTeam.members().find(status => status.member.memberId === workerId)!.member.sessionId

    // The worker closes its current turn with a terminal team_set_status
    // declaration: the
    // fresh-start policy arms. Completion alone must NOT renew — the working
    // log still holds the result the teammates may ask about.
    const workerAgent = ctx.agents.get(workerSession0)!
    workerAgent.followup(createUserMessage({ content: [{ type: 'text', text: 'finish current work' }], source: { kind: 'user' } }))
    await waitForIdle(ctx, workerAgent)
    expect(sessionOf()).toBe(workerSession0)
    expect(archived).not.toContain(workerSession0)

    // The teammate dispatch: a Channel message mentioning @worker. The Inbox
    // wake is gated behind the renewal, so the mention reaches the fresh
    // generation — system context first, reset notice, then the task.
    const mgrAgent = ctx.agents.get(mgr.status.member.sessionId)!
    const dispatched = await ctx.agentTeam.sendMessageForAgent(mgrAgent, { requestId: requestId('armdisp-send'), workspaceId, channelRef: channel.channel.channelRef, body: 'Fix the flaky startup test @worker' })
    expect(dispatched.kind).toBe('committed')
    const workerSession1 = await waitFor(() => sessionOf() !== workerSession0 ? sessionOf() : undefined)
    await waitForArchived(archived, workerSession0)
    const freshAgent = await waitFor(() => ctx.agents.get(workerSession1)!)
    // The wake turns land asynchronously: the notice and the rederived Inbox
    // wake are queued during renewal and only commit as user messages once
    // their turns are processed, so the read waits for both to be durable.
    const texts = await waitFor(() => {
      const current = freshAgent.session.ownEvents()
        .filter(event => event.type === 'user/message')
        .map(event => (event as { data: { content: ReadonlyArray<{ type: string; text?: string }> } }).data.content
          .map(block => block.text ?? '').join(''))
      return current.some(text => text.includes('Context reset notice'))
        && current.some(text => text.includes('Team Inbox has unread work'))
        ? current
        : undefined
    })
    const resetAt = texts.findIndex(text => text.includes('Context reset notice'))
    const inboxAt = texts.findIndex(text => text.includes('Team Inbox has unread work'))
    expect(resetAt).toBeGreaterThanOrEqual(0)
    expect(inboxAt).toBeGreaterThanOrEqual(0)
    expect(resetAt).toBeLessThan(inboxAt)
    // Nobody in this Workspace owns the judgement call: with no designated
    // leader the relevance question is never asked and the policy simply renews.
    expect(adapter.judgements).toHaveLength(0)
    expect(() => ctx.agentTeam.validateLedger()).not.toThrow()
  })

  it('delivers an exempted dispatch into the live Session and still renews for the next task', async () => {
    const adapter = new ScriptedAdapter()
    const { ctx, workspaceId, archived } = await realHarness(adapter)
    const channel = await ctx.agentTeam.createChannel({ requestId: requestId('keepdisp-channel'), workspaceId, name: 'engineering', description: 'Engineering work' })
    const mgr = await ctx.agentTeam.addMember({ requestId: requestId('keepdisp-mgr'), workspaceId, handle: 'manager', description: 'Dispatches work', presetId: 'team-member', channelRefs: [channel.channel.channelRef] })
    const worker = await ctx.agentTeam.addMember({ requestId: requestId('keepdisp-worker'), workspaceId, handle: 'worker', description: 'Executes dispatched work', presetId: 'team-member', channelRefs: [channel.channel.channelRef], contextStartPolicy: 'fresh' })
    const workerId = worker.status.member.memberId
    const workerSession0 = worker.status.member.sessionId
    for (let turn = 0; turn < 8; turn += 1) adapter.enqueue(textResponse('Acknowledged.'))
    const sessionOf = (): SessionId => ctx.agentTeam.members().find(status => status.member.memberId === workerId)!.member.sessionId

    // The worker closes its turn on the marker: armed. The teammate's dispatch
    // then declares it needs the live Session, so the gate lets THAT delivery
    // through unread and un-renewed — the exempted context stays readable.
    const workerAgent = ctx.agents.get(workerSession0)!
    workerAgent.followup(createUserMessage({ content: [{ type: 'text', text: 'finish current work' }], source: { kind: 'user' } }))
    await waitForIdle(ctx, workerAgent)
    const mgrAgent = ctx.agents.get(mgr.status.member.sessionId)!
    const kept = await ctx.agentTeam.sendMessageForAgent(mgrAgent, { requestId: requestId('keepdisp-keep'), workspaceId, channelRef: channel.channel.channelRef, body: 'Follow up on the flaky test @worker', keepContext: true })
    expect(kept.kind).toBe('committed')
    const liveTexts = (): string => workerAgent.session.ownEvents()
      .filter(event => event.type === 'user/message')
      .map(event => (event as { data: { content: ReadonlyArray<{ type: string; text?: string }> } }).data.content.map(block => block.text ?? '').join(''))
      .join('\n')
    await waitFor(() => (liveTexts().includes('Team Inbox has unread work') ? true : undefined))
    expect(liveTexts()).toContain('Follow up on the flaky test')
    expect(sessionOf()).toBe(workerSession0)
    expect(archived).not.toContain(workerSession0)

    // The next dispatch carries no declaration: the arm it did not spend is
    // still there, so the renewal lands first and the new task starts clean.
    const next = await ctx.agentTeam.sendMessageForAgent(mgrAgent, { requestId: requestId('keepdisp-next'), workspaceId, channelRef: channel.channel.channelRef, body: 'A brand new unrelated task @worker' })
    expect(next.kind).toBe('committed')
    const workerSession1 = await waitFor(() => sessionOf() !== workerSession0 ? sessionOf() : undefined)
    await waitForArchived(archived, workerSession0)
    expect(() => ctx.agentTeam.validateLedger()).not.toThrow()
  })

  it('asks the model whether a dispatch continues the work, and only when a leader owns the call', async () => {
    const adapter = new JudgingAdapter()
    const { ctx, workspaceId, archived } = await realHarness(adapter)
    const channel = await ctx.agentTeam.createChannel({ requestId: requestId('relevance-channel'), workspaceId, name: 'engineering', description: 'Engineering work' })
    const mgr = await ctx.agentTeam.addMember({ requestId: requestId('relevance-mgr'), workspaceId, handle: 'manager', description: 'Dispatches work', presetId: 'team-member', channelRefs: [channel.channel.channelRef] })
    const designated = await ctx.agentTeam.updateMember({ requestId: requestId('relevance-designate'), memberId: mgr.status.member.memberId, handle: 'manager', description: 'Dispatches work', leader: true })
    if (!designated.status.member.leader) throw new Error('the roster never gained a designated leader')
    const worker = await ctx.agentTeam.addMember({ requestId: requestId('relevance-worker'), workspaceId, handle: 'worker', description: 'Executes dispatched work', presetId: 'team-member', channelRefs: [channel.channel.channelRef], contextStartPolicy: 'fresh' })
    const workerId = worker.status.member.memberId
    for (let turn = 0; turn < 16; turn += 1) adapter.enqueue(textResponse('Acknowledged.'))
    const sessionOf = (): SessionId => ctx.agentTeam.members().find(status => status.member.memberId === workerId)!.member.sessionId
    const session0 = worker.status.member.sessionId
    const HISTORY_BODY = '装配 kv_cache_unified.rs 的 KvCacheUnifiedConfig 三跳配置完成，收线跑 cargo test --features kv-cache protocol-redis 全量门 0 failed'

    // The Member reports its finished work in its own words, then closes the
    // turn on the marker: armed, and holding something the judge can read.
    const workerAgent = ctx.agents.get(session0)!
    let calls = 0
    const authored = await executeToolCall(ctx.tools, workerAgent, ToolCallId(`relevance-author-${++calls}`), 'team_message',
      { action: 'start', channelRef: channel.channel.channelRef, body: HISTORY_BODY })
    expect(authored.isError, authored.isError ? authored.error.message : 'ok').toBe(false)
    workerAgent.followup(createUserMessage({ content: [{ type: 'text', text: 'finish current work' }], source: { kind: 'user' } }))
    await waitForIdle(ctx, workerAgent)
    const mgrAgent = ctx.agents.get(mgr.status.member.sessionId)!

    // The Leader dispatches a continuation and the model says so: no renewal,
    // the assignment reaches the live Session the Member reported from.
    adapter.verdict(0.92)
    const continued = await ctx.agentTeam.sendMessageForAgent(mgrAgent, { requestId: requestId('relevance-continued'), workspaceId, channelRef: channel.channel.channelRef, body: '接着补 kv_cache_unified.rs 的第四跳 KvCacheUnifiedConfig @worker' })
    expect(continued.kind).toBe('committed')
    const liveTexts = (): string => workerAgent.session.ownEvents()
      .filter(event => event.type === 'user/message')
      .map(event => (event as { data: { content: ReadonlyArray<{ type: string; text?: string }> } }).data.content.map(block => block.text ?? '').join(''))
      .join('\n')
    await waitFor(() => (liveTexts().includes('接着补 kv_cache_unified.rs 的第四跳') ? true : undefined))
    expect(adapter.judgements).toHaveLength(1)
    // The call saw the Member's own recent work, not just the new assignment.
    expect(JSON.stringify(adapter.requests.at(-1)!.messages)).toContain('KvCacheUnifiedConfig')
    expect(liveTexts()).toContain('Team Inbox has unread work')
    expect(sessionOf()).toBe(session0)
    expect(archived).not.toContain(session0)

    // The next dispatch: the model says it is a new task, so the renewal lands
    // first and the assignment arrives in the fresh generation.
    adapter.verdict(0.05)
    const newCard = await ctx.agentTeam.sendMessageForAgent(mgrAgent, { requestId: requestId('relevance-new-card'), workspaceId, channelRef: channel.channel.channelRef, body: '新卡：把 README 的安装段落改成三步，另开分支 @worker' })
    expect(newCard.kind).toBe('committed')
    const session1 = await waitFor(() => sessionOf() !== session0 ? sessionOf() : undefined)
    await waitForArchived(archived, session0)
    expect(adapter.judgements).toHaveLength(2)
    expect(session1).not.toBe(session0)
    expect(() => ctx.agentTeam.validateLedger()).not.toThrow()
  })

  it('routes the platform tracking judgement through the configured decision model', async () => {
    const adapter = new JudgingAdapter()
    // The deployment names a decision-model route as its default: the
    // platform tracking judgement rides that route, not the Member's own
    // turn route.
    const { ctx, workspaceId } = await realHarness(adapter, 'jsonl', undefined, {
      decisionModelProfiles: '[{"id":"decision-model:tracking","name":"Tracking judge","models":[{"provider":"mock","model":"decision-model-x"}]}]',
      decisionModelDefaultProfileId: 'decision-model:tracking',
    })
    const channel = await ctx.agentTeam.createChannel({ requestId: requestId('route-channel'), workspaceId, name: 'engineering', description: 'Engineering work' })
    const mgr = await ctx.agentTeam.addMember({ requestId: requestId('route-mgr'), workspaceId, handle: 'manager', description: 'Dispatches work', presetId: 'team-member', channelRefs: [channel.channel.channelRef] })
    const designated = await ctx.agentTeam.updateMember({ requestId: requestId('route-designate'), memberId: mgr.status.member.memberId, handle: 'manager', description: 'Dispatches work', leader: true })
    if (!designated.status.member.leader) throw new Error('the roster never gained a designated leader')
    const worker = await ctx.agentTeam.addMember({ requestId: requestId('route-worker'), workspaceId, handle: 'worker', description: 'Executes dispatched work', presetId: 'team-member', channelRefs: [channel.channel.channelRef], contextStartPolicy: 'fresh' })
    for (let turn = 0; turn < 16; turn += 1) adapter.enqueue(textResponse('Acknowledged.'))
    const workerAgent = ctx.agents.get(worker.status.member.sessionId)!

    // The Member reports finished work, then the Leader dispatches a
    // continuation: the relevance judgement asks the configured decision model.
    const authored = await executeToolCall(ctx.tools, workerAgent, ToolCallId('route-author'), 'team_message',
      { action: 'start', channelRef: channel.channel.channelRef, body: 'Assembly of the unified config finished' })
    expect(authored.isError, authored.isError ? authored.error.message : 'ok').toBe(false)
    workerAgent.followup(createUserMessage({ content: [{ type: 'text', text: 'finish current work' }], source: { kind: 'user' } }))
    await waitForIdle(ctx, workerAgent)
    const mgrAgent = ctx.agents.get(mgr.status.member.sessionId)!
    adapter.verdict(0.92)
    const continued = await ctx.agentTeam.sendMessageForAgent(mgrAgent, { requestId: requestId('route-continued'), workspaceId, channelRef: channel.channel.channelRef, body: 'Continue with the next hop @worker' })
    expect(continued.kind).toBe('committed')
    await waitFor(() => (adapter.judgements.length === 1 ? true : undefined))
    // The Member's own turn route is mock/mock; the judgement riding the
    // configured decision route names that route's model instead.
    const judgement = adapter.requests.find(options => typeof options.system === 'string' && options.system.includes(RELEVANCE_JUDGE_SYSTEM_PREFIX))
    expect(judgement?.provider).toBe('mock')
    expect(judgement?.model).toBe('decision-model-x')
    expect(() => ctx.agentTeam.validateLedger()).not.toThrow()
  })

  it('judges an unarmed fresh Member\'s dispatched task instead of silently continuing', async () => {
    const adapter = new JudgingAdapter()
    const { ctx, workspaceId, archived } = await realHarness(adapter)
    const channel = await ctx.agentTeam.createChannel({ requestId: requestId('unarmed-channel'), workspaceId, name: 'engineering', description: 'Engineering work' })
    const mgr = await ctx.agentTeam.addMember({ requestId: requestId('unarmed-mgr'), workspaceId, handle: 'manager', description: 'Dispatches work', presetId: 'team-member', channelRefs: [channel.channel.channelRef] })
    const designated = await ctx.agentTeam.updateMember({ requestId: requestId('unarmed-designate'), memberId: mgr.status.member.memberId, handle: 'manager', description: 'Dispatches work', leader: true })
    if (!designated.status.member.leader) throw new Error('the roster never gained a designated leader')
    const worker = await ctx.agentTeam.addMember({ requestId: requestId('unarmed-worker'), workspaceId, handle: 'worker', description: 'Executes dispatched work', presetId: 'team-member', channelRefs: [channel.channel.channelRef], contextStartPolicy: 'fresh' })
    const workerId = worker.status.member.memberId
    for (let turn = 0; turn < 16; turn += 1) adapter.enqueue(textResponse('Acknowledged.'))
    const sessionOf = (): SessionId => ctx.agentTeam.members().find(status => status.member.memberId === workerId)!.member.sessionId
    const session0 = worker.status.member.sessionId

    // The worker holds authored history but has never finished a turn on the
    // marker, so the completion arm is NOT set — the shape of a Member that is
    // mid-task or stopped without closing. The dispatched assignment is still
    // new work: the leader's judgement must decide instead of the dispatch
    // silently landing in the live Session.
    const workerAgent = ctx.agents.get(session0)!
    const authored = await executeToolCall(ctx.tools, workerAgent, ToolCallId('unarmed-author'), 'team_message',
      { action: 'start', channelRef: channel.channel.channelRef, body: '旧任务：装配 kv_cache_unified.rs 的三跳配置' })
    expect(authored.isError, authored.isError ? authored.error.message : 'ok').toBe(false)

    // The model reads the assignment as brand-new work: the renewal lands
    // first and the dispatch reaches the fresh generation.
    adapter.verdict(0.05)
    const mgrAgent = ctx.agents.get(mgr.status.member.sessionId)!
    const dispatched = await ctx.agentTeam.sendMessageForAgent(mgrAgent, { requestId: requestId('unarmed-new'), workspaceId, channelRef: channel.channel.channelRef, body: '新任务：把 README 的安装段落重写成三步 @worker' })
    expect(dispatched.kind).toBe('committed')
    const session1 = await waitFor(() => sessionOf() !== session0 ? sessionOf() : undefined)
    await waitForArchived(archived, session0)
    expect(adapter.judgements).toHaveLength(1)
    expect(session1).not.toBe(session0)

    // The judgement was for THIS delivery only: the post-renewal delivery of
    // the same dispatch must not start a second call, let alone a renewal loop.
    const renewedAgent = await waitFor(() => ctx.agents.get(session1))
    await waitForIdle(ctx, renewedAgent)
    expect(adapter.judgements).toHaveLength(1)
    expect(() => ctx.agentTeam.validateLedger()).not.toThrow()
  })

  it('keeps an unarmed fresh Member\'s Session when the judgement fails, and renews a finished one', async () => {
    const adapter = new JudgingAdapter()
    const { ctx, workspaceId, archived } = await realHarness(adapter)
    const channel = await ctx.agentTeam.createChannel({ requestId: requestId('unarmedfault-channel'), workspaceId, name: 'engineering', description: 'Engineering work' })
    const mgr = await ctx.agentTeam.addMember({ requestId: requestId('unarmedfault-mgr'), workspaceId, handle: 'manager', description: 'Dispatches work', presetId: 'team-member', channelRefs: [channel.channel.channelRef] })
    await ctx.agentTeam.updateMember({ requestId: requestId('unarmedfault-designate'), memberId: mgr.status.member.memberId, handle: 'manager', description: 'Dispatches work', leader: true })
    const worker = await ctx.agentTeam.addMember({ requestId: requestId('unarmedfault-worker'), workspaceId, handle: 'worker', description: 'Executes dispatched work', presetId: 'team-member', channelRefs: [channel.channel.channelRef], contextStartPolicy: 'fresh' })
    const workerId = worker.status.member.memberId
    for (let turn = 0; turn < 16; turn += 1) adapter.enqueue(textResponse('Acknowledged.'))
    const sessionOf = (): SessionId => ctx.agentTeam.members().find(status => status.member.memberId === workerId)!.member.sessionId
    const session0 = worker.status.member.sessionId

    // Unarmed with maybe-unfinished work: a judgement that returns no usable
    // score must NOT erase the Session on an infra whim — the delivery rides
    // into the live Session instead.
    const workerAgent = ctx.agents.get(session0)!
    const authored = await executeToolCall(ctx.tools, workerAgent, ToolCallId('unarmedfault-author'), 'team_message',
      { action: 'start', channelRef: channel.channel.channelRef, body: '旧任务：装配 kv_cache_unified.rs 的三跳配置' })
    expect(authored.isError, authored.isError ? authored.error.message : 'ok').toBe(false)
    adapter.verdict('the judge replied with prose only')
    const mgrAgent = ctx.agents.get(mgr.status.member.sessionId)!
    const dispatched = await ctx.agentTeam.sendMessageForAgent(mgrAgent, { requestId: requestId('unarmedfault-new'), workspaceId, channelRef: channel.channel.channelRef, body: '新任务：把 README 的安装段落重写成三步 @worker' })
    expect(dispatched.kind).toBe('committed')
    const liveTexts = (): string => workerAgent.session.ownEvents()
      .filter(event => event.type === 'user/message')
      .map(event => (event as { data: { content: ReadonlyArray<{ type: string; text?: string }> } }).data.content.map(block => block.text ?? '').join(''))
      .join('\n')
    await waitFor(() => (liveTexts().includes('把 README 的安装段落重写成三步') ? true : undefined))
    expect(adapter.judgements).toHaveLength(1)
    expect(sessionOf()).toBe(session0)
    expect(archived).not.toContain(session0)

    // Finishing the turn on the marker arms the policy: the next dispatch with
    // a failing judgement renews again — the armed Session only holds finished
    // work, so the failure-side default flips back to renew.
    workerAgent.followup(createUserMessage({ content: [{ type: 'text', text: 'finish current work' }], source: { kind: 'user' } }))
    await waitForIdle(ctx, ctx.agents.get(session0)!)
    adapter.verdict('the judge replied with prose only')
    const next = await ctx.agentTeam.sendMessageForAgent(mgrAgent, { requestId: requestId('unarmedfault-next'), workspaceId, channelRef: channel.channel.channelRef, body: '另一张新卡：清理构建脚本的缓存目录 @worker' })
    expect(next.kind).toBe('committed')
    const session1 = await waitFor(() => sessionOf() !== session0 ? sessionOf() : undefined)
    await waitForArchived(archived, session0)
    expect(adapter.judgements).toHaveLength(2)
    expect(() => ctx.agentTeam.validateLedger()).not.toThrow()
  })

  it('survives a dispatch judgement that lands after its Member Session was disposed', async () => {
    const adapter = new TwoGateAdapter()
    const { ctx, workspaceId, teamFiber } = await realHarness(adapter)
    const channel = await ctx.agentTeam.createChannel({ requestId: requestId('lostwake-channel'), workspaceId, name: 'engineering', description: 'Engineering work' })
    const mgr = await ctx.agentTeam.addMember({ requestId: requestId('lostwake-mgr'), workspaceId, handle: 'manager', description: 'Dispatches work', presetId: 'team-member', channelRefs: [channel.channel.channelRef] })
    await ctx.agentTeam.updateMember({ requestId: requestId('lostwake-designate'), memberId: mgr.status.member.memberId, handle: 'manager', description: 'Dispatches work', leader: true })
    const worker = await ctx.agentTeam.addMember({ requestId: requestId('lostwake-worker'), workspaceId, handle: 'worker', description: 'Executes dispatched work', presetId: 'team-member', channelRefs: [channel.channel.channelRef], contextStartPolicy: 'fresh' })
    const session0 = worker.status.member.sessionId

    // The Member holds authored history so the judge reads real work; the
    // dispatched assignment then starts the relevance call, which the adapter
    // parks mid-flight.
    const workerAgent = ctx.agents.get(session0)!
    const authored = await executeToolCall(ctx.tools, workerAgent, ToolCallId('lostwake-author'), 'team_message',
      { action: 'start', channelRef: channel.channel.channelRef, body: '旧任务：装配 kv_cache_unified.rs 的三跳配置' })
    expect(authored.isError, authored.isError ? authored.error.message : 'ok').toBe(false)
    const mgrAgent = ctx.agents.get(mgr.status.member.sessionId)!
    const dispatched = await ctx.agentTeam.sendMessageForAgent(mgrAgent, { requestId: requestId('lostwake-dispatch'), workspaceId, channelRef: channel.channel.channelRef, body: '新任务：把 README 的安装段落重写成三步 @worker' })
    expect(dispatched.kind).toBe('committed')
    await adapter.gates[0]!.started.promise

    // The shape that killed the Host: the judgement outlives its Team. A
    // rollback (a failed co-plugin, a restart) disposes the fiber, detaching
    // every Member Session while the unawaited judgement body is still in
    // flight — its wake delivery then meets a Session that can no longer
    // append. Losing that delivery is recoverable (the durable unread state
    // re-derives it); an escaping rejection is a fatal process exit.
    //
    // Staged deterministically: the parked manager turn keeps its own handle
    // disposal waiting (a dispose joins every handle, and the loop settles
    // only when the parked turn ends), so `handles` stays populated after the
    // idle worker's Session has detached. Releasing the judgement then makes
    // its tail steer exactly that detached Session.
    const workerSessionDetached = Promise.withResolvers<void>()
    ctx.on('session/disposed', (session: { id: SessionId }) => {
      if (session.id === session0) workerSessionDetached.resolve()
    })
    const mgrTurnParked = adapter.gates[1]!
    mgrAgent.followup(createUserMessage({ content: [{ type: 'text', text: 'hold this turn open' }], source: { kind: 'user' } }))
    await mgrTurnParked.started.promise
    const disposing = teamFiber.dispose()
    await workerSessionDetached.promise

    // notifyMember is private, so the seam is observed through an untyped
    // prototype view: the staging only pins a real regression if the judgement
    // tail actually attempts the wake after the Session detached.
    const wakeAttempts: number[] = []
    const notifySeam = AgentTeam.prototype as unknown as {
      notifyMember: (this: AgentTeam, agent: NonNullable<ReturnType<Context['agents']['get']>>, sequenced?: boolean) => void
    }
    const originalNotify = notifySeam.notifyMember
    notifySeam.notifyMember = function (this: AgentTeam, ...args: Parameters<typeof originalNotify>) {
      wakeAttempts.push(Date.now())
      return originalNotify.apply(this, args)
    }
    const escapedRejections: unknown[] = []
    const onRejection = (error: unknown): void => { escapedRejections.push(error) }
    process.on('unhandledRejection', onRejection)
    try {
      adapter.gates[0]!.release.resolve()
      // Let the unawaited body settle and surface any escaped rejection.
      await new Promise(resolve => setTimeout(resolve, 50))
    } finally {
      notifySeam.notifyMember = originalNotify
      process.off('unhandledRejection', onRejection)
    }
    // The parked turn ends only now, so the dispose and this test finish
    // together; the wake attempt had to land while the handle map was frozen.
    mgrTurnParked.release.resolve()
    await disposing
    expect(wakeAttempts.length).toBeGreaterThan(0)
    expect(escapedRejections).toEqual([])
  })

  it('drops a Member handle whose Session was disposed outside the Team lifecycle, and supervises it back', async () => {
    const adapter = new ScriptedAdapter()
    const { ctx, workspaceId } = await realHarness(adapter)
    const channel = await ctx.agentTeam.createChannel({ requestId: requestId('extkill-channel'), workspaceId, name: 'engineering', description: 'Engineering work' })
    const mgr = await ctx.agentTeam.addMember({ requestId: requestId('extkill-mgr'), workspaceId, handle: 'manager', description: 'Supervises work', presetId: 'team-member', channelRefs: [channel.channel.channelRef] })
    await ctx.agentTeam.updateMember({ requestId: requestId('extkill-designate'), memberId: mgr.status.member.memberId, handle: 'manager', description: 'Supervises work', leader: true })
    const worker = await ctx.agentTeam.addMember({ requestId: requestId('extkill-worker'), workspaceId, handle: 'worker', description: 'Executes work', presetId: 'team-member', channelRefs: [channel.channel.channelRef] })
    const workerId = worker.status.member.memberId
    const session0 = worker.status.member.sessionId
    const mgrAgent = ctx.agents.get(mgr.status.member.sessionId)!

    // The incident shape: a grouping surface (or any teardown the Team
    // lifecycle did not drive) disposes the Session under its live handle.
    // The handle must go with it — every reader otherwise keeps reporting a
    // live Member while appends refuse.
    ctx.emit('session/disposed', { id: session0 } as never)
    const after = ctx.agentTeam.members().find(status => status.member.memberId === workerId)!
    // Narrow primitive asserts: vitest's pretty-format cannot print a live
    // Agent (cordis scope objects), so failures print fields, not graphs.
    if (after.availability !== 'unavailable') throw new Error(`expected unavailable after external dispose, received ${after.availability}; diagnostic ${JSON.stringify(after.diagnostic)}`)
    if (after.diagnostic?.class !== 'activation') throw new Error(`expected an activation diagnostic, received ${JSON.stringify(after.diagnostic)}`)
    // The Agent teardown rides unawaited behind the sync dispose dispatch;
    // its registry unregistration is what makes the Member gone for readers.
    await waitFor(() => ctx.agents.get(session0) === undefined ? true : undefined)
    if (ctx.agents.get(session0) !== undefined) throw new Error('the disposed Agent is still registered')

    // The DM relay reports the truth — no live session, recovery will pick
    // the recorded DM up — instead of steering a dead Session.
    adapter.enqueue(textResponse('Acknowledged.'))
    await expect(ctx.agentTeam.dmForAgent(mgrAgent, { requestId: requestId('extkill-dm'), workspaceId, recipientMemberId: workerId, body: 'ping' }))
      .rejects.toThrow(/has no live session/)

    // Supervision now reads the Member as abnormal, so the reset the old
    // state refused rebuilds it. With no live generation there is nothing to
    // renew: the rebuild resumes the persisted binding in place — identity,
    // history, and session id survive; the Agent is live again.
    for (let turn = 0; turn < 4; turn += 1) adapter.enqueue(textResponse('Back.'))
    const reset = await ctx.agentTeam.resetMemberForAgent(mgrAgent, { requestId: requestId('extkill-reset'), workspaceId, memberId: workerId })
    expect(reset.status.availability).toBe('active')
    const session1 = ctx.agentTeam.members().find(status => status.member.memberId === workerId)!.member.sessionId
    expect(session1).toBe(session0)
    expect(ctx.agents.get(session1)).toBeDefined()
    await waitForIdle(ctx, ctx.agents.get(session1)!)
    expect(() => ctx.agentTeam.validateLedger()).not.toThrow()
  })

  it('resets a stopped Member from a new context even when its Session was disposed outside the Team lifecycle', async () => {
    const adapter = new ScriptedAdapter()
    const { ctx, workspaceId } = await realHarness(adapter)
    const added = await ctx.agentTeam.addMember({ requestId: requestId('stopped-clear-add'), workspaceId,
      handle: 'builder', description: '', presetId: 'team-member', channelRefs: [] })
    const memberId = added.status.member.memberId
    const sessionId = added.status.member.sessionId
    await ctx.agentTeam.changeMemberStopState({ requestId: requestId('stopped-clear-stop'), workspaceId, memberId, action: 'stop' })
    await vi.waitFor(() => expect(ctx.agentTeam.members().find(row => row.member.memberId === memberId)?.member.stopState?.phase).toBe('stopped'))

    // The reported failure shape: the Member stopped, then a grouping surface
    // (or any teardown the Team lifecycle did not drive) disposed its Session,
    // so the Human reset meets no live generation to carry or retire. A
    // stopped Member stays `active` while stopped, so the disposal is observed
    // through its Agent teardown instead of the availability flag.
    ctx.emit('session/disposed', { id: sessionId } as never)
    await vi.waitFor(() => expect(ctx.agents.get(sessionId)).toBeUndefined())

    adapter.enqueue(textResponse('Re-oriented from a stopped rebuild.'))
    const cleared = await ctx.agentTeam.clearMemberContext({ requestId: requestId('stopped-clear'), workspaceId, memberId })
    // The renewal commits under a fresh session id, the durable stop episode
    // is dropped, and the fresh generation is live again in its ready work
    // status — the reset never fails for want of a retired generation.
    expect(cleared.status.availability).toBe('active')
    expect(cleared.status.member.sessionId).not.toBe(sessionId)
    expect(cleared.status.member.stopState).toBeUndefined()
    expect(cleared.status.member.workStatus).toBe('waiting')
    expect(ctx.agents.get(cleared.status.member.sessionId)).toBeDefined()
    expect(() => ctx.agentTeam.validateLedger()).not.toThrow()
  })

  it('keeps delivering an unarmed fresh Member\'s dispatch live when no leader owns the judgement', async () => {
    const adapter = new JudgingAdapter()
    const { ctx, workspaceId, archived } = await realHarness(adapter)
    const channel = await ctx.agentTeam.createChannel({ requestId: requestId('noleader-channel'), workspaceId, name: 'engineering', description: 'Engineering work' })
    const mgr = await ctx.agentTeam.addMember({ requestId: requestId('noleader-mgr'), workspaceId, handle: 'manager', description: 'Dispatches work', presetId: 'team-member', channelRefs: [channel.channel.channelRef] })
    const worker = await ctx.agentTeam.addMember({ requestId: requestId('noleader-worker'), workspaceId, handle: 'worker', description: 'Executes dispatched work', presetId: 'team-member', channelRefs: [channel.channel.channelRef], contextStartPolicy: 'fresh' })
    const workerId = worker.status.member.memberId
    for (let turn = 0; turn < 16; turn += 1) adapter.enqueue(textResponse('Acknowledged.'))
    const sessionOf = (): SessionId => ctx.agentTeam.members().find(status => status.member.memberId === workerId)!.member.sessionId
    const session0 = worker.status.member.sessionId

    // Nobody owns the judgement call, and the arm is not set: the dispatch
    // degrades to today's live delivery — the unambiguous boundaries (claim,
    // Human atomic start, the armed next dispatch) stay the renewal seams.
    const workerAgent = ctx.agents.get(session0)!
    const authored = await executeToolCall(ctx.tools, workerAgent, ToolCallId('noleader-author'), 'team_message',
      { action: 'start', channelRef: channel.channel.channelRef, body: '旧任务：装配 kv_cache_unified.rs 的三跳配置' })
    expect(authored.isError, authored.isError ? authored.error.message : 'ok').toBe(false)
    const mgrAgent = ctx.agents.get(mgr.status.member.sessionId)!
    const dispatched = await ctx.agentTeam.sendMessageForAgent(mgrAgent, { requestId: requestId('noleader-new'), workspaceId, channelRef: channel.channel.channelRef, body: '新任务：把 README 的安装段落重写成三步 @worker' })
    expect(dispatched.kind).toBe('committed')
    const liveTexts = (): string => workerAgent.session.ownEvents()
      .filter(event => event.type === 'user/message')
      .map(event => (event as { data: { content: ReadonlyArray<{ type: string; text?: string }> } }).data.content.map(block => block.text ?? '').join(''))
      .join('\n')
    await waitFor(() => (liveTexts().includes('把 README 的安装段落重写成三步') ? true : undefined))
    expect(adapter.judgements).toHaveLength(0)
    expect(sessionOf()).toBe(session0)
    expect(archived).not.toContain(session0)
    expect(() => ctx.agentTeam.validateLedger()).not.toThrow()
  })

  it('skips the atomic-start renewal only for the Message that declared the exemption', async () => {
    const adapter = new ScriptedAdapter()
    const { ctx, workspaceId, archived } = await realHarness(adapter)
    const channel = await ctx.agentTeam.createChannel({ requestId: requestId('keepstart-channel'), workspaceId, name: 'engineering', description: 'Engineering work' })
    const worker = await ctx.agentTeam.addMember({ requestId: requestId('keepstart-worker'), workspaceId, handle: 'worker', description: 'Executes dispatched work', presetId: 'team-member', channelRefs: [channel.channel.channelRef], contextStartPolicy: 'fresh' })
    const workerId = worker.status.member.memberId
    const workerSession0 = worker.status.member.sessionId
    for (let turn = 0; turn < 8; turn += 1) adapter.enqueue(textResponse('Acknowledged.'))
    const sessionOf = (): SessionId => ctx.agentTeam.members().find(status => status.member.memberId === workerId)!.member.sessionId

    const workerAgent = ctx.agents.get(workerSession0)!
    workerAgent.followup(createUserMessage({ content: [{ type: 'text', text: 'finish current work' }], source: { kind: 'user' } }))
    await waitForIdle(ctx, workerAgent)

    // A Human atomic start normally schedules the renewal at its own commit
    // boundary; the sender's declaration holds it back for this task.
    const keptStart = await ctx.agentTeam.sendMessage({ asTask: true, keepContext: true, requestId: requestId('keepstart-keep'), workspaceId, channelRef: channel.channel.channelRef, body: 'Continue exactly where you left off @worker', recipients: [workerId] })
    expect(keptStart.kind).toBe('committed')
    const liveTexts = (): string => workerAgent.session.ownEvents()
      .filter(event => event.type === 'user/message')
      .map(event => (event as { data: { content: ReadonlyArray<{ type: string; text?: string }> } }).data.content.map(block => block.text ?? '').join(''))
      .join('\n')
    await waitFor(() => (liveTexts().includes('Team Inbox has unread work') ? true : undefined))
    expect(liveTexts()).toContain('Continue exactly where you left off')
    expect(sessionOf()).toBe(workerSession0)
    expect(archived).not.toContain(workerSession0)

    // The following atomic start has no exemption and renews as before.
    const nextStart = await ctx.agentTeam.sendMessage({ asTask: true, requestId: requestId('keepstart-next'), workspaceId, channelRef: channel.channel.channelRef, body: 'A brand new task @worker', recipients: [workerId] })
    expect(nextStart.kind).toBe('committed')
    const workerSession1 = await waitFor(() => sessionOf() !== workerSession0 ? sessionOf() : undefined)
    await waitForArchived(archived, workerSession0)
    expect(() => ctx.agentTeam.validateLedger()).not.toThrow()
  })

  it('prompts the designated leader when a finished Member settles idle without reporting', async () => {
    const adapter = new ScriptedAdapter()
    const { ctx, workspaceId } = await realHarness(adapter)
    const channel = await ctx.agentTeam.createChannel({ requestId: requestId('liaison-leader-channel'), workspaceId, name: 'engineering', description: 'Engineering work' })
    const chief = await ctx.agentTeam.addMember({ requestId: requestId('liaison-leader-chief'), workspaceId, handle: 'chief', description: 'Leads the team', presetId: 'team-member', channelRefs: [channel.channel.channelRef] })
    const worker = await ctx.agentTeam.addMember({ requestId: requestId('liaison-leader-worker'), workspaceId, handle: 'scout', description: 'Does the work', presetId: 'team-member', channelRefs: [channel.channel.channelRef] })
    const workerId = worker.status.member.memberId
    // Designation rides the Member editor: the roster now has an enabled leader.
    const designated = await ctx.agentTeam.updateMember({ requestId: requestId('liaison-leader-designate'), memberId: chief.status.member.memberId, handle: 'chief', description: 'Leads the team', leader: true })
    expect(designated.status.member.leader).toBe(true)
    for (let turn = 0; turn < 6; turn += 1) adapter.enqueue(textResponse('Acknowledged.'))

    // The Human dispatches a Task and the worker finishes it on the marker —
    // but never addresses the leader (no mention, no DM). The completion opens
    // one liaison episode.
    const started = await ctx.agentTeam.sendMessage({ asTask: true, requestId: requestId('liaison-leader-start'), workspaceId, channelRef: channel.channel.channelRef, body: 'Investigate the flaky test', recipients: [workerId] })
    if (started.kind !== 'committed') throw new Error(`expected committed start, received ${started.kind}`)
    const liveWorker = ctx.agents.get(worker.status.member.sessionId)!
    await waitForIdle(ctx, liveWorker)

    // Past the grace window, one liaison pass prompts the leader instead of
    // waiting for the whole Team to idle.
    await ctx.agentTeam.runCompletionLiaisonPass(Date.now() + LIAISON_REPORT_GRACE_MS + 1_000)
    const bodies = () => ctx.agentTeam.view({ workspaceId }).items.map(item => item.message.body)
    await waitFor(() => bodies().some(body => body.includes('Team report check:')) ? true : undefined)
    expect(bodies().filter(body => body.includes('Team report check:'))).toHaveLength(1)
    expect(bodies().find(body => body.includes('Team report check:'))).toContain('scout finished its latest work')
    const liveChief = await waitFor(() => ctx.agents.get(chief.status.member.sessionId)!)
    await waitForIdle(ctx, liveChief)
    expect(() => ctx.agentTeam.validateLedger()).not.toThrow()
  })

  it('does not prompt the leader when the completing round itself reports to the leader', async () => {
    // Regression for the false-positive report check: the completing round
    // carries its own report — a DM to the leader, then the terminal
    // team_set_status(idle) — so the round-open boundary (not the turn-end
    // position, which sits AFTER the report op) must frame the scan window.
    // Rounds are routed per session here: a leader woken by the member's own
    // report must not consume the member's closing rounds from the shared
    // close-upgrade queue, which a plain ScriptedAdapter serves globally.
    // The harness routes every member's model requests through a wrapper
    // session ('agent-team:<uuid>' — unique per member, but never the member's
    // own session id), so scripted rounds are routed by that wrapper id and
    // upgraded self-contained: the terminal team_set_status declaration rides
    // the request and the plain text waits in that session's own hold. The
    // shared closeUpgrade state is bypassed entirely, so a leader woken by the
    // member's own report can never consume the member's closing rounds.
    class SessionRoutedAdapter extends ScriptedAdapter {
      private readonly bySession = new Map<string, StreamChunk[][]>()
      private readonly heldBySession = new Map<string, StreamChunk[]>()
      enqueueFor(sessionId: string, response: StreamChunk[]): void {
        const queue = this.bySession.get(sessionId)
        if (queue === undefined) this.bySession.set(sessionId, [response])
        else queue.push(response)
      }
      override async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
        const sessionId = (options as { sessionId?: string }).sessionId
        if (sessionId !== undefined) {
          const held = this.heldBySession.get(sessionId)
          if (held !== undefined) {
            this.heldBySession.delete(sessionId)
            this.requests.push(options)
            this.requestSessions.push(sessionId)
            yield* held
            return
          }
          const queue = this.bySession.get(sessionId)
          if (queue !== undefined && queue.length > 0) {
            const response = queue.shift()!
            this.requests.push(options)
            this.requestSessions.push(sessionId)
            if (isPlainStopClose(response)) {
              this.heldBySession.set(sessionId, response)
              yield* statusCloseChunks('idle')
              return
            }
            yield* response
            return
          }
        }
        yield* super.stream(options)
      }
    }
    const adapter = new SessionRoutedAdapter()
    const { ctx, workspaceId } = await realHarness(adapter)
    const channel = await ctx.agentTeam.createChannel({ requestId: requestId('liaison-inround-channel'), workspaceId, name: 'engineering', description: 'Engineering work' })
    const chief = await ctx.agentTeam.addMember({ requestId: requestId('liaison-inround-chief'), workspaceId, handle: 'chief', description: 'Leads the team', presetId: 'team-member', channelRefs: [channel.channel.channelRef] })
    const worker = await ctx.agentTeam.addMember({ requestId: requestId('liaison-inround-worker'), workspaceId, handle: 'scout', description: 'Does the work', presetId: 'team-member', channelRefs: [channel.channel.channelRef] })
    const workerId = worker.status.member.memberId
    const chiefId = chief.status.member.memberId
    const designated = await ctx.agentTeam.updateMember({ requestId: requestId('liaison-inround-designate'), memberId: chiefId, handle: 'chief', description: 'Leads the team', leader: true })
    expect(designated.status.member.leader).toBe(true)
    // The completing round: the report DM, then the plain close whose
    // upgrade lands the terminal team_set_status(idle) inside the SAME turn.
    // The leader woken by the DM gets its own closing round in its own queue.
    adapter.enqueueFor(worker.status.member.sessionId, toolCallResponse('inround-report', 'team_message', { action: 'dm', memberRef: chiefId, body: 'Report: flaky test traced to the timing fixture; ready for review.' }))
    adapter.enqueueFor(worker.status.member.sessionId, textResponse('Acknowledged.'))
    adapter.enqueueFor(chief.status.member.sessionId, textResponse('Noted.'))
    const started = await ctx.agentTeam.sendMessage({ asTask: true, requestId: requestId('liaison-inround-start'), workspaceId, channelRef: channel.channel.channelRef, body: 'Investigate the flaky test', recipients: [workerId] })
    if (started.kind !== 'committed') throw new Error(`expected committed start, received ${started.kind}`)
    const workerAgent = ctx.agents.get(worker.status.member.sessionId)!
    await waitFor(() => workerAgent.session.ownEvents().some(event => event.type === 'turn/end') ? true : undefined)
    const bodies = () => ctx.agentTeam.view({ workspaceId }).items.map(item => item.message.body)
    // The round-open boundary makes the scan window start BEFORE the member's
    // own report, so the pass must classify the completion as reported. Give
    // the pass several chances across the settling window: with the buggy
    // stop-position boundary the check appears at the first tick (verified by
    // mutation run), while the fixed boundary never posts one. The chain test
    // beside this one remains the positive control that real unreported
    // completions still surface.
    let sawCheck = false
    for (let tick = 0; tick < 20; tick += 1) {
      await ctx.agentTeam.runCompletionLiaisonPass(Date.now() + LIAISON_REPORT_GRACE_MS + 1_000)
      if (bodies().some(body => body.includes('Team report check:'))) {
        sawCheck = true
        break
      }
      await new Promise(resolve => setTimeout(resolve, 250))
    }
    expect(sawCheck).toBe(false)
    expect(() => ctx.agentTeam.validateLedger()).not.toThrow()
  })

  it('extends one report-check chain per checked Member and folds the earlier checks in the hint', async () => {
    const adapter = new ScriptedAdapter()
    const { ctx, workspaceId } = await realHarness(adapter)
    const channel = await ctx.agentTeam.createChannel({ requestId: requestId('liaison-chain-channel'), workspaceId, name: 'engineering', description: 'Engineering work' })
    const chief = await ctx.agentTeam.addMember({ requestId: requestId('liaison-chain-chief'), workspaceId, handle: 'chief', description: 'Leads the team', presetId: 'team-member', channelRefs: [channel.channel.channelRef] })
    const worker = await ctx.agentTeam.addMember({ requestId: requestId('liaison-chain-worker'), workspaceId, handle: 'scout', description: 'Does the work', presetId: 'team-member', channelRefs: [channel.channel.channelRef] })
    const workerId = worker.status.member.memberId
    const chiefId = chief.status.member.memberId
    await ctx.agentTeam.updateMember({ requestId: requestId('liaison-chain-designate'), memberId: chiefId, handle: 'chief', description: 'Leads the team', leader: true })
    for (let turn = 0; turn < 8; turn += 1) adapter.enqueue(textResponse('Acknowledged.'))

    // Episode one: the worker finishes without reporting; the liaison prompts
    // the leader with one top-level check that opens the Member's chain.
    const started = await ctx.agentTeam.sendMessage({ asTask: true, requestId: requestId('liaison-chain-start'), workspaceId, channelRef: channel.channel.channelRef, body: 'Investigate the flaky test', recipients: [workerId] })
    if (started.kind !== 'committed') throw new Error(`expected committed start, received ${started.kind}`)
    await waitForIdle(ctx, ctx.agents.get(worker.status.member.sessionId)!)
    const clockOne = Date.now() + LIAISON_REPORT_GRACE_MS + 1_000
    await ctx.agentTeam.runCompletionLiaisonPass(clockOne)
    const bodies = () => ctx.agentTeam.view({ workspaceId }).items.map(item => item.message.body)
    await waitFor(() => bodies().some(body => body.includes('Team report check:')) ? true : undefined)
    const chiefAgent = ctx.agents.get(chief.status.member.sessionId)!
    await waitForIdle(ctx, chiefAgent)

    // Episode two inside the cooldown: the worker finishes again without
    // reporting, and the next prompt extends the same chain instead of
    // minting a second Thread.
    const pinged = await ctx.agentTeam.sendMessage({ requestId: requestId('liaison-chain-ping'), workspaceId, channelRef: channel.channel.channelRef, body: 'Please finish your current round too', recipients: [workerId] })
    if (pinged.kind !== 'committed') throw new Error(`expected committed ping, received ${pinged.kind}`)
    await waitForIdle(ctx, ctx.agents.get(worker.status.member.sessionId)!)
    await ctx.agentTeam.runCompletionLiaisonPass(clockOne + LIAISON_COOLDOWN_MS + LIAISON_REPORT_GRACE_MS + 1_000)
    await waitFor(() => bodies().filter(body => body.includes('Team report check:')).length === 2 ? true : undefined)

    const checkItems = ctx.agentTeam.view({ workspaceId }).items.filter(item => item.message.body.includes('Team report check:'))
    expect(checkItems).toHaveLength(2)
    expect(new Set(checkItems.map(item => item.thread.threadRef)).size).toBe(1)
    expect(checkItems[0]!.message.topLevel).toBe(true)
    expect(checkItems[1]!.message.topLevel).toBe(false)

    // The leader's wake renders only the newest delivery: the earlier check
    // stays a durable unread fact but collapses into the supersede summary.
    const requestIndex = await waitFor(() => {
      const index = adapter.requests.findIndex((request, probeIndex) =>
        adapter.requestSessions[probeIndex] === chiefAgent.session.id
        && JSON.stringify(request.messages).includes('1 earlier Team report check'))
      return index >= 0 ? index : undefined
    })
    // The newest hint is the last Inbox notice in that request's history: the
    // earlier turn's hint is also in there and must not leak into the count.
    const history = adapter.requests[requestIndex]!.messages
    const hint = [...history].reverse()
      .map(message => JSON.stringify(message))
      .find(text => text.includes('Team Inbox has unread work'))!
    expect(hint).toContain('Team report check:')
    expect(hint).toContain('Superseded Team notices are omitted from this context')
    expect(hint).toContain('1 earlier Team report check')
    expect(hint.split('Direct Team mention')).toHaveLength(2)
    expect(() => ctx.agentTeam.validateLedger()).not.toThrow()
  })

  it('extends the continuation nudge chain instead of minting a Thread per episode', async () => {
    const adapter = new ScriptedAdapter()
    const { ctx, workspaceId } = await realHarness(adapter)
    const channel = await ctx.agentTeam.createChannel({ requestId: requestId('nudge-chain-channel'), workspaceId, name: 'engineering', description: 'Engineering work' })
    const chief = await ctx.agentTeam.addMember({ requestId: requestId('nudge-chain-chief'), workspaceId, handle: 'chief', description: 'Leads the team', presetId: 'team-member', channelRefs: [channel.channel.channelRef] })
    await ctx.agentTeam.updateMember({ requestId: requestId('nudge-chain-designate'), memberId: chief.status.member.memberId, handle: 'chief', description: 'Leads the team', leader: true })
    for (let turn = 0; turn < 6; turn += 1) adapter.enqueue(textResponse('Acknowledged.'))

    // One open Task and an all-idle Workspace: the watcher fires after the
    // quiet hold, then re-arms past the re-arm window and fires again.
    const started = await ctx.agentTeam.sendMessage({ asTask: true, requestId: requestId('nudge-chain-start'), workspaceId, channelRef: channel.channel.channelRef, body: 'Keep the board moving', recipients: [chief.status.member.memberId] })
    if (started.kind !== 'committed') throw new Error(`expected committed start, received ${started.kind}`)
    await waitForIdle(ctx, ctx.agents.get(chief.status.member.sessionId)!)

    const bodies = () => ctx.agentTeam.view({ workspaceId }).items.map(item => item.message.body)
    const t0 = Date.now()
    await ctx.agentTeam.runContinuationWatcherPass(t0)
    await ctx.agentTeam.runContinuationWatcherPass(t0 + CONTINUATION_QUIET_MS + 1_000)
    await waitFor(() => bodies().some(body => body.includes(CONTINUATION_NUDGE_MARKER)) ? true : undefined)
    const chiefAgent = ctx.agents.get(chief.status.member.sessionId)!
    await waitForIdle(ctx, chiefAgent)
    await ctx.agentTeam.runContinuationWatcherPass(t0 + CONTINUATION_QUIET_MS + CONTINUATION_REARM_MS + 1_000)
    await ctx.agentTeam.runContinuationWatcherPass(t0 + 2 * CONTINUATION_QUIET_MS + CONTINUATION_REARM_MS + 2_000)
    await waitFor(() => bodies().filter(body => body.includes(CONTINUATION_NUDGE_MARKER)).length === 2 ? true : undefined)

    const nudgeItems = ctx.agentTeam.view({ workspaceId }).items.filter(item => item.message.body.includes(CONTINUATION_NUDGE_MARKER))
    expect(nudgeItems).toHaveLength(2)
    expect(new Set(nudgeItems.map(item => item.thread.threadRef)).size).toBe(1)
    expect(nudgeItems[0]!.message.topLevel).toBe(true)
    expect(nudgeItems[1]!.message.topLevel).toBe(false)
    // The designated leader ends the loop: the next re-arm window stays silent.
    ctx.agentTeam.stopIdleRemindersForAgent(chiefAgent, { workspaceId })
    await ctx.agentTeam.runContinuationWatcherPass(t0 + 3 * CONTINUATION_QUIET_MS + 2 * CONTINUATION_REARM_MS + 3_000)
    expect(ctx.agentTeam.view({ workspaceId }).items.filter(item => item.message.body.includes(CONTINUATION_NUDGE_MARKER))).toHaveLength(2)
    expect(() => ctx.agentTeam.validateLedger()).not.toThrow()
  })

  it('pushes the open Tasks to the Member itself when no leader exists, relays its refusal to @human, and never re-pushes', async () => {
    const adapter = new ScriptedAdapter()
    const { ctx, workspaceId } = await realHarness(adapter)
    const channel = await ctx.agentTeam.createChannel({ requestId: requestId('liaison-push-channel'), workspaceId, name: 'engineering', description: 'Engineering work' })
    const worker = await ctx.agentTeam.addMember({ requestId: requestId('liaison-push-worker'), workspaceId, handle: 'scout', description: 'Does the work', presetId: 'team-member', channelRefs: [channel.channel.channelRef] })
    const workerId = worker.status.member.memberId
    // Round one finishes the dispatched work; round two (woken by the Task
    // push) opens the reply with the refusal contract; round three answers a
    // later ping. The buffer absorbs scheduling noise.
    adapter.enqueue(textResponse('Acknowledged.'))
    adapter.enqueue(textResponse('拒绝继续：这次我没有余力推进这些任务。'))
    adapter.enqueue(textResponse('Acknowledged.'))
    for (let turn = 0; turn < 5; turn += 1) adapter.enqueue(textResponse('Acknowledged.'))

    // A leaderless Workspace: the Human's Task stays an open todo, the worker
    // finishes its round on the marker and settles.
    const started = await ctx.agentTeam.sendMessage({ asTask: true, requestId: requestId('liaison-push-start'), workspaceId, channelRef: channel.channel.channelRef, body: 'Investigate the flaky test', recipients: [workerId] })
    if (started.kind !== 'committed') throw new Error(`expected committed start, received ${started.kind}`)
    const liveWorker = ctx.agents.get(worker.status.member.sessionId)!
    await waitForIdle(ctx, liveWorker)

    const clock = Date.now()
    // Pass one: with no leader to prompt, the open Task list is pushed to the
    // worker itself, and the mention wakes it for its own decision round.
    await ctx.agentTeam.runCompletionLiaisonPass(clock + LIAISON_REPORT_GRACE_MS + 1_000)
    const bodies = () => ctx.agentTeam.view({ workspaceId }).items.map(item => item.message.body)
    await waitFor(() => bodies().some(body => body.includes('Task push (no Team leader designated):')) ? true : undefined)
    expect(bodies().filter(body => body.includes('Task push (no Team leader designated):'))).toHaveLength(1)

    // The decision round opens with the contract phrase — the Host quotes it
    // to @human in the Channel and stops pushing Tasks to this Member.
    await waitForIdle(ctx, liveWorker)
    await new Promise(resolve => setTimeout(resolve, 300))
    const declined = bodies().filter(body => body.includes('Task push declined:'))
    expect(declined).toHaveLength(1)
    expect(declined[0]).toContain('拒绝继续')
    expect(declined[0]).toContain('@human')

    // A later completion past the cooldown still finds no push: the refusal
    // closed this Member's participation in the policy for the process.
    const ping = await ctx.agentTeam.sendMessage({ asTask: false, requestId: requestId('liaison-push-ping'), workspaceId, channelRef: channel.channel.channelRef, body: 'Anything else on your plate?', recipients: [workerId] })
    if (ping.kind !== 'committed') throw new Error(`expected committed ping, received ${ping.kind}`)
    await waitForIdle(ctx, liveWorker)
    await ctx.agentTeam.runCompletionLiaisonPass(clock + LIAISON_REPORT_GRACE_MS + 11 * 60_000 + 1_000)
    await new Promise(resolve => setTimeout(resolve, 300))
    expect(bodies().filter(body => body.includes('Task push (no Team leader designated):'))).toHaveLength(1)
    expect(bodies().filter(body => body.includes('Task push declined:'))).toHaveLength(1)
    expect(() => ctx.agentTeam.validateLedger()).not.toThrow()
  })

  it('samples a leader watch and reports the baseline, a stall, and a transition into the leader Inbox', async () => {
    const adapter = new ScriptedAdapter()
    const { ctx, workspaceId } = await realHarness(adapter)
    const channel = await ctx.agentTeam.createChannel({ requestId: requestId('watch-channel'), workspaceId, name: 'engineering', description: 'Engineering work' })
    const chief = await ctx.agentTeam.addMember({ requestId: requestId('watch-chief'), workspaceId, handle: 'chief', description: 'Leads the team', presetId: 'team-member', channelRefs: [channel.channel.channelRef] })
    const worker = await ctx.agentTeam.addMember({ requestId: requestId('watch-worker'), workspaceId, handle: 'builder', description: 'Builds the work', presetId: 'team-member', channelRefs: [channel.channel.channelRef] })
    await ctx.agentTeam.updateMember({ requestId: requestId('watch-leader'), memberId: chief.status.member.memberId, handle: 'chief', description: 'Leads the team', leader: true })
    const leader = ctx.agents.get(chief.status.member.sessionId)!
    const workerAgent = ctx.agents.get(worker.status.member.sessionId)!
    const workerId = worker.status.member.memberId
    // Every notice wakes the leader for one scripted round.
    for (let turn = 0; turn < 8; turn += 1) adapter.enqueue(textResponse('Acknowledged.'))
    let callNumber = 0
    const call = async (name: string, args: unknown) => {
      const result = await executeToolCall(ctx.tools, leader, ToolCallId(`watch-${++callNumber}`), name, args)
      expect(result.isError).toBe(false)
      if (result.isError) throw new Error(result.error.message)
      return result.value as Record<string, any>
    }

    const started = await call('team_watch', { action: 'start', memberRef: workerId, intervalMinutes: 1, stalledMinutes: 1 })
    expect(started).toMatchObject({ action: 'start', memberId: workerId, handle: 'builder', intervalMinutes: 1, stalledMinutes: 1 })
    expect(started.watchRef).toMatch(/^watch:/)

    // Only the designated leader may watch: a fellow Member is refused by the ledger.
    const refused = await executeToolCall(ctx.tools, workerAgent, ToolCallId('watch-refused'), 'team_watch',
      { action: 'start', memberRef: chief.status.member.memberId })
    expect(refused.isError).toBe(true)
    expect(refused.error?.message ?? '').toMatch(/Leader/)

    const listed = await call('team_watch', { action: 'list' })
    expect(listed.watches).toHaveLength(1)
    expect(listed.watches[0]).toMatchObject({ watchRef: started.watchRef, memberId: workerId, handle: 'builder', intervalMinutes: 1, stalledMinutes: 1 })
    const status = await call('team_watch', { action: 'status', memberRef: workerId })
    expect(status).toMatchObject({ action: 'status', watch: expect.objectContaining({ watchRef: started.watchRef, memberId: workerId, handle: 'builder', state: 'healthy', presence: 'available' }) })
    expect(status.watch.turns).toBe(0)

    // First sample of the process: the baseline notice, addressed to the leader.
    const bodies = () => ctx.agentTeam.view({ workspaceId }).items.map(item => item.message.body)
    const notices = () => bodies().filter(body => body.includes('Team watch:'))
    const clock = Date.now()
    await ctx.agentTeam.runMemberWatchPass(clock)
    await waitFor(() => notices().length > 0 ? true : undefined)
    expect(notices()).toHaveLength(1)
    expect(notices()[0]).toContain('@chief')
    expect(notices()[0]).toContain('builder is healthy (available)')
    expect(notices()[0]).toContain('this is the baseline for your watch')
    expect(notices()[0]).toContain('completed turn(s)')

    // The unchanged state crosses the one-minute stall threshold: exactly one stall notice.
    await ctx.agentTeam.runMemberWatchPass(clock + 2 * 60_000)
    await waitFor(() => notices().length > 1 ? true : undefined)
    expect(notices()).toHaveLength(2)
    expect(notices()[1]).toContain('past the 1-minute stall threshold')

    // A runtime failure moves the observed state: one transition notice carrying the diagnostic.
    ctx.agentTeam['setMemberFailure'](workerId, 'runtime', 'the worker exploded')
    await ctx.agentTeam.runMemberWatchPass(clock + 3 * 60_000)
    await waitFor(() => notices().length > 2 ? true : undefined)
    expect(notices()).toHaveLength(3)
    expect(notices()[2]).toContain('builder moved to stopped (error)')
    expect(notices()[2]).toContain('Diagnostic: the worker exploded')

    // Cancelling the watch stops the notices and empties the list.
    const stopped = await call('team_watch', { action: 'stop', watchRef: started.watchRef })
    expect(stopped).toMatchObject({ action: 'stop', watchRef: started.watchRef, memberId: workerId, handle: 'builder' })
    expect((await call('team_watch', { action: 'list' })).watches).toEqual([])
    await ctx.agentTeam.runMemberWatchPass(clock + 10 * 60_000)
    expect(notices()).toHaveLength(3)

    // A status read ages the state the pass last observed, not the watch: a
    // brand-new watch whose only sample was driven six minutes in the past
    // reports six minutes, where the watch's own start would report none.
    const replaced = await call('team_watch', { action: 'start', memberRef: workerId, intervalMinutes: 1, stalledMinutes: 1 })
    expect(replaced.watchRef).not.toBe(started.watchRef)
    await ctx.agentTeam.runMemberWatchPass(clock - 6 * 60_000)
    const aged = await call('team_watch', { action: 'status', memberRef: workerId })
    expect(aged.watch).toMatchObject({ watchRef: replaced.watchRef, state: 'stopped' })
    expect(aged.watch.stateMinutes).toBeGreaterThanOrEqual(6)
    expect(aged.watch.stateMinutes).toBeLessThan(8)
    expect(() => ctx.agentTeam.validateLedger()).not.toThrow()
  })
})

describe('Agent Team carried system prompt across context renewals', () => {
  interface CarryHarness {
    readonly ctx: Awaited<ReturnType<typeof realHarness>>['ctx']
    readonly workspaceId: Awaited<ReturnType<typeof realHarness>>['workspaceId']
    readonly memberId: AgentTeamMemberId
    readonly firstSessionId: SessionId
    readonly carried: string
    readonly adapter: ScriptedAdapter
    readonly setDrift: (value: string) => void
  }

  /** Boot a harness whose assembly carries a mutable drift section: the live registry's text changes between generations, so a rebuilt prompt would differ where a carried one must not. */
  async function carryHarness(handle: string, customPrompt?: string): Promise<CarryHarness> {
    const adapter = new ScriptedAdapter()
    const harness = await realHarness(adapter)
    const { ctx, workspaceId } = harness
    let drift = 'carry-mark-A'
    const disposeDrift = ctx.systemPrompt.section({ name: 'test:carry-drift', order: 5000, text: () => drift })
    cleanups.push(async () => { disposeDrift() })
    const channel = await ctx.agentTeam.createChannel({ requestId: requestId(`carry-channel-${handle}`), workspaceId, name: 'engineering', description: 'Engineering work' })
    const added = await ctx.agentTeam.addMember({ requestId: requestId(`carry-add-${handle}`), workspaceId, handle, description: 'Carries the prompt', presetId: 'team-member', channelRefs: [channel.channel.channelRef], ...(customPrompt === undefined ? {} : { prompt: { customPrompt } }) })
    const live = ctx.agents.get(added.status.member.sessionId)!
    adapter.enqueue(textResponse('Initial work finished.'))
    live.followup(createUserMessage({ content: [{ type: 'text', text: 'Start working.' }], source: { kind: 'user' } }))
    await waitForIdle(ctx, live)
    const carried = carriedSystemPromptFromEvents(live.session.ownEvents())
    expect(carried).toContain('carry-mark-A')
    return {
      ctx, workspaceId,
      memberId: added.status.member.memberId,
      firstSessionId: added.status.member.sessionId,
      carried: carried!,
      adapter,
      setDrift: value => { drift = value },
    }
  }

  it('reuses the retiring generation prompt verbatim on a reset instead of reassembling it', async () => {
    const harness = await carryHarness('carry-reset')
    const { ctx, workspaceId, memberId, firstSessionId, carried, adapter } = harness
    harness.setDrift('carry-mark-B')

    // The reset notice opens the fresh generation's first turn: one scripted reply.
    adapter.enqueue(textResponse('Re-oriented from the Team history.'))
    const cleared = await ctx.agentTeam.clearMemberContext({ requestId: requestId('carry-clear'), workspaceId, memberId })
    expect(cleared.status.member.sessionId).not.toBe(firstSessionId)
    const liveAfter = await waitFor(() => ctx.agents.get(cleared.status.member.sessionId)!)
    await waitForIdle(ctx, liveAfter)
    expect(ctx.agents.get(firstSessionId)).toBeUndefined()

    // The fresh generation's head prompt is the retired one byte for byte —
    // the drift value the live registry would now assemble never appears.
    expect(carriedSystemPromptFromEvents(liveAfter.session.ownEvents())).toBe(carried)

    // The freeze holds across the generation's own later turns.
    adapter.enqueue(textResponse('Still frozen.'))
    liveAfter.followup(createUserMessage({ content: [{ type: 'text', text: 'Continue.' }], source: { kind: 'user' } }))
    await waitForIdle(ctx, liveAfter)
    expect(carriedSystemPromptFromEvents(liveAfter.session.ownEvents())).toBe(carried)

    // A member created after the drift change assembles live: the carry is
    // per generation, never a global freeze.
    const second = await ctx.agentTeam.addMember({ requestId: requestId('carry-second'), workspaceId, handle: 'carrier-two', description: 'Second member', presetId: 'team-member', channelRefs: [] })
    const secondLive = ctx.agents.get(second.status.member.sessionId)!
    adapter.enqueue(textResponse('Second member work.'))
    secondLive.followup(createUserMessage({ content: [{ type: 'text', text: 'Start.' }], source: { kind: 'user' } }))
    await waitForIdle(ctx, secondLive)
    expect(carriedSystemPromptFromEvents(secondLive.session.ownEvents())).toContain('carry-mark-B')
    expect(() => ctx.agentTeam.validateLedger()).not.toThrow()
  })

  it('releases the carried prompt when the Human edits the member prompt profile', async () => {
    const harness = await carryHarness('carry-edit')
    const { ctx, workspaceId, memberId, carried, adapter } = harness
    harness.setDrift('carry-mark-B')
    adapter.enqueue(textResponse('Re-oriented from the Team history.'))
    const cleared = await ctx.agentTeam.clearMemberContext({ requestId: requestId('carry-edit-clear'), workspaceId, memberId })
    const liveAfter = await waitFor(() => ctx.agents.get(cleared.status.member.sessionId)!)
    await waitForIdle(ctx, liveAfter)
    expect(carriedSystemPromptFromEvents(liveAfter.session.ownEvents())).toBe(carried)

    // The prompt-profile edit releases the freeze: the next assembly rebuilds
    // from current inputs, so the edited paragraph and the live registry text
    // both reach the model.
    const edited = await ctx.agentTeam.updateMember({
      requestId: requestId('carry-edit-profile'), memberId, handle: 'carry-edit', description: 'Carries the prompt',
      prompt: { customPrompt: 'The edited paragraph mark.' },
    })
    expect(edited.status.availability).toBe('active')
    adapter.enqueue(textResponse('After the edit.'))
    liveAfter.followup(createUserMessage({ content: [{ type: 'text', text: 'Continue after the edit.' }], source: { kind: 'user' } }))
    // The 0.3.0 driver wakes asynchronously: the follow-up turn must reach
    // the adapter before its rebuilt system prompt is committed to the log.
    await vi.waitFor(() => expect(JSON.stringify(adapter.workRequests.at(-1)?.messages)).toContain('Continue after the edit.'))
    await waitForIdle(ctx, liveAfter)
    const rebuilt = carriedSystemPromptFromEvents(liveAfter.session.ownEvents())
    expect(rebuilt).toContain('The edited paragraph mark.')
    expect(rebuilt).toContain('carry-mark-B')
    expect(rebuilt).not.toBe(carried)
  })

  it('carries the retiring prompt through a model-initiated context rollover', async () => {
    const harness = await carryHarness('carry-rollover')
    const { ctx, memberId, firstSessionId, carried, adapter } = harness
    const handoff = 'Objective: land the carried prompt. Verified: the bytes match. Next: continue on the new generation.'
    adapter.enqueue(toolCallResponse('call-carry-nc', 'context_rollover', { handoff }))
    adapter.enqueue(textResponse('Continuing from the handoff.'))
    const liveBefore = ctx.agents.get(firstSessionId)!
    liveBefore.followup(createUserMessage({ content: [{ type: 'text', text: 'Please hand off now.' }], source: { kind: 'user' } }))
    const renewed = await waitFor(() => {
      const current = ctx.agentTeam.members().find(status => status.member.memberId === memberId)
      return current !== undefined && current.member.sessionId !== firstSessionId ? current : undefined
    })
    const liveAfter = await waitFor(() => ctx.agents.get(renewed.member.sessionId)!)
    await waitForIdle(ctx, liveAfter)
    expect(liveAfter.session.header.parentSession).toBe(firstSessionId)
    expect(carriedSystemPromptFromEvents(liveAfter.session.ownEvents())).toBe(carried)

    // Flip the live registry while the fresh generation is idle: its next
    // turn must still assemble the carried bytes, not the drifted text.
    harness.setDrift('carry-mark-B')
    adapter.enqueue(textResponse('Still frozen after the handoff.'))
    liveAfter.followup(createUserMessage({ content: [{ type: 'text', text: 'Continue on the new generation.' }], source: { kind: 'user' } }))
    await waitForIdle(ctx, liveAfter)
    expect(carriedSystemPromptFromEvents(liveAfter.session.ownEvents())).toBe(carried)
    expect(() => ctx.agentTeam.validateLedger()).not.toThrow()
  })

  it('rebuilds instead of freezing when the carried prompt predates the role paragraph', async () => {
    const harness = await carryHarness('carry-stale-paragraph')
    const { ctx, workspaceId, memberId, firstSessionId, carried, adapter } = harness

    // The paragraph edit lands while the retiring generation stays idle: its
    // committed head prompt still predates the paragraph, so the capture a
    // renewal takes is stale evidence of the Member's prompt shape.
    const edited = await ctx.agentTeam.updateMember({
      requestId: requestId('carry-stale-paragraph-edit'), memberId, handle: 'carry-stale-paragraph', description: 'Carries the prompt',
      prompt: { customPrompt: 'The late paragraph mark.' },
    })
    expect(edited.status.member.sessionId).toBe(firstSessionId)

    harness.setDrift('carry-mark-B')
    // The renewal must decline the stale freeze: the fresh generation rebuilds
    // from live inputs, so the paragraph and the live registry text both reach
    // the model instead of being masked by the pre-paragraph capture.
    adapter.enqueue(textResponse('Re-oriented with the new paragraph.'))
    const cleared = await ctx.agentTeam.clearMemberContext({ requestId: requestId('carry-stale-paragraph-clear'), workspaceId, memberId })
    expect(cleared.status.member.sessionId).not.toBe(firstSessionId)
    const liveAfter = await waitFor(() => ctx.agents.get(cleared.status.member.sessionId)!)
    await waitForIdle(ctx, liveAfter)
    const rebuilt = carriedSystemPromptFromEvents(liveAfter.session.ownEvents())
    expect(rebuilt).toContain('The late paragraph mark.')
    expect(rebuilt).toContain('carry-mark-B')
    expect(rebuilt).not.toBe(carried)
    expect(() => ctx.agentTeam.validateLedger()).not.toThrow()
  })

  it('keeps the freeze when the carried prompt already reflects the role paragraph', async () => {
    const harness = await carryHarness('carry-fresh-paragraph', 'The born-with paragraph mark.')
    const { ctx, workspaceId, memberId, firstSessionId, carried, adapter } = harness
    expect(carried).toContain('The born-with paragraph mark.')

    harness.setDrift('carry-mark-B')
    // The capture reflects the paragraph: the freeze holds byte for byte, and
    // the drifted live registry text never appears.
    adapter.enqueue(textResponse('Re-oriented from the Team history.'))
    const cleared = await ctx.agentTeam.clearMemberContext({ requestId: requestId('carry-fresh-paragraph-clear'), workspaceId, memberId })
    expect(cleared.status.member.sessionId).not.toBe(firstSessionId)
    const liveAfter = await waitFor(() => ctx.agents.get(cleared.status.member.sessionId)!)
    await waitForIdle(ctx, liveAfter)
    expect(carriedSystemPromptFromEvents(liveAfter.session.ownEvents())).toBe(carried)
    expect(() => ctx.agentTeam.validateLedger()).not.toThrow()
  })

  it('rebuilds instead of freezing when the paragraph is removed before the next committed rendering', async () => {
    const harness = await carryHarness('carry-removed-paragraph', 'The removed paragraph mark.')
    const { ctx, workspaceId, memberId, firstSessionId, carried, adapter } = harness

    // The removal lands while the retiring generation stays idle: its committed
    // head prompt still carries the removed paragraph.
    const edited = await ctx.agentTeam.updateMember({
      requestId: requestId('carry-removed-paragraph-edit'), memberId, handle: 'carry-removed-paragraph', description: 'Carries the prompt',
    })
    expect(edited.status.member.prompt).toBeUndefined()
    expect(edited.status.member.sessionId).toBe(firstSessionId)

    harness.setDrift('carry-mark-B')
    adapter.enqueue(textResponse('Re-oriented without the paragraph.'))
    const cleared = await ctx.agentTeam.clearMemberContext({ requestId: requestId('carry-removed-paragraph-clear'), workspaceId, memberId })
    expect(cleared.status.member.sessionId).not.toBe(firstSessionId)
    const liveAfter = await waitFor(() => ctx.agents.get(cleared.status.member.sessionId)!)
    await waitForIdle(ctx, liveAfter)
    const rebuilt = carriedSystemPromptFromEvents(liveAfter.session.ownEvents())
    expect(rebuilt).not.toContain('The removed paragraph mark.')
    expect(rebuilt).toContain('carry-mark-B')
    expect(rebuilt).not.toBe(carried)
    expect(() => ctx.agentTeam.validateLedger()).not.toThrow()
  })
})

describe('Agent Team leader goal assignment (team_assign_goal Host facade)', () => {
  it('fences the assignment: non-leader caller, unknown member, and external member all reject', async () => {
    const adapter = new ScriptedAdapter()
    for (let turn = 0; turn < 4; turn += 1) adapter.enqueue(textResponse('Acknowledged.'))
    const { ctx, workspaceId } = await realHarness(adapter)
    const channel = await ctx.agentTeam.createChannel({ requestId: requestId('goal-fence-channel'), workspaceId, name: 'engineering', description: 'Engineering work' })
    const chief = await ctx.agentTeam.addMember({ requestId: requestId('goal-fence-chief'), workspaceId, handle: 'chief', description: 'Leads the team', presetId: 'team-member', channelRefs: [channel.channel.channelRef] })
    await ctx.agentTeam.updateMember({ requestId: requestId('goal-fence-designate'), memberId: chief.status.member.memberId, handle: 'chief', description: 'Leads the team', leader: true })
    const worker = await ctx.agentTeam.addMember({ requestId: requestId('goal-fence-worker'), workspaceId, handle: 'scout', description: 'Does the work', presetId: 'team-member', channelRefs: [channel.channel.channelRef] })
    const external = await ctx.agentTeam.addExternalMember({ requestId: requestId('goal-fence-external'), workspaceId, handle: 'remote', description: 'External worker', channelRefs: [channel.channel.channelRef] })
    const chiefAgent = ctx.agents.get(chief.status.member.sessionId)!
    const workerAgent = ctx.agents.get(worker.status.member.sessionId)!
    await waitForIdle(ctx, chiefAgent)
    await waitForIdle(ctx, workerAgent)

    // The caller fence: only the designated leader may assign.
    expect(() => ctx.agentTeam.assignMemberGoalForAgent(workerAgent, { workspaceId, memberRef: worker.status.member.memberId, objective: 'Ship the release notes' }))
      .toThrow('only the designated Team leader can assign goals')
    // Target validation runs before the goal service is consulted.
    expect(() => ctx.agentTeam.assignMemberGoalForAgent(chiefAgent, { workspaceId, memberRef: 'member:ghost' as AgentTeamMemberId, objective: 'Ship the release notes' }))
      .toThrow("member 'member:ghost' does not exist")
    expect(() => ctx.agentTeam.assignMemberGoalForAgent(chiefAgent, { workspaceId, memberRef: external.status.member.memberId, objective: 'Ship the release notes' }))
      .toThrow(`member '${external.status.member.memberId}' is an external Member without a Session`)
    expect(() => ctx.agentTeam.validateLedger()).not.toThrow()
  })

  it('rejects without the goal service and creates the goal on the Member live Agent with it', async () => {
    const adapter = new ScriptedAdapter()
    for (let turn = 0; turn < 4; turn += 1) adapter.enqueue(textResponse('Acknowledged.'))
    const { ctx, workspaceId } = await realHarness(adapter)
    const channel = await ctx.agentTeam.createChannel({ requestId: requestId('goal-service-channel'), workspaceId, name: 'engineering', description: 'Engineering work' })
    const chief = await ctx.agentTeam.addMember({ requestId: requestId('goal-service-chief'), workspaceId, handle: 'chief', description: 'Leads the team', presetId: 'team-member', channelRefs: [channel.channel.channelRef] })
    await ctx.agentTeam.updateMember({ requestId: requestId('goal-service-designate'), memberId: chief.status.member.memberId, handle: 'chief', description: 'Leads the team', leader: true })
    const worker = await ctx.agentTeam.addMember({ requestId: requestId('goal-service-worker'), workspaceId, handle: 'scout', description: 'Does the work', presetId: 'team-member', channelRefs: [channel.channel.channelRef] })
    const chiefAgent = ctx.agents.get(chief.status.member.sessionId)!
    const workerAgent = ctx.agents.get(worker.status.member.sessionId)!
    await waitForIdle(ctx, chiefAgent)
    await waitForIdle(ctx, workerAgent)
    const workerId = worker.status.member.memberId

    // The test harness does not mount the goal service: the assignment
    // rejects instead of half-applying.
    expect(() => ctx.agentTeam.assignMemberGoalForAgent(chiefAgent, { workspaceId, memberRef: workerId, objective: 'Ship the release notes' }))
      .toThrow('the goal service is not available in this deployment')

    // A fake goal service records the create call: the goal lands on the
    // Member's own live Agent, so the host goal-round driver continues it.
    const calls: Array<{ agent: unknown; request: Record<string, unknown> }> = []
    const goalView = { id: 'goal-fake-1', revision: 1, objective: 'Ship the release notes', phase: 'active', maxGoalRounds: 256, activation: 'armed', roundsStarted: 0, createdAt: 0, updatedAt: 0 }
    let mode: 'ok' | 'conflict' = 'ok'
    ctx.provide('goals', {
      create: (agent: unknown, request: Record<string, unknown>) => {
        calls.push({ agent, request })
        if (mode === 'conflict') throw new Error('goal "goal-fake-1" already exists with phase "active"')
        return goalView
      },
    })
    const assigned = ctx.agentTeam.assignMemberGoalForAgent(chiefAgent, { workspaceId, memberRef: workerId, objective: 'Ship the release notes' })
    expect(calls).toHaveLength(1)
    expect(calls[0]!.agent).toBe(workerAgent)
    expect(calls[0]!.request).toEqual({ objective: 'Ship the release notes' })
    expect(assigned).toEqual({ memberId: workerId, goal: { id: 'goal-fake-1', revision: 1, objective: 'Ship the release notes', phase: 'active', maxGoalRounds: 256, activation: 'armed' } })

    // maxGoalRounds passes through only when the caller set it, and the
    // goal service's own rejection (an already-active goal) surfaces as-is.
    const bounded = ctx.agentTeam.assignMemberGoalForAgent(chiefAgent, { workspaceId, memberRef: workerId, objective: 'Draft the RFC', maxGoalRounds: 12 })
    expect(calls[1]!.request).toEqual({ objective: 'Draft the RFC', maxGoalRounds: 12 })
    expect(bounded.goal.id).toBe('goal-fake-1')
    mode = 'conflict'
    expect(() => ctx.agentTeam.assignMemberGoalForAgent(chiefAgent, { workspaceId, memberRef: workerId, objective: 'Draft the RFC' }))
      .toThrow('goal "goal-fake-1" already exists with phase "active"')
    expect(() => ctx.agentTeam.validateLedger()).not.toThrow()
  })
})
