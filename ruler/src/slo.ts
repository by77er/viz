/**
 * SLO burn-rate rules (contract version 4, `contracts/rules.ts` "SLO burn-rate rules"): parsing
 * and defaults, the bucket rings an SLO keeps per series, one evaluation, and the stored form.
 * Pure: no storage, no I/O, no clock. `ruler.ts` owns the transaction and the schedule.
 *
 * One tick of one SLO rule:
 *
 *   ONE expression (good or bad, and total, over the last interval; `SLO_PART_LABEL` tells
 *   them apart; `sli.ts` says how it counts) ──► per series, one bucket (bad events, all events)
 *   into a ring that holds the longest alert window, and into a coarser ring that holds the
 *   compliance window; and the last few buckets again, for samples that came late
 *        ──► window sums ──► `evaluateWindows` from `anomaly/` (the SRE Workbook's
 *            multi-window rule: both windows strictly above the burn rate)
 *        ──► per series and severity, a flagged series with the sentence and its numbers
 *        ──► `evalAlertingRule`, the alert state machine every alerting rule uses
 *
 * The arithmetic, the default alerts and the first half of the sentence are the library's
 * (`evaluateWindows`, `explainRule`, `SRE_WORKBOOK_RULES`), imported, not copied. The rings are
 * the ruler's: the library's incremental detector keeps one ring in a JSON state that it copies
 * on every point, which is too heavy for state written every tick and for backtests (README,
 * "SLO rules"). Window sums are computed in a fixed order from the ring's contents alone (whole
 * blocks of `FINE_BLOCK` buckets from a cache, the ends bucket by bucket), so the same buckets
 * give the same sums whichever way they arrived: live, after an eviction, in a warm-up or in a
 * backtest.
 */
import { duration, evaluateWindows, explainRule, fmt, SRE_WORKBOOK_RULES, type BurnRule, type RuleResult, type WindowAggregate } from '../../anomaly/src/index.ts'
import {
  SLO_ANNOTATION,
  SLO_DETAIL_ANNOTATION,
  SLO_PART_LABEL,
  type CostClass,
  type RulerConfig,
  type SloBurnAlert,
  type SloDetail,
  type SloHistory,
  type SloRuleStatus,
  type SloRuleV2,
  type SloSeverity,
  type SloSli,
  type SloSpec,
  type ValidationError,
} from '../contracts-proposal/rules.v2'
import type { ParseContext } from './anomaly'
import { classify, PromqlTextError, type ClassifyConfig } from './classify'
import { bucketText, cellOf, extrapolated, lookbackOf, plainText, WINDOW_TOKEN } from './sli'
import type { Series } from './statemachine'
import { labelsBytes, longestOf, MAX_SLO_LABELS_BYTES } from './sizes'
import { byteLength, fingerprint, formatDuration, parseDuration, type Labels } from './util'

// ───────────────────────────── constants ─────────────────────────────

const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE

export { WINDOW_TOKEN } from './sli'
export const SLO_DEFAULTS = { windowMs: 30 * DAY, minEvents: 0, minCoverage: 0.9, maxSeries: 10 } as const
export const SLO_LIMIT_DEFAULTS = { maxSloSeriesPerRule: 100 } as const
/** The compliance window is kept in at most about this many coarse buckets (30 days: 1 h each). */
export const BUDGET_BUCKETS = 720
/** Buckets per stored row of the fine ring (1 h at a 1-minute interval) and of the coarse ring (1 day at 1 h). */
export const FINE_BLOCK = 60
export const COARSE_BLOCK = 24
/** The library's `MAX_RING`: the most buckets the longest window may need. */
export const MAX_SLO_RING = 100_000
export const MAX_SLO_ALERTS = 8
/** Samples may come this long after the bucket they belong to has ended and still be counted in it. */
export const LATE_MS = 2 * MINUTE
/** The most buckets one tick reads again: after evaluations that were skipped, or while samples come later than `LATE_MS`. */
export const MAX_REREAD = 60
/** A bucket this wide is read as PromQL's `increase` gives it: what is lost at its ends is under a sample in ten. */
export const PLAIN_BUCKET_MS = 10 * MINUTE
/** After a read the engine refused, this many are answered before a longer one is asked for again; twice as many each time that is refused too. */
export const WIDEN_AFTER = 5
export const WIDEN_MOST = 60
/** Buckets with events a series must have on record before a pause can be called longer than it ever made. */
const PAUSE_EVIDENCE = 10
/** The stored row format (`slo_state.body`), pinned by `test/golden/formats/store.slo-state.v1.json`. */
export const SLO_STATE_VERSION = 1

const SEVERITIES: SloSeverity[] = ['page', 'ticket']
const FIELDS = ['objective', 'window', 'sli', 'alerts', 'min_events', 'min_coverage', 'max_series', 'given']
const ALERT_FIELDS = ['severity', 'long_window', 'short_window', 'burn_rate']

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

export function sloLimits(cfg: Pick<RulerConfig, 'limits'>): { maxSloSeriesPerRule: number } {
  return { maxSloSeriesPerRule: cfg.limits.maxSloSeriesPerRule ?? SLO_LIMIT_DEFAULTS.maxSloSeriesPerRule }
}

/** The SRE Workbook's alerts as the library defines them (`SRE_WORKBOOK_RULES`), in the contract's shape. */
export const DEFAULT_SLO_ALERTS: SloBurnAlert[] = SRE_WORKBOOK_RULES.map((r) => ({ severity: r.severity, longMs: r.longMs, shortMs: r.shortMs, burnRate: r.burnRate }))

// ───────────────────────────── shape of the state ─────────────────────────────

/** Buckets of one series in the fine ring: one per interval. */
export const fineSlots = (alerts: SloBurnAlert[], intervalMs: number): number[] => {
  const set = new Set<number>()
  for (const a of alerts) for (const ms of [a.longMs, a.shortMs]) set.add(Math.max(1, Math.round(ms / intervalMs)))
  return [...set].sort((a, b) => a - b)
}

/** The ring sizes and the coarse bucket width of a rule at an interval. */
export function sloGeometry(spec: Pick<SloSpec, 'alerts' | 'windowMs'>, intervalMs: number): { fineSize: number; coarseMs: number; coarseBuckets: number; coarseSize: number; windows: number[] } {
  const windows = fineSlots(spec.alerts, intervalMs)
  const longest = windows[windows.length - 1] ?? 1
  const fineSize = Math.ceil(longest / FINE_BLOCK) * FINE_BLOCK
  const coarseMs = intervalMs * Math.max(1, Math.ceil(spec.windowMs / BUDGET_BUCKETS / intervalMs))
  const coarseBuckets = Math.max(1, Math.ceil(spec.windowMs / coarseMs))
  const coarseSize = Math.ceil(coarseBuckets / COARSE_BLOCK) * COARSE_BLOCK
  return { fineSize, coarseMs, coarseBuckets, coarseSize, windows }
}

/** Rough stored size of one series' state (both rings as JSON, plus labels and the last outcome). */
export function estimateSloStateBytes(spec: Pick<SloSpec, 'alerts' | 'windowMs'>, intervalMs: number): number {
  const g = sloGeometry(spec, intervalMs)
  return 1500 + 30 * (g.fineSize + g.coarseSize)
}

// ───────────────────────────── parsing ─────────────────────────────

/** Both parts of the SLI in one expression, told apart by `SLO_PART_LABEL`; `put` writes a part's text for its bucket. */
function joined(sli: SloSli, put: (expr: string) => string): string {
  const w = (e: string | null) => put(e ?? '')
  const part = (e: string | null, name: string) => `label_replace(${w(e)}, "${SLO_PART_LABEL}", "${name}", "", "")`
  switch (sli.kind) {
    case 'error_ratio':
      return w(sli.errorRatio)
    case 'good_total':
      return `${part(sli.total, 'total')} or ${part(sli.good, 'good')}`
    case 'bad_total':
      return `${part(sli.total, 'total')} or ${part(sli.bad, 'bad')}`
  }
}

/**
 * The expression a rule is STORED with (`store.slo-rule` v1): its SLI over one interval, as the author wrote it.
 * It names what the rule reads. What a tick evaluates, and what the API shows, is `tickExpr`.
 */
export function storedExpr(sli: SloSli, intervalMs: number): string {
  return joined(sli, (e) => e.split(WINDOW_TOKEN).join(formatDuration(intervalMs)))
}

/** What is evaluated for buckets `bucketMs` wide at `timeMs`, or at any whole number of buckets from it: the SLI with its counters counted (`sli.ts`). Without a time, the text people are shown. */
export function tickExpr(sli: SloSli, bucketMs: number, timeMs = 0): string {
  return joined(sli, (e) => bucketText(e, bucketMs, residue(timeMs, cellOf(bucketMs))))
}

/** What is read for the compliance window's buckets, `bucketMs` wide, ending at `timeMs` and whole numbers of buckets from it. */
export function coarseExprOf(sli: SloSli, bucketMs: number, timeMs = 0): string {
  return bucketMs >= PLAIN_BUCKET_MS ? joined(sli, (e) => plainText(e, bucketMs)) : tickExpr(sli, bucketMs, timeMs)
}

