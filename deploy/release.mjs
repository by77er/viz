#!/usr/bin/env node
// Upload, then promote; record; roll back. Reads the manifest configure.mjs wrote.
//
//   node deploy/release.mjs deploy   [--stage S] [--ack "viz-ingest@v2 …"] [--rotate-secret NAME]
//                                    upload every Worker, then promote in order
//   node deploy/release.mjs rollback --record <release.json> [--stage S] [--reason …] [--accept-secret-loss NAME]
//                                    [--only viz-query,…]   restore only these Workers of the record
//   node deploy/release.mjs plan     [--stage S] [--ack …] [--rotate-secret NAME]   what deploy would do; exit 3 if refused
//   node deploy/release.mjs status   [--stage S]                              what serves now
//   node deploy/release.mjs serving-releases [--stage S]                     every release a Worker serves, one to a line
//
// The rules this implements (deploy/README.md cites the Cloudflare documentation for each):
//
// - Phase 1 uploads every Worker of the release with `wrangler versions upload`, tagged with
//   the release (git SHA); an uploaded version serves nothing. A Worker whose config adds a
//   Durable Object migration cannot be uploaded as a version (Cloudflare refuses versions that
//   change a class's lifecycle) and a Worker that does not exist yet has nothing to upload a
//   version to: both are only bundled here (`--dry-run`), and go out with `wrangler deploy`
//   at their turn in phase 2.
// - Phase 2 promotes in deploy/workers.json order, callees before callers, each at 100%. A
//   version this run made is read until the API shows it, and its `versions deploy` is retried
//   on Cloudflare's 100146 ("version could not be found") only, within the freshness budget
//   (deployFresh; measured on Cloudflare, 2026-12-10).
// - A release that applies a migration needs an acknowledgement naming it
//   (`Migration: viz-ingest@v2`); without one nothing is uploaded or promoted (exit 3).
// - A release that takes something away from a Worker that serves, a binding, a setting, a cron or a queue
//   consumer, needs one too (`Drops: viz-ingest/OLD_QUEUE`; lib/losses.mjs), and the plan lists each.
// - If phase 2 fails part-way and no migration has been applied, what was promoted is put
//   back to the previous versions; with a migration applied, nothing is rolled back.
// - Rollback restores recorded version ids in reverse order, and refuses if any Worker's
//   migration tag in force differs from the one recorded: migrations are forward-only.
// - Schemas (contracts/COMPATIBILITY.md §6). The record names each Durable Object class's
//   `{latest, compat}` (configure.mjs reads them; every version carries them as VIZ_SCHEMAS).
//   A release is FORWARD-ONLY when a class's `compat` (its highest `readableFrom`) is above
//   what the release serving before it knew, or when it changes a class's lifecycle; the
//   record says so and why. A rollback refuses, naming the release and migration, when any
//   version that ran since the target wrote storage the target cannot open (`canOpen`): that
//   is exactly crossing a forward-only release, including one that was itself rolled back.
// - Secrets the deploy generates (lib/secrets.mjs, D53: viz-control's OAUTH_CLIENT_KEY) are put
//   on the version phase 1 uploaded (or, for a Worker that goes out with `wrangler deploy`, on
//   the version it just deployed) only when that version does not carry them, value on stdin;
//   phase 2 promotes the keyed version. Replaced only when asked (--rotate-secret,
//   VIZ_ROTATE_SECRETS); a secret that is set now but missing from the upload is a refusal.
//   Every version a run uploads carries VIZ_DEPLOY_RUN, unique to the run; the keyed version must
//   carry this run's, or the key went on another run's upload and nothing is promoted (m-11).
// - Formats (contracts/COMPATIBILITY.md §6, D69): the record and every version (VIZ_FORMATS) name
//   the version of each format a Worker writes and, completely, the versions it reads
//   (lib/formats.mjs); a Worker that declares nothing is taken to read version 1 of every format. A
//   release that writes a version some Worker serving before it does not read is FORWARD-ONLY. A
//   rollback refuses when a Worker it restores does not read a version that any newer version of a
//   restored Worker wrote, or that any kept version of a Worker the record leaves out (it keeps
//   serving) wrote or writes (review of D69, M-1).
// - Rollback floors a writer's switch raises (lib/floors.mjs, D64, D69): a release that sets
//   INGEST_SIGNALS on viz-ingest is refused unless viz-publisher (publisher.Publisher schema 4 or
//   later), viz-query and viz-ingest (stamped VIZ_FLOORS) are each at their floor in this release and
//   as they serve now, a floor Worker this release does not deploy included; once any kept viz-ingest
//   version set it (as a var of any type, or a secret), a release or a rollback that would leave one
//   of them below its floor is refused, and a release is refused while the switch is a secret. The
//   rule `oauth-public` (OAUTH_PUBLIC on viz-control, set by configure on every production
//   viz-control) does the same for viz-control, except that a serving viz-control below its floor
//   makes the release FORWARD-ONLY for it (kind `floor`) instead of refused (D69 point 6).
// - D70's gate: a manifest configured with --ids-optional is not deployed (its namespace ids are
//   placeholders); OAUTH_CLIENT_KEY is not created or rotated on a viz-control whose generated config
//   lacks its rate limits (lib/secrets.mjs keyGateProblems), refused before anything is uploaded; the
//   record says which bindings and ids viz-control has, and whether a stage left them out as asked.
// - Custom domains (D75; lib/domains.mjs): before anything is uploaded, a production release is
//   refused when the public Worker's generated config would detach a custom domain it holds now, or
//   take over a hostname that is another Worker's custom domain, or differs from the manifest's
//   hostnames; a stage's config may hold none. Rollback never applies triggers, so it never changes them.
// - The web app (lib/app.mjs, D74): the Worker that declares `app` in deploy/workers.json (viz-gateway)
//   is released only with the build deploy/app.mjs staged for this release: its stamp names this
//   release, the sources and app/serve.json are unchanged since it was built, the staged directory
//   is what was stamped, and the generated config uploads exactly that directory and those vars.
//   Anything else (missing, stale, altered, a build handed in for production with nothing that
//   ties it to the sources) is refused before anything is uploaded; a stage may go without the app
//   only when configured so, and the record says so. The record names the build; a rollback says
//   which build, or none, each restored version serves (it never refuses for the app: a version's
//   assets come back with it).
// - The first production release with the web app (the viz-gateway serving now has none) is refused
//   unless a stage went before it: a committed entry in deploy/records/app-stage-evidence.json for
//   this release's serving code, or the owner's override with a reason, logged and recorded
//   (`appStageProblems`; review of D74, M-2).
import { randomUUID } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { APP_FILES_VAR, APP_VAR, appWorker, assetsConfig, parseAppFiles, readServe, servingFingerprint, stagedDir, stampProblems } from './lib/app.mjs'
import { currentDeployment, listCustomDomains, listScripts, listVersions, versionInfo } from './lib/cf.mjs'
import { DEPLOY_DIR, GENERATED_DIR, REPO_ROOT, checkStage, log, parseArgs, readJsonc, stagedName, targetName } from './lib/common.mjs'
import { customDomainProblems, domainsNow } from './lib/domains.mjs'
import { floorDeployProblems, floorRollbackProblems, floorRules, floorsOfVersion } from './lib/floors.mjs'
import { formatsMap, formatsOfVersion, readersOf, recordReaders } from './lib/formats.mjs'
import { goodWords, passedAt, previousCandidates, readGood, servingWords, writeGood } from './lib/good.mjs'
import { attachedNow, bindingsOfVersion, losses } from './lib/losses.mjs'
import { schemasOfVersion } from './lib/schemas.mjs'
import { GENERATED_SECRETS, ROTATE_ENV, RUN_VAR, SecretRefused, ensureSecrets, freshBudget, keyGateProblems, readFresh, untilFresh, parseRotate, planSecrets, rotateProblems, secretFacts, secretRollbackProblems, secretsNow, secretsOfManifest } from './lib/secrets.mjs'
import { versionIdFrom, wrangler } from './lib/wrangler.mjs'

export const EXIT_REFUSED = 3

/** What lib/secrets.mjs needs from wrangler and the Cloudflare API. */
const SECRET_API = { wrangler, versionInfo, listVersions }
/** What lib/floors.mjs reads from the Cloudflare API. */
const FLOOR_API = { versionInfo, listVersions }

/** deploy/workers.json, as release.mjs reads it at deploy and rollback time. */
const loadWorkersPlan = () => JSON.parse(readFileSync(join(DEPLOY_DIR, 'workers.json'), 'utf8'))

/** A value unique to one run of `release.mjs deploy` (m-11): every version it uploads carries it as VIZ_DEPLOY_RUN. */
export const newRunId = () => `${process.env.GITHUB_RUN_ID ? `gh${process.env.GITHUB_RUN_ID}.${process.env.GITHUB_RUN_ATTEMPT ?? 1}-` : ''}${randomUUID()}`

export function loadManifest(stage) {
  const file = join(GENERATED_DIR, targetName(stage), 'manifest.json')
  if (!existsSync(file)) throw new Error(`${file} not found: run deploy/configure.mjs first`)
  return JSON.parse(readFileSync(file, 'utf8'))
}

/**
 * What a person says is meant, in any text (a dispatch input, commit trailers): `viz-ingest@v2` for a Durable Object migration,
 * `viz-ingest/OLD_QUEUE` for something a release takes away (lib/losses.mjs). Names are production names.
 */
export function parseAcks(text) {
  const out = new Set()
  for (const m of String(text ?? '').matchAll(/(?:^|[\s,;:])(viz-[a-z0-9-]+)([@/])([A-Za-z0-9._:-]+)/g)) if (m[2] === '/' || !m[3].includes(':')) out.add(`${m[1]}${m[2]}${m[3]}`)
  return out
}

const annotation = (v, key) => v?.annotations?.[key] ?? v?.metadata?.annotations?.[key] ?? null
const plainVarOf = (v, name) => (v?.resources?.bindings ?? v?.bindings ?? []).find((b) => b?.type === 'plain_text' && b.name === name)?.text ?? null

/**
 * The format versions a release from before format records writes and reads, made from its own
 * sources (deploy/records/<sha>.formats.json, by scripts/record-formats.mjs; review of D69, round 2,
 * M2-1): `{ canonical worker: { format: { writes, reads } } }`, or null when there is none. Today one:
 * fb77292, what production first served.
 */
export function recordedFormats(release) {
  if (typeof release !== 'string' || !/^[0-9a-f]{40}$/.test(release)) return null
  const file = join(DEPLOY_DIR, 'records', `${release}.formats.json`)
  if (!existsSync(file)) return null
  const r = JSON.parse(readFileSync(file, 'utf8'))
  if (r.release !== release || r.formatsComplete !== true || typeof r.formats !== 'object' || r.formats === null) throw new Error(`${file}: not a formats record of ${release}`)
  return r.formats
}

/** The build a version serves the web app from (its VIZ_APP_FILES var), or null: a version without the app. */
export const appOfVersion = (info) => parseAppFiles(plainVarOf(info, APP_FILES_VAR))?.build ?? null

/**
 * Why this manifest's web app may not be released (D74); empty when it may. `plan` is
 * deploy/workers.json. Checked before anything is uploaded, whatever configure.mjs checked: the
 * generated directory may be from another run, and the sources may have changed since.
 */
