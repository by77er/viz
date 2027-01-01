/**
 * The web app behind the gateway (design/DECISIONS.md D74). The specification is app/serve.json,
 * read here, now: a later change to it changes what these tests demand, or fails them (a rule this
 * file does not know), rather than drifting from what the gateway serves.
 *
 * What runs here is the Worker's part: the documents, and what the Worker answers for every path
 * that is not a file of the build (an unknown path, a hashed asset this version does not hold).
 * The test Worker's VIZ_APP is made by deploy/lib/app.mjs from serve.json and the fixture build in
 * test/fixtures/app-build (vitest.config.ts), as deploy/configure.mjs makes it. Cloudflare's part,
 * the files themselves with their headers, is tested against a real workerd asset server in
 * test/app-serve.test.mjs.
 */
import { env, exports } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import SERVE from '../../../app/serve.json'
import DOCUMENT from '../../test/fixtures/app-build/index.html?raw'
import API_ROOTS from '../src/api-roots.json'
import { type Env, handle, isDataPath, parseApp, routeOf, underApiRoot } from '../src/index'
import { negotiatedDocumentHeaders } from '../src/site'

// The canonical host (PUBLIC_URL in gateway/wrangler.test.jsonc): the app is served there. On the
// alias (vis.bitcru.sh, D75) it is not: "the app on an alias host" below.
const BASE = 'https://viz.bitcru.sh'
const ALIAS = 'https://vis.bitcru.sh'
const call = (path: string, init?: RequestInit) => exports.default.fetch(new Request(`${BASE}${path}`, init))
const withApp = (app: unknown, path: string, init?: RequestInit) => handle(new Request(`${BASE}${path}`, init), { ...(env as unknown as Env), VIZ_APP: typeof app === 'string' ? app : JSON.stringify(app) })

const DOCUMENTS: string[] = SERVE.documents
const DOCUMENT_HEADERS: Record<string, string> = SERVE.headers.document
/** A header of a document as served: serve.json's, plus at `/` (which also answers Markdown, D98) Vary: Accept and the Markdown's Link. */
// Every document carries serve.json's headers exactly (the smoke test compares them so); `/` adds only Vary, and a document of
// `keepsOpener` (D107) goes without Cross-Origin-Opener-Policy and nothing else.
const KEEPS_OPENER: string[] = SERVE.keepsOpener
const documentHeader = (path: string, name: string): string | null => (name === 'Cross-Origin-Opener-Policy' && KEEPS_OPENER.includes(path) ? null : DOCUMENT_HEADERS[name]!)
const real = () => JSON.parse(env.VIZ_APP!) as { v: number; build: string; etag: string; keepsOpener?: string[]; documents: string[]; headers: Record<string, string>; document: string }

/** The gateway's 404, exactly: JSON, never stored, never a page. */
async function expectJson404(res: Response, what: string) {
  expect(res.status, what).toBe(404)
  expect(res.headers.get('content-type'), what).toBe('application/json; charset=utf-8')
  expect(res.headers.get('cache-control'), what).toBe('no-store')
  expect(res.headers.get('content-security-policy'), what).toBeNull()
  expect(res.headers.get('x-viz-route'), what).toBe('gateway')
  const text = await res.text()
  expect(text, what).not.toContain('<!doctype')
  expect(JSON.parse(text), what).toMatchObject({ status: 'error', errorType: 'not_found' })
}

