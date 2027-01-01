import fc from 'fast-check'
import { beforeAll, describe, expect, it } from 'vitest'
import { TABLE_BUCKETS, tableStep } from '../src/args'
import { emptyReason, lookedAt } from '../src/tools/names'
import { edgesText } from '../src/tools/numbers'
import { dataRegions } from '../src/untrusted'
import type { FakeLine, FakeSpan } from './fake/signals'
import { type CallResult, type Harness, type TestTenant, NOW, NOW_MS, createDashboard, example, harness, makeKey, newTenant, reset, rest, telemetry } from './helpers'

/**
 * What an answer lets its reader take for true (D110). An agent reads the text and nothing else, so a
 * number that stands for less than it seems to, a word that sounds like a finding, and rows that repeat
 * each other are mistakes of the answer.
 */

let h: Harness
let t: TestTenant
let k: string
let store: ReturnType<typeof telemetry>

beforeAll(async () => {
  reset()
  h = harness()
  t = await newTenant('reading')
  store = telemetry(h, t.tenant)
  k = (await makeKey(t.admin, ['read', 'dashboards:read', 'monitors:read'], { kind: 'agent' })).key
  store.add({ __name__: 'busy_total' }, () => 1, 'counter')
  for (let i = 0; i < 6; i++) store.add({ __name__: 'apart', pod: `p${i}` }, () => (i === 5 ? 900 : 10 + i))
})

const MIN = 60_000
const id = (n: number): string => n.toString(16).padStart(32, 'a')
const span = (n: number): string => n.toString(16).padStart(16, 'b')
const has = (spans: FakeSpan[], lines: FakeLine[] = []) => h.prom.signals.set(t.tenant, { spans, lines })
const query = async (expr: string, args: Record<string, unknown> = {}, on: Harness = h): Promise<CallResult> => rest(on, k, 'query', { expr, ...args })
const items = (r: CallResult): any[] => r.structured.data.items
/** The text outside of the data blocks, and the lines inside of them. */
function parts(r: CallResult): { trusted: string; lines: string[] } {
  let trusted = ''
  let data = ''
  let at = 0
  for (const [a, b] of dataRegions(r.text)) {
    trusted += r.text.slice(at, a)
    data += r.text.slice(a, b)
    at = b
  }
  return { trusted: trusted + r.text.slice(at), lines: data.split('\n') }
}

