/* eslint-disable */
// What a person sees when the API refuses, is busy or stops a query: the error states, against
// the mock, which fails on request exactly as the real API fails (mock/server.ts, /__mock/fail;
// e2e/contract.cjs checks those answers against the real stack where it can produce them).
//
//   node e2e/errors.cjs        needs `npm run build`; starts the mock and vite preview itself
//
// Checks:
//   busy, no Retry-After      a 503 page from the platform (no envelope): the line says the API is
//                             busy and when it asks again (1, 2, 4 s); the previous result stays;
//                             after four tries, the error state says how many tries over how long,
//                             that the answer was not the API's, and never "change the query"
//   busy, Retry-After: 1      the real API's "the query service is busy": asked again after 1 s each time
//   busy, then an answer      a 503 with Retry-After: 1, then success: the result, no error
//   429 with Retry-After: 10  "limiting requests … Asking again in 10 s", and Cancel works
//   502 from the gateway      retried like a 503
//   503 timeout               not retried; the advice names the time limit
//   401, 403                  the advice names the key; the button opens Settings
//   a warning                 the banner says the result may be incomplete
const lib = require('./lib.cjs')
const { APP, MOCK, Q_RATE, Q_CPU, url, startServers, setMockFailure } = lib

const { check, timed, results, failed } = lib.makeChecker()

async function ready(page) {
  await page.waitForSelector('[data-testid=chart] tbody tr[data-key]')
  await page.waitForSelector('[data-testid=chart] svg.vz-plot .vz-line', { state: 'attached' })
  await page.waitForSelector('.cm-content')
}
const text = (page, sel) => page.$eval(sel, (e) => e.textContent.replace(/\s+/g, ' ').trim()).catch(() => '')
const queryRanges = (requests) => requests.filter((r) => r.url().includes('/api/v1/query_range')).length
/** Until the run button is no longer busy: the wait (and its retries) is over. */
async function settled(page, timeout = 15000) {
  await page.waitForFunction(() => document.querySelector('[data-testid=run]')?.getAttribute('aria-busy') === 'true', null, { timeout: 2000 }).catch(() => {})
  await page.waitForFunction(() => document.querySelector('[data-testid=run]')?.getAttribute('aria-busy') === 'false', null, { timeout })
}

