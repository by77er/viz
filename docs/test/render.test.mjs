// The renderer and the build refuse what they do not know, and docs/site.json is what the sources build (docs/README.md).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import vm from 'node:vm'
import { render, inline, parse, frontMatter } from '../lib/markdown.mjs'
import { blocks, expand } from '../lib/generate.mjs'
import { loadFacts, liveMcp } from '../lib/sources.mjs'
import { build, checkLinks } from '../build.mjs'

const HERE = new URL('..', import.meta.url).pathname

test('text is escaped everywhere: prose, code spans, code blocks, tables and link text', () => {
  const evil = '<script>alert(1)</script> & "q" \'s\''
  const { html } = render(`${evil}\n\n## A <b>head</b>\n\n\`${evil}\`\n\n| a | b |\n|---|---|\n| ${evil.replace(/\|/g, '')} | [${'<i>x</i>'}](/docs) |\n\n\`\`\`sh\n${evil}\n\`\`\`\n`)
  assert.ok(!/<script|<b>|<i>/.test(html), html)
  assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt; &amp; &quot;q&quot; &#39;s&#39;'))
  assert.ok(html.includes('<h2 class="vz-section-title" id="a-b-head-b">A &lt;b&gt;head&lt;/b&gt;</h2>'))
})

test('a raw HTML line is text, not markup', () => {
  const { html } = render('<div onclick="x()">hi</div>\n')
  assert.equal(html, '<div class="vz-section"><p class="vz-text">&lt;div onclick=&quot;x()&quot;&gt;hi&lt;/div&gt;</p></div>')
})

test('links must be absolute, a path or a fragment: no javascript: or data: URLs', () => {
  for (const href of ['javascript:alert(1)', 'data:text/html,x', 'relative/page', 'vbscript:x']) assert.throws(() => inline(`[x](${href})`), /must be absolute/, href)
  assert.equal(inline('[x](/docs/mcp#tools)'), '<a class="vz-link" href="/docs/mcp#tools">x</a>')
  assert.equal(inline('[x](https://example.com/?a=1&b=2)'), '<a class="vz-link" href="https://example.com/?a=1&amp;b=2">x</a>')
})

