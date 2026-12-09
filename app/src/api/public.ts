/**
 * Public read mode (contracts/public.ts, design/DECISIONS.md D93), as the web app sees it. The app
 * does not import contracts/ (its build exports only what deploy/workers.json `app.needs` names), so
 * the shape is mirrored here; `public.test.ts` holds it to the contract's fields.
 *
 * A deployment in this mode answers `GET /api/v1/public`, asked with no credential, with the
 * session below; every other deployment answers 404. While it is on, the gateway reads one tenant's
 * data on behalf of a tab that has no key, so the app opens straight into that tenant, says that it
 * is a public, read-only view, and offers a sign-in instead of a sign-out.
 */

export const PUBLIC_PATH = '/api/v1/public'

/** contracts/public.ts `PublicSession`. */
export interface PublicSession {
  readOnly: true
  tenant: string
  expiresAt: string
  notice: string
  /** A recording (D97): the instant every answer is as of, which the app takes as now. */
  frozenAt?: string
  /** A recording: where its metrics begin. Before it a range is empty, and the app says so. */
  heldFrom?: string
  /** The app path `/` opens (a path of this app, starting with one slash). */
  landing?: string
}

/** contracts/public.ts: what a recording answers for a request it holds nothing for, for a write, and after it ends. */
export const NOT_RECORDED = 'not_recorded'
export const READ_ONLY = 'read_only'
export const RECORDING_ENDED = 'recording_ended'

/** The frozen instant of a recording, in Unix ms, or null for a live deployment. */
export const frozenAtMs = (s: PublicSession | null): number | null => (s?.frozenAt ? Date.parse(s.frozenAt) : null)

/** Where a recording's metrics begin, in Unix ms, or null. */
export const heldFromMs = (s: PublicSession | null): number | null => (s?.frozenAt && s.heldFrom ? Date.parse(s.heldFrom) : null)

/** The session from the answer's body, or null when it is not one (then the app behaves as without the mode). */
export function parsePublicSession(v: unknown): PublicSession | null {
  if (v === null || typeof v !== 'object') return null
  const o = v as Record<string, unknown>
  if (o.readOnly !== true || typeof o.tenant !== 'string' || o.tenant === '' || typeof o.expiresAt !== 'string' || !Number.isFinite(Date.parse(o.expiresAt)) || typeof o.notice !== 'string') return null
  const out: PublicSession = { readOnly: true, tenant: o.tenant, expiresAt: o.expiresAt, notice: o.notice.slice(0, 200) }
  if (o.frozenAt !== undefined) {
    if (typeof o.frozenAt !== 'string' || !Number.isFinite(Date.parse(o.frozenAt))) return null
    out.frozenAt = o.frozenAt
    // Taken only before the instant; anything else is left out, not refused.
    if (typeof o.heldFrom === 'string' && Date.parse(o.heldFrom) < Date.parse(o.frozenAt)) out.heldFrom = o.heldFrom
  }
  // Only a path of this app: one leading slash, never another origin (`//host`) or a scheme.
  if (typeof o.landing === 'string' && /^\/(?!\/)[^\s\\]*$/.test(o.landing)) out.landing = o.landing
  return out
}

/**
 * Asks the API whether it is in public read mode. Never sends a credential. Any failure (404, an
 * error, a body that is not a session) is "no": a tab without a key then gets the sign-in form as
 * before.
 */
export async function fetchPublicSession(baseUrl: string, signal?: AbortSignal): Promise<PublicSession | null> {
  try {
    const res = await fetch(`${baseUrl}${PUBLIC_PATH}`, { method: 'GET', credentials: 'omit', cache: 'no-store', signal })
    if (res.status !== 200) {
      await res.body?.cancel()
      return null
    }
    return parsePublicSession(await res.json())
  } catch {
    return null
  }
}
