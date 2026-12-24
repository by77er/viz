/* eslint-disable */
// Layers (design system, "Layers"; D96): the query editor's suggestions, and every other overlay of the app, are drawn over what is under
// them, whole. Each overlay is checked as it is drawn: the page is asked which element is on top (elementFromPoint) at points spread over
// the overlay's box, and every box round it that clips (overflow other than visible) is intersected with it. An overlay passes when every
// point is the overlay itself and nothing round it cuts it.
//
//   node e2e/layers.cjs                          the build in dist/ (needs `npm run build`)
//   VIZ_DIST=<dir> node e2e/layers.cjs           another build, served the same way (the audit of main: design-system/reviews/explore-layers)
//   VIZ_SHOTS=<dir> node e2e/layers.cjs          also an image of each situation, both themes, 1440 and 400 px (e2e/layers-shots.cjs)
//   VIZ_JSON=<file> node e2e/layers.cjs          every finding as JSON (what covered or clipped each overlay, and what lay under it)
//   VIZ_ONLY=metric,label,value,function,rows,cramped,keyboard,lint,table,scrolled,follow,bottom,chart,contained,palette,notice,scrim,progress,monitor,keys,skip,pairs
//   VIZ_LAYOUTS=desk,phone  VIZ_THEMES=light,dark
//
// Situations of the suggestions (each at 1440 px with a fine pointer and at 400 px with a coarse one, in both themes): metric names, label
// names, label values, functions with their details beside the list, the lint tooltip of a syntax error, the list over a result shown as a
// table (its sticky first column and head), the page scrolled, the list following the editor as the page scrolls, the editor near the
// bottom of the window (a short window, or a phone's keyboard: the list opens above it, over the navigation), a hovered chart, an
// ancestor of the editor that holds fixed descendants (the page, or the query well itself, made a container), the command
// palette opened over the list, a floating notice and a scrim over or under it. The other overlays: the Silence menu over a monitor's page
// (the sheet with a coarse pointer), a key's Actions menu over the keys table, a panel's progress line over a table's sticky head, the skip
// link over the navigation, and the system's layers in pairs over the real page (menu over a sticky cell, floating notice under a menu,
// scrim over a menu, a notice and the list).
//
// Ports: VIZ_E2E_APP_PORT + 60 and VIZ_E2E_MOCK_PORT + 60 (the app on the mock), and + 62 each (the keys page, on a mock that needs a key):
// the two are neighbours by default, so + 61 would be one port twice.
const path = require('node:path')
const fs = require('node:fs')
const { spawn } = require('node:child_process')
const lib = require('./lib.cjs')
const { makeChecker, T0, T1, Q_RATE, Q_MANY } = lib
const { check, failed, results } = makeChecker()
const only = (process.env.VIZ_ONLY || '').split(',').filter(Boolean)
const want = (name) => only.length === 0 || only.includes(name)
const LAYOUTS = (process.env.VIZ_LAYOUTS || 'desk,phone').split(',')
const THEMES = (process.env.VIZ_THEMES || 'light,dark').split(',')
const SHOTS = process.env.VIZ_SHOTS ? path.resolve(process.env.VIZ_SHOTS) : null
const DIST = process.env.VIZ_DIST ? path.resolve(process.env.VIZ_DIST) : path.join(lib.ROOT, 'dist')

const APP_PORT = lib.APP_PORT + 60, MOCK_PORT = lib.MOCK_PORT + 60
const KEYS_APP_PORT = lib.APP_PORT + 62, KEYS_MOCK_PORT = lib.MOCK_PORT + 62
const APP = `http://127.0.0.1:${APP_PORT}`, MOCK = `http://127.0.0.1:${MOCK_PORT}`
const KEYS_APP = `http://127.0.0.1:${KEYS_APP_PORT}`, KEYS_MOCK = `http://127.0.0.1:${KEYS_MOCK_PORT}`
const OWNER = 'viz_e2eOwnerKey000000_ownerSecretOwnerSecretOwnerSecret00'
const READ = 'viz_e2eReadKey0000000_readOnlySecretReadOnlySecretReadOnl'
const explore = (q, extra = '') => `/explore?q=${encodeURIComponent(q)}&from=${T0}&to=${T1}${extra}`
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
/** This suite's mock answers queries after `ms` (0: at once). */
const setMockDelay = (ms) => fetch(`${MOCK}/__mock/delay?ms=${ms}`).then((r) => r.text())
const LAYOUT = {
  desk: { viewport: { width: 1440, height: 900 } },
  phone: { viewport: { width: 400, height: 800 }, hasTouch: true, isMobile: true },
}
const findings = []

/** `vite preview` of `dist` (any build) on `port`, its /api proxied to `target`. */
async function preview(port, target, dist) {
  if (await lib.ping(`http://127.0.0.1:${port}`)) throw new Error(`port ${port} is already in use`)
  const p = spawn(process.execPath, ['node_modules/vite/bin/vite.js', 'preview', '--port', String(port), '--host', '127.0.0.1', '--strictPort', '--outDir', dist], { cwd: lib.ROOT, stdio: ['ignore', 'ignore', 'pipe'], env: { ...process.env, VIZ_API_TARGET: target } })
  p.stderr.on('data', (d) => process.stderr.write(`[preview ${port}] ${d}`))
  const stop = () => { try { p.kill('SIGTERM') } catch {} }
  process.on('exit', stop)
  if (!(await lib.waitFor(`http://127.0.0.1:${port}`))) { stop(); throw new Error('vite preview did not start') }
  return stop
}

// ---- in the page: is an element on top, and whole?
/**
 * For the first element matching `sel`: its box, the points of a grid over it (`n` x `n`, inset 2 px) at which something else is on top
 * (with what), every ancestor that clips it and by how much, how much of it lies outside the window, what lies under it (the first
 * element under the overlay at each point, not inside it), its z-index and position as computed, and the layer custom property it reads.
 */
