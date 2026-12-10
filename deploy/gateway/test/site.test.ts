/**
 * The public site (design/DECISIONS.md D98): docs/site.json as the gateway serves it, held to contracts/site.json. What is in
 * the pages is docs/'s (docs/test/); what is tested here is the serving: which paths, which headers, the Markdown twins and the
 * negotiation on Accept, the origin, and that nothing of it can shadow the API or the app.
 */
import { env, exports } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import CONTRACT from '../../../contracts/site.json'
import SITE from '../../../docs/site.json'
import SERVE from '../../../app/serve.json'
import * as gatewayModule from '../src/index'
import { type Env, handle, parseApp, routeOf, underApiRoot } from '../src/index'
import { PAGE_CSP, SITE_FILES, SITE_ORIGIN, SITE_PAGES, prefersMarkdown, underSiteRoot } from '../src/site'

const BASE = 'https://viz.bitcru.sh'
const call = (path: string, init?: RequestInit) => exports.default.fetch(new Request(`${BASE}${path}`, { redirect: 'manual', ...init }))
const files = SITE.files as Record<string, { kind: string; type: string; etag: string; text?: string; base64?: string }>

describe('the gateway\'s main module', () => {
  it('exports only functions and objects: workerd reads every named export of a main module as an entrypoint and refuses a string (the route tables docs/ reads are one object, ROUTE_TABLES)', () => {
    for (const [name, value] of Object.entries(gatewayModule)) expect(['function', 'object'].includes(typeof value) && value !== null, name).toBe(true)
    expect(Object.keys(gatewayModule.ROUTE_TABLES)).toContain('AGENT_ROOT')
  })
})

describe('the site\'s paths (contracts/site.json)', () => {
  it('serves every exact path of the contract, and nothing outside it', () => {
    for (const p of CONTRACT.exact) expect(SITE_FILES, p).toContain(p)
    for (const p of SITE_FILES) expect(underSiteRoot(p), p).toBe(true)
    for (const [from, to] of Object.entries(CONTRACT.negotiated)) {
      expect(SITE_FILES, to).toContain(to)
      expect(SERVE.documents, from).toContain(from)
    }
  })

  it('no path of the site is routed to a backend: those inside the API\'s roots (the server card, the catalog) are routed nowhere', () => {
    for (const p of [...SITE_FILES, ...CONTRACT.exact]) expect(routeOf(p), p).toBeNull()
    expect(underApiRoot('/mcp/server-card')).toBe(true)
    expect(underApiRoot('/.well-known/api-catalog')).toBe(true)
  })

  it('the app may not have a document there (parseApp), and has none', () => {
    const app = JSON.parse(env.VIZ_APP!) as { documents: string[] }
    for (const p of app.documents) expect(underSiteRoot(p), p).toBe(false)
    for (const p of ['/docs', '/docs/mcp', '/llms.txt', '/index.md']) expect(parseApp(JSON.stringify({ ...app, documents: [...app.documents, p] })), p).toBeNull()
    expect(parseApp(env.VIZ_APP)).not.toBeNull()
  })
})

