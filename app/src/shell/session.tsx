import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { PromApiError, PromClient } from '../api/client'
import { fetchPublicSession, frozenAtMs, heldFromMs, type PublicSession } from '../api/public'
import { setFrozenNow } from '../lib/clock'
import type { Identity } from '../api/types'

/**
 * Sign-in: a viz API key, checked with control's `GET /api/v1/control/whoami` and kept for the
 * life of the tab.
 *
 * - The key lives in this module's memory and in `sessionStorage` (so a reload keeps the
 *   person signed in; closing the tab forgets it). It is never in `localStorage`, a cookie, a
 *   URL, a query key or a log line, and it is sent only as an `Authorization` header to the
 *   API the page was served with.
 * - The page shows data only once the API has said who the key is, or cannot be asked.
 * - A deployment in public read mode (D93, `../api/public.ts`) answers a tab without a key as
 *   its public tenant: the tab is then in, holds no key, and `publicSession` says so.
 * - A recording (D97: the descriptor carries `frozenAt`) has no sign-in behind it at all: every
 *   tab is in, as the recording's tenant, with no key (one the tab held is forgotten), and the
 *   app's clock stands at the recording's instant (`../lib/clock.ts`) before any page renders.
 *   The descriptor is asked before whoami, and on a recording whoami is not asked at all.
 */

/** Where the key is kept: `sessionStorage`, this tab only. */
export const KEY_STORE = 'viz.key'
/**
 * Who the API said the key is, kept beside it (it is no secret): a reload shows the tenant and
 * sends its query at once, while the API is asked again in the background.
 */
export const IDENTITY_STORE = 'viz.identity'
/** Where the app before this one kept the API address and a bearer token, for good: removed on start. */
const LEGACY_STORE = 'viz.settings'
/** The scope the query API checks (edge/src/auth.ts, `authenticate(…, 'read')`). */
export const READ_SCOPE = 'read'

export type Session =
  /** Asking the API who the key is; nothing is shown yet. */
  | { status: 'checking' }
  /**
   * Signed in. `identity` is null when the API has not said who the key is: it has no sign-in
   * at all (`unchecked: 'no-control'`, HTTP 404: a Prometheus-compatible API that is not viz);
   * it did not answer (`'no-answer'`) and the key from this tab is used as it is, each query
   * saying whether it is accepted; or it is being asked (`'asking'`): a tab that already holds
   * a key starts signed in, with the identity it was given at sign-in if it kept one, so a
   * reload sends its query at once, and a refusal then signs it out.
   */
  | { status: 'in'; identity: Identity | null; unchecked?: 'no-control' | 'no-answer' | 'asking' }
  /** Not signed in, and why the sign-in form is on screen. */
  | { status: 'out'; reason: SignedOutReason; detail?: string }

export type SignedOutReason =
  /** No key in this tab. */
  | 'none'
  /** The API does not accept the key this tab had (or one a query was sent with). */
  | 'refused'
  /** The person signed out. */
  | 'left'
  /** No key in this tab, and the API could not be asked whether one is needed. */
  | 'no-answer'
  /** A tab in the public demo (D93) asked for the form, to sign in with a key of its own. */
  | 'sign-in'

/** What asking `whoami` came to: the identity, or the HTTP status (0 when nothing answered). */
export type WhoamiOutcome = { identity: Identity } | { status: number; message: string }

/**
 * What the session is after `whoami` was asked with the key this tab holds (possibly none).
 * Pure: the rules of who gets in.
 */
export function sessionAfter(hasKey: boolean, outcome: WhoamiOutcome): Session {
  if ('identity' in outcome) return { status: 'in', identity: outcome.identity }
  const { status, message } = outcome
  // The API says the key is no good (or that one is needed): the form, and the reason.
  if (status === 401 || status === 403) return { status: 'out', reason: hasKey ? 'refused' : 'none' }
  // An API with no control plane has no keys to sign in with.
  if (status === 404) return { status: 'in', identity: null, unchecked: 'no-control' }
  // Nothing usable came back. With a key from this tab, carry on: a query will say if the key
  // is refused. Without one, there is nothing to carry on with.
  return hasKey ? { status: 'in', identity: null, unchecked: 'no-answer' } : { status: 'out', reason: 'no-answer', detail: message }
}

export type SignInResult =
  | { ok: true }
  /** `field`: the key itself is the problem (say so at the field); `notice`: the key could not be checked. */
  | { ok: false; where: 'field' | 'notice'; message: string; status?: number }

