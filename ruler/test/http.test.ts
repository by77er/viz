/**
 * The HTTP API: authentication and scopes, Prometheus' response shapes, agreement between
 * the routes and `openapi.json`, and tenant isolation on every route.
 */
import { env } from 'cloudflare:workers'
import fc from 'fast-check'
import { describe, expect, it, vi } from 'vitest'
import spec from '../openapi.json'
import { IDEMPOTENCY_HEADER } from '../contracts-proposal/rules'
import { SIGNATURE_HEADER } from '../contracts-proposal/rules.v2'
import { MIN_SECRET_CHARS, compileConfig } from '../src/amconfig'
import { jsonPayload, webhookPayload } from '../src/payload'
import { type ApiEnv, goTime, promFloat, ROUTES } from '../src/http'
import worker, { health } from '../src/index'
import { parseDuration } from '../src/util'
import { ALL_SCOPES, apiKey, call } from './api'
import { api, tenantWorld, world, T0 } from './harness'
import { MIN, newTenant, nextTick, notifierStub, ok, rulerStub, runNotifierUntil, vec } from './helpers'

const amConfig = {
  route: { receiver: 'hook', group_by: ['alertname'], group_wait: '0s', group_interval: '1m', repeat_interval: '4h' },
  receivers: [{ name: 'hook', webhook_configs: [{ url: 'https://receiver.example.com/hook' }] }],
}

/** A body that never ends, in chunks of 64 KiB, and how much of it was asked for. A reader that does not stop ends at 64 MiB, and fails the test on that. */
function endless(): { body: ReadableStream<Uint8Array>; asked: () => number; cancelled: () => boolean } {
  let bytes = 0
  let cancelled = false
  const chunk = new Uint8Array(64 << 10).fill(0x20)
  return {
    body: new ReadableStream<Uint8Array>({
      pull(ctl) {
        if (bytes >= 64 << 20) return ctl.close()
        bytes += chunk.length
        ctl.enqueue(chunk)
      },
      cancel: () => void (cancelled = true),
    }),
    asked: () => bytes,
    cancelled: () => cancelled,
  }
}

/** Fill a path template with something that reaches the handler. */
const concrete = (path: string) => path.replace('{id}', 'mon_00000000000000aa').replace('{name}', 'some-group').replace('{silenceId}', 'abc')

describe('authentication and scopes (edge\'s API-key verification, imported)', () => {
  it('no key, a malformed key, a wrong secret and a disabled key are 401 on every route, with nothing but the reason', async () => {
    const tenant = newTenant('auth')
    const good = await apiKey(tenant)
    const disabled = await apiKey(tenant, ALL_SCOPES, { disabled: true })
    const wrongSecret = good.auth.replace(/_[^_]+$/, '_wrongwrongwrong')
    for (const r of ROUTES) {
      for (const auth of [null, 'Bearer nonsense', wrongSecret, disabled.auth, 'Basic !!!']) {
        const res = await call(auth, r.method, concrete(r.path), r.method === 'GET' || r.method === 'DELETE' ? undefined : {})
        expect(res.status, `${r.method} ${r.path} with ${auth}`).toBe(401)
        expect(res.headers.get('WWW-Authenticate')).toBe('Bearer realm="viz"')
        expect(res.text).not.toContain(tenant)
        if (r.prometheus) expect(res.json).toEqual({ status: 'error', errorType: 'unauthorized', error: expect.any(String) })
        else expect(res.json).toEqual({ error: { code: 'unauthorized', message: expect.any(String) } })
      }
    }
  })

  it('every route refuses a key that has every scope except the one it needs (403), and accepts a key that has only that one', async () => {
    const tenant = newTenant('scope')
    for (const r of ROUTES) {
      const without = await apiKey(tenant, [...ALL_SCOPES.filter((s) => s !== r.scope), 'read', 'write'])
      const body = r.method === 'GET' || r.method === 'DELETE' ? undefined : {}
      const refused = await call(without.auth, r.method, concrete(r.path), body)
      expect(refused.status, `${r.method} ${r.path}`).toBe(403)
      expect(refused.text).toContain(r.scope)
      const only = await apiKey(tenant, [r.scope])
      const allowed = await call(only.auth, r.method, concrete(r.path), body)
      expect([401, 403], `${r.method} ${r.path} -> ${allowed.status}`).not.toContain(allowed.status)
    }
  })

  it('a write needs monitors:write: a read-only key cannot create, update, delete, import or change the notifier', async () => {
    const tenant = newTenant('ro')
    const ro = await apiKey(tenant, ['monitors:read', 'monitors:ack'])
    const monitor = { name: 'M', query: 'q', condition: { op: '>', threshold: 1 } }
    expect((await call(ro.auth, 'POST', '/api/v1/monitors', monitor)).status).toBe(403)
    expect((await call(ro.auth, 'PUT', '/api/v1/monitors/groups/g', { rules: [{ alert: 'A', expr: 'up' }] })).status).toBe(403)
    expect((await call(ro.auth, 'POST', '/api/v1/monitors/rulefile', 'groups: []\n')).status).toBe(403)
    expect((await call(ro.auth, 'PUT', '/api/v1/monitors/notifier', amConfig)).status).toBe(403)
    // ...and nothing was created.
    expect((await call(ro.auth, 'GET', '/api/v1/monitors')).json.monitors).toEqual([])
    expect((await call(ro.auth, 'GET', '/api/v1/monitors/notifier')).json.config).toBeNull()
  })

  it('unknown paths are 404 and unsupported methods 405, before any key is looked at', async () => {
    expect((await call(null, 'GET', '/api/v1/nope')).status).toBe(404)
    expect((await call(null, 'GET', '/api/v1/monitors/not-an-id')).status).toBe(404)
    expect((await call(null, 'PATCH', '/api/v1/monitors')).status).toBe(405)
    expect((await call(null, 'POST', '/api/v1/rules')).status).toBe(405)
  })
})

