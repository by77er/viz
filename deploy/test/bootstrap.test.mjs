// deploy/bootstrap.mjs itself, with wrangler, the secret API and the network replaced
// (review d83-keys, M-2, m-2, m-5, m-6): each key is handed over the moment it exists, the key
// files are new 0600 files that never follow a link, a rerun says what exists, and the log never
// holds a key. A run stopped by a real signal is bootstrap-signals.test.mjs's.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { closeSync, existsSync, fstatSync, lstatSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync, writeSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Stopped, bootstrap } from '../bootstrap.mjs'
import { closeKeyFd, namesFd, openNewKeyFile, replaceKeyFile, writeKeyFd, writeNewKeyFile } from '../lib/keyfile.mjs'
import { OWNER_SCOPES } from '../lib/owner.mjs'

const FIRST = 'viz_FIRSTxxxxxxxxxxx_firstsecret'
const OWNER = 'viz_OWNERxxxxxxxxxxx_ownersecret'
const SMOKE = 'viz_SMOKExxxxxxxxxxx_smokesecret'
const KEYS = [FIRST, OWNER, SMOKE]

/** A clock only `sleep` moves; it stops a run that would ask for ever. */
const clock = (stopAfter = 200) => {
  let t = 1_000_000
  let naps = 0
  return {
    now: () => t,
    sleep: async (ms) => {
      if (++naps > stopAfter) throw new Error(`asked again ${stopAfter} times`)
      t += ms
    },
    elapsed: () => t - 1_000_000,
  }
}

/** A deployment: the gateway's bootstrap route and control's key routes, as the fakes in owner.test.mjs. */
function fakeWorld({ hang = false, boot = [201], createOwner = 201, whoami = 200, secretLeft = false, keyFile = null } = {}) {
  const events = []
  const logs = []
  const printed = []
  let bootCalls = 0
  const json = (status, b) => new Response(JSON.stringify(b), { status, headers: { 'Content-Type': 'application/json' } })
  const fileNow = () => {
    try {
      return readFileSync(keyFile, 'utf8').trim()
    } catch {
      return null
    }
  }
  const fetchFn = async (url, init) => {
    const u = new URL(url)
    const body = init.body ? JSON.parse(init.body) : undefined
    events.push({ what: `${init.method} ${u.pathname}`, file: keyFile ? fileNow() : null, printed: printed.length })
    if (u.pathname === '/api/v1/bootstrap') {
      if (hang) {
        const socket = setTimeout(() => {}, 10_000) // a request in flight keeps Node's loop alive; AbortSignal.timeout's timer does not
        return new Promise((_r, reject) => init.signal.addEventListener('abort', () => (clearTimeout(socket), reject(init.signal.reason))))
      }
      const status = boot[Math.min(bootCalls++, boot.length - 1)]
      if (status === 0) throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } })
      if (status === 201) return json(201, { tenant: 't1', key: FIRST, keyId: 'k_first', scopes: ['admin'] })
      if (status === 409) return json(409, { code: 'tenant-exists' })
      // The gateway's own refusal (deploy/gateway/src/index.ts, `bootstrap`), and one from something in front of it.
      if (status === 401) return new Response(JSON.stringify({ error: 'invalid bootstrap token' }), { status, headers: { 'Content-Type': 'application/json', 'x-viz-route': 'bootstrap' } })
      if (status === 'proxy 401') return new Response('<h1>Sign in</h1>', { status: 401, headers: { 'Content-Type': 'text/html' } })
      return json(status, { error: 'nope' })
    }
    if (u.pathname === '/api/v1/control/keys' && init.method === 'POST') {
      if (body.name === 'smoke') return json(201, { key: { id: 'k_smoke' }, secret: SMOKE })
      if (createOwner !== 201) return json(createOwner, { code: 'too-many-keys', detail: 'no room' })
      return json(201, { key: { id: 'k_owner', name: body.name, scopes: body.scopes }, secret: OWNER })
    }
    if (init.method === 'DELETE') return json(200, { deleted: 'k_first' })
    if (u.pathname.endsWith('/whoami')) return whoami === 200 ? json(200, { tenant: 't1', scopes: [...OWNER_SCOPES] }) : json(whoami, { error: 'control did not answer; retry' })
    return json(404, {})
  }
  const signals = new EventEmitter()
  const listening = () => ['SIGINT', 'SIGTERM', 'SIGHUP'].map((s) => signals.listenerCount(s))
  const deps = {
    signals,
    endBy: (signal) => events.push({ what: `ended by ${signal}` }),
    fetchFn,
    wrangler: async (args) => void events.push({ what: `wrangler ${args.slice(0, 2).join(' ')}`, listening: listening() }),
    listSecrets: async () => (secretLeft ? [{ name: 'VIZ_BOOTSTRAP' }] : []),
    // Long ago: what is listed before this run sets its own is not waited for (bootstrap-turns.test.mjs is about that).
    listVersions: async () => [{ annotations: { 'workers/triggered_by': 'secret' }, metadata: { created_on: '1970-01-01T00:00:00Z' } }],
    deleteSecret: async () => {},
    loadManifest: () => ({ workers: [{ name: 'viz-gw', public: true }] }),
    publicUrl: async () => 'https://viz.example',
    log: (...a) => logs.push(a.join(' ')),
    print: (line) => {
      printed.push(line)
      events.push({ what: 'print', line })
    },
    ...clock(),
  }
  return { deps, events, logs, printed, signals, listening }
}

