import { readCapped } from '../../contracts/body'
import {
  CLIENT_ID,
  CLIENT_METADATA,
  OAUTH_APPROVAL_PATH,
  OAUTH_LIFETIMES,
  OAUTH_LIMITS,
  OAUTH_REQUEST_TYPE,
  OAUTH_SCOPES,
  OAUTH_SCOPE_INCLUDES,
  OAUTH_SCOPE_WORDS,
  OAUTH_WORDS_VERSION,
  OAUTH_TEXT_PARAM,
  type OAuthRequestProblem,
  type OAuthRequestRefusal,
  type OAuthRequestView,
  type OAuthScope,
  type TenantOAuthRpc,
  type TokenRequest,
  isClientIdUrl,
  parseCredential,
  redirectUriMatches,
} from '../../contracts/oauth'
import { quoted } from '../../contracts/text'
import { clientDocument, clientIdUrlProblem, signDocument, staleCopySentences } from './cimd'
import { Problem } from './errors'
import { type AuthzRequest, CODE_CHALLENGE, type OAuthEnv, callback, canonicalResource, credentialExpired, credentialTagValid, displayName, encodeRequest, isLoopback, oauthConfig, parseScope, redirectProblem, sameResource, servedResource, signRegistration, verifyClientId, type OAuthConfig } from './oauth'
import { type DeadListEnv, listedDead, recordDead } from './deadlist'
import { LISTED, type RateLimitEnv, type Refusal, documentNetwork, limitCredential, limitSource } from './ratelimit'
import type { Tenant } from './tenant'
import { randomId } from './util'

/**
 * The OAuth 2.1 authorization server's public endpoints (contracts/oauth.ts, decision D44), for
 * MCP clients of the agent surface. Outside `/api/v1/control`; no API key. The gateway routes
 * these paths here.
 *
 *   GET  /.well-known/oauth-authorization-server   RFC 8414 metadata
 *   POST /oauth/register                           RFC 7591; stores nothing (the client id is the signed registration)
 *   GET  /oauth/authorize                          one request in three forms, by `Accept` (contracts/oauth.ts
 *                                                  OAUTH_APPROVAL_PATH, D107). A browser is handed to the
 *                                                  app's approval page. That page, and any other client, gets the
 *                                                  request validated (for a client id that is a URL, after
 *                                                  fetching its metadata document: src/cimd.ts, D99): the page
 *                                                  as JSON, everyone else as plain text that says what is
 *                                                  asked and how a person approves it through the control API.
 *                                                  It never redirects by itself.
 *   POST /oauth/token                              authorization_code (PKCE S256) and refresh_token
 *   POST /oauth/revoke                             RFC 7009
 *
 * The tenant is the one the presented code or token names; that tenant's object holds only the
 * credential's hash, so a credential edited to name another tenant matches nothing. A credential
 * without this deployment's tag (contracts/oauth.ts `CREDENTIAL_TAG`) is refused here, before any
 * object is asked: a made-up one costs a tenant's object nothing (review of D44, M-2). Nothing here
 * logs a request parameter, and no error body repeats a credential.
 *
 * Rate limits (src/ratelimit.ts, D70 as rewritten after its two reviews): registration and the
 * authorization page count each request against the client's network before the body is read. The
 * token endpoint and revocation count a credential that carries the tag and has not expired against
 * itself, then look it up on the list of dead credentials (src/deadlist.ts), then count it against its
 * tenant, before the tenant's object is asked. A listed one is answered as the object would, counted
 * against its own allowance only; one past its expiry is answered so counted against nothing (round
 * 2, m-2 and R2-M2; round 3, m-1 and R3-M1); a request without a genuine
 * credential (malformed, or no tag) counts against the client's network instead, and a genuine
 * credential never does (review M-1). When the object answers that a refresh token or a revoked
 * token is dead, the Worker lists it. A refusal is 429 `too_many_requests` with `Retry-After`;
 * nothing was changed and no credential was spent. The metadata (static, cacheable), CORS
 * preflights and requests with a method an endpoint does not serve are not counted.
 */

export interface OAuthHttpEnv extends OAuthEnv, RateLimitEnv, DeadListEnv {
  TENANT: DurableObjectNamespace<Tenant>
}

/** Work that may finish after the response (`ctx.waitUntil`), or undefined to await it (tests call without a context). */
export type Later = ((p: Promise<unknown>) => void) | undefined

const laterOf = (ctx: ExecutionContext | undefined): Later => (typeof ctx?.waitUntil === 'function' ? (p) => ctx.waitUntil(p) : undefined)

export const OAUTH_PATHS = new Set(['/.well-known/oauth-authorization-server', '/oauth/register', '/oauth/authorize', '/oauth/token', '/oauth/revoke'])

/** The endpoints whose every request is counted against the client's network before anything else, and the methods they serve (D70). */
const SOURCE_FIRST: Record<string, string[] | undefined> = { '/oauth/register': ['POST'], '/oauth/authorize': ['GET', 'HEAD'] }

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, MCP-Protocol-Version',
  'Access-Control-Max-Age': '600',
}
const NO_STORE = { 'Cache-Control': 'no-store', Pragma: 'no-cache' }

