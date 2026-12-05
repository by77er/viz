// D83, deploy/lib/owner.mjs without a Worker: what bootstrap does when control lags, refuses or
// does not answer. (gateway/test/owner.test.ts runs the same code against control's real Tenant.)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { FIRST_KEY_NAME, makeOwnerKey, OWNER_NAME, OWNER_SCOPES } from '../lib/owner.mjs'

const FIRST = 'viz_FIRSTxxxxxxxxxxx_firstsecret'
const OWNER = 'viz_OWNERxxxxxxxxxxx_ownersecret'

/** A control plane that knows two keys, answers as control does, and can be told to lag or fail. */
function fakeControl({ lag = 0, createStatus = 201, deleteStatus = 200, whoamiScopes = [...OWNER_SCOPES], whoamiStatus = 200, whoamiTenant = 't', down = false, hang = false } = {}) {
  const calls = []
  let seen = 0
  const fetchFn = async (url, init) => {
    if (down) throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } })
    if (hang) {
      // AbortSignal.timeout's timer does not keep Node's loop alive; a request in flight would (a socket).
      const socket = setTimeout(() => {}, 10_000)
      return new Promise((_r, reject) => init.signal.addEventListener('abort', () => (clearTimeout(socket), reject(init.signal.reason))))
    }
    const u = new URL(url)
    const auth = init.headers.Authorization
    const body = init.body ? JSON.parse(init.body) : undefined
    calls.push({ method: init.method, path: u.pathname, auth: auth === `Bearer ${FIRST}` ? 'first' : auth === `Bearer ${OWNER}` ? 'owner' : 'other', body })
    const json = (status, b) => new Response(JSON.stringify(b), { status, headers: { 'Content-Type': 'application/json' } })
    if (u.pathname.endsWith('/keys') && init.method === 'POST') {
      if (createStatus === 0) throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } })
      if (createStatus === 502) return json(502, { status: 'error', error: 'control did not answer; retry' })
      if (createStatus !== 201) return json(createStatus, { code: 'too-many-keys', detail: 'This tenant already has 100 keys.' })
      return json(201, { key: { id: 'k_owner', name: body.name, scopes: body.scopes }, secret: OWNER, shownOnce: true })
    }
    if (init.method === 'DELETE') {
      // The owner key is new: KV may not know it yet.
      if (seen++ < lag) return json(401, { code: 'unauthenticated', detail: 'The API key is missing, malformed, unknown, disabled or expired.' })
      if (deleteStatus === 0) throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } })
      if (deleteStatus !== 200) return json(deleteStatus, { code: 'last-admin-key', detail: 'Cannot delete the last enabled key with the admin scope.' })
      return json(200, { deleted: u.pathname.split('/').pop() })
    }
    if (u.pathname.endsWith('/whoami')) return whoamiStatus === 200 ? json(200, { tenant: whoamiTenant, name: OWNER_NAME, scopes: whoamiScopes }) : json(whoamiStatus, { status: 'error', error: 'control did not answer; retry' })
    return json(404, { code: 'not-found' })
  }
  return { fetchFn, calls }
}
/** Runs makeOwnerKey against a fake, and checks, for every run, that no note holds any part of a key (review d83-keys, m-6). */
async function run(fake, over = {}) {
  const r = await makeOwnerKey({ base: 'https://viz.example', firstKey: FIRST, firstKeyId: 'k_first', tenant: 't', fetchFn: fake.fetchFn, sleep: async () => {}, ...over })
  for (const n of r.notes) {
    assert.doesNotMatch(n, /viz_/)
    assert.doesNotMatch(n, /firstsecret|ownersecret|FIRSTx|OWNERx/)
  }
  return r
}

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

test('the owner key is handed over the moment it exists, before the delete and whoami', async () => {
  const fake = fakeControl()
  const handed = []
  const r = await run(fake, { onOwnerKey: async (k) => handed.push({ key: k, callsBefore: fake.calls.length }) })
  assert.equal(r.key, OWNER)
  assert.deepEqual(handed, [{ key: OWNER, callsBefore: 1 }])
})

test('whoami not answering: the scopes are not confirmed (null), and the note says so', async () => {
  const r = await run(fakeControl({ whoamiStatus: 502 }))
  assert.equal(r.key, OWNER)
  assert.equal(r.scopes, null)
  assert.equal(r.notes.length, 1)
  assert.match(r.notes[0], /whoami did not answer.*HTTP 502.*not confirmed/)
})

test('an answer with no key id leaves the first key, and says so', async () => {
  const fake = fakeControl()
  const r = await run(fake, { firstKeyId: null })
  assert.equal(r.removedFirst, false)
  assert.equal(fake.calls.filter((c) => c.method === 'DELETE').length, 0)
  assert.match(r.notes[0], /named no key id.*first key.*was left/)
})

test('a lost answer to the create says an owner key may exist; a lost answer to the delete says the first key may be gone', async () => {
  for (const createStatus of [0, 502]) {
    const r = await run(fakeControl({ createStatus }))
    assert.equal(r.key, FIRST)
    assert.match(r.notes[0], /may still have made a key named "owner"/)
  }
  const refused = await run(fakeControl({ createStatus: 409 }))
  assert.doesNotMatch(refused.notes[0], /may still have made/)
  const d = await run(fakeControl({ deleteStatus: 0 }))
  assert.equal(d.removedFirst, false)
  assert.match(d.notes[0], /no clear answer.*may or may not be gone/)
})

test('every request has a timeout: a control plane that never answers is given up on', async () => {
  const r = await run(fakeControl({ hang: true }), { timeoutMs: 20 })
  assert.equal(r.key, FIRST)
  assert.match(r.notes[0], /no answer in 0\.02 s/)
})

test('a whoami for another tenant is said (a --url that points at another deployment)', async () => {
  const r = await run(fakeControl({ whoamiTenant: 'someone-else' }))
  assert.match(r.notes[0], /belongs to tenant someone-else, not t/)
})
