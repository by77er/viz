import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { PromApiError, PromClient } from '../api/client'
import type { Identity } from '../api/types'
import { forgetDraft } from '../explore/draft'
import { useConnection } from '../lib/connection'
import { recording, type Recording } from '../lib/recording'

/**
 * Sign-in: a viz API key, checked with control's `GET /api/v1/control/whoami` and kept for the
 * life of the tab.
 *
 * - The key lives in this module's memory and in `sessionStorage` (so a reload keeps the
 *   person signed in; closing the tab forgets it). It is never in `localStorage`, a cookie, a
 *   URL, a query key or a log line, and it is sent only as an `Authorization` header to the
 *   API the page was served with.
 * - The page shows data only once the API has said who the key is, or cannot be asked.
 * - A recording (`../lib/recording.ts`) has no sign-in behind it: the tab is in from the start, as the recording's tenant and
 *   without a key. One the tab held is forgotten and sent nowhere, and nobody is asked who it was.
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
  return hasKey ? { status: 'in', identity: null, unchecked: 'no-answer' } : { status: 'out', reason: 'no-answer', ...(status === 0 ? {} : { detail: message }) }
}

export type SignInResult =
  | { ok: true }
  /** `field`: the key itself is the problem (say so at the field); `notice`: the key could not be checked, and `detail` is what the server said, for whoever is asked for help. */
  | { ok: false; where: 'field' | 'notice'; message: string; status?: number; detail?: string }

/** Whether some character of what was typed is one that no key has: a curly quote or a dash from a document, a space inside. Such a text cannot even be sent as one. Pure. */
export const cannotBeAKey = (typed: string): boolean => /[^\x21-\x7e]/.test(typed)

/** What a key typed into the form comes to. Pure. */
export function signInResult(outcome: WhoamiOutcome): SignInResult {
  if ('identity' in outcome) {
    if (outcome.identity.scopes.includes(READ_SCOPE)) return { ok: true }
    const scopes = outcome.identity.scopes
    return {
      ok: false,
      where: 'field',
      message: `This key works for ${outcome.identity.tenant}, but it cannot read metrics: it has ${scopes.length ? `the ${scopes.join(', ')} scope${scopes.length === 1 ? '' : 's'}` : 'no scopes'}. Use a key that has the read scope.`,
    }
  }
  const { status } = outcome
  if (status === 401 || status === 403) {
    return { ok: false, where: 'field', status, message: 'This key was not accepted. Check that you pasted all of it: it starts with viz_ and has two parts after that, joined by an underscore. It may also be disabled or expired.' }
  }
  if (status === 404) return { ok: false, where: 'notice', status, message: 'This server has no sign-in, so the key could not be checked. Check the address.', detail: `HTTP ${status}` }
  if (status === 0) return { ok: false, where: 'notice', status, message: 'viz did not answer, so the key was not checked. Try again.' }
  return { ok: false, where: 'notice', status, message: `viz ${status === 429 || (status > 500 && status < 505) ? 'is busy' : 'failed to answer'}, so the key was not checked. Try again.`, detail: `HTTP ${status}` }
}

/** Who a tab is on a recording: its tenant, no key, and the scopes of what a recording answers. Pure. */
export function recordingIdentity(r: Recording): Identity {
  return { tenant: r.tenant, subject: '', kind: 'recording', name: null, scopes: ['read', 'dashboards:read', 'monitors:read'] }
}

/** A key as it is shown after sign-in: its public part, `viz_<keyId>`, never the secret. */
export function keyPrefix(key: string): string {
  const m = /^(viz_[A-Za-z0-9]+)_/.exec(key)
  return m ? `${m[1]}_…` : ''
}

/**
 * Every way the API writes who holds this tab's key, for the pages that say "you". `whoami` names a key by the id control gave it
 * (`key:k_…`), and so do dashboards and keys; the ruler names it by its public part, which is in the key itself (`key:<16 characters>`),
 * until it is changed to say what `whoami` says (D112). Pure.
 */
