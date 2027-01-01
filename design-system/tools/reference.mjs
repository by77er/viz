// Builds dist/reference.html: every component preview in both themes on one page, for review and screenshots.
// A component missing from `order` is appended, so a new component cannot be left out of the reference by accident.
// Also writes dist/preview/<Component>.html: each preview as a page of its own, on the shipped CSS, for images and the overflow audit.
import { readFileSync, writeFileSync, readdirSync, existsSync, mkdirSync } from 'node:fs'
const root = new URL('..', import.meta.url).pathname
const css = readFileSync(root + 'dist/viz.css', 'utf8'), press = readFileSync(root + 'dist/viz-press.js', 'utf8'), icons = readFileSync(root + 'src/icons.svg', 'utf8').trim()
// what the parts do (menus, the range, search, tooltips), for the previews that show them; an application writes its own
const parts = readFileSync(root + 'src/parts-demo.js', 'utf8')
// Both typefaces preloaded in the head (project/README.md, Type), so text is drawn in them from the first frame and does not rewrap when
// they arrive: a description that rewrapped on reload moved every chart under it (v9: the reload pass of tools/audit.mjs)
const preload = (dir) => ['SchibstedGrotesk-Variable', 'JetBrainsMono-Variable'].map((f) => `<link rel="preload" as="font" type="font/woff2" crossorigin href="${dir}fonts/${f}.woff2">`).join('')
const order = ['Cover', 'Bar', 'View', 'Range', 'Search', 'Icon', 'Button', 'Controls', 'Field', 'Segmented', 'Query', 'Tabs', 'Menu', 'Tooltip', 'Dialog', 'Secret', 'Panel', 'Stat', 'Chart', 'Table', 'Status', 'Number', 'KeyValue', 'Timeline', 'Section', 'Waterfall', 'Log', 'Banner', 'Notice', 'Progress', 'Empty', 'FirstRun', 'Claim', 'Changes', 'Entry', 'Wall', 'Docs', 'Nav', 'PageHeader']
const found = readdirSync(root + 'project/components').filter((n) => existsSync(`${root}project/components/${n}/preview.html`))
const names = [...order.filter((n) => found.includes(n)), ...found.filter((n) => !order.includes(n))]
const SPRITE = /<svg[^>]*class="vz-icons"[\s\S]*?<\/svg>\s*/g // each preview that shows icons brings them; a page holds them once
const body = (n) => { const h = readFileSync(`${root}project/components/${n}/preview.html`, 'utf8'); const style = (h.match(/<style>([\s\S]*?)<\/style>/g) ?? []).join(''); const scripts = h.match(/<script>[\s\S]*?<\/script>/g) ?? []; return { style, scripts, inner: h.slice(h.indexOf('<body'), h.lastIndexOf('</body>')).replace(/<body[^>]*>/, '').replace(/<script>[\s\S]*?<\/script>/g, '').replace(SPRITE, '') } }
// Preview scripts run once for the whole page, after both columns exist; each must find its elements with querySelectorAll.
const scripts = [...new Set(names.flatMap((n) => body(n).scripts))].join('\n')
// what spans the window, and takes its layout from the window's width, stands here at that width in a strip of its own
const EDGE = ['Bar']
const col = (th) => `<div data-theme="${th}" class="vz side">${names.map((n) => { const b = body(n); return `<section><h2 class="vz-label">${n}</h2>${EDGE.includes(n) ? `<div class="edge" tabindex="0" role="region" aria-label="${n}, as wide as the window"><div>${b.inner}</div></div>` : `<div class="${n === 'Cover' ? 'coverwrap' : 'ex'}">${b.inner}</div>`}</section>` }).join('')}</div>`
const extra = names.map((n) => body(n).style).join('').replace(/<\/?style>/g, '').replace(/html,body\{margin:0\}|body\{padding:[^}]*\}/g, '')
writeFileSync(root + 'dist/reference.html', `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>viz reference</title>${preload('')}<style>${css}
body{margin:0}.sheet{display:grid;grid-template-columns:1fr 1fr}.side{padding:var(--space-8);display:flex;flex-direction:column;gap:var(--space-8);min-width:0}
.side section{display:flex;flex-direction:column;gap:var(--space-3)}.side h2{margin:0}.side section>div{min-width:0}.coverwrap{overflow:hidden}.edge{overflow-x:auto;padding:var(--space-1);margin:calc(-1 * var(--space-1));scroll-padding:var(--space-1)}.edge>div{width:100vw}
@media (max-width:1199px){.sheet{grid-template-columns:1fr}}@media (max-width:639px){.side{padding:var(--space-4)}}
${extra}</style></head><body>${icons}<div class="sheet">${col('light')}${col('dark')}</div><script>${press}</script>${scripts}<script>${parts}</script></body></html>`)
mkdirSync(root + 'dist/preview', { recursive: true })
for (const n of names) { const b = body(n), style = b.style.replace(/<\/?style>/g, '')
  // a preview that holds a chart of the reference's (data-demo) and is not the Chart preview loads the chart's script, so its chart is drawn on
  // its own page as on the reference (v9: the Panel preview's chart was an empty box there)
  const chart = n !== 'Chart' && /class="vz-chart"[^>]*data-demo=/.test(b.inner) ? '<script src="../viz-chart.js"></script>' : ''
  const acts = /aria-haspopup|data-tip|role="radio"/.test(b.inner) ? '<script src="../../src/parts-demo.js"></script>' : '', sprite = /href="#i-/.test(b.inner) ? icons : ''
  writeFileSync(`${root}dist/preview/${n}.html`, `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>viz ${n}</title>${preload('../')}<link rel="stylesheet" href="../viz.css"><style>html{background:var(--ground)}${style}</style></head><body class="vz">${sprite}${b.inner}<script src="../viz-press.js"></script>${chart}${b.scripts.join('\n')}${acts}</body></html>`) }
console.log('wrote dist/reference.html and dist/preview/*.html (' + names.length + ')')
