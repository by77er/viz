/**
 * OTLP histograms and summaries on random requests, against an independent model of the mapping
 * (`histogram-model.ts`): the rows and their order, how many points are refused, that a point's
 * rows are all in one batch, and what is left when series are refused at the active-series limit.
 * `histograms.test.ts` has the rules one by one.
 */
import { describe, expect, it } from 'vitest'
import { Collector, buildBatches } from '../src/batch'
import { REFUSED } from '../src/distribution'
import { DEFAULT_LIMITS, type Limits } from '../src/limits'
import { decodeOtlpJson, decodeOtlpProto } from '../src/otlp'
import { leaveOut } from '../src/route'
import { checkCanonical, decodeVZB1, otlpProto, refSeriesId } from './helpers'
import { Rnd, type Row, model, randomRequest } from './histogram-model'

type J = Record<string, any>
const now = Date.now()

// ───────────────────────── the edge ─────────────────────────

function decode(req: J, how: 'packed' | 'unpacked' | 'json', limits: Limits): Collector {
  const body = how === 'json' ? new TextEncoder().encode(JSON.stringify(req)) : otlpProto(req, { unpacked: how === 'unpacked' })
  const c = new Collector(limits, now, body.length)
  ;(how === 'json' ? decodeOtlpJson : decodeOtlpProto)(body, c)
  return c
}

function rowsIn(bytes: Uint8Array): Row[] {
  const d = decodeVZB1(bytes)
  d.series.forEach(checkCanonical)
  return d.rows.map((r) => ({ labels: Object.fromEntries(d.series[r.series]!.labels), ts: Number(r.ts), bits: r.bits }))
}

const oneSlot = (c: Collector, max: number, skip?: Uint8Array) => [...buildBatches(c, new Int32Array(c.nSeries), max, skip).values()].flat()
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
    const seen = { points: 0, refused: 0, scopes: 0, rows: 0, cuts: 0 }
    for (let seed = 1; seed <= 500; seed++) {
      const r = new Rnd(seed)
      const req = randomRequest(r, now)
      const want = model(req, DEFAULT_LIMITS, now)
      const rows = plain(want.points.flat())
      for (const how of ['packed', 'unpacked', 'json'] as const) {
        const c = decode(req, how, DEFAULT_LIMITS)
        expect(plain(oneSlot(c, 1 << 20).flatMap((b) => rowsIn(b.bytes))), `seed ${seed}, ${how}`).toEqual(rows)
        expect([c.rejectedTotal, c.received, c.rejected.get(REFUSED.scope) ?? 0], `seed ${seed}, ${how}`).toEqual([want.refused, want.refused + want.points.length, want.scopes])
      }
      const cap = 300 + r.int(3000)
      const batches = oneSlot(decode(req, 'packed', DEFAULT_LIMITS), cap)
      expect(plain(batches.flatMap((b) => rowsIn(b.bytes)))).toEqual(rows)
      expectWholePoints(batches.map((b) => rowsIn(b.bytes)), want.points)
      // Over the cap only because one point is.
      for (const b of batches) if (b.bytes.length > cap) expect(want.points.map((p) => plain(p))).toContainEqual(plain(rowsIn(b.bytes)))
      seen.points += want.points.length
      seen.refused += want.refused
      seen.scopes += want.scopes
      seen.rows += rows.length
      seen.cuts += batches.length - 1
    }
    // The corpus has what it is there to test.
    expect(seen.points).toBeGreaterThan(1500)
    expect(seen.refused).toBeGreaterThan(500)
    expect(seen.scopes).toBeGreaterThan(30)
    expect(seen.rows).toBeGreaterThan(seen.points * 2)
    expect(seen.cuts).toBeGreaterThan(300)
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
        expect(plain(oneSlot(c, limits.maxBatchBytes).flatMap((b) => rowsIn(b.bytes))), `seed ${seed}, ${how}`).toEqual(plain(want.points.flat()))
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
      const refused = Uint8Array.from({ length: c.nSeries }, () => (r.chance(0.1) ? 1 : 0))
      const gone = new Set(Array.from(refused, (x, i) => (x === 1 ? c.seriesId(i) : null)))
      const cap = 400 + r.int(2000)
      const idOf = (row: Row) => refSeriesId(Object.entries(row.labels))
      const stay = points.filter((p) => !p.some((row) => gone.has(idOf(row))))
      const out = leaveOut(c, refused)
      expect([out.points, out.rows]).toEqual([points.length - stay.length, points.flat().length - stay.flat().length])

      const before = oneSlot(c, cap)
      const after = oneSlot(c, cap, out.skip)
      expect(plain(after.flatMap((b) => rowsIn(b.bytes))), `seed ${seed}`).toEqual(plain(stay.flat()))
      // Batch by batch: what is left of the same rows, and the very same bytes where nothing is gone.
      let k = 0
      for (const b of before) {
        const rows = rowsIn(b.bytes)
        const some = rows.some((row) => gone.has(idOf(row)))
        if (!some) expect(hex(after[k++]!.bytes)).toBe(hex(b.bytes))
        else if (k < after.length && rowsIn(after[k]!.bytes).every((row) => plain(rows).includes(plain([row])[0]!))) k++
      }
      expect(k).toBe(after.length)
      left += out.points
      kept += stay.length
    }
    expect(left).toBeGreaterThan(300)
    expect(kept).toBeGreaterThan(300)
  })
})

const hex = (b: Uint8Array): string => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('')
