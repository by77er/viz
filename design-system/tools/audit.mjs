// The rendered page audit: what only shows when a page is laid out, at every width a person uses.
//   node tools/audit.mjs [--root <copy of design-system>] [--quick] [--json out.json] [page.html …]
// Pages (default): every component preview as a page of its own (dist/preview/, built by tools/reference.mjs), dist/reference.html,
// dist/fixture/index.html, the composed screens of the last two versions (reviews/system-vN/compositions/, the two highest N that have them:
// the newest is what is built next, the one before it what the application still draws), and, read only and reported apart, the flow
// screens (flows/dist/). Configurations: a fine pointer at 320, 400, 560, 640, 800, 1024, 1280 and 1500 px; a coarse pointer with touch at
// 320, 400 and 768 px; 200% zoom of 1280, 1440 and 1500 px windows (640, 720 and 750 CSS px at twice the scale). --quick: 320, 400 and 768 coarse,
// 720 at 200% and 1500. A wall screen (compositions/wall….html) is read at 1920 by 1080 and 2560 by 1440 px only. The coarse pointer is DevTools touch emulation (hasTouch) everywhere but in the reload pass, where it is made coarse
// in Blink by a command-line switch, with no touch emulation, because touch emulation does not survive a navigation (reload-shift, below).
// Each page in each configuration fails on:
//   overflow      the page scrolls sideways (the elements that stick out are named);
//   covered       with forced colours: words whose lowest pixels are covered by the ground the browser paints behind the next, larger text;
//   forced        with forced colours, where every line is painted and no fill or shadow is: a choice drawn like the chosen one, a triangle that
//                 is a block, a strip that fits with the edge that says there is more, words on the system's fill under 3:1, a bar or a
//                 raised surface that is not there (v10, second review);
//   menu          a control that opens a menu, pressed, and the menu leaves the page at a side: at every width, and with a mouse also in
//                 windows of 320 to 560 px (v10: eleven screens had one); or the control that opens the rest stands alone on a row under the
//                 other acts;
//   escape        something absolutely placed inside a scrolling or clipping box whose containing block is outside it, so the box cannot
//                 clip it and it widens the page (v5's hidden "Actions" head);
//   cell          a table head or cell outside its own table's box;
//   fold-scroll   a folding table (data-fold) that scrolls sideways: a fold table folds instead (data-fold="wide" when its columns need it);
//   cut           a word cut by the edge of a box that clips it, or out of view, or outside its own table cell (lying over the next one)
//                 or its own button (v10, second review),
//                 outside a strip that scrolls on purpose (a wide table in its scroll form, the navigation, tabs) and outside text cut on
//                 purpose with an ellipsis (vz-cut, a legend name);
//   tiny          text below micro (12 px);
//   running       a figure that changes while it is read (the time beside what is waited for, or anything with data-running) whose digits
//                 have widths of their own: it shakes, and what follows it moves;
//   sentence-link with a coarse pointer, a link inside running text drawn as a 44 px control (it breaks its line), or a link standing alone
//                 whose hit area is under 44 px. A link is inside a sentence when its block holds other words; standing alone otherwise.
//   overlap       a word whose centre, hit-tested with the page scrolled to it, belongs to another element (drawn over a neighbour, or a
//                 neighbour drawn over it), a control's hit area over another control's words, or two words of different elements
//                 drawn over each other (v6 review, B1: pod names drawn over the CPU figures); and a waiting line anywhere but at the top of
//                 its region, whose strip is all that it may cover;
//   key-width     a key in a folded table narrower than key-min of its row (v6 review, B1: 87 px of a 368 px row);
//   align         a table column of bare numbers (one unit, in its head) whose figures or head do not end at the cell's right edge, as
//                 rendered (v7 review, M2: "Memory, MiB" and "Restarts" left-aligned);
//   stale         dist/ not what the build makes of the tree: dist/viz.css, dist/viz-chart.js, and the fixture page's inlined CSS and chart (v6 review, m6);
//   reserve       a chart whose reserved height (min-height: what it is while skipped off screen or waiting for its data) is not what it
//                 draws, laid out, whether or not it sets --legend-rows (v9; the v8 review's B1), read as the page opened;
//   skip          a chart that does not compute content-visibility: auto, read as the page opened (v9; the v8 review's V4);
//   font          a page that does not preload the sans face (v9: a reload moved the previews' charts when it arrived);
//   reload-shift  after every configuration, at 1500 px with a fine pointer and 400 px with a coarse one: every page with a chart reloaded
//                 while scrolled to each chart (--quick: the middle one and the last), and jumped to each after load: a layout shift of
//                 0.05 or more, or a chart that does not land where it was (v9; the v8 review's B1); and, before the reloads, each
//                 chart's reservation in the page as served with no script run against what it draws (reserve). --reload-only runs this alone;
//                 --no-reload leaves it out. Every layout-shift entry counts, those the browser marks hadRecentInput included and reported
//                 apart: the pass gives no input (v9, second review);
//   pointer       in the reload pass, the 400 px layout's pointer not coarse: it is made coarse in Blink by a switch (--blink-settings),
//                 not by touch emulation, and the switch is a Chromium internal that may change (v9, second review).
// The guards (each fix the reviews asked for, as rendered; in both themes, at 1500 px with a fine pointer and at 400 px with a coarse one,
// hit areas at every coarse width; v7 review, M3):
//   focus         a focused control's ring: stroke wide in the theme's focus, offset by stroke (or drawn inside where its box clips, and then
//                 a hairline clear of the ink of its words: v9, the v8 review's V10), 3:1 on what is behind it, cut by no ancestor; also with a
//                 mouse over it; a legend row's and a waterfall span's ring drawn by cells;
//   contrast      the border of a field, a tick or a query that is typed under 3:1 on what is behind it, as painted, and an icon that is all a
//                 control shows under 3:1 (v10: the line round a button and a segment names nothing, and may be quieter);
//   name          a control that shows only an icon at this width without a name for a screen reader, or without data-tip, so that nobody
//                 who sees it is told its name (v10);
//   hit-area      a control whose hit area, found by hit testing 21 px around its centre, is under 44 px or covered, or part of what it
//                 draws (nine points of each box it draws) taken by another control's hit area (every coarse width);
//   press         a press by a real pointer (a finger at the coarse width, a mouse at the fine one) that does not paint the press token;
//   guard         the table wrap unpositioned, a dashed slot drawn solid (also hovered), emphasis undone (also hovered), picked members of
//                 Other that look alike, a kept state that does not wrap;
//   type          text in the mono heavier than 500 (Type defines 400 and 500 for it; public docs review 2, N2);
//   motion        an animation that loops; a colour eased, read from what each element computes (whatever the spelling: a custom property
//                 in transition-property, a logical longhand, all), at rest and under a hovering mouse; a transition running in the frame a
//                 change of theme is drawn (v9; the v8 review's V2b and V3); and, in the reduced-motion pass (both pointers, both themes),
//                 anything that moves;
//   token         a colour, length, duration, weight or curve that does not move when every token is moved, an opacity other than 1, a
//                 font-variation-settings, and a token whose value on an element is not its theme's (redefined below the theme).
// On the composed screens of a view (vz-view, vz-wall), as a person opens them: 1440 by 900 px with a mouse, 720 by 900 px (half a screen, and a
// window at 200%), 400 by 800 px with a finger, a wall
// at 1920 by 1080 px (v10; counted and judged by tools/lib/first-screen.mjs, the numbers in --json):
//   first-screen  too little data on the first screen of a view of results, no plot, figure or row whole on it, the answer in its lower
//                 half, or more rows of controls above the answer than its kind of view needs;
//   once          an act offered twice, or a line that stands more than twice, on one view.
// On a composed screen that says which one it comes after (data-after on its html), at seven widths from 320 to 1440 px:
//   still         an act of its head that does not stand where it stood on the screen before; a panel that is shorter than it was there, or
//                 more than one line taller.
// And, on the compositions at 1500 px:
//   figure        an element marked data-figure="<chart id>|<series label value>|last|min|max" that does not show what that chart's model
//                 holds for that series, or elements marked data-same="<name>" that show different numbers;
//   caption       a table caption "N of M …" or "N …" whose N is not the number of rows under it, or whose stated order ("most recently
//                 changed first", "slowest first", "highest … first") the rows do not follow;
//   age           an age beyond a day written as "N d ago", or "0 s ago", in a table cell (Words: the absolute time beyond a day).
// Exit status 1 if any page outside flows/ fails. Flow screens are reported, never edited.
import { readdirSync, existsSync, writeFileSync, readFileSync, statSync } from 'node:fs'
import { createServer } from 'node:http'
import { spawnSync } from 'node:child_process'
import { join, resolve, relative, extname } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createRequire } from 'node:module'
import { count, judge, moved, places } from './lib/first-screen.mjs'
import { classicScript } from './chart-script.mjs'
const { chromium } = createRequire(import.meta.url)('playwright')
const args = process.argv.slice(2), opt = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined }
const root = resolve(opt('--root') ?? new URL('..', import.meta.url).pathname), quick = args.includes('--quick')
const reloadOnly = args.includes('--reload-only'), reloadPass = !args.includes('--no-reload') // --reload-only: the reload pass alone; --no-reload: without it
const explicit = args.filter((a, i) => a.endsWith('.html') && args[i - 1] !== '--json')
const list = (dir) => (existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith('.html')).sort().map((f) => join(dir, f)) : [])
const reviews = readdirSync(join(root, 'reviews')).filter((d) => /^system-v\d+$/.test(d)).sort((a, b) => +a.slice(8) - +b.slice(8))
// the composed screens of the last two versions: the newest is what is built next, the one before it is what the application still draws
const composed = reviews.reverse().filter((d) => existsSync(join(root, 'reviews', d, 'compositions'))).slice(0, 2)
// a wall screen is drawn for a wall: it is read at the sizes of one, where every other page is read at a desk's and a phone's
const onWall = (p) => /compositions\/wall[^/]*\.html$/.test(p)
const pages = explicit.length ? explicit.map((p) => resolve(p)) : [...list(join(root, 'dist/preview')), join(root, 'dist/reference.html'), join(root, 'dist/fixture/index.html'), ...composed.flatMap((d) => list(join(root, 'reviews', d, 'compositions'))), ...list(join(root, 'flows/dist'))].filter(existsSync)
// stale: dist/ is what the build makes of the tree, or every page below is measured on something else (v6 review, m6: the fixture page
// inlined CSS older than dist/viz.css). Checked first, by content: no file date can say it.
const stale = []
{ const { buildCss } = await import(pathToFileURL(join(root, 'tools/css.mjs')).href), viz = buildCss(root + '/').viz, read = (p) => (existsSync(join(root, p)) ? readFileSync(join(root, p), 'utf8') : null)
  // the chart's script: made of src/chart.js and src/chart-demos.js; in an older copy (--root), taken from its Chart preview
  const chart = existsSync(join(root, 'src/chart.js')) ? classicScript(root + '/') : read('project/components/Chart/preview.html')?.match(/<script>([\s\S]*?)<\/script>/)?.[1], press = read('src/press.js')
  if (read('dist/viz.css') !== viz) stale.push('dist/viz.css is not what tools/build.mjs makes of tokens.json and src/components.css: run npm run build')
  if (chart && !read('dist/viz-chart.js')?.endsWith(chart)) stale.push('dist/viz-chart.js is not what tools/build.mjs makes of src/chart.js and src/chart-demos.js: run npm run build')
  if (press && !read('dist/viz-press.js')?.endsWith(press)) stale.push('dist/viz-press.js is not src/press.js: run npm run build')
  if (read('dist/viz-icons.svg') !== read('src/icons.svg')) stale.push('dist/viz-icons.svg is not src/icons.svg: run npm run build')
  for (const [script, a] of [['tools/previews.mjs', ['--root', root]], ['reviews/system-v10/compose.mjs', []]]) if (existsSync(join(root, script))) { const r = spawnSync(process.execPath, [join(root, script), ...a, '--check'], { encoding: 'utf8' }); if (r.status) stale.push((r.stderr || r.stdout).trim().split('\n').at(-1)) }
  const fx = read('dist/fixture/index.html'); if (fx && (!fx.includes(viz.replace(/url\("fonts\//g, 'url("../fonts/')) || (chart && !fx.includes(chart)))) stale.push('dist/fixture/index.html inlines CSS or a chart older than the tree (v6 review, m6): run npm run build')
  const ref = read('dist/reference.html'); if (ref && !ref.includes(viz)) stale.push('dist/reference.html inlines CSS older than the tree: run npm run build') }
const tokenNames = (() => { const t = JSON.parse(readFileSync(join(root, 'project/tokens.json'), 'utf8')), n = [...t.color.tokens.map((x) => x.name), ...(t.shadow?.tokens ?? []).map((x) => x.name)]
  for (const f of Object.keys(t)) if (Array.isArray(t[f]?.tokens) && !['color', 'shadow'].includes(f)) n.push(...t[f].tokens.map((x) => x.name))
  for (const g of t.type.groups) for (const st of g.styles) n.push('text-' + st.name, 'text-' + st.name + '-size', 'text-' + st.name + '-lh', 'text-' + st.name + '-weight')
  return [...new Set(n)] })() // every token the system defines: none may be redefined below its theme
const perturbed = await (async () => { const tokenCss = (await import(pathToFileURL(join(root, 'tools/css.mjs')).href)).tokenCss ?? (await import(new URL('./css.mjs', import.meta.url).href)).tokenCss // an older copy (--root) may not export it
  return [2, 3].map((by) => perturbedCss(tokenCss, JSON.parse(readFileSync(join(root, 'project/tokens.json'), 'utf8')), by)) })()
const configs = quick
  ? [{ w: 320, coarse: true }, { w: 400, coarse: true }, { w: 768, coarse: true }, { w: 720, zoom: 2 }, { w: 1500 }]
  : [...[320, 400, 560, 640, 800, 1024, 1280, 1500].map((w) => ({ w })), ...[320, 400, 768].map((w) => ({ w, coarse: true })), ...[640, 720, 750].map((w) => ({ w, zoom: 2 }))]
configs.push(...(quick ? [[1920, 1080]] : [[1920, 1080], [2560, 1440]]).map(([w, h]) => ({ w, h, wall: true })))
const label = (c) => `${c.w}${c.coarse ? ' coarse' : ''}${c.zoom ? ' at 200%' : ''}${c.wall ? ' wall' : ''}`

// ---- runs in the page ----
function audit({ coarse, words }) {
  const out = [], vw = document.documentElement.clientWidth, cs = (e) => getComputedStyle(e)
  const name = (e) => { if (!e || e.nodeType !== 1) return String(e); const t = (e.getAttribute('aria-label') || e.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 32); return `<${e.tagName.toLowerCase()}${e.id ? '#' + e.id : ''}${typeof e.className === 'string' && e.className ? '.' + e.className.trim().split(/\s+/).join('.') : ''}>${t ? ' "' + t + '"' : ''}` }
  const shown = (e) => { for (let x = e; x && x.nodeType === 1; x = x.parentElement) { const s = cs(x); if (s.display === 'none' || s.visibility === 'hidden' && x === e) return false } return e.getClientRects().length > 0 && (!e.checkVisibility || e.checkVisibility()) } // checkVisibility: not inside a closed <details> (content-visibility: hidden)
  const hiddenText = (e) => e.closest('.vz-sr, .vz-wall-frame, .vz-skip:not(:focus), [hidden], [aria-hidden="true"]:not(svg), dialog:not([open]), template, script, style, title')
  const clips = (e) => { const s = cs(e); return s.overflowX !== 'visible' || s.overflowY !== 'visible' }
  const scrolls = (e) => /(auto|scroll)/.test(cs(e).overflowX)
  const foldTable = (e) => e.closest('table[data-fold]') && cs(e.closest('table[data-fold]')).display === 'block' // folded now
  const isCB = (e) => { const s = cs(e); return s.position !== 'static' || s.transform !== 'none' || s.filter !== 'none' || /layout|paint|strict|content/.test(s.contain) || s.willChange.includes('transform') }
  // overflow
  const over = document.documentElement.scrollWidth - vw
  // what sticks out: the outermost elements past the window's right edge that no box of theirs clips
  if (over > 0) { const culprits = []; for (const e of document.body.querySelectorAll('*')) { if (!shown(e)) continue; const r = e.getBoundingClientRect(), p = e.parentElement?.getBoundingClientRect(); if (!(r.right > vw + 0.5 && r.width > 0 && (!p || p.right <= vw + 0.5))) continue
      let c = e.parentElement, held = false; while (c && c !== document.body) { if (clips(c) && c.getBoundingClientRect().right <= vw + 0.5) { held = true; break } c = c.parentElement } if (!held) culprits.push(name(e)); if (culprits.length > 3) break }
    out.push(['overflow', `page scrolls sideways by ${over} px: ${culprits.join(', ') || 'nothing unclipped found past the edge'}`]) }
  // escapes: absolutely placed inside a clipping box, with its containing block outside that box
  for (const e of document.body.querySelectorAll('*')) { const s = cs(e); if (s.position !== 'absolute' || !e.getClientRects().length) continue
    let clip = null; for (let x = e.parentElement; x && x !== document.body; x = x.parentElement) if (clips(x)) { clip = x; break }
    if (!clip) continue
    let cb = null; for (let x = e.parentElement; x && x !== document.documentElement; x = x.parentElement) if (isCB(x)) { cb = x; break }
    if (!cb || (cb !== clip && cb.contains(clip))) out.push(['escape', `${name(e)} is placed absolutely inside ${name(clip)}, which clips or scrolls, but its containing block is ${cb ? name(cb) : 'the page'}: the clip does not hold it`]) }
  // table heads and cells inside their table; fold tables never scroll
  for (const t of document.querySelectorAll('table')) { if (!shown(t)) continue; const tr = t.getBoundingClientRect()
    for (const c of t.querySelectorAll('th, td')) { if (!shown(c)) continue; const r = c.getBoundingClientRect(); if (r.width && (r.left < tr.left - 1 || r.right > tr.right + 1)) { out.push(['cell', `${name(c)} lies outside its table (${Math.round(r.left - tr.left)} to ${Math.round(r.right - tr.left)} of ${Math.round(tr.width)} px)`]); break } }
    const wrap = t.closest('.vz-table-wrap'); if (t.matches('[data-fold]') && wrap && wrap.scrollWidth > wrap.clientWidth + 1) out.push(['fold-scroll', `${name(t)} folds (data-fold${t.dataset.fold ? '="' + t.dataset.fold + '"' : ''}) but scrolls ${wrap.scrollWidth - wrap.clientWidth} px sideways at this width`]) }
  // cut words and words out of view
  if (words) {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT), range = document.createRange(); let n, reported = 0
    while ((n = walker.nextNode()) && reported < 6) {
      const el = n.parentElement; if (!el || !n.textContent.trim() || hiddenText(el) || !shown(el)) continue
      // the box that clips this text, and whether the text is cut on purpose or reachable by scrolling
      let purposely = false, clipBoxes = [], cellOf = null
      for (let x = el; x && x !== document.documentElement; x = x.parentElement) { const s = cs(x)
        if (s.textOverflow === 'ellipsis' || x.matches('.vz-cut > :first-child')) { purposely = true; break } // cut with an ellipsis
        if (clips(x) && x !== document.body) { if (scrolls(x) && !foldTable(el) && x.scrollWidth > x.clientWidth + 1) { purposely = true; break } clipBoxes.push(x) }
        else if (/^(TD|TH)$/.test(x.tagName) && !cellOf) cellOf = x } // a cell does not clip, but a word outside it lies over its neighbour
      if (purposely) continue
      if (cellOf) clipBoxes.push(cellOf)
      if (purposely) continue
      let L = 0, R = vw; for (const x of clipBoxes) { const r = x.getBoundingClientRect(), bl = parseFloat(cs(x).borderLeftWidth) || 0; L = Math.max(L, r.left + bl); R = Math.min(R, r.left + bl + x.clientWidth) }
      const text = n.textContent; const re = /\S+/g; let m
      while ((m = re.exec(text))) { range.setStart(n, m.index); range.setEnd(n, m.index + m[0].length)
        for (const r of range.getClientRects()) { if (!r.width) continue
          if (r.right > R + 0.75 || r.left < L - 0.75) { const inCell = cellOf && (r.right > cellOf.getBoundingClientRect().right + 0.75 || r.left < cellOf.getBoundingClientRect().left - 0.75); out.push(['cut', `"${m[0]}" in ${name(el)} is ${inCell ? 'outside its cell, over its neighbour' : r.left >= R || r.right <= L ? 'out of view' : 'cut'} (${Math.round(r.left)} to ${Math.round(r.right)}, visible ${Math.round(L)} to ${Math.round(R)})`]); reported++; break } }
        if (reported >= 6) break }
    }
  }
  // overlap (v6 review, B1): no element's box lies over another's words. Every visible word, clipped to the boxes that clip it, is
  // hit-tested at its centre (the page scrolled so the word is in view): the element found there must be the word's own (or one that
  // holds it, or one it holds). Found anything else, the word is drawn over that element (a name run out of its cell over the figures)
  // or under it (a cell drawn over the name): either way it cannot be read there, and a tap there goes elsewhere. A hit area with
  // nothing drawn (a control's ::after) that reaches over another control's words is reported too; over plain words it is not (a tap
  // there still reaches a control, and a 44 px target may lie over a label). Overlays (open menus, dialogs, floating notices, tooltips,
  // a waiting line over its region's strip) lie over the page by design; while a modal dialog is open only its own words are checked. And, independent of hit testing (words
  // that take no pointer events), two words of different elements whose boxes overlap by more than a third of the smaller.
  if (words) {
    const modal = document.querySelector('dialog:modal') ?? [...document.querySelectorAll('.vz-scrim')].find((x) => x.getClientRects().length && cs(x).visibility === 'visible' && cs(x).position === 'fixed') // a scrim over the page; a preview's framed scrim is an overlay
    const overlay = (e) => e?.closest?.('.vz-menu, .vz-dialog, .vz-scrim, .vz-notice[data-floating], .vz-tooltip, dialog, .vz-panel .vz-progress') // a waiting line lies over its region's strip of words by design (Panel)
    const control = (e) => e?.closest?.('a[href], button, input, select, textarea, summary, [role^="menuitem"], [role="tab"], label')
    const clipOf = new Map(), clipBox = (el) => { if (clipOf.has(el)) return clipOf.get(el); let b
      const p = el.parentElement && el !== document.body ? clipBox(el.parentElement) : [-Infinity, -Infinity, Infinity, Infinity]
      if (el !== document.body && el !== document.documentElement && clips(el)) { const r = el.getBoundingClientRect(), s = cs(el), l = r.left + (parseFloat(s.borderLeftWidth) || 0), t = r.top + (parseFloat(s.borderTopWidth) || 0); b = [Math.max(p[0], l + scrollX), Math.max(p[1], t + scrollY), Math.min(p[2], l + scrollX + el.clientWidth), Math.min(p[3], t + scrollY + el.clientHeight)] } else b = p
      clipOf.set(el, b); return b }
    const fixedOf = (el) => { for (let x = el; x && x !== document.documentElement; x = x.parentElement) if (cs(x).position === 'fixed') return true; return false }
    // What sticks to the window's top or bottom (Docs' contents) moves on the page as it is scrolled: its words are measured again at each step.
    const sticksOf = (el) => { for (let x = el; x && x !== document.documentElement; x = x.parentElement) { const s = cs(x); if (s.position === 'sticky' && (s.top !== 'auto' || s.bottom !== 'auto')) return true } return false }
    const list = [], walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT), range = document.createRange(); let n
    while ((n = walker.nextNode())) { const el = n.parentElement; if (!el || !n.textContent.trim() || hiddenText(el) || !shown(el) || (modal && !modal.contains(el))) continue
      const c = clipBox(el), fixed = fixedOf(el), sticks = !fixed && sticksOf(el), re = /\S+/g; let m
      while ((m = re.exec(n.textContent))) { range.setStart(n, m.index); range.setEnd(n, m.index + m[0].length)
        const at = { n, from: m.index, to: m.index + m[0].length, y: range.getBoundingClientRect().top + scrollY }, moved = () => { range.setStart(at.n, at.from); range.setEnd(at.n, at.to); return range.getBoundingClientRect().top + scrollY - at.y }
        for (const r of range.getClientRects()) { const x0 = Math.max(r.left + scrollX, c[0]), y0 = Math.max(r.top + scrollY, c[1]), x1 = Math.min(r.right + scrollX, c[2]), y1 = Math.min(r.bottom + scrollY, c[3]); if (x1 - x0 < 2 || y1 - y0 < 2) continue
          list.push({ el, word: m[0], x0, y0, x1, y1, fixed, moved: sticks ? moved : null }) } } }
    const found = new Set(), say = (k, msg) => { if (!found.has(k) && found.size < 8) { found.add(k); out.push(['overlap', msg]) } }
    const vh = innerHeight, H = document.documentElement.scrollHeight, x0 = scrollX, y0 = scrollY
    for (let top = 0; top < H; top += Math.max(100, vh - 60)) { scrollTo(x0, top)
      for (const w of list) { if (w.done || (w.fixed && top > 0)) continue; const cx = (w.x0 + w.x1) / 2 - (w.fixed ? 0 : scrollX), cy = (w.y0 + w.y1) / 2 + (w.moved?.() ?? 0) - (w.fixed ? 0 : scrollY); if (cy < 1 || cy > vh - 1 || cx < 0 || cx >= vw) continue
        w.done = true; const hit = document.elementFromPoint(cx, cy), el = w.el
        if (!hit || hit === el || el.contains(hit) || hit.contains(el) || (hit.closest('svg') && hit.closest('svg') === el.closest('svg'))) continue
        if (overlay(hit) && overlay(hit) !== overlay(el)) continue
        const hb = hit.getBoundingClientRect(), drawn = cx >= hb.left && cx <= hb.right && cy >= hb.top && cy <= hb.bottom
        if (drawn) say(name(el) + '|' + name(hit), `"${w.word}" in ${name(el)} lies under or over ${name(hit)} at ${Math.round(cx)}, ${Math.round(cy + scrollY)}: one is drawn over the other's words`)
        else if (control(el) && control(el) !== control(hit)) say(name(el) + '|' + name(hit), `"${w.word}" in ${name(control(el))} is under the hit area of ${name(control(hit))}: a tap on it goes to the other control`) } }
    scrollTo(x0, y0)
    for (const b of document.querySelectorAll('.vz-button')) { if (!shown(b) || cs(b).overflowX !== 'visible') continue; const r = b.getBoundingClientRect(), texts = document.createTreeWalker(b, NodeFilter.SHOW_TEXT); let by = 0
      for (let n; (n = texts.nextNode());) { let p = n.parentElement; while (p !== b && cs(p).overflowX === 'visible') p = p.parentElement; if (p !== b || !n.data.trim()) continue; const g = document.createRange(); g.selectNodeContents(n); const w = g.getBoundingClientRect(); by = Math.max(by, r.left - w.left, w.right - r.right) }
      if (by > 0.75) { out.push(['cut', `${name(b)} is narrower than its words by ${Math.round(by)} px at a side: they lie over what is beside it`]); break } }
    for (const w of document.querySelectorAll('.vz-range-words')) if (shown(w) && w.scrollWidth > w.clientWidth + 1) { out.push(['cut', `the range "${w.textContent}" is cut: a value is never cut to make room, its arrows go first`]); break }
    for (const g of document.querySelectorAll('.vz-panel-body > .vz-progress')) { const d = g.getBoundingClientRect().top - g.parentElement.getBoundingClientRect().top; if (shown(g) && d > 1) say(name(g), `${name(g)} stands ${Math.round(d)} px below the top of its region: it lies over what the last answer says, not over the strip that is kept for it`) }
    // the same words, by their boxes: a grid of 64 px cells, each word against the words of other elements in its cells
    const grid = new Map(), cell = (x, y) => Math.floor(x / 64) + ':' + Math.floor(y / 64)
    for (const w of list) for (let gx = Math.floor(w.x0 / 64); gx <= Math.floor(w.x1 / 64); gx++) for (let gy = Math.floor(w.y0 / 64); gy <= Math.floor(w.y1 / 64); gy++) { const k = gx + ':' + gy; if (!grid.has(k)) grid.set(k, []); grid.get(k).push(w) }
    for (const ws of grid.values()) for (let i = 0; i < ws.length; i++) for (let j = i + 1; j < ws.length; j++) { const a = ws[i], b = ws[j]; if (a.el === b.el || a.el.contains(b.el) || b.el.contains(a.el) || a.fixed !== b.fixed) continue
      if ((overlay(a.el) || overlay(b.el)) && overlay(a.el) !== overlay(b.el)) continue
      const ox = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0), oy = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0); if (ox <= 2 || oy <= 0) continue
      const area = ox * oy, least = Math.min((a.x1 - a.x0) * (a.y1 - a.y0), (b.x1 - b.x0) * (b.y1 - b.y0)); if (area > least / 3) say(name(a.el) + '|' + name(b.el), `"${a.word}" in ${name(a.el)} and "${b.word}" in ${name(b.el)} are drawn over each other (${Math.round(ox)} x ${Math.round(oy)} px)`) }
  }
  // a state in a kept column wraps between words (v5 review, B2.2; mutant Y17), as rendered: never nowrap in a folded table
  for (const st of document.querySelectorAll('table[data-fold] [data-priority="1"] .vz-status')) { const t = st.closest('table'); if (!shown(st) || cs(t).display !== 'block') continue
    if (/^(nowrap|pre)$/.test(cs(st).whiteSpace) || /nowrap/.test(cs(st).textWrapMode ?? '')) { out.push(['guard', `${name(st)} in a kept column of a folded table does not wrap (white-space: ${cs(st).whiteSpace}): a long state is cut or pushes the row wider (v5 review, B2.2)`]); break } }
  // align (v7 review, M2): in a table laid out as a table, a column whose body cells all hold a bare number (one unit, named in its head)
  // is right-aligned, as rendered: every cell's figures, and its head's words, end at the cell's right edge (Type: "right-aligned in a
  // column of one unit"). A column whose cells carry their own units ("912 ms", "1.3%") is mixed and left-aligned by the same rule.
  // A figure that lacks decimals others of its column have holds their place free after it (`data-pad`): it ends that much sooner, so that the points stand under each other.
  { const BARE = /^[<>]?\s?[−-]?[\d,]*\.?\d+(\s?to\s?[<>]?\s?[−-]?[\d,]*\.?\d+)?$/, rng = document.createRange(), right = (c) => { const r = c.getBoundingClientRect(), st = cs(c); return r.right - (parseFloat(st.paddingRight) || 0) - (parseFloat(st.borderRightWidth) || 0) }
    const ends = (c) => { rng.selectNodeContents(c); const rs = [...rng.getClientRects()].filter((x) => x.width > 0); return rs.length ? Math.max(...rs.map((x) => x.right)) : null }
    const free = (c) => { const pad = c.dataset.pad; if (!pad) return 0; const s = document.createElement('span'); s.textContent = pad; delete c.dataset.pad; c.append(s); const w = s.getBoundingClientRect().width; s.remove(); c.dataset.pad = pad; return w }
    let said = 0
    for (const t of document.querySelectorAll('table')) { if (!shown(t) || cs(t).display !== 'table' || said > 3) continue
      const rows = [...t.tBodies].flatMap((b) => [...b.rows]).filter((r) => shown(r) && ![...r.cells].some((c) => c.colSpan > 1)), n = Math.max(0, ...rows.map((r) => r.cells.length))
      for (let i = 0; i < n; i++) { const cells = rows.map((r) => r.cells[i]).filter((c) => c && shown(c) && c.textContent.trim())
        if (cells.length < 2 || !cells.every((c) => BARE.test(c.textContent.trim().replace(/\s+/g, ' ')))) continue
        const head = t.tHead?.rows[0]?.cells[i], off = [...cells, ...(head && head.textContent.trim() && shown(head) ? [head] : [])].map((c) => [c, right(c) - (ends(c) ?? right(c)) - free(c)]).filter(([c, d]) => d > 1.5 || (c.dataset.pad && d < -1.5))
        if (off.length) { said++; out.push(['align', `the column "${(head?.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 24)}" of ${name(t)} holds bare numbers of one unit but ${off.length} of its cells do not end at their right edge ("${off[0][0].textContent.trim().slice(0, 16)}" ${Math.round(off[0][1])} px short): numbers of one unit are right-aligned`]) } } } }
  // key width (v6 review, B1): in a folded table, every key is at least key-min of its row (the whole row when it has its line to
  // itself), so a name keeps a readable, tappable width at every width, zoom and pointer
  for (const t of document.querySelectorAll('table[data-fold]')) { if (!shown(t) || cs(t).display !== 'block') continue
    const min = parseFloat(cs(t).getPropertyValue('--key-min')) / 100 || 0.5
    for (const td of t.querySelectorAll('tbody td[data-key]')) { if (!shown(td)) continue; const row = td.parentElement.getBoundingClientRect(), w = td.getBoundingClientRect().width
      if (w < min * row.width - 1) { out.push(['key-width', `${name(td)} is ${Math.round(w)} px of a ${Math.round(row.width)} px row, under key-min (${Math.round(min * 100)}%): the name is squeezed by the kept columns or the actions`]); break } } }
  // text size
  let small = 99, where = ''; for (const e of document.body.querySelectorAll('*')) { if (hiddenText(e) || ![...e.childNodes].some((x) => x.nodeType === 3 && x.textContent.trim()) || !shown(e)) continue; const f = parseFloat(cs(e).fontSize); if (f < small) { small = f; where = name(e) } }
  if (small < 11) out.push(['tiny', `text at ${small} px: ${where}`])
  // figures that change while they are read: in the mono, or with digits of one width
  for (const e of document.querySelectorAll('.vz-progress-text .vz-qty[aria-hidden], [data-running]')) { if (!shown(e)) continue; const s = cs(e)
    if (!/tabular-nums/.test(s.fontVariantNumeric) && !/mono/i.test(s.fontFamily)) { out.push(['running', `${name(e)} changes while it is read, and its digits have widths of their own: give it data-running`]); break } }
  // links in sentences and links that stand alone, with a coarse pointer
  if (coarse) for (const a of document.querySelectorAll('a[href]')) { if (!shown(a) || hiddenText(a) || a.closest('[inert], .vz-nav, .vz-bar')) continue
    // inside a sentence: other words share the link's inline flow (its nearest ancestor that is not inline is a block container, not a flex
    // or grid row of items, and holds words outside the link and outside other controls)
    let block = a.parentElement; while (block && /^(inline|contents)$/.test(cs(block).display)) block = block.parentElement
    const flow = (x) => { let b = x.parentElement; while (b && /^(inline|contents)$/.test(cs(b).display)) b = b.parentElement; return b }
    let other = false; if (block && !/flex|grid/.test(cs(block).display)) { const w = document.createTreeWalker(block, NodeFilter.SHOW_TEXT); let t
      while ((t = w.nextNode())) { if (!t.textContent.trim() || a.contains(t) || t.parentElement.closest('a, button, input, select, textarea, .vz-sr') || flow(t) !== block) continue; other = true; break } }
    const rects = [...a.getClientRects()], tallest = Math.max(...rects.map((r) => r.height)), lh = parseFloat(cs(block ?? a).lineHeight) || 20
    if (other && tallest > lh + 6) out.push(['sentence-link', `${name(a)} is inside a sentence in ${name(block)} but drawn ${Math.round(tallest)} px tall: it breaks its line`])
    if (!other && !a.closest('td[data-key]')) { a.scrollIntoView({ block: 'center', inline: 'nearest' }); const r = a.getClientRects()[0], cx = r.left + r.width / 2, cy = r.top + r.height / 2; if (cy < 0 || cy > innerHeight || cx < 0 || cx > vw) continue // measured in view: outside the viewport nothing is hit
      const own = (y) => { const e = document.elementFromPoint(cx, y); return e && (e === a || a.contains(e)) }; let top = cy, bottom = cy; while (top > cy - 40 && own(top - 0.5)) top -= 0.5; while (bottom < cy + 40 && own(bottom + 0.5)) bottom += 0.5
      if (bottom - top + 0.5 < 44 && own(cy)) out.push(['sentence-link', `${name(a)} stands alone in ${name(block)} but its hit area is ${bottom - top + 0.5} px tall`]) } }
  return out
}
// ---- compositions: figures, captions, ages (1500 px) ----
function words() {
  const out = [], num = (s) => { const m = String(s).replace(/−/g, '-').replace(/,/g, '').match(/-?\d+(?:\.\d+)?/); return m ? +m[0] : NaN }
  const dec = (s) => { const m = String(s).replace(/,/g, '').match(/\d+(?:\.(\d+))?/); return m && m[1] ? m[1].length : 0 }
  const agree = (a, b) => { const d = Math.min(dec(a), dec(b)); return Math.abs(num(a) - num(b)) <= 0.5 * 10 ** -d + 1e-9 }
  for (const e of document.querySelectorAll('[data-figure]')) { const [chartId, who, stat] = e.dataset.figure.split('|'), chart = document.getElementById(chartId)
    const f = chart?.vz?.figures?.(); if (!f) { out.push(['figure', `data-figure="${e.dataset.figure}": no chart #${chartId} with figures`]); continue }
    const s = f.find((x) => x.names.includes(who)); if (!s) { out.push(['figure', `data-figure="${e.dataset.figure}": chart #${chartId} draws no series "${who}"`]); continue }
    if (!agree(e.textContent, s[stat])) out.push(['figure', `"${e.textContent.trim()}" (${who}, ${stat}) disagrees with chart #${chartId}, which shows ${s[stat]}`]) }
  const same = {}; for (const e of document.querySelectorAll('[data-same]')) (same[e.dataset.same] ??= []).push(e.textContent.trim())
  for (const [k, v] of Object.entries(same)) if (v.some((x) => !agree(x, v[0]))) out.push(['figure', `figures marked "${k}" disagree: ${v.join(' / ')}`])
  const MON = { Jan: 0, Feb: 1, Mar: 2, Apr: 3, May: 4, Jun: 5, Jul: 6, Aug: 7, Sep: 8, Oct: 9, Nov: 10, Dec: 11 }
  const when = (t) => { let m; if (/just now/.test(t)) return 0; if ((m = t.match(/(\d+) s ago/))) return +m[1]; if ((m = t.match(/(\d+) min ago/))) return 60 * m[1]; if ((m = t.match(/(\d+) h ago/))) return 3600 * m[1]; if ((m = t.match(/(\d+) d ago/))) return 86400 * m[1]; if ((m = t.match(/(\d{1,2}) (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec),? (\d\d):(\d\d)/))) return (Date.UTC(2026, 10, 18, 15, 16) - Date.UTC(2026, MON[m[2]], +m[1], +m[3], +m[4])) / 1000; return NaN }
  for (const cap of document.querySelectorAll('.vz-table-caption')) { const text = cap.textContent.replace(/\s+/g, ' ').trim(), table = cap.parentElement.querySelector('table'); if (!table || table.closest('.vz-chart')) continue
    const rows = [...table.tBodies].flatMap((b) => [...b.rows]).filter((r) => !r.hidden), m = text.match(/^(\d+)(?: of ([\d,]+))? /)
    if (m && +m[1] !== rows.length) out.push(['caption', `"${text}" over ${rows.length} rows`])
    const heads = [...table.querySelectorAll('thead th')].map((h) => h.textContent.trim()), col = (re) => heads.findIndex((h) => re.test(h)), cells = (i) => rows.map((r) => r.cells[i]?.textContent.trim() ?? '')
    const desc = (vals, what) => { for (let i = 1; i < vals.length; i++) if (!(vals[i] <= vals[i - 1])) { out.push(['caption', `"${text}", but row ${i + 1} (${what[i]}) comes after ${what[i - 1]}`]); return } }
    if (/most recently \w+ first|newest first/.test(text)) { const i = col(/^(Changed|Updated|Created|Last used|Time)/); if (i >= 0) { const v = cells(i); desc(v.map((x) => -when(x)), v) } }
    let k; if ((k = text.match(/highest (\w+) first/)) || /slowest first/.test(text)) { const i = k ? col(new RegExp(k[1], 'i')) : col(/p99|duration|took/i); if (i >= 0) { const v = cells(i); desc(v.map(num), v) } }
  }
  for (const td of document.querySelectorAll('td')) { const t = td.textContent.replace(/\s+/g, ' '); if (/\b\d+ d ago\b/.test(t)) out.push(['age', `"${t.trim()}": an age beyond a day is a date and time ("17 Nov 09:30")`]); if (/\b0 s ago\b/.test(t)) out.push(['age', `"${t.trim()}"`]) }
  return out
}

// ---- guards: each fix the reviews asked for, checked by what it does when rendered, so a later rule that overrides it fails whatever its
// spelling (v6 review, M1) and in whatever context it is limited to (v7 review, M3: overrides limited to a coarse pointer, the dark
// theme, a mouse or a clipping parent passed). Every guard runs in both themes, at 1500 px with a fine pointer and at 400 px with a coarse
// one (hit areas at every coarse width); presses by a mouse at the fine width and by a finger at the coarse one; the focus ring, a
// legend row's swatch and emphasis also under a hovering mouse; the reduced-motion pass at both pointers in both themes.
function guards({ fine, coarse, hitOnly }) {
  const out = [], cs = (e) => getComputedStyle(e), modal = document.querySelector('dialog:modal') ?? [...document.querySelectorAll('.vz-scrim')].find((x) => x.getClientRects().length && cs(x).visibility === 'visible' && cs(x).position === 'fixed') // behind a dialog's scrim the page is inert
  const name = (e) => { const t = (e.getAttribute?.('aria-label') || e.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 32); return `<${e.tagName.toLowerCase()}${typeof e.className === 'string' && e.className ? '.' + e.className.trim().split(/\s+/).join('.') : ''}>${t ? ' "' + t + '"' : ''}` }
  const rgb = (v) => { v = String(v).trim(); if (!v.startsWith('#')) return v.replace(/\s*,\s*/g, ', '); let h = v.slice(1); if (h.length === 3) h = [...h].map((c) => c + c).join(''); return `rgb(${parseInt(h.slice(0, 2), 16)}, ${parseInt(h.slice(2, 4), 16)}, ${parseInt(h.slice(4, 6), 16)})` }
  const tok = (el, t) => cs(el).getPropertyValue('--' + t).trim(), px = (el, t) => parseFloat(tok(el, t))
  const visible = (e) => e.getClientRects().length > 0 && (!e.checkVisibility || e.checkVisibility()) && cs(e).visibility === 'visible'
  const say = (kind, msg) => { if (out.filter((x) => x[0] === kind).length < 6) out.push([kind, msg]) }
  const themeRoot = (e) => e.closest('[data-theme]') ?? document.documentElement, rootTok = (e, t) => cs(themeRoot(e)).getPropertyValue('--' + t).trim() // what the theme defines, whatever is redefined below it
  const parse = (c) => { const m = /rgba?\(([^)]+)\)/.exec(c || ''); if (!m) return null; const q = m[1].split(/[\s,/]+/).filter(Boolean).map(Number); return { r: q[0], g: q[1], b: q[2], a: q[3] ?? 1 } }
  const L = (c) => { const f = (x) => { x /= 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4 }; return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b) }
  const ratio = (a, b) => { const [x, y] = [L(a), L(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05) }
  const bgOf = (el) => { for (let e = el; e; e = e.parentElement) { const c = parse(cs(e).backgroundColor); if (c && c.a > 0.99) return c } return { r: 255, g: 255, b: 255 } }
  window.__vzRing = (el) => { // the focus ring of a focused control, as painted: its colour is the theme's focus, 3:1 on what is behind it, and no ancestor clips it (v7 review, W1, W2, W24)
    const s = cs(el), focus = rgb(rootTok(el, 'focus')), stroke = px(el, 'stroke'), hair = px(el, 'hairline')
    if (el.matches('.vz-series, .vz-waterfall-span')) { const td = el.closest('tr')?.querySelector('td'); return !td || !cs(td).boxShadow.includes(focus) ? `${name(el)} focused: its row's cells draw no ring in the theme's focus (${td ? cs(td).boxShadow : 'no cell'})` : null }
    if (s.outlineStyle === 'none' || Math.abs(parseFloat(s.outlineWidth) - stroke) > 0.01 || s.outlineColor !== focus || ![stroke, hair, -stroke].some((o) => Math.abs(parseFloat(s.outlineOffset) - o) < 0.01)) return `${name(el)} focused draws outline ${s.outlineStyle} ${s.outlineWidth} ${s.outlineColor} offset ${s.outlineOffset}, not the ring (${stroke}px solid ${focus}, offset ${stroke}px)`
    const ring = parse(s.outlineColor), behind = bgOf(el.parentElement); if (ring && ratio(ring, behind) < 3) return `${name(el)} focused: its ring is ${ratio(ring, behind).toFixed(2)}:1 on what is behind it (needs 3:1)`
    const r = el.getBoundingClientRect(), d = parseFloat(s.outlineOffset) + parseFloat(s.outlineWidth), box = [r.left - d, r.top - d, r.right + d, r.bottom + d]
    // a ring drawn inside the control (offset below zero) keeps clear of its letters: the ink of every run of its own text (the run's box,
    // narrowed to its glyphs by the font's measured ascent, descent and side bearings) lies at least a hairline inside the ring's inner edge
    // (v9; the v8 review's V10: the navigation's side padding removed put the ring over the first 2 px of "Explore")
    if (parseFloat(s.outlineOffset) < 0) { const inset = -parseFloat(s.outlineOffset), inner = [r.left + inset, r.top + inset, r.right - inset, r.bottom - inset], rg = document.createRange(), tw = document.createTreeWalker(el, NodeFilter.SHOW_TEXT), ink = (window.__vzInk ??= document.createElement('canvas').getContext('2d')); let t, clear = Infinity
      while ((t = tw.nextNode())) { const text = t.textContent.trim(); if (!text || t.parentElement.closest('.vz-sr')) continue; rg.selectNodeContents(t); const qs = [...rg.getClientRects()].filter((q) => q.width > 0), st = cs(t.parentElement)
        ink.font = `${st.fontStyle} ${st.fontWeight} ${st.fontSize} ${st.fontFamily}`; const m = ink.measureText(text)
        for (const q of qs) { const base = q.top + m.fontBoundingBoxAscent, box = qs.length === 1 ? [q.left - m.actualBoundingBoxLeft, base - m.actualBoundingBoxAscent, q.left + m.actualBoundingBoxRight, base + m.actualBoundingBoxDescent] : [q.left, q.top, q.right, q.bottom]
          clear = Math.min(clear, box[0] - inner[0], box[1] - inner[1], inner[2] - box[2], inner[3] - box[3]) } }
      if (clear < hair - 0.25) return `${name(el)} focused: its ring is drawn inside it and ${clear < 0 ? `lies ${Math.round(-clear * 10) / 10} px over its letters` : `comes within ${Math.round(clear * 10) / 10} px of its letters`} (a ring drawn inside keeps a hairline clear of the words)` }
    for (let x = el.parentElement; x && x !== document.body && x !== document.documentElement; x = x.parentElement) { const st = cs(x)
      // paint containment clips as overflow does (contain: paint, content or strict; content-visibility: auto or hidden), at its padding box
      // grown by overflow-clip-margin (v8: charts are content-visibility: auto)
      const contained = /paint|strict|content/.test(st.contain) || /auto|hidden/.test(st.contentVisibility); if (st.overflowX === 'visible' && st.overflowY === 'visible' && !contained) continue
      const m = contained || st.overflowX === 'clip' ? parseFloat((st.overflowClipMargin.match(/-?[\d.]+px/) ?? ['0'])[0]) : 0
      const c = x.getBoundingClientRect(), z = x.currentCSSZoom ?? 1, bl = z * (parseFloat(st.borderLeftWidth) || 0), bt = z * (parseFloat(st.borderTopWidth) || 0), clip = [c.left + bl - z * m, c.top + bt - z * m, c.left + bl + z * (x.clientWidth + m), c.top + bt + z * (x.clientHeight + m)] // a wall's charts are drawn with zoom: client sizes and styles are before it, rectangles after
      if (!contained && (r.left < clip[0] - 0.5 || r.right > clip[2] + 0.5)) continue // scrolled partly out of a strip: reached by scrolling, and its ring with it
      if (box[0] < clip[0] - 0.5 || box[1] < clip[1] - 0.5 || box[2] > clip[2] + 0.5 || box[3] > clip[3] + 0.5) return `${name(el)} focused: its ring is cut by ${name(x)} (${contained ? `paint containment, clip margin ${m}px` : `overflow ${st.overflowX} ${st.overflowY}`})` }
    return null }
  window.__vzSwatch = (sw) => { const s = cs(sw), series = rgb(tok(sw, 'series')), ok = ['Left', 'Right'].every((k) => s[`border${k}Style`] === 'solid' && parseFloat(s[`border${k}Width`]) > 0 && s[`border${k}Color`] === series) && /rgba\(.*,\s*0\)|transparent/.test(s.backgroundColor)
    return ok ? null : `${name(sw)} is not drawn dashed as rendered (borders ${s.borderLeftStyle} ${s.borderLeftWidth} ${s.borderLeftColor} / ${s.borderRightStyle}, fill ${s.backgroundColor}; the series is ${series}): its slot is told from 1 to 4 by hue alone` }
  window.__vzEmph = (chart) => { const plot = chart.querySelector('svg.vz-plot'); if (!plot?.hasAttribute('data-emph')) return null
    for (const l of plot.querySelectorAll('.vz-series-g:not([data-emph-on]) .vz-line')) { const s = cs(l), other = rgb(rootTok(l, 'series-other')); if (s.stroke !== other || Math.abs(parseFloat(s.strokeWidth) - px(l, 'hairline')) > 0.01) return `emphasis in ${name(chart.closest('.vz-panel')?.querySelector('.vz-panel-title') ?? chart)}: a line that steps back is ${s.stroke} ${s.strokeWidth}, not a series-other hairline (${other})` }
    return null }
  const dashed = '.vz-swatch[data-series="5"], .vz-swatch[data-series="6"], .vz-swatch[data-series="7"], .vz-swatch[data-series="8"], .vz-swatch[data-pattern="dash"]'
  const hold = document.createElement('style'); hold.textContent = '.vz, .vz *, .vz *::before, .vz *::after { transition-property: none !important; }'; document.head.appendChild(hold) // read what a state settles to, not a frame of its easing
  for (const e of document.querySelectorAll('*')) if (e.scrollLeft) e.scrollLeft = 0 // strips as a page opens: a press or a hover in another pass may have scrolled one
  if (!hitOnly) {
    // the table wrap is positioned, so what is absolutely placed inside is clipped by its scroll (v5 review, B2.1; mutant Y12)
    for (const w of document.querySelectorAll('.vz-table-wrap')) if (cs(w).position === 'static') say('guard', `${name(w)} is position: static as rendered: a visually hidden head inside it escapes its scroll and widens the page (v5 review, B2.1)`)
    // the mono at a weight Type defines, 400 or 500: a code key inside a sans style's 600 renders the mono at 600 (public docs review 2, N2)
    for (const el of document.querySelectorAll('.vz *')) { const s = cs(el); if (+s.fontWeight > 500 && /^"?JetBrains Mono/.test(s.fontFamily) && [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim()) && visible(el)) say('type', `${name(el)} is set in the mono at weight ${s.fontWeight}: Type defines 400 and 500 for the mono`) }
    // the focus ring on every focusable control (v4 and v5 reviews; mutants Y10, W1, W2, W24)
    for (const el of document.querySelectorAll('a[href], button, input, select, textarea, summary, [tabindex="0"]')) {
      if (el.disabled || el.closest('[inert], [hidden]') || (modal && !modal.contains(el)) || !visible(el) || !el.closest('.vz')) continue
      el.focus({ focusVisible: true, preventScroll: true }); if (document.activeElement !== el || !el.matches(':focus-visible')) continue // no strip is scrolled to it: one partly out of a strip is reached by scrolling, and skipped
      const bad = window.__vzRing(el); if (bad) say('focus', bad) }
    document.activeElement?.blur?.()
    // what says that a control is there (v10; v7 review, W23): a field and a tick by their border, 3:1 on what is behind it, because nothing
    // else does; every other control by a word (its contrast is check.mjs's) or by an icon, 3:1, which then has a name and a tooltip
    for (const el of document.querySelectorAll('button, a.vz-button')) { if (el.disabled || !visible(el) || (modal && !modal.contains(el)) || el.closest('.vz-sr')) continue
      const words = /\p{L}|\p{N}/u.test(el.innerText ?? ''), icon = el.querySelector('.vz-icon'), named = (el.getAttribute('aria-label') ?? '').trim()
      if (words) continue
      if (!named) { say('name', `${name(el)} has neither words nor a name`); continue }
      if (!icon) continue // a control with a drawing of its own (a tree's toggle)
      const c = parse(cs(icon).stroke) ?? parse(cs(icon).color), k = c ? ratio(c, bgOf(el)) : 0; if (k < 3) say('contrast', `${name(el)}: its icon is ${k.toFixed(2)}:1 on what is behind it (needs 3:1: nothing else says what it is)`)
      if (!el.hasAttribute('data-tip')) say('name', `${name(el)} is only an icon and shows its name to nobody who sees it (data-tip: a tooltip on hover and on focus)`) }
    for (const el of document.querySelectorAll('.vz-input, .vz-select, .vz-check input, .vz-query[data-edit]')) { if (el.disabled || el.matches(':disabled') || !visible(el) || (modal && !modal.contains(el))) continue
      const c = parse(cs(el).borderTopColor), w = parseFloat(cs(el).borderTopWidth); if (!c || !w) { say('contrast', `${name(el)} has no border as rendered`); continue }
      const k = ratio(c, bgOf(el.parentElement)); if (k < 3) say('contrast', `${name(el)}: its border is ${k.toFixed(2)}:1 on what is behind it (needs 3:1)`) }
    // dashed slots (v4 review M1; mutants Y13, W3) and the patterns of picked members of Other: solid, dashed, dotted, each told apart (W17)
    for (const sw of document.querySelectorAll(dashed)) { if (!visible(sw) || sw.closest('[data-off]') || sw.closest('[data-error]')) continue; const bad = window.__vzSwatch(sw); if (bad) say('guard', bad) }
    for (const chart of document.querySelectorAll('.vz-chart')) { const lines = [...chart.querySelectorAll('svg.vz-plot .vz-line[data-series="picked"]')]; if (lines.length < 2) continue
      const dash = lines.map((l) => cs(l).strokeDasharray).map((d) => (/^(none|[0.]+(px)?([,\s]+[0.]+(px)?)*)$/.test(d.trim()) ? 'none' : d)), sws = [...chart.querySelectorAll('tbody .vz-swatch[data-series="picked"]')].map((w) => { const t = cs(w); return [t.borderTopStyle, t.borderTopWidth, t.borderLeftStyle, t.borderLeftWidth, t.backgroundColor, t.height].join(' ') })
      if (new Set(dash).size < dash.length) say('guard', `the ${dash.length} members of Other picked out in ${name(chart.closest('.vz-panel')?.querySelector('.vz-panel-title') ?? chart)} are drawn with ${new Set(dash).size} patterns (${dash.join(' / ')}): two look alike`)
      if (sws.length >= 2 && new Set(sws).size < sws.length) say('guard', `the swatches of the members of Other picked out in ${name(chart)} look alike (${sws.join(' / ')})`) }
    // emphasis from the legend, by keyboard focus (v4 review; mutants Y15, W4)
    for (const chart of document.querySelectorAll('.vz-chart')) { const rows = [...chart.querySelectorAll('tbody tr[data-key]:not([data-key="other"]) .vz-series')]
      if (!chart.querySelector('svg.vz-plot') || rows.length < 2 || chart.matches('[data-error]') || !visible(chart.querySelector('svg.vz-plot'))) continue
      rows[1].dispatchEvent(new FocusEvent('focusin', { bubbles: true })); const bad = window.__vzEmph(chart); if (bad) say('guard', bad)
      rows[1].dispatchEvent(new FocusEvent('focusout', { bubbles: true })) }
    // a state in a kept column wraps (v5 review, B2.2; mutant Y17)
    for (const st of document.querySelectorAll('table[data-fold] [data-priority="1"] .vz-status')) { if (!visible(st) || cs(st.closest('table')).display !== 'block') continue
      if (/^(nowrap|pre)$/.test(cs(st).whiteSpace)) { say('guard', `${name(st)} in a kept column of a folded table does not wrap (white-space: ${cs(st).whiteSpace})`); break } }
    // nothing loops (Motion; never a spinner: the owner's direction; mutant Y5)
    for (const el of document.querySelectorAll('*')) { const s = cs(el); if (s.animationName !== 'none' && /infinite/.test(s.animationIterationCount) && (!s.animationTimeline || s.animationTimeline === 'auto')) say('motion', `${name(el)} animates ${s.animationName} ${s.animationIterationCount} times: nothing loops, and a spinner never covers a wait`) }
  }
  if (coarse) {
    // every control's hit area is 44 by 44, measured by what the page finds under a finger (Touch; mutant Y11). A link inside running text
    // is text and exempt; a control partly scrolled out of a strip is reached by scrolling, and a region that takes the focus only so that keys
    // can scroll it is no control.
    const sel = 'a[href], button, input:not([type="checkbox"]):not([type="radio"]), select, textarea, summary, [role^="menuitem"], [role="tab"], [role="option"], label.vz-check, [tabindex="0"]'
    const owner = (x, y) => document.elementFromPoint(x, y)?.closest(sel)
    const flow = (x) => { let b = x.parentElement; while (b && /^(inline|contents)$/.test(cs(b).display)) b = b.parentElement; return b }
    const inSentence = (a) => { const b = flow(a); if (!b || /flex|grid/.test(cs(b).display)) return false; const w = document.createTreeWalker(b, NodeFilter.SHOW_TEXT); let t
      while ((t = w.nextNode())) if (t.textContent.trim() && !a.contains(t) && !t.parentElement.closest('a, button, input, select, textarea, .vz-sr') && flow(t) === b) return true; return false }
    for (const el of document.querySelectorAll(sel)) {
      if (el.disabled || el.closest('[inert], [aria-busy="true"], .vz-sr') || el.matches('.vz-skip:not(:focus)') || (modal && !modal.contains(el)) || !visible(el) || !el.closest('.vz')) continue
      if (el.matches('a') && inSentence(el) || el.matches('[role="region"]')) continue
      { const r0 = el.getBoundingClientRect(); scrollTo(scrollX, scrollY + r0.top + r0.height / 2 - innerHeight / 2) } // the page only: a strip is measured as it stands
      const r = el.getBoundingClientRect(); if (r.width < 2 || r.height < 2) continue
      let strip = el.parentElement; while (strip && strip !== document.body && !/(auto|scroll)/.test(cs(strip).overflowX)) strip = strip.parentElement
      if (strip && strip !== document.body) { const b = strip.getBoundingClientRect(); if (r.left < b.left - 0.5 || r.right > b.right + 0.5) continue }
      const cx = Math.max(22, Math.min(innerWidth - 22, r.left + r.width / 2)), cy = r.top + r.height / 2
      if (owner(cx, cy) !== el) { const at = document.elementFromPoint(cx, cy), over = at?.closest('.vz-scrim, .vz-menu[data-open]'); if (over && !over.contains(el)) continue // behind a (framed) scrim: inert; under an open menu: reached once it is closed
        if (!(at && el.contains(at))) say('hit-area', `${name(el)} is covered at its centre by ${at ? name(at) : 'nothing'} with a coarse pointer`); continue }
      // 44 px, less a pixel at each end where two areas meet and hit testing snaps: above and below the middle of what is drawn, where the finger goes (mutant U5); along the line the whole run, since a short name at the start of its row has the row at its right
      const run = (dx) => { let n = 0; while (n < 42 && owner(cx + dx * (n + 1), cy) === el) n++; return n }
      const tall = owner(cx, cy - 21) === el && owner(cx, cy + 21) === el, wide = run(-1) + run(1) >= 42
      if (!tall || !wide) say('hit-area', `${name(el)}: hit area under 44 px ${!tall ? 'tall' : 'wide'} with a coarse pointer (drawn ${Math.round(r.width)} x ${Math.round(r.height)} px)`)
      // its drawn box, sampled: another control's hit area or box reaching into it takes those taps (a plot's data starts under its strip)
      const boxes = el.matches('.vz-plot') ? [{ left: r.left, right: r.right, top: r.top + (parseFloat(cs(el).getPropertyValue('--strip')) || 0), bottom: r.bottom }] : [...el.getClientRects()].filter((q) => q.width >= 6 && q.height >= 6)
      probe: for (const q of boxes) for (const x of [q.left + 2, (q.left + q.right) / 2, q.right - 2]) for (const y of [q.top + 2, (q.top + q.bottom) / 2, q.bottom - 2]) { if (x < 0 || x >= innerWidth || y < 0 || y >= innerHeight) continue
        const o = owner(x, y); if (o && o !== el && !el.contains(o) && !o.contains(el) && !o.closest('.vz-menu, .vz-dialog, .vz-scrim, .vz-tooltip, .vz-notice[data-floating], dialog')) { say('hit-area', `${name(el)}: part of what it draws (${Math.round(x - r.left)}, ${Math.round(y - r.top)} px in) belongs to ${name(o)} with a coarse pointer`); break probe } }
    }
    scrollTo(0, 0)
  }
  hold.remove()
  return out
}
// The page with every token moved: colours inverted, lengths and durations doubled, weights one step heavier, the curves bent. A computed
// colour, length, duration, weight or curve that does not move with them was written out somewhere (a stylesheet, a style attribute, a
// script, an SVG attribute, a custom property of its own, the browser's own defaults), whatever its spelling; an opacity other than 1 and
// any font-variation-settings have no token at all. And every token, read on every element, is the value its theme defines: a token
// redefined below the theme (v7 review, W23 and W24: rule-control and focus redefined to rule in a row of controls) is reported. Every
// element inside .vz is read before and after, in one task, so nothing redraws in between.
function tokenTrace({ css, again, names }) {
  const out = [], seen = new Set(), say = (key, msg) => { if (!seen.has(key) && seen.size < 12) { seen.add(key); out.push(['token', msg]) } }
  const name = (e) => { const t = (e.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 24); return `<${e.tagName.toLowerCase()}${typeof e.className === 'string' && e.className ? '.' + e.className.trim().split(/\s+/).join('.') : (e.className?.baseVal ? '.' + e.className.baseVal.split(/\s+/).join('.') : '')}>${t ? ' "' + t + '"' : ''}` }
  const COLOUR = ['color', 'background-color', 'border-top-color', 'border-right-color', 'border-bottom-color', 'border-left-color', 'outline-color', 'text-decoration-color', 'column-rule-color', 'caret-color']
  const SIDES = ['top', 'right', 'bottom', 'left'], LENGTH = [...SIDES.map((k) => 'margin-' + k), ...SIDES.map((k) => 'padding-' + k), 'row-gap', 'column-gap', 'border-top-left-radius', 'border-top-right-radius', 'border-bottom-left-radius', 'border-bottom-right-radius', 'font-size', 'line-height', 'letter-spacing', 'word-spacing', 'text-indent', 'text-underline-offset', 'text-decoration-thickness', 'min-width', 'min-height', 'max-width', 'max-height', 'outline-offset']
  const DURATION = ['transition-duration', 'transition-delay', 'animation-duration', 'animation-delay']
  const PAINT = /^(text|tspan|path|rect|circle|ellipse|polygon|polyline|line)$/
  const els = [...document.querySelectorAll('.vz, .vz *')].filter((e) => e.getClientRects().length && !e.closest('.vz-sr'))
  // every token, as each element sees it, against what its theme defines
  const roots = new Map(), rootOf = (e) => e.closest('[data-theme]') ?? document.documentElement
  for (const e of els) { const r = rootOf(e); if (!roots.has(r)) { const s = getComputedStyle(r); roots.set(r, names.map((n) => s.getPropertyValue('--' + n).trim())) }
    const want = roots.get(r), s = getComputedStyle(e); for (let i = 0; i < names.length; i++) { const v = s.getPropertyValue('--' + names[i]).trim(); if (v !== want[i]) { say('scope' + names[i], `--${names[i]} is ${v || 'unset'} on ${name(e)}, not the theme's ${want[i]}: a token redefined below its theme`); break } } }
  const snap = () => els.map((e) => { const s = getComputedStyle(e), v = {}, svg = e instanceof SVGElement
    for (const p of COLOUR) v[p] = s.getPropertyValue(p); for (const p of LENGTH) v[p] = s.getPropertyValue(p); for (const p of DURATION) v[p] = s.getPropertyValue(p)
    for (const k of SIDES) v[`border-${k}-width`] = s.getPropertyValue(`border-${k}-style`) === 'none' ? '0px' : s.getPropertyValue(`border-${k}-width`)
    v['outline-width'] = s.outlineStyle === 'none' ? '0px' : s.outlineWidth; v['box-shadow'] = s.boxShadow; v.opacity = s.opacity; v['font-weight'] = s.fontWeight; v['font-variation-settings'] = s.fontVariationSettings
    if (s.transitionDuration.split(',').some((d) => parseFloat(d) > 0)) v['transition-timing-function'] = s.transitionTimingFunction
    if (s.animationName !== 'none' && (!s.animationTimeline || s.animationTimeline === 'auto')) v['animation-timing-function'] = s.animationTimingFunction // a scroll-driven edge follows the scroll, linearly
    if (svg && PAINT.test(e.tagName)) { if (e.tagName !== 'line') v.fill = s.fill; v.stroke = s.stroke; v['stroke-width'] = s.stroke === 'none' ? '0px' : s.strokeWidth; v['fill-opacity'] = s.fillOpacity; v['stroke-opacity'] = s.strokeOpacity }
    if (svg) { delete v['background-color']; for (const p of LENGTH) if (!/^(font-size|letter-spacing|word-spacing)$/.test(p)) delete v[p] }
    return v })
  // transitions held still in both readings (a transition would report the old value as the new one); their durations are still read
  const hold = document.createElement('style'); hold.textContent = '.vz, .vz *, .vz *::before, .vz *::after { transition-property: none !important; animation-play-state: paused !important; }'; document.head.appendChild(hold)
  const a = snap(), st = document.createElement('style'); st.textContent = css; document.head.appendChild(st); const b = snap(); st.remove(); hold.remove()
  const stuck = [] // what doubling did not move
  const zero = (x) => /^(0(px|s|ms)?|0px 0px|none|auto|normal|medium|from-font|rgba\(0, 0, 0, 0\)|transparent)$/.test(x.trim())
  const parts = (x) => x.match(/rgba?\([^)]*\)|-?[\d.]+px|-?[\d.]+m?s/g) ?? []
  els.forEach((e, i) => { for (const [p, v] of Object.entries(a[i])) { const w = b[i][p]
    if (p === 'opacity' || p === 'fill-opacity' || p === 'stroke-opacity') { if (v !== '1') say(e.tagName + p + v, `${p}: ${v} on ${name(e)}: there is no opacity token`); continue }
    if (p === 'font-variation-settings') { if (v !== 'normal') say(p + v, `font-variation-settings: ${v} on ${name(e)}: weights come from the type tokens, never from a variation axis`); continue }
    if (/%/.test(v) || /(min|max|fit)-content|none/.test(v)) continue
    if (p === 'box-shadow' || /duration|delay/.test(p)) { const pa = parts(v), pb = parts(w); pa.forEach((x, j) => { if (!zero(x) && x === pb[j]) say(p + x, `${p} on ${name(e)} holds ${x}, which does not come from a token (${v.slice(0, 60)})`) }); continue }
    if (zero(v) && !/timing|weight/.test(p)) continue
    if (v === w) stuck.push([e, p, v]) } })
  // Doubled lengths can change a table's form (it folds when it is narrower than a size), and the other form's value can be twice this one's by
  // chance. Tripled, it is not: what stands still in both readings is written out.
  if (stuck.length) { document.head.append(hold, Object.assign(st, { textContent: again })); const now = stuck.map(([e, p]) => getComputedStyle(e).getPropertyValue(p)); st.remove(); hold.remove()
    stuck.forEach(([e, p, v], i) => { if (now[i] === v) say(p + v, `${p}: ${v} on ${name(e)} does not come from a token`) }) }
  return out
}
// Charts, as the page opened them, before anything below lays out what is skipped (v9; the v8 review's B1 and V4). For every chart shown:
//   skip     it computes content-visibility: auto (a later rule that undoes the skipping makes a change of theme restyle every chart);
//   reserve  its reserved height (min-height, what it is while skipped or before its data arrives) is what it draws, laid out, to a pixel,
//            whether or not it sets --legend-rows: a chart that reserves less than it draws moves the page when it loads scrolled past it.
//            On a wall, which does not scroll, it draws no more than its cell holds.
function charts() {
  const out = [], title = (c) => (c.closest('.vz-panel')?.querySelector('.vz-panel-title')?.textContent ?? c.id ?? '').trim().replace(/\s+/g, ' ').slice(0, 48)
  for (const c of document.querySelectorAll('.vz-chart')) { if (!c.getClientRects().length) continue
    const cs = getComputedStyle(c), cv = cs.contentVisibility, reserved = parseFloat(cs.minHeight) || 0, rows = cs.getPropertyValue('--legend-rows').trim()
    if (cv !== 'auto') out.push(['skip', `the chart "${title(c)}" computes content-visibility: ${cv}: off screen it is restyled on every change of theme (v8; the v8 review's V4)`])
    const stands = c.getBoundingClientRect().height
    c.style.setProperty('content-visibility', 'visible', 'important'); c.style.setProperty('min-height', '0px', 'important'); const drawn = c.getBoundingClientRect().height
    c.style.removeProperty('min-height'); c.style.removeProperty('content-visibility')
    if (c.closest('[aria-busy="true"]')) continue // it waits for its first answer and draws nothing yet: that its panel takes the same room then is `still`'s
    const wall = c.closest('.vz-wall') // a wall does not scroll, and its cells share out the window's height: a chart there reserves nothing, and must not draw past its cell
    if (wall) { const cell = c.parentElement.getBoundingClientRect().height, tall = Math.max(stands, drawn); if (tall > cell + 1) out.push(['reserve', `the chart "${title(c)}" on a wall draws ${Math.round(tall)} px in a cell of ${Math.round(cell)} px`]); continue }
    if (Math.abs(reserved - drawn) > 1) out.push(['reserve', `the chart "${title(c)}" reserves ${Math.round(reserved * 10) / 10} px and draws ${Math.round(drawn * 10) / 10} px${rows ? '' : ' (it sets no --legend-rows)'}: skipped off screen or waiting for its data it is the wrong height, and a page that loads scrolled past it moves (the v8 review's B1)`]) }
  return out
}
// Colours eased, as computed (v9; the v8 review's V2b and V3): an element whose transition, however it is written (a custom property in
// transition-property, a logical longhand, a shorthand, all), names a property that carries a colour with a duration above zero. Read with
// nothing held still, at rest; tools/audit.mjs also reads it under a hovering mouse and counts the transitions a change of theme starts.
const COLOUR_PROP = String.raw`^(all|.*color|background|border(-(top|right|bottom|left|block|inline)(-(start|end))?)?|outline|fill|stroke|box-shadow|text-shadow|text-decoration|text-emphasis|column-rule|-webkit-text-stroke)$`
function eased(colour) {
  const out = [], re = new RegExp(colour), seen = new Set()
  for (const el of document.querySelectorAll('.vz, .vz *')) { const s = getComputedStyle(el); if (s.transitionProperty === 'none') continue
    const props = s.transitionProperty.split(',').map((x) => x.trim()), ds = s.transitionDuration.split(',').map((x) => parseFloat(x) || 0)
    const hit = props.filter((p, i) => re.test(p) && ds[i % ds.length] > 0); if (!hit.length) continue
    const k = `${el.tagName}.${el.className?.baseVal ?? el.className}|${hit.join()}`; if (seen.has(k)) continue; seen.add(k)
    out.push(['motion', `<${el.tagName.toLowerCase()}${typeof el.className === 'string' && el.className ? '.' + el.className.trim().split(/\s+/).join('.') : ''}> eases ${hit.join(', ')} over ${s.transitionDuration}: no colour is eased (Motion; a change of theme would start a transition on it)`]); if (out.length >= 6) break }
  return out
}
// A change of theme, as drawn: the theme is set and the transitions running in the frame it is drawn are counted (v9; the v8 review's V2b
// and V3: speed.mjs counts them on the fixture only, which has no input). Returns [count, what the first one eases].
function themeTo([th, colour]) { document.documentElement.dataset.theme = th
  return new Promise((done) => requestAnimationFrame(() => { const t = document.getAnimations().filter((a) => a instanceof CSSTransition && a.playState === 'running' && new RegExp(colour).test(a.transitionProperty)), a = t[0] // colours only: a measured bar still moving from load is not the theme's
    done([t.length, a ? `<${a.effect?.target?.tagName?.toLowerCase()}${typeof a.effect?.target?.className === 'string' ? '.' + a.effect.target.className.trim().split(/\s+/).join('.') : ''}> ${a.transitionProperty}` : '']) })) }
// What content-visibility: auto skips off screen is drawn as it is on screen: the audit scrolls a control to the middle and hit-tests it
// in the same task, before the browser could render what came into view, so every such element is laid out now, keeping the containment
// (layout, style, paint) and the clip margin it has on screen (v8: charts are content-visibility: auto)
function onScreen() { for (const e of document.querySelectorAll('*')) if (getComputedStyle(e).contentVisibility === 'auto') { e.style.setProperty('content-visibility', 'visible', 'important'); e.style.setProperty('contain', 'layout style paint', 'important') } }
// moved tokens, for tokenTrace: colours inverted, px, ch and ms doubled (or `by`), weights one step heavier, curves bent
function perturbedCss(tokenCss, t, by = 2) {
  const inv = (x) => String(x).replace(/#([0-9a-f]{6})\b/gi, (_, h) => '#' + [0, 2, 4].map((i) => (255 - parseInt(h.slice(i, i + 2), 16)).toString(16).padStart(2, '0')).join('')).replace(/#([0-9a-f]{3})\b/gi, (_, h) => '#' + [...h].map((c) => (15 - parseInt(c, 16)).toString(16).repeat(2)).join('')).replace(/rgba?\((\d+)\s*,\s*(\d+)\s*,\s*(\d+)/g, (_, r, g, b) => `rgba(${255 - r}, ${255 - g}, ${255 - b}`)
  const dbl = (x) => String(x).replace(/(-?\d*\.?\d+)(px|ch|ms|dvh|vw|cqw|cqh|rem)\b/g, (_, n, u) => `${+n * by}${u}`) // dvh: viewport-block, the docs' contents
  const bend = (x) => String(x).replace(/^linear$/, 'cubic-bezier(0.1, 0.3, 0.7, 0.9)').replace(/cubic-bezier\(([^)]*)\)/, (_, a) => `cubic-bezier(${a.split(',').map((n, i) => (i % 2 ? +n : Math.min(1, +n + 0.13)).toString()).join(', ')})`)
  const move = (x) => bend(dbl(inv(x))), u = JSON.parse(JSON.stringify(t))
  for (const k of u.color.tokens) k.value = typeof k.value === 'string' ? move(k.value) : Object.fromEntries(Object.entries(k.value).map(([th, v]) => [th, move(v)]))
  for (const f of Object.keys(u)) if (Array.isArray(u[f]?.tokens) && f !== 'color') for (const k of u[f].tokens) k.value = typeof k.value === 'string' ? move(k.value) : Object.fromEntries(Object.entries(k.value).map(([th, v]) => [th, move(v)]))
  for (const g of u.type.groups) for (const st of g.styles) { st.fontSize = dbl(st.fontSize); st.lineHeight = dbl(st.lineHeight); st.fontWeight = Math.min(900, +st.fontWeight + 100) }
  const { tokensCss, typeCss } = tokenCss(u); return tokensCss + typeCss
}
// a press, as painted, by a real pointer: a finger (CDP touch events, held) at the coarse width, a mouse (moved over, then held) at the
// fine one; each kind of control (v5 review, M3; mutants Y18, W5). The press must be the press token, not the rest and not the hover.
async function pointerPress(page, how) {
  const out = [], rgb = (v) => { v = String(v).trim(); if (!v.startsWith('#')) return v.replace(/\s*,\s*/g, ', '); const h = v.slice(1); return `rgb(${parseInt(h.slice(0, 2), 16)}, ${parseInt(h.slice(2, 4), 16)}, ${parseInt(h.slice(4, 6), 16)})` }
  const cdp = how === 'touch' ? await page.context().newCDPSession(page) : null
  const n = await page.evaluate(() => { const kinds = ['.vz-button:not([data-tone]):not([data-quiet])', '.vz-button[data-quiet]', '.vz-button[data-tone]', '.vz-segmented button:is([aria-pressed="true"], [aria-checked="true"])', '.vz-segmented button:not([aria-pressed="true"], [aria-checked="true"])', '.vz-segmented a[aria-current]', '.vz-segmented a:not([aria-current])', '.vz-menu [role^="menuitem"]', '.vz-choice', '.vz-bar a', '.vz-bar-search', '.vz-search-list [role="option"]', '.vz-sort', '.vz-tree-toggle', '.vz-log-open', '.vz-legend-table tbody tr[data-key] .vz-series'] // a chosen segment too: its press must outrank its chosen fill
    const modal = document.querySelector('dialog:modal'); let i = 0; for (const e of document.querySelectorAll('[data-vz-probe]')) e.removeAttribute('data-vz-probe')
    for (const k of kinds) { let c = 0; for (const el of document.querySelectorAll(k)) { if (c >= 2) break; if (el.dataset.vzProbe || el.disabled || el.closest('[inert], [aria-busy="true"], [hidden], .vz-sr') || (modal && !modal.contains(el)) || !el.getClientRects().length || getComputedStyle(el).visibility !== 'visible' || (el.checkVisibility && !el.checkVisibility())) continue; el.dataset.vzProbe = String(i++); c++ } }
    return i })
  const paint = (i) => page.evaluate((i) => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => { const el = document.querySelector(`[data-vz-probe="${i}"]`), p = el.matches('.vz-series') ? el.closest('tr').querySelector('td') : el; done(getComputedStyle(p).backgroundColor) }))), i)
  for (let i = 0; i < n; i++) {
    const at = await page.evaluate((i) => { const el = document.querySelector(`[data-vz-probe="${i}"]`); el.scrollIntoView({ block: 'center', inline: 'nearest' }); const r = el.getBoundingClientRect(), p = el.matches('.vz-series') ? el.closest('tr').querySelector('td') : el, tone = el.closest('[data-tone]')?.dataset.tone
      const x = r.left + r.width / 2, y = r.top + r.height / 2, hit = document.elementFromPoint(x, y), root = el.closest('[data-theme]') ?? document.documentElement
      return { x, y, own: !!hit && (hit === el || el.contains(hit) || (el.matches('.vz-series') && el.closest('tr').contains(hit))), rest: getComputedStyle(p).backgroundColor, want: getComputedStyle(root).getPropertyValue(tone ? `--${tone}-pressed` : '--pressed').trim(), what: `${el.tagName.toLowerCase()}.${[...el.classList].join('.')} "${(el.textContent || '').trim().slice(0, 24)}"` } }, i)
    if (!at.own) continue
    let now, hover = at.rest
    // while held, data-pressed is on the control and a pressable ancestor only, never on body: there it restyles every cell of every
    // table on each press and release (v8: the theme change's trace)
    const wide = () => page.evaluate(() => document.body.hasAttribute('data-pressed') ? [...document.querySelectorAll('[data-pressed]')].length : 0)
    let marked = 0
    if (cdp) { await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: at.x, y: at.y }] }); now = await paint(i); marked = await wide(); await cdp.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] }) }
    else { await page.mouse.move(at.x, at.y); hover = await paint(i); await page.mouse.down(); now = await paint(i); marked = await wide(); await page.mouse.move(1, 1); await page.mouse.up() } // released away from it: nothing is clicked
    if (marked) out.push(['press', `${how === 'touch' ? 'a finger' : 'a mouse'} held on ${at.what} marks body and ${marked - 1} other elements data-pressed: every ancestor, not the control and its pressable ancestors`])
    if (now === at.rest || now === hover || now !== rgb(at.want)) out.push(['press', `${how === 'touch' ? 'a finger' : 'a mouse'} held on ${at.what} paints ${now} (at rest ${at.rest}${how === 'mouse' ? ', hovered ' + hover : ''}); its press is ${rgb(at.want)}`])
  }
  return out.slice(0, 6)
}
// a mouse over each kind of control, legend row and chart: the focus ring, a dashed swatch and emphasis hold while hovered (v7 review, M3)
async function hoverGuards(page) {
  const out = []
  const n = await page.evaluate(() => { let i = 0; for (const e of document.querySelectorAll('[data-vz-hover]')) e.removeAttribute('data-vz-hover')
    const modal = document.querySelector('dialog:modal'), ok = (el) => !el.disabled && !el.closest('[inert], [hidden], .vz-sr') && !(modal && !modal.contains(el)) && el.getClientRects().length && getComputedStyle(el).visibility === 'visible' && (!el.checkVisibility || el.checkVisibility())
    for (const k of ['.vz-button', '.vz-segmented button', '.vz-segmented a', '.vz-bar a', '.vz-bar-search', '.vz-choice', 'a.vz-link', '.vz-sort', '.vz-input', '.vz-legend-table tbody tr[data-key] .vz-series']) { let c = 0; for (const el of document.querySelectorAll(k)) { if (c >= 2) break; if (!ok(el)) continue; el.dataset.vzHover = String(i++); c++ } }
    return i })
  for (let i = 0; i < n; i++) {
    const at = await page.evaluate((i) => { const el = document.querySelector(`[data-vz-hover="${i}"]`); el.scrollIntoView({ block: 'center', inline: 'nearest' }); const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 } }, i)
    await page.mouse.move(at.x, at.y)
    const bad = await page.evaluate(([i, colour]) => new Promise((done) => requestAnimationFrame(() => { const el = document.querySelector(`[data-vz-hover="${i}"]`), msgs = []
      { const s = getComputedStyle(el), ds = s.transitionDuration.split(',').map((x) => parseFloat(x) || 0), hit = s.transitionProperty.split(',').map((x) => x.trim()).filter((p, k) => new RegExp(colour).test(p) && ds[k % ds.length] > 0) // a transition set on hover only (v9)
        if (hit.length) msgs.push(['motion', `hovered: <${el.tagName.toLowerCase()}.${[...el.classList].join('.')}> eases ${hit.join(', ')} over ${s.transitionDuration}: no colour is eased`]) }
      el.focus({ focusVisible: true, preventScroll: true }); if (document.activeElement === el && el.matches(':focus-visible')) { const b = window.__vzRing(el); if (b) msgs.push(['focus', 'hovered: ' + b]) }
      const sw = el.closest('tr')?.querySelector('.vz-swatch[data-series="5"], .vz-swatch[data-series="6"], .vz-swatch[data-series="7"], .vz-swatch[data-series="8"]'); if (sw && !sw.closest('[data-off]') && !sw.closest('[data-error]')) { const b = window.__vzSwatch(sw); if (b) msgs.push(['guard', 'hovered: ' + b]) }
      const chart = el.closest('.vz-chart'); if (chart && el.matches('.vz-series')) { const b = window.__vzEmph(chart); if (b) msgs.push(['guard', 'hovered: ' + b]) }
      el.blur(); done(msgs) })), [i, COLOUR_PROP])
    out.push(...bad)
  }
  await page.mouse.move(1, 1)
  return out.slice(0, 6)
}
// with reduced motion requested, nothing transitions and nothing animates by the clock (Reduced motion; mutants Y14, W6)
function stillness() {
  const out = []; for (const el of document.querySelectorAll('.vz, .vz *')) { const s = getComputedStyle(el)
    if (s.transitionDuration.split(',').some((d) => parseFloat(d) > 0) && s.transitionProperty !== 'none') out.push(['motion', `<${el.tagName.toLowerCase()}.${[...el.classList].join('.')}> transitions ${s.transitionProperty} over ${s.transitionDuration} with reduced motion requested`])
    if (s.animationName !== 'none' && (!s.animationTimeline || s.animationTimeline === 'auto')) out.push(['motion', `<${el.tagName.toLowerCase()}.${[...el.classList].join('.')}> animates ${s.animationName} with reduced motion requested`])
    if (out.length >= 6) break }
  return out
}