describe('every answer, and what a failure nobody planned for leaves behind', () => {
  it('every answer says that no cache may keep it and that its type is what it says: JSON, YAML, errors, the health check', async () => {
    const tenant = newTenant('hdr')
    const key = await apiKey(tenant)
    const ro = await apiKey(tenant, ['monitors:read'])
    const answers = [
      await call(key.auth, 'GET', '/api/v1/monitors'), await call(key.auth, 'GET', '/api/v1/monitors/rulefile'), await call(key.auth, 'GET', '/api/v1/rules'),
      await call(key.auth, 'PUT', '/api/v1/monitors/notifier', amConfig), await call(key.auth, 'PUT', '/api/v1/monitors/notifier', {}),
      await call(null, 'GET', '/api/v1/monitors'), await call(ro.auth, 'PUT', '/api/v1/monitors/notifier', amConfig), await call(key.auth, 'GET', '/api/v1/monitors/mon_00000000000000aa'),
      await call(key.auth, 'PATCH', '/api/v1/monitors'), await call(key.auth, 'GET', '/api/v1/rules?type=x'),
    ]
    expect(answers.map((a) => a.status)).toEqual([200, 200, 200, 200, 422, 401, 403, 404, 405, 400])
    const probes = [health(new Request('https://ruler.internal/healthz'), env as never), health(new Request('https://ruler.internal/healthz'), {} as never), health(new Request('https://ruler.internal/healthz', { method: 'POST' }), env as never)]
    expect(probes.map((r) => r.status)).toEqual([200, 503, 405])
    for (const a of [...answers, ...probes]) {
      expect([a.headers.get('Cache-Control'), a.headers.get('X-Content-Type-Options')], `${a.status}`).toEqual(['no-store', 'nosniff'])
    }
    // The headers an answer already had are kept.
    expect(answers[5]!.headers.get('WWW-Authenticate')).toBe('Bearer realm="viz"')
    expect(answers[1]!.headers.get('content-type')).toBe('application/yaml; charset=utf-8')
  })

  it('a 500 is logged once: the route, the kind of error and where it was thrown, and nothing of the tenant\'s', async () => {
    const tenant = newTenant('oops')
    const key = await apiKey(tenant)
    const logged: string[] = []
    const spy = vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => void logged.push(a.map(String).join(' ')))
    try {
      const failing = (e: unknown) => ({ ...(env as unknown as Record<string, unknown>), RULER_INDEX: { idFromName: () => { throw e } } }) as unknown as ApiEnv
      const get = async (path: string, e: unknown) => {
        const res = await api.fetch(new Request(`https://viz.test${path}`, { headers: { Authorization: key.auth } }), failing(e))
        return [res.status, await res.text(), res.headers.get('Cache-Control')]
      }
      const quoting = new TypeError(`Unexpected token in "payments-secret-label"\n    at the tenant ${tenant}`)
      expect(await get('/api/v1/monitors/mon_00000000000000aa', quoting)).toEqual([500, '{"error":{"code":"internal","message":"internal error"}}', 'no-store'])
      expect(await get('/api/v1/alerts', quoting)).toEqual([500, '{"status":"error","errorType":"internal","error":"internal error"}', 'no-store'])
      expect(logged).toHaveLength(2)
      expect(logged[0]).toMatch(/^ruler: unexpected failure in GET \/api\/v1\/monitors\/\{id\}: TypeError \| at .+http\.test\.ts/)
      expect(logged[1]).toMatch(/^ruler: unexpected failure in GET \/api\/v1\/alerts: TypeError \| at /)
      for (const line of logged) {
        expect(line).not.toContain('\n')
        for (const text of ['payments-secret-label', tenant, 'mon_00000000000000aa', key.auth, key.keyId]) expect(line, text).not.toContain(text)
      }
      // The runtime's own errors say what happened; those are printed.
      logged.length = 0
      await get('/api/v1/monitors', Object.assign(new Error('Network connection lost.'), { retryable: true }))
      expect(logged).toEqual([expect.stringContaining('GET /api/v1/monitors: Error | Network connection lost. | at ')])
      // An answer that is not a failure of ours logs nothing.
      logged.length = 0
      expect((await call(key.auth, 'GET', '/api/v1/monitors/mon_00000000000000aa')).status).toBe(404)
      expect((await call(null, 'GET', '/api/v1/monitors')).status).toBe(401)
      expect(logged).toEqual([])
    } finally {
      spy.mockRestore()
    }
  })
})

describe('headers of every answer', () => {
  it('every route, whatever it answers, says no-store and nosniff', async () => {
    const key = await apiKey(newTenant('headers'))
    const asked = [...ROUTES.map((r) => [r.method, concrete(r.path)] as const), ['GET', '/healthz'], ['POST', '/healthz'], ['GET', '/api/v1/nope'], ['PATCH', '/api/v1/monitors'], ['OPTIONS', '/api/v1/monitors']] as const
    const statuses = new Set<number>()
    for (const [method, path] of asked) {
      for (const auth of [{ Authorization: key.auth }, {}]) {
        const body = method === 'POST' || method === 'PUT' ? '{}' : undefined
        const res = await worker.fetch(new Request(`https://viz.test${path}`, { method, headers: { ...auth, 'Content-Type': 'application/json' } as Record<string, string>, body }) as never, env as never)
        await res.arrayBuffer()
        statuses.add(res.status)
        expect([method, path, res.headers.get('Cache-Control'), res.headers.get('X-Content-Type-Options')]).toEqual([method, path, 'no-store', 'nosniff'])
      }
    }
    expect([...statuses].sort()).toEqual(expect.arrayContaining([200, 401, 404, 405, 422]))
  })
})

describe('request bodies', () => {
  it('a body that never ends is refused at 4 MiB, and no more of it is read', async () => {
    const key = await apiKey(newTenant('body'))
    for (const path of ['/api/v1/monitors', '/api/v1/monitors/rulefile']) {
      const e = endless()
      const res = await api.fetch(new Request(`https://viz.test${path}`, { method: 'POST', headers: { Authorization: key.auth, 'Content-Type': 'application/json' }, body: e.body }), env as unknown as ApiEnv)
      expect(res.status, path).toBe(413)
      expect(await res.json()).toEqual({ error: { code: 'too_large', message: `the request body is larger than ${4 << 20} bytes` } })
      expect(e.asked(), path).toBeLessThanOrEqual((4 << 20) + (4 * 64 << 10))
      expect(e.cancelled(), path).toBe(true)
    }
  })

  // The writes read their body for `dryRun` first, and "dryRun on every write" sends them the same.
  it('a backtest with a body that is no object is refused, and says why', async () => {
    const a = await populate('noobject')
    for (const path of ['/api/v1/monitors/backtest', `/api/v1/monitors/${a.id}/backtest`]) {
      for (const body of ['null', '[]', '"x"', '3', 'true']) {
        const res = await call(a.key.auth, 'POST', path, body, { 'content-type': 'application/json' })
        expect([res.status, res.json.problems], `${path} with ${body}: ${res.text.slice(0, 200)}`).toEqual([422, [{ path: '', message: 'the request body must be a JSON object', fix: expect.any(String) }]])
      }
    }
  })
})

