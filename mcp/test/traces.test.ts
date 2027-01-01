import fc from 'fast-check'
import { beforeAll, describe, expect, it } from 'vitest'
import type { OtlpTrace } from '../../contracts/engine'
import { dataRegions } from '../src/untrusted'
import { type Trace, criticalPath, errorOrigins, mainRoot, outline, pathTime, traceOf } from '../src/traces'
import { type FakeLine, type FakeSpan, otlpTrace } from './fake/signals'
import { type CallResult, type Harness, type Key, type TestTenant, NOW_MS, harness, makeKey, mcp, newTenant, reset, rest } from './helpers'

/**
 * One trace, small enough to read (D110): how `src/traces.ts` makes a tree, a critical path and an
 * outline out of whatever clients sent, and what get_trace says of it at every size and shape.
 */

const hex = (n: number, digits: number): string => n.toString(16).padStart(digits, '0')
const TRACE = 'a1'.padEnd(32, '0')
const START = NOW_MS - 10 * 60_000

// ---------- the pure part ----------

interface Shape {
  parent: number
  start: number
  ms: number
  error: boolean
  id: number
  name: number
}
/** Spans whose parents are any span at all: themselves, later ones, in circles, missing ones, and ids used twice. */
const anyTrace: fc.Arbitrary<Shape[]> = fc.array(
  fc.record({ parent: fc.integer({ min: -2, max: 45 }), start: fc.integer({ min: 0, max: 400 }), ms: fc.integer({ min: 0, max: 300 }), error: fc.boolean(), id: fc.integer({ min: 1, max: 45 }), name: fc.integer({ min: 0, max: 4 }) }),
  { minLength: 1, maxLength: 40 },
)
const build = (shapes: Shape[]): OtlpTrace =>
  otlpTrace(shapes.map((x, i): FakeSpan => ({ traceId: TRACE, spanId: hex(x.id, 16), ...(x.parent >= 0 ? { parentId: hex(x.parent + 1, 16) } : {}), service: `s${x.name % 3}`, name: `op ${x.name}`, start: START + x.start, ms: x.ms, attrs: { n: String(i) }, ...(x.error ? { error: '' } : {}) })))

/** Every span below `roots`, by following children. */
function reached(t: Trace, roots: number[]): number[] {
  const out: number[] = []
  const stack = [...roots]
  while (stack.length) {
    const i = stack.pop()!
    out.push(i)
    stack.push(...t.spans[i]!.children)
    if (out.length > t.spans.length) break
  }
  return out.sort((a, b) => a - b)
}

