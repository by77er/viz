import {
  CLIENT_METADATA,
  GRANT_KEY_PREFIX,
  type GrantStatus,
  type IntrospectionResult,
  OAUTH_LIFETIMES,
  OAUTH_LIMITS,
  OAUTH_SCOPES,
  OAUTH_SCOPE_INCLUDES,
  type OAuthApproveAnswer,
  type OAuthEarlierConnection,
  type OAuthGrantView,
  type OAuthScope,
  isClientIdUrl,
  parseCredential,
  redirectUriMatches,
  type TokenErrorCode,
  type TokenRequest,
  type TokenResult,
} from '../../contracts/oauth'
import { sha256Hex } from '../../dashboard/src/index.ts'
import { DAY_MS } from './caps'
import { staleCopySentences, verifyDocument } from './cimd'
import { Problem, invalid, notFound } from './errors'
import type { Actor } from './identity'
import { mayApply } from './ops-dashboards'
import { dropKey, mintKey, newKey } from './ops-keys'
import { general } from './ops-settings'
import { REFRESHES_PER_WINDOW, REFRESH_WINDOW_MS } from './ratelimit'
import {
  type AuthzRequest,
  approverScopes,
  callback,
  covers,
  decodeRequest,
  displayName,
  hashCredential,
  isLoopback,
  mintCredential,
  parseScope,
  pkceMatches,
  sameResource,
  grantServed,
  servedResource,
  sameString,
  seal,
  sealAad,
  unseal,
  verifyClientId,
  wordsShown,
} from './oauth'
import { type Ctx, NoChange, type Op, type Tenant } from './tenant'
import { decodeCursor, encodeCursor, fields, isRecord, iso, pageLimit, randomId } from './util'

/**
 * OAuth grants in the tenant's object (contracts/oauth.ts, decision D44).
 *
 * Person-facing operations go through the route table like every other mutation (one
 * transaction, one audit row, dry run): approve, list, get, revoke. The token endpoint,
 * revocation and introspection are RPCs on `Tenant` (`TenantOAuthRpc`), reached by control's
 * public OAuth endpoints and by the agent surface over the Durable Object binding.
 *
 * Secrets: codes and tokens are stored as SHA-256 only. The grant key's secret is stored sealed
 * under each live code and token (`oauth.ts` `seal`); it is in clear only inside a request that
 * presented one of them. Sealing and unsealing are asynchronous (WebCrypto), so the token paths
 * run in phases: a transaction that checks and spends the presented credential, the crypto, then
 * a transaction that re-checks the grant and stores the new tokens.
 */

const SYSTEM: Actor = { subject: 'system:oauth', kind: 'system', name: null }
const HOUR_MS = 3_600_000
/** Revoked and expired grants are listed this long, then deleted (the audit log keeps them). */
const KEEP_CLOSED_MS = 90 * DAY_MS

export interface ClientRow {
  id: string
  client_id: string
  name: string
  redirect_uris: string
  registered_at: number
  bound_at: number
  bound_by: string
  last_used_at: number
}

export interface GrantRow {
  id: string
  client: string
  scopes: string
  resource: string
  key: string | null
  created_at: number
  created_by: string
  expires_at: number
  last_used_at: number | null
  revoked_at: number | null
  revoked_by: string | null
  revoke_reason: string | null
  /** The wording of the scopes it was approved under (contracts/oauth.ts, OAUTH_WORDS_VERSION). */
  words_version: number
}

interface CodeRow {
  hash: string
  grant_id: string
  challenge: string
  redirect_uri: string
  expires_at: number
  used_at: number | null
  sealed: string
}

interface TokenRow {
  hash: string
  kind: 'access' | 'refresh'
  grant_id: string
  scopes: string
  issued_at: number
  expires_at: number
  rotated_at: number | null
  sealed: string
}

const CLIENT_COLS = 'id, client_id, name, redirect_uris, registered_at, bound_at, bound_by, last_used_at'
const GRANT_COLS = 'id, client, scopes, resource, key, created_at, created_by, expires_at, last_used_at, revoked_at, revoked_by, revoke_reason, words_version'
const TOKEN_COLS = 'hash, kind, grant_id, scopes, issued_at, expires_at, rotated_at, sealed'

const loadGrant = (t: Tenant, id: string): GrantRow | undefined => t.one<GrantRow>(`SELECT ${GRANT_COLS} FROM oauth_grants WHERE tenant = ? AND id = ?`, t.tenant, id)
/** A stored client, its name cleaned as it is read: an earlier release may have stored it. */
const readable = (c: ClientRow): ClientRow => ({ ...c, name: displayName(c.name) })
const readClient = (t: Tenant, q: string, ...b: SqlStorageValue[]): ClientRow | undefined => {
  const c = t.one<ClientRow>(q, ...b)
  return c && readable(c)
}
const loadClient = (t: Tenant, id: string): ClientRow | undefined => readClient(t, `SELECT ${CLIENT_COLS} FROM oauth_clients WHERE tenant = ? AND id = ?`, t.tenant, id)
const keyOf = (t: Tenant, g: GrantRow) =>
  g.key === null ? undefined : t.one<{ id: string; name: string; key_id: string; disabled: number; expires_at: number | null }>('SELECT id, name, key_id, disabled, expires_at FROM keys WHERE tenant = ? AND id = ?', t.tenant, g.key)

/** The approver's key id (`key:<id>`), or null when the approver was not a key. */
function approverKeyId(g: GrantRow): string | null {
  let by: Partial<Actor> | null = null
  try {
    by = JSON.parse(g.created_by) as Partial<Actor>
  } catch {
    return null
  }
  return typeof by?.subject === 'string' && by.subject.startsWith('key:') ? by.subject.slice(4) : null
}

/**
 * The approver's own key: a grant is never broader than it, also later. While it is disabled the
 * grant is suspended; once it is deleted or expired the grant is dead (and the alarm ends it).
 * Fails closed: an approver that is not a key (a person signed in, later, or anything else) cannot
 * be checked yet, so its grant counts as gone (review of D44, M-1). `approve` refuses such an
 * approver in the first place; this ends any grant recorded with one.
 */
function approver(t: Tenant, g: GrantRow, now: number): 'live' | 'disabled' | 'gone' {
  const id = approverKeyId(g)
  if (id === null) return 'gone'
  const k = t.one<{ disabled: number; expires_at: number | null }>('SELECT disabled, expires_at FROM keys WHERE tenant = ? AND id = ?', t.tenant, id)
  if (!k || (k.expires_at !== null && k.expires_at <= now)) return 'gone'
  return k.disabled === 1 ? 'disabled' : 'live'
}

function status(t: Tenant, g: GrantRow, now: number): GrantStatus {
  if (g.revoked_at !== null) return g.revoke_reason === 'expired' ? 'expired' : 'revoked'
  if (g.expires_at <= now) return 'expired'
  const k = keyOf(t, g)
  const a = approver(t, g, now)
  if (!k || a === 'gone') return 'revoked'
  return k.disabled === 1 || a === 'disabled' ? 'suspended' : 'live'
}

