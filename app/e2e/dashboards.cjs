/* eslint-disable */
// End-to-end checks of the dashboards views (read-only): the list at /dashboards and one
// dashboard at /dashboards?id=<id>, on the mock. Needs `npm run build`. Starts the mock and
// `vite preview` itself (ports VIZ_E2E_APP_PORT, VIZ_E2E_MOCK_PORT), and a second mock that
// requires a key (mock port + 10: a key with `read` only, one with `read` and `dashboards:read`,
// one with `write` only) with its own preview (app port + 20), and stops them.
//
//   node e2e/dashboards.cjs
//   VIZ_ONLY=list,states node e2e/dashboards.cjs    only the named sections (jump: D-B3, review round 4; found, again,
//                                                   offline: D122)
//
// Each check is named for what a person would see. The safety properties (README, "Mutants of
// the dashboards change") are marked [key], [six], [superseded], [isolated], [kind], [again], [offline].
const lib = require('./lib.cjs')
const { APP, MOCK, T0, T1, makeChecker, axe, hitAreas, overflow, tokenRgb, dated } = lib
const { check, skip, failed, results } = makeChecker()
const only = (process.env.VIZ_ONLY || '').split(',').filter(Boolean)
const want = (name) => only.length === 0 || only.includes(name)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const KEYED_MOCK_PORT = lib.MOCK_PORT + 10
const KEYED_APP_PORT = lib.APP_PORT + 20
const KEYED = `http://127.0.0.1:${KEYED_APP_PORT}`
const KEYED_MOCK = `http://127.0.0.1:${KEYED_MOCK_PORT}`
const READ = 'viz_e2eReadKey0000000_readOnlySecret'
const DASH = 'viz_e2eDashKey0000000_dashSecretValue'
const WRITE = 'viz_e2eWriteKey000000_writeOnly'

const RANGE = `&from=${T0}&to=${T1}`
const dash = (id, extra = '', base = APP) => `${base}/dashboards?id=${id}${RANGE}${extra}`
const text = (page, sel) => page.evaluate((s) => document.querySelector(s)?.textContent?.replace(/\s+/g, ' ').trim() ?? null, sel)
/** Every panel has its answer, its error or its stop: nothing waits. */
const settled = async (page, n) => {
  // Charts off screen are drawn when the page is idle (D-B2): settled is when none is still waiting to be drawn.
  await page.waitForFunction((n) => document.querySelectorAll('[data-testid=panel]').length >= n && !document.querySelector('[data-testid=panel][data-state=waiting], [data-testid=panel][data-state=idle], [data-testid=panel-deferred]'), n, { timeout: 30000 })
  await page.evaluate(() => document.fonts.ready)
}
const panels = (page) =>
  page.evaluate(() =>
    [...document.querySelectorAll('[data-testid=panel]')].map((p) => ({
      id: p.dataset.panel,
      kind: p.dataset.kind,
      state: p.dataset.state,
      title: p.querySelector('.vz-panel-title').textContent,
      lines: p.querySelectorAll('svg.vz-plot .vz-line').length,
      plots: p.querySelectorAll('svg.vz-plot').length,
      stats: p.querySelectorAll('.vz-stat-value').length,
      tables: p.querySelectorAll('[data-testid=panel-table] table').length,
      notDrawn: p.querySelector('[data-testid=panel-not-drawn]')?.textContent.replace(/\s+/g, ' ') ?? '',
      error: p.querySelector('[data-testid=panel-error]')?.textContent.replace(/\s+/g, ' ') ?? '',
      empty: p.querySelector('[data-testid=panel-empty]')?.textContent.replace(/\s+/g, ' ') ?? '',
      meta: p.querySelector('[data-testid=panel-meta]')?.textContent.replace(/\s+/g, ' ').trim() ?? null,
      stale: !!p.querySelector('[data-testid=panel-stale]'),
      links: [...p.querySelectorAll('[data-testid=open-in-explore]')].map((a) => a.getAttribute('href')),
      top: Math.round(p.getBoundingClientRect().top + scrollY),
      width: Math.round(p.getBoundingClientRect().width),
    })),
  )
/** Watches the page's API requests: how many are in flight at once, which were aborted, what was sent. */
function watch(page) {
  const w = { inFlight: 0, peak: 0, sent: [], aborted: [], finished: [], open: new Set() }
  const api = (r) => new URL(r.url()).pathname.startsWith('/api/')
  page.on('request', (r) => {
    if (!api(r)) return
    w.open.add(r)
    w.inFlight = w.open.size
    w.peak = Math.max(w.peak, w.open.size)
    w.sent.push({ url: r.url(), method: r.method(), body: r.postData() || '', auth: r.headers().authorization || '', at: Date.now() })
  })
  page.on('requestfinished', (r) => { if (api(r)) { w.open.delete(r); w.inFlight = w.open.size; w.finished.push({ url: r.url(), body: r.postData() || '', at: Date.now() }) } })
  page.on('requestfailed', (r) => { if (api(r)) { w.open.delete(r); w.inFlight = w.open.size; w.aborted.push({ url: r.url(), body: r.postData() || '', why: r.failure()?.errorText ?? '', at: Date.now() }) } })
  return w
}
const queries = (list) => list.filter((r) => /\/api\/v1\/query(_range)?$/.test(new URL(r.url).pathname))
const mockDelay = (ms, base = MOCK) => fetch(`${base}/__mock/delay?ms=${ms}`).then((r) => r.arrayBuffer())

