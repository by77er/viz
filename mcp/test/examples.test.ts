import { beforeAll, describe, expect, it } from 'vitest'
import { type Harness, type Key, NOW_MS, createDashboard, example, harness, makeKey, newTenant, reset, rest, telemetry, type TestTenant } from './helpers'
import { dataRegions } from '../src/untrusted'

/**
 * The three dashboards in dashboard/examples, read through read_dashboard with the fake
 * query service: each fits 2,000 tokens, and the panels that breach their thresholds come
 * first. Also the measurements quoted in the README (tokens per budget, wall time).
 */

let h: Harness
let t: TestTenant
let agent: Key
const NAMES = ['service_red', 'k8s_node_overview', 'viz_ingest_pipeline'] as const

beforeAll(async () => {
  reset()
  h = harness()
  t = await newTenant('examples')
  telemetry(h, t.tenant)
  agent = await makeKey(t.admin, ['read', 'dashboards:read'], { kind: 'agent' })
  for (const n of NAMES) await createDashboard(t.admin, example(n))
})

/** The rank of a panel's badge: breaching first, then anomalous, then the rest. */
const rank = (badge: string): number => ({ CRIT: 0, WARN: 1, INFO: 2, 'FAR FROM THE OTHERS': 3 } as Record<string, number>)[badge] ?? 4