/** The SLI expressions of a rule-file `slo` block that is shaped right, with their paths, for save-time validation. */
export function sliExpressions(v: unknown): { field: string; text: string }[] {
  if (!isObject(v) || !isObject(v.sli)) return []
  const out: { field: string; text: string }[] = []
  for (const k of ['good', 'bad', 'total', 'error_ratio']) {
    const t = v.sli[k]
    if (typeof t === 'string' && t.trim() !== '') out.push({ field: `slo.sli.${k}`, text: t.split(WINDOW_TOKEN).join('1m') })
  }
  return out
}

/** What identifies an SLO rule's state: anything that changes how buckets are judged is a new rule. */
export function sloKeyText(spec: Pick<SloSpec, 'objective' | 'windowMs' | 'sli' | 'alerts' | 'minEvents' | 'minCoverage'>): string {
  return JSON.stringify({ o: spec.objective, w: spec.windowMs, s: spec.sli, a: spec.alerts.map((a) => [a.severity, a.longMs, a.shortMs, a.burnRate]), e: spec.minEvents, c: spec.minCoverage })
}

const classOf = (ms: number, cfg: Pick<RulerConfig, 'hotWindowMs' | 'recentWindowMs'>): CostClass => (ms <= cfg.hotWindowMs ? 'tail' : ms <= cfg.recentWindowMs ? 'recent' : 'rollup')

/** Buckets before its own that a tick reads again when nothing was skipped and nothing came later than `LATE_MS`. */
export const rereadBase = (intervalMs: number): number => Math.ceil(LATE_MS / intervalMs)

export function sloHistory(spec: Pick<SloSpec, 'alerts' | 'windowMs'>, intervalMs: number, tickClass: CostClass, cfg: Pick<RulerConfig, 'hotWindowMs' | 'recentWindowMs'>, reads = `one ${formatDuration(intervalMs)} bucket`): SloHistory {
  const g = sloGeometry(spec, intervalMs)
  const lookbackMs = g.fineSize * intervalMs
  const coldStart = classOf(Math.max(lookbackMs, spec.windowMs), cfg)
  return {
    tick: tickClass,
    coldStart,
    lookbackMs,
    bucketMs: intervalMs,
    budgetLookbackMs: g.coarseBuckets * g.coarseMs,
    budgetBucketMs: g.coarseMs,
    reason:
      `Reads ${reads} per tick (${tickClass}); the alert windows are kept as ${g.fineSize} buckets of ${formatDuration(intervalMs)} ` +
      `and the ${formatDuration(spec.windowMs)} compliance window as ${g.coarseBuckets} buckets of ${formatDuration(g.coarseMs)}; ` +
      `warming a new rule reads ${formatDuration(lookbackMs)} at ${formatDuration(intervalMs)} and ${formatDuration(g.coarseBuckets * g.coarseMs)} at ${formatDuration(g.coarseMs)} (${coldStart}).`,
  }
}

/**
 * A stored rule as the API shows it: with the expression a tick evaluates and what that reads, both derived
 * from the SLI. The stored form keeps the texts it was released with (`store.slo-rule` v1).
 */
export function shownSloRule(rule: SloRuleV2, intervalMs: number, cfg: ClassifyConfig): SloRuleV2 {
  const expr = tickExpr(rule.slo.sli, intervalMs)
  const tick = classify(expr, cfg)
  // The buckets read again reach further back than the last one does.
  const windowMs = tick.windowMs + rereadBase(intervalMs) * intervalMs
  const cls = tick.class === 'rollup' ? 'rollup' : classOf(windowMs, cfg)
  const history = sloHistory(rule.slo, intervalMs, cls, cfg, `the last ${rereadBase(intervalMs) + 1} buckets of ${formatDuration(intervalMs)}, and samples up to ${formatDuration(lookbackOf(intervalMs))} before them,`)
  return { ...rule, expr, slo: { ...rule.slo, history }, cost: { class: cls, windowMs, reason: `reads back ${windowMs} ms; ${history.reason}` } }
}

/**
 * The `slo` block of a rule-file entry, at `path`. Returns the normalized spec and the per-tick
 * expression, or null after reporting what is wrong. `labels` are the rule's labels.
 */
