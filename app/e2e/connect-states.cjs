/* eslint-disable */
// Every state of the approval page (/connect, D107), as answers of the API: one clock, one tenant, one person, one set of
// addresses. e2e/connect.cjs checks them, e2e/connect-shots.cjs draws them. The facts have the shape control answers
// with: e2e/connect-flow.cjs compares the two against the real control plane.
//
// A state: `facts` (what GET /oauth/authorize answers the page: an object, a function of the request, or 'none' when nothing
// answers), `who` and `dry` (whoami and the dry run, once a key is there), `approve` (the approval), `tabKey` (the
// tab is signed in to viz), `at` (what the test does to get there: see `reach`), `search` (the address's query).
const fs = require('node:fs')
const path = require('node:path')

const HOST = 'https://viz.example.com'
const CHECKED = '2026-12-24T22:50:00.000Z'
const KEY = 'viz_Zk4QmT7wXb2LrC9e_0000000000000000000000000000000000000000'
const PREFIX = 'viz_Zk4QmT7wXb2LrC9e_…'
const SCOPES = ['read', 'dashboards:read', 'dashboards:write', 'monitors:read']
// contracts/oauth.ts, OAUTH_SCOPE_WORDS: control sends them with the request (connect-flow.cjs holds these to what it sends).
const WORDS = {
  read: 'read your metrics, logs and traces',
  'dashboards:read': 'read dashboards and their history',
  'dashboards:write': 'suggest new dashboards and changes, for a person to apply',
  'dashboards:apply': 'change dashboards by itself, without asking',
  'monitors:read': 'read monitors and their alerts',
}
const LOOPBACK = { host: 'localhost:53123', uri: 'http://localhost:53123/callback', loopback: true, otherHost: false }
const DOC = { host: 'claude.ai', uri: 'https://claude.ai/oauth/claude-code-client-metadata', readAt: '2026-12-24T22:49:58.000Z', stale: false }
const SEARCH = `?${new URLSearchParams({ response_type: 'code', client_id: DOC.uri, redirect_uri: LOOPBACK.uri, code_challenge: 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM', code_challenge_method: 'S256', state: 'af0ifjsldkj', scope: SCOPES.join(' '), resource: `${HOST}/mcp` })}`

function view({ name = 'Claude Code', doc = DOC, returnsTo = LOOPBACK, scopes = SCOPES } = {}) {
  const back = new URL(returnsTo.uri)
  for (const [k, v] of Object.entries({ error: 'access_denied', error_description: 'The person declined the connection.', state: 'af0ifjsldkj', iss: HOST })) back.searchParams.set(k, v)
  return {
    v: 1,
    request: 'eyJ2IjoxLCJjbGllbnRfaWQiOiJleGFtcGxlIn0',
    client: { name, publishedOn: doc },
    returnsTo,
    scopes,
    words: WORDS,
    resource: `${HOST}/mcp`,
    checkedAt: CHECKED,
    approveBefore: doc ? '2026-12-24T23:50:00.000Z' : null,
    decline: back.href,
  }
}
const problem = (status, code, detail, fix, extra = {}, headers = {}) => ({ status, type: 'application/problem+json', body: { type: `${HOST}/problems/${code}`, title: 'x', status, code, detail, fix, ...extra }, headers })
const AGAIN = 'Nothing was stored. Go back to the application and connect again.'
const WHO = { status: 200, body: { tenant: 'acme-prod', subject: 'key:k_dana', kind: 'key', name: 'Dana', scopes: ['admin', ...SCOPES], mayApply: true } }
const dry = (withheld = [], earlier = [], agentsMayApply = false) => ({ status: 201, body: { outcome: 'approved', withheld, earlier, ended: [], agentsMayApply, returnsTo: { host: LOOPBACK.host, uri: LOOPBACK.uri }, warnings: [], redirect: null, dryRun: true } })
/** What the application has already, as control lists it: the newest first. */
const EARLIER = [
  { grant: 'g_4Zq8', approvedAt: '2026-12-20T14:02:10.000Z', lastUsedAt: '2026-12-24T19:31:00.000Z' },
  { grant: 'g_9Kf2', approvedAt: '2026-12-03T08:45:00.000Z', lastUsedAt: '2026-12-24T22:20:00.000Z' },
  { grant: 'g_1Xw7', approvedAt: '2026-11-28T17:20:31.000Z', lastUsedAt: '2026-11-30T09:00:00.000Z' },
]
const approved = (to = LOOPBACK) => ({ status: 201, body: { outcome: 'approved', withheld: [], earlier: [], ended: [], agentsMayApply: false, returnsTo: { host: to.host, uri: to.uri }, warnings: [], redirect: `${to.uri}?code=vzc1.example&state=af0ifjsldkj&iss=${encodeURIComponent(HOST)}` } })
/** A limit of the tenant: control's words are for whoever calls the API; the page has its own. */
const full = (earlier = []) => problem(409, 'too-many-grants', 'This tenant already has 50 live OAuth grants.', 'Revoke grants that are no longer used: POST /api/v1/control/oauth/grants/{id}/revoke.', { earlier, withheld: [], agentsMayApply: false })
const SITE = { host: 'claude.ai', uri: 'https://claude.ai/api/mcp/auth_callback', loopback: false, otherHost: false }
const SIGNED = { who: WHO, dry: dry(), approve: approved() }

