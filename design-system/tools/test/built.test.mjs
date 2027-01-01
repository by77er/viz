// What the builds write, read back: the styles as they ship (tools/css.mjs), and the screens and previews made from src/parts.mjs.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import * as csstree from 'css-tree'
import { parse } from 'parse5'
import { buildCss } from '../css.mjs'
const root = new URL('../..', import.meta.url).pathname

test('what is set in the mono is drawn sign by sign: no ligature for >=, != or ->', () => {
  const { t, viz } = buildCss(root), left = []
  const mono = t.type.groups.flatMap((g) => g.styles.filter((s) => (s.family ?? g.family) === 'mono').map((s) => s.name))
  let seen = 0
  csstree.walk(csstree.parse(viz), { visit: 'Rule', enter(rule) {
    let face = '', ligatures = 'normal'
    for (const d of rule.block.children) { if (d.type !== 'Declaration') continue
      const v = csstree.generate(d.value), style = v.match(/^var\(--text-([a-z-]+)\)$/)?.[1]
      if (d.property === 'font' && style) [face, ligatures] = [mono.includes(style) ? 'mono' : 'sans', 'normal'] // `font` sets everything of the font anew
      if (d.property === 'font-family') face = v === 'var(--font-mono)' ? 'mono' : 'sans'
      if (d.property === 'font-variant-ligatures') ligatures = v }
    if (face !== 'mono') return
    seen++; if (ligatures !== 'none') left.push(csstree.generate(rule.prelude))
  } })
  assert.deepEqual(left, [], 'rules that set the mono and leave its ligatures')
  assert.ok(seen >= 20, `${seen} rules set the mono`)
})

test('an act that ends a sentence is parted from it by an en space, so it stands where lines begin when it wraps', () => {
  const pages = ['dist/preview', ...readdirSync(join(root, 'reviews')).filter((d) => /^system-v\d+$/.test(d)).map((d) => join('reviews', d, 'compositions'))]
    .filter((d) => existsSync(join(root, d))).flatMap((d) => readdirSync(join(root, d)).filter((f) => f.endsWith('.html')).map((f) => join(d, f)))
  const classes = (e) => (e.attrs?.find((a) => a.name === 'class')?.value ?? '').split(/\s+/), wrong = []
  let seen = 0
  for (const page of pages) { const walk = (e) => { for (const c of e.childNodes ?? []) walk(c)
    if (!classes(e).some((c) => c === 'vz-head-line' || c === 'vz-help')) return
    e.childNodes.forEach((c, i) => { if (c.tagName !== 'button' || !classes(c).includes('vz-button') || i === 0) return
      seen++; const before = e.childNodes[i - 1]
      if (before.nodeName !== '#text' || !before.value.endsWith('\u2002')) wrong.push(`${page}: "${c.childNodes[0]?.value ?? ''}"`) }) }
    walk(parse(readFileSync(join(root, page), 'utf8'))) }
  assert.deepEqual(wrong, [])
  assert.ok(seen >= 4, `${seen} acts end a sentence`)
})

test('an icon that an example brings with it is the one of src/icons.svg', () => {
  const symbols = (s) => [...s.matchAll(/<symbol id="([\w-]+)"[\s\S]*?<\/symbol>/g)].map((m) => [m[1], m[0]]), ours = new Map(symbols(readFileSync(join(root, 'src/icons.svg'), 'utf8')))
  let seen = 0
  for (const n of readdirSync(join(root, 'project/components'))) { const f = join(root, 'project/components', n, 'preview.html'); if (!existsSync(f)) continue
    const page = readFileSync(f, 'utf8'), brought = new Map(symbols(page)); seen += brought.size
    for (const [id, s] of brought) assert.equal(s, ours.get(id), `${n}: ${id}`)
    for (const [, id] of page.matchAll(/<use href="#(i-[\w-]+)"/g)) assert.ok(brought.has(id), `${n} uses ${id} and does not bring it`) }
  assert.ok(seen > ours.size, `${seen} symbols in the examples`)
})
