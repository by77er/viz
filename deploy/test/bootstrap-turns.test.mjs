// deploy/bootstrap.mjs beside another run of itself, and beside what a killed one left: whose turn it is (the gateway has one
// one-time secret, and a second would end the first run), and the empty key files. bootstrap() itself, with Cloudflare, the
// gateway and the clock replaced.
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { existsSync, lstatSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { Stopped, bootstrap } from '../bootstrap.mjs'
import { assertAbsent } from '../lib/keyfile.mjs'
import { OWNER_SCOPES } from '../lib/owner.mjs'

const tmp = mkdtempSync(join(tmpdir(), 'viz-turns-'))
after(() => rmSync(tmp, { recursive: true, force: true }))
const START = Date.parse('2026-12-24T10:00:00Z')
const iso = (s) => new Date(START + s * 1000).toISOString()
const FIRST = 'viz_FIRSTxxxxxxxxxxx_firstsecret'
const OWNER = 'viz_OWNERxxxxxxxxxxx_ownersecret'

/**
 * A gateway where another run's secret is set while `there(seconds since the start)` says so, made by `versions(seconds)`.
 * Notes when this run set its own (`put`, seconds since the start).
 */
function world({ there = () => false, versions = () => [], onSleep = () => {} } = {}) {
  let t = START
  let mine = false
  const w = { put: null, logs: [], printed: [], keys: [], asked: 0, signals: new EventEmitter(), ended: [] }
  const seconds = () => (t - START) / 1000
  const json = (status, b, headers = {}) => new Response(JSON.stringify(b), { status, headers: { 'Content-Type': 'application/json', ...headers } })
  w.deps = {
    signals: w.signals,
    endBy: (s) => void w.ended.push(s),
    now: () => t,
    sleep: async (ms) => {
      if (++w.asked > 1000) throw new Error('waits for ever')
      t += ms
      await onSleep(seconds(), w)
    },
    listSecrets: async () => (mine || there(seconds()) ? [{ name: 'VIZ_BOOTSTRAP', type: 'secret_text' }] : []),
    listVersions: async (name) => (assert.equal(name, 'viz-gw'), versions(seconds())),
    deleteSecret: async () => void (mine = false),
    wrangler: async (args) => {
      if (args[1] === 'put') [mine, w.put] = [true, seconds()]
      else mine = false
    },
    loadManifest: () => ({ workers: [{ name: 'viz-gw', public: true }] }),
    publicUrl: async () => 'https://viz.example',
    log: (...a) => w.logs.push(a.join(' ')),
    print: (line) => w.printed.push(line),
    fetchFn: async (url, init) => {
      const path = new URL(url).pathname
      if (path === '/api/v1/bootstrap') return json(201, { tenant: 't1', key: FIRST, keyId: 'k_first', scopes: ['admin'] }, { 'x-viz-route': 'bootstrap' })
      if (path === '/api/v1/control/keys' && init.method === 'POST') {
        const b = JSON.parse(init.body)
        w.keys.push(b)
        return json(201, { key: { id: `k_${b.name}`, name: b.name, scopes: b.scopes }, secret: b.name === 'owner' ? OWNER : `viz_SMOKExxxxxxxxxxx_${b.name}secret` })
      }
      if (init.method === 'DELETE') return json(200, { deleted: 'k_first' })
      if (path.endsWith('/whoami')) return json(200, { tenant: 't1', scopes: [...OWNER_SCOPES] })
      return json(404, {})
    },
  }
  return w
}
const version = (by, s) => ({ number: 1, metadata: s === null ? {} : { created_on: iso(s) }, annotations: by === null ? {} : { 'workers/triggered_by': by } })
const about = (w, re) => w.logs.filter((l) => re.test(l))

test('a bootstrap that starts while another\'s secret is live says so once, waits, and goes on when that run is done', async () => {
  // The other run set it 30 s before, a deploy came in between, and it ends 20 s from now.
  const w = world({ there: (s) => s < 20, versions: () => [version('upload', -10), version('secret', -30), version('secret', -5000)] })
  const r = await bootstrap({ tenant: 't1' }, w.deps)
  assert.equal(r.owner, true)
  assert.ok(w.put >= 20 && w.put < 24, `its own secret was set after ${w.put} s`)
  assert.equal(about(w, /another bootstrap has its one-time secret on viz-gw: it is still running, or it was killed\. Waiting until that secret is gone, at most until 10:09:30 UTC, .* npx wrangler secret delete VIZ_BOOTSTRAP --name viz-gw$/).length, 1, w.logs.join('\n'))
  assert.equal(about(w, /that an earlier run left/).length, 0)
})

test('nobody else is at it: no wait, and not a word', async () => {
  const w = world({ versions: () => assert.fail('nothing to look up') })
  await bootstrap({ tenant: 't1' }, w.deps)
  assert.equal(w.put, 0)
  assert.equal(about(w, /another bootstrap|earlier run left/).length, 0)
})

test('a secret that a killed run left is waited for until its token is refused, and then replaced; an older one at once', async () => {
  const left = world({ there: () => true, versions: () => [version('secret', -540)] })
  await bootstrap({ tenant: 't1' }, left.deps).catch(() => {}) // the pretend gateway goes on listing it
  assert.ok(left.put >= 60 && left.put < 64, `after ${left.put} s`)
  assert.equal(about(left, /at most until 10:01:00 UTC/).length, 1)
  assert.equal(about(left, /viz-gw has a one-time secret that an earlier run left\. Its token is refused by now, and this run replaces it\./).length, 1)
  const old = world({ there: () => true, versions: () => [version('upload', -1), version('secret', -601)] })
  await bootstrap({ tenant: 't1' }, old.deps).catch(() => {})
  assert.deepEqual([old.put, about(old, /another bootstrap/).length, about(old, /earlier run left/).length], [0, 0, 1])
})

test('a third run that sets its own meanwhile is waited for too; a date Cloudflare does not say counts as now, once', async () => {
  // Set at -590 s; from 5 s on another one's, which goes at 100 s.
  const w = world({ there: (s) => s < 100, versions: (s) => [...(s >= 5 ? [version('secret', 5)] : []), version('secret', -590)] })
  await bootstrap({ tenant: 't1' }, w.deps)
  assert.ok(w.put >= 100 && w.put < 104, `after ${w.put} s`)
  assert.equal(about(w, /another bootstrap/).length, 1)
  for (const versions of [() => [version('secret', null)], () => [version(null, -5)], () => []]) {
    const n = world({ there: () => true, versions })
    await bootstrap({ tenant: 't1' }, n.deps).catch(() => {})
    assert.ok(n.put >= 600 && n.put < 604, `after ${n.put} s`)
  }
})

test('a signal while it waits for the other run: nothing was done, no secret is set, no empty key file is left', async () => {
  const keyFile = join(tmp, 'waiting.key')
  const w = world({ there: () => true, versions: () => [version('secret', -30)], onSleep: (s, x) => void (s >= 9 && x.signals.emit('SIGINT')) })
  await assert.rejects(bootstrap({ tenant: 't1', keyFile }, w.deps), (e) => e instanceof Stopped && e.signal === 'SIGINT' && /^stopped by SIGINT\. Nothing was done\.$/.test(e.message))
  assert.deepEqual([w.put, existsSync(keyFile)], [null, false])
  assert.equal(w.asked, 3, 'it stops where the signal finds it, at the third look, and does not wait out the other run\'s ten minutes')
})

test('a second signal ends it at once, and takes the empty key files with it; a file with a key in it stays', async () => {
  const keyFile = join(tmp, 'second.key')
  const smokeKeyFile = join(tmp, 'second-smoke.key')
  let seen = null
  let pressed = false
  const w = world({
    there: () => true,
    versions: () => [version('secret', -30)],
    onSleep: (s, x) => {
      if (s < 3 || pressed) return
      pressed = true // the sleep below comes here again
      assert.ok(existsSync(keyFile) && existsSync(smokeKeyFile))
      x.signals.emit('SIGINT')
      x.deps.sleep(2000)
      x.signals.emit('SIGINT')
      seen = { ended: [...x.ended], left: [existsSync(keyFile), existsSync(smokeKeyFile)] }
    },
  })
  await assert.rejects(bootstrap({ tenant: 't1', keyFile, smokeKeyFile }, w.deps), Stopped)
  assert.deepEqual(seen, { ended: ['SIGINT'], left: [false, false] })

  // The first key is in the file when the second signal comes (while the secret is being deleted): the file stays.
  const kept = join(tmp, 'kept.key')
  const k = world()
  const wrangler = k.deps.wrangler
  k.deps.wrangler = async (args) => {
    await wrangler(args)
    if (args[1] !== 'delete') return
    k.signals.emit('SIGTERM')
    k.deps.sleep(2000)
    k.signals.emit('SIGTERM')
    seen = readFileSync(kept, 'utf8')
  }
  await assert.rejects(bootstrap({ tenant: 't1', keyFile: kept }, k.deps), Stopped)
  assert.deepEqual([seen, k.ended], [FIRST + '\n', ['SIGTERM']])
})

test('a key file that is there: an empty one is named as empty, anything else as one that may hold a key', async () => {
  const empty = join(tmp, 'empty.key')
  writeFileSync(empty, '')
  const full = join(tmp, 'full.key')
  writeFileSync(full, 'viz_x')
  const link = join(tmp, 'link.key')
  symlinkSync(empty, link)
  const why = (path) => {
    try {
      assertAbsent(path, '--key-file')
    } catch (e) {
      return e.message
    }
  }
  assert.match(why(empty), /empty\.key exists and is empty: no key was ever written to it .* If none is running, remove it and run this again\. Nothing was done\.$/)
  assert.match(why(full), /full\.key exists; it may hold a key from an earlier run\./)
  assert.match(why(link), /link\.key is a symbolic link; it may hold a key/)
  assert.match(why(tmp), /exists; it may hold a key/, 'a directory is not an empty file')
  assert.equal(why(join(tmp, 'none')), undefined)
  // The script refuses it, and leaves it: another run may be about to write to it.
  const w = world()
  await assert.rejects(bootstrap({ tenant: 't1', smokeKeyFile: empty }, w.deps), /--smoke-key-file .*exists and is empty/)
  assert.deepEqual([w.put, lstatSync(empty).size], [null, 0])
})

test('the key for the smoke test may read monitors: without it the deploy cannot tell whether rules are evaluated', async () => {
  const smokeKeyFile = join(tmp, 'smoke.key')
  const w = world()
  await bootstrap({ tenant: 't1', smokeKeyFile }, w.deps)
  assert.deepEqual(w.keys.find((k) => k.name === 'smoke').scopes, ['write', 'read', 'monitors:read'])
  assert.match(readFileSync(smokeKeyFile, 'utf8'), /^viz_SMOKE/)
  assert.equal(about(w, /key "smoke" \(write, read, monitors:read\) written to/).length, 1)
})
