// What the web app's suite needs besides lib/viz.mjs: one Chromium, tabs that sign in the way a
// person does, and the checks every view gets. Playwright is no dependency of this package (the
// harness runs without a browser): where it is missing the suite is skipped, and says so. Nothing
// here prints a key, and no trace, video or image is written.
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { redact, target } from './viz.mjs'

const require = createRequire(import.meta.url)
const playwright = (() => {
  try {
    return require('playwright')
  } catch {
    return null
  }
})()
/** Why the browser tests cannot run here; false when they can. For `{ skip: noBrowser }`. */
export const noBrowser = playwright ? false : 'needs Playwright with its Chromium (NODE_PATH names where it is installed)'

const AXE = fileURLToPath(new URL('../../app/node_modules/axe-core/axe.min.js', import.meta.url))
/** Why the accessibility tests cannot run here; false when they can. */
export const noAxe = noBrowser || (existsSync(AXE) ? false : 'needs axe-core: npm ci in app/')

let browser // a promise: tests that run at the same time share one
export async function closeBrowser() {
  await (await browser)?.close()
  browser = undefined
}

/**
 * A tab in a browser profile of its own, in UTC, 1440 by 900 px unless told otherwise. It keeps what
 * went wrong in it: errors the page threw, and what its Content Security Policy refused.
 */
export async function tab({ width = 1440, height = 900, dark = false, touch = false, scale = 1, reduced = false } = {}) {
  browser ??= playwright.chromium.launch()
  const context = await (await browser).newContext({
    baseURL: target().url,
    viewport: { width, height },
    deviceScaleFactor: scale,
    colorScheme: dark ? 'dark' : 'light',
    reducedMotion: reduced ? 'reduce' : 'no-preference',
    hasTouch: touch,
    isMobile: touch,
    timezoneId: 'UTC',
    locale: 'en-GB',
    permissions: ['clipboard-read', 'clipboard-write'],
  })
  context.setDefaultTimeout(15_000)
  const page = await context.newPage()
  const threw = []
  page.on('pageerror', (e) => threw.push(redact(e.message).slice(0, 300)))
  await page.addInitScript(() => {
    window.__refused = []
    document.addEventListener('securitypolicyviolation', (e) => window.__refused.push(`${e.violatedDirective} ${e.blockedURI}`))
  })
  return { context, page, threw }
}

/** Runs `fn(page, context)` in a new tab and closes it; the page must have thrown nothing and had nothing refused by its policy. */
export async function inTab(options, fn) {
  const { context, page, threw } = await tab(options)
  try {
    const out = await fn(page, context)
    assert.deepEqual(threw, [], 'errors the page threw')
    assert.deepEqual(await page.evaluate(() => window.__refused ?? []), [], 'refused by the Content Security Policy')
    return out
  } catch (e) {
    // Playwright's messages quote what was typed: a key pasted into the form must not reach the log.
    e.message = redact(e.message)
    if (e.stack) e.stack = redact(e.stack)
    throw e
  } finally {
    await context.close()
  }
}

/** Opens `path` in a tab without a key, pastes `key` into the form that stands there, and waits for the tenant's name. */
export async function signIn(page, key, path = '/explore') {
  await page.goto(path)
  await page.getByTestId('sign-in-key').fill(key)
  await page.getByTestId('sign-in-submit').click()
  await page.getByTestId('tenant').waitFor()
}

/** The words of the element with this test id, on one line; null when it is not on the page. */
export const words = (page, id) => page.evaluate((i) => document.querySelector(`[data-testid="${i}"]`)?.innerText.replace(/\s+/g, ' ').trim() ?? null, id)
/** The path and query the tab is at. */
export const at = (page) => page.evaluate(() => location.pathname + location.search)
/** The parameters of the tab's address. */
export const params = (page) => Object.fromEntries(new URL(page.url()).searchParams)

/** Waits until Explore has the answer to what it last asked. */
export async function answered(page) {
  await page.waitForFunction(() => {
    const r = document.querySelector('[data-testid=result]')
    return r && r.getAttribute('aria-busy') !== 'true' && !document.querySelector('[data-testid=progress]') && document.querySelector('[data-testid=result-meta], [data-testid=result] [role=alert], [data-testid=result] .vz-empty')
  })
}
/** Waits until every panel of the dashboard has been answered or refused. */
export const panelsAnswered = (page) => page.waitForFunction(() => /answered/.test(document.querySelector('[data-testid=load-summary]')?.innerText ?? '') && !/so far/.test(document.querySelector('[data-testid=load-summary]').innerText))

/** Replaces the query in the editor, as a person who types it (no suggestion is taken). */
export async function typeQuery(page, query) {
  await page.locator('.cm-content').click()
  await page.keyboard.press('ControlOrMeta+A')
  await page.keyboard.press('Delete')
  await page.keyboard.insertText(query)
  await page.keyboard.press('Escape')
}

/** An answer in the API's error shape, for `page.route`. */
export const refusal = (status, errorType, error, headers = {}) => (route) =>
  route.fulfill({ status, headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify({ status: 'error', errorType, error }) })

/** What axe finds against WCAG 2.2 A and AA, as `rule: element`. */
export async function axe(page) {
  await page.evaluate(readFileSync(AXE, 'utf8'))
  return page.evaluate(async () => {
    const r = await window.axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] } })
    return r.violations.flatMap((v) => v.nodes.slice(0, 3).map((n) => `${v.id}: ${n.target.join(' ')}`))
  })
}
/** How far the page scrolls sideways, in px: 0 when nothing runs past the window's edge. */
export const sideways = (page) => page.evaluate(() => Math.max(0, document.documentElement.scrollWidth - document.documentElement.clientWidth))