// Every menu, opened as a person opens it, lies within the page. Run last: it moves the focus.
function menus() {
  const out = [], wide = document.documentElement.clientWidth
  for (const b of document.querySelectorAll('.vz-menu-anchor > [aria-haspopup][aria-controls]')) { const m = b.parentElement.querySelector(':scope > .vz-menu'); if (!m || !b.getClientRects().length || !b.checkVisibility()) continue
    const was = m.hasAttribute('data-open'); if (!was) b.click()
    const r = m.getBoundingClientRect(), by = Math.round(Math.max(-r.left, r.right - wide)); if (!was && m.hasAttribute('data-open')) b.click()
    if (r.width && by > 0) out.push(['menu', `"${m.getAttribute('aria-label') ?? b.textContent.trim()}", opened, leaves the page by ${by} px at the ${r.left < 0 ? 'left' : 'right'}`])
    const at = b.getBoundingClientRect(), acts = b.closest('.vz-head-acts'), beside = acts && b.matches('[data-icon]') ? [...acts.children].filter((e) => !e.contains(b) && !e.matches('.vz-head-age') && e.getClientRects().length).map((e) => e.getBoundingClientRect()) : []
    if (beside.length && !beside.some((q) => q.top < at.bottom && q.bottom > at.top)) out.push(['menu', `the control of "${m.getAttribute('aria-label') ?? b.textContent.trim()}" stands alone on a row, under the other acts`])
    if (out.length >= 4) break }
  return out
}

