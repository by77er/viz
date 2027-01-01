/**
 * `/api/v1/plan` for TraceQL and LogQL queries (`lang`, D110; `SignalPlan` in contracts/engine.ts):
 * what the query returns, what it would read and the refusal its limits would give, from the ledger
 * alone. Each claim is checked against the query itself, run on the same data: the plan is only
 * worth something when it says what will happen.
 */
import { env } from 'cloudflare:workers'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import type { SignalPlan } from '../../contracts/engine'
import { makeKey, setPool } from '../../edge/test/helpers'
import { QueryError } from '../../engine/wasm-query/js/index'
import { clearLimitsCache } from '../src/config'
import type { Context } from '../src/coordinator'
import query from '../src/index'
import { signalPlan } from '../src/signals'
import seed1 from './fixtures/signals/seed-1.json'
import seed2 from './fixtures/signals/seed-2.json'
import { type Case, type Fixture, flushSignals, load, post } from './signals-load'
import { type Tenant, type World, api, cost, world } from './world'

const FX = [seed1, seed2] as unknown as [Fixture, Fixture]
const QUERIES = new Set(['/api/search', '/api/metrics/query_range', '/api/metrics/query', '/loki/api/v1/query_range', '/loki/api/v1/query'])
type Params = [string, string][]
/** A query's own call as `/api/v1/plan` takes it. */
function asPlan(c: Pick<Case, 'path' | 'params'>): { lang: 'traceql' | 'logql'; params: Params } {
  const lang = c.path.startsWith('/loki/') ? 'logql' : 'traceql'
  const own = c.params.filter(([k]) => !['limit', 'spss', 'direction'].includes(k)).map(([k, v]): [string, string] => [k === 'q' ? 'query' : k, v])
  return { lang, params: [['lang', lang], ...own] }
}
/** The cases that run a query. */
const planned = (fx: Fixture) => fx.cases.filter((c) => QUERIES.has(c.path) && c.status === 200).map((c) => ({ c, ...asPlan(c) }))

const planRes = (key: string, params: [string, string][], method: 'GET' | 'POST' = 'GET') => api(key, '/api/v1/plan', params, { method })
async function planOf(key: string, params: [string, string][], method: 'GET' | 'POST' = 'GET'): Promise<SignalPlan> {
  const res = await planRes(key, params, method)
  const body = await res.json<{ status: string; data: SignalPlan; error?: string }>()
  expect([res.status, body.error]).toEqual([200, undefined])
  // Nothing but the ledger is read: no shard, no leaf, no file, and no row reaches the engine.
  expect([cost(res, 'Shard-Calls'), cost(res, 'Leaf-Calls'), cost(res, 'R2-Gets'), cost(res, 'Cache-Hits'), cost(res, 'Bytes-Read'), cost(res, 'Rows-Decoded')]).toEqual([0, 0, 0, 0, 0, 0])
  return body.data
}
const run = (key: string, c: Pick<Case, 'path' | 'params'>) => api(key, c.path, c.params)

let w: World
/**
 * A tenant whose 40 log lines are all of one service. A row group that holds other streams too is
 * not sure to be a query's (the engine counts its rows as it reads), and every one of the fixtures'
 * does; here all of them are.
 */
let one: Tenant
const T0_S = 1_795_041_000
beforeAll(async () => {
  w = await world()
  await load(w, w.a, FX[0])
  // Another tenant's data in the same shard objects and the same bucket.
  await load(w, w.b, FX[1])
  const name = `${w.a.name}-one`
  await setPool(name, w.map)
  one = { which: 'a', name, key: await makeKey(name, { scopes: ['read', 'write'] }) }
  const logRecords = Array.from({ length: 40 }, (_, i) => ({ timeUnixNano: `${T0_S + i}000000000`, body: { stringValue: `line ${i}` } }))
  const body = { resourceLogs: [{ resource: { attributes: [{ key: 'service.name', value: { stringValue: 'only' } }] }, scopeLogs: [{ logRecords }] }] }
  await post(one, { path: '/v1/logs', contentType: 'application/json', body: btoa(JSON.stringify(body)) })
  await flushSignals(w, one)
})
afterEach(async () => {
  for (const t of [w.a, one]) await limits(t, null)
})

async function limits(t: Tenant, v: Record<string, number> | null): Promise<void> {
  if (v) await env.CONFIG.put(`limits:${t.name}`, JSON.stringify(v))
  else await env.CONFIG.delete(`limits:${t.name}`)
  clearLimitsCache()
}