const json = (status: number, body: unknown, extra: Record<string, string> = {}): Response =>
  new Response(body === null ? null : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', ...NO_STORE, ...CORS, ...extra } })

const oauthError = (status: number, error: string, description: string, extra: Record<string, string> = {}): Response => json(status, { error, error_description: description }, extra)

/**
 * A rate-limit refusal (D70). RFC 6749 §5.2 has no code for it; `too_many_requests` is the one the
 * MCP TypeScript SDK's own authorization server sends with 429 at these four endpoints, and that
 * SDK's client maps it to `TooManyRequestsError`, keeping the client's credentials. An unknown code
 * would be read as a server error, after which that client drops the refresh and starts a new
 * authorization (a person approves again); `invalid_grant` would make it discard its tokens. The
 * Python SDK (`mcp` 2.3.0) discards its tokens on any refresh answer that is not 200, so for its
 * clients no refusal of a live refresh is safe: the limits are set so that a live client is not
 * refused by anyone but itself (review of D70, B-1).
 */
const tooMany = (why: string, retryAfterS: number, outcome: string): Response =>
  oauthError(429, 'too_many_requests', `${why} ${outcome} Retry after ${retryAfterS} s.`, { 'Retry-After': String(retryAfterS) })

/** One credential's tenant object. The only place this file picks one: by the tenant the presented credential names. */
const tenantStub = (env: OAuthHttpEnv, tenant: string): TenantOAuthRpc => env.TENANT.get(env.TENANT.idFromName(tenant)) as unknown as TenantOAuthRpc

export function metadata(cfg: OAuthConfig): Record<string, unknown> {
  return {
    issuer: cfg.issuer,
    authorization_endpoint: `${cfg.issuer}/oauth/authorize`,
    token_endpoint: `${cfg.issuer}/oauth/token`,
    // Advertised only when this deployment can sign registrations.
    ...(cfg.clientKey ? { registration_endpoint: `${cfg.issuer}/oauth/register` } : {}),
    revocation_endpoint: `${cfg.issuer}/oauth/revoke`,
    response_types_supported: ['code'],
    response_modes_supported: ['query'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'],
    revocation_endpoint_auth_methods_supported: ['none'],
    scopes_supported: [...OAUTH_SCOPES],
    authorization_response_iss_parameter_supported: true,
    // D99: a client id may be the https URL of its metadata document. Advertised only when this
    // deployment can sign the snapshot the approval checks (the same key as registration).
    client_id_metadata_document_supported: cfg.clientKey !== null,
  }
}

// ---- request bodies ----

const MAX_FORM_BYTES = 16 * 1024

const mediaType = (req: Request): string => (req.headers.get('Content-Type') ?? '').split(';')[0]!.trim().toLowerCase()

/** The parameters the token and revocation endpoints know (RFC 6749, 7009, 7523, 7636, 8707): only these are named in an answer. */
const FORM_PARAMS = new Set(['grant_type', 'code', 'redirect_uri', 'client_id', 'code_verifier', 'refresh_token', 'scope', 'resource', 'token', 'token_type_hint', 'client_secret', 'client_assertion', 'client_assertion_type'])

/** An `application/x-www-form-urlencoded` body. A parameter sent twice is an error (OAuth 2.1 §3.1, §3.2). */
async function readForm(req: Request): Promise<Record<string, string> | Response> {
  if (mediaType(req) !== 'application/x-www-form-urlencoded') return oauthError(400, 'invalid_request', 'The body must be application/x-www-form-urlencoded.')
  const bytes = await readCapped(req, MAX_FORM_BYTES)
  if (!bytes) return oauthError(400, 'invalid_request', `The body may be at most ${MAX_FORM_BYTES} bytes.`)
  const params = new URLSearchParams(new TextDecoder().decode(bytes))
  const out: Record<string, string> = {}
  for (const [k, v] of params) {
    if (Object.hasOwn(out, k)) return oauthError(400, 'invalid_request', `${FORM_PARAMS.has(k) ? `The parameter ${k}` : 'A parameter'} was sent more than once.`)
    out[k] = v
  }
  return out
}

// ---- registration (RFC 7591) ----

async function register(req: Request, cfg: OAuthConfig): Promise<Response> {
  if (req.method !== 'POST') return json(405, { error: 'invalid_request', error_description: 'Register with POST.' }, { Allow: 'POST, OPTIONS' })
  if (!cfg.clientKey) return oauthError(503, 'temporarily_unavailable', 'Client registration is not configured on this deployment.')
  if (mediaType(req) !== 'application/json') return oauthError(400, 'invalid_client_metadata', 'The body must be application/json.')
  const bytes = await readCapped(req, OAUTH_LIMITS.registrationBytes)
  if (!bytes) return oauthError(400, 'invalid_client_metadata', `The registration may be at most ${OAUTH_LIMITS.registrationBytes} bytes.`)
  let m: Record<string, unknown>
  try {
    const v: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
    if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new Error()
    m = v as Record<string, unknown>
  } catch {
    return oauthError(400, 'invalid_client_metadata', 'The body is not a JSON object.')
  }
  const uris = m.redirect_uris
  if (!Array.isArray(uris) || uris.length === 0 || uris.length > OAUTH_LIMITS.redirectUrisPerClient) {
    return oauthError(400, 'invalid_redirect_uri', `redirect_uris must list 1 to ${OAUTH_LIMITS.redirectUrisPerClient} URIs.`)
  }
  for (const [i, u] of uris.entries()) {
    const why = typeof u === 'string' ? redirectProblem(u) : 'must be a string'
    if (why) return oauthError(400, 'invalid_redirect_uri', `redirect_uris[${i}] ${why}.`)
  }
  if (m.token_endpoint_auth_method !== undefined && m.token_endpoint_auth_method !== 'none') {
    return oauthError(400, 'invalid_client_metadata', 'Only public clients are registered here: token_endpoint_auth_method must be "none". Protect the code with PKCE (S256).')
  }
  const grants = m.grant_types
  if (grants !== undefined && (!Array.isArray(grants) || !grants.includes('authorization_code') || !grants.every((g) => g === 'authorization_code' || g === 'refresh_token'))) {
    return oauthError(400, 'invalid_client_metadata', 'grant_types must include authorization_code and may add refresh_token; nothing else is offered.')
  }
  if (m.response_types !== undefined && (!Array.isArray(m.response_types) || !m.response_types.every((r) => r === 'code'))) {
    return oauthError(400, 'invalid_client_metadata', 'response_types may only be ["code"].')
  }
  if (m.client_name !== undefined && (typeof m.client_name !== 'string' || m.client_name.length > 400)) return oauthError(400, 'invalid_client_metadata', 'client_name must be a string of at most 400 characters.')
  if (m.scope !== undefined && (typeof m.scope !== 'string' || 'unknown' in parseScope(m.scope))) return oauthError(400, 'invalid_client_metadata', `scope may use only: ${OAUTH_SCOPES.join(' ')}.`)
  const appType = m.application_type === 'native' || m.application_type === 'web' ? m.application_type : undefined
  const name = displayName(typeof m.client_name === 'string' ? m.client_name : '')
  const iat = Math.floor(Date.now() / 1000)
  const clientId = await signRegistration(cfg.clientKey, { v: 1, n: randomId(16), iat, name, uris: uris as string[] })
  if (!CLIENT_ID.test(clientId)) return oauthError(400, 'invalid_client_metadata', 'The registration is too large: shorten the redirect URIs or the name.')
  return json(201, {
    client_id: clientId,
    client_id_issued_at: iat,
    client_name: name,
    redirect_uris: uris,
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    token_endpoint_auth_method: 'none',
    ...(appType ? { application_type: appType } : {}),
    ...(typeof m.scope === 'string' ? { scope: m.scope } : {}),
  })
}

// ---- the authorization request and the consent page ----

/** What the text says of one scope: what it lets an application do and, on a line of its own, what it includes. Behind the description that would be longer than a window shows. */
function scopeLines(s: OAuthScope, pad: number, words: Readonly<Record<OAuthScope, string>>): string[] {
  const includes = OAUTH_SCOPE_INCLUDES[s]
  const lines = [`                ${s.padEnd(pad)}  ${words[s]}`]
  if (includes.length > 0) lines.push(`                ${' '.repeat(pad)}  includes ${includes.join(' and ')}`)
  return lines
}

/** What every form of the page carries. Not CORS: another site has no business reading it. */
const PAGE_HEADERS = {
  ...NO_STORE,
  Vary: 'Accept',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
}
const TEXT_HEADERS = { 'Content-Type': 'text/plain; charset=utf-8', 'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'", ...PAGE_HEADERS }

const page = (status: number, text: string, extra: Record<string, string> = {}): Response => new Response(text, { status, headers: { ...TEXT_HEADERS, ...extra } })

/** `text-page`: the text, for a browser that asked for it by its parameter, as a page it can lay out. */
export type AuthorizeForm = 'text' | 'text-page' | 'html' | 'json'

/**
 * Which form of the page a request asks for. A media type counts only when it is named and not
 * refused (`q=0`): a wildcard, `application/json` or no `Accept` at all is the text, as every client was
 * answered before D107. Text named above HTML is text; named alike, HTML (text browsers send both,
 * and the HTML form links to the text).
 */
export function authorizeForm(accept: string | null, query: URLSearchParams): AuthorizeForm {
  const q: Record<string, number> = {}
  for (const part of (accept ?? '').split(',')) {
    const [type, ...params] = part.split(';').map((x) => x.trim().toLowerCase())
    const weight = params.find((x) => x.startsWith('q='))
    const n = weight === undefined ? 1 : Number(weight.slice(2))
    if (type) q[type] = Math.max(q[type] ?? 0, Number.isFinite(n) ? n : 0)
  }
  if ((q[OAUTH_REQUEST_TYPE] ?? 0) > 0) return 'json'
  const browser = (q['text/html'] ?? 0) > 0 && q['text/html']! >= (q['text/plain'] ?? 0)
  if (query.has(OAUTH_TEXT_PARAM)) return browser ? 'text-page' : 'text'
  return browser ? 'html' : 'text'
}

/** What decides, said first in every form of the page: whoever made the link may not be the person who opens it (review of D44, m-5). */
const RULE = 'Approve only if you started this yourself, just now: anyone can send you a link to this page.'
/** The title of every form and of the app's page (app/src/connect/start.tsx): one request has one name. */
const TITLE = 'An application asks to use your viz'

/**
 * The style of control's two HTML pages, for browsers that run no script: the design system's values, written out because control serves
 * no file of the app's. A test holds each to `design-system/project/tokens.json`. A finger's height for the way on.
 */
export const PAGE_STYLE = [
  ':root{color-scheme:light dark;--ground:#ffffff;--ink:#111111;--ink-secondary:#474747;--rule-control:#8a8a8a;--focus:#1257ff}',
  '@media (prefers-color-scheme:dark){:root{--ground:#121212;--ink:#f2f2f2;--ink-secondary:#b8b8b8;--rule-control:#707070;--focus:#5c8dff}}',
  'body{margin:0;background:var(--ground);color:var(--ink);font:400 14px/20px Arial,Helvetica,sans-serif}',
  'main{max-width:576px;padding:24px 16px}',
  'h1{margin:0 0 8px;font-size:28px;line-height:34px;font-weight:400}',
  'p{margin:0 0 12px}',
  'small{font-size:13px;line-height:18px;color:var(--ink-secondary)}',
  'a{display:inline-flex;align-items:center;min-height:44px;box-sizing:border-box;padding:0 12px;border:1px solid var(--rule-control);border-radius:4px;color:inherit;font-weight:600;text-decoration:none}',
  'a:focus-visible{outline:2px solid var(--focus);outline-offset:2px}',
  'pre{margin:0;padding:24px 16px;font:400 13px/20px ui-monospace,Menlo,Consolas,monospace;white-space:pre-wrap;overflow-wrap:anywhere}',
].join('\n')
/** Its SHA-256, as `DOOR_SCRIPT_SHA256`. */
export const PAGE_STYLE_SHA256 = 'EdeugRYKekXFz6OhUM8XCQIDhnS0WOzfiEVNWNk2iFo='

/** The one script of the HTML form: hide what is written for a browser without script, and open the approval page in this page's place in the history. */
export const DOOR_SCRIPT = `document.documentElement.hidden=true;location.replace('${OAUTH_APPROVAL_PATH}'+location.search)`
/** Its SHA-256, in base64: the only script the page's policy allows. Written out, because a hash made at run time is asynchronous; a test compares the two. */
export const DOOR_SCRIPT_SHA256 = 'IulAJ1hQ1LIGpmEvJ2S/TPEtIIpvZgo4YVLqtwjr9k0='

/**
 * The HTML form: opens the app's approval page with the query as it came. A page and not a 303,
 * because a browser that runs no script would land on the app's static document, which cannot link to
 * the text form of this request (D107). Nothing of the request is checked, shown or counted here: the
 * query appears once, in that link, written out again by URLSearchParams (letters, digits and `*-._+%&=` only).
 */
function door(url: URL, head: boolean): Response {
  const q = new URLSearchParams(url.search)
  q.set(OAUTH_TEXT_PARAM, '1')
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${TITLE}</title>
<style>${PAGE_STYLE}</style>
<script>${DOOR_SCRIPT}</script>
</head>
<body>
<main>
<h1>${TITLE}</h1>
<p>${RULE}</p>
<p>The page to approve on needs JavaScript, which this browser does not run here.</p>
<p><a href="/oauth/authorize?${q.toString().replace(/&/g, '&amp;')}">Read the request as plain text</a></p>
<p><small>It says who asks, for what, who gets access, and how to approve it with a command.</small></p>
<p>To refuse, close this page: nothing has been approved, and nothing has been stored.</p>
</main>
</body>
</html>
`
  return new Response(head ? null : html, {
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': `default-src 'none'; script-src 'sha256-${DOOR_SCRIPT_SHA256}'; style-src 'sha256-${PAGE_STYLE_SHA256}'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
      ...PAGE_HEADERS,
    },
  })
}

