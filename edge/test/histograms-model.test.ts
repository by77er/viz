/**
 * OTLP histograms and summaries on random requests, against an independent model of the mapping
 * (`histogram-model.ts`): the rows and their order, how many points are refused, that a point's
 * rows are all in one batch, and what is left when series are refused at the active-series limit.
 * `histograms.test.ts` has the rules one by one.
 */
import { describe, expect, it } from 'vitest'
import { Collector, buildBatches } from '../src/batch'
import { NOTED, REFUSED } from '../src/distribution'
import { DEFAULT_LIMITS, type Limits } from '../src/limits'
import { decodeOtlpJson, decodeOtlpProto } from '../src/otlp'
import { checkCanonical, decodeVZB1, made, otlpProto, refSeriesId } from './helpers'
import { Rnd, type Row, model, randomRequest } from './histogram-model'

type J = Record<string, any>
const now = Date.now()

// ───────────────────────── the edge ─────────────────────────

/** From JSON and from unpacked protobuf every point is looked for among those before it, from packed none is: the model says the same of all. */
function decode(req: J, how: 'packed' | 'unpacked' | 'json', limits: Limits): Collector {
  const body = how === 'json' ? new TextEncoder().encode(JSON.stringify(req)) : otlpProto(req, { unpacked: how === 'unpacked' })
  const c = new Collector(limits, now, body.length)
  if (how !== 'packed') c.seenFrom = 0
  ;(how === 'json' ? decodeOtlpJson : decodeOtlpProto)(body, c)
  return c
}

function rowsIn(bytes: Uint8Array): Row[] {
  const d = decodeVZB1(bytes)
  d.series.forEach(checkCanonical)
  return d.rows.map((r) => ({ labels: Object.fromEntries(d.series[r.series]!.labels), ts: Number(r.ts), bits: r.bits }))
}

const oneSlot = (c: Collector, max: number) => made(buildBatches(c, new Int32Array(c.nSeries), max))
/** The points in the order `edge` writes them: those of one series (the last of a point's) together, where the first of them came. */
function together(points: Row[][]): Row[][] {
  const by = new Map<string, Row[][]>()
  for (const p of points) {
    const series = JSON.stringify(p.at(-1)!.labels)
    by.set(series, [...(by.get(series) ?? []), p])
  }
  return [...by.values()].flat()
}
const plain = (rows: Row[]) => rows.map((r) => `${JSON.stringify(r.labels)} ${r.ts} ${r.bits.toString(16)}`)

/** Batches hold whole points: the row counts at which they end are among those at which points end. */
function expectWholePoints(batches: Row[][], points: Row[][]): void {
  const ends = new Set<number>()
  let n = 0
  for (const p of points) ends.add((n += p.length))
  n = 0
  for (const b of batches) expect(ends).toContain((n += b.length))
}

