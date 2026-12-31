// node --test deploy/test/: what a release takes away from the Workers it replaces (lib/losses.mjs): the rules on their own, the
// configurations this checkout really generates, and `release.mjs plan` and `deploy` against the fake account.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { after, beforeEach, test } from 'node:test'

// Before the deploy modules load: generated/ is this test's own.
const tmp = mkdtempSync(join(tmpdir(), 'viz-losses-'))
process.env.VIZ_GENERATED_DIR = join(tmp, 'generated')
const { configure } = await import('../configure.mjs')
const { GENERATED_DIR, REPO_ROOT, readJsonc } = await import('../lib/common.mjs')
const { attachedNow, bindingsOfVersion, losses } = await import('../lib/losses.mjs')
const { deploy, parseAcks, planOnly } = await import('../release.mjs')
const { WITHOUT_APP, callsLike, captured, installFakeAccount } = await import('./fake-account.mjs')

const STAGE = 'losstest'
const stageDir = join(GENERATED_DIR, `stage-${STAGE}`)
const account = installFakeAccount(tmp)
const { writeState, readState } = account
process.env.VIZ_FRESH_READ_MS = '1500'
beforeEach(() => writeState({ calls: [], counter: 100, workers: {} }))
after(() => {
  account.restore()
  rmSync(tmp, { recursive: true, force: true })
})

/** A configuration as Cloudflare lists what it bound: the version's bindings, and what stays with the Worker. */
const asCloudflare = (c) => ({
  bindings: [
    ...Object.entries(c.vars ?? {}).map(([name, x]) => (typeof x === 'string' ? { type: 'plain_text', name, text: x } : { type: 'json', name, json: x })),
    ...(c.kv_namespaces ?? []).map((b) => ({ type: 'kv_namespace', name: b.binding, namespace_id: b.id })),
    ...(c.r2_buckets ?? []).map((b) => ({ type: 'r2_bucket', name: b.binding, bucket_name: b.bucket_name, jurisdiction: 'default' })),
    ...(c.queues?.producers ?? []).map((b) => ({ type: 'queue', name: b.binding, queue_name: b.queue })),
    ...(c.services ?? []).map((b) => ({ type: 'service', name: b.binding, service: b.service, environment: 'production', ...(b.entrypoint ? { entrypoint: b.entrypoint } : {}) })),
    ...(c.durable_objects?.bindings ?? []).map((b) => ({ type: 'durable_object_namespace', name: b.name, class_name: b.class_name, namespace_id: 'ns' })),
    ...(c.ratelimits ?? []).map((b) => ({ type: 'ratelimit', name: b.name, namespace_id: b.namespace_id, simple: b.simple })),
    ...(c.assets?.binding ? [{ type: 'assets', name: c.assets.binding }] : []),
    { type: 'secret_text', name: 'OAUTH_CLIENT_KEY' },
  ],
  attached: { crons: c.triggers?.crons ?? [], queues: (c.queues?.consumers ?? []).map((q) => q.queue) },
})
const CONFIG = {
  vars: { INGEST_SIGNALS: 'traces,logs', LIMITS: { a: 1 }, VIZ_RELEASE: 'a', VIZ_FLOORS: '{}' },
  kv_namespaces: [{ binding: 'CONFIG', id: 'kv1' }],
  r2_buckets: [{ binding: 'BUCKET', bucket_name: 'viz-x-lake' }],
  queues: { producers: [{ binding: 'FLUSH_QUEUE', queue: 'viz-x-flush' }], consumers: [{ queue: 'viz-x-flush' }, { queue: 'viz-x-maint' }] },
  services: [{ binding: 'CONTROL', service: 'viz-x-control', entrypoint: 'Ops' }],
  durable_objects: { bindings: [{ name: 'SHARD', class_name: 'Shard', script_name: 'viz-x-edge' }] },
  ratelimits: [{ name: 'LIMITER', namespace_id: '7000', simple: { limit: 5, period: 60 } }],
  assets: { directory: './app', binding: 'ASSETS' },
  ai: { binding: 'AI' },
  triggers: { crons: ['7 * * * *', '0 3 * * *'] },
}
const NAME = 'viz-x-ingest'
/** What changing CONFIG with `change` takes from the Worker that was deployed with it. */
function lost(change, { acks = '', serving = {}, attached = {}, manifest = {} } = {}) {
  const next = structuredClone(CONFIG)
  change(next)
  const was = asCloudflare(CONFIG)
  const live = { [NAME]: { exists: true, bindings: bindingsOfVersion({ resources: { bindings: [...was.bindings, { type: 'ai', name: 'AI' }] } }), ...serving } }
  return losses({ stage: 'x', order: [NAME], workers: [{ name: NAME, canonical: 'viz-ingest' }], ...manifest }, live, { [NAME]: { ...was.attached, ...attached } }, () => next, parseAcks(acks))
}