test('structure the renderer does not know is refused, not passed through', () => {
  assert.throws(() => render('## A\n\n## A\n'), /two headings with the id a/)
  assert.throws(() => render('### Before any section\n'), /### before any ##/)
  assert.throws(() => inline('an `unclosed span'), /unclosed code span/)
  assert.throws(() => inline('an **unclosed strong'), /unclosed \*\*/)
  for (const t of ['press *Tell*, then', '*x*', 'the **bold** and the *leaning one*']) assert.throws(() => inline(t), /is not rendered/, t)
  assert.equal(inline('2 * 3 * 4, `*a*`, \\*b\\* and every *'), '2 * 3 * 4, <code>*a*</code>, *b* and every *')
  assert.throws(() => frontMatter('---\nNot A Key\n---\nbody'), /front matter/)
  assert.throws(() => render('# A second title\n'))
})

test('a numbered list counts from 1, so that a sentence that begins with a status is not read as one', () => {
  assert.deepEqual(parse('1. One\n2. Two\n').map((b) => [b.type, b.items.length]), [['ol', 2]])
  for (const md of ['401. The key has a typing error.\n', '1. One\n3. Three\n', '2. Two\n']) assert.throws(() => parse(md), /a numbered list counts 1, 2, 3/, md)
  assert.equal(render('Status 401. The key has a typing error.\n').html, '<div class="vz-section"><p class="vz-text">Status 401. The key has a typing error.</p></div>')
})

test('a code block keeps its text byte for byte, and has a label and a Copy button that only the script shows', () => {
  const text = 'curl -sS "https://viz.bitcru.sh/api/v1/query?q=a&b" \\\n  -H \'Authorization: Bearer $VIZ_KEY\''
  const [b] = parse('```sh title=Run_a_query check=curl\n' + text + '\n```\n')
  assert.equal(b.text, text)
  assert.deepEqual(b.attrs, { title: 'Run_a_query', check: 'curl' })
  const { html } = render('```sh title=Run_a_query\n' + text + '\n```\n')
  assert.ok(html.includes('<span class="vz-label">Run a query</span>'))
  assert.ok(html.includes('data-copy hidden>Copy</button>'))
  const code = /<code>([\s\S]*)<\/code>/.exec(html)[1]
  assert.equal(code.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>'), text)
})

test('a substitution that names nothing, and a generated block that is not described, fail the build', async () => {
  const f = await loadFacts()
  const live = await liveMcp()
  const examples = JSON.parse(readFileSync(join(HERE, 'examples', 'tools.json'), 'utf8')).tools
  const all = blocks(f, live, examples)
  assert.throws(() => expand('{{n:mcp.limits.noSuchLimit}}', f, all), /no fact at mcp\.limits\.noSuchLimit/)
  assert.throws(() => expand('{{block:no-such-block}}', f, all), /no generated block/)
  assert.throws(() => expand('{{x:mcp}}', f, all), /unknown substitution/)
  assert.throws(() => expand('{{ n:mcp.limits }}', f, all), /unknown substitution/)
  assert.equal(expand('It is {{ $value }} degrees at {{ $labels.job }}.', f, all), 'It is {{ $value }} degrees at {{ $labels.job }}.', "a template of Prometheus' is shown as it is")
  // a list of names comes from the code: the tools that write are the registry's, so a tool added, renamed or split needs no edit here
  const writes = f.mcp.tools.filter((t) => !t.readOnly).map((t) => '`' + t.name + '`')
  assert.ok(writes.length >= 2)
  assert.equal(expand('{{codes:mcp.writeTools}}', f, all), `${writes.slice(0, -1).join(', ')} and ${writes.at(-1)}`)
  assert.throws(() => expand('{{codes:mcp.limits}}', f, all), /needs a list/)
  assert.throws(() => expand('{{v:mcp.writeTools}}', f, all), /needs one value/, 'a list written as one value has no spaces')
  // A limit added to the code with no words for it, or words for a limit the code dropped, stops the build.
  const added = { ...f, mcp: { ...f.mcp, limits: { ...f.mcp.limits, aNewLimit: 1 } } }
  assert.throws(() => blocks(added, live, examples)['mcp-limits'](), /aNewLimit/)
  const [first] = Object.keys(f.mcp.limits)
  const dropped = { ...f, mcp: { ...f.mcp, limits: Object.fromEntries(Object.entries(f.mcp.limits).filter(([k]) => k !== first)) } }
  assert.throws(() => blocks(dropped, live, examples)['mcp-limits'](), new RegExp(first))
  // So does a code of the control plane or of the agents' tools without words on what to do, and words for a code that is gone.
  const errors = (control) => ({ ...f, errors: { ...f.errors, control } })
  assert.throws(() => blocks(errors([...f.errors.control, { code: 'a-new-refusal', statuses: [409] }]), live, examples), /no words for a-new-refusal/)
  assert.throws(() => blocks(errors(f.errors.control.filter((e) => e.code !== 'stale-version')), live, examples), /no error has the code stale-version/)
  // A tool with no example yet is still in the catalog, from its schema, without an example (examples.test marks it as to do):
  // the catalog follows the server's tools, so a regeneration is enough when one is added.
  const [firstTool] = Object.keys(examples)
  const noExample = Object.fromEntries(Object.entries(examples).filter(([k]) => k !== firstTool))
  const catalog = blocks(f, live, noExample)['tool-catalog']()
  const entry = catalog.split('\n### ').find((x) => x.includes(`{#${firstTool}}`))
  assert.ok(entry, `${firstTool} is in the catalog`)
  assert.ok(!entry.includes('Example arguments') && entry.includes('fold=Show_the_input_schema'), `${firstTool} has its schema and no example`)
})

test('the value of a label and of a metadata entry share a row while they have one limit, and stand in two when the deployment stores longer ones', async () => {
  const f = await loadFacts()
  const live = await liveMcp()
  const examples = JSON.parse(readFileSync(join(HERE, 'examples', 'tools.json'), 'utf8')).tools
  const rows = (maxMetadataValue) => blocks({ ...f, limits: { ...f.limits, log: { ...f.limits.log, maxMetadataValue } } }, live, examples)['log-limits']().split('\n').filter((l) => l.includes('The value of a'))
  assert.deepEqual(rows(8192).map((l) => l.replace(/\s+/g, ' ')), ['| The value of a label, or of a metadata entry | 8 KiB |'])
  assert.deepEqual(rows(65_535).map((l) => l.replace(/\s+/g, ' ')), ['| The value of a label | 8 KiB |', '| The value of a metadata entry (in OTLP, an attribute) | 65,535 bytes |'])
})

test('a row that explains a code can be led to: it has an id of its own, the first of them where two tables of the page have the code', () => {
  const { html, ids } = render('## A\n\n| Code | What to do |\n|---|---|\n| `not-found` | Look |\n| `bad_data` | Mend `it` |\n| `a` or `b` | Choose |\n\n## B\n\n| Code | Status |\n|---|---|\n| `not-found` | `404` |\n| `internal` | `500` |\n\n| Name | Value |\n|---|---|\n| `limit` | 1 |\n')
  assert.deepEqual([...html.matchAll(/<tr id="([^"]+)"><td data-key><code>([^<]+)<\/code>/g)].map((m) => [m[1], m[2]]), [['code-not-found', 'not-found'], ['code-bad_data', 'bad_data'], ['code-internal', 'internal']])
  assert.equal(html.match(/<tr id=/g).length, 3, 'a row of two codes, and a table of something else, have none')
  for (const id of ['code-not-found', 'code-bad_data', 'code-internal']) assert.ok(ids.has(id), `a link to #${id} is held to it`)
})

test('a link leads to a page, a heading there, a file of the site or a page of the app, and never to a page that has moved', () => {
  const page = (path, markdown, more) => ({ file: `${path.slice(6)}.md`, path, markdown, ids: new Set(['here']), moved: false, ...more })
  const check = (href, from = '/docs/a') =>
    checkLinks([page('/docs/a', from === '/docs/a' ? `[x](${href})` : ''), page('/docs/old', from === '/docs/old' ? `[x](${href})` : '', { moved: true })], new Map(['/docs/a', '/docs/a.md', '/docs/old', '/docs/old.md', '/openapi.json'].map((p) => [p, {}])), ['/', '/dashboards'])
  for (const href of ['/docs/a', '#here', '/docs/a#here', '/docs/a.md', '/openapi.json', '/', '/dashboards', '/dashboards?id=demo_room', 'https://example.com/x']) check(href)
  check('#here', '/docs/old')
  const refused = { '/docs/b': /does not have/, '/dashboard': /does not have/, '/dashboards/x': /does not have/, '#there': /no heading #there/, '/docs/a#there': /no heading #there/, '/docs/old': /has moved/, '/docs/old#here': /has moved/, '/docs/old.md': /has moved/ }
  for (const [href, why] of Object.entries(refused)) assert.throws(() => check(href), why, href)
})

test('a page that moved answers at its old address, leads on from each of its headings, and is in no list', () => {
  const site = JSON.parse(readFileSync(join(HERE, 'site.json'), 'utf8'))
  const path = '/docs/dashboards-and-monitors'
  // The headings that the page had while it was one, until January 2027: others link to them.
  const was = ['dashboards', 'change', 'proposals', 'dashboard-routes', 'monitors', 'backtest', 'on-call', 'monitor-routes', 'notifications', 'receivers', 'dead-mans-switch', 'delivery', 'receive']
  const { text } = site.files[path]
  for (const id of was) {
    assert.ok(text.includes(` id="${id}"`), `no heading #${id}`)
    assert.match(text.split(` id="${id}"`)[1].split(/<h[23] /)[0], /<a class="vz-link" href="\/docs\/(dashboards|monitors|notifications|reference)["#]/, `#${id} leads nowhere`)
  }
  assert.ok(text.includes('<meta name="robots" content="noindex">') && !text.includes('rel="canonical"'), 'a search engine is to forget it')
  assert.ok(site.files[`${path}.md`].text.includes('](/docs/notifications#receive)'), 'an agent that kept its address finds the way too')
  assert.ok(!site.pages.includes(path) && !(path in site.notFound.titles))
  for (const [file, { text: t = '' }] of Object.entries(site.files)) if (!file.startsWith(path)) assert.ok(!t.includes(path), `${file} names it`)
  for (const p of site.pages) assert.ok(!site.files[p].text.includes('name="robots"'), `${p} is for a search engine to keep`)
})

test('docs/site.json is what docs/build.mjs builds from the sources now (run npm run build in docs/ when this fails)', async () => {
  const have = readFileSync(join(HERE, 'site.json'), 'utf8')
  const out = `${JSON.stringify(await build(), null, 1)}\n`
  if (have !== out) {
    const a = JSON.parse(have).files
    const b = JSON.parse(out).files
    const differ = [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => JSON.stringify(a[k]) !== JSON.stringify(b[k]))
    assert.fail(`docs/site.json is stale; these files differ: ${differ.join(', ')}`)
  }
})

test('a heading that an address names is marked, at each level that has addresses', () => {
  const site = JSON.parse(readFileSync(join(HERE, 'site.json'), 'utf8'))
  const [, css] = Object.entries(site.files).find(([path]) => /^\/docs\/assets\/viz\.[0-9a-f]+\.css$/.test(path))
  const marked = [...css.text.matchAll(/(?:@media ([^{]*?) ?\{ ?)?\.vz-docs-page :is\(([^)]*)\):target ?\{([^}]*)\}/g)].map((m) => ({ where: m[1] ?? '', on: m[2].split(/, ?/).map((c) => c.slice(1)).sort().join(' '), how: m[3] }))
  const { html } = render('## One {#one}\n\n### Two {#two}\n')
  const headings = [...html.matchAll(/<h[23] class="([^"]*)" id=/g)].map((m) => m[1]).sort().join(' ')
  assert.deepEqual(marked.map((m) => [m.where, m.on]), [['', headings], ['(forced-colors: active)', headings], ['print', headings]])
  assert.match(marked[0].how, /background: ?var\(--rule\)/)
  assert.match(marked[1].how, /outline: ?var\(--stroke\) solid/, 'fills and shadows are gone where colors are forced')
  // A browser prints the shadow and leaves out the fill: half a mark.
  assert.match(marked[2].how, /background: ?none; ?box-shadow: ?none/)
})

test('every page is the design system and nothing else: one stylesheet, one deferred script, no inline style or script', () => {
  const site = JSON.parse(readFileSync(join(HERE, 'site.json'), 'utf8'))
  // The pages, and the docs' 404 (served for a browser that asks for no page; the gateway fills in its two marks).
  assert.ok(site.notFound.text.includes('<!--viz:path-->') && site.notFound.text.includes('<!--viz:near-->'), 'the 404 page has its two marks')
  assert.deepEqual(Object.keys(site.notFound.titles), site.pages, 'the 404 can name every page by its title')
  // the bar marks the section a page is in (review 2, N11)
  assert.ok(site.files['/docs/errors-and-limits'].text.includes('<a href="/docs" aria-current="true">Documentation</a><a href="/docs/mcp">MCP</a>'))
  assert.ok(site.files['/docs/mcp/tools'].text.includes('<a href="/docs">Documentation</a><a href="/docs/mcp" aria-current="true">MCP</a>'))
  assert.ok(site.files['/docs'].text.includes('<a href="/docs" aria-current="page">Documentation</a>'))
  assert.ok(/<ul class="vz-links"><!--viz:near--><li><a class="vz-link" href="\/docs">Overview<\/a><\/li><\/ul>/.test(site.notFound.text), 'the ways forward are standalone links (review 2, N1)')
  assert.ok(!site.notFound.text.includes('rel="canonical"') && !site.notFound.text.includes('This page as Markdown'), 'the 404 names no address of its own')
  for (const [path, html] of [...site.pages.map((p) => [p, site.files[p].text]), ['the 404 page', site.notFound.text]]) {
    assert.equal((html.match(/<link rel="stylesheet"/g) ?? []).length, 1, path)
    assert.equal((html.match(/<script /g) ?? []).length, 1, path)
    assert.match(html, /<script src="\/docs\/assets\/[^"]+\.js" defer><\/script>/, path)
    assert.ok(!/\sstyle=|<style|\son[a-z]+=/.test(html), `${path} has inline style or a handler`)
    // What the `Link` header says, for who has only the document (docs/pages/22-agents.md; DOC-F19).
    for (const [rel, href] of [['describedby', '/llms.txt'], ['service-doc', '/docs/mcp'], ['service-desc', '/openapi.json'], ['api-catalog', '/.well-known/api-catalog']]) {
      assert.match(html, new RegExp(`<link rel="${rel}"[^>]* href="${href}">`), `${path} names ${href}`)
    }
    for (const m of html.matchAll(/class="([^"]+)"/g)) for (const c of m[1].split(' ')) assert.match(c, /^vz($|-)/, `${path}: class ${c}`)
  }
})

test('the page script runs: the press state and the Copy buttons both start, and a Copy button is shown and copies its block', async () => {
  const site = JSON.parse(readFileSync(join(HERE, 'site.json'), 'utf8'))
  const path = /<script src="([^"]+)"/.exec(site.files['/docs/mcp'].text)[1]
  const listeners = []
  const copied = []
  const button = { hidden: true, textContent: 'Copy', attrs: {}, setAttribute(k, v) { this.attrs[k] = v }, addEventListener: (t, f) => listeners.push([t, f]) }
  const figure = { querySelector: (s) => (s === 'pre code' ? { textContent: 'claude mcp add viz' } : null) }
  button.closest = () => figure
  button.parentElement = { querySelector: () => ({ textContent: 'Claude Code' }) }
  // The contents (folded: their summary is drawn), with "Close contents" and one link; two code blocks, one that overflows.
  class Element {}
  const pre = (scrollWidth) => ({ scrollWidth, clientWidth: 100, dataset: {}, attrs: { tabindex: '0', role: 'region', 'aria-label': 'Shell code' }, getAttribute(k) { return this.attrs[k] ?? null }, setAttribute(k, v) { this.attrs[k] = v }, removeAttribute(k) { delete this.attrs[k] } })
  const pres = [pre(100), pre(400)]
  let focused = false
  const summary = { focus: () => (focused = true) }
  const close = { hidden: true, on: {}, addEventListener(t, f) { this.on[t] = f } }
  const nav = { on: {}, addEventListener(t, f) { this.on[t] = f } }
  const toc = { open: true, querySelector: (s) => (s === 'summary' ? summary : s === 'button[data-close-contents]' ? close : s === 'nav' ? nav : null) }
  const link = Object.assign(new Element(), { closest: (s) => (s === 'a' ? link : null) })
  const window = {}
  const document = { querySelectorAll: (s) => (s === 'button[data-copy]' ? [button] : s === '.vz-docs-code pre' ? pres : []), querySelector: (s) => (s === 'details.vz-docs-toc' ? toc : null), addEventListener: () => {} }
  const context = vm.createContext({ window, document, Element, getComputedStyle: () => ({ display: 'flex' }), navigator: { clipboard: { writeText: async (t) => copied.push(t) } }, addEventListener: (t) => listeners.push([t]), setTimeout, clearTimeout })
  vm.runInContext(site.files[path].text, context)
  assert.equal(window.vzPress, true, 'press.js ran')
  assert.equal(button.hidden, false, 'docs.js ran and showed the button')
  assert.equal(button.attrs['aria-label'], 'Copy: Claude Code')
  await listeners.find(([t]) => t === 'click')[1]()
  await new Promise((r) => setImmediate(r))
  assert.deepEqual(copied, ['claude mcp add viz'])
  assert.equal(button.textContent, 'Copied')
  // A block that fits is no Tab stop and no region; one that scrolls keeps both, and its name.
  assert.deepEqual(pres[0].attrs, {}, 'a block that fits')
  assert.deepEqual(pres[1].attrs, { tabindex: '0', role: 'region', 'aria-label': 'Shell code' }, 'a block that scrolls')
  // "Close contents" is shown, closes the contents and gives the focus back to their summary; following a link closes them too.
  assert.equal(close.hidden, false, 'Close contents is shown')
  close.on.click()
  assert.equal(toc.open, false)
  assert.equal(focused, true)
  toc.open = true
  nav.on.click({ target: link })
  assert.equal(toc.open, false, 'following a link of the folded contents closes them')
})

test('the forms the design review asked for: tables that fold with numbers set as numbers, code spans that break at their joints, a folded block, the contents to ###', () => {
  const t = render('| Limit | Value | Requests |\n|---|---|---|\n| How long a **refresh** token is kept | 10 min | 1,200 |\n| Body | 8 KiB | 60 |\n').html
  assert.ok(t.includes('<table class="vz-table vz-docs-table" data-fold>'), t)
  assert.ok(t.includes('<td data-key>How long a <strong>refresh</strong> token is kept</td>'), 'the first cell is the key')
  assert.ok(t.includes('<td data-label="Value">10 min</td>'), 'a cell with a unit is text, under its column name')
  assert.ok(t.includes('<th scope="col" class="vz-label vz-right">Requests</th>') && t.includes('<td data-label="Requests" class="vz-num vz-right">1,200</td>'), 'a column of bare numbers is numbers, aligned right')
  assert.ok(!t.includes('<th scope="col" class="vz-label vz-right">Value</th>'), 'a mixed column is not')
  const url = inline('`https://viz.bitcru.sh/.well-known/oauth-protected-resource/mcp?a=1&b=2`')
  assert.equal(url.replace(/<wbr>/g, ''), '<code>https://viz.bitcru.sh/.well-known/oauth-protected-resource/mcp?a=1&amp;b=2</code>', 'the text is unchanged')
  assert.ok(url.includes('/<wbr>mcp?<wbr>a=1&amp;<wbr>b=2'), url)
  assert.ok(!/[a-z]<wbr>[a-z]/.test(url), 'never inside a word')
  assert.ok(url.startsWith('<code>https://viz.bitcru.sh/<wbr>') && !/\.<wbr>/.test(url), 'never inside an origin (review 2, N9)')
  const date = inline('`MCP-Protocol-Version: 2025-06-18`')
  assert.ok(date.includes('<span class="vz-docs-nowrap">2025-06-18</span>'), date)
  assert.equal(date.replace(/<[^>]+>/g, ''), 'MCP-Protocol-Version: 2025-06-18', 'the copied text is unchanged')
  assert.equal(inline('`/api/v1/query`'), '<code>/api/v1/query</code>', 'a short span is left alone')
  const fold = render('```json fold=Show_the_input_schema_(JSON)\n{}\n```\n').html
  assert.ok(fold.includes('<details class="vz-details vz-docs-fold"><summary>Show the input schema (JSON)</summary><figure class="vz-docs-code"><figcaption class="vz-docs-code-head"><span class="vz-label">JSON</span>'), fold)
  assert.ok(fold.includes('<pre tabindex="0" role="region" aria-label="JSON code">'))
  assert.throws(() => render('```json fold=1\n{}\n```\n'), /fold=<what the summary says, as an action>/)
  const md = '## Tools\n\n### One {#one}\n\nx\n\n### Two {#two}\n\ny\n'
  assert.deepEqual(render(md).toc.map((x) => x.id), ['tools'])
  assert.deepEqual(render(md, { tocDepth: 3 }).toc.map((x) => [x.id, x.level]), [['tools', 2], ['one', 3], ['two', 3]])
  assert.ok(render(md, { tocDepth: 3 }).html.includes('<h3 class="vz-docs-h3 vz-docs-item" id="one">'), 'on a page of items each item is a heading (review 2, N10)')
  assert.ok(render(md).html.includes('<h3 class="vz-docs-h3" id="one">'))
})
