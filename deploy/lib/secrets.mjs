// Worker secrets the deploy generates itself (design/DECISIONS.md D53; deploy/README.md, "Worker
// secrets the deploy generates"). Today one: viz-control's OAUTH_CLIENT_KEY.
//
// - Made here with a CSPRNG only when the version a release would promote does not already carry
//   it. Every upload inherits the secrets of the version before it, so once made it stays across
//   deploys; it is replaced only when a deploy is told to (VIZ_ROTATE_SECRETS / --rotate-secret).
// - Handed to wrangler on stdin (`wrangler versions secret put`), as bootstrap.mjs hands over
//   VIZ_BOOTSTRAP: never on a command line, in the environment, in a log or in a file. Only
//   names are listed, compared or recorded; wrangler's output is scrubbed before it is shown.
// - Where in a release: `versions secret put` makes a new version from the NEWEST version plus
//   the secret, and deploys nothing. Right after phase 1 uploads the Worker, the newest version
//   is this release's upload (checked), so the keyed version is this release's code and config,
//   serving nothing until phase 2 promotes it instead of the upload. A Worker that goes out with
//   `wrangler deploy` in phase 2 (new, or applying a Durable Object migration) gets the same on
//   the version it just deployed, then `versions deploy` of the keyed one, before the next
//   Worker is promoted.
// - Fail closed: if the Worker has the secret now (a version serving now, or a version uploaded
//   after the one serving, as a rollback leaves behind) but the version this release would promote
//   does not carry it (read again, within the budget below, until it shows), nothing is generated:
//   a new value would invalidate every registered OAuth client. For an upload (phase 1) that is
//   also before anything is promoted (exit 3). For a Worker that goes out with `wrangler deploy` in
//   phase 2 (new, or applying a migration), the version checked is already serving and the Workers
//   before it are promoted: the same refusals then fail the release in phase 2 (exit 1), and the
//   messages say what serves (review of D69, m-5).
// - Rollbacks (measured on Cloudflare, 2026-11-19, spike S9): a secret belongs to each version, so
//   a rollback to a version without the key serves without it until the next deploy, and Cloudflare
//   refuses (10220) a rollback to a version whose value differs. `release.mjs rollback` refuses both
//   up front, before any Worker is moved (`secretRollbackProblems`).
// - D70's gate, as defence in depth (review of D70, M-2): the key is what turns OAuth on (without it
//   registration answers 503 and no code or token is issued), so it is not put (created or rotated) on
//   a viz-control whose generated config lacks any of the Rate Limiting bindings configure.mjs recorded
//   as required, with their period, a positive limit and an allocated namespace id; a stage only when
//   its manifest says it was configured --oauth-without-rate-limits (`keyGateProblems`). A key that is
//   already there is kept either way (nothing is put).
import { randomBytes } from 'node:crypto'

export const GENERATED_SECRETS = [
  {
    worker: 'viz-control',
    name: 'OAUTH_CLIENT_KEY',
    bytes: 32,
    why: 'signs the OAuth client registrations of MCP clients (HMAC-SHA-256; control/src/oauth.ts, D44). Without it /oauth/register answers 503; replacing it invalidates every registered client',
    // Not put on a version without D70's rate limits (keyGateProblems).
    gate: 'oauth',
  },
]

export const ROTATE_ENV = 'VIZ_ROTATE_SECRETS'

/**
 * The var every version a run uploads carries (`wrangler versions upload --var`), a value unique to
 * that run (review of D53, m-11). `versions secret put` builds the keyed version from whatever
 * version is newest when Cloudflare applies it, with that version's vars: the keyed version's
 * VIZ_DEPLOY_RUN says whose upload the key went on.
 */
export const RUN_VAR = 'VIZ_DEPLOY_RUN'

/** A refusal: nothing was promoted, and nothing will be until a person decides (exit 3). */
export class SecretRefused extends Error {}

/** `bytes` random bytes from the CSPRNG, base64url (32 bytes: 43 characters). */
export function generateSecretValue(bytes) {
  if (!Number.isInteger(bytes) || bytes < 32) throw new Error(`a generated secret needs at least 32 random bytes, not ${bytes}`)
  return randomBytes(bytes).toString('base64url')
}