test('a release that names everything the last one named takes nothing, whatever it adds, changes in value or stamps', () => {
  assert.deepEqual(lost(() => {}), [])
  assert.deepEqual(lost((c) => {
    c.vars = { INGEST_SIGNALS: 'traces', LIMITS: 'now text', VIZ_RELEASE: 'b', NEW: '1' }
    c.services.push({ binding: 'NEW', service: 'viz-x-new' })
    c.ratelimits[0].namespace_id = '7001'
    c.triggers.crons.push('1 1 1 1 1')
    c.queues.consumers.push({ queue: 'viz-x-other' })
  }), [])
})

test('every kind of binding, setting, cron and consumer that is gone is a loss, with what it is and how to say that it is meant', () => {
  const drop = (list, i = 0) => (c) => void list(c).splice(i, 1)
  for (const [change, ack, why] of [
    [drop((c) => c.kv_namespaces), 'CONFIG', /bound to CONFIG \(kv namespace kv1\), and this release is not$/],
    [drop((c) => c.r2_buckets), 'BUCKET', /bound to BUCKET \(r2 bucket viz-x-lake\)/],
    [drop((c) => c.queues.producers), 'FLUSH_QUEUE', /bound to FLUSH_QUEUE \(queue viz-x-flush\)/],
    [drop((c) => c.services), 'CONTROL', /bound to CONTROL \(service viz-x-control\)/],
    [drop((c) => c.durable_objects.bindings), 'SHARD', /bound to SHARD \(durable object namespace Shard\)/],
    [drop((c) => c.ratelimits), 'LIMITER', /bound to LIMITER \(ratelimit\)/],
    [(c) => delete c.assets, 'ASSETS', /bound to ASSETS \(assets\)/],
    [(c) => delete c.ai, 'AI', /bound to AI \(ai\)/],
    [(c) => delete c.vars.INGEST_SIGNALS, 'INGEST_SIGNALS', /has the setting INGEST_SIGNALS, and this release does not set it$/],
    [(c) => delete c.vars.LIMITS, 'LIMITS', /has the setting LIMITS/],
    [drop((c) => c.triggers.crons, 1), 'cron', /the cron "0 3 \* \* \*" runs now, and this release's configuration does not name it\. The deploy would take it away$/],
    [(c) => (c.triggers.crons = []), 'cron', /the cron "7 \* \* \* \*", "0 3 \* \* \*" runs now/],
    [(c) => delete c.triggers, 'cron', /Cloudflare would keep it here .*"triggers": \{ "crons": \[\] \} takes it away$/],
    [drop((c) => c.queues.consumers), 'queue:viz-flush', /it consumes the queue viz-x-flush now, .*"wrangler queues consumer remove viz-x-flush viz-x-ingest" takes it away$/],
    [(c) => (c.r2_buckets[0].bucket_name = 'viz-other'), 'BUCKET', /BUCKET points at viz-x-lake now, and at viz-other in this release$/],
    [(c) => (c.kv_namespaces[0].id = 'kv2'), 'CONFIG', /CONFIG points at kv1 now, and at kv2/],
    [(c) => (c.queues.producers[0].queue = 'viz-x-maint'), 'FLUSH_QUEUE', /points at viz-x-flush now/],
    [(c) => (c.durable_objects.bindings[0].class_name = 'Shard2'), 'SHARD', /points at Shard now, and at Shard2/],
    [(c) => (delete c.vars.INGEST_SIGNALS, (c.r2_buckets[0].binding = 'INGEST_SIGNALS')), 'INGEST_SIGNALS', /INGEST_SIGNALS is a setting now, and an r2 bucket in this release$/],
  ]) {
    const got = lost(change)
    const one = got.find((l) => l.ack === `viz-ingest/${ack}`)
    assert.ok(one, `${ack}: ${JSON.stringify(got)}`)
    assert.match(one.why, why)
    assert.ok(one.why.startsWith('viz-x-ingest: '))
    assert.equal(one.acked, false)
    const said = lost(change, { acks: `Drops: viz-ingest/${ack}` }).find((l) => l.ack === one.ack)
    assert.equal(said.acked, true)
    assert.equal(lost(change, { acks: `Drops: viz-query/${ack}` }).find((l) => l.ack === one.ack).acked, false, 'another Worker')
  }
  // One change, one loss.
  assert.deepEqual(lost(drop((c) => c.r2_buckets)).map((l) => l.ack), ['viz-ingest/BUCKET'])
  assert.deepEqual(lost((c) => delete c.queues.consumers).map((l) => l.ack), ['viz-ingest/queue:viz-flush', 'viz-ingest/queue:viz-maint'])
})

test('nothing to lose: a new Worker, a version that could not be read, a secret, a deploy stamp, and the files of a stage asked to go without the app', () => {
  const all = (c) => Object.keys(c).forEach((k) => delete c[k])
  assert.deepEqual(lost(all, { serving: { exists: false }, attached: { crons: ['* * * * *'] } }), [])
  assert.deepEqual(lost(all, { serving: { bindings: null }, attached: { crons: [], queues: [] } }), [])
  const names = lost(all).map((l) => l.ack)
  assert.ok(!names.some((n) => /OAUTH_CLIENT_KEY|VIZ_/.test(n)), String(names))
  assert.ok(names.includes('viz-ingest/ASSETS'))
  assert.ok(!lost(all, { manifest: { withoutApp: true } }).some((l) => l.ack.endsWith('/ASSETS')))
})

test('what this checkout generates, for production and for a stage: the same again takes nothing, and every binding, cron and consumer that is taken out is found', () => {
  for (const stage of [undefined, STAGE]) {
    const manifest = configure({ stage, release: 'losses-1', idsOptional: true, quiet: true, withoutApp: Boolean(stage) })
    const configs = Object.fromEntries(manifest.workers.map((w) => [w.name, readJsonc(join(REPO_ROOT, w.config))]))
    const was = Object.fromEntries(Object.entries(configs).map(([n, c]) => [n, asCloudflare(c)]))
    const live = Object.fromEntries(Object.entries(was).map(([n, x]) => [n, { exists: true, bindings: bindingsOfVersion({ resources: { bindings: x.bindings } }) }]))
    const attached = Object.fromEntries(Object.entries(was).map(([n, x]) => [n, x.attached]))
    const taken = (next) => losses(manifest, live, attached, (w) => next[w.name], new Set()).map((l) => l.ack)
    assert.deepEqual(taken(configs), [])
    let tried = 0
    for (const w of manifest.workers.filter((x) => manifest.order.includes(x.name))) {
      const c = configs[w.name]
      const without = (change) => {
        const next = structuredClone(c)
        change(next)
        tried++
        return taken({ ...configs, [w.name]: next })
      }
      const lists = [['kv_namespaces', 'binding'], ['r2_buckets', 'binding'], ['services', 'binding'], ['ratelimits', 'name']]
      for (const [list, key] of lists) for (const [i, b] of (c[list] ?? []).entries()) assert.deepEqual(without((n) => n[list].splice(i, 1)), [`${w.canonical}/${b[key]}`])
      for (const [i, b] of (c.durable_objects?.bindings ?? []).entries()) assert.deepEqual(without((n) => n.durable_objects.bindings.splice(i, 1)), [`${w.canonical}/${b.name}`])
      for (const [i, b] of (c.queues?.producers ?? []).entries()) assert.deepEqual(without((n) => n.queues.producers.splice(i, 1)), [`${w.canonical}/${b.binding}`])
      for (const [i, q] of (c.queues?.consumers ?? []).entries()) assert.deepEqual(without((n) => n.queues.consumers.splice(i, 1)), [`${w.canonical}/queue:${stage ? q.queue.replace(`viz-${stage}-`, 'viz-') : q.queue}`])
      if (c.triggers?.crons?.length) assert.deepEqual(without((n) => delete n.triggers), [`${w.canonical}/cron`])
    }
    assert.ok(tried > 30, `${tried} things taken out`)
  }
})

test('acknowledgements are read from any text; a migration\'s and a loss\'s are not taken for each other', () => {
  assert.deepEqual([...parseAcks('Migration: viz-ingest@v2 Drops: viz-ingest/OLD_QUEUE, viz-gateway/cron\nviz-ingest/queue:viz-flush x/viz-query/NO')], ['viz-ingest@v2', 'viz-ingest/OLD_QUEUE', 'viz-gateway/cron', 'viz-ingest/queue:viz-flush'])
})

test('the workflow reads both trailers, from every commit since the oldest release that some Worker serves', () => {
  const yml = readFileSync(join(REPO_ROOT, '.github', 'workflows', 'deploy.yml'), 'utf8')
  const step = yml.slice(yml.indexOf('      - name: Acknowledgements\n'), yml.indexOf('      - name: deploy/deploy.sh\n'))
  const script = step.slice(step.indexOf('        run: |\n') + '        run: |\n'.length).replace(/^ {10}/gm, '')
  const dir = mkdtempSync(join(tmp, 'git-'))
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: dir, encoding: 'utf8' }).trim()
  git('init', '-q')
  const commit = (message) => (git('commit', '-q', '--allow-empty', '-m', message), git('rev-parse', 'HEAD'))
  commit('Before\n\nMigration: viz-query@v9')
  const serving = commit('Serving\n\nDrops: viz-query/OLD')
  commit('A change\n\nMigration: viz-ingest@v2\nSigned-off-by: t <t@example.com>\nDrops: viz-ingest/OLD_QUEUE')
  commit('It mentions Drops: viz-ingest/cron in its text only.\n\nAnd ends with words.')
  const head = commit('Another\n\nDrops: viz-ingest/queue:viz-flush')
  const bin = join(dir, 'bin')
  mkdirSync(bin)
  /** The step, run whole, where the Workers serve `releases`; `ok`: whether Cloudflare could be asked. */
  const acks = (releases, { ok = true, input = '' } = {}) => {
    writeFileSync(join(bin, 'node'), `#!/bin/sh\ncase "$*" in *serving-releases*) printf '%s' "${releases.map((x) => `${x}\n`).join('')}"; exit ${ok ? 0 : 1} ;; esac\n`, { mode: 0o755 })
    const out = join(dir, 'out')
    writeFileSync(out, '')
    execFileSync('bash', ['-eo', 'pipefail', '-c', script], { cwd: dir, encoding: 'utf8', env: { PATH: `${bin}:${process.env.PATH}`, HOME: dir, GITHUB_SHA: head, GITHUB_OUTPUT: out, INPUT_ACKS: input } })
    return [...parseAcks(readFileSync(out, 'utf8').replace(/^acks=/, ''))].sort()
  }
  const since = ['viz-ingest/OLD_QUEUE', 'viz-ingest/queue:viz-flush', 'viz-ingest@v2']
  assert.deepEqual(acks([serving]), since)
  // Stopped half-way: viz-ingest and those before it serve this very commit, the rest the one before.
  assert.deepEqual(acks([head, serving]), since)
  assert.deepEqual(acks([head]), [])
  assert.deepEqual(acks([head], { input: 'viz-query@v3' }), ['viz-query@v3'])
  // A release that is no commit here, none, and an account that does not answer: this commit's own.
  for (const none of [acks(['local-1']), acks([]), acks([], { ok: false })]) assert.deepEqual(none, ['viz-ingest/queue:viz-flush'])
})

