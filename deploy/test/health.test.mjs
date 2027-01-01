// What each Worker looks for when it is asked for its health (contracts/health.ts), held to what its config binds: a binding
// added to a wrangler.jsonc and not to the Worker's list would be missed by /healthz, and by the smoke test after a deploy.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { test } from 'node:test'
import { DEPLOY_DIR, REPO_ROOT, readJson, readJsonc } from '../lib/common.mjs'

const at = (...p) => pathToFileURL(join(REPO_ROOT, ...p)).href
const { HEALTH_PATH, answerHealth, readWorkerHealth, workerHealth } = await import(at('contracts', 'health.ts'))
const plan = readJson(join(DEPLOY_DIR, 'workers.json'))
const backends = plan.workers.filter((w) => w.deploy && !w.public)

/** The bindings a config names that a Worker calls: Durable Objects, KV, R2, queues it writes to, and other Workers. */
function boundBy(component) {
  const c = readJsonc(join(REPO_ROOT, component, 'wrangler.jsonc'))
  return [...(c.durable_objects?.bindings ?? []).map((b) => b.name), ...(c.kv_namespaces ?? []).map((b) => b.binding), ...(c.r2_buckets ?? []).map((b) => b.binding), ...(c.queues?.producers ?? []).map((b) => b.binding), ...(c.services ?? []).map((b) => b.binding)].sort()
}

/** Names a list has that no config binds, and why: another way to the same thing, which only tests or older configs use. */
const ONLY_IN_THE_LIST = { 'viz-ruler': ['EVALUATOR'] }

for (const w of backends) {
  test(`${w.name}: /healthz looks for every binding its config names, and for nothing else`, async () => {
    const { BINDINGS } = await import(at(w.component, 'src', 'bindings.ts'))
    const looksFor = [...BINDINGS.needs.flat(), ...(BINDINGS.wants ?? [])]
    assert.deepEqual(looksFor.filter((n) => !(ONLY_IN_THE_LIST[w.name] ?? []).includes(n)).sort(), boundBy(w.component))
    assert.equal(new Set(looksFor).size, looksFor.length, 'a binding is listed once')
    assert.equal(w.health, HEALTH_PATH, 'the path deploy/workers.json records is the one the contract names')
    // The Worker answers by that list: its entry point hands it to the contract's answer.
    assert.match(readFileSync(join(REPO_ROOT, w.component, 'src', 'index.ts'), 'utf8'), /answerHealth\(req, env, BINDINGS\b/)
  })
}

test('the gateway asks every other Worker, over a service binding its config names', () => {
  const src = readFileSync(join(DEPLOY_DIR, 'gateway', 'src', 'health.ts'), 'utf8')
  const asked = Object.fromEntries([.../export const ASKED = \{([^}]*)\}/.exec(src)[1].matchAll(/(\w+): '([A-Z]+)'/g)].map((m) => [`viz-${m[1]}`, m[2]]))
  assert.deepEqual(Object.keys(asked).sort(), backends.map((w) => w.name).sort())
  const services = Object.fromEntries(readJsonc(join(DEPLOY_DIR, 'gateway', 'wrangler.jsonc')).services.map((s) => [s.service, s.binding]))
  assert.deepEqual(asked, services)
})

test('a Worker says its release, what it found, and what it lacks; one of several is enough; what it only wants never makes it unhealthy', () => {
  const spec = { needs: ['A', ['B', 'C'], ['D', 'E']], wants: ['F'] }
  assert.deepEqual(workerHealth({ A: 1, C: {}, D: 0, E: 1, F: 1, VIZ_RELEASE: 'r1' }, spec), { v: 1, ok: true, release: 'r1', bindings: ['A', 'C', 'D', 'E', 'F'], missing: [], absent: [] })
  assert.deepEqual(workerHealth({ A: null, D: 1 }, spec, ['a line']), { v: 1, ok: false, release: null, bindings: ['D'], missing: ['A', 'B'], absent: ['F'], says: ['a line'] })
})

test('the answer: 200 or 503, GET and HEAD only, never kept; the lines are only made for an answer', async () => {
  const ask = (method, env, says) => answerHealth(new Request(`https://x.internal${HEALTH_PATH}`, { method }), env, { needs: ['A'] }, says)
  const ok = ask('GET', { A: 1 }, () => ['x'])
  assert.deepEqual([ok.status, ok.headers.get('cache-control'), ok.headers.get('content-type'), (await ok.json()).says], [200, 'no-store', 'application/json; charset=utf-8', ['x']])
  assert.deepEqual([ask('GET', {}).status, ask('HEAD', { A: 1 }).status, await ask('HEAD', { A: 1 }).text()], [503, 200, ''])
  const post = ask('POST', { A: 1 }, () => assert.fail('not asked for'))
  assert.deepEqual([post.status, post.headers.get('allow')], [405, 'GET, HEAD'])
})

test('a reader takes an answer of another version, or from before the contract, for one that does not say', () => {
  assert.deepEqual(readWorkerHealth('{"v":1,"ok":true,"release":"r","missing":[],"absent":["Q",3],"new":1}'), { release: 'r', missing: [], absent: ['Q'] })
  assert.deepEqual(readWorkerHealth('{"v":1}'), { release: null, missing: [], absent: [] })
  for (const text of ['ok\n', '', 'null', '[]', '{"v":2,"release":"r"}', '{"release":"r"}', 'missing binding: SINK\n']) assert.equal(readWorkerHealth(text), null, text)
})
