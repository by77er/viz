/* eslint-disable */
// End-to-end checks of the monitors views (the on-call slice): the list at /monitors and one
// monitor at /monitors?id=<id>, with acknowledge, unacknowledge, silence and undo, on the mock.
// Needs `npm run build`. Starts the mock and `vite preview` itself (VIZ_E2E_APP_PORT,
// VIZ_E2E_MOCK_PORT), and a second mock that requires a key (mock port + 10: `read` only,
// `monitors:read`, and `monitors:read` + `monitors:ack`) with its own preview (app port + 20).
//
//   node e2e/monitors.cjs
//   VIZ_ONLY=list,states,monitor,kinds,undelivered,ack,menuplace,silence,failure,lost,noack,superseded,again,offline,gone,key,touch node e2e/monitors.cjs
//
// The safety properties (README, "Monitors": mutants) are marked [key], [scope], [undo],
// [failed], [lost], [colour], [superseded], [again], [offline], [gone], [touch].
const lib = require('./lib.cjs')
const { APP, MOCK, makeChecker, axe, hitAreas, overflow } = lib
const { check, failed, results } = makeChecker()
const only = (process.env.VIZ_ONLY || '').split(',').filter(Boolean)
const want = (name) => only.length === 0 || only.includes(name)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const KEYED_MOCK_PORT = lib.MOCK_PORT + 10
const KEYED_APP_PORT = lib.APP_PORT + 20
const KEYED = `http://127.0.0.1:${KEYED_APP_PORT}`
const KEYED_MOCK = `http://127.0.0.1:${KEYED_MOCK_PORT}`
const READ = 'viz_e2eReadKey0000000_readOnlySecret'
const MONREAD = 'viz_e2eMonRead0000000_monReadSecret'
const ONCALL = 'viz_e2eOncallKey00000_oncallSecretX'

const hook = (q, base = MOCK) => fetch(`${base}/__mock/monitors?${q}`).then((r) => r.json())
const text = (page, sel) => page.evaluate((s) => document.querySelector(s)?.textContent?.replace(/\s+/g, ' ').trim() ?? null, sel)
// The app writes an instant as its time today, with the date on another day and the year in another year (src/monitors/model.ts, `when`;
// its unit tests hold the rule). The mock's incident is up to 3 h ago, so between 00:00 and 03:08 it is yesterday's: a check that
// expects HH:MM alone fails for three hours a day. `at` is the pattern an instant of the API must have on the page: read as of now, or as
// of two minutes ago (words written just before midnight). `off`: minutes either way, for an instant the page works out by itself.
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const when = (ms, now) => {
  const d = new Date(ms), n = new Date(now), pad = (x) => String(x).padStart(2, '0')
  const year = d.getFullYear() === n.getFullYear() ? '' : ` ${d.getFullYear()}`
  return `${d.toDateString() === n.toDateString() ? '' : `${d.getDate()} ${MONTHS[d.getMonth()]}${year} `}${pad(d.getHours())}:${pad(d.getMinutes())}`
}
const at = (ms, off = 0) => {
  if (!Number.isFinite(ms)) throw new Error(`not an instant: ${ms}`)
  const words = new Set()
  for (const now of [Date.now(), Date.now() - 120_000]) for (let k = -off; k <= off; k++) words.add(when(ms + k * 60_000, now))
  return `(?:${[...words].join('|')})`
}
const says = (pattern, words) => new RegExp(`^${pattern}$`).test(words ?? '')
/** One monitor and its history as the API has them now. */
const monitor = (name, base = MOCK, key = null) => ids(base).then((M) => fetch(`${base}/api/v1/monitors/${M[name].id}`, key ? { headers: { authorization: `Bearer ${key}` } } : {}).then((r) => r.json())).then((r) => ({ ...r.monitor, history: r.history.entries }))
const ids = async (base = MOCK) => {
  const r = await fetch(`${base}/api/v1/monitors?filter=all`, base === MOCK ? {} : { headers: { authorization: `Bearer ${ONCALL}` } }).then((r) => r.json())
  return Object.fromEntries(r.monitors.map((m) => [m.name, m]))
}
/** The value of a query with one series at an instant (unix seconds), as the mock's own query API answers it. */
const valueOf = async (query, time) => Number((await fetch(`${MOCK}/api/v1/query?${new URLSearchParams({ query, time: String(time) })}`).then((r) => r.json())).data?.result?.[0]?.value?.[1])
/** Every API request of a page: what was sent, with which header. */
function watch(page) {
  const w = { sent: [], answers: [] }
  page.on('request', (r) => { if (new URL(r.url()).pathname.startsWith('/api/')) w.sent.push({ url: r.url(), method: r.method(), body: r.postData() || '', auth: r.headers().authorization || '', at: Date.now() }) })
  page.on('response', async (r) => { if (/\/api\/v1\/monitors/.test(r.url())) { let body = null; try { body = await r.json() } catch {} w.answers.push({ url: r.url(), method: r.request().method(), status: r.status(), body }) } })
  return w
}
/** The answer to the n-th request whose address ends with `suffix`, once its body has been read. */
const answerTo = async (w, suffix, n = 1) => {
  for (let i = 0; i < 100; i++) {
    const hits = w.answers.filter((a) => a.url.endsWith(suffix))
    if (hits.length >= n) return hits[n - 1].body
    await sleep(50)
  }
  throw new Error(`no answer ${n} to a request to ${suffix}`)
}
const writes = (w) => w.sent.filter((r) => r.method === 'POST' && /\/api\/v1\/monitors/.test(r.url))
const settled = (page) => page.waitForFunction(() => document.querySelector('[data-testid=monitor-chart]')?.dataset.state && !['waiting', 'idle'].includes(document.querySelector('[data-testid=monitor-chart]').dataset.state) && document.querySelector('[data-testid=history-line]'), null, { timeout: 30000 }).catch(async (e) => { console.log('settled timed out on', page.url(), (await page.evaluate(() => document.body.innerText).catch(() => '')).replace(/\s+/g, ' ').slice(0, 600)); throw e })
/** The parts of a monitor's page that describe it (not the actions): what a failed write must leave as it was. */
const facts = (page) => page.evaluate(() => ({
  mark: document.querySelector('[data-testid=monitor-mark]')?.dataset.state ?? '',
  state: document.querySelector('[data-testid=monitor-state]')?.textContent.replace(/\s+/g, ' ').replace(/ \(.*\)$/, '').trim(), // without its duration, which the clock moves
  alerts: [...document.querySelectorAll('[data-testid=alert-row]')].map((r) => r.textContent.replace(/\s+/g, ' ').trim()),
  history: [...document.querySelectorAll('[data-testid=history-line]')].map((r) => r.textContent.replace(/\s+/g, ' ').trim()),
  done: !!document.querySelector('[data-testid=ack-done], [data-testid=silence-done]'),
  ack: !!document.querySelector('[data-testid=acknowledge]'),
}))