/** Names of the secrets a version carries, from the version API's bindings. Never a value. */
export function secretNamesOf(version) {
  const bindings = version?.resources?.bindings ?? version?.bindings ?? []
  return bindings.filter((b) => b && (b.type === 'secret_text' || b.type === 'secret_key')).map((b) => b.name)
}

const plainVar = (version, name) => (version?.resources?.bindings ?? version?.bindings ?? []).find((b) => b?.type === 'plain_text' && b.name === name)?.text ?? null

const annotation = (v, key) => v?.annotations?.[key] ?? v?.metadata?.annotations?.[key] ?? null
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/**
 * How long a read of a version just created is retried while Cloudflare does not show it yet
 * (measured on Cloudflare, S9: 2 of 16 such reads failed, a 404 and a version without the secret
 * just put, both on a Worker about a minute old; later reads saw it after 193-368 ms). Backoff from
 * 250 ms, doubling, for at most this long in all. VIZ_FRESH_READ_MS sets it (the tests shorten it).
 */
export const FRESH_READ_MS = 10_000
/** VIZ_FRESH_READ_MS in ms; unset or empty (an unset CI variable) is the default, never 0 (review of D69, m-7). */
export const freshBudget = () => {
  const raw = process.env.VIZ_FRESH_READ_MS
  if (raw === undefined || raw.trim() === '') return FRESH_READ_MS
  const n = Number(raw)
  return Number.isFinite(n) && n >= 0 ? n : FRESH_READ_MS
}

/**
 * Calls `attempt(n)` until `ready(result)`, with backoff from 250 ms, doubling, until `deadline`
 * (epoch ms; by default the budget above from the first call); returns the last result. The budget
 * is wall-clock time (each attempt is itself bounded: lib/cf.mjs's timeout and retries, or one
 * wrangler run), not the sum of the sleeps. `onWait(result, ms, n)` is called before each sleep, to
 * log it. An attempt that throws ends it: only what `ready` turns down is tried again.
 */
export async function untilFresh(attempt, ready, { deadline = Date.now() + freshBudget(), onWait = () => {} } = {}) {
  let delay = 250
  for (let n = 1; ; n++) {
    const result = await attempt(n)
    const left = deadline - Date.now()
    if (ready(result) || left <= 0) return result
    const wait = Math.min(delay, left)
    onWait(result, wait, n)
    await sleep(wait)
    delay *= 2
  }
}

/**
 * Reads `id` of `worker` until `ready(info)`, retrying within the budget; returns the last answer.
 * `opts` as untilFresh's: a deadline shared with what follows the read (release.mjs promoteVersion).
 */
export function readFresh(api, worker, id, ready = (info) => Boolean(info), opts) {
  return untilFresh(() => api.versionInfo(worker, id), ready, opts)
}

/** Replaces every occurrence of `value` in `text`. */
export const scrub = (text, value) => (value ? String(text ?? '').split(value).join('[redacted]') : String(text ?? ''))

/** The generated secrets of a manifest's Workers, with the Worker's deployed (staged) name. */
export function secretsOfManifest(manifest) {
  const out = []
  for (const name of manifest.order) {
    const w = manifest.workers.find((x) => x.name === name)
    for (const s of GENERATED_SECRETS) if (s.worker === (w?.canonical ?? name)) out.push({ ...s, worker: name, canonical: s.worker })
  }
  return out
}

/**
 * D70's gate on the key (review of D70, M-2), for each generated secret with `gate: "oauth"`: what is
 * wrong with the generated config of the Worker it would go on. `configOf(manifestWorker)` reads that
 * Worker's generated config. Pure given it. A Worker the manifest records no gate for (`oauth`, which
 * configure.mjs writes) is refused too: which bindings it needs is unknown. A stage passes without
 * the bindings only when its manifest and its Worker both say --oauth-without-rate-limits; production
 * never does.
 */
