// The figures of a panel's tables and text form (textForm.ts): the chart's words, and columns that line up.
import { describe, expect, it } from 'vitest'
import { resolve } from '../../../dashboard/src/index.ts'
import { SEED_DASHBOARDS } from '../../mock/dashboards'
import { digestOf, type PanelDigest, type ResolvedPanel } from './model'
import { formatFor, seriesFormat, tableOf, thresholdWords } from './textForm'

const resolved = resolve(SEED_DASHBOARDS.find((d) => d.spec.metadata.id === 'services_overview')!.spec)
const table = resolved.panels.routes as ResolvedPanel & { kind: 'table' }
const at = [1000, 1030]
const digest = (values: Record<string, Record<string, number>>): PanelDigest =>
  digestOf(resolved, 'routes', Object.fromEntries(Object.entries(values).map(([q, by]) => [q, Object.entries(by).map(([route, v]) => ({ metric: { route }, times: at, values: [v, v] }))])), null)

describe('the figures of a panel', () => {
  it('one unit for all of them, from the typical one, three significant digits', () => {
    const f = formatFor('s', [0.0425, 0.0612, 30, null])
    expect([0.0425, 0.0612, 30, null].map(f.value)).toEqual(['42.5 ms', '61.2 ms', '30,000 ms', 'no value'])
    expect(f.figure(0.0425)).toBe('42.5')
  })
  it('a panel\'s series are written as their chart writes them: its unit is from the latest values, not from a spike', () => {
    const series = digest({ route_rate: { '/a': 0.0425, '/b': 0.0612, '/c': 0.05 } }).series.map((s) => ({ ...s, max: 30 }))
    const f = seriesFormat('s', series)
    expect([f.unit, f.value(0.0425), f.value(30)]).toEqual(['ms', '42.5 ms', '30,000 ms'])
  })
  it('a table\'s column holds free what a figure lacks after its point, so the points are in line', () => {
    const queries = table.queries
    const t = tableOf(digest({ [queries[0]!]: { '/a': 0.5, '/b': 12.25, '/c': 311 } }), table)!
    const h = t.heads.find((x) => x.query === queries[0])!
    const cells = t.rows.map((r) => h.value(r.values[h.query]!) + h.pad(r.values[h.query]!))
    expect(new Set(cells.map((c) => c.length - c.indexOf('.'))).size).toBe(1)
    expect(new Set(t.rows.map((r) => h.value(r.values[h.query]!))).size).toBe(3)
  })
  it('a threshold is written with the digits it was given', () => {
    const { stat } = Object.fromEntries(Object.values(resolved.panels).map((p) => [p.kind, p])) as { stat: ResolvedPanel & { kind: 'stat' } }
    expect(thresholdWords({ ...stat, unit: 'ratio', thresholds: [{ below: 0.9995, level: 'crit' }] })).toBe('below 99.95% (critical)')
    expect(thresholdWords({ ...stat, unit: 's', thresholds: [{ above: 1, level: 'warn' }, { above: 2.5, level: 'crit' }] })).toBe('above 1 s (warning) and above 2.5 s (critical)')
  })
})
