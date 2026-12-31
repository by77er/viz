/**
 * The frozen demo's Worker, in the Workers runtime, over the real snapshot and recording. The instant is the configuration's and
 * the names are the recording's, so a new recording needs no change here.
 */
import { env, exports } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import worker, { frozenOf, type Env } from '../src/worker'
import { api, canonical, LANDING, NOTICE } from '../src/api'
import { parseRecording, RECORDING_META as APP_META } from '../../../app/src/lib/recording'
import { RECORDING_META } from '../../../contracts/public'
import site from '../../../contracts/site.json'
import tokens from '../../../design-system/project/tokens.json'
import recording from '../recording/recording.json'
import live from '../recording/live-queries.json'
import { DASHBOARDS } from '../../src/catalog'
import { EXAMPLES } from '../../src/examples'
import deployed from '../wrangler.jsonc?raw'

const BASE = 'https://demo.test'
const testEnv = env as unknown as Env
const T = Date.parse(testEnv.FROZEN_AT)
const EXPIRES = Date.parse(testEnv.EXPIRES_AT)
const HOUR = 3600_000
/** What the app shows of the recording, from the recording itself. */
const answer = <T>(path: string) => JSON.parse((recording.answers as Record<string, { body: string }>)[`GET ${path}`]!.body) as T
const dashboards = answer<{ items: { id: string; name: string; tags: string[] }[] }>('/api/v1/control/dashboards').items
const monitors = answer<{ monitors: { id: string; name: string; state: string; lastEvaluationMs: number | null }[] }>('/api/v1/monitors?filter=all').monitors
const get = (path: string, init?: RequestInit) => exports.default.fetch(new Request(`${BASE}${path}`, init))
const q = encodeURIComponent

describe('what it says it is', () => {
  it('a recording of a made-up shop: of what, of when, from when, until when, and where to land', async () => {
    const r = await get('/api/v1/public')
    expect(r.status).toBe(200)
    expect(r.headers.get('Cache-Control')).toBe('no-store')
    const iso = (ms: number) => new Date(ms).toISOString().replace('.000Z', 'Z')
    expect(await r.json()).toEqual({ readOnly: true, tenant: 'demo', notice: NOTICE, frozenAt: iso(T), expiresAt: iso(EXPIRES), heldFrom: iso(T - 25 * HOUR), landing: LANDING, examples: EXAMPLES })
    // A visitor learns from the notice alone that the shop is made up and that something is wrong. It is a phrase, for the app to complete.
    expect(NOTICE).toMatch(/made-up shop.*outage/)
    expect(NOTICE).not.toMatch(/[.,]$/)
    expect(NOTICE.length).toBeLessThanOrEqual(40)
    // Where it lands is a dashboard it holds.
    expect(dashboards.map((d) => `/dashboards?id=${d.id}`)).toContain(LANDING)
  })

  it('in every document, where the app reads it: the same descriptor, understood by the app\'s own code', async () => {
    const said = (await (await get('/api/v1/public')).json()) as { notice: string }
    for (const path of ['/', '/explore', '/dashboards', '/monitors', '/help', '/settings']) {
      const html = await (await get(path)).text()
      const content = /<head>[\s\S]*<meta name="viz-recording" content="([^"]*)">[\s\S]*<\/head>/.exec(html)?.[1]
      expect(content, path).toBeDefined()
      const json = content!.replaceAll('&quot;', '"').replaceAll('&lt;', '<').replaceAll('&amp;', '&')
      expect(JSON.parse(json), path).toEqual(said)
      expect(parseRecording(json), path).toEqual({ tenant: 'demo', notice: NOTICE, frozenAt: T, expiresAt: EXPIRES, heldFrom: T - 25 * HOUR, landing: LANDING, examples: EXAMPLES.map((x) => ({ title: x.title, q: x.query })) })
    }
    expect(APP_META).toBe(RECORDING_META)
    // HEAD has the document's headers and no body.
    const head = await get('/dashboards', { method: 'HEAD' })
    expect(head.status).toBe(200)
    expect(await head.text()).toBe('')
  })

  it('and is tested as it is deployed: the same instant, and it ends when the deployed configuration says', async () => {
    const vars = (JSON.parse(deployed.replace(/^\s*\/\/.*$/gm, '')) as { vars: { FROZEN_AT: string; EXPIRES_AT: string; DOCS_ORIGIN: string } }).vars
    expect(vars).toEqual({ FROZEN_AT: testEnv.FROZEN_AT, EXPIRES_AT: vars.EXPIRES_AT, DOCS_ORIGIN: testEnv.DOCS_ORIGIN })
    const end = Date.parse(vars.EXPIRES_AT)
    expect(end).toBeGreaterThan(T)
    const asked = async (now: number) => (await api(frozenOf({ ...testEnv, ...vars }), new Request(`${BASE}/api/v1/query?query=up`), now)).status
    expect(await asked(end - 1)).toBe(200)
    expect(await asked(end)).toBe(410)
  })
})

