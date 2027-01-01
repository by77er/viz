/**
 * Whether this page is a recording (design D97, contracts/public.ts): a deployment that answers as of one instant, read-only,
 * with nothing to sign in to. Such a deployment writes what it is into the document it serves, as a `<meta>`; the app reads it
 * here, once, before anything is drawn, and asks nothing. Every other deployment serves the document as it was built: the
 * element is not there, `recording()` is null, and the app behaves as if this file did not exist.
 *
 * The element's name and the descriptor's fields are the contract's; the tests of demo/frozen/ read what it serves with this file.
 */
import { RECORDING_META, type RecordingDescriptor } from '../../../contracts/public'

/** A `RecordingDescriptor` as the app uses it: its instants as Unix ms, and null for what it does not say. */
export interface Recording {
  tenant: string
  /** What was recorded, "A made-up shop in a payments outage": the page completes it with the instant. */
  notice: string
  /** The instant every answer is as of: the app's "now" (`clock.ts`). */
  frozenAt: number
  /** When it ends. */
  expiresAt: number
  /** Where its metrics begin, when it says. */
  heldFrom: number | null
  /** The path of this app that `/` opens, when it says. */
  landing: string | null
  /** Queries to offer where Explore has none yet. */
  examples: readonly { title: string; q: string }[]
}

/** The descriptor's JSON as a recording, or null when it is not one: the app then behaves as on a live deployment. */
export function parseRecording(json: string | null | undefined): Recording | null {
  let v: unknown
  try {
    v = JSON.parse(json ?? '')
  } catch {
    return null
  }
  if (v === null || typeof v !== 'object') return null
  // Only the fields of the contract can be read from here on, and none is taken to be of its type.
  const o = v as Partial<Record<keyof RecordingDescriptor, unknown>>
  const instant = (x: unknown) => (typeof x === 'string' ? Date.parse(x) : NaN)
  const frozenAt = instant(o.frozenAt)
  const expiresAt = instant(o.expiresAt)
  if (o.readOnly !== true || typeof o.tenant !== 'string' || o.tenant === '' || typeof o.notice !== 'string' || !Number.isFinite(frozenAt) || !Number.isFinite(expiresAt)) return null
  const heldFrom = instant(o.heldFrom)
  const words = (x: unknown): x is string => typeof x === 'string' && x !== ''
  return {
    tenant: o.tenant,
    notice: o.notice.slice(0, 200),
    frozenAt,
    expiresAt,
    heldFrom: heldFrom < frozenAt ? heldFrom : null,
    // Only a path of this app: one leading slash, never another origin (`//host`) or a scheme.
    landing: typeof o.landing === 'string' && /^\/(?!\/)[^\s\\]*$/.test(o.landing) ? o.landing : null,
    examples: (Array.isArray(o.examples) ? o.examples : []).flatMap((x) => (words(x?.title) && words(x?.query) ? [{ title: x.title, q: x.query }] : [])).slice(0, 8),
  }
}

/** The page's document; a test has none. Typed by what is used of it, so that a program without the DOM's types can read this file. */
const page = (globalThis as { document?: { querySelector(selector: string): { getAttribute(name: string): string | null } | null } }).document
let current: Recording | null = parseRecording(page?.querySelector(`meta[name="${RECORDING_META}"]`)?.getAttribute('content'))

/** The recording this page is, or null on a live deployment. It never changes while the page is open. */
export const recording = (): Recording | null => current

/** For tests: be this recording, or live again. */
export function setRecording(r: Recording | null): void {
  current = r
}