export function appProblems(manifest, plan, { repoRoot = REPO_ROOT, readConfig = (w) => readJsonc(join(repoRoot, w.config)) } = {}) {
  const found = appWorker(plan)
  if (!found) return []
  const w = manifest.workers.find((x) => x.canonical === found.worker.name && x.deploy !== false && manifest.order.includes(x.name))
  if (!w) return []
  const stage = manifest.stage ?? undefined
  const cfg = readConfig(w)
  const carries = [cfg.assets !== undefined ? '"assets"' : null, ...[APP_VAR, APP_FILES_VAR].map((k) => (Object.hasOwn(cfg.vars ?? {}, k) ? k : null))].filter(Boolean)
  if (w.app?.withoutApp === true) {
    if (!stage || manifest.withoutApp !== true) return [`${w.name}: its manifest entry says "without the app", which only a stage configured --without-app may be: production serves the web app (D74)`]
    return carries.length ? [`${w.name}: configured --without-app, but its generated config carries ${carries.join(', ')}`] : []
  }
  if (!w.app || w.app.notBuilt === true || typeof w.app.build !== 'string') {
    return [`${w.name} serves the web app, and its manifest ${w.app?.notBuilt ? `left the build out (${w.app.why ?? 'not built'})` : 'says nothing of a build'}. Build the app (node deploy/app.mjs build${stage ? ` --stage ${stage}` : ''} --release ${manifest.release}) and configure again; deploy.sh does both${stage ? '. A stage may be configured --without-app' : ''}`]
  }
  const targetDir = join(GENERATED_DIR, manifest.target)
  const { stamp, problems } = stampProblems({ targetDir, repoRoot, release: manifest.release, target: manifest.target, app: found.app, stage })
  const out = problems.map((p) => `${w.name}: ${p}`)
  if (!stamp) return out
  if (stamp.build.hash !== w.app.build) out.push(`${w.name}: the manifest was configured with app build ${w.app.build.slice(0, 12)}, and the staged one is ${stamp.build.hash.slice(0, 12)}: configure again`)
  // The config uploads exactly the stamped directory, by the rules of lib/app.mjs, with the stamped vars.
  const want = assetsConfig(relative(dirname(join(repoRoot, w.config)), stagedDir(targetDir)))
  if (JSON.stringify(cfg.assets ?? null) !== JSON.stringify(want)) out.push(`${w.name}: its generated config's "assets" is not the staged app build served asset-first by exact path (${JSON.stringify(cfg.assets ?? null)}): configure again`)
  for (const k of [APP_VAR, APP_FILES_VAR]) if ((cfg.vars ?? {})[k] !== stamp.vars[k]) out.push(`${w.name}: its generated config's ${k} is not the staged build's: configure again`)
  return out
}

/** The committed record of stage deploys that showed, on Cloudflare, how the web app is served (review of D74, M-2). */
export const APP_STAGE_EVIDENCE = join(DEPLOY_DIR, 'records', 'app-stage-evidence.json')
/** The owner's override: a reason, in words, for a first production release with the app that no stage went before. */
export const APP_STAGE_OVERRIDE_ENV = 'VIZ_APP_WITHOUT_STAGE_EVIDENCE'
/** The checks of deploy/README.md, "What a first deploy to a stage should check", that only a person can make. */
export const APP_STAGE_BY_HAND = ['6', '7', '8', '9', '10']

/** What an evidence entry lacks to count; empty when it is complete. Its truth is the signer's: only its shape is checked here. */
export function evidenceGaps(e) {
  const gaps = []
  if (typeof e?.stage !== 'string' || !/^[a-z][a-z0-9]{1,15}$/.test(e.stage)) gaps.push('the stage\'s name')
  if (typeof e?.release !== 'string' || e.release === '') gaps.push('the release deployed to it')
  if (typeof e?.deployedAt !== 'string' || Number.isNaN(Date.parse(e.deployedAt))) gaps.push('when it was deployed')
  if (typeof e?.by !== 'string' || e.by.trim() === '') gaps.push('who vouches for it ("by")')
  if (e?.smoke?.passed !== true || e.smoke.app !== true) gaps.push('a smoke test that passed with the web app checked (smoke.passed and smoke.app)')
  for (const n of APP_STAGE_BY_HAND) {
    const item = e?.byHand?.[n]
    if (item?.result !== 'pass' || typeof item.note !== 'string' || item.note.trim() === '') gaps.push(`by-hand check ${n} (result "pass" and a note of what was seen)`)
  }
  return gaps
}

/**
 * The first production release that carries the web app needs a stage to have gone before it
 * (review of D74, M-2): everything the serving rests on was seen in local workerd only, and that
 * release is forward-only for another reason, so a failed app check rolls nothing back. "First" is
 * read from the account: the viz-gateway serving now has no app. Then this release is refused
 * unless deploy/records/app-stage-evidence.json holds a complete entry (a stage's release, its
 * passed smoke test with the app checked, and the by-hand checks 6 to 10) whose `serving` is this
 * release's serving fingerprint (lib/app.mjs `servingFingerprint`: the gateway's source, the asset
 * configuration, `_headers`, the document's headers, wrangler's version), or the owner overrides
 * with a reason, which is logged and recorded. The entry is a person's committed statement, bound
 * to the code by the fingerprint; nothing here can prove the stage existed.
 * Returns `{ first, problems, notes, record }`; `record` goes into the release record (`appStage`).
 */
export function appStageProblems(manifest, live, plan, { repoRoot = REPO_ROOT, evidenceFile = APP_STAGE_EVIDENCE, override = '' } = {}) {
  const none = { first: false, problems: [], notes: [], record: null }
  const found = appWorker(plan)
  if (!found || manifest.stage) return none
  const w = manifest.workers.find((x) => x.canonical === found.worker.name && x.deploy !== false && manifest.order.includes(x.name))
  if (!w || typeof w.app?.build !== 'string') return none
  if (typeof live[w.name]?.app === 'string') return none
  let fingerprint
  try {
    fingerprint = servingFingerprint({ repoRoot, serve: readServe(join(repoRoot, found.app.serve)), worker: found.worker }).fingerprint
  } catch (e) {
    return { first: true, problems: [`${w.name}: ${e.message}`], notes: [], record: null }
  }
  const where = relative(repoRoot, evidenceFile)
  let entries = []
  if (existsSync(evidenceFile)) {
    try {
      const v = JSON.parse(readFileSync(evidenceFile, 'utf8'))
      if (v?.v !== 1 || !Array.isArray(v.evidence)) throw new Error('not { "v": 1, "evidence": [...] }')
      entries = v.evidence
    } catch (e) {
      return { first: true, problems: [`${w.name}: ${where} cannot be read (${e.message})`], notes: [], record: null }
    }
  }
  const mine = entries.filter((e) => e?.serving === fingerprint)
  const complete = mine.find((e) => evidenceGaps(e).length === 0)
  if (complete) {
    return { first: true, problems: [], notes: [`first production release with the web app: stage "${complete.stage}" went before it (release ${complete.release}, deployed ${complete.deployedAt}, smoke test passed, by-hand checks ${APP_STAGE_BY_HAND.join(', ')} passed; vouched for by ${complete.by}; ${where})`], record: { first: true, fingerprint, evidence: { stage: complete.stage, release: complete.release, deployedAt: complete.deployedAt, by: complete.by } } }
  }
  const reason = String(override ?? '').trim()
  if (reason) {
    return { first: true, problems: [], notes: [`WARNING: first production release with the web app WITHOUT a stage before it, by override (${APP_STAGE_OVERRIDE_ENV}): "${reason}". How Cloudflare serves the app has been seen in local workerd only; this release's smoke test is its first check on Cloudflare`], record: { first: true, fingerprint, override: reason } }
  }
  const why = mine.length
    ? `its entry for this serving code (stage "${mine[0].stage ?? '?'}") lacks: ${evidenceGaps(mine[0]).join('; ')}`
    : entries.length
      ? `it has ${entries.length} entr${entries.length === 1 ? 'y' : 'ies'}, none for this release's serving code (fingerprint ${fingerprint.slice(0, 12)}: the gateway's source, the asset configuration, \`_headers\`, the document's headers or wrangler changed since)`
      : existsSync(evidenceFile) ? 'it has no entry' : 'it does not exist'
  return {
    first: true,
    problems: [`${w.name}: this is the first production release that carries the web app (the ${w.name} serving now has none), and no stage is recorded to have gone before it: ${where}: ${why}. Deploy to a stage first (deploy/deploy.sh --stage <name>), make the checks of deploy/README.md, "A stage before production", and commit its entry (node deploy/scripts/app-stage-evidence.mjs --stage <name>); or the owner overrides with a reason (${APP_STAGE_OVERRIDE_ENV}="…", the workflow's app_without_stage_evidence input), which is logged and recorded`],
    notes: [],
    record: null,
  }
}

/** What the record says of the web app (D74): the build each app Worker serves, or that a stage went without. */
const appOfManifest = (manifest) =>
  manifest.order
    .map((n) => manifest.workers.find((w) => w.name === n))
    .filter((w) => w?.app)
    .map((w) => (w.app.withoutApp ? { worker: w.name, withoutApp: true } : typeof w.app.build !== 'string' ? { worker: w.name, notBuilt: true } : { worker: w.name, build: w.app.build, document: w.app.document, files: w.app.files, bytes: w.app.bytes, kept: w.app.kept, dropped: w.app.dropped, via: w.app.via, install: w.app.install ?? null, handover: w.app.handover ?? null, filesNamed: w.app.filesNamed !== false, sources: w.app.sources, carry: w.app.carry, serving: w.app.serving?.fingerprint ?? null }))

/** The app build each Worker serves now, for `previous.json` and the plan: `[{ worker, build }]` of those that serve one. */
const appOfLive = (manifest, live) => manifest.order.filter((n) => live[n]?.app).map((n) => ({ worker: n, build: live[n].app }))

/** The canonical name of a deployed Worker (`viz-trial-query` → `viz-query`). */
const canonicalOf = (name, stage) => (stage && name.startsWith(`viz-${stage}-`) ? `viz-${name.slice(`viz-${stage}-`.length)}` : name)

/**
 * What a version declares of formats (VIZ_FORMATS), or, for a version that declares none of a release
 * with a formats record (by its VIZ_RELEASE var, else its `workers/tag`), that record's entry for its Worker (by its VIZ_WORKER
 * var, else its name). null: unknown.
 */
export function formatsOfVersionOrRecord(info, name, stage) {
  const own = formatsOfVersion(info)
  if (own !== null) return own
  // VIZ_RELEASE names the code (a version made by `wrangler secret put`, as bootstrap's on the gateway, keeps the vars but may carry no tag).
  const rec = recordedFormats(plainVarOf(info, 'VIZ_RELEASE') ?? annotation(info, 'workers/tag'))
  if (!rec) return null
  return rec[plainVarOf(info, 'VIZ_WORKER') ?? canonicalOf(name, stage)] ?? null
}

/** A record from before format records, given the formats its release's sources declare (deploy/records/), when there is such a file. */
export function withRecordedFormats(record, stage) {
  if (record.formats) return record
  const rec = recordedFormats(record.release)
  if (!rec) return record
  return { ...record, formats: Object.fromEntries(Object.entries(rec).map(([w, f]) => [stagedName(w, stage ?? undefined), f])), formatsComplete: true, formatsFrom: `deploy/records/${record.release}.formats.json` }
}

/** How a person says that something is meant (`parseAcks`): on a stage in front of the command, for production in a commit. */
const howToAck = (stage, trailer, ack) => (stage ? `VIZ_ACK_MIGRATIONS="${ack}" in front of the command (with everything else it is to acknowledge, separated by spaces)` : `a commit trailer or dispatch input "${trailer}: ${ack}"`)

