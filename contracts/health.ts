/**
 * What every Worker of viz answers at `GET /healthz`, and what viz-gateway answers there in public.
 *
 * A Worker answers for itself: which release it is, and whether the bindings it works with are there. The gateway asks each
 * of them over its service bindings, without a credential, and never forwards the path; so the answer goes to the gateway, or
 * to someone who runs one Worker by itself. It asks no Durable Object, no bucket and no other Worker: without a credential
 * there is no tenant to ask, and a probe must not wake what it asks about. What a binding cannot show (a queue without its
 * consumer, a cron that is gone, a handler that throws) is for the deploy's own checks (deploy/smoke.mjs, `release.mjs plan`).
 *
 * Both answers are JSON with `v` (contracts/COMPATIBILITY.md §3.1). A release from before this contract answers plain text; a
 * reader takes such an answer, like one of another version, for "does not say", and goes by the HTTP status.
 *
 * This file has no platform types beyond `Request` and `Response`, and no I/O, so every component can import it.
 */

export const HEALTH_PATH = '/healthz'
export const HEALTH_VERSION = 1

/** A binding by its name in `env`; or several of which one is enough, the preferred one first. */
export type Need = string | readonly string[]

/** The bindings a Worker looks for: one list per Worker, `<component>/src/bindings.ts`, held to its wrangler.jsonc by deploy/test/health.test.mjs. */
export interface HealthSpec {
  /** Without one of these the Worker cannot do its work: 503. */
  needs: readonly Need[]
  /** Without one of these it works and does less, and every deployment is meant to have it: 200, and it is named. */
  wants?: readonly string[]
}

/** One Worker's answer: HTTP 200 when `ok`, else 503. */
export interface WorkerHealth {
  v: typeof HEALTH_VERSION
  ok: boolean
  /** The release the Worker was deployed as (its var `VIZ_RELEASE`); null outside a deployment. */
  release: string | null
  /** The bindings it looked for and found, by name. */
  bindings: string[]
  /** The bindings it needs and did not find, and the settings it refuses to run with, by name. Empty when `ok`. */
  missing: string[]
  /** The bindings it runs without, though a deployment is meant to have them. */
  absent: string[]
  /** More a Worker says of itself, one line each, for whoever asks it directly. The gateway does not pass it on. */
  says?: string[]
}

/** What the gateway found of one backend. `release`, `missing` and `absent` are null when the backend did not say. */
export interface BackendHealth {
  ok: boolean
  /** The HTTP status it answered; null when it did not answer. */
  status: number | null
  ms: number
  release: string | null
  missing: string[] | null
  absent: string[] | null
  /** Why there was no answer: `timeout`, `no answer`, or `not bound` (the gateway itself lacks the binding). */
  error?: string
}

/**
 * The gateway's public answer. HTTP 200: every backend answers and has the bindings it needs. 503: one does not.
 *
 * Anyone may read it, so it names Workers by their role, bindings by the name the source gives them, and releases by commit:
 * never a bucket, a queue, a namespace, an id or a hostname.
 *
 * `status` is `healthy` with 200 and `unhealthy` with 503. A reader takes any other word by the HTTP status: a word added later
 * for trouble that stops no request comes with 200.
 */
export interface DeploymentHealth {
  v: typeof HEALTH_VERSION
  status: 'healthy' | 'unhealthy'
  /** The gateway's own release. */
  release: string | null
  backends: Record<string, BackendHealth>
  /** One plain sentence for each backend that does not answer, lacks a binding, or serves another release than the gateway. */
  notes: string[]
  /** How long ago the backends were asked: an isolate keeps what it found for a few seconds. */
  checkedMsAgo: number
}

const has = (env: object, name: string): boolean => {
  const v = (env as Record<string, unknown>)[name]
  return v !== undefined && v !== null
}

/** A Worker's own health: its release, and which of the bindings in `spec` its `env` holds. */
export function workerHealth(env: object, spec: HealthSpec, says: readonly string[] = []): WorkerHealth {
  const bindings: string[] = []
  const missing: string[] = []
  for (const need of spec.needs) {
    const names = typeof need === 'string' ? [need] : need
    const found = names.filter((n) => has(env, n))
    bindings.push(...found)
    if (found.length === 0) missing.push(names[0]!)
  }
  const wants = spec.wants ?? []
  bindings.push(...wants.filter((n) => has(env, n)))
  const release = (env as { VIZ_RELEASE?: unknown }).VIZ_RELEASE
  return {
    v: HEALTH_VERSION,
    ok: missing.length === 0,
    release: typeof release === 'string' && release !== '' ? release : null,
    bindings,
    missing,
    absent: wants.filter((n) => !has(env, n)),
    ...(says.length ? { says: [...says] } : {}),
  }
}

/** The whole answer to a request for `/healthz`: GET and HEAD, never kept by a cache. */
export function answerHealth(req: Request, env: object, spec: HealthSpec, says?: () => readonly string[]): Response {
  if (req.method !== 'GET' && req.method !== 'HEAD') return new Response('method not allowed\n', { status: 405, headers: { Allow: 'GET, HEAD', 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' } })
  const health = workerHealth(env, spec, says?.())
  return new Response(req.method === 'HEAD' ? null : `${JSON.stringify(health)}\n`, { status: health.ok ? 200 : 503, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } })
}

const names = (x: unknown): string[] => (Array.isArray(x) ? x.filter((n): n is string => typeof n === 'string') : [])

/** A backend's answer as the gateway reads it, or null when it is not this format at this version. */
export function readWorkerHealth(text: string): Pick<WorkerHealth, 'release' | 'missing' | 'absent'> | null {
  let x: Partial<WorkerHealth> | null
  try {
    x = JSON.parse(text) as Partial<WorkerHealth> | null
  } catch {
    return null
  }
  if (typeof x !== 'object' || x === null || x.v !== HEALTH_VERSION) return null
  return { release: typeof x.release === 'string' ? x.release : null, missing: names(x.missing), absent: names(x.absent) }
}
