// viz-s10-load-client: the S10 trial's load Worker. Each client is its own Durable Object
// (`Client`) that sends requests to the stage's gateway through a service binding (`GATEWAY` →
// viz-s10-gateway), one after another, and reports what it saw. The driver (../driver.mjs) only
// starts operations and collects results; nothing it sends reaches the system under test.
//
// Every route needs the `x-key` header (LOAD_KEY, a secret generated at deploy time and set with
// `wrangler secret put` on stdin). The tenants' API keys are the secret TENANT_KEYS (JSON
// `{tenant: key}`), never returned. Nothing runs on a timer: no alarm, no cron. After DEADLINE
// (a var, at most 3 hours after deploy) every request is refused.
import { DurableObject } from 'cloudflare:workers'
import snappy from 'snappyjs'
import * as B from './bodies.mjs'

const json = (v, status = 200) => new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json' } })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const enc = new TextEncoder()
const dec = new TextDecoder()

/**
 * The row count a Parquet file's footer states (FileMetaData field 3, `num_rows`), read with two
 * range reads; null if the object is not there. Thrift compact protocol, skipping what precedes it.
 */
async function footerRows_(bucket, key) {
  const tail = await bucket.get(key, { range: { suffix: 8 } })
  if (!tail) return null
  const t = new Uint8Array(await tail.arrayBuffer())
  if (dec.decode(t.subarray(4)) !== 'PAR1') throw new Error(`${key}: not Parquet`)
  const len = new DataView(t.buffer, t.byteOffset).getUint32(0, true)
  const meta = await bucket.get(key, { range: { offset: tail.size - 8 - len, length: len } })
  const b = new Uint8Array(await meta.arrayBuffer())
  let i = 0
  const varint = () => { let r = 0n, s = 0n; for (;;) { const x = b[i++]; r |= BigInt(x & 0x7f) << s; if (!(x & 0x80)) return r; s += 7n } }
  const zz = (v) => (v >> 1n) ^ -(v & 1n)
  const skip = (type) => {
    switch (type) {
      case 1: case 2: return
      case 3: i++; return
      case 4: case 5: case 6: varint(); return
      case 7: i += 8; return
      case 8: { const n = Number(varint()); i += n; return }
      case 9: case 10: {
        const h = b[i++]
        const n = (h >> 4) === 15 ? Number(varint()) : h >> 4
        const et = h & 15
        for (let k = 0; k < n; k++) et === 1 || et === 2 ? i++ : skip(et)
        return
      }
      case 11: {
        const n = Number(varint())
        if (n === 0) return
        const kv = b[i++]
        for (let k = 0; k < n; k++) { skip(kv >> 4); skip(kv & 15) }
        return
      }
      case 12: { let last = 0; for (;;) { const h = b[i++]; if (h === 0) return; const d = h >> 4; last = d ? last + d : Number(zz(varint())); skip(h & 15) } }
      default: throw new Error(`${key}: thrift type ${type}`)
    }
  }
  let field = 0
  for (;;) {
    const h = b[i++]
    if (h === 0) throw new Error(`${key}: no num_rows`)
    const d = h >> 4
    field = d ? field + d : Number(zz(varint()))
    if (field === 3 && (h & 15) === 6) return Number(zz(varint()))
    skip(h & 15)
  }
}

async function sameSecret(a, b) {
  const [x, y] = await Promise.all([a, b].map((s) => crypto.subtle.digest('SHA-256', enc.encode(s))))
  return crypto.subtle.timingSafeEqual(x, y)
}

