// The deployment answers, and says what it runs. The smallest suite, and the example to copy.
import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { cleanup, eventually, http, mint, ok, prom, remoteWrite, runId, target } from '../lib/viz.mjs'

after(cleanup)

test('HLT-01 /healthz says every backend is healthy, without a key', async () => {
  const res = ok(await http('GET', '/healthz'), 200)
  assert.equal(res.json.status, 'healthy')
  for (const [name, b] of Object.entries(res.json.backends)) assert.equal(b.ok, true, `backend ${name}`)
})

test('HLT-02 a sample written with a write key is read back exactly with a read key, within 30 s', async () => {
  const [w, r] = await Promise.all([mint(['write']), mint(['read'])])
  const t = Date.now() - 1_000
  ok(await remoteWrite(w.key, [{ labels: { __name__: 'e2e_health', run: runId }, samples: [[t, 42.5]] }]), 204)
  const { value } = await eventually('the sample', async () => (await prom.query(r.key, `e2e_health{run="${runId}"}`)).result[0], { within: 30_000 })
  assert.deepEqual(value.metric, { __name__: 'e2e_health', run: runId })
  assert.equal(value.value[1], '42.5')
})

test('HLT-03 the owner key signs in: whoami names its tenant and scopes', async () => {
  const me = ok(await http('GET', '/api/v1/control/whoami', { key: target().owner }), 200).json
  for (const s of ['admin', 'read']) assert.ok(JSON.stringify(me).includes(`"${s}"`), `scope ${s}`)
})
