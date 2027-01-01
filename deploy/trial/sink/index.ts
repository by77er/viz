/**
 * viz-<stage>-sink: a webhook receiver for a stage. It is where the notifier's requests go in a
 * trial (deploy/README.md, "Trial 2") and in the end-to-end suites (e2e/README.md, `--sink`). It
 * records what arrives, so that a test can check content and measure latency, and it misbehaves
 * when asked to, so that a test can see what the notifier does about it.
 *
 *   POST /hook/<SINK_TOKEN>[/<tag>][?status=500][&slow=12000][&from=<unix ms>][&until=<unix ms>][&times=1][&to=<tag>]
 *        records the request under the tag and answers 204. With `status` or `slow` it misbehaves:
 *        waits `slow` ms, then answers `status` (204 when absent). `from` and `until` bound that in
 *        time (a receiver that goes down and comes back); `times` limits it to the first n requests
 *        that carry the same Idempotency-Key (a receiver that fails once). With `to`, a 3xx points to
 *        this receiver under that tag, so that a test can see who follows. Refused requests are
 *        recorded too: `answered` says what each one got.
 *   GET  /received[?tag=<tag>]
 *        the records of one tag, oldest first (Authorization: Bearer <SINK_TOKEN>).
 *
 * `receivedAt` is this Worker's clock when the request arrived. `signatureValid` is the
 * receiver's check of `X-Viz-Signature` with the shared secret (HMAC-SHA256 over
 * "<t>.<Idempotency-Key>.<body>", ruler/src/signature.ts), so the secret is used here and never
 * stored or returned. Each tag is one Durable Object, so a record can be read as soon as it was
 * made; they are deleted a day after the tag's first. Nothing is accepted after EXPIRES_AT (410),
 * so the receiver stops by itself.
 */
import { DurableObject } from 'cloudflare:workers'

interface Env {
  RECEIVED: DurableObjectNamespace<Received>
  SINK_TOKEN: string
  SINK_SECRET: string
  EXPIRES_AT: string
}

interface SinkRecord {
  receivedAt: number
  idempotencyKey: string | null
  signature: string | null
  signatureValid: boolean
  contentType: string | null
  userAgent: string | null
  answered: number
  body: string
}

const KEEP_MS = 86_400_000

/** The requests of one tag, in the order they arrived. */
export class Received extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    ctx.storage.sql.exec('CREATE TABLE IF NOT EXISTS received (n INTEGER PRIMARY KEY, idem TEXT, record TEXT NOT NULL)')
  }

  /** Stores the request; `wrong` applies to the first `times` requests with its Idempotency-Key. Says what to answer. */
  async add(r: Omit<SinkRecord, 'answered'>, wrong: { status: number; times: number } | null): Promise<{ status: number; misbehave: boolean }> {
    const sql = this.ctx.storage.sql
    const before = sql.exec<{ n: number }>('SELECT COUNT(*) AS n FROM received WHERE idem IS ?', r.idempotencyKey).one().n
    const misbehave = wrong !== null && before < wrong.times
    const status = misbehave ? wrong.status : 204
    sql.exec('INSERT INTO received (idem, record) VALUES (?, ?)', r.idempotencyKey, JSON.stringify({ ...r, answered: status } satisfies SinkRecord))
    if ((await this.ctx.storage.getAlarm()) === null) await this.ctx.storage.setAlarm(Date.now() + KEEP_MS)
    return { status, misbehave }
  }

  async list(): Promise<string[]> {
    return this.ctx.storage.sql.exec<{ record: string }>('SELECT record FROM received ORDER BY n').toArray().map((r) => r.record)
  }

  async alarm(): Promise<void> {
    this.ctx.storage.sql.exec('DELETE FROM received')
  }
}

const enc = new TextEncoder()
const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('')

function same(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let d = 0
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return d === 0
}

async function signatureValid(secret: string, header: string | null, key: string, body: string, now: number): Promise<boolean> {
  const m = header === null ? null : /^t=(\d+),v1=([0-9a-f]{64})$/.exec(header)
  if (!m) return false
  const t = Number(m[1])
  if (Math.abs(now - t * 1000) > 5 * 60_000) return false
  const k = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  return same(hex(await crypto.subtle.sign('HMAC', k, enc.encode(`${t}.${key}.${body}`))), m[2]!)
}

/** What the URL asks the receiver to do wrong at `now`, or null when it should work. */
function misbehaviour(q: URLSearchParams, now: number): { status: number; slowMs: number; times: number } | null {
  const num = (name: string, otherwise: number) => (/^\d{1,15}$/.test(q.get(name) ?? '') ? Number(q.get(name)) : otherwise)
  const status = num('status', 204)
  const slowMs = Math.min(num('slow', 0), 60_000)
  if ((status === 204 && slowMs === 0) || status < 200 || status > 599 || now < num('from', 0) || now >= num('until', Infinity)) return null
  return { status, slowMs, times: num('times', Infinity) }
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const receivedAt = Date.now()
    const url = new URL(req.url)
    if (receivedAt >= Date.parse(env.EXPIRES_AT)) return new Response('this trial receiver has expired\n', { status: 410 })
    const log = (tag: string) => env.RECEIVED.get(env.RECEIVED.idFromName(tag))
    const hook = /^\/hook\/([^/]+)(?:\/([A-Za-z0-9._-]{1,64}))?$/.exec(url.pathname)
    if (req.method === 'POST' && hook) {
      if (!same(hook[1]!, env.SINK_TOKEN)) return new Response('not found\n', { status: 404 })
      const body = await req.text()
      const idempotencyKey = req.headers.get('Idempotency-Key')
      const signature = req.headers.get('X-Viz-Signature')
      const wrong = misbehaviour(url.searchParams, receivedAt)
      const { status, misbehave } = await log(hook[2] ?? '').add({
        receivedAt,
        idempotencyKey,
        signature,
        signatureValid: await signatureValid(env.SINK_SECRET, signature, idempotencyKey ?? '', body, receivedAt),
        contentType: req.headers.get('Content-Type'),
        userAgent: req.headers.get('User-Agent'),
        body,
      }, wrong)
      if (misbehave && wrong!.slowMs > 0) await scheduler.wait(wrong!.slowMs)
      const to = /^[A-Za-z0-9._-]{1,64}$/.exec(url.searchParams.get('to') ?? '')?.[0]
      return new Response(null, { status, headers: to && status >= 300 && status < 400 ? { Location: `${url.origin}/hook/${hook[1]}/${to}` } : {} })
    }
    if (req.method === 'GET' && url.pathname === '/received') {
      if (!same(req.headers.get('Authorization') ?? '', `Bearer ${env.SINK_TOKEN}`)) return new Response('unauthorized\n', { status: 401 })
      const records = await log(url.searchParams.get('tag') ?? '').list()
      return new Response(`[${records.join(',')}]`, { headers: { 'Content-Type': 'application/json' } })
    }
    return new Response('not found\n', { status: 404 })
  },
} satisfies ExportedHandler<Env>
