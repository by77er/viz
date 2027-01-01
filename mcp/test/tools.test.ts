import { beforeAll, describe, expect, it } from 'vitest'
import { getSchema } from '../../dashboard/src/index.ts'
import openapi from '../../ruler/openapi.json'
import { createWorker } from '../src/index'
import { toolByName } from '../src/registry'
import { BASE, type Harness, type Key, NOW, controlCall, createDashboard, example, harness, makeKey, mcp, newTenant, reset, rest, telemetry, type TestTenant } from './helpers'
import { monitorView } from './fake/services'
import { dataRegions } from '../src/untrusted'

/** A body that never ends, in chunks of 64 KiB, and how much of it was asked for. A reader that does not stop ends at 64 MiB, and fails the test on that. */
function endless(): { body: ReadableStream<Uint8Array>; asked: () => number; cancelled: () => boolean } {
  let bytes = 0
  let cancelled = false
  const chunk = new Uint8Array(64 << 10).fill(0x20)
  return {
    body: new ReadableStream<Uint8Array>({
      pull(ctl) {
        if (bytes >= 64 << 20) return ctl.close()
        bytes += chunk.length
        ctl.enqueue(chunk)
      },
      cancel: () => void (cancelled = true),
    }),
    asked: () => bytes,
    cancelled: () => cancelled,
  }
}

/** Every tool's paths, against the fake query service and ruler and the REAL control plane. */

let h: Harness
let t: TestTenant
let agent: Key // read + dashboards:read/write, kind agent
let reader: Key // read only

beforeAll(async () => {
  reset()
  h = harness()
  t = await newTenant('tools')
  telemetry(h, t.tenant)
  agent = await makeKey(t.admin, ['read', 'dashboards:read', 'dashboards:write'], { kind: 'agent', name: 'tools agent' })
  reader = await makeKey(t.admin, ['read'], { kind: 'agent' })
  await createDashboard(t.admin, example('service_red'))
  await createDashboard(t.admin, example('k8s_node_overview'))
  h.ruler.monitors.set(t.tenant, [
    { view: monitorView({ id: 'mon_00000000000000a1', name: 'Checkout errors', state: 'firing', value: 0.06, firingSince: (NOW - 900) * 1000, thresholdText: '> 1% for 5m', expr: 'sum(rate(http_server_requests_total{status=~"5.."}[5m])) / sum(rate(http_server_requests_total[5m])) > 0.01', alerts: [{ fingerprint: 'f1', labels: { service: 'checkout' }, state: 'firing', activeAt: (NOW - 1200) * 1000, firingSince: (NOW - 900) * 1000, value: 0.06 }] }), history: [{ at: (NOW - 900) * 1000, kind: 'firing', value: 0.06 }] },
    { view: monitorView({ id: 'mon_00000000000000a2', name: 'Disk space', state: 'ok' }), history: [] },
  ])
})

const ok = (r: { status: number; isError: boolean; text: string }) => {
  if (r.isError || r.status !== 200) throw new Error(`expected success, got ${r.status}: ${r.text}`)
}

describe('search_telemetry', () => {
  it('finds metrics by words, with type, series and label cardinalities', async () => {
    const r = await rest(h, agent.key, 'search_telemetry', { q: 'http server requests' })
    ok(r)
    const top = r.structured.data.items[0]
    expect(top.name).toBe('http_server_requests_total')
    expect(top.type).toBe('counter')
    expect(top.series).toBeGreaterThan(0)
    expect(top.labels).toMatchObject({ env: 2, status: 4 })
    expect(r.text).toMatch(/http_server_requests_total \| counter \| unit none \| \d+ series \| labels env\(2\)/)
  })

  it('finds an entity (a service) and the metrics that carry it', async () => {
    const r = await rest(h, agent.key, 'search_telemetry', { q: 'checkout' })
    ok(r)
    const e = r.structured.data.entities.find((x: any) => x.label === 'service' && x.value === 'checkout')
    expect(e.metrics).toContain('http_server_requests_total')
  })

  it('offers near spellings when nothing matches', async () => {
    const r = await rest(h, agent.key, 'search_telemetry', { q: 'http_server_requets_totl' })
    ok(r)
    expect(r.structured.data.didYouMean).toContain('http_server_requests_total')
  })
})

