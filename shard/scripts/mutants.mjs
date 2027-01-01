// Mutation check for the shard's newer safety properties (early refusal, group commit, review
// fixes R-6, R-10, R-11(a), R-12, spec F12, names, versioned storage and messages, tail reads,
// registration before writes, time bounds of span and log batches and their reviews, the ingest
// byte rate of D85 and its test clock): break one at a time, run the tests that should notice,
// expect them to FAIL, restore the file. The older trigger and limit mutants are in
// stack/scripts/mutants.mjs. Each run gets a module cache of its own (AGENTS.md, Shared machine).
//   node scripts/mutants.mjs [substring of a mutant name]       (from shard/, in a COPY)
//   node scripts/mutants.mjs --check                             only check that every pattern applies
//
// The tests a chosen mutant names must first pass without it: any failure below counts as a kill, so
// a copy whose tests cannot start would kill every mutant. When they do not pass, it exits with 2.
//
// AGENTS.md (Evidence): never in place in the shared checkout; the script refuses to run inside
// a git checkout. Copy the repository without `.git` elsewhere, with a link to `shard/node_modules`.
// Of the others, the tests need `contracts/`, `ledger/src/`, `ledger/bench/`, `edge/src/`,
// `engine/wasm/js/` (with the built engine, which git does not hold) and `engine/wasm/test/`.
// Without one of them no test starts: the script looks for them first (NEEDS).
import { execSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('../../', import.meta.url))
const check = process.argv[2] === '--check'
if (!check && existsSync(`${ROOT}.git`)) {
  console.error(`mutants: ${ROOT} is a git checkout. Run this on a copy in a scratch directory (AGENTS.md, Evidence).`)
  process.exit(2)
}
const NEEDS = ['contracts', 'edge/src', 'engine/wasm/js', 'engine/wasm/test', 'ledger/src', 'ledger/bench/prereg']
const absent = NEEDS.filter((d) => !existsSync(ROOT + d))
if (!check && absent.length) {
  console.error(`the unmutated tests cannot start: this copy lacks ${absent.join(', ')}, which they import from, and every mutant would look killed.`)
  process.exit(2)
}

