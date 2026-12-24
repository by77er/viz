import type { HealthSpec } from '../../contracts/health'

/** The bindings viz-query's `/healthz` looks for (contracts/health.ts). deploy/test/health.test.mjs holds this list to wrangler.jsonc. */
export const BINDINGS: HealthSpec = {
  needs: ['CONFIG', 'SHARD', 'LEDGER', 'LEAF', 'BUCKET'],
}
