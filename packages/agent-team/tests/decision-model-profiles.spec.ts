import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Storage from '@deepseek-ai/dsh-storage'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import { DomainFacility } from '@deepseek-ai/dsh-storage-domain'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { MemoryMediaPool, MemoryStorageBackend } from './helpers/memory-backend.ts'
import AgentTeam, { type Config } from '../src/index.ts'
import { toolsFake } from './helpers/tools-fake.ts'
import { DECISION_PROFILE_MAX, DECISION_PROFILE_MODEL_MAX } from '../src/decision-model.ts'
import type { AgentTeamDecisionModelProfileId, AgentTeamMemberId, AgentTeamModelSelection } from '../src/types.ts'

/**
 * The standalone Decision-models configuration surface: the whole-list save
 * remote's judgements (name, ordered route list, default consistency), the
 * read-back view, and the resolution order the `team_decide` seam walks
 * (Member selection → deployment default → the Member's own route).
 */

const cleanups: Array<() => Promise<void>> = []
afterEach(async () => {
  await Promise.all(cleanups.splice(0).map(cleanup => cleanup()))
})

const profileId = (value: string): AgentTeamDecisionModelProfileId => `decision-model:${value}` as AgentTeamDecisionModelProfileId

/** One route selection as the save request spells it. */
const route = (provider: string, model: string): AgentTeamModelSelection => ({ provider, model })

/**
 * Boot a real Host over the memory storage seams with a settings stub that
 * applies every `set` op into the Host row's live Config volatile, so a save
 * followed by a read answers the post-reconcile view exactly like the real
 * settings service does through the volatile-update protocol.
 */
