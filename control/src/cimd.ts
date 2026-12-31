import { CLIENT_DOCUMENT, CLIENT_DOCUMENT_SALT, CLIENT_METADATA, type ClientDocument, isClientIdUrl } from '../../contracts/oauth'
import { b64url, displayName, fromB64url, redirectProblem, utf8 } from './oauth'
import { type RateLimitEnv, limitDocumentFetch, spendDocumentFailure } from './ratelimit'

/**
 * Client ID Metadata Documents (draft-ietf-oauth-client-id-metadata-document-03; MCP 2026-07-28,
 * "Client Registration"; decision D99): a client whose id is an https URL publishes its metadata
 * there, and this module fetches it, for the authorization page only, under bounds.
 *
 * Order, each step refusing before the next runs:
 * 1. `clientIdUrlProblem`: the URL itself (contracts/oauth.ts `CLIENT_ID_URL_RULES`). A URL it refuses
 *    is never fetched: no IP literal, no special-use or single-label name, no port, no host of this
 *    deployment, no query, no dot segment, no user information, nothing the URL parser would rewrite.
 * 2. The isolate's cache (`CLIENT_METADATA.cacheEntries`, least recently used first; only valid
 *    documents, fresh for their `Cache-Control` max-age within `cacheDefaultSeconds`..`cacheMaxSeconds`;
 *    `no-store`, `no-cache` and `private` are not kept). The draft §6.2: errors are never cached. An
 *    entry past its freshness is kept as the last valid copy (at most `STALE_MAX_MS`,
 *    `CLIENT_METADATA.staleMaxSeconds`, past it) and served only for its own URL: when that URL's
 *    fetch budget refuses or its fetch fails transiently (stale-if-error, review A1; round 2, B2). The
 *    page says when it shows a stale copy. A fetch that finds the document gone or invalid drops it,
 *    and so does a valid `no-store` answer. Each entry keeps when it was fetched; the snapshot signs it.
 * 3. Rate limits (D70's bindings, keys of their own; they fail open, as every D70 check does): per
 *    document URL and requesting network (`d:u:<hash>:<network>` on `OAUTH_RL_SOURCE`), and per
 *    document URL from every network (`d:U:<hash>` on the larger `OAUTH_RL_SOURCE_48`), both spent by
 *    every fetch; per target host (`d:f:<host>` on `OAUTH_RL_SOURCE_48`), spent only by failed
 *    fetches, and once refused the host gets no fetch here, for that window, of a URL this isolate
 *    holds no copy of. Review A1: per host alone, failures on made-up paths spent the budget of the
 *    real document on that host. Round 2, B1: per URL alone, one network could spend the budget of a
 *    document no cache keeps (`no-store`, as VS Code's is).
 * 4. The fetch: GET, `Accept: application/json`, no credentials, no cookies, **redirects not
 *    followed** (`redirect: "manual"`; any 3xx is refused: the draft §6, MUST NOT follow), one
 *    deadline (`fetchTimeoutMs`) over the headers and the whole body, the body read from the stream
 *    up to `maxDocumentBytes` and refused past it, `200` only, a JSON media type only
 *    (`application/json` or `application/<x>+json`).
 * 5. `parseClientDocument`: a JSON object whose `client_id` is the URL exactly, `client_name` a string,
 *    `redirect_uris` 1 to `maxRedirectUris` URIs each acceptable as a redirect here (`redirectProblem`),
 *    `grant_types` (when given) including `authorization_code`, `response_types` (when given) including
 *    `code`, `none` among the token endpoint methods it declares (the draft §5: assumed when it declares
 *    none), no shared-secret method, no `client_secret`, not both `jwks` and `jwks_uri`. Fields this
 *    server does not use are ignored (RFC 7591 §2), but a known field of the wrong type is refused.
 *
 * Failures are transient (the network, a timeout, a 5xx or 429, the rate limit: retry later) or
 * terminal (the URL, a 3xx, another status, the media type, the size, the document). Neither is
 * cached. The detailed reason (`why`) is for the operator's log only: the authorization page, which
 * anyone can open, says only "try later" or "not a usable client document" (review A2), so viz is
 * not a prober of other hosts' paths. Nothing here logs the URL or the document.
 *
 * **What a Worker cannot enforce**: where the name resolves. `fetch()` resolves and connects inside the
 * runtime, with no hook between the two, so a public name whose DNS points at a private, loopback or
 * link-local address cannot be refused here before the connection is made (and a check by a separate
 * DNS query would not bind the connection to the answer: DNS rebinding). What stands in for it: IP
 * literals are refused here (and Workers refuse to fetch IP addresses at all, by Cloudflare's
 * documentation), only port 443 is reachable, and a Worker's subrequests leave from Cloudflare's network,
 * where viz has no private network to reach (D99).
 */

