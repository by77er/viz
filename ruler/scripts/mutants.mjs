// Mutation checks (AGENTS.md, "Tests must have teeth").
//
// Each mutant breaks one property in the source, on purpose. The script copies the component
// (and the sibling sources it imports: contracts/, edge/src/, anomaly/src/, control/src/,
// dashboard/src/, shard/src/, and the built query engine) to a fresh scratch
// directory, applies the mutant to the COPY, runs the named test files there, requires at least
// one test to fail, and deletes the copy at the end. The shared tree is only read: others commit
// and snapshot it while this runs (AGENTS.md, Evidence), and the script checks at the end that
// every file it mutated is byte-identical in the shared tree to what it was at the start.
// A mutant whose tests do not end within MUTANT_TIMEOUT_S (600 s) is NO RESULT: stopped, and counted as not killed.
// A mutant that survives, or whose pattern no longer matches the source, is printed and
// makes the script exit non-zero: a stale pattern is a check that silently stopped running.
// The scratch directory is $VIZ_SCRATCH if set, else the system temporary directory.
//
// A mutant is one or more edits: { file, find, replace }. `find` must occur exactly once.
// Kills are read from vitest's JSON report, not from its console output.
//
//   node scripts/mutants.mjs            run all
//   node scripts/mutants.mjs 3 7        run mutants 3 and 7
//   node scripts/mutants.mjs --list     print the list
//   node scripts/mutants.mjs --check    runs nothing: every edit still applies, once (deploy/ci/mutants-check.cjs)

