/**
 * Log lines that say the same thing with different values, as one pattern: `payment failed for
 * order 812` and `payment failed for order 4411` are `payment failed for order <_>`.
 *
 * A pattern is written as LogQL's pattern filter writes one (`|> "…<_>…"`, `<_>` is any text), so an
 * agent can use what it reads here in its next query. Pure and deterministic: the same lines give
 * the same patterns, whatever their order.
 *
 * How lines are grouped, in order:
 * 1. Of a structured line (JSON or key=value) only the fields that hold a message or an error are
 *    kept: the rest of such a line is values.
 * 2. What is plainly a value becomes a hole: ids, times, addresses, numbers with their unit.
 * 3. Lines that differ in one word are joined when at least `MIN_WORDS` different words appear in
 *    that place. Two are not enough: `cache hit` and `cache miss` say different things.
 * 4. Lines of one shape that share most of their words are joined, again only when there are at
 *    least `MIN_WORDS` of them.
 *
 * Every line matches the pattern it is counted under (test/patterns.test.ts, and against the query
 * service's own `|>` in test/real/).
 */

import { ANSI } from './logs'

/** Different words in one place that make it a value. */
export const MIN_WORDS = 3
/** Characters of a line that are looked at; the rest is a hole. */
const MAX_LINE = 1000
/** Words of a line that are compared; the rest is a hole. */
const MAX_WORDS = 60
/** The share of words lines of one shape must have in common to be joined, and how many words they need (rule 4). */
const SAME_SHARE = 0.5
const MIN_COMPARED_WORDS = 6
/** Bounds on the work: groups rule 3 looks at, most lines first, and patterns a group is compared with in rule 4. */
const MAX_GROUPS = 2000
const MAX_COMPARED = 50

/** Literal text, or null for a hole. Never two holes in a row. */
export type Parts = (string | null)[]

export interface Pattern {
  parts: Parts
  /** Indexes of the lines counted under it, ascending. */
  lines: number[]
}

// A character no line holds once `mask` has run: a hole.
const HOLE = '\u0001'

