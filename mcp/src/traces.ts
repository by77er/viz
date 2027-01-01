import type { OtlpAnyValue, OtlpKeyValue, OtlpTrace, TempoInstantMetricsResponse, TempoMetricsResponse } from '../../contracts/engine'
import { idFromBase64, nsOf } from './signals'
import { MAX, cleanDeep } from './untrusted'

/**
 * One trace as get_trace reads it (D110): its spans as a tree, where its time went (the critical
 * path), which of its errors came first, and which spans to show of a trace that is too large to
 * show whole. Pure; the text is made in tools/trace.ts.
 *
 * A trace is what clients sent: spans can be missing, sent twice, have one id, or name each other as
 * parents in a circle. Nothing here recurses, and every span is reachable from a root afterwards.
 */

export type Attr = [name: string, value: string]

export interface TraceSpan {
  /** Place in start order. */
  i: number
  /** 16 hexadecimal digits, or '' when the client sent none that is valid. */
  id: string
  parentId: string
  name: string
  kind: 'internal' | 'server' | 'client' | 'producer' | 'consumer' | ''
  service: string
  start: bigint
  end: bigint
  error: boolean
  statusMessage: string
  attrs: Attr[]
  resource: Attr[]
  scope: string
  events: { time: bigint; name: string; attrs: Attr[] }[]
  links: { traceId: string; spanId: string; attrs: Attr[] }[]
  /** Attributes, events and links the client says it left out. */
  dropped: { attributes: number; events: number; links: number }
  /** Index of the parent; null for a root. */
  parent: number | null
  /** Indexes of the children, in start order. */
  children: number[]
}

export interface Trace {
  /** In start order. */
  spans: TraceSpan[]
  roots: number[]
  /** Roots that name a parent the trace does not hold. */
  orphans: number
  start: bigint
  end: bigint
}

// ---- values ----

/**
 * An OTLP value as text: a string as it is, a list or a map as JSON. The strings inside a list or a map
 * are cleaned here, before they are quoted; whoever shows the text cleans the rest, as with any string.
 */
export function valueText(v: OtlpAnyValue | undefined): string {
  const x = plainValue(v, 0)
  return typeof x === 'string' ? x : x === null || x === undefined ? '' : typeof x === 'object' ? JSON.stringify(cleanDeep(x, MAX.long)) : String(x)
}

function plainValue(v: OtlpAnyValue | undefined, depth: number): unknown {
  if (typeof v !== 'object' || v === null || depth > 8) return null
  const o = v as Record<string, unknown>
  if ('stringValue' in o) return String(o.stringValue)
  // Kept as the digits that were sent: an int64 does not fit a number.
  if ('intValue' in o) return depth === 0 ? String(o.intValue) : Number(o.intValue)
  if ('doubleValue' in o) return o.doubleValue
  if ('boolValue' in o) return o.boolValue === true
  if ('bytesValue' in o) return String(o.bytesValue)
  if ('arrayValue' in o) return ((o.arrayValue as { values?: OtlpAnyValue[] } | null)?.values ?? []).map((x) => plainValue(x, depth + 1))
  if ('kvlistValue' in o) return Object.fromEntries(((o.kvlistValue as { values?: OtlpKeyValue[] } | null)?.values ?? []).map((x) => [String(x.key), plainValue(x.value, depth + 1)]))
  return null
}

const attrsOf = (kv: OtlpKeyValue[] | undefined): Attr[] => (Array.isArray(kv) ? kv.map((x) => [String(x?.key ?? ''), valueText(x?.value)] as Attr) : [])

/** The first of `names` the attributes have a value for. */
export function attr(attrs: Attr[], ...names: string[]): string | undefined {
  for (const n of names) {
    const hit = attrs.find(([k, v]) => k === n && v !== '')
    if (hit) return hit[1]
  }
  return undefined
}

// ---- the tree ----

const KINDS: Record<string, TraceSpan['kind']> = { SPAN_KIND_INTERNAL: 'internal', SPAN_KIND_SERVER: 'server', SPAN_KIND_CLIENT: 'client', SPAN_KIND_PRODUCER: 'producer', SPAN_KIND_CONSUMER: 'consumer' }
const count = (v: unknown): number => (typeof v === 'number' && Number.isSafeInteger(v) && v > 0 ? v : 0)