function probe([sel, n]) {
  const el = [...document.querySelectorAll(sel)].find((e) => e.getClientRects().length)
  if (!el) return { missing: true }
  const name = (e) => {
    if (!e) return 'nothing'
    const id = e.getAttribute?.('data-testid'), cls = typeof e.className === 'string' && e.className.trim() ? '.' + e.className.trim().split(/\s+/).filter((c) => !/^ͼ/.test(c)).slice(0, 2).join('.') : ''
    const label = e.getAttribute?.('aria-label') || (e.labels && e.labels[0]?.textContent) || ''
    const words = (e.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 24)
    return `${e.tagName.toLowerCase()}${cls}${id ? `[${id}]` : ''}${label ? ` "${label.trim().slice(0, 24)}"` : words && e.children.length === 0 ? ` "${words}"` : ''}`
  }
  const b = el.getBoundingClientRect()
  const covered = [], under = new Map()
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
    const x = b.left + 2 + ((b.width - 4) * (i + 0.5)) / n, y = b.top + 2 + ((b.height - 4) * (j + 0.5)) / n
    if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) { covered.push({ x: Math.round(x), y: Math.round(y), by: 'outside the window' }); continue }
    const top = document.elementFromPoint(x, y)
    if (!top || !(el === top || el.contains(top))) covered.push({ x: Math.round(x), y: Math.round(y), by: name(top) })
    const below = document.elementsFromPoint(x, y).find((e) => e !== el && !el.contains(e) && !e.contains(el))
    if (below) { const k = name(below.closest('td, th, button, a, input, select, nav, header, h1, h2, p, .vz-banner, .vz-chart, .vz-panel, .vz-notice, .vz-menu, dialog, li, label, .vz-progress') ?? below); under.set(k, (under.get(k) ?? 0) + 1) }
  }
  // What clips an element is every box on its chain of containing blocks that clips (overflow other than visible, paint containment):
  // a box between an absolutely placed element and its positioned ancestor does not cut it; one round a fixed element cuts it only if it
  // holds fixed descendants (a transform, a filter, containment, a container); nothing cuts what is in the top layer.
  const holdsFixed = (a) => { const s = getComputedStyle(a); return s.transform !== 'none' || s.perspective !== 'none' || s.filter !== 'none' || /paint|layout|strict|content/.test(s.contain) || (s.containerType && s.containerType !== 'normal') || /transform|filter/.test(s.willChange) }
  const cb = (e) => {
    if (e.matches(':modal, :popover-open')) return null
    const pos = getComputedStyle(e).position
    let a = e.parentElement
    if (pos === 'fixed') { while (a && a !== document.documentElement && !holdsFixed(a)) a = a.parentElement; return a === document.documentElement ? null : a }
    if (pos === 'absolute') { while (a && a !== document.documentElement && getComputedStyle(a).position === 'static' && !holdsFixed(a)) a = a.parentElement; return a === document.documentElement ? null : a }
    return a === document.documentElement ? null : a
  }
  const clips = []
  for (let a = cb(el); a; a = cb(a)) {
    const cs = getComputedStyle(a)
    const paint = /paint|strict|content/.test(cs.contain)
    if (cs.overflowX === 'visible' && cs.overflowY === 'visible' && !paint && cs.clipPath === 'none') continue
    const r = a.getBoundingClientRect()
    const cutX = cs.overflowX !== 'visible' || paint ? Math.max(0, r.left - b.left) + Math.max(0, b.right - r.right) : 0
    const cutY = cs.overflowY !== 'visible' || paint ? Math.max(0, r.top - b.top) + Math.max(0, b.bottom - r.bottom) : 0
    if (cutX > 0.5 || cutY > 0.5) clips.push({ by: name(a), overflow: `${cs.overflowX} ${cs.overflowY}${paint ? ' contain' : ''}`, cutX: Math.round(cutX), cutY: Math.round(cutY) })
  }
  const cs = getComputedStyle(el)
  const outside = Math.round(Math.max(0, -b.top) + Math.max(0, b.bottom - innerHeight) + Math.max(0, -b.left) + Math.max(0, b.right - innerWidth))
  return {
    box: { x: Math.round(b.left), y: Math.round(b.top), w: Math.round(b.width), h: Math.round(b.height) },
    points: n * n, covered, clips, outside, under: [...under.entries()].sort((p, q) => q[1] - p[1]).slice(0, 4).map(([k, c]) => `${k} (${c})`),
    z: cs.zIndex, position: cs.position, parent: name(el.parentElement), topLayer: el.matches(':modal, :popover-open'),
  }
}
const describe = (r) => r.missing ? 'not drawn' : `box ${r.box.w}x${r.box.h} at ${r.box.x},${r.box.y}; z ${r.z}, ${r.position}${r.topLayer ? ', top layer' : ''}, in ${r.parent}; ${r.covered.length}/${r.points} points covered${r.covered.length ? ` (by ${[...new Set(r.covered.map((c) => c.by))].slice(0, 3).join(', ')})` : ''}; ${r.clips.length ? `clipped by ${r.clips.map((c) => `${c.by} [${c.overflow}] ${c.cutX}x${c.cutY} px cut`).join(', ')}` : 'nothing clips it'}${r.outside ? `; ${r.outside} px outside the window` : ''}; over ${r.under.join(', ') || 'nothing'}`
/** Checks one overlay: on top at every point and cut by nothing (nor by the window). Records it. */
async function whole(page, ctx, what, sel, n = 6) {
  const r = await page.evaluate(probe, [sel, n])
  findings.push({ ...ctx, what, sel, ...r })
  check(`[layer] ${ctx.tag}: ${what} is on top and whole`, !r.missing && r.covered.length === 0 && r.clips.length === 0 && r.outside === 0, describe(r))
  return r
}
/** Checks that an overlay is covered at every point by `top` (something that must be over it), or not drawn at all. */
async function beneath(page, ctx, what, sel, topSel) {
  const r = await page.evaluate(([sel, topSel]) => {
    const el = [...document.querySelectorAll(sel)].find((e) => e.getClientRects().length), over = document.querySelector(topSel)
    if (!el) return { gone: true }
    const b = el.getBoundingClientRect(), bad = []
    for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) { const x = b.left + 2 + ((b.width - 4) * (i + 0.5)) / 4, y = b.top + 2 + ((b.height - 4) * (j + 0.5)) / 4; if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) continue; const t = document.elementFromPoint(x, y); if (!over || !over.contains(t)) bad.push(t ? `${t.tagName.toLowerCase()}.${String(t.className).split(' ')[0]}` : 'nothing') }
    const seen = [0, 1, 2, 3].some((i) => [0, 1, 2, 3].some((j) => { const x = b.left + 2 + ((b.width - 4) * (i + 0.5)) / 4, y = b.top + 2 + ((b.height - 4) * (j + 0.5)) / 4; return x >= 0 && y >= 0 && x < innerWidth && y < innerHeight }))
    return { gone: false, bad: seen ? bad : ['no point of it inside the window'] }
  }, [sel, topSel])
  findings.push({ ...ctx, what, sel, beneath: topSel, ...r })
  check(`[layer] ${ctx.tag}: ${what}`, r.gone || r.bad.length === 0, r.gone ? 'closed' : r.bad.length ? `on top at ${r.bad.length} point(s): ${[...new Set(r.bad)].join(', ')}` : 'covered at every point')
}
/** An overlay stays inside the visual viewport less the page gutter (space-4 below breakpoint-narrow, space-6 above), so its corners and
 *  shadow are not cut at the window's edge (design review, m1); with a phone's keyboard, inside what the keyboard leaves (m4). */
