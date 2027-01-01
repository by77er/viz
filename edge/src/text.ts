/**
 * Text that has a limit: names and values of labels, log lines, attribute values. What passes its
 * limit is refused, so it is built up to there and not to its end. A result within `max` is exact, one
 * past it is only known to be longer than `max`. Long strings are read in pieces, so that what is made
 * on the way stays in proportion to the result (edge/README.md, "Memory per request").
 */

const PIECE = 1024

/** Where the piece of `s` that starts at `i` ends: a surrogate pair is never cut in two. */
export function pieceEnd(s: string, i: number): number {
  const end = Math.min(i + PIECE, s.length)
  const last = s.charCodeAt(end - 1)
  return end < s.length && last >= 0xd800 && last <= 0xdbff ? end - 1 : end
}

/** `s`, or its first `max + 1` characters: enough to be refused for its length. */
export const cut = (s: string, max: number): string => (s.length > max + 1 ? s.slice(0, max + 1) : s)

/** Collects text until it is longer than `max` characters. */
export class Text {
  s = ''
  constructor(readonly max = Number.POSITIVE_INFINITY) {}

  /** Longer than `max`: nothing more is added. */
  get over(): boolean {
    return this.s.length > this.max
  }

  add(x: string): void {
    if (!this.over) this.s += x
  }

  /** `x` as `JSON.stringify` writes it. */
  json(x: string): void {
    if (this.over) return
    if (x.length <= PIECE) {
      this.s += JSON.stringify(x)
      return
    }
    this.s += '"'
    for (let i = 0; i < x.length && !this.over; ) {
      const end = pieceEnd(x, i)
      this.s += JSON.stringify(x.slice(i, end)).slice(1, -1)
      i = end
    }
    this.s += '"'
  }

  /** `b` in standard base64, with padding. */
  base64(b: Uint8Array): void {
    // Whole groups of three bytes, so that the pieces join without padding between them.
    for (let i = 0; i < b.length && !this.over; i += 3 * PIECE) this.s += btoa(String.fromCharCode(...b.subarray(i, i + 3 * PIECE)))
  }
}

/** `JSON.stringify` of what `JSON.parse` could have made. */
export function jsonText(v: unknown, max: number): string {
  const t = new Text(max)
  writeJson(t, v)
  return t.s
}

function writeJson(t: Text, v: unknown): void {
  if (t.over) return
  if (typeof v === 'string') t.json(v)
  else if (Array.isArray(v)) {
    t.add('[')
    for (let i = 0; i < v.length && !t.over; i++) {
      if (i > 0) t.add(',')
      writeJson(t, v[i])
    }
    t.add(']')
  } else if (typeof v === 'object' && v !== null) {
    t.add('{')
    let first = true
    for (const k of Object.keys(v)) {
      if (t.over) return
      if (!first) t.add(',')
      first = false
      t.json(k)
      t.add(':')
      writeJson(t, (v as Record<string, unknown>)[k])
    }
    t.add('}')
  } else t.add(JSON.stringify(v))
}

/** Standard base64, with padding. */
export function base64(b: Uint8Array): string {
  const t = new Text()
  t.base64(b)
  return t.s
}