/** The trace of a query service answer. */
export function traceOf(t: OtlpTrace): Trace {
  const spans: TraceSpan[] = []
  for (const b of t.batches ?? []) {
    const resource = attrsOf(b.resource?.attributes)
    const service = attr(resource, 'service.name') ?? ''
    for (const ss of b.scopeSpans ?? []) {
      const scope = [ss.scope?.name, ss.scope?.version].filter(Boolean).join(' ')
      for (const s of ss.spans ?? []) {
        const start = nsOf(s.startTimeUnixNano) ?? 0n
        const end = nsOf(s.endTimeUnixNano) ?? start
        spans.push({
          i: 0,
          id: idFromBase64(s.spanId, 8),
          parentId: idFromBase64(s.parentSpanId, 8),
          name: String(s.name ?? ''),
          kind: KINDS[s.kind] ?? '',
          service,
          start,
          // A clock that went backwards: the span took no time that can be shown.
          end: end < start ? start : end,
          error: s.status?.code === 'STATUS_CODE_ERROR',
          statusMessage: String(s.status?.message ?? ''),
          attrs: attrsOf(s.attributes),
          resource,
          scope,
          events: (s.events ?? []).map((e) => ({ time: nsOf(e.timeUnixNano) ?? start, name: String(e.name ?? ''), attrs: attrsOf(e.attributes) })),
          links: (s.links ?? []).map((l) => ({ traceId: idFromBase64(l.traceId, 16), spanId: idFromBase64(l.spanId, 8), attrs: attrsOf(l.attributes) })),
          dropped: { attributes: count(s.droppedAttributesCount), events: count(s.droppedEventsCount), links: count(s.droppedLinksCount) },
          parent: null,
          children: [],
        })
      }
    }
  }
  spans.sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
  spans.forEach((s, i) => (s.i = i))

  const byId = new Map<string, number>()
  for (const s of spans) if (s.id && !byId.has(s.id)) byId.set(s.id, s.i)
  let orphans = 0
  for (const s of spans) {
    if (!s.parentId) continue
    const p = byId.get(s.parentId)
    // A span that shares its id with its parent (client and server side of one call, sent with one id) hangs under the first of the two.
    if (p === undefined) orphans++
    else if (p !== s.i) s.parent = p
  }
  // Break circles: follow parents from every span; one met again on the same walk starts a circle.
  const seen = new Uint8Array(spans.length) // 0: not walked, 1: on this walk, 2: done
  for (const s of spans) {
    const walk: number[] = []
    let at: number | null = s.i
    while (at !== null && seen[at] === 0) {
      seen[at] = 1
      walk.push(at)
      at = spans[at]!.parent
    }
    if (at !== null && seen[at] === 1) {
      // The earliest span of the circle becomes a root.
      const circle = walk.slice(walk.indexOf(at))
      spans[Math.min(...circle)]!.parent = null
    }
    for (const i of walk) seen[i] = 2
  }
  for (const s of spans) if (s.parent !== null) spans[s.parent]!.children.push(s.i)
  const roots = spans.filter((s) => s.parent === null).map((s) => s.i)
  const start = spans.reduce((a, s) => (s.start < a ? s.start : a), spans[0]?.start ?? 0n)
  const end = spans.reduce((a, s) => (s.end > a ? s.end : a), spans[0]?.end ?? 0n)
  return { spans, roots, orphans, start, end }
}

export const durationNs = (s: { start: bigint; end: bigint }): number => Number(s.end - s.start)

/** The root that covers most of the trace: the one its duration and its critical path are of. */
export const mainRoot = (t: Trace): number | null => t.roots.reduce<number | null>((a, i) => (a === null || durationNs(t.spans[i]!) > durationNs(t.spans[a]!) ? i : a), null)

/** The spans of the parent chain, nearest first. */
export function ancestors(t: Trace, i: number): number[] {
  const out: number[] = []
  for (let p = t.spans[i]!.parent; p !== null; p = t.spans[p]!.parent) out.push(p)
  return out
}

// ---- errors ----

/** Failed spans none of whose direct children failed: where the errors of the trace start. In start order. */
export function errorOrigins(t: Trace): number[] {
  return t.spans.filter((s) => s.error && !s.children.some((c) => t.spans[c]!.error)).map((s) => s.i)
}

// ---- the critical path ----

export interface Segment {
  span: number
  from: bigint
  to: bigint
}