describe('the plan says what the query then does', () => {
  it('for every query of the fixtures: what it returns, and the files, bytes and rows it reads', async () => {
    const seen = new Set<string>()
    for (const [t, fx] of [[w.a, FX[0]], [w.b, FX[1]]] as const) {
      for (const { c, lang, params } of planned(fx)) {
        const p = await planOf(t.key, params)
        const real = await run(t.key, c)
        expect(real.status, c.id).toBe(200)
        const body = await real.json<any>()
        const returns = lang === 'logql' ? (body.data.resultType === 'streams' ? 'lines' : 'numbers') : 'traces' in body ? 'traces' : 'numbers'
        expect([p.lang, p.returns, p.refusal, p.ledgerVersion], c.id).toEqual([lang, returns, null, cost(real, 'Ledger-Version')])
        expect(p.filesListed - p.filesSkipped, c.id).toBe(p.filesToRead)
        seen.add(`${lang} ${returns} ${p.partial ? 'partial' : 'whole'}`)
        if (p.partial) {
          // Whole traces: the numbers cover the index and the window. What is sure to be held is held.
          expect(p.rowsAtMost, c.id).toBeNull()
          expect(p.rowsAtLeast, c.id).toBeLessThanOrEqual(cost(real, 'Rows-Decoded'))
        } else {
          expect([p.filesListed, p.filesSkipped, p.filesToRead, p.bytesToRead, p.rowsAtMost], c.id).toEqual([cost(real, 'Files-Listed'), cost(real, 'Files-Skipped'), cost(real, 'Files-Read'), cost(real, 'Bytes-Read'), cost(real, 'Scan-Rows')])
          expect(p.rowsAtLeast, c.id).toBeLessThanOrEqual(p.rowsAtMost!)
        }
      }
    }
    // Not vacuous: every kind of query is among the fixtures.
    expect([...seen].sort()).toEqual(['logql lines whole', 'logql numbers whole', 'traceql numbers partial', 'traceql numbers whole', 'traceql traces partial'])
  })

  it('a short range reads fewer files than a long one, and an empty range none', async () => {
    const { params } = planned(FX[0]).find((x) => x.c.id === 'loki/0/forward')!
    const all = await planOf(w.a.key, params)
    const at = (start: string, end: string) => planOf(w.a.key, params.map(([k, v]): [string, string] => [k, k === 'start' ? start : k === 'end' ? end : v]))
    const first = await at('1795041000', '1795042800')
    expect(all.filesToRead).toBeGreaterThan(0)
    expect(first.filesToRead).toBeLessThan(all.filesToRead)
    expect(first.rowsAtMost).toBeLessThan(all.rowsAtMost!)
    expect(await at('1700000000', '1700003600')).toMatchObject({ filesListed: 0, filesToRead: 0, bytesToRead: 0, rowsAtLeast: 0, rowsAtMost: 0, refusal: null })
  })

  it('a query that reads two ranges is planned over both', async () => {
    const count = (offset: string) => `sum(count_over_time({service_name="checkout"}[10m]${offset}))`
    const at = async (expr: string) => {
      const c = { path: '/loki/api/v1/query', params: [['query', expr], ['time', '1795051800']] as Params }
      const [p, real] = [await planOf(w.a.key, asPlan(c).params), await run(w.a.key, c)]
      expect([real.status, p.filesListed, p.filesToRead, p.bytesToRead]).toEqual([200, cost(real, 'Files-Listed'), cost(real, 'Files-Read'), cost(real, 'Bytes-Read')])
      return p.filesToRead
    }
    const [now, before] = [await at(count('')), await at(count(' offset 2h'))]
    expect(Math.min(now, before)).toBeGreaterThan(0)
    expect(await at(`${count('')} + ${count(' offset 2h')}`)).toBeGreaterThanOrEqual(now + before)
  })

  it('rows that are sure to be held are told from those that may be', async () => {
    const lines = (t: Tenant, service: string) => planOf(t.key, [['lang', 'logql'], ['query', `{service_name="${service}"}`], ['start', String(T0_S)], ['end', String(T0_S + 3600)]])
    // Every row group of this tenant holds one service.
    expect(await lines(one, 'only')).toMatchObject({ rowsAtLeast: 40, rowsAtMost: 40 })
    // Every one of this tenant's holds several: whose rows they are is known when they are read.
    const some = await lines(w.a, 'checkout')
    expect([some.rowsAtLeast, some.rowsAtMost! > 0]).toEqual([0, true])
  })

  it('a search reads the trace index around its range too, as far as a trace may reach', async () => {
    const last = Math.max(...FX[0].spans.units.flatMap((u) => u.files).map((f) => Number(BigInt(f.maxNs) / 1_000_000_000n)))
    // Ten minutes without a span: one hour after the last one, and three (`traceMarginMs` is two).
    for (const [hours, some] of [[1, true], [3, false]] as const) {
      const c = { path: '/api/search', params: [['q', '{ status = error }'], ['start', String(last + hours * 3600)], ['end', String(last + hours * 3600 + 600)]] as Params }
      const [p, real] = [await planOf(w.a.key, asPlan(c).params), await run(w.a.key, c)]
      expect([p.filesListed > 0, p.filesListed, p.rowsAtLeast], `${hours} h after`).toEqual([some, cost(real, 'Files-Listed'), 0])
    }
  })

  it('POST answers as GET does, and the last hour is the default range', async () => {
    const { params } = planned(FX[0]).find((x) => x.c.id === 'search/0/1')!
    expect(await planOf(w.a.key, params, 'POST')).toEqual(await planOf(w.a.key, params))
    // The fixture is from November; nothing of it is in the last hour.
    expect(await planOf(w.a.key, [['lang', 'logql'], ['query', '{service_name="checkout"}']])).toMatchObject({ returns: 'lines', filesToRead: 0 })
  })
})

