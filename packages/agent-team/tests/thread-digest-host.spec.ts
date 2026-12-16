import { mkdtemp, mkdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
// Same whole-Host harness budget as the other booting specs (member-prompt.spec.ts).
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 })
import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import Include from '@deepseek-ai/cordis-plugin-include'
import Group from '@deepseek-ai/cordis-plugin-group'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import AgentPreset from '@deepseek-ai/dsh-agent-preset'
import AgentPresetRegistry from '@deepseek-ai/dsh-agent-preset-registry'
import LlmRuntime, { LlmAdapter } from '@deepseek-ai/dsh-llm'
import type { GenerateOptions, StreamChunk } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import SessionStore from '@deepseek-ai/dsh-session-store'
import * as JsonlSessionPersistence from '@deepseek-ai/dsh-session-persistence-jsonl'
import Storage from '@deepseek-ai/dsh-storage'
import { DomainFacility } from '@deepseek-ai/dsh-storage-domain'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import * as NativeToolExecutor from '@deepseek-ai/dsh-tool-registry-native'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import AgentTeam from '../src/index.ts'
import { DIGEST_SYSTEM_PREFIX } from '../src/thread-digest.ts'
import { QUESTION_ANALYSIS_SYSTEM_PREFIX } from '../src/question-memory.ts'
import type { AgentTeamMemberId, AgentTeamModelSelection, AgentTeamRequestId, AgentTeamThreadRef } from '../src/types.ts'
import { MemoryStorageBackend } from './helpers/memory-backend.ts'

const sharedCleanups: Array<() => Promise<void>> = []
let testCleanups: Array<() => Promise<void> | void> = []
const originalDshHome = process.env.DSH_HOME
const requestId = (value: string): AgentTeamRequestId => value as AgentTeamRequestId

afterEach(async () => {
  await Promise.all(testCleanups.splice(0).map(cleanup => cleanup()))
})

afterAll(async () => {
  await Promise.all(sharedCleanups.splice(0).map(cleanup => cleanup()))
  if (originalDshHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = originalDshHome
})

/** Quiet stand-in for member activations: streams nothing. */
class QuietAdapter extends LlmAdapter {
  override resolveModel(provider: string, model: string) { return Promise.resolve({ provider, id: model, name: model, context: { contextWindow: 320_000 } }) }
  async * stream(_options: GenerateOptions): AsyncIterable<StreamChunk> { yield* [] }
}

/**
 * Answers only the digest seam (identified by the digest system prefix) with a
 * fixed JSON reply; every other stream (member activations) stays quiet. The
 * recorded digest requests are what the routing assertions read. The question
 * seam rides the same adapter: the question-memory analysis is identified by
 * its own system prefix, and `questionReply` lets each test script the
 * comparison verdict the Host will parse.
 */
class DigestRoutingAdapter extends QuietAdapter {
  readonly digestRequests: GenerateOptions[] = []
  readonly questionRequests: GenerateOptions[] = []
  questionReply = JSON.stringify({ repeats: [], conflicts: [], digest: '测试问题摘要' })

  override async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    if ((options.system ?? '').startsWith(DIGEST_SYSTEM_PREFIX)) {
      this.digestRequests.push(options)
      const text = JSON.stringify({ summary: '团队讨论了发布方案。', keyPoints: ['方案A：直接发布', '方案B：灰度发布'], needsHumanDecision: false })
      yield* [
        { type: 'block-start', index: 0, blockType: 'text' },
        { type: 'text-delta', index: 0, text },
        { type: 'block-end', index: 0, block: { type: 'text', text } },
        { type: 'usage', usage: { inputTokens: 10, outputTokens: 20 } },
        { type: 'finish', reason: { kind: 'stop' } },
      ]
      return
    }
    if ((options.system ?? '').startsWith(QUESTION_ANALYSIS_SYSTEM_PREFIX)) {
      this.questionRequests.push(options)
      const text = this.questionReply
      yield* [
        { type: 'block-start', index: 0, blockType: 'text' },
        { type: 'text-delta', index: 0, text },
        { type: 'block-end', index: 0, block: { type: 'text', text } },
        { type: 'usage', usage: { inputTokens: 10, outputTokens: 20 } },
        { type: 'finish', reason: { kind: 'stop' } },
      ]
    }
  }
}

