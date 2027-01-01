import type { LokiData } from '../../contracts/engine'
import type { TimeRange } from './tools/common'
import { NS_PER_S, nsOf, traceIdOf } from './signals'

/**
 * Log lines as the tools read them (D110): the entries of a Loki answer in one order, the level of
 * each, how many there are over time, and the labels they share. Pure; the text is made in
 * tools/lines.ts.
 */

export interface LogEntry {
  ts: bigint
  line: string
  /** Stream labels, structured metadata and what the query extracted, as Loki's API gives them. */
  labels: Record<string, string>
}

export type LokiStreams = Extract<LokiData, { resultType: 'streams' }>

/** The entries of a Loki answer, newest first; entries of one nanosecond in a fixed order (labels, then text). */
export function entriesOf(data: LokiStreams): LogEntry[] {
  const out: { e: LogEntry; key: string }[] = []
  for (const s of data.result) {
    const key = Object.keys(s.stream).sort().map((k) => `${k}\u0000${s.stream[k]}`).join('\u0001')
    for (const [ts, line] of s.values) out.push({ e: { ts: nsOf(ts) ?? 0n, line: String(line), labels: s.stream }, key })
  }
  const text = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)
  out.sort((a, b) => (a.e.ts > b.e.ts ? -1 : a.e.ts < b.e.ts ? 1 : text(a.key, b.key) || text(a.e.line, b.e.line)))
  return out.map((x) => x.e)
}

/** Lines the query matched over its whole range, returned or not; null when the answer does not say. */
export function matchedLines(data: LokiStreams): number | null {
  const chunk = (data.stats?.querier?.store as { chunk?: { postFilterLines?: unknown } } | undefined)?.chunk
  return typeof chunk?.postFilterLines === 'number' && Number.isSafeInteger(chunk.postFilterLines) ? chunk.postFilterLines : null
}

const isOneOf = (names: readonly string[], k: string): boolean => names.includes(k)

// ---- levels ----

