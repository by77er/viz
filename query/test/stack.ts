/**
 * The read path and the write path in one script, for the tests: ingest paths go to the
 * edge Worker, everything else to the query Worker. Nothing here adds behaviour.
 *
 *   default export   edge (`POST /api/v1/write`, `/v1/metrics`, `/v1/traces`, `/v1/logs`, `/loki/api/v1/push`) + query (the rest)
 *   Flush            the flush entrypoint (`flushTenant(tenant, shardName)` over RPC)
 *   TenantStreams    the entrypoint control registers a tenant's streams through (contracts/ingest.ts)
 *   Shard, Ledger    the write path's Durable Objects
 *   Leaf             the query leaves
 */
import edge from '../../edge/src/index'
import query, { type Env } from '../src/index'

export { Shard } from '../../shard/src/shard'
export { Ledger } from '../../ledger/src/ledger'
export { Flush } from '../../flush/src/index'
export { TenantStreams } from '../../edge/src/streams'
export { Leaf } from '../src/index'

// Spans and logs (edge, behind INGEST_SIGNALS) too: test/signals.e2e.test.ts sends them through the write path.
const INGEST = new Set(['/api/v1/write', '/v1/metrics', '/v1/traces', '/v1/logs', '/loki/api/v1/push'])

export default {
  fetch(req: Request, env: Env & { INGEST_LIMITS?: string }): Promise<Response> {
    return INGEST.has(new URL(req.url).pathname) ? edge.fetch(req, env) : query.fetch(req, env)
  },
} satisfies ExportedHandler<Env & { INGEST_LIMITS?: string }>
