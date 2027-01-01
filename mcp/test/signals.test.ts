import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { dataRegions } from '../src/untrusted'
import { httpQueryClient } from '../src/clients'
import type { FakeLine, FakeSpan } from './fake/signals'
import { type CallResult, type Harness, type Key, type TestTenant, NOW, NOW_MS, createDashboard, example, harness, makeKey, mcp, mcpClient, newTenant, reset, rest, telemetry } from './helpers'

/**
 * Traces and logs through `query`, `validate_query` and `search_telemetry` (D110): what an answer
 * says, how it leads to the next call, what an empty one and a refused one tell the agent, what it
 * cost, and who may ask. One trace, and log lines in numbers, have files of their own
 * (traces.test.ts, logs.test.ts); that the tools read the real query service is shown by test/real.
 */

let h: Harness
let t: TestTenant
let k: Key

const id = (n: number): string => n.toString(16).padStart(32, 'a')
const span = (n: number): string => n.toString(16).padStart(16, 'b')
const MIN = 60_000
/** Four traces: a good one, a slow good one, a failed one and one with two failures. */
const SPANS: FakeSpan[] = [
  { traceId: id(1), spanId: span(1), service: 'web', name: 'GET /', start: NOW_MS - 50 * MIN, ms: 12 },
  { traceId: id(2), spanId: span(2), service: 'web', name: 'GET /report', start: NOW_MS - 40 * MIN, ms: 4_200 },
  { traceId: id(3), spanId: span(3), service: 'web', name: 'POST /checkout', start: NOW_MS - 30 * MIN, ms: 340, error: 'bad gateway' },
  { traceId: id(4), spanId: span(4), service: 'web', name: 'POST /checkout', start: NOW_MS - 20 * MIN, ms: 2_300, error: 'bad gateway', attrs: { 'http.response.status_code': '502' } },
  { traceId: id(4), spanId: span(5), parentId: span(4), service: 'payments', name: 'charge', start: NOW_MS - 20 * MIN + 5, ms: 2_200, error: 'no connection' },
  { traceId: id(4), spanId: span(6), parentId: span(4), service: 'inventory', name: 'reserve', start: NOW_MS - 20 * MIN + 1, ms: 3 },
]
const LINES: FakeLine[] = [
  ...Array.from({ length: 30 }, (_, i) => ({ at: NOW_MS - (i + 1) * MIN, stream: { service_name: 'web', env: 'prod' }, meta: { severity_text: 'INFO' }, line: `GET / 200 in ${i} ms` })),
  { at: NOW_MS - 20 * MIN, stream: { service_name: 'payments', env: 'prod' }, meta: { severity_text: 'ERROR', trace_id: id(4), span_id: span(5) }, line: 'charge failed: no connection after 2000 ms' },
  { at: NOW_MS - 21 * MIN, stream: { service_name: 'payments', env: 'staging' }, meta: { severity_text: 'WARN' }, line: 'pool almost full' },
]

