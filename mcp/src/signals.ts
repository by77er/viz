import { durationOf, isoOf } from './args'
import type { Usage } from './session'

/**
 * What the tools for traces and logs share (D110): times and durations in nanoseconds, ids, what a
 * query text says about itself, and what a refusal by the query service says about a range that
 * would fit. Everything here is text and arithmetic: no request is made.
 */

export type Lang = 'promql' | 'traceql' | 'logql'
export type SignalLang = Exclude<Lang, 'promql'>

export const LANG_NAME: Record<Lang, string> = { promql: 'PromQL', traceql: 'TraceQL', logql: 'LogQL' }

// ---- time ----

export const NS_PER_S = 1_000_000_000n
const NS_PER_MS = 1_000_000n

/** Unix nanoseconds as RFC 3339 with milliseconds: what `from`, `to` and `at` take. */
export function isoNs(ns: bigint): string {
  const ms = Number(ns / NS_PER_MS)
  return Number.isFinite(ms) && Math.abs(ms) <= 8.64e15 ? new Date(ms).toISOString() : 'an impossible time'
}

/** A nanosecond time as the query service sends it (a decimal string), or null when it is not one. */
export function nsOf(v: unknown): bigint | null {
  return typeof v === 'string' && /^\d{1,19}$/.test(v) ? BigInt(v) : null
}

/** A duration in nanoseconds, to three significant digits: `340µs`, `12.3ms`, `2.41s`, `3m12s`, `2h5m`. */
export function durationText(ns: number): string {
  if (!Number.isFinite(ns)) return '-'
  const sign = ns < 0 ? '-' : ''
  const v = Math.abs(ns)
  const short = (x: number) => String(Number(x.toPrecision(3)))
  if (v < 1e3) return `${sign}${Math.round(v)}ns`
  if (v < 999.5e3) return `${sign}${short(v / 1e3)}µs`
  if (v < 999.5e6) return `${sign}${short(v / 1e6)}ms`
  if (v < 59.95e9) return `${sign}${short(v / 1e9)}s`
  const s = Math.round(v / 1e9)
  if (s < 3600) return `${sign}${Math.floor(s / 60)}m${s % 60 ? `${s % 60}s` : ''}`
  const m = Math.round(s / 60)
  return `${sign}${Math.floor(m / 60)}h${m % 60 ? `${m % 60}m` : ''}`
}

/** With a time the query service reads the spans of a trace that started within this of it (`traceMarginMs`, D62). */
export const TRACE_MARGIN_NS = 7200n * NS_PER_S

// ---- ids ----

/** A trace id as every answer writes it: 32 lowercase hexadecimal digits. Null when the text is no trace id. */
export function traceIdOf(v: unknown): string | null {
  if (typeof v !== 'string' || !/^[0-9a-fA-F]{1,32}$/.test(v)) return null
  const id = v.toLowerCase().padStart(32, '0')
  return /^0+$/.test(id) ? null : id
}

/** An OTLP id (base64 of `bytes` bytes) as lowercase hexadecimal; '' for an absent, malformed or all-zero one. */
export function idFromBase64(v: unknown, bytes: number): string {
  if (typeof v !== 'string' || v === '') return ''
  let raw: string
  try {
    raw = atob(v)
  } catch {
    return ''
  }
  if (raw.length !== bytes) return ''
  let hex = ''
  for (let i = 0; i < raw.length; i++) hex += raw.charCodeAt(i).toString(16).padStart(2, '0')
  return /^0+$/.test(hex) ? '' : hex
}

// ---- what a query's text says ----

/** The query without the contents of its strings and without its comments, so that a word inside one is not read as syntax. */
export function bare(expr: string): string {
  return expr.replace(/"(?:[^"\\]|\\.)*"?|`[^`]*`?|#[^\n]*/g, (m) => (m[0] === '#' ? '' : m[0]! + m[0]!))
}

