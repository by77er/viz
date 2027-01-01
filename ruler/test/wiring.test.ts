/**
 * The production wiring (README, "Deployment"): rules evaluated through viz-query's HTTP API
 * with the shard's service key from the tenant's control plane; notifications sent to the
 * destination set in control. The callees are fakes behind real service bindings (`FakeQuery`,
 * `FakeIngest` in test/harness.ts) that check the presented key with edge's real
 * `authenticate` and take the tenant from it; the control plane is control's real `Tenant`
 * object. Recorded samples through viz-ingest's `RecordedSamples` entrypoint are in
 * `recorded.test.ts`; here, only the Remote Write path of a config without it.
 *
 * Properties held here:
 *   - tenant isolation: every engine and ingest call a tenant's ruler makes carries a key whose
 *     tenant is that tenant; each tenant's alerts reach only its own destination;
 *   - no secret in logs, bodies or answers: the service key, the webhook secret and a
 *     credential in the webhook URL appear in no API answer, no notification body, no stored
 *     error and no console output;
 *   - delivery is at least once with one idempotency key per notification, the same bytes on
 *     every attempt, and one processed notification at a de-duplicating receiver;
 *   - one engine call in flight per Ruler object (the six-connection budget).
 */
import { evictDurableObject, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { clearAuthCache } from '../../edge/src/auth'
import type { Identity } from '../../control/src/identity'
import type { OpName } from '../../control/src/routes'
import worker, { health } from '../src/index'
import { PROPAGATION_GRACE_MS, REISSUE_MIN_INTERVAL_MS } from '../src/credential'
import { CONTROL_REFRESH_MS, DESTINATION_REMOVED } from '../src/notifier'
import { verifySignature } from '../src/signature'
import { fingerprint } from '../src/util'
import type { AlertUpdateV2 } from '../contracts-proposal/rules.v2'
import { apiKey, call } from './api'
import { services, tenantWorld, T0, world, type HttpCall } from './harness'
import { MIN, newTenant, notifierStub, ok, rulerStub, runNotifierUntil, vec } from './helpers'

const SECRET = 'whsec-wiring-0123456789-SECRET'
const HOOK = 'https://hooks.receiver.example.com/alerts/T0K3N-in-path?token=Q5ecret'

/** A tenant provisioned in control, with an admin identity to change its settings and keys. */
async function provisioned(prefix: string) {
  const tenant = newTenant(prefix)
  const control = env.TENANT.get(env.TENANT.idFromName(tenant))
  const { key } = await control.provision(tenant)
  const keyId = /^viz_([A-Za-z0-9]+)_/.exec(key)![1]!
  const admin: Identity = { tenant, subject: 'key:admin', kind: 'key', scopes: ['admin'], keyId }
  const invoke = async (op: OpName, input: { params?: Record<string, string>; query?: Record<string, string[]>; body?: unknown }) =>
    (await control.invoke(admin, op, { params: {}, query: {}, body: null, ...input })) as unknown as { status: number; body: any }
  const w = tenantWorld(tenant)
  w.http = true
  const monitors = await apiKey(tenant)
  const ruler = rulerStub(tenant)
  ok(await ruler.configure(tenant, { deadman: false }))
  return { tenant, control, invoke, w, monitors, ruler, notifier: notifierStub(tenant) }
}

type Scene = Awaited<ReturnType<typeof provisioned>>

/** The ruler's next alarm, then everything the notifier has due by then. */
async function tick(s: Scene): Promise<number> {
  const h = ok(await s.ruler.health(s.tenant))
  world.now = Math.max(h.alarmAtMs as number, world.now)
  expect(await runDurableObjectAlarm(s.ruler)).toBe(true)
  await runNotifierUntil(s.notifier, s.tenant, world.now)
  return world.now
}

/** The service keys control holds for a tenant, by name. */
async function serviceKeys(s: Scene): Promise<{ name: string; prefix: string; disabled: boolean; id: string }[]> {
  const r = await s.invoke('keys.list', { query: { limit: ['200'] } })
  return r.body.items.filter((k: { name: string }) => k.name.startsWith('service:'))
}

const callsFor = (tenantKeyPrefix: string) => services.calls.filter((c) => c.authorization?.startsWith(`Bearer ${tenantKeyPrefix}`))

let logged: string[] = []
beforeEach(() => {
  world.now = T0
  services.calls = []
  services.inFlight = 0
  services.maxInFlight = 0
  services.delayMs = 0
  services.fail = []
  logged = []
  for (const m of ['log', 'info', 'warn', 'error', 'debug'] as const) vi.spyOn(console, m).mockImplementation((...args: unknown[]) => void logged.push(args.map(String).join(' ')))
})
afterEach(() => {
  vi.restoreAllMocks()
})

const THRESHOLD = { name: 'checkout errors', query: 'sum(rate(errors_total{service="checkout"}[5m]))', condition: { op: '>', threshold: 5 }, for: '0s', interval: '1m', message: 'errors at {{ $value }}' }

describe('rule evaluation through the query API, with a service key from control', () => {
  it('evaluates every tick with ONE key, issued by control for this tenant and shard, at the tick time', async () => {
    const s = await provisioned('wire')
    s.w.evaluate = () => vec([{ service: 'checkout' }, 9])
    const created = await call(s.monitors.auth, 'POST', '/api/v1/monitors', THRESHOLD)
    expect(created.status, created.text).toBe(201)
    const t1 = await tick(s)
    const t2 = await tick(s)
    const keys = await serviceKeys(s)
    expect(keys.map((k) => [k.name, k.disabled])).toEqual([['service:viz-ruler/0', false]])
    const queries = services.calls.filter((c) => c.path === '/api/v1/query')
    expect(queries.length).toBeGreaterThanOrEqual(2)
    for (const c of queries) {
      expect(c.tenant).toBe(s.tenant)
      expect(c.authorization).toMatch(new RegExp(`^Bearer ${keys[0]!.prefix}_`))
    }
    expect(queries.map((c) => Math.round(Number(c.params.time) * 1000))).toEqual(expect.arrayContaining([t1, t2]))
    const rules = ok(await s.ruler.rules(s.tenant)).rules
    expect(rules.map((r) => [r.health, r.lastError])).toEqual([['ok', null]])
    expect(rules[0]!.alerts.map((a) => [a.state, a.value])).toEqual([['firing', 9]])
    // Saving validated the expression through /api/v1/plan with the same key.
    expect(services.calls.some((c) => c.path === '/api/v1/plan' && c.tenant === s.tenant)).toBe(true)
  })

  it('tenant isolation: two tenants in one isolate each read only their own data, each with its own key', async () => {
    const a = await provisioned('iso-a')
    const b = await provisioned('iso-b')
    a.w.evaluate = () => vec([{ service: 'checkout', who: 'A' }, 7])
    b.w.evaluate = () => vec([{ service: 'checkout', who: 'B' }, 8])
    for (const s of [a, b]) expect((await call(s.monitors.auth, 'POST', '/api/v1/monitors', THRESHOLD)).status).toBe(201)
    for (let i = 0; i < 2; i++) for (const s of [a, b]) await tick(s)
    const [ka] = await serviceKeys(a)
    const [kb] = await serviceKeys(b)
    expect(callsFor(ka!.prefix).length).toBeGreaterThan(0)
    expect(callsFor(kb!.prefix).length).toBeGreaterThan(0)
    for (const c of callsFor(ka!.prefix)) expect(c.tenant).toBe(a.tenant)
    for (const c of callsFor(kb!.prefix)) expect(c.tenant).toBe(b.tenant)
    expect(services.calls.every((c) => c.tenant === a.tenant || c.tenant === b.tenant)).toBe(true)
    const alertsOf = async (s: Scene) => ok(await s.ruler.rules(s.tenant)).rules.flatMap((r) => r.alerts.map((x) => x.labels.who))
    expect(await alertsOf(a)).toEqual(['A'])
    expect(await alertsOf(b)).toEqual(['B'])
  })

  it('a refused key is kept while KV may still be propagating, replaced after; a key a person disabled stops evaluation, and enabling it resumes', async () => {
    const s = await provisioned('rot')
    s.w.evaluate = () => vec([{ service: 'checkout' }, 1])
    expect((await call(s.monitors.auth, 'POST', '/api/v1/monitors', { ...THRESHOLD, interval: '20s' })).status).toBe(201)
    await tick(s)
    const [first] = await serviceKeys(s)
    // A person disables the ruler's key in the control plane.
    expect((await s.invoke('keys.disable', { params: { key: first!.id }, body: {} })).status).toBe(200)
    clearAuthCache()
    await tick(s)
    let rule = ok(await s.ruler.rules(s.tenant)).rules[0]!
    expect(rule.health).toBe('err')
    expect(rule.lastError).toMatch(/^unauthorized: /)
    expect((await serviceKeys(s))[0]!.prefix).toBe(first!.prefix) // still inside the grace: nothing asked
    // Evicted (what is in memory about earlier requests is gone): the key's stored age alone
    // keeps the ruler from asking control while KV may still be propagating.
    await evictDurableObject(s.ruler)
    await tick(s)
    await tick(s)
    rule = ok(await s.ruler.rules(s.tenant)).rules[0]!
    expect(rule.lastError, 'a refused key younger than the propagation grace is kept').toMatch(/^unauthorized: /)
    // Old enough that KV propagation is not the reason, and past the minimum interval between requests to control.
    world.now += Math.max(PROPAGATION_GRACE_MS, REISSUE_MIN_INTERVAL_MS)
    await tick(s)
    rule = ok(await s.ruler.rules(s.tenant)).rules[0]!
    expect(rule.lastError).toMatch(/disabled the ruler's service key \(service:viz-ruler\/0\)/)
    expect(await serviceKeys(s)).toHaveLength(1)
    // Enabled again: the next request to control (after the minimum interval) issues a new key.
    expect((await s.invoke('keys.enable', { params: { key: first!.id }, body: {} })).status).toBe(200)
    world.now += REISSUE_MIN_INTERVAL_MS
    await tick(s)
    rule = ok(await s.ruler.rules(s.tenant)).rules[0]!
    expect([rule.health, rule.lastError]).toEqual(['ok', null])
    const [second] = await serviceKeys(s)
    expect(second!.prefix).not.toBe(first!.prefix)
    const audit = await s.invoke('audit.list', { query: { action: ['key.service'], limit: ['200'] } })
    expect(audit.body.items).toHaveLength(2)
  })

  it('six connections: one engine call in flight per Ruler object, across groups due together', async () => {
    const s = await provisioned('gate')
    services.delayMs = 15
    s.w.evaluate = () => vec([{ service: 'checkout' }, 1])
    for (let g = 0; g < 4; g++) {
      const res = await call(s.monitors.auth, 'PUT', `/api/v1/monitors/groups/g${g}`, { interval: '1m', rules: [0, 1, 2].map((i) => ({ alert: `A${g}x${i}`, expr: `up{g="${g}",i="${i}"} > 0` })) })
      expect(res.status, res.text).toBe(200)
    }
    services.calls = []
    services.maxInFlight = 0
    // A late alarm: all four groups are due at once and run concurrently (maxConcurrentGroups 4).
    world.now = T0 + 3 * MIN
    expect(await runDurableObjectAlarm(s.ruler)).toBe(true)
    expect(services.calls.filter((c) => c.path === '/api/v1/query').length).toBe(12)
    expect(services.maxInFlight).toBe(1)
  })

  it('save-time validation through /api/v1/plan: a parse error refuses the save with the engine\'s message; an unreachable query service does not block it', async () => {
    const s = await provisioned('plan')
    const bad = await call(s.monitors.auth, 'POST', '/api/v1/monitors', { ...THRESHOLD, query: 'sum(syntax(x))' })
    expect(bad.status).toBe(422)
    expect(JSON.stringify(bad.json.problems)).toContain('parse error')
    services.fail = [503]
    const saved = await call(s.monitors.auth, 'POST', '/api/v1/monitors', THRESHOLD)
    expect(saved.status, saved.text).toBe(201)
  })

  it('without a SINK binding (a config from before it), recording rules write their series through Remote Write with the service key, at the tick time', async () => {
    const s = await provisioned('rec')
    s.w.sinkBinding = null
    s.w.evaluate = () => vec([{ job: 'api' }, 3.5], [{ job: 'web' }, '+Inf'])
    const res = await call(s.monitors.auth, 'PUT', '/api/v1/monitors/groups/rec', { interval: '1m', rules: [{ record: 'job:up:sum', expr: 'sum by (job) (up)' }] })
    expect(res.status, res.text).toBe(200)
    const t = await tick(s)
    const writes = services.calls.filter((c) => c.path === '/api/v1/write')
    expect(writes).toHaveLength(1)
    expect(writes[0]!.tenant).toBe(s.tenant)
    expect(writes[0]!.series!.map((x) => [x.labels, x.samples]).sort((p, q) => (JSON.stringify(p) < JSON.stringify(q) ? -1 : 1))).toEqual([
      [{ __name__: 'job:up:sum', job: 'api' }, [[t, 3.5]]],
      [{ __name__: 'job:up:sum', job: 'web' }, [[t, Infinity]]],
    ])
    expect(ok(await s.ruler.health(s.tenant)).samplesDropped).toBe(0)
  })

  it('backtests read through /api/v1/query_range', async () => {
    const s = await provisioned('bt')
    s.w.range = () => ({ resultType: 'matrix', result: [{ metric: { service: 'checkout' }, values: [[T0 / 1000 - 120, '9'], [T0 / 1000 - 60, '9']] }] })
    const res = await call(s.monitors.auth, 'POST', '/api/v1/monitors/backtest', { monitor: THRESHOLD, fromMs: T0 - 3 * MIN, toMs: T0, step: '1m' })
    expect(res.status, res.text).toBe(200)
    expect(services.calls.some((c) => c.path === '/api/v1/query_range' && c.tenant === s.tenant)).toBe(true)
  })

  it('warm-ups and backtests ask /api/v1/plan (start, end, step) for every read before any /api/v1/query_range; over budget nothing is fetched', async () => {
    const s = await provisioned('plan')
    const sli = { bad: 'sum(increase(errors_total[$window]))', total: 'sum(increase(requests_total[$window]))' }
    s.w.evaluate = () => vec([{ viz_slo_part: 'total' }, 100], [{ viz_slo_part: 'bad' }, 0])
    s.w.range = (_q, start, end, step) => {
      const values: [number, string][] = []
      for (let t = start; t <= end; t += step) values.push([t / 1000, '100'])
      return { resultType: 'matrix', result: [{ metric: { viz_slo_part: 'total' }, values }] }
    }
    const created = await call(s.monitors.auth, 'POST', '/api/v1/monitors', { name: 'Checkout availability', slo: { objective: 0.999, sli } })
    expect(created.status, created.text).toBe(201)
    const from = services.calls.length
    await tick(s)
    const mine = services.calls.slice(from).filter((c) => c.tenant === s.tenant)
    const paths = mine.map((c) => c.path)
    // Both reads, and the series count of the fine one (its 3 days at the rule's bound, 20 series, would
    // be cut into windows), priced first; then the count; then each read in one window; then the tick's one
    // query, for its minute and the two before it.
    expect(paths.slice(0, 3)).toEqual(['/api/v1/plan', '/api/v1/plan', '/api/v1/plan'])
    expect(paths.slice(3)).toEqual(Array(4).fill('/api/v1/query_range'))
    const { start, end, step } = mine.at(-1)!.params as Record<string, string>
    expect([Number(end) - Number(start), step]).toEqual([120, '60'])
    expect(mine.slice(0, 3).map((c) => c.params.step)).toEqual(['3600', '60', '60'])
    expect(mine[2]!.params.query).toBe(`count(${mine[1]!.params.query})`)
    expect(mine[3]!.params).toMatchObject({ query: mine[2]!.params.query, start: mine[2]!.params.start, end: mine[2]!.params.end })
    // Each read is fetched as one window covering exactly the range its plan priced: nothing fetched unplanned.
    for (const plan of mine.slice(0, 2)) {
      const ws = mine.slice(4, -1).filter((c) => c.params.query === plan.params.query)
      expect(ws.map((c) => [c.params.start, c.params.end, c.params.step])).toEqual([[plan.params.start, plan.params.end, plan.params.step]])
    }
    const m = (await call(s.monitors.auth, 'GET', `/api/v1/monitors/${created.json.id}`)).json.monitor
    expect(m.slo.status.warmup).toMatchObject({ status: 'done', plan: { scanSamples: 0, bytesToRead: 0, queries: 3 } })
    // The engine's plan says a backtest would read too much (the coarse read, the fine read and its count, 50M samples each): refused before any range query.
    s.w.plan = () => ({ scanSamples: 50_000_000, bytesToRead: 1 << 20, seriesEstimate: 2, refusal: null })
    const before = services.calls.filter((c) => c.path === '/api/v1/query_range').length
    const bt = await call(s.monitors.auth, 'POST', `/api/v1/monitors/${created.json.id}/backtest`, { fromMs: T0 - 60 * MIN, toMs: T0 })
    expect([bt.status, bt.json.error.code, bt.json.plan.scanSamples, bt.json.budget.scanSamples]).toEqual([422, 'over_budget', 150_000_000, 20_000_000])
    expect(services.calls.filter((c) => c.path === '/api/v1/query_range').length).toBe(before)
  })

  it('/healthz: 200 with the production bindings, 503 naming a missing one, no credential needed', async () => {
    const res = await worker.fetch(new Request('https://ruler.internal/healthz') as never, env as never)
    expect([res.status, await res.text()]).toEqual([200, 'ok\n'])
    const without = health(new Request('https://ruler.internal/healthz'), { ...(env as unknown as Record<string, unknown>), TENANT: undefined, QUERY: undefined } as never)
    expect([without.status, await without.text()]).toEqual([503, 'missing binding: TENANT, QUERY\n'])
    // Recording rules need a sink: the entrypoint, or Remote Write in a config from before it.
    const noSink = health(new Request('https://ruler.internal/healthz'), { ...(env as unknown as Record<string, unknown>), SINK: undefined, INGEST: undefined } as never)
    expect([noSink.status, await noSink.text()]).toEqual([503, 'missing binding: SINK\n'])
    expect(health(new Request('https://ruler.internal/healthz'), { ...(env as unknown as Record<string, unknown>), INGEST: undefined } as never).status).toBe(200)
    expect(health(new Request('https://ruler.internal/healthz', { method: 'POST' }), env as never).status).toBe(405)
  })
})

describe('notifications to the destination set in control', () => {
  async function withDestination(prefix: string, value: Record<string, unknown>) {
    const s = await provisioned(prefix)
    const put = await s.invoke('settings.put', { params: { section: 'notifications' }, body: { value } })
    expect(put.status, JSON.stringify(put.body)).toBe(200)
    s.w.evaluate = () => vec([{ service: 'checkout' }, 9])
    expect((await call(s.monitors.auth, 'POST', '/api/v1/monitors', THRESHOLD)).status).toBe(201)
    return s
  }

  it('the plain JSON form: what fired, its value, labels and annotations; signed; no secret or URL in the body; the same key in the header and the body', async () => {
    const s = await withDestination('json', { webhookUrl: HOOK, webhookFormat: 'json', webhookSecret: SECRET })
    for (let i = 0; i < 3 && s.w.received.length === 0; i++) await tick(s)
    expect(s.w.received).toHaveLength(1)
    const got = s.w.received[0]!
    expect(got.url).toBe(HOOK)
    const body = got.body as any
    expect(body).toMatchObject({ version: 'viz.notification/v1', status: 'firing', receiver: 'viz:default', idempotencyKey: got.key, truncatedAlerts: 0 })
    expect(body.alerts).toHaveLength(1)
    expect(body.alerts[0]).toMatchObject({ status: 'firing', name: 'checkout errors', value: 9, endsAt: null, labels: { alertname: 'checkout errors', service: 'checkout' }, annotations: { summary: 'errors at 9' } })
    expect(await verifySignature(SECRET, got.signature ?? null, got.key!, got.raw!, got.at)).toBe(true)
    for (const secret of [SECRET, 'T0K3N', 'Q5ecret', 'hooks.receiver.example.com']) expect(got.raw!, secret).not.toContain(secret)
  })

  it('the Alertmanager form through a tenant route that names viz:default, and a URL change in control is followed', async () => {
    const s = await withDestination('am', { webhookUrl: HOOK, webhookFormat: 'alertmanager' })
    const cfg = await call(s.monitors.auth, 'PUT', '/api/v1/monitors/notifier', { route: { receiver: 'viz:default', group_wait: '0s', group_interval: '1m' }, receivers: [] })
    expect(cfg.status, cfg.text).toBe(200)
    expect((await call(s.monitors.auth, 'PUT', '/api/v1/monitors/notifier', { route: { receiver: 'viz:default' }, receivers: [{ name: 'viz:default', webhook_configs: [{ url: 'https://x.example.com' }] }] })).status).toBe(422)
    for (let i = 0; i < 3 && s.w.received.length === 0; i++) await tick(s)
    expect((s.w.received[0]!.body as any)).toMatchObject({ version: '4', status: 'firing', receiver: 'viz:default', alerts: [{ labels: { alertname: 'checkout errors' } }] })
    // control's URL changes; after the refresh interval the new address is told what fires, and later that it is over.
    expect((await s.invoke('settings.put', { params: { section: 'notifications' }, body: { value: { webhookUrl: 'https://second.receiver.example.com/h', webhookFormat: 'alertmanager' } } })).status).toBe(200)
    world.now += CONTROL_REFRESH_MS
    // It asks control when somebody calls it: with the dead-man's switch on, the ruler does so every five minutes at the latest.
    ok(await s.notifier.ingest(s.tenant, `${s.tenant}/0`, []))
    for (let i = 0; i < 4 && s.w.received.length < 2; i++) await tick(s)
    s.w.evaluate = () => vec()
    for (let i = 0; i < 4 && s.w.received.length < 3; i++) await tick(s)
    const second = 'https://second.receiver.example.com/h'
    expect(s.w.received.map((r) => [r.url, (r.body as any).status])).toEqual([[HOOK, 'firing'], [second, 'firing'], [second, 'resolved']])
  })

  it('cleared in control while a delivery is being retried: it is given up on with the reason in the history, nothing more is sent, and the alarm only asks control', async () => {
    const s = await withDestination('cleared', { webhookUrl: HOOK, webhookFormat: 'json', webhookSecret: SECRET })
    s.w.respond = () => 500
    for (let i = 0; i < 3 && s.w.received.length === 0; i++) await tick(s)
    expect(ok(await s.notifier.health(s.tenant))).toMatchObject({ outboxDepth: 1, deadLetters: 0 })
    expect((await s.invoke('settings.put', { params: { section: 'notifications' }, body: { value: { webhookUrl: null } } })).status).toBe(200)
    // The next time the notifier looks (at most once a minute) it learns of it.
    world.now += CONTROL_REFRESH_MS + MIN
    const sent = s.w.received.length
    let ran = 0
    for (; ran < 20; ran++) {
      const at = ok(await s.notifier.health(s.tenant)).alarmAtMs
      if (at === null || at > world.now) break
      expect(await runDurableObjectAlarm(s.notifier)).toBe(true)
    }
    expect(ran).toBe(1)
    expect(s.w.received.length).toBe(sent)
    // While the alert is new, whether there is a destination again.
    expect(ok(await s.notifier.health(s.tenant))).toMatchObject({ outboxDepth: 0, deadLetters: 0, alarmAtMs: world.now + CONTROL_REFRESH_MS })
    const id = (await call(s.monitors.auth, 'GET', '/api/v1/monitors')).json.monitors[0].id
    const history = (await call(s.monitors.auth, 'GET', `/api/v1/monitors/${id}`)).json.history.entries.filter((e: any) => e.kind === 'notified')
    expect(history).toMatchObject([{ receiver: 'viz:default', deliveredAt: null, failed: `HTTP 500; ${DESTINATION_REMOVED}` }])
  })

  it('replaced in control while a delivery is being retried: the new address gets a notification of its own, signed with its secret', async () => {
    const s = await withDestination('moved', { webhookUrl: HOOK, webhookFormat: 'json', webhookSecret: SECRET })
    s.w.respond = (r) => (r.url === HOOK ? 500 : 200)
    for (let i = 0; i < 3 && s.w.received.length === 0; i++) await tick(s)
    const next = 'https://second.receiver.example.com/h'
    expect((await s.invoke('settings.put', { params: { section: 'notifications' }, body: { value: { webhookUrl: next, webhookFormat: 'json', webhookSecret: `${SECRET}-2` } } })).status).toBe(200)
    const n = s.w.received.length
    await runNotifierUntil(s.notifier, s.tenant, world.now + CONTROL_REFRESH_MS + 5 * MIN)
    const after = s.w.received.slice(n)
    // Until the notifier has looked, the old address still gets its retries, with the secret that belongs to it.
    const last = after.at(-1)!
    expect(after.slice(0, -1).every((r) => r.url === HOOK)).toBe(true)
    for (const r of after.slice(0, -1)) expect(await verifySignature(SECRET, r.signature ?? null, r.key!, r.raw!, r.at)).toBe(true)
    expect(last.url).toBe(next)
    expect(last.key).not.toBe(s.w.received[0]!.key)
    expect(await verifySignature(`${SECRET}-2`, last.signature ?? null, last.key!, last.raw!, last.at)).toBe(true)
    expect(ok(await s.notifier.health(s.tenant))).toMatchObject({ outboxDepth: 0, deadLetters: 0 })
  })

  it('a change in control that cannot be stored: the old destination stays, the alarm stays armed, and the change is taken up later', async () => {
    const s = await withDestination('unstored', { webhookUrl: HOOK, webhookFormat: 'json' })
    for (let i = 0; i < 3 && s.w.received.length === 0; i++) await tick(s)
    const next = 'https://second.receiver.example.com/h'
    expect((await s.invoke('settings.put', { params: { section: 'notifications' }, body: { value: { webhookUrl: next, webhookFormat: 'json' } } })).status).toBe(200)
    world.now = s.w.received[0]!.at + 240 * MIN // the repeat
    s.w.faults.add('notifier:control-commit')
    expect(await runDurableObjectAlarm(s.notifier).then(() => 'ok', (e) => String(e))).toContain('injected crash')
    expect(ok(await s.notifier.health(s.tenant)).alarmAtMs).toBeGreaterThan(world.now)
    expect(s.w.received.map((r) => r.url)).toEqual([HOOK])
    // The repeat is still due: it leaves at the next try, a second later, before control is asked again.
    await runNotifierUntil(s.notifier, s.tenant, world.now + 1000)
    expect(s.w.received.map((r) => r.url)).toEqual([HOOK, HOOK])
    world.now += CONTROL_REFRESH_MS
    s.w.evaluate = () => vec()
    for (let i = 0; i < 16 && s.w.received.length < 4; i++) await tick(s) // each within the group's 5 minutes
    expect(s.w.received.map((r) => [r.url, (r.body as any).status])).toEqual([[HOOK, 'firing'], [HOOK, 'firing'], [next, 'firing'], [next, 'resolved']])
  })

  it('the notifier learns of a change by any hand-off, also one that brings nothing new, and acts on it then', async () => {
    const s = await withDestination('told', { webhookUrl: HOOK, webhookFormat: 'json' })
    const put = async (webhookUrl: string | null) => {
      expect((await s.invoke('settings.put', { params: { section: 'notifications' }, body: { value: { webhookUrl, webhookFormat: 'json' } } })).status).toBe(200)
      await evictDurableObject(s.notifier) // after a restart it asks control again
      expect(await s.notifier.ingest(s.tenant, `${s.tenant}/0`, [])).toEqual({ status: 'ok', applied: 0 })
    }
    s.w.respond = () => 500
    for (let i = 0; i < 3 && s.w.received.length === 0; i++) await tick(s)
    const sent = s.w.received.length
    expect(ok(await s.notifier.health(s.tenant))).toMatchObject({ outboxDepth: 1, deadLetters: 0 })
    await put(null)
    expect(ok(await s.notifier.health(s.tenant))).toMatchObject({ outboxDepth: 0, deadLetters: 0, alarmAtMs: world.now + CONTROL_REFRESH_MS })
    // A destination again, while the alert still fires: it is notified without waiting for anything else to change.
    s.w.respond = () => 200
    await put('https://second.receiver.example.com/h')
    await runNotifierUntil(s.notifier, s.tenant, world.now + 5 * MIN)
    expect(s.w.received.slice(sent).map((r) => [r.url, (r.body as any).status])).toEqual([['https://second.receiver.example.com/h', 'firing']])
  })

  /** An update as the ruler hands it over. */
  const upd = (alertname: string, status: 'firing' | 'resolved' = 'firing', group = 'g'): AlertUpdateV2 => ({
    fingerprint: fingerprint({ alertname }), labels: { alertname }, annotations: {}, status, startsAt: world.now, endsAt: status === 'resolved' ? world.now : null,
    value: 1, at: world.now, generator: { group, rule: alertname }, expiresAt: null,
  })
  const setHook = async (s: Awaited<ReturnType<typeof provisioned>>, webhookUrl: string | null) =>
    expect((await s.invoke('settings.put', { params: { section: 'notifications' }, body: { value: { webhookUrl, webhookFormat: 'json' } } })).status).toBe(200)
  const said = (s: Awaited<ReturnType<typeof provisioned>>) => s.w.received.map((r) => [(r.at - T) / 1000, (r.body as any).alerts.map((a: any) => `${a.status} ${a.labels.alertname}`).sort().join(', ')])
  let T = 0

  it('with nothing set but the webhook: each alert is there after `group_wait`, and nobody hears of the watchdog', async () => {
    const s = await provisioned('only')
    await setHook(s, HOOK)
    T = world.now
    const give = async (...u: AlertUpdateV2[]) => ok(await s.notifier.ingest(s.tenant, `${s.tenant}/0`, u))
    await give(upd('DeadMansSwitch', 'firing', 'viz:deadman'))
    await runNotifierUntil(s.notifier, s.tenant, T + 40_000)
    expect(said(s)).toEqual([])
    await give(upd('One'))
    await runNotifierUntil(s.notifier, s.tenant, T + 100_000)
    await give(upd('Two'))
    await runNotifierUntil(s.notifier, s.tenant, T + 150_000)
    expect(said(s)).toEqual([[70, 'firing One'], [130, 'firing Two']])
    // A rule of the tenant that has the name is a rule like any other.
    await give({ ...upd('DeadMansSwitch'), fingerprint: 'theirs' })
    await runNotifierUntil(s.notifier, s.tenant, T + 200_000)
    expect(said(s).slice(2)).toEqual([[180, 'firing DeadMansSwitch']])
  })

  it('the watchdog goes to who is named for it, and to nobody who takes whatever comes', async () => {
    const s = await provisioned('named')
    const to = (name: string) => `https://${name}.receiver.example.com/h`
    const receivers = ['all', 'dog', 'under', 'none'].map((name) => ({ name, webhook_configs: [{ url: to(name), format: 'json' }] }))
    const save = async (routes: unknown[]) => ok(await s.notifier.setConfig(s.tenant, { route: { receiver: 'all', group_wait: '0s', routes }, receivers }))
    const reached = async (routes: unknown[]) => {
      const n = s.w.received.length
      await save(routes)
      await runNotifierUntil(s.notifier, s.tenant, world.now + 1000)
      return s.w.received.slice(n).map((r) => new URL(r.url).hostname.split('.')[0]).sort()
    }
    await save([])
    ok(await s.notifier.ingest(s.tenant, `${s.tenant}/0`, [upd('DeadMansSwitch', 'firing', 'viz:deadman')]))
    expect(await reached([])).toEqual([])
    expect(await reached([{ receiver: 'none', match_re: { alertname: '.*' } }])).toEqual([])
    expect(await reached([{ receiver: 'none', matchers: ['alertname!="DeadMansSwitch2"'] }])).toEqual([])
    for (const any of ['alertname=~".+"', 'alertname=~"[A-Z].*"', 'alertname!="One"']) expect(await reached([{ receiver: 'none', matchers: [any] }]), any).toEqual([])
    expect(await reached([{ receiver: 'dog', match: { alertname: 'DeadMansSwitch' } }])).toEqual(['dog'])
    expect(await reached([{ receiver: 'dog', match_re: { alertname: 'Other|DeadMansSwitch' }, routes: [{ receiver: 'under', match_re: { alertname: '.*' } }] }])).toEqual(['under'])
    // A pattern for it names it too.
    await save([])
    for (const pattern of ['DeadMans.*', '.*Switch', 'Dead[A-Z]ans(Switch|Button)']) {
      await save([{ receiver: 'none', matchers: ['alertname="DeadMansSwitch"'] }])
      const from = s.w.received.length
      await save([{ receiver: 'dog', matchers: [`alertname=~"${pattern}"`], group_by: [pattern.length > 9 ? 'a' : 'b'] }])
      await runNotifierUntil(s.notifier, s.tenant, world.now + 1000)
      expect(s.w.received.slice(from).map((r) => (r.body as any).status), pattern).toEqual(['firing'])
    }
  })

  it('a rule of the tenant with the name and labels of the watchdog: its end is told to who had heard of it, and the watchdog goes on for who is named for it', async () => {
    for (const first of ['theirs', 'the watchdog'] as const) for (const evicted of [false, true]) {
      const s = await provisioned('twins')
      const to = (name: string) => `https://${name}.receiver.example.com/h`
      ok(await s.notifier.setConfig(s.tenant, {
        route: { receiver: 'all', group_wait: '0s', group_interval: '1m', repeat_interval: '4h', routes: [{ receiver: 'dog', matchers: ['alertname="DeadMansSwitch"'], continue: true }, { receiver: 'all' }] },
        receivers: ['all', 'dog'].map((name) => ({ name, webhook_configs: [{ url: to(name), format: 'json' }] })),
      }))
      T = world.now
      const give = async (...u: AlertUpdateV2[]) => ok(await s.notifier.ingest(s.tenant, `${s.tenant}/0`, u))
      const keyed = (status: 'firing' | 'resolved', whose: string): AlertUpdateV2 => {
        const u = upd('DeadMansSwitch', status, whose === 'theirs' ? 'g' : 'viz:deadman')
        return { ...u, generator: { ...u.generator, key: whose } }
      }
      const heard = (name: string) => s.w.received.filter((r) => r.url === to(name)).map((r) => [(r.at - T) / 1000, ...(r.body as any).alerts.map((a: any) => [a.status, a.endsAt && (Date.parse(a.endsAt) - T) / 1000])])
      await give(keyed('firing', first))
      world.now = T + 1000
      await give(keyed('firing', first === 'theirs' ? 'the watchdog' : 'theirs'))
      await runNotifierUntil(s.notifier, s.tenant, T + 90_000)
      expect(heard('all').map((m) => m[1])).toEqual([['firing', null]])
      world.now = T + 100_000
      await give(keyed('resolved', 'theirs'))
      if (evicted) await evictDurableObject(s.notifier)
      await runNotifierUntil(s.notifier, s.tenant, T + 3 * 60 * MIN)
      // Within a `group_interval`, with the time at which it was over, and once.
      expect(heard('all').slice(1).map((m) => m[1])).toEqual([['resolved', 100]])
      expect(heard('all')[1]![0]).toBeLessThanOrEqual(161)
      expect(heard('dog').map((m) => m[1])).toEqual([['firing', null]])
      // Nothing of theirs is left: one group, and the alarm is for its next repeat.
      const keys = await runInDurableObject(s.notifier, (_i, st) => st.storage.sql.exec(`SELECT gkey FROM agg_group`).toArray().length)
      expect(keys).toBe(1)
      expect(ok(await s.notifier.health(s.tenant)).alarmAtMs).toBeGreaterThan(T + 3 * 60 * MIN)
      expect(ok(await s.notifier.listAlerts(s.tenant)).alerts.map((a) => a.status)).toEqual(['firing'])
      // It fires again: told again, and its end too.
      await give(keyed('firing', 'theirs'))
      await runNotifierUntil(s.notifier, s.tenant, T + 3 * 60 * MIN + 60_000)
      await give(keyed('resolved', 'theirs'))
      await runNotifierUntil(s.notifier, s.tenant, T + 3 * 60 * MIN + 180_000)
      expect(heard('all').slice(2).map((m) => (m[1] as unknown[])[0])).toEqual(['firing', 'resolved'])
      expect(heard('dog')).toHaveLength(1)
    }
  })

  it('control does not answer: after a few seconds the stored destination serves, for what is handed over and for what is due', async () => {
    const s = await provisioned('silent')
    await setHook(s, HOOK)
    T = world.now
    const give = async (...u: AlertUpdateV2[]) => ok(await s.notifier.ingest(s.tenant, `${s.tenant}/0`, u))
    await give(upd('One'))
    await runNotifierUntil(s.notifier, s.tenant, T + 40_000)
    s.w.controlSilent = true
    world.now = T + 120_000
    const began = Date.now()
    await give(upd('Two'))
    await runNotifierUntil(s.notifier, s.tenant, T + 200_000)
    expect(said(s)).toEqual([[30, 'firing One'], [150, 'firing Two']])
    // Once for each minute in which it is asked.
    expect(Date.now() - began).toBeLessThan(3 * 5000)
  }, 30_000)

  it('a webhook that is set while an alert fires: told within a minute, for an hour after the alert began; then it rests, and asks when it is handed something', async () => {
    const s = await provisioned('later')
    T = world.now
    ok(await s.notifier.ingest(s.tenant, `${s.tenant}/0`, [upd('One'), upd('DeadMansSwitch', 'firing', 'viz:deadman')]))
    await runNotifierUntil(s.notifier, s.tenant, T + 200_000)
    await setHook(s, HOOK)
    await runNotifierUntil(s.notifier, s.tenant, T + 265_000)
    expect(said(s)).toEqual([[240, 'firing One']])
    await setHook(s, 'https://second.receiver.example.com/h')
    await runNotifierUntil(s.notifier, s.tenant, T + 325_000)
    expect(said(s)).toEqual([[240, 'firing One'], [300, 'firing One']])
    await runNotifierUntil(s.notifier, s.tenant, T + 61 * MIN)
    expect(ok(await s.notifier.health(s.tenant)).alarmAtMs).toBeGreaterThan(T + 4 * 60 * MIN)
  })

  it('the one group of an earlier release goes on as one for each alertname: nobody hears anything twice, and what is new or over is told', async () => {
    const s = await provisioned('split')
    await setHook(s, HOOK)
    T = world.now
    const give = async (...u: AlertUpdateV2[]) => ok(await s.notifier.ingest(s.tenant, `${s.tenant}/0`, u))
    await give(upd('One'), upd('Two'))
    await runNotifierUntil(s.notifier, s.tenant, T + 60_000)
    expect(said(s).sort()).toEqual([[30, 'firing One'], [30, 'firing Two']])
    // As that release left it: one group, which has told both; the message with the third and the watchdog was not taken.
    const fps = ['DeadMansSwitch', 'One', 'Three', 'Two'].map((alertname) => fingerprint({ alertname })).sort()
    const both = ['One', 'Two'].map((alertname) => fingerprint({ alertname })).sort()
    await runInDurableObject(s.notifier, (_i, st) => {
      const [g] = st.storage.sql.exec<{ body: string }>(`SELECT body FROM agg_group LIMIT 1`).toArray()
      const { name: _name, ...body } = JSON.parse(g!.body)
      const told = { firing: both, resolved: [], ts: T + 30_000, n: 1, at: T + 30_000 }
      const lists = { firing: fps, resolved: [] }
      const alert = (a: AlertUpdateV2, over = false) => st.storage.sql.exec(`INSERT INTO alert (tenant, fp, body) VALUES (?, ?, ?)`, s.tenant, a.fingerprint,
        JSON.stringify({ ...a, receivedAt: T + 60_000, resolvedReceivedAt: over ? T + 70_000 : null, source: 'x/0', expiresAt: null }))
      alert(upd('Three'))
      alert(upd('DeadMansSwitch', 'firing', 'viz:deadman'))
      st.storage.sql.exec(`DELETE FROM agg_group`)
      st.storage.sql.exec(`INSERT INTO agg_group (tenant, gkey, body) VALUES (?, '{}:{}', ?)`, s.tenant, JSON.stringify({ ...body, labels: {}, log: { 'webhook[0]': { ...lists, ts: T + 330_000, n: 2 } } }))
      st.storage.sql.exec(`INSERT INTO outbox (tenant, id, gkey, receiver, integration, url, idem_key, body, status, attempts, created_at, next_attempt_at, last_error, subjects, about)
        VALUES (?, 9, '{}:{}', 'viz:default', 'webhook[0]', ?, 'k', '{}', 'pending', 1, ?, ?, 'HTTP 500', NULL, ?)`,
        s.tenant, HOOK, T + 330_000, T + 340_000, JSON.stringify({ n: 2, told, maybe: { firing: [], resolved: [] }, lists }))
    })
    world.now = T + 335_000
    await evictDurableObject(s.notifier)
    await give(upd('One', 'resolved'))
    await runNotifierUntil(s.notifier, s.tenant, T + 640_000)
    expect(said(s).slice(2).sort()).toEqual([[335, 'firing Three'], [630, 'resolved One']])
    const keys = await runInDurableObject(s.notifier, (_i, st) => st.storage.sql.exec(`SELECT gkey FROM agg_group ORDER BY gkey`).toArray().map((r) => r.gkey))
    expect(keys).toEqual(['{}:{alertname="Three"}', '{}:{alertname="Two"}'])
    // Under the name that the one group had.
    expect((s.w.received.at(-1)!.body as any).groupKey).toBe('{}:{}')
    await runNotifierUntil(s.notifier, s.tenant, T + 4 * 60 * MIN)
    expect(said(s)).toHaveLength(4)
  })

  /** The groups of the default destination made one again, as an earlier release kept them: what it told (`log`), and a message that waits. */
  const asOne = async (s: Scene, log: Record<string, unknown>, waits?: { about: Record<string, unknown>; sending?: boolean }) => {
    await runInDurableObject(s.notifier, (_i, st) => {
      const [g] = st.storage.sql.exec<{ body: string }>(`SELECT body FROM agg_group LIMIT 1`).toArray()
      const { name: _name, ...body } = JSON.parse(g!.body)
      st.storage.sql.exec(`DELETE FROM agg_group`)
      st.storage.sql.exec(`INSERT INTO agg_group (tenant, gkey, body) VALUES (?, '{}:{}', ?)`, s.tenant, JSON.stringify({ ...body, labels: {}, log: { 'webhook[0]': log } }))
      if (!waits) return
      st.storage.sql.exec(`INSERT INTO outbox (tenant, id, gkey, receiver, integration, url, idem_key, body, status, attempts, created_at, next_attempt_at, last_error, subjects, about)
        VALUES (?, 9, '{}:{}', 'viz:default', 'webhook[0]', ?, 'k', '{}', 'pending', 1, ?, ?, NULL, NULL, ?)`, s.tenant, HOOK, log.ts as number, log.ts as number, JSON.stringify(waits.about))
      if (waits.sending) st.storage.sql.exec(`INSERT INTO meta (tenant, k, v) VALUES (?, 'sending', '[9]')`, s.tenant)
    })
    await evictDurableObject(s.notifier)
  }
  const fp = (alertname: string) => fingerprint({ alertname })
  /** What the messages say of the group that `groupKey` names, and of the alerts. */
  const ofGroups = (s: Scene) => s.w.received.map((r) => {
    const { groupKey, status, alerts } = r.body as any
    return [groupKey, status, ...alerts.map((a: any) => `${a.status} ${a.labels.alertname}`).sort()]
  })

  it('two names fire while the one group becomes several: `groupKey` and `status` close what the receiver keeps under it with the last of them', async () => {
    for (const format of ['json', 'alertmanager']) for (const order of [['One', 'Two'], ['Two', 'One']] as const) {
      const s = await provisioned('parts')
      expect((await s.invoke('settings.put', { params: { section: 'notifications' }, body: { value: { webhookUrl: HOOK, webhookFormat: format } } })).status).toBe(200)
      T = world.now
      const give = async (...u: AlertUpdateV2[]) => ok(await s.notifier.ingest(s.tenant, `${s.tenant}/0`, u))
      await give(upd('One'), upd('Two'))
      await runNotifierUntil(s.notifier, s.tenant, T + 60_000)
      await asOne(s, { firing: [fp('One'), fp('Two')].sort(), resolved: [], ts: T + 30_000, n: 1, at: T + 30_000 })
      const n = s.w.received.length
      await give(upd(order[0], 'resolved'))
      await runNotifierUntil(s.notifier, s.tenant, T + 400_000)
      await give(upd('Three'))
      await runNotifierUntil(s.notifier, s.tenant, T + 500_000)
      await give(upd(order[1], 'resolved'))
      await runNotifierUntil(s.notifier, s.tenant, T + 800_000)
      expect(ofGroups(s).slice(n)).toEqual([
        ['{}:{}', 'firing', `resolved ${order[0]}`],
        // One that began since has a group and a name of its own.
        ['{}:{alertname="Three"}', 'firing', 'firing Three'],
        ['{}:{}', 'resolved', `resolved ${order[1]}`],
      ])
    }
  })

  it('the receiver is away while the one that fired last ends, or begins again: what is delivered last says what is true', async () => {
    for (const again of [false, true]) for (const unanswered of [500, 'timeout'] as const) {
      const s = await provisioned('away')
      await setHook(s, HOOK)
      T = world.now
      const give = async (...u: AlertUpdateV2[]) => ok(await s.notifier.ingest(s.tenant, `${s.tenant}/0`, u))
      await give(upd('One'), upd('Two'))
      await runNotifierUntil(s.notifier, s.tenant, T + 60_000)
      await asOne(s, { firing: [fp('One'), fp('Two')].sort(), resolved: [], ts: T + 30_000, n: 1, at: T + 30_000 })
      s.w.respond = () => unanswered
      await give(...(again ? [upd('One', 'resolved'), upd('Two', 'resolved')] : [upd('One', 'resolved')]))
      await runNotifierUntil(s.notifier, s.tenant, T + 400_000)
      await give(upd('Two', again ? 'firing' : 'resolved'))
      await runNotifierUntil(s.notifier, s.tenant, T + 625_000)
      s.w.respond = () => 200
      const n = s.w.received.length
      await runNotifierUntil(s.notifier, s.tenant, T + 40 * MIN)
      const after = ofGroups(s).slice(n)
      expect(after.length, `${again} ${unanswered}`).toBeGreaterThan(0)
      for (const m of after.slice(-1)) expect(m.slice(0, 2), JSON.stringify([again, unanswered, after])).toEqual(['{}:{}', again ? 'firing' : 'resolved'])
      // No copy of one key says something else.
      const bodies = new Map<string, string>()
      for (const r of s.w.received) expect(bodies.get(r.key!) ?? r.raw, r.key!).toBe((bodies.set(r.key!, bodies.get(r.key!) ?? r.raw!), r.raw))
    }
  })

  it('a message of the one group that may have arrived: the end of what it told of is told', async () => {
    for (const why of ['unanswered', 'sending', 'refused'] as const) {
      const s = await provisioned('lost')
      await setHook(s, HOOK)
      T = world.now
      const give = async (...u: AlertUpdateV2[]) => ok(await s.notifier.ingest(s.tenant, `${s.tenant}/0`, u))
      await give(upd('One'), upd('Two'))
      await runNotifierUntil(s.notifier, s.tenant, T + 60_000)
      const told = { firing: [fp('One')], resolved: [], ts: T + 30_000, n: 1, at: T + 30_000 }
      const lists = { firing: [fp('One'), fp('Two')].sort(), resolved: [] }
      // Two ended before the release changed, and the group looks again only after it.
      world.now = T + 331_000
      await give(upd('Two', 'resolved'))
      await asOne(s, { ...lists, ts: T + 330_000, n: 2 }, { about: { n: 2, told, maybe: { firing: [], resolved: [] }, lists, ...(why === 'unanswered' ? { unanswered: true } : {}) }, sending: why === 'sending' })
      const n = s.w.received.length
      world.now = T + 631_000
      await runNotifierUntil(s.notifier, s.tenant, T + 20 * MIN)
      // Who cannot have heard of it is told nothing.
      expect(said(s).slice(n).map((m) => m[1]), why).toEqual(why === 'refused' ? [] : ['resolved Two'])
    }
  })

  it('at least once, never twice processed: 500, a dropped connection, then 200 send the same bytes under one key; no URL or secret is stored, shown or logged', async () => {
    const s = await withDestination('retry', { webhookUrl: HOOK, webhookFormat: 'json', webhookSecret: SECRET })
    s.w.respond = (_r, n) => (n === 0 ? 500 : n === 1 ? 'network' : 200)
    for (let i = 0; i < 3 && s.w.received.length === 0; i++) await tick(s)
    // Let the notifier retry on its own schedule.
    await runNotifierUntil(s.notifier, s.tenant, world.now + 10 * MIN)
    const attempts = s.w.received
    expect(attempts.length).toBe(3)
    expect(new Set(attempts.map((a) => a.key)).size).toBe(1)
    expect(new Set(attempts.map((a) => a.raw)).size).toBe(1)
    const processed = new Map(attempts.filter((_a, i) => i === 2).map((a) => [a.key, a]))
    expect(processed.size).toBe(1)
    // Everything a person, an agent or an operator can read afterwards.
    const id = (await call(s.monitors.auth, 'GET', '/api/v1/monitors')).json.monitors[0].id
    const readable = [
      (await call(s.monitors.auth, 'GET', '/api/v1/monitors')).text,
      (await call(s.monitors.auth, 'GET', `/api/v1/monitors/${id}`)).text,
      (await call(s.monitors.auth, 'GET', '/api/v1/monitors/notifier')).text,
      (await call(s.monitors.auth, 'GET', '/api/v1/rules')).text,
      JSON.stringify(await s.notifier.outbox(s.tenant)),
      JSON.stringify(await s.notifier.health(s.tenant)),
      JSON.stringify(await s.ruler.health(s.tenant)),
      ...attempts.map((a) => a.raw!),
      logged.join('\n'),
    ].join('\n')
    const [key] = await serviceKeys(s)
    const stored = await runInDurableObject(s.ruler, (_i, st) => JSON.parse(st.storage.sql.exec(`SELECT v FROM meta WHERE k = 'service_key'`).one().v as string).key as string)
    expect(stored.startsWith(`${key!.prefix}_`)).toBe(true)
    for (const secret of [SECRET, 'T0K3N', 'Q5ecret', stored.split('_')[2]!]) expect(readable, secret).not.toContain(secret)
    // The history shows the failures, without the URL.
    const history = (await call(s.monitors.auth, 'GET', `/api/v1/monitors/${id}`)).json.history.entries.filter((e: any) => e.kind === 'notified')
    expect(history.map((e: any) => e.deliveredAt !== null)).toEqual([true])
  })

  it('a stored delivery error never quotes the receiver URL', async () => {
    const s = await withDestination('err', { webhookUrl: HOOK, webhookFormat: 'json' })
    s.w.respond = () => 'network'
    for (let i = 0; i < 3 && s.w.received.length === 0; i++) await tick(s)
    const entries = ok(await s.notifier.outbox(s.tenant)).entries
    expect(entries).toHaveLength(1)
    expect(entries[0]!.lastError).toMatch(/^TypeError: Network connection lost while sending to <url>/)
    expect(JSON.stringify(entries.map((e) => e.lastError))).not.toContain('T0K3N')
  })

  it('tenant isolation: each tenant\'s alerts reach only its own destination', async () => {
    const a = await withDestination('dest-a', { webhookUrl: 'https://a.receiver.example.com/h', webhookFormat: 'json', webhookSecret: `${SECRET}-A` })
    const b = await withDestination('dest-b', { webhookUrl: 'https://b.receiver.example.com/h', webhookFormat: 'json', webhookSecret: `${SECRET}-B` })
    a.w.evaluate = () => vec([{ service: 'checkout', who: 'A' }, 9])
    b.w.evaluate = () => vec([{ service: 'checkout', who: 'B' }, 9])
    for (let i = 0; i < 3 && (a.w.received.length === 0 || b.w.received.length === 0); i++) {
      await tick(a)
      await tick(b)
    }
    const urls = (s: Scene) => s.w.received.map((r) => [r.url, (r.body as any).alerts.map((x: any) => x.labels.who).join()])
    expect(urls(a)).toEqual([['https://a.receiver.example.com/h', 'A']])
    expect(urls(b)).toEqual([['https://b.receiver.example.com/h', 'B']])
    expect(await verifySignature(`${SECRET}-A`, a.w.received[0]!.signature ?? null, a.w.received[0]!.key!, a.w.received[0]!.raw!, a.w.received[0]!.at)).toBe(true)
    expect(await verifySignature(`${SECRET}-B`, b.w.received[0]!.signature ?? null, b.w.received[0]!.key!, b.w.received[0]!.raw!, b.w.received[0]!.at)).toBe(true)
  })
})

export type { HttpCall }