/**
 * Where the time of `root` went: the stretches of time, in order and without a gap, each with the
 * span that was being waited for. From the end backwards: at any moment the span waited for is the
 * child that was the last to finish, and only what no child covers is the span's own time. Of children
 * that overlap, the one that finishes later counts back to its own start, and before that the other,
 * though it was still running then. The lengths add up to the root's duration. A child that outlives
 * its parent counts up to the parent's end.
 */
export function criticalPath(t: Trace, root: number): Segment[] {
  const out: Segment[] = []
  const add = (span: number, from: bigint, to: bigint) => {
    if (to > from) out.push({ span, from, to })
  }
  interface Frame {
    span: number
    lo: bigint
    /** Everything after this is accounted for. */
    at: bigint
    /** Children that overlap the frame, last to finish first. */
    kids: { i: number; start: bigint; end: bigint }[]
    /** The children before this one are accounted for: they start at `at` or later. */
    k: number
  }
  const frame = (span: number, lo: bigint, hi: bigint): Frame => {
    const kids = t.spans[span]!.children
      .map((i) => {
        const c = t.spans[i]!
        return { i, start: c.start < lo ? lo : c.start, end: c.end > hi ? hi : c.end }
      })
      .filter((c) => c.end > c.start)
      .sort((a, b) => (a.end > b.end ? -1 : a.end < b.end ? 1 : a.start < b.start ? -1 : a.start > b.start ? 1 : a.i - b.i))
    return { span, lo, at: hi, kids, k: 0 }
  }
  const r = t.spans[root]!
  const stack: Frame[] = [frame(root, r.start, r.end)]
  while (stack.length) {
    const f = stack[stack.length - 1]!
    let next: Frame['kids'][number] | undefined
    while (f.k < f.kids.length && !next) {
      const c = f.kids[f.k++]!
      // One that ran on beside the later one is waited for up to where that one started.
      if (c.start < f.at) next = c.end <= f.at ? c : { ...c, end: f.at }
    }
    if (!next) {
      add(f.span, f.lo, f.at)
      stack.pop()
      continue
    }
    add(f.span, next.end, f.at)
    f.at = next.start
    stack.push(frame(next.i, next.start, next.end))
  }
  return out.reverse()
}

/** Time on the critical path per span. */
export function pathTime(path: Segment[]): Map<number, number> {
  const out = new Map<number, number>()
  for (const s of path) out.set(s.span, (out.get(s.span) ?? 0) + Number(s.to - s.from))
  return out
}

// ---- which spans to show ----

export interface Kept {
  span: number
  /** The kept span it is shown under, and how many spans between the two are not shown. */
  under: number | null
  skipped: number
  depth: number
}

/** Spans of one service and name that are not shown one by one, under the kept span they belong to. */
export interface SpanGroup {
  under: number | null
  depth: number
  service: string
  name: string
  spans: number
  errors: number
  /** Nanoseconds: the longest, and all together. */
  longest: number
  total: number
}

/** Put a span into the group of its service and name. */
function tally(groups: Map<string, SpanGroup>, s: TraceSpan, under: number | null): SpanGroup {
  const key = `${s.service}\u0000${s.name}`
  const d = durationNs(s)
  const g = groups.get(key) ?? { under, depth: 0, service: s.service, name: s.name, spans: 0, errors: 0, longest: 0, total: 0 }
  g.spans++
  g.total += d
  g.longest = Math.max(g.longest, d)
  if (s.error) g.errors++
  groups.set(key, g)
  return g
}

/** Groups in the order to show them: with errors first, then by time. */
const ranked = (groups: Map<string, SpanGroup> | undefined): SpanGroup[] =>
  [...(groups?.values() ?? [])].sort((a, b) => b.errors - a.errors || b.total - a.total || b.spans - a.spans || (a.name < b.name ? -1 : 1))

/** What is counted together because there is no row for it: how much, and what it is when that is up to three things. */
const restOf = (rest: SpanGroup[]) => ({
  spans: rest.reduce((a, g) => a + g.spans, 0),
  errors: rest.reduce((a, g) => a + g.errors, 0),
  kinds: rest.length,
  names: rest.length <= NAMED_KINDS ? rest.map((g) => ({ service: g.service, name: g.name })) : [],
})