import { spawnSync } from 'node:child_process'
import { existsSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

/** The component in the shared tree: read, never written. */
const source = join(dirname(fileURLToPath(import.meta.url)), '..')
const repo = join(source, '..')

const one = (file, find, replace) => [{ file, find, replace }]

export const MUTANTS = [
  // ───────────── evaluation, state, hand-off (the first 18, patterns brought up to date) ─────────────
  {
    name: 'advance `for` on a replayed tick (evaluate at wall-clock time instead of the aligned tick time)',
    edits: one('src/ruler.ts', 'const ts = alignedTick(now, g.spec.intervalMs, g.offsetMs)\n        // Not started yet', 'const ts = now\n        // Not started yet'),
    tests: ['test/ruler.test.ts', 'test/prometheus.test.ts'],
  },
  {
    name: 'drop the replay guard (the same group and evaluation time is evaluated again)',
    edits: one('src/ruler.ts', 'if (ts < g.notBefore || (g.lastEvalMs !== null && ts <= g.lastEvalMs)) continue', 'if (ts < g.notBefore) continue'),
    tests: ['test/ruler.test.ts'],
  },
  {
    name: 'resolve on evaluator error (treat a failed query as an empty result)',
    edits: one('src/ruler.ts', '            setHealth(rule, error, res?.durationMs ?? null)\n            continue\n', '            setHealth(rule, error, res?.durationMs ?? null)\n            series = []\n'),
    tests: ['test/ruler.test.ts', 'test/batch.test.ts'],
  },
  {
    name: 'notify before the transaction commits (send from inside the flush transaction)',
    edits: one('src/notifier.ts',
      'subjects.size > 0 ? JSON.stringify([...subjects.keys()]) : null, JSON.stringify(about))\n',
      'subjects.size > 0 ? JSON.stringify([...subjects.keys()]) : null, JSON.stringify(about))\n' +
        "          void this.fetcher()(integration.url, { method: 'POST', headers: { [IDEMPOTENCY_HEADER]: idem }, body: JSON.stringify(body) }).catch(() => {})\n"),
    tests: ['test/exactly-once.test.ts'],
  },
  {
    name: 'drop the idempotency key header',
    edits: one('src/notifier.ts', "'user-agent': 'viz-notifier', [IDEMPOTENCY_HEADER]: row.idem_key }", "'user-agent': 'viz-notifier' }"),
    tests: ['test/exactly-once.test.ts'],
  },
  {
    name: 'make the idempotency key depend on the attempt',
    edits: one('src/notifier.ts', '[IDEMPOTENCY_HEADER]: row.idem_key }', '[IDEMPOTENCY_HEADER]: hash64(row.idem_key + row.attempts) + hash64(row.idem_key) }'),
    tests: ['test/exactly-once.test.ts'],
  },
  {
    name: 'ignore silences',
    edits: one("src/notifier.ts", "return this.silencesOf(a.labels, tick).length > 0 || inhibited(a.labels, tick)", "return inhibited(a.labels, tick)"),
    tests: ['test/notifier.test.ts'],
  },
  {
    name: 'wrong group key (group labels left out of the key)',
    edits: one('src/amconfig.ts', 'return `${route.key}:${labelSet(group)}`', 'return `${route.key}:{}`'),
    tests: ['test/notifier.test.ts'],
  },
  {
    name: 'catch up missed ticks in a loop',
    edits: one('src/ruler.ts', '        due.push({ g, ts })\n', '        for (let t = previous + g.spec.intervalMs; t <= ts; t += g.spec.intervalMs) due.push({ g, ts: t })\n'),
    tests: ['test/prometheus.test.ts', 'test/ruler.test.ts'],
  },
  {
    name: 'persist on every tick (a refreshed value counts as a transition)',
    edits: one('src/statemachine.ts', '        next.set(fp, { ...existing, value: a.value, annotations: a.annotations })\n      }\n      continue', '        next.set(fp, { ...existing, value: a.value, annotations: a.annotations })\n      }\n      dirty.add(fp)\n      continue'),
    tests: ['test/ruler.test.ts', 'test/property.test.ts'],
  },
  {
    name: 'memory ahead of storage (adopt the new alert state before the transaction commits)',
    // Pattern brought up to date (the anomaly change added `|| s.anomaly?.changed === true`, the SLO change `|| s.slo?.ev.changed === true`, D95 `transitioned || chunks.size > 0`).
    edits: one('src/ruler.ts', '    if (transitioned || chunks.size > 0) {\n      const t = this.tenant\n', '    for (const { rule, result } of staged) g.alerts.set(rule.key, result.alerts)\n    if (transitioned || chunks.size > 0) {\n      const t = this.tenant\n'),
    tests: ['test/exactly-once.test.ts'],
  },
  {
    name: 'hand-off row written outside the transition transaction (dropped on a crash in between)',
    edits: one("src/ruler.ts", "        const handoff = this.enqueueHandoff(updates, ts)\n        this.fault('commit')\n        return handoff\n      })\n      this.noteHandoff(rows, ts)", "        this.fault('commit')\n      })\n      this.fault('after-commit')\n      this.noteHandoff(this.enqueueHandoff(updates, ts), ts)\n      void rows"),
    tests: ['test/exactly-once.test.ts'],
  },
  {
    name: 'treat a retryable receiver failure as delivered (at-most-once)',
    edits: one('src/notifier.ts', 'if (answer.ok) this.accepted(', 'if (answer.ok || !answer.refused) this.accepted('),
    tests: ['test/exactly-once.test.ts', 'test/notifier.test.ts'],
  },
  {
    name: 'reset `for` timers on restore (do not load stored alerts)',
    edits: one('src/ruler.ts', '      m.set(row.fp, reviveAlert(row.body))\n', '      void m\n'),
    tests: ['test/prometheus.test.ts'],
  },
  {
    name: 'inhibit without checking the `equal` labels',
    edits: one("src/amconfig.ts", "JSON.stringify(picked(rule.equal, labels))", "String(picked(rule.equal, labels).length < 0)"),
    tests: ['test/unit.test.ts', 'test/notifier.test.ts'],
  },
  {
    name: 'serve any tenant (drop the tenant check in the ruler)',
    edits: one('src/ruler.ts', "return this.tenant !== '' && tenant === this.tenant ? null : { status: 'wrong_tenant' }", "return tenant === undefined ? { status: 'wrong_tenant' } : null"),
    tests: ['test/ruler.test.ts'],
  },
  {
    name: 'a "firing" redelivered after the "resolved" re-opens the alert (drop the ordering check in ingest)',
    edits: one('src/notifier.ts', '    if (u.at < me.at) return null\n', ''),
    tests: ['test/notifier.test.ts', 'test/exactly-once.test.ts'],
  },
  {
    name: 'group_interval ignored (flush a changed group as soon as an alarm runs)',
    edits: one("src/notifier.ts", "      if (!a || a.receivedAt > tick) continue\n      if (this.muted(a, tick, inhibited)) muted.add(fp)\n      else if (firingAsOf(g.route, a, tick)) firing.push(fp)", "      if (!a) continue\n      if (this.muted(a, tick, inhibited)) muted.add(fp)\n      else if (a.status === 'firing') firing.push(fp)"),
    tests: ['test/notifier.test.ts'],
  },

  // ───────────── this task: the ten asked for, and the ones around them ─────────────
  {
    name: 'acknowledge does not stop repeats',
    edits: one('src/notifier.ts', 'const untaken = firing.filter((fp) => !this.alerts.get(fp)?.ack)', 'const untaken = firing'),
    tests: ['test/ack.test.ts'],
  },
  {
    name: 'un-acknowledge does not resume repeats (it is a no-op)',
    edits: one('src/notifier.ts', 'const changes = hit.filter((a) => Boolean(a.ack) !== on)', 'const changes = hit.filter((a) => on && Boolean(a.ack) !== on)'),
    tests: ['test/ack.test.ts'],
  },
  {
    name: 'acknowledge hides the alert (the notifier stops listing acknowledged alerts)',
    edits: one('src/notifier.ts', 'const alerts: NotifierAlert[] = [...this.alerts.values()].map((a) => ({', 'const alerts: NotifierAlert[] = [...this.alerts.values()].filter((a) => !a.ack).map((a) => ({'),
    tests: ['test/ack.test.ts'],
  },
  {
    name: 'acknowledge hides the alert (the monitor view drops acknowledged alerts)',
    edits: one('src/monitors.ts', "    .filter((a) => a.state !== 'inactive')\n    .map((a) => {\n      const n = states.get(a.fingerprint)", "    .filter((a) => a.state !== 'inactive' && !states.get(a.fingerprint)?.acknowledged)\n    .map((a) => {\n      const n = states.get(a.fingerprint)"),
    tests: ['test/monitors.test.ts'],
  },
  {
    name: 'silence undo leaves the silence (reports it removed, keeps it)',
    edits: [
      { file: 'src/notifier.ts', find: '      for (const id of ids) {\n        this.exec(`DELETE FROM silence WHERE tenant = ? AND id = ?`, this.tenant, id)\n', replace: '      for (const id of ids) {\n' },
      { file: 'src/notifier.ts', find: '    for (const id of ids) this.silences.delete(id)\n', replace: '' },
    ],
    tests: ['test/ack.test.ts', 'test/http.test.ts'],
  },
  {
    name: 'backtest uses a different state machine (a second implementation: pending, firing after `for`, gone = resolved)',
    edits: [
      { file: 'src/backtest.ts', find: "import { formatDuration, parseSampleValue } from './util'", replace: "import { fingerprint, formatDuration, parseSampleValue } from './util'" },
      // Pattern brought up to date (the step moved into `IntervalTracker` when backtests began to stream).
      { file: 'src/backtest.ts', find: '    const r = evalAlertingRule(this.rule, this.compiled, this.alerts, input.series, ts, this.opts, input.presence)', replace: '    const r = secondStateMachine(this.rule, this.alerts, input.series, ts)' },
      {
        file: 'src/backtest.ts',
        find: '/** The summary is a function of the intervals and nothing else. */',
        replace: `function secondStateMachine(rule, prev, series, ts) {
  const alerts = new Map()
  for (const s of series) {
    const labels = {}
    for (const k in s.metric) if (k !== '__name__') labels[k] = s.metric[k]
    Object.assign(labels, rule.labels)
    labels.alertname = rule.name
    const fp = fingerprint(labels)
    const old = prev.get(fp)
    const activeAt = old && old.state !== 'inactive' ? old.activeAt : ts
    const firing = ts - activeAt >= rule.forMs
    alerts.set(fp, { fingerprint: fp, labels, annotations: {}, state: firing ? 'firing' : 'pending', activeAt, firedAt: firing ? (old?.firedAt ?? ts) : null, resolvedAt: null, keepFiringSince: null, value: s.value })
  }
  return { ok: true, alerts, dirty: new Set(), notify: [], noData: false }
}

/** The summary is a function of the intervals and nothing else. */`,
      },
    ],
    tests: ['test/backtest.test.ts'],
  },
  {
    name: 'one failure fails the batch (the ruler fails every rule when any result is an error)',
    edits: one('src/ruler.ts', '        if (!current()) return\n        for (const i of indexes) {', "        if (!current()) return\n        if ([...results.values()].some((r) => !r.ok)) batchError = 'a request in the batch failed'\n        for (const i of indexes) {"),
    tests: ['test/batch.test.ts'],
  },
  {
    name: 'one failure fails the batch (the single-call adapter rejects the whole call)',
    edits: one('src/evaluator.ts', '            out.push({ id: r.id, ok: false, error: errorText(e), durationMs: Date.now() - started })', '            throw e'),
    tests: ['test/batch.test.ts'],
  },
  {
    name: 'no data treated as resolve under `keep`',
    edits: one('src/statemachine.ts', "const noData = policy !== undefined && policy.mode !== 'ok' && (presence ?? series).length === 0", "const noData = policy !== undefined && policy.mode === 'alerting' && (presence ?? series).length === 0"),
    tests: ['test/nodata.test.ts'],
  },
  {
    name: 'an absent series keeps its pending alert (Prometheus drops it at once)',
    edits: one('src/statemachine.ts', "if (a.state === 'pending' || (a.resolvedAt !== null && ts - a.resolvedAt > opts.resolvedRetentionMs)) {", 'if (a.resolvedAt !== null && ts - a.resolvedAt > opts.resolvedRetentionMs) {'),
    tests: ['test/nodata.test.ts', 'test/prometheus.test.ts'],
  },
  {
    name: 'write without scope (writes are checked against monitors:read)',
    edits: one('src/http.ts', 'const principal = await authenticate(req, env.CONFIG, def.scope as never)', "const principal = await authenticate(req, env.CONFIG, (def.method === 'GET' ? def.scope : 'monitors:read') as never)"),
    tests: ['test/http.test.ts'],
  },
  {
    name: 'tenant from path (a /t/<tenant> prefix selects the tenant)',
    edits: [
      {
        file: 'src/http.ts',
        find: "    const segments = url.pathname.split('/').slice(1)\n",
        replace: "    let segments = url.pathname.split('/').slice(1)\n    let pathTenant = null\n    if (segments[0] === 't' && segments.length > 2) {\n      pathTenant = decodeURIComponent(segments[1])\n      segments = segments.slice(2)\n    }\n",
      },
      { file: 'src/http.ts', find: 'new Call(req, env, principal.tenant,', replace: 'new Call(req, env, pathTenant ?? principal.tenant,' },
    ],
    tests: ['test/http.test.ts'],
  },
  {
    name: 'tenant from the query string (?tenant=)',
    edits: one('src/http.ts', 'new Call(req, env, principal.tenant,', "new Call(req, env, url.searchParams.get('tenant') ?? principal.tenant,"),
    tests: ['test/http.test.ts'],
  },
  {
    name: 'tenant from a header (X-Scope-OrgID)',
    edits: one('src/http.ts', 'new Call(req, env, principal.tenant,', "new Call(req, env, req.headers.get('X-Scope-OrgID') ?? principal.tenant,"),
    tests: ['test/http.test.ts'],
  },
  {
    name: 'dryRun ignored on writes',
    edits: one('src/http.ts', 'if (def.dryRun) call.dryRun = dryRunOf(', 'if (def.dryRun) void dryRunOf('),
    tests: ['test/http.test.ts', 'test/monitors.test.ts'],
  },
  {
    name: 'unbounded timeline (the ruler keeps every transition)',
    edits: one("src/ruler.ts", "historyBody(log, this.cfg.timelineLimit)", "historyBody(log, Infinity)"),
    tests: ['test/monitors.test.ts'],
  },
  {
    name: 'unbounded notification log (the notifier keeps every entry)',
    edits: one("src/notifier.ts", "historyBody(log, DEFAULT_NOTIFIER_LIMITS.logLimit)", "historyBody(log, Infinity)"),
    tests: ['test/monitors.test.ts'],
  },
  {
    name: 'sweeper double-arms (ensureArmed re-arms a ruler that has an alarm)',
    edits: one('src/ruler.ts', "if ((this.groups.size === 0 && this.handoffDepth === 0) || (await this.ctx.storage.getAlarm()) !== null) return { status: 'ok' as const, rearmed: false }", "if (this.groups.size === 0 && this.handoffDepth === 0) return { status: 'ok' as const, rearmed: false }"),
    tests: ['test/robust.test.ts'],
  },
  {
    name: 'sweeper pages overlap (a ruler on a page boundary is visited twice)',
    edits: one('src/registry.ts', 'WHERE (tenant, shard) > (?, ?) ORDER BY tenant, shard LIMIT ?', 'WHERE (tenant, shard) >= (?, ?) ORDER BY tenant, shard LIMIT ?'),
    tests: ['test/robust.test.ts'],
  },
  {
    name: 'YAML anchors accepted',
    edits: [
      { file: 'src/yaml.ts', find: "    if (c === '&') throw new YamlError('anchors (&name) are not supported', n, 'Write the value out where it is used.')\n", replace: '' },
      { file: 'src/yaml.ts', find: "    if (c === '&') throw new YamlError('anchors (&name) are not supported', this.n, 'Write the value out where it is used.')\n", replace: '' },
    ],
    tests: ['test/yaml.test.ts', 'test/monitors.test.ts'],
  },
  {
    name: 'YAML aliases accepted',
    edits: [
      { file: 'src/yaml.ts', find: "    if (c === '*') throw new YamlError('aliases (*name) are not supported', n, 'Write the value out instead of referring to an anchor.')\n", replace: '' },
      { file: 'src/yaml.ts', find: "    if (c === '*') throw new YamlError('aliases (*name) are not supported', this.n, 'Write the value out instead of referring to an anchor.')\n", replace: '' },
    ],
    tests: ['test/yaml.test.ts'],
  },
  {
    name: 'a moved group loses its alert state (import ignores the bundle\'s alerts)',
    edits: one('src/ruler.ts', '        for (const a of alerts) {\n          m.set(a.fingerprint, a)', '        for (const a of alerts.slice(alerts.length)) {\n          m.set(a.fingerprint, a)'),
    tests: ['test/robust.test.ts'],
  },
  {
    name: 'a moved group re-notifies (release resolves its alerts, as delete does)',
    edits: one('src/ruler.ts', "    if (!g || name === DEADMAN_GROUP) return { status: 'ok' as const, existed: false }\n    this.ctx.storage.transactionSync(() => {", "    if (!g || name === DEADMAN_GROUP) return { status: 'ok' as const, existed: false }\n    if (g) return this.deleteGroup(tenant, name)\n    this.ctx.storage.transactionSync(() => {"),
    tests: ['test/robust.test.ts'],
  },
  {
    name: 'placement depends on arrival order (least-loaded shard instead of the hash)',
    edits: one('src/placement.ts', '      const s = shardOf(g.name, n)', '      const s = count.indexOf(Math.min(...count))'),
    tests: ['test/robust.test.ts'],
  },
  {
    name: 'the webhook secret is returned by the API (redaction removed)',
    edits: one('src/amconfig.ts', '...known(w, WEBHOOK_FIELDS), url:', '...known({ ...w, secret }, WEBHOOK_FIELDS), url:'),
    tests: ['test/monitors.test.ts'],
  },
  {
    name: 'the signature does not cover the idempotency key',
    edits: [
      { file: 'src/signature.ts', find: 'return `t=${t},v1=${await mac(secret, `${t}.${idempotencyKey}.${body}`)}`', replace: 'return `t=${t},v1=${await mac(secret, `${t}.${body}`)}`' },
      { file: 'src/signature.ts', find: 'const want = await mac(secret, `${t}.${idempotencyKey}.${body}`)', replace: 'const want = await mac(secret, `${t}.${body}`)' },
    ],
    tests: ['test/monitors.test.ts'],
  },
  {
    name: 'a retry is signed with the time of the first attempt (a replayable signature)',
    edits: one('src/notifier.ts', 'await signatureHeader(to.secret, this.now(), row.idem_key, row.body)', 'await signatureHeader(to.secret, row.created_at, row.idem_key, row.body)'),
    tests: ['test/monitors.test.ts'],
  },

  // ───────────── caught by the independent readers (tools/promcheck, needs Go) ─────────────
  // `independent: true` runs `npm run independent` (the capture test, then Prometheus' own
  // code reading the captures) instead of vitest files.
  {
    name: 'Prometheus API times printed as JavaScript prints them (".000Z"), not as Go prints a time.Time',
    edits: one('src/http.ts', "  return rfc3339(ms).replace(/\\.?0+Z$/, 'Z')", '  return rfc3339(ms)'),
    independent: true,
  },
  {
    name: 'a field Prometheus does not have leaks into /api/v1/rules (the rule\'s cost class)',
    edits: one('src/http.ts', "          alerts: excludeAlerts ? null : promAlerts(snap),\n", "          alerts: excludeAlerts ? null : promAlerts(snap),\n          cost: r.cost.class,\n"),
    independent: true,
  },
  {
    name: 'a required group field left out of /api/v1/rules (limit)',
    edits: one('src/http.ts', 'out.push({ name: group.name, file, rules, interval: group.intervalMs / 1000, limit: group.limit, evaluationTime', 'out.push({ name: group.name, file, rules, interval: group.intervalMs / 1000, evaluationTime'),
    independent: true,
  },
  {
    name: 'an alert value printed as JavaScript prints a number, not as strconv.FormatFloat(v, \'e\', -1, 64)',
    edits: one('src/http.ts', '      out.value = promFloat(a.value)', '      out.value = String(a.value)'),
    independent: true,
  },
  {
    name: 'the rule-file export drops keep_firing_for',
    edits: one('src/rulefile.ts', '        if (r.keepFiringForMs > 0) rule.keep_firing_for = formatDuration(r.keepFiringForMs)\n', ''),
    independent: true,
  },
  // ───────────── versioned storage and formats (contracts/COMPATIBILITY.md) ─────────────
  {
    name: 'Ruler serves storage a newer release wrote (the refusal dropped from the RPC guard)',
    edits: one('src/ruler.ts', "    const refused = refusalOf(this.schema)\n    if (refused) return refused\n    return this.tenant !== ''", "    return this.tenant !== ''"),
    tests: ['test/compat.test.ts'],
  },
  {
    name: 'Notifier accepts hand-offs onto storage a newer release wrote (refusal dropped)',
    edits: one("src/notifier.ts", "    const refused = refusalOf(this.schema)\n    if (refused) return refused\n    if (!this.loaded) this.load()\n", "    if (!this.loaded) this.load()\n"),
    tests: ['test/compat.test.ts'],
  },
  {
    name: 'a refusing Ruler runs its tick from the alarm (and so drops the alarm the newer release needs)',
    // Pattern brought up to date (the stage deadline now sits between the refusal and the tick).
    edits: one('src/ruler.ts', "    if (refused) {\n      // Keep the alarm for the release that owns this storage; touch nothing else.\n      await this.ctx.storage.setAlarm(Date.now() + refused.retryAfterMs)\n      return\n    }\n    // A staged trial past its deadline", '    // A staged trial past its deadline'),
    tests: ['test/compat.test.ts'],
  },
  {
    name: 'RulerIndex serves storage a newer release wrote (guard removed)',
    edits: one('src/registry.ts', '    if (refused) throw new SchemaTooNewError(refused)\n', ''),
    tests: ['test/compat.test.ts'],
  },
  {
    name: 'the HTTP API passes a refusal through as if it were an answer (no 503)',
    edits: one('src/http.ts', "  if (r.status === 'schema_too_new') throw schemaTooNew((r as unknown as SchemaTooNew).retryAfterMs)\n", ''),
    tests: ['test/compat.test.ts'],
  },
  {
    name: 'a released migration edited in place (timeline loses WITHOUT ROWID)',
    edits: one('src/schema.ts', "CREATE TABLE IF NOT EXISTS timeline (tenant TEXT NOT NULL, monitor TEXT NOT NULL, body TEXT NOT NULL,\n  PRIMARY KEY (tenant, monitor)) WITHOUT ROWID;", 'CREATE TABLE IF NOT EXISTS timeline (tenant TEXT NOT NULL, monitor TEXT NOT NULL, body TEXT NOT NULL,\n  PRIMARY KEY (tenant, monitor));'),
    tests: ['test/compat.test.ts'],
  },
  {
    name: 'the idempotency key derivation changes without a format version (a receiver would process a retry twice)',
    edits: one('src/notifier.ts', 'return hash64(seed) + hash64(`viz-notification\\n${seed}`)', 'return hash64(`viz-notification\\n${seed}`) + hash64(seed)'),
    tests: ['test/golden.test.ts'],
  },
  {
    name: 'the hand-off to the notifier gains a field without a format version',
    edits: one('src/ruler.ts', "      expiresAt: heartbeat && status === 'firing'", "      severity: 'unset',\n      expiresAt: heartbeat && status === 'firing'"),
    tests: ['test/golden.test.ts'],
  },
  {
    name: 'the registry partition hash changes (a tenant\'s rulers move to another index object)',
    edits: one('src/registry.ts', 'hash64(`viz-ruler-index\\n${tenant}`)', 'hash64(`viz-ruler-index/2\\n${tenant}`)'),
    tests: ['test/golden.test.ts'],
  },

  // ───────────── anomaly rules (60–80) ─────────────
  {
    name: 'anomaly: series beyond max_series are dropped silently (the first max_series are scored) instead of refusing the evaluation',
    edits: one('src/anomaly.ts', '  if (series.length > spec.maxSeries) {\n', '  if (series.length > spec.maxSeries) series = series.slice(0, spec.maxSeries)\n  if (false) {\n'),
    tests: ['test/anomaly.test.ts'],
  },
  {
    name: 'anomaly: detector state is never written to SQLite (memory only)',
    // Pattern brought up to date (the rows are a planned write, `AnomalyWrite`, since store.anomaly-state v2).
    edits: one('src/ruler.ts', 'for (const { rule, anomaly } of staged) if (anomaly?.changed && anomaly.write) this.writeAnomalyState(g.spec.name, rule.key, anomaly.write)', 'void staged'),
    tests: ['test/anomaly.test.ts'],
  },
  {
    name: 'anomaly: the constructor does not rebuild detector state from SQLite',
    // Pattern brought up to date (store.anomaly-state v2 adds what is known of the rows, `rt.store`).
    edits: one('src/ruler.ts', '      rt.series = read.series\n      rt.json = read.json\n      rt.store = read.store\n      rt.status = { ...rt.status, stateSeries', '      rt.status = { ...rt.status, stateSeries'),
    tests: ['test/anomaly.test.ts'],
  },
  {
    name: 'anomaly: a replayed tick advances each detector again (per-series replay guard removed)',
    edits: one('src/anomaly.ts', 'if (before?.last && before.last.ts >= ts) {', 'if (false) {'),
    tests: ['test/anomaly.test.ts'],
  },
  {
    name: 'anomaly: state rows of a newer release are scored over (the rule starts cold) instead of refused',
    edits: one('src/anomaly.ts', 'if (prev.unreadable !== null) {', 'if (false) {'),
    tests: ['test/anomaly.test.ts'],
  },
  {
    name: 'anomaly: loading detector state does not name the tenant',
    edits: one('src/ruler.ts', 'FROM anomaly_state WHERE tenant = ? ORDER BY grp, rule_key, chunk', 'FROM anomaly_state WHERE ? IS NOT NULL ORDER BY grp, rule_key, chunk'),
    tests: ['test/anomaly.test.ts'],
  },
  {
    name: 'anomaly: the alert does not carry the detector\'s sentence',
    edits: one('src/anomaly.ts', '        annotations[ANOMALY_ANNOTATION] = e.text\n', ''),
    tests: ['test/anomaly.test.ts'],
  },
  {
    name: 'anomaly: the severity label is not set from anomaly.severity (routing by severity breaks)',
    edits: one('src/rules.ts', 'const ruleLabels = { ...labels, severity: spec.severity }', 'const ruleLabels = { ...labels }'),
    tests: ['test/anomaly.test.ts'],
  },
  {
    name: 'anomaly: the ruler\'s evidence-based defaults dropped (the library\'s own: robust z with the MAD, EWMA 30 / 4, which scored 0.0 on NAB)',
    edits: one('src/anomaly.ts', '{ ...libraryDefaults(detector), ...guide.defaults }', '{ ...libraryDefaults(detector) }'),
    tests: ['test/anomaly.test.ts'],
  },
  {
    name: 'anomaly: severity page without a detector gets the non-paging default, not the static threshold',
    edits: one('src/anomaly.ts', "detector = givenSeverity === 'page' ? DEFAULT_PAGE_DETECTOR : DEFAULT_DETECTOR", 'detector = DEFAULT_DETECTOR'),
    tests: ['test/anomaly.test.ts'],
  },
  {
    name: 'anomaly: CUSUM may page',
    edits: one('src/anomaly.ts', "if (severity === 'page' && !guide.pageAllowed) {", 'if (false) {'),
    tests: ['test/anomaly.test.ts'],
  },
  {
    name: 'anomaly: no per-series state limit at run time',
    edits: one('src/anomaly.ts', 'if (bytes > limits.maxAnomalyStateBytesPerSeries) {', 'if (false) {'),
    tests: ['test/anomaly.test.ts'],
  },
  {
    name: 'anomaly: no per-object state budget at save',
    edits: one('src/ruler.ts', 'const budget = anomalyLimits(this.cfg).maxAnomalyStateBytesPerObject', 'const budget = Infinity'),
    tests: ['test/anomaly.test.ts'],
  },
  {
    name: 'anomaly: a row per series (state rows of one byte, so every series gets its own)',
    // Pattern brought up to date (version 1 rows are planned in anomaly.ts since store.anomaly-state v2).
    edits: one('src/anomaly.ts', 'function planV1(json: Map<string, string>, prev: StoreMeta): AnomalyWrite {\n  const rows = stateRows(json)', 'function planV1(json: Map<string, string>, prev: StoreMeta): AnomalyWrite {\n  const rows = stateRows(json, 1)'),
    tests: ['test/anomaly.test.ts'],
  },
  {
    name: 'anomaly: state carried over an interval change (the detector\'s step changed)',
    // Pattern brought up to date (the interval comparison became `sameStep`, shared with the SLO rings).
    edits: one('src/ruler.ts', '            if (kept.has(key) && sameStep) g.anomaly.set(key, rt)', '            if (kept.has(key)) g.anomaly.set(key, rt)'),
    tests: ['test/anomaly.test.ts'],
  },
  {
    name: 'anomaly: the rule key leaves out the detector and parameters (state carried into another detector)',
    edits: one('src/anomaly.ts', "return `${expr}\\u0000${spec.detector}\\u0000${JSON.stringify(params)}`", 'return expr'),
    tests: ['test/anomaly.test.ts', 'test/golden.test.ts'],
  },
  {
    name: 'anomaly: a missing (NaN) point clears the series\' flag (a gap treated as a recovery)',
    edits: one('src/anomaly.ts', "{ ...before.last, ts, status: 'missing' }", "{ ...before.last, ts, status: 'missing', flag: false }"),
    tests: ['test/anomaly.test.ts'],
  },
  {
    name: 'anomaly: migration 2 declared breaking (readableFrom 2: the previous release is no longer a rollback target)',
    edits: one('src/schema.ts', "      name: 'anomaly rules: per-(rule, chunk) detector state',\n      readableFrom: 1,", "      name: 'anomaly rules: per-(rule, chunk) detector state',\n      readableFrom: 2,"),
    tests: ['test/compat.test.ts'],
  },
  {
    name: 'anomaly, through the monitors API: write without scope (as mutant 29)',
    edits: one('src/http.ts', 'const principal = await authenticate(req, env.CONFIG, def.scope as never)', "const principal = await authenticate(req, env.CONFIG, (def.method === 'GET' ? def.scope : 'monitors:read') as never)"),
    tests: ['test/anomaly.test.ts'],
  },
  {
    name: 'anomaly, through the monitors API: tenant from the query string (as mutant 31)',
    edits: one('src/http.ts', 'new Call(req, env, principal.tenant,', "new Call(req, env, url.searchParams.get('tenant') ?? principal.tenant,"),
    tests: ['test/anomaly.test.ts'],
  },
  {
    name: 'anomaly, through the monitors API: tenant from a header (as mutant 32)',
    edits: one('src/http.ts', 'new Call(req, env, principal.tenant,', "new Call(req, env, req.headers.get('X-Scope-OrgID') ?? principal.tenant,"),
    tests: ['test/anomaly.test.ts'],
  },
  {
    name: 'anomaly: a stored rule naming a detector this release does not know is run anyway',
    edits: one('src/anomaly.ts', 'if (!(ANOMALY_DETECTORS as readonly string[]).includes(spec.detector)) {', 'if (false) {'),
    tests: ['test/anomaly.test.ts'],
  },

  // ───────────── production wiring (82–93): query and ingest over HTTP with a service key, control's destination ─────────────
  {
    name: 'wiring, tenant isolation: one service credential shared by every Ruler object of the isolate (tenant B evaluates with tenant A\'s key)',
    edits: [
      { file: 'src/ruler.ts', find: 'const ABORT_GRACE_MS = 25\n', replace: 'const ABORT_GRACE_MS = 25\nlet sharedCredential: ServiceCredential | null = null\n' },
      { file: 'src/ruler.ts', find: 'this.credentialRt ??= new ServiceCredential({', replace: 'this.credentialRt = sharedCredential ??= new ServiceCredential({' },
    ],
    tests: ['test/wiring.test.ts'],
  },
  {
    name: 'wiring, tenant isolation: the notifier keeps one control destination for the isolate (tenant B\'s alerts go to tenant A\'s webhook)',
    edits: [
      { file: 'src/notifier.ts', find: 'export const CONTROL_REFRESH_MS = 60_000\n', replace: 'export const CONTROL_REFRESH_MS = 60_000\nlet lastTarget: NotificationTargetResult | null = null\n' },
      { file: 'src/notifier.ts', find: '      r = await Promise.race([\n        this.controlTarget(),', replace: '      r = lastTarget ??= await Promise.race([\n        this.controlTarget(),' },
    ],
    tests: ['test/wiring.test.ts'],
  },
  {
    name: 'wiring, no secret in bodies: the plain JSON body carries the receiver URL (as externalURL)',
    edits: one('src/notifier.ts', ": integration.format === 'json' ? jsonPayload(group, alerts, idem, cap)", ": integration.format === 'json' ? jsonPayload({ ...group, externalUrl: integration.url }, alerts, idem, cap)"),
    tests: ['test/wiring.test.ts'],
  },
  {
    name: 'wiring, no secret in what is stored and shown: a delivery error keeps the URL it quotes',
    edits: one('src/notifier.ts', ".replace(/[a-z][a-z0-9+.-]*:\\/\\/[^\\s\"'<>]*/gi, '<url>')", ''),
    tests: ['test/wiring.test.ts'],
  },
  {
    name: 'wiring, no secret in logs: each delivery is logged with its URL',
    edits: one('src/notifier.ts', '      const res = await this.fetcher()(to.url, {', "      console.log('notifier: delivering', row.receiver, row.integration, to.url)\n      const res = await this.fetcher()(to.url, {"),
    tests: ['test/wiring.test.ts'],
  },
  {
    name: 'wiring, no secret in logs: the service key is logged when issued',
    edits: one('src/credential.ts', "      case 'ok':\n", "      case 'ok':\n        console.info('ruler: service key issued', r.name, r.key)\n"),
    tests: ['test/wiring.test.ts'],
  },
  {
    name: 'wiring, retries: the JSON body is rebuilt for each attempt (an attempt counter in it), so a retry is not the same notification',
    edits: one('src/notifier.ts', '        body: row.body,\n', "        body: row.body.replace('{\"version\"', `{\"attempt\":${row.attempts},\"version\"`),\n"),
    tests: ['test/wiring.test.ts'],
  },
  {
    name: 'wiring, retries: the JSON body names another key than the Idempotency-Key header',
    edits: one('src/notifier.ts', "jsonPayload(group, alerts, idem, cap)", "jsonPayload(group, alerts, hash64(`${idem}#body`), cap)"),
    tests: ['test/wiring.test.ts', 'test/golden.test.ts'],
  },
  {
    name: 'wiring, six connections: four engine calls in flight per Ruler object',
    edits: one('src/engine.ts', 'export const ENGINE_CALLS_IN_FLIGHT = 1', 'export const ENGINE_CALLS_IN_FLIGHT = 4'),
    tests: ['test/wiring.test.ts'],
  },
  {
    name: 'wiring, six connections: a gate per evaluator instead of one per object',
    edits: one('src/ruler.ts', 'return q ? httpEngine(q, this.credential(), this.engineGate) : null', 'return q ? httpEngine(q, this.credential(), new Gate(ENGINE_CALLS_IN_FLIGHT)) : null'),
    tests: ['test/wiring.test.ts'],
  },
  {
    name: 'wiring, credential: a refused key is replaced at once (a rotation, and an audit entry, per 401 while KV propagates)',
    edits: one('src/credential.ts', 'now - stored.issuedAt >= PROPAGATION_GRACE_MS', 'now - stored.issuedAt >= 0'),
    tests: ['test/wiring.test.ts'],
  },
  {
    name: 'wiring, control destination: a tenant config may define viz:default itself (shadowing the control plane\'s destination)',
    edits: one('src/amconfig.ts', '      if (r.name === CONTROL_RECEIVER) return c.err(', '      if (r.name === CONTROL_RECEIVER && false) return c.err('),
    tests: ['test/wiring.test.ts'],
  },

  // ───────────── SLO burn-rate rules, warm-up, backtests (contract version 4) ─────────────
  {
    name: 'SLO thresholds: a burn rate equal to the threshold counts as burning (`>=` in the scratch copy of anomaly/\'s evaluateWindows, which the rule calls)',
    edits: one('../anomaly/src/detectors/burnrate.ts', 'longBurn > rule.burnRate && shortBurn > rule.burnRate', 'longBurn >= rule.burnRate && shortBurn >= rule.burnRate'),
    tests: ['test/slo.test.ts'],
  },
  {
    name: 'SLO thresholds: the short window is ignored (both windows of an alert read the long one)',
    edits: one('src/slo.ts', '      const w = Math.max(1, Math.round(ms / intervalMs))', '      const w = Math.max(1, Math.round(a.longMs / intervalMs))'),
    tests: ['test/slo.test.ts'],
  },
  {
    name: 'SLO thresholds: min_coverage ignored (a window counts whatever share of its buckets has data)',
    edits: one('src/slo.ts', '      if (x.present >= bucketsNeeded(spec.minCoverage, w)) agg.set(ms', '      if (true) agg.set(ms'),
    tests: ['test/slo.test.ts'],
  },
  {
    name: 'SLO thresholds: the default alerts lose the 6 h / 30 m page (three of the workbook\'s four)',
    edits: one('src/slo.ts', 'SRE_WORKBOOK_RULES.map((r) => ({ severity: r.severity', 'SRE_WORKBOOK_RULES.filter((r) => r.longMs !== 6 * 3_600_000).map((r) => ({ severity: r.severity'),
    tests: ['test/slo.test.ts'],
  },
  {
    name: 'SLO windows: the current bucket is left out of every window (sums start one bucket back)',
    edits: one('src/slo.ts', '    let q = s\n', '    let q = s - 1\n'),
    tests: ['test/slo.test.ts'],
  },
  {
    name: 'SLO windows: a block\'s cached sums are not invalidated when one of its buckets is set',
    edits: one('src/slo.ts', '    this.bad[i] = b\n    this.tot[i] = t\n    this.cOk[Math.floor(i / this.block)] = 0\n', '    this.bad[i] = b\n    this.tot[i] = t\n'),
    tests: ['test/slo.test.ts'],
  },
  {
    name: 'SLO state: the rings are not rebuilt from SQLite when the object is constructed',
    edits: one('src/ruler.ts', '      this.adoptSloRows(g, rule, rows)\n', '      void rows\n'),
    tests: ['test/slo.test.ts'],
  },
  {
    name: 'SLO state: a replayed tick advances the rings again (replay guard off by one)',
    edits: one('src/slo.ts', '  if (rt.lastTs !== null && ts <= rt.lastTs) {', '  if (rt.lastTs !== null && ts < rt.lastTs) {'),
    tests: ['test/slo.test.ts'],
  },
  {
    name: 'tenant isolation: SLO state is loaded without the tenant in the WHERE clause',
    edits: one('src/ruler.ts', 'FROM slo_state WHERE tenant = ? ORDER BY grp, rule_key, part, block', 'FROM slo_state WHERE (tenant = ? OR 1 = 1) ORDER BY grp, rule_key, part, block'),
    tests: ['test/slo.test.ts'],
  },
  {
    name: 'tenant isolation: deleting a group deletes its SLO state without naming the tenant',
    edits: one('src/ruler.ts',
      '      this.exec(`DELETE FROM slo_state WHERE tenant = ? AND grp = ?`, this.tenant, name)\n      this.exec(`DELETE FROM warmup WHERE tenant = ? AND grp = ?`, this.tenant, name)\n      this.exec(`DELETE FROM rule_health WHERE tenant = ? AND grp = ?`, this.tenant, name)\n      for (const [key, alerts] of g.alerts)',
      '      this.exec(`DELETE FROM slo_state WHERE (tenant = ? OR 1 = 1) AND grp = ?`, this.tenant, name)\n      this.exec(`DELETE FROM warmup WHERE tenant = ? AND grp = ?`, this.tenant, name)\n      this.exec(`DELETE FROM rule_health WHERE tenant = ? AND grp = ?`, this.tenant, name)\n      for (const [key, alerts] of g.alerts)'),
    tests: ['test/slo.test.ts'],
  },
  {
    name: 'warm-up budget: the planned cost is never compared with the budget (fetched whatever the plan says)',
    // Pattern brought up to date (the plans are summed and checked twice, before anything is fetched and before the windows).
    edits: one('src/history.ts', '  const over = (p: PlanSum) => p.scanSamples > budget.scanSamples || p.bytesToRead > budget.bytesToRead', '  const over = (_p: PlanSum) => false'),
    tests: ['test/history.test.ts'],
  },
  {
    name: 'warm-up budget: the budget is checked only after the fetch (an over-budget read is made, then refused)',
    edits: [
      { file: 'src/history.ts', find: '  const over = (p: PlanSum) => p.scanSamples > budget.scanSamples || p.bytesToRead > budget.bytesToRead', replace: '  const over = (_p: PlanSum) => false' },
      // Pattern brought up to date (history is read in windows by `streamHistory`).
      { file: 'src/history.ts', find: '  return { ok: true, plan: total, sizing, points, cpu:', replace: "  if (total.scanSamples > budget.scanSamples || total.bytesToRead > budget.bytesToRead) return { ok: false, refused: 'over budget (after the fetch)', plan: total, sizing }\n  return { ok: true, plan: total, sizing, points, cpu:" },
    ],
    tests: ['test/history.test.ts'],
  },
  {
    name: 'warm-up budget: a read the engine\'s plan refuses is made anyway',
    edits: one('src/history.ts', '      if (p.refusal) return', '      if (p.refusal && false) return'),
    tests: ['test/history.test.ts'],
  },
  {
    name: 'warm-up budget: warm-ups are held to the (larger) backtest budget',
    edits: one('src/ruler.ts', '    const budget = budgets.warmup\n', '    const budget = budgets.backtest\n'),
    tests: ['test/history.test.ts'],
  },
  {
    name: 'warm-up: the state is written outside the warm-up\'s transaction (a crash leaves it half-written)',
    // Pattern brought up to date (the warm-up's rows are a planned write since store.anomaly-state v2).
    edits: one('src/ruler.ts', '        finish(done, () => this.writeAnomalyState(g.spec.name, rule.key, write))', '        this.writeAnomalyState(g.spec.name, rule.key, write)\n        finish(done)'),
    tests: ['test/history.test.ts'],
  },
  {
    name: 'warm-up: a finished warm-up is not recorded (it is read again after an eviction)',
    edits: one('src/ruler.ts', '          write?.()\n          this.putWarmup(g.spec.name, rule.key, w)', "          write?.()\n          if (w.status !== 'done') this.putWarmup(g.spec.name, rule.key, w)"),
    tests: ['test/history.test.ts'],
  },
  {
    name: 'backtest/live: an anomaly backtest starts cold (no warm-up before fromMs)',
    edits: one('src/ruler.ts', 'run = await backtestAnomaly(parsedRule, warmFromMs, ', 'run = await backtestAnomaly(parsedRule, fromMs, '),
    tests: ['test/history.test.ts'],
  },
  {
    name: 'backtest/live: an SLO backtest leaves out the coarse history (the budget from the fine read only)',
    edits: one('src/ruler.ts', 'run = await backtestSlo(parsedRule, { ...w.fine, toMs }, w.coarse, input, io)', 'run = await backtestSlo(parsedRule, { ...w.fine, toMs }, null, input, io)'),
    tests: ['test/history.test.ts'],
  },
  {
    name: 'backtest/live: an SLO backtest feeds each step the previous step\'s buckets',
    edits: [
      { file: 'src/history.ts', find: "  let warmPoints = 0\n  const onFine: Stream['feed'] = (ts, series, c) => {\n", replace: "  let warmPoints = 0\n  let prevFine = []\n  const onFine: Stream['feed'] = (ts, series, c) => {\n    const cur = series\n    series = prevFine\n    prevFine = cur\n" },
    ],
    tests: ['test/history.test.ts'],
  },
  {
    name: 'backtest/live: an interval\'s annotations are taken at its end, not when the alert entered the state',
    edits: one('src/backtest.ts', '      if (cur && cur.state === state) continue', '      if (cur && cur.state === state) {\n        cur.annotations = a!.annotations\n        continue\n      }'),
    tests: ['test/history.test.ts'],
  },
  {
    name: 'tenant isolation: the backtest-by-id route looks the monitor up for a tenant named in the query string',
    edits: one('src/http.ts', 'async function backtestMonitor(c: Call): Promise<Response> {\n  const f = await findMonitor(c)', "async function backtestMonitor(c: Call): Promise<Response> {\n  const named = c.url.searchParams.get('tenant')\n  const f = await findMonitor(named ? (Object.assign(Object.create(Object.getPrototypeOf(c)), c, { tenant: named }) as Call) : c)"),
    tests: ['test/history.test.ts'],
  },
  {
    name: 'compatibility: a save warms a kept rule over state rows a newer release wrote (both guards removed: at the job and at the warm-up)',
    edits: [
      { file: 'src/ruler.ts', find: 'return rt !== undefined && (rt.lastTs !== null || rt.rawRows !== null)', replace: 'return rt !== undefined && rt.lastTs !== null' },
      { file: 'src/ruler.ts', find: '      if (unreadable) {\n', replace: '      if (unreadable && false) {\n' },
    ],
    tests: ['test/slo.test.ts'],
  },

  // ───────────── streaming history in memory-sized windows ─────────────
  {
    name: 'window boundary: each window starts a step late (a step between windows is never read)',
    edits: one('src/history.ts', '  for (let from = r.fromMs; from <= r.toMs; from += steps * r.stepMs) {', '  for (let from = r.fromMs; from <= r.toMs; from += (steps + 1) * r.stepMs) {'),
    tests: ['test/history.test.ts', 'test/backtest.test.ts'],
  },
  {
    name: 'window boundary: windows overlap by a step (the step at each boundary is read twice)',
    edits: one('src/history.ts', '    out.push({ ...r, fromMs: from, toMs: Math.min(r.toMs, from + (steps - 1) * r.stepMs) })', '    out.push({ ...r, fromMs: from, toMs: Math.min(r.toMs, from + steps * r.stepMs) })'),
    tests: ['test/history.test.ts', 'test/backtest.test.ts'],
  },
  {
    name: 'window boundary: the last step of every window is not fed to the rule',
    edits: one('src/history.ts', '      for (let ts = w.fromMs; ts <= w.toMs; ts += w.stepMs) {', '      for (let ts = w.fromMs; ts < w.toMs; ts += w.stepMs) {'),
    tests: ['test/history.test.ts', 'test/backtest.test.ts'],
  },
  {
    name: 'memory refusal: the rule\'s state is left out of the window sizing (windows sized as if the state cost nothing)',
    edits: one('src/history.ts', 'Math.floor((budgetBytes - fixedBytes) / perStep)', 'Math.floor(budgetBytes / perStep)'),
    tests: ['test/history.test.ts'],
  },
  {
    name: 'memory refusal: windows sized without the series count (one point a step)',
    edits: one('src/history.ts', '    const perStep = boundOf(s) * MEMORY.perPoint', '    const perStep = (1 + (s.companions ?? []).length) * MEMORY.perPoint'),
    tests: ['test/history.test.ts'],
  },
  {
    name: 'memory refusal: an SLO backtest\'s model leaves out its bucket rings',
    edits: one('src/history.ts', '  const fixed = backtestFixed(2 * rule.slo.maxSeries) + sloStateBytes(rule, I)', '  const fixed = backtestFixed(2 * rule.slo.maxSeries)'),
    tests: ['test/history.test.ts'],
  },
  {
    name: 'memory refusal: a window holding more points than it was sized for is evaluated anyway',
    edits: one('src/history.ts', '      } else if (held > stepsOf(w) * boundOf(s)) {', '      } else if (false) {'),
    tests: ['test/history.test.ts'],
  },
  // ───────────── CPU: refused on the model's projection, never cut off ─────────────
  {
    name: 'CPU refusal: the projection is never checked (a run goes on whatever it would cost)',
    edits: one('src/history.ts', '  if (projected > budgetUs) {', '  if (false) {'),
    tests: ['test/history.test.ts'],
  },
  {
    name: 'CPU refusal: the projection leaves out the windows\' points (their allowances only)',
    edits: one('src/history.ts', '      projected += n * Math.max(', '      projected += 0 * Math.max('),
    tests: ['test/history.test.ts'],
  },
  {
    name: 'CPU refusal: a window not counted is priced at no points, not at the rule\'s bound',
    edits: one('src/history.ts', '      const n = w.points ?? stepsOf(w.read) * boundOf(streams[i]!)', '      const n = w.points ?? 0'),
    tests: ['test/history.test.ts'],
  },
  {
    name: 'CPU model: an SLO backtest\'s evaluated points priced as warm-up points',
    edits: one('src/history.ts', 'const evaluated = evaluatedFromMs === undefined ? {}', 'const evaluated = true ? {}'),
    tests: ['test/history.test.ts'],
  },
  {
    name: 'per-alarm warm-up CPU: a warm-up\'s reservation is not taken from what the alarm has left',
    edits: one('src/ruler.ts', '      this.warmupCpuLeftMs -= room\n', ''),
    tests: ['test/history.test.ts'],
  },
  {
    name: 'per-alarm warm-up CPU: spent is subtracted after the run, not reserved before it (concurrent groups both read)',
    edits: [
      { file: 'src/ruler.ts', find: '      this.warmupCpuLeftMs -= room\n', replace: '' },
      { file: 'src/ruler.ts', find: '        this.warmupCpuLeftMs += room - Math.min(room, used)', replace: '        this.warmupCpuLeftMs -= Math.min(room, used)' },
    ],
    tests: ['test/history.test.ts'],
  },
  {
    name: 'per-alarm warm-up CPU: a warm-up that fits a warm-up\'s budget but not the alarm\'s rest is refused, not deferred',
    edits: one('src/ruler.ts', "      if (!run.ok && 'refused' in run && run.defer) {", '      if (false) {'),
    tests: ['test/history.test.ts'],
  },
  {
    name: 'per-alarm warm-up CPU: a budget below the model\'s base defers every warm-up forever',
    edits: one('src/ruler.ts', '      if (room < budgets.warmupCpuMs && room < CPU.base / 1000) {', '      if (room < CPU.base / 1000) {'),
    tests: ['test/history.test.ts'],
  },

  // ───────────── recorded samples through viz-ingest's RecordedSamples entrypoint (D45, D52) ─────────────
  {
    name: 'entrypoint, tenant: the tenant argument is dropped (the batches are passed first)',
    edits: one('src/recorded.ts', 'await binding.write(tenant, batches)', 'await (binding as any).write(batches)'),
    tests: ['test/recorded.test.ts'],
  },
  {
    name: 'entrypoint, tenant: one tenant per isolate (the first Ruler object\'s tenant is passed for every object)',
    edits: [
      { file: 'src/recorded.ts', find: 'export function recordedSamplesSink(', replace: 'let firstTenant: string | null = null\nexport function recordedSamplesSink(' },
      { file: 'src/recorded.ts', find: 'await binding.write(tenant, batches)', replace: 'await binding.write((firstTenant ??= tenant), batches)' },
    ],
    tests: ['test/recorded.test.ts'],
  },
  {
    name: 'entrypoint, acknowledgement: the sink returns before the RPC resolves (its result is not awaited)',
    edits: one('src/recorded.ts', 'await binding.write(tenant, batches)', 'void binding.write(tenant, batches).catch(() => {})'),
    tests: ['test/recorded.test.ts'],
  },
  {
    name: 'entrypoint, acknowledgement: the tick does not wait for the sink (the next batch is evaluated before the samples are written)',
    edits: one('src/ruler.ts', 'await Promise.race([this.sink().write(batch.map((p) => p.batch)), timeout])', 'void this.sink().write(batch.map((p) => p.batch)).catch(() => {})'),
    tests: ['test/recorded.test.ts'],
  },
  {
    name: 'entrypoint, refusals: every refusal is retryable (unauthorized, invalid, series_limit retried)',
    edits: one('src/recorded.ts', 'RECORDED_SAMPLES_RETRYABLE.includes(refusal)', 'true'),
    tests: ['test/recorded.test.ts'],
  },
  {
    name: 'entrypoint, refusals: the tick retries a refusal the sink says is permanent',
    edits: one('src/ruler.ts', '          if (e instanceof SinkError && !e.retryable) break\n', ''),
    tests: ['test/recorded.test.ts'],
  },
  {
    name: 'entrypoint, refusals: overload and backpressure are not retried (only unavailable is)',
    edits: one('src/recorded.ts', 'RECORDED_SAMPLES_RETRYABLE.includes(refusal)', "refusal === 'unavailable'"),
    tests: ['test/recorded.test.ts'],
  },
  {
    name: 'entrypoint, refusals: an overloaded ingest is retried at once (the hint is ignored)',
    edits: one('src/recorded.ts', ', retryHintMs(message))', ', 0)'),
    tests: ['test/recorded.test.ts'],
  },
  {
    name: 'entrypoint, refusals: too_large is not split (reported like invalid)',
    edits: one('src/recorded.ts', "if (refusal === 'too_large' && batches.length > 1) {", 'if (false) {'),
    tests: ['test/recorded.test.ts'],
  },
  {
    name: 'entrypoint, refusals: a split stops at the first half that fails (the batches after it are not sent)',
    edits: one('src/recorded.ts', 'first ??= e', 'throw e'),
    tests: ['test/recorded.test.ts'],
  },
  {
    name: 'entrypoint, fallback: every rejection, refusals included, goes to Remote Write',
    edits: one('src/recorded.ts', 'if (refusal === null) {', 'if (refusal === null || fallback) {'),
    tests: ['test/recorded.test.ts'],
  },
  {
    name: 'entrypoint, fallback: none (an ingest release without the entrypoint loses the samples of a rollback window)',
    edits: one('src/recorded.ts', 'if (!fallback) throw', 'if (true) throw'),
    tests: ['test/recorded.test.ts'],
  },
  {
    name: 'entrypoint, fallback: Remote Write whenever INGEST is bound (the entrypoint is never used)',
    edits: one('src/ruler.ts', 'if (binding) return recordedSamplesSink(binding, this.tenant, remote)', 'if (binding && !remote) return recordedSamplesSink(binding, this.tenant, remote)'),
    tests: ['test/recorded.test.ts'],
  },
  {
    name: 'entrypoint, duplicates: a replayed tick names its batches by wall-clock time (not the same batch again)',
    edits: one('src/ruler.ts', 'batch: { id: `${this.tenant}/${this.shard}/${g.spec.name}/${rule.key}@${ts}`', 'batch: { id: `${this.tenant}/${this.shard}/${g.spec.name}/${rule.key}@${ts}#${Date.now()}`'),
    tests: ['test/recorded.test.ts'],
  },
  {
    name: 'entrypoint, health: /healthz does not count a missing sink',
    edits: one('src/bindings.ts', ", ['SINK', 'INGEST']]", ']'),
    tests: ['test/wiring.test.ts'],
  },
  // ───────────── anomaly defaults (D33 replaced, 2026-11-19): robust z with the quantile spread ─────────────
  {
    name: 'default (D33): flipped back to EWMA',
    edits: one('src/anomaly.ts', "export const DEFAULT_DETECTOR: AnomalyDetector = 'robust_z'", "export const DEFAULT_DETECTOR: AnomalyDetector = 'ewma'"),
    tests: ['test/anomaly.test.ts'],
  },
  {
    name: 'default (D33): robust z without a spread defaults to the MAD',
    edits: one('src/anomaly.ts', "export const ROBUST_Z_DEFAULTS = { windowPoints: 1500, k: 2, spread: 'quantile',", "export const ROBUST_Z_DEFAULTS = { windowPoints: 1500, k: 2, spread: 'mad',"),
    tests: ['test/anomaly.test.ts'],
  },
  {
    name: 'default (D33): seasonal without a spread defaults to the MAD',
    edits: one('src/anomaly.ts', "export const SEASONAL_DEFAULTS = { seasons: 1, k: 2, adapt: 'robust', spread: 'quantile',", "export const SEASONAL_DEFAULTS = { seasons: 1, k: 2, adapt: 'robust', spread: 'mad',"),
    tests: ['test/anomaly.test.ts'],
  },
  {
    name: 'upgrade: a stored rule that named no detector is resolved at evaluation (today\'s default runs instead of the stored EWMA)',
    edits: one('src/anomaly.ts', 'const det = DETECTORS[spec.detector] as unknown as { detect(', 'const det = DETECTORS[spec.given.length === 0 ? DEFAULT_DETECTOR : spec.detector] as unknown as { detect('),
    tests: ['test/anomaly.test.ts'],
  },
  {
    name: 'upgrade: today\'s defaults merged over the stored parameters at evaluation (a stored MAD rule runs the quantile spread)',
    edits: one('src/anomaly.ts', 'const params = { ...spec.params, stepMs: intervalMs, unit: spec.unit }', 'const params = { ...spec.params, ...(DETECTOR_GUIDE[spec.detector]?.defaults ?? {}), stepMs: intervalMs, unit: spec.unit }'),
    tests: ['test/anomaly.test.ts'],
  },
  {
    name: 'upgrade: a rule saved again takes today\'s defaults (the stored rule is not consulted)',
    edits: one('src/ruler.ts', 'parseRuleFile(file, this.cfg, (group) => this.groups.get(group)?.spec.anomalyRules)', 'parseRuleFile(file, this.cfg)'),
    tests: ['test/anomaly.test.ts'],
  },
  {
    name: 'upgrade: a rule saved again keeps the stored detector but takes today\'s parameter defaults',
    edits: one('src/anomaly.ts', 'for (const [k, old] of Object.entries(PREVIOUS_DEFAULTS.params[detector] ?? {})) {', 'for (const [k, old] of Object.entries({} as Record<string, AnomalyParamValue>)) {'),
    tests: ['test/anomaly.test.ts'],
  },
  {
    name: 'upgrade: a monitor saved again is matched by name, not by its id (renamed, it takes today\'s default)',
    edits: one('src/rules.ts', 'if (monitorId !== null) return stored.find((r) => r.monitor?.id === monitorId) ?? null', 'if (monitorId === null && false) return null'),
    tests: ['test/anomaly.test.ts'],
  },
  {
    name: 'default window: 1,781 points (the save-time estimate\'s edge, 36 bytes a point) instead of 1,500',
    edits: one('src/anomaly.ts', "export const ROBUST_Z_DEFAULTS = { windowPoints: 1500,", "export const ROBUST_Z_DEFAULTS = { windowPoints: 1781,"),
    tests: ['test/anomaly.test.ts'],
  },
  {
    name: 'evidence: the default window\'s SMD score labelled confirmed (it is post hoc: only 4,000 was frozen)',
    edits: one('src/anomaly.ts', "{ kind: 'post_hoc', data: 'SMD', config: 'quantile spread, window 1,500, k 2 (this default)'", "{ kind: 'confirmed', data: 'SMD', config: 'quantile spread, window 1,500, k 2 (this default)'"),
    tests: ['test/anomaly.test.ts'],
  },
  {
    name: 'the 4,000-point configuration: refused without saying what it is',
    edits: one('src/anomaly.ts', "(confirmed ? `. This is the configuration frozen on NAB and confirmed on SMD", "(false ? `. This is the configuration frozen on NAB and confirmed on SMD"),
    tests: ['test/anomaly.test.ts'],
  },
  {
    name: 'PREVIOUS_DEFAULTS: robust z\'s earlier k wrong (3 instead of 3.5)',
    edits: one('src/anomaly.ts', "robust_z: { spread: 'mad', windowPoints: 288, k: 3.5 },", "robust_z: { spread: 'mad', windowPoints: 288, k: 3 },"),
    tests: ['test/anomaly.test.ts'],
  },
  // ───────────── PR #3's last fix, ported (were 131–141 on main; 158–168 here) ─────────────
  // planning what is fetched: counts, windows by points, every window planned
  {
    name: 'window plans: the run is checked against the whole read and the counts only, not the windows as fetched (the finding: each window re-reads its look-back and files)',
    edits: one('src/history.ts', '  if (over(total)) {', '  if (over(first)) {'),
    tests: ['test/history.test.ts'],
  },
  {
    name: 'window plans: a group\'s plan counted once, not for every window in it',
    edits: one('src/history.ts', '      add(total, main, group.length)', '      add(total, main)'),
    tests: ['test/history.test.ts'],
  },
  {
    name: 'window plans: a group\'s plan spans its first window only',
    edits: one('src/history.ts', 'toMs: group.at(-1)!.read.toMs }', 'toMs: group[0]!.read.toMs }'),
    tests: ['test/history.test.ts'],
  },
  {
    name: 'counting: no read is counted (windows are the engine\'s pieces, sized by nothing)',
    edits: one('src/history.ts', '  const counted = streams.map((s, i) => bound.windowSteps[i]! < Math.min(MAX_STEPS_PER_QUERY, stepsOf(s.read)))', '  const counted = streams.map(() => false)'),
    tests: ['test/history.test.ts'],
  },
  {
    name: 'counting: counted windows cut at the rule\'s bound, not by the points counted (hundreds of windows again)',
    edits: one('src/history.ts', '(pts + n > pointsPerWindow ||', '((ts - from) / s.read.stepMs >= bound.windowSteps[i]! ||'),
    tests: ['test/history.test.ts'],
  },
  {
    name: 'counting: a count above the rule\'s bound accepted (windows cut for more series than the rule allows)',
    edits: one('src/history.ts', '          if (n > bounds[j]!) return', '          if (n > bounds[j]! && false) return'),
    tests: ['test/history.test.ts'],
  },
  {
    name: 'counting: a window holding more points than its count said evaluated anyway',
    edits: one('src/history.ts', '        if (held > Math.ceil(win.points * 1.1) + stepsOf(w)) return', '        if (held > Math.ceil(win.points * 1.1) + stepsOf(w) && false) return'),
    tests: ['test/history.test.ts'],
  },
  {
    name: 'window boundary (counted windows): a step skipped at every boundary',
    edits: one('src/history.ts', '        close(ts - s.read.stepMs)\n        from = ts\n', '        close(ts - 2 * s.read.stepMs)\n        from = ts\n'),
    tests: ['test/history.test.ts'],
  },
  {
    name: 'window boundary (counted windows): windows overlap by a step',
    edits: one('src/history.ts', '        close(ts - s.read.stepMs)\n        from = ts\n', '        close(ts - s.read.stepMs)\n        from = ts - s.read.stepMs\n'),
    tests: ['test/history.test.ts'],
  },
  {
    name: 'SLO state: a series first evaluated at query time 0 treated as never evaluated',
    edits: one('src/slo.ts', '    const fresh = s.seenAt === null', '    const fresh = s.seenAt === null || s.seenAt === 0'),
    tests: ['test/slo.test.ts'],
  },
  {
    name: 'SLO validation: a severity label from the group\'s labels reported at the rule',
    edits: one('src/rules.ts', 'ownSeverity ? `${rp}.labels.severity` : `${gp}.labels.severity`', '`${rp}.labels.severity`'),
    tests: ['test/slo.test.ts'],
  },
  // ───────────── over_budget names its budget (`exceeded`, contract version 5) ─────────────
  {
    name: 'exceeded: a plan over in samples named bytes (the plan\'s two budgets confused)',
    edits: one('src/history.ts', "    exceeded: p.scanSamples > budget.scanSamples ? 'scan_samples' : 'bytes',", "    exceeded: 'bytes',"),
    tests: ['test/history.test.ts'],
  },
  {
    name: 'exceeded: more than 1,000 range queries named memory',
    edits: one('src/history.ts', "exceeded: 'queries', plan: null,", "exceeded: 'memory', plan: null,"),
    tests: ['test/history.test.ts'],
  },
  {
    name: 'exceeded: the HTTP answer leaves it out (null whatever the run said)',
    edits: one('src/http.ts', "exceeded: r.exceeded ?? null,", 'exceeded: null,'),
    tests: ['test/history.test.ts'],
  },
  {
    name: 'exceeded: a refused warm-up does not say which budget',
    edits: one('src/ruler.ts', "plan: run.plan, exceeded: run.exceeded, message:", 'plan: run.plan, message:'),
    tests: ['test/history.test.ts'],
  },
  {
    name: 'the queries refusal says nothing was fetched though the series counts were read',
    edits: one('src/history.ts', ", ...(counted.some((x) => x) ? { countsRead: true } : {}) }", ' }'),
    tests: ['test/history.test.ts'],
  },
  // ───────────── windowed detector state as Float64 ring blocks (store.anomaly-state v2, D60) ─────────────
  {
    name: 'ring blocks: values stored at the wrong float width (Float32 precision)',
    edits: one('src/anomalystore.ts', 'view.setFloat64(i * 8, v === 0 ? 0 : v, true)', 'view.setFloat64(i * 8, v === 0 ? 0 : Math.fround(v), true)'),
    tests: ['test/anomalystore.test.ts'],
  },
  {
    name: 'ring blocks: the block boundary off by one (a block\'s last slot taken for the next block\'s)',
    edits: one('src/anomalystore.ts', 'const blockOf = (slot: number, B: number) => Math.floor(slot / B)', 'const blockOf = (slot: number, B: number) => Math.floor((slot + 1) / B)'),
    tests: ['test/anomalystore.test.ts'],
  },
  {
    name: 'ring blocks: every block written at every tick (not only the head and the current block)',
    edits: one('src/anomalystore.ts', '      if (dirty.has(b)) continue\n', '      dirty.add(b)\n      if (dirty.has(b)) continue\n'),
    tests: ['test/anomalystore.test.ts'],
  },
  {
    name: 'ring blocks: the reader keeps points the window evicted since their block was written',
    edits: one('src/anomalystore.ts', 'if (ti <= after || (lastTs !== null && ti > lastTs)) continue', 'if (lastTs !== null && ti > lastTs) continue'),
    tests: ['test/anomalystore.test.ts'],
  },
  {
    name: 'ring blocks: a block is rewritten only for a pruned series (one series gone quiet keeps every other series\' old entries)',
    edits: one('src/anomalystore.ts', '        if (!l || l.lo === null || blockOf(l.lo, B) > b) {\n          dirty.add(b)', '        if (!l) {\n          dirty.add(b)'),
    tests: ['test/anomalystore.test.ts'],
  },
  {
    name: 'version gate ignored: version 2 written whatever the gate says',
    edits: one('src/anomaly.ts', '  const v2 = writeVersion === 2 && WINDOWED.has(spec.detector)', '  const v2 = WINDOWED.has(spec.detector)'),
    tests: ['test/anomalystore.test.ts'],
  },
  {
    name: 'conversion: version 1 rows left beside version 2 ones (not deleted when the format changes)',
    edits: one('src/anomalystore.ts', '  const purge = full || prev.version !== 2 || prev.rewrite', '  const purge = full || prev.rewrite'),
    tests: ['test/anomalystore.test.ts'],
  },
  {
    name: 'rows renumbered by a release without version 2 are not rewritten under their own chunks',
    edits: [
      { file: 'src/anomalystore.ts', find: '      if (chunk !== HEAD_CHUNK + (body.i as number)) store.rewrite = true', replace: '      if (false) store.rewrite = true' },
      { file: 'src/anomalystore.ts', find: '      if (chunk !== body.b) store.rewrite = true', replace: '      if (false) store.rewrite = true' },
    ],
    tests: ['test/anomalystore.test.ts'],
  },
  {
    name: 'CPU model: robust z priced by its stored (ring block) size, not by the points it scans',
    edits: one('src/history.ts', '  const bytes = cpuStateBytes(rule, intervalMs)', '  const bytes = rule.anomaly.stateBytesPerSeries'),
    tests: ['test/anomalystore.test.ts'],
  },
  {
    name: 'save-time estimate: the blocks a window spans counted one short',
    edits: one('src/anomaly.ts', 'const blocksSpanned = (slots: number) => Math.ceil(Math.max(0, slots - 1) / ANOMALY_BLOCK) + 1', 'const blocksSpanned = (slots: number) => Math.ceil(slots / ANOMALY_BLOCK)'),
    tests: ['test/anomaly.test.ts', 'test/anomalystore.test.ts'],
  },
  {
    name: 'readers first broken: this release writes version 2 while gated off (the gate shipped on)',
    edits: one('src/schema.ts', 'export const ANOMALY_STATE_WRITE: 1 | 2 = 1', 'export const ANOMALY_STATE_WRITE: 1 | 2 = 2'),
    tests: ['test/anomalystore.test.ts'],
  },
  {
    name: 'readers first broken: gated off, this release cannot read version 2 (the next release\'s rows refused after a rollback)',
    edits: one('src/anomaly.ts', '    if (v !== ANOMALY_STATE_VERSION && v !== 2) return', '    if (v !== ANOMALY_STATE_VERSION) return'),
    tests: ['test/anomalystore.test.ts'],
  },
  // review of D60 (design/reviews/d44-d52-d53-d60.md, m-12): the head's block list
  {
    name: 'review m-12: the reader checks no block against the head (a missing block is read as a shorter window)',
    edits: [
      { file: 'src/anomalystore.ts', find: "  const listed = expandRanges(h.blocks, Math.max(blocks.length, 1) * 4 + 1024)\n  if (listed === null || !Number.isSafeInteger(h.entries)) return { error: 'anomaly_state head does not list its blocks' }\n", replace: '  const listed = [...new Set(blocks.map((b) => b.b))]\n' },
      { file: 'src/anomalystore.ts', find: '  if (held !== h.entries) return', replace: '  if (false) return' },
    ],
    tests: ['test/anomalystore.test.ts'],
  },
  {
    name: 'review m-12: a block row the head lists may be missing (neither the missing check nor the count)',
    edits: [
      { file: 'src/anomalystore.ts', find: '  if (missing.length > 0) return', replace: '  if (false) return' },
      { file: 'src/anomalystore.ts', find: '  if (present.size !== blocks.length || present.size !== listed.length) return', replace: '  if (present.size !== blocks.length) return' },
    ],
    tests: ['test/anomalystore.test.ts'],
  },
  {
    name: 'review m-12: a partial block (one series\' entry gone) is read (entries not counted)',
    edits: one('src/anomalystore.ts', '  if (held !== h.entries) return', '  if (false) return'),
    tests: ['test/anomalystore.test.ts'],
  },
  {
    name: 'review m-12: a block row the head does not list is accepted',
    edits: one('src/anomalystore.ts', '  if (present.size !== blocks.length || present.size !== listed.length) return', '  if (present.size !== blocks.length) return'),
    tests: ['test/anomalystore.test.ts'],
  },
  {
    name: 'review m-12: a head without the block list is read (the format before the review)',
    edits: one('src/anomalystore.ts', "  if (listed === null || !Number.isSafeInteger(h.entries)) return { error: 'anomaly_state head does not list its blocks' }", "  if (listed === null || !Number.isSafeInteger(h.entries)) return readV2(rows.map((r) => (r.body.part === 'head' ? { ...r, body: { ...r.body, blocks: blockRanges(blocks.map((b) => b.b)), entries: blocks.reduce((n, b) => n + b.series.length, 0) } } : r)))"),
    tests: ['test/anomalystore.test.ts'],
  },
  {
    name: 'review m-12: the writer lists only the blocks this write touched',
    edits: one('src/anomalystore.ts', 'blocks: blockRanges([...store.entries.keys()]), entries: entryCount }', 'blocks: blockRanges([...dirty].filter((b) => store.entries.has(b))), entries: entryCount }'),
    tests: ['test/anomalystore.test.ts'],
  },
  // ───────────── the flaky move test (its wait was shorter than the new shard's grid allows) ─────────────
  {
    name: '`for` restarts on the new shard: a moved group\'s first evaluation there starts from no alerts',
    edits: one('src/ruler.ts', 'const result = evalAlertingRule(rule, g.compiled[i] as CompiledAlertRule, g.alerts.get(rule.key) ?? EMPTY, series, ts, {', 'const result = evalAlertingRule(rule, g.compiled[i] as CompiledAlertRule, (g.evaluations === 0 ? EMPTY : g.alerts.get(rule.key) ?? EMPTY), series, ts, {'),
    tests: ['test/robust.test.ts'],
  },
  {
    name: 'a moved group waits four intervals on its new shard before its first evaluation (its pending alerts fire late)',
    edits: one('src/ruler.ts', '    const g = this.newGroup(spec as RuleGroup, now)\n    const keys = new Set(', '    const g = this.newGroup(spec as RuleGroup, now + 4 * spec.intervalMs)\n    const keys = new Set('),
    tests: ['test/robust.test.ts'],
  },
  // ───────────── rule health is durable (D95) ─────────────
  {
    name: 'D95: a tick does not store the health that changed (memory only, the reported bug)',
    edits: one('src/ruler.ts', '        for (const c of chunks) this.putHealth(g, c, (key) => health.get(key) ?? g.rules.get(key))\n', ''),
    tests: ['test/health.test.ts'],
  },
  {
    name: 'D95: the constructor does not read rule_health back',
    edits: one('src/ruler.ts', '    } else {\n      const left: { grp: string; chunk: number }[] = []', '    } else if (false) {\n      const left: { grp: string; chunk: number }[] = []'),
    tests: ['test/health.test.ts'],
  },
  {
    name: 'D95: every evaluation is a change (a row per group per tick)',
    edits: one('src/ruler.ts', 'if (h && !sameHealth(h, g.rules.get(r.key))) chunks.add(', 'if (h) chunks.add('),
    tests: ['test/health.test.ts'],
  },
  {
    name: 'D95: a restored rule keeps its row\'s evaluation time though its group\'s cursor is later',
    edits: one('src/ruler.ts', 'g!.lastEvalMs !== null && g!.lastEvalMs > h.lastEvaluationMs) h.lastEvaluationMs = g!.lastEvalMs', 'g!.lastEvalMs !== null && false) h.lastEvaluationMs = g!.lastEvalMs'),
    tests: ['test/health.test.ts'],
  },
  {
    name: 'D95: memory ahead of storage (health adopted before the transaction commits)',
    edits: one('src/ruler.ts', '    const transitioned = staged.some(', '    for (const [key, h] of health) g.rules.set(key, h)\n    const transitioned = staged.some('),
    tests: ['test/health.test.ts'],
  },
  {
    name: 'D95 (review H-1): a load under a cursor a release before them wrote keeps the rows (a roll forward shows stale health)',
    edits: one('src/ruler.ts', "      this.exec(`DELETE FROM rule_health WHERE tenant = ?`, t)\n", ''),
    tests: ['test/health.test.ts'],
  },
  {
    name: 'D95 (review M3): the heartbeat is not forced after a distrusted load (every restart until the regular heartbeat deletes what this release wrote)',
    edits: one('src/ruler.ts', '(now - this.lastHeartbeatMs < this.cfg.heartbeatMs && this.cursorKeepsHealth && this.cursorCountsSlos)) return', '(now - this.lastHeartbeatMs < this.cfg.heartbeatMs)) return'),
    tests: ['test/health.test.ts'],
  },
  {
    name: 'D95: a save does not rewrite the group\'s health rows (a removed rule\'s entry stays, and comes back with it)',
    edits: one('src/ruler.ts', '          // Rule health as carried over above, at the rules\' new positions; a rule that left loses its entry.\n          this.rewriteHealth(g)\n', ''),
    tests: ['test/health.test.ts'],
  },
  {
    name: 'D95: deleting a group leaves its health rows',
    edits: one('src/ruler.ts', '      this.exec(`DELETE FROM rule_health WHERE tenant = ? AND grp = ?`, this.tenant, name)\n      for (const [key, alerts] of g.alerts) this.dropRuleAlerts', '      for (const [key, alerts] of g.alerts) this.dropRuleAlerts'),
    tests: ['test/health.test.ts'],
  },
  {
    name: 'D95: a save keeps only the health of rules with alerts (a recording rule\'s and a failing rule\'s are lost)',
    edits: one('src/ruler.ts', 'for (const [key, rt] of old.rules) if (kept.has(key)) g.rules.set(key, rt)', 'for (const [key, rt] of old.rules) if (kept.has(key) && old.alerts.has(key)) g.rules.set(key, rt)'),
    tests: ['test/health.test.ts'],
  },
  {
    name: 'D95: a group bundle carries no health',
    edits: one('src/ruler.ts', '    if (health.length > 0) bundle.health = Object.fromEntries(', '    if (false) bundle.health = Object.fromEntries('),
    tests: ['test/health.test.ts'],
  },
  {
    name: 'D95: an imported group ignores the health its bundle carries',
    edits: one('src/ruler.ts', 'const h = keys.has(key) ? readHealthEntry(v) : null', 'const h = keys.has(key) && false ? readHealthEntry(v) : null'),
    tests: ['test/health.test.ts'],
  },
  {
    name: 'D95: an error is kept whole in memory (and cut only when read back from storage)',
    edits: one('src/ruler.ts', 'lastError: error === null ? null : error.slice(0, MAX_ERROR_CHARS),', 'lastError: error,'),
    tests: ['test/health.test.ts'],
  },
  {
    name: 'D95: every rule of a group in one row\'s chunk number (rules past the first chunk are never stored)',
    edits: one('src/ruler.ts', 'chunks.add(Math.floor(i / RULE_HEALTH_CHUNK))', 'chunks.add(0)'),
    tests: ['test/health.test.ts'],
  },
  {
    name: 'D95: loading rule health without naming the tenant',
    edits: one('src/ruler.ts', '`SELECT grp, chunk, body FROM rule_health WHERE tenant = ? ORDER BY grp, chunk`', '`SELECT grp, chunk, body FROM rule_health WHERE tenant = ? OR 1 ORDER BY grp, chunk`'),
    tests: ['test/health.test.ts'],
  },
  {
    name: 'D95: a group\'s last duration is not read back from the cursor',
    edits: one('src/ruler.ts', 'g.lastDurationMs = c[5] ?? null', 'g.lastDurationMs = null'),
    tests: ['test/health.test.ts'],
  },
  {
    name: 'D95: another error message is not a change',
    edits: one('src/health.ts', 'a.health === b.health && errorKey(a.lastError) === errorKey(b.lastError) && a.noData === b.noData', 'a.health === b.health && a.noData === b.noData'),
    tests: ['test/health.test.ts'],
  },
  {
    name: 'D95: data going missing (the no-data flag) is not a change',
    edits: one('src/health.ts', 'a.health === b.health && errorKey(a.lastError) === errorKey(b.lastError) && a.noData === b.noData', 'a.health === b.health && errorKey(a.lastError) === errorKey(b.lastError)'),
    tests: ['test/health.test.ts'],
  },
  {
    name: 'D95: migration 4 is not readable by releases before it (no rollback target)',
    edits: one('src/schema.ts', "name: 'rule health: per-(group, chunk) health and last evaluation',\n      readableFrom: 1,", "name: 'rule health: per-(group, chunk) health and last evaluation',\n      readableFrom: 4,"),
    tests: ['test/compat.test.ts'],
  },
  {
    name: 'D95: the stored body changes shape without a new format version',
    edits: one('src/health.ts', '    rules[key] = { health: h.health, lastError: h.lastError, lastEvaluationMs: h.lastEvaluationMs, lastDurationMs: h.lastDurationMs, noData: h.noData }', '    rules[key] = { health: h.health, lastError: h.lastError, lastEvaluationMs: h.lastEvaluationMs, lastDurationMs: h.lastDurationMs, noData: h.noData, v: 1 } as RuleHealth'),
    tests: ['test/golden.test.ts'],
  },
  // ───────────── review of D95 (H-1 to H-6, and the reviewer's surviving mutants M5, M7, M8, M9, M11, M17) ─────────────
  {
    name: 'D95 (review H-4): an error compared as raw text (a count that moves every tick writes a row every tick)',
    edits: one('src/health.ts', '  if (e === null) return null\n  let k = e.replace(', '  return e\n  let k = e.replace('),
    tests: ['test/health.test.ts'],
  },
  {
    name: 'D95 (review H-2): load reads an entry from any chunk, for any key (no positional check)',
    edits: one('src/ruler.ts', '          if (!inChunk.has(key)) continue\n', ''),
    tests: ['test/health.test.ts'],
  },
  {
    name: 'D95 (review H-2, M9): load reads an entry from any chunk if the group has the rule (the check before the review)',
    edits: one('src/ruler.ts', '          if (!inChunk.has(key)) continue\n', '          if (!g!.rules.has(key)) continue\n'),
    tests: ['test/health.test.ts'],
  },
  {
    name: 'D95 (review H-2, H-6): load leaves rows of gone groups and past a group\'s last chunk',
    edits: one('src/ruler.ts', '      if (left.length > 0) {', '      if (false) {'),
    tests: ['test/health.test.ts'],
  },
  {
    name: 'D95 (review M5): a save keeps the rows past the group\'s new last chunk',
    edits: one('src/ruler.ts', '    this.exec(`DELETE FROM rule_health WHERE tenant = ? AND grp = ? AND chunk >= ?`, this.tenant, g.spec.name, n)\n', ''),
    tests: ['test/health.test.ts'],
  },
  {
    name: 'D95 (review M7): releasing a group keeps its rows',
    edits: one('src/ruler.ts', '      this.exec(`DELETE FROM rule_health WHERE tenant = ? AND grp = ?`, this.tenant, name)\n      for (const r of allRules(g.spec))', '      for (const r of allRules(g.spec))'),
    tests: ['test/health.test.ts'],
  },
  {
    name: 'D95 (review M8): turning the dead-man\'s switch off keeps its row',
    edits: one('src/ruler.ts', '      if (!next.deadman) this.exec(`DELETE FROM rule_health WHERE tenant = ? AND grp = ?`, this.tenant, DEADMAN_GROUP)\n', ''),
    tests: ['test/health.test.ts'],
  },
  {
    name: 'D95 (review M11): a change of the dead-man\'s interval drops its rule\'s health',
    edits: one('src/ruler.ts', '        for (const [key, rt] of have.rules) if (g.rules.has(key)) g.rules.set(key, rt)\n', ''),
    tests: ['test/health.test.ts'],
  },
  {
    name: 'D95 (review M17): a new group keeps the rows of a gone group of the same name',
    edits: one('src/ruler.ts', '          this.exec(`DELETE FROM rule_health WHERE tenant = ? AND grp = ?`, t, spec.name)\n', ''),
    tests: ['test/health.test.ts'],
  },
  {
    name: 'D95 (review M1): the heartbeat writes the cursor without the flag (every load deletes the rows)',
    edits: one('src/ruler.ts', 'groups: {}, ruleHealth: 1, sloCounted: 1 }', 'groups: {} }'),
    tests: ['test/health.test.ts'],
  },
  // ───────────── review of D95, round 2 (R2-1 to R2-3) ─────────────
  {
    name: 'D95 (review R2-1): every number of an error masked (the round-1 form: 429 → 400 is not stored)',
    edits: one('src/health.ts', '  if (e === null) return null\n  let k = e.replace(', "  if (e === null) return null\n  if (e !== '') return e.replace(/[0-9]+/g, '#')\n  let k = e.replace("),
    tests: ['test/health.test.ts'],
  },
  {
    name: 'D95 (review R2-1): the detector and series-cap messages\' counts not masked (a rule over its state limit writes every tick)',
    edits: one('src/health.ts', "if (k.startsWith('state_limit_exceeded: ') || k.startsWith('series_cap_exceeded: ')) {", 'if (false) {'),
    tests: ['test/health.test.ts'],
  },
  {
    name: 'D95 (review R2-2, N2): the distrusted load deletes every tenant\'s rows',
    edits: one('src/ruler.ts', '      this.exec(`DELETE FROM rule_health WHERE tenant = ?`, t)\n    } else {', '      this.exec(`DELETE FROM rule_health WHERE tenant = ? OR 1`, t)\n    } else {'),
    tests: ['test/health.test.ts'],
  },
  {
    name: 'D95 (review R2-3): only a flag of exactly 1 is a flag (a later release\'s raised flag deletes its rows after a rollback)',
    edits: one('src/ruler.ts', "(typeof cursor.ruleHealth === 'number' && cursor.ruleHealth >= 1)", '(cursor.ruleHealth === 1)'),
    tests: ['test/health.test.ts'],
  },
  // ───────────── destinations (README part 17): waiting notifications when the configuration changes ─────────────
  {
    name: 'destinations: a saved config leaves the waiting notifications as they are',
    edits: one("src/notifier.ts", "    const undone = this.settle(bodies, before)\n", "    const undone = new Set<string>()\n    void before\n"),
    tests: ['test/destinations.test.ts'],
  },
  {
    name: 'destinations: another destination in control leaves the waiting notifications as they are until they are due',
    edits: one('src/notifier.ts', 'this.adopt(cfg, own !== null && cfg === null, now)', 'this.cfg = cfg; this.rebuildGroups(this.storedGroups())'),
    tests: ['test/wiring.test.ts'],
  },
  {
    name: 'destinations: a hand-off that brings another destination from control but no news of its own does not set the alarm',
    edits: [
      ...one('src/notifier.ts', 'if (await this.refreshControl(this.now())) await this.rearm(this.now())', 'await this.refreshControl(this.now())'),
      ...one('src/notifier.ts', "      await this.rearm(now)\n      return { status: 'ok', applied: 0 }", "      return { status: 'ok', applied: 0 }"),
    ],
    tests: ['test/wiring.test.ts'],
  },
  {
    name: 'destinations: a pass sends what waited when it began, whatever the settings say meanwhile',
    edits: [
      ...one('src/notifier.ts', "    try {\n      for (const id of ids) {\n        if (this.closing) break\n", "    try {\n    const rows = ids.map((id) => this.exec<OutboxRow>(`SELECT * FROM outbox WHERE tenant = ? AND id = ? AND status = 'pending'`, this.tenant, id)[0])\n    const at = this.cfg\n    for (const row of rows) {\n"),
      ...one('src/notifier.ts', "        const row = this.exec<OutboxRow>(`SELECT * FROM outbox WHERE tenant = ? AND id = ? AND status = 'pending'`, this.tenant, id)[0]\n        const to = row ? byAddress(this.cfg?.receivers", "      const to = row ? byAddress(at?.receivers"),
    ],
    tests: ['test/destinations.test.ts'],
  },
  {
    name: 'destinations: a neighbour that moved up is taken for a replacement (it is notified twice)',
    edits: one("src/notifier.ts", "for (const match of [(a: Integration, b: Integration) => a.key === b.key && sameMessages(a, b), sameMessages, sameDestination]) {", "for (const match of [(a: Integration, b: Integration) => a.key === b.key]) {"),
    tests: ['test/destinations.test.ts'],
  },
  {
    name: 'destinations: an address that moved in the list is not found again',
    edits: one("src/notifier.ts", "        if (to.key !== row.integration) this.exec(`UPDATE outbox SET integration = ? WHERE tenant = ? AND id = ?`, to.key, t, row.id)\n", ""),
    tests: ['test/destinations.test.ts'],
  },
  {
    name: 'destinations: a notification given up on leaves no reason in the history',
    edits: one('src/notifier.ts', "    this.markLog(rows.map((row) => ({ row, failed: [row.last_error ?? this.failing.get(row.url)?.why, why].filter(Boolean).join('; ') })))\n", '    void why\n'),
    tests: ['test/destinations.test.ts'],
  },
  {
    name: 'destinations: a failure is recorded whatever became of the row meanwhile',
    edits: one('src/notifier.ts', "AND status = 'pending' AND url = ?`, t, sent.id, url)[0]", "AND status = 'pending' AND url = ?`, t, sent.id, url)[0] ?? sent"),
    tests: ['test/destinations.test.ts'],
  },
  {
    name: 'destinations: under a config this release cannot use, the alarm is armed for the waiting notifications all the same',
    edits: one('src/notifier.ts', 'at = Math.min(at, this.unusable ? Math.max(this.dueAt(row), now + UNUSABLE_CONFIG_RETRY_MS) : this.dueAt(row))', 'at = Math.min(at, this.dueAt(row))'),
    tests: ['test/destinations.test.ts'],
  },
  {
    name: 'destinations: a notification is sent to an address that nothing can arrive at',
    edits: one('src/notifier.ts', "unreachable === null ? 'pending' : 'dead'", "'pending'"),
    tests: ['test/destinations.test.ts'],
  },
  // ───────────── alarms that fail (README part 18) ─────────────
  {
    name: 'alarms: a notifier alarm that failed is set again without a pause',
    edits: one("src/notifier.ts", "await this.rearm(this.now(), failed ? pause() : undefined)", "await this.rearm(this.now())"),
    tests: ['test/exactly-once.test.ts'],
  },
  {
    name: 'alarms: an alarm that worked does not start the count of failures again',
    edits: one("src/notifier.ts", "this.alarmFailures = failed ? failures : 0", "this.alarmFailures = failures"),
    tests: ['test/exactly-once.test.ts'],
  },
  {
    name: 'alarms: the notifier asks control before it is sure to set the next alarm',
    edits: one("src/notifier.ts", "    try {\n      if (!this.loaded) this.load()\n      await this.refreshControl(now)\n", "    await this.refreshControl(now)\n    try {\n      if (!this.loaded) this.load()\n"),
    tests: ['test/wiring.test.ts'],
  },
  {
    name: 'alarms: after a tick that died, hand-off rows are due at once',
    edits: one('src/ruler.ts', 'else await this.reschedule(now, now + TICK_RETRY_MAX_MS)', 'else await this.reschedule(now)'),
    tests: ['test/exactly-once.test.ts'],
  },
  // ───────────── every answer, and the log line of an unexpected failure (README part 2) ─────────────
  {
    name: 'answers: a cache may keep them',
    edits: one('src/http.ts', "  res.headers.set('Cache-Control', 'no-store')\n", ''),
    tests: ['test/http.test.ts'],
  },
  {
    name: 'answers: an unexpected failure is answered and not logged',
    edits: one('src/http.ts', '  if (status === 500) logUnexpected(route, e)\n', ''),
    tests: ['test/http.test.ts'],
  },
  {
    name: 'answers: the log line prints the message of any error, whatever it quotes',
    edits: one('src/http.ts', 'const known = e instanceof ApiError ||', 'const known = err !== null ||'),
    tests: ['test/http.test.ts'],
  },
  {
    name: 'answers: the log line holds the path as it was sent, not the route',
    edits: one('src/http.ts', "def ? `${def.method} ${def.path}` : 'routing'", '`${req.method} ${url.pathname}`'),
    tests: ['test/http.test.ts'],
  },
  // ───────────── what others put into a message, a link and an export (README parts 2 and 5) ─────────────
  {
    name: "Slack: a message's title is not escaped",
    edits: one("src/payload.ts", "  const title = slackText(beginning(", "  const title = (beginning("),
    tests: ['test/unit.test.ts'],
  },
  {
    name: "Slack: an alert's line is not escaped",
    edits: one("src/payload.ts", "${slackText(beginning(what || name, SLACK_LINE_CHARS, 'line', cut))}", "${beginning(what || name, SLACK_LINE_CHARS, 'line', cut)}"),
    tests: ['test/unit.test.ts'],
  },
  {
    name: "Slack: the receiver's name is not escaped",
    edits: one('src/payload.ts', 'footer: slackText(g.receiver)', 'footer: g.receiver'),
    tests: ['test/unit.test.ts'],
  },
  {
    name: 'Slack: the ampersand is escaped last, so the other two are escaped twice',
    edits: one('src/payload.ts', "s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')", "s.replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/&/g, '&amp;')"),
    tests: ['test/unit.test.ts'],
  },
  {
    name: "export: a name's line break ends the comment it is written in",
    edits: one("src/yaml.ts", "return `# ${escaped(whole(text))}\\n`", "return `# ${whole(text)}\\n`"),
    tests: ['test/yaml.test.ts', 'test/monitors.test.ts'],
  },
  {
    name: 'export: a value keeps the characters that make readers refuse the file',
    edits: one("src/yaml.ts", "return plainOk(s) ? s : escaped(JSON.stringify(whole(s)))", "return plainOk(s) ? s : JSON.stringify(whole(s))"),
    tests: ['test/yaml.test.ts'],
  },
  {
    name: 'export: a text of several lines keeps them too',
    edits: one('src/yaml.ts', 'return lines.every((line) => escaped(line) === line && !/\\s$/.test(line))', 'return lines.every((line) => !/\\s$/.test(line))'),
    tests: ['test/yaml.test.ts'],
  },
  {
    name: 'runbook: the annotation is not checked when a monitor is saved',
    edits: one('src/monitors.ts', "  runbook('annotations.runbook_url', annotations.runbook_url)\n", ''),
    tests: ['test/monitors.test.ts'],
  },
  {
    name: 'runbook: a read passes on whatever the annotation holds as the link',
    edits: one('src/monitors.ts', "runbookUrl: runbookLink(rule.annotations.runbook_url ?? ''),", "runbookUrl: rule.annotations.runbook_url ?? '',"),
    tests: ['test/monitors.test.ts'],
  },
  {
    name: 'runbook: the address may begin with a template',
    edits: one('src/monitors.ts', "/^https?:\\/\\/\\S+$/i.test(v.replace(/\\{\\{.*?\\}\\}/gs, 'x'))", "/^https?:\\/\\/\\S+$/i.test(v.replace(/\\{\\{.*?\\}\\}/gs, (_t, at) => (at === 0 ? 'https://x' : 'x')))"),
    tests: ['test/monitors.test.ts'],
  },
  // ───────────── what one receiver may spend (README part 17) ─────────────
  {
    name: 'destinations: a receiver may have any number of them',
    edits: one('src/amconfig.ts', 'if (list.length > MAX_DESTINATIONS) c.late(', 'if (list.length > 1e9) c.late('),
    tests: ['test/unit.test.ts'],
  },
  {
    name: 'destinations: a stored receiver with more than the limit takes the whole config with it',
    edits: one('src/amconfig.ts', 'if (list.length > MAX_DESTINATIONS) c.late(', 'if (list.length > MAX_DESTINATIONS) c.err('),
    tests: ['test/unit.test.ts'],
  },
  {
    name: 'delivery: a value outside its bounds is saved',
    edits: one('src/amconfig.ts', '  if (ms < min || ms > max) c.late(path, `must be from', '  if (ms < 0) c.late(path, `must be from'),
    tests: ['test/unit.test.ts'],
  },
  {
    name: 'delivery: a stored value outside its bounds is used as it is',
    edits: one('src/amconfig.ts', '  return Math.min(max, Math.max(min, ms))', '  return ms'),
    tests: ['test/unit.test.ts'],
  },
  // ───────────── dryRun, read in one place (README part 2) ─────────────
  {
    name: 'dryRun: a value that is neither true nor false is taken for false',
    edits: one('../contracts/dry-run.ts', "else if (typeof value !== 'boolean') problems.push({ path: name, message: 'dryRun must be true or false', fix: DRY_RUN_FIX })", "else if (typeof value !== 'boolean') given.add(false)"),
    tests: ['test/http.test.ts'],
  },
  {
    name: 'dryRun: another spelling of the name is ignored',
    edits: one('../contracts/dry-run.ts', "if (name.replace(/[^a-z]/gi, '').toLowerCase() !== 'dryrun') continue", "if (name !== 'dryRun') continue"),
    tests: ['test/http.test.ts'],
  },
  {
    name: 'dryRun: true in one place and false in the other makes the change',
    edits: one('../contracts/dry-run.ts', "  if (given.size === 2) problems.push({ path: 'dryRun', message: 'dryRun is given as true and as false', fix: DRY_RUN_FIX })\n", '  if (given.size === 2) given.delete(true)\n'),
    tests: ['test/http.test.ts'],
  },
  {
    name: "dryRun: a DELETE's body is not read",
    edits: one('src/http.ts', 'if (def.dryRun) call.dryRun = dryRunOf(url.searchParams, def.handler === importFile && !call.sendsJson() ? {} : await call.object())', "if (def.dryRun) call.dryRun = dryRunOf(url.searchParams, req.method === 'DELETE' || (def.handler === importFile && !call.sendsJson()) ? {} : await call.object())"),
    tests: ['test/http.test.ts'],
  },
  {
    name: 'dryRun: a body that is not an object is taken for an empty one',
    edits: one('src/http.ts', "if (typeof body !== 'object' || body === null || Array.isArray(body)) throw invalid(", "if (typeof body !== 'object' || body === null || Array.isArray(body)) return {}\n    if (body === undefined) throw invalid("),
    tests: ['test/http.test.ts'],
  },
  {
    name: 'dryRun: a route is a write only if it is not a DELETE',
    edits: one('src/http.ts', "dryRun: method !== 'GET' && scope !== 'monitors:read'", "dryRun: method !== 'GET' && method !== 'DELETE' && scope !== 'monitors:read'"),
    tests: ['test/http.test.ts'],
  },
  // ───────────── where a webhook may point (README part 17, D112) ─────────────
  {
    name: 'addresses: a saved config is not held to the rule',
    edits: one('src/amconfig.ts', 'if (problem) c.late(path, problem.message, problem.shown ? `${problem.fix} ${problem.shown}` : problem.fix)', 'void path'),
    tests: ['test/destinations.test.ts'],
  },
  {
    name: 'addresses: a stored config is held to the rule when it is loaded (one old address takes every notification with it)',
    edits: one('src/amconfig.ts', 'if (problem) c.late(path, problem.message, problem.shown ? `${problem.fix} ${problem.shown}` : problem.fix)', 'if (problem) c.err(path, problem.message, problem.fix)'),
    tests: ['test/destinations.test.ts'],
  },
  {
    name: 'addresses: a stored one that nothing can arrive at is tried like any other',
    edits: one('src/amconfig.ts', "return i.problem && i.problem.kind !== 'unsafe' ?", "return i.problem && i.key === '' ?"),
    tests: ['test/destinations.test.ts'],
  },
  {
    name: 'addresses: a stored http one is no longer sent to',
    edits: one('src/amconfig.ts', "return i.problem && i.problem.kind !== 'unsafe' ?", 'return i.problem ?'),
    tests: ['test/destinations.test.ts'],
  },
  {
    name: "addresses: control's destination is not held to the rule",
    edits: one('src/amconfig.ts', 'url: target.url, problem: webhookUrlProblem(target.url),', 'url: target.url, problem: null,'),
    tests: ['test/destinations.test.ts'],
  },
  {
    name: 'addresses: what is wrong with a stored one is not shown',
    edits: one('src/amconfig.ts', 'problem: addressProblem(i) }', 'problem: null }'),
    tests: ['test/destinations.test.ts'],
  },
  {
    name: 'addresses: redirects are followed',
    edits: one('src/notifier.ts', "        redirect: 'manual',\n", ''),
    tests: ['test/destinations.test.ts'],
  },
  {
    name: 'addresses: a redirect does not count as failed until it was tried again and again',
    edits: one('src/notifier.ts', 'refused: status < 500 && status !== 408', 'refused: status >= 400 && status < 500 && status !== 408'),
    tests: ['test/destinations.test.ts'],
  },
  // ───────────── what a read shows of the config, and what is sent back (README part 17) ─────────────
  {
    name: 'shown: the path of an address is in the answer',
    edits: one('src/amconfig.ts', '`${new URL(url).origin}/`', '`${new URL(url).origin}${new URL(url).pathname}`'),
    tests: ['test/shown.test.ts'],
  },
  {
    name: 'shown: the outbox RPC returns the address itself',
    edits: one('src/notifier.ts', 'url: shownAddress(r.url, marks)', 'url: r.url'),
    tests: ['test/shown.test.ts'],
  },
  {
    name: 'shown: no marks (two addresses on one host look the same, and one sent back takes the first)',
    edits: one("src/amconfig.ts", "${mark === undefined ? '' : `#${mark}${SHORTENED}`}", ""),
    tests: ['test/shown.test.ts'],
  },
  {
    name: 'shown: a mark is made anew at every read',
    edits: one('src/notifier.ts', 'marks.set(url, old.get(url) ?? fresh())', 'marks.set(url, fresh())'),
    tests: ['test/shown.test.ts'],
  },
  {
    name: 'shown: a mark is computed from the address (it can be tried against a guess)',
    edits: one('src/notifier.ts', 'const mark = crypto.randomUUID().slice(0, 8)', "const mark = taken.size.toString(16).padStart(8, '0')"),
    tests: ['test/shown.test.ts'],
  },
  {
    name: 'shown: the value of a field viz does not use is in the answer',
    edits: one('src/amconfig.ts', 'typeof v === fields[k] ? v : SHORTENED', 'typeof v === fields[k] || !(k in fields) ? v : SHORTENED'),
    tests: ['test/shown.test.ts'],
  },
  {
    name: 'shown: a known field of another type is in the answer',
    edits: one('src/amconfig.ts', 'typeof v === fields[k] ? v : SHORTENED', 'k in fields ? v : SHORTENED'),
    tests: ['test/shown.test.ts'],
  },
  {
    name: 'sent back: a shown address is not put back',
    edits: one("src/amconfig.ts", "      if (shown !== undefined) w.url = shown\n", ""),
    tests: ['test/shown.test.ts'],
  },
  {
    name: 'sent back: an address moved to another receiver loses its secret',
    edits: one("src/amconfig.ts", "const known = own.length > 0 || shown !== undefined || says === true ? all : []", "const known = own"),
    tests: ['test/shown.test.ts'],
  },
  {
    name: 'sent back: the secret goes with the place in the list',
    edits: one("src/amconfig.ts", "const all = held.filter((h) => h.url === w.url)", "const all = held"),
    tests: ['test/shown.test.ts'],
  },
  {
    name: 'sent back: a field viz does not use is accepted in silence',
    edits: one("src/amconfig.ts", "if (!Object.hasOwn(fields, k)) c.late(", "if (k === null) c.late("),
    tests: ['test/shown.test.ts'],
  },
  {
    name: 'sent back: a dry run does not know the stored addresses',
    edits: one("src/notifier.ts", "    const next = this.completed(config)\n    return next.ok ?", "    const compiled = compileConfig(config, this.control?.target ?? null)\n    const next = compiled.ok ? { ok: true as const, compiled: compiled.config } : compiled\n    return next.ok ?"),
    tests: ['test/shown.test.ts'],
  },
  {
    name: 'the rule: an IPv4 address is a host name like another',
    edits: one('../contracts/webhook.ts', "host.startsWith('[') || /^\\d+(\\.\\d+){3}$/.test(host)", "host.startsWith('[')"),
    tests: ['test/webhook.test.ts'],
  },
  {
    name: 'the rule: an IPv6 address is a host name like another',
    edits: one('../contracts/webhook.ts', "host.startsWith('[') || /^\\d+(\\.\\d+){3}$/.test(host)", '/^\\d+(\\.\\d+){3}$/.test(host)'),
    tests: ['test/webhook.test.ts'],
  },
  {
    name: 'the rule: a final dot is part of the name (a valid address is refused)',
    edits: one('../contracts/webhook.ts', "url.hostname.replace(/\\.$/, '')", 'url.hostname'),
    tests: ['test/webhook.test.ts'],
  },
  {
    name: 'the rule: reserved and private top-level names are accepted',
    edits: one('../contracts/webhook.ts', 'if (PRIVATE_TLDS.has(tld)) return', 'if (tld === null) return'),
    tests: ['test/webhook.test.ts'],
  },
  {
    name: 'the rule: a name without a dot is accepted',
    edits: one('../contracts/webhook.ts', 'if (labels.length < 2) return', 'if (labels.length < 1) return'),
    tests: ['test/webhook.test.ts'],
  },
  {
    name: 'the rule: a name that is no valid host name is accepted',
    edits: one('../contracts/webhook.ts', 'if (host.length > 253 || !labels.every((l) => LABEL.test(l)) || /^\\d+$/.test(tld)) return', 'if (host.length > 1e9) return'),
    tests: ['test/webhook.test.ts'],
  },
  {
    name: 'the rule: http is accepted',
    edits: one('../contracts/webhook.ts', "if (url.protocol === 'http:') return problem(", "if (url.protocol === 'gopher:') return problem("),
    tests: ['test/webhook.test.ts'],
  },
  {
    name: 'the rule: a password without a user name is accepted',
    edits: one('../contracts/webhook.ts', "if (url.username !== '' || url.password !== '') return", "if (url.username !== '') return"),
    tests: ['test/webhook.test.ts'],
  },
  {
    name: 'the rule: the shortened form viz shows is taken for an address',
    edits: one("../contracts/webhook.ts", "if (value.includes(SHORTENED) || value.toUpperCase()", "if (value === SHORTENED || value.toUpperCase()"),
    tests: ['test/webhook.test.ts'],
  },
  // ───────────── when somebody has been told (README part 19) ─────────────
  {
    name: 'told: a notification counts as told from the moment it is decided',
    edits: one("src/notifier.ts", "const told = open ? open.about.told : last && { ...last, maybe: undefined }", "const told = last && { ...last, maybe: undefined }"),
    tests: ['test/delivery.test.ts'],
  },
  {
    name: 'told: the repeat counts from the decision, not from the acceptance',
    edits: one('src/notifier.ts', 'resolved: union(last.resolved, missed), ts: tick, at }', 'resolved: union(last.resolved, missed), ts: last.ts, at }'),
    tests: ['test/delivery.test.ts'],
  },
  {
    name: 'told: a notification that waits is never decided again',
    edits: one('src/notifier.ts', 'if (o && (o.last.ts === tick || (!stale && due(o.row)))) continue', 'if (o) continue'),
    tests: ['test/delivery.test.ts'],
  },
  {
    name: 'told: a notification that is due is decided again before it is tried',
    edits: one('src/notifier.ts', 'if (o && (o.last.ts === tick || (!stale && due(o.row)))) continue', 'if (o && o.last.ts === tick) continue'),
    tests: ['test/delivery.test.ts', 'test/exactly-once.test.ts', 'test/ack.test.ts'],
  },
  {
    name: 'told: an alert that began again after the tick is missing from what that tick decides',
    edits: one('src/notifier.ts', '    if (open && [...open.last.firing, ...open.about.lists.resolved].some((fp) => received(fp) > tick)) return null\n', ''),
    tests: ['test/delivery.test.ts', 'test/belief.test.ts'],
  },
  {
    name: 'told: a try without an answer counts as not arrived',
    edits: one('src/notifier.ts', 'return unanswered ? { firing: union(', 'return false ? { firing: union('),
    tests: ['test/delivery.test.ts'],
  },
  {
    name: 'told: an object that stops with a request out forgets that it was sent',
    edits: one('src/notifier.ts', 'if (about) this.exec(`UPDATE outbox SET about = ?', 'if (!about) this.exec(`UPDATE outbox SET about = ?'),
    tests: ['test/delivery.test.ts'],
  },
  {
    name: 'told: every notification of a pass that worked counts as sent without an answer',
    edits: one('src/notifier.ts', '      this.mark(this.marked().filter((id) => !ids.includes(id)))\n', ''),
    tests: ['test/delivery.test.ts'],
  },
  {
    name: 'told: a gateway that gave up on the receiver counts as the receiver refusing',
    edits: one("src/notifier.ts", "unanswered: parked || UNANSWERED.has(status),", "unanswered: parked,"),
    tests: ['test/delivery.test.ts'],
  },
  {
    name: 'told: a destination that was away is told the end of what it never heard of',
    edits: one('src/notifier.ts', 'knows.has(fp) || ends.has(fp) === (open !== undefined))', 'knows.has(fp) || open !== undefined || !ends.has(fp))'),
    tests: ['test/delivery.test.ts'],
  },
  {
    name: 'told: and is told it right after it is back',
    edits: one('src/notifier.ts', 'return a.receivedAt <= tick && !firingAsOf(g.route, a, tick) && !knows.has(fp)', 'return a === undefined'),
    tests: ['test/delivery.test.ts'],
  },
  {
    name: 'told: and is told it when nothing else is left to say',
    edits: one('src/notifier.ts', '{ ...told, resolved: settled(), n: open.last.n }', '{ ...told, n: open.last.n }'),
    tests: ['test/delivery.test.ts'],
  },
  {
    name: 'told: an end is told again after the alert was muted for a while',
    edits: one('src/notifier.ts', 'return union((told?.resolved ?? []).filter((fp) => g.members.has(fp) && !fires.has(fp)), over)', 'return over.filter((fp) => !fires.has(fp))'),
    tests: ['test/delivery.test.ts'],
  },
  {
    name: 'told: an end that perhaps arrived is not taken back when the alert fires again',
    edits: one('src/notifier.ts', 'const takenBack = new Set(maybe.resolved)', 'const takenBack = new Set<string>()'),
    tests: ['test/delivery.test.ts', 'test/belief.test.ts'],
  },
  {
    name: 'told: the same notification is replaced at every tick (a new key each time)',
    edits: one('src/notifier.ts', 'if (open && !stale && same(open.last.firing, firing) && same(', "if (open && open.row.status === 'none' && same("),
    tests: ['test/delivery.test.ts'],
  },
  {
    name: 'told: a notification lists an alert that began again as it was before',
    edits: one('src/notifier.ts', ' && !firing.some((fp) => received(fp) > open.last.ts)) {', ') {'),
    tests: ['test/delivery.test.ts'],
  },
  {
    name: 'told: every notification that waits asks its address on its own',
    edits: one("src/notifier.ts", "    return Math.max(row.next_attempt_at, wait)\n", "    return row.attempts < 0 ? wait : row.next_attempt_at\n"),
    tests: ['test/delivery.test.ts'],
  },
  {
    name: 'told: one message that is refused holds up those that were never tried',
    edits: one("src/notifier.ts", "const wait = row.attempts > 0 ? address.next : address.away ? Math.min(address.next, address.at + PROMPT_MS) : 0", "const wait = address.next"),
    tests: ['test/delivery.test.ts'],
  },
  {
    name: 'told: the pause does not grow with the outage',
    edits: one('src/notifier.ts', 'const PATIENCE = 100\n', 'const PATIENCE = Infinity\n'),
    tests: ['test/delivery.test.ts'],
  },
  {
    name: 'told: the pause grows to `max_backoff` at once',
    edits: one('src/notifier.ts', 'const PROMPT_MS = 60_000\n', 'const PROMPT_MS = Infinity\n'),
    tests: ['test/delivery.test.ts'],
  },
  {
    name: 'told: an address that works again keeps its pause',
    edits: one('src/notifier.ts', 'if (this.failing.delete(url)) this.putFailing()', 'void url'),
    tests: ['test/delivery.test.ts'],
  },
  {
    name: 'told: the end of an alert is not kept for a destination that is away',
    edits: one('src/notifier.ts', 'return owed.has(a.fingerprint) ? Math.max(at, end + END_KEPT_MS) : at', 'return at'),
    tests: ['test/delivery.test.ts'],
  },
  {
    name: 'told: an alert that is over is forgotten before its end is decided',
    edits: one('src/notifier.ts', '    this.flush(now)\n    this.fault(', '    this.forget(now)\n    this.flush(now)\n    this.fault('),
    tests: ['test/delivery.test.ts'],
  },
  {
    name: 'told: alerts that are kept take the room of new ones',
    edits: one('src/notifier.ts', "if (kept.length < excess) return { status: 'overloaded', retryAfterMs: 30_000 }", "return { status: 'overloaded', retryAfterMs: 30_000 }"),
    tests: ['test/delivery.test.ts'],
  },
  {
    name: 'told: what waits for an address that failed `max_attempts` times does not say so',
    edits: one('src/notifier.ts', 'if (n + 1 === delivery.maxAttempts) for', 'if (n + 1 < 0) for'),
    tests: ['test/delivery.test.ts'],
  },
  {
    name: 'told: nor does what is decided after that',
    edits: one('src/notifier.ts', '(address && address.n >= cfg.delivery.maxAttempts ? address.why : null)', 'null'),
    tests: ['test/delivery.test.ts'],
  },
  {
    name: 'told: a refusal does not count as failed at once',
    edits: one('src/notifier.ts', 'const lost = refused || attempts >= delivery.maxAttempts', 'const lost = attempts >= delivery.maxAttempts'),
    tests: ['test/notifier.test.ts'],
  },
  {
    name: 'told: what was told stays with the place in the list, not with the address',
    edits: one("src/notifier.ts", "        if (to !== undefined) log[to] = entry\n", "        log[integration] = entry\n"),
    tests: ['test/delivery.test.ts'],
  },
  {
    name: 'told: a key can name two notifications after destinations have moved',
    edits: one('src/notifier.ts', 'receiver, log, n0: Math.max(body.n0 ?? 0, ...Object.values(body.log).map((e) => e.n)) }', 'receiver, log, n0: 0 }'),
    tests: ['test/delivery.test.ts'],
  },
  {
    name: 'told: a receiver that its route no longer names is told all the same',
    edits: one("src/notifier.ts", "if (to && (!word || word.last.firing.length === 0 || this.groups.get(row.gkey)?.route.receiver === row.receiver)) {", "if (to) {"),
    tests: ['test/delivery.test.ts'],
  },
  {
    name: 'told: the pause of an address outlives its removal',
    edits: one("src/notifier.ts", "    for (const url of over) this.failing.delete(url)\n    this.putFailing()\n", ""),
    tests: ['test/delivery.test.ts'],
  },
  {
    name: 'told: old rows: their destination has heard nothing',
    edits: one('src/notifier.ts', 'maybe: { firing: union(last.firing, last.resolved), resolved: [] }, lists:', 'maybe: { firing: [], resolved: [] }, lists:'),
    tests: ['test/delivery.test.ts'],
  },
  {
    name: 'told: old rows: what was given up on stays so although the alert fires',
    edits: one('src/notifier.ts', "const again = open.row.status === 'dead' && ", "const again = open.about.parked && "),
    tests: ['test/delivery.test.ts'],
  },
  {
    name: 'told: old rows: one that was overtaken arrives after the newer one',
    edits: one('src/notifier.ts', 'if (row) this.withdraw(this.exec<Waiting>(', 'if (!row) this.withdraw(this.exec<Waiting>('),
    tests: ['test/delivery.test.ts'],
  },
  {
    name: 'told: old rows: one that belongs to no group is tried without end',
    edits: one('src/notifier.ts', '        if (open || !lost) {', '        if (open || row) {'),
    tests: ['test/delivery.test.ts'],
  },
  {
    name: 'told: old rows: one that belongs to no group and is not tried stays for good',
    edits: one('src/notifier.ts', 'const stale = loose.filter((row) => row.created_at + END_KEPT_MS <= now)', 'const stale = loose.filter((row) => row.id < 0)'),
    tests: ['test/delivery.test.ts'],
  },
  {
    name: 'told: the page says that somebody was told when it was only decided',
    edits: one('src/notifier.ts', 'const told = o ? o.about.told : g.body.log[integration.key]', 'const told = g.body.log[integration.key]'),
    tests: ['test/delivery.test.ts'],
  },
  {
    name: 'told: the page announces a repeat for a destination that something waits for',
    edits: one('src/notifier.ts', 'if (!o) next = Math.min(', 'if (next !== undefined) next = Math.min('),
    tests: ['test/delivery.test.ts'],
  },
  {
    name: 'told: the page does not name the failure of what was not tried itself',
    edits: one('src/notifier.ts', 'const last = address && !(own && own.at >= address.at) ? address : own', 'const last = own'),
    tests: ['test/delivery.test.ts'],
  },
  {
    name: 'told: the page does not say which channel',
    edits: one('src/notifier.ts', 'integration: integration.key, channel: integration.channel, reason: last.why,', 'integration: integration.key, channel: null, reason: last.why,'),
    tests: ['test/delivery.test.ts'],
  },
  {
    name: 'told: a refusing receiver gets the oldest notification again and again, and the others never',
    edits: one('src/notifier.ts', '.sort((a, b) => a.attempts - b.attempts || a.id - b.id)', '.sort((a, b) => a.id - b.id)'),
    tests: ['test/delivery.test.ts'],
  },
  {
    name: 'told: a group that has something to say after a delivery waits for its next tick',
    edits: one('src/notifier.ts', 'undecided.has(g) && this.decide(g, tick, open, inhibited, sent).length > 0', '!undecided'),
    tests: ['test/delivery.test.ts'],
  },
  // ───────────── what one row holds ─────────────
  {
    name: "sizes: an alert is stored with labels of any length",
    edits: one("src/notifier.ts", "const { labels, annotations } = boundAlert(u.labels, u.annotations)", "const { labels, annotations } = u"),
    tests: ['test/sizes.test.ts'],
  },
  {
    name: "sizes: the ruler keeps labels of any length",
    edits: one("src/statemachine.ts", "...boundAlert(labels, annotations, RULER_LABELS_BYTES),", "labels, annotations,"),
    tests: ['test/sizes.test.ts'],
  },
  {
    name: "sizes: a body takes any number of alerts, however long",
    edits: one("src/payload.ts", "    if (bytes > MAX_BODY_BYTES && alerts.length > 0) break\n", ""),
    tests: ['test/sizes.test.ts'],
  },
  {
    name: "sizes: what a body leaves out is not counted",
    edits: one("src/payload.ts", "    truncatedAlerts: all.length - shown.length,\n", "    truncatedAlerts: maxAlerts > 0 ? Math.max(0, all.length - maxAlerts) : 0,\n"),
    tests: ['test/sizes.test.ts'],
  },
  {
    name: "sizes: a line of a Slack message is as long as its text",
    edits: one("src/payload.ts", "const SLACK_LINE_CHARS = 5000", "const SLACK_LINE_CHARS = 5_000_000"),
    tests: ['test/sizes.test.ts'],
  },
  {
    name: "sizes: a message does not say what was shortened",
    edits: one("src/sizes.ts", "  if (cut.length === 0) return { labels, annotations }\n", "  if (cut.length >= 0) return { labels: l.value, annotations: a.value }\n"),
    tests: ['test/sizes.test.ts'],
  },
  {
    name: "sizes: the history does not say it",
    edits: one("src/notifier.ts", "...(tooLong.length > 0 ? { shortened: tooLong } : {})", "...(tooLong.length < 0 ? { shortened: tooLong } : {})"),
    tests: ['test/sizes.test.ts'],
  },
  {
    name: "sizes: the history does not say how many alerts the message only counts",
    edits: one("src/notifier.ts", "...(truncatedAlerts > 0 ? { truncatedAlerts } : {}),", ""),
    tests: ['test/sizes.test.ts'],
  },
  {
    name: "sizes: a character that JSON escapes counts as one byte",
    edits: one("src/sizes.ts", "  if (c < 0x20) return 6\n", "  if (c < 0x20) return 1\n"),
    tests: ['test/sizes.test.ts'],
  },
  {
    name: "sizes: names of labels do not count",
    edits: one("src/sizes.ts", "    if (fixed <= max / 2) break\n    if (x.k === 'alertname') continue\n", "    if (fixed > 0) break\n    if (x.k === 'alertname') continue\n"),
    tests: ['test/sizes.test.ts'],
  },
  {
    name: "sizes: a history has a number of entries, but any size",
    edits: one("src/sizes.ts", "    if (bytes > MAX_HISTORY_BYTES && kept.length > 0) break\n", ""),
    tests: ['test/sizes.test.ts'],
  },
  {
    name: "sizes: the entries that make room are not counted",
    edits: one("src/sizes.ts", "${log.dropped + log.entries.length - kept.length}", "${log.dropped}"),
    tests: ['test/sizes.test.ts'],
  },
  {
    name: "sizes: a hand-off row has 200 updates, however long",
    edits: one("src/sizes.ts", "(chunk.length === most || bytes + n > maxBytes)", "chunk.length === most"),
    tests: ['test/sizes.test.ts'],
  },
  {
    name: "sizes: the numbers of the hand-off rows count updates, not rows",
    edits: one("src/ruler.ts", "    this.handoffNextSeq += rows\n", "    this.handoffNextSeq += 1\n"),
    tests: ['test/sizes.test.ts'],
  },
  {
    name: "sizes: a rule keeps any number of long alerts",
    edits: one("src/statemachine.ts", "if (alertsExceed(result.values(), MAX_RULE_ALERTS_BYTES)) {", "if (alertsExceed(result.values(), Infinity)) {"),
    tests: ['test/sizes.test.ts'],
  },
  {
    name: "sizes: an SLO rule keeps the labels of its series whatever they take",
    edits: one("src/slo.ts", "  if (bytes > MAX_SLO_LABELS_BYTES) {", "  if (bytes > Infinity) {"),
    tests: ['test/sizes.test.ts'],
  },
  {
    name: "sizes: series of an SLO rule that are gone do not make room",
    edits: one("src/slo.ts", "  if (held <= MAX_SLO_LABELS_BYTES) return\n", "  return\n"),
    tests: ['test/sizes.test.ts'],
  },
  // ───────────── destinations that move, redirect, fail or never answer ─────────────
  {
    name: "moves: a notification stays although the settings ask for other messages",
    edits: one("src/notifier.ts", "const to = there && (!from || (link && sameMessages(from, there))) ? there : undefined", "const to = there"),
    tests: ['test/destinations.test.ts'],
  },
  {
    name: "moves: a new link in every message is no reason to decide again",
    edits: one("src/notifier.ts", "const link = !before || before.externalUrl === this.cfg?.externalUrl", "const link = true"),
    tests: ['test/destinations.test.ts'],
  },
  {
    name: "moves: what may have been heard is forgotten when the settings change",
    edits: one("src/notifier.ts", "if (maybe.firing.length + maybe.resolved.length > 0) body.log", "if (maybe.firing.length < 0) body.log"),
    tests: ['test/delivery.test.ts', 'test/destinations.test.ts', 'test/belief.test.ts'],
  },
  {
    name: "moves: what waits is tried when it was due, not when the settings change",
    edits: one("src/notifier.ts", "    this.exec(`UPDATE outbox SET next_attempt_at = ? WHERE tenant = ? AND status = 'pending' AND next_attempt_at > ?`, now, t, now)\n", ""),
    tests: ['test/destinations.test.ts'],
  },
  {
    name: "moves: the pause of an address outlasts a change of the settings",
    edits: one("src/notifier.ts", "    for (const [url, f] of this.failing) this.failing.set(url, { ...f, next: now })\n", ""),
    tests: ['test/destinations.test.ts'],
  },
  {
    name: "memory: a failed read of storage counts as an empty one",
    edits: one("src/notifier.ts", "    if (!this.loaded) this.load()\n    if (this.silencing", "    if (this.silencing"),
    tests: ['test/exactly-once.test.ts'],
  },
  {
    name: "memory: the alarm goes on with it",
    edits: one("src/notifier.ts", "      if (!this.loaded) this.load()\n      await this.refreshControl(now)\n", "      await this.refreshControl(now)\n"),
    tests: ['test/exactly-once.test.ts', 'test/delivery.test.ts'],
  },
  {
    name: "sent back: of several secrets the first is taken",
    edits: one("src/amconfig.ts", "if (secrets.length > 1) c.err(", "if (secrets.length > 99) c.err("),
    tests: ['test/shown.test.ts'],
  },
  {
    name: "sent back: has_secret says what is not stored, and nobody is told",
    edits: one("src/amconfig.ts", "if (fit.length === 0 && says === true) c.err(", "if (fit.length < 0) c.err("),
    tests: ['test/shown.test.ts'],
  },
  {
    name: "the rule: an address may have a fragment",
    edits: one("../contracts/webhook.ts", "if (value.includes('#')) return", "if (value === '#') return"),
    tests: ['test/webhook.test.ts', 'test/shown.test.ts'],
  },
  {
    name: "export: half a character is written as it is",
    edits: one("src/yaml.ts", "s.replace(/\\p{Surrogate}/gu, '\\ufffd')", "s"),
    tests: ['test/yaml.test.ts'],
  },
  {
    name: "redirect: the same message is sent again and again",
    edits: one("src/notifier.ts", "parked ? 'dead' : 'pending', attempts,", "'pending', attempts,"),
    tests: ['test/destinations.test.ts'],
  },
  {
    name: "redirect: the next tick takes it up again",
    edits: one("src/notifier.ts", "this.takenUpAt(open) <= tick", "true"),
    tests: ['test/destinations.test.ts'],
  },
  {
    name: "redirect: a message answered with one counts as not arrived",
    edits: one("src/notifier.ts", "unanswered: parked || UNANSWERED", "unanswered: UNANSWERED"),
    tests: ['test/destinations.test.ts'],
  },
  {
    name: "redirect: it is not sent again when the settings change",
    edits: one("src/notifier.ts", "      if (parked) this.exec(", "      if (parked === null) this.exec("),
    tests: ['test/destinations.test.ts'],
  },
  {
    name: "pause: `max_backoff` holds for as long as an address fails",
    edits: one("src/notifier.ts", "n > delivery.maxAttempts ? Math.max(most, PROMPT_MS) : most", "most"),
    tests: ['test/delivery.test.ts'],
  },
  {
    name: "pause: where nothing answers, a new notification waits as long as the old ones",
    edits: one("src/notifier.ts", "address.away ? Math.min(address.next, address.at + PROMPT_MS) : 0", "address.away ? address.next : 0"),
    tests: ['test/delivery.test.ts'],
  },
  {
    name: "pause: a receiver that cannot take one message is taken for one that is away",
    edits: one("src/notifier.ts", "away: isAway(status),", "away: status >= 500,"),
    tests: ['test/delivery.test.ts'],
  },
  {
    name: "sending: one address after the other",
    edits: one('src/notifier.ts', 'this.out.size + begin.size < DEFAULT', 'this.out.size + begin.size < 1 && 0 < DEFAULT'),
    tests: ['test/delivery.test.ts'],
  },
  {
    name: "sending: a batch that comes again sets no alarm",
    edits: one("src/notifier.ts", "      // A batch that comes again may have been stored by a call that ended before it set the alarm.\n      await this.rearm(now)\n", ""),
    tests: ['test/destinations.test.ts'],
  },
  {
    name: "sending: an alert that came under a config that cannot be used never gets a group",
    edits: one("src/notifier.ts", "if (!endFor(route, a)) this.ungrouped = true", "if (!endFor(route, a)) this.ungrouped = false"),
    tests: ['test/destinations.test.ts'],
  },
  {
    name: "sending: nothing wakes the notifier for it",
    edits: one("src/notifier.ts", "let at = this.unusable && this.alerts.size > 0 ? now + UNUSABLE_CONFIG_RETRY_MS : Infinity", "let at = Infinity"),
    tests: ['test/destinations.test.ts'],
  },
  {
    name: "alarms: one that cannot work out when to come back does not come back",
    edits: one("src/notifier.ts", "          this.alarmFailures = failures\n          await this.ctx.storage.setAlarm(pause())\n          throw e", "          throw e"),
    tests: ['test/destinations.test.ts'],
  },
  {
    name: "inhibition: a source that is a target too inhibits its peers",
    edits: one("src/amconfig.ts", "(side & NO_SOURCE ? any : only)", "(side < 0 ? only : any)"),
    tests: ['test/unit.test.ts'],
  },
  {
    name: "inhibition: the sources are gone over for every target",
    edits: one("src/amconfig.ts", "    indexes.set(n, (index = { any: new Map(), only: new Map() }))\n    list ??= [...sources()]", "    index = { any: new Map(), only: new Map() }\n    list = [...sources()]"),
    tests: ['test/unit.test.ts'],
  },
  {
    name: 'told: the try that makes the address fail for good is not marked itself',
    edits: one('src/notifier.ts', 'if (lost || n + 1 === delivery.maxAttempts) failed.push', 'if (lost) failed.push'),
    tests: ['test/delivery.test.ts'],
  },
  {
    name: 'redirect: it is never taken up again',
    edits: one('src/notifier.ts', 'this.takenUpAt(open) <= tick', '!open.about.parked'),
    tests: ['test/destinations.test.ts'],
  },
  {
    name: 'redirect: nothing wakes the notifier to take it up',
    edits: one('src/notifier.ts', '        if (again > now) at = Math.min(at, again)\n', ''),
    tests: ['test/destinations.test.ts'],
  },
  {
    name: 'redirect: an end waits for as long as a repeat',
    edits: one('src/notifier.ts', 'const every = firing.length > 0 ? g.route.repeatIntervalMs : END_AGAIN_MS\n    return (about.triedAt as number) + (resolved.length > 0 ? Math.min(every, END_AGAIN_MS) : every)', 'return (about.triedAt as number) + g.route.repeatIntervalMs'),
    tests: ['test/destinations.test.ts'],
  },
  {
    name: 'redirect: taken up again although somebody has the alert',
    edits: one('src/notifier.ts', 'again && !(open.about.parked && ended.length === 0 && firing.every((fp) => this.alerts.get(fp)?.ack))', 'again'),
    tests: ['test/destinations.test.ts'],
  },
  {
    name: 'inhibition: a source inhibits after its end',
    edits: one('src/notifier.ts', 'until: a.status === \'resolved\' ? (a.resolvedReceivedAt as number) : Infinity', 'until: Infinity'),
    tests: ['test/notifier.test.ts'],
  },
  {
    name: 'inhibition: a source inhibits before its beginning',
    edits: one('src/amconfig.ts', 'return span && span.from <= at ? span.by : null', 'return span ? span.by : null'),
    tests: ['test/unit.test.ts'],
  },
  {
    name: 'inhibition: the end of a source counts as a time at which it fires',
    edits: one('src/amconfig.ts', '.until > at) hi = mid', '.until >= at) hi = mid'),
    tests: ['test/unit.test.ts'],
  },
  {
    name: 'inhibition: a source that began while another fired is forgotten',
    edits: one('src/amconfig.ts', 'const from = Math.max(s.from, spans.at(-1)?.until ?? -Infinity)\n    if (s.until > from)', 'const from = s.from\n    if (s.from >= (spans.at(-1)?.until ?? -Infinity) && s.until > from)'),
    tests: ['test/unit.test.ts'],
  },
  {
    name: 'stored: an alert is taken from storage as long as it is',
    edits: one('src/notifier.ts', '{ ...a, ...boundAlert(a.labels, a.annotations) }', 'a'),
    tests: ['test/sizes.test.ts'],
  },
  {
    name: 'storage: an answer is recorded in an empty memory',
    edits: one('src/notifier.ts', '    if (!this.loaded) this.load()\n    const t = this.tenant\n    const { why, refused', '    const t = this.tenant\n    const { why, refused'),
    tests: ['test/delivery.test.ts'],
  },
  {
    name: 'storage: an alarm ends with the first address whose answer cannot be stored',
    edits: one('src/notifier.ts', 'while (this.out.size > 0) await new Promise<void>((wake) => (this.wake = wake))', ''),
    tests: ['test/delivery.test.ts'],
  },
  {
    name: 'sending: six addresses at a time',
    edits: one('src/notifier.ts', 'maxDeliveries: 5,', 'maxDeliveries: 6,'),
    tests: ['test/delivery.test.ts'],
  },
  {
    name: 'ends: a group that goes says nothing',
    edits: one('src/notifier.ts', 'if (cfg) this.lastWords(cfg, now)', 'if (!cfg) this.lastWords(cfg!, now)'),
    tests: ['test/destinations.test.ts'],
  },
  {
    name: 'ends: only a group that goes speaks to a destination that the route leaves',
    edits: one('src/notifier.ts', 'speaksTo.get(g.key)?.some((to) => sameDestination(i, to))', 'speaksTo.has(g.key)'),
    tests: ['test/destinations.test.ts'],
  },
  {
    name: 'ends: a request that is out when the groups change counts as not sent',
    edits: one('src/notifier.ts', 'o && sending.has(o.row.id) ?', 'o && !o ?'),
    tests: ['test/destinations.test.ts'],
  },
  {
    name: 'ends: one that waits is told although the alert fires again',
    edits: one('src/notifier.ts', '      if (begun.length > 0) this.takeBackEnds(new Set(begun.map((a) => a.fingerprint)))\n', ''),
    tests: ['test/destinations.test.ts'],
  },
  {
    name: 'ends: one that waits is told although the alert fired again before the change',
    edits: one('src/notifier.ts', '    this.takeBackEnds(new Set([...this.alerts.values()].filter((a) => a.status === \'firing\').map((a) => a.fingerprint)))\n', ''),
    tests: ['test/destinations.test.ts'],
  },
  {
    name: 'sizes: the name of the alert may be left out',
    edits: one('src/sizes.ts', '    if (x.k === \'alertname\') continue\n', ''),
    tests: ['test/sizes.test.ts'],
  },
  {
    name: 'sizes: the series of an SLO that were there last make room first',
    edits: one('src/slo.ts', '(a.seenAt ?? 0) - (b.seenAt ?? 0)', '(b.seenAt ?? 0) - (a.seenAt ?? 0)'),
    tests: ['test/sizes.test.ts'],
  },
  {
    name: 'redirect: an end beside a firing alert waits for as long as a repeat',
    edits: one('src/notifier.ts', 'resolved.length > 0 ? Math.min(every, END_AGAIN_MS) : every', 'every'),
    tests: ['test/destinations.test.ts'],
  },
  {
    name: 'ends: one that comes in the millisecond of a decided tick is dropped while the message waits',
    edits: one('src/notifier.ts', '...o.about.lists.firing, ...o.about.lists.resolved]) out.add(fp)', '...o.about.lists.resolved]) out.add(fp)'),
    tests: ['test/destinations.test.ts'],
  },
  {
    name: 'sizes: stored annotations are read as they are',
    edits: one('src/notifier.ts', '...a, ...boundAlert(a.labels, a.annotations) }', '...a, ...boundAlert(a.labels, a.annotations), annotations: a.annotations }'),
    tests: ['test/sizes.test.ts'],
  },
  {
    name: 'ends: a message of several goes only when all of its alerts fire again',
    edits: one('src/notifier.ts', '.lists.resolved.some((fp) => firing.has(fp))', '.lists.resolved.every((fp) => firing.has(fp))'),
    tests: ['test/destinations.test.ts'],
  },
  {
    name: 'http: a backtest takes any JSON for a body',
    edits: one('src/http.ts', "const body = (await c.object()) as { monitor?: unknown;", "const body = (await c.body()) as { monitor?: unknown;"),
    tests: ['test/http.test.ts'],
  },
  {
    name: 'http: the backtest of a saved monitor takes any JSON for a body',
    edits: one('src/http.ts', "const body = (await c.object()) as { fromMs?: unknown;", "const body = (await c.body()) as { fromMs?: unknown;"),
    tests: ['test/http.test.ts'],
  },
  // ───────────── SLO buckets that hold every event once (README part 21) ─────────────
  {
    name: 'SLO buckets: the cells are not shifted to the evaluation time (a bucket ends up to 15 s before it says)',
    edits: one('src/sli.ts', 'offsetText(call.offsetMs - phaseMs)', 'offsetText(call.offsetMs)'),
    tests: ['test/slo-count.test.ts'],
  },
  {
    name: "SLO buckets: a counter's last sample is looked for no further back than a bucket is wide (samples 90 s apart are lost again)",
    edits: one('src/sli.ts', 'Math.max(LOOKBACK_MS, 3 * bucketMs)', 'bucketMs'),
    tests: ['test/slo-count.test.ts'],
  },
  {
    name: 'SLO buckets: a bucket is one cell (a restart in it loses what was counted before)',
    edits: one('src/sli.ts', 'const MAX_CELL_MS = 15_000', 'const MAX_CELL_MS = 3_600_000'),
    tests: ['test/slo-count.test.ts'],
  },
  {
    name: 'SLO ticks: no bucket is read again (a late sample is never counted, a skipped evaluation leaves a hole)',
    edits: one('src/slo.ts', '  return back < 1 ? ask : {', '  return back < 1e9 ? ask : {'),
    tests: ['test/slo-count.test.ts'],
  },
  {
    name: 'SLO ticks: samples that come later than two minutes are not looked for further back',
    edits: one('src/slo.ts', 'rt.reread = late ?', 'rt.reread = late && !late ?'),
    tests: ['test/slo-count.test.ts'],
  },
  {
    name: 'SLO ticks: a read the engine refused as too large is asked again as it was',
    edits: one('src/slo.ts', 'rt.narrow = Math.min(2, rt.narrow + 1)', 'rt.narrow += 0'),
    tests: ['test/slo-count.test.ts'],
  },
  {
    name: 'SLO buckets: a bucket corrected by a late sample is not corrected in the budget',
    edits: one('src/slo.ts', 'if (had) s.coarse.change(k, b.bad - bad, b.tot - tot)', 'if (had) void bad'),
    tests: ['test/slo-count.test.ts'],
  },
  {
    name: 'SLO rows: an earlier block with a corrected bucket is not written (the correction is lost at the next eviction)',
    edits: one('src/slo.ts', '[...new Set([...changed, current])]', '[current]'),
    tests: ['test/slo-count.test.ts'],
  },
  {
    name: 'SLO status: a rule whose SLI returns no series reads "ok"',
    edits: one('src/slo.ts', "  if (rt.series.size === 0) {\n    status.status = 'no_data'", "  if (rt.series.size === 0) {\n    status.status = 'ok'"),
    tests: ['test/slo-count.test.ts'],
  },
  {
    name: 'SLO status: a source that went silent reads "ok"',
    edits: one('src/slo.ts', '    if (silence) {\n', '    if (silence && silence.length < 0) {\n'),
    tests: ['test/slo-count.test.ts'],
  },
  {
    name: 'SLO status: a pause no longer than those it always makes is taken for silence',
    edits: one('src/slo.ts', 'quiet <= 2 * pause) return still', 'quiet <= 0) return still'),
    tests: ['test/slo-count.test.ts'],
  },
  {
    name: 'SLO coverage: the buckets a window needs are rounded up (one missing minute of five blinds it)',
    edits: one('src/slo.ts', 'Math.max(1, Math.floor(minCoverage * w + 1e-9))', 'Math.max(1, Math.ceil(minCoverage * w - 1e-9))'),
    tests: ['test/slo-count.test.ts'],
  },
  {
    name: 'SLO upgrade: buckets of a release that did not count are kept as they are',
    edits: one('src/ruler.ts', '    if (!this.cursorCountsSlos) this.recountSlos()\n', ''),
    tests: ['test/slo-count.test.ts'],
  },
  {
    name: 'SLO upgrade: a rule is not evaluated while its buckets are read from history again',
    edits: one('src/ruler.ts', 'const wait = () => void (keeps || waiting.add(rule.key))', 'const wait = () => void waiting.add(rule.key)'),
    tests: ['test/slo-count.test.ts'],
  },
  {
    name: 'SLO upgrade: a group that arrives from such a release is not read again',
    edits: one('src/ruler.ts', "r.kind === 'slo' && bundle.sloCounted !== 1 &&", "r.kind === 'slo' && bundle.sloCounted === (0 as never) &&"),
    tests: ['test/slo-count.test.ts'],
  },
  {
    name: 'SLO warm-up: a read the engine refuses for its step points is not cut into smaller ones',
    edits: one('src/history.ts', '  return m ? Math.max(2,', '  return m && m.length === 0 ? Math.max(2,'),
    tests: ['test/slo-count.test.ts'],
  },
  {
    name: 'evaluator: a request for a range is sent as an instant query (no bucket but the last is ever read)',
    edits: one('src/engine.ts', '            range\n              ? call(q, cred,', '            range && r.id === undefined\n              ? call(q, cred,'),
    tests: ['test/wiring.test.ts'],
  },
  {
    name: 'SLO good counts: the newest bucket alone fires an alert (a good count that arrives after the total pages)',
    edits: one('src/slo.ts', 'spec.sli.kind === \'good_total\' && results.some', 'spec.sli.kind === \'error_ratio\' && results.some'),
    tests: ['test/slo-count.test.ts'],
  },
  {
    name: 'SLO good counts: an alert needs only the windows that end a bucket earlier to hold, whatever they hold',
    edits: one('src/slo.ts', 'before[i]?.firing)', 'before[i])'),
    tests: ['test/slo-count.test.ts'],
  },
  {
    name: 'SLO ticks: after refusals a rule never reads more again',
    edits: one('src/slo.ts', '  rt.narrow--\n', ''),
    tests: ['test/slo-count.test.ts'],
  },
  {
    name: 'SLO ticks: a limit that stays is asked against as often as at first',
    edits: one('src/slo.ts', 'tried ? Math.min(WIDEN_MOST, 2 * wait) : wait', 'wait'),
    tests: ['test/slo-count.test.ts'],
  },
  {
    name: 'SLO ticks: what was not read again after a refusal is forgotten',
    edits: one('src/slo.ts', 'Math.max(rt.reread, rereadBase(intervalMs)) + moved)', '0)'),
    tests: ['test/slo-count.test.ts'],
  },
  {
    name: 'SLO ticks: that a rule reads less is not stored',
    edits: one('src/slo.ts', '...(rt.narrow > 0 ? { narrow:', '...(rt.narrow > 9 ? { narrow:'),
    tests: ['test/slo-count.test.ts'],
  },
  {
    name: 'SLO status: nothing says that late samples are not counted',
    edits: one('src/slo.ts', '    ownOnly = rt.narrow > 1', '    ownOnly = rt.narrow > 9'),
    tests: ['test/slo-count.test.ts'],
  },
  {
    name: 'SLO save: an error_ratio is saved without a word about seldom samples',
    edits: one('src/slo.ts', 'if (k === \'error_ratio\') {\n        c.warn', 'if (k === \'error-ratio\') {\n        c.warn'),
    tests: ['test/slo-count.test.ts'],
  },
  {
    name: 'SLO status: silence is forgotten when the events before it have left the window',
    edits: one('src/slo.ts', '  s.silentAt = last\n', ''),
    tests: ['test/slo-count.test.ts'],
  },
  {
    name: 'SLO status: silence is forgotten by an eviction',
    edits: one('src/slo.ts', '...(s.silentAt !== null ? { silent: s.silentAt } : {})', ''),
    tests: ['test/slo-count.test.ts'],
  },
  {
    name: 'SLO upgrade: the read of history is given up after three attempts',
    edits: one('src/ruler.ts', '(keeps ? MAX_REREAD_ATTEMPTS : MAX_WARMUP_ATTEMPTS)', 'MAX_WARMUP_ATTEMPTS'),
    tests: ['test/slo-count.test.ts'],
  },
  {
    name: 'SLO upgrade: the read of history is tried at every tick',
    edits: one('src/ruler.ts', '      if (job.nextAttemptAt && this.now() < job.nextAttemptAt) continue\n', ''),
    tests: ['test/slo-count.test.ts'],
  },
  {
    name: 'SLO buckets: one that was filled in late is not stored in the block before the current one',
    edits: one('src/slo.ts', '        blocks.fine.add(Math.floor(slot / FINE_BLOCK))\n        blocks.coarse', '        blocks.coarse'),
    tests: ['test/slo-count.test.ts'],
  },
  {
    name: 'SLO warm-up: the compliance window\'s buckets end at other times than the evaluation\'s',
    edits: one('src/history.ts', 'coarseExprOf(sli, g.coarseMs, coarseFrom)', 'coarseExprOf(sli, g.coarseMs)'),
    tests: ['test/slo-count.test.ts'],
  },
  {
    name: 'SLO warm-up: the pieces of a read that is cut up are not held against the budget',
    edits: one('src/history.ts', 'if (over(total) || total.queries > MAX_HISTORY_QUERIES) {\n      return `over budget: the engine evaluates', 'if (total.queries < 0) {\n      return `over budget: the engine evaluates'),
    tests: ['test/slo-count.test.ts'],
  },
  {
    name: 'SLO buckets: a bare number after offset is taken for milliseconds',
    edits: one('src/sli.ts', 'Math.round(Number(text) * 1000)', 'Number(text)'),
    tests: ['test/slo-count.test.ts'],
  },
  {
    name: 'SLO status: the pause a record begins with does not count',
    edits: one('src/slo.ts', '  pause = Math.max(pause, known)\n', ''),
    tests: ['test/slo-count.test.ts'],
  },
  {
    name: 'SLO budget: the time it covers does not begin with a bucket that was filled in late',
    edits: one('src/slo.ts', '    rt.firstTs = Math.min(rt.firstTs ?? ts - intervalMs, ts - intervalMs)\n    changed', '    changed'),
    tests: ['test/slo-count.test.ts'],
  },
  {
    name: 'SLO coverage: a share that comes out whole is rounded down by one',
    edits: one('src/slo.ts', 'minCoverage * w + 1e-9', 'minCoverage * w'),
    tests: ['test/slo-count.test.ts'],
  },
  {
    name: 'SLO upgrade: state of a newer release is marked for reading again',
    edits: one('src/ruler.ts', 'if (g.slo.get(r.key)?.unreadable || g.warmup', 'if (g.warmup'),
    tests: ['test/slo-count.test.ts'],
  },
  {
    name: 'SLO good counts: a bucket read only at its own tick counts for ever',
    edits: one('src/slo.ts', '    if (seenOnce) takeOut(rt, g, passed, intervalMs, blocks)\n', ''),
    tests: ['test/slo-count.test.ts'],
  },
  {
    name: 'SLO good counts: a bucket that is taken out stays in the budget',
    edits: one('src/slo.ts', '    s.coarse.change(k, -bad, -tot)\n', ''),
    tests: ['test/slo-count.test.ts'],
  },
  {
    name: 'SLO good counts: that a bucket was taken out is not stored',
    edits: one('src/slo.ts', 'if (!others) s.coarse.set(k, NaN, NaN)\n    blocks.fine.add(Math.floor(slot / FINE_BLOCK))\n', 'if (!others) s.coarse.set(k, NaN, NaN)\n'),
    tests: ['test/slo-count.test.ts'],
  },
  {
    name: 'SLO good counts: a bucket that was taken out is not looked for again',
    edits: one('src/slo.ts', 'if (rt.narrow === 0 && seenOnce && ', 'if (rt.narrow > 9 && seenOnce && '),
    tests: ['test/slo-count.test.ts'],
  },
  {
    name: 'SLO good counts: every bucket read from history is taken out',
    edits: one('src/slo.ts', 'const seenOnce = earlier !== null && spec', 'const seenOnce = spec'),
    tests: ['test/slo-count.test.ts'],
  },
  {
    name: 'SLO ticks: a refused read costs the tick its bucket (nothing shorter is asked for at once)',
    edits: one('src/ruler.ts', 'if (rule.kind !== \'slo\' || !res || res.ok) continue', 'if (rule.kind !== \'slo\' || !res || res.ok || g.gen >= 0) continue'),
    tests: ['test/slo-count.test.ts'],
  },
  {
    name: 'SLO ticks: the read that was refused is asked for once more',
    edits: one('src/slo.ts', 'if (!less.range || less.range.startMs > asked.startMs) return less', 'return less'),
    tests: ['test/slo-count.test.ts'],
  },
  {
    name: 'SLO good counts: a bucket of the compliance window that lost all it held counts as covered',
    edits: one('src/slo.ts', 'if (!others) s.coarse.set(k, NaN, NaN)', 'if (!others) s.coarse.set(k, 0, 0)'),
    tests: ['test/slo-count.test.ts'],
  },
  {
    name: 'sending: while a request is out, nothing else is decided or sent',
    edits: one('src/notifier.ts', 'await this.somethingToDo()', 'while (this.out.size > 0) await new Promise<void>((wake) => (this.wake = wake))'),
    tests: ['test/delivery.test.ts'],
  },
  {
    name: 'sending: a change does not wake an alarm that waits for a request',
    edits: one('src/notifier.ts', '    this.wake()\n    const cur', '    const cur'),
    tests: ['test/delivery.test.ts'],
  },
  {
    name: 'sending: an alarm that waits for a request looks at no time of its own',
    edits: one('src/notifier.ts', 'timer = setTimeout(wake, Math.max(0, wait))', 'timer = setTimeout(wake, 86_400_000)'),
    tests: ['test/delivery.test.ts'],
  },
  {
    name: 'sending: an alarm that waits comes by without a pause for what waits behind the request',
    edits: one('src/notifier.ts', 'undecided.has(g) && this.decide(g, tick, open, inhibited, sent).length > 0', 'undecided.has(g)'),
    tests: ['test/delivery.test.ts'],
  },
  {
    name: 'sending: addresses where nobody answers take every place',
    edits: one('src/notifier.ts', '(this.failing.get(url)?.away ? 1 : 0)', '0'),
    tests: ['test/delivery.test.ts'],
  },
  {
    name: 'sending: an alarm goes on for as long as there is something to send',
    edits: one('src/notifier.ts', 'if (this.now() - now >= DEFAULT_NOTIFIER_LIMITS.alarmRunMs) this.closing = true', ''),
    tests: ['test/delivery.test.ts'],
  },
  {
    name: 'sending: a change while a request is out leaves an alarm for later, and the request may be lost',
    edits: one("src/notifier.ts", "    const at = this.out.size > 0 ? now : Math.max(this.nextAt(now), notBefore)\n", "    const next = this.nextAt(now, this.isDue(now))\n    if (this.out.size > 0) return this.ctx.storage.setAlarm(Math.max(next, notBefore))\n    const at = Math.max(next, notBefore)\n"),
    tests: ['test/delivery.test.ts'],
  },
  {
    name: 'routes: a route that moves in its list begins anew',
    edits: one('src/notifier.ts', 'if (before && cfg) this.carryGroups(before, cfg)', ''),
    tests: ['test/destinations.test.ts'],
  },
  {
    name: 'routes: what waits stays behind when its route moves',
    edits: one('src/notifier.ts', 'if (key !== undefined) this.exec(`UPDATE outbox SET gkey', 'if (key === undefined) this.exec(`UPDATE outbox SET gkey'),
    tests: ['test/destinations.test.ts'],
  },
  {
    name: 'routes: what is left of a route that goes passes for the one that takes its place',
    edits: one('src/notifier.ts', 'for (const key of new Set(moved.values())) if (!moved.has(key)) moved.set(key, `${key} (gone)`)', ''),
    tests: ['test/destinations.test.ts'],
  },
  {
    name: 'routes: a receiver sees the place of a route in its list',
    edits: one('src/notifier.ts', 'name: groupName(route, labels), receiver', 'name: key, receiver'),
    tests: ['test/destinations.test.ts'],
  },
  {
    name: 'routes: a group of an earlier release gets another name when its route moves',
    edits: one('src/notifier.ts', 'to.get(g.route.key) ?? g.body.routeKey, name: nameOf(g)', 'to.get(g.route.key) ?? g.body.routeKey, name: g.body.name ?? key'),
    tests: ['test/destinations.test.ts'],
  },
  {
    name: 'routes: of two routes with the same matchers the one that stands first is taken, whatever its receiver',
    edits: one('src/amconfig.ts', '[(a: Route, b: Route) => a.receiver === b.receiver, () => true]', '[() => true]'),
    tests: ['test/destinations.test.ts'],
  },
  {
    name: 'default: the watchdog goes wherever the routes lead',
    edits: one('src/notifier.ts', 'route.watchdog || !isWatchdog(a)', 'true'),
    tests: ['test/wiring.test.ts'],
  },
  {
    name: 'default: a route that takes every name gets the watchdog too',
    edits: one("src/amconfig.ts", " && lets(m, NO_ALERT) !== true", ""),
    tests: ['test/wiring.test.ts'],
  },
  {
    name: 'default: a route under the one that is named for the watchdog does not get it',
    edits: one('src/amconfig.ts', 'watchdog: (parent?.watchdog ?? false) || matchers', 'watchdog: matchers'),
    tests: ['test/wiring.test.ts'],
  },
  {
    name: "default: a rule of the tenant with the watchdog's name is taken for it",
    edits: one('src/notifier.ts', 'every((g) => g.group === DEADMAN_GROUP)', "every(() => a.labels.alertname === 'DeadMansSwitch')"),
    tests: ['test/wiring.test.ts'],
  },
  {
    name: 'default: everything in one group',
    edits: one('src/amconfig.ts', "route: { receiver: CONTROL_RECEIVER, group_by: ['alertname'] }", 'route: { receiver: CONTROL_RECEIVER }'),
    tests: ['test/wiring.test.ts'],
  },
  {
    name: 'default: who sets a webhook while an alert fires waits for the next hand-off',
    edits: one('src/notifier.ts', '    if (this.asksControl(now)) at = Math.min(at, Math.max(now, this.controlAskedAt + CONTROL_REFRESH_MS))\n', ''),
    tests: ['test/wiring.test.ts'],
  },
  {
    name: 'default: control is asked each minute for as long as an alert fires',
    edits: one('src/notifier.ts', 'a.receivedAt + CONTROL_ASKED_MS > now', 'true'),
    tests: ['test/wiring.test.ts'],
  },
  {
    name: 'default: the one group of an earlier release is not carried over',
    edits: one('src/notifier.ts', 'if (own === null) this.splitDefault()', ''),
    tests: ['test/wiring.test.ts'],
  },
  {
    name: 'default: what waits for the one group of an earlier release counts as told',
    edits: one('src/notifier.ts', 'heard.set(row.integration, {', "heard.set('', {"),
    tests: ['test/wiring.test.ts'],
  },
  {
    name: 'twins: an alert is over with the first rule that no longer has it',
    edits: one('src/notifier.ts', 'const next = rest.find((o) => !o.over)', 'const next = undefined as Holder | undefined'),
    tests: ['test/delivery.test.ts'],
  },
  {
    name: 'twins: an end is held to what was last heard of any rule',
    edits: one('src/notifier.ts', '    if (u.at < me.at) return null\n', '    if (u.at < Math.max(...all.map((o) => o.at))) return null\n'),
    tests: ['test/delivery.test.ts'],
  },
  {
    name: 'twins: an end that an earlier release decided leaves the other rules firing',
    edits: one('src/notifier.ts', "(cur?.status === 'resolved' ? { ...o, over: true } : o)", 'o'),
    tests: ['test/delivery.test.ts'],
  },
  {
    name: 'twins: the rule of an alert that an earlier ruler handed over is not known again',
    edits: one('src/notifier.ts', '(o.generator.key === undefined || key === undefined)', 'false'),
    tests: ['test/delivery.test.ts'],
  },
  {
    name: 'twins: a second rule that fires takes the place of the first',
    edits: one('src/notifier.ts', 'const shown = me !== undefined && me === all[0]', 'const shown = true'),
    tests: ['test/delivery.test.ts'],
  },
  {
    name: 'twins: only the monitor that is shown has the message in its history',
    edits: one('src/notifier.ts', '(a.others ?? []).filter((o) => !o.over || o.at >= a.startsAt)', '(a.others ?? []).filter(() => false)'),
    tests: ['test/delivery.test.ts'],
  },
  {
    name: 'twins: a monitor that was deleted is still named by an alert that it shared',
    edits: one('src/notifier.ts', '...(a.others ? { others: a.others.map((o) => ({ ...o, generator: withoutMonitor(o.generator, gone) })) } : {}),', ''),
    tests: ['test/delivery.test.ts'],
  },
  {
    name: 'told: a monitor says who would hear of it, also while others do',
    edits: one('src/notifier.ts', 'firing.length > 0 ? firing.flatMap((a) => routesOf(cfg, a)) : ', ''),
    tests: ['test/monitors.test.ts'],
  },
  {
    name: 'told: a route by a label that only the series have is not mentioned',
    edits: one('src/amconfig.ts', 'if (known.length < child.matchers.length || mayTakeOthers(child, labels)) return true', 'if (mayTakeOthers(child, labels)) return true'),
    tests: ['test/monitors.test.ts'],
  },
  {
    name: 'told: a route that ends the search is passed',
    edits: one("src/amconfig.ts", "    if (held === 'yes' && !child.continue) return false\n", ""),
    tests: ['test/monitors.test.ts'],
  },
  {
    name: 'told: the routes of monitors that name a receiver count as a way that depends on the series',
    edits: one('src/amconfig.ts', ' || child.matchers.some((m) => m.name === RECEIVER_LABEL && !(m.name in labels))', ''),
    tests: ['test/monitors.test.ts'],
  },
  {
    name: 'removing the notifier config leaves the addresses and their marks',
    edits: one('src/notifier.ts', '        this.marks(null)\n', ''),
    tests: ['test/monitors.test.ts'],
  },
  {
    name: 'a dry run removes the notifier config',
    edits: one('src/notifier.ts', 'if (!dryRun && this.storedConfig() !== null)', 'if (this.storedConfig() !== null)'),
    tests: ['test/monitors.test.ts'],
  },
  {
    name: 'a receiver that a monitor names is removed without a word',
    edits: one('src/http.ts', '!receivers.includes(name)) gone.set', 'false) gone.set'),
    tests: ['test/monitors.test.ts'],
  },
  {
    name: 'a silence of no time is taken for one that is missing, or made',
    edits: one('src/http.ts', 'if (ms === null || ms <= 0) throw', 'if (ms === null) throw'),
    tests: ['test/monitors.test.ts'],
  },
  // ───────────── parts of one group, and ends that nobody told (487–502): D112, after its third review ─────────────
  {
    name: 'parts: the end of one name says `resolved` for the group of an earlier release while another fires',
    edits: one('src/notifier.ts', "this.alsoFires(g, tick, inhibited) ? { ...d, about", "false ? { ...d, about"),
    tests: ['test/wiring.test.ts'],
  },
  {
    name: 'parts: the plain JSON form does not say it',
    edits: one('src/payload.ts', "    idempotencyKey,\n    status: g.fires || ", "    idempotencyKey,\n    status: "),
    tests: ['test/wiring.test.ts'],
  },
  {
    name: "parts: Alertmanager's form does not say it",
    edits: one('src/payload.ts', "    truncatedAlerts: all.length - shown.length,\n    status: g.fires || ", "    truncatedAlerts: all.length - shown.length,\n    status: "),
    tests: ['test/wiring.test.ts'],
  },
  {
    name: 'parts: any group of the receiver keeps it open, also one of another name (the last end says `firing`)',
    edits: one('src/notifier.ts', 'o !== g && o.body.name === name && ', 'o !== g && '),
    tests: ['test/wiring.test.ts'],
  },
  {
    name: 'parts: a message that waits keeps its word of the group when the other one ends or begins again',
    edits: one('src/notifier.ts', "(o.about.also === true) !== this.alsoFires(g, tick, inhibited)", "false"),
    tests: ['test/wiring.test.ts'],
  },
  {
    name: 'split: what a message that was not answered may have told is forgotten',
    edits: one('src/notifier.ts', ', maybe: mayHaveHeard(sending.has(row.id) ? { ...about, unanswered: true } : about) })', ' })'),
    tests: ['test/wiring.test.ts'],
  },
  {
    name: 'split: a message that was being sent when the release changed counts as not arrived',
    edits: one('src/notifier.ts', 'mayHaveHeard(sending.has(row.id) ? { ...about, unanswered: true } : about) })', 'mayHaveHeard(about) })'),
    tests: ['test/wiring.test.ts'],
  },
  {
    name: 'shared: the end of a rule that an earlier release did not write down is dropped (the alert fires for ever)',
    edits: one('src/notifier.ts', 'if (!me && cur.generator.key === undefined && ', 'if (false && cur.generator.key === undefined && '),
    tests: ['test/delivery.test.ts'],
  },
  {
    name: 'shared: and one that is older than what is stored ends it',
    edits: one('src/notifier.ts', ' && u.at >= cur.at) return over', ') return over'),
    tests: ['test/delivery.test.ts'],
  },
  {
    name: 'shared: any end ends the alert of a rule that is known',
    edits: one('src/notifier.ts', 'if (!me && cur.generator.key === undefined && !cur.others', 'if (!me && !cur.others'),
    tests: ['test/delivery.test.ts'],
  },
  {
    name: "twins: the end of the tenant's own `DeadMansSwitch` is told to nobody",
    edits: one('src/notifier.ts', 'route.watchdog ? null : ownEnd(a)', 'null'),
    tests: ['test/wiring.test.ts'],
  },
  {
    name: 'twins: who is named for the watchdog is told that it is over',
    edits: one('src/notifier.ts', 'route.watchdog ? null : ownEnd(a)', 'ownEnd(a)'),
    tests: ['test/wiring.test.ts'],
  },
  {
    name: "twins: the tenant's part is never forgotten (its group stays)",
    edits: one('src/notifier.ts', "filter((a) => a.status === 'resolved' || ownEnd(a))\n    const owed", "filter((a) => a.status === 'resolved')\n    const owed"),
    tests: ['test/wiring.test.ts'],
  },
  {
    name: 'default: a route that names the watchdog by a pattern does not get it',
    edits: one("src/amconfig.ts", "m.equal && lets(m, DEADMAN_ALERT) !== false", "m.equal && m.value.includes(DEADMAN_ALERT) && lets(m, DEADMAN_ALERT) !== false"),
    tests: ['test/wiring.test.ts'],
  },
  {
    name: 'control: one that does not answer is waited for without an end',
    edits: one('src/notifier.ts', 'timer = setTimeout(() => reject(', 'timer = setTimeout(() => void ('),
    tests: ['test/wiring.test.ts'],
  },
  {
    name: 'config: a secret of one character less than the schema says is taken',
    edits: one('src/amconfig.ts', 'cfg.secret.length < MIN_SECRET_CHARS)', 'cfg.secret.length < MIN_SECRET_CHARS - 1)'),
    tests: ['test/http.test.ts'],
  },
  // openapi.json says something else than the service does (docs/test/document.mjs, D124).
  {
    name: 'document: a body over the limit is answered with a status that is nowhere in it',
    edits: one('src/http.ts', "throw new ApiError(413, 'too_large',", "throw new ApiError(414, 'too_large',"),
    tests: ['test/http.test.ts', 'test/monitors.test.ts'],
  },
  {
    name: "document: Prometheus' two paths refuse in the form of the others",
    edits: one('openapi.json', `   "PromForbidden": {\n    "description": "The key lacks the scope this operation needs",\n    "content": {\n     "application/json": {\n      "schema": {\n       "$ref": "#/components/schemas/PromError"`, `   "PromForbidden": {\n    "description": "The key lacks the scope this operation needs",\n    "content": {\n     "application/json": {\n      "schema": {\n       "$ref": "#/components/schemas/Error"`),
    tests: ['test/http.test.ts', 'test/monitors.test.ts'],
  },
  // ───────────── regular expressions in matchers ─────────────
  {
    name: "regex: K and the Kelvin sign are not the same under (?i)",
    edits: one("../contracts/regex.ts", "'Kk\\u212a Ss", "'Ss"),
    tests: ['test/regex.test.ts'],
  },
  {
    name: "regex: no bound on the states",
    edits: one("../contracts/regex.ts", "node.size + 1 > MAX_REGEX_STATES", "node.size + 1 > 1e9"),
    tests: ['test/regex.test.ts'],
  },
  {
    name: "regex: a \")\" too many is passed over",
    edits: one("../contracts/regex.ts", "if (this.at < this.chars.length) throw", "if (this.at < 0) throw"),
    tests: ['test/regex.test.ts'],
  },
  {
    name: "regex: repetitions inside one another are not counted together",
    edits: one("../contracts/regex.ts", "if (node.deep > MAX_REPEAT && times.counted) throw", "if (node.deep < 0) throw"),
    tests: ['test/regex.test.ts'],
  },
  {
    name: "regex: \\s takes in the vertical tab, as in JavaScript",
    edits: one("../contracts/regex.ts", "s: between(['\\t', '\\n'], ['\\f', '\\r']", "s: between(['\\t', '\\r'], ['\\f', '\\r']"),
    tests: ['test/regex.test.ts'],
  },
  {
    name: "regex: $ under (?m) holds only at the end",
    edits: one("../contracts/regex.ts", "return after === EDGE || after === NEWLINE", "return after === EDGE"),
    tests: ['test/regex.test.ts'],
  },
  {
    name: "regex: a text that is named under (?i) is taken in one case only",
    edits: one("../contracts/regex.ts", "n.kind !== 'char' || n.fold", "n.kind !== 'char'"),
    tests: ['test/regex.test.ts'],
  },
  {
    name: "regex: the last of a list of texts is not one of them",
    edits: one("../contracts/regex.ts", "return node.of.every((n) => textsOf(n, out))", "return node.of.slice(0, -1).every((n) => textsOf(n, out))"),
    tests: ['test/regex.test.ts'],
  },
  {
    name: "regex: two sets with one number are one",
    edits: one("../contracts/regex.ts", "        if (i === list.length) return s\n", "        return s\n"),
    tests: ['test/regex.test.ts'],
  },
  {
    name: "regex: what stands before a place does not tell two sets apart",
    edits: [
      { file: "../contracts/regex.ts", find: "if (before[s] !== prev || ", replace: "if (" },
      { file: "../contracts/regex.ts", find: "let hash = prev\n", replace: "let hash = 0\n" },
    ],
    tests: ['test/regex.test.ts'],
  },
  {
    name: "regex: what differs for one set is taken for all",
    edits: one("../contracts/regex.ts", "cell >>> 16 === set ?", "cell !== 0 ?"),
    tests: ['test/regex.test.ts'],
  },
  {
    name: "regex: what most sets do is not looked up",
    edits: one("../contracts/regex.ts", "usual[k] = most\n", "usual[k] = NOWHERE\n"),
    tests: ['test/regex.test.ts'],
  },
  {
    name: "regex: a loop over all characters that the end does not follow takes everything",
    edits: one("../contracts/regex.ts", "((ends[b] as boolean) && op[a] === TAKE", "(op[a] === TAKE"),
    tests: ['test/regex.test.ts'],
  },
  {
    name: "regex: half a pair is a character of its own in a table",
    edits: one("../contracts/regex.ts", "(text.codePointAt(i) as number) : whole(c))", "(text.codePointAt(i) as number) : c)"),
    tests: ['test/regex.test.ts'],
  },
  {
    name: "regex: a table may take any work",
    edits: one("../contracts/regex.ts", "      if (making.looks > maxLooks) return null\n      let alone", "      let alone"),
    tests: ['test/regex.test.ts'],
  },
  {
    name: "regex: and any room",
    edits: one("../contracts/regex.ts", "(s + 1) * count > MAX_TABLE_ENTRIES", "(s + 1) * count < 0"),
    tests: ['test/regex.test.ts'],
  },
  {
    name: "regex: states and a table disagree on a character beside a place",
    edits: one("../contracts/regex.ts", "      before = after\n", ""),
    tests: ['test/regex.test.ts'],
  },
  {
    name: "regex: without a table, states cost no more than a table",
    edits: one("../contracts/regex.ts", "this.weight = nfa.op.length + ", "this.weight = 1 + "),
    tests: ['test/regex.test.ts', 'test/matchers.test.ts'],
  },
  {
    name: "regex: nor do the names in its classes",
    edits: one("../contracts/regex.ts", "nfa.atoms.reduce((n, k) => n + k.named.length, 0)", "0"),
    tests: ['test/regex.test.ts'],
  },
  {
    name: "matchers: an expression without a table costs what one with a table does",
    edits: one("src/matching.ts", "(this.weights.get(name) ?? 0) + p.weight)", "(this.weights.get(name) ?? 0) + 1)"),
    tests: ['test/matchers.test.ts'],
  },
  {
    name: "matchers: characters are counted, and not their bytes",
    edits: one("src/matching.ts", "weight * bytesOf(labelValue(labels, name))", "weight * labelValue(labels, name).length"),
    tests: ['test/matchers.test.ts'],
  },
  {
    name: "matchers: an alert may cost anything",
    edits: one("src/matching.ts", "if (total <= MAX_ALERT_COST) return NONE", "if (total <= Infinity) return NONE"),
    tests: ['test/matchers.test.ts'],
  },
  {
    name: "matchers: of labels of equal cost, the order in the alert decides",
    edits: one("src/matching.ts", " || (a.name < b.name ? -1 : 1))\n  const out", ")\n  const out"),
    tests: ['test/matchers.test.ts'],
  },
  {
    name: "matchers: the dearest label comes first",
    edits: one("src/matching.ts", "a.cost - b.cost ||", "b.cost - a.cost ||"),
    tests: ['test/matchers.test.ts'],
  },
  {
    name: "matchers: the tables of a config have no bound",
    edits: one("src/matching.ts", "this.bytes + read.table.bytes <= MAX_TABLES_BYTES", "read.table.bytes <= MAX_TABLES_BYTES"),
    tests: ['test/matchers.test.ts'],
  },
  {
    name: "matchers: nor have the states of those without one",
    edits: one("src/matching.ts", "if (this.states + states > MAX_STATES) {", "if (states > MAX_STATES) {"),
    tests: ['test/matchers.test.ts'],
  },
  {
    name: "matchers: nor the Unicode categories that are looked up",
    edits: one("src/matching.ts", "if (names.size > MAX_NAMES)", "if (expression.names.size > MAX_NAMES)"),
    tests: ['test/matchers.test.ts'],
  },
  {
    name: "matchers: expressions are read on after one had no room",
    edits: one("src/matching.ts", "    if (this.states + states > MAX_STATES) {\n      this.full = true\n", "    if (this.states + states > MAX_STATES) {\n"),
    tests: ['test/matchers.test.ts'],
  },
  {
    name: "matchers: the answer for one value is the answer for the next",
    edits: one("src/matching.ts", "if (value !== this.value) {", "if (this.value === null) {"),
    tests: ['test/matchers.test.ts'],
  },
  {
    name: "matchers: without an answer, !~ holds",
    edits: one("src/amconfig.ts", "if (left.has(m.name)) return 'unasked'", "if (left.has(m.name)) return m.equal ? 'no' : 'yes'"),
    tests: ['test/matchers.test.ts'],
  },
  {
    name: "matchers: a matcher without an answer outweighs one that says no",
    edits: one("src/amconfig.ts", "    if (one === 'no') return 'no'\n    if (one", "    if (one === 'unasked') return one\n    if (one === 'no') return 'no'\n    if (one"),
    tests: ['test/matchers.test.ts'],
  },
  {
    name: "matchers: a plain matcher that says no is not heard",
    edits: one("src/amconfig.ts", "  for (const m of ms) if (!m.re && holds(m, labels, left) === 'no') return 'no'\n", ""),
    tests: ['test/matchers.test.ts', 'test/notifier.test.ts'],
  },
  {
    name: "matchers: a route that was not asked is taken",
    edits: one("src/amconfig.ts", "if (held === 'yes' || held === 'unread') below(", "if (held !== 'no') below("),
    tests: ['test/matchers.test.ts'],
  },
  {
    name: "matchers: a route that cannot be read is not",
    edits: one("src/amconfig.ts", "if (held === 'yes' || held === 'unread') below(", "if (held === 'yes') below("),
    tests: ['test/matchers.test.ts'],
  },
  {
    name: "matchers: a route that cannot be read ends the search",
    edits: one("src/amconfig.ts", "if (take(child, labels, left, all, missed) !== 'yes') continue", "if (!['yes', 'unread'].includes(take(child, labels, left, all, missed))) continue"),
    tests: ['test/matchers.test.ts'],
  },
  {
    name: "matchers: an alert that comes to nobody for that comes to nobody",
    edits: one("src/amconfig.ts", "return other ? [...all, other] : all", "return all"),
    tests: ['test/matchers.test.ts'],
  },
  {
    name: "matchers: a route without an address is told in place of nobody",
    edits: one("src/amconfig.ts", "would.find((r) => this.sends(r))", "would[0]"),
    tests: ['test/matchers.test.ts'],
  },
  {
    name: "matchers: an alert that somebody hears of is told to one more",
    edits: one("src/amconfig.ts", "if (left.size === 0 || all.some((r) => this.sends(r))) return all", "if (left.size === 0) return all"),
    tests: ['test/matchers.test.ts'],
  },
  {
    name: "matchers: the search for somebody goes on behind a route that holds",
    edits: one("src/amconfig.ts", "      if (held === 'yes' && !child.continue) return null\n", ""),
    tests: ['test/matchers.test.ts'],
  },
  {
    name: "matchers: a route that cannot be read has a group for each alert",
    edits: one("src/amconfig.ts", "groupBy: unread ? NO_NAMES : groupBy,", "groupBy,"),
    tests: ['test/matchers.test.ts'],
  },
  {
    name: "matchers: and so have the routes below it",
    edits: one("src/amconfig.ts", "const unread = (parent?.unread ?? false) || ", "const unread = "),
    tests: ['test/matchers.test.ts'],
  },
  {
    name: "matchers: its one group knows nothing of what its groups have told",
    edits: one("src/notifier.ts", "    this.joinUnread()\n", ""),
    tests: ['test/matchers.test.ts'],
  },
  {
    name: "matchers: a source that may be a target too inhibits its peers",
    edits: one("src/amconfig.ts", "if (side & NO_TARGET) add(index.only, key, s)", "if (!(side & TARGET)) add(index.only, key, s)"),
    tests: ['test/matchers.test.ts'],
  },
  {
    name: "matchers: a target whose source side nobody knows is inhibited by any source",
    edits: one("src/amconfig.ts", "side & NO_SOURCE ? any : only", "side & SOURCE ? only : any"),
    tests: ['test/matchers.test.ts'],
  },
  {
    name: "matchers: nobody is told which labels are not asked about",
    edits: one("src/amconfig.ts", "return [...this.of(labels).missed].map(", "return [...NONE].map("),
    tests: ['test/matchers.test.ts'],
  },
  {
    name: "matchers: nor that a config leaves little room for them",
    edits: one("src/amconfig.ts", "w * LITTLE_ROOM > MAX_ALERT_COST", "w < 0"),
    tests: ['test/matchers.test.ts'],
  },
  {
    name: "groups: a label that is empty counts",
    edits: one("src/amconfig.ts", ".filter(([, v]) => v !== '')", ""),
    tests: ['test/matchers.test.ts'],
  },
  {
    name: "groups: names are not in order",
    edits: one("src/amconfig.ts", "own.filter((n) => names.set.has(n)).sort()", "own.filter((n) => names.set.has(n))"),
    tests: ['test/matchers.test.ts'],
  },
  {
    name: "groups: the names are always gone through in the order of the config",
    edits: one("src/amconfig.ts", "own.length < names.list.length ?", "own.length < 0 ?"),
    tests: ['test/matchers.test.ts'],
  },
  {
    name: "silences: what they cost for one alert has no bound",
    edits: one("src/silencing.ts", "if (missed || spent + cost > MAX_ALERT_COST) {", "if (missed || cost > MAX_ALERT_COST) {"),
    tests: ['test/matchers.test.ts'],
  },
  {
    name: "silences: an expression costs as often as it stands there",
    edits: one("src/silencing.ts", "if (paid.has(re)) return 0\n", ""),
    tests: ['test/matchers.test.ts'],
  },
  {
    name: "silences: one that did not fit lets later ones in",
    edits: one("src/silencing.ts", "if (missed || spent + cost > MAX_ALERT_COST) {", "if (spent + cost > MAX_ALERT_COST) {"),
    tests: ['test/matchers.test.ts'],
  },
  {
    name: "silences: those with plain matchers are left out too",
    edits: one("src/silencing.ts", "      if (s.asking.length > 0) {\n", "      if (missed) return\n      if (s.asking.length > 0) {\n"),
    tests: ['test/matchers.test.ts'],
  },
  {
    name: "silences: the last one made comes first",
    edits: one("src/silencing.ts", "a.updatedAt - b.updatedAt)", "b.updatedAt - a.updatedAt)"),
    tests: ['test/matchers.test.ts'],
  },
  {
    name: "silences: one that has ended goes on taking the room",
    edits: one("src/notifier.ts", "    if (this.silencing.until <= this.now()) this.useSilences()\n", ""),
    tests: ['test/matchers.test.ts'],
  },
  {
    name: "silences: an alert that had no room is not asked again",
    edits: one("src/silencing.ts", "(!known.missed || known.order === this.orders)", "true"),
    tests: ['test/matchers.test.ts'],
  },
  {
    name: "silences: a new one is not asked about alerts that are there",
    edits: one("src/silencing.ts", "known.upTo === this.byNumber.length && ", ""),
    tests: ['test/matchers.test.ts'],
  },
  {
    name: "silences: nobody is told that one was not asked about",
    edits: one("src/silencing.ts", "if ((byte >> b) & 1) missed[8", "if (byte < 0) missed[8"),
    tests: ['test/matchers.test.ts'],
  },
  {
    name: "silences: expressions of deleted ones stay",
    edits: one("src/silencing.ts", "    this.library.keep(new Set(this.order.flatMap((s) => s.asking.map((m) => m.value))))\n", ""),
    tests: ['test/matchers.test.ts'],
  },
  {
    name: "silences: a new one finds room that there is not",
    edits: one("src/notifier.ts", "let room = this.silencing.roomWith(this.silences, now)", "let room = silenceRoom()"),
    tests: ['test/matchers.test.ts'],
  },
  {
    name: "matchers: one bad expression takes the whole stored config with it",
    edits: one("src/amconfig.ts", "this.late(path, re.problem, FIX_REGEX)", "this.err(path, re.problem, FIX_REGEX)"),
    tests: ['test/matchers.test.ts'],
  },
  {
    name: "matchers: nobody is told of a matcher that cannot be read",
    edits: one("src/amconfig.ts", "re.problem === null ? [] : [{ path, message: says(", "path !== null ? [] : [{ path, message: says("),
    tests: ['test/matchers.test.ts'],
  },
  {
    name: "matchers: a silence does not say that it cannot mute",
    edits: one("src/amconfig.ts", "if (m.re && m.re.problem !== null) return says(", "if (m.name === '' && m.re) return says("),
    tests: ['test/matchers.test.ts'],
  },
  {
    name: "matchers: a config may have any number of matchers",
    edits: one("src/amconfig.ts", "if (matchers > MAX_MATCHERS) this.err", "if (matchers < 0) this.err"),
    tests: ['test/matchers.test.ts'],
  },
  {
    name: "matchers: of any length",
    edits: one("src/amconfig.ts", "else if (chars > MAX_MATCHER_CHARS) this.err", "else if (chars < 0) this.err"),
    tests: ['test/matchers.test.ts'],
  },
  {
    name: "matchers: those of inhibitions are not counted",
    edits: one("src/amconfig.ts", "if (isObject(r)) count(r, Object", "if (r === null) count({}, Object"),
    tests: ['test/matchers.test.ts'],
  },
  {
    name: "matchers: everything that is wrong is listed",
    edits: [
      { file: 'src/amconfig.ts', find: '    if (this.errors.length < MAX_ERRORS) this', replace: '    if (this.errors.length < 1e9) this' },
      { file: 'src/amconfig.ts', find: 'return left <= 0 ? errors : ', replace: 'return left <= 0 || left < Infinity ? errors : ' },
    ],
    tests: ['test/matchers.test.ts'],
  },
  {
    name: "matchers: what the release before cannot read is stored",
    edits: one("src/amconfig.ts", "if (STORES_GO_SYNTAX) return null", "if (value !== '') return null"),
    tests: ['test/matchers.test.ts'],
  },
  {
    name: "matchers: and in a silence",
    edits: one("src/amconfig.ts", "const later = m.isRegex ? notYet(m.value) : null", "const later = null as ReturnType<typeof notYet>"),
    tests: ['test/matchers.test.ts'],
  },
  {
    name: "matchers: what the release before reads as something else is stored",
    edits: one("src/amconfig.ts", "let form = new Expression(value).goOnly", "let form: string | null = null"),
    tests: ['test/matchers.test.ts'],
  },
  {
    name: "told: a route without an answer hides those after it",
    edits: one("src/amconfig.ts", "if (held === 'yes' && !child.continue) return false\n", "if (!child.continue) return false\n"),
    tests: ['test/matchers.test.ts', 'test/shown.test.ts'],
  },
  {
    name: "default: nobody knows whether a route names the watchdog, so it does not",
    edits: one("src/amconfig.ts", "lets(m, DEADMAN_ALERT) !== false", "lets(m, DEADMAN_ALERT) === true"),
    tests: ['test/matchers.test.ts'],
  },
  {
    name: "secrets: a receiver with too many destinations is refused",
    edits: one("src/amconfig.ts", "    if (hooks.length > MAX_DESTINATIONS) return\n", ""),
    tests: ['test/shown.test.ts'],
  },
  {
    name: "silences: one that can be read at last does not mute what was there before",
    edits: one("src/silencing.ts", "    if (!same) this.kept = new WeakMap()\n", ""),
    tests: ['test/matchers.test.ts'],
  },
  {
    name: "groups: what may have been heard is lost when they are joined",
    edits: one("src/notifier.ts", "            if (e.maybe) add(all.maybe as Heard, e.maybe)\n", ""),
    tests: ['test/matchers.test.ts'],
  },
  {
    name: "groups: the joined one counts its notifications from the beginning",
    edits: one("src/notifier.ts", "          last = Math.max(last, n0)\n", ""),
    tests: ['test/matchers.test.ts'],
  },
  {
    name: "groups: the joined one is as old as the last of them",
    edits: one("src/notifier.ts", "(b.anchor < a.anchor ? b : a)", "(b.anchor > a.anchor ? b : a)"),
    tests: ['test/matchers.test.ts'],
  },
  {
    name: "groups: the time of the last message is lost when they are joined",
    edits: one("src/notifier.ts", "            if (e.at !== undefined) all.at = Math.max(all.at ?? 0, e.at)\n", ""),
    tests: ['test/matchers.test.ts'],
  },
  {
    name: "matchers: every label that is too long is named, whether a route was left out or not",
    edits: one("src/amconfig.ts", "return [...this.of(labels).missed].map(", "return [...unasked(labels, this.patterns.weights)].map("),
    tests: ['test/matchers.test.ts'],
  },
  {
    name: "matchers: what was passed over below a route taken in place of nobody is not named",
    edits: one("src/amconfig.ts", "        for (const label of passed) missed.add(label)\n", ""),
    tests: ['test/matchers.test.ts'],
  },
  {
    name: "matchers: a label that only inhibitions ask about is said to take no route",
    edits: one("src/amconfig.ts", "byRoutes.has(name) ?", "name !== '' ?"),
    tests: ['test/matchers.test.ts'],
  },
  {
    name: "tables: one that has no room is made each time",
    edits: one("src/matching.ts", "(!read.made || this.bytes + read.made.bytes <= MAX_TABLES_BYTES)", "read.made?.bytes !== Infinity"),
    tests: ['test/matchers.test.ts'],
  },
  {
    name: "tables: one that had no room never has any",
    edits: one("src/matching.ts", "(!read.made || this.bytes + read.made.bytes <= MAX_TABLES_BYTES)", "!read.made"),
    tests: ['test/matchers.test.ts'],
  },
  {
    name: "silences: which ones an alert missed is forgotten after each read",
    edits: one("src/silencing.ts", "(!known.missed || known.order === this.orders)", "!known.missed"),
    tests: ['test/matchers.test.ts'],
  },
  {
    name: "a dry run of a config fails when the notifier object still runs the release before, which has no notes",
    edits: one("src/http.ts", "...(r.notes ?? [])", "...r.notes"),
    tests: ['test/compat.test.ts'],
  },
  {
    name: "a config is saved and the answer is a 500 when the notifier object still runs the release before",
    edits: one("src/http.ts", "...(now.notes ?? [])", "...now.notes"),
    tests: ['test/compat.test.ts'],
  },
]
if (process.argv.includes('--check')) (await import('../../deploy/ci/mutants-check.cjs')).default(source, MUTANTS.map((m) => ({ name: m.name, edits: m.edits.map((e) => [e.file, e.find, e.replace]) })))

const hasGo = spawnSync('go', ['version'], { encoding: 'utf8' }).status === 0

/**
 * A throw-away copy of the component and of what it imports from its siblings, at the same
 * relative paths; node_modules is linked (read only). Mutants are applied here and only here.
 */
function makeCopy() {
  const base = process.env.VIZ_SCRATCH ?? tmpdir()
  mkdirSync(base, { recursive: true })
  const dir = mkdtempSync(join(base, 'ruler-mutants-'))
  // control/src and dashboard/src: the tests bind control's real Tenant object (test/harness.ts), which imports the dashboard
  // package and shard/src (its ops settings import `DERIVED_SIGNALS` from shard/src/pool.ts).
  // engine/: the module and the block writer behind `test/metrics.ts`. docs/ and e2e/: /openapi.json, which `test/api.ts` holds every answer to. Without one of these the unmutated tests fail, and say so.
  for (const d of ['contracts', 'edge/src', 'anomaly/src', 'control/src', 'control/openapi.json', 'dashboard/src', 'shard/src', 'engine/wasm-query/js', 'engine/wasm/test/vzb1.ts', 'docs/lib', 'docs/test/document.mjs', 'e2e/lib']) if (existsSync(join(repo, d))) cpSync(join(repo, d), join(dir, d), { recursive: true })
  const skip = new Set(['node_modules', '.capture', '.wrangler'].map((d) => join(source, d)))
  cpSync(source, join(dir, 'ruler'), { recursive: true, filter: (p) => ![...skip].some((s) => p === s || p.startsWith(`${s}/`)) })
  symlinkSync(join(source, 'node_modules'), join(dir, 'ruler', 'node_modules'), 'dir')
  return dir
}
const copy = process.argv.includes('--list') ? null : makeCopy()
/** Where the tests run: the copy. */
const root = copy ? join(copy, 'ruler') : source

/**
 * A command under a time limit. coreutils `timeout` signals its whole process group, workerd included, so one that hangs leaves
 * nothing running; it exits with 124 then, or 137 when it had to use SIGKILL.
 */
const LIMIT_S = Number(process.env.MUTANT_TIMEOUT_S ?? 600)
function limited(cmd, args, env = process.env) {
  const r = spawnSync('timeout', ['-k', '10', String(LIMIT_S), cmd, ...args], { cwd: root, encoding: 'utf8', maxBuffer: 64 << 20, env })
  return { ...r, late: r.status === 124 || r.status === 137 }
}

/** `npm run independent`: killed when a Go check fails (or the capture itself fails). */
function runIndependent() {
  const r = limited('npm', ['run', 'independent'], { ...process.env, GOTOOLCHAIN: 'local' })
  const out = (r.stdout ?? '') + (r.stderr ?? '')
  const failed = [...new Set([...out.matchAll(/^\s*--- FAIL: (\S+)/gm)].map((m) => `tools/promcheck > ${m[1]}`))]
  const reasons = [...out.matchAll(/^\s+check_test\.go:\d+: (.*)$/gm)].map((m) => m[1]).filter((x) => !/^(read|checked|upstream|.*identical as read)/.test(x))
  const broken = r.status !== 0 && failed.length === 0 ? ['the capture or the build failed before any Go check ran'] : []
  return { code: r.status, late: r.late, failed: failed.map((f, i) => (i === 0 && reasons[0] ? `${f} (${reasons[0].slice(0, 140)})` : f)), broken, out }
}

function run(tests) {
  const dir = mkdtempSync(join(tmpdir(), 'viz-mutant-'))
  const report = join(dir, 'report.json')
  try {
    // A module cache of this run's own (AGENTS.md, Shared machine): node_modules is a link to the
    // shared tree's, whose cache could otherwise serve the previous mutant's transformed code.
    const r = limited('npx', ['vitest', 'run', '--maxWorkers=2', '--reporter=json', `--outputFile=${report}`, `--fsModuleCachePath=${join(dir, 'module-cache')}`, ...tests])
    // Only a failing test counts as a kill. A file that did not even load says the mutant
    // broke the build, which proves nothing about the tests: it is reported, not counted.
    let failed = []
    let broken = []
    try {
      const j = JSON.parse(readFileSync(report, 'utf8'))
      for (const f of j.testResults) {
        if (f.status === 'failed' && f.assertionResults.length === 0) broken.push(`${f.name.slice(root.length + 1)}: ${(f.message ?? '').split('\n')[0].slice(0, 160)}`)
        for (const a of f.assertionResults) if (a.status === 'failed') failed.push(`${f.name.slice(root.length + 1)} > ${a.fullName}`)
      }
    } catch {
      failed = []
      broken = ['no JSON report']
    }
    return { code: r.status, late: r.late, failed, broken, out: (r.stdout ?? '') + (r.stderr ?? '') }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

if (process.argv.includes('--list')) {
  MUTANTS.forEach((m, i) => console.log(`${i + 1}. ${m.name}`))
  process.exit(0)
}

const only = process.argv.slice(2).map(Number).filter((n) => n > 0)
let bad = 0
let killed = 0
/** Every shared-tree file a mutant edits, as it was before the run: checked unchanged at the end. */
const sharedAtStart = new Map()
for (const m of MUTANTS) for (const e of m.edits) if (!sharedAtStart.has(e.file)) sharedAtStart.set(e.file, readFileSync(join(source, e.file), 'utf8'))
{
  // The chosen mutants' tests must pass before the first of them: one that fails anyway, or cannot start, says nothing about any.
  const chosen = MUTANTS.filter((_, i) => only.length === 0 || only.includes(i + 1))
  const files = [...new Set(chosen.filter((m) => !m.independent).flatMap((m) => m.tests))]
  const runs = [files.length ? run(files) : null, hasGo && chosen.some((m) => m.independent) ? runIndependent() : null]
  const failing = runs.find((r) => r && r.code !== 0)
  if (failing) {
    if (copy) rmSync(copy, { recursive: true, force: true })
    console.error(`the unmutated tests fail:\n${[...failing.broken, ...failing.failed].slice(0, 8).join('\n')}\n${failing.out.split('\n').filter((l) => /[Ee]rror|not found/.test(l)).slice(0, 4).join('\n')}`)
    process.exit(2)
  }
}
for (const [i, m] of MUTANTS.entries()) {
  if (only.length > 0 && !only.includes(i + 1)) continue
  const originals = new Map()
  for (const e of m.edits) if (!originals.has(e.file)) originals.set(e.file, readFileSync(join(root, e.file), 'utf8'))
  const texts = new Map(originals)
  if (m.independent && !hasGo) {
    console.log(`${i + 1}. SKIPPED  ${m.name} (no Go toolchain: the independent readers cannot run)`)
    bad++
    continue
  }
  let stale = null
  for (const e of m.edits) {
    const text = texts.get(e.file)
    const count = text.split(e.find).length - 1
    if (count !== 1) {
      stale = `pattern found ${count} times in ${e.file}: ${JSON.stringify(e.find.slice(0, 80))}`
      break
    }
    texts.set(e.file, text.replace(e.find, () => e.replace))
  }
  if (stale) {
    console.log(`${i + 1}. NOT APPLIED  ${m.name}\n      ${stale}`)
    bad++
    continue
  }
  let r
  try {
    for (const [file, text] of texts) writeFileSync(join(root, file), text)
    r = m.independent ? runIndependent() : run(m.tests)
  } finally {
    for (const [file, text] of originals) writeFileSync(join(root, file), text)
  }
  const dead = r.code !== 0 && !r.late && r.failed.length > 0
  if (dead) killed++
  else bad++
  console.log(`${i + 1}. ${dead ? 'KILLED  ' : r.late ? 'NO RESULT' : 'SURVIVED'} ${m.name}${r.late ? ` (stopped after ${LIMIT_S} s)` : ''}`)
  for (const f of r.failed.slice(0, 3)) console.log(`      by: ${f}`)
  if (r.failed.length > 3) console.log(`      ... and ${r.failed.length - 3} more`)
  for (const b of r.broken) console.log(`      did not load: ${b}`)
  if (!dead) console.log(r.out.split('\n').slice(-25).join('\n'))
}
const total = only.length || MUTANTS.length
if (copy) rmSync(copy, { recursive: true, force: true })
let touched = 0
for (const [file, text] of sharedAtStart) {
  if (readFileSync(join(source, file), 'utf8') !== text) {
    // Someone else changed it meanwhile, or a bug wrote here: either way, say so.
    console.log(`shared tree: ${file} changed during the run (this script never writes there; check who did)`)
    touched++
  }
}
console.log(`\n${killed} killed, ${bad} survived, not applied or without a result, of ${total}; mutants applied in a scratch copy, deleted; shared tree ${touched === 0 ? 'unchanged' : `changed in ${touched} file(s)`}`)
process.exit(bad === 0 && touched === 0 ? 0 : 1)
