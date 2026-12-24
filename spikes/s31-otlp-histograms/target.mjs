// A Prometheus target with one histogram and one summary, for the Collector to scrape: `node target.mjs PORT`.
// Stopping it is how the Collector comes to send points without a recorded value.
import { createServer } from 'node:http'

const bounds = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10]
const routes = new Map(['/cart', '/pay'].map((r) => [r, { buckets: bounds.map(() => 0), sum: 0, count: 0, seen: [] }]))
setInterval(() => {
  for (const [route, h] of routes) {
    const v = (route === '/pay' ? 0.2 : 0.02) * Math.exp(2 * (Math.random() - 0.5) * 2)
    bounds.forEach((b, i) => v <= b && h.buckets[i]++)
    h.sum += v
    h.count++
    h.seen = [...h.seen.slice(-199), v]
  }
}, 20).unref()

createServer((req, res) => {
  const out = ['# TYPE shop_request_duration_seconds histogram']
  for (const [route, h] of routes) {
    bounds.forEach((b, i) => out.push(`shop_request_duration_seconds_bucket{route="${route}",le="${b}"} ${h.buckets[i]}`))
    out.push(`shop_request_duration_seconds_bucket{route="${route}",le="+Inf"} ${h.count}`, `shop_request_duration_seconds_sum{route="${route}"} ${h.sum}`, `shop_request_duration_seconds_count{route="${route}"} ${h.count}`)
  }
  out.push('# TYPE shop_query_duration_seconds summary')
  for (const [route, h] of routes) {
    const s = [...h.seen].sort((a, b) => a - b)
    for (const q of [0.5, 0.9, 0.99]) out.push(`shop_query_duration_seconds{route="${route}",quantile="${q}"} ${s.length ? s[Math.min(s.length - 1, Math.floor(q * s.length))] : 'NaN'}`)
    out.push(`shop_query_duration_seconds_sum{route="${route}"} ${h.sum}`, `shop_query_duration_seconds_count{route="${route}"} ${h.count}`)
  }
  res.writeHead(200, { 'Content-Type': 'text/plain; version=0.0.4' }).end(`${out.join('\n')}\n`)
}).listen(Number(process.argv[2]), '127.0.0.1')
