// Builds the public site (D98) into docs/site.json, which viz-gateway serves (deploy/gateway/src/site.ts):
//   node --experimental-transform-types --import ./lib/hooks.mjs build.mjs           write site.json
//   node --experimental-transform-types --import ./lib/hooks.mjs build.mjs --check   fail if site.json is not what this builds
// (`npm run build` and `npm run check`.) The output is deterministic: the same sources give the same bytes.
import { createHash } from 'node:crypto'
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { ROOT, loadFacts, liveMcp } from './lib/sources.mjs'
import { codeId, frontMatter, render, plain } from './lib/markdown.mjs'
import { blocks, expand } from './lib/generate.mjs'
import { pageHtml } from './lib/page.mjs'
import { buildCss } from '../design-system/tools/css.mjs'

const HERE = new URL('.', import.meta.url).pathname
const sha = (b) => createHash('sha256').update(b).digest('hex')
const etag = (b) => `"${sha(b).slice(0, 32)}"`

/** The one-paragraph summary: the head of llms.txt and of /index.md, and (cut) the server card's description. */
export const SUMMARY = (origin, mcp) =>
  `viz is an observability service on Cloudflare: Prometheus-compatible metrics, OpenTelemetry traces and logs, dashboards and monitors, for one tenant per credential. MCP server: ${origin}${mcp} (Streamable HTTP, stateless; OAuth 2.1, or Authorization: Bearer with an API key). The same tools are plain JSON at ${origin}/api/v1/agent. Data goes in with Prometheus Remote Write, OTLP/HTTP and Loki push, and comes out through Prometheus-, Tempo- and Loki-compatible query APIs; the control plane and the monitors have OpenAPI at ${origin}/openapi.json.`

/**
 * Pages: docs/pages/*.md, each with front matter path, title, description, order and group (its part of the contents and of llms.txt).
 * Two more may be there. `toc: 3` is a page whose "###" are the names of a list's items: the contents list them too. `moved: yes` is a
 * page whose text went elsewhere: it is served at its old address, so that a link to one of its headings still leads on, and is in no
 * list, and no other page may link to it.
 */
function readPages() {
  return readdirSync(join(HERE, 'pages'))
    .filter((f) => f.endsWith('.md'))
    .sort()
    .map((f) => {
      const { meta, body } = frontMatter(readFileSync(join(HERE, 'pages', f), 'utf8'))
      for (const k of ['path', 'title', 'description', 'order', 'group']) if (!meta[k]) throw new Error(`docs/pages/${f}: front matter has no ${k}`)
      const may = { toc: '3', moved: 'yes' }
      for (const [k, v] of Object.entries(may)) if (meta[k] !== undefined && meta[k] !== v) throw new Error(`docs/pages/${f}: ${k} is ${v} or absent, not ${meta[k]}`)
      return { file: f, ...meta, ...Object.fromEntries(Object.keys(may).map((k) => [k, meta[k] !== undefined])), order: Number(meta.order), body }
    })
    .sort((a, b) => a.order - b.order)
}

/**
 * Every path a page links to on this origin must be a page that has not moved, a page's twin, a site file or a page of the app (whose
 * query is the app's); every fragment, a heading there.
 */
export function checkLinks(pages, files, documents) {
  const ids = new Map(pages.map((p) => [p.path, p.ids]))
  const moved = new Set(pages.filter((p) => p.moved).map((p) => p.path))
  for (const p of pages) {
    for (const m of p.markdown.matchAll(/\]\(([^)\s]+)\)/g)) {
      const href = m[1]
      if (/^(https?:|mailto:)/.test(href)) continue
      const [path, frag] = href.split('#')
      const target = path === '' ? p.path : path
      if (documents.includes(target.split('?')[0])) continue
      if (!files.has(target) && !ids.has(target) && !['/mcp', '/api/v1/agent'].includes(target)) throw new Error(`${p.file}: a link to ${href}, which the site does not have`)
      if (!p.moved && moved.has(target.replace(/\.md$/, ''))) throw new Error(`${p.file}: a link to ${href}, whose text has moved: link to where it is now`)
      if (frag !== undefined && ids.has(target) && !ids.get(target).has(frag)) throw new Error(`${p.file}: a link to ${href}, and ${target} has no heading #${frag}`)
    }
  }
}

