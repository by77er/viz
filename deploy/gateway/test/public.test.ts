// Public read mode (D93; src/public.ts, contracts/public.ts). What must hold: while the mode is
// off nothing changes; while it is on, ONLY an anonymous request to an allowlisted read gets the
// public key, after the per-IP limit and the deployment's budget, and the key is never in an
// answer the gateway itself writes.
import { env, exports } from 'cloudflare:workers'
import { evictDurableObject, runInDurableObject } from 'cloudflare:test'
import { beforeEach, describe, expect, it } from 'vitest'
import { PUBLIC_READ_ROUTES, PUBLIC_READ_SCOPES, PUBLIC_PATH, type PublicSession } from '../../../contracts/public'
import { type Env, handle } from '../src/index'
import { DEFAULT_TOTAL, LEASE, NOTICE, activeMode, onPublicAllowlist, publicConfig, resetLease } from '../src/public'

const BASE = 'https://viz.bitcru.sh'
// A dummy of a viz key's shape (never a real one).
const KEY = 'viz_publictest_readonlydummykey'
const EXPIRES = '2026-12-16T00:00:00Z'
const T0 = Date.parse('2026-12-10T12:00:00Z')

interface Echo {
  backend: string
  method: string
  headers: Record<string, string>
}

const allow = { limit: async () => ({ success: true }) }
const deny = { limit: async () => ({ success: false }) }
let minuteSeq = 0

/** The test Worker's env with the mode on (each test gets a minute of its own, so budgets do not mix). */
function on(over: Partial<Env> = {}, cfg: Record<string, unknown> = {}): Env {
  return {
    ...(env as unknown as Env),
    VIZ_PUBLIC_READ: JSON.stringify({ tenant: 'demo', expiresAt: EXPIRES, perMinute: 1000, ...cfg }),
    VIZ_PUBLIC_READ_KEY: KEY,
    PUBLIC_RATE: allow,
    ...over,
  }
}
const nextNow = () => T0 + ++minuteSeq * 60_000 + 1_000

async function send(e: Env, method: string, path: string, init: RequestInit = {}, now = nextNow()) {
  const res = await handle(new Request(`${BASE}${path}`, { method, ...init, headers: { 'CF-Connecting-IP': '203.0.113.7', ...(init.headers as Record<string, string> | undefined) } }), e, now)
  const text = await res.text()
  return { res, text, echo: res.headers.get('x-fake-backend') && text.startsWith('{') ? (JSON.parse(text) as Echo) : null }
}

beforeEach(() => resetLease())

describe('off: nothing changes', () => {
  it('without VIZ_PUBLIC_READ, an anonymous read reaches its backend without any Authorization, and /api/v1/public is the plain 404', async () => {
    const r = await send(env as unknown as Env, 'GET', '/api/v1/query?query=up')
    expect(r.echo?.backend).toBe('query')
    expect(r.echo?.headers.authorization).toBeUndefined()
    expect(r.res.headers.get('x-viz-public')).toBeNull()
    const p = await exports.default.fetch(new Request(`${BASE}${PUBLIC_PATH}`))
    const unknown = await exports.default.fetch(new Request(`${BASE}/api/v1/no-such-path`))
    expect(p.status).toBe(404)
    expect(await p.text()).toBe(await unknown.text())
  })

  const offCases: [string, Partial<Env>, Record<string, unknown>, number?][] = [
    ['expired (now at the expiry)', {}, {}, Date.parse(EXPIRES)],
    ['expired (after it)', {}, {}, Date.parse(EXPIRES) + 1],
    ['no key secret (the kill switch)', { VIZ_PUBLIC_READ_KEY: undefined }, {}],
    ['a key secret that is not a viz key', { VIZ_PUBLIC_READ_KEY: 'Bearer x y' }, {}],
    ['no per-IP limiter bound', { PUBLIC_RATE: undefined }, {}],
    ['no budget object bound', { PUBLIC_BUDGET: undefined }, {}],
    ['VIZ_PUBLIC_READ without a tenant', {}, { tenant: undefined }],
    ['VIZ_PUBLIC_READ with an unreadable expiry', {}, { expiresAt: 'soon' }],
    ['VIZ_PUBLIC_READ with a budget above the ceiling', {}, { perMinute: 6001 }],
    ['VIZ_PUBLIC_READ with a budget of zero', {}, { perMinute: 0 }],
    ['VIZ_PUBLIC_READ with a lifetime total of zero', {}, { total: 0 }],
    ['VIZ_PUBLIC_READ with a lifetime total that is not an integer', {}, { total: 1.5 }],
  ]
  for (const [name, over, cfg, now] of offCases) {
    it(`off when ${name}`, async () => {
      const e = on(over, cfg)
      const r = await send(e, 'GET', '/api/v1/query?query=up', {}, now ?? nextNow())
      expect(r.echo?.headers.authorization).toBeUndefined()
      const p = await send(e, 'GET', PUBLIC_PATH, {}, now ?? nextNow())
      expect(p.res.status).toBe(404)
    })
  }

  it('VIZ_PUBLIC_READ that is not JSON is off', () => {
    expect(publicConfig('{')).toBeNull()
    expect(publicConfig('"x"')).toBeNull()
    expect(activeMode({ ...on(), VIZ_PUBLIC_READ: 'true' }, T0)).toBeNull()
    expect(publicConfig(JSON.stringify({ tenant: 'demo', expiresAt: EXPIRES }))?.total).toBe(DEFAULT_TOTAL)
  })
})