const dir = () => mkdtempSync(join(tmpdir(), 'viz-bootstrap-'))
/** No log line ever holds any part of a key. */
const noKeysIn = (logs) => {
  for (const l of logs) {
    assert.doesNotMatch(l, /viz_[A-Za-z0-9]/)
    for (const k of KEYS) assert.ok(!l.includes(k.split('_')[2]), l)
  }
}

test('with --key-file: the first key is in the file before the owner key is asked for, and the owner key replaces it before the delete', async () => {
  const d = dir()
  const keyFile = join(d, 'owner.key')
  const w = fakeWorld({ keyFile })
  const r = await bootstrap({ tenant: 't1', keyFile }, w.deps)
  assert.equal(r.owner, true)
  assert.equal(readFileSync(keyFile, 'utf8'), OWNER + '\n')
  assert.equal(statSync(keyFile).mode & 0o777, 0o600)
  const at = (what) => w.events.find((e) => e.what === what)
  assert.equal(at('POST /api/v1/control/keys').file, FIRST)
  assert.equal(at('DELETE /api/v1/control/keys/k_first').file, OWNER)
  assert.equal(at('GET /api/v1/control/whoami').file, OWNER)
  assert.deepEqual(w.printed, [])
  noKeysIn(w.logs)
  assert.match(w.logs.at(-1), /owner key for t1, in .*owner\.key \(scopes admin, read, dashboards:read, monitors:read, monitors:ack\)\. It signs in to the web app/)
  rmSync(d, { recursive: true })
})

test('to stdout: the first key is printed at once and the owner key before the delete; the secret is removed after the first key is out', async () => {
  const w = fakeWorld()
  await bootstrap({ tenant: 't1' }, w.deps)
  assert.deepEqual(w.printed, [FIRST, OWNER])
  const order = w.events.map((e) => (e.what === 'print' ? `print ${e.line === FIRST ? 'first' : 'owner'}` : e.what))
  assert.deepEqual(order, [
    'wrangler secret put',
    'POST /api/v1/bootstrap',
    'print first',
    'wrangler secret delete',
    'POST /api/v1/control/keys',
    'print owner',
    'DELETE /api/v1/control/keys/k_first',
    'GET /api/v1/control/whoami',
  ])
  noKeysIn(w.logs)
  assert.match(w.logs.at(-1), /The first key printed before it no longer works/)
})

test('an existing --key-file, a dangling link and an existing --smoke-key-file are refused before anything is created', async () => {
  const d = dir()
  const existing = join(d, 'k')
  writeFileSync(existing, 'old key\n', { mode: 0o644 })
  const link = join(d, 'link')
  symlinkSync(join(d, 'nowhere'), link)
  for (const opts of [{ keyFile: existing }, { keyFile: link }, { smokeKeyFile: existing }]) {
    const w = fakeWorld()
    await assert.rejects(bootstrap({ tenant: 't1', ...opts }, w.deps), /exists|symbolic link/)
    assert.deepEqual(w.events, []) // no secret put, no request
  }
  assert.equal(readFileSync(existing, 'utf8'), 'old key\n')
  assert.equal(statSync(existing).mode & 0o777, 0o644)
  assert.ok(lstatSync(link).isSymbolicLink())
  rmSync(d, { recursive: true })
})