/** The text as a page: the same words, wrapped at the width of the screen. The text holds an application's name and addresses, so what HTML reads as its own is written out. */
function textPage(status: number, text: string, head: boolean, extra: Record<string, string> = {}): Response {
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${TITLE}</title>
<style>${PAGE_STYLE}</style>
</head>
<body>
<pre>${text.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]!)}</pre>
</body>
</html>
`
  return new Response(head ? null : html, {
    status,
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': `default-src 'none'; style-src 'sha256-${PAGE_STYLE_SHA256}'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`, ...PAGE_HEADERS, ...extra },
  })
}

/** A request that cannot be approved, in words both forms use. */
interface Refused {
  status: number
  code: OAuthRequestRefusal
  /** The first line of the text form, after "viz: ". */
  headline: string
  why: string
  next: string
  tell: OAuthRequestProblem['tell']
  /** The whole text form, where it is not headline, why and next. */
  text?: string
  headers?: Record<string, string>
}

const CONNECT_AGAIN = 'Nothing was stored. Go back to the application and connect again.'

/** A request that cannot be returned to the application (unknown client, unregistered redirect): said here, never redirected (OAuth 2.1 §4.1.2.1). */
const cannotReturn = (code: OAuthRequestRefusal, why: string, next = CONNECT_AGAIN): Refused => ({ status: 400, code, headline: 'this authorization request cannot be completed.', why, next, tell: null })

/** The authorization page refused by the source limit (D70). */
const pageTooMany = (r: Refusal): Refused => ({
  status: 429,
  code: 'too-many-requests',
  headline: 'too many requests.',
  why: r.why,
  next: `Nothing was stored. Open this address again in ${r.retryAfterS} seconds.`,
  tell: null,
  text: `viz: too many requests.\n\ntoo_many_requests: ${r.why}\n\nNothing was stored. Open this address again in ${r.retryAfterS} seconds.\n`,
  headers: { 'Retry-After': String(r.retryAfterS) },
})

/**
 * An error the application should hear about. OAuth would redirect it to the callback; this
 * server does not redirect by itself (every registered callback is the application's own claim),
 * so it shows the error and the link that would deliver it.
 */
function toClient(redirectUri: string, state: string | null, issuer: string, error: string, description: string): Refused {
  // The characters an `error_description` may have (OAuth 2.1 §4.1.2.1).
  const link = callback(redirectUri, { error, error_description: description.replace(/[^\x20\x21\x23-\x5b\x5d-\x7e]/g, ''), state, iss: issuer })
  return {
    status: 400,
    code: 'request-refused',
    headline: 'the application asked for something this server does not grant.',
    why: `${error}: ${description}`,
    next: 'Nothing was stored. Go back to the application, or close this page.',
    tell: { host: new URL(redirectUri).host, uri: redirectUri, link },
    text: `viz: the application asked for something this server does not grant.\n\n${error}: ${description}\n\nNothing was stored. To tell the application, open:\n\n  ${link}\n\nor close this page.\n`,
  }
}

/** A metadata document that could not be fetched for a moment (D99, the draft §6.1: transient): nothing stored, retry. */
const documentUnavailable = (retryAfterS: number): Refused => ({
  status: 503,
  code: 'client-document-unavailable',
  headline: "the application's description could not be read just now.",
  why: "The application publishes its description at an address of its own, and that address did not answer.",
  next: 'Nothing was stored. Open this address again in a minute.',
  tell: null,
  text: "viz: the application's description could not be read just now.\n\nNothing was stored. Open this address again in a minute.\n",
  headers: { 'Retry-After': String(retryAfterS) },
})

function refusal(r: Refused, form: AuthorizeForm, head: boolean): Response {
  if (form !== 'json') {
    const text = r.text ?? `viz: ${r.headline}\n\n${r.why}\n\n${r.next}\n`
    return form === 'text-page' ? textPage(r.status, text, head, r.headers) : page(r.status, head ? '' : text, r.headers)
  }
  const p = new Problem(r.status, r.code, r.why, r.next, { tell: r.tell }, r.headers)
  return new Response(head ? null : JSON.stringify(p.body()), { status: r.status, headers: { 'Content-Type': 'application/problem+json', ...PAGE_HEADERS, ...p.headers } })
}

/** The client an authorization request names: a registration this server signed, or a metadata document it fetched (D99). */
type AuthzClient = { name: string; uris: string[]; document: string | null; fetched: number; stale: boolean }

async function authzClient(env: OAuthHttpEnv, cfg: OAuthConfig, clientId: string | null, network: string): Promise<AuthzClient | Refused> {
  if (clientId !== null && isClientIdUrl(clientId)) {
    // The snapshot the approval relies on is signed with the registration key: without it, nothing.
    if (!cfg.clientKey) return cannotReturn('oauth-unavailable', 'This server cannot accept applications identified by a URL: OAuth is not configured on this deployment.')
    // The URL's own rules concern only the string the requester sent: which of them it breaks is said, the string is not.
    const problem = clientIdUrlProblem(clientId, cfg.hosts)
    // Connecting again fails the same way: said so (design review of the consent page, round 2, R2-5).
    if (problem) return cannotReturn('client-id-refused', `The application is identified by an address that viz does not accept: the client id ${problem}.`, 'Nothing was stored. Connecting again will fail the same way until the application\'s publisher fixes its address.')
    const got = await clientDocument(env, clientId, cfg.hosts, { network })
    // Never redirected (the draft §6.1): the person is told, and nothing is stored. What the fetch
    // found is not said to the requester, who may be anyone (review A2: the page would report the status
    // of any https path to anyone); the operator's log gets the reason, never the URL.
    if (!got.ok) {
      console.error('control: client metadata document not usable', got.why)
      return got.transient ? documentUnavailable(got.retryAfterS ?? 60) : cannotReturn('client-document-unusable', 'The address that identifies the application does not serve a usable client metadata document.', 'Nothing was stored. Connecting again will fail the same way until the application\'s publisher repairs what that address serves.')
    }
    return { name: got.name, uris: got.uris, document: clientId, fetched: got.fetched, stale: got.stale === true }
  }
  const reg = clientId === null ? null : await verifyClientId(cfg.clientKey, clientId)
  if (!reg) return cannotReturn('client-unknown', 'The application is not registered with this server, or its registration is damaged or from another deployment.')
  return { name: reg.name, uris: reg.uris, document: null, fetched: 0, stale: false }
}

/** An authorization request, checked: what a person is shown, in either form. Nothing is stored. */
async function checkRequest(req: Request, env: OAuthHttpEnv, cfg: OAuthConfig, q: URLSearchParams): Promise<OAuthRequestView | Refused> {
  const one = (name: string): string | null | undefined => {
    const all = q.getAll(name)
    return all.length > 1 ? undefined : (all[0] ?? null)
  }
  const clientId = one('client_id')
  const redirectUri = one('redirect_uri')
  if (clientId === undefined || redirectUri === undefined) return cannotReturn('parameter-repeated', 'client_id or redirect_uri was sent more than once.')
  // The network a document fetch's per-URL share is counted for: an IPv6 /48 (round 3, C1).
  const reg = await authzClient(env, cfg, clientId, documentNetwork(req.headers.get('CF-Connecting-IP')))
  if ('code' in reg) return reg
  // Exact match with a registered URI (OAuth 2.1 §4.1.1; MCP "Open Redirection"), except that a
  // registered loopback URI matches on any port (RFC 8252 §7.3; D100).
  if (redirectUri === null || redirectProblem(redirectUri) !== null || !redirectUriMatches(reg.uris, redirectUri)) {
    return cannotReturn('redirect-uri-unregistered', 'redirect_uri is missing or is not one the application registered (exactly, or a registered loopback address on another port).')
  }

  const state = one('state')
  if (state === undefined) return cannotReturn('parameter-repeated', 'state was sent more than once.')
  const back = (error: string, description: string) => toClient(redirectUri, state, cfg.issuer, error, description)
  if (state !== null && state.length > OAUTH_LIMITS.stateLength) return back('invalid_request', `state may be at most ${OAUTH_LIMITS.stateLength} characters.`)
  for (const p of ['response_type', 'code_challenge', 'code_challenge_method', 'scope']) if (q.getAll(p).length > 1) return back('invalid_request', `${p} was sent more than once.`)
  if (q.get('response_type') !== 'code') return back('unsupported_response_type', 'response_type must be code.')
  const challenge = q.get('code_challenge')
  if (challenge === null || !CODE_CHALLENGE.test(challenge)) return back('invalid_request', 'code_challenge is required: the base64url SHA-256 of a code_verifier (PKCE).')
  if (q.get('code_challenge_method') !== 'S256') return back('invalid_request', 'code_challenge_method must be S256; plain is not accepted.')
  const scope = parseScope(q.get('scope'))
  if ('unknown' in scope) return back('invalid_scope', `The application asked for a permission that viz does not offer${scope.unknown === null ? '' : ` (${scope.unknown})`}. Offered: ${OAUTH_SCOPES.join(' ')}.`)
  const resources = q.getAll('resource')
  if (resources.length > 1) return back('invalid_target', 'One resource only.')
  // One of the configured resources (D102), the public origin's when the client names none.
  const resource = resources.length === 1 ? (canonicalResource(resources[0]!) === null ? null : servedResource(cfg, resources[0]!)) : cfg.resource
  if (resource === null) return back('invalid_target', `This server issues tokens only for ${cfg.resources.join(', ')}.`)

  const request: AuthzRequest = { v: 1, client_id: clientId!, redirect_uri: redirectUri, scope: scope.ok, code_challenge: challenge, state, resource, words: OAUTH_WORDS_VERSION }
  // D99: what the document said, signed, for the approval to check without fetching it again; with
  // when the content was fetched, which may be earlier than now for a cached copy (round 2, B3).
  const signedAt = Math.floor(Date.now() / 1000)
  if (reg.document !== null) request.client_doc = await signDocument(cfg.clientKey!, { v: 1, cid: reg.document, name: reg.name, uris: reg.uris, iat: signedAt, fetched: Math.min(signedAt, Math.floor(reg.fetched / 1000)), stale: reg.stale })
  const docHost = reg.document !== null ? new URL(reg.document).hostname : null
  const loopback = isLoopback(redirectUri)
  return {
    v: 1,
    request: encodeRequest(request),
    client: {
      name: displayName(reg.name),
      // The draft §10.6: the client id's host is the one thing about the application that is verified,
      // and it shows only where the description is published (review A7; design review C1, C5).
      publishedOn: reg.document !== null ? { host: docHost!, uri: reg.document, readAt: new Date(reg.fetched).toISOString(), stale: reg.stale } : null,
    },
    // Where the approval code goes. The draft §10.6: say when it goes somewhere other than the host
    // that published the description.
    returnsTo: { host: new URL(redirectUri).host, uri: redirectUri, loopback, otherHost: !loopback && docHost !== null && new URL(redirectUri).hostname !== docHost },
    scopes: scope.ok,
    words: OAUTH_SCOPE_WORDS,
    resource,
    checkedAt: new Date(signedAt * 1000).toISOString(),
    approveBefore: reg.document !== null ? new Date((signedAt + CLIENT_METADATA.snapshotSeconds) * 1000).toISOString() : null,
    decline: callback(redirectUri, { error: 'access_denied', error_description: 'The person declined the connection.', state, iss: cfg.issuer }),
  }
}

/**
 * The text form (design-system README, Words, "Plain-text pages"): labels in sentence case, a host
 * before its URL, no capitalised prefixes, the decision rule first, and line breaks only between
 * sentences, so a narrow window wraps at words (design review of the consent page, C1-C6).
 * `asked`: the text was asked for by its parameter, so opening this address in a browser shows text again.
 */
function requestText(v: OAuthRequestView, cfg: OAuthConfig, asked: boolean): string {
  const pad = Math.max(...v.scopes.map((s) => s.length))
  const doc = v.client.publishedOn
  return [
    'viz: an application asks to use your viz',
    '',
    // Anyone can make this link and send it to a person (review of D44, m-5): the rule comes first, and who gets the answer with it.
    RULE,
    v.returnsTo.loopback ? 'Approving gives access to a program on the computer that opens the "redirect" link (below).' : `Approving gives access to whoever runs ${v.returnsTo.host}: go on only if you know it.`,
    '',
    `Application:    ${quoted(v.client.name)}`,
    `                That is what it calls itself. ${doc !== null ? 'viz has not checked it.' : 'viz does not know who made it: any program can register under any name.'}`,
    ...(doc !== null
      ? [
          `Described at:   ${doc.host}`,
          `                ${doc.uri}`,
          '                Whoever can put files on that site could have written it.',
          // A copy past its freshness, served because this URL could not be read again (round 2, B2),
          // with its age and why that matters (design review round 2, R2-3).
          ...(doc.stale ? staleCopySentences(Date.parse(doc.readAt), Date.parse(v.checkedAt)).map((l) => `                ${l}`) : []),
        ]
      : []),
    `Access goes to: ${v.returnsTo.host}`,
    `                ${v.returnsTo.uri}`,
    // Who gets access stands at the top, for every request. Here: what the address alone does not tell.
    ...(v.returnsTo.loopback ? ['                Any program listening on that port of that computer can receive it.'] : []),
    ...(v.returnsTo.otherHost ? [`                That is not ${doc!.host}, which published the description.`] : []),
    'Asks for:',
    ...v.scopes.flatMap((s) => scopeLines(s, pad, v.words)),
    `Resource:       ${v.resource}`,
    `If approved:    access tokens last ${OAUTH_LIFETIMES.accessSeconds / 60} minutes and are renewed for at most ${OAUTH_LIFETIMES.grantDays} days.`,
    '                An admin can end it at any time: POST /api/v1/control/oauth/grants/{grant}/revoke.',
    '                It never gets a scope the approving key does not hold.',
    '',
    // At most about 125 characters a line (design review round 2, R2-4): broken between sentences.
    asked ? 'The page to approve on needs JavaScript.' : 'Opened in a browser, this address shows a page to sign in and approve on.',
    `To approve ${asked ? 'without it' : 'from a terminal'}, send this with an admin key that a person holds, not an agent's:`,
    '',
    `  curl -sS -X POST '${cfg.issuer}/api/v1/control/oauth/approve' \\`,
    '    -H "Authorization: Bearer $VIZ_ADMIN_KEY" -H \'Content-Type: application/json\' \\',
    `    -d '{"request":"${v.request}"}'`,
    '',
    '  With "dryRun": true it shows exactly what would be granted and changes nothing.',
    '  With "scopes": [...] it grants fewer than asked.',
    '',
    ...(v.approveBefore !== null ? [`Approve within ${CLIENT_METADATA.snapshotSeconds / 60} minutes. After that, start the connection again in the application, so that viz reads its description anew.`] : []),
    'The answer holds a link named redirect, which hands the application its approval code.',
    `Open it within ${OAUTH_LIFETIMES.codeSeconds / 60} minutes in the browser that started the connection.`,
    'To refuse, do nothing: nothing has been stored.',
    '',
    // For programs, which find the request here whatever the words above say (contracts/oauth.ts, OAUTH_APPROVAL_PATH).
    `request: ${v.request}`,
    '',
  ].join('\n')
}

