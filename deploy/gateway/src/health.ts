/**
 * The public `GET /healthz` (contracts/health.ts): every Worker behind the gateway, asked over its service binding.
 *
 * Anyone may ask, and each check costs one request to every Worker, so an isolate keeps what it found for a few seconds and asks
 * once however many callers wait. The answer names Workers by role, bindings by the source's names and releases by commit, and
 * nothing else of the deployment.
 */
import { type BackendHealth, type DeploymentHealth, HEALTH_PATH, HEALTH_VERSION, readWorkerHealth } from '../../../contracts/health'

/** Every Worker the gateway asks, by the name the answer gives it, and the binding it is reached over. No request is routed to viz-publisher. */
export const ASKED = { ingest: 'INGEST', query: 'QUERY', control: 'CONTROL', ruler: 'RULER', mcp: 'MCP', publisher: 'PUBLISHER' } as const
type Asked = keyof typeof ASKED

export type HealthEnv = { [B in (typeof ASKED)[Asked]]?: Fetcher } & { TENANT?: unknown; VIZ_RELEASE?: string }

/** How long one Worker may take to answer. */
const TIMEOUT_MS = 5_000
/** How long an isolate keeps what it found. */
export const KEPT_MS = 5_000
/** How often a request looks whether another request's check is done. */
const LOOK_MS = 25

async function ask(service: Fetcher | undefined): Promise<BackendHealth> {
  const unsaid = { release: null, missing: null, absent: null }
  if (!service) return { ok: false, status: null, ms: 0, ...unsaid, error: 'not bound' }
  const start = Date.now()
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS)
  try {
    const res = await service.fetch(new Request(`https://gateway.internal${HEALTH_PATH}`, { signal: ctrl.signal }))
    const said = readWorkerHealth(await res.text())
    return { ok: res.status === 200, status: res.status, ms: Date.now() - start, ...(said ?? unsaid) }
  } catch {
    return { ok: false, status: null, ms: Date.now() - start, ...unsaid, error: ctrl.signal.aborted ? 'timeout' : 'no answer' }
  } finally {
    clearTimeout(timer)
  }
}

const short = (release: string) => (/^[0-9a-f]{40}$/.test(release) ? release.slice(0, 12) : release)

/** One sentence for each Worker that does not answer, lacks a binding, or serves another release than the gateway. */
export function notesOn(release: string | null, backends: Record<string, BackendHealth>): string[] {
  const out: string[] = []
  for (const [name, b] of Object.entries(backends)) {
    if (b.status === null) {
      out.push(b.error === 'not bound' ? `the gateway lacks its binding to ${name}` : `${name} did not answer (${b.error})`)
      continue
    }
    if (b.missing?.length) out.push(`${name} lacks ${b.missing.join(', ')}`)
    else if (!b.ok) out.push(`${name} answered ${b.status}`)
    if (b.absent?.length) out.push(`${name} runs without ${b.absent.join(', ')}`)
    // The gateway of a local run knows no release, and compares none.
    if (release === null || b.release === release) continue
    out.push(b.release === null ? `${name} does not say which release it serves` : `${name} serves release ${short(b.release)}, and the gateway ${short(release)}`)
  }
  return out
}

async function check(env: HealthEnv): Promise<DeploymentHealth> {
  const names = Object.keys(ASKED) as Asked[]
  const found = await Promise.all(names.map((n) => ask(env[ASKED[n]])))
  const backends = Object.fromEntries(names.map((n, i) => [n, found[i]!]))
  const release = env.VIZ_RELEASE || null
  const notes = notesOn(release, backends)
  if (!env.TENANT) notes.push('the gateway runs without TENANT (only bootstrap needs it)')
  return { v: HEALTH_VERSION, status: found.every((b) => b.ok) ? 'healthy' : 'unhealthy', release, backends, notes, checkedMsAgo: 0 }
}

/** What this isolate found last, and since when a request of it has been asking (null: none is). By `env`, which is one object per version. */
interface Kept {
  found: { at: number; health: DeploymentHealth } | null
  asking: number | null
}
const isolate = new WeakMap<object, Kept>()

/** The deployment's health: what this isolate found in the last seconds, or asked now. */
export async function deploymentHealth(env: HealthEnv): Promise<DeploymentHealth> {
  let kept = isolate.get(env)
  if (!kept) isolate.set(env, (kept = { found: null, asking: null }))
  for (;;) {
    const age = kept.found ? Date.now() - kept.found.at : Infinity
    if (kept.found && age < KEPT_MS) return { ...kept.found.health, checkedMsAgo: Math.max(0, age) }
    // Another request is asking: wait for what it finds. Its promise is not shared, because it would never settle if that
    // caller went away; after the longest a check can take, this request asks for itself.
    if (kept.asking === null || Date.now() - kept.asking > TIMEOUT_MS + 1_000) break
    await new Promise((r) => setTimeout(r, LOOK_MS))
  }
  const since = Date.now()
  kept.asking = since
  try {
    const health = await check(env)
    kept.found = { at: Date.now(), health }
    return health
  } finally {
    if (kept.asking === since) kept.asking = null
  }
}