describe('app/serve.json is the specification', () => {
  it('holds only rules the gateway serves by (a new rule fails here instead of being ignored)', () => {
    // `links` is deploy/lib/app.mjs's rule (what index.html may name outside its build; D98), not one this Worker serves by.
    expect(Object.keys(SERVE).sort()).toEqual(['assetsPrefix', 'comment', 'contentTypes', 'documents', 'files', 'headers', 'keepsOpener', 'links'])
    expect(Object.keys(SERVE.headers).sort()).toEqual(['asset', 'document', 'file'])
  })

  it('names no path of the API: no document, file or asset prefix is something routeOf routes', () => {
    for (const p of [...DOCUMENTS, ...SERVE.files, SERVE.assetsPrefix, `${SERVE.assetsPrefix}index-00000000.js`]) expect(routeOf(p), p).toBeNull()
    for (const p of [...DOCUMENTS, ...SERVE.files]) expect(p.startsWith('/api/') || p === '/api', p).toBe(false)
  })

  it('the API has a part of the path space of its own (api-roots.json, which deploy/lib/app.mjs reads too): nothing of the app lies in it, and no document may (review of D74, m-4)', () => {
    expect(API_ROOTS.prefixes).toEqual(['/api/', '/v1/', '/loki/', '/oauth/', '/.well-known/'])
    expect(API_ROOTS.exact).toEqual(['/mcp', '/healthz'])
    // The same table as deploy/test/app.test.mjs holds lib/app.mjs's copy of the rule to.
    for (const p of ['/api', '/api/', '/api/x', '/v1', '/v1/traces', '/loki/api/v1/push', '/oauth/token', '/.well-known/x', '/mcp', '/mcp/x', '/healthz', '/healthz/x']) expect(underApiRoot(p), p).toBe(true)
    for (const p of ['/', '/explore', '/assets/', '/assets/x.js', '/favicon.svg', '/mcp.svg', '/apix', '/v10/x', '/healthzz']) expect(underApiRoot(p), p).toBe(false)
    for (const p of [...DOCUMENTS, ...SERVE.files, SERVE.assetsPrefix]) expect(underApiRoot(p), p).toBe(false)
    // Every path the gateway routes is inside the roots (so a static file outside them is in front of no route).
    for (const p of ['/healthz', '/api/v1/bootstrap', '/api/v1/write', '/v1/metrics', '/v1/traces', '/v1/logs', '/loki/api/v1/push', '/api/v1/query', '/api/v1/label/x/values', '/api/echo', '/api/traces/abc', '/loki/api/v1/labels', '/api/v1/control/keys', '/oauth/token', '/.well-known/oauth-authorization-server', '/api/v1/rules', '/api/v1/monitors/x', '/mcp', '/api/v1/agent/x', '/.well-known/oauth-protected-resource/mcp']) {
      expect(routeOf(p), p).not.toBeNull()
      expect(underApiRoot(p), p).toBe(true)
    }
    // A document inside the roots is refused even where no route exists today: a route added later could not be shadowed by a page.
    // (Without `keepsOpener`, which may name only documents of the list: its own test is below.)
    const { keepsOpener: _k, ...app } = real()
    for (const p of ['/api/not-a-route-today', '/api', '/v1', '/loki', '/mcp/x', '/healthz/x', '/oauth/anything', '/.well-known/x']) {
      expect(routeOf(p), p).toBeNull()
      expect(parseApp(JSON.stringify({ ...app, documents: ['/', p] })), p).toBeNull()
    }
    expect(parseApp(JSON.stringify({ ...app, documents: ['/', '/mcp.svg'] }))).not.toBeNull()
  })

  it('the test Worker was configured from it: VIZ_APP holds its documents and document headers, and the fixture document', () => {
    const app = real()
    expect(app.documents).toEqual(DOCUMENTS)
    expect(app.headers).toEqual(DOCUMENT_HEADERS)
    expect(app.document).toBe(DOCUMENT)
  })
})

