import type { HealthSpec } from '../../contracts/health'

/**
 * The bindings viz-ruler's `/healthz` looks for (contracts/health.ts). deploy/test/health.test.mjs holds this list to
 * wrangler.jsonc. The engine is `QUERY` (HTTP) or an `EVALUATOR` (RPC); recording rules write to `SINK` (viz-ingest's
 * entrypoint) or, in a config from before it, to `INGEST` (Remote Write).
 */
export const BINDINGS: HealthSpec = {
  needs: ['CONFIG', 'RULER', 'NOTIFIER', 'RULER_INDEX', 'TENANT', ['QUERY', 'EVALUATOR'], ['SINK', 'INGEST']],
}
