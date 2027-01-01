// What only the agent-surface suite needs: JSON-RPC over `POST /mcp` in both protocol eras, tool
// calls, and the OAuth flow with both parts played, the client's and the person's.
//
// It speaks the wire format itself, with no SDK, so a test can send what an SDK never would. The
// official clients and the conformance suite are run by hand (design/reviews/platform-2026-12/mcp.md).
import { createHash, randomBytes } from 'node:crypto'
import { http, onCleanup, redact, target } from './viz.mjs'

/** The revisions that open with `initialize`, oldest first, and the stateless one. */
export const INITIALIZE_REVISIONS = ['2024-10-07', '2024-11-05', '2025-03-26', '2025-06-18', '2025-11-25']
export const STATELESS_REVISION = '2026-07-28'
export const ENDPOINT = '/mcp'
/** The one resource tokens are issued for (RFC 8707). */
export const resource = () => target().url + ENDPOINT

/**
 * Takes credentials out of text that may end up in a message: API keys, OAuth codes and tokens
 * (`vz?1.…`), and the handle on the approval page, which holds the whole request in base64.
 */
export const safe = (s) =>
  redact(s)
    .replace(/vz[a-z]\d\.[^\s"&]+/g, (m) => `${m.slice(0, 4)}.<redacted>`)
    .replace(/eyJ[A-Za-z0-9_.-]{40,}/g, '<handle>')

/** Like `ok` of lib/viz.mjs, with a message that cannot hold a token or a request handle. */
export function answered(res, ...statuses) {
  if (!statuses.includes(res.status)) throw new Error(safe(`${res.what}: ${res.status}, not ${statuses.join(' or ')}: ${res.text.slice(0, 500)}`))
  return res
}

// ───────────────────────── JSON-RPC ─────────────────────────

const ACCEPT = 'application/json, text/event-stream'
/** What a client of the stateless revision sends with every request (MCP 2026-07-28, "Lifecycle"). */
export const envelope = {
  _meta: {
    'io.modelcontextprotocol/protocolVersion': STATELESS_REVISION,
    'io.modelcontextprotocol/clientInfo': { name: 'viz-e2e', version: '1' },
    'io.modelcontextprotocol/clientCapabilities': {},
  },
}

/** The JSON-RPC messages of an answer, whether it came as JSON or as server-sent events. */
const messagesOf = (res) => {
  if (!(res.headers.get('content-type') ?? '').includes('text/event-stream')) return res.json === null ? [] : [res.json].flat()
  return res.text.split(/\r?\n\r?\n/).flatMap((event) => {
    const data = event.split(/\r?\n/).filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim())
    return data.length ? [JSON.parse(data.join('\n'))] : []
  })
}

/** Posts `body` (text, or a value to encode) to `/mcp` as it is. Adds `messages` to the answer. */
export async function post(key, body, { headers = {}, version, path = ENDPOINT, ...more } = {}) {
  const res = await http('POST', path, {
    key,
    body: typeof body === 'string' ? body : JSON.stringify(body),
    headers: { 'Content-Type': 'application/json', Accept: ACCEPT, ...(version ? { 'MCP-Protocol-Version': version } : {}), ...headers },
    ...more,
  })
  return { ...res, messages: messagesOf(res) }
}

let nextId = 0
/** One request. `result` and `error` are the JSON-RPC answer's. The stateless revision's envelope and headers are added when `version` names it. */
export async function rpc(key, method, params, { version = '2025-06-18', ...more } = {}) {
  const id = ++nextId
  const stateless = version === STATELESS_REVISION
  const res = await post(key, { jsonrpc: '2.0', id, method, ...(params || stateless ? { params: { ...params, ...(stateless ? { _meta: { ...params?._meta, ...envelope._meta } } : {}) } } : {}) }, {
    version,
    ...more,
    headers: { ...(stateless ? { 'Mcp-Method': method, ...(params?.name ? { 'Mcp-Name': params.name } : {}) } : {}), ...more.headers },
  })
  const answer = res.messages.find((m) => m.id === id) ?? res.messages[0]
  return { ...res, result: answer?.result, error: answer?.error }
}

/**
 * A tool call: `text` for the model, `s` the structured result, `failed`, `code` and `fix` of a refusal. It asks for the
 * structured result, as a program does; `plain` leaves that out, as the applications do that hand an answer to a model.
 */
export async function tool(key, name, args = {}, { plain = false, ...more } = {}) {
  const res = await rpc(key, 'tools/call', { name, arguments: args, ...(plain ? {} : { _meta: { 'sh.bitcru.viz/structured': true } }) }, more)
  const s = res.result?.structuredContent
  return { ...res, text: res.result?.content?.map((c) => c.text ?? '').join('\n') ?? '', s, failed: Boolean(res.error) || res.result?.isError === true, code: s?.error?.code ?? res.error?.data?.code, fix: s?.error?.fix }
}

/** A tool call that has to work; throws with what the tool said when it does not. */
export async function did(key, name, args, more) {
  const r = await tool(key, name, args, more)
  if (r.failed || r.status !== 200) throw new Error(safe(`${name}: ${r.status} ${r.error?.message ?? r.text.slice(0, 500)}`))
  return r
}

/** Everything a paged tool call returns, by following its cursor: the items of all pages, and the pages. */
export async function everyPage(key, name, args, { most = 40 } = {}) {
  const items = []
  const pages = []
  let cursor
  do {
    const r = await did(key, name, { ...args, ...(cursor ? { cursor } : {}) })
    pages.push(r)
    items.push(...r.s.data.items)
    cursor = r.s.cursor
  } while (cursor && pages.length < most)
  if (cursor) throw new Error(`${name}: still more after ${most} pages`)
  return { items, pages }
}

/** The text between the fences of a tool's answer: the part that is tenant data. */
export const fenced = (text) => {
  const m = /^```viz-data ([0-9a-f]+)\n([\s\S]*?)^```$/m.exec(text)
  if (!m) throw new Error('no viz-data block')
  return { inside: m[2], outside: text.replace(m[0], '') }
}

/**
 * Posts a request whose answer may be a stream that stays open, and resolves with its status and the
 * first text that arrives, or with `{ silent: true }` when nothing has come `within` ms. Then hangs up.
 */
export async function firstWords(key, method, params, { within = 5_000 } = {}) {
  const hangUp = new AbortController()
  const timer = setTimeout(() => hangUp.abort(), within)
  try {
    const res = await fetch(resource(), {
      method: 'POST',
      signal: hangUp.signal,
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', Accept: ACCEPT, 'MCP-Protocol-Version': STATELESS_REVISION, 'Mcp-Method': method, 'User-Agent': 'viz-e2e/1' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 'listen-1', method, params: { ...params, ...envelope } }),
    })
    const { value } = await res.body.getReader().read()
    return { status: res.status, text: new TextDecoder().decode(value) }
  } catch (e) {
    if (!hangUp.signal.aborted) throw e
    return { silent: true }
  } finally {
    clearTimeout(timer)
    hangUp.abort()
  }
}

// ───────────────────────── OAuth: the client's part ─────────────────────────

/** What a client is told to ask for (docs, "Scopes"), and everything it may ask for. */
export const READ_SCOPES = 'read dashboards:read monitors:read'
export const ALL_SCOPES = 'read dashboards:read dashboards:write dashboards:apply monitors:read'
/** Claude Code's published description of itself: a client that is named by a document's address. */
export const CLAUDE_CODE = 'https://claude.ai/oauth/claude-code-client-metadata'
export const LOOPBACK = 'http://localhost:53682/callback'

export const pkce = () => {
  const verifier = randomBytes(32).toString('base64url')
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') }
}
/** Dynamic client registration (RFC 7591), as MCP clients send it. */
export const register = (redirectUris, more = {}) =>
  http('POST', '/oauth/register', { json: { client_name: 'viz e2e', redirect_uris: redirectUris, grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none', ...more } })
/** The page a person's browser opens. A value of `undefined` leaves the parameter out. */
export const authorize = (query) => http('GET', '/oauth/authorize', { query: { response_type: 'code', code_challenge_method: 'S256', resource: resource(), state: 'e2e', scope: READ_SCOPES, ...query } })
const form = (path, fields) => http('POST', path, { headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(Object.entries(fields).filter(([, v]) => v !== undefined)).toString() })
export const token = (fields) => form('/oauth/token', { resource: resource(), ...fields })
export const revokeToken = (value, clientId) => form('/oauth/revoke', { token: value, client_id: clientId })
export const refresh = (value, clientId, more = {}) => token({ grant_type: 'refresh_token', refresh_token: value, client_id: clientId, ...more })

// ───────────────────────── OAuth: the person's part ─────────────────────────

/** The handle the approval page asks the person to send back. */
export const handleOf = (page) => /^request: (\S+)$/m.exec(page.text)?.[1] ?? null
export const approve = (request, more = {}, by = target().owner) => http('POST', '/api/v1/control/oauth/approve', { key: by, json: { request, ...more } })
export const grant = async (id) => answered(await http('GET', `/api/v1/control/oauth/grants/${id}`, { key: target().owner }), 200).json.grant
export const revokeGrant = (id) => http('POST', `/api/v1/control/oauth/grants/${id}/revoke`, { key: target().owner, json: {} })

/** Thrown when the tenant's 20 approvals of this hour are used up, so a test can say so instead of failing. */
export class NoApprovalsLeft extends Error {}

/**
 * A client signs in and a person approves: register, open the page, approve with `approver` (a key with
 * `admin`, by default the owner's), take the code from the redirect, exchange it. Each call spends one
 * of the tenant's 20 approvals an hour. The grant is revoked at the end of the file.
 */
export async function signIn({ scope = READ_SCOPES, scopes, redirectUri = LOOPBACK, approver } = {}) {
  const clientId = answered(await register([redirectUri]), 201).json.client_id
  const { verifier, challenge } = pkce()
  const state = randomBytes(8).toString('hex')
  const page = answered(await authorize({ client_id: clientId, redirect_uri: redirectUri, scope, state, code_challenge: challenge }), 200)
  const approval = await approve(handleOf(page), scopes ? { scopes } : {}, approver)
  if (approval.status === 429) throw new NoApprovalsLeft('the 20 approvals of this tenant and hour are used up')
  answered(approval, 201)
  onCleanup(`grant ${approval.json.grant.id}`, async () => answered(await revokeGrant(approval.json.grant.id), 200, 404, 409))
  const back = new URL(approval.json.redirect)
  const exchange = { grant_type: 'authorization_code', code: back.searchParams.get('code'), redirect_uri: redirectUri, client_id: clientId, code_verifier: verifier }
  const tokens = answered(await token(exchange), 200).json
  return { clientId, state, page, back, exchange, tokens, grantId: approval.json.grant.id, approval: approval.json }
}