export async function build() {
  const f = await loadFacts()
  const examples = JSON.parse(readFileSync(join(HERE, 'examples', 'tools.json'), 'utf8'))
  const live = await liveMcp()
  const origin = f.mcp.defaultPublicUrl.replace(/\/$/, '')
  f.live = { versions: live.versions.map((v) => `\`${v}\``).join(', '), latest: live.versions.at(-1), serverName: live.initialize.serverInfo.name, toolCount: live.tools.length }
  const all = blocks(f, live, examples.tools)
  const files = new Map()
  const add = (path, kind, type, body) => {
    if (files.has(path)) throw new Error(`two files at ${path}`)
    const buf = Buffer.isBuffer(body) ? body : Buffer.from(body, 'utf8')
    files.set(path, { kind, type, etag: etag(buf), ...(Buffer.isBuffer(body) ? { base64: body.toString('base64') } : { text: body }) })
  }

  // The stylesheet: the design system's own (fonts, tokens, components), the fonts under hashed names.
  const { t, viz } = buildCss(join(ROOT, 'design-system') + '/')
  let css = viz
  let bodyFont = null
  for (const font of t.type.fonts) {
    const bytes = readFileSync(join(ROOT, 'design-system', 'project', font.file))
    const name = basename(font.file).replace(/\.woff2$/, `.${sha(bytes).slice(0, 12)}.woff2`)
    add(`/docs/assets/fonts/${name}`, 'asset', 'font/woff2', bytes)
    css = css.split(`url("fonts/${basename(font.file)}")`).join(`url("fonts/${name}")`)
    if (font.family === t.type.families?.sans?.split(',')[0]?.replace(/"/g, '').trim() || (!bodyFont && !/mono/i.test(font.file))) bodyFont ??= `/docs/assets/fonts/${name}`
  }
  const cssPath = `/docs/assets/viz.${sha(css).slice(0, 12)}.css`
  // The fonts' licence (SIL OFL 1.1) goes with them, beside them, as it does in the design system (THIRD_PARTY.md).
  for (const f of readdirSync(join(ROOT, 'design-system', 'project', 'fonts')).filter((n) => /^OFL-.*\.txt$/.test(n)).sort()) add(`/docs/assets/fonts/${f}`, 'meta', 'text/plain; charset=utf-8', readFileSync(join(ROOT, 'design-system', 'project', 'fonts', f), 'utf8'))
  add(cssPath, 'asset', 'text/css; charset=utf-8', css)
  // Joined with a semicolon: each file is an IIFE, and `})()` followed by `(() => …` would call the first one's result.
  const js = `${readFileSync(join(ROOT, 'design-system', 'src', 'press.js'), 'utf8').trimEnd()};\n${readFileSync(join(HERE, 'assets', 'docs.js'), 'utf8')}`
  const jsPath = `/docs/assets/docs.${sha(js).slice(0, 12)}.js`
  add(jsPath, 'asset', 'text/javascript; charset=utf-8', js)

  // The pages, each as HTML and as its Markdown twin (the same expanded Markdown the HTML is rendered from). `pages` are those in the
  // contents and every other list; `served` has the ones that moved as well.
  const served = readPages().map((p) => {
    const markdown = expand(p.body, f, all)
    const r = render(markdown, { tocDepth: p.toc ? 3 : 2 })
    return { ...p, markdown, html: r.html, toc: r.toc, ids: r.ids }
  })
  const pages = served.filter((p) => !p.moved)
  for (const p of served) {
    if (!(p.path === '/docs' || p.path.startsWith('/docs/'))) throw new Error(`${p.file}: ${p.path} is outside /docs`)
    add(p.path, 'page', 'text/html; charset=utf-8', pageHtml(p, pages, { css: cssPath, js: jsPath, font: bodyFont, origin }, { moved: p.moved }))
    add(`${p.path}.md`, 'markdown', 'text/markdown; charset=utf-8', `# ${p.title}\n\n> ${p.description}\n\n${p.markdown.trim()}\n`)
  }

  // The docs' 404, for a browser that asks for an address under /docs/ that is no page (contracts/site.json `htmlNotFound`): the
  // contents, what happened, and where to go. The gateway puts the asked path and the nearest page where the comments mark.
  // The docs' 404 (contracts/site.json htmlNotFound), filled by the gateway: the asked path goes at <!--viz:path--> (the page's sub),
  // and the nearest page, by its title, at <!--viz:near--> as the first of the ways forward, each a standalone link (review 2, N1, N6).
  const SUB = 'This address is not a page of the documentation.'
  const missing = '<div class="vz-section"><p class="vz-text">It may have moved, or the address may be mistyped. The contents list every page.</p><ul class="vz-links"><!--viz:near--><li><a class="vz-link" href="/docs">Overview</a></li></ul></div>'
  const notFoundText = pageHtml({ path: '/docs/404', title: 'No page at this address', description: SUB, html: missing, toc: [] }, pages, { css: cssPath, js: jsPath, font: bodyFont, origin }, { notFound: true })
  const sub = `<p class="vz-page-sub">${SUB}</p>`
  if (notFoundText.split(sub).length !== 2) throw new Error('the 404 page: its sub is not where the path goes')
  const notFound = { type: 'text/html; charset=utf-8', text: notFoundText.replace(sub, '<p class="vz-page-sub"><code><!--viz:path--></code> is not a page.</p>'), titles: Object.fromEntries(pages.map((p) => [p.path, p.title])) }

  // `/` for an agent: what viz is and where everything is, as Markdown (contracts/site.json "negotiated").
  const home = expand(readFileSync(join(HERE, 'home.md'), 'utf8'), f, all)
  add('/index.md', 'markdown', 'text/markdown; charset=utf-8', `# viz\n\n> ${SUMMARY(origin, f.mcp.path)}\n\n${home.trim()}\n`)

  // llms.txt (llmstxt.org): the summary, then the pages by group, each linked as Markdown.
  const groups = [...new Set(pages.map((p) => p.group))]
  const llms = [`# viz`, '', `> ${SUMMARY(origin, f.mcp.path)}`, '', 'Every page below is also HTML at the same address without ".md". A request for any page with `Accept: text/markdown` gets the Markdown.', '']
  for (const g of groups) {
    llms.push(`## ${g}`, '')
    for (const p of pages.filter((x) => x.group === g)) llms.push(`- [${p.title}](${origin}${p.path}.md): ${p.description}`)
    llms.push('')
  }
  llms.push('## Machine-readable', '', `- [OpenAPI 3.1](${origin}/openapi.json): every HTTP API`, `- [MCP tools](${origin}/docs/mcp/tools.json): the tools/list answer, with input schemas`, `- [API catalog](${origin}/.well-known/api-catalog): RFC 9727`, `- [MCP server card](${origin}/mcp/server-card): experimental (SEP-2127)`, '')
  add('/llms.txt', 'markdown', 'text/markdown; charset=utf-8', llms.join('\n'))

  // robots.txt and sitemap.xml.
  const serve = JSON.parse(readFileSync(join(ROOT, 'app', 'serve.json'), 'utf8'))
  const robots = [
    '# viz (generated by docs/build.mjs; design/DECISIONS.md D98)',
    '# Content-Signal (D98): the content may be used for search and to answer questions, not to train models.',
    'User-agent: *',
    'Content-Signal: search=yes, ai-input=yes, ai-train=no',
    'Allow: /docs',
    'Allow: /index.md',
    'Allow: /llms.txt',
    'Allow: /openapi.json',
    'Allow: /schema/',
    'Allow: /mcp/server-card',
    'Allow: /.well-known/api-catalog',
    ...f.gateway.apiRoots.prefixes.filter((x) => x !== '/.well-known/').map((x) => `Disallow: ${x}`),
    ...f.gateway.apiRoots.exact.map((x) => `Disallow: ${x}`),
    ...serve.documents.filter((d) => d !== '/').map((d) => `Disallow: ${d}`),
    '',
    `Sitemap: ${origin}/sitemap.xml`,
    '',
  ].join('\n')
  add('/robots.txt', 'meta', 'text/plain; charset=utf-8', robots)
  add('/sitemap.xml', 'meta', 'application/xml; charset=utf-8', `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${pages.map((p) => `  <url><loc>${origin}${p.path}</loc></url>`).join('\n')}\n</urlset>\n`)

  // The machine-readable files.
  add('/openapi.json', 'api', 'application/json', JSON.stringify(f.openapi))
  add('/docs/mcp/tools.json', 'api', 'application/json', JSON.stringify({ comment: `The tools/list answer of ${origin}${f.mcp.path} for a credential that holds every scope the MCP surface honours, with each tool's scopes. Generated from the server's own code by docs/build.mjs.`, protocolVersions: live.versions, serverInfo: live.initialize.serverInfo, tools: live.tools.map((x) => ({ ...x, scopes: f.mcp.tools.find((y) => y.name === x.name).scopes })), resources: live.resources, resourceTemplates: live.templates, prompts: live.prompts }, null, 1))
  // The JSON Schemas viz publishes (D124), each at the address its own `$id` names, whole and by part: a file that names its schema can
  // be checked by a program that has only the file. An `$id` outside the site's paths is refused below, as any path is.
  for (const kind of f.dashboard.schemaKinds) {
    const { schema } = f.dashboard.getSchema(kind)
    const id = new URL(schema.$id)
    if (id.origin !== origin) throw new Error(`the schema of ${kind} names ${id.origin}, which is not this site`)
    add(id.pathname, 'api', 'application/schema+json', JSON.stringify(schema, null, 1))
  }
  const card = {
    $schema: 'https://static.modelcontextprotocol.io/schemas/v1/server-card.schema.json',
    name: 'sh.bitcru.viz/viz',
    version: live.initialize.serverInfo.version,
    title: live.initialize.serverInfo.title,
    description: 'Metrics, traces, logs, dashboards and monitors: query, read dashboards, propose changes.',
    websiteUrl: `${origin}/docs/mcp`,
    remotes: [{ type: 'streamable-http', url: `${origin}${f.mcp.path}`, supportedProtocolVersions: live.versions }],
  }
  if (card.description.length > 100) throw new Error('the server card description is over 100 characters')
  add('/mcp/server-card', 'card', 'application/mcp-server-card+json', JSON.stringify(card, null, 1))
  const catalog = {
    linkset: [
      { anchor: `${origin}/api/v1/control`, 'service-desc': [{ href: `${origin}/api/v1/control/openapi.json`, type: 'application/json' }], 'service-doc': [{ href: `${origin}/docs/control`, type: 'text/html' }] },
      { anchor: `${origin}/api/v1/monitors`, 'service-desc': [{ href: `${origin}/openapi.json`, type: 'application/json' }], 'service-doc': [{ href: `${origin}/docs/monitors`, type: 'text/html' }] },
      { anchor: `${origin}/api/v1/query`, 'service-desc': [{ href: `${origin}/openapi.json`, type: 'application/json' }], 'service-doc': [{ href: `${origin}/docs/query`, type: 'text/html' }] },
      { anchor: `${origin}/api/v1/write`, 'service-desc': [{ href: `${origin}/openapi.json`, type: 'application/json' }], 'service-doc': [{ href: `${origin}/docs/ingest`, type: 'text/html' }] },
      { anchor: `${origin}/api/v1/agent`, 'service-desc': [{ href: `${origin}/openapi.json`, type: 'application/json' }], 'service-doc': [{ href: `${origin}/docs/mcp#rest-mirror`, type: 'text/html' }] },
      { anchor: `${origin}${f.mcp.path}`, 'service-doc': [{ href: `${origin}/docs/mcp`, type: 'text/html' }], describedby: [{ href: `${origin}/mcp/server-card`, type: 'application/mcp-server-card+json' }] },
    ],
  }
  add('/.well-known/api-catalog', 'catalog', 'application/linkset+json; profile="https://www.rfc-editor.org/info/rfc9727"', JSON.stringify(catalog, null, 1))

  // Where the address leads that an error gives as its `type` (contracts/site.json `problems`): to the row of its code.
  const { prefix, page } = f.site.problems
  const explained = pages.find((p) => p.path === page)
  const problems = Object.fromEntries([...new Set([...f.errors.control, ...f.errors.mcp].map((e) => e.code))].sort().map((code) => {
    if (!explained?.ids.has(codeId(code))) throw new Error(`${page} has no row for the code ${code}, and an error names ${prefix}${code}`)
    return [code, `${page}#${codeId(code)}`]
  }))

  checkLinks(served, files, serve.documents)
  const site = f.site
  const inside = (p) => site.prefixes.some((x) => p.startsWith(x) || `${p}/` === x) || site.exact.includes(p)
  for (const p of files.keys()) if (!inside(p)) throw new Error(`${p} is outside the public site's paths (contracts/site.json)`)
  for (const p of site.exact) if (!files.has(p)) throw new Error(`contracts/site.json names ${p}, which this build does not make`)

  return {
    comment: 'Generated by docs/build.mjs from docs/pages, docs/home.md, the design system and the code it documents; do not edit (npm run build in docs/). Served by viz-gateway (deploy/gateway/src/site.ts; design/DECISIONS.md D98).',
    v: 1,
    origin,
    pages: pages.map((p) => p.path),
    files: Object.fromEntries([...files.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))),
    notFound,
    problems,
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const out = `${JSON.stringify(await build(), null, 1)}\n`
  const target = join(HERE, 'site.json')
  if (process.argv.includes('--check')) {
    let have = ''
    try {
      have = readFileSync(target, 'utf8')
    } catch {}
    if (have !== out) {
      console.error('docs/site.json is not what docs/build.mjs builds from the current sources: run npm run build in docs/ and commit it')
      process.exit(1)
    }
    console.log('docs/site.json is current')
  } else {
    writeFileSync(target, out)
    console.log(`wrote docs/site.json (${out.length} bytes)`)
  }
}

export { plain }
