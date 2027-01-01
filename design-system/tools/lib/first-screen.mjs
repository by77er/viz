// What a person gets on the first screen, counted in the page as it is drawn. Used by tools/first-screen.mjs (prints it, takes the images)
// and by tools/audit.mjs (fails on it). project/review.md, "First screen" and "Once"; project/README.md, Layout.
//
// Data is what a person came for: the area of a plot between its outermost gridlines, a figure, a sparkline, a row of a table, clipped to
// the window. Not the words round it, not its axis, not its legend's line. A view of results is one whose main part holds a plot, log lines
// or a trace.

/** Runs in the page, scrolled to the top. */
export function count() {
  const W = innerWidth, H = innerHeight, cs = (e) => getComputedStyle(e), main = document.querySelector('main') ?? document.body
  const cut = (r) => { const x0 = Math.max(0, r.left), y0 = Math.max(0, r.top), x1 = Math.min(W, r.right), y1 = Math.min(H, r.bottom); return x1 > x0 && y1 > y0 ? (x1 - x0) * (y1 - y0) : 0 }
  const shown = (e) => e.getClientRects().length > 0 && (!e.checkVisibility || e.checkVisibility({ visibilityProperty: true })) && !e.closest('.vz-sr, .vz-skip, [hidden], template, script, style, title, dialog:not([open]), .vz-menu:not([data-open]):not(.vz-panel .vz-controls > .vz-menu)')
  const box = (r) => ({ x: Math.round(r.left), y: Math.round(r.top + scrollY), w: Math.round(r.right - r.left), h: Math.round(r.bottom - r.top) })
  // ---- data ----
  const plots = [...main.querySelectorAll('svg.vz-plot')].filter(shown).map((s) => { const g = [...s.querySelectorAll('.vz-gridline, .vz-baseline')].map((e) => e.getBoundingClientRect()).filter((r) => r.width > 40)
    return g.length ? { left: Math.min(...g.map((r) => r.left)), right: Math.max(...g.map((r) => r.right)), top: Math.min(...g.map((r) => r.top)), bottom: Math.max(...g.map((r) => r.bottom)) } : null }).filter(Boolean)
  const figures = [...main.querySelectorAll('.vz-stat-value, .vz-wall-figure, .vz-spark')].filter(shown).map((e) => e.getBoundingClientRect()).filter((r) => r.width)
  const rows = [...main.querySelectorAll('tbody tr')].filter(shown).map((e) => { const r = e.getBoundingClientRect(), last = [...e.children].filter((c) => shown(c) && (c.textContent.trim() || c.querySelector('svg, .vz-waterfall-bar'))).at(-1)?.getBoundingClientRect(); return { left: r.left, top: r.top, bottom: r.bottom, right: Math.min(r.right, last ? last.right : r.right) } })
  const all = [...plots, ...figures, ...rows], share = (a) => Math.round(1000 * a.reduce((s, r) => s + cut(r), 0) / (W * H)) / 10
  const whole = (r) => r.top >= 0 && r.bottom <= H, first = (a) => (a.length ? Math.round(Math.min(...a.map((r) => r.top)) + scrollY) : null)
  const results = !!main.querySelector('svg.vz-plot, .vz-log, .vz-waterfall') && !main.matches('.vz-entry-main')
  // ---- words and boxes ----
  let words = 0
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT), range = document.createRange(), runs = new Map()
  const blockOf = (e) => { let b = e; while (b && /^(inline|contents)$/.test(cs(b).display)) b = b.parentElement; return b }
  while (walker.nextNode()) { const t = walker.currentNode, e = t.parentElement; if (!t.data.trim() || !e || !shown(e)) continue
    range.selectNodeContents(t); const r = range.getBoundingClientRect(); if (cut(r) > 4) words += t.data.trim().split(/\s+/).length
    if (e.closest('svg, table, .vz-menu, [role="listbox"], .vz-bar, .vz-segmented, dialog')) continue
    const b = blockOf(e); if (b) runs.set(b, `${runs.get(b) ?? ''}${t.data}`) }
  const line = (e, side) => parseFloat(cs(e)[`border${side}Width`]) > 0 && !/rgba\(0, 0, 0, 0\)|transparent/.test(cs(e)[`border${side}Color`])
  const boxed = [...document.querySelectorAll('button, input, select, textarea, a, .vz-query, .vz-segmented')].filter((e) => shown(e) && !e.parentElement.closest('.vz-segmented') && line(e, 'Top') && line(e, 'Left') && cut(e.getBoundingClientRect()))
  // ---- rows of controls between the bar and the first data: controls whose heights overlap stand in one row. The row that holds the view's
  // name is there for the name: what stands beside it costs no height ----
  const start = Math.max(0, ...[...document.querySelectorAll('.vz-bar, .vz-nav')].filter(shown).map((e) => e.getBoundingClientRect().bottom)), end = all.length ? Math.min(...all.map((r) => r.top)) : H, bands = []
  const name = [...main.querySelectorAll('.vz-head-title')].filter(shown)[0]?.getBoundingClientRect()
  // what stands beside the answer, in a column of its own, costs it no height either: the theme's three buttons at the right of a table of keys
  // The answer is what starts first, as wide as its row: an open trace beside a chart has its own acts above its spans, and they move the chart nowhere
  const lead = all.filter((r) => r.top < end + 16), from = lead.length ? Math.min(...lead.map((r) => r.left)) : 0, to = lead.length ? Math.max(...lead.map((r) => r.right)) : W
  // an act that ends a sentence (a line, a banner) is the sentence's, not a row of controls
  for (const e of main.querySelectorAll('button, input, select, textarea, a.vz-button, .vz-query[tabindex], .vz-segmented')) { if (!shown(e) || e.closest('.vz-panel, .vz-menu, p, .vz-banner, .vz-table-wrap')) continue
    const r = e.getBoundingClientRect(); if (r.top < start - 1 || r.bottom > end + 1 || !r.height || r.right <= from || r.left >= to || (name && r.top < name.bottom - 2 && r.bottom > name.top + 2)) continue
    const b = bands.find((x) => r.top < x.bottom - 2 && r.bottom > x.top + 2); if (b) { b.top = Math.min(b.top, r.top); b.bottom = Math.max(b.bottom, r.bottom) } else bands.push({ top: r.top, bottom: r.bottom }) }
  // ---- what is offered or said more than once on the whole page. A table's rows, a menu's items and the words of a failure repeat by design ----
  const tally = (list) => Object.fromEntries([...list.reduce((m, x) => m.set(x, (m.get(x) ?? 0) + 1), new Map())].filter(([, n]) => n > 1).sort((a, b) => b[1] - a[1]))
  const said = (s) => s.replace(/\s+/g, ' ').trim()
  const acts = tally([...document.querySelectorAll('button, a[href], summary')].filter((e) => shown(e) && !e.closest('tbody, thead, .vz-menu, [role="listbox"], .vz-segmented, .vz-bar, .vz-nav, .vz-panel-missing, .vz-legend-table, dialog, .vz-timeline') && /\p{L}{2}/u.test(e.innerText ?? '')).map((e) => said(e.innerText)))
  // a line: three words or more, its figures left out, so "updated 12 s ago" and "updated 14 s ago" are one
  const lines = tally([...runs.values()].map((s) => said(s).replace(/\d[\d.,:]*/g, '#')).filter((s) => s.split(' ').filter((w) => /\p{L}/u.test(w)).length >= 3))
  return { width: W, height: H, results, page: document.documentElement.scrollHeight, plots: plots.map(box), plotShare: share(plots), dataShare: share(all), firstData: first(all), firstPlot: first(plots), wholePlots: plots.filter(whole).length, wholeData: all.filter(whole).length, rows: rows.filter((r) => cut(r)).length, words, boxed: boxed.length, controlRows: bands.length, typed: !!main.querySelector('.vz-query[data-edit]'), failed: [...main.querySelectorAll('.vz-panel-missing')].filter(shown).length, acts, lines }
}

