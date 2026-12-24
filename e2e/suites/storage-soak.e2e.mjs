// The slow half of storage.e2e.mjs, up to thirteen minutes: a tenant that sends next to nothing. Its
// rows leave the buffer because the oldest one there is ten minutes old, not because the buffer is
// full, and every answer on the way holds each of them once.
//
// The ten minutes are the oldest row's of the whole buffer: in a tenant somebody else is sending to,
// these rows leave sooner, with the others. Then this still checks every answer and the upper bound,
// but not the wait itself; the times it prints say which it was.
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { cleanup, eventually, lokiPush, mint, ns, otlp, runId, remoteWrite, sleep } from '../lib/viz.mjs'
import { deliver, entriesOf, hexOf, quietTime, read, samplesOf, traceOf, valueOf } from '../lib/storage.mjs'

after(cleanup)

const MIN = 60_000
let w // a write key
let r // a read key
before(async () => {
  ;[w, r] = (await Promise.all([mint(['write']), mint(['read'])])).map((k) => k.key)
})

test('STO-12 a handful of samples, log lines and spans is written to files by itself within about ten minutes, and no answer meanwhile misses or doubles one', async (t) => {
  const search = (from, to, q) => read('/api/search', r, { q, limit: 20, start: Math.floor(from / 1000), end: Math.ceil(to / 1000) })
  const hours = [16, 20] // storage.e2e.mjs, which may run beside this, uses 8 to 12
  const logsAt = await quietTime('log lines', (at) => entriesOf(r, '{service_name=~"e2e-sto-.+"}', ns(at - MIN), ns(at + MIN)), hours)
  const spansAt = await quietTime('spans', (at) => search(at, at + MIN, '{}'), hours)
  const metricsAt = Date.now() - 30 * MIN

  const samples = [0, 1, 2, 3].map((i) => [metricsAt + i * MIN, valueOf(`${runId}/few/${i}`)])
  const lines = [0, 1, 2].map((i) => [ns(logsAt + i * 1000), `few ${i} ${runId}`])
  const id = hexOf(`${runId}/few`, 32)
  const spans = [0, 1].map((i) => ({ traceId: id, spanId: hexOf(`${id}${i}`, 16), name: `few ${i}`, kind: 1, startTimeUnixNano: ns(spansAt + i * 1000), endTimeUnixNano: ns(spansAt + i * 1000 + 5) }))
  const sent = Date.now()
  await deliver(() => remoteWrite(w, [{ labels: { __name__: 'e2e_sto_few', run: runId }, samples }]), 204)
  await deliver(() => lokiPush(w, [{ stream: { service_name: 'e2e-sto-few', run: runId }, values: lines }]), 204)
  await deliver(() => otlp(w, 'traces', { resourceSpans: [{ resource: { attributes: [{ key: 'service.name', value: { stringValue: 'e2e-sto-few' } }] }, scopeSpans: [{ spans }] }] }), 200)

  const looks = {
    samples: async () => {
      const g = await samplesOf(r, `e2e_sto_few{run="${runId}"}`, 'run', { at: metricsAt + 10 * MIN })
      return { ...g, exact: g.rows === 4 && samples.every(([at, v]) => g.series.get(runId).get(at) === v) }
    },
    'log lines': async () => {
      const g = await entriesOf(r, `{service_name="e2e-sto-few", run="${runId}"}`, ns(logsAt), ns(logsAt + MIN))
      return { ...g, exact: g.entries.length === 3 && lines.every(([ts, l]) => g.entries.some((e) => e.ts === ts && e.line === l)) }
    },
    spans: async () => {
      // The search says where the rows are; the trace itself is compared whole.
      const g = await search(spansAt, spansAt + MIN, '{ resource.service.name = "e2e-sto-few" }')
      const got = await traceOf(r, id)
      return { ...g, exact: got.rows === 2 && spans.every((s) => got.spans.get(s.spanId)?.start === s.startTimeUnixNano && got.spans.get(s.spanId)?.name === s.name) }
    },
  }
  await Promise.all(
    Object.entries(looks).map(async ([what, look]) => {
      const { value } = await eventually(`the ${what}`, async () => { const g = await look(); return g.exact && g }, { within: 30_000 })
      assert.ok(value.buffered > 0, `${what}: read from the buffer`)
      let polls = 0
      for (;;) {
        const g = await look()
        const age = (Date.now() - sent) / 1000
        polls++
        assert.ok(g.exact, `${what}: an answer ${Math.round(age)} s after they were sent is not what was sent (${g.buffered} batches buffered, ${g.files} files read)`)
        if (g.buffered === 0 && g.files > 0) {
          t.diagnostic(`${what}: in files ${Math.round(age)} s after they were sent; ${polls} answers on the way, all exact`)
          break
        }
        // design/DESIGN.md §4.3: a small tenant's oldest row waits ten minutes; the write to files follows from a queue.
        assert.ok(age < 12 * 60, `${what}: still in the buffer ${Math.round(age)} s after they were sent`)
        await sleep(age < 9.5 * 60 ? 10_000 : 1_000)
      }
    }),
  )
})