describe('pages', () => {
  it('the policy itself: nothing but the page\'s own files, no inline script or style, no framing, no form posts', () => {
    const d = Object.fromEntries(PAGE_CSP.split(';').map((x) => x.trim().split(/\s+/)).map(([k, ...v]) => [k, v.join(' ')]))
    expect(d).toEqual({ 'default-src': "'none'", 'style-src': "'self'", 'font-src': "'self'", 'script-src': "'self'", 'img-src': "'self'", 'connect-src': "'none'", 'base-uri': "'none'", 'form-action': "'none'", 'frame-ancestors': "'none'" })
    expect(PAGE_CSP).not.toMatch(/unsafe|\*|data:|https?:/)
  })

  it.each(SITE_PAGES)('%s: HTML with its policy, varying by Accept, naming its Markdown', async (path) => {
    const res = await call(path)
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('text/html; charset=utf-8')
    expect(res.headers.get('content-security-policy')).toBe(PAGE_CSP)
    expect(res.headers.get('x-frame-options')).toBe('DENY')
    expect(res.headers.get('x-content-type-options')).toBe('nosniff')
    expect(res.headers.get('vary')).toBe('Accept')
    expect(res.headers.get('x-viz-route')).toBe('site')
    expect(res.headers.get('etag')).toBe(files[path]!.etag)
    const link = res.headers.get('link')!
    expect(link).toContain(`<${path}.md>; rel="alternate"; type="text/markdown"`)
    for (const rel of ['describedby', 'service-doc', 'service-desc', 'api-catalog']) expect(link).toContain(`rel="${rel}"`)
    const html = await res.text()
    expect(html).toBe(files[path]!.text)
    // Nothing inline that the policy would have to allow.
    expect(html).not.toMatch(/<script(?![^>]*\ssrc=)[^>]*>/)
    expect(html).not.toMatch(/\sstyle=|<style/)
    expect(html).not.toMatch(/\son[a-z]+=/)
  })

  it('every path a page links to is something viz answers: a site file, a page, the app\'s /, or a route of the API', () => {
    for (const path of SITE_PAGES) {
      for (const m of files[path]!.text!.matchAll(/(?:href|src)="([^"]+)"/g)) {
        const href = m[1]!.replace(/&amp;/g, '&')
        if (/^https?:\/\//.test(href) || href.startsWith('#')) continue
        const p = href.split('#')[0]!.split('?')[0]!
        expect(files[p] !== undefined || p === '/' || routeOf(p) !== null, `${path} → ${href}`).toBe(true)
      }
    }
  })

  it('HEAD has the headers and no body; a revalidation with the tag is 304; other methods are 405', async () => {
    const head = await call('/docs/mcp', { method: 'HEAD' })
    expect(head.status).toBe(200)
    expect(head.headers.get('etag')).toBe(files['/docs/mcp']!.etag)
    expect(await head.text()).toBe('')
    const again = await call('/docs/mcp', { headers: { 'If-None-Match': `W/${files['/docs/mcp']!.etag}` } })
    expect(again.status).toBe(304)
    expect(again.headers.get('content-security-policy')).toBe(PAGE_CSP)
    for (const method of ['POST', 'PUT', 'DELETE']) {
      const res = await call('/docs/mcp', { method })
      expect(res.status, method).toBe(405)
      expect(res.headers.get('allow'), method).toBe('GET, HEAD')
    }
  })

  it('a page with a slash added is redirected to the page; a path that is not a page is the JSON 404', async () => {
    const slash = await call('/docs/mcp/')
    expect(slash.status).toBe(308)
    expect(slash.headers.get('location')).toBe('/docs/mcp')
    for (const p of ['/docs/nothing', '/docs/mcp/nothing.md', '/llms-full.txt', '/docs/assets/viz.css', '/index.html', '/.well-known/mcp', '/.well-known/mcp/server-card.json', '/ai-plugin.json']) {
      const res = await call(p)
      expect(res.status, p).toBe(404)
      expect(res.headers.get('x-viz-route'), p).toBe('gateway')
      const body = (await res.json()) as { entrypoints: { site: string[] } }
      expect(body.entrypoints.site.join(' '), p).toContain('/docs')
    }
  })
})