/**
 * What a deploy of this manifest would do, Worker by Worker, against what the account runs now. The first migration of a
 * stage's Worker that does not exist yet needs no acknowledgement: it has no storage to convert and no version to go back to.
 * Pure given its inputs (the tests call it with fixtures).
 */
export function planRelease(manifest, live, acks) {
  const steps = []
  const problems = []
  for (const name of manifest.order) {
    const w = manifest.workers.find((x) => x.name === name)
    const now = live[name] ?? { exists: false, migrationTag: null }
    let migration = null
    if (w.migrationTag !== now.migrationTag) {
      if (now.migrationTag !== null && !w.migrationTags.includes(now.migrationTag)) {
        problems.push(`${name}: the deployed migration tag ${now.migrationTag} is not in ${w.component}/wrangler.jsonc (tags: ${w.migrationTags.join(', ') || 'none'}). Migrations are forward-only; a config may not drop one that was applied.`)
      }
      migration = { from: now.migrationTag, to: w.migrationTag }
    }
    const ack = migration ? `${w.canonical}@${migration.to}` : null
    if (migration && !acks.has(ack) && !(manifest.stage && !now.exists)) problems.push(`${name}: this release applies Durable Object migration ${migration.from ?? '(none)'} → ${migration.to}. Acknowledge it with ${howToAck(manifest.stage, 'Migration', ack)}.`)
    steps.push({ name, canonical: w.canonical, config: w.config, exists: now.exists, via: !now.exists || migration ? 'deploy' : 'versions', migration, ack })
  }
  return { steps, problems, migrations: steps.filter((s) => s.migration) }
}

/**
 * What one version says of itself: the release and the run that made it, what it declares it knows of each class
 * (`schemas`, from its VIZ_SCHEMAS var) and of each format (`formats`, from VIZ_FORMATS), which rollback floors its code is
 * stamped at (`floors`, from VIZ_FLOORS) and which build of the web app it serves (`app`, from VIZ_APP_FILES); each null when
 * it declares nothing. The release comes from VIZ_RELEASE and only then from the tag: a version that `wrangler secret put`
 * made keeps the vars, and may carry no tag.
 */
const stateOfVersion = (v, name, stage) => ({
  release: plainVarOf(v, 'VIZ_RELEASE') ?? annotation(v, 'workers/tag'),
  run: plainVarOf(v, RUN_VAR),
  schemas: schemasOfVersion(v),
  formats: formatsOfVersionOrRecord(v, name, stage),
  floors: floorsOfVersion(v),
  app: appOfVersion(v),
})
const NO_ONE_VERSION = { release: null, run: null, schemas: null, formats: null, floors: null, app: null }

/**
 * Live state of each Worker: exists, migration tag in force, the versions serving now, what the serving version says of
 * itself (`stateOfVersion`; all null when more than one version serves), and what those versions are bound to (`bindings`,
 * lib/losses.mjs; null when Cloudflare did not show one of them).
 */
export async function liveState(names, stage) {
  const scripts = await listScripts()
  const out = {}
  for (const name of names) {
    const s = scripts.find((x) => x.id === name)
    if (!s) {
      out[name] = { exists: false, migrationTag: null, versions: [], ...NO_ONE_VERSION, bindings: {} }
      continue
    }
    const dep = await currentDeployment(name)
    const versions = dep?.versions ?? []
    const infos = []
    for (const v of versions) infos.push(await versionInfo(name, v.version_id))
    out[name] = { exists: true, migrationTag: s.migration_tag ?? null, versions, ...(infos.length === 1 ? stateOfVersion(infos[0], name, stage) : NO_ONE_VERSION), bindings: infos.some((v) => bindingsOfVersion(v) === null) ? null : Object.assign({}, ...infos.map(bindingsOfVersion)) }
  }
  return out
}

/**
 * Why this release is forward-only against the release serving now (contracts/COMPATIBILITY.md
 * §6), one entry per reason; empty when it is not. Pure.
 *
 * - `schema`: a class's `compat` is above what the serving version knows of it (its `latest`).
 *   A serving version that declares nothing predates schema records; it is taken to know
 *   version 1, the schema of code from before versioning (COMPATIBILITY.md §6, Bootstrapping),
 *   which is also the safe direction. A Worker that does not exist yet has no older code.
 * - `lifecycle`: a Durable Object migration tag changes on a Worker that exists (Cloudflare
 *   refuses a rollback across it too).
 * - `format`: this release writes a version of a format that the serving release does not read
 *   (COMPATIBILITY.md §6). What the serving release reads of a format is what every Worker serving
 *   now reads (`live`: this release's Workers and any other Worker of the deployment it was asked
 *   about), as its version declares (VIZ_FORMATS): one that declares nothing at all is taken to read
 *   version 1 of every format, an incomplete declaration (D69's) version 1 of any format it does not
 *   list (lib/formats.mjs `readsOf`; review of D69, M-1 (c)).
 */
export function forwardOnlyReasons(manifest, live) {
  const out = []
  for (const name of manifest.order) {
    const w = manifest.workers.find((x) => x.name === name)
    const now = live[name] ?? { exists: false, migrationTag: null, schemas: null }
    if (!now.exists) continue
    if ((w.migrationTag ?? null) !== (now.migrationTag ?? null)) {
      out.push({ worker: name, kind: 'lifecycle', from: now.migrationTag ?? null, to: w.migrationTag ?? null, why: `${name}: Durable Object migration ${now.migrationTag ?? '(none)'} → ${w.migrationTag}: a class lifecycle change (Cloudflare does not roll back across it)` })
    }
    for (const sc of w.schemas ?? []) {
      const declared = now.schemas?.[sc.component]
      const knows = declared ? declared.latest : 1
      if (sc.compat <= knows) continue
      const crossing = sc.migrations.filter((m) => m.readableFrom > knows)
      out.push({
        worker: name,
        kind: 'schema',
        component: sc.component,
        previousKnows: knows,
        previousDeclared: Boolean(declared),
        latest: sc.latest,
        compat: sc.compat,
        migrations: crossing,
        why: `${sc.component}: ${crossing.map((m) => `migration ${m.version} ("${m.name}") has readableFrom ${m.readableFrom}`).join('; ')}, above version ${knows}, which ${declared ? 'the release serving before it knew' : 'is all the release serving before it is taken to know (it declares no schema versions)'}`,
      })
    }
  }
  // Every Worker serving now, as it declares what it reads (null: nothing declared, or more than one version serving).
  const serving = Object.fromEntries(Object.entries(live).filter(([, l]) => l?.exists).map(([n, l]) => [n, l.formats ?? null]))
  for (const name of manifest.order) {
    const w = manifest.workers.find((x) => x.name === name)
    for (const f of w.formats ?? []) {
      if (f.writes === null) continue
      const r = readersOf(serving, f.format)
      if (r.reads === null || r.reads.includes(f.writes)) continue // nothing serving reads it, or every reader reads this version
      const assumed = [
        r.undeclared.length ? `${r.undeclared.join(', ')} ${r.undeclared.length > 1 ? 'declare' : 'declares'} no format versions` : '',
        r.implicit.length ? `${r.implicit.join(', ')} ${r.implicit.length > 1 ? 'do' : 'does'} not list it, in a declaration from before declarations were complete` : '',
      ].filter(Boolean)
      out.push({
        worker: name,
        kind: 'format',
        format: f.format,
        writes: f.writes,
        previousReads: r.reads,
        previousDeclared: assumed.length === 0,
        why: `${f.format}: ${name} writes version ${f.writes}, and the release serving before it reads only ${r.reads.join(', ')}${assumed.length === 0 ? '' : ` (${assumed.join('; ')}: taken to read version 1)`}; contracts/COMPATIBILITY.md §3.3 deploys the reader first`,
      })
    }
  }
  return out
}

/** `{ component: { worker, latest, compat, by } }` of a manifest's Workers. */
export function schemasOfManifest(manifest) {
  const out = {}
  for (const name of manifest.order) {
    for (const sc of manifest.workers.find((x) => x.name === name)?.schemas ?? []) {
      const by = sc.migrations.find((m) => m.readableFrom === sc.compat)
      out[sc.component] = { worker: name, latest: sc.latest, compat: sc.compat, by: by ? `${by.version}: ${by.name}` : null }
    }
  }
  return out
}

/**
 * `{ worker: { format: { writes, reads } } }` of a manifest's Workers: every Worker that declares
 * its formats, also one that declares none (`{}`: it reads nothing). A Worker without a declaration
 * is left out, and a rollback to the record takes it to read version 1 of every format.
 */
export function formatsOfManifest(manifest) {
  const out = {}
  for (const name of manifest.order) {
    const list = manifest.workers.find((x) => x.name === name)?.formats
    if (Array.isArray(list)) out[name] = formatsMap(list)
  }
  return out
}

/** What the serving versions declare, as a record's `formats` (for `previous.json`); null if none declares. */
function formatsOfLive(manifest, live) {
  const out = {}
  for (const name of manifest.order) if (live[name]?.formats) out[name] = live[name].formats
  return Object.keys(out).length > 0 ? out : null
}

/**
 * contracts/COMPATIBILITY.md §6 for formats, for a rollback to the release recorded in `target`:
 * the Workers it restores must read every version of a format that was written since, and that the
 * Workers it leaves serving write. Pure.
 *
 * - What the restored Workers read: their entries in the record's `formats` (lib/formats.mjs
 *   `recordReaders`, `readsOf`): a record from before format versions, or a restored Worker it has
 *   no entry for, is taken to read version 1 of every format; a record from before declarations were
 *   complete (no `formatsComplete`), version 1 of any format an entry does not list. Only the Workers
 *   the record restores read under it: an entry of a Worker left out of `workers` is not a reader.
 * - `ran`: every version of the restored Workers that write formats, newer than the target's own
 *   (`{ worker, versionId, release, formats }`, `formats` from VIZ_FORMATS, null if it declares
 *   none). One that declares none wrote something unknown and is refused, as for schemas.
 * - `left`: the kept versions of the Workers that write formats and that the record leaves out
 *   (`{ ..., serving }`): they keep serving, so what they wrote and write stays under the restored
 *   Workers (review of D69, M-1). Unknown is refused too.
 */