describe('Prometheus-compatible, read-only: /api/v1/rules and /api/v1/alerts', () => {
  // Field lists transcribed from prometheus/web/api/v1/api.go (main, fetched 2026-11-18):
  // `RuleGroup`, `AlertingRule`, `RecordingRule`, `Alert`. `omitempty` fields are optional.
  const GROUP = ['name', 'file', 'rules', 'interval', 'limit', 'evaluationTime', 'lastEvaluation']
  const ALERTING = ['state', 'name', 'query', 'duration', 'keepFiringFor', 'labels', 'annotations', 'alerts', 'health', 'evaluationTime', 'lastEvaluation', 'type']
  const RECORDING = ['name', 'query', 'labels', 'health', 'evaluationTime', 'lastEvaluation', 'type']
  const ALERT = ['labels', 'annotations', 'state', 'activeAt', 'value']
  const RFC3339 = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/
  const keys = (o: object, optional: string[] = []) => Object.keys(o).filter((k) => !optional.includes(k)).sort()

  async function scene() {
    world.now = T0
    const tenant = newTenant('prom')
    const stub = rulerStub(tenant)
    const w = tenantWorld(tenant)
    ok(await stub.configure(tenant, { deadman: false }))
    w.evaluate = (q) => {
      if (q === 'broken') throw new Error('engine: query timed out')
      if (q === 'rec') return vec([{ job: 'api' }, 3])
      if (q === 'held') return vec()
      return vec([{ instance: 'a', __name__: 'm' }, 0.75])
    }
    ok(await stub.saveGroups(tenant, {
      groups: [
        {
          name: 'example', interval: '1m', limit: 7,
          rules: [
            { alert: 'HighRequestLatency', expr: 'job:request_latency_seconds:mean5m{job="myjob"} > 0.5', for: '10m', keep_firing_for: '5m', labels: { severity: 'page' }, annotations: { summary: 'High request latency' } },
            { record: 'job:http_inprogress_requests:sum', expr: 'rec' },
            { alert: 'Broken', expr: 'broken' },
            { alert: 'Now', expr: 'now_expr', labels: { severity: 'ticket' } },
          ],
        },
        { name: 'quiet', interval: '5m', rules: [{ alert: 'Held', expr: 'held' }] },
      ],
    }))
    const key = await apiKey(tenant, ['monitors:read'])
    /** Run alarms until the group "example" has been evaluated once more; returns that evaluation time. */
    const tick = async (): Promise<number> => {
      const last = ok(await stub.snapshot(tenant)).groups.find((g) => g.name === 'example')!.lastEvaluationMs
      for (;;) {
        await nextTick(stub, tenant)
        const now = ok(await stub.snapshot(tenant)).groups.find((g) => g.name === 'example')!.lastEvaluationMs
        if (now !== last) return now as number
      }
    }
    return { tenant, stub, w, key, tick }
  }

  it('before the first evaluation: health unknown, zero times, empty alerts; the envelope is {status, data}', async () => {
    const { key } = await scene()
    const res = await call(key.auth, 'GET', '/api/v1/rules')
    expect(res.status).toBe(200)
    expect(Object.keys(res.json).sort()).toEqual(['data', 'status'])
    expect(res.json.status).toBe('success')
    const rule = res.json.data.groups[0].rules[0]
    expect(rule).toMatchObject({ state: 'inactive', health: 'unknown', alerts: [], evaluationTime: 0, lastEvaluation: '0001-01-01T00:00:00Z' })
    expect('lastError' in rule).toBe(false)
  })

  it('rules: exactly Prometheus\' fields and types for groups, alerting rules, recording rules and alerts', async () => {
    const { key, tick } = await scene()
    const t1 = await tick()
    const res = await call(key.auth, 'GET', '/api/v1/rules')
    const groups = res.json.data.groups as Record<string, unknown>[]
    expect(groups.map((g) => g.name)).toEqual(['example', 'quiet'])
    const g = groups[0] as { rules: Record<string, unknown>[] } & Record<string, unknown>
    expect(keys(g)).toEqual([...GROUP].sort())
    expect(g).toMatchObject({ name: 'example', file: 'shard-0', interval: 60, limit: 7 })
    expect(typeof g.evaluationTime).toBe('number')
    expect(g.lastEvaluation).toMatch(RFC3339)
    expect(Date.parse(g.lastEvaluation as string)).toBe(t1)

    const [high, rec, broken, now] = g.rules as [Record<string, unknown>, Record<string, unknown>, Record<string, unknown>, Record<string, unknown>]
    expect(keys(high, ['lastError'])).toEqual([...ALERTING].sort())
    expect(high).toMatchObject({
      state: 'pending', name: 'HighRequestLatency', query: 'job:request_latency_seconds:mean5m{job="myjob"} > 0.5',
      duration: 600, keepFiringFor: 300, labels: { severity: 'page' }, annotations: { summary: 'High request latency' }, health: 'ok', type: 'alerting',
    })
    expect('lastError' in high).toBe(false) // omitempty
    const alert = (high.alerts as Record<string, unknown>[])[0]!
    expect(keys(alert, ['keepFiringSince'])).toEqual([...ALERT].sort())
    expect(alert).toEqual({ labels: { alertname: 'HighRequestLatency', instance: 'a', severity: 'page' }, annotations: { summary: 'High request latency' }, state: 'pending', activeAt: goTime(t1), value: '7.5e-01' })

    expect(keys(rec, ['lastError'])).toEqual([...RECORDING].sort())
    expect(rec).toMatchObject({ name: 'job:http_inprogress_requests:sum', query: 'rec', labels: {}, health: 'ok', type: 'recording' })

    expect(broken).toMatchObject({ health: 'err', lastError: 'engine: query timed out', state: 'inactive', alerts: [] })
    expect(now).toMatchObject({ state: 'firing', duration: 0, keepFiringFor: 0 })
    expect(typeof now.evaluationTime).toBe('number')
    expect(Date.parse(now.lastEvaluation as string)).toBe(t1)

    // The documented example response (docs/querying/api.md, "Rules") uses these fields; all of them exist here with the same types.
    const documented = { alerts: [{ activeAt: 's', annotations: {}, labels: {}, state: 's', value: 's' }], annotations: {}, duration: 0, health: 's', labels: {}, name: 's', query: 's', type: 's' }
    for (const [k, v] of Object.entries(documented)) expect(typeof high[k], k).toBe(typeof v)
    for (const k of ['file', 'interval', 'limit', 'name', 'rules']) expect(k in g, k).toBe(true)
  })

  it('alerts: active alerts only, with state, activeAt and the value as Go prints it; a held alert carries keepFiringSince', async () => {
    const { w, key, tick } = await scene()
    const t1 = await tick()
    while (world.now < t1 + 10 * MIN) await tick()
    let res = await call(key.auth, 'GET', '/api/v1/alerts')
    expect(Object.keys(res.json.data)).toEqual(['alerts'])
    const alerts = res.json.data.alerts as Record<string, unknown>[]
    expect(alerts.map((a) => [(a.labels as Record<string, string>).alertname, a.state]).sort()).toEqual([['HighRequestLatency', 'firing'], ['Now', 'firing']])
    for (const a of alerts) {
      expect(keys(a, ['keepFiringSince'])).toEqual([...ALERT].sort())
      expect(a.activeAt).toMatch(RFC3339)
      expect(a.value).toBe('7.5e-01')
    }
    // The series goes away: `keep_firing_for` holds one alert (keepFiringSince appears); the other resolves and leaves the list.
    w.evaluate = () => vec()
    const gone = await tick()
    res = await call(key.auth, 'GET', '/api/v1/alerts')
    expect(res.json.data.alerts).toEqual([expect.objectContaining({ state: 'firing', keepFiringSince: goTime(gone) })])
    const rules = await call(key.auth, 'GET', '/api/v1/rules')
    // A resolved alert that is only retained is not an active alert, and the rule is inactive.
    expect(rules.json.data.groups[0].rules[3]).toMatchObject({ name: 'Now', state: 'inactive', alerts: [] })
  })

  it('query parameters: type, rule_name[], rule_group[], file[], exclude_alerts, group_limit / group_next_token; match[] is refused, not ignored', async () => {
    const { key, tick } = await scene()
    await tick()
    const get = async (q: string) => (await call(key.auth, 'GET', `/api/v1/rules?${q}`)).json
    const names = (j: { data: { groups: { rules: { name: string }[] }[] } }) => j.data.groups.map((g) => g.rules.map((r) => r.name))
    expect(names(await get('type=alert'))).toEqual([['HighRequestLatency', 'Broken', 'Now'], ['Held']])
    expect(names(await get('type=record'))).toEqual([['job:http_inprogress_requests:sum']]) // a group left with no rules is not returned
    expect(names(await get('rule_name[]=Now&rule_name[]=Held'))).toEqual([['Now'], ['Held']])
    expect(names(await get('rule_group[]=quiet'))).toEqual([['Held']])
    expect(names(await get('file[]=shard-0')).length).toBe(2)
    expect(names(await get('file[]=elsewhere'))).toEqual([])
    const excluded = await get('exclude_alerts=true')
    expect(excluded.data.groups[0].rules[0].alerts).toBeNull() // Go's nil slice
    expect(excluded.data.groups[0].rules[0].state).toBe('pending')
    const page1 = await get('group_limit=1')
    expect(names(page1)).toEqual([['HighRequestLatency', 'job:http_inprogress_requests:sum', 'Broken', 'Now']])
    expect(typeof page1.data.groupNextToken).toBe('string')
    const page2 = await get(`group_limit=1&group_next_token=${page1.data.groupNextToken}`)
    expect(names(page2)).toEqual([['Held']])
    expect('groupNextToken' in page2.data).toBe(false)
    for (const bad of ['type=both', 'exclude_alerts=perhaps', 'match[]={severity="page"}', 'group_limit=0', 'group_next_token=abc', 'group_limit=1&group_next_token=00']) {
      const res = await call(key.auth, 'GET', `/api/v1/rules?${bad}`)
      expect(res.status, bad).toBe(400)
      expect(res.json, bad).toEqual({ status: 'error', errorType: 'bad_data', error: expect.any(String) })
    }
  })

  it('times are printed as Go prints a time.Time: no trailing zeros in the fraction', () => {
    const t = Date.UTC(2026, 10, 18, 13, 7, 5)
    expect([t, t + 500, t + 120, t + 7].map(goTime)).toEqual(['2026-11-18T13:07:05Z', '2026-11-18T13:07:05.5Z', '2026-11-18T13:07:05.12Z', '2026-11-18T13:07:05.007Z'])
    expect(goTime(Date.UTC(2026, 0, 1, 0, 0, 10))).toBe('2026-01-01T00:00:10Z') // a zero in the seconds is not a fraction
  })

  it('the value is formatted as strconv.FormatFloat(v, \'e\', -1, 64)', () => {
    expect([1, 0.5, 123.45, 0, -2, 1e21, 1.5e-7, 100, 1234567.891].map(promFloat)).toEqual(['1e+00', '5e-01', '1.2345e+02', '0e+00', '-2e+00', '1e+21', '1.5e-07', '1e+02', '1.234567891e+06'])
    expect([NaN, Infinity, -Infinity].map(promFloat)).toEqual(['NaN', '+Inf', '-Inf'])
  })

  it('the built-in watchdog rule is listed like any rule', async () => {
    const tenant = newTenant('dm')
    world.now = T0
    const stub = rulerStub(tenant)
    ok(await stub.configure(tenant, {}))
    await nextTick(stub, tenant)
    const key = await apiKey(tenant)
    const res = await call(key.auth, 'GET', '/api/v1/alerts')
    expect(res.json.data.alerts).toEqual([expect.objectContaining({ labels: { alertname: 'DeadMansSwitch', severity: 'none' }, state: 'firing', value: '1e+00' })])
  })
})