async function main() {
  const stops = [await lib.startServers()]
  stops.push(await lib.startMock(KEYED_MOCK_PORT, ['--require-token', READ, '--monitors-token', MONREAD, '--oncall-token', ONCALL]))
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
  const M = await ids()
  const FIRING = M['Checkout 5xx ratio']
  const SILENCED = M['Catalog p99 latency']

  try {
    // ------------------------------------------------ the list
    if (want('list')) {
      await hook('reset=1')
      const { ctx, page, errors } = await newPage()
      const w = watch(page)
      await page.goto(`${APP}/explore`)
      await page.waitForSelector('nav.vz-nav')
      const nav = await page.evaluate(() => [...document.querySelectorAll('nav.vz-nav a')].map((a) => a.textContent))
      check('the navigation has Monitors, after Dashboards', nav.join(',') === 'Explore,Dashboards,Monitors,Help,Settings', nav.join(','))
      await page.keyboard.press('Control+k')
      await page.waitForSelector('dialog.palette[open]')
      await page.keyboard.type('go to monitors')
      await page.keyboard.press('Enter')
      await page.waitForSelector('[data-testid=monitor-row]')
      check('the command palette\'s "Go to Monitors" opens the list at /monitors', new URL(page.url()).pathname === '/monitors', page.url())
      const firing = await monitor('Checkout 5xx ratio'), silenced = await monitor('Catalog p99 latency')
      const rows = await page.evaluate(() => [...document.querySelectorAll('[data-testid=monitor-row]')].map((tr) => ({ state: tr.dataset.state, cells: [...tr.querySelectorAll('td')].map((td) => td.textContent.replace(/\s+/g, ' ').trim()), mark: tr.querySelector('.vz-status')?.dataset.state ?? '' })))
      const row = (name) => rows.find((r) => r.cells[0] === name) ?? { cells: [], state: '', mark: '' }
      check('the list opens on "Needs attention" (the API\'s filter=attention): what fires and nobody has, then no data and what cannot be checked, then what fires and someone has, then pending', rows.map((r) => `${r.cells[0]}:${r.state}`).join(',') === 'Checkout 5xx ratio:firing,Ingest batches stalled:no_data,Payments errors:error,Catalog p99 latency:firing,Checkout p95 latency:pending' && w.sent.some((r) => /\/api\/v1\/monitors\?filter=attention$/.test(r.url)), JSON.stringify(rows.map((r) => [r.cells[0], r.state])))
      check('each row has its state with "firing since", its value, its threshold as written, its owner and who it notifies', says(`Firing since ${at(firing.firingSince)}`, rows[0].cells[1]) && rows[0].cells[3] === '> 2% for 5 min' && /^\d+(\.\d)?%$/.test(rows[0].cells[2]) && rows[0].cells[4] === 'checkout' && rows[0].cells[5] === 'checkout-oncall (Slack #checkout-oncall)' && says(`Silenced until ${at(silenced.silencedUntil)}, firing since ${at(silenced.firingSince)}`, row('Catalog p99 latency').cells[1]) && row('Ingest batches stalled').cells[2] === 'no data', JSON.stringify(rows.map((r) => r.cells)))
      const payments = row('Payments errors')
      check('[o3] a monitor that cannot be checked has the warning mark and the reason, not the critical mark of a firing one', payments.mark === 'warn' && /^Cannot be checked: .*unknown function/.test(payments.cells[1]), JSON.stringify(payments))
      // [colour] the state is a shape and a word: every status has words, and the five states drawn are five different marks.
      const marks = await page.evaluate(() => [...document.querySelectorAll('[data-testid=monitor-row] .vz-status')].map((s) => { const b = getComputedStyle(s, '::before'); return { state: s.dataset.state ?? '', words: s.innerText.trim(), shape: [b.width, b.height, b.borderTopWidth, b.borderRadius, b.transform, b.clipPath, b.backgroundImage, b.borderLeftWidth].join('|') } }))
      check('[colour] every state in the list is a mark and words in ink, never colour alone: each has its word, and the marks differ in shape where the states differ', marks.every((m) => m.words.length > 5) && new Set(marks.map((m) => m.shape)).size === new Set(marks.map((m) => m.state)).size && (await page.evaluate(() => [...document.querySelectorAll('[data-testid=monitor-row] .vz-status')].every((s) => getComputedStyle(s).color === getComputedStyle(document.body).color))), JSON.stringify(marks.map((m) => [m.state, m.words.slice(0, 20)])))
      check('the caption and the head say how many and in what order', (await text(page, '[data-testid=monitors-caption]')) === '5 of 11 monitors need attention, firing first.' && /^11 monitors, 2 firing\.\s*Checked (just now|\d+ (s|min) ago)\.$/.test(await text(page, '[data-testid=monitors-sub]')), `${await text(page, '[data-testid=monitors-caption]')} | ${await text(page, '[data-testid=monitors-sub]')}`)
      check('the nav marks Monitors as the current section; the page is titled', (await page.evaluate(() => document.querySelector('nav.vz-nav a[aria-current=page]')?.textContent)) === 'Monitors' && (await page.title()) === 'Monitors · viz')
      await page.click('[data-testid=monitors-text] summary')
      const digest = await page.waitForSelector('[data-testid=monitors-digest]').then((e) => e.textContent())
      check('the text form carries the same facts as the rows', digest.startsWith('5 of 11 monitors need attention, firing first.\nCheckout 5xx ratio: Firing since') && digest.includes('Catalog p99 latency: Silenced until') && digest.split('\n').length === 6, digest.slice(0, 160))
      await axe(page, 'monitors list', check)
      await page.click('[data-filter=silenced]')
      await page.waitForFunction(() => document.querySelectorAll('[data-testid=monitor-row]').length === 1)
      check('"Silenced" asks the API for filter=silenced and keeps it in the address', w.sent.some((r) => /filter=silenced$/.test(r.url)) && new URL(page.url()).searchParams.get('filter') === 'silenced' && (await text(page, '[data-testid=monitors-caption]')) === '1 of 11 monitors are silenced, firing first.')
      await page.click('[data-filter=all]')
      await page.waitForFunction(() => document.querySelectorAll('[data-testid=monitor-row]').length === 11)
      const all = await page.evaluate(() => [...document.querySelectorAll('[data-testid=monitor-row]')].map((tr) => tr.dataset.state))
      check('"All" lists every monitor, attention first and the quiet last', all.join(',') === 'firing,no_data,error,firing,pending,ok,ok,ok,ok,ok,ok', all.join(','))
      await page.reload()
      await page.waitForFunction(() => document.querySelectorAll('[data-testid=monitor-row]').length === 11)
      check('a reload keeps the filter', new URL(page.url()).searchParams.get('filter') === 'all')
      // M-B1 (review round 4): the chart drawn out of sight once the list is idle (charts/warm.ts) leaves nothing behind.
      await page.waitForTimeout(2500)
      const warm = await page.evaluate(() => ({ el: document.querySelectorAll('.vz-chart').length, stored: Object.keys(sessionStorage).filter((k) => k.startsWith('vz-series8:')), focus: document.activeElement === document.body || !document.activeElement?.closest('.vz-chart') }))
      check('[warm] the chart warmed up when the list is idle leaves no chart, no stored colour map and no focus in the page', warm.el === 0 && warm.stored.length === 0 && warm.focus, JSON.stringify(warm))
      check('no script error on the list', errors.length === 0, errors.join(' | '))
      await ctx.close()
    }

    // ------------------------------------------------ its states
    if (want('states')) {
      await hook('reset=1')
      const { ctx, page } = await newPage()
      await hook('empty=1')
      await page.goto(`${APP}/monitors`)
      await page.waitForSelector('[data-testid=monitors-first-run]')
      check('no monitors at all: a first run that says what a monitor is and, truthfully, that this app cannot make one', /cannot make a monitor yet/.test(await text(page, '[data-testid=monitors-first-run]')) && !(await page.$('[data-testid=monitors-filter]')))
      check('[o7] the first run is sentences, not a numbered list of one step', !(await page.$('[data-testid=monitors-first-run] ol')))
      await hook('empty=0')
      await hook('fail=list&status=503')
      await page.reload()
      await page.waitForSelector('[data-testid=monitors-error]')
      check('the list cannot be read: what happened and what to do in the reader\'s words, the button that does it, and last what the server said', (await text(page, '[data-testid=monitors-error]')) === 'viz is busyThis page tries again by itself.Try againunavailable, HTTP 503: the ruler did not answer in time; nothing was changed', await text(page, '[data-testid=monitors-error]'))
      await page.click('[data-testid=monitors-error] [data-testid=try-again]')
      await page.waitForSelector('[data-testid=monitor-row]')
      check('Try again reads the list', (await page.$$('[data-testid=monitor-row]')).length === 5)
      await hook('delay=1500&route=list')
      // Timed in the page, from the request to the line's appearance, so the harness's own waits are not in it.
      await page.addInitScript(() => {
        const wait = (window.__wait = { asked: 0, shown: 0 }), real = window.fetch
        window.fetch = (...a) => { if (!wait.asked && /\/api\/v1\/monitors\b/.test(String(a[0]?.url ?? a[0]))) wait.asked = performance.now(); return real(...a) }
        new MutationObserver(() => { if (!wait.shown && document.querySelector('[data-testid=monitors-progress]')) wait.shown = performance.now() }).observe(document, { childList: true, subtree: true })
      })
      await page.reload()
      await page.waitForSelector('[data-testid=monitors-progress]', { timeout: 5000 })
      const shownAfter = await page.evaluate(() => Math.round(window.__wait.shown - window.__wait.asked))
      check('waiting: after 400 ms a line says what is loading and for how long (no bar, no skeleton)', shownAfter >= 350 && /Loading monitors\.\s*\d\.\d s/.test(await text(page, '[data-testid=monitors-progress]')) && !(await page.$('[data-testid=monitors-progress] [role=progressbar]')), `${shownAfter} ms`)
      await page.waitForSelector('[data-testid=monitor-row]')
      await hook('delay=0&route=list')
      await page.goto(`${APP}/monitors?filter=silenced`)
      await page.waitForSelector('[data-testid=monitor-row]')
      await ctx.close()
      // No permission: a key without monitors:read.
      const k = await lib.contextWithKey(browser, READ)
      const p2 = await k.newPage()
      await p2.goto(`${KEYED}/monitors`)
      await p2.waitForSelector('[data-testid=monitors-error][data-kind=scope]')
      const np = await text(p2, '[data-testid=monitors-error]')
      check('no permission (403): what this key cannot read, the scope it needs, the scopes it has, the way to another key, and what the server said', np === 'Your key cannot read monitorsSign in with a key that has the monitors:read scope. Your key has read.Sign inforbidden, HTTP 403: API key lacks the monitors:read scope' && !!(await p2.$('[data-testid=failure-sign-in]')) && !(await p2.$('[data-testid=try-again]')), np)
      await axe(p2, 'monitors, no permission', check)
      await k.close()
    }

    // ------------------------------------------------ one monitor
    if (want('monitor')) {
      await hook('reset=1')
      const { ctx, page, errors } = await newPage()
      const w = watch(page)
      await page.goto(`${APP}/monitors`)
      await page.waitForSelector('[data-testid=monitor-row]')
      // [speed] M-B1: the monitor's page is drawn in the press's own task, from the list's row (read in a listener that runs after the page's).
      await page.evaluate(() => addEventListener('click', () => { window.__opened = { title: document.querySelector('[data-testid=monitor-title]')?.textContent ?? null, mark: !!document.querySelector('[data-testid=monitor-mark]'), list: !!document.querySelector('[data-testid=monitor-row]'), addressed: new URL(location.href).searchParams.get('id') !== null } }, { once: true }))
      await page.click(`[data-testid=open-${FIRING.id}]`)
      const opened = await page.evaluate(() => window.__opened)
      check('[speed] a press on a monitor in the list shows its name and state line in the press\'s own task, and the router\'s change of address comes after that frame', opened && opened.title === 'Checkout 5xx ratio' && opened.mark && !opened.list && !opened.addressed, JSON.stringify(opened))
      const shown = await page.waitForFunction(() => document.querySelector('[data-testid=monitor-title]')?.textContent.trim().length > 1 && document.querySelector('[data-testid=monitor-mark]'), null, { timeout: 5000 }).then(() => true, () => false)
      await page.waitForURL((u) => u.searchParams.get('id') === FIRING.id, { timeout: 5000 }).catch(() => {}) // the address changes after the frame that shows the page
      check('opening a monitor from the list shows its name and state from the list at once, at /monitors?id=…', shown && new URL(page.url()).searchParams.get('id') === FIRING.id && (await text(page, '[data-testid=monitor-title]')) === 'Checkout 5xx ratio')
      await settled(page)
      const now = await monitor('Checkout 5xx ratio')
      const state = await text(page, '[data-testid=monitor-state]')
      check('the state line: the critical mark and "Firing since HH:MM (duration)", the time the API gave', says(`Firing since ${at(now.firingSince)} \\(\\d+ (h|min)( \\d+ min)?\\)`, state) && (await page.evaluate(() => document.querySelector('[data-testid=monitor-mark]').dataset.state)) === 'critical', state)
      const sub = await text(page, '[data-testid=monitor-sub]')
      check('the sub-line: nobody has it, who was told and when, when it repeats, how fresh the page is', says(`Not acknowledged\\. Notified checkout-oncall \\(Slack #checkout-oncall\\) at ${at(now.alerts[0].lastNotifiedAt)}; repeats at ${at(now.alerts[0].nextRepeatAt)}\\. Updated (just now|\\d+ s ago)\\.`, sub), sub)
      await page.waitForFunction(() => document.querySelector('[data-testid=message-sent]')?.textContent.trim() !== 'Loading the message.', null, { timeout: 10000 }).catch(() => {})
      const def = await page.evaluate(() => Object.fromEntries([...document.querySelectorAll('[data-testid=monitor-definition] dt')].map((dt) => [dt.textContent, dt.nextElementSibling.textContent.replace(/\s+/g, ' ').trim()])))
      check('what it watches: message, description, runbook link, threshold as written, how long it must last, receiver, owner, last change', /^Checkout is failing \d+(\.\d+)?% of requests$/.test(def[Object.keys(def).find((k) => k.startsWith('Message at'))] ?? '') && def['Message template'] === 'Checkout is failing {{ $value | humanizePercentage }} of requests' && def.Threshold === '> 2%' && def['Fires after'] === '5 min' && def.Receiver === 'checkout-oncall (Slack #checkout-oncall)' && def.Owner === 'checkout' && says(`By viz_mockLee000000001, ${at(now.history.find((e) => e.kind === 'edited').at)}`, def.Changed) && (await page.getAttribute('[data-testid=runbook]', 'href')) === 'https://runbooks.example.com/checkout/5xx', JSON.stringify(def))
      // [message] The row is the ruler's own rendering (GET /api/v1/rules, as the ruler serves it) for the alert of the latest firing entry, word for word.
      {
        const q = new URLSearchParams([['type', 'alert'], ['rule_group[]', 'monitors/1m'], ['rule_name[]', 'Checkout 5xx ratio']])
        const rules = await fetch(`${MOCK}/api/v1/rules?${q}`, { headers: { authorization: 'Bearer e2e' } }).then((r) => r.json())
        const doc = await fetch(`${MOCK}/api/v1/monitors/${FIRING.id}`).then((r) => r.json())
        const fired = [...doc.history.entries].reverse().find((e) => e.kind === 'firing')
        const same = (a, b) => Object.keys(a).length === Object.keys(b).length && Object.keys(a).every((k) => a[k] === b[k])
        const live = rules.data.groups.flatMap((g) => g.rules).flatMap((r) => r.alerts).find((a) => same(a.labels, fired.labels))
        const row = await page.evaluate(() => ({ label: document.querySelector('[data-testid=message-label]')?.textContent.trim() ?? '', text: document.querySelector('[data-testid=message-sent]')?.textContent.trim() ?? '', source: document.querySelector('[data-testid=message-sent]')?.dataset.source ?? '' }))
        check('[message] the message row is the ruler\'s rendered summary for the alert of the latest firing entry, word for word, and says as of when, not that it was sent', !!live && row.text === live.annotations.summary && row.source === 'ruler' && says(`Message at ${at(Date.now(), 2)}`, row.label) && !/as sent/.test(row.label), JSON.stringify({ row, ruler: live?.annotations.summary }))
        const asked = w.sent.filter((r) => /\/api\/v1\/rules\?/.test(r.url))
        check('[message] the page asks the ruler for that one rule\'s alerts only (type=alert, its group and its name)', asked.length >= 1 && asked.every((r) => { const u = new URL(r.url); return u.searchParams.get('type') === 'alert' && u.searchParams.getAll('rule_name[]').join() === 'Checkout 5xx ratio' && u.searchParams.getAll('rule_group[]').join() === 'monitors/1m' }), asked.map((r) => r.url).join(' '))
        // Without the ruler's text (its read refused once), the row fills the template in here and says so; it never claims the ruler's words.
        await hook('fail=rules&status=503&count=1')
        const p3 = await ctx.newPage()
        await p3.goto(`${APP}/monitors?id=${FIRING.id}`)
        await p3.waitForFunction(() => ['here', 'ruler'].includes(document.querySelector('[data-testid=message-sent]')?.dataset.source), null, { timeout: 10000 }).catch(() => {})
        const own = await p3.evaluate(() => ({ label: document.querySelector('[data-testid=message-label]')?.textContent.trim() ?? '', text: document.querySelector('[data-testid=message-sent]')?.textContent.trim() ?? '', source: document.querySelector('[data-testid=message-sent]')?.dataset.source ?? '' }))
        check('[message] when the ruler\'s rendering cannot be read, the row is the template filled in here, and says that it is an estimate from the firing entry\'s value', own.source === 'here' && says(`Message, estimated from the value at ${at(fired.at)}`, own.label) && /^Checkout is failing \d+(\.\d)?% of requests$/.test(own.text), JSON.stringify(own))
        await p3.close()
      }
      const chart = await page.evaluate(() => { const svg = document.querySelector('[data-testid=monitor-chart] svg.vz-plot'); return { lines: svg?.querySelectorAll('.vz-line').length ?? 0, threshold: !!svg?.querySelector('.vz-threshold'), markers: svg?.querySelectorAll('.vz-marker').length ?? 0, words: svg?.textContent ?? '' } })
      // The incident is up to 3 h 8 min ago and the chart shows 3 h: a marker is drawn when its instant is in the window asked for. A firing
      // that has only begun has no room for its words (the chart cuts them to "Firing").
      const span = new URLSearchParams(w.sent.find((r) => /query_range$/.test(r.url)).body)
      const drawn = [['Above', now.activeAt], ['Fired', now.firingSince]].filter(([, t]) => t >= Number(span.get('start')) * 1000 && t <= Number(span.get('end')) * 1000)
      const firingWords = Date.now() - now.firingSince > 60 * 60_000 ? `Firing since ${at(now.firingSince)}` : `Firing( since ${at(now.firingSince)})?`
      check('the query is drawn with the system\'s chart, the threshold as a labelled line, the two markers (above the threshold, fired: the chart drops the later word where they collide; one from before the chart\'s range is not drawn) and the firing span', chart.lines >= 1 && chart.threshold && chart.markers === drawn.length && chart.words.includes('> 2% threshold') && (drawn.length === 0 || new RegExp(`${drawn[0][0]} ${at(drawn[0][1])}`).test(chart.words)) && new RegExp(firingWords).test(chart.words), JSON.stringify({ ...chart, drawn }))
      const units = await page.evaluate(() => ({ ticks: [...document.querySelectorAll('[data-testid=monitor-chart] svg.vz-plot text')].map((t) => t.textContent), head: document.querySelector('[data-testid=monitor-chart] thead')?.textContent ?? '', last: document.querySelector('[data-testid=monitor-chart] tbody td[data-c=last]')?.textContent ?? '' }))
      check('[unit] the monitor\'s chart is in the query\'s unit, as the list, the threshold and the history are (M-M2): its axis and legend in %', units.ticks.some((t) => /%$/.test(t)) && /%/.test(units.head + units.last), JSON.stringify(units))
      const well = await page.evaluate(() => { const q = document.querySelector('[data-testid=monitor-query]'); return { sw: q.scrollWidth, cw: q.clientWidth, text: q.textContent } })
      check('[o6] the query is shown whole: it wraps, nothing of it behind a sideways scroll', well.sw <= well.cw + 1 && well.text === FIRING.query, JSON.stringify(well))
      // [o8] the value the monitor reports is its query's at the last evaluation (a whole minute), and the chart's last is the same query's at
      // the chart's last step. Up to a minute lies between the two, in which the first minutes of an incident move by points: each is held to its own instant.
      const agree = await page.evaluate(() => ({ alert: document.querySelector('[data-testid=alert-row] td:nth-child(3)')?.textContent.trim() ?? '', last: document.querySelector('[data-testid=monitor-chart] tbody td[data-c=last]')?.textContent.trim() ?? '' }))
      const pct = (t) => Number(t.replace('%', ''))
      const [start, end, step] = ['start', 'end', 'step'].map((k) => Number(span.get(k)))
      const minute = Math.floor(Date.now() / 60_000) * 60
      const truth = { evaluated: [await valueOf(FIRING.query, minute), await valueOf(FIRING.query, minute - 60)], drawn: await valueOf(FIRING.query, start + Math.floor((end - start) / step) * step) }
      const same = (shown, value) => Math.abs(pct(shown) - 100 * value) <= 0.051 // both are shown to one decimal
      check('[o8] the alert\'s value is its query\'s at the last evaluation, and the chart\'s last value the same query\'s at the chart\'s end (the mock reads its own series)', truth.evaluated.some((v) => same(agree.alert, v)) && same(agree.last, truth.drawn), JSON.stringify({ ...agree, ...truth }))
      const q = w.sent.filter((r) => /query_range$/.test(r.url))
      check('the chart asks query_range for the monitor\'s query over the last 3 h by default', q.length === 1 && new URLSearchParams(q[0].body).get('query') === FIRING.query && Number(new URLSearchParams(q[0].body).get('end')) - Number(new URLSearchParams(q[0].body).get('start')) >= 3 * 3600 - 60, q.map((r) => r.body.slice(0, 80)).join(' '))
      const alerts = await page.evaluate(() => [...document.querySelectorAll('[data-testid=alert-row] td')].map((td) => td.textContent.replace(/\s+/g, ' ').trim()))
      check('its alerts: labels, state with since, value, acknowledged', alerts[0].includes('service=checkout') && says(`Firing since ${at(now.firingSince)}`, alerts[1]) && alerts[3] === 'Nobody yet' && /^\d+(\.\d)?%$/.test(alerts[2]), JSON.stringify(alerts))
      const hist = await page.evaluate(() => [...document.querySelectorAll('[data-testid=history-line]')].map((l) => l.textContent.replace(/\s+/g, ' ').trim()))
      check('its history: transitions and notifications merged, newest first', hist.length === 10 && says(`${at(now.alerts[0].lastNotifiedAt)}Notified checkout-oncall in #checkout-oncall\\.`, hist[0]) && /Fired at \d+(\.\d)?%\./.test(hist[1]) && /Created by viz_mockDana00000001\.$/.test(hist.at(-1)), JSON.stringify(hist.slice(0, 3)))
      check('[n-o5] the history says the comparison in words: "Above 2% (8.4%)", never as its symbol', hist.some((h) => /Above 2% \(\d+(\.\d)?%\)\. Fires if it lasts 5 min\.$/.test(h)) && !hist.some((h) => /[<>]/.test(h)), JSON.stringify(hist.filter((h) => /Above|[<>]/.test(h))))
      await page.click('[data-testid=monitor-text] summary')
      const digest = await page.waitForSelector('[data-testid=monitor-digest]').then((e) => e.textContent())
      check('the text form carries the head\'s facts, the definition, the alerts and the history', digest.split('\n')[0] === `Checkout 5xx ratio. ${state}.` && digest.includes('Threshold: > 2% for 5 min.') && digest.includes('Message template: Checkout is failing {{') && digest.includes('Not acknowledged.') && digest.includes('History, newest first:'), digest.slice(0, 200))
      const explore = await page.getAttribute('[data-testid=open-in-explore]', 'href')
      check('"Open in Explore" carries the query and the range', new URL(explore, APP).pathname === '/explore' && new URL(explore, APP).searchParams.get('q') === FIRING.query && new URL(explore, APP).searchParams.get('from') === 'now-3h', explore)
      // The address changes before the chart is asked for again: wait for the request, or the old chart counts as settled.
      const asked = page.waitForRequest(/query_range$/)
      await page.click('[data-testid=range-controls] button:has-text("6 h")')
      await page.waitForFunction(() => new URL(location.href).searchParams.get('from') === 'now-6h')
      await asked
      await settled(page)
      check('the range control asks again and keeps the range in the address', w.sent.filter((r) => /query_range$/.test(r.url)).length === 2)
      await axe(page, 'a firing monitor', check)
      check('the page has no blue button: acknowledge is green, silence is cautionary in its menu', (await page.evaluate(() => document.querySelectorAll('main [data-tone=blue]').length)) === 0 && (await page.getAttribute('[data-testid=acknowledge]', 'data-tone')) === 'green')
      // The monitor in error, and the one without data.
      await page.goto(`${APP}/monitors?id=${M['Payments errors'].id}`)
      await page.waitForSelector('[data-testid=chart-error]')
      const refused = await text(page, '[data-testid=chart-error]')
      check('a monitor that cannot be checked: says so, shows its last error, what is wrong with its query and what that means, and offers no action', (await text(page, '[data-testid=monitor-state]')) === 'Cannot be checked' && (await text(page, '[data-testid=last-error]')).includes('unknown function') && /^The query has an error.*rate_over_time.*This query fails, so the monitor cannot be checked\./.test(refused) && (await text(page, '[data-testid=nothing-to-act]')) === 'You can acknowledge or silence this monitor when it fires.' && !(await page.$('[data-testid=acknowledge]')), refused)
      await page.goto(`${APP}/monitors?id=${M['Ingest batches stalled'].id}`)
      await page.waitForSelector('[data-testid=chart-empty]')
      check('a monitor without data: the state line says since when, the chart says the query returned nothing', new RegExp(`^No data, firing since ${at((await monitor('Ingest batches stalled')).firingSince)}`).test(await text(page, '[data-testid=monitor-state]')) && /no series/.test(await text(page, '[data-testid=chart-empty]')))
      await page.goto(`${APP}/monitors?id=mon_0000000000000000`)
      await page.waitForSelector('[data-testid=monitor-error]')
      check('an id no monitor has: says so, and leads back to the list', /^This monitor does not exist/.test(await text(page, '[data-testid=monitor-error]')) && !!(await page.$('[data-testid=to-list]')) && !(await page.$('[data-testid=try-again]')), await text(page, '[data-testid=monitor-error]'))
      check('no script error on the monitor pages', errors.length === 0, errors.join(' | '))
      await ctx.close()
    }

    // ------------------------------------------------ every way of deciding that a monitor fires
    if (want('kinds')) {
      await hook('reset=1')
      const { ctx, page, errors } = await newPage({ viewport: { width: 320, height: 900 } })
      const open = async (name) => {
        await page.goto(`${APP}/monitors?id=${M[name].id}`)
        await settled(page)
        return page.evaluate(() => ({
          chart: document.querySelector('[data-testid=monitor-chart]').dataset.state,
          title: document.querySelector('#chart-title').textContent.trim(),
          line: !!document.querySelector('[data-testid=monitor-chart] svg.vz-plot .vz-threshold'),
          series: document.querySelectorAll('[data-testid=monitor-chart] tbody tr[data-key]').length,
          decides: document.querySelector('[data-testid=chart-decides]')?.textContent.trim() ?? null,
          threshold: document.querySelector('[data-testid=threshold-text]')?.textContent.trim() ?? null,
        }))
      }
      const wide = async () => { const o = await overflow(page); return o.sw > o.iw ? [`${o.sw} px`] : [] }
      const detector = await open('Unusual traffic')
      check('[kinds] a detector\'s monitor: every series is drawn, no threshold is made up, and the page says what decides; its long rule wraps on a 320 px screen (APP-F17)', detector.chart === 'drawn' && detector.title === 'Query' && !detector.line && detector.series === 4 && /^This monitor compares each series with its own past, so there is no threshold to draw\./.test(detector.decides) && /^robust_z: 2 × /.test(detector.threshold) && (await wide()).length === 0, JSON.stringify({ ...detector, wide: await wide() }))
      const text320 = await page.evaluate(() => { const dd = [...document.querySelectorAll('[data-testid=monitor-definition] dt')].find((d) => d.textContent === 'Runbook').nextElementSibling; return { words: dd.textContent.trim(), links: dd.querySelectorAll('a').length } })
      check('[kinds] a runbook that is no web address is text, not a link', text320.words === 'Ask in the platform channel' && text320.links === 0, JSON.stringify(text320))
      const objective = await open('Orders availability')
      check('[kinds] an objective\'s monitor: what each check counts is drawn, and the page says that its error budget decides', objective.chart === 'drawn' && !objective.line && /^This monitor fires when an error budget is used up too fast/.test(objective.decides) && /^SLO 99\.9% over 30d/.test(objective.threshold) && (await wide()).length === 0, JSON.stringify({ ...objective, wide: await wide() }))
      const inQuery = await open('Failures anywhere')
      check('[kinds] a comparison that is part of the query: the page says so, and that only the series that pass it are drawn (none now)', inQuery.chart === 'empty' && inQuery.threshold === 'in the query' && inQuery.decides === 'The threshold is part of the query, so the chart shows only the series that pass it.' && (await wide()).length === 0, JSON.stringify({ ...inQuery, wide: await wide() }))
      const below = await open('Orders traffic is low')
      check('[kinds] "below": its threshold is drawn under the line, and nothing else has to be said', below.chart === 'drawn' && below.title === 'Query and threshold' && below.line && below.decides === null && below.threshold === '< 5/s' && (await wide()).length === 0, JSON.stringify({ ...below, wide: await wide() }))
      check('no script error', errors.length === 0, errors.join(' | '))
      await ctx.close()
    }

    // ------------------------------------------------ a notification that does not arrive (APP-F1)
    if (want('undelivered')) {
      await hook('reset=1')
      const { ctx, page, errors } = await newPage()
      await hook(`delivery=${encodeURIComponent('HTTP 405')}`)
      await page.goto(`${APP}/monitors?id=${FIRING.id}`)
      await settled(page)
      const now = await monitor('Checkout 5xx ratio')
      const entry = now.history.findLast((e) => e.kind === 'notified')
      const sub = await text(page, '[data-testid=monitor-sub]')
      const mark = await page.evaluate(() => document.querySelector('[data-testid=not-notified]')?.dataset.state ?? '')
      check('[undelivered] a notification that failed: the head says when and why, in words, when it is tried next, and what to do now, with the warning mark; never "Notified", though the API gives a lastNotifiedAt', entry.failed === 'HTTP 405' && now.alerts[0].lastNotifiedAt !== null && mark === 'warn' && says(`Could not notify checkout-oncall \\(Slack #checkout-oncall\\) at ${at(entry.at)}: the receiver refused it \\(HTTP 405\\); the next try is at ${at(now.alerts[0].nextRepeatAt)}\\. Nobody has been told\\. Tell them yourself, or correct the receiver\\. Not acknowledged\\. .*`, sub) && !/Notified/.test(sub), sub)
      const line = await page.evaluate(() => { const l = document.querySelector('[data-testid=history-line]'); return { words: l.querySelector('p').textContent, mark: l.querySelector('.vz-mark').dataset.state } })
      check('[undelivered] its history says so too, with the same mark', line.words === 'Could not notify checkout-oncall in #checkout-oncall: the receiver refused it (HTTP 405).' && line.mark === 'warn', JSON.stringify(line))
      await page.click('[data-testid=monitor-text] summary')
      const digest = await page.waitForSelector('[data-testid=monitor-digest]').then((e) => e.textContent())
      check('[undelivered] and so does the text form, in its first lines', /^Could not notify checkout-oncall/.test(digest.split('\n')[1]), digest.split('\n').slice(0, 2).join(' | '))
      await axe(page, 'a monitor whose notification failed', check)
      // In the list too, on its row, where the API says it there (D112): an on-call reads "Notifies …" as all is well.
      await hook(`d112=1&delivery=${encodeURIComponent('HTTP 405')}`)
      {
        const { ctx, page } = await newPage()
        await page.goto(`${APP}/monitors`)
        await page.waitForSelector('[data-testid=monitor-row]')
        const told = await page.evaluate(() => [...document.querySelectorAll('[data-testid=row-not-told]')].map((n) => ({ row: n.closest('tr').querySelector('a').textContent.trim(), mark: n.dataset.state, words: n.textContent.trim() })))
        check('[undelivered] the list says it on the row of each monitor that fires, with the mark, and on no other', told.length === 3 && told.every((t) => t.mark === 'warn' && t.words.startsWith('Could not notify ')) && told[0].row === 'Checkout 5xx ratio' && told[0].words === 'Could not notify checkout-oncall (Slack #checkout-oncall): the receiver refused it (HTTP 405)', JSON.stringify(told))
        await ctx.close()
      }
      await hook('reset=1')
      await hook('delivery=waiting')
      await page.click('[data-testid=refresh]')
      await page.waitForFunction(() => /has not arrived yet/.test(document.querySelector('[data-testid=monitor-sub]')?.textContent ?? ''))
      check('[undelivered] one without an answer yet is said to be on its way, not to have arrived', says(`Not acknowledged\\. Notifying checkout-oncall \\(Slack #checkout-oncall\\) since ${at(entry.at)}; it has not arrived yet\\. .*`, await text(page, '[data-testid=monitor-sub]')) && !(await page.$('[data-testid=not-notified]')), await text(page, '[data-testid=monitor-sub]'))
      // Opened from the list there is a frame, or a slow answer, with the list's row alone: today's API has no word there on whether it arrived.
      await hook(`delivery=${encodeURIComponent('HTTP 405')}`)
      await page.goto(`${APP}/monitors`)
      await page.waitForSelector('[data-testid=monitor-row]')
      await hook('delay=1500&route=get&count=1')
      await page.click(`[data-testid=open-${FIRING.id}]`)
      await page.waitForFunction(() => document.querySelector('[data-testid=monitor-sub]')?.textContent.trim())
      const early = await text(page, '[data-testid=monitor-sub]')
      await page.waitForSelector('[data-testid=not-notified]')
      check('[undelivered] until the monitor\'s own answer the head claims nothing about it', /Notifies checkout-oncall/.test(early) && !/Notified/.test(early), early)
      // On a phone what is said of the notification is a line longer than what the list knows: its room is kept, and nothing under it moves.
      await hook('reset=1')
      {
        const { ctx, page } = await newPage({ viewport: { width: 400, height: 800 } })
        await page.goto(`${APP}/monitors`)
        await page.waitForSelector('[data-testid=monitor-row]')
        await hook('delay=1500&route=get&count=1')
        await page.click(`[data-testid=open-${FIRING.id}]`)
        await page.waitForFunction(() => /Notifies/.test(document.querySelector('[data-testid=monitor-sub]')?.textContent ?? ''))
        const top = () => page.evaluate(() => Math.round(document.querySelector('.vz-split').getBoundingClientRect().top + scrollY))
        await page.waitForSelector('.vz-split') // the body comes a frame after the head
        const before = await top()
        await page.waitForFunction(() => /Notified/.test(document.querySelector('[data-testid=monitor-sub]')?.textContent ?? ''))
        check('[undelivered] at 400 px nothing under the head moves when the monitor\'s own answer says who was notified', (await top()) === before, `${before} -> ${await top()}`)
        await ctx.close()
      }
      await hook(`delivery=${encodeURIComponent('HTTP 405')}`)
      // An address nothing can arrive at, said by the API before anything fires.
      await hook('reset=1')
      await hook('d112=1&problem=nobody%20listens%20there')
      await page.goto(`${APP}/monitors?id=${(await ids())['Checkout pod memory'].id}`)
      await page.waitForSelector('[data-testid=not-notified]')
      const nowhere = await page.evaluate(() => ({ mark: document.querySelector('[data-testid=not-notified]').dataset.state, words: document.querySelector('[data-testid=monitor-sub]').textContent.trim() }))
      check('[undelivered] a receiver whose address the API finds fault with: said on the page of a monitor that is quiet, with the warning mark, and not also "Notifies …"', nowhere.mark === 'warn' && /\(Slack #[\w-]+\): nobody listens there\./.test(nowhere.words) && !/Notifies/.test(nowhere.words), JSON.stringify(nowhere))
      check('no script error', errors.length === 0, errors.join(' | '))
      await hook('reset=1')
      await ctx.close()
    }

    // ------------------------------------------------ acknowledge
    if (want('ack')) {
      await hook('reset=1')
      const { ctx, page } = await newPage()
      const w = watch(page)
      await page.goto(`${APP}/monitors?id=${FIRING.id}`)
      await settled(page)
      const before = await facts(page)
      const reads = () => w.sent.filter((r) => r.method === 'GET' && r.url.endsWith(`/api/v1/monitors/${FIRING.id}`)).length
      const readsBefore = reads()
      await page.click('[data-testid=acknowledge]')
      await page.waitForSelector('[data-testid=ack-done]')
      const done = await text(page, '[data-testid=ack-done-words]')
      const post = writes(w)
      const acked = await monitor('Checkout 5xx ratio')
      check('Acknowledge sends one POST …/acknowledge for every firing alert (no fingerprint, no dryRun)', post.length === 1 && post[0].url.endsWith(`/api/v1/monitors/${FIRING.id}/acknowledge`) && post[0].body === '{}', JSON.stringify(post.map((p) => [p.url, p.body])))
      check('it is replaced in place by what is now true, who and when, with the way to take it back, which has the focus', says(`Acknowledged by you at ${at(acked.acknowledged.at)}`, done) && (await page.evaluate(() => document.activeElement?.dataset.testid)) === 'unacknowledge', `${done} / ${await page.evaluate(() => document.activeElement?.dataset.testid)}`)
      await page.waitForFunction((n) => document.querySelectorAll('[data-testid=history-line]').length > n, before.history.length)
      const after = await facts(page)
      check('the page is read again after the write: the state line keeps its words and takes the acknowledged mark; the alert and the history say who', reads() > readsBefore && after.state === before.state && after.mark === 'ack' && after.alerts[0].includes('By you at') && /Acknowledged by you\. Repeat notifications stop until it resolves\./.test(after.history[0]) && /no repeats while it is acknowledged/.test(await text(page, '[data-testid=monitor-sub]')), JSON.stringify([after.mark, after.history[0], after.alerts[0]]))
      await page.click('[data-testid=unacknowledge]')
      await page.waitForSelector('[data-testid=acknowledge]')
      await page.waitForFunction(() => /removed the acknowledgement/.test(document.querySelector('[data-testid=history-line]')?.textContent ?? ''))
      const back = await facts(page)
      check('Remove acknowledgement brings Acknowledge back, focused, the critical mark back, and the history says so', back.mark === 'critical' && (await page.evaluate(() => document.activeElement?.dataset.testid)) === 'acknowledge' && writes(w).at(-1).url.endsWith('/unacknowledge'))
      // The list says both facts in the row once someone has it.
      await page.click('[data-testid=acknowledge]')
      await page.waitForSelector('[data-testid=ack-done]')
      await page.goto(`${APP}/monitors`)
      await page.waitForSelector('[data-testid=monitor-row]')
      const row = await page.evaluate((id) => document.querySelector(`[data-monitor="${id}"] [data-testid=monitor-state]`).textContent, FIRING.id)
      check('the list then says "Acknowledged, firing since …" with the neutral mark, and puts it after what nobody has', says(`Acknowledged, firing since ${at(acked.firingSince)}`, row) && (await page.evaluate((id) => document.querySelector(`[data-monitor="${id}"] .vz-status`).dataset.state, FIRING.id)) === 'ack', row)
      await ctx.close()
    }

    // ------------------------------------------------ where the silence menu opens (review round 4, M-B2)
    if (want('menuplace')) {
      await hook('reset=1')
      // 640, 1024 and 1500 px with a mouse, and 200% zoom (a 1500 x 900 window at device scale 2: 750 x 450 CSS px).
      const sizes = [['640 px', { viewport: { width: 640, height: 900 } }], ['1024 px', { viewport: { width: 1024, height: 900 } }], ['1500 px', { viewport: { width: 1500, height: 900 } }], ['200% zoom', { viewport: { width: 750, height: 450 }, deviceScaleFactor: 2 }]]
      for (const [name, opts] of sizes) {
        const { ctx, page } = await newPage(opts)
        await page.goto(`${APP}/monitors?id=${FIRING.id}`)
        await settled(page)
        await page.click('[data-testid=silence]')
        await page.waitForSelector('[data-testid=silence-menu][data-open]')
        await sleep(150)
        const m = await page.evaluate(() => { const r = document.querySelector('[data-testid=silence-menu]').getBoundingClientRect(); const d = document.documentElement; return { left: Math.round(r.left), right: Math.round(r.right), cw: d.clientWidth, sw: d.scrollWidth, iw: innerWidth, sx: scrollX } })
        // A press at the window's right edge scrolls nothing sideways either (the page has no width to scroll into).
        await page.evaluate(() => scrollTo(10000, scrollY))
        const sx = await page.evaluate(() => scrollX)
        check(`[menu] at ${name} the silence menu opens inside the window: no sideways scroll with it open, its right edge at or inside the window's`, m.right <= m.cw && m.left >= 0 && m.sw <= m.cw && sx === 0, JSON.stringify({ ...m, sx }))
        await ctx.close()
      }
      // With a coarse pointer above the sheet's width the menu opens past the 44 px hit areas of the buttons beside and above it: a tap
      // at the edge of Acknowledge's or Silence…'s area with the menu open is still theirs (fifth review, n-o8: it lay 2 px into both).
      for (const width of [700, 1024, 1500]) {
        const { ctx, page } = await newPage({ viewport: { width, height: 940 }, hasTouch: true })
        await page.goto(`${APP}/monitors?id=${FIRING.id}`)
        await settled(page)
        await page.tap('[data-testid=silence]')
        await page.waitForSelector('[data-testid=silence-menu][data-open]')
        await sleep(150)
        const o = await page.evaluate(() => {
          const menu = document.querySelector('[data-testid=silence-menu]').getBoundingClientRect()
          const touch = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--control-touch'))
          const reach = (s) => { const r = document.querySelector(s).getBoundingClientRect(); const w = Math.max(r.width, touch); const cx = r.left + r.width / 2; const cy = r.top + r.height / 2; return { left: cx - w / 2, right: cx + w / 2, top: cy - touch / 2, bottom: cy + touch / 2 } }
          const into = (a) => Math.max(0, Math.min(menu.right, a.right) - Math.max(menu.left, a.left)) > 0 ? Math.max(0, Math.min(menu.bottom, a.bottom) - Math.max(menu.top, a.top)) : 0
          return { coarse: matchMedia('(pointer: coarse)').matches, menuTop: Math.round(menu.top), ack: into(reach('[data-testid=acknowledge]')), silence: into(reach('[data-testid=silence]')) }
        })
        check(`[menu] at ${width} px with a coarse pointer the open silence menu lies outside the 44 px hit areas of Acknowledge and Silence…`, o.coarse && o.ack === 0 && o.silence === 0, JSON.stringify(o))
        await ctx.close()
      }
    }

    // ------------------------------------------------ silence and undo
    if (want('silence')) {
      await hook('reset=1')
      const { ctx, page } = await newPage()
      const w = watch(page)
      await page.goto(`${APP}/monitors?id=${FIRING.id}`)
      await settled(page)
      await page.click('[data-testid=silence]')
      await page.waitForSelector('[data-testid=silence-menu][data-open]')
      const note = await text(page, '.vz-menu-note')
      check('Silence… opens a menu of durations with what will happen and a yellow button that says the choice; nothing is sent yet', new RegExp(`^No notifications until ${at(Date.now() + 3_600_000, 1)}\\.`).test(note) && (await text(page, '[data-testid=silence-confirm]')) === 'Silence for 1 h' && (await page.getAttribute('[data-testid=silence-confirm]', 'data-tone')) === 'yellow' && writes(w).length === 0, note)
      await page.click('[data-duration="15m"]')
      check('choosing a row moves the tick and the button\'s words only', (await text(page, '[data-testid=silence-confirm]')) === 'Silence for 15 min' && writes(w).length === 0)
      await page.click('[data-testid=silence-confirm]')
      await page.waitForSelector('[data-testid=undo]')
      await page.waitForFunction(() => /\d s\.$/.test(document.querySelector('[data-testid=undo-window]')?.textContent ?? ''))
      const answer = await answerTo(w, '/silence')
      const until = at(answer.silences[0].endsAt)
      const windowWords = await text(page, '[data-testid=undo-window]')
      check('[undo] Silence for 15 min sends the duration; the answer\'s undo token is offered as Undo, focused, for its window', JSON.parse(writes(w)[0].body).duration === '15m' && !!answer.undoToken && (await page.evaluate(() => document.activeElement?.dataset.testid)) === 'undo' && says('You can undo this for (5\\d|60) s\\.', windowWords), windowWords)
      check('it is replaced in place by "Silenced by you until HH:MM"', says(`Silenced (by you )?until ${until}`, await text(page, '[data-testid=silence-done-words]')), await text(page, '[data-testid=silence-done-words]'))
      await page.waitForFunction(() => /Silenced by you/.test(document.querySelector('[data-testid=history-line]')?.textContent ?? ''))
      check('after the re-read the state line takes the silenced mark and the history says who', (await facts(page)).mark === 'silenced' && says(`Silenced by you until ${until}`, await text(page, '[data-testid=silence-done-words]')))
      const sub = await text(page, '[data-testid=monitor-sub]')
      check('[n-o1] silenced, not acknowledged: the line under the state says no repeats while it is silenced, and until when; not that someone has it', new RegExp(`no repeats while it is silenced \\(until ${until}\\)\\.`).test(sub) && !/someone has it/.test(sub), sub)
      await page.click('[data-testid=undo]')
      await page.waitForSelector('[data-testid=silence]')
      const undoReq = writes(w).at(-1)
      check('[undo] Undo sends the token of that call, and the silence is gone: Silence… is back, focused', undoReq.url.endsWith('/api/v1/monitors/silences/undo') && JSON.parse(undoReq.body).undoToken === answer.undoToken && (await page.evaluate(() => document.activeElement?.dataset.testid)) === 'silence', undoReq.body)
      await page.waitForFunction(() => /You undid the silence/.test(document.querySelector('[data-testid=history-line]')?.textContent ?? ''))
      check('the history says it was undone, and the state line has the critical mark again', (await facts(page)).mark === 'critical')
      // After the API's window: 410, explained.
      await page.click('[data-testid=silence]')
      await page.click('[data-testid=silence-confirm]')
      await page.waitForSelector('[data-testid=undo]')
      const late = await answerTo(w, '/silence', 2)
      await hook('advance=61000')
      await page.click('[data-testid=undo]')
      await page.waitForSelector('[data-testid=action-failure]')
      const f = await text(page, '[data-testid=action-failure]')
      check('[undo] Undo after the API\'s window: said once, in the app\'s words and the page\'s times (M-M1): that it is too late and when the silence ends; no ISO time, no advice the app cannot follow; Undo is gone', new RegExp(`^Too late to undo: the silence ends at ${at(late.silences[0].endsAt)}\\.`).test(f) && !/\d{4}-\d\d-\d\dT|expire the silence/.test(f) && !(await page.$('[data-testid=undo]')) && !!(await page.$('[data-testid=silence-done]')) && !(await page.$('[data-testid=undo-closed]')), f)
      await ctx.close()
      // The window closing by this tab's clock: Undo goes away by itself, and the page says when it closed.
      await hook('reset=1')
      const c2 = await browser.newContext({ viewport: { width: 1440, height: 900 } })
      const p2 = await c2.newPage()
      await p2.clock.install({ time: Date.now() }) // the suite's time (clock.cjs), not the machine's
      const w2 = watch(p2)
      await p2.goto(`${APP}/monitors?id=${FIRING.id}`)
      await settled(p2)
      await p2.click('[data-testid=silence]')
      await p2.click('[data-testid=silence-confirm]')
      await p2.waitForSelector('[data-testid=undo]')
      await p2.clock.fastForward(30_000)
      await sleep(400)
      const mid = !!(await p2.$('[data-testid=undo]'))
      const closed = await answerTo(w2, '/silence')
      await p2.clock.fastForward(31_000)
      await p2.waitForSelector('[data-testid=undo-closed]', { timeout: 5000 }).catch(() => {})
      check('[undo] Undo is offered inside its 60 s and not after: then the page says when the silence ends and that it stays', mid && !(await p2.$('[data-testid=undo]')) && says(`The silence ends at ${at(closed.silences[0].endsAt)} and can no longer be undone here\\.`, await text(p2, '[data-testid=undo-closed]')), `${mid} ${await text(p2, '[data-testid=undo-closed]')}`)
      await c2.close()
    }

    // ------------------------------------------------ a write that fails
    if (want('failure')) {
      await hook('reset=1')
      const { ctx, page } = await newPage()
      await page.goto(`${APP}/monitors?id=${FIRING.id}`)
      await settled(page)
      const before = await facts(page)
      await hook('fail=acknowledge&status=503')
      await page.click('[data-testid=acknowledge]')
      await page.waitForSelector('[data-testid=action-failure]')
      await sleep(600)
      const after = await facts(page)
      const f = await text(page, '[data-testid=action-failure]')
      check('[failed] a refused acknowledge: what is still so and why under the button, then what the server said, and nothing else on screen changed', /^Not acknowledged: viz did not answer in time\. Notifications go on\.\s*unavailable, HTTP 503: the ruler did not answer in time; nothing was changed/.test(f) && JSON.stringify(after) === JSON.stringify(before) && after.ack && !after.done, `${f} ${JSON.stringify(after) === JSON.stringify(before)}`)
      await page.click('[data-testid=action-retry]')
      await page.waitForSelector('[data-testid=ack-done]')
      check('Try again acknowledges, and the notice goes with no success message', !(await page.$('[data-testid=action-failure]')))
      await page.click('[data-testid=unacknowledge]')
      await page.waitForSelector('[data-testid=acknowledge]')
      await sleep(300)
      const b2 = await facts(page)
      await hook('fail=silence&status=500')
      await page.click('[data-testid=silence]')
      await page.click('[data-testid=silence-confirm]')
      await page.waitForSelector('[data-testid=action-failure]')
      await sleep(600)
      check('[failed] a refused silence: what is still so, no undo offered, nothing else changed', /^Not silenced: viz could not do it\. Notifications go on\./.test(await text(page, '[data-testid=action-failure]')) && !(await page.$('[data-testid=undo]')) && JSON.stringify(await facts(page)) === JSON.stringify(b2))
      await ctx.close()
    }

    // ------------------------------------------------ a write whose answer is lost
    if (want('lost')) {
      await hook('reset=1')
      const { ctx, page, errors } = await newPage()
      await page.goto(`${APP}/monitors?id=${FIRING.id}`)
      await settled(page)
      const failure = () => text(page, '[data-testid=action-failure-words]')
      // It never reached viz.
      await page.route('**/acknowledge', (r) => r.abort('connectionreset'))
      await hook('delay=1200&route=get&count=1')
      await page.click('[data-testid=acknowledge]')
      await page.waitForSelector('[data-testid=action-failure]')
      const unknown = await failure()
      check('[lost] an acknowledgement without an answer: whether it was done is not known, and the page says so and reads the monitor', unknown === 'viz did not answer, so it is not known whether the monitor is acknowledged. It is being read again.', unknown)
      await page.waitForFunction((was) => (document.querySelector('[data-testid=action-failure-words]')?.textContent ?? was) !== was, unknown, { timeout: 8000 }).catch(() => {})
      check('[lost] read again, it was not done: that is said, with Try again', (await failure()) === 'Not acknowledged: viz did not answer. Notifications go on.' && !!(await page.$('[data-testid=acknowledge]')) && !!(await page.$('[data-testid=action-retry]')), await failure())
      // It was done, and its answer is lost.
      await page.unroute('**/acknowledge')
      await page.route('**/acknowledge', async (r) => { await r.fetch(); await r.abort('connectionreset') })
      await page.click('[data-testid=action-retry]')
      const done = await page.waitForSelector('[data-testid=ack-done]', { timeout: 8000 }).then(() => true, () => false)
      await sleep(300)
      check('[lost] read again, it was done: the page says who has it, and nothing about a failure', done && !(await page.$('[data-testid=action-failure]')) && /^Acknowledged by you at/.test(await text(page, '[data-testid=ack-done-words]')), await failure())
      check('no script error', errors.length === 0, errors.join(' | '))
      await ctx.close()
    }

    // ------------------------------------------------ a key that may not act
    if (want('noack')) {
      await hook('reset=1', KEYED_MOCK)
      const KM = await ids(KEYED_MOCK)
      const k = await lib.contextWithKey(browser, MONREAD)
      const page = await k.newPage()
      const w = watch(page)
      await page.goto(`${KEYED}/monitors?id=${KM['Checkout 5xx ratio'].id}`)
      await settled(page)
      const why = await text(page, '[data-testid=act-why]')
      check('[scope] without monitors:ack the page says which key could act, before any press', why === 'To acknowledge or silence, sign in with a key that has the monitors:ack scope.' && (await page.getAttribute('[data-testid=acknowledge]', 'aria-disabled')) === 'true' && (await page.getAttribute('[data-testid=silence]', 'aria-disabled')) === 'true', why)
      // A press as a person makes it: the controls are focusable and pressable (aria-disabled, not disabled).
      await page.click('[data-testid=acknowledge]', { force: true })
      await page.click('[data-testid=silence]', { force: true })
      await page.focus('[data-testid=acknowledge]')
      await page.keyboard.press('Enter')
      await sleep(500)
      check('[scope] pressing them sends nothing and opens nothing', writes(w).length === 0 && !(await page.$('[data-testid=silence-menu][data-open]')) && !(await page.$('[data-testid=action-failure]')), JSON.stringify(writes(w)))
      await page.keyboard.press('Control+k')
      await page.waitForSelector('dialog.palette[open]')
      const cmds = await page.evaluate(() => [...document.querySelectorAll('dialog.palette [role=option], dialog.palette [role=menuitem]')].map((e) => e.textContent))
      check('[scope] the command palette does not offer them either', !cmds.some((c) => /Acknowledge this monitor|Silence this monitor/.test(c)), cmds.join(' | '))
      await k.close()
    }

    // ------------------------------------------------ superseded reads
    if (want('superseded')) {
      await hook('reset=1')
      const { ctx, page } = await newPage()
      await page.goto(`${APP}/monitors?id=${FIRING.id}`)
      await settled(page)
      await page.evaluate(() => { window.__marks = []; const rec = () => { const m = document.querySelector('[data-testid=monitor-mark]')?.dataset.state; if (m && window.__marks.at(-1) !== m) window.__marks.push(m) }; new MutationObserver(rec).observe(document.body, { subtree: true, attributes: true, childList: true }); rec() })
      const w = watch(page)
      const t0 = Date.now()
      await hook('delay=3000&route=get&count=1')
      await page.click('[data-testid=refresh]') // a read of the monitor before it is acknowledged, answered 3 s later
      await sleep(150)
      await page.click('[data-testid=acknowledge]')
      await page.waitForFunction(() => /Acknowledged by you/.test(document.querySelector('[data-testid=history-line]')?.textContent ?? '')) // the read after the write, answered at once
      await sleep(3500) // the read from before the write has answered too
      const marks = await page.evaluate(() => window.__marks)
      const gets = w.sent.filter((r) => r.method === 'GET' && r.url.endsWith(`/api/v1/monitors/${FIRING.id}`)).map((r) => r.at - t0)
      const done = (await facts(page))
      check('[superseded] a read that started before the acknowledgement and answered after it is not painted: the mark goes critical to acknowledged, never back, and the page still says who acknowledged it', marks.join(',') === 'critical,ack' && done.mark === 'ack' && /Acknowledged by you/.test(done.history[0]) && gets.length >= 2, `${marks.join(',')}; reads sent at ${gets.join(', ')} ms; ${done.history[0]}`)
      await hook('delay=0&route=get')
      await ctx.close()
    }

    // ------------------------------------------------ the pages read again by themselves (APP-N1, APP-F3), and the next action need not wait (APP-F10)
    if (want('again')) {
      await hook('reset=1')
      const { ctx, page, errors } = await newPage()
      await page.clock.install({ time: Date.now() }) // the suite's time (clock.cjs), not the machine's
      const w = watch(page)
      const until = async (what) => { for (let i = 0; i < 100; i++) { if (await what()) return true; await sleep(50) } return false }
      const lists = () => w.sent.filter((r) => /\/api\/v1\/monitors\?filter=attention$/.test(r.url)).length
      const stateOf = (id) => page.evaluate((id) => document.querySelector(`[data-monitor="${id}"] [data-testid=monitor-state]`)?.textContent ?? '', id)
      await page.goto(`${APP}/monitors`)
      await page.waitForSelector('[data-testid=monitor-row]')
      await page.focus(`[data-testid=open-${SILENCED.id}]`)
      await page.evaluate(() => { window.__waits = 0; new MutationObserver(() => { if (document.querySelector('[data-testid=monitors-progress], main [aria-busy=true]')) window.__waits++ }).observe(document, { childList: true, subtree: true, attributes: true }) })
      // Somebody else acknowledges it.
      await fetch(`${MOCK}/api/v1/monitors/${FIRING.id}/acknowledge`, { method: 'POST', body: '{}' })
      await hook('delay=1200&route=list&count=1')
      const n = lists()
      await page.clock.fastForward(31_000)
      const seen = await until(async () => /^Acknowledged/.test(await stateOf(FIRING.id)))
      const kept = await page.evaluate(() => ({ focus: document.activeElement?.dataset.testid ?? '', waits: window.__waits }))
      check('[again] the list is read again by itself after 30 s: what somebody else did is on screen without a press, with one request; nobody was made to wait for it, and the row that had the focus has it', seen && lists() === n + 1 && kept.waits === 0 && kept.focus === `open-${SILENCED.id}`, JSON.stringify({ seen, asked: lists() - n, ...kept }))
      await lib.seen(page, false)
      await page.clock.fastForward(300_000)
      await sleep(400)
      const hidden = lists() - n - 1
      await lib.seen(page, true)
      const once = await until(() => lists() > n + 1)
      await sleep(400)
      check('[again] a hidden page asks nothing, and is read at once when it is looked at again', hidden === 0 && once && lists() === n + 2, JSON.stringify({ hidden, afterwards: lists() - n - 1 }))

      // One monitor: its facts and its chart are of one moment.
      await hook('reset=1')
      await page.goto(`${APP}/monitors?id=${FIRING.id}`)
      await settled(page)
      const gets = () => w.sent.filter((r) => r.method === 'GET' && r.url.endsWith(`/api/v1/monitors/${FIRING.id}`)).length
      const ends = () => w.sent.filter((r) => /query_range$/.test(r.url)).map((r) => Number(new URLSearchParams(r.body).get('end')))
      const age = () => text(page, '[data-testid=chart-meta]')
      const [g1, e1] = [gets(), ends()]
      const series = await page.evaluate(() => { const b = document.querySelector('[data-testid=monitor-chart] tbody .vz-series'); b?.focus(); return b?.textContent ?? null })
      await page.clock.fastForward(31_000)
      const both = await until(() => gets() > g1 && ends().length > e1.length)
      await until(async () => /just now| [0-5] s ago/.test(await age()))
      const focus = await page.evaluate(() => document.activeElement?.textContent ?? '')
      check('[again] a monitor and its chart are read again by themselves (APP-F3): the chart\'s range moved on with the clock, and its legend kept the focus', both && ends().at(-1) >= e1.at(-1) + 30 && series !== null && focus === series, JSON.stringify({ both, moved: ends().at(-1) - e1.at(-1), focus, series, age: await age() }))
      const e2 = ends().length
      const answered = Promise.all([/query_range$/, new RegExp(`/api/v1/monitors/${FIRING.id}$`)].map((u) => page.waitForResponse(u, { timeout: 8000 }).catch(() => {})))
      await page.click('[data-testid=refresh]')
      const pressed = await until(() => ends().length > e2)
      check('[again] Refresh reads the chart as well', pressed, `${ends().length - e2}`)
      // Its answers are here: the time to the next read runs from them, and the age on screen may still be that of the read before.
      await answered
      await sleep(300)
      // Somebody has the crosshair on the chart when the next answer comes.
      await until(async () => /just now| [0-5] s ago/.test(await age()))
      const plot = await page.locator('[data-testid=monitor-chart] svg.vz-plot').boundingBox()
      await page.clock.fastForward(26_000)
      await page.mouse.move(plot.x + plot.width / 2, plot.y + plot.height / 2)
      await page.mouse.move(plot.x + plot.width / 2 + 5, plot.y + plot.height / 2)
      const e3 = ends().length
      await page.clock.fastForward(5_000)
      await until(() => ends().length > e3)
      await sleep(700)
      const held = await age()
      await page.mouse.move(2, 2)
      const let_go = await until(async () => /just now| \d s ago/.test(await age()))
      check('[again] a chart somebody has the crosshair on is not drawn anew under them: its age says how old it is, and the newer one comes when they leave', ends().length === e3 + 1 && /3\d s ago/.test(held) && let_go, JSON.stringify({ asked: ends().length - e3, held, then: await age() }))
      await page.click('[data-testid=range-controls] button:has-text("6 h")')
      await settled(page)

      // The read after a write is slow: the next action does not wait for it.
      await hook('delay=4000&route=get')
      const began = Date.now()
      await page.click('[data-testid=acknowledge]')
      await page.waitForSelector('[data-testid=ack-done]', { timeout: 3000 }).catch(() => {})
      await page.click('[data-testid=silence]')
      await page.click('[data-testid=silence-confirm]').catch(() => {})
      const undo = await page.waitForSelector('[data-testid=undo]', { timeout: 2500 }).then(() => true, () => false)
      check('[again] Silence works at once after Acknowledge, while the monitor is still being read again (APP-F10)', undo && writes(w).length === 2 && Date.now() - began < 3500, `${Date.now() - began} ms, ${writes(w).length} writes`)
      await hook('reset=1')
      check('no script error', errors.length === 0, errors.join(' | '))
      await ctx.close()
    }

    // ------------------------------------------------ the network goes (APP-F2)
    if (want('offline')) {
      await hook('reset=1')
      for (const [what, path, sel] of [['the list', '/monitors', '[data-testid=monitor-row]'], ['a monitor', `/monitors?id=${FIRING.id}`, '[data-testid=history-line]']]) {
        const { ctx, page, errors } = await newPage()
        await page.clock.install({ time: Date.now() })
        const w = watch(page)
        await page.goto(`${APP}${path}`)
        await page.waitForSelector(sel)
        if (path !== '/monitors') await settled(page)
        const rows = (await page.$$(sel)).length
        await ctx.setOffline(true)
        await page.clock.fastForward(31_000)
        const said = await page.waitForSelector('[data-testid=offline-banner]', { timeout: 5000 }).then((e) => e.textContent(), () => null)
        await page.waitForSelector('[data-testid=not-updated]', { timeout: 3000 }).catch(() => {})
        const now = await page.evaluate((sel) => ({ rows: document.querySelectorAll(sel).length, alerts: [...document.querySelectorAll('[role=alert]')].map((a) => a.dataset.testid), old: document.querySelector('[data-testid=not-updated]')?.textContent ?? null, place: ['[data-testid=mock-banner]', '[data-testid=offline-banner]', 'h1'].map((s) => document.querySelector(s)?.getBoundingClientRect()).map((b) => (b ? [Math.round(b.top), Math.round(b.bottom)] : null)), chart: document.querySelector('[data-testid=monitor-chart]')?.dataset.state ?? null }), sel)
        const [mock, offline, title] = now.place
        check(`[offline] ${what} without a network: said once, in a banner at the top (under the mock's, over the title); what was on screen stays, with the warning mark and how old it is`, said !== null && now.rows === rows && now.alerts.join() === 'offline-banner' && /^Not updated for \d+ s$/.test(now.old ?? '') && !!offline && offline[0] >= mock[1] && offline[1] <= title[0] && now.chart !== 'failed', JSON.stringify({ said, rows, ...now }))
        if (path === '/monitors') await axe(page, 'monitors without a network', check)
        const n = w.sent.length
        await ctx.setOffline(false) // the browser says so, and the page tries at once
        const back = await page.waitForSelector('[data-testid=offline-banner]', { state: 'detached', timeout: 8000 }).then(() => true, () => false)
        await page.waitForSelector('[data-testid=not-updated]', { state: 'detached', timeout: 5000 }).catch(() => {})
        check(`[offline] … and when it is back the banner goes and ${what} is read again without a press`, said !== null && back && !(await page.$('[data-testid=not-updated]')) && w.sent.slice(n).some((r) => /\/api\/v1\/monitors/.test(r.url)), String(back))
        check('no script error', errors.length === 0, errors.join(' | '))
        await ctx.close()
      }
    }

    // ------------------------------------------------ what was read can no longer be read (APP-F5)
    if (want('gone')) {
      await hook('reset=1')
      const cases = [
        ['it was deleted', 404, 'not_found', 'gone', /^This monitor no longer exists: it has been deleted\. What you see is from \d\d:\d\d\.\s*See every monitor$/],
        ['the key was refused', 401, 'unauthorized', 'auth', /^Your key no longer works: it was disabled, rotated or deleted, or it has expired\. What you see is from \d\d:\d\d\.\s*Sign in$/],
        ['the key may no longer read it', 403, 'forbidden', 'scope', /^Your key may no longer read monitors\. What you see is from \d\d:\d\d\.\s*Sign in with another key$/],
      ]
      for (const [why, status, code, behind, words] of cases) {
        const { ctx, page } = await newPage()
        const w = watch(page)
        await page.goto(`${APP}/monitors?id=${FIRING.id}`)
        await settled(page)
        const lines = (await page.$$('[data-testid=history-line]')).length
        await page.route(`**/api/v1/monitors/${FIRING.id}`, (r) => r.fulfill({ status, contentType: 'application/json', body: JSON.stringify({ error: { code, message: 'no' } }) }))
        await page.click('[data-testid=refresh]')
        const banner = await page.waitForSelector('[data-testid=old-data]', { timeout: 5000 }).catch(() => null)
        const now = await page.evaluate(() => ({ behind: document.querySelector('[data-testid=old-data]')?.dataset.behind, title: document.querySelector('[data-testid=monitor-title]')?.textContent.trim(), lines: document.querySelectorAll('[data-testid=history-line]').length, acts: !!document.querySelector('[data-testid=acknowledge], [data-testid=silence]'), chart: document.querySelector('[data-testid=monitor-chart]')?.dataset.state, sub: document.querySelector('[data-testid=monitor-sub]')?.textContent ?? '' }))
        check(`[gone] a monitor that can no longer be read because ${why}: the page says so at its top with the way on, keeps what it had and from when, and offers nothing that cannot be done`, banner !== null && words.test(await text(page, '[data-testid=old-data]')) && now.behind === behind && now.title === 'Checkout 5xx ratio' && now.lines === lines && !now.acts && now.chart === 'drawn' && !/just now/.test(now.sub), JSON.stringify({ said: await text(page, '[data-testid=old-data]'), ...now }))
        if (status === 404) await axe(page, 'a monitor that no longer exists', check)
        await ctx.close()
      }
      // With a key, "Sign in" leads to the form, which says why.
      await hook('reset=1', KEYED_MOCK)
      const KM = await ids(KEYED_MOCK)
      const k = await lib.contextWithKey(browser, ONCALL)
      const page = await k.newPage()
      await page.goto(`${KEYED}/monitors?id=${KM['Checkout 5xx ratio'].id}`)
      await settled(page)
      await page.route('**/api/v1/monitors/mon_*', (r) => r.fulfill({ status: 401, contentType: 'application/json', body: JSON.stringify({ error: { code: 'unauthorized', message: 'invalid API key' } }) }))
      await page.click('[data-testid=refresh]')
      await page.waitForSelector('[data-testid=old-data-sign-in]', { timeout: 5000 }).catch(() => {})
      await page.click('[data-testid=old-data-sign-in]', { timeout: 2000 }).catch(() => {})
      const form = await page.waitForSelector('[data-testid=sign-in]', { timeout: 5000 }).then(() => true, () => false)
      check('[gone] "Sign in" there leads to the sign-in form, and the refused key is gone from the tab', form && (await page.evaluate(() => sessionStorage.getItem('viz.key'))) === null, await page.evaluate(() => document.body.innerText.slice(0, 200)))
      await k.close()
    }

    // ------------------------------------------------ what is said while nothing can be read: nothing counts on, nothing is later than the last reading (D122)
    if (want('past')) {
      const clock = (p) => p.clock.install({ time: Date.now() })
      const state = (p) => text(p, '[data-testid=monitor-state]')
      /** Where the chart's line, its shaded band and its axis end, and what its meta says. */
      const chart = (p) => p.evaluate(() => {
        const svg = document.querySelector('[data-testid=monitor-chart] svg.vz-plot')
        const x = (e) => (e ? e.getBoundingClientRect() : null), plot = x(svg), band = x(svg?.querySelector('.vz-span, [data-span]'))
        return { meta: document.querySelector('[data-testid=chart-meta]')?.textContent.replace(/\s+/g, ' ').trim() ?? null, band: band && plot ? Math.round(band.right - plot.left) : null, width: plot ? Math.round(plot.width) : null, lines: svg ? svg.querySelectorAll('.vz-line').length : 0 }
      })
      for (const [why, go] of [
        ['without a network', (ctx) => ctx.setOffline(true)],
        ['deleted', (ctx, page) => page.route(`**/api/v1/monitors/${FIRING.id}`, (r) => r.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify({ error: { code: 'not_found', message: 'no such monitor' } }) }))],
        ['no longer this key\'s to read', (ctx, page) => page.route(`**/api/v1/monitors/${FIRING.id}`, (r) => r.fulfill({ status: 403, contentType: 'application/json', body: JSON.stringify({ error: { code: 'forbidden', message: 'no' } }) }))],
      ]) {
        await hook('reset=1')
        const { ctx, page, errors } = await newPage()
        await clock(page)
        const w = watch(page)
        await page.goto(`${APP}/monitors?id=${FIRING.id}`)
        await settled(page)
        const open = await chart(page)
        await go(ctx, page)
        await page.clock.fastForward(31_000)
        await page.waitForFunction(() => /^Was /.test(document.querySelector('[data-testid=monitor-state]')?.textContent.trim() ?? ''), null, { timeout: 5000 }).catch(() => {})
        const first = await state(page)
        // What was asked has its answer before the clock jumps, or the jump would end it as one without an answer.
        await sleep(1000)
        const asked = w.sent.filter((r) => /query_range/.test(r.url)).length
        await page.clock.fastForward(1_200_000)
        await sleep(600)
        const then = await state(page)
        const entry = { ...(await monitor('Checkout 5xx ratio')) }
        check(`[past] a monitor ${why}: its state is what it was at the last reading, with the time it had lasted by then, and is the same 20 min later`, says(`Was firing at \\d\\d:\\d\\d, since ${at(entry.firingSince)} \\((\\d+ h )?\\d+ min\\)`, first) && then === first, `${first} -> ${then}`)
        const now = await chart(page)
        if (why !== 'without a network') {
          const after = w.sent.filter((r) => /query_range/.test(r.url)).length
          check(`[past] … its chart is not read again, so "What you see is from" is true of all of it; no other range is offered, and nothing to read it with`, after === asked && /Not updated for 20 min/.test(now.meta ?? '') && now.lines > 0 && !(await page.$('[data-testid=range-controls]')) && !(await page.$('[data-testid=refresh]')), JSON.stringify({ asked, after, now, refresh: !!(await page.$('[data-testid=refresh]')) }))
          const sub = await text(page, '[data-testid=monitor-sub]')
          if (why === 'deleted') check('[past] … and nothing is to come of a monitor that was deleted: no "repeats at"', /Notified checkout-oncall \(Slack #checkout-oncall\) at [^;]+\./.test(sub) && !/repeats at|next try/.test(sub), sub)
          await page.click('[data-testid=monitor-text] summary').catch(() => {})
          const digest = await page.waitForSelector('[data-testid=monitor-digest]', { timeout: 3000 }).then((e) => e.textContent(), () => '')
          check('[past] … the text form says the same', digest.split('\n')[0].includes(`. ${first}.`) && (why !== 'deleted' || !/repeats at/.test(digest)), digest.split('\n').slice(0, 2).join(' | '))
        }
        check('no script error', errors.length === 0, errors.join(' | '))
        await ctx.close()
      }

      // In the list a forecast goes when its time has come and nothing was read since.
      {
        await hook('reset=1')
        const { ctx, page } = await newPage()
        await clock(page)
        await page.goto(`${APP}/monitors`)
        await page.waitForSelector('[data-testid=monitor-row]')
        const row = () => page.evaluate(() => [...document.querySelectorAll('[data-testid=monitor-row]')].find((r) => r.dataset.state === 'pending')?.querySelector('.vz-status')?.textContent.trim() ?? null)
        const before = await row()
        await ctx.setOffline(true)
        await page.clock.fastForward(900_000)
        await sleep(600)
        const after = await row()
        check('[past] the list: "Fires at … if it holds" goes once that time has passed without a reading', /^Pending since .*\. Fires at .* if it holds$/.test(before ?? '') && /^Pending since [\d: \w]+$/.test(after ?? ''), `${before} -> ${after}`)
        await ctx.close()
      }

      // Another range without a connection: what was there stays, as what it is, and the range asked for comes by itself.
      {
        await hook('reset=1')
        const { ctx, page } = await newPage()
        await clock(page)
        await page.goto(`${APP}/monitors?id=${FIRING.id}`)
        await settled(page)
        const open = await chart(page)
        await ctx.setOffline(true)
        await page.waitForSelector('[data-testid=offline-banner]', { timeout: 2500 }).catch(() => {})
        await page.click('[data-testid=range-controls] button:has-text("1 h")')
        await sleep(900)
        await page.clock.fastForward(15_000)
        await sleep(500)
        const held = { ...(await chart(page)), alerts: await page.evaluate(() => [...document.querySelectorAll('[role=alert]')].map((a) => a.dataset.testid).join()), field: await text(page, '[data-testid=time-read]') }
        check('[past] another range without a network: the chart stays, with its own range and its age, and the reason stands once, in the banner', held.lines > 0 && /^Showing .* to .*, the previous range\s*Not updated for \d+ s\b/.test(held.meta ?? '') && held.alerts === 'offline-banner' && held.field !== null && !/now/.test(held.field), JSON.stringify({ open, held }))
        await ctx.setOffline(false)
        await page.waitForSelector('[data-testid=offline-banner]', { state: 'detached', timeout: 8000 }).catch(() => {})
        const back = await page.waitForFunction(() => document.querySelector('[data-testid=monitor-chart]')?.dataset.state === 'drawn' && !/previous range|Not updated/.test(document.querySelector('[data-testid=chart-meta]')?.textContent ?? ''), null, { timeout: 8000 }).then(() => true, () => false)
        check('[past] … and what was asked for is read by itself once the connection is back', held.lines > 0 && back, String(back))
        await ctx.close()
      }

      // "Not updated" stands on the line of its sentence, not under it.
      {
        await hook('reset=1')
        const { ctx, page } = await newPage()
        await clock(page)
        await page.goto(`${APP}/monitors?id=${FIRING.id}`)
        await settled(page)
        await page.route(`**/api/v1/monitors/${FIRING.id}`, (r) => r.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ status: 'error', errorType: 'unavailable', error: 'the ruler did not answer in time' }) }))
        await page.clock.fastForward(31_000)
        await page.waitForSelector('[data-testid=monitor-sub] [data-testid=not-updated]', { timeout: 5000 }).catch(() => {})
        const line = await page.evaluate(() => {
          const sub = document.querySelector('[data-testid=monitor-sub]'), old = sub.querySelector('[data-testid=not-updated]')
          const rects = (n) => { const r = document.createRange(); r.selectNodeContents(n); return r.getBoundingClientRect() }
          const texts = []
          for (const t = document.createTreeWalker(sub, NodeFilter.SHOW_TEXT); t.nextNode(); ) if (t.currentNode.textContent.trim() && !t.currentNode.parentElement.closest('.vz-qty')) texts.push([t.currentNode.textContent, rects(t.currentNode).bottom])
          const last = old ? rects(old).bottom : 0
          return { words: sub.textContent.trim(), off: old ? texts.filter(([, b]) => Math.abs(b - last) < 10).map(([, b]) => Math.abs(b - last)) : null, gap: old ? getComputedStyle(old).marginLeft : null }
        })
        check('[past] "Not updated for … : why" stands on its sentence\'s line, its full stop too, with room before it', /Not updated for \d+ s: viz is busy\.$/.test(line.words) && line.off.length >= 2 && line.off.every((d) => d < 0.6) && parseFloat(line.gap) > 0, JSON.stringify(line))
        // The chart can still be read then, and goes on; whether the monitor has fired since is not known.
        await page.clock.fastForward(1_200_000)
        await page.waitForFunction(() => /just now|\d s ago/.test(document.querySelector('[data-testid=chart-meta]')?.textContent ?? ''), null, { timeout: 5000 }).catch(() => {})
        await sleep(500)
        const late = await chart(page)
        check('[past] the chart of a monitor that cannot be read is read on, and the band over its firing ends at the monitor\'s last reading', late.lines > 0 && /updated/.test(late.meta ?? '') && !/Not updated/.test(late.meta ?? '') && late.band !== null && late.band < late.width * 0.95, JSON.stringify(late))
        await ctx.close()
      }

      // A loss of a moment is not told; one that lasts is told, and then that it is over.
      {
        const { ctx, page } = await newPage()
        await page.goto(`${APP}/monitors?id=${FIRING.id}`)
        await settled(page)
        await page.evaluate(() => {
          const seen = (window.__seen = { banner: 0, said: [], top: new Set() })
          const look = () => { if (document.querySelector('[data-testid=offline-banner]')) seen.banner++; const s = document.querySelector('[data-testid=connection-back]')?.textContent; if (s && seen.said.at(-1) !== s) seen.said.push(s); seen.top.add(Math.round(document.querySelector('h1').getBoundingClientRect().top)); requestAnimationFrame(look) }
          look()
        })
        for (const ms of [150, 600]) { await ctx.setOffline(true); await sleep(ms); await ctx.setOffline(false); await sleep(1800) }
        const brief = await page.evaluate(() => ({ banner: __seen.banner, tops: [...__seen.top], said: __seen.said }))
        check('[past] the network goes for 150 ms and for 600 ms: no banner, and the page does not move', brief.banner === 0 && brief.tops.length === 1 && brief.said.length === 0, JSON.stringify(brief))
        await ctx.setOffline(true)
        const at0 = Date.now()
        const words = await page.waitForSelector('[data-testid=offline-banner]', { timeout: 5000 }).then((e) => e.textContent(), () => null)
        const shown = Date.now()
        await ctx.setOffline(false)
        await page.waitForSelector('[data-testid=offline-banner]', { state: 'detached', timeout: 8000 }).catch(() => {})
        const for_ = Date.now() - shown
        await sleep(300)
        const over = await page.evaluate(() => { const e = document.querySelector('[data-testid=connection-back]'); return { role: e?.getAttribute('role'), words: e?.textContent } })
        check('[past] one that lasts: the banner comes after about a second, says what the browser knows and what to expect, stays at least about two seconds, and that it is over is said politely', shown - at0 > 800 && for_ > 1500 && words === 'This device has no network. What you see is from before; this page tries again every 10 s.' && over.role === 'status' && over.words === 'viz answers again.', JSON.stringify({ after: shown - at0, for_, words, over }))
        await ctx.close()
      }
      // The banner stays its two seconds after the connection is back, and says so: at no time that viz does not answer while it does.
      for (const [what, lose, back, lost] of [
        ['the network goes for 1.1 s', (ctx) => ctx.setOffline(true), (ctx) => ctx.setOffline(false), 'This device has no network.'],
        ['viz does not answer for 1.5 s', async (ctx, page) => { await ctx.route('**/api/**', (r) => r.abort('connectionrefused')); await page.click('[data-testid=refresh]') }, async (ctx, page) => { await ctx.unroute('**/api/**'); await page.evaluate(() => dispatchEvent(new Event('online'))) }, 'viz does not answer. Check your connection.'],
      ]) {
        const { ctx, page } = await newPage()
        await page.goto(`${APP}/monitors?id=${FIRING.id}`)
        await settled(page)
        await page.evaluate(() => {
          const seen = (window.__told = { banner: [], alerts: [], polite: [], back: null })
          const add = (list, s) => { if (s && list.at(-1)?.s !== s) list.push({ s, at: Math.round(performance.now()), top: Math.round(document.querySelector('h1').getBoundingClientRect().top) }) }
          const look = () => {
            const b = document.querySelector('[data-testid=offline-banner]')
            add(seen.banner, b?.textContent.replace(/\s+/g, ' ').trim())
            add(seen.alerts, document.querySelector('[role=alert]')?.textContent.replace(/\s+/g, ' ').trim())
            const p = document.querySelector('[data-testid=connection-back]').textContent
            if (p !== (seen.polite.at(-1) ?? '')) seen.polite.push(p)
            if (!b && seen.banner.length && seen.gone === undefined) seen.gone = Math.round(performance.now())
          }
          new MutationObserver(look).observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true })
        })
        await lose(ctx, page)
        await page.waitForSelector('[data-testid=offline-banner]', { timeout: 5000 }).catch(() => {})
        if (/1\.5/.test(what)) await sleep(400)
        await back(ctx, page)
        await page.waitForSelector('[data-testid=offline-banner][data-over]', { timeout: 1500 }).catch(() => {})
        const mark = await page.evaluate(() => document.querySelector('[data-testid=offline-banner] .vz-mark')?.dataset.state ?? null)
        await page.waitForSelector('[data-testid=offline-banner]', { state: 'detached', timeout: 8000 }).catch(() => {})
        await sleep(2600)
        const t = await page.evaluate(() => window.__told)
        const first = `${lost} What you see is from before; this page tries again every 10 s.`
        check(`[past] ${what}: then the banner says for the rest of its two seconds, in the same place, that viz answers again, and nothing else`, t.banner.map((x) => x.s).join('|') === `${first}|viz answers again.` && mark === 'ok' && t.banner[0].top === t.banner[1].top && t.gone - t.banner[0].at > 1900, JSON.stringify({ banner: t.banner, mark, gone: t.gone }))
        check('[past] … one alert and one polite sentence, each spoken once', t.alerts.map((x) => x.s).join('|') === first && t.polite.join('|') === 'viz answers again.|', JSON.stringify({ alerts: t.alerts.map((x) => x.s), polite: t.polite }))
        await ctx.close()
      }
      // Somebody could not be told, and then nothing is read past the next try: what was so by the last reading, in the head, the table and the text.
      for (const [why, go, tail] of [
        ['without a network', (ctx) => ctx.setOffline(true), (by, next) => `${by}; another try was due at ${next}\\. Ask them, or tell them yourself\\.`],
        ['deleted', (ctx, page) => page.route(`**/api/v1/monitors/${FIRING.id}`, (r) => r.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify({ error: { code: 'not_found', message: 'no such monitor' } }) })), (by) => `${by}\\.`],
      ]) {
        await hook('reset=1')
        await hook(`d112=1&delivery=${encodeURIComponent('HTTP 405')}`)
        const { ctx, page } = await newPage()
        await clock(page)
        await page.goto(`${APP}/monitors?id=${FIRING.id}`)
        await settled(page)
        await go(ctx, page)
        await page.clock.fastForward(31_000)
        await sleep(1000)
        await page.clock.fastForward(1_200_000)
        await sleep(600)
        const was = /^Was firing at (\d\d:\d\d)/.exec((await state(page)).trim())?.[1] ?? 'none'
        const sub = await text(page, '[data-testid=monitor-sub]')
        await page.click('[data-testid=monitor-text] summary')
        const digest = await page.waitForSelector('[data-testid=monitor-digest]').then((e) => e.textContent())
        const wants = new RegExp(`refused it \\(HTTP 405\\)\\. ${tail(`Nobody had been told by ${was}`, '\\d\\d:\\d\\d')}`)
        check(`[past] a notification failed, and then the monitor is ${why}: nobody had been told by the last reading, in the head and in the text form, and what to do fits that`, wants.test(sub) && wants.test(digest) && !/has been told|next try is/.test(sub + digest) && (why !== 'deleted' || !/tell them/i.test(sub + digest)), sub)
        const row = await text(page, '[data-testid=alert-row] [data-label=State]')
        check('[past] … and its alert was firing, in the table and in the text form', /^Was firing, since \d\d:\d\d$/.test(row.trim()) && /^- Was firing, since \d\d:\d\d, /m.test(digest) && !/Firing since/.test(digest), `${row} | ${/^- .*/m.exec(digest)?.[0]}`)
        await ctx.close()
      }
      // A page that has nothing from before does not speak of it; viz that does not answer is not this device's network.
      {
        const { ctx, page } = await newPage()
        await page.route('**/api/**', (r) => (/\/whoami$/.test(new URL(r.request().url()).pathname) ? r.continue() : r.abort('connectionrefused')))
        await page.goto(`${APP}/monitors`)
        const words = await page.waitForSelector('[data-testid=offline-banner]', { timeout: 8000 }).then((e) => e.textContent(), () => null)
        const body = await text(page, '[data-testid=monitors-error]')
        check('[past] a page opened while viz does not answer: the banner says so and that it tries again, without "what you see"; the page says only what comes next, and nothing of the browser\'s', words === 'viz does not answer. Check your connection. This page tries again every 10 s.' && body === 'The monitors did not loadThey load by themselves once viz answers.Try again', `${words} | ${body}`)
        await ctx.close()
      }
      await hook('reset=1')
    }

    // ------------------------------------------------ names of 60 characters without a break, on a phone (D122)
    if (want('names')) {
      await hook('reset=1')
      const long = (c) => c.repeat(60)
      for (const width of [320, 400]) {
        const { ctx, page } = await newPage({ viewport: { width, height: 800 }, hasTouch: true, isMobile: true })
        await page.route('**/api/v1/monitors**', async (route) => {
          const res = await route.fetch()
          const swap = (await res.text()).replaceAll('checkout-oncall', long('r')).replaceAll('Checkout 5xx ratio', long('M')).replaceAll('"service":"checkout"', `"service":"${long('v')}"`)
          return route.fulfill({ response: res, body: swap })
        })
        const wide = () => page.evaluate(() => {
          const main = document.querySelector('main')
          const out = [...main.querySelectorAll('p, dd, td, a, span, h1, h2, li')].filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.right > innerWidth + 1 && !e.closest('.vz-sr, svg') }).map((e) => `${e.tagName}.${e.className}: ${e.textContent.slice(0, 40)}`)
          return { page: document.documentElement.scrollWidth, out: out.slice(0, 5) }
        })
        for (const [where, path, q] of [['the list', '/monitors', `d112=1&delivery=${encodeURIComponent('HTTP 405')}`], ['the monitor, told', `/monitors?id=${FIRING.id}`, 'reset=1'], ['the monitor, not told', `/monitors?id=${FIRING.id}`, `delivery=${encodeURIComponent('HTTP 405')}`]]) {
          await hook('reset=1')
          await hook(q)
          await page.goto(`${APP}${path}`)
          await page.waitForSelector(path === '/monitors' ? '[data-testid=monitor-row]' : '[data-testid=history-line]')
          await sleep(500)
          const there = await page.evaluate((w) => w.every((x) => document.querySelector('main').textContent.includes(x)), path === '/monitors' ? [long('M'), long('r')] : [long('M'), long('r'), long('v')])
          const got = await wide()
          check(`[names] ${where} at ${width} px, with a monitor, a receiver and a label value of 60 characters each: nothing is wider than the screen`, there && got.page <= width && got.out.length === 0, JSON.stringify({ there, ...got }))
        }
        await ctx.close()
      }
      await hook('reset=1')
    }

    // ------------------------------------------------ the key, with a mock that needs one
    if (want('key')) {
      await hook('reset=1', KEYED_MOCK)
      const KM = await ids(KEYED_MOCK)
      const k = await lib.contextWithKey(browser, ONCALL)
      const page = await k.newPage()
      const w = watch(page)
      await page.goto(`${KEYED}/monitors`)
      await page.waitForSelector('[data-testid=monitor-row]')
      await page.click(`[data-testid=open-${KM['Checkout 5xx ratio'].id}]`)
      await settled(page)
      await page.click('[data-testid=acknowledge]')
      await page.waitForSelector('[data-testid=ack-done]')
      await page.click('[data-testid=silence]')
      await page.click('[data-testid=silence-confirm]')
      await page.waitForSelector('[data-testid=undo]')
      await page.click('[data-testid=undo]')
      await page.waitForSelector('[data-testid=silence]')
      const api = w.sent
      const inUrl = api.filter((r) => r.url.includes(ONCALL) || r.url.includes('oncallSecret') || r.body.includes('oncallSecret'))
      check('[key] the key is in the Authorization header of every monitors request and in no address or body', api.length >= 8 && api.every((r) => r.auth === `Bearer ${ONCALL}`) && inUrl.length === 0 && !page.url().includes('oncallSecret'), `${api.length} requests, ${inUrl.length} with the key elsewhere`)
      check('dryRun is sent nowhere', api.every((r) => !/dryRun/i.test(r.url + r.body)))
      const stored = await page.evaluate(() => [...Array(sessionStorage.length).keys()].map((i) => sessionStorage.key(i)).filter((k) => sessionStorage.getItem(k).includes('oncallSecret')).concat([...Array(localStorage.length).keys()].map((i) => localStorage.key(i)).filter((k) => localStorage.getItem(k).includes('oncallSecret'))))
      check('[key] the key is kept where sign-in keeps it and nowhere else', stored.join(',') === 'viz.key', stored.join(','))
      // APP-F4: whoami names the key by control's id, the ruler by the public part of what was sent. Both are this tab's key.
      const who = await fetch(`${KEYED_MOCK}/api/v1/control/whoami`, { headers: { authorization: `Bearer ${ONCALL}` } }).then((r) => r.json())
      const acked = await monitor('Checkout 5xx ratio', KEYED_MOCK, ONCALL)
      check('"you" is whoever holds this tab\'s key, though the ruler names it by its public part and whoami by its id: beside the action, in the alerts and in the history', /Acknowledged by you at/.test(await text(page, '[data-testid=ack-done-words]')) && /By you at/.test(await text(page, '[data-testid=alert-ack]')) && /Acknowledged by you\./.test(await text(page, '[data-testid=monitor-history]')) && acked.acknowledged.by === `key:${ONCALL.split('_')[1]}` && who.subject !== acked.acknowledged.by, JSON.stringify({ ruler: acked.acknowledged.by, control: who.subject }))
      // The ruler with D112 names it as whoami does, and says the names of the others.
      await hook('d112=1', KEYED_MOCK)
      await page.click('[data-testid=refresh]')
      await page.waitForFunction(() => /Created by Dana/.test(document.querySelector('[data-testid=monitor-history]')?.textContent ?? ''))
      check('… and with the ruler\'s newer names too, where somebody else is their key\'s name', /Acknowledged by you at/.test(await text(page, '[data-testid=ack-done-words]')) && !/k_mock/.test(await text(page, '[data-testid=monitor-page]')), await text(page, '[data-testid=ack-done-words]'))
      await hook('reset=1', KEYED_MOCK)
      await k.close()
    }

    // ------------------------------------------------ the phone: 44 px that take the tap
    if (want('touch')) {
      await hook('reset=1')
      const { ctx, page } = await newPage(phone)
      await page.goto(`${APP}/monitors`)
      await page.waitForSelector('[data-testid=monitor-row]')
      const coarse = await page.evaluate(() => matchMedia('(pointer: coarse)').matches)
      // The whole list in the viewport: with dates in its rows (just after midnight) it is taller, and the window's edge would cut a control in two.
      // Some room under it: a line that wraps meanwhile ("Checked 1 min ago.") moves the last control down.
      const whole = async () => page.setViewportSize({ width: 400, height: (await page.evaluate(() => document.documentElement.scrollHeight)) + 60 })
      await whole()
      await sleep(300)
      const listAreas = await hitAreas(page)
      const ov = await overflow(page)
      await page.setViewportSize({ width: 400, height: 800 })
      check('[touch] the list at 400 px with a coarse pointer, the whole page: every control takes a 44 px tap, none covered, no sideways scroll', coarse && listAreas.small.length === 0 && listAreas.covered.length === 0 && ov.sw <= ov.iw, JSON.stringify({ coarse, ...listAreas, ov }))
      await page.tap(`[data-testid=open-${FIRING.id}]`)
      await settled(page)
      // The whole page in the viewport, so that every control is measured where it is, none cut by the viewport's edge (as e2e/dashboards.cjs does).
      await whole()
      await sleep(300)
      const areas = await hitAreas(page)
      check('[touch] the monitor at 400 px, the whole page: every control takes a 44 px tap, none covered', areas.small.length === 0 && areas.covered.length === 0 && areas.count > 20, JSON.stringify(areas))
      await page.setViewportSize({ width: 400, height: 800 })
      await page.evaluate(() => scrollTo(0, 0))
      await sleep(300)
      // A tap 20 px under the centre of Acknowledge (outside its 32 px drawing, inside its 44 px area) acknowledges.
      const box = await page.evaluate(() => { const r = document.querySelector('[data-testid=acknowledge]').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, h: r.height } })
      await page.touchscreen.tap(box.x, box.y + 20)
      const took = await page.waitForSelector('[data-testid=ack-done]', { timeout: 5000 }).then(() => true, () => false)
      check('[touch] a tap at the edge of Acknowledge\'s 44 px area (20 px under its centre) takes it', took, JSON.stringify(box))
      await page.tap('[data-testid=silence]')
      await page.waitForSelector('[data-testid=silence-menu][data-open]')
      const sheet = await page.evaluate(() => { const m = document.querySelector('[data-testid=silence-menu]').getBoundingClientRect(); return { bottom: Math.round(m.bottom), left: Math.round(m.left), width: Math.round(m.width) } })
      const menuAreas = await hitAreas(page)
      check('[touch] Silence… opens as a sheet across the bottom of the screen, its rows and button taking 44 px taps', sheet.bottom === 800 && sheet.left === 0 && sheet.width === 400 && [...menuAreas.small, ...menuAreas.covered].filter((c) => /^(15 min|1 h|4 h|silence-confirm)/.test(c)).length === 0, JSON.stringify({ sheet, ...menuAreas }))
      await page.tap('[data-testid=silence-confirm]')
      await page.waitForSelector('[data-testid=undo]')
      const undoBox = await lib.atRest(page, '[data-testid=undo]') // it moves down once more when the monitor has been read again, a frame or two later
      await page.touchscreen.tap(undoBox.x, undoBox.y - 19)
      const undid = await page.waitForSelector('[data-testid=silence]', { timeout: 5000 }).then(() => true, () => false)
      check('[touch] a tap 19 px above the centre of the small Undo takes it', undid)
      await axe(page, 'a monitor, 400 px, coarse pointer', check)
      await ctx.close()
      // The second theme.
      await hook('reset=1')
      const d = await newPage({ colorScheme: 'dark' })
      await d.page.goto(`${APP}/monitors?id=${SILENCED.id}`)
      await settled(d.page)
      await axe(d.page, 'a silenced monitor, dark theme', check)
      await d.page.goto(`${APP}/monitors`)
      await d.page.waitForSelector('[data-testid=monitor-row]')
      await axe(d.page, 'the list, dark theme', check)
      await d.ctx.close()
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
