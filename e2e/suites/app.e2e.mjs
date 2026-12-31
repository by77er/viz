// The web app in a real browser against a deployed viz: what its Help page, its own texts,
// docs/pages/10-getting-started.md, docs/pages/50-dashboards-and-monitors.md and app/README.md
// promise a person. Every figure read off a page is compared with the API's own answer. The app's
// component suites (app/e2e/) run against a mock and cover far more of each view; these run
// against the real services, with real keys. Where the network or the API must fail, the browser is
// made to see that failure (Playwright's `route`): nothing is done to the deployment.
import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'
import { answered, at, axe, closeBrowser, inTab, noAxe, noBrowser, panelsAnswered, params, refusal, sideways, signIn, typeQuery, words } from '../lib/app.mjs'
import { cleanup, eventually, http, mint, ok, onCleanup, prom, remoteWrite, runId, sleep, target } from '../lib/viz.mjs'

const skip = noBrowser
const run = `run="${runId}"`
const FIVE = `e2e_app_five{${run}}`
const FORTY = `e2e_app_forty{${run}}`
const MANY = `e2e_app_many{${run}}`
const board = `e2e_${runId}`
const gone = `e2e_${runId}_gone`
const keys = {}
const monitors = {}
/** Monitors that fire, one for each test that changes one. */
const FIRING = ['firing', 'acknowledged', 'mine', 'silenced', 'undone', 'removed']
let writer

/** This run's series at the given times: five with the values 1 to 5, forty with 1 to 40, two hundred with 0 to 199. */
const samples = (times) => {
  const series = (name, labels, value) => ({ labels: { __name__: name, run: runId, ...labels }, samples: times.map((t) => [t, typeof value === 'function' ? value(t) : value]) })
  return [
    ...['a', 'b', 'c', 'd', 'e'].map((n, i) => series('e2e_app_five', { n }, i + 1)),
    ...Array.from({ length: 40 }, (_, i) => series('e2e_app_forty', { service: `s${Math.floor(i / 5)}`, route: `r${i % 5}` }, i + 1)),
    ...Array.from({ length: 200 }, (_, i) => series('e2e_app_many', { idx: String(i).padStart(3, '0') }, i)),
    series('e2e_app_total', {}, (t) => (t % 86_400_000) / 100), // ten a second
  ]
}

const spec = (id, title, rest = {}) => ({
  apiVersion: 'viz.dashboard/v1',
  metadata: { id, title, intent: 'Made by the end-to-end tests of the app.', tags: ['e2e', runId] },
  time: { from: 'now-15m', to: 'now' },
  queries: { q: { lang: 'promql', expr: FIVE } },
  panels: { p: { kind: 'timeseries', title: 'Five', description: 'Five series.', unit: 'count', queries: ['q'] } },
  layout: { kind: 'rows', rows: [{ items: ['p'] }] },
  ...rest,
})
const everyPanel = () =>
  spec(board, `E2E ${runId}`, {
    variables: { n: { kind: 'query', label: 'Name', query: { lang: 'promql', expr: `label_values(${FIVE}, n)` }, default: 'b' }, many: { kind: 'enum', label: 'Several', values: ['a', 'b', 'c'], multi: true, default: ['a', 'b'] } },
    queries: {
      five: { lang: 'promql', expr: FIVE, legend: '{{n}}' },
      one: { lang: 'promql', expr: `sum(e2e_app_five{${run},n=~"$n"})` },
      by: { lang: 'promql', expr: `sum by (service) (${FORTY})` },
      none: { lang: 'promql', expr: `e2e_app_never{${run}}` },
      refused: { lang: 'promql', expr: `limitk(3, ${FIVE})` },
    },
    panels: {
      line: { kind: 'timeseries', title: 'Line', description: 'Five series.', unit: 'count', queries: ['five'] },
      stat: { kind: 'stat', title: 'Figure', description: 'The chosen series.', unit: 'count', queries: ['one'] },
      table: { kind: 'table', title: 'Table', description: 'By service.', queries: ['by'], options: { columns: [{ query: 'by', title: 'Total', unit: 'count' }], sortBy: 'by', sortDir: 'desc', limit: 3 } },
      note: { kind: 'text', title: 'Note', content: 'A **note**. <img src=x onerror="window.__ran=1">' },
      none: { kind: 'timeseries', title: 'Nothing', description: 'Matches nothing.', unit: 'count', queries: ['none'] },
      refused: { kind: 'timeseries', title: 'Refused', description: 'A function viz does not have.', unit: 'count', queries: ['refused'] },
    },
    layout: { kind: 'rows', rows: [{ items: [{ panel: 'stat', span: 4 }, { panel: 'table', span: 4 }, { panel: 'note', span: 4 }] }, { items: ['line', 'none', 'refused'] }] },
  })

