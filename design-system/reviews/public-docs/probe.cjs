/* What review 1 measured, measured again on the revision (Chromium against a local server over docs/site.json).
 * For every page and the 404, at 1500 (fine pointer) and at 400 and 320 px with a coarse pointer, both themes do not matter here:
 *   overflow   sideways scroll of the page itself (px)
 *   bodyMargin the body's margin (R4)
 *   tables     reference tables, and how many still need a sideways scroll at this width (R1); a column whose head starts
 *              beyond its wrap is "hidden"
 *   code       code blocks that scroll, and whether each one that scrolls is a Tab stop with a name and draws the edge (R3, R16),
 *              and how many that do not scroll are still Tab stops
 *   numbers    cells of an all-number column that are neither right-aligned mono nor set as code (R7)
 *   cpl        characters per full line of prose at 1500: median and maximum (R9)
 *   node probe.cjs <port> <out.json>
 */
const { chromium } = require('playwright')
const fs = require('node:fs')
const [port, out] = process.argv.slice(2)
const PAGES = ['/docs', '/docs/getting-started', '/docs/mcp', '/docs/mcp/tools', '/docs/agents', '/docs/ingest', '/docs/query', '/docs/dashboards-and-monitors', '/docs/keys-and-scopes', '/docs/control', '/docs/errors-and-limits', '/docs/reference', '/docs/changelog', '/docs/errors']

function measure() {
  const r = { overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth, bodyMargin: getComputedStyle(document.body).margin }
  const wraps = [...document.querySelectorAll('.vz-docs-table')].map((t) => t.closest('.vz-table-wrap') ?? t.parentElement)
  r.tables = wraps.length
  r.tablesScrolling = wraps.filter((w) => w.scrollWidth > w.clientWidth + 1).length
  r.hiddenColumns = wraps.reduce((n, w) => { const wr = w.getBoundingClientRect(); return n + [...w.querySelectorAll('thead th')].filter((th) => getComputedStyle(th).display !== 'none' && th.getBoundingClientRect().left - wr.left >= wr.width).length }, 0)
  const pres = [...document.querySelectorAll('.vz-docs-code pre')]
  const scrolling = pres.filter((p) => p.scrollWidth > p.clientWidth + 1 && p.getClientRects().length)
  r.code = pres.length
  r.codeScrolling = scrolling.length
  r.codeScrollingNotStop = scrolling.filter((p) => p.getAttribute('tabindex') !== '0' || !p.getAttribute('aria-label')).length
  r.codeStillStop = pres.filter((p) => !(p.scrollWidth > p.clientWidth + 1) && p.getAttribute('tabindex') === '0' && p.getClientRects().length).length
  r.codeScrollingNoEdge = scrolling.filter((p) => getComputedStyle(p).animationName === 'none').length
  let bad = 0
  for (const t of document.querySelectorAll('.vz-docs-table')) {
    const rows = [...t.tBodies[0]?.rows ?? []]
    const n = rows[0]?.cells.length ?? 0
    for (let c = 0; c < n; c++) {
      const cells = rows.map((row) => row.cells[c]).filter(Boolean)
      if (!cells.length || !cells.every((x) => /^[\d.,\s]+$/.test(x.textContent.trim()) && x.textContent.trim())) continue
      // a cell set as code is an identifier (a status a reader matches), which Type allows on the left; a bare number is mono, right
      for (const x of cells) { if (x.querySelector('code') && x.textContent.trim() === [...x.querySelectorAll('code')].map((c) => c.textContent).join(', ')) continue; const s = getComputedStyle(x); if (!/mono/i.test(s.fontFamily.split(',')[0]) || !/right|end/.test(s.textAlign)) bad++ }
    }
  }
  r.numbersNotMono = bad
  const lines = []
  for (const p of document.querySelectorAll('.vz-docs-page p.vz-text')) {
    const range = document.createRange(); let top = null
    const nodes = []; const w = document.createTreeWalker(p, NodeFilter.SHOW_TEXT); let x; while ((x = w.nextNode())) nodes.push(x)
    let count = 0
    for (const node of nodes) for (let i = 0; i < node.length; i++) {
      range.setStart(node, i); range.setEnd(node, i + 1); const b = range.getBoundingClientRect(); if (!b.height) continue
      if (top !== null && Math.abs(b.top - top) > 4) { lines.push(count); count = 0 }
      top = b.top; count++
    }
    // the last line of a paragraph is not full: never pushed
  }
  lines.sort((a, b) => a - b)
  r.cplMedian = lines.length ? lines[Math.floor(lines.length / 2)] : null
  r.cplMax = lines.length ? lines.at(-1) : null
  r.proseFont = (() => { const p = document.querySelector('.vz-docs-page p.vz-text'); return p ? getComputedStyle(p).font : null })()
  return r
}

;(async () => {
  const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] })
  const result = {}
  for (const [mode, width, coarse] of [['1500', 1500, false], ['400-coarse', 400, true], ['320-coarse', 320, true]]) {
    const ctx = await browser.newContext({ viewport: { width, height: 900 }, hasTouch: coarse, isMobile: coarse })
    const page = await ctx.newPage()
    for (const path of PAGES) {
      await page.goto(`http://127.0.0.1:${port}${path}`, { waitUntil: 'load' })
      await page.waitForTimeout(100)
      const m = await page.evaluate(measure)
      if (mode !== '1500') { delete m.cplMedian; delete m.cplMax; delete m.proseFont }
      ;(result[path] ??= {})[mode] = m
    }
    await ctx.close()
  }
  await browser.close()
  fs.writeFileSync(out, JSON.stringify(result, null, 1))
  for (const [path, modes] of Object.entries(result)) console.log(path, JSON.stringify(modes))
})()