test('what is attached is asked for the Workers there are, and of viz\'s queues only; on a stage of the stage\'s', async () => {
  const asked = []
  const api = {
    crons: async (n) => (asked.push(n), n === 'viz-ingest' ? ['7 * * * *'] : []),
    queues: async () => [{ queue_name: 'viz-flush', queue_id: '1' }, { queue_name: 'viz-dep-flush', queue_id: '2' }, { queue_name: 'orders', queue_id: '3' }],
    consumers: async (id) => (asked.push(id), [{ script: id === '1' ? 'viz-ingest' : 'viz-dep-ingest' }, { type: 'http_pull' }]),
  }
  assert.deepEqual(await attachedNow(['viz-ingest', 'viz-query'], undefined, api), { 'viz-ingest': { crons: ['7 * * * *'], queues: ['viz-flush'] }, 'viz-query': { crons: [], queues: [] } })
  assert.deepEqual(asked, ['viz-ingest', 'viz-query', '1', '2'])
  asked.length = 0
  assert.deepEqual(await attachedNow(['viz-dep-ingest'], 'dep', api), { 'viz-dep-ingest': { crons: [], queues: ['viz-dep-flush'] } })
  assert.deepEqual(asked, ['viz-dep-ingest', '2'])
  asked.length = 0
  assert.deepEqual(await attachedNow([], 'dep', api), {})
  assert.deepEqual(asked, [])
})