/** Kinds of spans named in the line that counts the rest. */
const NAMED_KINDS = 3
/** From this many on, equal children of a span are one line. */
const ALIKE = 4
/** Failed children of one span shown one by one. */
const SHOWN_FAILED = 20

export type ChildRow = { kind: 'span'; span: number } | ({ kind: 'group'; /** The longest of them. */ span: number } & SpanGroup) | ({ kind: 'rest' } & ReturnType<typeof restOf>)

/**
 * The children of one span in at most `max` rows: those that failed first, each; then those there are few
 * of, in start order; then the others, counted by service and name, those that took most first.
 */
export function childrenOf(t: Trace, i: number, max: number): ChildRow[] {
  const all = t.spans[i]!.children.map((c) => t.spans[c]!)
  const each = all.filter((x) => x.error).slice(0, SHOWN_FAILED)
  const shown = new Set(each.map((x) => x.i))
  // What failed beyond that is a group of its own: it is not equal to what went well.
  const groups = [new Map<string, SpanGroup>(), new Map<string, SpanGroup>()]
  const longest = new Map<SpanGroup, TraceSpan>()
  const groupOf = new Map<number, SpanGroup>()
  for (const x of all) {
    if (shown.has(x.i)) continue
    const g = tally(groups[x.error ? 0 : 1]!, x, i)
    groupOf.set(x.i, g)
    const top = longest.get(g)
    if (!top || durationNs(x) > durationNs(top)) longest.set(g, x)
  }
  const many = groups.flatMap(ranked).filter((g) => g.spans >= ALIKE)
  const lines = many.slice(0, Math.floor(max / 2))
  const few = all.filter((x) => (groupOf.get(x.i)?.spans ?? ALIKE) < ALIKE)
  const singles = few.slice(0, Math.max(0, max - each.length - lines.length - 1))
  const left = new Map<string, SpanGroup>()
  for (const x of few.slice(singles.length)) tally(left, x, i)
  const rest = [...many.slice(lines.length), ...ranked(left)]
  return [
    ...[...each, ...singles].map((x): ChildRow => ({ kind: 'span', span: x.i })),
    ...lines.map((g): ChildRow => ({ kind: 'group', ...g, span: longest.get(g)!.i })),
    ...(rest.length ? [{ kind: 'rest' as const, ...restOf(rest) }] : []),
  ]
}

export interface Outline {
  /** In the order to show them: depth first, by start; the groups of a span after its kept children. */
  rows: ({ kind: 'span' } & Kept | { kind: 'group' } & SpanGroup | { kind: 'rest'; under: number | null; depth: number; spans: number; errors: number; kinds: number; names: { service: string; name: string }[] })[]
  kept: number
}

/** Ancestors kept with a span: the nearest ones; further ones are counted. */
const KEPT_ANCESTORS = 3
/** Groups shown under one span; the rest are counted together. */
const SHOWN_GROUPS = 3
/** A span is shown for its time only when that is at least one part in this many of the trace's. */
const WORTH = 200
/** Of the children of one span that have one service and name, how many are shown for their length. */
const SAME_NAME = 3

/**
 * At most `max` spans of the trace, chosen to answer "what failed" and "where did the time go", in
 * this order: the roots, where errors start, the critical path by time, then the longest. Every other
 * span is counted once, in a group under its nearest shown ancestor. In a trace that is larger than
 * `max`, a span that took next to none of the time is only counted, and so are the fourth and
 * further of many alike: forty workers are three and a count.
 */
