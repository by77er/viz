import type { TempoTagScopes } from '../../../contracts/engine'
import type { WindowNs } from '../clients'
import { mapBounded, type Session } from '../session'
import { formatDuration, isoOf } from '../args'
import { type SignalLang, bare, logWindows, plural } from '../signals'
import { didYouMean } from '../suggest'
import { cell, clean, MAX, quoted } from '../untrusted'
import { spanText, type TimeRange } from './common'
import { ask, fitting, refusalText } from './upstream'

/**
 * The names in a TraceQL or LogQL query against the names this tenant has in the range (D110): why
 * a query found nothing, and what it would have to say instead. Used for an empty answer and by
 * validate_query. Every name here is tenant text: it is returned uncleaned and rendered only through
 * `namesText` and `namesData`.
 */

export interface NameFinding {
  code: 'unknown-label' | 'unknown-value' | 'unknown-attribute'
  /** What the query says: a label, an attribute, or `label = value`. */
  name: string
  value?: string
  near: string[]
}

export interface Names {
  findings: NameFinding[]
  /** Services with data in the range, by name; null when they could not be listed. */
  services: string[] | null
  /** LogQL: the names of the stream labels; null when they could not be listed. */
  labels: string[] | null
  /** LogQL: the streams the selectors match in the range; null when not counted. */
  streams: number | null
  /** The range that was looked at, when it is shorter than the query's. */
  shortened: TimeRange | null
  /** That range holds no line, or no span, whatever the query says. */
  nothing?: true
  /** Why there is nothing to say about names (the query service's words). */
  problem?: string
}

/** Values of one name looked up at once, and names looked up in one query. */
const MAX_LOOKUPS = 4
const PARALLEL = 2

export const windowNs = (r: { start: number; end: number }): WindowNs => ({ start: BigInt(Math.round(r.start * 1000)) * 1_000_000n, end: BigInt(Math.round(r.end * 1000)) * 1_000_000n })

/** A step for Loki's API: whole milliseconds. */
export const stepNs = (r: TimeRange): bigint => BigInt(Math.max(1, Math.round(r.step * 1000))) * 1_000_000n

/** What a list answer may be: names only. */
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])

// ---- LogQL ----

export interface Matcher {
  name: string
  op: '=' | '!=' | '=~' | '!~'
  value: string
}

/** The stream selectors of a LogQL query: what stands in braces, outside of strings and comments. */
export function selectorsIn(expr: string): Matcher[][] {
  const out: Matcher[][] = []
  // A string, a comment, or an opening brace: whatever comes first.
  const next = /"(?:[^"\\]|\\.)*"|`[^`]*`|#[^\n]*|\{/g
  let m: RegExpExecArray | null
  while ((m = next.exec(expr))) {
    if (m[0] !== '{') continue
    const list: Matcher[] = []
    const one = /\s*([A-Za-z_][A-Za-z0-9_]*)\s*(=~|!~|!=|=)\s*("(?:[^"\\]|\\.)*"|`[^`]*`)\s*(,?)/y
    one.lastIndex = next.lastIndex
    let k: RegExpExecArray | null
    while ((k = one.exec(expr))) {
      next.lastIndex = one.lastIndex
      list.push({ name: k[1]!, op: k[2] as Matcher['op'], value: unquote(k[3]!) })
      if (!k[4]) break
    }
    out.push(list)
  }
  return out
}

/** The text of a double-quoted or raw string literal of either language. */
function unquote(s: string): string {
  if (s[0] === '`') return s.slice(1, -1)
  try {
    return JSON.parse(s) as string
  } catch {
    return s.slice(1, -1).replace(/\\(.)/g, '$1')
  }
}

const matcherText = (l: Matcher[]): string => `{${l.map((x) => `${x.name}${x.op}${JSON.stringify(x.value)}`).join(', ')}}`