export function namesOfKey(identity: Identity | null, key: string): string[] {
  const publicPart = /^viz_([A-Za-z0-9]+)_/.exec(key)?.[1]
  return [...(identity?.subject ? [identity.subject] : []), ...(publicPart ? [`key:${publicPart}`] : [])]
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

/** How long viz has to say whose a key is. */
const WHOAMI_FOR_MS = 15_000

/** Asks whose key a client carries. Rejects only when `signal` ends it. */
async function ask(client: PromClient, signal?: AbortSignal): Promise<WhoamiOutcome> {
  try {
    return { identity: await client.whoami({ signal, within: WHOAMI_FOR_MS }) }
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
  /** Every way the API writes who holds this tab's key (`namesOfKey`); empty when nobody is signed in with one. */
  me: readonly string[]
  /** Checks a key with the API and, if it can read, keeps it for this tab. Rejects when `signal` ends the wait. */
  signIn: (key: string, signal?: AbortSignal) => Promise<SignInResult>
  /** Forgets the key. `refused`: a query was answered 401 with it. */
  signOut: (reason?: 'left' | 'refused') => void
  /** Asks again who the key is (after the API did not answer). */
  recheck: () => void
}

const SessionContext = createContext<SessionContextValue | null>(null)

export function SessionProvider({ children, onChange }: { children: ReactNode; onChange?: () => void }) {
  const recorded = recording()
  const [key, setKey] = useState(() => {
    forgetLegacy()
    if (recorded) {
      writeKey('')
      writeIdentity(null)
    }
    return readKey()
  })
  const [version, setVersion] = useState(0)
  /** The key as of now, for an answer that arrives later: it is about the key it was asked for, and says nothing once that is another. */
  const held = useRef(key)
  const hold = useCallback((next: string) => {
    held.current = next
    writeKey(next)
    if (next === '') forgetDraft()
    setKey(next)
    setVersion((v) => v + 1)
  }, [])
  // A tab that holds a key starts signed in (a reload sends its query at once); a tab without one asks first whether the API needs one.
  const [session, setSession] = useState<Session>(() => (recorded ? { status: 'in', identity: recordingIdentity(recorded) } : readKey() !== '' ? { status: 'in', identity: readIdentity(), unchecked: 'asking' } : { status: 'checking' }))
  const client = useMemo(() => new PromClient({ baseUrl: BASE_URL, token: key }), [key])
  const onChangeRef = useRef(onChange)
  onChangeRef.current = onChange

  // On start, and again when asked: who is this tab's key? (Without a key the answer says
  // whether the API needs one: the development mock does not.)
  const [checkId, setCheckId] = useState(0)
  const checked = useRef(-1)
  const unansweredAt = useRef(0)
  useEffect(() => {
    if (recorded || checked.current === checkId) return
    checked.current = checkId
    const asked = held.current
    void ask(new PromClient({ baseUrl: BASE_URL, token: asked })).then((outcome) => {
      // Signed out, or in with another key, since it was asked (APP-F14).
      if (held.current !== asked) return
      const next = sessionAfter(asked !== '', outcome)
      if (next.status === 'out' && asked !== '') {
        hold('')
        writeIdentity(null)
        onChangeRef.current?.()
      }
      if (next.status === 'in' && next.identity) writeIdentity(next.identity)
      if (next.status === 'in' && next.unchecked === 'no-answer') {
        // The API did not answer: what the tab was told at sign-in still stands beside the key.
        unansweredAt.current = Date.now()
        setSession({ ...next, identity: readIdentity() })
      } else setSession(next)
    })
  }, [checkId, recorded, hold])

  const signIn = useCallback(
    async (typed: string, signal?: AbortSignal): Promise<SignInResult> => {
      const candidate = typed.trim()
      if (candidate === '') return { ok: false, where: 'field', message: 'Paste a key. It starts with viz_.' }
      if (cannotBeAKey(candidate)) return { ok: false, where: 'field', message: 'This is not a whole key. Copy it again: it starts with viz_ and has letters, digits and two underscores.' }
      const outcome = await ask(new PromClient({ baseUrl: BASE_URL, token: candidate }), signal)
      const result = signInResult(outcome)
      if (result.ok && 'identity' in outcome) {
        hold(candidate)
        writeIdentity(outcome.identity)
        setSession({ status: 'in', identity: outcome.identity })
      }
      return result
    },
    [hold],
  )

  const signOut = useCallback(
    (reason: 'left' | 'refused' = 'left') => {
      hold('')
      writeIdentity(null)
      setSession({ status: 'out', reason })
      // Whatever was fetched with the key goes with it.
      onChangeRef.current?.()
    },
    [hold],
  )

  const recheck = useCallback(() => {
    setSession(held.current !== '' ? { status: 'in', identity: readIdentity(), unchecked: 'asking' } : { status: 'checking' })
    setCheckId((n) => n + 1)
  }, [])

  // There was no answer to whose key it is because there was no connection, and now there is one.
  const { backAt } = useConnection()
  const unanswered = session.status === 'in' && session.unchecked === 'no-answer'
  useEffect(() => {
    if (unanswered && backAt > unansweredAt.current) recheck()
  }, [unanswered, backAt, recheck])

  const value = useMemo<SessionContextValue>(
    () => ({ session, client, connectionId: `${BASE_URL}#${version}`, hasKey: key !== '', keyLabel: key ? keyPrefix(key) : '', me: namesOfKey(session.status === 'in' ? session.identity : null, key), signIn, signOut, recheck }),
    [session, client, version, key, signIn, signOut, recheck],
  )
  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>
}

export function useSession(): SessionContextValue {
  const v = useContext(SessionContext)
  if (!v) throw new Error('useSession outside SessionProvider')
  return v
}
