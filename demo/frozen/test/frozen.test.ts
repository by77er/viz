/**
 * The frozen demo's Worker (D97), in the Workers runtime, over the real snapshot and recording.
 */
import { env, exports } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import worker, { frozenOf, type Env } from '../src/worker'
import { api, canonical, LANDING, NOTICE } from '../src/api'
import tokens from '../../../design-system/project/tokens.json'
import recording from '../recording/recording.json'
import live from '../recording/live-queries.json'

const BASE = 'https://demo.test'
const T = Date.parse('2026-12-09T20:28:00Z')
const testEnv = env as unknown as Env
const get = (path: string, init?: RequestInit) => exports.default.fetch(new Request(`${BASE}${path}`, init))
const q = encodeURIComponent

describe('the descriptor', () => {
  it('says this is a recording of synthetic data, of when, from when, until when, and where to land', async () => {
    const r = await get('/api/v1/public')
    expect(r.status).toBe(200)
    expect(r.headers.get('Cache-Control')).toBe('no-store')
    expect(await r.json()).toEqual({ readOnly: true, tenant: 'demo', expiresAt: '2026-12-16T00:00:00.000Z', notice: NOTICE, frozenAt: '2026-12-09T20:28:00Z', heldFrom: '2026-12-08T20:28:00Z', landing: LANDING })
    expect(NOTICE).toMatch(/synthetic/)
  })
})

describe('metrics: the engine over the snapshot', () => {
  it('evaluates an instant query with no time at the frozen instant', async () => {
    const r = await get(`/api/v1/query?query=${q('max(checkout_orders_queue_depth)')}`)
    expect(r.status).toBe(200)
    const v = (await r.json()) as { data: { result: { value: [number, string] }[] } }
    expect(v.data.result[0]!.value[0]).toBe(T / 1000)
    // Mid-incident: the order queue is backed up.
    expect(Number(v.data.result[0]!.value[1])).toBeGreaterThan(100)
  })

  it('answers any PromQL over the 24 hours before the instant, and nothing after it', async () => {
    const r = await get(`/api/v1/query_range?query=${q('sum(rate(http_requests_total[5m]))')}&start=${T / 1000 - 86_400 + 300}&end=${T / 1000 + 3600}&step=300`)
    const v = (await r.json()) as { data: { result: { values: [number, string][] }[] } }
    const times = v.data.result[0]!.values.map((x) => x[0] * 1000)
    expect(times[0]).toBe(T - 86_400_000 + 300_000)
    // The last point is the last step whose 5-minute window still holds samples: none after T.
    expect(Math.max(...times)).toBeLessThanOrEqual(T + 300_000)
  })

  it('gives the same answers the running stage gave (live-queries.json, recorded from it after T)', async () => {
    expect(live.length).toBeGreaterThanOrEqual(10)
    for (const one of live) {
      expect(one.status).toBe(200)
      const r = await get(one.path)
      expect(r.status, one.path).toBe(200)
      const mine = (await r.json()) as { status: string; data: unknown }
      expect({ path: one.path, data: mine.data }).toEqual({ path: one.path, data: (one.body as { data: unknown }).data })
    }
  })

  it('lists label names and values, and series', async () => {
    const names = (await (await get('/api/v1/label/__name__/values')).json()) as { data: string[] }
    expect(names.data).toContain('http_requests_total')
    expect(names.data).toContain('checkout_orders_queue_depth')
    const series = await get(`/api/v1/series?match[]=${q('up{service="payments"}')}`)
    expect(((await series.json()) as { data: unknown[] }).data.length).toBe(2)
    const none = await get('/api/v1/series')
    expect(none.status).toBe(400)
  })

  it('refuses bad PromQL as the query API does, not as a fault', async () => {
    const r = await get(`/api/v1/query?query=${q('sum(')}`)
    expect(r.status).toBe(400)
    expect(((await r.json()) as { errorType: string }).errorType).toBe('bad_data')
  })

  it('is limited per address on the engine routes only', async () => {
    const refusing = { ...testEnv, QUERY_RATE: { limit: async () => ({ success: false }) } }
    const r = await worker.fetch(new Request(`${BASE}/api/v1/query?query=up`, { headers: { 'CF-Connecting-IP': '192.0.2.1' } }), refusing)
    expect(r.status).toBe(429)
    expect(r.headers.get('Retry-After')).toBe('60')
    expect(((await r.json()) as { errorType: string }).errorType).toBe('rate_limited')
    // Recorded answers cost no CPU worth limiting.
    expect((await worker.fetch(new Request(`${BASE}/api/v1/monitors?filter=all`), refusing)).status).toBe(200)
  })
})