export function formatRollbackProblems(target, ran, { left = [] } = {}) {
  const problems = []
  const restored = target.workers?.map((w) => w.name) ?? Object.keys(target.formats ?? {})
  const readers = target.formats ? recordReaders(target, restored) : null
  const why = (r) =>
    r.whole
      ? ' (its record predates format versions: taken to read version 1 of every format)'
      : r.undeclared.length
        ? ` (${r.undeclared.join(', ')} has no format versions in that record: taken to read version 1 of every format)`
        : r.implicit.length
          ? ` (${r.implicit.join(', ')} does not list it, in a record from before format declarations were complete: taken to read version 1 of it)`
          : ''
  for (const v of ran) {
    if (v.formats === null) {
      problems.push(`${v.worker}: version ${v.versionId} (release ${v.release ?? 'unknown'}), newer than the one being restored, does not declare its format versions, so what it may have written is unknown. Fix forward.`)
      continue
    }
    for (const [format, f] of Object.entries(v.formats)) {
      if (f.writes === null) continue
      const r = readersOf(readers, format)
      if (r.reads === null || r.reads.includes(f.writes)) continue
      problems.push(
        `${format}: release ${v.release ?? 'unknown'} (${v.worker} version ${v.versionId}) wrote version ${f.writes}, and ${target.release} reads only ${r.reads.join(', ')}` +
          `${why(r)}. A rollback to it would leave what was written unreadable (contracts/COMPATIBILITY.md §6). Fix forward instead.`,
      )
    }
  }
  for (const v of left) {
    if (v.formats === null) {
      problems.push(`${v.worker}: this rollback leaves it serving (the record does not restore it), and its version ${v.versionId} (release ${v.release ?? 'unknown'}) does not declare its format versions, so what it wrote is unknown. Restore it with the others (the whole record), or fix forward.`)
      continue
    }
    for (const [format, f] of Object.entries(v.formats)) {
      if (f.writes === null) continue
      const r = readersOf(readers, format)
      if (r.reads === null || r.reads.includes(f.writes)) continue
      problems.push(
        `${format}: ${v.worker} is left serving by this rollback (the record does not restore it), and its version ${v.versionId} (release ${v.release ?? 'unknown'}${v.serving ? ', serving now' : ''}) writes version ${f.writes}, and ${target.release} reads only ${r.reads.join(', ')}${why(r)}. ` +
          `What it wrote${v.serving ? ', and keeps writing,' : ''} would be unreadable by the Workers restored (contracts/COMPATIBILITY.md §6; review of D69, M-1). Restore ${v.worker} with them, or fix forward.`,
      )
    }
  }
  return [...new Set(problems)]
}

/**
 * contracts/COMPATIBILITY.md §6, for a rollback to the release recorded in `target`: for every
 * class, `canOpen(target.latest, newest storage written since)`. `ran` is every version of the
 * target's Workers newer than the target's own, as Cloudflare keeps them (`{ worker, versionId,
 * release, schemas }`, `schemas` from its VIZ_SCHEMAS var, null if it declares none): a superset
 * of what ran since the target, which only makes the check stricter. Pure; returns the problems.
 */
export function schemaRollbackProblems(target, ran) {
  if (!target.schemas) {
    return [`the record of ${target.release} has no schema versions (it predates them), so a rollback to it cannot be checked against contracts/COMPATIBILITY.md §6. Fix forward, or deploy that commit again (a new release, through the migration gate).`]
  }
  const problems = []
  const workersWithSchemas = new Set(Object.values(target.schemas).map((x) => x.worker))
  for (const v of ran) {
    if (!workersWithSchemas.has(v.worker)) continue
    if (v.schemas === null) {
      problems.push(`${v.worker}: version ${v.versionId} (release ${v.release ?? 'unknown'}), newer than the one being restored, does not declare its schema versions, so what it may have written is unknown. Fix forward.`)
      continue
    }
    for (const [component, ranAt] of Object.entries(v.schemas)) {
      const knows = target.schemas[component]?.latest
      if (knows === undefined) continue // the target release has no code for this class
      // canOpen (contracts/schema.ts): storage at `version` is readable by code knowing `known` iff version ≤ known or compat ≤ known.
      if (ranAt.latest <= knows || ranAt.compat <= knows) continue
      problems.push(
        `${component}: release ${v.release ?? 'unknown'} (${v.worker} version ${v.versionId}) ran schema version ${ranAt.latest}, readable from ${ranAt.compat}, ` +
          `and ${target.release} knows only up to ${knows}: that release is forward-only (migration ${ranAt.by ?? '?'}). Its objects' storage cannot be opened by ${target.release}. Fix forward instead.`,
      )
    }
  }
  return [...new Set(problems)]
}

/** The Workers of a target record whose versions carry schema versions: those its `schemas` name. */
const schemaWorkers = (target) => new Set(Object.values(target.schemas ?? {}).map((x) => x.worker))

/**
 * The Workers that write formats, whose versions a rollback judges as writers: those whose entry in
 * the target's record writes one, and those deploy/workers.json declares a `writes` source for now
 * (a record from before format versions names none, and a version uploaded since by such a Worker
 * may have written any of them). A Worker that writes no recorded format (viz-query, viz-mcp,
 * viz-gateway) is judged only as a reader.
 */
function formatWriters(target, plan) {
  const out = new Set(Object.entries(target.formats ?? {}).filter(([, f]) => Object.values(f ?? {}).some((x) => x?.writes !== null && x?.writes !== undefined)).map(([n]) => n))
  for (const w of plan.workers) if (w.formats?.writes?.length) out.add(stagedName(w.name, target.stage ?? undefined))
  return out
}

/**
 * Every kept version of each Worker in `names`, which the rollback leaves serving: those newer than
 * its version in `full` (the record before `--only`), when the record names one, else every version
 * Cloudflare keeps (a superset of what ran since the target, which only makes the check stricter);
 * its serving versions always. `{ worker, versionId, number, release, formats, serving }`.
 */
async function versionsLeftServing(full, names, now, api, stage) {
  const out = []
  for (const name of names) {
    const bound = full.workers.find((w) => w.name === name)?.versionId
    const boundNumber = bound ? ((await api.versionInfo(name, bound))?.number ?? null) : null
    const serving = new Set((now[name]?.versions ?? []).map((v) => v.version_id))
    for (const v of await api.listVersions(name)) {
      if (!serving.has(v.id) && boundNumber !== null && v.number !== undefined && v.number <= boundNumber) continue
      const info = await api.versionInfo(name, v.id)
      out.push({ worker: name, versionId: v.id, number: v.number, release: annotation(info, 'workers/tag'), formats: formatsOfVersionOrRecord(info, name, stage), serving: serving.has(v.id) })
    }
  }
  return out
}

/** Every version Cloudflare keeps of the target's Workers in `names` that is newer than the target's. */
async function versionsSince(target, api, names) {
  const out = []
  for (const w of target.workers) {
    if (!names.has(w.name) || !w.versionId) continue
    const own = await api.versionInfo(w.name, w.versionId)
    const ownNumber = own?.number ?? null
    for (const v of await api.listVersions(w.name)) {
      if (v.id === w.versionId) continue
      if (ownNumber !== null && v.number !== undefined && v.number <= ownNumber) continue
      const info = await api.versionInfo(w.name, v.id)
      out.push({ worker: w.name, versionId: v.id, number: v.number, release: annotation(info, 'workers/tag'), schemas: schemasOfVersion(info), formats: formatsOfVersionOrRecord(info, w.name, target.stage), ...secretFacts(info) })
    }
  }
  return out
}

function recordOf(manifest, live, extra = {}) {
  return {
    target: manifest.target,
    stage: manifest.stage,
    release: extra.release ?? manifest.release,
    recordedAt: new Date().toISOString(),
    ...extra,
    workers: manifest.order.map((name) => ({
      name,
      versionId: live[name]?.versions.length === 1 ? live[name].versions[0].version_id : null,
      versions: live[name]?.versions ?? [],
      migrationTag: live[name]?.migrationTag ?? null,
      release: live[name]?.release ?? null,
      run: live[name]?.run ?? null,
    })),
  }
}

/** The release serving now: the version tag of the write path's Worker (else the first that has one). */
const servingRelease = (manifest, live) => live[manifest.releaseFrom]?.release ?? manifest.order.map((n) => live[n]?.release).find(Boolean) ?? null

/** What the serving versions declare, as a record's `schemas` (for `previous.json`); null if none declares. */
function schemasOfLive(manifest, live) {
  const out = {}
  for (const name of manifest.order) for (const [component, v] of Object.entries(live[name]?.schemas ?? {})) out[component] = { worker: name, ...v }
  return Object.keys(out).length > 0 ? out : null
}

const doMode = (manifest) => ['--durable-objects-code-update-mode', manifest.durableObjectsCodeUpdate]

const clearRecord = (stage, name) => rmSync(join(GENERATED_DIR, targetName(stage), name), { force: true })

function writeRecord(stage, name, record) {
  const dir = join(GENERATED_DIR, targetName(stage))
  mkdirSync(dir, { recursive: true })
  const file = join(dir, name)
  writeFileSync(file, JSON.stringify(record, null, 2) + '\n')
  return file
}

/**
 * Cloudflare's answer when a version this run just made is not found yet (code 100146, "The
 * requested Worker version could not be found"): read-after-write, measured on Cloudflare on
 * 2026-12-10 (deploy/README.md, "Phase 2: a version not found yet"). The only error promotion retries.
 */
export const versionNotFoundYet = (e) => /\[code: 100146\]|Worker version could not be found/i.test(`${e?.out ?? ''}\n${e?.message ?? ''}`)

/** Whether `deployment` (lib/cf.mjs currentDeployment) serves `versionId` at 100%. */
const servesAt100 = (deployment, versionId) => (deployment?.versions ?? []).some((v) => v.version_id === versionId && Number(v.percentage) === 100)

const PROMOTE_API = { versionInfo, currentDeployment }

/**
 * `wrangler versions deploy <id>@100%` of a version this run just made (uploaded, or keyed by
 * ensureSecrets), within one freshness budget (lib/secrets.mjs freshBudget, VIZ_FRESH_READ_MS):
 * first read the version until the API shows it, then deploy it, and when wrangler fails with
 * 100146 (and only then), read the deployment: the version already at 100% is success (the failed
 * attempt took effect; nothing is deployed again), otherwise deploy again with backoff until the
 * budget is spent. Any other error is thrown at once; so is 100146 once the budget is spent.
 */
export async function deployFresh(manifest, step, versionId, message, { api = PROMOTE_API, run = wrangler } = {}) {
  const budget = freshBudget()
  const deadline = Date.now() + budget
  const info = await readFresh(api, step.name, versionId, (x) => Boolean(x), { deadline, onWait: (_, ms, n) => log(`  ${step.name}: version ${versionId} not readable yet (read ${n}; Cloudflare read-after-write); reading again in ${ms} ms`) })
  if (!info) throw new Error(`${step.name}: version ${versionId}, which this run made, was not readable after ${budget} ms (VIZ_FRESH_READ_MS), so it was not deployed`)
  const args = ['versions', 'deploy', `${versionId}@100%`, '--config', join(REPO_ROOT, step.config), '--yes', '--message', message, ...doMode(manifest)]
  const last = await untilFresh(
    async () => {
      try {
        await run(args, { label: step.name })
        return { done: true }
      } catch (e) {
        if (!versionNotFoundYet(e)) throw e
        if (servesAt100(await api.currentDeployment(step.name), versionId)) {
          log(`  ${step.name}: versions deploy of ${versionId} answered 100146 (not found), but it serves at 100%: the attempt took effect; not deployed again`)
          return { done: true }
        }
        return { done: false, error: e }
      }
    },
    (r) => r.done,
    { deadline, onWait: (_, ms, n) => log(`  ${step.name}: versions deploy of ${versionId} failed with Cloudflare 100146 (version not found yet, attempt ${n}); deploying again in ${ms} ms (budget ${budget} ms)`) },
  )
  if (!last.done) {
    last.error.message += `: Cloudflare still answered 100146 (version ${versionId} not found) after ${budget} ms (VIZ_FRESH_READ_MS)`
    throw last.error
  }
}

/**
 * Cloudflare's answer about a Worker this run just made (code 10007, "This Worker does not exist on your account"): `wrangler
 * deploy` made it and uploaded its version, and Cloudflare does not know it yet when wrangler asks for the next step. Seen on
 * Cloudflare at first deployments (deploy/README.md, "Phase 2: a Worker not found yet").
 */
export const workerNotFoundYet = (e) => /\[code: 10007\]|This Worker does not exist on your account/i.test(`${e?.out ?? ''}\n${e?.message ?? ''}`)

