// The control plane as a person, a program and an agent use it: keys and scopes, dashboards with
// revisions and proposals, settings, the audit log, and the OpenAPI document as a contract.
//
// What this file changes, it changes on things of its own. Two more files hold the rest:
// control-tenant.e2e.mjs changes settings of the whole tenant and must run alone;
// control-soak.e2e.mjs waits minutes for changes to reach every service.
//
// The promises are those of docs/pages/50 (dashboards), 60 (keys and scopes), 65 (settings and
// audit), 70 (errors), and of the served /openapi.json. Findings (CTL-F…) and what was checked by
// hand are in design/reviews/platform-2026-12/control.md.
import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { cleanup, eventually, http, lokiPush, ok, onCleanup, otlp, runId, sleep, target } from '../lib/viz.mjs'
import {
  apis, auditOf, basic, bearer, closeAtEnd, CONTROL, control, current, deref, everything, exchanges, keyOf, makeDashboard, makeKey, openapi, propose, small, titled, UNKNOWN_KEY, wholeList,
} from '../lib/control.mjs'

after(cleanup)

const S = 1_000
const NOT_THERE = 'f'.repeat(32) // a revision no dashboard has

/** Asserts a refusal in the shape docs/errors-and-limits gives for the control plane, with a `fix` that says something. */
function refused(res, status, code, what = res.what) {
  assert.equal(res.status, status, `${what}: ${res.status} ${res.text.slice(0, 300)}`)
  assert.match(res.headers.get('content-type'), /^application\/problem\+json/, what)
  const p = res.json
  assert.equal(p.code, code, `${what}: ${p.detail}`)
  assert.equal(p.type, `https://viz.bitcru.sh/problems/${code}`, what)
  assert.ok(typeof p.title === 'string' && p.title, `${what}: title is ${JSON.stringify(p.title)}`)
  for (const f of ['detail', 'fix']) assert.ok(typeof p[f] === 'string' && p[f].length > 10, `${what}: ${f} is ${JSON.stringify(p[f])}`)
  return p
}
/** The keys of the tenant whose names carry this run's id. */
const ours = async () => (await wholeList('/keys', { limit: 200 })).items.filter((k) => k.name.includes(runId))
/** Skips a test about agents where someone has let agents apply. */
const agentsMayNotApply = async () => ok(await control('GET', '/settings/general'), 200).json.effective.agentsMayApply === false

// ───────────────────────── keys ─────────────────────────

test('CTL-01 a key of either kind is shown whole once, in the answer that makes it; after that only its public prefix is', async () => {
  const { name: me } = ok(await control('GET', '/whoami'), 200).json
  for (const kind of ['key', 'agent']) {
    const made = await makeKey(`once ${kind}`, ['read', 'dashboards:read'], { kind })
    assert.match(made.secret, /^viz_[A-Za-z0-9]{16}_[A-Za-z0-9]{40}$/)
    assert.equal(made.shownOnce, true)
    const k = made.key
    assert.deepEqual([k.name, k.kind, k.scopes, k.expiresAt, k.expired, k.disabled, k.rotatedAt, k.createdBy.name], [`ctl ${runId} once ${kind}`, kind, ['read', 'dashboards:read'], null, false, false, null, me])
    assert.equal(k.prefix, made.secret.slice(0, 20), 'the public part')
    const one = ok(await control('GET', `/keys/${k.id}`), 200)
    assert.deepEqual(one.json, { key: k })
    const listed = ok(await control('GET', '/keys', { query: { limit: 200 } }), 200)
    const audited = ok(await control('GET', '/audit', { query: { targetId: k.id } }), 200)
    for (const res of [one, listed, audited]) assert.ok(!res.text.includes(made.secret.slice(21)), `${res.what} shows the secret`)
  }
})

test('CTL-02 a new key whose answer says `"kv": "published"` is taken at once by every API it has a scope for', async () => {
  // The documentation gives 60 s and does not speak of `kv`. A key that says "pending" is another matter: CTL-F3.
  const { secret } = await makeKey('at once', ['write', 'read', 'monitors:read'])
  await Promise.all(Object.entries(apis).map(([name, ask]) => eventually(`${name} to take a new key`, async () => ok(await ask(bearer(secret)), 200, 204), { within: 5 * S })))
})

test('CTL-03 ingest, query, the monitors API and the control plane take the key as the password of Basic auth too', async () => {
  const { key } = await keyOf('key', 'write', 'read', 'monitors:read')
  for (const name of ['Remote Write', 'OTLP', 'Loki push', 'Prometheus', 'Loki', 'Tempo', 'monitors', 'control plane']) {
    const res = await apis[name](basic(key))
    assert.ok(res.status === 200 || res.status === 204, `${name}: ${res.status} ${res.text.slice(0, 200)}`)
  }
})

test('CTL-04 without a key, with an unknown one and with a wrong secret, every API answers 401 in its own documented shape', async () => {
  const { key } = await keyOf('key', 'write', 'read', 'monitors:read')
  const wrongSecret = key.slice(0, -4) + (key.endsWith('AAAA') ? 'BBBB' : 'AAAA')
  const plain = (r) => assert.ok(r.json === null && r.text.trim().length > 0, r.text)
  const shape = {
    'Remote Write': plain, 'Loki push': plain, Loki: plain, Tempo: plain,
    OTLP: (r) => assert.ok(Number.isInteger(r.json.code) && typeof r.json.message === 'string', r.text),
    Prometheus: (r) => assert.deepEqual([r.json.status, r.json.errorType, typeof r.json.error], ['error', 'unauthorized', 'string']),
    monitors: (r) => assert.deepEqual([r.json.error.code, typeof r.json.error.message], ['unauthorized', 'string']),
    'control plane': (r) => refused(r, 401, 'unauthenticated'),
    'agent JSON': (r) => assert.deepEqual([r.json.status, r.json.code, typeof r.json.title, typeof r.json.detail, typeof r.json.fix], [401, 'unauthenticated', 'string', 'string', 'string']), // its content type: CTL-84
    MCP: (r) => assert.deepEqual([r.json.jsonrpc, typeof r.json.error.message], ['2.0', 'string']),
  }
  for (const [name, ask] of Object.entries(apis)) {
    for (const headers of [{}, bearer(UNKNOWN_KEY), bearer(wrongSecret)]) {
      const res = await ask(headers)
      assert.equal(res.status, 401, `${name}: ${res.text.slice(0, 200)}`)
      assert.match(res.headers.get('www-authenticate'), /^Bearer /, name)
      shape[name](res)
    }
  }
})

test('CTL-05 a key name has 1 to 80 characters of any script, is trimmed, and is the only one of its name', async () => {
  const dry = (name) => control('POST', '/keys', { json: { name, scopes: ['read'], dryRun: true } })
  const pad = (n) => runId.padEnd(n, 'x')
  assert.equal(ok(await dry(pad(80)), 201).json.key.name, pad(80))
  for (const bad of [pad(81), '', '   ']) assert.equal(refused(await dry(bad), 422, 'invalid', JSON.stringify(bad)).field, 'name')
  const name = `Größe 漢字 🙂 "x" ${runId}`
  const made = await makeKey('unused', ['read'], { name: `  ${name} ` })
  assert.equal(made.key.name, name, 'trimmed, and otherwise as it was sent')
  assert.equal(ok(await control('GET', `/keys/${made.key.id}`), 200).json.key.name, name)
  for (const twin of [name, ` ${name}`]) refused(await dry(twin), 409, 'name-taken')
})

test('CTL-06 the names viz gives keys of its own, `service:…` and `oauth:…`, cannot be taken', async () => {
  for (const name of [`service:${runId}`, `oauth:${runId}`, ` service:viz-ruler/${runId}`]) {
    assert.equal(refused(await control('POST', '/keys', { json: { name, scopes: ['read'], dryRun: true } }), 422, 'invalid', name).field, 'name')
  }
})

test('CTL-07 what is wrong with a new key is said by field, with the fix, and no key is made', async () => {
  const name = `ctl ${runId} never made`
  const cases = [
    [{ scopes: ['read'] }, 'name', /"name" is required/],
    [{ name }, 'scopes', /"scopes"/],
    [{ name, scopes: [] }, 'scopes', /"scopes"/],
    [{ name, scopes: 'read' }, 'scopes', /"scopes"/],
    [{ name, scopes: ['read', 'reed'] }, 'scopes', /"scopes"/],
    [{ name, scopes: ['read'], kind: 'user' }, 'kind', /"kind"/],
    [{ name, scopes: ['read'], expires: '2027-01-01T00:00:00Z' }, 'expires', /"expires"/],
    [{ name, scopes: ['read'], expiresAt: new Date(Date.now() + 60 * S).toISOString() }, 'expiresAt', /"expiresAt"/],
    [{ name, scopes: ['read'], expiresAt: '2020-01-01T00:00:00Z' }, 'expiresAt', /"expiresAt"/],
    [{ name, scopes: ['read'], expiresAt: Date.now() + 86_400_000 }, 'expiresAt', /"expiresAt"/],
    [{ name, scopes: ['read'], expiresAt: '2099-01-01T00:00:00Z' }, 'expiresAt', /"expiresAt"/],
  ]
  for (const [json, field, says] of cases) {
    const p = refused(await control('POST', '/keys', { json }), 422, 'invalid', JSON.stringify(json))
    assert.match(p.detail, says, JSON.stringify(json))
    assert.equal(p.field, field, JSON.stringify(json))
    if (field === 'scopes') for (const scope of SCOPES) assert.ok(p.fix.includes(scope), `the fix does not name ${scope}`)
  }
  assert.deepEqual((await ours()).filter((k) => k.name === name), [])
  const soon = new Date(Date.now() + 6 * 60 * S).toISOString()
  assert.equal(ok(await control('POST', '/keys', { json: { name, scopes: ['read'], expiresAt: soon, dryRun: true } }), 201).json.key.expiresAt, soon)
})

test('CTL-08 `expiresAt` takes RFC 3339 and nothing else', { todo: 'CTL-F13: anything the JavaScript date parser takes is accepted: "2028", "Jan 5 2028", a date, a time with no zone' }, async () => {
  for (const expiresAt of ['2028', 'Jan 5 2028', '2028-01-05', '2028-01-05T00:00:00']) {
    const res = await control('POST', '/keys', { json: { name: `when ${runId}`, scopes: ['read'], expiresAt, dryRun: true } })
    assert.equal(res.status, 422, `${expiresAt} was read as ${res.json.key?.expiresAt}`)
  }
})

test('CTL-09 keys are listed page by page, oldest first, each once; a limit or a cursor that cannot be used is refused', async () => {
  await Promise.all([keyOf('key', 'read'), keyOf('key', 'dashboards:read'), keyOf('agent', 'read')])
  const paged = await wholeList('/keys', { limit: 2 })
  assert.ok(paged.pages >= 2 && paged.sizes.slice(0, -1).every((n) => n === 2), `pages of ${paged.sizes}`)
  assert.equal(new Set(paged.items.map((k) => k.id)).size, paged.items.length)
  const mine = (items) => items.filter((k) => k.name.includes(runId))
  assert.deepEqual(mine(paged.items), mine((await wholeList('/keys', { limit: 200 })).items))
  assert.ok(paged.items.every((k, i, all) => i === 0 || all[i - 1].createdAt <= k.createdAt))
  for (const limit of ['0', '201', '-1', '1.5', 'many']) refused(await control('GET', '/keys', { query: { limit } }), 400, 'bad-limit')
  const elsewhere = ok(await control('GET', '/audit', { query: { limit: 1 } }), 200).json.next
  for (const cursor of ['zzz', 'W10', elsewhere]) refused(await control('GET', '/keys', { query: { cursor } }), 400, 'bad-cursor')
  refused(await control('GET', '/keys/k_never'), 404, 'not-found')
})