before(async () => {
  if (skip) return
  const [person, sender, viewer, maker] = await Promise.all([
    mint(['read', 'dashboards:read', 'monitors:read', 'monitors:ack'], { name: `e2e ${runId} person` }),
    mint(['write'], { name: `e2e ${runId} sender` }),
    mint(['read', 'dashboards:read', 'monitors:read'], { name: `e2e ${runId} viewer` }),
    mint(['dashboards:apply', 'monitors:write', 'monitors:read'], { name: `e2e ${runId} maker` }),
  ])
  Object.assign(keys, { person, sender, viewer, maker })
  const start = Math.floor(Date.now() / 30_000) * 30_000
  ok(await remoteWrite(sender.key, samples(Array.from({ length: 41 }, (_, i) => start - (40 - i) * 30_000))), 204)
  writer = setInterval(() => void remoteWrite(sender.key, samples([Date.now()])).catch(() => {}), 20_000)
  for (const s of [everyPanel(), spec(gone, `E2E ${runId} deleted`)]) {
    ok(await http('POST', '/api/v1/control/dashboards', { key: maker.key, json: { spec: s, message: 'e2e' } }), 201)
    onCleanup(`dashboard ${s.metadata.id}`, async () => ok(await http('DELETE', `/api/v1/control/dashboards/${s.metadata.id}`, { key: maker.key }), 200, 204, 404, 410))
  }
  ok(await http('DELETE', `/api/v1/control/dashboards/${gone}`, { key: maker.key }), 200, 204)
  // A silence outlives its monitor, and APP-49 leaves one for as long as its defect is there.
  onCleanup('silences', async () => {
    const { silences } = ok(await http('GET', '/api/v1/monitors/silences', { key: person.key }), 200).json
    const mine = silences.filter((s) => s.state !== 'expired' && Object.values(monitors).some((id) => s.comment.includes(id)))
    for (const s of mine) ok(await http('DELETE', `/api/v1/monitors/silences/${s.id}`, { key: person.key }), 200, 404)
  })
  const monitor = async (what, json) => {
    monitors[what] = ok(await http('POST', '/api/v1/monitors', { key: maker.key, json: { name: `e2e ${runId} ${what}`, interval: '15s', ...json } }), 200, 201).json.id
    onCleanup(`monitor ${what}`, async () => ok(await http('DELETE', `/api/v1/monitors/${monitors[what]}`, { key: maker.key }), 200, 204, 404))
  }
  const high = { query: `max(${FIVE})`, condition: { op: '>', threshold: 4, unit: 'items' }, for: '0s' }
  await Promise.all([
    ...FIRING.map((what) => monitor(what, high)),
    monitor('unusual', { query: FIVE, anomaly: {} }),
    monitor('fine', { query: `max(${FIVE})`, condition: { op: '>', threshold: 1000 }, for: '0s' }),
  ])
})
after(async () => {
  clearInterval(writer)
  await closeBrowser()
  await cleanup()
})

/** Opens `path` signed in with `key` (the person's, unless told otherwise) and runs `fn` there. */
const view = (path, fn, { key = keys.person.key, ...options } = {}) =>
  inTab(options, async (page, context) => {
    await signIn(page, key, path)
    return fn(page, context)
  })
const explore = (q, more = {}) => `/explore?${new URLSearchParams({ q, from: 'now-15m', ...more })}`
const monitorOf = async (what) => ok(await http('GET', `/api/v1/monitors/${monitors[what]}`, { key: keys.person.key }), 200).json.monitor
/** Holds every answer to these requests back for a while, as a slow network does. */
const slow = (page, pattern, ms) =>
  page.route(pattern, async (route) => {
    await sleep(ms)
    await route.continue().catch(() => {})
  })
const WHOAMI = '**/api/v1/control/whoami'
const RANGE = '**/api/v1/query_range**'
/** The value of every series of a query now, by one of its labels. */
const valuesOf = async (q, label) => Object.fromEntries((await prom.query(keys.person.key, q)).result.map((r) => [r.metric[label], Number(r.value[1])]))

// Every test has a tab, a key or a monitor of its own where it changes one, so a group's tests run side by side.

