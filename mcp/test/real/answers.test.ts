import { env } from 'cloudflare:test'
import { beforeAll, describe, expect, it } from 'vitest'
import { rest } from '../helpers'
import { recordRequests, spanRequests } from '../incident'
import { type RealWorld, realWorld } from './world'

/**
 * Answers that were wrong, or said more than was known, over data that is common and that the incident
 * of the other tests does not have: streams with labels of their own, levels as numbers, lines that
 * print a trace id, a trace of six hours, calls of which a few are slow. Against the real query service.
 */

let w: RealWorld
const NOW = Math.floor(Date.now() / 1000) * 1000
const MIN = 60_000
const range = { from: new Date(NOW - 60 * MIN).toISOString(), to: new Date(NOW).toISOString() }
const id = (n: number, digits: number): string => n.toString(16).padStart(digits, 'd')
const TRACE = id(1, 32)
const LONG = id(2, 32)
const ask = (tool: string, args: Record<string, unknown>, on: RealWorld = w) => rest(on.h, on.agent, tool, { ...(tool === 'get_trace' ? {} : range), ...args })
const items = (r: { structured: any }): any[] => r.structured.data.items
const lines = (n: number, text: (i: number) => string, from = 30): [string, string][] => Array.from({ length: n }, (_, i) => [`${NOW - from * MIN + i * 100}000000`, text(i)])

beforeAll(async () => {
  w = await realWorld('answers')
  const span = (service: string, n: number, name: string, start: number, ms: number, more: object = {}) => ({ service, name, kind: 2, traceId: id(n + 100, 32), spanId: id(n + 100, 16), start, end: start + ms, ...more })
  const six = NOW - 375 * MIN
  await w.send({
    traces: [
      ...spanRequests(
        [
          span('web', 1, 'POST /checkout', NOW - 20 * MIN, 400, { traceId: TRACE }),
          span('payments', 2, 'POST /charge', NOW - 20 * MIN + 10, 300, { traceId: TRACE, parentId: id(101, 16), error: 'refused' }),
          // Six of a hundred calls take five seconds.
          ...Array.from({ length: 100 }, (_, i) => span('reports', 200 + i, 'GET /report', NOW - 40 * MIN + i * 1000, i % 17 === 3 ? 5000 : 10)),
          // A call of 200 ms after the other, each ending a millisecond after the next one began.
          span('shop', 400, 'GET /page', NOW - 10 * MIN, 1000, { traceId: id(3, 32) }),
          ...Array.from({ length: 5 }, (_, i) => span('shop', 401 + i, `step ${i + 1}`, NOW - 10 * MIN + i * 200, i < 4 ? 201 : 200, { traceId: id(3, 32), parentId: id(500, 16) })),
        ],
        () => ({}),
      ),
      ...spanRequests(
        [
          span('jobs', 600, 'nightly', six, 360 * MIN, { traceId: LONG }),
          span('jobs', 601, 'step one', six + 1000, MIN, { traceId: LONG, parentId: id(700, 16) }),
          span('jobs', 602, 'step last', six + 359 * MIN, 59_000, { traceId: LONG, parentId: id(700, 16), error: 'the disk is full' }),
        ],
        () => ({}),
      ),
    ],
    logs: recordRequests(
      [
        { service: 'web', at: NOW - 20 * MIN + 5, level: 'INFO', body: 'checkout started', traceId: TRACE, spanId: id(101, 16) },
        { service: 'payments', at: NOW - 20 * MIN + 50, level: 'ERROR', body: `charge failed: refused trace_id=${TRACE}` },
      ],
      () => ({}),
    ),
    push: [
      { stream: { application: 'shop', env: 'prod', level: 'error' }, values: lines(5, (i) => `order ${i} failed`) },
      { stream: { application: 'shop', env: 'prod', level: 'info' }, values: lines(20, (i) => `order ${i} served`) },
      { stream: { host: 'h1' }, values: lines(4, (i) => `cron run ${i}`) },
      { stream: { rack: 'r7' }, values: lines(3, (i) => `fan speed ${i}`) },
      { stream: { app: 'api' }, values: [...lines(40, (i) => JSON.stringify({ level: 20, msg: `cache lookup ${i}` })), ...lines(6, (i) => JSON.stringify({ level: 50, msg: `payment failed for order ${i}` }), 20)] },
      { stream: { app: 'term' }, values: [...lines(40, (i) => `\u001b[32m INFO\u001b[0m shop: served ${i}`), ...lines(12, (i) => `\u001b[31mERROR\u001b[0m shop: charge ${i} failed`, 20)] },
      { stream: { app: 'paths' }, values: lines(30, (i) => `cannot read C:\\temp\\new after ${i} tries`) },
      { stream: { app: 'access' }, values: [...lines(40, (i) => `INFO HTTP GET /cart/${i} responded 200`), ...lines(3, (i) => `level=error order=${i} msg="plain text in between"`, 20)] },
    ],
  })
})

describe('search_telemetry', () => {
  it('logs: every stream is in the list and in the counts, whatever its labels are', async () => {
    const r = await ask('search_telemetry', { q: 'anything', signal: 'logs', limit: 50 })
    expect(r.status, r.text).toBe(200)
    const found = Object.fromEntries(items(r).map((x) => [`${x.label}=${x.value}`, x.lines]))
    expect(found).toMatchObject({ 'application=shop': 25, 'host=h1': 4, 'rack=r7': 3, 'app=api': 46, 'service_name=web': 1 })
    expect(r.structured.streamsWithoutSource).toBe(0)
    expect(Object.values(found).reduce((a: number, x: any) => a + x, 0)).toBe(2 + 25 + 4 + 3 + 46 + 52 + 30 + 43)
  })

  it('traces: the longest and the mean of an operation are what its calls took, when few of them are slow', async () => {
    const r = await ask('search_telemetry', { q: 'report', signal: 'traces' })
    const x = items(r).find((o) => o.operation === 'GET /report')
    expect([x.spans, x.longestMs], r.text).toEqual([100, 5000])
    expect(x.meanMs).toBeCloseTo((6 * 5000 + 94 * 10) / 100, 3)
  })
})

