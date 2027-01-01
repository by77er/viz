/* eslint-disable */
// Shared by the end-to-end suites: servers, design tokens, small helpers.
// Ports default to 8820 (app) and 8821 (mock); set VIZ_E2E_APP_PORT / VIZ_E2E_MOCK_PORT when
// those are taken. Playwright is not a dependency of the app: it is the machine's global one, or the
// pinned one of deploy/ci/browsers, on NODE_PATH. VIZ_E2E_BROWSER=firefox|webkit runs a functional
// suite in another engine, VIZ_E2E_NOW at another time (clock.cjs).
const clock = require('./clock.cjs') // first: everything below it runs at the suites' time
const playwright = require('playwright')
const { spawn } = require('node:child_process')
const path = require('node:path')
const fs = require('node:fs')
const http = require('node:http')
const zlib = require('node:zlib')

const ROOT = path.resolve(__dirname, '..')
const APP_PORT = Number(process.env.VIZ_E2E_APP_PORT || 8820)
const MOCK_PORT = Number(process.env.VIZ_E2E_MOCK_PORT || 8821)
const APP = `http://127.0.0.1:${APP_PORT}`
const MOCK = `http://127.0.0.1:${MOCK_PORT}`
const AXE = fs.readFileSync(path.join(ROOT, 'node_modules/axe-core/axe.min.js'), 'utf8')

// A fixed window so screenshots are reproducible: 3 h containing the mock's "incident"
// (09:40–09:52 UTC) and one pod's data gap (10:50–11:02 UTC).
const T0 = Date.UTC(2026, 10, 18, 9, 30)
const T1 = Date.UTC(2026, 10, 18, 12, 30)
const Q_RATE = 'sum by (service) (rate(http_requests_total[5m]))'
const Q_CPU = 'pod_cpu_usage_cores{service="checkout"}'
const Q_P95 = 'histogram_quantile(0.95, sum by (le, service) (rate(http_request_duration_seconds_bucket[5m])))'
const Q_MANY = 'sum by (service, route, status) (rate(http_requests_total[5m]))'
const Q_BAD = 'sum by (service) (rate(http_requests_total[5m])'
const url = (q, extra = '') => `${APP}/explore?q=${encodeURIComponent(q)}&from=${T0}&to=${T1}${extra}`

// The design system's tokens are the expected values; nothing is restated here.
const TOKENS = JSON.parse(fs.readFileSync(path.join(ROOT, '../design-system/project/tokens.json'), 'utf8'))
const tokenValue = (name, theme) => {
  const t = TOKENS.color.tokens.find((k) => k.name === name)
  return typeof t.value === 'string' ? t.value : t.value[theme]
}
const hexToRgb = (hex) => {
  const h = hex.replace('#', '')
  const n = h.length === 3 ? h.split('').map((c) => c + c).join('') : h
  return `rgb(${parseInt(n.slice(0, 2), 16)}, ${parseInt(n.slice(2, 4), 16)}, ${parseInt(n.slice(4, 6), 16)})`
}
const tokenRgb = (name, theme) => hexToRgb(tokenValue(name, theme))
const seriesHex = (theme) => Array.from({ length: 8 }, (_, i) => tokenValue(`series-${i + 1}`, theme))
/** Every colour a computed style may have in a theme: token colours, and the colours inside the one shadow. */
function allowedColours(theme) {
  const set = new Set(['rgba(0, 0, 0, 0)'])
  for (const t of TOKENS.color.tokens) set.add(hexToRgb(typeof t.value === 'string' ? t.value : t.value[theme]))
  const shadow = TOKENS.shadow.tokens[0].value[theme]
  for (const m of shadow.matchAll(/rgba?\(([^)]+)\)/g)) set.add(`rgba(${m[1].split(',').map((x) => String(Number(x))).join(', ')})`)
  return [...set]
}

const ENGINE = process.env.VIZ_E2E_BROWSER || 'chromium'
if (!['chromium', 'firefox', 'webkit'].includes(ENGINE)) throw new Error(`VIZ_E2E_BROWSER is "${ENGINE}": chromium, firefox or webkit`)