export function parseSloSpec(c: ParseContext, v: unknown, path: string, intervalMs: number, labels: Labels, cfg: RulerConfig, severityPath = `${path.replace(/\.slo$/, '')}.labels.severity`): { spec: SloSpec; expr: string; tickCost: ReturnType<typeof classify> } | null {
  const errors: ValidationError[] = []
  const err = (p: string, message: string, fix: string) => errors.push({ path: p, message, fix })
  if (!isObject(v)) {
    c.err(path, 'slo must be an object', 'Give { "objective": 0.999, "sli": { "bad": "...", "total": "..." } }.')
    return null
  }
  for (const k of Object.keys(v)) if (!FIELDS.includes(k)) err(`${path}.${k}`, `unknown field "${k}"`, `An slo block has: ${FIELDS.filter((f) => f !== 'given').join(', ')}.`)
  // The fields the author gave. A file the ruler exported writes every field out and says in `given` which were chosen.
  let given: string[] = FIELDS.filter((f) => f !== 'given' && v[f] !== undefined)

  // objective
  let objective = 0
  if (typeof v.objective !== 'number' || !Number.isFinite(v.objective) || !(v.objective > 0 && v.objective < 1)) {
    const o = v.objective
    const pct = typeof o === 'number' && o >= 1 && o < 100
    err(`${path}.objective`, 'objective must be a fraction between 0 and 1 (exclusive)', pct ? `Write ${o}% as ${Number(((o as number) / 100).toPrecision(12))}.` : 'Give the target fraction of good events, e.g. 0.999.')
  } else objective = v.objective

  // compliance window
  let windowMs: number = SLO_DEFAULTS.windowMs
  if (v.window !== undefined) {
    const ms = typeof v.window === 'string' ? parseDuration(v.window) : null
    if (ms === null || ms <= 0) err(`${path}.window`, 'window must be a duration, e.g. "30d"', 'Give the compliance window: "28d" or "30d" are usual.')
    else windowMs = ms
  }
  if (windowMs < 2 * intervalMs) err(`${path}.window`, `the window ${formatDuration(windowMs)} is shorter than two evaluations at ${formatDuration(intervalMs)}`, 'Lengthen the window or shorten the group interval.')

  // SLI
  let sli: SloSli | null = null
  if (!isObject(v.sli)) err(`${path}.sli`, 'sli is required', 'Give { "bad": "...", "total": "..." }, { "good": "...", "total": "..." } or { "error_ratio": "..." }, each with $window, e.g. sum(increase(http_requests_total{code=~"5.."}[$window])).')
  else {
    const s = v.sli
    for (const k of Object.keys(s)) if (!['good', 'bad', 'total', 'error_ratio'].includes(k)) err(`${path}.sli.${k}`, `unknown field "${k}"`, 'An sli has good and total, bad and total, or error_ratio.')
    const kind = s.error_ratio !== undefined ? 'error_ratio' : s.good !== undefined ? 'good_total' : s.bad !== undefined ? 'bad_total' : null
    const want = kind === 'error_ratio' ? ['error_ratio'] : kind === 'good_total' ? ['good', 'total'] : kind === 'bad_total' ? ['bad', 'total'] : []
    if (kind === null) err(`${path}.sli`, 'sli needs good and total, bad and total, or error_ratio', 'Prefer bad and total: a missing bad series then means no errors.')
    const present = ['good', 'bad', 'total', 'error_ratio'].filter((k) => s[k] !== undefined)
    if (kind !== null && (present.length !== want.length || !want.every((k) => present.includes(k)))) {
      err(`${path}.sli`, `give exactly ${want.join(' and ')} (found ${present.join(', ')})`, 'Use one form: { good, total }, { bad, total } or { error_ratio }.')
    }
    for (const k of want) {
      const t = s[k]
      const p = `${path}.sli.${k}`
      if (typeof t !== 'string' || t.trim() === '') {
        err(p, `${k} must be a PromQL expression`, 'Write it with $window, e.g. sum(increase(http_requests_total[$window])).')
        continue
      }
      if (byteLength(t) > 16_384) err(p, `${k} is longer than 16384 bytes`, 'Shorten the expression.')
      if (!t.includes(WINDOW_TOKEN)) err(p, `${k} must read one bucket: write its range as [${WINDOW_TOKEN}]`, `The ruler replaces ${WINDOW_TOKEN} with the group interval each tick, e.g. sum(increase(http_requests_total[${WINDOW_TOKEN}])).`)
      if (t.includes(SLO_PART_LABEL)) err(p, `${SLO_PART_LABEL} is reserved`, 'Remove the label from the expression.')
      try {
        classify(t.split(WINDOW_TOKEN).join(formatDuration(intervalMs)), { hotWindowMs: cfg.hotWindowMs, recentWindowMs: cfg.recentWindowMs, lookbackMs: cfg.lookbackMs })
      } catch (e) {
        if (e instanceof PromqlTextError) err(p, e.message, e.fix)
        else throw e
      }
      const two = extrapolated(t)
      if (two.length > 0) {
        const fns = two.map((f) => `${f}()`).join(' and ')
        c.warn(p, `${fns} here ${two.length === 1 ? 'needs' : 'need'} two samples in every bucket of ${formatDuration(intervalMs)}: with a sample every ${formatDuration(intervalMs)} or less often there is nothing to judge`, `Count events with increase(<metric>{…}[${WINDOW_TOKEN}]) or rate(<metric>{…}[${WINDOW_TOKEN}]), which are counted whatever the scrape interval, or keep the interval at several times the scrape interval.`)
      }
      if (k === 'error_ratio') {
        c.warn(p, `an error_ratio has no value for a bucket of ${formatDuration(intervalMs)} without events, and an alert is judged only while min_coverage (${fmt(100 * SLO_DEFAULTS.minCoverage)}% by default) of its buckets have one: with a sample about every ${formatDuration(intervalMs)} or less often, or with little traffic, it can stay silent through an outage`, `Give "bad" and "total" instead of "error_ratio", e.g. { "bad": "sum(increase(<metric>{code=~\"5..\"}[${WINDOW_TOKEN}]))", "total": "sum(increase(<metric>[${WINDOW_TOKEN}]))" }: they are counted whatever the scrape interval.`)
      }
    }
    if (kind !== null && errors.length === 0) {
      const str = (k: string) => (typeof s[k] === 'string' ? (s[k] as string) : null)
      sli = { kind, good: kind === 'good_total' ? str('good') : null, bad: kind === 'bad_total' ? str('bad') : null, total: kind === 'error_ratio' ? null : str('total'), errorRatio: kind === 'error_ratio' ? str('error_ratio') : null }
    }
  }

  // alerts
  let alerts: SloBurnAlert[] = DEFAULT_SLO_ALERTS.map((a) => ({ ...a }))
  if (v.alerts !== undefined) {
    if (!Array.isArray(v.alerts) || v.alerts.length === 0 || v.alerts.length > MAX_SLO_ALERTS) err(`${path}.alerts`, `alerts must be a list of 1 to ${MAX_SLO_ALERTS} burn-rate alerts`, 'Leave it out for the SRE Workbook\'s four.')
    else {
      alerts = []
      v.alerts.forEach((a: unknown, i: number) => {
        const p = `${path}.alerts[${i}]`
        if (!isObject(a)) return err(p, 'an alert is { severity, long_window, short_window, burn_rate }', 'e.g. { "severity": "page", "long_window": "1h", "short_window": "5m", "burn_rate": 14.4 }.')
        for (const k of Object.keys(a)) if (!ALERT_FIELDS.includes(k)) err(`${p}.${k}`, `unknown field "${k}"`, `An alert has: ${ALERT_FIELDS.join(', ')}.`)
        const severity = a.severity
        if (typeof severity !== 'string' || !SEVERITIES.includes(severity as SloSeverity)) err(`${p}.severity`, 'severity must be page or ticket', 'Page for fast burns, ticket for slow ones.')
        const longMs = typeof a.long_window === 'string' ? parseDuration(a.long_window) : null
        const shortMs = typeof a.short_window === 'string' ? parseDuration(a.short_window) : null
        if (longMs === null || longMs <= 0) err(`${p}.long_window`, 'long_window must be a duration', 'e.g. "1h".')
        if (shortMs === null || shortMs <= 0) err(`${p}.short_window`, 'short_window must be a duration', 'e.g. "5m" (the workbook uses 1/12 of the long window).')
        const burn = a.burn_rate
        if (typeof burn !== 'number' || !Number.isFinite(burn) || burn <= 0) err(`${p}.burn_rate`, 'burn_rate must be a positive number', 'e.g. 14.4: the rate that spends 2% of a 30-day budget in an hour.')
        if (longMs !== null && shortMs !== null && longMs > 0 && shortMs > 0) {
          if (shortMs >= longMs) err(`${p}.short_window`, 'short_window must be shorter than long_window', 'The workbook uses 1/12 of the long window.')
          if (shortMs < intervalMs) err(`${p}.short_window`, `short_window ${formatDuration(shortMs)} is shorter than the interval ${formatDuration(intervalMs)}`, 'Lengthen the window or shorten the group interval.')
          if (longMs > windowMs) err(`${p}.long_window`, `long_window ${formatDuration(longMs)} is longer than the compliance window ${formatDuration(windowMs)}`, 'Shorten the alert window.')
        }
        if (typeof severity === 'string' && SEVERITIES.includes(severity as SloSeverity) && longMs && shortMs && typeof burn === 'number' && burn > 0) {
          alerts.push({ severity: severity as SloSeverity, longMs, shortMs, burnRate: burn })
        }
      })
    }
  }
  for (const [i, a] of alerts.entries()) {
    const p = v.alerts === undefined ? `${path}.alerts` : `${path}.alerts[${i}]`
    if (a.longMs % intervalMs !== 0 || a.shortMs % intervalMs !== 0) {
      c.warn(p, `the ${formatDuration(a.longMs)} / ${formatDuration(a.shortMs)} windows are not whole numbers of ${formatDuration(intervalMs)} buckets; each is rounded to the nearest`, 'Use an interval that divides both windows.')
    }
    if (objective > 0 && a.burnRate * (1 - objective) >= 1) {
      c.warn(p, `at objective ${objective}, a burn rate of ${a.burnRate}× needs an error ratio above ${fmt(a.burnRate * (1 - objective))}, which cannot happen: this alert never fires`, 'Lower the burn rate, or raise the objective.')
    }
  }

  const num = (k: string, def: number, lo: number, hi: number, fix: string): number => {
    const x = v[k]
    if (x === undefined) return def
    if (typeof x !== 'number' || !Number.isFinite(x) || x < lo || x > hi) {
      err(`${path}.${k}`, `${k} must be a number from ${lo} to ${hi}`, fix)
      return def
    }
    return x
  }
  const minEvents = num('min_events', SLO_DEFAULTS.minEvents, 0, Number.MAX_SAFE_INTEGER, 'Give the events a long window must hold before its alert may fire, e.g. 100 for a low-traffic service.')
  const minCoverage = num('min_coverage', SLO_DEFAULTS.minCoverage, 0, 1, 'Give a fraction, e.g. 0.9: a window counts once 90% of its buckets have data.')
  const limits = sloLimits(cfg)
  let maxSeries: number = SLO_DEFAULTS.maxSeries
  if (v.max_series !== undefined) {
    if (typeof v.max_series !== 'number' || !Number.isInteger(v.max_series) || v.max_series < 1) err(`${path}.max_series`, 'max_series must be a whole number of at least 1', `Use at most ${limits.maxSloSeriesPerRule}.`)
    else if (v.max_series > limits.maxSloSeriesPerRule) err(`${path}.max_series`, `max_series ${v.max_series} is above this ruler's limit of ${limits.maxSloSeriesPerRule}`, 'Aggregate the SLI (sum by fewer labels), or split it over several rules.')
    else maxSeries = v.max_series
  }
  if (v.given !== undefined) {
    if (!Array.isArray(v.given) || v.given.some((g) => typeof g !== 'string' || !FIELDS.includes(g))) err(`${path}.given`, 'given must list slo fields', 'Leave it out; the ruler writes it.')
    else given = [...new Set(v.given as string[])]
  }
  given.sort()
  // `severityPath`: where the label was written (the rule's labels, or its group's).
  if (labels.severity !== undefined) err(severityPath, 'an SLO rule sets severity itself: page or ticket, from the burn-rate alert that fires', 'Remove the severity label; route on severity="page" and severity="ticket".')

  const g = errors.length === 0 && sli !== null ? sloGeometry({ alerts, windowMs }, intervalMs) : null
  if (g && g.windows[g.windows.length - 1]! > MAX_SLO_RING) {
    err(`${path}.alerts`, `the longest window needs ${g.windows[g.windows.length - 1]} buckets at a ${formatDuration(intervalMs)} interval; at most ${MAX_SLO_RING}`, 'Use a longer group interval for long windows.')
  }
  if (errors.length > 0 || sli === null || g === null) {
    for (const e of errors) c.err(e.path, e.message, e.fix)
    return null
  }
  const expr = storedExpr(sli, intervalMs)
  const tickCost = classify(expr, { hotWindowMs: cfg.hotWindowMs, recentWindowMs: cfg.recentWindowMs, lookbackMs: cfg.lookbackMs })
  const history = sloHistory({ alerts, windowMs }, intervalMs, tickCost.class, cfg)
  const spec: SloSpec = { objective, windowMs, sli, alerts, minEvents, minCoverage, maxSeries, given, history, stateBytesPerSeries: estimateSloStateBytes({ alerts, windowMs }, intervalMs) }
  return { spec, expr, tickCost }
}

// ───────────────────────────── the ring ─────────────────────────────

/**
 * Buckets of one series: slot s (an absolute bucket number) at index s mod size, NaN = missing.
 * `size` is a multiple of `block`, so the slots of one absolute block share one block position,
 * whose sums are cached until a bucket in it changes.
 */
export class Ring {
  readonly bad: Float64Array
  readonly tot: Float64Array
  private readonly cBad: Float64Array
  private readonly cTot: Float64Array
  private readonly cN: Int32Array
  private readonly cOk: Uint8Array

  constructor(readonly size: number, readonly block: number, from?: Ring) {
    const blocks = size / block
    this.bad = from ? from.bad.slice() : new Float64Array(size).fill(NaN)
    this.tot = from ? from.tot.slice() : new Float64Array(size).fill(NaN)
    this.cBad = from ? from.cBad.slice() : new Float64Array(blocks)
    this.cTot = from ? from.cTot.slice() : new Float64Array(blocks)
    this.cN = from ? from.cN.slice() : new Int32Array(blocks)
    this.cOk = from ? from.cOk.slice() : new Uint8Array(blocks)
  }

  clone(): Ring {
    return new Ring(this.size, this.block, this)
  }

  private idx(slot: number): number {
    return ((slot % this.size) + this.size) % this.size
  }

