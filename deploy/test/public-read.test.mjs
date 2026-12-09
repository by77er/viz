// node --test deploy/test/: public read mode (D93) and a stage's own hostname (D94) in
// configure.mjs, release.mjs, resources.mjs and lib/domains.mjs, without the network.
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test } from 'node:test'
import { PUBLIC_READ, configure, generateWorker, loadPlan, publicOrigin, publicReadOf, readOAuthGates, stageHostOf } from '../configure.mjs'
import { GENERATED_DIR, REPO_ROOT, readJsonc } from '../lib/common.mjs'
import { customDomainProblems, domainsNow } from '../lib/domains.mjs'
import { readSchemas } from '../lib/schemas.mjs'
import { publicReadProblems } from '../release.mjs'
import { wantedRateLimits } from '../resources.mjs'

const { plan } = loadPlan()
const worker = (name) => plan.workers.find((w) => w.name === name)
const ids = { 'viz-config': 'a'.repeat(32), 'viz-pub-config': 'b'.repeat(32), 'viz-demo-config': 'c'.repeat(32) }
const gates = readOAuthGates(plan)
const EXPIRES = '2026-12-16T00:00:00Z'
const PUBLIC = publicReadOf({ tenant: 'demo', perMinute: 300, perIp: 60, total: 40000 }, 'pub', EXPIRES)
const budgetSchema = readSchemas([{ worker: 'viz-gateway', class: PUBLIC_READ.class, ...PUBLIC_READ.schema }])
const gen = (name, stage, opts = {}, p = plan) => {
  const w = p.workers.find((x) => x.name === name)
  const componentDir = join(REPO_ROOT, w.component)
  return generateWorker({
    worker: w, cfg: readJsonc(join(componentDir, 'wrangler.jsonc')), componentDir, plan: p, stage, release: 'r1', ids, outDir: join(GENERATED_DIR, stage ? `stage-${stage}` : 'production'),
    gate: gates.get(name) ?? null, ratelimitIds: { 'viz-pub-gateway/PUBLIC_RATE': '7400' }, publicUrl: stage ? 'https://viz-pub-gateway.example-sub.workers.dev' : undefined,
    ...(w.app !== undefined ? { app: { withoutApp: true } } : {}), ...opts,
  })
}
process.env.VIZ_WORKERS_SUBDOMAIN = 'example-sub'

test('D93: --public-read is refused for production, without --expires, and with a bad tenant or limits', () => {
  assert.equal(publicReadOf({}, 'pub', EXPIRES), null)
  assert.throws(() => publicReadOf({ tenant: 'demo' }, undefined, null), /stage only/)
  assert.throws(() => publicReadOf({ tenant: 'demo' }, 'pub', null), /needs --expires/)
  assert.throws(() => publicReadOf({ tenant: 'de mo' }, 'pub', EXPIRES), /not a tenant id/)
  assert.throws(() => publicReadOf({ tenant: 'demo', perMinute: 0 }, 'pub', EXPIRES), /public-per-minute/)
  assert.throws(() => publicReadOf({ tenant: 'demo', perMinute: PUBLIC_READ.maxPerMinute + 1 }, 'pub', EXPIRES), /public-per-minute/)
  assert.throws(() => publicReadOf({ tenant: 'demo', perIp: '1.5' }, 'pub', EXPIRES), /public-per-ip/)
  assert.throws(() => publicReadOf({ tenant: 'demo', total: 0 }, 'pub', EXPIRES), /public-total/)
  assert.throws(() => publicReadOf({ tenant: 'demo', total: PUBLIC_READ.maxTotal + 1 }, 'pub', EXPIRES), /public-total/)
  assert.deepEqual(publicReadOf({ tenant: 'demo', perMinute: '300', perIp: '60', total: '40000' }, 'pub', EXPIRES), { tenant: 'demo', expiresAt: '2026-12-16T00:00:00.000Z', perMinute: 300, perIp: 60, total: 40000 })
  assert.equal(publicReadOf({ tenant: 'demo' }, 'pub', EXPIRES).total, 50000, 'a lifetime total is always set')
  // Through configure() as the command line calls it.
  assert.throws(() => configure({ release: 'r1', idsOptional: true, quiet: true, publicRead: { tenant: 'demo' } }), /stage only/)
  assert.throws(() => configure({ stage: 'pub', release: 'r1', idsOptional: true, quiet: true, publicRead: { tenant: 'demo' } }), /needs --expires/)
})

