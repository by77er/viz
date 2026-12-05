/* eslint-disable */
// Images of Settings, Keys for design review: every state below, in both themes, at 1440 px
// (mouse) and 400 px (touch, coarse pointer), from the built app on the mock (reset and seeded
// the same way before every image). With a second build (the app before this change), also
// "before" images of Settings for the same key.
//
//   node e2e/keys-shots.cjs [out dir] [before app dir with dist/]
//                                         default out ../design-system/reviews/app-keys
//   python3 e2e/encode-review-images.py ../design-system/reviews/app-keys --flat
//
// Needs `npm run build`. Starts its own mock (with the owner key of D83 and a read-only key)
// and previews: VIZ_E2E_APP_PORT + 60 (this build), + 62 (the build before), VIZ_E2E_MOCK_PORT + 60.
// Page states are the whole page; a dialog or a menu is the screen as a person sees it.
const fs = require('node:fs')
const path = require('node:path')
const lib = require('./lib.cjs')
const { chromium } = lib
const OUT = path.resolve(process.argv[2] || path.join(lib.ROOT, '../design-system/reviews/app-keys'))
const BEFORE = process.argv[3] ? path.resolve(process.argv[3]) : null
const APP = `http://127.0.0.1:${lib.APP_PORT + 60}`
const OLD = `http://127.0.0.1:${lib.APP_PORT + 62}`
const MOCK = `http://127.0.0.1:${lib.MOCK_PORT + 60}`
const OWNER = 'viz_shotOwnerKey00000_ownerSecretOwnerSecretOwnerSecret0'
const READ = 'viz_shotReadKey000000_readOnlySecretReadOnlySecretReadOn'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const hook = (q) => fetch(`${MOCK}/__mock/keys?${q}`).then((r) => r.json())
const ready = (page) => page.waitForSelector('[data-testid=keys-table]', { timeout: 15000 })
const settings = async (page, base = APP) => { await page.goto(`${base}/settings`); await ready(page) }
const rowMenu = async (page, name) => {
  await page.locator('[data-testid=key-row]', { has: page.locator('td[data-key]', { hasText: name }) }).locator('button[aria-haspopup=menu]').first().click()
  await page.waitForSelector('[data-testid=key-menu][data-open]')
}
const createFilled = async (page) => {
  await settings(page)
  await page.click('[data-testid=new-key]')
  await page.fill('[data-testid=create-name]', 'ingest-eu')
  await page.check('[data-scope="write"]')
  await page.click('[data-expiry="90d"]')
}

/** The row of a key in the middle of the screen: a state on a row is imaged where the row is. */
const toRow = (page, name) => page.locator('[data-testid=key-row]', { has: page.locator('td[data-key]', { hasText: name }) }).first().evaluate((el) => el.scrollIntoView({ block: 'center' }))
const menuItem = (page, id) => page.click(`[data-testid=key-menu][data-open] [data-testid=${id}]`)
const made = async (page) => { await createFilled(page); await page.click('[data-testid=create-submit]'); await page.waitForSelector('[data-testid=secret-dialog][open]') }
const rotated = async (page, name) => { await settings(page); await rowMenu(page, name); await menuItem(page, 'key-rotate'); await page.waitForSelector('[data-testid=rotate-dialog][open]'); await page.click('[data-testid=rotate-submit]'); await page.waitForSelector('[data-testid=secret-dialog][open]') }
const noteShown = (page) => page.waitForSelector('[data-testid=key-note]')