/**
 * `wrangler deploy` of a Worker that goes out that way in phase 2 (new, or with a migration). When the Worker did not exist
 * before this run and Cloudflare answers 10007, the whole command runs again: the version is there, but its routes, crons and
 * queue consumers may not be. Within one freshness budget, counted from the first such answer (the command alone takes longer
 * than the default budget). Any other error is thrown at once, and so is 10007 for a Worker that existed.
 */
export async function deployNew(step, args, { run = wrangler } = {}) {
  const budget = freshBudget()
  const attempt = async () => {
    try {
      return { result: await run(args, { label: step.name }) }
    } catch (e) {
      if (step.exists || !workerNotFoundYet(e)) throw e
      return { error: e }
    }
  }
  let last = await attempt()
  if (last.error) {
    log(`  ${step.name}: Cloudflare does not know this Worker yet, right after making it (10007); running wrangler deploy again (budget ${budget} ms)`)
    last = await untilFresh(attempt, (x) => !x.error, { deadline: Date.now() + budget, onWait: (_, ms, n) => log(`  ${step.name}: still 10007 (attempt ${n + 1}); wrangler deploy again in ${ms} ms`) })
  }
  if (last.error) {
    last.error.message += `: Cloudflare still answered 10007 (it does not know ${step.name}, which this run made) after ${budget} ms (VIZ_FRESH_READ_MS)`
    throw last.error
  }
  return last.result
}

/** Applies a Worker's triggers: routes, custom domain, crons, queue consumers. They belong to the Worker, not to a version. */
const applyTriggers = (step) => wrangler(['triggers', 'deploy', '--config', join(REPO_ROOT, step.config)], { label: step.name })

/** How long to wait before each further attempt to put a Worker back: 1, 2 and 4 s with the default budget, 6, 12 and 24 s in deploy.sh. */
const restorePauses = () => [0.1, 0.2, 0.4].map((part) => Math.round(part * freshBudget()))

/**
 * Puts each Worker back to its recorded version. A step that fails is tried again: one that is given up leaves a mix of two
 * releases, and the same version at 100% twice does no harm.
 */
async function restore(manifest, workers, reason) {
  // Callers first: an older callee never serves a newer caller.
  for (const w of [...workers].reverse()) {
    if (!w.versionId) {
      log(`  ${w.name}: no single previous version recorded; left as it is`)
      continue
    }
    log(`  ${w.name}: back to ${w.versionId}`)
    const args = ['versions', 'deploy', `${w.versionId}@100%`, '--name', w.name, '--yes', '--message', `rollback: ${reason}`.slice(0, 100), ...doMode(manifest)]
    for (const pause of [...restorePauses(), null]) {
      try {
        await wrangler(args, { label: w.name })
        break
      } catch (e) {
        if (pause === null) throw e
        log(`  ${w.name}: that failed (${e.message}); again in ${pause} ms`)
        await sleep(pause)
      }
    }
  }
}

/** The vars of a manifest Worker's generated config (what its versions are uploaded with). */
const varsOfGenerated = (w) => readJsonc(join(REPO_ROOT, w.config)).vars ?? {}
/** A manifest Worker's generated config. */
const configOfGenerated = (w) => readJsonc(join(REPO_ROOT, w.config))

/** A manifest configured with --ids-optional has placeholder ids: never deployed (D70's gate needs allocated ids). */
const idsOptionalProblems = (manifest) => (manifest.idsOptional === true ? [`the manifest was configured with --ids-optional: its KV and Rate Limiting namespace ids are placeholders, so it is not deployed. Run deploy/resources.mjs ensure, then deploy/configure.mjs without --ids-optional`] : [])

/**
 * D70's gate on the generated key, up front: refusals for each key this release would put (create or
 * rotate) on a Worker whose generated config lacks its rate limits. A key that is kept is not refused.
 */
const keyGateRefusals = (gate, planned) => gate.filter((g) => planned.some((p) => p.worker === g.worker && p.name === g.name && p.action !== 'keep')).map((g) => g.problem)

/** What the record says of each Worker with an OAuth gate (D70): its bindings' ids, and whether a stage left them out as asked. */
const oauthOfManifest = (manifest) =>
  manifest.order.map((n) => manifest.workers.find((w) => w.name === n)).filter((w) => w?.oauth).map((w) => ({ worker: w.name, ratelimits: w.oauth.ratelimits, withoutRateLimits: w.oauth.withoutRateLimits === true, public: w.oauth.public === true }))

/**
 * The Workers a deploy reads the live state of: this release's, every other Worker of the manifest
 * (one not deployed here keeps serving, and reading: review of D69, M-1 and m-3), and every Worker a
 * rollback floor names.
 */
const liveNames = (manifest, rules) => [...new Set([...manifest.order, ...manifest.workers.map((w) => w.name), ...rules.flatMap((r) => [r.writer, ...r.floors.map((f) => f.worker)])])]