export function keyGateProblems(manifest, configOf) {
  const out = []
  for (const spec of secretsOfManifest(manifest)) {
    if (spec.gate !== 'oauth') continue
    const w = manifest.workers.find((x) => x.name === spec.worker)
    const why = `${spec.name} turns OAuth on (without it /oauth/register answers 503 and nothing is issued), and OAuth is served only behind D70's rate limits (review of D70, M-2)`
    if (manifest.stage && manifest.oauthWithoutRateLimits === true && w?.oauth?.withoutRateLimits === true) continue
    const required = w?.oauth?.required
    if (!Array.isArray(required) || required.length === 0) {
      out.push({ worker: spec.worker, name: spec.name, problem: `${spec.worker}: the manifest does not say which rate-limit bindings it needs (no "oauth" record from configure.mjs), so ${spec.name} is not put on it: ${why}` })
      continue
    }
    const list = configOf(w)?.ratelimits ?? []
    const good = (r) => Number.isInteger(r?.simple?.limit) && r.simple.limit > 0 && r.simple.period === w.oauth.period && /^[1-9]\d*$/.test(String(r.namespace_id ?? ''))
    const missing = required.filter((n) => !list.some((r) => r?.name === n && good(r)))
    const ids = list.filter(good).map((r) => String(r.namespace_id))
    const shared = ids.filter((id, i) => ids.indexOf(id) !== i)
    if (missing.length || shared.length) {
      out.push({
        worker: spec.worker,
        name: spec.name,
        problem: `${spec.worker}: its generated config ${missing.length ? `lacks the rate-limit binding${missing.length > 1 ? 's' : ''} ${missing.join(', ')} (each with period ${w.oauth.period}, a positive limit and an allocated namespace_id)` : ''}${missing.length && shared.length ? ', and ' : ''}${shared.length ? `binds namespace_id ${[...new Set(shared)].join(', ')} twice` : ''}, so ${spec.name} is not put on it: ${why}. Configure with deploy/configure.mjs after deploy/resources.mjs ensure${manifest.stage ? ', or a stage with --oauth-without-rate-limits' : ''}`,
      })
    }
  }
  return out
}

/** Secret names asked to be replaced: "OAUTH_CLIENT_KEY", space or comma separated. */
export function parseRotate(text) {
  return new Set(String(text ?? '').split(/[\s,;]+/).filter(Boolean))
}

/** A name asked to be rotated that this release does not generate is refused, not ignored. */
export function rotateProblems(rotate, specs) {
  return [...rotate].filter((n) => !specs.some((s) => s.name === n)).map((n) => `${ROTATE_ENV} names ${n}, which is not a secret this deploy generates (${specs.map((s) => s.name).join(', ') || 'none in this release'}): nothing was changed`)
}

/**
 * What the account holds now, by name only: for each generated secret, whether a version serving
 * now or a version newer than every serving one carries it. Read before phase 1. `api`: {
 * versionInfo, listVersions } (lib/cf.mjs).
 *
 * The newer versions are what a rollback leaves behind: after a rollback across the release that
 * created the key, the serving version may not have it while the release that made it is still
 * among the versions (review of D53, m-9). An upload that then does not inherit it is refused
 * instead of silently given a new key. Normally no version is newer than the serving one (one API
 * call to list); after a rollback, one call per newer version, at most the 100 Cloudflare keeps.
 * The Worker's secret list is not read: measured on Cloudflare (S9), it names the newest version's
 * secrets, which the scan of newer versions already covers, and it says nothing of what serves.
 * A serving version that cannot be read stops the release (unknown, never taken as "not set"); one
 * whose number is unknown makes every other version count as newer.
 */
