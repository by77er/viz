/**
 * The trace and log limits of the limits settings (D85): an admin key sets them, control publishes
 * them in `limits:<tenant>` for the credential's tenant only, and the components that enforce them
 * read what it published with their own readers: edge's `ingestRate` (the ingest byte rates it
 * passes to the span and log shards) and query's `tenantLimits` (Tempo's and Loki's limits).
 */
import { runInDurableObject } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import { clearMapCache, ingestRate, type RouteEnv } from '../../edge/src/route'
import { DEFAULT_LIMITS, clearLimitsCache, tenantLimits, type Env as QueryEnv } from '../../query/src/config'
import { call, kvGet, makeKey, newTenant, stubOf } from './helpers'

const put = (key: string, body: unknown) => call(key, 'PUT', '/settings/limits', body)
const SIGNAL = { trace_ingest_bytes_per_second: 5_000_000, log_ingest_bytes_per_second: 2_000_000, trace_query_max_spans: 5_000, trace_query_max_bytes: 100 << 20, log_query_max_rows: 2_000, log_query_max_bytes: 4 << 20 }

/** What edge would pass the shards, read from the record control published. */
async function edgeReads(tenant: string, ceilings?: string): Promise<{ traces: number | null; logs: number | null }> {
  clearMapCache()
  const e = { CONFIG: env.CONFIG, ...(ceilings !== undefined ? { LIMIT_CEILINGS: ceilings } : {}) } as unknown as RouteEnv
  return { traces: await ingestRate(e, tenant, 'traces'), logs: await ingestRate(e, tenant, 'logs') }
}

/** What query would enforce for a trace and a log query, read from the same record. */
async function queryReads(tenant: string) {
  clearLimitsCache()
  const q = { CONFIG: env.CONFIG } as unknown as QueryEnv
  const t = await tenantLimits(q, tenant, 'traces')
  const l = await tenantLimits(q, tenant, 'logs')
  return { maxSpans: t.maxSpans, traceBytes: t.maxQueryFetchBytes, traceOnePlace: t.maxFetchBytes, maxLogRows: l.maxLogRows, logBytes: l.maxFetchBytes }
}