describe('documents', () => {
  it.each(DOCUMENTS)('GET %s is the document, with every header serve.json gives a document, exactly', async (path) => {
    const res = await call(path)
    expect(res.status).toBe(200)
    for (const name of Object.keys(DOCUMENT_HEADERS)) expect(res.headers.get(name), name).toBe(documentHeader(path, name))
    expect(res.headers.get('vary')).toBe(negotiatedDocumentHeaders(path)?.Vary ?? null)
    expect(res.headers.get('content-security-policy')).toBe(DOCUMENT_HEADERS['Content-Security-Policy'])
    expect(res.headers.get('content-security-policy')).toContain("default-src 'none'")
    expect(res.headers.get('cache-control')).toBe('no-cache')
    expect(res.headers.get('x-viz-route')).toBe('app')
    expect(await res.text()).toBe(DOCUMENT)
  })

  it('a document is never given what an asset or a file gets: nothing lets a cache keep it', async () => {
    for (const path of DOCUMENTS) {
      const cc = (await call(path)).headers.get('cache-control') ?? ''
      expect(cc, path).not.toMatch(/immutable|max-age=[1-9]|public/)
      expect(cc, path).not.toBe(SERVE.headers.asset['Cache-Control'])
      expect(cc, path).not.toBe(SERVE.headers.file['Cache-Control'])
    }
  })

  it('HEAD of a document: 200, the same headers, no body', async () => {
    const res = await call(DOCUMENTS[1] ?? '/', { method: 'HEAD' })
    expect(res.status).toBe(200)
    for (const [name, value] of Object.entries(DOCUMENT_HEADERS)) expect(res.headers.get(name), name).toBe(value)
    expect(await res.text()).toBe('')
    // The runtime drops a body given to a HEAD request; the Worker gives none in the first place.
    const made = await handle(new Request(`${BASE}/`, { method: 'HEAD' }), env as unknown as Env)
    expect([made.status, made.body]).toEqual([200, null])
  })

  it('the query string is the page\'s own: /explore?q=… is the document', async () => {
    const res = await call(`${DOCUMENTS.find((d) => d !== '/') ?? '/'}?q=${encodeURIComponent('sum(rate(http_requests_total[5m]))')}&from=1&to=2`)
    expect(res.status).toBe(200)
    expect(await res.text()).toBe(DOCUMENT)
  })

  it.each(['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'])('%s to a document path is the JSON 404: only GET and HEAD are the app\'s', async (method) => {
    for (const path of DOCUMENTS) await expectJson404(await call(path, { method, ...(method === 'OPTIONS' || method === 'DELETE' ? {} : { body: 'key=viz_x' }) }), `${method} ${path}`)
  })

  it('revalidation: the document carries an entity tag; naming it gets 304 with the same headers and no body; another tag gets the document', async () => {
    const first = await call('/')
    const etag = first.headers.get('etag')!
    expect(etag).toBe(real().etag)
    expect(etag).toMatch(/^"[0-9a-f]{32}"$/)
    for (const tag of [etag, `W/${etag}`, `"other", ${etag}`]) {
      const res = await call('/', { headers: { 'If-None-Match': tag } })
      expect(res.status, tag).toBe(304)
      expect(await res.text()).toBe('')
      for (const name of Object.keys(DOCUMENT_HEADERS)) if (name.toLowerCase() !== 'content-type') expect(res.headers.get(name), name).toBe(documentHeader('/', name))
      expect(res.headers.get('etag')).toBe(etag)
    }
    const other = await call('/', { headers: { 'If-None-Match': '"0000000000000000000000000000dead"' } })
    expect(other.status).toBe(200)
    expect(await other.text()).toBe(DOCUMENT)
  })
})

describe('a document another site may open in a window and wait for (keepsOpener, D107)', () => {
  const COOP = 'cross-origin-opener-policy'

  it('only the approval page is one, and it differs from every other document by that one header', async () => {
    expect(KEEPS_OPENER).toEqual(['/connect'])
    expect(DOCUMENT_HEADERS['Cross-Origin-Opener-Policy']).toBe('same-origin')
    const seen = async (path: string) => {
      const res = await call(path)
      const headers = Object.fromEntries(res.headers)
      const coop = headers[COOP] ?? null
      delete headers[COOP]
      return { coop, headers, body: await res.text() }
    }
    const [plain, page] = [await seen('/explore'), await seen('/connect')]
    expect([plain.coop, page.coop]).toEqual(['same-origin', null])
    expect(page.headers).toEqual(plain.headers)
    expect(page.body).toBe(plain.body)
    // Framing stays refused both ways, whatever opens the page.
    expect(page.headers['content-security-policy']).toContain("frame-ancestors 'none'")
    expect(page.headers['x-frame-options']).toBe('DENY')
  })

  it('HEAD and a 304 agree: the header is absent there too, and present on every other document', async () => {
    const { etag } = real()
    for (const path of DOCUMENTS) {
      const want = KEEPS_OPENER.includes(path) ? null : 'same-origin'
      const head = await call(path, { method: 'HEAD' })
      const same = await call(path, { headers: { 'If-None-Match': etag } })
      expect([head.status, head.headers.get(COOP)], path).toEqual([200, want])
      expect([same.status, same.headers.get(COOP)], path).toEqual([304, want])
    }
  })

  it('a VIZ_APP without the list keeps the policy everywhere, and one that names anything but a document is no app', async () => {
    const { keepsOpener: _k, ...older } = real()
    expect((await withApp(older, '/connect')).headers.get(COOP)).toBe('same-origin')
    for (const bad of [['/nowhere'], ['/connect', '/api/v1/query'], '/connect', { 0: '/connect' }, [1]]) {
      expect(parseApp(JSON.stringify({ ...real(), keepsOpener: bad })), JSON.stringify(bad)).toBeNull()
    }
  })
})