export function grantView(t: Tenant, g: GrantRow, now: number): OAuthGrantView {
  const client = loadClient(t, g.client)
  const key = keyOf(t, g)
  return {
    id: g.id,
    status: status(t, g, now),
    client: {
      name: client?.name ?? 'unknown application',
      redirectUris: client ? (JSON.parse(client.redirect_uris) as string[]) : [],
      registeredAt: iso(client?.registered_at ?? 0)!,
      // D99: the one verified thing about a client identified by its metadata document's URL.
      documentUrl: client && isClientIdUrl(client.client_id) ? client.client_id : null,
    },
    scopes: JSON.parse(g.scopes) as OAuthScope[],
    resource: g.resource,
    approvedBy: JSON.parse(g.created_by) as Actor,
    createdAt: iso(g.created_at)!,
    expiresAt: iso(g.expires_at)!,
    lastUsedAt: iso(g.last_used_at),
    key: key ? { id: key.id, name: key.name } : null,
    revokedAt: iso(g.revoked_at),
    revokedBy: g.revoked_by === null ? null : (JSON.parse(g.revoked_by) as Actor),
    revokeReason: g.revoke_reason,
    // The rows reuse detection keeps a day (review of D70, round 2, R2-M2): the signature of
    // collecting refresh tokens, readable while the grant lives and kept by its revocation's audit entry.
    refreshesLastDay: t.one<{ n: number }>(
      "SELECT COUNT(*) AS n FROM oauth_tokens WHERE tenant = ? AND grant_id = ? AND kind = 'refresh' AND issued_at > ?",
      t.tenant, g.id, now - OAUTH_LIFETIMES.rotatedRefreshKeepSeconds * 1000,
    )!.n,
  }
}

/**
 * What ending a grant does, inside the caller's transaction: its tokens and its unused code are deleted, its key removed from SQLite and KV
 * (revocation generation bumped). The caller writes the audit entry. A used code stays until it would have expired, without
 * what it sealed: it is the record that its request was approved, so ending the grant does not make the request good again (D107).
 */
function endGrant(t: Tenant, g: GrantRow, actor: Actor, now: number, reason: string): void {
  t.run('UPDATE oauth_grants SET revoked_at = ?, revoked_by = ?, revoke_reason = ? WHERE tenant = ? AND id = ?', now, JSON.stringify(actor), reason, t.tenant, g.id)
  t.run('DELETE FROM oauth_tokens WHERE tenant = ? AND grant_id = ?', t.tenant, g.id)
  t.run('DELETE FROM oauth_codes WHERE tenant = ? AND grant_id = ? AND used_at IS NULL', t.tenant, g.id)
  t.run("UPDATE oauth_codes SET sealed = '' WHERE tenant = ? AND grant_id = ?", t.tenant, g.id)
  if (keyOf(t, g)) dropKey(t, g.key!, now)
}

/** End a grant (`endGrant`) with one audit entry. Idempotent. */
export function revokeGrant(t: Tenant, g: GrantRow, actor: Actor, now: number, reason: string): void {
  if (g.revoked_at !== null) return
  const before = grantView(t, g, now)
  endGrant(t, g, actor, now, reason)
  t.audit(actor, now, reason === 'expired' ? 'oauth.grant.expire' : 'oauth.grant.revoke', 'oauth-grant', g.id, before, grantView(t, loadGrant(t, g.id)!, now))
}

// ---- approve: the consent step ----

/** Made before the approval's transaction: WebCrypto is asynchronous, a transaction is not. Nothing here depends on stored state. */
export interface ApprovePrep {
  request: AuthzRequest | null
  /**
   * The client as the request's client id describes it, when that holds: a registration this server
   * signed (`document: false`), or, for a client id URL, the signed snapshot of its metadata document
   * the authorization page made (`document: true`, D99). Its age is checked in the transaction.
   */
  registration: { name: string; uris: string[]; iat: number; document: boolean; /** Unix s: when the content was fetched (a registration: `iat`). */ fetched: number; /** The page showed a stale copy (R2-1). */ stale: boolean } | null
  grantId: string
  /** Null when this deployment has no `OAUTH_CLIENT_KEY`: nothing can be issued. */
  code: string | null
  key: { keyId: string; secret: string }
  sealed: string
}

export async function prepareApprove(t: Tenant, body: unknown): Promise<ApprovePrep> {
  const request = decodeRequest(isRecord(body) ? body.request : undefined)
  let registration: ApprovePrep['registration'] = null
  if (request && isClientIdUrl(request.client_id)) {
    const d = await verifyDocument(t.oauth.clientKey, request.client_doc)
    if (d && d.cid === request.client_id) registration = { name: d.name, uris: d.uris, iat: d.iat, document: true, fetched: d.fetched, stale: d.stale }
  } else if (request) {
    const r = await verifyClientId(t.oauth.clientKey, request.client_id)
    if (r) registration = { name: r.name, uris: r.uris, iat: r.iat, document: false, fetched: r.iat, stale: false }
  }
  const grantId = `g_${randomId(22)}`
  const clientKey = t.oauth.clientKey
  // The code's expiry as its body carries it (D70): from now; the row's, from the approval's own clock a moment later, is the same or later.
  const code = clientKey === null ? null : await mintCredential('code', t.tenant, clientKey, Date.now() + OAUTH_LIFETIMES.codeSeconds * 1000)
  const key = mintKey()
  return { request, registration, grantId, code, key, sealed: code === null ? '' : await seal(code, key.secret, sealAad(t.tenant, grantId)) }
}

/** The client's other live grants that the same approver made and whose code was taken, newest first. A grant whose code nobody took ends by itself within `codeSeconds`. */
const connectionsOf = (t: Tenant, client: ClientRow, by: Actor, now: number): GrantRow[] =>
  t
    .all<GrantRow>(
      `SELECT ${GRANT_COLS} FROM oauth_grants g WHERE g.tenant = ? AND g.client = ? AND g.revoked_at IS NULL AND g.expires_at > ?
         AND NOT EXISTS (SELECT 1 FROM oauth_codes o WHERE o.tenant = g.tenant AND o.grant_id = g.id AND o.used_at IS NULL)
       ORDER BY g.created_at DESC, g.id`,
      t.tenant, client.id, now,
    )
    .filter((g) => `key:${approverKeyId(g)}` === by.subject)

/** The grants `ends` names, out of those the approver was shown. One that ended since (some applications end their own first) is passed over; any other is refused. */
function namedToEnd(t: Tenant, client: ClientRow | null | undefined, shown: readonly GrantRow[], ends: unknown, now: number): GrantRow[] {
  const refuse = () => invalid('"ends" must be a list of earlier connections of this application that your key approved.', 'Take them from "earlier" in the answer to a dry run.', { field: 'ends' })
  if (!Array.isArray(ends) || !ends.every((id) => typeof id === 'string')) throw refuse()
  return [...new Set<string>(ends)].flatMap((id) => {
    const g = shown.find((x) => x.id === id)
    if (g) return [g]
    const was = loadGrant(t, id)
    if (was && client && was.client === client.id && (was.revoked_at !== null || was.expires_at <= now)) return []
    throw refuse()
  })
}