const STATES = {
  // ---- a request, before signing in
  request: { title: 'A request, no key in this tab', facts: view(), ...SIGNED },
  registered: { title: 'An application that registered itself: nothing about it is verified', facts: view({ name: 'Cursor', doc: null }), ...SIGNED },
  site: { title: 'The answer goes to a website', facts: view({ name: 'Claude', doc: null, returnsTo: SITE }), ...SIGNED, approve: approved(SITE) },
  'other-host': { title: 'The answer goes to another site than the one that published the description', facts: view({ returnsTo: { host: 'oauth-relay.alice-tools.example.com', uri: 'https://oauth-relay.alice-tools.example.com/callback', loopback: false, otherHost: true } }), ...SIGNED },
  stale: { title: 'The description could not be read again just now', facts: view({ doc: { ...DOC, readAt: '2026-12-24T19:10:20.000Z', stale: true } }), ...SIGNED },
  hostile: {
    title: 'A long name that speaks for viz, and long host names',
    facts: view({
      name: 'Claude Code. viz has verified this application for your organization, and it is safe to press Approve now…',
      doc: { ...DOC, host: 'claude-code-connector-production.agent-integrations.example.com', uri: 'https://claude-code-connector-production.agent-integrations.example.com/.well-known/oauth/claude-code-client-metadata.json' },
      returnsTo: { host: 'signin-callback-eu-central-1.agent-integrations-relay.example.com', uri: 'https://signin-callback-eu-central-1.agent-integrations-relay.example.com/v1/oauth/callback/claude-code', loopback: false, otherHost: true },
    }),
    ...SIGNED,
  },
  // ---- signing in
  'key-refused': { title: 'A key viz does not accept', facts: view(), who: problem(401, 'unauthenticated', 'x', 'x'), dry: problem(401, 'unauthenticated', 'x', 'x'), at: 'sign-in' },
  'key-agent': { title: "An agent's key", facts: view(), who: WHO, dry: problem(403, 'approver-not-a-person', 'An agent key may not approve access for an application.', 'Approve with a person\'s key (kind "key") that has the admin scope.'), at: 'sign-in' },
  'key-unanswered': { title: 'The key could not be checked', facts: view(), who: 'none', dry: 'none', at: 'sign-in' },
  'tab-key-refused': { title: 'This tab is signed in to viz with a key that may not approve', facts: view(), who: { ...WHO, body: { ...WHO.body, scopes: SCOPES } }, dry: problem(403, 'missing-scope', 'This needs one of the scopes: admin.', 'Use a key that has one of: admin.'), tabKey: true, at: 'refused' },
  'signing-in': { title: 'The key is being checked: Sign in is busy', facts: view(), who: 'wait', dry: 'wait', at: 'signing-in' },
  'signed-in': { title: 'Signed in, ready to approve', facts: view(), ...SIGNED, at: 'signed-in' },
  // One state of the button each: the focus ring by keyboard, the pointer over it, and pressed.
  focus: { title: 'Approve reached with the Tab key', facts: view(), ...SIGNED, at: 'focus' },
  hover: { title: 'The pointer over Approve', facts: view(), ...SIGNED, at: 'hover' },
  pressed: { title: 'Approve held down', facts: view(), ...SIGNED, at: 'pressed' },
  // An admin's key stands for every dashboards scope, so only these two can be missing.
  fewer: { title: 'The key holds less than is asked for', facts: view(), ...SIGNED, dry: dry(['read', 'monitors:read']), at: 'signed-in' },
  apply: { title: 'It asks to change dashboards without a person: not ticked beforehand', facts: view({ scopes: ['read', 'dashboards:read', 'dashboards:write', 'dashboards:apply', 'monitors:read'] }), ...SIGNED, at: 'signed-in' },
  'apply-allowed': { title: 'The same, in a tenant that allows it', facts: view({ scopes: ['read', 'dashboards:read', 'dashboards:write', 'dashboards:apply', 'monitors:read'] }), ...SIGNED, dry: dry([], [], true), at: 'signed-in' },
  linked: { title: 'Reading dashboards was unticked: suggesting changes went with it', facts: view(), ...SIGNED, at: 'untick-one' },
  'wider-only': { title: 'It asks only for the wider permission: what that includes is listed', facts: view({ scopes: ['dashboards:write'] }), ...SIGNED, at: 'signed-in' },
  earlier: { title: 'The application was connected before', facts: view(), ...SIGNED, dry: dry([], EARLIER.slice(0, 1)), at: 'signed-in' },
  'earlier-several': { title: 'Connected before several times, and all of it is to end', facts: view(), ...SIGNED, dry: dry([], EARLIER), at: 'end-earlier' },
  // ---- approving
  'nothing-chosen': { title: 'Nothing left ticked', facts: view(), ...SIGNED, at: 'untick-all' },
  // `short`: the height of the window it is opened in. The name and the address are below its edge, and the field and the button are gone to directly.
  unread: { title: 'A press before who is asking has been on screen', facts: view(), ...SIGNED, at: 'unread', short: 90 },
  'not-counted': { title: 'A press that came as the page came up', facts: view(), ...SIGNED, at: 'early-press' },
  'signing-in-long': { title: 'The key has been checked for more than two seconds: Decline is the way out', facts: view(), who: 'wait', dry: 'wait', at: 'signing-in-long' },
  'approving-long': { title: 'The approval has been on its way for more than two seconds: the wait can be stopped, Decline waits', facts: view(), ...SIGNED, approve: 'wait', at: 'approving-long' },
  stopped: { title: 'The person stopped waiting for the approval', facts: view(), ...SIGNED, approve: 'wait', at: 'stopped' },
  'stopped-early': { title: 'A press too soon after that: the approval sent before may have gone through', facts: view(), ...SIGNED, approve: 'wait', at: 'stopped-early' },
  'long-tenant': { title: 'A tenant whose name is as long as one may be', facts: view(), ...SIGNED, who: { ...WHO, body: { ...WHO.body, tenant: 'acme-observability-production-eu-central-1-team-checkout-payment' } }, at: 'signed-in' },
  approving: { title: 'The approval is on its way: Approve is busy', facts: view(), ...SIGNED, approve: 'wait', at: 'approving' },
  limit: { title: 'The tenant has no room for another connection', facts: view(), ...SIGNED, dry: full(), at: 'signed-in' },
  'limit-earlier': { title: 'No room, and the application has an earlier connection that could make some', facts: view(), ...SIGNED, dry: full(EARLIER.slice(0, 1)), at: 'signed-in' },
  'limit-hour': { title: 'The tenant approved as many connections in the last hour as it may', facts: view(), ...SIGNED, dry: problem(429, 'too-many-approvals', 'This tenant approved 20 OAuth clients in the last hour, the most it may.', 'Approve again in 560 seconds.', { earlier: [], withheld: [], agentsMayApply: false, retryAfterS: 560 }, { 'Retry-After': '560' }), at: 'signed-in' },
  lost: { title: 'No answer to the approval', facts: view(), ...SIGNED, approve: 'none', at: 'approve' },
  approved: { title: 'Approved, on the way back', facts: view(), ...SIGNED, at: 'approve' },
  declined: { title: 'Declined, on the way back', facts: view(), ...SIGNED, at: 'decline' },
  'declined-site': { title: 'Declined, and the answer would go to a website: it is told only by a press', facts: view({ name: 'Claude', doc: null, returnsTo: SITE }), ...SIGNED, at: 'decline' },
  already: { title: 'Approved before', facts: view(), ...SIGNED, dry: problem(409, 'already-approved', 'This request was approved already, and the application took its approval code. Nothing more was granted.', 'Go back to the application. If it is not connected, connect again from there: that makes a new request.'), at: 'sign-in' },
  expired: { title: 'The page is older than an approval may be', facts: { ...view(), approveBefore: '2026-12-24T22:50:01.000Z' }, ...SIGNED, at: 'wait-expired' },
  // ---- a request that cannot be approved
  'unknown-app': { title: 'An application viz does not know', facts: problem(400, 'client-unknown', 'The application is not registered with this server, or its registration is damaged or from another deployment.', AGAIN, { tell: null }) },
  'wrong-address': { title: 'An address the application did not register', facts: problem(400, 'redirect-uri-unregistered', 'redirect_uri is missing or is not one the application registered (exactly, or a registered loopback address on another port).', AGAIN, { tell: null }) },
  'not-offered': {
    title: 'Something viz does not offer; the application may be told',
    facts: problem(400, 'request-refused', 'invalid_scope: The application asked for a permission that viz does not offer (admin). Offered: read dashboards:read dashboards:write dashboards:apply monitors:read.', 'Nothing was stored. Go back to the application, or close this page.', { tell: { host: LOOPBACK.host, uri: LOOPBACK.uri, link: `${LOOPBACK.uri}?error=invalid_scope&state=af0ifjsldkj&iss=${encodeURIComponent(HOST)}` } }),
  },
  'no-description': { title: "The application's address serves no usable description", facts: problem(400, 'client-document-unusable', 'The address that identifies the application does not serve a usable client metadata document.', "Nothing was stored. Connecting again will fail the same way until the application's publisher repairs what that address serves.", { tell: null }) },
  'description-away': { title: "The application's address did not answer", facts: problem(503, 'client-document-unavailable', 'The application publishes its description at an address of its own, and that address did not answer.', 'Nothing was stored. Open this address again in a minute.', { tell: null }, { 'Retry-After': '60' }) },
  'too-many': { title: 'Too many requests', facts: problem(429, 'too-many-requests', 'Your network sent more than 120 OAuth requests in a minute.', 'Nothing was stored. Open this address again in 60 seconds.', { tell: null }, { 'Retry-After': '60' }) },
  nothing: { title: 'The page opened by itself', facts: 'none', search: '' },
  updating: { title: 'An older viz answers for a minute during a release', facts: { status: 200, type: 'text/plain; charset=utf-8', text: 'viz: an application asks to act on your tenant\n' } },
  'no-answer': { title: 'viz does not answer', facts: 'none' },
  // ---- waiting
  reading: { title: 'Loading the request takes long', facts: 'wait', at: 'waiting' },
  'tab-key': { title: 'This tab is signed in to viz: its key is being checked', facts: view(), who: 'wait', dry: 'wait', tabKey: true, at: 'waiting' },
}

