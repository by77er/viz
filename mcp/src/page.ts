import { canonicalJson, sha256Hex } from '../../dashboard/src/index.ts'
import { DATA_NOTICE, FENCE_OVERHEAD, fenced } from './untrusted'

/**
 * Token budgets. Every tool takes `max_tokens` and its text never exceeds `max_tokens × 4`
 * characters (the usual ~4 characters per token). What does not fit is paged: the result
 * says `truncated` and carries a `cursor`; calling again with the cursor continues with the
 * next item, so every item is shown exactly once across pages.
 *
 * Items are atomic. An item that is larger than a whole page on its own is shown cut, with
 * a marker, and counted as shown; it is never split across two pages.
 *
 * In a budget too small for what stands around the items, that is cut first, in this order: what
 * comes before the items in the data block, the last lines after it, the header. The data block is
 * always closed, the line with the cursor is always whole, and an item that counts as shown has
 * something to show.
 */

export const CHARS_PER_TOKEN = 4
export const MIN_TOKENS = 200
export const MAX_TOKENS = 32_000

export const charsFor = (maxTokens: number): number => Math.floor(maxTokens * CHARS_PER_TOKEN)
export const tokensOf = (text: string): number => Math.ceil(text.length / CHARS_PER_TOKEN)

export interface Item {
  /** Stable identity, for tests and for structured output. */
  key: string
  /** Already-cleaned text, one or more lines, ending in a newline. Goes inside the data block. */
  text: string
  /** Structured form of the same item (already cleaned). */
  data: unknown
}

/**
 * An item whose text and data are made when a page takes it, and not before: a call can read a
 * thousand log lines or many thousand spans for a page that shows ten.
 */
export const lazyItem = (key: string, text: () => string, data: () => unknown): Item => ({
  key,
  get text() {
    return text()
  },
  get data() {
    return data()
  },
})

export interface PageSpec {
  /** Trusted, server-written lines above the data block. */
  header: string
  items: Item[]
  /** Index of the first item to show (from the cursor). */
  offset: number
  budgetChars: number
  /** Untrusted text shown before the items inside the data block (e.g. query errors). */
  prelude?: string
  /** Trusted lines after the block; receives what was shown. */
  footer?: (p: { next: number | null; shown: number; total: number }) => string
  /** Encodes the cursor for a next offset. */
  cursorFor: (next: number) => string
  /**
   * `items` is a window of a longer list (log lines, read by time): how many of the list come before
   * the first item here, and how many there are in all. Without it, `items` is the whole list.
   */
  of?: { before: number; total: number }
  /**
   * A result that must not be paged (a writer's: calling again would write again, review A6): the
   * line shown instead of the cursor when items are left out, and no cursor is issued.
   */
  unpaged?: (left: number, total: number) => string
}

export interface Page {
  text: string
  shown: Item[]
  next: number | null
  cursor: string | null
  truncated: boolean
  /** An item had to be cut to fit at all. */
  cut: boolean
}

const continueLine = (cursor: string, left: number, total: number): string =>
  `Truncated: ${left} of ${total} items not shown. Call again with cursor "${cursor}" to continue.\n`

/** Characters of the first item that have to fit, or all of it when it is shorter. */
const LEAST_ITEM = 120
const CUT = '…[cut to fit max_tokens]\n'

/** `text` in `room` characters: as it is, or cut and marked; nothing when there is no room for more than the mark. */
function cutTo(text: string, room: number): string {
  if (text.length <= room) return text
  const keep = room - CUT.length
  return keep > 0 ? text.slice(0, keep).replace(/[\uD800-\uDBFF]$/, '') + CUT : ''
}

