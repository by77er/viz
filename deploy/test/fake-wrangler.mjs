// A stand-in for wrangler, for test/secrets.test.mjs only. lib/wrangler.mjs runs it as a real
// child process (VIZ_WRANGLER_BIN points at a wrapper the test writes), so what the deploy puts on
// the command line, in the environment and on stdin is exactly what this process receives.
//
// State lives in the JSON file named by VIZ_FAKE_WRANGLER_STATE, shared with the test's fake
// Cloudflare API: Workers, their versions (vars, secrets), deployments, and a log of every call
// (argv, how many bytes came on stdin, whether any environment variable contained them).
// Models, as wrangler 4.164.0 and Cloudflare do (deploy/README.md cites both):
//   versions upload            a new version from the config and `--var K:V`; secrets inherited from the newest version
//   versions secret put K      a new version = the NEWEST version + K (value from stdin), its vars that version's; deploys nothing
//   versions deploy ID@100%    the deployment becomes ID; refused with 10220 when ID has served before
//                              (a rollback: "a secret has changed since this version was active") and
//                              its value of a secret differs from the serving version's. A version that
//                              lacks the secret is allowed, and so is a new one (a rotation's promotion):
//                              measured on Cloudflare, 2026-11-19, spike S9
//   deploy                     a new version (config vars and `--var K:V`; secrets inherited), deployed at once; creates the Worker
//   triggers deploy            the config's crons (none named: they stay as they are) and queue consumers (added, never removed);
//                              `deploy` does the same (read in wrangler 4.164.0's triggersDeploy)
//   deploy --dry-run           nothing
// Knobs in the state: `failOn` (an argv prefix that fails, echoing its stdin as a careless tool
// would), `inherit: "none"` (uploads inherit no secret), `afterUpload: "foreign"` (another
// version appears right after an upload), `racePut: true` (another run of the same release uploads
// after the deploy's checks and before the put is applied: review of D53, m-11), `ignoreVar: true`
// (`--var` is not applied), `readLag: n` (each version created answers 404 to its first n reads)
// and `secretLag: n` (a version made by a put is shown without the secret put for its first n
// reads): both seen on Cloudflare in 2 of 16 reads of a just-created version (S9). From the review
// of D69 (design/reviews/d69-deploy-safety.md): `uploadSecretLag: n` (an upload is shown without the
// secrets it inherited for its first n reads, as S9 saw a fresh version shown without a secret it
// carried) and `keep: n` (Cloudflare keeps only the n newest versions of a Worker, 100 in
// production, and never drops one serving now).
// Promotion (measured on Cloudflare, 2026-12-10: deploy/README.md, "Phase 2: a version not found
// yet"): `versions deploy` of a version still answering 404 (`readLag`) fails as wrangler did, with
// 100146, and that GET counts as one of its n reads; `deployErrors: { <worker>: [{ code, applied }] }`
// makes the next promotions (`versions deploy … --config`) of that Worker fail, one entry each, with
// that Cloudflare code (100146: "The requested Worker version could not be found"), the deployment
// changed first when `applied` (a deploy that took effect although wrangler reported a failure).
// Every version keeps its `--message` (the API's `workers/message`), and its config's `ratelimits` (D70).
// `restoreErrors: { <worker>: n }` makes the next n rollbacks (`versions deploy … --name`) of that Worker fail.
// A first deployment (seen on Cloudflare, S10 and 2026-12-24): `newWorkerErrors: { <worker>: [code, …] }` makes the next `wrangler
// deploy` commands of that Worker fail, one code each, after they made the Worker and deployed the version, as wrangler does
// when Cloudflare does not know the Worker yet (10007).
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs'

const statePath = process.env.VIZ_FAKE_WRANGLER_STATE
const args = process.argv.slice(2)
const state = JSON.parse(readFileSync(statePath, 'utf8'))
const chunks = []
for await (const c of process.stdin) chunks.push(c)
const stdin = Buffer.concat(chunks).toString('utf8')