export type DocumentOutcome =
  | { ok: true; name: string; uris: string[]; fromCache: boolean; stale?: true; /** When the content was fetched, ms (B3). */ fetched: number }
  | { ok: false; transient: boolean; why: string; retryAfterS?: number }

// ---- 1. the URL ----

/** Top-level labels that are special-use (RFC 6761, RFC 6762, RFC 7686, RFC 8375) or used only inside networks. */
const SPECIAL_TLDS = new Set(['localhost', 'local', 'internal', 'arpa', 'test', 'invalid', 'example', 'onion', 'lan', 'home', 'corp', 'intranet', 'private', 'localdomain'])
const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/

/** Why `id` is not a client id URL this server fetches, or null. `ownHosts`: this deployment's host names. */
export function clientIdUrlProblem(id: string, ownHosts: readonly string[]): string | null {
  if (typeof id !== 'string' || id.length === 0 || id.length > CLIENT_METADATA.maxUrlLength) return `must be at most ${CLIENT_METADATA.maxUrlLength} characters`
  if (/[^\x21-\x7e]/.test(id)) return 'must be printable ASCII without spaces'
  let u: URL
  try {
    u = new URL(id)
  } catch {
    return 'is not a URL'
  }
  if (u.protocol !== 'https:') return 'must use https'
  // The string compared is the string fetched: nothing the parser would rewrite (dot segments, a
  // default port, an upper-case host, an IPv4 address in another notation, a trailing "?" or "#").
  if (u.href !== id) return 'must be written in normal form (no dot segments, default port, upper-case host or other notation)'
  if (u.username || u.password) return 'must not carry user information'
  if (u.port !== '') return 'must not name a port'
  if (u.search !== '' || id.includes('?')) return 'must not have a query'
  if (u.hash !== '' || id.includes('#')) return 'must not have a fragment'
  if (u.pathname === '/' || u.pathname === '') return 'must have a path other than /'
  const host = u.hostname
  if (host.startsWith('[') || /^[0-9.]+$/.test(host)) return 'must name a host, not an IP address'
  const labels = host.split('.')
  if (labels.length < 2 || !labels.every((l) => LABEL.test(l))) return 'must name a host of at least two DNS labels'
  const tld = labels[labels.length - 1]!
  if (SPECIAL_TLDS.has(tld) || /^[0-9]+$/.test(tld)) return 'must name a public host (not localhost, .local, .internal, .test or another special-use name)'
  if (ownHosts.some((h) => h === host)) return 'must not be an address of this server'
  return null
}

// ---- 5. the document ----

const SYMMETRIC = new Set(['client_secret_basic', 'client_secret_post', 'client_secret_jwt'])
const MAX_NAME = 400

