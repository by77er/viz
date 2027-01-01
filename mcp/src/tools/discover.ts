import type { TempoTagScopes } from '../../../contracts/engine'
import type { QueryOptions, Result } from '../clients'
import { LEVELS, type Level, LEVEL_LABELS, SOURCE_LABELS, isLabelName, labelOf, levelOf, nameStreams, namedBy } from '../logs'
import { type CursorState, type Item, budgetOf } from '../page'
import { type Session, mapBounded } from '../session'
import { costText, countText, durationText, plural } from '../signals'
import { type ToolResult, pagedResult } from '../tool'
import { matrixOf } from '../traces'
import { cell, clean, isExact, MAX, quoted, quotedCell } from '../untrusted'
import { type TimeRange, pinRange, rangeOf, spanText } from './common'
import { windowNs } from './names'
import { ask, fitting, refusalText, signalError } from './upstream'

/**
 * What there is to query of traces and logs (D110): `search_telemetry` with `signal` "traces" or
 * "logs". Names only, so when the limits do not allow the whole range it reads a shorter, more recent
 * one and says which; it never does that for a query.
 */

interface Search {
  tool: string
  s: Session
  args: Record<string, unknown>
  c: CursorState | null
  words: string[]
  limit: number
  maxTokens: number
}

const searchOf = (tool: string, s: Session, args: Record<string, unknown>, c: CursorState | null, fallbackTokens: number): Search => ({
  tool,
  s,
  args,
  c,
  words: wordsOf(String(args.q)),
  limit: (args.limit as number | undefined) ?? 20,
  maxTokens: budgetOf(args.max_tokens, fallbackTokens),
})