test('a queue that is gone when its consumers are asked for, as in another stage\'s teardown, has none; any other refusal is an error', async () => {
  const real = globalThis.fetch
  const answer = (gone) => async (url) => {
    const path = new URL(url).pathname.replace(/^.*\/accounts\/[^/]+/, '')
    if (path.endsWith('/schedules')) return Response.json({ success: true, result: { schedules: [] } })
    if (path === '/queues') return Response.json({ success: true, result: [{ queue_name: 'viz-flush', queue_id: '1' }, { queue_name: 'viz-old-flush', queue_id: '2' }] })
    if (path === '/queues/2/consumers') return Response.json({ success: false, errors: [{ code: gone === 404 ? 11000 : 10000, message: 'no' }] }, { status: gone })
    return Response.json({ success: true, result: [{ script: 'viz-ingest' }] })
  }
  try {
    globalThis.fetch = answer(404)
    assert.deepEqual(await attachedNow(['viz-ingest'], undefined), { 'viz-ingest': { crons: [], queues: ['viz-flush'] } })
    globalThis.fetch = answer(403)
    await assert.rejects(attachedNow(['viz-ingest'], undefined), /403/)
  } finally {
    globalThis.fetch = real
  }
})

// ───────────────────────── plan and deploy ─────────────────────────

