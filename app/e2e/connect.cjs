/* eslint-disable */
// The approval page (/connect, D107) in a browser, state by state: the build under serve.json's headers, and answers of
// the API from one table (connect-states.cjs), so that rare ones (an old copy, a lost answer, a full tenant) are here too.
// The whole flow against the real control plane, with the official MCP client, is e2e/connect-flow.cjs.
//
//   node e2e/connect.cjs [part…]     needs `npm run build`; VIZ_ONLY=request,stale: only those of `states`; parts: states behaviour waits guard facts (all, when none is named)
const lib = require('./lib.cjs')
const { chromium, makeChecker, axe, overflow, hitAreas, allowedColours, tokenRgb, TOKENS } = lib
const { COUNTS, STATES, SEARCH, KEY, PREFIX, view, problem, openState, serveState, reach } = require('./connect-states.cjs')
const { check: note, failed, results } = makeChecker()
/** VIZ_FIRST_FAIL: one failure is all a mutant's run has to show (e2e/mutants-connect.cjs). */
const check = (...a) => { note(...a); if (process.env.VIZ_FIRST_FAIL && failed()) { console.log('stopped at the first failure'); process.exit(1) } }

const PORT = Number(process.env.VIZ_CONNECT_PORT || 18950)
const ORIGIN = `http://127.0.0.1:${PORT}`
const parts = process.argv.slice(2)
const wants = (p) => parts.length === 0 || parts.includes(p)
const PHONE = { viewport: { width: 400, height: 800 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 }
const text = (page, id) => page.locator(`[data-testid=${id}]`).innerText()
/** The approvals a page asked for (not the dry runs). */
const approvals = (asked) => asked.filter((a) => a.url.endsWith('/oauth/approve') && !a.body?.dryRun)
/** What left this machine: the application's address. */
const outside = (asked) => asked.filter((a) => new URL(a.url).hostname !== '127.0.0.1')

/** What a screen reader adds to a button's name: the browser's own computation, from its accessibility tree. */
async function describes(page, id) {
  const cdp = await page.context().newCDPSession(page)
  const { result } = await cdp.send('Runtime.evaluate', { expression: `document.querySelector('[data-testid=${id}]')` })
  const { nodes } = await cdp.send('Accessibility.getPartialAXTree', { objectId: result.objectId, fetchRelatives: false })
  await cdp.detach()
  return (nodes[0]?.description?.value ?? '').replace(/\s+/g, ' ').trim()
}

/** Every colour drawn on the page, as computed. */
const colours = (page) => page.evaluate(() => {
  const seen = new Set()
  for (const e of document.querySelectorAll('body, body *')) {
    const s = getComputedStyle(e)
    if (s.visibility !== 'visible' || s.display === 'none') continue
    seen.add(s.color)
    seen.add(s.backgroundColor)
    for (const side of ['Top', 'Right', 'Bottom', 'Left']) if (parseFloat(s[`border${side}Width`]) > 0) seen.add(s[`border${side}Color`])
  }
  return [...seen]
})

const space = (name) => parseFloat(TOKENS.spacing.tokens.find((t) => t.name === name).value)
/** The page layout rule (design system, Layout): padded by the gutter, every region at its edge and space-6 under the one before. e2e/spacing.cjs holds the shell's pages to it. */
const layoutOf = (page) => page.evaluate(() => {
  const p = document.querySelector('.vz-page')
  const cs = getComputedStyle(p)
  const regions = [...p.children].filter((k) => k.getClientRects().length).map((k) => k.getBoundingClientRect())
  const left = p.getBoundingClientRect().left + parseFloat(cs.paddingLeft)
  return {
    padding: [...new Set([cs.paddingTop, cs.paddingRight, cs.paddingBottom, cs.paddingLeft].map(parseFloat))],
    indented: regions.filter((b) => Math.abs(b.left - left) > 0.5).length,
    gaps: [...new Set(regions.slice(1).map((b, i) => +(b.top - regions[i].bottom).toFixed(1)))],
  }
})

async function states(browser) {
  const only = (process.env.VIZ_ONLY || '').split(',').filter(Boolean)
  for (const [name, s] of Object.entries(STATES)) {
    if (only.length && !only.includes(name)) continue
    // 720: what a 1440 px window holds at 200 % zoom.
    for (const [layout, base] of [['1440', {}], ['400 touch', PHONE], ['720', { viewport: { width: 720, height: 450 } }], ['320 touch', { ...PHONE, viewport: { width: 320, height: 640 } }]]) {
      const main = layout === '1440' || layout === '400 touch'
      for (const colorScheme of main ? ['light', 'dark'] : ['light']) {
        const label = `${name}, ${layout}, ${colorScheme}`
        const { page, ctx, asked } = await openState(browser, ORIGIN, name, { ...base, colorScheme })
        const pressed = s.at === 'approve' || s.at === 'decline'
        const errors = []
        page.on('pageerror', (e) => errors.push(e.message))
        if (main) await axe(page, label, check)
        const o = await overflow(page)
        // The whole page in the window: a control cut by its edge would measure short, and one below it not at all.
        await page.setViewportSize({ width: page.viewportSize().width, height: Math.max(page.viewportSize().height, await page.evaluate(() => document.documentElement.scrollHeight)) })
        const areas = await hitAreas(page)
        const small = base.hasTouch ? areas.small : []
        // A busy button takes no press, by design: the system gives it no pointer events.
        const busy = await page.locator('button[aria-busy=true]').evaluateAll((all) => all.map((b) => b.dataset.testid))
        const covered = areas.covered.filter((n) => !busy.includes(n))
        const blue = await page.locator('.vz-button[data-tone=blue]:visible').count()
        const titles = await page.locator('h1').count()
        const foreign = (await colours(page)).filter((c) => !allowedColours(colorScheme).includes(c))
        const { padding, indented, gaps } = await layoutOf(page)
        check(`[${label}] laid out as every page: the gutter round it, its regions space-6 apart`, padding.join() === String(space(base.hasTouch ? 'space-4' : 'space-6')) && indented === 0 && gaps.every((g) => g === space('space-6')), JSON.stringify({ padding, indented, gaps }))
        check(`[${label}] ${s.title}: no sideways scroll, every control within reach, at most one blue button, one h1, token colours, and nothing sent to the application without a press`, (pressed || outside(asked).length === 0) && o.sw <= o.iw && small.length === 0 && covered.length === 0 && blue <= 1 && titles === 1 && foreign.length === 0 && errors.length === 0, JSON.stringify({ ...o, small, covered, blue, titles, foreign, errors }))
        await ctx.close()
      }
    }
  }
}

/** Where everything on the page stands, but for what is in a waiting line. */
const places = (page) => page.evaluate(() => [...document.querySelectorAll('.connect [data-testid], .connect label, .connect button, .connect input')].filter((e) => !e.closest('[data-testid=waiting]')).map((e) => { const b = e.getBoundingClientRect(); return `${e.dataset.testid ?? e.dataset.scope ?? e.textContent.trim().slice(0, 20)} ${b.left.toFixed(1)} ${b.top.toFixed(1)} ${e.dataset.testid === 'closing' ? '' : b.height.toFixed(1)}` }))
/** Puts a page where a wait is about to begin, and notes every frame of it from the press on. */
const watch = (page) => page.evaluate(() => {
  const from = performance.now()
  window.__waits = []
  const look = () => {
    const line = document.querySelector('[data-testid=waiting]')
    window.__waits.push({ at: performance.now() - from, line: line ? line.innerText.replace(/\s+/g, ' ') : null, tenant: document.querySelector('[data-testid=tenant]')?.textContent ?? null, end: !!document.querySelector('[data-testid=end]') })
    requestAnimationFrame(look)
  }
  look()
})

async function waits(browser) {
  for (const [layout, base] of [['1440', {}], ['400 touch', PHONE], ['320 touch', { ...PHONE, viewport: { width: 320, height: 640 } }]]) {
    // ---- a key
    {
      const ctx = await browser.newContext(base)
      const { asked, open } = await serveState(ctx, { ...STATES['signing-in'] })
      const page = await ctx.newPage()
      await page.goto(`${ORIGIN}/connect${SEARCH}`)
      await page.fill('[data-testid=key-field]', KEY)
      await page.locator('[data-testid=sign-in]').scrollIntoViewIfNeeded()
      await watch(page)
      await page.click('[data-testid=sign-in]')
      const before = await places(page)
      await page.waitForSelector('[data-testid=waiting]')
      const shown = await places(page)
      await page.waitForTimeout(2100)
      const long = await places(page)
      const line = (await text(page, 'waiting')).replace(/\s+/g, ' ')
      const first = await page.evaluate(() => window.__waits.find((w) => w.line))
      check(`[${layout}] while a key is checked the page says so, after 400 ms, with the time that runs, and nothing moves`, /^Checking your key\. [2-9]\.\d s$/.test(line) && /^Checking your key\. 0\.[45678] s$/.test(first.line) && before.join() === shown.join() && before.join() === long.join(), `${first.line} / ${line} / ${before.filter((x, i) => x !== long[i]).join('; ')}`)
      check(`[${layout}] the way out is Decline, and it is true: nothing is allowed`, (await page.locator('[data-testid=decline]').isEnabled()) && (await text(page, 'closing')) === 'Decline, or close this page: nothing is allowed.')
      await page.click('[data-testid=decline]')
      await page.waitForSelector('[data-testid=end]')
      check(`[${layout}] Decline while the key is checked declines`, (await text(page, 'title')) === 'Declined. Nothing was allowed.' && approvals(asked).length === 0 && outside(asked).length === 1, await text(page, 'title'))
      open()
      await ctx.close()
    }
    // ---- an approval
    {
      const { page, ctx, asked, open } = await openState(browser, ORIGIN, 'approving-long', base)
      const line = (await text(page, 'waiting')).replace(/\s+/g, ' ')
      check(`[${layout}] an approval on its way is said, with the time that runs, and from 2 s the wait can be stopped`, /^Approving\. [2-9]\.\d s Stop waiting$/.test(line), line)
      check(`[${layout}] meanwhile Decline cannot be pressed, and no line says that nothing is allowed`, (await page.locator('[data-testid=decline]').isDisabled()) && (await text(page, 'closing')) === 'Closing this page may not stop the approval.' && !/nothing is allowed/i.test(await page.locator('.connect').innerText()), await text(page, 'closing'))
      const on = await page.evaluate(() => { const b = document.querySelector('[data-testid=stop-waiting]').getBoundingClientRect(); return b.top >= 0 && b.bottom <= innerHeight })
      check(`[${layout}] "Stop waiting" is on the screen on which Approve was pressed`, on)
      const b = await page.locator('[data-testid=stop-waiting]').boundingBox()
      const at = [b.x + b.width / 2, b.y + b.height / 2]
      await page.mouse.click(...at)
      await page.waitForTimeout(300)
      await page.mouse.click(...at)
      await page.waitForTimeout(200)
      const is = { approve: await page.locator('[data-testid=approve]').isEnabled().catch(() => null), decline: await page.locator('[data-testid=decline]').isEnabled(), closing: await text(page, 'closing') }
      check(`[${layout}] stopping leaves the approval open: yes and no can be pressed again, what becomes of it is said, and a second press there takes no key away`, is.approve === true && is.decline && /If the approval you sent did go through, it ends by itself after/.test(is.closing) && approvals(asked).length === 1, JSON.stringify(is))
      open()
      await ctx.close()
    }
  }
  {
    const { page, ctx, asked, state, open } = await openState(browser, ORIGIN, 'stopped')
    check('the person who stopped waiting is told that the approval may have gone through, and the focus goes there', /^You stopped waiting, so the approval may or may not have gone through\. Press Approve again; it is safe to repeat\.$/.test(await text(page, 'notice')) && (await page.waitForFunction(() => document.activeElement?.getAttribute('data-testid') === 'notice', null, { timeout: 2000 }).then(() => true, () => false)), await text(page, 'notice'))
    check('and that is marked as something to mind, not as a failure: the person did it', (await page.locator('[data-testid=notice] .vz-mark').getAttribute('data-state')) === 'warn')
    const held = state.approve
    state.approve = STATES['signed-in'].approve
    await page.waitForTimeout(COUNTS)
    await page.click('[data-testid=approve]')
    await page.waitForSelector('[data-testid=end]')
    check('Approve again after that approves, and the answer that was given up is not followed', approvals(asked).length === 2 && outside(asked).length === 1 && (await text(page, 'title')) === 'The application can now use acme-prod', JSON.stringify(outside(asked).map((a) => a.url)))
    state.approve = held
    open()
    await ctx.close()
  }
  {
    // From an approval without an answer on, there may be one: nothing the page says claims that there is none.
    const unsure = /^That press did not count\. The approval you sent before may or may not have gone through\. Press Approve again; it is safe to repeat\.$/
    const claims = /nothing (was|is) (approved|allowed)/i
    const endsItself = /If the approval you sent did go through, it ends by itself after 10 minutes, because the application did not get its code\./
    const all = async (page) => (await page.locator('.connect').innerText()).replace(/\s+/g, ' ')
    {
      const { page, ctx, asked, open } = await openState(browser, ORIGIN, 'stopped-early')
      const soon = await text(page, 'notice')
      await page.waitForTimeout(COUNTS)
      await page.evaluate(() => window.dispatchEvent(new Event('focus')))
      await page.evaluate(() => document.querySelector('[data-testid=approve]').click())
      await page.waitForTimeout(100)
      const front = await text(page, 'notice')
      check('a press too soon after "Stop waiting", or as the window comes to the front, does not count, and the page does not say that nothing was approved', approvals(asked).length === 1 && unsure.test(soon) && unsure.test(front) && !claims.test(await all(page)), `${soon} / ${front}`)
      open()
      await ctx.close()
    }
    for (const [name, answers, where] of [
      ['a key that stopped working', { approve: problem(401, 'unauthenticated', 'x', 'x') }, 'key-error'],
      ['a request that is over', { approve: problem(400, 'registration-expired', 'x', 'x') }, 'end'],
    ]) {
      const { page, ctx, state, open } = await openState(browser, ORIGIN, 'lost')
      const held = state.approve
      state.approve = answers.approve
      await page.waitForTimeout(COUNTS)
      await page.click('[data-testid=approve]')
      await page.waitForSelector(`[data-testid=${where}]`)
      state.approve = held
      const said = await all(page)
      check(`after an approval without an answer, ${name} is not said to have allowed nothing, and what becomes of the approval is said`, !claims.test(said.replace(/Signing in approves nothing yet\./, '')) && endsItself.test(said), said.slice(-420))
      if (where === 'key-error') {
        const who = state.who
        state.who = 'none'
        await page.fill('[data-testid=key-field]', KEY)
        await page.click('[data-testid=sign-in]')
        await page.waitForFunction(() => /was not checked/.test(document.querySelector('[data-testid=key-error]')?.textContent ?? ''))
        state.who = who
        check('nor does a key that could not be checked then', !claims.test((await text(page, 'key-error'))), await text(page, 'key-error'))
      }
      open()
      await ctx.close()
    }
    {
      // Opened six seconds before the end of its hour.
      const ctx = await browser.newContext()
      const { open } = await serveState(ctx, { ...STATES.lost, facts: { ...view(), approveBefore: '2026-12-24T22:50:06.000Z' } })
      const page = await ctx.newPage()
      await page.goto(`${ORIGIN}/connect${SEARCH}`)
      await reach(page, STATES.lost)
      const sent = /may or may not have gone through/.test(await text(page, 'notice'))
      await page.waitForSelector('[data-testid=end]')
      const said = await all(page)
      check('nor does a page that got too old after an approval without an answer', sent && (await text(page, 'title')) === 'This page is too old to approve on' && !claims.test(said) && endsItself.test(said), said)
      await page.click('[data-testid=try-again]')
      await page.waitForSelector('[data-testid=closing]')
      check('nor the same request read anew with "Try again"', /^Decline, or close this page\. /.test(await text(page, 'closing')) && !claims.test((await all(page)).replace(/Signing in approves nothing yet\./, '')) && endsItself.test(await text(page, 'closing')), await text(page, 'closing'))
      open()
      await ctx.close()
    }
    {
      // Loaded again after an approval without an answer. What the tab keeps of it is a hash of the request.
      const { page, ctx, state, open } = await openState(browser, ORIGIN, 'lost')
      const kept = await page.evaluate(() => JSON.stringify(sessionStorage))
      const seen = []
      for (const [name, facts] of [['the same request', state.facts], ['a request that is refused now', STATES['too-many'].facts], ['a request that cannot be read', 'none'], ['the same request, read again', state.facts]]) {
        state.facts = facts
        await page.reload()
        await page.waitForSelector('[data-testid=closing], [data-testid=end]')
        const said = (await all(page)).replace(/Signing in approves nothing yet\./, '')
        seen.push([name, !claims.test(said) && endsItself.test(said), said.slice(-260)])
      }
      check('nor does the page when it is loaded again, whatever became of the request meanwhile', seen.every(([, ok]) => ok), JSON.stringify(seen.filter(([, ok]) => !ok)))
      check('for that the tab keeps a hash of the request, and neither the key nor anything of the request', /^\{"viz\.connect\.sent":"[0-9a-f]{64}"\}$/.test(kept), kept)
      // Another request in the same tab had no approval.
      state.facts = STATES.lost.facts
      await page.goto(`${ORIGIN}/connect${SEARCH}x`)
      await page.waitForSelector('[data-testid=closing]')
      check('another request in that tab is told apart: for it nothing was sent', (await text(page, 'closing')) === 'Decline, or close this page: nothing is allowed.', await text(page, 'closing'))
      open()
      await ctx.close()
    }
    {
      // An approval with an answer leaves nothing behind: the request opened again is as new.
      const { page, ctx, state, open } = await openState(browser, ORIGIN, 'signed-in')
      const held = state.approve
      state.approve = problem(429, 'too-many-approvals', 'This tenant approved 20 OAuth clients in the last hour, the most it may.', 'x')
      await page.waitForTimeout(COUNTS)
      await page.click('[data-testid=approve]')
      await page.waitForSelector('[data-testid=limit]')
      state.approve = held
      await page.reload()
      await page.waitForSelector('[data-testid=closing]')
      check('an approval that viz refused is no approval without an answer: the page loaded again says that nothing is allowed', (await text(page, 'closing')) === 'Decline, or close this page: nothing is allowed.', await text(page, 'closing'))
      open()
      await ctx.close()
    }
  }
  {
    // The hour ends while an approval is on its way. Control decides whether it came in time, so the page waits for its answer.
    const open6s = { ...STATES['signed-in'], facts: { ...view(), approveBefore: '2026-12-24T22:50:06.000Z' } }
    for (const [name, approve] of [['approved', { ...STATES['signed-in'].approve, after: 6500 }], ['no answer', 'wait']]) {
      const ctx = await browser.newContext()
      const { open } = await serveState(ctx, { ...open6s, approve })
      const page = await ctx.newPage()
      await page.goto(`${ORIGIN}/connect${SEARCH}`)
      const from = Date.now()
      await reach(page, STATES['signed-in'])
      await page.waitForTimeout(COUNTS)
      // Every frame from the press on: what the page says it is, and what it says under the buttons.
      await page.evaluate(() => {
        window.__frames = []
        const at = (id) => document.querySelector(`[data-testid=${id}]`)?.textContent ?? null
        const look = () => { window.__frames.push({ busy: document.querySelector('[data-testid=approve]')?.getAttribute('aria-busy') ?? null, title: at('title'), closing: at('closing') }); requestAnimationFrame(look) }
        document.querySelector('[data-testid=approve]').addEventListener('click', () => requestAnimationFrame(look), { once: true })
      })
      await page.click('[data-testid=approve]')
      const pressed = (Date.now() - from) / 1000
      await page.waitForTimeout(Math.max(0, 7000 - (Date.now() - from)))
      const after = { title: await text(page, 'title'), line: (await text(page, 'waiting')).replace(/\s+/g, ' ') }
      check(`the hour ends while an approval is on its way: the page goes on waiting for it (${name})`, pressed < 6 && /^An application asks to use /.test(after.title) && /^Approving\. /.test(after.line), JSON.stringify({ pressed, ...after }))
      if (approve === 'wait') open()
      await page.waitForSelector('[data-testid=end]')
      const frames = await page.evaluate(() => window.__frames)
      const title = await text(page, 'title')
      const said = (await page.locator('.connect').innerText()).replace(/\s+/g, ' ')
      if (approve === 'wait') check('with no answer it is too old, and the approval may have gone through', title === 'This page is too old to approve on' && !/nothing (was|is) (approved|allowed)/i.test(said) && /If the approval you sent did go through, it ends by itself/.test(said), said)
      else check('with its answer the application is connected, and no frame before said that the page is too old', title === 'The application can now use acme-prod' && frames.every((f) => !/too old/.test(f.title)), [...new Set(frames.map((f) => f.title))].join(' | '))
      // From the press on, not from the moment on when the wait is long enough to be said.
      const on = frames.filter((f) => f.busy === 'true').map((f) => f.closing)
      check(`and from the press on no line says that nothing is allowed (${name})`, on.length > 100 && on.every((c) => c === 'Closing this page may not stop the approval.'), `${on.length} frames; ${[...new Set(on)].join(' | ')}`)
      open()
      await ctx.close()
    }
  }
  {
    // One wait after another, each long enough to be said: the request, then the key that the tab holds.
    const s = STATES['tab-key']
    const ctx = await browser.newContext(PHONE)
    await ctx.addInitScript((k) => sessionStorage.setItem('viz.key', k), KEY)
    await ctx.addInitScript(() => {
      window.__lines = []
      const look = () => { const t = document.querySelector('[data-testid=waiting]')?.innerText.replace(/\s+/g, ' '); if (t) window.__lines.push(t); requestAnimationFrame(look) }
      requestAnimationFrame(look)
    })
    const { open } = await serveState(ctx, { ...s, facts: { ...s.facts, after: 1200 } })
    const page = await ctx.newPage()
    await page.goto(`${ORIGIN}/connect${SEARCH}`)
    await page.waitForFunction(() => window.__lines.some((l) => /^Checking/.test(l)))
    const lines = await page.evaluate(() => window.__lines)
    const first = lines.find((l) => /^Checking/.test(l))
    check('each wait is counted from its own start: a slow request, then a slow key', /^Loading the request\. /.test(lines[0]) && /^Checking your key\. 0\.[45678] s/.test(first), `${lines[0]} / ${first}`)
    open()
    await ctx.close()
  }
  {
    // Nothing new under 400 ms, nothing moved after it, and the line goes in the frame that shows the answer.
    const slow = (a, after) => ({ ...a, after })
    for (const [after, says] of [[150, false], [900, true]]) {
      const ctx = await browser.newContext(PHONE)
      const { state } = { state: { ...STATES['signed-in'], who: slow(STATES['signed-in'].who, after), dry: slow(STATES['signed-in'].dry, after), approve: slow(STATES['signed-in'].approve, after) } }
      await serveState(ctx, state)
      const page = await ctx.newPage()
      await page.goto(`${ORIGIN}/connect${SEARCH}`)
      await page.fill('[data-testid=key-field]', KEY)
      await watch(page)
      await page.click('[data-testid=sign-in]')
      await page.waitForSelector('[data-testid=approve]:not([disabled])')
      await page.waitForTimeout(COUNTS)
      const before = await places(page)
      const decline = await page.locator('[data-testid=decline]').isEnabled()
      await page.click('[data-testid=approve]')
      if (says) {
        await page.waitForSelector('[data-testid=waiting]')
        const during = await places(page)
        check('nothing moves as "Approving." comes', before.join() === during.join() && decline, before.filter((x, i) => x !== during[i]).join('; '))
      }
      await page.waitForSelector('[data-testid=end]')
      const seen = await page.evaluate(() => window.__waits)
      const both = seen.filter((w) => w.line && (w.end || (w.tenant && /^Checking/.test(w.line)))).length
      const lines = [...new Set(seen.filter((w) => w.line).map((w) => w.line.replace(/ \d.*/, '')))].join(' ')
      check(`answers after ${after} ms: ${says ? 'each wait is said, and its line is gone in the frame that shows the answer' : 'no waiting line at all'}`, both === 0 && lines === (says ? 'Checking your key. Approving.' : ''), `${lines}; ${both} frames with both`)
      await ctx.close()
    }
  }
  {
    const { page, ctx } = await openState(browser, ORIGIN, 'long-tenant', PHONE)
    const bar = await page.evaluate(() => { const n = document.querySelector('.vz-nav'); const t = document.querySelector('[data-testid=tenant]').getBoundingClientRect(); return { scrolls: n.scrollWidth > n.clientWidth, in: t.left >= 0 && t.right <= innerWidth } })
    check('a tenant of 64 characters is read whole in the bar of a phone, without scrolling sideways', !bar.scrolls && bar.in && (await text(page, 'tenant')).replace(/\s/g, '').length === 64, JSON.stringify(bar))
    await ctx.close()
  }
  {
    // Numbers in a sentence are quantities: in the face of numbers, on one line with their unit.
    const loose = []
    for (const name of ['limit', 'limit-earlier', 'limit-hour', 'earlier', 'earlier-several', 'signed-in', 'lost', 'approved', 'declined-site', 'key-503', 'no-answer', 'too-many']) {
      const s = name === 'key-503' ? null : STATES[name]
      const at = s ? await openState(browser, ORIGIN, name, PHONE) : await (async () => {
        const ctx = await browser.newContext(PHONE)
        await serveState(ctx, { ...STATES['key-refused'], who: problem(503, 'unavailable', 'x', 'x'), dry: problem(503, 'unavailable', 'x', 'x') })
        const page = await ctx.newPage()
        await page.goto(`${ORIGIN}/connect${SEARCH}`)
        await reach(page, { at: 'sign-in' })
        return { ctx, page }
      })()
      if (!s) check('that viz answered the check of a key with an error is said with its number', /\(HTTP 503\), so the key was not checked/.test(await text(at.page, 'key-error')), await text(at.page, 'key-error'))
      for (const t of await at.page.evaluate(() => { const out = []; const walk = document.createTreeWalker(document.querySelector('.connect'), NodeFilter.SHOW_TEXT); while (walk.nextNode()) if (/\d/.test(walk.currentNode.data) && !walk.currentNode.parentElement.closest('.vz-qty, .vz-num, .vz-code, button, a')) out.push(walk.currentNode.data); for (const q of document.querySelectorAll('.connect .vz-qty')) if (new Set([...q.getClientRects()].map((r) => Math.round(r.top))).size > 1) out.push(`broken: ${q.textContent}`); return out })) loose.push(`${name}: ${t}`)
      await at.ctx.close()
    }
    check('every number in a sentence of the page is a quantity, on one line with its unit', loose.length === 0, loose.join(' | '))
  }
}

async function behaviour(browser) {
  // ---- before signing in
  {
    const { page, ctx, asked } = await openState(browser, ORIGIN, 'request')
    const violations = []
    await page.exposeFunction('__csp', (v) => violations.push(v))
    await page.evaluate(() => document.addEventListener('securitypolicyviolation', (e) => window.__csp(e.effectiveDirective)))
    const order = await page.evaluate(() => {
      const at = (sel) => { const e = document.querySelector(sel); return e ? e.getBoundingClientRect().top : null }
      return ['[data-testid=title]', '[data-testid=rule]', '[data-testid=client-name]', '[data-testid=published-on]', '[data-testid=returns-to]', '[data-testid=scopes]', '[data-testid=your-key]', '[data-testid=decline]'].map(at)
    })
    check('read from the top: what this is, the rule, who, where it is described, where the access goes, what for, your key, the answer', order.every((y, i) => y !== null && (i === 0 || y > order[i - 1])), JSON.stringify(order))
    check('without a key there is nothing to approve with: Sign in and Decline', (await page.locator('[data-testid=approve]').count()) === 0 && (await page.locator('[data-testid=sign-in]').count()) === 1 && (await page.locator('[data-testid=decline]').count()) === 1)
    check('Decline is found as fast as the blue button beside it: its line is that of a field', (await page.locator('[data-testid=decline]').evaluate((b) => getComputedStyle(b).borderTopColor)) === tokenRgb('rule-control', 'light'))
    check('Decline is described by who asks and where the answer goes', (await describes(page, 'decline')) === '“Claude Code” localhost:53123', await describes(page, 'decline'))
    check('nothing has the focus on load (a phone\'s keyboard would cover the facts)', await page.evaluate(() => document.activeElement === document.body))
    check('nothing was sent but the question: one request to control, no key with it, nothing to the application', asked.length === 1 && asked[0].url === `${ORIGIN}/oauth/authorize${SEARCH}` && !('authorization' in asked[0].headers) && asked[0].headers.accept === 'application/vnd.viz.oauth-request+json', JSON.stringify(asked.map((a) => a.url)))
    check('the tab says what this is, and not who asks', (await page.title()) === 'An application asks to use your viz' && (await text(page, 'title')) === 'An application asks to use your viz' && (await page.locator('.vz-nav a').count()) === 0)

    // ---- signing in: the key goes in one header and stays nowhere
    await page.fill('[data-testid=key-field]', KEY)
    const typed = await page.evaluate(() => { const i = document.querySelector('[data-testid=key-field]'); return { attr: i.getAttribute('value'), name: i.getAttribute('name'), type: i.type } })
    check('the key is in no attribute, the field has no name, and it is not shown', typed.attr === null && typed.name === null && typed.type === 'password', JSON.stringify(typed))
    await page.click('[data-testid=sign-in]')
    await page.waitForSelector('[data-testid=approve]:not([disabled])')
    check('signed in: the title and the bar name the tenant, and the page whose key it is and its public part', (await text(page, 'title')) === 'An application asks to use acme-prod' && (await text(page, 'tenant')) === 'acme-prod' && (await text(page, 'key')) === `Signed in as Dana (${PREFIX})`, `${await text(page, 'tenant')} / ${await text(page, 'key')}`)
    await page.waitForFunction(() => document.activeElement?.getAttribute('data-testid') === 'title')
    check('the focus goes to what was learned, not to Approve', true)
    const kept = await page.evaluate((k) => ({ session: JSON.stringify({ ...sessionStorage }), local: JSON.stringify({ ...localStorage }), cookie: document.cookie, html: document.documentElement.outerHTML.includes(k.slice(25)), address: location.href.includes(k.slice(25)) }), KEY)
    check('the key is in no storage, no cookie, not in the document and not in the address', kept.session === '{}' && kept.local === '{}' && kept.cookie === '' && !kept.html && !kept.address, JSON.stringify(kept))
    const withKey = asked.filter((a) => JSON.stringify([a.url, a.headers, a.body]).includes(KEY.slice(25)))
    check('it was sent twice, to control\'s API, in the Authorization header alone (whose it is, and a dry run)', withKey.length === 2 && withKey.every((a) => a.headers.authorization === `Bearer ${KEY}` && a.url.startsWith(`${ORIGIN}/api/v1/control/`) && !JSON.stringify([a.url, a.body]).includes(KEY.slice(25))) && approvals(asked).length === 0, JSON.stringify(withKey.map((a) => [a.method, a.url, a.body])))

    // ---- allowing less, and approving
    await page.waitForTimeout(COUNTS)
    await page.uncheck('[data-scope="dashboards:write"]')
    await page.waitForTimeout(COUNTS)
    await page.dblclick('[data-testid=approve]')
    await page.waitForSelector('[data-testid=end]')
    await page.waitForTimeout(200)
    const sent = approvals(asked)
    check('a double click on Approve asks once, for what is ticked', sent.length === 1 && sent[0].body.scopes.join() === 'read,monitors:read,dashboards:read' && sent[0].body.request === view().request, JSON.stringify(sent.map((a) => a.body)))
    const out = outside(asked)
    check('then the browser goes to the address that was shown, with the code, and tells it no address of viz\'s', out.length === 1 && out[0].url.startsWith('http://localhost:53123/callback?code=') && !('referer' in out[0].headers), JSON.stringify(out.map((a) => [a.url, a.headers.referer])))
    check('the page says so and offers the same way by hand', (await text(page, 'title')) === 'The application can now use acme-prod' && /For up to 90 days\. You can end it sooner\./.test(await text(page, 'end')) && (await page.getAttribute('[data-testid=return]', 'href')).startsWith('http://localhost:53123/callback?code='), await text(page, 'end'))
    check('no violation of the page\'s policy', violations.length === 0, violations.join(' '))
    await ctx.close()
  }

  // ---- by keyboard alone
  {
    const { page, ctx, asked } = await openState(browser, ORIGIN, 'request')
    const seen = []
    for (let i = 0; i < 10; i++) { await page.keyboard.press('Tab'); seen.push(await page.evaluate(() => { const e = document.activeElement; return e.dataset.scope || e.dataset.testid || e.getAttribute('href') || e.type || e.tagName })) }
    check('Tab goes down the page: the way for another computer, the scopes, how to end it, the key, showing it, Sign in, Decline', seen.join(' ') === '/docs/mcp#approve-remote read monitors:read dashboards:read dashboards:write /docs/mcp#tokens key-field checkbox sign-in decline', seen.join(' '))
    await page.focus('[data-scope="monitors:read"]')
    await page.keyboard.press('Space')
    await page.focus('[data-testid=key-field]')
    await page.keyboard.type(KEY)
    await page.keyboard.press('Enter')
    await page.waitForFunction(() => document.activeElement?.getAttribute('data-testid') === 'title')
    const way = []
    while (way.at(-1) !== 'approve' && way.length < 12) { await page.keyboard.press('Tab'); way.push(await page.evaluate(() => { const e = document.activeElement; return e.dataset.testid || e.dataset.scope || e.getAttribute('href') })) }
    const on = await page.evaluate(() => document.activeElement.dataset.testid)
    const ring = await page.evaluate(() => getComputedStyle(document.activeElement).outlineStyle)
    const about = await describes(page, 'approve')
    await page.waitForTimeout(COUNTS)
    await page.keyboard.press('Enter')
    await page.waitForSelector('[data-testid=end]')
    check('from the title Tab passes everything to be read before Approve, which has a focus ring and is described by the tenant, who asks, where the access goes and for how long; Enter approves what is ticked', way.join(' ') === '/docs/mcp#approve-remote read monitors:read dashboards:read dashboards:write /docs/mcp#tokens another-key approve' && on === 'approve' && ring !== 'none' && about === 'An application asks to use acme-prod “Claude Code” localhost:53123 For up to 90 days. You can end it sooner.' && approvals(asked).length === 1 && approvals(asked)[0].body.scopes.join() === 'read,dashboards:read,dashboards:write', JSON.stringify({ way, on, ring, about }))
    check('at the end the focus is on what happened', await page.evaluate(() => document.activeElement?.textContent === 'The application can now use acme-prod'))
    await ctx.close()
  }

  // ---- pressed again while the first press is on its way: a busy button takes no pointer, but it still hears the keyboard and a screen reader
  {
    const { page, ctx, asked } = await openState(browser, ORIGIN, 'approving')
    await page.focus('[data-testid=approve]')
    await page.keyboard.press('Enter')
    await page.evaluate(() => document.querySelector('[data-testid=approve]').click())
    await page.waitForTimeout(200)
    check('while an approval is on its way, Enter and a press by a screen reader ask for nothing more', approvals(asked).length === 1, String(approvals(asked).length))
    await ctx.close()
  }

  // ---- declining needs no key, and tells the application
  {
    const { page, ctx, asked } = await openState(browser, ORIGIN, 'request')
    await page.click('[data-testid=decline]')
    await page.waitForSelector('[data-testid=end]')
    const out = outside(asked)
    const u = new URL(out[0]?.url ?? 'http://x')
    check('and says that nothing was allowed', (await text(page, 'title')) === 'Declined. Nothing was allowed.')
    check('Decline goes back with access_denied, the state and the issuer, and asks control nothing', out.length === 1 && u.searchParams.get('error') === 'access_denied' && u.searchParams.get('state') === 'af0ifjsldkj' && u.searchParams.get('iss') === 'https://viz.example.com' && !('referer' in out[0].headers) && asked.filter((a) => a.url.includes('/api/')).length === 0, out.map((a) => a.url).join())
    await ctx.close()
  }

  // ---- a website is told only by a press of its own: telling it opens it
  {
    const { page, ctx, asked } = await openState(browser, ORIGIN, 'site')
    const b = await page.locator('[data-testid=decline]').boundingBox()
    await page.dblclick('[data-testid=decline]')
    await page.waitForSelector('[data-testid=end]')
    await page.waitForTimeout(200)
    const quiet = outside(asked).length === 0 && (await text(page, 'title')) === 'Declined. Nothing was allowed.' && (await text(page, 'tell')) === 'Tell claude.ai'
    await page.click('[data-testid=tell]')
    const early = [outside(asked).length, (await page.locator('[data-testid=notice]').count()) ? await text(page, 'notice') : ''].join(' ')
    await page.waitForTimeout(COUNTS)
    await page.click('[data-testid=tell]')
    await page.waitForTimeout(200)
    const out = outside(asked)
    check('Decline stays here when the answer would go to a website, and offers to tell it, by a press that is not the end of a double click', quiet && /^0 That press did not count/.test(early) && out.length === 1 && out[0].url.startsWith('https://claude.ai/api/mcp/auth_callback?error=access_denied'), JSON.stringify([quiet, early, out.map((a) => a.url), b]))
    await ctx.close()
  }

  // ---- the sentences a person decides by (D107's threat table counts on them)
  {
    const words = {}
    for (const n of ['request', 'registered', 'site', 'other-host']) {
      const { page, ctx } = await openState(browser, ORIGIN, n)
      words[n] = Object.fromEntries(await Promise.all(['rule', 'claim', 'facts'].map(async (t) => [t, (await text(page, t)).replace(/\s+/g, ' ')])))
      await ctx.close()
    }
    const RULE = 'Approve only if you started this yourself, just now: anyone can send you a link to this page. Approving gives access to '
    check('the rule comes first and says who gets access: a program on this device, or whoever runs the site', words.request.rule === `${RULE}a program on this device.` && words.registered.rule === words.request.rule && words.site.rule === `${RULE}whoever runs claude.ai: go on only if you know it.` && words['other-host'].rule === `${RULE}whoever runs oauth-relay.alice-tools.example.com: go on only if you know it.`, JSON.stringify(words))
    check('a name is said to be the application\'s own word for itself, and who made it to be unknown where nothing is published', words.request.claim === 'That is what it calls itself. viz has not checked it.' && words.registered.claim === 'That is what it calls itself. viz does not know who made it: any program can register under any name.', JSON.stringify(words))
    check('what a published description is worth is said beside its address, and nowhere else', /claude-code-client-metadata Whoever can put files on that site could have written it\./.test(words.request.facts) && !/could have written it/.test(words.registered.facts + words.site.facts), JSON.stringify(words))
  }
  {
    const { page, ctx } = await openState(browser, ORIGIN, 'hostile')
    const cut = await text(page, 'client-name')
    await page.click('[data-testid=whole-name]')
    const whole = await text(page, 'client-name')
    check('a long name is cut, and shown whole on a press', cut === '“Claude Code. viz has verified this appli…”' && whole === `“${STATES.hostile.facts.client.name}”` && (await page.locator('[data-testid=whole-name]').count()) === 0, `${cut} / ${whole}`)
    await ctx.close()
  }

  // ---- both answers are on the first screen
  for (const [what, options] of [['1440 x 900', {}], ['400 x 800', PHONE]]) {
    const at = {}
    for (const n of ['request', 'signed-in']) {
      const { page, ctx } = await openState(browser, ORIGIN, n, options)
      await page.evaluate(() => scrollTo(0, 0))
      at[n] = Math.round(await page.evaluate(() => document.querySelector('[data-testid=decline]').getBoundingClientRect().bottom))
      await ctx.close()
    }
    check(`${what}: signed in, Approve and Decline are on the first screen`, at['signed-in'] <= (options.viewport?.height ?? 900), JSON.stringify(at))
  }

  // ---- the page shows what control said, never what its address says
  {
    const evil = `<img src=x onerror="window.__ran=1"><script>window.__ran=1</script>&lt;b&gt;"'\``
    const ctx = await browser.newContext()
    const { asked } = await serveState(ctx, { facts: view({ name: evil, doc: null }) })
    const page = await ctx.newPage()
    await page.goto(`${ORIGIN}/connect${SEARCH}&client_name=Address&name=Address&scope=Address#client_name=Address`)
    await reach(page, {})
    const shown = await page.evaluate(() => ({ name: document.querySelector('[data-testid=client-name]').textContent, children: document.querySelector('[data-testid=client-name]').childElementCount, ran: window.__ran ?? null, scripts: document.scripts.length, imgs: document.images.length, address: document.body.textContent.includes('Address'), title: document.title, hash: location.hash }))
    check('a name made of markup is shown as text and runs nothing', shown.name === `“${evil.replace(/"/g, ' ').slice(0, 40).trimEnd()}…”` && shown.children === 0 && shown.ran === null && shown.imgs === 0 && shown.title === 'An application asks to use your viz', JSON.stringify(shown))
    check('nothing in the address is shown, its fragment is dropped, and the query goes to control as it came', !shown.address && shown.hash === '' && asked[0].url === `${ORIGIN}/oauth/authorize${SEARCH}&client_name=Address&name=Address&scope=Address`, asked[0].url)
    await ctx.close()
  }

  // ---- an answer for another address is not followed
  for (const [what, redirect] of [['another host', 'https://evil.example/callback?code=x'], ['a script', 'javascript:window.__ran=1'], ['no address', null]]) {
    const ctx = await browser.newContext()
    const { asked } = await serveState(ctx, { ...STATES['signed-in'], approve: { status: 201, body: { redirect } } })
    const page = await ctx.newPage()
    await page.goto(`${ORIGIN}/connect${SEARCH}`)
    await reach(page, { at: 'signed-in' })
    await page.waitForTimeout(COUNTS)
    await page.click('[data-testid=approve]')
    await page.waitForSelector('[data-testid=end]')
    check(`an approval answered with ${what} opens nothing, and the page says so`, outside(asked).length === 0 && (await page.evaluate(() => window.__ran ?? null)) === null && /different address from the one shown here, so nothing was opened/.test(await text(page, 'end')) && page.url().startsWith(ORIGIN))
    await ctx.close()
  }
  {
    const ctx = await browser.newContext()
    const { asked } = await serveState(ctx, { facts: { ...view(), decline: 'https://evil.example/callback?error=access_denied' } })
    const page = await ctx.newPage()
    await page.goto(`${ORIGIN}/connect${SEARCH}`)
    await reach(page, {})
    await page.click('[data-testid=decline]')
    await page.waitForSelector('[data-testid=end]')
    check('nor is a decline for another address', outside(asked).length === 0 && /different address from the one shown here, so nothing was opened/.test(await text(page, 'end')))
    await ctx.close()
  }

  // ---- a lost answer, and pressing again
  {
    const { page, ctx, asked, state } = await openState(browser, ORIGIN, 'lost')
    const said = await text(page, 'notice')
    const under = await page.locator('main').innerText()
    check('while it is not known whether there is an approval, the page does not say that nothing was stored, but what becomes of it', !/nothing is allowed/i.test(under) && /If the approval you sent did go through, it ends by itself after 10 minutes, because the application\s+did not get its code\./.test(under), under.slice(-300))
    state.approve = STATES.approved.approve
    await page.click('[data-testid=approve]')
    await page.waitForSelector('[data-testid=end]')
    state.approve = 'none'
    check('no answer to an approval is said as that, and pressing again goes through', /may or may not have gone through/.test(said) && approvals(asked).length === 2 && /^The application can now use /.test(await text(page, 'title')), said)
    await ctx.close()
  }

  // ---- old pages
  {
    const { page, ctx, asked, state } = await openState(browser, ORIGIN, 'expired')
    const gone = (await page.locator('[data-testid=approve], [data-testid=sign-in]').count()) === 0
    const facts = state.facts
    state.facts = view()
    await page.click('[data-testid=try-again]')
    await page.waitForSelector('[data-testid=facts]')
    state.facts = facts
    check('past the time control takes an approval, nothing can be approved; "Try again" asks control anew', gone && asked.filter((a) => a.url.includes('/oauth/authorize')).length === 2)
    await ctx.close()
  }
  {
    const { page, ctx } = await openState(browser, ORIGIN, 'signed-in')
    await page.waitForTimeout(COUNTS)
    await page.click('[data-testid=another-key]')
    await page.waitForFunction(() => document.activeElement?.getAttribute('data-testid') === 'key-field')
    await page.fill('[data-testid=key-field]', KEY)
    const left = await page.evaluate(() => { window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true })); return document.querySelector('[data-testid=key-field]').value })
    check('"Use another key" goes back to the field; a page that is left keeps no key in it', left === '')
    const again = page.waitForEvent('load')
    await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })))
    await again
    check('a page brought back from the browser\'s memory is loaded afresh', (await page.locator('[data-testid=approve]').count()) === 0)
    await ctx.close()
  }

  // ---- a tab that is signed in to viz
  {
    const ctx = await browser.newContext()
    await ctx.addInitScript((k) => sessionStorage.setItem('viz.key', k), KEY)
    const { asked } = await serveState(ctx, STATES['signed-in'])
    const page = await ctx.newPage()
    await page.goto(`${ORIGIN}/connect${SEARCH}`)
    await page.waitForSelector('[data-testid=approve]:not([disabled])')
    const { 'viz.connect': shown, ...stored } = await page.evaluate(() => ({ ...sessionStorage }))
    check('is not asked for a key; the page takes the tab\'s, and adds nothing to what it holds but a hash of the request it shows', (await text(page, 'tenant')) === 'acme-prod' && (await page.locator('[data-testid=key-field]').count()) === 0 && JSON.stringify(stored) === JSON.stringify({ 'viz.key': KEY }) && /^[0-9a-f]{64}$/.test(shown) && !('authorization' in asked[0].headers), JSON.stringify({ ...stored, shown }))
    check('and nothing has the focus', await page.evaluate(() => document.activeElement === document.body))
    await ctx.close()
  }
  {
    const ctx = await browser.newContext()
    await ctx.addInitScript((k) => sessionStorage.setItem('viz.key', k), KEY)
    await serveState(ctx, { ...STATES['key-refused'] })
    const page = await ctx.newPage()
    await page.goto(`${ORIGIN}/connect${SEARCH}`)
    await page.waitForSelector('[data-testid=tab-key]')
    check('whose key viz no longer accepts is asked for one, and told which key and why', /^The key this tab is signed in with, .*viz_Zk4QmT7wXb2LrC9e_….*, no longer works\./.test(await text(page, 'tab-key')), await text(page, 'tab-key'))
    await ctx.close()
  }
  {
    const { page, ctx } = await openState(browser, ORIGIN, 'tab-key-refused')
    check('whose key may not approve is told so about the tab\'s key, not about the empty field, and can approve nothing', /^The key this tab is signed in with, Dana \(viz_Zk4QmT7wXb2LrC9e_…\), cannot approve/.test(await text(page, 'tab-key')) && (await page.locator('[data-testid=key-error], [aria-invalid]').count()) === 0 && (await page.inputValue('[data-testid=key-field]')) === '' && (await page.locator('[data-testid=approve]').count()) === 0, await text(page, 'tab-key'))
    await ctx.close()
  }
  {
    const { page, ctx, asked } = await openState(browser, ORIGIN, 'request')
    const before = asked.length
    await page.click('[data-testid=sign-in]')
    const empty = await text(page, 'key-error')
    await page.fill('[data-testid=key-field]', 'viz_ab12…')
    await page.click('[data-testid=sign-in]')
    const cut = await text(page, 'key-error')
    check('no key, or one with a character no key has (the shortened form), is said at the field and sent nowhere', /Paste a key first/.test(empty) && /not a whole key/.test(cut) && asked.length === before, `${empty} / ${cut}`)
    await ctx.close()
  }

  // ---- a wider permission and what it includes are ticked and unticked together, and the page says so; what changes things is not ticked beforehand
  {
    const { page, ctx, asked } = await openState(browser, ORIGIN, 'apply')
    const box = (s) => page.locator(`[data-scope="${s}"]`)
    const [READ, WRITE, APPLY] = ['dashboards:read', 'dashboards:write', 'dashboards:apply']
    const now = async () => `${(await Promise.all([READ, WRITE, APPLY].map((s) => box(s).isChecked()))).map((on) => (on ? 'on' : 'off')).join(' ')} | ${await text(page, 'linked')}`
    await page.waitForTimeout(COUNTS)
    const all = [['before a press', await now()]]
    const press = async (s, on) => { await box(s).setChecked(on); all.push([`${s} ${on ? 'on' : 'off'}`, await now()]) }
    await press(READ, false)
    await press(APPLY, true)
    await press(READ, false)
    await press(WRITE, true)
    await press(APPLY, true)
    await press(WRITE, false)
    await press('read', false)
    const want = [
      'on on off | ',
      'off off off | Suggesting changes includes reading dashboards, so both are off.',
      'on on on | Changing dashboards includes reading dashboards and suggesting changes, so all three are on.',
      'off off off | Suggesting changes and changing dashboards include reading dashboards, so all three are off.',
      'on on off | Suggesting changes includes reading dashboards, so both are on.',
      'on on on | ',
      'on off off | Changing dashboards includes suggesting changes, so both are off.',
      'on off off | ',
    ]
    check('a box that includes another ticks it, and goes with it; the page says which and why, and is silent when no other box changed', JSON.stringify(all.map(([, is]) => is)) === JSON.stringify(want), all.map(([what, is]) => `${what}: ${is}`).join(' / '))
    const under = (s) => box(s).locator('xpath=..').innerText()
    const other = await openState(browser, ORIGIN, 'apply-allowed')
    const allowedThere = await other.page.locator('label:has([data-scope="dashboards:apply"])').innerText()
    await other.ctx.close()
    const boxes = await page.locator('[data-scope]').evaluateAll((all) => all.map((e) => e.dataset.scope))
    check('what changes things by itself stands last and says what that means, and whether this tenant lets applications do it now', boxes.at(-1) === APPLY && (await under(APPLY)).replace(/\s+/g, ' ') === 'Change dashboards by itself, without asking Your colleagues see each change at once; each can be undone. acme-prod does not let applications do this now.' && / acme-prod allows this\.$/.test(allowedThere), [await under(APPLY), allowedThere].join(' / '))
    await page.waitForTimeout(COUNTS)
    await page.click('[data-testid=approve]')
    await page.waitForSelector('[data-testid=end]')
    check('what is not ticked is not asked for, and the approval goes through', approvals(asked)[0].body.scopes.join() === 'monitors:read,dashboards:read' && /^The application can now use /.test(await text(page, 'title')), JSON.stringify(approvals(asked).map((a) => a.body)))
    await ctx.close()
    const only = await openState(browser, ORIGIN, 'wider-only')
    const listed = await only.page.locator('[data-scope]').evaluateAll((all) => all.map((e) => `${e.dataset.scope} ${e.checked}`))
    await only.page.waitForTimeout(COUNTS)
    await only.page.click('[data-testid=approve]')
    await only.page.waitForSelector('[data-testid=end]')
    check('asked for alone, the wider one is listed with what it includes, and named alone in the approval', listed.join() === 'dashboards:read true,dashboards:write true' && approvals(only.asked)[0].body.scopes.join() === 'dashboards:write', `${listed} / ${JSON.stringify(approvals(only.asked).map((a) => a.body))}`)
    await only.ctx.close()
  }

  // ---- a full tenant: an earlier connection of the application can make the room
  {
    const { page, ctx, asked, state } = await openState(browser, ORIGIN, 'limit-earlier')
    const said = (await text(page, 'limit')).replace(/\s+/g, ' ')
    const before = await page.locator('[data-testid=approve]').isDisabled()
    await page.waitForTimeout(COUNTS)
    await page.check('[data-testid=earlier] input')
    await page.click('[data-testid=approve]')
    await page.waitForSelector('[data-testid=end]')
    check('a full tenant is said before the press, in words for a person, with what ends it, and Approve waits until the earlier connection is to end; the approval then names it', said === 'Nothing can be approved now: acme-prod has 50 connections of applications, the most it can have. Each ends by itself after 90 days; an admin can end one sooner (how). Or end the earlier connection above with this approval. Check again' && before && JSON.stringify(approvals(asked)[0].body.ends) === JSON.stringify([state.dry.body.earlier[0].grant]), `${said} / ${before} / ${JSON.stringify(approvals(asked).map((a) => a.body))}`)
    await ctx.close()
  }
  {
    const { page, ctx, asked, state } = await openState(browser, ORIGIN, 'limit')
    const is = async () => [await page.locator('[data-testid=limit]').count(), await page.locator('[data-testid=approve]').isDisabled()].join(' ')
    const first = await is()
    const dry = state.dry
    await page.waitForTimeout(COUNTS)
    await page.click('[data-testid=check-again]')
    await page.waitForFunction(() => document.querySelector('[data-testid=your-key]').getAttribute('aria-busy') === 'false')
    const same = await is()
    state.dry = STATES['signed-in'].dry
    await page.waitForTimeout(COUNTS)
    await page.click('[data-testid=check-again]')
    await page.waitForSelector('[data-testid=approve]:not([disabled])')
    const free = await is()
    state.dry = dry
    // And one that is met only at the press.
    const met = await openState(browser, ORIGIN, 'signed-in')
    const approve = met.state.approve
    met.state.approve = STATES['limit-hour'].dry
    await met.page.waitForTimeout(COUNTS)
    await met.page.click('[data-testid=approve]')
    await met.page.waitForSelector('[data-testid=limit]')
    const late = (await text(met.page, 'limit')).replace(/\s+/g, ' ')
    met.state.approve = approve
    check('at a limit nothing can be pressed that would be refused; "Check again" asks anew with the same key, and approves nothing', first === '1 true' && same === '1 true' && free === '0 false' && approvals(asked).length === 0, [first, same, free].join(' / '))
    check('a limit that is met at the press is said the same way, with the time it lasts', /^Nothing can be approved now: acme-prod approved 20 connections in the last hour, the most it may\. This ends in about 10 min\. Check again$/.test(late) && (await met.page.locator('[data-testid=approve]').isDisabled()), late)
    await met.ctx.close()
    await ctx.close()
  }

  // ---- a tab that is signed in to viz: another page may have put this request in the place of the one that was being read
  {
    const ctx = await browser.newContext()
    const { asked } = await serveState(ctx, STATES['signed-in'])
    await ctx.route('http://opener.example/**', (r) => r.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>opener</title><a href="">link</a>' }))
    const [one, two] = [`${ORIGIN}/connect${SEARCH}`, `${ORIGIN}/connect${SEARCH}&second=1`]
    const signedIn = async () => {
      const tab = await ctx.newPage()
      await tab.goto(`${ORIGIN}/connect`)
      await tab.evaluate((k) => sessionStorage.setItem('viz.key', k), KEY)
      await tab.goto('http://opener.example/')
      return tab
    }
    /** As a page would, not as a person at the address bar: the browser keeps the windows of one group together. */
    const go = (from, u) => from.evaluate((to) => { location.href = to }, u)
    /** What the page does with the request in front of it: signs in with the tab's key, or asks, and says why. */
    const seen = async (page, at) => {
      await page.waitForURL(at)
      await page.waitForSelector('[data-testid=approve]:not([disabled]), [data-testid=key-field]')
      const asks = (await page.locator('[data-testid=key-field]').count()) === 1
      return asks ? `asks: ${(await page.locator('[data-testid=tab-key]').count()) ? await text(page, 'tab-key') : ''}` : 'signed in'
    }
    const typeKey = async (page) => { await page.fill('[data-testid=key-field]', KEY); await page.press('[data-testid=key-field]', 'Enter'); await page.waitForSelector('[data-testid=approve]:not([disabled])') }
    const WHY = 'asks: This tab showed another request before this one, so viz asks for your key again. Read this one first.'
    const sent = (from) => asked.slice(from).filter((a) => 'authorization' in a.headers).length

    // The page that opened the window keeps hold of it.
    const tab = await signedIn()
    const open = async (how) => { const [w] = await Promise.all([ctx.waitForEvent('page'), tab.evaluate(how, one)]); return w }
    let from = asked.length
    const held = await open((u) => { window.w = window.open(u) })
    const first = await seen(held, one)
    const copied = await held.evaluate((k) => sessionStorage.getItem('viz.key') === k, KEY)
    const before = sent(from)
    await typeKey(held)
    from = asked.length
    await tab.evaluate((u) => { window.w.location = u }, two)
    const swapped = await seen(held, two)
    check('a window that another page opened holds a copy of the tab\'s key; the key is asked for, and again when that page puts another request there', copied && first === 'asks: ' && before === 0 && swapped === WHY && sent(from) === 0, JSON.stringify({ copied, first, before, swapped, sent: sent(from) }))
    await held.close()
    const free = await open((u) => { window.w = window.open('about:blank'); window.w.opener = null; window.w.location = u })
    await seen(free, one)
    await tab.evaluate((u) => { try { window.w.location = u } catch {} }, two)
    const reached = await free.waitForURL(two, { timeout: 3000 }).then(() => true, () => false)
    check('nor does one whose opener has let go of it use the key for a request put there after the first', !reached || (await seen(free, two)) === WHY, String(reached))
    await free.close()

    // The roles turned round: that page opens a small window, and sends its own tab here. This page has no opener then, and the small window still holds it.
    const [small] = await Promise.all([ctx.waitForEvent('page'), tab.evaluate(() => { window.open('http://opener.example/small') })])
    await small.waitForLoadState()
    await go(tab, one)
    const alone = await seen(tab, one)
    const opener = await tab.evaluate(() => window.opener === null)
    from = asked.length
    await small.evaluate((u) => { window.opener.location = u }, two)
    const turned = await seen(tab, two)
    const used = sent(from)
    await tab.reload()
    const again = await seen(tab, two)
    check('a tab that a window it opened sends on to another request asks for the key, says why, and still does after a reload', alone === 'signed in' && opener && turned === WHY && used === 0 && again === WHY, JSON.stringify({ alone, opener, turned, used, again }))
    await typeKey(tab)
    await tab.reload()
    check('once the key was given for that request, the tab\'s own is used for it', (await seen(tab, two)) === 'signed in')
    await small.close()
    await tab.close()

    // What a person does in a signed-in tab.
    const usual = await signedIn()
    const way = []
    await usual.evaluate((u) => { document.querySelector('a').href = u }, one)
    await usual.click('a')
    way.push(['a link', await seen(usual, one)])
    await usual.reload()
    way.push(['reload', await seen(usual, one)])
    await go(usual, 'http://opener.example/elsewhere')
    await usual.waitForURL('**/elsewhere')
    await usual.goBack()
    way.push(['back', await seen(usual, one)])
    await usual.goForward()
    await usual.waitForURL('**/elsewhere')
    await usual.goBack()
    way.push(['forward and back', await seen(usual, one)])
    await usual.waitForTimeout(COUNTS)
    await usual.click('[data-testid=decline]')
    await usual.waitForSelector('[data-testid=end]')
    await usual.goto('http://opener.example/')
    await go(usual, two)
    way.push(['another request, after an answer to the first', await seen(usual, two)])
    check('a link, a reload, back and forward, and the next request after an answer lose nothing: the tab\'s key is used', way.every(([, is]) => is === 'signed in'), JSON.stringify(way))
    await ctx.close()
  }

  // ---- an application that was connected before: its earlier connections by this key can end with the approval
  {
    const { page, ctx, asked, state } = await openState(browser, ORIGIN, 'earlier')
    const words = await text(page, 'earlier')
    check('the page says when it was approved and last used, and does not tick the box', /^Also end the connection you approved on 20 Dec 14:02 \(last used 3 h ago\)\s+Keep it if you use this application on another device too\.$/.test(words) && !(await page.isChecked('[data-testid=earlier] input')), words)
    // Ticked, and then another key: the choice was about the first key's connections.
    await page.waitForTimeout(COUNTS)
    await page.check('[data-testid=earlier] input')
    await page.click('[data-testid=another-key]')
    const gone = (await page.locator('[data-testid=earlier]').count()) === 0
    await reach(page, { at: 'signed-in' })
    const kept = await page.isChecked('[data-testid=earlier] input')
    await page.waitForTimeout(COUNTS)
    await page.click('[data-testid=approve]')
    await page.waitForSelector('[data-testid=end]')
    check('the choice is asked anew with another key; left alone, the approval names nothing to end', gone && !kept && approvals(asked).length === 1 && !('ends' in approvals(asked)[0].body), JSON.stringify({ gone, kept, sent: approvals(asked).map((a) => a.body) }))
    await ctx.close()
    const several = await openState(browser, ORIGIN, 'earlier-several')
    const all = await text(several.page, 'earlier')
    await several.page.waitForTimeout(COUNTS)
    await several.page.click('[data-testid=approve]')
    await several.page.waitForSelector('[data-testid=end]')
    check('ticked, the approval names each connection it was shown, and only those', /^Also end the 3 connections you approved before, the latest on 20 Dec 14:02 \(used in the last hour\)\s+Keep them /.test(all) && approvals(several.asked).length === 1 && JSON.stringify(approvals(several.asked)[0].body.ends) === JSON.stringify(several.state.dry.body.earlier.map((e) => e.grant)), `${all} / ${JSON.stringify(approvals(several.asked).map((a) => a.body))}`)
    await several.ctx.close()
    const without = await openState(browser, ORIGIN, 'signed-in')
    check('an application with none is offered nothing to end', (await without.page.locator('[data-testid=earlier]').count()) === 0 && state.dry.body.earlier.length === 1)
    await without.ctx.close()
  }

  // ---- waiting: nothing for 400 ms, then a line; what is drawn does not move, but for the buttons when there is an earlier connection
  for (const [name, moves] of [['signed-in', ''], ['earlier', 'approve decline']]) {
    const ctx = await browser.newContext()
    await ctx.addInitScript(() => { window.__shift = 0; new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__shift += e.value }).observe({ type: 'layout-shift', buffered: true }) })
    await ctx.addInitScript((k) => sessionStorage.setItem('viz.key', k), KEY)
    let open
    const gate = new Promise((r) => (open = r))
    await serveState(ctx, STATES[name])
    await ctx.route((u) => u.pathname === '/oauth/authorize', async (route) => { await gate; await route.fallback() })
    let openKey
    const keyGate = new Promise((r) => (openKey = r))
    await ctx.route((u) => u.pathname.startsWith('/api/v1/control/'), async (route) => { await keyGate; await route.fallback() })
    const page = await ctx.newPage()
    await page.goto(`${ORIGIN}/connect${SEARCH}`)
    await page.waitForSelector('h1')
    const early = await page.evaluate(() => document.querySelector('[data-testid=waiting]') !== null)
    await page.waitForSelector('[data-testid=waiting]')
    const at = await page.evaluate(() => performance.now())
    open()
    await page.waitForSelector('[data-testid=facts]')
    const place = () => page.evaluate(() => Object.fromEntries(['facts', 'scopes', 'your-key', 'approve', 'decline'].map((t) => [t, Math.round(document.querySelector(`[data-testid=${t}]`).getBoundingClientRect().top)])))
    const a = await place()
    const disabled = await page.locator('[data-testid=approve]').isDisabled()
    openKey()
    await page.waitForSelector('[data-testid=approve]:not([disabled])')
    const b = await place()
    const shift = await page.evaluate(() => window.__shift)
    const moved = Object.keys(a).filter((k) => a[k] !== b[k]).join(' ')
    check(`${name}: the title is there at once and the line only after 400 ms; ${moves ? 'the offer to end an earlier connection moves the buttons under it, once, within the budget for layout shift' : 'nothing moves when the answer about the key comes'}`, !early && at > 400 && disabled && moved === moves && shift < 0.05, JSON.stringify({ early, at: Math.round(at), a, b, shift }))
    await ctx.close()
  }

  // ---- the way there and back: windows, frames, history
  {
    const ctx = await browser.newContext()
    const { asked } = await serveState(ctx, STATES['signed-in'])
    await ctx.route('http://opener.example/**', (r) => r.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>opener</title>' }))
    // The application's own page, once the browser is back: it answers with one, so that the history can be read.
    await ctx.route('http://localhost:53123/**', (r) => { asked.push({ method: 'GET', url: r.request().url(), headers: r.request().headers() }); return r.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>application</title>' }) })
    const opener = await ctx.newPage()
    await opener.goto('http://opener.example/')
    const [popup] = await Promise.all([ctx.waitForEvent('page'), opener.evaluate((u) => { window.w = window.open(u) }, `${ORIGIN}/connect${SEARCH}`)])
    await popup.waitForSelector('[data-testid=facts]')
    check('a page of another site that opened this one keeps hold of the window (an application that is a web page waits for it)', (await opener.evaluate(() => window.w.closed)) === false)
    const page = await ctx.newPage()
    await page.goto('http://opener.example/')
    await page.goto(`${ORIGIN}/connect${SEARCH}`)
    await reach(page, { at: 'signed-in' })
    await page.waitForTimeout(COUNTS)
    await page.click('[data-testid=approve]')
    await page.waitForURL('http://localhost:53123/**')
    await page.goBack()
    check('Back from the application passes over this page', page.url() === 'http://opener.example/', page.url())
    // The page around it comes from this machine too: Chromium keeps what a page from elsewhere frames off this machine by itself, whatever the headers say.
    const site = require('node:http').createServer((_, res) => { res.setHeader('Content-Type', 'text/html'); res.end('<!doctype html><title>other</title><p>of another site') })
    await new Promise((r) => site.listen(0, '127.0.0.1', r))
    const other = `http://localhost:${site.address().port}/`
    const frames = await browser.newPage()
    await frames.goto(other)
    const inFrame = async (u) => {
      await frames.evaluate((u) => new Promise((done) => { document.querySelector('iframe')?.remove(); const f = document.createElement('iframe'); f.onload = done; f.src = u; document.body.append(f) }), u)
      return frames.frames()[1].url()
    }
    const framed = [await inFrame(other.replace('localhost', '127.0.0.1')), await inFrame(`${ORIGIN}/connect${SEARCH}`)]
    check('no other page can put this one in a frame (one that says nothing about frames can be)', framed[0].startsWith('http://127.0.0.1:') && !framed[1].startsWith(ORIGIN), framed.join(' / '))
    await frames.close()
    site.close()
    await ctx.close()
  }

  // ---- host names on a phone
  {
    for (const n of ['request', 'other-host', 'hostile']) {
      const { page, ctx } = await openState(browser, ORIGIN, n, PHONE)
      const got = await page.evaluate(() => {
        const lines = (e) => { const r = document.createRange(); r.selectNodeContents(e); return new Set([...r.getClientRects()].map((b) => Math.round(b.top))).size }
        const copied = (e) => { getSelection().selectAllChildren(e); const t = getSelection().toString(); getSelection().removeAllRanges(); return t }
        const pieces = [...document.querySelectorAll('.connect-whole')]
        return { pieces: pieces.length, broken: pieces.filter((e) => lines(e) !== 1).map((e) => e.textContent), addresses: [...document.querySelectorAll('[data-testid=address]')].map(copied) }
      })
      check(`${n} at 400 px: a host that fits a line is in one piece, a longer one is broken after a dot and never at a hyphen, in an address too`, got.pieces >= 2 && got.broken.length === 0, JSON.stringify(got))
      const { client, returnsTo } = STATES[n].facts
      check(`${n}: an address is copied as it was sent, in one piece`, JSON.stringify(got.addresses) === JSON.stringify([client.publishedOn?.uri, returnsTo.uri, ].filter(Boolean)), JSON.stringify(got.addresses))
      await ctx.close()
    }
    const { page, ctx } = await openState(browser, ORIGIN, 'other-host', PHONE)
    check('an address that is not the publisher\'s is marked, in words that say which', /That is not claude\.ai, which published the description\./.test(await text(page, 'returns-to')) && (await page.locator('[data-testid=returns-to] .vz-mark[data-state=warn]').count()) === 1)
    await ctx.close()
  }
  // ---- a request that cannot be approved
  {
    const got = {}
    for (const n of ['wrong-address', 'not-offered', 'unknown-app', 'too-many', 'already', 'updating']) {
      const { page, ctx } = await openState(browser, ORIGIN, n)
      got[n] = { mark: await page.locator('[data-testid=end]').getAttribute('data-mark'), first: await page.locator('[data-testid=end] p').first().innerText(), last: await page.locator('[data-testid=end] p').last().innerText(), all: await text(page, 'end') }
      await ctx.close()
    }
    const sent = (n) => STATES[n].facts.body
    check('a refusal says first, for the person, what it means and what to do; control\'s sentence comes last, for whoever makes the application', ['wrong-address', 'not-offered', 'unknown-app'].every((n) => !/_|redirect|scope/.test(got[n].first) && got[n].last === `To pass on to whoever makes the application: ${sent(n).detail}`), JSON.stringify(got))
    check('what a minute or a press mends is a warning, what was done already is no fault, what must not be gone on with is critical', JSON.stringify(Object.fromEntries(Object.entries(got).map(([n, x]) => [n, x.mark]))) === JSON.stringify({ 'wrong-address': 'critical', 'not-offered': 'critical', 'unknown-app': 'critical', 'too-many': 'warn', already: 'ok', updating: 'warn' }), JSON.stringify(got))
  }
  {
    // Too many requests: the way on is one button, which waits as long as control said and then says so.
    const ctx = await browser.newContext()
    await serveState(ctx, { facts: { ...STATES['too-many'].facts, headers: { 'Retry-After': '2' } } })
    const page = await ctx.newPage()
    await page.goto(`${ORIGIN}/connect${SEARCH}`)
    await page.waitForSelector('[data-testid=try-again]')
    const early = await page.locator('[data-testid=try-again]').isDisabled()
    const says = (await text(page, 'end')).replace(/\s+/g, ' ')
    await page.waitForSelector('[data-testid=try-again]:not([disabled])', { timeout: 4000 })
    check('"Try again" cannot be pressed before control would answer, says when, and then that it can', early && /Try again in 2 s$/.test(says) && /You can try again now\.$/.test(await text(page, 'end')), says)
    await ctx.close()
  }
  {
    const marks = {}
    for (const n of ['request', 'registered', 'site', 'stale', 'other-host']) { const { page, ctx } = await openState(browser, ORIGIN, n); marks[n] = await page.locator('[data-testid=facts] .vz-mark').count(); await ctx.close() }
    check('a mark is for what is unusual about this request: an ordinary one has none', JSON.stringify(marks) === JSON.stringify({ request: 0, registered: 0, site: 0, stale: 1, 'other-host': 1 }), JSON.stringify(marks))
  }
}

/** Presses that were not aimed at Approve (threat model: another page's double click, a held key). */
async function guard(browser) {
  const ready = async (options = {}) => {
    const o = await openState(browser, ORIGIN, 'signed-in', options)
    await o.page.waitForTimeout(COUNTS)
    return o
  }
  {
    const { page, ctx, asked } = await openState(browser, ORIGIN, 'not-counted')
    const none = approvals(asked).length === 0 && /^Nothing was approved: you pressed as the page was opening\. Read who is asking/.test(await text(page, 'notice'))
    await page.waitForTimeout(COUNTS)
    await page.click('[data-testid=approve]')
    await page.waitForSelector('[data-testid=end]')
    check('a press as the button appears is not counted and says so; the next one is', none && approvals(asked).length === 1)
    await ctx.close()
  }
  {
    const { page, ctx, asked } = await ready()
    // What the browser tells a window that is uncovered between the two clicks of a double click: it has the focus, and a press.
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await page.click('[data-testid=approve]')
    await page.waitForSelector('[data-testid=notice]')
    check('a press as the window comes to the front is not counted', approvals(asked).length === 0 && /^Nothing was approved: you pressed as the page was opening\. Read who is asking/.test(await text(page, 'notice')))
    await ctx.close()
  }
  {
    // The same for a tab that is shown again without its window gaining the focus.
    const { page, ctx, asked } = await ready()
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
    await page.click('[data-testid=approve]')
    await page.waitForSelector('[data-testid=notice], [data-testid=end]')
    check('a press as the tab is shown again is not counted', approvals(asked).length === 0 && (await page.locator('[data-testid=notice]').count()) === 1)
    await ctx.close()
  }
  {
    // The answer about a key that the person has put aside since.
    const ctx = await browser.newContext()
    await ctx.addInitScript((k) => sessionStorage.setItem('viz.key', k), KEY)
    await serveState(ctx, { ...STATES['signed-in'], dry: { ...STATES['signed-in'].dry, after: 1200 } })
    const page = await ctx.newPage()
    await page.goto(`${ORIGIN}/connect${SEARCH}`)
    await page.click('[data-testid=another-key]')
    await page.waitForSelector('[data-testid=key-field]')
    await page.waitForTimeout(1600)
    check('an answer about a key that was put aside for another signs nobody in', (await page.locator('[data-testid=key-field]').count()) === 1 && (await page.locator('[data-testid=approve]').count()) === 0)
    await ctx.close()
  }
  {
    // The question goes to control itself: no answer kept by the browser, and none of another address.
    const ctx = await browser.newContext()
    await ctx.addInitScript(() => { const go = window.fetch; window.__how = []; window.fetch = (to, init) => { window.__how.push([String(to).split('?')[0], init?.cache]); return go(to, init) } })
    await serveState(ctx, STATES.request)
    const page = await ctx.newPage()
    await page.goto(`${ORIGIN}/connect${SEARCH}`)
    await page.waitForSelector('[data-testid=facts]')
    const how = await page.evaluate(() => window.__how.map((x) => x.join(' ')).join())
    await ctx.close()
    const other = await browser.newContext()
    await other.route((u) => u.pathname === '/oauth/authorize', (route) => route.fulfill({ status: 302, headers: { Location: '/healthz' } }))
    const led = await other.newPage()
    await led.goto(`${ORIGIN}/connect${SEARCH}`)
    await led.waitForSelector('[data-testid=end]')
    check('the facts are asked for afresh, and an answer that leads elsewhere is not followed', how === '/oauth/authorize no-store' && (await text(led, 'title')) === 'viz did not answer', `${how}; ${await text(led, 'title')}`)
    await other.close()
  }
  {
    // A key held down since before the button had the focus: the presses are repeats, or come too close together.
    const { page, ctx, asked } = await ready()
    await page.focus('[data-testid=approve]')
    await page.evaluate(() => {
      const b = document.activeElement
      for (let i = 0; i < 5; i++) {
        const go = b.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, repeat: true }))
        if (go) b.click()
      }
    })
    await page.waitForTimeout(100)
    const repeats = approvals(asked).length
    await page.evaluate(() => { document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true, repeat: true })); document.activeElement.click() })
    await page.waitForTimeout(100)
    check('Enter or Space held down since before is not a press', repeats === 0 && approvals(asked).length === 0, `${repeats}, ${approvals(asked).length}`)
    await ctx.close()
  }
  {
    // A second press on Sign in, meant for Sign in: by then the key may have been accepted, and something else stands there.
    const bad = []
    const under = new Set()
    for (const [width, height] of [[1440, 900], [400, 800]]) {
      for (const [after, gap] of [[40, 150], [40, 350], [40, 600], [250, 300], [250, 600]]) {
        const ctx = await browser.newContext({ viewport: { width, height } })
        const late = (a) => ({ ...a, after })
        const { asked } = await serveState(ctx, { ...STATES.earlier, who: late(STATES.earlier.who), dry: late(STATES.earlier.dry) })
        const page = await ctx.newPage()
        await page.goto(`${ORIGIN}/connect${SEARCH}`)
        await page.fill('[data-testid=key-field]', KEY)
        const button = page.locator('[data-testid=sign-in]')
        await button.scrollIntoViewIfNeeded()
        const b = await button.boundingBox()
        const [x, y] = [b.x + b.width / 2, b.y + b.height / 2]
        await page.mouse.click(x, y)
        await page.waitForTimeout(gap)
        under.add(await page.evaluate(([x, y]) => { const e = document.elementFromPoint(x, y)?.closest('[data-testid]'); return e ? e.dataset.testid : '' }, [x, y]))
        await page.mouse.click(x, y)
        await page.waitForTimeout(400)
        const is = { in: (await page.locator('[data-testid=tenant]').count()) === 1 && (await text(page, 'tenant')) === 'acme-prod', ticked: await page.isChecked('[data-testid=earlier] input').catch(() => null), sent: approvals(asked).length, left: await page.locator('[data-testid=end]').count() }
        if (!(is.in && is.ticked === false && is.sent === 0 && is.left === 0)) bad.push([width, after, gap, is])
        await ctx.close()
      }
    }
    // The scopes too: with the page scrolled to its end, the focus on the title brings them under the finger. In a window this low or a phone this short, the widest one.
    const boxes = (page) => page.locator('[data-scope]').evaluateAll((all) => all.map((b) => `${b.dataset.scope}=${b.checked}`).join(' '))
    const moved = []
    const hit = new Set()
    let told = 0
    for (const [width, height] of [[390, 664], [390, 760], [1280, 600]]) {
      for (const gap of [250, 350, 600]) {
        const ctx = await browser.newContext(width < 640 ? { ...PHONE, viewport: { width, height } } : { viewport: { width, height } })
        const late = (a) => ({ ...a, after: 150 })
        const { asked } = await serveState(ctx, { ...STATES.apply, who: late(STATES.apply.who), dry: late(STATES.apply.dry) })
        const page = await ctx.newPage()
        await page.goto(`${ORIGIN}/connect${SEARCH}`)
        await page.fill('[data-testid=key-field]', KEY)
        await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight))
        const before = await boxes(page)
        const b = await page.locator('[data-testid=sign-in]').boundingBox()
        const [x, y] = [b.x + b.width / 2, b.y + b.height / 2]
        const press = () => (width < 640 ? page.touchscreen.tap(x, y) : page.mouse.click(x, y))
        await press()
        await page.waitForTimeout(gap)
        const under = await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.closest('label')?.querySelector('[data-scope]')?.dataset.scope ?? '', [x, y])
        hit.add(under)
        await press()
        await page.waitForTimeout(400)
        const after = await boxes(page)
        const said = (await page.locator('[data-testid=notice]').count()) ? await text(page, 'notice') : ''
        if (under !== '' && /did not count/.test(said)) told++
        if (after !== before || (under !== '' && !/did not count/.test(said)) || approvals(asked).length > 0) moved.push([width, height, gap, under, before, after, said])
        await ctx.close()
      }
    }
    check('a second press on Sign in that lands on a scope changes no box and says that it did not count, on two phones and in a low window', moved.length === 0 && told >= 3 && hit.has('dashboards:apply'), `under it: ${[...hit].join(', ')}; told ${told}; ${JSON.stringify(moved)}`)
    check('a second press on Sign in changes nothing, at 10 sizes and speeds: the key stays, nothing is ticked, sent or left', bad.length === 0, `under it: ${[...under].join(', ')}; ${JSON.stringify(bad)}`)
  }
  {
    // Each control that the answer about the key puts there or moves, pressed at once and again later.
    const out = {}
    const done = {
      'another-key': (page) => page.locator('[data-testid=key-field]').count(),
      earlier: async (page) => ((await page.isChecked('[data-testid=earlier] input')) ? 1 : 0),
      decline: (page) => page.locator('[data-testid=end]').count(),
      approve: (page) => page.locator('[data-testid=end]').count(),
    }
    for (const id of Object.keys(done)) {
      const { page, ctx } = await openState(browser, ORIGIN, 'earlier')
      const at = page.locator(id === 'earlier' ? '[data-testid=earlier] input' : `[data-testid=${id}]`)
      await at.click()
      const first = [await done[id](page), (await page.locator('[data-testid=notice]').count()) ? await text(page, 'notice') : '']
      await page.waitForTimeout(COUNTS)
      await at.click()
      await page.waitForTimeout(100)
      out[id] = [...first, await done[id](page)]
      await ctx.close()
    }
    check('pressed at once, none of the controls that appear or move with the sign-in does anything, and each says so; later each does', Object.values(out).every(([early, said, later]) => early === 0 && /did not count|^Nothing was approved/.test(said) && later === 1), JSON.stringify(out))
  }
  {
    // The address's fragment cannot bring the focus to a control: no control that approves has a name to point at.
    const ctx = await browser.newContext()
    await ctx.addInitScript((k) => sessionStorage.setItem('viz.key', k), KEY)
    const { asked } = await serveState(ctx, STATES['signed-in'])
    const page = await ctx.newPage()
    await page.goto(`${ORIGIN}/connect${SEARCH}#approve`)
    await page.waitForSelector('[data-testid=approve]:not([disabled])')
    const names = await page.evaluate(() => { const b = document.querySelector('[data-testid=approve]'); return [b.id, b.getAttribute('name'), location.hash, document.activeElement.tagName] })
    await page.waitForTimeout(700)
    await page.keyboard.down('Enter')
    await page.waitForTimeout(100)
    await page.keyboard.up('Enter')
    check('a fragment brings no focus to Approve, and Enter on the page approves nothing', names[0] === '' && names[1] === null && names[2] === '' && names[3] === 'BODY' && approvals(asked).length === 0, JSON.stringify(names))
    await ctx.close()
  }
}