/** Asked for and not in what is `granted`, by itself or by a wider scope. */
const notGiven = (asked: readonly OAuthScope[], granted: readonly OAuthScope[]): OAuthScope[] => asked.filter((s) => !covers(granted, s))

const connection = (g: GrantRow): OAuthEarlierConnection => ({ grant: g.id, approvedAt: iso(g.created_at)!, lastUsedAt: iso(g.last_used_at) })

const approve: Op = (t, c) => {
  const b = fields(c.input.body, ['request', 'scopes', 'ends', 'dryRun'], 'request body')
  const p = c.prepared as ApprovePrep
  const req = p.request
  if (!req) throw invalid('"request" is not an authorization request this server issued.', 'Copy "request" exactly from the page /oauth/authorize showed.', { field: 'request' })
  // Only a person decides what an agent may do (D29). Approving needs admin (the route) and a person's key.
  if (c.id.kind === 'agent') throw new Problem(403, 'approver-not-a-person', 'An agent key may not approve access for an application.', 'Approve with a person\'s key (kind "key") that has the admin scope.')
  // A grant follows its approver's key afterwards (`approver`). An approver that is not a key cannot
  // be followed yet, so it may not approve (fails closed; review of D44, M-1).
  if (!c.id.subject.startsWith('key:')) throw new Problem(403, 'approver-not-a-key', 'Only an API key of a person can approve access for an application today.', 'Approve with a person\'s key (kind "key") that has the admin scope.')
  if (p.code === null) throw new Problem(503, 'oauth-unavailable', 'OAuth is not configured on this deployment: it has no OAUTH_CLIENT_KEY, so nothing can be issued.', 'Ask the operator to deploy viz-control with its generated OAUTH_CLIENT_KEY (deploy/README.md).')
  const cfg = t.oauth
  const resource = servedResource(cfg, req.resource)
  if (resource === null) throw invalid('The request is for a resource this server does not issue tokens for.', `Tokens are issued for ${cfg.resources.join(', ')} only. Ask the application to connect to one of those addresses.`, { field: 'request' })

  // Asked for and not held by the key, and what the request's application has already: said also when a limit refuses the approval, so
  // that the person can make room with `ends` (contracts/oauth.ts, OAuthApproveAnswer).
  const mine = approverScopes(c.id.scopes)
  const { agentsMayApply } = general(t)
  const atLimit = (known: GrantRow[]) => ({ earlier: known.map(connection), withheld: notGiven(req.scope, req.scope.filter((s) => mine.has(s))), agentsMayApply })

  // The client: bound in this tenant already, or a signed registration young enough to bind now. A
  // client identified by its metadata document (D99) always needs a young snapshot, bound or not: the
  // document may have changed since it was bound, and the approval follows what it says now.
  let client = readClient(t, `SELECT ${CLIENT_COLS} FROM oauth_clients WHERE tenant = ? AND client_id = ?`, t.tenant, req.client_id)
  let evicted: ClientRow | null = null
  const reg = p.registration
  const byDocument = isClientIdUrl(req.client_id)
  if (byDocument) {
    if (!reg || !reg.document) throw new Problem(422, 'client-unknown', 'The description of the application that the authorization page read is missing from the request, or it is damaged or from another deployment.', 'Open the application\'s authorization link again and copy "request" exactly from the page.')
    if (c.now - reg.iat * 1000 > CLIENT_METADATA.snapshotSeconds * 1000) {
      throw new Problem(422, 'registration-expired', `The authorization page read the application's description more than ${CLIENT_METADATA.snapshotSeconds / 60} minutes ago.`, 'Open the application\'s authorization link again, so that viz reads its description anew, and approve the new request.')
    }
  }
  if (!client) {
    if (!reg) throw new Problem(422, 'client-unknown', 'The application\'s registration is not one this server issued, or it is damaged.', 'Ask the application to connect again: it registers itself anew.')
    if (!byDocument && c.now - reg.iat * 1000 > OAUTH_LIFETIMES.unboundRegistrationSeconds * 1000) {
      throw new Problem(422, 'registration-expired', 'The application registered more than 24 hours ago and is not (or no longer) approved in this tenant.', 'Ask the application to connect again: it registers itself anew. If it keeps reusing this registration, remove viz from the application and add it again.')
    }
    // The bound (D101): a client that cannot act (no live grant) gives way, one that can bind again
    // unchanged first, then least recently used first, as the alarm would remove it after
    // `clientIdleDays` anyway. Clients that re-register on every connection (dynamic registration, a
    // new client id each time) then cost one row each only while they hold a grant. Refused only when
    // every bound client holds a live grant (round 2 of the review, B4).
    if (t.one<{ n: number }>('SELECT COUNT(*) AS n FROM oauth_clients WHERE tenant = ?', t.tenant)!.n >= OAUTH_LIMITS.clientsPerTenant && !(evicted = inertClient(t, c.now))) {
      throw new Problem(409, 'too-many-clients', `This tenant already has ${OAUTH_LIMITS.clientsPerTenant} OAuth clients, each with a live grant.`, 'Revoke grants of applications no longer used (POST /api/v1/control/oauth/grants/{id}/revoke): an application with no live grant gives way to a new one.', atLimit([]))
    }
  }
  // A registration is immutable, so a bound one keeps its URIs; a document's are what it says now,
  // unless this snapshot's content was fetched before the content the client was last bound or
  // updated from (review A3; round 2, B3: `registered_at` holds that fetch time, not the signing time,
  // so a cached older copy signed later cannot roll it back either).
  const newer = byDocument && !!client && reg!.fetched * 1000 >= client.registered_at
  const uris = client && !newer ? (JSON.parse(client.redirect_uris) as string[]) : reg!.uris
  // Exact match against what the client registered (OAuth 2.1 §4.1.1, MCP "Open Redirection").
  if (!redirectUriMatches(uris, req.redirect_uri)) throw invalid('The redirect URI is not one the application registered.', 'Ask the application to connect again.', { field: 'request' })

  // One approval per request (D107), known by its application and its challenge, which a client makes for one
  // request (RFC 9700 §2.1.1). Its code was taken: the application has what it asked for, and another grant is
  // one nobody asked for. Its code was not: the answer was lost, or two pages were open, and the new
  // grant takes the first one's place. The first ends here, before the bounds below count it, and is
  // recorded in this approval's audit entry (one per mutation); a refusal or a dry run undoes it with
  // everything else. An application no longer bound (D101) is not known to be another one: its request counts as this one's.
  const earlier = t.one<{ grant_id: string; used_at: number | null }>(
    `SELECT o.grant_id, o.used_at FROM oauth_codes o JOIN oauth_grants g ON g.tenant = o.tenant AND g.id = o.grant_id LEFT JOIN oauth_clients c ON c.tenant = g.tenant AND c.id = g.client
      WHERE o.tenant = ? AND o.challenge = ? AND (c.client_id = ? OR c.id IS NULL) ORDER BY o.used_at IS NULL LIMIT 1`,
    t.tenant, req.code_challenge, req.client_id,
  )
  if (earlier && earlier.used_at !== null) {
    throw new Problem(409, 'already-approved', 'This request was approved already, and the application took its approval code. Nothing more was granted.', 'Go back to the application. If it is not connected, connect again from there: that makes a new request.', { grant: earlier.grant_id })
  }
  const replaced = earlier ? loadGrant(t, earlier.grant_id) : undefined
  if (replaced) endGrant(t, replaced, c.actor, c.now, 'replaced')

  // The application's earlier connections by this approver, and the ones of them the approver ends with this approval: named one by
  // one, so that what ends is what they were shown. They too end before the bounds count them, and are in this approval's audit entry.
  const known = client ? connectionsOf(t, client, c.actor, c.now) : []
  const ended = b.ends === undefined ? [] : namedToEnd(t, client, known, b.ends, c.now)
  for (const g of ended) endGrant(t, g, c.actor, c.now, 'person')
  const left = known.filter((g) => !ended.includes(g))

  // Scopes: what was asked, narrowed by the person if they wish, and never more than their own key holds.
  let wanted: OAuthScope[] = req.scope
  if (b.scopes !== undefined) {
    // Fewer than asked for: one left out, or in the place of one a narrower one that it includes. Never more.
    const within = OAUTH_SCOPES.filter((s) => covers(req.scope, s))
    if (!Array.isArray(b.scopes) || b.scopes.length === 0 || !b.scopes.every((s) => (within as unknown[]).includes(s))) {
      throw invalid('"scopes" must be a non-empty list chosen from the scopes the application asked for, and those they include.', `Choose from: ${within.join(', ')}.`, { field: 'scopes' })
    }
    wanted = within.filter((s) => (b.scopes as unknown[]).includes(s))
  }
  const granted = wanted.filter((s) => mine.has(s))
  const withheld = notGiven(req.scope, granted)
  const included = OAUTH_SCOPES.filter((s) => !granted.includes(s) && covers(granted, s))
  if (granted.length === 0) {
    throw new Problem(403, 'nothing-to-grant', 'Your key holds none of the scopes this would grant; an application never gets more than the person who approves it.', `Approve with a key that also holds ${wanted.join(', ')}, or grant fewer scopes.`, { requested: req.scope })
  }

  // Bounds per tenant.
  const recent = t.all<{ at: number }>('SELECT created_at AS at FROM oauth_grants WHERE tenant = ? AND created_at > ? ORDER BY created_at DESC LIMIT ?', t.tenant, c.now - HOUR_MS, OAUTH_LIMITS.approvalsPerHour)
  if (recent.length >= OAUTH_LIMITS.approvalsPerHour) {
    // The next is accepted once the oldest of the most recent ones that fill the hour is an hour old.
    const retryAfterS = Math.max(1, Math.ceil((recent.at(-1)!.at + HOUR_MS - c.now) / 1000))
    throw new Problem(429, 'too-many-approvals', `This tenant approved ${OAUTH_LIMITS.approvalsPerHour} OAuth clients in the last hour, the most it may.`, `Approve again in ${retryAfterS} seconds.`, { ...atLimit(left), retryAfterS }, { 'Retry-After': String(retryAfterS) })
  }
  if (t.one<{ n: number }>('SELECT COUNT(*) AS n FROM oauth_grants WHERE tenant = ? AND revoked_at IS NULL AND expires_at > ?', t.tenant, c.now)!.n >= OAUTH_LIMITS.liveGrantsPerTenant) {
    throw new Problem(409, 'too-many-grants', `This tenant already has ${OAUTH_LIMITS.liveGrantsPerTenant} live OAuth grants.`, 'Revoke grants that are no longer used: POST /api/v1/control/oauth/grants/{id}/revoke.', atLimit(left))
  }
  if (t.one<{ n: number }>('SELECT COUNT(*) AS n FROM keys WHERE tenant = ?', t.tenant)!.n >= t.caps.maxKeys) {
    throw new Problem(409, 'too-many-keys', `This tenant already has ${t.caps.maxKeys} keys; each grant needs one.`, 'Delete keys or revoke grants that are no longer used.', atLimit(left))
  }

  if (!client) {
    // The client that gives way at the bound (D101) goes in the same transaction, recorded in the
    // approval's own audit row (one row per mutation).
    if (evicted) t.run('DELETE FROM oauth_clients WHERE tenant = ? AND id = ?', t.tenant, evicted.id)
    const id = `c_${randomId(22)}`
    t.run(
      'INSERT INTO oauth_clients (tenant, id, client_id, name, redirect_uris, registered_at, bound_at, bound_by, last_used_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      t.tenant, id, req.client_id, reg!.name, JSON.stringify(reg!.uris), reg!.fetched * 1000, c.now, JSON.stringify(c.actor), c.now,
    )
    client = loadClient(t, id)!
  } else if (newer) {
    // The document as read for this approval (D99): its name and redirect URIs replace the bound ones,
    // and its fetch time becomes the client's (review A3, round 2 B3).
    t.run('UPDATE oauth_clients SET name = ?, redirect_uris = ?, registered_at = ?, last_used_at = ? WHERE tenant = ? AND id = ?', reg!.name, JSON.stringify(reg!.uris), reg!.fetched * 1000, c.now, t.tenant, client.id)
    client = loadClient(t, client.id)!
  } else {
    t.run('UPDATE oauth_clients SET last_used_at = ? WHERE tenant = ? AND id = ?', c.now, t.tenant, client.id)
  }
  const expiresAt = c.now + OAUTH_LIFETIMES.grantDays * DAY_MS
  const key = newKey(t, c.actor, c.now, { name: `${GRANT_KEY_PREFIX}${p.grantId}`, scopes: granted, kind: 'agent', expiresAt }, p.key)
  t.run(
    'INSERT INTO oauth_grants (tenant, id, client, scopes, resource, key, created_at, created_by, expires_at, words_version) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    t.tenant, p.grantId, client.id, JSON.stringify(granted), resource, key.view.id as string, c.now, JSON.stringify(c.actor), expiresAt, wordsShown(req),
  )
  const codeExpires = c.now + OAUTH_LIFETIMES.codeSeconds * 1000
  t.run(
    'INSERT INTO oauth_codes (tenant, hash, grant_id, challenge, redirect_uri, expires_at, used_at, sealed) VALUES (?, ?, ?, ?, ?, ?, NULL, ?)',
    t.tenant, hashCredential(p.code!), p.grantId, req.code_challenge, req.redirect_uri, codeExpires, p.sealed,
  )
  const view = grantView(t, loadGrant(t, p.grantId)!, c.now)
  t.audit(c.actor, c.now, 'oauth.grant.approve', 'oauth-grant', p.grantId, null, {
    ...view,
    ...(evicted ? { evictedClient: { id: evicted.id, name: evicted.name, redirectUris: JSON.parse(evicted.redirect_uris) as string[], lastUsedAt: iso(evicted.last_used_at) } } : {}),
    ...(replaced ? { replacedGrant: { id: replaced.id, scopes: JSON.parse(replaced.scopes) as OAuthScope[], createdAt: iso(replaced.created_at) } } : {}),
    ...(ended.length ? { endedGrants: ended.map((g) => ({ id: g.id, scopes: JSON.parse(g.scopes) as OAuthScope[], createdAt: iso(g.created_at) })) } : {}),
  })

  // The answer says what the page said, in the same words: the approver may not be the person who
  // saw the page (design review of the consent page, C3).
  const host = new URL(req.redirect_uri).host
  const docHost = byDocument ? new URL(req.client_id).hostname : null
  // `readAt`: when the description the page showed was read (design review round 2, R2-1).
  const publishedOn = byDocument ? { host: docHost!, uri: req.client_id, readAt: iso(reg!.fetched * 1000)! } : null
  // The sentences of the page, for somebody who approves without having seen it. None holds text the application chose but a host: its name is in
  // `grant.client`, its addresses in `publishedOn` and `returnsTo`.
  // Anyone can make an authorization link and ask a person to approve it (review of D44, m-5): said first, for every redirect.
  const warnings = ['Approve only if you started this yourself, just now. Anyone can make an authorization link and send it to you.']
  warnings.push("The application's name is the one it gives itself. viz has not checked it.")
  if (docHost !== null) warnings.push(`viz read the application's description on ${docHost}. Anyone who can put files there could have written it.`)
  else warnings.push('viz does not know who made the application. Any program can give itself this name.')
  // The page showed an older copy: so does the answer, with its age now (design review round 2, R2-1).
  if (publishedOn && reg!.stale) warnings.push(staleCopySentences(reg!.fetched * 1000, c.now).join(' '))
  if (isLoopback(req.redirect_uri)) {
    warnings.push(`The approval code goes to a program on the computer that opens the "redirect" link (${host})${docHost !== null ? `, not ${docHost}` : ''}. Any program listening on that port can receive it.`)
  } else if (docHost !== null && new URL(req.redirect_uri).hostname !== docHost) {
    warnings.push(`The approval code goes to ${new URL(req.redirect_uri).hostname}, not to ${docHost}, which published the description. Go on only if you know it.`)
  } else {
    warnings.push(`The approval code goes to ${host}, which the application chose. Go on only if you know it.`)
  }
  if (replaced) warnings.push('This request was approved before and its approval code was not used. That approval has ended; this one takes its place.')
  if (included.length) {
    const wider = granted.filter((g) => OAUTH_SCOPE_INCLUDES[g].some((s) => included.includes(s)))
    warnings.push(`${wider.join(' and ')} ${wider.length === 1 ? 'includes' : 'include'} ${included.join(' and ')}: the application can do that too.`)
  }
  if (withheld.length) warnings.push(`Not granted, because your key does not hold them or you left them out: ${withheld.join(', ')}.`)
  if (ended.length) warnings.push(`Earlier connections of this application that end with this approval: ${ended.length}.`)
  if (left.length) warnings.push(`Earlier connections of this application that your key approved and that stay: ${left.length}. To end them with this approval, name them in "ends" ("earlier" lists them).`)
  // A dry run is the consent preview: exactly what would be granted, and no code.
  const redirect = c.dryRun ? null : callback(req.redirect_uri, { code: p.code!, state: req.state, iss: cfg.issuer })
  const answer: OAuthApproveAnswer = { outcome: 'approved', grant: view, withheld, earlier: left.map(connection), ended: ended.map(connection), agentsMayApply, returnsTo: { host, uri: req.redirect_uri }, publishedOn, warnings, redirect, codeExpiresAt: iso(codeExpires)!, shownOnce: true }
  return { status: 201, body: answer }
}