// What a failing run saw. With VIZ_E2E_OUT=<dir> (CI sets it), an image of every open page is written there at each failed check, and
// of the pages still open when the browser closes (a wait that ran out leaves the page it waited on). Unset, nothing is kept.
const OUT = process.env.VIZ_E2E_OUT ? path.resolve(process.env.VIZ_E2E_OUT) : null
const pagesOpen = new Set()
let taking = []
let images = 0
function shoot(what) {
  if (!OUT) return
  fs.mkdirSync(OUT, { recursive: true })
  for (const page of pagesOpen) {
    if (images >= 60) return // enough to see what went wrong
    const name = `${path.basename(process.argv[1], '.cjs')}-${String(++images).padStart(2, '0')}-${what.replace(/[^a-zA-Z0-9]+/g, '-').slice(0, 70)}.png`
    taking.push(page.screenshot({ path: path.join(OUT, name), timeout: 5000 }).catch(() => {}))
  }
}
/** The browser, at the suites' time, its open pages known, and none closed before its images are written. */
function watched(browser) {
  clock.inPages(browser)
  const written = async () => { const t = taking; taking = []; await Promise.all(t) }
  const before = (object, method, first) => { const real = object[method].bind(object); object[method] = async (...a) => { await first(); return real(...a) } }
  const open = browser.newContext.bind(browser)
  browser.newContext = async (options) => {
    const context = await open(options)
    context.on('page', (page) => { pagesOpen.add(page); page.on('close', () => pagesOpen.delete(page)); before(page, 'close', written) })
    before(context, 'close', written)
    return context
  }
  before(browser, 'close', () => { shoot('open when the browser closed'); return written() })
  return browser
}

/** The functional suites' browser. */
async function launch(options) {
  // Firefox has no permission a test could grant for reading the clipboard (readsClipboard): a preference of its own tests lets every page.
  const firefoxUserPrefs = { 'dom.events.testing.asyncClipboard': true }
  const browser = watched(await playwright[ENGINE].launch(ENGINE === 'firefox' ? { ...options, firefoxUserPrefs } : options))
  if (ENGINE === 'firefox') {
    // Firefox has no mobile emulation: a phone there is a narrow window with a touch screen.
    const open = browser.newContext.bind(browser)
    browser.newContext = ({ isMobile, ...rest } = {}) => open(rest)
  }
  return browser
}
/** Lets the pages of `origin` read the clipboard, so that a suite sees what a Copy button put there. WebKit grants reading alone. */
async function readsClipboard(context, origin) {
  if (ENGINE !== 'firefox') await context.grantPermissions(ENGINE === 'webkit' ? ['clipboard-read'] : ['clipboard-read', 'clipboard-write'], { origin })
}
/** The browser of what is only taken in Chromium: images, and the measurements (they use its DevTools protocol). */
const chromium = { launch: async (options) => clock.inPages(await playwright.chromium.launch(options)) }

