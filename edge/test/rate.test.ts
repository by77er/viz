/**
 * Per-tenant ingest byte rate of spans and logs (D85; contracts/BATCH.md "Ingest byte rate"):
 * `limits:<tenant>`'s `trace_ingest_bytes_per_second` and `log_ingest_bytes_per_second` reach
 * the tenant's span and log shards as their share; a request over it is answered 429 with
 * `Retry-After`, naming the limit, and nothing of it is stored; the tenant is the credential's,
 * the limit applies to its signal only, and a record edge cannot use refuses that signal (503).
 */
import { env } from 'cloudflare:workers'
import { afterEach, describe, expect, it } from 'vitest'
import { type PoolMap, slotFor } from '../../shard/src/pool'
import { Shard } from '../../shard/src/shard'
import { clearCaches } from '../src/index'
import { ingestRate } from '../src/route'
import { makeKey, newTenant, postWrite, setPool } from './helpers'
import { type ResourceM, logsProto, lokiProto, postSignal, signalPool, storedBatches, tracesProto } from './otelhelpers'

afterEach(() => clearCaches())

const NOW = BigInt(Date.now()) * 1_000_000n
const id = (n: number, len: number): Uint8Array => {
  const b = new Uint8Array(len)
  new DataView(b.buffer).setUint32(0, n + 1)
  b[len - 1] = 9
  return b
}

/** A tenant on `pool` (its own unless given) of `slots` slots, with `limits` as its record. */
async function tenant(limits: Record<string, unknown> | string | null, slots = 2, pool?: string) {
  const t = newTenant('rate')
  const key = await makeKey(t)
  const map: PoolMap = { pool: pool ?? `rate/${t}`, slots, spread: slots, epoch: 1 }
  await setPool(t, map)
  if (limits !== null) await env.CONFIG.put(`limits:${t}`, typeof limits === 'string' ? limits : JSON.stringify(limits))
  clearCaches()
  return { tenant: t, key, map }
}

let seq = 0
/** OTLP traces of `services`, `perService` spans each. */
function traces(services: string[], perService = 5): Uint8Array<ArrayBuffer> {
  const rs: ResourceM[] = services.map((svc) => ({
    attrs: [['service.name', { s: svc }]],
    scopes: [{ name: 'lib', spans: Array.from({ length: perService }, () => {
      seq++
      return { traceId: id(seq, 16), spanId: id(seq, 8), name: 'op', start: NOW, end: NOW + 1000n, attrs: [['pad', { s: 'x'.repeat(100) }]] }
    }) }],
  }))
  return tracesProto(rs)
}
const otlpLogs = (svc: string, n = 5) => logsProto([{ attrs: [['service.name', { s: svc }]], scopes: [{ logs: Array.from({ length: n }, (_, i) => ({ time: NOW + BigInt(seq++), body: { s: `line ${i}` } })) }] }])
const loki = (job: string, n = 5) => lokiProto([{ labels: `{job="${job}"}`, entries: Array.from({ length: n }, (_, i) => ({ ts: NOW + BigInt(seq++), line: `line ${i} of ${job}` })) }])

/** Services whose spans (or logs) land on `slot` of `map` for `tenant`. */
function servicesOn(map: PoolMap, tenant: string, slot: number, n: number): string[] {
  const out: string[] = []
  for (let i = 0; out.length < n; i++) if (slotFor(map, tenant, `job=svc-${i}\u0000instance=`) === slot) out.push(`svc-${i}`)
  return out
}

const stored = async (map: PoolMap, t: string): Promise<number> => [...(await storedBatches(map, t)).values()].reduce((a, b) => a + b.length, 0)
const proto = 'application/x-protobuf'

