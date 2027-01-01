/**
 * A tenant's samples behind viz's own query engine, the WASM module viz-query runs, for tests in which
 * what the PromQL answers is the point. Every sample has a time it arrives at, and an evaluation
 * sees what has arrived by the world's clock, as one in production does.
 *
 * `engine/wasm-query/build.sh` builds the module; it is not committed.
 */
import type { PromMatrix, PromScalar, PromVector, ScanInput } from '../../contracts/engine'
import { createQueryEngine, DEFAULT_LIMITS, QueryError, type QueryLimits } from '../../engine/wasm-query/js/index'
import wasm from '../../engine/wasm-query/js/viz_query.wasm'
import { bitsOf, encodeBatch, STALE_NAN, type Row } from '../../engine/wasm/test/vzb1'
import { world, type TenantWorld } from './harness'

type Labels = Record<string, string>
export type Sample = { ts: number; value: number | 'stale'; at: number }

const engine = createQueryEngine(wasm)

/** The engine's error as viz-query answers it, prefixed as the ruler's client does. */
const text = (e: unknown): Error => (e instanceof QueryError ? new Error(`${e.errorType}: ${e.message}`) : (e as Error))

export class Metrics {
  readonly series = new Map<string, { labels: Labels; samples: Sample[] }>()
  limits: QueryLimits = DEFAULT_LIMITS

  /** One sample of one series. `at`: when it arrives, its own time unless given. */
  add(labels: Labels, ts: number, value: number | 'stale', at = ts): void {
    const key = JSON.stringify(Object.entries(labels).sort())
    let s = this.series.get(key)
    if (!s) this.series.set(key, (s = { labels, samples: [] }))
    s.samples.push({ ts, value, at })
  }

  private input(promql: string, startMs: number, endMs: number, stepMs: number, now: number): ScanInput {
    const ranges = engine.plan(promql, startMs, endMs, stepMs)
    const min = Math.min(...ranges.map((r) => r.minTs))
    const max = Math.max(...ranges.map((r) => r.maxTs))
    const labels: Labels[] = []
    const rows: Row[] = []
    for (const s of this.series.values()) {
      const seen = s.samples.filter((x) => x.at <= now && x.ts >= min && x.ts <= max)
      if (seen.length === 0) continue
      for (const x of seen) rows.push({ series: labels.length, ts: x.ts, bits: x.value === 'stale' ? STALE_NAN : bitsOf(x.value) })
      labels.push(s.labels)
    }
    return { seriesFiles: [], sampleFiles: [], tailBatches: rows.length > 0 ? [encodeBatch(labels, rows)] : [] }
  }

  instant(promql: string, timeMs: number, now = world.now): PromVector | PromScalar {
    try {
      return engine.queryInstant(this.input(promql, timeMs, timeMs, 1, now), promql, timeMs, this.limits) as PromVector | PromScalar
    } catch (e) {
      throw text(e)
    }
  }

  range(promql: string, startMs: number, endMs: number, stepMs: number, now = world.now): PromMatrix {
    try {
      return engine.queryRange(this.input(promql, startMs, endMs, stepMs, now), promql, startMs, endMs, stepMs, this.limits)
    } catch (e) {
      throw text(e)
    }
  }

  /** `w`'s evaluator, range evaluator and history: this engine over these samples. */
  serve(w: TenantWorld): void {
    w.evaluate = (q, t) => this.instant(q, t)
    w.range = (q, start, end, step) => this.range(q, start, end, step)
  }
}

/** Numbers that look random and are the same in every run. */
export function rng(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32
  }
}