describe('a table', () => {
  it('without a step, its points fill its buckets, and the buckets the range', () => {
    for (const [width, step] of [[21_600, 900], [3600, 300], [1500, 75], [10_800, 600], [86_400, 3600], [30 * 86_400, 108_000], [300, 15], [60, 15], [10, 10]] as const) expect([width, tableStep(0, width)]).toEqual([width, step])
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 4_000_000 }), (width) => {
        const step = tableStep(1_000, 1_000 + width)
        expect(width / step).toBeLessThanOrEqual(TABLE_BUCKETS)
        // Only a width that no such number of equal whole seconds makes up leaves a rest, of less than one bucket.
        if (width % step) {
          const most = Math.min(TABLE_BUCKETS, Math.floor(width / 15))
          for (let n = most; n >= most / 2; n--) expect(width % n).not.toBe(0)
        }
      }),
    )
  })

  it('holds all of a count, each bucket with its own time', async () => {
    const lines = Array.from({ length: 359 }, (_, i): FakeLine => ({ at: NOW_MS - 360 * MIN + (i + 1) * MIN - 1, stream: { service_name: 'web' }, line: `line ${i}` }))
    has([], lines)
    const table = await query('sum by (service_name) (count_over_time({service_name="web"}[15m]))', { lang: 'logql', from: 'now-6h', format: 'table' })
    expect(table.structured.range.step).toBe(900)
    expect(items(table)[0].values).toEqual([...Array(23).fill(15), 14])
    expect(table.structured.data.bucketEnds).toEqual(Array.from({ length: 24 }, (_, i) => NOW - 21_600 + (i + 1) * 900))
    expect(parts(table).trusted).toContain('1 series × 24 bucket(s) of 15m (the value at the end of each); complete.')
    const counter = await query('sum(increase(busy_total[15m]))', { from: 'now-6h', format: 'table' })
    expect(counter.structured.range.step).toBe(900)
    expect(items(counter)[0].values).toHaveLength(24)
  })

  it('says what a finer step leaves out, a window shorter than the step, and an end without a point', async () => {
    const fine = await query('busy_total', { from: 'now-6h', step: '5m', format: 'table' })
    expect(parts(fine).trusted).toContain('× 24 bucket(s) of 15m (the last of 3 points in each; the others are not shown); complete.')
    const points = items(await query('busy_total', { from: 'now-6h', step: '5m', format: 'series', max_tokens: 32_000 })).flatMap((x) => x.points) as [number, number][]
    expect(items(fine)[0].values).toEqual((fine.structured.data.bucketEnds as number[]).map((e) => points.find(([at]) => at === e)![1]))
    const uneven = await query('busy_total', { from: 'now-5h', step: '11m', format: 'table' })
    expect(parts(uneven).trusted).toContain('× 14 bucket(s) of 22m (the last of up to 2 points in each; the others are not shown; the last 3m of the range come after them)')
    // Everything of the range is in the buckets, yet a window of five minutes sees a third of each.
    const shorter = 'Each value is over the 5m before it, not over the whole step of 15m: a window as long as the step leaves nothing out.'
    expect(parts(await query('sum(increase(busy_total[5m]))', { from: 'now-6h', format: 'table' })).trusted).toContain(shorter)
    // So does one of fourteen, and the shortest of several is the one that counts.
    expect(parts(await query('sum(increase(busy_total[14m]))', { from: 'now-6h', format: 'table' })).trusted).toContain('Each value is over the 14m before it, not over the whole step of 15m:')
    for (const expr of ['sum(rate(busy_total[3m])) / sum(rate(busy_total[30m]))', 'increase(busy_total[30m]) + increase(busy_total[3m])']) expect(parts(await query(expr, { from: 'now-6h', format: 'table' })).trusted).toContain('The shortest window is over the 3m before each value, not over the whole step of 15m: a window as long')
    has([], [{ at: NOW_MS - MIN, stream: { service_name: 'web' }, line: 'x [30m]' }])
    expect(parts(await query('sum by (service_name) (count_over_time({service_name="web"} |= "[30m]" [5m]))', { lang: 'logql', from: 'now-6h', format: 'table' })).trusted).toContain(shorter)
    for (const expr of ['sum(increase(busy_total[15m]))', 'max_over_time(rate(busy_total[5m])[1h:])', 'busy_total']) expect(parts(await query(expr, { from: 'now-6h', format: 'table' })).trusted, expr).not.toContain('a window as long')
  })

  it('at one instant has one value, and no step', async () => {
    const r = await query('apart', { instant: true, format: 'table' })
    expect(parts(r).trusted).toContain('table, 6 series, one value each; complete.\nColumns: series then the value at 2026-11-18T12:00:00Z\n')
    expect(items(r).map((x) => x.values)).toEqual([[10], [11], [12], [13], [14], [900]])
  })
})