/** What a key typed into the form comes to. Pure. */
export function signInResult(outcome: WhoamiOutcome): SignInResult {
  if ('identity' in outcome) {
    if (outcome.identity.scopes.includes(READ_SCOPE)) return { ok: true }
    const scopes = outcome.identity.scopes
    return {
      ok: false,
      where: 'field',
      message: `This key is valid for ${outcome.identity.tenant} but cannot read metrics: it has ${scopes.length ? `the ${scopes.join(', ')} scope${scopes.length === 1 ? '' : 's'}` : 'no scopes'}, and Explore needs read. Use a key with the read scope.`,
    }
  }
  const { status, message } = outcome
  if (status === 401 || status === 403) {
    return { ok: false, where: 'field', status, message: `The API did not accept this key (HTTP ${status}). It may be mistyped, cut short, disabled or expired. Paste the whole key: viz_, the key's id, and its secret.` }
  }
  if (status === 404) return { ok: false, where: 'notice', message: 'This API has no sign-in (HTTP 404 from /api/v1/control/whoami), so the key could not be checked.' }
  return { ok: false, where: 'notice', message: status === 0 ? `The key could not be checked: ${message}. Nothing was stored.` : `The key could not be checked: the API answered HTTP ${status}. Nothing was stored.` }
}

/**
 * The public session a tab is in (D93), or null. Only a tab with no key of its own that the API
 * let in with an identity is; a tab with a key, or one the API did not let in, is not, whatever the
 * deployment says. Pure.
 */
export function publicView(hasKey: boolean, session: Session, mode: PublicSession | null): PublicSession | null {
  return !hasKey && session.status === 'in' && session.identity !== null ? mode : null
}

/** The scopes a recording answers for (contracts/public.ts `PUBLIC_READ_SCOPES`): reads only. */
export const RECORDING_SCOPES = ['read', 'dashboards:read', 'monitors:read']

/** Who a tab is on a recording (D97): its tenant, no key, read scopes. Pure. */
export function recordingIdentity(mode: PublicSession): Identity {
  return { tenant: mode.tenant, subject: '', kind: 'recording', name: null, scopes: [...RECORDING_SCOPES] }
}

/** A key as it is shown after sign-in: its public part, `viz_<keyId>`, never the secret. */
export function keyPrefix(key: string): string {
  const m = /^(viz_[A-Za-z0-9]+)_/.exec(key)
  return m ? `${m[1]}_…` : ''
}

function readKey(): string {
  try {
    return sessionStorage.getItem(KEY_STORE) ?? ''
  } catch {
    return ''
  }
}
function writeKey(key: string): void {
  try {
    if (key) sessionStorage.setItem(KEY_STORE, key)
    else sessionStorage.removeItem(KEY_STORE)
  } catch {
    // Storage is not available (private mode, a policy): the key stays in memory for this page.
  }
}
function readIdentity(): Identity | null {
  try {
    const v = JSON.parse(sessionStorage.getItem(IDENTITY_STORE) ?? 'null') as Partial<Identity> | null
    if (!v || typeof v.tenant !== 'string' || !Array.isArray(v.scopes)) return null
    return { tenant: v.tenant, subject: String(v.subject ?? ''), kind: String(v.kind ?? 'key'), name: typeof v.name === 'string' ? v.name : null, scopes: v.scopes.filter((x): x is string => typeof x === 'string'), ...(v.mock === true ? { mock: true } : {}) }
  } catch {
    return null
  }
}
function writeIdentity(identity: Identity | null): void {
  try {
    if (identity) sessionStorage.setItem(IDENTITY_STORE, JSON.stringify(identity))
    else sessionStorage.removeItem(IDENTITY_STORE)
  } catch {
    // Not kept: the next load asks before it shows the tenant.
  }
}
function forgetLegacy(): void {
  try {
    localStorage.removeItem(LEGACY_STORE)
  } catch {
    // Nothing to forget.
  }
}

/** The API's address. Empty: the origin the page was served from, which is how viz serves it. A build can set another for development. */
const BASE_URL = (import.meta.env?.VITE_API_BASE_URL as string | undefined) ?? ''

async function ask(client: PromClient, signal?: AbortSignal): Promise<WhoamiOutcome> {
  try {
    return { identity: await client.whoami({ signal }) }
  } catch (e) {
    if (e instanceof PromApiError) return { status: e.status, message: e.message }
    throw e
  }
}

interface SessionContextValue {
  session: Session
  /** The client every request goes through: it carries the key. */
  client: PromClient
  /** Changes whenever the key does; safe in query keys (the key itself never is). */
  connectionId: string
  /** Whether this tab holds a key. */
  hasKey: boolean
  /** The public part of the key in use, or "" without one. */
  keyLabel: string
  /** Checks a key with the API and, if it can read, keeps it for this tab. */
  signIn: (key: string) => Promise<SignInResult>
  /** Forgets the key. `refused`: a query was answered 401 with it; `sign-in`: the public demo's way to the form (D93). */
  signOut: (reason?: 'left' | 'refused' | 'sign-in') => void
  /** Asks again who the key is (after the API did not answer). */
  recheck: () => void
  /**
   * The deployment's public read mode (D93), when this tab is in it: signed in without a key,
   * read-only. Null with a key of the tab's own, and on every deployment not in the mode.
   */
  publicSession: PublicSession | null
}

const SessionContext = createContext<SessionContextValue | null>(null)

