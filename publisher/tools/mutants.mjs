#!/usr/bin/env node
/**
 * Mutation checks (AGENTS.md, "Tests must have teeth"). Each mutant breaks one safety
 * property in the source; the workerd suite must fail.
 *
 * Mutants are applied to a COPY of the component, never in place: others commit and snapshot
 * the shared tree while this runs (AGENTS.md). The copy is made once, under `$MUTANT_DIR` (or a
 * fresh directory under the system temp dir), with the layout the imports need:
 *
 *   <dir>/publisher/   src, test, tools, configs; node_modules is a symlink to the real one
 *   <dir>/contracts/   copied
 *   <dir>/ledger/      src/, bench/asbuilt/ and bench/before/ copied (the test worker drives the real ledgers)
 *
 * Each mutant edits one file of the copy, runs the suites it names (at most 2 workers), and
 * puts the copy's file back. The shared tree is only read.
 *
 * Usage: node tools/mutants.mjs [id ...]
 *        node tools/mutants.mjs --check   runs nothing: every edit still applies, once (deploy/ci/mutants-check.cjs)
 */
import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const source = resolve(import.meta.dirname, '..')
const repo = resolve(source, '..')
/** Makes the copy and returns its `publisher/`. */
function makeCopy() {
  const dir = process.env.MUTANT_DIR ? resolve(process.env.MUTANT_DIR) : mkdtempSync(join(tmpdir(), 'viz-publisher-mutants-'))
  if (dir === repo || dir.startsWith(`${repo}/`)) throw new Error(`MUTANT_DIR must be outside the shared tree (${repo})`)
  const root = join(dir, 'publisher')
  mkdirSync(root, { recursive: true })
  for (const f of ['src', 'test', 'tools/mutants.mjs', 'package.json', 'tsconfig.json', 'vitest.config.ts', 'wrangler.jsonc', 'wrangler.test.jsonc']) {
    cpSync(join(source, f), join(root, f), { recursive: true })
  }
  if (!existsSync(join(root, 'node_modules'))) symlinkSync(join(source, 'node_modules'), join(root, 'node_modules'))
  cpSync(join(repo, 'contracts'), join(dir, 'contracts'), { recursive: true })
  cpSync(join(repo, 'ledger', 'src'), join(dir, 'ledger', 'src'), { recursive: true })
  cpSync(join(repo, 'ledger', 'bench', 'asbuilt'), join(dir, 'ledger', 'bench', 'asbuilt'), { recursive: true })
  cpSync(join(repo, 'ledger', 'bench', 'before'), join(dir, 'ledger', 'bench', 'before'), { recursive: true })
  console.log(`mutating a copy under ${dir}`)
  return root
}

const P = 'src/publisher.ts'
const L = 'src/log.ts'
const I = 'src/iceberg.ts'
const N = 'src/nudge.ts'