  set(slot: number, b: number, t: number): void {
    const i = this.idx(slot)
    this.bad[i] = b
    this.tot[i] = t
    this.cOk[Math.floor(i / this.block)] = 0
  }

  /** Add to a bucket (NaN + x = x): the coarse ring accumulates fine buckets. */
  add(slot: number, b: number, t: number): void {
    const i = this.idx(slot)
    const cb = this.bad[i]!
    if (cb === cb) {
      this.bad[i] = cb + b
      this.tot[i] = this.tot[i]! + t
    } else {
      this.bad[i] = b
      this.tot[i] = t
    }
    this.cOk[Math.floor(i / this.block)] = 0
  }

  /** Correct a bucket that holds something by a difference; one that holds nothing stays missing. */
  change(slot: number, b: number, t: number): void {
    const i = this.idx(slot)
    const cb = this.bad[i]!
    if (cb !== cb) return
    this.bad[i] = Math.max(0, cb + b)
    this.tot[i] = Math.max(0, this.tot[i]! + t)
    this.cOk[Math.floor(i / this.block)] = 0
  }

  get(slot: number): [number, number] {
    const i = this.idx(slot)
    return [this.bad[i]!, this.tot[i]!]
  }

  /** The ring moves from holding (prev - size, prev] to (to - size, to]: the slots in between become missing. */
  advance(prev: number | null, to: number): void {
    if (prev === null || to - prev >= this.size) {
      this.bad.fill(NaN)
      this.tot.fill(NaN)
      this.cOk.fill(0)
      return
    }
    for (let s = prev + 1; s <= to; s++) this.set(s, NaN, NaN)
  }

  private blockSums(pos: number): void {
    if (this.cOk[pos]) return
    let sb = 0
    let st = 0
    let n = 0
    for (let i = pos * this.block, end = i + this.block; i < end; i++) {
      const b = this.bad[i]!
      if (b === b) {
        sb += b
        st += this.tot[i]!
        n++
      }
    }
    this.cBad[pos] = sb
    this.cTot[pos] = st
    this.cN[pos] = n
    this.cOk[pos] = 1
  }

  /**
   * Sums of the present buckets in (s - w, s] for each w of `windows` (ascending, at most `size`),
   * walking back from s: single buckets up to a block boundary, whole blocks from the cache while
   * they lie inside the window, single buckets again at its far end. The order depends only on s
   * and `windows`, so equal contents give equal sums.
   */
  windowSums(s: number, windows: number[]): { bad: number; tot: number; present: number }[] {
    const out: { bad: number; tot: number; present: number }[] = []
    let sb = 0
    let st = 0
    let n = 0
    let q = s
    for (const w of windows) {
      const lo = s - w + 1
      while (q >= lo) {
        const i = this.idx(q)
        if (i % this.block === this.block - 1 && q - this.block + 1 >= lo) {
          const pos = Math.floor(i / this.block)
          this.blockSums(pos)
          sb += this.cBad[pos]!
          st += this.cTot[pos]!
          n += this.cN[pos]!
          q -= this.block
        } else {
          const b = this.bad[i]!
          if (b === b) {
            sb += b
            st += this.tot[i]!
            n++
          }
          q--
        }
      }
      out.push({ bad: sb, tot: st, present: n })
    }
    return out
  }
}

// ───────────────────────────── one evaluation ─────────────────────────────

/** What a flagged severity carried at the last evaluation: replayed as it was. */
export interface SloFlag {
  value: number
  text: string
  detail: SloDetail
}

export interface SloSeriesState {
  labels: Labels
  fine: Ring
  coarse: Ring
  last: { page: SloFlag | null; ticket: SloFlag | null; warming: string | null } | null
  /** Last query time at which the SLI returned the series; null until it has been evaluated once. */
  seenAt: number | null
  /** The slot of its last event (or just before the record) when it was found silent; null while it is not. */
  silentAt: number | null
}

export interface SloRt {
  /** Query times are origin + slot × interval. Set at the first evaluation. */
  origin: number | null
  lastSlot: number | null
  lastCoarse: number | null
  lastTs: number | null
  /** Start of the earliest bucket on record (a coarse read's first bucket, or the first tick's): bounds what the budget figure covers. */
  firstTs: number | null
  series: Map<string, SloSeriesState>
  /** Buckets before its own the next tick reads again, while samples come later than `LATE_MS` or after shorter reads; 0 = the usual number. */
  reread: number
  /** How much less than it wants the rule reads, since the engine refused a read as over one of its limits: 0 = all, 1 = the usual buckets, 2 = its own only. */
  narrow: number
  /** While `narrow`: answers still to come before a longer read is tried, how many that takes, and whether the last step was such a try. */
  widen: { left: number; wait: number; tried: boolean }
  status: SloRuleStatus
  pruned: number
  /** The stored rows are in a format this release does not read: refused, kept as they are. */
  unreadable: string | null
  rawRows: SloRow[] | null
  /** Bytes of the rows as last written or read. */
  stateBytes: number
}

export function emptySloStatus(maxSeries: number): SloRuleStatus {
  return { status: 'unknown', message: null, series: 0, maxSeries, burning: { page: 0, ticket: 0 }, warming: 0, budgetRemaining: null, budgetCoveredMs: 0, stateSeries: 0, stateBytes: 0, pruned: 0 }
}

export function newSloRt(rule: SloRuleV2): SloRt {
  return { origin: null, lastSlot: null, lastCoarse: null, lastTs: null, firstTs: null, series: new Map(), reread: 0, narrow: 0, widen: { left: 0, wait: 0, tried: false }, status: emptySloStatus(rule.slo.maxSeries), pruned: 0, unreadable: null, rawRows: null, stateBytes: 0 }
}

/** A working copy for one tick: the committed state is untouched until the tick commits. */
export function cloneSloRt(rt: SloRt): SloRt {
  const series = new Map<string, SloSeriesState>()
  for (const [k, s] of rt.series) series.set(k, { labels: s.labels, fine: s.fine.clone(), coarse: s.coarse.clone(), last: s.last, seenAt: s.seenAt, silentAt: s.silentAt })
  return { ...rt, series, status: { ...rt.status }, widen: { ...rt.widen } }
}

export type SloEval =
  | {
      ok: true
      flagged: (Series & { annotations: Record<string, string> })[]
      /** Every series the SLI returned: what "no data" is decided on. */
      present: Series[]
      status: SloRuleStatus
      /** False only for a replayed tick. */
      changed: boolean
      /** Stored blocks with a bucket this evaluation filled or corrected, besides the current ones. */
      blocks: SloBlocks
    }
  | { ok: false; status: SloRuleStatus; error: string }

/** Block numbers of the two rings (`SloRow.block`). */
export interface SloBlocks {
  fine: Set<number>
  coarse: Set<number>
}

/** An evaluation time before a tick's own, and what the SLI answers now for the bucket that ended then. */
export interface SloStep {
  ts: number
  series: Series[]
}

/** What a tick asks the evaluator for. */
export interface SloRequest {
  promql: string
  timeMs: number
  range?: { startMs: number; stepMs: number }
}

/** `t` modulo `m`, never negative: the offset of a time on a grid of width `m`. */
export const residue = (t: number, m: number) => ((t % m) + m) % m

/** A series with empty rings, never evaluated (`seenAt` null). */
export function newSeries(labels: Labels, g: ReturnType<typeof sloGeometry>): SloSeriesState {
  return { labels, fine: new Ring(g.fineSize, FINE_BLOCK), coarse: new Ring(g.coarseSize, COARSE_BLOCK), last: null, seenAt: null, silentAt: null }
}

/** One series' parts at one evaluation: the bucket (bad, total), NaN when missing. */
type Parts = { labels: Labels; bad: number; tot: number }

/**
 * Pair the parts of the per-tick expression's result into one bucket per series. Refuses (with a
 * message) results whose parts do not pair up: a good or bad series with no total series (the two
 * expressions aggregate by different labels), or two series with the same labels.
 */
export function bucketsOf(rule: SloRuleV2, series: Series[]): { ok: true; buckets: Map<string, Parts> } | { ok: false; error: string } {
  const kind = rule.slo.sli.kind
  const parts = new Map<string, { labels: Labels; total?: number; part?: number }>()
  for (const s of series) {
    const { [SLO_PART_LABEL]: part, __name__: _n, ...labels } = s.metric
    const key = fingerprint(labels)
    const e = parts.get(key) ?? { labels }
    if (kind === 'error_ratio') {
      if (part !== undefined) return { ok: false, error: `invalid_result: the error ratio returned a series labelled ${SLO_PART_LABEL}` }
      if (e.part !== undefined) return { ok: false, error: 'invalid_result: the error ratio returned two series with the same labels' }
      e.part = s.value
      e.total = 1
    } else if (part === 'total') {
      if (e.total !== undefined) return { ok: false, error: 'invalid_result: the total expression returned two series with the same labels' }
      e.total = s.value
    } else if ((kind === 'good_total' && part === 'good') || (kind === 'bad_total' && part === 'bad')) {
      if (e.part !== undefined) return { ok: false, error: `invalid_result: the ${part} expression returned two series with the same labels` }
      e.part = s.value
    } else {
      return { ok: false, error: `invalid_result: a series without a known ${SLO_PART_LABEL} (${JSON.stringify(part ?? null)})` }
    }
    parts.set(key, e)
  }
  // Counting multiplies and divides by the cell (`sli.ts`): whole events come back whole.
  const events = (x: number) => (kind === 'error_ratio' ? x : Number(x.toPrecision(12)))
  const buckets = new Map<string, Parts>()
  for (const [key, e] of parts) {
    if (e.total === undefined) {
      const what = kind === 'good_total' ? 'good' : 'bad'
      return { ok: false, error: `invalid_result: the ${what} expression returned a series the total expression did not (${JSON.stringify(e.labels).slice(0, 200)}); aggregate both by the same labels` }
    }
    const t = events(e.total)
    // A missing part is 0 good (all bad) or 0 bad (no errors): the total says events happened.
    const p = events(e.part ?? 0)
    const bad = kind === 'good_total' ? Math.max(0, t - p) : p
    const ok = Number.isFinite(t) && Number.isFinite(bad) && t >= 0 && bad >= 0
    buckets.set(key, { labels: e.labels, bad: ok ? bad : NaN, tot: ok ? t : NaN })
  }
  return { ok: true, buckets }
}

