// The slow half of the control plane: a key can only be made to end five minutes ahead, so its end at
// every API takes about seven minutes to see, and fifty proposals are fifty requests. Safe to run
// beside other suites. (ING-06 has the end of a key for Remote Write alone.)
import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { cleanup, ok, runId, sleep } from '../lib/viz.mjs'
import { apis, bearer, closeAtEnd, control, current, keyOf, makeDashboard, makeKey, small, titled, wholeList } from '../lib/control.mjs'

after(cleanup)

const S = 1_000

test('CTL-110 a key with an end works at every API until then, and at none 60 s after it', { timeout: 10 * 60 * S }, async () => {
  const expiresAt = Date.now() + 5 * 60 * S + 10 * S // at least five minutes ahead
  const { key, secret } = await makeKey('ends', ['write', 'read', 'monitors:read'], { expiresAt: new Date(expiresAt).toISOString() })
  assert.equal(Date.parse(key.expiresAt), expiresAt)
  const ask = async (name) => ({ name, at: Date.now(), status: (await apis[name](bearer(secret))).status })
  const refused = (a) => a.status === 401
  await Promise.all(Object.keys(apis).map(async (name) => {
    while (Date.now() < expiresAt - 5 * S) {
      const a = await ask(name)
      if (Date.now() < expiresAt) assert.ok(!refused(a), `${name} refused the key ${Math.round((expiresAt - a.at) / S)} s before its end`)
      await sleep(10 * S)
    }
    // From here every answer counts: one machine that still takes the key after 60 s is one too many.
    const taken = []
    while (Date.now() < expiresAt + 90 * S) {
      const a = await ask(name)
      if (!refused(a)) taken.push((a.at - expiresAt) / S)
      await sleep(1.5 * S)
    }
    assert.ok(taken.every((s) => s <= 60), `${name} took the key until ${Math.max(...taken).toFixed(1)} s after its end`)
  }))
  assert.equal(ok(await control('GET', `/keys/${key.id}`), 200).json.key.expired, true)
  const again = await control('POST', `/keys/${key.id}/rotate`, { json: {} })
  assert.deepEqual([again.status, again.json.code], [409, 'key-expired'], 'a new secret for it would not work either')
})

test('CTL-111 a dashboard may have 50 open proposals; the next is refused with 409 and what to do, and one that is closed makes room', async () => {
  const agent = await keyOf('agent', 'dashboards:write')
  const { id } = await makeDashboard('fifty')
  const { revision } = await current(id)
  const ask = (i) => control('PATCH', `/dashboards/${id}`, { key: agent.key, json: { baseRevision: revision, ops: titled(`Title ${i}`), message: `number ${i}` } })
  const open = []
  for (let i = 0; i < 50; i++) {
    const { proposal } = ok(await ask(i), 202).json
    open.push(closeAtEnd(proposal.id))
  }
  const listed = await wholeList('/proposals', { status: 'open', dashboard: id, limit: 20 })
  assert.deepEqual(listed.items.map((p) => p.id), [...open].reverse())
  const over = await ask('over')
  assert.deepEqual([over.status, over.json.code], [409, 'too-many-proposals'])
  assert.match(over.json.detail, /\b50\b/)
  assert.ok(over.json.fix.length > 10)
  // Another dashboard is not touched by it.
  const other = ok(await control('POST', '/proposals', { key: agent.key, json: { spec: small(`beside_${runId}`), message: 'm' } }), 202).json
  closeAtEnd(other.proposal.id)
  ok(await control('POST', `/proposals/${open[0]}/decline`, { json: { reason: 'make room' } }), 200)
  closeAtEnd(ok(await ask('again'), 202).json.proposal.id)
})