export async function secretsNow(specs, live, api) {
  const out = []
  for (const spec of specs) {
    const now = live[spec.worker]
    if (!now?.exists) {
      out.push({ ...spec, exists: false, known: false, seenIn: [] })
      continue
    }
    const seenIn = []
    const servingIds = new Set((now.versions ?? []).map((v) => v.version_id))
    let newestServing = -Infinity
    for (const v of now.versions ?? []) {
      const info = await api.versionInfo(spec.worker, v.version_id)
      if (!info) throw new Error(`${spec.worker}: serving version ${v.version_id} could not be read, so whether ${spec.name} is set is unknown; nothing was changed`)
      if (secretNamesOf(info).includes(spec.name)) seenIn.push(`serving version ${v.version_id}`)
      if (Number.isFinite(info.number)) newestServing = Math.max(newestServing, info.number)
    }
    for (const v of await api.listVersions(spec.worker)) {
      if (servingIds.has(v.id) || (Number.isFinite(v.number) && v.number <= newestServing)) continue
      if (secretNamesOf(await api.versionInfo(spec.worker, v.id)).includes(spec.name)) seenIn.push(`version ${v.id} (number ${v.number}), newer than the one serving: a rollback left it`)
    }
    out.push({ ...spec, exists: true, known: seenIn.length > 0, seenIn })
  }
  return out
}

/** What the deploy will do with each generated secret, for the plan. Pure. */
export function planSecrets(now, rotate, steps) {
  return now.map((n) => {
    const step = steps.find((s) => s.name === n.worker)
    const when = step?.via === 'deploy' ? 'right after its wrangler deploy in phase 2, before the next Worker is promoted' : 'on the version uploaded in phase 1, before anything is promoted'
    const how = `${n.bytes} random bytes, handed to wrangler on stdin`
    let action
    let line
    if (rotate.has(n.name) && n.known) {
      action = 'rotate'
      line = `secret ${n.name} on ${n.worker}: set; REPLACED as asked (${ROTATE_ENV}) ${when} (${how}). Every registered OAuth client must register again`
    } else if (n.known) {
      action = 'keep'
      line = `secret ${n.name} on ${n.worker}: set (${n.seenIn.join(', ')}); kept: the new version inherits it`
    } else {
      action = 'create'
      line = `secret ${n.name} on ${n.worker}: not set${n.exists ? '' : ' (new Worker)'}; would be created ${when} (${how})`
    }
    return { worker: n.worker, name: n.name, action, line }
  })
}

/**
 * Makes sure `versionId` of `worker` carries every secret in `specs`, creating (or, when asked,
 * replacing) them with `wrangler versions secret put`. Returns the version to promote (a new one
 * when anything was put) and what was done, by name. Throws SecretRefused when generating would
 * replace a secret nobody asked to replace, when the newest version is not `versionId` or does not
 * carry this run's `run` (VIZ_DEPLOY_RUN), or when the keyed version was built on a version of
 * another run (m-11: that run uploaded between the check and the put). `api`: { wrangler,
 * versionInfo, listVersions }.
 */
