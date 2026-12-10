/* Page weight and first paint of the public docs (D98), measured in Chromium against a local server that serves docs/site.json
 * (site-server.mjs). Weight: every response a page load fetches, raw and gzip -9 (Cloudflare compresses text; fonts are WOFF2).
 * Paint: first-contentful-paint and largest-contentful-paint, median, 75th percentile and worst of 9 cold loads (new context each), on the plain local
 * network and with the network at 150 ms RTT, 1.6 Mbit/s down, 750 kbit/s up and the CPU slowed 4x (a mid phone on 4G).
 *   node measure.cjs <port> <out.json>
 */
const { chromium } = require('playwright')
const zlib = require('node:zlib')
const fs = require('node:fs')
const [port, out] = process.argv.slice(2)
const PAGES = ['/docs', '/docs/mcp', '/docs/mcp/tools', '/docs/errors-and-limits', '/docs/reference']
const pct = (xs, p) => { const s = [...xs].sort((a, b) => a - b); return Math.round(s[Math.min(s.length - 1, Math.ceil(p * s.length) - 1)]) }
const stats = (xs) => ({ median: pct(xs, 0.5), p75: pct(xs, 0.75), worst: Math.round(Math.max(...xs)), runs: xs.map(Math.round) })
const os = require('node:os')

;(async () => {
  const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] })
  const result = {}
  for (const path of PAGES) {
    const row = { weight: null, paint: {} }
    for (const [mode, width] of [['local-1440', 1440], ['slow-4g-cpu4x-400', 400]]) {
      const fcp = [], lcp = [], cls = []
      for (let i = 0; i < 9; i++) {
        const ctx = await browser.newContext({ viewport: { width, height: 900 } })
        const page = await ctx.newPage()
        const bodies = []
        page.on('response', async (r) => { try { const b = await r.body(); bodies.push({ url: r.url().replace(/^https?:\/\/[^/]+/, ''), type: r.headers()['content-type'], raw: b.length, gzip: /woff2/.test(r.headers()['content-type'] ?? '') ? b.length : zlib.gzipSync(b, { level: 9 }).length }) } catch {} })
        if (mode !== 'local-1440') {
          const cdp = await ctx.newCDPSession(page)
          await cdp.send('Network.enable')
          await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 150, downloadThroughput: (1.6 * 1024 * 1024) / 8, uploadThroughput: (750 * 1024) / 8 })
          await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 })
        }
        await page.addInitScript(() => { window.__lcp = 0; window.__cls = 0; new PerformanceObserver((l) => { for (const e of l.getEntries()) if (!e.hadRecentInput) window.__cls += e.value }).observe({ type: 'layout-shift', buffered: true }); new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__lcp = e.startTime }).observe({ type: 'largest-contentful-paint', buffered: true }) })
        await page.goto(`http://127.0.0.1:${port}${path}`, { waitUntil: 'load' })
        await page.waitForTimeout(300)
        const t = await page.evaluate(() => ({ fcp: performance.getEntriesByName('first-contentful-paint')[0]?.startTime ?? null, lcp: window.__lcp, cls: window.__cls }))
        fcp.push(t.fcp); lcp.push(t.lcp); cls.push(t.cls)
        if (!row.weight && mode === 'local-1440') {
          await page.waitForTimeout(200)
          row.weight = { files: bodies, raw: bodies.reduce((a, b) => a + b.raw, 0), gzip: bodies.reduce((a, b) => a + b.gzip, 0) }
        }
        await ctx.close()
      }
      row.paint[mode] = { fcpMs: stats(fcp), lcpMs: stats(lcp), clsWorst: +Math.max(...cls).toFixed(4), loadavg: os.loadavg().map((x) => +x.toFixed(2)), cores: os.cpus().length }
    }
    result[path] = row
    console.log(path, row.weight.raw, row.weight.gzip, JSON.stringify(row.paint))
  }
  await browser.close()
  fs.writeFileSync(out, JSON.stringify({ measured: new Date().toISOString(), where: 'here: Chromium (google-chrome), local server, this machine', pages: result }, null, 1))
})()