state.calls.push({
  argv: args,
  stdinLength: stdin.length,
  envHasStdin: stdin.length > 0 && Object.values(process.env).some((v) => typeof v === 'string' && v.includes(stdin)),
  // What decides whether wrangler writes a debug log, and whether it redacts request bodies in it (lib/wrangler.mjs SECRET_RUN_ENV).
  logEnv: { WRANGLER_LOG: process.env.WRANGLER_LOG ?? null, WRANGLER_LOG_SANITIZE: process.env.WRANGLER_LOG_SANITIZE ?? null, WRANGLER_WRITE_LOGS: process.env.WRANGLER_WRITE_LOGS ?? null },
})
/** `keep: n`: drop the oldest versions beyond n, never one serving now. */
const prune = () => {
  if (!state.keep) return
  for (const w of Object.values(state.workers)) {
    const live = new Set((w.deployment ?? []).map((d) => d.version_id))
    while (w.versions.length > state.keep) {
      const i = w.versions.findIndex((v) => !live.has(v.id))
      if (i < 0) break
      w.versions.splice(i, 1)
    }
  }
}
const save = () => {
  prune()
  writeFileSync(statePath, JSON.stringify(state, null, 2))
}
const done = (text) => {
  save()
  process.stdout.write(text + '\n')
  process.exit(0)
}
const fail = (text) => {
  save()
  process.stderr.write(text + '\n')
  process.exit(1)
}
const opt = (k) => {
  const i = args.indexOf(`--${k}`)
  return i >= 0 ? args[i + 1] : undefined
}
const output = (entry) => {
  if (process.env.WRANGLER_OUTPUT_FILE_PATH) appendFileSync(process.env.WRANGLER_OUTPUT_FILE_PATH, JSON.stringify(entry) + '\n')
}
const readConfig = (path) => JSON.parse(readFileSync(path, 'utf8').replace(/^\s*\/\/.*$/gm, ''))
const newId = () => {
  state.counter = (state.counter ?? 0) + 1
  return `00000000-0000-4000-8000-${String(state.counter).padStart(12, '0')}`
}
const inherited = (w) => (state.inherit === 'none' ? {} : { ...(w.versions.at(-1)?.secrets ?? {}) })
/** How a new version is first seen by readers (S9's lag), when the state asks for it. */
const lagged = (v, put) => ({ ...v, ...(state.readLag ? { lag: state.readLag } : {}), ...(put && state.secretLag ? { secretLag: state.secretLag, lagSecret: put } : {}) })
/** Every `--var K:V` (wrangler splits at the first colon), unless the state says to ignore them. */
const cliVars = () => {
  const out = {}
  if (state.ignoreVar) return out
  args.forEach((a, i) => {
    if (a !== '--var') return
    const [k, ...v] = String(args[i + 1]).split(':')
    out[k] = v.join(':')
  })
  return out
}

/** What a config binds, as Cloudflare lists it with a version (vars, secrets and rate limits are kept apart). */
const boundBy = (cfg) => [
  ...(cfg.kv_namespaces ?? []).map((b) => ({ type: 'kv_namespace', name: b.binding, namespace_id: b.id })),
  ...(cfg.r2_buckets ?? []).map((b) => ({ type: 'r2_bucket', name: b.binding, bucket_name: b.bucket_name })),
  ...(cfg.queues?.producers ?? []).map((b) => ({ type: 'queue', name: b.binding, queue_name: b.queue })),
  ...(cfg.services ?? []).map((b) => ({ type: 'service', name: b.binding, service: b.service, ...(b.entrypoint ? { entrypoint: b.entrypoint } : {}) })),
  ...(cfg.durable_objects?.bindings ?? []).map((b) => ({ type: 'durable_object_namespace', name: b.name, class_name: b.class_name })),
]
const applyTriggers = (cfg) => {
  if (cfg.triggers?.crons) state.workers[cfg.name].crons = cfg.triggers.crons
  for (const c of cfg.queues?.consumers ?? []) {
    const who = ((state.queues ??= {})[c.queue] ??= [])
    if (!who.includes(cfg.name)) who.push(cfg.name)
  }
}

const line = args.join(' ')
if (state.failOn && line.startsWith(state.failOn)) {
  state.rejectedStdin = stdin
  fail(`✘ [ERROR] fake wrangler refuses "${state.failOn}" (it was given: ${stdin})`)
}

