import type { HealthSpec } from '../../contracts/health'

/**
 * The bindings viz-control's `/healthz` looks for (contracts/health.ts). deploy/test/health.test.mjs holds this list to
 * wrangler.jsonc. Without `MAINT_QUEUE` a change of retention waits for the next maintenance run instead of asking for one, and
 * without `STREAMS` the first write to a new tenant's streams is answered with one 503 (D111); without `QUERY` the queries of a
 * dashboard are not checked, and the answer says so (D139).
 * The rate limits in front of OAuth are not here: control says which are bound in its own lines (src/index.ts), and the
 * public answer does not repeat them.
 */
export const BINDINGS: HealthSpec = {
  needs: ['TENANT', 'CONFIG'],
  wants: ['MAINT_QUEUE', 'STREAMS', 'QUERY'],
}