// ---- grants: list, one, revoke ----

const list: Op = (t, c) => {
  const which = c.input.query.status?.[0] ?? 'live'
  if (which !== 'live' && which !== 'all') throw new Problem(400, 'bad-status', '"status" must be live or all.', 'Use status=live (the default) or status=all.')
  const limit = pageLimit(c.input.query.limit?.[0])
  const after = decodeCursor(c.input.query.cursor?.[0], ['number', 'string'])
  const rows = t.all<GrantRow>(
    `SELECT ${GRANT_COLS} FROM oauth_grants WHERE tenant = ? AND (created_at > ? OR (created_at = ? AND id > ?))${which === 'live' ? ' AND revoked_at IS NULL AND expires_at > ?' : ' AND ? > 0'} ORDER BY created_at, id LIMIT ?`,
    t.tenant, (after?.[0] as number) ?? -1, (after?.[0] as number) ?? -1, (after?.[1] as string) ?? '', c.now, limit + 1,
  )
  const page = rows.slice(0, limit)
  const last = page[page.length - 1]
  return { status: 200, body: { items: page.map((g) => grantView(t, g, c.now)), next: rows.length > limit && last ? encodeCursor([last.created_at, last.id]) : null } }
}

const get: Op = (t, c) => {
  const g = loadGrant(t, c.input.params.grant!)
  if (!g) throw notFound('grant')
  return { status: 200, body: { grant: grantView(t, g, c.now) } }
}