describe('a digest', () => {
  it('of one instant has one value a series', async () => {
    const r = await query('apart', { instant: true })
    expect(parts(r).trusted).toContain('\nColumns: series | value | notes\n')
    expect(parts(r).lines).toContain('apart{pod="p1"} | 11 | ')
    expect(items(r).find((x) => x.labels.pod === 'p1')).toMatchObject({ last: 11, min: 11, max: 11, mean: 11 })
    expect(parts(await query('apart', { instant: true, top_k: 1 })).lines.join('\n')).toContain('(5 more series: values from 10 to 14; raise')
    expect(parts(await query('apart')).trusted).toContain('\nColumns: series | last | min | max | mean | trend | notes\n')
  })

  it('a series unlike its peers is said to be that, and no more', async () => {
    const r = await query('apart', { instant: true })
    expect(parts(r).trusted).toContain('; 6 series, 1 far from the others; complete.')
    expect(parts(r).lines.find((l) => l.includes('p5'))).toMatch(/^apart\{pod="p5"\} \| 900 \| far from the other series \(z \d+(?:\.\d+)?\)$/)
    expect(items(r)[0]).toMatchObject({ outlier: true, z: expect.any(Number) })
    expect(r.text).not.toMatch(/outlier/i)
    expect(parts(await query('busy_total')).trusted).toContain('; 1 series; complete.')
    const spec = example('service_red', 'apart')
    for (const q of Object.keys(spec.queries)) spec.queries[q] = { lang: 'promql', expr: 'apart' }
    for (const p of Object.values(spec.panels) as any[]) delete p.thresholds
    await createDashboard(t.admin, spec)
    const d = await rest(h, k, 'read_dashboard', { id: 'apart' })
    expect(d.text).toContain('[FAR FROM THE OTHERS]')
    expect(parts(d).trusted).toMatch(/\d with a series far from the others/)
    expect(d.text).not.toMatch(/outlier/i)
  })

  it('says what increase() gives, when the expression calls it', async () => {
    const said = 'increase() is an estimate from samples and need not be a whole number.'
    for (const args of [{}, { instant: true }, { format: 'table' }, { format: 'series' }]) expect(parts(await query('sum(increase(busy_total[10m]))', args)).trusted).toContain(`\n${said}\n`)
    expect(parts(await query('scalar(sum(increase(busy_total[10m])))', { instant: true })).trusted).toContain(said)
    for (const expr of ['rate(busy_total[10m])', 'apart{pod!="increase(x[5m])"}', 'apart # increase(busy_total[10m])']) {
      const r = await query(expr)
      expect([r.status, r.text.includes(said)], expr).toEqual([200, false])
    }
  })

  it('says what the status "unset" means, when a series has it', async () => {
    has([{ traceId: id(1), spanId: span(1), service: 'web', name: 'GET /', start: NOW_MS - MIN, ms: 5 }, { traceId: id(2), spanId: span(2), service: 'web', name: 'GET /', start: NOW_MS - MIN, ms: 5, error: 'x' }])
    const said = '\nunset: the span did not say that it failed.\n'
    for (const args of [{ instant: true }, {}, { format: 'series' }]) expect(parts(await query('{ } | count_over_time() by (status)', { lang: 'traceql', ...args })).trusted).toContain(said)
    expect((await query('{ status = error } | count_over_time() by (status)', { lang: 'traceql' })).text).not.toContain('unset')
    expect((await query('{ } | count_over_time() by (name)', { lang: 'traceql' })).text).not.toContain('unset')
  })
})

describe('every point', () => {
  it('stands at its time of day, with the date at the first and where the day changes', async () => {
    const r = await query('apart{pod="p1"}', { from: '2026-11-18T09:58:00Z', to: '2026-11-18T10:00:00Z', step: '1m', format: 'series' })
    expect(parts(r).lines).toContain('apart{pod="p1"} [0..2]: 2026-11-18T09:58:00Z=11 09:59:00=11 10:00:00=11')
    expect(items(r)[0].points.map(([at]: [number]) => at)).toEqual([NOW - 7320, NOW - 7260, NOW - 7200])
    has([], [{ at: Date.UTC(2026, 10, 17, 23, 58, 30), stream: { service_name: 'web' }, line: 'a' }])
    const night = await query('sum by (service_name) (count_over_time({service_name="web"}[2m]))', { lang: 'logql', from: '2026-11-17T23:58:00Z', to: '2026-11-18T00:02:00Z', step: '1m', format: 'series' })
    expect(parts(night).lines).toContain('{service_name="web"} [0..1]: 2026-11-17T23:59:00Z=1 2026-11-18T00:00:00Z=1')
    const long = await query('apart{pod="p1"}', { from: 'now-2h', step: '1m', format: 'series', max_tokens: 32_000 })
    expect(parts(long).lines.filter((l) => /\]: 2026-11-18T1[012]:\d\d:00Z=11(?: |$)/.test(l))).toHaveLength(3)
    expect(long.text).not.toMatch(/Unix/)
  })
})