/** Checks, printed as they are made. `skip` is for one that this engine or machine cannot make: it is printed too, never counted as passed. */
function makeChecker() {
  const results = []
  let failed = 0
  let skipped = 0
  function check(name, ok, detail = '') {
    results.push({ name, ok: !!ok, detail })
    if (!ok) {
      failed++
      shoot(name)
    }
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`)
  }
  function skip(name, why) {
    skipped++
    console.log(`SKIP  ${name}  — ${why}`)
  }
  /**
   * How soon something came: true of the machine the budgets are for, so it is judged there and only printed where VIZ_E2E_TIMES=0
   * (a CI runner). That something did not come too early is a `check`: no machine, however slow, makes a timer fire early.
   */
  function timed(name, ok, detail = '') {
    if (process.env.VIZ_E2E_TIMES === '0') skip(name, `a speed, not judged on this machine (VIZ_E2E_TIMES=0): ${detail}`)
    else check(name, ok, detail)
  }
  return { check, skip, timed, results, failed: () => failed, skipped: () => skipped }
}

/** The status of a GET, 0 when nothing answers; never waits more than 3 s (a port held by something that does not answer counts as taken). */
function ping(u) {
  return new Promise((resolve) => {
    const req = http.get(u, (res) => { res.resume(); resolve(res.statusCode) })
    req.on('error', () => resolve(0))
    req.setTimeout(3000, () => { req.destroy(); resolve(-1) })
  })
}
async function waitFor(u, ms = 20000) {
  const t = Date.now()
  while (Date.now() - t < ms) {
    if (await ping(u)) return true
    await new Promise((r) => setTimeout(r, 200))
  }
  return false
}

/**
 * Start the mock and `vite preview` of the built app in `root`; returns a stop function. The
 * mock is always this checkout's (ROOT), so two builds measured one after the other talk to
 * the same backend.
 */
async function startServers(root = ROOT) {
  if (!fs.existsSync(path.join(root, 'dist/index.html'))) throw new Error('dist/ missing: run `npm run build` first')
  const procs = []
  const start = (cmd, args) => {
    const p = spawn(cmd, args, { cwd: root, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, VIZ_API_TARGET: MOCK } })
    p.stderr.on('data', (d) => process.stderr.write(`[server] ${d}`))
    procs.push(p)
    return p
  }
  if (await ping(`${MOCK}/api/v1/status/buildinfo`)) throw new Error(`port ${MOCK_PORT} is already in use (set VIZ_E2E_MOCK_PORT)`)
  if (await ping(APP)) throw new Error(`port ${APP_PORT} is already in use (set VIZ_E2E_APP_PORT)`)
  start(process.execPath, ['--import', 'tsx', path.join(ROOT, 'mock/server.ts'), '--port', String(MOCK_PORT)])
  start(process.execPath, ['node_modules/vite/bin/vite.js', 'preview', '--port', String(APP_PORT), '--host', '127.0.0.1'])
  const stop = () => procs.forEach((p) => { try { p.kill('SIGTERM') } catch {} })
  process.on('exit', stop)
  if (!(await waitFor(`${MOCK}/api/v1/status/buildinfo`)) || !(await waitFor(APP))) { stop(); throw new Error('servers did not start') }
  return stop
}

/**
 * Calls `fn` with every uncaught error of a page. WebKit counts as one a request that a navigation or a closing page cut off,
 * whatever the page does about it, and words it as a cross-origin refusal; to these suites' own servers nothing is cross-origin,
 * so there it is left out.
 */
const onPageError = (page, fn) => page.on('pageerror', (e) => {
  if (ENGINE === 'webkit' && /^(https?:\/)?\/127\.0\.0\.1:\d+\/\S* due to access control checks\.$/.test(e.message)) return
  fn(e)
})

/**
 * Artificial latency of the mock's query endpoints, in ms (0 = off). Like the real API, the
 * mock answers 503 `timeout` at 30 s; `stall` makes the delay a stalled connection instead,
 * to which no API time limit applies (the app's own 60 s stop is then what ends the wait).
 */
const setMockDelay = (ms, { stall = false } = {}) => new Promise((resolve, reject) => {
  http.get(`${MOCK}/__mock/delay?ms=${ms}${stall ? '&stall=1' : ''}`, (res) => { res.resume(); res.on('end', resolve) }).on('error', reject)
})

/** The next `count` query requests to the mock fail as the real API fails (mock/server.ts, `/__mock/fail`). */
const setMockFailure = (kind, count = 1, base = MOCK) => new Promise((resolve, reject) => {
  http.get(`${base}/__mock/fail?kind=${kind}&count=${count}`, (res) => { res.resume(); res.on('end', resolve) }).on('error', reject)
})

// ---- the real viz API, locally (real/stack.mjs)
const REAL_PORT = Number(process.env.VIZ_REAL_PORT || 8851)
const REAL = `http://127.0.0.1:${REAL_PORT}`
const REAL_KEYS = path.join(ROOT, 'real/.wrangler/keys.json')

/**
 * Whether the real stack answers: the gateway's /healthz is 200, or 503 only because ruler and
 * MCP, which real/wrangler.jsonc does not include, do not answer (real/stack.mjs, `up`).
 */
async function realUp(base = REAL) {
  try {
    const res = await fetch(`${base}/healthz`)
    const text = await res.text()
    if (res.status === 200) return true
    if (res.status !== 503) return false
    const b = JSON.parse(text).backends || {}
    return ['ingest', 'query', 'control'].every((k) => b[k] && b[k].ok)
  } catch {
    return false
  }
}

/** The suites against the local stack run at the machine's time: workerd's clock cannot be moved, and theirs would then not be its. */
function machineClockOnly() {
  if (clock.offset) throw new Error('the local stack keeps the machine\'s clock: run this suite without VIZ_E2E_NOW')
}
/** Make sure the real stack is up and seeded; returns a function that stops it if this call started it. */
async function ensureRealStack() {
  machineClockOnly()
  if ((await realUp()) && fs.existsSync(REAL_KEYS)) return () => {}
  const { spawnSync } = require('node:child_process')
  const run = (...args) => {
    const r = spawnSync(process.execPath, [path.join(ROOT, 'real/stack.mjs'), ...args, '--port', String(REAL_PORT)], { stdio: 'inherit' })
    if (r.status !== 0) throw new Error(`real/stack.mjs ${args.join(' ')} failed`)
  }
  run('start')
  run('seed')
  return () => run('stop')
}
const realKeys = () => JSON.parse(fs.readFileSync(REAL_KEYS, 'utf8'))

/** A local KV record of the real stack (put, or delete with value null): how the e2e makes the real API refuse. */
function realKv(key, value) {
  const { spawnSync } = require('node:child_process')
  const env = { ...process.env }
  delete env.CLOUDFLARE_API_TOKEN
  delete env.CLOUDFLARE_ACCOUNT_ID
  const args = value === null ? ['delete', key] : ['put', key, value]
  const r = spawnSync(process.execPath, [path.resolve(ROOT, '../query/node_modules/wrangler/bin/wrangler.js'), 'kv', 'key', ...args, '--local', '-c', 'wrangler.jsonc', '--persist-to', '.wrangler/state', '--binding', 'CONFIG'], { cwd: path.join(ROOT, 'real'), env, stdio: 'ignore' })
  if (r.status !== 0) throw new Error(`wrangler kv key ${args[0]} ${key} failed`)
}

/** `vite preview` of the built app on `port`, its /api proxied to `target`; returns a stop function. */
async function startPreview(port, target, root = ROOT) {
  if (await ping(`http://127.0.0.1:${port}`)) throw new Error(`port ${port} is already in use`)
  const p = spawn(process.execPath, ['node_modules/vite/bin/vite.js', 'preview', '--port', String(port), '--host', '127.0.0.1'], { cwd: root, stdio: ['ignore', 'ignore', 'pipe'], env: { ...process.env, VIZ_API_TARGET: target } })
  p.stderr.on('data', (d) => process.stderr.write(`[preview ${port}] ${d}`))
  const stop = () => { try { p.kill('SIGTERM') } catch {} }
  process.on('exit', stop)
  if (!(await waitFor(`http://127.0.0.1:${port}`))) { stop(); throw new Error('vite preview did not start') }
  return stop
}

/**
 * The build as the gateway serves it: a static server over dist/ that follows serve.json (which paths are documents, which
 * are hashed assets, which headers each carries, a JSON 404 for the rest). The API's paths go to `apiPort` when one is given.
 * `csp` overrides the policy (a negative control). Returns a function that stops it.
 */
function serveBuild(port, apiPort, csp) {
  const DIST = path.join(ROOT, 'dist')
  const SERVE = JSON.parse(fs.readFileSync(path.join(ROOT, 'serve.json'), 'utf8'))
  const document = (p) => Object.fromEntries(Object.entries({ ...SERVE.headers.document, ...(csp ? { 'Content-Security-Policy': csp } : {}) }).filter(([k]) => !(k === 'Cross-Origin-Opener-Policy' && SERVE.keepsOpener.includes(p))))
  const notFound = (res) => { const body = JSON.stringify({ status: 'error', errorType: 'not_found', error: 'not found' }); res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(body) }
  const send = (req, res, file, headers) => {
    let body
    try { body = fs.readFileSync(file) } catch { return notFound(res) }
    const type = SERVE.contentTypes[path.extname(file)] ?? headers['Content-Type']
    const gzip = /\bgzip\b/.test(String(req.headers['accept-encoding'] ?? '')) && !/\.woff2$/.test(file)
    const out = gzip ? zlib.gzipSync(body) : body
    res.writeHead(200, { ...headers, ...(type ? { 'Content-Type': type } : {}), ...(gzip ? { 'Content-Encoding': 'gzip', Vary: 'Accept-Encoding' } : {}), 'Content-Length': out.length })
    res.end(req.method === 'HEAD' ? undefined : out)
  }
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x')
    // The API comes first, as in the gateway: its paths are never the app's.
    if (apiPort && /^\/(api|oauth)\//.test(u.pathname)) {
      const proxied = http.request({ host: '127.0.0.1', port: apiPort, path: req.url, method: req.method, headers: { ...req.headers, host: `127.0.0.1:${apiPort}` } }, (r) => { res.writeHead(r.statusCode, r.headers); r.pipe(res) })
      proxied.on('error', () => { res.writeHead(502); res.end() })
      return void req.pipe(proxied)
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return notFound(res)
    if (SERVE.documents.includes(u.pathname)) return send(req, res, path.join(DIST, 'index.html'), document(u.pathname))
    if (u.pathname.startsWith(SERVE.assetsPrefix) && !u.pathname.includes('..')) return send(req, res, path.join(DIST, u.pathname), SERVE.headers.asset)
    if (SERVE.files.includes(u.pathname)) return send(req, res, path.join(DIST, u.pathname), SERVE.headers.file)
    notFound(res)
  })
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve(() => server.close())))
}