async function buildSharedHarness(): Promise<{
  readonly ctx: Context
  readonly adapter: DigestRoutingAdapter
}> {
  const root = await mkdtemp(join(tmpdir(), 'dsh-crew-digest-host-'))
  const project = join(root, 'project')
  const persistence = join(root, 'sessions')
  await Promise.all([mkdir(project), mkdir(persistence)])
  process.env.DSH_HOME = join(root, 'dsh-home')
  const adapter = new DigestRoutingAdapter()
  const ctx = new Context()
  ctx.baseUrl = pathToFileURL(resolve(import.meta.dirname, '../../../')).href + '/'
  await ctx.plugin(Loader)
  ctx.loader.builtins.include = Include
  ctx.loader.builtins.group = Group
  await ctx.plugin(LlmRuntime)
  ctx.llm.registerAdapter(['mock'], adapter)
  await ctx.plugin(SessionStore)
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
  ctx.provide('tokenMeter', { measure: () => ({ totalTokens: 0 }) })
  await ctx.plugin(JsonlSessionPersistence, { root: persistence })
  await ctx.plugin(AgentPresetRegistry, { default: 'team-member' })
  await ctx.plugin(AgentPreset, {
    id: 'team-member',
    plugins: [
      { id: 'member-context', name: '@grantyuan/dsh-crew/member-context' },
      { id: 'team-tools', name: pathToFileURL(join(import.meta.dirname, 'helpers', 'team-tools-fixture.mjs')).href },
    ],
  })
  await ctx.plugin(Storage)
  ctx.storage.backend.register('memory', new MemoryStorageBackend())
  const facility = new DomainFacility(ctx, { backend: 'memory', routes: {} })
  ctx.storage.mount('domain', facility)
  ctx.provide('storageDomain', facility)
  // Every workspace id in this file resolves to the same throwaway project, so
  // each test can hold its own Team roster in its own ledger-visible workspace.
  ctx.provide('workspaceRegistry', {
    get: (id: WorkspaceId) => ({ id, path: project, attachSession: async () => {} }),
    list: () => [],
    archiveSession: async () => {},
  })
  await ctx.plugin(AgentTeam)
  sharedCleanups.push(async () => { await ctx.fiber.dispose(); await facility.closeAll(); await rm(root, { recursive: true, force: true }) })
  return { ctx, adapter }
}

let shared: Awaited<ReturnType<typeof buildSharedHarness>>

beforeAll(async () => {
  shared = await buildSharedHarness()
})

async function addMember(ctx: Context, workspaceId: WorkspaceId, handle: string, model?: AgentTeamModelSelection): Promise<AgentTeamMemberId> {
  const added = await ctx.agentTeam.addMember({
    requestId: requestId(`add-${handle}`), workspaceId, handle, description: 'Digest routing member',
    presetId: 'team-member', channelRefs: [], ...(model === undefined ? {} : { model }),
  })
  expect(added.status.availability, JSON.stringify(added.status)).toBe('active')
  return added.status.member.memberId
}

async function designateLeader(ctx: Context, workspaceId: WorkspaceId, memberId: AgentTeamMemberId, handle: string, model?: AgentTeamModelSelection): Promise<void> {
  const updated = await ctx.agentTeam.updateMember({
    requestId: requestId(`leader-${handle}`), memberId, handle, description: 'Digest routing member',
    ...(model === undefined ? {} : { model }), leader: true,
  })
  expect(updated.status.member.leader, JSON.stringify(updated.status)).toBe(true)
}

/** One taskless thread with a single Human anchor message; returns its ref. */
async function makeThread(ctx: Context, workspaceId: WorkspaceId, name: string): Promise<AgentTeamThreadRef> {
  const channel = await ctx.agentTeam.createChannel({ requestId: requestId(`${name}-channel`), workspaceId, name, description: 'Digest routing', memberIds: [] })
  const sent = await ctx.agentTeam.sendMessage({ asTask: false, requestId: requestId(`${name}-send`), workspaceId, channelRef: channel.channel.channelRef, body: '发布方案需要讨论出结论' })
  expect(sent.kind, JSON.stringify(sent)).toBe('committed')
  if (sent.kind !== 'committed') throw new Error('unreachable')
  return sent.thread.threadRef
}

