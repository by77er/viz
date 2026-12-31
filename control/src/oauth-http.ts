import { CLIENT_ID, CLIENT_METADATA, OAUTH_LIFETIMES, OAUTH_LIMITS, OAUTH_SCOPES, OAUTH_SCOPE_INCLUDES, type OAuthScope, type TenantOAuthRpc, type TokenRequest, isClientIdUrl, parseCredential, redirectUriMatches } from '../../contracts/oauth'
import { clientDocument, clientIdUrlProblem, signDocument, staleCopySentences } from './cimd'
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
 *   GET  /oauth/authorize                          validates the request (for a client id that is a URL, after
 *                                                  fetching its metadata document: src/cimd.ts, D99) and
 *                                                  answers a plain-text page:
 *                                                  what is asked, and how a person approves it through the
 *                                                  control API. It never redirects by itself.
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

/**
 * The body, or null when it is larger than `max` bytes. Read from the stream with a cap: a body
 * without Content-Length (chunked) is never buffered past `max` (review of D44, m-2).
 */
export async function readCapped(req: Request, max: number): Promise<Uint8Array | null> {
  if (Number(req.headers.get('Content-Length') ?? '0') > max) return null
  if (!req.body) return new Uint8Array()
  const reader = req.body.getReader()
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

const readBytes = readCapped

const mediaType = (req: Request): string => (req.headers.get('Content-Type') ?? '').split(';')[0]!.trim().toLowerCase()

/** The parameters the token and revocation endpoints know (RFC 6749, 7009, 7523, 7636, 8707): only these are named in an answer. */
const FORM_PARAMS = new Set(['grant_type', 'code', 'redirect_uri', 'client_id', 'code_verifier', 'refresh_token', 'scope', 'resource', 'token', 'token_type_hint', 'client_secret', 'client_assertion', 'client_assertion_type'])

/** An `application/x-www-form-urlencoded` body. A parameter sent twice is an error (OAuth 2.1 §3.1, §3.2). */
async function readForm(req: Request): Promise<Record<string, string> | Response> {
  if (mediaType(req) !== 'application/x-www-form-urlencoded') return oauthError(400, 'invalid_request', 'The body must be application/x-www-form-urlencoded.')
  const bytes = await readBytes(req, MAX_FORM_BYTES)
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
  const bytes = await readBytes(req, OAUTH_LIMITS.registrationBytes)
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

const SCOPE_TEXT: Record<OAuthScope, string> = {
  read: 'query and search your telemetry (metrics)',
  'dashboards:read': 'read dashboards and their history',
  'dashboards:write': 'propose dashboard changes and new dashboards, for a person to apply',
  'dashboards:apply': 'change dashboards directly, only if the tenant lets agents apply',
  'monitors:read': 'read monitors and their alerts',
}

/**
 * What the page says of one scope: what it lets an application do and, on a line of its own, what it includes. Behind
 * the description that would be longer than a window shows (design-system/reviews/consent-includes).
 */
function scopeLines(s: OAuthScope, pad: number): string[] {
  const includes = OAUTH_SCOPE_INCLUDES[s]
  const lines = [`              ${s.padEnd(pad)}  ${SCOPE_TEXT[s]}`]
  if (includes.length > 0) lines.push(`              ${' '.repeat(pad)}  includes ${includes.join(' and ')}`)
  return lines
}

const PAGE_HEADERS = {
  'Content-Type': 'text/plain; charset=utf-8',
  ...NO_STORE,
  'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
}

const page = (status: number, text: string): Response => new Response(text, { status, headers: PAGE_HEADERS })

/** A request that cannot be returned to the application (unknown client, unregistered redirect): said here, never redirected (OAuth 2.1 §4.1.2.1). */
const cannotReturn = (why: string, after = 'Nothing was stored. Go back to the application and connect again.'): Response =>
  page(400, `viz: this authorization request cannot be completed.\n\n${why}\n\n${after}\n`)

/** The authorization page refused by the source limit (D70): a page for the person, as every answer here is. */
const pageTooMany = (r: Refusal): Response =>
  new Response(`viz: too many requests.\n\ntoo_many_requests: ${r.why}\n\nNothing was stored. Reload this page after ${r.retryAfterS} seconds.\n`, { status: 429, headers: { ...PAGE_HEADERS, 'Retry-After': String(r.retryAfterS) } })

/**
 * An error the application should hear about. OAuth would redirect it to the callback; this
 * server does not redirect by itself (every registered callback is the application's own claim),
 * so it shows the error and the link that would deliver it.
 */
function toClient(redirectUri: string, state: string | null, issuer: string, error: string, description: string): Response {
  // The characters an `error_description` may have (OAuth 2.1 §4.1.2.1).
  const link = callback(redirectUri, { error, error_description: description.replace(/[^\x20\x21\x23-\x5b\x5d-\x7e]/g, ''), state, iss: issuer })
  return page(400, `viz: the application asked for something this server does not grant.\n\n${error}: ${description}\n\nNothing was stored. To tell the application, open:\n\n  ${link}\n\nor close this page.\n`)
}

/** A metadata document that could not be fetched for a moment (D99, the draft §6.1: transient): nothing stored, retry. */
const documentUnavailable = (retryAfterS: number): Response =>
  new Response(`viz: the application's description could not be read just now.\n\nNothing was stored. Go back to the application and connect again in a minute.\n`, { status: 503, headers: { ...PAGE_HEADERS, 'Retry-After': String(retryAfterS) } })

/** The client an authorization request names: a registration this server signed, or a metadata document it fetched (D99). */
type AuthzClient = { name: string; uris: string[]; document: string | null; fetched: number; stale: boolean } | Response

async function authzClient(env: OAuthHttpEnv, cfg: OAuthConfig, clientId: string | null, network: string): Promise<AuthzClient> {
  if (clientId !== null && isClientIdUrl(clientId)) {
    // The snapshot the approval relies on is signed with the registration key: without it, nothing.
    if (!cfg.clientKey) return cannotReturn('This server cannot accept applications identified by a URL: OAuth is not configured on this deployment.')
    // The URL's own rules concern only the string the requester sent: said in full.
    const problem = clientIdUrlProblem(clientId, cfg.hosts)
    // Connecting again fails the same way: said so (design review of the consent page, round 2, R2-5).
    if (problem) return cannotReturn(`The application is identified by an address that viz does not accept: the client id ${problem}.`, 'Nothing was stored. Connecting again will fail the same way until the application\'s publisher fixes its address.')
    const got = await clientDocument(env, clientId, cfg.hosts, { network })
    // Never redirected (the draft §6.1): the person is told, and nothing is stored. What the fetch
    // found is not said to the requester, who may be anyone (review A2: the page would report the status
    // of any https path to anyone); the operator's log gets the reason, never the URL.
    if (!got.ok) {
      console.error('control: client metadata document not usable', got.why)
      return got.transient ? documentUnavailable(got.retryAfterS ?? 60) : cannotReturn('The address that identifies the application does not serve a usable client metadata document.')
    }
    return { name: got.name, uris: got.uris, document: clientId, fetched: got.fetched, stale: got.stale === true }
  }
  const reg = clientId === null ? null : await verifyClientId(cfg.clientKey, clientId)
  if (!reg) return cannotReturn('The application is not registered with this server, or its registration is damaged or from another deployment.')
  return { name: reg.name, uris: reg.uris, document: null, fetched: 0, stale: false }
}

async function authorize(req: Request, env: OAuthHttpEnv, cfg: OAuthConfig): Promise<Response> {
  if (req.method !== 'GET' && req.method !== 'HEAD') return page(405, 'viz: open this address in a browser (GET).\n')
  const q = new URL(req.url).searchParams
  const one = (name: string): string | null | undefined => {
    const all = q.getAll(name)
    return all.length > 1 ? undefined : (all[0] ?? null)
  }
  const clientId = one('client_id')
  const redirectUri = one('redirect_uri')
  if (clientId === undefined || redirectUri === undefined) return cannotReturn('client_id or redirect_uri was sent more than once.')
  // The network a document fetch's per-URL share is counted for: an IPv6 /48 (round 3, C1).
  const reg = await authzClient(env, cfg, clientId, documentNetwork(req.headers.get('CF-Connecting-IP')))
  if (reg instanceof Response) return reg
  // Exact match with a registered URI (OAuth 2.1 §4.1.1; MCP "Open Redirection"), except that a
  // registered loopback URI matches on any port (RFC 8252 §7.3; D100).
  if (redirectUri === null || redirectProblem(redirectUri) !== null || !redirectUriMatches(reg.uris, redirectUri)) {
    return cannotReturn('redirect_uri is missing or is not one the application registered (exactly, or a registered loopback address on another port).')
  }

  const state = one('state')
  if (state === undefined) return cannotReturn('state was sent more than once.')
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

  const request: AuthzRequest = { v: 1, client_id: clientId!, redirect_uri: redirectUri, scope: scope.ok, code_challenge: challenge, state, resource }
  // D99: what the document said, signed, for the approval to check without fetching it again; with
  // when the content was fetched, which may be earlier than now for a cached copy (round 2, B3).
  const signedAt = Math.floor(Date.now() / 1000)
  if (reg.document !== null) request.client_doc = await signDocument(cfg.clientKey!, { v: 1, cid: reg.document, name: reg.name, uris: reg.uris, iat: signedAt, fetched: Math.min(signedAt, Math.floor(reg.fetched / 1000)), stale: reg.stale })
  const handle = encodeRequest(request)
  const host = new URL(redirectUri).host
  const docHost = reg.document !== null ? new URL(reg.document).hostname : null
  const pad = Math.max(...scope.ok.map((s) => s.length))
  // Plain text (design-system README, Words, "Plain-text pages"): labels in sentence case, a host
  // before its URL, no capitalised prefixes, the decision rule first, and line breaks only between
  // sentences, so a narrow window wraps at words (design review of the consent page, C1-C6).
  const lines = [
    'viz: an application asks to act on your tenant',
    '',
    // Anyone can make this link and send it to a person (review of D44, m-5): the rule comes first.
    'Approve only a connection you started yourself, in the application you mean to connect.',
    'Anyone can make a link to this page and send it to you.',
    '',
    `Application:  ${displayName(reg.name)}`,
    '              The name the application gives itself. viz has not checked it.',
    // The draft §10.6: the client id's host is the one thing about the application that is verified,
    // and it shows only where the description is published (review A7; design review C1, C5).
    ...(reg.document !== null
      ? [
          `Published on: ${docHost}`,
          `              ${reg.document}`,
          '              viz read the application\'s description there. That shows only where it is published.',
          `              Anyone who can put files on ${docHost} could have written it.`,
          // A copy past its freshness, served because this URL could not be read again (round 2, B2),
          // with its age and why that matters (design review round 2, R2-3).
          ...(reg.stale ? staleCopySentences(reg.fetched, signedAt * 1000).map((l) => `              ${l}`) : []),
        ]
      : []),
    `Returns to:   ${host}`,
    `              ${redirectUri}`,
    // Where the approval code goes, in plain sentences (design review C2, C4). The draft §10.6: say
    // when it goes somewhere other than the host that published the description.
    ...(isLoopback(redirectUri)
      ? [`              That is a program on the computer that opens the "redirect" link (below)${docHost !== null ? `, not ${docHost}` : ''}.`, '              Any program listening on that port can receive the approval code.']
      : docHost !== null && new URL(redirectUri).hostname !== docHost
        ? [`              The approval code goes to ${new URL(redirectUri).hostname}, not to ${docHost}, which published the description.`]
        : []),
    'Asks for:',
    ...scope.ok.flatMap((s) => scopeLines(s, pad)),
    `Resource:     ${resource}`,
    `If approved:  access tokens last ${OAUTH_LIFETIMES.accessSeconds / 60} minutes and are renewed for at most ${OAUTH_LIFETIMES.grantDays} days; revocable at any time.`,
    '              It never gets a scope the approving key does not hold.',
    '',
    // At most about 125 characters a line (design review round 2, R2-4): broken between sentences.
    'There is no sign-in page yet.',
    'To approve, a person with an admin key of the tenant (a key of kind "key", holding the scopes to grant) sends:',
    '',
    `  curl -sS -X POST '${cfg.issuer}/api/v1/control/oauth/approve' \\`,
    '    -H "Authorization: Bearer $VIZ_ADMIN_KEY" -H \'Content-Type: application/json\' \\',
    `    -d '{"request":"${handle}"}'`,
    '',
    '  With "dryRun": true it shows exactly what would be granted and changes nothing.',
    '  With "scopes": [...] it grants fewer than asked.',
    '',
    ...(reg.document !== null ? [`Approve within ${CLIENT_METADATA.snapshotSeconds / 60} minutes. After that, start the connection again in the application, so that viz reads its description anew.`] : []),
    `The answer's "redirect" is a link for this browser. Open it within ${OAUTH_LIFETIMES.codeSeconds / 60} minutes to hand the application its approval code.`,
    'To refuse, close this page. Nothing has been stored.',
    '',
    `request: ${handle}`,
    '',
  ]
  return page(200, req.method === 'HEAD' ? '' : lines.join('\n'))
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
    if (SOURCE_FIRST[path]?.includes(req.method)) {
      const authorizes = path === '/oauth/authorize'
      if (authorizes && unseen(req)) return page(403, 'viz: this address is opened in a window of its own. A page of another site cannot read it.\n')
      const limited = await limitSource(env, req, authorizes ? 'authorize' : 'register')
      if (limited) return authorizes ? pageTooMany(limited) : tooMany(limited.why, limited.retryAfterS, 'Nothing was read or changed.')
    }
    if (path === '/oauth/register') return await register(req, cfg)
    if (path === '/oauth/authorize') return await authorize(req, env, cfg)
    if (path === '/oauth/token') return await token(req, env, laterOf(ctx))
    if (path === '/oauth/revoke') return await revoke(req, env, laterOf(ctx))
    return oauthError(404, 'invalid_request', 'No such OAuth endpoint.')
  } catch (e) {
    // Never the message: it could carry a parameter of this request.
    console.error('control: oauth endpoint failed', path, e instanceof Error ? e.name : 'error')
    return oauthError(500, 'server_error', 'Something went wrong on our side. Nothing was issued.')
  }
}