export async function deploy({ stage, ackText = '', rotateText = '', appStageOverride = '', appStageEvidence = APP_STAGE_EVIDENCE }) {
  const manifest = loadManifest(stage)
  const release = manifest.release
  const tag = release.slice(0, 40)
  const message = `viz ${release}`.slice(0, 100)
  // Unique to this run: on every version it uploads (VIZ_DEPLOY_RUN), so a version another run of
  // the same release uploaded is told apart from this run's (review of D53, m-11).
  const run = newRunId()
  const runVar = ['--var', `${RUN_VAR}:${run}`]
  const workersPlan = loadWorkersPlan()
  const rules = floorRules(workersPlan, stage)
  clearRecord(stage, 'failed.json')
  const before = await liveState(liveNames(manifest, rules), stage)
  // What this deploy goes back to if it fails: what serves now, or the last good release when that is something else (lib/good.mjs).
  const { previous, was } = await settlePrevious({ manifest, stage, before, plan: workersPlan })
  const previousFile = writeRecord(stage, 'previous.json', previous)
  const plan = planRelease(manifest, before, parseAcks(ackText))
  const taken = await takenAway(manifest, before, stage, parseAcks(ackText))
  const floors = await floorDeployProblems(rules, manifest, before, FLOOR_API, varsOfGenerated)
  const forwardOnly = forwardOnlyOver(manifest, before, was, floors)
  const specs = secretsOfManifest(manifest)
  const rotate = parseRotate(rotateText)
  const secretsBefore = await secretsNow(specs, before, SECRET_API)
  const planned = planSecrets(secretsBefore, rotate, plan.steps)
  const gate = keyGateProblems(manifest, configOfGenerated)
  const domains = customDomainProblems(manifest, configOfGenerated, await domainsNow(manifest, listCustomDomains))
  log(`run ${run}`)
  printPlan(manifest, plan, planned, before, taken)
  for (const f of forwardOnly) log(`  FORWARD-ONLY: ${f.why}`)
  sayWhereBack(previous, plan, forwardOnly)
  const refusals = [...idsOptionalProblems(manifest), ...plan.problems, ...lossProblems(taken, stage), ...floors.problems, ...rotateProblems(rotate, specs), ...keyGateRefusals(gate, planned), ...domains]
  // The web app (D74): the build staged for this release, judged again here, whatever configure.mjs judged.
  refusals.push(...appProblems(manifest, loadWorkersPlan()))
  // The first production release with the app: a stage went before it, or the owner says why not (review of D74, M-2).
  const appStage = appStageProblems(manifest, before, loadWorkersPlan(), { override: appStageOverride, evidenceFile: appStageEvidence })
  for (const n of appStage.notes) log(`  ${n}`)
  refusals.push(...appStage.problems)
  if (refusals.length) {
    log('\nrelease: REFUSED before uploading or promoting anything:')
    for (const p of refusals) log(`  - ${p}`)
    log('  See deploy/README.md, "Durable Object migrations", "What a release takes away", "Rollback floors", "Worker secrets the deploy generates", "Rate limits in front of OAuth", "Hostnames" and "The web app".')
    return { exit: EXIT_REFUSED, plan }
  }
  const secretActions = []
  const withSecrets = (step, versionId) => {
    const mine = specs.filter((s) => s.worker === step.name)
    if (mine.length === 0) return null
    // `deployed`: the version wrangler deploy made in phase 2 serves already, so a refusal there comes after promotion (m-5).
    return ensureSecrets({ worker: step.name, versionId, specs: mine, now: secretsBefore, rotate, release, run, tag, message, api: SECRET_API, deployed: step.via === 'deploy', gate, log })
  }

  // Phase 1: upload (or, where a version cannot be uploaded, bundle). Nothing serves yet.
  log('\nphase 1: upload')
  const uploaded = {}
  try {
    for (const step of plan.steps) {
      if (step.via === 'versions') {
        const r = await wrangler(['versions', 'upload', '--config', join(REPO_ROOT, step.config), '--tag', tag, '--message', message, ...runVar], { label: step.name })
        uploaded[step.name] = versionIdFrom(r, 'version-upload')
        log(`  ${step.name}: uploaded ${uploaded[step.name]} (serving nothing yet)`)
        // Generated secrets go on the upload, still serving nothing; phase 2 promotes the keyed version.
        const s = await withSecrets(step, uploaded[step.name])
        if (s) {
          secretActions.push(...s.actions)
          uploaded[step.name] = s.versionId
        }
      } else {
        await wrangler(['deploy', '--dry-run', '--config', join(REPO_ROOT, step.config), '--outdir', join(GENERATED_DIR, targetName(stage), 'dry-run', step.name)], { label: step.name, quiet: true })
        log(`  ${step.name}: bundled; goes out with wrangler deploy in phase 2 (${step.migration ? `migration ${step.migration.from ?? '(none)'} → ${step.migration.to}` : 'new Worker'})`)
      }
    }
  } catch (e) {
    if (!(e instanceof SecretRefused)) {
      const mix = previous.from === 'last-good' && previous.rollback.possible
      if (mix) log(`\n  Nothing of this run serves. What serves is still what this run found, not a release that passed: to put release ${previous.release} back, node deploy/release.mjs rollback${stage ? ` --stage ${stage}` : ''} --record ${relative(REPO_ROOT, previousFile)}`)
      failed(stage, { release, at: null, again: false, summary: `FAILED while uploading, before anything was promoted: what served before still serves${mix ? `, which is not a release that passed (see above for how to put ${previous.release} back)` : ''}` })
      throw e
    }
    log(`\nrelease: REFUSED in phase 1, before promoting anything (uploaded versions serve nothing):\n  - ${e.message}`)
    return { exit: EXIT_REFUSED, plan }
  }

  // Phase 2: promote, callees first.
  log('\nphase 2: promote')
  const promoted = []
  let at = null
  let migrationApplied = false
  try {
    for (const step of plan.steps) {
      at = step.name
      if (step.via === 'versions') {
        await deployFresh(manifest, step, uploaded[step.name], message)
        // It serves from here on, also when its triggers cannot be applied: it is one of those that go back then.
        promoted.push(step.name)
        await applyTriggers(step)
        log(`  ${step.name}: ${uploaded[step.name]} at 100%`)
      } else {
        const r = await deployNew(step, ['deploy', '--config', join(REPO_ROOT, step.config), '--tag', tag, '--message', message, ...doMode(manifest), ...runVar])
        uploaded[step.name] = versionIdFrom(r, 'deploy')
        if (step.migration) migrationApplied = true
        log(`  ${step.name}: deployed ${uploaded[step.name]}${step.migration ? ` with migration ${step.migration.to}` : ''}`)
        // A new (or migrating) Worker had no version to put a secret on in phase 1: put it on the
        // version just deployed and deploy the keyed one, before any later Worker (the gateway) is promoted.
        const s = await withSecrets(step, uploaded[step.name])
        if (s) {
          secretActions.push(...s.actions)
          if (s.versionId !== uploaded[step.name]) {
            await deployFresh(manifest, step, s.versionId, message)
            uploaded[step.name] = s.versionId
            log(`  ${step.name}: ${s.versionId} (with its generated secrets) at 100%`)
          }
        }
        promoted.push(step.name)
      }
    }
  } catch (e) {
    // A step can fail after Cloudflare did what it asked: the version serves, or the migration is in force. Cloudflare says so;
    // where it cannot be asked, a migration counts as applied.
    const step = plan.steps.find((s) => s.name === at)
    const there = await liveState([at], stage).then((l) => l[at], () => null)
    if (!promoted.includes(at) && there?.versions.some((v) => v.version_id === uploaded[at])) promoted.push(at)
    if (step.migration && there?.migrationTag !== step.migration.from) migrationApplied = true
    // A refusal here (SecretRefused, on a Worker that went out with wrangler deploy) is a failure in phase 2: exit 1 (review of D69, m-5).
    log(`\nrelease: ${e instanceof SecretRefused ? 'REFUSED in phase 2, after promotion began (exit 1)' : 'promotion failed'} at ${at}: ${e.message}`)
    // Cloudflare had not caught up with this run's own work: nothing is wrong with the release, and a new commit would not help.
    const again = workerNotFoundYet(e) || versionNotFoundYet(e)
    const remedy = again ? 'Nothing is wrong with the release: Cloudflare did not find in time what this run had just made. Run the same command again.' : 'Fix forward: push a commit that repairs the release; see deploy/README.md, "When a deploy fails".'
    let end = 'nothing was put back'
    // A Worker promoted for which this release is forward-only (a schema its objects may have
    // migrated, a format version it may have written) cannot be put back under the previous release.
    const crossed = forwardOnly.filter((f) => promoted.includes(f.worker))
    if (migrationApplied) {
      log('  A Durable Object migration has been applied, so nothing is rolled back (migrations are forward-only).')
      log(`  ${remedy}`)
    } else if (crossed.length) {
      log(`  This release is forward-only for what was promoted (${crossed.map((f) => f.why).join('; ')}), so nothing is rolled back: the previous release could not read it.`)
      log(`  ${remedy}`)
    } else {
      if (previous.from === 'last-good') end = await putBackGood({ stage, previous, release })
      else if (promoted.length) {
        // A Worker whose generated secret this release created or rotated stays: restoring it would
        // serve without the key, or be refused by Cloudflare (10220) midway (measured, S9). It is a
        // callee of what is put back, newer than its callers: the skew COMPATIBILITY.md allows.
        const keyed = new Set(secretActions.filter((a) => a.action !== 'kept').map((a) => a.worker))
        for (const name of promoted.filter((n) => keyed.has(n))) log(`  ${name}: left on this release's version: its generated secret was ${secretActions.find((a) => a.worker === name).action} by it`)
        for (const name of promoted.filter((n) => previous.absent.includes(n))) log(`  ${name}: did not exist before this release; left as it is`)
        const back = promoted.filter((n) => !keyed.has(n) && !previous.absent.includes(n))
        if (back.length) {
          log(`  rolling back what was promoted (${back.join(', ')}) to the previous release`)
          try {
            await restore(manifest, previous.workers.filter((w) => back.includes(w.name)), `promotion of ${release} failed`)
            end = `${back.join(', ')} put back to release ${previous.release}`
          } catch (x) {
            log(`  ${x.message}`)
            end = `${back.join(', ')} could NOT all be put back to release ${previous.release} (see above)`
          }
        }
      }
      if (again) log(`  ${remedy}`)
    }
    failed(stage, { release, at, again, summary: `${again ? 'STOPPED' : 'FAILED'} at ${at}${again ? ', which Cloudflare did not find right after this run made it. RUN THE SAME COMMAND AGAIN' : ' (see above)'}; ${end}` })
    throw e
  }
  // Every Worker was promoted, and to what is known. A read that fails here must not end the deploy: nothing would check the
  // release, nor put the one before it back, and nobody would say what serves.
  const after = await liveState(manifest.order, stage).catch((e) => {
    log(`  WARNING: what serves could not be read after the last promotion (${e.message}). The record says what this run promoted; the smoke test checks it`)
    return Object.fromEntries(plan.steps.map((s) => [s.name, { exists: true, versions: [{ version_id: uploaded[s.name], percentage: 100 }], migrationTag: s.migration?.to ?? before[s.name]?.migrationTag ?? null, release: tag, run }]))
  })
  const record = recordOf(manifest, after, {
    kind: 'release',
    previousRelease: previous.release,
    // What an automatic rollback goes back to, or why there is none (previous.json has the versions).
    rollback: { ...previous.rollback, to: previous.rollback.possible ? previous.release : null, from: previous.from, recorded: Boolean(previous.good), passed: passedAt(previous) },
    migrations: plan.migrations.map((s) => ({ worker: s.name, from: s.migration.from, to: s.migration.to })),
    // contracts/COMPATIBILITY.md §6: what each class's code knows, and whether no rollback may cross this release.
    schemas: schemasOfManifest(manifest),
    // The same for formats: the version each Worker writes and, completely, the versions it reads (D69; review of D69, M-1).
    formats: formatsOfManifest(manifest),
    formatsComplete: true,
    forwardOnly: forwardOnly.length > 0,
    forwardOnlyBecause: forwardOnly,
    // Rollback floors a writer's switch raises (D64, D69): what each rule saw.
    floors: floors.seen,
    via: Object.fromEntries(plan.steps.map((s) => [s.name, s.via])),
    // Generated secrets, by name: kept, created or rotated, and on which version. Never a value.
    secrets: secretActions.map(({ worker, name, action, versionId }) => ({ worker, name, action, versionId })),
    // The VIZ_DEPLOY_RUN every version this run uploaded carries.
    run,
    // D70: viz-control's Rate Limiting bindings (ids), and whether a stage left them out as asked (--oauth-without-rate-limits).
    oauth: oauthOfManifest(manifest),
    oauthWithoutRateLimits: manifest.oauthWithoutRateLimits === true,
    // D74: the web app's build (its hash, its document, its files and those kept from earlier builds), or that a stage went without it (--without-app).
    app: appOfManifest(manifest),
    withoutApp: manifest.withoutApp === true,
    // M-2 of the review of D74: for the first production release with the app, the stage that went before it, or the owner's override.
    appStage: appStage.record,
  })
  for (const w of record.workers) if (w.versionId !== uploaded[w.name]) log(`  warning: ${w.name} serves ${w.versionId}, expected ${uploaded[w.name]}`)
  const file = writeRecord(stage, 'release.json', record)
  writeRecord(stage, `release-${release}.json`, record)
  summary(record, previous)
  log(`\nrelease: ${release} promoted. Record: ${file}; previous: ${previousFile}`)
  return { exit: 0, record, previous, plan }
}

const CLOUDFLARE = { liveState, versionInfo, listVersions, restore: (...a) => restore(...a), readGood, writeGood }

/** The Worker the public asks: a release without it has never served (deploy/workers.json `public`; else the last in order). */
const frontOf = (manifest) => manifest.workers.find((w) => w.public)?.name ?? manifest.order.at(-1)

/** The live state (`liveState`) of a record's Workers once each serves its recorded version. `info`: those versions, as Cloudflare lists them. */
const stateAfter = (record, info, stage) => Object.fromEntries(record.workers.map((w) => [w.name, { exists: true, migrationTag: w.migrationTag ?? null, versions: [{ version_id: w.versionId, percentage: 100 }], ...stateOfVersion(info[w.name], w.name, stage) }]))

/**
 * What a deploy goes back to if it fails (lib/good.mjs): `previous`, the record for previous.json, and `was`, what the
 * restored versions say of themselves when they are not the ones serving now (null otherwise).
 *
 * `previous.from`: `serving` (what serves now) or `last-good` (the record in R2). `previous.good`: when that release passed,
 * or null when nothing says it did. `previous.rollback`: `{ possible, why }`: whether every version it names is still there
 * and may be restored over what has run since, judged now by the same checks as a rollback; `why` says why not.
 * `previous.says`: what a person should know about it.
 */
async function settlePrevious({ manifest, stage, before, plan, api = CLOUDFLARE }) {
  const good = await api.readGood(plan, stage)
  const { candidates, passed, says } = previousCandidates({ order: manifest.order, front: frontOf(manifest), live: before, good })
  // formatsComplete: each entry is what that version declared (with lib/formats.mjs ANY where its declaration was incomplete).
  const serving = recordOf(manifest, before, { release: servingRelease(manifest, before), kind: 'previous', schemas: schemasOfLive(manifest, before), formats: formatsOfLive(manifest, before), formatsComplete: true, app: appOfLive(manifest, before) })
  // A Worker this release brings is not part of the one before it: a rollback leaves it where it is.
  serving.absent = serving.workers.filter((w) => !before[w.name]?.exists).map((w) => w.name)
  serving.workers = serving.workers.filter((w) => before[w.name]?.exists)
  const refused = []
  for (const from of candidates) {
    const record = { ...(from === 'serving' ? { ...serving, good: passed ? good.record.good : null } : good.record), kind: 'previous', from }
    const { problems, targetInfo } = await rollbackProblems({ stage, full: record, now: before, plan, api })
    if (problems.length) {
      refused.push(`${from === 'serving' ? `release ${record.release}, which serves now,` : `release ${record.release}, the last that passed (${goodWords(record)}),`} cannot be put back: ${problems.join('; ')}`)
      continue
    }
    const was = from === 'serving' ? null : stateAfter(record, targetInfo, stage)
    return { previous: { ...record, says: [...says, ...refused], rollback: { possible: true, why: [] } }, was }
  }
  // Neither may be restored whole. Where what serves is one whole release, a promotion that fails still puts the Workers it had
  // promoted back to it: they served it seconds before, and the alternative is a mix.
  const from = candidates.includes('serving') ? 'serving' : (candidates[0] ?? 'serving')
  const record = from === 'last-good' ? good.record : serving
  return { previous: { ...record, kind: 'previous', from, good: record.good ?? null, says, rollback: { possible: false, why: refused.length ? refused : says } }, was: null }
}

/** Why this release is forward-only: over what serves now, and over what a rollback would restore when that is something else (`was`). */
const forwardOnlyOver = (manifest, live, was, floors) =>
  [...forwardOnlyReasons(manifest, live), ...(was ? forwardOnlyReasons(manifest, { ...live, ...was }) : []), ...floors.forwardOnly].filter((f, i, all) => all.findIndex((x) => x.why === f.why) === i)