// With forced colours the browser paints the system's ground behind every line of text, as tall as the face is (1.2 of its size, whatever the
// line is). Large figures on a tight line then cut the tails of the words above them (v10: the walls' names). What is painted later covers, so
// only text that comes before in the page and is not lifted out of the flow can be cut; what lies over the page on purpose (a menu) is left out,
// and so is what nobody sees: text in a closed <details>, and what a box cuts off (a log message past its last line).
function covered() {
  const clips = new Map(), clipOf = (e) => { if (clips.has(e)) return clips.get(e) // the part of the page in which e's own text can be seen
    const up = e.parentElement ? clipOf(e.parentElement) : { x0: -Infinity, y0: -Infinity, x1: Infinity, y1: Infinity }, s = getComputedStyle(e); let c = up
    if (e !== document.body && e !== document.documentElement && (s.overflowX !== 'visible' || s.overflowY !== 'visible')) { const b = e.getBoundingClientRect(); c = { x0: Math.max(up.x0, b.left), y0: Math.max(up.y0, b.top), x1: Math.min(up.x1, b.right), y1: Math.min(up.y1, b.bottom) } }
    clips.set(e, c); return c }
  const runs = [], out = [], lifted = (e, other) => { for (let x = e; x && !x.contains(other); x = x.parentElement) if (getComputedStyle(x).position !== 'static') return true; return false }
  const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
  for (let n; (n = w.nextNode());) { const e = n.parentElement, s = getComputedStyle(e); if (!n.data.trim() || !e.getClientRects().length || !e.checkVisibility() || s.visibility !== 'visible' || e.closest('svg, .vz-sr, .vz-menu, .vz-tooltip, dialog')) continue
    const r = document.createRange(), c = clipOf(e); r.selectNodeContents(n)
    for (const b of r.getClientRects()) { const x0 = Math.max(b.left, c.x0), x1 = Math.min(b.right, c.x1), y0 = Math.max(b.top, c.y0), y1 = Math.min(b.bottom, c.y1)
      if (x1 - x0 > 1 && y1 - y0 > 1) runs.push({ e, words: n.data.trim().slice(0, 32), x0, x1, y0, y1, plate: s.forcedColorAdjust !== 'none' }) } }
  runs.forEach((a, i) => { for (const b of runs.slice(i + 1)) { if (!b.plate || a.e === b.e || b.y0 <= a.y0) continue
    const by = Math.min(a.y1, b.y1) - b.y0; if (by > 2 && Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0) > 1 && !lifted(a.e, b.e)) { out.push(['covered', `with forced colours the ground behind "${b.words}" covers the lowest ${Math.round(by)} px of "${a.words}"`]); break } } })
  return out.slice(0, 6)
}