const revoke: Op = (t, c) => {
  fields(c.input.body, ['dryRun'], 'request body')
  const g = loadGrant(t, c.input.params.grant!)
  if (!g) throw notFound('grant')
  if (g.revoked_at !== null || g.expires_at <= c.now) throw new NoChange({ status: 200, body: { outcome: 'unchanged', grant: grantView(t, g, c.now) } })
  revokeGrant(t, g, c.actor, c.now, 'person')
  return { status: 200, body: { outcome: 'revoked', grant: grantView(t, loadGrant(t, g.id)!, c.now) } }
}

export const oauthOps = {
  'oauth.approve': approve,
  'oauth.grants.list': list,
  'oauth.grants.get': get,
  'oauth.grants.revoke': revoke,
} satisfies Record<string, Op>

// ---- the token endpoint ----

const fail = (error: TokenErrorCode, description: string): TokenResult => ({ v: 1, status: 'error', error, description })
type Spent = { error: TokenResult } | { grant: GrantRow; sealed: string; scopes: OAuthScope[] }

/** Revoked, expired, or its key gone: nothing more may be issued for it. A disabled (suspended) key still rotates; the resource refuses it. */
function issuable(t: Tenant, g: GrantRow, now: number): boolean {
  if (g.revoked_at !== null || g.expires_at <= now || approver(t, g, now) === 'gone') return false
  const k = keyOf(t, g)
  return k !== undefined && (k.expires_at === null || k.expires_at > now)
}

const clientMatches = (t: Tenant, g: GrantRow, clientId: string): boolean => {
  const client = loadClient(t, g.client)
  return client !== undefined && typeof clientId === 'string' && sameString(client.client_id, clientId)
}

function touch(t: Tenant, g: GrantRow, now: number): void {
  t.run('UPDATE oauth_grants SET last_used_at = ? WHERE tenant = ? AND id = ?', now, t.tenant, g.id)
  t.run('UPDATE oauth_clients SET last_used_at = ? WHERE tenant = ? AND id = ?', now, t.tenant, g.client)
}