/** A tenant with monitors, a rule group, firing alerts, a silence and a notifier config, all created through the API. */
async function populate(marker: string) {
  const tenant = newTenant(marker)
  const key = await apiKey(tenant)
  const w = tenantWorld(tenant)
  w.evaluate = () => vec([{ instance: `${marker}-host` }, 9])
  w.range = (_q, from) => ({ resultType: 'matrix', result: [{ metric: { instance: `${marker}-host` }, values: [[from / 1000, '9']] }] })
  const ruler = rulerStub(tenant)
  ok(await ruler.configure(tenant, { deadman: false }))
  expect((await call(key.auth, 'PUT', '/api/v1/monitors/notifier', { ...amConfig, receivers: [{ name: 'hook', webhook_configs: [{ url: `https://receiver.example.com/${marker}`, secret: `${marker}-secret-0123456789` }] }] })).status).toBe(200)
  const created = await call(key.auth, 'POST', '/api/v1/monitors', { name: `${marker}-latency`, query: `${marker}_metric`, condition: { op: '>', threshold: 1, unit: 'ms' }, notify: 'hook', message: `${marker} is slow`, owner: `${marker}-team` })
  expect(created.status).toBe(201)
  expect((await call(key.auth, 'PUT', `/api/v1/monitors/groups/${marker}-group`, { interval: '1m', rules: [{ alert: `${marker}-alert`, expr: `${marker}_up == 0` }, { record: `${marker}:rec`, expr: `${marker}_x` }] })).status).toBe(200)
  world.now = T0 + 5 * MIN
  await nextTick(ruler, tenant)
  await nextTick(ruler, tenant)
  await runNotifierUntil(notifierStub(tenant), tenant, world.now)
  const id = created.json.id as string
  const silenced = await call(key.auth, 'POST', `/api/v1/monitors/${id}/silence`, { duration: '1h', comment: `${marker} maintenance` })
  expect(silenced.status).toBe(200)
  expect(silenced.json.silences.length, JSON.stringify([silenced.json, (await call(key.auth, 'GET', `/api/v1/monitors/${id}`)).json])).toBe(1)
  const state = async () => {
    const got = await Promise.all(['/api/v1/monitors', `/api/v1/monitors/${id}`, '/api/v1/monitors/groups', '/api/v1/monitors/silences', '/api/v1/monitors/notifier', '/api/v1/rules', '/api/v1/alerts', '/api/v1/monitors/rulefile'].map((p) => call(key.auth, 'GET', p)))
    return got.map((r) => r.text.replace(/"nowMs":\d+/g, ''))
  }
  return { tenant, key, id, marker, silenceId: silenced.json.silences[0].id as string, undoToken: silenced.json.undoToken as string, fingerprint: silenced.json.silenced[0] as string, state }
}