export async function ensureSecrets({ worker, versionId, specs, now, rotate, release, run, tag, message, api, deployed = false, gate = [], log = () => {} }) {
  let current = versionId
  // What a refusal leaves: an upload serves nothing; a version wrangler deploy made in phase 2 serves already (m-5).
  const left = deployed
    ? `${worker} serves version ${versionId}, which wrangler deploy made in phase 2, without its generated secrets (/oauth/register answers 503), and the Workers before it in this release are promoted: the release fails in phase 2 (exit 1), not before promotion`
    : 'nothing is promoted'
  // Secrets the newest version carries, which the upload inherits (S9), and that are not to be replaced: wait for them to show.
  const inherited = specs.filter((spec) => !rotate.has(spec.name) && now.find((n) => n.worker === worker && n.name === spec.name)?.known).map((spec) => spec.name)
  // Just created (uploaded, or deployed in phase 2): read until Cloudflare shows it, with what it inherited (S9; review of D69, m-7).
  const info = await readFresh(api, worker, current, (x) => Boolean(x) && inherited.every((n) => secretNamesOf(x).includes(n)))
  if (!info) throw new Error(`${worker}: version ${current} was not found (after retrying for ${freshBudget()} ms), so its secrets cannot be checked`)
  const carried = secretNamesOf(info)
  const actions = []
  const toPut = []
  for (const spec of specs) {
    const has = carried.includes(spec.name)
    const seen = now.find((n) => n.worker === worker && n.name === spec.name)
    if (rotate.has(spec.name)) toPut.push({ spec, action: has || seen?.known ? 'rotated' : 'created' })
    else if (has) actions.push({ worker, name: spec.name, action: 'kept', versionId: current })
    else if (seen?.known) {
      throw new SecretRefused(
        `${worker}: ${spec.name} is set (${seen.seenIn.join(', ')}), but version ${current}, which this release would promote, does not carry it (read for ${freshBudget()} ms). ` +
          `A new value would invalidate every registered OAuth client, so none is generated; ${left}. ` +
          `Neither a rollback nor deploying again lifts this: the refused version is now the newest, and the next upload inherits from it (deploy/README.md, Known risks). ` +
          `Find out why the upload did not inherit it; to replace the key on purpose, deploy again with ${ROTATE_ENV}=${spec.name}.`,
      )
    } else toPut.push({ spec, action: 'created' })
  }
  if (!run) throw new Error(`${worker}: no run id to check the keyed version against`)
  // D70's gate (keyGateProblems), at the put itself: never on a version without the rate limits.
  const refused = gate.filter((g) => g.worker === worker && toPut.some((t) => t.spec.name === g.name))
  if (refused.length) throw new SecretRefused(`${refused.map((g) => g.problem).join('; ')}; ${left}`)
  for (const { spec, action } of toPut) {
    // `versions secret put` patches the NEWEST version. It must be this run's upload, or the keyed
    // version could carry code nobody reviewed for this release, or another run's version.
    const newest = (await api.listVersions(worker))[0]?.id ?? null
    if (newest !== current) {
      throw new SecretRefused(`${worker}: the newest version is ${newest ?? '(none)'}, not ${current} which this release made; putting ${spec.name} would build on that one, so nothing is put, and ${left}. Is another deploy running?`)
    }
    const base = current === versionId ? info : await api.versionInfo(worker, current)
    if (plainVar(base, RUN_VAR) !== run) {
      throw new SecretRefused(`${worker}: version ${current} carries ${RUN_VAR} ${plainVar(base, RUN_VAR) ?? '(none)'}, not this run's ${run}; nothing is put on it, and ${left} (was it uploaded without --var ${RUN_VAR}?)`)
    }
    let value = generateSecretValue(spec.bytes)
    let out
    try {
      const r = await api.wrangler(['versions', 'secret', 'put', spec.name, '--name', worker, '--tag', tag, '--message', `${message}; ${spec.name} ${action}`.slice(0, 100)], { input: value, quiet: true, label: `${worker} secret` })
      out = scrub(r.out, value)
    } catch (e) {
      const tail = scrub(e.out ?? '', value).trim().split('\n').filter(Boolean).slice(-4).join(' | ')
      throw new Error(`${worker}: ${scrub(e.message, value)} while putting ${spec.name}; nothing was promoted${tail ? `. wrangler said: ${tail}` : ''}`)
    } finally {
      value = null
    }
    const m = /Created version ([0-9a-f-]{36})/i.exec(out)
    if (!m) throw new Error(`${worker}: no version id in wrangler's answer to putting ${spec.name}; nothing was promoted`)
    const made = await readFresh(api, worker, m[1], (x) => secretNamesOf(x).includes(spec.name))
    if (!secretNamesOf(made).includes(spec.name)) throw new Error(`${worker}: version ${m[1]} does not list ${spec.name} after it was put (read for ${freshBudget()} ms); nothing was promoted`)
    if (plainVar(made, 'VIZ_RELEASE') !== release) throw new Error(`${worker}: version ${m[1]} carries VIZ_RELEASE ${plainVar(made, 'VIZ_RELEASE')}, not ${release}; it is not this release's, so nothing is promoted`)
    // The put patched whatever version was newest when Cloudflare applied it; its vars are that
    // version's. Another run of the same release that uploaded after the check above has the same
    // VIZ_RELEASE but not this run's VIZ_DEPLOY_RUN (review of D53, m-11).
    if (plainVar(made, RUN_VAR) !== run) {
      throw new SecretRefused(
        `${worker}: ${spec.name} went on version ${m[1]}, built on an upload of another run (${RUN_VAR} ${plainVar(made, RUN_VAR) ?? '(none)'}, this run is ${run}): another deploy uploaded between the check and the put. ` +
          `It is not promoted: ${left}. That version serves nothing, and the other run never promotes it (it promotes its own upload, or refuses because its upload is no longer the newest). Run the deploy again once the other has finished.`,
      )
    }
    log(`  ${worker}: secret ${spec.name} ${action} on new version ${m[1]} (from ${current})`)
    actions.push({ worker, name: spec.name, action, versionId: m[1], from: current })
    current = m[1]
  }
  return { versionId: current, actions }
}

