/**
 * LOCAL ONLY. Connecting an MCP client to viz, whole, on one machine (`real/connect/stack.mjs`): the gateway with the
 * built app and the docs, the control plane with its OAuth endpoints and its Tenant object, and the agent surface, all as
 * they are deployed and bound to each other as deploy/workers.json binds them. What answers behind them is
 * not production code: the query service and the ruler are mcp's fakes, and the web beyond viz (where an
 * application publishes its description) is a table this script keeps.
 *
 * `/__local/…` exists only here: it makes tenants and admin keys for anyone who asks. Never deploy this.
 */
import { WorkerEntrypoint } from 'cloudflare:workers'
import { OAUTH_SCOPES } from '../../../contracts/oauth'
import controlWorker from '../../../control/src/index'
import type { Tenant } from '../../../control/src/tenant'
import gateway from '../../../deploy/gateway/src/index'
import { createWorker as createMcpWorker } from '../../../mcp/src/index'
import { NOW, NOW_MS, standardTelemetry } from '../../../mcp/test/fake/data'
import { fakeProm, fakeRuler } from '../../../mcp/test/fake/services'

export { OAuthIntrospection } from '../../../control/src/introspection'
export { Tenant } from '../../../control/src/tenant'

interface LocalEnv {
  TENANT: DurableObjectNamespace<Tenant>
  CONFIG: KVNamespace
  CONTROL: Fetcher
}
type Handler = { fetch?: (req: Request, env: never, ctx: ExecutionContext) => Response | Promise<Response> }

// ---- the web beyond viz: what an https address outside this machine answers ----

const web = new Map<string, { status: number; type: string; body: string }>()
const outside = globalThis.fetch
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(input instanceof Request ? input.url : String(input))
  if (url.protocol !== 'https:') return outside(input as RequestInfo, init)
  const page = web.get(url.href)
  return page ? new Response(page.body, { status: page.status, headers: { 'Content-Type': page.type } }) : new Response('not found', { status: 404 })
}) as typeof fetch

let kv: KVNamespace | null = null
const prom = fakeProm(() => kv!, NOW)
const ruler = fakeRuler(() => kv!)
const mcp = createMcpWorker({ now: () => NOW_MS })

export class Control extends WorkerEntrypoint {
  fetch(req: Request): Promise<Response> {
    return Promise.resolve((controlWorker as unknown as Handler).fetch!(req, this.env as never, this.ctx))
  }
}
export class Mcp extends WorkerEntrypoint {
  fetch(req: Request): Promise<Response> {
    return Promise.resolve((mcp as unknown as Handler).fetch!(req, this.env as never, this.ctx))
  }
}
export class FakeQuery extends WorkerEntrypoint<LocalEnv> {
  fetch(req: Request): Promise<Response> {
    kv = this.env.CONFIG
    return prom.fetcher.fetch(req)
  }
}
export class FakeRuler extends WorkerEntrypoint<LocalEnv> {
  fetch(req: Request): Promise<Response> {
    kv = this.env.CONFIG
    return ruler.fetcher.fetch(req)
  }
}
/** Ingest is no part of this flow. */
export class Nothing extends WorkerEntrypoint {
  fetch(): Response {
    return new Response('not here', { status: 503 })
  }
}

async function local(req: Request, env: LocalEnv, path: string): Promise<Response> {
  if (req.method !== 'POST') return new Response('POST', { status: 405 })
  if (path === '/__local/web') {
    // What an address answers from now on: { url, status, type, body }.
    const p = (await req.json()) as { url: string; status?: number; type?: string; body: string }
    web.set(new URL(p.url).href, { status: p.status ?? 200, type: p.type ?? 'application/json', body: p.body })
    return new Response(null, { status: 204 })
  }
  if (path === '/__local/provision') {
    // A tenant with telemetry, and the keys a person might paste: one that may approve and holds everything, one that may
    // approve and holds only `read`, one that holds admin alone, one without admin, and an agent's (with admin, which does not help it).
    const tenant = `acme-${crypto.randomUUID().slice(0, 4)}`
    const { key: admin } = await env.TENANT.get(env.TENANT.idFromName(tenant)).provision(tenant)
    const make = async (name: string, scopes: string[], kind: 'key' | 'agent' = 'key') => {
      const res = await env.CONTROL.fetch('http://local/api/v1/control/keys', { method: 'POST', headers: { Authorization: `Bearer ${admin}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ name, scopes, kind }) })
      if (res.status !== 201) throw new Error(`make key ${name}: ${res.status} ${await res.text()}`)
      return ((await res.json()) as { secret: string }).secret
    }
    prom.storages.set(tenant, standardTelemetry(tenant))
    return Response.json({
      tenant,
      admin,
      person: await make('Dana', ['admin', ...OAUTH_SCOPES]),
      reader: await make('Dana (read)', ['admin', 'read']),
      bare: await make('Break glass', ['admin']),
      noadmin: await make('Laptop', ['read']),
      agent: await make('Triage agent', ['admin', 'read'], 'agent'),
    })
  }
  return new Response('not here', { status: 404 })
}

export default {
  async fetch(req: Request, env: LocalEnv, ctx: ExecutionContext): Promise<Response> {
    const path = new URL(req.url).pathname
    if (path.startsWith('/__local/')) return local(req, env, path)
    return (gateway as unknown as Handler).fetch!(req, env as never, ctx)
  },
}