const ask = (tool: string, args: Record<string, unknown>, on: Harness = h, key = k.key) => rest(on, key, tool, args)
const traceql = (expr: string, args: Record<string, unknown> = {}, on: Harness = h) => ask('query', { lang: 'traceql', expr, ...args }, on)
const logql = (expr: string, args: Record<string, unknown> = {}, on: Harness = h) => ask('query', { lang: 'logql', expr, ...args }, on)
const items = (r: CallResult): any[] => r.structured.data.items
/** The text outside of the data blocks, and inside of them. */
function parts(r: CallResult): { trusted: string; data: string } {
  let trusted = ''
  let data = ''
  let at = 0
  for (const [a, b] of dataRegions(r.text)) {
    trusted += r.text.slice(at, a)
    data += r.text.slice(a, b)
    at = b
  }
  return { trusted: trusted + r.text.slice(at), data }
}
/** A harness of its own over the same tenant and data. */
function other(prom: Parameters<typeof harness>[0] = {}): Harness {
  const x = harness(prom)
  x.prom.signals.set(t.tenant, { spans: SPANS, lines: LINES })
  return x
}
/** The arguments of the call an answer proposes, as an agent would copy them. */
function nextCall(r: CallResult): [tool: string, args: Record<string, unknown>] {
  const m = /^Next: ([a-z_]+) (\{.*?\})/m.exec(parts(r).trusted)
  expect(m, parts(r).trusted).not.toBeNull()
  return [m![1]!, JSON.parse(m![2]!)]
}
/** The range an error proposes. */
function proposed(r: CallResult): { from: string; to: string } {
  const m = /"from": "([^"]+)", "to": "([^"]+)"/.exec(r.text)
  expect(m, r.text).not.toBeNull()
  return { from: m![1]!, to: m![2]! }
}

beforeAll(async () => {
  reset()
  h = harness()
  t = await newTenant('signals')
  telemetry(h, t.tenant)
  k = await makeKey(t.admin, ['read'], { kind: 'agent' })
})
beforeEach(() => {
  h.prom.signals.set(t.tenant, { spans: SPANS, lines: LINES })
})

describe('a trace search', () => {
  it('has a row for each trace, most recent first, and proposes the one with the most errors', async () => {
    const r = await traceql('{ }')
    expect(r.status).toBe(200)
    expect(items(r).map((x) => [x.traceId, x.start, x.durationMs, x.rootService, x.rootName, x.spans, x.errors])).toEqual([
      [id(4), '2026-11-18T11:40:00.000Z', 2300, 'web', 'POST /checkout', 3, 2],
      [id(3), '2026-11-18T11:30:00.000Z', 340, 'web', 'POST /checkout', 1, 1],
      [id(2), '2026-11-18T11:20:00.000Z', 4200, 'web', 'GET /report', 1, 0],
      [id(1), '2026-11-18T11:10:00.000Z', 12, 'web', 'GET /', 1, 0],
    ])
    expect(items(r)[0].services[0]).toEqual({ service: 'payments', spans: 1, errors: 1 })
    expect(r.structured).toMatchObject({ resultType: 'traces', found: 4, limitReached: false, complete: true })
    const { trusted, data } = parts(r)
    expect(trusted).toContain('4 traces matched')
    expect(data).toContain(`${id(4)} | 2026-11-18T11:40:00.000Z | 2.3s | web: POST /checkout | 3 spans, 2 errors: payments 1 (1 error), web 1 (1 error), inventory 1\n`)
    // What it proposes, called as written, reads that trace.
    const [tool, args] = nextCall(r)
    expect([tool, args.trace_id]).toEqual(['get_trace', id(4)])
    const one = await ask(tool, args)
    expect([one.status, one.structured.spans]).toEqual([200, 3])
  })

  it('of traces without an error it proposes the longest', async () => {
    h.prom.signals.set(t.tenant, { spans: SPANS.slice(0, 2), lines: [] })
    expect(nextCall(await traceql('{ }'))[1].trace_id).toBe(id(2))
  })

  it('says when there can be more than it lists', async () => {
    const r = await traceql('{ }', { limit: 2 })
    expect(items(r).map((x) => x.traceId)).toEqual([id(4), id(3)])
    expect(parts(r).trusted).toContain('the 2 most recent that match; there can be more (raise "limit", or count them with | count_over_time())')
    expect(r.structured).toMatchObject({ limitReached: true, complete: false })
  })

  it('takes at most 200 traces, and says so instead of taking fewer', async () => {
    expect((await traceql('{ }', { limit: 200 })).status).toBe(200)
    const before = h.prom.calls.length
    const r = await traceql('{ }', { limit: 201 })
    expect([r.status, r.structured.error.code]).toEqual([400, 'invalid-arguments'])
    expect(r.text).toContain('at most 200')
    expect(h.prom.calls.length).toBe(before)
  })

  it('names the arguments that do not apply to traces, and answers all the same', async () => {
    const r = await traceql('{ }', { format: 'table', instant: true })
    expect(r.status).toBe(200)
    expect(parts(r).trusted).toMatch(/^Note: format "table" is for numbers, and "instant" is for numbers; this query returns traces\.\n/)
  })
})

describe('numbers from traces', () => {
  it('a function makes numbers: a digest with a series per group, as for PromQL', async () => {
    const r = await traceql('{ status = error } | count_over_time() by (resource.service.name)')
    expect(r.status).toBe(200)
    expect(r.structured).toMatchObject({ resultType: 'matrix', seriesTotal: 2 })
    expect(items(r).map((x) => [x.labels['resource.service.name'], x.last])).toEqual([['web', 2], ['payments', 1]])
    expect(parts(r).trusted).toMatch(/^query: TraceQL, range /)
    expect(parts(r).trusted).toContain('Each point is over the step that ends at it.')
  })

  it('at an instant it is one value over the whole range', async () => {
    const r = await traceql('{ } | rate() by (name)', { instant: true })
    expect(r.structured).toMatchObject({ resultType: 'vector', instant: true })
    expect(parts(r).trusted).toMatch(/^query: TraceQL, one value over /)
    expect(h.prom.calls[h.prom.calls.length - 1]!.path).toBe('/api/metrics/query')
  })

  it('the query service decides what a query returns when its text does not say', async () => {
    // A function this server does not know: read as a search first, and then asked again as numbers.
    const before = h.prom.calls.length
    const r = await traceql('{ } | stddev_over_time(duration) by (name)')
    expect([r.status, r.structured.resultType]).toEqual([200, 'matrix'])
    expect(h.prom.calls.slice(before).map((c) => c.path)).toEqual(['/api/search', '/api/v1/plan', '/api/metrics/query_range'])
    // Words inside a string or a comment say nothing about it.
    for (const expr of ['{ name = "a | rate() b" }', '{ } # | rate()']) {
      const n = h.prom.calls.length
      await traceql(expr)
      expect(h.prom.calls[n]!.path, expr).toBe('/api/search')
    }
  })
})

describe('an answer without a result says why', () => {
  it('a name nobody sends: the near ones, and the services there are', async () => {
    const r = await traceql('{ resource.service.name = "paymants" }')
    // The fake returns every trace for a condition it does not know; ask for one it does.
    expect(r.status).toBe(200)
    h.prom.signals.set(t.tenant, { spans: SPANS.map(({ error: _e, ...x }) => x), lines: LINES })
    const e = await traceql('{ resource.service.name = "paymants" && span.http.response.status = "502" && status = error }')
    expect(e.status).toBe(200)
    expect(e.structured).toMatchObject({ resultType: 'traces', found: 0, complete: true })
    const { trusted, data } = parts(e)
    expect(trusted).toContain('no trace matched. The query names 2 things this range has no data for; near names are below. A condition that needs one of them finds nothing there.')
    expect(data).toContain('no data of a service named "paymants"; near: payments\n')
    expect(data).toContain('no span has the attribute span.http.response.status; near: span.http.response.status_code\n')
    expect(data).toContain('services with data: inventory, payments, web\n')
    expect(e.structured.data.names.findings).toEqual([
      { code: 'unknown-attribute', name: 'span.http.response.status', near: ['span.http.response.status_code'] },
      { code: 'unknown-value', name: 'resource.service.name', value: 'paymants', near: ['payments'] },
    ])
    expect(trusted).not.toContain('Next:')
  })

  it('the same attribute under another scope is what it names first', async () => {
    h.prom.signals.set(t.tenant, { spans: SPANS.map(({ error: _e, ...x }) => x), lines: LINES })
    const r = await traceql('{ resource.http.response.status_code = "502" && status = error }')
    expect(parts(r).data).toContain('no span has the attribute resource.http.response.status_code; near: span.http.response.status_code\n')
  })

  it('names that all exist: the conditions do not meet', async () => {
    h.prom.signals.set(t.tenant, { spans: SPANS.map(({ error: _e, ...x }) => x), lines: LINES })
    const r = await traceql('{ resource.service.name = "web" && status = error }')
    expect(parts(r).trusted).toContain('What it names has data, as far as was looked up; nothing meets all its conditions together. Drop one condition at a time.')
  })

  it('a range without any trace, or any line', async () => {
    const early = { from: NOW - 90_000, to: NOW - 86_400 }
    expect(parts(await traceql('{ }', early)).trusted).toContain('no trace matched. There are no traces at all in this range: widen it, or check that this signal is sent.')
    expect(parts(await logql('{service_name="web"}', early)).trusted).toContain('no line matched. There are no logs at all in this range: widen it, or check that this signal is sent.')
  })

  it('log labels: a label no stream has, a value it does not have, values that do not meet, filters nothing passes', async () => {
    const label = await logql('{service="web"}')
    expect(parts(label).data).toContain('no log stream has the label service; near: service_name\n')
    expect(parts(label).data).toContain('labels of the streams: env, service_name\n')
    const value = await logql('{service_name="pay"}')
    expect(parts(value).data).toContain('no data of a service named "pay"; near: payments\n')
    expect(parts(await logql('{service_name="web", env="staging"}')).trusted).toContain('The labels in the braces match no stream.')
    expect(parts(await logql('{service_name="payments"} |= "nothing says this"')).trusted).toContain('The labels in the braces match 2 streams: what follows them leaves nothing over.')
  })

  it('numbers without a series say it too', async () => {
    const r = await logql('sum by (service_name) (count_over_time({service_name="pay"} [5m]))')
    expect(r.structured).toMatchObject({ resultType: 'matrix', seriesTotal: 0 })
    expect(parts(r).trusted).toContain('near names are below')
    expect(parts(r).data).toContain('near: payments\n')
  })
})

describe('a refusal says what to do next', () => {
  it('too much for one query: refused whole, with a shorter range that works', async () => {
    const tight = other({ prom: { signalMaxSeconds: 900 } })
    for (const [lang, expr] of [['traceql', '{ }'], ['logql', '{service_name="web"}'], ['traceql', '{ } | rate()'], ['logql', 'sum by (level) (count_over_time({service_name="web"} [1m]))']] as const) {
      const r = await ask('query', { lang, expr, from: 'now-6h' }, tight)
      expect([r.status, r.structured.error.code], expr).toEqual([422, 'query-failed'])
      expect(r.text).toContain('nothing was read in part')
      const w = proposed(r)
      expect(r.structured.suggestedRange).toEqual({ from: Date.parse(w.from) / 1000, to: Date.parse(w.to) / 1000 })
      // It ends where the refused one ended, and it fits.
      expect(w.to).toBe('2026-11-18T12:00:00Z')
      expect((await ask('query', { lang, expr, ...w }, tight)).status, expr).toBe(200)
    }
    // Only a trace query is told that its conditions do not make it smaller.
    expect((await traceql('{ }', { from: 'now-6h' }, tight)).text).toContain('every span of the range is read')
    expect((await logql('{a="b"}', { from: 'now-6h' }, tight)).text).toContain('more labels in the braces make a log query smaller')
  })

  it('a limit whose refusal gives no number: a quarter of the range', async () => {
    const full = other({ prom: { signalErrors: { '/api/search': [422, 'query exceeded limit max_decoded_bytes: the spans held take more than 33554432 bytes. Narrow the time range'] } } })
    const w = proposed(await traceql('{ }', { from: 'now-4h' }, full))
    expect(Date.parse(w.to) - Date.parse(w.from)).toBe(3_600_000)
  })

  it('a query that ran out of time', async () => {
    const slow = other({ prom: { signalErrors: { '/loki/': [503, 'query timed out after 30000 ms'] } } })
    const r = await logql('{service_name="web"}', {}, slow)
    expect([r.status, r.structured.error.code]).toEqual([502, 'query-failed'])
    expect(r.text).toContain('did not finish in time; nothing was answered in part')
    expect(proposed(r).to).toBe('2026-11-18T12:00:00Z')
  })

  it('a query of the other language, or of neither: the place, a caret and the form it should have', async () => {
    const swapped = await traceql('{service_name="web"} |= "x"')
    expect([swapped.status, swapped.structured.error.code]).toEqual([400, 'query-failed'])
    const logs = await logql('{ status = error } ')
    expect(logs.status === 400 ? logs.text : '').toContain('call again with "lang": "traceql"')
    const broken = await logql('sum(rate({service_name="web"}[5m]))')
    expect(broken.status).toBe(400)
    expect(parts(broken).data).toMatch(/parse error at line 1, col 1[\s\S]*\nsum\(rate\(\{service_name="web"\}\[5m\]\)\)\n\^\n/)
    expect(parts(broken).trusted).toContain('viz://docs/logql')
    // PromQL is the default, so a log query sent without its language ends there.
    const promql = await ask('query', { expr: '{service_name="web"} |= "x"' })
    expect(promql.status).toBe(400)
    expect(promql.text).toContain('call again with "lang": "logql"')
  })

  it('empty braces are TraceQL unless what follows is LogQL', async () => {
    for (const [expr, lang] of [['{} |= "error"', 'logql'], ['{ } | json', 'logql'], ['{} |~ "x"', 'logql'], ['{} | rate()', 'traceql'], ['{ } | select(name)', 'traceql']] as const) {
      expect((await ask('query', { expr })).text, expr).toContain(`call again with "lang": "${lang}"`)
    }
  })

  it('a query service that plans PromQL only is not taken to say that a query is invalid', async () => {
    const old = other({ prom: { signalErrors: { '/api/v1/plan': [400, 'invalid parameter "query": 1:3: parse error: unexpected character: \'.\''] } } })
    // It also takes a log selector for PromQL, and answers with a plan that names no language.
    const silent = other({ deps: { query: (_e, a) => ({ ...httpQueryClient(h.prom.fetcher, a), signalPlan: async () => ({ ok: true, data: { filesListed: 3, filesToRead: 2, returns: 'numbers' } as never, warnings: [], infos: [], headers: {} }) }) } })
    for (const [lang, expr] of [['traceql', '{ resource.service.name = "web" }'], ['logql', '{service_name="web"}']]) {
      for (const on of [old, silent]) {
        const r = await ask('validate_query', { lang, expr }, on)
        expect([r.status, r.structured.error?.code], r.text).toEqual([501, 'not-available'])
        expect(r.text).toMatch(/This deployment does not plan (?:TraceQL|LogQL) queries\./)
      }
    }
  })

  it('too many series, and a line that cannot be parsed, are told apart: both name series', async () => {
    const said = async (path: string, words: string, f: typeof logql, expr: string) => f(expr, {}, other({ prom: { signalErrors: { [path]: [422, words] } } }))
    const lines = await said('/loki/api/v1/query_range', 'limit exceeded: maximum of series (500) reached for a single query', logql, 'sum by (path) (count_over_time({service_name=~".+"} | json [1m]))')
    const spans = await said('/api/metrics/query_range', 'evaluation error: the query produces more than 10000 series', traceql, '{ } | rate() by (name)')
    for (const r of [lines, spans]) {
      expect([r.status, r.structured.error.code]).toEqual([422, 'query-failed'])
      expect(parts(r).trusted).toContain('The query gives more series than one query may.\nFix: Group by fewer labels, or select less')
    }
    const json = await said('/loki/api/v1/query_range', `pipeline error: 'JSONParserErr' for series: '{service_name="web"}'.\nUse a label filter to intentionally skip this error.`, logql, 'sum(count_over_time({service_name="web"} | json [1m]))')
    expect(json.status).toBe(422)
    expect(parts(json).trusted).toContain('add | __error__="" before the aggregation')
    expect(parts(json).trusted).not.toContain('more series')
  })

  it('a deployment without traces and logs says so, for every tool', async () => {
    const off = other({ prom: { signalsOff: true } })
    for (const [tool, args] of [
      ['query', { lang: 'traceql', expr: '{ }' }], ['query', { lang: 'logql', expr: '{a="b"}' }], ['query', { lang: 'logql', expr: '{a="b"}', format: 'lines' }],
      ['validate_query', { lang: 'traceql', expr: '{ }' }], ['validate_query', { lang: 'logql', expr: '{a="b"}' }],
      ['search_telemetry', { q: 'x', signal: 'traces' }], ['search_telemetry', { q: 'x', signal: 'logs' }],
      ['get_trace', { trace_id: 'abc123' }], ['get_trace', { trace_id: 'abc123', at: '2026-11-18T12:00:00Z' }],
    ] as const) {
      const r = await ask(tool, args, off)
      expect([r.status, r.structured.error?.code], `${tool} ${JSON.stringify(args)}: ${r.text}`).toEqual([501, 'not-available'])
      expect(r.text).toMatch(/This deployment does not answer (?:TraceQL|LogQL) queries/)
    }
  })
})

describe('time', () => {
  it('traces and logs get more of it than metrics, and an answer at its end', async () => {
    const limits = { deadlineMs: 200, signalDeadlineMs: 1500 }
    const slow = other({ prom: { signalDelayMs: 500 }, deps: { limits } })
    expect((await traceql('{ }', {}, slow)).status).toBe(200)
    const stuck = other({ prom: { signalDelayMs: 20_000 }, deps: { limits } })
    const t0 = Date.now()
    const r = await traceql('{ }', {}, stuck)
    expect(Date.now() - t0).toBeLessThan(5000)
    expect([r.status, r.structured.error.code]).toEqual([502, 'query-failed'])
    expect(r.text).toContain('did not finish in time')
  })
})

describe('validate_query', () => {
  it('says what a query returns and what it would read, and runs nothing', async () => {
    const before = h.prom.calls.length
    const fits = { traceql: 'One query may hold 30,000 spans; whether it holds more is known when the traces are read.\n', logql: 'As far as it is in files, it is within the limits on files, bytes and lines.\n' }
    for (const [lang, expr, returns, type] of [
      ['traceql', '{ resource.service.name = "web" }', 'traces (read one with get_trace)', 'traces'],
      ['traceql', '{ } | rate()', 'numbers', 'numbers'],
      ['logql', '{service_name="web"}', 'log lines', 'logs'],
      ['logql', 'sum by (service_name) (count_over_time({service_name="web"} [5m]))', 'numbers', 'numbers'],
    ] as const) {
      const r = await ask('validate_query', { lang, expr })
      expect(r.status).toBe(200)
      expect(r.structured).toMatchObject({ valid: true, lang, resultType: type, estimate: { ran: false, plan: { filesToRead: 3, bytesToRead: 120_000, refused: null } } })
      expect(parts(r).trusted).toContain(`it returns ${returns}.`)
      expect(parts(r).trusted).toContain(fits[lang])
    }
    const paths = new Set(h.prom.calls.slice(before).map((c) => c.path))
    for (const p of ['/api/search', '/api/metrics/query', '/api/metrics/query_range', '/loki/api/v1/query', '/loki/api/v1/query_range', '/api/v1/query', '/api/v1/query_range']) expect([...paths]).not.toContain(p)
  })

  it('a query that is not one: invalid, with the place', async () => {
    const r = await ask('validate_query', { lang: 'traceql', expr: 'up' })
    expect(r.status).toBe(200)
    expect(r.structured).toMatchObject({ valid: false, resultType: null })
    expect(r.structured.data.error).toMatchObject({ code: 'syntax', position: { line: 1, column: 1 } })
    expect(parts(r).data).toMatch(/error syntax: .*\nup\n\^\n/)
  })

  it('names that have no data: which, and what is near, and no guess at what the query finds', async () => {
    const r = await ask('validate_query', { lang: 'logql', expr: '{service_name="pay"}' })
    expect(r.structured.valid).toBe(true)
    expect(parts(r).trusted).toContain('The query names something this range has no data for; near names are below. A condition that needs it finds nothing there.\n')
    expect(r.structured.data.names.findings).toEqual([{ code: 'unknown-value', name: 'service_name', value: 'pay', near: ['payments'] }])
    // A label no stream has, in a condition that also holds without it: the query finds what `web` has.
    const has = await ask('validate_query', { lang: 'logql', expr: '{service_name="web", nosuch=~".*"}' })
    expect(parts(has).trusted).toContain('names something this range has no data for')
    expect(has.structured.data.names).toMatchObject({ findings: [{ code: 'unknown-label', name: 'nosuch' }] })
    expect(parts(await ask('validate_query', { lang: 'logql', expr: '{service_name="web", env="staging"}' })).trusted).toContain('it returns log lines. The labels in the braces match no stream.\n')
    const early = { from: NOW - 90_000, to: NOW - 86_400 }
    expect(parts(await ask('validate_query', { lang: 'logql', expr: '{service_name="web"}', ...early })).trusted).toContain('it returns log lines. There are no logs at all in this range: widen it, or check that this signal is sent.\n')
    expect(parts(await ask('validate_query', { lang: 'logql', expr: '{service_name="web"}' })).trusted).toContain('it returns log lines.\nPlan over ')
  })

  it('that a query fits is said only when all it can hold does', async () => {
    const n = LINES.length
    for (const [signalRowsLimit, words] of [[n - 1, `It may be refused: one query may hold ${n - 1} lines.`], [n, 'As far as it is in files, it is within the limits']] as const) {
      const r = await ask('validate_query', { lang: 'logql', expr: '{service_name="web"}' }, other({ prom: { signalRowsLimit } }))
      expect(r.structured.estimate.plan).toMatchObject({ rowsAtMost: n, rowsLimit: signalRowsLimit, refused: null })
      expect(parts(r).trusted).toContain(words)
    }
    const unflushed = await ask('validate_query', { lang: 'logql', expr: '{service_name="web"}' }, other({ prom: { signalFiles: 0 } }))
    expect(parts(unflushed).trusted).toContain('0 of 0 files to read, 0 B, 0 lines to hold. Nothing of this range is in files yet: how much it holds is known when it is read.\n')
  })

  it('a refusal it foresees comes with a range that should fit', async () => {
    const tight = other({ prom: { signalPlanRefusal: 'query exceeded limit max_log_rows: at least 120000 rows in range, the limit is 30000. Select fewer streams or a shorter range' } })
    const r = await ask('validate_query', { lang: 'logql', expr: '{service_name="web"}', from: 'now-4h' }, tight)
    expect(r.structured).toMatchObject({ valid: true, estimate: { plan: { refused: 'execution' } } })
    expect(parts(r).trusted).toContain('It would be refused, before anything is read.')
    // A quarter of the range would hold the limit; seven tenths of that leave room for what the count missed.
    expect(r.structured.suggestedRange).toEqual({ from: NOW - 1800, to: NOW })
    expect(proposed(r).to).toBe('2026-11-18T12:00:00Z')
  })
})

describe('search_telemetry', () => {
  it('traces: the operations of each service, with an example that finds some', async () => {
    const r = await ask('search_telemetry', { q: 'checkout error', signal: 'traces' })
    expect(r.status).toBe(200)
    expect(items(r)[0]).toEqual({ service: 'web', operation: 'POST /checkout', spans: 2, errors: 2, meanMs: 1320, longestMs: 2300 })
    expect(r.text).toContain('web | POST /checkout | 2 | 2 | 1.32s | 2.3s')
    expect(r.structured.data.services).toEqual([
      { service: 'web', spans: 4, errors: 2, operations: 3 },
      { service: 'payments', spans: 1, errors: 1, operations: 1 },
      { service: 'inventory', spans: 1, errors: 0, operations: 1 },
    ])
    expect(r.structured.data.example).toBe('{ resource.service.name = "web" && name = "POST /checkout" && status = error }')
    const found = await traceql(r.structured.data.example)
    expect(found.structured.found).toBeGreaterThan(0)
  })

  it('logs: the sources, their lines by level, with an example that finds some', async () => {
    const r = await ask('search_telemetry', { q: 'payments', signal: 'logs' })
    expect(r.status).toBe(200)
    expect(items(r)[0]).toMatchObject({ label: 'service_name', value: 'payments', streams: 2, lines: 2, levels: { error: 1, warn: 1 } })
    expect(r.structured.data.example).toBe('{service_name="payments"} | severity_text="ERROR"')
    expect((await logql(r.structured.data.example)).structured.matched).toBe(1)
  })

  describe('logs of any client', () => {
    /** The answer over lines of these streams, `lines` of each; the word is in none of them, so that all are listed. */
    const over = async (streams: [labels: Record<string, string>, lines: number][], prom: Parameters<typeof harness>[0] = {}) => {
      const x = other(prom)
      x.prom.signals.set(t.tenant, { spans: [], lines: streams.flatMap(([stream, n], i) => Array.from({ length: n }, (_, j) => ({ at: NOW_MS - 60_000 - i * 1000 - j, stream, line: `line ${j}` }))) })
      const r = await ask('search_telemetry', { q: 'zzz', signal: 'logs', limit: 50, max_tokens: 32000 }, x)
      expect(r.status, r.text).toBe(200)
      return r
    }
    const rows = (r: CallResult) => items(r).map((x) => [x.label, x.value, x.streams, x.lines])

    it('streams with other labels than service_name are listed by the one that names them best, and counted', async () => {
      const levels = await over([[{ application: 'shop', env: 'prod', level: 'error' }, 3], [{ application: 'shop', env: 'prod', level: 'info' }, 9]])
      expect(rows(levels)).toEqual([['application', 'shop', 2, 12]])
      expect(items(levels)[0].levels).toEqual({ error: 3, info: 9 })
      expect(levels.structured.data.example).toBe('{application="shop"} | level="error"')
      // None of the labels it knows: the one every stream has, of two such the one that tells them apart.
      const pods = await over([[{ pod: 'checkout-7f9', cluster: 'eu' }, 4], [{ pod: 'checkout-a01', cluster: 'eu' }, 5]])
      expect(rows(pods)).toEqual([['pod', 'checkout-a01', 1, 5], ['pod', 'checkout-7f9', 1, 4]])
      expect(parts(pods).trusted).toContain(': 2 sources, 2 streams, 9 lines. ')
      // Only a level: that is still something to select them by.
      expect(rows(await over([[{ level: 'error' }, 2]]))).toEqual([['level', 'error', 1, 2]])
      // Each stream under one label, and all of the lines.
      const mixed = await over([[{ service_name: 'web', app: 'x' }, 1], [{ app: 'shop', host: 'h1' }, 20], [{ host: 'h1' }, 300], [{ rack: 'r7', zone: 'a' }, 4000]])
      expect(rows(mixed).sort()).toEqual([['app', 'shop', 1, 20], ['host', 'h1', 1, 300], ['rack', 'r7', 1, 4000], ['service_name', 'web', 1, 1]])
      expect(parts(mixed).trusted).toContain(': 4 sources, 4 streams, 4,321 lines. ')
    })

    it('whatever the labels: every stream and every line is in the totals, or is said not to be', async () => {
      const names = ['service_name', 'app', 'job', 'host', 'name', 'pod', 'zone', 'rack', 'level', 'severity', 'k1', 'k2', 'k3', 'k4', 'k5']
      let seed = 11
      const pick = (n: number): number => (seed = (seed * 48271) % 2147483647) % n
      let without = 0
      for (let i = 0; i < 60; i++) {
        const streams = Array.from({ length: 1 + pick(12) }, (_, j): [Record<string, string>, number] => [{ [names[pick(names.length)]!]: `v${pick(3)}`, [names[pick(names.length)]!]: `w${pick(3)}`, ...(pick(3) ? {} : { [names[pick(names.length)]!]: `x${j}` }) }, 1 + pick(5)])
        const r = await over(streams)
        const all = new Map(streams.map(([labels]) => [JSON.stringify(Object.entries(labels).sort()), 0]))
        for (const [labels, n] of streams) all.set(JSON.stringify(Object.entries(labels).sort()), all.get(JSON.stringify(Object.entries(labels).sort()))! + n)
        const where = `${JSON.stringify(streams)}\n${r.text}`
        const left = r.structured.streamsWithoutSource as number
        expect(items(r).reduce((a, x) => a + x.streams, 0) + left, where).toBe(all.size)
        const lines = items(r).reduce((a, x) => a + x.lines, 0)
        const sent = [...all.values()].reduce((a, n) => a + n, 0)
        if (left) {
          without++
          expect(lines).toBeLessThan(sent)
          expect(parts(r).trusted).toMatch(/ \d+ more streams? (?:is|are) not among them, nor in these counts: their labels are below\. /)
          expect(parts(r).data).toMatch(/^labels of the \d+ streams? without a source: [a-z0-9]/m)
        } else expect(lines, where).toBe(sent)
        expect(r.text).not.toContain('There are no logs')
      }
      expect(without).toBeGreaterThan(0)
      expect(without).toBeLessThan(30)
    })

    it('labels that are called like something every object has are labels like others', async () => {
      const r = await over([[{ constructor: 'shop' }, 3], [{ toString: 'x', zone: 'a' }, 4], [{ zone: 'a' }, 5]] as unknown as [Record<string, string>, number][])
      expect(rows(r).sort()).toEqual([['constructor', 'shop', 1, 3], ['zone', 'a', 2, 9]])
    })

    it('lines that cannot be counted are not shown as none', async () => {
      const r = await over([[{ service_name: 'web' }, 7], [{ app: 'shop' }, 5]], { prom: { signalErrors: { '{app=~".+", service_name=""}': [422, 'query exceeded limit max_log_rows: at least 90000 rows in range, the limit is 30000'] } } })
      expect(rows(r).sort()).toEqual([['app', 'shop', 1, null], ['service_name', 'web', 1, 7]])
      expect(parts(r).trusted).toContain(': 2 sources, 2 streams, 7 lines (of 1 source; the lines of 1 could not be counted). ')
      expect(parts(r).data).toContain('app="shop" | 1 | - | - |')
      expect(parts(r).data).toContain('lines could not be counted for app: query exceeded limit max_log_rows')
    })

    it('there are none only when no stream has a label', async () => {
      const r = await over([])
      expect(parts(r).trusted).toContain('There are no logs in this range')
    })
  })

  it('words that match nothing: everything there is', async () => {
    const r = await ask('search_telemetry', { q: 'zzz', signal: 'traces' })
    expect(r.structured.matches).toBe(0)
    expect(parts(r).trusted).toContain('No operation has these words; all are listed.')
    expect(items(r).length).toBe(5)
  })

  it('more than one query may read: a shorter range at the end, and it says which', async () => {
    const tight = other({ prom: { signalMaxSeconds: 1500 } })
    for (const signal of ['traces', 'logs']) {
      const r = await ask('search_telemetry', { q: 'web', signal, from: 'now-6h' }, tight)
      expect(r.status, r.text).toBe(200)
      expect(r.structured.shortened).toBe(true)
      expect(r.structured.range.end).toBe(NOW)
      expect(r.structured.range.end - r.structured.range.start).toBeLessThanOrEqual(1500)
      expect(parts(r).trusted).toContain('(the most recent part of ')
    }
  })

  it('names that hold ids, more than one query may return: a shorter range, and when that is not enough, what to ask for', async () => {
    const many = other({ prom: { signalMaxSeries: 40 } })
    const span = (i: number, at: number): FakeSpan => ({ traceId: id(i + 1000), spanId: 'e1'.repeat(8), service: 'web', name: `GET /order/${i}`, start: at, ms: 5 })
    many.prom.signals.set(t.tenant, { spans: Array.from({ length: 120 }, (_, i) => span(i, NOW_MS - 1000 - i * 30_000)), lines: [] })
    const r = await ask('search_telemetry', { q: 'order', signal: 'traces' }, many)
    expect(r.status, r.text).toBe(200)
    expect(r.structured.shortened).toBe(true)
    expect(parts(r).trusted).toContain('(the most recent part of ')
    many.prom.signals.set(t.tenant, { spans: Array.from({ length: 120 }, (_, i) => span(i, NOW_MS - 1000 - i)), lines: [] })
    const none = await ask('search_telemetry', { q: 'order', signal: 'traces' }, many)
    expect(none.status).toBe(422)
    expect(parts(none).trusted).toContain('Fix: Ask for a much shorter range with "from" and "to", or query one service by name.')
  })

  it('without a signal it searches metrics, as it always did', async () => {
    const [a, b] = [await ask('search_telemetry', { q: 'http requests' }), await ask('search_telemetry', { q: 'http requests', signal: 'metrics' })]
    expect(a.structured.data.items.map((x: any) => x.name)).toContain('http_server_requests_total')
    expect(b.structured.data).toEqual(a.structured.data)
  })
})

describe('what it cost', () => {
  it('is in the last line and in usage, summed over the queries of the call', async () => {
    const one = await traceql('{ }')
    expect(one.structured.usage).toMatchObject({ queries: 1, bytes: 120_000, rows: 400 })
    expect(parts(one).trusted.trimEnd().endsWith('Cost: 1 query, 120 kB of stored files read, 400 rows held.')).toBe(true)
    const found = await ask('search_telemetry', { q: 'web', signal: 'traces' })
    const asked = found.structured.usage.upstreamCalls
    expect(asked).toBeGreaterThan(1)
    expect(found.structured.usage).toMatchObject({ bytes: asked * 120_000, rows: asked * 400 })
  })
})

describe('who may ask', () => {
  it('a credential without read gets no trace and no line, and nothing is asked for it', async () => {
    const none = await makeKey(t.admin, ['dashboards:read'], { kind: 'agent' })
    const before = h.prom.calls.length
    // read_dashboard among them: it may see the dashboard, and not the data in its panels.
    for (const [tool, args] of [['query', { lang: 'traceql', expr: '{ }' }], ['query', { lang: 'logql', expr: '{a="b"}' }], ['validate_query', { lang: 'logql', expr: '{a="b"}' }], ['search_telemetry', { q: 'web', signal: 'logs' }], ['get_trace', { trace_id: id(4) }], ['read_dashboard', { id: 'service_red' }]] as const) {
      const r = await ask(tool, args, h, none.key)
      expect([r.status, r.structured.error.code], tool).toEqual([403, 'missing-scope'])
      expect(r.text).not.toContain('payments')
    }
    expect(h.prom.calls.length).toBe(before)
    // Over MCP a key sees only the tools it may call.
    const client = await mcpClient(h, none.key)
    const names = (await client.listTools()).tools.map((x) => x.name)
    await client.close()
    expect(names).toContain('get_dashboard')
    for (const n of ['query', 'get_trace', 'search_telemetry']) expect(names).not.toContain(n)
  })
})

describe('both surfaces', () => {
  it('answer the same', async () => {
    const same = ({ usage: _u, cursor: _c, ...x }: any) => x
    for (const [tool, args] of [
      ['query', { lang: 'traceql', expr: '{ status = error }' }], ['query', { lang: 'traceql', expr: '{ } | rate() by (name)' }],
      ['query', { lang: 'traceql', expr: '{ resource.service.name = "nobody" && status = error }', from: 'now-10m' }],
      ['validate_query', { lang: 'traceql', expr: '{ span.x = "y" }' }], ['validate_query', { lang: 'logql', expr: '{' }],
      ['search_telemetry', { q: 'web', signal: 'traces' }], ['search_telemetry', { q: 'web', signal: 'logs' }],
    ] as const) {
      const [a, b] = [await ask(tool, args), await mcp(h, k.key, tool, args)]
      const { ok: _ok, tool: _t, ...api } = a.structured
      const { ok: _ok2, tool: _t2, ...proto } = b.structured
      expect(same(proto), `${tool} ${JSON.stringify(args)}`).toEqual(same(api))
    }
  })
})

describe('dashboards with traces and logs', () => {
  it('a panel of TraceQL or LogQL numbers is evaluated; one that lists traces or lines says so', async () => {
    const spec = example('service_red', 'signals_board')
    const [first, second, third] = Object.keys(spec.panels).filter((p) => spec.panels[p].kind === 'timeseries')
    for (const [p, lang, expr] of [[first, 'traceql', '{ status = error } | count_over_time() by (resource.service.name)'], [second, 'logql', 'sum by (service_name) (count_over_time({service_name="payments"} [5m]))'], [third, 'traceql', '{ status = error }']] as const) {
      const q = spec.panels[p!].queries[0]
      spec.queries[q] = { lang, expr }
      spec.panels[p!].queries = [q]
      delete spec.panels[p!].thresholds
    }
    await createDashboard(t.admin, spec)
    const reader = await makeKey(t.admin, ['read', 'dashboards:read'], { kind: 'agent' })
    const r = await ask('read_dashboard', { id: 'signals_board', panels: [first, second, third], max_tokens: 8000 }, h, reader.key)
    expect(r.status, r.text).toBe(200)
    const byId = Object.fromEntries((r.structured.data.panels as any[]).map((p) => [p.id, p]))
    expect(byId[first!].series.map((x: any) => x.labels['resource.service.name']).sort()).toEqual(['payments', 'web'])
    expect(byId[second!].series.map((x: any) => x.labels.service_name)).toEqual(['payments'])
    expect([byId[third!].badge, byId[third!].problem.kind]).toEqual(['NOT NUMBERS', 'list'])
    expect(byId[third!].problem.text).toContain('lists traces')
    expect(r.text).toMatch(new RegExp(`^## \\[NOT NUMBERS\\] [^\\n]* — ${third} `, 'm'))
    expect(r.text).toContain(byId[third!].problem.text)
    expect(r.text).not.toMatch(/no data/i)
    // A panel that cannot be a number is not a failure: the read is complete.
    expect(r.structured.complete).toBe(true)
    // Its costs are counted with the metrics'.
    expect(r.structured.usage.bytes).toBeGreaterThanOrEqual(240_000)
  })
})
