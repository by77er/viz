/**
 * What one row may hold.
 *
 * Whatever comes from telemetry is bounded in bytes before it reaches a row: the labels and
 * annotations of an alert, the alerts of a message, the updates of a hand-off and a monitor's
 * history. What is shortened or left out is counted and named where people read it.
 */
import type { Timeline } from '../contracts-proposal/rules.v2'
import { byteLength, type Labels } from './util'

/**
 * The longest row this component writes. Cloudflare's limits page named 2 MB for a row of a Durable
 * Object's SQLite for long, and 8 MB when it was read on 2026-12-24; local workerd took 8.1 MB and
 * refused 8.5 MB. The bounds here are for the smaller one, with room for what stands beside them in a row.
 */
export const ROW_BYTES = 2_000_000

/** An alert's labels, and its annotations, as JSON. */
export const MAX_LABELS_BYTES = 120_000
export const MAX_ANNOTATIONS_BYTES = 80_000
/** The labels as the ruler keeps them: it adds the external labels to them when it hands an alert over. */
export const RULER_LABELS_BYTES = 110_000
/** All alerts of one rule together: they are held in memory, and one transaction may write them all. */
export const MAX_RULE_ALERTS_BYTES = 16_000_000
/** The body of one notification. */
export const MAX_BODY_BYTES = 1_000_000
/** The updates in one hand-off row. */
export const MAX_HANDOFF_BYTES = 1_000_000
/** One monitor's transitions, and its notifications. */
export const MAX_HISTORY_BYTES = 1_000_000
/** The labels of all series of an SLO rule: one row holds them (`slo_state`, the head). */
export const MAX_SLO_LABELS_BYTES = 1_000_000

/** The annotation that says which of an alert's labels and annotations were shortened, and by how much. */
export const CUT_ANNOTATION = 'viz_truncated'
/** As many of them are named. */
const NAMED = 20

/** What one UTF-16 unit of a string takes in JSON. A pair counts at its first half. */
function unitBytes(s: string, i: number): number {
  const c = s.charCodeAt(i)
  if (c === 0x22 || c === 0x5c || c === 0x08 || c === 0x09 || c === 0x0a || c === 0x0c || c === 0x0d) return 2
  if (c < 0x20) return 6
  if (c < 0x80) return 1
  if (c < 0x800) return 2
  if (c < 0xd800 || c > 0xdfff) return 3
  const next = s.charCodeAt(i + 1)
  return c < 0xdc00 && next >= 0xdc00 && next <= 0xdfff ? 4 : 6
}

/** The bytes of `JSON.stringify(s)`, without making it. */
export function jsonBytes(s: string): number {
  let n = 2
  for (let i = 0; i < s.length; i++) {
    const b = unitBytes(s, i)
    n += b
    if (b === 4) i++
  }
  return n
}

/** As much of the beginning of `s` as takes `max` bytes as JSON, `…` and quotes included. Half a pair is not left. */
function head(s: string, max: number): string {
  let n = 5
  for (let i = 0; i < s.length; i++) {
    const b = unitBytes(s, i)
    if ((n += b) > max) return `${s.slice(0, i)}…`
    if (b === 4) i++
  }
  return s
}

const short = (name: string): string => (name.length > 100 ? `${name.slice(0, 99).replace(/[\ud800-\udbff]$/, '')}…` : name)

/** Labels or annotations as JSON: `{"a":"b","c":"d"}`. */
function labelBytes(labels: Labels): number {
  let n = 1
  for (const k in labels) n += jsonBytes(k) + jsonBytes(labels[k] as string) + 2
  return Math.max(2, n)
}

/** Whether `labels` can take more than `max` bytes: no character takes more than six. */
function mayExceed(labels: Labels, max: number): boolean {
  let n = 2
  for (const k in labels) n += 6 * (k.length + (labels[k] as string).length) + 6
  return n > max
}

/**
 * Labels or annotations that take at most `max` bytes as JSON. The longest values are cut, all to
 * the same length, and end in `…`; the others stay whole. When the names alone take more than half,
 * the longest names are left out. The answer depends on `labels` alone, so the same labels always
 * become the same text: routes, groups and silences read what is left.
 */
