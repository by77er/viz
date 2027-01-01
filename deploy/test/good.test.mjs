// node --test deploy/test/: what a deploy goes back to when it fails (lib/good.mjs, design/DECISIONS.md D120), and a first
// deployment that Cloudflare answers with 10007, through the real release.mjs deploy, rollback and passed against the fake
// account (test/fake-account.mjs, test/fake-wrangler.mjs).
//
// A deploy that is killed is made as it leaves the account: the Workers it had promoted serve its versions, the rest serve
// what they served before, and nothing it wrote on disk is there any more (a run of the workflow starts from a clean
// checkout). Only the record in R2 is left to say what was good.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { after, beforeEach, test } from 'node:test'
import { DEPLOY_DIR, GENERATED_DIR, REPO_ROOT, readJson } from '../lib/common.mjs'
import { formatsVar } from '../lib/formats.mjs'
import { GOOD_KEY } from '../lib/good.mjs'
import { deploy, passed, planOnly, rollback } from '../release.mjs'
import { WITHOUT_APP, callsLike, captured, installFakeAccount, oauthGated, serving } from './fake-account.mjs'

const STAGE = 'goodtest'
const N = (w) => `viz-${STAGE}-${w}`
const [PUB, INGEST, CONTROL, QUERY, GATEWAY] = ['publisher', 'ingest', 'control', 'query', 'gateway'].map(N)
const ALL = [PUB, INGEST, CONTROL, QUERY, GATEWAY]
const BUCKET = N('lake')
/** As configure.mjs writes a stage's viz-control that has its rate limits (D70). */
const GATED = oauthGated()

const tmp = mkdtempSync(join(tmpdir(), 'viz-good-'))
const stageDir = join(GENERATED_DIR, `stage-${STAGE}`)
const account = installFakeAccount(tmp)
const { writeState, readState } = account
process.env.VIZ_FRESH_READ_MS = '1500'

const emptyDisk = () => {
  rmSync(stageDir, { recursive: true, force: true })
  mkdirSync(stageDir, { recursive: true })
}
beforeEach(() => {
  emptyDisk()
  writeState({ calls: [], counter: 100, workers: {} })
})
after(() => {
  account.restore()
  rmSync(stageDir, { recursive: true, force: true })
  rmSync(tmp, { recursive: true, force: true })
})

/**
 * One release, configured: `schema` viz-ingest's `{ latest, compat }` of ledger.Ledger; `without` Workers it does not have;
 * `migrations` Durable Object migration tags of viz-ingest; `formats` what Workers write and read, as `{ <worker>: { <format>:
 * { writes, reads } } }`.
 */
function configure(name, { schema = { latest: 1, compat: 1 }, without = [], migrations = [], formats = {} } = {}) {
  const dir = join(tmp, name)
  mkdirSync(dir, { recursive: true })
  const workers = ALL.filter((w) => !without.includes(w)).map((worker) => {
    const canonical = worker.replace(`viz-${STAGE}-`, 'viz-')
    const ingest = worker === INGEST
    const control = worker === CONTROL
    const schemas = ingest ? [{ component: 'ledger.Ledger', latest: schema.latest, compat: schema.compat, migrations: Array.from({ length: schema.latest }, (_, i) => ({ version: i + 1, readableFrom: i + 1 === schema.latest ? schema.compat : 1, name: `m${i + 1}` })) }] : []
    const declared = Object.entries(formats[worker] ?? {}).map(([format, f]) => ({ format, ...f }))
    const vars = { VIZ_RELEASE: name, VIZ_WORKER: canonical, VIZ_FORMATS: formatsVar(declared), ...(ingest ? { VIZ_SCHEMAS: JSON.stringify({ v: 1, classes: { 'ledger.Ledger': { latest: schema.latest, compat: schema.compat, by: null } } }) } : {}), ...(control ? GATED.config.vars : {}) }
    const config = join(dir, `${canonical}.jsonc`)
    writeFileSync(config, JSON.stringify({ name: worker, vars, ...(control ? { ratelimits: GATED.config.ratelimits } : {}), ...(ingest && migrations.length ? { migrations: migrations.map((tag) => ({ tag })) } : {}) }))
    return { name: worker, canonical, component: canonical, config: relative(REPO_ROOT, config), deploy: true, public: worker === GATEWAY, migrationTags: ingest ? migrations : [], migrationTag: ingest ? (migrations.at(-1) ?? null) : null, schemas, formats: declared, floors: [], ...(control ? GATED.manifest : {}), ...(worker === GATEWAY ? WITHOUT_APP.worker : {}) }
  })
  writeFileSync(join(stageDir, 'manifest.json'), JSON.stringify({ target: `stage-${STAGE}`, stage: STAGE, release: name, durableObjectsCodeUpdate: 'deferred 30s', order: workers.map((w) => w.name), releaseFrom: INGEST, workers, ...WITHOUT_APP.manifest }))
}
async function run(name, opts, ackText = '') {
  configure(name, opts)
  return captured(() => deploy({ stage: STAGE, ackText }))
}
/** The smoke test of `name` said `ok`, and deploy.sh asked for the record. */
async function smoked(name, ok = true, more = {}) {
  writeFileSync(join(stageDir, 'smoke.json'), JSON.stringify({ v: 1, at: '2026-12-24T01:00:00.000Z', expected: name, release: name, ok, web: 'skipped', docs: { ok: true }, hosts: 'skipped', data: { ok: true }, ...more }))
  return captured(() => passed({ stage: STAGE }))
}
/** A release that deploys and passes. */
async function good(name, opts) {
  const r = await run(name, opts)
  assert.equal(r.error, undefined, `${name}: ${r.error?.stack}\n${r.log}`)
  assert.equal(r.result.exit, 0, r.log)
  const s = await smoked(name)
  assert.equal(s.result?.exit, 0, s.log)
  return { ...r.result, log: r.log }
}
/** What a deploy of `name` leaves when it is killed after it promoted `promoted`. */
async function killed(name, promoted, opts) {
  const before = Object.fromEntries(Object.entries(readState().workers).map(([n, w]) => [n, w.deployment]))
  const r = await run(name, opts)
  assert.equal(r.result?.exit, 0, `${r.error?.stack}\n${r.log}`)
  const s = readState()
  for (const w of ALL) if (!promoted.includes(w)) s.workers[w].deployment = before[w]
  writeState(s)
  emptyDisk()
}
const releases = () => Object.fromEntries(Object.keys(readState().workers).map((w) => [w, serving(readState(), w).vars.VIZ_RELEASE]))
const all = (release) => Object.fromEntries(ALL.map((w) => [w, release]))
const record = () => JSON.parse(readState().r2?.[BUCKET]?.[GOOD_KEY] ?? 'null')
const previousFile = () => readJson(join(stageDir, 'previous.json'))
const restored = () => callsLike(readState(), 'versions deploy').filter((c) => c.argv.includes('--name')).map((c) => c.argv[c.argv.indexOf('--name') + 1])
const automatic = (reason = 'its smoke test failed') => captured(() => rollback({ stage: STAGE, recordFile: join(stageDir, 'previous.json'), reason }))

