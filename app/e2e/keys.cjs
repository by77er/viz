/* eslint-disable */
// End-to-end checks of Settings, Keys (src/keys/), on the mock's key routes (mock/keys.ts).
// Needs `npm run build`. Starts its own mock, which requires a key (the owner key of D83, a
// read-only key) and `vite preview` on it: VIZ_E2E_APP_PORT + 50 and VIZ_E2E_MOCK_PORT + 50.
//
//   node e2e/keys.cjs
//   VIZ_ONLY=list,keyboard,create,validate,secret,disable,failed,rotate,delete,refused,noadmin,error,waiting,empty,touch,dark,own node e2e/keys.cjs
//
// The safety properties (README, "Keys": mutants) are marked [secret], [confirm], [admin], [failed].
const lib = require('./lib.cjs')
const { chromium, makeChecker, axe, hitAreas, overflow } = lib
const { check, failed, results } = makeChecker()
const only = (process.env.VIZ_ONLY || '').split(',').filter(Boolean)
const want = (name) => only.length === 0 || only.includes(name)

const APP_PORT = lib.APP_PORT + 50
const MOCK_PORT = lib.MOCK_PORT + 50
const APP = `http://127.0.0.1:${APP_PORT}`
const MOCK = `http://127.0.0.1:${MOCK_PORT}`
const OWNER = 'viz_e2eOwnerKey000000_ownerSecretOwnerSecretOwnerSecret00'
const READ = 'viz_e2eReadKey0000000_readOnlySecretReadOnlySecretReadOnl'