export default {
  async fetch(req, env) {
    if (!(Date.now() < Date.parse(env.DEADLINE))) return json({ error: `past the deadline ${env.DEADLINE}` }, 410)
    if (!env.LOAD_KEY || !(await sameSecret(req.headers.get('x-key') ?? '', env.LOAD_KEY))) return new Response('not found', { status: 404 })
    if (req.method !== 'POST') return new Response('method not allowed', { status: 405 })
    const text = await req.text()
    let op
    try {
      op = JSON.parse(text)
    } catch {
      return json({ error: 'body is not JSON' }, 400)
    }
    // S18's floor counterfactual (re-check of D82, N-1): read or configure the stage's own shards
    // through a binding to its ingest Worker's Shard class (`SHARD`, only when the driver deployed
    // with SPIKE_SHARD_BINDING=1). `configure` takes `reclaimMinAgeMs` and `retainRecordedMs`.
    // S19: the tenant's ledger's log status (`LEDGER`, deployed with the same flag).
    if (op.op === 'ledger') {
      if (!env.LEDGER) return json({ error: 'no LEDGER binding' }, 400)
      if (typeof op.tenant !== 'string' || op.tenant.length > 64) return json({ error: 'tenant' }, 400)
      const stub = env.LEDGER.get(env.LEDGER.idFromName(op.tenant))
      // S19 fix pass (review of D90, M-3): time the flush's watermark read, `plan` over an empty
      // range, `repeat` times one after another, for a range given as [minTs, maxTs].
      if (op.timePlan) {
        const { minTs, maxTs } = op.timePlan
        const repeat = op.repeat ?? 50
        if (!Number.isSafeInteger(minTs) || !Number.isSafeInteger(maxTs) || !Number.isSafeInteger(repeat) || repeat < 1 || repeat > 500) return json({ error: 'timePlan: {minTs, maxTs}; repeat 1 to 500' }, 400)
        const ms = []
        let files = 0
        for (let i = 0; i < repeat; i++) {
          const t = performance.now()
          const p = await stub.plan({ table: 'metric_series', minTs, maxTs })
          ms.push(performance.now() - t)
          files = p.files.length
        }
        return json({ minTs, maxTs, repeat, files, ms })
      }
      // S19 fix pass (M-4): what the ledger lists of a table now, and, with `footers` and the stage's
      // bucket bound (LAKE), the rows each live file's Parquet footer says it holds.
      if (op.table) {
        if (typeof op.table !== 'string' || op.table.length > 32) return json({ error: 'table' }, 400)
        const p = await stub.plan({ table: op.table, minTs: 0, maxTs: Number.MAX_SAFE_INTEGER })
        const out = { table: op.table, version: p.version, files: p.files.length, ledgerRows: p.files.reduce((a, f) => a + f.rows, 0), bytes: p.files.reduce((a, f) => a + f.bytes, 0), byLevel: {} }
        for (const f of p.files) out.byLevel[f.level] = (out.byLevel[f.level] ?? 0) + 1
        if (op.footers) {
          if (!env.LAKE) return json({ error: 'no LAKE binding' }, 400)
          let footerRows = 0
          const mismatch = []
          const missing = []
          const queue = [...p.files]
          // Five at a time: under the six connections a request may hold (AGENTS.md).
          await Promise.all(Array.from({ length: 5 }, async () => {
            for (let f = queue.shift(); f; f = queue.shift()) {
              const n = await footerRows_(env.LAKE, f.key)
              if (n === null) { missing.push(f.key); continue }
              footerRows += n
              if (n !== f.rows) mismatch.push({ key: f.key, ledger: f.rows, footer: n })
            }
          }))
          Object.assign(out, { footerRows, missing: missing.length, mismatch: mismatch.slice(0, 20), mismatches: mismatch.length })
        }
        return json(out)
      }
      return json({ outbox: await stub.outboxDepth(), status: await stub.logStatus() })
    }
    if (op.op === 'shards') {
      if (!env.SHARD) return json({ error: 'no SHARD binding' }, 400)
      if (!Array.isArray(op.names) || op.names.length > 16 || !op.names.every((n) => typeof n === 'string' && n.length < 200)) return json({ error: 'names: up to 16 shard names' }, 400)
      const out = {}
      for (const name of op.names) {
        const stub = env.SHARD.get(env.SHARD.idFromName(name))
        if (op.call === 'configure') {
          // S19 also sets `retainRecordedMs` (0 to 60,000): its counterfactual of the reclaim.
          const set = {}
          for (const k of ['reclaimMinAgeMs', 'retainRecordedMs']) {
            if (op[k] === undefined) continue
            if (!Number.isSafeInteger(op[k]) || op[k] < 0 || op[k] > 60_000) return json({ error: `${k}: 0 to 60000` }, 400)
            set[k] = op[k]
          }
          if (Object.keys(set).length === 0) return json({ error: 'reclaimMinAgeMs or retainRecordedMs' }, 400)
          const cfg = await stub.configure(set)
          out[name] = { reclaimMinAgeMs: cfg.reclaimMinAgeMs, retainRecordedMs: cfg.retainRecordedMs }
        } else if (op.call === 'stats') out[name] = { stats: await stub.stats(), tenant: op.tenant ? await stub.describe(op.tenant) : undefined }
        // S19 fix pass: seal the tenant's open segment now, so it flushes without waiting for its age.
        else if (op.call === 'seal' && typeof op.tenant === 'string') {
          const seg = await stub.seal(op.tenant)
          out[name] = seg ? { seqLo: seg.seqLo, seqHi: seg.seqHi } : null
        } else return json({ error: 'call: configure, stats or seal' }, 400)
      }
      return json(out)
    }
    if (typeof op.client !== 'string' || op.client.length > 64) return json({ error: 'client: a name' }, 400)
    const stub = env.CLIENT.get(env.CLIENT.idFromName(op.client))
    return stub.fetch('https://client/', { method: 'POST', body: text })
  },
}