// ───────────────────────── what a deploy goes back to ─────────────────────────

test('a release that passed is recorded in the deployment\'s own bucket, and the next deploy goes back to it', async () => {
  const a = await good('a')
  assert.deepEqual([record().v, record().kind, record().release, record().target, record().good], [1, 'good', 'a', `stage-${STAGE}`, { at: '2026-12-24T01:00:00.000Z', because: 'smoke', data: 'passed', app: 'not checked', docs: 'passed', hosts: 'not checked' }])
  assert.deepEqual(record().workers.map((w) => [w.name, w.versionId, w.run]), a.record.workers.map((w) => [w.name, w.versionId, a.record.run]))
  emptyDisk()
  const b = await run('b')
  assert.match(b.log, /if this deploy fails, it goes back to release a \(it passed its smoke test at 2026-12-24T01:00:00\.000Z\)/)
  assert.deepEqual([b.result.previous.release, b.result.previous.from, b.result.previous.rollback], ['a', 'serving', { possible: true, why: [] }])
  assert.deepEqual(b.result.record.rollback, { possible: true, why: [], to: 'a', from: 'serving', recorded: true, passed: '2026-12-24T01:00:00.000Z' })
})

test('a deploy killed half-way and run again: it says that what serves is a mix, and going back restores the whole release before it', async () => {
  await good('a')
  await killed('b', [PUB, INGEST, CONTROL])
  assert.deepEqual(releases(), { [PUB]: 'b', [INGEST]: 'b', [CONTROL]: 'b', [QUERY]: 'a', [GATEWAY]: 'a' })
  const again = await run('b')
  assert.equal(again.result.exit, 0, again.log)
  const said = again.log.slice(0, again.log.indexOf('phase 1: upload'))
  assert.match(said, /if this deploy fails, it goes back to release a \(it passed its smoke test at /)
  assert.match(said, new RegExp(`the Workers serving now do not all carry one release \\(${PUB}, ${INGEST}, ${CONTROL}: b; ${QUERY}, ${GATEWAY}: a\\)`))
  assert.match(said, /a smoke test that fails undoes this release; if it is a repair that needs time, start the workflow by hand with no_automatic_rollback \(from a shell: VIZ_NO_ROLLBACK=1\)/)
  assert.deepEqual([again.result.record.rollback.from, again.result.record.rollback.recorded], ['last-good', true])
  assert.equal(previousFile().release, 'a')
  // Its smoke test fails: deploy.sh restores previous.json.
  const back = await automatic()
  assert.equal(back.result.exit, 0, back.log)
  assert.deepEqual(releases(), all('a'), 'every Worker, not the mix the second run found')
  assert.deepEqual([back.result.record.release, back.result.record.passed, back.result.record.answers], ['a', '2026-12-24T01:00:00.000Z', 'a'])
  assert.match(back.log, /viz rollback: `a`/)
})

test('a deploy killed after its last promotion, before its smoke test: what serves is one release, but not one that passed', async () => {
  await good('a')
  await killed('b', ALL)
  assert.deepEqual(releases(), all('b'))
  const c = await run('c')
  assert.match(c.log, /release b, which serves now, has no record of passing its smoke test/)
  assert.equal(c.result.previous.release, 'a')
  assert.equal((await automatic()).result.exit, 0)
  assert.deepEqual(releases(), all('a'))
})

test('the same release deployed again after a kill is told apart from the run of it that passed', async () => {
  await good('a')
  await good('b')
  await killed('b', ALL)
  const again = await run('b')
  assert.match(again.log, /release b, which serves now, has no record of passing its smoke test/)
  const versions = Object.fromEntries(record().workers.map((w) => [w.name, w.versionId]))
  assert.deepEqual(Object.fromEntries(again.result.previous.workers.map((w) => [w.name, w.versionId])), versions, 'the versions that passed, not those of the killed run')
})

test('a mix and no record of a release that passed: no automatic rollback is possible, said before the first upload', async () => {
  const a = await run('a')
  assert.equal(a.result.exit, 0, a.log)
  await killed('b', [PUB, INGEST])
  const r = await run('b')
  const said = r.log.slice(0, r.log.indexOf('phase 1: upload'))
  assert.match(said, /NO AUTOMATIC ROLLBACK: if this release fails its smoke test, it stays:\n\s+- the Workers serving now do not all carry one release \(.*\n\s+- which release passed last is not known: no deploy here has left a record/)
  assert.equal(previousFile().rollback.possible, false)
  assert.deepEqual([r.result.record.rollback.possible, r.result.record.rollback.to], [false, null])
})

test('one whole release and no record yet (the first deploy with this tool): it goes back to what serves, and says that nobody recorded that it passed', async () => {
  assert.equal((await run('a')).result.exit, 0)
  const b = await run('b')
  assert.deepEqual([b.result.record.rollback.recorded, /no_automatic_rollback/.test(b.log)], [false, false])
  assert.match(b.log, /if this deploy fails, it goes back to release a \(it serves now\)\n\s+whether release a, which serves now, passed its smoke test is not known: no deploy here has left a record/)
  assert.equal((await automatic()).result.exit, 0)
  assert.deepEqual(releases(), all('a'))
})

test('a first deployment has nothing to go back to, and says so, also when an earlier attempt made some of its Workers', async () => {
  const first = await run('a')
  assert.match(first.log, new RegExp(`NO AUTOMATIC ROLLBACK: .*\\n\\s+- no whole release has served here before \\(${GATEWAY} does not exist\\)`))
  writeState({ calls: [], counter: 100, workers: {}, newWorkerErrors: { [CONTROL]: [10000] } })
  assert.ok((await run('a')).error)
  const second = await run('a')
  assert.match(second.log, new RegExp(`no whole release has served here before \\(${GATEWAY} does not exist\\)`))
})

test('a promotion that fails over a mix puts every Worker back to the last good release, also when this run promoted none', async () => {
  for (const [at, stop] of [['viz-control', CONTROL], ['viz-publisher', PUB]]) {
    writeState({ calls: [], counter: 100, workers: {} })
    await good('a')
    await killed('b', [PUB, INGEST, CONTROL])
    configure('c')
    writeState({ ...readState(), calls: [], failOn: `triggers deploy --config ${join(tmp, 'c', `${at}.jsonc`)}` })
    const r = await captured(() => deploy({ stage: STAGE }))
    assert.ok(r.error, 'the deploy fails')
    assert.match(r.log, new RegExp(`promotion failed at ${stop}`))
    assert.match(r.log, /putting every Worker back to release a, the last good one \(it passed its smoke test at /)
    assert.deepEqual(releases(), all('a'), at)
    assert.match(readJson(join(stageDir, 'failed.json')).summary, new RegExp(`^FAILED at ${stop} \\(see above\\); release a was put back$`))
  }
})

test('a promotion that fails after a Worker\'s new version took over puts that Worker back too: at its triggers, or when wrangler only said it failed', async () => {
  const failures = [
    ['viz-gateway', { failOn: `triggers deploy --config ${join(tmp, 'b', 'viz-gateway.jsonc')}` }, [PUB, INGEST, CONTROL, QUERY, GATEWAY]],
    ['viz-control', { failOn: `triggers deploy --config ${join(tmp, 'b', 'viz-control.jsonc')}` }, [PUB, INGEST, CONTROL]],
    ['viz-query', { deployErrors: { [QUERY]: [{ code: 10013, applied: true }] } }, [PUB, INGEST, CONTROL, QUERY]],
  ]
  for (const [at, knob, back] of failures) {
    writeState({ calls: [], counter: 100, workers: {} })
    await good('a')
    configure('b')
    writeState({ ...readState(), calls: [], ...knob })
    const r = await captured(() => deploy({ stage: STAGE }))
    assert.ok(r.error, 'the deploy fails')
    assert.match(r.log, new RegExp(`promotion failed at ${N(at.replace('viz-', ''))}: `))
    assert.match(r.log, new RegExp(`rolling back what was promoted \\(${back.join(', ')}\\) to the previous release`))
    assert.deepEqual(releases(), all('a'), at)
  }
})

test('a Worker whose triggers failed is put back also when Cloudflare cannot be asked afterwards what serves', async () => {
  await good('a')
  configure('b')
  writeState({ ...readState(), calls: [], failOn: `triggers deploy --config ${join(tmp, 'b', 'viz-gateway.jsonc')}` })
  const asked = globalThis.fetch
  let refused = 0
  // The gateway is the last one: once its version serves, the account answers nothing more.
  globalThis.fetch = async (url, init) => {
    if (releases()[GATEWAY] !== 'b') return asked(url, init)
    refused++
    return Response.json({ success: false, errors: [{ code: 7003, message: 'no' }] }, { status: 400 })
  }
  let r
  try {
    r = await captured(() => deploy({ stage: STAGE }))
  } finally {
    globalThis.fetch = asked
  }
  assert.ok(r.error && refused > 0, 'it failed, and it did ask')
  assert.deepEqual(releases(), all('a'))
})

test('a migration that Cloudflare applied before wrangler failed counts as applied: nothing goes back across it', async () => {
  await good('a')
  const migrated = { migrations: ['v1'] }
  configure('b', migrated)
  writeState({ ...readState(), calls: [], newWorkerErrors: { [INGEST]: [10013] } })
  const r = await captured(() => deploy({ stage: STAGE, ackText: 'viz-ingest@v1' }))
  assert.ok(r.error)
  assert.match(r.log, /A Durable Object migration has been applied, so nothing is rolled back/)
  assert.deepEqual([releases()[PUB], releases()[INGEST], restored()], ['b', 'b', []])
  // One that failed before Cloudflare did anything is not in the way.
  writeState({ calls: [], counter: 100, workers: {} })
  await good('a')
  configure('b', migrated)
  writeState({ ...readState(), calls: [], failOn: `deploy --config ${join(tmp, 'b', 'viz-ingest.jsonc')} --tag` })
  const before = await captured(() => deploy({ stage: STAGE, ackText: 'viz-ingest@v1' }))
  assert.ok(before.error)
  assert.match(before.log, new RegExp(`rolling back what was promoted \\(${PUB}\\)`))
  assert.deepEqual(releases(), all('a'))
})

test('an upload that fails over a mix changes nothing, and says how to put the last good release back', async () => {
  await good('a')
  await killed('b', [PUB, INGEST])
  configure('c')
  writeState({ ...readState(), failOn: 'versions upload' })
  const r = await captured(() => deploy({ stage: STAGE }))
  assert.ok(r.error)
  assert.deepEqual(restored(), [])
  assert.match(r.log, /What serves is still what this run found, not a release that passed: to put release a back, node deploy\/release\.mjs rollback --stage goodtest --record \S+previous\.json/)
  writeState({ ...readState(), failOn: undefined })
  assert.equal((await automatic('by hand')).result.exit, 0, 'and that command works')
  assert.deepEqual(releases(), all('a'))
})

test('the last good release cannot be put back over a release that is forward-only: said before the deploy, and a whole release that serves is used instead', async () => {
  await good('a')
  // b writes a schema that a cannot open, and is killed: first half-way, then after its last promotion.
  const forward = { schema: { latest: 2, compat: 2 } }
  await killed('b', [PUB, INGEST], forward)
  const mixed = await run('b', forward)
  assert.match(mixed.log, /NO AUTOMATIC ROLLBACK[^]*release a, the last that passed \(it passed its smoke test at [^)]*\), cannot be put back: ledger\.Ledger: release b/)
  assert.equal(mixed.result.record.rollback.possible, false)
  await killed('b', ALL, forward)
  const whole = await run('c', forward)
  assert.match(whole.log, /if this deploy fails, it goes back to release b \(it serves now\)\n\s+release b, which serves now, has no record of passing its smoke test[^]*?release a, the last that passed .* cannot be put back/)
  assert.equal(whole.result.previous.release, 'b')
})

test('a release is forward-only over the last good release, also when a killed run of it already serves', async () => {
  await good('a')
  const forward = { schema: { latest: 2, compat: 2 } }
  // Killed before it promoted viz-ingest: nothing of the new schema ran, so a could still be put back, but not over this release.
  await killed('b', [PUB], forward)
  const s = readState()
  s.workers[INGEST].versions = s.workers[INGEST].versions.filter((v) => v.vars.VIZ_RELEASE !== 'b')
  writeState(s)
  const r = await run('b', forward)
  assert.equal(r.result.record.forwardOnly, true)
  assert.match(r.log, /NO AUTOMATIC ROLLBACK: .*\n\s+- this release is forward-only/)
})

test('a release that what serves could follow, and the release that would be put back could not read, is forward-only', async () => {
  const reads = (writes, r) => ({ formats: { [INGEST]: { 'store.test': { writes, reads: r } }, [QUERY]: { 'store.test': { writes: null, reads: r } } } })
  await good('a', reads(1, [1]))
  // b teaches both Workers to read version 2, and is killed when both serve; c writes it.
  await killed('b', [PUB, INGEST, CONTROL, QUERY], reads(1, [1, 2]))
  const c = await run('c', reads(2, [1, 2]))
  assert.equal(c.result.previous.release, 'a')
  assert.deepEqual([c.result.record.forwardOnly, c.result.record.forwardOnlyBecause.map((f) => [f.worker, f.kind])], [true, [[INGEST, 'format']]])
  assert.match(c.log, /NO AUTOMATIC ROLLBACK: .*\n\s+- this release is forward-only/)
  // Over a itself, whole, and over a release that reads version 2, the same is said and not said.
  assert.equal((await good('d', reads(2, [1, 2]))).record.forwardOnly, false)
})

test('a version that a secret made keeps its release and its run: the set that passed still counts as the last good one', async () => {
  await good('a')
  // bootstrap.mjs puts and deletes a secret on the gateway: two new versions, which Cloudflare lists without a tag.
  const s = readState()
  const w = s.workers[GATEWAY]
  const MADE = '00000000-0000-4000-8000-00000000abcd'
  const v = { ...structuredClone(w.versions.at(-1)), id: MADE, number: 9, tag: null }
  w.versions.push(v)
  w.deployment = [{ version_id: v.id, percentage: 100 }]
  writeState(s)
  const b = await run('b')
  assert.match(b.log, /if this deploy fails, it goes back to release a \(it passed its smoke test/)
  assert.equal(b.result.previous.workers.find((x) => x.name === GATEWAY).versionId, MADE)
})

test('a rollback is a choice: what it leaves serving, whole or in part, is what the next deploy goes back to', async () => {
  await good('a')
  const passing = record()
  await good('b')
  const r = await captured(() => rollback({ stage: STAGE, record: passing, reason: 'b is slow' }))
  assert.equal(r.result.exit, 0, r.log)
  assert.deepEqual([record().release, record().good.because, record().good.reason, record().good.passed], ['a', 'rollback', 'b is slow', '2026-12-24T01:00:00.000Z'])
  const c = await run('c')
  assert.match(c.log, /if this deploy fails, it goes back to release a \(it passed its smoke test at 2026-12-24T01:00:00\.000Z, and a rollback put it back at /)
  // Only one Worker of it.
  await smoked('c')
  const part = await captured(() => rollback({ stage: STAGE, record: passing, reason: 'viz-query alone', only: 'viz-query' }))
  assert.equal(part.result.exit, 0, part.log)
  assert.deepEqual([record().release, record().good.passed, part.result.record.passed], [`mix (${PUB}, ${INGEST}, ${CONTROL}, ${GATEWAY}: c; ${QUERY}: a)`, null, null], 'no smoke test passed with these versions side by side')
  assert.match(part.log, new RegExp(`left as they serve \\(not asked for\\): ${[PUB, INGEST, CONTROL, GATEWAY].join(', ')}`))
  emptyDisk()
  const d = await run('d')
  assert.match(d.log, new RegExp(`if this deploy fails, it goes back to release \\S+ \\([^)]*a rollback put it back at [^)]*\\)\\n\\s+the Workers serving now carry different releases \\(${PUB}, ${INGEST}, ${CONTROL}, ${GATEWAY}: c; ${QUERY}: a\\), as a rollback of some of them left them`))
  assert.equal((await automatic()).result.exit, 0)
  assert.deepEqual(releases(), { ...all('c'), [QUERY]: 'a' })
})

test('a Worker the release brings is left where it is by a rollback: the release before it is whole without it', async () => {
  await good('a', { without: [QUERY] })
  const b = await run('b')
  assert.deepEqual(b.result.previous.absent, [QUERY])
  assert.equal(b.result.previous.rollback.possible, true)
  const back = await automatic()
  assert.equal(back.result.exit, 0, back.log)
  assert.deepEqual(releases(), { ...all('a'), [QUERY]: 'b' })
  assert.match(back.log, new RegExp(`left as they serve \\(not part of a\\): ${QUERY}`))
  // The same when the promotion itself stops after it: what is put back, and what is said of it, is the rest, the Worker it
  // stopped at included (its new version served already; its triggers failed).
  writeState({ calls: [], counter: 100, workers: {} })
  await good('a', { without: [QUERY] })
  configure('b')
  writeState({ ...readState(), calls: [], failOn: `triggers deploy --config ${join(tmp, 'b', 'viz-gateway.jsonc')}` })
  const stopped = await captured(() => deploy({ stage: STAGE }))
  assert.ok(stopped.error)
  assert.match(stopped.log, new RegExp(`${QUERY}: did not exist before this release; left as it is\\n\\s+rolling back what was promoted \\(${[PUB, INGEST, CONTROL, GATEWAY].join(', ')}\\)`))
  assert.match(readJson(join(stageDir, 'failed.json')).summary, new RegExp(`; ${[PUB, INGEST, CONTROL, GATEWAY].join(', ')} put back to release a$`))
  assert.deepEqual(releases(), { ...all('a'), [QUERY]: 'b' })
})

test('a record that cannot be read or is not this deployment\'s never stops a deploy, and is not used', async () => {
  await good('a')
  for (const [change, why] of [
    [(s) => (s.r2Down = true), /could not be read \(Cloudflare API 403/],
    [(s) => (s.r2[BUCKET][GOOD_KEY] = '{'), /is not JSON/],
    [(s) => (s.r2[BUCKET][GOOD_KEY] = JSON.stringify({ ...record(), v: 2 })), /is a record of version 2, and this tool reads version 1/],
    [(s) => (s.r2[BUCKET][GOOD_KEY] = JSON.stringify({ ...record(), target: 'production' })), new RegExp(`is not a record of stage-${STAGE}`)],
    [(s) => (s.r2[BUCKET][GOOD_KEY] = JSON.stringify({ ...record(), workers: record().workers.map((w, i) => (i ? w : { ...w, versionId: 'no-version-id' })) })), new RegExp(`is not a record of stage-${STAGE}`)],
    [(s) => (s.r2[BUCKET][GOOD_KEY] = JSON.stringify({ ...record(), workers: [{ name: PUB }] })), new RegExp(`is not a record of stage-${STAGE}`)],
  ]) {
    const saved = readState()
    const s = structuredClone(saved)
    change(s)
    writeState(s)
    configure('b')
    const r = await captured(() => planOnly({ stage: STAGE }))
    assert.equal(r.result?.exit, 0, `${r.error?.stack}\n${r.log}`)
    assert.match(r.log, why)
    assert.match(r.log, /it goes back to release a \(it serves now\)/)
    writeState(saved)
  }
})

test('versions Cloudflare no longer keeps are not a release to go back to', async () => {
  await good('a')
  await killed('b', [PUB, INGEST])
  const s = readState()
  s.workers[INGEST].versions = s.workers[INGEST].versions.filter((v) => v.vars.VIZ_RELEASE !== 'a')
  writeState(s)
  const r = await run('b')
  assert.match(r.log, new RegExp(`NO AUTOMATIC ROLLBACK[^]*release a, the last that passed .* cannot be put back: ${INGEST}: version \\S+ no longer exists`))
})

test('only a release whose own smoke test passed is recorded; a record that cannot be written says so and fails nothing before it', async () => {
  await good('a')
  assert.equal((await run('b')).result.exit, 0)
  const failed = await smoked('b', false)
  assert.match(failed.error.message, /the last smoke test here failed, so release b is not kept/)
  const other = await smoked('a')
  assert.match(other.error.message, /was of release a, so release b is not kept/)
  assert.equal(record().release, 'a')
  writeState({ ...readState(), r2Down: true })
  const down = await smoked('b')
  assert.equal(down.result.exit, 1)
  assert.match(down.log, /WARNING: release b could not be kept as the last good release/)
  assert.doesNotMatch(down.log, /::warning/)
  process.env.GITHUB_ACTIONS = 'true'
  try {
    assert.match((await smoked('b')).log, /^::warning title=The last good release was not recorded::release b could not be kept .*To record it: node deploy\/release\.mjs passed --stage goodtest, with this run's release\.json and smoke\.json in deploy\/generated\/stage-goodtest\/ .*release-b\)$/m)
  } finally {
    delete process.env.GITHUB_ACTIONS
  }
})

/** Answers 400 to every question to Cloudflare from the moment `when()` holds (400 is not asked again, 5xx is). */
async function deafOnce(when, fn) {
  const asked = globalThis.fetch
  let refused = 0
  globalThis.fetch = async (url, init) => {
    if (!when()) return asked(url, init)
    refused++
    return Response.json({ success: false, errors: [{ code: 7003, message: 'no' }] }, { status: 400 })
  }
  try {
    const r = await captured(fn)
    assert.ok(refused > 0, 'it did ask')
    return r
  } finally {
    globalThis.fetch = asked
  }
}

test('Cloudflare cannot be read after the last promotion: the deploy goes on with what it promoted, so that the smoke test is made and the rollback possible', async () => {
  await good('a')
  configure('b')
  const r = await deafOnce(() => releases()[GATEWAY] === 'b' && callsLike(readState(), 'triggers deploy').at(-1).argv.join(' ').includes(join('b', 'viz-gateway.jsonc')), () => deploy({ stage: STAGE }))
  assert.equal(r.result?.exit, 0, `${r.error?.stack}\n${r.log}`)
  assert.match(r.log, /WARNING: what serves could not be read after the last promotion \(Cloudflare API 400/)
  const s = readState()
  assert.deepEqual(r.result.record.workers.map((w) => [w.name, w.versionId, w.release, w.run, w.migrationTag]), ALL.map((n) => [n, s.workers[n].deployment[0].version_id, 'b', r.result.record.run, null]))
  assert.equal(readJson(join(stageDir, 'release.json')).release, 'b')
  assert.equal((await automatic()).result.exit, 0)
  assert.deepEqual(releases(), all('a'))
})

test('Cloudflare cannot be read after a migration was applied: the record names the migration in force', async () => {
  const r = await deafOnce(() => releases()[GATEWAY] === 'a', async () => (configure('a', { migrations: ['v1'] }), deploy({ stage: STAGE, ackText: 'viz-ingest@v1' })))
  assert.equal(r.result?.exit, 0, `${r.error?.stack}\n${r.log}`)
  assert.equal(r.result.record.workers.find((w) => w.name === INGEST).migrationTag, 'v1')
})

test('Cloudflare cannot be read after a rollback: what was put back is recorded, and checked, as if it had been', async () => {
  const a = await good('a')
  const passing = record()
  await good('b')
  const r = await deafOnce(() => releases()[PUB] === 'a', () => rollback({ stage: STAGE, record: passing, reason: 'b is slow' }))
  assert.equal(r.result?.exit, 0, `${r.error?.stack}\n${r.log}`)
  assert.match(r.log, /WARNING: what serves could not be read after the last Worker was put back/)
  assert.deepEqual([r.result.record.answers, r.result.record.passed], ['a', '2026-12-24T01:00:00.000Z'])
  assert.deepEqual(r.result.record.workers.map((w) => w.versionId), a.record.workers.map((w) => w.versionId))
  assert.match(r.log, /WARNING: release a could not be kept as the last good release .*Run the rollback again/)
})

test('a step of a rollback that fails is tried again; one that goes on failing is said, with what it leaves', async () => {
  const a = await good('a')
  await good('b')
  writeState({ ...readState(), restoreErrors: { [QUERY]: 3 } })
  const r = await captured(() => rollback({ stage: STAGE, record: a.record, reason: 'b is slow' }))
  assert.equal(r.result?.exit, 0, `${r.error?.stack}\n${r.log}`)
  assert.equal(r.log.match(new RegExp(`${QUERY}: that failed`, 'g')).length, 3)
  assert.deepEqual(releases(), all('a'))
  // After a promotion that failed: the summary says that not all of it went back.
  configure('c')
  writeState({ ...readState(), restoreErrors: { [QUERY]: 4 }, failOn: `triggers deploy --config ${join(tmp, 'c', 'viz-gateway.jsonc')}` })
  const stuck = await captured(() => deploy({ stage: STAGE }))
  assert.match(stuck.error.message, /triggers deploy|refuses/)
  assert.deepEqual(releases(), { ...all('c'), [GATEWAY]: 'a' })
  assert.match(readJson(join(stageDir, 'failed.json')).summary, /could NOT all be put back to release a \(see above\)$/)
})

test('neither the last good release nor what serves may be restored whole: a promotion that fails still puts back what it had promoted, not a mix', async () => {
  await good('a')
  const forward = { schema: { latest: 2, compat: 2 } }
  await killed('b', ALL, forward)
  // A version from before versions declared their formats is newer than b's: no rollback check can say what it wrote.
  const s = readState()
  const w = s.workers[INGEST]
  const { VIZ_FORMATS: _, VIZ_SCHEMAS: __, ...vars } = w.versions.at(-1).vars
  w.versions.push({ ...structuredClone(w.versions.at(-1)), id: '00000000-0000-4000-8000-0000000000ff', number: w.versions.at(-1).number + 1, vars })
  writeState(s)
  configure('c', forward)
  writeState({ ...readState(), failOn: `triggers deploy --config ${join(tmp, 'c', 'viz-control.jsonc')}` })
  const r = await captured(() => deploy({ stage: STAGE }))
  assert.ok(r.error)
  assert.match(r.log, /NO AUTOMATIC ROLLBACK/)
  assert.equal(previousFile().rollback.possible, false)
  assert.equal(previousFile().from, 'serving')
  assert.deepEqual(releases(), all('b'))
})

test('a Worker that serves two versions at once is not a release to go back to', async () => {
  const a = await good('a')
  await good('b')
  const s = readState()
  const w = s.workers[QUERY]
  w.deployment = w.versions.slice(-2).map((v) => ({ version_id: v.id, percentage: 50 }))
  writeState(s)
  const r = await captured(() => rollback({ stage: STAGE, record: a.record, reason: 'the gateway alone', only: 'viz-gateway' }))
  assert.equal(r.result.exit, 0, r.log)
  assert.match(r.log, new RegExp(`not kept as the last good release: ${QUERY} serves more than one version`))
  assert.equal(record().release, 'b')
})

// ───────────────────────── a first deployment: Cloudflare does not know a Worker it was just given (10007) ─────────────────────────

const deploysOf = (name) => callsLike(readState(), 'deploy --config').filter((c) => c.argv.some((a) => a.endsWith(`${name.replace(`viz-${STAGE}-`, 'viz-')}.jsonc`)))

test('10007 on a Worker just made: the same wrangler deploy runs again, and the first deployment goes on', async () => {
  writeState({ ...readState(), newWorkerErrors: { [INGEST]: [10007, 10007], [GATEWAY]: [10007] } })
  const r = await run('a')
  assert.equal(r.error, undefined, `${r.error?.stack}\n${r.log}`)
  assert.equal(r.result.exit, 0, r.log)
  assert.deepEqual([INGEST, CONTROL, GATEWAY].map((w) => deploysOf(w).length), [3, 1, 2])
  assert.deepEqual(new Set(deploysOf(INGEST).map((c) => c.argv.join(' '))).size, 1, 'the very same command')
  assert.match(r.log, new RegExp(`${INGEST}: Cloudflare does not know this Worker yet, right after making it \\(10007\\); running wrangler deploy again`))
  assert.deepEqual(releases(), all('a'))
  assert.equal(r.result.record.workers.find((w) => w.name === INGEST).versionId, readState().workers[INGEST].versions.at(-1).id)
})

test('10007 past the budget: the deploy stops, and what it tells people to do is to run it again, not to repair the release', { timeout: 60_000 }, async () => {
  writeState({ ...readState(), newWorkerErrors: { [CONTROL]: Array.from({ length: 40 }, () => 10007) } })
  const r = await run('a', { migrations: ['v1'] }, 'viz-ingest@v1')
  assert.match(r.error.message, new RegExp(`Cloudflare still answered 10007 \\(it does not know ${CONTROL}, which this run made\\) after 1500 ms`))
  assert.match(r.log, /A Durable Object migration has been applied, so nothing is rolled back[^\n]*\n\s+Nothing is wrong with the release: .* Run the same command again\./)
  assert.doesNotMatch(r.log, /push a commit/)
  const f = readJson(join(stageDir, 'failed.json'))
  assert.deepEqual([f.at, f.again], [CONTROL, true])
  assert.match(f.summary, new RegExp(`^STOPPED at ${CONTROL}, which Cloudflare did not find right after this run made it\\. RUN THE SAME COMMAND AGAIN`))
  // And that works.
  writeState({ ...readState(), newWorkerErrors: {} })
  const again = await run('a', { migrations: ['v1'] }, 'viz-ingest@v1')
  assert.equal(again.result?.exit, 0, `${again.error?.stack}\n${again.log}`)
  assert.deepEqual(releases(), all('a'))
})

test('any other error on a new Worker, and 10007 on one that existed, is not tried again; the remedy is then a repair', async () => {
  writeState({ ...readState(), newWorkerErrors: { [CONTROL]: [10000, 10000] } })
  const other = await run('a', { migrations: ['v1'] }, 'viz-ingest@v1')
  assert.ok(other.error)
  assert.equal(deploysOf(CONTROL).length, 1)
  assert.match(other.log, /Fix forward: push a commit that repairs the release/)
  assert.equal(readJson(join(stageDir, 'failed.json')).again, false)
  assert.equal((await run('a', { migrations: ['v1'] }, 'viz-ingest@v1')).result.exit, 0)
  writeState({ ...readState(), calls: [], newWorkerErrors: { [INGEST]: [10007, 10007] } })
  const existed = await run('b', { migrations: ['v1', 'v2'] }, 'viz-ingest@v2')
  assert.ok(existed.error)
  assert.equal(deploysOf(INGEST).length, 1, 'a Worker that was there before this run is not one Cloudflare has yet to learn of')
})

// ───────────────────────── deploy.sh: what it does and says after a smoke test ─────────────────────────

/** deploy.sh, run whole in a tree of its own; its `node` runs deploy.sh's own one-liners for real and stubs every script. */
function shell({ release, failed = null, smoke = 'exit 0', rollback: back = 'exit 0', before = 'exit 0', exit = 0, env = {}, args = ['--stage', 'trial'] }) {
  const at = mkdtempSync(join(tmp, 'sh-'))
  const out = join(at, 'deploy', 'generated', 'stage-trial')
  mkdirSync(out, { recursive: true })
  mkdirSync(join(at, 'bin'))
  for (const f of ['engine/wasm/js/viz_engine.wasm', 'engine/wasm-query/js/viz_query.wasm']) {
    mkdirSync(join(at, f, '..'), { recursive: true })
    writeFileSync(join(at, f), 'wasm')
  }
  writeFileSync(join(at, 'deploy', 'deploy.sh'), readFileSync(join(DEPLOY_DIR, 'deploy.sh')), { mode: 0o755 })
  writeFileSync(join(at, 'deploy', 'workers.json'), '{"workers":[]}')
  writeFileSync(join(at, 'release.json'), JSON.stringify(release))
  if (failed) writeFileSync(join(at, 'failed.json'), JSON.stringify(failed))
  writeFileSync(join(at, 'bin', 'node'), `#!/bin/bash
case "$1" in -e) exec "${process.execPath}" "$@" ;; esac
echo "$*\${SMOKE_KEY:+ [with a key]}" >> "${at}/calls"
case "$*" in
  "deploy/release.mjs deploy"*) cp "${at}/release.json" "${out}/release.json"; [ -f "${at}/failed.json" ] && cp "${at}/failed.json" "${out}/failed.json"; exit ${exit} ;;
  "deploy/release.mjs rollback"*) echo '{"answers":"good-1"}' > "${out}/rollback.json"; ${back} ;;
  "deploy/smoke.mjs before"*) ${before} ;;
  "deploy/smoke.mjs"*) echo '{"says":"data checked: metrics, logs"}' > "${out}/smoke.json"; ${smoke} ;;
esac
exit 0
`, { mode: 0o755 })
  const r = spawnSync('bash', [join(at, 'deploy', 'deploy.sh'), ...args], { encoding: 'utf8', env: { PATH: `${join(at, 'bin')}:${process.env.PATH}`, HOME: at, TMPDIR: at, CLOUDFLARE_API_TOKEN: 'dummy', CLOUDFLARE_ACCOUNT_ID: 'dummy', VIZ_RELEASE_SHA: 'new-1', VIZ_WASM_PREBUILT: '1', VIZ_SKIP_NPM_CI: '1', VIZ_WITHOUT_APP: '1', ...env } })
  const all = existsSync(join(at, 'calls')) ? readFileSync(join(at, 'calls'), 'utf8').split('\n').filter(Boolean) : []
  return { status: r.status, out: r.stdout + r.stderr, earlier: all.filter((c) => c.startsWith('deploy/smoke.mjs before')), calls: all.slice(all.findIndex((c) => c.startsWith('deploy/release.mjs deploy'))) }
}
const CAN = { rollback: { possible: true, why: [], from: 'serving', to: 'good-1', recorded: true, passed: '2026-12-24T01:00:00.000Z' } }
const FAIL_NEW = 'case "$*" in *"--expect-release new-1") exit 1 ;; esac; exit 0'

test('deploy.sh: a release that passes is recorded as the last good one; without the smoke test it is not', () => {
  const r = shell({ release: CAN })
  assert.equal(r.status, 0, r.out)
  assert.deepEqual(r.calls, ['deploy/release.mjs deploy --stage trial', 'deploy/smoke.mjs --stage trial --compare-before --expect-release new-1', 'deploy/release.mjs passed --stage trial'])
  assert.match(r.out, /\n {2}smoke: passed; data checked: metrics, logs\n/, 'the summary says what was checked, or that nobody did (smoke.mjs dataWords)')
  const skipped = shell({ release: CAN, args: ['--stage', 'trial', '--skip-smoke'] })
  assert.deepEqual([skipped.status, skipped.earlier, skipped.calls], [0, [], ['deploy/release.mjs deploy --stage trial']])
})

test('deploy.sh: after a failed smoke test it restores previous.json, then checks and names the release that was put back, not the one that failed', () => {
  const r = shell({ release: CAN, smoke: FAIL_NEW, env: { SMOKE_KEY: 'dummy' } })
  assert.equal(r.status, 1, r.out)
  assert.deepEqual(r.calls.slice(1).map((c) => c.replace(/--record \S+\/generated/, '--record …/generated')), [
    'deploy/smoke.mjs --stage trial --compare-before --expect-release new-1 [with a key]',
    'deploy/release.mjs rollback --stage trial --record …/generated/stage-trial/previous.json --reason smoke test of new-1 failed [with a key]',
    'deploy/smoke.mjs --stage trial --compare-before --after-rollback [with a key]',
  ])
  assert.match(r.out, /rollback: put back release good-1 \(it passed its smoke test at 2026-12-24T01:00:00\.000Z\)\n\s+after rollback: release good-1 answers, and passed the checks above/)
  const sick = shell({ release: CAN, smoke: 'exit 1' })
  assert.match(sick.out, /after rollback: release good-1 is NOT healthy/)
  const refused = shell({ release: CAN, smoke: FAIL_NEW, rollback: 'exit 3' })
  assert.equal(refused.status, 1)
  assert.match(refused.out, /rollback: FAILED or refused \(see above\); release new-1 still serves, or part of it/)
})

test('deploy.sh: with nothing to go back to it says so and why, and does not try; a failure that running again cures says that', () => {
  const none = shell({ release: { rollback: { possible: false, why: ['no whole release has served here before'], to: null } }, smoke: 'exit 1' })
  assert.equal(none.status, 1)
  assert.equal(none.calls.some((c) => c.includes('rollback')), false)
  assert.match(none.out, /rollback: NOT attempted, there is no release to go back to \(no whole release has served here before\)/)
  const again = shell({ release: {}, exit: 1, failed: { summary: 'STOPPED at viz-trial-control, which Cloudflare did not find right after this run made it. RUN THE SAME COMMAND AGAIN; nothing was put back' } })
  assert.equal(again.status, 1)
  assert.match(again.out, /release: STOPPED at viz-trial-control, .* RUN THE SAME COMMAND AGAIN/)
  assert.equal(again.calls.length, 1, 'no smoke test of a release that did not go out')
})

test('deploy.sh: before the upload it asks what works, and says it; a check that had failed then puts nothing back', () => {
  const found = `echo '{"says":"FAILED ALREADY: storage"}' > "$PWD/deploy/generated/stage-trial/smoke-before.json"`
  const r = shell({ release: CAN, before: found, smoke: 'exit 4', env: { SMOKE_KEY: 'dummy' } })
  assert.equal(r.status, 1, r.out)
  assert.deepEqual(r.earlier, ['deploy/smoke.mjs before --stage trial [with a key]'])
  assert.match(r.out, /before the deploy: FAILED ALREADY: storage\n/)
  assert.deepEqual(r.calls.slice(1).map((c) => c.split(' ').slice(0, 2).join(' ')), ['deploy/smoke.mjs --stage'], 'no rollback, and it is not recorded as good')
  assert.match(r.out, /rollback: NOT attempted: what failed had failed before this deploy, .*This release stays, and is not recorded .*To put release good-1 [^\n]*rollback_to, or node deploy\/release\.mjs rollback --stage trial --record deploy\/generated\/stage-trial\/previous\.json/)
  // It could not be asked: the deploy goes on, and every failure counts.
  const unasked = shell({ release: CAN, before: 'exit 1', smoke: FAIL_NEW })
  assert.match(unasked.out, /before the deploy: could not be asked \(see above\)/)
  assert.ok(unasked.calls.some((c) => c.startsWith('deploy/release.mjs rollback')))
  // The release put back fails what it failed before: said as that.
  const old = shell({ release: CAN, smoke: 'case "$*" in *"--expect-release new-1") exit 1 ;; esac; exit 4' })
  assert.match(old.out, /after rollback: release good-1 answers, and fails only what had failed before this deploy/)
  // What served was the broken half of a stopped deploy, and the release to go back to is another one: that it failed says nothing of it.
  const half = shell({ release: { rollback: { ...CAN.rollback, from: 'last-good' } }, before: found, smoke: 'case "$*" in *"--expect-release new-1") exit 4 ;; esac; exit 0' })
  assert.ok(half.calls.some((c) => c.startsWith('deploy/release.mjs rollback')), half.out)
  assert.match(half.out, /after rollback: release good-1 answers, and passed the checks above/)
})

/** A smoke test that passed on the rest: SMOKE_KEY was refused before the deploy and after it (smoke.mjs `writeSmokeRecord`). */
const KEY_REFUSED = `echo '{"ok":true,"keyRefused":true,"says":"WARNING, DATA NOT CHECKED: the key in SMOKE_KEY does not work here"}' > "$PWD/deploy/generated/stage-trial/smoke.json"`
const LAST_GOOD = { rollback: { ...CAN.rollback, from: 'last-good' } }

test('deploy.sh: a key refused before and after, over something that never passed, is no pass: nothing is recorded, nothing is put back', () => {
  const r = shell({ release: LAST_GOOD, smoke: KEY_REFUSED, env: { SMOKE_KEY: 'dummy' } })
  assert.equal(r.status, 1, r.out)
  assert.deepEqual(r.calls.map((c) => c.split(' ').slice(0, 2).join(' ')), ['deploy/release.mjs deploy', 'deploy/smoke.mjs --stage'], 'neither `passed` nor a rollback')
  assert.match(r.out, /\n {2}smoke: NOT PASSED: SMOKE_KEY was refused before this deploy and after it, and what served before it had not passed either\. Either the key is at fault, or both releases are\. WARNING, DATA NOT CHECKED/)
  assert.match(r.out, /rollback: NOT attempted, since the key may be at fault\. This release stays, and is not recorded as the last good one .*Until a deploy passes, the next one that fails, also one that a push to main starts, puts release good-1 back\. Merge nothing until the key works, or start the workflow by hand with no_automatic_rollback.*To put release good-1 .* back: /)
  // No release can be put back over it: then it does not say how.
  const ahead = shell({ release: { ...LAST_GOOD, migrations: [{ worker: 'viz-ingest', from: 'v1', to: 'v2' }] }, smoke: KEY_REFUSED })
  assert.equal(ahead.status, 1, ahead.out)
  assert.doesNotMatch(ahead.out, /To put release|puts release/)
  const none = shell({ release: { rollback: { possible: false, why: ['its versions are gone'], from: 'last-good', to: null, recorded: true } }, smoke: KEY_REFUSED })
  assert.deepEqual([none.status, none.calls.length], [1, 2], none.out)
  assert.doesNotMatch(none.out, /To put release|puts release/)
  // What served had passed: the key is the likelier fault, and the release is recorded, with the warning.
  const served = shell({ release: CAN, smoke: KEY_REFUSED })
  assert.equal(served.status, 0, served.out)
  assert.match(served.out, /smoke: passed; WARNING, DATA NOT CHECKED/)
  assert.ok(served.calls.includes('deploy/release.mjs passed --stage trial'))
  // Without a key nothing was refused.
  assert.equal(shell({ release: LAST_GOOD }).status, 0)
  // Something else fails besides: that is the release's, and the last good one comes back.
  const more = shell({ release: LAST_GOOD, smoke: `${KEY_REFUSED}; ${FAIL_NEW}` })
  assert.ok(more.calls.some((c) => c.startsWith('deploy/release.mjs rollback')), more.out)
})

test('deploy.sh: a release that stays without passing is undone by the next deploy that fails, and the summary says so', () => {
  const failed = (...names) => `echo '${JSON.stringify({ says: 'x', data: { checks: [...names.map((name) => ({ name, ok: false })), { name: 'metrics', ok: true }] } })}' > "$PWD/deploy/generated/stage-trial/smoke.json"`
  const UNTIL = (what) => new RegExp(`This release stays, and is not recorded as the last good one \\(deploy/RUNNING\\.md\\)\\. Until a deploy passes, the next one that fails, also one that a push to main starts, puts release good-1 back\\. Merge nothing until ${what}, or start the workflow by hand with no_automatic_rollback \\(from a shell: VIZ_NO_ROLLBACK=1\\)\\. To put release`)
  assert.match(shell({ release: CAN, smoke: `${failed('storage')}; exit 4` }).out, UNTIL('storage works'))
  assert.match(shell({ release: CAN, smoke: `${failed('storage', 'rules')}; exit 4` }).out, UNTIL('storage and rules work'))
  // The page failed, and no check of the data.
  assert.match(shell({ release: CAN, smoke: 'exit 1', env: { VIZ_NO_ROLLBACK: '1' } }).out, UNTIL('what failed works'))
  // No release is on record: the next deploy would go back to this one.
  const first = shell({ release: { rollback: { ...CAN.rollback, recorded: false, passed: null } }, smoke: 'exit 4' })
  assert.match(first.out, /This release stays, and is not recorded as the last good one \(deploy\/RUNNING\.md\)\. To put release/)
  // After a rollback that did not help.
  const old = shell({ release: LAST_GOOD, smoke: 'exit 4' })
  assert.match(old.out, /fails only what had failed before this deploy \(see above\)\. So going back repaired nothing\. If release new-1 was the repair, start the workflow by hand with no_automatic_rollback \(from a shell: VIZ_NO_ROLLBACK=1\)/)
})

test('deploy.sh: asked to report and not to roll back, it reports, says how to put the release before it back, and fails', () => {
  const r = shell({ release: CAN, smoke: 'exit 1', env: { VIZ_NO_ROLLBACK: '1' } })
  assert.equal(r.status, 1, r.out)
  assert.equal(r.calls.some((c) => /rollback|passed/.test(c)), false)
  assert.match(r.out, /rollback: NOT attempted, as asked \(VIZ_NO_ROLLBACK=1\)\. This release stays.*To put release good-1/)
  assert.ok(shell({ release: CAN, smoke: FAIL_NEW, env: { VIZ_NO_ROLLBACK: '0' } }).calls.some((c) => c.startsWith('deploy/release.mjs rollback')))
})

test('deploy.sh: a release that ended without saying where does not claim that nothing was promoted', () => {
  const r = shell({ release: {}, exit: 1 })
  assert.equal(r.status, 1)
  assert.match(r.out, /release: FAILED \(see above\)\. Which release each Worker serves is not known here: node deploy\/release\.mjs status --stage trial/)
})