describe('the first and the last point of a range in TraceQL', () => {
  it('hold a part of their step where the range does not begin and end on a multiple of it', () => {
    const MINUTE = 60
    const on = (start: number, end: number, step = 5) => edgesText({ start: start * MINUTE, end: end * MINUTE, step: step * MINUTE })
    const low = 'so a count or a rate there reads too low.\n'
    expect(on(57, 117)).toBe(`The range begins and ends between two points: the first holds 3m of its 5m, the last 2m, ${low}`)
    expect(on(60, 117)).toBe(`The range ends between two points: the last holds 2m of its 5m, ${low}`)
    expect(on(57, 120)).toBe(`The range begins between two points: the first holds 3m of its 5m, ${low}`)
    expect(on(61, 64)).toBe(`The one point holds 3m of its 5m, ${low}`)
    expect(on(60, 64)).toBe(`The one point holds 4m of its 5m, ${low}`)
    for (const [a, b] of [[60, 120], [60, 65]] as const) expect(on(a, b)).toBe('')
  })

  it('is said in every format, and not of one value over the whole range', async () => {
    has([{ traceId: id(1), spanId: span(1), service: 'web', name: 'GET /', start: NOW_MS - 10 * MIN, ms: 5 }])
    const of = async (args: Record<string, unknown>) => parts(await query('{ } | count_over_time()', { lang: 'traceql', from: '2026-11-18T10:57:00Z', to: '2026-11-18T11:57:00Z', ...args })).trusted
    for (const format of ['digest', 'table', 'series']) expect(await of({ format, step: '5m' }), format).toContain('\nThe range begins and ends between two points: the first holds 3m of its 5m, the last 2m, ')
    expect(await of({ instant: true })).not.toContain('between two points')
    expect(await of({ step: '1m' })).not.toContain('between two points')
  })
})