// Every line is painted there, also a transparent one, and fills and shadows are gone. What a menu holds is looked at whether or not it is open.
function forced() {
  const out = [], cs = getComputedStyle, say = (m) => { if (out.length < 8) out.push(['forced', `with forced colours ${m}`]) }, word = (e) => `"${(e.getAttribute('aria-label') ?? e.textContent).trim().replace(/\s+/g, ' ').slice(0, 28)}"`
  const probe = document.body.appendChild(document.createElement('i')); probe.style.cssText = 'color: Canvas; position: absolute'; const ground = cs(probe).color; probe.remove()
  const none = (c) => /^rgba\(.*, 0\)$/.test(c), seen = (c) => !none(c) && c !== ground, SIDES = ['Top', 'Right', 'Bottom', 'Left'], lines = (s) => SIDES.map((x) => parseFloat(s[`border${x}Width`]) > 0 && s[`border${x}Style`] !== 'none' && seen(s[`border${x}Color`]) ? s[`border${x}Width`] + s[`border${x}Color`] : '-')
  const drawn = (e) => JSON.stringify([cs(e).backgroundColor, parseFloat(cs(e).outlineWidth) > 0 && cs(e).outlineStyle !== 'none', lines(cs(e)), ...['::before', '::after'].map((p) => { const s = cs(e, p); return s.content === 'none' || s.visibility === 'hidden' || s.display === 'none' ? '' : [s.backgroundColor, lines(s)] })])
  for (const c of document.querySelectorAll(':is([role^="menuitem"], [role="radio"])[aria-checked="true"], :is([role="tab"], [role="option"])[aria-selected="true"]')) { const other = [...(c.closest('[role="menu"], [role="radiogroup"], [role="tablist"], [role="listbox"], .vz-menu')?.querySelectorAll(c.hasAttribute('aria-checked') ? '[aria-checked="false"]' : '[aria-selected="false"]') ?? [])].find((e) => !e.matches(':focus') && drawn(e) === drawn(c)); if (other) say(`${word(other)}, not chosen, is drawn like ${word(c)}, which is`) }
  for (const c of document.querySelectorAll('tbody tr:is([aria-selected="true"], [aria-current])')) { const row = (r) => JSON.stringify([drawn(r), drawn(r.cells[0]), r.cells.length > 1 ? drawn(r.cells[1]) : '']), other = c.cells.length && [...c.parentElement.rows].find((r) => r.cells.length === c.cells.length && !r.matches('[aria-selected="true"], [aria-current]')); if (other && row(other) === row(c)) { say(`the row ${word(c.cells[0])}, chosen, is drawn like ${word(other.cells[0])}, which is not`); break } }
  const tried = new Set(); for (const e of document.querySelectorAll('.vz :is(a[href], button, input, select, textarea, summary, [tabindex="0"])')) { const key = e.tagName + e.className + (e.closest('[class]:not(a, button, input, select, textarea, summary)')?.className ?? ''); if (tried.has(key) || e.disabled || !e.getClientRects().length || !e.checkVisibility() || e.closest('[inert]')) continue; tried.add(key)
    e.focus({ focusVisible: true, preventScroll: true }); if (document.activeElement !== e || !e.matches(':focus-visible')) continue; if (![e, e.closest('label'), e.closest('td, th'), e.closest('tr'), e.parentElement].some((x) => x && parseFloat(cs(x).outlineWidth) > 0 && cs(x).outlineStyle !== 'none' && seen(cs(x).outlineColor))) say(`${word(e)} has no focus ring`) } document.activeElement?.blur?.()
  const up = (e) => { for (let x = e; x; x = x.parentElement) { const b = cs(x).backgroundColor; if (!none(b)) return b } return ground }, light = (c) => { const [r, g, b] = c.match(/[\d.]+/g).map((v) => (v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4); return 0.2126 * r + 0.7152 * g + 0.0722 * b }
  for (const e of document.querySelectorAll('.vz *')) { if (!e.getClientRects().length || !e.checkVisibility() || e.closest('svg, .vz-sr')) continue
    const s = cs(e); for (const p of ['::before', '::after']) { const t = cs(e, p); const px = (x) => parseFloat(t[x]) || 0, across = px('borderLeftWidth') + px('borderRightWidth'), down = px('borderTopWidth') + px('borderBottomWidth'); if (t.content === '""' && t.visibility === 'visible' && across && down && px('width') <= across && px('height') <= down && lines(t).filter((l) => l !== '-').length > 1) say(`the triangle of ${word(e)} is a block`) }
    if (s.forcedColorAdjust === 'none' && s.visibility === 'visible' && [...e.childNodes].some((n) => n.nodeType === 3 && n.data.trim())) { const [a, b] = [light(s.color), light(up(e))].sort((x, y) => y - x); if ((a + 0.05) / (b + 0.05) < 3) say(`${word(e)} is ${((a + 0.05) / (b + 0.05)).toFixed(1)}:1 on the fill behind it`) } }
  for (const e of document.querySelectorAll('.vz-table-wrap, .vz-nav, .vz-tabs')) if (e.getClientRects().length && e.scrollWidth <= e.clientWidth + 1 && lines(cs(e))[1] !== '-') { say(`${word(e)} fits and has the edge that says there is more`); break }
  for (const e of document.querySelectorAll('.vz-waterfall-bar, .vz-progress-bar')) if (e.getBoundingClientRect().width > 0 && !seen(cs(e).backgroundColor)) { say(`a bar (${e.className}) is not there`); break }
  for (const e of document.querySelectorAll('.vz-menu, .vz-tooltip, .vz-dialog, dialog.vz-search, .vz-notice[data-floating]')) if (e.getClientRects().length && !(parseFloat(cs(e).outlineWidth) > 0 && cs(e).outlineStyle !== 'none') && lines(cs(e)).includes('-')) { say(`${e.className.split(' ')[0]} lies over the page without a line round it`); break }
  return out
}

const types = { '.html': 'text/html; charset=utf-8', '.json': 'application/json', '.css': 'text/css', '.js': 'text/javascript', '.woff2': 'font/woff2', '.png': 'image/png', '.svg': 'image/svg+xml' }
const server = createServer((req, res) => { const p = join(root, decodeURIComponent(new URL(req.url, 'http://x').pathname)); if (!p.startsWith(root) || !existsSync(p) || statSync(p).isDirectory()) { res.writeHead(404); res.end(); return } res.writeHead(200, { 'content-type': types[extname(p)] ?? 'application/octet-stream' }); res.end(readFileSync(p)) })
const port = await new Promise((ok) => server.listen(0, '127.0.0.1', () => ok(server.address().port))), urlOf = (p) => `http://127.0.0.1:${port}/${relative(root, p)}`
let browser = await chromium.launch(); const results = [], started = Date.now()
for (const c of reloadOnly ? [] : configs) {
  const ctx = await browser.newContext({ viewport: { width: c.w, height: c.h ?? 900 }, deviceScaleFactor: c.zoom ?? 1, ...(c.coarse ? { hasTouch: true, isMobile: true } : {}) })
  const page = await ctx.newPage(); let errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  for (const p of pages.filter((x) => onWall(x) === !!c.wall)) {
    errors = []
    let skipped = []
    try { await page.goto(urlOf(p), { waitUntil: 'load', timeout: 60000 }); await page.waitForTimeout(/fixture/.test(p) ? 600 : 0); await page.evaluate(() => document.fonts.ready); skipped = await page.evaluate(charts); await page.evaluate(onScreen); await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))); await page.waitForTimeout(120) } catch (e) { results.push({ page: p, config: label(c), kind: 'load', msg: e.message.split('\n')[0] }); continue }
    const found = [...skipped, ...await page.evaluate(audit, { coarse: !!c.coarse, words: true })]
    const fine = (c.w === 1500 && !c.zoom && !c.coarse) || c.w === 1920, touch = c.w === 400 && !!c.coarse
    if (fine || c.coarse) for (const theme of ['light', 'dark']) { // every guard in both themes, at both pointers (v7 review, M3)
      const tag = (list) => list.map(([k, m]) => [k, `${theme}: ${m}`])
      const [running, first] = await page.evaluate(themeTo, [theme, COLOUR_PROP]) // light, then dark: the second is a change of every colour (v9)
      if (running) found.push(['motion', `a change of theme to ${theme} leaves ${running} transition(s) running in the frame it is drawn (the first: ${first}): no colour is eased`])
      if (fine || touch) found.push(...tag(await page.evaluate(eased, COLOUR_PROP))) // as computed, nothing held still (v9)
      if (fine) await page.keyboard.press('Shift') // keyboard modality, so a focused control shows its ring as from the keyboard
      found.push(...tag(await page.evaluate(guards, { fine, coarse: !!c.coarse, hitOnly: !fine && !touch }))) // hit areas at every coarse width
      if (fine || touch) {
        found.push(...tag(await pointerPress(page, touch ? 'touch' : 'mouse')))
        if (fine) { await page.keyboard.press('Shift'); found.push(...tag(await hoverGuards(page))) }
        found.push(...tag(await page.evaluate(tokenTrace, { css: perturbed[0], again: perturbed[1], names: tokenNames })))
      }
    }
    if (c.w === 1500 && !c.zoom && !c.coarse && /compositions|fixture/.test(p)) found.push(...(await page.evaluate(words)))
    // the sans face preloaded in the head (project/README.md, Type), so text is drawn in it from the first frame and nothing rewraps when it
    // arrives (v9: the previews and the reference did not preload it, and a reload moved their charts by 0.01 to 0.02 when it came)
    if (c.w === 1500 && !c.zoom && !c.coarse && !(await page.evaluate(() => !!document.querySelector('head link[rel="preload"][as="font"][href*="SchibstedGrotesk"]')))) found.push(['font', 'the page does not preload the sans face (link rel="preload" as="font" in its head): its text rewraps when the face arrives'])
    found.push(...(await page.evaluate(menus)))
    if (c.w === 1500 && !c.zoom && !c.coarse) { for (const w of [320, 360, 400, 560]) { await page.setViewportSize({ width: w, height: 800 }); await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))); found.push(...(await page.evaluate(menus)).map(([k, m]) => [k, `in a window of ${w} px: ${m}`])) }
      await page.setViewportSize({ width: c.w, height: c.h ?? 900 }) }
    for (const e of errors) found.push(['script', e])
    for (const [kind, msg] of found) results.push({ page: p, config: label(c), kind, msg })
  }
  await ctx.close()
  process.stdout.write(`\r${label(c).padEnd(16)} done, ${results.length} finding(s) so far, ${Math.round((Date.now() - started) / 1000)} s`)
}
for (const f of reloadOnly ? [] : [{ w: 1440, h: 900 }, { w: 400, h: 800, coarse: true }, { w: 1920, h: 1080, wall: true }]) { // forced colours
  const ctx = await browser.newContext({ viewport: { width: f.w, height: f.h }, forcedColors: 'active', ...(f.coarse ? { hasTouch: true, isMobile: true } : {}) }), page = await ctx.newPage()
  for (const p of pages.filter((x) => onWall(x) === !!f.wall)) { try { await page.goto(urlOf(p), { waitUntil: 'load', timeout: 60000 }); await page.evaluate(() => document.fonts.ready) } catch { continue } // reported above
    for (const [kind, msg] of [...await page.evaluate(covered), ...await page.evaluate(forced)]) results.push({ page: p, config: `${f.w}${f.coarse ? ' coarse' : ''} forced colours`, kind, msg }) }
  await ctx.close() }