const VALUES = new RegExp(
  [
    // UUIDs.
    /\b[0-9a-fA-F]{8}-(?:[0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}\b/,
    // Dates, and dates with a time.
    /\b\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:[.,]\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?(?![A-Za-z0-9_])/,
    // Hexadecimal: 0x…, and ids of eight digits or more that hold at least one decimal digit.
    /\b0x[0-9a-fA-F]+\b/,
    /\b(?=[a-fA-F]*\d)[0-9a-fA-F]{8,}\b/,
    // Numbers, also dotted (addresses, versions), with a port, a clock or a unit.
    /(?<![A-Za-z0-9_])\d+(?:[.:,]\d+)*(?:%|(?:ns|us|µs|ms|s|m|h|d|[kKMGT]i?[bB]|[bB]|bytes)(?![A-Za-z0-9_]))?(?![A-Za-z0-9_])/,
  ]
    .map((r) => r.source)
    .join('|'),
  'g',
)

/** A word with digits in it is an id (`user_8831`, `x2x4z`), or a name that has some (`s3`, `http2`, `k8s`). */
const idOrName = (w: string): string => (/\d{3}/.test(w) || (w.length >= 5 && (w.match(/\d+/g)?.length ?? 0) >= 2) ? HOLE : w)

/**
 * The text with holes for what is plainly a value, and for line breaks and other control characters
 * with the spaces around them. Each step takes time in proportion to the text, whatever it holds.
 */
function mask(text: string): string {
  return text
    .replace(ANSI, HOLE)
    .replace(/[\s\u0000-\u001f\u007f]+/g, (run) => (/[\u0000-\u001f\u007f]/.test(run) ? HOLE : run))
    .replace(VALUES, HOLE)
    .replace(/[A-Za-z_][A-Za-z0-9_]*/g, idOrName)
    .replace(/\u0001(?:[.:,\-/+]?\u0001)+/g, HOLE)
}

const MESSAGE = 'msg|message|event|body|log|text'
const ERROR = 'error|err|exception|error_message|errorMessage|reason|cause|detail'
const JSON_FIELDS = new RegExp(`"(${MESSAGE}|${ERROR})"\\s*:\\s*"(?:[^"\\\\]|\\\\.)*"`, 'gi')
const PAIR_FIELDS = new RegExp(`(?<![^\\s])(${MESSAGE}|${ERROR})=(?:"(?:[^"\\\\]|\\\\.)*"|[^\\s"]+)`, 'gi')
const IS_ERROR = new RegExp(`^"?(?:${ERROR})\\b`, 'i')

/** The message and the error of a structured line, as they stand in it, in order; null for any other line. */
function fields(line: string): string[] | null {
  const json = /^\s*\{/.test(line)
  if (!json && (line.match(/(?<![^\s])[A-Za-z_][\w.-]*=/g)?.length ?? 0) < 2) return null
  let message: { at: number; raw: string } | null = null
  let error: { at: number; raw: string } | null = null
  for (const m of line.matchAll(json ? JSON_FIELDS : PAIR_FIELDS)) {
    const f = { at: m.index, raw: m[0] }
    if (IS_ERROR.test(m[0])) error ??= f
    else message ??= f
  }
  const got = [message, error].filter((f): f is { at: number; raw: string } => f !== null).sort((a, b) => a.at - b.at)
  return got.length ? got.map((f) => f.raw) : null
}

/** One line as tokens: words, the text between them, and holes. */
function template(line: string): string[] {
  const cut = line.length > MAX_LINE
  const text = cut ? line.slice(0, MAX_LINE) : line
  const kept = fields(text)
  const masked = kept ? HOLE + kept.map(mask).join(HOLE) + HOLE : mask(text) + (cut ? HOLE : '')
  const tokens = masked.match(/\u0001|[A-Za-z0-9_]+|[^A-Za-z0-9_\u0001]+/g) ?? []
  let words = 0
  for (let i = 0; i < tokens.length; i++) {
    if (isWord(tokens[i]!) && ++words > MAX_WORDS) return tidy([...tokens.slice(0, i), HOLE])
  }
  return tidy(tokens)
}

/** Whether a token is a word (letters, digits, `_`) rather than what stands between two. */
function isWord(t: string): boolean {
  const c = t.charCodeAt(0)
  return (c >= 97 && c <= 122) || (c >= 65 && c <= 90) || (c >= 48 && c <= 57) || c === 95
}

/** No two holes in a row. */
const tidy = (tokens: string[]): string[] => tokens.filter((t, i) => t !== HOLE || tokens[i - 1] !== HOLE)

interface Group {
  tokens: string[]
  lines: number[]
}

/** Join groups that are equal but for one word, where at least `MIN_WORDS` words appear in its place (rule 3). */
function joinOneWord(groups: Group[]): Group[] {
  for (let round = 0; round < 6; round++) {
    // Every group with each of its words in turn replaced by a hole, by a hash of what that gives.
    const places = new Map<number, { at: number; of: number[] }>()
    groups.forEach((g, i) => {
      const parts = g.tokens.map((t, at) => mix(textHash(t), at))
      const whole = parts.reduce((a, h) => (a + h) | 0, g.tokens.length)
      g.tokens.forEach((t, at) => {
        if (!isWord(t) && t !== HOLE) return
        // Two hashes in one number: 32 bits of the text without the word, 20 of the word's place.
        const key = ((whole - parts[at]!) >>> 0) * 0x100000 + at
        const p = places.get(key)
        if (p) p.of.push(i)
        else places.set(key, { at, of: [i] })
      })
    })
    const wide = [...places.values()].filter((p) => p.of.length >= MIN_WORDS).sort((a, b) => b.of.length - a.of.length || a.of[0]! - b.of[0]! || a.at - b.at)
    const taken = new Set<number>()
    const joined: Group[] = []
    for (const p of wide) {
      const of = p.of.filter((i) => !taken.has(i))
      if (of.length < MIN_WORDS) continue
      const tokens = [...groups[of[0]!]!.tokens]
      tokens[p.at] = HOLE
      // The keys are hashes: join only what is equal but for that word.
      const same = of.filter((i) => groups[i]!.tokens.length === tokens.length && groups[i]!.tokens.every((t, k) => k === p.at || t === tokens[k]))
      if (same.length < MIN_WORDS) continue
      for (const i of same) taken.add(i)
      joined.push({ tokens, lines: same.flatMap((i) => groups[i]!.lines) })
    }
    if (joined.length === 0) return groups
    groups = merged([...groups.filter((_g, i) => !taken.has(i)), ...joined])
  }
  return groups
}

const textHashes = new Map<string, number>()
/** A 32-bit hash of a token; the few tokens lines share are hashed once. */
function textHash(t: string): number {
  const have = textHashes.get(t)
  if (have !== undefined) return have
  let h = 17
  for (let i = 0; i < t.length; i++) h = (Math.imul(h, 31) + t.charCodeAt(i)) | 0
  if (textHashes.size > 20_000) textHashes.clear()
  textHashes.set(t, h)
  return h
}
/** The hash of a token at a place, so that the sum over a line depends on the order. */
const mix = (h: number, at: number): number => {
  let x = Math.imul(h ^ Math.imul(at + 1, 0x9e3779b1), 0x85ebca6b)
  x ^= x >>> 13
  return Math.imul(x, 0xc2b2ae35)
}

/**
 * Join groups of one shape that share most of their words, at least `MIN_WORDS` of them (rule 4),
 * and put a group that an existing pattern already matches under it.
 */
function joinSimilar(groups: Group[]): Group[] {
  const shapes = new Map<string, Group[]>()
  for (const g of groups) {
    const shape = g.tokens.map((t) => (isWord(t) || t === HOLE ? 'w' : t)).join('')
    const s = shapes.get(shape)
    if (s) s.push(g)
    else shapes.set(shape, [g])
  }
  const out: Group[] = []
  for (const of of shapes.values()) {
    // Lines of one shape differ only where a word or a hole stands.
    const places = of[0]!.tokens.flatMap((t, k) => (isWord(t) || t === HOLE ? [k] : []))
    const mayDiffer = places.length < MIN_COMPARED_WORDS ? 0 : Math.floor(places.length * (1 - SAME_SHARE))
    const sets: { first: Group; tokens: string[]; near: Group[] }[] = []
    for (const g of of) {
      let home: (typeof sets)[number] | null = null
      for (let i = 0; i < sets.length && i < MAX_COMPARED && !home; i++) {
        const s = sets[i]!
        let holes = 0
        let differ = 0
        for (const k of places) {
          if (s.tokens[k] === HOLE) holes++
          else if (s.tokens[k] !== g.tokens[k]) differ++
          if (differ && holes + differ > mayDiffer) break
        }
        if (differ === 0 && s.tokens === s.first.tokens) {
          s.first.lines = s.first.lines.concat(g.lines)
          home = s
        } else if (holes + differ <= mayDiffer) {
          s.tokens = s.tokens.map((t, k) => (t === g.tokens[k] ? t : HOLE))
          s.near.push(g)
          home = s
        }
      }
      if (!home) sets.push({ first: { tokens: g.tokens, lines: g.lines }, tokens: g.tokens, near: [] })
    }
    for (const s of sets) {
      if (s.near.length + 1 >= MIN_WORDS) out.push({ tokens: s.tokens, lines: [s.first, ...s.near].flatMap((g) => g.lines) })
      else out.push(s.first, ...s.near)
    }
  }
  return merged(out)
}

/** Groups whose tokens are equal, as one; in a fixed order: most lines first, then by text. */
function merged(groups: Group[]): Group[] {
  const by = new Map<string, Group>()
  for (const g of groups) {
    const tokens = tidy(g.tokens)
    const key = tokens.join('\u0002')
    const have = by.get(key)
    if (have) have.lines = have.lines.concat(g.lines)
    else by.set(key, { tokens, lines: g.lines })
  }
  return [...by.entries()].sort((a, b) => b[1].lines.length - a[1].lines.length || (a[0] < b[0] ? -1 : 1)).map(([, g]) => g)
}

/** The patterns of `lines`, most lines first. Every line is under exactly one. */
export function patternsOf(lines: readonly string[]): Pattern[] {
  const first = merged(lines.map((l, i) => ({ tokens: template(l), lines: [i] })))
  return joinSimilar([...joinOneWord(first.slice(0, MAX_GROUPS)), ...first.slice(MAX_GROUPS)]).map((g) => ({ parts: partsOf(g.tokens), lines: [...g.lines].sort((a, b) => a - b) }))
}

function partsOf(tokens: string[]): Parts {
  const out: Parts = []
  for (const t of tokens) {
    const last = out.length ? out[out.length - 1] : undefined
    if (t === HOLE) {
      if (last !== null) out.push(null)
    } else if (typeof last === 'string') out[out.length - 1] = last + t
    else out.push(t)
  }
  return out
}

/**
 * A pattern as LogQL writes it, at most about `max` characters: a longer one ends in a hole, so it
 * still matches its lines. `safe` says whether a piece of text can be shown as it is; one that can
 * not (it would have to be changed, and then no longer match) becomes a hole.
 */
export function patternText(parts: Parts, safe: (s: string) => boolean, max = 300): string {
  let out = ''
  for (const p of parts) {
    const t = p === null ? '<_>' : literal(p, safe)
    if (out.length + t.length > max) {
      out += p === null ? t : `${literal(p.slice(0, Math.max(0, max - out.length)).replace(/[\uD800-\uDBFF]$/, ''), safe)}<_>`
      break
    }
    out += t
  }
  return out.replace(/(?:<_>){2,}/g, '<_>')
}

function literal(text: string, safe: (s: string) => boolean): string {
  if (safe(text)) return text
  // Word by word; if what is left still cannot stand together, none of it is shown.
  const words = text.split(/(\s+)/).map((w) => (safe(w) ? w : '<_>')).join('')
  return words.split('<_>').every(safe) ? words : '<_>'
}