describe('everything else is the JSON 404, never the document', () => {
  // What reaches the Worker: every path that is not a file of this version's build. Cloudflare
  // serves the files that exist without invoking it (test/app-serve.test.mjs).
  const notDocuments = [
    '/explore/', '/explorer', '/Explore', '/EXPLORE', '/explore.html', '/index.html', '/index', '/explore/x', '/explore%2F', '/explore%20', '//explore', '/explore//', '/help/', '/settings/keys',
    '/dashboard', '/dashboards/', '/dashboards/x', '/logs', '/traces', '/.env', '/.git/config', '/src/main.tsx', '/package.json', '/serve.json', '/_headers', '/humans.txt', '/favicon.ico', '/assets', '/static/x.js',
    // A path serve.json makes a document later (as it did /dashboards, 2026-11-27) leaves this list by itself.
  ].filter((p) => !DOCUMENTS.includes(p))
  it.each(notDocuments)('GET %s', async (path) => {
    await expectJson404(await call(path), path)
  })

  it('a hashed asset this version does not hold (a page of another build asking for its chunk) is the JSON 404, not stored, never the document', async () => {
    for (const path of [`${SERVE.assetsPrefix}index-00000000.js`, `${SERVE.assetsPrefix}PromqlEditor-D1eCvk3-.js`, `${SERVE.assetsPrefix}index-n3zlISeH.css`, `${SERVE.assetsPrefix}`, `${SERVE.assetsPrefix}x/y.js`, ...SERVE.files]) {
      for (const method of ['GET', 'HEAD', 'POST']) {
        const res = await call(path, { method })
        if (method === 'HEAD') {
          expect(res.status, path).toBe(404)
          expect(res.headers.get('cache-control'), path).toBe('no-store')
        } else await expectJson404(res, `${method} ${path}`)
        expect(res.headers.get('cache-control'), path).not.toMatch(/immutable|max-age/)
      }
    }
  })

  it('a path that only decodes or normalises to something else is judged as it arrives', async () => {
    // The URL parser removes dot segments (also percent-encoded ones) before the Worker sees the path:
    // these arrive as /index.html, /favicon.svg, /explore. Only the last is a document.
    await expectJson404(await call(`${SERVE.assetsPrefix}../index.html`), 'dot segments to index.html')
    await expectJson404(await call(`${SERVE.assetsPrefix}%2e%2e/index.html`), 'encoded dot segments to index.html')
    expect((await call('/x/../explore')).status).toBe(DOCUMENTS.includes('/explore') ? 200 : 404)
    // An encoded slash or backslash is not a separator: the path is not a document.
    for (const p of [`${SERVE.assetsPrefix}..%2findex.html`, `${SERVE.assetsPrefix}..%2f..%2fexplore`, '/%2e%2e%2fexplore', '/explore%2f', '/%65xplore', '/explore%00', '/explore;x=1', '/explore%3Fq=1']) await expectJson404(await call(p), p)
  })
})

