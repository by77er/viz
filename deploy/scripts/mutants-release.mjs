#!/usr/bin/env node
// Mutation check for the release tool's rules (contracts/COMPATIBILITY.md §6): forward-only
// marking, the rollback refusal by schema and by format version, the rollback floors a writer's
// switch raises (D69), what configure.mjs records, and the fixes of the review of D69 (M-1, M-2,
// m-2, m-3, m-8), D70's gate in configure.mjs, the oauth-public floor, the Rate Limiting ids of
// resources.mjs, phase 2's retry of a version or a Worker Cloudflare does not find yet (100146, 10007),
// what a deploy goes back to (lib/good.mjs, D120), and what a release takes away (lib/losses.mjs)
// (AGENTS.md, "Tests must have teeth"). Each mutant is one text replacement; `node --test` on the
// release, release-checks, configure, review-d69, workflow, oauth-gate, resources and
// upgrade-production tests (or the files a mutant names) must fail with it.
// The file is restored after every mutant, also on failure.
//
//   node scripts/mutants-release.mjs [text]   (from deploy/, in a COPY outside any git work tree;
//                                              with text, only the mutants whose name contains it)
//   node scripts/mutants-release.mjs --check  (anywhere, also in the work tree: changes nothing; lists
//                                              the mutants whose text is not in their file exactly once)
//
// The copy needs deploy/ (node_modules linked), .github/workflows/ and the component sources
// configure.mjs reads: contracts/, publisher/ (src/ and test/n1, test/d64), stack/, shard/, ledger/,
// edge/, flush/, compact/, janitor/, control/, query/, ruler/, mcp/ (their wrangler.jsonc and src/).
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DEPLOY_DIR } from '../lib/common.mjs'

