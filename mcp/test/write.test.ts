import { beforeAll, describe, expect, it } from 'vitest'
import { type Harness, type Key, controlCall, controlFetcher, createDashboard, example, harness, makeKey, newTenant, reset, rest, setAgentsMayApply, snapshot, telemetry, type TestTenant } from './helpers'
import { httpControlClient } from '../src/clients'
import { applyDashboardChange, previewDashboardChange, proposeDashboardChange } from '../src/tools/write'

/**
 * preview_dashboard_change, propose_dashboard_change and apply_dashboard_change (D105) against the REAL control plane: dry runs write nothing and preview the
 * changed panels; proposals carry named changes; agents cannot apply unless the tenant
 * allows it, and the refusal offers to propose.
 */

let h: Harness
let t: TestTenant
let agent: Key // dashboards:write + read, kind agent
let agentApply: Key // dashboards:write + dashboards:apply + read, kind agent
let person: Key // the same scopes, kind key ("Dana")

beforeAll(async () => {
  reset()
  h = harness()
  t = await newTenant('write')
  telemetry(h, t.tenant)
  agent = await makeKey(t.admin, ['read', 'dashboards:read', 'dashboards:write'], { kind: 'agent', name: 'writer agent' })
  agentApply = await makeKey(t.admin, ['read', 'dashboards:read', 'dashboards:write', 'dashboards:apply'], { kind: 'agent', name: 'apply agent' })
  person = await makeKey(t.admin, ['read', 'dashboards:read', 'dashboards:write', 'dashboards:apply'], { kind: 'key', name: 'Dana' })
  await createDashboard(t.admin, example('service_red'))
})

const revisionOf = async (id: string) => (await controlCall(t.admin, 'GET', `/dashboards/${id}`)).body.revision as string

const panel = (expr: string) => ({
  kind: 'stat',
  title: 'Checkout 5xx per second',
  description: 'Server errors per second for checkout in prod. Above 1 per second someone should look.',
  unit: 'errors/s',
  queries: ['checkout_5xx'],
  thresholds: [{ above: 1, level: 'warn' }],
})
const addPanelOps = (expr: string) => [
  { op: 'add', path: '/queries/checkout_5xx', value: { lang: 'promql', expr } },
  { op: 'add', path: '/panels/checkout_5xx', value: panel(expr) },
  { op: 'add', path: '/layout/rows/0/items/-', value: 'checkout_5xx' },
]
const GOOD = 'sum(rate(http_server_requests_total{env="prod",service="checkout",status=~"5.."}[5m]))'
const WRONG = 'sum(rate(http_server_request_total{env="prod",service="checkout",status=~"5.."}[5m]))'