describe('the recording', () => {
  it('holds every request under the key the Worker looks it up by', () => {
    for (const key of Object.keys(recording.answers)) {
      const [method, rest] = [key.slice(0, key.indexOf(' ')), key.slice(key.indexOf(' ') + 1)]
      expect(canonical(method, new URL(rest, BASE))).toBe(key)
    }
  })

  it('holds no key and no failed answer', () => {
    expect(JSON.stringify(recording)).not.toMatch(/viz_[A-Za-z0-9]{16}_[A-Za-z0-9]{40}/)
    for (const a of Object.values(recording.answers)) expect(a.status).toBe(200)
  })

  it('names no key in what a monitor page shows: its history says who by name (review M3)', () => {
    const monitors = Object.entries(recording.answers).filter(([k]) => k.startsWith('GET /api/v1/monitors'))
    expect(monitors.length).toBeGreaterThan(3)
    for (const [, a] of monitors) expect(a.body).not.toMatch(/key:/)
    expect(monitors.some(([, a]) => a.body.includes('"by":"demo seed"'))).toBe(true)
  })

  it('has a monitor firing at the instant', async () => {
    const r = (await (await get('/api/v1/monitors?filter=all')).json()) as { monitors: { state: string }[] }
    expect(r.monitors.some((m) => m.state === 'firing')).toBe(true)
  })

  it('filters the dashboards as control does', async () => {
    const ids = async (path: string) => ((await (await get(path)).json()) as { items: { id: string }[] }).items.map((d) => d.id)
    expect(await ids('/api/v1/control/dashboards')).toEqual(['service_drilldown', 'shop_infrastructure', 'shop_overview'])
    expect(await ids('/api/v1/control/dashboards?tag=on-call')).toEqual(['shop_overview'])
    expect(await ids('/api/v1/control/dashboards?q=INFRA')).toEqual(['shop_infrastructure'])
    expect(await ids('/api/v1/control/dashboards?q=nothing-like-this')).toEqual([])
    expect((await get('/api/v1/control/dashboards/shop_overview')).status).toBe(200)
  })

  it('filters the rules as the ruler does', async () => {
    const all = (await (await get('/api/v1/rules')).json()) as { data: { groups: { name: string; rules: { name: string }[] }[] } }
    const g = all.data.groups[0]!
    const r = g.rules[0]!
    const one = (await (await get(`/api/v1/rules?type=alert&rule_group[]=${q(g.name)}&rule_name[]=${q(r.name)}`)).json()) as typeof all
    expect(one.data.groups.map((x) => x.rules.map((y) => y.name))).toEqual([[r.name]])
    expect(((await (await get('/api/v1/rules?type=record')).json()) as typeof all).data.groups).toEqual([])
    expect((await get('/api/v1/rules?type=nonsense')).status).toBe(400)
  })

  it('answers a trace and its logs as recorded', async () => {
    const searches = Object.keys(recording.answers).filter((k) => k.startsWith('GET /api/search?'))
    expect(searches.length).toBeGreaterThan(0)
    // A client may send the parameters in any order: the same request is the same answer.
    const u = new URL(searches[0]!.slice(4), BASE)
    const reversed = new URLSearchParams([...u.searchParams].reverse())
    expect([...reversed.keys()]).not.toEqual([...u.searchParams.keys()])
    const s = await get(`${u.pathname}?${reversed}`)
    expect(s.status).toBe(200)
    expect(await s.text()).toBe(recording.answers[searches[0] as keyof typeof recording.answers]!.body)
    const traces = Object.keys(recording.answers).filter((k) => k.startsWith('GET /api/traces/'))
    expect(traces.length).toBeGreaterThan(0)
    const r = await get(traces[0]!.slice(4))
    expect(r.status).toBe(200)
    const logs = Object.keys(recording.answers).filter((k) => k.startsWith('GET /loki/api/v1/query_range?'))
    expect(logs.length).toBeGreaterThan(0)
  })
})