describe('log lines', () => {
  it('levels written as numbers, and levels in colour, put the errors first', async () => {
    const pino = await ask('query', { lang: 'logql', expr: '{app="api"} | json' })
    expect(items(pino)[0], pino.text).toMatchObject({ lines: 6, levels: { error: 6 } })
    const term = await ask('query', { lang: 'logql', expr: '{app="term"}' })
    expect(items(term)[0], term.text).toMatchObject({ lines: 12, levels: { error: 12 } })
    expect(term.text).not.toMatch(/\[3[12]m/)
    for (const x of items(term)) expect((await ask('query', { lang: 'logql', expr: `{app="term"} ${x.filter}` })).structured.matched, x.filter).toBe(x.lines)
  })

  it('a pattern as it is printed finds its lines', async () => {
    const r = await ask('query', { lang: 'logql', expr: '{app="paths"}' })
    const printed = /^30 \| .* \| ("(?:[^"\\]|\\.)*")$/m.exec(r.text)
    expect(printed, r.text).not.toBeNull()
    expect((await ask('query', { lang: 'logql', expr: `{app="paths"} |> ${printed![1]}` })).structured.matched).toBe(30)
  })

  it('a count over lines that do not parse is explained as that', async () => {
    const r = await ask('query', { lang: 'logql', expr: 'sum(count_over_time({app="access"} | json [5m]))' })
    expect(r.status, r.text).toBe(422)
    expect(r.text).toContain('add | __error__="" before the aggregation')
    expect(r.text).not.toContain('more series than one query may')
  })
})

describe('get_trace', () => {
  it('logs: a line that carries the id and one that only prints it are one list', async () => {
    const r = await ask('get_trace', { trace_id: TRACE, at: new Date(NOW - 20 * MIN).toISOString(), view: 'logs' })
    expect(items(r).map((x) => [x.service, x.level, x.spanId]), r.text).toEqual([['web', 'info', id(101, 16)], ['payments', 'error', null]])
    expect(r.text).toContain('2 log lines have its trace id, 1 of them only in the text')
  })

  it('calls that overlap by a moment each have their time', async () => {
    const r = await ask('get_trace', { trace_id: id(3, 32), at: new Date(NOW - 10 * MIN).toISOString() })
    for (let i = 1; i <= 5; i++) expect(r.text).toMatch(new RegExp(`shop: step ${i} 20[01]ms \\(20%\\)`))
  })

  it('of six hours, asked for with its start: its last span is in it', async () => {
    const r = await ask('get_trace', { trace_id: LONG, at: new Date(NOW - 375 * MIN).toISOString() })
    expect([r.status, r.structured.spans], r.text).toEqual([200, 3])
    expect(r.text).toContain('the disk is full')
  })
})

describe('validate_query promises only what is certain', () => {
  it('says of a name without data what it knows, and not that the query finds nothing: these find something', async () => {
    for (const [lang, expr] of [
      ['logql', '{app="api", nosuch=~".*"}'],
      ['logql', 'sum(count_over_time({app="nosuch"}[5m])) or sum(count_over_time({app="api"}[5m]))'],
      ['traceql', '{ resource.service.name = "nosuch" || resource.service.name = "web" }'],
      ['traceql', '{ resource.service.name = "web" } | count_over_time() by (span.nosuch)'],
      ['traceql', '{ resource.service.name = "web" } | select(span.nosuch)'],
    ] as const) {
      const v = await ask('validate_query', { lang, expr })
      expect([v.status, v.structured.valid], `${expr}: ${v.text}`).toEqual([200, true])
      expect(v.text, expr).not.toMatch(/would find nothing|match no stream/)
      const r = await ask('query', { lang, expr })
      expect(items(r).length, `${expr}: ${r.text}`).toBeGreaterThan(0)
    }
  })

  it('a query it calls within the limits is answered, also of lines that are not in files yet', async () => {
    const small = await realWorld('fits')
    await env.CONFIG.put(`limits:${small.tenant}`, JSON.stringify({ log_query_max_rows: 200 }))
    await small.send({ push: [{ stream: { app: 'busy' }, values: lines(500, (i) => `line ${i}`) }] })
    const check = async (from: string) => {
      const args = { lang: 'logql', expr: '{app="busy"}', from }
      const v = await ask('validate_query', args, small)
      const r = await ask('query', args, small)
      return { fits: /it is within the limits/.test(v.text), refused: /would be refused/.test(v.text), ok: r.status === 200, text: v.text }
    }
    const tail = await check(range.from)
    expect([tail.fits, tail.ok], tail.text).toEqual([false, false])
    expect(tail.text).toContain('Nothing of this range is in files yet')
    await small.flush()
    for (const from of [60, 30, 29.98, 15]) {
      const x = await check(new Date(NOW - from * MIN).toISOString())
      if (x.fits) expect(x.ok, x.text).toBe(true)
      if (x.refused) expect(x.ok, x.text).toBe(false)
    }
  })
})