test('D93: a stage with --public-read: the gateway, and only it, gets the var, the budget object with its migration and schema, and the per-client limit', () => {
  const m = configure({ stage: 'pub', release: 'r1', idsOptional: true, quiet: true, expires: EXPIRES, publicRead: { tenant: 'demo', perMinute: 300, perIp: 60, total: 40000 } })
  assert.deepEqual(m.publicRead, { tenant: 'demo', expiresAt: '2026-12-16T00:00:00.000Z', perMinute: 300, perIp: 60, total: 40000, ratelimitId: null })
  const gw = m.workers.find((w) => w.canonical === 'viz-gateway')
  assert.deepEqual(gw.doClasses, ['PublicBudget'])
  assert.equal(gw.migrationTag, 'public-read-v1')
  assert.ok(gw.schemas.some((s) => s.component === 'gateway.PublicBudget'))
  const cfg = readJsonc(join(REPO_ROOT, gw.config))
  assert.deepEqual(JSON.parse(cfg.vars.VIZ_PUBLIC_READ), { tenant: 'demo', expiresAt: '2026-12-16T00:00:00.000Z', perMinute: 300, total: 40000 })
  assert.ok(cfg.durable_objects.bindings.some((b) => b.name === 'PUBLIC_BUDGET' && b.class_name === 'PublicBudget' && !b.script_name))
  assert.deepEqual(cfg.ratelimits, [{ name: 'PUBLIC_RATE', namespace_id: '0', simple: { limit: 60, period: 60 } }])
  for (const w of m.workers.filter((x) => x.canonical !== 'viz-gateway' && x.config)) {
    const c = readJsonc(join(REPO_ROOT, w.config))
    assert.equal(c.vars?.VIZ_PUBLIC_READ, undefined, w.name)
    assert.equal(w.publicRead, null, w.name)
  }
  assert.deepEqual(publicReadProblems(m, (w) => readJsonc(join(REPO_ROOT, w.config))), [])
  // Without the flag, the same stage has none of it.
  const off = configure({ stage: 'pub', release: 'r1', idsOptional: true, quiet: true, expires: EXPIRES })
  const gwOff = off.workers.find((w) => w.canonical === 'viz-gateway')
  assert.equal(off.publicRead, null)
  assert.deepEqual(gwOff.doClasses, [])
  const cfgOff = readJsonc(join(REPO_ROOT, gwOff.config))
  assert.equal(cfgOff.vars.VIZ_PUBLIC_READ, undefined)
  assert.equal(cfgOff.ratelimits, undefined)
})

test('D93: the per-client limit needs the id resources.mjs allocated; production and a component or VIZ_STAGE_VARS setting the var are refused', () => {
  const g = gen('viz-gateway', 'pub', { publicRead: PUBLIC, schemas: budgetSchema })
  assert.equal(g.config.ratelimits[0].namespace_id, '7400')
  assert.throws(() => gen('viz-gateway', 'pub', { publicRead: PUBLIC, schemas: budgetSchema, ratelimitIds: {} }), /run deploy\/resources\.mjs ensure --stage pub/)
  assert.throws(() => gen('viz-gateway', 'pub', { publicRead: PUBLIC, schemas: budgetSchema, ratelimitIds: { 'viz-pub-gateway/PUBLIC_RATE': '12' } }), /no usable Rate Limiting namespace id/)
  assert.throws(() => gen('viz-gateway', 'pub', { publicRead: PUBLIC, schemas: [] }), /no schema for PublicBudget/)
  assert.throws(() => gen('viz-gateway', undefined, { publicRead: PUBLIC, schemas: budgetSchema }), /stage only/)
  assert.throws(() => gen('viz-gateway', 'pub', { extraVars: { VIZ_PUBLIC_READ: '{}' } }), /set by deploy\/configure\.mjs only/)
  assert.throws(() => gen('viz-query', 'pub', { extraVars: { VIZ_PUBLIC_READ: '{}' } }), /set by deploy\/configure\.mjs only/)
  const w = worker('viz-gateway')
  const cfg = { ...readJsonc(join(REPO_ROOT, w.component, 'wrangler.jsonc')), vars: { VIZ_PUBLIC_READ: '{}' } }
  assert.throws(() => generateWorker({ worker: w, cfg, componentDir: join(REPO_ROOT, w.component), plan, release: 'r1', ids, outDir: join(GENERATED_DIR, 'production'), app: { withoutApp: true } }), /set by deploy\/configure\.mjs only/)
})

