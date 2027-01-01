// Mutation check on the flush logic: break one property at a time, run the suite, expect
// it to FAIL, restore the file.
//   node scripts/mutants.mjs [substring of a mutant name]
//   node scripts/mutants.mjs --stack      the same mutants against the end-to-end suite in ../stack
//   node scripts/mutants.mjs --check      runs nothing: every pattern still applies, once (deploy/ci/mutants-check.cjs)
//
// The tests must first pass without a mutant: any failure below counts as a kill, so a copy whose
// tests cannot start would kill every mutant. When they do not pass, the script exits with 2.
//
// AGENTS.md (Evidence): mutants are applied to a COPY of the tree in a scratch area, never in
// place in the shared checkout. The script refuses to run in a git checkout; copy the tree
// (with each component's node_modules linked) and run it from the copy's flush/.
import { execSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('../../', import.meta.url))
const CHECK = process.argv.includes('--check')
if (!CHECK && existsSync(`${ROOT}.git`)) {
  console.error(`mutants: ${ROOT} is a git checkout. Run this on a copy in a scratch directory (AGENTS.md, Evidence).`)
  process.exit(2)
}

const F = 'src/flush.ts'
const mutants = [
  ['shard acknowledged with the COMMITTED watermark instead of the logged one', F,
    'const logged = known ?? (await loggedWatermark(c, incarnation))',
    'const cw = await committedWatermark(c)\n  const logged = known ?? (cw && cw.incarnation === incarnation ? cw.seq : 0)'],
  ['PUT without If-None-Match', F, "    onlyIf: { etagDoesNotMatch: '*' },\n", ''],
  ['contiguity handling dropped (not_contiguous taken as admitted)', F,
    "      if (w >= seg.seqLo) throw new Stop('overlap', `the ledger's watermark ${w} is inside segment ${seg.seqLo}..${seg.seqHi}`)",
    "      if (w < seg.seqHi) return { outcome: 'admitted', result }"],
  ['two segments in one unit', F,
    '  const batches = await c.shard.readSegment(c.tenant, seg.seqLo, seg.incarnation, seg.seqHi)\n',
    `  let batches = await c.shard.readSegment(c.tenant, seg.seqLo, seg.incarnation, seg.seqHi)
  const following = (await c.shard.pendingSegments(c.tenant)).find((p) => p.seqLo === seg.seqHi + 1)
  if (batches && following) {
    batches = [...batches, ...((await c.shard.readSegment(c.tenant, following.seqLo, following.incarnation, following.seqHi)) ?? [])]
    seg = { ...seg, seqHi: following.seqHi }
  }
`],
  // spec/README.md F12: the read is bound to the incarnation and range the segment was listed with.
  ['F12: a segment is read unbound to its incarnation and range', F,
    'c.shard.readSegment(c.tenant, seg.seqLo, seg.incarnation, seg.seqHi)', 'c.shard.readSegment(c.tenant, seg.seqLo)'],
  ['F12: a refused bound read is not reported as an incarnation change', F,
    "    if (now?.incarnation !== seg.incarnation) throw new Stop('shard_incarnation_changed',", "    if (false) throw new Stop('shard_incarnation_changed',"],
  ['series file omitted from the unit', F,
    '  for (const f of encoded) {', "  for (const f of encoded.filter((x) => x.table !== 'metric_series')) {"],
  ['a refused PUT trusted without comparing the existing object', F,
    "  if (created !== null) return 'created'\n", "  if (created !== null) return 'created'\n  if (created === null) return 'exists'\n"],
  ['existing object compared by size only, not by hash', F,
    "  if (!sameBytes(stored, sha256)) throw new Stop('object_conflict', `${key} exists with a different SHA-256`)", ''],
  ['existing object compared by hash only when R2 kept a checksum', F,
    '  if (!stored) {\n', "  if (!stored) return 'exists'\n  if (!stored) {\n"],
  ['key hash not derived from the file bytes', F, '      sha256Hex: hex(digest),', "      sha256Hex: '0'.repeat(64),"],
  ['shard name not sanitised in the key', 'src/keys.ts', "const shard = p.shard.replaceAll('/', '_')", 'const shard = p.shard'],
  ['new shard incarnation not registered on incarnation_mismatch', F,
    '    await c.ledger.registerStream({ shard: c.shardName, incarnation: seg.incarnation })\n', ''],
  ['an older shard incarnation registered over a newer one', F, '    if (result.incarnation > seg.incarnation) {', '    if (false) {'],
  ['invalid answer from the ledger ignored', F,
    "      throw new Stop('invalid_unit', result.reason)", "      return { outcome: 'admitted', result }"],
  ['already-admitted segments encoded and reported again', F,
    'const isAdmitted = (seg: Segment) => committed !== null &&', 'const isAdmitted = (seg: Segment) => false &&'],
  ['gap in front of the first pending segment not detected', F,
    'if (first && first.seqLo > next && !(committed && committed.incarnation > incarnation)) {', 'if (false) {'],
  ['shard never told recorded', F, '  if (logged > 0) {\n    const r = await c.shard.recorded', '  if (false) {\n    const r = await c.shard.recorded'],
  ['shard told recorded BEFORE the unit is reported', F,
    '            const { outcome, result } = await report(c, seg, unit)',
    '            await c.shard.recorded(tenant, seg.incarnation, seg.seqHi)\n            const { outcome, result } = await report(c, seg, unit)'],
  ['one unit per file instead of one per segment', F,
    '  let result = await c.ledger.addUnit(unit)\n',
    '  for (const f of unit.files.slice(0, -1)) await c.ledger.addUnit({ ...unit, files: [f] })\n  let result = await c.ledger.addUnit({ ...unit, files: unit.files.slice(-1) })\n'],
  // S19 (D90): a run passes over what a concurrent run of the stream admitted meanwhile.
  ['S19: the watermark not re-read before each segment', F,
    'if (recheck && i > 0 && !isAdmitted(seg)) committed = await committedWatermark(c)', 'if (false) committed = await committedWatermark(c)'],
  ['S19: a segment passed over by sequence alone, whatever its incarnation', F,
    'const isAdmitted = (seg: Segment) => committed !== null && committed.incarnation === seg.incarnation && seg.seqHi <= committed.seq',
    'const isAdmitted = (seg: Segment) => committed !== null && seg.seqHi <= committed.seq'],
  // The adversarial review of D90 (design/reviews/d90-flush-recheck.md, M-1): its mutants R1-R3,
  // killed by test/recheck.test.ts. M-3: the re-read's range walks every series file again.
  ['R1: a segment passed over is still read, encoded and PUT', F,
    'if (seg === undefined || writes[j] !== undefined || isAdmitted(seg)) return',
    'if (seg === undefined || writes[j] !== undefined) return'],
  ['R2: a segment passed over is reported recorded at the committed watermark', F,
    'if (recheck && i > 0 && !isAdmitted(seg)) committed = await committedWatermark(c)',
    'if (recheck && i > 0 && !isAdmitted(seg)) { committed = await committedWatermark(c); if (isAdmitted(seg)) await c.shard.recorded(c.tenant, seg.incarnation, seg.seqHi) }'],
  ['R3: the re-read takes another stream\'s watermark', F,
    'if (recheck && i > 0 && !isAdmitted(seg)) committed = await committedWatermark(c)',
    "if (recheck && i > 0 && !isAdmitted(seg)) { const p = await c.ledger.plan({ table: 'metric_series', minTs: 1, maxTs: 0 }); const top = Math.max(0, ...p.watermarks.map((w) => w.seq)); committed = { incarnation: seg.incarnation, seq: top } }"],
  ['D90 after the fix pass: the re-read on by default', F,
    'const recheck = opts.recheckAdmitted ?? false', 'const recheck = opts.recheckAdmitted ?? true'],
  ['M-3: the watermark read walks every metric_series file', F,
    "minTs: Number.MAX_SAFE_INTEGER, maxTs: 0 })", 'minTs: 1, maxTs: 0 })'],
  // A batch that cannot be read (D113, point 14): test/aside.test.ts.
  ["aside: the flush does not say which batch it is", F,
    "if (unreadable.length === 0) throw e", "if (unreadable.length >= 0) throw e"],
  ["aside: a batch that can be read is set aside", 'src/aside.ts',
    "  if (readable(engine, payload)) return { status: 'readable' }\n", ""],
  ["aside: a batch of a newer format is set aside", 'src/aside.ts',
    "return { status: 'newer_format' }", "void 0"],
  ["aside: the shard gives up the bytes before R2 has them", 'src/aside.ts',
    "  await env.BUCKET.put(key, payload,", "  await shard.setAside(tenant, incarnation, seq, { sha256, key })\n  await env.BUCKET.put(key, payload,"],
  ["aside: the shard does not compare what R2 was given", '../shard/src/shard.ts',
    "    if (digest !== kept.sha256) return { status: 'changed' }\n", ""],
  ["aside: the loss is not said", '../shard/src/shard.ts',
    "    say('batch.set_aside', {", "    void ({"],
  ["aside: the bytes freed are not counted", '../shard/src/shard.ts',
    "    if (seq > s.sealedThrough) s.unsealedBytes -= done.freed\n", ""],
  ["aside: a batch whose rows are in files is set aside", '../shard/src/shard.ts',
    "seq = ? AND seq > ? AND payload IS NOT NULL`, tenant, seq, s.recordedThrough)", "seq = ? AND payload IS NOT NULL`, tenant, seq)"],
  ["aside: the empty batch is always one of metrics", '../shard/src/shard.ts',
    "const empty = emptyBatch(signal)", "const empty = emptyBatch(signal > 0 ? 1 : 1)"],
  ["aside: a segment with nothing left does not say so", F,
    "{ empty: true as const } : {}", "{} : {}"],
  ["aside: the ledger takes any unit without files", '../ledger/src/ledger.ts',
    "if ((unit.files.length === 0) !== (unit.empty === true))", "if (unit.files.length > 0 && unit.empty === true)"],
  ["aside: whatever an engine throws means that the batch cannot be read", 'src/aside.ts',
    "    if (!(e instanceof EngineError)) throw e\n", ""],
  ["aside: an engine that fails is taken to have read the batch", 'src/aside.ts',
    "    if (!(e instanceof EngineError)) throw e\n", "    if (!(e instanceof EngineError)) return true\n"],
  ["aside: a batch of a signal without an encoder cannot be read", 'src/aside.ts',
    "  if (!encoder) return true\n", "  if (!encoder) return false\n"],
  ["aside: what the ledger has and has not logged is set aside", 'src/aside.ts',
    "  if (committed && committed.incarnation === incarnation && seq <= committed.seq) return { status: 'not_held' }\n", ""],
  ["aside: a batch after the ledger's watermark is refused too", 'src/aside.ts', "&& seq <= committed.seq", ""],
  ["aside: a ledger that does not answer is taken to have nothing", 'src/aside.ts',
    "env.LEDGER.idFromName(tenant)), shardName })", "env.LEDGER.idFromName(tenant)), shardName }).catch(() => null)"],
  ["aside: a ledger that is at a later incarnation is no reason to refuse", 'src/aside.ts',
    "committed.incarnation > incarnation", "false"],
  ["aside: the shard does not look at the incarnation again after the digest", '../shard/src/shard.ts',
    "    const s = this.streams.get(tenant)\n    if (!s || s.incarnation !== incarnation) return { status: 'incarnation_mismatch', incarnation: s?.incarnation ?? 0 }\n    if (seq <= s.recordedThrough)", "    const s = this.streams.get(tenant)!\n    if (seq <= s.recordedThrough)"],
  ["aside: the shard does not look again whether the batch is in files", '../shard/src/shard.ts',
    "    if (seq <= s.recordedThrough) return { status: 'not_held' }\n    const signal", "    const signal"],
  ["aside: the payload replaced need not be the one in R2", '../shard/src/shard.ts',
    "WHERE tenant = ? AND seq = ? AND payload = ?`, tenant, seq, held.payload)", "WHERE tenant = ? AND seq = ?`, tenant, seq)"],
  ["aside: a sealed segment keeps the bytes and rows of what was set aside", '../shard/src/shard.ts',
    "      sql.exec(`UPDATE segment SET bytes = bytes - ?, rows = rows - ? WHERE tenant = ? AND seq_lo <= ? AND seq_hi >= ?`, freed, r.rows, tenant, seq, seq)\n", ""],
  ["aside: a unit without files always says that it is empty", F,
    "batches.every((b) => isEmptyBatch(b.payload))", "true"],
]
if (CHECK) (await import('../../deploy/ci/mutants-check.cjs')).default(`${ROOT}flush`, mutants.map(([name, file, from, to]) => ({ name, edits: [[file, from, to]] })))