/** The document's client, or why it is refused. `id` is the URL it was fetched from. */
export function parseClientDocument(id: string, doc: unknown): { name: string; uris: string[] } | { why: string } {
  if (typeof doc !== 'object' || doc === null || Array.isArray(doc)) return { why: 'is not a JSON object' }
  const d = doc as Record<string, unknown>
  if (d.client_id !== id) return { why: 'names another client_id than the URL it was fetched from' }
  if (typeof d.client_name !== 'string' || d.client_name.length === 0 || d.client_name.length > MAX_NAME) return { why: `must have a client_name of 1 to ${MAX_NAME} characters` }
  const uris = d.redirect_uris
  if (!Array.isArray(uris) || uris.length === 0 || uris.length > CLIENT_METADATA.maxRedirectUris) return { why: `must list 1 to ${CLIENT_METADATA.maxRedirectUris} redirect_uris` }
  for (const [i, x] of uris.entries()) {
    const p = typeof x === 'string' ? redirectProblem(x) : 'must be a string'
    if (p) return { why: `redirect_uris[${i}] ${p}` }
  }
  if ('client_secret' in d || 'client_secret_expires_at' in d) return { why: 'must not carry a client secret (the draft §4.1)' }
  if (d.jwks !== undefined && d.jwks_uri !== undefined) return { why: 'must not have both jwks and jwks_uri' }
  const strings = (v: unknown): v is string[] => Array.isArray(v) && v.length <= 20 && v.every((x) => typeof x === 'string' && x.length <= 200)
  const supported = d.token_endpoint_auth_methods_supported
  const method = d.token_endpoint_auth_method
  if (supported !== undefined && !strings(supported)) return { why: 'token_endpoint_auth_methods_supported must be a list of strings' }
  if (method !== undefined && typeof method !== 'string') return { why: 'token_endpoint_auth_method must be a string' }
  const declared = [...(supported ?? []), ...(method !== undefined ? [method] : [])]
  if (declared.some((m) => SYMMETRIC.has(m))) return { why: 'must not use a shared-secret client authentication method (the draft §4.1)' }
  if (supported !== undefined && method !== undefined && !supported.includes(method)) return { why: 'token_endpoint_auth_method must be one of token_endpoint_auth_methods_supported' }
  // The draft §5: with neither field, `none` is assumed; with the list, the server picks one it
  // supports from it; with only the single field, that one. This server supports `none` only.
  const methods = supported ?? (method !== undefined ? [method] : ['none'])
  if (!methods.includes('none')) return { why: 'must offer the token endpoint method "none": this server has public clients only' }
  if (d.grant_types !== undefined && (!strings(d.grant_types) || !d.grant_types.includes('authorization_code'))) return { why: 'grant_types must include authorization_code' }
  if (d.response_types !== undefined && (!strings(d.response_types) || !d.response_types.includes('code'))) return { why: 'response_types must include code' }
  for (const k of ['client_uri', 'logo_uri', 'policy_uri', 'tos_uri', 'jwks_uri', 'scope', 'application_type', 'software_id', 'software_version']) {
    if (d[k] !== undefined && typeof d[k] !== 'string') return { why: `${k} must be a string` }
  }
  return { name: displayName(d.client_name), uris: uris as string[] }
}

// ---- 2. the cache ----

interface Cached {
  name: string
  uris: string[]
  until: number
  /** When it was fetched, ms: the snapshot signs it (B3). */
  fetched: number
}
const cache = new Map<string, Cached>()
/** How long past its freshness the last valid copy may still be served, for its own URL, when its fetch is not possible. */
export const STALE_MAX_MS = CLIENT_METADATA.staleMaxSeconds * 1000
/** Hosts whose failure budget is spent here, until when (at most `cacheEntries` of them). */
const failingHosts = new Map<string, number>()

/** Tests only: forget every cached document and failing host, as a new isolate would. */
export function resetDocumentCache(): void {
  cache.clear()
  failingHosts.clear()
}

/** Seconds a valid document may be kept, from its `Cache-Control`: 0 for no-store, no-cache or private. */
export function cacheSeconds(header: string | null): number {
  const h = (header ?? '').toLowerCase()
  if (/(?:^|[,\s])(?:no-store|no-cache|private)(?:$|[,\s=])/.test(h)) return 0
  const m = /(?:^|[,\s])max-age\s*=\s*"?(\d{1,10})"?/.exec(h)
  if (!m) return CLIENT_METADATA.cacheDefaultSeconds
  return Math.min(Number(m[1]), CLIENT_METADATA.cacheMaxSeconds)
}

function remember(id: string, entry: Cached): void {
  cache.delete(id)
  while (cache.size >= CLIENT_METADATA.cacheEntries) cache.delete(cache.keys().next().value!)
  cache.set(id, entry)
}

// ---- 4. the fetch ----

const JSON_TYPE = /^application\/(?:json|[a-z0-9.+-]+\+json)$/

async function readBody(body: ReadableStream<Uint8Array> | null, max: number): Promise<Uint8Array | null> {
  if (!body) return new Uint8Array()
  const reader = body.getReader()
  const parts: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > max) {
      await reader.cancel().catch(() => {})
      return null
    }
    parts.push(value)
  }
  const out = new Uint8Array(size)
  let at = 0
  for (const p of parts) {
    out.set(p, at)
    at += p.byteLength
  }
  return out
}

export interface DocumentDeps {
  /** The fetch to use; the global one by default (tests replace it). */
  fetch?: typeof fetch
  now?: number
  /** The requester's network (`documentNetwork`: an IPv6 /48), which the per-URL fetch budget is counted against (round 2, B1; round 3, C1). */
  network?: string
}

/**
 * The client a Client ID Metadata Document URL names: from the isolate's cache, or fetched under the
 * bounds above. Call `clientIdUrlProblem` first; this checks it again and refuses before any fetch.
 */