/** The mock server on `port` with extra arguments; returns a stop function. */
async function startMock(port, args = []) {
  if (await ping(`http://127.0.0.1:${port}/__mock/delay`)) throw new Error(`port ${port} is already in use`)
  const p = spawn(process.execPath, ['--import', 'tsx', 'mock/server.ts', '--port', String(port), ...args], { cwd: ROOT, stdio: ['ignore', 'ignore', 'pipe'] })
  p.stderr.on('data', (d) => process.stderr.write(`[mock ${port}] ${d}`))
  const stop = () => { try { p.kill('SIGTERM') } catch {} }
  process.on('exit', stop)
  if (!(await waitFor(`http://127.0.0.1:${port}/__mock/delay`))) { stop(); throw new Error('mock did not start') }
  return stop
}

/**
 * A browser context signed in with `key`: the key is in the tab's sessionStorage before the
 * app starts (shell/session.tsx, KEY_STORE), as it is after a person signs in and reloads.
 * It is put there once per tab, so that signing out in a test stays signed out.
 */
async function contextWithKey(browser, key, options = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light', ...options })
  await ctx.addInitScript((k) => { if (!sessionStorage.getItem('viz.e2e.keyed')) { sessionStorage.setItem('viz.key', k); sessionStorage.setItem('viz.e2e.keyed', '1') } }, key)
  return ctx
}