export function outline(t: Trace, max: number, first: { origins: number[]; path: Map<number, number> }): Outline {
  const kept = new Set<number>()
  const keep = (i: number) => {
    if (kept.has(i) || kept.size >= max) return
    kept.add(i)
    let n = 0
    for (let p = t.spans[i]!.parent; p !== null && n < KEPT_ANCESTORS && !kept.has(p) && kept.size < max; p = t.spans[p]!.parent, n++) kept.add(p)
  }
  const byDuration = (a: number, b: number) => durationNs(t.spans[b]!) - durationNs(t.spans[a]!) || a - b
  if (t.spans.length <= max) for (const s of t.spans) kept.add(s.i)
  else {
    const main = mainRoot(t)
    if (main !== null) keep(main)
    for (const i of [...t.roots].sort(byDuration).slice(0, Math.max(1, Math.floor(max / 6)))) keep(i)
    for (const i of first.origins.slice(0, Math.max(1, Math.floor(max / 6)))) keep(i)
    const worth = main === null ? 0 : durationNs(t.spans[main]!) / WORTH
    for (const [i, ns] of [...first.path.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0]).slice(0, Math.max(1, Math.floor(max / 4)))) if (ns >= worth) keep(i)
    const alike = new Map<string, number>()
    for (const i of t.spans.map((x) => x.i).sort(byDuration)) {
      const s = t.spans[i]!
      if (kept.size >= max || durationNs(s) < worth) break
      const key = `${s.parent}\u0000${s.service}\u0000${s.name}`
      const n = alike.get(key) ?? 0
      if (n >= SAME_NAME) continue
      alike.set(key, n + 1)
      keep(i)
    }
  }

  // The nearest kept ancestor of every span, without walking a long chain twice.
  const home = new Int32Array(t.spans.length).fill(-2) // -2: not known, -1: none
  const skipped = new Int32Array(t.spans.length)
  for (const s of t.spans) {
    const walk: number[] = []
    let at: number | null = s.i
    while (at !== null && home[at] === -2) {
      walk.push(at)
      const p: number | null = t.spans[at]!.parent
      if (p === null) {
        home[at] = -1
        break
      }
      if (kept.has(p)) {
        home[at] = p
        break
      }
      at = p
    }
    for (let k = walk.length - 1; k >= 0; k--) {
      const i = walk[k]!
      if (home[i] !== -2) continue
      const p = t.spans[i]!.parent!
      home[i] = home[p]!
      skipped[i] = skipped[p]! + 1
    }
  }
  const underOf = (i: number): number | null => (home[i] === -1 ? null : home[i]!)

  const keptUnder = new Map<number | null, number[]>()
  const groupsUnder = new Map<number | null, Map<string, SpanGroup>>()
  for (const s of t.spans) {
    const under = underOf(s.i)
    if (kept.has(s.i)) {
      const l = keptUnder.get(under)
      if (l) l.push(s.i)
      else keptUnder.set(under, [s.i])
      continue
    }
    let g = groupsUnder.get(under)
    if (!g) groupsUnder.set(under, (g = new Map()))
    tally(g, s, under)
  }

  const rows: Outline['rows'] = []
  const groups = (under: number | null, depth: number) => {
    const all = ranked(groupsUnder.get(under))
    for (const g of all.slice(0, SHOWN_GROUPS)) rows.push({ kind: 'group', ...g, depth })
    const rest = all.slice(SHOWN_GROUPS)
    if (rest.length) rows.push({ kind: 'rest', under, depth, ...restOf(rest) })
  }
  // Depth first without recursion: a span to show, or the groups that end its children.
  const stack: ({ span: number; depth: number } | { groupsOf: number | null; depth: number })[] = [{ groupsOf: null, depth: 0 }]
  for (const i of [...(keptUnder.get(null) ?? [])].reverse()) stack.push({ span: i, depth: 0 })
  while (stack.length) {
    const x = stack.pop()!
    if ('groupsOf' in x) {
      groups(x.groupsOf, x.depth)
      continue
    }
    rows.push({ kind: 'span', span: x.span, under: underOf(x.span), skipped: skipped[x.span]!, depth: x.depth })
    stack.push({ groupsOf: x.span, depth: x.depth + 1 })
    for (const c of [...(keptUnder.get(x.span) ?? [])].reverse()) stack.push({ span: c, depth: x.depth + 1 })
  }
  return { rows, kept: kept.size }
}

// ---- numbers of a TraceQL metrics query ----

/**
 * Tempo's metrics answer as the matrix the number tools digest: labels as text, times in seconds, points in order.
 * An answer at one time has one number a series and no time: it is the range's, which ends at `end`.
 */
export function matrixOf(r: TempoMetricsResponse | TempoInstantMetricsResponse, end: number): { resultType: 'matrix'; result: { metric: Record<string, string>; values: [number, string][] }[] } {
  return {
    resultType: 'matrix',
    result: (r.series ?? []).map((s) => ({
      metric: Object.fromEntries(attrsOf(s.labels)),
      values: 'value' in s ? [[end, String(s.value)]] : (s.samples ?? []).map((x) => [Number(x.timestampMs) / 1000, String(x.value)] as [number, string]).sort((a, b) => a[0] - b[0]),
    })),
  }
}