export async function clientDocument(env: RateLimitEnv, id: string, ownHosts: readonly string[], deps: DocumentDeps = {}): Promise<DocumentOutcome> {
  if (!isClientIdUrl(id)) return { ok: false, transient: false, why: 'The client id is not an https URL.' }
  const problem = clientIdUrlProblem(id, ownHosts)
  if (problem) return { ok: false, transient: false, why: `The client id ${problem}.` }
  const now = deps.now ?? Date.now()
  const hit = cache.get(id)
  if (hit && hit.until > now) {
    cache.delete(id)
    cache.set(id, hit)
    return { ok: true, name: hit.name, uris: hit.uris, fromCache: true, fetched: hit.fetched }
  }
  const last = hit && now - hit.until <= STALE_MAX_MS ? hit : null
  if (hit && !last) cache.delete(id)
  // The last valid copy of this URL, served only when this URL's own fetch budget refuses or its own
  // fetch fails for a moment (review A1; round 2, B2).
  const lastOr = (refusal: DocumentOutcome): DocumentOutcome => (last ? { ok: true, name: last.name, uris: last.uris, fromCache: true, stale: true, fetched: last.fetched } : refusal)
  const host = new URL(id).hostname
  // A host whose failure budget is spent gets no fetch of a URL this isolate holds nothing for. A URL
  // with a held copy is fetched all the same, under its own budget, so failures elsewhere on the host
  // cannot keep serving a copy its owner has since withdrawn or changed (round 2, B2).
  const failing = failingHosts.get(host)
  if (failing !== undefined && failing <= now) failingHosts.delete(host)
  else if (failing !== undefined && !last) return { ok: false, transient: true, why: 'Fetches from this document\'s host failed too often in the last minute.', retryAfterS: Math.max(1, Math.ceil((failing - now) / 1000)) }
  const limited = await limitDocumentFetch(env, id, deps.network ?? 'none')
  if (limited) return lastOr({ ok: false, transient: true, why: 'This document was fetched too often in the last minute.', retryAfterS: limited.retryAfterS })

  const got = await fetchDocument(id, deps.fetch ?? fetch)
  if (got.ok) {
    const keep = cacheSeconds(got.cacheControl)
    if (keep > 0) remember(id, { name: got.name, uris: got.uris, until: now + keep * 1000, fetched: now })
    else cache.delete(id)
    return { ok: true, name: got.name, uris: got.uris, fromCache: false, fetched: now }
  }
  // A failure spends the host's failure budget; once that is spent the host gets no new fetch here
  // for the window, but the documents already held from it are still served.
  const spent = await spendDocumentFailure(env, host)
  if (spent) {
    failingHosts.delete(host)
    while (failingHosts.size >= CLIENT_METADATA.cacheEntries) failingHosts.delete(failingHosts.keys().next().value!)
    failingHosts.set(host, now + spent.retryAfterS * 1000)
  }
  if (got.transient) return lastOr(got)
  // Gone or no longer valid: the last copy is not served again.
  cache.delete(id)
  return got
}

type Fetched = { ok: true; name: string; uris: string[]; cacheControl: string | null } | { ok: false; transient: boolean; why: string }

/** One fetch under the bounds of step 4, and the document's checks (step 5). */
async function fetchDocument(id: string, doFetch: typeof fetch): Promise<Fetched> {
  const ctrl = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      ctrl.abort()
      reject(new Error('timeout'))
    }, CLIENT_METADATA.fetchTimeoutMs)
  })
  try {
    const res = await Promise.race([doFetch(id, { method: 'GET', redirect: 'manual', headers: { Accept: 'application/json' }, signal: ctrl.signal }), deadline])
    const drop = () => res.body?.cancel().catch(() => {})
    if (res.status >= 300 && res.status < 400) {
      void drop()
      return { ok: false, transient: false, why: `The document answered with a redirect (HTTP ${res.status}), which this server does not follow.` }
    }
    if (res.status !== 200) {
      void drop()
      return { ok: false, transient: res.status === 429 || res.status >= 500, why: `The document could not be fetched (HTTP ${res.status}).` }
    }
    const type = (res.headers.get('Content-Type') ?? '').split(';')[0]!.trim().toLowerCase()
    if (!JSON_TYPE.test(type)) {
      void drop()
      return { ok: false, transient: false, why: 'The document is not served as JSON (Content-Type application/json).' }
    }
    if (Number(res.headers.get('Content-Length') ?? '0') > CLIENT_METADATA.maxDocumentBytes) {
      void drop()
      return { ok: false, transient: false, why: `The document is larger than ${CLIENT_METADATA.maxDocumentBytes} bytes.` }
    }
    const bytes = await Promise.race([readBody(res.body, CLIENT_METADATA.maxDocumentBytes), deadline])
    if (bytes === null) return { ok: false, transient: false, why: `The document is larger than ${CLIENT_METADATA.maxDocumentBytes} bytes.` }
    let doc: unknown
    try {
      doc = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
    } catch {
      return { ok: false, transient: false, why: 'The document is not valid JSON.' }
    }
    const parsed = parseClientDocument(id, doc)
    if ('why' in parsed) return { ok: false, transient: false, why: `The document ${parsed.why}.` }
    return { ok: true, name: parsed.name, uris: parsed.uris, cacheControl: res.headers.get('Cache-Control') }
  } catch (e) {
    const timedOut = ctrl.signal.aborted || (e instanceof Error && e.message === 'timeout')
    return { ok: false, transient: true, why: timedOut ? `The document did not arrive within ${CLIENT_METADATA.fetchTimeoutMs / 1000} s.` : 'The document could not be fetched.' }
  } finally {
    if (timer !== undefined) clearTimeout(timer)
    if (!ctrl.signal.aborted) ctrl.abort()
  }
}