/** The centre of a control once it has stood still for 200 ms: a person aims at it where it stays, not where it first appears. */
const atRest = (page, selector) => page.evaluate(async (s) => {
  const place = () => { const r = document.querySelector(s).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 } }
  let at = place(), since = performance.now()
  for (const end = since + 3000; performance.now() < end && performance.now() - since < 200;) {
    await new Promise((r) => requestAnimationFrame(r))
    const now = place()
    if (now.x !== at.x || now.y !== at.y) { at = now; since = performance.now() }
  }
  return at
}, selector)

/**
 * What a finger can reach, for every control in the viewport: found by asking the page which
 * element is at each point (as design-system/tools/shots.mjs measures it), so an area clipped
 * by a scrolling strip or covered by a neighbour is measured as it behaves. Returns the
 * controls under 44 px, those covered at their centre, and whether the pointer is coarse.
 *
 * `least`: 44 px less one step of the walk below, which is all it can tell apart. Firefox snaps the far edge of a small
 * button's area (a pseudo-element centred by a transform) to a whole pixel, so an area that lies between two pixels takes
 * taps over 43.5 to 44 px of it (measured with a search to a thousandth, at 24 offsets): half a pixel more is let pass there.
 */
const hitAreas = (page) => page.evaluate((least) => {
  const sel = 'a[href], button, input, select, textarea, summary, [role^="menuitem"], label.vz-check, [tabindex="0"]'
  // The well round the query editor gives it the focus (explore/ExplorePage.tsx): a tap beside its one line of text is one on the editor.
  const owner = (x, y) => { const e = document.elementFromPoint(x, y); return e && (e.closest(sel) ?? e.closest('[data-testid="query-well"]')?.querySelector('[tabindex="0"]')) }
  const name = (el) => (el.getAttribute('data-testid') || el.getAttribute('aria-label') || el.textContent || el.value || el.tagName).trim().replace(/\s+/g, ' ').slice(0, 32)
  const out = { count: 0, small: [], covered: [], coarse: matchMedia('(pointer: coarse)').matches }
  const modal = document.querySelector('dialog:modal')
  for (const el of document.querySelectorAll(sel)) {
    if (el.disabled || el.closest('[inert], [aria-hidden="true"]') || getComputedStyle(el).visibility !== 'visible') continue
    if (modal && !modal.contains(el)) continue
    if (el.matches('input[type="checkbox"]') && el.closest('label')) continue
    if (el.matches('a') && el.closest('p')) continue // a link inside a sentence is text
    const r = el.getBoundingClientRect()
    if (r.width <= 1 || r.height <= 1 || r.bottom < 0 || r.top > innerHeight - 22) continue
    let strip = el.parentElement
    while (strip && strip !== document.body && !/(auto|scroll)/.test(getComputedStyle(strip).overflowX)) strip = strip.parentElement
    if (strip && strip !== document.body) { const s = strip.getBoundingClientRect(); if (r.left < s.left - 0.5 || r.right > s.right + 0.5) continue }
    const cx = Math.min(innerWidth - 1, Math.max(0, r.left + r.width / 2)), cy = r.top + r.height / 2
    if (owner(cx, cy) !== el) { out.covered.push(name(el)); continue }
    let top = cy, bottom = cy, left = cx, right = cx
    const q = 0.25
    while (top > cy - 60 && owner(cx, top - q) === el) top -= q
    while (bottom < cy + 60 && owner(cx, bottom + q) === el) bottom += q
    while (left > cx - 60 && owner(left - q, cy) === el) left -= q
    while (right < cx + 60 && owner(right + q, cy) === el) right += q
    out.count++
    const w = right - left + q, h = bottom - top + q // true to one step of `q`: a control between two pixels measures a step less
    const px = (v) => v.toFixed(v < least && v >= 43.5 ? 2 : 0) // never "44" of a side that is refused
    if (h < least || w < least) out.small.push(`${name(el)} ${px(w)}x${px(h)}`)
  }
  return out
}, ENGINE === 'firefox' ? 43.25 : 43.75)