describe('any trace a client can send', () => {
  it('is a tree in which every span is found once', () => {
    fc.assert(
      fc.property(anyTrace, (shapes) => {
        const t = traceOf(build(shapes))
        expect(t.spans.length).toBe(shapes.length)
        expect(reached(t, t.roots)).toEqual(t.spans.map((x) => x.i))
        for (const x of t.spans) if (x.parent !== null) expect(t.spans[x.parent]!.children).toContain(x.i)
      }),
      { numRuns: 500 },
    )
  })

  it('has a critical path without a gap, as long as its root, of spans that ran at the time', () => {
    fc.assert(
      fc.property(anyTrace, (shapes) => {
        const t = traceOf(build(shapes))
        const root = t.spans[mainRoot(t)!]!
        const path = criticalPath(t, root.i)
        let at = root.start
        const below = new Set(reached(t, [root.i]))
        for (const s of path) {
          expect(s.from).toBe(at)
          expect(s.to > s.from).toBe(true)
          const x = t.spans[s.span]!
          expect(x.start <= s.from && x.end >= s.to && below.has(x.i)).toBe(true)
          // A span's own time is only what none of its children covers.
          // A child of no length covers nothing.
          for (const c of x.children.map((i) => t.spans[i]!)) expect(c.end > c.start && c.start < s.to && c.end > s.from).toBe(false)
          at = s.to
        }
        expect(at).toBe(root.end)
        expect([...pathTime(path).values()].reduce((a, x) => a + x, 0)).toBe(Number(root.end - root.start))
      }),
      { numRuns: 500 },
    )
  })

  it('of calls that overlap, the later one counts from its start, and the one before it up to there', () => {
    // A fan-out whose calls start a little apart: name, start and end in milliseconds, all under `root`.
    const over = (...calls: [string, number, number][]): Record<string, number> => {
      const t = traceOf(otlpTrace([{ traceId: TRACE, spanId: hex(1, 16), service: 's', name: 'root', start: START, ms: 1000 }, ...calls.map(([name, a, b], i): FakeSpan => ({ traceId: TRACE, spanId: hex(i + 2, 16), parentId: hex(1, 16), service: 's', name, start: START + a, ms: b - a }))]))
      return Object.fromEntries([...pathTime(criticalPath(t, mainRoot(t)!))].map(([i, ns]) => [t.spans[i]!.name, ns / 1e6]))
    }
    expect(over(['slow query', 0, 900], ['short', 800, 1000])).toEqual({ 'slow query': 800, short: 200 })
    expect(over(['a', 700, 900], ['b', 50, 850], ['c', 800, 950])).toEqual({ root: 100, b: 650, a: 100, c: 150 })
    // One within another one's time adds nothing, and what nobody covers is the root's own.
    expect(over(['long', 100, 900], ['within', 200, 300])).toEqual({ root: 200, long: 800 })
  })

  it('every failed span is above a place where an error starts, or is one', () => {
    fc.assert(
      fc.property(anyTrace, (shapes) => {
        const t = traceOf(build(shapes))
        const origins = new Set(errorOrigins(t))
        for (const i of origins) expect(t.spans[i]!.error).toBe(true)
        for (const x of t.spans) if (x.error) expect(reached(t, [x.i]).some((i) => origins.has(i))).toBe(true)
      }),
      { numRuns: 300 },
    )
  })

  it('its outline shows at most the spans asked for and counts each of the others once, with its errors', () => {
    fc.assert(
      fc.property(anyTrace, fc.integer({ min: 1, max: 45 }), (shapes, max) => {
        const t = traceOf(build(shapes))
        const o = outline(t, max, { origins: errorOrigins(t), path: pathTime(criticalPath(t, mainRoot(t)!)) })
        expect(o.kept).toBeLessThanOrEqual(max)
        const shown = o.rows.flatMap((r) => (r.kind === 'span' ? [r.span] : []))
        expect(new Set(shown).size).toBe(shown.length)
        expect(shown.length).toBe(o.kept)
        const counted = o.rows.reduce((a, r) => a + (r.kind === 'span' ? 1 : r.spans), 0)
        expect(counted).toBe(t.spans.length)
        const errors = o.rows.reduce((a, r) => a + (r.kind === 'span' ? Number(t.spans[r.span]!.error) : r.errors), 0)
        expect(errors).toBe(t.spans.filter((x) => x.error).length)
        // What a row stands under was shown before it.
        const before = new Set<number>()
        for (const r of o.rows) {
          if (r.under !== null) expect(before.has(r.under)).toBe(true)
          if (r.kind === 'span') before.add(r.span)
        }
      }),
      { numRuns: 500 },
    )
  })

  it('a chain of 20,000 spans and a circle of 20,000 are read without recursion', () => {
    const N = 20_000
    for (const circle of [false, true]) {
      const t = traceOf(otlpTrace(Array.from({ length: N }, (_, i): FakeSpan => ({ traceId: TRACE, spanId: hex(i + 1, 16), ...(i > 0 || circle ? { parentId: hex(i > 0 ? i : N, 16) } : {}), service: 's', name: 'step', start: START + i, ms: 2 * N - 2 * i }))))
      expect([t.roots, t.orphans]).toEqual([[0], 0])
      const path = pathTime(criticalPath(t, 0))
      expect([...path.values()].reduce((a, x) => a + x, 0)).toBe(Number(t.spans[0]!.end - t.spans[0]!.start))
      // Every span is one of a kind here (the only child of its parent) and long: as many as may be shown.
      expect(outline(t, 60, { origins: [], path }).kept).toBe(60)
    }
  })
})

// ---------- the tool ----------

let h: Harness
let t: TestTenant
let k: Key
/** Every tenant's data is set by the test that reads it. */
const has = (spans: FakeSpan[], lines: Parameters<typeof h.prom.signals.set>[1]['lines'] = []) => h.prom.signals.set(t.tenant, { spans, lines })
const trace = (args: Record<string, unknown> = {}) => rest(h, k.key, 'get_trace', { trace_id: TRACE, at: '2026-11-18T11:50:00Z', ...args })
const items = (r: CallResult): any[] => r.structured.data.items
/** What the caller may trust: the text outside of the data blocks. */
const trusted = (r: CallResult): string => {
  let out = ''
  let at = 0
  for (const [a, b] of dataRegions(r.text)) {
    out += r.text.slice(at, a)
    at = b
  }
  return out + r.text.slice(at)
}

beforeAll(async () => {
  reset()
  h = harness()
  t = await newTenant('trace')
  k = await makeKey(t.admin, ['read'], { kind: 'agent' })
})

