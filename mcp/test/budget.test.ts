import fc from 'fast-check'
import { beforeAll, describe, expect, it } from 'vitest'
import { type Harness, type Key, NOW_MS, controlCall, createDashboard, example, harness, makeKey, newTenant, reset, rest, telemetry, type TestTenant } from './helpers'
import type { FakeLine, FakeSpan } from './fake/signals'
import { type Item, MIN_TOKENS, page, tokensOf } from '../src/page'
import { dataRegions } from '../src/untrusted'

/**
 * Token budgets hold, and cursors continue without loss or duplication:
 * - `page()` itself, over arbitrary item sizes and budgets (many runs, fast);
 * - every pageable tool, end to end, with a different random budget on every page.
 */

describe('page(): the layout of one page', () => {
  it('never exceeds the budget; pages cover every item exactly once; always progresses', () => {
    fc.assert(
      fc.property(
        fc.array(fc.string({ minLength: 0, maxLength: 900 }), { minLength: 0, maxLength: 60 }),
        fc.array(fc.integer({ min: MIN_TOKENS, max: 4000 }), { minLength: 1, maxLength: 8 }),
        (texts, budgets) => {
          const items: Item[] = texts.map((x, i) => ({ key: `k${i}`, text: `${i}:${x.replace(/\n/g, ' ')}\n`, data: i }))
          const seen: string[] = []
          let offset = 0
          let pages = 0
          for (;;) {
            const budget = budgets[pages % budgets.length]! * 4
            const p = page({ header: 'h: test\n', items, offset, budgetChars: budget, cursorFor: (o) => `c${o}` })
            expect(p.text.length).toBeLessThanOrEqual(budget)
            expect(dataRegions(p.text).length).toBe(1)
            seen.push(...p.shown.map((x) => x.key))
            pages++
            if (p.next === null) break
            expect(p.next).toBeGreaterThan(offset) // progress
            offset = p.next
            expect(pages).toBeLessThanOrEqual(items.length + 1)
          }
          expect(seen).toEqual(items.map((x) => x.key))
        },
      ),
      { numRuns: 400 },
    )
  })

  it('in a budget too small for all of it the block is closed, the cursor is whole, and what counts as shown is there to read', () => {
    const words = (min: number, max: number) => fc.integer({ min, max }).map((n) => 'w'.repeat(n))
    fc.assert(
      fc.property(words(1, 700), words(0, 3000), words(0, 300), fc.array(words(1, 900), { minLength: 1, maxLength: 6 }), fc.integer({ min: MIN_TOKENS, max: 500 }), (header, prelude, hint, texts, budget) => {
        const items: Item[] = texts.map((x, i) => ({ key: `k${i}`, text: `item${i} ${x}\n`, data: i }))
        const cursor = (o: number) => `c1.${'x'.repeat(200)}${o}`
        let offset = 0
        for (;;) {
          const p = page({ header, items, offset, budgetChars: budget * 4, prelude: prelude && offset === 0 ? `${prelude}\n` : '', footer: () => (hint ? `${hint}\n` : ''), cursorFor: cursor })
          expect(p.text.length).toBeLessThanOrEqual(budget * 4)
          expect(dataRegions(p.text).length).toBe(1)
          expect(p.text.match(/^```/gm)!.length).toBe(2)
          expect(p.shown.length).toBeGreaterThan(0)
          for (const x of p.shown) expect(p.text).toContain(`${x.key.replace('k', 'item')} w`)
          if (p.next === null) break
          expect(p.text).toContain(`with cursor "${cursor(p.next)}" to continue.`)
          offset = p.next
        }
      }),
      { numRuns: 400 },
    )
  })
})

let h: Harness
let t: TestTenant
let k: Key

beforeAll(async () => {
  reset()
  h = harness()
  t = await newTenant('budget')
  telemetry(h, t.tenant)
  k = await makeKey(t.admin, ['read', 'dashboards:read', 'dashboards:write'], { kind: 'agent' })
  await createDashboard(t.admin, example('service_red'))
  await createDashboard(t.admin, example('viz_ingest_pipeline'))
  h.prom.signals.set(t.tenant, signals())
  // Some history to page through.
  for (let i = 0; i < 6; i++) {
    const base = (await controlCall(t.admin, 'GET', '/dashboards/viz_ingest_pipeline')).body.revision
    await controlCall(t.admin, 'PATCH', '/dashboards/viz_ingest_pipeline', { ops: [{ op: 'replace', path: '/metadata/title', value: `viz ingest ${i}` }], baseRevision: base, message: `rename ${i}` })
  }
})

const id = (n: number, digits: number): string => n.toString(16).padStart(digits, 'a')
/** Forty small traces and one of 150 spans, a third of them failed; 400 lines, some at one time, of fifteen kinds. */
function signals(): { spans: FakeSpan[]; lines: FakeLine[] } {
  const spans: FakeSpan[] = []
  for (let i = 0; i < 40; i++) spans.push({ traceId: id(i + 1, 32), spanId: id(1, 16), service: `svc-${i % 7}`, name: `GET /${i % 5}`, start: NOW_MS - (i + 1) * 60_000, ms: 10 + i, ...(i % 3 ? {} : { error: `failed ${i}` }), attrs: { 'http.route': `/${i % 5}`, 'user.id': String(i) } })
  for (let i = 0; i < 150; i++) spans.push({ traceId: BIG, spanId: id(i + 1, 16), ...(i ? { parentId: id(((i - 1) >> 1) + 1, 16) } : {}), service: `svc-${i % 7}`, name: `step ${i % 40}`, start: NOW_MS - 1_800_000 + i, ms: 500 - i, ...(i % 3 ? {} : { error: `failed ${i}` }) })
  const KINDS = ['alpha', 'beta', 'gamma', 'delta', 'epsilon', 'zeta', 'eta', 'theta', 'iota', 'kappa', 'lambda', 'my', 'ny', 'xi', 'omikron']
  const lines: FakeLine[] = Array.from({ length: 400 }, (_, i) => ({ at: NOW_MS - 3_000_000 + (i >> 2) * 5000, stream: { service_name: `svc-${i % 7}` }, meta: { severity_text: i % 9 ? 'INFO' : 'ERROR', ...(i % 4 ? {} : { trace_id: BIG, span_id: id(((i >> 2) % 150) + 1, 16) }) }, line: `${KINDS[i % 15]} worker finished ${KINDS[(i + 1) % 15]} batch number ${i} of today` }))
  return { spans, lines }
}
const BIG = 'b16'.padEnd(32, '0')

/** Identity of an item in each tool's structured output. */
const idOf: Record<string, (x: any) => string> = {
  search_telemetry: (x) => x.name ?? JSON.stringify([x.service ?? x.label, x.operation ?? x.value]),
  describe_metric: (x) => x.label,
  validate_query: (x) => `${x.code ?? 'sel'}:${x.message ?? x.selector}`,
  query: (x) => x.traceId && x.spans ? x.traceId : x.timeUnixNano ? `${x.timeUnixNano} ${x.line}` : (x.pattern ?? JSON.stringify([x.labels, x.series ?? null, x.from ?? null, x.more ?? null])),
  get_trace: (x) => JSON.stringify(x), // a group of spans says which span it is counted under
  get_dashboard: (x) => x.path ?? x.id,
  list_revisions: (x) => String(x.number),
  get_schema: (x) => String(x.part),
  preview_dashboard_change: (x) => JSON.stringify(x),
}

const CALLS: [string, Record<string, unknown>][] = [
  ['search_telemetry', { q: 'viz shard ingest http node', limit: 40 }],
  ['describe_metric', { name: 'http_server_request_duration_seconds_bucket', top_values: 8 }],
  ['validate_query', { expr: 'sum(rate(http_server_requests_total[5m])) / sum(rate(viz_ingest_samples_total[5m])) + rate(node_load5[5m]) + rate(nope_metric_one[5m]) + rate(nope_metric_two[5m])' }],
  ['query', { expr: 'rate(http_server_requests_total[5m])', top_k: 50 }],
  ['query', { expr: 'rate(http_server_requests_total{env="prod"}[5m])', format: 'table' }],
  ['query', { expr: 'viz_shard_buffer_bytes', format: 'series', step: '1m' }],
  ['get_dashboard', { id: 'service_red', view: 'spec' }],
  ['get_dashboard', { id: 'viz_ingest_pipeline', view: 'resolved' }],
  ['list_revisions', { id: 'viz_ingest_pipeline', limit: 3 }],
  ['get_schema', { kind: 'dashboard' }],
  ['search_telemetry', { q: 'step', signal: 'traces', limit: 50 }],
  ['search_telemetry', { q: 'svc', signal: 'logs', limit: 50 }],
  ['query', { lang: 'traceql', expr: '{ }', limit: 41 }],
  ['query', { lang: 'traceql', expr: '{ } | count_over_time() by (name)', instant: true, top_k: 50 }],
  ['query', { lang: 'logql', expr: '{service_name=~"svc-.*"}', top_k: 50 }],
  ['query', { lang: 'logql', expr: '{service_name=~"svc-.*"}', format: 'lines' }],
  ['get_trace', { trace_id: BIG }],
  ['get_trace', { trace_id: BIG, view: 'spans' }],
  ['get_trace', { trace_id: BIG, view: 'logs' }],
  ['get_trace', { trace_id: BIG, span_id: id(1, 16) }],
]

/** All pages of an answer. Each that is not the last brings items that no page before it had: so they come to an end, however many there are. */
async function all(tool: string, args: Record<string, unknown>, budgets: number[]): Promise<{ ids: string[]; pages: number }> {
  const ids: string[] = []
  let cursor: string | null = null
  let pages = 0
  do {
    const budget = budgets[pages % budgets.length]!
    const before = ids.length
    const r = await rest(h, k.key, tool, { ...args, max_tokens: budget, ...(cursor ? { cursor } : {}) })
    expect(r.status, r.text).toBe(200)
    expect(r.text.length).toBeLessThanOrEqual(budget * 4)
    expect(r.structured.tokens).toBeLessThanOrEqual(budget)
    if (tool === 'read_dashboard') ids.push(...r.structured.data.panels.map((p: any) => p.id))
    else ids.push(...r.structured.data.items.map(idOf[tool]!))
    cursor = r.structured.cursor
    expect(r.structured.truncated || cursor === null).toBe(true)
    pages++
    expect(new Set(ids).size, `page ${pages} repeats an item`).toBe(ids.length)
    if (cursor) expect(ids.length, `page ${pages} brings nothing and says that there is more`).toBeGreaterThan(before)
  } while (cursor)
  return { ids, pages }
}

describe('the text alone', () => {
  it('names every id, revision and cursor of the answer: a model gets nothing else over MCP', async () => {
    let checked = 0
    for (const [tool, args] of [...CALLS, ['search_dashboards', {}], ['get_dashboard', { id: 'service_red' }], ['read_dashboard', { id: 'service_red', max_tokens: 400 }]] as [string, Record<string, unknown>][]) {
      const r = await rest(h, k.key, tool, { max_tokens: 8000, ...args })
      expect(r.status, r.text).toBe(200)
      const wanted: string[] = []
      const walk = (v: unknown, name: string): void => {
        if (Array.isArray(v)) v.forEach((x) => walk(x, name))
        else if (typeof v === 'object' && v !== null) {
          // Spans of a trace's tree are told apart by name and time; their ids are in the view "spans".
          if (tool === 'get_trace' && !args.view && !args.span_id && (v as { row?: string }).row === 'span') return
          for (const [n, x] of Object.entries(v)) walk(x, n)
        } else if (tool === 'search_dashboards' && name === 'revision') return // Its number is there; the hash a change is written against comes from get_dashboard.
        else if (['id', 'revision', 'cursor', 'traceId', 'spanId'].includes(name) && typeof v === 'string') wanted.push(v)
      }
      walk(r.structured, '')
      for (const x of wanted) expect(r.text, `${tool} ${JSON.stringify(args)}: ${x}`).toContain(x)
      checked += wanted.length
    }
    expect(checked).toBeGreaterThan(300)
  })
})

describe('every pageable tool, end to end', () => {
  it('keeps room for the cursor of the list it reads from, at every budget', async () => {
    for (let max_tokens = 200; max_tokens < 330; max_tokens++) {
      for (const [tool, args] of [['list_revisions', { id: 'viz_ingest_pipeline', limit: 3 }], ['search_dashboards', { limit: 2 }]] as const) {
        const r = await rest(h, k.key, tool, { ...args, max_tokens })
        expect(r.text.length, `${tool} ${max_tokens}`).toBeLessThanOrEqual(max_tokens * 4)
        expect(r.structured.tokens).toBe(tokensOf(r.text))
        if (r.structured.cursor) expect(r.text).toContain(`"${r.structured.cursor}" to continue.`)
      }
    }
  })

  it('length ≤ budget on every page; following the cursor yields exactly the full result', async () => {
    const full = new Map<string, string[]>()
    for (const [tool, args] of CALLS) full.set(`${tool} ${JSON.stringify(args)}`, (await all(tool, args, [32000])).ids)
    await fc.assert(
      fc.asyncProperty(fc.constantFrom(...CALLS), fc.array(fc.integer({ min: 200, max: 3000 }), { minLength: 1, maxLength: 5 }), async ([tool, args], budgets) => {
        const { ids } = await all(tool, args, budgets)
        const want = full.get(`${tool} ${JSON.stringify(args)}`)!
        expect(ids).toEqual(want) // no loss, same order
      }),
      // The smallest budget for every call, and 40 by chance.
      { numRuns: CALLS.length + 40, examples: CALLS.map((call) => [call, [200]]) },
    )
  })

  it('read_dashboard pages through every panel once, in importance order, at any budget', async () => {
    const want = (await all('read_dashboard', { id: 'service_red' }, [32000])).ids
    expect(want.length).toBe(16)
    await fc.assert(
      fc.asyncProperty(fc.array(fc.integer({ min: 300, max: 2500 }), { minLength: 1, maxLength: 4 }), async (budgets) => {
        const { ids } = await all('read_dashboard', { id: 'service_red' }, budgets)
        expect(ids).toEqual(want)
      }),
      { numRuns: 15 },
    )
  })

  it('get_schema parts concatenate to the exact document at the smallest budget, and nothing is cut', async () => {
    let cursor: string | null = null
    let text = ''
    let pages = 0
    do {
      const r = await rest(h, k.key, 'get_schema', { kind: 'dashboard', max_tokens: 200, ...(cursor ? { cursor } : {}) })
      expect(r.structured.cut).toBe(false)
      for (const it of r.structured.data.items) text += it.text
      cursor = r.structured.cursor
      expect(++pages).toBeLessThan(200)
    } while (cursor)
    expect(() => JSON.parse(text)).not.toThrow()
  })

  it('a cursor is bound to its tool and arguments', async () => {
    const first = await rest(h, k.key, 'get_schema', { kind: 'dashboard', max_tokens: 300 })
    const other = await rest(h, k.key, 'get_schema', { kind: 'stat', max_tokens: 300, cursor: first.structured.cursor })
    expect(other.structured.error.code).toBe('bad-cursor')
    const tool = await rest(h, k.key, 'describe_metric', { name: 'node_load5', cursor: first.structured.cursor })
    expect(tool.structured.error.code).toBe('bad-cursor')
    const junk = await rest(h, k.key, 'get_schema', { kind: 'dashboard', cursor: 'c1.!!!' })
    expect(junk.structured.error.code).toBe('bad-cursor')
  })

  it('a later page reads the same window as the first (the range is pinned in the cursor)', async () => {
    const first = await rest(h, k.key, 'query', { expr: 'rate(http_server_requests_total[5m])', top_k: 50, max_tokens: 300, from: 'now-2h' })
    const second = await rest(h, k.key, 'query', { expr: 'rate(http_server_requests_total[5m])', top_k: 50, max_tokens: 300, from: 'now-2h', cursor: first.structured.cursor })
    expect(second.structured.range).toEqual(first.structured.range)
  })
})
