// deploy/bootstrap.mjs stopped by a signal, as a person or a supervisor stops it: the script itself in a
// process of its own, and a real signal sent to its whole process group, which is what a terminal's
// Ctrl-C does. wrangler is a script (VIZ_WRANGLER_BIN), and the gateway and the Cloudflare API are one
// server in this process, so what is set, what is asked and what is left can be read here. Nothing
// reaches Cloudflare: the child's environment holds no credential.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { DEPLOY_DIR, GENERATED_DIR } from '../lib/common.mjs'

const STAGE = 'signaltest'
const GATEWAY = `viz-${STAGE}-gateway`
const FIRST = 'viz_FIRSTxxxxxxxxxxx_firstsecret'
/** Holds nothing up: an answer nobody waits for any more does not keep this file running. */
const sleep = (ms) => new Promise((r) => setTimeout(r, ms).unref())

const tmp = mkdtempSync(join(tmpdir(), 'viz-bootstrap-signals-'))
const stageDir = join(GENERATED_DIR, `stage-${STAGE}`)
/** The run under test. `at(what)` is called when the child (or its wrangler) does something; `firstAt[what]` is when it first did. */
let world
let server
let base

before(async () => {
  mkdirSync(stageDir, { recursive: true })
  writeFileSync(join(stageDir, 'manifest.json'), JSON.stringify({ workers: [{ name: GATEWAY, public: true }] }))
  // wrangler: says when it begins, takes a while, then the secret is set or gone.
  writeFileSync(join(tmp, 'wrangler.mjs'), `
const what = process.argv[3]
for await (const _ of process.stdin);
await fetch(process.env.VIZ_FAKE + '/wrangler/' + what + '/begin', { method: 'POST' })
await new Promise((r) => setTimeout(r, 300))
await fetch(process.env.VIZ_FAKE + '/wrangler/' + what + '/done', { method: 'POST' })
`)
  writeFileSync(join(tmp, 'wrangler'), `#!/bin/sh\nexec "${process.execPath}" "${join(tmp, 'wrangler.mjs')}" "$@"\n`)
  chmodSync(join(tmp, 'wrangler'), 0o755)
  writeFileSync(join(tmp, 'cloudflare.mjs'), `
const real = globalThis.fetch
globalThis.fetch = (url, init) => real(String(url).replace('https://api.cloudflare.com', process.env.VIZ_FAKE), init)
`)
  server = createServer(async (req, res) => {
    for await (const _ of req);
    const w = world
    const path = new URL(req.url, 'http://x').pathname
    const answer = (status, body, headers = {}) => res.writeHead(status, { 'Content-Type': 'application/json', ...headers }).end(JSON.stringify(body))
    const said = path.startsWith('/client/') ? `${req.method} secret${path.endsWith('/secrets') ? 's' : ''}` : path.startsWith('/wrangler/') ? path.slice(1) : `${req.method} ${path}`
    w.events.push(said)
    w.firstAt[said] ??= Date.now()
    if (said === 'wrangler/put/done') w.secretSet = true
    if (said === 'wrangler/delete/done') w.secretSet = false
    await w.at?.(said, w)
    if (path.startsWith('/wrangler/')) return answer(200, {})
    if (said === 'GET secrets') return answer(200, { success: true, result: w.secretSet ? [{ name: 'VIZ_BOOTSTRAP', type: 'secret_text' }] : [] })
    if (said === 'DELETE secret') {
      if (w.refuseDelete) return answer(403, { success: false, errors: [{ code: 10000, message: 'Authentication error' }] })
      await sleep(w.deleteTakes ?? 0)
      w.secretSet = false
      return answer(200, { success: true, result: null })
    }
    if (path === '/api/v1/bootstrap') {
      if (w.boot === 201) return answer(201, { tenant: 't1', key: FIRST, keyId: 'k_first', scopes: ['admin'] }, { 'x-viz-route': 'bootstrap' })
      return answer(w.boot, { error: 'invalid bootstrap token' }, { 'x-viz-route': 'bootstrap' })
    }
    if (path.startsWith('/api/v1/control/')) await sleep(w.controlTakes ?? 0)
    answer(404, {})
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  base = `http://127.0.0.1:${server.address().port}`
})
after(() => {
  server.closeAllConnections()
  server.close()
  rmSync(stageDir, { recursive: true, force: true })
  rmSync(tmp, { recursive: true, force: true })
})

/** Runs the script. `w.send(signal)` signals its process group; `w.ended` is when and how it ended. */
function run(options) {
  const keyFile = join(tmp, `${Math.random().toString(36).slice(2)}.key`)
  const w = { events: [], firstAt: {}, secretSet: false, boot: 401, log: '', printed: '', keyFile, ...options }
  world = w
  const child = spawn(process.execPath, ['--import', join(tmp, 'cloudflare.mjs'), 'bootstrap.mjs', '--tenant', 't1', '--stage', STAGE, '--url', base, '--key-file', keyFile], {
    cwd: DEPLOY_DIR,
    detached: true, // a process group of its own, as a shell gives a foreground command
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { PATH: process.env.PATH, HOME: process.env.HOME, VIZ_WRANGLER_BIN: join(tmp, 'wrangler'), VIZ_FAKE: base, CLOUDFLARE_ACCOUNT_ID: 'none', CLOUDFLARE_API_TOKEN: 'none' },
  })
  child.stderr.on('data', (b) => (w.log += b))
  child.stdout.on('data', (b) => (w.printed += b))
  w.child = child
  w.send = (signal) => {
    w.sentAt ??= Date.now()
    process.kill(-child.pid, signal)
  }
  const limit = setTimeout(() => process.kill(-child.pid, 'SIGKILL'), 20_000)
  child.on('exit', () => (w.tookMs = Date.now() - w.sentAt))
  // Not at `exit`: its last lines may still be on their way then.
  return new Promise((done) => child.on('close', (code, signal) => {
    clearTimeout(limit)
    done(Object.assign(w, { code, signal }))
  }))
}
/** Sends the signal and waits until the script has said that it heard it: on a busy machine that can take a while. */
async function sendAndWait(w, signal) {
  w.send(signal)
  while (!w.log.includes(`${signal}: stopping.`) && w.child.exitCode === null && w.child.signalCode === null) await sleep(10)
}
const count = (w, what) => w.events.filter((e) => e === what).length
const noKeyIn = (text) => assert.doesNotMatch(text, /viz_[A-Za-z0-9]|firstsecret/)

for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  test(`${signal} while it waits for the gateway: it asks nothing more, the secret is deleted, and the process ends by ${signal}`, async () => {
    const w = await run({ at: (what, w) => what === 'POST /api/v1/bootstrap' && void setTimeout(() => w.send(signal), 150) })
    assert.deepEqual([w.signal, w.code, w.secretSet], [signal, null, false], w.log)
    assert.equal(count(w, 'POST /api/v1/bootstrap'), 1)
    const waited = w.firstAt['DELETE secret'] - w.sentAt
    assert.ok(waited < 2_500, `the secret was deleted ${waited} ms after the signal: it must not sit out the 3 s until it would ask again`)
    assert.match(w.log, new RegExp(`${signal}: stopping\\. The one-time secret is deleted from ${GATEWAY} first`))
    assert.match(w.log, new RegExp(`secret VIZ_BOOTSTRAP deleted from ${GATEWAY}\\nbootstrap: stopped by ${signal} before t1 had a key\\. Nothing was created: run it again\\.\\n$`))
    assert.ok(!existsSync(w.keyFile), 'no empty key file is left')
  })
}

test('Ctrl-C while wrangler sets the secret: the put is not cut off half-way, and what it set is deleted', async () => {
  const w = await run({ at: (what, w) => what === 'wrangler/put/begin' && sendAndWait(w, 'SIGINT') })
  assert.deepEqual([w.signal, w.secretSet], ['SIGINT', false], w.log)
  // The first look is for another run's secret.
  assert.deepEqual(w.events, ['GET secrets', 'wrangler/put/begin', 'wrangler/put/done', 'DELETE secret', 'GET secrets'])
  assert.match(w.log, /stopped by SIGINT before t1 had a key\. Nothing was created: run it again\.\n$/)
})

test('Ctrl-C while the request that makes the tenant\'s only key is under way: the key is kept, and said to be what there is', async () => {
  const w = await run({ boot: 201, at: (what, w) => what === 'POST /api/v1/bootstrap' && sendAndWait(w, 'SIGINT') })
  assert.deepEqual([w.signal, w.secretSet], ['SIGINT', false], w.log)
  assert.equal(readFileSync(w.keyFile, 'utf8'), FIRST + '\n')
  assert.ok(w.log.includes(`stopped by SIGINT after the first key for t1 was made. Keep it (in ${w.keyFile}): it is the tenant's only key`), w.log)
  assert.ok(!w.events.some((e) => e.includes('/control/')), 'it goes no further')
  noKeyIn(w.log + w.printed)
})

test('a secret that cannot be deleted is said in the last line, with the command that deletes it and when it expires', async () => {
  const w = await run({ refuseDelete: true, at: (what, w) => what === 'POST /api/v1/bootstrap' && void setTimeout(() => w.send('SIGTERM'), 100) })
  assert.deepEqual([w.signal, w.secretSet], ['SIGTERM', true])
  const last = w.log.trimEnd().split('\n').at(-1)
  assert.match(last, new RegExp(`Also: the secret VIZ_BOOTSTRAP is still set on ${GATEWAY}\\. If another bootstrap of ${GATEWAY} is running, it is that run's: leave it\\. If not, delete it with "npx wrangler secret delete VIZ_BOOTSTRAP --name ${GATEWAY}"; the gateway refuses its token from \\d\\d:\\d\\d:\\d\\d UTC on in any case$`))
  assert.doesNotMatch(w.log, /secret VIZ_BOOTSTRAP deleted from/)
  // The same when the first key had been made: both are said.
  const kept = await run({ boot: 201, refuseDelete: true, at: (what, w) => what === 'POST /api/v1/bootstrap' && sendAndWait(w, 'SIGINT') })
  assert.deepEqual([kept.signal, kept.secretSet], ['SIGINT', true])
  assert.match(kept.log.trimEnd().split('\n').at(-1), new RegExp(`^bootstrap: stopped by SIGINT after the first key for t1 was made\\. Keep it .* Also: the secret VIZ_BOOTSTRAP is still set on ${GATEWAY}\\. If another bootstrap of ${GATEWAY} is running, it is that run's: leave it\\. If not, delete it with`))
})

test('one press can arrive twice, and so can a closed terminal\'s SIGHUP: the secret is still deleted', async () => {
  const twice = await run({ deleteTakes: 400, at: (what, w) => what === 'POST /api/v1/bootstrap' && void setTimeout(() => (w.send('SIGINT'), setTimeout(() => w.send('SIGINT'), 60)), 100) })
  assert.deepEqual([twice.signal, twice.secretSet], ['SIGINT', false], twice.log)
  const closed = await run({ deleteTakes: 1_600, at: (what, w) => what === 'POST /api/v1/bootstrap' && void setTimeout(() => (w.send('SIGHUP'), setTimeout(() => w.send('SIGHUP'), 1_300)), 100) })
  assert.deepEqual([closed.signal, closed.secretSet], ['SIGHUP', false], closed.log)
})

test('a second Ctrl-C ends a deletion that takes too long at once, and says what may be left', async () => {
  const w = await run({ deleteTakes: 12_000, at: (what, w) => what === 'POST /api/v1/bootstrap' && void sendAndWait(w, 'SIGINT').then(() => setTimeout(() => w.send('SIGINT'), 1_300)) })
  assert.deepEqual([w.signal, w.secretSet], ['SIGINT', true])
  assert.ok(w.tookMs < 6_000, `ended ${w.tookMs} ms after the first signal`)
  assert.ok(!existsSync(w.keyFile), 'the key file nothing was written to is removed all the same')
  assert.match(w.log, new RegExp(`SIGINT again: ended at once\\. The secret VIZ_BOOTSTRAP may still be set on ${GATEWAY}: delete it with "npx wrangler secret delete VIZ_BOOTSTRAP --name ${GATEWAY}"; the gateway refuses its token from \\d\\d:\\d\\d:\\d\\d UTC on in any case\\.\\n$`))
})

test('a second Ctrl-C while wrangler still sets the secret: the last line says that it may be set', async () => {
  const w = await run({ at: async (what, w) => {
    if (what !== 'wrangler/put/begin') return
    void sendAndWait(w, 'SIGINT').then(() => setTimeout(() => w.send('SIGINT'), 1_300))
    await sleep(6_000) // the put takes longer than that
  } })
  assert.equal(w.signal, 'SIGINT')
  assert.ok(w.tookMs < 5_000, `ended ${w.tookMs} ms after the first signal`)
  assert.match(w.log, new RegExp(`SIGINT again: ended at once\\. The secret VIZ_BOOTSTRAP may still be set on ${GATEWAY}: delete it with .*\\n$`))
})

test('a terminal that is gone: what cannot be written any more does not keep the secret from being deleted', async () => {
  const w = await run({ at: (what, w) => {
    if (what !== 'POST /api/v1/bootstrap') return
    w.child.stderr.destroy()
    w.child.stdout.destroy()
    setTimeout(() => w.send('SIGHUP'), 100)
  } })
  assert.deepEqual([w.signal, w.secretSet], ['SIGHUP', false])
})

test('once the secret is gone, a signal ends the run as it ends any program, and the first key is in its file', async () => {
  const w = await run({ boot: 201, controlTakes: 8_000, at: (what, w) => what === 'POST /api/v1/control/keys' && void setTimeout(() => w.send('SIGTERM'), 50) })
  assert.deepEqual([w.signal, w.secretSet], ['SIGTERM', false], w.log)
  assert.ok(w.tookMs < 4_000, `ended ${w.tookMs} ms after the signal`)
  assert.equal(readFileSync(w.keyFile, 'utf8'), FIRST + '\n')
  noKeyIn(w.log + w.printed)
})
