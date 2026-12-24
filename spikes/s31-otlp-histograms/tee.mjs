// Passes every OTLP metrics request on to several receivers, byte for byte, so that what they store can
// differ only by the receiver.
//
//   node tee.mjs PORT DIR NAME=URL[,HEADERS_FILE] [NAME=URL[,HEADERS_FILE] ...]
//
// The sender posts to http://127.0.0.1:PORT/v1/metrics and gets the first receiver's answer. HEADERS_FILE
// holds `Name: value` lines (a key is never on a command line; mode 0600). DIR gets every body
// (0001.pb, 0002.json, …) and answers.ndjson: what each receiver answered.
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'

const [port, dir, ...targets] = process.argv.slice(2)
if (!targets.length) throw new Error('usage: node tee.mjs PORT DIR NAME=URL[,HEADERS_FILE] …')
mkdirSync(dir, { recursive: true })
const receivers = targets.map((t) => {
  const [name, rest] = [t.slice(0, t.indexOf('=')), t.slice(t.indexOf('=') + 1)]
  const [url, file] = rest.split(',')
  const headers = file ? Object.fromEntries(readFileSync(file, 'utf8').split('\n').filter((l) => l.includes(':')).map((l) => [l.slice(0, l.indexOf(':')).trim(), l.slice(l.indexOf(':') + 1).trim()])) : {}
  return { name, url, headers }
})

/** The message in a partial_success, whether protobuf or JSON (ExportMetricsServiceResponse { 1: { 1: rejected, 2: message } }). */
function partial(type, bytes) {
  if (bytes.length === 0) return null
  if (type.includes('json')) return JSON.parse(bytes.toString() || '{}').partialSuccess ?? null
  const text = bytes.toString('latin1')
  let p = 0
  const varint = () => {
    let v = 0
    for (let shift = 1; ; shift *= 128) {
      const b = bytes[p++]
      v += (b & 127) * shift
      if (b < 128) return v
    }
  }
  if (bytes[p++] !== 0x0a) return text
  const end = varint() + p
  const out = {}
  while (p < end) {
    const tag = varint()
    if (tag === 0x08) out.rejectedDataPoints = varint()
    else if (tag === 0x12) {
      const n = varint()
      out.errorMessage = bytes.toString('utf8', p, p + n)
      p += n
    } else return text
  }
  return out
}

let n = 0
createServer(async (req, res) => {
  const chunks = []
  for await (const c of req) chunks.push(c)
  const body = Buffer.concat(chunks)
  const type = req.headers['content-type'] ?? ''
  const encoding = req.headers['content-encoding']
  const id = String(++n).padStart(4, '0')
  writeFileSync(join(dir, `${id}.${type.includes('json') ? 'json' : 'pb'}${encoding ? `.${encoding}` : ''}`), body)
  const answers = await Promise.all(receivers.map(async ({ name, url, headers }) => {
    try {
      const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': type, ...(encoding ? { 'Content-Encoding': encoding } : {}), ...headers }, body })
      const bytes = Buffer.from(await r.arrayBuffer())
      return { name, status: r.status, type: r.headers.get('content-type') ?? '', retryAfter: r.headers.get('retry-after'), bytes }
    } catch (e) {
      return { name, status: 0, type: 'text/plain', retryAfter: null, bytes: Buffer.from(String(e.cause ?? e)) }
    }
  }))
  appendFileSync(join(dir, 'answers.ndjson'), `${JSON.stringify({ id, bytes: body.length, answers: answers.map((a) => ({ name: a.name, status: a.status, partial: a.status === 200 ? partial(a.type, a.bytes) : a.bytes.toString('utf8').slice(0, 500) })) })}\n`)
  const first = answers[0]
  res.writeHead(first.status || 503, { 'Content-Type': first.type, ...(first.retryAfter ? { 'Retry-After': first.retryAfter } : {}) })
  res.end(first.bytes)
}).listen(Number(port), '127.0.0.1', () => console.log(`tee on ${port} to ${receivers.map((r) => r.name).join(', ')}`))