async function authorize(req: Request, env: OAuthHttpEnv, cfg: OAuthConfig, form: AuthorizeForm): Promise<Response> {
  if (req.method !== 'GET' && req.method !== 'HEAD') return page(405, 'viz: open this address in a browser (GET).\n')
  const head = req.method === 'HEAD'
  const q = new URL(req.url).searchParams
  const v = await checkRequest(req, env, cfg, q)
  if ('code' in v) return refusal(v, form, head)
  if (form === 'json') return new Response(head ? null : JSON.stringify(v), { headers: { 'Content-Type': `${OAUTH_REQUEST_TYPE}; charset=utf-8`, ...PAGE_HEADERS } })
  const text = requestText(v, cfg, q.has(OAUTH_TEXT_PARAM))
  return form === 'text-page' ? textPage(200, text, head) : page(200, head ? '' : text)
}

// ---- token and revocation ----

/**
 * A token or revocation request the Worker refuses by itself without a credential of this
 * deployment's (malformed, or no tag): counted against the client's network, the only thing such a
 * request has (D70, review M-1). Over it, 429; otherwise `answer`. A genuine credential, expired or
 * listed dead, is never counted here (round 2, m-2).
 */
async function refusedHere(req: Request, env: OAuthHttpEnv, answer: Response): Promise<Response> {
  const limited = await limitSource(env, req, 'refused')
  return limited ? tooMany(limited.why, limited.retryAfterS, 'Nothing was changed.') : answer
}

