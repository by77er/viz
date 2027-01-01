#!/usr/bin/env node
/**
 * Goes through the frozen demo as a visitor does, in a browser, and checks what a person would see: every page in both themes, on
 * a wide screen and on a phone, and what the pages ask for. `frozen.mjs verify` checks the API; this checks the app on it.
 *
 *   node demo/frozen/e2e/tour.mjs <base url> [name filter]
 *
 * It works on `wrangler dev` and on the deployed Worker, and sends no key. It uses the Playwright and the axe-core of app/'s
 * browser suites (app/e2e/lib.cjs; `npm ci` in app/). The demo answers 120 metric queries a minute to one address, so the tour
 * counts its own and waits when it must: about five minutes for everything.
 */
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(dirname(fileURLToPath(import.meta.url)))
const { chromium, axe, hitAreas, makeChecker } = createRequire(import.meta.url)(join(HERE, '..', '..', 'app', 'e2e', 'lib.cjs'))
const { check, results, failed } = makeChecker()
const base = process.argv[2]?.replace(/\/$/, '')
const only = process.argv[3]
if (!/^https?:\/\//.test(base ?? '')) {
  console.error('usage: tour.mjs <base url> [name filter]')
  process.exit(2)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const q = encodeURIComponent

// What the recording holds is what the pages must show.
const { vars } = JSON.parse(readFileSync(join(HERE, 'wrangler.jsonc'), 'utf8').replace(/^\s*\/\/.*$/gm, ''))
const recording = JSON.parse(readFileSync(join(HERE, 'recording', 'recording.json'), 'utf8'))
const answer = (path) => JSON.parse(recording.answers[`GET ${path}`].body)
const dashboards = answer('/api/v1/control/dashboards').items
const monitors = answer('/api/v1/monitors?filter=all').monitors
const T = new Date(vars.FROZEN_AT)
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const hm = T.toISOString().slice(11, 16)
/** The notice, read in UTC: its instant is held together by no-break spaces, and carries its year once the reader is in another one. */
const NOTICE = new RegExp(`^A made-up shop in a payments outage, recorded ${T.getUTCDate()}\\u00a0${MONTHS[T.getUTCMonth()]}\\u00a0(${T.getUTCFullYear()}\\u00a0)?${hm}\\u00a0UTC\\. Not live, read-only\\.$`)

/** Words no page of a recording may hold: what only a live service can offer, and what only a broken page says. */
const NEVER = [/\bsign(ed)? (in|out)\b/i, /not evaluated yet/i, /updated just now/i, /\(now\)/, /ruler runs the same query/, /\bundefined\b/, /\bNaN\b/, /\[object/, /could not be read/i, /the API (is|was|stayed) busy/i]
/** The zone's own analytics script, which the app's policy blocks on the custom domain: one console line a page, and nothing of the demo's. */
const ZONE_SCRIPT = /static\.cloudflareinsights\.com/

const ENGINE = /^\/api\/v1\/(query|query_range|labels|series|label\/[^/]+\/values)$/
const asked = []
/** Waits until `n` more metric queries stay under what one address may ask in a minute. */
async function room(n) {
  for (;;) {
    const since = Date.now() - 61_000
    while (asked.length && asked[0] < since) asked.shift()
    if (asked.length + n <= 110) return
    await sleep(1000)
  }
}

const browser = await chromium.launch()
/** One page as a visitor opens it. `until` waits for it to be whole; the page stays open for more checks until `close`. */
async function open(path, until, { width = 1440, theme = 'light', queries = 25, before, route } = {}) {
  await room(queries)
  const phone = width < 600
  const ctx = await browser.newContext({ viewport: { width, height: 900 }, colorScheme: theme, timezoneId: 'UTC', ...(phone ? { hasTouch: true, isMobile: true } : {}) })
  const page = await ctx.newPage()
  const seen = { asked: [], refused: [], errors: [], foreign: [], keyed: [] }
  page.on('request', (r) => {
    const u = new URL(r.url())
    if (!r.url().startsWith(base)) return void (ZONE_SCRIPT.test(u.host) || seen.foreign.push(u.host))
    seen.asked.push(u.pathname)
    if (r.headers().authorization) seen.keyed.push(u.pathname)
    if (ENGINE.test(u.pathname)) asked.push(Date.now())
  })
  // Cloudflare has Chromium fetch the page behind a link as it is pressed (the zone's "Speed Brain"), and answers that itself with an
  // empty 503, as a Worker's page is not in its cache. Nobody sees it: the app opens its own pages without asking for them.
  page.on('response', (r) => void (r.status() >= 400 && r.url().startsWith(base) && !r.headers()['cf-speculation-refused'] && seen.refused.push(`${r.status()} ${new URL(r.url()).pathname}`)))
  page.on('pageerror', (e) => seen.errors.push(e.message))
  page.on('console', (m) => void (m.type() === 'error' && !ZONE_SCRIPT.test(m.text()) && !/Failed to load resource/.test(m.text()) && seen.errors.push(m.text().slice(0, 200))))
  await page.addInitScript(() => {
    window.__shift = 0
    new PerformanceObserver((l) => { for (const e of l.getEntries()) if (!e.hadRecentInput) window.__shift += e.value }).observe({ type: 'layout-shift', buffered: true })
  })
  if (before) await page.addInitScript(before)
  if (route) await page.route((u) => ENGINE.test(u.pathname), route)
  try {
    await page.goto(base + path, { waitUntil: 'load' })
    await until(page)
    await page.evaluate(() => document.fonts.ready)
  } catch (e) {
    await ctx.close()
    throw e
  }
  return { page, seen, close: () => ctx.close() }
}
const text = (page, sel = 'body') => page.evaluate((s) => document.querySelector(s)?.innerText.replace(/[ \n\t]+/g, ' ').trim() ?? '', sel)
const count = (page, sel) => page.locator(sel).count()

/** What holds on every page. `refused`: the answers that are meant to be refusals. */
async function everyPage(name, { page, seen }, { refused = [], shift = 0.05 } = {}) {
  const facts = await page.evaluate(() => ({
    // A line of the notice is 20 px high: two lines on a phone, whatever year its reader is in.
    noticeLines: Math.round((document.querySelector('[data-testid=recording-banner] p')?.getBoundingClientRect().height ?? 0) / 20),
    notices: [...document.querySelectorAll('[data-testid=recording-banner]')].map((e) => e.innerText.trim()),
    shift: window.__shift,
    sideways: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    phone: matchMedia('(pointer: coarse)').matches,
  }))
  const body = await text(page)
  check(`${name}: says once what it is, and as of when`, facts.notices.length === 1 && NOTICE.test(facts.notices[0]), facts.notices.join(' | '))
  check(`${name}: and takes one or two lines for it`, facts.noticeLines >= 1 && facts.noticeLines <= 2, `${facts.noticeLines} lines`)
  const words = NEVER.filter((w) => w.test(body)).map((w) => w.exec(body)[0])
  check(`${name}: reads as a recording, and whole`, words.length === 0, words.join(', '))
  check(`${name}: asks for no identity and sends no key`, seen.keyed.length === 0 && !seen.asked.some((p) => p === '/api/v1/public' || p === '/api/v1/control/whoami'), seen.keyed.join(' '))
  const unexpected = seen.refused.filter((r) => !refused.some((x) => x.test(r)))
  check(`${name}: every request is answered, every one by this Worker, and nothing fails`, unexpected.length === 0 && seen.errors.length === 0 && seen.foreign.length === 0, [...unexpected, ...seen.errors, ...seen.foreign].join(' | ').slice(0, 400))
  check(`${name}: nothing moves as it loads (layout shift at most ${shift})`, facts.shift <= shift, facts.shift.toFixed(4))
  check(`${name}: fits the screen's width`, facts.sideways <= 0, `${facts.sideways} px`)
  if (facts.phone) {
    // The whole page in view, so that no control is measured half behind the window's edge, and none is left out. The browser skips
    // a chart far outside the window (`content-visibility: auto`) until the frame after it comes into view: until then nothing is there.
    const size = page.viewportSize()
    await page.setViewportSize({ width: size.width, height: Math.max(size.height, await page.evaluate(() => document.documentElement.scrollHeight)) })
    await page.waitForFunction(() => [...document.querySelectorAll('svg.vz-plot')].every((x) => x.checkVisibility({ contentVisibilityAuto: true })), null, { timeout: 10_000 })
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))) // and painted, as a finger would find it
    const hit = await hitAreas(page)
    // A link inside a sentence is text, in a list as in a paragraph (which is all that hitAreas knows of); in a list of links it is not.
    const inText = await page.evaluate(() => [...document.querySelectorAll('[data-testid=panel-note] ul:not(.vz-links) li a')].filter((a) => a.closest('li').innerText.trim() !== a.innerText.trim()).map((a) => a.innerText.trim()))
    const small = hit.small.filter((s) => !inText.some((words) => s.replace(/ \d+x\d+$/, '') === words.slice(0, 32)))
    await page.setViewportSize(size)
    check(`${name}: every control in view is large enough for a finger`, hit.coarse && small.length === 0 && hit.covered.length === 0, [...small, ...hit.covered.map((c) => `covered: ${c}`)].join(', '))
  }
}