describe('on: the session document', () => {
  it('GET /api/v1/public describes the public session and carries no key', async () => {
    const r = await send(on(), 'GET', PUBLIC_PATH)
    expect(r.res.status).toBe(200)
    const s = JSON.parse(r.text) as PublicSession
    expect(s).toEqual({ readOnly: true, tenant: 'demo', expiresAt: '2026-12-16T00:00:00.000Z', notice: NOTICE })
    expect(r.text).not.toContain(KEY)
    expect([...r.res.headers].some(([, v]) => v.includes(KEY))).toBe(false)
  })
  it('HEAD answers without a body; any other method is 405', async () => {
    const h = await send(on(), 'HEAD', PUBLIC_PATH)
    expect(h.res.status).toBe(200)
    expect(h.text).toBe('')
    const p = await send(on(), 'POST', PUBLIC_PATH, { body: '{}' })
    expect(p.res.status).toBe(405)
  })
})

describe('on: what gets the key', () => {
  it('an anonymous GET on the allowlist reaches its backend with the public key, marked x-viz-public', async () => {
    for (const [path, backend] of [
      ['/api/v1/query?query=up', 'query'],
      ['/api/v1/query_range?query=up&start=1&end=2&step=1', 'query'],
      ['/api/v1/labels', 'query'],
      ['/api/v1/label/service/values', 'query'],
      ['/api/v1/series?match[]=up', 'query'],
      ['/api/v1/metadata', 'query'],
      ['/api/traces/0123456789abcdef0123456789abcdef', 'query'],
      ['/api/search?q=%7B%7D', 'query'],
      ['/loki/api/v1/query_range?query=%7Ba%3D%22b%22%7D', 'query'],
      ['/api/v1/control/whoami', 'control'],
      ['/api/v1/control/dashboards', 'control'],
      ['/api/v1/control/dashboards/shop_overview', 'control'],
      ['/api/v1/monitors', 'ruler'],
      ['/api/v1/monitors/mon_0123456789abcdef', 'ruler'],
      ['/api/v1/alerts', 'ruler'],
      ['/api/v1/rules', 'ruler'],
    ] as const) {
      const r = await send(on(), 'GET', path)
      expect(r.echo?.backend, path).toBe(backend)
      expect(r.echo?.headers.authorization, path).toBe(`Bearer ${KEY}`)
      expect(r.res.headers.get('x-viz-public'), path).toBe('read')
    }
  })

  it('a PromQL query as a form POST gets the key, with its body intact', async () => {
    const r = await send(on(), 'POST', '/api/v1/query_range', { body: 'query=up&start=1&end=2&step=1', headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=utf-8' } })
    expect(r.echo?.headers.authorization).toBe(`Bearer ${KEY}`)
    expect(r.echo?.method).toBe('POST')
    expect((r.echo as unknown as { bodyBytes: number }).bodyBytes).toBe(29)
  })

  const never: [string, string, RequestInit?][] = [
    // writes, of every signal
    ['POST', '/api/v1/write', { body: 'x', headers: { 'Content-Type': 'application/x-www-form-urlencoded' } }],
    ['POST', '/api/v1/push', { body: 'x' }],
    ['POST', '/v1/metrics', { body: 'x' }],
    ['POST', '/v1/traces', { body: '{}', headers: { 'Content-Type': 'application/json' } }],
    ['POST', '/v1/logs', { body: '{}' }],
    ['POST', '/loki/api/v1/push', { body: '{}' }],
    // a query POST that is not a form (the gateway does not read bodies to decide)
    ['POST', '/api/v1/query', { body: '{"query":"up"}', headers: { 'Content-Type': 'application/json' } }],
    ['POST', '/api/v1/query', { body: 'query=up' }],
    // the agent surface and OAuth
    ['POST', '/mcp', { body: '{}' }],
    ['GET', '/mcp'],
    ['GET', '/api/v1/agent'],
    ['POST', '/api/v1/agent/tools/validate_query', { body: '{}' }],
    ['POST', '/oauth/token', { body: 'grant_type=x', headers: { 'Content-Type': 'application/x-www-form-urlencoded' } }],
    ['POST', '/oauth/register', { body: '{}' }],
    ['GET', '/oauth/authorize'],
    ['GET', '/.well-known/oauth-authorization-server'],
    // control: writes, and reads that are not the app's public views
    ['PUT', '/api/v1/control/dashboards/shop_overview', { body: '{}' }],
    ['PATCH', '/api/v1/control/dashboards/shop_overview', { body: '{}' }],
    ['POST', '/api/v1/control/dashboards', { body: '{}' }],
    ['DELETE', '/api/v1/control/dashboards/shop_overview'],
    ['GET', '/api/v1/control/keys'],
    ['POST', '/api/v1/control/keys', { body: '{}' }],
    ['GET', '/api/v1/control/settings'],
    ['GET', '/api/v1/control/limits'],
    ['GET', '/api/v1/control/usage'],
    ['GET', '/api/v1/control'],
    ['GET', '/api/v1/control/openapi.json'],
    ['GET', '/api/v1/control/dashboards/shop_overview/x/y'],
    // ruler: writes and the reserved names under /monitors/
    ['POST', '/api/v1/monitors', { body: '{}' }],
    ['PUT', '/api/v1/monitors/mon_0123456789abcdef', { body: '{}' }],
    ['DELETE', '/api/v1/monitors/mon_0123456789abcdef'],
    ['POST', '/api/v1/monitors/mon_0123456789abcdef/acknowledge', { body: '{}' }],
    ['GET', '/api/v1/monitors/mon_0123456789abcdef/acknowledge'],
    ['GET', '/api/v1/monitors/backtest'],
    ['POST', '/api/v1/monitors/backtest', { body: 'x', headers: { 'Content-Type': 'application/x-www-form-urlencoded' } }],
    ['GET', '/api/v1/monitors/notifier'],
    ['GET', '/api/v1/monitors/silences'],
    ['GET', '/api/v1/monitors/groups'],
    ['GET', '/api/v1/monitors/rulefile'],
    ['GET', '/api/v1/monitors/detectors'],
    // query paths not on the list, and look-alikes of listed ones
    ['GET', '/api/v1/plan?query=up'],
    ['GET', '/api/v1/status/config'],
    ['GET', '/api/v1/queryx'],
    ['GET', '/api/v1/query/x'],
    ['GET', '/api/v1/label/a/values/x'],
    ['DELETE', '/api/v1/query'],
    ['PUT', '/api/v1/query', { body: 'query=up', headers: { 'Content-Type': 'application/x-www-form-urlencoded' } }],
  ]
  for (const [method, path, init] of never) {
    it(`anonymous ${method} ${path} is passed on without a key`, async () => {
      const r = await send(on(), method, path, init)
      expect(r.res.headers.get('x-viz-public')).toBeNull()
      if (r.echo) expect(r.echo.headers.authorization).toBeUndefined()
      expect(r.text).not.toContain(KEY)
    })
  }

  it('bootstrap is never given the key (the gateway answers it itself)', async () => {
    const r = await send(on(), 'POST', '/api/v1/bootstrap', { body: '' })
    expect(r.echo).toBeNull()
    expect(r.text).not.toContain(KEY)
  })

  it('a request that brings its own Authorization is passed on exactly as it came, on any path', async () => {
    for (const auth of ['Bearer viz_other_ownkey', 'Basic dXNlcjpwYXNz', '']) {
      for (const [method, path] of [['GET', '/api/v1/query?query=up'], ['GET', '/api/v1/monitors'], ['POST', '/api/v1/write']] as const) {
        const r = await send(on(), method, path, { headers: { Authorization: auth }, ...(method === 'POST' ? { body: 'x' } : {}) })
        // (workerd drops an empty header on the way to the backend: what matters is that none was added)
        expect(r.echo?.headers.authorization ?? '', `${method} ${path} ${auth}`).toBe(auth)
        expect(r.res.headers.get('x-viz-public')).toBeNull()
      }
    }
  })

  it('every route of the contract is one the mode allows, and the contract asks for read scopes only', () => {
    for (const r of PUBLIC_READ_ROUTES) expect(onPublicAllowlist(r.method, r.path.replaceAll('{}', 'x1')), `${r.method} ${r.path}`).toBe(true)
    expect([...PUBLIC_READ_SCOPES].sort()).toEqual(['dashboards:read', 'monitors:read', 'read'])
    expect(PUBLIC_READ_ROUTES.every((r) => r.method === 'GET' || r.method === 'POST')).toBe(true)
    expect(PUBLIC_READ_ROUTES.filter((r) => r.method === 'POST').map((r) => r.path).sort()).toEqual(['/api/v1/labels', '/api/v1/query', '/api/v1/query_range', '/api/v1/series'])
  })
})

describe('on: cost bounds', () => {
  it('the per-IP limit refuses with 429 and Retry-After, and nothing reaches a backend', async () => {
    const r = await send(on({ PUBLIC_RATE: deny }), 'GET', '/api/v1/query?query=up')
    expect(r.res.status).toBe(429)
    expect(r.res.headers.get('Retry-After')).toBe('60')
    expect(r.echo).toBeNull()
    expect(r.text).not.toContain(KEY)
  })

  it('the limiter is asked with the client address as its key', async () => {
    const keys: string[] = []
    const e = on({ PUBLIC_RATE: { limit: async ({ key }) => (keys.push(key), { success: true }) } })
    await send(e, 'GET', '/api/v1/labels', { headers: { 'CF-Connecting-IP': '198.51.100.9' } })
    expect(keys).toEqual(['198.51.100.9'])
  })

  it('a limiter that throws refuses (fail closed)', async () => {
    const r = await send(on({ PUBLIC_RATE: { limit: async () => Promise.reject(new Error('down')) } }), 'GET', '/api/v1/labels')
    expect(r.res.status).toBe(429)
  })

  it('the real Rate Limiting binding (limit 3 a minute here) refuses the fourth request of one address', async () => {
    const e = on({ PUBLIC_RATE: env.PUBLIC_RATE })
    const statuses: number[] = []
    for (let i = 0; i < 5; i++) statuses.push((await send(e, 'GET', '/api/v1/labels', { headers: { 'CF-Connecting-IP': '192.0.2.77' } })).res.status)
    expect(statuses.slice(0, 3)).toEqual([200, 200, 200])
    expect(statuses.slice(3)).toEqual([429, 429])
    // Another address still has its own allowance.
    expect((await send(e, 'GET', '/api/v1/labels', { headers: { 'CF-Connecting-IP': '192.0.2.78' } })).res.status).toBe(200)
  })

  it('the deployment-wide budget grants perMinute requests a minute, then 429 until the next minute', async () => {
    const e = on({}, { perMinute: LEASE + 5 })
    const now = nextNow()
    const statuses: number[] = []
    for (let i = 0; i < LEASE + 7; i++) statuses.push((await send(e, 'GET', '/api/v1/labels', {}, now)).res.status)
    expect(statuses.filter((s) => s === 200).length).toBe(LEASE + 5)
    expect(statuses.slice(LEASE + 5)).toEqual([429, 429])
    // Another isolate (no lease) in the same minute: the budget, not the lease, holds.
    resetLease()
    const refused = await send(e, 'GET', '/api/v1/labels', {}, now)
    expect(refused.res.status).toBe(429)
    expect(Number(refused.res.headers.get('Retry-After'))).toBe(59)
    expect(refused.echo).toBeNull()
    resetLease()
    expect((await send(e, 'GET', '/api/v1/labels', {}, now + 60_000)).res.status).toBe(200)
  })

  it('a lease is for its minute only: what is left of it is not spent in the next', async () => {
    const e = on({}, { perMinute: 25 })
    const now = nextNow()
    expect((await send(e, 'GET', '/api/v1/labels', {}, now)).res.status).toBe(200)
    expect((await send(e, 'GET', '/api/v1/labels', {}, now + 60_000)).res.status).toBe(200)
    const stub = env.PUBLIC_BUDGET.get(env.PUBLIC_BUDGET.idFromName('budget'))
    const minute = Math.floor((now + 60_000) / 60_000)
    expect(await stub.grantedIn(minute)).toBe(LEASE)
  })

  it('the lifetime total: once spent, every minute after is refused, across evictions', async () => {
    const stub = env.PUBLIC_BUDGET.get(env.PUBLIC_BUDGET.newUniqueId())
    expect(await stub.grant(10, 20, 1000, 30)).toBe(20)
    expect(await stub.grant(11, 20, 1000, 30)).toBe(10)
    await evictDurableObject(stub)
    expect(await stub.grant(12, 20, 1000, 30)).toBe(0)
    expect(await stub.grant(500, 1, 1000, 30)).toBe(0)
    expect(await stub.spentInAll()).toBe(30)
  })

  it('through the gateway: the lifetime total refuses with 429 once spent', async () => {
    // The deployment's one budget object has spent what earlier tests took; a total at that plus 3 leaves 3.
    const budget = env.PUBLIC_BUDGET.get(env.PUBLIC_BUDGET.idFromName('budget'))
    const spent = await budget.spentInAll()
    const e = on({}, { total: spent + 3 })
    // One minute: the first ask leases the 3 that are left, the next two spend the lease, then nothing is granted.
    const now = nextNow()
    const statuses: number[] = []
    for (let i = 0; i < 5; i++) statuses.push((await send(e, 'GET', '/api/v1/labels', {}, now)).res.status)
    expect(statuses).toEqual([200, 200, 200, 429, 429])
    // A later minute grants nothing either: the total is for the deployment's life, not per minute.
    resetLease()
    expect((await send(e, 'GET', '/api/v1/labels', {}, nextNow())).res.status).toBe(429)
    expect(await budget.spentInAll()).toBe(spent + 3)
  })

  it('a budget object that cannot be asked refuses (fail closed)', async () => {
    const broken = { idFromName: () => ({}), get: () => ({ grant: async () => Promise.reject(new Error('unreachable')) }) } as unknown as Env['PUBLIC_BUDGET']
    const r = await send(on({ PUBLIC_BUDGET: broken }), 'GET', '/api/v1/labels')
    expect(r.res.status).toBe(429)
  })

  it('the budget is kept in storage: an evicted object never grants a minute twice', async () => {
    const id = env.PUBLIC_BUDGET.newUniqueId()
    const stub = env.PUBLIC_BUDGET.get(id)
    expect(await stub.grant(100, 20, 25, 1000)).toBe(20)
    await evictDurableObject(stub)
    expect(await stub.grant(100, 20, 25, 1000)).toBe(5)
    expect(await stub.grant(100, 20, 25, 1000)).toBe(0)
    expect(await stub.grant(101, 20, 25, 1000)).toBe(20)
    // Old minutes are deleted as it goes; the lifetime total is not.
    await stub.grant(200, 1, 25, 1000)
    expect(await stub.spentInAll()).toBe(46)
    await runInDurableObject(stub, (_o, state) => {
      const rows = state.storage.sql.exec<{ minute: number }>('SELECT minute FROM granted ORDER BY minute').toArray()
      expect(rows.map((r) => r.minute)).toEqual([200])
    })
  })

  it('the budget refuses nonsense asks', async () => {
    const stub = env.PUBLIC_BUDGET.get(env.PUBLIC_BUDGET.newUniqueId())
    expect(await stub.grant(1, 0, 25, 100)).toBe(0)
    expect(await stub.grant(1, 5, 0, 100)).toBe(0)
    expect(await stub.grant(1, 5, 25, 0)).toBe(0)
    expect(await stub.grant(1.5, 5, 25, 100)).toBe(0)
  })
})