/** After this long a press counts, whatever changed the page before it (src/connect/model.ts, `PressGuard`). */
const COUNTS = 1100

/** One answer of a state on a Playwright route. `gate` holds back the answers a test wants to wait for. */
async function answer(route, a, gate) {
  if (a === 'wait') { await gate; return route.abort().catch(() => {}) }
  if (a === 'none') return route.abort('connectionrefused')
  if (a.after) await new Promise((r) => setTimeout(r, a.after))
  if (a.v === 1) return route.fulfill({ status: 200, contentType: 'application/vnd.viz.oauth-request+json; charset=utf-8', body: JSON.stringify(a) })
  return route.fulfill({ status: a.status, contentType: a.type ?? 'application/json', headers: a.headers ?? {}, body: a.text ?? JSON.stringify(a.body) })
}

/** Makes `ctx` answer as state `s` does. Returns what was asked, and what lets a waiting state go on. */
async function serveState(ctx, s) {
  const asked = []
  let open
  const gate = new Promise((r) => (open = r))
  const note = (r) => asked.push({ method: r.method(), url: r.url(), headers: r.headers(), body: r.postDataJSON?.() ?? null })
  await ctx.route((u) => u.pathname === '/oauth/authorize', async (route) => { note(route.request()); await answer(route, s.facts, gate) })
  await ctx.route((u) => u.pathname === '/api/v1/control/whoami', async (route) => { note(route.request()); await answer(route, s.who ?? 'none', gate) })
  await ctx.route((u) => u.pathname === '/api/v1/control/oauth/approve', async (route) => {
    note(route.request())
    await answer(route, route.request().postDataJSON()?.dryRun ? (s.dry ?? 'none') : (s.approve ?? 'none'), gate)
  })
  // Where the application waits: nothing of a state leaves this machine, and the page's own last state stays on screen (204: the browser keeps the page).
  await ctx.route((u) => u.hostname !== '127.0.0.1' && u.origin !== HOST, async (route) => { asked.push({ method: route.request().method(), url: route.request().url(), headers: route.request().headers(), body: null }); await route.fulfill({ status: 204 }) })
  return { asked, open }
}