const TRACE_METRICS = /\|\s*(?:rate|(?:count|sum|min|max|avg|quantile|histogram)_over_time|compare)\s*\(/

/**
 * Whether a TraceQL query looks like a metrics query (numbers) or a search (traces). A first guess
 * only: it picks which of the two endpoints is asked first, and the query service has the last word.
 */
export const looksLikeTraceMetrics = (expr: string): boolean => TRACE_METRICS.test(bare(expr).replace(/\{[^{}]*\}/g, '{}'))

/** The language a query that is not valid PromQL seems to be written in, from its operators; null when nothing says so. */
export function otherLanguage(expr: string): SignalLang | null {
  const b = bare(expr)
  if (/\{[^{}]*(?:&&|\|\||\b(?:span|resource|event|link|instrumentation)\s*\.|\b(?:span|trace|event|link|instrumentation):|\b(?:status|duration|kind|name|traceDuration|rootName|rootServiceName)\s*(?:=|!=|>|<)\s*(?:[a-z0-9]|""))/i.test(b)) return 'traceql'
  if (/\}\s*(?:>>|>|<<|<|~|&&|\|\|)\s*\{/.test(b)) return 'traceql'
  if (/\|=|\|~|\|>|\}\s*!=|\|\s*(?:json|logfmt|regexp|pattern|unpack|unwrap|line_format|label_format|drop|keep|decolorize)\b/.test(b)) return 'logql'
  // Empty braces select every span in TraceQL; LogQL wants a label in them.
  if (/^\s*\{\s*\}\s*\|/.test(b)) return 'traceql'
  if (/^\s*\{[^{}]*\}\s*\|/.test(b)) return 'logql'
  return null
}

/** A valid PromQL expression whose only selectors name no metric: what a log selector sent as PromQL looks like. */
export const selectsNoMetric = (expr: string): boolean => {
  const b = bare(expr)
  return /\{/.test(b) && !/__name__/.test(b) && !/[A-Za-z_:][A-Za-z0-9_:]*\s*\{/.test(b.replace(/\b(?:by|without|on|ignoring|group_left|group_right)\s*(?=\{)/g, ''))
}

// ---- refusals ----

const NICE_RANGES = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 10_800, 21_600, 43_200, 86_400]

/**
 * How much too large a refused query was, from the numbers in the refusal: what it would read or hold
 * over the limit. Null when the text gives no such pair (the engine stops counting at the limit).
 */
export function overLimit(error: string): number | null {
  const limit = /the limit is (\d+)/.exec(error)
  const over = /at least (\d+) (?:rows|spans)|(\d+) (?:data files|bloom filters) to read|(?:are|are at least) (\d+) bytes|takes (\d+) (?:bytes|file reads)/.exec(error)
  if (!limit || !over) return null
  const n = Number(over.slice(1).find((x) => x !== undefined))
  const l = Number(limit[1])
  return l > 0 && n > l ? n / l : null
}

/** The name of the limit a refusal is about (`max_log_rows`), or null when it is not about one. */
export const limitName = (error: string): string | null => /^query exceeded limit (max_[a-z_]{1,40})/.exec(error)?.[1] ?? null

/**
 * A shorter range that should fit where `r` was refused, ending where `r` ends. The refusal's count is
 * a lower bound, so the range is cut to seven tenths of what it allows; without a count, to a quarter.
 */
export function shorterRange(error: string, r: { start: number; end: number }): { start: number; end: number } | null {
  const width = r.end - r.start
  if (width <= 1) return null
  const over = overLimit(error)
  const want = Math.min(width / 2, over === null ? width / 4 : (width / over) * 0.7)
  const nice = NICE_RANGES.filter((x) => x <= want).pop() ?? 1
  return { start: r.end - Math.max(nice, Math.floor(want / 86_400) * 86_400), end: r.end }
}

/** A range as the two arguments every tool takes: `"from": "…", "to": "…"`. */
export const rangeArgs = (r: { start: number; end: number }): string => `"from": "${isoOf(r.start)}", "to": "${isoOf(r.end)}"`

/** How often a range like `w` has to be asked for to cover `r`, as a sentence: a caller knows before it starts. */
export const callsText = (r: { start: number; end: number }, w: { start: number; end: number }): string =>
  `The whole range takes about ${countText(Math.ceil((r.end - r.start) / (w.end - w.start)))} such calls.`

// ---- cost ----

/** Bytes, for a person or a model: `812 B`, `1.2 MB`. */
export function bytesText(n: number): string {
  if (n < 1000) return `${n} B`
  for (const [unit, size] of [['kB', 1e3], ['MB', 1e6], ['GB', 1e9]] as const) if (n < size * 1000 || unit === 'GB') return `${Number((n / size).toPrecision(3))} ${unit}`
  return `${n} B`
}

/** A count with thousands separators, as every answer about traces and logs writes them. */
export const countText = (n: number): string => (Number.isFinite(n) ? Math.round(n).toLocaleString('en-US') : '-')

/** `1 trace`, `2 traces`. */
export const plural = (n: number, one: string, many = `${one}s`): string => `${countText(n)} ${n === 1 ? one : many}`

/** The windows of a LogQL query (`[5m]`) in seconds; null for one that is not a plain duration. */
export const logWindows = (expr: string): (number | null)[] => [...bare(expr).matchAll(/\[([^\]]*)\]/g)].map((m) => durationOf(m[1]!))

/** What the call read so far, for the last line of an answer about traces or logs. */
export const costText = (u: Usage): string => `Cost: ${plural(u.queries, 'query', 'queries')}, ${bytesText(u.bytes)} of stored files read, ${plural(u.rows, 'row')} held.\n`
