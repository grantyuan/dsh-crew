/**
 * Child context pressure.
 *
 * A delegated child is not a Team Member: the Host wires its compaction
 * triggers at Member activation, and those never reach a child's agent
 * context. This row mounts the Team's staged pressure policy inside the child
 * preset — the same policy the Host runs for Members — so a child's context is
 * managed by the program at every boundary: an advisory hint is injected once
 * usage reaches the hint ratio, and the program forces one keep-recent
 * reduction once the remaining headroom falls below the engine's compression
 * budget plus a fixed 5K buffer. Every pre-step re-arms the episode — a child
 * has no session-event lane of its own — so a hot context is advisored and
 * reduced round after round, and a failed or no-op reduction retries on the
 * next round instead of sticking. The Host's root session lane owns the
 * child's stop tier (a turn that ends truncated or dies while the context is
 * hot); the child never decides whether to compact, it only sees the guidance
 * and the reduced context.
 * @module @grantyuan/dsh-crew/child-context-pressure
 */
import type { Context } from '@deepseek-ai/cordis'
import type { Agent, PreStepDecision } from '@deepseek-ai/dsh-agent'
// Type-only: loads the service augmentations the policy options resolve
// through `ctx.get` — the isolated compaction engine and the token meter.
import type { CompactionEngine } from '@deepseek-ai/dsh-compaction'
import type {} from '@deepseek-ai/dsh-token-meter'
import { ForcedCompactionPolicy, createCompactionHintMessage } from './forced-compaction.ts'

export const name = 'wowyuarm-agent-team-child-context-pressure'

export function apply(ctx: Context): void {
  const policy = new ForcedCompactionPolicy({
    // The ratios follow the deployment-wide Host config when it is resolvable
    // at step time — the same authority Members read — with the strategy's
    // standing defaults otherwise: a child is never left unmanaged by waiting
    // on the Host, and a step-time lookup never holds the preset mount open.
    hintRatio: () => ctx.get('agentTeam')?.contextPressureRatios().hintRatio ?? 0.8,
    ratio: () => ctx.get('agentTeam')?.contextPressureRatios().ratio ?? 0.95,
    compactionForAgent: (): CompactionEngine | undefined => ctx.get('compaction'),
    // The child's own isolated engine discloses its summary budget the same
    // way; without one, the fallback ratio above drives the force trigger.
    compressionBudget: () => (ctx.get('compaction') as
      { readonly config?: { readonly maxTokens?: number } } | undefined)?.config?.maxTokens,
    routeLimits: agent => childRouteLimits(ctx, agent),
    // Tagged console line: product profiles mount no console exporter for
    // ctx.logger, so a live child's pressure decisions must reach the
    // operator log through the process console.
    log: message => { console.warn('[agent-team]', message) },
  })
  ctx.on('agent/pre-step', async ({ agent, signal }, next): Promise<PreStepDecision> => {
    // Every pre-step is a new round of a pressure episode: re-arm the episode
    // markers here so a hot child is hinted and reduced round after round, and
    // a failed reduction retries instead of sticking for the agent's life.
    policy.onAssistantMessage(agent)
    const hint = await policy.onPreStep(agent, signal)
    const decision = await next()
    if (decision.kind === 'reject' || signal.aborted || hint === undefined) return decision
    return { kind: 'enter', messages: [...decision.messages, createCompactionHintMessage(hint)] }
  }, { prepend: true })
}

/**
 * Measure a child's usage against the window its last durable request routed.
 * Before the first request completes the Session persists no route, and the
 * policy reports the unmeasurable skip once per episode instead of guessing.
 */
async function childRouteLimits(ctx: Context, agent: Agent): Promise<{ readonly usageTokens: number, readonly contextWindow: number } | undefined> {
  const usageTokens = ctx.get('tokenMeter')?.measure(agent.session)?.totalTokens
  if (usageTokens === undefined) return undefined
  const contextWindow = agent.session.requestContext()?.contextWindow
  if (contextWindow === undefined) return undefined
  return { usageTokens, contextWindow }
}