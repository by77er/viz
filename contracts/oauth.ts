/**
 * OAuth 2.1 for agents: what an MCP client (Claude, an IDE agent) holds when a person has let it
 * act on a tenant, and how the agent surface (mcp/) checks it. Decision D44; MCP specification
 * 2026-07-28, "Authorization" (https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization).
 *
 * The objects are the control plane's (control/), kept in each tenant's `Tenant` Durable Object:
 *
 *   client         a public client, known in one of two ways:
 *                  - by its Client ID Metadata Document (draft-ietf-oauth-client-id-metadata-document;
 *                    MCP 2026-07-28 "Client Registration", the preferred way; decision D99): the
 *                    client id is an https URL (`CLIENT_ID_URL_RULES`) where the client publishes
 *                    its metadata. Control fetches it when the authorization page is asked for,
 *                    under `CLIENT_METADATA`'s bounds, and hands the person a signed snapshot of what
 *                    it found (`ClientDocument`) with the request;
 *                  - by dynamic registration (RFC 7591; deprecated by MCP 2026-07-28, kept as the
 *                    fallback). Registration stores nothing: the client id is the registration,
 *                    signed by control (`ClientRegistration`).
 *                  Either way a client is stored in a tenant (bound) when a person of that tenant
 *                  first approves it, and deleted once it has had no live grant for
 *                  `clientIdleDays`; at `OAUTH_LIMITS.clientsPerTenant` the least recently used
 *                  bound client with no live grant gives way to a new one (D101). An unbound
 *                  registration expires after
 *                  `unboundRegistrationSeconds`, a document snapshot after
 *                  `CLIENT_METADATA.snapshotSeconds`.
 *   redirect URI   matched exactly against the client's registered or published ones, except that a
 *                  registered loopback URI matches the same URI with any port (`redirectUriMatches`,
 *                  RFC 8252 §7.3; D100).
 *   grant          what a person approved: one client, scopes and the wording they were shown in
 *                  (`OAUTH_WORDS_VERSION`), one resource (audience: one of
 *                  `oauthResources`, the agent surface's `/mcp` on the public origin or on a host
 *                  alias, D102), an
 *                  absolute expiry. Backed by an ordinary agent API key named `oauth:<grantId>`
 *                  with exactly the grant's scopes, which the agent surface uses for its own
 *                  downstream calls (never the client's token: the spec forbids token
 *                  passthrough). The key's secret is never stored in clear: it is sealed under
 *                  each live code, access token and refresh token, so only a holder of one of
 *                  them, through control, can recover it.
 *   code           single use, `codeSeconds`, PKCE S256 only, bound to the client, the exact
 *                  redirect URI and the resource. A second use revokes the grant.
 *   access token   `accessSeconds`, bound to the grant's resource. Checked by control on every
 *                  request (`introspectAccessToken`), so revocation is immediate at the resource.
 *   refresh token  rotated on every use; the used one is kept for a while, and presenting it again
 *                  revokes the whole grant (reuse detection).
 *
 * Rules:
 * - Tenant-scoped: each credential names its tenant in clear so the server can find the tenant's
 *   object; that object holds only the SHA-256 of the whole credential, so a credential edited to
 *   name another tenant matches nothing there. Nothing else in a request is read for the tenant.
 * - Scopes are drawn from control's scope set (`control/src/routes.ts` SCOPES), limited to
 *   `OAUTH_SCOPES`, and a grant never holds a scope its approver's own key does not hold
 *   (`admin` counts as the dashboards scopes control lets it stand for, and is never granted).
 * - Only a person approves: an identity of kind `key` or `user` with `admin`, never an agent.
 *   A grant follows its approver's key: suspended while it is disabled, ended once it is deleted.
 *   Until a person (`user`) can be checked the same way, the check fails closed: an approver whose
 *   subject is not `key:<id>` is refused at approval, and a grant recorded with one is ended.
 * - Every RPC result carries `v` (COMPATIBILITY.md §3.1); a caller refuses a `v` it does not know.
 *   Nothing here throws for bad input.
 *
 * Versions: 1 (all formats and results below).
 */

import type { SchemaTooNew } from './schema'

export const OAUTH_VERSION = 1

/**
 * Scopes a grant may hold: the ones the agent surface checks (`mcp/src/auth.ts` SCOPES).
 * Never `admin` (total in control), `write` (ingest), `monitors:write` or `monitors:ack`.
 */
export const OAUTH_SCOPES = ['read', 'dashboards:read', 'dashboards:write', 'dashboards:apply', 'monitors:read'] as const
export type OAuthScope = (typeof OAUTH_SCOPES)[number]

/**
 * What each scope lets an application do, in the words a person approves: the text form of
 * `/oauth/authorize` and the approval page (D107) say the same. True for what the agent surface serves
 * today, which is all a grant reaches: `read` runs PromQL there, and no tool returns traces or logs.
 *
 * Whether the tenant lets applications use `dashboards:apply` is not in its words: it is a setting that can change after the
 * approval, and `agentsMayApply` below says what it is now.
 */
export const OAUTH_SCOPE_WORDS: Readonly<Record<OAuthScope, string>> = {
  read: 'read your metrics, logs and traces',
  'dashboards:read': 'read dashboards and their history',
  'dashboards:write': 'suggest new dashboards and changes, for a person to apply',
  'dashboards:apply': 'change dashboards by itself, without asking',
  'monitors:read': 'read monitors and their alerts',
}

