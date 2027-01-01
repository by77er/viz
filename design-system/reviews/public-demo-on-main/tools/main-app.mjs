// main-app.mjs <port> <app dist> <frozen worker url>: another build of the app (main's), signed in with a reading key, over the
// answers of the frozen Worker. The document carries a dummy key and no recording element; every API path goes to the Worker but
// whoami, which is answered as control answers a reading key. Local only.
import { createServer } from 'node:http'
import { readFileSync, existsSync } from 'node:fs'
import { join, extname } from 'node:path'
const [port, dist, frozen] = process.argv.slice(2)
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.json': 'application/json', '.ico': 'image/x-icon' }
const DOCS = ['/', '/explore', '/dashboards', '/monitors', '/help', '/settings']
const who = { tenant: 'demo', subject: 'key:demo-reader', kind: 'key', name: 'demo reader', scopes: ['read', 'dashboards:read', 'monitors:read', 'monitors:ack'], mayApply: false }
const seed = `<script>sessionStorage.setItem('viz.key','viz_demoReaderKey000_${'0'.repeat(40)}')</script>`
createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x')
  const send = (status, type, body) => { res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store' }); res.end(body) }
  try {
    if (u.pathname === '/api/v1/control/whoami') return send(200, 'application/json', JSON.stringify(who))
    if (u.pathname.startsWith('/api/') || u.pathname.startsWith('/loki/')) {
      const chunks = []
      for await (const c of req) chunks.push(c)
      const r = await fetch(frozen + req.url, { method: req.method, headers: req.headers['content-type'] ? { 'Content-Type': req.headers['content-type'] } : {}, body: chunks.length ? Buffer.concat(chunks) : undefined })
      // Main's notes take whole addresses only, as the demo's were written until the design review.
      return send(r.status, r.headers.get('content-type') ?? 'application/json', (await r.text()).replaceAll('](/', '](https://demo.viz.bitcru.sh/'))
    }
    if (DOCS.includes(u.pathname)) return send(200, TYPES['.html'], readFileSync(join(dist, 'index.html'), 'utf8').replace('<head>', `<head>${seed}`))
    const f = join(dist, u.pathname)
    if (!u.pathname.includes('..') && existsSync(f)) return send(200, TYPES[extname(f)] ?? 'application/octet-stream', readFileSync(f))
    send(404, 'text/plain', 'not found')
  } catch (e) { send(502, 'text/plain', String(e)) }
}).listen(Number(port), '127.0.0.1', () => console.log(`main's app on ${port}`))