async function inRoom(page, ctx, what, sel) {
  const r = await page.evaluate((sel) => {
    const el = [...document.querySelectorAll(sel)].find((e) => e.getClientRects().length)
    if (!el) return { missing: true }
    const css = getComputedStyle(document.documentElement), px = (n) => parseFloat(css.getPropertyValue(n)) || 0, vv = window.visualViewport
    const room = vv ? { left: vv.offsetLeft, top: vv.offsetTop, width: vv.width, height: vv.height } : { left: 0, top: 0, width: innerWidth, height: innerHeight }
    const g = room.width < px('--breakpoint-narrow') ? px('--space-4') : px('--space-6'), b = el.getBoundingClientRect()
    const over = { left: room.left + g - b.left, top: room.top + g - b.top, right: b.right - (room.left + room.width - g), bottom: b.bottom - (room.top + room.height - g) }
    return { box: [b.left, b.top, b.right, b.bottom].map(Math.round), room: [room.left, room.top, room.width, room.height].map(Math.round), g, over }
  }, sel)
  const bad = r.missing ? [] : Object.entries(r.over).filter(([, v]) => v > 1).map(([k, v]) => `${Math.round(v)} px past the gutter at the ${k}`)
  check(`[layer] ${ctx.tag}: ${what} stays inside the window less the page gutter`, !r.missing && bad.length === 0, r.missing ? 'not drawn' : `box ${r.box.join(',')}; room ${r.room.join(',')}, gutter ${r.g}; ${bad.join('; ') || 'inside'}`)
}
/** The selected option's details are drawn, cover no option the list shows and not the query (well and ring). */
async function detailsApart(page, ctx, what) {
  const apart = await page.evaluate(() => {
    const info = document.querySelector('.cm-completionInfo'), well = document.querySelector('[data-testid=query-well]'), ul = document.querySelector('.cm-tooltip-autocomplete > ul')
    if (!info || !well || !ul) return { ok: false, why: 'no details, well or list' }
    const r = info.getBoundingClientRect(), u = ul.getBoundingClientRect(), meets = (a) => a.left < r.right && a.right > r.left && a.top < r.bottom && a.bottom > r.top
    const shown = [...ul.querySelectorAll('li')].map((li) => li.getBoundingClientRect()).map((b) => ({ left: b.left, right: b.right, top: Math.max(b.top, u.top), bottom: Math.min(b.bottom, u.bottom) })).filter((b) => b.bottom > b.top) // the part the list shows
    const cs = getComputedStyle(well), ring = (parseFloat(cs.outlineWidth) || 0) + (parseFloat(cs.outlineOffset) || 0), w = well.getBoundingClientRect()
    const wellRing = { left: w.left - ring, right: w.right + ring, top: w.top - ring, bottom: w.bottom + ring }
    const over = shown.filter(meets).length, line = parseFloat(getComputedStyle(info).lineHeight) || 16
    return { ok: r.height >= line && r.top > -1000 && r.bottom <= innerHeight && r.top >= 0 && over === 0 && !meets(wellRing), why: `${Math.round(r.height)} px tall at y ${Math.round(r.top)}; ${over} of ${shown.length} options under the details; over the query and its ring: ${meets(wellRing)}; ${info.className.replace('cm-tooltip cm-completionInfo ', '')}` }
  })
  check(`[layer] ${ctx.tag}: ${what}`, apart.ok, apart.why)
}

// ---- the query editor
const settle = (page) => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 80)))))
async function openExplore(page, extra = '', q = Q_RATE) {
  await page.goto(`${APP}${explore(q, extra)}`)
  // the result drawn in the form asked for (the chart stays laid out, hidden, while the table is shown)
  await page.waitForFunction(() => [...document.querySelectorAll('[data-testid=result] .vz-chart svg, [data-testid=result] table')].some((e) => e.getClientRects().length && getComputedStyle(e).visibility === 'visible'), null, { timeout: 20000 })
  await page.waitForSelector('.cm-content')
  await page.evaluate(() => document.fonts.ready)
  await settle(page)
}
/** Replace the editor's text by typing `text` (as a person does, so completion opens) and wait for the list. */
async function typeQuery(page, text, { list = true, focus = 'click' } = {}) {
  if (focus === 'click') await page.click('.cm-content')
  else await page.focus('.cm-content')
  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.press('Backspace')
  await page.keyboard.type(text, { delay: 15 })
  if (list) await page.waitForSelector('.cm-tooltip-autocomplete li', { timeout: 5000 }).catch(() => {})
  await settle(page)
}
const LIST = '.cm-tooltip-autocomplete'
/** A query the editor's linter marks: "expected type matrix in call to function "rate", got vector", under its argument. */
const Q_LINT = 'rate(http_requests_total)'

async function shot(page, tag, name) {
  if (!SHOTS) return
  fs.mkdirSync(SHOTS, { recursive: true })
  await page.screenshot({ path: path.join(SHOTS, `${name}-${tag}.png`) })
}

async function inContexts(browser, fn) {
  for (const layout of LAYOUTS) for (const theme of THEMES) {
    const width = LAYOUT[layout].viewport.width, tag = `${theme}-${width}`
    const ctx = await browser.newContext({ ...LAYOUT[layout], colorScheme: theme, deviceScaleFactor: 1 })
    await ctx.addInitScript((t) => { try { localStorage.setItem('viz.theme', t) } catch {} }, theme)
    const page = await ctx.newPage()
    lib.onPageError(page, (e) => check(`${tag}: no page error`, false, e.message))
    try { await fn(page, { layout, theme, width, tag }) } catch (e) { check(`${tag}: ran to the end`, false, e.message.split('\n')[0]) }
    await ctx.close()
  }
}