describe('the refusal is the one the query gets', () => {
  const byId = (id: string) => planned(FX[0]).find((x) => x.c.id === id)!
  /** Queries of the tenant with one service. */
  const LINES = { path: '/loki/api/v1/query_range', params: [['query', '{service_name="only"}'], ['start', String(T0_S)], ['end', String(T0_S + 3600)]] as Params }
  const COUNTS = { path: '/loki/api/v1/query_range', params: [['query', 'count_over_time({service_name="only"}[1m])'], ['start', String(T0_S)], ['end', String(T0_S + 3600)], ['step', '60']] as Params }

  for (const [what, q, v, name, words] of [
    ['log lines: rows', LINES, { maxLogRows: 3 }, 'max_log_rows', 'the same'],
    ['log lines: files', 'loki/0/forward', { maxFiles: 1 }, 'max_files', 'the same'],
    ['log lines: bytes', 'loki/0/forward', { maxFetchBytes: 100 }, 'max_fetch_bytes', 'the same'],
    ['log counts: rows', COUNTS, { maxLogRows: 3 }, 'max_log_rows', 'the same'],
    ['log counts at one time: bytes', 'loki-instant/0', { maxFetchBytes: 100 }, 'max_fetch_bytes', 'the same'],
    ['span-local numbers: spans', 'metrics/0', { maxSpans: 3 }, 'max_spans', 'the same'],
    ['span-local numbers: bytes', 'metrics/0', { maxFetchBytes: 100 }, 'max_fetch_bytes', 'the same'],
    // These read the trace index first and meet the limit in the unflushed spans already, before the window's files.
    ['a search: the spans of the range', 'search/0/1', { maxSpans: 3 }, 'max_spans', 'its own'],
    ['whole-trace numbers: the spans of the range', 'metrics/6', { maxSpans: 3 }, 'max_spans', 'its own'],
    ['a search: the index in waves, files', 'search/0/1', { maxFiles: 1, maxQueryFiles: 1 }, 'max_query_files', 'the same'],
    ['a search: the index in waves, bytes', 'search/0/1', { maxFetchBytes: 5000, maxQueryFetchBytes: 5001 }, 'max_query_fetch_bytes', 'the same'],
    ['a search: one row group of the index', 'search/0/1', { maxFetchBytes: 100 }, 'max_fetch_bytes', 'the same'],
  ] as [string, string | { path: string; params: Params }, Record<string, number>, string, 'the same' | 'its own'][]) {
    it(`${what}`, async () => {
      const t = typeof q === 'string' ? w.a : one
      const c = typeof q === 'string' ? byId(q).c : q
      const { params } = asPlan(c)
      expect((await planOf(t.key, params)).refusal).toBeNull()
      await limits(t, v)
      const refused = (await planOf(t.key, params)).refusal
      const real = await run(t.key, c)
      const text = (await real.text()).trimEnd()
      expect([real.status, refused?.errorType]).toEqual([422, 'execution'])
      for (const x of [refused!.error, text]) expect(x).toContain(`query exceeded limit ${name}: `)
      if (words === 'the same') expect(refused!.error).toBe(text)
    })
  }

  it('no refusal is made up: where the plan has none for its files, the query passes that check', async () => {
    for (const { c, params } of planned(FX[0])) {
      const p = await planOf(w.a.key, params)
      if (p.partial) continue
      // At exactly the number the plan gives, the check of the files passes; at one less it does not.
      await limits(w.a, { maxFetchBytes: Math.max(1, p.bytesToRead) })
      expect((await planOf(w.a.key, params)).refusal, c.id).toBeNull()
      if (p.bytesToRead > 1) {
        await limits(w.a, { maxFetchBytes: p.bytesToRead - 1 })
        expect((await planOf(w.a.key, params)).refusal?.error, c.id).toContain('max_fetch_bytes')
      }
      await limits(w.a, null)
    }
  })

  it('the limits are those of the query\'s own signal (D85)', async () => {
    const trace = byId('metrics/0').params
    const log = byId('loki/0/forward').params
    await limits(w.a, { log_query_max_bytes: 1 })
    expect([(await planOf(w.a.key, trace)).refusal, (await planOf(w.a.key, log)).refusal?.errorType]).toEqual([null, 'execution'])
    await limits(w.a, { trace_query_max_spans: 1 })
    expect([(await planOf(w.a.key, trace)).refusal?.errorType, (await planOf(w.a.key, log)).refusal]).toEqual(['execution', null])
  })

  it('says how many rows one query may hold: up to that many are answered, one more is refused', async () => {
    const [trace, search, log] = ['metrics/0', 'search/0/1', 'loki/0/forward'].map((id) => byId(id).params)
    await limits(w.a, { log_query_max_rows: 700, trace_query_max_spans: 2500 })
    expect([(await planOf(w.a.key, trace!)).rowsLimit, (await planOf(w.a.key, search!)).rowsLimit, (await planOf(w.a.key, log!)).rowsLimit]).toEqual([2500, 2500, 700])
    const { params } = asPlan(LINES)
    for (const [most, status] of [[40, 200], [39, 422]] as const) {
      await limits(one, { log_query_max_rows: most })
      const p = await planOf(one.key, params)
      expect([p.rowsAtMost, p.rowsLimit, (await run(one.key, LINES)).status]).toEqual([40, most, status])
    }
  })
})

