/**
 * The tenant's trace and log query limits as control writes them (D85): `trace_query_max_spans`,
 * `trace_query_max_bytes`, `log_query_max_rows` and `log_query_max_bytes` in `limits:<tenant>`
 * lower the limits of Tempo's and Loki's APIs for that tenant only, never raise them, never touch
 * the other signal or PromQL, and a value that cannot be used refuses the query (503).
 */
import { env } from 'cloudflare:workers'
import { afterEach, describe, expect, it } from 'vitest'
import { ConfigError, DEFAULT_LIMITS, clearLimitsCache, forSignal, tenantLimits, type Env } from '../src/config'
import seed1 from './fixtures/signals/seed-1.json'
import { type Case, type Fixture, loadSignal } from './signals-load'
import { api, cost, world } from './world'

const FX = seed1 as unknown as Fixture
const pick = (prefix: string): Case => FX.cases.find((c) => c.id.startsWith(prefix) && c.status === 200)!
const call = (key: string, c: Case) => api(key, c.path, c.params)
const qenv = env as unknown as Env
let n = 0
const tenant = () => `siglim-${Date.now().toString(36)}-${n++}`

async function record(t: string, v: unknown): Promise<void> {
  await env.CONFIG.put(`limits:${t}`, JSON.stringify(v))
  clearLimitsCache()
}

afterEach(() => clearLimitsCache())

describe('the signal fields of limits:<tenant>', () => {
  it('lower the limits of their own signal only', async () => {
    const t = tenant()
    await record(t, { trace_query_max_spans: 5, trace_query_max_bytes: 1000, log_query_max_rows: 7, log_query_max_bytes: 2000 })
    const tr = await tenantLimits(qenv, t, 'traces')
    expect([tr.maxSpans, tr.maxQueryFetchBytes, tr.maxFetchBytes, tr.maxLogRows]).toEqual([5, 1000, 1000, DEFAULT_LIMITS.maxLogRows])
    const lg = await tenantLimits(qenv, t, 'logs')
    expect([lg.maxLogRows, lg.maxFetchBytes, lg.maxSpans]).toEqual([7, 2000, DEFAULT_LIMITS.maxSpans])
    // PromQL: none of them.
    expect(await tenantLimits(qenv, t, null)).toEqual(DEFAULT_LIMITS)
    expect(await tenantLimits(qenv, t)).toEqual(DEFAULT_LIMITS)
  })

  it('never raise a limit: above the deployment\'s (or the record\'s own field), the lower one holds', async () => {
    const t = tenant()
    await record(t, { trace_query_max_spans: 10_000_000, trace_query_max_bytes: 2 ** 40, log_query_max_rows: 10_000_000, log_query_max_bytes: 2 ** 40 })
    const tr = await tenantLimits(qenv, t, 'traces')
    expect([tr.maxSpans, tr.maxQueryFetchBytes, tr.maxFetchBytes]).toEqual([DEFAULT_LIMITS.maxSpans, DEFAULT_LIMITS.maxQueryFetchBytes, DEFAULT_LIMITS.maxFetchBytes])
    const lg = await tenantLimits(qenv, t, 'logs')
    expect([lg.maxLogRows, lg.maxFetchBytes]).toEqual([DEFAULT_LIMITS.maxLogRows, DEFAULT_LIMITS.maxFetchBytes])
    const u = tenant()
    await record(u, { maxSpans: 100, trace_query_max_spans: 1000 })
    expect((await tenantLimits(qenv, u, 'traces')).maxSpans).toBe(100)
    // The deployment's own limits, lowered by QUERY_LIMITS: still the lower one.
    expect((await tenantLimits({ ...qenv, QUERY_LIMITS: JSON.stringify({ maxLogRows: 3 }) }, t, 'logs')).maxLogRows).toBe(3)
    // forSignal itself never returns a larger value, and leaves its input alone.
    const base = { ...DEFAULT_LIMITS }
    expect(forSignal(base, { trace_query_max_spans: 1 }, 'traces').maxSpans).toBe(1)
    expect(base.maxSpans).toBe(DEFAULT_LIMITS.maxSpans)
  })

  it('are the tenant\'s own: another tenant\'s record is not applied', async () => {
    const a = tenant()
    const b = tenant()
    await record(a, { trace_query_max_spans: 2 })
    expect((await tenantLimits(qenv, a, 'traces')).maxSpans).toBe(2)
    expect((await tenantLimits(qenv, b, 'traces')).maxSpans).toBe(DEFAULT_LIMITS.maxSpans)
    // From the cache too.
    expect((await tenantLimits(qenv, b, 'traces')).maxSpans).toBe(DEFAULT_LIMITS.maxSpans)
    expect((await tenantLimits(qenv, a, 'traces')).maxSpans).toBe(2)
  })

  it('a value that is not a positive integer is refused, never guessed', async () => {
    for (const bad of [0, -1, 1.5, '5', null, true]) {
      const t = tenant()
      await record(t, { log_query_max_rows: bad })
      await expect(tenantLimits(qenv, t, 'logs'), JSON.stringify(bad)).rejects.toBeInstanceOf(ConfigError)
    }
  })
})

describe('through the query Worker', () => {
  it('a tenant at its trace and log limits is refused 422 naming the limit; the other tenant on the same shards, and its own other signal, are answered', async () => {
    const w = await world()
    // Every batch in the tail of both tenants' shared shards: only the engine can refuse rows.
    for (const t of [w.a, w.b]) {
      await loadSignal(w, t, 'traces', { ...FX.spans, units: [], lake: 0 })
      await loadSignal(w, t, 'logs', { ...FX.logs, units: [], lake: 0 })
    }
    const search = pick('search/0/')
    const logs = pick('loki/2/')
    await record(w.a.name, { trace_query_max_spans: 1 })
    let res = await call(w.a.key, search)
    expect([res.status, (await res.text()).includes('max_spans')]).toEqual([422, true])
    res = await call(w.a.key, logs)
    expect(res.status).toBe(200)
    res = await call(w.b.key, search)
    expect(res.status).toBe(200)

    await record(w.a.name, { log_query_max_rows: 1 })
    res = await call(w.a.key, logs)
    expect([res.status, (await res.text()).includes('max_rows')]).toEqual([422, true])
    expect((await call(w.a.key, search)).status).toBe(200)
    expect((await call(w.b.key, logs)).status).toBe(200)

    // Bytes: 16 bytes of tail is less than either query reads; refused before the engine holds a row.
    await record(w.a.name, { trace_query_max_bytes: 16, log_query_max_bytes: 16 })
    for (const c of [search, logs]) {
      res = await call(w.a.key, c)
      const text = await res.text()
      expect([c.id, res.status, /max_(query_)?fetch_bytes/.test(text), cost(res, 'Scan-Rows')]).toEqual([c.id, 422, true, 0])
    }
    for (const c of [search, logs]) expect((await call(w.b.key, c)).status).toBe(200)

    // A value query cannot use: 503 with Retry-After, never a guess.
    await record(w.a.name, { trace_query_max_spans: 0 })
    res = await call(w.a.key, search)
    expect([res.status, res.headers.get('Retry-After')]).toEqual([503, '30'])
  })
})