const unknownGrant = () => oauthError(400, 'invalid_grant', 'The credential is unknown, expired or revoked.')

async function token(req: Request, env: OAuthHttpEnv, later: Later): Promise<Response> {
  if (req.method !== 'POST') return json(405, { error: 'invalid_request', error_description: 'Use POST.' }, { Allow: 'POST, OPTIONS' })
  // Public clients only: a client that authenticates is one this server never registered.
  if (req.headers.has('Authorization')) return refusedHere(req, env, oauthError(401, 'invalid_client', 'This server issues no client secrets: send client_id in the body and no Authorization header.', { 'WWW-Authenticate': 'Basic realm="viz-oauth"' }))
  const form = await readForm(req)
  if (form instanceof Response) return refusedHere(req, env, form)
  if (form.client_secret !== undefined || form.client_assertion !== undefined) return refusedHere(req, env, oauthError(401, 'invalid_client', 'This server issues no client secrets.', { 'WWW-Authenticate': 'Basic realm="viz-oauth"' }))
  if (form.client_id === undefined) return refusedHere(req, env, oauthError(400, 'invalid_request', 'client_id is required.'))
  // A client id this server signed, or a metadata document URL (D99). Nothing is fetched here: the
  // code and the grant are bound to the client id as approved, compared as a string in the object.
  if (!CLIENT_ID.test(form.client_id) && !(isClientIdUrl(form.client_id) && form.client_id.length <= CLIENT_METADATA.maxUrlLength)) return refusedHere(req, env, oauthError(401, 'invalid_client', 'client_id is not one this server issued.', { 'WWW-Authenticate': 'Basic realm="viz-oauth"' }))
  const grantType = form.grant_type
  if (grantType !== 'authorization_code' && grantType !== 'refresh_token') return refusedHere(req, env, oauthError(400, 'unsupported_grant_type', 'grant_type must be authorization_code or refresh_token.'))
  const presented = grantType === 'authorization_code' ? form.code : form.refresh_token
  if (presented === undefined) return refusedHere(req, env, oauthError(400, 'invalid_request', `${grantType === 'authorization_code' ? 'code' : 'refresh_token'} is required.`))
  const cred = parseCredential(presented)
  if (!cred || cred.kind !== (grantType === 'authorization_code' ? 'code' : 'refresh')) return refusedHere(req, env, unknownGrant())
  // Not made by this deployment: the same answer, and no tenant's object is asked.
  if (!(await credentialTagValid(oauthConfig(env).clientKey, presented))) return refusedHere(req, env, unknownGrant())
  // Made by it, and past the expiry the tag vouches for: the object would say the same (D70). Not
  // counted at all, not even by network: it is genuine, and its HMAC is paid (round 2, m-2).
  if (credentialExpired(presented)) return unknownGrant()
  // A credential this deployment made and that has not expired: counted against itself, then, for a
  // refresh token, looked up on the list of credentials its object has already called dead (R2-M2;
  // after its own allowance, round 3 m-1: codes are not listed, src/deadlist.ts), then counted against
  // its tenant, before the object (D70). Never against the network it came from (review M-1).
  const limited = await limitCredential(env, cred.tenant, presented, cred.kind === 'refresh' ? async () => (await listedDead(env, presented)) !== null : undefined)
  if (limited === LISTED) return unknownGrant()
  if (limited) return tooMany(limited.why, limited.retryAfterS, 'Nothing was issued, and the credential you sent was not used.')
  const request: TokenRequest = { grant_type: grantType, client_id: form.client_id }
  for (const k of ['code', 'redirect_uri', 'code_verifier', 'refresh_token', 'resource', 'scope'] as const) if (form[k] !== undefined) request[k] = form[k]
  const r = await tenantStub(env, cred.tenant).oauthToken(cred.tenant, request)
  if (r.status === 'ok') return json(200, r.tokens)
  if (r.status === 'error') {
    // On the refresh_token grant, invalid_grant means dead for good (contracts/oauth.ts): list it.
    if (r.error === 'invalid_grant' && cred.kind === 'refresh') await recordDead(env, presented, 'revoked', later)
    return oauthError(r.error === 'invalid_client' ? 401 : 400, r.error, r.description)
  }
  if (r.status === 'not_provisioned') return unknownGrant()
  if (r.status === 'rate_limited') {
    // The exact limit in the tenant's object (D70): this grant's refreshes in the last minute.
    const why = `This grant was given ${OAUTH_LIMITS.refreshesPerGrantPerMinute} refresh tokens in the last minute, the most it may have.`
    return tooMany(why, Math.max(1, Math.ceil(r.retryAfterMs / 1000)), 'Nothing was issued, and the refresh token you sent was not used.')
  }
  if (r.status === 'schema_too_new') return oauthError(503, 'temporarily_unavailable', 'A deployment is in progress; nothing was changed. Retry.', { 'Retry-After': String(Math.ceil(r.retryAfterMs / 1000)) })
  return oauthError(503, 'temporarily_unavailable', 'Retry.')
}

