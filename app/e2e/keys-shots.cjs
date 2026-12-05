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

// [name, what is shown, how to get there, options: screen (the viewport, not the whole page), key, seed]
const STATES = [
  ['01-list', 'The list for the owner key: ten keys, oldest first; this tab\'s key marked and said to be the last admin key; disabled, expired and expiring keys; the text form closed', settings],
  ['02-text-form', 'The same list with its text form open', async (page) => { await settings(page); await page.click('[data-testid=keys-text] summary'); await page.waitForSelector('[data-testid=keys-text] pre') }],
  ['03-row-menu', 'A key\'s "Actions…": Disable, Rotate…, Delete… (a sheet at 400 px)', async (page) => { await settings(page); await rowMenu(page, 'grafana 02') }, { screen: true }],
  ['04-last-admin', 'The last admin key\'s menu: Rotate… only, and the sentence that says why Disable and Delete are not offered, before any press', async (page) => { await settings(page); await rowMenu(page, 'owner') }, { screen: true }],
  ['05-create', 'New key: a name, two scopes in plain words with their names, who holds it, 90 days and when it stops', async (page) => { await createFilled(page); await page.check('[data-scope="read"]') }, { screen: true }],
  ['06-create-refused', 'New key refused by control: the name is taken, in control\'s words at the field; nothing else changed', async (page) => { await settings(page); await page.click('[data-testid=new-key]'); await page.fill('[data-testid=create-name]', 'read key'); await page.check('[data-scope="read"]'); await page.click('[data-testid=create-submit]'); await page.waitForSelector('[data-testid=create-name-error]') }, { screen: true }],
  ['07-secret', 'The key shown once: masked, Reveal, Copy key, the warning, "I have saved the key"; Done waits for the tick; Discard this key', async (page) => { await createFilled(page); await page.click('[data-testid=create-submit]'); await page.waitForSelector('[data-testid=secret-dialog][open]') }, { screen: true }],
  ['08-secret-copied', 'The same after Copy key and the tick: "Copied", Done enabled', async (page) => { await createFilled(page); await page.click('[data-testid=create-submit]'); await page.waitForSelector('[data-testid=secret-dialog][open]'); await page.click('[data-testid=secret-copy]'); await page.check('[data-testid=secret-saved]') }, { screen: true, clipboard: true }],
  ['09-rotate', 'Rotate…: keep the old secret for 24 h, and until when both work', async (page) => { await settings(page); await rowMenu(page, 'collector 01'); await page.click('[data-testid=key-menu][data-open] [data-testid=key-rotate]'); await page.click('[data-overlap="24h"]') }, { screen: true }],
  ['10-rotated-secret', 'The new secret after a rotation, with when the old one stops working', async (page) => { await settings(page); await rowMenu(page, 'collector 01'); await page.click('[data-testid=key-menu][data-open] [data-testid=key-rotate]'); await page.click('[data-overlap="24h"]'); await page.click('[data-testid=rotate-submit]'); await page.waitForSelector('[data-testid=secret-dialog][open]') }, { screen: true }],
  ['11-delete', 'Delete…: the name to type, the name half typed, Delete key disabled', async (page) => { await settings(page); await rowMenu(page, 'grafana 02'); await page.click('[data-testid=key-menu][data-open] [data-testid=key-delete]'); await page.fill('[data-testid=delete-confirm]', 'grafana') }, { screen: true }],
  ['12-refused-last-admin', 'A refused write in control\'s words: disabling this tab\'s key while the other admin key was disabled elsewhere (409 last-admin-key)', async (page) => { await page.goto(`${APP}/settings`); await ready(page); await hook('disable=second%20admin'); await rowMenu(page, 'owner'); await page.click('[data-testid=key-menu][data-open] [data-testid=key-toggle]'); await page.click('[data-testid=disable-own-submit]'); await page.waitForSelector('[data-testid=disable-own-refused]') }, { screen: true, seed: 'second-admin' }],
  ['13-write-failed', 'A failed disable (the gateway answered for control, 502): the notice under the list says what was not done; the row is unchanged', async (page) => { await settings(page); await hook('fail=gateway&op=write&count=1'); await rowMenu(page, 'grafana 02'); await page.click('[data-testid=key-menu][data-open] [data-testid=key-toggle]'); await page.waitForSelector('[data-testid=keys-notice]') }],
  ['14-no-admin', 'No permission: a key without admin is told which key it is, what it can do, and what managing keys needs; nothing is asked of the key routes', async (page) => { await page.goto(`${APP}/settings`); await page.waitForSelector('[data-testid=keys-no-admin]') }, { key: READ }],
  ['15-error', 'Error: the list could not be read (502 from the gateway); Ask again', async (page) => { await hook('fail=gateway&op=list&count=1'); await page.goto(`${APP}/settings`); await page.waitForSelector('[data-testid=keys-error]') }],
  ['16-empty', 'Only this tab\'s key (a tenant right after bootstrap): one row and what to do next', settings, { seed: 'owner-only' }],
  ['17-waiting', 'Waiting over 400 ms: what is asked and for how long, measured (the mock delays its answer 3 s)', async (page) => { await hook('delay=3000'); await page.goto(`${APP}/settings`); await page.waitForSelector('[data-testid=keys-progress]'); await sleep(900) }],
]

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
    await hook('reset=1&delay=0')
    if (seed === 'owner-only') await hook('drop=read%20key')
    else if (seed === 'second-admin') {
      await fetch(`${MOCK}/api/v1/control/keys`, { method: 'POST', headers: { authorization: `Bearer ${OWNER}`, 'content-type': 'application/json' }, body: JSON.stringify({ name: 'second admin', scopes: ['admin'] }) })
      await hook('seed=3')
    } else await hook('seed=8')
  }
  const shoot = async (name, what, go, opts, theme, width, base) => {
    await prepare(opts.seed)
    const layout = width === 400 ? { viewport: { width: 400, height: 800 }, hasTouch: true, isMobile: true } : { viewport: { width: 1440, height: 900 } }
    const ctx = await lib.contextWithKey(browser, opts.key || OWNER, { ...layout, colorScheme: theme })
    if (opts.clipboard) await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: base })
    const page = await ctx.newPage()
    try {
      await go(page, base)
      await page.evaluate(() => document.fonts.ready)
      if (!opts.screen) {
        const height = Math.max(layout.viewport.height, await page.evaluate(() => document.documentElement.scrollHeight))
        await page.setViewportSize({ width, height })
      }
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