test('D93: release.mjs refuses public read mode in production, and on a stage Worker whose manifest does not say so', () => {
  const cfgs = { on: { vars: { VIZ_PUBLIC_READ: '{}' } }, budget: { durable_objects: { bindings: [{ name: 'X', class_name: 'PublicBudget' }] } }, rate: { ratelimits: [{ name: 'PUBLIC_RATE' }] }, plain: { vars: {} } }
  const man = (stage, publicRead, cfg, pub = true) => ({ stage, publicRead, workers: [{ name: 'gw', public: pub, publicRead, config: cfg }] })
  const of = (w) => cfgs[w.config]
  for (const c of ['on', 'budget', 'rate']) {
    assert.match(publicReadProblems(man(null, null, c), of)[0], /production never answers a request without a key/, c)
    assert.match(publicReadProblems(man('pub', null, c), of)[0], /does not say so/, c)
  }
  assert.match(publicReadProblems(man(null, { tenant: 'demo' }, 'plain'), of)[0], /production manifest with publicRead/)
  assert.match(publicReadProblems(man('pub', { tenant: 'demo' }, 'on', false), of)[0], /does not say so/)
  assert.deepEqual(publicReadProblems(man('pub', { tenant: 'demo' }, 'on'), of), [])
  assert.deepEqual(publicReadProblems(man(null, null, 'plain'), of), [])
})

test('D93: resources.mjs allocates PUBLIC_RATE for a stage\'s gateway when asked (ensure --public-read); production never', () => {
  assert.ok(wantedRateLimits('pub', plan, { publicRead: true }).some((r) => r.key === 'viz-pub-gateway/PUBLIC_RATE'))
  assert.ok(!wantedRateLimits('pub', plan).some((r) => r.name === 'PUBLIC_RATE'))
  assert.ok(!wantedRateLimits(undefined, plan, { publicRead: true }).some((r) => r.name === 'PUBLIC_RATE'))
})