for (const rm of reloadOnly ? [] : [{ w: 1500 }, { w: 400, coarse: true }]) { // reduced motion: one more pass at each pointer, in both themes
  const ctx = await browser.newContext({ viewport: { width: rm.w, height: 900 }, reducedMotion: 'reduce', ...(rm.coarse ? { hasTouch: true, isMobile: true } : {}) }), page = await ctx.newPage()
  for (const p of pages.filter((x) => !onWall(x))) { try { await page.goto(urlOf(p), { waitUntil: 'load', timeout: 60000 }); await page.waitForTimeout(/fixture/.test(p) ? 600 : 0); await page.evaluate(onScreen) } catch { continue }
    for (const theme of ['light', 'dark']) { await page.evaluate((th) => { document.documentElement.dataset.theme = th }, theme)
      for (const [kind, msg] of await page.evaluate(stillness)) results.push({ page: p, config: `${rm.w}${rm.coarse ? ' coarse' : ''} reduced motion`, kind, msg: `${theme}: ${msg}` }) } }
  await ctx.close() }
// The first screen (v10; project/review.md, "First screen" and "Once"): the composed screens made of vz-view and the walls, as a person
// opens them at 1440 by 900 with a mouse and at 400 by 800 with a finger, counted and judged by tools/lib/first-screen.mjs.
const firsts = []
for (const f of reloadOnly ? [] : [{ w: 1440, h: 900 }, { w: 720, h: 900 }, { w: 400, h: 800, coarse: true }, { w: 1920, h: 1080, wall: true }]) {
  const ctx = await browser.newContext({ viewport: { width: f.w, height: f.h }, ...(f.coarse ? { hasTouch: true, isMobile: true } : {}) }), page = await ctx.newPage()
  for (const p of pages.filter((x) => /compositions|\/flows\//.test(x) && onWall(x) === !!f.wall)) {
    try { await page.goto(urlOf(p), { waitUntil: 'load', timeout: 60000 }); await page.evaluate(() => document.fonts.ready); await page.waitForTimeout(200) } catch { continue } // reported above
    if (!(await page.evaluate(() => !!document.querySelector('.vz-view, .vz-wall')))) continue
    const c = await page.evaluate(count); firsts.push({ ...c, tall: c.page, page: p }); for (const [kind, msg] of judge(c)) results.push({ page: p, config: `${f.w}x${f.h}`, kind, msg }) }
  await ctx.close() }
// What an act leaves behind, and what comes by itself, moves no act (v10; its review, V-1).
const followers = reloadOnly ? [] : pages.map((p) => [p, /<html[^>]* data-after="([\w-]+)"/.exec(readFileSync(p, 'utf8'))?.[1]]).filter(([, after]) => after)
for (const w of followers.length ? [320, 400, 640, 720, 800, 1000, 1440] : []) { const phone = w < 640, ctx = await browser.newContext({ viewport: { width: w, height: 900 }, ...(phone ? { hasTouch: true, isMobile: true } : {}) }), page = await ctx.newPage(), stood = new Map()
  const acts = async (p) => { if (!stood.has(p)) { await page.goto(urlOf(p), { waitUntil: 'load', timeout: 60000 }); await page.evaluate(() => document.fonts.ready); await page.waitForTimeout(100); stood.set(p, await page.evaluate(places)) } return stood.get(p) }
  for (const [p, after] of followers) { const before = resolve(p, '..', `${after}.html`)
    try { for (const [kind, msg] of moved(await acts(before), await acts(p))) results.push({ page: p, config: `${w} after ${after}`, kind, msg }) } catch (e) { results.push({ page: p, config: `${w} after ${after}`, kind: 'load', msg: e.message.split('\n')[0] }) } }
  await ctx.close() }
// Reload while scrolled to a chart, and a jump to a chart after load (v9; the v8 review's B1). Every system page with a chart, at both
// layouts (1500 px with a fine pointer, 400 px with a coarse one); every chart on it (--quick: the middle one and the last, but with --reload-only every one). For each: the
// page loads at its top; the chart is jumped to (scrolled to the top of the window, as a link or a search on the page does), and the layout
// shift and how far the chart moves after the jump are read 500 ms later; then the page is reloaded, the browser restores the position,
// and 2 s after the load (as the review read it) the reload's layout shift and where the chart landed are read. Fails at a layout shift of 0.05 or more (the
// rubric's Narrow and zoom row: judged at any load), or a chart that does not land where it was (more than 1 px).
// The pointer of this pass's 400 px layout (v9, second review, B1) is made coarse in Blink itself, by a command-line switch, in a browser
// of its own, with isMobile for the phone's viewport and WITHOUT hasTouch. Playwright's hasTouch makes the pointer coarse by DevTools touch
// emulation, and a document that is being replaced by a reload loses that emulation between its beforeunload and its pagehide: its pointer
// turns fine, every @media (pointer: coarse) rule stops applying, the page gets shorter, and the browser records and restores the scroll
// position of that shorter page. The reload then "lands elsewhere" at random on any page that sizes things by pointer type, which is the
// emulator and not the page (reviews/system-v9/second-review.md). A phone's pointer is a fact about the device that no navigation changes;
// the switch stands in for that. It is a Chromium internal and may change, so the pass fails (pointer) if (pointer: coarse) does not match.
// Every other pass keeps touch emulation: they need touch events, and none of them measures a document across a navigation.
// Layout shift (same review): every layout-shift entry counts here, also those the browser marks hadRecentInput. This pass gives no input,
// so no entry can follow one; under isMobile the browser marks the shifts of the first moments of a load that way, and summing only the
// unmarked ones read 0.0000 for a quarter-viewport shift 300 ms after a reload. Marked and unmarked are reported apart and judged together.
const COARSE_IN_BLINK = '--blink-settings=primaryPointerType=2,availablePointerTypes=2,primaryHoverType=1,availableHoverTypes=1'
const isCoarse = (pg) => pg.evaluate(() => matchMedia('(pointer: coarse)').matches), notCoarse = 'the pointer is not coarse at this layout: the switch that makes it so (--blink-settings, a Chromium internal) did not take effect, so nothing read here is the phone layout'
const reloads = [], reloadBrowsers = []
for (const L of reloadPass ? [{ w: 1500 }, { w: 400, coarse: true }] : []) {
  if (L.coarse) { await browser.close(); browser = await chromium.launch({ args: [COARSE_IN_BLINK] }) } // one browser at a time
  reloadBrowsers.push(`${L.w}${L.coarse ? ' coarse (coarse in Blink, isMobile, no touch emulation)' : ''}: Chromium ${browser.version()}`)
  const ctx = await browser.newContext({ viewport: { width: L.w, height: 900 }, ...(L.coarse ? { isMobile: true } : {}) })
  await ctx.addInitScript(() => { const z = (window.__vzShift = []); try { new PerformanceObserver((l) => { for (const e of l.getEntries()) z.push([e.startTime, e.value, e.hadRecentInput]) }).observe({ type: 'layout-shift', buffered: true }) } catch {}
    const y = (window.__vzY = []), tick = () => { const v = [Math.round(performance.now()), Math.round(scrollY), document.documentElement.scrollHeight]; if (!y.length || v[1] !== y.at(-1)[1] || v[2] !== y.at(-1)[2]) y.push(v); if (performance.now() < 5000) requestAnimationFrame(tick) }; requestAnimationFrame(tick) }) // the scroll position and page height, frame by frame, for a failure's message
  let page = await ctx.newPage(); const settle = async (p, ms) => { await page.evaluate(() => document.fonts.ready); await page.waitForTimeout(/fixture/.test(p) ? 600 : 0); await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))); await page.waitForTimeout(ms) }
  const lay = `${L.w}${L.coarse ? ' coarse' : ''}`, noJs = await browser.newContext({ javaScriptEnabled: false, viewport: { width: L.w, height: 900 }, ...(L.coarse ? { isMobile: true } : {}) })
  for (const p of pages.filter((x) => !/\/flows\//.test(x) && !onWall(x))) {
    let n = 0, drawn = []; try { await page.goto(urlOf(p), { waitUntil: 'load', timeout: 60000 }); await settle(p, 200); if (L.coarse && !(await isCoarse(page))) results.push({ page: p, config: lay, kind: 'pointer', msg: notCoarse }); n = await page.evaluate(() => [...document.querySelectorAll('.vz-chart')].filter((c) => c.getClientRects().length).length)
      drawn = await page.evaluate(() => [...document.querySelectorAll('.vz-chart')].map((c) => { if (!c.getClientRects().length || c.closest('[aria-busy="true"]')) return null; c.style.setProperty('content-visibility', 'visible', 'important'); c.style.setProperty('min-height', '0px', 'important'); const h = c.getBoundingClientRect().height; c.style.removeProperty('min-height'); c.style.removeProperty('content-visibility'); return [h, (c.closest('.vz-panel')?.querySelector('.vz-panel-title')?.textContent ?? c.id ?? '').trim().replace(/\s+/g, ' ').slice(0, 48)] })) } catch { continue }
    if (!n) continue
    // the first frame of a load can come before any script has run (a parser-blocking script loading, a slow link): every chart's
    // reservation in the page as served, with no script run, is what it draws. Deterministic, where the reloads below depend on when the
    // browser draws that frame (v9: T3.audit survived one run of the reload pass and was caught in another)
    { const bare = await noJs.newPage(); try { await bare.goto(urlOf(p), { waitUntil: 'load', timeout: 60000 }); if (L.coarse && !(await isCoarse(bare))) results.push({ page: p, config: lay, kind: 'pointer', msg: `the page without script: ${notCoarse}` }); const served = await bare.evaluate(() => [...document.querySelectorAll('.vz-chart')].map((c) => parseFloat(getComputedStyle(c).minHeight) || 0))
        drawn.forEach((d, k) => { if (d && served.length === drawn.length && Math.abs(served[k] - d[0]) > 1) results.push({ page: p, config: lay, kind: 'reserve', msg: `the chart "${d[1]}" reserves ${Math.round(served[k] * 10) / 10} px in the page as served, before any script, and draws ${Math.round(d[0] * 10) / 10} px: a load's first frame is the wrong height, and a reload can land elsewhere` }) })
      } catch (e) { results.push({ page: p, config: lay, kind: 'load', msg: `reload pass, the page without script: ${e.message.split('\n')[0]}` }) } await bare.close() }
    for (const i of quick && !reloadOnly ? [...new Set([Math.floor(n / 2), n - 1])] : [...Array(n).keys()]) {
      try {
        await page.close(); page = await ctx.newPage() // a page of its own for each chart: a second load of the same address in one page is taken as a reload, scroll restored
        await page.goto(urlOf(p), { waitUntil: 'load', timeout: 60000 }); await settle(p, 200)
        const jump = await page.evaluate((i) => { const c = [...document.querySelectorAll('.vz-chart')].filter((x) => x.getClientRects().length)[i], t0 = performance.now(); scrollTo(0, c.getBoundingClientRect().top + scrollY); window.__vzT = [t0, c.getBoundingClientRect().top]
          return (c.closest('.vz-panel')?.querySelector('.vz-panel-title')?.textContent ?? c.id ?? `chart ${i + 1}`).trim().replace(/\s+/g, ' ').slice(0, 48) }, i)
        await page.waitForTimeout(500)
        const j = await page.evaluate((i) => { const c = [...document.querySelectorAll('.vz-chart')].filter((x) => x.getClientRects().length)[i]; const z = window.__vzShift.filter(([t]) => t >= window.__vzT[0]), sum = (marked) => z.filter(([, , input]) => !!input === marked).reduce((a, [, v]) => a + v, 0); return { shift: sum(false), marked: sum(true), moved: c.getBoundingClientRect().top - window.__vzT[1], top: c.getBoundingClientRect().top } }, i)
        await page.reload({ waitUntil: 'load', timeout: 60000 }); await settle(p, 2000)
        const r = await page.evaluate((i) => { const c = [...document.querySelectorAll('.vz-chart')].filter((x) => x.getClientRects().length)[i]; const z = window.__vzShift, sum = (marked) => z.filter(([, , input]) => !!input === marked).reduce((a, [, v]) => a + v, 0); return { shift: sum(false), marked: sum(true), entries: z.map(([t, v, input]) => `${Math.round(t)} ms ${v.toFixed(4)}${input ? ' marked' : ''}`).join('; '), coarse: matchMedia('(pointer: coarse)').matches, top: c.getBoundingClientRect().top, y: window.__vzY.slice(0, 8).map((v) => v.join('/')).join(' ') } }, i)
        if (L.coarse && !r.coarse) results.push({ page: p, config: lay, kind: 'pointer', msg: `the reloaded page: ${notCoarse}` })
        const row = { page: p, layout: lay, chart: i + 1, of: n, title: jump, jumpShift: j.shift, jumpShiftMarked: j.marked, jumpMoved: j.moved, reloadShift: r.shift, reloadShiftMarked: r.marked, landed: r.top - j.top }; reloads.push(row)
        const also = (m) => (m ? `, and ${m.toFixed(4)} more in entries the browser marks as following input (this pass gives none: they count)` : '')
        if (j.shift + j.marked >= 0.05 || Math.abs(j.moved) > 1) results.push({ page: p, config: lay, kind: 'reload-shift', msg: `jumping to chart ${i + 1} of ${n} ("${jump}") shifts the page ${j.shift.toFixed(4)}${also(j.marked)} and the chart moves ${Math.round(j.moved)} px after the jump` })
        if (r.shift + r.marked >= 0.05 || Math.abs(row.landed) > 1) results.push({ page: p, config: lay, kind: 'reload-shift', msg: `reloaded while scrolled to chart ${i + 1} of ${n} ("${jump}"): layout shift ${r.shift.toFixed(4)}${also(r.marked)}, and the chart lands ${Math.round(row.landed)} px from where it was (layout-shift entries: ${r.entries || 'none'}; ms/scroll/height by frame: ${r.y})` })
      } catch (e) { results.push({ page: p, config: lay, kind: 'load', msg: `reload pass, chart ${i + 1}: ${e.message.split('\n')[0]}` }) }
    }
    process.stdout.write(`\rreload pass ${lay.padEnd(10)} ${relative(root, p).slice(-40).padEnd(40)} ${Math.round((Date.now() - started) / 1000)} s`)
  }
  await ctx.close(); await noJs.close()
}
await browser.close(); server.close()
if (reloads.length) { console.log(`\n\nReload while scrolled to a chart, and a jump to it after load (${reloads.length} loads; fails at a layout shift of 0.05 or more, every entry counted, or a chart that moves or lands more than 1 px away). "Marked" is the sum of the entries the browser marks hadRecentInput; the pass gives no input, so they count:\n\n| Page | Layout | Chart | Jump: shift | Jump: marked | Jump: moved, px | Reload: shift | Reload: marked | Reload: landed, px |\n|---|---|---|---|---|---|---|---|---|`)
  for (const r of reloads) console.log(`| ${relative(root, r.page)} | ${r.layout} | ${r.chart} of ${r.of}, ${r.title} | ${r.jumpShift.toFixed(4)} | ${r.jumpShiftMarked.toFixed(4)} | ${Math.round(r.jumpMoved)} | ${r.reloadShift.toFixed(4)} | ${r.reloadShiftMarked.toFixed(4)} | ${Math.round(r.landed)} |`)
  console.log(''); for (const lay of [...new Set(reloads.map((r) => r.layout))]) { const rs = reloads.filter((r) => r.layout === lay), max = (k) => Math.max(...rs.map((r) => r[k])).toFixed(4)
    console.log(`${lay}: ${rs.length} reloads on ${new Set(rs.map((r) => r.page)).size} page(s); ${rs.filter((r) => Math.abs(r.landed) > 1).length} of ${rs.length} landed elsewhere (more than 1 px); ${rs.filter((r) => Math.abs(r.jumpMoved) > 1).length} moved after the jump; largest reload shift ${max('reloadShift')} unmarked and ${max('reloadShiftMarked')} marked; largest jump shift ${max('jumpShift')} unmarked and ${max('jumpShiftMarked')} marked`) }
  console.log(`Browsers: ${reloadBrowsers.join('; ')}`) }