/** Lay out one page of items within the character budget. */
export function page(spec: PageSpec): Page {
  // Items of the list from the first one here on: more than there are in `items` when it is a window.
  const total = spec.of ? Math.max(spec.items.length, spec.of.total - spec.of.before) : spec.items.length
  const all = spec.of ? spec.of.before + total : total
  const offset = Math.max(0, Math.min(spec.offset, spec.items.length))
  let header = spec.header.endsWith('\n') ? spec.header : spec.header + '\n'
  const notice = DATA_NOTICE + '\n'
  let prelude = spec.prelude ?? ''
  let hints = spec.footer
  // The footer is reserved at its largest: with a cursor for the last possible offset.
  const worstCursor = spec.cursorFor(spec.items.length)
  const stopLine = (next: number) => (spec.unpaged ? spec.unpaged(total - next, all) : continueLine(spec.cursorFor(next), total - next, all))
  const footerFor = (next: number | null, shown: number) =>
    (next !== null ? stopLine(next) : '') + (hints?.({ next, shown, total }) ?? '')
  const reserve = () => Math.max(footerFor(null, 0).length, (spec.unpaged ? spec.unpaged(total, all) : continueLine(worstCursor, total, all)).length + (hints?.({ next: total, shown: 0, total }) ?? '').length)
  // A cursor by time can be a little longer in the middle of the items than after the last one.
  const left = () => spec.budgetChars - header.length - notice.length - FENCE_OVERHEAD - reserve() - (spec.of ? 12 : 0) - prelude.length
  let cut = false
  // The first item's text is made here only when there may be no room for it.
  const least = left() >= LEAST_ITEM || offset >= spec.items.length ? 0 : Math.min(LEAST_ITEM, spec.items[offset]!.text.length)
  if (left() < least) {
    cut = true
    prelude = cutTo(prelude, Math.max(0, prelude.length + left() - least))
    if (left() < least) hints = undefined
    if (left() < least) header = cutTo(header, Math.max(0, header.length + left() - least))
  }
  let room = left()

  const shown: Item[] = []
  let body = prelude
  let i = offset
  for (; i < spec.items.length; i++) {
    const it = spec.items[i]!
    const text = it.text
    if (text.length <= room) {
      body += text
      room -= text.length
      shown.push(it)
      continue
    }
    if (shown.length === 0) {
      // Always make progress: show the first item cut to what is left.
      const marker = '…[item cut to fit max_tokens]\n'
      const keep = Math.max(0, room - marker.length)
      body += text.slice(0, keep).replace(/[\uD800-\uDBFF]$/, '') + marker
      shown.push(it)
      cut = true
      i++
    }
    break
  }
  const next = i < total ? i : null
  const cursor = next !== null && !spec.unpaged ? spec.cursorFor(next) : null
  let text = header + notice + fenced(body) + footerFor(next, shown.length)
  if (text.length > spec.budgetChars) {
    // Only reachable when the header and footer alone exceed a tiny budget. Never exceed it.
    text = text.slice(0, spec.budgetChars)
    cut = true
  }
  return { text, shown, next, cursor, truncated: next !== null || cut, cut }
}

// ---- cursors ----

/**
 * A cursor is base64url JSON: the tool, a hash of the arguments it was issued for, the next
 * offset and whatever the call pinned (an absolute time range, a revision) so that later
 * pages read the same data. It carries no tenant data and needs no secret: a forged cursor
 * can only ask for a different page of the caller's own results. A refusal is one of the sentences
 * below as they stand, like every other sentence outside of a data block.
 */
export interface CursorState {
  t: string
  a: string
  o: number
  p?: Record<string, unknown>
}

export class CursorError extends Error {}

/** Hash of the arguments that define a result set (everything but cursor and max_tokens). */
export function argsHash(args: Record<string, unknown>): string {
  const rest: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(args)) if (k !== 'cursor' && k !== 'max_tokens' && v !== undefined) rest[k] = v
  return sha256Hex(canonicalJson(rest)).slice(0, 12)
}

const b64url = (s: string): string => btoa(String.fromCharCode(...new TextEncoder().encode(s))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
const unb64url = (s: string): string => new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0)))

export function encodeCursor(c: CursorState): string {
  return 'c1.' + b64url(JSON.stringify(c))
}

export function decodeCursor(raw: string, tool: string, args: Record<string, unknown>): CursorState {
  const bad = (why: string) => new CursorError(`${why} Call again without "cursor" to start from the beginning.`)
  if (typeof raw !== 'string' || !raw.startsWith('c1.') || raw.length > 4096) throw bad('The cursor is not one this server issued.')
  let v: unknown
  try {
    v = JSON.parse(unb64url(raw.slice(3)))
  } catch {
    throw bad('The cursor is not one this server issued.')
  }
  const c = v as Partial<CursorState>
  if (typeof c !== 'object' || c === null || typeof c.t !== 'string' || typeof c.a !== 'string' || !Number.isSafeInteger(c.o) || (c.o as number) < 0) throw bad('The cursor is not one this server issued.')
  if (c.t !== tool) throw bad('The cursor belongs to another tool.')
  if (c.a !== argsHash(args)) throw bad('The cursor was issued for different arguments; send the same arguments with it.')
  if (c.p !== undefined && (typeof c.p !== 'object' || c.p === null || Array.isArray(c.p))) throw bad('The cursor is not one this server issued.')
  return c as CursorState
}

/** Clamp `max_tokens` to what the server supports. */
export function budgetOf(maxTokens: unknown, fallback: number): number {
  const n = typeof maxTokens === 'number' && Number.isFinite(maxTokens) ? Math.floor(maxTokens) : fallback
  return Math.max(MIN_TOKENS, Math.min(MAX_TOKENS, n))
}
