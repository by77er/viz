// Sends one body many times, one after another, and prints the answers and how long they took. The time a
// Worker spent on them is Cloudflare's to say (analytics for the window this prints); here it is the client's.
//
//   node ../../edge/bench/memory.mjs --dump bodies/ "realistic histograms" "realistic metrics"
//   node post.mjs URL HEADERS_FILE N FILE [FILE ...]
//
// The bodies carry the time they were made, so they are refused an hour later. Sent again, a body makes the
// same batches, which the shards recognise: the decoding is repeated and nothing more is stored.
import { readFileSync } from 'node:fs'
import { basename } from 'node:path'
import { gzipSync } from 'node:zlib'

const [url, file, times, ...bodies] = process.argv.slice(2)
if (!bodies.length) throw new Error('usage: node post.mjs URL HEADERS_FILE N FILE …')
const headers = Object.fromEntries(readFileSync(file, 'utf8').split('\n').filter((l) => l.includes(':')).map((l) => [l.slice(0, l.indexOf(':')).trim(), l.slice(l.indexOf(':') + 1).trim()]))
const utc = () => new Date().toISOString().slice(11, 19)

for (const path of bodies) {
  const raw = readFileSync(path)
  const body = gzipSync(raw)
  const type = raw[0] === 0x7b ? 'application/json' : 'application/x-protobuf'
  const from = utc()
  const ms = []
  const answers = new Map()
  for (let i = 0; i < Number(times); i++) {
    const t = performance.now()
    const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': type, 'Content-Encoding': 'gzip', ...headers }, body })
    const text = Buffer.from(await res.arrayBuffer()).toString('utf8').replace(/[^\x20-\x7e]+/g, ' ').trim()
    ms.push(performance.now() - t)
    const answer = `${res.status}${text && text !== '{}' ? ` ${text.slice(0, 200)}` : ''}`
    answers.set(answer, (answers.get(answer) ?? 0) + 1)
  }
  ms.sort((a, b) => a - b)
  const at = (q) => Math.round(ms[Math.min(ms.length - 1, Math.floor(q * ms.length))])
  console.log(`${basename(path)}: ${raw.length} bytes, gzip ${body.length}; ${from} to ${utc()} UTC; client ms p50 ${at(0.5)}, p90 ${at(0.9)}, max ${at(1)}`)
  for (const [answer, n] of answers) console.log(`  ${n} × ${answer}`)
}