const GOOD = ['test/good.test.mjs']
const EMPTYING = ['test/resources.test.mjs', 'test/r2-batch.test.mjs']
const LOST = ['test/losses.test.mjs']
const MUTANTS = [
  ['forward-only: a migration above what the serving release knows is not marked', 'release.mjs', '      if (sc.compat <= knows) continue', '      if (true) continue'],
  ['forward-only: a serving version that declares nothing is taken to know the new version', 'release.mjs', '      const knows = declared ? declared.latest : 1', '      const knows = declared ? declared.latest : sc.latest'],
  ['forward-only: a class lifecycle change is not marked', 'release.mjs', '    if ((w.migrationTag ?? null) !== (now.migrationTag ?? null)) {', '    if (false) {'],
  ['rollback: storage newer than the target can open is accepted (canOpen dropped)', 'release.mjs', '      if (ranAt.latest <= knows || ranAt.compat <= knows) continue', '      if (true) continue'],
  ['rollback: canOpen off by one (compat one above what the target knows passes)', 'release.mjs', '      if (ranAt.latest <= knows || ranAt.compat <= knows) continue', '      if (ranAt.latest <= knows || ranAt.compat <= knows + 1) continue'],
  ['rollback: the schema check is never run', 'release.mjs', '    problems.push(...schemaRollbackProblems(target, ran.filter((v) => schemaWorkers(target).has(v.worker))))\n', ''],
  ['rollback: a newer version that declares nothing is ignored', 'release.mjs', '    if (v.schemas === null) {', '    if (v.schemas === null) continue\n    if (false) {'],
  ['rollback: a record without schema versions is accepted', 'release.mjs', '  if (!target.schemas) {', '  if (false) {'],
  ['rollback: only the version serving now is judged, not every version since the target', 'release.mjs',
    '    for (const v of await api.listVersions(w.name)) {', '    const serving = ((await api.liveState([w.name]))[w.name]?.versions ?? []).map((x) => x.version_id)\n    for (const v of (await api.listVersions(w.name)).filter((x) => serving.includes(x.id))) {'],
  ['configure: a class with no declared schema is deployed', 'configure.mjs', '    if (!declared) throw new Error(', '    if (false) throw new Error('],
  ['configure: versions do not carry VIZ_SCHEMAS', 'configure.mjs', '  if (schemas.length > 0) vars[SCHEMAS_VAR] = schemasVar(schemas)\n', ''],
  ['schemas: compat recorded as the latest version', 'lib/schemas.mjs', '      compat: rel.compat,', '      compat: rel.latest,'],
  // review of D44 (design/reviews/d44-d52-d53-d60.md, M-1)
  ['configure: a Durable Object class of another Worker is bound without being listed in binds_classes', 'configure.mjs', "      if (!Object.hasOwn(worker.binds_classes ?? {}, `${owner}:${b.class_name}`)) {", '      if (false) {'],
  ["mcp/wrangler.jsonc: viz-mcp binds control's Tenant class again (its binding before the review)", '../mcp/wrangler.jsonc', '  "services": [\n', '  "durable_objects": { "bindings": [{ "name": "TENANT", "class_name": "Tenant", "script_name": "viz-control" }] },\n  "services": [\n'],
  ["mcp/wrangler.jsonc: viz-mcp's OAUTH binding without the entrypoint (control's default fetch instead)", '../mcp/wrangler.jsonc', '"entrypoint": "OAuthIntrospection", ', ''],
  // Format versions (D69; review of D60, m-13)
  ['formats: a release writing a version the serving release does not read is not marked forward-only', 'release.mjs',
    '      if (r.reads === null || r.reads.includes(f.writes)) continue // nothing serving reads it', '      if (true) continue // nothing serving reads it'],
  ['formats rollback: the format check is never run', 'release.mjs', '    problems.push(...formatRollbackProblems(target, ran.filter((v) => fw.has(v.worker)), { left }))\n', ''],
  ['formats rollback: a version written since that the target does not read is accepted', 'release.mjs',
    '      if (r.reads === null || r.reads.includes(f.writes)) continue\n      problems.push(\n        `${format}: release', '      if (true) continue\n      problems.push(\n        `${format}: release'],
  ['formats rollback: a newer version that declares no formats is ignored', 'release.mjs', '    if (v.formats === null) {\n      problems.push(`${v.worker}: version ${v.versionId}', '    if (v.formats === null) continue\n    if (false) {\n      problems.push(`${v.worker}: version ${v.versionId}'],
  ['M-1: a kept version of a Worker left out that declares no formats is ignored', 'release.mjs', '    if (v.formats === null) {\n      problems.push(`${v.worker}: this rollback leaves it serving', '    if (v.formats === null) continue\n    if (false) {\n      problems.push(`${v.worker}: this rollback leaves it serving'],
  ['formats rollback: only the versions of schema-bearing Workers are read', 'release.mjs', 'new Set([...schemaWorkers(target), ...fw, ...specs.map((sp) => sp.worker)])', 'new Set([...schemaWorkers(target), ...specs.map((sp) => sp.worker)])'],
  ["formats rollback: Workers workers.json declares formats for are not judged when the record names none (an old record)", 'release.mjs', '  for (const w of plan.workers) if (w.formats?.writes?.length) out.add(stagedName(w.name, target.stage ?? undefined))\n', ''],
  ['formats: a release that declares nothing is taken to read every version (not version 1)', 'lib/formats.mjs', '  if (formatsByWorker === null || formatsByWorker === undefined) return { reads: [1],', '  if (formatsByWorker === null || formatsByWorker === undefined) return { reads: [1, 2, 3, 4, 5, 6, 7, 8, 9],'],
  ['formats: what a release reads is the union over its Workers, not what all of them read', 'lib/formats.mjs', '    reads = reads === null ? sorted(f.reads) : reads.filter((x) => f.reads.includes(x))', '    reads = sorted([...(reads ?? []), ...f.reads])'],
  ['formats: two read lists in one Worker are united, not intersected', 'lib/formats.mjs', '    e.reads = e.reads === null ? sorted(list) : e.reads.filter((x) => list.includes(x))', '    e.reads = sorted([...(e.reads ?? []), ...list])'],
  ['formats: a Worker that writes a version it does not read is accepted', 'lib/formats.mjs', '      if (e.writes !== null && !reads.includes(e.writes)) {', '      if (false) {'],
  ['formats: `read.` entries are recorded as written', 'lib/formats.mjs', '      if (format.startsWith(READ_PREFIX)) continue\n', ''],
  ['configure: versions do not carry VIZ_FORMATS', 'configure.mjs', '  if (formatsDeclared) vars[FORMATS_VAR] = formatsVar(formats)\n', ''],
  // Rollback floors of INGEST_SIGNALS (D64, D69; review of traces and logs, M-4)
  ['floors: the switch goes on while a Worker serving now is below its floor', 'lib/floors.mjs', "      if (w.serving && !atFloor(rule, w.floor, w.serving) && !(w.now && rule.servingBelow === 'forward-only')) {", '      if (false) {'],
  ["floors: the switch goes on while one of the release's own Workers is below its floor", 'lib/floors.mjs', '      if (w.now && !atFloor(rule, w.floor, w.now)) {', '      if (false) {'],
  ['floors: with the switch off, the history is never read (older code redeployed under the data)', 'lib/floors.mjs', '    if (namesIn(value).length === 0 && workers.some((w) => w.now && !atFloor(rule, w.floor, w.now))) s.seen = await switchSeen(rule, api)\n', ''],
  ['floors rollback: the floor check is never run', 'release.mjs', '    problems.push(...(await floorRollbackProblems(rules, target, now, api)))\n', ''],
  ['floors rollback: a rollback below a floor is allowed whatever the switch did', 'lib/floors.mjs', '  if (!s.seen) return []', '  return []'],
  ['floors rollback: a Worker the record does not name is not judged', 'lib/floors.mjs', '        if (!l?.exists) continue // not in this deployment', '        continue'],
  ['floors rollback: the live state of Workers the record does not name is not read', 'release.mjs', 'await api.liveState([...new Set([...names, ...deploymentNames(plan, stage), ...rules.flatMap((r) => r.floors.map((f) => f.worker))])], stage)', 'await api.liveState(names, stage)'],
  ['floors: only the newest version of the writer is looked at for the switch', 'lib/floors.mjs', '  for (const v of await api.listVersions(rule.writer)) {', '  for (const v of (await api.listVersions(rule.writer)).slice(0, 1)) {'],
  ['floors: only the signal names edge knows today count as the switch on', 'lib/floors.mjs', ".split(',').map((x) => x.trim()).filter(Boolean)", ".split(',').map((x) => x.trim()).filter((x) => x === 'traces' || x === 'logs')"],
  ['floors: a schema floor off by one (schema 3 passes a floor of 4)', 'lib/floors.mjs', '    return Number.isInteger(n) && n >= floor.atLeast', '    return Number.isInteger(n) && n >= floor.atLeast - 1'],
  ['configure: a floor is stamped without its evidence being checked', 'lib/floors.mjs', '      if (!existsSync(file) || !exportedNames(file).has(e.name)) {', '      if (false) {'],
  ['configure: versions do not carry VIZ_FLOORS', 'configure.mjs', '  if (floors.length > 0) vars[FLOORS_VAR] = floorsVar(floors)\n', ''],
  ['configure: a schema floor naming no class of its Worker is not refused', 'configure.mjs', '  checkFloorSchemas(rules, schemas)\n', ''],
  ['phase 2: a failed promotion restores the previous release across a forward-only Worker already promoted', 'release.mjs', '    } else if (crossed.length) {', '    } else if (false) {'],
  // Review of D69 (design/reviews/d69-deploy-safety.md): M-1, format rollbacks and the Workers a record leaves out
  ['M-1: the Workers a record leaves out are not judged (their versions never read)', 'release.mjs', '    const left = await versionsLeftServing(full, [...fw].filter((n) => !names.includes(n) && now[n]?.exists), now, api, stage)', '    const left = []'],
  ['M-1: a Worker left out is judged by its serving version only, not by every kept version since the record', 'release.mjs', '      if (!serving.has(v.id) && boundNumber !== null && v.number !== undefined && v.number <= boundNumber) continue', '      if (!serving.has(v.id)) continue'],
  ["M-1: a Worker left out is judged against its own record entry too (the record's formats, not the restored Workers)", 'release.mjs', '  const readers = target.formats ? recordReaders(target, restored) : null', '  const readers = target.formats ? recordReaders(target, Object.keys(target.formats)) : null'],
  ['M-1 (c): a Worker that declares nothing reads nothing (not version 1 of every format)', 'lib/formats.mjs', '      f = V1\n      undeclared.push(worker)', '      continue'],
  ["M-1 (c): forward-only asks only the serving Workers that declare formats", 'release.mjs', '.filter(([, l]) => l?.exists).map(([n, l]) => [n, l.formats ?? null]))', '.filter(([, l]) => l?.exists && l.formats).map(([n, l]) => [n, l.formats]))'],
  ["M-1 (c): a version's declaration from before they were complete is taken as complete", 'lib/formats.mjs', '  if (v.complete !== true) out[ANY] = V1\n', ''],
  ["M-1 (c): a record from before declarations were complete is taken as complete", 'lib/formats.mjs', 'complete || f[ANY] ? f : { ...f, [ANY]: V1 }', 'f'],
  ['M-1 (c): configure deploys a Worker that declares no formats', 'configure.mjs', '    if (w.deploy !== false && w.formats === undefined) {', '    if (false) {'],
  ['M-1 (c): a Worker that declares none carries no VIZ_FORMATS (a rollback takes it to read version 1 of everything)', 'configure.mjs', '  if (formatsDeclared) vars[FORMATS_VAR] = formatsVar(formats)', '  if (formats.length > 0) vars[FORMATS_VAR] = formatsVar(formats)'],
  ['M-1 (c): reads_v1 is not read (those formats are taken as not read)', 'lib/formats.mjs', "    if (s.kind === 'reads_of' || s.kind === 'reads_v1') return readList(s.worker, s.format, v, where)", "    if (s.kind === 'reads_v1') return\n    if (s.kind === 'reads_of') return readList(s.worker, s.format, v, where)"],
  ['M-1 (c): workers.json no longer declares that viz-query reads kv.pool', 'workers.json', '          "kv.pool": "edge/src/route.ts: pool:<tenant>, which shards a query asks",\n', ''],
  // M-2: only main, with main's own tooling
  ["M-2: the deploy job's gate lets any ref through", '../.github/workflows/deploy.yml', '            exit 1\n          fi\n      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1\n        with:\n          # The whole history', '            true\n          fi\n      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1\n        with:\n          # The whole history'],
  ["M-2: the rollback job's gate lets any ref through", '../.github/workflows/deploy.yml', "            exit 1\n          fi\n      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1\n        with:\n          persist-credentials: false\n      - uses: actions/setup-node", "            true\n          fi\n      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1\n        with:\n          persist-credentials: false\n      - uses: actions/setup-node"],
  // m-2, m-3, m-8
  ['m-2: a switch set as a secret is not seen', 'lib/floors.mjs', "  return SECRET_TYPES.has(b.type) ? '(a secret)' :", '  return SECRET_TYPES.has(b.type) ? null :'],
  ['m-2: a switch set as a JSON var is not seen', 'lib/floors.mjs', "  if (b.type === 'json') return", "  if (b.type === 'json') return null\n  if (false) return"],
  ['m-2: a release goes ahead while the switch is a secret on the writer', 'lib/floors.mjs', '  if (s.secret) {', '  if (false) {'],
  ['m-3: a floor Worker this release does not deploy is not judged at switch-on', 'lib/floors.mjs', '        if (!manifest.order.includes(floor.worker)) return serving ? { floor, now: null, serving } : null', '        if (!manifest.order.includes(floor.worker)) return null'],
  ['m-8: --only is ignored (the whole record is restored)', 'release.mjs', '  const target = restrictRecord(full, only, stage)', '  const target = full'],
  // D70's gate in configure.mjs (review of D70, M-2, m-8)
  ['D70 gate: production viz-control without its bindings is not refused', 'configure.mjs', '  if (missing.length) {\n    throw new Error(', '  if (false) {\n    throw new Error('],
  ['D70 gate: a period other than the source\'s (10) is accepted', 'configure.mjs', '    if (simple.period !== gate.period) throw', '    if (false) throw'],
  ['D70 gate: a limit that is not a positive integer is accepted', 'configure.mjs', '    if (!Number.isInteger(simple.limit) || simple.limit < 1) throw', '    if (false) throw'],
  ['D70 gate: a binding name control does not list is accepted', 'configure.mjs', '    if (!gate.required.includes(r.name)) throw', '    if (false) throw'],
  ['D70 gate: two bindings of viz-control with one id are accepted', 'configure.mjs', '      if (seenIds.has(r.namespace_id)) throw', '      if (false) throw'],
  ['D70 gate: an id outside viz\'s range is accepted', 'configure.mjs', " || Number(id) < range.from || Number(id) > range.to) throw", ') throw'],
  ['D70 gate: a stage is given production\'s ids (keyed by the canonical name)', 'configure.mjs', '    const key = `${out.name}/${r.name}`', '    const key = `${worker.name}/${r.name}`'],
  ['D70 gate: a missing id becomes a placeholder without --ids-optional', 'configure.mjs', "      if (!idsOptional) throw new Error(`no namespace_id recorded for ${key}", "      if (false) throw new Error(`no namespace_id recorded for ${key}"],
  ['D70 gate: --oauth-without-rate-limits is accepted for production by generateWorker', 'configure.mjs', "    if (!stage) throw new Error('--oauth-without-rate-limits is for a stage only", "    if (false) throw new Error('--oauth-without-rate-limits is for a stage only"],
  ['D70 gate: a Worker without an oauth gate may carry ratelimits', 'configure.mjs', '    if (list?.length) throw new Error(`${where}: "ratelimits", but', '    if (false) throw new Error(`${where}: "ratelimits", but'],
  ['configure: OAUTH_PUBLIC is not set on a production viz-control', 'configure.mjs', '  if (oauth && (!stage || oauthPublic)) {', '  if (oauth && oauthPublic) {'],
  ['configure: OAUTH_PUBLIC is set on every stage, asked or not', 'configure.mjs', '  if (oauth && (!stage || oauthPublic)) {', '  if (oauth) {'],
  ['configure: a component or VIZ_STAGE_VARS may set OAUTH_PUBLIC', 'configure.mjs', '  if (gate && (Object.hasOwn(cfg.vars ?? {}, gate.publicVar)', '  if (false && (Object.hasOwn(cfg.vars ?? {}, gate.publicVar)'],
  ['m-8: placement is not refused on viz-control and viz-mcp', 'configure.mjs', '  if (worker.no_placement !== undefined && cfg.placement !== undefined) throw', '  if (false) throw'],
  ["m-8: workers.json no longer marks viz-mcp no_placement", 'workers.json', '      "no_placement": "viz-mcp\'s OAuth bearers', '      "placement_note": "viz-mcp\'s OAuth bearers'],
  // The log-metadata-values floor (D116)
  ['log-metadata-values (D116): viz-query is not held to it', 'workers.json', '        "viz-query": {\n          "evidence": ["query/src/shards.ts#LOG_METADATA_VALUE_BYTES"],\n          "why": "D116: the first viz-query whose engine decodes such a value. An older one fails every log query that reads the tail of a shard holding one, until the shard has been flushed"\n        },\n', ''],
  ['log-metadata-values (D116): viz-ingest is not held to it', 'workers.json', ',\n        "viz-ingest": {\n          "evidence": ["flush/src/formats.ts#LOG_METADATA_VALUE_BYTES"],\n          "why": "D116: the first flush whose engine decodes such a value. An older one cannot encode the segment that holds one, and everything of that tenant\'s shard after it waits behind it: stuck, not lost"\n        }\n', '\n'],
  ['log-metadata-values (D116): the rule watches another variable', 'workers.json', '      "var": "INGEST_LOG_VALUE_BYTES",', '      "var": "INGEST_LOG_VALUES",'],
  ['log-metadata-values (D116): query says it reads less than edge can be set to write', '../query/src/shards.ts', 'LOG_METADATA_VALUE_BYTES = 65_535', 'LOG_METADATA_VALUE_BYTES = 32_768'],
  ['log-metadata-values (D116): flush says it reads less than edge can be set to write', '../flush/src/formats.ts', 'LOG_METADATA_VALUE_BYTES = 65_535', 'LOG_METADATA_VALUE_BYTES = 32_768'],
  ['log-metadata-values (D116): edge can be set to write more than anyone reads', '../edge/src/limits.ts', 'max: 65_535 }', 'max: 131_072 }'],
  ['log-metadata-values (D116): production stores less than a row can hold', '../stack/wrangler.jsonc', '"INGEST_LOG_VALUE_BYTES": "65535"', '"INGEST_LOG_VALUE_BYTES": "32768"', ['test/configure.test.mjs']],
  ['log-metadata-values (D116): production no longer stores them', '../stack/wrangler.jsonc', '    "INGEST_LOG_VALUE_BYTES": "65535",\n', '', ['test/configure.test.mjs']],
  // The oauth-public floor (D69 point 6)
  ['oauth-public: a release over a viz-control serving below the floor is refused (serving_below_floor ignored)', 'lib/floors.mjs', " && !(w.now && rule.servingBelow === 'forward-only')", ''],
  ['oauth-public: such a release is not marked forward-only', 'lib/floors.mjs', '    forwardOnly.push(...floorForwardOnly(rule, s))\n', ''],
  ['oauth-public: the deploy drops the floor\'s forward-only reasons', 'release.mjs', ' : []), ...floors.forwardOnly].filter(', ' : [])].filter('],
  ['oauth-public: workers.json no longer says forward-only (the 2026-11-19 production is refused)', 'workers.json', '      "serving_below_floor": "forward-only",\n', ''],
  ['oauth-public: the evidence of D70 round 3 (LISTED) dropped from the floor', 'workers.json', '            "control/src/deadlist.ts#recordDead",\n            "control/src/ratelimit.ts#LISTED"\n', '            "control/src/deadlist.ts#recordDead"\n'],
  ['deploy.sh: a release forward-only for a floor is rolled back automatically', 'deploy.sh', 'f.kind==="format"||f.kind==="floor"', 'f.kind==="format"'],
  // The registration-before-writes floor and its switch (D111)
  ['registration (D111): the floor lets every viz-ingest pass', 'workers.json', '          "schema": "shard.Shard",\n          "at_least": 3,', '          "schema": "shard.Shard",\n          "at_least": 1,'],
  ['registration (D111): the rule watches another variable', 'workers.json', '      "var": "SHARD_REGISTRATION",', '      "var": "SHARD_REGISTRATIONS",'],
  ['registration (D111): production runs its shards lazy', '../stack/wrangler.jsonc', '    "SHARD_REGISTRATION": "logged"', '    "SHARD_REGISTRATION": "lazy"'],
  ["registration (D111): viz-control's binding does not say who calls", '../control/wrangler.jsonc', ', "props": { "caller": "viz-control" }', ''],
  ['release: a manifest configured --ids-optional is deployed', 'release.mjs', '(manifest.idsOptional === true ? [', '(false ? ['],
  // Rate Limiting namespace ids (resources.mjs)
  ['ids: an id a script that is not viz\'s binds is not excluded', 'resources.mjs', 'for (const s of scripts) if (!ourScripts.has(s)) takenBy.set(id, s)', 'for (const s of scripts) if (!ourScripts.has(s) && s.startsWith(\'viz-\')) takenBy.set(id, s)'],
  ['ids: another deployment\'s recorded ids are not excluded', 'resources.mjs', "  for (const [key, id] of Object.entries(recorded)) if (!mine.has(key) && !takenBy.has(String(id)))", "  for (const [key, id] of Object.entries(recorded)) if (false)"],
  ['ids: a kept id is reused although another script binds it', 'resources.mjs', '      if (free(id)) {\n        kept = id', '      if (inRange(id)) {\n        kept = id'],
  ['ids: the scan reads the serving versions only, not the newest', 'resources.mjs', '      for (const id of [...new Set([...serving, ...(newest ? [newest] : [])])]) {', '      for (const id of new Set(serving)) {'],
  ['ids: a Rate Limiting binding whose id cannot be read is skipped', 'resources.mjs', "    else unread.push({ name: b.name ?? '(no name)', raw: JSON.stringify(id),", "    else if (false) unread.push({ name: b.name ?? '(no name)', raw: JSON.stringify(id),"],
  ['ids: the deployment\'s own bound ids are not kept (re-allocated)', 'resources.mjs', '    const bound = inUse.byScript.get(w.worker)?.[w.name]', '    const bound = undefined'],
  ['ids: destroy --stage does not free the stage\'s ids', 'resources.mjs', '  if (keys.length) recordRateLimits(keys, {})\n', ''],
  // How far the deletion of a stage's objects is (CI-14)
  ['destroy: how many objects are left is never said', 'resources.mjs', '    if (now() - said < SAY_EVERY_MS || i + 1 === keys.length) continue\n', '    continue\n', EMPTYING],
  ['destroy: every object is a line in the log', 'resources.mjs', '    if (now() - said < SAY_EVERY_MS || i + 1 === keys.length) continue\n', '', EMPTYING],
  ['destroy: the time left is that of all objects', 'resources.mjs', '* left / 60_000)', '* keys.length / 60_000)', EMPTYING],
  // Many objects with one call (OPS-F16)
  ['many: what a call did not delete is forgotten', 'resources.mjs', 'left.push(...(await many(all.slice(at, at + BATCH_KEYS))))', 'await many(all.slice(at, at + BATCH_KEYS))', EMPTYING],
  ['many: what is left when a call is refused is forgotten', 'resources.mjs', '    keys = [...left, ...all.slice(at)]', '    keys = left', EMPTYING],
  ['many: a key goes into the XML as it is', 'lib/r2-batch.mjs', '<Key>${xml(k)}</Key>', '<Key>${k}</Key>', EMPTYING],
  ['many: a key that XML cannot hold is sent all the same', 'lib/r2-batch.mjs', 'const left = keys.filter((k) => !writable(k))', 'const left = []', EMPTYING],
  ['many: a refused key is read as it stands in the XML', 'lib/r2-batch.mjs', '  return unxml(key)\n', '  return key\n', EMPTYING],
  ['many: a failure for a moment is final', 'lib/r2-batch.mjs', 'if (res.status < 500 && res.status !== 429) attempt = ATTEMPTS', 'attempt = ATTEMPTS', EMPTYING],
  ['many: a refusal is asked for again and again', 'lib/r2-batch.mjs', 'if (res.status < 500 && res.status !== 429) attempt = ATTEMPTS', '', EMPTYING],
  ['many: only a token of the account is known', 'lib/r2-batch.mjs', 'if (!(e instanceof CfError)) throw e', 'throw e', EMPTYING],
  ['many: the secret is the token itself', 'lib/r2-batch.mjs', 'secretAccessKey: sha256(token)', 'secretAccessKey: token', EMPTYING],
  ['many: what an answer leaves without a name is the object named nothing', 'lib/r2-batch.mjs', "  if (key === undefined) throw new NoKey('the answer names no key for what it did not delete')\n", "  if (key === undefined) return ''\n", EMPTYING],
  ['many: an answer without a name is asked for again', 'lib/r2-batch.mjs', '        if (e instanceof NoKey) throw e\n', '', EMPTYING],
  ['many: what an entity stands for is read as an entity again', 'lib/r2-batch.mjs', '  return unxml(key)\n', '  return unxml(unxml(key))\n', EMPTYING],
  ['destroy: an object that is gone stops it', 'resources.mjs', '`, undefined, { okStatuses: [404] }), now = Date.now', '`), now = Date.now', EMPTYING],
  // D75: hostnames (configure.mjs, lib/domains.mjs, release.mjs, smoke.mjs)
  ['D75: vis detached (the production gateway holds only the domain)', 'configure.mjs', 'out.routes = hostsOf(plan).map(', 'out.routes = hostsOf(plan).slice(0, 1).map('],
  ['D75: vis listed before viz', 'configure.mjs', 'out.routes = hostsOf(plan).map(', 'out.routes = hostsOf(plan).reverse().map('],
  ['D75: the production gateway gets no aliases (OAuth served on vis)', 'configure.mjs', 'vars.VIZ_HOST_ALIASES = JSON.stringify(stage ? [] : hostsOf(plan).slice(1))', "vars.VIZ_HOST_ALIASES = '[]'"],
  ['S13-1: a stage\'s PUBLIC_URL is production\'s again (generateWorker)', 'configure.mjs', '    vars[k] = publicUrl\n', '    vars[k] = stage ? `https://${plan.domain}` : publicUrl\n'],
  ['S13-1: a stage\'s PUBLIC_URL is production\'s again (configure)', 'configure.mjs', '  const publicUrl = publicOrigin(plan, stage, ', '  const publicUrl = stage ? `https://${plan.domain}` : publicOrigin(plan, stage, '],
  ['S13-1: a stage keeps the component\'s PUBLIC_URL', 'configure.mjs', '  for (const k of ORIGIN_VARS) {\n    if (!(k in vars)) continue\n', '  for (const k of ORIGIN_VARS) {\n    if (!(k in vars) || stage) continue\n'],
  ['D75: detaching a custom domain the gateway holds is not refused', 'lib/domains.mjs', '      if (d.service === w.name && !hosts.includes(d.hostname)) {', '      if (false) {'],
  ['D75: taking over another Worker\'s hostname is not refused', 'lib/domains.mjs', '      if (hosts.includes(d.hostname) && d.service !== w.name) {', '      if (false) {'],
  ['D75: hostnames other than the manifest\'s are not refused', 'lib/domains.mjs', '    if (planned && JSON.stringify(planned) !== JSON.stringify(hosts)) {', '    if (false) {'],
  ['D75: deploy does not read the account\'s custom domains', 'release.mjs', "  const domains = customDomainProblems(manifest, configOfGenerated, await domainsNow(manifest, listCustomDomains))\n  log(`run ${run}`)", "  const domains = customDomainProblems(manifest, configOfGenerated, null)\n  log(`run ${run}`)"],
  ['D75: smoke follows the data-path redirect on vis', 'smoke.mjs', "body: new Uint8Array(0), redirect: 'manual' })", 'body: new Uint8Array(0) })'],
  // (The pattern starts at its line, six spaces in: the web app's check below it has the same test, further in.)
  ['D75: smoke accepts any redirect of OAuth on vis', 'smoke.mjs', "\n      if (r.status !== 308 || r.headers.get('Location')", "\n      if (r.status < 300 || r.status > 399 || r.headers.get('Location')"],
  // D102, D103: /mcp and its metadata on the alias (and the domain), as the smoke test asks them
  ['D102: smoke does not ask /mcp of the alias', 'smoke.mjs', 'for (const host of [canonical, ...aliases]) problems.push(', 'for (const host of [canonical]) problems.push(', ['test/smoke.test.mjs']],
  ['D102: smoke does not ask /mcp of the domain', 'smoke.mjs', 'for (const host of [canonical, ...aliases]) problems.push(', 'for (const host of aliases) problems.push(', ['test/smoke.test.mjs']],
  ['D102: smoke follows the redirect of /mcp or its metadata', 'smoke.mjs', "headers: { ...ua, ...init.headers }, redirect: 'manual' })\n      const text", 'headers: { ...ua, ...init.headers } })\n      const text', ['test/smoke.test.mjs']],
  ['D102: smoke takes a redirect of /mcp or its metadata for an answer', 'smoke.mjs', '      if (r.status >= 300 && r.status < 400) return void problems.push(`${what} was redirected', '      if (false) return void problems.push(`${what} was redirected', ['test/smoke.test.mjs']],
  ['D102: smoke takes a challenge that names another host\'s metadata', 'smoke.mjs', 'challenge.includes(`resource_metadata="${own}${PATH}"`)', "challenge.includes('resource_metadata=')", ['test/smoke.test.mjs']],
  ['D102: smoke takes a challenge without scopes', 'smoke.mjs', '&& /scope="[^"]+"/.test(challenge) ? [] :', '? [] :', ['test/smoke.test.mjs']],
  ['D102: smoke does not compare the resource the metadata names', 'smoke.mjs', '    if (json.resource !== `${own}/mcp`) out.push(', '    if (false) out.push(', ['test/smoke.test.mjs']],
  ['D102: smoke takes more than one authorization server, or another', 'smoke.mjs', '    if (JSON.stringify(json.authorization_servers) !== JSON.stringify([base])) out.push(', '    if (!json.authorization_servers) out.push(', ['test/smoke.test.mjs']],
  ['D102: smoke does not ask for the alias\'s headers on /mcp and its metadata', 'smoke.mjs', '      const moved = own === base ? null : successorProblem(r, base, path)', '      const moved = null', ['test/smoke.test.mjs']],
  ['D103: smoke takes any answer at the metadata\'s root form', 'smoke.mjs', '(r.status === 404 && json?.resource_metadata === `${own}${PATH}` ? [] :', '(r.status > 0 ? [] :', ['test/smoke.test.mjs']],
  ['D75: smoke takes a successor Link without Deprecation', 'smoke.mjs', "/^@\\d+$/.test(deprecation ?? '') && link.includes(", 'link.includes(', ['test/smoke.test.mjs']],
  ['D75: smoke takes Deprecation without a Link to the same path', 'smoke.mjs', 'link.includes(`<${base}${path}>; rel="successor-version"`) ? null', "link.includes('') ? null", ['test/smoke.test.mjs']],
  // The review of D69, round 2: M2-1 (a release from before format records) and m2-1 (what the scan cannot read)
  ['M2-1: a rollback target from before format records does not get its release\'s formats record', 'release.mjs', '  const full = withRecordedFormats(record ?? JSON.parse(readFileSync(recordFile, \'utf8\')), stage)', '  const full = record ?? JSON.parse(readFileSync(recordFile, \'utf8\'))'],
  ['M2-1: a version that declares no formats does not get its release\'s formats record', 'release.mjs', "  const rec = recordedFormats(plainVarOf(info, 'VIZ_RELEASE') ?? annotation(info, 'workers/tag'))", '  const rec = null'],
  ['M2-1: a recordless version is known by its tag only (bootstrap\'s gateway version is not)', 'release.mjs', "  const rec = recordedFormats(plainVarOf(info, 'VIZ_RELEASE') ?? annotation(info, 'workers/tag'))", "  const rec = recordedFormats(annotation(info, 'workers/tag'))"],
  ['M2-1: fb77292\'s record says its ingest reads r2.dead-letters 1 only', 'records/fb7729280d79f41e4f9fa40be1867c0fd2491352.formats.json', '"r2.dead-letters": {\n        "writes": 2,\n        "reads": [\n          1,\n          2\n        ]', '"r2.dead-letters": {\n        "writes": 2,\n        "reads": [\n          2\n        ]'],
  ['m2-1: in doubt, new ids are taken anyway', 'resources.mjs', '  if (doubt.length && pending.length) {', '  if (false) {'],
  ['m2-1: in doubt, an id only recorded in resources.json is kept', 'resources.mjs', '      if (doubt.length && cand !== bound) {', '      if (false) {'],
  ['m2-1: an id that cannot be a number is a doubt too (an odd foreign binding refuses again)', 'resources.mjs', '    if (u.distinct) notes.push(', '    if (false) notes.push('],
  ['m2-1: viz-control\'s own unreadable binding is a doubt (a fix-forward deploy refused)', 'resources.mjs', '    if (ourScripts.has(u.script)) {', '    if (false) {'],
  ['m2-1: a script whose versions cannot be read stops the scan again', 'resources.mjs', "    } catch (e) {\n      unread.push({ script, binding: '(its versions)'", "    } catch (e) {\n      throw e\n      unread.push({ script, binding: '(its versions)'"],
  // Phase 2: a version Cloudflare does not find yet (100146; measured on Cloudflare, 2026-12-10). Their
  // property is held by release-checks alone, so only it runs (the fifth element).
  ['promotion: 100146 is not retried', 'release.mjs', '        return { done: false, error: e }', '        throw e', ['test/release-checks.test.mjs']],
  ['promotion: every error is retried as 100146 (no retry on other errors dropped)', 'release.mjs', '        if (!versionNotFoundYet(e)) throw e', '        if (false) throw e', ['test/release-checks.test.mjs']],
  ['promotion: any error that says "not found" is taken for 100146', 'release.mjs', "/\\[code: 100146\\]|Worker version could not be found/i", "/\\[code: \\d+\\]|could not be found/i", ['test/release-checks.test.mjs']],
  ['promotion: the budget is not kept (deployed again until 100146 stops)', 'release.mjs', '  const deadline = Date.now() + budget\n  const info = await readFresh(', '  const deadline = Infinity\n  const info = await readFresh(', ['test/release-checks.test.mjs']],
  ['promotion: the budget is the default 10 s, not VIZ_FRESH_READ_MS', 'release.mjs', '  const budget = freshBudget()\n  const deadline = Date.now() + budget\n  const info', '  const budget = 10_000\n  const deadline = Date.now() + budget\n  const info', ['test/release-checks.test.mjs']],
  ['promotion: 100146 past the budget is taken as promoted', 'release.mjs', '  if (!last.done) {', '  if (false) {', ['test/release-checks.test.mjs']],
  ['promotion: a 100146 that took effect is deployed again (not idempotent)', 'release.mjs', '        if (servesAt100(await api.currentDeployment(step.name), versionId)) {', '        if (false) {', ['test/release-checks.test.mjs']],
  ['promotion: the version is deployed without waiting for the API to show it', 'release.mjs', '  const info = await readFresh(api, step.name, versionId,', '  const info = true || await readFresh(api, step.name, versionId,', ['test/release-checks.test.mjs']],
  // What a deploy goes back to (D120): the last good release, never the half of a deploy that was stopped.
  ['last good: what a stopped deploy left is what the next one goes back to', 'lib/good.mjs', "    return { candidates: ['last-good'], passed: false, says }", "    return { candidates: ['serving'], passed: false, says }", GOOD],
  ['last good: a mix is gone back to when no release is known', 'lib/good.mjs', '    if (!good.record) return { candidates: [], passed: false, says: [...says,', "    if (!good.record) return { candidates: ['serving'], passed: false, says: [...says,", GOOD],
  ['last good: a whole release nobody checked goes before the one that passed', 'lib/good.mjs', "    candidates: ['last-good', 'serving'],", "    candidates: ['serving'],", GOOD],
  ['last good: a release that passed is not recorded', 'release.mjs', '    await api.writeGood(plan, stage, record, good)\n', '', GOOD],
  ['last good: a smoke test that failed, or of another release, is recorded as passed', 'release.mjs', '  if (smoke.ok !== true || smoke.expected !== record.release) throw', '  if (false) throw', GOOD],
  ['last good: what a rollback put back is not recorded', 'release.mjs', '  await keepRestored({ plan, stage, full, order: all, after, passed, reason, api })\n', '', GOOD],
  ['last good: a record of another version of the format is read on a guess', 'lib/good.mjs', '  if (r?.v !== GOOD_VERSION) return', '  if (false) return', GOOD],
  ['last good: a record of another deployment is used', 'lib/good.mjs', ' || r.target !== targetName(stage)) return', ') return', GOOD],
  ['last good: a record that cannot be read stops the deploy', 'lib/good.mjs', '    return { record: null, why: `${where} could not be read (${e.message})` }', '    throw e', GOOD],
  ['last good: whether its versions are still there, and may be restored, is not asked before the deploy', 'release.mjs', '    const { problems, targetInfo } = await rollbackProblems({ stage, full: record, now: before, plan, api })\n', '    const { targetInfo } = await rollbackProblems({ stage, full: record, now: before, plan, api })\n    const problems = []\n', GOOD],
  ['last good: forward-only is judged over what serves, not over what would be put back', 'release.mjs', '...(was ? forwardOnlyReasons(manifest, { ...live, ...was }) : []), ', '', GOOD],
  ['last good: a promotion that fails over a mix puts back only what it promoted itself', 'release.mjs', "      if (previous.from === 'last-good') end = await putBackGood(", '      if (false) end = await putBackGood(', GOOD],
  ['last good: the record of the deploy does not say that nothing can be put back', 'release.mjs', '    rollback: { ...previous.rollback, to:', '    rollback: { possible: true, why: [], to:', GOOD],
  ['last good: a Worker that did not exist before the release is put back with the others', 'release.mjs', 'const back = promoted.filter((n) => !keyed.has(n) && !previous.absent.includes(n))', 'const back = promoted.filter((n) => !keyed.has(n))', GOOD],
  ['a Worker that serves already when its triggers fail stays on the release that failed', 'release.mjs', '        promoted.push(step.name)\n        await applyTriggers(step)\n', '        await applyTriggers(step)\n        promoted.push(step.name)\n', GOOD],
  ['a promotion that took effect although wrangler reported a failure is not put back', 'release.mjs', '    if (!promoted.includes(at) && there?.versions.some((v) => v.version_id === uploaded[at])) promoted.push(at)\n', '', GOOD],
  ['a migration applied before wrangler failed does not count as applied', 'release.mjs', '    if (step.migration && there?.migrationTag !== step.migration.from) migrationApplied = true\n', '', GOOD],
  ['deploy.sh: rolls back though there is nothing to go back to', 'deploy.sh', 'if [ -n "$NO_BACK" ]; then\n', 'if false; then\n', GOOD],
  ['deploy.sh: a release that passed is not recorded', 'deploy.sh', '  if node deploy/release.mjs passed ${STAGE_ARGS[@]+"${STAGE_ARGS[@]}"}; then', '  if true; then', GOOD],
  ['deploy.sh: after a rollback the release that failed is expected', 'deploy.sh', ' --after-rollback || rc=$?', ' --no-hosts --no-app --no-docs --expect-release "$VIZ_RELEASE_SHA" || rc=$?', GOOD],
  // A Worker Cloudflare does not find yet, right after this run made it (10007).
  // The independent review of D120 (design/reviews/d120-operations.md).
  ['OPS-1: a read that fails after the last promotion ends the deploy', 'release.mjs', '  const after = await liveState(manifest.order, stage).catch((e) => {', '  const after = await liveState(manifest.order, stage).then((x) => x, (e) => {\n    throw e', GOOD],
  ['OPS-1: the record made without that read does not name the migration in force', 'release.mjs', 'migrationTag: s.migration?.to ?? before[s.name]?.migrationTag ?? null, release: tag', 'migrationTag: before[s.name]?.migrationTag ?? null, release: tag', GOOD],
  ['OPS-1: a read that fails after a rollback ends it', 'release.mjs', '    return { ...now, ...stateAfter(target, targetInfo, stage) }', '    throw e', GOOD],
  ['OPS-1: deploy.sh says that nothing was promoted where it does not know', 'deploy.sh', 'FAILED (see above). Which release each Worker serves is not known here', 'FAILED before anything was uploaded (see above)', GOOD],
  ['OPS-3: a rollback of some Workers is recorded as having passed', 'release.mjs', '  const passed = whole ? passedAt(full) : null\n', '  const passed = passedAt(full)\n', GOOD],
  ['OPS-3: a whole rollback to a release that passed does not say that it did', 'release.mjs', '  const passed = whole ? passedAt(full) : null\n', '  const passed = null\n', GOOD],
  ['OPS-3: a mix is recorded under the name of one release', 'release.mjs', 'const release = releases.length > 1 ? `mix (${servingWords(after, order)})` : ', 'const release = releases.length > 1 ? full.release : ', GOOD],
  ['OPS-3: a Worker with two versions at once is recorded with the others', 'release.mjs', '  const split = record.workers.filter((w) => !w.versionId)\n', '  const split = []\n', GOOD],
  ['OPS-4: a step of a rollback is tried once', 'release.mjs', '    for (const pause of [...restorePauses(), null]) {', '    for (const pause of [null]) {', GOOD],
  ['OPS-4: a step of a rollback that is given up counts as done', 'release.mjs', '        if (pause === null) throw e\n        log(', '        if (pause === null) break\n        log(', GOOD],
  ['OPS-4: a promotion whose Workers do not go back leaves no summary', 'release.mjs', '          } catch (x) {\n', '          } catch (x) {\n            throw x\n', GOOD],
  ['OPS-5: where neither may be restored whole, the last good release is named, and what was promoted stays', 'release.mjs', "const from = candidates.includes('serving') ? 'serving' : (candidates[0] ?? 'serving')", "const from = candidates[0] ?? 'serving'", GOOD],
  ['OPS-6: only the first release that serves is looked at for trailers', '../.github/workflows/deploy.yml', '          for release in ${serving:-none}; do\n', '          for release in $(echo "${serving:-none}" | cut -d" " -f1); do\n', LOST],
  ['OPS-7: a record that could not be written is said in the log only', 'release.mjs', '    if (process.env.GITHUB_ACTIONS) log(`::warning title=The last good', '    if (false) log(`::warning title=The last good', GOOD],
  ['OPS-7: nobody is told how to record it', 'release.mjs', 'may go back to an older one. ${remedy}`', 'may go back to an older one.`', GOOD],
  ['OPS-8: a record whose version is no version id is used', 'lib/good.mjs', 'UUID.test(w.versionId))', 'true)', GOOD],
  ['OPS-9: a queue that is gone stops the deploy', 'lib/losses.mjs', 'consumers`, undefined, { okStatuses: [404] })', 'consumers`)', LOST],
  ['OPS-2: deploy.sh asks nothing before the upload', 'deploy.sh', 'if [ $SMOKE -eq 1 ]; then\n', 'if false; then\n', GOOD],
  ['OPS-2: deploy.sh rolls back for what had failed before', 'deploy.sh', 'if [ $rc -eq 4 ] && [ "$BACK_FROM" = serving ]; then\n', 'if false; then\n', GOOD],
  ['OPS-2: what the broken half of a stopped deploy failed keeps the last good release out', 'deploy.sh', 'if [ $rc -eq 4 ] && [ "$BACK_FROM" = serving ]; then\n', 'if [ $rc -eq 4 ]; then\n', GOOD],
  ['OPS-2: deploy.sh does not compare with what failed before', 'deploy.sh', '--compare-before --expect-release', '--expect-release', GOOD],
  ['OPS-2: deploy.sh rolls back though it was asked not to', 'deploy.sh', 'if [ "${VIZ_NO_ROLLBACK:-0}" = 1 ]; then\n', 'if false; then\n', GOOD],
  ['OPS2-1: a key refused twice over what never passed is a pass', 'deploy.sh', 'if [ $rc -eq 0 ] && [ "$KEY_REFUSED" = 1 ] && [ "$BACK_FROM" = last-good ]; then\n', 'if false; then\n', GOOD],
  ['OPS2-1: a key refused twice over a release that passed fails the deploy', 'deploy.sh', '[ "$KEY_REFUSED" = 1 ] && [ "$BACK_FROM" = last-good ]; then\n', '[ "$KEY_REFUSED" = 1 ]; then\n', GOOD],
  ['OPS2-1: every release over what never passed fails', 'deploy.sh', '[ $rc -eq 0 ] && [ "$KEY_REFUSED" = 1 ] && [ "$BACK_FROM" = last-good ]; then\n', '[ $rc -eq 0 ] && [ "$BACK_FROM" = last-good ]; then\n', GOOD],
  ['OPS2-1: a refused key hides what else fails', 'deploy.sh', 'if [ $rc -eq 0 ] && [ "$KEY_REFUSED" = 1 ]', 'if [ "$KEY_REFUSED" = 1 ]', GOOD],
  ['OPS2-1: a way back is named where nothing goes back across', 'deploy.sh', 'if [ -n "$BACK" ] && [ -z "$FORWARD_ONLY$MIGRATED" ]; then PUT_BACK', 'if [ -n "$BACK" ]; then PUT_BACK', GOOD],
  ['OPS2-2: a good release is named though none is on record', 'deploy.sh', 'r&&r.possible&&r.recorded?r.to', 'r&&r.possible?r.to', GOOD],
  ['OPS2-2: the record does not say whether a good release is on record', 'release.mjs', 'recorded: Boolean(previous.good), ', '', GOOD],
  ['OPS2-2: the plan does not say how a repair stays', 'release.mjs', "  if (previous.from === 'last-good') log(", '  if (false) log(', GOOD],
  ['OPS2-2: the plan says it also over a release that may simply go back', 'release.mjs', "  if (previous.from === 'last-good') log(", '  if (true) log(', GOOD],
  ['OPS2-2: the checks that have to work are not named', 'deploy.sh', 'console.log(f.length?', 'console.log(false?', GOOD],
  ['OPS-2: the workflow does not pass the wish not to roll back', '../.github/workflows/deploy.yml', "${{ inputs.no_automatic_rollback && '1' || '0' }}", "'0'", ['test/workflow.test.mjs']],
  ['first deployment: 10007 is not retried', 'release.mjs', '      if (step.exists || !workerNotFoundYet(e)) throw e', '      throw e', GOOD],
  ['first deployment: every error is retried as 10007', 'release.mjs', '      if (step.exists || !workerNotFoundYet(e)) throw e', '      if (step.exists) throw e', GOOD],
  ['first deployment: 10007 is retried for a Worker that was there before (it is gone, not new)', 'release.mjs', '      if (step.exists || !workerNotFoundYet(e)) throw e', '      if (!workerNotFoundYet(e)) throw e', GOOD],
  ['first deployment: 10007 past the budget is taken as deployed', 'release.mjs', '  if (last.error) {\n    last.error.message', '  if (false) {\n    last.error.message', GOOD],
  // What a release takes away from the Workers it replaces (lib/losses.mjs), and the acknowledgements of it.
  ['losses: a binding that is gone is not said', 'lib/losses.mjs', "      if (!is) lose(b, was.type", "      if (false) lose(b, was.type", LOST],
  ['losses: a binding that points elsewhere is not said', 'lib/losses.mjs', 'else if (is.to !== null && was.to !== null && is.to !== was.to)', 'else if (false)', LOST],
  ['losses: a name that is another kind of binding now is not said', 'lib/losses.mjs', 'else if (is.type !== null && was.type !== is.type)', 'else if (false)', LOST],
  ['losses: a binding of a kind without a rule is taken for gone', 'lib/losses.mjs', "      if (typeof x.binding === 'string') out[x.binding] ??= { type: null, to: null }\n", '', LOST],
  ['losses: a cron that is gone is not said', 'lib/losses.mjs', "    if (gone.length) lose('cron',", "    if (false) lose('cron',", LOST],
  ['losses: a cron Cloudflare would keep is said to be taken away by the deploy', 'lib/losses.mjs', '${crons === undefined ? ', '${false ? ', LOST],
  ['losses: a queue consumer that is gone is not said', 'lib/losses.mjs', 'if (!(config.queues?.consumers ?? []).some((c) => c.queue === q)) lose(', 'if (false) lose(', LOST],
  ['losses: what the deploy stamps on every version counts as a setting', 'lib/losses.mjs', '(VAR.has(b.type) && STAMP.test(b.name))', 'false', LOST],
  ['losses: a secret counts as a binding of the configuration', 'lib/losses.mjs', '/^secret/.test(b.type)', 'false', LOST],
  ['losses: a stage asked to go without the web app is refused for its files', 'lib/losses.mjs', "      if (was.type === 'assets' && manifest.withoutApp === true) continue\n", '', LOST],
  ['losses: the queues of another deployment of viz are asked about', 'lib/losses.mjs', 'x.queue_name.startsWith(stage ? `viz-${stage}-` : \'viz-\')', "x.queue_name.startsWith('viz-')", LOST],
  ['losses: a stage\'s queue is acknowledged by its own name only', 'lib/losses.mjs', 'manifest.stage ? String(name).replace(`viz-${manifest.stage}-`, \'viz-\') : String(name)', 'String(name)', LOST],
  ['losses: an acknowledgement for one Worker counts for another', 'release.mjs', 'if (m[2] === \'/\' || !m[3].includes(\':\')) out.add(`${m[1]}${m[2]}${m[3]}`)', 'for (const w of [m[1], \'viz-ingest\']) out.add(`${w}${m[2]}${m[3]}`)', LOST],
  ['losses: the plan lists them and does not refuse', 'release.mjs', 'const problems = [...idsOptionalProblems(manifest), ...plan.problems, ...lossProblems(taken, stage), ', 'const problems = [...idsOptionalProblems(manifest), ...plan.problems, ', LOST],
  ['losses: the deploy goes on without an acknowledgement', 'release.mjs', 'const refusals = [...idsOptionalProblems(manifest), ...plan.problems, ...lossProblems(taken, stage), ', 'const refusals = [...idsOptionalProblems(manifest), ...plan.problems, ', LOST],
  ['losses: what was acknowledged is taken away without a word', 'release.mjs', '  for (const l of taken) if (l.acked) log(', '  for (const l of []) if (l.acked) log(', LOST],
  ['losses: during a gradual deployment only the first version counts', 'release.mjs', 'Object.assign({}, ...infos.map(bindingsOfVersion))', 'bindingsOfVersion(infos[0])', LOST],
  ['losses: a version Cloudflare does not show passes for one that binds nothing', 'release.mjs', '  for (const n of there) if (live[n].bindings === null) log(', '  for (const n of []) if (live[n].bindings === null) log(', LOST],
  ['a stage that does not exist yet needs its migrations acknowledged', 'release.mjs', ' && !(manifest.stage && !now.exists)) problems.push(', ') problems.push(', ['test/release.test.mjs']],
  ['a stage\'s Worker that has storage migrates without an acknowledgement', 'release.mjs', ' && !(manifest.stage && !now.exists)) problems.push(', ' && !manifest.stage) problems.push(', ['test/release.test.mjs']],
  ['a new production Worker migrates without an acknowledgement', 'release.mjs', ' && !(manifest.stage && !now.exists)) problems.push(', ' && now.exists) problems.push(', ['test/release.test.mjs']],
  ['a failure that running the command again cures asks for a commit instead', 'release.mjs', '    const again = workerNotFoundYet(e) || versionNotFoundYet(e)\n', '    const again = false\n', GOOD],
]