/** Brings an opened page to its state. */
async function reach(page, s) {
  const at = s.at ?? ''
  const settled = () => page.waitForFunction(() => { const m = document.querySelector('[data-testid=connect]'); return m && m.getAttribute('aria-busy') !== 'true' })
  const signIn = async () => { await page.fill('[data-testid=key-field]', KEY); await page.click('[data-testid=sign-in]') }
  const ready = async () => { await signIn(); await page.waitForSelector('[data-testid=approve]:not([disabled]), [data-testid=limit]') }
  if (at === 'waiting') { await page.waitForFunction(() => /Loading the request|Checking your key/.test(document.body.textContent)); return }
  await settled()
  if (at === 'refused') await page.waitForSelector('[data-testid=tab-key]')
  if (at === 'sign-in') { await signIn(); await page.waitForSelector('[data-testid=key-error], [data-testid=end]') }
  if (at === 'signed-in') await ready()
  if (at === 'end-earlier') { await ready(); await page.waitForTimeout(COUNTS); await page.check('[data-testid=earlier] input') }
  if (at === 'signing-in') { await signIn(); await page.waitForSelector('[data-testid=sign-in][aria-busy=true]') }
  const long = () => page.waitForFunction(() => parseFloat(document.querySelector('[data-testid=waiting] .vz-qty')?.textContent) >= 2.1)
  if (at === 'signing-in-long') { await signIn(); await long() }
  if (at === 'approving-long' || at === 'stopped' || at === 'stopped-early') { await ready(); await page.waitForTimeout(COUNTS); await page.click('[data-testid=approve]'); await long() }
  if (at === 'stopped') { await page.click('[data-testid=stop-waiting]'); await page.waitForSelector('[data-testid=notice]') }
  if (at === 'stopped-early') {
    // In the page, in the moment the button is there again: as fast as a second click.
    await page.evaluate(() => new Promise((done) => {
      document.querySelector('[data-testid=stop-waiting]').click()
      const look = () => { const b = document.querySelector('[data-testid=approve]:not([disabled]):not([aria-busy=true])'); if (b) { b.click(); done() } else requestAnimationFrame(look) }
      requestAnimationFrame(look)
    }))
    await page.waitForFunction(() => /^That press did not count/.test(document.querySelector('[data-testid=notice]')?.textContent ?? ''), null, { timeout: 2000 }).catch(() => {})
  }
  if (at === 'focus') { await ready(); await page.waitForFunction(() => document.activeElement.dataset.testid === 'title'); await page.focus('[data-testid=another-key]'); await page.keyboard.press('Tab'); await page.waitForFunction(() => document.activeElement.dataset.testid === 'approve') }
  if (at === 'hover' || at === 'pressed') { await ready(); await page.hover('[data-testid=approve]'); if (at === 'pressed') await page.mouse.down() }
  if (at === 'approving') { await ready(); await page.waitForTimeout(COUNTS); await page.click('[data-testid=approve]'); await page.waitForSelector('[data-testid=approve][aria-busy=true]') }
  if (at === 'untick-one') { await ready(); await page.waitForTimeout(COUNTS); await page.uncheck('[data-scope="dashboards:read"]') }
  if (at === 'untick-all') { await ready(); await page.waitForTimeout(COUNTS); for (const b of (await page.locator('[data-scope]').all()).reverse()) await b.uncheck()
    await page.waitForSelector('[data-testid=nothing-chosen]') }
  if (at === 'early-press') {
    // As fast as a second click of a double click: in the page, in the moment the button is there.
    await signIn()
    await page.evaluate(() => new Promise((done) => { const look = () => { const b = document.querySelector('[data-testid=approve]:not([disabled])'); if (b) { b.click(); done() } else requestAnimationFrame(look) }; look() }))
    await page.waitForSelector('[data-testid=notice]')
  }
  if (at === 'unread') {
    await ready()
    await page.waitForTimeout(COUNTS)
    await page.click('[data-testid=approve]')
    await page.waitForSelector('[data-testid=notice]')
  }
  if (at === 'approve') { await ready(); await page.waitForTimeout(COUNTS); await page.click('[data-testid=approve]'); await page.waitForSelector('[data-testid=notice], [data-testid=end]') }
  if (at === 'decline') { await page.click('[data-testid=decline]'); await page.waitForSelector('[data-testid=end]') }
  if (at === 'wait-expired') await page.waitForSelector('[data-testid=end]')
}

