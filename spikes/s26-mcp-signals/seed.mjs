#!/usr/bin/env node
// Sends the data of this spike to a stage, as a collector would, with a key that may only write.
//
//   node spikes/s26-mcp-signals/seed.mjs --url-file <file> --key-file <file> [--only large,lines,incident]
//
// 1. large: one trace of 5,000 spans, five hours ago.
// 2. lines: 100,000 log lines of one service, over the hour from four to three hours ago.
// 3. incident: the 55 minutes that have just ended, of a shop in which one dependency starts to fail
//    (mcp/test/incident.ts tells the story). 55 because edge takes metrics up to an hour old.
//
// Both files hold one line and are read here, so that neither the key nor the address stands on a
// command line. Prints what was sent and how long it took, never the address.
import { readFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { gzipSync } from 'node:zlib'
import { remoteWriteBody } from '../../deploy/lib/prw.mjs'
import { incident, largeTrace, manyLines } from '../../mcp/test/incident.ts'

const { values: a } = parseArgs({ options: { 'url-file': { type: 'string' }, 'key-file': { type: 'string' }, only: { type: 'string', default: 'large,lines,incident' } } })
const url = readFileSync(a['url-file'], 'utf8').trim()
const key = readFileSync(a['key-file'], 'utf8').trim()
if (/(?:^|\.)bitcru\.sh$/.test(new URL(url).hostname)) throw new Error('this writes made-up data: not to production')
const wanted = new Set(a.only.split(','))
const HOUR = 3_600_000
const now = Date.now()
const iso = (ms) => new Date(ms).toISOString()

async function post(path, body, headers) {
  for (let i = 0; ; i++) {
    const res = await fetch(url + path, { method: 'POST', headers: { Authorization: `Bearer ${key}`, ...headers }, body, signal: AbortSignal.timeout(60_000) })
    const text = await res.text()
    if (res.ok) {
      if (/rejected/i.test(text)) throw new Error(`${path}: ${text.slice(0, 300)}`)
      return
    }
    // A new stream being registered, or backpressure: sent again whole, as a collector does.
    if (![429, 503].includes(res.status) || i > 60) throw new Error(`${path}: ${res.status} ${text.slice(0, 300)}`)
    await new Promise((r) => setTimeout(r, Number(res.headers.get('Retry-After') ?? 1) * 1000))
  }
}
const otlp = (signal, x) => post(`/v1/${signal}`, gzipSync(JSON.stringify(x)), { 'Content-Type': 'application/json', 'Content-Encoding': 'gzip' })
const timed = async (what, fn) => {
  const t = performance.now()
  await fn()
  console.log(`${iso(Date.now())} sent ${what} in ${((performance.now() - t) / 1000).toFixed(1)} s`)
}

if (wanted.has('large')) {
  const x = largeTrace({ at: now - 5 * HOUR })
  await timed(`one trace of 5,000 spans: ${x.traceId} of ${x.service}, at ${iso(now - 5 * HOUR)}`, async () => {
    for (const t of x.traces) await otlp('traces', t)
  })
}
if (wanted.has('lines')) {
  const start = Math.floor((now - 4 * HOUR) / 60_000) * 60_000
  const x = manyLines({ start, minutes: 60, lines: 100_000 })
  await timed(`100,000 lines of ${x.service}, ${x.errors} of them errors, from ${iso(start)} to ${iso(start + HOUR)}`, async () => {
    for (const l of x.logs) await otlp('logs', l)
  })
}
if (wanted.has('incident')) {
  const x = incident({ end: Math.floor(Date.now() / 60_000) * 60_000, minutes: 55 })
  await timed(`${x.series.length} series, ${x.facts.spans} spans, ${x.facts.records} log records and ${x.facts.accessLines} access lines, from ${iso(x.start)} to ${iso(x.end)}; payments 1.43.0 since ${iso(x.badFrom)}`, async () => {
    await post('/api/v1/write', remoteWriteBody(x.series), { 'Content-Type': 'application/x-protobuf', 'Content-Encoding': 'snappy', 'X-Prometheus-Remote-Write-Version': '0.1.0' })
    for (const t of x.traces) await otlp('traces', t)
    for (const l of x.logs) await otlp('logs', l)
    await post('/loki/api/v1/push', JSON.stringify({ streams: x.push }), { 'Content-Type': 'application/json' })
  })
}