;(async () => {
  if (!fs.existsSync(path.join(DIST, 'index.html'))) throw new Error(`${DIST}/index.html missing: run \`npm run build\` first`)
  const stops = []
  stops.push(await lib.startMock(MOCK_PORT))
  stops.push(await preview(APP_PORT, MOCK, DIST))
  if (want('keys')) { stops.push(await lib.startMock(KEYS_MOCK_PORT, ['--require-token', READ, '--admin-token', OWNER])); stops.push(await preview(KEYS_APP_PORT, KEYS_MOCK, DIST)) }
  const browser = await lib.launch()
  console.log(`build: ${DIST}`)
  try {
    await inContexts(browser, async (page, c) => {
      const coarse = await page.evaluate(() => matchMedia('(pointer: coarse)').matches)
      check(`${c.tag}: the pointer is ${c.layout === 'phone' ? 'coarse' : 'fine'}`, coarse === (c.layout === 'phone'))
      await page.goto(`${APP}/explore`)
      const scheme = await page.evaluate(() => getComputedStyle(document.documentElement).colorScheme)
      check(`${c.tag}: the page is in the ${c.theme} theme`, scheme === c.theme, scheme)

      // 1. metric names, the editor at the top of the page and a chart and its legend table below
      if (want('metric')) {
        await openExplore(page)
        await typeQuery(page, 'http_req')
        await whole(page, { ...c, situation: 'metric' }, 'the suggestions (metric names, a chart below)', LIST)
        await shot(page, c.tag, 'list-metric')
        // The list opens clear of the well and its focus ring, not over the well's lower edge
        const clear = await page.evaluate(() => {
          const l = document.querySelector('.cm-tooltip-autocomplete').getBoundingClientRect(), well = document.querySelector('[data-testid=query-well]'), w = well.getBoundingClientRect(), cs = getComputedStyle(well)
          const ring = parseFloat(cs.outlineWidth) + parseFloat(cs.outlineOffset)
          return { gap: Math.round(l.top - w.bottom), ring, above: document.querySelector('.cm-tooltip-autocomplete').classList.contains('cm-tooltip-above') }
        })
        check(`[layer] ${c.tag}: the list opens below the well, clear of its focus ring`, !clear.above && clear.gap > clear.ring, `list top ${clear.gap} px from the well's bottom; ring ${clear.ring} px`)
        // Wherever the list is placed, a screen reader still finds it from the editor: the editor keeps focus, and its aria-controls and
        // aria-activedescendant name the listbox and the selected option by id, also after moving down the list
        await page.keyboard.press('ArrowDown')
        const aria = await page.evaluate(() => {
          const ed = document.querySelector('.cm-content'), list = document.getElementById(ed?.getAttribute('aria-controls') || '-')
          const opt = document.getElementById(ed?.getAttribute('aria-activedescendant') || '-')
          return { focus: document.activeElement === ed, role: list?.getAttribute('role'), inList: !!(list && opt && list.contains(opt)), selected: opt?.getAttribute('aria-selected') }
        })
        check(`[layer] ${c.tag}: the editor keeps focus and names the list and its selected option`, aria.focus && aria.role === 'listbox' && aria.inList && aria.selected === 'true', JSON.stringify(aria))
      }
      // 2. label names, 3. label values
      if (want('label')) {
        await openExplore(page)
        await typeQuery(page, 'http_requests_total{')
        await whole(page, { ...c, situation: 'label' }, 'the suggestions (label names)', LIST)
        await shot(page, c.tag, 'list-label')
      }
      if (want('value')) {
        await openExplore(page)
        await typeQuery(page, 'http_requests_total{service="')
        await whole(page, { ...c, situation: 'value' }, 'the suggestions (label values)', LIST)
        await inRoom(page, c, 'the suggestions (label values)', LIST)
        await shot(page, c.tag, 'list-value')
      }
      // 4. functions, with the selected one's details beside the list
      if (want('function')) {
        await openExplore(page)
        await typeQuery(page, 'rat')
        await page.waitForSelector('.cm-completionInfo', { timeout: 3000 }).catch(() => {})
        await settle(page)
        await whole(page, { ...c, situation: 'function' }, 'the suggestions (functions)', LIST)
        await whole(page, { ...c, situation: 'function' }, "the selected function's details", '.cm-completionInfo', 4)
        // The details cover no option of the list and not the query: beside the list where they fit, under (or over) it where they do not
        await detailsApart(page, c, 'the details cover no option and not the query')
        await inRoom(page, c, 'the suggestions (functions)', LIST)
        await inRoom(page, c, "the selected function's details", '.cm-completionInfo')
        await shot(page, c.tag, 'list-function')
      }
      // 4b. rows a finger can hit: control-touch with a coarse pointer, the row token with a fine one
      if (want('rows')) {
        await openExplore(page)
        await typeQuery(page, 'http_')
        const rows = await page.evaluate(() => {
          const px = (n) => parseFloat(getComputedStyle(document.documentElement).getPropertyValue(n))
          const hs = [...document.querySelectorAll('.cm-tooltip-autocomplete li')].map((li) => li.getBoundingClientRect().height)
          return { coarse: matchMedia('(pointer: coarse)').matches, min: Math.min(...hs), max: Math.max(...hs), n: hs.length, touch: px('--control-touch'), row: px('--row'), list: document.querySelector('.cm-tooltip-autocomplete > ul')?.getBoundingClientRect().height }
        })
        const sized = rows.coarse ? rows.min >= rows.touch : rows.min === rows.row && rows.max === rows.row
        check(`[layer] ${c.tag}: suggestion rows are ${rows.coarse ? 'at least control-touch' : 'the row token'} high`, rows.n > 0 && sized, `${rows.n} rows, ${rows.min}–${rows.max} px; control-touch ${rows.touch}, row ${rows.row}; list ${Math.round(rows.list)} px`)
      }
      // 5. the lint tooltip of a syntax error, under the pointer
      if (want('lint')) {
        await openExplore(page)
        // inserted whole, not typed (typed, the editor closes each bracket); the editor's linter marks the argument
        await page.click('.cm-content')
        await page.keyboard.press('ControlOrMeta+a')
        await page.keyboard.insertText(Q_LINT)
        await page.keyboard.press('Escape')
        await page.waitForSelector('.cm-lintRange-error', { timeout: 5000 }).catch(() => {})
        const r = await page.locator('.cm-lintRange-error').last().boundingBox({ timeout: 2000 }).catch(() => null)
        if (r) await page.mouse.move(r.x + r.width / 2, r.y + r.height / 2)
        await page.waitForSelector('.cm-tooltip-lint', { timeout: 3000 }).catch(() => {})
        await settle(page)
        await whole(page, { ...c, situation: 'lint' }, "the syntax error's tooltip", '.cm-tooltip-lint', 4)
        await inRoom(page, c, "the syntax error's tooltip", '.cm-tooltip-hover')
        // Run query stays pressable while the error's tooltip is open: no point of its hit area (control-touch high with a coarse pointer)
        // reaches the tooltip, and the tooltip keeps clear of the well and its ring (design review, M1)
        const tap = await page.evaluate(() => {
          const tip = document.querySelector('.cm-tooltip-hover'), run = document.querySelector('[data-testid=run]'), well = document.querySelector('[data-testid=query-well]')
          if (!tip || !run || !well) return { ok: false, why: 'no tooltip, Run query or well' }
          const t = tip.getBoundingClientRect(), b = run.getBoundingClientRect(), w = well.getBoundingClientRect(), cs = getComputedStyle(well)
          const ring = (parseFloat(cs.outlineWidth) || 0) + (parseFloat(cs.outlineOffset) || 0), touch = matchMedia('(pointer: coarse)').matches ? parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--control-touch')) : 0
          const hit = { left: b.left, right: b.right, top: Math.min(b.top, b.top + b.height / 2 - touch / 2), bottom: Math.max(b.bottom, b.top + b.height / 2 + touch / 2) }
          const meets = (a) => a.left < t.right && a.right > t.left && a.top < t.bottom && a.bottom > t.top
          let onTip = 0
          for (let i = 0; i < 5; i++) for (let j = 0; j < 5; j++) { const e = document.elementFromPoint(hit.left + 1 + ((hit.right - hit.left - 2) * i) / 4, hit.top + 1 + ((hit.bottom - hit.top - 2) * j) / 4); if (e && tip.contains(e)) onTip++ }
          const overWell = meets({ left: w.left - ring, right: w.right + ring, top: w.top - ring, bottom: w.bottom + ring })
          return { ok: onTip === 0 && !meets(hit) && !overWell, why: `${onTip} of 25 points of Run query's hit area (${Math.round(hit.top)}–${Math.round(hit.bottom)}) on the tooltip (${Math.round(t.top)}–${Math.round(t.bottom)}, x ${Math.round(t.left)}–${Math.round(t.right)}); over the well and its ring: ${overWell}` }
        })
        check(`[layer] ${c.tag}: with the error's tooltip open, Run query can still be pressed and the well is clear`, tap.ok, tap.why)
        // nor does it lie over any other control on the page (Copy link sits above the well's right end at 400 px)
        const controls = await page.evaluate(() => {
          const tip = document.querySelector('.cm-tooltip-hover')
          if (!tip) return { ok: false, why: 'no tooltip' }
          const t = tip.getBoundingClientRect(), touch = matchMedia('(pointer: coarse)').matches ? parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--control-touch')) : 0
          const under = []
          for (const e of document.querySelectorAll('button, a[href], input, select, textarea, [role=button], [role=tab], [tabindex]:not([tabindex="-1"])')) {
            if (tip.contains(e) || e.closest('.cm-editor')) continue
            const b = e.getBoundingClientRect()
            if (!b.width || !b.height || getComputedStyle(e).visibility === 'hidden') continue
            const cy = b.top + b.height / 2, top = Math.min(b.top, cy - touch / 2), bottom = Math.max(b.bottom, cy + touch / 2)
            if (b.left < t.right && b.right > t.left && top < t.bottom && bottom > t.top) under.push(`${e.tagName.toLowerCase()} "${(e.textContent || e.getAttribute('aria-label') || '').trim().slice(0, 20)}"`)
          }
          return { ok: under.length === 0, why: `tooltip x ${Math.round(t.left)}–${Math.round(t.right)}, y ${Math.round(t.top)}–${Math.round(t.bottom)}; controls under it: ${under.join(', ') || 'none'}` }
        })
        check(`[layer] ${c.tag}: the error's tooltip lies over no control`, controls.ok, controls.why)
        await shot(page, c.tag, 'tooltip-lint')
        await page.mouse.move(1, 1)
      }
      // 6. the result as a table: its sticky first column and head under the list
      if (want('table')) {
        await openExplore(page, '&view=table')
        await typeQuery(page, 'http_req')
        await whole(page, { ...c, situation: 'table' }, 'the suggestions (a table below)', LIST)
        await shot(page, c.tag, 'list-table')
        // The list opens from the editor's line, so in this layout it ends above the table. Placed over the table's sticky first column and
        // its head (its top set as CodeMirror sets it, to where an editor that high would put it), it is still on top of both.
        await page.evaluate(() => document.querySelector('[data-testid=result] .vz-table thead th:first-child')?.scrollIntoView({ block: 'center' }))
        await settle(page) // CodeMirror hides the list once its line has scrolled out of the window; it is placed after that
        const moved = await page.evaluate(() => {
          const l = document.querySelector('.cm-tooltip-autocomplete'), cell = document.querySelector('[data-testid=result] .vz-table thead th:first-child')
          if (!l || !cell) return false
          const r = cell.getBoundingClientRect(), box = l.getBoundingClientRect(), off = l.offsetParent ? l.offsetParent.getBoundingClientRect() : { top: 0, left: 0 }
          l.style.top = `${r.top + r.height / 2 - off.top}px`; l.style.left = `${r.left + 4 - off.left}px` // token-lint-ignore: places the open list over the sticky cell, a test
          return box.height > 0
        })
        await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => r()))) // no settle: CodeMirror would place it again on its next measure
        if (moved) { await whole(page, { ...c, situation: 'table' }, "the suggestions placed over the table's sticky first column and head", LIST); await shot(page, c.tag, 'list-over-sticky') }
        else check(`[layer] ${c.tag}: the list could be placed over the table`, false, 'no list or no table')
        // Can the list reach the table by itself? The tallest list (functions, with its details) against the table's top, in this window
        // and, at 1440, in the window 200 % zoom leaves (720 x 450 CSS px): the gap is reported, as evidence for the review (m3)
        for (const vp of c.layout === 'desk' ? [null, { width: 720, height: 450 }] : [null]) {
          if (vp) await page.setViewportSize(vp)
          await openExplore(page, '&view=table', Q_MANY)
          await typeQuery(page, 'rat')
          await page.waitForSelector('.cm-completionInfo', { timeout: 3000 }).catch(() => {})
          await settle(page)
          const gap = await page.evaluate(() => {
            const t = document.querySelector('[data-testid=result] .vz-table')?.getBoundingClientRect(), boxes = [...document.querySelectorAll('.cm-tooltip-autocomplete, .cm-completionInfo')].map((e) => e.getBoundingClientRect())
            return t && boxes.length ? Math.round(t.top - Math.max(...boxes.map((b) => b.bottom))) : null
          })
          console.log(`INFO  [layer] ${c.tag}${vp ? ' at 200 % zoom (720 x 450)' : ''}: the table's top lies ${gap} px under the function list and its details`)
          findings.push({ ...c, situation: 'table', what: 'gap from the list and details to the table', zoom: vp ? 2 : 1, gap })
          if (vp) await page.setViewportSize(LAYOUT[c.layout].viewport)
        }
      }
      // 7. the page scrolled, the editor near the top of the window
      if (want('scrolled')) {
        await openExplore(page, '', Q_MANY) // 36 series: a page long enough to scroll at both widths
        await page.evaluate(() => { const w = document.querySelector('[data-testid=query-well]').getBoundingClientRect(); scrollBy(0, w.top - 12) })
        await settle(page)
        const scrolled = await page.evaluate(() => Math.round(scrollY))
        check(`${c.tag}: the page scrolled (the editor near the window's top)`, scrolled > 100, `scrollY ${scrolled}`)
        await typeQuery(page, 'http_req', { focus: 'focus' })
        await whole(page, { ...c, situation: 'scrolled' }, 'the suggestions (the page scrolled)', LIST)
        await shot(page, c.tag, 'list-scrolled')
      }
      // 8. the list stays with the editor while the page scrolls under it
      if (want('follow')) {
        await openExplore(page, '', Q_MANY)
        await typeQuery(page, 'http_req')
        const gap = () => page.evaluate(() => { const l = document.querySelector('.cm-tooltip-autocomplete'), w = document.querySelector('[data-testid=query-well]'); return l && w ? Math.round(l.getBoundingClientRect().top - w.getBoundingClientRect().bottom) : null })
        const before = await gap()
        await page.mouse.move(c.width / 2, 700)
        await page.evaluate(() => scrollBy(0, 60))
        await sleep(150); await settle(page)
        const after = await gap(), open = await page.locator(LIST).count(), moved = await page.evaluate(() => Math.round(scrollY))
        check(`${c.tag}: the page scrolled under the open list`, moved >= 60, `scrollY ${moved}`)
        findings.push({ ...c, situation: 'follow', what: 'the list after the page scrolled 60 px', before, after, open })
        check(`[layer] ${c.tag}: scrolled 60 px with the list open, the list moves with the editor (or closes)`, open === 0 || (before !== null && after !== null && Math.abs(after - before) <= 2), `gap list top to well bottom: ${before} px before, ${after} px after; ${open ? 'open' : 'closed'}`)
        if (open) await whole(page, { ...c, situation: 'follow' }, 'the suggestions (after the page scrolled)', LIST)
      }
      // 9. the editor near the bottom of the window: a short window, or a phone with its keyboard up. The list opens above the editor,
      // over the page's head and the navigation.
      if (want('bottom')) {
        await openExplore(page)
        const wb = await page.evaluate(() => Math.ceil(document.querySelector('[data-testid=query-well]').getBoundingClientRect().bottom))
        await page.setViewportSize({ width: c.width, height: wb + 48 })
        await settle(page)
        await typeQuery(page, 'http_req')
        const r = await whole(page, { ...c, situation: 'bottom' }, 'the suggestions (the editor near the bottom of the window)', LIST)
        const above = await page.evaluate(() => document.querySelector('.cm-tooltip-autocomplete')?.classList.contains('cm-tooltip-above') ?? null)
        check(`[layer] ${c.tag}: near the bottom of the window, the list opens above the editor`, above === true, `cm-tooltip-above: ${above}`)
        const clearAbove = await page.evaluate(() => {
          const l = document.querySelector('.cm-tooltip-autocomplete').getBoundingClientRect(), well = document.querySelector('[data-testid=query-well]'), cs = getComputedStyle(well)
          return { gap: Math.round(well.getBoundingClientRect().top - l.bottom), ring: parseFloat(cs.outlineWidth) + parseFloat(cs.outlineOffset) }
        })
        check(`[layer] ${c.tag}: opened above, the list ends clear of the well's focus ring`, clearAbove.gap > clearAbove.ring, `list bottom ${clearAbove.gap} px above the well's top; ring ${clearAbove.ring} px`)
        await inRoom(page, c, 'the suggestions (opened above the editor)', LIST)
        await shot(page, c.tag, 'list-bottom')
        await page.setViewportSize(LAYOUT[c.layout].viewport)
      }
      // 9b. the window ends just under the well: the list opens above it and fills the room there; the details must still be drawn whole,
      // over no option and not over the query (design review, m2)
      if (want('cramped')) {
        await openExplore(page)
        const wb = await page.evaluate(() => Math.ceil(document.querySelector('[data-testid=query-well]').getBoundingClientRect().bottom))
        await page.setViewportSize({ width: c.width, height: wb + 30 })
        await settle(page)
        await typeQuery(page, 'rat')
        await page.waitForSelector('.cm-completionInfo', { timeout: 3000 }).catch(() => {})
        await settle(page)
        await whole(page, { ...c, situation: 'cramped' }, 'the suggestions (a window ending under the well)', LIST)
        await whole(page, { ...c, situation: 'cramped' }, "the selected function's details (a window ending under the well)", '.cm-completionInfo', 4)
        await detailsApart(page, c, 'in a window ending under the well, the details are drawn and cover no option and not the query')
        await inRoom(page, c, 'the suggestions (a window ending under the well)', LIST)
        await inRoom(page, c, 'the details (a window ending under the well)', '.cm-completionInfo')
        await shot(page, c.tag, 'list-cramped')
        await page.setViewportSize(LAYOUT[c.layout].viewport)
      }
      // 9c. a phone's keyboard open: it shrinks the visual viewport, not the layout viewport. Emulated by standing in for
      // window.visualViewport (Chromium has no switch for it): 450 px of the window's 800 left above the keyboard, announced by a resize
      // event as the browser does. The list and its details must stay in what the keyboard leaves (design review, m4).
      if (want('keyboard') && c.layout === 'phone') {
        const kb = await page.context().newPage()
        await kb.addInitScript(() => {
          const vv = new EventTarget(), real = window.visualViewport
          window.__kbHeight = null
          for (const k of ['offsetLeft', 'offsetTop', 'pageLeft', 'pageTop', 'scale']) Object.defineProperty(vv, k, { get: () => (real ? real[k] : k === 'scale' ? 1 : 0) })
          Object.defineProperty(vv, 'width', { get: () => (real ? real.width : innerWidth) })
          Object.defineProperty(vv, 'height', { get: () => window.__kbHeight ?? (real ? real.height : innerHeight) })
          Object.defineProperty(window, 'visualViewport', { get: () => vv, configurable: true })
          window.__kb = (h) => { window.__kbHeight = h; vv.dispatchEvent(new Event('resize')) }
        })
        try {
          await openExplore(kb)
          await typeQuery(kb, 'rat')
          await kb.waitForSelector('.cm-completionInfo', { timeout: 3000 }).catch(() => {})
          await kb.evaluate(() => window.__kb(450))
          await settle(kb)
          await whole(kb, { ...c, situation: 'keyboard' }, 'the suggestions (a keyboard open)', LIST)
          await inRoom(kb, c, 'the suggestions (a keyboard open)', LIST)
          await inRoom(kb, c, 'the details (a keyboard open)', '.cm-completionInfo')
          await detailsApart(kb, c, 'with a keyboard open, the details are drawn and cover no option and not the query')
          if (SHOTS) await kb.screenshot({ path: path.join(SHOTS, `list-keyboard-${c.tag}.png`) })
        } finally { await kb.close() }
      }
      // 10. a chart under the pointer (its crosshair drawn) while the list is open
      if (want('chart')) {
        await openExplore(page)
        const plot = await page.locator('[data-testid=result] .vz-chart svg').first().boundingBox()
        await page.mouse.move(plot.x + plot.width * 0.4, plot.y + plot.height * 0.4)
        await sleep(100)
        await typeQuery(page, 'http_req', { focus: 'focus' })
        await whole(page, { ...c, situation: 'chart' }, 'the suggestions (the chart hovered)', LIST)
        await shot(page, c.tag, 'list-chart-hover')
        await page.mouse.move(1, 1)
      }
      // 10b. an ancestor of the editor that holds fixed descendants (a container query on the page, as a layout change may add one): the
      // list is still whole, because it is placed in the body, not inside the editor
      if (want('contained')) {
        await openExplore(page)
        await page.addStyleTag({ content: '.vz-page { container-type: inline-size; }' })
        await settle(page)
        await typeQuery(page, 'http_req')
        await whole(page, { ...c, situation: 'contained' }, 'the suggestions (the page made a container, which holds fixed descendants)', LIST)
        // The well itself made a container: a fixed tooltip left inside the editor would then be placed against the well and cut by its
        // clip; one placed in the body is not
        await openExplore(page)
        await page.addStyleTag({ content: '.query-well { container-type: inline-size; }' })
        await settle(page)
        await typeQuery(page, 'http_req')
        await whole(page, { ...c, situation: 'contained' }, 'the suggestions (the query well made a container)', LIST)
      }
      // 11. the command palette opened over the list: the dialog is over everything, the list under it or closed
      if (want('palette')) {
        await openExplore(page)
        await typeQuery(page, 'http_req')
        await page.keyboard.press('ControlOrMeta+k')
        await page.waitForSelector('dialog.palette[open]', { timeout: 3000 }).catch(() => {})
        await settle(page)
        await whole(page, { ...c, situation: 'palette' }, 'the command palette', 'dialog.palette .vz-menu', 5)
        await beneath(page, { ...c, situation: 'palette' }, 'the suggestions are closed or under the palette', LIST, 'dialog.palette')
        await shot(page, c.tag, 'list-palette')
        await page.keyboard.press('Escape')
      }
      // 12. a floating notice (Notice, data-floating) where the list opens: the list, which the person is using, is over it
      if (want('notice')) {
        await openExplore(page)
        await typeQuery(page, 'http_req')
        await page.evaluate(() => {
          const l = document.querySelector('.cm-tooltip-autocomplete').getBoundingClientRect(), n = document.createElement('div')
          n.className = 'vz-notice'; n.setAttribute('data-floating', ''); n.setAttribute('role', 'status'); n.dataset.testid = 'layers-notice'
          n.innerHTML = '<p>Silenced checkout-5xx for 1 h.</p><button class="vz-button" data-size="sm">Undo</button>'
          document.body.appendChild(n)
          n.style.bottom = `${innerHeight - l.bottom + l.height / 3}px` // token-lint-ignore: places the system's floating notice over the list's box, a test
        })
        await settle(page)
        await whole(page, { ...c, situation: 'notice' }, 'the suggestions (a floating notice under them)', LIST)
        await shot(page, c.tag, 'list-notice')
        await page.evaluate(() => document.querySelector('[data-testid=layers-notice]')?.remove())
      }
      // 13. a scrim (vz-scrim, the system's dialog on a scrim) over the open list: the list is under it
      if (want('scrim')) {
        await openExplore(page)
        await typeQuery(page, 'http_req')
        await page.evaluate(() => { const s = document.createElement('div'); s.className = 'vz-scrim'; s.dataset.testid = 'layers-scrim'; s.innerHTML = '<div class="vz-dialog" role="dialog" aria-label="Revoke key"><h2 class="vz-dialog-title">Revoke ingest-eu?</h2><p class="vz-dialog-text">Agents using it stop sending at once.</p></div>'; document.body.appendChild(s) })
        await settle(page)
        await beneath(page, { ...c, situation: 'scrim' }, 'a scrim covers the open suggestions', LIST, '[data-testid=layers-scrim]')
        await shot(page, c.tag, 'list-scrim')
        await page.evaluate(() => document.querySelector('[data-testid=layers-scrim]')?.remove())
      }
      // 14. a panel's progress line over a table result while the next result waits
      if (want('progress')) {
        await openExplore(page, '&view=table')
        await setMockDelay(4000).catch(() => {})
        await page.click('[data-testid=run]')
        await page.waitForSelector('[data-testid=result] .vz-panel-body > .vz-progress', { timeout: 3000 }).catch(() => {})
        await page.evaluate(() => document.querySelector('[data-testid=result] .vz-panel-body > .vz-progress')?.scrollIntoView({ block: 'center' }))
        await settle(page)
        await whole(page, { ...c, situation: 'progress' }, "the panel's progress line (a table result waiting)", '[data-testid=result] .vz-panel-body > .vz-progress', 6)
        await shot(page, c.tag, 'progress-table')
        await setMockDelay(0).catch(() => {})
      }
      // 15. the skip link, focused by the first Tab, over the navigation
      if (want('skip')) {
        await page.goto(`${APP}${explore(Q_RATE)}`)
        await page.waitForSelector('.vz-skip')
        await page.keyboard.press('Tab')
        await settle(page)
        await whole(page, { ...c, situation: 'skip' }, 'the skip link (focused)', '.vz-skip', 3)
        await shot(page, c.tag, 'skip-link')
      }
      // 16. the Silence menu over a monitor's page (with a coarse pointer at 400 px, the sheet across the bottom)
      if (want('monitor')) {
        const list = await fetch(`${MOCK}/api/v1/monitors?filter=all`).then((r) => r.json())
        const id = list.monitors.find((m) => m.name === 'checkout-5xx')?.id ?? list.monitors[0].id
        await page.goto(`${APP}/monitors?id=${id}`)
        await page.waitForSelector('[data-testid=silence]', { timeout: 15000 })
        await page.evaluate(() => document.fonts.ready)
        await page.click('[data-testid=silence]')
        await settle(page)
        await whole(page, { ...c, situation: 'monitor' }, 'the Silence menu', '[data-testid=silence-menu]', 6)
        await shot(page, c.tag, 'menu-silence')
        // and a floating notice under it
        await page.evaluate(() => { const m = document.querySelector('[data-testid=silence-menu]').getBoundingClientRect(), n = document.createElement('div'); n.className = 'vz-notice'; n.setAttribute('data-floating', ''); n.dataset.testid = 'layers-notice'; n.innerHTML = '<p>Acknowledged checkout-5xx.</p><button class="vz-button" data-size="sm">Undo</button>'; document.body.appendChild(n); n.style.bottom = `${innerHeight - m.bottom + m.height / 3}px` }) // token-lint-ignore: places the system's floating notice over the menu's box, a test
        await settle(page)
        await whole(page, { ...c, situation: 'monitor' }, 'the Silence menu (a floating notice under it)', '[data-testid=silence-menu]', 6)
        await page.evaluate(() => document.querySelector('[data-testid=layers-notice]')?.remove())
        await page.keyboard.press('Escape')
      }
      // 17. the system's layers in pairs, over the real page (Explore, its result as a table): a menu over the table's sticky first column,
      // a floating notice over the sticky column and under a menu, a scrim over a menu and a notice
      if (want('pairs')) {
        await openExplore(page, '&view=table')
        await page.evaluate(() => {
          const cell = document.querySelector('[data-testid=result] .vz-table tbody td:first-child').getBoundingClientRect()
          const a = document.createElement('div'); a.className = 'vz-menu-anchor'; a.dataset.testid = 'layers-anchor'
          a.innerHTML = '<div class="vz-menu" role="menu" data-open="" data-testid="layers-menu"><button role="menuitem">Rename…</button><button role="menuitem">Revoke key…</button></div>'
          document.body.appendChild(a)
          Object.assign(a.style, { position: 'absolute', left: `${cell.left + scrollX}px`, top: `${cell.top + scrollY - 40}px` }) // token-lint-ignore: anchors the system's menu over the table's sticky cell, a test
        })
        await settle(page)
        await whole(page, { ...c, situation: 'pairs' }, 'a menu over the sticky first column', '[data-testid=layers-menu]', 5)
        await page.evaluate(() => { const m = document.querySelector('[data-testid=layers-menu]').getBoundingClientRect(), n = document.createElement('div'); n.className = 'vz-notice'; n.setAttribute('data-floating', ''); n.dataset.testid = 'layers-notice'; n.innerHTML = '<p>Revoked ingest-eu.</p><button class="vz-button" data-size="sm">Undo</button>'; document.body.appendChild(n); n.style.bottom = `${innerHeight - m.bottom - 8}px` }) // token-lint-ignore: places the system's floating notice over the menu and the table, a test
        await settle(page)
        await whole(page, { ...c, situation: 'pairs' }, 'a menu (a floating notice under it)', '[data-testid=layers-menu]', 5)
        // the notice alone, where the system puts it (bottom left), over the table scrolled under it
        await page.evaluate(() => { document.querySelector('[data-testid=layers-anchor]').style.display = 'none'; document.querySelector('[data-testid=layers-notice]').style.bottom = ''; const t = document.querySelector('[data-testid=result] .vz-table'); scrollBy(0, t.getBoundingClientRect().bottom - innerHeight + 8) })
        await settle(page)
        await whole(page, { ...c, situation: 'pairs' }, 'a floating notice over the table', '[data-testid=layers-notice]', 5)
        await page.evaluate(() => { document.querySelector('[data-testid=layers-anchor]').style.display = ''; document.querySelector('[data-testid=layers-menu]').scrollIntoView({ block: 'end' }) })
        await page.evaluate(() => { const s = document.createElement('div'); s.className = 'vz-scrim'; s.dataset.testid = 'layers-scrim'; s.innerHTML = '<div class="vz-dialog" role="dialog" aria-label="Revoke key"><h2 class="vz-dialog-title">Revoke ingest-eu?</h2></div>'; document.body.appendChild(s) })
        await settle(page)
        await beneath(page, { ...c, situation: 'pairs' }, 'a scrim covers a menu', '[data-testid=layers-menu]', '[data-testid=layers-scrim]')
        await beneath(page, { ...c, situation: 'pairs' }, 'a scrim covers a floating notice', '[data-testid=layers-notice]', '[data-testid=layers-scrim]')
        await shot(page, c.tag, 'pairs-scrim')
        await page.evaluate(() => { for (const t of ['layers-scrim', 'layers-notice', 'layers-anchor']) document.querySelector(`[data-testid=${t}]`)?.remove() })
      }
    })

    // 18. a key's Actions menu (a popover, in the top layer) over the keys table, on a mock where the owner key manages keys
    if (want('keys')) for (const layout of LAYOUTS) for (const theme of THEMES) {
      const tag = `${theme}-${LAYOUT[layout].viewport.width}`
      const ctx = await lib.contextWithKey(browser, OWNER, { ...LAYOUT[layout], colorScheme: theme, deviceScaleFactor: 1 })
      await ctx.addInitScript((t) => { try { localStorage.setItem('viz.theme', t) } catch {} }, theme)
      const page = await ctx.newPage()
      try {
        await page.goto(`${KEYS_APP}/settings`)
        await page.waitForSelector('[data-testid=key-row]', { timeout: 15000 })
        await page.evaluate(() => document.fonts.ready)
        const opener = page.locator('[data-testid^=key-actions-]').first()
        await opener.scrollIntoViewIfNeeded()
        await opener.click()
        await settle(page)
        await whole(page, { layout, theme, tag, situation: 'keys' }, "a key's Actions menu (over the keys table)", '[data-testid=key-menu]:popover-open', 5)
        await shot(page, tag, 'menu-key')
      } catch (e) { check(`${tag}: the keys page ran`, false, e.message.split('\n')[0]) }
      await ctx.close()
    }
  } finally {
    await browser.close()
    await setMockDelay(0).catch(() => {})
    stops.forEach((s) => s())
  }
  if (process.env.VIZ_JSON) fs.writeFileSync(process.env.VIZ_JSON, JSON.stringify({ build: DIST, at: new Date().toISOString(), findings, results }, null, 1))
  console.log(`\n${results.length - failed()} passed, ${failed()} failed`)
  process.exit(failed() ? 1 : 0)
})().catch((e) => { console.error(e); process.exit(1) })