const INGEST = `viz-${STAGE}-ingest`
const GATEWAY = `viz-${STAGE}-gateway`
/** One release of two Workers, configured; `change` edits viz-ingest's config. */
function release(name, change = () => {}) {
  const dir = join(tmp, name)
  mkdirSync(dir, { recursive: true })
  mkdirSync(stageDir, { recursive: true })
  const ingest = { name: INGEST, vars: { VIZ_RELEASE: name, SOME_SETTING: 'on' }, r2_buckets: [{ binding: 'BUCKET', bucket_name: `viz-${STAGE}-lake` }], queues: { producers: [], consumers: [{ queue: `viz-${STAGE}-flush` }] }, triggers: { crons: ['7 * * * *'] } }
  change(ingest)
  const configs = { [INGEST]: ingest, [GATEWAY]: { name: GATEWAY, vars: { VIZ_RELEASE: name } } }
  const workers = Object.entries(configs).map(([worker, config]) => {
    const file = join(dir, `${worker}.jsonc`)
    writeFileSync(file, JSON.stringify(config))
    return { name: worker, canonical: worker.replace(`${STAGE}-`, ''), component: 'x', config: relative(REPO_ROOT, file), deploy: true, public: worker === GATEWAY, migrationTags: [], migrationTag: null, schemas: [], formats: [], floors: [], ...(worker === GATEWAY ? WITHOUT_APP.worker : {}) }
  })
  writeFileSync(join(stageDir, 'manifest.json'), JSON.stringify({ target: `stage-${STAGE}`, stage: STAGE, release: name, durableObjectsCodeUpdate: 'deferred 30s', order: [INGEST, GATEWAY], releaseFrom: INGEST, workers, ...WITHOUT_APP.manifest }))
}