const F = 'src/shard.ts'
const W = '--maxWorkers=2'
const T = {
  group: `npx vitest run ${W} test/groupcommit.test.ts`,
  shard: `npx vitest run ${W} test/shard.test.ts`,
  review: `npx vitest run ${W} test/review.test.ts`,
  trigger: `npx vitest run ${W} test/trigger.test.ts test/review.test.ts`,
  compat: `npx vitest run ${W} test/compat.test.ts`,
  tail: `npx vitest run ${W} test/tail.test.ts`,
  pool: `npx vitest run ${W} test/pool.test.ts`,
  registration: `npx vitest run ${W} test/registration.test.ts`,
  bounds: `npx vitest run ${W} test/bounds.test.ts`,
  boundsAll: `npx vitest run ${W} test/bounds.test.ts test/bounds.edge.test.ts`,
  boundsCompat: `npx vitest run ${W} test/bounds.test.ts test/compat.test.ts`,
  recheck: `npx vitest run ${W} test/bounds.recheck.test.ts`,
  boundsRecheck: `npx vitest run ${W} test/bounds.test.ts test/bounds.recheck.test.ts`,
  reserve: `npx vitest run ${W} test/reserve.test.ts`,
  rate: `npx vitest run ${W} test/rate.test.ts`,
  rateCompat: `npx vitest run ${W} test/rate.test.ts test/compat.test.ts`,
  forget: `npx vitest run ${W} test/forget.test.ts`,
  all: `npx vitest run ${W}`,
}
const TT = 'src/tail.ts'
// The skip, decided from the index batch_time (review of D72, M-1): src/tail.ts SKIPPED_BY_BOUNDS and TIMED_TAIL_SQL.
const SKIP = '(t.max_ts < ? OR t.min_ts > ?))`'
const NOT_SKIPPED = 'AND NOT ${SKIPPED_BY_BOUNDS} ORDER BY b.seq`'
// Which reads decide by bounds at all (re-check of D72, r2-m-2): src/tail.ts compileFilter.
const BY_BOUNDS = '  const byBounds = timed && (!signals || signals.has(2) || signals.has(3))'
// The rate level (D85): src/shard.ts rateLevel, charge, rateRefusal, commitGroup, admit, alarm.
const RATE_ROWS = "      for (const r of this.ctx.storage.sql.exec(`SELECT at, bytes, rate FROM batch WHERE tenant = ? AND rate IS NOT NULL ORDER BY seq DESC`, tenant)) {\n        const at = r.at as number\n        const rate = r.rate as number"
const RATE_REACH = '        if (at + this.cfg.rateWindowMs + (this.cfg.tenantMaxBytes * 1000) / rate <= next) break'
const REPLAY = '      for (let i = rows.length - 1; i >= 0; i--) this.charge(b, rows[i]!.at, rows[i]!.bytes, rows[i]!.rate)'
const RATE_RETRY = "    return { status: 'backpressure', scope: 'rate', retryAfterMs: Math.max(1, Math.ceil(used - window) + 1) }"
const COMMIT_CHARGE = "      if (r.status !== 'ok' || r.duplicate || p.req.bytesPerSecond === undefined) return\n      const b = this.rates.get(p.req.tenant)\n      if (b) this.charge(b, p.now, p.bytes, p.req.bytesPerSecond)"
const APPEND_RATE = "      const rate = this.rateRefusal(req.tenant, req.bytesPerSecond, now)\n      if (rate) return rate\n      const plan = this.roomPlan(req.tenant, known, bytes, bytes, false)\n      if ('refusal' in plan) return plan.refusal\n      through = plan.through"
const FORGET_DUE = '      if (oldest !== undefined && oldest + this.cfg.fingerprintTtlMs <= now) this.forget(tenant, s, now)'
const FORGET_DROP = '    sql.exec(`DELETE FROM batch WHERE tenant = ? AND seq < ?`, tenant, kept ? (kept.seq as number) : s.discardedThrough + 1)'
// [name, file, from, to, tests]
const mutants = [
  // ── early refusal ──
  ['early refusal: no in-flight limit', F, '    if (!granted && this.overloaded(bytes)) {', '    if (false) {', T.group],
  ['early refusal: no Retry-After (0 ms)', F, '    return { status: \'backpressure\', scope: \'overload\', retryAfterMs: this.cfg.overloadRetryMs + Math.floor(Math.random() * this.cfg.overloadRetryMs) }', '    return { status: \'backpressure\', scope: \'overload\', retryAfterMs: 0 }', T.group],
  ['early refusal: the check reads the fingerprint first', F, '    if (!granted && this.overloaded(bytes)) {', '    if (!granted && this.ctx.storage.sql.exec(`SELECT 1 AS x FROM batch WHERE tenant = ? AND fingerprint = ?`, req.tenant, req.fingerprint).toArray().length === 0 && this.overloaded(bytes)) {', T.group],
  ['early refusal: in-flight appends are never released', F, '    this.inFlight -= group.length\n', '', T.group],
  // ── group commit ──
  ['group commit: a failed group answers ok', F, '        p.reject(e)\n        for (const j of p.joined) j.reject(e)', "        p.resolve({ status: 'ok', incarnation: 0, seq: 0, duplicate: false })\n        for (const j of p.joined) j.reject(e)", T.group],
  ['group commit: an append is answered before its group commits', F, '      this.group.push({ req, bytes, now, bounds, joined: [], resolve, reject })', "      this.group.push({ req, bytes, now, bounds, joined: [], resolve: () => undefined, reject })\n      resolve({ status: 'ok', incarnation: 0, seq: 0, duplicate: false })", T.group],
  ['group commit: a retry waiting in the open group is stored again', F, '    const twin = this.group.find((p) => p.req.tenant === req.tenant && p.req.fingerprint === req.fingerprint)', '    const twin = undefined as Pending | undefined', T.group],
  ['group commit: one transaction per append', F, '      else this.commitSoon(false)', '      else this.commitSoon(true)', T.group],
  ['group commit: the tenant cap ignores bytes waiting in the group', F, '(freed?.get(tenant) ?? 0) + waiting + this.grantedTo(tenant)', '(freed?.get(tenant) ?? 0) + this.grantedTo(tenant)', T.all],
  // ── review fixes ──
  ['R-6: the marker is believed present while it is deleted', F, '      this.setMarked(false)\n      await this.env.CONFIG.delete(key)', '      await this.env.CONFIG.delete(key)', T.trigger],
  ['R-10: a tail read of a stream the shard does not hold answers an empty ok', F, '      if (incarnation !== 0) {\n        if (!this.ledgerNs)', '      if (false) {\n        if (!this.ledgerNs)', T.shard],
  ['R-11(a): every metered append marks the window dirty', F, '      if (metered.w.add(req.seriesIds, req.seriesLimit ?? 0)) metered.dirtySince ??= now', '      metered.w.add(req.seriesIds, req.seriesLimit ?? 0)\n      metered.dirtySince ??= now', T.group],
  ['R-12: fingerprint expiry names no tenant', F, FORGET_DROP, FORGET_DROP.replace('WHERE tenant = ?', 'WHERE (? IS NOT NULL)'), T.forget],
  // ── spec F12: a segment read is bound to what was listed ──
  ['F12: readSegment ignores the incarnation', F, '    if (incarnation !== undefined && s?.incarnation !== incarnation) return null\n', '', T.review],
  ['F12: readSegment ignores the range', F, '    if (!seg || (seqHi !== undefined && seg.seq_hi !== seqHi)) return null', '    if (!seg) return null', T.review],
  // ── filtered, paged tail reads (D48) ──
  ['tail: the time range is ignored', 'src/tail.ts', '  const timed = f.minTs !== -Infinity || f.maxTs !== Infinity', '  const timed = false', T.tail],
  ['tail: series keys compared as signed, not unsigned', 'src/tail.ts', '      const id = (BigInt(dv.getUint32(p + 4, true)) << 32n) | BigInt(dv.getUint32(p, true))', '      const id = BigInt.asIntN(64, (BigInt(dv.getUint32(p + 4, true)) << 32n) | BigInt(dv.getUint32(p, true)))', T.tail],
  ['tail: the metric names are ignored', 'src/tail.ts', '      if (f.metrics && equalBytes(NAME, payload, nameAt, nameLen)) metricOk = (f.metrics.get(valueLen) ?? []).some((m) => equalBytes(m, payload, valueAt, valueLen))', '      if (f.metrics && equalBytes(NAME, payload, nameAt, nameLen)) metricOk = true', T.tail],
  ['tail: a label with another value does not exclude the series', 'src/tail.ts', '        else ok = false\n', '', T.tail],
  ['tail: a wanted label the series lacks does not exclude it', 'src/tail.ts', '    if (ok && matched !== f.present) ok = false', '    void matched', T.tail],
  ['tail: values copied as numbers', 'src/tail.ts', '    out.set(payload.subarray(valAt + 8 * i, valAt + 8 * i + 8), oVal + 8 * k)', '    ov.setFloat64(oVal + 8 * k, dv.getFloat64(valAt + 8 * i, true), true)', T.tail],
  ['tail: a page may pass its budget', F, '      if (bytes + kept.bytes.byteLength > limit) {', '      if (false) {', T.tail],
  ['tail: a batch that does not fit an empty page is dropped (truncation), not refused', F, "        if (batches.length === 0) return { status: 'page_limit', seq, bytes: kept.bytes.byteLength, maxBytes: limit, last: this.lastKept(tenant, f, seq, through) }", '        if (batches.length === 0) break', T.tail],
  ['tail: a cursor is not bound to its filter', F, ' || c.f !== binding.f || ', ' || ', T.tail],
  ['tail: a paged read does not check the discard fence', F, "    if (aboveSeq < s.discardedThrough) return { status: 'stale_watermark', incarnation, discardedThrough: s.discardedThrough }", "    if (opts === undefined && aboveSeq < s.discardedThrough) return { status: 'stale_watermark', incarnation, discardedThrough: s.discardedThrough }", T.tail],
  ['tail: a later page reads to the current end, not the first page\'s through', F, '      through = c.through\n', '', T.tail],
  ['tail: the scan budget is ignored', F, '      if (scannedBytes >= this.cfg.tailScanMaxBytes) {', '      if (false) {', T.tail],
  // ── registration before writes (D61). The same mutants with the integration traces of flush/
  //    and janitor/ as well: shard/README.md, "Mutation checks" (run over a copy of the tree). ──
  ['D61: acknowledge before logged (a committed registration is taken as logged)', F, '        logged = answer.logged === true', '        logged = true', T.registration],
  ['D61: acknowledge before logged (a new stream is accepted unregistered)', F, "    return this.mode() === 'lazy' || s.registered || s.nextSeq > 1", '    return true', T.registration],
  ['D61: an append parks on the registration instead of being refused', F, '        if (!this.accepts(s)) return this.registeringRefusal(req.tenant)', '        if (!this.accepts(s)) { await this.register(req.tenant); if (!this.accepts(s)) return this.registeringRefusal(req.tenant) }', T.registration],
  ['D61: 429 instead of a retryable scope (refused as `tenant`)', F, "    return { status: 'backpressure', scope: 'registering', retryAfterMs: Math.max(", "    return { status: 'backpressure', scope: 'tenant', retryAfterMs: Math.max(", T.registration],
  ['D111: a first refusal says to come back before a registration can be done', F, 'Math.max(ms, usually, asked)', 'Math.max(ms, asked)', T.registration],
  ['D111: every refusal says to wait for a whole registration', F, 'const usually = usual - Math.max(0, now - (r?.since ?? now))', 'const usually = usual', T.registration],
  ['D111: a refusal does not say when the ledger is asked again', F, 'Math.max(ms, usually, asked)', 'Math.max(ms, usually)', T.registration],
  ['D61: a read naming a lost stream does not start and register a fresh one', F, '        const fresh = this.createStream(tenant, 0, incarnation)', "        if (Date.now() > 0) return { status: 'incarnation_mismatch', incarnation: 0 }\n        const fresh = this.createStream(tenant, 0, incarnation)", T.registration],
  ['D61: an answer without `logged` (an older ledger) is taken as logged', F, '        logged = answer.logged === true', '        logged = answer.logged !== false', T.registration],
  ['D61: no single-flight', F, '    if (r.inFlight) return r.inFlight\n', '', T.registration],
  ['D61: no cap on registration calls in flight (m-5)', F, '    while (this.regSlots.all < slots) {', '    while (true) {', T.registration],
  ['D61: S5 is not healed (m-7)', F, '    if (!s || s.registered || s.incarnation !== r.incarnation || s.nextSeq !== 1) return', '    return', T.registration],
  ['D61: the alarm does not retry registrations', F, '    for (const tenant of ask) void this.register(tenant)\n', '', T.registration],
  ['D111: a call in flight past its deadline leaves it there', F, '      if (r.inFlight === null) ask.push(tenant)\n', '      if (r.inFlight !== null) continue\n      ask.push(tenant)\n', T.registration],
  ['D111: the alarm waits for the calls it starts', F, '    for (const tenant of ask) void this.register(tenant)\n', '    await Promise.allSettled(ask.map((tenant) => this.register(tenant)))\n', T.registration],
  ['D111: the alarm asks about each registration at its own time, never about those due a moment later', F, '      if (r.at > now + ALARM_SLACK_MS) continue\n', '      if (r.at > now) continue\n', T.registration],
  ['D111: a call starts without an alarm for the case that it is lost', F, '    await this.armBy(r.at).catch(() => undefined)\n', '', T.registration],
  ['D111: after a call no alarm is set for the next question', F, '    if (left) await this.armBy(left.at).catch(() => undefined)\n    else if', '    if', T.registration],
  ['D111: the alarm stays when the last stream is registered', F, '    else if (this.regs.size === 0) await this.arm().catch(() => undefined)\n', '', T.registration],
  ['D111: a call in flight has no deadline of its own', F, '    r.at = this.lostBy(Date.now())\n', '', T.registration],
  ['D111: a call that failed keeps its slot', F, '    } finally {\n      this.releaseRegSlot(turn)\n    }\n', '    } finally {\n      if (!failed) this.releaseRegSlot(turn)\n    }\n', T.registration],
  ['D111: a registered stream stays on the schedule', F, '    if (this.regs.get(tenant)?.incarnation === incarnation) this.regs.delete(tenant)\n', '', T.registration],
  ['D111: "not logged yet" waits by the number of questions', F, '(now - (r.asked ?? r.since)) / 4', 'this.cfg.registerBackoffMs * 2 ** (r.attempts - 1)', T.registration],
  ['D111: after errors it waits by the number of questions', F, ': now - r.failingSince\n', ': this.cfg.registerBackoffMs * 2 ** (r.attempts - 1)\n', T.registration],
  // ── whose turn it is (D111) ──
  ['D111 turns: new streams always go first', F, 'this.regWaiters[this.regTurn].length > 0 ? this.regTurn : other', 'this.regWaiters[NEW].length > 0 ? NEW : ANSWERED', T.registration],
  ['D111 turns: those whose ledger has answered always go first', F, 'this.regWaiters[this.regTurn].length > 0 ? this.regTurn : other', 'this.regWaiters[ANSWERED].length > 0 ? ANSWERED : NEW', T.registration],
  ['D111 turns: a ledger that failed goes before the new ones, in its three quarters', F, '      let go = this.regWaiters[turn].shift()\n', '      let go = this.regSlots.failing < forFailing && this.regWaiters[FAILING].length > 0 ? undefined : this.regWaiters[turn].shift()\n', T.registration],
  ['D111 turns: with one slot, a ledger that failed is never asked again', F, 'Math.max(1, slots - Math.ceil(slots / 4))', '(slots - Math.ceil(slots / 4))', T.registration],
  ['D111 turns: ledgers that failed may take every slot', F, 'this.regSlots.failing < forFailing', 'this.regSlots.failing < slots', T.registration],
  ['D111 turns: ledgers that failed leave one slot', F, 'slots - Math.ceil(slots / 4)', 'slots - 1', T.registration],
  ['D111: four registration calls at once, as before S34', F, '  maxRegistrations: 64,', '  maxRegistrations: 4,', T.registration],
  ['D111 turns: a ledger that failed waits among the new ones', F, 'r.failingSince !== null ? FAILING : r.attempts > 0', 'r.failingSince !== null ? NEW : r.attempts > 0', T.registration],
  ['D111 turns: a failing ledger does not give back its place', F, '    if (turn === FAILING) this.regSlots.failing--\n', '', T.registration],
  ['D111 turns: the first call waits as long as any', F, 'r.attempts === 0 ? Math.min(this.cfg.registerFirstTimeoutMs, this.cfg.registerTimeoutMs) : this.cfg.registerTimeoutMs', 'this.cfg.registerTimeoutMs', T.registration],
  ['D111 turns: by default the first call waits a minute', F, '  registerFirstTimeoutMs: 2_000,', '  registerFirstTimeoutMs: 60_000,', T.registration],
  ['D111 turns: a refusal is looked at only when it is the first answer to the first call', F, '        if (!(e instanceof Silence)) await this.lowerThanLedger', '        if (!(e instanceof Silence) && r.attempts === 1) await this.lowerThanLedger', T.registration],
  ['D111 turns: a ledger that said nothing is asked a second thing', F, '        if (!(e instanceof Silence)) await this.lowerThanLedger', '        await this.lowerThanLedger', T.registration],
  ['D111 turns: the pause counts the wait for the first slot', F, '(now - (r.asked ?? r.since)) / 4', '(now - r.since) / 4', T.registration],
  ['D111: nobody asks until a clock that stepped back has caught up', F, 'return left > this.cfg.registerBackoffMaxMs ? 0 : Math.max(0, left)', 'return Math.max(0, left)', T.registration],
  ["D61: a new stream's registration is not rebuilt from storage", F, '        if (!s.registered && s.nextSeq === 1 && !this.regs.has(tenant)) this.regs.set(tenant, this.newRegistration(s.incarnation, at))', '', T.registration],
  // ── streams registered ahead of their senders (D111) ──
  ['D111: an append looks into every stream that holds nothing', F, '    for (const [tenant, s] of this.streams) {\n      if (holdsNothing(s)) continue\n      const unsent', '    for (const [tenant, s] of this.streams) {\n      const unsent', T.registration],
  ['D111: the look for pending segments goes into every stream that holds nothing', F, '      if (holdsNothing(s)) continue\n      if (this.ctx.storage.sql.exec(`SELECT 1 AS x FROM segment', '      if (this.ctx.storage.sql.exec(`SELECT 1 AS x FROM segment', T.registration],
  ["D111: the cron's question goes into every stream that holds nothing", F, '      if (holdsNothing(s)) continue\n      const r = sql.exec(`SELECT COUNT(*)', '      const r = sql.exec(`SELECT COUNT(*)', T.registration],
  ['D111: the alarm goes into every stream that holds nothing', F, '      if (holdsNothing(s)) continue\n      // 1. Seal streams', '      // 1. Seal streams', T.registration],
  ['D111: a stream with one batch is taken for one that holds nothing', F, 'const holdsNothing = (s: Stream): boolean => s.nextSeq === 1', 'const holdsNothing = (s: Stream): boolean => s.nextSeq <= 2', T.registration],
  // ── time bounds of span and log batches (D72; review m-3 of design/reviews/signals-end-to-end.md) ──
  ['D72: hull lower edge off by one (a batch whose last start is exactly minTs is skipped)', TT, SKIP, SKIP.replace('t.max_ts < ?', 't.max_ts <= ?'), T.bounds],
  ['D72: hull upper edge off by one (a batch whose first start is exactly maxTs is skipped)', TT, SKIP, SKIP.replace('t.min_ts > ?', 't.min_ts >= ?'), T.bounds],
  ['D72: recorded min one ms late', TT, '  return { minTs: ms(minHi, minLo), maxTs: ms(maxHi, maxLo) }', '  return { minTs: ms(minHi, minLo) + 1, maxTs: ms(maxHi, maxLo) }', T.bounds],
  ['D72: recorded max one ms early', TT, '  return { minTs: ms(minHi, minLo), maxTs: ms(maxHi, maxLo) }', '  return { minTs: ms(minHi, minLo), maxTs: ms(maxHi, maxLo) - 1 }', T.bounds],
  ['D72: recorded bounds rounded up, not floored', TT, '((BigInt(hi) << 32n) | BigInt(lo)) / NS_PER_MS)', '(((BigInt(hi) << 32n) | BigInt(lo)) + NS_PER_MS - 1n) / NS_PER_MS)', T.bounds],
  ['D72: old rows (no bounds) dropped instead of kept', TT, NOT_SKIPPED, NOT_SKIPPED.replace('AND NOT', 'AND b.min_ts IS NOT NULL AND NOT'), T.bounds],
  ['D72: the signal filter ignored', TT, '  if (f.signals && !f.signals.has(signal)) return null\n', '', T.bounds],
  ['D72: span bounds read from `end`, not `start`', TT, '  if (signal === 2) col += 32 * n', '  if (signal === 2) col += 40 * n', T.bounds],
  ['D72: log bounds read from `observed_ts`, not `ts`', TT, '  if (signal === 2) col += 32 * n', '  col += signal === 2 ? 32 * n : 8 * n', T.bounds],
  ['D72: a type-5 resource attribute is not walked', TT, '        if (type === 1 || type === 5) {', '        if (type === 1) {', T.bounds],
  ['D72: a batch the walk cannot follow refuses the append', TT, '    if (hi >= 0x80000000) return null // negative', "    if (hi >= 0x80000000) throw new Error('negative') // negative", T.bounds],
  ['D72: bounds computed but not stored (nothing is skipped)', F, 'p.bounds?.minTs ?? null, p.bounds?.maxTs ?? null,', 'null, null,', T.bounds],
  ['D72: migration 3 adds no columns', F, "      if (!have.has('min_ts')) sql.exec(`ALTER TABLE batch ADD COLUMN min_ts INTEGER`)", '', T.compat],
  // ── review of D72 (design/reviews/d72-shard-bounds.md) ──
  ['D72 M-1: migration 3 creates no index batch_time', F, "      sql.exec(`CREATE INDEX IF NOT EXISTS batch_time ON batch (tenant, seq, min_ts, max_ts) WHERE min_ts IS NOT NULL AND max_ts IS NOT NULL`)\n", '', T.boundsCompat],
  ['D72 M-1: the index is not partial (every append, metrics too, writes an entry)', F, 'ON batch (tenant, seq, min_ts, max_ts) WHERE min_ts IS NOT NULL AND max_ts IS NOT NULL`)', 'ON batch (tenant, seq, min_ts, max_ts)`)', T.boundsCompat],
  ['D72 M-1: the skip decided from the row (bounds after the payload, as built)', TT, 'AND NOT ${SKIPPED_BY_BOUNDS} ORDER BY b.seq`', 'AND (? IS NOT NULL) AND (b.min_ts IS NULL OR b.max_ts IS NULL OR (b.max_ts >= ? AND b.min_ts <= ?)) ORDER BY b.seq`', T.bounds],
  ['D72 M-1: payload IS NOT NULL in the timed WHERE (reads every row\'s record)', TT, 'AND NOT ${SKIPPED_BY_BOUNDS} ORDER BY b.seq`', 'AND NOT ${SKIPPED_BY_BOUNDS} AND b.payload IS NOT NULL ORDER BY b.seq`', T.bounds],
  ['D72 M-1: no per-call batch window (skipped batches unbounded per call)', F, '    const upto = Math.min(through, from + Math.max(1, this.cfg.tailScanMaxBatches) - 1)', '    const upto = through', T.bounds],
  ['D72 M-1: a call that ends at its window does not continue the read', F, '    if (next === null && upto < through) next = upto + 1\n', '', T.bounds],
  ['D72 m-1: flags and reserved bytes not checked', TT, '  if (payload[5] !== 0 || payload[6] !== 0 || payload[7] !== 0) return null\n', '', T.boundsAll],
  ['D72 m-1: reserved bytes not checked (flags only)', TT, '  if (payload[5] !== 0 || payload[6] !== 0 || payload[7] !== 0) return null', '  if (payload[5] !== 0) return null', T.boundsAll],
  ['D72 m-1: padding before the entry column not checked', TT, '  for (let i = p; i < entryAt; i++) if (payload[i] !== 0) return null\n', '', T.boundsAll],
  ['D72 m-1: padding after the entry column not checked', TT, '  for (let i = entryEnd; i < col; i++) if (payload[i] !== 0) return null\n', '', T.boundsAll],
  ['D72 m-1: a batch with rows and no entry is walked', TT, '  if (n === 0 || entries === 0 || n > len / 8', '  if (n === 0 || n > len / 8', T.boundsAll],
  ['D72 n-1: page_limit always says last', F, 'last: this.lastKept(tenant, f, seq, through) }', 'last: true }', T.bounds],
  ['D72 n-1: a look that stops before through says last', F, '    return kept.length === 0 && upto === through', '    return kept.length === 0', T.bounds],
  // ── re-check of D72 (the review's file is d72-shard-bounds-r2.md): tenant terms, rows read, configuration ──
  ['D72 r2-m-1: the skip subquery does not name the tenant (one tenant\'s batch hides another\'s rows)', TT, 'WHERE t.tenant = ? AND t.seq = b.seq', 'WHERE (? IS NOT NULL) AND t.seq = b.seq', T.recheck],
  ['D72 r2-m-1: the ranged read does not name the tenant', TT, 'WHERE b.tenant = ? AND b.seq BETWEEN ? AND ? AND NOT', 'WHERE (? IS NOT NULL) AND b.seq BETWEEN ? AND ? AND NOT', T.recheck],
  // Equivalent, listed so that it is reported: the subquery, which names the tenant, decides every row the outer WHERE would add
  // (a stream's sequence numbers are contiguous up to `through`, so the tenant has a batch of its own at each one looked at).
  ['D72 r2-m-1: the look for `last` does not name the tenant in its outer WHERE (equivalent: expected to survive)', F, 'FROM batch AS b WHERE b.tenant = ? AND b.seq > ? AND b.seq <= ?', 'FROM batch AS b WHERE (? IS NOT NULL) AND b.seq > ? AND b.seq <= ?', T.all],
  ['D72 r2-m-2: a metrics-only ranged read runs the timed statement again (a second row read per batch)', TT, BY_BOUNDS, '  const byBounds = timed', T.recheck],
  ['D72 r2-m-2: an unranged read runs the timed statement', TT, BY_BOUNDS, '  const byBounds = !signals || signals.has(2) || signals.has(3)', T.recheck],
  ['D72 r2-m-2: no read skips by bounds (every read runs the plain statement)', TT, BY_BOUNDS, '  const byBounds = false', T.boundsRecheck],
  ['D72 r2-m-2: a log read does not skip by bounds (only signal 2 counts)', TT, BY_BOUNDS, '  const byBounds = timed && (!signals || signals.has(2))', T.boundsRecheck],
  ['D72 r2-m-2: a span read does not skip by bounds (only signal 3 counts)', TT, BY_BOUNDS, '  const byBounds = timed && (!signals || signals.has(3))', T.boundsRecheck],
  ['D72 r2-m-2: a read without `signals` does not skip by bounds', TT, BY_BOUNDS, '  const byBounds = timed && !!signals && (signals.has(2) || signals.has(3))', T.boundsRecheck],
  ['D72 r2-m-3: configure stores whatever it is given (no refusal)', F, '      if (fault !== null) throw new Error(`shard: configure: ${fault}; nothing was changed`)\n', '      void fault\n', T.recheck],
  ['D72 r2-m-3: a field given as undefined is skipped by the check and stored (the field becomes undefined)', F, '    for (const [k, v] of Object.entries(cfg)) {\n', '    for (const [k, v] of Object.entries(cfg)) {\n      if (v === undefined) continue\n', T.recheck],
  ['D72 r2-m-3: a stored value that breaks its rule is used', F, '  for (const k of Object.keys(CONFIG_RULES) as (keyof ShardConfig)[]) if (configFault(k, cfg[k]) !== null) cfg[k] = DEFAULT_CONFIG[k]\n', '', T.recheck],
  ['D72 r2-m-3: tailScanMaxBatches may be 0', F, "  tailScanMaxBatches: 'positive',", "  tailScanMaxBatches: 'nonNegative',", T.recheck],
  ['D72 r2-m-3: a non-integer or an infinite number passes', F, 'return Number.isSafeInteger(value) && (value as number) >= least ? null', "return typeof value === 'number' && value >= least ? null", T.recheck],
  ['D72 r2-m-3: a negative number passes', F, 'return Number.isSafeInteger(value) && (value as number) >= least ? null', 'return Number.isSafeInteger(value) ? null', T.recheck],
  // ── names, versions ──
  ['names: a shard addressed outside SHARD_NAME serves', F, '    if (ctx.id.name !== undefined && !SHARD_NAME.test(ctx.id.name)) throw', '    if (false) throw', T.pool],
  ['names: a pool name with `_` is valid', 'src/pool.ts', "export const validPoolName = (pool: unknown): pool is string => typeof pool === 'string' && POOL_NAME.test(pool)", "export const validPoolName = (pool: unknown): pool is string => typeof pool === 'string' && pool !== ''", T.pool],
  // review M-5 (design/reviews/signals-end-to-end.md): the one base-pool rule edge reads maps with and control writes them with
  ['names: a base pool ending in /logs is valid (validBasePool narrowed)', 'src/pool.ts', '!DERIVED_SIGNALS.some((s) => pool.endsWith(`/${s}`))', "!pool.endsWith('/traces')", T.pool],
  ['names: a base pool may contain `_` (validBasePool without POOL_NAME)', 'src/pool.ts', 'validPoolName(pool) && !DERIVED_SIGNALS', "typeof pool === 'string' && pool !== '' && !DERIVED_SIGNALS", T.pool],
  ['names: dedicatedPool keeps `_`', 'src/pool.ts', "  pool: `tenant/${tenant.replaceAll('_', '-')}`,", '  pool: `tenant/${tenant}`,', T.pool],
  ['versions: the flush message carries no v', F, '{ v: FLUSH_MESSAGE_VERSION, tenant, shard: name }', '{ tenant, shard: name }', T.trigger],
  ['versions: storage from before sealed_at is not migrated', F, "      if (!columnsOf(sql, 'segment').has('sealed_at')) sql.exec(`ALTER TABLE segment ADD COLUMN sealed_at INTEGER NOT NULL DEFAULT 0`)", '', T.compat],
  ['versions: an unreadable series window starts empty (limit loosened)', F, '        this.unreadableWindows.add(tenant)\n', '', T.compat],
  // reservations (D77, 2026-11-28): room held for a request's batches until they are appended
  ['reserve (D77): S1 grants not counted in the tenant\'s room', F, 'waiting + this.grantedTo(tenant)', 'waiting', T.reserve],
  ['reserve (D77): S2 grants not counted in the shard budget', F, 'this.totalBytes - gone + this.groupBytes + this.grantedBytes', 'this.totalBytes - gone + this.groupBytes', T.reserve],
  ['reserve (D77): S3 a token admits another tenant', F, 'if (!g || g.tenant !== req.tenant || g.expires <= now) return false', 'if (!g || g.expires <= now) return false', T.reserve],
  ['reserve (D77): S4 a token admits another batch', F, 'if (bytes === undefined || req.payload.byteLength > bytes) return false', 'if (req.payload.byteLength > (bytes ?? Infinity)) return false', T.reserve],
  ['reserve (D77): S5 a token admits more bytes than granted', F, 'if (bytes === undefined || req.payload.byteLength > bytes) return false', 'if (bytes === undefined) return false', T.reserve],
  ['reserve (D77): S6 grants never expire', F, '      if (g.expires > now) continue', '      continue', T.reserve],
  ['reserve (D77): S7 a probe (hold: false) holds', F, "    if (req.hold === false) return { status: 'ok', token: null, expiresInMs: 0 }\n", '', T.reserve],
  ['reserve (D77): S8 duplicates need room at reserve', F, "      if (known && sql.exec(`SELECT 1 FROM batch WHERE tenant = ? AND fingerprint = ?`, req.tenant, b.fingerprint).toArray().length > 0) continue\n", '', T.reserve],
  ['reserve (D77): S9 grants not counted in the in-flight limit', F, 'return this.inFlight + this.grants.size + 1 > this.cfg.maxInFlight || this.pendingBytes + this.grantedLoad + bytes', 'return this.inFlight + 1 > this.cfg.maxInFlight || this.pendingBytes + bytes', T.reserve],
  ['reserve (D77): S10 a granted append refused for load', F, 'if (!granted && this.overloaded(bytes)) {', 'if (this.overloaded(bytes)) {', T.reserve],
  ['reserve (D77): S11 release ignored', F, '    if (g && g.tenant === tenant) this.dropGrant(token, g)', '    void g', T.reserve],
  // the review of D77 (design/reviews/d77-ingest-reservations.md), 2026-11-28
  ['reserve (D77 review): S13 a grant loads its sum of bytes, not its largest batch (M-1)', F, '    if (this.overloaded(load)) {', '    if (this.overloaded(bytes)) {', T.reserve],
  ['reserve (D77 review): S14 a grant counts every batch against maxInFlight (M-1)', F, '    if (this.overloaded(load)) {', '    if (this.overloaded(load) || this.inFlight + this.grants.size + need.size > this.cfg.maxInFlight) {', T.reserve],
  ['reserve (D77 review): S15 a refusal under a grant keeps the rest of it (M-2)', F, "      if (r.status !== 'ok') this.releaseGrant(req.tenant, token)\n", '', T.reserve],
  ['reserve (D77 review): S16 a throw under a grant keeps the rest of it (M-2)', F, '    } catch (e) {\n      this.releaseGrant(req.tenant, token)\n      throw e', '    } catch (e) {\n      throw e', T.reserve],
  ['reserve (D77 review): S17 a grant expires from reserve, not from its last use (m-3)', F, '    else g.expires = now + this.cfg.reservationTtlMs\n', '', T.reserve],
  ['reserve (D77 review): S18 a tenant holding nothing is held to its share at reserve (m-1)', F, ' && !(whole && held === 0)) return', ') return', T.reserve],
  ['reserve (D77 review): S19 the fair share checked against the whole request, not its first batch (m-1)', F, 'this.roomRefusal(req.tenant, known, bytes, first, true, req.hold === false)', 'this.roomRefusal(req.tenant, known, bytes, bytes, true, req.hold === false)', T.reserve],
  ['reserve (D77 review): S20 a tenant holding only a grant is not a sharer (m-2)', F, '    for (const g of this.grants.values()) holding.add(g.tenant)\n', '', T.reserve],
  ['reserve (D77 review): S21 a probe of an unknown tenant creates its stream (n-1)', F, "(known !== undefined || req.hold !== false)", 'true', T.reserve],
  ['reserve (D77): S12 a granted append skips room checks without a grant (room never checked)', F, "      const plan = this.roomPlan(req.tenant, known, bytes, bytes, false)\n      if ('refusal' in plan) return plan.refusal\n      through = plan.through\n", '', T.reserve],
  // ── the ingest byte rate (D85; shard/README.md "Ingest byte rate of spans and logs"), on the test clock (2026-12-09).
  //    The README's mutants of D85 and its reviews, written down here; H7 and S9 are B2/B7 and B5. ──
  ['D85 B1: the row does not record its rate (column always NULL)', F, 'p.bounds?.maxTs ?? null, req.bytesPerSecond ?? null,', 'p.bounds?.maxTs ?? null, null,', T.rate],
  ['D85 B2: the rebuild replays rows without a rate (at 1,024 B/s)', F, RATE_ROWS, RATE_ROWS.replace(' AND rate IS NOT NULL', '').replace('const rate = r.rate as number', 'const rate = (r.rate as number | null) ?? 1024'), T.rate],
  ['D85 B3: the rebuild prices every row at the newest rate (history re-priced)', F, REPLAY, REPLAY.replace('rows[i]!.bytes, rows[i]!.rate)', 'rows[i]!.bytes, rows[0]!.rate)'), T.rate],
  ['D85 B4: a batch is charged at one fixed rate, not the one it was sent with', F, '    b.level += (bytes * 1000) / rate', '    b.level += (bytes * 1000) / 1024', T.rate],
  ['D85 B5 (S9): the cache is not charged at commit (only a rebuild counts)', F, COMMIT_CHARGE, '      void this.rates', T.rate],
  ['D85 B6: the rebuild stops one window after a row (an overdraft forgotten)', F, RATE_REACH, '        if (at + this.cfg.rateWindowMs <= next) break', T.rate],
  ['D85 B7 (H7): the cache counts batches sent without a rate (the rebuild does not)', F, COMMIT_CHARGE, COMMIT_CHARGE.replace(" || p.req.bytesPerSecond === undefined) return", ') return').replace('p.bytes, p.req.bytesPerSecond)', 'p.bytes, p.req.bytesPerSecond ?? 1024)'), T.rate],
  ['D85 H1: an overdraft counted only up to one window (held off one window)', F, '    b.level += (bytes * 1000) / rate', '    b.level = Math.min(b.level + (bytes * 1000) / rate, 2 * this.cfg.rateWindowMs)', T.rate],
  ['D85 H2: admitted only into an empty bucket (starvation)', F, '    if (used < window) return null', '    if (used <= 0) return null', T.rate],
  ['D85 H3: the level never drains', F, '    return now <= b.t ? b.level : Math.max(0, b.level - (now - b.t))', '    return b.level', T.rate],
  ['D85 H4: the replay does not drain between rows (summed, drained once from the oldest)', F, REPLAY, '      for (let i = rows.length - 1; i >= 0; i--) b.level += (rows[i]!.bytes * 1000) / rows[i]!.rate', T.rate],
  ['D85 H5: the replay goes newest first', F, REPLAY, REPLAY.replace('for (let i = rows.length - 1; i >= 0; i--)', 'for (let i = 0; i < rows.length; i++)'), T.rate],
  ['D85 H6: the replay looks back one window only', F, RATE_REACH, '        if (at + this.cfg.rateWindowMs <= now) break', T.rate],
  ['D85 H8: Retry-After ignores waiting and granted bytes', F, RATE_RETRY, RATE_RETRY.replace('Math.ceil(used - window)', 'Math.ceil(used - (held * 1000) / bytesPerSecond - window)'), T.rate],
  ['D85 N3: refused only above the allowance', F, '    if (used < window) return null', '    if (used <= window) return null', T.rate],
  ['D85 K2: open-group bytes of every tenant counted', F, '    for (const p of this.group) if (p.req.tenant === tenant) held += p.bytes', '    for (const p of this.group) held += p.bytes', T.rate],
  ['D85 K3: grants of every tenant counted', F, '    let held = this.grantedTo(tenant)', '    let held = this.grantedBytes', T.rate],
  ['D85 K6: append: rate checked after the room plan, which reclaims first', F, APPEND_RATE, '      const plan = this.roomPlan(req.tenant, known, bytes, bytes, false)\n      if (\'refusal\' in plan) return plan.refusal\n      this.reclaim(plan.through)\n      const rate = this.rateRefusal(req.tenant, req.bytesPerSecond, now)\n      if (rate) return rate', T.rate],
  ['D85 S1: the rate not checked at append', F, '      const rate = this.rateRefusal(req.tenant, req.bytesPerSecond, now)\n      if (rate) return rate\n', '', T.rate],
  ['D85 S2: the rate not checked at reserve', F, '    const rate = this.rateRefusal(req.tenant, req.bytesPerSecond, now)\n    if (rate) {', '    const rate = null\n    if (rate) {', T.rate],
  ['D85 S3: the replay reads every tenant\'s rows', F, 'FROM batch WHERE tenant = ? AND rate IS NOT NULL ORDER BY seq DESC', 'FROM batch WHERE (? IS NOT NULL) AND rate IS NOT NULL ORDER BY seq DESC', T.rate],
  ['D85 S4b: stored bytes counted in every tenant\'s level', F, '      const b = this.rates.get(p.req.tenant)\n      if (b) this.charge(b, p.now, p.bytes, p.req.bytesPerSecond)', '      for (const b of this.rates.values()) this.charge(b, p.now, p.bytes, p.req.bytesPerSecond)', T.rate],
  ['D85 S7: the level not rebuilt from the rows', F, REPLAY + '\n', '', T.rate],
  ['D85 S8: the alarm drops payload-gone rows at once', F, FORGET_DUE, '      if (oldest !== undefined) this.forget(tenant, s, Infinity)', T.rate],
  // ── forgetting the rows kept for retries ──
  ['forget: every tenant has an alarm of its own', F, FORGET_DUE, FORGET_DUE.replace('oldest + this.cfg.fingerprintTtlMs', 'this.forgetAt(oldest)'), T.forget],
  ['forget: the alarm is set for the oldest row, not for its group', F, 'due = Math.min(due, this.forgetAt(at))', 'due = Math.min(due, at + this.cfg.fingerprintTtlMs)', T.forget],
  ['forget: the look for the first row to keep reads them all', F, 'AND at + ? > ? ORDER BY seq LIMIT 1`', 'AND at + ? > ? ORDER BY at LIMIT 1`', T.forget],
  ['forget: drops past the discard mark', F, FORGET_DROP, FORGET_DROP.replace('s.discardedThrough + 1', 'Number.MAX_SAFE_INTEGER'), T.forget],
  ['forget: the first row to keep goes too', F, FORGET_DROP, FORGET_DROP.replace('seq < ?', 'seq <= ?'), T.forget],
  ['forget: the next deadline is not moved', F, '    if (kept) this.fingerprintsFrom.set(tenant, kept.at as number)\n    else this.fingerprintsFrom.delete(tenant)', '    if (!kept) this.fingerprintsFrom.delete(tenant)', T.forget],
  ['forget: a discard reads the rows kept from earlier ones', F, '    const lo = s.discardedThrough', '    const lo = 0', T.forget],
  ['forget: rows go whose payload is still there', F, 'tenant, s.discardedThrough, this.cfg.fingerprintTtlMs, now)', 'tenant, s.recordedThrough, this.cfg.fingerprintTtlMs, now)', T.forget],
  ['forget: a later discard puts off the rows of an earlier one', F, 'this.fingerprintsFrom.set(tenant, Math.min(this.fingerprintsFrom.get(tenant) ?? Infinity, freed.at as number))', 'this.fingerprintsFrom.set(tenant, freed.at as number)', T.forget],
  ['forget: a discard moves its mark even when the payloads stay', F, '    this.ctx.storage.transactionSync(() => {\n      sql.exec(`UPDATE stream SET discarded_through', '    ;((f: () => void) => f())(() => {\n      sql.exec(`UPDATE stream SET discarded_through', T.forget],
  ['D85 S12: a rate of 0 accepted', F, '&& Number.isSafeInteger(n) && n >= 1', '&& Number.isSafeInteger(n) && n >= 0', T.rate],
  ['D85 S13: a rate refusal not retryable (invalid)', F, RATE_RETRY, "    return { status: 'invalid', reason: 'over the rate' } as never", T.rate],
  ['D85 C7: configure does not check that a grant lives less than the window', F, '    if (pair !== null) throw new Error(`shard: configure: ${pair}; nothing was changed`)', '    void pair', T.rate],
  ['D85 C8: a stored pair that breaks the rule is kept', F, '  if (pairFault(cfg as unknown as ShardConfig) !== null) {', '  if (false) {', T.rate],
  ['D85 C9: the rule allows a grant as long as the window', F, 'cfg.reservationTtlMs < cfg.rateWindowMs ? null', 'cfg.reservationTtlMs <= cfg.rateWindowMs ? null', T.rate],
  ['D85 V1: the migration adds `rate` as REAL (the schema is not the golden version 4)', F, 'ADD COLUMN rate INTEGER`', 'ADD COLUMN rate REAL`', T.rateCompat],
  // the test clock (2026-12-09): production reads the wall clock, and no caller of a stub reaches the clock
  ['clock: production does not read the wall clock', F, '  private clock: () => number = () => Date.now()', '  private clock: () => number = () => 0', T.rate],
  ['clock: a method of the class (reachable over RPC), not an instance field', F, '  private clock: () => number = () => Date.now()', '  clock(): number {\n    return Date.now()\n  }', T.rate],
  ['clock: append reads the wall clock, not the shard\'s clock', F, '  async append(req: AppendRequest): Promise<AppendResult> {\n    const now = this.clock()', '  async append(req: AppendRequest): Promise<AppendResult> {\n    const now = Date.now()', T.rate],
  ['clock: reserve reads the wall clock, not the shard\'s clock', F, "bytesPerSecond must be a positive safe integer')\n    const now = this.clock()", "bytesPerSecond must be a positive safe integer')\n    const now = Date.now()", T.reserve],
  ['clock: stats sweeps grants by the wall clock', F, '    this.sweepGrants(this.clock())', '    this.sweepGrants(Date.now())', T.reserve],
]
if (check) (await import('../../deploy/ci/mutants-check.cjs')).default(`${ROOT}shard`, mutants.map(([name, file, from, to]) => ({ name, edits: [[file, from, to]] })), { first: true })