/** `web` calls `checkout`, which calls `payments` and then `stock`; the payment fails in the database. */
const FAILED: FakeSpan[] = [
  { traceId: TRACE, spanId: hex(1, 16), service: 'web', name: 'GET /checkout', kind: 'SPAN_KIND_SERVER', start: START, ms: 1000, error: '', attrs: { 'http.response.status_code': '502' } },
  { traceId: TRACE, spanId: hex(2, 16), parentId: hex(1, 16), service: 'checkout', name: 'place order', start: START + 10, ms: 980, error: 'payment failed' },
  { traceId: TRACE, spanId: hex(3, 16), parentId: hex(2, 16), service: 'payments', name: 'charge', start: START + 20, ms: 900, error: 'gave up' },
  { traceId: TRACE, spanId: hex(4, 16), parentId: hex(3, 16), service: 'payments', name: 'SELECT cards', kind: 'SPAN_KIND_CLIENT', start: START + 30, ms: 800, error: 'connection refused', attrs: { 'db.system.name': 'postgresql', 'db.query.text': 'SELECT * FROM cards WHERE id = ?', 'server.address': 'db-1' }, events: [{ name: 'exception', attrs: { 'exception.type': 'ConnectionError', 'exception.message': 'connect ECONNREFUSED 10.0.0.7:5432', 'exception.stacktrace': 'at connect (net.js:1)\n  at query (pg.js:20)' } }] },
  { traceId: TRACE, spanId: hex(5, 16), parentId: hex(2, 16), service: 'stock', name: 'reserve', start: START + 930, ms: 40 },
]