/**
 * Generated secrets a rollback to `target` would take away or change (measured on Cloudflare,
 * 2026-11-19, spike S9). Pure. `targetInfo` maps each Worker of the record to its version as the API
 * returns it; `ran` is every version newer than the target's of those Workers (`{ worker, versionId,
 * release, secrets, message }`); `accept` the names the operator accepts losing.
 *
 * - The target's version does not carry a secret a newer version carries (a rollback across the
 *   release that created it): Cloudflare allows it, and the restored version serves WITHOUT the key
 *   until the next deploy (which takes the newest version's again). Refused unless accepted.
 * - The target's version carries it, but a newer version was made by putting it (`created` or
 *   `rotated`, the message ensureSecrets writes): the values differ, Cloudflare refuses the
 *   rollback (10220), and `wrangler versions deploy` has no way to force it. Refused always, so
 *   that the callers are not rolled back ahead of a viz-control step that fails.
 */
export function secretRollbackProblems({ target, targetInfo, ran, specs, accept = new Set() }) {
  const problems = []
  for (const spec of specs) {
    const own = target.workers.find((w) => w.name === spec.worker)
    if (!own) continue // the record leaves this Worker as it is
    const has = secretNamesOf(targetInfo[spec.worker]).includes(spec.name)
    const since = ran.filter((v) => v.worker === spec.worker)
    if (!has) {
      const carrier = since.find((v) => v.secrets.includes(spec.name))
      if (carrier && !accept.has(spec.name)) {
        problems.push(
          `${spec.worker}: this rollback restores version ${own.versionId}, which does not carry ${spec.name}, and version ${carrier.versionId} (release ${carrier.release ?? 'unknown'}) carries it: it crosses the release that created the key. ` +
            `Measured on Cloudflare (S9): the rollback is allowed and the restored version serves without the key until the next deploy: /oauth/register answers 503, the metadata drops registration_endpoint, every registered client is refused at /oauth/authorize (400 "not registered"), and (read from control's code, not measured) its codes and tokens are refused too. ` +
            `To roll back anyway, accept that with --accept-secret-loss ${spec.name}; the next deploy brings the key back. Or leave ${spec.worker} out of the record.`,
        )
      }
      continue
    }
    const put = since.find((v) => new RegExp(`; ${spec.name} (created|rotated)$`).test(v.message ?? ''))
    if (put) {
      problems.push(
        `${spec.worker}: this rollback restores version ${own.versionId}, whose ${spec.name} differs from the one put since on version ${put.versionId} (release ${put.release ?? 'unknown'}: "${put.message}"): it crosses a rotation. ` +
          `Cloudflare refuses that rollback (10220, "secrets have changed", measured S9) and wrangler versions deploy cannot force it; forced through the API, the old key would serve until the next release took the newest version's again. ` +
          `Nothing was moved. Fix forward; or restore the other Workers only (release.mjs rollback --only, naming them): ${spec.worker} then keeps its serving version (a callee newer than its callers), and that rollback is judged like any other, with ${spec.worker} as it serves: refused if a format version it wrote or writes is one the restored Workers do not read (review of D69, M-1), or if it leaves a Worker below a rollback floor.`,
      )
    }
  }
  return problems
}

/** What a version tells the rollback check about generated secrets: their names and its message. */
export const secretFacts = (info) => ({ secrets: secretNamesOf(info), message: annotation(info, 'workers/message') })