// --check: which mutants no longer apply to the source. Changes nothing, so it may run in the work tree.
if (process.argv[2] === '--check') {
  const stale = MUTANTS.filter(([, file, from]) => readFileSync(join(DEPLOY_DIR, file), 'utf8').split(from).length !== 2)
  for (const [name, file] of stale) console.log(`NOT APPLIED  ${name} (pattern not found exactly once in ${file})`)
  console.log(`${MUTANTS.length - stale.length} of ${MUTANTS.length} mutants apply`)
  process.exit(stale.length ? 1 : 0)
}

try {
  execFileSync('git', ['rev-parse', '--is-inside-work-tree'], { cwd: DEPLOY_DIR, stdio: 'pipe' })
  console.error('Refusing to mutate sources inside a git work tree. Copy the tree first (see above).')
  process.exit(2)
} catch {
  // not a work tree: go on
}

const TESTS = ['test/release.test.mjs', 'test/release-checks.test.mjs', 'test/configure.test.mjs', 'test/review-d69.test.mjs', 'test/workflow.test.mjs', 'test/oauth-gate.test.mjs', 'test/resources.test.mjs', 'test/r2-batch.test.mjs', 'test/upgrade-production.test.mjs', 'test/domains.test.mjs', 'test/smoke.test.mjs']
// A mutant may name the test files that hold its property (a fifth element); only those run for it.
const run = (tests = TESTS) => {
  try {
    execFileSync('node', ['--test', '--test-concurrency=2', ...tests], { cwd: DEPLOY_DIR, stdio: 'pipe', timeout: 900_000 })
    return { failed: false, detail: '' }
  } catch (e) {
    const out = String(e.stdout ?? '') + String(e.stderr ?? '')
    // A test file that does not load is reported under its own name: that is no test failing, not a kill.
    const names = [...out.matchAll(/^not ok \d+ - (.+)$/gm)].map((m) => m[1]).filter((n) => !/^test\/[^ ]+\.test\.mjs$/.test(n))
    // Killed means a test ran and failed; a suite that did not load or finish is reported as such.
    return { failed: names.length > 0, crashed: names.length === 0, count: names.length, detail: names.slice(0, 2).join(' | ') || out.split('\n').slice(-5).join(' ') }
  }
}