/** The `authorization_code` grant (OAuth 2.1 §4.1.3, PKCE §4.1.3 / RFC 7636 §4.6, RFC 8707). */
export async function exchangeCode(t: Tenant, req: TokenRequest, now: number): Promise<TokenResult> {
  if (typeof req.code !== 'string' || typeof req.code_verifier !== 'string' || typeof req.redirect_uri !== 'string') {
    return fail('invalid_request', 'code, code_verifier and redirect_uri are required.')
  }
  const hash = hashCredential(req.code)
  const gone = 'The authorization code is unknown, expired or already used.'
  const spent = t.transaction((): Spent => {
    const row = t.one<CodeRow>('SELECT hash, grant_id, challenge, redirect_uri, expires_at, used_at, sealed FROM oauth_codes WHERE tenant = ? AND hash = ?', t.tenant, hash)
    if (!row) return { error: fail('invalid_grant', gone) }
    const g = loadGrant(t, row.grant_id)
    if (row.used_at !== null) {
      // A code used twice: refuse it, and revoke what was issued with it (OAuth 2.1 §4.1.3).
      if (g) revokeGrant(t, g, SYSTEM, now, 'code-reuse')
      return { error: fail('invalid_grant', gone) }
    }
    if (row.expires_at <= now) return { error: fail('invalid_grant', gone) }
    // From here on any failure spends the code: whoever holds it without the rest gets one try.
    t.run('UPDATE oauth_codes SET used_at = ? WHERE tenant = ? AND hash = ?', now, t.tenant, hash)
    // A grant whose only code is spent without issuing anything can never issue anything: end it
    // with the failure, so it neither lingers live (with an unusable key) nor counts against the
    // grant and key limits until a sweep (review of #6).
    const refuse = (r: TokenResult): Spent => {
      if (g) revokeGrant(t, g, SYSTEM, now, 'exchange-failed')
      return { error: r }
    }
    if (!g || !issuable(t, g, now)) return refuse(fail('invalid_grant', 'The grant this code was issued for has ended.'))
    if (!clientMatches(t, g, req.client_id)) return refuse(fail('invalid_grant', 'The code was issued to another client.'))
    if (req.redirect_uri !== row.redirect_uri) return refuse(fail('invalid_grant', 'redirect_uri is not the one the authorization request used.'))
    if (!pkceMatches(req.code_verifier!, row.challenge)) return refuse(fail('invalid_grant', 'code_verifier does not match the code_challenge.'))
    // D75: a code approved before the public address moved is for the old resource; its tokens would be refused there.
    if (!grantServed(t.oauth, g)) return refuse(fail('invalid_grant', `The code is for ${g.resource}, which this server no longer serves. Connect again: the resource is ${t.oauth.resource}.`))
    if (req.resource !== undefined && !sameResource(req.resource, g.resource)) return refuse(fail('invalid_target', 'The resource is not the one this code was issued for.'))
    touch(t, g, now)
    return { grant: g, sealed: row.sealed, scopes: JSON.parse(g.scopes) as OAuthScope[] }
  })
  if ('error' in spent) return spent.error
  return issue(t, spent.grant, req.code, spent.sealed, spent.scopes, now)
}

/** The `refresh_token` grant, rotating (OAuth 2.1 §4.3.1): the presented token is spent; presenting it again revokes the grant. */
export async function refreshTokens(t: Tenant, req: TokenRequest, now: number): Promise<TokenResult> {
  if (typeof req.refresh_token !== 'string') return fail('invalid_request', 'refresh_token is required.')
  const hash = hashCredential(req.refresh_token)
  const gone = 'The refresh token is unknown, expired, used or revoked.'
  const spent = t.transaction((): Spent => {
    const row = t.one<TokenRow>(`SELECT ${TOKEN_COLS} FROM oauth_tokens WHERE tenant = ? AND hash = ? AND kind = 'refresh'`, t.tenant, hash)
    if (!row) return { error: fail('invalid_grant', gone) }
    const g = loadGrant(t, row.grant_id)
    if (row.rotated_at !== null) {
      // Reuse of a rotated refresh token: one of the two holders is not the client. End the grant.
      if (g) revokeGrant(t, g, SYSTEM, now, 'refresh-reuse')
      return { error: fail('invalid_grant', gone) }
    }
    if (row.expires_at <= now || !g || !issuable(t, g, now)) return { error: fail('invalid_grant', gone) }
    if (!clientMatches(t, g, req.client_id)) {
      // A refresh token presented by another client was stolen from the one it was issued to.
      revokeGrant(t, g, SYSTEM, now, 'wrong-client')
      return { error: fail('invalid_grant', gone) }
    }
    // D75: a grant approved for a resource this server no longer issues tokens for (<old origin>/mcp,
    // from before the public address moved) gets none: the resource would refuse them (audience), and
    // the client would refresh again and again. invalid_grant sends it to authorize anew. Nothing is spent.
    if (!grantServed(t.oauth, g)) return { error: fail('invalid_grant', `This grant is for ${g.resource}, which this server no longer serves. Connect again: the resource is ${t.oauth.resource}.`) }
    if (req.resource !== undefined && !sameResource(req.resource, g.resource)) return { error: fail('invalid_target', 'The resource is not the one this grant is for.') }
    const held = JSON.parse(g.scopes) as OAuthScope[]
    let scopes = held
    if (req.scope !== undefined && req.scope !== '') {
      const asked = parseScope(req.scope)
      if ('unknown' in asked || !asked.ok.every((s) => held.includes(s))) return { error: fail('invalid_scope', `A refresh may ask only for scopes the grant holds: ${held.join(' ')}.`) }
      scopes = asked.ok
    }
    // D70: what a client stuck in a refresh loop can make this object write, bounded exactly and from
    // every location at once, by rows it already keeps (refresh tokens issued for the grant in the
    // last minute, the code exchange's included). Checked after reuse detection and before the
    // presented token is spent, so a refused refresh writes nothing and can be retried with it.
    const recent = t.one<{ n: number; first: number | null }>(
      "SELECT COUNT(*) AS n, MIN(issued_at) AS first FROM oauth_tokens WHERE tenant = ? AND grant_id = ? AND kind = 'refresh' AND issued_at > ?",
      t.tenant, g.id, now - REFRESH_WINDOW_MS,
    )!
    if (recent.n >= REFRESHES_PER_WINDOW) return { error: { v: 1, status: 'rate_limited', retryAfterMs: Math.max(1, recent.first! + REFRESH_WINDOW_MS - now) } }
    t.run('UPDATE oauth_tokens SET rotated_at = ? WHERE tenant = ? AND hash = ?', now, t.tenant, hash)
    // Keep rotated tokens a day (reuse detection), expired ones not at all.
    t.run(
      "DELETE FROM oauth_tokens WHERE tenant = ? AND grant_id = ? AND (expires_at <= ? OR (kind = 'refresh' AND rotated_at IS NOT NULL AND rotated_at <= ?))",
      t.tenant, g.id, now, now - OAUTH_LIFETIMES.rotatedRefreshKeepSeconds * 1000,
    )
    touch(t, g, now)
    return { grant: g, sealed: row.sealed, scopes }
  })
  if ('error' in spent) return spent.error
  return issue(t, spent.grant, req.refresh_token, spent.sealed, spent.scopes, now)
}