// Many requests in each: seconds of work, and more on a busy machine.
describe('histograms and summaries of random requests', { timeout: 120_000 }, () => {
  it('are stored exactly as the model says, the same from protobuf and JSON, in batches of whole points', () => {
    const seen = { points: 0, refused: 0, twice: 0, noted: 0, rows: 0, cuts: 0, moved: 0, large: 0 }
    for (let seed = 1; seed <= 540; seed++) {
      const r = new Rnd(seed)
      // The last are larger than what the arrays for the rows and the series start with.
      const req = randomRequest(r, now, { large: seed > 500 })
      const want = model(req, DEFAULT_LIMITS, now)
      const points = together(want.points)
      const rows = plain(points.flat())
      for (const how of ['packed', 'unpacked', 'json'] as const) {
        const c = decode(req, how, DEFAULT_LIMITS)
        expect(plain(oneSlot(c, 1 << 20).flatMap((b) => rowsIn(b.bytes))), `seed ${seed}, ${how}`).toEqual(rows)
        expect([c.rejectedTotal, c.received, c.rejected.get(REFUSED.twice) ?? 0], `seed ${seed}, ${how}`).toEqual([want.refused, want.refused + want.points.length, want.twice])
        const noted = c.noteSummary(4096)
        expect(noted.slice(0, noted.indexOf(' ')) + noted.slice(noted.indexOf(' '), noted.lastIndexOf(', first in')), `seed ${seed}, ${how}`).toBe(want.noted === 0 ? '' : `${want.noted} ${NOTED}`)
      }
      const cap = 300 + r.int(3000)
      const batches = oneSlot(decode(req, 'packed', DEFAULT_LIMITS), cap)
      expect(plain(batches.flatMap((b) => rowsIn(b.bytes)))).toEqual(rows)
      expectWholePoints(batches.map((b) => rowsIn(b.bytes)), points)
      // Over the cap only because one point is.
      for (const b of batches) if (b.bytes.length > cap) expect(want.points.map((p) => plain(p))).toContainEqual(plain(rowsIn(b.bytes)))
      seen.points += want.points.length
      seen.refused += want.refused
      seen.twice += want.twice
      seen.noted += want.noted
      seen.rows += rows.length
      if (rows.length > 1024 && new Set(rows.map((row) => row.slice(0, row.indexOf('}')))).size > 256) seen.large++
      seen.cuts += batches.length - 1
      if (points.some((p, i) => p !== want.points[i])) seen.moved++
    }
    // The corpus has what it is there to test.
    expect(seen.points).toBeGreaterThan(1500)
    expect(seen.refused).toBeGreaterThan(500)
    expect(seen.twice).toBeGreaterThan(30)
    expect(seen.noted).toBeGreaterThan(15)
    expect(seen.large).toBeGreaterThan(10)
    expect(seen.rows).toBeGreaterThan(seen.points * 2)
    expect(seen.cuts).toBeGreaterThan(300)
    expect(seen.moved).toBeGreaterThan(50)
  })

  it('fill what the gauges leave of the request limits, a point at a time, and are never a 413', () => {
    let full = 0
    for (let seed = 1; seed <= 300; seed++) {
      const r = new Rnd(1000 + seed)
      const req = randomRequest(r, now)
      const gauges = decode({ resourceMetrics: req.resourceMetrics.map((rm: J) => ({ ...rm, scopeMetrics: rm.scopeMetrics.map((sm: J) => ({ ...sm, metrics: sm.metrics.filter((m: J) => m.gauge) })) })) }, 'packed', DEFAULT_LIMITS)
      // Room for the gauges, and for something more in one of the three.
      const limits: Limits = { ...DEFAULT_LIMITS, maxBatchBytes: r.of([500, 1000, 1 << 20]) }
      const more = r.int(40)
      const what = r.int(3)
      if (what === 0) limits.maxSeries = gauges.nSeries + more
      else if (what === 1) limits.maxSamples = gauges.nRows + more
      else limits.maxDecodedBytes = gauges.decoded + 60 * more
      const want = model(req, limits, now)
      for (const how of ['packed', 'json'] as const) {
        const c = decode(req, how, limits)
        expect(plain(oneSlot(c, limits.maxBatchBytes).flatMap((b) => rowsIn(b.bytes))), `seed ${seed}, ${how}`).toEqual(plain(together(want.points).flat()))
        expect(c.rejectedTotal, `seed ${seed}, ${how}`).toBe(want.refused)
        expect([c.nSeries <= limits.maxSeries, c.nRows <= limits.maxSamples, c.decoded <= limits.maxDecodedBytes]).toEqual([true, true, true])
        for (const b of oneSlot(c, limits.maxBatchBytes)) expect(b.bytes.length).toBeLessThanOrEqual(limits.maxBatchBytes)
      }
      full += want.refused - model(req, DEFAULT_LIMITS, now).refused
    }
    expect(full).toBeGreaterThan(300)
  })

  it('at the active-series limit lose the points of the refused series, whole, and nothing else moves', () => {
    let left = 0
    let kept = 0
    for (let seed = 1; seed <= 200; seed++) {
      const r = new Rnd(2000 + seed)
      const req = randomRequest(r, now, { faults: false })
      const c = decode(req, 'packed', DEFAULT_LIMITS)
      const { points } = model(req, DEFAULT_LIMITS, now)
      const gone = new Set<bigint>()
      for (let i = 0; i < c.nSeries; i++) if (r.chance(0.1)) gone.add(c.seriesId(i))
      const cap = 400 + r.int(2000)
      const idOf = (row: Row) => refSeriesId(Object.entries(row.labels))
      const stay = points.filter((p) => !p.some((row) => gone.has(idOf(row))))

      const after: Row[] = []
      const out = { points: 0, rows: 0 }
      for (const b of [...buildBatches(c, new Int32Array(c.nSeries), cap).values()].flat()) {
        const rest = b.without(gone)
        out.points += rest.points
        out.rows += rest.rows
        if (rest.batch === null) continue
        after.push(...rowsIn(rest.batch.make().bytes))
        // The very same bytes where nothing is gone, and no more of them where something is.
        if (rest.points === 0) expect(rest.batch.make()).toEqual(b.make())
        else expect(rest.batch.make().bytes.length).toBeLessThan(b.make().bytes.length)
      }
      expect(plain(after), `seed ${seed}`).toEqual(plain(together(points).filter((p) => stay.includes(p)).flat()))
      expect(out).toEqual({ points: points.length - stay.length, rows: points.flat().length - stay.flat().length })
      left += out.points
      kept += stay.length
    }
    expect(left).toBeGreaterThan(300)
    expect(kept).toBeGreaterThan(300)
  })
})