async function revoke(req: Request, env: OAuthHttpEnv, later: Later): Promise<Response> {
  if (req.method !== 'POST') return json(405, { error: 'invalid_request', error_description: 'Use POST.' }, { Allow: 'POST, OPTIONS' })
  const form = await readForm(req)
  if (form instanceof Response) return refusedHere(req, env, form)
  if (form.token === undefined) return refusedHere(req, env, oauthError(400, 'invalid_request', 'token is required.'))
  if (form.client_id === undefined) return refusedHere(req, env, oauthError(400, 'invalid_request', 'client_id is required.'))
  const cred = parseCredential(form.token)
  // RFC 7009 §2.2: an invalid token is not an error. One this deployment did not make reaches no
  // object, and counts against the network it came from.
  if (!cred || cred.kind === 'code' || !(await credentialTagValid(oauthConfig(env).clientKey, form.token))) return refusedHere(req, env, json(200, null))
  // Nor does one past its expiry (D70; a refresh token's expiry is also its grant's idle end):
  // genuine, so counted against nothing (m-2).
  if (credentialExpired(form.token)) return json(200, null)
  // A token this deployment made: counted against itself, then looked up on the list of dead
  // credentials (R2-M2; round 3 m-1), then counted against its tenant, before the object (D70). A
  // listed or a live one is counted alike, so the answers say nothing of which it is (round 3,
  // R3-M1). Refused, it stays as it was (RFC 7009 §2.2.1 says the same of a 503); a person can also
  // revoke the grant.
  const presented = form.token
  const limited = await limitCredential(env, cred.tenant, presented, async () => (await listedDead(env, presented)) !== null)
  if (limited === LISTED) return json(200, null)
  if (limited) return tooMany(limited.why, limited.retryAfterS, 'Nothing was revoked.')
  const r = await tenantStub(env, cred.tenant).oauthRevoke(cred.tenant, form.token, form.client_id)
  if (r.status === 'schema_too_new') return oauthError(503, 'temporarily_unavailable', 'A deployment is in progress; retry.', { 'Retry-After': String(Math.ceil(r.retryAfterMs / 1000)) })
  // The object says whether the token is dead now (contracts/oauth.ts RevokeResult): list it if so.
  if (r.status === 'ok' && r.dead === true) await recordDead(env, form.token, 'revoked', later)
  return json(200, null)
}