/** Unseal the grant key's secret with the spent credential, mint and seal the new pair, store them if the grant is still live. */
async function issue(t: Tenant, g: GrantRow, presented: string, sealed: string, scopes: OAuthScope[], now: number): Promise<TokenResult> {
  const aad = sealAad(t.tenant, g.id)
  const secret = await unseal(presented, sealed, aad)
  if (secret === null) return fail('invalid_grant', 'This grant cannot issue tokens; approve the application again.')
  const clientKey = t.oauth.clientKey
  if (clientKey === null) return fail('invalid_grant', 'This deployment cannot issue tokens now (no OAUTH_CLIENT_KEY).')
  // Each carries the expiry its row gets (D70: the Worker refuses it once that has passed).
  const access = await mintCredential('access', t.tenant, clientKey, now + OAUTH_LIFETIMES.accessSeconds * 1000)
  const refresh = await mintCredential('refresh', t.tenant, clientKey, now + OAUTH_LIFETIMES.refreshSeconds * 1000)
  const [sa, sr] = await Promise.all([seal(access, secret, aad), seal(refresh, secret, aad)])
  const stored = t.transaction(() => {
    // Revoked while the crypto ran (a reuse, a person, the alarm): issue nothing.
    const cur = loadGrant(t, g.id)
    if (!cur || !issuable(t, cur, now)) return false
    const ins = 'INSERT INTO oauth_tokens (tenant, hash, kind, grant_id, scopes, issued_at, expires_at, rotated_at, sealed) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?)'
    t.run(ins, t.tenant, hashCredential(access), 'access', g.id, JSON.stringify(scopes), now, now + OAUTH_LIFETIMES.accessSeconds * 1000, sa)
    t.run(ins, t.tenant, hashCredential(refresh), 'refresh', g.id, JSON.stringify(scopes), now, now + OAUTH_LIFETIMES.refreshSeconds * 1000, sr)
    return true
  })
  if (!stored) return fail('invalid_grant', 'The grant has ended.')
  return { v: 1, status: 'ok', tokens: { access_token: access, token_type: 'Bearer', expires_in: OAUTH_LIFETIMES.accessSeconds, refresh_token: refresh, scope: scopes.join(' ') } }
}

// ---- revocation (RFC 7009) ----

/**
 * An access token ends alone; a refresh token ends its grant. A token of another client, or none at
 * all, changes nothing. Returns whether the token is dead afterwards (`RevokeResult.dead`,
 * contracts/oauth.ts): unknown here, expired, of a grant that has ended, or ended now. A token of a
 * live grant that another client presented is not, a rotated refresh token included: its other
 * holder's next presentation must reach this object for reuse detection (review of D70, round 3,
 * R3-B1). Nor is anything that is not a token (no answer).
 */
export function revokeToken(t: Tenant, token: string, clientId: string, now: number): boolean | undefined {
  const parsed = typeof token === 'string' ? parseCredential(token) : null
  if (!parsed || parsed.kind === 'code') return undefined
  const row = t.one<TokenRow>(`SELECT ${TOKEN_COLS} FROM oauth_tokens WHERE tenant = ? AND hash = ? AND kind = ?`, t.tenant, hashCredential(token), parsed.kind)
  // Never stored, expired and swept, or its grant ended (which deletes its rows): no row is ever
  // stored again under this hash, so it stays dead.
  if (!row) return true
  const g = loadGrant(t, row.grant_id)
  if (!g) return true
  if (!clientMatches(t, g, clientId)) {
    // Changes nothing. Dead only if it already was, by what cannot come back. Not for being rotated:
    // the grant is live, and the owner presenting its rotated copy is what ends a thief's grant
    // (R3-B1). Nor a rotated row past its own expiry: until the Worker refuses it as expired (60 s
    // later), presenting it still reaches reuse detection, which refreshTokens checks first.
    return g.revoked_at !== null || g.expires_at <= now || (row.rotated_at === null && row.expires_at <= now)
  }
  if (row.kind === 'access') {
    t.run('DELETE FROM oauth_tokens WHERE tenant = ? AND hash = ?', t.tenant, row.hash)
    return true
  }
  const client = loadClient(t, g.client)!
  revokeGrant(t, g, { subject: `oauth-client:${client.id}`, kind: 'agent', name: client.name }, now, 'client')
  return true
}

// ---- introspection, for the resource ----

/**
 * Is this access token live, for `resource`, and who is it? Read only. The grant key's secret is
 * unsealed with the token itself and returned for the resource's downstream calls.
 */
export async function introspect(t: Tenant, token: string, resource: string, now: number): Promise<IntrospectionResult> {
  const inactive = (reason: 'unknown' | 'expired' | 'revoked' | 'suspended' | 'audience'): IntrospectionResult => ({ v: 1, status: 'inactive', reason })
  const row = t.one<TokenRow>(`SELECT ${TOKEN_COLS} FROM oauth_tokens WHERE tenant = ? AND hash = ? AND kind = 'access'`, t.tenant, hashCredential(token))
  if (!row) return inactive('unknown')
  if (row.expires_at <= now) return inactive('expired')
  const g = loadGrant(t, row.grant_id)
  if (!g || g.revoked_at !== null) return inactive('revoked')
  if (g.expires_at <= now) return inactive('expired')
  // Audience (RFC 8707; MCP "Token Handling"): a token is good only at the resource it was issued for.
  if (!sameResource(resource, g.resource) || !grantServed(t.oauth, g)) return inactive('audience')
  const secret = await unseal(token, row.sealed, sealAad(t.tenant, g.id))
  if (secret === null) return inactive('unknown')
  // After the await: read the state again, so a revocation that landed meanwhile is seen.
  const cur = loadGrant(t, g.id)
  const k = cur ? keyOf(t, cur) : undefined
  if (!cur || cur.revoked_at !== null || !k || !t.one('SELECT hash FROM oauth_tokens WHERE tenant = ? AND hash = ?', t.tenant, row.hash)) return inactive('revoked')
  const a = approver(t, cur, now)
  if (a === 'gone') return inactive('revoked')
  if (k.disabled === 1 || a === 'disabled') return inactive('suspended')
  if (k.expires_at !== null && k.expires_at <= now) return inactive('expired')
  const live = t.one<{ s: string }>('SELECT secret_sha256 AS s FROM key_secrets WHERE tenant = ? AND key = ? AND key_id = ?', t.tenant, k.id, k.key_id)
  if (!live || !sameString(sha256Hex(secret), live.s)) return inactive('revoked')
  const scopes = JSON.parse(row.scopes) as OAuthScope[]
  const client = loadClient(t, g.client)
  return {
    v: 1,
    status: 'active',
    tenant: t.tenant,
    grant: g.id,
    clientName: client?.name ?? 'unknown application',
    subject: `key:${k.id}`,
    kind: 'agent',
    name: k.name,
    scopes,
    wordsVersion: g.words_version,
    mayApply: mayApply(t, { id: { tenant: t.tenant, subject: `key:${k.id}`, kind: 'agent', scopes } } as Ctx),
    expiresAt: row.expires_at,
    credential: `viz_${k.key_id}_${secret}`,
  }
}