describe('an answer without a line', () => {
  it('blames a filter only when there is one and lines were read for it', () => {
    const names = { findings: [], services: [], labels: [], streams: 2, shortened: null }
    const none = 'These streams have no line in this range.'
    const filtered = 'The labels in the braces match 2 streams: what follows them leaves nothing over.'
    for (const [expr, rows, said] of [['{a="b"}', 0, none], [' {a="b}", c=~"{.*"} ', 9, none], ['{a="b"} |= "x"', 0, none], ['{a="b"} |= "x"', 9, filtered], ['sum(count_over_time({a="b"} | json [5m]))', 9, filtered]] as const) expect([expr, emptyReason(names, 'logql', expr, rows, { start: 0, end: 3600, step: 60 })]).toEqual([expr, said])
    // Which side of an operator gave nothing was not looked up, whatever was read.
    for (const rows of [0, 9]) expect(emptyReason(names, 'logql', 'sum(count_over_time({a="b"}[5m])) / sum(count_over_time({a="c"}[5m]))', rows, { start: 0, end: 3600, step: 60 })).toBe('The labels in its braces match 2 streams in all, and its parts give nothing together: ask for each alone to see which is empty.')
  })

  it('names the time it looked at, when that is not the range, and says of the range only what was looked up', async () => {
    const r = { start: NOW - 3600, end: NOW, step: 300 }
    const ends = '2026-11-18T12:00:00Z'
    for (const [expr, instant, said] of [
      ['sum(count_over_time({a="b"}[5m]))', true, `An instant query looks only at the 5m before ${ends}: nothing there meets it. `],
      ['sum(count_over_time({a="[1h]"}[5m])) / sum(count_over_time({a="b"}[10m]))', true, `An instant query looks only at the 10m before ${ends}: nothing there meets it. `],
      ['sum(count_over_time({a="b"}[5m] offset 2h))', true, `An instant query looks only at the 5m before ${ends}, moved by its "offset": nothing there meets it. `],
      ['sum(count_over_time({a="b"}[5m] offset 2h))', false, 'With its "offset" the query looks at an earlier time than the range above: nothing there meets it. '],
      ['sum(count_over_time({a="b"}[5m] offset -2h))', false, 'With its "offset" the query looks at a later time than the range above: nothing there meets it. '],
      ['sum(count_over_time({a="b"}[1m]))', false, 'Each value looks only at the 1m before it, and there is one every 5m: nothing there meets it. '],
      ['sum(count_over_time({a="] offset 2h"}[5m]))', false, ''],
      ['{a="b"}', false, ''],
    ] as const) expect([expr, lookedAt(expr, r, instant)]).toEqual([expr, said])
    expect(lookedAt('sum(count_over_time({a="b"}[5m]))', { ...r, start: NOW - 3607 }, false)).toBe('The last 7s of the range come after the last value, and the query looks only before it: nothing there meets it. ')
    has([], [{ at: NOW_MS - 40 * MIN, stream: { service_name: 'web' }, line: 'x' }])
    const over = '2026-11-18T11:00:00Z → 2026-11-18T12:00:00Z'
    const at = async (expr: string, args: Record<string, unknown> = {}) => parts(await query(expr, { lang: 'logql', instant: true, ...args })).trusted
    const count = (sel: string) => `sum by (x) (count_over_time(${sel}[5m]))`
    const looked = `No data: the query returned no series at this time. An instant query looks only at the 5m before ${ends}: nothing there meets it. `
    expect(await at(count('{service_name="web"}'))).toContain(`${looked}The labels in the braces match 1 stream over ${over}.\n`)
    expect(await at(count('{service_name="nosuch"}'))).toContain(`${looked}The query names something without data over ${over}; near names are below.\n`)
    expect(await at(count('{service_name=~"no.*"}'))).toContain(`${looked}The labels in the braces match no stream over ${over}.\n`)
    has([], [])
    expect(await at(count('{service_name="web"}'))).toContain(`${looked}There are no logs at all over ${over}.\n`)
    // PromQL at an instant looked at no range either.
    expect(parts(await query('nothing_here', { instant: true })).trusted).toContain('No data: the query returned no series at this time. Usual reasons:')
  })

  it('of a range that the server shortened, a search asks for an earlier end, and a refusal counts the calls of the whole', async () => {
    has([], [])
    const short = harness({ prom: { signalMaxSeconds: 1800 } })
    short.prom.signals.set(t.tenant, { spans: [], lines: [] })
    // Names are listed under the limit of a query in the fake, so logs are shortened as well.
    for (const signal of ['traces', 'logs'] as const) {
      const r = parts(await rest(short, k, 'search_telemetry', { q: 'x', signal, from: 'now-4h' })).trusted
      expect(r, signal).toContain(`There are no ${signal} in the part that was looked at: give an earlier "to" for the rest.`)
      expect(parts(await rest(short, k, 'search_telemetry', { q: 'x', signal, from: 'now-10m' })).trusted, signal).toContain(`There are no ${signal} in this range: widen it, or check that ${signal} are sent.`)
    }
    const limit = 'query exceeded limit max_rows: at least 60000 rows in range, the limit is 30000'
    const never = harness({ prom: { signalErrors: { '/api/metrics/': [422, limit], '/loki/api/v1/labels': [422, limit] } } })
    for (const signal of ['traces', 'logs'] as const) {
      const fix = (await rest(never, k, 'search_telemetry', { q: 'x', signal, from: 'now-4h' })).structured.error.fix as string
      const [, from, to] = /"from": "([^"]+)", "to": "([^"]+)"/.exec(fix)!
      expect(fix, signal).toContain(`about ${Math.ceil(14_400 / ((Date.parse(to!) - Date.parse(from!)) / 1000)).toLocaleString('en-US')} such calls.`)
      expect(fix).not.toMatch(/braces|Conditions/)
    }
  })
})

describe('lines too long for one answer', () => {
  it('are asked for once more, a quarter of them, and the answer says so', async () => {
    const wide = (signalMaxLines: number) => {
      const x = harness({ prom: { signalMaxLines } })
      x.prom.signals.set(t.tenant, { spans: [], lines: Array.from({ length: 2000 }, (_, i) => ({ at: NOW_MS - (i + 1) * 1000, stream: { service_name: 'web' }, line: `line ${i}` })) })
      return x
    }
    const said = 'so many of these lines are more than this server reads at once; at most'
    const digest = await query('{service_name="web"}', { lang: 'logql' }, wide(250))
    expect([digest.status, digest.structured.read, digest.structured.matched]).toEqual([200, 250, 2000])
    expect(parts(digest).trusted).toMatch(new RegExp(`^Note: ${said} 250 were asked for\\.\n`))
    // Every line is still listed once.
    const x = wide(60)
    const seen: string[] = []
    for (let cursor: string | undefined; ; ) {
      const p = await query('{service_name="web"}', { lang: 'logql', format: 'lines', limit: 300, max_tokens: 3000, ...(cursor ? { cursor } : {}) }, x)
      expect(p.status, p.text).toBe(200)
      if (!seen.length) expect(parts(p).trusted).toContain(said)
      seen.push(...items(p).map((l) => l.line))
      cursor = p.structured.cursor ?? undefined
      if (!cursor) break
    }
    expect(seen).toEqual(Array.from({ length: 300 }, (_, i) => `line ${i}`))
    for (const format of ['digest', 'lines']) {
      const before = wide(5)
      const r = await query('{service_name="web"}', { lang: 'logql', format, max_tokens: 3000 }, before)
      expect([r.status, r.structured.error.fix]).toEqual([422, 'Ask for less: a lower "limit" such as 40, a shorter range, or an aggregation.'])
      expect(before.prom.calls.filter((c) => c.path.endsWith('/query_range'))).toHaveLength(2)
    }
  })
})