describe('describe_metric', () => {
  it('describes labels, values, type and examples', async () => {
    const r = await rest(h, agent.key, 'describe_metric', { name: 'http_server_requests_total' })
    ok(r)
    expect(r.structured.type).toBe('counter')
    expect(r.structured.typeSource).toBe('metadata')
    const status = r.structured.data.items.find((x: any) => x.label === 'status')
    expect(status.distinct).toBe(4)
    expect(r.structured.data.examples[0]).toMatch(/^sum by \(service\) \(rate\(http_server_requests_total\[5m\]\)\)$/)
  })

  it('infers a histogram from the name and gives a quantile example', async () => {
    const r = await rest(h, agent.key, 'describe_metric', { name: 'viz_shard_flush_duration_seconds_bucket' })
    ok(r)
    expect(r.structured.type).toBe('histogram')
    expect(r.structured.data.examples[0]).toMatch(/^histogram_quantile\(0\.95, sum by \(le\)/)
    expect(r.structured.data.unit).toBe('s')
  })

  it('an unknown name gets near spellings from this tenant', async () => {
    const r = await rest(h, agent.key, 'describe_metric', { name: 'http_server_request_total' })
    expect(r.status).toBe(404)
    expect(r.structured.error.code).toBe('unknown-metric')
    expect(r.structured.data.didYouMean[0]).toBe('http_server_requests_total')
    // The name and the suggestions are tenant data: inside the data block only.
    const [region] = dataRegions(r.text)
    expect(r.text.slice(region![0], region![1])).toMatch(/did you mean: http_server_requests_total/)
  })
})

describe('validate_query', () => {
  it('a valid query: types, counts per selector, an estimate, nothing run', async () => {
    const calls = h.prom.calls.length
    const r = await rest(h, agent.key, 'validate_query', { expr: 'sum by (service) (rate(http_server_requests_total{env="prod"}[5m]))' })
    ok(r)
    expect(r.structured.valid).toBe(true)
    expect(r.structured.resultType).toBe('vector')
    expect(r.structured.estimate.series).toBe(28)
    expect(r.structured.estimate.ran).toBe(false)
    expect(h.prom.calls.slice(calls).some((c) => c.path.includes('query'))).toBe(false)
  })

  it('a syntax error has a position and a caret', async () => {
    const r = await rest(h, agent.key, 'validate_query', { expr: 'sum(rate(http_server_requests_total[5m])' })
    ok(r)
    expect(r.structured.valid).toBe(false)
    const e = r.structured.data.items[0]
    expect(e.code).toBe('syntax')
    expect(e.position).toEqual({ offset: 40, line: 1, column: 41 })
    expect(e.caret).toMatch(/\^\n$/)
  })

  it('shows a selector as it was written: the bars of a regular expression stay bars', async () => {
    const r = await rest(h, agent.key, 'validate_query', { expr: 'sum(rate(http_server_requests_total{code=~"5..|4..",route!~"a|b"}[5m]))' })
    ok(r)
    const shown = '{__name__="http_server_requests_total",code=~"5..|4..",route!~"a|b"}'
    expect(r.structured.data.items.find((x: any) => x.selector).selector).toBe(shown)
    expect(r.text).toContain(shown)
  })

  it('suggests functions, metric names and label names', async () => {
    const fn = await rest(h, agent.key, 'validate_query', { expr: 'rat(http_server_requests_total[5m])' })
    expect(fn.structured.data.items[0].suggestions).toContain('rate')
    const metric = await rest(h, agent.key, 'validate_query', { expr: 'rate(http_server_request_total[5m])' })
    const m = metric.structured.data.items.find((x: any) => x.code === 'unknown-metric')
    expect(m.suggestions[0]).toBe('http_server_requests_total')
    const label = await rest(h, agent.key, 'validate_query', { expr: 'rate(http_server_requests_total{servce="checkout"}[5m])' })
    expect(label.structured.data.items.find((x: any) => x.code === 'unknown-label').suggestions[0]).toBe('service')
  })

  it('warns about rate() on a gauge and histogram_quantile without le', async () => {
    const g = await rest(h, agent.key, 'validate_query', { expr: 'rate(node_load5[5m])' })
    expect(g.structured.data.items.map((x: any) => x.code)).toContain('rate-on-gauge')
    const le = await rest(h, agent.key, 'validate_query', { expr: 'histogram_quantile(0.9, sum by (route) (rate(http_server_request_duration_seconds_bucket[5m])))' })
    expect(le.structured.data.items.map((x: any) => x.code)).toContain('histogram-without-le')
  })

  it('knows every way to lose the buckets of a histogram, and none that keeps them', async () => {
    const codes = async (expr: string) => (await rest(h, agent.key, 'validate_query', { expr })).structured.data.items.map((x: any) => x.code).filter((c?: string) => c?.startsWith('histogram') || c?.startsWith('quantile'))
    const rate = 'rate(http_server_request_duration_seconds_bucket{service="checkout"}[5m])'
    for (const inner of [`sum(${rate})`, `sum by (route) (${rate})`, `sum without (le) (${rate})`, `(sum(${rate}))`, `sum(${rate}) * 60`, `avg by () (${rate})`, `sum by (le) (sum(${rate}))`, `topk(5, max(${rate}))`]) {
      expect(await codes(`histogram_quantile(0.99, ${inner})`), inner).toEqual(['histogram-without-le'])
    }
    // The last is a native histogram's: it has no such label.
    for (const inner of [rate, `sum by (le) (${rate})`, `sum by (route, le) (${rate})`, `sum without (route) (${rate})`, `topk(5, ${rate})`, 'sum(rate(http_server_request_duration_seconds[5m]))']) {
      expect(await codes(`histogram_quantile(0.99, ${inner})`), inner).toEqual([])
    }
    expect(await codes(`histogram_quantile(99, sum by (le) (${rate}))`)).toEqual(['quantile-range'])
  })

  it('the cost estimate includes the query service\'s own plan (/api/v1/plan): one call with the caller\'s credential, nothing run', async () => {
    const calls = h.prom.calls.length
    const r = await rest(h, agent.key, 'validate_query', { expr: 'sum by (service) (rate(http_server_requests_total{env="prod"}[5m]))', from: 'now-1h' })
    ok(r)
    const mine = h.prom.calls.slice(calls)
    expect(mine.filter((c) => c.path === '/api/v1/plan').map((c) => c.tenant)).toEqual([t.tenant])
    expect(mine.some((c) => c.path === '/api/v1/query' || c.path === '/api/v1/query_range')).toBe(false)
    expect(r.structured.estimate.plan).toMatchObject({ execution: 'single', filesToRead: 0, bytesToRead: 0, seriesEstimate: expect.any(Number), refused: null })
    expect(r.structured.estimate.plan.seriesEstimate).toBeGreaterThan(0)
    expect(r.text).toMatch(/Plan \(the query service's own, from one ledger read and the series files; rows still in the shards are not counted\): single execution; 0 file\(s\) to read of 0 listed \(0 skipped\), 0 bytes, up to 0 samples to decode, about \d+ series; within the limits\./)
  })

  it('a refusal the plan foresees is a warning: the query is valid, and too much', async () => {
    h.prom.options.planRefusals = { http_server_requests_total: 'query exceeded limit max_files: 2,345 data files to read, the limit is 2,000. Narrow the time range.' }
    try {
      const r = await rest(h, agent.key, 'validate_query', { expr: 'rate(http_server_requests_total[5m])', from: 'now-30d' })
      ok(r)
      expect(r.structured.valid).toBe(true)
      expect(r.structured.data.items.find((x: any) => x.code === 'would-be-refused').message).toMatch(/max_files/)
      expect(r.structured.estimate.plan.refused).toBe('execution')
    } finally {
      delete h.prom.options.planRefusals
    }
    h.prom.options.planWarnings = { http_server_requests_total: ['the query loads between 10 and 3,000,000 samples; the limit max_samples is 2,000,000'] }
    try {
      const r = await rest(h, agent.key, 'validate_query', { expr: 'rate(http_server_requests_total[5m])' })
      ok(r)
      expect(r.structured.valid).toBe(true)
      expect(r.structured.data.items.filter((x: any) => x.code === 'may-pass-limit').map((x: any) => [x.severity, /max_samples is 2,000,000/.test(x.message)])).toEqual([['warning', true]])
      expect(r.structured.data.items.some((x: any) => x.code === 'would-be-refused')).toBe(false)
    } finally {
      delete h.prom.options.planWarnings
    }
  })

  it('the verdict is the engine\'s, also where this server\'s own parser would say otherwise', async () => {
    const good = 'rate(http_server_requests_total[5m])'
    const odd = 'http_server_requests_total smoothed'
    h.prom.options.planSays = {
      [odd]: null,
      [good]: [400, 'bad_data', 'invalid parameter "query": parse error: unknown function with name \'rate\''],
      'x{a="b"}': [422, 'unsupported', 'unsupported: something'],
      'holt_winters(': [400, 'bad_data', 'invalid parameter "query": parse error: unknown function with name \'holt_winters\''],
    }
    try {
      // Fine for the engine, not for this parser: valid, and the answer says that the names were not looked at.
      const a = await rest(h, agent.key, 'validate_query', { expr: odd })
      ok(a)
      expect([a.structured.valid, a.structured.data.items.map((x: any) => [x.severity, x.code])]).toEqual([true, [['info', 'not-checked']]])
      expect(a.text).toMatch(/^validate_query: valid PromQL; 0 error/)
      // The other way round: invalid, in the engine's words; there is no place to point at.
      const b = await rest(h, agent.key, 'validate_query', { expr: good })
      ok(b)
      expect([b.structured.valid, b.structured.resultType, b.structured.estimate.plan]).toEqual([false, null, null])
      expect(b.structured.data.items).toEqual([{ severity: 'error', code: 'syntax', message: "parse error: unknown function with name 'rate'" }])
      // What the engine does not have is not a syntax error.
      const c = await rest(h, agent.key, 'validate_query', { expr: 'x{a="b"}' })
      ok(c)
      expect([c.structured.valid, c.structured.data.items[0].code]).toEqual([false, 'unsupported'])
      // Both refuse it: the engine's words, this parser's place and suggestion.
      const d = await rest(h, agent.key, 'validate_query', { expr: '1 + holt_winters(http_server_requests_total[5m], 0.5, 0.5)' })
      ok(d)
      expect(d.structured.data.items[0]).toMatchObject({ code: 'syntax', message: "1:5: parse error: unknown function with name 'holt_winters'", position: { offset: 4, line: 1, column: 5 }, suggestions: ['double_exponential_smoothing'] })
      expect(d.structured.data.items[0].caret).toMatch(/\n {4}\^{12}\n$/)
      // The engine names the place: that one is shown, and not where this parser stops.
      const placed = 'up +\n  x smoothed'
      h.prom.options.planSays[placed] = [400, 'bad_data', '2:5: parse error: unexpected identifier "smoothed"']
      const e = await rest(h, agent.key, 'validate_query', { expr: placed })
      ok(e)
      expect(e.structured.data.items[0]).toMatchObject({ code: 'syntax', message: '2:5: parse error: unexpected identifier "smoothed"', position: { offset: 9, line: 2, column: 5 } })
      expect(e.structured.data.items[0].caret).toMatch(/^ {2}x smoothed\n {4}\^+\n$/)
    } finally {
      delete h.prom.options.planSays
    }
  })

  it('no answer from the engine is no verdict: an error, as query gives it', async () => {
    const expr = 'rate(http_server_requests_total[5m])'
    try {
      for (const [says, status] of [
        [[503, 'unavailable', 'try again'], 502],
        [[503, 'timeout', 'query timed out'], 502],
        [[403, 'forbidden', 'no'], 403],
        [[400, 'bad_data', 'invalid parameter "end": too far away'], 400],
      ] as const) {
        h.prom.options.planSays = { [expr]: [...says] as [number, string, string] }
        const r = await rest(h, agent.key, 'validate_query', { expr })
        expect([r.status, r.structured.error?.code, 'valid' in r.structured], says[1]).toEqual([status, 'query-failed', false])
      }
      delete h.prom.options.planSays
      h.prom.options.noPlan = true
      const r = await rest(h, agent.key, 'validate_query', { expr })
      expect([r.status, r.structured.error.code]).toEqual([422, 'query-failed'])
    } finally {
      delete h.prom.options.planSays
      delete h.prom.options.noPlan
    }
  })
})

describe('query', () => {
  it('returns a digest by default, never raw points, with completeness and an Explore link', async () => {
    const r = await rest(h, agent.key, 'query', { expr: 'sum by (service) (rate(http_server_requests_total{env="prod"}[5m]))', from: 'now-1h' })
    ok(r)
    expect(r.structured.format).toBe('digest')
    expect(r.structured.complete).toBe(true)
    expect(r.structured.seriesTotal).toBe(3)
    expect(r.text).toMatch(/3 series, \d+ outlier\(s\); complete\./)
    for (const item of r.structured.data.items) {
      expect(item).not.toHaveProperty('values')
      expect(item).not.toHaveProperty('points', expect.any(Array))
      expect(typeof item.last).toBe('number')
    }
    const link = new URL(r.structured.data.link)
    expect(link.origin + link.pathname).toBe('https://viz.bitcru.sh/explore')
    expect(link.searchParams.get('q')).toBe('sum by (service) (rate(http_server_requests_total{env="prod"}[5m]))')
    expect(Number(link.searchParams.get('to'))).toBe(NOW * 1000)
    expect(Number(link.searchParams.get('from'))).toBe((NOW - 3600) * 1000)
  })

  it('instant, scalar, table and series formats', async () => {
    const inst = await rest(h, agent.key, 'query', { expr: 'sum by (cell) (viz_shard_oldest_unflushed_seconds)', instant: true })
    ok(inst)
    expect(inst.structured.resultType).toBe('vector')
    const sc = await rest(h, agent.key, 'query', { expr: 'scalar(sum(kube_node_info))', instant: true })
    expect(sc.structured.data.items[0].value).toBe(4)
    const table = await rest(h, agent.key, 'query', { expr: 'viz_shard_oldest_unflushed_seconds', format: 'table' })
    expect(table.structured.data.items[0].values).toHaveLength(24)
    const raw = await rest(h, agent.key, 'query', { expr: 'viz_shard_oldest_unflushed_seconds', format: 'series', step: '1m', max_tokens: 400 })
    expect(raw.structured.truncated).toBe(true)
    expect(raw.structured.data.items[0].points.length).toBeLessThanOrEqual(60)
  })

  it('no data is said plainly', async () => {
    const r = await rest(h, agent.key, 'query', { expr: 'http_server_requests_total{service="nope"}' })
    ok(r)
    // It says what is known: nothing came back. That no series matched is only one of the reasons.
    expect(r.text).toMatch(/No data: the query returned no series over this range\. Usual reasons: .*histogram_quantile\(\) over buckets without "le"/)
    // In every format, and in the structured copy too.
    for (const format of ['digest', 'table', 'series']) {
      const x = await rest(h, agent.key, 'query', { expr: 'no_such_metric_total', format, max_tokens: 200 })
      expect(x.text, format).toMatch(/No data: the query returned no series/)
      expect(x.structured.explanation, format).toMatch(/^No data: the query returned no series over this range\. Usual reasons: /)
    }
  })

  it('a query the service rejects comes back with its message as data and a position', async () => {
    const r = await rest(h, agent.key, 'query', { expr: 'sum(rate(http_server_requests_total[5m]' })
    expect(r.status).toBe(400)
    expect(r.structured.error.code).toBe('query-failed')
    expect(r.text).toMatch(/```viz-data [0-9a-f]{8}\nerror \(bad_data\)/)
    // The place is the engine's, with a caret under it.
    expect(r.text).toMatch(/: 1:40: parse error: .*\nsum\(rate\(http_server_requests_total\[5m\]\n {39}\^\n/)
  })

  it('more series than the limit: the largest are digested and the rest counted', async () => {
    const small = harness({ deps: { limits: { maxSeries: 5 } } })
    telemetry(small, t.tenant)
    const r = await rest(small, agent.key, 'query', { expr: 'http_server_requests_total' })
    ok(r)
    expect(r.structured.complete).toBe(false)
    expect(r.structured.seriesTotal).toBe(56)
    expect(r.structured.seriesDigested).toBe(5)
    expect(r.text).toMatch(/partial: 5 of 56 series digested/)
  })

  it('a slow query stops at the call deadline', async () => {
    const slow = harness({ prom: { delayMs: 5000 }, deps: { limits: { deadlineMs: 200 } } })
    telemetry(slow, t.tenant)
    const r = await rest(slow, agent.key, 'query', { expr: 'up' })
    expect(r.structured.error.code).toBe('query-failed')
    expect(r.text).toMatch(/\(timeout\)/)
  })
})

describe('search_dashboards, get_dashboard, list_revisions', () => {
  it('search lists the tenant\'s dashboards with who changed them', async () => {
    const r = await rest(h, agent.key, 'search_dashboards', {})
    ok(r)
    expect(r.structured.data.items.map((x: any) => x.id).sort()).toEqual(['k8s_node_overview', 'service_red'])
    const q = await rest(h, agent.key, 'search_dashboards', { q: 'kubernetes' })
    expect(q.structured.data.items.map((x: any) => x.id)).toEqual(['k8s_node_overview'])
  })

  it('search pages through the control plane\'s pages without loss', async () => {
    const seen: string[] = []
    let cursor: string | undefined
    do {
      const r = await rest(h, agent.key, 'search_dashboards', { limit: 1, ...(cursor ? { cursor } : {}) })
      ok(r)
      seen.push(...r.structured.data.items.map((x: any) => x.id))
      cursor = r.structured.cursor ?? undefined
      expect(seen.length).toBeLessThan(10)
    } while (cursor)
    expect(seen.sort()).toEqual(['k8s_node_overview', 'service_red'])
  })

  it('get_dashboard in three views, with the revision to write against', async () => {
    const outline = await rest(h, agent.key, 'get_dashboard', { id: 'service_red' })
    ok(outline)
    expect(outline.structured.view).toBe('outline')
    expect(outline.structured.revision).toMatch(/^[0-9a-f]{32}$/)
    expect(outline.text).toMatch(/panel error_ratio \| stat \| Error ratio \| unit ratio \| thresholds >0.001 warn, >0.01 crit/)
    const spec = await rest(h, agent.key, 'get_dashboard', { id: 'service_red', view: 'spec', max_tokens: 32000 })
    ok(spec)
    expect(spec.structured.truncated).toBe(false)
    expect(spec.structured.data.items.map((x: any) => x.path)).toContain('/panels/error_ratio')
    const resolved = await rest(h, agent.key, 'get_dashboard', { id: 'service_red', view: 'resolved', variables: { service: 'payments' } })
    expect(resolved.text).toMatch(/service=\\?"payments\\?"/)
  })

  it('unknown and malformed ids', async () => {
    const r = await rest(h, agent.key, 'get_dashboard', { id: 'nope' })
    expect(r.status).toBe(404)
    const bad = await rest(h, agent.key, 'get_dashboard', { id: 'Not An Id' })
    expect(bad.status).toBe(400)
    expect(bad.structured.error.code).toBe('invalid-arguments')
  })

  it('list_revisions says who did what', async () => {
    const cur = await rest(h, agent.key, 'get_dashboard', { id: 'k8s_node_overview', view: 'spec' })
    const patch = await controlCall(t.admin, 'PATCH', '/dashboards/k8s_node_overview', { ops: [{ op: 'replace', path: '/metadata/title', value: 'Kubernetes nodes' }], baseRevision: cur.structured.revision, message: 'Shorter title' })
    expect(patch.status).toBe(200)
    const r = await rest(h, agent.key, 'list_revisions', { id: 'k8s_node_overview' })
    ok(r)
    expect(r.structured.current).toBe(2)
    expect(r.structured.data.items[0]).toMatchObject({ number: 2, kind: 'patch', message: 'Shorter title' })
    expect(r.text).toMatch(/#2 [0-9a-f]{32} \|/)
  })
})

describe('get_schema and the schema resources', () => {
  it('pages concatenate to exactly the slice getSchema returns', async () => {
    let cursor: string | undefined
    let text = ''
    let pages = 0
    do {
      const r = await rest(h, reader.key, 'get_schema', { kind: 'dashboard', max_tokens: 1000, ...(cursor ? { cursor } : {}) })
      ok(r)
      for (const it of r.structured.data.items) text += it.text
      cursor = r.structured.cursor ?? undefined
      expect(++pages).toBeLessThan(200)
    } while (cursor)
    const s = getSchema('dashboard')
    expect(JSON.parse(text)).toEqual(JSON.parse(JSON.stringify({ schema: s.schema, example: s.example, units: s.units, builtins: s.builtins, catalog: s.catalog })))
    expect(pages).toBeGreaterThan(3)
  })
})

describe('monitors', () => {
  it('need monitors:read', async () => {
    const r = await rest(h, agent.key, 'list_monitors', {})
    expect(r.status).toBe(403)
    expect(r.structured.error.code).toBe('missing-scope')
  })

  it('list firing first, and get one with its alerts and history', async () => {
    // A key the control plane issues with the ruler's scope (no stand-in: control knows monitors:read).
    const k = await makeKey(t.admin, ['read', 'monitors:read'], { kind: 'agent' })
    const list = await rest(h, k.key, 'list_monitors', {})
    ok(list)
    expect(list.structured.data.items.map((x: any) => x.state)).toEqual(['firing', 'ok'])
    expect(list.text).toMatch(/\[FIRING\] Checkout errors \(mon_00000000000000a1\) \| > 1% for 5m \| value 0.06/)
    const one = await rest(h, k.key, 'get_monitor', { id: 'mon_00000000000000a1' })
    ok(one)
    expect(one.structured.data.items[0]).toMatchObject({ state: 'firing', labels: { service: 'checkout' } })
    const missing = await rest(h, k.key, 'get_monitor', { id: 'mon_ffffffffffffffff' })
    expect(missing.status).toBe(404)
  })

  it('every state the ruler can send is shown as itself, those that need a look first', async () => {
    const k = await makeKey(t.admin, ['read', 'monitors:read'], { kind: 'agent' })
    const had = h.ruler.monitors.get(t.tenant)!
    const states = openapi.components.schemas.Monitor.properties.state.enum
    expect(states).toContain('warming')
    h.ruler.monitors.set(t.tenant, states.map((state, i) => ({ view: { ...had[0]!.view, id: `mon_state_${i}`, name: `monitor ${i}`, state: state as 'ok', firingSince: null }, history: [] })))
    try {
      const r = await rest(h, k.key, 'list_monitors', {})
      ok(r)
      expect(r.structured.data.items.map((x: any) => x.state)).toEqual(['firing', 'pending', 'error', 'no_data', 'warming', 'unknown', 'ok'])
      expect(r.structured.counts).toEqual(Object.fromEntries(states.map((s) => [s, 1])))
      expect(r.text).toContain('[WARMING] monitor')
      const one = await rest(h, k.key, 'get_monitor', { id: `mon_state_${states.indexOf('warming')}` })
      expect(one.structured.state).toBe('warming')
    } finally {
      h.ruler.monitors.set(t.tenant, had)
    }
    // An agent learns what the states are from the description.
    const said = toolByName('list_monitors')!.description
    for (const s of states) expect(said, s).toMatch(new RegExp(`\\b${s}\\b`))
  })

  it('without a ruler binding they say so', async () => {
    const k = await makeKey(t.admin, ['read', 'monitors:read'], { kind: 'agent' })
    const none = harness({ deps: { monitors: () => null } })
    const r = await rest(none, k.key, 'list_monitors', {})
    expect(r.status).toBe(501)
    expect(r.structured.error.code).toBe('not-available-yet')
  })
})

describe('annotate, listed until D110 and always refused', () => {
  it('is no longer a tool; a call from an old tool list is told what to do instead, and nothing is asked or written', async () => {
    const before = h.prom.calls.length
    const r = await rest(h, agent.key, 'annotate', { text: 'deploy 42' })
    expect(r.status).toBe(404)
    expect(r.structured.error.code).toBe('unknown-tool')
    expect(r.structured.error.message).toMatch(/annotate is gone/)
    expect(h.prom.calls.length).toBe(before)
    expect((await mcp(h, agent.key, 'annotate', { text: 'deploy 42' }).catch((e: Error) => e)) instanceof Error).toBe(true)
  })
})

describe('the REST surface', () => {
  it('index lists tools with schemas, resources and prompts', async () => {
    const res = await h.fetch(new Request(`${BASE}/api/v1/agent`, { headers: { Authorization: `Bearer ${agent.key}` } }))
    const body = (await res.json()) as any
    expect(res.status).toBe(200)
    expect(body.tools.map((x: any) => x.name)).toContain('preview_dashboard_change')
    expect(body.tools.find((x: any) => x.name === 'query').inputSchema.required).toEqual(['expr'])
    expect(body.prompts).toHaveLength(3)
  })

  it('refuses a tenant in the query string or the arguments', async () => {
    const res = await h.fetch(new Request(`${BASE}/api/v1/agent/tools/query?tenant=other`, { method: 'POST', headers: { Authorization: `Bearer ${agent.key}`, 'Content-Type': 'application/json' }, body: '{"expr":"up"}' }))
    expect(res.status).toBe(400)
    expect(((await res.json()) as any).code).toBe('tenant-not-accepted')
    const r = await rest(h, agent.key, 'query', { expr: 'up', tenant: 'other' })
    expect(r.status).toBe(400)
    expect(r.text).toMatch(/\/tenant is not accepted: the tenant is always the one your credential belongs to/)
  })

  it('unknown tool, wrong method, not JSON', async () => {
    expect((await rest(h, agent.key, 'no_such_tool', {})).status).toBe(404)
    const get = await h.fetch(new Request(`${BASE}/api/v1/agent/tools/query`, { headers: { Authorization: `Bearer ${agent.key}` } }))
    expect(get.status).toBe(405)
    const txt = await h.fetch(new Request(`${BASE}/api/v1/agent/tools/query`, { method: 'POST', headers: { Authorization: `Bearer ${agent.key}`, 'Content-Type': 'text/plain' }, body: 'expr=up' }))
    expect(txt.status).toBe(415)
  })

  it('every error of the JSON API is problem details, whoever refuses: the credential, the route, the body, the tool', async () => {
    const at = (path: string, init: RequestInit = {}, key: string | null = agent.key): Promise<Response> =>
      h.fetch(new Request(`${BASE}/api/v1/agent${path}`, { ...init, headers: { ...(key ? { Authorization: `Bearer ${key}` } : {}), 'Content-Type': 'application/json', ...init.headers } }))
    const got = {
      credential: [401, 'unauthenticated', await at('/tools', {}, null)],
      route: [404, 'not-found', await at('/nope')],
      type: [415, 'not-json', await at('/tools/query', { method: 'POST', body: 'expr=up', headers: { 'Content-Type': 'text/plain' } })],
      json: [400, 'bad-json', await at('/tools/query', { method: 'POST', body: '{' })],
      tool: [404, 'unknown-tool', await at('/tools/no_such_tool', { method: 'POST', body: '{}' })],
      prompt: [400, 'invalid-arguments', await at('/prompts/nope', { method: 'POST', body: '[]' })],
    } as const
    for (const [what, [status, code, res]] of Object.entries(got)) {
      const body = (await res.json()) as any
      expect([res.status, res.headers.get('Content-Type'), body.status, body.code, body.type, body.title, typeof body.detail, typeof body.fix], what)
        .toEqual([status, 'application/problem+json', status, code, `https://viz.bitcru.sh/problems/${code}`, code, 'string', 'string'])
    }
  })

  it('a body that never ends is refused at 1 MiB, and no more of it is read', async () => {
    const e = endless()
    const res = await h.fetch(new Request(`${BASE}/api/v1/agent/tools/query`, { method: 'POST', headers: { Authorization: `Bearer ${agent.key}`, 'Content-Type': 'application/json' }, body: e.body }))
    expect(res.status).toBe(413)
    expect(((await res.json()) as any).error.code).toBe('body-too-large')
    expect(e.asked()).toBeLessThanOrEqual((1 << 20) + (4 * 64 << 10))
    expect(e.cancelled()).toBe(true)
  })

  it('the MCP and REST surfaces give the same result for the same call', async () => {
    const a = await rest(h, agent.key, 'validate_query', { expr: 'rate(http_server_requests_total[5m])' })
    const b = await mcp(h, agent.key, 'validate_query', { expr: 'rate(http_server_requests_total[5m])' })
    expect(b.text).toBe(a.text)
    const strip = (x: any) => ({ ...x, usage: undefined })
    expect(strip(b.structured)).toEqual(strip(a.structured))
  })
})

describe('/healthz', () => {
  it('200 with the key store, the three services and control\'s OAuthIntrospection entrypoint bound, 503 naming what is missing, no credential needed', async () => {
    const fetcher = { fetch: async () => new Response('x') }
    const all = { CONFIG: {} as KVNamespace, QUERY: fetcher, CONTROL: fetcher, RULER: fetcher, OAUTH: {} as never }
    const ask = (over: object = {}, method = 'GET') => createWorker().fetch!(new Request(`${BASE}/healthz`, { method }) as never, { ...all, ...over } as never, {} as never)
    const res = await ask({ VIZ_RELEASE: 'r1' })
    expect([res.status, await res.json()]).toEqual([200, { v: 1, ok: true, release: 'r1', bindings: ['CONFIG', 'QUERY', 'CONTROL', 'RULER', 'OAUTH'], missing: [], absent: [] }])
    const without = await ask({ RULER: undefined, QUERY: undefined })
    expect([without.status, ((await without.json()) as { missing: string[] }).missing]).toEqual([503, ['QUERY', 'RULER']])
    expect(((await (await ask({ OAUTH: undefined })).json()) as { missing: string[] }).missing).toEqual(['OAUTH'])
    expect((await ask({}, 'POST')).status).toBe(405)
  })
})