describe('the API comes first and is never answered with a page', () => {
  const browser = { Accept: 'text/html,application/xhtml+xml,*/*;q=0.8', 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'document' }

  it.each(['/api', '/api/', '/api/v1', '/api/v1/', '/api/v1/nope', '/api/v1/querys', '/api/v2/query', '/api/v1/bootstrapx', '/oauth', '/oauth/x', '/mcp/', '/mcp/x', '/v1', '/v1/x', '/loki/api/v1/tail', '/.well-known/x', '/healthz/', '/healthzz'])(
    'an unknown API path, opened in a browser: %s is the JSON 404',
    async (path) => {
      await expectJson404(await call(path, { headers: browser }), path)
    },
  )

  it('a known API path still reaches its backend, also when a browser navigates to it', async () => {
    for (const [path, backend] of [['/api/v1/query?query=up', 'query'], ['/api/v1/labels', 'query'], ['/api/v1/control/keys', 'control'], ['/api/v1/rules', 'ruler'], ['/oauth/authorize', 'control'], ['/mcp', 'mcp']] as const) {
      const res = await call(path, { headers: browser })
      expect(res.headers.get('x-viz-route'), path).toBe(backend)
      expect(res.headers.get('content-security-policy'), path).toBeNull()
      expect(await res.text(), path).not.toContain('<!doctype')
    }
    const health = await call('/healthz')
    expect(health.headers.get('x-viz-route')).toBe('health')
    expect(health.headers.get('content-type')).toBe('application/json; charset=utf-8')
  })

  it('a VIZ_APP that names an API path as a document is no app at all: the path reaches its backend, and no page is served', async () => {
    const evil = { ...real(), documents: ['/', '/api/v1/query', '/healthz'] }
    expect(parseApp(JSON.stringify(evil))).toBeNull()
    const res = await withApp(evil, '/api/v1/query?query=up')
    expect(res.headers.get('x-viz-route')).toBe('query')
    expect(await res.text()).not.toContain('<!doctype')
    await expectJson404(await withApp(evil, '/'), '/')
    expect((await withApp(evil, '/healthz')).headers.get('x-viz-route')).toBe('health')
  })
})

describe('no app, or not an app', () => {
  it('without VIZ_APP every app path is the 404 it always was', async () => {
    for (const path of [...DOCUMENTS, ...SERVE.files, `${SERVE.assetsPrefix}index-00000000.js`]) {
      await expectJson404(await handle(new Request(`${BASE}${path}`), { ...(env as unknown as Env), VIZ_APP: undefined }), path)
    }
  })

  it('a document is served only with its policy, its type and revalidation: a VIZ_APP without them serves no page', async () => {
    const app = real()
    const without = (name: string) => ({ ...app, headers: Object.fromEntries(Object.entries(app.headers).filter(([k]) => k !== name)) })
    const bad: [string, unknown][] = [
      ['no Content-Security-Policy', without('Content-Security-Policy')],
      ['no Content-Type', without('Content-Type')],
      ['no Cache-Control', without('Cache-Control')],
      ['kept for good', { ...app, headers: { ...app.headers, 'Cache-Control': SERVE.headers.asset['Cache-Control'] } }],
      ['not HTML', { ...app, headers: { ...app.headers, 'Content-Type': 'text/plain' } }],
      ['a header over two lines', { ...app, headers: { ...app.headers, 'X-Frame-Options': 'DENY\r\nSet-Cookie: a=1' } }],
      ['no document', { ...app, document: '' }],
      ['no documents', { ...app, documents: [] }],
      ['another version of the shape', { ...app, v: 2 }],
      ['no entity tag', { ...app, etag: undefined }],
      ['not JSON', '<!doctype html><title>viz</title>'],
      ['JSON, not an object', '[]'],
    ]
    for (const [what, value] of bad) {
      expect(parseApp(typeof value === 'string' ? value : JSON.stringify(value)), what).toBeNull()
      await expectJson404(await withApp(value, '/'), what)
    }
    expect(parseApp(JSON.stringify(app))).not.toBeNull()
  })
})