/** Where the acts of a view stand (those of its head, what runs its query, what signs in) and where its panels do. Runs in the page. */
export function places() {
  const at = (e, name) => { const r = e.getBoundingClientRect(); return { name: name.trim().replace(/\s+/g, ' ').slice(0, 40), x: r.left, y: r.top + scrollY, w: r.width, h: r.height } }
  return {
    acts: [...document.querySelectorAll(':is(.vz-head-vars, .vz-head-acts, .vz-explore-row, .vz-entry-main) :is(button, input, select, a.vz-button)')].filter((e) => e.getClientRects().length && !e.closest('.vz-menu, .vz-head-line, .vz-help, p')).map((e) => at(e, e.getAttribute('aria-label') ?? e.innerText ?? '')),
    // a table has the room of its rows, which nobody knows before they are read: it stands where nothing is under it
    panels: [...document.querySelectorAll('.vz-panel[aria-label]')].filter((e) => e.getClientRects().length && !(e.getAttribute('aria-busy') === 'true' && !e.querySelector('.vz-chart, .vz-number'))).map((e) => at(e, e.getAttribute('aria-label'))),
  }
}

/** What does not stand where it stood on the screen before: after an act, or when a reading comes or fails, nothing moves under the finger
    (project/README.md, Feedback), and a panel takes the same room while it waits, when it has answered and when it has not (or a line more: its
    state, where that does not fit beside its name). One finding for a screen's acts and one for its panels: what changed most. */