const hook = (q) => fetch(`${MOCK}/__mock/keys?${q}`).then((r) => r.json())
const text = (page, sel) => page.evaluate((s) => document.querySelector(s)?.textContent?.replace(/\s+/g, ' ').trim() ?? null, sel)
const rowOf = (page, name) => page.locator('[data-testid=key-row]', { has: page.locator('td[data-key]', { hasText: new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}( \\(this tab\\))?$`) }) })
/** Every request of a page to the API: method, address, body. */
function watch(page) {
  const w = { sent: [] }
  page.on('request', (r) => {
    const u = new URL(r.url())
    if (u.pathname.startsWith('/api/')) w.sent.push({ url: r.url(), path: u.pathname, method: r.method(), body: r.postData() || '' })
  })
  return w
}
const keyWrites = (w) => w.sent.filter((r) => r.method !== 'GET' && r.path.startsWith('/api/v1/control/keys'))
/** What the list says, row by row: a failed write must leave it as it was. */
const rows = (page) => page.evaluate(() => [...document.querySelectorAll('[data-testid=key-row]')].map((r) => r.textContent.replace(/\s+/g, ' ').trim()))
/** Where a secret could be left behind in a page: its markup, its storage, its address, its history. */
const leftovers = (page, secret) =>
  page.evaluate((s) => {
    const found = []
    if (document.documentElement.outerHTML.includes(s)) found.push('the DOM')
    for (const [name, st] of [['sessionStorage', sessionStorage], ['localStorage', localStorage]]) for (let i = 0; i < st.length; i++) if ((st.getItem(st.key(i)) ?? '').includes(s) || st.key(i).includes(s)) found.push(name)
    if (location.href.includes(s)) found.push('the address')
    if (JSON.stringify(history.state ?? null).includes(s)) found.push('history.state')
    if (document.cookie.includes(s)) found.push('a cookie')
    for (const e of performance.getEntriesByType('resource')) if (e.name.includes(s)) found.push('a request address')
    return found
  }, secret)

async function main() {
  const stops = []
  stops.push(await lib.startMock(MOCK_PORT, ['--require-token', READ, '--admin-token', OWNER]))
  stops.push(await lib.startPreview(APP_PORT, MOCK))
  const browser = await chromium.launch()
  const open = async (key = OWNER, options = {}) => {
    const ctx = await lib.contextWithKey(browser, key, options)
    await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: APP })
    const page = await ctx.newPage()
    const errors = []
    page.on('pageerror', (e) => errors.push(String(e)))
    const w = watch(page)
    await page.goto(`${APP}/settings`)
    return { ctx, page, errors, w }
  }
  const ready = (page) => page.waitForSelector('[data-testid=keys-table]', { timeout: 15000 })
  const menu = async (page, name) => {
    await rowOf(page, name).locator('button[aria-haspopup=menu]').click()
    await page.waitForSelector('[data-testid=key-menu][data-open]')
  }
  /** Makes a key through the dialog; returns its secret (read from the revealed well), the dialog still open. */
  const make = async (page, name, scopes) => {
    await page.click('[data-testid=new-key]')
    await page.waitForSelector('[data-testid=create-dialog][open]')
    await page.fill('[data-testid=create-name]', name)
    for (const s of scopes) await page.check(`[data-scope="${s}"]`)
    await page.click('[data-testid=create-submit]')
    await page.waitForSelector('[data-testid=secret-dialog][open]')
    await page.click('[data-testid=secret-reveal]')
    const secret = await text(page, '[data-testid=secret-value]')
    await page.click('[data-testid=secret-reveal]')
    return secret
  }
  const done = async (page) => {
    await page.check('[data-testid=secret-saved]')
    await page.click('[data-testid=secret-done]')
    await page.waitForSelector('[data-testid=secret-dialog]', { state: 'detached' })
  }

  try {
    // ------------------------------------------------ the list, for an admin key
    if (want('list')) {
      await hook('reset=1&seed=8')
      const { ctx, page, errors, w } = await open()
      await ready(page)
      const names = await page.$$eval('[data-testid=key-row] td[data-key]', (tds) => tds.map((t) => t.textContent.trim()))
      check('the list: the mock\'s two keys and eight seeded, oldest first, this tab\'s key marked', names.length === 10 && names[0] === 'owner (this tab)' && names[1] === 'read key', names.join(' | '))
      check('the caption says how many and in what order', /^10 of 10 keys, oldest first/.test(await text(page, '[data-testid=keys-caption]')), await text(page, '[data-testid=keys-caption]'))
      const owner = await rowOf(page, 'owner').textContent()
      check('each row: scopes, the public part of the key, who made it and when, last use, state', /admin, read, dashboards:read, monitors:read, monitors:ack/.test(owner) && /viz_e2eOwnerKey000000/.test(owner) && /by first admin key/.test(owner) && /Enabled/.test(owner), owner.replace(/\s+/g, ' '))
      check('the owner key is said to be the last admin key, in its row', /The last admin key/.test(owner))
      const states = await page.$$eval('[data-testid=key-row]', (r) => r.map((x) => x.dataset.state))
      check('disabled and expired keys are shown as such', states.includes('disabled') && states.includes('expired'), states.join(','))
      await menu(page, 'owner')
      const items = await page.$$eval('[data-testid=key-menu][data-open] [role=menuitem]', (b) => b.map((x) => x.textContent))
      const note = await text(page, '[data-testid=key-menu][data-open] [data-testid=key-last-admin]')
      check('[last admin] its menu offers neither Disable nor Delete, and says why before any press', items.join(',') === 'Rotate…' && /last enabled key with the admin scope.*Make another admin key first/.test(note ?? ''), `${items.join(',')} / ${note}`)
      await page.keyboard.press('Escape')
      await menu(page, 'read key')
      const others = await page.$$eval('[data-testid=key-menu][data-open] [role=menuitem]', (b) => b.map((x) => x.textContent))
      check('another key\'s menu: Disable, Rotate…, Delete…', others.join(',') === 'Disable,Rotate…,Delete…', others.join(','))
      await page.keyboard.press('Escape')
      await page.click('[data-testid=keys-text] summary')
      await page.waitForSelector('[data-testid=keys-text] pre')
      const digest = await text(page, '[data-testid=keys-text] pre')
      check('the text form: the count, each key, and which is the last admin key', /^10 keys in viz-mock, oldest first\./.test(digest) && /owner \(viz_e2eOwnerKey000000, this tab's key\)/.test(digest) && /last enabled admin key/.test(digest), (digest || '').slice(0, 200))
      check('reading the list sends no write', keyWrites(w).length === 0)
      await axe(page, 'Settings with keys, light', check)
      check('no page errors', errors.length === 0, errors.join(' | '))
      await ctx.close()
    }

    // ------------------------------------------------ keyboard: every action without a pointer
    if (want('keyboard')) {
      await hook('reset=1')
      const { ctx, page } = await open()
      await ready(page)
      await page.focus('[data-testid=new-key]')
      await page.keyboard.press('Enter')
      await page.waitForSelector('[data-testid=create-dialog][open]')
      check('New key… opens by Enter, focus in the name field', await page.evaluate(() => document.activeElement?.dataset.testid) === 'create-name')
      await page.keyboard.press('Escape')
      await page.waitForSelector('[data-testid=create-dialog]', { state: 'detached' })
      await page.waitForFunction(() => document.activeElement?.dataset.testid === 'new-key', null, { timeout: 2000 }).catch(() => {})
      check('Escape cancels and focus returns to New key…', await page.evaluate(() => document.activeElement?.dataset.testid) === 'new-key')
      // Make a key by keyboard alone: type, Tab to a scope, Space, Enter.
      await page.keyboard.press('Enter')
      await page.waitForSelector('[data-testid=create-dialog][open]')
      await page.keyboard.type('kbd-made')
      await page.keyboard.press('Tab')
      await page.keyboard.press('Space')
      await page.keyboard.press('Enter')
      const madeByKeys = await page.waitForSelector('[data-testid=secret-dialog][open]', { timeout: 5000 }).then(() => true, () => false)
      check('a key is made with the keyboard alone (name, Tab, Space on "Read metrics", Enter)', madeByKeys)
      await page.keyboard.press('Escape')
      check('[secret] Escape does not close the secret shown once', await page.isVisible('[data-testid=secret-dialog][open]'))
      await page.focus('[data-testid=secret-saved]')
      await page.keyboard.press('Space')
      await page.keyboard.press('Tab')
      await page.keyboard.press('Tab')
      await page.keyboard.press('Enter')
      await page.waitForSelector('[data-testid=secret-dialog]', { state: 'detached' })
      await rowOf(page, 'kbd-made').waitFor()
      // The row menu by keyboard: Enter opens it, arrows move, Escape returns to its button.
      const actions = rowOf(page, 'kbd-made').locator('button[aria-haspopup=menu]')
      await actions.focus()
      await page.keyboard.press('Enter')
      await page.waitForSelector('[data-testid=key-menu][data-open]')
      const first = await page.evaluate(() => document.activeElement?.textContent)
      await page.keyboard.press('ArrowDown')
      const second = await page.evaluate(() => document.activeElement?.textContent)
      await page.keyboard.press('Escape')
      const back = await page.evaluate(() => document.activeElement?.getAttribute('aria-label'))
      check('the row menu: Enter opens it on its first row, arrows move, Escape returns to "Actions for …"', first === 'Disable' && second === 'Rotate…' && back === 'Actions for kbd-made', `${first} / ${second} / ${back}`)
      await ctx.close()
    }

    // ------------------------------------------------ create, and the secret shown once
    if (want('create') || want('secret')) {
      await hook('reset=1')
      const { ctx, page, errors, w } = await open()
      await ready(page)
      await page.click('[data-testid=new-key]')
      await page.fill('[data-testid=create-name]', 'ingest-eu')
      await page.check('[data-scope="write"]')
      await page.click('[data-expiry="90d"]')
      check('the expiry is said as the time it stops', /^It stops working at \d+ \w+( \d{4})? \d\d:\d\d\.$/.test(await text(page, '[data-testid=create-expiry-help]')), await text(page, '[data-testid=create-expiry-help]'))
      await page.click('[data-testid=create-submit]')
      await page.waitForSelector('[data-testid=secret-dialog][open]')
      const post = keyWrites(w).find((r) => r.method === 'POST')
      const sent = post ? JSON.parse(post.body) : {}
      check('Create key sends name, scopes, kind and expiry, and nothing else', sent.name === 'ingest-eu' && sent.scopes.join() === 'write' && sent.kind === 'key' && Math.abs(Date.parse(sent.expiresAt) - Date.now() - 90 * 86_400_000) < 120_000 && Object.keys(sent).length === 4, post && post.body)
      const masked = await text(page, '[data-testid=secret-value]')
      check('[secret] the key opens masked: "viz_", four dots, its last four characters', /^viz_••••[A-Za-z0-9]{4}$/.test(masked), masked)
      check('Done is disabled until "I have saved the key" is ticked', await page.isDisabled('[data-testid=secret-done]'))
      await page.click('[data-testid=secret-copy]')
      await page.waitForFunction(() => document.querySelector('[data-testid=secret-copy]')?.textContent === 'Copied', null, { timeout: 3000 }).catch(() => {})
      const copied = await page.evaluate(() => navigator.clipboard.readText())
      check('Copy key copies the whole key while it is masked, and says "Copied"', /^viz_[A-Za-z0-9]{16}_[A-Za-z0-9]{40}$/.test(copied) && copied.endsWith(masked.slice(-4)) && (await text(page, '[data-testid=secret-copy]')) === 'Copied', copied.slice(0, 8) + '…')
      await page.click('[data-testid=secret-reveal]')
      check('Reveal shows the key, and is pressed', (await text(page, '[data-testid=secret-value]')) === copied && (await page.getAttribute('[data-testid=secret-reveal]', 'aria-pressed')) === 'true')
      // The new key is a key: it is accepted by the API (the mock's whoami) as itself.
      const who = await fetch(`${MOCK}/api/v1/control/whoami`, { headers: { authorization: `Bearer ${copied}` } }).then((r) => r.json())
      check('the key shown is the key made: whoami answers for it', who.name === 'ingest-eu' && who.scopes.join() === 'write', JSON.stringify(who))
      await done(page)
      const left = await leftovers(page, copied)
      const inRequests = w.sent.filter((r) => r.url.includes(copied) || r.body.includes(copied))
      check('[secret] after Done the key is nowhere in the page: not in the DOM, storage, the address, history or any request', left.length === 0 && inRequests.length === 0, `${left.join(', ')} ${inRequests.map((r) => r.url).join(' ')}`)
      await page.reload()
      await ready(page)
      check('[secret] nor after a reload', (await leftovers(page, copied)).length === 0)
      check('the new row: name, scope, expiry', /ingest-eu.*write.*Enabled until/.test((await rowOf(page, 'ingest-eu').textContent()).replace(/\s+/g, ' ')))
      // Discard: a key made and not wanted is deleted, and says so.
      const dw = watch(page)
      await make(page, 'not-wanted', ['read'])
      await page.click('[data-testid=secret-discard]')
      await page.waitForSelector('[data-testid=secret-dialog]', { state: 'detached' })
      const del = keyWrites(dw).find((r) => r.method === 'DELETE')
      check('Discard this key deletes it (with its name as confirmation) and it leaves the list', !!del && JSON.parse(del.body).confirmName === 'not-wanted' && (await rowOf(page, 'not-wanted').count()) === 0)
      check('no page errors', errors.length === 0, errors.join(' | '))
      await ctx.close()
    }

    // ------------------------------------------------ what is checked before sending, and control's refusals at the field
    if (want('validate')) {
      await hook('reset=1')
      const { ctx, page, w } = await open()
      await ready(page)
      await page.click('[data-testid=new-key]')
      await page.click('[data-testid=create-submit]')
      check('an empty name and no scope are said at their fields, and nothing is sent', (await page.isVisible('[data-testid=create-name-error]')) && (await page.getAttribute('[data-testid=create-name]', 'aria-invalid')) === 'true' && keyWrites(w).length === 0)
      const before = await rows(page)
      await page.fill('[data-testid=create-name]', 'read key')
      await page.check('[data-scope="read"]')
      await page.click('[data-testid=create-submit]')
      await page.waitForSelector('[data-testid=create-name-error]')
      const words = await text(page, '[data-testid=create-name-error]')
      check('a taken name is refused in control\'s words, at the name', words === 'A key named "read key" already exists. Choose another name, or delete the existing key first.', words)
      check('[failed] the refused create changes nothing in the list', JSON.stringify(await rows(page)) === JSON.stringify(before))
      await page.fill('[data-testid=create-name]', 'service:mine')
      await page.click('[data-testid=create-submit]')
      await page.waitForFunction(() => /reserved/.test(document.querySelector('[data-testid=create-name-error]')?.textContent ?? ''))
      check('a reserved name is refused at the name with control\'s fix', /Key names starting with "service:" are reserved.*Choose another name\./.test(await text(page, '[data-testid=create-name-error]')))
      await ctx.close()
    }

    // ------------------------------------------------ disable and enable, in place
    if (want('disable') || want('failed')) {
      await hook('reset=1&seed=3')
      const { ctx, page, w } = await open()
      await ready(page)
      await menu(page, 'collector 01')
      await page.click('[data-testid=key-menu][data-open] [data-testid=key-toggle]')
      await page.waitForFunction(() => [...document.querySelectorAll('[data-testid=key-row]')].some((r) => r.textContent.includes('collector 01') && r.dataset.state === 'disabled'))
      const d = keyWrites(w).at(-1)
      check('Disable: one POST to …/disable, then the row says Disabled', d && /\/disable$/.test(d.path) && d.method === 'POST', d && d.path)
      await menu(page, 'collector 01')
      check('a disabled key\'s menu offers Enable', (await text(page, '[data-testid=key-menu][data-open] [data-testid=key-toggle]')) === 'Enable')
      await page.click('[data-testid=key-menu][data-open] [data-testid=key-toggle]')
      await page.waitForFunction(() => [...document.querySelectorAll('[data-testid=key-row]')].some((r) => r.textContent.includes('collector 01') && r.dataset.state === 'enabled'))
      check('Enable: the row says Enabled again', true)
      // [failed] the gateway answers for control: nothing on screen changes, the notice says so where it was asked.
      const before = await rows(page)
      await hook('fail=gateway&op=write&count=1')
      await menu(page, 'grafana 02')
      await page.click('[data-testid=key-menu][data-open] [data-testid=key-toggle]')
      await page.waitForSelector('[data-testid=keys-notice]')
      const notice = await text(page, '[data-testid=keys-notice]')
      check('[failed] a failed disable: a notice with what was not done and why, and nothing else changes', /^Could not disable “grafana 02”: control did not answer; retry Nothing was changed\./.test(notice) && JSON.stringify(await rows(page)) === JSON.stringify(before), notice)
      await page.click('[data-testid=keys-notice-retry]')
      await page.waitForSelector('[data-testid=keys-notice]', { state: 'detached' })
      await page.waitForFunction(() => [...document.querySelectorAll('[data-testid=key-row]')].some((r) => r.textContent.includes('grafana 02') && r.dataset.state === 'disabled'))
      check('Try again disables it and the notice goes', true)
      await ctx.close()
    }

    // ------------------------------------------------ rotate with an overlap
    if (want('rotate')) {
      await hook('reset=1&seed=2')
      const { ctx, page, w } = await open()
      await ready(page)
      const oldPrefix = (await rowOf(page, 'collector 01').locator('td[data-label=Key]').textContent()).trim()
      await menu(page, 'collector 01')
      await page.click('[data-testid=key-menu][data-open] [data-testid=key-rotate]')
      await page.waitForSelector('[data-testid=rotate-dialog][open]')
      check('Rotate opens on "No: end it now", which says what happens', /refused from now/.test(await text(page, '[data-testid=rotate-help]')))
      await page.click('[data-overlap="24h"]')
      check('an overlap says until when both secrets work', /^Both secrets work until \d+ \w+ \d\d:\d\d; then only the new one\.$/.test(await text(page, '[data-testid=rotate-help]')), await text(page, '[data-testid=rotate-help]'))
      await page.click('[data-testid=rotate-submit]')
      await page.waitForSelector('[data-testid=secret-dialog][open]')
      const r = keyWrites(w).at(-1)
      check('Rotate sends overlapSeconds 86400 to …/rotate', /\/rotate$/.test(r.path) && JSON.parse(r.body).overlapSeconds === 86400, r.body)
      check('the new secret is shown once, with when the old one stops', /The old secret works until/.test(await text(page, '[data-testid=secret-dialog]')) && !(await page.isVisible('[data-testid=secret-discard]')))
      await done(page)
      await page.waitForFunction((p) => !document.body.textContent.includes(p), oldPrefix)
      const row = (await rowOf(page, 'collector 01').textContent()).replace(/\s+/g, ' ')
      check('the row: a new public part, and "The old secret works until"', !row.includes(oldPrefix) && /The old secret works until/.test(row), row)
      await ctx.close()
    }

    // ------------------------------------------------ delete, with the name typed
    if (want('delete')) {
      await hook('reset=1&seed=2')
      const { ctx, page, w } = await open()
      await ready(page)
      await menu(page, 'grafana 02')
      await page.click('[data-testid=key-menu][data-open] [data-testid=key-delete]')
      await page.waitForSelector('[data-testid=delete-dialog][open]')
      check('[confirm] Delete key is disabled until the name is typed; the field has no placeholder', (await page.isDisabled('[data-testid=delete-submit]')) && !(await page.getAttribute('[data-testid=delete-confirm]', 'placeholder')))
      await page.fill('[data-testid=delete-confirm]', 'grafana 0')
      await page.press('[data-testid=delete-confirm]', 'Enter')
      await page.click('[data-testid=delete-submit]', { force: true }).catch(() => {})
      await page.waitForTimeout(300)
      check('[confirm] with the name mistyped, Enter and a press send nothing', keyWrites(w).length === 0, keyWrites(w).map((x) => x.method + ' ' + x.body).join(' | '))
      await page.fill('[data-testid=delete-confirm]', 'grafana 02')
      await page.click('[data-testid=delete-submit]')
      await page.waitForSelector('[data-testid=delete-dialog]', { state: 'detached' })
      const del = keyWrites(w).filter((x) => x.method === 'DELETE')
      check('[confirm] one DELETE, its confirmName the name as typed', del.length === 1 && JSON.parse(del[0].body).confirmName === 'grafana 02', del.map((x) => x.body).join())
      await page.waitForFunction(() => document.activeElement?.dataset.testid === 'new-key', null, { timeout: 2000 }).catch(() => {})
      check('the row is gone, and focus is on New key… (the row it came from is gone)', (await rowOf(page, 'grafana 02').count()) === 0 && (await page.evaluate(() => document.activeElement?.dataset.testid)) === 'new-key')
      await ctx.close()
    }

    // ------------------------------------------------ a refused write in control's words: the last admin key
    if (want('refused')) {
      await hook('reset=1')
      const { ctx, page } = await open()
      await ready(page)
      await make(page, 'second admin', ['admin'])
      await done(page)
      await rowOf(page, 'second admin').waitFor()
      // Another admin disables "second admin" behind this page's back: the page still counts two admin keys.
      await hook('disable=second%20admin')
      await menu(page, 'owner')
      await page.click('[data-testid=key-menu][data-open] [data-testid=key-toggle]')
      await page.waitForSelector('[data-testid=disable-own-dialog][open]')
      check('disabling this tab\'s own key asks first, and says the tab is signed out', /this tab is signed out/.test(await text(page, '[data-testid=disable-own-dialog]')))
      const before = await rows(page)
      await page.click('[data-testid=disable-own-submit]')
      await page.waitForSelector('[data-testid=disable-own-refused]')
      const words = await text(page, '[data-testid=disable-own-refused]')
      check('[failed] control refuses the last admin key: its words in the dialog, nothing changed', words === 'Cannot disable the last enabled key with the admin scope: nobody could manage this tenant afterwards. Create another admin key first, then retry. Nothing was changed.' && JSON.stringify(await rows(page)) === JSON.stringify(before), words)
      await page.keyboard.press('Escape')
      check('still signed in after the refusal', await page.isVisible('[data-testid=keys-table]'))
      await axe(page, 'Settings after a refusal', check)
      await ctx.close()
    }

    // ------------------------------------------------ a key without admin
    if (want('noadmin')) {
      await hook('reset=1')
      const { ctx, page, w } = await open(READ)
      await page.waitForSelector('[data-testid=keys-no-admin]')
      const words = await text(page, '[data-testid=keys-no-admin]')
      check('[admin] without admin: which key, what it can do, and that managing keys needs admin', /signed in with read key \(viz_e2eReadKey0000000_…\), which can read metrics\. .*needs a key with the admin scope/.test(words), words)
      await page.waitForTimeout(500)
      const asked = w.sent.filter((r) => r.path.startsWith('/api/v1/control/keys'))
      check('[admin] nothing is asked of the key routes, and there is no New key…', asked.length === 0 && (await page.locator('[data-testid=new-key]').count()) === 0, asked.map((r) => `${r.method} ${r.path}`).join(' '))
      await axe(page, 'Settings without admin', check)
      await ctx.close()
    }

    // ------------------------------------------------ the list could not be read; waiting; only one key
    if (want('error')) {
      await hook('reset=1&fail=gateway&op=list&count=1')
      const { ctx, page } = await open()
      await page.waitForSelector('[data-testid=keys-error]')
      check('a list that fails: the API\'s words and Ask again', /The keys could not be listed\s*control did not answer; retry/.test(await text(page, '[data-testid=keys-error]')), await text(page, '[data-testid=keys-error]'))
      await page.click('[data-testid=keys-retry]')
      await ready(page)
      check('Ask again lists them', (await page.locator('[data-testid=key-row]').count()) === 2)
      await ctx.close()
    }
    if (want('waiting')) {
      await hook('reset=1&delay=1500')
      const { ctx, page } = await open()
      const t0 = Date.now()
      await page.waitForSelector('[data-testid=keys-progress]')
      const shownAt = Date.now() - t0
      const line = await text(page, '[data-testid=keys-progress]')
      await ready(page)
      check('waiting: after 400 ms, what is being asked and for how long (measured), then the list', /^Asking the API for this tenant's keys\.\s*\d+\.\d s$/.test(line), `${line} (shown ${shownAt} ms after the page was asked for)`)
      await hook('delay=0')
      await ctx.close()
    }
    if (want('empty')) {
      await hook('reset=1&drop=read%20key')
      const { ctx, page } = await open()
      await ready(page)
      check('only this tab\'s key: one row, and what to do next', (await page.locator('[data-testid=key-row]').count()) === 1 && /only key\. Make a key for each sender, tool and person/.test(await text(page, '[data-testid=keys-only-one]')))
      await ctx.close()
    }

    // ------------------------------------------------ phone: a coarse pointer at 400 px
    if (want('touch')) {
      await hook('reset=1&seed=4')
      const { ctx, page } = await open(OWNER, { viewport: { width: 400, height: 800 }, hasTouch: true, isMobile: true })
      await ready(page)
      await page.locator('[data-testid=keys-table]').scrollIntoViewIfNeeded()
      const list = await hitAreas(page)
      const ofKeys = (a) => a.filter((c) => /Actions for|new-key|Text form/.test(c))
      check('[touch] the list\'s controls take 44 px taps, none covered', list.coarse && ofKeys(list.small).length === 0 && ofKeys(list.covered).length === 0, JSON.stringify({ small: list.small, covered: list.covered }))
      const o = await overflow(page)
      check('no sideways scroll at 400 px', o.sw <= o.iw, JSON.stringify(o))
      await rowOf(page, 'collector 01').locator('button[aria-haspopup=menu]').tap()
      await page.waitForSelector('[data-testid=key-menu][data-open]')
      const sheet = await page.evaluate(() => { const m = document.querySelector('[data-testid=key-menu][data-open]').getBoundingClientRect(); return { bottom: Math.round(m.bottom), left: Math.round(m.left), width: Math.round(m.width) } })
      const menuAreas = await hitAreas(page)
      check('[touch] the row menu is a sheet across the bottom, its rows 44 px', sheet.bottom === 800 && sheet.left === 0 && sheet.width === 400 && menuAreas.small.filter((c) => /^(Disable|Rotate…|Delete…)/.test(c)).length === 0, JSON.stringify({ sheet, small: menuAreas.small }))
      await page.locator('[data-testid=key-menu][data-open] [data-testid=key-delete]').tap()
      await page.waitForSelector('[data-testid=delete-dialog][open]')
      const dlg = await hitAreas(page)
      check('[touch] the delete dialog: field and buttons 44 px', dlg.small.length === 0, JSON.stringify(dlg))
      await page.keyboard.press('Escape')
      await page.locator('[data-testid=new-key]').tap()
      await page.waitForSelector('[data-testid=create-dialog][open]')
      const c = await hitAreas(page)
      check('[touch] the create dialog: every control 44 px (those in view)', c.small.length === 0 && c.covered.length === 0, JSON.stringify(c))
      await axe(page, 'the create dialog, 400 px', check)
      await ctx.close()
    }

    if (want('dark')) {
      await hook('reset=1&seed=3')
      const { ctx, page } = await open(OWNER, { colorScheme: 'dark' })
      await ready(page)
      await axe(page, 'Settings with keys, dark', check)
      await make(page, 'dark-made', ['read'])
      await axe(page, 'the secret shown once, dark', check)
      await ctx.close()
    }

    // ------------------------------------------------ last: this tab's own key rotated with no overlap
    if (want('own')) {
      await hook('reset=1')
      const { ctx, page } = await open()
      await ready(page)
      await menu(page, 'owner')
      await page.click('[data-testid=key-menu][data-open] [data-testid=key-rotate]')
      await page.waitForSelector('[data-testid=rotate-dialog][open]')
      check('rotating this tab\'s key says what happens to this tab', /This tab is signed in with this key and will need the new secret/.test(await text(page, '[data-testid=rotate-help]')))
      await page.click('[data-testid=rotate-submit]')
      await page.waitForSelector('[data-testid=secret-dialog][open]')
      await page.click('[data-testid=secret-reveal]')
      const secret = await text(page, '[data-testid=secret-value]')
      check('the secret dialog says this tab needs the new secret', /sign in with this one/.test(await text(page, '[data-testid=secret-dialog]')))
      await done(page)
      await page.waitForSelector('[data-testid=sign-in]')
      check('after Done this tab is signed out, the old secret being refused', (await page.getAttribute('[data-testid=sign-in]', 'data-reason')) === 'refused')
      check('[secret] and the new secret is nowhere in the page', (await leftovers(page, secret)).length === 0)
      await page.fill('[data-testid=sign-in] input', secret)
      await page.keyboard.press('Enter')
      await page.goto(`${APP}/settings`)
      await ready(page)
      check('the new secret signs in, and Settings lists the keys again', /owner \(this tab\)/.test(await text(page, '[data-testid=keys-table]')))
      await ctx.close()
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
