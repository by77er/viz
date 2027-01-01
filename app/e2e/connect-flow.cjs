/* eslint-disable */
// Connecting an MCP client to viz, whole, in a browser (D107): the official SDK client (@modelcontextprotocol/client) starts
// it, a person reads the page, signs in and answers, and the client uses what it got. Behind the page are the real gateway,
// control plane and agent surface (real/connect/), on one origin, with the build under serve.json's headers.
// The page's rare states are e2e/connect.cjs's; that their answers have control's shape is checked here.
//
//   node e2e/connect-flow.cjs     needs `npm run build`; starts and stops its own `wrangler dev --local`; nothing reaches Cloudflare
const fs = require('node:fs')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const lib = require('./lib.cjs')
const { chromium, makeChecker, axe, overflow, hitAreas } = lib
const S = require('./connect-states.cjs')
const client = require('./connect-client.cjs')
const { InsufficientScopeError, hide } = client
const { check: note, failed, results } = makeChecker()

const PORT = Number(process.env.VIZ_CONNECT_STACK_PORT || 8861)
const SITE_PORT = PORT + 1
/** Another site than viz (which is on 127.0.0.1): where the application listens, and where a hostile page would be. */
const SITE = `http://localhost:${SITE_PORT}`
const REDIRECT = `${SITE}/callback`
const PHONE = { viewport: { width: 400, height: 800 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 }

const check = (what, ok, detail) => note(what, ok, detail === undefined ? undefined : hide(detail).slice(0, 600))
/** An application whose callback is on that site. */
class Application extends client.Application {
  constructor(name, options = {}) {
    super(name, { redirect: REDIRECT, ...options })
  }
}

const shape = (v) => (v === null ? 'null' : Array.isArray(v) ? [...new Set(v.map(shape))] : typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, shape(v[k])])) : typeof v)

/** Whether `drawn`, an answer a drawn state uses, is one control could give: what it holds is in `real` with the same kinds. An empty list is a list of anything. */
const like = (real, drawn) =>
  Array.isArray(drawn) ? Array.isArray(real) && drawn.every((d) => real.every((r) => like(r, d)))
  : drawn !== null && typeof drawn === 'object' ? real !== null && typeof real === 'object' && Object.keys(drawn).every((k) => like(real[k], drawn[k]))
  : typeof real === typeof drawn && (real === null) === (drawn === null)