test('CTL-10 a disabled key is refused by the control plane and MCP at once, stays in the list, and can be enabled again', async () => {
  const { key, secret } = await makeKey('stopped')
  ok(await apis['control plane'](bearer(secret)), 200)
  assert.equal(ok(await control('POST', `/keys/${key.id}/disable`), 200).json.key.disabled, true)
  for (const name of ['control plane', 'agent JSON', 'MCP']) assert.equal((await apis[name](bearer(secret))).status, 401, name)
  assert.equal(ok(await control('GET', `/keys/${key.id}`), 200).json.key.disabled, true)
  const again = ok(await control('POST', `/keys/${key.id}/enable`), 200).json.key
  assert.deepEqual(again, key, 'as it was before')
})

test('CTL-11 a rotation without an overlap gives a new id and secret, ends the old secret, and keeps everything else', async () => {
  const { key, secret } = await makeKey('rotated', ['read'], { kind: 'agent' })
  const r = ok(await control('POST', `/keys/${key.id}/rotate`), 200).json
  assert.match(r.secret, /^viz_[A-Za-z0-9]{16}_[A-Za-z0-9]{40}$/)
  assert.notEqual(r.secret.slice(0, 20), secret.slice(0, 20), 'a new id')
  const { prefix, rotatedAt, ...rest } = r.key
  assert.equal(prefix, r.secret.slice(0, 20))
  assert.ok(Math.abs(Date.parse(rotatedAt) - Date.now()) < 60 * S)
  assert.deepEqual({ ...rest, prefix: key.prefix, rotatedAt: null }, key)
  assert.equal(rest.previousSecretValidUntil, null)
  assert.equal((await apis['control plane'](bearer(secret))).status, 401, 'the old secret')
  await eventually('the new secret to work', async () => ok(await apis['control plane'](bearer(r.secret)), 200), { within: 120 * S })
})

test('CTL-12 with an overlap, the old secret and the new one work side by side in every API, and the answer says until when', async () => {
  const scopes = ['write', 'read', 'monitors:read']
  const first = await makeKey('overlapping', scopes)
  const at = Date.now()
  const r = ok(await control('POST', `/keys/${first.key.id}/rotate`, { json: { overlapSeconds: 3600 } }), 200).json
  assert.equal(r.overlapSeconds, 3600)
  assert.ok(Math.abs(Date.parse(r.key.previousSecretValidUntil) - at - 3_600_000) < 10 * S, r.key.previousSecretValidUntil)
  // A second rotation inside the first overlap ends neither of the two before it.
  const r2 = ok(await control('POST', `/keys/${first.key.id}/rotate`, { json: { overlapSeconds: 3600 } }), 200).json
  for (const secret of [first.secret, r.secret, r2.secret]) {
    await Promise.all(Object.entries(apis).map(([name, ask]) => eventually(`${name} to take each of the three secrets`, async () => ok(await ask(bearer(secret)), 200, 204), { within: 120 * S })))
  }
})

test('CTL-13 an overlap of 60 s, the shortest the documentation gives, keeps the old secret working', { todo: 'CTL-F2: the old secret stops at once, although the answer says it is valid for 60 s' }, async () => {
  const { key, secret } = await makeKey('short overlap') // not used before: a cached copy would hide the gap for a while
  const r = ok(await control('POST', `/keys/${key.id}/rotate`, { json: { overlapSeconds: 60 } }), 200).json
  const until = Date.parse(r.key.previousSecretValidUntil)
  for (let i = 0; i < 8; i++) {
    const [there, query] = [await apis['control plane'](bearer(secret)), await apis.Prometheus(bearer(secret))]
    assert.deepEqual([there.status, query.status], [200, 200], `${Math.round((until - Date.now()) / S)} s before its end`)
    await sleep(2 * S)
  }
})

test('CTL-14 an overlap is 0, or 60 to 604,800 whole seconds', async () => {
  const { key } = await makeKey('bounds')
  const rotate = (overlapSeconds) => control('POST', `/keys/${key.id}/rotate`, { json: { overlapSeconds, dryRun: true } })
  for (const bad of [-1, 1, 59, 604_801, 90.5, '90', null]) assert.equal(refused(await rotate(bad), 422, 'invalid', `${bad}`).field, 'overlapSeconds')
  for (const good of [0, 60, 604_800]) assert.equal(ok(await rotate(good), 200).json.overlapSeconds, good)
})

test('CTL-15 deleting a key needs its exact name, in the body or in the query; then it is gone and refused', async () => {
  for (const how of ['json', 'query']) {
    const { key, secret } = await makeKey(`deleted by ${how}`)
    refused(await control('DELETE', `/keys/${key.id}`), 422, 'invalid')
    refused(await control('DELETE', `/keys/${key.id}`, { [how]: { confirmName: key.name.toUpperCase() } }), 422, 'invalid')
    ok(await control('GET', `/keys/${key.id}`), 200)
    assert.equal(ok(await control('DELETE', `/keys/${key.id}`, { [how]: { confirmName: key.name } }), 200).json.deleted, key.id)
    refused(await control('GET', `/keys/${key.id}`), 404, 'not-found')
    assert.equal((await apis['control plane'](bearer(secret))).status, 401)
    assert.deepEqual((await ours()).filter((k) => k.id === key.id), [])
  }
})

test('CTL-16 the last enabled admin key with no expiry cannot be disabled, deleted, or rotated with less than an hour of overlap', async (t) => {
  // All of it as dry runs: if the rule were broken, the tenant would be locked out.
  const standing = async () => (await wholeList('/keys', { limit: 200 })).items.filter((k) => k.scopes.includes('admin') && !k.disabled && k.expiresAt === null)
  const [last, ...others] = await standing()
  if (others.length) return t.skip(`the tenant has ${others.length} more admin keys with no expiry`)
  const attempts = {
    disable: () => control('POST', `/keys/${last.id}/disable`, { json: { dryRun: true } }),
    delete: () => control('DELETE', `/keys/${last.id}`, { json: { confirmName: last.name, dryRun: true } }),
    'rotate at once': () => control('POST', `/keys/${last.id}/rotate`, { json: { dryRun: true } }),
    'rotate with 3,599 s': () => control('POST', `/keys/${last.id}/rotate`, { json: { overlapSeconds: 3_599, dryRun: true } }),
  }
  const all = async () => Object.fromEntries(await Promise.all(Object.entries(attempts).map(async ([k, f]) => [k, await f()])))
  await makeKey('admin for a day', ['admin'], { expiresAt: new Date(Date.now() + 86_400_000).toISOString() }) // expires, so it does not count
  const guarded = await all()
  if ((await standing()).length > 1) return t.skip('another test made an admin key with no expiry meanwhile')
  for (const [k, res] of Object.entries(guarded)) assert.match(refused(res, 409, 'last-admin-key', k).fix, /another admin key/)
  ok(await control('POST', `/keys/${last.id}/rotate`, { json: { overlapSeconds: 3_600, dryRun: true } }), 200)
  await makeKey('second admin', ['admin'])
  for (const [k, res] of Object.entries(await all())) assert.equal(res.status, 200, `${k}, with a second admin key: ${res.text.slice(0, 200)}`)
})

test('CTL-17 `"dryRun": true` or `?dryRun=true` on every change to a key answers what would happen, and changes nothing', async () => {
  const { key } = await makeKey('not touched')
  const before = [await ours(), (await auditOf(key.id)).length]
  for (const how of ['json', 'query']) {
    const dry = (method, path, fields = {}) => control(method, path, how === 'json' ? { json: { ...fields, dryRun: true } } : { query: { dryRun: 'true' }, json: fields })
    const made = ok(await dry('POST', '/keys', { name: `ctl ${runId} dry`, scopes: ['read'] }), 201).json
    assert.deepEqual([made.dryRun, made.secret, made.key.name], [true, null, `ctl ${runId} dry`])
    const off = ok(await dry('POST', `/keys/${key.id}/disable`), 200).json
    assert.deepEqual([off.dryRun, off.key.disabled], [true, true], 'shown as it would be')
    assert.equal(ok(await dry('POST', `/keys/${key.id}/enable`), 200).json.dryRun, true)
    const turned = ok(await dry('POST', `/keys/${key.id}/rotate`, { overlapSeconds: 3600 }), 200).json
    assert.deepEqual([turned.dryRun, turned.secret], [true, null])
    assert.deepEqual(ok(await dry('DELETE', `/keys/${key.id}`, { confirmName: key.name }), 200).json, { deleted: key.id, dryRun: true })
  }
  assert.deepEqual([await ours(), (await auditOf(key.id)).length], before)
})

test('CTL-18 a `dryRun` that is not exactly `true` is refused or taken as a dry run, never carried out', { todo: 'CTL-F1: "true", 1, ?dryRun=1 and ?dryRun=True are ignored, and the change is made' }, async () => {
  const { key } = await makeKey('meant as a dry run')
  const disable = (opts) => control('POST', `/keys/${key.id}/disable`, opts)
  const forms = { 'the string "true"': { json: { dryRun: 'true' } }, 'the number 1': { json: { dryRun: 1 } }, '?dryRun=1': { query: { dryRun: 1 } }, '?dryRun=True': { query: { dryRun: 'True' } }, '?dryRun': { query: { dryRun: '' } } }
  for (const [what, opts] of Object.entries(forms)) {
    await disable(opts)
    assert.equal(ok(await control('GET', `/keys/${key.id}`), 200).json.key.disabled, false, `${what} disabled the key`)
  }
})

test('CTL-19 a key that is used shows when it was last used', { todo: 'CTL-F10: nothing reports usage, so lastUsedAt and samples24h are null for every key' }, async () => {
  const { key, id } = await keyOf('key', 'read')
  ok(await apis.Prometheus(bearer(key)), 200)
  await eventually('lastUsedAt', async () => ok(await control('GET', `/keys/${id}`), 200).json.key.lastUsedAt, { within: 5 * S })
})

// ───────────────────────── scopes ─────────────────────────

const SCOPES = ['write', 'read', 'dashboards:read', 'dashboards:write', 'dashboards:apply', 'monitors:read', 'monitors:write', 'monitors:ack', 'admin']
let shared
/** One dashboard for tests that do not change it. */
const aDashboard = () => (shared ??= makeDashboard('shared'))