/** Before anything is uploaded: what this deploy goes back to if it fails, or that nothing would be put back, and why. */
function sayWhereBack(previous, plan, forwardOnly) {
  const why = [
    ...(previous.rollback.possible ? [] : previous.rollback.why),
    ...(plan.migrations.length ? [`this release applies Durable Object migrations (${plan.migrations.map((s) => `${s.name} ${s.migration.from ?? '(none)'} → ${s.migration.to}`).join(', ')}), which nothing goes back across`] : []),
    ...(forwardOnly.length ? [`this release is forward-only (${forwardOnly.length === 1 ? 'reason' : `${forwardOnly.length} reasons`} above)`] : []),
  ]
  if (why.length) {
    log('  NO AUTOMATIC ROLLBACK: if this release fails its smoke test, it stays:')
    for (const w of why) log(`    - ${w}`)
    if (process.env.GITHUB_ACTIONS) log(`::warning title=No automatic rollback::If this release fails its smoke test, it stays: ${why.join('; ')}`)
    return
  }
  log(`  if this deploy fails, it goes back to release ${previous.release} (${previous.good ? goodWords(previous) : 'it serves now'})`)
  for (const s of previous.says) log(`    ${s}`)
  // What serves may be a release that stayed without passing, and this one its repair, or the same again (deploy.sh says so then too).
  if (previous.from === 'last-good') log('    a smoke test that fails undoes this release; if it is a repair that needs time, start the workflow by hand with no_automatic_rollback (from a shell: VIZ_NO_ROLLBACK=1)')
  if (previous.from === 'last-good' && process.env.GITHUB_ACTIONS) log(`::warning title=What serves is not the last good release::${previous.says.join('; ')}. If this deploy fails, release ${previous.release} is put back; no_automatic_rollback keeps this one whatever its smoke test finds`)
}

/**
 * After a promotion that failed over something other than the last good release: what served before this run is not worth going
 * back to, so every Worker goes back to the last good release, not only those this run promoted. Returns how it ended, in words.
 */
async function putBackGood({ stage, previous, release }) {
  if (!previous.rollback.possible) {
    log(`  Nothing is put back: ${previous.rollback.why.join('; ')}`)
    return 'nothing was put back'
  }
  log(`  putting every Worker back to release ${previous.release}, the last good one (${goodWords(previous)})`)
  try {
    const r = await rollback({ stage, record: previous, reason: `promotion of ${release} failed` })
    if (r.exit === 0) return `release ${previous.release} was put back`
  } catch (e) {
    log(`  ${e.message}`)
  }
  return `release ${previous.release} could NOT be put back (see above)`
}

/** Why a deploy failed, in one line, for deploy.sh's summary. */
function failed(stage, what) {
  writeRecord(stage, 'failed.json', { v: 1, recordedAt: new Date().toISOString(), ...what })
}

/**
 * The record restricted to the Workers `only` names (`--only`, comma or space separated; production
 * or deployed names): the others keep what serves now, and are judged as they serve. Unknown names
 * are refused, not ignored.
 */
export function restrictRecord(full, only, stage) {
  const asked = String(only ?? '').split(/[\s,;]+/).filter(Boolean)
  if (asked.length === 0) return full
  const names = asked.map((n) => (full.workers.some((w) => w.name === n) ? n : stagedName(n, stage ?? undefined)))
  const unknown = names.filter((n) => !full.workers.some((w) => w.name === n))
  if (unknown.length) throw new Error(`--only names ${unknown.join(', ')}, which the record of ${full.release} does not have (it has ${full.workers.map((w) => w.name).join(', ')})`)
  return { ...full, workers: full.workers.filter((w) => names.includes(w.name)) }
}

/**
 * Why a rollback to `full` (restricted to `only`) may not be done over what the account holds now; empty when it may.
 * Changes nothing. `now`: the live state of every Worker concerned, when the caller has read it.
 * Returns `{ target, now, targetInfo, problems }` (`targetInfo`: each recorded version as Cloudflare lists it).
 */
async function rollbackProblems({ stage, full, only = '', acceptSecretLoss = '', plan, now, api }) {
  const target = restrictRecord(full, only, stage)
  const names = target.workers.map((w) => w.name)
  const rules = floorRules(plan, stage)
  // Every Worker of the deployment and every Worker a floor rule names too: one the record does not
  // restore keeps what serves now, and is judged as it serves (formats: review of D69, M-1; floors).
  now ??= await api.liveState([...new Set([...names, ...deploymentNames(plan, stage), ...rules.flatMap((r) => r.floors.map((f) => f.worker))])], stage)
  const problems = []
  const targetInfo = {}
  for (const w of target.workers) {
    if (!w.versionId) problems.push(`${w.name}: the record has no single version to restore`)
    else if ((now[w.name]?.migrationTag ?? null) !== (w.migrationTag ?? null)) {
      problems.push(`${w.name}: the release being restored ran under Durable Object migration ${w.migrationTag ?? '(none)'}, and ${now[w.name]?.migrationTag ?? '(none)'} is in force now. Cloudflare does not roll back across a class lifecycle change and migrations are forward-only: fix forward instead.`)
    } else if (!(targetInfo[w.name] = await api.versionInfo(w.name, w.versionId))) problems.push(`${w.name}: version ${w.versionId} no longer exists (Cloudflare keeps the 100 most recent)`)
  }
  if (problems.length === 0) {
    const fw = formatWriters(target, plan)
    // Generated secrets (D53; measured on Cloudflare, S9): the Workers that carry one.
    const specs = GENERATED_SECRETS.map((sp) => ({ ...sp, worker: stagedName(sp.worker, stage), canonical: sp.worker })).filter((sp) => names.includes(sp.worker))
    const ran = await versionsSince(target, api, new Set([...schemaWorkers(target), ...fw, ...specs.map((sp) => sp.worker)]))
    // A key the restored version lacks, or a rotation since it: refused before anything is moved.
    problems.push(...secretRollbackProblems({ target, targetInfo, ran: ran.filter((v) => specs.some((sp) => sp.worker === v.worker)), specs, accept: parseRotate(acceptSecretLoss) }))
    // Schema versions (contracts/COMPATIBILITY.md §6): no class's storage may be newer than the target can open.
    problems.push(...schemaRollbackProblems(target, ran.filter((v) => schemaWorkers(target).has(v.worker))))
    // Format versions (§6, D69): the restored Workers read every format version written since the
    // target, and every one that the Workers this rollback leaves serving wrote and write (M-1).
    const left = await versionsLeftServing(full, [...fw].filter((n) => !names.includes(n) && now[n]?.exists), now, api, stage)
    problems.push(...formatRollbackProblems(target, ran.filter((v) => fw.has(v.worker)), { left }))
    // Rollback floors (D64, D69): no reader below its floor under a writer whose switch was on.
    problems.push(...(await floorRollbackProblems(rules, target, now, api)))
  }
  return { target, now, targetInfo, problems }
}

/** The names of every Worker of a deployment (deploy/workers.json). */
const deploymentNames = (plan, stage) => plan.workers.map((w) => stagedName(w.name, stage))

export async function rollback({ stage, recordFile, record, reason = 'requested', acceptSecretLoss = '', only = '', api = CLOUDFLARE }) {
  const plan = loadWorkersPlan()
  const manifest = { durableObjectsCodeUpdate: plan.durable_objects_code_update }
  // A record from before format records reads what its release's sources declare, where deploy/records/ has them (M2-1).
  const full = withRecordedFormats(record ?? JSON.parse(readFileSync(recordFile, 'utf8')), stage)
  if ((full.stage ?? null) !== (stage ?? null)) throw new Error(`the record is for ${full.target}, not ${targetName(stage)}`)
  const { target, now, targetInfo, problems } = await rollbackProblems({ stage, full, only, acceptSecretLoss, plan, api })
  const names = target.workers.map((w) => w.name)
  if (problems.length) {
    log(`rollback to ${target.release}: REFUSED, nothing changed:`)
    for (const p of problems) log(`  - ${p}`)
    return { exit: EXIT_REFUSED, problems }
  }
  log(`rollback to ${target.release} (${reason}), callers first:`)
  const leaves = deploymentNames(plan, stage).filter((n) => now[n]?.exists && !names.includes(n))
  if (leaves.length) log(`  left as they serve (${only.trim() ? 'not asked for' : `not part of ${target.release}`}): ${leaves.join(', ')}`)
  // The web app comes back with its Worker's version (a version holds its own static assets): say which build, or none (D74).
  const appName = appWorker(plan)?.worker.name
  const appNotes = target.workers
    .filter((w) => appName && stagedName(appName, stage) === w.name)
    .map((w) => ({ worker: w.name, build: appOfVersion(targetInfo[w.name]), was: now[w.name]?.app ?? null }))
  for (const a of appNotes) {
    if (a.build === null && a.was !== null) log(`  NOTE: ${a.worker} goes back to a version WITHOUT the web app (it serves build ${a.was.slice(0, 12)} now): every page and asset path answers 404 until a release with the app serves again; the API is not affected. Pages already open keep working until they load another chunk or are reloaded.`)
    else if (a.build !== a.was) log(`  note: ${a.worker} goes back to web app build ${a.build?.slice(0, 12) ?? 'none'} (it serves ${a.was?.slice(0, 12) ?? 'none'} now). A page opened under the newer build gets 404 for a chunk it has not loaded yet, until it is reloaded.`)
  }
  await api.restore(manifest, target.workers, `${reason}; to ${target.release}`)
  const after = await api.liveState([...new Set([...names, ...deploymentNames(plan, stage)])], stage).catch((e) => {
    log(`  WARNING: what serves could not be read after the last Worker was put back (${e.message}). The record says what this rollback restored`)
    return { ...now, ...stateAfter(target, targetInfo, stage) }
  })
  const all = deploymentNames(plan, stage).filter((n) => after[n]?.exists)
  // `full` passed as the set of its Workers: whatever leaves another version beside them has not.
  const whole = all.every((n) => after[n].versions.length === 1 && after[n].versions[0].version_id === full.workers.find((w) => w.name === n)?.versionId)
  const passed = whole ? passedAt(full) : null
  const done = { ...recordOf({ ...target, order: names }, after, { kind: 'rollback', release: target.release, reason, schemas: target.schemas, formats: target.formats ?? null, formatsComplete: target.formatsComplete === true, app: appNotes.map(({ worker, build }) => ({ worker, build })), passed, answers: after[stagedName(plan.workers.find((w) => w.public).name, stage)]?.release ?? null }), target: target.target, stage: target.stage }
  writeRecord(stage, 'rollback.json', done)
  summary(done, null)
  await keepRestored({ plan, stage, full, order: all, after, passed, reason, api })
  return { exit: 0, record: done }
}

/**
 * After a rollback, the whole set serving now is what the next deploy goes back to if it fails: somebody chose it over what
 * served before. Its Workers include those the rollback left alone (`--only`, or one the record did not have). Where they carry
 * several releases it is recorded as that mix, not as one of them. `passed`: when this very set passed, or null.
 */
async function keepRestored({ plan, stage, full, order, after, passed, reason, api }) {
  if (!api.writeGood) return
  const set = { order }
  const releases = [...new Set(order.map((n) => after[n].release ?? null))]
  const release = releases.length > 1 ? `mix (${servingWords(after, order)})` : (releases[0] ?? full.release)
  const record = { ...recordOf({ target: full.target, stage: full.stage, order }, after, { release, schemas: schemasOfLive(set, after), formats: formatsOfLive(set, after), formatsComplete: true, app: appOfLive(set, after) }) }
  const split = record.workers.filter((w) => !w.versionId)
  if (split.length) return void log(`  not kept as the last good release: ${split.map((w) => w.name).join(', ')} serves more than one version`)
  await keepGood(plan, stage, record, { because: 'rollback', reason, passed }, `Run the rollback again`, api)
}

/** Writes the last good release (lib/good.mjs). Returns whether it was kept: a failure is said, with `remedy`, and fails nothing. */
async function keepGood(plan, stage, record, good, remedy, api = CLOUDFLARE) {
  try {
    await api.writeGood(plan, stage, record, good)
    log(`release ${record.release} is kept as the last good release: a deploy that fails goes back to it`)
    return true
  } catch (e) {
    const said = `release ${record.release} could not be kept as the last good release (${e.message}). Until it is, a deploy that fails may go back to an older one. ${remedy}`
    log(`WARNING: ${said}`)
    if (process.env.GITHUB_ACTIONS) log(`::warning title=The last good release was not recorded::${said.replace(/\s+/g, ' ')}`)
    return false
  }
}

