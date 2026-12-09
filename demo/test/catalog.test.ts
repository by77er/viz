import { describe, expect, it } from 'vitest'
import { validate } from '../../dashboard/src/index.ts'
import { planMonitor } from '../../ruler/src/monitors'
import { DASHBOARDS, MONITORS } from '../src/catalog.ts'
import { seriesLabels } from '../src/metrics.ts'
import { DEFAULT_SEED } from '../src/shop.ts'

describe('what the seed creates', () => {
  it('three dashboards, each valid viz.dashboard/v1 with unique ids', () => {
    expect(DASHBOARDS.map((d) => d.metadata.id)).toEqual(['shop_overview', 'service_drilldown', 'shop_infrastructure'])
    for (const d of DASHBOARDS) {
      const v = validate(d)
      expect(v.errors, d.metadata.id).toEqual([])
      expect(v.ok).toBe(true)
    }
  })

  it('five monitors the ruler accepts as they are', () => {
    expect(MONITORS).toHaveLength(5)
    expect(new Set(MONITORS.map((m) => m.name)).size).toBe(5)
    const by = { subject: 'key:demo', kind: 'key', name: 'demo' }
    for (const m of MONITORS) {
      const planned = planMonitor(m, { id: 'mon_0000000000000000', owner: '', startInvestigation: false, condition: null, createdAt: 0, createdBy: by, updatedAt: 0, updatedBy: by } as never, null)
      expect(planned.ok ? [] : planned.errors, String(m.name)).toEqual([])
    }
  })

  it('every metric name the dashboards and monitors ask for is one the shop sends', () => {
    const names = new Set(seriesLabels(DEFAULT_SEED).map((l) => l.__name__!))
    const exprs = [...DASHBOARDS.flatMap((d) => Object.values(d.queries ?? {}).map((x) => x.expr)), ...MONITORS.map((m) => String(m.query))]
    for (const e of exprs) {
      for (const [n] of e.matchAll(/\b[a-z_]+_(?:total|bucket|depth|active|max|waiting|cores|bytes|units)\b/g)) expect(names.has(n), `${n} in ${e}`).toBe(true)
    }
  })
})