describe('ingest byte rate of spans (D85)', () => {
  it('a tenant over its trace rate gets 429 with Retry-After, naming the limit and its share; nothing of the request is stored', async () => {
    // 1 byte a second: the first request is admitted below the allowance (an overdraft), the next is over.
    const t = await tenant({ trace_ingest_bytes_per_second: 1 })
    const spans = signalPool(t.map, 'traces')
    const svc = servicesOn(spans, t.tenant, 0, 1)
    expect((await postSignal('/v1/traces', t.key, traces(svc), proto)).status).toBe(200)
    const before = await stored(spans, t.tenant)
    const res = await postSignal('/v1/traces', t.key, traces(svc), proto)
    expect(res.status).toBe(429)
    // The first request's bytes (over a kilobyte) drain at 1 byte a second on its shard: longer than
    // the 15 minutes Retry-After may say, so it says 15 minutes and the message the whole wait
    // (second re-check m-11).
    expect(res.headers.get('Retry-After')).toBe('900')
    const text = new TextDecoder().decode(await res.arrayBuffer())
    expect(text).toContain('trace ingest rate limit reached: the limit is 1 bytes a second of spans per tenant (trace_ingest_bytes_per_second; 1 on each of its 2 span shards)')
    const over = Number(/over this limit for about (\d+) s more/.exec(text)?.[1])
    expect(over).toBeGreaterThan(900)
    expect(await stored(spans, t.tenant)).toBe(before)
    // The same body again: refused again (before or after decoding), never stored.
    expect((await postSignal('/v1/traces', t.key, traces(svc), proto)).status).toBe(429)
    expect(await stored(spans, t.tenant)).toBe(before)
  })

  it('a request of several batches over two shards, one of them over its share: 429, and neither shard stores its part (D77)', async () => {
    const t = await tenant({ trace_ingest_bytes_per_second: 1 })
    const spans = signalPool(t.map, 'traces')
    const on0 = servicesOn(spans, t.tenant, 0, 2)
    const on1 = servicesOn(spans, t.tenant, 1, 2)
    // Fill shard 1's window.
    expect((await postSignal('/v1/traces', t.key, traces(on1), proto)).status).toBe(200)
    const before = await storedBatches(spans, t.tenant)
    const res = await postSignal('/v1/traces', t.key, traces([...on0, ...on1]), proto)
    expect(res.status).toBe(429)
    const after = await storedBatches(spans, t.tenant)
    expect(after.get(0)?.length ?? 0).toBe(before.get(0)?.length ?? 0)
    expect(after.get(1)?.length ?? 0).toBe(before.get(1)?.length ?? 0)
  })

  it('passes each shard its share of the limit, rounded up, and nothing to a tenant without one or to metrics', async () => {
    const seen: { tenant: string; pool: string; rate: number | undefined }[] = []
    const p = Shard.prototype as unknown as { append: Shard['append'] }
    const real = p.append
    p.append = async function (this: Shard, req) {
      seen.push({ tenant: req.tenant, pool: (this as unknown as { ctx: DurableObjectState }).ctx.id.name ?? '', rate: req.bytesPerSecond })
      return real.call(this, req)
    }
    try {
      const a = await tenant({ trace_ingest_bytes_per_second: 1_000_001, log_ingest_bytes_per_second: 7 }, 4)
      const b = await tenant(null, 4)
      const spans = signalPool(a.map, 'traces')
      expect((await postSignal('/v1/traces', a.key, traces(servicesOn(spans, a.tenant, 0, 1)), proto)).status).toBe(200)
      expect((await postSignal('/v1/logs', a.key, otlpLogs('svc-x'), proto)).status).toBe(200)
      expect((await postSignal('/v1/traces', b.key, traces(['svc-1']), proto)).status).toBe(200)
      expect((await postWrite(a.key, [{ labels: [['__name__', 'up'], ['job', 'j']], samples: [{ ts: Date.now(), value: 1 }] }])).status).toBe(204)
      const of = (t: string, sig: string) => seen.filter((s) => s.tenant === t && s.pool.includes(`/${sig}/`)).map((s) => s.rate)
      expect(of(a.tenant, 'traces')).toEqual([250_001])
      expect(of(a.tenant, 'logs')).toEqual([2])
      expect(of(b.tenant, 'traces')).toEqual([undefined])
      expect(seen.filter((s) => s.tenant === a.tenant && !s.pool.includes('/traces/') && !s.pool.includes('/logs/')).map((s) => s.rate)).toEqual([undefined])
    } finally {
      p.append = real
    }
  })
})