export const wordsOf = (q: string): string[] => q.toLowerCase().split(/[\s_.:{}(),"'=/]+/).filter((w) => w.length > 0)

/** Words that ask for what failed rather than for a name. */
const FAILED = /^(?:errors?|fail(?:s|ed|ing|ures?)?|exceptions?|broken)$/

/** How well names answer the words: a whole part of a name counts most. */
function score(words: string[], texts: string[], failed: boolean): number {
  let n = 0
  for (const w of words) {
    if (FAILED.test(w)) {
      if (failed) n += 1
      continue
    }
    let best = 0
    for (const t of texts) {
      const l = t.toLowerCase()
      if (l.split(/[^a-z0-9]+/).includes(w)) best = Math.max(best, 3)
      else if (l.includes(w)) best = Math.max(best, 2)
    }
    n += best
  }
  return n
}

/** Whether the example query can name it: a name that is shown changed, or cut, would find nothing. */
const canCopy = (name: string): boolean => name.length <= 100 && !name.includes('|') && isExact(name)

const within = (r: TimeRange, w: TimeRange): string => (w.start === r.start && w.end === r.end ? spanText(w) : `${spanText(w)} (the most recent part of ${spanText(r)}: all of it is more than one query may read)`)

/** A range that was shortened here is not one to widen. */
const nothingIn = (what: string, shortened: boolean): string =>
  shortened ? `There are no ${what} in the part that was looked at: give an earlier "to" for the rest.\n` : `There are no ${what} in this range: widen it, or check that ${what} are sent.\n`

// ---- traces ----

/** Attribute names listed when none matches the words. */
const SHOWN_ATTRIBUTES = 30

interface Operation {
  service: string
  name: string
  spans: number
  errors: number
  /** Seconds. Exact, both of them: TraceQL's quantiles are estimates, far off when the slow calls are few. */
  mean: number | null
  longest: number | null
}

export async function discoverTraces(tool: string, s: Session, args: Record<string, unknown>, c: CursorState | null, fallbackTokens: number): Promise<ToolResult> {
  const q = searchOf(tool, s, args, c, fallbackTokens)
  const r = rangeOf(s, args, c)
  const counted = await fitting(s, r, (x, o) => s.query.traceMetrics('{ } | count_over_time() by (resource.service.name, name, status)', x, null, o), { query: true })
  if (!counted.res.ok) throw signalError(counted.res, { lang: 'traceql', expr: '', r: counted.w, whole: r, what: 'the search' })
  const w = counted.w
  const duration = (f: string) => ask(s, (o) => s.query.traceMetrics(`{ } | ${f}(duration) by (resource.service.name, name)`, w, null, o), { query: true })
  const [mean, longest, tags] = await Promise.all([
    duration('avg_over_time'),
    duration('max_over_time'),
    ask(s, (o) => s.query.traceTags(w, o)),
  ])
  const ops = new Map<string, Operation>()
  const at = (m: Record<string, string>): Operation => {
    const service = m['resource.service.name'] ?? ''
    const name = m.name ?? ''
    const key = `${service}\u0000${name}`
    let op = ops.get(key)
    if (!op) ops.set(key, (op = { service, name, spans: 0, errors: 0, mean: null, longest: null }))
    return op
  }
  for (const x of matrixOf(counted.res.data, w.end).result) {
    const op = at(x.metric)
    const n = Number(x.values[x.values.length - 1]?.[1] ?? 0) || 0
    op.spans += n
    if (x.metric.status === 'error') op.errors += n
  }
  for (const [res, k] of [[mean, 'mean'], [longest, 'longest']] as const) {
    if (!res.ok) continue
    for (const x of matrixOf(res.data, w.end).result) {
      const v = Number(x.values[x.values.length - 1]?.[1] ?? NaN)
      at(x.metric)[k] = Number.isFinite(v) ? v : null
    }
  }
  const all = [...ops.values()].filter((x) => x.spans > 0)
  const scored = all.map((op) => ({ op, score: score(q.words, [op.service, op.name], op.errors > 0) }))
  const hits = scored.filter((x) => x.score > 0)
  // Nothing matched: what there is, is the better answer.
  const rows = (hits.length ? hits : scored).sort((a, b) => b.score - a.score || b.op.errors - a.op.errors || b.op.spans - a.op.spans || (a.op.name < b.op.name ? -1 : 1)).map((x) => x.op)
  const services = new Map<string, { spans: number; errors: number; operations: number }>()
  for (const op of all) {
    const v = services.get(op.service) ?? { spans: 0, errors: 0, operations: 0 }
    services.set(op.service, { spans: v.spans + op.spans, errors: v.errors + op.errors, operations: v.operations + 1 })
  }
  const byService = [...services].sort((a, b) => b[1].errors - a[1].errors || b[1].spans - a[1].spans)
  const attributes = tags.ok ? ((tags.data as TempoTagScopes).scopes ?? []).filter((x) => x.name !== 'intrinsic').flatMap((x) => (x.tags ?? []).map((t) => `${x.name}.${t}`)) : []
  const named = attributes.filter((a) => score(q.words, [a], false) > 0)

  const items = rows.slice(0, q.limit).map((op, i): Item => ({
    key: `o${i}`,
    text: `${cell(op.service, 80) || '(no service)'} | ${cell(op.name, 160) || '(no name)'} | ${countText(op.spans)} | ${countText(op.errors)} | ${op.mean === null ? '-' : durationText(op.mean * 1e9)} | ${op.longest === null ? '-' : durationText(op.longest * 1e9)}\n`,
    data: { service: clean(op.service, { max: MAX.label }) || null, operation: clean(op.name, { max: MAX.label }), spans: op.spans, errors: op.errors, meanMs: op.mean === null ? null : op.mean * 1000, longestMs: op.longest === null ? null : op.longest * 1000 },
  }))
  const first = rows.find((x) => canCopy(x.service) && canCopy(x.name))
  const example = first ? `{ resource.service.name = ${quoted(first.service)}${first.name ? ` && name = ${quoted(first.name)}` : ''}${first.errors ? ' && status = error' : ''} }` : null
  const total = all.reduce((a, x) => a + x.spans, 0)
  const errors = all.reduce((a, x) => a + x.errors, 0)
  const prelude =
    `services: ${byService.slice(0, 20).map(([name, x]) => `${cell(name, 80) || '(no service)'} ${plural(x.spans, 'span')}${x.errors ? `, ${plural(x.errors, 'error')}` : ''}`).join('; ') || 'none'}${byService.length > 20 ? `; ${byService.length - 20} more` : ''}\n` +
    (tags.ok ? `attributes${named.length ? ' that match' : ''}: ${(named.length ? named : attributes).slice(0, SHOWN_ATTRIBUTES).map((x) => cell(x, 80)).join(', ') || 'none'}${(named.length ? named : attributes).length > SHOWN_ATTRIBUTES ? ', …' : ''}\n` : `attributes could not be listed: ${refusalText(tags)}\n`) +
    (example ? `example: ${clean(example, { kind: 'expr', max: MAX.text })}\n` : '') +
    (items.length ? 'operations:\n' : '')
  return pagedResult({
    tool,
    s,
    args,
    maxTokens: q.maxTokens,
    header:
      `search_telemetry: traces over ${within(r, w)}: ${plural(services.size, 'service')}, ${plural(all.length, 'operation')}, ${plural(total, 'span')}, ${countText(errors)} failed. ` +
      (all.length === 0 ? nothingIn('traces', w.start > r.start) : `${hits.length ? `${plural(hits.length, 'operation')} match${hits.length === 1 ? 'es' : ''} the words${hits.length > q.limit ? `, the best ${q.limit} listed` : ''}` : `No operation has these words; ${rows.length > q.limit ? `the ${q.limit} with most errors, then most spans, are` : 'all are'} listed`}.\nColumns: service | operation (span name) | spans | errors | mean duration | longest\n`),
    items,
    offset: c?.o ?? 0,
    pinned: pinRange(w),
    prelude: (c?.o ?? 0) === 0 ? prelude : '',
    footer: () => (example ? 'Next: query with "lang": "traceql", for example with the example above; get_trace reads one trace it finds.\n' : '') + costText(s.usage),
    meta: { signal: 'traces', matches: hits.length, range: { start: w.start, end: w.end }, shortened: w !== r },
    data: {
      services: byService.slice(0, 100).map(([name, x]) => ({ service: clean(name, { max: MAX.label }) || null, ...x })),
      attributes: (named.length ? named : attributes).slice(0, 200).map((x) => clean(x, { max: MAX.name })),
      example: example ? clean(example, { kind: 'expr', max: MAX.text }) : null,
    },
  })
}

// ---- logs ----

/** Labels sources are named by at most, each with a query that counts its lines, and how many of those run at once. */
const MAX_NAMED_BY = 6
const COUNTS_AT_ONCE = 3
/** Label names the streams are looked for by, at most. */
const MAX_LABELS_ASKED = 500

interface Source {
  label: string
  value: string
  streams: number
  /** Null when they could not be counted. */
  lines: number | null
  levels: Partial<Record<Level, number>>
  /** The label and value that failed lines say their level with, for the example. */
  failed: [string, string] | null
  labels: Map<string, Set<string>>
}

/**
 * What writes logs in the range, from the streams themselves: every stream is listed under the label
 * that names it (`nameStreams`), and lines that could not be counted are said to be missing. An agent
 * takes "there are no logs" for the end of the matter, so that is said only when no stream has a label.
 */
export async function discoverLogs(tool: string, s: Session, args: Record<string, unknown>, c: CursorState | null, fallbackTokens: number): Promise<ToolResult> {
  const q = searchOf(tool, s, args, c, fallbackTokens)
  const r = rangeOf(s, args, c)
  const failed = (res: Extract<Result<unknown>, { ok: false }>, w: TimeRange) => signalError(res, { lang: 'logql', expr: '', r: w, whole: r, what: 'the search' })
  const named = await fitting(s, r, (x, o) => s.query.logLabels(windowNs(x), undefined, o))
  if (!named.res.ok) throw failed(named.res, named.w)
  const labels = (Array.isArray(named.res.data) ? named.res.data : []).filter((x) => typeof x === 'string')
  // One selector per label name finds every stream, whatever its labels are.
  const usable = labels.filter(isLabelName)
  const asked = [...SOURCE_LABELS.filter((l) => usable.includes(l)), ...usable.filter((l) => !SOURCE_LABELS.includes(l))].slice(0, MAX_LABELS_ASKED)
  const list = (x: TimeRange, o: QueryOptions) => s.query.logStreams(asked.map((l) => `{${l}=~".+"}`), windowNs(x), o)
  const found = asked.length ? await fitting(s, named.w, list) : null
  if (found && !found.res.ok) throw failed(found.res, found.w)
  let streams = found?.res.ok ? found.res.data : []
  let w = found?.w ?? named.w
  const { by } = nameStreams(streams, MAX_NAMED_BY)

  // Lines are counted where the limits allow it: the same lines a query would have to hold.
  const count = (i: number, over: TimeRange, tries: number) =>
    fitting(s, over, (x, o) => s.query.logsAt(`sum by (${[...new Set([by[i]!, ...LEVEL_LABELS, 'severity_number'])].join(', ')}) (count_over_time(${namedBy(by, i)}[${Math.max(1, Math.round((x.end - x.start) * 1000))}ms]))`, windowNs(x).end - 1n, o), { query: true, tries })
  const each = <T>(run: (i: number) => Promise<T>) => mapBounded(by.map((_, i) => i), COUNTS_AT_ONCE, s.started + s.limits.signalDeadlineMs, run)
  const first = await each((i) => count(i, w, 4))
  // One range for all that is said: the shortest that was counted.
  for (const n of first) if (n.ok && n.value.res.ok && n.value.w.start > w.start) w = n.value.w
  const counts = await each((i) => {
    const n = first[i]!
    return n.ok && n.value.w.start >= w.start ? Promise.resolve(n.value) : count(i, w, 1)
  })
  if (found && w.start > found.w.start) {
    const again = await ask(s, (o) => list(w, o))
    if (again.ok) streams = again.data
  }

  const sources = new Map<string, Source>()
  const sourceOf = (label: string, value: string): Source => {
    const key = `${label}\u0000${value}`
    let x = sources.get(key)
    if (!x) sources.set(key, (x = { label, value, streams: 0, lines: 0, levels: {}, failed: null, labels: new Map() }))
    return x
  }
  const left: Record<string, string>[] = []
  for (const m of streams) {
    const label = by.find((l) => labelOf(m, l))
    if (!label) {
      left.push(m)
      continue
    }
    const x = sourceOf(label, labelOf(m, label))
    x.streams++
    for (const [k, v] of Object.entries(m)) {
      const set = x.labels.get(k)
      if (set) set.add(v)
      else x.labels.set(k, new Set([v]))
    }
  }
  const uncounted: { label: string; why: string }[] = []
  counts.forEach((n, i) => {
    const res = n.ok ? n.value.res : null
    if (!res?.ok || res.data.resultType !== 'vector') {
      uncounted.push({ label: by[i]!, why: res && !res.ok ? refusalText(res) : 'this call had no time left' })
      for (const x of sources.values()) if (x.label === by[i]) x.lines = null
      return
    }
    for (const x of res.data.result) {
      const value = labelOf(x.metric, by[i]!)
      if (!value) continue
      const src = sourceOf(by[i]!, value)
      const lines = Number(x.value[1]) || 0
      const level = levelOf(x.metric)
      src.lines = (src.lines ?? 0) + lines
      src.levels[level] = (src.levels[level] ?? 0) + lines
      const said = LEVEL_LABELS.find((l) => x.metric[l])
      if (said && (level === 'error' || (level === 'fatal' && !src.failed))) src.failed = [said, x.metric[said]!]
    }
  })
  const all = [...sources.values()]
  const bad = (x: Source): number => (x.levels.fatal ?? 0) + (x.levels.error ?? 0)
  const scored = all.map((x) => ({ x, score: score(q.words, [x.value, ...[...x.labels].flatMap(([k, v]) => [k, ...[...v].slice(0, 20)])], bad(x) > 0) }))
  const hits = scored.filter((x) => x.score > 0)
  const rows = (hits.length ? hits : scored).sort((a, b) => b.score - a.score || bad(b.x) - bad(a.x) || (b.x.lines ?? 0) - (a.x.lines ?? 0) || (a.x.value < b.x.value ? -1 : 1)).map((x) => x.x)
  const items = rows.slice(0, q.limit).map((x, i): Item => {
    const own = [...x.labels].filter(([k]) => k !== x.label).sort((a, b) => a[1].size - b[1].size || (a[0] < b[0] ? -1 : 1))
    return {
      key: `s${i}`,
      text: `${cell(x.label, 80)}=${quotedCell(x.value, 120)} | ${countText(x.streams)} | ${x.lines === null ? '-' : countText(x.lines)} | ${LEVELS.filter((l) => x.levels[l]).map((l) => `${l === 'other' ? 'no level' : l} ${countText(x.levels[l]!)}`).join(', ') || '-'} | ${own.slice(0, 10).map(([k, v]) => (v.size === 1 ? `${cell(k, 60)}=${cell([...v][0]!, 60)}` : `${cell(k, 60)}(${v.size})`)).join(' ')}${own.length > 10 ? ' …' : ''}\n`,
      data: { label: clean(x.label, { max: MAX.name }), value: clean(x.value, { max: MAX.label }), streams: x.streams, lines: x.lines, levels: x.levels, labels: Object.fromEntries(own.slice(0, 50).map(([k, v]) => [clean(k, { max: MAX.name }), v.size === 1 ? clean([...v][0]!, { max: MAX.label }) : v.size])) },
    }
  })
  const best = rows.find((x) => canCopy(x.value))
  const example = best ? `{${best.label}=${quoted(best.value)}}${best.failed && canCopy(best.failed[1]) ? ` | ${best.failed[0]}=${quoted(best.failed[1])}` : ' |= "text to find"'}` : null
  const total = all.reduce((a, x) => a + (x.lines ?? 0), 0)
  const counted = all.filter((x) => x.lines !== null).length
  const names = (l: string[]) => `${l.slice(0, 40).map((x) => cell(x, 80)).join(', ') || 'none'}${l.length > 40 ? ', …' : ''}`
  const prelude =
    `labels: ${names(labels)}\n` +
    (left.length ? `labels of the ${plural(left.length, 'stream')} without a source: ${names([...new Set(left.flatMap((m) => Object.keys(m)))].sort())}\n` : '') +
    uncounted.map((x) => `lines could not be counted for ${cell(x.label, 80)}: ${x.why}\n`).join('') +
    (example ? `example: ${clean(example, { kind: 'expr', max: MAX.text })}\n` : '') +
    (items.length ? 'sources:\n' : '')
  return pagedResult({
    tool,
    s,
    args,
    maxTokens: q.maxTokens,
    header:
      `search_telemetry: logs over ${within(r, w)}: ${plural(all.length, 'source')}, ${plural(all.reduce((a, x) => a + x.streams, 0), 'stream')}${counted === 0 && all.length ? '' : `, ${plural(total, 'line')}`}${uncounted.length ? ` (${counted ? `of ${plural(counted, 'source')}; ` : ''}the lines of ${countText(all.length - counted)} could not be counted)` : ''}. ` +
      (left.length ? `${plural(left.length, 'more stream')} ${left.length === 1 ? 'is' : 'are'} not among them, nor in these counts: their labels are below. ` : '') +
      (usable.length > asked.length ? `Only streams with one of ${countText(asked.length)} of the ${countText(usable.length)} label names were looked for. ` : '') +
      (labels.length === 0 ? nothingIn('logs', w.start > r.start) : all.length === 0 ? 'No stream could be listed by the labels below; query them with one in the braces.\n' : `${hits.length ? `${plural(hits.length, 'source')} match${hits.length === 1 ? 'es' : ''} the words${hits.length > q.limit ? `, the best ${q.limit} listed` : ''}` : `No source has these words; ${rows.length > q.limit ? `the ${q.limit} with most errors, then most lines, are` : 'all are'} listed`}.\nColumns: source | streams | lines | lines by level | labels (value, or how many)\n`),
    items,
    offset: c?.o ?? 0,
    pinned: pinRange(w),
    prelude: (c?.o ?? 0) === 0 ? prelude : '',
    footer: () => (example ? 'Next: query with "lang": "logql", for example with the example above. Fields inside a line (JSON, key=value) are read with | json or | logfmt.\n' : '') + costText(s.usage),
    meta: { signal: 'logs', matches: hits.length, range: { start: w.start, end: w.end }, shortened: w.start !== r.start, streams: streams.length, streamsWithoutSource: left.length, sourcesNotCounted: all.length - counted },
    data: { labels: labels.slice(0, 200).map((x) => clean(x, { max: MAX.name })), example: example ? clean(example, { kind: 'expr', max: MAX.text }) : null },
  })
}