const nav = (page) => page.waitForSelector('nav.vz-nav')
/** Every panel has answered, and every chart is drawn (one far below the window is drawn when it comes near). */
async function panels(page) {
  await page.waitForFunction(() => {
    const all = [...document.querySelectorAll('[data-testid=panel]')]
    return all.length > 0 && all.every((p) => ['answered', 'failed'].includes(p.dataset.state) || p.dataset.kind === 'text')
  }, null, { timeout: 60_000 })
  await page.evaluate(async () => {
    for (let y = 0; y < document.documentElement.scrollHeight; y += 600) {
      scrollTo(0, y)
      await new Promise((r) => setTimeout(r, 60))
    }
    scrollTo(0, 0)
  })
  await page.waitForFunction(() => !document.querySelector('[data-testid=panel-reserved], [data-testid=panel-deferred], [data-testid=chart-reserved]'), null, { timeout: 30_000 })
}
/** A result in Explore, or its refusal. */
/** The answer is there, and so is the editor, which is a chunk of its own: a page that asks for nothing is drawn before it. */
const explored = async (page) => {
  await page.waitForSelector('[data-testid=chart] svg.vz-plot, [data-testid=error-state], [data-testid=empty-state], [data-testid=start-state]', { timeout: 30_000 })
  await page.waitForSelector('[data-testid=query-well] .cm-content', { timeout: 30_000 })
}
const listed = (sel) => (page) => page.waitForSelector(sel, { timeout: 30_000 })
const monitorDrawn = (page) => page.waitForFunction(() => ['drawn', 'empty', 'failed'].includes(document.querySelector('[data-testid=monitor-chart]')?.dataset.state) && document.querySelector('[data-testid=history-line]'), null, { timeout: 30_000 })

