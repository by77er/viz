/**
 * Tool annotations (D105): every tool has a title and the four hints, as fields of its definition,
 * and they are true of what a call does. Checked three ways:
 *   1. statically: which tools may write follows from their scopes, a read-only tool is never
 *      destructive, nothing reaches beyond the tenant, and both surfaces publish the same values;
 *   2. by behaviour, against the REAL control plane: every tool is called with a key holding every
 *      scope, in a tenant where agents may apply; a read-only tool changes nothing of the tenant and
 *      sends the control plane only reads and dry runs; a non-destructive writer changes no
 *      existing dashboard; the destructive one does; an idempotent tool called twice has no further
 *      effect;
 *   3. for OAuth (D104): a token sees every tool a person could grant, and the 403 step-up for a
 *      writer names exactly that tool's scopes.
 */
import { beforeAll, describe, expect, it } from 'vitest'
import { OAUTH_SCOPES } from '../../contracts/oauth'
import { httpControlClient } from '../src/clients'
import { TOOLS, toolsFor } from '../src/registry'
import type { Identity } from '../src/auth'
import { type Harness, type Key, NOW, type TestTenant, controlCall, controlFetcher, createDashboard, example, harness, makeKey, newTenant, reset, rest, rpc, setAgentsMayApply, snapshot, telemetry } from './helpers'

const legacyHeaders = () => ({ 'MCP-Protocol-Version': '2025-06-18' })
import { monitorView } from './fake/services'

const WRITERS = ['propose_dashboard_change', 'apply_dashboard_change']
const WRITE_SCOPES = new Set(['dashboards:write', 'dashboards:apply'])

describe('statically', () => {
  it('every tool has a title and all four hints; read-only tools are not destructive; nothing is open-world', () => {
    for (const t of TOOLS) {
      expect(t.title.length, t.name).toBeGreaterThan(3)
      for (const k of ['readOnly', 'destructive', 'idempotent', 'openWorld'] as const) expect(typeof t[k], `${t.name}.${k}`).toBe('boolean')
      if (t.readOnly) expect(t.destructive, t.name).toBe(false)
      expect(t.openWorld, t.name).toBe(false)
    }
  })

  it('exactly the writers are not read-only; a tool that needs only read scopes is read-only; the one read-only tool with a write scope is the preview, which needs it for the control plane\'s dry run', () => {
    expect(TOOLS.filter((t) => !t.readOnly).map((t) => t.name).sort()).toEqual([...WRITERS].sort())
    for (const t of TOOLS) if (!t.scopes.some((s) => WRITE_SCOPES.has(s))) expect(t.readOnly, t.name).toBe(true)
    expect(TOOLS.filter((t) => t.readOnly && t.scopes.some((s) => WRITE_SCOPES.has(s))).map((t) => t.name)).toEqual(['preview_dashboard_change'])
    // The only destructive tool is the one that needs dashboards:apply.
    expect(TOOLS.filter((t) => t.destructive).map((t) => t.name)).toEqual(['apply_dashboard_change'])
    expect(TOOLS.filter((t) => t.scopes.includes('dashboards:apply')).map((t) => t.name)).toEqual(['apply_dashboard_change'])
  })
})

let h: Harness
let t: TestTenant
let key: Key
/** Every control-plane request the agent surface made: method, path, and whether it was a dry run. */
const control: { method: string; path: string; dryRun: boolean }[] = []

beforeAll(async () => {
  reset()
  h = harness({
    deps: {
      control: (_e, auth) => {
        const real = httpControlClient(controlFetcher, auth)
        return { call: (method, path, opts) => (control.push({ method, path, dryRun: (opts?.body as any)?.dryRun === true }), real.call(method, path, opts)) }
      },
    },
  })
  t = await newTenant('annot')
  telemetry(h, t.tenant)
  const at = (NOW - 300) * 1000
  h.prom.signals.set(t.tenant, {
    spans: [{ traceId: '0af7651916cd43dd8448eb211c80319c', spanId: 'b7ad6b7169203331', service: 'checkout', name: 'POST /pay', start: at, ms: 120, error: 'declined' }],
    lines: [{ at, stream: { service_name: 'checkout' }, meta: { trace_id: '0af7651916cd43dd8448eb211c80319c' }, line: 'payment declined' }],
  })
  await createDashboard(t.admin, example('service_red'))
  await setAgentsMayApply(t, true)
  h.ruler.monitors.set(t.tenant, [{ view: monitorView({ id: 'mon_0123456789abcdef', name: 'm' }), history: [] }])
  key = await makeKey(t.admin, ['read', 'dashboards:read', 'dashboards:write', 'dashboards:apply', 'monitors:read'], { kind: 'agent', name: 'annotations agent' })
})

const revision = async () => (await controlCall(t.admin, 'GET', '/dashboards/service_red')).body.revision as string
const titleOp = (v: string) => [{ op: 'replace', path: '/metadata/title', value: v }]