// [name, what is shown, how to get there, options: screen (the viewport, not the whole page), key, seed]
const STATES = [
  ['01-list', 'The list for the owner key: ten keys, oldest first; this tab\'s key marked and said to be the last admin key; what each can do in words; last data use where reported; disabled, expired and expiring keys', settings],
  ['02-text-form', 'The same list with its text form open', async (page) => { await settings(page); await page.click('[data-testid=keys-text] summary'); await page.waitForSelector('[data-testid=keys-text] pre') }],
  ['03-row-menu', 'A key\'s "Actions…": Disable, Rotate…, Delete… (at 400 px a sheet naming its key)', async (page) => { await settings(page); await toRow(page, 'grafana 02'); await rowMenu(page, 'grafana 02') }, { screen: true }],
  ['04-last-admin', 'The last admin key\'s menu: Rotate… only, and why Disable and Delete are not offered, before any press; the sentence wraps whole', async (page) => { await settings(page); await rowMenu(page, 'owner') }, { screen: true }],
  ['05-last-row-menu', 'The last row\'s menu, its row at the bottom of the screen: whole, in the top layer, the table not scrolled', async (page) => { await settings(page); await page.locator('[data-testid=key-row]').last().evaluate((el) => el.scrollIntoView({ block: 'end' })); await rowMenu(page, 'on-call phone 08') }, { screen: true }],
  ['06-create', 'New key: a name, scopes in plain words with their names, 90 days and when it stops; Create key in view', async (page) => { await createFilled(page); await page.check('[data-scope="read"]') }, { screen: true }],
  ['07-create-refused', 'New key refused by control: the name is taken, in control\'s words at the field', async (page) => { await settings(page); await page.click('[data-testid=new-key]'); await page.fill('[data-testid=create-name]', 'read key'); await page.check('[data-scope="read"]'); await page.click('[data-testid=create-submit]'); await page.waitForSelector('[data-testid=create-name-error]') }, { screen: true }],
  ['08-secret', 'The key shown once: masked, Reveal, Copy key, the warning; Done waits for "I have saved the key"; "Delete this key…" quiet, at the start of the action row', made, { screen: true }],
  ['08b-secret-delete-confirm', '"Delete this key…" pressed: confirmed in place, "Keep it" focused beside a red Delete, away from Done', async (page) => { await made(page); await page.click('[data-testid=secret-discard-ask]'); await page.waitForSelector('[data-testid=secret-discard-confirm]') }, { screen: true }],
  ['09-secret-leave', 'Back pressed with the secret on screen: the navigation is refused, and the dialog says why and what to do; focus on the tick', async (page) => { await page.goto(`${APP}/explore`); await page.click('a[href="/settings"]'); await ready(page); await page.click('[data-testid=new-key]'); await page.fill('[data-testid=create-name]', 'ingest-eu'); await page.check('[data-scope="write"]'); await page.click('[data-testid=create-submit]'); await page.waitForSelector('[data-testid=secret-dialog][open]'); await page.goBack({ timeout: 3000 }).catch(() => {}); await page.waitForSelector('[data-testid=secret-leave]') }, { screen: true }],
  ['10-unsaved-row', 'After a reload with a secret on screen (asked first): the row says its secret was not confirmed saved', async (page) => { await made(page); page.once('dialog', (d) => void d.accept()); await page.reload(); await ready(page); await toRow(page, 'ingest-eu') }, { screen: true }],
  ['11-disabled-done', 'Disable done, in place under the row: what is now true, by whom and when, and Enable as its undo, focused', async (page) => { await settings(page); await toRow(page, 'grafana 02'); await rowMenu(page, 'grafana 02'); await menuItem(page, 'key-toggle'); await noteShown(page); await toRow(page, 'grafana 02') }, { screen: true }],
  ['12-rotate', 'Rotate…: a day of overlap preselected, and until when both secrets work', async (page) => { await settings(page); await rowMenu(page, 'collector 01'); await menuItem(page, 'key-rotate'); await page.waitForSelector('[data-testid=rotate-dialog][open]') }, { screen: true }],
  ['13-rotate-end-now', 'Rotate… with "No: end it now" chosen: the button says so, in red', async (page) => { await settings(page); await rowMenu(page, 'collector 01'); await menuItem(page, 'key-rotate'); await page.click('[data-overlap="now"]') }, { screen: true }],
  ['14-rotate-last-admin', 'Rotate… for the last admin key (this tab\'s): no "end it now", and why', async (page) => { await settings(page); await rowMenu(page, 'owner'); await menuItem(page, 'key-rotate'); await page.waitForSelector('[data-testid=rotate-dialog][open]') }, { screen: true }],
  ['15-rotated-secret', 'The new secret after a rotation, with when the old one stops; Done disabled until the tick', (page) => rotated(page, 'collector 01'), { screen: true }],
  ['16-rotated-row', 'After Done: the rotation said under the row, with when the old secret stops', async (page) => { await rotated(page, 'collector 01'); await page.check('[data-testid=secret-saved]'); await page.click('[data-testid=secret-done]'); await noteShown(page); await toRow(page, 'collector 01') }, { screen: true }],
  ['17-delete', 'Delete…: what the key can do, its last data use, the name to type (half typed), Delete key disabled', async (page) => { await settings(page); await toRow(page, 'grafana 02'); await rowMenu(page, 'grafana 02'); await menuItem(page, 'key-delete'); await page.fill('[data-testid=delete-confirm]', 'grafana') }, { screen: true }],
  ['18-deleted', 'After deleting a middle row ("grafana 02", row 4 of 10): said above the list, focus on the next row\'s Actions…', async (page) => { await settings(page); await toRow(page, 'grafana 02'); await rowMenu(page, 'grafana 02'); await menuItem(page, 'key-delete'); await page.fill('[data-testid=delete-confirm]', 'grafana 02'); await page.click('[data-testid=delete-submit]'); await page.waitForSelector('[data-testid=keys-notice]') }, { screen: true }],
  ['19-refused-last-admin', 'A refused write in control\'s words, and the list read again behind it: disabling this tab\'s key while the other admin key was disabled elsewhere; Cancel alone, since a retry would be refused the same way', async (page) => { await page.goto(`${APP}/settings`); await ready(page); await hook('disable=second%20admin'); await rowMenu(page, 'owner'); await menuItem(page, 'key-toggle'); await page.click('[data-testid=disable-own-submit]'); await page.waitForSelector('[data-testid=disable-own-refused]') }, { screen: true, seed: 'second-admin' }],
  ['20-write-failed', 'A disable the keys service did not answer, then read again unchanged: said under the row, with Try again focused', async (page) => { await settings(page); await toRow(page, 'grafana 02'); await hook('fail=gateway&op=write&count=1'); await rowMenu(page, 'grafana 02'); await menuItem(page, 'key-toggle'); await noteShown(page); await toRow(page, 'grafana 02') }, { screen: true }],
  ['21-write-lost', 'A disable whose answer was lost but which was done: the list read again says so, under the row', async (page) => { await settings(page); await toRow(page, 'grafana 02'); await hook('fail=lost&op=write&count=1'); await rowMenu(page, 'grafana 02'); await menuItem(page, 'key-toggle'); await noteShown(page); await toRow(page, 'grafana 02') }, { screen: true }],
  ['22-no-admin', 'No permission: a key without admin is told which key it is, what it can do, and what managing keys needs', async (page) => { await page.goto(`${APP}/settings`); await page.waitForSelector('[data-testid=keys-no-admin]') }, { key: READ }],
  ['23-error', 'Error: the list could not be read (502 from the gateway); Ask again', async (page) => { await hook('fail=gateway&op=list&count=1'); await page.goto(`${APP}/settings`); await page.waitForSelector('[data-testid=keys-error]') }],
  ['24-empty', 'Only this tab\'s key (a tenant right after bootstrap): one row, "1 key", and the offer of a daily key without admin', settings, { seed: 'owner-only' }],
  ['25-waiting', 'Waiting past 2 s: what is asked and for how long, measured, and Cancel', async (page) => { await hook('delay=30000'); await page.goto(`${APP}/settings`); await page.waitForSelector('[data-testid=keys-cancel]') }],
  ['26-stopped', 'Waiting cancelled: said, nothing changed, Ask again', async (page) => { await hook('delay=30000'); await page.goto(`${APP}/settings`); await page.click('[data-testid=keys-cancel]'); await page.waitForSelector('[data-testid=keys-stopped]') }],
  ['27-floor', 'A tenant from before D84 whose every admin key expires: the standing warning above the list, its mark beside the first line, in the text form too (review d83-keys-r3 N3-2; design review r4 m-r4-1)', settings, { seed: 'floor' }],
  ['28-kv-refused', 'A new key whose record could not be passed on (kv "refused", D88): the dialog says it cannot be used and whom to tell, asks nothing about saving it; Delete is its main action, Close needs no tick (design review r5, M5-1, m-r5-2)', async (page) => { await hook('kv=refused&count=1'); await made(page); await page.waitForSelector('[data-testid=secret-kv-refused]') }, { screen: true }],
  ['28b-kv-refused-row', 'That dialog closed: the row says the key cannot be used, with Delete… focused (design review r5, M5-1)', async (page) => { await hook('kv=refused&count=1'); await made(page); await page.waitForSelector('[data-testid=secret-kv-refused]'); await page.click('[data-testid=secret-done]'); await noteShown(page); await toRow(page, 'ingest-eu') }, { screen: true }],
]