test('CTL-20 each scope lets in exactly what the documentation says it does, and nothing else', async () => {
  const { id, revision } = await aDashboard()
  const { proposal } = await propose((await keyOf('key', 'dashboards:write')).key, id, titled('Scopes'))
  const dash = `${CONTROL}/dashboards/${id}`
  const dry = { baseRevision: revision, message: 'm', ops: titled('dry'), dryRun: true }
  const reads = ['dashboards:read', 'dashboards:write', 'dashboards:apply', 'admin']
  const writes = ['dashboards:write', 'dashboards:apply', 'admin']
  const applies = ['dashboards:apply', 'admin']
  // What is asked → the scopes that are enough (docs/keys-and-scopes, and `security` in the OpenAPI document).
  const table = [
    ['Remote Write', ['write'], (h) => apis['Remote Write'](h)],
    ['OTLP metrics', ['write'], (h) => apis.OTLP(h)],
    ['OTLP traces', ['write'], (h) => otlp(undefined, 'traces', { resourceSpans: [] }, { headers: h })],
    ['OTLP logs', ['write'], (h) => otlp(undefined, 'logs', { resourceLogs: [] }, { headers: h })],
    ['Loki push', ['write'], (h) => lokiPush(undefined, [], h)],
    ['a PromQL query', ['read'], (h) => apis.Prometheus(h)],
    ['the label names', ['read'], (h) => http('GET', '/api/v1/labels', { headers: h })],
    ['a trace search', ['read'], (h) => apis.Tempo(h)],
    ['the log labels', ['read'], (h) => apis.Loki(h)],
    ['whoami', SCOPES, (h) => apis['control plane'](h)],
    ['the list of keys', ['admin'], (h) => http('GET', `${CONTROL}/keys`, { headers: h })],
    ['making a key', ['admin'], (h) => http('POST', `${CONTROL}/keys`, { headers: h, json: { name: `x ${runId}`, scopes: ['read'], dryRun: true } })],
    ['the settings', ['admin'], (h) => http('GET', `${CONTROL}/settings`, { headers: h })],
    ['changing a setting', ['admin'], (h) => http('PUT', `${CONTROL}/settings/general`, { headers: h, json: { value: {}, dryRun: true } })],
    ['the audit log', ['admin'], (h) => http('GET', `${CONTROL}/audit`, { headers: h, query: { limit: 1 } })],
    ['the OAuth grants', ['admin'], (h) => http('GET', `${CONTROL}/oauth/grants`, { headers: h })],
    ['the dashboards', reads, (h) => http('GET', `${CONTROL}/dashboards`, { headers: h })],
    ['a dashboard', reads, (h) => http('GET', dash, { headers: h })],
    ['its revisions', reads, (h) => http('GET', `${dash}/revisions`, { headers: h })],
    ['a proposal', reads, (h) => http('GET', `${CONTROL}/proposals/${proposal.id}`, { headers: h })],
    ['proposing a change', writes, (h) => http('POST', `${dash}/proposals`, { headers: h, json: dry })],
    ['a dry run of a patch', writes, (h) => http('PATCH', dash, { headers: h, json: dry })],
    ['a dry run of a creation', writes, (h) => http('POST', `${CONTROL}/dashboards`, { headers: h, json: { spec: small(`x_${runId}`), dryRun: true } })],
    ['creating a dashboard', applies, (h) => http('POST', `${CONTROL}/dashboards`, { headers: h, json: { spec: small(id) } })], // its id is taken: 409 with the right, 403 without
    ['applying a proposal', applies, (h) => http('POST', `${CONTROL}/proposals/${proposal.id}/apply`, { headers: h, json: { dryRun: true } })],
    ['the monitors', ['monitors:read'], (h) => apis.monitors(h)],
    ['the rules', ['monitors:read'], (h) => http('GET', '/api/v1/rules', { headers: h })],
    ['a backtest', ['monitors:read'], (h) => http('POST', '/api/v1/monitors/backtest', { headers: h, json: {} })],
    ['making a monitor', ['monitors:write'], (h) => http('POST', '/api/v1/monitors', { headers: h, query: { dryRun: 'true' }, json: { name: `x ${runId}`, query: 'up', condition: { op: '>', threshold: 1 } } })],
    ['taking a silence back', ['monitors:ack'], (h) => http('POST', '/api/v1/monitors/silences/undo', { headers: h, json: {} })],
  ]
  const keys = await Promise.all(SCOPES.map(async (scope) => [scope, (await keyOf('key', scope)).key]))
  const wrong = []
  for (const [what, enough, ask] of table) {
    const got = await Promise.all(keys.map(async ([scope, key]) => [scope, await ask(bearer(key))]))
    for (const [scope, res] of got) if ((res.status !== 403) !== enough.includes(scope) || res.status === 401 || res.status >= 500) wrong.push(`${what} with ${scope}: ${res.status}`)
  }
  assert.deepEqual(wrong, [])
})

test('CTL-21 a refusal for lack of a scope names the scopes that would do', async () => {
  const reader = (await keyOf('key', 'read')).key
  for (const [method, path, required] of [['GET', '/keys', ['admin']], ['GET', '/settings', ['admin']], ['GET', '/audit', ['admin']], ['GET', '/dashboards', ['dashboards:read', 'dashboards:write', 'dashboards:apply', 'admin']]]) {
    const p = refused(await control(method, path, { key: reader }), 403, 'missing-scope')
    assert.deepEqual([...p.required].sort(), [...required].sort(), path)
    for (const s of required) assert.ok(`${p.detail} ${p.fix}`.includes(s), `${path}: ${p.detail} ${p.fix}`)
  }
  // The other APIs, in their own shapes, name the scope too.
  const writer = (await keyOf('key', 'write')).key
  for (const [name, scope, key] of [['Remote Write', 'write', reader], ['OTLP', 'write', reader], ['Loki push', 'write', reader], ['Prometheus', 'read', writer], ['Loki', 'read', writer], ['Tempo', 'read', writer], ['monitors', 'monitors:read', writer]]) {
    const res = await apis[name](bearer(key))
    assert.equal(res.status, 403, name)
    assert.match(res.text, new RegExp(`\\b${scope}\\b`), name)
  }
})

test('CTL-22 whoami tells any key its tenant, kind, name, scopes, and whether its dashboard changes take effect', async (t) => {
  if (!(await agentsMayNotApply())) return t.skip('agentsMayApply is on in this tenant')
  const { tenant } = ok(await control('GET', '/whoami'), 200).json
  const who = async (kind, ...scopes) => {
    const k = await keyOf(kind, ...scopes)
    const me = ok(await control('GET', '/whoami', { key: k.key }), 200).json
    assert.deepEqual(me, { tenant, subject: `key:${k.id}`, kind, name: k.name, scopes, mayApply: me.mayApply })
    return me.mayApply
  }
  for (const scope of SCOPES) assert.equal(await who('key', scope), scope === 'dashboards:apply' || scope === 'admin', scope)
  assert.equal(await who('agent', 'dashboards:apply'), false, 'an agent, while agentsMayApply is off')
})

test('CTL-23 `dashboards:write` allows a dry run of every dashboard change', { todo: 'CTL-F8: setting an owner, deleting, reverting and applying answer 403 to a dry run with dashboards:write' }, async () => {
  const { id, revision } = await aDashboard()
  const { key } = await keyOf('key', 'dashboards:write')
  const { proposal } = await propose(key, id, titled('Dry'))
  const asked = {
    owner: ['PUT', `/dashboards/${id}/owner`, { owner: 'x' }],
    delete: ['DELETE', `/dashboards/${id}`, {}],
    revert: ['POST', `/dashboards/${id}/revisions/1/revert`, { baseRevision: revision }],
    apply: ['POST', `/proposals/${proposal.id}/apply`, {}],
  }
  const got = await Promise.all(Object.entries(asked).map(async ([what, [method, path, json]]) => [what, (await control(method, path, { key, json: { ...json, dryRun: true } })).status]))
  assert.deepEqual(Object.fromEntries(got), { owner: 200, delete: 200, revert: 200, apply: 200 })
})

test('CTL-24 a caller who may only propose, and tries to create a dashboard, is told the request that works', { todo: 'CTL-F8: the fix says to propose a patch to an existing dashboard; POST /proposals takes a new one' }, async () => {
  const p = refused(await control('POST', '/dashboards', { key: (await keyOf('key', 'dashboards:write')).key, json: { spec: small(`no_${runId}`) } }), 403, 'missing-scope')
  assert.match(p.fix, /\/api\/v1\/control\/proposals\b/)
})

// ───────────────────────── dashboards ─────────────────────────

test('CTL-30 a dashboard with every kind of panel, variable, layout and option is stored and read back exactly', async () => {
  const spec = everything(`every_${runId}`)
  const { id, revision, number } = await makeDashboard('every', { spec, owner: 'team-a', message: 'The first' })
  assert.match(revision, /^[0-9a-f]{32}$/)
  assert.equal(number, 1)
  const got = await current(id)
  assert.deepEqual(got.spec, spec)
  const { dashboard: d } = got
  assert.deepEqual([d.id, d.name, d.intent, d.tags, d.owner, d.panels, d.revision, d.number], [id, spec.metadata.title, spec.metadata.intent, spec.metadata.tags, 'team-a', 10, revision, 1], 'ten panels: eight of its own, and one for each use of the fragment')
  refused(await control('POST', '/dashboards', { json: { spec } }), 409, 'dashboard-exists')
})

test('CTL-31 the views: `outline` for a glance, `resolved` with the variables put in, and a word on a value a variable does not have', async () => {
  const { id } = await makeDashboard('views', { spec: everything(`views_${runId}`) })
  const view = async (query) => ok(await control('GET', `/dashboards/${id}`, { query }), 200)
  const outline = await view({ view: 'outline' })
  assert.equal(outline.json.view, 'outline')
  for (const p of ['p_line', 'p_heat', 'p_text']) assert.ok(outline.text.includes(p), p)
  assert.ok(outline.bytes.length < (await view({ view: 'spec' })).bytes.length)
  const resolved = (await view({ view: 'resolved', 'var.env': 'dev', 'var.service': 'web', 'var.region': 'iad', 'var.step': '30s' })).json.resolved
  assert.equal(resolved.queries.rate.expr, 'sum by (route) (rate(http_requests_total{env="dev",region=~"iad",job="web",route=~".*"}[30s]))')
  assert.deepEqual(resolved.issues ?? [], [])
  const odd = (await view({ view: 'resolved', 'var.env': 'nowhere', 'var.zzz': 'x' })).json.resolved
  assert.ok(JSON.stringify(odd.issues).includes('nowhere') && JSON.stringify(odd.issues).includes('zzz'), JSON.stringify(odd.issues))
  refused(await control('GET', `/dashboards/${id}`, { query: { view: 'nope' } }), 400, 'bad-view')
})