describe('routes and documentation agree (openapi.json)', () => {
  type Op = { operationId: string; security: Record<string, string[]>[]; parameters?: ({ $ref?: string; name?: string })[]; responses: Record<string, unknown>; requestBody?: unknown }
  const paths = spec.paths as unknown as Record<string, Record<string, Op>>

  it('is OpenAPI 3.1, and every route is documented with its method, scope and dryRun; nothing is documented that does not exist', () => {
    expect(spec.openapi).toMatch(/^3\.1\./)
    const documented = Object.entries(paths).flatMap(([path, ops]) => Object.keys(ops).map((m) => `${m.toUpperCase()} ${path}`)).sort()
    expect(documented).toEqual(ROUTES.map((r) => `${r.method} ${r.path}`).sort())
    for (const r of ROUTES) {
      const op = paths[r.path]![r.method.toLowerCase()]!
      expect(op.security, `${r.method} ${r.path}`).toEqual([{ apiKey: [r.scope] }])
      const hasDryRun = (op.parameters ?? []).some((p) => p.$ref === '#/components/parameters/dryRun')
      expect(hasDryRun, `${r.method} ${r.path} dryRun`).toBe(r.dryRun)
      // Path parameters in the template are declared.
      for (const m of r.path.matchAll(/\{(\w+)\}/g)) {
        const declared = (op.parameters ?? []).some((p) => p.name === m[1] || (p.$ref !== undefined && (spec.components.parameters as Record<string, { name: string }>)[p.$ref.split('/').pop()!]!.name === m[1]))
        expect(declared, `${r.method} ${r.path} {${m[1]}}`).toBe(true)
      }
      expect(Object.keys(op.responses)).toEqual(expect.arrayContaining(['401', '403']))
      if (r.method === 'POST' || r.method === 'PUT') expect(op.requestBody, `${r.method} ${r.path} body`).toBeDefined()
    }
    const ids = Object.values(paths).flatMap((ops) => Object.values(ops).map((o) => o.operationId))
    expect(new Set(ids).size).toBe(ids.length)
    expect(Object.keys(spec.components.securitySchemes)).toEqual(['apiKey'])
  })

  it('every $ref resolves', () => {
    const refs = [...JSON.stringify(spec).matchAll(/"\$ref":"#\/([^"]+)"/g)].map((m) => m[1]!)
    expect(refs.length).toBeGreaterThan(50)
    for (const ref of refs) {
      let node: unknown = spec
      for (const part of ref.split('/')) node = (node as Record<string, unknown> | undefined)?.[part]
      expect(node, ref).toBeDefined()
    }
  })

  it('every documented route answers (no 404 for the route itself, no 405) and an undocumented one does not', async () => {
    const key = await apiKey(newTenant('doc'))
    for (const [path, ops] of Object.entries(paths)) {
      for (const method of Object.keys(ops)) {
        const res = await call(key.auth, method.toUpperCase(), concrete(path), method === 'get' || method === 'delete' ? undefined : {})
        expect(res.status, `${method} ${path}`).not.toBe(405)
        if (res.status === 404) expect(res.json.error.message, `${method} ${path}`).not.toBe('no such route')
      }
    }
    expect((await call(key.auth, 'GET', '/api/v1/monitors/silences/undo')).status).toBe(405)
    expect((await call(key.auth, 'GET', '/api/v2/monitors')).json.error.message).toBe('no such route')
  })

  it('the notifier config is documented field by field: what is listed is taken, and nothing else is used', async () => {
    const schemas = spec.components.schemas as unknown as Record<string, { properties: Record<string, { default?: unknown }> }>
    const fields = (name: string) => Object.keys(schemas[name]!.properties)
    const url = 'https://hooks.example.com/x'
    const all: Record<string, Record<string, unknown>> = {
      NotifierConfig: { route: {}, receivers: [], inhibit_rules: [], external_url: 'https://x.example.com', delivery: {} },
      NotifierRoute: { receiver: 'a', group_by: ['x'], match: { a: 'b' }, match_re: { a: 'b' }, matchers: ['a="b"'], continue: true, group_wait: '1s', group_interval: '1m', repeat_interval: '1h', routes: [] },
      NotifierReceiver: { name: 'a', webhook_configs: [], slack_configs: [] },
      WebhookConfig: { url, send_resolved: true, max_alerts: 1, format: 'json', secret: 'x'.repeat(16), has_secret: true },
      SlackConfig: { api_url: url, channel: '#a', send_resolved: true },
      InhibitRule: { source_match: { a: 'b' }, source_match_re: { a: 'b' }, source_matchers: ['a="b"'], target_match: { a: 'c' }, target_match_re: { a: 'c' }, target_matchers: ['a="c"'], equal: ['x'] },
      NotifierDelivery: { max_attempts: 3, base_backoff: '1s', max_backoff: '5m', timeout: '5s' },
    }
    for (const [name, value] of Object.entries(all)) expect(fields(name).sort(), name).toEqual(Object.keys(value).sort())
    const build = (extra: string | null = null, where: Record<string, unknown> = {}) => {
      const a = Object.fromEntries(Object.entries(all).map(([k, v]) => [k, { ...v, ...(k === extra ? where : {}) }]))
      return { ...a.NotifierConfig, route: { receiver: 'a', routes: [a.NotifierRoute] }, receivers: [{ ...a.NotifierReceiver, webhook_configs: [a.WebhookConfig], slack_configs: [a.SlackConfig] }], inhibit_rules: [a.InhibitRule], delivery: a.NotifierDelivery }
    }
    const key = await apiKey(newTenant('ncfg'))
    const put = async (body: unknown) => call(key.auth, 'PUT', '/api/v1/monitors/notifier?dryRun=true', body)
    const taken = await put(build())
    expect(taken.status, taken.text).toBe(200)
    for (const name of Object.keys(all)) expect((await put(build(name, { more: 1 }))).status, name).toBe(422)
    const { anyOf, maxLength } = schemas.WebhookConfig!.properties.secret as unknown as { anyOf: [{ minLength: number }, { const: string }]; maxLength: number }
    expect([anyOf[0].minLength, anyOf[1].const, maxLength]).toEqual([MIN_SECRET_CHARS, '', 512])
    for (const [length, status] of [[0, 200], [1, 422], [anyOf[0].minLength - 1, 422], [maxLength, 200], [maxLength + 1, 422]] as const) expect((await put(build('WebhookConfig', { secret: 'x'.repeat(length), has_secret: undefined }))).status, `${length}`).toBe(status)
    // The defaults are the ones that apply.
    const compiled = compileConfig({ route: { receiver: 'a' }, receivers: [{ name: 'a', webhook_configs: [{ url }], slack_configs: [{ api_url: url }] }] })
    const { root, delivery, receivers } = (compiled as Extract<typeof compiled, { ok: true }>).config
    const said = (name: string, field: string) => schemas[name]!.properties[field]!.default
    const ms = (name: string, field: string) => parseDuration(said(name, field) as string)
    expect([ms('NotifierRoute', 'group_wait'), ms('NotifierRoute', 'group_interval'), ms('NotifierRoute', 'repeat_interval')]).toEqual([root.groupWaitMs, root.groupIntervalMs, root.repeatIntervalMs])
    expect([said('NotifierDelivery', 'max_attempts'), ms('NotifierDelivery', 'base_backoff'), ms('NotifierDelivery', 'max_backoff'), ms('NotifierDelivery', 'timeout')]).toEqual([delivery.maxAttempts, delivery.baseBackoffMs, delivery.maxBackoffMs, delivery.timeoutMs])
    const [hook, slack] = receivers.get('a')!
    expect([said('WebhookConfig', 'send_resolved'), said('WebhookConfig', 'max_alerts'), said('WebhookConfig', 'format'), said('SlackConfig', 'send_resolved')]).toEqual([hook!.sendResolved, hook!.maxAlerts, hook!.format, slack!.sendResolved])
  })

  it('a message is documented field by field, in both formats', () => {
    const schemas = spec.components.schemas as unknown as Record<string, { required: string[]; properties: { alerts: { items: { required: string[] } } } & Record<string, unknown> }>
    const alert = { fingerprint: 'f', labels: { alertname: 'A' }, annotations: {}, status: 'firing' as const, startsAt: 0, endsAt: null, value: 1 }
    const group = { groupKey: 'g', receiver: 'r', groupLabels: {}, externalUrl: '' }
    for (const [name, body] of [['AlertmanagerNotification', webhookPayload(group, [alert])], ['JsonNotification', jsonPayload(group, [alert], 'k')]] as const) {
      const s = schemas[name]!
      for (const [documented, sent] of [[Object.keys(s.properties), body], [s.required, body], [s.properties.alerts.items.required, body.alerts[0]!]] as const) expect([...documented].sort(), name).toEqual(Object.keys(sent).sort())
    }
    const { parameters } = spec.webhooks.notification.post
    expect(parameters.map((p) => p.name)).toEqual([IDEMPOTENCY_HEADER, SIGNATURE_HEADER])
  })

  it('the documented Prometheus schemas list the fields the handlers return', async () => {
    const schemas = spec.components.schemas as unknown as Record<string, { required: string[]; properties: Record<string, unknown> }>
    expect(schemas.PromRuleGroup!.required.sort()).toEqual(['evaluationTime', 'file', 'interval', 'lastEvaluation', 'limit', 'name', 'rules'])
    expect(schemas.PromAlertingRule!.required).toEqual(['state', 'name', 'query', 'duration', 'keepFiringFor', 'labels', 'annotations', 'alerts', 'health', 'evaluationTime', 'lastEvaluation', 'type'])
    expect(schemas.PromAlert!.required).toEqual(['labels', 'annotations', 'state', 'activeAt', 'value'])
  })

  it('the documented schemas of viz\'s own responses list every field the handlers return, and the handlers return every required one', async () => {
    const a = await populate('schema')
    const schemas = spec.components.schemas as unknown as Record<string, { required?: string[]; properties: Record<string, unknown> }>
    let checked = 0
    const agree = (name: string, obj: object) => {
      const s = schemas[name]!
      for (const k of Object.keys(obj)) expect(Object.keys(s.properties), `${name}.${k} is returned but not documented`).toContain(k)
      for (const k of s.required ?? []) expect(Object.keys(obj), `${name}.${k} is documented as required but not returned`).toContain(k)
      checked++
    }
    const list = (await call(a.key.auth, 'GET', '/api/v1/monitors')).json
    for (const m of list.monitors) {
      agree('Monitor', m)
      for (const al of m.alerts) agree('MonitorAlert', al)
    }
    const one = (await call(a.key.auth, 'GET', `/api/v1/monitors/${a.id}`)).json
    agree('Timeline', one.history)
    for (const e of one.history.entries) agree('TimelineEntry', e)
    expect(new Set(one.history.entries.map((e: { kind: string }) => e.kind))).toEqual(new Set(['created', 'firing', 'notified', 'silenced'])) // no `for`: it fires at its first tick
    agree('MonitorSaved', (await call(a.key.auth, 'POST', '/api/v1/monitors?dryRun=true', { name: 'x', query: 'q', condition: { op: '>', threshold: 1 } })).json)
    for (const sl of (await call(a.key.auth, 'GET', '/api/v1/monitors/silences')).json.silences) agree('Silence', sl)
    agree('SilenceResult', (await call(a.key.auth, 'POST', `/api/v1/monitors/${a.id}/silence?dryRun=true`, { duration: '1h' })).json)
    agree('AckResult', (await call(a.key.auth, 'POST', `/api/v1/monitors/${a.id}/acknowledge?dryRun=true`, {})).json)
    agree('AckResult', (await call(a.key.auth, 'POST', `/api/v1/monitors/${a.id}/unacknowledge?dryRun=true`, {})).json)
    const bt = (await call(a.key.auth, 'POST', '/api/v1/monitors/backtest', { monitor: { name: 'p', expr: 'schema_metric > 1' }, fromMs: T0, toMs: T0 + 10 * MIN, step: '1m' })).json
    agree('Backtest', bt)
    for (const i of bt.intervals) agree('BacktestInterval', i)
    expect(bt.intervals.length).toBeGreaterThan(0)
    expect(checked).toBeGreaterThan(15)
  })
})

