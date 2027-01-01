/* eslint-disable */
// Connecting an MCP client to a stage of viz (D107), whole: what the local suites cannot show, because there the gateway, the
// headers and the network are local and the web beyond viz is a fake. The official SDK client starts the connection, a browser opens
// what it gives, a person's part is played, and the client uses what it got.
//
//   node spikes/s24-consent-page/stage.cjs --url-file <file> --key-file <file> [--runs 10] [--shots <dir>]
//
// The stage's address and the owner key are read from files, so neither is on a command line; neither is printed (the address
// is written <stage>). Chromium goes out through HTTPS_PROXY when it is set. Images show the address: keep them out of the repository.
const fs = require('node:fs')
const path = require('node:path')
const APP = path.resolve(__dirname, '../../app')
const { chromium, makeChecker, axe, overflow, hitAreas } = require(path.join(APP, 'e2e/lib.cjs'))
const { Application, InsufficientScopeError, hide, site } = require(path.join(APP, 'e2e/connect-client.cjs'))

const arg = (name, fallback) => { const i = process.argv.indexOf(`--${name}`); return i === -1 ? fallback : process.argv[i + 1] }
const BASE = fs.readFileSync(arg('url-file'), 'utf8').trim().replace(/\/$/, '')
const KEY = fs.readFileSync(arg('key-file'), 'utf8').trim()
const RUNS = Number(arg('runs', 10))
const SHOTS = arg('shots')
const PORT = Number(process.env.VIZ_STAGE_SITE_PORT || 8871)
/** The description Claude Code publishes (D99). It lists loopback addresses with no port, which stand for any (D100). */
const CLAUDE_CODE = 'https://claude.ai/oauth/claude-code-client-metadata'
const DESK = { viewport: { width: 1440, height: 900 } }
const PHONE = { viewport: { width: 400, height: 800 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 }

const clean = (s) => hide(String(s).split(BASE).join('<stage>').split(new URL(BASE).host).join('<stage>'))
for (const k of ['log', 'error']) { const plain = console[k]; console[k] = (...a) => plain(...a.map(clean)) }
const { check, failed, results } = makeChecker()
const words = (page, id) => page.locator(`[data-testid=${id}]`).innerText()
const ms = (list) => { const s = [...list].sort((a, b) => a - b); const at = (p) => Math.round(s[Math.min(s.length - 1, Math.ceil(p * s.length) - 1)]); return `median ${at(0.5)} ms, p75 ${at(0.75)} ms, worst ${at(1)} ms (n=${s.length})` }

async function main() {
  const other = site(PORT)
  await other.listening
  const redirect = `${other.origin}/callback`
  const browser = await chromium.launch(process.env.HTTPS_PROXY ? { proxy: { server: process.env.HTTPS_PROXY, bypass: 'localhost,127.0.0.1' } } : {})
  const open = (options) => browser.newContext(options)
  const loaded = (page) => page.waitForSelector('[data-testid=facts], [data-testid=end]')
  const ready = (page) => page.waitForSelector('[data-testid=approve]:not([disabled])')
  const shot = async (page, name) => { if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage: true }) } }
  const grants = async () => (await (await fetch(`${BASE}/api/v1/control/oauth/grants?status=all`, { headers: { Authorization: `Bearer ${KEY}` } })).json()).items
  try {
    // ---- what Cloudflare serves
    {
      const get = (p, accept) => fetch(`${BASE}${p}`, { headers: { Accept: accept }, redirect: 'manual' })
      const door = await get('/oauth/authorize?client_id=x', 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8')
      const html = await door.text()
      check('/oauth/authorize gives a browser the page that opens /connect: not stored, not framed, no referrer', door.status === 200 && door.headers.get('cache-control') === 'no-store' && door.headers.get('x-frame-options') === 'DENY' && door.headers.get('referrer-policy') === 'no-referrer' && html.includes("location.replace('/connect'+location.search)"), JSON.stringify([...door.headers]))
      const plain = await get('/oauth/authorize?client_id=x', '*/*')
      check('and plain text to a program', plain.headers.get('content-type').startsWith('text/plain') && (await plain.text()).startsWith('viz: '), plain.headers.get('content-type'))
      const [connect, home] = [await get('/connect', 'text/html'), await get('/', 'text/html')]
      check('/connect is served without Cross-Origin-Opener-Policy, every other page with it; neither can be framed', connect.headers.get('cross-origin-opener-policy') === null && home.headers.get('cross-origin-opener-policy') === 'same-origin' && [connect, home].every((r) => r.headers.get('x-frame-options') === 'DENY' && /frame-ancestors 'none'/.test(r.headers.get('content-security-policy'))), JSON.stringify([...connect.headers]))
    }

    // ---- an application that registers itself, less than it asks for
    {
      const app = new Application('Scripted agent', { redirect })
      const address = await app.start(`${BASE}/mcp`)
      const ctx = await open(DESK)
      const page = await ctx.newPage()
      const errors = []
      page.on('pageerror', (e) => errors.push(e.message))
      page.on('console', (m) => { if (m.type() === 'error' || /Content Security Policy/i.test(m.text())) errors.push(m.text()) })
      await page.goto(address)
      await loaded(page)
      check('[1440] the client\'s address ends at the approval page, with the request as it was', new URL(page.url()).pathname === '/connect' && new URL(page.url()).search === new URL(address).search, page.url())
      check('[1440] who asks, and where the answer goes', (await words(page, 'client-name')) === '“Scripted agent”' && (await words(page, 'returns-to')).startsWith(redirect), await words(page, 'returns-to'))
      await page.fill('[data-testid=key-field]', KEY)
      await page.click('[data-testid=sign-in]')
      await ready(page)
      check('[1440] the tenant and the key, before anything can be approved', (await words(page, 'key')).startsWith('Signed in as owner (viz_') && (await words(page, 'tenant')).length > 0, await words(page, 'key'))
      await shot(page, 'registered-1440')
      await page.waitForTimeout(1100)
      await page.uncheck('[data-scope="monitors:read"]')
      await page.waitForTimeout(1100)
      const back = other.callback()
      await page.click('[data-testid=approve]')
      const params = await back
      check('one press, and the application has its code, its state and viz as the issuer', params.has('code') && params.get('state') === app.st && params.get('iss') === BASE, [...params.keys()].join())
      check('and no address of viz\'s with it', !('referer' in other.got.at(-1).headers))
      const client = await app.finish(params)
      const tools = (await client.listTools()).tools.map((t) => t.name)
      const found = await client.callTool({ name: 'search_telemetry', arguments: { q: 'anything', max_tokens: 300 } })
      check(`the client is connected: ${tools.length} tools, and search_telemetry answers`, tools.includes('search_telemetry') && found.isError !== true, found.content?.[0]?.text?.slice(0, 200))
      const denied = await client.callTool({ name: 'list_monitors', arguments: {} }).then(() => null, (e) => e)
      check('and it is refused what was not ticked', denied instanceof InsufficientScopeError && !app.saved.scope.split(' ').includes('monitors:read'), `${app.saved.scope}; ${denied?.name}`)
      await page.goto(address)
      await loaded(page)
      await page.fill('[data-testid=key-field]', KEY)
      await page.click('[data-testid=sign-in]')
      await page.waitForSelector('[data-testid=end]')
      check('the same request cannot be approved twice', (await words(page, 'title')) === 'This was approved already', await words(page, 'title'))
      check('no script error and no violation of the policy', errors.filter((e) => !/status of 409/.test(e)).length === 0, errors.join(' | '))
      await ctx.close()
    }

    // ---- Claude Code's own published description, read by viz on Cloudflare, on a phone
    {
      const app = new Application('Claude Code', { redirect, document: CLAUDE_CODE })
      const address = await app.start(`${BASE}/mcp`)
      const ctx = await open({ ...PHONE, colorScheme: 'dark' })
      const page = await ctx.newPage()
      await page.goto(address)
      await loaded(page)
      check('[400, touch, dark] a real published description: who, and on which site', new URL(address).searchParams.get('client_id') === CLAUDE_CODE && (await words(page, 'client-name')) === '“Claude Code”' && (await words(page, 'published-on')).startsWith(CLAUDE_CODE), await words(page, 'published-on'))
      await shot(page, 'claude-code-400-dark')
      await axe(page, 'stage, 400 dark', check)
      const [o, areas] = [await overflow(page), await hitAreas(page)]
      check('[400, touch, dark] no sideways scroll, and a finger reaches every control', o.sw <= o.iw && areas.coarse && areas.small.length === 0 && areas.covered.length === 0, JSON.stringify({ ...o, small: areas.small, covered: areas.covered }))
      let back = other.callback()
      await page.tap('[data-testid=decline]')
      const no = await back
      check('[400, touch, dark] Decline tells the application so', no.get('error') === 'access_denied' && no.get('state') === app.st && no.get('iss') === BASE && !no.has('code'), [...no.keys()].join())
      await page.goto(address)
      await loaded(page)
      await page.fill('[data-testid=key-field]', KEY)
      await page.tap('[data-testid=sign-in]')
      await ready(page)
      await page.waitForTimeout(1100)
      back = other.callback()
      await page.tap('[data-testid=approve]')
      const client = await app.finish(await back)
      check('[400, touch, dark] approved by touch, and the client is connected', (await client.listTools()).tools.length > 0, app.saved.scope)

      // The same application signs in again, as after its credentials were lost: a new grant, and the one it had ends if the person says so.
      const again = new Application('Claude Code', { redirect, document: CLAUDE_CODE })
      await page.goto(await again.start(`${BASE}/mcp`))
      await loaded(page)
      await page.fill('[data-testid=key-field]', KEY)
      await page.tap('[data-testid=sign-in]')
      await ready(page)
      const offer = (await page.locator('[data-testid=earlier]').count()) ? await words(page, 'earlier') : 'none'
      await shot(page, 'claude-code-again-400-dark')
      await page.waitForTimeout(1100)
      await page.tap('[data-testid=earlier] input')
      await page.waitForTimeout(1100)
      back = other.callback()
      await page.tap('[data-testid=approve]')
      const next = await again.finish(await back)
      const renew = await fetch(`${BASE}/oauth/token`, { method: 'POST', body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: app.saved.refresh_token, client_id: CLAUDE_CODE, resource: `${BASE}/mcp` }) })
      check('[400, touch, dark] connecting again, the page offers to end the earlier connection; ticked, that one can get no new token and the new one works', /^Also end the connection you approved on /.test(offer) && renew.status === 400 && (await renew.json()).error === 'invalid_grant' && (await next.listTools()).tools.length > 0, offer)
      await ctx.close()
    }

    // ---- an application that is a web page: it opens a window and waits for it
    {
      const app = new Application('Web agent', { redirect })
      const address = await app.start(`${BASE}/mcp`)
      const ctx = await open(DESK)
      const page = await ctx.newPage()
      await page.goto(`${other.origin}/opener?to=${encodeURIComponent(address)}`)
      const [popup] = await Promise.all([page.waitForEvent('popup'), page.click('button')])
      await loaded(popup)
      const lost = await page.evaluate(() => window.w.closed)
      await popup.fill('[data-testid=key-field]', KEY)
      await popup.click('[data-testid=sign-in]')
      await ready(popup)
      await popup.waitForTimeout(1100)
      const back = other.callback()
      await popup.click('[data-testid=approve]')
      const params = await back
      await page.waitForFunction(() => window.seen.length > 0)
      check('a web page keeps hold of the window it opened, and gets its code from it', lost === false && (await page.evaluate(() => window.seen[0].data.callback)).includes('code=') && Boolean(await app.finish(params)))
      await page.goto(`${other.origin}/frame?to=${encodeURIComponent(address)}`)
      await page.waitForTimeout(1500)
      const f = page.frames()[1]
      check('the page cannot be put in a frame', !f?.url().startsWith(BASE), f?.url())
      await ctx.close()
    }

    // ---- requests that cannot be approved
    {
      const address = await new Application('Broken agent', { redirect }).start(`${BASE}/mcp`)
      const ctx = await open(DESK)
      const page = await ctx.newPage()
      for (const [what, change, says] of [['an application viz does not know', (q) => q.set('client_id', 'nobody'), 'viz does not know this application'], ['an address it did not register', (q) => q.set('redirect_uri', 'https://evil.example/cb'), 'This link names an address the application did not register']]) {
        const u = new URL(address)
        change(u.searchParams)
        await page.goto(u.href)
        await page.waitForSelector('[data-testid=end]')
        check(`${what}: the page says so, and offers nothing to approve and nowhere to go`, (await words(page, 'title')) === says && (await page.locator('[data-testid=approve], [data-testid=sign-in], [data-testid=decline], [data-testid=end] a').count()) === 0, await words(page, 'end'))
      }
      await ctx.close()
    }

    // ---- how long it takes from here
    const times = { open: [], key: [], approve: [] }
    for (const [width, layout] of [[1440, DESK], [400, PHONE]]) {
      for (let i = 0; i < RUNS / 2; i++) {
        const app = new Application(`Timed agent ${width} ${i}`, { redirect })
        const address = await app.start(`${BASE}/mcp`)
        const ctx = await open(layout)
        const page = await ctx.newPage()
        let t = performance.now()
        await page.goto(address)
        await page.waitForSelector('[data-testid=facts]')
        times.open.push(performance.now() - t)
        await page.fill('[data-testid=key-field]', KEY)
        t = performance.now()
        await page.click('[data-testid=sign-in]')
        await ready(page)
        times.key.push(performance.now() - t)
        await page.waitForTimeout(1100)
        const back = other.callback()
        t = performance.now()
        await page.click('[data-testid=approve]')
        await back
        times.approve.push(performance.now() - t)
        await ctx.close()
      }
    }
    console.log(`\nfrom here, through a proxy, a new browser profile each time (no cache), half at 1440 px and half at 400 px:`)
    console.log(`  the client's address opened -> who asks is on screen (two documents, the page's script, the request read): ${ms(times.open)}`)
    console.log(`  Sign in pressed -> Approve can be pressed (whoami and a dry run at once): ${ms(times.key)}`)
    console.log(`  Approve pressed -> the application has its code: ${ms(times.approve)}`)
    const all = await grants()
    console.log(`  grants the control plane holds now: ${all.length}, of which live ${all.filter((g) => g.status === 'live').length}`)
  } finally {
    await browser.close()
    await other.close()
  }
  console.log(`\n${results.length - failed()} of ${results.length} checks passed`)
  process.exit(failed() ? 1 : 0)
}
main().catch((e) => { console.error(e?.stack ?? e); process.exit(1) })
