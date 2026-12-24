import type { HealthSpec } from '../../contracts/health'

/**
 * The bindings viz-mcp's `/healthz` looks for (contracts/health.ts): the key store, the three services it calls, and
 * control's OAuthIntrospection entrypoint. deploy/test/health.test.mjs holds this list to wrangler.jsonc.
 */
export const BINDINGS: HealthSpec = {
  needs: ['CONFIG', 'QUERY', 'CONTROL', 'RULER', 'OAUTH'],
}