/**
 * Makes the pointer coarse in Blink itself, with no touch emulation: the only way to read a
 * position or a pointer-dependent size across a reload at the phone layout
 * (design-system/reviews/system-v9/second-review.md; tools/audit.mjs does the same). Used with
 * a context that has `isMobile` and NOT `hasTouch`. A Chromium internal: whoever uses it checks
 * that `(pointer: coarse)` matches, and fails if it does not.
 */
const COARSE_IN_BLINK = '--blink-settings=primaryPointerType=2,availablePointerTypes=2,primaryHoverType=1,availableHoverTypes=1'

/**
 * Where a reload lands (design review B3). For each case [name, address, anchor selector, wait]:
 * a page of its own is loaded, scrolled until the anchor is 120 px under the top of the window,
 * reloaded, and read 1.5 s after it has drawn again. After the reload the mock answers `late` ms
 * later, so the page is first drawn as it waits: what the answers move is then always seen, not
 * only on a machine slow enough to draw before them. Returns, per case, the scroll position
 * before and after, how far the anchor is from where it was, every layout-shift entry of the
 * reload summed, and whether the pointer was coarse before and after. No input is given.
 */
async function reloadLandings(ctx, cases, { late = 400 } = {}) {
  await ctx.addInitScript(() => {
    window.__shift = 0
    window.__shifted = [] // when, how much, and what moved from where to where: for the message of a check that fails
    const what = (n) => { const e = n?.nodeType === 1 ? n : n?.parentElement; return e ? `${e.tagName.toLowerCase()}${e.className?.split ? '.' + e.className.split(' ').slice(0, 2).join('.') : ''}${e.closest('[data-panel]') ? ` in ${e.closest('[data-panel]').dataset.panel}` : ''}` : 'gone' }
    const box = (r) => `${Math.round(r.y)}+${Math.round(r.height)}`
    try { new PerformanceObserver((l) => { for (const e of l.getEntries()) { window.__shift += e.value; if (e.value >= 0.001) window.__shifted.push(`${e.value.toFixed(3)} at ${Math.round(e.startTime)} ms: ${e.sources.map((s) => `${what(s.node)} ${box(s.previousRect)} to ${box(s.currentRect)}`).join(', ')}`) } }).observe({ type: 'layout-shift', buffered: true }) } catch {}
  })
  // An anchor is a selector, or [selector, n] for the n-th match (from the end when negative).
  const read = (page, sel) => page.evaluate((sel) => { const el = Array.isArray(sel) ? [...document.querySelectorAll(sel[0])].at(sel[1]) : document.querySelector(sel); return { y: Math.round(scrollY), top: el ? Math.round(el.getBoundingClientRect().top * 10) / 10 : null, shift: window.__shift, shifted: window.__shifted, coarse: matchMedia('(pointer: coarse)').matches, height: document.documentElement.scrollHeight } }, sel)
  const rows = []
  for (const [name, address, anchor, wait] of cases) {
    const page = await ctx.newPage()
    try {
      await page.goto(address)
      await wait(page)
      await page.evaluate(() => document.fonts.ready)
      await page.waitForTimeout(400)
      await page.evaluate((sel) => { const el = Array.isArray(sel) ? [...document.querySelectorAll(sel[0])].at(sel[1]) : document.querySelector(sel); scrollTo(0, Math.round(el.getBoundingClientRect().top + scrollY - 120)) }, anchor)
      await page.waitForTimeout(400)
      const before = await read(page, anchor)
      await setMockDelay(late)
      await page.reload()
      await wait(page)
      await page.waitForTimeout(1500)
      const after = await read(page, anchor)
      rows.push({ name, y0: before.y, y: after.y, moved: after.top === null || before.top === null ? null : Math.round((after.top - before.top) * 10) / 10, shift: Math.round(after.shift * 10000) / 10000, ...(after.shifted.length ? { shifted: after.shifted } : {}), coarse: before.coarse && after.coarse, fine: !before.coarse && !after.coarse })
    } finally {
      await setMockDelay(0)
      await page.close()
    }
  }
  return rows
}

