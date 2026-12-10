import { OAUTH_DEFAULT_SCOPES, hostAliases } from '../../contracts/oauth'

/**
 * This Worker as an OAuth 2.1 protected resource (MCP 2026-07-28, "Authorization"; RFC 9728;
 * RFC 6750 §3; decision D44). The authorization server is the control plane, at the public origin.
 *
 *   GET /.well-known/oauth-protected-resource/mcp   protected resource metadata (RFC 9728 §3.1, path form)
 *   GET /.well-known/oauth-protected-resource       404 (D103): the origin itself is no protected
 *                                                   resource, and RFC 9728 §3.3 forbids a client to use
 *                                                   a document there that names <origin>/mcp
 *
 * Reached on a host alias of the gateway (VIZ_HOST_ALIASES, D75), the resource is that host's
 * `/mcp` and the metadata URL that host's (D102): a client checks the document's `resource` against
 * the URL it was given (RFC 9728 §3.3). The authorization server stays the public origin.
 *
 * 401s from /mcp carry `WWW-Authenticate: Bearer resource_metadata="…", scope="…"` (and
 * `error="invalid_token"` when a credential was sent); a tool call whose scopes the token lacks
 * is 403 with `error="insufficient_scope"` and the scopes it needs, so a client can step up.
 */

export const DEFAULT_PUBLIC_URL = 'https://viz.bitcru.sh'
export const PRM_PATH = '/.well-known/oauth-protected-resource/mcp'
/** The root form (RFC 9728 §3.1 for a resource without a path): answered 404, never with /mcp's document (D103). */
export const PRM_ROOT = '/.well-known/oauth-protected-resource'

export interface ResourceConfig {
  /** The authorization server (control), = the public origin. */
  issuer: string
  /** This resource's canonical URI: what tokens must be issued for (their audience). */
  resource: string
  metadataUrl: string
}

/**
 * The resource as reached at `host` (the request's host name): `https://<host>/mcp` when `host` is
 * one of the gateway's aliases (D102), otherwise `<PUBLIC_URL>/mcp`. An unreadable alias list is no
 * alias (contracts/oauth.ts `hostAliases`): the request is then treated as reaching the public origin,
 * whose resource control issues tokens for.
 */
export function resourceConfig(env: { PUBLIC_URL?: string; VIZ_HOST_ALIASES?: string }, host?: string): ResourceConfig {
  const origin = (env.PUBLIC_URL?.trim() || DEFAULT_PUBLIC_URL).replace(/\/+$/, '')
  const base = host !== undefined && (hostAliases(env.VIZ_HOST_ALIASES) ?? []).includes(host) ? `https://${host}` : origin
  return { issuer: origin, resource: `${base}/mcp`, metadataUrl: `${base}${PRM_PATH}` }
}

export function protectedResourceMetadata(cfg: ResourceConfig): Record<string, unknown> {
  return {
    resource: cfg.resource,
    authorization_servers: [cfg.issuer],
    // MCP: the smallest set that is useful; more is asked for by step-up (403 insufficient_scope).
    scopes_supported: [...OAUTH_DEFAULT_SCOPES],
    bearer_methods_supported: ['header'],
    resource_name: 'viz',
  }
}

export const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, MCP-Protocol-Version',
  'Access-Control-Max-Age': '600',
}

export function servePrm(req: Request, cfg: ResourceConfig): Response {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS })
  if (req.method !== 'GET' && req.method !== 'HEAD') return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD, OPTIONS', ...CORS } })
  return new Response(req.method === 'HEAD' ? null : JSON.stringify(protectedResourceMetadata(cfg)), { headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'public, max-age=300', ...CORS } })
}

/** The root form (D103): 404, naming the document a client wants. Not cached long: a later release may describe the origin. */
export function serveRootPrm(req: Request, cfg: ResourceConfig): Response {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS })
  const body = { error: 'not_found', error_description: `The origin is not a protected resource. The MCP endpoint ${cfg.resource} is: its metadata is ${cfg.metadataUrl}.`, resource_metadata: cfg.metadataUrl }
  return new Response(req.method === 'HEAD' ? null : JSON.stringify(body), { status: 404, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'public, max-age=300', ...CORS } })
}

/** A quoted-string for an auth-param: no quote or backslash or control character inside (RFC 9110 §11.2). */
const q = (s: string): string => `"${s.replace(/[\\"\u0000-\u001f\u007f]/g, ' ')}"`

/**
 * `WWW-Authenticate` for a 401 from /mcp. Without a credential: no error (RFC 6750 §3.1), the
 * metadata URL and the scopes to start with. With one that failed: `invalid_token` too.
 */
export function challenge401(cfg: ResourceConfig, presented: boolean, description?: string): string {
  const parts = [`realm="viz"`, `resource_metadata=${q(cfg.metadataUrl)}`, `scope=${q(OAUTH_DEFAULT_SCOPES.join(' '))}`]
  if (presented) parts.push('error="invalid_token"', ...(description ? [`error_description=${q(description)}`] : []))
  return `Bearer ${parts.join(', ')}`
}

/** `WWW-Authenticate` for a 403: the scopes this operation needs, all at once (MCP "Runtime Insufficient Scope Errors"). */
export function challenge403(cfg: ResourceConfig, scopes: readonly string[], description: string): string {
  return `Bearer error="insufficient_scope", scope=${q(scopes.join(' '))}, resource_metadata=${q(cfg.metadataUrl)}, error_description=${q(description)}`
}