describe('what a recording cannot answer', () => {
  it('says "not in this recording" for a read it did not capture, as 404 not_recorded', async () => {
    for (const path of ['/api/v1/control/whoami', '/api/search?q=%7B%7D', '/api/v1/monitors/mon_not_there', '/loki/api/v1/labels', '/api/v1/no-such-path']) {
      const r = await get(path)
      expect(r.status, path).toBe(404)
      const v = (await r.json()) as { status: string; errorType: string; error: string }
      expect(v.errorType, path).toBe('not_recorded')
      expect(v.error).toMatch(/^Not in this recording/)
    }
  })

  it('refuses every write as read_only (405), whatever the path', async () => {
    for (const [method, path] of [['POST', '/api/v1/control/dashboards'], ['DELETE', '/api/v1/monitors/x'], ['POST', '/api/v1/monitors/x/acknowledge'], ['PUT', '/api/v1/rules'], ['POST', '/api/v1/write'], ['POST', '/loki/api/v1/push']] as const) {
      const r = await get(path, { method, body: '{}' })
      expect(r.status, path).toBe(405)
      expect(((await r.json()) as { errorType: string }).errorType).toBe('read_only')
    }
    // The engine's routes take a form POST, as the query API does; anything else is refused there.
    expect((await get('/api/v1/query', { method: 'POST', body: 'query=up', headers: { 'Content-Type': 'application/x-www-form-urlencoded' } })).status).toBe(200)
    expect((await get('/api/v1/label/job/values', { method: 'POST' })).status).toBe(405)
  })

  it('ends: after the expiry every path is 410 recording_ended', async () => {
    const ended = { ...testEnv, EXPIRES_AT: '2026-12-01T00:00:00Z' }
    for (const path of ['/api/v1/public', '/api/v1/query?query=up', '/api/v1/monitors?filter=all', '/', '/explore', '/assets/app-test.js', '/nowhere']) {
      const r = await worker.fetch(new Request(`${BASE}${path}`), ended)
      expect(r.status, path).toBe(410)
      expect(r.headers.get('X-Viz-Error'), path).toBe('recording_ended')
      // The API's paths keep their JSON envelope; everything else is the ended page.
      expect(r.headers.get('Content-Type'), path).toMatch(path.startsWith('/api/') ? /^application\/json/ : /^text\/html/)
    }
    const r = await api(frozenOf(testEnv), new Request(`${BASE}/api/v1/query?query=up`), Date.parse('2026-12-16T00:00:00Z'))
    expect(r.status).toBe(410)
    expect(((await r.json()) as { errorType: string }).errorType).toBe('recording_ended')
    // One millisecond before, it still answers.
    expect((await api(frozenOf(testEnv), new Request(`${BASE}/api/v1/query?query=up`), Date.parse('2026-12-16T00:00:00Z') - 1)).status).toBe(200)
  })

  it('ends with a page a phone can read: its width, the system sans at body size, the tokens in both themes (review 2 B1)', async () => {
    const ended = { ...testEnv, EXPIRES_AT: '2026-12-01T00:00:00Z' }
    const r = await worker.fetch(new Request(`${BASE}/dashboards?id=shop_overview`), ended)
    const html = await r.text()
    expect(r.headers.get('Content-Security-Policy')).toMatch(/default-src 'none'/)
    expect(r.headers.get('Content-Security-Policy')).not.toMatch(/script-src/)
    expect(html).toMatch(/^<!doctype html>/)
    expect(html).toContain('<meta name="viewport" content="width=device-width, initial-scale=1">')
    // The sentence, with the date in the app's style.
    expect(html).toContain('A recording of the synthetic demo shop, shown until 1 Dec 2026, 00:00 UTC. Nothing is served here any more.')
    // Every value is the design system's: the sans and the body style, ground and ink in each theme.
    const body = tokens.type.groups.flatMap((g) => g.styles).find((x) => x.name === 'body')!
    const colour = (n: string) => tokens.color.tokens.find((x) => x.name === n)!.value as { light: string; dark: string }
    expect(html).toContain(`font-family:${tokens.type.families.sans}`)
    expect(html).toContain(`font-size:${body.fontSize};line-height:${body.lineHeight}`)
    const [light, dark] = html.split('@media (prefers-color-scheme:dark)')
    for (const n of ['ground', 'ink']) {
      expect(light, n).toContain(`--${n}:${colour(n).light}`)
      expect(dark, n).toContain(`--${n}:${colour(n).dark}`)
    }
    expect(html).toContain('background:var(--ground);color:var(--ink)')
    // The shell's gutter: space-6, and space-4 below breakpoint-narrow (review 3 N3-3); the title does not repeat in the sentence (N3-2).
    const space = (n: string) => tokens.spacing.tokens.find((x) => x.name === n)!.value
    const narrow = parseFloat(tokens.breakpoint.tokens.find((x) => x.name === 'breakpoint-narrow')!.value) - 1
    expect(html).toContain(`padding:${space('space-8')} ${space('space-6')}`)
    expect(html).toContain(`@media (max-width:${narrow}px){main{padding-inline:${space('space-4')}}}`)
    expect(html.match(/This demo/g)?.length).toBe(2) // the title and the document's title, not the sentence
    // Its font is the one file still served after the end, and only after it.
    const font = await worker.fetch(new Request(`${BASE}/ended/sans.woff2`), ended)
    expect(font.status).toBe(200)
    expect(font.headers.get('Content-Type')).toBe('font/woff2')
    expect(html).toContain('url(/ended/sans.woff2)')
    expect((await get('/ended/sans.woff2')).status).toBe(404)
    // HEAD: the status and headers, no body.
    const head = await worker.fetch(new Request(`${BASE}/`, { method: 'HEAD' }), ended)
    expect(head.status).toBe(410)
    expect(await head.text()).toBe('')
  })

  it('refuses a configuration whose instant is not the recording\'s and the snapshot\'s', () => {
    expect(() => frozenOf({ ...testEnv, FROZEN_AT: '2026-12-09T20:29:00Z' })).toThrow(/not the instant/)
    expect(() => frozenOf({ ...testEnv, EXPIRES_AT: 'never' })).toThrow(/not a time/)
  })
})

describe('the files', () => {
  it('serves the documents by app/serve.json, and nothing else', async () => {
    for (const path of ['/', '/explore', '/dashboards', '/monitors', '/help', '/settings']) {
      const r = await get(path)
      expect(r.status, path).toBe(200)
      expect(r.headers.get('Content-Security-Policy')).toMatch(/default-src 'none'/)
      expect(r.headers.get('X-Robots-Tag')).toMatch(/noindex/)
    }
    expect((await get('/assets/app-test.js')).headers.get('Content-Type')).toMatch(/javascript/)
    expect((await get('/index.html')).status).toBe(404)
    expect((await get('/assets/../index.html')).status).toBe(404)
    expect((await get('/explore', { method: 'POST' })).status).toBe(405)
  })
})
