// D83, deploy/lib/owner.mjs without a Worker: what bootstrap does when control lags, refuses or
// does not answer. (gateway/test/owner.test.ts runs the same code against control's real Tenant.)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { FIRST_KEY_NAME, makeOwnerKey, OWNER_NAME, OWNER_SCOPES } from '../lib/owner.mjs'

const FIRST = 'viz_FIRSTxxxxxxxxxxx_firstsecret'
const OWNER = 'viz_OWNERxxxxxxxxxxx_ownersecret'

/** A control plane that knows two keys, answers as control does, and can be told to lag or fail. */
function fakeControl({ lag = 0, createStatus = 201, deleteStatus = 200, whoamiScopes = [...OWNER_SCOPES], down = false } = {}) {
  const calls = []
  let seen = 0
  const fetchFn = async (url, init) => {
    if (down) throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } })
    const u = new URL(url)
    const auth = init.headers.Authorization
    const body = init.body ? JSON.parse(init.body) : undefined
    calls.push({ method: init.method, path: u.pathname, auth: auth === `Bearer ${FIRST}` ? 'first' : auth === `Bearer ${OWNER}` ? 'owner' : 'other', body })
    const json = (status, b) => new Response(JSON.stringify(b), { status, headers: { 'Content-Type': 'application/json' } })
    if (u.pathname.endsWith('/keys') && init.method === 'POST') {
      if (createStatus !== 201) return json(createStatus, { code: 'too-many-keys', detail: 'This tenant already has 100 keys.' })
      return json(201, { key: { id: 'k_owner', name: body.name, scopes: body.scopes }, secret: OWNER, shownOnce: true })
    }
    if (init.method === 'DELETE') {
      // The owner key is new: KV may not know it yet.
      if (seen++ < lag) return json(401, { code: 'unauthenticated', detail: 'The API key is missing, malformed, unknown, disabled or expired.' })
      if (deleteStatus !== 200) return json(deleteStatus, { code: 'last-admin-key', detail: 'Cannot delete the last enabled key with the admin scope.' })
      return json(200, { deleted: u.pathname.split('/').pop() })
    }
    if (u.pathname.endsWith('/whoami')) return json(200, { tenant: 't', name: OWNER_NAME, scopes: whoamiScopes })
    return json(404, { code: 'not-found' })
  }
  return { fetchFn, calls }
}
const run = (fake, over = {}) => makeOwnerKey({ base: 'https://viz.example', firstKey: FIRST, firstKeyId: 'k_first', fetchFn: fake.fetchFn, sleep: async () => {}, ...over })

test('makes the owner key with the first key, removes the first key with the owner key, and asks whoami', async () => {
  const fake = fakeControl()
  const r = await run(fake)
  assert.deepEqual(r, { key: OWNER, scopes: [...OWNER_SCOPES], keyId: 'k_owner', removedFirst: true, notes: [] })
  assert.deepEqual(fake.calls.map((c) => `${c.method} ${c.path} ${c.auth}`), ['POST /api/v1/control/keys first', 'DELETE /api/v1/control/keys/k_first owner', 'GET /api/v1/control/whoami owner'])
  assert.deepEqual(fake.calls[0].body, { name: 'owner', scopes: ['admin', 'read', 'dashboards:read', 'monitors:read', 'monitors:ack'], kind: 'key' })
  // control refuses a delete without the key's exact name (confirmName).
  assert.deepEqual(fake.calls[1].body, { confirmName: FIRST_KEY_NAME })
})

test('a 401 while KV has not seen the owner key is asked again, up to the deadline', async () => {
  const fake = fakeControl({ lag: 3 })
  const r = await run(fake)
  assert.equal(r.removedFirst, true)
  assert.equal(fake.calls.filter((c) => c.method === 'DELETE').length, 4)
  // Past the deadline, the 401 is the answer: the owner key is still handed over, with a note.
  let t = 0
  const late = await run(fakeControl({ lag: 99 }), { now: () => (t += 50_000) })
  assert.equal(late.key, OWNER)
  assert.equal(late.removedFirst, false)
  assert.match(late.notes[0], /could not be removed \(HTTP 401 unauthenticated.*delete it in Settings/)
})

test('if the owner key cannot be made, the first key is handed over and the note says it cannot sign in', async () => {
  const r = await run(fakeControl({ createStatus: 409 }))
  assert.equal(r.key, FIRST)
  assert.deepEqual(r.scopes, ['admin'])
  assert.match(r.notes[0], /HTTP 409 too-many-keys.*cannot sign in to the web app/)
})

test('control not answering at all never loses the first key, and no note holds a key', async () => {
  const r = await run(fakeControl({ down: true }))
  assert.equal(r.key, FIRST)
  assert.match(r.notes[0], /no answer \(ECONNREFUSED\)/)
  for (const n of r.notes) assert.doesNotMatch(n, /viz_/)
})

test('a refused delete and a key without read are both said', async () => {
  const r = await run(fakeControl({ deleteStatus: 409, whoamiScopes: ['admin'] }))
  assert.equal(r.key, OWNER)
  assert.equal(r.removedFirst, false)
  assert.match(r.notes[0], /409 last-admin-key/)
  assert.match(r.notes[1], /lacks the read scope.*cannot sign in/)
})