async function logNames(s: Session, expr: string, r: TimeRange): Promise<Names> {
  const { res, w } = await fitting(s, r, (x, o) => s.query.logLabels(windowNs(x), undefined, o))
  if (!res.ok) return { findings: [], services: null, labels: null, streams: null, shortened: null, problem: refusalText(res) }
  const labels = strings(res.data)
  const shortened = w === r ? null : w
  if (!labels.length) return { findings: [], services: [], labels, streams: 0, shortened, nothing: true }
  const selectors = selectorsIn(expr)
  const known = new Set(labels)
  const findings: NameFinding[] = []
  const matchers = selectors.flat()
  for (const n of new Set(matchers.filter((x) => (x.op === '=' && x.value !== '') || x.op === '=~').map((x) => x.name))) {
    if (!known.has(n)) findings.push({ code: 'unknown-label', name: n, near: didYouMean(n, labels, 3) })
  }
  const asked = [...new Set(['service_name', ...matchers.filter((x) => x.op === '=' && x.value !== '').map((x) => x.name)])].filter((n) => known.has(n)).slice(0, MAX_LOOKUPS)
  const values = await mapBounded(asked, PARALLEL, s.started + s.limits.signalDeadlineMs, async (n) => ask(s, (o) => s.query.logLabelValues(n, windowNs(w), undefined, o)))
  // Lines pushed with labels of their own need not say a service.
  let services: string[] | null = null
  asked.forEach((n, i) => {
    const v = values[i]!
    if (!v.ok || !v.value.ok) return
    const have = strings(v.value.data)
    if (n === 'service_name') services = have
    for (const x of matchers) {
      if (x.name === n && x.op === '=' && x.value !== '' && !have.includes(x.value) && !findings.some((f) => f.name === n && f.value === x.value)) findings.push({ code: 'unknown-value', name: n, value: x.value, near: near(x.value, have) })
    }
  })
  // Whether the braces match anything is asked and not concluded: a label no stream has still matches
  // when its condition holds for an empty value, and one of two selectors may find what the other does not.
  let streams: number | null = null
  const whole = selectors.filter((l) => l.length > 0).map(matcherText)
  if (whole.length) {
    const st = await ask(s, (o) => s.query.logStreams(whole, windowNs(w), o))
    if (st.ok && Array.isArray(st.data)) streams = st.data.length
  }
  return { findings, services, labels, streams, shortened }
}

// ---- TraceQL ----

/** `field = "text"` in a TraceQL query, with the field as the tag API names it. */
export function equalitiesIn(expr: string): { tag: string; value: string }[] {
  const out: { tag: string; value: string }[] = []
  // A string or a comment to step over, or a field with its value.
  const at = /"(?:[^"\\]|\\.)*"|`[^`]*`|#[^\n]*|(?<![A-Za-z0-9_.:])((?:resource|span)?\.[A-Za-z0-9_][A-Za-z0-9_.-]*|span:name|trace:rootName|trace:rootService|rootServiceName|rootName|name)\s*=\s*("(?:[^"\\]|\\.)*"|`[^`]*`)/g
  let m: RegExpExecArray | null
  while ((m = at.exec(expr))) {
    if (!m[1]) continue
    const value = unquote(m[2]!)
    if (value !== '' && !out.some((x) => x.tag === m![1] && x.value === value)) out.push({ tag: m[1], value })
  }
  return out
}

/** The attributes a TraceQL query names, with their scope ('' for an unscoped `.name`). */
export function attributesIn(expr: string): { scope: string; name: string }[] {
  const out: { scope: string; name: string }[] = []
  for (const m of bare(expr).matchAll(/(?<![A-Za-z0-9_.)\]}])(resource|span|event|link|instrumentation)?\.([A-Za-z_][A-Za-z0-9_.-]*)(?![A-Za-z0-9_.\-/:"`])/g)) {
    const a = { scope: m[1] ?? '', name: m[2]!.replace(/[.-]+$/, '') }
    if (!out.some((x) => x.scope === a.scope && x.name === a.name)) out.push(a)
  }
  return out
}

const SERVICE_TAG = 'resource.service.name'
const SERVICE_TAGS = new Set([SERVICE_TAG, '.service.name', 'rootServiceName', 'trace:rootService'])