describe('get_trace: the summary', () => {
  it('says where the error starts and why, where the time went, and shows the tree', async () => {
    has(FAILED)
    const r = await trace()
    expect(r.status).toBe(200)
    expect(trusted(r)).toContain(`get_trace: ${TRACE}: 5 spans of 4 services over 1s from 2026-11-18T11:50:00.000Z; 4 failed, the errors start in 1.`)
    // One of the four failed spans is where it started: the others failed because of it.
    const errors = items(r).filter((x) => x.row === 'error')
    expect(errors).toHaveLength(1)
    expect(errors[0]).toMatchObject({ spanId: hex(4, 16), service: 'payments', name: 'SELECT cards', message: 'connection refused', exception: { type: 'ConnectionError', message: 'connect ECONNREFUSED 10.0.0.7:5432' }, path: ['web: GET /checkout', 'checkout: place order', 'payments: charge'] })
    expect(r.text).toContain('error in payments: SELECT cards | +30ms, 800ms | span 0000000000000004\n  "connection refused"; exception ConnectionError "connect ECONNREFUSED 10.0.0.7:5432"')
    // 1,000 ms: 800 in the database, 100 + 100 around it, 40 in stock.
    const path = items(r).find((x) => x.row === 'criticalPath')
    expect(path.rootMs).toBe(1000)
    expect(path.parts[0]).toMatchObject({ service: 'payments', name: 'SELECT cards', ms: 800, share: 0.8 })
    expect(path.parts.reduce((a: number, x: { ms: number }) => a + x.ms, 0)).toBeCloseTo(1000, 6)
    expect(items(r).filter((x) => x.row === 'span').map((x) => [x.depth, x.name])).toEqual([[0, 'GET /checkout'], [1, 'place order'], [2, 'charge'], [3, 'SELECT cards'], [2, 'reserve']])
    // The next call it names works, and is about that span.
    expect(trusted(r)).toContain(`"span_id": "${hex(4, 16)}" for all of the first error`)
    const span = await trace({ span_id: hex(4, 16) })
    // Its line break is shown as a character, like every other in a value.
    expect(span.text).toContain('exception.stacktrace = at connect (net.js:1) ⏎   at query (pg.js:20)')
    expect(span.text).toContain('attribute db.query.text = SELECT * FROM cards WHERE id = ?')
  })

  it('5,000 spans take no more than the default budget: those worth showing one by one, every other one counted', async () => {
    // One root, 40 workers, 124 calls each, a few of them failed.
    const spans: FakeSpan[] = [{ traceId: TRACE, spanId: hex(1, 16), service: 'batch', name: 'run', start: START, ms: 60_000 }]
    for (let i = 1; spans.length < 5000; i++) {
      const worker = i <= 40
      spans.push({ traceId: TRACE, spanId: hex(i + 1, 16), parentId: hex(worker ? 1 : 2 + (i % 40), 16), service: worker ? 'worker' : `store-${i % 3}`, name: worker ? 'part' : i % 2 ? 'read row' : 'write row', start: START + (worker ? i : 100 + i * 10), ms: worker ? 59_000 : 5 + (i % 7), ...(i % 997 === 0 ? { error: 'timeout' } : {}) })
    }
    has(spans)
    const r = await trace()
    expect(r.structured.truncated).toBe(false)
    expect(r.structured.tokens).toBeLessThanOrEqual(2000)
    const rows = items(r)
    const shown = rows.filter((x) => x.row === 'span')
    const one = shown.length
    // The root, the five that failed with the workers they ran in, the one worker that was waited for
    // to the end, and the three longest. The other workers and all calls are counted.
    expect(shown.filter((x) => x.error)).toHaveLength(5)
    expect(new Set(shown.map((x) => x.name))).toEqual(new Set(['run', 'part', 'read row', 'write row']))
    expect(one).toBeGreaterThanOrEqual(1 + 5 + 5)
    expect(one).toBeLessThanOrEqual(1 + 5 + 5 + 1 + 3)
    expect(one + rows.filter((x) => x.row === 'group' || x.row === 'rest').reduce((a, x) => a + x.spans, 0)).toBe(5000)
    expect(trusted(r)).toContain(`${one} spans one by one, the others counted`)
    expect(trusted(r)).toContain('5 failed, the errors start in 5')
    expect(rows.filter((x) => x.row === 'error')).toHaveLength(5)
    // The structured result does not hold them all either.
    expect(JSON.stringify(r.structured).length).toBeLessThan(60_000)
  })

  it('more places where errors start than it tells in full are counted', async () => {
    has([{ traceId: TRACE, spanId: hex(1, 16), service: 'a', name: 'root', start: START, ms: 100 }, ...Array.from({ length: 14 }, (_, i): FakeSpan => ({ traceId: TRACE, spanId: hex(i + 2, 16), parentId: hex(1, 16), service: 'a', name: `call ${i}`, start: START + i, ms: 5, error: `failed ${i}` }))])
    const r = await trace()
    expect(items(r).filter((x) => x.row === 'error')).toHaveLength(10)
    expect(r.text).toContain('(errors start in 4 more spans; the view "spans" has them all)')
  })

  it('spans whose parent never came are roots, and are said to be', async () => {
    has([{ traceId: TRACE, spanId: hex(1, 16), service: 'a', name: 'one', start: START, ms: 100 }, { traceId: TRACE, spanId: hex(2, 16), parentId: hex(99, 16), service: 'b', name: 'two', start: START + 1, ms: 5 }])
    const r = await trace()
    expect(trusted(r)).toContain('none failed; 2 roots; 1 span names a parent that is not here (not sent, still to come, or started earlier). Only spans that started within two hours of "at" were looked for; without "at" every part is.')
    expect(items(r).filter((x) => x.row === 'span').map((x) => x.name)).toEqual(['one', 'two'])
  })

  it('circles, a span that is its own parent, and ids sent twice show every span once', async () => {
    has([
      { traceId: TRACE, spanId: hex(1, 16), parentId: hex(2, 16), service: 'a', name: 'one', start: START, ms: 50 },
      { traceId: TRACE, spanId: hex(2, 16), parentId: hex(1, 16), service: 'a', name: 'two', start: START + 1, ms: 40 },
      { traceId: TRACE, spanId: hex(3, 16), parentId: hex(3, 16), service: 'a', name: 'self', start: START + 2, ms: 1 },
      { traceId: TRACE, spanId: hex(4, 16), parentId: hex(2, 16), service: 'a', name: 'twice', start: START + 3, ms: 9 },
      { traceId: TRACE, spanId: hex(4, 16), parentId: hex(4, 16), service: 'b', name: 'twice', start: START + 4, ms: 8 },
    ])
    const r = await trace()
    expect(r.status).toBe(200)
    expect(items(r).filter((x) => x.row === 'span').map((x) => x.name).sort()).toEqual(['one', 'self', 'twice', 'twice', 'two'])
    const both = await trace({ span_id: hex(4, 16) })
    expect(trusted(both)).toContain('2 spans were sent with this id, all of them below')
  })
})