const mutants = [
  { id: 'M1', what: 'skip the conditional write (metadata is written unconditionally)', file: P,
    edits: [["{ onlyIf: { etagDoesNotMatch: '*' }, httpMetadata: { contentType: 'application/json' } }", "{ httpMetadata: { contentType: 'application/json' } }"]] },
  { id: 'M2', what: 'apply log entries out of order (changes replayed newest first)', file: P,
    edits: [['    for (const c of log.changes) {\n      if (c.version <= start) continue', '    for (const c of [...log.changes].reverse()) {\n      if (c.version <= start) continue']] },
  { id: 'M3', what: 'ignore a gap in the versions (first layout)', file: L, tests: ['test/segments.test.ts'],
    edits: [['while (run < listed.length && listed[run] === start + 1 + run) run++', 'while (run < listed.length) run++']] },
  { id: 'M4', what: 'publish gross instead of net changes (a removal of a not-yet-published file is ignored)', file: P,
    edits: [['          if (work.has(r.key)) work.delete(r.key)\n          else gone.add(r.key)', '          if (work.get(r.key) === null) work.delete(r.key)\n          else if (!work.has(r.key)) gone.add(r.key)']] },
  { id: 'M5', what: 'drop DELETED handling (a removed file stays a live entry in the rewritten manifest)', file: P,
    edits: [['return { file: toLive(r), status: gone ? STATUS_DELETED : STATUS_EXISTING }', 'return { file: toLive(r), status: STATUS_EXISTING }']] },
  { id: 'M6', what: 'removed files are not taken out of the manifests at all', file: P,
    edits: [['for (const r of removedRows) mark(r.manifest).add(r.key)', 'for (const r of [] as typeof removedRows) mark(r.manifest).add(r.key)']] },
  { id: 'M7', what: 'sweep without a grace period (an unreferenced object is deleted when first seen)', file: P,
    edits: [['if (!row) {\n          this.sql.exec(`INSERT INTO ${orphan}', 'if (false) {\n          this.sql.exec(`INSERT INTO ${orphan}'], ['} else if ((row.since as number) + cfg.orphanGraceMs <= now) {', '} else if (true) {']] },
  { id: 'M8', what: 'cursor saved before the metadata is written', file: P,
    edits: [['    report.bytes.metadata = await this.putMetadata(', '    this.ctx.storage.transactionSync(() => {\n      for (const [tenant, c] of plan.cursors) this.setCursor(table, tenant, c)\n    })\n    report.bytes.metadata = await this.putMetadata(']] },
  { id: 'M9', what: 'wrong partition value (day off by one)', file: I,
    edits: [['  return { tenant: f.tenant, day: dayToInt(f.day) }\n', '  return { tenant: f.tenant, day: dayToInt(f.day) + 1 }\n']] },
  { id: 'M10', what: 'sweep on a stale view (no check that R2 has a newer metadata version)', file: P,
    edits: [['    if (await store.head(this.metaKey(table, state.version + 1))) {\n      await this.resync(store, cfg, table)\n      state = this.state(table)', '    if (false) {\n      await this.resync(store, cfg, table)\n      state = this.state(table)']] },
  { id: 'M11', what: 'sweep treats only the current snapshot as referenced', file: P,
    edits: [['      if (!files) return out\n      for (const f of files) referenced.add(f)', "      if (!files) return out\n      if (s['snapshot-id'] !== meta['current-snapshot-id']) continue\n      for (const f of files) referenced.add(f)"]] },
  { id: 'M12', what: 'a removed file is handed to deletion while a retained snapshot references it', file: P,
    edits: [['this.recordRemoved(table, f.tenant, f.key, seq, null)', 'this.recordRemoved(table, f.tenant, f.key, seq, now - 365 * 86_400_000)']] },
  { id: 'M13', what: 'a snapshot goes the window after it was committed, not after it was replaced', file: I,
    edits: [["i === all.length - 1 || all[i + 1]!['timestamp-ms'] >", "i === all.length - 1 || all[i]!['timestamp-ms'] >"]] },
  { id: 'M14', what: 'a lost conditional write is treated as success', file: P,
    edits: [["    if (put === null) {\n      // Another writer committed this version. Take its state and start over.", "    if (put === null && false) {\n      // Another writer committed this version. Take its state and start over."]] },
  { id: 'M15', what: 're-base ignores the new base (an older incarnation cursor continues as if nothing happened)', file: P,
    edits: [['const rebase = !cursor || cursor.ledgerIncarnation < log.incarnation', 'const rebase = !cursor']] },
  // ── versioned storage and formats (contracts/COMPATIBILITY.md): run against compat and golden tests ──
  { id: 'M16', what: 'the publisher serves storage a newer release wrote (guard removed)', file: P, tests: ['test/compat.test.ts'],
    edits: [['    if (refused) throw new SchemaTooNewError(refused)\n', '']] },
  { id: 'M17', what: 'a refusing publisher publishes from its alarm (and writes)', file: P, tests: ['test/compat.test.ts'],
    edits: [["    if (refused) {\n      // Keep the alarm for the release that owns this storage; touch nothing else.\n      await this.ctx.storage.setAlarm(Date.now() + refused.retryAfterMs)\n      return\n    }\n    const tenants", '    const tenants']] },
  { id: 'M18', what: 'rebuilds its view from metadata a newer publisher wrote (no check in resync)', file: P, tests: ['test/compat.test.ts'],
    edits: [["    checkMetadata(meta, this.metaKey(table, version))\n    const current = meta.snapshots.find((s) => s['snapshot-id'] === meta['current-snapshot-id'])\n    let manifests", "    const current = meta.snapshots.find((s) => s['snapshot-id'] === meta['current-snapshot-id'])\n    let manifests"]] },
  { id: 'M18b', what: 'rebuilds a lost table in steps from metadata a newer publisher wrote (no check in rebuildStep)', file: P, tests: ['test/compat.test.ts', 'test/steps.test.ts'],
    edits: [["    checkMetadata(meta, this.metaKey(table, version))\n    const current = meta.snapshots.find((s) => s['snapshot-id'] === meta['current-snapshot-id'])\n    const kept", "    const current = meta.snapshots.find((s) => s['snapshot-id'] === meta['current-snapshot-id'])\n    const kept"]] },
  { id: 'M19', what: 'a ledger change of an unknown version is applied as if it were known (first layout)', file: L, tests: ['test/compat.test.ts'],
    edits: [["  if ('unsupported' in r) return new Unsupported(`version ${version}: ${r.unsupported}`)\n", "  if ('unsupported' in r) return { ...c, removedFiles: [] } as LogChange\n"]] },
  { id: 'M20', what: 'a released migration edited in place (version 1 loses an index)', file: 'src/schema.ts', tests: ['test/compat.test.ts'],
    edits: [['CREATE INDEX IF NOT EXISTS removed_tenant ON removed (tenant);\n', '']] },
  { id: 'M21', what: 'a field id reassigned (tenant of metric_samples takes the next id)', file: I, tests: ['test/golden.test.ts'],
    edits: [["    tenant: { id: 5, name: 'tenant', type: 'string' },\n    day: { id: 6, name: 'day', type: 'date' },", "    tenant: { id: 7, name: 'tenant', type: 'string' },\n    day: { id: 6, name: 'day', type: 'date' },"]] },
  { id: 'M22', what: 'the cursors object changes shape without a format version', file: P, tests: ['test/golden.test.ts'],
    edits: [['JSON.stringify({ v: CURSORS_FORMAT_VERSION, table, cell: this.cell, snapshotId, cursors })', 'JSON.stringify({ table, cell: this.cell, snapshotId, cursors })']] },
  // ── the segment log: stop at what is unknown, never skip a hole (contracts/LEDGER-LOG.md "Readers") ──
  { id: 'S1', what: 'a segment of an unknown version or kind is skipped and the segments after it applied', file: L, tests: ['test/compat.test.ts'],
    edits: [["      if (r.status !== 'ok') {\n        // Stop before this segment, whatever came after it. Never skip it.", "      if (r.status === 'unsupported') continue\n      if (r.status !== 'ok') {\n        // Stop before this segment, whatever came after it. Never skip it."]] },
  { id: 'S2', what: 'the reader claims a segment version it was not taught (its pin raised to 2)', file: L, tests: ['test/compat.test.ts'],
    edits: [['export const LEDGER_SEGMENT_VERSION = 1', 'export const LEDGER_SEGMENT_VERSION = 2']] },
  { id: 'S3', what: 'a file of a table this code does not know is ignored instead of refused', file: L, tests: ['test/compat.test.ts'],
    edits: [["    if (!TABLES.has(f.table)) return { unsupported: `change ${c.version} adds a file of table ${JSON.stringify(f.table)}, which this publisher does not know` }\n", '']] },
  { id: 'S4', what: 'a hole between two segments is read past', file: L,
    edits: [['      if (s.first > prev.last + 1) {', '      if (false) {']] },
  { id: 'S5', what: 'a hole right after the cursor is read past (no segment holds cursor + 1)', file: L,
    edits: [["    if (!holding) return result('gap', { base, start: after, gapAt: after + 1, detail: `version ${after + 1} of incarnation ${incarnation} is in no segment; the next one starts at ${refs[0]!.first}` })\n    refs = [holding, ...refs]", '    if (holding) refs = [holding, ...refs]']] },
  { id: 'S6', what: 'overlapping segments are accepted', file: L, tests: ['test/segments.test.ts'],
    edits: [['      if (s.first <= prev.last) {', '      if (false) {']] },
  { id: 'S7', what: 'a cursor inside a segment re-reads that segment from its start (changes at or below the cursor applied again)', file: L, tests: ['test/segments.test.ts'],
    edits: [['        if (c.version > start) changes.push(c)', '        changes.push(c)']] },
  // ── a re-base from checkpoint parts (test/checkpoints.test.ts): verified, never partial, in order, bounded ──
  { id: 'K1', what: 'skip the size check: parts that do not add up to the bytes the manifest names are used', file: L, tests: ['test/checkpoints.test.ts'],
    edits: [["    if (bytes !== man.bytes) throw new Stop('corrupt', `${where}: its parts are ${bytes} bytes, its manifest says ${man.bytes}`)\n", '']] },
  { id: 'K2', what: 'skip the record check: parts that do not hold the files and tombstones the manifest names are used', file: L, tests: ['test/checkpoints.test.ts'],
    edits: [['    if (files !== man.files || tombstones !== man.tombstones) {', '    if (false) {']] },
  { id: 'K3', what: 'a missing part is skipped (the checks after it still see the shortfall)', file: L, tests: ['test/checkpoints.test.ts'],
    edits: [["      if (!got) throw new Stop('incomplete', `${where} names part ${part} (attempt ${man.attempt}), which is not in R2`)", '      if (!got) continue']] },
  { id: 'K4', what: 'publish after a missing part: skipped, with no check left to notice', file: L, tests: ['test/checkpoints.test.ts'],
    edits: [
      ["      if (!got) throw new Stop('incomplete', `${where} names part ${part} (attempt ${man.attempt}), which is not in R2`)", '      if (!got) continue'],
      ['    if (files !== man.files || tombstones !== man.tombstones) {', '    if (false) {'],
      ["    if (bytes !== man.bytes) throw new Stop('corrupt', `${where}: its parts are ${bytes} bytes, its manifest says ${man.bytes}`)\n", ''],
    ] },
  { id: 'K5', what: 'read parts out of order (last to first, each checked against its own key)', file: L, tests: ['test/checkpoints.test.ts'],
    edits: [
      ['        const read = fetchPart(next++)', '        const read = fetchPart(man.parts - 1 - next++)'],
      ['{ tenant, ledgerIncarnation: incarnation, version: m.version, attempt: man.attempt, part })', '{ tenant, ledgerIncarnation: incarnation, version: m.version, attempt: man.attempt, part: man.parts - 1 - part })'],
    ] },
  { id: 'K6', what: 'parts applied without the key-order check (as a reader applying them as they arrive would need)', file: L, tests: ['test/checkpoints.test.ts'],
    edits: [['          if (lastFile !== null && compareKeys(f.key, lastFile) <= 0) throw', '          if (false) throw']] },
  { id: 'K7', what: 'the tombstones of a checkpoint are not recorded (the files it skipped leak)', file: P, tests: ['test/checkpoints.test.ts'],
    edits: [['  private recordStagedTombstones(table: LedgerTable, tenant: string, seq: number): void {\n', '  private recordStagedTombstones(table: LedgerTable, tenant: string, seq: number): void {\n    if (seq >= 0) return\n']] },
  { id: 'C1', what: 'unbounded concurrency: every part requested at once, and no connection limit', file: L, tests: ['test/checkpoints.test.ts'],
    edits: [['export const PART_WINDOW = 4', 'export const PART_WINDOW = Number.MAX_SAFE_INTEGER'], ['export const R2_CONNECTIONS = 6', 'export const R2_CONNECTIONS = Number.MAX_SAFE_INTEGER']] },
  { id: 'C2', what: 'no connection limit (the window of parts kept)', file: L, tests: ['test/checkpoints.test.ts'],
    edits: [['export const R2_CONNECTIONS = 6', 'export const R2_CONNECTIONS = Number.MAX_SAFE_INTEGER']] },
  { id: 'C3', what: 'no window of parts (the connection limit kept): every part read ahead into memory', file: L, tests: ['test/checkpoints.test.ts'],
    edits: [['export const PART_WINDOW = 4', 'export const PART_WINDOW = Number.MAX_SAFE_INTEGER']] },
  { id: 'C4', what: 're-bases of one publish read their checkpoints all at once (turns given without waiting): a window of parts per tenant', file: P, tests: ['test/checkpoints.test.ts'],
    edits: [['        const release = await turns.take()\n', '        const release = () => {}\n']] },
  { id: 'K8', what: 'a re-base that stopped still hands on its base: what it staged is published', file: L, tests: ['test/checkpoints.test.ts'],
    edits: [["      return result(ck.status, { detail: ck.reason })", "      return result('ok', { detail: ck.reason, base: { version: 0, source: 'checkpoint', format: 2, files: 0, tombstones: 0, objects: 0, window: 0, passedOver: [] } })"]] },

  // ── the span and log tables, published (D67; test/signals.test.ts, test/golden.test.ts) ──
  // U1, U2c, U3, U4 and U5 tested D64's reading-without-publishing and are retired with it: U1 and U3
  // are now no-ops (no table is unpublished), U2c, U4 and U5 edit code that no longer exists.
  { id: 'U2', what: 'a span file published into the metrics table (a tenant read from its cursor)', file: P, tests: ['test/signals.test.ts'],
    edits: [['        if (f.table !== table) continue\n        if (live(f.key))', "        if (f.table !== table && !(table === 'metric_samples' && f.table === 'spans')) continue\n        if (live(f.key))"]] },
  { id: 'U2b', what: 'a span file published into the metrics table (a re-base: the changes after its base)', file: P, tests: ['test/signals.test.ts'],
    edits: [['      if (f.table !== table) continue\n      const hour = table', "      if (f.table !== table && !(table === 'metric_samples' && f.table === 'spans')) continue\n      const hour = table"]] },
  { id: 'V1', what: 'a wrong field id in a nested type: the `name` field of a span event struct takes an unused id (71)', file: I, tests: ['test/golden.test.ts', 'test/signals.test.ts'],
    edits: [["col(63, 'time_unix_nano', 'long', true), col(64, 'name', 'string', true)", "col(63, 'time_unix_nano', 'long', true), col(71, 'name', 'string', true)"]] },
  { id: 'V1b', what: 'a wrong field id in a nested type, in the name mapping only: every list element mapped to the id after its own', file: I, tests: ['test/golden.test.ts', 'test/signals.test.ts'],
    edits: [["    if (t.type === 'list') return [node(t['element-id'], 'element', t.element)]", "    if (t.type === 'list') return [node(t['element-id'] + 1, 'element', t.element)]"]] },
  { id: 'V2', what: 'the hour transform off by one: a spans file\'s `start_time_hour` partition value is the next hour', file: I, tests: ['test/signals.test.ts'],
    edits: [["  if (table === 'spans') return { tenant: f.tenant, start_time_hour: spanHour(f.key, f.day) }", "  if (table === 'spans') return { tenant: f.tenant, start_time_hour: spanHour(f.key, f.day) + 1 }"]] },
  { id: 'V3', what: 'a span file published into the logs table (a tenant read from its cursor)', file: P, tests: ['test/signals.test.ts'],
    edits: [['        if (f.table !== table) continue\n        if (live(f.key))', "        if (f.table !== table && !(table === 'logs' && f.table === 'spans')) continue\n        if (live(f.key))"]] },
  { id: 'V3b', what: 'a span file published into the logs table (a re-base: the changes after its base)', file: P, tests: ['test/signals.test.ts'],
    edits: [['      if (f.table !== table) continue\n      const hour = table', "      if (f.table !== table && !(table === 'logs' && f.table === 'spans')) continue\n      const hour = table"]] },
  { id: 'V3c', what: 'a span file published into the logs table (a re-base: the files of its base or checkpoint staged as logs files too)', file: P, tests: ['test/signals.test.ts'],
    edits: [["        if (n === 0) throw new BaseRefused(`${f.key} is listed twice`)", "        if (n === 0) throw new BaseRefused(`${f.key} is listed twice`)\n        if (f.table === 'spans') sql.exec(`INSERT OR IGNORE INTO rebase_stage (tenant, tbl, tomb, key, day, rows, bytes, min_ts, max_ts, idx) VALUES (?, 'logs', 0, ?, ?, ?, ?, ?, ?, ?)`, tenant, f.key, f.day, f.rows, f.bytes, f.minTs, f.maxTs, typeof f.index === 'string' ? f.index : '')"]] },
  { id: 'V4', what: 'metric bytes changed: every snapshot summary, the metric tables\' too, gains a key', file: P, tests: ['test/signals.test.ts'],
    edits: [["        'viz.tenants': String(Object.keys(cursors).length),", "        'viz.tenants': String(Object.keys(cursors).length),\n        'viz.tables': String(TABLE_NAMES.length),"]] },
  { id: 'V4b', what: 'metric bytes changed: every manifest\'s Avro header, the metric tables\' too, names its table', file: I, tests: ['test/signals.test.ts'],
    edits: [["  'partition-spec-id': '0',\n  'format-version': '2',\n  content: 'data',\n})", "  'partition-spec-id': '0',\n  'format-version': '2',\n  content: 'data',\n  'viz.table': table,\n})"]] },
  { id: 'V5', what: 'a removed span or log file released at once, not by the snapshot rule (as D64 did, with no table to reference it)', file: P, tests: ['test/signals.test.ts'],
    edits: [['        this.recordRemoved(table, f.tenant, f.key, seq, null)', "        this.recordRemoved(table, f.tenant, f.key, seq, table === 'logs' || table === 'spans' || table === 'trace_index' ? now : null)"]] },
  { id: 'V6', what: 'a re-base stages no span or log files (D64\'s counting, without the count)', file: L, tests: ['test/signals.test.ts'],
    edits: [['    this.files++\n    this.f.push(f)', "    this.files++\n    if (f.table === 'spans' || f.table === 'trace_index' || f.table === 'logs') return\n    this.f.push(f)"]] },
  { id: 'V8', what: 'the conflict limit of two tables kept for five: a lost storage is not rebuilt in one publish', file: P, tests: ['test/signals.test.ts'],
    edits: [['++conflicts > TABLE_NAMES.length + 1)', '++conflicts > 3)']] },
  { id: 'V9', what: 'the span and log tables\' deadlines and orphan sightings kept with the metric tables\' (no migration 5): D64, a rollback target, wakes for ever', file: P, tests: ['test/signals.test.ts'],
    edits: [["const dueTable = (job: Job): 'due' | 'signal_due' => (job.startsWith('expire:') && !isMetricTable(job.slice('expire:'.length) as LedgerTable) ? 'signal_due' : 'due')", "const dueTable = (_job: Job): 'due' | 'signal_due' => 'due'"], ["const orphanTable = (table: LedgerTable): 'orphan' | 'signal_orphan' => (isMetricTable(table) ? 'orphan' : 'signal_orphan')", "const orphanTable = (_table: LedgerTable): 'orphan' | 'signal_orphan' => 'orphan'"]] },
  { id: 'V7b', what: 'a spans file outside its key\'s hour is published (the check removed, in a re-base\'s stage)', file: P, tests: ['test/signals.test.ts'],
    edits: [['        if (why) return { problem: `version ${start}: ${why}` }\n', '']] },
  { id: 'V7', what: 'a spans file outside its key\'s hour is published (the check removed, from the cursor)', file: P, tests: ['test/signals.test.ts'],
    edits: [["        const hour = table === 'spans' ? spanHourProblem(f) : null\n        if (hour) problem = `change ${c.version}: ${hour}`\n", '']] },

  // ── bounded work per publish (review M-6 of the D67 review) ──
  { id: 'R1', what: 'the cap removed: a publish starts every re-base it needs', file: P, tests: ['test/caps.test.ts'],
    edits: [['    if (budget.admitted.size > 0 && (budget.admitted.size >= cfg.maxRebasesPerPublish || budget.work >= cfg.maxRebaseFilesPerPublish)) return false\n', '']] },
  { id: 'R1b', what: 'the files a re-base staged are not counted: only the cap on tenants is left', file: P, tests: ['test/caps.test.ts'],
    edits: [['          budget.work += files.length\n', ''], ['          budget.work += n\n', '']] },
  { id: 'R2', what: 'progress not persisted: a re-base is not recorded as started, so one cut off is tried first again', file: P, tests: ['test/caps.test.ts'],
    edits: [['    this.sql.exec(`INSERT INTO rebase (tenant, started) VALUES (?, ?) ON CONFLICT (tenant) DO UPDATE SET started = excluded.started`, tenant, this.now())\n', '']] },
  { id: 'R2b', what: 'progress not used: re-bases taken by name, whenever they last started', file: P, tests: ['test/caps.test.ts'],
    edits: [['    candidates.sort((a, b) => rank(a) - rank(b) || (started.get(a) ?? -1) - (started.get(b) ?? -1) || (a < b ? -1 : a > b ? 1 : 0))', '    candidates.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))']] },
  { id: 'R3', what: 'the alarm not re-armed when work remains: a tenant left by the cap is dropped from pending', file: P, tests: ['test/caps.test.ts'],
    edits: [["        const done = new Set(tenants.filter((t) => t.status === 'ok' || t.status === 'no_log').map((t) => t.tenant))", "        const done = new Set(tenants.filter((t) => t.status === 'ok' || t.status === 'no_log' || t.status === 'deferred').map((t) => t.tenant))"]] },
  { id: 'R3b', what: 'the alarm re-armed for a retry, not to continue: a capped backlog moves a step a minute', file: P, tests: ['test/caps.test.ts'],
    edits: [['        await this.afterPublish(cfg, deferred)', '        await this.afterPublish(cfg)']] },
  { id: 'R3c', what: 'no lease: the alarm clears its publish deadline before publishing, so an invocation cut off leaves none', file: P, tests: ['test/caps.test.ts'],
    edits: [["      this.setDue('publish', this.now() + this.config().retryMs)\n      await this.rearm()\n", "      this.clearDue('publish')\n"]] },
  { id: 'R4', what: 'a lost storage re-based, not rebuilt from R2 first', file: P, tests: ['test/signals.test.ts'],
    edits: [['    if (read.some((t) => uncursored.get(t)!.length > 0) && !budget.closed) {', '    if (false) {']] },
  { id: 'R5', what: 'paging: a tenant read and not done keeps its place, so stuck tenants are read first every time', file: P, tests: ['test/caps.test.ts'],
    edits: [['ON CONFLICT (tenant) DO UPDATE SET since = MAX(since, excluded.since)`, t.tenant, now)', 'ON CONFLICT (tenant) DO NOTHING`, t.tenant, now)']] },
  { id: 'R5b', what: 'no paging: every pending tenant read in one publish', file: P, tests: ['test/caps.test.ts'],
    edits: [['    const read = order.slice(0, Math.max(1, cfg.maxTenantsPerPublish))', '    const read = order']] },
  { id: 'R6', what: 'starvation: a tenant waiting for its re-base is not read from the cursors it has (its metrics wait too)', file: P, tests: ['test/caps.test.ts'],
    edits: [['        if (!from) return null\n', '        if (!from || uncursored.get(tenant)!.length > 0) return null\n']] },
  { id: 'R7', what: 'an attempt started over after a conflict stops at the first tenant it may not admit, and skips those it admitted', file: P, tests: ['test/caps.test.ts'],
    edits: [['      if (!this.admit(cfg, budget, tenant)) continue\n', '      if (!this.admit(cfg, budget, tenant)) break\n']] },

  // ── re-bases and rebuilds kept across invocations (README, "Re-bases and rebuilds in steps") ──
  { id: 'P1', what: 'progress not persisted: the stage of a kept re-base is emptied with every attempt\'s scratch', file: P, tests: ['test/steps.test.ts', 'test/checkpoints.test.ts'],
    edits: [['      this.sql.exec(`DELETE FROM rebase_stage WHERE tenant NOT IN (SELECT tenant FROM rebase_step)`)', '      this.sql.exec(`DELETE FROM rebase_stage`)']] },
  { id: 'P1b', what: 'progress not persisted: a part is staged without recording how far the re-base got', file: P, tests: ['test/steps.test.ts', 'test/checkpoints.test.ts'],
    edits: [['          sql.exec(\n            `UPDATE rebase_step SET done = ?, files = ?, tombstones = ?, bytes = ?, last_file = ?, last_tomb = ?, moved = ? WHERE tenant = ?`,\n            a.part, a.files, a.tombstones, a.bytes, a.lastFile, a.lastTombstone, this.now(), tenant,\n          )\n', '']] },
  { id: 'P2', what: 'the marker not advanced: the parts staged are recorded, the next part to read is not', file: P, tests: ['test/steps.test.ts', 'test/checkpoints.test.ts'],
    edits: [['`UPDATE rebase_step SET done = ?, files = ?', '`UPDATE rebase_step SET done = done + 0 * ?, files = ?']] },
  { id: 'P2b', what: 'the marker not advanced: a manifest written ahead is recorded, how far its table got is not', file: P, tests: ['test/steps.test.ts'],
    edits: [['          step.written[table] = after\n', '']] },
  { id: 'P3', what: 'a stale half-stage used after an incarnation change (staging): a kept re-base resumed whatever incarnation and checkpoint it was of', file: P, tests: ['test/steps.test.ts'],
    edits: [['        if (kept && kept.incarnation !== incarnation) this.dropStep(tenant)\n', ''], ["if (kept && kept.source === 'checkpoint' && kept.target === null && kept.incarnation === ck.incarnation && kept.object === ck.key && kept.attempt === ck.attempt && kept.parts === ck.parts) {", "if (kept && kept.source === 'checkpoint' && kept.target === null && kept.done <= ck.parts) {"]] },
  { id: 'P3b', what: 'a stale half-stage used after an incarnation change (writing ahead): the incarnation not listed again', file: P, tests: ['test/steps.test.ts'],
    edits: [['    if (!fresh && (await latestIncarnation(store, this.cell, tenant)) !== step.incarnation) {', '    if (false) {']] },
  { id: 'P4', what: 'the budget ignored while staging: a checkpoint in parts never stops at a part boundary', file: P, tests: ['test/steps.test.ts'],
    edits: [['          return budget.work < cfg.maxRebaseFilesPerPublish\n', '          return true\n']] },
  { id: 'P4b', what: 'the budget ignored while writing ahead: every added file written in one publish', file: P, tests: ['test/steps.test.ts'],
    edits: [['        if (wrote && budget.work >= cfg.maxRebaseFilesPerPublish) return false\n', '']] },
  { id: 'P4c', what: 'the budget ignored while rebuilding: a whole table rebuilt in one publish', file: P, tests: ['test/steps.test.ts'],
    edits: [['ORDER BY ord`, table).toArray()) {\n      if (wrote && budget.work >= cfg.maxRebaseFilesPerPublish) return false\n', 'ORDER BY ord`, table).toArray()) {\n']] },
  { id: 'P4d', what: 'a re-base resumed from an earlier publish is committed whole when its staging ends (its added files written by that commit)', file: P, tests: ['test/steps.test.ts'],
    edits: [['    if (!budget.resumed.has(tenant) && budget.work <= cfg.maxRebaseFilesPerPublish) {', '    if (true) {']] },
  { id: 'P5', what: 'manifests written ahead committed without checking that they are still in R2', file: P, tests: ['test/steps.test.ts'],
    edits: [['    if (!(await this.aheadIntact(store, step))) return pending(', '    if (false) return pending(']] },
  { id: 'P6', what: 'the sweep treats manifests written ahead as orphans', file: P, tests: ['test/steps.test.ts'],
    edits: [['    for (const r of this.sql.exec(`SELECT path FROM rebase_manifest WHERE tbl = ?`, table)) referenced.add(r.path as string)\n', '']] },
  { id: 'P7', what: 'rebuild progress not persisted: a manifest decoded into live is not marked done', file: P, tests: ['test/steps.test.ts'],
    edits: [['        sql.exec(`UPDATE rebuild_manifest SET done = 1 WHERE tbl = ? AND path = ?`, table, m.path)\n', '']] },

  // ── the review of re-bases in steps (design/reviews/publisher-steps.md) ──
  { id: 'P8', what: 'M-3: the tombstones and transient keys of a commit recorded only after its metadata write (a cut between loses them)', file: P, tests: ['test/steps.test.ts', 'test/steps-review.test.ts'],
    edits: [['    this.ctx.storage.transactionSync(() => {\n      for (const t of plan.transient) this.recordRemoved(table, t.tenant, t.key, 0, now)\n      for (const x of staged) this.recordStagedTombstones(table, x.tenant, seq)\n    })\n', '']] },
  { id: 'P9', what: 'M-1: re-bases admitted after a publish has chosen a re-base in steps to commit', file: P, tests: ['test/steps.test.ts', 'test/steps-review.test.ts'],
    edits: [['    if (budget.finishing !== null) return false\n', '']] },
  { id: 'P10', what: 'M-1 (review X7): a re-base in steps committed in a publish that has already done bounded work (its own last writes included)', file: P, tests: ['test/steps.test.ts', 'test/steps-review.test.ts'],
    edits: [['    if (budget.finishing !== tenant && budget.work > 0) {', '    if (false) {']] },
  { id: 'P11', what: 'review X2: before a commit, manifests written ahead only HEADed, their added files not counted against the stage again', file: P, tests: ['test/steps.test.ts', 'test/steps-review.test.ts'],
    edits: [["      let good = step.written[table] === 'done' && ahead.manifests.reduce((n, m) => n + m.info.addedFiles, 0) === adds", "      let good = step.written[table] === 'done' && adds >= 0"]] },
  { id: 'P12', what: 'review X5: no tombstone staged for a key the changes after a re-base\'s start remove', file: P, tests: ['test/steps.test.ts', 'test/steps-review.test.ts'],
    edits: [["          if (!this.staged(d.table, tenant, d.key)) this.sql.exec(`INSERT OR IGNORE INTO rebase_stage (tenant, tbl, tomb, key, day, rows, bytes, min_ts, max_ts, idx) VALUES (?, ?, 1, ?, '', 0, 0, 0, 0, '')`, tenant, d.table, d.key)\n", '']] },
  { id: 'P13', what: 'review X11: the checkpoint a kept staging reads not read first (resumeKey always null): started over from a newer one', file: P, tests: ['test/steps.test.ts', 'test/steps-review.test.ts'],
    edits: [["        return kept && kept.source === 'checkpoint' && kept.target === null && kept.incarnation === incarnation ? kept.object : null", '        return kept ? null : null']] },
  { id: 'P14', what: 'M-2: locationPrefix may change while manifests are written ahead', file: P, tests: ['test/steps.test.ts', 'test/steps-review.test.ts'],
    edits: [["      if (ahead && patch.locationPrefix !== current) throw new Error('publisher: locationPrefix cannot change while a re-base has manifests written ahead of its commit')\n", '']] },
  { id: 'P15', what: 'm-5: a staging kept for a tenant whose log is gone is kept', file: P, tests: ['test/steps.test.ts', 'test/steps-review.test.ts'],
    edits: [["((budget.turned.has(tenant) && stopped) || log.status === 'no_log')", '(budget.turned.has(tenant) && stopped)']] },
  { id: 'P16', what: 'm-2: the rows of a rebuild overtaken by a rollback are left', file: P, tests: ['test/steps.test.ts', 'test/steps-review.test.ts'],
    edits: [['      this.sql.exec(`DELETE FROM rebuild_manifest WHERE tbl IN (SELECT name FROM tbl)`)\n      this.sql.exec(`DELETE FROM rebuild WHERE tbl IN (SELECT name FROM tbl)`)\n', '']] },

  // ── never upstream of ingest (D15), and nothing while idle (D34) ──
  { id: 'I1', what: 'a nudge waits for the publisher however long it takes', file: N, tests: ['test/triggers.test.ts'],
    edits: [['    return await Promise.race([call, late])', '    return await call']] },
  { id: 'I2', what: 'a refused nudge throws into its caller (the maintenance run): both the rejection handler and the catch removed', file: N, tests: ['test/triggers.test.ts'],
    edits: [['      () => true,\n      () => false,', '      () => true,\n      (e: unknown) => {\n        throw e\n      },'], ['  } catch {\n    return false\n  } finally {', '  } finally {']] },
  { id: 'I3', what: 'notify publishes at once instead of leaving it to the alarm', file: P, tests: ['test/triggers.test.ts'],
    edits: [["    this.dueNoLaterThan('publish', now + this.config().publishIntervalMs)\n    await this.rearm()\n  }", "    this.dueNoLaterThan('publish', now + this.config().publishIntervalMs)\n    await this.rearm()\n    await this.serial(() => this.publishNow(tenants.filter((t) => TENANT_ID.test(t))))\n  }"]] },
  { id: 'I4', what: 'the alarm keeps itself alive when nothing is due (an hourly wake)', file: P, tests: ['test/triggers.test.ts'],
    edits: [['      if ((await this.ctx.storage.getAlarm()) !== null) await this.ctx.storage.deleteAlarm()\n      return', '      await this.ctx.storage.setAlarm(Date.now() + 3_600_000)\n      return']] },
  { id: 'I5', what: 'a commit does not schedule the sweep of what it stopped referencing', file: P, tests: ['test/triggers.test.ts'],
    edits: [["    if (committed) this.dueNoLaterThan('sweep', this.now() + cfg.orphanGraceMs)\n", '']] },

  // ── what goes wrong is said, once; settings are read strictly (D113) ──
  { id: 'F1', what: 'a job of the alarm that fails is not said', file: P, tests: ['test/said.test.ts'],
    edits: [['      tell(e)\n', '']] },
  { id: 'F2', what: 'a job that works again is not said', file: P, tests: ['test/said.test.ts'],
    edits: [['      tell(null)\n', '']] },
  { id: 'F3', what: 'a tenant whose log stops its publication is not said', file: P, tests: ['test/said.test.ts'],
    edits: [['        for (const t of tenants) this.toldOf(t)\n', '']] },
  { id: 'F4', what: 'a tenant left for a later publish is said to be in trouble', file: P, tests: ['test/said.test.ts'],
    edits: [["    if (status === 'deferred' || status === 'invalid') return\n", '']] },
  { id: 'F5', what: 'every job that fails is one and the same trouble', file: P, tests: ['test/said.test.ts'],
    edits: [["sayTurn(this.sql, 'publisher.job', job, wrong,", "sayTurn(this.sql, 'publisher.job', 'job', wrong,"]] },
  { id: 'F6', what: 'the root of every URI in the metadata may be anything', file: P,
    edits: [['    checkSettings(env)\n', '']] },
  { id: 'F7', what: 'the health check passes with a setting that the publisher refuses', file: 'src/index.ts', tests: ['test/smoke.test.ts'],
    edits: [['    checkSettings(env)\n', '']] },
  { id: 'F8', what: 'configure stores any value', file: P,
    edits: [["    options('publisher', patch, CONFIG_FIELDS)\n", '']] },
  { id: 'F9', what: 'migration 8 leaves a quiet table without a deadline', file: 'src/schema.ts', tests: ['test/compat.test.ts'],
    edits: [["FROM tbl WHERE version > 0 AND", 'FROM tbl WHERE false AND']] },
  { id: 'F10', what: 'the deadlines of migration 8 have no alarm', file: P, tests: ['test/compat.test.ts'],
    edits: [["toArray().length > 0) await ctx.storage.setAlarm(Date.now())", 'toArray().length > 0) void 0']] },
  { id: 'F11', what: 'migration 8 keeps the deadlines of span and log tables with those of metrics', file: 'src/schema.ts', tests: ['test/compat.test.ts'],
    edits: [["['signal_due', `name NOT IN", "['due', `name NOT IN"]] },
  { id: 'F12', what: 'a checkpoint that is broken off is reported in the parser\'s words', file: 'src/log.ts', tests: ['test/said.test.ts'],
    edits: [["reason: e.message }\n    if (malformed(e)) return { status: 'corrupt', reason: `${where}: ${MALFORMED}` }\n    throw e\n  }\n}\n\n/** A re-base the publisher did not admit", "reason: e.message }\n    if (malformed(e)) return { status: 'corrupt', reason: `${where}: ${(e as Error).message}` }\n    throw e\n  }\n}\n\n/** A re-base the publisher did not admit"]] },
]