async function traceNames(s: Session, expr: string, r: TimeRange): Promise<Names> {
  const { res, w } = await fitting(s, r, (x, o) => s.query.traceTags(x, o))
  if (!res.ok) return { findings: [], services: null, labels: null, streams: null, shortened: null, problem: refusalText(res) }
  const byScope = new Map((res.data as TempoTagScopes).scopes?.map((x) => [x.name as string, strings(x.tags)]) ?? [])
  const attributes = [...byScope].filter(([k]) => k !== 'intrinsic').flatMap(([, v]) => v)
  const shortened = w === r ? null : w
  if (!attributes.length) {
    // Spans without a single attribute still have names.
    const names = await ask(s, (o) => s.query.traceTagValues('name', w, o))
    if (names.ok && Array.isArray(names.data.tagValues) && !names.data.tagValues.length) return { findings: [], services: [], labels: null, streams: null, shortened, nothing: true }
  }
  const findings: NameFinding[] = []
  for (const a of attributesIn(expr)) {
    const have = a.scope ? (byScope.get(a.scope) ?? []) : attributes
    if (have.includes(a.name)) continue
    // The same name under another scope is the likeliest mistake.
    const elsewhere = [...byScope].filter(([k, v]) => k !== a.scope && k !== 'intrinsic' && v.includes(a.name)).map(([k]) => `${k}.${a.name}`)
    findings.push({ code: 'unknown-attribute', name: `${a.scope}.${a.name}`, near: elsewhere.length ? elsewhere : didYouMean(a.name, have, 3).map((n) => `${a.scope}.${n}`) })
  }
  const equal = equalitiesIn(expr).filter((e) => !findings.some((f) => f.name === e.tag))
  const asked = [...new Set([SERVICE_TAG, ...equal.map((e) => e.tag)])].slice(0, MAX_LOOKUPS)
  const values = await mapBounded(asked, PARALLEL, s.started + s.limits.signalDeadlineMs, async (t) => ask(s, (o) => s.query.traceTagValues(t, w, o)))
  let services: string[] | null = null
  asked.forEach((t, i) => {
    const v = values[i]!
    if (!v.ok || !v.value.ok) return
    const have = (Array.isArray(v.value.data.tagValues) ? v.value.data.tagValues : []).map((x) => (typeof x === 'string' ? x : String(x.value)))
    if (t === SERVICE_TAG) services = [...have].sort()
    for (const e of equal) if (e.tag === t && !have.includes(e.value)) findings.push({ code: 'unknown-value', name: t, value: e.value, near: near(e.value, have) })
  })
  return { findings, services, labels: null, streams: null, shortened }
}

/** Values like `value`: near spellings, else those that hold it. */
function near(value: string, have: string[]): string[] {
  const n = didYouMean(value, have, 3)
  if (n.length) return n
  const v = value.toLowerCase()
  return v.length < 3 ? [] : have.filter((x) => x.toLowerCase().includes(v)).slice(0, 3)
}

export const checkNames = (s: Session, lang: SignalLang, expr: string, r: TimeRange): Promise<Names> => (lang === 'logql' ? logNames(s, expr, r) : traceNames(s, expr, r))

// ---- as text and data ----

/** Services listed in an answer. */
const SHOWN_SERVICES = 20

const findingText = (f: NameFinding): string => {
  const what =
    f.code === 'unknown-label' ? `no log stream has the label ${cell(f.name, MAX.name)}`
    : f.code === 'unknown-attribute' ? `no span has the attribute ${cell(f.name, MAX.name)}`
    : SERVICE_TAGS.has(f.name) || f.name === 'service_name' ? `no data of a service named ${quoted(f.value)}`
    : `no data where ${cell(f.name, MAX.name)} is ${quoted(f.value)}`
  return `${what}${f.near.length ? `; near: ${f.near.map((x) => cell(x, MAX.name)).join(', ')}` : ''}`
}

/** The findings and the services as lines of a data block. */
export function namesText(n: Names): string {
  let out = ''
  for (const f of n.findings) out += `${findingText(f)}\n`
  if (n.services) out += n.services.length ? `services with data: ${n.services.slice(0, SHOWN_SERVICES).map((x) => cell(x)).join(', ')}${n.services.length > SHOWN_SERVICES ? `, and ${n.services.length - SHOWN_SERVICES} more` : ''}\n` : 'services with data: none\n'
  if (n.labels?.length && (n.services === null || n.findings.some((f) => f.code === 'unknown-label'))) out += `labels of the streams: ${n.labels.slice(0, SHOWN_SERVICES).map((x) => cell(x, MAX.name)).join(', ')}${n.labels.length > SHOWN_SERVICES ? ', …' : ''}\n`
  if (n.problem) out += `names could not be checked: ${n.problem}\n`
  return out
}

export const namesData = (n: Names): Record<string, unknown> => ({
  findings: n.findings.map((f) => ({ code: f.code, name: clean(f.name, { max: MAX.name }), ...(f.value !== undefined ? { value: clean(f.value, { max: MAX.label }) } : {}), near: f.near.map((x) => clean(x, { max: MAX.name })) })),
  services: n.services?.slice(0, 200).map((x) => clean(x, { max: MAX.label })) ?? null,
  ...(n.labels ? { labels: n.labels.slice(0, 200).map((x) => clean(x, { max: MAX.name })) } : {}),
  ...(n.problem ? { problem: n.problem } : {}),
})