/** Levels, worst first. These words are this server's own: a level it does not know is `other`. */
export const LEVELS = ['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'other'] as const
export type Level = (typeof LEVELS)[number]

/** Labels that hold a level, the first one present wins. `severity_text` and `severity_number` are what OTLP logs have. */
export const LEVEL_LABELS = ['severity_text', 'level', 'detected_level', 'severity', 'lvl', 'log_level', 'loglevel'] as const

// A map, because the words looked up are anybody's, and every plain object has a `constructor`.
const WORDS = new Map(Object.entries<Level>({
  fatal: 'fatal', critical: 'fatal', crit: 'fatal', emergency: 'fatal', emerg: 'fatal', alert: 'fatal', panic: 'fatal',
  error: 'error', err: 'error', severe: 'error', e: 'error',
  warning: 'warn', warn: 'warn', w: 'warn',
  information: 'info', informational: 'info', info: 'info', notice: 'info', i: 'info',
  debug: 'debug', dbug: 'debug', fine: 'debug', d: 'debug',
  trace: 'trace', verbose: 'trace', finer: 'trace', finest: 'trace', t: 'trace',
}))
const wordLevel = (v: string): Level | null => WORDS.get(v.trim().toLowerCase().replace(/[1-4]$/, '')) ?? null

const RISING = ['trace', 'debug', 'info', 'warn', 'error', 'fatal'] as const

/**
 * What a number means as a level. In `severity_number` it is OpenTelemetry's, four to a level from 1
 * to 24. Anywhere else only the tens say something, as pino and bunyan write them: 10 is trace, 60
 * fatal. (Python's own numbers are one level apart from those, but Python writes words.) Any other
 * number is left as it is: 3 is an error to syslog and GELF, and a trace to OpenTelemetry.
 */
function numberLevel(label: string, v: string): Level | null {
  if (!/^\d{1,2}$/.test(v)) return null
  const n = Number(v)
  if (label === 'severity_number') return n >= 1 && n <= 24 ? RISING[Math.floor((n - 1) / 4)]! : null
  return n % 10 === 0 ? (RISING[n / 10 - 1] ?? null) : null
}
const levelIn = (label: string, v: string): Level | null => wordLevel(v) ?? numberLevel(label, v)

/** A line without the colour codes that a program writes for a terminal. */
export const plain = (line: string): string => line.replace(ANSI, '')
/** What a terminal reads as colour or style: `ESC [ … m`. */
export const ANSI = /\u001b\[[0-9;:]{0,40}m/g

/** The level in the text of a line: a `level` field, or a level written in capitals near its start. */
function levelInText(line: string): Level | null {
  const head = plain(line.slice(0, 2000))
  const field = /["']?\b(?:level|lvl|severity|levelname|log_level|loglevel)["']?\s*[=:]\s*["']?([A-Za-z]{1,13}|\d{2})\b/i.exec(head)
  const level = field ? levelIn('level', field[1]!) : null
  if (level) return level
  const word = /(?:^|[^A-Za-z0-9_])(FATAL|CRITICAL|PANIC|ERROR|SEVERE|WARNING|WARN|NOTICE|INFO|DEBUG|TRACE)(?![A-Za-z0-9_])/.exec(head.slice(0, 80))
  return word ? wordLevel(word[1]!) : null
}

/** The level of a line: from its labels, else (when `line` is given) from its text, else `other`. */
export function levelOf(labels: Record<string, string>, line?: string): Level {
  for (const k of LEVEL_LABELS) {
    const v = labels[k]
    if (v === undefined || v === '') continue
    const l = levelIn(k, v)
    if (l) return l
  }
  const n = labels.severity_number
  return (n !== undefined ? numberLevel('severity_number', n) : null) ?? (line !== undefined ? levelInText(line) : null) ?? 'other'
}

// ---- where a line is from ----

/**
 * Labels that name what wrote a line, the first one a stream has: `service_name`, which every OTLP
 * record has, then, for streams pushed with labels of their own, the ones Loki makes a service name
 * of, in its order (the documentation of `discover_service_name`, read 2026-12-24).
 */
export const SERVICE_LABELS = ['service_name', 'service', 'app', 'application', 'app_name', 'name', 'app_kubernetes_io_name', 'container', 'container_name', 'k8s_container_name', 'component', 'workload', 'job', 'k8s_job_name'] as const
/** Labels that say where a stream is from when it has none of those. */
const PLACE_LABELS = ['k8s_deployment_name', 'namespace', 'k8s_namespace_name', 'host', 'filename'] as const
/** All of them, best first. */
export const SOURCE_LABELS: readonly string[] = [...SERVICE_LABELS, ...PLACE_LABELS]

/** The value a stream has for a label that somebody else named; '' when it has none. */
export const labelOf = (m: Record<string, string>, k: string): string => (Object.hasOwn(m, k) ? m[k]! : '')

/** A name that can stand in a stream selector. */
export const isLabelName = (k: string): boolean => /^[A-Za-z_][A-Za-z0-9_]{0,200}$/.test(k)

/** What names each of some streams: a stream is named by the first label of `by` it has. */
export interface StreamNames {
  by: string[]
  /** Streams that have none of them. */
  left: Record<string, string>[]
}

/**
 * At most `max` labels that name the streams: the known ones first, each only when a stream needs it,
 * then, for streams that have none of those, the label most of them have. Of two that as many have it
 * is the one with more values, which tells more of them apart; a level is the last thing to name a
 * stream by.
 */
export function nameStreams(streams: Record<string, string>[], max: number): StreamNames {
  const by: string[] = []
  let left = streams
  const take = (label: string): void => {
    const rest = left.filter((m) => !labelOf(m, label))
    if (rest.length < left.length) by.push(label)
    left = rest
  }
  for (const l of SOURCE_LABELS) if (left.length && by.length < max) take(l)
  while (left.length && by.length < max) {
    const seen = new Map<string, { streams: number; values: Set<string> }>()
    for (const m of left) {
      for (const [k, v] of Object.entries(m)) {
        if (!v || !isLabelName(k)) continue
        const x = seen.get(k) ?? { streams: 0, values: new Set<string>() }
        seen.set(k, { streams: x.streams + 1, values: x.values.add(v) })
      }
    }
    const isLevel = (k: string): number => (isOneOf(LEVEL_LABELS, k) || k === 'severity_number' ? 1 : 0)
    const best = [...seen].sort(([a, x], [b, y]) => isLevel(a) - isLevel(b) || y.streams - x.streams || y.values.size - x.values.size || (a < b ? -1 : 1))[0]
    if (!best) break
    take(best[0])
  }
  return { by, left }
}

/** The streams `nameStreams` names by `by[i]`, as a selector. */
export const namedBy = (by: string[], i: number): string => `{${[`${by[i]}=~".+"`, ...by.slice(0, i).map((l) => `${l}=""`)].join(', ')}}`

export const serviceOfLine = (e: LogEntry): string => SERVICE_LABELS.map((k) => e.labels[k]).find((v) => v) ?? ''

// ---- counts over time ----

/** Equal buckets over a range, half-open like the range: bucket i is `[start + i × width, start + (i + 1) × width)`. */
export interface Buckets {
  /** Unix nanoseconds. */
  start: bigint
  width: bigint
  n: number
}

/** About a dozen buckets of whole seconds that tile the range exactly when some number of them does, else twelve of whole milliseconds. */
export function bucketsOf(r: Pick<TimeRange, 'start' | 'end'>): Buckets {
  const start = BigInt(Math.round(r.start * 1000)) * 1_000_000n
  const ms = Math.max(1, Math.round((r.end - r.start) * 1000))
  const n = [12, 10, 15, 14, 16, 18, 20, 9, 8, 7, 6].find((k) => ms % (k * 1000) === 0) ?? Math.min(12, ms)
  return { start, width: BigInt(Math.ceil(ms / n)) * 1_000_000n, n }
}

export type LevelCounts = Partial<Record<Level, number[]>>

const add = (counts: LevelCounts, level: Level, at: number, n: number, buckets: number): void => {
  const row = (counts[level] ??= new Array<number>(buckets).fill(0))
  row[Math.max(0, Math.min(buckets - 1, at))]! += n
}

/** Lines per level and bucket, from the entries themselves. */
export function countEntries(entries: LogEntry[], b: Buckets): LevelCounts {
  const out: LevelCounts = {}
  for (const e of entries) add(out, levelOf(e.labels, e.line), Number((e.ts - b.start) / b.width), 1, b.n)
  return out
}

/**
 * The LogQL query that counts the lines of `expr` in each bucket and by level, for `query_range` at
 * the times `countTimes` gives. Lines the query could not parse are counted too (without the `drop`,
 * one such line fails a metric query).
 */
export const countQuery = (expr: string, b: Buckets): string =>
  `sum by (${LEVEL_LABELS.join(', ')}, severity_number) (count_over_time(${expr}\n| drop __error__, __error_details__ [${b.width / 1_000_000n}ms]))`

/**
 * When to evaluate `countQuery`. A LogQL window is open at its start and closed at its end, a range
 * the other way round: a point one nanosecond before a bucket's end covers exactly the bucket.
 */
export const countTimes = (b: Buckets): { start: bigint; end: bigint; step: bigint } => ({ start: b.start + b.width - 1n, end: b.start + b.width * BigInt(b.n) - 1n, step: b.width })

/** `countQuery`'s answer as lines per level and bucket. */
export function countSeries(data: Extract<LokiData, { resultType: 'matrix' }>, b: Buckets): LevelCounts {
  const out: LevelCounts = {}
  const width = Number(b.width) / Number(NS_PER_S)
  const start = Number(b.start) / Number(NS_PER_S)
  for (const s of data.result) {
    const level = levelOf(s.metric)
    for (const [t, v] of s.values) add(out, level, Math.round((t - start) / width) - 1, Number(v) || 0, b.n)
  }
  return out
}

export const sumOf = (row: number[]): number => row.reduce((a, x) => a + x, 0)

// ---- labels ----

export const TRACE_LABELS = ['trace_id', 'traceID', 'traceId', 'traceid', 'TraceId', 'otelTraceID'] as const
const SPAN_LABELS = ['span_id', 'spanID', 'spanId', 'spanid', 'SpanId', 'otelSpanID'] as const
/**
 * Whether a label need not be shown beside the line: it has a column of its own (level, service,
 * trace), or it says nothing an agent can use. A level or a trace id that the column cannot make
 * sense of is shown as the label it is; so is `__error__`, which says that a parser gave up on the line.
 */
const isElsewhere = (k: string, v: string): boolean =>
  isOneOf(LEVEL_LABELS, k) ? levelIn(k, v) !== null
  : isOneOf(TRACE_LABELS, k) ? traceIdOf(v) !== null
  : isOneOf(SPAN_LABELS, k) || isOneOf(['service_name', 'severity_number', 'observed_timestamp', 'flags', '__error_details__'], k)

/** The trace a line belongs to: its label, else a trace id field in its text. */
export function traceOfLine(e: LogEntry): string | null {
  for (const k of TRACE_LABELS) {
    const id = traceIdOf(e.labels[k])
    if (id) return id
  }
  const m = /\btrace[_-]?id["']?\s*[=:]\s*["']?([0-9a-fA-F]{16,32})\b/i.exec(e.line.slice(0, 4000))
  return m ? traceIdOf(m[1]) : null
}

/** The span a line was logged in (16 hexadecimal digits), from its labels. */
export function spanOfLine(e: LogEntry): string | null {
  for (const k of SPAN_LABELS) {
    const v = e.labels[k]
    if (v !== undefined && /^[0-9a-fA-F]{16}$/.test(v) && !/^0+$/.test(v)) return v.toLowerCase()
  }
  return null
}

/** The labels every entry has with one value: shown once instead of on each line. */
export function sharedLabels(entries: LogEntry[]): [string, string][] {
  const first = entries[0]?.labels
  if (!first) return []
  return Object.entries(first).filter(([k, v]) => !isElsewhere(k, v) && entries.every((e) => e.labels[k] === v)).sort((a, b) => (a[0] < b[0] ? -1 : 1))
}

/** What is left of an entry's labels beside its columns and the shared ones. */
export function ownLabels(e: LogEntry, shared: ReadonlySet<string>): [string, string][] {
  return Object.entries(e.labels).filter(([k, v]) => !isElsewhere(k, v) && !shared.has(k)).sort((a, b) => (a[0] < b[0] ? -1 : 1))
}