describe('read_dashboard on the examples', () => {
  for (const name of NAMES) {
    it(`${name}: fits 2,000 tokens, breaching panels first`, async () => {
      const r = await rest(h, agent.key, 'read_dashboard', { id: name })
      expect(r.status).toBe(200)
      expect(r.text.length).toBeLessThanOrEqual(8000)
      expect(r.structured.tokens).toBeLessThanOrEqual(2000)
      const panels = r.structured.data.panels as { id: string; badge: string; state: string | null }[]
      expect(panels.length).toBeGreaterThan(0)
      // At least one panel breaches in each example (the fake has an incident in each).
      expect(panels[0]!.badge === 'CRIT' || panels[0]!.badge === 'WARN').toBe(true)
      const ranks = panels.map((p) => rank(p.badge))
      expect([...ranks].sort((a, b) => a - b)).toEqual(ranks)
      // The text lists them in the same order, inside the data block.
      const [region] = dataRegions(r.text)
      const body = r.text.slice(region![0], region![1])
      let at = -1
      for (const p of panels) {
        const i = body.indexOf(` — ${p.id} (`)
        expect(i).toBeGreaterThan(at)
        at = i
      }
      expect(r.structured.counts.crit + r.structured.counts.warn).toBeGreaterThan(0)
    })
  }

  it('a panel that breaches is marked so, whatever else of it gave no numbers', async () => {
    const x = harness({ prom: { signalErrors: { boom: [422, 'query exceeded limit max_spans: at least 90000 spans in range, the limit is 30000'] } } })
    telemetry(x, t.tenant)
    for (const [id, more, badge] of [['half_lines', { lang: 'logql', expr: '{service_name="checkout"}' }, 'CRIT, NOT NUMBERS'], ['half_failed', { lang: 'traceql', expr: '{ name = "boom" } | rate()' }, 'CRIT, QUERY FAILED']] as const) {
      const spec = example('service_red', id)
      spec.queries.more = more
      spec.panels.error_ratio.queries.push('more')
      await createDashboard(t.admin, spec)
      const r = await rest(x, agent.key, 'read_dashboard', { id, panels: ['error_ratio'] })
      expect(r.status, r.text).toBe(200)
      expect(r.structured.data.panels[0]).toMatchObject({ id: 'error_ratio', badge })
      expect(r.text).toContain(`## [${badge}] Error ratio`)
      expect(r.structured.counts.crit).toBe(1)
    }
  })

  it('service_red: the error ratio is CRIT, and the TraceQL panel is evaluated beside the PromQL ones', async () => {
    const at = NOW_MS - 10 * 60_000
    h.prom.signals.set(t.tenant, { lines: [], spans: [2500, 3000].map((ms, i) => ({ traceId: String(i + 1).padStart(32, 'a'), spanId: String(i + 1).padStart(16, 'b'), service: 'checkout', name: 'POST /checkout', start: at + i, ms })) })
    const r = await rest(h, agent.key, 'read_dashboard', { id: 'service_red', max_tokens: 8000 })
    h.prom.signals.delete(t.tenant)
    const byId = Object.fromEntries((r.structured.data.panels as any[]).map((p) => [p.id, p]))
    expect(byId.error_ratio.badge).toBe('CRIT')
    expect(byId.slow_spans.badge).toBe('') // evaluated; it has no threshold to be in a state of
    expect(byId.slow_spans.series.map((x: any) => [x.labels, x.last])).toEqual([[{ name: 'POST /checkout' }, 2]])
    expect(byId.error_ratio.link).toMatch(/^https:\/\/viz\.bitcru\.sh\/explore\?q=/)
    expect(r.structured.complete).toBe(true)
  })

  it('k8s: a query the fake cannot run is reported as failed, and the read is marked partial', async () => {
    const r = await rest(h, agent.key, 'read_dashboard', { id: 'k8s_node_overview', max_tokens: 8000 })
    const byId = Object.fromEntries((r.structured.data.panels as any[]).map((p) => [p.id, p]))
    expect(byId.memory.badge).toBe('CRIT')
    expect(byId.not_ready_nodes.badge).toBe('QUERY FAILED') // `or` is outside the fake's PromQL subset
    expect(r.structured.complete).toBe(false)
    expect(r.text).toMatch(/; partial;/)
  })

  it('panels and variables narrow the read', async () => {
    const r = await rest(h, agent.key, 'read_dashboard', { id: 'viz_ingest_pipeline', panels: ['durability_window', 'unflushed_by_cell'], variables: { cell: 'c2' } })
    expect(r.structured.panelsTotal).toBe(2)
    expect(r.structured.data.panels.map((p: any) => p.badge)).toEqual(['CRIT', 'CRIT'])
    const bad = await rest(h, agent.key, 'read_dashboard', { id: 'viz_ingest_pipeline', panels: ['nope'] })
    expect(bad.status).toBe(404)
  })

  it('the deadline marks what was not evaluated and the result as partial', async () => {
    // The dashboard has a panel of log lines, so it has the time a call may take that reads them.
    const slow = harness({ prom: { delayMs: { viz_shard_flush: 3000 } }, deps: { limits: { deadlineMs: 10, signalDeadlineMs: 300 } } })
    telemetry(slow, t.tenant)
    const t0 = Date.now()
    const r = await rest(slow, agent.key, 'read_dashboard', { id: 'viz_ingest_pipeline', max_tokens: 8000 })
    // The call returns near its 300 ms deadline, not after the 3 s the slow queries would take.
    expect(Date.now() - t0).toBeLessThan(2000)
    expect(r.status).toBe(200)
    expect(r.structured.complete).toBe(false)
    expect(r.structured.counts.notEvaluated).toBeGreaterThan(0)
    const flush = (r.structured.data.panels as any[]).find((p) => p.id === 'flush_time')
    expect(flush.badge).toBe('NOT EVALUATED')
    // In the text too, which is all that a model reads: not read is not the same as no data.
    expect(r.text).toMatch(/^## \[NOT EVALUATED\] Flush duration — flush_time [^\n]*\n(?:[^\n#]+\n)*?not evaluated: /m)
    expect(r.text).not.toMatch(/\[NO DATA\] Flush duration/)
  })

  it('a dashboard of metrics alone does not get the longer time of traces and logs', async () => {
    const slow = harness({ prom: { delayMs: 3000 }, deps: { limits: { deadlineMs: 300 } } })
    telemetry(slow, t.tenant)
    const t0 = Date.now()
    const r = await rest(slow, agent.key, 'read_dashboard', { id: 'k8s_node_overview', max_tokens: 8000 })
    expect(Date.now() - t0).toBeLessThan(2000)
    expect(r.structured.counts.notEvaluated).toBe(r.structured.panelsTotal)
  })

  it('never more than the parallel limit in flight, and identical queries run once', async () => {
    const limited = harness({ prom: { delayMs: 5 }, deps: { limits: { maxParallel: 3 } } })
    telemetry(limited, t.tenant)
    await rest(limited, agent.key, 'read_dashboard', { id: 'k8s_node_overview' })
    expect(limited.prom.maxInFlight).toBeLessThanOrEqual(3)
    expect(limited.prom.maxInFlight).toBeGreaterThan(1)
    const jobs = limited.prom.calls.filter((c) => c.expr).map((c) => `${c.path} ${c.expr}`)
    expect(new Set(jobs).size).toBe(jobs.length)
  })

  it('more panels than the limit: the rest are listed as not evaluated', async () => {
    const few = harness({ deps: { limits: { maxPanels: 4 } } })
    telemetry(few, t.tenant)
    const r = await rest(few, agent.key, 'read_dashboard', { id: 'service_red', max_tokens: 8000 })
    expect(r.structured.counts.notEvaluated).toBe(r.structured.panelsTotal - 4)
    expect(r.structured.complete).toBe(false)
  })
})

describe('measurements (printed for the README)', () => {
  it('tokens at budgets 500, 2,000, 8,000 and wall time with the fake', async () => {
    const rows: string[] = []
    for (const name of NAMES) {
      for (const budget of [500, 2000, 8000]) {
        const times: number[] = []
        let last: Awaited<ReturnType<typeof rest>> | null = null
        for (let i = 0; i < 3; i++) {
          const t0 = Date.now()
          last = await rest(h, agent.key, 'read_dashboard', { id: name, max_tokens: budget })
          times.push(Date.now() - t0)
        }
        const s = last!.structured
        expect(s.tokens).toBeLessThanOrEqual(budget)
        rows.push(`${name}\t${budget}\t${s.tokens}\t${s.panelsShown}/${s.panelsTotal}\t${s.truncated}\t${s.usage.queries}\t${Math.min(...times)}-${Math.max(...times)} ms`)
      }
    }
    console.log('dashboard\tbudget\ttokens\tpanels in full\ttruncated\tqueries\twall (3 runs)\n' + rows.join('\n'))
  })
})