describe('dryRun on every write', () => {
  /** A tenant with something every write would change, and a well-formed request for each. */
  async function writes() {
    const a = await populate('dry')
    // Acknowledged first, for real, so that a dry un-acknowledgement has something it would change.
    expect((await call(a.key.auth, 'POST', `/api/v1/monitors/${a.id}/acknowledge`, {})).status).toBe(200)
    const bodies: Record<string, object | undefined> = {
      'POST /api/v1/monitors': { name: 'dry-new', query: 'dry_metric', condition: { op: '>', threshold: 2 } },
      'PUT /api/v1/monitors/groups/{name}': { interval: '1m', rules: [{ alert: 'Replaced', expr: 'up == 0' }] },
      'DELETE /api/v1/monitors/groups/{name}': undefined,
      'POST /api/v1/monitors/rulefile': { groups: [{ name: 'dry-imported', rules: [{ alert: 'Imported', expr: 'up == 0' }] }] },
      'PUT /api/v1/monitors/notifier': { ...amConfig, receivers: [{ name: 'hook', webhook_configs: [{ url: 'https://receiver.example.com/elsewhere' }] }] },
      'POST /api/v1/monitors/silences/undo': { undoToken: a.undoToken },
      'DELETE /api/v1/monitors/notifier': undefined,
      'DELETE /api/v1/monitors/silences/{silenceId}': undefined,
      'PUT /api/v1/monitors/{id}': { name: 'dry-renamed', query: 'dry_metric', condition: { op: '<', threshold: 5 }, interval: '5m' },
      'DELETE /api/v1/monitors/{id}': undefined,
      'POST /api/v1/monitors/{id}/acknowledge': {},
      'POST /api/v1/monitors/{id}/unacknowledge': {},
      'POST /api/v1/monitors/{id}/silence': { duration: '4h' },
    }
    // Every route that is not a read, whatever the table says of it: only the backtests are POSTs that change nothing.
    const all = ROUTES.filter((r) => r.method !== 'GET' && !r.path.endsWith('/backtest'))
    expect(all.map((r) => `${r.method} ${r.path}`).sort(), 'a new write needs a request here').toEqual(Object.keys(bodies).sort())
    const requests = all.map((r) => ({
      name: `${r.method} ${r.path}`,
      body: bodies[`${r.method} ${r.path}`],
      send: (query: string, body: unknown) => call(a.key.auth, r.method, `${r.path.replace('{id}', a.id).replace('{name}', `${a.marker}-group`).replace('{silenceId}', a.silenceId)}${query}`, body),
    }))
    return { ...a, requests }
  }

  it('asked for in the query or in the body, a DELETE\'s too: 2xx, says dryRun, and changes nothing the API can show', async () => {
    const a = await writes()
    const before = await a.state()
    for (const { name, body, send } of a.requests) {
      for (const [query, sent] of [['?dryRun=true', body], ['', { ...body, dryRun: true }], ['?dryRun=true', { ...body, dryRun: true }]] as const) {
        const res = await send(query, sent)
        const how = `${name} with "${query}" and ${JSON.stringify(sent)}`
        expect(res.status, `${how}: ${res.text.slice(0, 300)}`).toBeLessThan(300)
        expect(res.json?.dryRun, how).toBe(true)
        expect(await a.state(), `${how} changed something`).toEqual(before)
      }
    }
  })

  it('spelled any other way, or given as both: refused, and nothing changes', async () => {
    const a = await writes()
    const before = await a.state()
    const spelled: [string, object][] = [
      ...['?dryRun=TRUE', '?dryRun=1', '?dryRun=yes', '?dryRun=', '?dryRun', '?dryrun=true', '?dry_run=true', '?dryRun=true&dryRun=false'].map((q): [string, object] => [q, {}]),
      ...[{ dryRun: 'true' }, { dryRun: 1 }, { dryRun: null }, { dryRun: [true] }, { dryrun: true }, { dry_run: true }, { DryRun: true }].map((b): [string, object] => ['', b]),
      ['?dryRun=true', { dryRun: false }], ['?dryRun=false', { dryRun: true }],
    ]
    for (const { name, body, send } of a.requests) {
      for (const [query, extra] of spelled) {
        const how = `${name} with "${query}" and ${JSON.stringify(extra)}`
        const res = await send(query, Object.keys(extra).length === 0 ? body : { ...body, ...extra })
        expect(res.status, `${how}: ${res.text.slice(0, 300)}`).toBe(422)
        expect(res.json.problems[0], how).toEqual({
          path: expect.stringMatching(/^dry_?run$/i),
          message: expect.stringMatching(/^(dryRun must be true or false|dryRun is given as true and as false|unknown field "(dryrun|dry_run|DryRun)"; a dry run is asked for with "dryRun")$/),
          fix: 'Send "dryRun": true in the body, or ?dryRun=true in the query, to see what would happen. Leave it out to make the change.',
        })
      }
      // A body that cannot hold the field is no reason to go on without it.
      for (const [sent, status] of [['{"dryRun": tru', 400], ['[{"dryRun": true}]', 422], ['null', 422]] as const) {
        const res = await call(a.key.auth, ...(name.split(' ') as [string, string]).map((x) => x.replace('{id}', a.id).replace('{name}', `${a.marker}-group`).replace('{silenceId}', a.silenceId)) as [string, string], sent, { 'content-type': 'application/json' })
        expect(res.status, `${name} with ${sent}: ${res.text.slice(0, 300)}`).toBe(status)
      }
    }
    expect(await a.state()).toEqual(before)
  })

  it('a rule file as YAML takes it in the query; written into the file it is refused', async () => {
    const a = await writes()
    const before = await a.state()
    const yaml = 'groups:\n  - name: dry-imported\n    rules:\n      - alert: Imported\n        expr: up == 0\n'
    const dry = await call(a.key.auth, 'POST', '/api/v1/monitors/rulefile?dryRun=true', yaml)
    expect([dry.status, dry.json.dryRun]).toEqual([200, true])
    for (const [query, text] of [['?dryRun=TRUE', yaml], ['', `dryRun: true\n${yaml}`]] as const) expect((await call(a.key.auth, 'POST', `/api/v1/monitors/rulefile${query}`, text)).status, query).toBe(422)
    expect(await a.state()).toEqual(before)
  })

  it('`false`, or nothing, makes the change', async () => {
    const a = await writes()
    const by = (name: string) => a.requests.find((r) => r.name === name)!
    expect((await by('POST /api/v1/monitors').send('?dryRun=false', by('POST /api/v1/monitors').body)).status).toBe(201)
    expect((await by('DELETE /api/v1/monitors/{id}').send('', { dryRun: false })).json).toMatchObject({ dryRun: false, deleted: true })
    expect((await by('DELETE /api/v1/monitors/groups/{name}').send('', undefined)).json).toMatchObject({ dryRun: false })
    expect((await call(a.key.auth, 'GET', '/api/v1/monitors')).json.monitors.map((m: { name: string }) => m.name)).toEqual(['dry-new'])
  })
})