if (firsts.length) { console.log(`\n\nFirst screens (data: plots between their outermost gridlines, figures, lines in number panels and rows; a view of results gives them a third of 1440 x 900):\n\n| Page | Window | Data, % | Plots, % | Data starts at y | Rows of controls above | Words | Boxed controls |\n|---|---|---|---|---|---|---|---|`)
  for (const c of firsts) console.log(`| ${relative(root, c.page)} | ${c.width} x ${c.height} | ${c.dataShare}${c.results ? '' : ' (no results)'} | ${c.plotShare} | ${c.firstData ?? '–'} | ${c.controlRows} | ${c.words} | ${c.boxed} |`) }
for (const msg of stale) results.unshift({ page: join(root, 'dist'), config: 'build', kind: 'stale', msg })
const rel = (p) => relative(root, p), flows = (r) => /\/flows\//.test(r.page)
console.log(`\n\n${pages.length} pages x ${configs.length} configurations (${configs.map(label).join('; ')})`)
for (const group of [['System pages', (r) => !flows(r)], ['Flow screens (read only, reported)', flows]]) {
  const rs = results.filter(group[1]); console.log(`\n${group[0]}: ${rs.length} finding(s)`)
  const byPage = {}; for (const r of rs) (byPage[rel(r.page)] ??= []).push(r)
  for (const [p, list] of Object.entries(byPage)) { console.log(`  ${p}`); const seen = new Set(); for (const r of list) { const k = r.kind + r.msg.replace(/\d+(\.\d+)?/g, '#'); if (seen.has(k)) continue; seen.add(k); console.log(`    ${r.kind.padEnd(13)} ${r.config.padEnd(15)} ${r.msg}${list.filter((x) => x.kind + x.msg.replace(/\d+(\.\d+)?/g, '#') === k).length > 1 ? `  (and at ${list.filter((x) => x.kind + x.msg.replace(/\d+(\.\d+)?/g, '#') === k).slice(1).map((x) => x.config).join(', ')})` : ''}`) } }
}
if (opt('--json')) writeFileSync(opt('--json'), JSON.stringify({ at: new Date().toISOString(), root, pages: pages.map(rel), configs: reloadOnly ? [] : configs.map(label), results: results.map((r) => ({ ...r, page: rel(r.page) })), reloads: reloads.map((r) => ({ ...r, page: rel(r.page) })), reloadBrowsers }, null, 1))
process.exit(results.some((r) => !flows(r)) ? 1 : 0)