const ROUGH: [number, string][] = [[7 * DAY, 'week'], [DAY, 'day'], [60 * MINUTE, 'hour'], [MINUTE, 'minute'], [1000, 'second']]
/** A computed duration in its largest unit, to three significant digits ("1.73 days", not "2496 minutes"). */
export function roughDuration(ms: number): string {
  for (const [size, name] of ROUGH) {
    if (ms >= size) {
      const n = Number((ms / size).toPrecision(3))
      return `${n} ${name}${n === 1 ? '' : 's'}`
    }
  }
  return 'under a second'
}

/** The sentence's second half: how much budget is left, over how much history, and how long it lasts at this rate. */
export function budgetClause(remaining: number | null, coveredMs: number, windowMs: number, longBurn: number): { text: string; exhaustionMs: number | null } {
  if (remaining === null) return { text: 'no events are on record to say how much budget is left', exhaustionMs: null }
  const over = coveredMs >= windowMs ? `over the last ${duration(windowMs)}` : `over the ${duration(coveredMs)} on record (the window is ${duration(windowMs)})`
  if (remaining <= 0) return { text: `the budget is spent ${over} (${fmt(100 * remaining)}% left)`, exhaustionMs: null }
  const exhaustionMs = longBurn > 0 ? Math.round((remaining * windowMs) / longBurn) : null
  return { text: `${fmt(100 * remaining)}% of the budget is left ${over}${exhaustionMs !== null ? `, spent in ${roughDuration(exhaustionMs)} at this rate` : ''}`, exhaustionMs }
}

/**
 * The budget left over the compliance window, from the coarse ring ending at slot k (fine slot n),
 * and how much time it covers: the coarse buckets with data, the current one only as far as it
 * has run, and never more than has passed since the earliest bucket on record.
 */
export function budgetOf(s: SloSeriesState, n: number, k: number, ts: number, firstTs: number | null, objective: number, g: ReturnType<typeof sloGeometry>, windowMs: number, intervalMs: number): { remaining: number | null; coveredMs: number } {
  const [sum] = s.coarse.windowSums(k, [g.coarseBuckets])
  const w = sum!
  const m = g.coarseMs / intervalMs
  const current = s.coarse.get(k)[0]
  const elapsed = (n - (k - 1) * m) * intervalMs
  const byBuckets = w.present * g.coarseMs - (current === current ? g.coarseMs - elapsed : 0)
  const covered = Math.max(0, Math.min(windowMs, byBuckets, firstTs === null ? byBuckets : ts - firstTs))
  // The ring's far edge moves a coarse bucket at a time: within one bucket of the window is the whole window.
  const coveredMs = covered >= windowMs - g.coarseMs ? windowMs : covered
  return { remaining: w.tot > 0 ? 1 - w.bad / w.tot / (1 - objective) : null, coveredMs }
}

/** Buckets of `w` that must be present for a window to count: `min_coverage` of them, whole ones, at least one. */
export const bucketsNeeded = (minCoverage: number, w: number): number => (minCoverage <= 0 ? 0 : Math.max(1, Math.floor(minCoverage * w + 1e-9)))

/** Evaluate one series at slot n (and coarse slot k): which severities burn, with their sentences. */
function judge(rule: SloRuleV2, s: SloSeriesState, n: number, k: number, ts: number, firstTs: number | null, intervalMs: number, g: ReturnType<typeof sloGeometry>): { page: SloFlag | null; ticket: SloFlag | null; warming: string | null; budget: { remaining: number | null; coveredMs: number } } {
  const spec = rule.slo
  const sums = s.fine.windowSums(n, g.windows)
  const agg = new Map<number, WindowAggregate>()
  let warming: string | null = null
  for (const a of spec.alerts) {
    for (const ms of [a.longMs, a.shortMs]) {
      const w = Math.max(1, Math.round(ms / intervalMs))
      const x = sums[g.windows.indexOf(w)]!
      if (x.present >= bucketsNeeded(spec.minCoverage, w)) agg.set(ms, { bad: x.bad, total: x.tot })
      else {
        agg.set(ms, { bad: 0, total: 0 })
        warming ??= `the ${duration(ms)} window has ${fmt((100 * x.present) / w)}% of its buckets (needs ${fmt(100 * spec.minCoverage)}%)`
      }
    }
  }
  const burning = (at: Map<number, WindowAggregate>) => evaluateWindows({ objective: spec.objective, periodMs: spec.windowMs, rules: spec.alerts as BurnRule[], minEvents: spec.minEvents, stepMs: intervalMs, minCoverage: spec.minCoverage }, at)
  let results = burning(agg)
  if (spec.sli.kind === 'good_total' && results.some((r) => r.firing)) {
    // A good count that has not arrived yet reads as failures, and good and total can come in different
    // requests. So the newest bucket alone never fires an alert: it must hold for the windows that end before it too.
    const before = burning(windowsBefore(rule, s, n, intervalMs, g))
    results = results.filter((_r, i) => before[i]?.firing)
  }
  const best: Record<SloSeverity, RuleResult | null> = { page: null, ticket: null }
  for (const r of results) {
    if (!r.firing) continue
    const sev = r.rule.severity as SloSeverity
    const cur = best[sev]
    if (!cur || r.score > cur.score) best[sev] = r
  }
  const budget = budgetOf(s, n, k, ts, firstTs, spec.objective, g, spec.windowMs, intervalMs)
  const flag = (r: RuleResult | null): SloFlag | null => {
    if (!r) return null
    const e = explainRule(r, spec.objective, spec.windowMs, ts)
    const longBurn = r.longBurn ?? 0
    const clause = budgetClause(budget.remaining, budget.coveredMs, spec.windowMs, longBurn)
    const detail: SloDetail = {
      v: 1,
      severity: r.rule.severity as SloSeverity,
      longWindowMs: r.rule.longMs,
      shortWindowMs: r.rule.shortMs,
      longBurnRate: longBurn,
      shortBurnRate: r.shortBurn ?? 0,
      threshold: r.rule.burnRate,
      objective: spec.objective,
      windowMs: spec.windowMs,
      spentInLongWindow: r.longBudgetConsumed ?? 0,
      budgetRemaining: budget.remaining,
      budgetCoveredMs: budget.coveredMs,
      exhaustionMs: clause.exhaustionMs,
      longEvents: r.longEvents,
      at: ts,
    }
    return { value: e.value, text: `${e.text}; ${clause.text}`, detail }
  }
  return { page: flag(best.page), ticket: flag(best.ticket), warming, budget }
}

/** The alert windows that end one bucket before slot `n`, less those with too few buckets. The ring holds nothing older than its size: a window as long as that is one bucket short here. */
function windowsBefore(rule: SloRuleV2, s: SloSeriesState, n: number, intervalMs: number, g: ReturnType<typeof sloGeometry>): Map<number, WindowAggregate> {
  const sizes = g.windows.map((w) => Math.min(w, g.fineSize - 1))
  const sums = s.fine.windowSums(n - 1, sizes)
  const agg = new Map<number, WindowAggregate>()
  for (const a of rule.slo.alerts) {
    for (const ms of [a.longMs, a.shortMs]) {
      const i = g.windows.indexOf(Math.max(1, Math.round(ms / intervalMs)))
      const x = sums[i]!
      agg.set(ms, x.present >= bucketsNeeded(rule.slo.minCoverage, sizes[i]!) ? { bad: x.bad, total: x.tot } : { bad: 0, total: 0 })
    }
  }
  return agg
}

/**
 * Why a series shows no events to judge at slot `n`, or null when it does. Three cases: the SLI has returned
 * nothing over the shortest alert window; it has counted no event over the longest; or it has counted none
 * for at least the shortest window and more than twice as long as it ever paused in the buckets on record.
 * The last is measured against the series' own pauses, so that a service that is quiet at night, or a job
 * that runs once an hour, is not taken for one that has stopped. Silent like that, it stays so until an event
 * is counted (`silentAt`), also when the events it was measured against have left the window.
 */