describe('Markdown', () => {
  it('every page has its twin at its path plus .md, which names the page as canonical', async () => {
    for (const path of SITE_PAGES) {
      const res = await call(`${path}.md`)
      expect(res.status, path).toBe(200)
      expect(res.headers.get('content-type'), path).toBe('text/markdown; charset=utf-8')
      expect(res.headers.get('link'), path).toContain(`<${BASE}${path}>; rel="canonical"`)
      expect(res.headers.get('access-control-allow-origin'), path).toBe('*')
      expect((await res.text()).startsWith('# '), path).toBe(true)
    }
  })

  it('a page asked for with an Accept that prefers Markdown answers its twin at the same address; a tie or a preference for HTML is HTML', async () => {
    const md = await call('/docs/mcp', { headers: { Accept: 'text/markdown, text/html;q=0.9, */*;q=0.8' } })
    expect(md.headers.get('content-type')).toBe('text/markdown; charset=utf-8')
    expect(md.headers.get('vary')).toBe('Accept')
    expect(md.headers.get('content-location')).toBe('/docs/mcp.md')
    expect(await md.text()).toBe(files['/docs/mcp.md']!.text)
    for (const accept of ['text/html, text/markdown;q=0.9', '*/*', 'text/*', 'text/html;q=0.5, text/markdown;q=0.5', 'application/json']) {
      const res = await call('/docs/mcp', { headers: { Accept: accept } })
      expect(res.headers.get('content-type'), accept).toBe('text/html; charset=utf-8')
      await res.body?.cancel()
    }
  })

  it('prefersMarkdown reads q-values and the most specific range', () => {
    const table: [string | null, boolean][] = [
      [null, false], ['', false], ['text/markdown', true], ['text/markdown;q=0.1', true], ['text/html', false], ['*/*', false],
      ['text/*;q=0.5, text/markdown', true], ['text/markdown;q=0.4, text/*;q=0.5', false], ['text/markdown, text/html', false],
      ['TEXT/MARKDOWN', true], ['text/markdown;q=0', false], ['text/html;q=0, */*', true], ['text/plain', false],
    ]
    for (const [accept, want] of table) expect(prefersMarkdown(accept), String(accept)).toBe(want)
  })

  it('/ for an agent is /index.md; for a browser it stays the app\'s document, which varies by Accept and names its Markdown', async () => {
    const md = await call('/', { headers: { Accept: 'text/markdown' } })
    expect(md.status).toBe(200)
    expect(md.headers.get('content-type')).toBe('text/markdown; charset=utf-8')
    expect(md.headers.get('vary')).toBe('Accept')
    const text = await md.text()
    expect(text).toBe(files['/index.md']!.text)
    expect(text).toContain(`${BASE}/mcp`)
    const html = await call('/', { headers: { Accept: 'text/html,application/xhtml+xml,*/*;q=0.8' } })
    expect(html.headers.get('x-viz-route')).toBe('app')
    expect(html.headers.get('vary')).toBe('Accept')
    const link = html.headers.get('link')!
    expect(link).toContain('</index.md>; rel="alternate"; type="text/markdown"')
    expect(link).toContain(SERVE.headers.document.Link)
    await html.body?.cancel()
    // Another document of the app has no Markdown and does not vary.
    const explore = await call('/explore', { headers: { Accept: 'text/markdown' } })
    expect(explore.headers.get('x-viz-route')).toBe('app')
    expect(explore.headers.get('vary')).toBeNull()
    await explore.body?.cancel()
  })
})