async function main() {
  const stop = await startServers()
  const browser = await lib.launch()
  try {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' })
    const page = await ctx.newPage()
    const pageErrors = []
    lib.onPageError(page, (e) => pageErrors.push(e.message))
    const requests = []
    page.on('request', (r) => requests.push(r))

    // ---- busy with no Retry-After (the platform's 503 page), four times: retried at 1, 2 and 4 s, then the error state.
    await page.goto(url(Q_RATE)); await ready(page)
    await setMockFailure('platform', 4)
    let n0 = queryRanges(requests)
    let t0 = Date.now()
    await page.click('[data-testid=run]')
    await page.waitForSelector('[data-testid=progress-text]')
    await page.waitForFunction(() => /Trying again in/.test(document.querySelector('[data-testid=progress-text]')?.textContent || ''))
    const line = await text(page, '[data-testid=progress-text]')
    const kept = (await page.$$('[data-testid=chart] tbody tr[data-key]')).length
    check('busy (503, no Retry-After): the line says that viz is busy and when it tries again, over the previous result', /^viz is busy\. Trying again in [12] s\.$/.test(line) && kept === 4, `${line}; ${kept} legend rows kept`)
    await page.waitForSelector('[data-testid=error-state]', { timeout: 20000 })
    const took = Date.now() - t0
    const failed4 = { title: await text(page, '[data-testid=error-state] .vz-empty-title'), next: await text(page, '[data-testid=failure-next]'), server: await text(page, '[data-testid=server-words]') }
    const tries = queryRanges(requests) - n0
    check('busy four times: four tries in about 7 s (1 + 2 + 4), then the error state says so, with the answer it got for whoever is asked for help', tries === 4 && took > 6500 && failed4.title === 'viz is busy' && /^It did not answer 4 tries in \d+ s\. Try again in a moment\.$/.test(failed4.next) && Math.abs(Number(/in (\d+) s/.exec(failed4.next)[1]) - took / 1000) < 1.5 && /^HTTP 503/.test(failed4.server), `${tries} tries in ${took} ms; ${JSON.stringify(failed4)}`)
    timed('… and the tries end within 12 s', took < 12000, `${took} ms`)
    check('busy: the error state offers to try again', (await text(page, '[data-testid=error-state] [data-testid=try-again]')) === 'Try again')

    // ---- the real API's own busy refusal carries Retry-After: 1: every retry goes after 1 s.
    await setMockFailure('busy', 4)
    n0 = queryRanges(requests)
    t0 = Date.now()
    await page.click('[data-testid=try-again]')
    await page.waitForFunction(() => /Trying again in/.test(document.querySelector('[data-testid=progress-text]')?.textContent || ''))
    const busyLine1 = await text(page, '[data-testid=progress-text]')
    await page.waitForSelector('[data-testid=error-state]', { timeout: 20000 })
    const took1 = Date.now() - t0
    check('busy with Retry-After: 1 (the real API\'s): asked again after 1 s each time, four tries in about 3 s', /^viz is busy\. Trying again in 1 s\.$/.test(busyLine1) && queryRanges(requests) - n0 === 4 && took1 > 2500, `${busyLine1}; ${queryRanges(requests) - n0} tries in ${took1} ms`)
    timed('… and the tries end within 7 s', took1 < 7000, `${took1} ms`)

    // ---- busy once with Retry-After: 1, then an answer: the result, and no error.
    await setMockFailure('storage', 1)
    n0 = queryRanges(requests)
    await page.click('[data-testid=try-again]')
    await settled(page)
    await page.waitForSelector('[data-testid=chart] tbody tr[data-key]', { timeout: 10000 })
    check('busy once (503, Retry-After: 1), then an answer: the result is shown and no error', queryRanges(requests) - n0 === 2 && !(await page.$('[data-testid=error-state]')), `${queryRanges(requests) - n0} tries`)

    // ---- 429 with Retry-After: 10: the line says so; Cancel stops the wait and keeps the result.
    await setMockFailure('ratelimit', 1)
    await page.click('[data-testid=run]')
    await page.waitForFunction(() => /Trying again in/.test(document.querySelector('[data-testid=progress-text]')?.textContent || ''))
    const limited = await text(page, '[data-testid=progress-text]')
    check('429 (not the viz API: a rate limit in front of it): busy, and tried again after Retry-After', /^viz is busy\. Trying again in (10|9) s\.$/.test(limited), limited)
    await page.waitForSelector('[data-testid=cancel]', { timeout: 5000 })
    await page.click('[data-testid=cancel]')
    await page.waitForSelector('[data-testid=stopped]')
    check('Cancel during a retry stops it; the previous result stays', /^Stopped before it finished\. This is the previous result\./.test(await text(page, '[data-testid=stopped]')) && (await page.$$('[data-testid=chart] tbody tr[data-key]')).length === 4)
    await setMockFailure('busy', 0)
    await settled(page)

    // ---- 502 from the gateway: retried like a 503.
    await setMockFailure('gateway', 1)
    n0 = queryRanges(requests)
    await page.click('[data-testid=run]')
    await page.waitForFunction(() => /Trying again in/.test(document.querySelector('[data-testid=progress-text]')?.textContent || ''))
    await settled(page)
    check('502 from the gateway (Retry-After: 1): retried, then the answer', queryRanges(requests) - n0 === 2 && !(await page.$('[data-testid=error-state]')))

    // ---- 503 timeout: the API's time limit. Not retried; the advice says what to change.
    await setMockFailure('timeout', 1)
    n0 = queryRanges(requests)
    await page.click('[data-testid=run]')
    await page.waitForSelector('[data-testid=error-state]')
    const tAdvice = await text(page, '[data-testid=error-state]')
    check('503 timeout: not retried, and the message says that it took too long and what to narrow', queryRanges(requests) - n0 === 1 && /^The query took too long\s?Choose a shorter time range, or select fewer series\./.test(tAdvice) && /timeout, HTTP 503: query timed out$/.test(tAdvice), tAdvice)
    await page.click('[data-testid=try-again]')
    await ready(page)

    // ---- a warning: the banner says the result may be incomplete, then the API's words.
    await page.route('**/api/v1/query_range', async (route) => {
      const res = await route.fetch()
      const body = await res.json()
      body.warnings = ['partial response: store 3 of 4 did not answer']
      await route.fulfill({ response: res, body: JSON.stringify(body) })
    })
    await page.click('[data-testid=run]')
    await page.waitForSelector('[data-testid=warnings]')
    const warn = await text(page, '[data-testid=warnings]')
    check('a warning: the banner says the result may be incomplete, then gives the API\'s words', /^The API sent a warning with this result, so it may be incomplete: partial response: store 3 of 4 did not answer$/.test(warn), warn)
    await page.unroute('**/api/v1/query_range')
    await ctx.close()

    // ---- 401 and 403 in the middle of a session: the key this tab signed in with stops working
    // (disabled, rotated, expired) or loses its read scope. The API's own answers, word for word
    // (edge/src/auth.ts), given to the next query; sign-in itself is checked in e2e/app.cjs.
    stop()
    for (let i = 0; i < 50 && ((await lib.ping(APP)) || (await lib.ping(`${MOCK}/__mock/delay`))); i++) await new Promise((r) => setTimeout(r, 100))
    const KEY = 'viz_e2eReadKey0000000_goodSecret'
    const stopMock = await lib.startMock(Number(new URL(MOCK).port), ['--require-token', KEY])
    const stopApp = await lib.startPreview(Number(new URL(APP).port), MOCK)
    try {
      for (const [label, status, errorType, error, kind, re, reason] of [
        ['401 (the key was disabled)', 401, 'unauthorized', 'invalid API key', 'auth', /^Your key no longer works\s?It was disabled, rotated or deleted, or it has expired\. Sign in with another key\./, 'refused'],
        ['403 (the key lost the read scope)', 403, 'forbidden', 'API key lacks the read scope', 'scope', /^Your key cannot read metrics\s?Sign in with a key that has the read scope\./, 'left'],
      ]) {
        const c = await lib.contextWithKey(browser, KEY)
        const p = await c.newPage()
        await p.goto(url(Q_CPU))
        await ready(p)
        await p.route('**/api/v1/query_range', (route) => route.fulfill({ status, contentType: 'application/json', headers: status === 401 ? { 'WWW-Authenticate': 'Bearer realm="viz"' } : {}, body: JSON.stringify({ status: 'error', errorType, error }) }))
        await p.click('[data-testid=run]')
        await p.waitForSelector('[data-testid=error-state]')
        const a = await text(p, '[data-testid=error-state]')
        const k = await p.getAttribute('[data-testid=error-state]', 'data-kind')
        const button = await text(p, '[data-testid=failure-sign-in]')
        await p.unroute('**/api/v1/query_range')
        await p.click('[data-testid=failure-sign-in]')
        const form = await p.waitForSelector(`[data-testid=sign-in][data-reason=${reason}]`, { timeout: 3000 }).then(() => true, () => false)
        const forgotten = await p.evaluate(() => sessionStorage.getItem('viz.key'))
        check(`${label}: the message names the key, and the button, "Sign in", forgets the key and shows the sign-in form`, k === kind && re.test(a) && button === 'Sign in' && form && forgotten === null, `${a} | ${button}`)
        if (status === 401) {
          await p.fill('[data-testid=sign-in-key]', KEY)
          await p.click('[data-testid=sign-in-submit]')
          await ready(p)
          check('401: signed in again, the same query runs at the same address', new URL(p.url()).searchParams.get('q') === Q_CPU)
        }
        await c.close()
      }
    } finally {
      stopApp()
      stopMock()
    }
    check('no page errors', pageErrors.length === 0, pageErrors.join(' | '))
  } finally {
    await browser.close()
    stop()
  }
  console.log(`\n${results.length - failed()}/${results.length} checks passed`)
  process.exit(failed() ? 1 : 0)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