/**
 * Asked for by another site's page and not as a window a person sees: a request, a picture, a frame. Nobody approves there, so it is answered before anything
 * is counted or read. The browser sets these headers and no page can change them (Fetch Metadata); a program can, and only has itself refused.
 */
const unseen = (req: Request): boolean =>
  /^(cross-site|same-site)$/.test(req.headers.get('Sec-Fetch-Site') ?? '') && !(req.headers.get('Sec-Fetch-Mode') === 'navigate' && req.headers.get('Sec-Fetch-Dest') === 'document')

export async function serveOAuth(req: Request, env: OAuthHttpEnv, ctx?: ExecutionContext): Promise<Response> {
  const path = new URL(req.url).pathname
  const cfg = oauthConfig(env)
  try {
    if (req.method === 'OPTIONS' && path !== '/oauth/authorize') return new Response(null, { status: 204, headers: CORS })
    if (path === '/.well-known/oauth-authorization-server') {
      if (req.method !== 'GET' && req.method !== 'HEAD') return json(405, { error: 'invalid_request' }, { Allow: 'GET, HEAD, OPTIONS' })
      return new Response(req.method === 'HEAD' ? null : JSON.stringify(metadata(cfg)), { headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'public, max-age=300', ...CORS } })
    }
    // Registration and the authorization page, first thing: the client's network (D70). Before the
    // body is read, and only for the method each serves. (The token endpoint and revocation count a
    // request's network only when they refuse it by themselves: review M-1.)
    const form = path === '/oauth/authorize' ? authorizeForm(req.headers.get('Accept'), new URL(req.url).searchParams) : 'text'
    if (SOURCE_FIRST[path]?.includes(req.method)) {
      const authorizes = path === '/oauth/authorize'
      // The HTML form is the same page for every request, reads nothing and asks nobody: not counted. The
      // approval page it opens asks for the JSON form, which is, so a person over the limit is told on that page.
      if (form === 'html') return door(new URL(req.url), req.method === 'HEAD')
      if (authorizes && unseen(req)) return page(403, req.method === 'HEAD' ? '' : 'viz: this address is opened in a window of its own. A page of another site cannot read it.\n')
      const limited = await limitSource(env, req, authorizes ? 'authorize' : 'register')
      if (limited) return authorizes ? refusal(pageTooMany(limited), form, req.method === 'HEAD') : tooMany(limited.why, limited.retryAfterS, 'Nothing was read or changed.')
    }
    if (path === '/oauth/register') return await register(req, cfg)
    if (path === '/oauth/authorize') return await authorize(req, env, cfg, form)
    if (path === '/oauth/token') return await token(req, env, laterOf(ctx))
    if (path === '/oauth/revoke') return await revoke(req, env, laterOf(ctx))
    return oauthError(404, 'invalid_request', 'No such OAuth endpoint.')
  } catch (e) {
    // Never the message: it could carry a parameter of this request.
    console.error('control: oauth endpoint failed', path, e instanceof Error ? e.name : 'error')
    // The page's failure is a page: the headers of every other form of it, and not the token endpoint's, which let another site read them.
    if (path === '/oauth/authorize') return page(500, req.method === 'HEAD' ? '' : 'viz: something went wrong here. Nothing was stored. Open this address again in a minute.\n')
    return oauthError(500, 'server_error', 'Something went wrong on our side. Nothing was issued.')
  }
}
