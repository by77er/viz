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
}

/** The session from the answer's body, or null when it is not one (then the app behaves as without the mode). */
export function parsePublicSession(v: unknown): PublicSession | null {
  if (v === null || typeof v !== 'object') return null
  const o = v as Record<string, unknown>
  if (o.readOnly !== true || typeof o.tenant !== 'string' || o.tenant === '' || typeof o.expiresAt !== 'string' || !Number.isFinite(Date.parse(o.expiresAt)) || typeof o.notice !== 'string') return null
  return { readOnly: true, tenant: o.tenant, expiresAt: o.expiresAt, notice: o.notice.slice(0, 200) }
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