describe('a refusal', () => {
  it('over a limit says how many calls the whole range takes', async () => {
    const x = harness({ prom: { signalMaxSeconds: 900 } })
    for (const [lang, expr] of [['traceql', '{ }'], ['logql', '{service_name="web"}']] as const) {
      const r = await query(expr, { lang, from: 'now-6h' }, x)
      const w = r.structured.suggestedRange
      expect(r.text).toContain(`. The whole range takes about ${21_600 / (w.to - w.from)} such calls. `)
    }
    const odd = await query('{ }', { lang: 'traceql', from: 'now-50m' }, x)
    expect(odd.structured.suggestedRange).toEqual({ from: NOW - 600, to: NOW })
    expect(odd.text).toContain('The whole range takes about 5 such calls.')
    const uneven = await query('{ }', { lang: 'traceql', from: 'now-55m' }, x)
    expect([uneven.structured.suggestedRange.from, /about \d+ such/.exec(uneven.text)?.[0]]).toEqual([NOW - 600, 'about 6 such'])
    const plan = harness({ prom: { signalPlanRefusal: 'query exceeded limit max_log_rows: at least 120000 rows in range, the limit is 30000.' } })
    has([], [{ at: NOW_MS - MIN, stream: { service_name: 'web' }, line: 'x' }])
    plan.prom.signals.set(t.tenant, h.prom.signals.get(t.tenant)!)
    expect((await rest(plan, k, 'validate_query', { lang: 'logql', expr: '{service_name="web"}', from: 'now-4h' })).text).toContain('The whole range takes about 8 such calls.')
  })
})