describe('the app on an alias host (D75 with D74): served on the canonical host only', () => {
  const onAlias = (path: string, init?: RequestInit) => exports.default.fetch(new Request(`${ALIAS}${path}`, { redirect: 'manual', ...init }))
  /** D75's redirect, exactly: 308 to the same path and query on viz, never stored, no page, no policy, no entity tag. */
  async function expectRedirect(res: Response, path: string, what: string) {
    expect(res.status, what).toBe(308)
    expect(res.headers.get('location'), what).toBe(`${BASE}${path}`)
    expect(res.headers.get('cache-control'), what).toBe('no-store')
    expect(res.headers.get('x-viz-route'), what).toBe('redirect')
    expect(res.headers.get('content-security-policy'), what).toBeNull()
    expect(res.headers.get('etag'), what).toBeNull()
    expect(await res.text(), what).not.toContain('<!doctype')
  }

  it('no document or file of the app is a data path: on the alias each one is a redirect, never served', () => {
    for (const p of [...DOCUMENTS, ...SERVE.files, `${SERVE.assetsPrefix}index-00000000.js`]) expect(isDataPath(p), p).toBe(false)
  })

  it.each(DOCUMENTS)('GET, HEAD and POST %s on the alias: 308 to the same path and query on viz, not the document', async (path) => {
    for (const method of ['GET', 'HEAD', 'POST']) {
      for (const query of ['', '?q=sum%28rate%28x%5B5m%5D%29%29&from=1&to=2']) {
        await expectRedirect(await onAlias(`${path}${query}`, { method, ...(method === 'POST' ? { body: 'x' } : {}) }), `${path}${query}`, `${method} ${path}${query}`)
      }
    }
  })

  it('a revalidation on the alias that names the document\'s entity tag is redirected too, never told 304', async () => {
    const tag = real().etag
    await expectRedirect(await onAlias('/', { headers: { 'If-None-Match': tag } }), '/', 'If-None-Match on vis')
  })

  it('what reaches the Worker on the alias for an asset (one this version does not hold), /index.html, /explore/: 308, and viz answers the JSON 404', async () => {
    for (const path of [`${SERVE.assetsPrefix}index-00000000.js`, `${SERVE.assetsPrefix}Editor-deadbeef.js`, '/index.html', `${DOCUMENTS.find((d) => d !== '/') ?? '/explore'}/`, ...SERVE.files]) {
      // A file the version holds never reaches the Worker (Cloudflare's asset layer answers it on every
      // hostname: test/app-serve.test.mjs); here no asset layer runs, so even /favicon.svg reaches it.
      await expectRedirect(await onAlias(path, { headers: { Accept: 'text/html', 'Sec-Fetch-Mode': 'navigate' } }), path, path)
      await expectJson404(await exports.default.fetch(new Request(`${BASE}${path}`)), `${path} on viz`)
    }
  })

  it('a browser that follows the redirect gets the document on viz, with its policy and its query', async () => {
    const path = `${DOCUMENTS.find((d) => d !== '/') ?? '/'}?q=up&from=1`
    const res = await exports.default.fetch(new Request(`${ALIAS}${path}`, { redirect: 'follow' }))
    expect(res.status).toBe(200)
    expect(res.headers.get('content-security-policy')).toBe(DOCUMENT_HEADERS['Content-Security-Policy'])
    expect(res.headers.get('x-viz-route')).toBe('app')
    expect(await res.text()).toBe(DOCUMENT)
  })

  it('the canonical host and a host that is neither (a stage\'s workers.dev URL) serve the document; no aliases configured, the alias does too', async () => {
    for (const origin of [BASE, 'https://viz-trial-gateway.example.workers.dev']) {
      const res = await exports.default.fetch(new Request(`${origin}/`))
      expect([res.status, res.headers.get('x-viz-route'), res.headers.get('Deprecation')], origin).toEqual([200, 'app', null])
      expect(await res.text()).toBe(DOCUMENT)
    }
    const plain = { ...(env as unknown as Env), VIZ_HOST_ALIASES: '[]' }
    const res = await handle(new Request(`${ALIAS}/`), plain)
    expect([res.status, res.headers.get('x-viz-route')]).toEqual([200, 'app'])
  })

  it('aliases configured but unreadable: a document on a host that may be an alias is 503, never the page; on viz it is served', async () => {
    const bad = { ...(env as unknown as Env), VIZ_HOST_ALIASES: 'not json' }
    for (const path of DOCUMENTS) {
      const res = await handle(new Request(`${ALIAS}${path}`), bad)
      expect(res.status, path).toBe(503)
      expect(await res.text(), path).not.toContain('<!doctype')
      expect((await handle(new Request(`${BASE}${path}`), bad)).status, path).toBe(200)
    }
  })
})
