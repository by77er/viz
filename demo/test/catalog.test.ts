import { describe, expect, it } from 'vitest'
import { findVariables, lint, validate } from '../../dashboard/src/index.ts'
import { planMonitor } from '../../ruler/src/monitors'
import { DASHBOARDS, DEMO_ORIGIN, MONITORS, notifier } from '../src/catalog.ts'
import { EXAMPLES } from '../src/examples.ts'
import { seriesLabels } from '../src/metrics.ts'
import { receive } from '../src/receiver.ts'
import { DEFAULT_SEED } from '../src/shop.ts'

const specs = DASHBOARDS.map((d) => d.spec)
const LABELS = seriesLabels(DEFAULT_SEED)
/** Lint warnings that are meant: how many customers there are is neither good nor bad. */
const MEANT = [
  'shop_overview stat-without-thresholds /panels/requests',
  'shop_overview stat-without-thresholds /panels/orders',
  'service_drilldown stat-without-thresholds /panels/requests',
  'orders_and_stock stat-without-thresholds /panels/last_hour',
]

describe('what the seed creates', () => {
  it('five dashboards: valid viz.dashboard/v1, no lint warning but those that are meant, each with an owner', () => {
    expect(specs.map((d) => d.metadata.id)).toEqual(['shop_overview', 'service_drilldown', 'shop_infrastructure', 'orders_and_stock', 'runbook_checkouts'])
    for (const { owner, spec } of DASHBOARDS) {
      const v = validate(spec)
      expect(v.errors, spec.metadata.id).toEqual([])
      expect(v.ok).toBe(true)
      expect(owner).not.toBe('')
    }
    // The windows are written out on purpose (the next test).
    expect(specs.flatMap((d) => lint(d).filter((w) => w.code !== 'hardcoded-rate-window').map((w) => `${d.metadata.id} ${w.code} ${w.path}`))).toEqual(MEANT)
  })

  it('every rate, share and percentile is over 5 minutes at any range, or its title says over what', () => {
    for (const d of specs) {
      for (const p of Object.values(d.panels)) {
        for (const id of 'queries' in p ? (p.queries ?? []) : []) {
          const { expr } = d.queries![id]!
          const windows = [...new Set([...expr.matchAll(/\[([^\]]*)\]/g)].map((m) => m[1]))]
          expect(windows, `${d.metadata.id}: ${p.title}`).toEqual(/last hour/.test(p.title!) ? ['1h'] : /\b(rate|increase)\(/.test(expr) ? ['5m'] : [])
        }
      }
    }
  })

  it('"Orders a minute" is one query on every page that has it, in whole orders: a page that ends a minute earlier reads the same', () => {
    const asked = specs.flatMap((d) => Object.values(d.panels).flatMap((p) => (p.title === 'Orders a minute' && 'queries' in p ? p.queries!.map((id) => d.queries![id]!.expr) : [])))
    expect(asked).toHaveLength(3)
    expect(new Set(asked).size).toBe(1)
    expect(asked[0]).toMatch(/^round\(/)
  })

  it('every panel says what it shows, is placed once, and every row fills the width', () => {
    for (const d of specs) {
      const placed = d.layout.kind === 'rows' ? d.layout.rows.flatMap((r) => r.items.map((i) => (typeof i === 'string' ? i : 'panel' in i ? i.panel : JSON.stringify(i)))) : []
      expect([...placed].sort(), d.metadata.id).toEqual(Object.keys(d.panels).sort())
      for (const [id, p] of Object.entries(d.panels)) {
        expect(p.title, `${d.metadata.id}.${id}`).toBeTruthy()
        if (p.kind !== 'text') expect(p.description, `${d.metadata.id}.${id}`).toMatch(/\.$/)
      }
      // The app draws widths of 3, 4, 6 and 12 twelfths; another one is rounded, and a row that does not add up leaves a hole.
      for (const r of d.layout.kind === 'rows' ? d.layout.rows : []) {
        const widths = r.items.map((i) => (typeof i === 'object' && 'panel' in i && i.span) || 12 / r.items.length)
        for (const w of widths) expect([3, 4, 6, 12], `${d.metadata.id}, ${r.title}`).toContain(w)
        expect(widths.reduce((x, y) => x + y, 0) % 12, `${d.metadata.id}, ${r.title}`).toBe(0)
      }
    }
  })

  it('five monitors the ruler accepts as they are', () => {
    expect(MONITORS).toHaveLength(5)
    expect(new Set(MONITORS.map((m) => m.name)).size).toBe(5)
    const by = { subject: 'key:demo', kind: 'key', name: 'demo' }
    for (const m of MONITORS) {
      const planned = planMonitor(m, { id: 'mon_0000000000000000', owner: '', startInvestigation: false, condition: null, createdAt: 0, createdBy: by, updatedAt: 0, updatedBy: by } as never, notifier('https://chat.invalid').receivers.map((r) => r.name))
      expect(planned.ok ? [] : planned.errors, String(m.name)).toEqual([])
    }
  })

  it('every metric and label they ask for is one the shop sends', () => {
    const names = new Set(LABELS.map((l) => l.__name__!))
    const labels = new Set(LABELS.flatMap((l) => Object.keys(l)))
    const exprs = [...specs.flatMap((d) => [...Object.values(d.queries ?? {}).map((x) => x.expr), ...Object.values(d.variables ?? {}).flatMap((v) => (v.kind === 'query' ? [v.query.expr] : []))]), ...MONITORS.map((m) => String(m.query)), ...EXAMPLES.map((x) => x.query)]
    expect(exprs.length).toBeGreaterThan(40)
    for (const e of exprs) {
      const metrics = [...e.matchAll(/\b[a-z_]+_(?:total|bucket|count|sum|depth|active|max|waiting|cores|bytes|units)\b/g)].map(([n]) => n)
      expect(metrics.length + (/\bup\b/.test(e) ? 1 : 0), e).toBeGreaterThan(0)
      for (const n of metrics) expect(names.has(n), `${n} in ${e}`).toBe(true)
      for (const [, l] of e.matchAll(/[{,]\s*([a-z_]+)\s*(?:=~|!~|!=|=)"/g)) expect(labels.has(l!), `label ${l} in ${e}`).toBe(true)
      for (const [, l, v] of e.matchAll(/([a-z_]+)="([^"$]*)"/g)) expect(LABELS.some((s) => s[l!] === v), `${l}="${v}" in ${e}`).toBe(true)
    }
    // Every variable a query uses is one its dashboard declares, or one of the model's own ($__rate).
    for (const d of specs) for (const [id, x] of Object.entries(d.queries ?? {})) for (const { name: v } of findVariables(x.expr)) expect(v.startsWith('__') || v in (d.variables ?? {}), `$${v} in ${d.metadata.id}.${id}`).toBe(true)
  })

  /** Every page of the demo that something may link to. */
  const paths = new Set([...specs.map((d) => `/dashboards?id=${d.metadata.id}`), '/monitors', '/explore'])
  const addresses = new Set([...paths].map((p) => DEMO_ORIGIN + p))

  it('the notes link to pages that exist, by their paths, so in whatever copy they are read, and name no page without a link', () => {
    const notes = specs.flatMap((d) => Object.entries(d.panels).flatMap(([id, p]) => (p.kind === 'text' ? [{ at: `${d.metadata.id}.${id}`, text: p.content }] : [])))
    expect(notes.map((n) => n.at)).toEqual(['shop_overview.about', 'runbook_checkouts.step1', 'runbook_checkouts.step2', 'runbook_checkouts.step3', 'runbook_checkouts.step4'])
    const links = notes.flatMap((n) => [...n.text.matchAll(/\[[^\]]+\]\(([^)]+)\)/g)].map(([, to]) => to!))
    expect(links.length).toBeGreaterThanOrEqual(8)
    for (const to of links) expect(paths.has(to), to).toBe(true)
    for (const n of notes) for (const d of specs) expect(n.text.replace(/\[[^\]]+\]\([^)]+\)/g, ''), n.at).not.toContain(d.metadata.title)
  })

  it('the monitors lead to the runbook, and tell channels that exist', () => {
    const channels = new Set(notifier('https://chat.invalid').receivers.map((r) => r.name))
    for (const m of MONITORS) {
      expect(channels.has(String(m.notify)), String(m.name)).toBe(true)
      if (m.runbookUrl) expect(addresses.has(String(m.runbookUrl)), String(m.runbookUrl)).toBe(true)
    }
    expect(MONITORS.filter((m) => m.runbookUrl)).toHaveLength(4)
  })
})

describe('the stand-in for the shop\'s chat service', () => {
  const EXPIRES_AT = '2026-12-24T23:30:00Z'
  const before = Date.parse(EXPIRES_AT) - 1
  const ask = (path: string, init: RequestInit = { method: 'POST', body: '{}' }, now = before, env = { EXPIRES_AT }) => receive(new Request(`https://receiver.invalid${path}`, init), env, now).then((r) => r.status)

  it('takes what the monitors send to their channels, and nothing else', async () => {
    for (const r of notifier('https://receiver.invalid').receivers) expect(await ask(new URL(r.slack_configs[0]!.api_url).pathname), r.name).toBe(200)
    expect(await ask('/')).toBe(404)
    expect(await ask('/shop-oncall/more')).toBe(404)
    expect(await ask('/shop-oncall', { method: 'GET' })).toBe(404)
  })

  it('stops at its deadline, and is closed when the deadline is missing or unreadable', async () => {
    expect(await ask('/shop-oncall', undefined, before + 1)).toBe(404)
    expect(await ask('/shop-oncall', undefined, before, { EXPIRES_AT: '' })).toBe(404)
    expect(await ask('/shop-oncall', undefined, before, { EXPIRES_AT: 'later' })).toBe(404)
  })
})