const SCREENS = [[1440, 'light'], [1440, 'dark'], [400, 'light'], [400, 'dark']]
const wants = (name) => !only || name.includes(only)

/** One view on every screen: the checks of every page, then its own (`own`, on the first screen only unless it says otherwise). */
async function view(name, path, until, own, o = {}) {
  if (!wants(name)) return
  for (const [width, theme] of o.screens ?? SCREENS) {
    const label = `${name} (${width}, ${theme})`
    let v
    try {
      v = await open(path, until, { width, theme, ...o.open, ...o.fresh?.() })
      await everyPage(label, v, o)
      if (own) await own(v.page, label, v)
      if (width === 1440) await axe(v.page, label, check)
    } catch (e) {
      check(`${label}: opens, and every check runs`, false, e.message.split('\n')[0])
    } finally {
      await v?.close()
    }
  }
}

try {
  await view('landing', '/', panels, async (page, label) => {
    const u = new URL(page.url())
    check(`${label}: opens on Shop overview`, u.pathname + u.search === '/dashboards?id=shop_overview', u.pathname + u.search)
    // The first note is the way on: each of its links a finger tall on a phone, and none leaves the tab.
    const links = await page.evaluate(() => [...document.querySelectorAll('[data-panel=about] .vz-links a')].map((a) => ({ words: a.textContent, height: a.getBoundingClientRect().height, href: a.getAttribute('href'), target: a.target })))
    check(`${label}: its note leads on to five pages, in this tab`, links.length === 5 && links.every((l) => l.target === '' && l.href.startsWith('/')), JSON.stringify(links))
    if (await page.evaluate(() => matchMedia('(pointer: coarse)').matches)) check(`${label}: and each of its links is a finger tall`, links.every((l) => l.height >= 44), links.map((l) => `${l.words} ${l.height}`).join(', '))
    // A second line of an explanation belongs to its first: one line height below it, not a link's.
    const gaps = await page.evaluate(() => [...document.querySelectorAll('[data-panel=about] .vz-links > li > span')].map((e) => { const r = document.createRange(); r.selectNodeContents(e); const tops = [...new Set([...r.getClientRects()].map((x) => Math.round(x.top)))]; return { line: parseFloat(getComputedStyle(e).lineHeight), steps: tops.slice(1).map((t, i) => t - tops[i]) } }))
    const beside = await page.evaluate(() => [...document.querySelectorAll('[data-panel=about] .vz-links > li')].map((li) => { const words = (e) => { const r = document.createRange(); r.selectNodeContents(e); return r }; const [name, text] = [words(li.querySelector('a')), words(li.querySelector('a + span'))]; return { words: li.querySelector('a').textContent, lines: new Set([...name.getClientRects()].map((x) => Math.round(x.top))).size, gap: Math.round(text.getBoundingClientRect().left - name.getBoundingClientRect().right) } }))
    check(`${label}: a link's name is on one line, and its explanation directly beside it`, beside.length === 5 && beside.every((b) => b.lines === 1 && Math.abs(b.gap) <= 1), JSON.stringify(beside))
    check(`${label}: the lines of an explanation stand together`, gaps.length === 5 && gaps.every((g) => g.steps.every((x) => Math.abs(x - g.line) <= 1)), JSON.stringify(gaps))
  })
  const ordersRead = new Set() // "Orders a minute" as the three dashboards that have it show it, on every screen
  for (const d of dashboards) {
    await view(`dashboard ${d.id}`, `/dashboards?id=${d.id}`, panels, async (page, label) => {
      const p = await page.evaluate(() => [...document.querySelectorAll('[data-testid=panel]')].map((e) => ({ id: e.dataset.panel, kind: e.dataset.kind, state: e.dataset.state, empty: !!e.querySelector('[data-testid=panel-empty]'), drawn: !!e.querySelector('svg.vz-plot .vz-line, [data-testid=panel-stat] [data-testid=stat-value], [data-testid=panel-table] tbody tr') || e.dataset.kind === 'text' })))
      check(`${label}: every one of its ${d.panels} panels shows data`, p.length === d.panels && p.every((x) => x.state !== 'failed' && !x.empty && x.drawn), p.filter((x) => x.state === 'failed' || x.empty || !x.drawn).map((x) => `${x.id} ${x.kind} ${x.state}${x.empty ? ' empty' : ''}`).join(', '))
      check(`${label}: says who changed it, by name`, /changed .* by shop-ci\./.test(await text(page, '[data-testid=dashboard-facts]')), await text(page, '[data-testid=dashboard-facts]'))
      check(`${label}: offers no Refresh`, (await count(page, '[data-testid=refresh]')) === 0)
      // From the cells and not from `innerText`, which is empty for a chart outside the window.
      const orders = await page.evaluate(() => {
        const panel = [...document.querySelectorAll('[data-testid=panel]')].find((e) => e.querySelector('h1, h2, h3, h4')?.textContent.trim() === 'Orders a minute')
        if (!panel) return null
        const row = [...panel.querySelectorAll('tbody tr')].find((r) => /orders/.test(r.textContent))
        return (panel.querySelector('[data-testid=stat-value]') ?? row?.cells[1])?.textContent.trim() || 'not read'
      })
      if (orders !== null) {
        ordersRead.add(orders)
        check(`${label}: orders a minute is the number every other page has`, ordersRead.size === 1 && /^\d+$/.test(orders), [...ordersRead].join(', '))
      }
      await page.click('[data-testid=form-text]')
      check(`${label}: has a text form of every panel`, (await count(page, '[data-testid=dashboard-text-panel]')) === d.panels)
    })
  }

  await view('dashboards', '/dashboards', listed('[data-testid=dashboard-row]'), async (page, label) => {
    check(`${label}: lists every dashboard`, (await count(page, '[data-testid=dashboard-row]')) === dashboards.length)
    await page.fill('[data-testid=dashboards-search]', 'runbook')
    await page.waitForFunction(() => document.querySelectorAll('[data-testid=dashboard-row]').length === 1, null, { timeout: 10_000 })
    check(`${label}: searches them`, true)
  })

  // The list opens on the monitors that need attention; "All" shows the others too.
  const rows = (page) => page.evaluate(() => [...document.querySelectorAll('[data-testid=monitor-row]')].map((r) => `${r.dataset.monitor} ${r.dataset.state}`).sort().join(', '))
  const recorded = (list) => list.map((m) => `${m.id} ${m.state}`).sort().join(', ')
  await view('monitors', '/monitors', listed('[data-testid=monitor-row]'), async (page, label) => {
    check(`${label}: those that need attention, with their states`, (await rows(page)) === recorded(answer('/api/v1/monitors?filter=attention').monitors), await rows(page))
    check(`${label}: ages count back from the recording`, /before the recording|at the recording's instant/.test(await text(page, '[data-testid=monitors-sub]')), await text(page, '[data-testid=monitors-sub]'))
  })

  await view('every monitor', '/monitors?filter=all', listed('[data-testid=monitor-row]'), async (page, label) => {
    check(`${label}: all of them, with their states`, (await rows(page)) === recorded(monitors), await rows(page))
  })

  for (const m of monitors) {
    await view(`monitor ${m.name}`, `/monitors?id=${m.id}`, monitorDrawn, async (page, label) => {
      check(`${label}: its query is drawn, with its history`, (await page.getAttribute('[data-testid=monitor-chart]', 'data-state')) === 'drawn' && (await count(page, '[data-testid=history-line]')) > 0)
      check(`${label}: offers nothing to do`, (await count(page, '[data-testid=acknowledge], [data-testid=silence], [data-testid=silence-menu], [data-testid=refresh], [data-testid=act-why]')) === 0)
      const firing = m.alerts.some((a) => a.state === 'firing')
      const [state, alerts, said] = [await text(page, '[data-testid=monitor-sub]'), await text(page, '[data-testid=monitor-alerts]'), await text(page, '[data-testid=ack-done-words]')]
      check(`${label}: says whether somebody has it, and who`, m.acknowledged ? said.startsWith(`Acknowledged by ${m.acknowledged.by} at `) && !/Not acknowledged/.test(state) : /^Not acknowledged\./.test(state) === firing && /Nobody yet/.test(alerts) === firing && said === '', [state, alerts, said].join(' | '))
      check(`${label}: says who made it, by name`, /by shop-ci/i.test(await text(page, '[data-testid=monitor-definition]')))
      if (!m.condition) check(`${label}: says why no threshold is drawn`, /compares the series with its own past/.test(await text(page, '[data-testid=monitor-chart]')), await text(page, '[data-testid=monitor-chart]'))
    })
  }

  await view('explore, empty', '/explore', explored, async (page, label) => {
    const links = page.locator('[data-testid=start-state] .vz-links a')
    const n = await links.count()
    check(`${label}: offers queries to begin with`, n >= 3, `${n}`)
    if (!n) return
    await links.first().click()
    await page.waitForSelector('[data-testid=chart] svg.vz-plot', { timeout: 30_000 })
    check(`${label}: and the first draws the recorded data`, (await count(page, '[data-testid=chart] tbody tr[data-key]')) === 4)
  })
  await view('explore', `/explore?q=${q('sum by (service) (rate(http_requests_total[5m]))')}`, explored, async (page, label) => {
    check(`${label}: draws a line for each service`, (await count(page, '[data-testid=chart] tbody tr[data-key]')) === 4)
    check(`${label}: offers no range longer than the recording, and nothing later`, (await count(page, '[data-testid=preset-7d]')) === 0 && (await count(page, '[data-testid=preset-24h]')) === 1 && (await page.isDisabled('[data-testid=later]')) && !(await page.isDisabled('[data-testid=earlier]')))
    check(`${label}: its result is "as recorded"`, /as recorded/.test(await text(page, '[data-testid=chart-meta], [data-testid=result-meta]')))
  })
  await view('explore, the longest range', `/explore?q=${q('sum(rate(http_requests_total{status=~"5.."}[5m]))')}&from=now-24h&to=now`, explored, async (page, label) => {
    check(`${label}: is inside the recording`, (await count(page, '[data-testid=time-held]')) === 0, await text(page, '[data-testid=time-range]'))
  })
  await view('explore, before the recording', `/explore?q=up&from=${T - 40 * 86_400_000}&to=${T - 30 * 86_400_000}`, explored, async (page, label) => {
    check(`${label}: says where the recording starts`, /This range is before the recording, which starts/.test(await text(page, '[data-testid=empty-state]')), await text(page, '[data-testid=empty-state]'))
  })
  await view('explore, a query that is wrong', `/explore?q=${q('sum(')}`, explored, async (page, label) => {
    check(`${label}: says what is wrong with it`, /Change the query/.test(await text(page, '[data-testid=error-state]')), await text(page, '[data-testid=error-state]'))
  }, { refused: [/^400 \/api\/v1\/query_range$/] })

  await view('a monitor it does not hold', '/monitors?id=mon_0000000000000000', listed('[data-testid=monitor-refused]'), async (page, label) => {
    await page.waitForFunction(() => /has five/.test(document.querySelector('[data-testid=monitor-refused-text]')?.textContent ?? ''), null, { timeout: 10_000 }).catch(() => {})
    check(`${label}: says so, and the way back`, /^Not in this recording This recording has five monitors; this link names another\. See every monitor$/.test(await text(page, '[data-testid=monitor-refused]')), await text(page, '[data-testid=monitor-refused]'))
  }, { refused: [/^404 \/api\/v1\/monitors\/mon_0+$/] })
  await view('a dashboard it does not hold', '/dashboards?id=not_there', listed('[data-testid=dashboard-refused]'), async (page, label) => {
    await page.waitForFunction(() => /has five/.test(document.querySelector('[data-testid=dashboard-refused-text]')?.textContent ?? ''), null, { timeout: 10_000 }).catch(() => {})
    check(`${label}: says so, and the way back`, /^Not in this recording This recording has five dashboards; this link names another\. See every dashboard$/.test(await text(page, '[data-testid=dashboard-refused]')), await text(page, '[data-testid=dashboard-refused]'))
  }, { refused: [/^404 \/api\/v1\/control\/dashboards\/not_there$/] })

  await view('explore, a day without its year', `/explore?q=up&from=${Date.UTC(T.getUTCFullYear(), 0, 2)}&to=${Date.UTC(T.getUTCFullYear(), 0, 3)}`, explored, async (page, label) => {
    const said = await text(page, '[data-testid=time-range]')
    check(`${label}: is said with it`, said.includes(`2 Jan ${T.getUTCFullYear()}`) && (await page.inputValue('[data-testid=time-from]')) === `2 Jan ${T.getUTCFullYear()} 00:00`, said)
  }, { screens: [[1440, 'light'], [400, 'light']] })

  // The limit of one address. The refusal is made here, with a wait of six seconds, and ends when the first wait is over; the Worker's own waits a minute.
  const overLimit = () => {
    let first = 0
    return (route) => {
      first ||= Date.now()
      if (Date.now() - first > 5500) return route.continue()
      return route.fulfill({ status: 429, headers: { 'Content-Type': 'application/json', 'Retry-After': '6' }, body: JSON.stringify({ status: 'error', errorType: 'rate_limited', error: 'Too many queries from this address: the demo answers 120 a minute to each.' }) })
    }
  }
  const LIMIT = /Too many queries from this address: the demo answers 120 a minute to each\..* asked again (in \d+ s|now|in about \d+ seconds)\./i
  // What a wait does to the page while nobody touches it: every text its status region has had, every second shown, and what moved.
  const watch = (page, sel) =>
    page.evaluate((sel) => {
      const w = (window.__wait = { said: [], left: [], shift: 0, top: document.querySelector(sel)?.getBoundingClientRect().top + scrollY })
      const look = () => {
        for (const [list, id] of [[w.said, 'query-limited-words'], [w.left, 'query-limited-left']]) {
          const t = document.querySelector(`[data-testid=${id}]`)?.textContent
          if (t && !list.includes(t)) list.push(t)
        }
      }
      look()
      new MutationObserver(look).observe(document.body, { subtree: true, childList: true, characterData: true })
      new PerformanceObserver((l) => l.getEntries().forEach((e) => (w.shift += e.value))).observe({ type: 'layout-shift' })
    }, sel)
  const waited = (page, sel) => page.evaluate((sel) => ({ ...window.__wait, moved: document.querySelector(sel)?.getBoundingClientRect().top + scrollY - window.__wait.top }), sel)
  const steady = (label, w) => {
    check(`${label}: what is announced stays as it is while the seconds run`, w.said.length === 1 && w.left.length >= 3, JSON.stringify([w.said, w.left]))
    check(`${label}: and nothing on the page moves when the answer comes`, Math.abs(w.moved) <= 1 && w.shift < 0.0001, JSON.stringify([w.moved, w.shift]))
  }
  const LIMITED = { refused: [/^429 /], screens: [[1440, 'light'], [400, 'dark']] }
  const firing = monitors.find((m) => m.state === 'firing')
  await view('a monitor over the limit', `/monitors?id=${firing.id}`, listed('[data-testid=query-limited]'), async (page, label) => {
    const said = await text(page, '[data-testid=monitor-chart]')
    check(`${label}: says what the limit is, and when it asks again`, LIMIT.test(said) && !/ruler/.test(said), said)
    await page.click('[data-testid=chart-text] summary')
    check(`${label}: so does the chart as text`, /Not answered yet: the query is asked again by itself/.test(await text(page, '[data-testid=chart-text]')), await text(page, '[data-testid=chart-text]'))
    await page.click('[data-testid=chart-text] summary')
    // The press itself may move the page; what moves from here on moves by itself.
    await page.waitForTimeout(700)
    await watch(page, '[data-testid=monitor-alerts]')
    await monitorDrawn(page).catch(() => {})
    await page.waitForTimeout(300)
    steady(label, await waited(page, '[data-testid=monitor-alerts]'))
    check(`${label}: and draws the chart by itself`, (await page.getAttribute('[data-testid=monitor-chart]', 'data-state')) === 'drawn' && (await count(page, '[data-testid=query-limited]')) === 0)
  }, { ...LIMITED, fresh: () => ({ route: overLimit() }) })
  await view('explore over the limit', `/explore?q=${q('sum(up)')}`, listed('[data-testid=query-limited]'), async (page, label) => {
    check(`${label}: says what the limit is, and when it asks again`, LIMIT.test(await text(page, '[data-testid=result]')) && (await count(page, '[data-testid=error-state]')) === 0, await text(page, '[data-testid=result]'))
    await page.click('[data-testid=view-text]')
    check(`${label}: so does the result as text`, LIMIT.test(await text(page, '[data-testid=result]')), await text(page, '[data-testid=result]'))
    await page.click('[data-testid=view-chart]')
    await page.waitForTimeout(700)
    await watch(page, '[data-testid=result]')
    await page.waitForSelector('[data-testid=chart] svg.vz-plot', { timeout: 30_000 }).catch(() => {})
    await page.waitForTimeout(300)
    steady(label, await waited(page, '[data-testid=result]'))
    check(`${label}: and draws the result by itself`, (await count(page, '[data-testid=chart] svg.vz-plot')) === 1 && (await count(page, '[data-testid=query-limited]')) === 0)
  }, { ...LIMITED, fresh: () => ({ route: overLimit() }) })
  await view('a dashboard over the limit', '/dashboards?id=service_drilldown', listed('[data-testid=limited-line]'), async (page, label) => {
    await page.click('[data-testid=form-text]')
    const said = await text(page)
    check(`${label}: says so once, and its text form that the panels are asked again`, LIMIT.test(said) && /Not answered yet: it is asked again/.test(said) && !/could not/.test(said), said.slice(0, 600))
    check(`${label}: so does its variable`, /other values are asked for again/.test(await text(page, '[data-testid=variable-service]')), await text(page, '[data-testid=variable-service]'))
    await page.waitForFunction(() => !document.querySelector('[data-testid=limited-line]') && /all answered/.test(document.querySelector('[data-testid=load-summary]')?.textContent ?? ''), null, { timeout: 30_000 }).catch(() => {})
    check(`${label}: and is whole by itself`, /all answered/.test(await text(page, '[data-testid=load-summary]')) && (await count(page, '[data-testid=variable-service] option')) === 5, await text(page, '[data-testid=load-summary]'))
  }, { ...LIMITED, fresh: () => ({ route: overLimit() }) })

  if (wants('an unknown address')) {
    for (const [width, theme] of SCREENS) {
      const name = `an unknown address (${width}, ${theme})`
      const v = await open('/login', (page) => page.waitForSelector('h1'), { width, theme, queries: 0 })
      const link = await v.page.evaluate(() => ({ height: document.querySelector('a').getBoundingClientRect().height, sideways: document.documentElement.scrollWidth - document.documentElement.clientWidth }))
      check(`${name}: a page of the demo's, that fits`, (await text(v.page)) === 'Not in this recording This demo has no page at this address. Open the demo' && link.sideways <= 0 && (width > 600 || link.height >= 44), `${await text(v.page)} ${JSON.stringify(link)}`)
      if (width === 1440) await axe(v.page, name, check)
      await v.page.click('a')
      await v.page.waitForSelector('nav.vz-nav')
      check(`${name}: leads to the demo`, new URL(v.page.url()).pathname === '/dashboards', v.page.url())
      await v.close()
    }
  }

  await view('help', '/help', nav, async (page, label) => {
    check(`${label}: begins with this demo, and has no API keys`, (await page.evaluate(() => [...document.querySelectorAll('h2')].map((h) => h.textContent.trim()).join())).startsWith('This demo,Documentation,Explore,Dashboards,Monitors') && (await count(page, 'text=API keys')) === 0)
    const docs = await fetch(`${base}/docs/mcp`, { redirect: 'manual' })
    check(`${label}: its documentation is viz's own`, docs.status === 302 && docs.headers.get('location') === `${vars.DOCS_ORIGIN}/docs/mcp`, docs.headers.get('location'))
  })
  await view('settings', '/settings', nav, async (page, label) => {
    const said = await text(page, '[data-testid=settings-key]')
    check(`${label}: whose data, no key, and from when until when`, /^Access Tenant demo Key none \(a recording, read-only\) Recorded .* Shown until /.test(said), said)
    check(`${label}: no keys and nothing to sign out of`, (await count(page, '[data-testid=settings-keys], [data-testid=sign-out]')) === 0)
  })

  await view('commands', '/monitors', listed('[data-testid=monitor-row]'), async (page, label) => {
    await page.keyboard.press('Control+k')
    await page.waitForSelector('dialog.palette[open]')
    const said = await text(page, 'dialog.palette')
    check(`${label}: nothing that signs out, refreshes or acts`, !/sign out|refresh|again|acknowledge|silence (it|this|for)/i.test(said), said.slice(0, 300))
  }, { screens: [[1440, 'light']] })

  if (wants('a tab that held a key')) {
    const v = await open('/monitors', listed('[data-testid=monitor-row]'), { before: () => { sessionStorage.setItem('viz.key', 'viz_0000000000000000_aKeyOfAnotherDeployment'); sessionStorage.setItem('viz.identity', '{"tenant":"another","scopes":["admin"]}') } })
    check('a tab that held a key: it is forgotten and sent nowhere, and the page is the recording\'s', v.seen.keyed.length === 0 && (await v.page.evaluate(() => sessionStorage.getItem('viz.key') === null && sessionStorage.getItem('viz.identity') === null)) && (await text(v.page, '[data-testid=tenant]')) === 'demo')
    await v.close()
  }

  if (wants('from page to page')) {
    // The way a visitor goes: the landing page, its note's first link, the firing monitor, its runbook, a panel's query in Explore.
    // Everything in one tab, and Back leads back.
    const v = await open('/', panels)
    const at = () => new URL(v.page.url()).pathname + new URL(v.page.url()).search
    await v.page.click('[data-panel=about] .vz-links a')
    await v.page.waitForSelector('[data-testid=monitor-row]')
    check('from page to page: a link of the note opens in the tab, without loading the app again', at() === '/monitors' && (await v.page.evaluate(() => performance.getEntriesByType('navigation').length === 1 && performance.getEntriesByType('navigation')[0].name.endsWith('/'))), at())
    await v.page.goBack()
    await v.page.waitForSelector('[data-panel=about]')
    check('from page to page: Back leads back to the overview', at() === '/dashboards?id=shop_overview', at())
    await v.page.goForward()
    await v.page.click('[data-testid=monitor-row][data-state=firing] a')
    await monitorDrawn(v.page)
    const runbook = await v.page.getAttribute('[data-testid=runbook]', 'href').catch(() => null)
    check('from page to page: a firing monitor leads to a runbook the recording holds', runbook !== null && dashboards.some((d) => new URL(runbook, base).search === `?id=${d.id}`), runbook ?? 'none')
    await room(25)
    // A monitor's runbook is the public address: only there is it this app's own. Another copy opens it in a new tab.
    const own = runbook?.startsWith('/')
    check('from page to page: it opens in the tab where the address is the demo\'s own', own === (new URL(base).origin === 'https://demo.viz.bitcru.sh'), runbook ?? 'none')
    if (own) await v.page.click('[data-testid=runbook]')
    else await v.page.goto(base + new URL(runbook).pathname + new URL(runbook).search)
    await panels(v.page)
    check('from page to page: one tab, all the way', v.page.context().pages().length === 1)
    await v.page.locator('[data-testid=open-in-explore]').first().click()
    await explored(v.page)
    check('from page to page: a panel\'s query opens in Explore, drawn', new URL(v.page.url()).pathname === '/explore' && (await count(v.page, '[data-testid=chart] svg.vz-plot')) === 1, new URL(v.page.url()).pathname)
    check('from page to page: nothing failed on the way', v.seen.refused.length === 0 && v.seen.errors.length === 0, [...v.seen.refused, ...v.seen.errors].join(' | '))
    await v.close()
  }
} finally {
  await browser.close()
}
console.log(`${results.length - failed()} of ${results.length} pass`)
process.exit(failed() ? 1 : 0)
