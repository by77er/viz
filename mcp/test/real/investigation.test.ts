import type { Client } from '@modelcontextprotocol/client'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { STRUCTURED_META } from '../../src/mcp'
import { isoNs } from '../../src/signals'
import { clean, dataRegions } from '../../src/untrusted'
import { type CallResult, makeKey, mcpClient, newTenant, rest } from '../helpers'
import { type Incident, incident } from '../incident'
import { type SentLine, type SentSpan, accessLinesOf, linesOf, spansOf, tally } from './sent'
import { type RealWorld, realWorld } from './world'

/**
 * From an error rate that rises to its cause, through the official client and the real query service:
 * every call is one an agent would make from the answer before it, and every number is compared with
 * what was sent. The whole path is walked twice, with the data still in the shards and with it in
 * files, because the query service reads those in different ways and the answers have to be the same.
 */

let w: RealWorld
let inc: Incident
let client: Client
let spans: SentSpan[]
let lines: SentLine[]
let range: { from: string; to: string }

beforeAll(async () => {
  w = await realWorld('incident')
  // The hour that has just ended.
  inc = incident({ end: Math.floor(Date.now() / 60_000) * 60_000 })
  spans = spansOf(inc.traces)
  lines = linesOf(inc.logs)
  expect([spans.length, lines.length]).toEqual([inc.facts.spans, inc.facts.records])
  await w.send(inc)
  client = await mcpClient(w.h, w.agent)
  range = { from: new Date(inc.start).toISOString(), to: new Date(inc.end).toISOString() }
})
afterAll(() => client.close())

/** A call as an agent makes it, and the structured copy to compare with what was sent. The next call is read from the text. */
async function call(name: string, args: Record<string, unknown>): Promise<CallResult> {
  const r = (await client.callTool({ name, arguments: args, _meta: { [STRUCTURED_META]: true } })) as any
  const out = { status: 200, text: r.content[0].text as string, structured: r.structuredContent, isError: r.isError === true }
  expect(out.isError, out.text).toBe(false)
  return out
}
const ask = (lang: string, expr: string, more: Record<string, unknown> = {}) => call('query', { lang, expr, ...range, ...more })
/** The text outside of the data blocks. */
function trusted(r: CallResult): string {
  let out = ''
  let at = 0
  for (const [a, b] of dataRegions(r.text)) {
    out += r.text.slice(at, a)
    at = b
  }
  return out + r.text.slice(at)
}
/** The call an answer proposes, with its arguments copied from the text. */
function next(r: CallResult): [name: string, args: Record<string, unknown>] {
  const m = /^Next: ([a-z_]+) (\{.*?\})/m.exec(trusted(r))
  expect(m, trusted(r)).not.toBeNull()
  return [m![1]!, JSON.parse(m![2]!)]
}
const items = (r: CallResult): any[] => r.structured.data.items
const failedCheckouts = () => spans.filter((x) => x.service === 'web' && x.name === 'POST /checkout' && x.failed)