describe('dry_run (the default)', () => {
  it('writes nothing, whoever calls it', async () => {
    for (const k of [agent, agentApply, person]) {
      const before = await snapshot(t)
      const r = await rest(h, k.key, 'preview_dashboard_change', { id: 'service_red', ops: addPanelOps(GOOD) })
      expect(r.status).toBe(200)
      expect(r.structured.mode).toBe('dry_run')
      expect(r.text).toMatch(/Outcome: nothing was written/)
      expect(await snapshot(t)).toBe(before)
    }
  })

  it('validates, lints, summarises the diff and previews the new panel with its data', async () => {
    const r = await rest(h, agent.key, 'preview_dashboard_change', { id: 'service_red', ops: addPanelOps(GOOD) })
    expect(r.structured.valid).toBe(true)
    expect(r.structured.counts.previewed).toBe(1)
    const pv = r.structured.data.items.find((x: any) => x.preview)?.preview
    expect(pv.id).toBe('checkout_5xx')
    expect(pv.noData).toBe(false)
    expect(pv.seriesCount).toBe(1)
    expect(r.structured.data.items.some((x: any) => typeof x.diff === 'string' && x.diff.includes('checkout_5xx'))).toBe(true)
    // An agent key without dashboards:apply: the control plane would turn an apply into a proposal.
    expect(r.text).toMatch(/this key may not apply here/)
    expect(r.structured.wouldApply).toBe(false)
    const p = await rest(h, person.key, 'preview_dashboard_change', { id: 'service_red', ops: addPanelOps(GOOD) })
    expect(p.structured.wouldApply).toBe(true)
    expect(p.text).toMatch(/apply would create revision 2/)
  })

  it('catches a wrong metric: no data, and the near name from this tenant', async () => {
    const r = await rest(h, agent.key, 'preview_dashboard_change', { id: 'service_red', ops: addPanelOps(WRONG) })
    expect(r.structured.valid).toBe(true) // the spec is fine; the data is not
    const warnings = r.structured.data.items.filter((x: any) => x.code)
    const unknown = warnings.find((w: any) => w.code === 'unknown-metric')
    expect(unknown.suggestions[0]).toBe('http_server_requests_total')
    expect(warnings.map((w: any) => w.code)).toContain('no-data')
    expect(r.text).toMatch(/warning unknown-metric: panel checkout_5xx reads metric "http_server_request_total", which has no data in this tenant\. Did you mean: http_server_requests_total\?/)
  })

  it('reports schema errors with paths and suggestions, and stale bases', async () => {
    const bad = await rest(h, agent.key, 'preview_dashboard_change', { id: 'service_red', ops: [{ op: 'replace', path: '/panels/error_ratio/unit', value: 'seconds' }] })
    expect(bad.structured.valid).toBe(false)
    expect(bad.text).toMatch(/error enum at \/panels\/error_ratio\/unit: .*Suggestion: Did you mean "s"\?/)
    const stale = await rest(h, agent.key, 'preview_dashboard_change', { id: 'service_red', ops: addPanelOps(GOOD), base_revision: '0'.repeat(32) })
    expect(stale.text).toMatch(/the control plane would refuse \(HTTP 409\)/)
    expect(stale.text).toMatch(/code: stale-revision/)
  })

  it('a whole new spec: previews every panel, and says whether the key may create it', async () => {
    const spec = example('viz_ingest_pipeline', 'ingest_copy')
    const r = await rest(h, agent.key, 'preview_dashboard_change', { spec })
    expect(r.structured.valid).toBe(true)
    expect(r.structured.counts.previewed).toBe(Object.keys(spec.panels).length)
    expect(r.text).toMatch(/this key may not create dashboards here/)
  })

  it('warns when a value was copied from cleaned display text', async () => {
    const r = await rest(h, agent.key, 'preview_dashboard_change', { id: 'service_red', ops: [{ op: 'replace', path: '/panels/error_ratio/description', value: 'see hxxps[://]example.com …[+120 chars]' }] })
    expect(r.structured.data.items.map((x: any) => x.code)).toContain('sanitized-copy')
  })
})