describe('the traces a search found', () => {
  const trace = (n: number, at: number, ms: number, more: Partial<FakeSpan> = {}): FakeSpan[] => [{ traceId: id(n), spanId: span(n * 2), service: 'web', name: 'POST /checkout', start: NOW_MS - at * MIN, ms, error: 'bad gateway', ...more }, { traceId: id(n), spanId: span(n * 2 + 1), parentId: span(n * 2), service: 'payments', name: 'charge', start: NOW_MS - at * MIN + 1, ms: ms - 2, error: 'x' }]

  it('a row that says what the one above it says is short, and the first of a page is whole', async () => {
    has([...trace(1, 1, 200), ...trace(2, 2, 2100), ...trace(3, 3, 300), ...trace(4, 4, 400, { name: 'GET /cart' }), ...trace(5, 5, 250), ...trace(6, 6, 250, { attrs: { 'user.id': 'u6' } }), ...trace(7, 7, 250, { attrs: { 'user.id': 'u7' } })])
    const r = await query('{ }', { lang: 'traceql' })
    const { lines } = parts(r)
    const row = (n: number) => lines.find((l) => l.startsWith(id(n)))!
    expect(row(2)).toBe(`${id(2)} | 2026-11-18T11:58:00.000Z | 2.1s | as the one above; matched: POST /checkout 2.1s; charge 2.1s`)
    expect(row(3)).toBe(`${id(3)} | 2026-11-18T11:57:00.000Z | 300ms | as the one above; matched: POST /checkout 300ms; charge 298ms`)
    // So are rows whose spans matched with other attributes: those may be what was asked for.
    for (const n of [1, 4, 5, 6, 7]) expect(row(n)).toMatch(/2 spans, 2 errors: payments 1 \(1 error\), web 1 \(1 error\)$/)
    // The structured copy has every row whole.
    expect(items(r)[1]).toMatchObject({ rootService: 'web', rootName: 'POST /checkout', spans: 2, errors: 2, matched: 2 })
    // Each page is read by itself.
    let cursor: string | undefined
    let pages = 0
    do {
      const p = await query('{ }', { lang: 'traceql', max_tokens: 250, ...(cursor ? { cursor } : {}) })
      const first = parts(p).lines.find((l) => /^a{20}/.test(l))
      if (first) expect(first).not.toContain('as the one above')
      cursor = p.structured.cursor ?? undefined
      pages++
    } while (cursor)
    expect(pages).toBeGreaterThan(2)
  })

  it('a short row keeps what is its own: how long the spans that matched took, and errors', async () => {
    const pay = (n: number, at: number, ms: number, more: Partial<FakeSpan> = {}): FakeSpan[] => [{ traceId: id(n), spanId: span(n * 2), service: 'web', name: 'POST /pay', start: NOW_MS - at * MIN, ms: 6000, error: 'x' }, { traceId: id(n), spanId: span(n * 2 + 1), parentId: span(n * 2), service: 'db', name: 'SELECT', start: NOW_MS - at * MIN + 1, ms, ...more }]
    has([...pay(1, 1, 5000), ...pay(2, 2, 10), ...pay(3, 3, 10.0001), ...pay(4, 4, 10, { service: 'cache' })])
    const all = parts(await query('{ }', { lang: 'traceql' })).lines
    const row = (n: number) => all.find((l) => l.startsWith(id(n)))!.split(' | ').slice(3).join(' | ')
    expect([row(2), row(3)]).toEqual(['as the one above; matched: POST /pay 6s; SELECT 10ms', 'as the one above'])
    expect(row(4)).toContain('cache 1')
    // The same spans matched and took as long; one of these traces failed.
    const ok = pay(5, 5, 10).map((x) => ({ ...x, error: undefined }))
    has([...pay(1, 1, 10), ...ok])
    expect(parts(await query('{ }', { lang: 'traceql' })).lines.find((l) => l.startsWith(id(5)))).toContain('2 spans, 0 errors: ')
    has([ok[0]!])
    expect((await query('{ }', { lang: 'traceql' })).text).toContain('web: POST /pay | 1 span, 0 errors: web 1\n')
  })

  it('of several with as many errors it names the longest as that', async () => {
    has([...trace(1, 1, 200), ...trace(2, 2, 2100), ...trace(3, 3, 300)])
    expect(parts(await query('{ }', { lang: 'traceql' })).trusted).toMatch(new RegExp(`^Next: get_trace \\{"trace_id": "${id(2)}".*\\} reads the longest of those with the most errors\\.$`, 'm'))
    has([...trace(1, 1, 200), { traceId: id(1), spanId: span(99), parentId: span(2), service: 'web', name: 'x', start: NOW_MS - MIN, ms: 1, error: 'x' }, ...trace(2, 2, 2100)])
    expect(parts(await query('{ }', { lang: 'traceql' })).trusted).toMatch(new RegExp(`^Next: get_trace \\{"trace_id": "${id(1)}".*\\} reads the one with the most errors\\.$`, 'm'))
  })
})