/**
 * Which wording of `OAUTH_SCOPE_WORDS` this release shows. Raised with the words whenever a grant approved under the old ones would
 * otherwise reach more than they said: nobody's approval grows behind their back. A grant keeps the version it was approved
 * under, through all its renewals, and the agent surface is told it with every token (`IntrospectionResult.wordsVersion`) and serves
 * no more than those words said. Approving the application again makes a grant under the current version.
 *
 * Whoever raises it changes `mcp/` in the same release (`metricsOnly` in `mcp/src/clients.ts`): a test there fails until they do
 * (`mcp/test/oauth.test.ts`).
 *
 *   1  (2026-11) `read` is metrics.
 *   2  (2027-01) `read` is metrics, logs and traces (D110). A grant under 1 reads metrics, and nothing of the other two.
 */
export const OAUTH_WORDS_VERSION = 2

/**
 * What a scope includes: whoever holds it can do these too, whether they are named or not (`control/src/routes.ts` and
 * `mcp/src/auth.ts` decide so; a test in each holds this table to them). A person who approves is told, and nothing says of an
 * included scope that it was left out.
 */
export const OAUTH_SCOPE_INCLUDES: Readonly<Record<OAuthScope, readonly OAuthScope[]>> = {
  read: [],
  'dashboards:read': [],
  'dashboards:write': ['dashboards:read'],
  'dashboards:apply': ['dashboards:read', 'dashboards:write'],
  'monitors:read': [],
}

/** What a client gets when it names no scope, and what the resource advertises as enough to start: read only. */
export const OAUTH_DEFAULT_SCOPES = ['read', 'dashboards:read', 'monitors:read'] as const satisfies readonly OAuthScope[]

/** The scope an approver must hold, as a person (kind `key` or `user`). */
export const OAUTH_APPROVER_SCOPE = 'admin'

/**
 * A grant's key is named `oauth:<grantId>`. The prefix is reserved, as `service:` is: a person
 * cannot create a key with it, and such a key is rotated or deleted only through its grant.
 */
export const GRANT_KEY_PREFIX = 'oauth:'

/** Scopes `admin` stands for in control (its dashboards routes accept it); a grant approved by an admin key may carry these. */
export const ADMIN_IMPLIES = ['dashboards:read', 'dashboards:write', 'dashboards:apply'] as const

export const OAUTH_LIFETIMES = {
  /**
   * Authorization code, at the upper end of OAuth 2.1's advice. The approval page (D107) delivers it at once, but a
   * person whose agent runs on another computer than their browser copies the address by hand, and so does one who
   * approves through the control API.
   */
  codeSeconds: 600,
  accessSeconds: 3_600,
  /** A refresh token unused this long expires, and the grant with it. */
  refreshSeconds: 30 * 86_400,
  /** A grant ends this long after approval whatever happens. */
  grantDays: 90,
  /** A registration no person approved within this time is refused at approval. */
  unboundRegistrationSeconds: 86_400,
  /** A bound client with no live grant for this long is deleted. */
  clientIdleDays: 30,
  /** How long a rotated refresh token is kept, so that presenting it again is recognised as reuse. */
  rotatedRefreshKeepSeconds: 86_400,
} as const

export const OAUTH_LIMITS = {
  /**
   * Bound clients per tenant. At the bound, approving a new client first deletes the least recently
   * used bound client that can be bound again unchanged: one with no live grant (it can obtain
   * nothing: no code, no token) that is identified by a metadata document, or was registered less
   * than `unboundRegistrationSeconds` ago, or whose last grant ended more than
   * `clientEvictableAfterDays` ago. When none qualifies, the least recently used bound client with
   * no live grant gives way all the same (round 2 of D99–D105's review, B4): a registered client that
   * kept its id then gets `registration-expired` at its next approval, whose text says to remove viz
   * from the application and add it again, which is less harm than refusing every new application
   * for up to `clientEvictableAfterDays`. The approval is refused (409 `too-many-clients`) only when
   * every bound client holds a live grant (D101). So a client that registers anew on every connection
   * (Claude's fallback) fills the tenant only with clients that hold live grants, and those are bounded
   * by `liveGrantsPerTenant`.
   */
  clientsPerTenant: 50,
  /** D101: a registered client older than 24 hours is preferred to give way at the bound only this long after its last grant ended. */
  clientEvictableAfterDays: 7,
  /** Live grants per tenant. */
  liveGrantsPerTenant: 50,
  /** Approvals per tenant in any hour. */
  approvalsPerHour: 20,
  redirectUrisPerClient: 5,
  redirectUriLength: 512,
  clientNameLength: 100,
  stateLength: 512,
  /** A registration request body, in bytes. */
  registrationBytes: 8_192,
  /**
   * Refresh tokens issued per grant in any 60 s (the code exchange's included), counted exactly in
   * the tenant's object (D70). Over it, `/oauth/token` refuses a refresh with `rate_limited` before
   * the presented token is spent: a client stuck in a refresh loop writes at most this many times a
   * minute, from any number of Cloudflare locations.
   */
  refreshesPerGrantPerMinute: 6,
} as const

/**
 * Refused by a rate limit before the tenant's object was asked (D70): retryable, nothing was
 * written, and a credential presented with the request is not spent. `retryAfterMs`: when to try
 * again. Added 2026-11-19 within version 1 of `TokenResult` and `OAuthIntrospectionResult`
 * (COMPATIBILITY.md §4, "new statuses that callers already fail closed on": control's own Worker
 * reads the first; the agent surface answers a status it does not know with a retryable 503).
 */
export interface RateLimited {
  v: 1
  status: 'rate_limited'
  retryAfterMs: number
}

// ---- resources (D102) ----

/**
 * The hosts a deployment keeps as aliases of its public origin, from `VIZ_HOST_ALIASES` (the
 * gateway's variable, D75: JSON `[{ "host": "vis.bitcru.sh", "deprecated": <unix s> }]`, written by
 * deploy/configure.mjs): the host names, or null when the value is set but is not such a list (the
 * caller then accepts no alias: it fails closed). Absent or empty: none.
 */