/** Whoever writes the link to the page also chooses how it is opened: further down, or in a window a few lines high. */
async function facts(browser) {
  {
    const { page, ctx, asked } = await openState(browser, ORIGIN, 'unread')
    const said = await text(page, 'notice')
    // As the words under the button say.
    await page.evaluate(() => scrollTo(0, 0))
    await page.waitForFunction(() => document.querySelector('[data-testid=returns-to]').getBoundingClientRect().bottom < innerHeight)
    await page.waitForTimeout(COUNTS)
    await page.click('[data-testid=approve]')
    await page.waitForSelector('[data-testid=end]')
    check('a press before the name and the return address have been on screen is not counted, and says why; once they have been, the next one is', /^Nothing was approved: who is asking and where the access goes/.test(said) && approvals(asked).length === 1, said)
    await ctx.close()
  }
  {
    // After an approval without an answer the page is loaded again in a low window.
    const { page, ctx, asked } = await openState(browser, ORIGIN, 'lost')
    await page.setViewportSize({ width: 1440, height: STATES.unread.short })
    await page.reload()
    await reach(page, STATES.unread)
    const said = await text(page, 'notice')
    check('the same on a page that is loaded again after an approval without an answer: it asks to read them, and does not say that nothing was approved', /^That press did not count: who is asking and where the access goes .* Scroll up and read them first\.$/.test(said) && approvals(asked).length === 1, said)
    await ctx.close()
  }
  {
    const ctx = await browser.newContext({ viewport: { width: 400, height: 320 } })
    const { asked } = await serveState(ctx, STATES['signed-in'])
    const mail = await ctx.newPage()
    await mail.setContent(`<a href="${(ORIGIN + '/connect' + SEARCH).replace(/&/g, '&amp;')}#:~:text=nothing%20is%20allowed" target="_blank" rel="noopener">Connect</a>`)
    const [page] = await Promise.all([ctx.waitForEvent('page'), mail.click('a')])
    await page.waitForSelector('[data-testid=facts]')
    await page.waitForTimeout(1000)
    const at = await page.evaluate(() => Math.round(scrollY))
    await page.fill('[data-testid=key-field]', KEY)
    await page.press('[data-testid=key-field]', 'Enter')
    await page.waitForSelector('[data-testid=approve]:not([disabled])')
    await page.waitForTimeout(COUNTS)
    await page.click('[data-testid=approve]')
    await page.waitForSelector('[data-testid=notice], [data-testid=end]')
    const first = approvals(asked).length
    await page.evaluate(() => scrollTo(0, 0))
    for (let i = 0; i < 12; i++) { await page.mouse.wheel(0, 100); await page.waitForTimeout(60) }
    await page.click('[data-testid=approve]')
    await page.waitForSelector('[data-testid=end]')
    check(`a link that opens the page further down (Chromium went to ${at} px) approves nothing before the person has been past the facts`, first === 0 && approvals(asked).length === 1, String(first))
    await ctx.close()
  }
  {
    // On screen means most of it, and again for a page that was read again. The presses are the page's own, which bring nothing into view.
    const tall = await openState(browser, ORIGIN, 'signed-in', { viewport: { width: 400, height: 800 } })
    const { top, height } = await tall.page.evaluate(() => { scrollTo(0, 0); const r = document.querySelector('[data-testid=returns-to] [data-fact]').getBoundingClientRect(); return { top: r.top, height: r.height } })
    await tall.ctx.close()
    const out = {}
    for (const [what, part] of [['a third of the address', 0.33], ['all of it', 1.2]]) {
      const ctx = await browser.newContext({ viewport: { width: 400, height: Math.round(top + part * height) } })
      await ctx.addInitScript((k) => sessionStorage.setItem('viz.key', k), KEY)
      const fresh = await ctx.newPage()
      const s = await serveState(ctx, STATES['signed-in'])
      await fresh.goto(`${ORIGIN}/connect${SEARCH}`)
      await fresh.waitForSelector('[data-testid=approve]:not([disabled])')
      await fresh.waitForTimeout(COUNTS)
      const at = await fresh.evaluate(() => { const y = Math.round(scrollY); document.querySelector('[data-testid=approve]').click(); return y })
      await fresh.waitForSelector('[data-testid=notice], [data-testid=end]')
      out[what] = [at, approvals(s.asked).length].join(' ')
      await ctx.close()
    }
    check('an address of which a sliver is on screen has not been shown; one that is there whole has', out['a third of the address'] === '0 0' && out['all of it'] === '0 1', JSON.stringify(out))
  }
  {
    // Too old, and read again by "Try again": the facts may have changed, so they have to be on screen again.
    const ctx = await browser.newContext({ viewport: { width: 400, height: 800 } })
    await ctx.addInitScript((k) => sessionStorage.setItem('viz.key', k), KEY)
    const state = { ...STATES['signed-in'], facts: { ...STATES.expired.facts } }
    const { asked } = await serveState(ctx, state)
    const page = await ctx.newPage()
    await page.goto(`${ORIGIN}/connect${SEARCH}`)
    await page.waitForSelector('[data-testid=try-again]')
    state.facts = STATES['signed-in'].facts
    await page.setViewportSize({ width: 400, height: 120 })
    await page.waitForTimeout(COUNTS)
    await page.evaluate(() => { document.querySelector('[data-testid=try-again]').click() })
    await page.waitForSelector('[data-testid=approve]:not([disabled])')
    await page.evaluate(() => scrollTo(0, 0))
    await page.waitForTimeout(COUNTS)
    await page.evaluate(() => document.querySelector('[data-testid=approve]').click())
    await page.waitForSelector('[data-testid=notice], [data-testid=end]')
    check('after "Try again" the facts have to be on screen again before a press counts', approvals(asked).length === 0 && (await page.locator('[data-testid=notice]').count()) === 1 && /^Nothing was approved: who is asking/.test(await text(page, 'notice')))
    await ctx.close()
  }
  {
    // A window that opened this one can change its fragment at any time. Nothing here has a name it could know.
    const { page, ctx } = await openState(browser, ORIGIN, 'signed-in', { viewport: { width: 400, height: 320 } })
    const other = await openState(browser, ORIGIN, 'signed-in')
    const ids = (p) => p.evaluate(() => [...document.querySelectorAll('.connect [id]')].map((e) => e.id))
    const [a, b] = [await ids(page), await ids(other.page)]
    check('no id on the page is the same twice, so no fragment written in advance finds one', a.length >= 3 && a.every((x) => !b.includes(x)), `${a.join(' ')} / ${b.join(' ')}`)
    await ctx.close()
    await other.ctx.close()
  }
}

async function main() {
  const stop = await lib.serveBuild(PORT)
  const browser = await chromium.launch()
  try {
    if (wants('behaviour')) await behaviour(browser)
    if (wants('waits')) await waits(browser)
    if (wants('guard')) await guard(browser)
    if (wants('facts')) await facts(browser)
    if (wants('states')) await states(browser)
  } finally {
    await browser.close()
    stop()
  }
  console.log(`\n${results.length - failed()} of ${results.length} checks passed`)
  process.exit(failed() ? 1 : 0)
}
main().catch((e) => { console.error(e); process.exit(1) })