describe('a trace', () => {
  const START = NOW_MS - 10 * MIN
  const child = (n: number, name: string, ms: number, more: Partial<FakeSpan> = {}): FakeSpan => ({ traceId: id(9), spanId: span(n), parentId: span(1), service: 'reports', name, start: START + n, ms, ...more })
  const root: FakeSpan = { traceId: id(9), spanId: span(1), service: 'reports', name: 'nightly', start: START, ms: 60_000, scope: 'shop 2.1.0' }
  const one = (args: Record<string, unknown> = {}) => rest(h, k, 'get_trace', { trace_id: id(9), max_tokens: 8000, ...args })
  const children = (r: CallResult) => parts(r).lines.filter((l) => /^(?:child |children |\()/.test(l))

  it('names what it only counts, up to three kinds', async () => {
    const kinds = (n: number, service = 'reports') => [root, ...['a', 'b', 'c'].flatMap((x, j) => Array.from({ length: 30 }, (_, i) => child(100 + j * 100 + i, `page ${x}`, 20))), ...Array.from({ length: 2 * n }, (_, i) => child(1000 + i, `beat ${i % n}`, 1, { service }))]
    has(kinds(1))
    expect((await one()).text).toContain('\n  (2 more spans: beat 0)\n')
    has(kinds(3, 'cron'))
    expect((await one()).text).toContain('\n  (6 more spans: cron: beat 0, cron: beat 1, cron: beat 2)\n')
    has(kinds(4))
    expect((await one()).text).toContain('\n  (8 more spans of 4 kinds)\n')
  })

  it('one span: failed children first, then the few, then equal ones on a line with the id of the longest', async () => {
    has([root, ...Array.from({ length: 49 }, (_, i) => child(2 + i, 'heartbeat', 0.2)), ...Array.from({ length: 98 }, (_, i) => child(100 + i, 'page', i === 40 ? 90 : 70)), child(300, 'page', 75, { error: 'out of range' }), ...Array.from({ length: 3 }, (_, i) => child(400 + i, 'open', 2))])
    const r = await one({ span_id: span(1) })
    expect(children(r)).toEqual([
      `child reports: page | +300ms | 75ms | ERROR | ${span(300)}`,
      ...[400, 401, 402].map((n) => `child reports: open | +${n}ms | 2ms | ${span(n)}`),
      `children 98 × reports: page | 6.88s in all, longest 90ms: ${span(140)}`,
      `children 49 × reports: heartbeat | 9.8ms in all, longest 200µs: ${span(2)}`,
    ])
    expect(items(r).filter((x) => x.row === 'childGroup')[0]).toEqual({ row: 'childGroup', service: 'reports', name: 'page', spans: 98, errors: 0, totalMs: 6880, longestMs: 90, longestSpanId: span(140) })
  })

  it('one span with more kinds of children than rows, or more failed ones, counts every child once', async () => {
    for (const spans of [
      Array.from({ length: 300 }, (_, i) => child(2 + i, `op ${i}`, 5)),
      Array.from({ length: 400 }, (_, i) => child(2 + i, `op ${i % 60}`, 5)),
      Array.from({ length: 90 }, (_, i) => child(2 + i, `op ${i % 2}`, 5, i % 3 ? { error: 'x' } : {})),
    ]) {
      has([root, ...spans])
      const rows = items(await one({ span_id: span(1) })).filter((x) => /^child/.test(x.row))
      expect(rows.length).toBeLessThanOrEqual(50)
      expect(rows.reduce((a, x) => a + (x.row === 'child' ? 1 : (x.spans ?? x.more)), 0)).toBe(spans.length)
    }
    // Twenty of the sixty that failed stand alone; the others are not counted with those that went well.
    const r = await one({ span_id: span(1) })
    expect(children(r).slice(0, 20).every((l) => l.includes('ERROR'))).toBe(true)
    expect(items(r).filter((x) => x.row === 'childGroup').map((x) => [x.spans, x.errors])).toEqual([[20, 20], [20, 20], [15, 0], [15, 0]])
  })

  it('the library that recorded a span is not taken for its service', async () => {
    has([root])
    expect(parts(await one({ span_id: span(1) })).lines).toContain('instrumentation library = shop 2.1.0')
  })
})

describe('list_monitors', () => {
  it('without any says where an alert can come from; with a filter, that it is the filter', async () => {
    const u = await newTenant('unwatched')
    const key = (await makeKey(u.admin, ['read', 'monitors:read'], { kind: 'agent' })).key
    expect((await rest(h, key, 'list_monitors', {})).text).toContain('list_monitors: no monitors. An alert that somebody told you about comes from another system.\n')
    const some = (await rest(h, key, 'list_monitors', { filter: 'attention' })).text
    expect(some).toContain('list_monitors: no monitor matches the filter "attention"; "all" lists every one.')
    expect(some).not.toContain('another system')
  })
})

describe('the description of query', () => {
  it('says what lies between two steps, and how to see it', async () => {
    const tools = (await (await h.fetch(new Request('https://viz.test/api/v1/agent/tools', { headers: { Authorization: `Bearer ${k}` } }))).json()) as { tools: { name: string; description: string }[] }
    expect(tools.tools.find((x) => x.name === 'query')!.description).toContain('A value is read at each step: max_over_time() and min_over_time() see what lies between.')
  })
})