async function main() {
  const stops = [await lib.startServers()]
  stops.push(await lib.startMock(KEYED_MOCK_PORT, ['--require-token', READ, '--readless-token', WRITE, '--dashboards-token', DASH]))
  stops.push(await lib.startPreview(KEYED_APP_PORT, KEYED_MOCK))
  const browser = await lib.launch()
  const newPage = async (options = {}) => {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light', ...options })
    const page = await ctx.newPage()
    const errors = []
    lib.onPageError(page, (e) => errors.push(String(e)))
    return { ctx, page, errors }
  }
  const phone = { viewport: { width: 400, height: 800 }, hasTouch: true, isMobile: true }

  try {
    // ------------------------------------------------ the list
    if (want('list')) {
      const { ctx, page, errors } = await newPage()
      const w = watch(page)
      await page.goto(`${APP}/explore`)
      await page.waitForSelector('nav.vz-nav')
      const nav = await page.evaluate(() => [...document.querySelectorAll('nav.vz-nav a')].map((a) => a.textContent))
      check('the navigation has Dashboards, between Explore and Monitors', nav.join(',') === 'Explore,Dashboards,Monitors,Help,Settings', nav.join(','))
      await page.keyboard.press('Control+k')
      await page.waitForSelector('dialog.palette[open]')
      await page.keyboard.type('dashboards')
      await page.keyboard.press('Enter')
      await page.waitForSelector('[data-testid=dashboard-row]')
      check('the command palette\'s "Go to Dashboards" opens the list at /dashboards', new URL(page.url()).pathname === '/dashboards' && new URL(page.url()).search === '', page.url())
      const rows = await page.evaluate(() => [...document.querySelectorAll('[data-testid=dashboard-row]')].map((tr) => [...tr.querySelectorAll('td')].map((td) => td.textContent.replace(/\s+/g, ' ').trim())))
      check('the list shows every dashboard by name, with its intent, tags, owner and who changed it last and when', rows.length === 4 && rows.map((r) => r[0]).join('|') === 'Checkout path|Pod capacity|Service: rate, errors, duration|Services overview' && rows[1][1].startsWith('Capacity review.') && rows[1][2] === 'capacity, platform' && rows[1][3] === 'platform' && rows[1][4] === dated('2 Nov 08:01 by Lee'), JSON.stringify(rows.map((r) => [r[0], r[2], r[3], r[4]])))
      check('a dashboard nobody owns says so, and a change by an agent says it was an agent', rows[0][3] === 'nobody' && rows[2][4] === dated('18 Nov 13:20 by incident-agent (agent)'), `${rows[0][3]} / ${rows[2][4]}`)
      const intents = await page.evaluate((muted) => [...document.querySelectorAll('[data-testid=row-intent]')].map((td) => { const a = td.querySelector('.vz-agent'); return { text: td.textContent.replace(/\s+/g, ' ').trim(), rule: a ? getComputedStyle(a).borderLeftColor === muted && parseFloat(getComputedStyle(a).borderLeftWidth) >= 2 : false } }), tokenRgb('ink-muted', 'light'))
      check('[agent] the intent an agent wrote is marked in its cell where it is read: the agent\'s rule, "Agent:", "Not verified"; a person\'s is not', intents[2].rule && intents[2].text.startsWith('Agent: One service at a time.') && intents[2].text.endsWith('Not verified.') && [0, 1, 3].every((i) => !intents[i].rule && !intents[i].text.startsWith('Agent')), JSON.stringify(intents))
      check('the head says how many dashboards and the caption in what order (the count once: second spacing review, N4), and the rows are in that order', (await text(page, '[data-testid=list-caption]')) === 'By name.' && /^4 dashboards\.\s*Updated (just now|\d+ s ago)\.$/.test(await text(page, '[data-testid=dashboards-sub]')), `${await text(page, '[data-testid=list-caption]')} | ${await text(page, '[data-testid=dashboards-sub]')}`)
      check('the nav marks Dashboards as the current section; the page is titled', (await page.evaluate(() => document.querySelector('nav.vz-nav a[aria-current=page]')?.textContent)) === 'Dashboards' && (await page.title()) === 'Dashboards · viz')
      const listReq = w.sent.filter((r) => r.url.includes('/api/v1/control/dashboards'))
      check('the list is asked of control\'s GET /api/v1/control/dashboards', listReq.length >= 1 && listReq.every((r) => r.method === 'GET'), listReq.map((r) => new URL(r.url).pathname + new URL(r.url).search).join(' '))
      const blues = await page.evaluate((blue) => [...document.querySelectorAll('main *')].filter((el) => getComputedStyle(el).backgroundColor === blue).length, tokenRgb('blue', 'light'))
      check('the list has no blue button: nothing here is the view\'s one action (read-only)', blues === 0)
      await axe(page, 'dashboards list', check)

      // search
      w.sent.length = 0
      await page.fill('[data-testid=dashboards-search]', 'capacity')
      await page.waitForFunction(() => document.querySelectorAll('[data-testid=dashboard-row]').length === 1)
      check('typing in Search asks the API (q=…) and shows what matched, with the count of all', (await text(page, '[data-testid=list-caption]')) === '1 of 4 dashboards match, by name.' && w.sent.some((r) => /dashboards\?q=capacity&limit=200$/.test(r.url)) && new URL(page.url()).searchParams.get('q') === 'capacity', `${await text(page, '[data-testid=list-caption]')} ${page.url()}`)
      check('[d9] the search field has no placeholder that reads like a typed value', (await page.getAttribute('[data-testid=dashboards-search]', 'placeholder')) === null)
      check('the search field keeps the focus while the list changes', (await page.evaluate(() => document.activeElement?.getAttribute('data-testid'))) === 'dashboards-search')
      await page.fill('[data-testid=dashboards-search]', 'zzz-nothing')
      await page.waitForSelector('[data-testid=list-empty]')
      const emptyText = await text(page, '[data-testid=list-empty]')
      check('a search that matches nothing says what was asked, the head still says how many dashboards there are, and it is not an error', emptyText.startsWith('No dashboard matched') && emptyText.includes('zzz-nothing') && !emptyText.includes('in all') && /^4 dashboards\./.test(await text(page, '[data-testid=dashboards-sub]')) && !(await page.$('[data-testid=list-empty] .vz-mark')), emptyText)
      await page.click('[data-testid=list-clear]')
      await page.waitForFunction(() => document.querySelectorAll('[data-testid=dashboard-row]').length === 4)
      check('"Show every dashboard" clears the search, the address and the field, and focus goes to the field', (await page.inputValue('[data-testid=dashboards-search]')) === '' && new URL(page.url()).search === '' && (await page.evaluate(() => document.activeElement?.getAttribute('data-testid'))) === 'dashboards-search', page.url())
      // tag
      const tags = await page.evaluate(() => [...document.querySelectorAll('[data-testid=dashboards-tag] option')].map((o) => o.textContent))
      await page.selectOption('[data-testid=dashboards-tag]', 'on-call')
      await page.waitForFunction(() => document.querySelectorAll('[data-testid=dashboard-row]').length === 3)
      check('the Tag filter offers the tags of every dashboard and keeps the dashboards that carry the chosen one', tags.join(',') === 'Any tag,capacity,checkout,on-call,platform,red,services' && new URL(page.url()).searchParams.get('tag') === 'on-call' && (await text(page, '[data-testid=list-caption]')) === '3 of 4 dashboards match, by name.', `${tags.join(',')} ${await text(page, '[data-testid=list-caption]')}`)
      // a deep link to a filtered list
      await page.goto(`${APP}/dashboards?q=checkout&tag=on-call`)
      await page.waitForSelector('[data-testid=dashboard-row]')
      check('a link to a filtered list opens it filtered, the field and the select showing the filter', (await page.inputValue('[data-testid=dashboards-search]')) === 'checkout' && (await page.inputValue('[data-testid=dashboards-tag]')) === 'on-call' && (await page.$$('[data-testid=dashboard-row]')).length >= 1)
      check('no script error on the list', errors.length === 0, errors.join(' | '))
      await ctx.close()
    }

    // ------------------------------------------------ the list's states
    if (want('states')) {
      const { ctx, page } = await newPage()
      // waiting: nothing for 400 ms, then what is being waited for and for how long; never a skeleton or a spinner
      await page.route('**/api/v1/control/dashboards*', async (route) => { await sleep(1300); await route.continue() })
      await page.goto(`${APP}/dashboards`)
      await page.waitForSelector('[data-testid=dashboards-list]')
      const early = await page.evaluate(() => ({ progress: !!document.querySelector('[data-testid=list-progress]'), rows: document.querySelectorAll('[data-testid=dashboard-row]').length, busy: document.querySelector('[data-testid=dashboards-region]').getAttribute('aria-busy') }))
      await page.waitForSelector('[data-testid=list-progress]', { timeout: 3000 })
      const waitingText = await text(page, '[data-testid=list-progress]')
      const decorative = await page.evaluate(() => document.querySelectorAll('[class*=skeleton], [class*=spinner], [class*=shimmer], .vz-progress-bar').length)
      check('while the list is asked for: nothing but a busy region before 400 ms, then a line that says what is waited for and for how long', early.progress === false && early.rows === 0 && early.busy === 'true' && /^Loading dashboards\.\s?\d\.\d s$/.test(waitingText), `${JSON.stringify(early)} "${waitingText}"`)
      check('no skeleton, spinner or progress bar is drawn for work that is not measured', decorative === 0)
      await page.waitForSelector('[data-testid=dashboard-row]')
      await sleep(400)
      check('the waiting line goes when the list arrives', !(await page.$('[data-testid=list-progress]')))
      await page.unroute('**/api/v1/control/dashboards*')

      // error: the API fails; Try again recovers
      let fail = true
      await page.route('**/api/v1/control/dashboards*', async (route) => {
        if (!fail) return route.continue()
        await route.fulfill({ status: 500, contentType: 'application/problem+json', body: JSON.stringify({ type: 'https://vis.bitcru.sh/problems/internal', title: 'Internal error', status: 500, code: 'internal', detail: 'Something went wrong on our side. Nothing was changed.', fix: 'Retry. If it keeps failing, report the time of the request.' }) })
      })
      await page.goto(`${APP}/dashboards`)
      await page.waitForSelector('[data-testid=list-error]')
      const err = await text(page, '[data-testid=list-error]')
      check('[d5] the error says "Nothing was changed" once: the API says it, the app does not say it again', err.split('Nothing was changed').length === 2, err)
      check('when the API fails, the list\'s place says so, with what to do, and then the API\'s status and own words', err.startsWith('The dashboards did not load') && err.includes('Try again. If it keeps failing, tell your viz administrator the time.') && err.includes('internal, HTTP 500: Something went wrong on our side. Nothing was changed.') && !!(await page.$('[data-testid=list-error] .vz-mark[data-state=critical]')) && !(await page.$('[data-testid=dashboard-row]')), err)
      check('the shell stays: navigation and title are there under an error', (await text(page, 'h1')) === 'Dashboards' && !!(await page.$('nav.vz-nav')))
      fail = false
      await page.click('[data-testid=list-error] [data-testid=try-again]')
      await page.waitForSelector('[data-testid=dashboard-row]')
      check('"Try again" asks again and the list comes back', (await page.$$('[data-testid=dashboard-row]')).length === 4 && !(await page.$('[data-testid=list-error]')))
      await page.unroute('**/api/v1/control/dashboards*')

      // first run: a tenant with no dashboards
      await page.route('**/api/v1/control/dashboards*', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ items: [], total: 0, next: null }) }))
      await page.goto(`${APP}/dashboards`)
      await page.waitForSelector('[data-testid=list-first-run]')
      const first = await text(page, '[data-testid=list-first-run]')
      check('[d6] the first run is sentences, not a numbered list of one step', !(await page.$('[data-testid=list-first-run] ol')))
      check('a tenant with no dashboards sees what a dashboard is and how one is made, truthfully (this app cannot make one), and no search', first.startsWith('No dashboards yet') && first.includes('cannot make one yet') && first.includes('POST /api/v1/control/dashboards') && !(await page.$('[data-testid=dashboards-search]')) && !(await page.$('[data-testid=list-empty]')), first)
      await axe(page, 'dashboards, first run', check)
      await page.unroute('**/api/v1/control/dashboards*')

      // partial: more dashboards than one answer holds
      await page.route('**/api/v1/control/dashboards*', async (route) => {
        const res = await route.fetch()
        const body = await res.json()
        await route.fulfill({ response: res, body: JSON.stringify({ ...body, total: 431, next: 'abc' }) })
      })
      await page.goto(`${APP}/dashboards`)
      await page.waitForSelector('[data-testid=dashboard-row]')
      const partial = await text(page, '[data-testid=list-caption]')
      const order = await page.evaluate(() => [...document.querySelectorAll('[data-testid=dashboard-row] td[data-key]')].map((td) => td.textContent))
      check('a list that is not whole says how many of how many, in the order the API gave them, and how to narrow it', partial === '4 of 431 dashboards, the first by id. Search to narrow the list.' && order.join('|') === 'Checkout path|Pod capacity|Service: rate, errors, duration|Services overview', `${partial} ${order.join('|')}`)
      await ctx.close()

      // no permission: a key that reads metrics and not dashboards
      const keyed = await lib.contextWithKey(browser, READ)
      const kp = await keyed.newPage()
      await kp.goto(`${KEYED}/dashboards`)
      await kp.waitForSelector('[data-testid=list-error][data-kind=scope]')
      const refused = await text(kp, '[data-testid=list-error]')
      check('a key without dashboards:read sees why: the scope it needs, the scopes the key has, the way to another key, and last the API\'s refusal', /^Your key cannot read dashboards\s?Sign in with a key that has the dashboards:read scope\. Your key has read\.\s?Sign in/.test(refused) && refused.includes('HTTP 403') && refused.includes('This needs one of the scopes: admin, dashboards:read, dashboards:write, dashboards:apply.') && !(await kp.$('[data-testid=dashboard-row]')) && !(await kp.$('[data-testid=dashboards-search]')), refused)
      await kp.goto(dash('service_red', '', KEYED))
      await kp.waitForSelector('[data-testid=dashboard-error][data-kind=scope]')
      check('the same key on a dashboard\'s own address is told the same, and no panel is asked for', (await text(kp, '[data-testid=dashboard-error]')).startsWith('Your key cannot read dashboards') && !(await kp.$('[data-testid=panel]')))
      await kp.goto(`${KEYED}/explore?q=up&from=${T0}&to=${T1}`)
      await kp.waitForSelector('[data-testid=chart] svg.vz-plot .vz-line', { state: 'attached' })
      check('Explore still works with that key', true)
      await kp.goto(`${KEYED}/dashboards`)
      await kp.waitForSelector('[data-testid=failure-sign-in]')
      await axe(kp, 'dashboards, no permission', check)
      await kp.click('[data-testid=failure-sign-in]')
      await kp.waitForSelector('[data-testid=sign-in]')
      check('"Sign in" there forgets the key and shows the sign-in form at this address', (await kp.evaluate(() => sessionStorage.getItem('viz.key'))) === null && new URL(kp.url()).pathname === '/dashboards')
      await keyed.close()
    }

    // ------------------------------------------------ D-M4: the colour map is given in page order, whatever order the answers come in
    if (want('order')) {
      // Each load in a fresh tab (its own session storage). In the second, "CPU by pod"'s answer is held 2.5 s, so "Memory by pod",
      // after it on the page and of the same pods, answers first (the fifth review's step).
      const colours = async (late) => {
        const { ctx, page } = await newPage()
        await page.addInitScript(() => {
          window.__answeredOrder = []
          new MutationObserver((records) => {
            for (const r of records) {
              const p = r.target
              if (r.attributeName === 'data-state' && p.dataset?.testid === 'panel' && p.dataset.state === 'answered' && !window.__answeredOrder.includes(p.dataset.panel)) window.__answeredOrder.push(p.dataset.panel)
            }
          }).observe(document, { subtree: true, attributes: true, attributeFilter: ['data-state'] })
        })
        if (late)
          await page.route('**/api/v1/query_range', async (route) => {
            if (new URLSearchParams(route.request().postData() || '').get('query') === late) await new Promise((r) => setTimeout(r, 2500))
            await route.continue()
          })
        await page.goto(dash('services_overview'))
        await settled(page, 12)
        await page.waitForTimeout(300)
        const out = await page.evaluate(() => ({
          order: window.__answeredOrder,
          slots: Object.fromEntries([...document.querySelectorAll('[data-testid=panel][data-kind=timeseries]')].map((p) => [p.dataset.panel, Object.fromEntries([...p.querySelectorAll('tbody tr[data-key]')].map((tr) => [tr.dataset.key, tr.querySelector('.vz-swatch')?.dataset.series ?? '']))])),
        }))
        await ctx.close()
        return out
      }
      const normal = await colours(null)
      const reversed = await colours('pod_cpu_usage_cores')
      const swapped = reversed.order.indexOf('memory') >= 0 && reversed.order.indexOf('memory') < reversed.order.indexOf('cpu')
      check('[D-M4] the same series have the same colours in every panel whichever order the answers come in ("CPU by pod" held 2.5 s, so "Memory by pod" below it answers first)', swapped && Object.keys(normal.slots).length === 6 && JSON.stringify(normal.slots) === JSON.stringify(reversed.slots), JSON.stringify({ order: reversed.order, differ: Object.keys(normal.slots).filter((k) => JSON.stringify(normal.slots[k]) !== JSON.stringify(reversed.slots[k])) }))
    }

    // ------------------------------------------------ D-B3: a chart that comes into view is drawn in the frame that shows it
    if (want('jump')) {
      // A narrow window, so that the lowest chart is further than "near" (three screens) and waits; the moment it is answered the page
      // jumps to it, and an animation-frame callback (it runs after the frame's scroll steps, before its paint) reads whether it is drawn.
      // A window 200 px tall: "near" is ten screens (2,000 px), and the lowest chart lies beyond it.
      const { ctx, page } = await newPage({ viewport: { width: 400, height: 200 } })
      await page.addInitScript(() => {
        // Armed on the second load only: the first draws every chart once, so that each reserves the height it draws.
        if (sessionStorage.getItem('viz.e2e.jump') !== '1') return
        window.__answered = []
        new MutationObserver((records) => {
          for (const r of records) {
            const p = r.target
            if (r.attributeName !== 'data-state' || p.dataset?.testid !== 'panel' || p.dataset.kind !== 'timeseries' || p.dataset.state !== 'answered' || window.__jumped) continue
            const box = p.getBoundingClientRect()
            window.__answered.push({ id: p.dataset.panel, near: box.top < 11 * innerHeight && box.bottom > -10 * innerHeight, drawn: !!p.querySelector('svg.vz-plot, [data-testid=panel-empty]'), h: Math.round(box.height) })
          }
        }).observe(document, { subtree: true, attributes: true, attributeFilter: ['data-state'] })
        window.__jump = null
        // Until the jump's frame has been read, the page's idle callbacks are held: an idle period between the jump and its frame
        // would otherwise draw the chart (drawSoon's idle path) and hide whether the frame's scroll steps do (round-4 mutant d1).
        // WebKit has no idle callbacks: the page uses a timer there, which is not held.
        const ric = window.requestIdleCallback?.bind(window)
        const held = []
        if (ric) window.requestIdleCallback = (cb, o) => {
          if (window.__jump == null) { held.push(cb); return 0 }
          return ric(cb, o)
        }
        const release = () => { if (window.__jump == null) return requestAnimationFrame(release); for (const cb of held.splice(0)) ric(cb) }
        requestAnimationFrame(release)
        document.addEventListener('DOMContentLoaded', () => new MutationObserver(() => {
          const charts = [...document.querySelectorAll('[data-testid=panel][data-kind=timeseries]')]
          const t = charts[charts.length - 1]
          if (!t || window.__jumped || t.dataset.state !== 'answered' || !location.search.includes('id=')) return
          window.__jumped = true
          const deferred = !!t.querySelector('[data-testid=panel-deferred]')
          t.scrollIntoView({ block: 'center' })
          requestAnimationFrame(() => { window.__jump = { panel: t.dataset.panel, deferred, inFrame: !!t.querySelector('svg.vz-plot') } })
        }).observe(document.documentElement, { subtree: true, attributes: true, attributeFilter: ['data-state'] }))
      })
      await page.goto(dash('services_overview'))
      await page.waitForFunction(() => document.querySelectorAll('[data-testid=panel][data-kind=timeseries] svg.vz-plot').length === 6, null, { timeout: 30000 })
      await page.evaluate(() => sessionStorage.setItem('viz.e2e.jump', '1'))
      await page.reload()
      await page.waitForFunction(() => window.__jump != null, null, { timeout: 30000 })
      const j = await page.evaluate(() => window.__jump)
      check('[D-B3] a chart answered while off screen and still waiting to be drawn is drawn in the frame a jump brings it into view (before that frame\'s animation callbacks)', j.deferred && j.inFrame, JSON.stringify(j))
      await page.waitForFunction(() => document.querySelectorAll('[data-testid=panel-deferred]').length === 0, null, { timeout: 30000 })
      const answered = await page.evaluate(() => window.__answered.map((a) => ({ ...a, after: Math.round(document.querySelector(`[data-testid=panel][data-panel=${a.id}]`).getBoundingClientRect().height) })))
      check('[speed] a chart further than ten screens from the window is not drawn in the task its answer arrives, and is drawn later in its reserved place, at the height it draws', answered.some((a) => !a.near) && answered.filter((a) => !a.near).every((a) => !a.drawn && Math.abs(a.after - a.h) <= 1) && answered.filter((a) => a.near).every((a) => a.drawn), JSON.stringify(answered))
      await ctx.close()
    }

    // ------------------------------------------------ one dashboard
    if (want('dashboard')) {
      const { ctx, page, errors } = await newPage()
      const w = watch(page)
      await page.goto(`${APP}/dashboards`)
      await page.waitForSelector('[data-testid=open-services_overview]')
      await page.click('[data-testid=open-services_overview]')
      await page.waitForSelector('[data-testid=dashboard-page]')
      check('a dashboard\'s address is /dashboards?id=<id>: the document path stays /dashboards', new URL(page.url()).pathname === '/dashboards' && new URL(page.url()).searchParams.get('id') === 'services_overview', page.url())
      await page.goto(dash('services_overview'))
      // Drawn once in this tab, so that each chart's reserved height is the one it draws (Chart, "Reserved height": from its last result).
      await settled(page, 12)
      w.sent.length = 0
      w.peak = 0
      // [speed] what is drawn in the task an answer arrives: a chart on screen is, a chart off screen waits in its reserved place (D-B2).
      await page.addInitScript(() => {
        window.__answered = []
        new MutationObserver((records) => {
          for (const r of records) {
            const p = r.target
            if (r.attributeName !== 'data-state' || p.dataset?.testid !== 'panel' || p.dataset.kind !== 'timeseries' || p.dataset.state !== 'answered') continue
            const box = p.getBoundingClientRect()
            window.__answered.push({ id: p.dataset.panel, on: box.top < innerHeight && box.bottom > 0, near: box.top < 11 * innerHeight && box.bottom > -10 * innerHeight, drawn: !!p.querySelector('svg.vz-plot, [data-testid=panel-empty]'), h: Math.round(box.height) })
          }
        }).observe(document, { subtree: true, attributes: true, attributeFilter: ['data-state'] })
      })
      // The first charts begin at the bottom edge of a window 900 px high (882 px; 900 px when the year is written, which takes a line more).
      await page.setViewportSize({ width: 1440, height: 1100 })
      await page.reload()
      await settled(page, 12)
      const answered = await page.evaluate(() => window.__answered.map((a) => ({ ...a, after: Math.round(document.querySelector(`[data-testid=panel][data-panel=${a.id}]`).getBoundingClientRect().height) })))
      await page.setViewportSize({ width: 1440, height: 900 })
      check('[speed] a chart on screen or within ten screens of it is drawn in the task its answer arrives (D-B3: so a jump finds it drawn); at 1440 x 1100 that is every chart of this dashboard', answered.length === 6 && answered.filter((a) => a.on).length >= 1 && answered.every((a) => !a.near || a.drawn) && answered.filter((a) => !a.on && a.near).length >= 1, JSON.stringify(answered))
      const ps = await panels(page)
      const head = await page.evaluate(() => ({ title: document.querySelector('[data-testid=dashboard-title]').textContent, intent: document.querySelector('[data-testid=dashboard-intent]').textContent, facts: document.querySelector('[data-testid=dashboard-facts]').textContent.replace(/\s+/g, ' ').trim(), doc: document.title, sections: [...document.querySelectorAll('.vz-section-title')].map((h) => h.textContent), read: document.querySelector('[data-testid=time-read]').textContent }))
      check('the dashboard shows its title and its intent, and who changed it last', head.title === 'Services overview' && head.intent.startsWith('On-call view of the four API services.') && head.facts.startsWith(dated('Changed 24 Nov 16:12 by Dana. Revision 1.')) && head.doc === 'Services overview · Dashboards · viz', JSON.stringify(head))
      check('[agent] a dashboard a person changed last carries no agent marking', !(await page.$('[data-testid=agent-by]')) && !(await page.$('.vz-agent')), String(await page.$$eval('.vz-agent', (els) => els.length)))
      check('with every panel answered there is nothing to say of them: the line ends with the revision', head.facts.replace(/ The panels have loaded\.$/, '') === dated('Changed 24 Nov 16:12 by Dana. Revision 1.'), head.facts)
      check('its time range is in the same fields Explore has, read back the same way', head.read === dated('Read as 18 Nov 09:30 to 12:30, 3 h, UTC.') && !!(await page.$('[data-testid=range-controls] [data-testid=preset-6h]')), head.read)
      check('the panels are laid out as the spec says: its rows as headed sections, in its reading order', head.sections.join('|') === 'Health|Traffic|Latency and routes|Pods|Detail' && ps.map((p) => p.id).join(',') === 'requests,error_ratio,latency,pods,rate_by_service,errors_by_service,latency_by_service,rate_by_route,cpu,memory,routes,capacity', ps.map((p) => p.id).join(','))
      const health = ps.slice(0, 4)
      check('at 1440 px a row of four stats is four columns, and a row of two charts is two', new Set(health.map((p) => p.top)).size === 1 && health.every((p) => Math.abs(p.width - health[0].width) <= 1) && ps[4].top === ps[5].top && ps[4].width > health[0].width * 1.9, JSON.stringify(ps.slice(0, 6).map((p) => [p.top, p.width])))
      check('every panel is answered: timeseries drawn by the system\'s chart, stats as figures, tables as tables', ps.every((p) => p.state === 'answered') && ps.filter((p) => p.kind === 'timeseries').every((p) => p.plots === 1 && p.lines >= 4) && ps.filter((p) => p.kind === 'stat').every((p) => p.stats === 1 && p.plots === 0) && ps.filter((p) => p.kind === 'table').every((p) => p.tables === 1 && p.plots === 0), JSON.stringify(ps.map((p) => [p.id, p.state, p.lines, p.stats, p.tables])))
      const sentQueries = queries(w.sent)
      check('[six] fourteen queries for twelve panels, each sent once, through POST /api/v1/query_range', sentQueries.length === 14 && sentQueries.every((r) => r.method === 'POST' && r.url.endsWith('/api/v1/query_range')), `${sentQueries.length} queries`)
      const windows = new Set(sentQueries.map((r) => { const b = new URLSearchParams(r.body); return `${b.get('start')}-${b.get('end')}-${b.get('step')}` }))
      check('every panel is asked over the same window and step', windows.size === 1 && [...windows][0] === `${T0 / 1000}-${T1 / 1000}-30`, [...windows].join(' '))

      // one colour per service across the dashboard (D-M2)
      const slots = await page.evaluate(() => Object.fromEntries([...document.querySelectorAll('[data-testid=panel][data-kind=timeseries]')].map((p) => [p.dataset.panel, Object.fromEntries([...p.querySelectorAll('tbody tr[data-key]')].filter((tr) => tr.dataset.key !== 'other').map((tr) => [tr.dataset.key.split(',').filter((kv) => !kv.startsWith('__name__=')).join(','), tr.querySelector('.vz-swatch').dataset.series]))])))
      const same = (a, b) => Object.keys(slots[a]).filter((k) => k in slots[b]).every((k) => slots[a][k] === slots[b][k]) && Object.keys(slots[a]).some((k) => k in slots[b])
      check('[colour] a service has one colour in every panel of the dashboard, and a pod one in CPU and memory', same('rate_by_service', 'errors_by_service') && same('rate_by_service', 'latency_by_service') && same('cpu', 'memory') && new Set(Object.values(slots.rate_by_service)).size === Object.keys(slots.rate_by_service).length, JSON.stringify({ r: slots.rate_by_service, e: slots.errors_by_service, l: slots.latency_by_service }))

      // D-M3: a panel's eight largest are coloured, whatever the panel drawn before it coloured; so the chart's note never says that a
      // series in Other is larger than a coloured one on a first load (Memory by pod after CPU by pod, review round 4).
      const larger = await page.evaluate(() => [...document.querySelectorAll('[data-testid=panel][data-kind=timeseries]')].filter((p) => /larger than a coloured series/.test(p.textContent)).map((p) => p.dataset.panel))
      check('[D-M3] no panel starts with a series in Other larger than a coloured one: the chart\'s note says it of none (Memory by pod included)', larger.length === 0 && Object.keys(slots.memory).length === 8, JSON.stringify({ larger, memory: slots.memory }))
      // n-d5 (fifth review): eight hues for twelve pods, so a colour in "Memory by pod" can name another pod in "CPU by pod"; the
      // panel says how many, under its legend, and only a panel that has such a colour says it.
      const mismatched = (a, b) => Object.entries(slots[b]).filter(([k, v]) => Object.entries(slots[a]).some(([k2, v2]) => (v2 === v && k2 !== k) || (k2 === k && v2 !== v))).length
      const notes = await page.evaluate(() => Object.fromEntries([...document.querySelectorAll('[data-testid=panel][data-kind=timeseries]')].map((p) => [p.dataset.panel, p.querySelector('[data-testid=panel-colour-note]')?.textContent ?? ''])))
      const n = mismatched('cpu', 'memory')
      check('[n-d5] a panel whose colours name other series elsewhere on the dashboard says how many, under its legend ("Memory by pod" after "CPU by pod"); the panels whose colours all match say nothing', n > 0 && notes.memory === `${n === 1 ? 'One color here names' : `${n} colors here name`} other series elsewhere on this dashboard.` && notes.cpu === '' && notes.rate_by_service === '' && notes.errors_by_service === '', JSON.stringify({ n, notes }))

      // n-d1 (review round 4): a panel's meta keeps to the panel's right edge, also where it wraps under the title (each stat at 1440 px).
      const metas = await page.evaluate(() => [...document.querySelectorAll('[data-testid=panel]')].map((p) => { const head = p.querySelector('.vz-panel-head'), meta = p.querySelector('.meta-hold > :not(.is-reserved)'); if (!head || !meta) return null; const h = head.getBoundingClientRect(), m = meta.getBoundingClientRect(), pad = parseFloat(getComputedStyle(head).paddingRight) || 0; return { id: p.dataset.panel, gap: Math.round(h.right - pad - m.right) } }).filter(Boolean))
      check('[n-d1] every panel\'s "every 30 s · updated …" ends at its head\'s right edge, in the narrow stats too', metas.length === 12 && metas.every((m) => Math.abs(m.gap) <= 1), JSON.stringify(metas.filter((m) => Math.abs(m.gap) > 1)))

      // stats
      const stats = await page.evaluate(() => Object.fromEntries([...document.querySelectorAll('[data-testid=panel][data-kind=stat]')].map((p) => [p.dataset.panel, { value: p.querySelector('[data-testid=stat-value]').textContent, context: p.querySelector('[data-testid=stat-context]').textContent.replace(/\s+/g, ' ').trim(), state: p.querySelector('[data-testid=stat-state]')?.dataset.state ?? null }])))
      check('a stat is one figure with its unit, and a context line that starts with what the figure covers', /^\d+(\.\d+)?req\/s$/.test(stats.requests.value) && /^\d\.\d+%$/.test(stats.error_ratio.value) && stats.pods.value === '12' && stats.requests.context.startsWith(dated('Last value of 18 Nov 09:30 to 12:30.')), JSON.stringify(stats))
      const limits = await page.evaluate(() => Object.fromEntries([...document.querySelectorAll('[data-testid=panel][data-kind=stat]')].map((p) => [p.dataset.panel, p.querySelector('[data-testid=stat-thresholds]')?.textContent ?? null])))
      check('[d1] a stat\'s state names what it is measured against: its thresholds, from the spec, in its unit', limits.error_ratio === 'Thresholds: above 2% (warning) and above 5% (critical).' && limits.latency === 'Thresholds: above 1 s (warning).' && limits.pods === 'Thresholds: below 12 (warning).', JSON.stringify(limits))
      check('a stat with thresholds says its state as a status mark and words; the figure itself is not coloured', stats.error_ratio.state === 'ok' && stats.error_ratio.context.endsWith('Within its thresholds') && (await page.evaluate((ink) => [...document.querySelectorAll('[data-testid=stat-value]')].every((el) => getComputedStyle(el).color === ink), tokenRgb('ink', 'light'))), JSON.stringify(stats.error_ratio))

      // tables
      const table = await page.evaluate(() => {
        const p = document.querySelector('[data-testid=panel][data-panel=routes]')
        return { caption: p.querySelector('[data-testid=panel-table-caption]').textContent.replace(/\s+/g, ' ').trim(), heads: [...p.querySelectorAll('th')].map((th) => th.textContent), rows: [...p.querySelectorAll('tbody tr')].map((tr) => [...tr.querySelectorAll('td')].map((td) => td.textContent)), right: [...p.querySelectorAll('td.vz-right')].every((td) => getComputedStyle(td).textAlign === 'right') }
      })
      const reqs = table.rows.map((r) => Number(r[2].replace(/,/g, '')))
      check('a table panel has one row per series and one column per query, the unit once in the column head, figures right-aligned', table.heads.join('|') === 'route|service|Requests, req/s|Errors, req/s' && table.rows.length === 8 && table.right && table.rows.every((r) => /^[\d.,]+$/.test(r[2]) && /^[\d.,]+$/.test(r[3])), JSON.stringify([table.heads, table.rows[0]]))
      check('its caption says how many rows of how many and in what order, and the rows are in that order', table.caption === '8 of 12 rows, highest Requests first.' && reqs.every((v, i) => i === 0 || reqs[i - 1] >= v), `${table.caption} ${reqs.join(',')}`)
      await page.click('[data-testid=panel][data-panel=routes] [data-testid=panel-table-more]')
      const more = await page.evaluate(() => ({ rows: document.querySelectorAll('[data-panel=routes] tbody tr').length, caption: document.querySelector('[data-panel=routes] [data-testid=panel-table-caption]').textContent.replace(/\s+/g, ' ').trim(), button: document.querySelector('[data-panel=routes] [data-testid=panel-table-more]').textContent }))
      check('[d8] the rows the spec cuts are a press away: "Show 4 more" shows all twelve, and the caption says so', more.rows === 12 && more.caption === '12 of 12 rows, highest Requests first.' && more.button === 'Show the first 8', JSON.stringify(more))
      await page.click('[data-testid=panel][data-panel=routes] [data-testid=panel-table-more]')

      // text form (D-M1): sentences in the page's units and times, every series, nothing of the model's Markdown
      await page.click('[data-testid=panel][data-panel=rate_by_service] [data-testid=panel-text] summary')
      await page.waitForSelector('[data-testid=panel][data-panel=rate_by_service] [data-testid=panel-sentences]')
      const sentences = await page.evaluate(() => [...document.querySelectorAll('[data-testid=panel][data-panel=rate_by_service] [data-testid=panel-sentences] li')].map((li) => li.textContent))
      check('[text] every panel has its text form: sentences in the panel\'s unit and the page\'s time format, one per series, no Markdown', sentences[0] === dated('Requests by service. A chart, 4 series in req/s, 18 Nov 09:30 to 12:30, every 30 s.') && sentences.includes('Throughput per service. Compare the shape with the same hour yesterday.') && sentences.filter((l) => /^(catalog|checkout|orders|search|auth): last [\d.,]+ req\/s, lowest [\d.,]+ req\/s, highest [\d.,]+ req\/s/.test(l)).length === 4 && !sentences.some((l) => /[|#*]|\[[A-Z]/.test(l)) && (await page.$$('[data-testid=panel-text]')).length === 12, JSON.stringify(sentences))
      await page.click('[data-testid=panel][data-panel=rate_by_route] [data-testid=panel-text] summary')
      await page.waitForSelector('[data-testid=panel][data-panel=rate_by_route] [data-testid=panel-sentences]')
      const routeLines = await page.evaluate(() => [...document.querySelectorAll('[data-testid=panel][data-panel=rate_by_route] [data-testid=panel-sentences] li')].length)
      check('[text] a panel of 36 series has all 36 in its text form: none is left out without a way to see it', routeLines === 36 + 2, String(routeLines))
      await page.click('[data-testid=form-text]')
      await page.waitForSelector('[data-testid=dashboard-text-panel]')
      const whole = await page.evaluate(() => ({ text: document.querySelector('[data-testid=dashboard-text]').textContent, panels: [...document.querySelectorAll('[data-testid=dashboard-text-panel] h2')].map((h) => h.textContent), pre: document.querySelectorAll('[data-testid=dashboard-text] pre').length }))
      check('[text] the whole dashboard\'s text form is every panel\'s text form in page order, with the page\'s dates and revision words; the model\'s digest is only copied, and says so', whole.panels.length === 12 && whole.panels[0] === 'Requests' && whole.text.includes(dated('18 Nov 09:30 to 12:30')) && whole.text.includes(dated('Changed 24 Nov 16:12 by Dana. Revision 1.')) && whole.text.includes(await page.evaluate(() => document.querySelector('[data-testid=dashboard-facts] time')?.textContent ?? 'no head time')) && !/\d{4}-\d\d-\d\dT|rev [0-9a-f]{12}|more series not shown|##|\[[A-Z]+\]/.test(whole.text) && whole.pre === 0 && whole.text.includes('Copy for an agent'), whole.text.slice(0, 300))
      await page.click('[data-testid=form-panels]')
      await page.waitForSelector('[data-testid=panel]')

      // Open in Explore
      const link = (await panels(page)).find((p) => p.id === 'errors_by_service').links[0]
      const lu = new URL(link, APP)
      check('"Open in Explore" carries the panel\'s resolved query and the dashboard\'s range', lu.pathname === '/explore' && lu.searchParams.get('q') === 'sum by (service) (rate(http_requests_total{status="500"}[5m]))' && lu.searchParams.get('from') === String(T0) && lu.searchParams.get('to') === String(T1), link)
      check('every panel that has a query has the link; a panel with two queries has one per query, named', (await panels(page)).every((p) => p.links.length === (p.kind === 'table' ? 2 : 1)) && (await page.evaluate(() => [...document.querySelectorAll('[data-panel=routes] [data-testid=open-in-explore]')].map((a) => a.textContent).join('|'))) === 'Open Requests in Explore|Open Errors in Explore')
      await page.click('[data-testid=panel][data-panel=errors_by_service] [data-testid=open-in-explore]')
      await page.waitForSelector('[data-testid=chart] svg.vz-plot .vz-line', { state: 'attached' })
      check('the link opens Explore on that query and range, and the chart draws', new URL(page.url()).pathname === '/explore' && (await text(page, '[data-testid=result-query]')) === 'sum by (service) (rate(http_requests_total{status="500"}[5m]))' && (await text(page, '[data-testid=time-read]')) === dated('Read as 18 Nov 09:30 to 12:30, 3 h, UTC.'), await text(page, '[data-testid=time-read]'))
      await page.goBack()
      await settled(page, 12)
      check('Back returns to the dashboard', (await text(page, '[data-testid=dashboard-title]')) === 'Services overview')
      await axe(page, 'dashboard, 12 panels', check)
      check('no script error on the dashboard', errors.length === 0, errors.join(' | '))

      // a dashboard that does not exist
      await page.goto(`${APP}/dashboards?id=no_such_board`)
      await page.waitForSelector('[data-testid=dashboard-error]')
      const missing = await text(page, '[data-testid=dashboard-error]')
      check('an id no dashboard has says so, with the id, and leads to the list', missing.startsWith('This dashboard does not exist') && missing.includes('It may have been deleted, or the link belongs to another tenant.') && !!(await page.$('[data-testid=to-list]')), missing)
      await page.click('[data-testid=to-list]')
      await page.waitForSelector('[data-testid=dashboard-row]')
      check('"See every dashboard" opens the list', new URL(page.url()).search === '')

      // a spec the model refuses is not drawn
      await page.route('**/api/v1/control/dashboards/service_red', async (route) => {
        const res = await route.fetch()
        const body = await res.json()
        body.spec.panels.cpu.kind = 'gauge'
        await route.fulfill({ response: res, body: JSON.stringify(body) })
      })
      const queriesBefore = queries(w.sent).length
      await page.goto(dash('service_red'))
      await page.waitForSelector('[data-testid=dashboard-invalid]')
      await sleep(500)
      const invalid = await text(page, '[data-testid=dashboard-invalid]')
      check('[kind] a spec with a panel kind the model does not have is refused by the model\'s validation: nothing of it is drawn, and the page says where the problem is', invalid.includes('not a valid viz.dashboard/v1') && invalid.includes('/panels/cpu/kind') && !(await page.$('[data-testid=panel]')) && queries(w.sent).length === queriesBefore, `${invalid}; queries sent: ${queries(w.sent).length - queriesBefore}`)
      await ctx.close()
    }

    // ------------------------------------------------ kinds not drawn, a failing query, a query that matches nothing
    if (want('panels')) {
      const { ctx, page, errors } = await newPage()
      await page.goto(dash('pod_capacity'))
      await settled(page, 6)
      const ps = Object.fromEntries((await panels(page)).map((p) => [p.id, p]))
      const facts = await text(page, '[data-testid=load-summary]')
      check('[isolated] one panel\'s query is refused: that panel shows the API\'s message, its error type and status, and what it means', ps.sample.state === 'failed' && ps.sample.error.includes('This panel\'s query does not work in viz') && ps.sample.error.includes('Open it in Explore to see why.') && ps.sample.error.includes('unsupported, HTTP 422: ') && ps.sample.error.includes('limitk'), ps.sample.error)
      const kept = await page.evaluate(() => [...document.querySelectorAll('[data-testid=panel][data-state=failed] .vz-details.is-reserved')].map((el) => getComputedStyle(el).visibility))
      check('[isolated] the place kept for "Text form" beside a failed panel is not seen', kept.length > 0 && kept.every((v) => v === 'hidden'), JSON.stringify(kept))
      check('[isolated] the other five panels are answered and drawn, and the page says that one of six did not load', ['cpu', 'durations', 'memory', 'notes', 'restarts'].every((id) => ps[id].state === 'answered' && ps[id].error === '') && ps.cpu.lines >= 8 && ps.memory.stats === 1 && facts === '1 of 6 panels did not load.' && (await text(page, '[data-testid=dashboard-title]')) === 'Pod capacity', facts)
      check('[isolated] a refusal that asking again would not change offers no "Try again"; the panel keeps its link to Explore', !(await page.$('[data-panel=sample] [data-testid=try-again]')) && ps.sample.links.length === 1)
      check('[kind] a heatmap is not drawn as anything else: no plot, no figure, no table; it says it is a heatmap this app does not draw, and shows the model\'s text for it', ps.durations.kind === 'heatmap' && ps.durations.plots === 0 && ps.durations.stats === 0 && ps.durations.tables === 0 && ps.durations.notDrawn.includes('This panel is a heatmap, a kind this app does not draw yet.'), ps.durations.notDrawn.slice(0, 220))
      const heat = await page.evaluate(() => { const p = document.querySelector('[data-panel=durations]'); return { heads: [...p.querySelectorAll('[data-testid=panel-buckets] th')].map((t) => t.textContent), rows: [...p.querySelectorAll('[data-testid=panel-buckets] tbody tr')].map((tr) => [...tr.querySelectorAll('td')].map((td) => td.textContent)), text: p.textContent, mono: [...p.querySelectorAll('pre')].length } })
      check('[text] a heatmap\'s data is the system\'s table: each bucket\'s bound with its unit, its last, lowest and highest with the unit in the head; no Markdown, no capitals, no outlier notes', heat.heads.join('|') === 'At most|Last, /s|Lowest, /s|Highest, /s' && heat.rows.length >= 8 && /^\d+ ms$/.test(heat.rows[0][0]) && heat.rows.at(-1)[0] === 'any' && !/\||##|\[[A-Z]+\]|outlier|z=/.test(heat.text) && heat.mono === 0, JSON.stringify(heat.rows.slice(0, 3)) + heat.heads.join('|'))
      const note = await page.evaluate(() => { const p = document.querySelector('[data-panel=notes] [data-testid=panel-note]'); return { text: p?.textContent ?? '', strong: [...(p?.querySelectorAll('b') ?? [])].map((b) => b.textContent), pre: document.querySelectorAll('[data-panel=notes] pre').length } })
      check('[text] a text note is its Markdown as text: the strong words in weight, no asterisks or hashes, not in a code well', ps.notes.kind === 'text' && ps.notes.plots === 0 && note.text.includes('CPU is in cores, memory in bytes.') && note.strong.join('|') === '1.2 cores' && !/[*#]/.test(note.text) && note.pre === 0 && ps.notes.links.length === 0, JSON.stringify(note))
      check('a query that matches nothing is an empty state, not an error: what was asked, over which range, and what to check', ps.restarts.state === 'answered' && ps.restarts.empty.startsWith('No series matched') && ps.restarts.empty === dated('No series matchedNothing matched this panel\'s query from 18 Nov 09:30 to 12:30.') && ps.restarts.plots === 0 && !(await page.$('[data-panel=restarts] .vz-mark')), ps.restarts.empty)
      await page.click('[data-testid=panel][data-panel=restarts] [data-testid=panel-text] summary')
      await page.waitForSelector('[data-testid=panel][data-panel=restarts] [data-testid=panel-sentences]')
      const saidEmpty = await page.evaluate(() => [...document.querySelectorAll('[data-testid=panel][data-panel=restarts] [data-testid=panel-sentences] li')].map((l) => l.textContent))
      await page.click('[data-testid=form-text]')
      await page.waitForSelector('[data-testid=dashboard-text-panel]')
      const saidAll = await page.evaluate(() => document.querySelector('[data-testid=dashboard-text]').textContent)
      check('[n-d3] an empty panel\'s text form says what the panel says ("from … to"); [n-d2] the dashboard\'s text counts a heatmap\'s buckets, not "series in s"', saidEmpty.includes(dated('No series matched. Nothing matched this panel\'s query from 18 Nov 09:30 to 12:30.')) && dated(/Request duration distribution\.? ?A heatmap, \d+ buckets, 18 Nov 09:30 to 12:30, every /).test(saidAll) && !/series in s\b/.test(saidAll), JSON.stringify([saidEmpty.slice(-1), saidAll.match(/Request duration distribution[^.]*\.[^.]*\./)?.[0]]))
      await page.click('[data-testid=form-panels]')
      await page.waitForSelector('[data-testid=panel]')
      check('an explicit grid is laid out in its reading order, each panel as wide as its share', Object.keys(ps).join(',') === 'cpu,durations,memory,sample,notes,restarts' && ps.cpu.top === ps.durations.top && ps.memory.top === ps.sample.top && ps.sample.top === ps.notes.top && ps.sample.width > ps.memory.width * 1.9, JSON.stringify(Object.values(ps).map((p) => [p.id, p.top, p.width])))
      await axe(page, 'dashboard with a failed, an empty and two undrawn panels', check)

      // a failure that asking again can change: the API is busy for one panel
      await page.route('**/api/v1/query_range', async (route) => {
        if ((route.request().postData() || '').includes('sum%28pod_memory')) return route.fulfill({ status: 503, contentType: 'application/json', headers: { 'Retry-After': '1' }, body: JSON.stringify({ status: 'error', errorType: 'unavailable', error: 'the query service is busy; retry' }) })
        return route.continue()
      })
      await page.reload()
      await settled(page, 6)
      const busy = Object.fromEntries((await panels(page)).map((p) => [p.id, p]))
      check('[isolated] a busy answer for one stat fails that stat only, and offers "Try again"', busy.memory.state === 'failed' && busy.memory.error.startsWith('viz is busy') && busy.memory.error.includes('the query service is busy; retry') && busy.cpu.state === 'answered' && !!(await page.$('[data-panel=memory] [data-testid=try-again]')), busy.memory.error)
      await page.unroute('**/api/v1/query_range')
      await page.click('[data-panel=memory] [data-testid=try-again]')
      await page.waitForSelector('[data-panel=memory] [data-testid=stat-value]')
      check('"Try again" asks that panel again and it is answered; the count follows', (await text(page, '[data-testid=load-summary]')) === '1 of 6 panels did not load.' && /GiB$/.test(await text(page, '[data-panel=memory] [data-testid=stat-value]')), await text(page, '[data-testid=load-summary]'))
      check('no script error', errors.length === 0, errors.join(' | '))

      // fragments
      await page.goto(dash('checkout_path'))
      await settled(page, 4)
      const frag = await panels(page)
      const sections = await page.evaluate(() => [...document.querySelectorAll('.vz-section-title')].map((h) => h.textContent))
      check('a fragment used twice is drawn twice, each under its row, with its own queries', sections.join('|') === 'checkout|orders' && frag.map((p) => p.id).join(',') === 'checkout.rate,checkout.latency,orders.rate,orders.latency' && new URL(frag[2].links[0], APP).searchParams.get('q').includes('service="orders"') && frag.every((p) => p.state === 'answered' && p.lines >= 1), JSON.stringify(frag.map((p) => [p.id, p.lines])))
      await ctx.close()
    }

    // ------------------------------------------------ variables
    if (want('variables')) {
      const { ctx, page, errors } = await newPage()
      const w = watch(page)
      await page.goto(dash('service_red'))
      await settled(page, 5)
      await page.waitForFunction(() => document.querySelectorAll('#var-service option').length >= 5)
      const vars = await page.evaluate(() => ({ service: [...document.querySelectorAll('#var-service option')].map((o) => o.textContent), chosen: document.querySelector('#var-service').value, label: document.querySelector('label[for=var-service]').textContent, status: [...document.querySelectorAll('[data-testid=variable-status] button')].map((b) => `${b.textContent}${b.getAttribute('aria-pressed') === 'true' ? '*' : ''}`) }))
      check('a query variable is a select whose values the API listed (label values in the window), with the spec\'s default chosen', vars.label === 'Service' && vars.service.join(',') === 'All,auth,catalog,checkout,orders' && vars.chosen === 'checkout' && w.sent.some((r) => /\/api\/v1\/label\/service\/values\?match%5B%5D=http_requests_total&start=\d+&end=\d+$/.test(r.url)), JSON.stringify(vars))
      const agent = await page.evaluate((muted) => {
        const ruled = (el) => !!el && getComputedStyle(el).borderLeftColor === muted && parseFloat(getComputedStyle(el).borderLeftWidth) >= 2
        const words = document.querySelector('[data-testid=dashboard-words]')
        return {
          by: document.querySelector('[data-testid=agent-by]')?.textContent.replace(/\s+/g, ' ').trim() ?? '',
          dash: document.querySelector('[data-testid=agent-by] .vz-status:not([data-state])') !== null,
          head: ruled(words) && words.contains(document.querySelector('[data-testid=dashboard-title]')) && words.contains(document.querySelector('[data-testid=dashboard-intent]')),
          titles: [...document.querySelectorAll('[data-testid=panel-title]')].map((h) => ruled(h)),
          descs: [...document.querySelectorAll('[data-testid=panel-desc]')].map((p) => ({ ruled: ruled(p), text: p.textContent.trim() })),
          limits: [...document.querySelectorAll('[data-testid=stat-thresholds]')].map((p) => ({ ruled: ruled(p), text: p.textContent.trim() })),
        }
      }, tokenRgb('ink-muted', 'light'))
      check('[agent] a dashboard an agent wrote says so where it is read: the provenance line as Claim writes it, with "Not verified" and the unknown dash, and the agent\'s rule down its title and intent', agent.by === 'Agent\'s dashboard, written by incident-agent Not verified' && agent.dash && agent.head, JSON.stringify(agent))
      check('[agent] every panel title and explanation an agent wrote carries the agent\'s rule, and each explanation starts "Agent:" and ends "Not verified."', agent.titles.length === 5 && agent.titles.every(Boolean) && agent.descs.length === 5 && agent.descs.every((d) => d.ruled && d.text.startsWith('Agent: ') && d.text.endsWith('Not verified.')), JSON.stringify(agent.descs.slice(0, 2)))
      check('[agent] the thresholds behind a stat\'s status are said to be the agent\'s, unverified', agent.limits.length === 1 && agent.limits[0].ruled && agent.limits[0].text === 'Agent\'s thresholds: above 2% (warning) and above 5% (critical). Not verified.', JSON.stringify(agent.limits))
      check('an enum variable with a few values is a segmented control, "All" chosen as the spec says', vars.status.join(',') === 'All*,200,400,500', vars.status.join(','))
      const before = queries(w.sent).map((r) => new URLSearchParams(r.body).get('query'))
      check('the queries carry the variables\' values as the model wrote them', before.includes('pod_cpu_usage_cores{service="checkout"}') && before.includes('sum by (status) (rate(http_requests_total{service="checkout",status=~".*"}[5m]))'), before.join(' ; '))
      w.sent.length = 0
      await page.selectOption('#var-service', 'orders')
      await page.waitForFunction(() => new URL(location.href).searchParams.get('var.service') === 'orders')
      await settled(page, 5)
      await page.waitForFunction(() => !document.querySelector('[data-testid=panel-stale]'))
      const after = queries(w.sent).map((r) => new URLSearchParams(r.body).get('query'))
      const cpu = (await panels(page)).find((p) => p.id === 'cpu')
      check('choosing another value puts it in the address, asks every panel again with it, and the links to Explore carry it', after.length === 6 && after.every((q) => q.includes('service="orders"')) && new URL(cpu.links[0], APP).searchParams.get('q') === 'pod_cpu_usage_cores{service="orders"}' && (await page.evaluate(() => { const rows = [...document.querySelectorAll('[data-panel=cpu] tbody tr[data-key]')]; return rows.length === 3 && rows.every((tr) => tr.dataset.key.includes('service=orders')) })), after.join(' ; '))
      w.sent.length = 0
      await page.click('[data-testid=variable-status] button[data-value="500"]')
      await page.waitForFunction(() => new URL(location.href).searchParams.get('var.status') === '500')
      await settled(page, 5)
      const narrowed = queries(w.sent).map((r) => new URLSearchParams(r.body).get('query'))
      check('pressing a segment of an enum does the same', narrowed.includes('sum by (status) (rate(http_requests_total{service="orders",status=~"500"}[5m]))') && (await page.evaluate(() => document.querySelector('[data-testid=variable-status] button[data-value="500"]').getAttribute('aria-pressed'))) === 'true', narrowed.join(' ; '))
      await page.reload()
      await settled(page, 5)
      check('a reload, or the link sent to someone, shows the same values', (await page.inputValue('#var-service')) === 'orders' && (await page.evaluate(() => document.querySelector('[data-testid=variable-status] button[aria-pressed=true]').textContent)) === '500')
      await page.goto(dash('service_red', '&var.service=' + encodeURIComponent('x"} or up{a="') + '&var.nope=1'))
      await settled(page, 5)
      const hostile = queries(w.sent.slice(-12)).map((r) => new URLSearchParams(r.body).get('query'))
      check('a value from the address is escaped by the model, never pasted into a query; a value for a variable the dashboard lacks is said, not ignored', hostile.some((q) => q === 'pod_cpu_usage_cores{service="x\\"} or up{a=\\""}') && (await text(page, '[data-testid=dashboard-issues]')).includes('"nope", which is not a variable of this dashboard'), `${hostile.find((q) => q.startsWith('pod_cpu'))} / ${await text(page, '[data-testid=dashboard-issues]')}`)
      check('no script error', errors.length === 0, errors.join(' | '))
      await ctx.close()
    }

    // ------------------------------------------------ the review of the whole product on Dashboards (D122): APP-F8, F13, F16, F18, F19
    if (want('found')) {
      const { ctx, page, errors } = await newPage()
      await lib.readsClipboard(ctx, APP)
      const w = watch(page)
      /** The dashboard as the API gives it, with its spec changed on the way. */
      const spec = (id, change) => page.route(`**/api/v1/control/dashboards/${id}`, async (route) => {
        const res = await route.fetch()
        const body = await res.json()
        change(body.spec)
        await route.fulfill({ response: res, body: JSON.stringify(body) })
      })

      // F16: a search that takes a second.
      await page.goto(`${APP}/dashboards`)
      await page.waitForSelector('[data-testid=dashboard-row]')
      await page.route(/\/api\/v1\/control\/dashboards\?q=/, async (route) => { await sleep(1200); await route.continue() })
      await page.fill('[data-testid=dashboards-search]', 'capacity')
      await page.waitForFunction(() => new URLSearchParams(location.search).get('q') === 'capacity')
      await sleep(300)
      const during = { head: await text(page, '[data-testid=dashboards-sub]'), caption: await text(page, '[data-testid=list-caption]') }
      check('APP-F16: while a search is answered, the head says how old the rows on screen are, not that they are from 1970, and the caption that they are the previous search\'s', /^4 dashboards\.\s*Updated (just now|\d+ s ago)\.$/.test(during.head) && /Showing the previous search\.$/.test(during.caption), JSON.stringify(during))
      await page.waitForFunction(() => document.querySelectorAll('[data-testid=dashboard-row]').length === 1)
      await page.unroute(/\/api\/v1\/control\/dashboards\?q=/)

      // F8: a range that ends before it starts.
      w.sent.length = 0
      await page.goto(`${APP}/dashboards?id=services_overview&from=now&to=now-1h`)
      await page.waitForSelector('[data-testid=empty-range]', { timeout: 5000 }).catch(() => {})
      const empty = { place: await text(page, '[data-testid=empty-range]'), field: await text(page, '[data-testid=time-error]'), panels: await text(page, '[data-testid=load-summary]') }
      check('APP-F8: a dashboard\'s link whose range ends before it starts says so at the time fields and in the panels\' place; no query is sent, and no panel is counted', empty.place === 'This time range ends before it startsSet another range above to see the panels.' && empty.field === 'To is not after From. Set From earlier, or To later.' && empty.panels === '' && queries(w.sent).length === 0, JSON.stringify(empty))
      await page.click('[data-testid=preset-1h]')
      await settled(page, 12)
      check('… and a preset repairs it', empty.place !== null && (await panels(page)).every((p) => p.state === 'answered'))

      // F13: several values of a variable, from the dashboard and from a link.
      await spec('service_red', (s) => {
        Object.assign(s.variables.service, { multi: true, default: ['checkout', 'orders'] })
        Object.assign(s.variables.status, { multi: true, default: ['400', '500'] })
        for (const q of Object.values(s.queries)) q.expr = q.expr.replaceAll('service="$service"', 'service=~"$service"')
      })
      await page.goto(dash('service_red'))
      await settled(page, 5)
      const chosen = () => page.evaluate(() => ({ service: document.querySelector('#var-service').selectedOptions[0].textContent, status: [...document.querySelectorAll('[data-testid=variable-status] button[aria-pressed=true]')].map((b) => b.textContent) }))
      const both = await chosen()
      check('APP-F13: a variable with several values shows each of them as chosen, in the segments and in the select', both.service === 'checkout, orders' && both.status.join() === '400,500' && !(await page.$('[data-testid=dashboard-issues]')), JSON.stringify(both))
      await page.click('[data-testid=variable-status] button[data-value="200"]')
      await page.waitForFunction(() => new URL(location.href).searchParams.get('var.status') === '200')
      const one = await chosen()
      check('… and pressing one chooses that one', one.status.join() === '200' && one.service === 'checkout, orders', JSON.stringify(one))
      await page.unroute('**/api/v1/control/dashboards/service_red')

      // F19: what the dashboard asks for and viz does not draw.
      await spec('services_overview', (s) => {
        Object.assign(s.panels.rate_by_service, { options: { style: 'area', stack: true } })
        Object.assign(s.panels.errors_by_service, { options: { style: 'bars', yScale: 'log' } })
        Object.assign(s.panels.latency_by_service, { thresholds: [{ above: 1, level: 'crit' }] })
      })
      await page.goto(dash('services_overview'))
      await settled(page, 12)
      const said = await page.evaluate(() => Object.fromEntries([...document.querySelectorAll('[data-testid=panel-left-out]')].map((p) => [p.closest('[data-panel]').dataset.panel, p.textContent])))
      check('APP-F19: a panel says which of the dashboard\'s instructions it does not draw yet, and only such a panel says anything', JSON.stringify(said) === JSON.stringify({ rate_by_service: 'Not drawn yet: stacked areas.', errors_by_service: 'Not drawn yet: bars, a log scale.', latency_by_service: 'Not drawn yet: thresholds above 1 s (critical).' }), JSON.stringify(said))
      await page.unroute('**/api/v1/control/dashboards/services_overview')

      // F18: the copied text names the panels without figures.
      await page.goto(dash('pod_capacity'))
      await settled(page, 6)
      await page.click('[data-testid=form-text]')
      await page.click('[data-testid=dashboard-text] button')
      await page.waitForFunction(() => [...document.querySelectorAll('[data-testid=dashboard-text] button')].some((b) => b.textContent === 'Copied'))
      const copied = await page.evaluate(() => navigator.clipboard.readText())
      const page_ = await text(page, '[data-panel=sample][data-testid=dashboard-text-panel] .vz-text-form')
      check('APP-F18: the text copied for an agent names the panel that failed, and why, as the page\'s own text form does', /sample[^\n]*its query failed \(unsupported, HTTP 422: [^\n]*limitk/.test(copied) && /^Its query failed: /.test(page_), `${copied.split('\n').filter((l) => /sample/.test(l)).join(' / ') || copied.slice(0, 300)} || ${page_}`)
      check('no script error', errors.length === 0, errors.join(' | '))
      await ctx.close()
    }

    // ------------------------------------------------ a dashboard reads again by itself (D122)
    if (want('again')) {
      const { ctx, page, errors } = await newPage()
      await page.clock.install({ time: Date.now() }) // the suite's time (clock.cjs), not the machine's
      const w = watch(page)
      const until = async (what, ms = 8000) => { for (let i = 0; i < ms / 50; i++) { if (await what()) return true; await sleep(50) } return false }
      const sent = () => queries(w.sent).length
      const ends = () => [...new Set(queries(w.sent).map((r) => Number(new URLSearchParams(r.body).get('end'))))]
      const own = `${APP}/dashboards?id=services_overview` // its own range: the last 3 h
      await page.goto(own)
      await settled(page, 12)
      await page.evaluate(() => {
        window.__seen = { waiting: 0, shift: 0, what: [] }
        const named = (n) => { const e = n?.nodeType === 1 ? n : n?.parentElement; return e ? `${e.closest('[data-panel]')?.dataset.panel ?? 'page'} ${e.tagName.toLowerCase()}.${e.getAttribute('class') ?? ''} "${e.textContent.slice(0, 30)}"` : 'gone' }
        new MutationObserver(() => { if (document.querySelector('[data-testid=panel][data-state=waiting], [data-testid=panel-progress], [data-testid=refresh][aria-busy=true]')) window.__seen.waiting++ }).observe(document, { subtree: true, childList: true, attributes: true })
        new PerformanceObserver((l) => { for (const e of l.getEntries()) { window.__seen.shift += e.value; window.__seen.what.push(...e.sources.map((s) => `${named(s.node)} ${[s.previousRect, s.currentRect].map((r) => [r.x, r.y, r.width, r.height].map((v) => Math.round(v * 10) / 10)).join(' -> ')}`)) } }).observe({ type: 'layout-shift' })
      })
      const [n1, e1] = [sent(), ends().at(-1)]
      await page.clock.fastForward(31_000)
      const read = await until(() => sent() >= n1 + 14)
      await until(() => page.evaluate(() => [...document.querySelectorAll('[data-testid=panel-meta]')].every((m) => /just now| [0-5] s ago/.test(m.textContent))))
      const after = { sent: sent() - n1, moved: ends().at(-1) - e1, ...(await page.evaluate(() => window.__seen)), metas: await page.evaluate(() => [...new Set([...document.querySelectorAll('[data-testid=panel-meta]')].map((m) => m.textContent.replace(/\s+/g, ' ')))]) }
      check('[again] a dashboard whose range ends now is read again after 30 s: every query once, over a later window; no panel says it waits, and nothing moves but the unit after a figure with other digits', read && after.sent === 14 && after.moved >= 30 && after.waiting === 0 && after.what.every((w) => /\bvz-stat-unit\b/.test(w)), JSON.stringify(after))

      // Somebody reads one panel: it is not drawn anew under them, the others are.
      const cpuEnd = () => page.evaluate(() => document.querySelector('[data-panel=rate_by_service] [data-testid=panel-meta]').textContent.replace(/\s+/g, ' ').trim())
      await page.clock.fastForward(26_000)
      const row = '[data-testid=panel][data-panel=rate_by_service] .vz-series[tabindex="0"]'
      await page.focus(row)
      await page.keyboard.press('ArrowDown')
      const mark = await page.evaluate(() => { const el = document.activeElement; el.dataset.mark = 'mine'; return el.textContent })
      const n2 = sent()
      await page.clock.fastForward(5_000)
      await until(() => sent() >= n2 + 14)
      await sleep(800)
      const held = await page.evaluate(() => ({ focus: document.activeElement?.dataset.mark === 'mine', others: [...document.querySelectorAll('[data-testid=panel]:not([data-panel=rate_by_service]) [data-testid=panel-meta]')].filter((m) => /3\d s ago/.test(m.textContent)).length }))
      const heldAge = await cpuEnd()
      check('[again] a panel somebody is reading (the focus is in its legend) keeps what it shows, and says how old it is; the others are new', held.focus && held.others === 0 && /3\d s ago/.test(heldAge), JSON.stringify({ mark, ...held, age: heldAge }))
      await page.evaluate(() => document.activeElement.blur())
      check('[again] … and gets the newer answer once they are done', /3\d s ago/.test(heldAge) && await until(async () => !/3\d s ago/.test(await cpuEnd())), await cpuEnd())

      // A hidden page.
      const n3 = sent()
      await lib.seen(page, false)
      await page.clock.fastForward(600_000)
      await sleep(400)
      const hidden = sent() - n3
      await lib.seen(page, true)
      const back = await until(() => sent() >= n3 + 14)
      check('[again] a hidden page asks nothing, and is read at once when it is looked at again', hidden === 0 && back, JSON.stringify({ hidden, afterwards: sent() - n3 }))
      await until(() => page.evaluate(() => [...document.querySelectorAll('[data-testid=panel-meta]')].every((m) => /just now| [0-9] s ago/.test(m.textContent))))

      // One panel cannot be read again: its figures stay, with the warning mark and their age, and the page says why once.
      const value = await text(page, '[data-panel=requests] [data-testid=stat-value]')
      await page.route('**/api/v1/query_range', async (route) => {
        const q = new URLSearchParams(route.request().postData() || '').get('query')
        if (/^sum\(rate\(http_requests_total\[/.test(q) || /^pod_cpu/.test(q)) return route.fulfill({ status: 503, contentType: 'application/json', headers: { 'Retry-After': '1' }, body: JSON.stringify({ status: 'error', errorType: 'unavailable', error: 'the query service is busy; retry' }) })
        return route.continue()
      })
      await page.clock.fastForward(31_000)
      for (const id of ['requests', 'cpu']) await page.waitForSelector(`[data-panel=${id}][data-state=behind]`, { timeout: 20000 }).catch(() => {}) // each when its own query has failed
      const behind = await page.evaluate(() => ({ marks: [...document.querySelectorAll('[data-testid=not-updated]')].map((m) => `${m.closest('[data-panel]')?.dataset.panel}: ${m.textContent.replace(/\s+/g, ' ')}`), failed: document.querySelectorAll('[data-testid=panel][data-state=failed]').length, value: document.querySelector('[data-panel=requests] [data-testid=stat-value]')?.textContent ?? null, said: document.querySelector('[data-testid=load-summary]').textContent.replace(/\s+/g, ' ').trim() }))
      check('[again] two panels that cannot be read again keep their figures and say for how long they are not updated, and why, where they stand; the line above them counts them', behind.marks.length === 2 && behind.marks.every((m) => /^(requests|cpu): Not updated for \d+ s: viz is busy$/.test(m)) && behind.failed === 0 && behind.value === value && behind.said === '2 of 12 panels are not updated: viz is busy.', JSON.stringify(behind))
      await axe(page, 'dashboard, two panels not updated', check)
      // The time to the next read runs from the end of this one: the ten others have their answers.
      await until(() => page.evaluate(() => [...document.querySelectorAll('[data-testid=panel]:not([data-state=behind]) [data-testid=panel-meta]')].every((m) => /just now| [0-9] s ago/.test(m.textContent))))
      await page.unroute('**/api/v1/query_range')
      await page.clock.fastForward(31_000)
      check('[again] … and are updated with the next read', await until(async () => (await text(page, '[data-testid=load-summary]')) === '' && !(await page.$('[data-testid=not-updated]'))), await text(page, '[data-testid=load-summary]'))

      // A range that has ended is not read again; a dashboard's own refresh is kept to.
      await page.goto(dash('services_overview'))
      await settled(page, 12)
      const n4 = sent()
      await page.clock.fastForward(300_000)
      await sleep(400)
      check('[again] a range that has ended is not read again', sent() === n4, `${sent() - n4}`)
      await page.route('**/api/v1/control/dashboards/services_overview', async (route) => {
        const res = await route.fetch()
        const body = await res.json()
        body.spec.time = { ...body.spec.time, refresh: '2m' }
        await route.fulfill({ response: res, body: JSON.stringify(body) })
      })
      await page.goto(own)
      await settled(page, 12)
      const n5 = sent()
      await page.clock.fastForward(100_000)
      await sleep(400)
      const early = sent() - n5
      await page.clock.fastForward(21_000)
      check('[again] a dashboard that asks to be refreshed every 2 min is read every 2 min', early === 0 && (await until(() => sent() >= n5 + 14)), JSON.stringify({ early, then: sent() - n5 }))
      check('no script error', errors.length === 0, errors.join(' | '))
      await ctx.close()
      {
        // Somebody scrolls when the next read is due: nothing is asked until they stop.
        const { ctx, page } = await newPage()
        await page.clock.install({ time: Date.now() })
        const w = watch(page)
        await page.goto(`${APP}/dashboards?id=services_overview`)
        await settled(page, 12)
        await page.mouse.move(400, 500)
        const n = queries(w.sent).length
        await page.clock.fastForward(28_000)
        for (const end = process.hrtime.bigint() + 4_000_000_000n, step = { by: 60, n: 0 }; process.hrtime.bigint() < end; ) {
          if (++step.n % 8 === 0) step.by = -step.by
          await page.mouse.wheel(0, step.by)
          await sleep(30)
        }
        const during = queries(w.sent).length - n
        for (let i = 0; i < 160 && queries(w.sent).length < n + 14; i++) await sleep(50)
        check('[again] a read that is due while somebody scrolls waits until they stop, and is made then', during === 0 && queries(w.sent).length === n + 14, JSON.stringify({ during, after: queries(w.sent).length - n }))
        await ctx.close()
      }
    }

    // ------------------------------------------------ the network goes (APP-F2)
    if (want('offline')) {
      const { ctx, page, errors } = await newPage()
      await page.clock.install({ time: Date.now() })
      await page.goto(`${APP}/dashboards?id=services_overview`)
      await settled(page, 12)
      const figures = () => page.evaluate(() => ({ stats: [...document.querySelectorAll('[data-testid=stat-value]')].map((v) => v.textContent).join('|'), lines: document.querySelectorAll('[data-testid=panel] svg.vz-plot .vz-line').length, rows: document.querySelectorAll('[data-testid=panel-table] tbody tr').length }))
      const before = await figures()
      await ctx.setOffline(true)
      await page.click('[data-testid=refresh]')
      await page.waitForSelector('[data-testid=offline-banner]', { timeout: 8000 }).catch(() => {})
      await page.waitForFunction(() => document.querySelectorAll('[data-testid=not-updated]').length === 12, null, { timeout: 8000 }).catch(() => {})
      const cut = { ...(await figures()), marks: await page.locator('[data-testid=not-updated]').count(), banner: await text(page, '[data-testid=offline-banner]'), alerts: await page.evaluate(() => [...document.querySelectorAll('[role=alert]')].map((a) => a.dataset.testid).join()), said: await text(page, '[data-testid=load-summary]') }
      check('[offline] Refresh without a network: every figure and line stays, each panel says for how long it is not updated, and why is said once, in a banner at the top', JSON.stringify([cut.stats, cut.lines, cut.rows]) === JSON.stringify([before.stats, before.lines, before.rows]) && cut.marks === 12 && cut.alerts === 'offline-banner' && cut.said === '', JSON.stringify(cut))
      await axe(page, 'dashboard without a network', check)
      await ctx.setOffline(false) // the browser says so, and the page tries at once
      await page.waitForSelector('[data-testid=offline-banner]', { state: 'detached', timeout: 8000 }).catch(() => {})
      await page.waitForFunction(() => !document.querySelector('[data-testid=not-updated]'), null, { timeout: 8000 }).catch(() => {})
      check('[offline] … and when it is back, the banner goes and the panels are read again without a press', cut.marks === 12 && !(await page.$('[data-testid=offline-banner]')) && !(await page.$('[data-testid=not-updated]')))
      // The network goes between the sign-in and the list: nothing to keep, so the page says that viz did not answer, and comes by itself when it does.
      // (Without any answer the sign-in form says so itself: e2e/keys.cjs.)
      await page.route('**/api/**', (r) => (/\/whoami$/.test(new URL(r.request().url()).pathname) ? r.continue() : r.abort('internetdisconnected')))
      await page.goto(`${APP}/dashboards`)
      await page.waitForSelector('[data-testid=list-error]', { timeout: 8000 }).catch(() => {})
      const none = await text(page, '[data-testid=list-error]')
      await page.unroute('**/api/**')
      await page.clock.fastForward(10_000)
      check('[offline] a list whose first read finds no network says that viz did not answer, and comes by itself once it does', /^(viz did not answer\s?Check your connection\. This page tries again by itself\.|The dashboards did not load\s?They load by themselves once viz answers\.)/.test(none ?? '') && !/Failed to fetch/.test(none) && (await page.waitForSelector('[data-testid=dashboard-row]', { timeout: 8000 }).then(() => true, () => false)), String(none))
      check('no script error', errors.length === 0, errors.join(' | '))
      await ctx.close()
    }

    // ------------------------------------------------ figures that stay while nothing can be read, and why (D122)
    if (want('keep')) {
      const stats = (page) => page.evaluate(() => [...document.querySelectorAll('[data-testid=stat-value]')].map((v) => v.textContent).join('|'))
      const open = async (page, n = 12) => { await page.clock.install({ time: Date.now() }); await page.goto(`${APP}/dashboards?id=services_overview`); await settled(page, n) }
      const count = (page) => page.evaluate(() => ({ answered: document.querySelectorAll('[data-testid=panel][data-state=behind], [data-testid=panel][data-state=kept]').length, failed: document.querySelectorAll('[data-testid=panel-error]').length, alerts: [...document.querySelectorAll('[role=alert]')].map((a) => a.dataset.testid).join(), metas: [...document.querySelectorAll('[data-testid=panel-meta]')].map((m) => m.textContent.replace(/\s+/g, ' ').trim()) }))
      {
        const { ctx, page, errors } = await newPage()
        await open(page)
        const before = await stats(page)
        await ctx.setOffline(true)
        await page.waitForSelector('[data-testid=offline-banner]', { timeout: 2500 }).catch(() => {})
        const field0 = await text(page, '[data-testid=time-read]')
        await page.clock.fastForward(600_000)
        await sleep(400)
        const field1 = await text(page, '[data-testid=time-read]')
        check('[keep] while nothing is read, the time fields say the range that is shown: its end stands still and is not called now', field0 !== null && field0 === field1 && !/now/.test(field1), `${field0} -> ${field1}`)
        await page.click('[data-testid=preset-1h]')
        await sleep(900)
        await page.clock.fastForward(15_000)
        await sleep(600)
        const held = { stats: await stats(page), ...(await count(page)), banner: await text(page, '[data-testid=offline-banner]') }
        check('[keep] another range without a network: every panel keeps its figures, as the answer to the previous range they are, with their age; the reason stands once, in the banner', held.stats === before && held.failed === 0 && held.alerts === 'offline-banner' && held.metas.length >= 11 && held.metas.every((m) => /^Showing .*, the previous range\s*Not updated for \d+ min$/.test(m)) && held.banner === 'This device has no network. What you see is from before; this page tries again every 10 s.', JSON.stringify({ ...held, stats: held.stats === before, metas: held.metas.slice(0, 2) }))
        await axe(page, 'dashboard, another range without a network', check)
        await ctx.setOffline(false)
        await page.waitForSelector('[data-testid=offline-banner]', { state: 'detached', timeout: 8000 }).catch(() => {})
        const back = await page.waitForFunction(() => !/previous range|Not updated/.test(document.querySelector('main').innerText) && !document.querySelector('[data-testid=panel-error]'), null, { timeout: 8000 }).then(() => true, () => false)
        check('[keep] … and what was asked for is read by itself once the connection is back', held.failed === 0 && back, JSON.stringify(back ? { back } : { says: await page.evaluate(() => /.{0,80}(previous range|Not updated).{0,40}/.exec(document.querySelector('main').innerText)?.[0] ?? null), banner: await text(page, '[data-testid=offline-banner]'), ...(await count(page)) }))
        check('no script error', errors.length === 0, errors.join(' | '))
        await ctx.close()
      }
      // A reason that time does not repair: in the panel, in viz's words, with the way to ask again.
      {
        const { ctx, page } = await newPage()
        await open(page)
        const value = await text(page, '[data-panel=requests] [data-testid=stat-value]')
        const top = () => page.evaluate(() => Math.round(document.querySelector('[data-testid=range-controls]').getBoundingClientRect().top + scrollY))
        const top0 = await top()
        await page.route('**/api/v1/query_range', (route) => (/^sum\(rate\(http_requests_total\[/.test(new URLSearchParams(route.request().postData() || '').get('query')) ? route.fulfill({ status: 422, contentType: 'application/json', body: JSON.stringify({ status: 'error', errorType: 'execution', error: 'expanding series: the query would read 21,000 series; the limit is 20,000' }) }) : route.continue()))
        await page.clock.fastForward(31_000)
        await page.waitForSelector('[data-panel=requests][data-state=behind]', { timeout: 15000 }).catch(() => {})
        const said = await page.evaluate(() => { const p = document.querySelector('[data-panel=requests]'); const t = (s) => p.querySelector(s)?.textContent.replace(/\s+/g, ' ').trim() ?? null; const b = p.querySelector('[data-testid=stays-because] button')?.getBoundingClientRect(); return { value: t('[data-testid=stat-value]'), meta: t('[data-testid=panel-meta]'), because: t('[data-testid=stays-because]'), button: b ? Math.round(b.height) : null, count: document.querySelector('[data-testid=load-summary]').textContent.trim(), mark: document.querySelector('[data-testid=load-summary] .vz-mark')?.dataset.state ?? null } })
        check('[keep] a panel whose query is refused for good keeps its figures, and says so there: viz\'s own words and "Try again"; the line under the title counts it, with the warning mark', said.value === value && /Not updated for \d+ s: /.test(said.meta) && /^viz says: .*the query would read 21,000 series; the limit is 20,000\s*Try again$/.test(said.because ?? '') && /^1 of 12 panels is not updated: /.test(said.count) && said.mark === 'warn', JSON.stringify(said))
        check('[keep] … and nothing under that line moves when it is said', said.mark === 'warn' && (await top()) === top0, `${top0} -> ${await top()}`)
        await axe(page, 'dashboard, a panel refused for good', check)
        await page.unroute('**/api/v1/query_range')
        await page.click('[data-panel=requests] [data-testid=try-again]', { timeout: 2000 }).catch(() => {})
        const again = await page.waitForFunction(() => !document.querySelector('[data-panel=requests] [data-testid=not-updated]'), null, { timeout: 5000 }).then(() => true, () => false)
        const focus = await page.evaluate(() => document.activeElement !== document.body && !!document.activeElement.closest('[data-panel=requests]'))
        check('[keep] … "Try again" there reads that panel, and the focus stays in it', said.because !== null && again && focus, JSON.stringify({ again, focus }))
        await ctx.close()
      }
      // The key is refused: the same place, the same offer and the same distances as on a monitor.
      for (const width of [1440, 400]) {
        const { ctx, page } = await newPage(width === 400 ? phone : {})
        await open(page)
        await page.route('**/api/v1/**', (r) => r.fulfill({ status: 401, contentType: 'application/json', body: JSON.stringify({ error: { code: 'unauthorized', message: 'invalid API key' } }) }))
        await page.click('[data-testid=refresh]')
        await page.waitForSelector('[data-testid=old-data]', { timeout: 5000 }).catch(() => {})
        await sleep(300)
        const at = await page.evaluate(() => { const box = (s) => document.querySelector(s)?.getBoundingClientRect() ?? null; const top = box('[data-testid=mock-banner]'), b = box('[data-testid=old-data]'), h = box('h1'); return { gap: b && top ? Math.round(b.top - top.bottom) : null, over: b && h ? b.bottom <= h.top : null, refresh: !!document.querySelector('[data-testid=refresh]'), ranges: !!document.querySelector('[data-testid=range-controls]'), banners: document.querySelectorAll('[data-testid=old-data]').length, stats: document.querySelectorAll('[data-testid=stat-value]').length } })
        check(`[keep] the key is refused, ${width} px: one banner, over the title; the figures stay, and no reading is offered that cannot be made`, at.banners === 1 && at.over === true && !at.refresh && !at.ranges && at.stats > 0, JSON.stringify(at))
        await ctx.setOffline(false)
        const { ctx: ctx2, page: other } = await newPage(width === 400 ? phone : {})
        await other.goto(`${APP}/monitors`)
        await other.waitForSelector('[data-testid=monitor-row]')
        await ctx2.setOffline(true)
        await other.waitForSelector('[data-testid=offline-banner]', { timeout: 5000 }).catch(() => {})
        const gap = await other.evaluate(() => { const box = (s) => document.querySelector(s)?.getBoundingClientRect(); const top = box('[data-testid=mock-banner]'), b = box('[data-testid=offline-banner]'); return top && b ? Math.round(b.top - top.bottom) : null })
        check(`[keep] … and it is as far under the banner over it as the one for a lost connection, ${width} px`, gap !== null && gap === at.gap, `${at.gap} and ${gap}`)
        await ctx2.close()
        await ctx.close()
      }
      // What is read out of a first load: that it began and that it ended.
      {
        const { ctx, page } = await newPage()
        await page.addInitScript(() => {
          const said = (window.__said = [])
          new MutationObserver(() => { for (const r of document.querySelectorAll('[role=status]')) { if (!/panel/.test(r.textContent)) continue; const t = r.textContent.replace(/\s+/g, ' ').trim(); if (said.at(-1) !== t) said.push(t) } }).observe(document, { childList: true, subtree: true, characterData: true })
        })
        await mockDelay(250)
        try { await page.goto(dash('services_overview')); await settled(page, 12); await sleep(300) } finally { await mockDelay(0) }
        const said = await page.evaluate(() => window.__said)
        check('[keep] a first load is read out as its start and its end, not panel by panel', said.join(' | ') === 'Loading the panels. | The panels have loaded.', said.join(' | '))
        await ctx.close()
      }
      // The count of loaded panels runs while it is read: it stays on its line, whichever digits it has.
      {
        const { ctx, page } = await newPage(phone)
        await page.addInitScript(() => {
          const ran = (window.__ran = { counts: [], tops: [], moved: [] })
          const inFacts = (n) => (n?.nodeType === 1 ? n : n?.parentElement)?.closest?.('[data-testid=dashboard-facts]')
          new PerformanceObserver((l) => { for (const e of l.getEntries()) for (const s of e.sources) if (inFacts(s.node) && Math.abs(s.previousRect.y - s.currentRect.y) > 1) ran.moved.push(`${[s.previousRect, s.currentRect].map((r) => [r.x, r.y, r.width, r.height].map(Math.round)).join(' -> ')}`) }).observe({ type: 'layout-shift', buffered: true })
          new MutationObserver(() => {
            const e = document.querySelector('[data-testid=load-summary][data-state=loading]')
            if (!e || ran.counts.at(-1) === e.textContent) return
            ran.counts.push(e.textContent)
            ran.tops.push([...new Set([...e.getClientRects(), ...[...e.querySelectorAll('*')].flatMap((x) => [...x.getClientRects()])].map((r) => Math.round(r.top + scrollY)))].join('+'))
          }).observe(document, { childList: true, subtree: true, characterData: true })
        })
        await mockDelay(250)
        try { await page.goto(dash('services_overview')); await settled(page, 12); await sleep(300) } finally { await mockDelay(0) }
        const ran = await page.evaluate(() => window.__ran)
        check('[keep] on a phone the count of loaded panels stays together on one line while it runs, and nothing in the line of facts moves up or down', ran.counts.length >= 4 && new Set(ran.tops).size === 1 && !ran.tops[0].includes('+') && ran.moved.length === 0, JSON.stringify({ counts: ran.counts.map((c) => c.replace(/\s+/g, ' ')), tops: [...new Set(ran.tops)], moved: ran.moved.slice(0, 4) }))
        await ctx.close()
      }
    }

    // ------------------------------------------------ requests: six in flight, cancelled, never superseded
    if (want('requests')) {
      const { ctx, page } = await newPage()
      const w = watch(page)
      await mockDelay(350)
      try {
        await fetch(`${MOCK}/__mock/inflight?reset=1`).then((r) => r.arrayBuffer())
        await page.goto(dash('services_overview'))
        await page.waitForSelector('[data-testid=panel]')
        // Sampled while the load runs: what is in flight, and what the page says of itself.
        const samples = []
        for (let i = 0; i < 60; i++) {
          samples.push({ inFlight: w.inFlight, summary: await text(page, '[data-testid=load-summary]') })
          if (!(await page.$('[data-testid=panel][data-state=waiting]'))) break
          await sleep(60)
        }
        await settled(page, 12)
        // Counted by the server (requests received and not yet answered): the page's own count of its requests would be the page's word for it.
        const server = await fetch(`${MOCK}/__mock/inflight`).then((r) => r.json())
        check('[six] with a slow API, the server never has more than six of the page\'s requests to answer at once, and it has six', server.peak === 6 && samples.some((s) => s.inFlight >= 6), `server peak ${server.peak}; the browser's own count, sampled: ${samples.map((s) => s.inFlight).join(',')}`)
        const counts = samples.map((s) => Number(/^(\d+) of 12 panels loaded\.$/.exec(s.summary || '')?.[1] ?? -1)).filter((n) => n >= 0)
        check('while panels wait, the page counts the ones that have loaded, and the count only grows; with all of them there it says nothing', counts.length >= 2 && counts.every((n, i) => i === 0 || counts[i - 1] <= n) && counts[0] < 12 && (await text(page, '[data-testid=load-summary][data-state=loaded]')) === '', counts.join(','))

        // the range changes while the first range is still being answered
        await mockDelay(900)
        w.sent.length = 0
        w.aborted.length = 0
        w.finished.length = 0
        // [speed] the press's own task marks every panel waiting, before the address changes (D-B2): read in a listener that runs after the page's own.
        await page.evaluate(() => {
          window.__pressSeen = null
          addEventListener('click', (e) => { if (e.target.closest('[data-testid=preset-6h]')) window.__pressSeen = { waiting: document.querySelectorAll('[data-testid=panel][data-state=waiting]').length, stale: document.querySelectorAll('[data-testid=panel-stale]').length, total: document.querySelectorAll('[data-testid=panel]').length } }, { once: true })
        })
        await page.click('[data-testid=preset-6h]')
        const pressSeen = await page.evaluate(() => window.__pressSeen)
        check('[speed] the press on a range marks every panel waiting, with "Showing … the previous range", in the press\'s own task', pressSeen && pressSeen.total === 12 && pressSeen.waiting === 12 && pressSeen.stale === 12, JSON.stringify(pressSeen))
        await sleep(450)
        const mid = await panels(page)
        const midProgress = await text(page, '[data-testid=panel-progress]')
        check('[d3] while a new range waits, every panel keeps its previous answer, says which range it shows ("Showing 18 Nov 09:30 to 12:30, the previous range"), and after 400 ms a line says what is waited for', mid.every((p) => p.state === 'waiting' && p.stale && p.meta === dated('Showing 18 Nov 09:30 to 12:30, the previous range')) && mid.filter((p) => p.kind === 'timeseries').every((p) => p.lines >= 4) && /^Waiting for (the query|2 queries)\.\s?\d\.\d s$/.test(midProgress), `${mid[0].meta} / ${midProgress}`)
        const firstRange = queries(w.sent).length
        await page.click('[data-testid=preset-15m]')
        // The browser reports an aborted request after the press that aborted it: all six, or what there is after 2 s.
        const ofTheRangeBefore = () => queries(w.aborted).filter((r) => { const b = new URLSearchParams(r.body); return Number(b.get('end')) - Number(b.get('start')) > 3600 })
        for (let i = 0; i < 40 && ofTheRangeBefore().length < 6; i++) await sleep(50)
        const abortedFirst = ofTheRangeBefore()
        check('[superseded] changing the range again cancels the requests of the range before: those in flight are aborted, those waiting are never sent', firstRange === 6 && abortedFirst.length === 6 && abortedFirst.every((r) => /abort|cancel/i.test(r.why)), `sent for the first range ${firstRange}, aborted ${abortedFirst.length}`)
        await settled(page, 12)
        await page.waitForFunction(() => !document.querySelector('[data-testid=panel-stale]'))
        await sleep(1200)
        const end = await panels(page)
        const longAnswers = queries(w.finished).filter((r) => { const b = new URLSearchParams(r.body); return Number(b.get('end')) - Number(b.get('start')) > 3600 })
        const windows = new Set(queries(w.sent).map((r) => { const b = new URLSearchParams(r.body); return Number(b.get('end')) - Number(b.get('start')) }))
        check('[superseded] what is painted in the end is the last range\'s answer in every panel: its step, no "previous range", and no answer of the range before ever arrived', end.every((p) => p.state === 'answered' && !p.stale && p.meta.startsWith('every 15 s')) && longAnswers.length === 0 && windows.has(900), `${end[0].meta}; answers of the cancelled range: ${longAnswers.length}`)
        check('the address carries the range, also when it is Explore\'s default', new URL(page.url()).searchParams.get('from') === 'now-15m' && new URL(page.url()).searchParams.get('to') === 'now', page.url())
        await page.click('[data-testid=preset-1h]')
        await page.waitForFunction(() => new URL(location.href).searchParams.get('from') === 'now-1h')
        check('"the last hour" stays in a dashboard\'s address (left out, it would mean the dashboard\'s own three hours)', new URL(page.url()).searchParams.get('from') === 'now-1h' && new URL(page.url()).searchParams.get('id') === 'services_overview', page.url())
        await settled(page, 12)

        // leaving the view
        w.sent.length = 0
        w.aborted.length = 0
        w.finished.length = 0
        await page.click('[data-testid=refresh]')
        await sleep(250)
        const inFlightBefore = w.inFlight
        await page.click('nav.vz-nav a[href="/help"]')
        await page.waitForSelector('h1')
        await sleep(1500)
        check('[superseded] leaving the dashboard aborts its requests in flight and sends none of the ones that waited', inFlightBefore === 6 && queries(w.aborted).length === 6 && queries(w.sent).length === 6 && queries(w.finished).length === 0, `in flight ${inFlightBefore}, aborted ${queries(w.aborted).length}, sent ${queries(w.sent).length}, finished ${queries(w.finished).length}`)

        // Cancel on one panel, after 2 s
        await mockDelay(6000)
        await page.goto(dash('checkout_path'))
        await page.waitForSelector('[data-testid=panel-cancel]', { timeout: 8000 })
        await page.click('[data-panel="checkout.rate"] [data-testid=panel-cancel]')
        await page.waitForSelector('[data-panel="checkout.rate"] [data-testid=stopped]')
        const others = (await panels(page)).filter((p) => p.id !== 'checkout.rate')
        check('after 2 s a waiting panel offers Cancel; it ends that panel\'s wait only, says so, and focus goes to "Try again"', others.every((p) => p.state === 'waiting') && (await text(page, '[data-panel="checkout.rate"] [data-testid=stopped]')).startsWith('Stopped before it finished') && (await page.evaluate(() => document.activeElement?.getAttribute('data-testid'))) === 'try-again')
        await mockDelay(0)
        await page.click('[data-panel="checkout.rate"] [data-testid=try-again]')
        await settled(page, 4)
        check('"Try again" after a cancel answers it', (await panels(page)).every((p) => p.state === 'answered'))
      } finally {
        await mockDelay(0)
      }
      await ctx.close()
    }

    // ------------------------------------------------ the key
    if (want('key')) {
      const ctx = await lib.contextWithKey(browser, DASH)
      const page = await ctx.newPage()
      const w = watch(page)
      const all = []
      page.on('request', (r) => all.push(r.url()))
      await page.goto(`${KEYED}/dashboards`)
      await page.waitForSelector('[data-testid=dashboard-row]')
      await page.fill('[data-testid=dashboards-search]', 'payments')
      await page.waitForFunction(() => document.querySelectorAll('[data-testid=dashboard-row]').length === 1)
      await page.click('[data-testid=open-service_red]')
      await settled(page, 5)
      await page.selectOption('#var-service', 'auth')
      await settled(page, 5)
      await page.click('[data-testid=preset-6h]')
      await settled(page, 5)
      await page.click('[data-panel=rate] [data-testid=panel-text] summary')
      await page.click('[data-panel=rate] [data-testid=open-in-explore]')
      await page.waitForSelector('[data-testid=chart] svg.vz-plot .vz-line', { state: 'attached' })
      await page.goBack()
      await settled(page, 5)
      const secret = DASH.split('_')[2]
      const state = await page.evaluate((key) => {
        const ss = Object.fromEntries(Object.keys(sessionStorage).map((k) => [k, sessionStorage.getItem(k)]))
        return { ssWithKey: Object.keys(ss).filter((k) => ss[k].includes(key)), ls: JSON.stringify(localStorage), cookie: document.cookie, html: document.documentElement.outerHTML.includes(key), url: location.href, history: history.length }
      }, secret)
      const withKey = w.sent.filter((r) => r.auth === `Bearer ${DASH}`)
      const apiSent = w.sent.filter((r) => new URL(r.url).pathname.startsWith('/api/'))
      check('[key] on the dashboards views every API request carries the key as an Authorization header, to this origin\'s API only', apiSent.length > 20 && withKey.length === apiSent.length && apiSent.every((r) => r.url.startsWith(`${KEYED}/api/`)) && apiSent.some((r) => r.url.includes('/api/v1/control/dashboards/service_red')), `${withKey.length} of ${apiSent.length} API requests`)
      check('[key] the key is in no address (of the page or of any request) and in no request body', all.every((u) => !u.includes(secret) && !u.includes('viz_e2eDashKey')) && w.sent.every((r) => !r.body.includes(secret)) && !state.url.includes(secret), `${all.length} requests`)
      check('[key] the key is kept where it was before this change and nowhere else: sessionStorage\'s viz.key only; not localStorage, a cookie or the page', state.ssWithKey.join(',') === 'viz.key' && !state.ls.includes(secret) && state.cookie === '' && state.html === false, JSON.stringify({ ss: state.ssWithKey, ls: state.ls.length, cookie: state.cookie }))
      await ctx.close()
    }

    // ------------------------------------------------ narrow, touch, dark
    if (want('narrow')) {
      const { ctx, page } = await newPage(phone)
      await page.goto(`${APP}/dashboards`)
      await page.waitForSelector('[data-testid=dashboard-row]')
      const list = await page.evaluate(() => {
        const row = document.querySelector('[data-testid=dashboard-row]')
        const key = row.querySelector('td[data-key] a').getBoundingClientRect()
        return { coarse: matchMedia('(pointer: coarse)').matches, rowH: row.getBoundingClientRect().height, keyW: key.width, changed: getComputedStyle(row.querySelector('td[data-priority]')).display, intentLabel: getComputedStyle(row.querySelector('td[data-label=Intent]'), '::before').content }
      })
      const lo = await overflow(page)
      const lh = await hitAreas(page)
      check('at 400 px the list folds: the name and when it changed stay as columns, the rest becomes lines under the name, each with its label; nothing scrolls sideways', list.coarse && lo.sw <= lo.iw && list.rowH >= 44 && /Intent/.test(list.intentLabel), JSON.stringify({ ...list, ...lo }))
      check('at 400 px with a finger every control of the list has a 44 px area that nothing covers', lh.coarse && lh.small.length === 0 && lh.covered.length === 0 && lh.count >= 6, JSON.stringify(lh))
      await page.tap('[data-testid=open-pod_capacity]')
      await page.waitForSelector('[data-testid=dashboard-page]')
      check('a tap on a dashboard\'s name opens it', new URL(page.url()).searchParams.get('id') === 'pod_capacity')
      for (const id of ['services_overview', 'pod_capacity', 'service_red']) {
        await page.goto(dash(id))
        await settled(page, id === 'services_overview' ? 12 : 5)
        const o = await overflow(page)
        const ps = await panels(page)
        // The whole page in the viewport, so that every control is measured where it is, none cut by the viewport's edge.
        await page.setViewportSize({ width: 400, height: await page.evaluate(() => document.documentElement.scrollHeight) })
        await sleep(300)
        const h = await hitAreas(page)
        const small = h.small
        const covered = h.covered
        const measured = h.count
        // The same at a wide window with a finger (a tablet, a touch laptop): the app review's B2 was found at 1500 px too.
        await page.setViewportSize({ width: 1500, height: 900 })
        await sleep(300)
        await page.setViewportSize({ width: 1500, height: await page.evaluate(() => document.documentElement.scrollHeight) })
        await sleep(300)
        const wide = await hitAreas(page)
        // Known, and the design system's: the legend's "Min" sort head is 43 px wide at this width (the app review's B2, "Same row, the
        // design system's component, 1 px"). It is counted and said here, not passed over: anything else under 44 px fails the check.
        const minHead = wide.small.filter((x) => /^Min 43x\d+$/.test(x))
        const small1500 = wide.small.filter((x) => !/^Min 43x\d+$/.test(x))
        check(`at 1500 px with a finger every control of ${id} has a 44 px area that nothing covers, but for the chart legend's "Min" head (43 px wide: the design system's, reported)`, wide.coarse && small1500.length === 0 && wide.covered.length === 0 && wide.count > 10, `${wide.count} measured; "Min" heads 43 px wide: ${minHead.length}; small: ${[...new Set(small1500)].slice(0, 6).join(' | ')}; covered: ${[...new Set(wide.covered)].slice(0, 6).join(' | ')}`)
        await page.setViewportSize({ width: 400, height: 800 })
        check(`at 400 px ${id} is one column and never scrolls sideways`, o.sw <= o.iw && ps.every((p) => p.width === ps[0].width) && new Set(ps.map((p) => p.top)).size === ps.length, JSON.stringify(o))
        check(`at 400 px with a finger every control of ${id} has a 44 px area that nothing covers`, small.length === 0 && covered.length === 0 && measured > 10, `${measured} measured; small: ${[...new Set(small)].slice(0, 6).join(' | ')}; covered: ${[...new Set(covered)].slice(0, 6).join(' | ')}`)
      }
      await page.goto(dash('services_overview'))
      await settled(page, 12)
      await page.tap('[data-testid=form-text]')
      await page.waitForSelector('[data-testid=dashboard-text-panel]')
      const to = await overflow(page)
      const wells = await page.evaluate(() => [...document.querySelectorAll('[data-testid=dashboard-text] *')].filter((el) => el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflowX !== 'visible').map((el) => el.tagName + '.' + el.className))
      check('[text] at 400 px the dashboard\'s text form wraps: nothing of it is behind a sideways scroll', to.sw <= to.iw && wells.length === 0, JSON.stringify({ ...to, wells }))
      await ctx.close()

      const dark = await newPage({ colorScheme: 'dark' })
      await dark.page.goto(dash('pod_capacity'))
      await settled(dark.page, 6)
      const colours = await dark.page.evaluate(() => ({ ground: getComputedStyle(document.documentElement).backgroundColor, ink: getComputedStyle(document.querySelector('[data-testid=dashboard-title]')).color }))
      check('the second theme: the dashboard is drawn on the dark ground in the dark ink', colours.ground === tokenRgb('ground', 'dark') && colours.ink === tokenRgb('ink', 'dark'), JSON.stringify(colours))
      const allowed = lib.allowedColours('dark')
      const stray = await dark.page.evaluate((allowed) => {
        const out = new Set()
        for (const el of document.querySelectorAll('main *')) {
          if (el.closest('svg')) continue
          const s = getComputedStyle(el)
          for (const c of [s.color, s.backgroundColor, s.borderTopColor]) if (!allowed.includes(c) && !/^color\(/.test(c)) out.add(`${el.className || el.tagName}: ${c}`)
        }
        return [...out].slice(0, 6)
      }, allowed)
      check('every colour on the dashboard is a token\'s (dark theme)', stray.length === 0, stray.join(' | '))
      await axe(dark.page, 'dashboard, dark', check)
      await dark.page.goto(`${APP}/dashboards`)
      await dark.page.waitForSelector('[data-testid=dashboard-row]')
      await axe(dark.page, 'dashboards list, dark', check)
      await dark.ctx.close()
    }
    // ------------------------------------------------ a reload lands where the page was (the app review's B3)
    if (want('reload')) {
      const cases = [
        ['services_overview, its last panel', dash('services_overview'), ['[data-testid=panel]', -1], (p) => settled(p, 12)],
        ['services_overview, a panel in the middle', dash('services_overview'), ['[data-testid=panel]', 6], (p) => settled(p, 12)],
        // A range over two days, or in another year, takes more words: on a phone each figure's line under it is then two lines tall.
        ['services_overview over two days, a panel in the middle', dash('services_overview').replace(RANGE, `&from=${T1 - 86400e3}&to=${T1}`), ['[data-testid=panel]', 6], (p) => settled(p, 12)],
        ['pod_capacity, its last panel', dash('pod_capacity'), ['[data-testid=panel]', -1], (p) => settled(p, 6)],
        ['the list, its last row', `${APP}/dashboards`, ['[data-testid=dashboard-row]', -1], (p) => p.waitForSelector('[data-testid=dashboard-row]')],
      ]
      for (const L of [{ w: 1500, name: '1500 px, fine pointer' }, { w: 400, name: '400 px, fine pointer' }, { w: 400, coarse: true, name: '400 px, coarse pointer (coarse in Blink, no touch emulation)' }]) {
        // The phone's pointer is made coarse in the browser itself, never by touch emulation, which does not survive a reload (lib.cjs, COARSE_IN_BLINK).
        if (L.coarse && lib.ENGINE !== 'chromium') { skip(`a reload lands where the page was scrolled to (${L.name})`, 'only Chromium has the switch'); continue }
        const b = L.coarse ? await lib.launch({ args: [lib.COARSE_IN_BLINK] }) : browser
        const ctx = await b.newContext({ viewport: { width: L.w, height: 700 }, ...(L.coarse ? { isMobile: true } : {}) })
        try {
          const rows = (await lib.reloadLandings(ctx, cases)).filter((r) => r.y0 >= 100) // a page that fits the window has nowhere to be scrolled to (the list at 1500 px)
          const bad = rows.filter((r) => !(r.y === r.y0 && r.moved !== null && Math.abs(r.moved) <= 1 && r.shift < 0.05 && (L.coarse ? r.coarse : r.fine)))
          check(`[reload] a reload of a dashboard lands where the page was scrolled to, with nothing shifting (${L.name}; ${rows.length} pages, scrolled ${Math.min(...rows.map((r) => r.y0))} to ${Math.max(...rows.map((r) => r.y0))} px)`, rows.length >= 3 && bad.length === 0, JSON.stringify(bad.length ? bad : rows.map((r) => [r.name, r.y0, r.y, r.moved, r.shift])))
        } finally {
          await ctx.close()
          if (L.coarse) await b.close()
        }
      }
    }
  } finally {
    await browser.close()
    for (const stop of stops.reverse()) stop()
  }
  console.log(`\n${results.length - failed()} of ${results.length} checks pass`)
  process.exit(failed() ? 1 : 0)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