function silenceOf(rule: SloRuleV2, s: SloSeriesState, n: number, intervalMs: number, g: ReturnType<typeof sloGeometry>): string | null {
  const shortest = g.windows[0] as number
  const longest = g.windows[g.windows.length - 1] as number
  const sums = s.fine.windowSums(n, g.windows)
  const short = sums[0]!
  const long = sums[sums.length - 1]!
  const events = (i: number) => s.fine.get(n - i)[1]
  if (short.present === 0) return `no value on record for the last ${duration(shortest * intervalMs)}`
  if (short.tot > 0) {
    s.silentAt = null
    return null
  }
  let quiet = 0
  while (quiet < longest && !(events(quiet) > 0)) quiet++
  const last = n - quiet
  if (s.silentAt !== null && quiet < longest && last > s.silentAt) s.silentAt = null
  const still = s.silentAt === null ? null : `no events for ${roughDuration((n - s.silentAt) * intervalMs)}`
  if (quiet >= longest) return long.present >= bucketsNeeded(rule.slo.minCoverage, longest) ? `no events in the last ${duration(longest * intervalMs)}` : still
  let busy = 0
  let pause = 0
  let run = 0
  let known = 0
  for (let i = quiet; i < longest; i++) {
    const t = events(i)
    if (t > 0) {
      pause = Math.max(pause, run)
      run = known = 0
      busy++
    } else {
      run++
      if (t === t) known++
    }
  }
  // The run the record begins with: only its buckets with data are known to have been a pause.
  pause = Math.max(pause, known)
  if (busy < PAUSE_EVIDENCE || quiet < shortest || quiet <= 2 * pause) return still
  s.silentAt = last
  return `no events for ${roughDuration(quiet * intervalMs)}, where the ${duration(longest * intervalMs)} before had ${pause === 0 ? 'some at every evaluation' : `none for at most ${roughDuration(pause * intervalMs)}`}`
}

/**
 * What a tick at `ts` asks for: the bucket that ends then, and again those that ended in the last `LATE_MS`
 * and any that an evaluation was skipped for (at most `MAX_REREAD`). A rule without buckets asks for its own only.
 * After a refusal (`noteRefusal`) it asks for less for a while.
 */
export function sloRequest(rule: SloRuleV2, rt: SloRt, ts: number, intervalMs: number): SloRequest {
  const ask: SloRequest = { promql: tickExpr(rule.slo.sli, intervalMs, ts), timeMs: ts }
  if (rt.unreadable !== null || rt.origin === null || rt.lastSlot === null || rt.lastTs === null || ts <= rt.lastTs || rt.narrow > 1) return ask
  const usual = rereadBase(intervalMs)
  const skipped = Math.round((ts - rt.origin) / intervalMs) - rt.lastSlot - 1
  const wanted = rt.narrow > 0 ? usual : Math.min(Math.max(usual, MAX_REREAD), skipped + Math.max(usual, rt.reread))
  const back = Math.min(wanted, sloGeometry(rule.slo, intervalMs).fineSize - 1)
  return back < 1 ? ask : { ...ask, range: { startMs: ts - back * intervalMs, stepMs: intervalMs } }
}

/**
 * The engine refused the rule's read (`error`): over one of its limits, the next one reads fewer buckets.
 * What a long read was for is given up. Longer reads are tried again after `WIDEN_AFTER` answers, and after
 * twice as many, up to `WIDEN_MOST`, each time that is refused: the limit may have been passed for a reason
 * that has gone (`max_series` in another hour), or be there to stay.
 */
export function noteRefusal(rt: SloRt, error: string): void {
  if (!/exceeded limit/.test(error)) return
  if (rt.narrow === 0) rt.reread = 0
  const { wait, tried } = rt.widen
  const next = wait === 0 ? WIDEN_AFTER : tried ? Math.min(WIDEN_MOST, 2 * wait) : wait
  rt.widen = { left: next, wait: next, tried: false }
  rt.narrow = Math.min(2, rt.narrow + 1)
}

/**
 * What to ask for instead, in the same tick, of a read the engine refused as over one of its limits (`error`): fewer
 * buckets. Null when the error is another, or when the rule asked for its own bucket alone (`noteRefusal` is then for the
 * caller). So a refusal costs the tick a request and not its bucket, and what is written after it says how much the rule reads.
 */
export function askForLess(rule: SloRuleV2, rt: SloRt, ts: number, intervalMs: number, error: string): SloRequest | null {
  const asked = sloRequest(rule, rt, ts, intervalMs).range
  if (!asked || !/exceeded limit/.test(error)) return null
  // Two steps, as `noteRefusal` has: the usual buckets, its own alone.
  for (let step = 0; step < 2; step++) {
    noteRefusal(rt, error)
    const less = sloRequest(rule, rt, ts, intervalMs)
    // With nothing owed, all it wants is the usual: the same read would be refused again.
    if (!less.range || less.range.startMs > asked.startMs) return less
  }
  return null
}

/** A read of a rule that reads less than it wants was answered, `moved` buckets on from the one before. */
function noteAnswer(rt: SloRt, moved: number, intervalMs: number): void {
  if (rt.narrow === 0) {
    rt.widen = { left: 0, wait: 0, tried: false }
    return
  }
  // What was not read again since is asked for by the first read that may be long enough.
  rt.reread = Math.min(Math.max(MAX_REREAD, rereadBase(intervalMs)), Math.max(rt.reread, rereadBase(intervalMs)) + moved)
  rt.widen.tried = false
  if (--rt.widen.left > 0) return
  rt.narrow--
  rt.widen = { ...rt.widen, left: rt.widen.wait, tried: true }
}

/** How late a sample may arrive and still be counted when nothing else is looked for: the buckets a tick reads again. */
const inTime = (intervalMs: number): string => `within ${duration(rereadBase(intervalMs) * intervalMs)}`

/** Take bucket `slot`, the newest, out again: it is missing until a later read fills it in. */
function takeOut(rt: SloRt, g: ReturnType<typeof sloGeometry>, slot: number, intervalMs: number, blocks: SloBlocks): void {
  const m = g.coarseMs / intervalMs
  const k = Math.ceil(slot / m)
  const first = (k - 1) * m + 1
  for (const s of rt.series.values()) {
    const [bad, tot] = s.fine.get(slot)
    if (bad !== bad) continue
    s.fine.set(slot, NaN, NaN)
    s.coarse.change(k, -bad, -tot)
    // A coarse bucket that held nothing else is missing too: at 0 of 0 it would count as time the budget covers.
    let others = slot - first >= g.fineSize
    for (let i = first; i < slot && !others; i++) others = s.fine.get(i)[1] >= 0
    if (!others) s.coarse.set(k, NaN, NaN)
    blocks.fine.add(Math.floor(slot / FINE_BLOCK))
    blocks.coarse.add(Math.floor(k / COARSE_BLOCK))
  }
}

/** Move the rings on to the bucket that ends at `ts` and put it in; the buckets in between are missing. */
function moveTo(rt: SloRt, g: ReturnType<typeof sloGeometry>, slot: number, ts: number, intervalMs: number, buckets: Map<string, Parts>): void {
  const k = Math.ceil(slot / (g.coarseMs / intervalMs))
  for (const [key, b] of buckets) if (!rt.series.has(key)) rt.series.set(key, newSeries(b.labels, g))
  for (const [key, s] of rt.series) {
    const b = buckets.get(key)
    // A series gone longer than the longest window describes nothing any window still holds.
    if (!b && s.seenAt !== null && ts - s.seenAt > g.fineSize * intervalMs) {
      rt.series.delete(key)
      rt.pruned++
      continue
    }
    const fresh = s.seenAt === null
    s.fine.advance(fresh ? null : rt.lastSlot, slot)
    s.coarse.advance(fresh ? null : rt.lastCoarse, k)
    if (b && b.bad === b.bad) {
      s.fine.set(slot, b.bad, b.tot)
      s.coarse.add(k, b.bad, b.tot)
      // The earliest bucket with data on record bounds what the budget figure can cover.
      rt.firstTs ??= ts - intervalMs
    }
    if (b) s.seenAt = ts
  }
  rt.lastSlot = slot
  rt.lastCoarse = k
  rt.lastTs = ts
}

/** One row holds the labels of all series on record: of those without data now, the ones that have been away the longest make room. */
function makeRoom(rt: SloRt, buckets: Map<string, Parts>): void {
  let held = labelsBytes([...rt.series.values()].map((s) => s.labels))
  if (held <= MAX_SLO_LABELS_BYTES) return
  for (const [key, s] of [...rt.series].filter(([key]) => !buckets.has(key)).sort(([, a], [, b]) => (a.seenAt ?? 0) - (b.seenAt ?? 0))) {
    if (held <= MAX_SLO_LABELS_BYTES) break
    held -= labelsBytes([s.labels])
    rt.series.delete(key)
    rt.pruned++
  }
}

/**
 * A bucket the rings already passed, read again: what has arrived since goes into it, and into the coarse
 * bucket it lies in. A series the answer does not have keeps what it had. True when anything changed.
 */
function recount(rt: SloRt, g: ReturnType<typeof sloGeometry>, slot: number, ts: number, intervalMs: number, buckets: Map<string, Parts>, blocks: SloBlocks): boolean {
  const k = Math.ceil(slot / (g.coarseMs / intervalMs))
  if (slot <= (rt.lastSlot as number) - g.fineSize) return false
  let changed = false
  for (const [key, b] of buckets) {
    if (b.bad !== b.bad) continue
    let s = rt.series.get(key)
    // A series whose first samples came late: its rings stand where the others do, with nothing in them.
    if (!s) rt.series.set(key, (s = newSeries(b.labels, g)))
    s.seenAt = Math.max(s.seenAt ?? ts, ts)
    const [bad, tot] = s.fine.get(slot)
    const had = bad === bad
    if (had && bad === b.bad && tot === b.tot) continue
    s.fine.set(slot, b.bad, b.tot)
    blocks.fine.add(Math.floor(slot / FINE_BLOCK))
    if (k > (rt.lastCoarse as number) - g.coarseSize) {
      if (had) s.coarse.change(k, b.bad - bad, b.tot - tot)
      else s.coarse.add(k, b.bad, b.tot)
      blocks.coarse.add(Math.floor(k / COARSE_BLOCK))
    }
    rt.firstTs = Math.min(rt.firstTs ?? ts - intervalMs, ts - intervalMs)
    changed = true
  }
  return changed
}