async function gzip(bytes) {
  return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer())
}
async function gunzip(bytes) {
  return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer())
}
const b64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0))

/** OTLP partial_success from a protobuf answer: { rejected, message }, or null. */
function partialProto(bytes) {
  let p = 0
  const varint = () => {
    let v = 0
    let m = 1
    for (;;) {
      const b = bytes[p++]
      v += (b & 0x7f) * m
      m *= 128
      if (b < 0x80) return v
    }
  }
  const out = { rejected: 0, message: '' }
  while (p < bytes.length) {
    const tag = varint()
    if (tag !== 0x0a) return null
    const end = varint() + p
    while (p < end) {
      const t = varint()
      if (t === 0x08) out.rejected = varint()
      else if (t === 0x12) {
        const n = varint()
        out.message = dec.decode(bytes.subarray(p, p + n))
        p += n
      } else return out
    }
  }
  return out
}

const VIZ_HEADERS = /^x-viz-/i
const pick = (h) => Object.fromEntries([...h].filter(([k]) => VIZ_HEADERS.test(k) || k === 'retry-after' || k === 'content-type'))

export class Client extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env)
    this.resources = null
  }

  key(tenant) {
    const k = JSON.parse(this.env.TENANT_KEYS)[tenant]
    if (!k) throw new Error(`no key for tenant ${tenant}`)
    return k
  }

  /** One request through the gateway; the answer read whole. */
  async send(tenant, method, path, headers = {}, body = undefined) {
    const t0 = Date.now()
    const res = await this.env.GATEWAY.fetch(`https://gateway${path}`, { method, headers: { Authorization: `Bearer ${this.key(tenant)}`, 'User-Agent': 'viz-s10-load', ...headers }, body })
    const bytes = new Uint8Array(await res.arrayBuffer())
    const t1 = Date.now()
    return { status: res.status, ms: t1 - t0, at: t1, headers: pick(res.headers), bytes }
  }

  async fetch(req) {
    const op = await req.json()
    const deadline = Date.parse(this.env.DEADLINE)
    try {
      if (op.op === 'ingest') return json(await this.ingest(op, deadline))
      if (op.op === 'markers') return json(await this.markers(op, deadline))
      if (op.op === 'query') return json(await this.query(op, deadline))
      if (op.op === 'raw') return json(await this.raw(op))
      if (op.op === 'rw') return json(await this.rw(op))
      return json({ error: `unknown op ${op.op}` }, 400)
    } catch (e) {
      return json({ error: String(e && e.stack ? e.stack : e).slice(0, 2000) }, 500)
    }
  }

  /** The body of request `i` of an ingest op: { path, headers, body, items, info }. */
  async body(op, i) {
    const p = op.params ?? {}
    const seed = (op.seed ?? 1) + i
    // `uniq`: the exact LCG, so every span and record is new (bodies.mjs's own cycles early).
    const rng = (x) => (op.uniq ? B.lcg32(x) : B.lcg(x))
    const nowNs = BigInt(Date.now()) * 1_000_000n
    const t0Ns = p.t0Ms !== undefined ? BigInt(p.t0Ms) * 1_000_000n : nowNs
    const per = p.per ?? 0
    const from = (p.from ?? 0) + i * per
    const gz = async (text) => ({ body: await gzip(typeof text === 'string' ? enc.encode(text) : text), ce: 'gzip' })
    switch (op.gen) {
      case 'traces':
      case 'tracesJson': {
        // `params.t0Ms` (S18's closed-day run): request i ends its spans at t0 + i seconds.
        const t = B.realisticTraces(rng(seed), p.t0Ms !== undefined ? t0Ns + BigInt(i) * 1_000_000_000n : nowNs)
        const first = t.resource_spans[0].scope_spans[0].spans[0]
        const info = { traceId: [...first.trace_id].map((x) => x.toString(16).padStart(2, '0')).join(''), startNs: String(first.start_time_unix_nano) }
        const json = op.gen === 'tracesJson'
        const { body, ce } = await gz(json ? B.tracesJson(t) : B.tracesProto(t))
        return { path: '/v1/traces', headers: { 'Content-Type': json ? 'application/json' : 'application/x-protobuf', 'Content-Encoding': ce }, body, items: 8200, info }
      }
      case 'logs':
      case 'logsJson': {
        // `params.t0Ms` (S19's logs compaction): request i's records lie in the minute before t0 + i seconds.
        const l = B.realisticLogs(rng(seed), p.t0Ms !== undefined ? t0Ns + BigInt(i) * 1_000_000_000n : nowNs)
        const json = op.gen === 'logsJson'
        const { body, ce } = await gz(json ? B.logsJson(l) : B.logsProto(l))
        return { path: '/v1/logs', headers: { 'Content-Type': json ? 'application/json' : 'application/x-protobuf', 'Content-Encoding': ce }, body, items: 8200 }
      }
      case 'loki': {
        const k = B.realisticLoki(rng(seed), nowNs)
        return { path: '/loki/api/v1/push', headers: { 'Content-Type': 'application/x-protobuf', 'Content-Encoding': 'snappy' }, body: snappy.compress(B.lokiProto(k)), items: 8200 }
      }
      case 'lokiJson': {
        const k = B.realisticLoki(rng(seed), nowNs)
        const { body, ce } = await gz(B.lokiJson(k))
        return { path: '/loki/api/v1/push', headers: { 'Content-Type': 'application/json', 'Content-Encoding': ce }, body, items: 8200 }
      }
      case 'richSpans': {
        this.resources ??= B.richResources()
        const { body, ce } = await gz(B.richSpansJson(this.resources, from, per, t0Ns, { fat: Boolean(p.fat), idBase: p.idBase ?? 0 }))
        return { path: '/v1/traces', headers: { 'Content-Type': 'application/json', 'Content-Encoding': ce }, body, items: per }
      }
      case 'richLogs': {
        const { body, ce } = await gz(B.richLogsJson(from, per, t0Ns, seed))
        return { path: '/loki/api/v1/push', headers: { 'Content-Type': 'application/json', 'Content-Encoding': ce }, body, items: per }
      }
      case 'fatSpans': {
        const { body, ce } = await gz(B.fatSpansJson(from, per, t0Ns))
        return { path: '/v1/traces', headers: { 'Content-Type': 'application/json', 'Content-Encoding': ce }, body, items: per }
      }
      case 'fatLogs': {
        const { body, ce } = await gz(B.fatLogsJson(p.job ?? 'a', from, per, t0Ns))
        return { path: '/loki/api/v1/push', headers: { 'Content-Type': 'application/json', 'Content-Encoding': ce }, body, items: per }
      }
    }
    throw new Error(`unknown generator ${op.gen}`)
  }

  /**
   * `requests` requests of generator `gen`, one after another; a 429 or 503 is retried with the
   * same body after its Retry-After (at most `retryCapMs`), up to `attempts` attempts, as a sender
   * would. Stops starting requests after `maxMs`.
   */
  async ingest(op, deadline) {
    const started = Date.now()
    const out = []
    for (let i = 0; i < (op.requests ?? 1); i++) {
      if (Date.now() > deadline || Date.now() - started > (op.maxMs ?? 120_000)) break
      const b = await this.body(op, i)
      const rec = { i, path: b.path, items: b.items, wireBytes: b.body.byteLength, info: b.info, attempts: [] }
      for (let a = 0; a < (op.attempts ?? 8); a++) {
        const r = await this.send(op.tenant, 'POST', b.path, b.headers, b.body)
        const att = { status: r.status, ms: r.ms, at: r.at, retryAfter: r.headers['retry-after'] ?? null }
        const ct = r.headers['content-type'] ?? ''
        if (r.bytes.length) {
          if (ct.includes('protobuf')) att.partial = partialProto(r.bytes)
          else att.text = dec.decode(r.bytes.subarray(0, 600))
        }
        rec.attempts.push(att)
        if ((r.status === 429 || r.status === 503) && a + 1 < (op.attempts ?? 8) && Date.now() < deadline) {
          await sleep(Math.min((Number(r.headers['retry-after']) || 1) * 1000, op.retryCapMs ?? 2000))
          continue
        }
        break
      }
      const last = rec.attempts[rec.attempts.length - 1]
      rec.status = last.status
      rec.ackMs = last.ms
      rec.ackAt = last.at
      out.push(rec)
      if (op.pauseMs) await sleep(op.pauseMs)
    }
    return { client: op.client, gen: op.gen, tenant: op.tenant, started, ended: Date.now(), records: out }
  }

  /** Acknowledgement → queryable: post one marker, then ask for it every `pollMs` until it is answered. */
  async markers(op, deadline) {
    const out = []
    for (let k = 0; k < (op.count ?? 1); k++) {
      if (Date.now() > deadline) break
      const tag = `${op.tag ?? 'm'}-${k}`
      let post
      let ask
      let id
      if (op.kind === 'trace') {
        const m = B.markerTrace(Date.now(), tag)
        id = m.traceId
        post = () => this.send(op.tenant, 'POST', '/v1/traces', { 'Content-Type': 'application/json' }, m.body)
        ask = () => this.send(op.tenant, 'GET', `/api/traces/${m.traceId}`)
      } else {
        const m = B.markerLine(Date.now(), tag)
        id = m.token
        post = () => this.send(op.tenant, 'POST', '/loki/api/v1/push', { 'Content-Type': 'application/json' }, m.body)
        const ns = BigInt(Date.now()) * 1_000_000n
        const q = new URLSearchParams({ query: `{job="marker"} |= "${m.token}"`, start: String(ns - 120_000_000_000n), end: String(ns + 120_000_000_000n), limit: '10', direction: 'backward' })
        ask = () => this.send(op.tenant, 'GET', `/loki/api/v1/query_range?${q}`)
      }
      const p = await post()
      const rec = { kind: op.kind, id, ackStatus: p.status, ackMs: p.ms, ackAt: p.at, polls: 0 }
      if (p.status >= 300) {
        rec.error = dec.decode(p.bytes.subarray(0, 300))
        out.push(rec)
        continue
      }
      for (;;) {
        const r = await ask()
        rec.polls++
        const text = dec.decode(r.bytes)
        const found = r.status === 200 && (op.kind === 'trace' ? text.includes('marker-child') && text.includes('marker-root') : text.includes(id))
        if (found) {
          rec.queryableMs = r.at - p.at
          rec.lastQueryMs = r.ms
          rec.headers = r.headers
          break
        }
        rec.lastStatus = r.status
        if (r.at - p.at > (op.timeoutMs ?? 30_000)) {
          rec.timedOut = true
          rec.lastText = text.slice(0, 300)
          break
        }
        await sleep(op.pollMs ?? 100)
      }
      out.push(rec)
      if (op.pauseMs) await sleep(op.pauseMs)
    }
    return { client: op.client, tenant: op.tenant, records: out }
  }

  /** GET (or POST) `path` `repeat` times; status, time, the X-Viz-* headers, the start of the body. */
  async query(op, deadline) {
    const out = []
    const started = Date.now()
    for (let r = 0; r < (op.repeat ?? 1); r++) {
      if (Date.now() > deadline || Date.now() - started > (op.maxMs ?? 600_000)) break
      // S19: `{startS}`/`{endS}` (seconds) and `{startNs}`/`{endNs}` in the path are the window
      // `op.window` = [fromMs, toMs] relative to now (e.g. [-3000, -1000]), filled in per request.
      let path = op.path
      if (Array.isArray(op.window)) {
        const now = Date.now()
        const [a, b] = op.window.map((d) => now + d)
        path = path.replaceAll('{startS}', String(Math.floor(a / 1000))).replaceAll('{endS}', String(Math.ceil(b / 1000))).replaceAll('{startNs}', `${a}000000`).replaceAll('{endNs}', `${b}000000`)
      }
      const x = await this.send(op.tenant, op.method ?? 'GET', path, op.headers ?? {}, op.body)
      out.push({ status: x.status, ms: x.ms, at: x.at, headers: x.headers, bodyBytes: x.bytes.length, body: dec.decode(x.bytes.subarray(0, op.keep ?? 400)) })
      if (op.pauseMs) await sleep(op.pauseMs)
    }
    return { client: op.client, tenant: op.tenant, path: op.path, records: out }
  }

  /** One request with a body the driver sent (base64; `gunzip`: it was sent gzipped and goes out raw). */
  async raw(op) {
    let body = op.bodyB64 !== undefined ? b64(op.bodyB64) : undefined
    if (body && op.gunzip) body = await gunzip(body)
    const x = await this.send(op.tenant, op.method ?? 'POST', op.path, op.headers ?? {}, body)
    const ct = x.headers['content-type'] ?? ''
    return { client: op.client, status: x.status, ms: x.ms, headers: x.headers, sentBytes: body?.byteLength ?? 0, partial: ct.includes('protobuf') && x.bytes.length ? partialProto(x.bytes) : null, text: ct.includes('protobuf') ? null : dec.decode(x.bytes.subarray(0, 600)) }
  }

  /** Remote Write: `series` series of one sample each (value = series index), metric `name`, label run. */
  async rw(op) {
    const now = Date.now()
    const series = Array.from({ length: op.series ?? 4 }, (_, i) => ({ labels: { __name__: op.name, run: op.run, s: String(i) }, samples: [[now, i]] }))
    const body = snappy.compress(B.remoteWrite(series))
    const x = await this.send(op.tenant, 'POST', '/api/v1/write', { 'Content-Type': 'application/x-protobuf', 'Content-Encoding': 'snappy', 'X-Prometheus-Remote-Write-Version': '0.1.0' }, body)
    return { client: op.client, status: x.status, ms: x.ms, at: now, text: dec.decode(x.bytes.subarray(0, 300)) }
  }
}