for (const where of ['in the shards', 'in files'] as const) {
  describe(`with the data ${where}`, () => {
    beforeAll(async () => {
      if (where === 'in files') await w.flush()
    })

    it('the metric: web answers more and more errors, and so do the services behind it', async () => {
      const found = await call('search_telemetry', { q: 'http requests web' })
      expect(items(found).map((x) => x.name)).toContain('http_server_requests_total')
      const r = await ask('promql', 'sum by (service) (rate(http_server_requests_total{status=~"5.."}[5m]))')
      const by = Object.fromEntries(items(r).map((x) => [x.labels.service, x]))
      expect(Object.keys(by).sort()).toEqual(['checkout', 'payments', 'web'])
      for (const s of ['checkout', 'payments']) expect([by[s].trend.direction, by[s].last > 0.02], s).toEqual(['up', true])
      expect(by.web.last).toBeGreaterThan(by.web.min)
    })

    it('the traces behind it: the most recent failed checkouts, and how many there are', async () => {
      const r = await ask('traceql', '{ resource.service.name = "web" && name = "POST /checkout" && status = error }')
      const newest = failedCheckouts().sort((a, b) => (b.startNs > a.startNs ? 1 : -1)).slice(0, 20)
      expect(items(r).map((x) => x.traceId)).toEqual(newest.map((x) => x.traceId))
      expect(r.text).toContain('the 20 most recent that match; there can be more')
      for (const x of items(r)) {
        const sent = spans.filter((s) => s.traceId === x.traceId)
        expect([x.spans, x.errors, x.rootService, x.rootName]).toEqual([sent.length, sent.filter((s) => s.failed).length, 'web', 'POST /checkout'])
      }
      const count = await ask('traceql', '{ resource.service.name = "web" && name = "POST /checkout" && status = error } | count_over_time()', { instant: true })
      expect(items(count).map((x) => x.last)).toEqual([failedCheckouts().length])
      // Every failed trace of the hour can be had: the limit is an argument.
      const all = await ask('traceql', '{ status = error && kind = server && resource.service.name = "web" }', { limit: 200, max_tokens: 32_000 })
      expect(items(all).map((x) => x.traceId).sort()).toEqual([...inc.facts.failed].sort())
      expect(all.structured.limitReached).toBe(false)
    })

    it('one of them: the errors start three calls down, in the connection pool of payments', async () => {
      const found = await ask('traceql', '{ resource.service.name = "web" && name = "POST /checkout" && status = error }')
      const [name, args] = next(found)
      expect(name).toBe('get_trace')
      const r = await call(name, args)
      const sent = spans.filter((x) => x.traceId === args.trace_id)
      const errors = items(r).filter((x) => x.row === 'error')
      const origin = sent.find((x) => x.name === 'pool.acquire')!
      expect(errors.map((x) => [x.service, x.name, x.spanId, x.message])).toEqual([['payments', 'pool.acquire', origin.spanId, inc.facts.message]])
      expect(errors[0].exception).toEqual({ type: 'PoolTimeoutError', message: inc.facts.message })
      expect(errors[0].path).toEqual(['web: POST /checkout', 'web: POST /orders', 'checkout: POST /orders', 'checkout: POST /charge', 'payments: POST /charge'])
      expect([r.structured.spans, r.structured.failed]).toEqual([sent.length, sent.filter((x) => x.failed).length])
      const path = items(r).find((x) => x.row === 'criticalPath')
      expect([path.parts[0].service, path.parts[0].name, path.parts[0].share > 0.9]).toEqual(['payments', 'pool.acquire', true])

      // The span whole: the stack trace a person would open it for.
      const one = await call(name, { ...args, span_id: /"span_id": "([0-9a-f]{16})"/.exec(trusted(r))![1]! })
      expect(items(one).find((x) => x.row === 'event').attributes['exception.stacktrace']).toContain('Ledger.withConnection')
      expect(items(one).filter((x) => x.row === 'attribute').map((x) => [x.name, x.value])).toContainEqual(['pool.name', 'ledger-db'])
      expect(items(one).filter((x) => x.row === 'resource').map((x) => [x.name, x.value])).toContainEqual(['service.version', '1.43.0'])

      // Every span, and what was logged in the trace.
      const every = await call(name, { ...args, view: 'spans' })
      expect(items(every).map((x) => x.spanId).sort()).toEqual(sent.map((x) => x.spanId).sort())
      const logs = await call(name, { ...args, view: 'logs' })
      const logged = lines.filter((x) => x.traceId === args.trace_id).sort((a, b) => (a.ns > b.ns ? 1 : -1))
      expect(items(logs).map((x) => [x.service, x.level, x.line])).toEqual(logged.map((x) => [x.service, x.level, x.line]))
      expect(logged.length).toBe(3)
    })

    it('its logs: how often, since when, and the line that says what changed', async () => {
      const expr = '{service_name="payments"}'
      const own = lines.filter((x) => x.service === 'payments')
      const r = await ask('logql', expr)
      expect([r.structured.matched, r.structured.read, r.structured.complete]).toEqual([own.length, own.length, true])
      const counts = Object.fromEntries(Object.entries(r.structured.counts.levels as Record<string, number[]>).map(([k, v]) => [k, v.reduce((a, b) => a + b, 0)]))
      expect(counts).toEqual(tally(own, (x) => x.level))
      const patterns = items(r)
      expect(patterns.reduce((a, x) => a + (x.lines as number), 0)).toBe(own.length)
      // Errors first, and in them only what fails: the message without the order's number and the others.
      expect(patterns[0].pattern).toMatch(/^charge for order <_> failed: PoolTimeoutError: timed out after <_> ms waiting for a connection to ledger-db/)
      expect(patterns[0].lines).toBe(own.filter((x) => x.level === 'error').length)
      // What changed is one line of six hundred: a pattern of its own, with the line itself under it.
      expect(patterns.map((x) => x.example.line)).toContain(clean(inc.facts.config))
      expect(r.text).toContain(clean(inc.facts.config))
      // A pattern is a filter: added to the query it finds the lines that it stands for, no more and no less.
      for (const p of patterns) {
        const only = await ask('logql', `${expr} ${p.filter}`)
        expect(only.structured.matched, p.filter).toBe(p.lines)
      }
      // The newest failed line names its trace.
      const last = own.filter((x) => x.level === 'error').sort((a, b) => (b.ns > a.ns ? 1 : -1))[0]!
      expect(next(r)).toEqual(['get_trace', { trace_id: last.traceId, at: isoNs(last.ns) }])
    })

    it('and back to the metrics: the pool has 4 connections where it had 40', async () => {
      const r = await ask('promql', 'db_pool_connections_max')
      expect(items(r).map((x) => [x.labels.service, x.max, x.last])).toEqual([['payments', 40, 4]])
    })

    it('every line, page by page, none twice', async () => {
      const args = { lang: 'logql', expr: '{service_name=~"payments|checkout"}', format: 'lines', max_tokens: 6000, ...range }
      const got: string[] = []
      let pages = 0
      for (let cursor: string | null | undefined; ; ) {
        const r = await call('query', { ...args, ...(cursor ? { cursor } : {}) })
        for (const x of items(r)) got.push(`${x.timeUnixNano} ${x.line}`)
        cursor = r.structured.cursor
        if (!cursor) break
        expect(++pages).toBeLessThan(100)
      }
      const sent = lines.filter((x) => x.service === 'payments' || x.service === 'checkout').map((x) => `${x.ns} ${clean(x.line)}`)
      expect(pages).toBeGreaterThan(3)
      expect(got.length).toBe(sent.length)
      expect([...got].sort()).toEqual([...sent].sort())
      expect(got.map((x) => x.split(' ')[0])).toEqual([...got.map((x) => x.split(' ')[0])].sort().reverse())
    })

    it('lines pushed with labels of their own: a parsed field filters them, and the trace is found in the text', async () => {
      const access = accessLinesOf(inc)
      const bad = access.filter((x) => / status=5/.test(x.line))
      const r = await ask('logql', '{app="web-access"} | logfmt | status >= 500')
      expect(r.structured.matched).toBe(bad.length)
      const [name, args] = next(r)
      expect(bad.some((x) => x.line.includes(String(args.trace_id)))).toBe(true)
      expect((await call(name, args)).structured.failed).toBeGreaterThan(0)
      // More lines than are read for the patterns: the counts are of all of them.
      const all = await ask('logql', '{app="web-access"}')
      expect([all.structured.matched, all.structured.read, all.structured.complete]).toEqual([access.length, 1000, false])
      expect(Object.values(all.structured.counts.levels as Record<string, number[]>).flat().reduce((a, b) => a + b, 0)).toBe(access.length)
    })

    it('what there is: operations with their failed spans, and log sources with their levels', async () => {
      const traces = await call('search_telemetry', { q: 'payments errors', signal: 'traces', limit: 50, ...range })
      expect([traces.structured.shortened, traces.structured.data.services.map((x: any) => [x.service, x.spans, x.errors]).sort()]).toEqual([
        false,
        Object.entries(tally(spans, (x) => x.service)).map(([s, n]) => [s, n, spans.filter((x) => x.service === s && x.failed).length]).sort(),
      ])
      const charge = items(traces).find((x) => x.service === 'payments' && x.operation === 'POST /charge')
      const sent = spans.filter((x) => x.service === 'payments' && x.name === 'POST /charge')
      expect([charge.spans, charge.errors]).toEqual([sent.length, sent.filter((x) => x.failed).length])
      expect(charge.longestMs).toBeCloseTo(Math.max(...sent.map((x) => x.ms)), 3)
      expect(charge.meanMs).toBeCloseTo(sent.reduce((a, x) => a + x.ms, 0) / sent.length, 3)
      const example = await ask('traceql', traces.structured.data.example)
      expect(items(example).length).toBeGreaterThan(0)

      const attributes = await call('search_telemetry', { q: 'status_code', signal: 'traces', ...range })
      expect(attributes.structured.data.attributes).toEqual(['span.http.response.status_code'])

      const logs = await call('search_telemetry', { q: 'payments', signal: 'logs', ...range })
      const source = items(logs).find((x) => x.label === 'service_name' && x.value === 'payments')
      const own = lines.filter((x) => x.service === 'payments')
      expect([source.lines, source.levels]).toEqual([own.length, tally(own, (x) => x.level)])
      const failed = await ask('logql', logs.structured.data.example)
      expect(failed.structured.matched).toBe(own.filter((x) => x.level === 'error').length)
      const pushed = await call('search_telemetry', { q: 'access', signal: 'logs', ...range })
      expect(items(pushed).map((x) => [x.label, x.value, x.lines])).toEqual([['app', 'web-access', inc.facts.accessLines]])
    })

    it('numbers of traces and logs, over the range and at once', async () => {
      const failed = spans.filter((x) => x.failed)
      const byService = tally(failed, (x) => x.service)
      const now = await ask('traceql', '{ status = error } | count_over_time() by (resource.service.name)', { instant: true })
      expect(Object.fromEntries(items(now).map((x) => [x.labels['resource.service.name'], x.last]))).toEqual(byService)
      const over = await ask('traceql', '{ status = error } | count_over_time() by (resource.service.name)', { format: 'series', step: '1m', max_tokens: 32_000 })
      const sums: Record<string, number> = {}
      for (const x of items(over)) sums[x.labels['resource.service.name']] = (sums[x.labels['resource.service.name']] ?? 0) + x.points.reduce((a: number, [, v]: [number, number]) => a + v, 0)
      expect(sums).toEqual(byService)
      const p = await ask('traceql', '{ resource.service.name = "payments" && kind = server } | quantile_over_time(duration, 0.5, 0.99) by (name)', { instant: true })
      expect(items(p).length).toBe(2)
      const l = await ask('logql', 'sum by (severity_text) (count_over_time({service_name="payments"}[60m]))', { instant: true })
      expect(Object.fromEntries(items(l).map((x) => [String(x.labels.severity_text).toLowerCase(), x.last]))).toEqual(tally(lines.filter((x) => x.service === 'payments'), (x) => x.level))
    })

    it('the plan: what each query returns, checked and not run', async () => {
      const traces = await call('validate_query', { lang: 'traceql', expr: '{ resource.service.name = "payments" && status = error }', ...range })
      const logs = await call('validate_query', { lang: 'logql', expr: '{service_name="payments"} |= "failed"', ...range })
      const numbers = await call('validate_query', { lang: 'logql', expr: 'sum(count_over_time({service_name="payments"}[5m]))', ...range })
      expect([traces, logs, numbers].map((r) => [r.structured.valid, r.structured.resultType])).toEqual([[true, 'traces'], [true, 'logs'], [true, 'numbers']])
      for (const r of [traces, logs]) {
        expect(r.structured.data.names.findings).toEqual([])
        expect(r.structured.data.names.services).toContain('payments')
        expect(r.structured.estimate.plan.refused).toBeNull()
        if (where === 'in files') expect(r.structured.estimate.plan.filesToRead).toBeGreaterThan(0)
        expect(trusted(r)).toContain(where !== 'in files' ? 'Nothing of this range is in files yet' : r === logs ? 'As far as it is in files, it is within the limits on files, bytes and lines.' : 'One query may hold 18,000 spans; whether it holds more is known when the traces are read.')
      }
    })

    it('nothing found: what is wrong with the names, from the names there are', async () => {
      const near = (r: CallResult) => r.structured.data.names.findings.map((x: any) => [x.code, x.name, x.value ?? null, x.near])
      const a = await ask('traceql', '{ resource.service.name = "paymnets" && status = error }')
      expect(near(a)).toEqual([['unknown-value', 'resource.service.name', 'paymnets', ['payments']]])
      expect(a.structured.data.names.services).toEqual(['checkout', 'inventory', 'payments', 'web'])
      const b = await ask('traceql', '{ .http.response.status = 502 }')
      expect(near(b)).toEqual([['unknown-attribute', '.http.response.status', null, expect.arrayContaining(['.http.response.status_code'])]])
      const c = await ask('logql', '{service="payments"} |= "x"')
      expect(near(c)).toEqual([['unknown-label', 'service', null, expect.arrayContaining(['service_name'])]])
      const d = await ask('logql', '{service_name="payment"}')
      expect(near(d)).toEqual([['unknown-value', 'service_name', 'payment', ['payments']]])
      const e = await ask('logql', '{service_name="payments"} |= "no such text"')
      expect(near(e)).toEqual([])
      expect(e.text).toMatch(/The labels in the braces match \d+ streams?: what follows them leaves nothing over\./)
      const f = await ask('traceql', '{ resource.service.name = "inventory" && status = error }')
      expect(near(f)).toEqual([])
      expect(f.text).toContain('nothing meets all its conditions together')
      const g = await call('query', { lang: 'traceql', expr: '{ }', from: '2020-01-01T00:00:00Z', to: '2020-01-01T01:00:00Z' })
      expect(g.text).toContain('There are no traces at all in this range')
    })
  })
}

describe('who may see it', () => {
  it('another tenant finds none of it, also with the ids in hand', async () => {
    const o = await newTenant('other')
    const key = (await makeKey(o.admin, ['read'], { kind: 'agent' })).key
    const bad = failedCheckouts()[0]!
    const got = await rest(w.h, key, 'get_trace', { trace_id: bad.traceId, at: isoNs(bad.startNs) })
    expect([got.status, got.structured.error.code]).toEqual([404, 'not-found'])
    for (const q of [{ lang: 'traceql', expr: `{ trace:id = "${bad.traceId}" }` }, { lang: 'logql', expr: `{service_name=~".+"} | trace_id="${bad.traceId}"` }]) {
      const r = await rest(w.h, key, 'query', { ...q, ...range })
      expect([r.status, r.structured.found ?? r.structured.matched], r.text).toEqual([200, 0])
      expect(r.text).not.toContain('payments')
    }
  })
})