describe('get_trace: every span, and one span', () => {
  it('pages through all the spans of a large trace, each once, in the order they started', async () => {
    const spans = Array.from({ length: 900 }, (_, i): FakeSpan => ({ traceId: TRACE, spanId: hex(i + 1, 16), ...(i ? { parentId: hex(1 + (i % 9), 16) } : {}), service: `s${i % 4}`, name: `op ${i}`, start: START + i, ms: 3 }))
    has(spans)
    const names: string[] = []
    let cursor: string | null = null
    let pages = 0
    do {
      const r = await trace({ view: 'spans', max_tokens: 3000, ...(cursor ? { cursor } : {}) })
      expect(r.text.length).toBeLessThanOrEqual(12_000)
      names.push(...items(r).map((x) => x.name))
      cursor = r.structured.cursor
      pages++
    } while (cursor)
    expect(names).toEqual(spans.map((x) => x.name))
    expect(pages).toBeGreaterThan(3)
  })

  it('a trace that grew between two pages is said to have', async () => {
    const spans = Array.from({ length: 200 }, (_, i): FakeSpan => ({ traceId: TRACE, spanId: hex(i + 1, 16), service: 's', name: `op ${i}`, start: START + i, ms: 3 }))
    has(spans)
    const first = await trace({ view: 'spans', max_tokens: 1000 })
    expect(trusted(first)).not.toContain('spans now')
    has([...spans, { traceId: TRACE, spanId: hex(999, 16), service: 's', name: 'late', start: START, ms: 1 }])
    const second = await trace({ view: 'spans', max_tokens: 1000, cursor: first.structured.cursor })
    expect(trusted(second)).toContain('The trace has 201 spans now and had 200 on the first page')
  })

  it('one span has every attribute, event, link and child, a long value whole', async () => {
    const long = 'x'.repeat(3000)
    has([
      { ...FAILED[1]!, parentId: undefined, attrs: { sql: long, list: ['a', 'b'] }, resource: { 'k8s.pod.name': 'checkout-1' }, links: [{ traceId: 'b2'.padEnd(32, '0'), spanId: hex(7, 16), attrs: { why: 'retry' } }] },
      FAILED[2]!,
    ])
    const r = await trace({ span_id: hex(2, 16), max_tokens: 8000 })
    const byRow = (row: string) => items(r).filter((x) => x.row === row)
    expect(byRow('attribute').map((x) => x.name)).toEqual(['sql', 'list'])
    expect(r.text).toContain('attribute list = ["a","b"]')
    expect(byRow('resource').map((x) => [x.name, x.value])).toEqual([['service.name', 'checkout'], ['k8s.pod.name', 'checkout-1']])
    expect(byRow('link')[0]).toMatchObject({ traceId: 'b2'.padEnd(32, '0'), spanId: hex(7, 16), attributes: { why: 'retry' } })
    expect(byRow('child').map((x) => x.name)).toEqual(['charge'])
  })
})