// ---- the signed snapshot (contracts/oauth.ts ClientDocument, format id.oauth-client-document 1) ----

const docKeys = new Map<string, Promise<CryptoKey>>()

/** HKDF-SHA-256 of `OAUTH_CLIENT_KEY` with the snapshot's own salt: not the key that signs registrations or tags credentials. */
function docKey(secret: string): Promise<CryptoKey> {
  let k = docKeys.get(secret)
  if (!k) {
    if (docKeys.size >= 4) docKeys.clear()
    k = (async () => {
      const ikm = await crypto.subtle.importKey('raw', utf8(secret), 'HKDF', false, ['deriveKey'])
      return crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: utf8(CLIENT_DOCUMENT_SALT), info: new Uint8Array() }, ikm, { name: 'HMAC', hash: 'SHA-256', length: 256 }, false, ['sign', 'verify'])
    })()
    k.catch(() => docKeys.delete(secret))
    docKeys.set(secret, k)
  }
  return k
}

export async function signDocument(secret: string, d: ClientDocument): Promise<string> {
  const payload = b64url(utf8(JSON.stringify(d)))
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', await docKey(secret), utf8(payload)))
  return `vzd1.${payload}.${b64url(mac)}`
}

/**
 * What the page and the approval answer say of a stale copy, in the same words (design review of the
 * consent page, round 2, R2-1 and R2-3): an age, measured against the moment it is said, and the UTC
 * time, since the copy may be from the previous UTC day. Two sentences, then one.
 */
export function staleCopySentences(fetchedMs: number, nowMs: number): [string, string] {
  const minutes = Math.max(0, Math.floor((nowMs - fetchedMs) / 60_000))
  const h = Math.floor(minutes / 60)
  const m = minutes % 60
  const age = minutes === 0 ? 'less than a minute' : h === 0 ? `${m} min` : m === 0 ? `${h} h` : `${h} h ${m} min`
  const at = new Date(fetchedMs).toISOString().slice(11, 16)
  return [`viz could not read the address again just now. This is the copy it read ${age} earlier, at ${at} UTC.`, 'The description may have changed since.']
}

/** The snapshot, if its signature holds under `secret` and it is well formed. Age is the caller's to check. */
export async function verifyDocument(secret: string | null, s: unknown): Promise<ClientDocument | null> {
  if (secret === null || typeof s !== 'string') return null
  const m = CLIENT_DOCUMENT.exec(s)
  if (!m) return null
  const mac = fromB64url(m[2]!)
  if (!mac || mac.length !== 32) return null
  if (!(await crypto.subtle.verify('HMAC', await docKey(secret), mac, utf8(m[1]!)))) return null
  const raw = fromB64url(m[1]!)
  if (!raw) return null
  try {
    const d = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw)) as Partial<ClientDocument>
    if (d.v !== 1 || typeof d.cid !== 'string' || !isClientIdUrl(d.cid) || typeof d.name !== 'string' || !Number.isSafeInteger(d.iat)) return null
    if (!Number.isSafeInteger(d.fetched) || d.fetched! > d.iat! || typeof d.stale !== 'boolean') return null
    if (!Array.isArray(d.uris) || d.uris.length === 0 || d.uris.length > CLIENT_METADATA.maxRedirectUris || !d.uris.every((u) => typeof u === 'string' && redirectProblem(u) === null)) return null
    return { v: 1, cid: d.cid, name: displayName(d.name), uris: d.uris, iat: d.iat!, fetched: d.fetched!, stale: d.stale }
  } catch {
    return null
  }
}