const only = process.argv[2]
// `re:<pattern>` chooses the mutants whose name matches a regular expression.
const chosen = MUTANTS.filter(([name]) => !only || (only.startsWith('re:') ? new RegExp(only.slice(3)).test(name) : name.includes(only)))
const base = run([...new Set(chosen.flatMap(([, , , , tests]) => tests ?? TESTS))])
if (base.failed || base.crashed) {
  console.error(`the unmutated tests fail (${base.detail}); fix that first`)
  process.exit(2)
}
let killed = 0
for (const [name, file, from, to, tests] of chosen) {
  const path = join(DEPLOY_DIR, file)
  const original = readFileSync(path, 'utf8')
  if (original.split(from).length !== 2) {
    console.log(`NOT APPLIED  ${name} (pattern not found exactly once in ${file})`)
    continue
  }
  writeFileSync(path, original.replace(from, () => to)) // literal: a $& in a replacement is text, not the match
  let r
  try {
    r = run(tests)
  } finally {
    writeFileSync(path, original)
  }
  if (r.failed) killed++
  console.log(`${r.failed ? `KILLED (${r.count})` : r.crashed ? 'NO RUN  ' : 'SURVIVED'}  ${name}${r.detail ? `  ← ${r.detail}` : ''}`)
}
console.log(`${killed} of ${chosen.length} killed`)
process.exit(killed === chosen.length ? 0 : 1)