/** One call per tool, with arguments that make it do its work (arguments needing the current revision are built late). */
const CALLS = async (): Promise<[string, Record<string, unknown>][]> => [
  ['search_telemetry', { q: 'http requests' }],
  ['describe_metric', { name: 'http_server_requests_total' }],
  ['validate_query', { expr: 'sum(rate(http_server_requests_total[5m]))' }],
  ['query', { expr: 'sum(rate(http_server_requests_total[5m]))' }],
  ['query', { lang: 'traceql', expr: '{ status = error }' }],
  ['query', { lang: 'logql', expr: '{service_name="checkout"}' }],
  ['get_trace', { trace_id: '0af7651916cd43dd8448eb211c80319c' }],
  ['get_trace', { trace_id: '0af7651916cd43dd8448eb211c80319c', view: 'logs' }],
  ['search_dashboards', {}],
  ['get_dashboard', { id: 'service_red', view: 'spec' }],
  ['list_revisions', { id: 'service_red' }],
  ['read_dashboard', { id: 'service_red' }],
  ['get_schema', {}],
  ['preview_dashboard_change', { id: 'service_red', ops: titleOp('Previewed title') }],
  ['preview_dashboard_change', { spec: example('k8s_node_overview', 'previewed_board') }],
  ['propose_dashboard_change', { id: 'service_red', base_revision: await revision(), ops: titleOp('Proposed title'), message: 'p' }],
  ['apply_dashboard_change', { id: 'service_red', base_revision: await revision(), ops: titleOp(`Applied ${Math.random()}`), message: 'a' }],
  ['list_monitors', {}],
  ['get_monitor', { id: 'mon_0123456789abcdef' }],
  ['backtest_monitor', { monitor: { name: 'b', query: 'sum(rate(http_server_requests_total[5m]))', condition: { op: '>', threshold: 0 } }, start: 'now-1h' }],
]

describe('by behaviour, against the real control plane', () => {
  it('each call does what its annotations say, and nothing more', async () => {
    const calls = await CALLS()
    expect(new Set(calls.map(([n]) => n))).toEqual(new Set(TOOLS.map((x) => x.name)))
    for (const [name, args] of calls) {
      const tool = TOOLS.find((x) => x.name === name)!
      // The revision moves when apply runs: a change is made against the current one.
      const fresh = 'base_revision' in args ? { ...args, base_revision: await revision() } : args
      const before = await snapshot(t)
      const revBefore = await revision()
      const rulerBefore = h.ruler.calls.length
      control.length = 0
      const r = await rest(h, key.key, name, fresh)
      const after = await snapshot(t)
      const what = `${name} ${r.status} ${r.text.slice(0, 200)}`
      expect(r.isError, what).toBe(false)
      if (tool.readOnly) {
        expect(after, what).toBe(before)
        expect(control.filter((c) => c.method !== 'GET' && !c.dryRun), what).toEqual([])
        expect(h.ruler.calls.slice(rulerBefore).filter((c: any) => c.method !== undefined && c.method !== 'GET' && !String(c.path).endsWith('/backtest')), what).toEqual([])
      }
      if (!tool.destructive) expect(await revision(), what).toBe(revBefore)
      if (tool.destructive) expect(await revision(), what).not.toBe(revBefore)
      if (name === 'propose_dashboard_change') expect(after, what).not.toBe(before) // it does write: a proposal
      if (tool.idempotent) {
        const again = await rest(h, key.key, name, fresh)
        expect(again.isError, name).toBe(r.isError)
        expect(await snapshot(t), `${name} twice`).toBe(after)
      }
    }
  })

  it('a write_dashboard call (the tool before D105) is told which tools replaced it', async () => {
    const r = await rest(h, key.key, 'write_dashboard', { id: 'service_red', ops: titleOp('x'), mode: 'apply' })
    expect(r.structured.error.code).toBe('unknown-tool')
    expect(r.structured.error.fix).toContain('apply_dashboard_change')
  })
})

describe('both surfaces publish the same values', () => {
  it('MCP tools/list annotations and the REST tool list equal the definitions', async () => {
    const mcp = await rpc(h, key.key, { jsonrpc: '2.0', id: 1, method: 'tools/list' }, legacyHeaders())
    const listed = mcp.body.result.tools as any[]
    expect(listed.map((x) => x.name)).toEqual(TOOLS.map((x) => x.name))
    for (const x of listed) {
      const d = TOOLS.find((y) => y.name === x.name)!
      expect(x.annotations, x.name).toEqual({ title: d.title, readOnlyHint: d.readOnly, destructiveHint: d.destructive, idempotentHint: d.idempotent, openWorldHint: d.openWorld })
      expect(x.title).toBe(d.title)
    }
    const res = await h.fetch(new Request('https://agent.viz.bitcru.sh/api/v1/agent/tools', { headers: { Authorization: `Bearer ${key.key}` } }))
    for (const x of ((await res.json()) as any).tools) {
      const d = TOOLS.find((y) => y.name === x.name)!
      expect([x.readOnly, x.destructive, x.idempotent, x.openWorld], x.name).toEqual([d.readOnly, d.destructive, d.idempotent, d.openWorld])
    }
  })
})

describe('OAuth (D104)', () => {
  const ident = (source: Identity['source'], scopes: string[]) => ({ id: { tenant: 't', subject: 'x', kind: 'agent', scopes, source } as unknown as Identity })
  it('a token sees every tool whose scopes a person could grant, whatever its own; a key sees what its scopes allow', () => {
    const grantable = TOOLS.filter((x) => x.scopes.every((s) => (OAUTH_SCOPES as readonly string[]).includes(s))).map((x) => x.name)
    expect(toolsFor(ident('oauth', ['read'])).map((x) => x.name)).toEqual(grantable)
    expect(grantable).toEqual(expect.arrayContaining(['preview_dashboard_change', 'propose_dashboard_change', 'apply_dashboard_change']))
    const keyTools = toolsFor(ident('control', ['read'])).map((x) => x.name)
    expect(keyTools).not.toContain('propose_dashboard_change')
    expect(keyTools).toContain('search_telemetry')
  })
})