async function bootHost(config?: Partial<Config>): Promise<{
  readonly host: AgentTeam
  readonly mutations: Array<{ readonly namespace: string; readonly ops: Array<{ readonly op: string; readonly path: readonly string[]; readonly value: unknown }> }>
}> {
  const mutations: Array<{ namespace: string; ops: Array<{ op: string; path: readonly string[]; value: unknown }> }> = []
  const ctx = new Context()
  await ctx.plugin(Storage)
  ctx.storage.backend.register('memory', new MemoryStorageBackend(new MemoryMediaPool()))
  const facility = new DomainFacility(ctx, { backend: 'memory', routes: {} })
  ctx.storage.mount('domain', facility)
  ctx.provide('storageDomain', facility)
  cleanups.push(async () => { await facility.closeAll() })
  ctx.provide('workspaceRegistry', { get: () => undefined, list: () => [], archiveSession: async () => {} })
  ctx.provide('agents', { create: async () => { throw new Error('unused') }, resume: async () => { throw new Error('unused') } })
  ctx.provide('agentDefaultModel', { currentSelection: () => ({ provider: 'mock', model: 'mock' }) })
  ctx.provide('agentPresets', { mount: async () => { throw new Error('unused') } })
  ctx.provide('tools', toolsFake())
  // Inject-list requirement; these tests never assemble a prompt (no live sessions).
  ctx.provide('systemPrompt', { assemble: async () => ({ sections: [], contexts: [], tools: [], variables: {} }) })
  ctx.provide('sessionPersistence', { list: async () => [] })
  const writeSymbol = Symbol.for('cosmokit.volatile.write')
  ctx.provide('settings', {
    configure: () => () => {},
    mutate: async (namespace: string, ops: Array<{ op: string; path: readonly string[]; value: unknown }>) => {
      mutations.push({ namespace, ops })
      // Apply the ops into the row's live Config so the read-back view answers
      // the saved state, through the same volatile protocol the real settings
      // service drives.
      const liveConfig = (ctx.agentTeam as unknown as { config?: Config }).config
      for (const op of ops) {
        if (op.op !== 'set' || liveConfig === undefined) continue
        const ref = liveConfig[op.path[0] as keyof Config] as unknown as Record<symbol, (value: unknown) => void> | undefined
        ref?.[writeSymbol]?.(op.value)
      }
    },
  } as never)
  await ctx.plugin(PersistedSessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  const fiber = config === undefined ? await ctx.plugin(AgentTeam) : await ctx.plugin(AgentTeam, config as never)
  cleanups.push(async () => { await fiber.dispose() })
  return { host: ctx.agentTeam as unknown as AgentTeam, mutations }
}

describe('decision-model configuration save', () => {
  it('mints ids for new configurations and answers the post-reconcile view', async () => {
    const { host, mutations } = await bootHost()
    const saved = await host.setDecisionModelProfiles({
      profiles: [
        { name: '  Quick decision  ', models: [route('deepseek-official', 'deepseek-chat'), route('qwen-official', 'qwen3.8-flash')] },
        { name: 'Deep judgment', models: [route('deepseek-official', 'deepseek-reasoner')] },
      ],
      defaultProfileId: null,
    })
    expect(saved.profiles).toHaveLength(2)
    expect(saved.profiles[0]!.name).toBe('Quick decision')
    expect(saved.profiles[0]!.models).toEqual([route('deepseek-official', 'deepseek-chat'), route('qwen-official', 'qwen3.8-flash')])
    expect(saved.profiles[1]!.name).toBe('Deep judgment')
    for (const profile of saved.profiles) expect(profile.id).toMatch(/^decision-model:[0-9a-f-]{36}$/)
    expect(saved.defaultProfileId).toBeUndefined()
    // One atomic whole-list commit through the Team settings namespace.
    expect(mutations).toHaveLength(1)
    expect(mutations[0]!.namespace).toBe('wowyuarm-agent-team-host')
    expect(mutations[0]!.ops.map(op => op.path[0])).toEqual(['decisionModelProfiles', 'decisionModelDefaultProfileId'])
    expect(JSON.parse(String(mutations[0]!.ops[0]!.value))).toHaveLength(2)
    expect(mutations[0]!.ops[1]!.value).toBe('')
  })

  it('keeps a kept configuration id across an edit and honours the default switch', async () => {
    const { host } = await bootHost()
    const first = await host.setDecisionModelProfiles({
      profiles: [{ name: 'Quick decision', models: [route('deepseek-official', 'deepseek-chat')] }],
    })
    const kept = first.profiles[0]!.id
    const second = await host.setDecisionModelProfiles({
      profiles: [
        { id: kept, name: 'Quick decision v2', models: [route('deepseek-official', 'deepseek-chat'), route('qwen-official', 'qwen3.8-flash')] },
        { name: 'Deep judgment', models: [route('deepseek-official', 'deepseek-reasoner')] },
      ],
      defaultProfileId: kept,
    })
    // The kept id survives the rename and the model-list change; the new one
    // is minted; the default names the kept configuration.
    expect(second.profiles[0]!.id).toBe(kept)
    expect(second.profiles[1]!.id).not.toBe(kept)
    expect(second.profiles[0]!.models).toHaveLength(2)
    expect(second.defaultProfileId).toBe(kept)
    // An absent defaultProfileId clears the deployment-wide default.
    const third = await host.setDecisionModelProfiles({
      profiles: second.profiles.map(profile => ({ id: profile.id, name: profile.name, models: profile.models })),
    })
    expect(third.defaultProfileId).toBeUndefined()
  })

  it('refuses the judgements the shape cannot make', async () => {
    const { host } = await bootHost()
    await expect(host.setDecisionModelProfiles({ profiles: [] })).resolves.toBeDefined()
    await expect(host.setDecisionModelProfiles({ profiles: [{ name: '  ', models: [route('p', 'm')] }] })).rejects.toThrow(/name must be 1\.\.64/)
    await expect(host.setDecisionModelProfiles({
      profiles: [{ name: 'A', models: [route('p', 'm')] }, { name: 'a', models: [route('p', 'm2')] }],
    })).rejects.toThrow(/names must be unique/)
    await expect(host.setDecisionModelProfiles({ profiles: [{ name: 'A', models: [] }] })).rejects.toThrow(/1\.\.5 models/)
    await expect(host.setDecisionModelProfiles({
      profiles: [{ name: 'A', models: [route('p', 'm'), route('p', 'm'), route('p2', 'm3'), route('p3', 'm4'), route('p4', 'm5'), route('p5', 'm6')] }],
    })).rejects.toThrow(/1\.\.5 models/)
    await expect(host.setDecisionModelProfiles({
      profiles: [{ name: 'A', models: [route('p', 'm'), route('p', ' m ')] }],
    })).rejects.toThrow(/must not repeat a route/)
    await expect(host.setDecisionModelProfiles({
      profiles: [{ name: 'A', models: [route('p', 'm')] }, { name: 'B', models: [route('p', 'm2')] }],
      defaultProfileId: profileId('missing') as AgentTeamDecisionModelProfileId,
    })).rejects.toThrow(/must name one of the kept configurations/)
    await expect(host.setDecisionModelProfiles({
      profiles: Array.from({ length: DECISION_PROFILE_MAX + 1 }, (_, index) => ({ name: `C${index}`, models: [route('p', `m${index}`)] })),
    })).rejects.toThrow(new RegExp(`at most ${DECISION_PROFILE_MAX} decision-model configurations`))
  })

  it('caps one configuration at the primary plus four failover candidates', async () => {
    const { host } = await bootHost()
    const saved = await host.setDecisionModelProfiles({
      profiles: [{
        name: 'Full chain',
        models: Array.from({ length: DECISION_PROFILE_MODEL_MAX }, (_, index) => route('p', `m${index}`)),
      }],
    })
    expect(saved.profiles[0]!.models).toHaveLength(DECISION_PROFILE_MODEL_MAX)
  })
})

describe('decision-model resolution for team_decide', () => {
  /** Seed the Host row's Config directly — the resolution reads the stored settings, not the save path. */
  async function bootWith(profilesJson: string, defaultProfileId?: string): Promise<AgentTeam> {
    const { host } = await bootHost({
      decisionModelProfiles: profilesJson,
      decisionModelDefaultProfileId: defaultProfileId,
    } as unknown as Partial<Config>)
    return host
  }

  it('reads the stored list back through the view remote', async () => {
    const host = await bootWith(JSON.stringify([
      { id: profileId('a'), name: 'Quick decision', models: [route('deepseek-official', 'deepseek-chat')] },
    ]), profileId('a'))
    const view = host.decisionModelProfilesForClient()
    expect(view.profiles).toHaveLength(1)
    expect(view.profiles[0]!.id).toBe(profileId('a'))
    expect(view.defaultProfileId).toBe(profileId('a'))
  })

  it('reads a malformed stored value as no configurations yet', async () => {
    const host = await bootWith('{not json')
    expect(host.decisionModelProfilesForClient().profiles).toEqual([])
  })

  it('resolves the Member selection first, then the deployment default, then nothing', async () => {
    const host = await bootWith(JSON.stringify([
      { id: profileId('member-pick'), name: 'Member pick', models: [route('p1', 'm1'), route('p1', 'm2')] },
      { id: profileId('default-pick'), name: 'Default pick', models: [route('p2', 'm1')] },
    ]), profileId('default-pick'))
    // The private resolution walk, exercised through its one consumer seam.
    const candidates = (memberId: string | undefined): readonly AgentTeamModelSelection[] | undefined =>
      (host as unknown as { decisionModelCandidates(id: AgentTeamMemberId | undefined): readonly AgentTeamModelSelection[] | undefined }).decisionModelCandidates(memberId as AgentTeamMemberId | undefined)
    // A ledger-less Host has no Members: every lookup degrades to the default.
    expect(candidates(undefined)).toEqual([route('p2', 'm1')])
    expect(candidates('member:x' as AgentTeamMemberId)).toEqual([route('p2', 'm1')])
  })

  it('degrades a dangling Member selection and a missing default to the caller route', async () => {
    const host = await bootWith(JSON.stringify([
      { id: profileId('kept'), name: 'Kept', models: [route('p1', 'm1')] },
    ]))
    const candidates = (memberId: AgentTeamMemberId | undefined): readonly AgentTeamModelSelection[] | undefined =>
      (host as unknown as { decisionModelCandidates(id: AgentTeamMemberId | undefined): readonly AgentTeamModelSelection[] | undefined }).decisionModelCandidates(memberId as AgentTeamMemberId | undefined)
    // No default configured: an unnamed (or dangling) Member selection yields
    // no deployment routes, so decideForAgent answers from the Member's own route.
    expect(candidates('member:x' as AgentTeamMemberId)).toBeUndefined()
    expect(candidates(undefined)).toBeUndefined()
  })
})

describe('decision-model configuration in member writes', () => {
  it('validates a Member selection against the kept configurations', async () => {
    const { host } = await bootHost({
      decisionModelProfiles: JSON.stringify([
        { id: profileId('kept'), name: 'Kept', models: [route('p1', 'm1')] },
      ]),
    } as unknown as Partial<Config>)
    const assertDecisionModelProfile = (host as unknown as {
      assertDecisionModelProfile(id: AgentTeamDecisionModelProfileId | undefined): void
    }).assertDecisionModelProfile.bind(host)
    expect(() => assertDecisionModelProfile(undefined)).not.toThrow()
    expect(() => assertDecisionModelProfile(profileId('kept'))).not.toThrow()
    expect(() => assertDecisionModelProfile('   ' as AgentTeamDecisionModelProfileId)).toThrow(/configuration id/)
    expect(() => assertDecisionModelProfile(profileId('gone'))).toThrow(/unknown configuration/)
  })
})