/** The output of a command that failed, or null. A module cache of each run's own: a shared one may serve the previous mutant's code. */
const failure = (tests) => {
  const cache = mkdtempSync(join(tmpdir(), 'shard-mutant-cache-'))
  try {
    execSync(`${tests} --fsModuleCachePath ${cache}`, { cwd: `${ROOT}shard`, stdio: 'pipe', env: { ...process.env, NO_COLOR: '1' } })
    return null
  } catch (e) {
    return String(e.stdout) + String(e.stderr)
  } finally {
    rmSync(cache, { recursive: true, force: true })
  }
}

const only = process.argv[2]
const chosen = mutants.filter(([name]) => !only || name.includes(only))
if (chosen.length === 0) {
  console.error(`no mutant is chosen by ${JSON.stringify(process.argv.slice(2))}`)
  process.exit(2)
}
for (const tests of new Set(chosen.map((m) => m[4]))) {
  const out = failure(tests)
  if (out === null) continue
  console.error(`the unmutated tests fail (${tests}):\n${out.split('\n').filter((l) => /FAIL|×|[Ee]rror|not found/.test(l)).slice(0, 8).join('\n') || out.slice(0, 800)}`)
  process.exit(2)
}
let survived = 0
let missing = 0
for (const [name, file, from, to, tests] of chosen) {
  const path = `${ROOT}shard/${file}`
  const original = readFileSync(path, 'utf8')
  if (!original.includes(from)) {
    console.log(`NOT APPLIED  ${name} (pattern not found in ${file})`)
    missing++
    continue
  }
  writeFileSync(path, original.replace(from, () => to))
  let out
  try {
    out = failure(tests)
  } finally {
    writeFileSync(path, original)
  }
  const failed = out !== null
  const detail = failed ? [...out.matchAll(/^\s+× (.+?)(?: \d+ms)?$/gm)].map((m) => m[1]).slice(0, 2).join(' | ') || (out.match(/Error: .*/)?.[0] ?? '') : ''
  if (!failed) survived++
  console.log(`${failed ? 'KILLED  ' : 'SURVIVED'}  ${name}${detail ? `  ← ${detail}` : ''}`)
}
console.log(survived + missing === 0 ? 'all mutants killed' : `${survived} survived, ${missing} not applied`)
process.exit(survived + missing === 0 ? 0 : 1)