describe('trace and log limits (D85)', () => {
  it('are set by an admin key, published for the credential\'s tenant, and read by edge and query as set', async () => {
    const t = await newTenant()
    const r = await put(t.admin, { value: { active_series: 100_000, ...SIGNAL } })
    expect(r.status, r.text).toBe(200)
    expect(await kvGet(`limits:${t.tenant}`)).toEqual({ active_series: 100_000, ...SIGNAL })
    expect(await edgeReads(t.tenant)).toEqual({ traces: 5_000_000, logs: 2_000_000 })
    // Query applies the four as caps on its own limits: lower ones as set, higher ones as the deployment's.
    expect(await queryReads(t.tenant)).toEqual({ maxSpans: 5_000, traceBytes: 100 << 20, traceOnePlace: DEFAULT_LIMITS.maxFetchBytes, maxLogRows: 2_000, logBytes: 4 << 20 })
    // A value without them: edge no longer limits, query is back to its own limits.
    expect((await put(t.admin, { value: { active_series: 100_000 } })).status).toBe(200)
    expect(await edgeReads(t.tenant)).toEqual({ traces: null, logs: null })
    expect(await queryReads(t.tenant)).toEqual({ maxSpans: DEFAULT_LIMITS.maxSpans, traceBytes: DEFAULT_LIMITS.maxQueryFetchBytes, traceOnePlace: DEFAULT_LIMITS.maxFetchBytes, maxLogRows: DEFAULT_LIMITS.maxLogRows, logBytes: DEFAULT_LIMITS.maxFetchBytes })
  })

  it('refuse what their readers could not use: not positive integers, out of range', async () => {
    const t = await newTenant()
    for (const k of Object.keys(SIGNAL)) {
      for (const bad of [0, -1, 1.5, '100', null, true, 2 ** 53]) {
        const r = await put(t.admin, { value: { [k]: bad } })
        expect(r.status, `${k} ${JSON.stringify(bad)}`).toBe(422)
      }
    }
    for (const [k, v] of [['trace_ingest_bytes_per_second', 10_000_000_001], ['log_query_max_rows', 100_000_001], ['trace_ingest_bytes_per_second', 1023], ['log_ingest_bytes_per_second', 1]] as const) expect((await put(t.admin, { value: { [k]: v } })).status, k).toBe(422)
    // Nothing was published.
    expect(await kvGet(`limits:${t.tenant}`)).toBeNull()
  })

  it('the operator\'s ceilings hold, and a value that leaves an ingest rate out is stored with its ceiling, never as "not limited"', async () => {
    const t = await newTenant()
    await runInDurableObject(stubOf(t.tenant), (i) => void Object.defineProperty(i, 'limitCeilings', { get: () => ({ trace_ingest_bytes_per_second: 1_000_000, log_query_max_rows: 500 }) }))
    const over = await put(t.admin, { value: { trace_ingest_bytes_per_second: 1_000_001 } })
    expect([over.status, over.body.field, over.body.ceiling]).toEqual([422, 'trace_ingest_bytes_per_second', 1_000_000])
    expect((await put(t.admin, { value: { log_query_max_rows: 501 } })).status).toBe(422)
    // Left out: the ceiling. The log rate has no ceiling, so it stays unset.
    expect((await put(t.admin, { value: { active_series: 10 } })).status).toBe(200)
    expect(await kvGet(`limits:${t.tenant}`)).toEqual({ active_series: 10, trace_ingest_bytes_per_second: 1_000_000 })
    expect(await edgeReads(t.tenant)).toEqual({ traces: 1_000_000, logs: null })
    // The same ceilings, as edge has them (one deployment-wide value): what was stored holds.
    const same = JSON.stringify({ trace_ingest_bytes_per_second: 1_000_000, log_query_max_rows: 500 })
    expect(await edgeReads(t.tenant, same)).toEqual({ traces: 1_000_000, logs: null })
    // Lowered after the value was stored, and for a tenant that never wrote its limits: edge
    // applies the ceiling where it reads the rate, with no republication (review M-3).
    const lowered = JSON.stringify({ trace_ingest_bytes_per_second: 500_000 })
    expect(await edgeReads(t.tenant, lowered)).toEqual({ traces: 500_000, logs: null })
    const never = await newTenant()
    expect(await kvGet(`limits:${never.tenant}`)).toBeNull()
    expect(await edgeReads(never.tenant, lowered)).toEqual({ traces: 500_000, logs: null })
    // Below the ceiling: as set.
    expect((await put(t.admin, { value: { trace_ingest_bytes_per_second: 1024 } })).status).toBe(200)
    expect(await kvGet(`limits:${t.tenant}`)).toEqual({ trace_ingest_bytes_per_second: 1024 })
  })

  it('a GET shows what applies: each ingest rate capped by the deployment\'s ceiling, beside the stored value (re-check m-10)', async () => {
    const t = await newTenant()
    expect((await put(t.admin, { value: { trace_ingest_bytes_per_second: 1_000_000_000, log_ingest_bytes_per_second: 2_048 } })).status).toBe(200)
    await runInDurableObject(stubOf(t.tenant), (i) => void Object.defineProperty(i, 'env', { value: { ...(i as unknown as { env: object }).env, LIMIT_CEILINGS: JSON.stringify({ trace_ingest_bytes_per_second: 1_000_000, log_ingest_bytes_per_second: 4_096 }) } }))
    const g = await call(t.admin, 'GET', '/settings/limits')
    expect(g.status).toBe(200)
    expect(g.body.value).toEqual({ trace_ingest_bytes_per_second: 1_000_000_000, log_ingest_bytes_per_second: 2_048 })
    expect(g.body.effective).toEqual({ active_series: 1_000_000, trace_ingest_bytes_per_second: 1_000_000, log_ingest_bytes_per_second: 2_048 })
  })

  it('a LIMIT_CEILINGS the shared parser refuses fails closed: a PUT of limits is 503 naming it, never "no ceilings" (re-check M-6)', async () => {
    for (const bad of ['5000000', '0', 'not json', JSON.stringify({ trace_ingest_bytes_per_second: '5000000' }), JSON.stringify({ trace_ingest_bytes_per_second: 1_000 }), JSON.stringify({ trace_ingest_byte_per_second: 5_000_000 })]) {
      const t = await newTenant()
      await runInDurableObject(stubOf(t.tenant), (i) => void Object.defineProperty(i, 'env', { value: { ...(i as unknown as { env: object }).env, LIMIT_CEILINGS: bad } }))
      const r = await put(t.admin, { value: { trace_ingest_bytes_per_second: 1_000_000_000 } })
      expect([r.status, r.text.includes('LIMIT_CEILINGS')], bad).toEqual([503, true])
      expect(await kvGet(`limits:${t.tenant}`)).toBeNull()
      // The GET still answers, saying why nothing is capped.
      const g = await call(t.admin, 'GET', '/settings/limits')
      expect([g.status, String(g.body.limitCeilingsError).includes('LIMIT_CEILINGS')]).toEqual([200, true])
    }
  })

  it('are the credential\'s tenant\'s: another tenant\'s record is untouched, a read key cannot set them, and a tenant named in the body is refused', async () => {
    const a = await newTenant()
    const b = await newTenant()
    expect((await put(b.admin, { value: { trace_ingest_bytes_per_second: 7_700 } })).status).toBe(200)
    expect((await put(a.admin, { value: { trace_ingest_bytes_per_second: 1_100 } })).status).toBe(200)
    expect(await kvGet(`limits:${b.tenant}`)).toEqual({ trace_ingest_bytes_per_second: 7_700 })
    expect((await edgeReads(b.tenant)).traces).toBe(7_700)
    expect((await edgeReads(a.tenant)).traces).toBe(1_100)
    // A tenant field in the value is not a limit.
    expect((await put(a.admin, { value: { tenant: b.tenant, trace_ingest_bytes_per_second: 2_048 } })).status).toBe(422)
    expect(await kvGet(`limits:${b.tenant}`)).toEqual({ trace_ingest_bytes_per_second: 7_700 })
    // A key without the admin scope cannot change them.
    const reader = (await makeKey(a.admin, ['read'])).key
    expect((await put(reader, { value: { trace_ingest_bytes_per_second: 1_000_000_000 } })).status).toBe(403)
    expect((await edgeReads(a.tenant)).traces).toBe(1_100)
  })
})