/**
 * One evaluation of an SLO rule at query time `ts` over `series` (the per-tick expression's
 * result). Mutates `rt` (pass a working copy: `cloneSloRt`) unless it refuses, in which case
 * nothing was changed. `evaluate: false` only moves the buckets in (a warm-up's earlier points:
 * the windows are judged at its last point only).
 *
 * `earlier` is what the same expression answers now at times before `ts`, oldest first (`sloRequest`).
 * A bucket already on record is corrected by it, so a sample that arrived after its bucket was
 * evaluated counts where it belongs; one that an evaluation was skipped for is filled in. A time
 * whose answer the rule would refuse is passed over: its bucket stays as it is. Null: the evaluations come from
 * history, where each bucket is read long after it ended.
 *
 * With a good count and a total, a bucket read only at its own tick is provisional, since the good count can arrive
 * after the total: when this evaluation does not read it again it is taken out, and missing until a later one does.
 *
 * Every series with state is judged at every evaluation, present or not: a series that returned
 * nothing has a missing bucket, and its windows are judged on the buckets they still hold (less
 * than `min_coverage` of them, and they do not count).
 */
export function evalSlo(rule: SloRuleV2, rt: SloRt, series: Series[], ts: number, intervalMs: number, evaluate = true, earlier: SloStep[] | null = null): SloEval {
  const spec = rule.slo
  const refuse = (status: 'series_cap_exceeded' | 'invalid_result' | 'state_unreadable', message: string): SloEval => ({
    ok: false,
    error: message,
    status: { ...rt.status, status, message, series: series.length, maxSeries: spec.maxSeries },
  })
  if (rt.unreadable !== null) {
    return refuse('state_unreadable', `state_unreadable: ${rt.unreadable}. A newer release wrote this rule's state; it is kept unchanged and nothing is evaluated until a release that reads it runs here.`)
  }
  const paired = bucketsOf(rule, series)
  if (!paired.ok) return refuse('invalid_result', `${paired.error}. Nothing was evaluated and no state or alert changed.`)
  const buckets = paired.buckets
  if (buckets.size > spec.maxSeries) {
    return refuse('series_cap_exceeded', `series_cap_exceeded: the SLI returned ${buckets.size} series; this rule evaluates at most ${spec.maxSeries} (max_series). Nothing was evaluated and no state or alert changed. Aggregate the SLI or raise max_series.`)
  }
  const labels = [...buckets.values()].map((b) => b.labels)
  const bytes = labelsBytes(labels)
  if (bytes > MAX_SLO_LABELS_BYTES) {
    return refuse('series_cap_exceeded', `series_cap_exceeded: the labels of the SLI's ${buckets.size} series take ${bytes} bytes; a rule keeps at most ${MAX_SLO_LABELS_BYTES}. Nothing was evaluated and no state or alert changed. Aggregate the SLI by fewer labels: the longest here is ${longestOf(labels, 'label')}.`)
  }
  const present: Series[] = [...buckets.values()].map((b) => ({ metric: b.labels, value: b.bad, text: String(b.bad) }))
  const g = sloGeometry(spec, intervalMs)
  const blocks: SloBlocks = { fine: new Set(), coarse: new Set() }

  if (rt.lastTs !== null && ts <= rt.lastTs) {
    // A replayed tick (an alarm retried, or re-run after an eviction): reproduce its outcome.
    return { ok: true, flagged: flaggedOf(rt, rule), present, status: rt.status, changed: false, blocks }
  }

  const origin = rt.origin ?? residue(ts, intervalMs)
  rt.origin = origin
  const slotOf = (t: number) => Math.round((t - origin) / intervalMs)
  const passed = rt.lastSlot
  let ownOnly = false
  if (rt.lastTs !== null && passed !== null) {
    // For each bucket on record that was read again, oldest first: whether it changed.
    const again: boolean[] = []
    const steps = (earlier ?? []).map((step) => {
      const p = step.ts < ts ? bucketsOf(rule, step.series) : null
      return { ts: step.ts, slot: slotOf(step.ts), buckets: p?.ok && p.buckets.size <= spec.maxSeries ? p.buckets : null }
    })
    const seenOnce = earlier !== null && spec.sli.kind === 'good_total' && !steps.some((s) => s.slot === passed && s.buckets)
    if (seenOnce) takeOut(rt, g, passed, intervalMs, blocks)
    for (const step of steps) {
      const { slot, buckets: read } = step
      if (slot <= passed) again.push(read !== null && recount(rt, g, slot, step.ts, intervalMs, read, blocks))
      else if (read) {
        moveTo(rt, g, slot, step.ts, intervalMs, read)
        blocks.fine.add(Math.floor(slot / FINE_BLOCK))
        blocks.coarse.add(Math.floor((rt.lastCoarse as number) / COARSE_BLOCK))
      }
    }
    // The oldest of them changed: what came late may reach further back, so the next tick looks there too.
    const late = again.slice(0, Math.max(1, again.length >> 2)).some((x) => x)
    if (rt.narrow === 0) rt.reread = late ? Math.min(Math.max(MAX_REREAD, rereadBase(intervalMs)), 2 * again.length) : 0
    // The next read looks for what was taken out, unless it lies further back than any does.
    if (rt.narrow === 0 && seenOnce && slotOf(ts) - passed < MAX_REREAD) rt.reread = Math.max(rt.reread, slotOf(ts) - passed + 1)
    // Whether samples that come after their evaluation went uncounted in this one.
    ownOnly = rt.narrow > 1
    noteAnswer(rt, slotOf(ts) - passed, intervalMs)
  }
  moveTo(rt, g, slotOf(ts), ts, intervalMs, buckets)
  makeRoom(rt, buckets)
  const n = rt.lastSlot as number
  const k = rt.lastCoarse as number

  const status: SloRuleStatus = { ...emptySloStatus(spec.maxSeries), series: buckets.size, stateSeries: rt.series.size, stateBytes: rt.stateBytes, pruned: rt.pruned, warmup: rt.status.warmup }
  let minRemaining: number | null = null
  let covered = 0
  let warmingMessage: string | null = null
  let silent = 0
  let silentMessage: string | null = null
  for (const s of rt.series.values()) {
    if (!evaluate) {
      s.last = null
      continue
    }
    const j = judge(rule, s, n, k, ts, rt.firstTs, intervalMs, g)
    // The outcome is replayed from here; a series with a missing bucket was judged too.
    s.last = { page: j.page, ticket: j.ticket, warming: j.warming }
    if (j.page) status.burning.page++
    if (j.ticket) status.burning.ticket++
    if (j.warming) {
      status.warming++
      warmingMessage ??= j.warming
    }
    const silence = silenceOf(rule, s, n, intervalMs, g)
    if (silence) {
      silent++
      silentMessage ??= silence
    }
    if (j.budget.remaining !== null && (minRemaining === null || j.budget.remaining < minRemaining)) {
      minRemaining = j.budget.remaining
      covered = j.budget.coveredMs
    }
  }
  status.budgetRemaining = minRemaining
  status.budgetCoveredMs = covered
  if (rt.series.size === 0) {
    status.status = 'no_data'
    status.message = `the SLI returns no series: check the names and labels in it, and that its counters have samples less than ${duration(lookbackOf(intervalMs))} apart that arrive ${inTime(intervalMs)}`
  } else if (silent > 0) {
    status.status = 'no_data'
    status.message = `${silent} of ${rt.series.size} series without events to judge: ${silentMessage} (only samples that arrive ${inTime(intervalMs)} are counted)`
  } else {
    status.status = status.warming > 0 ? 'warming' : 'ok'
    status.message = status.warming > 0 ? `${status.warming} of ${rt.series.size} series warming: ${warmingMessage}` : null
  }
  if (ownOnly) {
    const again = rt.narrow > 1 ? `after ${rt.widen.left} more evaluation${rt.widen.left === 1 ? '' : 's'}` : 'at the next evaluation'
    const once = spec.sli.kind === 'good_total' ? ', and a bucket of good and total events that was read only once is left out, so its alerts stop for want of buckets' : ''
    const missing = `samples that arrive after their evaluation are not counted for now${once}: the engine refused a longer read as over one of its limits; it is asked for again ${again}`
    status.message = status.message === null ? missing : `${status.message}; ${missing}`
  }
  rt.status = status
  return { ok: true, flagged: flaggedOf(rt, rule), present, status, changed: true, blocks }
}

function flaggedOf(rt: SloRt, rule: SloRuleV2): (Series & { annotations: Record<string, string> })[] {
  const out: (Series & { annotations: Record<string, string> })[] = []
  for (const key of [...rt.series.keys()].sort()) {
    const s = rt.series.get(key) as SloSeriesState
    for (const sev of SEVERITIES) {
      const f = s.last?.[sev]
      if (!f) continue
      const annotations: Record<string, string> = { [SLO_ANNOTATION]: f.text, [SLO_DETAIL_ANNOTATION]: JSON.stringify(f.detail) }
      if (rule.annotations.description === undefined) annotations.description = f.text
      out.push({ metric: { ...s.labels, severity: sev }, value: f.value, text: String(f.value), annotations })
    }
  }
  return out
}