test('APP-01 the app is served at its six addresses with its policy, its files are found, and any other address is a JSON 404', async () => {
  let document
  for (const path of ['/', '/explore', '/dashboards', '/monitors', '/help', '/settings']) {
    const res = ok(await http('GET', path), 200)
    assert.match(res.headers.get('content-type'), /^text\/html/, path)
    assert.equal(res.headers.get('cache-control'), 'no-cache', path)
    assert.match(res.headers.get('content-security-policy'), /script-src 'self'(;|$)/, path)
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff', path)
    document ??= res.text
    assert.equal(res.text, document, `${path} is the same document`)
  }
  const files = [...document.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map((m) => m[1])
  assert.ok(files.length >= 3, 'the document names its script, style and font')
  for (const f of files) assert.match(ok(await http('GET', f), 200).headers.get('cache-control'), /immutable/, f)
  for (const path of ['/nope', '/explore/', '/monitors/x', '/assets/nope.js']) {
    const res = ok(await http('GET', path), 404)
    assert.match(res.headers.get('content-type'), /^application\/json/, path)
  }
})

describe('signing in and out', { concurrency: 3 }, () => {
  test('APP-02 a key signs a tab in where a link led: the address and the view stay, the key is in no address, and a reload keeps it', { skip }, () =>
    inTab({}, async (page, context) => {
      const link = explore(FIVE, { view: 'table' })
      await signIn(page, keys.person.key, link)
      const tenant = ok(await http('GET', '/api/v1/control/whoami', { key: keys.person.key }), 200).json.tenant
      assert.equal(await words(page, 'tenant'), tenant)
      await page.getByTestId('result-table').waitFor()
      assert.deepEqual(params(page), { q: FIVE, from: 'now-15m', view: 'table' })
      await page.reload()
      await page.getByTestId('result-table').waitFor()
      // Each new tab needs its own sign-in (app/README.md).
      const second = await context.newPage()
      await second.goto(link)
      await second.getByTestId('sign-in-key').waitFor()
      assert.equal(second.url().includes(keys.person.id), false)
    }),
  )

  test('APP-03 a key that is empty, mistyped or disabled is refused at the field, in words, and nothing is kept', { skip }, () =>
    inTab({}, async (page) => {
      const off = await mint(['read'], { name: `e2e ${runId} disabled` })
      ok(await http('POST', `/api/v1/control/keys/${off.id}/disable`, { key: target().owner, json: {} }), 200)
      await eventually('the disabled key to be refused', async () => (await http('GET', '/api/v1/control/whoami', { key: off.key })).status === 401, { within: 90_000 })
      await page.goto(explore(FIVE))
      const wrong = `${keys.person.key.slice(0, -4)}0000`
      for (const [key, says] of [['', /Paste an API key/], [wrong, /did not accept this key/], [off.key, /disabled or expired/]]) {
        await page.getByTestId('sign-in-key').fill(key)
        await page.getByTestId('sign-in-submit').click()
        await page.waitForFunction((s) => new RegExp(s).test(document.querySelector('[data-testid=sign-in-error]')?.innerText ?? ''), says.source)
        assert.equal(await page.getByTestId('tenant').count(), 0)
        assert.equal(await page.evaluate(() => sessionStorage.length + Object.keys(localStorage).filter((k) => k !== 'viz.theme').length), 0, 'nothing is stored')
      }
    }),
  )

  test('APP-05 a key that cannot read metrics is told which scope it lacks', { skip }, () =>
    inTab({}, async (page) => {
      await page.goto('/explore')
      await page.getByTestId('sign-in-key').fill(keys.sender.key)
      await page.getByTestId('sign-in-submit').click()
      await page.getByTestId('sign-in-error').waitFor()
      assert.match(await words(page, 'sign-in-error'), /cannot read metrics: it has the write scope, and Explore needs read/)
    }),
  )

  test('APP-06 a pasted key with a character no key has is refused in words, as any mistyped key is', { skip, todo: 'APP-F9: nothing is said and the button stays busy' }, () =>
    inTab({}, async (page) => {
      await page.goto('/explore')
      await page.getByTestId('sign-in-key').fill(`${keys.person.key}\u201d`)
      await page.getByTestId('sign-in-submit').click()
      await page.getByTestId('sign-in-error').waitFor({ timeout: 5_000 })
    }),
  )

  test('APP-07 signing out forgets the key: Settings says so, and Back and a dashboard\'s link lead to the form', { skip }, () =>
    view(explore(FIVE), async (page) => {
      await answered(page)
      await page.getByRole('link', { name: 'Settings' }).first().click()
      await page.getByTestId('sign-out').click()
      await page.getByText('Not signed in.').waitFor()
      assert.equal(await page.evaluate((secret) => JSON.stringify({ ...sessionStorage, ...localStorage }).includes(secret), keys.person.key.slice(4, 20)), false)
      await page.goBack()
      await page.getByTestId('sign-in-key').waitFor()
      await page.goto(`/dashboards?id=${board}`)
      await page.getByTestId('sign-in-key').waitFor()
      assert.equal(await page.getByTestId('dashboard-page').count(), 0)
    }),
  )

  test('APP-08 signing out holds, also when the page was still asking whose key it has', { skip, todo: 'APP-F14: the answer signs the page in again, without a key' }, () =>
    view('/explore', async (page) => {
      await slow(page, WHOAMI, 1_500)
      const answer = page.waitForResponse((r) => r.url().endsWith('/api/v1/control/whoami'))
      await page.goto('/settings')
      await page.getByTestId('sign-out').click()
      await page.getByText('Not signed in.').waitFor()
      await answer
      await page.waitForTimeout(500)
      assert.equal(await page.getByTestId('sign-out').count(), 0)
    }),
  )

  test('APP-09 a sign-in whose answer is slow says what it is waiting for', { skip, todo: 'APP-F15: the button is busy without a word, for as long as it takes' }, () =>
    inTab({}, async (page) => {
      await page.goto('/explore')
      await page.getByTestId('sign-in-key').fill(keys.person.key)
      await page.route(WHOAMI, () => {})
      await page.getByTestId('sign-in-submit').click()
      await page.waitForTimeout(3_000)
      assert.match(await page.locator('main').innerText(), /waiting|asking|checking/i)
    }),
  )
})

describe('Explore', { concurrency: 3 }, () => {
  test('APP-10 typing offers the metric names, label names and values this tenant has, and Ctrl+Enter draws the query', { skip }, () =>
    view('/explore', async (page) => {
      const offered = () => page.locator('.cm-tooltip-autocomplete li')
      const type = (text) => page.keyboard.type(text, { delay: 25 })
      await page.locator('.cm-content').click()
      await type('e2e_app_fi')
      await offered().filter({ hasText: 'e2e_app_five' }).first().waitFor()
      await type('ve{')
      await offered().filter({ hasText: /^run/ }).first().waitFor()
      await type(`${run},n="`)
      await offered().filter({ hasText: /^d$/ }).first().waitFor()
      await page.keyboard.press('Escape')
      await typeQuery(page, FIVE)
      await page.keyboard.press('Control+Enter')
      await page.locator('.vz-legend-table tbody tr').nth(4).waitFor()
      assert.equal(params(page).q, FIVE)
      assert.equal(await page.locator('.vz-legend-table tbody tr').count(), 5)
    }),
  )

  test('APP-11 the table has every series with the value the API gives; more than eight series are eight colours and Other', { skip }, () =>
    view(explore(FIVE, { view: 'table' }), async (page) => {
      const rows = page.locator('[data-testid=result-table] tbody tr')
      await rows.nth(4).waitFor()
      const api = await valuesOf(FIVE, 'n')
      const shown = Object.fromEntries((await rows.allInnerTexts()).map((r) => r.split(/\s+/).filter(Boolean)).map((c) => [c[0], Number(c[1])]))
      assert.deepEqual(shown, api)
      await page.goto(explore(FORTY))
      await answered(page)
      assert.match(await page.locator('.vz-legend-table tbody tr[data-key=other]').innerText(), /32 series/)
      assert.equal(await page.locator('.vz-legend-table tbody tr[data-key]').count(), 9)
      await page.goto(explore(MANY, { view: 'table' }))
      await answered(page)
      assert.match(await words(page, 'table-caption'), /200/)
      while (await page.getByTestId('table-more').count()) await page.getByTestId('table-more').click()
      assert.equal(await rows.count(), 200)
    }),
  )

  test('APP-12 the range: a preset, typed times, earlier, Back and Forward change the address and the answer; an impossible range is refused', { skip }, () =>
    view(explore(FIVE), async (page) => {
      await answered(page)
      await page.getByTestId('preset-6h').click()
      await page.waitForURL(/from=now-6h/)
      await page.getByTestId('time-from').fill('now - 20 min')
      await page.getByTestId('time-from').press('Enter')
      await page.waitForURL(/from=now-20m/)
      await answered(page)
      await page.getByTestId('time-to').fill('now - 1 h')
      await page.getByTestId('time-to').press('Enter')
      assert.match(await words(page, 'time-error'), /To is not after From/)
      assert.equal(params(page).from, 'now-20m')
      await page.goBack()
      await page.waitForURL(/from=now-6h/)
      await page.goForward()
      await page.waitForURL(/from=now-20m/)
    }),
  )

  test('APP-13 zooming with the keyboard, then "Query the chart\'s range", asks for that range at a finer step', { skip }, () =>
    view(explore(FIVE, { from: 'now-6h' }), async (page) => {
      await answered(page)
      const before = await words(page, 'result-step')
      await page.locator('.vz-plot').focus()
      for (const k of ['+', '+', '+']) await page.keyboard.press(k)
      await page.getByTestId('query-shown').click()
      await page.waitForURL(/from=\d{13}/)
      await answered(page)
      const { from, to } = params(page)
      assert.ok(Math.abs((to - from) / 60_000 - 45) <= 1, `an eighth of 6 h is 45 min, not ${(to - from) / 60_000}`)
      assert.notEqual(await words(page, 'result-step'), before)
    }),
  )

  test('APP-14 "Copy link" gives an address that shows another person the same query, range and form, without the key', { skip }, () =>
    view(explore(FIVE, { view: 'table', step: '1m' }), async (page) => {
      await answered(page)
      await page.getByTestId('copy-link').click()
      const link = await eventually('the link on the clipboard', () => page.evaluate(() => navigator.clipboard.readText()), { within: 5_000, every: 200 })
      assert.equal(link.value, page.url())
      assert.doesNotMatch(link.value, /viz_[A-Za-z0-9]{16}/)
      await inTab({}, async (other) => {
        await signIn(other, keys.viewer.key, link.value)
        await other.getByTestId('result-table').waitFor()
        assert.deepEqual(params(other), { q: FIVE, from: 'now-15m', step: '1m', view: 'table' })
      })
    }),
  )

  test('APP-15 a query viz refuses is answered with the API\'s words, and one that matches nothing says so', { skip }, () =>
    view(explore(`sum(rate(${FIVE}[5m])`), async (page) => {
      for (const q of [`sum(rate(${FIVE}[5m])`, `limitk(3, ${FIVE})`]) {
        await page.goto(explore(q))
        const said = (await http('GET', '/api/v1/query', { key: keys.person.key, query: { query: q } })).json.error
        await page.waitForFunction((s) => document.querySelector('main').innerText.replace(/\s+/g, ' ').includes(s), said.replace(/\s+/g, ' ').slice(0, 60))
      }
      await page.goto(explore(`e2e_app_never{${run}}`))
      await page.getByTestId('empty-state').getByText('No series matched').waitFor()
    }),
  )

  test('APP-16 an answer that arrives after the person has gone back does not replace what is shown', { skip }, () =>
    view(explore(`e2e_app_five{${run},n="a"}`), async (page) => {
      await answered(page)
      let late = false
      await page.route(RANGE, async (route) => {
        await sleep(2_000)
        late = true
        await route.continue().catch(() => {})
      })
      await typeQuery(page, `e2e_app_five{${run},n="b"}`)
      await page.keyboard.press('Control+Enter')
      await page.waitForURL(/n%3D%22b%22/)
      await page.goBack()
      await answered(page)
      await eventually('the late answer', () => late, { within: 10_000, every: 100 })
      await page.waitForTimeout(1_000)
      assert.match(params(page).q, /n="a"/)
      assert.match(await page.locator('.vz-legend-table tbody').innerText(), /\b1\b/)
    }),
  )

  test('APP-17 the shortcuts Help names: /, T, Ctrl+K and Esc, the arrows, Home and End on the chart, and the palette goes where it says', { skip }, () =>
    view(explore(FIVE), async (page) => {
      await answered(page)
      const plot = page.locator('.vz-plot')
      const read = () => page.locator('.vz-readout').innerText()
      await plot.focus()
      await page.keyboard.press('Home')
      const first = await read()
      await page.keyboard.press('Shift+ArrowRight')
      const tenth = await read()
      assert.notEqual(first, tenth)
      await page.keyboard.press('End')
      assert.notEqual(await read(), tenth)
      await page.keyboard.press('Escape')
      await page.evaluate(() => document.activeElement.blur())
      await page.keyboard.press('t')
      await page.getByTestId('text-view').waitFor()
      await page.keyboard.press('/')
      assert.equal(await page.evaluate(() => document.activeElement.classList.contains('cm-content')), true)
      await page.keyboard.press('Control+k')
      await page.getByTestId('palette-input').waitFor()
      await page.keyboard.press('Escape')
      await page.getByTestId('palette-input').waitFor({ state: 'hidden' })
      await page.waitForTimeout(300)
      await page.keyboard.press('Control+k')
      await page.getByTestId('palette-input').fill('go to monitors')
      await page.keyboard.press('Enter')
      await page.getByTestId('monitors-list').waitFor()
    }),
  )

  test('APP-18 Run with a changed query while another is running runs the changed one', { skip, todo: 'APP-F6: the press is dropped without a word' }, () =>
    view(explore(FIVE), async (page) => {
      await answered(page)
      await slow(page, RANGE, 1_500)
      for (const n of ['b', 'c']) {
        await typeQuery(page, `e2e_app_five{${run},n="${n}"}`)
        await page.keyboard.press('Control+Enter')
        await page.waitForTimeout(300)
      }
      await page.waitForTimeout(4_000)
      assert.match(params(page).q, /n="c"/, 'the query that ran last')
    }),
  )

  test('APP-19 a link whose range is impossible says so', { skip, todo: 'APP-F8: the page stays empty and Run does nothing' }, () =>
    view(explore(FIVE, { from: 'now-5m', to: 'now-1h' }), async (page) => {
      await page.waitForTimeout(2_000)
      assert.match(await page.locator('main').innerText(), /not after From/)
    }),
  )

  test('APP-20 a value that is infinite is shown as that', { skip, todo: 'APP-F12: an empty cell, and "last , lowest , highest" in the text form' }, () =>
    view(explore(`${FIVE} / 0`, { view: 'table' }), async (page) => {
      await answered(page)
      assert.match(await page.locator('[data-testid=result-table] tbody tr').first().innerText(), /Inf|∞/i)
    }),
  )

  test('APP-26 a device whose clock is a minute ahead shows the values the API has', { skip, todo: 'APP-F21: a rate is too low, and nothing says why' }, () =>
    inTab({}, async (page) => {
      await page.clock.install({ time: Date.now() + 60_000 })
      await signIn(page, keys.person.key, explore(`rate(e2e_app_total{${run}}[5m])`, { view: 'table' }))
      await answered(page)
      const row = await page.locator('[data-testid=result-table] tbody tr').first().innerText()
      const shown = Number(row.match(/[\d.]+/g)?.at(-1))
      assert.ok(Math.abs(shown - 10) < 0.5, `ten a second, shown as ${row}`)
    }),
  )
})

describe('dashboards', { concurrency: 3 }, () => {
  test('APP-30 the list of dashboards finds one by name and by tag, and leaves the deleted one out', { skip }, () =>
    view('/dashboards', async (page) => {
      await page.getByTestId('dashboards-search').fill(runId)
      await page.waitForURL(new RegExp(`q=${runId}`))
      await page.waitForFunction((id) => document.querySelectorAll('[data-testid=dashboard-row]').length === 1 && document.querySelector(`[data-testid=open-${id}]`), board)
      await page.getByTestId('dashboards-search').fill('')
      await page.getByTestId('dashboards-tag').selectOption(runId)
      await page.waitForURL(new RegExp(`tag=${runId}`))
      await page.waitForFunction(() => document.querySelectorAll('[data-testid=dashboard-row]').length === 1)
      await page.getByTestId(`open-${board}`).click()
      await page.getByTestId('dashboard-page').waitFor()
      assert.equal(await words(page, 'dashboard-title'), `E2E ${runId}`)
    }),
  )

  test('APP-31 a dashboard: figure, table and chart hold the API\'s values; an empty and a refused panel say so; a note runs nothing', { skip }, () =>
    view(`/dashboards?id=${board}`, async (page) => {
      await panelsAnswered(page)
      const panel = (id) => page.locator(`[data-panel=${id}]`)
      assert.equal(await panel('stat').getByTestId('stat-value').innerText(), '2')
      const by = Object.values(await valuesOf(`sum by (service) (${FORTY})`, 'service')).sort((a, b) => b - a).slice(0, 3)
      assert.deepEqual((await panel('table').locator('tbody tr').allInnerTexts()).map((r) => Number(r.split(/\s+/).filter(Boolean)[1])), by)
      assert.equal(await panel('line').locator('.vz-legend-table tbody tr').count(), 5)
      await panel('none').getByTestId('panel-empty').waitFor()
      assert.match(await panel('refused').getByTestId('panel-error-message').innerText(), /limitk/)
      assert.equal(await page.evaluate(() => window.__ran), undefined)
      assert.equal(await words(page, 'load-summary'), '6 panels, 5 answered and 1 not.')
    }),
  )

  test('APP-32 choosing a variable\'s value asks the panels again and is in the address, so a reload and a link keep it', { skip }, () =>
    view(`/dashboards?id=${board}`, async (page) => {
      await panelsAnswered(page)
      const choice = page.locator('#var-n')
      await page.waitForFunction(() => document.querySelectorAll('#var-n option').length >= 5)
      await choice.selectOption('e')
      await page.waitForFunction(() => document.querySelector('[data-testid=stat-value]')?.innerText === '5')
      assert.equal(params(page)['var.n'], 'e')
      await page.reload()
      await page.waitForFunction(() => document.querySelector('[data-testid=stat-value]')?.innerText === '5')
      await choice.selectOption('*')
      await page.waitForFunction(() => document.querySelector('[data-testid=stat-value]')?.innerText === '15')
    }),
  )

  test('APP-33 "Open in Explore" carries a panel\'s query and range, and Back returns to the dashboard', { skip }, () =>
    view(`/dashboards?id=${board}`, async (page) => {
      await panelsAnswered(page)
      await page.locator('[data-panel=line]').getByTestId('open-in-explore').click()
      await page.getByTestId('result').waitFor()
      assert.equal(params(page).q, FIVE)
      assert.equal(params(page).from, 'now-15m')
      await answered(page)
      await page.goBack()
      await panelsAnswered(page)
      assert.match(await at(page), new RegExp(`^/dashboards\\?id=${board}`))
    }),
  )

  test('APP-34 a link to a deleted dashboard, or to one that never was, says so and leads to the list', { skip }, () =>
    view(`/dashboards?id=${gone}`, async (page) => {
      await page.getByTestId('dashboard-error').waitFor()
      assert.match(await words(page, 'dashboard-error'), /deleted/i)
      await page.goto('/dashboards?id=never_there')
      await page.getByTestId('dashboard-error').waitFor()
      await page.getByTestId('to-list').click()
      await page.getByTestId('dashboards-list').waitFor()
    }),
  )

  test('APP-35 the list says when it was read, also while a search is under way', { skip, todo: 'APP-F16: "Read 1 Jan 1970 00:00."' }, () =>
    view('/dashboards', async (page) => {
      await page.getByTestId('dashboard-row').first().waitFor()
      await slow(page, '**/api/v1/control/dashboards?**', 1_500)
      await page.getByTestId('dashboards-search').fill(runId)
      await page.waitForURL(new RegExp(`q=${runId}`))
      await page.waitForTimeout(300)
      assert.doesNotMatch(await words(page, 'dashboards-sub'), /1970/)
    }),
  )

  test('APP-36 a dashboard that cannot be read again keeps the figures it had', { skip, todo: 'APP-F2: every panel becomes an error, no banner says why, and nothing asks again' }, () =>
    view(`/dashboards?id=${board}`, async (page) => {
      await panelsAnswered(page)
      await page.route('**/api/**', (route) => route.abort('connectionrefused'))
      await page.getByTestId('refresh').click()
      await page.locator('[data-panel=line]').getByTestId('panel-error').waitFor({ timeout: 5_000 }).catch(() => {})
      assert.equal(await page.locator('[data-panel=stat]').getByTestId('stat-value').count(), 1)
    }),
  )

  test('APP-37 a variable with several values shows which are chosen', { skip, todo: 'APP-F13: only the first is, while the panels use them all' }, () =>
    view(`/dashboards?id=${board}`, async (page) => {
      await panelsAnswered(page)
      assert.deepEqual(await page.locator('[data-testid=variable-many] button[aria-pressed=true]').allInnerTexts(), ['a', 'b'])
    }),
  )
})

describe('monitors', { concurrency: 3 }, () => {
  before(async () => {
    if (skip) return
    await eventually('the monitors to fire', async () => (await Promise.all(FIRING.map(monitorOf))).every((m) => m.state === 'firing'), { within: 90_000 })
  })

  test('APP-40 the list of monitors opens on what needs attention, and "All" has every monitor with the state the API gives', { skip }, () =>
    view('/monitors', async (page) => {
      const row = (what) => page.locator(`[data-testid=monitor-row][data-monitor=${monitors[what]}]`)
      await row('firing').waitFor()
      assert.equal(await row('fine').count(), 0)
      await page.locator('[data-filter=all]').click()
      await row('fine').waitFor()
      assert.equal(await row('firing').getAttribute('data-state'), 'firing')
      assert.equal(await row('fine').getAttribute('data-state'), (await monitorOf('fine')).state)
      assert.match((await row('firing').innerText()).replace(/\s+/g, ' '), / 5 .*> 4/)
    }),
  )

  test('APP-41 acknowledging a firing monitor is recorded, another person sees it within 30 s without a reload, and it can be taken back', { skip }, () =>
    view(`/monitors?id=${monitors.acknowledged}`, async (page) =>
      view(`/monitors?id=${monitors.acknowledged}`, async (other) => {
        await other.getByTestId('acknowledge').waitFor()
        await page.getByTestId('acknowledge').click()
        await page.getByTestId('ack-done').waitFor()
        assert.ok((await monitorOf('acknowledged')).acknowledged, 'the ruler has the acknowledgement')
        await other.getByTestId('ack-done').waitFor({ timeout: 40_000 })
        await page.getByTestId('unacknowledge').click()
        await page.getByTestId('acknowledge').waitFor()
        assert.equal((await monitorOf('acknowledged')).acknowledged, null)
      }, { key: keys.viewer.key }),
    ),
  )

  test('APP-42 silencing for 15 min is what the ruler then has, and Undo takes it back', { skip }, () =>
    view(`/monitors?id=${monitors.silenced}`, async (page) => {
      await page.getByTestId('silence').click()
      await page.locator('[data-duration="15m"]').click()
      const asked = Date.now()
      await page.getByTestId('silence-confirm').click()
      await page.getByTestId('silence-done').waitFor()
      const until = (await monitorOf('silenced')).silencedUntil
      assert.ok(Math.abs(until - asked - 15 * 60_000) < 10_000, `silenced for ${(until - asked) / 60_000} min`)
      await page.waitForTimeout(1_500) // APP-F10: until the page has read the monitor again the press is dropped
      await page.getByTestId('undo').click()
      await page.getByTestId('silence').waitFor()
      assert.equal((await monitorOf('silenced')).silencedUntil, null)
    }),
  )

  test('APP-43 a key without monitors:ack sees the monitor and is told why it cannot act', { skip }, () =>
    view(`/monitors?id=${monitors.firing}`, async (page) => {
      const button = page.getByTestId('acknowledge')
      await button.waitFor()
      assert.equal(await button.getAttribute('aria-disabled'), 'true')
      assert.match(await words(page, 'act-why'), /lacks the monitors:ack scope/)
      await button.click({ force: true })
      await page.waitForTimeout(500)
      assert.equal((await monitorOf('firing')).acknowledged, null)
    }, { key: keys.viewer.key }),
  )

  test('APP-44 a link to a monitor that is not there says so and leads to the list', { skip }, () =>
    view('/monitors?id=mon_0000000000000000', async (page) => {
      await page.getByTestId('monitor-error').waitFor()
      assert.match(await words(page, 'monitor-error'), /There is no such monitor/)
      await page.getByTestId('to-list').click()
      await page.getByTestId('monitors-list').waitFor()
    }),
  )

  test('APP-45 a monitor\'s chart is read again, as its state is: here by Refresh, two minutes later', { skip, todo: 'APP-F3: the chart ends when the page was opened, and its range still says "now"' }, () =>
    view('/monitors', async (page) => {
      await page.clock.install()
      await page.goto(`/monitors?id=${monitors.firing}`)
      await page.locator('[data-testid=monitor-chart][data-state=drawn]').waitFor()
      let asked = 0
      page.on('request', (r) => (asked += r.url().includes('/api/v1/query_range') ? 1 : 0))
      await page.clock.fastForward('02:00')
      await page.getByTestId('refresh').click()
      await page.waitForTimeout(3_000)
      assert.ok(asked > 0, 'the chart\'s query was sent again')
    }),
  )

  test('APP-46 a monitor\'s page does not say somebody was notified when the delivery failed', { skip, todo: 'APP-F1: it says "Notified … at", only the history says it failed' }, () =>
    view('/monitors', async (page) => {
      // The ruler's answer as it was for a webhook that answered 405, on a monitor of this run.
      await page.route(`**/api/v1/monitors/${monitors.firing}`, async (route) => {
        const answer = await (await route.fetch()).json()
        const at = answer.monitor.firingSince + 1_500
        answer.monitor.notifies = [{ name: 'on-call', integrations: [{ kind: 'webhook', channel: null, signed: false }] }]
        for (const a of answer.monitor.alerts) Object.assign(a, { lastNotifiedAt: at, nextRepeatAt: at + 4 * 3_600_000, handedOff: true })
        answer.history.entries.push({ at, source: 'notifier', kind: 'notified', receiver: 'on-call', integration: 'webhook[0]', channel: null, status: 'firing', repeat: false, fingerprints: answer.monitor.alerts.map((a) => a.fingerprint), idempotencyKey: 'x', deliveredAt: null, failed: 'HTTP 405' })
        answer.history.entries.sort((a, b) => a.at - b.at)
        await route.fulfill({ json: answer })
      })
      await page.goto(`/monitors?id=${monitors.firing}`)
      await page.getByTestId('monitor-history').getByText(/Notified on-call.*HTTP 405/).waitFor()
      assert.doesNotMatch(await words(page, 'monitor-sub'), /Notified on-call/)
    }),
  )

  test('APP-47 who acknowledged a monitor is "you" in the tab that did it', { skip, todo: 'APP-F4: a tab never recognises its own key, and shows a part of it in place of a name' }, () =>
    view(`/monitors?id=${monitors.mine}`, async (page) => {
      await page.getByTestId('acknowledge').click()
      assert.match(await page.getByTestId('ack-done').innerText({ timeout: 5_000 }), /by you/)
    }),
  )

  test('APP-48 a monitor deleted while its page is open: Refresh says that it is gone', { skip, todo: 'APP-F5: the last state stays, with no word but its age' }, () =>
    view(`/monitors?id=${monitors.removed}`, async (page) => {
      await page.getByTestId('threshold-text').waitFor() // the monitor has been read, not only named
      ok(await http('DELETE', `/api/v1/monitors/${monitors.removed}`, { key: keys.maker.key }), 200, 204)
      await page.getByTestId('refresh').click()
      await page.waitForTimeout(3_000)
      assert.match(await page.locator('main').innerText(), /no such monitor|deleted|gone/i)
    }),
  )

  test('APP-49 Undo works as soon as it is offered', { skip, todo: 'APP-F10: the press is dropped while the page reads the monitor again' }, () =>
    view(`/monitors?id=${monitors.undone}`, async (page) => {
      await page.getByTestId('silence').click()
      await slow(page, `**/api/v1/monitors/${monitors.undone}`, 1_000)
      await page.getByTestId('silence-confirm').click()
      await page.getByTestId('undo').click()
      await page.waitForTimeout(3_000)
      assert.equal((await monitorOf('undone')).silencedUntil, null)
    }),
  )

  test('APP-50 a monitor\'s value and threshold carry the unit the monitor names', { skip, todo: 'APP-F11: the unit is dropped, and from 1,000 a value reads 1.00e+3' }, () =>
    view('/monitors', async (page) => {
      const row = page.locator(`[data-testid=monitor-row][data-monitor=${monitors.firing}]`)
      await row.waitFor()
      assert.match((await row.innerText()).replace(/\s+/g, ' '), /5 items.*> 4 items/)
    }),
  )
})

describe('settings and keys, and what goes wrong', { concurrency: 3 }, () => {
  test('APP-60 an admin makes a key in Settings: its secret is shown once and works until the key is disabled there, and the key can be deleted', { skip }, () =>
    view('/explore', async (page) => {
      await page.goto('/settings')
      const name = `e2e ${runId} made in the app`
      await page.getByTestId('new-key').click()
      await page.getByTestId('create-name').fill(name)
      await page.locator('[data-testid=create-scopes] label').filter({ hasText: /metrics/i }).filter({ hasText: /^(?!.*(send|write))/i }).first().locator('input').check()
      await page.getByTestId('create-submit').click()
      await page.getByTestId('secret-reveal').click()
      const secret = (await page.getByTestId('secret-value').innerText()).trim()
      await page.getByTestId('secret-saved').check()
      await page.getByTestId('secret-done').click()
      const row = page.getByTestId('key-row').filter({ hasText: name })
      await row.waitFor()
      const id = await row.getAttribute('data-key-id')
      onCleanup(`key ${name}`, async () => ok(await http('DELETE', `/api/v1/control/keys/${id}`, { key: target().owner, query: { confirmName: name } }), 200, 204, 404))
      assert.equal(await page.evaluate((s) => document.documentElement.innerHTML.includes(s), secret), false, 'the secret is not in the page any more')
      const status = async () => (await http('GET', '/api/v1/query', { key: secret, query: { query: '1' } })).status
      await eventually('the new key to work', async () => (await status()) === 200, { within: 60_000 })
      await page.getByTestId(`key-actions-${id}`).click()
      await page.getByTestId('key-toggle').click()
      await page.waitForFunction((k) => document.querySelector(`[data-testid=key-row][data-key-id="${k}"]`)?.dataset.state === 'disabled', id)
      await eventually('the disabled key to be refused', async () => (await status()) === 401, { within: 90_000 }) // a minute is promised
      await page.getByTestId(`key-actions-${id}`).click()
      await page.getByTestId('key-delete').click()
      await page.getByTestId('delete-confirm').fill(name)
      await page.getByTestId('delete-submit').click()
      await row.waitFor({ state: 'detached' })
    }, { key: target().owner }),
  )

  test('APP-61 a key without admin is told what it may do, and is shown no keys', { skip }, () =>
    view('/explore', async (page) => {
      await page.goto('/settings')
      await page.getByTestId('keys-no-admin').waitFor()
      assert.match(await words(page, 'keys-no-admin'), /needs a key with the admin scope/)
      assert.equal(await page.getByTestId('key-row').count(), 0)
    }),
  )

  test('APP-62 the theme chosen in Settings holds after a reload and in the browser\'s next tab', { skip }, () =>
    view('/explore', async (page, context) => {
      await page.goto('/settings')
      await page.getByTestId('theme-dark').click()
      const theme = (p) => p.evaluate(() => getComputedStyle(document.documentElement).colorScheme)
      assert.equal(await theme(page), 'dark')
      await page.reload()
      assert.equal(await theme(page), 'dark')
      const next = await context.newPage()
      await next.goto('/help')
      assert.equal(await theme(next), 'dark')
    }),
  )

  test('APP-70 a key deleted while a page is open: the next request says so over the last result, and signing in returns to the view', { skip }, async () => {
    const mine = await mint(['read'], { name: `e2e ${runId} to be deleted` })
    await view(explore(FIVE), async (page) => {
      await answered(page)
      ok(await http('DELETE', `/api/v1/control/keys/${mine.id}`, { key: target().owner, query: { confirmName: mine.name } }), 200, 204)
      const again = page.getByTestId('result').getByRole('button', { name: 'Sign in again' })
      // Each location keeps a key's record for up to a minute: until then a request may still be answered.
      await eventually('the page to be refused', async () => {
        await page.getByTestId('run').click()
        await page.waitForTimeout(1_000)
        return (await again.count()) === 1
      }, { within: 90_000, every: 2_000 })
      assert.equal(await page.locator('.vz-legend-table tbody tr').count(), 5, 'the last result stays')
      await again.click()
      await page.getByTestId('sign-in-key').waitFor()
      assert.match(await page.locator('main').innerText(), /no longer accepts this tab.s key/i)
      await page.getByTestId('sign-in-key').fill(keys.person.key)
      await page.getByTestId('sign-in-submit').click()
      await answered(page)
      assert.equal(params(page).q, FIVE)
    }, { key: mine.key })
  })

  test('APP-71 an API that cannot be reached: the page says so, keeps the last result, and recovers by itself', { skip }, () =>
    view(explore(FIVE), async (page) => {
      await answered(page)
      await page.route('**/api/**', (route) => route.abort('connectionrefused'))
      await page.getByTestId('run').click()
      await page.getByTestId('offline-banner').waitFor()
      assert.equal(await page.locator('.vz-legend-table tbody tr').count(), 5, 'the last result stays')
      await page.unroute('**/api/**')
      await page.getByTestId('offline-banner').waitFor({ state: 'detached', timeout: 25_000 })
    }),
  )

  test('APP-72 a slow query says it is waiting, can be cancelled after 2 s, and leaves the last result on screen', { skip }, () =>
    view(explore(FIVE), async (page) => {
      await answered(page)
      await page.route(RANGE, () => {})
      await page.getByTestId('run').click()
      await page.getByTestId('progress-text').waitFor()
      await page.getByTestId('cancel').click()
      await page.getByTestId('halted').waitFor()
      assert.equal(await page.locator('.vz-legend-table tbody tr').count(), 5, 'the last result stays')
    }),
  )

  test('APP-73 a busy API (429, 503) is asked again after the time it names; a failure (500) is not, and is said in its words', { skip }, () =>
    view(explore(FIVE), async (page) => {
      await answered(page)
      let asked = 0
      for (const status of [429, 503]) {
        asked = 0
        await page.route(RANGE, (route) => (++asked === 1 ? refusal(status, 'busy', 'come back in a second', { 'Retry-After': '1' })(route) : route.continue()))
        await page.getByTestId('run').click()
        await eventually('the second request', () => asked >= 2, { within: 8_000, every: 100 })
        await answered(page)
        await page.unroute(RANGE)
        assert.equal(await page.locator('.vz-legend-table tbody tr').count(), 5)
      }
      asked = 0
      await page.route(RANGE, (route) => (asked++, refusal(500, 'internal', 'the disk is on fire')(route)))
      await page.getByTestId('run').click()
      await page.getByText('the disk is on fire').first().waitFor()
      await page.waitForTimeout(1_500)
      assert.equal(asked, 1)
    }),
  )

  test('APP-74 a release while a page is open: the editor\'s old file is gone, and the query stays readable and Run still works', { skip, todo: 'APP-F7: the whole page stops' }, () =>
    inTab({}, async (page) => {
      const asked = page.waitForRequest('**/assets/PromqlEditor-*.js')
      await page.route('**/assets/PromqlEditor-*.js', (route) => refusal(404, 'not_found', 'no such file')(route))
      await signIn(page, keys.person.key, explore(FIVE))
      await asked
      await page.waitForTimeout(1_000)
      assert.equal(await page.getByText('This page stopped working').count(), 0)
      await page.getByTestId('query-well').waitFor()
      await page.getByTestId('run').click()
      await answered(page)
    }),
  )

  test('APP-75 Run while the browser is offline says that there is no connection', { skip, todo: 'APP-F2: nothing is sent and nothing is said' }, () =>
    view(explore(FIVE), async (page, context) => {
      await answered(page)
      await context.setOffline(true)
      await page.getByTestId('run').click()
      await page.waitForTimeout(4_000)
      assert.ok(await page.locator('[data-testid=offline-banner], [data-testid=result] [role=alert]').count(), 'a banner or a message')
    }),
  )
})

describe('for everyone', () => {
  test('APP-80 every view, light at 1440 px and dark at 400 px by touch: nothing against WCAG 2.2 AA, no sideways scroll', { skip: noAxe }, async () => {
    const views = [
      ['/explore', 'start-state'], [explore(FORTY), 'result-meta'], [explore(MANY, { view: 'table' }), 'result-table'], ['/dashboards', 'dashboard-row'], [`/dashboards?id=${board}`, 'stat-value'],
      ['/monitors?filter=all', 'monitor-row'], [`/monitors?id=${monitors.firing}`, 'monitor-history'], ['/settings', 'keys-no-admin'], ['/help', 'help-docs'],
    ]
    const found = []
    await Promise.all(
      [{ dark: false }, { dark: true, width: 400, height: 800, touch: true }].map((mode) =>
        view('/explore', async (page) => {
          for (const [path, ready] of views) {
            await page.goto(path)
            await page.getByTestId(ready).first().waitFor()
            await page.waitForTimeout(400)
            const where = `${path.slice(0, 40)} ${JSON.stringify(mode)}`
            for (const v of await axe(page)) found.push(`${where}: ${v}`)
            if (await sideways(page)) found.push(`${where}: scrolls sideways by ${await sideways(page)} px`)
          }
        }, mode),
      ),
    )
    assert.deepEqual(found, [])
  })

  test('APP-81 the page of an anomaly monitor fits a phone', { skip, todo: 'APP-F17: it scrolls sideways; so do the pages of SLO and expression monitors' }, () =>
    view(`/monitors?id=${monitors.unusual}`, async (page) => {
      await page.getByTestId('threshold-text').waitFor()
      assert.equal(await sideways(page), 0)
    }, { width: 400, height: 800, touch: true }),
  )
})
