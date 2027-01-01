/* eslint-disable */
// End-to-end checks of Settings, Keys (src/keys/), on the mock's key routes (mock/keys.ts).
// Needs `npm run build`. Starts its own mock, which requires a key (the owner key of D83, a
// read-only key) and `vite preview` on it: VIZ_E2E_APP_PORT + 50 and VIZ_E2E_MOCK_PORT + 50.
//
//   node e2e/keys.cjs
//   VIZ_ONLY=list,firstframe,floor,kvrefused,menus,keyboard,escape,leave,create,validate,secret,disable,failed,lost,again,rotate,delete,refused,ownoff,owndel,noadmin,error,waiting,empty,daily,touch,dark,own node e2e/keys.cjs
//
// The safety properties (README, "Keys": mutants) are marked [secret], [confirm], [admin], [failed], [lost], [own].
const lib = require('./lib.cjs')
const { makeChecker, axe, hitAreas, overflow } = lib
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
const rowOf = (page, name) => page.locator('[data-testid=key-row]', { has: page.locator('td[data-key]', { hasText: new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}( \\((this tab|an agent)\\))?$`) }) })
/** The note under a key's row (the outcome of an action on it). */
const noteOf = (page, id) => page.locator(`[data-testid=key-note-row][data-key-id="${id}"] [data-testid=key-note]`)
const idOf = (page, name) => rowOf(page, name).getAttribute('data-key-id')
const focused = (page) => page.evaluate(() => ({ testid: document.activeElement?.dataset?.testid ?? null, label: document.activeElement?.getAttribute('aria-label') ?? null, text: document.activeElement?.textContent ?? null }))
/** hitAreas for each control matched by `sel`, each scrolled to the middle of its scroll box first: what a person sees when they get to it. */
async function scrolledAreas(page, sel) {
  const out = { count: 0, small: [], covered: [], coarse: true }
  const all = page.locator(sel)
  const n = await all.count()
  for (let i = 0; i < n; i++) {
    const el = all.nth(i)
    if (!(await el.isVisible())) continue
    const name = await el.evaluate((e) => {
      e.scrollIntoView({ block: 'center' })
      return (e.getAttribute('data-testid') || e.getAttribute('aria-label') || e.textContent || e.value || e.tagName).trim().replace(/\s+/g, ' ').slice(0, 32)
    })
    const a = await hitAreas(page)
    out.count++
    out.coarse = out.coarse && a.coarse
    out.small.push(...a.small.filter((x) => x.startsWith(`${name} `)))
    out.covered.push(...a.covered.filter((x) => x === name))
  }
  return out
}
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
  const browser = await lib.launch()
  const open = async (key = OWNER, options = {}) => {
    const ctx = await lib.contextWithKey(browser, key, options)
    await lib.readsClipboard(ctx, APP)
    const page = await ctx.newPage()
    const errors = []
    lib.onPageError(page, (e) => errors.push(String(e)))
    const w = watch(page)
    await page.goto(`${APP}/settings`)
    return { ctx, page, errors, w }
  }
  // The rows that the window shows are drawn first, the others a frame later: until then the caption says "6 of 10 keys".
  const ready = async (page) => {
    await page.waitForSelector('[data-testid=keys-table]', { timeout: 15000 })
    await page.waitForFunction(() => /^\s*\d+ keys? in /.test(document.querySelector('[data-testid=keys-caption]')?.textContent ?? ''), null, { timeout: 15000 })
  }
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
      const caption = await text(page, '[data-testid=keys-caption]')
      check('the caption: how many, in what order, that last use is not recorded (APP-F23), and how old the list is (once; not in the lead)', /^10 keys in viz-mock, oldest first\. viz does not record yet when a key was last used\. Updated (just now|\d+ s ago)\.$/.test(caption) && !/10/.test(await text(page, '[data-testid=keys-lead]')), caption)
      const owner = await rowOf(page, 'owner').textContent()
      check('each row: what it can do in words, the public part of the key, who made it and when, state', /Read your metrics, logs and traces; Read dashboards and their history; Read monitors and their alerts; Acknowledge and silence monitors; Manage this tenant/.test(owner) && /viz_e2eOwnerKey000000/.test(owner) && /by first admin key/.test(owner) && /Enabled/.test(owner), owner.replace(/\s+/g, ' '))
      const heads = await page.$$eval('[data-testid=keys-table] thead th', (c) => c.map((x) => x.textContent.trim()))
      check('[used] while nothing records when a key was last used, there is no column for it: "Not reported" in every row reads as "not used" (APP-F23)', !heads.some((h) => /used/i.test(h)) && (await page.locator('[data-testid=key-used]').count()) === 0, heads.join(' | '))
      check('the owner key is said to be the last admin key, in its row', /The last admin key/.test(owner))
      check('[floor] no tenant-wide warning while an admin key without an expiry exists (N3-2)', (await page.locator('[data-testid=keys-floor]').count()) === 0)
      const states = await page.$$eval('[data-testid=key-row]', (r) => r.map((x) => x.dataset.state))
      check('disabled and expired keys are shown as such', states.includes('disabled') && states.includes('expired'), states.join(','))
      await menu(page, 'owner')
      const items = await page.$$eval('[data-testid=key-menu][data-open] [role=menuitem]', (b) => b.map((x) => x.textContent))
      const note = await text(page, '[data-testid=key-menu][data-open] [data-testid=key-last-admin]')
      check('[last admin] its menu offers neither Disable nor Delete, and says why before any press: the last admin key with no expiry (review d83-keys-r2, N-1)', items.join(',') === 'Rotate…' && /this is the last admin key with no expiry, and the tenant must keep one.*Make another admin key with no expiry first\./.test(note ?? ''), `${items.join(',')} / ${note}`)
      await page.keyboard.press('Escape')
      await menu(page, 'read key')
      const others = await page.$$eval('[data-testid=key-menu][data-open] [role=menuitem]', (b) => b.map((x) => x.textContent))
      check('another key\'s menu: Disable, Rotate…, Delete…', others.join(',') === 'Disable,Rotate…,Delete…', others.join(','))
      await page.keyboard.press('Escape')
      await page.click('[data-testid=keys-text] summary')
      await page.waitForSelector('[data-testid=keys-text] pre')
      const digest = await text(page, '[data-testid=keys-text] pre')
      check('the text form: the count, each key, and which is the last admin key', /^10 keys in viz-mock, oldest first\./.test(digest) && /owner \(viz_e2eOwnerKey000000, this tab's key\)/.test(digest) && /last admin key/.test(digest) && /by this tab's key/.test(digest), (digest || '').slice(0, 200))
      check('reading the list sends no write', keyWrites(w).length === 0)
      // As it will be once control is told.
      await hook('used=1')
      await page.reload()
      await ready(page)
      const used = await page.$$eval('[data-testid=key-used]', (c) => c.map((x) => x.textContent.trim()))
      const recorded = await text(page, '[data-testid=keys-caption]')
      check('[used] once it is recorded: an age where there is one, "Unknown" where not, never "Never" (design review B1), and the caption says how current it is', used.length === 10 && used.includes('Unknown') && used.some((u) => /ago$/.test(u)) && !used.some((u) => /never/i.test(u)) && used[0] === 'Unknown' && recorded.includes('Last used is updated every hour and does not count this page.'), `${used.join(',')} | ${recorded}`)
      await hook('used=0')
      await page.reload()
      await ready(page)
      await axe(page, 'Settings with keys, light', check)
      check('no page errors', errors.length === 0, errors.join(' | '))
      await ctx.close()
    }

    // ------------------------------------------------ a tenant from before D84: every admin key expires (review d83-keys-r3, N3-2)
    if (want('floor')) {
      await hook('reset=1&seed=3&expire=owner&in=' + 30 * 86_400_000)
      const { ctx, page, errors, w } = await open()
      await ready(page)
      const warn = await text(page, '[data-testid=keys-floor]')
      check('[floor] a tenant-wide warning: every admin key expires, which one lasts longest and when, and what to do (N3-2)', /^Every admin key of this tenant expires\. Once the only admin key, “owner”, expires \(.+\), nobody will be able to manage it\. Make an admin key with no expiry now; the tenant then keeps one\.$/.test(warn ?? ''), warn)
      await menu(page, 'owner')
      const note = await text(page, '[data-testid=key-menu][data-open] [data-testid=key-last-admin]')
      check('[floor] the owner key is still guarded, by the hour rule', /this is the last admin key, and without it nobody could manage this tenant/.test(note ?? ''), note)
      await page.keyboard.press('Escape')
      await page.click('[data-testid=keys-text] summary')
      await page.waitForSelector('[data-testid=keys-text] pre')
      check('[floor] the text form says it too, second', ((await page.$eval('[data-testid=keys-text] pre', (e) => e.textContent)) ?? '').split('\n')[1]?.startsWith('Every admin key of this tenant expires.'))
      check('[floor] reading sends no write', keyWrites(w).length === 0)
      await axe(page, 'Settings with keys, every admin key expiring', check)
      check('no page errors', errors.length === 0, errors.join(' | '))
      await ctx.close()
    }

    // ------------------------------------------------ the row menu outside the table's scroll box (design review B3)
    if (want('menus')) {
      await hook('reset=1&seed=8')
      const { ctx, page } = await open()
      await ready(page)
      await menu(page, 'owner')
      const top = await page.evaluate(() => {
        const m = document.querySelector('[data-testid=key-menu][data-open]')
        const n = m.querySelector('[data-testid=key-last-admin]')
        const wrap = document.querySelector('[data-testid=keys-table]').closest('.vz-table-wrap')
        const r = m.getBoundingClientRect()
        return { popover: m.matches(':popover-open'), noteFits: n.scrollWidth <= n.clientWidth + 1, noteLines: Math.round(n.getBoundingClientRect().height / parseFloat(getComputedStyle(n).lineHeight)), wrapSideways: wrap.scrollWidth > wrap.clientWidth + 1, inView: r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight }
      })
      check('[menu] the first row\'s menu is in the top layer, its last-admin note wraps whole, and the table does not scroll sideways', top.popover && top.noteFits && top.noteLines >= 2 && !top.wrapSideways && top.inView, JSON.stringify(top))
      await page.keyboard.press('Escape')
      const lastName = await page.$$eval('[data-testid=key-row] td[data-key]', (t) => t.at(-1).textContent.replace(/ \(.*\)$/, '').trim())
      await rowOf(page, lastName).locator('button[aria-haspopup=menu]').scrollIntoViewIfNeeded()
      const before = await page.evaluate(() => document.querySelector('.vz-table-wrap').scrollTop)
      await menu(page, lastName)
      const bottom = await page.evaluate(() => {
        const m = document.querySelector('[data-testid=key-menu][data-open]').getBoundingClientRect()
        const wrap = document.querySelector('.vz-table-wrap')
        const items = [...document.querySelectorAll('[data-testid=key-menu][data-open] [role=menuitem]')].map((b) => b.getBoundingClientRect())
        return { top: Math.round(m.top), bottom: Math.round(m.bottom), vh: innerHeight, wrapScroll: wrap.scrollTop, itemsInView: items.every((r) => r.top >= 0 && r.bottom <= innerHeight) }
      })
      check('[menu] the last row\'s menu: whole and in view, and the table did not scroll to show it', bottom.itemsInView && bottom.bottom <= bottom.vh && bottom.wrapScroll === before, JSON.stringify(bottom))
      await page.keyboard.press('Escape')
      await ctx.close()
    }

    // ------------------------------------------------ the secret dialog cannot be lost by Escape, Back or a reload (review d83-keys M-1; design review M2)
    if (want('escape') || want('leave')) {
      await hook('reset=1')
      const { ctx, page, w } = await open()
      // Arrive at Settings through the app, so Back has somewhere to go.
      await page.goto(`${APP}/explore`)
      await page.click('a[href="/settings"]')
      await ready(page)
      await make(page, 'kept-1', ['read'])
      await page.keyboard.press('Escape')
      await page.keyboard.press('Escape')
      const twice = await page.evaluate(() => ({ open: document.querySelector('[data-testid=secret-dialog]')?.open === true, value: !!document.querySelector('[data-testid=secret-value]') }))
      check('[secret] Escape twice: the dialog is still open, and what the app holds agrees', twice.open && twice.value, JSON.stringify(twice))
      await page.click('[data-testid=secret-reveal]') // a click: the browser lets a page refuse Escape once more
      await page.keyboard.press('Escape')
      await page.keyboard.press('Escape')
      await page.keyboard.press('Escape')
      check('[secret] after Reveal, Escape three times: still open', await page.evaluate(() => document.querySelector('[data-testid=secret-dialog]')?.open === true))
      // A close request no keydown precedes (Android's back gesture; here the dialog closed by script): opened again.
      await page.evaluate(() => document.querySelector('[data-testid=secret-dialog]').close())
      await page.waitForTimeout(200)
      const reopened = await page.evaluate(() => ({ open: document.querySelector('[data-testid=secret-dialog]')?.open === true, modal: !!document.querySelector('[data-testid=secret-dialog]:modal') }))
      check('[secret] closed by the browser without a key (a back gesture): opened again, still modal', reopened.open && reopened.modal, JSON.stringify(reopened))
      await page.click('[data-testid=secret-reveal]')
      await page.goBack({ timeout: 3000 }).catch(() => {})
      await page.waitForTimeout(300)
      const back = await page.evaluate(() => ({ path: location.pathname, open: document.querySelector('[data-testid=secret-dialog]')?.open === true, said: document.querySelector('[data-testid=secret-leave]')?.textContent ?? '' }))
      check('[secret] Back with the secret on screen: blocked, the dialog stays, and it says why and what to do', back.path === '/settings' && back.open && /Leaving now would lose this secret/.test(back.said), JSON.stringify(back))
      check('…and focus is on "I have saved the key"', (await focused(page)).testid === 'secret-saved')
      // A reload is asked about (beforeunload); accepted, the row says its secret was not confirmed saved.
      let asked = ''
      page.once('dialog', (d) => {
        asked = d.type()
        void d.accept()
      })
      await page.reload()
      await ready(page)
      const st = (await rowOf(page, 'kept-1').locator('[data-testid=key-state]').textContent()).replace(/\s+/g, ' ')
      check('[secret] a reload is asked about first; afterwards the row says its secret was not confirmed saved', asked === 'beforeunload' && /Its secret was not confirmed saved/.test(st), `${asked} / ${st}`)
      const stored = await page.evaluate(() => sessionStorage.getItem('viz.keys.unsaved'))
      check('[secret] what the tab keeps of it is the key\'s id, never its secret', /^\["k_[A-Za-z0-9]+"\]$/.test(stored ?? ''), stored)
      void w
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
      check('a key is made with the keyboard alone (name, Tab, Space on "Read your metrics, logs and traces", Enter)', madeByKeys)
      await page.keyboard.press('Escape')
      check('[secret] Escape does not close the secret shown once', await page.isVisible('[data-testid=secret-dialog][open]'))
      await page.focus('[data-testid=secret-saved]')
      await page.keyboard.press('Space')
      await page.focus('[data-testid=secret-done]')
      await page.keyboard.press('Enter')
      await page.waitForSelector('[data-testid=secret-dialog]', { state: 'detached' })
      await rowOf(page, 'kbd-made').waitFor()
      await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === 'Actions for kbd-made', null, { timeout: 2000 }).catch(() => {})
      check('[focus] after Done, focus is on the new key\'s "Actions…"', (await focused(page)).label === 'Actions for kbd-made', JSON.stringify(await focused(page)))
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
      // Disable by keyboard: focus goes to the result, the row's "Enable" (design review B2, M8).
      await page.keyboard.press('Enter')
      await page.waitForSelector('[data-testid=key-menu][data-open]')
      await page.keyboard.press('Enter')
      await page.waitForFunction(() => document.activeElement?.dataset?.testid === 'key-note-action', null, { timeout: 3000 }).catch(() => {})
      const f1 = await focused(page)
      check('[focus] Disable by keyboard: focus on the row\'s "Enable", in the note that says what is now true', f1.testid === 'key-note-action' && f1.text === 'Enable', JSON.stringify(f1))
      await page.keyboard.press('Enter')
      await page.waitForFunction(() => document.activeElement?.dataset?.testid === 'key-note-action' && document.activeElement.textContent === 'Disable', null, { timeout: 3000 }).catch(() => {})
      check('[focus] Enable (its undo) by keyboard: focus stays in the row, now on "Disable"', (await focused(page)).text === 'Disable', JSON.stringify(await focused(page)))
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
      check('the new row: name, what it can do, expiry', /ingest-eu.*Send data.*Enabled until/.test((await rowOf(page, 'ingest-eu').textContent()).replace(/\s+/g, ' ')))
      // Discard: a key made and not wanted is deleted, and says so.
      const dw = watch(page)
      await make(page, 'not-wanted', ['read'])
      // At the start of the action row, away from Done, and quiet: a slip never reaches it (design review r2, R2-M1).
      const place = await page.evaluate(() => {
        const ask = document.querySelector('[data-testid=secret-discard-ask]')
        const done = document.querySelector('[data-testid=secret-done]')
        return { first: ask?.parentElement?.firstElementChild === ask, tone: ask?.getAttribute('data-tone') ?? null, askRight: ask?.getBoundingClientRect().right ?? 0, doneLeft: done?.getBoundingClientRect().left ?? 0 }
      })
      check('[secret] "Delete this key…" is first in the action row, quiet, and well left of Done (design review r2, R2-M1)', place.first && place.tone === null && place.doneLeft - place.askRight > 100, JSON.stringify(place))
      await page.click('[data-testid=secret-discard-ask]')
      await page.waitForSelector('[data-testid=secret-discard-confirm]')
      await page.waitForFunction(() => document.activeElement?.dataset?.testid === 'secret-discard-keep', null, { timeout: 2000 }).catch(() => {})
      check('[secret] one press deletes nothing: it asks in place, "Delete “not-wanted”?", with Keep it focused', keyWrites(dw).every((r) => r.method !== 'DELETE') && /Delete “not-wanted”\?/.test(await text(page, '[data-testid=secret-discard-confirm]')) && (await focused(page)).testid === 'secret-discard-keep', JSON.stringify(await focused(page)))
      await page.keyboard.press('Enter')
      await page.waitForSelector('[data-testid=secret-discard-ask]')
      check('[secret] Keep it goes back, nothing sent, the dialog still open', keyWrites(dw).every((r) => r.method !== 'DELETE') && (await page.isVisible('[data-testid=secret-dialog][open]')))
      // Focus goes back to "Delete this key…", not to the page (design review r3, R3-B1).
      await page.waitForFunction(() => document.activeElement?.dataset?.testid === 'secret-discard-ask', null, { timeout: 2000 }).catch(() => {})
      check('[secret] after Keep it, focus is on "Delete this key…" again (R3-B1)', (await focused(page)).testid === 'secret-discard-ask', JSON.stringify(await focused(page)))
      // Escape while asking is Keep it: back to the question's button, nothing sent, the dialog still open.
      await page.keyboard.press('Enter')
      await page.waitForFunction(() => document.activeElement?.dataset?.testid === 'secret-discard-keep', null, { timeout: 2000 }).catch(() => {})
      await page.keyboard.press('Escape')
      await page.waitForSelector('[data-testid=secret-discard-ask]', { timeout: 2000 }).catch(() => {})
      await page.waitForFunction(() => document.activeElement?.dataset?.testid === 'secret-discard-ask', null, { timeout: 2000 }).catch(() => {})
      check('[secret] Escape while asking is Keep it: focus on "Delete this key…", nothing sent, the dialog still open (R3-B1)', (await focused(page)).testid === 'secret-discard-ask' && (await page.locator('[data-testid=secret-discard-confirm]').count()) === 0 && keyWrites(dw).every((r) => r.method !== 'DELETE') && (await page.isVisible('[data-testid=secret-dialog][open]')), JSON.stringify(await focused(page)))
      await page.click('[data-testid=secret-discard-ask]')
      await page.click('[data-testid=secret-discard]')
      await page.waitForSelector('[data-testid=secret-dialog]', { state: 'detached' })
      const del = keyWrites(dw).find((r) => r.method === 'DELETE')
      // The dialog closes when the key is deleted; the list is read again after that.
      await rowOf(page, 'not-wanted').waitFor({ state: 'detached', timeout: 5000 }).catch(() => {})
      check('then Delete deletes it (with its name as confirmation), it leaves the list, and the page says so', !!del && JSON.parse(del.body).confirmName === 'not-wanted' && (await rowOf(page, 'not-wanted').count()) === 0 && /^Deleted “not-wanted”/.test(await text(page, '[data-testid=keys-notice]')))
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
      // A refusal that is about no field: said where the person looks, in the bar with the button, at every size of window (the code review's defect 11).
      for (const [what, options] of [['1440 by 900', { viewport: { width: 1440, height: 900 } }], ['a phone', { viewport: { width: 400, height: 800 }, hasTouch: true, isMobile: true }]]) {
        await hook('reset=1')
        const { ctx, page } = await open(OWNER, options)
        await ready(page)
        await page.click('[data-testid=new-key]')
        await page.fill('[data-testid=create-name]', 'too many')
        await page.check('[data-scope="read"]')
        await hook('fail=refused&op=write&count=1')
        await page.click('[data-testid=create-submit]')
        await page.waitForSelector('[data-testid=create-refused]')
        const seen = await page.evaluate(() => { const b = document.querySelector('[data-testid=create-refused]').getBoundingClientRect(); const at = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2); return { top: Math.round(b.top), bottom: Math.round(b.bottom), window: innerHeight, onTop: !!at?.closest('[data-testid=create-refused]') } })
        check(`a refused "Create key" is in view on ${what}, without a scroll`, seen.top >= 0 && seen.bottom <= seen.window && seen.onTop, JSON.stringify(seen))
        await ctx.close()
      }
    }

    // ------------------------------------------------ control answers kv "refused" (D88; review d83-keys-r4, N4-1): said, never "wait"
    if (want('kvrefused')) {
      await hook('reset=1&seed=3')
      const { ctx, page, errors } = await open()
      await ready(page)
      // A create KV refused: the dialog asks nothing about saving; Delete is its main action; Close needs no tick and
      // leaves the failure note on the row, with Delete (design review r5, M5-1); in the person's words (m-r5-2).
      const makeRefused = async (name) => {
        await hook('kv=refused&count=1')
        await page.click('[data-testid=new-key]')
        await page.waitForSelector('[data-testid=create-dialog][open]')
        await page.fill('[data-testid=create-name]', name)
        await page.check('[data-scope="read"]')
        await page.click('[data-testid=create-submit]')
        await page.waitForSelector('[data-testid=secret-dialog][open] [data-testid=secret-kv-refused]')
      }
      await makeRefused('refused-record')
      const said = await text(page, '[data-testid=secret-kv-refused]')
      check('[kv refused] create: the dialog says the key cannot be used and what to do, in the person\'s words, never "wait" (m-r5-2)', /^“refused-record” was made, but it cannot be used: viz could not pass it on to the services that check keys\. Delete it and make another\. If this happens again, tell whoever runs viz for you \(its operator, or your administrator\)/.test(said ?? '') && !/wait|control|data path|report it/i.test(said ?? ''), said)
      const asks = await page.evaluate(() => ['secret-saved', 'secret-copy', 'secret-reveal', 'secret-value', 'secret-warning', 'secret-use'].filter((t) => document.querySelector(`[data-testid=secret-dialog] [data-testid=${t}]`)))
      check('[kv refused] create: nothing asks the person to save the key (no tick, Copy, Reveal, the key itself, "only time shown", or "use it in this tab") (M5-1)', asks.length === 0, asks)
      const acts = await page.evaluate(() => [...document.querySelectorAll('[data-testid=secret-dialog] .vz-dialog-actions button')].map((b) => ({ t: b.textContent.trim(), tone: b.dataset.tone ?? null, disabled: b.disabled, id: b.dataset.testid })))
      check('[kv refused] create: Delete is the main action (last, red), and Close is enabled without a tick (M5-1)', acts.length === 2 && acts[0].id === 'secret-done' && acts[0].t === 'Close' && !acts[0].disabled && acts[1].id === 'secret-discard' && acts[1].t === 'Delete “refused-record”' && acts[1].tone === 'red', acts)
      await page.click('[data-testid=secret-done]')
      await page.waitForSelector('[data-testid=secret-dialog]', { state: 'detached' })
      const r1 = await idOf(page, 'refused-record')
      await page.waitForFunction((id) => !!document.querySelector(`[data-testid=key-note-row][data-key-id="${id}"] [data-testid=key-note]`), r1, { timeout: 3000 }).catch(() => {})
      const rowNote = await page.evaluate((id) => {
        const n = document.querySelector(`[data-testid=key-note-row][data-key-id="${id}"] [data-testid=key-note]`)
        const b = n?.querySelector('[data-testid=key-note-action]')
        return n ? { tone: n.dataset.tone, text: n.textContent.trim(), action: b?.textContent.trim() ?? null, focused: document.activeElement === b } : null
      }, r1)
      check('[kv refused] create, closed: the row says the key cannot be used, with Delete…, and focus on it (M5-1)', !!rowNote && rowNote.tone === 'failed' && /^Made by this tab at \d\d:\d\d\. “refused-record” was made, but it cannot be used: .*Delete it and make another/.test(rowNote.text) && rowNote.action === 'Delete…' && rowNote.focused, rowNote)
      await page.click(`[data-testid=key-note-row][data-key-id="${r1}"] [data-testid=key-note-action]`)
      const delOpen = await page.waitForSelector('[data-testid=delete-dialog][open]', { timeout: 3000 }).then(() => true, () => false)
      check('[kv refused] create: the row note\'s Delete… opens the delete dialog for that key', delOpen && /refused-record/.test((await text(page, '[data-testid=delete-dialog]')) ?? ''))
      await page.keyboard.press('Escape')
      await page.waitForSelector('[data-testid=delete-dialog]', { state: 'detached' })
      // Escape closes it too, with the same note (the dialog is not locked: there is no secret to lose).
      await makeRefused('refused-escape')
      await page.keyboard.press('Escape')
      const gone = await page.waitForSelector('[data-testid=secret-dialog]', { state: 'detached', timeout: 3000 }).then(() => true, () => false)
      const r2 = await idOf(page, 'refused-escape')
      const n2 = await page.waitForFunction((id) => document.querySelector(`[data-testid=key-note-row][data-key-id="${id}"] [data-testid=key-note]`)?.textContent ?? '', r2, { timeout: 3000 }).then((h) => h.jsonValue(), () => '')
      check('[kv refused] create: Escape closes the dialog and leaves the same note (M5-1)', gone && /cannot be used/.test(n2), n2)
      // Delete, the main action: one press, since the key cannot be used; the list then says it was deleted.
      await makeRefused('refused-delete')
      await page.click('[data-testid=secret-discard]')
      await page.waitForSelector('[data-testid=secret-dialog]', { state: 'detached' })
      await page.waitForFunction(() => ![...document.querySelectorAll('[data-testid=key-row] td[data-key]')].some((c) => c.textContent.startsWith('refused-delete')), null, { timeout: 3000 }).catch(() => {})
      const listed = await page.evaluate(() => [...document.querySelectorAll('[data-testid=key-row] td[data-key]')].some((c) => c.textContent.startsWith('refused-delete')))
      check('[kv refused] create: Delete removes the key at once and the list says so', !listed && /Deleted “refused-delete”/.test((await text(page, '[data-testid=keys-notice]')) ?? ''))
      await menu(page, 'collector 01')
      await page.click('[data-testid=key-menu][data-open] [data-testid=key-toggle]')
      await page.waitForFunction(() => [...document.querySelectorAll('[data-testid=key-row]')].some((r) => r.textContent.includes('collector 01') && r.dataset.state === 'disabled'))
      await hook('kv=refused&count=1')
      await menu(page, 'collector 01')
      await page.click('[data-testid=key-menu][data-open] [data-testid=key-toggle]')
      const c1 = await idOf(page, 'collector 01')
      await page.waitForFunction((id) => /cannot be used/.test(document.querySelector(`[data-testid=key-note-row][data-key-id="${id}"] [data-testid=key-note]`)?.textContent ?? ''), c1, { timeout: 3000 }).catch(() => {})
      const note = ((await noteOf(page, c1).textContent()) ?? '').trim()
      check('[kv refused] enable: the note says it is enabled but cannot be used, and to rotate it', /“collector 01” is enabled, but it cannot be used: viz could not pass it on.*Rotate it to try again/.test(note), note)
      check('no page errors', errors.length === 0, errors.join(' | '))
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
      const c1 = await idOf(page, 'collector 01')
      check('[done] under the row: "Disabled by this tab at hh:mm", with Enable as its undo (design review M8)', /^Disabled by this tab at \d\d:\d\d\./.test((await noteOf(page, c1).textContent()).trim()) && (await noteOf(page, c1).locator('button').textContent()) === 'Enable', await noteOf(page, c1).textContent())
      await menu(page, 'collector 01')
      check('a disabled key\'s menu offers Enable', (await text(page, '[data-testid=key-menu][data-open] [data-testid=key-toggle]')) === 'Enable')
      await page.click('[data-testid=key-menu][data-open] [data-testid=key-toggle]')
      await page.waitForFunction(() => [...document.querySelectorAll('[data-testid=key-row]')].some((r) => r.textContent.includes('collector 01') && r.dataset.state === 'enabled'))
      check('Enable: the row says Enabled again, and the note that it can take a minute until the key works (APP-F26)', /^Enabled by this tab at \d\d:\d\d\. It can take a minute until it works\./.test((await noteOf(page, c1).textContent()).trim()), await noteOf(page, c1).textContent())
      // [failed] the gateway answers for control and nothing was done: the list is read again, and the note under the row says what is true.
      const before = await rows(page)
      await hook('fail=gateway&op=write&count=1')
      const g2 = await idOf(page, 'grafana 02')
      await menu(page, 'grafana 02')
      await page.click('[data-testid=key-menu][data-open] [data-testid=key-toggle]')
      await noteOf(page, g2).waitFor()
      const notice = (await noteOf(page, g2).textContent()).trim()
      check('[failed] a disable whose answer is lost: read again, the note under its row says it is still enabled, and nothing else changes', /^The keys service did not answer\. The list read again at \d\d:\d\d shows “grafana 02” still enabled\./.test(notice) && JSON.stringify(await rows(page)) === JSON.stringify(before), notice)
      check('[focus] …and focus is on its Try again', (await focused(page)).text === 'Try again', JSON.stringify(await focused(page)))
      await page.keyboard.press('Enter')
      await page.waitForFunction(() => [...document.querySelectorAll('[data-testid=key-row]')].some((r) => r.textContent.includes('grafana 02') && r.dataset.state === 'disabled'))
      check('Try again disables it, and the note says so', /^Disabled by this tab/.test((await noteOf(page, g2).textContent()).trim()))
      // A sure refusal (4xx): said under the row in control's words with "Nothing was changed.", the row unchanged, Try again.
      const r3 = await idOf(page, 'on-call phone 03')
      await hook('fail=refused&op=write&count=1')
      await menu(page, 'on-call phone 03')
      await page.click('[data-testid=key-menu][data-open] [data-testid=key-toggle]')
      await noteOf(page, r3).waitFor()
      const refusedNote = (await noteOf(page, r3).textContent()).trim()
      const r3state = await rowOf(page, 'on-call phone 03').getAttribute('data-state')
      check('[failed] a disable refused (409): under its row, in control\'s words, "Nothing was changed.", the row still enabled, Try again', /^Could not disable “on-call phone 03”: The key was changed by another request while this one was handled\. .*Nothing was changed\./.test(refusedNote) && /Try again$/.test(refusedNote) && r3state === 'enabled', `${refusedNote} / ${r3state}`)
      // The key was deleted by another admin: it leaves the list.
      await hook('drop=collector%2001')
      await menu(page, 'collector 01')
      await page.click('[data-testid=key-menu][data-open] [data-testid=key-toggle]')
      await page.waitForSelector('[data-testid=keys-notice]')
      check('[failed] a key deleted elsewhere: the list is read again and says so', /no longer listed; another admin deleted it/.test(await text(page, '[data-testid=keys-notice]')) && (await rowOf(page, 'collector 01').count()) === 0, await text(page, '[data-testid=keys-notice]'))
      await ctx.close()
    }

    // ------------------------------------------------ [lost] control did the write, and its answer was lost (review d83-keys m-1)
    if (want('lost')) {
      await hook('reset=1&seed=3')
      const { ctx, page } = await open()
      await ready(page)
      const g2 = await idOf(page, 'grafana 02')
      await hook('fail=lost&op=write&count=1')
      await menu(page, 'grafana 02')
      await page.click('[data-testid=key-menu][data-open] [data-testid=key-toggle]')
      await noteOf(page, g2).waitFor()
      const n1 = (await noteOf(page, g2).textContent()).trim()
      check('[lost] a disable done but unanswered: never "nothing was changed"; the list read again shows it done', /^(The answer was lost: [a-z].*|The keys service did not answer\.) The list read again at \d\d:\d\d shows it done\. Disabled by this tab/.test(n1) && !/: The /.test(n1) && !/Nothing was changed/i.test(n1) && (await rowOf(page, 'grafana 02').getAttribute('data-state')) === 'disabled', n1)
      // A create whose answer is lost: the key exists, its secret never arrived; its row says so.
      await hook('fail=lost&op=write&count=1')
      await page.click('[data-testid=new-key]')
      await page.fill('[data-testid=create-name]', 'lost-made')
      await page.check('[data-scope="read"]')
      await page.click('[data-testid=create-submit]')
      await page.waitForSelector('[data-testid=create-dialog]', { state: 'detached' })
      await rowOf(page, 'lost-made').waitFor()
      const lm = await idOf(page, 'lost-made')
      const n2 = (await noteOf(page, lm).textContent()).trim()
      check('[lost] a create done but unanswered: its row exists, and its note says the secret never arrived and what to do', /“lost-made” was made, but its secret never reached this page\. Rotate it to get a secret, or delete it\./.test(n2) && /Its secret was not confirmed saved/.test(await rowOf(page, 'lost-made').locator('[data-testid=key-state]').textContent()), n2)
      // An admin key made with its answer lost does not stand in for this tab's admin key (review d83-keys-r2, N-4).
      await menu(page, 'owner')
      const freeBefore = await page.$$eval('[data-testid=key-menu][data-open] [role=menuitem]', (b) => b.map((x) => x.textContent))
      await page.keyboard.press('Escape')
      await hook('fail=lost&op=write&count=1')
      await page.click('[data-testid=new-key]')
      await page.fill('[data-testid=create-name]', 'lost-admin')
      await page.check('[data-scope="admin"]')
      await page.click('[data-testid=create-submit]')
      await page.waitForSelector('[data-testid=create-dialog]', { state: 'detached' })
      await rowOf(page, 'lost-admin').waitFor()
      await menu(page, 'owner')
      const guarded = await page.$$eval('[data-testid=key-menu][data-open] [role=menuitem]', (b) => b.map((x) => x.textContent))
      const why = await text(page, '[data-testid=key-menu][data-open] [data-testid=key-last-admin]')
      check('[lost] an admin key whose secret never reached the page is not counted: this tab\'s admin key keeps Rotate… only, and the menu says why (review d83-keys-r2, N-4)', freeBefore.join(',') === 'Rotate…' && guarded.join(',') === 'Rotate…' && /“lost-admin” does not count either: this page knows its secret never reached it/.test(why ?? ''), `${freeBefore.join(',')} → ${guarded.join(',')} / ${why}`)
      await page.keyboard.press('Escape')
      // A delete whose answer is lost: it is gone; the page says it was deleted.
      await hook('fail=lost&op=write&count=1')
      await menu(page, 'lost-made')
      await page.click('[data-testid=key-menu][data-open] [data-testid=key-delete]')
      await page.fill('[data-testid=delete-confirm]', 'lost-made')
      await page.click('[data-testid=delete-submit]')
      await page.waitForSelector('[data-testid=delete-dialog]', { state: 'detached' })
      check('[lost] a delete done but unanswered: the row is gone and the page says it was deleted', (await rowOf(page, 'lost-made').count()) === 0 && /^Deleted “lost-made”/.test(await text(page, '[data-testid=keys-notice]')))
      // A gateway 502 with nothing done, on delete: "nothing was changed" only after the list read again shows it.
      await hook('fail=gateway&op=write&count=1')
      await menu(page, 'collector 01')
      await page.click('[data-testid=key-menu][data-open] [data-testid=key-delete]')
      await page.fill('[data-testid=delete-confirm]', 'collector 01')
      await page.click('[data-testid=delete-submit]')
      await page.waitForSelector('[data-testid=delete-refused]')
      check('[lost] a delete not done: the dialog says that the list read again still has it', /The list read again at \d\d:\d\d still has “collector 01”\.( |$)/.test(await text(page, '[data-testid=delete-refused]')), await text(page, '[data-testid=delete-refused]'))
      await page.keyboard.press('Escape')
      // A create whose answer is lost, and the list cannot be read either: the page does not say that it read it (the code review's defect 2).
      await hook('fail=lost&op=write&count=1')
      await page.route(/\/api\/v1\/control\/keys(\?.*)?$/, (r) => (r.request().method() === 'GET' ? r.abort('connectionreset') : r.continue()))
      await page.click('[data-testid=new-key]')
      await page.fill('[data-testid=create-name]', 'in the dark')
      await page.check('[data-scope="read"]')
      await page.click('[data-testid=create-submit]')
      await page.waitForSelector('[data-testid=create-refused]')
      const dark = await text(page, '[data-testid=create-refused]')
      check('[lost] a create without an answer, and no list to be read: the page says that it does not know, not that the list has no such key', /The list could not be read again, so whether the key was made is not known\./.test(dark) && !/has no key named/.test(dark), dark)
      await ctx.close()
    }

    // ------------------------------------------------ the list is read again by itself (D122)
    if (want('again')) {
      await hook('reset=1&seed=3')
      const { ctx, page, w } = await open()
      await page.clock.install({ time: Date.now() })
      await page.reload()
      await ready(page)
      const reads = () => w.sent.filter((r) => r.method === 'GET' && r.path.startsWith('/api/v1/control/keys')).length
      const until = async (what) => { for (let i = 0; i < 100; i++) { if (await what()) return true; await new Promise((r) => setTimeout(r, 50)) } return false }
      const n = reads()
      await hook('disable=collector%2001') // by another admin
      await menu(page, 'grafana 02')
      await page.clock.fastForward(31_000)
      const seen = await until(async () => (await rowOf(page, 'collector 01').getAttribute('data-state')) === 'disabled')
      check('[again] the list is read again by itself after 30 s: what another admin did is on screen, and the menu that was open still is', seen && reads() === n + 1 && !!(await page.$('[data-testid=key-menu][data-open]')), JSON.stringify({ seen, reads: reads() - n }))
      await ctx.close()
    }

    // ------------------------------------------------ rotate with an overlap
    if (want('rotate')) {
      await hook('reset=1&seed=6')
      const { ctx, page, w } = await open()
      await ready(page)
      // The last admin key: no "end it now" (D84).
      await menu(page, 'owner')
      await page.click('[data-testid=key-menu][data-open] [data-testid=key-rotate]')
      await page.waitForSelector('[data-testid=rotate-dialog][open]')
      const ownerChoices = await page.$$eval('[data-overlap]', (b) => b.map((x) => x.dataset.overlap))
      check('[last admin] rotating the last admin key: no "end it now", and the dialog says why', ownerChoices.join(',') === '1h,24h,7d' && /“End it now” is not offered: this is the last admin key/.test(await text(page, '[data-testid=rotate-help]')), ownerChoices.join(','))
      await page.keyboard.press('Escape')
      // An expired key: no Rotate, and the menu says why.
      await menu(page, 'collector 06')
      check('an expired key\'s menu offers no Rotate, and says why', (await page.locator('[data-testid=key-menu][data-open] [data-testid=key-rotate]').count()) === 0 && /has expired/.test(await text(page, '[data-testid=key-menu][data-open] [data-testid=key-expired-note]')))
      await page.keyboard.press('Escape')
      const oldPrefix = (await rowOf(page, 'collector 01').locator('td[data-label=Key]').textContent()).trim()
      await menu(page, 'collector 01')
      await page.click('[data-testid=key-menu][data-open] [data-testid=key-rotate]')
      await page.waitForSelector('[data-testid=rotate-dialog][open]')
      check('[rotate] Rotate opens on "For 24 h", never on "end it now" (design review M3)', (await page.getAttribute('[data-overlap="24h"]', 'aria-pressed')) === 'true' && (await page.getAttribute('[data-overlap="now"]', 'aria-pressed')) === 'false')
      check('an overlap says until when both secrets work', /^Both secrets work until \d+ \w+( \d{4})? \d\d:\d\d; then only the new one \(the old one may get through for up to a minute more while caches expire\)\.$/.test(await text(page, '[data-testid=rotate-help]')), await text(page, '[data-testid=rotate-help]'))
      await page.click('[data-overlap="now"]')
      check('[rotate] "end it now" chosen: the button says so, in red', (await text(page, '[data-testid=rotate-submit]')) === 'Rotate and end the old secret' && (await page.getAttribute('[data-testid=rotate-submit]', 'data-tone')) === 'red' && /refused from now/.test(await text(page, '[data-testid=rotate-help]')))
      await page.click('[data-overlap="24h"]')
      await page.click('[data-testid=rotate-submit]')
      await page.waitForSelector('[data-testid=secret-dialog][open]')
      const r = keyWrites(w).at(-1)
      check('Rotate sends overlapSeconds 86400 to …/rotate', /\/rotate$/.test(r.path) && JSON.parse(r.body).overlapSeconds === 86400, r.body)
      check('the new secret is shown once, with when the old one stops', /The old secret works until/.test(await text(page, '[data-testid=secret-dialog]')) && !(await page.isVisible('[data-testid=secret-discard]')))
      await done(page)
      await page.waitForFunction((p) => !document.body.textContent.includes(p), oldPrefix)
      const row = (await rowOf(page, 'collector 01').textContent()).replace(/\s+/g, ' ')
      check('the row: a new public part, and "The old secret works until"', !row.includes(oldPrefix) && /The old secret works until/.test(row), row)
      const c1 = await idOf(page, 'collector 01')
      check('[done] under the row: "Rotated by this tab at hh:mm" and until when the old secret works; focus on its Actions…', /^Rotated by this tab at \d\d:\d\d\. The old secret works until/.test((await noteOf(page, c1).textContent()).trim()) && (await focused(page)).label === 'Actions for collector 01', `${await noteOf(page, c1).textContent()} / ${JSON.stringify(await focused(page))}`)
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
      check('the delete dialog says what the key can do, and nothing of a last use that nobody records (design review M4, APP-F23)', (await text(page, '[data-testid=key-facts]')) === 'It can: read your metrics, logs and traces.', await text(page, '[data-testid=key-facts]'))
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
      await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === 'Actions for collector 01', null, { timeout: 3000 }).catch(() => {})
      check('[focus] the row is gone, the page says so, and focus is on the row before it (it was the last) (design review B2)', (await rowOf(page, 'grafana 02').count()) === 0 && /^Deleted “grafana 02” at \d\d:\d\d\.$/.test(await text(page, '[data-testid=keys-notice]')) && (await focused(page)).label === 'Actions for collector 01', JSON.stringify(await focused(page)))
      await ctx.close()
      // A middle row and the first row that can be deleted, by mouse and by Enter: focus stays on the next row's "Actions…",
      // sampled up to a second later (design review r2, B2: unkeyed row pairs were rebuilt, and focus fell to the navigation).
      await hook('reset=1&seed=8')
      {
        const { ctx, page } = await open()
        await ready(page)
        const names = () => page.$$eval('[data-testid=key-row] td[data-key]', (tds) => tds.map((t) => t.textContent.replace(/ \((this tab|an agent)\)$/, '').trim()))
        for (const [name, how] of [['grafana 02', 'mouse'], ['read key', 'enter'], ['on-call phone 03', 'enter']]) {
          const before = await names()
          const i = before.indexOf(name)
          const next = before[i + 1]
          await menu(page, name)
          await page.click('[data-testid=key-menu][data-open] [data-testid=key-delete]')
          await page.waitForSelector('[data-testid=delete-dialog][open]')
          await page.fill('[data-testid=delete-confirm]', name)
          if (how === 'enter') await page.press('[data-testid=delete-confirm]', 'Enter')
          else await page.click('[data-testid=delete-submit]')
          await page.waitForSelector('[data-testid=delete-dialog]', { state: 'detached' })
          const seen = []
          for (const ms of [150, 250, 600]) {
            await page.waitForTimeout(ms)
            seen.push((await focused(page)).label)
          }
          check(`[focus] deleting row ${i + 1} of ${before.length} ("${name}", by ${how}): focus on the next row's Actions…, and stays there (design review r2, B2)`, i > 0 && i < before.length - 1 && seen.every((l) => l === `Actions for ${next}`), `${seen.join(' / ')} (want Actions for ${next})`)
        }
        await ctx.close()
      }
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
      check('[failed] control refuses the last admin key: its words in the dialog, nothing changed', words === 'Cannot disable the key "owner": it is the last enabled admin key with no expiry, and a tenant must keep one: admin keys that expire would leave nobody able to manage it once they expired. Create another admin key with no expiry first, then retry. Nothing was changed.', words)
      check('[failed] a retry would be refused the same way, so the dialog offers Cancel alone (design review r2, m-r2-3)', (await page.locator('[data-testid=disable-own-submit]').count()) === 0)
      await page.waitForFunction(() => [...document.querySelectorAll('[data-testid=key-row]')].some((r) => r.textContent.includes('second admin') && r.dataset.state === 'disabled'), null, { timeout: 3000 }).catch(() => {})
      check('[failed] after the refusal the list is read again: behind the dialog "second admin" is shown disabled, as the refusal implies (design review M7)', (await rowOf(page, 'second admin').getAttribute('data-state')) === 'disabled' && JSON.stringify(await rows(page)) !== JSON.stringify(before))
      await page.keyboard.press('Escape')
      check('still signed in after the refusal', await page.isVisible('[data-testid=keys-table]'))
      await axe(page, 'Settings after a refusal', check)
      await ctx.close()
    }

    // ------------------------------------------------ [own] this tab's key disabled or deleted (with another admin key): the tab is signed out (review d83-keys m-7)
    for (const how of ['ownoff', 'owndel']) {
      if (!want(how)) continue
      await hook('reset=1')
      const { ctx, page } = await open()
      await ready(page)
      await make(page, 'second admin', ['admin'])
      await done(page)
      await rowOf(page, 'second admin').waitFor()
      await menu(page, 'owner')
      if (how === 'ownoff') {
        await page.click('[data-testid=key-menu][data-open] [data-testid=key-toggle]')
        await page.click('[data-testid=disable-own-submit]')
      } else {
        await page.click('[data-testid=key-menu][data-open] [data-testid=key-delete]')
        await page.fill('[data-testid=delete-confirm]', 'owner')
        await page.click('[data-testid=delete-submit]')
      }
      const out = await page.waitForSelector('[data-testid=sign-in]', { timeout: 5000 }).then(() => true, () => false)
      const reason = out ? await page.getAttribute('[data-testid=sign-in]', 'data-reason') : null
      const kept = await page.evaluate(() => sessionStorage.getItem('viz.key'))
      check(`[own] ${how === 'ownoff' ? 'disabling' : 'deleting'} this tab's own key signs the tab out (${how === 'ownoff' ? 'refused' : 'left'}) and forgets the key`, out && reason === (how === 'ownoff' ? 'refused' : 'left') && !kept, `${out} ${reason} ${kept ? 'key kept' : ''}`)
      await ctx.close()
    }

    // ------------------------------------------------ a key without admin
    if (want('noadmin')) {
      await hook('reset=1')
      const { ctx, page, w } = await open(READ)
      // Whatever the section shows: the property is checked on what was sent, also if the page offered more than it should.
      await page.waitForSelector('[data-testid=keys-no-admin], [data-testid=keys-region]')
      const words = (await text(page, '[data-testid=keys-no-admin]')) ?? ''
      check('[admin] without admin: which key, what it can do, and that managing keys needs admin', /signed in with read key \(viz_e2eReadKey0000000_…\), which can read your metrics, logs and traces\. .*needs a key with the admin scope/.test(words), words)
      check('the way out says it signs out first (design review m6)', (await text(page, '[data-testid=keys-sign-in]')) === 'Sign out and use an admin key')
      await page.waitForTimeout(500)
      const offered = await page.locator('[data-testid=new-key]').count()
      if (offered) {
        // A page that offers New key… to a key without admin: try it, as a person would.
        await page.click('[data-testid=new-key]')
        await page.fill('[data-testid=create-name]', 'not allowed')
        await page.check('[data-scope="read"]')
        await page.click('[data-testid=create-submit]')
        await page.waitForTimeout(500)
      }
      const asked = w.sent.filter((r) => r.path.startsWith('/api/v1/control/keys'))
      check('[admin] nothing is asked of the key routes, nothing is written, and there is no New key…', asked.length === 0 && keyWrites(w).length === 0 && offered === 0, asked.map((r) => `${r.method} ${r.path}`).join(' '))
      await axe(page, 'Settings without admin', check)
      await ctx.close()
    }

    // ------------------------------------------------ the list could not be read; waiting; only one key
    if (want('error')) {
      await hook('reset=1&fail=gateway&op=list&count=1')
      const { ctx, page } = await open()
      await page.waitForSelector('[data-testid=keys-error]')
      check('a list that fails: what happened, from the reader\'s side, and Try again', /^viz is busy\s*This page tries again by itself\.\s*Try again/.test(await text(page, '[data-testid=keys-error]')), await text(page, '[data-testid=keys-error]'))
      await page.click('[data-testid=try-again]')
      await ready(page)
      check('Try again lists them', (await page.locator('[data-testid=key-row]').count()) === 2)
      await ctx.close()
    }
    if (want('waiting')) {
      await hook('reset=1&delay=1500')
      const { ctx, page } = await open()
      const t0 = Date.now()
      const progress = '[data-testid=keys-region] .vz-progress'
      await page.waitForSelector(progress)
      const shownAt = Date.now() - t0
      const line = await text(page, progress)
      await ready(page)
      check('waiting: after 400 ms, what is waited for and for how long (measured), then the list', /^Loading keys\.\s*\d+\.\d s$/.test(line), `${line} (shown ${shownAt} ms after the page was asked for)`)
      // From 2 s, Cancel (design review M6); cancelled, the page says so and offers Try again.
      await hook('delay=4000')
      await page.reload()
      await page.waitForSelector('[data-testid=cancel]', { timeout: 4000 })
      const at = await text(page, `${progress} .vz-qty`)
      await page.click('[data-testid=cancel]')
      await page.waitForSelector('[data-testid=stopped]')
      check('[waiting] Cancel from 2 s; then "Stopped before it finished" and Try again', parseFloat(at) >= 2 && /^Stopped before it finished\s*Try again$/.test(await text(page, '[data-testid=stopped]')), at)
      await hook('delay=0')
      await page.click('[data-testid=try-again]')
      await ready(page)
      check('Try again lists them', (await page.locator('[data-testid=key-row]').count()) === 2)
      await ctx.close()
    }
    if (want('empty')) {
      await hook('reset=1&drop=read%20key')
      const { ctx, page } = await open()
      await ready(page)
      check('only this tab\'s key: one row, "1 key", and what to do next', (await page.locator('[data-testid=key-row]').count()) === 1 && /^1 key in viz-mock/.test(await text(page, '[data-testid=keys-caption]')) && /only key\. Make a key for each sender, tool and person/.test(await text(page, '[data-testid=keys-only-one]')))
      await ctx.close()
    }
    if (want('daily')) {
      // The owner key in a tab: a key for daily use is offered, and the tab can switch to it (review d83-keys m-9).
      await hook('reset=1&drop=read%20key')
      const { ctx, page } = await open()
      await ready(page)
      await page.click('[data-testid=keys-daily-make]')
      await page.waitForSelector('[data-testid=create-dialog][open]')
      const preset = { name: await page.inputValue('[data-testid=create-name]'), scopes: await page.$$eval('[data-scope]:checked', (c) => c.map((x) => x.dataset.scope)) }
      check('"Make a daily key…": named "daily", reading without admin', preset.name === 'daily' && preset.scopes.join() === 'read,dashboards:read,monitors:read,monitors:ack', JSON.stringify(preset))
      await page.click('[data-testid=create-submit]')
      await page.waitForSelector('[data-testid=secret-dialog][open]')
      await page.click('[data-testid=secret-reveal]')
      const daily = await text(page, '[data-testid=secret-value]')
      await page.check('[data-testid=secret-saved]')
      await page.click('[data-testid=secret-use]')
      await page.waitForSelector('[data-testid=keys-no-admin]')
      check('"Done, and use it in this tab": the tab is signed in with the daily key, which cannot manage keys', (await page.evaluate(() => sessionStorage.getItem('viz.key'))) === daily && /signed in with daily/.test(await text(page, '[data-testid=keys-no-admin]')))
      check('[secret] the daily key is not in the page', !(await page.evaluate((s) => document.documentElement.outerHTML.includes(s), daily)))
      await ctx.close()
    }

    // ------------------------------------------------ phone: a coarse pointer at 400 px
    if (want('firstframe')) {
      // The list's first frame holds the rows the window can show, then the rest (design review r4 R4-B1, round 6).
      await hook('reset=1&seed=50')
      for (const [label, layout] of [['phone', { viewport: { width: 400, height: 800 }, hasTouch: true, isMobile: true }], ['desktop', { viewport: { width: 1440, height: 900 } }]]) {
        const ctx = await lib.contextWithKey(browser, OWNER, layout)
        const page = await ctx.newPage()
        await page.addInitScript(() => {
          new MutationObserver(() => {
            const n = document.querySelectorAll('[data-testid=key-row]').length
            if (n > 0 && window.__firstFrame === undefined) window.__firstFrame = n
          }).observe(document, { subtree: true, childList: true })
        })
        await page.goto(`${APP}/settings`)
        await ready(page)
        await page.waitForFunction(() => document.querySelectorAll('[data-testid=key-row]').length === 52)
        const f = await page.evaluate(() => {
          const t = document.querySelector('[data-testid=keys-table]')
          const shown = [...document.querySelectorAll('[data-testid=key-row]')].filter((r) => r.getBoundingClientRect().top < innerHeight).length
          return { first: window.__firstFrame, said: Number(t.dataset.firstRows), shown, scrollY }
        })
        check(`[first frame] ${label}: the first frame holds every row the window shows and no more than 8, then all 52 (R4-B1)`, f.first === f.said && f.first >= f.shown && f.first <= 8 && f.scrollY === 0, JSON.stringify(f))
        if (label === 'phone') check('[first frame] phone: the keys start below an 800 px window, so the first frame holds one row', f.first === 1 && f.shown === 0, JSON.stringify(f))
        await ctx.close()
      }
    }

    if (want('touch')) {
      await hook('reset=1&seed=4')
      const { ctx, page } = await open(OWNER, { viewport: { width: 400, height: 800 }, hasTouch: true, isMobile: true })
      await ready(page)
      // Every row's "Actions…", "New key…" and the text form, each in the middle of the screen in turn, not only the first screen (design review B4).
      const a = await scrolledAreas(page, '[data-testid=key-row] button[aria-haspopup=menu], [data-testid=new-key], [data-testid=keys-text] > summary')
      check('[touch] every row\'s "Actions…" and the section\'s buttons take a 44 px tap, none covered, each scrolled into view', a.coarse && a.count >= 7 && a.small.length === 0 && a.covered.length === 0, JSON.stringify(a))
      const o = await overflow(page)
      check('no sideways scroll at 400 px', o.sw <= o.iw, JSON.stringify(o))
      await rowOf(page, 'collector 01').locator('button[aria-haspopup=menu]').tap()
      await page.waitForSelector('[data-testid=key-menu][data-open]')
      const sheet = await page.evaluate(() => { const el = document.querySelector('[data-testid=key-menu][data-open]'); const m = el.getBoundingClientRect(); return { bottom: Math.round(m.bottom), left: Math.round(m.left), width: Math.round(m.width), align: getComputedStyle(el).textAlign, name: el.querySelector('.key-menu-name')?.offsetParent ? el.querySelector('.key-menu-name').textContent : null } })
      const menuAreas = await hitAreas(page)
      check('[touch] the row menu is a sheet across the bottom, left-aligned, naming its key, its rows 44 px', sheet.bottom === 800 && sheet.left === 0 && sheet.width === 400 && sheet.align === 'left' && sheet.name === 'collector 01' && menuAreas.small.filter((c) => /^(Disable|Rotate…|Delete…)/.test(c)).length === 0, JSON.stringify({ sheet, small: menuAreas.small }))
      await page.locator('[data-testid=key-menu][data-open] [data-testid=key-delete]').tap()
      await page.waitForSelector('[data-testid=delete-dialog][open]')
      const dlg = await hitAreas(page)
      check('[touch] the delete dialog: field and buttons 44 px', dlg.small.length === 0, JSON.stringify(dlg))
      await page.keyboard.press('Escape')
      await page.locator('[data-testid=new-key]').tap()
      await page.waitForSelector('[data-testid=create-dialog][open]')
      const c = await scrolledAreas(page, '[data-testid=create-dialog] :is(button, input:not([type=checkbox]), select, textarea, label.vz-check)')
      check('[touch] the create dialog: every control 44 px and clear of the action bar, each scrolled into view', c.count >= 8 && c.small.length === 0 && c.covered.length === 0, JSON.stringify(c))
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
      const choices = await page.$$eval('[data-overlap]', (b) => b.map((x) => x.dataset.overlap))
      check('[own] rotating this tab\'s key: no "end it now", a day preselected, and what happens to this tab', choices.join(',') === '1h,24h,7d' && (await page.getAttribute('[data-overlap="24h"]', 'aria-pressed')) === 'true' && /keeps working until you press Done on the next window, then uses the new secret/.test(await text(page, '[data-testid=rotate-help]')), choices.join(','))
      await page.click('[data-testid=rotate-submit]')
      await page.waitForSelector('[data-testid=secret-dialog][open]')
      await page.click('[data-testid=secret-reveal]')
      const secret = await text(page, '[data-testid=secret-value]')
      check('the secret dialog says this tab switches to the new secret after Done', /after Done it uses the new secret/.test(await text(page, '[data-testid=secret-dialog]')))
      const old = await fetch(`${MOCK}/api/v1/control/whoami`, { headers: { authorization: `Bearer ${OWNER}` } })
      check('[own] until Done the tab\'s old secret still works (the overlap)', old.status === 200 && (await page.evaluate(() => sessionStorage.getItem('viz.key'))) === OWNER)
      await done(page)
      await page.waitForFunction((s) => sessionStorage.getItem('viz.key') === s, secret, { timeout: 5000 }).catch(() => {})
      check('[own] after Done the tab holds the new secret and stays signed in; Settings lists the keys with it', (await page.evaluate(() => sessionStorage.getItem('viz.key'))) === secret && (await page.locator('[data-testid=sign-in]').count()) === 0)
      await ready(page)
      check('…and the row says it was rotated and this tab uses the new secret', /This tab now uses the new secret/.test(await text(page, '[data-testid=key-note]')) && /owner \(this tab\)/.test(await text(page, '[data-testid=keys-table]')))
      check('[secret] the new secret is not in the page (only in the tab\'s key store)', !(await page.evaluate((s) => document.documentElement.outerHTML.includes(s) || location.href.includes(s), secret)))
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