// ───────────────────────────── stored form ─────────────────────────────

/**
 * One `slo_state` row. `head` (block 0): the rule's slot counters and each series' labels and last
 * outcome. `fine` / `coarse` (block b): buckets b·B .. b·B + B - 1 of every series, null where
 * missing. A tick writes the head and the current block of each ring; blocks that left the
 * window are deleted. The head has `reread` while samples come late, `narrow` (`[narrow, left, wait, tried]`) while the
 * engine refuses longer reads, and a series `silent` while it is (`silentAt`): all optional, and a release that does
 * not know them reads the usual buckets again, or none. Format `store.slo-state` v1.
 */
export interface SloRow {
  part: 'head' | 'fine' | 'coarse'
  block: number
  body: string
}

const numOrNull = (x: number) => (x === x ? x : null)

function blockBody(rt: SloRt, which: 'fine' | 'coarse', block: number): string {
  const B = which === 'fine' ? FINE_BLOCK : COARSE_BLOCK
  const last = (which === 'fine' ? rt.lastSlot : rt.lastCoarse) as number
  const parts: string[] = []
  for (const key of [...rt.series.keys()].sort()) {
    const s = rt.series.get(key) as SloSeriesState
    const ring = which === 'fine' ? s.fine : s.coarse
    const b: (number | null)[] = []
    const t: (number | null)[] = []
    let any = false
    for (let i = 0; i < B; i++) {
      const slot = block * B + i
      if (slot > last || slot <= last - ring.size) {
        b.push(null)
        t.push(null)
        continue
      }
      const [x, y] = ring.get(slot)
      b.push(numOrNull(x))
      t.push(numOrNull(y))
      if (x === x) any = true
    }
    if (any) parts.push(JSON.stringify({ k: key, b, t }))
  }
  return `{"v":${SLO_STATE_VERSION},"series":[${parts.join(',')}]}`
}

export function headBody(rt: SloRt, intervalMs: number, coarseMs: number): string {
  const series = [...rt.series.keys()].sort().map((k) => {
    const s = rt.series.get(k) as SloSeriesState
    return { k, l: s.labels, last: s.last, seen: s.seenAt, ...(s.silentAt !== null ? { silent: s.silentAt } : {}) }
  })
  return JSON.stringify({ v: SLO_STATE_VERSION, origin: rt.origin, stepMs: intervalMs, budgetStepMs: coarseMs, lastSlot: rt.lastSlot, lastCoarse: rt.lastCoarse, lastTs: rt.lastTs, first: rt.firstTs, pruned: rt.pruned, ...(rt.reread > 0 ? { reread: rt.reread } : {}), ...(rt.narrow > 0 ? { narrow: [rt.narrow, rt.widen.left, rt.widen.wait, rt.widen.tried ? 1 : 0] } : {}), series })
}

/**
 * What one tick writes: the head, the current block of each ring, and earlier blocks with a bucket it filled
 * or corrected; and the first block still inside each ring (older ones are deleted).
 */
export function tickRows(rt: SloRt, rule: SloRuleV2, intervalMs: number, blocks: SloBlocks): { rows: SloRow[]; keepFine: number; keepCoarse: number } {
  const g = sloGeometry(rule.slo, intervalMs)
  const n = rt.lastSlot as number
  const k = rt.lastCoarse as number
  const keepFine = Math.floor((n - g.fineSize + 1) / FINE_BLOCK)
  const keepCoarse = Math.floor((k - g.coarseSize + 1) / COARSE_BLOCK)
  const of = (part: 'fine' | 'coarse', current: number, changed: Set<number>, keep: number): SloRow[] =>
    [...new Set([...changed, current])].filter((b) => b >= keep).sort((a, b) => a - b).map((block) => ({ part, block, body: blockBody(rt, part, block) }))
  return {
    rows: [
      { part: 'head', block: 0, body: headBody(rt, intervalMs, g.coarseMs) },
      ...of('fine', Math.floor(n / FINE_BLOCK), blocks.fine, keepFine),
      ...of('coarse', Math.floor(k / COARSE_BLOCK), blocks.coarse, keepCoarse),
    ],
    keepFine,
    keepCoarse,
  }
}

/** Every row of a rule's state: what a warm-up writes, and what a shard move carries. */
export function allRows(rt: SloRt, rule: SloRuleV2, intervalMs: number): SloRow[] {
  if (rt.lastSlot === null || rt.lastCoarse === null) return []
  const g = sloGeometry(rule.slo, intervalMs)
  const rows: SloRow[] = [{ part: 'head', block: 0, body: headBody(rt, intervalMs, g.coarseMs) }]
  const n = rt.lastSlot
  const k = rt.lastCoarse
  const empty = `{"v":${SLO_STATE_VERSION},"series":[]}`
  // Blocks without a bucket are not written: a missing row reads as missing buckets.
  for (let b = Math.floor((n - g.fineSize + 1) / FINE_BLOCK); b <= Math.floor(n / FINE_BLOCK); b++) {
    const body = blockBody(rt, 'fine', b)
    if (body !== empty) rows.push({ part: 'fine', block: b, body })
  }
  for (let c = Math.floor((k - g.coarseSize + 1) / COARSE_BLOCK); c <= Math.floor(k / COARSE_BLOCK); c++) {
    const body = blockBody(rt, 'coarse', c)
    if (body !== empty) rows.push({ part: 'coarse', block: c, body })
  }
  return rows
}

/**
 * Rebuild a rule's state from its rows. A row in a version this code does not know is refused
 * (COMPATIBILITY.md §3.2): the caller marks the rule `state_unreadable` and keeps the rows.
 */
export function readSloRows(rule: SloRuleV2, intervalMs: number, rows: SloRow[]): { rt: SloRt } | { error: string } {
  const rt = newSloRt(rule)
  const g = sloGeometry(rule.slo, intervalMs)
  const parsed: { row: SloRow; body: Record<string, unknown> }[] = []
  for (const row of rows) {
    let body: Record<string, unknown>
    try {
      body = JSON.parse(row.body) as Record<string, unknown>
    } catch {
      return { error: 'an slo_state row is not JSON' }
    }
    if (body.v !== SLO_STATE_VERSION || !Array.isArray(body.series)) return { error: `slo_state row version ${JSON.stringify(body.v)} is not ${SLO_STATE_VERSION}` }
    parsed.push({ row, body })
  }
  const head = parsed.find((p) => p.row.part === 'head')
  if (!head) return rows.length === 0 ? { rt } : { error: 'slo_state has blocks but no head row' }
  const h = head.body as { origin: number | null; stepMs: number; lastSlot: number | null; lastCoarse: number | null; lastTs: number | null; first?: number | null; pruned?: number; reread?: number; narrow?: [number, number, number, number]; series: { k: string; l: Labels; last: SloSeriesState['last']; seen: number; silent?: number }[] }
  if (h.stepMs !== intervalMs) return { rt } // another interval: the state describes another rule (the caller deleted it at save)
  rt.origin = h.origin
  rt.lastSlot = h.lastSlot
  rt.lastCoarse = h.lastCoarse
  rt.lastTs = h.lastTs
  rt.firstTs = h.first ?? null
  rt.pruned = h.pruned ?? 0
  rt.reread = h.reread ?? 0
  if (h.narrow) {
    const [narrow, left, wait, tried] = h.narrow
    rt.narrow = narrow
    rt.widen = { left, wait, tried: tried === 1 }
  }
  for (const e of h.series) rt.series.set(e.k, { ...newSeries(e.l, g), last: e.last, seenAt: e.seen, silentAt: e.silent ?? null })
  for (const { row, body } of parsed) {
    if (row.part === 'head') continue
    const fine = row.part === 'fine'
    const B = fine ? FINE_BLOCK : COARSE_BLOCK
    const last = fine ? rt.lastSlot : rt.lastCoarse
    if (last === null) continue
    for (const e of body.series as { k: string; b: (number | null)[]; t: (number | null)[] }[]) {
      const s = rt.series.get(e.k)
      if (!s) continue
      const ring = fine ? s.fine : s.coarse
      for (let i = 0; i < B; i++) {
        const slot = row.block * B + i
        const b = e.b[i]
        const t = e.t[i]
        if (slot > last || slot <= last - ring.size || b === null || b === undefined || t === null || t === undefined) continue
        ring.set(slot, b, t)
      }
    }
  }
  rt.stateBytes = rows.reduce((x, r) => x + byteLength(r.body), 0)
  rt.status = { ...rt.status, stateSeries: rt.series.size, stateBytes: rt.stateBytes, pruned: rt.pruned }
  return { rt }
}

// ───────────────────────────── for the monitors API ─────────────────────────────

/** One line for the list, e.g. `SLO 99.9% over 30d: page at 14.4×/6×, ticket at 3×/1×`. */
export function sloText(rule: SloRuleV2): string {
  const by = (sev: SloSeverity) => rule.slo.alerts.filter((a) => a.severity === sev).map((a) => `${fmt(a.burnRate)}×`).join('/')
  const parts = SEVERITIES.map((s) => (by(s) ? `${s} at ${by(s)}` : '')).filter(Boolean)
  return `SLO ${fmt(100 * rule.slo.objective)}% over ${formatDuration(rule.slo.windowMs)}: ${parts.join(', ')}`
}