test('a 409 says this run created nothing; after an unanswered attempt it says that attempt may have provisioned', async () => {
  const plain = fakeWorld({ boot: [409] })
  await assert.rejects(bootstrap({ tenant: 't1' }, plain.deps), (e) => /already has keys: this run created nothing.*no way back/.test(e.message))
  assert.ok(plain.events.some((e) => e.what === 'wrangler secret delete'))
  const lost = fakeWorld({ boot: [0, 409] })
  await assert.rejects(bootstrap({ tenant: 't1' }, lost.deps), (e) => /earlier attempt of this run got no answer \(1 time\) and may have provisioned it/.test(e.message) && !/created nothing/.test(e.message))
  const down = fakeWorld({ boot: [502] })
  await assert.rejects(bootstrap({ tenant: 't1' }, down.deps), /may have provisioned the tenant/)
})

// A location takes up a new version of the gateway some time after it is made (up to about 34 s measured), and until
// then answers with the secret of the run before (401) or with none (404).
const asked = (w) => w.events.filter((e) => e.what === 'POST /api/v1/bootstrap').length

test('a location that still holds the run before\'s secret (401), or none yet (404), is waited out, and the log says once why it waits', async () => {
  for (const boot of [[401, 401, 401, 201], [404, 401, 404, 201], [401, 0, 401, 201]]) {
    const w = fakeWorld({ boot })
    const t = clock()
    const r = await bootstrap({ tenant: 't1' }, { ...w.deps, ...t })
    assert.equal(r.owner, true, boot.join())
    assert.equal(asked(w), boot.length)
    assert.deepEqual(w.printed, [FIRST, OWNER])
    assert.equal(w.logs.filter((l) => /answered 401: most likely it still holds an earlier run's one-time secret/.test(l)).length, 1, w.logs.join('\n'))
    noKeysIn(w.logs)
  }
})

test('a 401 that lasts is a real mismatch: the run ends at the bound, removes its secret, and says what was answered, that nothing was created and what it can mean', async () => {
  const w = fakeWorld({ boot: [404, 401] })
  const t = clock()
  let error
  await assert.rejects(bootstrap({ tenant: 't1' }, { ...w.deps, ...t }), (e) => ((error = e.message), true))
  assert.match(error, /bootstrap failed: 401 \{"error":"invalid bootstrap token"\}/)
  assert.match(error, /In 90 s no answer accepted this run's one-time token \(401 \d+ times, 404 1 time\)/)
  assert.match(error, /real mismatch: another bootstrap of viz-gw replaced this run's secret .* does not lead to viz-gw, or something in between changes the Authorization header/)
  assert.match(error, /Nothing was created: run it again/)
  assert.doesNotMatch(error, /may have provisioned/)
  assert.ok(t.elapsed() >= 90_000 && t.elapsed() <= 96_000, `gave up after ${t.elapsed()} ms`)
  assert.ok(asked(w) >= 25 && asked(w) <= 35, `asked ${asked(w)} times`)
  assert.ok(w.events.some((e) => e.what === 'wrangler secret delete'))
  assert.deepEqual(w.printed, [])
})

test('a 404 that lasts says both things it can mean: another address, or a second bootstrap that ended first and deleted this run\'s secret', async () => {
  const w = fakeWorld({ boot: [404] })
  const t = clock()
  let error
  await assert.rejects(bootstrap({ tenant: 't1' }, { ...w.deps, ...t }), (e) => ((error = e.message), true))
  assert.match(error, /^bootstrap failed: 404 .* In 90 s no answer accepted this run's one-time token \(404 \d+ times\)\. A 404 that lasts means that https:\/\/viz\.example does not lead to viz-gw, or that another bootstrap of viz-gw, which ended first, deleted this run's secret \(run one at a time\)\. Nothing was created: run it again\.$/)
  assert.ok(t.elapsed() >= 90_000 && t.elapsed() <= 96_000)
})

test('the one-time token is in no log line and no error, waiting or giving up', async () => {
  for (const boot of [[401, 201], [401], [404]]) {
    const w = fakeWorld({ boot })
    const token = Buffer.alloc(32, 7)
    let error = ''
    await bootstrap({ tenant: 't1' }, { ...w.deps, ...clock(), randomBytes: () => token }).catch((e) => (error = e.message))
    const text = [...w.logs, error].join('\n')
    assert.ok(!text.includes(token.toString('base64url')), text)
  }
})

test('after an unanswered attempt, a run that ends refused does not say that nothing was created', async () => {
  for (const [boot, status] of [[[0, 401], 401], [[0, 0, 404], 404]]) {
    const w = fakeWorld({ boot })
    await assert.rejects(bootstrap({ tenant: 't1' }, { ...w.deps, ...clock() }), (e) => {
      assert.match(e.message, new RegExp(`bootstrap failed: ${status} `))
      assert.match(e.message, new RegExp(`An earlier attempt got no answer \\(${boot.length - 1} times?\\) and may have provisioned the tenant`))
      assert.doesNotMatch(e.message, /Nothing was created/)
      return true
    })
  }
})

test('the signals are listened to only while there is something to take back: not before a path is accepted, not once the secret is gone, not after the run', async () => {
  const w = fakeWorld()
  let atOwnerKey = null
  const fetchFn = async (url, init) => {
    if (new URL(url).pathname === '/api/v1/control/keys') atOwnerKey = w.listening()
    return w.deps.fetchFn(url, init)
  }
  await bootstrap({ tenant: 't1' }, { ...w.deps, fetchFn })
  assert.deepEqual(w.events.filter((e) => e.listening).map((e) => [e.what, e.listening]), [['wrangler secret put', [1, 1, 1]], ['wrangler secret delete', [1, 1, 1]]])
  assert.deepEqual(atOwnerKey, [0, 0, 0])
  assert.deepEqual(w.listening(), [0, 0, 0])
  const d = dir()
  for (const [boot, opts] of [[[409], {}], [[502], {}], [[201], { keyFile: join(d, 'no-such-dir', 'k') }]]) {
    const refused = fakeWorld({ boot })
    await assert.rejects(bootstrap({ tenant: 't1', ...opts }, refused.deps))
    assert.deepEqual(refused.listening(), [0, 0, 0], boot.join())
  }
  rmSync(d, { recursive: true })
})

test('a signal before the secret is set: nothing was done, and nothing is set or asked', async () => {
  const d = dir()
  const keyFile = join(d, 'owner.key')
  const w = fakeWorld()
  const publicUrl = async () => (w.signals.emit('SIGINT'), 'https://viz.example')
  await assert.rejects(bootstrap({ tenant: 't1', keyFile }, { ...w.deps, publicUrl }), (e) => e instanceof Stopped && e.signal === 'SIGINT' && e.message === 'stopped by SIGINT. Nothing was done.')
  assert.deepEqual(w.events, [])
  assert.ok(!existsSync(keyFile))
  assert.doesNotMatch(w.logs.join('\n'), /secret/)
  rmSync(d, { recursive: true })
})

test('a signal does not hide how the asking had ended: a refusal, an answer that never came, a put that failed', async () => {
  // Each time during the deletion of the secret, or as the put fails.
  const during = (w, prefix, fail) => async (args) => {
    await w.deps.wrangler(args)
    if (args.slice(0, 2).join(' ') === prefix) {
      w.signals.emit('SIGTERM')
      if (fail) throw new Error('wrangler secret put exited 1')
    }
  }
  const stopped = async (boot, prefix, fail) => {
    const w = fakeWorld({ boot })
    let error
    await assert.rejects(bootstrap({ tenant: 't1' }, { ...w.deps, ...clock(), wrangler: during(w, prefix, fail) }), (e) => ((error = e), true))
    assert.ok(error instanceof Stopped && error.signal === 'SIGTERM', String(error))
    return error.message
  }
  assert.match(await stopped([409], 'secret delete'), /^tenant t1 already has keys: this run created nothing\./)
  assert.match(await stopped([401], 'secret delete'), /^bootstrap failed: 401 .* A 401 that lasts is a real mismatch/)
  assert.match(await stopped([502], 'secret delete'), /^bootstrap failed: 502 .* may have provisioned the tenant/)
  assert.equal(await stopped([201], 'secret put', true), 'stopped by SIGTERM before t1 had a key. Nothing was created: run it again. Also: wrangler secret put exited 1')
  // Stopped while a request that got no answer was under way: it may have been the one that made the key.
  const w = fakeWorld({ boot: [0] })
  const fetchFn = async (url, init) => (w.signals.emit('SIGINT'), w.deps.fetchFn(url, init))
  await assert.rejects(bootstrap({ tenant: 't1' }, { ...w.deps, ...clock(), fetchFn }), (e) => /^stopped by SIGINT before t1 had a key\. The request may have provisioned the tenant/.test(e.message) && !/Nothing was created/.test(e.message))
  assert.equal(asked(w), 1)
})

test('a 401 that is not the gateway\'s own (a proxy or a login page in front) ends the run at once', async () => {
  const w = fakeWorld({ boot: ['proxy 401', 201] })
  await assert.rejects(bootstrap({ tenant: 't1' }, { ...w.deps, ...clock() }), (e) => /bootstrap failed: 401/.test(e.message) && !/earlier run|real mismatch/.test(e.message))
  assert.equal(asked(w), 1)
  assert.ok(w.events.some((e) => e.what === 'wrangler secret delete'))
})

test('a secret that cannot be removed does not cost the key: it is handed over first, and the error says both', async () => {
  const d = dir()
  const keyFile = join(d, 'owner.key')
  const w = fakeWorld({ secretLeft: true, keyFile })
  await assert.rejects(bootstrap({ tenant: 't1', keyFile }, w.deps), (e) => /keys above were handed over, but: the secret VIZ_BOOTSTRAP is still set/.test(e.message))
  assert.equal(readFileSync(keyFile, 'utf8'), OWNER + '\n')
  rmSync(d, { recursive: true })
})

test('whoami not answering: "scopes not confirmed", and no claim that the key signs in', async () => {
  const w = fakeWorld({ whoami: 502 })
  await bootstrap({ tenant: 't1' }, w.deps)
  const last = w.logs.at(-1)
  assert.match(last, /scopes not confirmed/)
  assert.doesNotMatch(last, /signs in/)
  assert.doesNotMatch(last, /monitors:ack/)
  noKeysIn(w.logs)
})

test('the owner key not made: the first key is the one to keep, in the file', async () => {
  const d = dir()
  const keyFile = join(d, 'owner.key')
  const w = fakeWorld({ createOwner: 409, keyFile })
  const r = await bootstrap({ tenant: 't1', keyFile }, w.deps)
  assert.equal(r.owner, false)
  assert.equal(readFileSync(keyFile, 'utf8'), FIRST + '\n')
  assert.match(w.logs.join('\n'), /the key to keep is the first key/)
  noKeysIn(w.logs)
  rmSync(d, { recursive: true })
})

test('the smoke key goes to a new 0600 file, made with the owner key, and is never printed or logged', async () => {
  const d = dir()
  const smokeKeyFile = join(d, 'smoke.key')
  const w = fakeWorld()
  await bootstrap({ tenant: 't1', smokeKeyFile }, w.deps)
  assert.equal(readFileSync(smokeKeyFile, 'utf8'), SMOKE + '\n')
  assert.equal(statSync(smokeKeyFile).mode & 0o777, 0o600)
  assert.ok(!w.printed.includes(SMOKE))
  noKeysIn(w.logs)
  rmSync(d, { recursive: true })
})

test('the bootstrap request has a timeout: a gateway that never answers ends the run, with the truth about what may exist', async () => {
  const w = fakeWorld({ hang: true })
  let t = 0
  await assert.rejects(bootstrap({ tenant: 't1' }, { ...w.deps, timeoutMs: 20, now: () => (t += 40_000) }), (e) => /bootstrap failed: 0 "no answer in 0\.02 s".*may have provisioned/.test(e.message))
  assert.ok(w.events.some((e) => e.what === 'wrangler secret delete'))
})

test('a key file is never written through a link or over a file, and a replacement replaces the name, not what a link points to', () => {
  const d = dir()
  const target = join(d, 'target')
  writeFileSync(target, 'precious\n', { mode: 0o644 })
  const link = join(d, 'link')
  symlinkSync(target, link)
  assert.throws(() => writeNewKeyFile(link, 'viz_x_y\n'), { code: 'EEXIST' })
  assert.throws(() => writeNewKeyFile(target, 'viz_x_y\n'), { code: 'EEXIST' })
  assert.equal(readFileSync(target, 'utf8'), 'precious\n')
  replaceKeyFile(link, 'viz_x_z\n')
  assert.ok(!lstatSync(link).isSymbolicLink())
  assert.equal(readFileSync(link, 'utf8'), 'viz_x_z\n')
  assert.equal(statSync(link).mode & 0o777, 0o600)
  assert.equal(readFileSync(target, 'utf8'), 'precious\n')
  rmSync(d, { recursive: true })
})

// Review d83-keys-r2, N-2: a key file that cannot be created stops the run before a key exists, and a
// write that fails after a key exists prints that key and says why. The secret goes whatever happens.
const REAL_FILES = { open: openNewKeyFile, write: writeKeyFd, replace: replaceKeyFile, close: closeKeyFd, names: namesFd }
const failing = (code) => () => {
  throw Object.assign(new Error(`${code}: simulated`), { code })
}

test('R1: a --key-file in a directory that does not exist is refused before the secret is set or a request is sent', async () => {
  const d = dir()
  for (const opts of [{ keyFile: join(d, 'no-such-dir', 'owner.key') }, { smokeKeyFile: join(d, 'no-such-dir', 'smoke.key') }, { keyFile: join(d, 'ok.key'), smokeKeyFile: join(d, 'nope', 'smoke.key') }]) {
    const w = fakeWorld()
    await assert.rejects(bootstrap({ tenant: 't1', ...opts }, w.deps), /cannot be created \(ENOENT\)\. Nothing was done\./)
    assert.deepEqual(w.events, [])
    assert.ok(!existsSync(join(d, 'ok.key')), 'the file this run had created is removed again')
  }
  rmSync(d, { recursive: true })
})

test('R3: a file that appears at the path after the check is refused before the secret is set, and is left alone', async () => {
  const d = dir()
  const keyFile = join(d, 'owner.key')
  const w = fakeWorld()
  const racing = { ...REAL_FILES, open: (p) => (writeFileSync(p, 'someone else\n'), openNewKeyFile(p)) }
  await assert.rejects(bootstrap({ tenant: 't1', keyFile }, { ...w.deps, keyFiles: racing }), /--key-file .* cannot be created \(EEXIST\)\. Nothing was done\./)
  assert.deepEqual(w.events, [])
  assert.equal(readFileSync(keyFile, 'utf8'), 'someone else\n')
  // Any other open failure (EACCES, EROFS) the same way.
  const w2 = fakeWorld()
  await assert.rejects(bootstrap({ tenant: 't1', keyFile: join(d, 'x.key') }, { ...w2.deps, keyFiles: { ...REAL_FILES, open: failing('EACCES') } }), /cannot be created \(EACCES\)/)
  assert.deepEqual(w2.events, [])
  rmSync(d, { recursive: true })
})

test('a first-key write that fails after provisioning prints the key, says why, and the owner key is printed too; the secret is removed', async () => {
  const d = dir()
  const keyFile = join(d, 'owner.key')
  const w = fakeWorld({ keyFile })
  const r = await bootstrap({ tenant: 't1', keyFile }, { ...w.deps, keyFiles: { ...REAL_FILES, write: failing('ENOSPC') } })
  assert.equal(r.owner, true)
  assert.deepEqual(w.printed, [FIRST, OWNER])
  assert.ok(w.logs.some((l) => /writing the first key to .*owner\.key failed \(ENOSPC\), so it is printed below instead/.test(l)), w.logs.join('\n'))
  assert.ok(w.logs.some((l) => /the key to keep is the owner key for t1, printed above/.test(l)), w.logs.join('\n'))
  // printed before the owner key is asked for, and the secret is gone
  const firstPrint = w.events.findIndex((e) => e.what === 'print')
  assert.ok(firstPrint < w.events.findIndex((e) => e.what === 'POST /api/v1/control/keys'))
  assert.ok(w.events.some((e) => e.what === 'wrangler secret delete'))
  assert.ok(!existsSync(keyFile), 'no empty or partial key file is left')
  noKeysIn(w.logs)
  rmSync(d, { recursive: true })
})

test('an owner-key replacement that fails prints the owner key and says the file holds the first key (N-8)', async () => {
  const d = dir()
  const keyFile = join(d, 'owner.key')
  const w = fakeWorld({ keyFile })
  const r = await bootstrap({ tenant: 't1', keyFile }, { ...w.deps, keyFiles: { ...REAL_FILES, replace: failing('ENOSPC') } })
  assert.equal(r.owner, true)
  assert.deepEqual(w.printed, [OWNER])
  assert.ok(w.logs.some((l) => /the owner key for t1 exists, but writing it to .* failed \(ENOSPC\), so it is printed below instead.* still holds the first key/.test(l)), w.logs.join('\n'))
  assert.ok(w.logs.some((l) => /the key to keep is the owner key for t1, printed above/.test(l)), w.logs.join('\n'))
  // printed before the first key is deleted
  assert.ok(w.events.findIndex((e) => e.what === 'print') < w.events.findIndex((e) => e.what === 'DELETE /api/v1/control/keys/k_first'))
  noKeysIn(w.logs)
  rmSync(d, { recursive: true })
})

test('a smoke-key write that fails prints the smoke key and says why', async () => {
  const d = dir()
  const smokeKeyFile = join(d, 'smoke.key')
  const w = fakeWorld()
  let n = 0
  const write = (fd, text) => (n++ === 0 ? failing('EIO')() : writeKeyFd(fd, text))
  await bootstrap({ tenant: 't1', smokeKeyFile }, { ...w.deps, keyFiles: { ...REAL_FILES, write } })
  assert.ok(w.printed.includes(SMOKE))
  assert.ok(w.logs.some((l) => /writing the key "smoke" to .* failed \(EIO\)/.test(l)))
  noKeysIn(w.logs)
  rmSync(d, { recursive: true })
})

test('the secret is removed even when setting it fails or handing over the first key throws; when it cannot be, the error says that too', async () => {
  const closed = { print: () => { throw new Error('stdout closed') } }
  // wrangler reports a failure although the secret was set.
  const putFails = (w) => ({ wrangler: async (args) => { await w.deps.wrangler(args); if (args[1] === 'put') throw new Error('wrangler secret put exited 1') } })
  for (const [secretLeft, said] of [[false, ''], [true, ' Also: the secret VIZ_BOOTSTRAP is still set on viz-gw. If another bootstrap of viz-gw is running, it is that run\'s: leave it. If not, delete it with ']]) {
    for (const [why, deps] of [['stdout closed', () => closed], ['wrangler secret put exited 1', putFails]]) {
      const w = fakeWorld({ secretLeft })
      let error
      await assert.rejects(bootstrap({ tenant: 't1' }, { ...w.deps, ...deps(w) }), (e) => ((error = e.message), true))
      assert.ok(secretLeft ? error.startsWith(`${why}${said}`) : error === why, error)
      assert.ok(w.events.some((e) => e.what === 'wrangler secret delete'))
    }
  }
})

test('the one-time secret expires ten minutes after it was made; where wrangler cannot delete it, the API does', async () => {
  const w = fakeWorld()
  const made = w.deps.now()
  const deleted = []
  let set
  const wrangler = async (args, { input }) => {
    if (args[1] === 'put') set = JSON.parse(input)
    if (args[1] === 'delete') throw new Error('wrangler secret delete exited 1')
  }
  await bootstrap({ tenant: 't1' }, { ...w.deps, wrangler, deleteSecret: async (...a) => void deleted.push(a) })
  assert.equal(set.expiresAt - made, 10 * 60_000)
  assert.deepEqual(deleted, [['viz-gw', 'VIZ_BOOTSTRAP']])
})

test('a run that provisions nothing leaves no empty key file behind', async () => {
  const d = dir()
  const keyFile = join(d, 'owner.key')
  const smokeKeyFile = join(d, 'smoke.key')
  const w = fakeWorld({ boot: [409] })
  await assert.rejects(bootstrap({ tenant: 't1', keyFile, smokeKeyFile }, w.deps), /already has keys/)
  assert.ok(!existsSync(keyFile) && !existsSync(smokeKeyFile))
  rmSync(d, { recursive: true })
})

// Review d83-keys-r3, N3-3: the path is checked again after the write; a key is never said to be "in"
// a path that no longer names the file it went to.
test('N3-3 (R4): a --key-file moved while bootstrap runs: the first key and the owner key are printed, and no log names the path as holding a key', async () => {
  const d = dir()
  const keyFile = join(d, 'owner.key')
  const moved = join(d, 'moved.key')
  const w = fakeWorld({ keyFile })
  let n = 0
  const write = (fd, text) => {
    if (n++ === 0) renameSync(keyFile, moved) // someone moves it after the open, before the write
    writeKeyFd(fd, text)
  }
  const r = await bootstrap({ tenant: 't1', keyFile }, { ...w.deps, keyFiles: { ...REAL_FILES, write } })
  assert.equal(r.owner, true)
  assert.deepEqual(w.printed, [FIRST, OWNER])
  assert.ok(w.logs.some((l) => /owner\.key was moved, removed or replaced while bootstrap ran, so the first key is printed below instead/.test(l)), w.logs.join('\n'))
  assert.ok(w.logs.some((l) => /the key to keep is the owner key for t1, printed above/.test(l)), w.logs.join('\n'))
  assert.ok(!w.logs.some((l) => /in .*owner\.key/.test(l)), w.logs.join('\n'))
  assert.ok(!existsSync(keyFile), 'nothing is made at the old path')
  // printed before the owner key is asked for
  assert.ok(w.events.findIndex((e) => e.what === 'print') < w.events.findIndex((e) => e.what === 'POST /api/v1/control/keys'))
  noKeysIn(w.logs)
  rmSync(d, { recursive: true })
})

test('N3-3 (R3b): a --key-file removed and made again by someone else: both keys printed, and that file is left as it is', async () => {
  const d = dir()
  const keyFile = join(d, 'owner.key')
  const w = fakeWorld({ keyFile })
  let n = 0
  const write = (fd, text) => {
    if (n++ === 0) {
      unlinkSync(keyFile)
      writeFileSync(keyFile, 'someone else\n')
    }
    writeKeyFd(fd, text)
  }
  await bootstrap({ tenant: 't1', keyFile }, { ...w.deps, keyFiles: { ...REAL_FILES, write } })
  assert.deepEqual(w.printed, [FIRST, OWNER])
  assert.equal(readFileSync(keyFile, 'utf8'), 'someone else\n')
  noKeysIn(w.logs)
  rmSync(d, { recursive: true })
})

// Review d83-keys-r3, N3-4: the two keyfile.mjs safety lines no test covered.
test('N3-4: a write that fails part-way leaves no part of the key in the file', () => {
  const d = dir()
  const p = join(d, 'k.key')
  const fd = openNewKeyFile(p)
  writeKeyFd(fd, 'an earlier key, longer than the next\n')
  let calls = 0
  const partial = (f, buf, off, len, pos) => {
    if (calls++ === 0) return writeSync(f, buf, off, Math.min(5, len), pos) // five bytes land...
    throw Object.assign(new Error('ENOSPC: simulated'), { code: 'ENOSPC' }) // ...then the disk is full
  }
  assert.throws(() => writeKeyFd(fd, FIRST + '\n', partial), /ENOSPC/)
  assert.equal(fstatSync(fd).size, 0)
  assert.equal(readFileSync(p, 'utf8'), '')
  closeSync(fd)
  rmSync(d, { recursive: true })
})

test('N3-4: an empty key file is removed only while its path still names it; a file someone else put there is left', () => {
  const d = dir()
  const p = join(d, 'k.key')
  // Still the same file: removed.
  const fd1 = openNewKeyFile(p)
  assert.equal(namesFd(fd1, p), true)
  closeKeyFd(fd1, p)
  assert.ok(!existsSync(p))
  // Moved away, and another (empty) file made at the path: that one stays, and so does the moved one.
  const fd2 = openNewKeyFile(p)
  renameSync(p, join(d, 'moved.key'))
  writeFileSync(p, '')
  assert.equal(namesFd(fd2, p), false)
  closeKeyFd(fd2, p)
  assert.ok(existsSync(p), "someone else's file is left")
  assert.ok(existsSync(join(d, 'moved.key')))
  // Removed: nothing to compare, nothing removed, no error.
  const q = join(d, 'q.key')
  const fd3 = openNewKeyFile(q)
  unlinkSync(q)
  assert.equal(namesFd(fd3, q), false)
  closeKeyFd(fd3, q)
  rmSync(d, { recursive: true })
})