if (line.startsWith('versions deploy') && opt('name') && state.restoreErrors?.[opt('name')] > 0) {
  state.restoreErrors[opt('name')]--
  fail('✘ [ERROR] A request to the Cloudflare API failed. fake: Service unavailable [code: 10013]')
}
const [a, b, c] = args
if (a === 'versions' && b === 'upload') {
  const cfg = readConfig(opt('config'))
  const w = state.workers[cfg.name]
  if (!w) fail(`This Worker does not exist on your account. [code: 10007]`)
  const v = lagged({ id: newId(), number: (w.versions.at(-1)?.number ?? 0) + 1, tag: opt('tag') ?? null, message: opt('message') ?? null, vars: { ...(cfg.vars ?? {}), ...cliVars() }, secrets: inherited(w), bound: boundBy(cfg), ...(cfg.ratelimits ? { ratelimits: cfg.ratelimits } : {}) })
  // `uploadSecretLag`: the upload is shown without the first secret it inherited for its first n reads.
  if (state.uploadSecretLag && Object.keys(v.secrets).length) Object.assign(v, { secretLag: state.uploadSecretLag, lagSecret: Object.keys(v.secrets)[0] })
  w.versions.push(v)
  if (state.afterUpload === 'foreign') w.versions.push({ id: newId(), number: v.number + 1, tag: 'someone-else', vars: { VIZ_RELEASE: 'someone-else' }, secrets: { ...v.secrets } })
  output({ type: 'version-upload', version_id: v.id })
  done(`Worker Version ID: ${v.id}`)
} else if (a === 'versions' && b === 'secret' && c === 'put') {
  const key = args[3]
  const w = state.workers[opt('name')]
  if (!w || w.versions.length === 0) fail('There are currently no uploaded versions of this Worker. Please upload a version before modifying a secret.')
  if (stdin.length === 0) fail('fake wrangler: an empty secret')
  if (state.racePut) {
    // Another run of the same release: same code and VIZ_RELEASE, its own VIZ_DEPLOY_RUN, uploaded
    // after this run's checks; the PATCH below applies to it, as Cloudflare's "latest" would.
    const last = w.versions.at(-1)
    w.versions.push({ ...structuredClone(last), id: newId(), number: last.number + 1, vars: { ...last.vars, VIZ_DEPLOY_RUN: 'another-run-of-the-same-release' } })
  }
  const latest = w.versions.at(-1)
  const { lag: _l, secretLag: _s, lagSecret: _k, ...base } = structuredClone(latest)
  const v = lagged({ ...base, id: newId(), number: latest.number + 1, tag: opt('tag') ?? latest.tag, message: opt('message') ?? null, secrets: { ...latest.secrets, [key]: stdin.replace(/\s+$/, '') } }, key)
  w.versions.push(v)
  done(`🌀 Creating the secret for the Worker "${opt('name')}"\n✨ Success! Created version ${v.id} with secret ${key}.\n➡️  To deploy this version with secret ${key} to production traffic use the command "wrangler versions deploy".`)
} else if (a === 'versions' && b === 'deploy') {
  const [id, pct] = c.split('@')
  const name = opt('name') ?? readConfig(opt('config')).name
  const w = state.workers[name]
  if (!w?.versions.some((v) => v.id === id)) fail(`fake wrangler: ${name} has no version ${id}`)
  const target = w.versions.find((v) => v.id === id)
  const cfError = (code) => fail(`✘ [ERROR] A request to the Cloudflare API (/accounts/x/workers/scripts/${name}/versions/${id}) failed.\n  ${code === 100146 ? 'The requested Worker version could not be found, please check the ID being passed and try again.' : 'fake wrangler: another Cloudflare error.'} [code: ${code}]`)
  if (target.lag > 0) {
    target.lag--
    cfError(100146)
  }
  const planned = opt('config') ? state.deployErrors?.[name]?.shift() : undefined
  if (planned) {
    if (planned.applied) {
      w.active = [...new Set([...(w.active ?? []), ...w.deployment.map((d) => d.version_id), id])]
      w.deployment = [{ version_id: id, percentage: Number.parseFloat(pct) }]
    }
    cfError(planned.code)
  }
  const now = w.versions.find((v) => v.id === w.deployment[0]?.version_id)
  const wasActive = (w.active ?? []).includes(id)
  const changed = wasActive ? Object.keys(target.secrets).filter((k) => now && k in now.secrets && now.secrets[k] !== target.secrets[k]) : []
  if (changed.length) fail(`✘ [ERROR] A request to the Cloudflare API (/accounts/x/workers/scripts/${name}/deployments) failed.\n  A secret has changed since this version was active. If you are sure this is ok, add a ?force=true query parameter to allow the rollback. The following secrets have changed: ${changed.join(', ')} [code: 10220]`)
  w.active = [...new Set([...(w.active ?? []), ...w.deployment.map((d) => d.version_id), id])]
  w.deployment = [{ version_id: id, percentage: Number.parseFloat(pct) }]
  done(`Deployed ${name} version ${id} at ${pct}`)
} else if (a === 'triggers' && b === 'deploy') {
  const cfg = readConfig(opt('config'))
  if (state.workers[cfg.name]) applyTriggers(cfg)
  done('Deployed triggers')
} else if (a === 'deploy' && args.includes('--dry-run')) {
  done('--dry-run: exiting now.')
} else if (a === 'deploy') {
  const cfg = readConfig(opt('config'))
  const w = (state.workers[cfg.name] ??= { migrationTag: null, versions: [], deployment: [] })
  const v = lagged({ id: newId(), number: (w.versions.at(-1)?.number ?? 0) + 1, tag: opt('tag') ?? null, message: opt('message') ?? null, vars: { ...(cfg.vars ?? {}), ...cliVars() }, secrets: inherited(w), bound: boundBy(cfg), ...(cfg.ratelimits ? { ratelimits: cfg.ratelimits } : {}) })
  w.versions.push(v)
  w.active = [...new Set([...(w.active ?? []), ...w.deployment.map((d) => d.version_id), v.id])]
  w.deployment = [{ version_id: v.id, percentage: 100 }]
  w.migrationTag = cfg.migrations?.at(-1)?.tag ?? w.migrationTag
  const code = state.newWorkerErrors?.[cfg.name]?.shift()
  if (code) fail(`✘ [ERROR] A request to the Cloudflare API (/accounts/x/workers/workers/${cfg.name}) failed.\n  ${code === 10007 ? 'This Worker does not exist on your account.' : 'fake wrangler: another Cloudflare error.'} [code: ${code}]`)
  applyTriggers(cfg)
  output({ type: 'deploy', version_id: v.id })
  done(`Current Version ID: ${v.id}`)
} else fail(`fake wrangler: unknown command ${line}`)
