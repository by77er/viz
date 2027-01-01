import { env } from 'cloudflare:test'
import { beforeAll, describe, expect, it } from 'vitest'
import { isoNs } from '../../src/signals'
import { type CallResult, rest } from '../helpers'
import { type Incident, incident } from '../incident'
import { type SentLine, type SentSpan, linesOf, spansOf, tally } from './sent'
import { type RealWorld, realWorld } from './world'

/**
 * A tenant that may hold fewer spans and rows than its hour has: the query service refuses, and an
 * agent has to get to an answer from what the refusal says.
 */

const MAX_SPANS = 2500
const MAX_ROWS = 700

let w: RealWorld
let inc: Incident
let spans: SentSpan[]
let lines: SentLine[]
let range: { from: string; to: string }

beforeAll(async () => {
  w = await realWorld('limited')
  await env.CONFIG.put(`limits:${w.tenant}`, JSON.stringify({ trace_query_max_spans: MAX_SPANS, log_query_max_rows: MAX_ROWS }))
  inc = incident({ end: Math.floor(Date.now() / 60_000) * 60_000 })
  spans = spansOf(inc.traces)
  lines = linesOf(inc.logs)
  await w.send(inc)
  await w.flush()
  range = { from: new Date(inc.start).toISOString(), to: new Date(inc.end).toISOString() }
})

const ask = (tool: string, args: Record<string, unknown>) => rest(w.h, w.agent, tool, args)
const proposed = (text: string): { from: string; to: string } => {
  const m = /"from": "([^"]+)", "to": "([^"]+)"/.exec(text)
  expect(m, text).not.toBeNull()
  return { from: m![1]!, to: m![2]! }
}

/** Ask, and ask again for the range each refusal proposes, as an agent would. */
async function until(args: Record<string, unknown>): Promise<{ r: CallResult; refusals: number; at: { from: string; to: string } }> {
  let at = range
  for (let refusals = 0; refusals < 4; refusals++) {
    const r = await ask('query', { ...args, ...at })
    if (r.status === 200) return { r, refusals, at }
    expect([r.status, r.structured.error.code], r.text).toEqual([422, 'query-failed'])
    expect(r.text).toContain('nothing was read in part')
    at = proposed(r.text)
    expect(Date.parse(at.to)).toBe(Date.parse(range.to))
  }
  throw new Error('no range that was proposed fits')
}
const within = (ns: bigint, at: { from: string; to: string }) => ns >= BigInt(Date.parse(at.from)) * 1_000_000n && ns < BigInt(Date.parse(at.to)) * 1_000_000n

describe('more than one query may read', () => {
  it('the hour is indeed more than the limits', () => {
    expect(spans.length).toBeGreaterThan(MAX_SPANS)
    expect(lines.length).toBeGreaterThan(MAX_ROWS)
  })

  it('a trace query is refused whole, and a range it proposes answers exactly', async () => {
    const { r, refusals, at } = await until({ lang: 'traceql', expr: '{ resource.service.name = "payments" && status = error } | count_over_time()', instant: true })
    expect(refusals).toBeGreaterThan(0)
    expect(refusals).toBeLessThan(3)
    expect(r.structured.data.items[0].last).toBe(spans.filter((x) => x.service === 'payments' && x.failed && within(x.startNs, at)).length)
  })

  it('a log query too', async () => {
    const { r, refusals, at } = await until({ lang: 'logql', expr: '{service_name=~".+"}' })
    expect(refusals).toBeGreaterThan(0)
    expect(refusals).toBeLessThan(3)
    const sent = lines.filter((x) => within(x.ns, at))
    expect(r.structured.matched).toBe(sent.length)
    expect(sent.length).toBeGreaterThan(20)
  })

  it('validate_query says so before anything is read', async () => {
    const r = await ask('validate_query', { lang: 'logql', expr: '{service_name=~".+"}', ...range })
    expect([r.status, r.structured.valid]).toEqual([200, true])
    const refused = r.structured.estimate.plan.refused
    // The plan is a lower bound: it refuses only what the file list alone shows to be too much.
    if (refused !== null) {
      expect(r.text).toContain('It would be refused, before anything is read.')
      expect((await ask('validate_query', { lang: 'logql', expr: '{service_name=~".+"}', ...proposed(r.text) })).structured.estimate.plan.refused).toBeNull()
    }
  })

  it('names are listed for the most recent part, and the answer says which', async () => {
    const traces = await ask('search_telemetry', { q: 'payments', signal: 'traces', ...range })
    expect([traces.status, traces.structured.shortened], traces.text).toEqual([200, true])
    expect(traces.text).toContain('(the most recent part of')
    const at = { from: new Date(traces.structured.range.start * 1000).toISOString(), to: new Date(traces.structured.range.end * 1000).toISOString() }
    const sent = spans.filter((x) => within(x.startNs, at))
    expect(sent.length).toBeGreaterThan(0)
    expect(Object.fromEntries(traces.structured.data.services.map((x: any) => [x.service, x.spans]))).toEqual(tally(sent, (x) => x.service))

    const logs = await ask('search_telemetry', { q: 'payments', signal: 'logs', ...range })
    expect([logs.status, logs.structured.shortened], logs.text).toEqual([200, true])
    const on = { from: new Date(logs.structured.range.start * 1000).toISOString(), to: new Date(logs.structured.range.end * 1000).toISOString() }
    const source = logs.structured.data.items.find((x: any) => x.value === 'payments')
    expect(source.lines).toBe(lines.filter((x) => x.service === 'payments' && within(x.ns, on)).length)
  })

  it('a trace is read with its time, and its log lines are found in a window that fits', async () => {
    const bad = spans.filter((x) => x.name === 'pool.acquire' && x.failed).pop()!
    const args = { trace_id: bad.traceId, at: isoNs(bad.startNs) }
    const r = await ask('get_trace', args)
    expect([r.status, r.structured.spans], r.text).toEqual([200, spans.filter((x) => x.traceId === bad.traceId).length])
    const logs = await ask('get_trace', { ...args, view: 'logs' })
    expect([logs.status, logs.structured.data.items?.length], logs.text).toEqual([200, 3])
  })
})