describe('ingest byte rate of logs (D85)', () => {
  it('OTLP logs and Loki push share the tenant\'s log rate; the trace rate does not apply to logs, nor the log rate to spans', async () => {
    const t = await tenant({ log_ingest_bytes_per_second: 1 }, 1)
    expect((await postSignal('/v1/logs', t.key, otlpLogs('svc-a'), proto)).status).toBe(200)
    const res = await postSignal('/v1/logs', t.key, otlpLogs('svc-a'), proto)
    expect(res.status).toBe(429)
    expect(new TextDecoder().decode(await res.arrayBuffer())).toContain('log ingest rate limit reached: the limit is 1 bytes a second of log records per tenant (log_ingest_bytes_per_second; 1 on each of its 1 log shards)')
    const push = await postSignal('/loki/api/v1/push', t.key, loki('job-a'), proto)
    expect(push.status).toBe(429)
    expect(await push.text()).toContain('log ingest rate limit reached')
    expect(Number(push.headers.get('Retry-After'))).toBeGreaterThanOrEqual(1)
    // Spans of the same tenant are not limited by the log rate.
    for (let i = 0; i < 3; i++) expect((await postSignal('/v1/traces', t.key, traces(['svc-a']), proto)).status).toBe(200)
    const u = await tenant({ trace_ingest_bytes_per_second: 1 }, 1)
    for (let i = 0; i < 3; i++) expect((await postSignal('/loki/api/v1/push', u.key, loki('job-a'), proto)).status).toBe(204)
  })
})

describe('tenancy', () => {
  it('the limit is the credential\'s tenant\'s: another tenant on the same shards is not refused, and a tenant header changes nothing', async () => {
    const pool = `rate/shared-${Date.now().toString(36)}`
    const a = await tenant({ trace_ingest_bytes_per_second: 1 }, 1, pool)
    const b = await tenant({ trace_ingest_bytes_per_second: 1_000_000 }, 1, pool)
    expect((await postSignal('/v1/traces', a.key, traces(['svc-a']), proto)).status).toBe(200)
    expect((await postSignal('/v1/traces', a.key, traces(['svc-a']), proto)).status).toBe(429)
    // b writes to the very same shard object, under its own limit.
    for (let i = 0; i < 3; i++) expect((await postSignal('/v1/traces', b.key, traces(['svc-a']), proto)).status).toBe(200)
    // a naming b in a header is still a.
    expect((await postSignal('/v1/traces', a.key, traces(['svc-a']), proto, { headers: { 'X-Scope-OrgID': b.tenant } })).status).toBe(429)
    // b naming a is still b, and is not refused for a's bytes.
    expect((await postSignal('/v1/traces', b.key, traces(['svc-a']), proto, { headers: { 'X-Scope-OrgID': a.tenant } })).status).toBe(200)
  })
})

