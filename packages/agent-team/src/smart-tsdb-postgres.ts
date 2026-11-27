import { Pool, type PoolConfig } from 'pg'
import type { SmartTsdbPgPool, SmartTsdbPgSession, SmartTsdbPreparedQuery, SmartTsdbQueryResult } from './smart-tsdb-read-model.ts'

export interface SmartTsdbPgPoolHandle extends SmartTsdbPgPool {
  end(): Promise<void>
}

/** node-postgres transport for smart-tsdb's PostgreSQL wire listener. */
export function createSmartTsdbPgPool(connectionString: string): SmartTsdbPgPoolHandle {
  // Smart-TSDB 0.4 advertises 600,000 SCRAM iterations; pg's default ceiling is 100,000.
  const config: PoolConfig & { scramMaxIterations: number } = { connectionString, max: 4,
    connectionTimeoutMillis: 30_000, query_timeout: 10_000, idleTimeoutMillis: 30_000,
    allowExitOnIdle: true, scramMaxIterations: 1_000_000 }
  const pool = new Pool(config)
  return {
    connect: async (): Promise<SmartTsdbPgSession> => {
      const client = await pool.connect()
      let released = false
      return {
        query: async (query: SmartTsdbPreparedQuery): Promise<SmartTsdbQueryResult> => {
          const result = await client.query({ name: query.name, text: query.text, values: [...(query.values ?? [])] })
          return { rows: result.rows, rowCount: result.rowCount }
        },
        release: (error?: Error | boolean): void => {
          if (released) return
          released = true
          client.release(error)
        },
      }
    },
    end: () => pool.end(),
  }
}
