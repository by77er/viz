/**
 * viz-demo-feeder: a Worker with a cron trigger every minute that sends the minute just ended
 * of the shop's telemetry to a viz stage through its public gateway, with an ingest key held as
 * the Worker secret INGEST_KEY.
 *
 * It stops by itself: at or after EXPIRES_AT (an ISO time; a missing or unreadable value counts
 * as already past) the cron sends nothing, and no sample it ever sends is timestamped at or
 * after the deadline. It serves no HTTP surface: every request is answered 404, before and
 * after the deadline (the deployed Worker has no workers.dev route either).
 */
import { accepted, push, type Fetch, type PushResult } from './push.ts'
import { MINUTE } from './schedule.ts'
import { DEFAULT_SEED } from './shop.ts'

export interface Env {
  /** The stage's public origin, e.g. https://viz-demo-gateway.<account-subdomain>.workers.dev. */
  VIZ_URL: string
  /** ISO time after which nothing is sent. */
  EXPIRES_AT: string
  /** The ingest key (scope `write`), a Worker secret. */
  INGEST_KEY?: string
  /** The generator's seed, decimal; the default otherwise. */
  SEED?: string
}

/** Whether `now` is at or past the deadline. Fails closed: no deadline, or one that does not parse, is past. */
export function expired(now: number, expiresAt: string | undefined): boolean {
  if (typeof expiresAt !== 'string' || expiresAt.trim() === '') return true
  const at = Date.parse(expiresAt)
  if (!Number.isFinite(at)) return true
  return now >= at
}

export type MinuteOutcome =
  | { sent: false; reason: 'expired' | 'no-key' | 'no-url' }
  | { sent: true; minute: number; results: PushResult[] }

/**
 * The work of one cron tick at `now`: the minute that ended last, if the deadline allows.
 * `fetchFn` is the network (tests give a recorder).
 */
export async function tick(env: Env, now: number, fetchFn?: Fetch, clock: () => number = Date.now): Promise<MinuteOutcome> {
  if (expired(now, env.EXPIRES_AT)) return { sent: false, reason: 'expired' }
  if (!env.INGEST_KEY) return { sent: false, reason: 'no-key' }
  if (!/^https:\/\/[^/]+$/.test(env.VIZ_URL ?? '')) return { sent: false, reason: 'no-url' }
  const minute = Math.floor(now / MINUTE) * MINUTE - MINUTE
  // Nothing timestamped at or after the deadline: the minute sent ends at floor(now) <= now, and now
  // is before the deadline, or expired() above returned.
  const seed = env.SEED && /^\d+$/.test(env.SEED) ? Number(env.SEED) : DEFAULT_SEED
  // The deadline is checked again before every request: a slow tick that crosses it stops there.
  const guarded: Fetch = (url, init) => {
    if (expired(clock(), env.EXPIRES_AT)) return Promise.resolve(new Response(null, { status: 499, statusText: 'not sent: past EXPIRES_AT' }))
    return (fetchFn ?? ((u, i) => fetch(u, i)))(url, init)
  }
  const results = await push({ base: env.VIZ_URL, key: env.INGEST_KEY, seed, from: minute, to: minute + MINUTE, fetch: guarded })
  return { sent: true, minute, results }
}

export default {
  async scheduled(controller, env, _ctx) {
    const out = await tick(env, controller.scheduledTime)
    if (!out.sent) {
      console.log(`viz-demo-feeder: nothing sent (${out.reason})`)
      return
    }
    const bad = out.results.filter((r) => !accepted(r))
    const summary = out.results.map((r) => `${r.signal} ${r.status} ${r.items}`).join(', ')
    if (bad.length) console.error(`viz-demo-feeder: ${new Date(out.minute).toISOString()} ${summary}; refused: ${bad.map((r) => `${r.signal}: ${r.detail ?? ''}`).join(' | ')}`)
    else console.log(`viz-demo-feeder: ${new Date(out.minute).toISOString()} ${summary}`)
  },
  async fetch(_req, _env, _ctx) {
    return new Response('not found\n', { status: 404 })
  },
} satisfies ExportedHandler<Env>