test('plan and deploy: what is taken away is listed and refused before anything is uploaded, and goes out once somebody said that it is meant', async () => {
  release('a')
  const first = await captured(() => deploy({ stage: STAGE }))
  assert.equal(first.result?.exit, 0, `${first.error?.stack}\n${first.log}`)
  release('b', (c) => {
    delete c.r2_buckets
    delete c.triggers
    c.queues.consumers = []
    delete c.vars.SOME_SETTING
  })
  const LOST = ['BUCKET', 'SOME_SETTING', 'cron', 'queue:viz-flush']
  const plan = await captured(() => planOnly({ stage: STAGE }))
  assert.equal(plan.result?.exit, 3, plan.log)
  assert.deepEqual(plan.result.losses.map((l) => [l.worker, l.ack, l.acked]).sort(), LOST.map((x) => [INGEST, `viz-ingest/${x}`, false]))
  assert.match(plan.log, new RegExp(`- ${INGEST}: the version serving now is bound to BUCKET \\(r2 bucket viz-${STAGE}-lake\\), and this release is not\\. If that is meant, acknowledge it with VIZ_ACK_MIGRATIONS="viz-ingest/BUCKET" in front of the command`))

  const uploads = () => callsLike(readState(), 'versions upload').length
  const before = uploads()
  const refused = await captured(() => deploy({ stage: STAGE, ackText: 'viz-ingest/BUCKET viz-ingest/cron viz-ingest/queue:viz-flush' }))
  assert.equal(refused.result?.exit, 3, refused.log)
  assert.match(refused.log, /REFUSED before uploading or promoting anything:\n {2}- viz-losstest-ingest: the version serving now has the setting SOME_SETTING/)
  assert.match(refused.log, /TAKEN AWAY, as acknowledged \(viz-ingest\/BUCKET\)/)
  assert.equal(uploads(), before)

  const meant = LOST.map((x) => `viz-ingest/${x}`).join(' ')
  const agreed = await captured(() => deploy({ stage: STAGE, ackText: meant }))
  assert.equal(agreed.result?.exit, 0, `${agreed.error?.stack}\n${agreed.log}`)
  // The binding and the setting are gone with the version. Cron and consumer are still there, as wrangler leaves them, and are asked about again.
  assert.deepEqual((await captured(() => planOnly({ stage: STAGE }))).result.losses.map((l) => l.ack), ['viz-ingest/cron', 'viz-ingest/queue:viz-flush'])
})

test('during a gradual deployment, what either version has can be lost; a version Cloudflare does not show is said to be unknown', async () => {
  release('a')
  assert.equal((await captured(() => deploy({ stage: STAGE }))).result?.exit, 0)
  const s = readState()
  const w = s.workers[INGEST]
  w.versions.push({ ...structuredClone(w.versions.at(-1)), id: 'other', number: 9, bound: [{ type: 'queue', name: 'FLUSH_QUEUE', queue_name: `viz-${STAGE}-flush` }] })
  w.deployment = [{ version_id: w.versions[0].id, percentage: 90 }, { version_id: 'other', percentage: 10 }]
  writeState(s)
  release('b')
  assert.deepEqual((await captured(() => planOnly({ stage: STAGE }))).result.losses.map((l) => l.ack), ['viz-ingest/FLUSH_QUEUE'])
  w.versions = w.versions.filter((v) => v.id !== 'other')
  writeState(s)
  const unknown = await captured(() => planOnly({ stage: STAGE }))
  assert.deepEqual(unknown.result?.losses, [], `${unknown.error?.stack}`)
  assert.match(unknown.log, new RegExp(`${INGEST}: Cloudflare did not show the version that serves, so what this release takes from it is not known`))
})