async function main() {
  const { startConnectStack } = await import(pathToFileURL(path.join(lib.ROOT, 'real/connect/stack.mjs')).href)
  const other = client.site(SITE_PORT)
  await other.listening
  const stack = await startConnectStack({ port: PORT })
  const { base } = stack
  const browser = await chromium.launch()
  const contexts = []
  const open = async (options = {}) => { const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, ...options }); contexts.push(ctx); return ctx }
  const loaded = (page) => page.waitForSelector('[data-testid=facts], [data-testid=end]')
  const signIn = async (page, key) => { await page.fill('[data-testid=key-field]', key); await page.click('[data-testid=sign-in]'); await page.waitForSelector('[data-testid=approve]:not([disabled]), [data-testid=key-error], [data-testid=end]') }
  const text = (page, id) => page.locator(`[data-testid=${id}]`).innerText()
  const asVnd = async (search) => { const r = await fetch(`${base}/oauth/authorize${search}`, { headers: { Accept: 'application/vnd.viz.oauth-request+json' } }); return { status: r.status, body: await r.json() } }
  try {
    const keys = await stack.provision()
    const grants = async (key = keys.admin) => (await (await fetch(`${base}/api/v1/control/oauth/grants?status=all`, { headers: { Authorization: `Bearer ${key}` } })).json()).items

    // ---- 1. an application connects, and the person allows less than it asks for
    {
      const app = new Application('Scripted agent')
      const address = await app.start(`${base}/mcp`)
      const ctx = await open()
      const page = await ctx.newPage()
      const errors = []
      const violations = []
      page.on('pageerror', (e) => errors.push(e.message))
      page.on('console', (m) => { if (/Content Security Policy|Refused to/i.test(m.text())) violations.push(m.text()) })
      await page.goto(`${SITE}/blank`)
      const answered = []
      page.on('response', (r) => answered.push([r.status(), new URL(r.url()).pathname, r.headers()['access-control-allow-origin'] ?? null]))
      await page.goto(address)
      await loaded(page)
      check('the address the client opens ends at the approval page, with the request as it was', new URL(page.url()).pathname === '/connect' && new URL(page.url()).search === new URL(address).search, page.url())
      check('on the way: one page of control, the document, and control asked once', answered.filter(([, p]) => p === '/oauth/authorize').length === 2 && answered.filter(([, p]) => p === '/connect').length === 1 && answered.every(([s]) => s === 200), JSON.stringify(answered.map(([s, p]) => `${s} ${p}`)))
      check('who asks, in quotes, and where the access goes', (await text(page, 'client-name')) === '“Scripted agent”' && (await page.locator('[data-testid=published-on]').count()) === 0 && (await text(page, 'returns-to')).startsWith(REDIRECT) && /access to a program on this device\.$/.test(await text(page, 'rule')), await text(page, 'returns-to'))
      const asked = new URL(address).searchParams.get('scope').split(' ')
      const offered = await page.locator('[data-scope]').evaluateAll((l) => l.map((e) => [e.dataset.scope, e.checked]))
      check('what for: every scope the client asks for, ticked', offered.map(([s]) => s).sort().join(' ') === [...asked].sort().join(' ') && offered.every(([, on]) => on), JSON.stringify(offered))
      await signIn(page, keys.person)
      check('signed in with a key: whose tenant it is', (await text(page, 'tenant')) === keys.tenant && /^Signed in as Dana \(viz_/.test(await text(page, 'key')), await text(page, 'key'))
      await page.waitForTimeout(S.COUNTS)
      await page.uncheck('[data-scope="monitors:read"]')
      await page.uncheck('[data-scope="dashboards:read"]')
      await page.waitForTimeout(S.COUNTS)
      const back = other.callback()
      await page.click('[data-testid=approve]')
      const params = await back
      check('one press, and the application has its code, with its state and viz as the issuer', params.has('code') && params.get('state') === app.st && params.get('iss') === base, [...params.keys()].join())
      check('and no address of viz\'s with it', !('referer' in other.got.at(-1).headers))
      const client = await app.finish(params)
      const tools = (await client.listTools()).tools.map((t) => t.name)
      const found = await client.callTool({ name: 'search_telemetry', arguments: { q: 'checkout latency', max_tokens: 300 } })
      check('the client is connected and reads this tenant\'s telemetry', tools.includes('search_telemetry') && found.isError === false && found.content[0].text.includes('http_server_request_duration_seconds'), found.content[0].text.slice(0, 200))
      const denied = {}
      for (const [name, args] of [['list_monitors', {}], ['search_dashboards', { q: 'checkout' }], ['get_dashboard', { id: 'checkout' }], ['list_revisions', { id: 'checkout' }]]) {
        const got = await client.callTool({ name, arguments: args }).then((v) => (v.isError ? v.content[0].text : 'answered'), (e) => e)
        denied[name] = got instanceof InsufficientScopeError ? 'insufficient scope' : hide(got?.message ?? got)
      }
      check('and is refused what was not ticked, by every tool that would need it', Object.values(denied).every((d) => d === 'insufficient scope') && app.saved.scope === asked.filter((s) => !['monitors:read', 'dashboards:read'].includes(s)).join(' '), `${app.saved.scope}; ${JSON.stringify(denied)}`)
      const live = (await grants()).filter((g) => g.status === 'live')
      check('control holds one grant, with those scopes and who approved it', live.length === 1 && live[0].scopes.join(' ') === app.saved.scope && live[0].client.name === 'Scripted agent', JSON.stringify(live.map((g) => [g.scopes, g.client.name])))
      const entry = await page.evaluate(() => [location.pathname, history.length])
      await page.goBack()
      check('Back from the application does not come to the approval page again', page.url() === `${SITE}/blank`, `${entry} then ${page.url()}`)
      check('no script error and no violation of the policy on the way', errors.length === 0 && violations.length === 0, [...errors, ...violations].join(' | '))

      // The same request again: its approval was used.
      await page.goto(address)
      await loaded(page)
      await page.fill('[data-testid=key-field]', keys.person)
      await page.click('[data-testid=sign-in]')
      await page.waitForSelector('[data-testid=end]')
      check('the same request opened again cannot be approved twice, and the page says what to do', (await text(page, 'title')) === 'This was approved already' && /connect again/.test(await text(page, 'end')) && (await grants()).filter((g) => g.status === 'live').length === 1, await text(page, 'end'))
    }

    // ---- 2. an application that publishes its description (CIMD), on a phone, declined, then approved
    {
      const id = 'https://agent.example.com/oauth/client.json'
      await stack.web(id, { client_id: id, client_name: 'Pocket agent', redirect_uris: [REDIRECT] })
      const app = new Application('Pocket agent', { document: id })
      const address = await app.start(`${base}/mcp`)
      const ctx = await open({ ...PHONE, colorScheme: 'dark' })
      const page = await ctx.newPage()
      await page.goto(address)
      await loaded(page)
      check('[400, touch, dark] where the description is published, and that the access goes to a program on this device', (await text(page, 'published-on')).startsWith(id) && (await text(page, 'returns-to')).startsWith(REDIRECT) && /access to a program on this device\.$/.test(await text(page, 'rule')), `${await text(page, 'published-on')} / ${await text(page, 'returns-to')}`)
      await axe(page, 'real, CIMD, 400 dark', check)
      const o = await overflow(page)
      const areas = await hitAreas(page)
      check('[400, touch, dark] no sideways scroll, and a finger reaches every control', o.sw <= o.iw && areas.coarse && areas.small.length === 0 && areas.covered.length === 0, JSON.stringify({ ...o, ...areas }))
      const before = (await grants()).length
      let back = other.callback()
      await page.tap('[data-testid=decline]')
      const no = await back
      check('Decline tells the application: access_denied, its state, viz as the issuer, no code; nothing is stored', no.get('error') === 'access_denied' && no.get('state') === app.st && no.get('iss') === base && !no.has('code') && (await grants()).length === before, [...no.entries()].join(' '))
      // The person goes back to the application, which opens the page again. Not before the browser is there: the two would cross.
      await page.waitForURL(`${SITE}/callback?**`)
      await page.goto(address)
      await loaded(page)
      await page.fill('[data-testid=key-field]', keys.reader)
      await page.tap('[data-testid=sign-in]')
      await page.waitForSelector('[data-testid=approve]:not([disabled])')
      const rows = await page.locator('[data-scope]').evaluateAll((l) => l.map((e) => [e.dataset.scope, e.checked, e.disabled]))
      // It holds `read` and `admin`, which stands for the dashboards scopes and never for a monitors one.
      check('a key that holds less: only what it holds can be allowed, and the page says which it does not', rows.map(([s]) => s).join(' ') === 'read monitors:read dashboards:read' && rows.every(([s, on, off]) => (s === 'monitors:read' ? !on && off : on && !off)) && /Your key does not hold this/.test(await text(page, 'scopes')), JSON.stringify(rows))
      await page.waitForTimeout(S.COUNTS)
      back = other.callback()
      await page.tap('[data-testid=approve]')
      await app.finish(await back)
      check('[400, touch, dark] approved by touch; the client holds what the key holds and nothing else', app.saved.scope === 'read dashboards:read', app.saved.scope)
    }

    // ---- 3. keys that may not approve
    {
      const address = await new Application('Curious agent').start(`${base}/mcp`)
      const ctx = await open()
      const page = await ctx.newPage()
      await page.goto(address)
      await loaded(page)
      const says = {}
      for (const [what, key] of [['agent', keys.agent], ['noadmin', keys.noadmin], ['wrong', `${keys.person.slice(0, -4)}0000`]]) {
        await signIn(page, key)
        says[what] = (await page.locator('[data-testid=key-error]').count()) ? await text(page, 'key-error') : 'signed in'
      }
      check('an agent\'s key, one without admin and a wrong one are each refused at the field, in words that say which key would do', /cannot approve: it is an agent's\./.test(says.agent) && /cannot approve: it is not an admin's\./.test(says.noadmin) && /was not accepted/.test(says.wrong), JSON.stringify(says))
      check('and nothing can be approved with any of them', (await page.locator('[data-testid=approve]').count()) === 0)
      await signIn(page, keys.bare)
      const rows = await page.locator('[data-scope]').evaluateAll((l) => l.map((e) => [e.dataset.scope, e.checked]))
      check('a key with admin alone may allow what admin holds, dashboards, and no telemetry', rows.length > 1 && rows.every(([s, on]) => on === s.startsWith('dashboards:')), JSON.stringify(rows))
    }

    // ---- 4. a tab that is signed in to viz, an answer that is lost, two tabs
    {
      const app = new Application('Impatient agent')
      const address = await app.start(`${base}/mcp`)
      const ctx = await open()
      const page = await ctx.newPage()
      await page.goto(`${base}/`)
      await page.evaluate((k) => sessionStorage.setItem('viz.key', k), keys.person)
      await page.goto(address)
      await page.waitForSelector('[data-testid=approve]:not([disabled])')
      check('a tab signed in to viz is not asked for its key again', (await page.locator('[data-testid=key-field]').count()) === 0 && (await text(page, 'tenant')) === keys.tenant)
      const second = await ctx.newPage()
      await second.goto(address)
      await loaded(second)
      await signIn(second, keys.person)
      // Control approves, and its answer does not arrive.
      let lost = 0
      await page.route('**/api/v1/control/oauth/approve', async (route) => { if (lost++ === 0) { await route.fetch(); return route.abort('connectionreset') } return route.fallback() })
      await page.waitForTimeout(S.COUNTS)
      await page.click('[data-testid=approve]')
      await page.waitForSelector('[data-testid=notice]')
      const said = await text(page, 'notice')
      let back = other.callback()
      await page.click('[data-testid=approve]')
      const first = await back
      const mine = async () => (await grants()).filter((g) => g.client.name === 'Impatient agent')
      check('an approval whose answer was lost is said to be uncertain; pressing again makes one that works, and ends the lost one', /may or may not have gone through/.test(said) && (await mine()).filter((g) => g.status === 'live').length === 1 && (await mine()).filter((g) => g.revokeReason === 'replaced').length === 1, JSON.stringify((await mine()).map((g) => [g.status, g.revokeReason])))
      back = other.callback()
      await second.click('[data-testid=approve]')
      const last = await back
      const exchange = (params) => fetch(`${base}/oauth/token`, { method: 'POST', body: new URLSearchParams({ grant_type: 'authorization_code', code: params.get('code'), code_verifier: app.verifier, client_id: app.info.client_id, redirect_uri: REDIRECT, resource: `${base}/mcp` }) })
      const stale = await exchange(first)
      check('the same request approved in a second tab: the first code no longer works, the second does, and one grant is live', stale.status === 400 && (await stale.json()).error === 'invalid_grant' && (await app.finish(last)) && (await mine()).filter((g) => g.status === 'live').length === 1, `${stale.status}; ${JSON.stringify((await mine()).map((g) => [g.status, g.revokeReason]))}`)
    }

    // ---- 5. requests that cannot be approved
    {
      const app = new Application('Broken agent')
      const address = await app.start(`${base}/mcp`)
      const ctx = await open()
      const page = await ctx.newPage()
      const with_ = (change) => { const u = new URL(address); change(u.searchParams); return u.href }
      const see = async (href) => { await page.goto(href); await page.waitForSelector('[data-testid=end]'); return text(page, 'end') }
      const cases = [
        ['unknown-app', with_((q) => q.set('client_id', 'nobody')), 'viz does not know this application'],
        ['wrong-address', with_((q) => q.set('redirect_uri', 'https://evil.example/cb')), 'This link names an address the application did not register'],
        ['not-offered', with_((q) => q.set('scope', 'admin')), 'viz cannot give what this application asks for'],
      ]
      for (const [name, href, says] of cases) {
        const end = await see(href)
        const real = await asVnd(new URL(href).search)
        const drawn = S.STATES[name].facts
        check(`${name}: the page says what is wrong, with control's words for whoever makes the application, and offers no approval`, (await text(page, 'title')) === says && end.includes(real.body.detail) && (await page.locator('[data-testid=approve], [data-testid=sign-in], [data-testid=decline]').count()) === 0, end)
        check(`${name}: control's answer is the one the drawn state uses (shape, code, words)`, real.status === drawn.status && JSON.stringify(shape(real.body)) === JSON.stringify(shape(drawn.body)) && real.body.code === drawn.body.code && real.body.detail === drawn.body.detail && real.body.fix === drawn.body.fix, JSON.stringify({ real, drawn: drawn.body }))
        const evil = await page.locator('[data-testid=tell], [data-testid=end] a').count()
        check(`${name}: ${name === 'not-offered' ? 'the application can be told, at the address it registered' : 'nothing on the page leads to an address the application did not register'}`, name === 'not-offered' ? (await text(page, 'tell')) === `Return to localhost:${SITE_PORT}` : evil === 0)
      }
      const back = other.callback()
      await page.click('[data-testid=tell]')
      const told = await back
      check('told: invalid_scope, with the state', told.get('error') === 'invalid_scope' && told.get('state') === app.st, [...told.entries()].join(' '))
      const twice = await see(`${address}&state=other`)
      check('a parameter given twice is refused', (await text(page, 'title')) === 'This link is not a valid request', twice)

      const id = 'https://down.example.com/oauth/client.json'
      await stack.web(id, 'down for a moment', { status: 503, type: 'text/plain' })
      const away = with_((q) => q.set('client_id', id))
      const gone = await see(away)
      const real = await asVnd(new URL(away).search)
      check('description-away: the page says that the application\'s address did not answer; the shape is the drawn state\'s', (await text(page, 'title')) === "The application's address did not answer" && real.status === 503 && JSON.stringify(shape(real.body)) === JSON.stringify(shape(S.STATES['description-away'].facts.body)) && real.body.detail === S.STATES['description-away'].facts.body.detail && real.body.fix === S.STATES['description-away'].facts.body.fix, JSON.stringify(real))
      const bad = 'https://bad.example.com/oauth/client.json'
      await stack.web(bad, '<!doctype html>', { type: 'text/html' })
      const unusable = await see(with_((q) => q.set('client_id', bad)))
      const drawn = S.STATES['no-description'].facts.body
      check('no-description: an address that serves something else is named, and nothing of what it serves', (await text(page, 'title')) === "The application's description cannot be used" && unusable.includes(drawn.detail.replace(S.view().client.publishedOn.uri, bad)), unusable)
      const alone = await see(`${base}/connect`)
      check('the page opened by itself says how to start', (await text(page, 'title')) === 'Nothing is asking to connect' && alone.includes(`${base}/mcp`), alone)
      check('no refused request stored anything', (await grants()).filter((g) => g.client.name === 'Broken agent').length === 0)
    }

    // ---- 6. the drawn states show what control answers
    {
      const registered = await asVnd(new URL(await new Application('Cursor').start(`${base}/mcp`)).search)
      const id = 'https://shape.example.com/oauth/client.json'
      await stack.web(id, { client_id: id, client_name: 'Claude Code', redirect_uris: [REDIRECT] })
      const published = await asVnd(new URL(await new Application('Claude Code', { document: id }).start(`${base}/mcp`)).search)
      check('the facts of the drawn states have the shape of the real ones, registered and published, and the same words for the scopes', JSON.stringify(Object.entries(registered.body.words).sort()) === JSON.stringify(Object.entries(S.STATES.registered.facts.words).sort()) && JSON.stringify(shape(registered.body)) === JSON.stringify(shape(S.STATES.registered.facts)) && JSON.stringify(shape(published.body)) === JSON.stringify(shape(S.STATES.request.facts)), JSON.stringify({ real: shape(published.body), drawn: shape(S.STATES.request.facts) }))
    }

    // ---- 7. a name written to be believed or to run
    {
      const name = `<img src=x onerror="window.__ran=1">\u202Eviz\u0000 has verified this</bdi><h1>Approved</h1>`
      const address = await new Application(name).start(`${base}/mcp`)
      const page = await (await open()).newPage()
      await page.goto(address)
      await loaded(page)
      const seen = await page.evaluate(() => ({ name: document.querySelector('[data-testid=client-name]').textContent, inside: document.querySelector('[data-testid=client-name]').childElementCount, tag: document.querySelector('[data-testid=client-name]').tagName, h1: [...document.querySelectorAll('h1')].map((e) => e.textContent), ran: window.__ran ?? null, title: document.title }))
      check('is shown once, as text, isolated from the page\'s own words, without the characters that turn text around', seen.inside === 0 && seen.tag === 'BDI' && seen.ran === null && seen.h1.join() === 'An application asks to use your viz' && !/[\u202a-\u202e\u0000]/.test(seen.name) && seen.name.includes('<img src=x') && seen.title === 'An application asks to use your viz', JSON.stringify(seen))
    }

    // ---- 8. other sites: a window that opened this one, a frame, a request of their own
    {
      const app = new Application('Web agent')
      const address = await app.start(`${base}/mcp`)
      const ctx = await open()
      const page = await ctx.newPage()
      await page.goto(`${SITE}/opener?to=${encodeURIComponent(address)}`)
      const [popup] = await Promise.all([page.waitForEvent('popup'), page.click('button')])
      await loaded(popup)
      const kept = await page.evaluate(() => window.w.closed)
      await signIn(popup, keys.person)
      await popup.waitForTimeout(S.COUNTS)
      const back = other.callback()
      await popup.click('[data-testid=approve]')
      const params = await back
      await page.waitForFunction(() => window.seen.length > 0)
      const seen = await page.evaluate(() => window.seen)
      check('an application that is a web page keeps hold of the window it opened, and gets its code from it', kept === false && seen.length === 1 && seen[0].origin === SITE && seen[0].data.callback.includes('code=') && Boolean(await app.finish(params)), JSON.stringify({ kept, seen: seen.length }))
      await popup.close() // or the next window.open would find it by its name and open none
      await page.goto(`${SITE}/opener?to=${encodeURIComponent(`${base}/`)}`)
      const [plain] = await Promise.all([page.waitForEvent('popup'), page.click('button')])
      await plain.waitForLoadState()
      await page.waitForFunction(() => window.w.closed, undefined, { timeout: 5000 }).catch(() => {})
      check('every other page of viz lets go of a window that opened it (the control for the check above)', await page.evaluate(() => window.w.closed))

      const framed = {}
      for (const [what, to] of [['the address the client opens', address], ['the page', `${base}/connect${new URL(address).search}`]]) {
        await page.goto(`${SITE}/frame?to=${encodeURIComponent(to)}`)
        await page.waitForTimeout(500)
        const f = page.frames()[1]
        framed[what] = { url: f?.url(), text: await f?.evaluate(() => document.body?.innerText ?? '').catch(() => '') }
      }
      check('neither the page nor the address before it can be put in a frame', Object.values(framed).every((f) => !f.url?.startsWith(base) && !/asks to use/.test(f.text)), JSON.stringify(framed))

      await page.goto(`${SITE}/blank`)
      const before = (await grants()).length
      const handle = (await asVnd(new URL(address).search)).body.request
      const forged = await page.evaluate(async ({ base, handle }) => {
        const out = {}
        const attempt = async (name, init) => { try { const r = await fetch(`${base}/api/v1/control/oauth/approve`, { method: 'POST', credentials: 'include', ...init }); out[name] = `${r.type} ${r.status}` } catch (e) { out[name] = `blocked: ${e.name}` } }
        const body = JSON.stringify({ request: handle })
        await attempt('simple', { body, headers: { 'Content-Type': 'text/plain' }, mode: 'no-cors' })
        await attempt('readable', { body, headers: { 'Content-Type': 'text/plain' } })
        await attempt('with a header', { body, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer viz_guess' } })
        try { const r = await fetch(`${base}/oauth/authorize${location.search}?client_id=x`, { headers: { Accept: 'application/vnd.viz.oauth-request+json' } }); out.facts = `${r.type} ${r.status}` } catch (e) { out.facts = `blocked: ${e.name}` }
        return out
      }, { base, handle })
      check('another site\'s page cannot approve, nor read the facts of a request', forged.simple === 'opaque 0' && Object.entries(forged).filter(([k]) => k !== 'simple').every(([, v]) => v.startsWith('blocked')) && (await grants()).length === before, JSON.stringify(forged))
    }

    // ---- 9. without JavaScript, and without a browser
    {
      const app = new Application('Plain agent')
      const address = await app.start(`${base}/mcp`)
      const ctx = await open({ javaScriptEnabled: false })
      const page = await ctx.newPage()
      await page.goto(address)
      const door = await page.locator('body').innerText()
      check('a browser without scripts gets a page that says what this is, the rule, and where to read the request', page.url() === address && /An application asks to use your viz/.test(door) && /Approve only if you started this yourself, just now/.test(door) && /nothing has been approved/i.test(door), door)
      // For the design review (e2e/connect-shots.cjs draws everything else): this page as the real control plane writes it.
      if (process.env.VIZ_DOOR_SHOTS) {
        fs.mkdirSync(process.env.VIZ_DOOR_SHOTS, { recursive: true })
        for (const colorScheme of ['light', 'dark']) for (const [width, layout] of [[1440, { viewport: { width: 1440, height: 900 } }], [400, { viewport: { width: 400, height: 800 }, hasTouch: true, isMobile: true }]]) {
          const drawn = await (await open({ ...layout, colorScheme, deviceScaleFactor: 2, javaScriptEnabled: false })).newPage()
          await drawn.goto(address)
          await drawn.screenshot({ path: path.join(process.env.VIZ_DOOR_SHOTS, `no-script-${colorScheme}-${width}.png`) })
          await drawn.click('a')
          await drawn.screenshot({ path: path.join(process.env.VIZ_DOOR_SHOTS, `no-script-text-${colorScheme}-${width}.png`), fullPage: true })
        }
      }
      await page.click('a')
      const plain = await page.locator('body').innerText()
      const bare = await fetch(address)
      const words = await bare.text()
      check('which leads to the text form, the same a program gets that asks for no HTML', /an application asks to use your viz/i.test(plain) && plain.includes('“Plain agent”') && /curl/.test(plain) && plain.replace(/\s+/g, ' ').includes(words.trim().replace(/\s+/g, ' ').slice(0, 400)) && bare.headers.get('content-type').startsWith('text/plain') && words.includes('Plain agent'), plain.slice(0, 300))
      check('what the page shows and what the text says is the same request', (() => { const host = `localhost:${SITE_PORT}`; return words.includes(host) && plain.includes(host) })())
    }

    // ---- 10. an application that signs in again: what it had stays, unless the person says it ends
    {
      const id = 'https://again.example.com/oauth/client.json'
      await stack.web(id, { client_id: id, client_name: 'Returning agent', redirect_uris: [REDIRECT] })
      const page = await (await open()).newPage()
      const mine = async () => (await grants()).filter((g) => g.client.name === 'Returning agent').map((g) => g.revokeReason ?? g.status).sort().join(' ')
      const approveWith = (key, body) => fetch(`${base}/api/v1/control/oauth/approve`, { method: 'POST', headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then((r) => r.json())
      const connect = async (end) => {
        const app = new Application('Returning agent', { document: id })
        const address = await app.start(`${base}/mcp`)
        await page.goto(address)
        await loaded(page)
        await signIn(page, keys.person)
        const offer = (await page.locator('[data-testid=earlier]').count()) ? { words: await text(page, 'earlier'), ticked: await page.isChecked('[data-testid=earlier] input') } : null
        const real = await approveWith(keys.person, { request: (await asVnd(new URL(address).search)).body.request, dryRun: true })
        await page.waitForTimeout(S.COUNTS)
        if (end) await page.check('[data-testid=earlier] input')
        const back = other.callback()
        await page.click('[data-testid=approve]')
        await app.finish(await back)
        return { app, offer, real }
      }
      const renew = async (app) => { const r = await fetch(`${base}/oauth/token`, { method: 'POST', body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: app.saved.refresh_token, client_id: id, resource: `${base}/mcp` }) }); return `${r.status} ${(await r.json()).error ?? ''}`.trim() }
      const first = await connect(false)
      const second = await connect(false)
      check('connecting again, the page says that the application has a connection already; left alone, both work', first.offer === null && /^Also end the connection you approved on /.test(second.offer?.words ?? '') && second.offer.ticked === false && (await mine()) === 'live live' && (await first.app.client.listTools()).tools.length > 0, JSON.stringify([first.offer, second.offer, await mine()]))
      const drawn = S.STATES.earlier.dry.body
      check('the answer about a key has the shape the drawn states use, an earlier connection in it', like(second.real, drawn) && second.real.earlier.length === 1 && !like({ ...second.real, earlier: [{ grant: 'g_1' }] }, drawn), JSON.stringify({ real: shape(second.real), drawn: shape(drawn) }))
      const third = await connect(true)
      check('ticked, the earlier ones end with the approval: their applications can get no new token, and the new one works', /^Also end the 2 connections you approved before, the latest on /.test(third.offer?.words ?? '') && (await mine()) === 'live person person' && (await renew(first.app)) === '400 invalid_grant' && (await renew(second.app)) === '400 invalid_grant' && (await third.app.client.listTools()).tools.length > 0, JSON.stringify([third.offer, await mine()]))
    }
  } finally {
    for (const c of contexts) await c.close().catch(() => {})
    await browser.close()
    if (failed()) console.log(hide(stack.log()))
    await stack.stop()
    await other.close()
  }
  console.log(`\n${results.length - failed()} of ${results.length} checks passed`)
  process.exit(failed() ? 1 : 0)
}
main().catch((e) => { console.error(hide(e?.stack ?? e)); process.exit(1) })