describe('get_trace: the log lines of the trace', () => {
  const at = (ms: number) => START + ms
  it('lists what was logged with the trace id, oldest first, with the span each line was written in', async () => {
    has(FAILED, [
      { at: at(35), stream: { service_name: 'payments' }, meta: { trace_id: TRACE, span_id: hex(4, 16), severity_text: 'ERROR' }, line: 'connect ECONNREFUSED 10.0.0.7:5432' },
      { at: at(5), stream: { service_name: 'web' }, meta: { trace_id: TRACE, span_id: hex(1, 16), severity_text: 'INFO' }, line: 'GET /checkout' },
      { at: at(36), stream: { service_name: 'payments' }, meta: { trace_id: 'ff'.repeat(16), severity_text: 'ERROR' }, line: 'of another trace' },
      { at: at(37), stream: { service_name: 'billing' }, meta: { trace_id: TRACE, severity_text: 'INFO' }, line: 'of a service that is not in the trace' },
    ])
    const r = await trace({ view: 'logs' })
    expect(trusted(r)).toContain('2 log lines have its trace id (from 60 s before the trace to 60 s after it, in the logs of its services), oldest first. Columns: time after the trace\'s start | level | service | span | line')
    expect(items(r).map((x) => [x.offsetMs, x.level, x.service, x.spanId, x.line])).toEqual([[5, 'info', 'web', hex(1, 16), 'GET /checkout'], [35, 'error', 'payments', hex(4, 16), 'connect ECONNREFUSED 10.0.0.7:5432']])
    expect(r.text).toContain(`+35ms | error | payments | SELECT cards ${hex(4, 16)} | connect ECONNREFUSED`)
  })

  it('lines that carry the id and lines that only print it are one list, whatever the label is called', async () => {
    has(FAILED, [
      { at: at(5), stream: { service_name: 'web' }, meta: { trace_id: TRACE, severity_text: 'INFO' }, line: 'GET /checkout' },
      { at: at(20), stream: { service_name: 'payments' }, meta: { traceID: TRACE.toUpperCase(), severity_text: 'ERROR' }, line: 'deadlock detected' },
      { at: at(35), stream: { service_name: 'payments' }, meta: { severity_text: 'ERROR' }, line: `charge failed trace_id=${TRACE}` },
      { at: at(36), stream: { service_name: 'payments' }, meta: { trace_id: TRACE, severity_text: 'INFO' }, line: `both trace_id=${TRACE}` },
      { at: at(37), stream: { service_name: 'payments' }, meta: { traceId: 'ff'.repeat(16) }, line: 'of another trace' },
    ])
    const r = await trace({ view: 'logs' })
    expect(items(r).map((x) => x.offsetMs)).toEqual([5, 20, 35, 36])
    expect(trusted(r)).toContain('4 log lines have its trace id, 1 of them only in the text (from 60 s')
    expect(r.structured).toMatchObject({ matched: 4, read: 4 })
  })

  it('finds an id written in the text, in capitals or without its zeros, and lines of streams without a service', async () => {
    has(FAILED, [{ at: at(5), stream: { service_name: 'web' }, line: `request trace=${TRACE.toUpperCase()} done` }])
    const text = await trace({ view: 'logs' })
    expect(trusted(text)).toContain('1 log line has its trace id in the text')
    has(FAILED, [{ at: at(5), stream: { job: 'nginx' }, line: `GET /checkout 502 ${TRACE}` }])
    const other = await trace({ view: 'logs' })
    expect(trusted(other)).toContain('1 log line has its trace id in the text (from 60 s before the trace to 60 s after it, in the streams with the label job)')
    expect(items(other)[0].line).toContain('GET /checkout 502')
  })

  it('a short id is looked for with its zeros, not as the few digits it ends with', async () => {
    const short = '1'.padStart(32, '0')
    has([{ ...FAILED[1]!, traceId: short, parentId: undefined }], [{ at: at(5), stream: { service_name: 'checkout' }, line: 'order 1201 took 31 ms' }, { at: at(6), stream: { service_name: 'checkout' }, line: 'trace=0000000000000001 done' }])
    const r = await trace({ trace_id: '1', view: 'logs' })
    expect(items(r).map((x) => x.line)).toEqual(['trace=0000000000000001 done'])
  })

  it('says when there are none, and where it looked', async () => {
    has(FAILED, [{ at: at(5), stream: { service_name: 'web' }, line: 'no id here' }])
    const r = await trace({ view: 'logs' })
    expect(trusted(r)).toContain('No line in the logs of its services has its trace id, as a label or in its text (from 60 s before the trace to 60 s after it). The services may not put')
    expect(items(r)).toEqual([])
  })

  it('names the other streams it searched, and those it could not search', async () => {
    const lines: FakeLine[] = [{ at: at(5), stream: { service_name: 'web' }, line: 'no id here' }, { at: at(6), stream: { host: 'h1' }, line: 'none here either' }]
    has(FAILED, lines)
    expect(trusted(await trace({ view: 'logs' }))).toContain('No line in the logs of its services has its trace id, as a label or in its text, and none in the streams with the label host either (from 60 s ')
    for (const [status, said, why] of [[422, 'query exceeded limit max_log_rows: at least 90000 rows in range, the limit is 30000', 'that is more than one query may read'], [503, 'busy', 'the query service did not answer']] as const) {
      const busy = harness({ prom: { signalErrors: { '{host=~".+"}': [status, said] } } })
      busy.prom.signals.set(t.tenant, { spans: FAILED, lines })
      const r = await rest(busy, k.key, 'get_trace', { trace_id: TRACE, at: '2026-11-18T11:50:00Z', view: 'logs' })
      expect(r.status).toBe(200)
      expect(trusted(r)).toContain(`has its trace id, as a label or in its text (from 60 s before the trace to 60 s after it). The streams with the label host were not searched: ${why}. The services may not`)
    }
  })

  it('looks closer around the trace where a minute on each side is more than the limits allow', async () => {
    const tight = harness({ prom: { signalMaxSeconds: 30 } })
    tight.prom.signals.set(t.tenant, { spans: FAILED, lines: [{ at: at(35), stream: { service_name: 'payments' }, meta: { trace_id: TRACE }, line: 'refused' }] })
    const r = await rest(tight, k.key, 'get_trace', { trace_id: TRACE, view: 'logs', at: '2026-11-18T11:50:00Z' })
    expect(trusted(r)).toContain('from 5 s before the trace to 5 s after it')
    expect(items(r)).toHaveLength(1)
  })
})