describe('propose', () => {
  it('creates a proposal of named changes with reasons; nothing is applied', async () => {
    const base = await revisionOf('service_red')
    const r = await rest(h, agent.key, 'propose_dashboard_change', {
      id: 'service_red',
      base_revision: base,
      message: 'Add a checkout 5xx panel and retitle the notes',
      changes: [
        { name: 'add_checkout_5xx', reason: 'On-call asked for errors per second next to the ratio.', ops: addPanelOps(GOOD) },
        { name: 'retitle_notes', reason: 'The notes panel title is vague.', ops: [{ op: 'replace', path: '/panels/notes/title', value: 'How to read this dashboard' }] },
      ],
    })
    expect(r.status).toBe(200)
    expect(r.structured.proposal.id).toMatch(/^p_[A-Za-z0-9]{22}$/)
    expect(r.text).toMatch(/Outcome: proposal p_[A-Za-z0-9]{22} created with 2 named change\(s\)/)
    expect(await revisionOf('service_red')).toBe(base)
    const p = await controlCall(t.admin, 'GET', `/proposals/${r.structured.proposal.id}`)
    expect(p.body.proposal.changes.map((c: any) => c.name)).toEqual(['add_checkout_5xx', 'retitle_notes'])
    expect(p.body.proposal.by.kind).toBe('agent')
  })

  it('needs base_revision, and refuses an invalid change without writing', async () => {
    const before = await snapshot(t)
    const noBase = await rest(h, agent.key, 'propose_dashboard_change', { id: 'service_red', ops: addPanelOps(GOOD) })
    expect(noBase.status).toBe(428)
    const invalid = await rest(h, agent.key, 'propose_dashboard_change', { id: 'service_red', base_revision: await revisionOf('service_red'), ops: [{ op: 'remove', path: '/metadata/intent' }] })
    expect(invalid.status).toBe(422)
    expect(invalid.structured.error.code).toBe('invalid-dashboard')
    expect(await snapshot(t)).toBe(before)
  })

  it('what the copies of all changes add is counted together, and refused before the control plane is asked', async () => {
    const before = await snapshot(t)
    const change = (i: number) => ({ name: `c${i}`, reason: 'r', ops: Array.from({ length: 10 }, (_, j) => ({ op: 'copy', from: '/panels', path: `/panels/copy_${i}_${j}` })) })
    const r = await rest(h, agent.key, 'propose_dashboard_change', { id: 'service_red', base_revision: await revisionOf('service_red'), changes: Array.from({ length: 5 }, (_, i) => change(i)) })
    expect(r.status, r.text).toBe(422)
    expect(r.text).toContain('The copies in this patch would add more than')
    expect(await snapshot(t)).toBe(before)
  })

  it('proposes a new dashboard: held by the control plane, nothing created; a retry returns the same proposal; only a person applies it', async () => {
    const spec = example('k8s_node_overview', 'k8s_proposed')
    const r = await rest(h, agent.key, 'propose_dashboard_change', { spec, message: 'A node view for on-call' })
    expect(r.status, r.text).toBe(200)
    expect(r.text).toMatch(/Outcome: proposal p_[A-Za-z0-9]{22} created to add this dashboard; a person reviews it and applies it whole/)
    expect(r.structured.proposal).toMatchObject({ kind: 'create', status: 'open', existing: false })
    const pid = r.structured.proposal.id
    expect(pid).toMatch(/^p_[A-Za-z0-9]{22}$/)
    expect((await controlCall(t.admin, 'GET', '/dashboards/k8s_proposed')).status).toBe(404)
    const held = (await controlCall(t.admin, 'GET', `/proposals/${pid}`)).body
    expect(held.proposal).toMatchObject({ kind: 'create', dashboard: 'k8s_proposed', by: { kind: 'agent', name: 'writer agent' }, message: 'A node view for on-call' })
    expect(held.proposal.spec).toEqual(spec)
    // an agent retrying after a lost answer gets the same proposal, and nothing new is stored
    const before = await snapshot(t)
    const again = await rest(h, agent.key, 'propose_dashboard_change', { spec })
    expect(again.structured.proposal).toMatchObject({ id: pid, existing: true })
    expect(again.text).toMatch(/already has proposal p_[A-Za-z0-9]{22} open/)
    expect(await snapshot(t)).toBe(before)
    // an invalid spec is refused before anything is asked of the control plane
    const bad = structuredClone(spec)
    delete bad.metadata.intent
    expect((await rest(h, agent.key, 'propose_dashboard_change', { spec: bad })).structured.error.code).toBe('invalid-dashboard')
    expect(await snapshot(t)).toBe(before)
    // agents cannot apply it (the agent surface has no tool for it; the control plane refuses an agent key)
    expect((await controlCall(agentApply.key, 'POST', `/proposals/${pid}/apply`)).body.code).toBe('agents-may-not-apply')
    const applied = await controlCall(person.key, 'POST', `/proposals/${pid}/apply`)
    expect(applied.status).toBe(200)
    const revs = await rest(h, agent.key, 'list_revisions', { id: 'k8s_proposed' })
    expect(revs.text).toMatch(/#1 [0-9a-f]{32} \| .* \| key Dana \| apply \| proposal p_[A-Za-z0-9]{22} by agent writer agent/)
  })
})

describe('writers do not page (review A6)', () => {
  it('a long proposal result has no cursor, says the preview pages, and a cursor sent to a writer writes nothing', async () => {
    const changes = Array.from({ length: 6 }, (_, i) => ({
      name: `add_p${i}`,
      reason: `Panel ${i}, which on-call asked for, with a reason long enough to take room on the page.`,
      ops: [
        { op: 'add', path: `/queries/p${i}`, value: { lang: 'promql', expr: GOOD } },
        { op: 'add', path: `/panels/p${i}`, value: { ...panel(GOOD), title: `Checkout 5xx/s, view ${i}`, queries: [`p${i}`] } },
        { op: 'add', path: '/layout/rows/0/items/-', value: `p${i}` },
      ],
    }))
    const open = async () => (await controlCall(t.admin, 'GET', '/proposals?limit=200')).body.items.filter((p: any) => p.status === 'open').length
    const before = await open()
    const args = { id: 'service_red', base_revision: await revisionOf('service_red'), message: 'many', changes, max_tokens: 200 }
    const r = await rest(h, agent.key, 'propose_dashboard_change', args)
    expect(r.status).toBe(200)
    expect(r.structured.truncated).toBe(true)
    expect(r.structured.cursor).toBeNull()
    expect(r.text).toMatch(/This tool does not page .*preview_dashboard_change with the same arguments lists every item/)
    expect(r.text).not.toMatch(/Call again with cursor/)
    expect(await open()).toBe(before + 1)
    // The preview of the same change pages; its cursor, or any cursor, sent to a writer is refused before anything is written.
    const pv = await rest(h, agent.key, 'preview_dashboard_change', { id: 'service_red', changes, max_tokens: 200 })
    expect(pv.structured.cursor).toEqual(expect.any(String))
    for (const tool of ['propose_dashboard_change', 'apply_dashboard_change']) {
      const k = tool === 'apply_dashboard_change' ? person.key : agent.key
      const snap = await snapshot(t)
      const again = await rest(h, k, tool, { ...args, base_revision: await revisionOf('service_red'), cursor: pv.structured.cursor })
      expect(again.status, tool).toBe(400)
      expect(again.structured.error.code, tool).toBe('invalid-arguments')
      expect(await snapshot(t), tool).toBe(snap)
    }
    expect(await open()).toBe(before + 1)
  })

  it('the writers do not advertise cursor; the preview does (round 2, B6)', () => {
    const props = (t: { input: unknown }) => Object.keys((t.input as { properties: Record<string, unknown> }).properties)
    expect(props(previewDashboardChange)).toContain('cursor')
    for (const t of [proposeDashboardChange, applyDashboardChange]) {
      expect(props(t), t.name).not.toContain('cursor')
      expect(props(t), t.name).toContain('max_tokens')
    }
  })
})

describe('apply', () => {
  it('agent identities cannot apply: refused, nothing written, propose offered', async () => {
    for (const k of [agent, agentApply]) {
      const before = await snapshot(t)
      const r = await rest(h, k.key, 'apply_dashboard_change', { id: 'service_red', base_revision: await revisionOf('service_red'), ops: addPanelOps(GOOD) })
      expect(r.status).toBe(403)
      if (k === agent) {
        // Without dashboards:apply the tool itself is out of reach (D105).
        expect(r.structured.error.code).toBe('missing-scope')
      } else {
        expect(r.structured.error.code).toBe('apply-refused')
        expect(r.structured.offer).toEqual({ tool: 'propose_dashboard_change' })
        expect(r.text).toMatch(/propose_dashboard_change/)
      }
      expect(await snapshot(t)).toBe(before) // no revision, and no proposal made behind its back
    }
  })

  it('an agent cannot create a dashboard either', async () => {
    const before = await snapshot(t)
    const r = await rest(h, agentApply.key, 'apply_dashboard_change', { spec: example('k8s_node_overview', 'k8s_by_agent') })
    expect(r.status).toBe(403)
    expect(r.structured.error.code).toBe('apply-refused')
    expect(await snapshot(t)).toBe(before)
  })

  it('a key (not an agent) with dashboards:apply applies', async () => {
    const r = await rest(h, person.key, 'apply_dashboard_change', { id: 'service_red', base_revision: await revisionOf('service_red'), ops: [{ op: 'replace', path: '/metadata/title', value: 'Service RED' }], message: 'Shorter' })
    expect(r.status).toBe(200)
    expect(r.structured.applied.number).toBeGreaterThan(1)
    const revs = await controlCall(t.admin, 'GET', '/dashboards/service_red/revisions')
    expect(revs.body.items[0].by).toMatchObject({ kind: 'key', name: 'Dana' })
  })

  it('when the tenant allows agents to apply, an agent with dashboards:apply may', async () => {
    const t2 = await newTenant('allow')
    telemetry(h, t2.tenant)
    await createDashboard(t2.admin, example('service_red'))
    const k = await makeKey(t2.admin, ['read', 'dashboards:read', 'dashboards:write', 'dashboards:apply'], { kind: 'agent', name: 'trusted agent' })
    await setAgentsMayApply(t2, true)
    const base = (await controlCall(t2.admin, 'GET', '/dashboards/service_red')).body.revision
    const r = await rest(h, k.key, 'apply_dashboard_change', { id: 'service_red', base_revision: base, ops: addPanelOps(GOOD) })
    expect(r.status).toBe(200)
    const revs = await controlCall(t2.admin, 'GET', '/dashboards/service_red/revisions')
    expect(revs.body.items[0].by).toMatchObject({ kind: 'agent', name: 'trusted agent' })
    // Without the apply scope it is still refused, before anything is asked of the control plane: the
    // tool needs dashboards:apply (D105), so the dispatcher refuses it (and does not list it).
    const noScope = await rest(h, (await makeKey(t2.admin, ['read', 'dashboards:read', 'dashboards:write'], { kind: 'agent' })).key, 'apply_dashboard_change', { id: 'service_red', base_revision: base, ops: addPanelOps(GOOD) })
    expect(noScope.structured.error.code).toBe('missing-scope')
  })

  it('apply asks the control plane nothing first: whoami\'s mayApply decides, so a refusal sends no write and an apply sends one', async () => {
    const seen: string[] = []
    const recording = harness({
      deps: {
        control: (_e, auth) => {
          const real = httpControlClient(controlFetcher, auth)
          return { call: (method, path, opts) => (seen.push(`${method} ${path}${(opts?.body as any)?.dryRun ? ' dryRun' : ''}`), real.call(method, path, opts)) }
        },
      },
    })
    for (const [k2, v] of h.prom.storages) recording.prom.storages.set(k2, v)
    const base = await revisionOf('service_red')
    const refused = await rest(recording, agentApply.key, 'apply_dashboard_change', { id: 'service_red', base_revision: base, ops: addPanelOps(GOOD) })
    expect(refused.structured.error.code).toBe('apply-refused')
    expect(refused.text).toMatch(/Agents may not apply changes in this tenant/)
    expect(seen.filter((x) => !x.startsWith('GET '))).toEqual([])
    seen.length = 0
    const ok = await rest(recording, person.key, 'apply_dashboard_change', { id: 'service_red', base_revision: base, ops: [{ op: 'replace', path: '/metadata/title', value: 'Service RED, again' }] })
    expect(ok.status, ok.text).toBe(200)
    expect(seen.filter((x) => !x.startsWith('GET '))).toEqual(['PATCH /dashboards/service_red'])
  })

  it('the agent surface offers no way to apply a proposal', async () => {
    const tools = await h.fetch(new Request('https://agent.viz.bitcru.sh/api/v1/agent/tools', { headers: { Authorization: `Bearer ${agentApply.key}` } }))
    const names = ((await tools.json()) as any).tools.map((x: any) => x.name)
    // apply_dashboard_change applies the agent's own change (where the tenant allows), not a proposal:
    // nothing takes a proposal id.
    expect(names.filter((n: string) => n !== 'apply_dashboard_change' && /apply|approve|accept|revert|delete/.test(n))).toEqual([])
    for (const x of ((await (await h.fetch(new Request('https://agent.viz.bitcru.sh/api/v1/agent/tools', { headers: { Authorization: `Bearer ${agentApply.key}` } }))).json()) as any).tools) {
      expect(Object.keys(x.inputSchema.properties ?? {}).filter((p) => /proposal/.test(p)), x.name).toEqual([])
    }
  })
})