describe('Agent Team digest model routing', () => {
  // Isolation invariant: the shared ledger never forgets; each test owns a
  // unique workspace so leader designations never leak between tests.
  it('runs the digest on the designated leader pinned model', async () => {
    const { ctx, adapter } = shared
    const workspaceId = WorkspaceId('workspace:digest-route-leader')
    const leaderId = await addMember(ctx, workspaceId, 'digest-leader-pinned', { provider: 'mock', model: 'leader-model' })
    await designateLeader(ctx, workspaceId, leaderId, 'digest-leader-pinned', { provider: 'mock', model: 'leader-model' })
    await addMember(ctx, workspaceId, 'digest-worker-other', { provider: 'mock', model: 'worker-model' })
    const threadRef = await makeThread(ctx, workspaceId, 'digest-route-leader')

    const result = await ctx.agentTeam.summarizeThread({ workspaceId, threadRef })
    expect(result.modelUsed).toMatchObject({ provider: 'mock', model: 'leader-model' })
    const request = adapter.digestRequests.at(-1)
    expect(request?.provider).toBe('mock')
    expect(request?.model).toBe('leader-model')
    // The one-shot carries nothing beyond the digest instruction and the
    // transcript: no tools, skills, MCP, memory or Session identity rides in.
    expect(request?.tools).toBeUndefined()
    expect(request?.sessionId).toBeUndefined()
    expect(request?.messages).toHaveLength(1)
    expect(result.digest.summary).toContain('发布方案')
  })

  it('falls back to the Host default when the designated leader pins no model', async () => {
    const { ctx, adapter } = shared
    const workspaceId = WorkspaceId('workspace:digest-route-leader-default')
    const leaderId = await addMember(ctx, workspaceId, 'digest-leader-unpinned')
    await designateLeader(ctx, workspaceId, leaderId, 'digest-leader-unpinned')
    await addMember(ctx, workspaceId, 'digest-worker-pinned-x', { provider: 'mock', model: 'worker-x' })
    const threadRef = await makeThread(ctx, workspaceId, 'digest-route-leader-default')

    const result = await ctx.agentTeam.summarizeThread({ workspaceId, threadRef })
    expect(result.modelUsed).toMatchObject({ provider: 'mock', model: 'mock' })
    expect(adapter.digestRequests.at(-1)?.model).toBe('mock')
  })

  it('uses any member pinned model when no leader is designated', async () => {
    const { ctx, adapter } = shared
    const workspaceId = WorkspaceId('workspace:digest-route-no-leader')
    await addMember(ctx, workspaceId, 'digest-plain-first')
    await addMember(ctx, workspaceId, 'digest-plain-pinned', { provider: 'mock', model: 'team-member-model' })
    const threadRef = await makeThread(ctx, workspaceId, 'digest-route-no-leader')

    const result = await ctx.agentTeam.summarizeThread({ workspaceId, threadRef })
    expect(result.modelUsed).toMatchObject({ provider: 'mock', model: 'team-member-model' })
    expect(adapter.digestRequests.at(-1)?.model).toBe('team-member-model')
  })

  it('reaches the Host default only when nobody in the Team pinned a model', async () => {
    const { ctx, adapter } = shared
    const workspaceId = WorkspaceId('workspace:digest-route-all-default')
    await addMember(ctx, workspaceId, 'digest-bare-member')
    const threadRef = await makeThread(ctx, workspaceId, 'digest-route-all-default')

    const result = await ctx.agentTeam.summarizeThread({ workspaceId, threadRef })
    expect(result.modelUsed).toMatchObject({ provider: 'mock', model: 'mock' })
    expect(adapter.digestRequests.at(-1)?.model).toBe('mock')
  })
})