/** The client of the tenant with no live grant that gives way at the bound (D101), or null when every client holds one. */
function inertClient(t: Tenant, now: number): ClientRow | null {
  // No live grant. First those able to bind again unchanged (review A4): identified by a metadata
  // document (its snapshot is fresh at every authorization), or registered less than 24 hours ago (its
  // registration is still approvable), or whose last grant ended `clientEvictableAfterDays` ago (a
  // client that keeps an older registration and is evicted cannot be approved again, so it is
  // preferred to stay that long). Then any, least recently used first: a tenant is never refused new
  // applications for days because of clients that can do nothing (round 2, B4).
  return readClient(
    t,
    `SELECT ${CLIENT_COLS} FROM oauth_clients c WHERE c.tenant = ?
       AND NOT EXISTS (SELECT 1 FROM oauth_grants g WHERE g.tenant = c.tenant AND g.client = c.id AND g.revoked_at IS NULL AND g.expires_at > ?)
     ORDER BY CASE WHEN c.client_id LIKE 'https:%' OR c.registered_at > ?
                     OR COALESCE((SELECT MAX(COALESCE(g.revoked_at, g.expires_at)) FROM oauth_grants g WHERE g.tenant = c.tenant AND g.client = c.id), c.last_used_at) <= ?
                   THEN 0 ELSE 1 END,
              c.last_used_at ASC, c.id ASC LIMIT 1`,
    t.tenant, now, now - OAUTH_LIFETIMES.unboundRegistrationSeconds * 1000, now - OAUTH_LIMITS.clientEvictableAfterDays * DAY_MS,
  ) ?? null
}

// ---- the alarm ----

/** Inside the alarm's transaction: end grants that are due, delete what is spent, forget idle clients. */
export function sweepOAuth(t: Tenant, now: number): void {
  const open = (where: string, ...b: SqlStorageValue[]) => t.all<GrantRow>(`SELECT ${GRANT_COLS} FROM oauth_grants WHERE tenant = ? AND revoked_at IS NULL AND ${where}`, t.tenant, ...b)
  for (const g of open('expires_at <= ?', now)) revokeGrant(t, g, SYSTEM, now, 'expired')
  for (const g of open('id IN (SELECT grant_id FROM oauth_codes WHERE tenant = ? AND used_at IS NULL AND expires_at <= ?)', t.tenant, now)) revokeGrant(t, g, SYSTEM, now, 'not-exchanged')
  for (const g of open('last_used_at IS NOT NULL AND last_used_at <= ?', now - OAUTH_LIFETIMES.refreshSeconds * 1000)) revokeGrant(t, g, SYSTEM, now, 'idle')
  for (const g of open('expires_at > ?', now)) if (approver(t, g, now) === 'gone') revokeGrant(t, g, SYSTEM, now, 'approver-gone')
  t.run("DELETE FROM oauth_tokens WHERE tenant = ? AND (expires_at <= ? OR (kind = 'refresh' AND rotated_at IS NOT NULL AND rotated_at <= ?))", t.tenant, now, now - OAUTH_LIFETIMES.rotatedRefreshKeepSeconds * 1000)
  t.run('DELETE FROM oauth_codes WHERE tenant = ? AND expires_at <= ?', t.tenant, now)
  t.run('DELETE FROM oauth_grants WHERE tenant = ? AND revoked_at IS NOT NULL AND revoked_at <= ?', t.tenant, now - KEEP_CLOSED_MS)
  const idle = t.all<ClientRow>(
    `SELECT ${CLIENT_COLS} FROM oauth_clients c WHERE c.tenant = ? AND c.last_used_at <= ? AND NOT EXISTS (SELECT 1 FROM oauth_grants g WHERE g.tenant = c.tenant AND g.client = c.id AND g.revoked_at IS NULL AND g.expires_at > ?)`,
    t.tenant, now - OAUTH_LIFETIMES.clientIdleDays * DAY_MS, now,
  )
  for (const c of idle) {
    t.run('DELETE FROM oauth_clients WHERE tenant = ? AND id = ?', t.tenant, c.id)
    t.audit(SYSTEM, now, 'oauth.client.expire', 'oauth-client', c.id, { name: displayName(c.name), redirectUris: JSON.parse(c.redirect_uris) as string[], lastUsedAt: iso(c.last_used_at) }, null)
  }
}

/** When the alarm must next run for OAuth: a grant's end, a code nobody exchanged, a grant gone idle, a client to forget, a closed grant to delete. */
export function oauthDeadlines(t: Tenant, now: number): number[] {
  const min = (q: string, ...b: SqlStorageValue[]) => t.one<{ m: number | null }>(q, ...b)!.m
  const out: (number | null)[] = [
    min('SELECT MIN(expires_at) AS m FROM oauth_grants WHERE tenant = ? AND revoked_at IS NULL', t.tenant),
    min('SELECT MIN(expires_at) AS m FROM oauth_codes WHERE tenant = ? AND used_at IS NULL', t.tenant),
  ]
  const used = min('SELECT MIN(last_used_at) AS m FROM oauth_grants WHERE tenant = ? AND revoked_at IS NULL AND last_used_at IS NOT NULL', t.tenant)
  if (used !== null) out.push(used + OAUTH_LIFETIMES.refreshSeconds * 1000)
  const idle = min(
    'SELECT MIN(c.last_used_at) AS m FROM oauth_clients c WHERE c.tenant = ? AND NOT EXISTS (SELECT 1 FROM oauth_grants g WHERE g.tenant = c.tenant AND g.client = c.id AND g.revoked_at IS NULL AND g.expires_at > ?)',
    t.tenant, now,
  )
  if (idle !== null) out.push(idle + OAUTH_LIFETIMES.clientIdleDays * DAY_MS)
  const closed = min('SELECT MIN(revoked_at) AS m FROM oauth_grants WHERE tenant = ? AND revoked_at IS NOT NULL', t.tenant)
  if (closed !== null) out.push(closed + KEEP_CLOSED_MS)
  // A grant whose approver's key is gone ends at the next alarm, which is now; one whose approver's
  // key expires later ends then (at most 50 live grants to look at).
  const live = t.all<GrantRow>(`SELECT ${GRANT_COLS} FROM oauth_grants WHERE tenant = ? AND revoked_at IS NULL AND expires_at > ?`, t.tenant, now)
  for (const g of live) {
    if (approver(t, g, now) === 'gone') {
      out.push(now)
      continue
    }
    const expires = t.one<{ e: number | null }>('SELECT expires_at AS e FROM keys WHERE tenant = ? AND id = ?', t.tenant, approverKeyId(g)!)?.e ?? null
    if (expires !== null) out.push(expires)
  }
  return out.filter((x): x is number => x !== null)
}