export function boundLabels(labels: Labels, max: number, what: 'label' | 'annotation'): { value: Labels; cut: string[] } {
  if (!mayExceed(labels, max) || labelBytes(labels) <= max) return { value: labels, cut: [] }
  const cut: string[] = []
  const out = new Set<string>()
  const names = Object.keys(labels).map((k) => ({ k, name: jsonBytes(k) + 2, value: jsonBytes(labels[k] as string) }))
  let fixed = 1 + names.reduce((n, x) => n + x.name, 0)
  for (const x of [...names].sort((a, b) => b.name - a.name || (a.k < b.k ? -1 : 1))) {
    if (fixed <= max / 2) break
    if (x.k === 'alertname') continue
    fixed -= x.name
    out.add(x.k)
    cut.push(`${what} ${short(x.k)}: left out`)
  }
  // The length at which all that is longer is cut: every value that is shorter leaves its share to the rest.
  const kept = names.filter((x) => !out.has(x.k)).sort((a, b) => a.value - b.value)
  let left = max - fixed
  let level = Infinity
  for (const [i, x] of kept.entries()) {
    const share = Math.floor(left / (kept.length - i))
    if (x.value > share) {
      level = share
      break
    }
    left -= x.value
  }
  const value: Labels = {}
  for (const k in labels) {
    if (out.has(k)) continue
    const v = labels[k] as string
    const h = level === Infinity || jsonBytes(v) <= level ? v : head(v, level)
    value[k] = h
    if (h !== v) cut.push(`${what} ${short(k)}: ${h.length - 1} of ${v.length} characters`)
  }
  return { value, cut }
}

/** What was shortened, as one list: the first `most`, and how many more there are. */
const named = (cut: string[], most = NAMED): string[] => (cut.length > most ? [...cut.slice(0, most), `and ${cut.length - most} more`] : cut)

/**
 * An alert's labels and annotations as they may be stored, with `CUT_ANNOTATION` when something was
 * taken away. One that says so already (the ruler bounds what it keeps, and then the notifier what
 * it is given) keeps saying it.
 */
export function boundAlert(labels: Labels, annotations: Labels, maxLabels = MAX_LABELS_BYTES): { labels: Labels; annotations: Labels } {
  const { [CUT_ANNOTATION]: before, ...own } = annotations
  const l = boundLabels(labels, maxLabels, 'label')
  const a = boundLabels(own, MAX_ANNOTATIONS_BYTES, 'annotation')
  const cut = named([...l.cut, ...a.cut])
  if (cut.length === 0) return { labels, annotations }
  return { labels: l.value, annotations: { ...a.value, [CUT_ANNOTATION]: [...(before === undefined ? [] : [before]), ...cut].join('; ') } }
}

/** What was shortened in any of these alerts, or besides (`more`), each once. */
export function shortened(alerts: Iterable<{ annotations: Labels }>, more: string[] = []): string[] {
  const all = new Set<string>(more)
  for (const { annotations } of alerts) if (Object.hasOwn(annotations, CUT_ANNOTATION)) for (const x of (annotations[CUT_ANNOTATION] as string).split('; ')) all.add(x)
  return named([...all], 2 * NAMED)
}

/** Whether these alerts take more than `max` bytes together. */
export function alertsExceed(alerts: Iterable<{ labels: Labels; annotations: Labels }>, max: number): boolean {
  let n = 0
  for (const a of alerts) if ((n += labelBytes(a.labels) + labelBytes(a.annotations)) > max) return true
  return false
}

/** The longest label or annotation there is, for a message that says what to shorten. */
export function longestOf(all: Iterable<Labels>, what: string): string {
  let best = ''
  let n = -1
  for (const labels of all) for (const k in labels) if ((labels[k] as string).length > n) [best, n] = [k, (labels[k] as string).length]
  return n < 0 ? '' : `${what} ${short(best)} (${n} characters)`
}

/** `labelBytes` of all of them. */
export const labelsBytes = (all: Iterable<Labels>): number => {
  let n = 0
  for (const l of all) n += labelBytes(l)
  return n
}

/** Items as the text of JSON arrays, in order: at most `most` items and `maxBytes` in each, but one item at least. */
export function jsonChunks(items: readonly unknown[], most: number, maxBytes: number): string[] {
  const out: string[] = []
  let chunk: string[] = []
  let bytes = 0
  for (const item of items) {
    const text = JSON.stringify(item)
    const n = byteLength(text) + 1
    if (chunk.length > 0 && (chunk.length === most || bytes + n > maxBytes)) {
      out.push(`[${chunk.join(',')}]`)
      chunk = []
      bytes = 0
    }
    chunk.push(text)
    bytes += n
  }
  if (chunk.length > 0) out.push(`[${chunk.join(',')}]`)
  return out
}

/** A monitor's history as its row holds it: the newest `limit` entries, `MAX_HISTORY_BYTES` of them at most. What goes is counted in `dropped`. */
export function historyBody(log: Timeline, limit: number): string {
  const kept: string[] = []
  let bytes = 0
  for (let i = log.entries.length - 1; i >= 0 && kept.length < limit; i--) {
    const text = JSON.stringify(log.entries[i])
    bytes += byteLength(text) + 1
    if (bytes > MAX_HISTORY_BYTES && kept.length > 0) break
    kept.push(text)
  }
  return `{"entries":[${kept.reverse().join(',')}],"dropped":${log.dropped + log.entries.length - kept.length}}`
}
