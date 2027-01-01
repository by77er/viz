import type { HealthSpec } from '../../contracts/health'

/**
 * The bindings the edge handler works with, for its `/healthz` (contracts/health.ts). Deployed, the handler is part of
 * viz-ingest, whose own list has the rest of the write path too (stack/src/bindings.ts).
 */
export const BINDINGS: HealthSpec = {
  needs: ['CONFIG', 'SHARD'],
}
