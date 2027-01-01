/**
 * What an SLO's buckets hold, with viz's own query engine answering (`test/metrics.ts`):
 *
 * - every event of a counter is in exactly one bucket, whether it is sampled twelve times a bucket or
 *   every second bucket, through restarts and missed samples, at any evaluation time;
 * - so an outage pages in data that is sent once a minute, live, after evictions, with samples that
 *   come late and evaluations that are skipped, and a backtest gives the same minutes;
 * - a rule with no events to judge says so, and one that is only quiet does not;
 * - what a release before this counted is read again from history, and kept until that is done.
 */
import { evictDurableObject, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test'
import { describe, expect, it } from 'vitest'
import type { SloRuleV2 } from '../contracts-proposal/rules.v2'
import { byStep, MAX_REREAD_ATTEMPTS, piecesFor, sloWarmReads, warmSlo } from '../src/history'
import { parseRuleFile } from '../src/rules'
import { DEFAULT_RULER_CONFIG } from '../src/ruler'
import { bucketText, cellOf } from '../src/sli'
import { bucketsNeeded, bucketsOf, coarseExprOf, askForLess, evalSlo, newSloRt, noteRefusal, readSloRows, sloRequest, tickExpr, tickRows, type SloRow, type SloStep } from '../src/slo'
import { FREE_PLAN, T0, world } from './harness'
import { decode, MIN, ok, rulerStub, setup, type ConfigPatch } from './helpers'
import { Metrics, rng } from './metrics'

const SEC = 1000
const HOUR = 60 * MIN
const DAY = 24 * HOUR
const NAME = 'http_requests_total'
const SLI = { bad: `sum(increase(${NAME}{code=~"5.."}[$window]))`, total: `sum(increase(${NAME}[$window]))` }

const entry = (slo: Record<string, unknown> = {}) => ({ alert: 'CheckoutSLO', slo: { objective: 0.999, sli: SLI, ...slo } })
function parsed(slo: Record<string, unknown> = {}, interval = '1m'): SloRuleV2 {
  const p = parseRuleFile({ groups: [{ name: 'g', interval, rules: [entry(slo)] }] }, DEFAULT_RULER_CONFIG)
  expect(p.errors).toEqual([])
  return p.groups[0]!.sloRules![0] as SloRuleV2
}

interface Service {
  /** First and last sample at or after / before these times. */
  from: number
  to: number
  every: number
  /** Requests a minute, and the share of them that fail, at a sample's time. */
  perMinute?: (ts: number) => number
  bad?: (ts: number) => number
  /** Milliseconds a sample takes to arrive; and samples that never do. */
  late?: (ts: number) => number
  missed?: (ts: number) => boolean
  /** The process starts again just before the first sample at or after each of these times: its counters begin at 0. */
  restarts?: number[]
  pod?: string
}

/** One pod's two counters. Returns the events its samples show: [time of the sample, failed, all], as the difference to the sample before. */
function serve(m: Metrics, s: Service): [number, number, number][] {
  const shown: [number, number, number][] = []
  const restarts = [...(s.restarts ?? [])].sort((a, b) => a - b)
  let good = 0
  let bad = 0
  /** Events since the last sample that was sent: a missed one adds its own to the next. */
  let since: [number, number] | null = null
  let ts = s.from
  for (; ts <= s.to; ts += s.every) {
    const n = Math.round(((s.perMinute?.(ts) ?? 60) * s.every) / MIN)
    const b = Math.round(n * (s.bad?.(ts) ?? 0))
    if (restarts.length > 0 && restarts[0]! <= ts) {
      restarts.shift()
      // What was counted after the last sample that was sent and before the restart was never sent.
      good = bad = 0
      if (since) since = [0, 0]
    }
    good += n - b
    bad += b
    if (since) since = [since[0] + b, since[1] + n]
    if (s.missed?.(ts)) continue
    const at = ts + (s.late?.(ts) ?? 0)
    m.add({ __name__: NAME, code: '200', pod: s.pod ?? 'a' }, ts, good, at)
    m.add({ __name__: NAME, code: '500', pod: s.pod ?? 'a' }, ts, bad, at)
    // The first sample is where counting starts.
    shown.push([ts, since?.[0] ?? 0, since?.[1] ?? 0])
    since = [0, 0]
  }
  return shown
}

const eventsIn = (shown: [number, number, number][], from: number, to: number): [number, number] =>
  shown.reduce(([b, t], [ts, bad, all]) => (ts > from && ts <= to ? [b + bad, t + all] : [b, t]), [0, 0] as [number, number])

describe('the buckets of a counter add up to what it counted', () => {
  const rule = parsed()
  const cases: [interval: number, every: number][] = [
    [MIN, 5 * SEC], [MIN, 15 * SEC], [MIN, 30 * SEC], [MIN, 45 * SEC], [MIN, MIN], [MIN, 90 * SEC], [MIN, 2 * MIN],
    [10 * SEC, 5 * SEC], [10 * SEC, 10 * SEC], [10 * SEC, 15 * SEC], [10 * SEC, 20 * SEC],
    [5 * MIN, MIN], [5 * MIN, 5 * MIN], [5 * MIN, 10 * MIN],
  ]
  for (const [interval, every] of cases) {
    it(`evaluated every ${interval / SEC} s, sampled every ${every / SEC} s: each bucket exactly, with samples missed and processes restarted, at evaluation times off any round second`, () => {
      const rand = rng(interval + every)
      const m = new Metrics()
      const n = 90
      const end = T0 + Math.floor(rand() * interval)
      const from = end - (n - 1) * interval
      const start = from - interval - 4 * every
      const shown = ['a', 'b', 'c'].flatMap((pod) =>
        serve(m, {
          pod,
          from: start + Math.floor(rand() * every),
          to: end,
          every,
          perMinute: () => 30 + Math.floor(600 * rand()),
          bad: () => rand(),
          missed: () => every < interval * 1.5 && rand() < 0.03,
          // Between two cells of 15 s that a sample is in, a restart is seen; two samples in one cell can hide one.
          restarts: every < 15 * SEC && interval > every ? [] : [0.3, 0.6].map((x) => start + x * (end - start)),
        }),
      )
      const at = byStep(m.range(tickExpr(rule.slo.sli, interval, end), from, end, interval, Infinity))
      let sum = 0
      for (let t = from; t <= end; t += interval) {
        const b = bucketsOf(rule, at.get(t) ?? [])
        expect(b.ok).toBe(true)
        const got = [...(b as { buckets: Map<string, { bad: number; tot: number }> }).buckets.values()][0]
        expect([got?.bad, got?.tot], `the bucket that ends at ${(t - end) / SEC} s`).toEqual(eventsIn(shown, t - interval, t))
        sum += got!.tot
      }
      expect(sum).toBe(eventsIn(shown, from - interval, end)[1])
      expect(sum).toBeGreaterThan(500)
      // One evaluation is the same whether a tick asks for it, a tick after it, or a warm-up.
      const t = end - 7 * interval
      expect(byStep(m.range(tickExpr(rule.slo.sli, interval, t), t, t, interval, Infinity)).get(t)).toEqual(at.get(t))
    })
  }

  it('two samples further apart than five minutes have nothing between them, and a series counts from its first sample', () => {
    const m = new Metrics()
    // Seven minutes from one sample to the next: the counter went on, but nobody can say when.
    const shown = serve(m, { from: T0 - 40 * MIN, to: T0, every: MIN, missed: (ts) => ts > T0 - 20 * MIN && ts < T0 - 13 * MIN })
    const at = byStep(m.range(tickExpr(rule.slo.sli, MIN, T0), T0 - 45 * MIN, T0, MIN, Infinity))
    const total = (t: number) => at.get(t)?.find((s) => s.metric.viz_slo_part === 'total')?.value
    expect(shown[0]).toEqual([T0 - 40 * MIN, 0, 0])
    // For five minutes after a sample a series counts nothing new; from then on it is not there.
    expect([-41, -40, -39, -20, -19, -15, -14, -13, -12].map((k) => total(T0 + k * MIN))).toEqual([undefined, undefined, 60, 60, 0, 0, undefined, undefined, 60])
  })

  it('buckets of ten minutes and more are read as `increase` gives them: within a sample of what was counted', () => {
    const m = new Metrics()
    const shown = serve(m, { from: T0 - 5 * HOUR, to: T0, every: MIN, bad: () => 0.5, restarts: [T0 - 2.5 * HOUR] })
    const q = coarseExprOf(rule.slo.sli, HOUR, T0)
    expect(q).toContain(`sum(increase(${NAME}[1h]))`)
    const at = byStep(m.range(q, T0 - 3 * HOUR, T0, HOUR, Infinity))
    for (let t = T0 - 3 * HOUR; t <= T0; t += HOUR) {
      const total = at.get(t)!.find((s) => s.metric.viz_slo_part === 'total')!.value
      expect(Math.abs(total - eventsIn(shown, t - HOUR, t)[1])).toBeLessThanOrEqual(61)
    }
  })
})

describe('the expression a bucket is read with', () => {
  it('counts increase() and rate() of a selector over $window, however they are written, and leaves everything else as it is', () => {
    const counted = (selector: string, offset = '') => `(sum_over_time(irate(last_over_time(${selector}[5m]${offset})[30s:15s])[1m:15s]) * 15)`
    const cases: [string, string][] = [
      ['sum(increase(x{code=~"5..",a="}"}[$window]))', `sum(${counted('x{code=~"5..",a="}"}')})`],
      ['sum by (le) (rate(x_bucket[$window] offset 5m)) # the last hour', `sum by (le) (${counted('x_bucket', ' offset 5m').replace('* 15', '* 0.25')})  `],
      ['increase( ( x [ $window ] ) )', counted('x')],
      ['increase(\n # a\n x # b\n {a="b"} # c\n [$window] offset -30s)', counted('x{a="b"}', ' offset -30s')],
      // A bare number is seconds.
      ['increase(x[$window] offset 30)', counted('x', ' offset 30s')],
      ["sum(increase({__name__='a b'}[$window]))", `sum(${counted("{__name__='a b'}")})`],
      // A subquery, another function, another range, a time of its own, a name that only begins the same, text in a string.
      ['increase(x[$window:1m]) + sum_over_time(x[$window]) + rate(x[5m]) + increase(x[$window] @ 5)', 'increase(x[1m:1m]) + sum_over_time(x[1m]) + rate(x[5m]) + increase(x[1m] @ 5)'],
      ['sum(increase:x[$window]) + sum(rate{a="rate(x)"})', 'sum(increase:x[1m]) + sum(rate{a="rate(x)"})'],
    ]
    for (const [sli, want] of cases) expect(bucketText(sli, MIN)).toBe(want)
  })

  it('a bucket is cut into equal cells of at most 15 s, and shifted by what the evaluation time is past the last of them', () => {
    expect([10, 15, 20, 45, 60, 90, 300].map((s) => cellOf(s * SEC) / SEC)).toEqual([10, 15, 10, 15, 15, 15, 15])
    expect(cellOf(61_001)).toBe(61_001)
    expect(bucketText('increase(x[$window])', 10 * SEC, 2500)).toBe('(irate(last_over_time(x[5m] offset -2s500ms)[20s:10s]) * 10)')
  })

  it('rate() gives events a second', () => {
    const m = new Metrics()
    serve(m, { from: T0 - HOUR, to: T0, every: MIN, perMinute: () => 90 })
    const q = tickExpr({ kind: 'error_ratio', good: null, bad: null, total: null, errorRatio: `sum(rate(${NAME}[$window]))` }, MIN, T0)
    expect(byStep(m.range(q, T0, T0, MIN, Infinity)).get(T0)![0]!.value).toBeCloseTo(1.5, 12)
  })

  it("the compliance window's buckets begin and end where the evaluation's do, at an evaluation time off any round second", () => {
    const rand = rng(3)
    const m = new Metrics()
    const end = T0 + 7_300
    const shown = serve(m, { from: end - DAY - HOUR - 2_000, to: end, every: 7 * SEC, perMinute: () => 60 + Math.floor(600 * rand()), bad: () => rand() })
    const rule = parsed(SHORT)
    const { coarse } = sloWarmReads(rule, MIN, end)
    expect(coarse!.stepMs).toBe(2 * MIN)
    const at = byStep(m.range(coarse!.promql, coarse!.toMs - HOUR, coarse!.toMs, coarse!.stepMs, Infinity))
    for (let t = coarse!.toMs - HOUR; t <= coarse!.toMs; t += coarse!.stepMs) {
      const b = bucketsOf(rule, at.get(t) ?? []) as { buckets: Map<string, { bad: number; tot: number }> }
      const [got] = b.buckets.values()
      expect([got!.bad, got!.tot], `the bucket that ends ${(end - t) / SEC} s before`).toEqual(eventsIn(shown, t - coarse!.stepMs, t))
    }
  })

  it('an error_ratio says when it is saved what it needs of the samples; bad and total say nothing', () => {
    const warned = (sli: unknown) => parseRuleFile({ groups: [{ name: 'g', interval: '1m', rules: [entry({ sli })] }] }, DEFAULT_RULER_CONFIG).warnings.filter((w) => w.path.includes('.sli'))
    expect(warned({ error_ratio: 'sum(rate(bad[$window])) / sum(rate(all[$window]))' })).toEqual([{
      path: 'groups[0].rules[0].slo.sli.error_ratio',
      message: expect.stringMatching(/^an error_ratio has no value for a bucket of 1m without events.* with a sample about every 1m or less often, or with little traffic, it can stay silent through an outage$/),
      fix: expect.stringMatching(/^Give "bad" and "total" instead of "error_ratio"/),
    }])
    expect(warned(SLI)).toEqual([])
  })

  it('a function that needs two samples in a bucket is left as it is, and saving it says what that asks of the samples', () => {
    const p = parseRuleFile({ groups: [{ name: 'g', interval: '1m', rules: [entry({ sli: { bad: 'sum(delta(bad[$window]))', total: 'sum(increase(all[$window]))' } })] }] }, DEFAULT_RULER_CONFIG)
    expect(p.errors).toEqual([])
    expect(p.warnings.filter((w) => w.path.includes('.sli.'))).toEqual([{
      path: 'groups[0].rules[0].slo.sli.bad',
      message: 'delta() here needs two samples in every bucket of 1m: with a sample every 1m or less often there is nothing to judge',
      fix: expect.stringMatching(/^Count events with increase\(<metric>\{…\}\[\$window\]\)/),
    }])
  })
})

// ───────────────────────────── in the Ruler object ─────────────────────────────

const ALERTS = [{ severity: 'page', long_window: '1h', short_window: '5m', burn_rate: 14.4 }]
/** A day's budget in buckets of two minutes: counted throughout, so states can be compared whole. */
const SHORT = { window: '1d', alerts: ALERTS }

async function rig(services: (first: number) => Service[], opts: { slo?: Record<string, unknown>; interval?: string; config?: ConfigPatch; http?: boolean } = {}) {
  const s = await setup({ heartbeatMs: 30 * DAY, ...opts.config })
  const m = new Metrics()
  m.serve(s.w)
  const interval = opts.interval ?? '1m'
  const saved = ok(await s.stub.saveGroups(s.tenant, { groups: [{ name: `slos/${interval}`, interval, rules: [entry(opts.slo ?? SHORT)] }] }))
  const first = saved.groups[0]!.nextEvaluationMs
  const shown = services(first).map((x) => serve(m, x))
  const { intervalMs } = ok(await s.stub.listGroups(s.tenant)).groups[0]!
  const stored = async () => {
    const rule = ok(await s.stub.listGroups(s.tenant)).groups[0]!.sloRules![0] as SloRuleV2
    const rows = (await runInDurableObject(s.stub, (_i, st) => st.storage.sql.exec('SELECT part, block, body FROM slo_state WHERE tenant = ?', s.tenant).toArray())) as unknown as SloRow[]
    const read = readSloRows(rule, intervalMs, rows)
    if ('error' in read) throw new Error(read.error)
    return decode(read.rt)
  }
  const self = {
    ...s,
    m,
    first,
    shown: shown.flat(),
    intervalMs,
    stored,
    /** Tick `i`, counted from the first; the clock is `late` ms past it. */
    tick: async (i: number, late = 0) => {
      world.now = first + i * intervalMs + late
      expect(await runDurableObjectAlarm(s.stub)).toBe(true)
    },
    rule: async () => ok(await s.stub.rules(s.tenant)).rules.find((x) => x.name === 'CheckoutSLO')!,
    page: async () => (await self.rule()).alerts.find((a) => a.labels.severity === 'page')?.state ?? null,
    /** The state a rule warmed from history now would have after the evaluation at `ts`. */
    warmed: async (ts: number) => {
      const rule = ok(await s.stub.listGroups(s.tenant)).groups[0]!.sloRules![0] as SloRuleV2
      const reads = sloWarmReads(rule, intervalMs, ts)
      const io = { planner: { plan: async () => FREE_PLAN }, range: { range: async (q: string, a: number, b: number, st: number) => m.range(q, a, b, st) }, budget: { scanSamples: Infinity, bytesToRead: Infinity }, memoryBytes: 1 << 30, cpu: { budgetMs: Infinity } }
      const w = await warmSlo(rule, intervalMs, reads.fine, reads.coarse, io)
      if (!w.ok) throw new Error(JSON.stringify(w))
      return decode(w.value)
    },
  }
  return self
}

describe('an outage in data sent once a minute', () => {
  for (const every of [MIN, 2 * MIN]) {
    it(`a sample every ${every / MIN} min: the page fires in the first minute of the outage that shows, holds while it lasts, through evictions, and ends when five good minutes have passed; a backtest gives the same minutes`, async () => {
      const N = 45
      const bad = (first: number) => (ts: number) => (ts > first + 5 * MIN && ts <= first + 25 * MIN ? 1 : 0)
      const r = await rig((first) => [{ from: first - 2 * DAY - 20 * SEC, to: first + N * MIN, every, bad: bad(first) }])
      const states: (string | null)[] = []
      for (let i = 0; i < N; i++) {
        await r.tick(i)
        states.push(await r.page())
        expect((await r.rule()).slo!.status, `tick ${i}`).toBe('ok')
        if (i % 4 === 1) await evictDurableObject(r.stub)
      }
      // The first sample with failures is taken 20 s before a tick, after the fifth.
      const start = Math.ceil((r.shown.find((x) => x[1] > 0)![0] - r.first) / MIN)
      const last = Math.ceil((r.shown.filter((x) => x[1] > 0).at(-1)![0] - r.first) / MIN)
      expect(start).toBeLessThanOrEqual(7)
      expect(states.map((s, i) => (s === 'firing' ? i : -1)).filter((i) => i >= 0)).toEqual(Array.from({ length: last + 5 - start }, (_x, k) => start + k))
      expect(await r.stored()).toEqual(await r.warmed(world.now))

      const bt = ok(await r.stub.backtest(r.tenant, entry(SHORT), r.first, r.first + (N - 1) * MIN, MIN))
      expect(bt.summary).toMatchObject({ series: 1, firingCount: 1 })
      expect(bt.intervals.filter((x) => x.state === 'firing').map((x) => [(x.startMs - r.first) / MIN, x.endMs === null ? null : (x.endMs - r.first) / MIN])).toEqual([[start, last + 5]])
    })
  }

  it('with 57 minutes of data and nothing before them, all of it failing, a backtest fires once', async () => {
    const r = await rig((first) => [{ from: first - 58 * MIN, to: first, every: MIN, bad: () => 1 }], { slo: {} })
    world.now = r.first
    const bt = ok(await r.stub.backtest(r.tenant, entry(), r.first - 55 * MIN, r.first, MIN))
    expect(bt.summary).toMatchObject({ series: 1, firingCount: 1 })
  })

  it('at a ten-second interval the page fires at the evaluation the arithmetic gives, burning at exactly 40/3', async () => {
    // From tick 4 on every request fails. The five-minute window has 30 buckets: k failed ones burn at k/30/1%.
    const slo = { objective: 0.99, window: '7d', alerts: [{ severity: 'page', long_window: '5m', short_window: '1m', burn_rate: 10 }] }
    const r = await rig((first) => [{ from: first - DAY - 2500, to: first + 2 * MIN, every: 5 * SEC, bad: (ts) => (ts > first + 30 * SEC ? 1 : 0) }], { slo, interval: '10s' })
    const seen: [number, number][] = []
    for (let i = 0; i < 9; i++) {
      await r.tick(i)
      const a = (await r.rule()).alerts.find((x) => x.state === 'firing')
      if (a) seen.push([i, a.value])
    }
    expect(seen[0]![0]).toBe(7)
    expect(seen[0]![1]).toBeCloseTo(40 / 3, 9)
  })
})

const GOOD = { sli: { good: 'sum(increase(d_bucket{le="0.5"}[$window]))', total: 'sum(increase(d_count[$window]))' }, ...SHORT }
/** Two counters in requests of their own: the total a second after its time, the good one four. From `outage` on nothing is good. */
const send = (m: Metrics, from: number, to: number, every: number, outage: number, share = 1) => {
  let [good, onTime, total] = [0, 0, 0]
  for (let ts = from; ts <= to; ts += every) {
    total += 100
    if (ts <= outage) {
      good += 100 * share
      onTime += 100 * (1 - share)
    }
    m.add({ __name__: 'd_count' }, ts, total, ts + SEC)
    m.add({ __name__: 'd_bucket', le: '0.5', pod: 'late' }, ts, good, ts + 4 * SEC)
    m.add({ __name__: 'd_bucket', le: '0.5', pod: 'soon' }, ts, onTime, ts + SEC)
  }
}

describe('a good count that arrives after the total', () => {
  for (const [every, share] of [[MIN, 1], [MIN, 0.8], [2 * MIN, 1], [2 * MIN, 0.5], [30 * SEC, 1]] as const) {
    it(`never pages a healthy service by itself: a sample every ${every / SEC} s, ${100 * share}% of the good events late`, async () => {
      const r = await rig(() => [], { slo: GOOD })
      send(r.m, r.first - DAY - 2 * SEC, r.first + HOUR, every, Infinity, share)
      let short = 0
      for (let i = 0; i < 20; i++) {
        await r.tick(i, 200)
        const fine = (await r.stored()).series[0]!.fine as number[]
        if (fine.at(-2)! > 0) short++
        expect((await r.rule()).alerts, `tick ${i}`).toEqual([])
        expect((await r.rule()).slo!.burning).toEqual({ page: 0, ticket: 0 })
      }
      expect(short, 'ticks that saw the total without the good count').toBeGreaterThanOrEqual(9)
    })
  }

  it('an outage pages one evaluation later than one counted by its failures, with a sample behind it', async () => {
    const first: Record<string, number> = {}
    for (const kind of ['good', 'bad']) {
      const r = await rig((f) => (kind === 'bad' ? [{ from: f - DAY - 2 * SEC, to: f + HOUR, every: MIN, bad: (ts) => (ts > f + 5 * MIN ? 1 : 0) }] : []), { slo: kind === 'good' ? GOOD : SHORT })
      if (kind === 'good') send(r.m, r.first - DAY - 2 * SEC, r.first + HOUR, MIN, r.first + 5 * MIN)
      for (let i = 0; i < 15 && !(kind in first); i++) {
        await r.tick(i, 200)
        if ((await r.page()) === 'firing') first[kind] = i
      }
    }
    expect(first).toEqual({ bad: 6, good: 7 })
  })
})

/** The engine answers for at most `allowed()` buckets in one read, from here on. */
function limited(r: Awaited<ReturnType<typeof rig>>, allowed: () => number) {
  const good = r.w.evaluate
  let [mine, last] = [0, 0]
  r.w.evaluate = (q, t) => {
    if (t <= last) mine = 0
    last = t
    if (++mine > allowed()) {
      mine = 0
      throw new Error('execution: query exceeded limit max_samples: 2400000 samples, the limit is 2000000')
    }
    return good(q, t)
  }
  return async (i: number, after = 0) => {
    mine = 0
    await r.tick(i, after)
  }
}

describe('a good count that arrives after the total, while the engine refuses reads', () => {
  for (const every of [15 * SEC, 30 * SEC, MIN]) {
    it(`two refused evaluations page no healthy service, nor does a limit that only one bucket passes: a sample every ${every / SEC} s`, async () => {
      for (const stays of [false, true]) {
        const r = await rig(() => [], { slo: GOOD })
        send(r.m, r.first - DAY - 2 * SEC, r.first + HOUR, every, Infinity)
        const tick = limited(r, () => (stays ? 1 : world.now >= r.first + 2 * MIN && world.now < r.first + 4 * MIN ? 0 : Infinity))
        const said: string[] = []
        for (let i = 0; i < 30; i++) {
          await tick(i, 200)
          const { slo, alerts } = await r.rule()
          expect(alerts, `tick ${i}`).toEqual([])
          expect(slo!.burning, `tick ${i}`).toEqual({ page: 0, ticket: 0 })
          said.push(`${slo!.status}: ${slo!.message}`)
        }
        if (stays) {
          expect(said.at(-1)).toMatch(/^warming: 1 of 1 series warming: the 1 hour window has \d+% of its buckets \(needs 90%\); samples that arrive after their evaluation are not counted for now, and a bucket of good and total events that was read only once is left out, so its alerts stop for want of buckets: the engine refused/)
        } else {
          expect(said.at(-1)).toBe('ok: null')
          expect(await r.stored()).toEqual(await r.warmed(world.now - 200))
        }
      }
    })
  }

  it('with the usual buckets only, evaluations that were skipped page no healthy service, and an outage pages one evaluation after its failures do', async () => {
    const skipped = new Set([4, 5, 6, 14, 15, 16])
    const pages = async (good: boolean, outage: number) => {
      const r = await rig((f) => (good ? [] : [{ from: f - DAY - 2 * SEC, to: f + HOUR, every: MIN, bad: (ts) => (ts > f + outage ? 1 : 0) }]), { slo: good ? GOOD : SHORT })
      if (good) send(r.m, r.first - DAY - 2 * SEC, r.first + HOUR, MIN, r.first + outage)
      const tick = limited(r, () => 3)
      const at: number[] = []
      for (let i = 0; i < 35; i++) {
        if (skipped.has(i)) continue
        await tick(i, 200)
        if ((await r.page()) === 'firing') at.push(i)
      }
      return at
    }
    expect(await pages(true, HOUR)).toEqual([])
    const failures = await pages(false, 20 * MIN)
    expect(failures).toEqual(Array.from({ length: 14 }, (_x, k) => 21 + k))
    expect(await pages(true, 20 * MIN)).toEqual(failures.slice(1))
  })

  it('a bucket that was read once is out until a later read has it, whatever the reason it was not read again', () => {
    const rule = parsed(GOOD)
    const rt = newSloRt(rule)
    const answer = (good: number) => [{ metric: { viz_slo_part: 'total' }, value: 100, text: '100' }, { metric: { viz_slo_part: 'good' }, value: good, text: String(good) }]
    const totals = () => [...rt.series.values()].flatMap((x) => [...x.fine.tot].filter((v) => v === v))
    const at = (i: number) => T0 + i * MIN
    evalSlo(rule, rt, answer(0), at(0), MIN, true, [])
    // An evaluator that answers one time only, asked for three.
    const ev = evalSlo(rule, rt, answer(0), at(1), MIN, true, [])
    expect(ev).toMatchObject({ ok: true, flagged: [] })
    expect(totals()).toEqual([100])
    expect(ev).toMatchObject({ blocks: { fine: new Set([Math.floor(T0 / MIN / 60)]), coarse: new Set([Math.floor(Math.ceil(T0 / MIN / 2) / 24)]) } })
    // The next read reaches back to it.
    expect(sloRequest(rule, rt, at(2), MIN).range).toEqual({ startMs: at(0), stepMs: MIN })
    evalSlo(rule, rt, answer(100), at(2), MIN, true, [0, 1].map((i) => ({ ts: at(i), series: answer(100) })))
    const whole = newSloRt(rule)
    for (let i = 0; i < 3; i++) evalSlo(rule, whole, answer(100), at(i), MIN)
    expect(decode(rt).series[0]!.fine).toEqual(decode(whole).series[0]!.fine)
    expect(decode(rt).series[0]!.coarse).toEqual(decode(whole).series[0]!.coarse)
    expect(totals()).toEqual([100, 100, 100])
  })

  it('a bucket that lies further back than the usual read reaches is looked for by the next read', () => {
    const rule = parsed(GOOD)
    const rt = newSloRt(rule)
    const answer = [{ metric: { viz_slo_part: 'total' }, value: 100, text: '100' }, { metric: { viz_slo_part: 'good' }, value: 100, text: '100' }]
    evalSlo(rule, rt, answer, T0, MIN, true, [])
    // An evaluation was skipped, and this one is answered for its own bucket alone.
    evalSlo(rule, rt, answer, T0 + 2 * MIN, MIN, true, [])
    expect(sloRequest(rule, rt, T0 + 3 * MIN, MIN).range).toEqual({ startMs: T0, stepMs: MIN })
  })

  it('a bucket of the compliance window that held nothing but what was taken out is missing, and is not time the budget covers', () => {
    const rule = parsed(GOOD)
    const answer = [{ metric: { viz_slo_part: 'total' }, value: 100, text: '100' }, { metric: { viz_slo_part: 'good' }, value: 100, text: '100' }]
    // The compliance window has buckets of two minutes: (T0 - 1, T0 + 1] begins with the one that is taken out, or ends with it.
    const odd = (Math.round(T0 / MIN) % 2) * MIN
    for (const [from, left] of [[T0 + odd, 1], [T0 + odd + MIN, 1]] as const) {
      const rt = newSloRt(rule)
      evalSlo(rule, rt, answer, from, MIN, true, [])
      evalSlo(rule, rt, answer, from + 3 * MIN, MIN, true, [])
      const [s] = rt.series.values()
      expect([...s!.coarse.tot].filter((x) => x === x)).toEqual(Array(left).fill(100))
      expect(rt.status.budgetCoveredMs).toBeLessThanOrEqual(2 * MIN)
    }
    // One that holds another bucket keeps it.
    const rt = newSloRt(rule)
    for (const [i, earlier] of [[1, []], [2, [{ ts: T0 + odd + MIN, series: answer }]], [5, []]] as const) evalSlo(rule, rt, answer, T0 + odd + i * MIN, MIN, true, [...earlier])
    const [s] = rt.series.values()
    expect([...s!.coarse.tot].filter((x) => x === x)).toEqual([100, 100])
  })
})

describe('late samples, skipped evaluations, interrupted reads', () => {
  it('with a limit that only one bucket passes, every evaluation is answered and an outage pages, evicted after each', async () => {
    const r = await rig((first) => [{ from: first - DAY - 20 * SEC, to: first + HOUR, every: MIN, bad: (ts) => (ts > first + 5 * MIN ? 1 : 0) }])
    const tick = limited(r, () => 1)
    const pages: number[] = []
    for (let i = 0; i < 20; i++) {
      await tick(i)
      expect((await r.rule()).health, `tick ${i}`).toBe('ok')
      if ((await r.page()) === 'firing') pages.push(i)
      await evictDurableObject(r.stub)
    }
    expect(pages).toEqual(Array.from({ length: 14 }, (_x, k) => 6 + k))
  })

  it('at five minutes a try for more costs no bucket: the page fires through the outage', async () => {
    const r = await rig((first) => [{ from: first - DAY - 20 * SEC, to: first + 3 * HOUR, every: MIN, bad: (ts) => (ts > first + 10 * MIN ? 1 : 0) }], { interval: '5m' })
    const tick = limited(r, () => 1)
    const states: (string | null)[] = []
    for (let i = 0; i < 24; i++) {
      await tick(i)
      states.push(`${(await r.rule()).slo!.status} ${await r.page()}`)
    }
    expect(states.slice(0, 3).every((s) => !s!.includes('firing'))).toBe(true)
    expect(states.slice(3)).toEqual(Array(21).fill('ok firing'))
    expect(await r.stored()).toEqual(await r.warmed(world.now))
  })

  it('after refusals the rule reads more again, catches up on what came late meanwhile, and says so while it cannot', async () => {
    // Every sample comes 3 s after a tick; ticks 2 and 3 are refused for a reason that then goes.
    const r = await rig((first) => [{ from: first - DAY - SEC, to: first + 2 * HOUR, every: MIN, late: () => 3 * SEC, bad: (ts) => (ts > first + 10 * MIN ? 1 : 0) }])
    const good = r.w.evaluate
    const steps: number[] = []
    const said: number[] = []
    let page = -1
    for (let i = 0; i < 25; i++) {
      r.w.evaluate = i === 2 || i === 3 ? () => { throw new Error('execution: query exceeded limit max_series: 20001 series, the limit is 20000') } : good
      const before = r.w.evalCalls.length
      await r.tick(i, 200)
      steps.push(r.w.evalCalls.length - before)
      const { slo } = await r.rule()
      if (/samples that arrive after their evaluation are not counted for now/.test(slo!.message ?? '')) said.push(i)
      if (page < 0 && (await r.page()) === 'firing') page = i
      // What it is waiting for is stored.
      if (i % 3 === 1 && i > 3) await evictDurableObject(r.stub)
    }
    // Five answers with its own bucket, five with the usual three, then what neither had read again.
    // (and once twice as far, as after any late sample found that far back).
    expect(steps.slice(4)).toEqual([1, 1, 1, 1, 1, 3, 3, 3, 3, 3, 15, 29, ...Array(9).fill(3)])
    expect(said).toEqual([4, 5, 6, 7, 8])
    expect(page).toBe(12)
    expect(await r.stored()).toEqual(await r.warmed(world.now - 200))
  })

  it('a limit that stays is asked against ever less often, once in sixty evaluations at last', () => {
    const rule = parsed(SHORT)
    const rt = newSloRt(rule)
    const one = [{ metric: { viz_slo_part: 'total' }, value: 5, text: '5' }]
    const refused: number[] = []
    for (let i = 0; i < 400; i++) {
      const ts = T0 + i * MIN
      if (sloRequest(rule, rt, ts, MIN).range) {
        refused.push(i)
        // Its own bucket is asked for in the same tick: none is lost.
        expect(askForLess(rule, rt, ts, MIN, 'execution: query exceeded limit max_samples: 3 samples, the limit is 2')).toEqual({ promql: tickExpr(rule.slo.sli, MIN, ts), timeMs: ts })
      }
      const ev = evalSlo(rule, rt, one, ts, MIN, true, [])
      expect(ev.ok).toBe(true)
    }
    // Its own bucket alone is refused: there is nothing less to ask for.
    rt.narrow = 2
    expect(askForLess(rule, rt, T0 + 500 * MIN, MIN, 'execution: query exceeded limit max_samples: 3 samples, the limit is 2')).toBeNull()
    // Refused at once, then after 5, 10, 20, 40, 60, 60 … answers.
    expect(refused).toEqual([1, 6, 16, 36, 76, 136, 196, 256, 316, 376])
  })

  it('a bucket filled in after its evaluation was skipped is stored, also in the block before the current one', () => {
    const rule = parsed(SHORT)
    const rt = newSloRt(rule)
    const at = (slot: number) => slot * MIN
    const n = Math.ceil(T0 / MIN / 60) * 60
    const total = (v: number) => [{ metric: { viz_slo_part: 'total' }, value: v, text: String(v) }]
    evalSlo(rule, rt, total(1), at(n - 4), MIN)
    const earlier: SloStep[] = [-3, -2, -1, 0, 1].map((k) => ({ ts: at(n + k), series: total(10 + k) }))
    const ev = evalSlo(rule, rt, total(12), at(n + 2), MIN, true, earlier)
    if (!ev.ok) throw new Error(ev.error)
    const { rows } = tickRows(rt, rule, MIN, ev.blocks)
    expect(rows.filter((x) => x.part === 'fine').map((x) => x.block)).toEqual([n / 60 - 1, n / 60])
    const read = readSloRows(rule, MIN, rows)
    if ('error' in read) throw new Error(read.error)
    expect(decode(read.rt).series[0]!.fine).toEqual(decode(rt).series[0]!.fine)
  })

  it('the budget covers the time from the earliest bucket on record, also one that was filled in late', () => {
    const rule = parsed(SHORT)
    const rt = newSloRt(rule)
    const total = [{ metric: { viz_slo_part: 'total' }, value: 5, text: '5' }]
    for (let i = 0; i < 3; i++) evalSlo(rule, rt, [], T0 + i * MIN, MIN)
    expect(rt.firstTs).toBeNull()
    evalSlo(rule, rt, total, T0 + 3 * MIN, MIN, true, [{ ts: T0 + MIN, series: total }, { ts: T0 + 2 * MIN, series: total }])
    expect(rt.firstTs).toBe(T0)
  })

  it('the buckets a window needs: a share of them, rounded down to whole ones, and exactly where it comes out whole', () => {
    expect([[0.9, 5], [0.9, 60], [0.29, 100], [0.57, 100], [1, 5], [0.01, 5], [0, 5]].map(([c, w]) => bucketsNeeded(c!, w!))).toEqual([4, 54, 29, 57, 5, 1, 0])
  })

  it('samples up to 110 s late, evaluations skipped for up to six minutes and evictions between them: the buckets are those of a warm-up that sees everything', async () => {
    const rand = rng(7)
    const late = new Map<number, number>()
    const N = 60
    const r = await rig((first) => [{
      from: first - DAY - 2 * HOUR - 20 * SEC, to: first + N * MIN, every: MIN,
      perMinute: () => 20 + Math.floor(200 * rand()), bad: () => (rand() < 0.2 ? rand() : 0),
      late: (ts) => {
        if (ts < first - 5 * MIN) return 0
        if (!late.has(ts)) late.set(ts, Math.floor(rand() * 110 * SEC))
        return late.get(ts)!
      },
    }])
    const short: number[] = []
    let skipped = 0
    for (let i = 0; i < N; i += i % 13 === 5 ? 7 : 1) {
      await r.tick(i)
      const [live, all] = [await r.stored(), await r.warmed(world.now)]
      expect(live, `tick ${i}`).toEqual(all)
      const tot = live.series[0]!.fine.filter((_x, k) => k % 2 === 1) as number[]
      if (tot.at(-1) === 0) short.push(i)
      // An eviction before the next heartbeat loses the count, so it is read after each gap.
      if (i % 13 === 12) skipped += ok(await r.stub.health(r.tenant)).groups.find((g) => g.name === 'slos/1m')!.skippedTicks
      if (i % 9 === 4) await evictDurableObject(r.stub)
    }
    expect(short.length, 'buckets whose sample had not come yet').toBeGreaterThan(5)
    // Of the four gaps, the one in which the object was rebuilt is not known to be one (`unobservedTicks`).
    expect(skipped).toBe(3 * 6)
    // In the end, every event is in its bucket.
    world.now = r.first + N * MIN + HOUR
    const end = r.first + (N - 1) * MIN
    const final = await r.warmed(end)
    const all = eventsIn(r.shown, end - HOUR, end)
    const fine = final.series[0]!.fine as number[]
    expect([fine.filter((_x, k) => k % 2 === 0).reduce((a, b) => a + b, 0), fine.filter((_x, k) => k % 2 === 1).reduce((a, b) => a + b, 0)]).toEqual(all)
  })

  it('samples that come later than two minutes are looked for further back, as long as they do; after that a tick reads three buckets again', async () => {
    const r = await rig((first) => [{
      from: first - DAY - 20 * SEC, to: first + HOUR, every: MIN,
      // A collector was cut off for 25 minutes and then sent everything.
      late: (ts) => (ts > first + 5 * MIN && ts <= first + 30 * MIN ? first + 30 * MIN + 30 * SEC - ts : 0),
    }])
    const steps: number[] = []
    for (let i = 0; i < 45; i++) {
      const before = r.w.evalCalls.length
      await r.tick(i)
      steps.push(r.w.evalCalls.length - before)
      if (i % 5 === 2) await evictDurableObject(r.stub)
    }
    expect(steps.slice(1, 31)).toEqual(Array(30).fill(3))
    // While the oldest quarter of what a tick reads has changed, the next one reads twice as far back.
    expect(steps.slice(31, 37)).toEqual([3, 5, 9, 17, 33, 60])
    expect(steps.slice(37)).toEqual(Array(8).fill(3))
    expect(await r.stored()).toEqual(await r.warmed(world.now))
  })

  it('a tick writes the rows whose buckets changed: three when nothing came late, and the block before when the buckets read again are in it', async () => {
    const r = await rig((first) => [{ from: first - DAY - 20 * SEC, to: first + 3 * HOUR, every: MIN, late: (ts) => (ts > first + 90 * MIN ? 80 * SEC : 0) }])
    const written: number[] = []
    for (let i = 0; i < 150; i++) {
      const before = ok(await r.stub.health(r.tenant)).counters.sqlRowsWritten
      await r.tick(i)
      written.push(ok(await r.stub.health(r.tenant)).counters.sqlRowsWritten - before)
    }
    const steady = written.slice(2, 85)
    expect(steady.every((n) => n === 3 || n === 4), JSON.stringify(steady)).toBe(true)
    // Every sample a minute late: the blocks before are written again only while the buckets read again lie in them.
    const lateOnes = written.slice(95)
    expect(lateOnes.every((n) => n >= 3 && n <= 6), JSON.stringify(lateOnes)).toBe(true)
    expect(lateOnes.reduce((a, b) => a + b, 0) / lateOnes.length).toBeLessThan(3.5)
  })

  it('an evaluation that fails leaves a hole that the next one fills', async () => {
    const r = await rig((first) => [{ from: first - DAY - 20 * SEC, to: first + HOUR, every: MIN }])
    const good = r.w.evaluate
    for (let i = 0; i < 12; i++) {
      r.w.evaluate = i === 4 || i === 5 || i === 6 ? () => Promise.reject(new Error('execution: a storage component did not answer')) : good
      await r.tick(i)
      expect((await r.rule()).health).toBe(i >= 4 && i <= 6 ? 'err' : 'ok')
    }
    expect(await r.stored()).toEqual(await r.warmed(world.now))
  })

  it('when the engine refuses the read as too large, the same tick asks for the usual buckets, and at last for its own alone', async () => {
    const r = await rig((first) => [{ from: first - DAY - 20 * SEC, to: first + 2 * HOUR, every: MIN }])
    await r.tick(0)
    const good = r.w.evaluate
    let allowed = 10
    const asked: number[] = []
    r.w.evaluate = (q, t) => {
      if (t <= last) mine = 0
      last = t
      if (++mine > allowed) {
        mine = 0
        throw new Error('execution: query exceeded limit max_samples: 2400000 samples, the limit is 2000000')
      }
      return good(q, t)
    }
    let [base, mine, last] = [0, 0, 0]
    const run = async (i: number) => {
      base = r.w.evalCalls.length
      mine = 0
      await r.tick(i)
      asked.push(r.w.evalCalls.length - base)
      return (await r.rule()).health
    }
    // Twenty evaluations were skipped: 23 buckets are asked for and refused at the eleventh, then the usual three.
    expect(await run(21)).toBe('ok')
    expect(await run(22)).toBe('ok')
    allowed = 1
    // Refused at the second, then its own.
    expect(await run(23)).toBe('ok')
    expect(await run(24)).toBe('ok')
    expect(asked).toEqual([14, 3, 3, 1])
  })

  it('an evaluator from before range requests answers the instant: the bucket of the tick, as before', async () => {
    const r = await rig((first) => [{ from: first - DAY - 20 * SEC, to: first + HOUR, every: MIN }])
    r.w.batch = true
    r.w.instantOnly = true
    for (let i = 0; i < 6; i++) await r.tick(i)
    expect((await r.rule()).slo!.status).toBe('ok')
    expect(await r.stored()).toEqual(await r.warmed(world.now))
  })

  it('a warm-up the engine refuses for its step points is read in as many queries as it takes', async () => {
    // 90 pods at 3 days of one-minute buckets, four cells each: over a million points in one query.
    const r = await rig((first) => Array.from({ length: 90 }, (_x, k) => ({ pod: `p${k}`, from: first - 20 * MIN - 20 * SEC, to: first + 5 * MIN, every: MIN })), { slo: { window: '3d' } })
    await r.tick(0)
    const status = (await r.rule()).slo!
    expect(status.warmup).toMatchObject({ status: 'done' })
    const fine = r.w.rangeCalls.filter((c) => c[3] === MIN && !c[0].startsWith('count('))
    expect(fine.length).toBeGreaterThan(1)
    expect(await r.stored()).toEqual(await r.warmed(world.now))
  })

  it('a read that is cut up is held against the budget with the plans of its pieces: over it, nothing is kept and the rule starts cold', async () => {
    // The plan is a constant for each query, so the whole reads fit and four or more pieces do not.
    const r = await rig((first) => Array.from({ length: 90 }, (_x, k) => ({ pod: `p${k}`, from: first - 20 * MIN - 20 * SEC, to: first + 5 * MIN, every: MIN })), { slo: { window: '3d' }, config: { limits: { maxWarmupScanSamples: 5_000 } } })
    r.w.plan = () => ({ scanSamples: 1_300, bytesToRead: 0, seriesEstimate: 2, refusal: null })
    await r.tick(0)
    expect((await r.rule()).slo!.warmup).toMatchObject({ status: 'refused', message: expect.stringMatching(/^over budget: the engine evaluates at most a bounded number of points a query, and in queries of \d+ steps the read would scan \d+ samples/) })
  })

  it('how many queries: a tenth more than the bound asks for, two at least; nothing for another error', () => {
    const e = (reached: number, max: number) => new Error(`execution: query exceeded limit max_step_points: ${reached} step points, the limit is ${max}`)
    expect(piecesFor(e(1_000_001, 1_000_000))).toBe(2)
    expect(piecesFor(e(2_800_000, 1_000_000))).toBe(4)
    expect(piecesFor(new Error('execution: query exceeded limit max_samples: 3 samples, the limit is 2'))).toBeNull()
  })
})

describe('no events to judge', () => {
  it('an SLI that returns nothing: "no_data", never "ok"', async () => {
    const r = await rig(() => [])
    for (let i = 0; i < 3; i++) await r.tick(i)
    expect((await r.rule()).slo).toMatchObject({ status: 'no_data', series: 0, message: expect.stringMatching(/^the SLI returns no series: check the names and labels in it/) })
  })

  it('a source that stops: "no_data" from the fifth silent minute, whatever its last values said', async () => {
    const r = await rig((first) => [{ from: first - DAY - 20 * SEC, to: first + 5 * MIN, every: MIN }])
    const seen: string[] = []
    let message: string | null = null
    for (let i = 0; i < 80; i++) {
      await r.tick(i)
      const { slo } = await r.rule()
      if (seen.at(-1) !== slo!.status) seen.push(slo!.status)
      if (i === 10) message = slo!.message
      expect(slo!.status, `tick ${i}`).toBe(i < 10 ? 'ok' : 'no_data')
    }
    expect(seen).toEqual(['ok', 'no_data'])
    expect(message).toBe('1 of 1 series without events to judge: no events for 5 minutes, where the 1 hour before had some at every evaluation (only samples that arrive within 2 minutes are counted)')
    expect((await r.rule()).slo!.message).toMatch(/no value on record for the last 5 minutes \(|^the SLI returns no series/)
  })

  it('a counter that is still sent but stands still is silent too; one that pauses as it always does is not', async () => {
    // Requests in the first twelve minutes of every twenty; then none at all.
    const working = (first: number) => (ts: number) => (((ts - first + DAY) % (20 * MIN)) < 12 * MIN && ts < first + 62 * MIN ? 60 : 0)
    const r = await rig((first) => [{ from: first - DAY - 20 * SEC, to: first + 3 * HOUR, every: MIN, perMinute: working(first) }])
    const status: string[] = []
    for (let i = 0; i < 90; i++) {
      await r.tick(i)
      status.push((await r.rule()).slo!.status)
    }
    expect(status.slice(0, 70).every((s) => s === 'ok'), 'the pauses of eight minutes it always had').toBe(true)
    const at = status.indexOf('no_data')
    // More than twice eight minutes after its last request.
    expect(at).toBeGreaterThanOrEqual(62 + 14)
    expect(at).toBeLessThanOrEqual(62 + 18)
    expect((await r.rule()).slo!.message).toMatch(/^1 of 1 series without events to judge: no events for \d+ minutes, where the 1 hour before had none for at most 8 minutes \(only samples that arrive within 2 minutes are counted\)$/)
  })

  it('once silent it stays so until an event comes, also when the events before the silence have left the window, and through evictions', async () => {
    const working = (first: number) => (ts: number) => (ts < first + 5 * MIN || ts > first + 75 * MIN ? 60 : 0)
    const r = await rig((first) => [{ from: first - DAY - 20 * SEC, to: first + 2 * HOUR, every: MIN, perMinute: working(first) }])
    const seen: [string, number][] = []
    for (let i = 0; i < 80; i++) {
      await r.tick(i)
      const { status } = (await r.rule()).slo!
      if (seen.at(-1)?.[0] !== status) seen.push([status, i])
      if (i === 57) expect((await r.rule()).slo!.message).toMatch(/^1 of 1 series without events to judge: no events for 52 minutes \(only samples that arrive within 2 minutes are counted\)$/)
      if (i % 7 === 3) await evictDurableObject(r.stub)
    }
    expect(seen).toEqual([['ok', 0], ['no_data', 10], ['ok', 76]])
  })

  it('a pause the record begins with counts as one it made', () => {
    const rule = parsed({ alerts: ALERTS })
    const rt = newSloRt(rule)
    const status: string[] = []
    // Twenty silent minutes, twelve with events, then none.
    for (let i = 0; i < 60; i++) {
      const n = i >= 20 && i < 32 ? 5 : 0
      const ev = evalSlo(rule, rt, [{ metric: { viz_slo_part: 'total' }, value: n, text: String(n) }], T0 + i * MIN, MIN)
      if (!ev.ok) throw new Error(ev.error)
      status.push(ev.status.status)
    }
    expect(status.slice(54)).toEqual(Array(6).fill('ok'))
  })

  it('a job that runs once an hour is not silent between two runs; one that has not run over the longest window is', () => {
    const rule = parsed({ alerts: [{ severity: 'ticket', long_window: '12h', short_window: '1h', burn_rate: 3 }] })
    const rt = newSloRt(rule)
    const seen = new Set<string>()
    const at = (i: number) => T0 + i * MIN
    const run = (i: number, n: number) => {
      const ev = evalSlo(rule, rt, [{ metric: { viz_slo_part: 'total' }, value: n, text: String(n) }], at(i), MIN)
      if (!ev.ok) throw new Error(ev.error)
      return ev.status
    }
    for (let i = 0; i < 26 * 60; i++) {
      const s = run(i, i % 60 === 0 ? 5 : 0)
      if (i >= 12 * 60) seen.add(s.status)
    }
    expect([...seen]).toEqual(['ok'])
    let i = 26 * 60
    while (i < 30 * 60 && run(i, 0).status !== 'no_data') i++
    // Its last run was at 25:00; it has made at least ten in twelve hours, 59 minutes apart.
    expect(i - 25 * 60).toBe(2 * 59 + 1)
  })

  it('a value that is not a number is no data; the buckets before and after it count', () => {
    const rule = parsed({ sli: { error_ratio: 'sum(rate(e[$window])) / sum(rate(r[$window]))' }, alerts: ALERTS })
    const rt = newSloRt(rule)
    const run = (i: number, v: number) => {
      const ev = evalSlo(rule, rt, [{ metric: {}, value: v, text: String(v) }], T0 + i * MIN, MIN)
      if (!ev.ok) throw new Error(ev.error)
      return ev
    }
    for (let i = 0; i < 70; i++) run(i, 0)
    // One minute without a request (0 / 0) in the middle of an outage: four of five buckets are enough.
    expect(run(70, 1).flagged).toHaveLength(1)
    expect(run(71, 1).flagged).toHaveLength(1)
    expect(run(72, NaN).flagged).toHaveLength(1)
    expect(run(73, 1).flagged).toHaveLength(1)
    // Two of five are missing: the short window does not count.
    expect(run(74, NaN)).toMatchObject({ flagged: [], status: { status: 'warming', message: expect.stringMatching(/the 5 minutes window has 60% of its buckets/) } })
    for (let i = 75; i < 78; i++) run(i, NaN)
    expect(run(78, NaN).status).toMatchObject({ status: 'no_data', message: '1 of 1 series without events to judge: no value on record for the last 5 minutes (only samples that arrive within 2 minutes are counted)' })
  })
})

describe('buckets an earlier release did not count', () => {
  /** The state a release before counting leaves: no bucket for any minute whose samples it could not see, and a heartbeat that does not say the buckets are counted. */
  async function uncounted(r: Awaited<ReturnType<typeof rig>>) {
    await runInDurableObject(r.stub, (_i, st) => {
      const [row] = st.storage.sql.exec("SELECT v FROM meta WHERE k = 'cursor' AND tenant = ?", r.tenant).toArray() as { v: string }[]
      const cursor = JSON.parse(row!.v) as Record<string, unknown>
      expect(cursor.sloCounted).toBe(1)
      delete cursor.sloCounted
      st.storage.sql.exec("UPDATE meta SET v = ? WHERE k = 'cursor' AND tenant = ?", JSON.stringify(cursor), r.tenant)
      for (const b of st.storage.sql.exec("SELECT part, block, body FROM slo_state WHERE tenant = ? AND part <> 'head'", r.tenant).toArray() as { part: string; block: number; body: string }[]) {
        const body = JSON.parse(b.body) as { series: { b: (number | null)[]; t: (number | null)[] }[] }
        for (const s of body.series) (s.b = s.b.map(() => null)), (s.t = s.t.map(() => null))
        st.storage.sql.exec('UPDATE slo_state SET body = ? WHERE tenant = ? AND part = ? AND block = ?', JSON.stringify(body), r.tenant, b.part, b.block)
      }
    })
    await evictDurableObject(r.stub)
  }
  const outage = (first: number): Service[] => [{ from: first - DAY - 2 * HOUR - 20 * SEC, to: first + HOUR, every: MIN, bad: (ts) => (ts > first + 2 * MIN ? 1 : 0) }]

  it('are read from history again at the first tick, once; an outage that release could not see pages there', async () => {
    const r = await rig(outage)
    for (let i = 0; i < 6; i++) await r.tick(i)
    await uncounted(r)
    const reads = r.w.rangeCalls.length
    await r.tick(6)
    expect(r.w.rangeCalls.length).toBeGreaterThan(reads)
    expect(await r.page()).toBe('firing')
    expect(await r.stored()).toEqual(await r.warmed(world.now))
    const after = r.w.rangeCalls.length
    await evictDurableObject(r.stub)
    await r.tick(7)
    expect(r.w.rangeCalls.length, 'counted from now on').toBe(after)
  })

  it('stay in use, and alerts with them, while history cannot be read, and for good when it is refused', async () => {
    const r = await rig(outage)
    for (let i = 0; i < 6; i++) await r.tick(i)
    expect(await r.page()).toBe('firing')
    const [firing] = (await r.rule()).alerts
    // Buckets as they are, the mark alone missing: what a release that saw every sample leaves.
    await runInDurableObject(r.stub, (_i, st) => {
      const [row] = st.storage.sql.exec("SELECT v FROM meta WHERE k = 'cursor' AND tenant = ?", r.tenant).toArray() as { v: string }[]
      const { sloCounted, ...cursor } = JSON.parse(row!.v) as Record<string, unknown>
      expect(sloCounted).toBe(1)
      st.storage.sql.exec("UPDATE meta SET v = ? WHERE k = 'cursor' AND tenant = ?", JSON.stringify(cursor), r.tenant)
    })
    await evictDurableObject(r.stub)
    r.w.plan = () => { throw new Error('unavailable: a storage component did not answer; retry') }
    await r.tick(6)
    expect((await r.rule()).slo!.warmup).toMatchObject({ status: 'pending', attempts: 1 })
    expect((await r.rule()).lastEvaluationMs, 'evaluated all the same').toBe(world.now)
    expect((await r.rule()).alerts).toMatchObject([{ state: 'firing', activeAt: firing!.activeAt, firedAt: firing!.firedAt }])
    r.w.plan = () => ({ scanSamples: 50_000_000, bytesToRead: 0, seriesEstimate: 2, refusal: null })
    await r.tick(7)
    expect((await r.rule()).slo!.warmup).toMatchObject({ status: 'refused', message: expect.stringMatching(/the rule goes on with the state it had$/) })
    expect((await r.rule()).slo!.status).toBe('ok')
    expect((await r.rule()).alerts).toMatchObject([{ state: 'firing', activeAt: firing!.activeAt, firedAt: firing!.firedAt }])
    expect(await r.stored()).toEqual(await r.warmed(world.now))
  })

  it('are tried for about an hour, with longer and longer pauses, when the engine cannot be read; and then read as soon as it can', async () => {
    const r = await rig(outage)
    for (let i = 0; i < 6; i++) await r.tick(i)
    await uncounted(r)
    r.w.plan = () => { throw new Error('unavailable: a storage component did not answer; retry') }
    const tried: number[] = []
    let attempts = 0
    for (let i = 6; i < 20; i++) {
      await r.tick(i)
      const w = (await r.rule()).slo!.warmup!
      expect(w.status).toBe('pending')
      if (w.attempts > attempts) tried.push(i - 6)
      attempts = w.attempts
      expect(w.nextAttemptAt!).toBeGreaterThan(world.now)
      if (i === 9) await evictDurableObject(r.stub)
    }
    expect(tried).toEqual([0, 1, 2, 4, 8])
    expect((await r.rule()).slo!.warmup!.message).toMatch(/; the rule goes on with the state it had, and it is tried again after a pause of 8m$/)
    r.w.plan = () => FREE_PLAN
    for (let i = 20; i < 23; i++) await r.tick(i)
    expect((await r.rule()).slo!.warmup).toMatchObject({ status: 'done', attempts: 6 })
    expect(await r.page()).toBe('firing')
    expect(await r.stored()).toEqual(await r.warmed(world.now))
  })

  it('are given up on after nine attempts', async () => {
    const r = await rig(outage)
    for (let i = 0; i < 6; i++) await r.tick(i)
    await uncounted(r)
    r.w.plan = () => { throw new Error('unavailable: a storage component did not answer; retry') }
    let last = 0
    for (let i = 6; i < 90; i++) {
      await r.tick(i)
      if ((await r.rule()).slo!.warmup!.status !== 'pending') break
      last = i - 6
    }
    expect((await r.rule()).slo!.warmup).toMatchObject({ status: 'failed', attempts: MAX_REREAD_ATTEMPTS, message: expect.stringMatching(/the rule goes on with the state it had$/) })
    expect(last).toBeGreaterThanOrEqual(55)
    expect(last).toBeLessThanOrEqual(65)
  })

  it('of a newer release, which this one cannot read, are left alone, and so is what is said of their history', async () => {
    const r = await rig(outage)
    for (let i = 0; i < 3; i++) await r.tick(i)
    await runInDurableObject(r.stub, (_i, st) => void st.storage.sql.exec("UPDATE slo_state SET body = json_set(body, '$.v', 99) WHERE tenant = ? AND part = 'head'", r.tenant))
    await uncounted(r)
    await r.tick(3)
    expect((await r.rule()).slo).toMatchObject({ status: 'state_unreadable', warmup: { status: 'done' } })
  })

  it('a group that arrives from a shard running such a release is read again too; from one that counts, it is not', async () => {
    const r = await rig(outage)
    for (let i = 0; i < 6; i++) await r.tick(i)
    const { bundle } = ok(await r.stub.exportGroup(r.tenant, 'slos/1m'))
    expect(bundle.sloCounted).toBe(1)
    const { sloCounted: _s, ...older } = bundle
    for (const [shard, b, want] of [['1', bundle, 'done'], ['2', older, 'pending']] as const) {
      const target = rulerStub(r.tenant, shard)
      ok(await target.configure(r.tenant, { deadman: false }))
      ok(await target.importGroup(r.tenant, b as typeof bundle))
      expect(ok(await target.rules(r.tenant)).rules[0]!.slo!.warmup!.status, `shard ${shard}`).toBe(want)
    }
  })
})
