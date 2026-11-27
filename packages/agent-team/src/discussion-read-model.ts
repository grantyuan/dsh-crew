import type { AgentTeamLedger } from './ledger.ts'
import { createLedgerSmartTsdbSource } from './ledger-smart-tsdb-source.ts'
import { SmartTsdbDiscussionProjector, type SmartTsdbHealth } from './smart-tsdb-projector.ts'
import type { SmartTsdbPgPoolHandle } from './smart-tsdb-postgres.ts'
import type { AgentTeamActor, AgentTeamThreadHistory, AgentTeamThreadHistoryRequest } from './types.ts'

export interface TeamDiscussionReadModelOptions {
  readonly endpoint: string
  readonly poolFactory: (endpoint: string) => SmartTsdbPgPoolHandle
  readonly batchSize?: number
  readonly syncIntervalMs?: number
  readonly onDegraded?: (health: SmartTsdbHealth) => void
}

/** Optional A/B discussion reader; SQLite remains authoritative and is always the fallback. */
export class TeamDiscussionReadModel {
  private readonly projector: SmartTsdbDiscussionProjector
  private readonly pool: SmartTsdbPgPoolHandle
  private readonly syncIntervalMs: number
  private readonly onDegraded: ((health: SmartTsdbHealth) => void) | undefined
  private tail: Promise<void> = Promise.resolve()
  private timer: ReturnType<typeof setTimeout> | undefined
  private stopped = false

  constructor(private readonly ledger: AgentTeamLedger, options: TeamDiscussionReadModelOptions) {
    this.pool = options.poolFactory(options.endpoint)
    this.syncIntervalMs = options.syncIntervalMs ?? 1000
    this.onDegraded = options.onDegraded
    this.projector = new SmartTsdbDiscussionProjector({ enabled: true, endpoint: options.endpoint,
      poolFactory: () => this.pool, source: createLedgerSmartTsdbSource(ledger),
      ...(options.batchSize === undefined ? {} : { batchSize: options.batchSize }) })
  }

  static fromEnvironment(ledger: AgentTeamLedger, env: Record<string, string | undefined> = process.env): TeamDiscussionReadModel | undefined {
    const mode = env.AGENT_TEAM_DISCUSSION_READ_MODEL?.trim().toLowerCase()
    if (mode === undefined || mode === '' || mode === 'ledger' || mode === 'sqlite') return undefined
    if (mode !== 'smart-tsdb') throw new Error(`unsupported AGENT_TEAM_DISCUSSION_READ_MODEL '${mode}'`)
    // Runtime support is paused while the integration is evaluated; keep the dormant implementation testable.
    return undefined
  }

  async start(): Promise<SmartTsdbHealth> {
    const health = await this.sync()
    this.schedule()
    return health
  }

  sync(): Promise<SmartTsdbHealth> {
    const result = this.tail.then(async () => {
      const health = await this.projector.sync()
      if (health.state === 'degraded') this.onDegraded?.(health)
      return health
    }, async () => this.projector.sync())
    this.tail = result.then(() => undefined, () => undefined)
    return result
  }

  async threadHistory(actor: AgentTeamActor, request: AgentTeamThreadHistoryRequest): Promise<AgentTeamThreadHistory> {
    await this.sync()
    return this.projector.threadHistory(actor, request)
  }

  async stop(): Promise<void> {
    this.stopped = true
    if (this.timer !== undefined) clearTimeout(this.timer)
    this.timer = undefined
    await this.tail
    await this.pool.end()
  }

  private schedule(): void {
    if (this.stopped) return
    this.timer = setTimeout(() => {
      void this.sync().finally(() => this.schedule())
    }, this.syncIntervalMs)
    this.timer.unref()
  }
}