describe('Agent Team question memory', () => {
  it('records a repeat, raises importance to the Leader, and leaves the first question unrecorded', async () => {
    const { ctx, adapter } = shared
    const workspaceId = WorkspaceId('workspace:question-repeat')
    const leaderId = await addMember(ctx, workspaceId, 'qm-leader')
    await designateLeader(ctx, workspaceId, leaderId, 'qm-leader')
    const leaderChannel = await ctx.agentTeam.createChannel({ requestId: requestId('qm-lead-channel'), workspaceId, name: 'qm-leads', description: 'Question memory leads', memberIds: [leaderId] })
    void leaderChannel
    // The FIRST question has no past to compare against: no analysis runs.
    const first = await ctx.agentTeam.sendMessage({ asTask: false, requestId: requestId('qm-first'), workspaceId, channelRef: leaderChannel.channel.channelRef, body: '发布方案该如何选择?' })
    expect(first.kind).toBe('committed')
    await new Promise(resolve => setImmediate(resolve))
    expect(ctx.agentTeam.questionAnalyses({ workspaceId })).toEqual([])
    // The SECOND question compares against the first; the adapter answers a repeat.
    adapter.questionReply = JSON.stringify({ repeats: [0], conflicts: [], digest: '发布方案的选择' })
    const second = await ctx.agentTeam.sendMessage({ asTask: false, requestId: requestId('qm-second'), workspaceId, channelRef: leaderChannel.channel.channelRef, body: '再问一次:发布方案该如何选择?' })
    expect(second.kind).toBe('committed')
    await new Promise(resolve => setImmediate(resolve))
    await new Promise(resolve => setImmediate(resolve))
    const analyses = ctx.agentTeam.questionAnalyses({ workspaceId })
    expect(analyses).toHaveLength(1)
    expect(analyses[0]).toMatchObject({ conflict: false })
    expect(analyses[0]!.similar).toHaveLength(1)
    expect(adapter.questionRequests).toHaveLength(1)
    // The importance raise names the Leader in their own Channel.
    const view = ctx.agentTeam.view({ workspaceId, topLevelOnly: true, limit: 20 })
    const notice = view.items.map(item => item.message).find(message => message.sender === 'member:assistant' && message.body.includes('Recurring user question'))
    expect(notice?.body).toContain('@qm-leader')
    expect(notice?.body).toContain('发布方案的选择')
  })

  it('asks the Human for intent when the analysis reports a conflict', async () => {
    const { ctx, adapter } = shared
    const workspaceId = WorkspaceId('workspace:question-conflict')
    const channel = await ctx.agentTeam.createChannel({ requestId: requestId('qm-conflict-channel'), workspaceId, name: 'qm-asks', description: 'Question memory asks', memberIds: [] })
    const first = await ctx.agentTeam.sendMessage({ asTask: false, requestId: requestId('qm-conflict-first'), workspaceId, channelRef: channel.channel.channelRef, body: '统一用方案A发布' })
    expect(first.kind).toBe('committed')
    await new Promise(resolve => setImmediate(resolve))
    adapter.questionReply = JSON.stringify({ repeats: [], conflicts: [0], digest: '改用方案B发布' })
    const second = await ctx.agentTeam.sendMessage({ asTask: false, requestId: requestId('qm-conflict-second'), workspaceId, channelRef: channel.channel.channelRef, body: '改成方案B发布,是否可行?' })
    expect(second.kind).toBe('committed')
    await new Promise(resolve => setImmediate(resolve))
    await new Promise(resolve => setImmediate(resolve))
    const analyses = ctx.agentTeam.questionAnalyses({ workspaceId })
    expect(analyses).toHaveLength(1)
    expect(analyses[0]).toMatchObject({ conflict: true })
    const view = ctx.agentTeam.view({ workspaceId, topLevelOnly: true, limit: 20 })
    const notice = view.items.map(item => item.message).find(message => message.sender === 'member:assistant' && message.body.includes('Question intent check'))
    expect(notice?.body).toContain('@human')
    expect(notice?.body).toContain('改用方案B发布')
    expect(notice?.body).toContain('统一用方案A发布'.slice(0, 40))
  })
})
