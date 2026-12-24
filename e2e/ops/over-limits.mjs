#!/usr/bin/env node
// What a tenant that passes its limits is told, what goes on working, and how it gets out again.
//
//   node e2e/ops/over-limits.mjs --url <origin> | --url-file <f>  --owner-key-file <f>
//
// It lowers the tenant's own limits for some minutes, so give it a tenant nobody else uses
// (deploy/bootstrap.mjs --key-file <f>), never one the end-to-end suites share. It puts the limits back.
import { readFileSync } from 'node:fs'
import { parseArgs } from 'node:util'

const { values: a } = parseArgs({ options: { url: { type: 'string' }, 'url-file': { type: 'string' }, 'owner-key-file': { type: 'string' } } })
process.env.VIZ_E2E_URL = new URL(a.url ?? readFileSync(a['url-file'], 'utf8').trim()).origin
process.env.VIZ_E2E_KEY_FILE = a['owner-key-file']
const { attrs, cleanup, eventually, http, mint, ns, ok, onCleanup, otlp, prom, redact, remoteWrite, runId, sleep, target } = await import('../lib/viz.mjs')

const say = (what, r) => console.log(redact(`${what}: ${r.status}${r.headers.get('retry-after') ? `, Retry-After ${r.headers.get('retry-after')}` : ''}${r.text ? `: ${r.text.trim().slice(0, 420)}` : ''}`))
const owner = target().owner
const limits = async () => ok(await http('GET', '/api/v1/control/settings/limits', { key: owner }), 200).json
const put = async (value) => ok(await http('PUT', '/api/v1/control/settings/limits', { key: owner, json: { value } }), 200).json
try {
  const was = await limits()
  console.log(`limits before: ${JSON.stringify(was.value ?? was)}`)
  // A limits record cannot be removed again, only replaced: a tenant that had none gets the defaults, written out.
  onCleanup('the limits', () => put(was.value ?? was.effective))
  const { key } = await mint(['write', 'read'])
  const series = (from, n, t) => Array.from({ length: n }, (_, i) => ({ labels: { __name__: 'ops_limit', run: runId, i: String(from + i) }, samples: [[t, 1]] }))

  // Series that are there before the limit is lowered: they must go on working under it.
  ok(await remoteWrite(key, series(0, 300, Date.now())), 204)
  await put({ ...(was.value ?? {}), active_series: 400 })
  // New series every time: those let in before the limit arrives are active, and go on being accepted.
  let next = 1000
  const refused = await eventually('a refusal for the active-series limit', async () => {
    const r = await remoteWrite(key, series(next, 100, Date.now()))
    next += 100
    return r.status !== 204 && r
  }, { within: 150_000, every: 3_000 })
  console.log(`the lowered limit was enforced ${Math.round(refused.ms / 1000)} s after it was set; ${next - 1100} series more than before had been let in by then`)
  say('100 new series over a limit of 400', refused.value)
  say('the 300 series that were there first', await remoteWrite(key, series(0, 300, Date.now())))
  await sleep(1000)
  console.log(`series stored in all: ${(await prom.query(key, `count(ops_limit{run="${runId}"})`)).result[0]?.value[1]}`)
  const o = await otlp(key, 'metrics', { resourceMetrics: [{ resource: { attributes: attrs({ 'service.name': `limit-${runId}` }) }, scopeMetrics: [{ metrics: Array.from({ length: 5 }, (_, i) => ({ name: `ops_limit_otlp_${i}`, gauge: { dataPoints: [{ timeUnixNano: ns(Date.now()), asDouble: 1 }] } })) }] }] })
  say('five new series by OTLP', o)

  await put({ ...(was.value ?? {}), log_ingest_bytes_per_second: 2000 })
  const line = 'x'.repeat(1000)
  const push = (n) => otlp(key, 'logs', { resourceLogs: [{ resource: { attributes: attrs({ 'service.name': `limit-${runId}` }) }, scopeLogs: [{ logRecords: Array.from({ length: n }, () => ({ timeUnixNano: ns(Date.now()), body: { stringValue: line } })) }] }] })
  const slow = await eventually('a refusal for the log rate', async () => {
    const r = await push(50)
    return r.status !== 200 && r
  }, { within: 90_000, every: 1_000 })
  console.log(`the log rate was enforced ${Math.round(slow.ms / 1000)} s after it was set`)
  say('50 KB of logs over a rate of 2,000 bytes/s', slow.value)
  const wait = Number(slow.value.headers.get('retry-after'))
  await sleep(wait * 1000)
  say(`the same again after its Retry-After (${wait} s)`, await push(50))
  say('one small line', await push(1))
  for (const path of ['/api/v1/status/tsdb', '/api/v1/status/cardinality']) {
    const r = await http('GET', path, { key })
    console.log(redact(`${path}: ${r.status}: names the limit: ${/limit/i.test(r.text)}; ${r.text.slice(0, 200)}`))
  }
} catch (e) {
  console.error(redact(e.stack))
  process.exitCode = 1
} finally {
  await cleanup()
  console.log(`limits after: ${JSON.stringify((await limits()).value)}`)
}
