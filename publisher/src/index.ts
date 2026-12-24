import { HEALTH_PATH, answerHealth } from '../../contracts/health'
import { BINDINGS } from './bindings'
import { checkSettings } from './publisher'

export { Publisher } from './publisher'
export type {
  CommitStep,
  PublishResult,
  PublisherConfig,
  PublisherEnv,
  R2Ops,
  TableReport,
  TenantReport,
  TenantStatus,
  VerifyResult,
} from './publisher'
export type { Cursor } from './log'
export { nudge, NUDGE_TIMEOUT_MS, type PublisherNamespace } from './nudge'

/** What the Worker itself is bound to (wrangler.jsonc): the publisher's namespace and the cell's bucket. */
interface PublisherWorkerEnv {
  PUBLISHER?: DurableObjectNamespace
  BUCKET?: R2Bucket
  ICEBERG_LOCATION_PREFIX?: string
}

/**
 * The Worker has no API: the publisher is reached over its Durable Object binding (the
 * maintenance run's nudge, the janitor's `safeToDelete`). It answers only `GET /healthz`
 * (contracts/health.ts), which the gateway asks over a service binding: its release, and 503
 * when it lacks one of its two bindings, or names a setting the publisher would refuse to start with as
 * missing. It calls no object and no bucket: a probe would wake the cell's publisher. Anything else is 404.
 */
export function health(req: Request, env: PublisherWorkerEnv): Response {
  if (new URL(req.url).pathname !== HEALTH_PATH) return new Response('not found\n', { status: 404, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' } })
  try {
    checkSettings(env)
  } catch (e) {
    return answerHealth(req, { ...env, ICEBERG_LOCATION_PREFIX: undefined }, { ...BINDINGS, needs: [...BINDINGS.needs, 'ICEBERG_LOCATION_PREFIX'] }, () => [(e as Error).message])
  }
  return answerHealth(req, env, BINDINGS)
}

export default {
  fetch: (req, env) => health(req, env),
} satisfies ExportedHandler<PublisherWorkerEnv>
