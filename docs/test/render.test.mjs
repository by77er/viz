// The renderer and the build refuse what they do not know, and docs/site.json is what the sources build (docs/README.md).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import vm from 'node:vm'
import { render, inline, parse, frontMatter } from '../lib/markdown.mjs'
import { blocks, expand } from '../lib/generate.mjs'
import { loadFacts, liveMcp } from '../lib/sources.mjs'
import { build } from '../build.mjs'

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
  assert.throws(() => frontMatter('---\nNot A Key\n---\nbody'), /front matter/)
  assert.throws(() => render('# A second title\n'))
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
  // A limit added to the code with no words for it, or words for a limit the code dropped, stops the build.
  const added = { ...f, mcp: { ...f.mcp, limits: { ...f.mcp.limits, aNewLimit: 1 } } }
  assert.throws(() => blocks(added, live, examples)['mcp-limits'](), /aNewLimit/)
  const [first] = Object.keys(f.mcp.limits)
  const dropped = { ...f, mcp: { ...f.mcp, limits: Object.fromEntries(Object.entries(f.mcp.limits).filter(([k]) => k !== first)) } }
  assert.throws(() => blocks(dropped, live, examples)['mcp-limits'](), new RegExp(first))
  // A tool with no example stops the catalog.
  const noExample = Object.fromEntries(Object.entries(examples).slice(1))
  assert.throws(() => blocks(f, live, noExample)['tool-catalog'](), /has no example for/)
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

test('every page is the design system and nothing else: one stylesheet, one deferred script, no inline style or script', () => {
  const site = JSON.parse(readFileSync(join(HERE, 'site.json'), 'utf8'))
  for (const path of site.pages) {
    const html = site.files[path].text
    assert.equal((html.match(/<link rel="stylesheet"/g) ?? []).length, 1, path)
    assert.equal((html.match(/<script /g) ?? []).length, 1, path)
    assert.match(html, /<script src="\/docs\/assets\/[^"]+\.js" defer><\/script>/, path)
    assert.ok(!/\sstyle=|<style|\son[a-z]+=/.test(html), `${path} has inline style or a handler`)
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
  const window = {}
  const context = vm.createContext({ window, document: { querySelectorAll: (s) => (s === 'button[data-copy]' ? [button] : []) }, navigator: { clipboard: { writeText: async (t) => copied.push(t) } }, addEventListener: (t) => listeners.push([t]), setTimeout, clearTimeout })
  vm.runInContext(site.files[path].text, context)
  assert.equal(window.vzPress, true, 'press.js ran')
  assert.equal(button.hidden, false, 'docs.js ran and showed the button')
  assert.equal(button.attrs['aria-label'], 'Copy: Claude Code')
  await listeners.find(([t]) => t === 'click')[1]()
  await new Promise((r) => setImmediate(r))
  assert.deepEqual(copied, ['claude mcp add viz'])
  assert.equal(button.textContent, 'Copied')
})