/**
 * The questions a tab asks on start, in order: the descriptor, then who the key is, except on a recording, which has no
 * sign-in behind it (`whoami` is then not asked, and `outcome` is null).
 */
export async function firstQuestions<T>(descriptor: () => Promise<PublicSession | null>, whoami: () => Promise<T>): Promise<{ pub: PublicSession | null; outcome: T | null }> {
  const pub = await descriptor()
  if (pub && frozenAtMs(pub) !== null) return { pub, outcome: null }
  return { pub, outcome: await whoami() }
}

export function SessionProvider({ children, onChange }: { children: ReactNode; onChange?: () => void }) {
  const [key, setKey] = useState(() => {
    forgetLegacy()
    return readKey()
  })
  const [version, setVersion] = useState(0)
  // A tab that holds a key starts signed in (a reload sends its query at once); a tab without one asks first whether the API needs one.
  const [session, setSession] = useState<Session>(() => (readKey() !== '' ? { status: 'in', identity: readIdentity(), unchecked: 'asking' } : { status: 'checking' }))
  const client = useMemo(() => new PromClient({ baseUrl: BASE_URL, token: key }), [key])
  const onChangeRef = useRef(onChange)
  onChangeRef.current = onChange
  // Asked before whoami; kept only for a tab without a key (D93).
  const [publicMode, setPublicMode] = useState<PublicSession | null>(null)

  // On start, and again when asked: who is this tab's key? (Without a key the answer says
  // whether the API needs one: the development mock does not.)
  const [checkId, setCheckId] = useState(0)
  const checked = useRef(-1)
  useEffect(() => {
    if (checked.current === checkId) return
    checked.current = checkId
    const first = new PromClient({ baseUrl: BASE_URL, token: readKey() })
    const hasKey = readKey() !== ''
    // The descriptor first: a recording (D97) has no sign-in behind it, so whoami is not asked there at all
    // (review 2 m4: it was a 404 in the console on every load, and sent a held key). Elsewhere it costs one
    // round trip of a small answer before whoami.
    void firstQuestions(() => fetchPublicSession(BASE_URL), () => ask(first)).then(({ pub, outcome }) => {
      // The clock is set before the session lets any page render.
      const frozen = frozenAtMs(pub)
      setFrozenNow(frozen, heldFromMs(pub))
      if (pub && frozen !== null) {
        if (hasKey) {
          writeKey('')
          setKey('')
          setVersion((v) => v + 1)
        }
        writeIdentity(null)
        setPublicMode(pub)
        setSession({ status: 'in', identity: recordingIdentity(pub) })
        return
      }
      if (outcome === null) return
      // Public read mode (D93) is for a tab without a key only.
      setPublicMode(hasKey ? null : pub)
      const next = sessionAfter(hasKey, outcome)
      if (next.status === 'out' && hasKey) {
        writeKey('')
        writeIdentity(null)
        setKey('')
        setVersion((v) => v + 1)
        onChangeRef.current?.()
      }
      if (next.status === 'in' && next.identity) writeIdentity(next.identity)
      // The API did not answer: what the tab was told at sign-in still stands beside the key.
      setSession(next.status === 'in' && next.unchecked === 'no-answer' ? { ...next, identity: readIdentity() } : next)
    })
  }, [checkId])

  const signIn = useCallback(async (typed: string): Promise<SignInResult> => {
    const candidate = typed.trim()
    if (candidate === '') return { ok: false, where: 'field', message: 'Paste an API key: viz_, the key\'s id, and its secret.' }
    const outcome = await ask(new PromClient({ baseUrl: BASE_URL, token: candidate }))
    const result = signInResult(outcome)
    if (result.ok && 'identity' in outcome) {
      writeKey(candidate)
      writeIdentity(outcome.identity)
      setKey(candidate)
      setVersion((v) => v + 1)
      setSession({ status: 'in', identity: outcome.identity })
    }
    return result
  }, [])

  const signOut = useCallback((reason: 'left' | 'refused' | 'sign-in' = 'left') => {
    writeKey('')
    writeIdentity(null)
    setKey('')
    setVersion((v) => v + 1)
    setSession({ status: 'out', reason })
    // Whatever was fetched with the key goes with it.
    onChangeRef.current?.()
  }, [])

  const recheck = useCallback(() => {
    setSession(readKey() !== '' ? { status: 'in', identity: readIdentity(), unchecked: 'asking' } : { status: 'checking' })
    setCheckId((n) => n + 1)
  }, [])

  const value = useMemo<SessionContextValue>(
    () => ({
      session,
      client,
      connectionId: `${BASE_URL}#${version}`,
      hasKey: key !== '',
      keyLabel: key ? keyPrefix(key) : '',
      signIn,
      signOut,
      recheck,
      publicSession: publicView(key !== '', session, publicMode),
    }),
    [session, client, version, key, signIn, signOut, recheck, publicMode],
  )
  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>
}

export function useSession(): SessionContextValue {
  const v = useContext(SessionContext)
  if (!v) throw new Error('useSession outside SessionProvider')
  return v
}