const overflow = (page) => page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth }))

/** The page is looked at again, or its tab is no longer the one shown: Playwright's pages say they are always visible. */
const seen = (page, visible) => page.evaluate((visible) => {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (visible ? 'visible' : 'hidden') })
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => !visible })
  document.dispatchEvent(new Event('visibilitychange', { bubbles: true }))
}, visible)

async function axe(page, label, check) {
  await page.evaluate(AXE)
  const res = await page.evaluate(async () => {
    const r = await window.axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] } })
    return r.violations.map((v) => ({ id: v.id, impact: v.impact, help: v.help, nodes: v.nodes.slice(0, 4).map((n) => n.target.join(' ') + ' :: ' + (n.failureSummary || '').replace(/\s+/g, ' ').slice(0, 220)) }))
  })
  const bad = res.filter((v) => v.impact === 'serious' || v.impact === 'critical')
  check(`axe (${label}): no serious/critical violations`, bad.length === 0, `${res.length} violation(s) total: ${res.map((v) => `${v.id}[${v.impact}]`).join(', ') || 'none'}`)
  for (const v of res) console.log(`      axe ${v.impact} ${v.id}: ${v.help}\n        ${v.nodes.join('\n        ')}`)
  return res
}

module.exports = {
  launch, readsClipboard, ENGINE, chromium, clock, dated: clock.dated, ROOT, APP, MOCK, T0, T1, Q_RATE, Q_CPU, Q_P95, Q_MANY, Q_BAD, url, TOKENS, tokenValue, tokenRgb, seriesHex, allowedColours,
  makeChecker, startServers, setMockDelay, setMockFailure, overflow, seen, axe, ping, waitFor,
  REAL, realUp, machineClockOnly, ensureRealStack, realKeys, realKv, startPreview, startMock, serveBuild, contextWithKey, atRest, hitAreas, APP_PORT, MOCK_PORT, COARSE_IN_BLINK, reloadLandings, onPageError,
}