export function moved(before, after) {
  const LINE = 18 // text-small-lh
  const most = (found) => found.sort((p, q) => q.by - p.by)[0]
  const out = []
  if (before.acts.length !== after.acts.length) out.push(['still', `${after.acts.length} acts where ${before.acts.length} stood: ${after.acts.map((a) => a.name).join(', ')}`])
  else {
    const act = most(after.acts.map((a, i) => ({ a, d: [a.x - before.acts[i].x, a.y - before.acts[i].y, a.w - before.acts[i].w].map(Math.round) })).map((m) => ({ ...m, by: Math.max(...m.d.map(Math.abs)) })).filter((m) => m.by > 1))
    if (act) out.push(['still', `"${act.a.name}" stands ${act.d[0]} px to the right, ${act.d[1]} px lower and is ${act.d[2]} px wider than on the screen before: a second press would meet something else`])
  }
  const panel = most(after.panels.map((a) => ({ a, b: before.panels.find((b) => b.name === a.name) })).filter(({ b }) => b).map(({ a, b }) => ({ a, by: Math.round(Math.abs(a.h - b.h)), dh: Math.round(a.h - b.h) })).filter((m) => m.dh < -1 || m.dh > LINE + 1))
  if (panel) out.push(['still', `the panel "${panel.a.name}" is ${Math.abs(panel.dh)} px ${panel.dh > 0 ? 'taller' : 'shorter'} than on the screen before: what is under it moves while it is read`])
  return out
}

/** What is wrong with a count: the limits of review.md's two rows. A view with a panel that failed has a message where that panel's data would be, so
    its share of data is counted and not judged. */
export function judge(c) {
  const wide = c.width >= 1200, out = []
  if (c.results) {
    if (wide && c.dataShare < 33 && !c.failed) out.push(['first-screen', `data covers ${c.dataShare}% of the first ${c.width} by ${c.height} px of a view of results: a third or more (plots ${c.plotShare}%, first at y ${c.firstPlot})`])
    if (!c.wholeData) out.push(['first-screen', `no plot, figure or row stands whole on the first ${c.width} by ${c.height} px (the first starts at y ${c.firstData})`])
    if (c.firstData > c.height / 2) out.push(['first-screen', `the answer starts at y ${c.firstData}, in the lower half of the first ${c.width} by ${c.height} px`])
  }
  // Beside the row of its name a view has one row of controls at most. Explore's question stands above its answer: what is looked at and when, the
  // query and what runs it, what came back
  const most = c.typed ? 3 : 1
  if ((c.results || c.rows) && c.controlRows > most) out.push(['first-screen', `${c.controlRows} rows of controls stand above the answer: ${most === 1 ? 'one, the rest in the head\'s menu' : 'three at most where a query is typed'}`])
  for (const [w, n] of Object.entries(c.acts)) out.push(['once', `"${w}" is offered ${n} times on one view: once, where it is looked for`])
  for (const [w, n] of Object.entries(c.lines)) if (n > 2) out.push(['once', `"${w}" stands ${n} times on one view: what is true of the whole view is said in its head`])
  return out
}