/**
 * What is certain about the names of a query, for one that was not run: a sentence, or none. It does
 * not say what the query would find. A name without data may stand in a condition that must not hold,
 * on one side of an `or`, or in a `by`, and only the engine knows where it stands.
 */
export function namesSay(n: Names, lang: SignalLang): string {
  const within = n.shortened ? ` (looked at its most recent part, ${spanText(n.shortened)})` : ''
  if (n.problem) return ''
  if (n.nothing) {
    const what = lang === 'logql' ? 'logs' : 'traces'
    return n.shortened
      ? `There are no ${what} in the most recent ${spanText(n.shortened)} of this range, which is what was looked at: ask for an earlier part, or check that this signal is sent.`
      : `There are no ${what} at all in this range: widen it, or check that this signal is sent.`
  }
  if (n.findings.length) return `The query names ${n.findings.length === 1 ? 'something' : `${n.findings.length} things`} this range has no data for${within}; near names are below. A condition that needs ${n.findings.length === 1 ? 'it' : 'one of them'} finds nothing there.`
  if (n.streams === 0) return `The labels in the braces match no stream${within}.`
  return ''
}

/**
 * Where a LogQL query that makes numbers looked, when that is not the whole of its range: a sentence to
 * go before the others. The names were looked up over the range, so they do not say why it is empty.
 */
export function lookedAt(expr: string, r: TimeRange, instant: boolean): string {
  const windows = logWindows(expr)
  if (!windows.length) return ''
  const known = windows.filter((x) => x !== null)
  const longest = known.length === windows.length ? `the ${formatDuration(Math.max(...known))} before` : 'its window before'
  const offset = /\]\s*offset\s*(-?)/.exec(bare(expr))
  const empty = 'nothing there meets it. '
  if (instant) return `An instant query looks only at ${longest} ${isoOf(r.end)}${offset ? ', moved by its "offset"' : ''}: ${empty}`
  if (offset) return `With its "offset" the query looks at ${offset[1] ? 'a later' : 'an earlier'} time than the range above: ${empty}`
  const shortest = Math.min(...known)
  if (shortest < r.step) return `Each value looks only at the ${formatDuration(shortest)} before it, and there is one every ${formatDuration(r.step)}: ${empty}`
  const after = Math.round(((r.end - r.start) % r.step) * 1000) / 1000
  if (after > 0 && after < r.step) return `The last ${formatDuration(after)} of the range come after the last value, and the query looks only before it: ${empty}`
  return ''
}

/**
 * One trusted sentence on why the query found nothing, from what was looked up. It quotes no name:
 * those are in the data block. `rows` is how many lines or spans the query read; `looked` is what
 * `lookedAt` says, and then nothing is concluded from the names, which are those of the range `r`.
 */
export function emptyReason(n: Names, lang: SignalLang, expr: string, rows: number, r: TimeRange, looked = ''): string {
  if (looked) {
    const there = spanText(n.shortened ?? r)
    const names =
      n.problem ? ''
      : n.nothing ? `There are no logs at all over ${there}.`
      : n.findings.length ? `The query names ${n.findings.length === 1 ? 'something' : `${n.findings.length} things`} without data over ${there}; near names are below.`
      : n.streams === 0 ? `The labels in the braces match no stream over ${there}.`
      : n.streams !== null ? `The labels in the braces match ${plural(n.streams, 'stream')} over ${there}.`
      : ''
    return `${looked}${names}`.trimEnd()
  }
  const within = n.shortened ? ` (looked at its most recent part, ${spanText(n.shortened)})` : ''
  if (n.problem) return ''
  const said = namesSay(n, lang)
  if (said) return said
  // Which side of an operator is empty was not looked up.
  if (n.streams !== null && selectorsIn(expr).length > 1) return `The labels in its braces match ${plural(n.streams, 'stream')}${within} in all, and its parts give nothing together: ask for each alone to see which is empty.`
  // Nothing stands after the braces, or nothing was there for it to leave out.
  if (n.streams !== null && (rows === 0 || /^\s*\{[^{}]*\}\s*$/.test(bare(expr)))) return 'These streams have no line in this range.'
  if (n.streams !== null) return `The labels in the braces match ${plural(n.streams, 'stream')}${within}: what follows them leaves nothing over.`
  return `What it names has data${within}, as far as was looked up; nothing meets all its conditions together. Drop one condition at a time.`
}