describe('whose data, and which queries', () => {
  it('a tenant sees the size of its own data only', async () => {
    const { params } = planned(FX[0]).find((x) => x.c.id === 'loki/0/forward')!
    const everything = params.map(([k, v]): [string, string] => [k, k === 'query' ? '{service_name=~".+"}' : v])
    const [a, b] = [await planOf(w.a.key, everything), await planOf(w.b.key, everything)]
    expect(a.filesListed).toBe(FX[0].logs.units.flatMap((u) => u.files).length)
    expect(b.filesListed).toBe(FX[1].logs.units.flatMap((u) => u.files).length)
    // A tenant without data, on the same shards, has nothing to read whatever it names itself.
    const c = await makeKey(`${w.a.name}-other`, { scopes: ['read'] })
    const none = await api(c, '/api/v1/plan', everything, { headers: { 'X-Scope-OrgID': w.a.name, 'X-Viz-Tenant': w.a.name } })
    expect((await none.json<{ data: SignalPlan }>()).data).toMatchObject({ filesListed: 0, rowsAtLeast: 0 })
  })

  it('without a key, or with one that may not read, nothing is planned', async () => {
    const q: [string, string][] = [['lang', 'logql'], ['query', '{a="b"}']]
    expect((await api(null, '/api/v1/plan', q)).status).toBe(401)
    expect((await api(await makeKey(w.a.name, { scopes: ['write'] }), '/api/v1/plan', q)).status).toBe(403)
  })

  it('a query that does not parse is a 400 with the place, as for the query itself', async () => {
    for (const [lang, expr, at] of [['traceql', '{ status = }', /line 1, col \d+/], ['traceql', 'up', /line 1, col 1/], ['logql', '{service_name="a"', /line 1, col \d+/], ['logql', 'sum(', /line 1, col \d+/]] as const) {
      const res = await planRes(w.a.key, [['lang', lang], ['query', expr], ['start', '1795041000'], ['end', '1795042800']])
      const body = await res.json<{ errorType: string; error: string }>()
      expect([res.status, body.errorType], `${lang} ${expr}`).toEqual([400, 'bad_data'])
      expect(body.error).toMatch(at)
    }
  })

  it('a text longer than a query may be is refused as the query is, before it is parsed', async () => {
    await limits(w.a, { maxQueryBytes: 200 })
    const range: [string, string][] = [['start', '1795041000'], ['end', '1795042800']]
    const long = (q: string) => q + ' '.repeat(201 - q.length)
    for (const [lang, path, name, expr] of [
      ['traceql', '/api/search', 'q', '{ }'],
      ['traceql', '/api/metrics/query_range', 'q', '{ } | rate()'],
      ['logql', '/loki/api/v1/query_range', 'query', '{service_name="a"}'],
      // No query at all: refused for its length all the same, not for its first sign.
      ['logql', '/loki/api/v1/query_range', 'query', ')'],
    ] as const) {
      const planned = await planRes(w.a.key, [['lang', lang], ['query', long(expr)], ...range])
      const body = await planned.json<{ errorType: string; error: string }>()
      expect([planned.status, body.errorType], `${lang} ${expr}`).toEqual([422, 'execution'])
      expect(body.error).toContain('query exceeded limit max_query_bytes: 201 bytes')
      const asked = await run(w.a.key, { path, params: [[name, long(expr)], ...range] })
      expect([asked.status, (await asked.text()).trim()]).toEqual([422, body.error])
      expect((await planRes(w.a.key, [['lang', lang], ['query', long(expr).slice(1)], ...range])).status).not.toBe(422)
    }
  })

  it('only a refusal of the text makes a TraceQL query one of metrics: any other failure of the engine is answered as it is', async () => {
    const asked: string[] = []
    const failing = { limits: { maxQueryBytes: 1000 }, cost: {}, engine: { tqPlan: (kind: string) => { asked.push(kind); throw new QueryError('execution', 'the engine has no room left') } } }
    const q = { lang: 'traceql', query: '{ }', instant: false, startNs: 0n, endNs: 1n, stepNs: 1n } as const
    await expect(signalPlan(failing as unknown as Context, q)).rejects.toThrow('the engine has no room left')
    expect(asked).toEqual(['search'])
  })

  it('a parameter it cannot use is refused, not ignored', async () => {
    for (const [params, words] of [
      [[['lang', 'sql'], ['query', 'up']], /promql, traceql or logql/],
      [[['lang', 'traceql'], ['query', '{ }'], ['time', '1795041000']], /"time"/],
      [[['lang', 'logql']], /missing parameter query/],
      [[['lang', 'logql'], ['query', '{a="b"}'], ['step', '0']], /"step"/],
      [[['lang', 'logql'], ['query', '{a="b"}'], ['start', '1795042800'], ['end', '1795041000']], /end/],
    ] as [[string, string][], RegExp][]) {
      const res = await planRes(w.a.key, params)
      expect([res.status, (await res.json<{ error: string }>()).error]).toEqual([400, expect.stringMatching(words)])
    }
  })

  it('PromQL is planned as before, with and without its name', async () => {
    const q: [string, string][] = [['query', 'up'], ['start', '1795041000'], ['end', '1795042800'], ['step', '60']]
    const [a, b] = [await (await planRes(w.a.key, q)).text(), await (await planRes(w.a.key, [['lang', 'promql'], ...q])).text()]
    expect(b).toBe(a)
    expect(JSON.parse(a).data).toHaveProperty('execution')
  })

  it('a deployment that does not answer a signal\'s queries does not plan them either', async () => {
    const ask = async (lang: string, signals: string | undefined) => {
      const res = await query.fetch(new Request(`https://viz.test/api/v1/plan?lang=${lang}&query=${encodeURIComponent(lang === 'traceql' ? '{ }' : '{a="b"}')}`, { headers: { Authorization: `Bearer ${w.a.key}` } }), { ...env, QUERY_SIGNALS: signals } as never)
      return [res.status, (await res.json<{ error?: string }>()).error]
    }
    expect(await ask('traceql', 'logs')).toEqual([422, 'this deployment does not answer queries of traces'])
    expect(await ask('logql', undefined)).toEqual([422, 'this deployment does not answer queries of logs'])
    expect(await ask('logql', 'logs')).toEqual([200, undefined])
  })
})