describe('the limits record', () => {
  it('a rate edge cannot use refuses that signal with 503 and Retry-After, never no limit; metrics and the other signal go on', async () => {
    for (const bad of [{ trace_ingest_bytes_per_second: 0 }, { trace_ingest_bytes_per_second: -5 }, { trace_ingest_bytes_per_second: 1.5 }, { trace_ingest_bytes_per_second: '100' }, { trace_ingest_bytes_per_second: null }]) {
      const t = await tenant(bad, 1)
      const res = await postSignal('/v1/traces', t.key, traces(['svc-a']), proto)
      expect(res.status, JSON.stringify(bad)).toBe(503)
      expect(res.headers.get('Retry-After')).toBe('30')
      expect(await stored(signalPool(t.map, 'traces'), t.tenant)).toBe(0)
      expect((await postSignal('/v1/logs', t.key, otlpLogs('svc-a'), proto)).status).toBe(200)
      expect((await postWrite(t.key, [{ labels: [['__name__', 'up'], ['job', 'j']], samples: [{ ts: Date.now(), value: 1 }] }])).status).toBe(204)
    }
    // A record that is not a JSON object: both signals refused, metrics keep the default series limit.
    const t = await tenant('[1,2]', 1)
    expect((await postSignal('/v1/traces', t.key, traces(['svc-a']), proto)).status).toBe(503)
    expect((await postSignal('/loki/api/v1/push', t.key, loki('j'), proto)).status).toBe(503)
    expect((await postWrite(t.key, [{ labels: [['__name__', 'up'], ['job', 'j']], samples: [{ ts: Date.now(), value: 1 }] }])).status).toBe(204)
  })

  it('reads the rates per tenant, absent as no limit', async () => {
    const a = await tenant({ active_series: 5, trace_ingest_bytes_per_second: 123, log_ingest_bytes_per_second: 456 })
    const b = await tenant({ active_series: 5 })
    const c = await tenant(null)
    expect(await ingestRate(env, a.tenant, 'traces')).toBe(123)
    expect(await ingestRate(env, a.tenant, 'logs')).toBe(456)
    for (const t of [b, c]) for (const s of ['traces', 'logs'] as const) expect(await ingestRate(env, t.tenant, s)).toBeNull()
  })
  it('the deployment\'s ceilings cap every tenant where the rate is read: one without a record, one whose value is higher, never one that is lower (review M-3)', async () => {
    const none = await tenant(null)
    const high = await tenant({ trace_ingest_bytes_per_second: 10_000_000, log_ingest_bytes_per_second: 10_000_000 })
    const low = await tenant({ trace_ingest_bytes_per_second: 50, active_series: 10 })
    const e = { ...env, LIMIT_CEILINGS: JSON.stringify({ trace_ingest_bytes_per_second: 1_000_000, active_series: 5 }) }
    // A ceiling that is a limit ceiling of control only (active_series) caps nothing here.
    expect(await ingestRate(e, none.tenant, 'traces')).toBe(1_000_000)
    expect(await ingestRate(e, high.tenant, 'traces')).toBe(1_000_000)
    expect(await ingestRate(e, low.tenant, 'traces')).toBe(50)
    // No ceiling for logs: the record's, or none.
    expect(await ingestRate(e, high.tenant, 'logs')).toBe(10_000_000)
    expect(await ingestRate(e, none.tenant, 'logs')).toBeNull()
    // "{}" and an empty value: no ceilings.
    for (const v of ['{}', '', undefined]) expect(await ingestRate({ ...env, LIMIT_CEILINGS: v }, none.tenant, 'traces')).toBeNull()
    // A ceiling edge cannot use refuses the signal (503), never no limit; the other signal goes on when its own is usable.
    for (const v of ['[1]', 'not json', '5000000', '0', JSON.stringify({ trace_ingest_bytes_per_second: 0 }), JSON.stringify({ trace_ingest_bytes_per_second: '5000000' }), JSON.stringify({ trace_ingest_bytes_per_second: 1023 }), JSON.stringify({ trace_ingest_byte_per_second: 5_000_000 })]) {
      const err = await ingestRate({ ...env, LIMIT_CEILINGS: v }, none.tenant, 'traces').then(() => null, (x: unknown) => x as { status?: number })
      expect(err?.status, v).toBe(503)
    }
    // An unusable value refuses both signals: the parser control and deploy share rejects it whole.
    const bad = await ingestRate({ ...env, LIMIT_CEILINGS: JSON.stringify({ trace_ingest_bytes_per_second: 0 }) }, none.tenant, 'logs').then(() => null, (x: unknown) => x as { status?: number })
    expect(bad?.status).toBe(503)
  })

  it('a ceiling reaches the shards: a tenant without a record is refused 429 at it', async () => {
    const t = await tenant(null, 1)
    const e = { ...env, LIMIT_CEILINGS: JSON.stringify({ trace_ingest_bytes_per_second: 1024 }) }
    expect(await ingestRate(e, t.tenant, 'traces')).toBe(1024)
    // 1,024 bytes a second on one slot: an allowance of 10 KiB; requests get in until it is used.
    const spans = signalPool(t.map, 'traces')
    const svc = servicesOn(spans, t.tenant, 0, 1)
    const env2 = { LIMIT_CEILINGS: e.LIMIT_CEILINGS }
    let res = await postSignal('/v1/traces', t.key, traces(svc, 50), proto, { env: env2 })
    expect(res.status).toBe(200)
    for (let i = 0; i < 100 && res.status === 200; i++) res = await postSignal('/v1/traces', t.key, traces(svc, 50), proto, { env: env2 })
    expect(res.status).toBe(429)
    expect(new TextDecoder().decode(await res.arrayBuffer())).toContain('trace_ingest_bytes_per_second')
    // Without the ceiling the same tenant is not limited.
    expect((await postSignal('/v1/traces', t.key, traces(svc), proto)).status).toBe(200)
  })
})
