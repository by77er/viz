// Every visible vz-link on every docs page that is drawn as a standalone control (inline-flex, the system's coarse rule), with a
// coarse pointer: its box, and any under 44 px either way (review 2, N4). --without-min-width overrides the system's new
// min-width, the counterfactual. Run against a server over docs/site.json on 127.0.0.1:18930, with playwright's path:
//   node linkbox.cjs <path to playwright> [--without-min-width]
const { chromium } = require(process.argv[2])
;(async () => {
  const pages = require(require('node:path').join(__dirname, '../../../docs/site.json')).pages.concat(['/docs/errors'])
  const b = await chromium.launch()
  for (const w of [400, 320]) {
    const ctx = await b.newContext({ viewport: { width: w, height: 900 }, hasTouch: true, isMobile: true })
    const p = await ctx.newPage(); let n = 0, small = []
    for (const path of pages) {
      await p.goto('http://127.0.0.1:18930' + path, { headers: { Accept: 'text/html' } })
      if (process.argv[3] === '--without-min-width') await p.addStyleTag({ content: '.vz-link { min-width: 0 !important }' })
      const r = await p.evaluate(() => [...document.querySelectorAll('a.vz-link')].filter((a) => a.getClientRects().length && getComputedStyle(a).display === 'inline-flex' && !a.closest('details:not([open])')).map((a) => { const r = a.getBoundingClientRect(); return [a.textContent.trim().slice(0, 30), Math.round(r.width * 10) / 10, Math.round(r.height * 10) / 10] }))
      n += r.length; for (const x of r) if (x[1] < 44 || x[2] < 44) small.push([path, ...x])
      if (path === '/docs' || path === '/docs/errors-and-limits' || path === '/docs/errors') for (const x of r) if (/^(Query|MCP|Overview|Errors, limits)/.test(x[0])) console.log(w, path, JSON.stringify(x))
    }
    console.log(`${w} px coarse: ${n} standalone links, ${small.length} under 44 px: ${JSON.stringify(small)}`)
    await ctx.close()
  }
  await b.close()
})()