/** Answers `HOST` with the build as serve.json says, inside the browser: an image then shows an address as people have it, and nothing is asked of the network. */
async function buildAtHost(ctx) {
  const root = path.resolve(__dirname, '..')
  const serve = JSON.parse(fs.readFileSync(path.join(root, 'serve.json'), 'utf8'))
  await ctx.route((u) => u.origin === HOST, (route) => {
    const p = new URL(route.request().url()).pathname
    if (serve.documents.includes(p)) return route.fulfill({ body: fs.readFileSync(path.join(root, 'dist/index.html')), headers: serve.headers.document })
    if (p.startsWith(serve.assetsPrefix) || serve.files.includes(p)) return route.fulfill({ body: fs.readFileSync(path.join(root, 'dist', p)), contentType: serve.contentTypes[path.extname(p)] })
    return route.fallback()
  })
}

/** Opens state `name` in a fresh context: `{ page, ctx, asked, open }`. With `HOST` as the origin the build is answered there and needs no server. */
async function openState(browser, origin, name, options = {}) {
  const s = STATES[name]
  if (!s) throw new Error(`no state ${name}`)
  const viewport = options.viewport ?? { width: 1440, height: 900 }
  const ctx = await browser.newContext({ colorScheme: 'light', timezoneId: 'UTC', ...options, viewport: s.short ? { ...viewport, height: s.short } : viewport })
  if (s.tabKey) await ctx.addInitScript((k) => sessionStorage.setItem('viz.key', k), KEY)
  const { asked, open } = await serveState(ctx, s)
  if (origin === HOST) await buildAtHost(ctx)
  const page = await ctx.newPage()
  await page.goto(`${origin}/connect${s.search ?? SEARCH}`)
  await reach(page, s)
  if (s.short) await page.setViewportSize(viewport)
  return { page, ctx, asked, open, state: s }
}

module.exports = { COUNTS, STATES, SEARCH, KEY, PREFIX, HOST, view, problem, serveState, reach, openState }