if (process.argv.includes('--check')) (await import('../../deploy/ci/mutants-check.cjs')).default(source, mutants.map((m) => ({ name: `${m.id} ${m.what}`, edits: m.edits.map(([from, to]) => [m.file, from, to]) })))

const only = process.argv.slice(2)
const results = []
const root = makeCopy()
const testsOf = (m) => m.tests ?? ['test/publisher.test.ts']
/** Runs these test files in the copy. */
const run = (tests) => {
  try {
    return { failed: false, out: execFileSync('npx', ['vitest', 'run', '--maxWorkers=2', '--no-fsModuleCache', ...tests], { cwd: root, encoding: 'utf8', env: { ...process.env, NO_COLOR: '1' }, stdio: ['ignore', 'pipe', 'pipe'], timeout: 600_000 }) } // no colours, which vitest adds on a CI machine: the failed tests are read from its lines
  } catch (e) {
    return { failed: true, out: `${e.stdout ?? ''}${e.stderr ?? ''}` || String(e.message) }
  }
}
const chosen = mutants.filter((m) => only.length === 0 || only.includes(m.id))
// The chosen mutants' tests must pass before the first of them: one that fails anyway, or cannot start, says nothing about any.
const unmutated = run([...new Set(chosen.flatMap(testsOf))])
if (unmutated.failed) {
  console.error(`the unmutated tests fail:\n${unmutated.out.split('\n').filter((l) => /FAIL|×|[Ee]rror|not found/.test(l)).slice(0, 8).join('\n') || unmutated.out.slice(0, 800)}`)
  process.exit(2)
}
for (const m of chosen) {
  const path = join(root, m.file)
  const original = readFileSync(path, 'utf8')
  let text = original
  for (const [from, to] of m.edits) {
    if (text.split(from).length !== 2) throw new Error(`${m.id}: the text to replace must occur exactly once in ${m.file}:\n${from}`)
    text = text.replace(from, () => to)
  }
  let r
  try {
    writeFileSync(path, text)
    r = run(testsOf(m))
  } finally {
    writeFileSync(path, original) // the copy's file, not the shared tree's
  }
  const { failed, out } = r
  const tests = [...new Set([...out.matchAll(/^\s*×\s+(.*?)(?:\s+\d+ms)?$/gm)].map((x) => x[1].trim()))]
  const summary = /Tests\s+(.*)/.exec(out)?.[1] ?? '?'
  results.push({ id: m.id, what: m.what, killed: failed && tests.length > 0, failing: tests.length, first: tests[0] ?? '', summary })
  console.log(`${m.id} ${failed && tests.length > 0 ? 'KILLED  ' : 'SURVIVED'} (${tests.length} tests fail) ${m.what}\n      e.g. ${tests[0] ?? '-'}`)
}
console.log('\n| # | Mutation | Result | A test that fails |\n|---|---|---|---|')
for (const r of results) console.log(`| ${r.id} | ${r.what} | ${r.killed ? `killed (${r.failing})` : 'SURVIVED'} | ${r.first} |`)
if (results.some((r) => !r.killed)) process.exitCode = 1