const stack = process.argv.includes('--stack')
const only = process.argv.slice(2).find((a) => a !== '--stack')
/** The tests' output if they failed, or null. */
const failure = () => {
  // A module cache of its own for every run (AGENTS.md, shared machine): a copy whose
  // node_modules is a link shares the linked tree's cache and can load its files.
  // A fresh one per run, removed after: a reused directory may serve the previous mutant's code
  // (AGENTS.md; the D82 review lost three mutants' results this way).
  const cache = mkdtempSync(`${tmpdir()}/flush-mutant-cache-`)
  try {
    // At most two test workers (AGENTS.md, shared machine).
    execSync(`npx vitest run --maxWorkers=2 --fsModuleCachePath ${cache} ${stack ? 'test/e2e.test.ts' : 'test/flush.test.ts test/recheck.test.ts test/aside.test.ts'}`, { cwd: stack ? `${ROOT}stack` : `${ROOT}flush`, stdio: 'pipe', env: { ...process.env, NO_COLOR: '1' } })
    return null
  } catch (e) {
    return String(e.stdout) + String(e.stderr)
  } finally {
    rmSync(cache, { recursive: true, force: true })
  }
}

const chosen = mutants.filter(([name]) => !only || name.includes(only))
if (chosen.length === 0) {
  console.error(`no mutant is chosen by ${JSON.stringify(process.argv.slice(2))}`)
  process.exit(2)
}
const out = failure()
if (out !== null) {
  console.error(`the unmutated tests fail (${stack ? 'stack, test/e2e.test.ts' : 'test/flush.test.ts test/recheck.test.ts test/aside.test.ts'}):\n${out.split('\n').filter((l) => /FAIL|×|[Ee]rror|not found/.test(l)).slice(0, 8).join('\n') || out.slice(0, 800)}`)
  process.exit(2)
}
let survived = 0
for (const [name, file, from, to] of chosen) {
  const path = `${ROOT}flush/${file}`
  const original = readFileSync(path, 'utf8')
  if (!original.includes(from)) {
    console.log(`NOT APPLIED  ${name} (pattern not found in ${file})`)
    survived++
    continue
  }
  writeFileSync(path, original.replace(from, () => to))
  let out
  try {
    out = failure()
  } finally {
    writeFileSync(path, original)
  }
  const failed = out !== null
  const detail = failed ? [...out.matchAll(/^\s+× (.+?)(?: \d+ms)?$/gm)].map((m) => m[1]).slice(0, 3).join(' | ') || (out.match(/Error: .*/)?.[0] ?? '') : ''
  if (!failed) survived++
  console.log(`${failed ? 'KILLED  ' : 'SURVIVED'}  ${name}${detail ? `  ← ${detail}` : ''}`)
}
console.log(survived === 0 ? 'all mutants killed' : `${survived} mutant(s) survived`)
process.exit(survived === 0 ? 0 : 1)