/** The time every image is taken at, on the page's clock and the mock's (design review M9: the same data in every image). */
const FIXED = Date.UTC(2026, 11, 4, 15, 0)

async function main() {
  fs.mkdirSync(OUT, { recursive: true })
  const only = (process.env.VIZ_ONLY || '').split(',').filter(Boolean)
  if (only.length === 0) for (const f of fs.readdirSync(OUT)) if (/\.png$/.test(f)) fs.rmSync(path.join(OUT, f))
  const stops = [await lib.startMock(lib.MOCK_PORT + 60, ['--require-token', READ, '--admin-token', OWNER])]
  stops.push(await lib.startPreview(lib.APP_PORT + 60, MOCK))
  if (BEFORE) stops.push(await lib.startPreview(lib.APP_PORT + 62, MOCK, BEFORE))
  const browser = await chromium.launch()
  const written = []
  const prepare = async (seed) => {
    await hook(`reset=1&delay=0&fixed=${FIXED}`)
    if (seed === 'owner-only') await hook('drop=read%20key')
    else if (seed === 'floor') await hook(`seed=3&expire=owner&in=${30 * 86_400_000}`)
    else if (seed === 'second-admin') {
      await fetch(`${MOCK}/api/v1/control/keys`, { method: 'POST', headers: { authorization: `Bearer ${OWNER}`, 'content-type': 'application/json' }, body: JSON.stringify({ name: 'second admin', scopes: ['admin'] }) })
      await hook('seed=3')
    } else await hook('seed=8')
  }
  const shoot = async (name, what, go, opts, theme, width, base) => {
    await prepare(opts.seed)
    const layout = width === 400 ? { viewport: { width: 400, height: 800 }, hasTouch: true, isMobile: true } : { viewport: { width: 1440, height: 900 } }
    const ctx = await lib.contextWithKey(browser, opts.key || OWNER, { ...layout, colorScheme: theme, timezoneId: 'UTC' })
    if (opts.clipboard) await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: base })
    const page = await ctx.newPage()
    await page.clock.setFixedTime(FIXED)
    try {
      await go(page, base)
      await page.evaluate(() => document.fonts.ready)
      if (!opts.screen) {
        const height = Math.max(layout.viewport.height, await page.evaluate(() => document.documentElement.scrollHeight))
        await page.setViewportSize({ width, height })
      }
      // The pointer rests off the content, so no row is shown hovered in one image of a pair and not the other (design review r2, m-r2-5).
      if (width !== 400) await page.mouse.move(0, 0)
      await sleep(350)
      const file = `${name}-${theme}-${width}.png`
      await page.screenshot({ path: path.join(OUT, file) })
      written.push({ file, what, bytes: fs.statSync(path.join(OUT, file)).size })
    } finally {
      await ctx.close()
    }
  }
  try {
    if (BEFORE && (only.length === 0 || only.includes('00'))) {
      for (const theme of ['light', 'dark']) for (const width of [1440, 400]) {
        await shoot('00-before', 'Before: Settings for the same key, as the app was before this change (no keys)', async (page) => { await page.goto(`${OLD}/settings`); await page.waitForSelector('[data-testid=api-version]'); await sleep(300) }, {}, theme, width, OLD)
      }
      console.log('00-before')
    }
    for (const [name, what, go, opts = {}] of STATES) {
      if (only.length && !only.some((o) => name.includes(o))) continue
      for (const theme of ['light', 'dark']) for (const width of [1440, 400]) await shoot(name, what, go, opts, theme, width, APP)
      console.log(`${name}: ${what}`)
    }
  } finally {
    await browser.close()
    for (const stop of stops.reverse()) stop()
  }
  const total = written.reduce((a, w) => a + w.bytes, 0)
  fs.writeFileSync(path.join(OUT, 'images.json'), JSON.stringify({ when: new Date().toISOString(), images: written }, null, 1) + '\n')
  console.log(`\n${written.length} images, ${(total / 1e6).toFixed(2)} MB, in ${OUT}`)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