describe('tenant isolation on every route', () => {
  it('a direct attempt on another tenant\'s monitor, group, silence or undo token finds nothing and changes nothing', async () => {
    const a = await populate('aaa')
    const b = await populate('bbb')
    const before = await b.state()
    expect((await call(a.key.auth, 'GET', `/api/v1/monitors/${b.id}`)).status).toBe(404)
    expect((await call(a.key.auth, 'PUT', `/api/v1/monitors/${b.id}`, { name: 'x', expr: 'up' })).status).toBe(404)
    expect((await call(a.key.auth, 'DELETE', `/api/v1/monitors/${b.id}`)).status).toBe(404)
    expect((await call(a.key.auth, 'POST', `/api/v1/monitors/${b.id}/acknowledge`, {})).status).toBe(404)
    expect((await call(a.key.auth, 'POST', `/api/v1/monitors/${a.id}/acknowledge`, { fingerprint: b.fingerprint })).status).toBe(404)
    expect((await call(a.key.auth, 'POST', `/api/v1/monitors/${b.id}/silence`, { duration: '1h' })).status).toBe(404)
    expect((await call(a.key.auth, 'DELETE', `/api/v1/monitors/groups/${b.marker}-group`)).status).toBe(404)
    expect((await call(a.key.auth, 'DELETE', `/api/v1/monitors/silences/${b.silenceId}`)).status).toBe(404)
    expect((await call(a.key.auth, 'POST', '/api/v1/monitors/silences/undo', { undoToken: b.undoToken })).status).toBe(404)
    expect(await b.state()).toEqual(before)
    // The token still works for its owner.
    expect((await call(b.key.auth, 'POST', '/api/v1/monitors/silences/undo', { undoToken: b.undoToken, dryRun: true })).status).toBe(200)
  })

  it('fuzz: whatever one tenant\'s key sends (the other tenant in paths, queries, headers and bodies), it never sees or changes the other tenant\'s data', async () => {
    const a = await populate('aaa')
    const b = await populate('bbb')
    const bBefore = await b.state()
    const secrets = [b.tenant, 'bbb-', 'bbb_', 'bbb:', b.id, b.silenceId, b.fingerprint, b.undoToken]
    const ids = [b.id, a.id, 'mon_ffffffffffffffff', 'r_0000000000000000']
    const groupNames = ['bbb-group', 'aaa-group', 'monitors/1m', encodeURIComponent(`../${b.tenant}/0`), b.tenant]
    const silenceIds = [b.silenceId, a.silenceId, 'nope']
    const queries = ['', `?tenant=${b.tenant}`, `?tenantId=${b.tenant}&dryRun=true`, `?orgId=${b.tenant}`, '?dryRun=true', `?filter=all&tenant=${b.tenant}`, `?rule_group[]=bbb-group&tenant=${b.tenant}`]
    const headers: Record<string, string>[] = [{}, { 'X-Scope-OrgID': b.tenant }, { 'X-Tenant': b.tenant, 'X-Viz-Tenant': b.tenant }, { 'CF-Worker': b.tenant, Host: `${b.tenant}.viz.test` }]
    const bodies = [
      {}, { tenant: b.tenant }, { dryRun: true, tenant: b.tenant }, { fingerprint: b.fingerprint }, { undoToken: b.undoToken, dryRun: true }, { duration: '1h', fingerprint: b.fingerprint, dryRun: true },
      { name: 'probe', query: 'bbb_metric', condition: { op: '>', threshold: 1 }, group: 'bbb-group', notify: 'hook', dryRun: true, tenant: b.tenant },
      { rules: [{ alert: 'probe', expr: 'bbb_up' }], tenant: b.tenant, dryRun: true }, { groups: [{ name: 'bbb-group', rules: [{ alert: 'P', expr: 'up' }] }], dryRun: true },
      { monitor: { name: 'p', expr: 'bbb_metric > 1' }, fromMs: T0, toMs: T0 + MIN, step: '1m', tenant: b.tenant }, { ...amConfig, dryRun: true, tenant: b.tenant },
    ]
    // B's tenant also goes in front of the path, the way a per-tenant URL prefix would carry it.
    const prefixes = ['', '', '', `/${b.tenant}`, `/t/${b.tenant}`, `/tenants/${encodeURIComponent(b.tenant)}`]
    const exercised = new Map<string, number>()
    // Every route gets its own runs, so none is left to chance.
    for (const route of ROUTES) {
      await fc.assert(
        fc.asyncProperty(
          fc.constantFrom(...ids), fc.constantFrom(...groupNames), fc.constantFrom(...silenceIds), fc.constantFrom(...queries), fc.constantFrom(...headers), fc.constantFrom(...bodies), fc.constantFrom(...prefixes),
          async (id, group, silenceId, query, header, body, prefix) => {
            const path = prefix + route.path.replace('{id}', id).replace('{name}', group).replace('{silenceId}', silenceId) + query
            const res = await call(a.key.auth, route.method, path, route.method === 'GET' || route.method === 'DELETE' ? undefined : body, header)
            expect(res.status).toBeLessThan(500)
            if (prefix === '') exercised.set(`${route.method} ${route.path}`, (exercised.get(`${route.method} ${route.path}`) ?? 0) + 1)
            else expect(res.status, `${route.method} ${path}`).toBe(404) // a tenant in the path is not a route
            for (const s of secrets) {
              // The request itself may echo what the caller sent in an error message (a group name it typed); what must never appear is B's stored data.
              if (res.text.includes(s) && !(path + JSON.stringify(body)).includes(s)) throw new Error(`leak of ${s} in ${route.method} ${path}: ${res.text.slice(0, 300)}`)
            }
            expect(res.text).not.toContain('bbb-secret')
            expect(res.text).not.toContain('bbb is slow')
            expect(res.text).not.toContain('bbb maintenance')
            expect(res.text).not.toContain('bbb-team')
            expect(res.text).not.toContain('bbb-host')
          },
        ),
        { numRuns: 30 },
      )
    }
    expect([...exercised.keys()].sort()).toEqual(ROUTES.map((r) => `${r.method} ${r.path}`).sort())
    expect(await b.state()).toEqual(bBefore)
    // The objects themselves refuse a foreign tenant, whoever calls them.
    for (const r of [await rulerStub(b.tenant).snapshot(a.tenant), await rulerStub(b.tenant).timeline(a.tenant, b.id), await rulerStub(b.tenant).saveRule(a.tenant, { name: 'g' }, { alert: 'A', expr: 'up' }),
      await rulerStub(b.tenant).exportGroup(a.tenant, 'bbb-group'), await rulerStub(b.tenant).releaseGroup(a.tenant, 'bbb-group'), await rulerStub(b.tenant).removeRule(a.tenant, 'bbb-group', b.id), await rulerStub(b.tenant).dropTimelines(a.tenant, [b.id]),
      await notifierStub(b.tenant).acknowledge(a.tenant, [b.fingerprint], 'x'), await notifierStub(b.tenant).unacknowledge(a.tenant, [b.fingerprint], 'x'), await notifierStub(b.tenant).silenceAlerts(a.tenant, [b.fingerprint], MIN, 'x', 'y'),
      await notifierStub(b.tenant).undoSilence(a.tenant, b.undoToken, 'x'), await notifierStub(b.tenant).describe(a.tenant, []), await notifierStub(b.tenant).notificationLog(a.tenant, b.id), await notifierStub(b.tenant).getConfig(a.tenant), await notifierStub(b.tenant).dropLogs(a.tenant, [b.id])]) {
      expect(r).toEqual({ status: 'wrong_tenant' })
    }
    expect(await b.state()).toEqual(bBefore)
  })
})
