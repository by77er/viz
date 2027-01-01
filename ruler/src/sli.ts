/**
 * The expression an SLO's buckets are read with (contract version 6, `SloSliInput`): the author's
 * SLI with `$window` put in, and with each counter COUNTED instead of extrapolated.
 *
 * Why not `increase(x[1m])`. An SLO adds the buckets of a window up, so a bucket must hold exactly the
 * events between its two ends. PromQL's `increase` looks only at the samples inside the bucket: it
 * needs two of them, leaves out what happened between the last sample of one bucket and the first of
 * the next, and scales the rest to the bucket's width. At four samples a bucket that is a few percent
 * of noise. At one sample a bucket, which is what a 60 s scrape or an OpenTelemetry SDK's default
 * exporter gives a one-minute group, it is nothing at all, and the SLO saw no events.
 *
 * What is asked instead. A counter's value at a time is its last sample at or before it, and a
 * bucket is the difference of that value between its two ends. So one bucket ends where the next
 * begins and no event is lost or counted twice, however the samples fall. In PromQL:
 *
 *   increase(x[1m])  ->  (sum_over_time(irate(last_over_time(x[5m])[30s:15s])[1m:15s]) * 15)
 *
 *   last_over_time(x[5m])       the counter's value at a time. The range is how far apart two samples may
 *                               be (`lookbackOf`): five minutes, or three buckets if that is longer.
 *   irate(…[30s:15s])           between two values 15 s apart: the difference over 15 s, and after a reset
 *                               the new value, as `increase` counts a reset (`cellOf` picks the 15 s).
 *   sum_over_time(…[1m:15s])*15 the increments of the bucket's cells, added up.
 *
 * The cells are at most 15 s so that a restart inside a bucket loses nothing: a reset is seen between
 * two cells, and what was counted before it lies in an earlier one. PromQL evaluates a subquery at
 * multiples of its step, not back from the evaluation time, so the selector is shifted by the
 * evaluation time's distance from the last multiple (`phase`, a negative offset): the last cell then
 * ends exactly at the evaluation time, and buckets begin and end where they are said to.
 *
 * Only text of the form `increase(<selector>[$window])` or `rate(…)`, with a plain `offset` if any,
 * is counted. Everything else is left as it is written, with `$window` put in; `extrapolated` names
 * the functions left there that need two samples in a bucket, for a warning when the rule is saved.
 */
import { NAME_START, pastBraces, pastName, pastSpace, pastString, SPACE } from './promtext'
import { formatDuration, parseDuration } from './util'

/** Written in each SLI expression; replaced by the bucket width. */
export const WINDOW_TOKEN = '$window'

/** Longest cell: the shortest interval between samples that is usual, so a cell seldom holds two. */
const MAX_CELL_MS = 15_000
/** PromQL's own lookback: a counter that has not been sampled for longer is not there. */
const LOOKBACK_MS = 5 * 60_000

/**
 * The cells a bucket is counted in: its longest whole-millisecond divisor of at most 15 s. A width without
 * one between 1 s and 15 s (61,001 ms) is one cell, and a restart inside it loses what was counted before.
 */
export function cellOf(bucketMs: number): number {
  for (let n = Math.ceil(bucketMs / MAX_CELL_MS); bucketMs / n >= 1000; n++) if (bucketMs % n === 0) return bucketMs / n
  return bucketMs
}

/** How far apart two samples of a counter may be for the increment between them to count. */
export const lookbackOf = (bucketMs: number): number => Math.max(LOOKBACK_MS, 3 * bucketMs)

/** Functions over a range that answer nothing, or something else, when the range holds one sample. */
const NEEDS_TWO = new Set(['increase', 'rate', 'irate', 'delta', 'idelta', 'deriv', 'predict_linear', 'double_exponential_smoothing', 'holt_winters', 'resets', 'changes'])

interface CounterCall {
  fn: 'increase' | 'rate'
  /** The metric name and its matchers. */
  selector: string
  offsetMs: number
  /** Just past the closing parenthesis. */
  end: number
}

/** `increase(<selector>[$window] offset <duration>)`, or `rate(…)`, whose name starts at `i`; null for anything else. */
function counterCall(s: string, i: number): CounterCall | null {
  const nameEnd = pastName(s, i)
  const fn = s.slice(i, nameEnd)
  if (fn !== 'increase' && fn !== 'rate') return null
  let p = pastSpace(s, nameEnd)
  let depth = 0
  while (s[p] === '(') {
    depth++
    p = pastSpace(s, p + 1)
  }
  if (depth === 0) return null
  const metricEnd = pastName(s, p)
  let selector = s.slice(p, metricEnd)
  p = pastSpace(s, metricEnd)
  if (s[p] === '{') {
    const end = pastBraces(s, p)
    if (end === null) return null
    selector += s.slice(p, end)
    p = pastSpace(s, end)
  }
  if (selector === '' || s[p] !== '[') return null
  p = pastSpace(s, p + 1)
  if (!s.startsWith(WINDOW_TOKEN, p)) return null
  p = pastSpace(s, p + WINDOW_TOKEN.length)
  if (s[p] !== ']') return null
  p = pastSpace(s, p + 1)
  let offsetMs = 0
  const word = pastName(s, p)
  if (s.slice(p, word).toLowerCase() === 'offset') {
    p = pastSpace(s, word)
    const negative = s[p] === '-'
    if (negative || s[p] === '+') p = pastSpace(s, p + 1)
    let end = p
    while (end < s.length && /[0-9a-z.]/.test(s[end] as string)) end++
    const text = s.slice(p, end)
    // A bare number is seconds.
    const ms = parseDuration(text) ?? (/^\d+(\.\d+)?$/.test(text) ? Math.round(Number(text) * 1000) : null)
    if (ms === null) return null
    offsetMs = negative ? -ms : ms
    p = pastSpace(s, end)
  }
  for (; depth > 0; depth--) {
    if (s[p] !== ')') return null
    p = depth > 1 ? pastSpace(s, p + 1) : p + 1
  }
  return { fn, selector, offsetMs, end: p }
}