/**
 * `release.mjs passed`: the release deployed last passed its smoke test, so it is what the next deploy goes back to if it
 * fails. Reads generated/<target>/release.json and smoke.json, and refuses when that smoke test failed or was of another release.
 */
export async function passed({ stage, api = CLOUDFLARE }) {
  const dir = join(GENERATED_DIR, targetName(stage))
  const read = (name) => JSON.parse(readFileSync(join(dir, name), 'utf8'))
  const record = read('release.json')
  const smoke = read('smoke.json')
  if (smoke.ok !== true || smoke.expected !== record.release) throw new Error(`the last smoke test here ${smoke.ok === true ? `was of release ${smoke.expected ?? '(not said)'}` : 'failed'}, so release ${record.release} is not kept as the last good release`)
  const checked = (x) => (x === undefined || x === null || x === 'skipped' ? 'not checked' : x.ok === true ? 'passed' : 'failed')
  const good = { because: 'smoke', at: smoke.at, data: checked(smoke.data), app: checked(smoke.web), docs: checked(smoke.docs), hosts: checked(smoke.hosts) }
  const at = `deploy/generated/${targetName(stage)}`
  const remedy = `To record it: node deploy/release.mjs passed${stage ? ` --stage ${stage}` : ''}, with this run's release.json and smoke.json in ${at}/ (after a run of the workflow both are in its artifact release-${record.release})`
  return { exit: (await keepGood(loadWorkersPlan(), stage, record, good, remedy, api)) ? 0 : 1 }
}

/** What this release takes from the Workers that serve (lib/losses.mjs), asked of Cloudflare now. */
async function takenAway(manifest, live, stage, acks) {
  const there = manifest.order.filter((n) => live[n]?.exists)
  for (const n of there) if (live[n].bindings === null) log(`  ${n}: Cloudflare did not show the version that serves, so what this release takes from it is not known`)
  return losses(manifest, live, await attachedNow(there, stage), configOfGenerated, acks)
}

/** The refusals: every loss nobody has said is meant. */
const lossProblems = (taken, stage) => taken.filter((l) => !l.acked).map((l) => `${l.why}. If that is meant, acknowledge it with ${howToAck(stage, 'Drops', l.ack)}.`)

function printPlan(manifest, plan, secrets = [], live = {}, taken = []) {
  log(`release ${manifest.release} → ${manifest.target}`)
  for (const s of plan.steps) {
    log(`  ${s.name.padEnd(22)} ${s.via === 'versions' ? 'upload, then promote' : 'wrangler deploy     '} ${s.migration ? `MIGRATION ${s.migration.from ?? '(none)'} → ${s.migration.to}` : s.exists ? '' : '(new Worker)'}`)
  }
  for (const s of secrets) log(`  ${s.line}`)
  for (const l of taken) if (l.acked) log(`  TAKEN AWAY, as acknowledged (${l.ack}): ${l.why}`)
  for (const a of appOfManifest(manifest)) {
    const was = live[a.worker]?.app ?? null
    log(`  web app on ${a.worker}: ${a.withoutApp ? 'NONE (a stage configured --without-app)' : a.notBuilt ? 'NOT BUILT' : `build ${a.build.slice(0, 12)}, ${a.files} files${a.kept.length ? ` and ${a.kept.length} kept from earlier builds` : ''}${a.via === 'prebuilt' ? ' (PREBUILT: not tied to the sources)' : a.via === 'handover' ? ' (handed over by a job without secrets, verified against the sources)' : ''}${a.install === 'linked' ? ' (dependencies LINKED from the checkout, not installed from the lockfiles)' : ''}`}; serving now: ${was === null ? 'no app' : was === a.build ? 'the same build (the same bytes, served by the same rules)' : `build ${was.slice(0, 12)}`}`)
    if (a.build && a.filesNamed === false) log(`  WARNING: ${a.worker}: this build's file list does not fit VIZ_APP_FILES, so the NEXT release keeps none of its files ("Update in place" is lost for pages opened under it)`)
  }
}

/**
 * `release.mjs plan`: what deploy would do, changing nothing (no wrangler call; Cloudflare's API
 * is only read). A generated secret that is not set yet is reported as "would be created".
 */
export async function planOnly({ stage, ackText = '', rotateText = '', appStageOverride = '', appStageEvidence = APP_STAGE_EVIDENCE }) {
  const manifest = loadManifest(stage)
  const rules = floorRules(loadWorkersPlan(), stage)
  const live = await liveState(liveNames(manifest, rules), stage)
  const { previous, was } = await settlePrevious({ manifest, stage, before: live, plan: loadWorkersPlan() })
  const plan = planRelease(manifest, live, parseAcks(ackText))
  const taken = await takenAway(manifest, live, stage, parseAcks(ackText))
  const specs = secretsOfManifest(manifest)
  const rotate = parseRotate(rotateText)
  const secrets = planSecrets(await secretsNow(specs, live, SECRET_API), rotate, plan.steps)
  const floors = await floorDeployProblems(rules, manifest, live, FLOOR_API, varsOfGenerated)
  const forwardOnly = forwardOnlyOver(manifest, live, was, floors)
  const domains = customDomainProblems(manifest, configOfGenerated, await domainsNow(manifest, listCustomDomains))
  const problems = [...idsOptionalProblems(manifest), ...plan.problems, ...lossProblems(taken, stage), ...floors.problems, ...rotateProblems(rotate, specs), ...keyGateRefusals(keyGateProblems(manifest, configOfGenerated), secrets), ...domains, ...appProblems(manifest, loadWorkersPlan())]
  const appStage = appStageProblems(manifest, live, loadWorkersPlan(), { override: appStageOverride, evidenceFile: appStageEvidence })
  problems.push(...appStage.problems)
  printPlan(manifest, plan, secrets, live, taken)
  for (const n of appStage.notes) log(`  ${n}`)
  for (const f of forwardOnly) log(`  FORWARD-ONLY: ${f.why}`)
  sayWhereBack(previous, plan, forwardOnly)
  for (const p of problems) log(`  - ${p}`)
  return { exit: problems.length ? EXIT_REFUSED : 0, plan, secrets: secrets.map(({ worker, name, action }) => ({ worker, name, action })), forwardOnly, losses: taken.map(({ worker, ack, acked }) => ({ worker, ack, acked })), problems }
}

/** The release record as a table, to stderr and to the GitHub job summary. */
function summary(record, previous) {
  const rows = record.workers.map((w) => {
    const prev = previous?.workers.find((p) => p.name === w.name)
    return `| ${w.name} | \`${w.versionId ?? '-'}\` | ${w.migrationTag ?? '-'} | ${prev ? `\`${prev.versionId ?? '-'}\`` : '-'} |`
  })
  const md = [
    `### viz ${record.kind}: \`${record.release}\` (${record.target})`,
    '',
    record.migrations?.length ? `Durable Object migrations applied: ${record.migrations.map((m) => `${m.worker} ${m.from ?? '(none)'} → ${m.to}`).join(', ')}` : 'No Durable Object migration in this release.',
    '',
    record.forwardOnly ? `**Forward-only**: no rollback may cross this release. ${record.forwardOnlyBecause.map((f) => f.why).join('; ')}` : record.kind === 'release' ? 'Not forward-only: the previous release can open everything this one writes.' : '',
    '',
    record.secrets?.length ? `Generated secrets: ${record.secrets.map((s) => `${s.name} on ${s.worker} ${s.action}${s.action === 'kept' ? '' : ` (version \`${s.versionId}\`)`}`).join(', ')}` : '',
    '',
    record.app?.length ? `Web app: ${record.app.map((a) => `${a.worker} ${a.withoutApp ? 'without it (a stage)' : a.build ? `build \`${a.build.slice(0, 12)}\`${a.files !== undefined ? `, ${a.files} files${a.kept?.length ? `, ${a.kept.length} kept from earlier builds` : ''}` : ''}${a.via ? ` (${a.via}${a.install && a.install !== 'ci' ? `, install ${a.install}` : ''})` : ''}${a.filesNamed === false ? '; **its file list does not fit VIZ_APP_FILES: the next release keeps none of its files**' : ''}` : 'no app'}`).join(', ')}` : '',
    record.appStage?.override ? `**First production release with the web app, without a stage before it**, by override: "${record.appStage.override}"` : record.appStage?.evidence ? `First production release with the web app; stage \`${record.appStage.evidence.stage}\` went before it (vouched for by ${record.appStage.evidence.by}).` : '',
    '',
    '| Worker | Version | Migration tag in force | Previous version |',
    '|---|---|---|---|',
    ...rows,
    '',
  ].join('\n')
  log(md)
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, md + '\n')
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const args = parseArgs(process.argv.slice(2), { options: ['stage', 'ack', 'record', 'reason', 'rotate-secret', 'accept-secret-loss', 'only'] })
    checkStage(args.stage)
    const cmd = args._[0]
    const ackText = [args.ack ?? '', process.env.VIZ_ACK_MIGRATIONS ?? ''].join(' ')
    const rotateText = [args['rotate-secret'] ?? '', process.env[ROTATE_ENV] ?? ''].join(' ')
    // The owner's reason for a first production release with the app that no stage went before (review of D74, M-2).
    const appStageOverride = process.env[APP_STAGE_OVERRIDE_ENV] ?? ''
    if (cmd === 'deploy') process.exit((await deploy({ stage: args.stage, ackText, rotateText, appStageOverride })).exit)
    else if (cmd === 'plan') {
      const r = await planOnly({ stage: args.stage, ackText, rotateText, appStageOverride })
      console.log(JSON.stringify({ migrations: r.plan.migrations.map((s) => ({ worker: s.name, ...s.migration, ack: s.ack })), secrets: r.secrets, losses: r.losses, refused: r.exit !== 0 }))
      process.exit(r.exit)
    } else if (cmd === 'rollback') {
      if (!args.record) throw new Error('rollback needs --record <release.json>')
      process.exit((await rollback({ stage: args.stage, recordFile: args.record, reason: args.reason, acceptSecretLoss: args['accept-secret-loss'] ?? '', only: args.only ?? '' })).exit)
    } else if (cmd === 'passed') {
      process.exit((await passed({ stage: args.stage })).exit)
    } else if (cmd === 'status') {
      const manifest = loadManifest(args.stage)
      const live = await liveState(manifest.order, args.stage)
      const good = await readGood(loadWorkersPlan(), args.stage)
      console.log(JSON.stringify(live, (k, v) => (k === 'bindings' ? undefined : v), 2))
      const { says, passed: known } = previousCandidates({ order: manifest.order, front: frontOf(manifest), live, good })
      log(`serving: ${servingWords(live, manifest.order)}`)
      for (const s of says) log(`  ${s}`)
      log(good.record ? `last good release: ${good.record.release} (${goodWords(good.record)})${known ? ', which serves now' : ''}` : `last good release: not known (${good.why})`)
    } else if (cmd === 'serving-releases') {
      const manifest = loadManifest(args.stage)
      const live = await liveState(manifest.order, args.stage)
      for (const release of new Set(manifest.order.map((n) => live[n]?.release).filter(Boolean))) console.log(release)
    } else throw new Error('usage: release.mjs deploy|plan|rollback|passed|status|serving-releases')
  } catch (e) {
    log(`release: ${e.message}`)
    process.exit(1)
  }
}
