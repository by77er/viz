import type { HealthSpec } from '../../contracts/health'

/**
 * The bindings viz-ingest's `/healthz` looks for (contracts/health.ts). deploy/test/health.test.mjs holds this list to
 * wrangler.jsonc. Without the publisher everything is still taken, flushed, compacted and expired, but nothing is published
 * and deletion goes by the ledger's rules alone (src/maintain.ts).
 */
export const BINDINGS: HealthSpec = {
  needs: ['CONFIG', 'SHARD', 'LEDGER', 'BUCKET', 'FLUSH_QUEUE', 'MAINT_QUEUE'],
  wants: ['PUBLISHER'],
}
