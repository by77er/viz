// viz-s34-calls, for spike S34: do calls to Durable Objects count toward the six connections that an invocation
// may have in flight, and do several calls into one object share its six? No route, no cron, no alarm; writes
// only to its own bucket. Every request needs the PROBE_KEY secret (x-key) and is refused after DEADLINE.
//
// POST / with { from: 'object' | 'worker', kind: 'rpc' | 'fetch' | 'put' | 'none', n, ms }
//   starts n calls at once, and a tenth of a second later reads one missing key from R2. Answers how long that read
//   took, and when each call ended, in ms from the start. `rpc` and `fetch`: to n objects that answer after `ms`.
//   `put`: n small objects written to R2, which count toward the six for certain (S5).
// POST / with { share: k, n, kind: 'put' | 'get' }
//   k calls at once into one object, each writing n small objects to R2 at once, or reading n of 64 KiB: how long each took.
// POST / with { empty: true }: deletes what the bucket holds, so that it can be deleted.
import { DurableObject } from 'cloudflare:workers'

const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const wait = (ms) => new Promise((r) => setTimeout(r, ms))

export class Sleeper extends DurableObject {
  async sleep(ms) {
    await wait(ms)
    return 'ok'
  }

  async fetch(req) {
    await wait(Number(new URL(req.url).searchParams.get('ms')))
    return new Response('ok')
  }
}

/** n calls at once and one read beside them, in the invocation that runs this. */
async function beside(env, { kind, n, ms }) {
  const stubs = Array.from({ length: kind === 'none' ? 0 : n }, (_, i) => env.SLEEPER.get(env.SLEEPER.idFromName(`sleeper-${i}`)))
  // The objects run before the clock starts.
  if (kind !== 'put') for (let i = 0; i < stubs.length; i += 6) await Promise.all(stubs.slice(i, i + 6).map((s) => s.sleep(0)))
  const t0 = Date.now()
  const ended = stubs.map(async (s, i) => {
    if (kind === 'rpc') await s.sleep(ms)
    else if (kind === 'fetch') await (await s.fetch(`https://object/?ms=${ms}`)).text()
    else await env.BUCKET.put(`put-${i}`, 'x'.repeat(1024))
    return Date.now() - t0
  })
  await wait(100)
  const t1 = Date.now()
  await env.BUCKET.head('nothing')
  const read = Date.now() - t1
  return { read, ended: (await Promise.all(ended)).sort((a, b) => a - b) }
}

export class Caller extends DurableObject {
  beside(o) {
    return beside(this.env, o)
  }

  /** The objects that `gets` reads, each call its own. */
  async prepare(calls, n) {
    for (let c = 0; c < calls; c++) await Promise.all(Array.from({ length: n }, (_, i) => this.env.BUCKET.put(`read-${c}-${i}`, new Uint8Array(65_536))))
  }

  async puts(call, n) {
    const t0 = Date.now()
    await Promise.all(Array.from({ length: n }, (_, i) => this.env.BUCKET.put(`share-${call}-${i}`, 'x'.repeat(1024))))
    return Date.now() - t0
  }

  async gets(call, n) {
    const t0 = Date.now()
    await Promise.all(Array.from({ length: n }, async (_, i) => (await this.env.BUCKET.get(`read-${call}-${i}`)).arrayBuffer()))
    return Date.now() - t0
  }
}

function same(a, b) {
  const x = new TextEncoder().encode(a ?? '')
  const y = new TextEncoder().encode(b ?? '')
  if (x.length !== y.length || x.length === 0) return false
  let d = 0
  for (let i = 0; i < x.length; i++) d |= x[i] ^ y[i]
  return d === 0
}

export default {
  async fetch(req, env) {
    if (!(Date.parse(env.DEADLINE) > Date.now())) return json(410, { error: 'past the deadline' })
    if (req.method !== 'POST' || !same(req.headers.get('x-key'), env.PROBE_KEY)) return json(404, { error: 'not found' })
    const o = await req.json()
    if (o.empty) {
      const { objects, truncated } = await env.BUCKET.list({ limit: 1000 })
      if (objects.length) await env.BUCKET.delete(objects.map((x) => x.key))
      return json(200, { deleted: objects.length, truncated })
    }
    const whole = (x, max) => Number.isInteger(x) && x >= 0 && x <= max
    if (!whole(o.n, 64) || !whole(o.ms ?? 0, 5_000) || !whole(o.share ?? 0, 16)) return json(400, { error: 'n at most 64, ms at most 5000, share at most 16' })
    const caller = env.CALLER.get(env.CALLER.idFromName('caller'))
    try {
      if (o.share) {
        if (o.kind === 'get') await caller.prepare(o.share, o.n)
        else await caller.puts('warm', 1)
        const t0 = Date.now()
        const took = await Promise.all(Array.from({ length: o.share }, (_, i) => (o.kind === 'get' ? caller.gets(i, o.n) : caller.puts(i, o.n))))
        return json(200, { took: took.sort((a, b) => a - b), all: Date.now() - t0 })
      }
      return json(200, o.from === 'worker' ? await beside(env, o) : await caller.beside(o))
    } catch (e) {
      return json(500, { error: String(e?.message ?? e).slice(0, 300) })
    }
  },
}