test('CTL-32 the ETag is the revision and works as If-Match; a change without a base revision is refused with 428', async () => {
  const { id, revision } = await aDashboard()
  const read = ok(await control('GET', `/dashboards/${id}`), 200)
  assert.equal(read.headers.get('etag').replace(/^W\//, ''), `"${revision}"`) // weak when the answer is compressed on the way
  const patch = (headers, more = {}) => control('PATCH', `/dashboards/${id}`, { headers, json: { ops: titled('By ETag'), dryRun: true, ...more } })
  for (const etag of [read.headers.get('etag'), `"${revision}"`]) assert.equal(ok(await patch({ 'If-Match': etag }), 200).json.dryRun, true)
  refused(await patch({}), 428, 'base-required')
  refused(await patch({ 'If-Match': '*' }), 400, 'bad-if-match')
  refused(await patch({ 'If-Match': `"${revision}"` }, { baseRevision: NOT_THERE }), 400, 'base-mismatch')
  refused(await patch({ 'If-Match': `"${NOT_THERE}"` }), 409, 'stale-revision')
})

test('CTL-33 a change makes the next numbered revision; one against an older revision is refused with what has changed since, and writes nothing', async () => {
  const { id, revision: r1 } = await makeDashboard('stale')
  const second = ok(await control('PATCH', `/dashboards/${id}`, { json: { baseRevision: r1, ops: titled('Two'), message: 'second' } }), 200).json
  assert.deepEqual([second.outcome, second.number], ['applied', 2])
  assert.notEqual(second.revision, r1)
  const p = refused(await control('PATCH', `/dashboards/${id}`, { json: { baseRevision: r1, ops: titled('Three') } }), 409, 'stale-revision')
  assert.deepEqual([p.currentRevision, p.currentNumber], [second.revision, 2])
  assert.match(JSON.stringify(p.changedUnderneath), /title/i)
  assert.deepEqual(p.revisionsSince.map((r) => [r.number, r.message]), [[2, 'second']])
  const now = await current(id)
  assert.deepEqual([now.revision, now.number, now.spec.metadata.title], [second.revision, 2, 'Two'])
  const same = ok(await control('PATCH', `/dashboards/${id}`, { json: { baseRevision: second.revision, ops: titled('Two') } }), 200).json
  assert.deepEqual([same.outcome, same.number], ['unchanged', 2], 'a change that changes nothing makes no revision')
})

test('CTL-34 of eight writers starting from one revision, exactly one succeeds and seven are told', async () => {
  const { id, revision } = await makeDashboard('race')
  const all = await Promise.all(Array.from({ length: 8 }, (_, i) => control('PATCH', `/dashboards/${id}`, { json: { baseRevision: revision, ops: titled(`Writer ${i}`) } })))
  const won = all.filter((r) => r.status === 200)
  assert.equal(won.length, 1, all.map((r) => r.status).join())
  for (const r of all.filter((r) => r !== won[0])) refused(r, 409, 'stale-revision')
  const now = await current(id)
  assert.deepEqual([now.number, now.revision, now.spec.metadata.title], [2, won[0].json.revision, `Writer ${all.indexOf(won[0])}`])
})

test('CTL-35 operations that cannot be applied, or that leave an invalid dashboard, are refused, naming the one at fault', async () => {
  const { id, revision: baseRevision } = await aDashboard()
  const patch = (ops, more = {}) => control('PATCH', `/dashboards/${id}`, { json: { baseRevision, ops, ...more } })
  const ops = {
    'a test that fails': [[{ op: 'test', path: '/metadata/title', value: 'zzz' }, ...titled('x')], /ops?\b.*0|\/metadata\/title/],
    'an operation RFC 6902 does not have': [[{ op: 'set', path: '/metadata/title', value: 'x' }], /set/],
    'a path that is not there': [[...titled('x'), { op: 'replace', path: '/metadata/titel', value: 'x' }], /titel/],
    'a path without its slash': [[{ op: 'replace', path: 'metadata/title', value: 'x' }], /metadata\/title/],
    'no operations': [[], /ops/],
    'more than 500': [Array.from({ length: 501 }, () => titled('x')[0]), /500/],
    'a new id': [[{ op: 'replace', path: '/metadata/id', value: 'other' }], /id/],
  }
  for (const [what, [list, says]] of Object.entries(ops)) {
    const res = await patch(list)
    assert.ok([400, 422].includes(res.status), `${what}: ${res.status}`)
    assert.match(`${res.json.detail} ${res.json.fix} ${JSON.stringify(res.json.errors ?? '')}`, says, what)
  }
  const p = refused(await patch([{ op: 'remove', path: '/queries/up' }]), 422, 'invalid-dashboard')
  assert.ok(p.errors.some((e) => e.path.startsWith('/panels/up') && e.code === 'dangling-query-ref'), JSON.stringify(p.errors))
  assert.equal((await current(id)).revision, baseRevision)
})

test('CTL-36 what is wrong with a dashboard is said with the place, a code and what to write instead, and twenty mistakes in one answer', async () => {
  const multi = { env: { kind: 'enum', values: ['a', 'b'], multi: true } }
  const cases = [
    ['a key misspelt', (s) => ((s.pannels = s.panels), delete s.panels), '/pannels', 'unknown-key', /panels/],
    ['a panel key misspelt', (s) => (s.panels.up.titel = 'x'), '/panels/up/titel', 'unknown-key', /title/],
    ['a wrong version', (s) => (s.apiVersion = 'viz.dashboard/v2'), '/apiVersion', 'const', /viz\.dashboard\/v1/],
    ['no intent', (s) => delete s.metadata.intent, '/metadata', 'required', /intent/],
    ['an id with a dash', (s) => (s.metadata.id = 'my-dash'), '/metadata/id', 'pattern', /my_dash/],
    ['a panel kind of another product', (s) => (s.panels.up.kind = 'graph'), '/panels/up/kind', 'enum', /timeseries/],
    ['a query that is not there', (s) => (s.panels.up.queries = ['upp']), '/panels/up/queries/0', 'dangling-query-ref', /up/],
    ['a panel that is not there', (s) => (s.layout.rows[0].items = ['upp']), '/layout/rows/0/items/0', 'dangling-panel-ref', /up/],
    ['a panel placed twice', (s) => (s.layout.rows[0].items = ['up', 'up']), '/layout/rows/0/items/1', 'duplicate-placement', /./],
    ['a variable that is not there', (s) => (s.queries.up.expr = 'up{env="$env"}'), '/queries/up/expr', 'undefined-variable', /env/],
    ['several values in an equality', (s) => ((s.variables = multi), (s.queries.up.expr = 'up{env="$env"}')), '/queries/up/expr', 'multi-in-equality', /=~/],
    ['a default that is no choice', (s) => ((s.variables = { env: { kind: 'enum', values: ['a', 'b'], default: 'c' } }), (s.queries.up.expr = 'up{env="$env"}')), '/variables/env/default', 'default-not-in-values', /a/],
    ['a panel past the edge of its grid', (s) => (s.layout = { kind: 'grid', columns: 12, items: [{ panel: 'up', x: 8, y: 0, w: 8, h: 4 }] }), '/layout/items/0', 'grid-overflow', /./],
  ]
  const create = (spec) => control('POST', '/dashboards', { json: { spec, dryRun: true } })
  for (const [what, edit, path, code, suggestion] of cases) {
    const spec = small(`bad_${runId}`)
    edit(spec)
    const { errors } = refused(await create(spec), 422, 'invalid-dashboard', what)
    const e = errors.find((x) => x.code === code && (x.path === path || x.path.startsWith(`${path}/`)))
    assert.ok(e, `${what}: ${JSON.stringify(errors)}`)
    assert.ok(e.message.length > 10, what)
    assert.match(`${e.message} ${e.suggestion ?? ''}`, suggestion, `${what}: ${e.message} → ${e.suggestion}`)
  }
  const many = small(`bad_${runId}`)
  for (let i = 0; i < 20; i++) many.panels[`p${i}`] = { kind: 'stat' }
  const { errors } = refused(await create(many), 422, 'invalid-dashboard')
  for (let i = 0; i < 20; i++) assert.ok(errors.some((e) => e.path.startsWith(`/panels/p${i}`)), `p${i} is not among ${errors.length} errors`)
})

test('CTL-37 every revision stays readable, and a revert is a new revision with the old content', async () => {
  const { id, revision: r1 } = await makeDashboard('history', { message: 'one' })
  let base = r1
  for (const n of [2, 3]) base = ok(await control('PATCH', `/dashboards/${id}`, { json: { baseRevision: base, ops: titled(`Title ${n}`), message: `change ${n}` } }), 200).json.revision
  refused(await control('POST', `/dashboards/${id}/revisions/1/revert`, { json: {} }), 428, 'base-required')
  refused(await control('POST', `/dashboards/${id}/revisions/1/revert`, { json: { baseRevision: r1 } }), 409, 'stale-revision')
  const back = ok(await control('POST', `/dashboards/${id}/revisions/1/revert`, { json: { baseRevision: base, message: 'as it was' } }), 200).json
  assert.deepEqual([back.number, back.revision], [4, r1], 'the same content, so the same hash, under a new number')
  const { items, pages } = await wholeList(`/dashboards/${id}/revisions`, { limit: 3 })
  assert.equal(pages, 2)
  assert.deepEqual(items.map((r) => [r.number, r.kind, r.message]), [[4, 'revert', 'as it was'], [3, 'patch', 'change 3'], [2, 'patch', 'change 2'], [1, 'create', 'one']])
  for (const [n, title] of [[1, 'Targets'], [2, 'Title 2'], [3, 'Title 3'], [4, 'Targets']]) {
    assert.equal(ok(await control('GET', `/dashboards/${id}/revisions/${n}`), 200).json.spec.metadata.title, title)
    assert.equal(ok(await control('GET', `/dashboards/${id}`, { query: { revision: n } }), 200).json.spec.metadata.title, title)
  }
  refused(await control('GET', `/dashboards/${id}/revisions/5`), 404, 'not-found')
})

test('CTL-38 a deleted dashboard is out of the list and answers 404 with how long it can be restored; restoring brings back all of it', async () => {
  const { id, revision } = await makeDashboard('deleted', { owner: 'team-b' })
  const before = await current(id)
  refused(await control('DELETE', `/dashboards/${id}`, { json: { baseRevision: NOT_THERE } }), 409, 'stale-revision')
  const gone = ok(await control('DELETE', `/dashboards/${id}`, { headers: { 'If-Match': `"${revision}"` } }), 200).json
  assert.equal(gone.deleted, id)
  assert.ok(Math.abs(Date.parse(gone.restorableUntil) - Date.now() - 30 * 86_400_000) < 60 * S, `30 days: ${gone.restorableUntil}`)
  for (const [method, path, json] of [['GET', ''], ['GET', '/revisions'], ['PATCH', '', { baseRevision: revision, ops: titled('x') }], ['PUT', '/owner', { owner: null }], ['DELETE', '']]) {
    assert.equal(refused(await control(method, `/dashboards/${id}${path}`, { json }), 404, 'dashboard-deleted').restorableUntil, gone.restorableUntil)
  }
  refused(await control('POST', '/dashboards', { json: { spec: small(id) } }), 409, 'dashboard-deleted')
  const found = async (deleted) => ok(await control('GET', '/dashboards', { query: { q: id, deleted } }), 200).json.items.map((d) => d.id)
  assert.deepEqual([await found('false'), await found('true')], [[], [id]])
  ok(await control('POST', `/dashboards/${id}/restore`), 200)
  assert.deepEqual(await current(id), before)
  refused(await control('POST', `/dashboards/${id}/restore`), 409, 'not-deleted')
  refused(await control('GET', '/dashboards/never_there'), 404, 'not-found')
})

test('CTL-39 a dashboard has an owner that is set and cleared apart from its content', async () => {
  const { id, revision } = await makeDashboard('owned')
  const set = (owner) => control('PUT', `/dashboards/${id}/owner`, { json: { owner } })
  assert.equal(ok(await set('Anna <anna@example.com>'), 200).json.dashboard.owner, 'Anna <anna@example.com>')
  assert.equal(ok(await set(null), 200).json.dashboard.owner, null)
  for (const bad of ['', 'x'.repeat(81), 5]) refused(await set(bad), 422, 'invalid', `${bad}`)
  assert.equal((await current(id)).revision, revision, 'no new revision')
})

test('CTL-40 the list is filtered by words, tags and owner, together or apart, and paged without repeats', async () => {
  const [one, two, three] = ['l1', 'l2', 'l3'].map((n) => `${n}_${runId}`)
  await makeDashboard('l1', { spec: small(one, `Checkout 50%_done ${runId}`, { tags: ['red', 'blue'] }), owner: `anna-${runId}` })
  await makeDashboard('l2', { spec: small(two, `CHECKOUT latency ${runId}`, { tags: ['red'] }), owner: `ben-${runId}` })
  await makeDashboard('l3', { spec: small(three, `Nodes ${runId}`, { tags: ['blue'], intent: `Which node is full, for ${runId}.` }) })
  const found = async (query) => ok(await control('GET', '/dashboards', { query: { q: runId, limit: 200, ...query } }), 200).json.items.map((d) => d.id).filter((id) => /^l[123]_/.test(id))
  assert.deepEqual(await found({}), [one, two, three], 'by id')
  assert.deepEqual(await found({ tag: 'red' }), [one, two])
  assert.deepEqual(await found({ tag: 'blue', owner: `anna-${runId}` }), [one])
  assert.deepEqual(await found({ owner: `ben-${runId}` }), [two])
  assert.deepEqual(await found({ tag: 'green' }), [])
  assert.deepEqual(await found({ q: `checkout` }), [one, two], 'in any case')
  assert.deepEqual(await found({ q: `50%_done ${runId}` }), [one], '% and _ stand for themselves')
  assert.deepEqual(await found({ q: `node is full, for ${runId}` }), [three], 'in what it is for')
  const { items, sizes } = await wholeList('/dashboards', { q: runId, limit: 2 })
  assert.equal(new Set(items.map((d) => d.id)).size, items.length)
  assert.ok(sizes.slice(0, -1).every((n) => n === 2), `pages of ${sizes}`)
  for (const id of [one, two, three]) assert.ok(items.some((d) => d.id === id), id)
  refused(await control('GET', '/dashboards', { query: { limit: 201 } }), 400, 'bad-limit')
})

test('CTL-41 a dashboard may be up to 256 KiB of JSON and a request up to 1 MiB; past that the answer is 413', async () => {
  const sized = (bytes) => {
    const spec = small(`size_${runId}`)
    spec.layout.rows.push(...Array.from({ length: 3 }, (_, r) => ({ items: Array.from({ length: 12 }, (_, k) => `t${r * 12 + k}`) })))
    for (let i = 0; i < 36; i++) spec.panels[`t${i}`] = { kind: 'text', title: `T${i}`, content: 'x' }
    for (let i = 0, left = bytes - JSON.stringify(spec).length; i < 36 && left > 0; i++) {
      const add = Math.min(7_999, left)
      spec.panels[`t${i}`].content += 'x'.repeat(add)
      left -= add
    }
    assert.equal(JSON.stringify(spec).length, bytes)
    return spec
  }
  const dry = (spec) => control('POST', '/dashboards', { json: { spec, dryRun: true } })
  ok(await dry(sized(256 * 1024)), 201)
  assert.match(refused(await dry(sized(256 * 1024 + 1)), 413, 'spec-too-large').detail, /256 KiB|262,?144/)
  for (const bytes of [1024 * 1024 + 1, 20_000_000]) refused(await control('POST', '/dashboards', { body: 'x'.repeat(bytes), headers: { 'Content-Type': 'application/json' } }), 413, 'body-too-large', `${bytes} bytes`)
})

test('CTL-42 every change to a dashboard and to a proposal takes `"dryRun": true`, runs its checks, and changes nothing', async () => {
  const { id, revision } = await makeDashboard('dry')
  const { proposal } = await propose(target().owner, id, titled('Proposed'))
  const { id: deleted } = await makeDashboard('dry_deleted')
  ok(await control('DELETE', `/dashboards/${deleted}`), 200)
  const state = async () => [
    await current(id),
    ok(await control('GET', `/dashboards/${id}/revisions`), 200).json,
    ok(await control('GET', '/proposals', { query: { dashboard: id, status: 'all' } }), 200).json,
    (await control('GET', `/dashboards/${deleted}`)).status,
    ...(await Promise.all([id, deleted, proposal.id].map(async (x) => (await auditOf(x)).length))),
  ]
  const before = await state()
  const changes = [
    ['POST', '/dashboards', { spec: small(`dry_new_${runId}`) }, 201],
    ['PATCH', `/dashboards/${id}`, { baseRevision: revision, ops: titled('x') }, 200],
    ['PATCH', `/dashboards/${id}`, { baseRevision: revision, ops: titled('x'), propose: true, message: 'm' }, 202],
    ['PUT', `/dashboards/${id}/owner`, { owner: 'x' }, 200],
    ['DELETE', `/dashboards/${id}`, {}, 200],
    ['POST', `/dashboards/${deleted}/restore`, {}, 200],
    ['POST', `/dashboards/${id}/revisions/1/revert`, { baseRevision: revision }, 200],
    ['POST', `/dashboards/${id}/proposals`, { baseRevision: revision, message: 'm', ops: titled('x') }, 202],
    ['POST', '/proposals', { spec: small(`dry_new_${runId}`), message: 'm' }, 202],
    ['PUT', `/proposals/${proposal.id}`, { ops: titled('y'), reason: 'r' }, 200],
    ['POST', `/proposals/${proposal.id}/apply`, {}, 200],
    ['POST', `/proposals/${proposal.id}/decline`, { reason: 'r' }, 200],
  ]
  for (const [method, path, json, status] of changes) assert.equal(ok(await control(method, path, { json: { ...json, dryRun: true } }), status).json.dryRun, true, `${method} ${path}`)
  // The checks run: what would be refused is refused.
  refused(await control('PATCH', `/dashboards/${id}`, { json: { baseRevision: NOT_THERE, ops: titled('x'), dryRun: true } }), 409, 'stale-revision')
  assert.deepEqual(await state(), before)
  refused(await control('GET', `/dashboards/dry_new_${runId}`), 404, 'not-found')
})

test('CTL-43 a dashboard whose query cannot be parsed is refused, or saved with a warning', { todo: 'CTL-F14: `sum(up` is saved without a word (dashboard/README: "Query parsing and type-checking", not implemented)' }, async () => {
  const spec = small(`syntax_${runId}`)
  spec.queries.up.expr = 'sum(up'
  const res = await control('POST', '/dashboards', { json: { spec, dryRun: true } })
  assert.ok(res.status === 422 || (res.json.lint ?? []).some((l) => /parse|syntax/i.test(`${l.code} ${l.message}`)), `${res.status} ${JSON.stringify(res.json.lint)}`)
})

test('CTL-44 the documentation says how many dashboards, revisions, open proposals and keys a tenant may have', { todo: 'CTL-F5: no page has these limits, although errors-and-limits says where each limit is' }, async () => {
  const pages = (await Promise.all(['errors-and-limits', 'dashboards-and-monitors', 'keys-and-scopes', 'control'].map(async (p) => ok(await http('GET', `/docs/${p}.md`), 200).text))).join('\n')
  for (const [n, what] of [['2,000', 'dashboards'], ['500', 'revisions'], ['50', 'proposals'], ['200', 'keys'], ['256 KiB', 'dashboard']]) {
    assert.ok(pages.split('\n').some((l) => l.includes(n) && l.toLowerCase().includes(what)), `${n} ${what}`)
  }
})

// ───────────────────────── proposals ─────────────────────────

const AGENTS_OFF = 'agentsMayApply is on in this tenant'
/** Who takes part: people who propose and who apply, and agents of both sorts. */
const cast = async () => {
  const [person, reviewer, agent, applyingAgent] = await Promise.all([keyOf('key', 'dashboards:write'), keyOf('key', 'dashboards:apply'), keyOf('agent', 'dashboards:write'), keyOf('agent', 'dashboards:apply')])
  return { person, reviewer, agent, applyingAgent }
}
const apply = (who, id, json = {}) => control('POST', `/proposals/${id}/apply`, { key: who.key, json })
const threeChanges = (title = 'A clearer title') => [
  { name: 'title', reason: 'clearer', ops: titled(title) },
  { name: 'unit', reason: 'a plain number', ops: [{ op: 'replace', path: '/panels/up/unit', value: 'none' }] },
  { name: 'threshold', reason: 'say what is bad', ops: [{ op: 'add', path: '/panels/up/thresholds', value: [{ below: 1, level: 'crit' }] }] },
]

test('CTL-50 a caller who may only propose, and any agent, gets a proposal for its PATCH; the dashboard stays as it is', async (t) => {
  if (!(await agentsMayNotApply())) return t.skip(AGENTS_OFF)
  const { person, agent, applyingAgent } = await cast()
  const { id, revision } = await makeDashboard('asked')
  for (const [who, kind] of [[person, 'key'], [agent, 'agent'], [applyingAgent, 'agent']]) {
    const res = ok(await control('PATCH', `/dashboards/${id}`, { key: who.key, json: { baseRevision: revision, ops: titled(`By ${who.name}`), message: 'please' } }), 202).json
    closeAtEnd(res.proposal.id)
    assert.equal(res.outcome, 'proposed')
    const p = res.proposal
    assert.deepEqual([p.kind, p.dashboard, p.status, p.message, p.by.kind, p.by.name, p.baseRevision, p.baseNumber], ['patch', id, 'open', 'please', kind, who.name, revision, 1])
    const { proposalTtlDays } = ok(await control('GET', '/settings/general'), 200).json.effective
    assert.equal(Date.parse(p.expiresAt) - Date.parse(p.createdAt), proposalTtlDays * 86_400_000)
  }
  assert.equal((await current(id)).revision, revision)
})

test('CTL-51 while agentsMayApply is off, an agent that has `dashboards:apply` cannot create, delete, restore, revert or give away a dashboard', async (t) => {
  if (!(await agentsMayNotApply())) return t.skip(AGENTS_OFF)
  const { applyingAgent } = await cast()
  const { id, revision } = await aDashboard()
  for (const [method, path, json] of [
    ['POST', '/dashboards', { spec: small(`agent_${runId}`) }],
    ['DELETE', `/dashboards/${id}`, {}],
    ['POST', `/dashboards/${id}/restore`, {}],
    ['POST', `/dashboards/${id}/revisions/1/revert`, { baseRevision: revision }],
    ['PUT', `/dashboards/${id}/owner`, { owner: 'x' }],
  ]) refused(await control(method, path, { key: applyingAgent.key, json }), 403, 'agents-may-not-apply', `${method} ${path}`)
  assert.equal((await current(id)).revision, revision)
})

test('CTL-52 a person applies a proposal whole: a new revision by whoever applied it, with the proposer recorded', async () => {
  const { agent, reviewer } = await cast()
  const { id } = await makeDashboard('whole')
  const { proposal, review } = await propose(agent.key, id, { changes: threeChanges() })
  assert.equal(review.needsRebase, false)
  assert.deepEqual(proposal.changes.map((c) => [c.name, c.reason]), [['title', 'clearer'], ['unit', 'a plain number'], ['threshold', 'say what is bad']])
  const done = ok(await apply(reviewer, proposal.id, { message: 'agreed' }), 200).json
  assert.deepEqual([done.outcome, done.number], ['applied', 2])
  const now = await current(id)
  assert.deepEqual([now.spec.metadata.title, now.spec.panels.up.unit, now.spec.panels.up.thresholds], ['A clearer title', 'none', [{ below: 1, level: 'crit' }]])
  const r = ok(await control('GET', `/dashboards/${id}/revisions/2`), 200).json
  assert.deepEqual([r.kind, r.message, r.by.name, r.proposedBy.name, r.proposedBy.kind, r.proposal], ['apply', 'agreed', reviewer.name, agent.name, 'agent', proposal.id])
  const p = ok(await control('GET', `/proposals/${proposal.id}`), 200).json.proposal
  assert.deepEqual([p.status, p.resolvedBy.name, p.appliedNumber, p.appliedChanges], ['applied', reviewer.name, 2, ['title', 'unit', 'threshold']])
  refused(await apply(reviewer, proposal.id), 409, 'proposal-closed')
})

test('CTL-53 a reviewer can take some of the changes and leave the others', async () => {
  const { agent, reviewer } = await cast()
  const { id } = await makeDashboard('partial')
  const { proposal } = await propose(agent.key, id, { changes: threeChanges() })
  const unknown = refused(await apply(reviewer, proposal.id, { changes: ['nope'] }), 422, 'invalid')
  assert.match(`${unknown.detail} ${unknown.fix}`, /nope.*title.*unit.*threshold/, 'says which there are')
  const done = ok(await apply(reviewer, proposal.id, { changes: ['title', 'threshold'] }), 200).json
  assert.deepEqual([done.appliedChanges, done.skippedChanges], [['title', 'threshold'], ['unit']])
  const { spec } = await current(id)
  assert.deepEqual([spec.metadata.title, spec.panels.up.unit, spec.panels.up.thresholds?.length], ['A clearer title', 'count', 1])
  const p = ok(await control('GET', `/proposals/${proposal.id}`), 200).json.proposal
  assert.deepEqual([p.status, p.appliedChanges], ['applied', ['title', 'threshold']], 'taking a part closes it')
})

test('CTL-54 a change that needs another cannot be taken without it', async () => {
  const { agent, reviewer } = await cast()
  const { id, revision } = await makeDashboard('depends')
  const { proposal } = await propose(agent.key, id, { changes: [
    { name: 'query', reason: 'a second query', ops: [{ op: 'add', path: '/queries/down', value: { lang: 'promql', expr: 'sum(up == 0)' } }] },
    { name: 'use', reason: 'show it', ops: [{ op: 'add', path: '/panels/up/queries/-', value: 'down' }] },
  ] })
  refused(await apply(reviewer, proposal.id, { changes: ['use'] }), 422, 'selection-invalid')
  assert.equal((await current(id)).revision, revision)
  ok(await apply(reviewer, proposal.id), 200)
})

test('CTL-55 an agent cannot apply its own proposal, nor one it has edited', async (t) => {
  if (!(await agentsMayNotApply())) return t.skip(AGENTS_OFF)
  const { agent, applyingAgent } = await cast()
  const { id, revision } = await makeDashboard('own')
  const own = await propose(applyingAgent.key, id, titled('My own'))
  const edited = await propose(agent.key, id, titled('Of another'))
  ok(await control('PUT', `/proposals/${edited.proposal.id}`, { key: applyingAgent.key, json: { ops: titled('Edited'), reason: 'better' } }), 200)
  for (const { proposal } of [own, edited]) refused(await apply(applyingAgent, proposal.id), 403, 'self-apply')
  assert.equal((await current(id)).revision, revision)
})

test('CTL-56 an open proposal can be edited by who made it and by a person who may apply, by nobody else, and not once it is closed', async () => {
  const { agent, reviewer } = await cast()
  const { id } = await makeDashboard('edited')
  const { proposal } = await propose(agent.key, id, titled('First'))
  const edit = (who, json) => control('PUT', `/proposals/${proposal.id}`, { key: who.key, json })
  refused(await edit(await keyOf('key', 'dashboards:write'), { ops: titled('Of a stranger') }), 403, 'not-yours')
  const own = ok(await edit(agent, { ops: titled('Second'), message: 'second thoughts' }), 200).json
  assert.deepEqual([own.outcome, own.proposal.message, own.proposal.editedBy], ['edited', 'second thoughts', []])
  const theirs = ok(await edit(reviewer, { ops: titled('Third'), reason: 'clearer' }), 200).json
  assert.deepEqual(theirs.proposal.editedBy.map((e) => e.name), [reviewer.name])
  assert.deepEqual(theirs.proposal.changes.map((c) => [c.reason, c.ops]), [['clearer', titled('Third')]])
  refused(await edit(agent, {}), 422, 'invalid')
  refused(await edit(agent, { ops: [{ op: 'replace', path: '/nope', value: 1 }] }), 422, 'invalid-dashboard')
  const { review } = ok(await control('GET', `/proposals/${proposal.id}`), 200).json
  assert.deepEqual([review.result.number, review.summary.length, review.summary[0].includes('Third')], [2, 1, true], 'the review is of what it says now')
  ok(await apply(reviewer, proposal.id), 200)
  assert.equal((await current(id)).spec.metadata.title, 'Third')
  refused(await edit(agent, { ops: titled('Late') }), 409, 'proposal-closed')
})

test('CTL-57 declining needs a reason and the right to apply; a proposer may withdraw', async () => {
  const { agent, person, reviewer } = await cast()
  const { id, revision } = await makeDashboard('declined')
  const [first, second] = [await propose(agent.key, id, titled('No')), await propose(agent.key, id, titled('Oops'))]
  const decline = (who, p, json) => control('POST', `/proposals/${p.proposal.id}/decline`, { key: who.key, json })
  refused(await decline(reviewer, first, {}), 422, 'invalid')
  refused(await decline(person, first, { reason: 'I do not like it' }), 403, 'not-yours')
  const done = ok(await decline(reviewer, first, { reason: 'Not now' }), 200).json.proposal
  assert.deepEqual([done.status, done.declineReason, done.resolvedBy.name], ['declined', 'Not now', reviewer.name])
  assert.equal(ok(await decline(agent, second, { reason: 'My mistake' }), 200).json.proposal.status, 'declined')
  refused(await apply(reviewer, first.proposal.id), 409, 'proposal-closed')
  assert.equal((await current(id)).revision, revision)
})

test('CTL-58 every error has the HTTP status as its `status`, a closed proposal’s too', { todo: 'CTL-F6: 409 proposal-closed answers "status": "declined" in the place of 409' }, async () => {
  const { agent, reviewer } = await cast()
  const { id } = await aDashboard()
  const { proposal } = await propose(agent.key, id, titled('Closed'))
  ok(await control('POST', `/proposals/${proposal.id}/decline`, { key: reviewer.key, json: { reason: 'r' } }), 200)
  assert.equal(refused(await apply(reviewer, proposal.id), 409, 'proposal-closed').status, 409)
})

test('CTL-59 when the dashboard has moved on, a proposal for another field still applies; one for the same field must be edited first', async () => {
  const { agent, reviewer } = await cast()
  const { id, revision } = await makeDashboard('moved')
  const same = await propose(agent.key, id, titled('Proposed title'))
  const other = await propose(agent.key, id, [{ op: 'replace', path: '/panels/up/title', value: 'Up now' }])
  ok(await control('PATCH', `/dashboards/${id}`, { json: { baseRevision: revision, ops: titled('Moved on') } }), 200)
  const review = async (p) => ok(await control('GET', `/proposals/${p.proposal.id}`), 200).json.review
  assert.deepEqual([(await review(other)).moved, (await review(other)).needsRebase, (await review(same)).needsRebase], [true, false, true])
  ok(await apply(reviewer, other.proposal.id), 200)
  refused(await apply(reviewer, same.proposal.id), 409, 'needs-rebase')
  let { spec } = await current(id)
  assert.deepEqual([spec.metadata.title, spec.panels.up.title], ['Moved on', 'Up now'])
  const edited = ok(await control('PUT', `/proposals/${same.proposal.id}`, { key: agent.key, json: { ops: titled('Proposed title'), reason: 'again' } }), 200).json
  assert.deepEqual([edited.outcome, edited.proposal.baseNumber, edited.review.needsRebase], ['edited', 3, false])
  ok(await apply(reviewer, same.proposal.id), 200)
  ;({ spec } = await current(id))
  assert.deepEqual([spec.metadata.title, spec.panels.up.title], ['Proposed title', 'Up now'])
})

test('CTL-60 a new dashboard can be proposed too: nothing exists until a person applies it, whole', async () => {
  const { agent, reviewer } = await cast()
  const id = `new_${runId}`
  const ask = (spec, message = 'please add') => control('POST', '/proposals', { key: agent.key, json: { spec, message } })
  const first = ok(await ask(small(id, 'New')), 202).json
  onCleanup(`dashboard ${id}`, async () => ok(await http('DELETE', `${CONTROL}/dashboards/${id}`, { key: target().owner }), 200, 404))
  closeAtEnd(first.proposal.id)
  assert.deepEqual([first.proposal.kind, first.proposal.dashboard, first.proposal.baseRevision, first.proposal.baseNumber, first.proposal.changes], ['create', id, '', 0, []])
  const again = ok(await ask(small(id, 'New')), 200).json
  assert.deepEqual([again.outcome, again.proposal.id], ['unchanged', first.proposal.id], 'asking twice asks once')
  refused(await control('GET', `/dashboards/${id}`), 404, 'not-found')
  refused(await ask({ ...small(`bad_${runId}`), layout: { kind: 'rows', rows: [{ items: ['nope'] }] } }), 422, 'invalid-dashboard')
  refused(await ask(small((await aDashboard()).id)), 409, 'dashboard-exists')
  ok(await control('PUT', `/proposals/${first.proposal.id}`, { key: agent.key, json: { spec: small(id, 'New, edited') } }), 200)
  const both = await Promise.all([apply(reviewer, first.proposal.id), apply(reviewer, first.proposal.id)])
  assert.deepEqual(both.map((r) => r.status).sort(), [200, 409], 'two people at once')
  const made = await current(id)
  assert.deepEqual([made.spec, made.number, made.dashboard.createdBy.name], [small(id, 'New, edited'), 1, reviewer.name])
})

test('CTL-61 proposals are listed by status and dashboard, newest first, page by page', async () => {
  const { agent, reviewer } = await cast()
  const { id } = await makeDashboard('listed')
  const made = []
  for (let i = 0; i < 5; i++) made.push((await propose(agent.key, id, titled(`P${i}`))).proposal.id)
  ok(await control('POST', `/proposals/${made[0]}/decline`, { key: reviewer.key, json: { reason: 'r' } }), 200)
  ok(await apply(reviewer, made[1]), 200)
  const ids = async (query) => (await wholeList('/proposals', { dashboard: id, limit: 2, ...query })).items.map((p) => p.id)
  const [zero, one, two, three, four] = made
  assert.deepEqual(await ids({ status: 'all' }), [four, three, two, one, zero])
  assert.deepEqual(await ids({ status: 'open' }), [four, three, two])
  assert.deepEqual(await ids({}), [four, three, two], 'open ones, unless asked')
  assert.deepEqual([await ids({ status: 'declined' }), await ids({ status: 'applied' }), await ids({ status: 'expired' })], [[zero], [one], []])
  refused(await control('GET', '/proposals', { query: { status: 'closed' } }), 400, 'bad-status')
  refused(await control('GET', '/proposals/p_never'), 404, 'not-found')
})

// ───────────────────────── settings, all as dry runs ─────────────────────────

const SECTIONS = ['general', 'retention', 'limits', 'pool', 'notifications']
const put = (section, value, more = {}) => control('PUT', `/settings/${section}`, { json: { value, dryRun: true, ...more } })

test('CTL-70 the settings list the sections the documentation names, and each can be read alone', async () => {
  const { items } = ok(await control('GET', '/settings'), 200).json
  assert.deepEqual(items.map((s) => s.section), SECTIONS)
  for (const s of items) assert.deepEqual(ok(await control('GET', `/settings/${s.section}`), 200).json, s)
  refused(await control('GET', '/settings/nope'), 404, 'not-found')
})

test('CTL-71 a PUT answers with the value it would store, and is refused when `version` is not the current one', async () => {
  const { version, value } = ok(await control('GET', '/settings/general'), 200).json
  const other = (value?.proposalTtlDays ?? 30) === 7 ? 8 : 7
  const res = ok(await put('general', { proposalTtlDays: other }, { version }), 200).json
  assert.deepEqual([res.dryRun, res.outcome, res.version, res.value.proposalTtlDays, res.value.agentsMayApply], [true, 'applied', version + 1, other, false], 'a field left out is back at its default')
  const p = refused(await put('general', {}, { version: version + 1 }), 409, 'stale-version')
  assert.match(p.detail, new RegExp(`\\b${version}\\b`))
  assert.deepEqual(ok(await control('GET', '/settings/general'), 200).json.version, version)
})

test('CTL-72 each field takes the values the documentation allows; a value outside, a wrong type and an unknown field are refused by name', async () => {
  const limits = { active_series: [1, 1e9], samples_per_second: [1, 1e8], query_max_series: [1, 1e8], query_max_samples: [1, 1e11], query_timeout_seconds: [1, 600], query_max_range_days: [1, 3650], query_concurrency: [1, 1000], trace_ingest_bytes_per_second: [1024, 1e10], log_ingest_bytes_per_second: [1024, 1e10], trace_query_max_spans: [1, 1e8], trace_query_max_bytes: [1, 2 ** 40], log_query_max_rows: [1, 1e8], log_query_max_bytes: [1, 2 ** 40] }
  // The page is generated from the same table as the checks; that it names every field is part of the promise.
  const page = ok(await http('GET', '/docs/control.md'), 200).text
  for (const [field, [least, most]] of Object.entries(limits)) {
    assert.ok(page.includes(`| \`${field}\` | ${least.toLocaleString('en-US')} to ${most.toLocaleString('en-US')} |`), `${field} in the documentation`)
    for (const good of [least, most]) assert.equal(ok(await put('limits', { [field]: good }), 200).json.value[field], good)
    for (const bad of [least - 1, most + 1, 1.5, String(least)]) assert.match(refused(await put('limits', { [field]: bad }), 422, 'invalid', `${field} ${bad}`).detail, new RegExp(field))
  }
  const bad = [
    ['limits', { nope: 1 }, /nope/], ['general', { agentsMayapply: true }, /agentsMayapply/], ['general', { agentsMayApply: 'true' }, /agentsMayApply/], ['general', { proposalTtlDays: 0 }, /proposalTtlDays/], ['general', { proposalTtlDays: 91 }, /proposalTtlDays/],
    ['retention', { metric_samples_days: 30, logs_days: 5 }, /logs_days/], ['retention', { metric_samples_days: 0 }, /metric_samples_days/],
    ['notifications', { webhookUrl: 'http://example.com/x' }, /webhookUrl/], ['notifications', { webhookFormat: 'slack' }, /webhookFormat/], ['notifications', { sendResolved: 'no' }, /sendResolved/], ['notifications', { webhookUrl: 'https://example.com/x', webhookSecret: 'short' }, /webhookSecret/],
    ['pool', { shards: 4 }, /shards/],
  ]
  for (const [section, value, says] of bad) assert.match(refused(await put(section, value), 422, 'invalid', `${section} ${JSON.stringify(value)}`).detail, says)
  for (const value of [null, [], 'x']) refused(await put('general', value), 422, 'invalid', JSON.stringify(value))
})

test('CTL-73 a coarser rollup is not kept for less time than a finer one, and a shorter retention must be confirmed', async () => {
  const { effective } = ok(await control('GET', '/settings/retention'), 200).json
  const days = effective.metric_samples_days
  refused(await put('retention', { metric_samples_days: days, metric_5m_days: days + 60, metric_1h_days: days + 30 }), 422, 'invalid')
  const shorter = { ...effective, metric_samples_days: days - 1 }
  const p = refused(await put('retention', shorter), 422, 'confirmation-required')
  assert.ok(JSON.stringify(p.shortened).includes('metric_samples_days'), JSON.stringify(p.shortened))
  assert.equal(ok(await put('retention', shorter, { confirmShorter: true }), 200).json.value.metric_samples_days, days - 1)
  assert.equal(ok(await control('GET', '/settings/retention'), 200).json.effective.metric_samples_days, days)
})

test('CTL-74 a limit that nothing reads is not shown as in effect', { todo: 'CTL-F4: the documentation says nothing reads these fields yet, and the API answers them under `effective`, "what applies"' }, async () => {
  const { effective } = ok(await put('limits', { samples_per_second: 1, query_max_series: 1, query_max_samples: 1, query_timeout_seconds: 1, query_max_range_days: 1, query_concurrency: 1 }), 200).json
  for (const field of ['samples_per_second', 'query_max_series', 'query_max_samples', 'query_timeout_seconds', 'query_max_range_days', 'query_concurrency']) assert.equal(effective[field], undefined, field)
})

test('CTL-75 `effective` says what applies to every field, set or not', { todo: 'CTL-F9: a default that applies is left out: active_series, log_days and trace_days when they are not set' }, async () => {
  assert.equal(ok(await put('limits', { trace_query_max_spans: 1000 }), 200).json.effective.active_series, 1_000_000)
  const { effective } = ok(await put('retention', { metric_samples_days: 3_000 }), 200).json
  assert.deepEqual([effective.log_days, effective.trace_days], [30, 30])
})

// ───────────────────────── audit ─────────────────────────

test('CTL-80 every change leaves one entry with who made it, what it was, and the state before and after', async () => {
  const { reviewer } = await cast()
  const owner = ok(await control('GET', '/whoami'), 200).json
  const { key } = await makeKey('audited')
  for (const what of ['disable', 'enable', 'rotate']) ok(await control('POST', `/keys/${key.id}/${what}`), 200)
  ok(await control('DELETE', `/keys/${key.id}`, { json: { confirmName: key.name } }), 200)
  const of = (entries) => entries.map((e) => e.action).reverse()
  const keyLog = await auditOf(key.id)
  assert.deepEqual(of(keyLog), ['key.create', 'key.disable', 'key.enable', 'key.rotate', 'key.delete'])
  for (const e of keyLog) assert.deepEqual([e.by.subject, e.by.name, e.target], [owner.subject, owner.name, { type: 'key', id: key.id }])
  const byAction = Object.fromEntries(keyLog.map((e) => [e.action, e]))
  assert.deepEqual([byAction['key.create'].before, byAction['key.create'].after.name], [null, key.name])
  assert.deepEqual([byAction['key.disable'].before.disabled, byAction['key.disable'].after.disabled], [false, true])
  assert.notEqual(byAction['key.rotate'].before.prefix, byAction['key.rotate'].after.prefix)
  assert.deepEqual([byAction['key.delete'].before.name, byAction['key.delete'].after], [key.name, null])

  const { id, revision } = await makeDashboard('audited')
  const two = ok(await control('PATCH', `/dashboards/${id}`, { key: reviewer.key, json: { baseRevision: revision, ops: titled('Two') } }), 200).json
  ok(await control('POST', `/dashboards/${id}/revisions/1/revert`, { json: { baseRevision: two.revision } }), 200)
  ok(await control('PUT', `/dashboards/${id}/owner`, { json: { owner: 'x' } }), 200)
  ok(await control('DELETE', `/dashboards/${id}`), 200)
  ok(await control('POST', `/dashboards/${id}/restore`), 200)
  const log = await auditOf(id)
  assert.deepEqual(of(log), ['dashboard.create', 'dashboard.patch', 'dashboard.revert', 'dashboard.owner', 'dashboard.delete', 'dashboard.restore'])
  const patched = log.find((e) => e.action === 'dashboard.patch')
  assert.deepEqual([patched.by.name, patched.before.number, patched.after.number, patched.after.revision], [reviewer.name, 1, 2, two.revision])
  assert.deepEqual(ok(await control('GET', `/audit/${patched.id}`), 200).json, patched)
  refused(await control('GET', '/audit/a_never'), 404, 'not-found')
})

test('CTL-81 a proposal’s whole life is in the audit log, with the agent as an agent and the person as a person', async () => {
  const { agent, reviewer } = await cast()
  const { id } = await makeDashboard('audited_proposal')
  const { proposal } = await propose(agent.key, id, titled('Logged'))
  ok(await control('PUT', `/proposals/${proposal.id}`, { key: agent.key, json: { ops: titled('Logged, edited'), reason: 'r' } }), 200)
  ok(await apply(reviewer, proposal.id), 200)
  const log = (await auditOf(proposal.id)).reverse()
  assert.deepEqual(log.map((e) => [e.action, e.by.kind, e.by.name]), [['proposal.create', 'agent', agent.name], ['proposal.edit', 'agent', agent.name], ['proposal.apply', 'key', reviewer.name]])
  const { proposal: other } = await propose(agent.key, id, titled('Refused'))
  ok(await control('POST', `/proposals/${other.id}/decline`, { key: reviewer.key, json: { reason: 'r' } }), 200)
  assert.deepEqual((await auditOf(other.id)).map((e) => e.action), ['proposal.decline', 'proposal.create'])
})

test('CTL-82 the audit log of a dashboard has the changes that came as proposals, too', { todo: 'CTL-F11: an applied proposal is an entry of the proposal only, so the entries of the dashboard leave the change out' }, async () => {
  const { agent, reviewer } = await cast()
  const { id } = await makeDashboard('audited_target')
  const { proposal } = await propose(agent.key, id, titled('Through a proposal'))
  ok(await apply(reviewer, proposal.id), 200)
  const log = await auditOf(id)
  assert.ok(log.some((e) => e.after?.number === 2), `revision 2 is not among ${log.map((e) => e.action)}`)
})

test('CTL-83 the audit log is newest first, is filtered by action, target, person, kind and time, and pages without repeats', async () => {
  const { agent } = await cast()
  await aDashboard()
  const all = (await wholeList('/audit', { limit: 200, since: new Date(Date.now() - 30 * 60 * S).toISOString() })).items
  assert.ok(all.every((e, i) => i === 0 || all[i - 1].at >= e.at), 'newest first')
  assert.equal(new Set(all.map((e) => e.id)).size, all.length)
  const settled = (e) => e.at <= all[0].at && all.some((x) => x.id === e.id) // others may write meanwhile
  const same = async (query, keep) => {
    const { items } = await wholeList('/audit', { limit: 50, since: all.at(-1).at, ...query })
    assert.deepEqual(items.filter(settled).map((e) => e.id), all.filter(keep).map((e) => e.id), JSON.stringify(query))
  }
  await same({ action: 'key.create' }, (e) => e.action === 'key.create')
  await same({ targetType: 'dashboard' }, (e) => e.target.type === 'dashboard')
  await same({ kind: 'agent' }, (e) => e.by.kind === 'agent')
  await same({ subject: `key:${agent.id}` }, (e) => e.by.subject === `key:${agent.id}`)
  await same({ kind: 'key', targetType: 'key', action: 'key.create' }, (e) => e.by.kind === 'key' && e.action === 'key.create')
  const middle = all[Math.floor(all.length / 2)].at
  await same({ until: middle }, (e) => e.at < middle)
  await same({ since: middle }, (e) => e.at >= middle)
  for (const query of [{ since: 'yesterday' }, { until: 'x' }]) refused(await control('GET', '/audit', { query }), 400, 'bad-time')
})

// ───────────────────────── requests that are not as they should be ─────────────────────────

test('CTL-84 the agent JSON API’s errors are `application/problem+json`, as the control plane’s are', { todo: 'CTL-F15: its 401 and 415 are sent as application/json; errors-and-limits gives both APIs the same type' }, async () => {
  const res = await apis['agent JSON']({})
  assert.equal(res.status, 401)
  assert.match(res.headers.get('content-type'), /^application\/problem\+json/)
})

test('CTL-85 a method a path does not have is 405 with `Allow`; a path that is not there is 404 and says where the routes are', async () => {
  for (const [method, path, allow] of [['PUT', '/keys', ['GET', 'POST']], ['PATCH', '/keys/x', ['GET', 'DELETE']], ['POST', '/audit', ['GET']], ['DELETE', '/settings/general', ['GET', 'PUT']]]) {
    const res = await control(method, path)
    assert.deepEqual(res.headers.get('allow').split(/,\s*/).sort(), allow.sort(), `${method} ${path}`)
    refused(res, 405, 'method-not-allowed')
  }
  for (const path of ['/nope', '/keys/', '/KEYS', '/dashboards/a/b/c']) assert.match(refused(await control('GET', path), 404, 'not-found').fix, /openapi\.json/)
})

test('CTL-86 a body must be JSON, said to be JSON, and an object; a tenant is never taken from the request', async () => {
  const good = JSON.stringify({ name: `ctl ${runId} body`, scopes: ['read'], dryRun: true })
  const send = (body, type) => control('POST', '/keys', { body, headers: type ? { 'Content-Type': type } : {} })
  for (const type of ['application/json', 'application/json; charset=utf-8']) ok(await send(good, type), 201)
  for (const type of ['text/plain', 'application/x-www-form-urlencoded', undefined]) refused(await send(good, type), 415, 'not-json', `${type}`)
  for (const body of ['{"name":', new Uint8Array([0x7b, 0xff, 0x7d])]) refused(await send(body, 'application/json'), 400, 'bad-json')
  for (const body of ['', '[]', '5', 'null']) refused(await send(body, 'application/json'), 422, 'invalid', body)
  refused(await send(JSON.stringify({ ...JSON.parse(good), nope: 1 }), 'application/json'), 422, 'invalid')
  refused(await send(JSON.stringify({ ...JSON.parse(good), tenant: 'other' }), 'application/json'), 400, 'tenant-not-accepted')
  refused(await control('GET', '/keys', { query: { tenant: 'other' } }), 400, 'tenant-not-accepted')
})

test('CTL-87 a query parameter that does not exist, or a value it cannot have, is refused, as a wrong field of a body is', { todo: 'CTL-F12: ?by= gives the whole audit log, ?deleted=1 the live dashboards, ?kind=robot an empty list' }, async () => {
  const got = await Promise.all([['/audit', { by: 'nobody' }], ['/audit', { kind: 'robot' }], ['/dashboards', { deleted: '1' }], ['/dashboards', { Tag: 'red' }]].map(async ([path, query]) => [`${path}?${new URLSearchParams(query)}`, (await control('GET', path, { query: { limit: 1, ...query } })).status]))
  assert.deepEqual(got.filter(([, status]) => status !== 400), [])
})

// ───────────────────────── the OpenAPI document ─────────────────────────

let toured
/** Every operation once with its main answers, on things of its own, so that the tests of the document can run alone. */
const tour = () => (toured ??= (async () => {
  const { agent, reviewer } = await cast()
  const { key } = await makeKey('tour', ['read'], { kind: 'agent', expiresAt: new Date(Date.now() + 9_000_000).toISOString() })
  const { id, revision } = await makeDashboard('tour', { spec: everything(`tour_${runId}`), owner: 'team-a', message: 'one' })
  const [k, d] = [`/keys/${key.id}`, `/dashboards/${id}`]
  const go = (method, path, json, more = {}) => control(method, path, { ...(json ? { json } : {}), ...more })
  await go('GET', '/whoami')
  await go('GET', '/whoami', null, { key: null })
  await go('GET', '/keys', null, { query: { limit: 200 } })
  await go('GET', '/keys', null, { key: agent.key })
  await go('POST', '/keys', {})
  await go('GET', k)
  await go('GET', '/keys/k_never')
  await go('POST', `${k}/disable`)
  await go('POST', `${k}/enable`, {})
  await go('POST', '/keys/k_never/enable')
  await go('POST', `${k}/rotate`, { overlapSeconds: 3600 })
  await go('POST', `${k}/rotate`, { overlapSeconds: 5 })
  await go('DELETE', k)
  await go('DELETE', k, { confirmName: key.name })
  await go('GET', '/dashboards', null, { query: { q: runId, tag: 'e2e', owner: 'team-a', deleted: 'false', limit: 1 } })
  await go('POST', '/dashboards', { spec: small(id) })
  await go('POST', '/dashboards', { spec: {} })
  for (const view of ['spec', 'outline', 'resolved', 'nope']) await go('GET', d, null, { query: { view, ...(view === 'resolved' ? { 'var.env': 'dev' } : {}) } })
  const r2 = (await go('PATCH', d, { baseRevision: revision, ops: titled('Two'), message: 'two' })).json.revision
  await go('PATCH', d, { baseRevision: revision, ops: titled('Three') })
  await go('PATCH', d, { ops: titled('Three') })
  const asked = (await go('PATCH', d, { baseRevision: r2, ops: titled('Three'), message: 'three' }, { key: agent.key })).json.proposal
  closeAtEnd(asked.id)
  await go('PUT', `${d}/owner`, { owner: null })
  await go('PUT', `${d}/owner`, { owner: 5 })
  await go('GET', `${d}/revisions`)
  await go('GET', `${d}/revisions/1`)
  await go('GET', `${d}/revisions/9`)
  await go('GET', '/dashboards/never_there/revisions')
  await go('POST', `${d}/revisions/1/revert`, { baseRevision: r2, message: 'back' })
  await go('GET', `${d}/revisions`)
  await go('POST', `${d}/proposals`, { baseRevision: NOT_THERE, message: 'm', ops: titled('x') })
  const made = (await go('POST', `${d}/proposals`, { baseRevision: revision, message: 'both', changes: [{ name: 'a', reason: 'r', ops: titled('A') }, { name: 'b', reason: 'r', ops: [{ op: 'replace', path: '/panels/p_stat/title', value: 'B' }] }] }, { key: agent.key })).json.proposal
  closeAtEnd(made.id)
  const p = `/proposals/${made.id}`
  await go('GET', '/proposals', null, { query: { status: 'all', dashboard: id, limit: 5 } })
  await go('GET', '/proposals', null, { query: { status: 'nope' } })
  await go('GET', p)
  await go('GET', '/proposals/p_never')
  await go('PUT', p, { message: 'both, edited', changes: made.changes })
  await go('PUT', p, {})
  await go('POST', `${p}/apply`, { changes: ['zz'] })
  await go('POST', `${p}/apply`, { changes: ['a'], message: 'only a' }, { key: reviewer.key })
  await go('POST', `${p}/apply`, {})
  await go('GET', p)
  await go('POST', `/proposals/${asked.id}/decline`, {})
  await go('POST', `/proposals/${asked.id}/decline`, { reason: 'no' })
  const spec = small(`tour_new_${runId}`)
  const fresh = (await go('POST', '/proposals', { spec, message: 'new' }, { key: agent.key })).json.proposal
  closeAtEnd(fresh.id)
  await go('POST', '/proposals', { spec, message: 'new' }, { key: agent.key })
  await go('POST', '/proposals', { spec: {}, message: 'new' })
  await go('GET', '/settings')
  await go('GET', '/settings', null, { key: agent.key })
  for (const section of [...SECTIONS, 'nope']) await go('GET', `/settings/${section}`)
  await go('PUT', '/settings/general', { value: {}, dryRun: true })
  await go('PUT', '/settings/general', { value: { nope: 1 }, dryRun: true })
  await go('PUT', '/settings/general', { value: {}, version: 1e6, dryRun: true })
  const log = (await go('GET', '/audit', null, { query: { targetId: id, targetType: 'dashboard', action: 'dashboard.patch', kind: 'key', since: '2026-01-01T00:00:00Z', until: '2100-01-01T00:00:00Z', limit: 1 } })).json.items
  await go('GET', '/audit', null, { query: { limit: 200 } })
  await go('GET', '/audit', null, { query: { since: 'x' } })
  await go('GET', `/audit/${log[0].id}`)
  await go('GET', '/audit/a_never')
  await go('DELETE', d, {}, { headers: { 'If-Match': `"${NOT_THERE}"` } })
  await go('DELETE', d)
  await go('GET', d)
  await go('GET', '/dashboards', null, { query: { deleted: 'true', q: runId } })
  await go('POST', `${d}/restore`)
  await go('POST', `${d}/restore`)
})())

/** Where the answers and the document are known to differ. Each is a finding, and a `todo` test below or above is for the right behaviour: take the line out with it. */
const KNOWN = [
  /^PATCH \/dashboards\/\{dashboard\} 202 is not listed$/, // CTL-92, CTL-F7
  /^POST \/proposals 200 is not listed$/,
  /^[A-Z]+ \S+ (413|415) is not listed$/,
  /^POST \/keys\/\{key\}\/(disable|enable) 422 is not listed$/,
  /^PUT \/dashboards\/\{dashboard\}\/owner 409 is not listed$/,
  /^[A-Z]+ \S+ (200|201|202): (\/items\/\[\])?\/(dryRun|usage|deletedBy|current|revertedTo|overlapSeconds|appliedChanges|skippedChanges|proposal) is not described$/, // CTL-93, CTL-F7
  /^POST \/proposals\/\{proposal\}\/(apply|decline) 409: \/status: not integer$/, // CTL-58, CTL-F6
  /^PUT \/proposals\/\{proposal\} 409: \/status: not integer$/,
  /^GET \/(audit|dashboards) query parameter (by|Tag) is not listed$/, // CTL-87, CTL-F12
  /^POST \/keys the request that was accepted: \/expiresAt: not a date-time$/, // CTL-08, CTL-F13
  /^[A-Z]+ \S+ the request that was accepted: \/dryRun: not boolean$/, // CTL-18, CTL-F1
  /^POST \/keys\/\{key\}\/(disable|enable|rotate) query parameter dryRun is not listed$/, // CTL-93, CTL-F7
  /^POST \/keys query parameter dryRun is not listed$/,
]

test('CTL-90 every operation of the control plane answers as the OpenAPI document says, when it succeeds and when it refuses', async () => {
  await tour()
  const operations = Object.entries((await openapi()).paths).flatMap(([path, item]) => Object.keys(item).map((m) => `${m.toUpperCase()} ${path.replace(CONTROL, '')}`).filter(() => path.startsWith(CONTROL) && !path.includes('/oauth/')))
  assert.equal(operations.length, 30) // the four OAuth operations belong to the MCP suite
  const ran = (good) => new Set(exchanges.filter((e) => e.status < 300 === good).map((e) => e.operation))
  assert.deepEqual(operations.filter((o) => !ran(true).has(o)), [], 'never succeeded')
  assert.deepEqual(operations.filter((o) => !ran(false).has(o)), [], 'never refused')
  const differ = new Set(exchanges.flatMap((e) => e.problems.map((p) => `${e.operation} ${p}`)))
  assert.deepEqual([...differ].filter((d) => !KNOWN.some((k) => k.test(d))), [], `of ${exchanges.length} exchanges`)
})

test('CTL-91 the control plane’s own document has the same operations as its part of /openapi.json', async () => {
  const own = ok(await http('GET', `${CONTROL}/openapi.json`), 200).json
  const all = await openapi()
  const part = Object.fromEntries(Object.entries(all.paths).filter(([p]) => p.startsWith(CONTROL)))
  assert.deepEqual(own.paths, part)
})

test('CTL-92 the document lists every status an operation answers with', { todo: 'CTL-F7: 202 of PATCH and 200 of POST /proposals are only in prose; 415 is nowhere, 413 on four operations, and the 422 of disable and enable is missing' }, async () => {
  const { paths } = await openapi()
  const statuses = (method, path) => Object.keys(paths[CONTROL + path][method].responses)
  const missing = [
    ['patch', '/dashboards/{dashboard}', '202'], ['post', '/proposals', '200'], ['post', '/keys/{key}/disable', '422'], ['post', '/keys/{key}/enable', '422'],
    ...['413', '415'].flatMap((s) => [['post', '/keys', s], ['put', '/settings/{section}', s], ['put', '/proposals/{proposal}', s]]),
  ].filter(([m, p, s]) => !statuses(m, p).includes(s))
  assert.deepEqual(missing, [])
})

test('CTL-93 the document describes every field of the answers', { todo: 'CTL-F7: dryRun, usage, deletedBy, revertedTo, overlapSeconds, appliedChanges, skippedChanges and proposal are not in it' }, async () => {
  await tour()
  ok(await control('GET', '/keys'), 200)
  assert.deepEqual([...new Set(exchanges.flatMap((e) => e.problems.filter((p) => p.endsWith('is not described')).map((p) => `${e.operation} ${p}`)))], [])
})

test('CTL-94 the document describes a dashboard and the value of a setting', { todo: 'CTL-F7: both are `type: object` and nothing more, although docs/dashboards-and-monitors says /openapi.json has every schema' }, async () => {
  const doc = await openapi()
  const body = (method, path) => deref(doc, doc.paths[CONTROL + path][method].requestBody.content['application/json'].schema)
  const spec = deref(doc, body('post', '/dashboards').properties.spec)
  const value = deref(doc, body('put', '/settings/{section}').properties.value)
  assert.ok(spec.properties?.panels, `spec: ${JSON.stringify(spec)}`)
  assert.ok(value.properties || value.anyOf || value.oneOf, `value: ${JSON.stringify(value)}`)
})

test('CTL-95 every error code the control plane answers with is in the documentation’s table, with its status', async () => {
  await tour()
  const page = ok(await http('GET', '/docs/errors-and-limits.md'), 200).text
  const section = page.split('{#control-codes}')[1].split('\n## ')[0]
  const listed = new Map([...section.matchAll(/^\| `([\w-]+)` \| (.+) \|$/gm)].map(([, code, statuses]) => [code, statuses.match(/\d{3}/g)]))
  assert.ok(listed.size > 40, `${listed.size} codes in the table`)
  const seen = new Set(exchanges.filter((e) => e.code).map((e) => `${e.code} ${e.status}`))
  assert.ok(seen.size > 15, [...seen].join(', '))
  assert.deepEqual([...seen].filter((x) => !listed.get(x.split(' ')[0])?.includes(x.split(' ')[1])), [])
})