describe('get_trace: what it cannot answer', () => {
  it('an id nobody has is a 404 that says how to look in the logs', async () => {
    has(FAILED)
    const r = await rest(h, k.key, 'get_trace', { trace_id: 'beef' })
    expect([r.status, r.structured.error.code]).toEqual([404, 'not-found'])
    expect(r.structured.error.fix).toContain(`| trace_id="${'beef'.padStart(32, '0')}"`)
    expect((await rest(h, k.key, 'get_trace', { trace_id: '0' })).structured.error.code).toBe('invalid-arguments')
    expect((await rest(h, k.key, 'get_trace', { trace_id: 'not hex' })).structured.error.code).toBe('invalid-arguments')
    expect((await trace({ at: undefined, span_id: hex(77, 16) })).structured.error.message).toBe(`The trace has no span ${hex(77, 16)}.`)
    expect((await trace({ at: 'yesterday-ish' })).structured.error.code).toBe('invalid-arguments')
  })

  it('a wrong time still finds the trace, and says the time was wrong', async () => {
    has(FAILED)
    const r = await trace({ at: '2026-11-18T02:00:00Z' })
    expect(r.status).toBe(200)
    expect(trusted(r)).toContain('Note: the trace did not run within two hours of "at"')
  })

  it('a trace that goes on after what one read around "at" covers is read whole, on every page, or says that it is not', async () => {
    const HOUR = 3_600_000
    const night = START - 7 * HOUR
    const job = (n: number, name: string, start: number, ms: number, more: Partial<FakeSpan> = {}): FakeSpan => ({ traceId: TRACE, spanId: hex(n, 16), ...(n > 1 ? { parentId: hex(1, 16) } : {}), service: 'reports', name, start: night + start, ms, ...more })
    const NIGHTLY = [job(1, 'nightly', 0, 6 * HOUR), job(2, 'step one', 1000, 5000), ...Array.from({ length: 200 }, (_, i) => job(i + 3, `part ${i}`, 60_000 + i * 60_000, 50_000)), job(300, 'step last', 6 * HOUR - 9000, 8000, { error: 'the disk is full' })]
    has(NIGHTLY)
    const at = new Date(night).toISOString()
    const r = await trace({ at })
    expect(trusted(r)).toContain('203 spans of 1 service over 6h from ')
    expect(trusted(r)).toContain('1 failed, the errors start in 1.')
    expect(items(r).find((x) => x.row === 'error')).toMatchObject({ name: 'step last', message: 'the disk is full' })
    expect(r.text).not.toContain('Note:')
    // Later pages do not go back to a part of it.
    let all = 0
    for (let args: Record<string, unknown> | null = { view: 'spans', at, max_tokens: 2000 }; args; ) {
      const page = await trace(args)
      expect(page.status).toBe(200)
      expect(page.text).not.toMatch(/Note:|rows can repeat/)
      expect(page.structured.spans).toBe(203)
      all += items(page).length
      args = page.structured.cursor ? { ...args, cursor: page.structured.cursor } : null
    }
    expect(all).toBe(203)
    // From the middle of it, as a log line gives the time: the root started before what is read.
    const mid = await trace({ at: new Date(night + 3 * HOUR).toISOString() })
    expect(trusted(mid)).toMatch(/spans name a parent that is not here \(not sent, still to come, or started earlier\)\. Only spans that started within two hours/)
    // Too much to look through without the time: what was read, and that it is not all.
    const many = harness({ prom: { signalNoTraceIndex: true } })
    many.prom.signals.set(t.tenant, { spans: NIGHTLY, lines: [] })
    const part = await rest(many, k.key, 'get_trace', { trace_id: TRACE, at })
    expect(trusted(part)).toMatch(/ Only spans that started within two hours of "at" were looked for, and the trace goes on after them; reading all of it failed, so for the rest give a later time as "at"\.\n/)
    expect(part.structured.spans).toBeLessThan(203)
  })

  it('with "at", every view says that only a part was looked for, also when nothing it read shows that there is more', async () => {
    const HOUR = 3_600_000
    const queue: FakeSpan[] = [
      { traceId: TRACE, spanId: hex(1, 16), service: 'shop', name: 'publish order', start: START - 3 * HOUR, ms: 20 },
      { traceId: TRACE, spanId: hex(2, 16), parentId: hex(1, 16), service: 'worker', name: 'process order', start: START, ms: 50, error: 'card expired' },
    ]
    has(queue)
    const near = 'Only spans that started within two hours of "at" were looked for; without "at" every part is.\n'
    const at = new Date(START - 3 * HOUR).toISOString()
    for (const view of [{}, { view: 'spans' }, { view: 'logs' }, { span_id: hex(1, 16) }]) {
      const part = await trace({ at, ...view })
      expect(part.structured.spans).toBe(1)
      expect(trusted(part).split('\n')[0] + '\n', JSON.stringify(view)).toContain(near)
      const all = await trace({ at: undefined, ...view })
      expect(all.structured.spans).toBe(2)
      expect(all.text).not.toContain('two hours')
    }
    // The same of a span that is not there.
    expect((await trace({ at, span_id: hex(2, 16) })).structured.error).toMatchObject({ code: 'not-found', message: `No span ${hex(2, 16)} is among those of the trace that started within two hours of "at".`, fix: expect.stringContaining('without "at"') })
    // A search knows how long it is, and proposes to read all of it.
    const found = async () => /^Next: get_trace (\{.*?\})/m.exec(trusted(await rest(h, k.key, 'query', { lang: 'traceql', expr: '{ }', from: 'now-6h' })))![1]!
    expect(JSON.parse(await found())).toEqual({ trace_id: TRACE })
    has([{ ...queue[0]!, ms: 2 * HOUR - 1 }])
    expect(JSON.parse(await found())).toEqual({ trace_id: TRACE, at })
    has([{ ...queue[0]!, ms: 2 * HOUR }])
    expect(JSON.parse(await found())).toEqual({ trace_id: TRACE })
  })

  it('a refused look for its lines, or for the trace, proposes what some tool takes', async () => {
    const limit = 'query exceeded limit max_log_rows: at least 90000 rows in range, the limit is 30000'
    for (const [status, said] of [[422, limit], [503, 'query timed out'], [422, 'evaluation error: the query produces more than 500 series']] as const) {
      const busy = harness({ prom: { signalErrors: { '/loki/api/v1/query_range': [status, said] } } })
      busy.prom.signals.set(t.tenant, { spans: FAILED, lines: [] })
      const r = await rest(busy, k.key, 'get_trace', { trace_id: TRACE, view: 'logs' })
      const fix = r.structured.error.fix as string
      expect(fix, said).toMatch(/^Ask for the lines of one service: query with "lang": "logql", "from": "[^"]+", "to": "[^"]+" and \{service_name="<a service of this trace>"\} \| trace_id="/)
      expect(fix).toContain(`"${TRACE}"`)
      expect(r.structured.suggestedRange).toBeUndefined()
      // Filled in, it is a query, and it has the trace's lines.
      const [, from, to] = /"from": "([^"]+)", "to": "([^"]+)"/.exec(fix)!
      has(FAILED, [{ at: START + 5, stream: { service_name: 'web' }, meta: { trace_id: TRACE }, line: 'refused' }])
      expect((await rest(h, k.key, 'query', { lang: 'logql', from, to, expr: `{service_name="web"} | trace_id="${TRACE}"` })).structured.matched).toBe(1)
    }
    const slow = harness({ prom: { signalErrors: { '/api/v2/traces/': [503, 'query timed out'] } } })
    const fix = (await rest(slow, k.key, 'get_trace', { trace_id: TRACE })).structured.error.fix as string
    expect(fix).toMatch(/^Ask again: /)
    expect(fix).not.toMatch(/"from"|"to"/)
  })

  it('lines too long to be read a thousand at a time are read a quarter at a time, and that is said', async () => {
    const wide = harness({ prom: { signalMaxLines: 250 } })
    wide.prom.signals.set(t.tenant, { spans: FAILED, lines: Array.from({ length: 300 }, (_, i) => ({ at: START + i, stream: { service_name: 'web' }, meta: { trace_id: TRACE }, line: `line ${i}` })) })
    const r = await rest(wide, k.key, 'get_trace', { trace_id: TRACE, view: 'logs' })
    expect([r.status, r.structured.read, r.structured.matched]).toEqual([200, 250, 300])
    expect(trusted(r)).toMatch(/^Note: so many of these lines are more than this server reads at once; at most 250 were asked for\.\n/)
  })

  it('a trace that is more than the limits allow is refused with a way to go on', async () => {
    const big = harness({ prom: { signalErrors: { '/api/v2/traces/': [422, 'query exceeded limit max_spans: it would hold more than 30000 spans, the limit is 30000. The trace has more spans than one query may hold.'] } } })
    big.prom.signals.set(t.tenant, { spans: FAILED, lines: [] })
    const r = await rest(big, k.key, 'get_trace', { trace_id: TRACE, at: '2026-11-18T11:50:00Z' })
    expect([r.status, r.structured.error.code]).toEqual([422, 'query-failed'])
    expect(r.structured.error.fix).toContain(`{ trace:id = "${TRACE}" && status = error }`)
  })

  it('another tenant\'s trace is not there', async () => {
    has(FAILED)
    const other = await newTenant('trace-other')
    const key = await makeKey(other.admin, ['read'])
    const r = await rest(h, key.key, 'get_trace', { trace_id: TRACE, at: '2026-11-18T11:50:00Z' })
    expect([r.status, r.structured.error.code]).toEqual([404, 'not-found'])
  })

  it('MCP and the JSON API give the same answer', async () => {
    has(FAILED, [{ at: START + 35, stream: { service_name: 'payments' }, meta: { trace_id: TRACE }, line: 'refused' }])
    const same = (x: string) => x.replace(/viz-data [0-9a-f]+/g, 'viz-data N')
    for (const args of [{}, { view: 'spans' }, { view: 'logs' }, { span_id: hex(4, 16) }]) {
      const all = { trace_id: TRACE, at: '2026-11-18T11:50:00Z', ...args }
      const [a, b] = [await rest(h, k.key, 'get_trace', all), await mcp(h, k.key, 'get_trace', all)]
      expect(same(b.text)).toBe(same(a.text))
      expect(b.structured.data).toEqual(a.structured.data)
    }
  })
})