test('D94: the demo stage, and no other target, holds exactly the hostname workers.json names for it', () => {
  const names = Object.keys(plan.stage_hostnames).filter((k) => !k.startsWith('$'))
  assert.deepEqual(names, ['demo'])
  const host = plan.stage_hostnames.demo
  assert.ok(['demo.viz.bitcru.sh', 'viz-demo.bitcru.sh'].includes(host), 'one of the two hostnames the owner allowed')
  assert.equal(stageHostOf(plan, 'demo'), host)
  assert.equal(stageHostOf(plan, 'pub'), null)
  assert.equal(stageHostOf(plan, undefined), null)
  assert.equal(publicOrigin(plan, 'demo', 'example-sub'), `https://${host}`)
  assert.equal(publicOrigin(plan, 'pub', 'example-sub'), 'https://viz-pub-gateway.example-sub.workers.dev')
  const demo = gen('viz-gateway', 'demo', { publicUrl: `https://${host}` })
  assert.deepEqual(demo.config.routes, [{ pattern: host, custom_domain: true }])
  assert.equal(demo.config.workers_dev, true)
  assert.equal(demo.config.vars.PUBLIC_URL, `https://${host}`)
  assert.equal(demo.summary.stageHostname, host)
  assert.equal(gen('viz-gateway', 'pub').config.routes, undefined)
  assert.equal(gen('viz-query', 'demo', { publicUrl: `https://${host}` }).config.routes, undefined)
  // Production's own hostnames are never a stage's; a wildcard is not a hostname.
  assert.throws(() => stageHostOf({ ...plan, stage_hostnames: { demo: 'viz.bitcru.sh' } }, 'demo'), /production's/)
  assert.throws(() => stageHostOf({ ...plan, stage_hostnames: { demo: '*.bitcru.sh' } }, 'demo'), /not a hostname/)
  // The whole stage: PUBLIC_URL of control and mcp is the hostname too (one issuer, one resource origin).
  const m = configure({ stage: 'demo', release: 'r1', idsOptional: true, quiet: true })
  assert.equal(m.stageHostname, host)
  for (const w of m.workers.filter((x) => x.config)) {
    const c = readJsonc(join(REPO_ROOT, w.config))
    if (c.vars?.PUBLIC_URL !== undefined) assert.equal(c.vars.PUBLIC_URL, `https://${host}`, w.name)
  }
})

test('D94: lib/domains.mjs allows a stage its own hostname on its gateway only, and still refuses a takeover', async () => {
  const host = 'demo.viz.bitcru.sh'
  const route = { routes: [{ pattern: host, custom_domain: true }] }
  const man = { stage: 'demo', stageHostname: host, workers: [{ name: 'viz-demo-gateway', public: true, config: 'gw' }, { name: 'viz-demo-query', public: false, config: 'q' }] }
  const of = (cfgs) => (w) => cfgs[w.config]
  assert.deepEqual(customDomainProblems(man, of({ gw: route, q: {} }), []), [])
  assert.deepEqual(customDomainProblems(man, of({ gw: route, q: {} }), null), [])
  assert.match(customDomainProblems(man, of({ gw: route, q: route }), [])[0], /viz-demo-query: a stage's generated config has routes/)
  assert.match(customDomainProblems(man, of({ gw: { routes: [{ pattern: 'other.bitcru.sh', custom_domain: true }] }, q: {} }), [])[0], /a stage's generated config has routes/)
  assert.match(customDomainProblems(man, of({ gw: { routes: [route.routes[0], { pattern: 'x.bitcru.sh', custom_domain: true }] }, q: {} }), [])[0], /a stage's generated config has routes/)
  assert.match(customDomainProblems(man, of({ gw: { routes: [{ pattern: `${host}/*`, zone_name: 'bitcru.sh' }] }, q: {} }), [])[0], /a stage's generated config has routes/)
  assert.match(customDomainProblems(man, of({ gw: route, q: {} }), [{ hostname: host, service: 'someone-else' }])[0], /custom domain of someone-else/)
  // A stage without a hostname of its own: as before, none.
  const plain = { stage: 'pub', stageHostname: null, workers: [{ name: 'viz-pub-gateway', public: true, config: 'gw' }] }
  assert.match(customDomainProblems(plain, of({ gw: route }), null)[0], /served on workers\.dev only/)
  // The account's custom domains are read for a stage with a hostname, and only then.
  assert.deepEqual(await domainsNow(man, async () => ['read']), ['read'])
  assert.equal(await domainsNow(plain, async () => ['read']), null)
})

test('D93: the ceilings configure.mjs checks are the gateway\'s own', async () => {
  const { readFileSync } = await import('node:fs')
  const src = readFileSync(join(REPO_ROOT, PUBLIC_READ.schema.module), 'utf8')
  const num = (name) => Number(new RegExp(`export const ${name} = ([0-9_]+)`).exec(src)[1].replaceAll('_', ''))
  assert.equal(PUBLIC_READ.maxPerMinute, num('MAX_PER_MINUTE'))
  assert.equal(PUBLIC_READ.maxTotal, num('MAX_TOTAL'))
})
