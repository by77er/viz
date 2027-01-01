/**
 * viz-demo-receiver: stands in for the shop's chat service on a stage, so that the monitors'
 * notifications are really sent, answered and written into their history. It answers a POST to one
 * of the on-call channels (src/catalog.ts `notifier`) with 200 and keeps nothing of it: no storage,
 * no log, no secret. Everything else, and everything at or after EXPIRES_AT, is 404.
 */
import { notifier } from './catalog.ts'
import { expired } from './feeder.ts'

export interface Env {
  /** ISO time after which every request is 404; a missing or unreadable value counts as past. */
  EXPIRES_AT: string
}

const CHANNELS = new Set(notifier('').receivers.map((r) => `/${r.name}`))

export async function receive(req: Request, env: Env, now: number): Promise<Response> {
  await req.body?.cancel()
  if (req.method !== 'POST' || !CHANNELS.has(new URL(req.url).pathname) || expired(now, env.EXPIRES_AT)) return new Response('not found\n', { status: 404 })
  return new Response('ok')
}

export default { fetch: (req, env) => receive(req, env, Date.now()) } satisfies ExportedHandler<Env>