describe('the files for agents and crawlers', () => {
  it('each with its media type, its caching and, where a browser page may read it, CORS', async () => {
    const want: Record<string, [string, string, boolean]> = {
      '/llms.txt': ['text/markdown; charset=utf-8', 'public, max-age=300', true],
      '/index.md': ['text/markdown; charset=utf-8', 'public, max-age=300', true],
      '/robots.txt': ['text/plain; charset=utf-8', 'public, max-age=3600', false],
      '/sitemap.xml': ['application/xml; charset=utf-8', 'public, max-age=3600', false],
      '/openapi.json': ['application/json', 'public, max-age=300', true],
      '/docs/mcp/tools.json': ['application/json', 'public, max-age=300', true],
      '/mcp/server-card': ['application/mcp-server-card+json', 'public, max-age=3600', true],
      '/.well-known/api-catalog': ['application/linkset+json; profile="https://www.rfc-editor.org/info/rfc9727"', 'public, max-age=3600', true],
    }
    for (const [path, [type, cache, cors]] of Object.entries(want)) {
      const res = await call(path)
      expect(res.status, path).toBe(200)
      expect(res.headers.get('content-type'), path).toBe(type)
      expect(res.headers.get('cache-control'), path).toBe(cache)
      expect(res.headers.get('access-control-allow-origin'), path).toBe(cors ? '*' : null)
      expect(res.headers.get('etag'), path).toBe(files[path]!.etag)
      await res.body?.cancel()
    }
  })

  it('the API catalog names itself with rel="api-catalog", on HEAD too (RFC 9727 §3)', async () => {
    const head = await call('/.well-known/api-catalog', { method: 'HEAD' })
    expect(head.headers.get('link')).toBe(`<${BASE}/.well-known/api-catalog>; rel="api-catalog"`)
    const body = (await (await call('/.well-known/api-catalog')).json()) as { linkset: { anchor: string }[] }
    expect(body.linkset.map((l) => l.anchor)).toContain(`${BASE}/mcp`)
  })

  it('llms.txt starts with the name and a summary that gives the MCP server\'s address', async () => {
    const text = await (await call('/llms.txt')).text()
    const lines = text.split('\n')
    expect(lines[0]).toBe('# viz')
    expect(lines[2]!.startsWith('> ')).toBe(true)
    expect(lines[2]).toContain(`MCP server: ${BASE}/mcp`)
    for (const path of SITE_PAGES) expect(text, path).toContain(`(${BASE}${path}.md)`)
  })

  it('robots.txt keeps crawlers out of the API and the app\'s pages, lets them read the docs, and names the sitemap', async () => {
    const text = await (await call('/robots.txt')).text()
    for (const line of ['User-agent: *', 'Allow: /docs', 'Allow: /llms.txt', 'Disallow: /api/', 'Disallow: /mcp', 'Allow: /mcp/server-card', `Sitemap: ${BASE}/sitemap.xml`]) expect(text).toContain(`${line}\n`)
    for (const d of SERVE.documents.filter((d) => d !== '/')) expect(text).toContain(`Disallow: ${d}\n`)
    expect(text).toMatch(/^Content-Signal: search=yes, ai-input=yes, ai-train=no$/m)
    const sitemap = await (await call('/sitemap.xml')).text()
    for (const path of SITE_PAGES) expect(sitemap, path).toContain(`<loc>${BASE}${path}</loc>`)
  })

  it('assets are immutable, and binary ones arrive byte for byte', async () => {
    for (const [path, f] of Object.entries(files).filter(([, f]) => f.kind === 'asset')) {
      const res = await call(path)
      expect(res.headers.get('cache-control'), path).toBe('public, max-age=31536000, immutable')
      const bytes = new Uint8Array(await res.arrayBuffer())
      if (f.base64) expect(bytes.length, path).toBe(atob(f.base64).length)
      else expect(new TextDecoder().decode(bytes), path).toBe(f.text)
    }
  })
})

describe('the origin', () => {
  it('under another PUBLIC_URL every text names that origin, with its own entity tag; binaries are unchanged', async () => {
    const other = 'https://docs.example.test'
    const e = { ...(env as unknown as Env), PUBLIC_URL: other, VIZ_HOST_ALIASES: '[]' }
    const res = await handle(new Request(`${other}/llms.txt`), e)
    const text = await res.text()
    expect(text).toContain(`MCP server: ${other}/mcp`)
    expect(text).not.toContain(SITE_ORIGIN)
    expect(res.headers.get('etag')).not.toBe(files['/llms.txt']!.etag)
    const card = (await (await handle(new Request(`${other}/mcp/server-card`), e)).json()) as { remotes: { url: string }[] }
    expect(card.remotes[0]!.url).toBe(`${other}/mcp`)
  })

  it('on the alias host (D75) the docs redirect to the canonical host, as every page does', async () => {
    const res = await exports.default.fetch(new Request('https://vis.bitcru.sh/docs/mcp', { redirect: 'manual' }))
    expect(res.status).toBe(308)
    expect(res.headers.get('location')).toBe(`${BASE}/docs/mcp`)
  })
})