const offsetText = (ms: number) => (ms === 0 ? '' : ` offset ${ms < 0 ? '-' : ''}${formatDuration(Math.abs(ms))}`)

/** One bucket of `call`'s counter, `bucketMs` wide and ending at a time `phaseMs` past a multiple of its cell. */
function counted(call: CounterCall, bucketMs: number, phaseMs: number): string {
  const g = cellOf(bucketMs)
  const value = `last_over_time(${call.selector}[${formatDuration(lookbackOf(bucketMs))}]${offsetText(call.offsetMs - phaseMs)})`
  const perSecond = `irate(${value}[${formatDuration(2 * g)}:${formatDuration(g)}])`
  // Events for increase(), events a second of the bucket for rate().
  const scale = call.fn === 'increase' ? g / 1000 : g / bucketMs
  return g === bucketMs ? `(${perSecond} * ${scale})` : `(sum_over_time(${perSecond}[${formatDuration(bucketMs)}:${formatDuration(g)}]) * ${scale})`
}

/** Walk `s`, telling text from strings and comments (which are dropped); `at` may take over from an identifier. */
function scan(s: string, out: { text(t: string): void; name(i: number): number | null; range(i: number): number | null }): void {
  let i = 0
  while (i < s.length) {
    const c = s[i] as string
    if (c === '"' || c === "'" || c === '`') {
      const end = pastString(s, i)
      out.text(s.slice(i, end))
      i = end
    } else if (c === '#') {
      // A comment that ended the text would swallow what is put behind it.
      out.text(' ')
      i = pastSpace(s, i)
    } else if (NAME_START.test(c)) {
      const taken = out.name(i)
      if (taken !== null) i = taken
      else {
        const end = pastName(s, i)
        out.text(s.slice(i, end))
        i = end
      }
    } else if (c === '[') {
      const taken = out.range(i)
      if (taken !== null) i = taken
      else {
        out.text(c)
        i++
      }
    } else {
      out.text(c)
      i++
    }
  }
}

/** `expr` without its comments, `$window` put in, and each counter as `write` says (as it is written when that is null). */
function put(expr: string, bucketMs: number, write: ((call: CounterCall) => string) | null): string {
  let text = ''
  scan(expr, {
    text: (t) => void (text += t),
    name: (i) => {
      const call = write && counterCall(expr, i)
      if (!write || !call) return null
      text += write(call)
      return call.end
    },
    range: () => null,
  })
  return text.split(WINDOW_TOKEN).join(formatDuration(bucketMs))
}

/**
 * The SLI `expr` for buckets `bucketMs` wide, to be evaluated at times `phaseMs` (0 up to the cell) past a
 * multiple of the bucket's cell: each counter counted. `phaseMs` 0 gives the text shown to people,
 * which answers the same as any other phase at times on a multiple of the cell.
 */
export const bucketText = (expr: string, bucketMs: number, phaseMs = 0): string => put(expr, bucketMs, (call) => counted(call, bucketMs, phaseMs))

/** The SLI `expr` as PromQL reads it: nothing counted. For buckets so wide that the ends do not matter. */
export const plainText = (expr: string, bucketMs: number): string => put(expr, bucketMs, null)

/** Functions `expr` applies to `[$window]` that are not counted and need two samples in a bucket, in order, once each. */
export function extrapolated(expr: string): string[] {
  const found: string[] = []
  const stack: string[] = []
  let last = ''
  scan(expr, {
    text: (t) => {
      if (t === '(') {
        stack.push(last)
        last = ''
      } else if (t === ')') {
        stack.pop()
        last = ''
      } else if (NAME_START.test(t[0] ?? '')) last = t
      else if (!SPACE.test(t)) last = ''
    },
    name: (i) => counterCall(expr, i)?.end ?? null,
    range: (i) => {
      const end = expr.indexOf(']', i)
      if (end < 0) return null
      const body = expr.slice(i + 1, end)
      const fn = stack[stack.length - 1] ?? ''
      if (body.includes(WINDOW_TOKEN) && NEEDS_TWO.has(fn) && !found.includes(fn)) found.push(fn)
      return end + 1
    },
  })
  return found
}