describe('metrics: the engine over the snapshot', () => {
  it('evaluates an instant query with no time at the frozen instant', async () => {
    const r = await get(`/api/v1/query?query=${q('max(checkout_orders_queue_depth)')}`)
    expect(r.status).toBe(200)
    const v = (await r.json()) as { data: { result: { value: [number, string] }[] } }
    expect(v.data.result[0]!.value[0]).toBe(T / 1000)
    // Mid-incident, at any hour of the day: orders wait, where a quiet minute has fewer than ten.
    expect(Number(v.data.result[0]!.value[1])).toBeGreaterThan(20)
  })

  it('answers any PromQL over the 24 hours before the instant, and nothing after it', async () => {
    const r = await get(`/api/v1/query_range?query=${q('sum(rate(http_requests_total[5m]))')}&start=${T / 1000 - 86_400 + 300}&end=${T / 1000 + 3600}&step=300`)
    const v = (await r.json()) as { data: { result: { values: [number, string][] }[] } }
    const times = v.data.result[0]!.values.map((x) => x[0] * 1000)
    expect(times[0]).toBe(T - 24 * HOUR + 300_000)
    // The last point is the last step whose 5-minute window still holds samples: none after T.
    expect(Math.max(...times)).toBeLessThanOrEqual(T + 300_000)
  })

  it('fills a rate\'s window from the first point of the longest range the app offers', async () => {
    const at = (s: number) => get(`/api/v1/query?query=${q('sum(rate(http_requests_total[5m]))')}&time=${s}`).then(async (r) => Number(((await r.json()) as { data: { result: { value: [number, string] }[] } }).data.result[0]?.value[1]))
    const first = await at(T / 1000 - 86_400)
    expect(first).toBeGreaterThan(0.5 * (await at(T / 1000 - 86_400 + 600)))
  })

  it('gives the same answers the running stage gave (live-queries.json, recorded from it after the instant)', async () => {
    expect(live.length).toBeGreaterThanOrEqual(10)
    for (const one of live) {
      expect(one.status).toBe(200)
      const r = await get(one.path)
      expect(r.status, one.path).toBe(200)
      const mine = (await r.json()) as { status: string; data: unknown }
      expect({ path: one.path, data: mine.data }).toEqual({ path: one.path, data: (one.body as { data: unknown }).data })
    }
  })

  it('has an answer for every query it offers, up to the instant', async () => {
    expect(EXAMPLES.length).toBeGreaterThanOrEqual(3)
    for (const { title, query } of EXAMPLES) {
      const r = await get(`/api/v1/query_range?query=${q(query)}&start=${T / 1000 - 3600}&end=${T / 1000}&step=60`)
      const { data } = (await r.json()) as { data: { result: { values: [number, string][] }[] } }
      expect(data.result.length, title).toBeGreaterThan(0)
      for (const s of data.result) expect(s.values.at(-1)![0], title).toBe(T / 1000)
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

  it('names no key by its id: whoever did something is said by the key\'s name', () => {
    expect(JSON.stringify(recording)).not.toMatch(/key:[A-Za-z0-9]/)
    const history = monitors.map((m) => JSON.stringify(answer(`/api/v1/monitors/${m.id}`))).join()
    expect(history).toMatch(/"by":"shop-ci"/)
  })

  it('shows something happening: a monitor firing, one quiet, and every one evaluated', () => {
    expect(monitors.length).toBe(5)
    expect(monitors.some((m) => m.state === 'firing')).toBe(true)
    expect(monitors.some((m) => m.state === 'ok')).toBe(true)
    for (const m of monitors) expect(m.lastEvaluationMs, m.name).toBeGreaterThan(T - 5 * 60_000)
  })

  it('holds the document of every dashboard and every monitor it lists', async () => {
    expect(dashboards.length).toBeGreaterThan(0)
    for (const d of dashboards) expect(((await (await get(`/api/v1/control/dashboards/${d.id}`)).json()) as { dashboard: { name: string } }).dashboard.name).toBe(d.name)
    for (const m of monitors) expect(((await (await get(`/api/v1/monitors/${m.id}`)).json()) as { monitor: { name: string } }).monitor.name).toBe(m.name)
  })

  it('holds the dashboards as the catalogue has them (`frozen.mjs reword` after a change of words)', () => {
    for (const { owner, spec } of DASHBOARDS) {
      const doc = answer<{ dashboard: Record<string, unknown>; spec: unknown }>(`/api/v1/control/dashboards/${spec.metadata.id}`)
      expect(doc.spec, spec.metadata.id).toEqual(spec)
      const head = { id: spec.metadata.id, name: spec.metadata.title, intent: spec.metadata.intent, tags: spec.metadata.tags, owner, panels: Object.keys(spec.panels).length }
      expect(doc.dashboard).toMatchObject(head)
      expect(dashboards.find((d) => d.id === spec.metadata.id)).toMatchObject(head)
    }
  })

  it('shows one value for a figure on every page that has it, whatever the range', async () => {
    // By the title a visitor reads: the same figure, asked with the window that each page's own step gives `$__rate`.
    const figures = new Map<string, Set<string>>()
    const monitorsBy = new Map(answer<{ monitors: { name: string; query: string }[] }>('/api/v1/monitors?filter=all').monitors.map((m) => [m.name, m.query]))
    for (const { spec } of DASHBOARDS) {
      for (const p of Object.values(spec.panels)) {
        if (p.kind === 'text' || p.queries.length !== 1 || !['Orders a minute', 'Card provider answers', 'Checkouts failing', 'Orders waiting to be charged'].includes(p.title!)) continue
        const seen = figures.get(p.title!) ?? new Set()
        figures.set(p.title!, seen.add(spec.queries![p.queries[0]!]!.expr))
      }
    }
    for (const [title, query] of monitorsBy) if (figures.has(title)) figures.get(title)!.add(query)
    expect([...figures.keys()].sort()).toEqual(['Card provider answers', 'Checkouts failing', 'Orders a minute', 'Orders waiting to be charged'])
    for (const [title, exprs] of figures) {
      expect([...exprs], title).toHaveLength(1)
      expect([...exprs][0], title).not.toContain('$__')
    }
    // The count of waiting orders moves by the minute, and its panels say by how much: true of the ten minutes before the instant.
    const at = async (s: number) => Number(((await (await get(`/api/v1/query?query=${q('max(checkout_orders_queue_depth)')}&time=${s}`)).json()) as { data: { result: { value: [number, string] }[] } }).data.result[0]!.value[1])
    const aMinute = ((await at(T / 1000)) - (await at(T / 1000 - 600))) / 10
    const said = DASHBOARDS.flatMap(({ spec }) => Object.values(spec.panels)).filter((p) => p.title === 'Orders waiting to be charged').map((p) => Number(/about (\d+) more each minute/.exec(p.description ?? '')?.[1]))
    expect(said).toHaveLength(3)
    for (const n of said) expect(Math.abs(n - aMinute)).toBeLessThan(3)
  })

  it('filters the dashboards as control does', async () => {
    const ids = async (path: string) => ((await (await get(path)).json()) as { items: { id: string }[] }).items.map((d) => d.id)
    expect(await ids('/api/v1/control/dashboards')).toEqual(dashboards.map((d) => d.id).sort())
    const tag = dashboards.find((d) => d.id === 'shop_overview')!.tags[0]!
    const tagged = await ids(`/api/v1/control/dashboards?tag=${q(tag)}`)
    expect(tagged).toEqual(dashboards.filter((d) => d.tags.includes(tag)).map((d) => d.id).sort())
    expect(tagged.length).toBeLessThan(dashboards.length)
    expect(await ids('/api/v1/control/dashboards?q=SHOP_OVERVIEW')).toEqual(['shop_overview'])
    expect(await ids('/api/v1/control/dashboards?q=nothing-like-this')).toEqual([])
    // The first page of a list it holds whole, as the app asks for it; a shorter page was not recorded.
    expect(await ids('/api/v1/control/dashboards?limit=200')).toHaveLength(dashboards.length)
    expect((await get('/api/v1/control/dashboards?limit=1')).status).toBe(404)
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

  it('leads to viz\'s own documentation, and says that it has no MCP server of its own', async () => {
    for (const path of ['/docs', '/docs/mcp', '/docs/reference.md', '/llms.txt', '/openapi.json', '/.well-known/api-catalog', '/index.md']) {
      const r = await get(path, { redirect: 'manual' })
      expect(r.status, path).toBe(302)
      expect(r.headers.get('Location'), path).toBe(`https://viz.bitcru.sh${path}`)
    }
    // Every path the public site is told to have, except the one that speaks for its own host.
    for (const path of site.exact) expect((await get(path, { redirect: 'manual' })).status, path).toBe(path === '/robots.txt' ? 200 : 302)
    expect(await (await get('/robots.txt')).text()).toBe('User-agent: *\nDisallow: /\n')
    const mcp = await get('/mcp', { method: 'POST', body: '{}' })
    expect(mcp.status).toBe(404)
    expect(((await mcp.json()) as { error: string }).error).toMatch(/no MCP server.*https:\/\/viz\.bitcru\.sh\/docs\/mcp/)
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
    for (const path of ['/api/v1/public', '/api/v1/query?query=up', '/api/v1/monitors?filter=all', '/', '/explore', '/assets/app-test.js', '/docs/mcp', '/robots.txt', '/mcp', '/nowhere']) {
      const r = await worker.fetch(new Request(`${BASE}${path}`), ended)
      expect(r.status, path).toBe(410)
      expect(r.headers.get('X-Viz-Error'), path).toBe('recording_ended')
      // The API's paths keep their JSON envelope; everything else is the ended page.
      expect(r.headers.get('Content-Type'), path).toMatch(path.startsWith('/api/') ? /^application\/json/ : /^text\/html/)
    }
    const r = await api(frozenOf(testEnv), new Request(`${BASE}/api/v1/query?query=up`), EXPIRES)
    expect(r.status).toBe(410)
    expect(((await r.json()) as { errorType: string }).errorType).toBe('recording_ended')
    // One millisecond before, it still answers.
    expect((await api(frozenOf(testEnv), new Request(`${BASE}/api/v1/query?query=up`), EXPIRES - 1)).status).toBe(200)
  })

  it('ends with a page a phone can read: its width, the system sans at body size, the tokens in both themes', async () => {
    const ended = { ...testEnv, EXPIRES_AT: '2026-12-01T00:00:00Z' }
    const r = await worker.fetch(new Request(`${BASE}/dashboards?id=shop_overview`), ended)
    const html = await r.text()
    expect(r.headers.get('Content-Security-Policy')).toMatch(/default-src 'none'/)
    expect(r.headers.get('Content-Security-Policy')).not.toMatch(/script-src/)
    expect(html).toMatch(/^<!doctype html>/)
    expect(html).toContain('<meta name="viewport" content="width=device-width, initial-scale=1">')
    // The sentence, with the date in the app's style.
    expect(html).toContain('A recording of a made-up shop, shown until 1 Dec 2026, 00:00 UTC. Nothing is served here any more.')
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
    // The shell's gutter: space-6, and space-4 below breakpoint-narrow; the title does not repeat in the sentence.
    const space = (n: string) => tokens.spacing.tokens.find((x) => x.name === n)!.value
    const narrow = parseFloat(tokens.breakpoint.tokens.find((x) => x.name === 'breakpoint-narrow')!.value) - 1
    expect(html).toContain(`padding:${space('space-8')} ${space('space-6')}`)
    expect(html).toContain(`@media (max-width:${narrow}px){main{padding-inline:${space('space-4')}}}`)
    expect(html.match(/This demo/g)?.length).toBe(2) // the title and the document's title, not the sentence
    // Somebody who arrives late is led to the product and its documentation.
    expect([...html.matchAll(/<a href="([^"]+)">/g)].map(([, to]) => to)).toEqual(['https://viz.bitcru.sh/', 'https://viz.bitcru.sh/docs'])
    const size = (n: string) => tokens.size.tokens.find((x) => x.name === n)!.value
    expect(html).toContain(`@media (pointer:coarse){ul{gap:0}a{display:inline-flex;align-items:center;min-height:${size('control-touch')}`)
    // Its font is the one file still served after the end.
    const font = await worker.fetch(new Request(`${BASE}/page/sans.woff2`), ended)
    expect(font.status).toBe(200)
    expect(font.headers.get('Content-Type')).toBe('font/woff2')
    expect(html).toContain('url(/page/sans.woff2)')
    // HEAD: the status and headers, no body.
    const head = await worker.fetch(new Request(`${BASE}/`, { method: 'HEAD' }), ended)
    expect(head.status).toBe(410)
    expect(await head.text()).toBe('')
  })

  it('refuses a configuration whose instant is not the recording\'s and the snapshot\'s', () => {
    expect(() => frozenOf({ ...testEnv, FROZEN_AT: new Date(T + 60_000).toISOString() })).toThrow(/not the instant/)
    expect(() => frozenOf({ ...testEnv, EXPIRES_AT: 'never' })).toThrow(/not a time/)
  })
})

describe('an address the demo has no page at', () => {
  it('is 404 with a page of the demo\'s own that leads to its first page', async () => {
    for (const path of ['/login', '/traces', '/settings/keys', '/index.html', '/page/']) {
      const r = await get(path)
      expect(r.status, path).toBe(404)
      expect(r.headers.get('Content-Type'), path).toMatch(/^text\/html/)
      expect(r.headers.get('Content-Security-Policy'), path).toMatch(/default-src 'none'/)
      expect(r.headers.get('X-Robots-Tag'), path).toMatch(/noindex/)
      const html = await r.text()
      expect(html, path).toContain('<h1>Not in this recording</h1><p>This demo has no page at this address.</p>')
      expect([...html.matchAll(/<a href="([^"]+)">/g)].map(([, to]) => to), path).toEqual(['/'])
      expect(html, path).not.toContain('This demo has ended')
    }
    expect(await (await get('/login', { method: 'HEAD' })).text()).toBe('')
    // The font of the page is there, and a file that is missing is not a page.
    expect((await get('/page/sans.woff2')).headers.get('Content-Type')).toBe('font/woff2')
    expect((await get('/assets/not-there.js')).headers.get('Content-Type')).toMatch(/^text\/plain/)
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