export function hostAliases(raw: string | undefined): string[] | null {
  if (raw === undefined || raw.trim() === '') return []
  try {
    const v = JSON.parse(raw) as unknown
    if (!Array.isArray(v)) return null
    const out: string[] = []
    for (const a of v as { host?: unknown; deprecated?: unknown }[]) {
      if (typeof a !== 'object' || a === null || typeof a.host !== 'string' || !/^[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?$/.test(a.host) || !a.host.includes('.')) return null
      if (!Number.isSafeInteger(a.deprecated) || (a.deprecated as number) < 0) return null
      out.push(a.host)
    }
    return out
  } catch {
    return null
  }
}

/**
 * The resources tokens are issued for (D102): the agent surface's MCP endpoint at the public origin,
 * `<origin>/mcp`, first, then `https://<alias>/mcp` for each host alias. A grant is for exactly one;
 * the authorization server takes the one the client names (RFC 8707 `resource`; the first when it
 * names none); the agent surface names, at introspection, the one it was reached at (by the request's
 * host, when that host is an alias; otherwise the first), so a token is good only at the address it
 * was issued for. One issuer for all of them: the public origin.
 */
export function oauthResources(origin: string, aliases: readonly string[]): string[] {
  const base = origin.replace(/\/+$/, '')
  const out = [`${base}/mcp`]
  for (const h of aliases) {
    const r = `https://${h}/mcp`
    if (!out.includes(r)) out.push(r)
  }
  return out
}

/**
 * D102, review A5: a grant for an alias resource is honoured only when it was created at or after
 * this instant. Before D75 (released 2026-11-28) `https://vis.bitcru.sh/mcp` was the public origin's
 * resource; from D75 until D102 no grant for it could be created (authorization refused it). Grants
 * from before D75 therefore stay refused (`invalid_grant` at the token endpoint, `audience` at
 * introspection) instead of coming back to life when D102 serves the resource again.
 */
export const ALIAS_GRANTS_NOT_BEFORE_MS = Date.UTC(2026, 11, 10)

// ---- credentials ----

/**
 * `<prefix>1.<tenant>.<secret>`: the secret is 43 base62 characters (`BASE62`). The tenant is
 * `contracts/ledger.ts` TENANT_ID, which has no `.`. Format version 1 is the `1` in the prefix.
 *
 * The 43 characters are a `CREDENTIAL_TAG.randomChars`-character body followed by a
 * `CREDENTIAL_TAG.tagChars`-character tag: the first 16 bytes of HMAC-SHA-256, under a key derived
 * (HKDF-SHA-256, salt `CREDENTIAL_TAG.salt`) from control's `OAUTH_CLIENT_KEY`, of
 * `<prefix>1.<tenant>.<body>`, each byte as `BASE62[byte % 62]`. The tag lets control refuse a
 * made-up credential in the Worker, before the tenant's object is asked (review of D44, M-2); it
 * does not make a credential valid: only the tenant's object, which holds the SHA-256 of the whole
 * credential, says that. Replacing `OAUTH_CLIENT_KEY` therefore ends every code and token too (a
 * client connects again). Added 2026-11-19, before any release issued a credential.
 *
 * The body has two layouts. Every reader of version 1 reads both, because the shape and the tag
 * are the same: a reader that does not know layout 2 sees 27 opaque characters, as before.
 * - **Layout 1** (issued by releases before the review of D70): 27 characters from a CSPRNG.
 * - **Layout 2** (`CREDENTIAL_LAYOUT`, issued since the review of D70, B-1, 2026-11-19): the marker
 *   `e`, the credential's expiry in 4 characters, and 22 characters from a CSPRNG (about 131 bits;
 *   with the tag, which only `OAUTH_CLIENT_KEY` can make, this is what makes the credential
 *   unguessable). The expiry is whole minutes since `CREDENTIAL_LAYOUT.expiryEpochMs`, rounded
 *   up, base62 with the most significant character first (good until 2054-12): the moment the
 *   tenant's object stops accepting the credential, or a little later, never earlier. The tag
 *   covers it, so the Worker can refuse a credential past its expiry before any limit counts it
 *   and before any object is asked (`credentialExpiresAt`; D70).
 * A layout 1 body begins with `e` one time in 62 and is then read as layout 2 with an expiry
 * uniform over 28 years; layout 1 credentials live 30 days at most, so in the month after the
 * change about 1 in 11,600 of them could be read as expired early (by 2026-12-26, if layout 2
 * reaches production in 2026-11). Production has served layout 1 since 2026-11-19 (fb77292, PR #8),
 * so any credential it issued is such a credential; one refused early this way is re-approved by a person.
 */
export const OAUTH_CREDENTIAL = /^(vzc|vza|vzr)1\.([A-Za-z0-9_-]{1,64})\.([A-Za-z0-9]{43})$/
export const CREDENTIAL_PREFIX = { code: 'vzc1', access: 'vza1', refresh: 'vzr1' } as const
/** `randomChars`: the body's length, the characters before the tag (named before layout 2 put more than randomness in it). */
export const CREDENTIAL_TAG = { randomChars: 27, tagChars: 16, salt: 'viz.oauth.credential-tag/v1' } as const
/** The order of base62 digits in a credential's tag and in layout 2's expiry. */
export const BASE62 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'
/** Layout 2 of a credential's body (above): marker, expiry, random characters; 1 + 4 + 22 = `CREDENTIAL_TAG.randomChars`. */
export const CREDENTIAL_LAYOUT = {
  marker: 'e',
  expiryChars: 4,
  /** 2026-11-01T00:00:00Z. */
  expiryEpochMs: 1_793_491_200_000,
  expiryUnitMs: 60_000,
  randomChars: 22,
} as const
export type CredentialKind = keyof typeof CREDENTIAL_PREFIX

export function parseCredential(s: string): { kind: CredentialKind; tenant: string } | null {
  const m = OAUTH_CREDENTIAL.exec(s)
  if (!m) return null
  const kind = m[1] === 'vzc' ? 'code' : m[1] === 'vza' ? 'access' : 'refresh'
  return { kind, tenant: m[2]! }
}

/**
 * When a layout 2 credential expires (Unix ms; the object's own expiry or up to a minute later), or
 * null for a layout 1 credential or a string that is not a credential. Read only after the tag has
 * been verified: the tag is what makes the expiry the issuer's.
 */
export function credentialExpiresAt(s: string): number | null {
  const m = OAUTH_CREDENTIAL.exec(s)
  if (!m || m[3]![0] !== CREDENTIAL_LAYOUT.marker) return null
  let v = 0
  for (const ch of m[3]!.slice(1, 1 + CREDENTIAL_LAYOUT.expiryChars)) v = v * 62 + BASE62.indexOf(ch)
  return CREDENTIAL_LAYOUT.expiryEpochMs + v * CREDENTIAL_LAYOUT.expiryUnitMs
}

/**
 * A client id: `vzk1.<payload>.<mac>`, payload = base64url of the JSON `ClientRegistration`,
 * mac = base64url HMAC-SHA256 of the payload under control's `OAUTH_CLIENT_KEY`. Public clients
 * only (`token_endpoint_auth_method: none`): there is no client secret.
 */
export const CLIENT_ID = /^vzk1\.([A-Za-z0-9_-]{16,3000})\.([A-Za-z0-9_-]{43})$/

export interface ClientRegistration {
  v: 1
  /** 16 base62 characters: two registrations with the same metadata are different clients. */
  n: string
  /** Issued at, Unix seconds. */
  iat: number
  /** As the client gave it: untrusted text, shown cleaned and marked unverified. */
  name: string
  /** Exact redirect URIs: https, or http on localhost, 127.0.0.1 or [::1]; no fragment, no user info. */
  uris: string[]
}

/**
 * Whether `requested` (from an authorization request) is one of `registered` (D100):
 * - equal to one of them, character for character (OAuth 2.1 §4.1.1; RFC 9700 §4.1.3); or
 * - a loopback redirect (RFC 8252 §7.3, which names `127.0.0.1` and `[::1]`; `localhost`, which §8.3
 *   advises against but which Claude Code and others register, is matched the same way): one of
 *   `registered` is `http://<host>[:<port>]<rest>` with `<host>` one of `localhost`, `127.0.0.1`,
 *   `[::1]`, and `requested` is `http://<the same host>[:<any port>]<the same rest>` (path and query
 *   character for character). The port may differ or be absent on either side; nothing else may.
 * A non-loopback URI never matches on another port. `requested` must itself be an acceptable redirect
 * URI; the caller checks that first.
 */
export function redirectUriMatches(registered: readonly string[], requested: string): boolean {
  if (typeof requested !== 'string') return false
  if (registered.includes(requested)) return true
  const r = LOOPBACK_REDIRECT.exec(requested)
  if (!r) return false
  return registered.some((u) => {
    const m = LOOPBACK_REDIRECT.exec(u)
    return m !== null && m[1] === r[1] && m[3] === r[3]
  })
}

/** `http://<loopback host>[:<port>]<path and query>`, the host as written (lower case), the port 1 to 5 digits. */
const LOOPBACK_REDIRECT = /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d{1,5})?([/?][^#]*|)$/

// ---- Client ID Metadata Documents (D99) ----

/**
 * What control accepts as a client id that is a URL (draft-ietf-oauth-client-id-metadata-document-03
 * §3, plus control's own policy, which the draft allows: §10.2, §10.8). Checked before anything is
 * fetched; a client id that breaks one is refused (`invalid_client`, or a page that says why), never
 * fetched:
 * - `https:`, no user information, no port (policy: a fetch can only reach port 443), a path other
 *   than `/`, no query (the draft: SHOULD NOT), no fragment, ASCII, at most `CLIENT_METADATA.maxUrlLength`;
 * - already normalized: `new URL(id).href === id`, so no dot segments, no default port, no upper case
 *   host and no IPv4 written in another notation (`https://0x7f.1/`) survive, and the string that
 *   is compared (simple string comparison, §3) is the one that is fetched;
 * - the host is a DNS name of at least two labels, not an IP literal, not a special-use name
 *   (`localhost` and `*.localhost`, `*.local`, `*.internal`, `*.arpa`, `*.test`, `*.invalid`,
 *   `*.example`, `*.onion`, `*.lan`, `*.home`, `*.corp`), and not a host of this deployment (its
 *   public origin or an alias: §10.1, and no fetch of itself).
 * What cannot be checked in a Worker is where a name resolves: the runtime resolves and connects, and
 * offers no hook between the two (D99, "What a Worker cannot enforce").
 */
export const CLIENT_ID_URL_RULES = 'https, no user info, no port, a path other than /, no query or fragment, normalized, a public DNS name that is not this deployment'

/** Whether a client id is meant as a Client ID Metadata Document URL (the draft §9.1): control's own client ids begin `vzk1.`, never `https://`. */
export const isClientIdUrl = (clientId: string): boolean => typeof clientId === 'string' && clientId.startsWith('https://')

export const CLIENT_METADATA = {
  /** A client id URL, in characters. */
  maxUrlLength: 512,
  /** The document is read from the stream up to this many bytes, then refused (the draft §10.11 recommends 5 kB). */
  maxDocumentBytes: 5_120,
  /** The fetch (headers and body together) is abandoned after this long: a transient failure. */
  fetchTimeoutMs: 5_000,
  /** Without a usable `Cache-Control` max-age a valid document is kept this long (the draft §6.2: a minimum when none is indicated). */
  cacheDefaultSeconds: 300,
  /** Never kept longer than this, whatever the document's headers say (§6.2: a maximum). */
  cacheMaxSeconds: 3_600,
  /** Documents kept per isolate; the least recently used goes first. Errors and invalid documents are never kept (§6.2). */
  cacheEntries: 256,
  /** Redirect URIs a document may list. */
  maxRedirectUris: 10,
  /** How long after the authorization page made the snapshot a person may approve the request (the snapshot's age, `iat`). */
  snapshotSeconds: 3_600,
  /**
   * How long past its freshness a valid document may still be served, and only for its own URL: when
   * that URL's fetch fails transiently, or its own fetch budget refuses (D99; review A1, round 2 B2).
   * The authorization page says when it shows such a stale copy. A valid `no-store` answer, or an
   * invalid one, drops the copy.
   */
  staleMaxSeconds: 10_800,
} as const

/**
 * What control found in a client's metadata document when the authorization page fetched it, signed
 * so that the approval (in the tenant's object, which fetches nothing) can rely on it: format
 * `id.oauth-client-document` 1, `vzd1.<payload>.<mac>`, payload = base64url of this JSON, mac =
 * base64url HMAC-SHA-256 of the payload under a key derived (HKDF-SHA-256, salt
 * `CLIENT_DOCUMENT_SALT`) from control's `OAUTH_CLIENT_KEY`. Its own key and prefix, so a snapshot is
 * never accepted as a client id or the other way round. It travels inside the request handle a person
 * approves and is checked again there: signature, age (`CLIENT_METADATA.snapshotSeconds`), and that
 * `cid` is the request's client id.
 */
export interface ClientDocument {
  v: 1
  /** The client id: the URL the document was fetched from, equal to the document's `client_id`. */
  cid: string
  /** `client_name` as published: untrusted text, shown cleaned and marked unverified. */
  name: string
  /** `redirect_uris` as published, each acceptable to control (https, or http on a loopback host). */
  uris: string[]
  /** When the authorization page signed it, Unix seconds: its age (`CLIENT_METADATA.snapshotSeconds`) counts from here. */
  iat: number
  /**
   * When control fetched the content, Unix seconds, at most `iat`: earlier when the page used a cached
   * or stale copy. A bound client is updated from a snapshot only if its `fetched` is not older than
   * the one it was last bound or updated from, so an older copy cannot roll it back (round 2 of
   * D99–D105's review, B3). Added before format 1 was released.
   */
  fetched: number
  /**
   * Whether the page showed a copy past its freshness, because the document could not be read again
   * (the stale-if-error copy, `CLIENT_METADATA.staleMaxSeconds`). `fetched < iat` alone does not say
   * so: a copy still fresh in the cache also has it. The approval answer says it as the page did
   * (design review of the consent page, round 2, R2-1). Added before format 1 was released.
   */
  stale: boolean
}
export const CLIENT_DOCUMENT = /^vzd1\.([A-Za-z0-9_-]{16,8000})\.([A-Za-z0-9_-]{43})$/
export const CLIENT_DOCUMENT_SALT = 'viz.oauth.client-document/v1'

// ---- what a person sees ----

export interface OAuthActor {
  subject: string
  kind: 'user' | 'agent' | 'key' | 'system'
  name: string | null
}

export type GrantStatus = 'live' | 'suspended' | 'revoked' | 'expired'

/** A grant as the control API shows it (`GET /api/v1/control/oauth/grants`). No credential and no hash. */
export interface OAuthGrantView {
  id: string
  status: GrantStatus
  /**
   * `documentUrl`: the client id when it is a Client ID Metadata Document URL (D99), whose host is
   * the one thing about the client control has verified (it fetched the document from there); null
   * for a registered client. Added within version 1 (a new response field, COMPATIBILITY.md §4).
   */
  client: { name: string; redirectUris: string[]; registeredAt: string; documentUrl: string | null }
  scopes: OAuthScope[]
  /** The audience: the resource the tokens are for. */
  resource: string
  approvedBy: OAuthActor
  createdAt: string
  expiresAt: string
  lastUsedAt: string | null
  /** The agent key the resource acts with downstream: id and name (`oauth:<grantId>`). */
  key: { id: string; name: string } | null
  revokedAt: string | null
  revokedBy: OAuthActor | null
  /** person, client, code-reuse, refresh-reuse, wrong-client, not-exchanged, replaced, idle, approver-gone, expired. */
  revokeReason: string | null
  /**
   * Refresh tokens issued for the grant in the last 24 hours, the code exchange's included: counted
   * from the rows the tenant's object keeps (a rotated refresh token is kept a day for reuse
   * detection), so 0 once the grant has ended. A client that refreshes when its hour-long access
   * token runs out shows about 24; one rotating at `OAUTH_LIMITS.refreshesPerGrantPerMinute` shows
   * up to 8,640, the signature of collecting refresh tokens (review of D70, round 2, R2-M2). The
   * revocation's audit entry keeps the last count. Added 2026-11-19 within version 1 (a new
   * response field, COMPATIBILITY.md §4).
   */
  refreshesLastDay: number
}

// ---- the approval page (D107) ----

/**
 * The app's document that shows an authorization request to a person and takes their answer.
 *
 * `GET /oauth/authorize` has three forms, chosen by `Accept` (`HEAD` answers their headers):
 *
 *   text/html            for a browser: a small page that opens `OAUTH_APPROVAL_PATH` with the same query. It
 *                        checks nothing. A browser that runs no script reads on it what this is about and a
 *                        link to the text form.
 *   OAUTH_REQUEST_TYPE   for the approval page: `OAuthRequestView`, or an `OAuthRequestProblem`. The page
 *                        shows these and nothing it reads from its own address, which anyone can write.
 *   anything else        the plain text a person or an agent reads in a terminal, with the request to
 *                        approve through the control API. The default: for a wildcard, `application/json` and no `Accept`
 *                        at all, as before D107. Its words are for people and change; its last line is `request: ` and
 *                        what `POST /api/v1/control/oauth/approve` takes, for a program that reads it (one written now asks for
 *                        `OAUTH_REQUEST_TYPE`).
 *
 * No form redirects by HTTP, and none sends anything to the application by itself.
 */
export const OAUTH_APPROVAL_PATH = '/connect'

/** The media type of `OAuthRequestView`. Its own, so that no client asks for it by accident. */
export const OAUTH_REQUEST_TYPE = 'application/vnd.viz.oauth-request+json'

/**
 * `viz_text=1` in the query of `/oauth/authorize` asks for the plain text whatever `Accept` says. The
 * server's own, for a link: it is no part of the request, and like every parameter the server does not
 * know it changes nothing in it (OAuth 2.1 §3.1).
 */
export const OAUTH_TEXT_PARAM = 'viz_text'

/** An authorization request as control checked it, for the approval page. Every field is for display except `request` and `decline`. */
export interface OAuthRequestView {
  v: 1
  /** What `POST /api/v1/control/oauth/approve` takes back, unchanged. Never put in an address. */
  request: string
  client: {
    /** The name the application gives itself. Nobody checked it: one line of at most `clientNameLength` characters, without those that show as nothing or change direction (text.ts); not escaped. */
    name: string
    /**
     * Where the application's metadata document was read (D99): the client id URL and its host, the one thing control
     * verified. Null for an application that registered itself, about which nothing is verified. `stale`: the address
     * could not be read again just now, and this is the copy read at `readAt`.
     */
    publishedOn: { host: string; uri: string; readAt: string; stale: boolean } | null
  }
  /** Where the answer goes, approved or declined. */
  returnsTo: {
    /** With the port, when there is one. */
    host: string
    uri: string
    /** A program on the device whose browser opens it; any program listening on that port can receive the code. */
    loopback: boolean
    /** An https host other than the one that published the description. Always false when nothing was published. */
    otherHost: boolean
  }
  /** Asked for, in the order of the request. An approval may grant fewer and never more. */
  scopes: OAuthScope[]
  /**
   * `OAUTH_SCOPE_WORDS` of the control that made `request`, for every scope. `request` carries their version, so the page shows these and
   * none of its own: what the grant records is then what the person read, also while the app and control are of different releases.
   */
  words: Readonly<Record<OAuthScope, string>>
  /** The one address a token of this request works at. */
  resource: string
  /** Control's clock at this answer. Ages and the time left are counted from it, never from the browser's clock. */
  checkedAt: string
  /** When control stops accepting an approval of `request` (a document must have been read within `snapshotSeconds`), or null when `request` itself carries no such time. */
  approveBefore: string | null
  /** The address that tells the application a person declined (`error=access_denied`, with `state` and `iss`). Opened only by a press. */
  decline: string
}

export type OAuthRequestRefusal =
  /** client_id, redirect_uri or state is there more than once. */
  | 'parameter-repeated'
  /** This deployment has no `OAUTH_CLIENT_KEY`. */
  | 'oauth-unavailable'
  /** The client id is a URL that breaks `CLIENT_ID_URL_RULES`: connecting again fails the same way. */
  | 'client-id-refused'
  /** The address was read and serves no usable metadata document. */
  | 'client-document-unusable'
  /** The address could not be read for a moment (503, `Retry-After`). */
  | 'client-document-unavailable'
  /** No registration this server signed. */
  | 'client-unknown'
  | 'redirect-uri-unregistered'
  /** The application asked for something that is not offered; it may be told (`tell`). */
  | 'request-refused'
  /** Over a rate limit (429, `Retry-After`). */
  | 'too-many-requests'

/**
 * A request that cannot be approved: a problem (RFC 9457, `application/problem+json`) with the status and the words of the text form.
 *
 * `detail` and `fix` are viz's own sentences and hold no text of the request, which anyone can write: a refusal says what kind of thing
 * is wrong, not what was sent. One exception, for whoever wrote the application: a single scope that is not offered is named when it
 * looks like one (`[a-z0-9:._-]`, at most 40 characters). The token, revocation and registration endpoints hold to the same.
 */
export interface OAuthRequestProblem {
  type: string
  title: string
  status: number
  code: OAuthRequestRefusal
  /** Why, in sentences. */
  detail: string
  /** What to do next, in sentences. */
  fix: string
  /**
   * Where the application waits for the error, and the address that delivers it (OAuth 2.1 §4.1.2.1), only when the
   * redirect URI is one it registered. Opened only by a press; null in every other case.
   */
  tell: { host: string; uri: string; link: string } | null
}

/**
 * Another connection of the application being approved: a live grant that the approving key made and whose code the application took.
 * `lastUsedAt`: when it last got a token, which an application in use does about once an hour.
 */
export interface OAuthEarlierConnection {
  grant: string
  approvedAt: string
  lastUsedAt: string | null
}

/**
 * The body of `POST /api/v1/control/oauth/approve`: `request` (the handle), and as wanted `scopes` (fewer than asked for: some of them, or
 * in the place of one a narrower one that it includes), `ends` (grants out of `earlier` below, ended in the same transaction) and `dryRun`.
 *
 * The answer (201), the consent preview when `dryRun` is true
 * (then `redirect` is null and nothing is stored). The approver may be a person who saw the text form
 * of `/oauth/authorize`, or one who did not see it at all, so the answer carries what the page
 * says (design review of the consent page, C3).
 *
 * One approval per request (D107). A request is known by its application and its `code_challenge`, which a client makes anew for
 * each (OAuth 2.1 §4.1.1). Approved again while the code of the first approval is unused, the
 * first grant ends (`revokeReason` `replaced`) and a new code is issued, so an answer that was lost can
 * be asked for again. Once the code was used: 409 `already-approved`, a dry run included, and also when the grant it made has ended
 * since. Control remembers as long as it
 * keeps the code, at least `codeSeconds`; a later approval makes a grant whose code nobody waits for, which ends
 * after `codeSeconds` (`not-exchanged`).
 *
 * A refusal at a limit of the tenant (409 `too-many-grants`, `too-many-clients`, `too-many-keys`, 429 `too-many-approvals`) carries `earlier`,
 * `withheld` and `agentsMayApply` as this answer would, so that the person can make room with `ends`, and is not shown as allowed what the key does
 * not hold. `too-many-approvals` says also in how many seconds the next one is accepted: `retryAfterS`, and the header `Retry-After`.
 */
export interface OAuthApproveAnswer {
  outcome: 'approved'
  grant: OAuthGrantView
  /** Asked for, not granted: the approving key does not hold them, or `scopes` left them out. None that a granted one includes (`OAUTH_SCOPE_INCLUDES`). */
  withheld: OAuthScope[]
  /**
   * The application's earlier connections, newest first, that stay as they are. An application that signs in again gets a new grant,
   * and whether an earlier one is its own or another device's is not known here: every copy of an application that publishes its
   * description has the same client id. So nothing ends by itself, and the person who approves may end them with `ends`.
   */
  earlier: OAuthEarlierConnection[]
  /**
   * The ones `ends` named, which this approval ended. One that had ended by itself since it was shown is passed over; a grant that is not
   * an earlier connection of this application by this key is refused (422), and then nothing is approved.
   */
  ended: OAuthEarlierConnection[]
  /**
   * Whether the tenant lets applications change dashboards by themselves now (its setting `agentsMayApply`). False: `dashboards:apply` is
   * granted and does nothing until an admin turns the setting on. Absent from a control of a release before the approval page: not known.
   */
  agentsMayApply?: boolean
  /** Where the approval code goes: the redirect URI and its host (with port). */
  returnsTo: { host: string; uri: string }
  /**
   * Where the client's metadata document was read, for a client identified by one (D99): the client
   * id URL and its host, the one thing about the client control has verified. Null for a registered
   * client. `readAt` is when control read the description (ISO 8601), earlier than the page when it
   * showed a cached or stale copy. Added before D99 was released.
   */
  publishedOn: { host: string; uri: string; readAt: string } | null
  /**
   * Sentences for the approver, the page's included: the decision rule, that the name is unverified (the name itself is in `grant.client`), where the
   * description was published, that it is an older copy when the page showed a stale one, where the
   * code goes, what a granted scope includes, what was withheld, which earlier connections end or stay.
   */
  warnings: string[]
  /** The client's callback with code, state and iss, to open in the browser that started the connection; null in a dry run. */
  redirect: string | null
  codeExpiresAt: string
  shownOnce: true
}

// ---- the RPCs on the Tenant object (control/ only: its Worker and its own entrypoints) ----

/** The token endpoint's form, as received (RFC 6749 §4.1.3, §6; RFC 8707). */
export interface TokenRequest {
  grant_type: string
  client_id: string
  code?: string
  redirect_uri?: string
  code_verifier?: string
  refresh_token?: string
  resource?: string
  scope?: string
}

export type TokenErrorCode = 'invalid_request' | 'invalid_client' | 'invalid_grant' | 'invalid_scope' | 'invalid_target' | 'unsupported_grant_type'

/**
 * Results that say a presented credential is dead for good, which control's Worker records in its
 * list of dead credentials and then refuses before its tenant's fuse and before any object (D70,
 * after its second review, R2-M2). Each is a promise the tenant's object keeps, and each keeps a
 * second rule (third review, R3-B1): **nothing is called dead whose later presentation must still
 * reach the object**, which for a refresh token means: never a rotated token of a grant that is still
 * live, because presenting it again is what reuse detection ends the grant on.
 * - `TokenResult` `error` `invalid_grant` on the `refresh_token` grant: the presented refresh token
 *   will never be accepted again. It is unknown (never stored, expired and swept, or its grant's rows
 *   deleted), expired, rotated (presenting it ended the grant), of a grant that has ended or can no
 *   longer issue (revoked, expired, its approver's key deleted or expired, its own key gone), or it
 *   was presented by another client (which ended the grant), or it was spent by this very request
 *   without anything being issued. A rotated token answered `invalid_grant` here has just ended its
 *   grant by reuse detection, so nothing is left for a later presentation to detect.
 *   Every other error leaves it as it was (`invalid_request`, `invalid_scope`, `invalid_target`,
 *   `rate_limited`, `schema_too_new`).
 * - `IntrospectionResult` `inactive` with `unknown`, `expired` or `revoked`: the access token will
 *   never be active again. `suspended` (the grant's key or its approver's is disabled; enabling it
 *   resumes the grant) and `audience` (asked for another resource) are not dead.
 * - `RevokeResult` `ok` with `dead: true` (below).
 */
export const DEAD_INACTIVE_REASONS: readonly InactiveReason[] = ['unknown', 'expired', 'revoked']

export type TokenResult =
  | {
      v: 1
      status: 'ok'
      tokens: { access_token: string; token_type: 'Bearer'; expires_in: number; refresh_token: string; scope: string }
    }
  /** The description never contains a credential. */
  | { v: 1; status: 'error'; error: TokenErrorCode; description: string }
  | { v: 1; status: 'not_provisioned' }
  /** A refresh over `OAUTH_LIMITS.refreshesPerGrantPerMinute` for its grant; the presented token is not spent. */
  | RateLimited
  | SchemaTooNew

export type InactiveReason = 'unknown' | 'expired' | 'revoked' | 'suspended' | 'audience'

export type IntrospectionResult =
  | {
      v: 1
      status: 'active'
      tenant: string
      grant: string
      clientName: string
      /** As control's `whoami` names the grant's key: `key:<id>`. */
      subject: string
      kind: 'agent'
      /** The key's name, `oauth:<grantId>`. */
      name: string
      scopes: OAuthScope[]
      /**
       * The `OAUTH_WORDS_VERSION` a person approved the grant under. Absent from objects of releases before 2026-12-24: read as 1.
       * Added within version 1 (a new response field, COMPATIBILITY.md §4).
       */
      wordsVersion?: number
      /** As `whoami`'s: whether direct dashboard writes take effect for this identity. */
      mayApply: boolean
      /** The access token's expiry, Unix ms. */
      expiresAt: number
      /**
       * `viz_<keyId>_<secret>`: the grant's key, for the resource's own calls to the query
       * service, the control plane and the ruler. Never returned to a client, never logged.
       */
      credential: string
    }
  | { v: 1; status: 'inactive'; reason: InactiveReason }
  | { v: 1; status: 'not_provisioned' }
  | SchemaTooNew

/**
 * `dead`: after this call the presented token is not, and never will be again, a token the object
 * would act on: it was unknown, expired or of a grant that had ended, or this call ended it (an access
 * token alone, a refresh token with its grant). False whenever another client presented a token whose
 * grant is still live, which changes nothing: also for a **rotated** refresh token, whose later
 * presentation by its other holder must reach the object so that reuse detection ends the grant
 * (third review of D70, R3-B1; until then the doc and the code counted "rotated" as dead, which let a
 * thief list the owner's copy and keep a stolen grant alive). Absent from objects of releases before
 * 2026-11-19: read as unknown, never as dead. Added within version 1 (a new response field,
 * COMPATIBILITY.md §4).
 */
export type RevokeResult = { v: 1; status: 'ok'; dead?: boolean } | { v: 1; status: 'not_provisioned' } | SchemaTooNew

export interface TenantOAuthRpc {
  /** The token endpoint, for the tenant the presented code or refresh token names. */
  oauthToken(tenant: string, req: TokenRequest): Promise<TokenResult>
  /** RFC 7009. An access token ends; a refresh token ends its grant. Unknown tokens are not an error. */
  oauthRevoke(tenant: string, token: string, clientId: string): Promise<RevokeResult>
  /** For the resource: is this access token live, for this resource, and who is it. */
  introspectAccessToken(tenant: string, token: string, resource: string): Promise<IntrospectionResult>
}

// ---- the resource's entrypoint: what the agent surface (mcp/) may ask control, and nothing else ----

/**
 * A named `WorkerEntrypoint` export of viz-control (added 2026-11-19, review of D44, M-1). The agent
 * surface binds it as a service binding naming the entrypoint, with its own name in `props`:
 *
 *   { "binding": "OAUTH", "service": "viz-control", "entrypoint": "OAuthIntrospection",
 *     "props": { "caller": "viz-mcp" } }
 *
 * It replaces the agent surface's binding to the `Tenant` Durable Object class, which could call
 * every method of every tenant's object (`invoke` with any identity, `provision`, `serviceKey`,
 * `notificationTarget`). This entrypoint does one thing: introspect an access token.
 *
 * - The tenant is the one the token names. There is no tenant argument: a caller cannot point the
 *   question at a tenant other than the token's, and the tenant's object still holds only the
 *   token's hash, so a token edited to name another tenant matches nothing there.
 * - A call whose `ctx.props.caller` is not in `OAUTH_INTROSPECTION_CALLERS` is answered
 *   `unauthorized` and reaches no object.
 * - A token that is not shaped like an access token, or does not carry this deployment's tag
 *   (`CREDENTIAL_TAG`), is `inactive` (`unknown`) and reaches no object.
 * - A token with the tag whose layout 2 expiry has passed (`credentialExpiresAt`) is `inactive`
 *   (`expired`) and reaches no object (D70).
 * - A token its tenant's object has already called dead (`DEAD_INACTIVE_REASONS`), which control
 *   lists until the token's expiry, is `inactive` with the reason recorded and reaches no limit and
 *   no object (D70 after its second review, R2-M2). The list is eventually consistent: for about a
 *   minute after the first such answer, other places may still ask the object once.
 * - Results are `IntrospectionResult` (version 1, above) plus `unauthorized` and `rate_limited`
 *   (D70: too many introspections of this token, or of this token's tenant, in this Cloudflare
 *   location; checked after the tag and the expiry and before the tenant's object, so only a
 *   credential this deployment made, not yet expired, counts). Nothing throws for bad input.
 */
export const OAUTH_INTROSPECTION_ENTRYPOINT = 'OAuthIntrospection'

/** Callers allowed to introspect: the value of `props.caller` on their binding. */
export const OAUTH_INTROSPECTION_CALLERS: readonly string[] = ['viz-mcp']

/** What a caller's service binding carries in `props`. */
export interface OAuthIntrospectionProps {
  caller: string
}

export type OAuthIntrospectionResult = IntrospectionResult | { v: 1; status: 'unauthorized' } | RateLimited

export interface OAuthIntrospectionRpc {
  /** Is this access token live, for `resource` (the caller's own canonical URI), and who is it. Read only. */
  introspectAccessToken(token: string, resource: string): Promise<OAuthIntrospectionResult>
}
