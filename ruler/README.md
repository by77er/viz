# Ruler

Prometheus-style rule evaluation, Alertmanager-style notification and the monitors API for
viz (design §7, decision D7). Three Durable Object classes and one Worker:

- **`Ruler`**, one per tenant rule shard, named `<tenant>/<n>`. Holds rule groups, evaluates
  each group with one batch call to the engine per tick, owns alert state, hands alert
  transitions to the notifier, keeps each monitor's transition history. Evaluates anomaly
  rules (part 8) with the detectors of `anomaly/` and keeps their state per (rule, series), and
  SLO burn-rate rules (part 10) from per-series bucket rings; warms new rules of both kinds from
  history (part 11) and backtests every kind (part 12).
- **`Notifier`**, one per tenant, named `<tenant>`. Routing tree, grouping timers,
  inhibition, silences, acknowledgements, a transactional outbox to webhook and Slack
  receivers with HMAC-signed requests, and each monitor's notification history.
- **`RulerIndex`**, 16 objects named `index/<k>`: the registry of ruler shards the cron
  sweeper walks, and each tenant's shard count.
- **The Worker** (`src/index.ts`): the HTTP API (`src/http.ts`) and the Cron Trigger
  `scheduled()` that runs `sweep()`.

The ruler takes the engine as injected interfaces (`BatchEvaluator`, `RangeEvaluator`,
`Validator`). **In production they are viz-query's Prometheus HTTP API** over the `QUERY`
service binding, with a service key the tenant's control plane issues; recording rules go to
viz-ingest's `RecordedSamples` entrypoint over the `SINK` service binding, with no key (part 15,
decisions D45 and D52); and notifications go to the destination set in control (part 9, decision
D39). The measurements of parts 1–8 were produced against scripted
fakes, so they are **ruler overhead only**; part 9's trial is the first run on Cloudflare
(`deploy/README.md`, "Trial 2").

| File | Contents |
|---|---|
| `contracts-proposal/rules.ts` | Copy of the adopted `contracts/rules.ts` (identical, checked with `diff`) |
| `contracts-proposal/rules.v2.ts` | **The proposed contract changes**, as a typed diff over the copy (see "Contract issues") |
| `src/statemachine.ts` | The alert state machine as one pure function, used by live ticks and by backtests; no-data policies; recording-rule samples; `ALERTS` definition |
| `src/ruler.ts` | `Ruler`: storage, scheduling, batched tick, hand-off outbox, timelines, backtest, group export/import/release, health, dead-man's switch |
| `src/evaluator.ts` | The single-call → batch adapter; the permissive `Validator` stand-in |
| `src/engine.ts` | Production engine: viz-query's HTTP API (`/query`, `/query_range`, `/plan`) behind one gate per object (one call in flight) |
| `src/credential.ts` | The shard's service key from control (`contracts/control.ts` `serviceKey`): stored, refreshed, never shown |
| `src/recorded.ts` | Production sink: viz-ingest's `RecordedSamples` entrypoint (contracts/ingest.ts): refusals handled as the contract says, `too_large` split by whole batches, the Remote Write fallback (part 15) |
| `src/remote.ts` | Remote Write 1.0 to viz-ingest (protobuf + snappy encoder): the sink's fallback for one release, and the sink of a config without `SINK` |
| `src/backtest.ts` | `trackIntervals`: any rule's per-step result through `evalAlertingRule`, as intervals with the annotations each alert entered with; summary, resolution note |
| `src/slo.ts` | SLO rules (part 10): the `slo` block, defaults, the per-tick expression, the bucket rings with block-cached window sums, one evaluation (pure), the sentence, the stored rows |
| `src/history.ts` | Parts 11–14: warm-ups and backtests of every kind read in planned, memory-sized windows (`streamHistory`), the memory and CPU models, the budgets (pure apart from the engine calls) |
| `src/notifier.ts` | `Notifier`: grouping, flush decisions, acknowledge, silences with undo, outbox, signing, delivery, notification log |
| `src/amconfig.ts` | Notifier config validation, routing, matchers, inhibition, silence matching, secret redaction (pure) |
| `src/matching.ts` | The regular expressions of one notifier's matchers (`contracts/regex.ts`): who has a table, and which labels of an alert they are asked about (D142) |
| `src/silencing.ts` | Which silences hold for an alert, and why one does not mute what it names (D142) |
| `src/http.ts` | The HTTP API: routes, auth through edge's verifier, Prometheus-compatible reads, monitors, groups, rule files, backtest, placement and shard moves |
| `src/monitors.ts` | Monitor document → alerting or anomaly rule, error paths in the monitor's own field names, views, history merge (pure) |
| `src/anomaly.ts` | Anomaly rules (part 8): the `anomaly` block, defaults and the detector guide, one evaluation (pure), the stored form of detector state (version 1, and which version a tick writes) |
| `src/anomalystore.ts` | Version 2 of the stored form (part 8, D60): robust z and seasonal windows as Float64 ring blocks on the interval grid; the rows a tick writes, and reading them back (pure) |
| `src/health.ts` | Part 16 (D95): the stored form of rule health (`rule_health`, `store.rule-health`), what counts as a change, reading it back (pure) |
| `src/registry.ts` | `RulerIndex` and `sweep()` |
| `src/sizes.ts` | Part 20: what one row may hold, and how what is too long is shortened, left out and named (pure) |
| `src/schema.ts` | The three classes' storage as versioned migrations, and `FORMATS`: the version of everything the ruler writes for other releases; the version gate of `store.anomaly-state` (`ANOMALY_STATE_WRITE`) and the versions it reads |
| `src/placement.ts` | Jump-hash assignment of groups to shards (pure) |
| `src/signature.ts` | `X-Viz-Signature` HMAC-SHA256 signing and a reference verifier |
| `src/yaml.ts`, `src/rulefile.ts` | Subset YAML parser and emitter; rule-file import/export |
| `src/rules.ts`, `src/template.ts`, `src/classify.ts`, `src/payload.ts` | Rule-file validation; template subset; cost classification; webhook and Slack bodies |
| `openapi.json` | OpenAPI 3.1 description of every route (checked against `ROUTES` by `test/http.test.ts`) |
| `tools/promcheck/` | Go: Prometheus' own code reading what the ruler writes (see parts 2 and 5) |
| `tools/anomaly-default/` | The evidence for the default anomaly window (part 8, D33): held-out NAB at a fixed window (`nab-window.ts`), SMD post hoc on a scratch copy of `anomaly/` (`smd-window.sh`, `smd-window.patch`), and their output (`out/`) |
| `test/fixtures/anomaly/` | Anomaly rules as the release before the 2026-11-19 defaults stored them (the upgrade tests) |
| `test/harness.ts` | The test worker: the classes with clock, evaluators, sink, receiver and crash points overridden; `FakeQuery` and `FakeIngest` entrypoints (edge's real `authenticate`, tenant from the key), `FakeRecordedSamples` (viz-ingest's entrypoint as a caller sees it: caller from `props`, tenant and batch ids validated, one value per series and time) and control's real `Tenant` for the production wiring |
| `test/anomaly.bench.ts`, `vitest.measure.config.ts` | Anomaly rule measurements in workerd (`npm run bench:anomaly`; case D, version 1 against version 2 of the stored state); the config adds `HOST`, which reads workerd's CPU time, its resident memory and the load average in Node |
| `test/slo.bench.ts` | SLO tick, warm-up and 7-day backtest measurements in workerd (`npm run bench:history`) |
| `test/cpu.bench.ts`, `test/memory.bench.ts` | Calibration of the CPU model (µs per point by rule kind, and per point parsed) and of the memory model (bytes per point held) |
| `scripts/mutants.mjs` | Mutation checks, applied to a scratch copy |

`wrangler.jsonc` is the production shape, from which `deploy/configure.mjs` generates the
deployed config: bindings `RULER`, `NOTIFIER`, `RULER_INDEX`, `CONFIG` (edge's API-key KV
namespace, by edge's placeholder id; never the unrelated account namespace also called
`CONFIG`), `QUERY` (viz-query), `SINK` (viz-ingest's `RecordedSamples` entrypoint, `props: {
caller: "viz-ruler" }`) and `INGEST` (viz-ingest, Remote Write: the fallback) service bindings, `TENANT` (control's
`Tenant` object by `script_name`), the cron `*/15 * * * *`, and the compatibility flag
`global_fetch_strictly_public` (webhooks always leave over the public internet). It is deployed
after viz-control, viz-query and viz-ingest and before viz-mcp and viz-gateway
(`deploy/workers.json`). Tests run against `wrangler.test.jsonc`, which binds the subclasses in
`test/harness.ts`, the fake query and ingest services (and the entrypoint as `SINK`, an ingest
release without it as `OLD_SINK`, and the entrypoint for another caller as `OTHER_SINK`), and
control's real `Tenant`.

## What is implemented

The seven parts of the earlier task, in order, then anomaly rules (part 8), then what was there before.

### 1. Batch evaluation

`BatchEvaluator.evaluate(requests[]) → results[]` (proposed contract). A group tick sends
**all of the group's expressions in one call**, each request with the rule key as `id` and
the group's evaluation time (minus `query_offset`). A rule with a no-data expression adds a
second request (`<key>#presence`) to the same call. Results may come in any order.

- **One failing expression does not fail the batch.** A result `{ ok: false }`, or a
  missing result, marks only its rule `health: err` with the engine's message and leaves
  that rule's alerts exactly as they were; every other rule of the call is evaluated and
  may transition in the same tick. Only a rejected call (engine unreachable) or the group
  time budget (`groupTimeoutMs`, with an `AbortSignal` to the engine and a 25 ms grace)
  fails every rule of the call, again without touching alert state.
- **The single-call form is kept** as `batchFromSingle(Evaluator)`: requests run one after
  another in order, each failure stays on its own request, an abort returns what finished.
  A ruler whose `EVALUATOR` binding has only `instant` uses it; one with `evaluate` uses the
  batch form directly.
- **Recording rules read in the same tick.** In Prometheus (v0.308.0 `rules/group.go`,
  read from the module cache) rules of a group run one after another by default, and each
  rule's samples are committed (`app.Commit()` in a deferred call inside `eval`) before
  the next rule runs, so a later rule queries the series an earlier rule recorded at the
  same timestamp. With `--enable-feature=concurrent-rule-eval`, `buildDependencyMap`
  parses each expression and treats a selector whose metric-name matcher (equality *or*
  regex) matches an earlier rule's name as a dependency; a selector with no name matcher
  makes the whole group sequential. Viz keeps one batch per group except where a rule's
  text (or its no-data expression) **contains the name of a series recorded earlier in the
  same batch**: there a new batch starts, after the recorded samples were handed to the
  sink. So the visible dependency behaves as in Prometheus (`batch.test.ts`: two calls,
  `[x, sum(up)]` then `[job:up:sum > 5, y]`, the second sees the value). **Difference:** the
  check is a substring search, not a parse. It over-splits harmlessly (a name inside a
  longer name), and it misses a dependency the text does not show, such as
  `{__name__=~"job:up:.+"}`: that rule reads the previous tick's value, one interval late,
  where Prometheus' sequential default would see this tick's (`batch.test.ts`, "THE
  LIMITATION"). Whether the engine can see a sample the sink just accepted is the engine's
  read-your-writes, which this component cannot check (contract issue 4).

### 2. HTTP API

Every route, its scope and whether it takes `dryRun` are in `ROUTES` (`src/http.ts`) and in
`openapi.json` (OpenAPI 3.1). Authentication imports `authenticate` from
`edge/src/auth.ts` (no copy): `Authorization: Bearer viz_<id>_<secret>` or Basic, checked
against edge's key store `CONFIG`; scopes `monitors:read`, `monitors:write`,
`monitors:ack`. **The tenant comes only from the key record**: no path segment, query
parameter, header or body field is read for it, and every object call passes it on, so a
Durable Object reached for another tenant answers `wrong_tenant`.

**Every answer**, errors and `/healthz` included, carries `Cache-Control: no-store` and
`X-Content-Type-Options: nosniff` (`privateAnswer`). A failure nobody planned for is a 500
`internal` to the caller and one line in the Worker's log: the route's template, the kind of error
and the first frames of its stack. The line has the error's message only when the runtime marked the
error as its own (a lost connection, an object that was reset or is overloaded) or the text is a
constant of `src/http.ts`; any other message may quote a rule or a label, and is left out.

A body is read from the stream up to 4 MiB (`readCapped`, `contracts/body.ts`); a longer one is
refused there with 413 and the rest is not read.

**Prometheus-compatible, read-only.** `GET /api/v1/rules` (with `type`, `rule_name[]`,
`rule_group[]`, `file[]`, `exclude_alerts`, `group_limit`, `group_next_token`) and
`GET /api/v1/alerts`, in Prometheus' envelope `{status, data}` and error form
`{status: "error", errorType, error}`. Groups from every shard; `file` is `shard-<n>`.
Values print as `strconv.FormatFloat(v, 'e', -1, 64)`, times as Go prints a `time.Time`.
*How it was checked:* by Prometheus' own code, not by transcription alone. The test
`test/independent.test.ts` captures the real responses in 22 situations (before the first
evaluation; pending; firing; `health: err` with `lastError`; `keep_firing_for` with
`keepFiringSince`; a no-data alert whose value is `NaN`; the watchdog; every filter;
both pages of a paged answer; five error answers; times with trailing zeros), and
`tools/promcheck` (Go) then (a) reads the field names, `omitempty` and Go types of
`Response`, `RuleDiscovery`, `RuleGroup`, `AlertingRule`, `RecordingRule`, `Alert`,
`AlertDiscovery` **from the source of `web/api/v1/api.go`** in the prometheus v0.308.0
module and requires every object to have exactly those fields with those JSON kinds;
(b) decodes every response with client_golang v1.23.2's `api/prometheus/v1` (whose
`RuleGroup` decoder dispatches on `type`); (c) re-prints every value with
`strconv.FormatFloat` and every time with Go's JSON encoding and compares bytes; (d) reads
the `errorType` table and `getDefaultErrorCode` from the same source and requires each
error to carry an upstream type with its upstream HTTP status, or one of viz's two
additions `unauthorized` (401) and `forbidden` (403), which exist because Prometheus has
no authentication. The vitest tests (`http.test.ts`) also hold the field lists and query
behaviour. **Deviation:** `match[]` on `/api/v1/rules` is refused with `bad_data` rather
than ignored (Prometheus filters rules by their labels with it).

**Viz's monitors API** (`/api/v1/monitors…`). A monitor *is* one alerting rule: its
message, description and runbook are the `summary`, `description` and `runbook_url`
annotations, its receiver is the `viz_receiver` label (routed ahead of the tree), the rest
(id `mon_<16 hex>`, owner, `startInvestigation`, the threshold as written, who created and
last changed it) is the rule's `monitor` block.

| Route | Scope | What |
|---|---|---|
| `GET /monitors?filter=all\|attention\|silenced` | read | Every alerting rule as a monitor: state (`firing`, `pending`, `no_data`, `error`, `ok`, `unknown`), **firing since** (`for` satisfied) and **activeAt** ("above threshold since"), current value, threshold text (`> 500 ms for 5m`), who would be notified (receivers and integrations, never a URL), per alert `lastNotifiedAt` / `nextRepeatAt` / `firesAt` / `handedOff`, **acknowledged by and at**, **silenced until**; counts; last evaluation; watchdog state |
| `POST /monitors`, `PUT /monitors/{id}` | write | Name, description, message template, runbook URL, owner, notify (receiver), `noData` `ok\|alerting\|keep` with `noDataFor`, `startInvestigation`, `for`, `keepFiringFor`, interval, labels, annotations; either `expr` or `query` + `condition {op, threshold, unit}`. Answers the **cost class** and **warnings**; problems come back `422` with a **path in the monitor's own field names and a fix**. Monitors with the same interval share the group `monitors/<interval>` (so one batch) |
| `DELETE /monitors/{id}` | write | Resolves its firing alerts (the receivers are told), drops its history |
| `GET /monitors/{id}` | read | The monitor and its **history**: the ruler's transitions (created/edited, pending, firing, resolved, cleared) merged with the notifier's log (notified: receiver, integration, channel, repeat or not, idempotency key, delivered at or failed; acknowledged/unacknowledged by; silenced by until; silence undone/expired). **Bounded**: 200 transitions per monitor in the ruler, 200 entries in the notifier, the oldest dropped and counted in `dropped` |
| `POST /monitors/{id}/acknowledge`, `…/unacknowledge` | ack | All firing alerts of the monitor, or one by `fingerprint`. Acknowledging records who and when, **stops repeat notifications until the alert resolves, and hides nothing** (the alert stays listed and firing; a change in its notification group still notifies). The first acknowledgement stands. Un-acknowledging resumes repeats, at once if one is overdue |
| `POST /monitors/{id}/silence` | ack | One silence per alert matching exactly its labels, for `duration`; returns an **undo token** valid 60 s, shown once |
| `POST /monitors/silences/undo` | ack | Deletes the silences of that call (as if never made); after the window `410` |
| `GET /monitors/silences`, `DELETE /monitors/silences/{id}` | read / ack | List; expire now |
| `GET /monitors/groups`, `PUT\|DELETE /monitors/groups/{name}` | read / write | Rule groups as rule-file JSON, placed on shards |
| `GET\|POST /monitors/rulefile` | read / write | Prometheus rule-file YAML (or JSON) import; YAML export, `?extensions=false` for a file Prometheus loads |
| `POST /monitors/backtest` | read | Part 4, for the monitor about to be saved |
| `GET /monitors/detectors` | read | Part 8: what each anomaly detector is for, its defaults and the held-out evidence, each line labelled held out, post hoc or not scorable |
| `GET\|PUT\|DELETE /monitors/notifier` | read / write | Alertmanager-shaped config, described field by field in `openapi.json`; secrets and secret-bearing URLs redacted on the way out. `DELETE` removes it, and everything goes to `viz:default`. A receiver that monitors still name in `notify` goes with a warning: their alerts then follow the routes |

**A runbook is a web address**, given as `runbookUrl` or as the annotation `runbook_url` of a monitor
(`runbookLink`); it may contain a template but not begin with one. An imported rule file may hold any
annotation, as in Prometheus: a read then leaves `runbookUrl` empty, so whoever makes a link of it
never makes one that runs a script, and shows the text among the annotations.

**`dryRun` on every write** (query parameter or body field, a DELETE's too): the answer says what
would happen (`dryRun: true`) and nothing changes. One function reads it, before any handler runs
(`readDryRun` in `contracts/dry-run.ts`, the control API's too: D139), and which routes are writes follows from their method and scope, so a new one has it
without anybody remembering. It takes `true` and `false` and guesses at nothing: another value, the
name spelled another way (`dryrun`, `dry_run`), or `true` in one place and `false` in the other is a
422. A write's JSON body is an object or empty; a rule file sent as YAML takes `dryRun` in the query.
Tested route by route, in every spelling, against everything the API can show.

### 3. No data and absent series

Default (`no_data: ok`) is Prometheus: a pending alert whose series disappears is dropped
at once and `for` starts again when it returns; a firing alert resolves at that evaluation
unless `keep_firing_for` holds it (`keepFiringSince` set, resolution once the hold has
passed). `keep` leaves pending and firing alerts exactly as they are while data is missing
(a pending one is neither dropped nor promoted; nothing is resolved or notified; retained
resolved alerts still age out). `alerting` turns missing data into a synthetic series
`{viz_no_data="true"}` that goes through the same pending → firing path with `no_data_for`
as its hold, while the real alerts follow Prometheus. "Missing" is decided by
`no_data_expr` when given: a comparison (`x > 1`) is empty whenever the system is healthy,
so a monitor written as query + condition sends its bare query, in the same batch; without
it a warning says so. A failing no-data check fails the rule instead of guessing. Changing
the policy does not change the rule key, so alert state survives the edit.

### 4. Backtest

`Ruler.backtest(rule, from, to, step)` gets the range matrix from the injected
`RangeEvaluator` (and the presence matrix for a no-data expression), then feeds each step,
in time order, through **`evalAlertingRule`, the function a live tick calls**. One list of
intervals (`fingerprint`, labels, `pending|firing`, start, end, `open`, `noData`) is
produced; the summary (firing count, pending count, firing time, longest firing, pending
spans that cleared, firing at the end, series) is computed **from that list only**
(`summarize`), so a chart that shades the intervals and a sentence quoting the numbers
cannot disagree (review finding B4). **Resolution limits, stated in every result:** each
edge is within `max(step, live interval)` of where live evaluation would put it; a breach
shorter than the step can be missed and firings closer than a step are joined; `for`
shorter than the step counts as one step, otherwise it is rounded up to a whole number of
steps; a step finer than the live interval can show firings live evaluation would not
have seen; history is read as stored now, not as it was. At most 11,000 steps (Prometheus'
range limit); a too-long range is refused with the smallest step that would work. Since contract
version 4 every backtest is planned first and refused whole past a budget, and anomaly and SLO
rules are backtested too (part 12).

### 5. Rule files

`src/yaml.ts` is a subset YAML parser and emitter (no dependency, no `eval`): block maps and
sequences, plain / single / double-quoted scalars incl. multi-line, `|` and `>` with
chomping and indentation indicators, comments, one-line flow collections. **Refused with
the line and a fix:** anchors, aliases, merge keys, tags, directives, several documents,
complex keys, tabs in indentation, duplicate keys, multi-line flow collections. The rule-file
schema is applied as Prometheus' typed decoder does (`expr: 1` is the string "1"). Export
writes stable YAML; with `?extensions=false` viz's own fields (`no_data*`, `monitor`) are
left out and listed in a header comment and `x-viz-dropped-fields`. A line break, a control
character or another character that YAML readers refuse is written as an escape, in the values and in
the header, so that one oddly named monitor cannot make the file unreadable. Round trips:
`yaml.test.ts` against the `yaml` npm package as reference parser (property test on the
emitter, kube-prometheus-style fixtures), and `tools/promcheck` through **Prometheus'
`rulefmt.Parse`** with unknown fields refused: for each of the five fixtures, the rules
Prometheus reads from viz's export equal the rules Prometheus reads from the file viz
imported (group labels applied, default interval made explicit); the extended export is
refused by strict `rulefmt` and accepted with unknown fields ignored.

### 6. Sweeper, shards, signed webhooks

**Where the sweeper's registry lives, and why.** A Durable Object whose alarm was lost never
runs again and cannot notice; something outside must know it exists. A cron invocation
starts with no tenant in hand, so the list must be reachable without one: a per-tenant
object (the Notifier) cannot hold it, and sweeping through Notifiers would wake every
tenant's Notifier every 15 minutes. So the list lives in `RulerIndex` objects
`index/<hash(tenant) mod 16>`: a fixed fan-out for the cron, no single object every tenant
writes to, and a row written only when a shard gains or loses all of its work (a ruler
remembers its registration; re-checked at heartbeats). `sweep()` pages each partition and
calls `ensureArmed`, which arms an alarm only on a ruler that has work and no alarm; a
second sweep changes nothing; an unreachable ruler is counted and left for the next run.
The one cross-tenant statement (`sweepPage`) is reachable from the cron only. Cost per run:
16 index requests plus one per registered shard.

**Shards.** `shard(group) = jump_consistent_hash(hash(group), N)`; `N` is the smallest count
not below the stored one at which no shard exceeds 1,000 rules or 64 groups. Pure and
order-independent, so every caller computes the same placement; `N` is stored in the index
and only grows; a group is never split (a group larger than a shard is refused with "Split
the group."). Growing from N to N+1 moves only groups that land on the new shard. A move is
`exportGroup` (rules, every alert with its times, the monitors' histories) → `importGroup`
on the target → `releaseGroup` at the source (forgets without resolving or notifying):
alert state, `for` timers and history continue, the notifier hears nothing. The moved group
runs on the target shard's own tick grid (a group's offset hashes tenant, shard and group), so
an alert pending across a move fires at the first tick of the new grid at or after its `for`
has run: up to one interval later than it would have on the old shard. A move cut
between copy and release is finished by the next write; reads meanwhile use the assigned
shard.

**Signed webhooks.** A webhook config may carry `secret` (≥ 16 characters). Each attempt is
sent with `X-Viz-Signature: t=<unix s>,v1=hex(HMAC-SHA256(secret, "<t>.<Idempotency-Key>.<body>"))`;
`t` is the attempt's time, so a retry is re-signed under the same key. The secret is read
from the config at send time, never copied into the outbox, and never returned (part 17,
"What a read shows"). `verifySignature` (exported) is the receiver's side.

**What a Slack message carries is text.** Slack reads `<…>` as a mention or a link. Names, labels,
annotations and receivers come from whoever sends telemetry or writes rules, so each of them is
escaped (`slackText`, `src/payload.ts`), and Slack shows it as it was written.

### 7. Validator

`Validator.check(promql) → { ok, errors[{message, offset?, fix?}], selectors[] }` is called
at save for every `expr` and `no_data_expr`, before the transaction; errors come back with
the expression's path. `permissiveValidator` (used until the engine binding has `check`)
accepts every non-empty expression and reports no selectors; a validator that cannot be
reached does not block saving. So a wrong expression is still found at its first
evaluation: re-verified that it becomes `health: err` with the engine's message (in
`/api/v1/rules` as `lastError`), keeps its state, stays `err` across eviction, and
recovers when the query works.

### 8. Anomaly rules (contract version 2)

An **anomaly rule** watches every series of one PromQL expression with a detector from
`anomaly/` (imported from `../../anomaly/src/index.ts`, not copied). The contract is
`contracts/rules.ts`, "anomaly rules (contract version 2)": additive, so every rule file and
stored group valid before means the same. Code: `src/anomaly.ts` (parsing, defaults, the guide,
one evaluation, the stored form), `src/rules.ts` (the `anomaly` block of a rule-file entry),
`src/ruler.ts` (tick, commit, load, moves), `src/monitors.ts` and `src/http.ts` (the API).

**Writing one.** In a rule file, an alerting entry with an `anomaly` block:

```yaml
- alert: CheckoutLatencyAnomaly
  expr: sum by (service) (rate(http_request_duration_ms_sum{service="checkout"}[5m]))
  keep_firing_for: 10m
  anomaly: { unit: ms, max_series: 18 }   # all optional: robust z with the quantile spread
```

Through the monitors API, `query` plus `anomaly: { detector?, params?, unit?, severity?,
maxSeries? }` instead of `condition`; such monitors go in their own default groups,
`anomalies/<interval>`, so that a rollback to a release without anomaly rules never rewrites a
group holding them when a threshold monitor is edited. The detector and every parameter are
resolved at save and written out (`given` lists what the author chose), so a later change of a
default changes no stored rule; a new detector or parameter is a new rule key, with fresh state.
Unknown parameters, wrong types, `stepMs` (the interval is the step) and impossible values are
refused with a path and a fix. The save answers the expression's cost class and the detector's
`history` (tick class, cold-start class, look-back, points before scoring).

**Defaults follow the evidence** (decision D33, rewritten 2026-11-19: it replaces the earlier D33,
whose default was EWMA). The guide is `DETECTOR_GUIDE` in `src/anomaly.ts`, served at
`GET /api/v1/monitors/detectors`; every number in it carries the kind of evidence behind it
(`evidence.lines`, `EvidenceKind` in `contracts-proposal/rules.v2.ts`): **held out** (chosen on one
half of NAB, scored on the other), **confirmed** or **not confirmed** on unseen data (frozen on NAB
before SMD was fetched, scored on SMD once, judged by a rule written in advance), or **post hoc**
(chosen or scored after seeing the results it is compared with). Numbers from `anomaly/README.md`
and, for the window of 1,500 points, from `tools/anomaly-default/` (below). Scores are NAB's
normalised score, standard profile unless marked; nothing is measured on viz's own data.

| Detector | In rules | Default | NAB | SMD | What the guide says |
|---|---|---|---|---|---|
| `robust_z` | yes | **the default for rules that do not page**: quantile spread (99th percentile of \|x − median\|), window 1,500, k 2, severity `ticket`; with `spread: mad` given, the library's defaults (window 288, k 3.5), warned | 42.6 held out (window 1,500); 44.8 post hoc (window chosen, 4,000); MAD −105.9 held out | 42.5 **post hoc** (window 1,500); 42.8 confirmed (window 4,000, frozen); MAD −318.2 confirmed below the threshold | first on both benchmarks; not for pages; MAD only on request |
| `threshold` | yes | **with `severity: page` and no detector** (the author gives `above` / `below`) | 21.8; low-FP 5.5 (EWMA 3.9) | 16.4 confirmed; low-FP 15.5 (EWMA −38.4) | the baseline; best where false alarms cost most |
| `ewma` | yes, with a warning | the default **until 2026-11-19**: rules saved then keep it | 30.1 held out (half-life 100, k 8) | 10.4 **not confirmed**: below the threshold in every profile | not a default, not a pager |
| `seasonal` | yes | needs `periodMs`; without a spread, the quantile spread's frozen configuration (1 season, k 2, adapt robust); `spread: mad`: the library's (4 seasons, k 4), warned | 41.4 post hoc (spread chosen after the MAD results); MAD −76.4 | 35.5 confirmed; MAD −382.8 | values wrong for their time of day |
| `cusum` | yes, with a warning; **may not page** | severity `info` | 15.1 | −147.6 confirmed below the threshold | an explanation ("mean shifted from A to B at T"), not a pager |
| `stl`, `pelt` | **refused** | | −352.2, −123.5 | −1,065.0, −627.4 | explanations for scheduled jobs, not pagers |
| `burn_rate` | **refused** | | not scorable | not scorable | an SLO is its own rule kind: part 10, decision D42 |

**The window, and how it was chosen.** The configuration frozen on NAB and confirmed on SMD has a
window of 4,000 points: about 145 KB of state a series, over the per-series limit (64 KiB). The rule
set for this change: measure, held out on NAB with `anomaly/`'s protocol, the largest window that
fits (and 1,000), and adopt it if it beats EWMA and the static threshold held out on NAB and on SMD;
otherwise keep EWMA.

- *Largest that fits.* The save-time estimate (`estimateStateBytes`, 36 bytes a point) would allow
  1,781 points. Measured here (`node --experimental-strip-types`, the library and the stored entry's
  shape): 18.7 bytes a point for integers, 29.4 for rates, 35.5 for 17-digit ratios and 39.7 for the
  longest form a value prints in (`-0.0000012345678901234567`); at 1,781 points those reach 72 KB and
  the run-time check refuses the rule (`state_limit_exceeded`). **1,500** is the largest round window
  whose longest-printing state, with eight labels and an explanation, fits: 60.9 KB, 4.6 KB to spare
  (pinned by a test, "the default window fits ... for any values").
- *NAB, held out* (`tools/anomaly-default/nab-window.ts`: `anomaly/bench/nab-run.ts`'s held-out
  protocol copied verbatim, `nab.ts` and `adapters.ts` imported unchanged and checked against the
  hashes the freeze pinned; the window fixed, k chosen on each half from 1, 1.5, 2, 3; measured
  here). The same script first reproduces the published rows exactly: threshold 21.84, EWMA 30.14,
  robust z quantile 44.76 (standard).

  | window | standard | low FP | low FN | k chosen (standard; low FP) | window recall / event precision |
  |---|---|---|---|---|---|
  | 1,500 | **42.64** | **29.71** | **55.38** | 1.5 and 2; 2 and 2 | 66% / 31% |
  | 1,000 | 39.36 | 25.62 | 52.07 | 1.5 and 2; 2 and 2 | 65% / 29% |
  | EWMA (published) | 30.14 | 3.92 | 40.80 | | 59% / 22% |
  | threshold (published) | 21.84 | 5.49 | 32.74 | | 41% / 24% |

- *SMD, post hoc* (`tools/anomaly-default/smd-window.sh`: `anomaly/`'s own SMD harness on a scratch
  copy, one configuration added by `smd-window.patch`; library, adapters, scorer and frozen file byte
  for byte, so the harness's integrity checks pass; k fixed at the frozen 2 before the run; every
  published row came out unchanged beside the new one; 200 s of detector runs, measured here):
  window 1,500: **42.5 / 21.2 / 50.8**; over EWMA +32.0 [20.6, 48.1], over the threshold +26.0
  [14.6, 35.1] (standard, 95% machine bootstrap); low FP over the threshold +5.7 [−12.4, 19.0] (not
  significant); event P / R / F1 28% / 63% / 0.382; 12.2 unmatched onsets per machine-day; without
  the don't-care rule 39.2 / 14.8 / 48.6. Window 1,000 (already in `anomaly/README.md`, post hoc):
  37.6 / 9.9 / 48.0, below the threshold's 15.5 in the low-FP profile. Output:
  `tools/anomaly-default/out/`.
- *Verdict.* 1,500 beats EWMA and the threshold held out on NAB in every profile and on SMD in the
  standard profile (and in the other two, point estimates): it is the default. Its SMD score is
  post hoc: only the 4,000-point window was pre-registered. (All of this sized the window for state
  stored as JSON, which this release still writes. The ring blocks of D60, which this release reads
  and the next writes, fit up to 5,641 points, the 4,000-point window among them; the default will
  not change with them, below.)

**What it costs.** About 55 KB of state a series as JSON, what this release writes (estimate; 48.8 KB
measured here with 17-digit values, 60.9 KB at the longest encoding) against EWMA's 1.4 KB: a
default rule's `max_series` falls to **18** (1 MiB a rule; the save warns), and a shard holds about
16 such rules at their cap. **The next release**, which writes Float64 ring blocks (`store.anomaly-state`
v2, below, D60), brings about 18.8 KB a series (estimate; 17.8 KB measured here, whatever the
values): 55 series a rule. CPU, by the D51 model (part 14; its robust z price was calibrated at 3,992 and 11,768
bytes of state, so this is an extrapolation): 1.5 + 3 + 0.0063 × 55,400 = **354 µs a point**, 0.53 s
to warm one series; the 5 s warm-up budget warms about 9 series, and a rule with more starts cold
(it scores after 20 points; its window is full after 25 h at a 1-minute interval). In Node here, one
point at a time from state as warm-ups feed it, the cost grew 4.4–5.6 times from 288 to 1,500 points
(the model: 4.5 times) and 13–17 times to 4,000 (the model: 11.7 times): for the 4,000-point window
the model may under-price by up to about 1.5 times, its whole margin. Not measured in workerd.

**The 4,000-point configuration stays nameable.** `params: { windowPoints: 4000 }` is refused at
save with what it is and what fits: "robust_z with these parameters keeps about 145400 bytes of state
per series at a 1m interval; the limit is 65536. This is the configuration frozen on NAB and
confirmed on SMD (42.8); its window is over this ruler's per-series state limit", fix "Use a shorter
window: windowPoints 1500, the default, is the largest whose state fits 65,536 bytes a series for any
values (NAB held out 42.6, SMD 42.5 post hoc). A longer window needs the operator to raise
RulerLimits.maxAnomalyStateBytesPerSeries." With that limit raised it is accepted, at most 7 series a
rule (1 MiB), and priced by the D51 model at 1.5 + 3 + 0.0063 × 145,400 = **921 µs a point**: 3.7 s
to warm one series, so the 5 s warm-up budget warms one, and a 1-day backtest of 7 series (4,000 +
1,440 points each) is modelled at 35 s, over the 20 s backtest budget. **In the next release** (ring
blocks) it keeps about 47.0 KB a series (estimate 46,996; 46.1 KB measured here), under the 64 KiB
limit: accepted at the default limits, at most 22 series a rule, priced the same (921 µs a point: the
model prices the points a detector scans, not their encoding). It is not to become the default with
it (D33): its warm-up warms one series in the budget, and its live tick was measured here at 27–28 ms
of CPU for 22 series, about 1.3 ms a series, above the model's 0.92 ms a point for history.

**Existing rules: nothing changes.** Defaults are resolved and written out when a rule is saved
(`AnomalySpec.params`, the stored group's JSON), never resolved at evaluation, so the stored form is
the same and the contract version did not change; a release before this one reads rules saved after
it (robust z and the quantile spread are known to it). Checked against storage the release before
this change wrote: `test/fixtures/anomaly/before-2026-11-19.json` is the stored group that release's
own `parseRuleFile` (commit 50a3232, bundled and run in Node before any edit) produced for three
entries leaving fields out (no detector; `robust_z` without a spread; `seasonal` without a spread).
Installed as that release left it and evicted, each rule's state and last score after 24 ticks
equal a batch run of the library with the stored parameters: EWMA (half-life 100, k 8) for the
first, the MAD for the other two. **Saved again**, the same entry would otherwise be resolved with
today's defaults: a pipeline re-applying an unchanged rule file, or a client re-sending a monitor
with `anomaly: {}`, would switch EWMA to robust z. So a save over a stored anomaly rule (the same
group, and the same monitor id, or, without one, the only rule with the same name and expression)
keeps, for each field the entry leaves out, the stored value that was the default when it was stored
(`PREVIOUS_DEFAULTS`: detector `ewma`; for robust z the MAD, window 288, k 3.5; for seasonal the MAD,
4 seasons, k 4; pinned against the fixture by a test), and warns: "this rule keeps detector ewma, the
default when it was saved; a new rule would get robust_z with the quantile spread (design D33)". The
re-saved fixture keeps its keys and state. Naming the detector or a parameter changes it; a parameter
the stored detector does not have (e.g. `windowPoints` over an EWMA rule) means another detector, and
today's default applies. A monitor renamed through `PUT /api/v1/monitors/{id}` is still matched by
its id. A monitor moved to another interval is a new rule in another group (its state starts again)
and takes today's defaults.

**Each tick.** The anomaly rules of a group are evaluated in the group's batch call, after its
other rules (`RuleGroup.anomalyRules`, kept out of `rules` so that an older release never runs one
as a plain alerting rule). For each series of the result: the detector's `detect` on that one
point from the series' in-memory state. A flagged series becomes the rule's result with the
detector's sentence in the `anomaly` annotation, its numbers as `AnomalyDetail` JSON in
`anomaly_detail` (format `annotation.anomaly-detail` v1), and the sentence as `description` when
the author wrote none; the rule's `severity` label comes from `anomaly.severity`, for routing.
From there `for`, `keep_firing_for` (the monitors API defaults to `0s` and `10m`: alarms are
onsets), no-data policies, alert state, the hand-off outbox and the notifier are the alerting
rule's, unchanged. A `warming` point is not returned and the rule says what it needs; a NaN point
is not scored and keeps the series' previous flag (a gap is not a recovery); a series absent
longer than the detector's look-back has its state dropped and counted (`pruned`). Monitors show
state `warming` until the detector scores.

**State.** Per (rule, series) in the table `anomaly_state` (migration 2: additive, `readableFrom`
1, so the previous release stays a rollback target), in one of two formats (`store.anomaly-state`):
version 1, one row per (rule, chunk), each a batch of series as `{"v":1,"series":[…]}` of at most
512 KiB, every row rewritten at every tick (EWMA, threshold, CUSUM); version 2 for robust z and
seasonal, a head row and ring blocks of Float64 values, a tick writing the head and the block its
points fall in ("Windowed detector state as Float64 ring blocks", below). It is
written **in the transaction that commits the tick's alerts**, so a replay finds both or neither,
and only when something changed; the constructor rebuilds memory from these rows alone. Each
series remembers how its last point was scored, so a tick replayed after an eviction (the
heartbeat cursor is behind) reproduces its alerts and status and advances no detector twice. An
edit that keeps the detector, its parameters and the interval keeps the state; otherwise it is
deleted. A shard move carries the rows in `GroupBundle.anomalyState`. Rows in a version this
release does not read (a newer release wrote them) are **refused**: the rule is
`state_unreadable`, nothing is scored, the rows are kept as they are (also through a move), and
no alert changes; it never starts cold over them. A stored rule naming a detector this release
does not know is refused the same way (`unsupported_detector` in its error), never run as
another detector.

**Bounds, each an explicit refusal.**

| Bound | Default (`RulerLimits`) | Beyond it |
|---|---|---|
| Series per rule (`max_series`) | 100, or fewer when 100 series' estimated state would not fit the per-rule limit (the save warns: CUSUM 49; robust z **18** at the default window of 1,500 points, 28 at 1,000, 89 at 288; seasonal daily at 1 minute 17. These follow the version written: the next release, writing ring blocks, brings robust z 55 at 1,500 points, 22 at 4,000, 78 at 1,000, 100 at 288, and seasonal daily 30); at most `maxAnomalySeriesPerRule` 1,000 | the evaluation is refused, `series_cap_exceeded` with the count; nothing is scored, no state row or alert changes; never a silent drop |
| State of one series | 65,536 B (robust z: windows up to 1,781 points by the JSON estimate, 1,500 for any values; 5,641 as ring blocks, the next release) | at save from the estimate (e.g. a weekly season at a 10 s interval); at run time `state_limit_exceeded`, nothing changes |
| State of one rule | 1,048,576 B | the same |
| State of one ruler object | 16 MiB, summed at save as estimate × `max_series` over all its anomaly rules | the save is refused with the rule's path: state is held in memory between ticks (parsed and, for version 1, as JSON: about 3 bytes of heap per stored byte; version 2 keeps no stored form in memory, only the detector's arrays, about 16 bytes a point against 10.7 stored) |

Measured (below): one row written per tick for a 100-series EWMA, threshold or CUSUM rule, 2 for
robust z, 4–6 for seasonal; the same one row at 2 series as at 200; 10 for robust z at 1,500 points
× 100 series (limits raised). Written as version 2 (the next release), robust z and seasonal write
two (the head and the current block, a third when a block leaves the window), at 18 series as at 100
(part 8, "Windowed detector state", and `anomalystore.test.ts`).

**Windowed detector state as Float64 ring blocks (`store.anomaly-state` v2, D60): read by this
release, written by the next.** As JSON (version 1, what this release writes) robust z's window
takes about 37 bytes a point (39.7 at the longest number encoding, 60.9 KB a series at 1,500
points), which caps a default rule at 18 series, and every row of the rule's state is rewritten at
every tick. Version 2 (`src/anomalystore.ts`), which this release reads and writes only with the
gate on (readers first, below), stores the windows of robust z and seasonal instead as:

- **a head** (chunk `HEAD_CHUNK` + i, rows of whole entries up to 512 KiB): the grid's phase, the
  interval, the block size, robust z's window in ms, **the blocks the rows hold** (`blocks`: sorted
  ranges of block numbers, `[[lo, hi], …]`, short because a rule's blocks are mostly contiguous)
  **and how many series entries they hold in all** (`entries`), and per series its key, labels, last
  outcome (so a replayed tick reproduces it), last time seen, and the detector's scalars (`lastTs`;
  for seasonal `origin`, `lastSlot`, `run`, the ring lengths and the slot shift);
- **blocks** (chunk b): slots b·60 … b·60 + 59 of every series that has a point there, as
  little-endian **Float64** values in base64 inside the JSON body, NaN where a slot holds no point
  (seasonal: two arrays, values and residuals). Slot n is the time phase + n·interval, so
  timestamps are **implicit**; a robust z point off that grid (the group's query offset changed,
  or a shard move put the group on another grid) and a series with less than half a block of
  points in one are written as **explicit** (time, value) pairs. Float64 keeps every value bit for
  bit (−0 is written as 0, as JSON writes it), so the state read back is the state JSON gave back.

**What a tick writes**: the head and the block its points fall in (two rows, whatever the series
count), and, when a block no longer holds a point any series needs (every window has moved past it,
or its series were pruned), that block deleted or rewritten without them: about one row an hour at
a 1-minute interval. Points a window has evicted stay in a block not rewritten since and are dropped
when read (the head carries the window). One series gone quiet keeps its own old blocks, not the
other series' entries in them. A warm-up, a shard move, an import and a change of format write
every row whole. The save-time estimate (`estimateStateBytes`) is the head entry (1,300 bytes,
1,400 for seasonal) plus 672 bytes (1,319 for seasonal) per block the window spans: 18,772 bytes
at 1,500 points, 46,996 at 4,000, independent of the values; the CPU and memory models of warm-ups
and backtests still price the window by its JSON size, which they were calibrated against
(`cpuStateBytes`: the work is the points, not their encoding).

**Measured here** (`npm run bench:anomaly -- -t "D."`, `test/anomaly.bench.ts` case D): workerd under
vitest, 4 cores, load average 5.8–7.1 from other work; one group, one robust z rule (quantile
spread, k 2) at a 1-minute interval, warm state from the library over the window and 20 points
more, written by the ruler's own code; 30 ticks measured after 3, three runs (ranges are min–max);
values a daily sine plus noise (17-digit numbers). "Before" is version 1 written by the same build
with the gate at 1. Version 1 at 100 series and at 4,000 points was measured with the per-rule and
per-series limits raised: at the defaults it is refused.

| window | series | version | stored bytes a series | rows written a tick | bytes written a tick | ms CPU a tick |
|---|---|---|---|---|---|---|
| 1,500 | 18 | 1 (before) | 48,837 | 2.0 | 879,064 | 14.6–15.9 |
| 1,500 | 18 | 2 (after) | 17,815 | 2.0 | 12,672 | 8.7–9.6 |
| 1,500 | 100 | 1 (before) | 48,836 | 10.0 | 4,883,610 | 90.2–94.0 |
| 1,500 | 100 | 2 (after) | 17,756 | 2.0 | 69,652 | 41.5–44.0 |
| 4,000 | 22 | 1 (before) | 129,763 | 6.0 | 2,855,100 | 52.4–56.8 |
| 4,000 | 22 | 2 (after) | 46,110 | 2.0 | 15,418 | 26.7–28.2 |

So, what the release that turns the gate on brings: 2.7–2.8 times smaller a series; 69 to 185 times
fewer bytes written a tick; 40–54% less CPU a tick (the JSON of every series is no longer serialised
at every tick); the default rule's cap **18 → 55**; the pre-registered 4,000-point window fits 64 KiB
(46.1 KB measured, 47.0 KB estimated) at 22 series a rule, priced by D51 at 921 µs a point as before.
In this release the caps are version 1's (18 at the default window). No 30-tick run crossed a block boundary,
so the third row an hour is not in these figures; `anomalystore.test.ts` counts it.

**Results do not change** (`test/anomalystore.test.ts`): the library's robust z and seasonal states
over random sequences with gaps, missing values and points off the grid, written as version 2 and
read back, equal what JSON gives back (six configurations, three seeds, every 97th point of 2,500);
the ruler's evaluation from version 2 rows equals it from version 1 rows at every tick of 700 to
2,200 ticks (the default window and three others; gaps, missing values, evictions that rebuild
state from the rows, and replays of the evicted tick), flags, explanations, scores and statuses;
and through the Ruler object, two tenants on the same tick times, one writing each version, over
the anomaly fixtures (EWMA, robust z and seasonal with the MAD, as stored before 2026-11-19) and
today's defaults (robust z and seasonal with the quantile spread), 1,700 random ticks with gaps,
missing values, evictions and replays: the same alerts, annotations, values and statuses at every
tick, and the same state at the end.

**Compatibility: readers first** (contracts/COMPATIBILITY.md §3.3, D60). This release **reads versions 1
and 2** (`ANOMALY_STATE_READS`) and **writes version 1**: the version gate `ANOMALY_STATE_WRITE`
(`src/schema.ts`) is **1**, and `FORMATS['store.anomaly-state']` follows it. Rows of version 2 (written
by the next release, met after a rollback to this one) are read and rewritten as version 1 at their
next tick, every row deleted and written in the tick's transaction; nothing changes in what the
rules decide (tested both ways). **Turning it on**: in the release after one with this reader has
been deployed to production, set `ANOMALY_STATE_WRITE` to 2. That release rewrites a rule's version 1
rows as version 2 at its next tick, and its save-time estimates, and so the caps, follow the gate
(robust z 55 series at the default window); this release stays its rollback target. EWMA, threshold
and CUSUM are written as version 1 either way. Rows in another version (3), of both versions at
once, or a version 2 row that is not what the format says, are refused (`state_unreadable`), kept,
and carried by a shard move as they are. **So are blocks that disagree with the head** (review of
D60, m-12): a block row the head lists that is missing, one it does not list, or blocks holding
more or fewer series entries than it counts (a partial block), and a head without the list. The
head is rewritten in the same transaction as the blocks at every write, so the list is exact; before
the review the reader could not tell, and read a rule with a middle block deleted as a shorter
window (596 points became 536, no error). The list was added before any release wrote version 2,
so the format is still version 2 (its golden file, `test/golden/formats/store.anomaly-state.v2.json`,
was regenerated: only the head row changed, gaining `"blocks":[[1139568,1139569]],"entries":4`). A move carries every row (`GroupBundle.anomalyState`, the
head first), in the gate's version; a release that knows only version 1 imports rows it cannot read
numbered 0, 1, …, and a release with this reader reads them by what they say and rewrites them whole
under their own chunks. No schema migration: the rows live in the same table and column, so `compat`
stays 1. The whole suite runs with the gate on too (`TEST_ANOMALY_STATE_WRITE=2 npx vitest run
--maxWorkers=2`: every test Ruler object writes version 2; the result-equality tests compare both
versions in either run).

### 9. Production wiring (decision D39)

**Evaluation** (`src/engine.ts`). viz-query has no RPC entrypoint, so the batch evaluator is
its Prometheus HTTP API over the `QUERY` service binding: each request of a batch is one
`POST /api/v1/query` with `query` and `time` (the evaluation time in seconds, exact to the
millisecond), in order; a failing request fails alone (its rule `err`, alerts untouched); a
request after the group's budget is spent fails with the abort reason. Backtests use
`/api/v1/query_range`; save-time validation uses `/api/v1/plan` (parse and plan: one ledger
read and the range's series files, nothing evaluated): `bad_data` and `unsupported` refuse the save with the
engine's message at the expression's path; any other failure (an outage, a key not yet
propagated) saves without blocking, as before. Matrices and strings are refused as a rule
result. An `EVALUATOR` RPC binding, when one exists, wins.

**Six connections.** A Worker reached through a service binding spends from its caller's six
simultaneous connections (AGENTS.md, spike S1), and one query of viz-query may open several
itself (the ledger, then shards and leaves in parallel). So every engine call of one Ruler
object, from every group due at the same alarm (up to `maxConcurrentGroups`, 4) and from
save-time validation, passes one gate that admits **one call at a time**
(`ENGINE_CALLS_IN_FLIGHT`); the ruler adds no connection of its own while query works. The
notifier's webhooks run in the `Notifier`, another object with its own six, one at a time.
Cost: a group's tick takes the sum of its queries' latencies (see "Risks").

**Credential** (`src/credential.ts`, `contracts/control.ts`). The query API (and Remote Write,
now only the recorded samples' fallback, part 15) take the tenant from an API key. A tick has no caller to borrow one from, so each Ruler object
holds a **service key** issued by the tenant's `Tenant` object over the `TENANT` binding:
`service:viz-ruler/<shard>`, scopes `read` and `write` (fixed by the contract), listed among the
tenant's keys, audited (`key.service`), revocable. The ruler asks for one when it has none, and
again only when the query service refused its key **and** the key is older than 3 minutes (a
fresh key may not have reached every KV location: `PROPAGATION_GRACE_MS`) **and** the last
request is 5 minutes old (`REISSUE_MIN_INTERVAL_MS`; each request rotates the key). Concurrent
callers share one request. A key a person disabled is not replaced: the rules report "the tenant
disabled the ruler's service key …" until it is enabled. The key is stored in `meta`
(k `service_key`), the only copy in clear: never logged, never in an RPC or HTTP answer, never
exported with a group. The tenant is the Ruler object's own (from its name, which the HTTP API
derived from a credential); every callee takes it from the key.

**Recording rules** go to viz-ingest's `RecordedSamples` entrypoint over `SINK`, with no key
(part 15). Remote Write (`src/remote.ts`: one Remote Write 1.0 request per sink call over
`INGEST`, with the same key, values parsed from Prometheus' text form, `+Inf`, `-Inf`, `NaN`
included) is the sink of a config without `SINK`, and for one release the fallback when the
entrypoint does not answer by its contract (D52).

**Notifications to the destination set in control.** The tenant's control plane holds a default
webhook (`PUT /api/v1/control/settings/notifications`: URL, `webhookFormat` `alertmanager` or
`json`, write-only `webhookSecret`, `sendResolved`). The notifier reads it with
`Tenant.notificationTarget` over `TENANT`, at most once a minute while it has work (on a
hand-off and at its alarm; `CONTROL_REFRESH_MS`), waits three seconds at most for the answer (`controlWaitMs`), keeps a copy
in `meta` (k `control_target`) so a control outage changes no routing, and offers it as the reserved receiver **`viz:default`**
(`contracts/rules.ts` `CONTROL_RECEIVER`, contract version 3): with no notifier config of the
tenant's own, everything routes there, grouped by `alertname`, with Alertmanager's default timers; with one,
routes may name it; a tenant config may not define it (422). A monitor may name it (`notify`) with or without
one. While an alert that began less than an hour ago would go there, the notifier asks every minute, also when
there is no destination yet (`asksControl`): somebody who sets a webhook because an alert fires hears of it
within about a minute. When control's
destination changes, groups are re-derived as on `setConfig`, and waiting notifications follow it
(part 17).

- **Bodies.** `format: alertmanager` is Alertmanager's webhook JSON (version "4", as before).
  `format: json` is viz's plain form, `viz.notification/v1` (`JsonNotification`): status,
  receiver, group key and labels, and per alert its name, labels, annotations, `startsAt`,
  `endsAt` (null while firing), `value` and fingerprint, plus `idempotencyKey`, equal to the
  `Idempotency-Key` header. Both are built once, when the notification is decided, and stored
  in the outbox: every attempt sends the same bytes under the same key, signed again with the
  attempt's time (`X-Viz-Signature`). Neither carries the URL, the secret or a key (golden
  `test/golden/formats/http.webhook-json.v1.json`).
- **Tries** are the outbox's (part 19): with a growing pause, for as long as there is something to
  say. At least once; a receiver that de-duplicates on the key processes each notification once.
- **No secret in what is stored or shown.** A delivery error is stored (`last_error`, the
  monitors' history, the outbox RPC) as the error's kind and message with every URL cut out
  (`<url>`): a runtime's network error may quote the URL, and a URL can carry a credential.
  Nothing in the ruler or the notifier logs a URL, a key or a secret. How the config's own
  addresses are shown is in part 17.

**Health.** `GET /healthz` (and `HEAD`), outside the API and without a credential, as the other
viz Workers serve it (`contracts/health.ts`): the Worker's release and the bindings it found and lacks;
200 with `CONFIG`, `RULER`, `NOTIFIER`, `RULER_INDEX`, `TENANT`, `QUERY` (or an `EVALUATOR`) and
`SINK` (or, in a config from before it, `INGEST`) bound (`src/bindings.ts`), else 503; it calls
nothing. The gateway asks it through its `RULER` binding.

**A staged trial stops by itself.** `VIZ_STAGE_EXPIRES_AT` (set by `deploy/configure.mjs
--expires` for a stage only): after it the Ruler's and the Notifier's alarms delete themselves
and the cron sweeper does nothing.

**On Cloudflare (Trial 2, `deploy/README.md`; measured on Cloudflare, 2026-11-19).** A staged
deployment of the six Workers, since destroyed: a threshold monitor, an anomaly monitor and a
recording rule through the API on the gateway; 20 runs each made one alert, and the sink set in
control's notification settings received **20 firing notifications, 0 duplicates, every one
signed and with `Idempotency-Key` equal to the body's key, no secret in any body**; switching
the format in control turned the next one into Alertmanager's body. **Rule evaluation
(`startsAt`) to webhook arrival: n = 20, p50 174 ms, p90 187 ms, p99 266 ms.** The anomaly rule
evaluated (`ok`, one series scored); the recorded series came back through Remote Write and
the query path; one service key was issued for the whole run (no rotation).

### 10. SLO burn-rate rules (contract version 4)

An **SLO rule** is an objective, a compliance window and an SLI; the ruler raises the Google SRE
Workbook's multi-window, multi-burn-rate alerts (chapter 5, approach 6). The contract is
`contracts/rules.ts`, "SLO burn-rate rules (contract version 4)", changed first and on its own
(contract issue 16): additive, so every rule file, stored group and config valid under version 3
means the same. Code: `src/slo.ts`, `src/rules.ts` (the `slo` block of an entry), `src/ruler.ts`
(tick, commit, load, moves), `src/monitors.ts` and `src/http.ts` (the API).

```yaml
- alert: CheckoutAvailability
  slo:
    objective: 0.999                 # required
    sli:                             # { bad, total }, { good, total } or { error_ratio }
      bad: sum(increase(http_requests_total{job="checkout",code=~"5.."}[$window]))
      total: sum(increase(http_requests_total{job="checkout"}[$window]))
    # window: 30d, alerts: the workbook's four, min_events: 0, min_coverage: 0.9, max_series: 10
```

Through the monitors API: `POST /api/v1/monitors` with `slo: { objective, sli: { bad, total } |
{ good, total } | { errorRatio }, window?, alerts?: [{ severity, longWindow, shortWindow, burnRate }],
minEvents?, minCoverage?, maxSeries? }` and no `query` or `condition`; default group `slos/<interval>`
(kept apart from threshold monitors for the rollback reason of part 8). Problems come back in the
monitor's own field names (`slo.sli.errorRatio`, `slo.alerts[0].longWindow`).

- **The SLI is written with `$window`**, which stands for the bucket width: the group
  interval each tick, a coarse width when it reads the compliance window. An expression without
  it is refused (a `[5m]` range evaluated every minute would count events five times). `rate()`
  works as well as `increase()`; only `min_events` sees the unit. Both are counted, not extrapolated:
  every event is in exactly one bucket, whatever the scrape interval (part 21). With `{ bad, total }` a missing
  bad series means no errors; with `{ good, total }` a missing good series means all bad, and a
  good series without a total one is refused (`invalid_result`: the two aggregate by different
  labels). A good count can arrive after its total, so an alert of `{ good, total }` must also hold without the newest
  bucket, which has been read again by then, and fires one interval later than one of `{ bad, total }` (part 21). `{ error_ratio }` weighs every bucket equally
  (time, not events), and a bucket without events has no value: with samples about as seldom as buckets, or little
  traffic, a window lacks more than a tenth of its buckets and the alert stays silent (`warming`). Saving one warns, and
  recommends `{ bad, total }`.
- **Defaults are written out at save** (`given` lists what the author chose): the workbook's four
  alerts as `anomaly/` defines them (`SRE_WORKBOOK_RULES`: page 1 h / 5 m at 14.4× and 6 h / 30 m at
  6×, ticket 1 d / 2 h at 3× and 3 d / 6 h at 1×; the task named three, the library's table and the
  workbook's alert expressions have the fourth, D42), window 30 d, `min_coverage` 0.9,
  `max_series` 10 (at most `RulerLimits.maxSloSeriesPerRule`, 100). Any change of objective,
  window, SLI, alerts, `min_events` or `min_coverage` is a new rule key, with fresh state and a
  warm-up. Refused at save with a path and a fix: an objective outside (0, 1) (99.9 is answered
  "write 99.9% as 0.999"), an SLI form other than the three, a short window not shorter than its
  long one or shorter than the interval, a long window longer than the compliance window, a
  `severity` label (it is the burn-rate alert's), `expr`. Warned: windows that are not whole
  numbers of buckets, and an alert that can never fire (`burn_rate × (1 − objective) ≥ 1`, the
  workbook's "90% SLO" case).
- **One query per rule per tick**, in the group's one batch call: `label_replace(<total>,
  "viz_slo_part", "total", "", "") or label_replace(<bad or good>, "viz_slo_part", "bad", "", "")`
  with `$window` = the interval (the derived expression is `SloRule.expr`, shown in `/api/v1/rules`
  as the rule's `query`), asked for the bucket that ends at the tick and again for the few before it
  (part 21). Each series' bucket goes into a **fine ring** (the longest alert window
  in interval buckets: 4,320 at 1 minute) and a **coarse ring** (the compliance window in about
  720 buckets: one hour for 30 days). Window sums are taken backwards from the current bucket in a
  fixed order, whole blocks of 60 buckets from a cache, so equal buckets give equal sums however
  they arrived; `evaluateWindows` from `anomaly/` judges each alert (both windows strictly above,
  `min_events`), a window with less than `min_coverage` of its buckets does not count (the rule
  is `warming` and says which window; the share is rounded down to whole buckets, so that at the
  default 0.9 one missing minute does not blind a window of five), and every series with state is
  judged every tick, a missing bucket as missing. A rule with no events to judge is `no_data`, not `ok` (part 21).
- **Alerts**: one per series and severity (`severity="page"`, `severity="ticket"`), firing while any
  alert of that severity holds; its value is the burn rate; its `slo` annotation the sentence,
  its `slo_detail` annotation the numbers (`SloDetail`, format `annotation.slo-detail` v1), and
  the sentence is the `description` when the author wrote none. The sentence is the library's
  (`explainRule`) followed by the budget left over the compliance window, how much history that
  covers, and how long it lasts at the long window's rate:
  `error budget burning at 16.7× over 1 hour and 200× over 5 minutes (page threshold 14.4×); 2.31%
  of the 30 days budget for a 99.9% objective was spent in the last 1 hour; 97.7% of the budget is
  left over the last 30 days, spent in 1.76 days at this rate` (from `slo.test.ts`). With less
  history: `… over the 4 minutes on record (the window is 1 day)`; overspent: `the budget is spent
  … (-2470% left)`. `for`, `keep_firing_for`, no-data policies (the SLI returning no series), alert
  state, the hand-off and the notifier are the alerting rule's, unchanged.
- **State** (`Ruler` migration 3, table `slo_state`): per rule a head row (slot counters, the earliest
  bucket on record, each series' labels and last outcome, so a replayed tick reproduces its alerts)
  and blocks of 60 fine / 24 coarse buckets for all of its series, format `store.slo-state` v1. A
  tick writes the head and the current block of each ring (**three rows**, measured; a fourth when a
  block leaves a ring and is deleted, or when a bucket of the block before was corrected), in the transaction that commits the tick's alerts; memory is
  a working copy adopted after the commit, rebuilt from these rows in the constructor. Rows a newer
  release wrote are refused (`state_unreadable`), kept, and carried by a shard move; a move carries
  the rings and the warm-up status (`GroupBundle.sloState`, `.warmup`). Bounds, each an explicit
  refusal that changes nothing: `series_cap_exceeded`, `invalid_result`; the per-object state budget
  (part 8) counts SLO rules too (about 150 KB estimated per series at 1 minute).

### 11. Warming new anomaly and SLO rules from history (contract version 4)

A new anomaly or SLO rule (a new rule key) gets a warm-up job (table `warmup`, one row per rule,
format `store.warmup` v1) in the save's transaction. At its group's first tick, before the batch:

1. **The reads**: an anomaly rule's detector look-back at the interval (`max(minPoints,
   lookbackMs / interval)` points ending one interval before the tick: 20 for EWMA with half-life 10,
   the window for the robust z-score, `seasons` periods for the seasonal baseline); an SLO rule's fine ring (from the start of the coarse bucket its
   window begins in) and the rest of the compliance window as coarse buckets, each with `$window` at
   its own width. A detector without history (the threshold) is `not_needed`.
2. **The cost, first**: every read, cut into pieces of at most 11,000 steps, is planned with
   viz-query's `/api/v1/plan` (`start`, `end`, `step`; one ledger read and the range's series files, no sample). Over
   `RulerLimits.maxWarmupScanSamples` (3,000,000) or `maxWarmupBytes` (16 MiB) summed, or when any
   plan carries the engine's own refusal, the warm-up is **refused whole**: nothing is fetched, the
   rule starts cold, and its status says why with the plan's numbers and the budget. A plan without
   the numbers is refused too (the cost could not be checked).
3. **The fetch and the feed**: the reads are fetched in memory-sized windows (part 13; refused
   before any plan when even one window cannot fit `maxWarmupMemoryBytes`, 16 MiB) and fed, in time order, through the
   rule's own evaluation (`evalAnomaly` / `evalSlo`, the functions a tick calls), so the state is
   what it would hold had the rule run all along; a result over `max_series` or a state over the
   limits refuses the warm-up the same way.
4. **The commit**: the state rows (whole batches: one `anomaly_state` row for three EWMA series; a
   head, ~73 fine and ~30 coarse blocks for an SLO) and the status in **one transaction**; then the
   rule is evaluated at this tick as usual.

An engine failure leaves the job `pending` (attempt counted) and the rule **waits this tick out**,
saying so (`warming: the engine failed the read (…); tried again at the next tick`); after three
attempts it is `failed` and the rule starts cold. A crash inside the commit writes nothing and the
retried alarm warms again to the same state; a finished warm-up is never read again (not after an
eviction, not after a move). The status is `RuleStatus.anomaly.warmup` / `.slo.warmup`
(`WarmupStatus`: status, reads, plan, budget, points, attempts, message, and for a refusal over a budget `exceeded`: part 12), in `/api/v1/rules`'s
object form and in the monitor views; a pending warm-up shows the rule as `warming`. Both budgets
are `RulerLimits` (`configure` changes them). Rules saved before this release, and rules carried
over a save with their state, are not warmed.

### 12. Backtests of threshold, anomaly and SLO rules

`Ruler.backtest` and `POST /api/v1/monitors/backtest` take an alerting entry, an anomaly entry or
an SLO entry (or a monitor document of any kind); **`POST /api/v1/monitors/{id}/backtest`** (new,
`monitors:read`) takes a saved monitor as stored, at its group's interval. Every query a backtest
fetches is planned before it is fetched, against `RulerLimits.maxBacktestScanSamples` (20,000,000)
and `maxBacktestBytes` (128 MiB), and read in windows sized to `maxBacktestMemoryBytes` (32 MiB,
part 13): past any of them the answer is `over_budget` (HTTP 422 `over_budget` with `plan`,
`budget` and the memory model's `memory`); nothing is fetched, or, when the windows' own plans are
what is over, only the series counts were (the message says which). **`exceeded` names the budget**
(`HistoryBudget`, contracts/rules.ts version 5): `scan_samples` or `bytes` (the plans; samples when
both are over), `queries` (windows that would take more than 1,000 range queries), `memory` (the
rule's state and one step at its bound do not fit), `cpu` (part 14); null when what refused it is
not a budget of the ruler's (the engine's own limits would refuse the read, or its plan did not
price it). A refused warm-up's status carries the same field. An engine failure is `failed` (502).

- **Alerting rules** through the same evaluation as part 4, in as few queries as the series allow:
  a week at 1 minute of a few series is two range queries (its series count, then one window) and
  two plans. Sized by the rule's bound (its alert limit, 1,000 series) it was 326 windows of 31
  steps, each re-reading its look-back and the files it touched (part 13).
- **Anomaly and SLO rules** run at their interval (a step other than the interval is refused: a
  detector's step is the interval). One read covers the warm-up part and the range (`[from −
  look-back, to]`; an SLO adds its coarse read); the warm-up part is fed exactly as a warm-up at
  `fromMs` would feed it (no alerts), then every step from `fromMs` goes through `evalAnomaly` /
  `evalSlo` and `evalAlertingRule`, in time order: no second implementation.
- **The result** is part 4's, plus `kind`, `warmup` (the reads before `fromMs` and the points fed),
  `cost` (the plan's sums and the budget), and on each interval the `annotations` its alert carried
  when it entered the state: for an anomaly or SLO alert, the explanation it would have been sent
  with.
- **Live equivalence** (tested): for a rule that ran live from its creation, a backtest from the
  creation tick over the same data gives the same intervals (start, end, state) with the same
  annotations, for an EWMA rule with `for` and a templated summary, and for an SLO rule that paged
  and ticketed. A backtest that starts at another time can differ in the budget figure's last
  digits (its older coarse buckets come from a coarse read rather than sums of fine ones).

### 13. Streaming history: bounded memory for warm-ups and backtests

Warm-ups (part 11) and backtests (part 12) read history **in time windows, one at a time, in
order**: each window is fetched, fed step by step through the rule's evaluation, and dropped;
only the rule's state crosses a window boundary (detector state, the SLO's bucket rings, the alert
state machine's alerts, the intervals found so far). Where the windows fall changes nothing in the
result: the evaluation is the same function, called on the same steps in the same order (tested
across hundreds of boundaries, and against live evaluation).

**Windows by the points a read holds, counted first.** A window must fit the memory budget at
every step, and the rule's bound (its `max_series`, an alerting rule's 1,000-alert limit) is what
a step may hold. When one window per engine piece (11,000 steps) fits at the bound, the windows are
the pieces and nothing is counted. Otherwise the read is first **counted**: `count(<expr>)` over the
same range and step, one series whose value at each step is the number of series the read has there
(the no-data expression is counted the same way). The windows are then cut where the points counted
so far reach the budget (at most 11,000 steps). Sizing from the series a first window shows was not
used: an alerting expression's series are not steady (`up == 0` has none until an outage, then
hundreds), and a window sized for the quiet part would hold the outage at many times the budget.
The count is the read's own data, so it costs the read's scan again (planned, below): a counted read
costs its scan about twice plus what its windows re-read, against hundreds of times when windows were
sized at the bound.

**Every query fetched is planned before it is fetched.** A window's query re-reads its expression's
look-back and every file it touches (the engine's plan counts the files in range), so the plans of
the whole read understate what windows fetch: `avg_over_time(x[1d])` in 326 windows read each day
file about 46 times and the look-back 326 times what was compared with the budget (the finding of
the review of this change). Now, in order:

1. Before anything is fetched: the whole reads (every file they touch some window must read, so a
   lower bound of the windows' total) and the count queries, against the budget.
2. The counts are fetched; the windows are cut.
3. Before any window is fetched: the counts and **every window as it will be fetched** (its no-data
   companion clipped to it), against the budget. A window that is a whole piece reuses the piece's
   plan. Past `MAX_WINDOW_PLANS` (32) windows, a stream's windows are planned in contiguous groups,
   each group's plan counted once for every window in it: a window's query is the same expression
   over a range inside its group's, so it reads a subset of the group's files and the sum is an upper
   bound (the plan grows with its range; tested with a plan that also grows with how late a range
   ends, where planning a group's first window alone would undercount). Plans are ledger reads in
   viz-query, 10–70 ms each (query/README.md), one at a time through the object's gate: at most 32 for
   the windows, plus one per piece of each read and of its count.

Over the budget at 1 the answer says nothing was fetched; at 3, that only the series counts were.
`cost` reports what was fetched: the counts and the windows (`queries` is their number).

| run | before (windows at the bound, whole reads planned) | now |
|---|---|---|
| 7-day alerting backtest at 1 minute, 3 series | 1 plan, 326 range queries | 2 plans, 2 range queries (count, one window) |
| SLO warm-up at 1 minute (default `max_series` 10), 2 series | 2 plans, 6 range queries | 3 plans, 3 range queries (the fine read's count; one window each) |
| 7-day backtest of `avg_over_time(x[1d]) > 0` over 20 series, a day file each | planned at 800,000 samples; fetched 326 windows | planned and fetched: 2,800,000 (count 800,000, 7 windows of about a day, 2 or 3 day files each) |

(Counted in the tests, `test/history.test.ts` and `test/wiring.test.ts`; plan latencies are not
measured here.)

**The memory model** (`src/history.ts`, `MEMORY`; bytes):

```
peak = fixed + window steps × series per step × 768
fixed (backtest) = 2 MiB (the call) + alerts × 3 KiB + 4 MiB (intervals, a cap) + the rule's state
  anomaly state  = max_series × the stored estimate per series × 3 (heap per stored byte, part 8)
  SLO state      = max_series × (16 × (fine + coarse ring buckets) + 4 KiB)   (80 KB a series at 1 minute)
fixed (warm-up)  = 2 MiB (the state built is the rule's own, held live afterwards and bounded by the
                   per-object state budget)
series per step  = the bound the rule's own evaluation enforces: max_series (twice for an SLO's two
                   parts; the no-data expression adds its own), or an alerting rule's alert limit
```

A window holds at most `(budget − fixed) / 768` points (counted), or, not counted, that many at the
rule's bound; at most 11,000 steps. A count query holds one point a step and is cut to fit the same.
The budgets are `RulerLimits` fields proposed in `rules.v2.ts` (`maxWarmupMemoryBytes` 16 MiB,
`maxBacktestMemoryBytes` 32 MiB; contract issue 18). **Refused before any plan or fetch** when the
fixed bytes and one step at the rule's bound do not fit (`over_budget` with the model's
`memory: { peakBytes, budgetBytes }`; a warm-up: `refused`, the rule starts cold), and after the
counts when the windows would take more than 1,000 range queries. A count above the rule's bound at
any step stops the run before any window (`failed`: more series than the rule allows). A window
holding more points than its count said (the data changed between the count and the read; 10% and
a series a step allowed), or, not counted, more than the bound allows, stops the run (`failed`)
instead of being evaluated. The intervals of a backtest stop at 4 MiB (modelled: labels and
annotations at two bytes a character). The answer's `cost.memory` gives the modelled peak, the
budget, the longest window of each read and the range queries the run made.

768 bytes a point is above every measurement of resident memory per point held (a window's JSON
parsed and indexed by step: 440–710 bytes, `test/memory.bench.ts`, below), not the live objects'
size, so the model is conservative about live memory by construction; what the checks below show is
that runs sized by it complete under a V8 heap limit like a Durable Object's.

### 14. CPU: refused on a model, never cut off by the platform

**The platform's limits** (Cloudflare documentation, read 2026-11-19).
[Durable Objects limits](https://developers.cloudflare.com/durable-objects/platform/limits/): "CPU per
request | 30 seconds (default) / configurable to 5 minutes of active CPU time" (SQLite-backed); "By
default, the maximum CPU time per Durable Objects invocation (HTTP request, WebSocket message, or
Alarm) is set to 30 seconds", raised for a class "by setting `limits.cpu_ms`" (the page's example:
`"cpu_ms": 300000`, "5 minutes"); "Each incoming HTTP request or WebSocket *message* resets the
remaining available CPU time to 30 seconds"; over it "there is a heightened chance that the
individual Durable Object is evicted and reset". **Alarms have no CPU limit of their own**: they are
one of the invocations the 30 s covers; separately, "Alarm handler invocations have a maximum wall
time of 15 minutes." [Workers limits](https://developers.cloudflare.com/workers/platform/limits/):
CPU time "does **not**" include "Waiting on network requests"; when it is exceeded "Cloudflare
returns Error 1102 … `Worker exceeded resource limits`", outcome `exceededCpu`. So a 7-day EWMA
backtest over 1,000 series (47–50 s of CPU here, part 13) would have been cut off part-way at the
default limit, and a long warm-up would take its alarm's ticks down with it.

**Choice: refuse, not resume** (D51). A run whose modelled CPU is over its budget is refused, whole,
with the model's numbers; nothing runs across invocations. Making runs resumable (a cursor and the
rule's state persisted after each bounded slice, continued from the next alarm, progress through the
API) was judged out of proportion: every slice would write the run's whole state as rows (an SLO
rule's rings are 80 KB a series, MBs for 100 series: billed rows each slice), it needs a job
lifecycle (progress, cancellation, results kept and expired, cleanup) and a second alarm deadline
in an object whose one alarm is the tick schedule, and slices would compete with the live ticks on
one single-threaded object. A refusal names the remedy (shorter range, coarser step, narrower
expression, or a deliberate budget raise up to `limits.cpu_ms`), and the default budgets already
cover the cases measured at 100 series. Would change if: people need week-long backtests over
thousands of series at full resolution; then a resumable job (or a run in a Workflow, outside the
Ruler object) is the next step.

**The CPU model** (`src/history.ts`, `CPU`; microseconds):

```
run      = 5,000 (base) + Σ windows (500 + points × price)
price    = parse 1.5 + the rule's evaluation:
  alerting rule 2.1 (and every no-data presence point 2.1)
  anomaly       ewma 8.5, threshold 6.5, cusum 9.6,
                robust_z 3 + 0.0063 × state bytes per series, seasonal 18 + 0.0027 × state bytes per series
  SLO           1.5 a point added to buckets (warm-up part, coarse read), 6.2 a point evaluated
```

Each per-point price is 1.5 times the largest measurement (`test/cpu.bench.ts`, below); `base` and
the 500 per window are allowances, not measured. robust_z and seasonal scan their window at every
point, so their price grows with the state they keep (the same per-series estimate that bounds
their state, part 8; two sizes of each were measured).

**The check.** Plans and memory first (parts 12 and 13). Then, **before any window is fetched**,
the run projects its whole cost once: what it has spent (the series counts parsed), every counted
window at the points its count gave, and every window not counted at its steps times the rule's
bound (it was not counted because that fits one window per engine piece, so this is at most about
43,000 points a backtest window and 19,000 a warm-up's). That is an upper bound of what feeding the
windows costs, so a run the check allows is never stopped part-way. Over the budget the run is
refused: "only the series counts were read", or, when nothing was counted, "nothing was fetched".
When every read was counted the projection is the run's final account (tested). An answer carries
`cost.cpu: { modelledMs, budgetMs }`; an `over_budget` refusal carries `cpu` and `exceeded: "cpu"` (HTTP 422, beside
`plan`, `budget` and `memory`). (Before the series counts of part 13, the projection was made
before each window from the most series a window had shown, and could stop a run part-way.)

**Budgets** (`RulerLimits` fields proposed in `rules.v2.ts`, contract issue 18):

- `maxBacktestCpuMs` **20,000**: a backtest is one RPC call, its own invocation with 30 s. At the
  model's 1.5× margin a run at the budget is expected to use about 13 s here.
- `maxWarmupCpuMs` **5,000 per alarm**, shared by every warm-up the alarm runs (they share the
  alarm's 30 s with its ticks). Each warm-up **reserves** what is left (at most the whole) before it
  reads, so groups evaluated concurrently cannot both spend it, and gives back what it did not use.
  A warm-up priced over the whole budget is refused and its rule starts cold at once (the status
  says why). One that fits the whole but not what is left **waits for the next alarm**: status
  `pending`, no attempt counted, the rule skips its evaluation as for an engine failure, and the job
  survives eviction (it is a row). It is then warmed whole in that alarm, to the state of a rule
  created a tick later (tested against the library's own computation, through an eviction).

What this does not bound: the live ticks' own CPU (measured per tick in parts 8 and 10), and the
model's accuracy on Cloudflare's CPUs (calibrated here; see Risks).

### 15. Recorded samples through viz-ingest's `RecordedSamples` entrypoint (D45, D52)

**The call** (`src/recorded.ts`). Each flush of a group's recorded samples (before a rule that
reads one of them, and at the end of the group) is one `SINK.write(tenant, batches)` to
viz-ingest's `RecordedSamples` entrypoint (`contracts/ingest.ts`), bound in `wrangler.jsonc` with
`props: { caller: "viz-ruler" }`. The binding is the credential: no key goes with the call. The
tenant is the explicit first argument, the Ruler object's own (from its name, which the HTTP API
derived from a credential); every batch id starts with it (`<tenant>/<shard>/<group>/<rule
key>@<time>`). Nothing goes through Remote Write, and the service key writes nothing, while the
entrypoint answers by its contract.

**What the answer does.** A resolved call means every sample is durably appended; the tick goes
on (and only then: the next batch of the group is evaluated after the call resolved). A
rejection's message starts with the refusal word:

| Refusal | The ruler |
|---|---|
| `unauthorized`, `invalid`, `series_limit` | reports it on every rule of the flush (`sink: <message>`) at once, counts the flush in `samplesDropped`; never retried, never sent another way |
| `too_large` | splits the call in two by whole batches and sends both halves, down to single batches; a batch too large alone is reported like `invalid` (a batch is never split: its id names one rule at one time) |
| `backpressure`, `overloaded` | retried in the tick after the message's `retry after <n> ms` (at most 5 s, ended early at the group's deadline); three calls in all |
| `unavailable` | retried at once, as before; three calls in all |
| none (any other message) | the entrypoint did not answer by its contract: the same batches go through Remote Write over `INGEST` with the service key, and the Worker logs one line (no key in it). Without `INGEST`, retried like `unavailable` |

**Upgrade in place and rollback** (contracts/COMPATIBILITY.md §1, §3.3; `deploy/README.md`).
viz-ingest is promoted before viz-ruler and rolled back after it, so a ruler with `SINK` normally
meets an ingest that has the entrypoint (it shipped with D45, a release before or with this one).
It can still meet one without it: while a deployment propagates (both directions of skew), and
during a rollback of both below the release that added the entrypoint, when Ruler objects keep
the newer code for up to 30 s (`deferred 30s`) after viz-ingest is already back. Recorded samples
have no outbox (they are sent inside the tick; a tick that cannot deliver them drops them), so
without a fallback every recording rule due in that window would lose a tick. The fallback is
Remote Write, the path of the release before: re-sending is harmless on both paths (one value per
series and timestamp), and the key it uses is the one queries already hold (scopes `read` and
`write`, fixed by `contracts/control.ts`). It is taken only for a rejection with no refusal
word, so a refusal is never bypassed (D52). A ruler rolled back to the release before this one
has no `SINK` and uses Remote Write as before; the new ingest still serves it.

**Nothing stored changes.** No schema migration, no new format: recorded samples were never
stored, and the hand-off outbox to the notifier is untouched, so its rows written by either
release drain as before. The release is not forward-only.

**Exactly-once.** As before: at least once inside a tick, idempotent at the write path. A tick
that crashes after the samples were written and before it committed runs again and sends the
same batches (same ids, samples and time), which the write path keeps once (`recorded.test.ts`).
A flush given up on (three retryable failures, or one permanent refusal) is lost and counted,
as before; nothing re-sends it later.

### 16. Rule health survives a restart (D95, 2026-12-09)

**The bug.** Reported from a live stage: about half of the 30-second polls of `GET
/api/v1/monitors` showed monitors as `unknown` ("not evaluated yet"). A rule's health, error,
no-data flag and last evaluation lived only in memory (`GroupRt.rules`, written by `setHealth` in
`evalGroup`); an object rebuilt from storage (an eviction between alarms, a deploy, a reset)
answered `unknown` for every rule until its group's next tick. Alerts were not affected: they are
stored on transitions. Reproduced first (`test/health.test.ts`, the first test, run on the
unchanged code): after one tick and `evictDurableObject`, all three monitors went from `ok`,
`error` and `no_data` to `unknown`, with `lastEvaluationMs` null, in the monitors list, each
monitor and `/api/v1/rules`. Why no test caught it: `batch.test.ts` ("… survives a restart of the
object …") evicts and then runs a tick before it reads, so the tick recomputes what the eviction
lost; every read in `health.test.ts` after an eviction comes before the next tick.

**Other paths to the same symptom, found by reading the code.** (1) A save of a group carried a
kept rule's health only if the rule had an entry in the group's alert map (`commitGroups` looped
over `old.alerts`); a recording rule and a rule that had only ever failed have none, so any save
of the group (adding a monitor to it, say) made them `unknown`, without an eviction. (2) A group
moved to another shard (`exportGroup` / `importGroup`) arrived with every rule `unknown`. (3) Not a
path: every read of a group goes to the object named `<tenant>/<shard>`, the same object whose
alarm evaluates it, and `RulerIndex` only holds the shard count; a group found on two shards during
a move is read from its assigned shard, and both copies evaluate. All of (1) and (2) are fixed.

**The fix.** Ruler schema version 4 adds `rule_health` (`src/health.ts`, format
`store.rule-health` v1): one row per (group, chunk of 200 rules in evaluation order), each
evaluated rule's health, error (cut to 500 characters, in memory as in storage), no-data flag,
evaluation time and duration. A tick stages its health apart from memory; `commit` writes the
chunks in which a rule's health, error (compared exactly, apart from the counts in the ruler's own messages, `errorKey`) or no-data
flag changed, in the same transaction as the alert transitions, detector state and hand-off rows,
then adopts the staged health. The constructor reads the rows back (tenant named in the `WHERE`),
taking an entry only from the chunk its rule's current position puts it in, and deletes rows of
groups that no longer exist and chunks past a group's end. A
restored rule's last evaluation time is the later of its row's and its group's heartbeat cursor
(every rule a completed tick evaluates gets that tick's time); the group's last duration now rides
in the cursor. A save rewrites the group's rows from the health of every kept rule (a rule that
left loses its entry, so saved again it starts `unknown`); deleting or releasing a group deletes
them; group bundles carry them (`GroupBundle.health`, `contracts-proposal/rules.v2.ts`); turning
the dead-man's switch off deletes its row. A release before this one evaluates without updating the
rows and rewrites the cursor without its `ruleHealth: 1`; a load that finds such a cursor deletes
every row of the tenant, and the first tick writes the heartbeat with the flag at once, so a group
has rows again only once this release has evaluated, saved or imported it. The one case left is a roll forward before
that release's own heartbeat (Risks, "The rollback window of rule health").

**Write cost, measured here** (`test/health.test.ts`, `counters.sqlRowsWritten`): a tick in which
no rule's health, error or no-data flag changes writes **0 rows** (the steady-state tests of
`ruler.test.ts` still pass unchanged); a change writes **1 row per chunk holding a changed rule**:
1 for a group of up to 200 rules, 3 when an engine outage fails all of a 450-rule group and 3 when
it ends. A group's first evaluation writes one row per chunk. Modelled from that: a monitor
whose health changes twice a day writes about 60 rows a month ($0.00006 at $1 per million); the
alternative of a row per group per tick (D95 (a)) would be 43,200 a month for a 1-minute group.

**What is approximate.** After a restart, a rule's `lastEvaluationMs` (and the group's) is the
time of the last heartbeat (`heartbeatMs`, 5 minutes by default) or of its last change, whichever
is later, until the group's next tick; its `lastDurationMs` is that of its last change. Health, the
no-data flag and the error are exact, except that the ruler's own over-limit, state-size and
series-cap messages may show the counts of their last write.

**Adversarial review** (`design/reviews/d95-rule-health.md`, merge after fixes; findings and
dispositions there and in `design/REVIEW.md`). H-1 (major): the first version trusted every row
again at the first heartbeat after a roll forward, whichever groups that tick evaluated, so a group
not yet due showed its pre-rollback health as current after the next restart; fixed by deleting the
rows at a distrusted load (above), with the reviewer's two-group test, which fails on `7ac1da9`.
H-2: a chunk past a group's end, left by a writer that did not know the rows, overrode the current
chunk at every load; fixed by the positional check and the deletion at load. H-3: the rollback
window's text corrected (Risks). H-4: a rule over its group's limit wrote a row every tick (the
count in its message moves); fixed by `errorKey`, 0 rows a tick, measured. H-5, H-6: tests for the
surviving mutants and for orphan rows. Round 2 (merge after fixes, no blocker or major): R2-1, masking
every number hid 429 → 400 after a restart, so only the ruler's own counts are masked now (the
reviewer's two probes ported); R2-2, a test that the roll-forward delete names the tenant; R2-3, any
flag from 1 up is a flag.

*Verified (measured here, 2026-12-10, after round 2 of the review):* `health.test.ts` run against
`c37820e` (round 1's fixes) in a scratch copy: 4 of 27 fail (the reviewer's two mask probes, the
`errorKey` test, the raised-flag test), all pass now; the whole suite 449 of 449 in 26 files
(`health.test.ts` 27), `npx tsc --noEmit` clean, mutants 194–227 all killed. *Round 1 (2026-12-09):* the reproduction test failed on
the unchanged code and passes with the fix; `health.test.ts` run against `7ac1da9` (the first
version) in a scratch copy: 6 of 23 fail (the reviewer's F1, F2 and F4, the two H-2 and H-6 tests,
and the roll-forward test), all pass now; the whole suite with `--maxWorkers=2` and a fresh
`--fsModuleCachePath` 445 of 445 in 26 files (`health.test.ts` 23); `npx tsc --noEmit` clean;
deploy's script tests 236 of 236; mutants 194–223 all killed (below).

### 17. Destinations

**Where one may point** (`contracts/webhook.ts`, D112; control applies the same rule to the default
destination). `https:` to a public host name: not an IP address in any spelling, not a name without a
dot or under a reserved or private top-level name, and no user name or password in it. A config that
breaks the rule is a 422 with the path of the entry and what to do. Redirects are not followed: a 3xx
is a delivery that failed, and the history says to save the address the receiver points to. The message
may have arrived all the same (some receivers take a form and answer 302), so it is sent there again no
sooner than a repeat would be, or when the settings change (part 19).

An address stored before the rule takes nothing else with it. The config is compiled as it was
accepted (`compileConfig`, `stored`), and the address keeps its place in the list:

| Stored address | What becomes of it |
|---|---|
| over `http:`, with a user name or a password, or longer than 2,000 characters | still sent to, but nothing in this config can be saved until it is replaced: a config is saved whole. The user name and the password are not sent, and never were: `fetch` leaves them out (seen in local workerd) |
| an IP address, or a name that is not public | nothing can arrive there: each notification for it fails at once, with the reason in the monitor's history |

Both are named wherever a receiver is shown (`integrations[].problem`: the notifier's config, a
monitor's page), and so is an address set in control before the rule.

**What a read shows** (`redactConfig`, `shownAddress`). For many services the path of a webhook's
address is the credential: whoever has it can post there. So no read holds one, whatever the key: the
config, the outbox RPC, a refusal and a dry run show where an address points and a mark,
`https://hooks.example.com/…#7f3a9c21…`; a signing secret is `has_secret`. The mark is random and
stored (`meta`, k `marks`), so it says nothing about the address, and it is the same wherever the same
address stands: whoever may write the config can tell two on one host apart. It lasts as long as the
config holds the address; one saved by an earlier release gets its mark when it is first shown.

**What is sent back** (`keepSecrets`). An address in its shown form stands for the stored one, wherever
in the config it has moved to and whatever its receiver is called now, and it brings its secret along.
One that stands for no stored address is a 422, never a guess, and so is whatever a tool makes of a
shown one on its way (the `…` encoded, lost or read in another character set; the mark cut off): saved
as an address it would take the place of the real one, which nobody can read back out of viz. That is
why an address may have no fragment, and why the shown form has a `…` at both ends. The last one is
also how the release before this one knows a shown address, so a rollback is safe.

A full address without `secret` keeps the secret its receiver has for it; in a receiver of another
name it is a new destination. `has_secret: true` takes the secret stored for the address, and
`secret: ""` removes one. When several secrets are stored for one address and nothing says which is
meant, or `has_secret` is not what is stored, that is a 422 too. `PUT …/notifier?dryRun=true` asks the
notifier (`checkConfig`), because only it knows what a shown form stands for: it answers as the save
would.

**Fields viz does not use** are refused in a webhook, a Slack entry, an inhibition rule and `delivery`
(Alertmanager has more, `http_config` for one, and silence about them said that they worked). A config
saved before that keeps its notifications: such a field is not used, and is shown as `…`, because it
may hold a credential.

**What one receiver may spend** (`MAX_DESTINATIONS`, `bounded`): at most 16 destinations, its webhooks
and Slack entries together, and `delivery` within bounds (`max_attempts` 1 to 50, `base_backoff` 1s to
1h, `max_backoff` from that to 1h, `timeout` 100ms to 30s). Outside them is a 422. A stored config
keeps every destination it has, and a stored value outside counts as the nearest one inside.

**When the settings change** (`setConfig`, or another destination in control: `Notifier.adopt`, in one
transaction), whoever the new ones name is to know what fires, at once and once. People change them
*because* a receiver does not answer, so this is where an alert is lost most easily. A destination is
its address (kind, address, Slack channel), wherever in the list it stands and whatever its receiver
is called:

- **What it has been told (part 19) moves with it.** An address that goes to a receiver of another
  name is not told again. One that takes another's place has been told nothing, and hears what fires,
  also when the one before it had accepted that. (Alertmanager keeps what was told by the receiver's
  name and the place in its list, so there it is the other way round.)
- **A notification that waits stays** when its destination is still there and gets the same messages.
  It keeps its `Idempotency-Key` and its bytes, and is tried at once.
- **Any other is given up on** (`Notifier.settle`), and its group decides again: with a new key, in the
  format, with the channel, the address and the secret that stand there now. So a receiver that refused
  every message is told as soon as its `format`, `channel`, `max_alerts` or address is put right. The
  history of each monitor says why: "the settings were changed before this could be delivered", "the
  routes were changed …" or "the destination was removed …".
- **A group that will not speak to a destination any more** (it goes with a change of `group_by`, or its
  route leads elsewhere) first tells it which alerts are over since its last tick (`Notifier.lastWords`):
  the groups of the new settings are made of what fires. An end that waits like that, and has no group,
  is withdrawn when its alert fires again (`takeBackEnds`).
- **Nothing can arrive at its address:** the row stays (`dead`) and is not tried; the history has the
  reason. It goes when the address is replaced, or when there is nothing left to say.

Nothing is sent to an address the settings no longer hold, and a waiting row that is due is always
work the alarm does: `rearm` never arms for a time that `drain` would pass over. Every hand-off sets the
alarm for what is stored, also one that brings nothing new: the call before it may have stored the same
alerts and ended before it came to the alarm. What a request brings
that was out while the settings changed: a 2xx is a delivery; a failure counts against the address it
was sent to, and changes nothing the change has settled. If the change replaced that very
notification, its destination can hear the news twice, under two keys, because nobody knows at that
moment what will come of the request. The cases are those of an independent review, which made the
same changes to Alertmanager 0.29.0 beside viz (`destinations.test.ts`).

Two cases come from other releases. A row that an earlier release left with a destination that has
gone or changed is settled by the next alarm. A stored configuration that this release cannot compile
(after a rollback) says nothing about where rows go: they are kept, unsent, and looked at every 15
minutes (`UNUSABLE_CONFIG_RETRY_MS`) until a release that can read it runs. An alert that comes in the
meantime is kept too, and gets its group, and is told, when there is a config again (`groupFiring`).

### 18. Alarms that fail

An alarm sets the next one whatever became of it, also when it cannot work out when that should be, because the platform's own retry of an alarm that
threw ends after a few tries. What failed may fail again, so the next try waits:

- **Notifier:** a second after the first failure, doubling to a minute, with seeded jitter, until one
  works. What had committed stays (a decision, a row that was delivered and deleted); the rest is
  decided again. Asking control is part of it: a changed destination that cannot be stored leaves the
  old one in place, and is asked for again. What an object holds in memory counts only once it was read
  from storage in full (`loaded`): until then every call and every alarm reads it first.
- **Ruler:** five tries, 1 s to 30 s apart, then the normal schedule. Hand-off rows that wait are due
  at once after a tick that worked. After one that died they wait 30 s, because the tick may have died
  before it came to them, and would again.

### 19. When somebody has been told (D112)

**Told is what was accepted.** A destination has been told something once it answered 2xx. Only then
does the notification log of the group hold for it, does `repeat_interval` count, and does a monitor
say `lastNotifiedAt`. Until then the notification waits in the outbox, one for each group and
destination, and is tried again.

**Every tick of the group decides anew**, from what the destination had really been told:

- *The same to say:* the notification that waits stays, with its key and its bytes.
- *Something else:* a newer one takes its place and says all that the destination has missed.
- *Nothing* (the alert is over, silenced, acknowledged, or fires again after its end was not told): it
  is withdrawn.

So a receiver that comes back after an hour hears one message with the state now, not one for each
change, and nothing about alerts that came and went meanwhile. What it had been told before, it is
told the end of: an alert that is over is kept for that, a day at most (`END_KEPT_MS`), and makes room
when a tenant is at `maxAlerts`. A destination that has heard of an end is not told it again while the
alert is kept for another one, or for the inhibition rules.

**A try without an answer may have arrived:** nothing within `timeout`, a connection that broke, a 504,
Cloudflare's 520 and 524, or an object that stopped while the request was out (`meta`, k `sending`,
names the rows of the pass). So may one that was answered with a redirect. What such a try said counts as perhaps heard: its end is told too, and an
end that perhaps arrived is taken back when the alert fires again. A receiver that answers with an
error of its own has not taken it.

**How often it is tried** (`waitMs`), with a seeded jitter of half to the whole of the wait:

| The address has failed | Wait until the next try |
|---|---|
| for the first time | `base_backoff` (1 s), then twice as long each time, up to a minute |
| for longer than 100 minutes | a hundredth of that time, up to `max_backoff` (5 min) |
| with a 3xx | `repeat_interval` (4 h); 4 h (`END_AGAIN_MS`) at most for a message that tells of an end, and always for one that tells only of ends |

After a 3xx the message may be there, so its copies come no closer than repeats, under the same key: six
a day at the default, and the end of an alert for a day. A change of the settings, or something new to say,
does not wait for that. While somebody has acknowledged the alerts it is about, no copy is sent.

A `max_backoff` below a minute holds for the first `max_attempts` tries; from then on the longest wait
is at least a minute.

Every notification has its wait, and every address has one (`meta`, k `failing`), so one that is gone
costs little more however much waits for it. Whether a notification that was never tried waits for its
address depends on what the address answered (`isAway`):

- *Nobody is there* (no answer, 408, 429, 502 to 504, 520 to 530): it waits with the others, a minute at
  most.
- *The receiver answered with an error of its own* (any other 4xx, or a 500): that may mean only the one
  message, so the new one is tried at once.

**Up to five addresses are sent to at the same time** (`maxDeliveries`; an object may have six requests
out, and one stays free for control's destination), and one address gets one message after the other. So
an address that takes its whole `timeout` holds up what waits for the same address, and one of five
places. An address where nobody is there takes at most four of them: one is left for a receiver that answers.

**While requests are out the alarm goes on working** (`alarm`, `somethingToDo`): it waits for the first of an
answer, a change (every call that changes something wakes it, `rearm`) and the next time something is due, and then
does what an alarm does. So groups look at their own times, a new alert is told at once to whoever is not
being asked already, and a pause ends when it ends. What is out is not decided again until it is
answered. An alarm handler may run for 15 minutes; after ten it begins no more requests, ends when those that are out have,
and another goes on. A call that comes while requests are out sets the stored alarm to now: that one counts only if the
object stops, and then whoever was being told is asked again at once (`sending`).

**A route keeps its groups when its place changes** (`carryGroups`): the stored keys of groups hold the place
of their route in its list, so the groups move to their new keys, with what they have told and what waits. A route is known by its
matchers and the route it is under; of several with the same matchers the one with the same receiver is meant.
The `groupKey` in a message does not hold the place (`GroupBody.name`).

**Several rules with the same name and labels have one alert** (`applied`, `StoredAlert.others`). It fires while one
of them does. Each is held to what was last heard of itself, so an end, however late or often it comes, counts for its own
rule only. What is shown (value, annotations, monitor) is that of the rule that is left. Every
monitor that shares the alert has the messages sent from then on in its history.

**The watchdog's alert goes only to who is named for it** (`isWatchdog`, `Route.watchdog`): a route that matches
`alertname` with `DeadMansSwitch`, in full or by a pattern that not every name passes, or one under such a route. A route
that takes whatever comes does not get it. A rule of the tenant with the same name and labels shares the alert. When that
rule ends, the alert is over for every group but the watchdog's (`ownEnd`), is told so, and then leaves those groups.

**The groups that an earlier release's one default group became** (`splitDefault`) share its `groupKey`. While one of them has an
alert that fires, a message with only ends of another says `status: firing` (`alsoFires`, `About.also`). One that waits while that changes is decided again.

**Who a monitor tells** (`notifies`): while it fires, the receivers of its alerts. Before that, those that its own
labels lead to; `notifiesDependsOnSeries` says that a route can go by a label that only the series have (`mayTakeOthers`).

**What the history says.** A notification counts as failed, with the reason, once the receiver has
refused it or `max_attempts` tries at its address were in vain; everything that waits for the same
address says so too. It is tried on, and when it arrives the entry says so instead. One that is given
up on says why after the last answer, for example `HTTP 503; the alert was over before this could be
delivered` (`GIVEN_UP`).

**What a monitor says.** For each firing alert: `lastNotifiedAt`, when a destination last accepted a
notification that lists it; `nextRepeatAt`, only of destinations that nothing waits for; and
`lastFailure`, the destination that should have been told and has not accepted it: when it was last
tried, receiver, integration, Slack channel, the reason, and when it is tried next. The monitor itself
carries the latest of the first and the newest of the last, so a list can say that nobody was told.

**Stored.** `outbox.about` (schema version 2) holds what it takes to decide again; a row of an earlier
release has none, and counts as one whose destination may have heard anything. One that such a release
had given up on is tried again if its alert still fires, from the first alarm on: the upgrade itself sets
none, so that is the next change, repeat or dead-man's switch. After a rollback that release goes on with the
rows by its own rules: `max_attempts` ends them.

### 20. What a row holds (D112)

Labels and annotations come from telemetry and can be of any length; a row of a Durable Object's SQLite
cannot. The rows that hold them are bounded in bytes (`src/sizes.ts`), for 2 MB a row, the limit that
Cloudflare documented for long (its page said 8 MB on 2026-12-24; local workerd takes 8.1 MB):

| What | At most | What becomes of the rest |
|---|---|---|
| the labels of one alert, as JSON | 120,000 bytes (110,000 where the ruler keeps them, before the external labels) | the longest values are shortened until all fit; each ends in `…`, and `viz_truncated` says how much of it is there. `alertname` stays, and so do the names of the others unless the names alone take more than half |
| its annotations | 80,000 bytes | the same |
| the body of one notification | 1,000,000 bytes, one alert at least | the alerts that do not fit are counted in `truncatedAlerts`, as those over `max_alerts` are |
| a line and the title of a Slack message | 5,000 and 1,000 characters; 20 lines | shortened, with how much is there; "… and 7 more" |
| one hand-off row | 1,000,000 bytes, 200 updates | the next row |
| a monitor's transitions, and its notifications | 1,000,000 bytes each, and the number of entries as before | the oldest go, and are counted in `dropped` |
| the alerts of one rule | 16,000,000 bytes | the rule has an error that names the longest label, and nothing changes |
| the labels of an SLO rule's series | 1,000,000 bytes | series that are gone make room, oldest first; if those that are there are too long, `series_cap_exceeded` names the longest |

**Which alert it is** is decided from the whole labels, so two that differ only in what is cut off stay
two alerts, though they read the same. Routes, silences and inhibition rules see the shortened values, so a
silence made from one of the two silences both. An alert stored by an earlier release is shortened when it is read.

**What was cut is said where people read it:** in the message, by an annotation `viz_truncated` that names
what was shortened (20 names at most, then how many more), and in the monitor's history, by
`truncatedAlerts` and `shortened` on the notification's entry.

### 21. SLO buckets that hold every event once (contract version 6, D117a)

**What was wrong.** A tick asked the SLI over one interval: `increase(x[1m])`. PromQL's `increase`
needs two samples inside its range. With a sample a minute, the default of Prometheus and of the
OpenTelemetry SDKs, a bucket of one minute holds one, so every bucket was empty and an SLO monitor
said `ok` through a total outage. With two to twelve samples a bucket nearly every bucket was a few
percent off: `increase` leaves out what was counted between the last sample of one bucket and the
first of the next, and scales the rest up to the width of the bucket.

**What is asked now** (`src/sli.ts`, which explains it). A counter's value at a time is its last sample at
or before it; a bucket is the difference of that value between its two ends, so one bucket begins where
the one before ended. In PromQL, for a one-minute bucket:
`sum_over_time(irate(last_over_time(x[5m])[30s:15s])[1m:15s]) * 15`. The cells of 15 s are there for
restarts: what was counted before one lies in an earlier cell. The selector is shifted by what the
evaluation time is past a multiple of 15 s, so the bucket ends exactly at the tick. Two samples may be five
minutes apart, less a little (three buckets, where that is longer); further apart, nobody can say when the events between them
happened, and they are not counted. Only `increase(<selector>[$window])` and `rate(…)` are
counted, with or without an `offset`; an SLI that uses `delta`, `irate` or the like is left as it is written, and saving it warns
that it needs two samples in every bucket. The compliance window's buckets of ten minutes and more
are read with plain `increase`: what is lost at their ends is less than a sample in ten.

**Measured here** (viz's engine, and Prometheus 3.8.0 as a program over the same samples: the same
number in every bucket of every case). Three hours of three pods' counters, 42 cases: samples
steady, 3% of them missed, or eight restarts:

| buckets of | a sample every | `increase(x[I])`, as before | counted |
|---|---|---|---|
| 1 min | 5–30 s | 97.0–101.3% of the events; 174 to 180 of 180 buckets wrong | 100% (99.5% with restarts at 5 s: 5 of 180 buckets wrong) |
| 1 min | 45 s | 31–33%; two buckets of three empty | 100% |
| 1 min | 60, 90, 120 s | nothing | 100% |
| 10 s | 5 s | 94.6–101.9%; nearly every bucket wrong | 100% (one bucket of 1,080 wrong, with restarts) |
| 10 s | 10, 15, 20 s | nothing | 100% |
| 5 min | 60 s | 97.9–100.9%; every bucket wrong | 100% |
| 5 min | 5, 10 min | nothing | 100% |

**Late samples and skipped evaluations.** A sample seldom arrives in the second it was taken. Each tick
therefore reads its own bucket and again those that ended in the last two minutes (three buckets at one
minute; one range request), and corrects what has changed, in the budget too. While a late sample still turns up
in the oldest quarter of what a tick reads, the next one reads twice as far back, up to 60 buckets; evaluations
that were skipped or failed are filled in the same way. If the engine refuses a read as over a limit, the same
tick asks for the usual ones only, and if that is refused too for its own alone (`askForLess`): at most two requests
more, one when nothing was owed, and no bucket is lost. How much the rule reads is stored with that tick's rows, no row
more. Only a rule whose own bucket alone is refused fails, and it stores nothing: after an eviction it asks for
all it wants once more. `slo.message` then says that samples which
arrive after their evaluation are not counted. After five answers the rule asks for more again, a step at a time, and
then for what it had not read again meanwhile (`noteRefusal`, `noteAnswer`): at most 60 buckets back, and not what a refused read
was for. Events that came later than that are missing from the buckets, and the budget figure can be off for the whole compliance
window. Where the longer read is refused again it waits for ten answers, then twenty, forty, and sixty from then on: a limit that
stays costs a refused request at first after 5, 10, 20 and 40 evaluations, and at last at one in sixty. The state after a tick is the one a
warm-up from history would give at that time, which `test/slo-count.test.ts` checks with samples up to
110 s late, evaluations skipped for six minutes, and evictions.

**A good count that arrives after its total.** Different series of one scrape can travel in different requests. When a tick
falls between the total and the good count, the newest bucket reads as failures alone; at a sample a minute that is a
whole minute of them, enough for the page of a 99.9% objective. The next tick corrects it, but finds the next bucket so. For
`{ good, total }` an alert therefore must also hold for the windows that end one bucket earlier (`windowsBefore`). It costs
one interval of delay, for this form only. The budget figure still has the newest bucket as it is, until it is corrected.

That supposes that the bucket before has been read a second time. Where the next evaluation does not read it again (the engine
refuses, evaluations were skipped and the read does not reach back to it, an evaluator answers one time only), it is taken out and counts
as missing until a later read has it (`takeOut`). A rule that can read only its own bucket is `warming` after a few
evaluations and says why; it does not page, for an outage either. `{ bad, total }` has no such limit.
A good count that comes later than one interval after the total can still page: more than ten seconds at an interval of 10 s, though
for the default page it takes more than one such bucket (measured here: 30 s behind did not page, 58 s did).

**No events to judge.** `slo.status` is `no_data`, with a sentence that says what is missing, when the SLI
returns no series; when it has had no value for the shortest alert window; when it has counted no event
over the longest one; and when a series that had events has had none for at least the shortest window and
more than twice as long as it ever paused before (measured against its own record, so a service that is
quiet at night, or a job that runs hourly, is not taken for one that has stopped). A series that is silent like this stays so
until an event is counted, also when the events it was measured against have left the window. The monitor's
state is then `no_data`. It raises no alert by itself: that is the no-data policy's work
(`noData: alerting`), which starts when the SLI returns nothing. After the last sample of a counter that is
five minutes later (its value is looked for that far back).

**Cost, measured here** (the engine's own count of samples, the median of 15 runs in Node). One tick over 1,000 series
sampled every 15 s: 4,000 samples and 2.0 ms before, 32,000 and 3.5 ms now; at 60 s, 1,000 and 0.7 ms before,
8,000 and 2.4 ms now; 100 series at 15 s, 400 samples and 1.1 ms before, 3,200 and 1.0 ms now. A warm-up of three days at one minute over 50 series: 864,000
samples and 75 ms before, 865,000 and 207 ms now. Rows written: three a tick, and a fourth when a late sample
changes a bucket of the block before (at most the first two ticks of 60). The query is still split over the engine's leaves.
The factor of 8 is that of a one-minute group: three buckets and five minutes before them, eight minutes instead of one. A group of 10 s
reads 13 buckets and five minutes before them, 430 s of samples instead of 10 every ten seconds: 43 times as many
(worked out, not measured).

**On Cloudflare** (stage `notify`, 2026-12-31, `spikes/s35-notify-stage/`; the tests are in `e2e/suites/monitors.e2e.mjs`): a backtest
over an hour of samples a minute apart finds the outage in them (MON-34). Live, evaluated every 10 s, a rule fires at the evaluation the
counts give: the seventh with a sample before each (MON-33), the sixth with one before every second (MON-34b).
One whose counters do not exist is `no_data`. Not measured there: the time a tick takes, and late samples.

**Rules saved before.** The stored rule is unchanged (its expression is the author's SLI over one interval, as
`store.slo-rule` v1 has it; the API shows what is evaluated), and so are the rows of its state. Every
SLO rule is warmed from history once more when this release first loads its object: the ruler's heartbeat says whether the
buckets are counted (`sloCounted` in the cursor row, and in a bundle that moves a group). Until that is done, and for good if
history is refused as too large, the rule goes on with the buckets it has, and its alerts with them. A read that fails is tried
again after 30 s, then after twice as long each time, 15 minutes at most, nine times in about an hour (`nextAttemptAt`): during a deploy the
services it reads from are replaced too. (A new rule waits for its history and has three attempts, as before.) An earlier release
that takes over reads everything it reads today and adds its own buckets; its heartbeat carries no such mark, so
the next one that counts reads history again.

### Versioned storage and formats (`contracts/COMPATIBILITY.md`)

- **Storage.** `Ruler`, `Notifier` and `RulerIndex` open SQLite in the constructor, inside
  `blockConcurrencyWhile`, with `openSchema` (`contracts/schema.ts`) and their spec in
  `src/schema.ts` (`ruler.Ruler`, `ruler.Notifier`, `ruler.RulerIndex`). Version 1 of each is
  the schema exactly as the pre-versioning constructors created it, so their storage is
  adopted without a row changing. The JSON in `spec`, `body`, `updates` and `v` columns is part
  of the schema.
- **Refusal.** Storage a newer release migrated past what this code may read: every Ruler and
  Notifier RPC answers `{ status: 'schema_too_new', … retryAfterMs }` (the guard that already
  answered `wrong_tenant` asks first), the registry's methods throw `SchemaTooNewError` (their
  results have one shape), the HTTP API answers 503 (`schema_too_new`, `Retry-After`; the
  Prometheus routes `errorType: unavailable`), and the alarms only re-arm themselves. A ruler
  whose notifier refuses keeps the transition in its hand-off outbox and retries it, as for an
  unreachable notifier.
- **Contract.** `contracts/rules.ts` gains `Refused = WrongTenant | SchemaTooNew`, and every
  RPC result that could be `WrongTenant` can now be `Refused` (`contracts-proposal/rules.ts`
  copies it; `rules.v2.ts` uses it).
- **Formats** (`FORMATS` in `src/schema.ts`, each pinned by `test/golden/formats/`): the
  hand-off to the notifier (as sent and as stored), the hashes that name stored state (rule
  keys, alert fingerprints, `hash64`), the notification idempotency key, the registry
  partition and group placement, the webhook body with its `X-Viz-Signature`, and the rule-file
  export. A change to any of them is caught by a golden test (mutants 57–59).
- **When somebody has been told** (part 19, D112) adds, additively: `Notifier` migration 2 (the
  column `outbox.about`, null in the rows of earlier releases; `readableFrom` 1: `compat` stays 1, so
  the release before can open the storage and stays a rollback target; golden
  `test/golden/schema/notifier.v2.json`), two rows of `meta` (`failing`, `sending`) that a release
  before does not read, and optional fields of a stored group: `n0`, and `at` and `maybe` in an entry
  of its log.
- **Rule health** (part 16, D95) adds, additively: `Ruler` migration 4 (the table `rule_health`,
  `readableFrom` 1: `compat` stays 1, so releases knowing migrations 1, 1–2 or 1–3 can open it and
  stay rollback targets; golden `test/golden/schema/ruler.v4.json`; storage at version 3 upgrades
  with no health rows, every rule `unknown` until its next tick, `health.test.ts`), the format
  `store.rule-health` v1 (golden `test/golden/formats/store.rule-health.v1.json`), a sixth number
  per group in the cursor row (the group's last duration) and its `ruleHealth` flag, which a
  release before reads past. During a rollback to such a release the rows are not updated, and
  are distrusted on the roll forward (part 16).
- **SLO rules and warm-ups** add, additively: `Ruler` migration 3 (tables `slo_state` and `warmup`,
  `readableFrom` 1: `compat` stays 1, so releases knowing migrations 1 or 1–2 can open it and stay
  rollback targets; golden `test/golden/schema/ruler.v3.json`; storage at version 1 or 2 with data
  upgrades without a row changing, `compat.test.ts`), the optional `sloRules` field of a stored
  group (absent when none), and four formats: `store.slo-rule`, `store.slo-state`, `store.warmup`
  and `annotation.slo-detail`, each v1 with a golden file. During a rollback to a release without
  them, SLO rules are not evaluated and their rows wait; an anomaly rule a rolled-back release
  evaluated is warmed when this release returns only if its job was still pending.
- **Windowed detector state, `store.anomaly-state` v2** (part 8, "Windowed detector state as Float64
  ring blocks"): readers first. This release reads v1 and v2 and writes v1 (the version gate
  `ANOMALY_STATE_WRITE` is 1); the release after one with this reader in production sets it to 2
  and writes v2 for robust z and seasonal, with this release as its rollback target. No schema
  migration (same table and column, `compat` stays 1). Goldens: `store.anomaly-state.v1.json`
  (produced by an EWMA rule, and read back) and `store.anomaly-state.v2.json` (a robust z rule with
  the gate on: the head, an implicit block and an explicit one, read back); the golden check allows
  a file of a version this release reads before it writes it.
- **Anomaly rules** add, additively: `Ruler` migration 2 (the table `anomaly_state`,
  `readableFrom` 1: `compat` stays 1, so the previous release can open the storage and stays a
  rollback target; golden `test/golden/schema/ruler.v2.json`; storage at version 1 with data
  upgrades without a row changing, `compat.test.ts`), the optional `anomalyRules` field of a
  stored group (absent when a group has none, so such groups are stored byte for byte as
  before), and three formats: `store.anomaly-rule` (the stored rule, its key and its export),
  `store.anomaly-state` and `annotation.anomaly-detail`, each v1 with a golden file. During a
  rollback to a release without them, anomaly rules are not evaluated (that release reads
  `rules` only) and their state rows wait untouched.

### Kept from before (unchanged in behaviour)

**Rule model and templates.** The Prometheus rule-file shape; unknown fields rejected; every
error with a path and a fix; nothing saved unless the whole file is valid. The template
subset (`$labels`, `$value`, `$externalLabels`, `humanize*`, `printf`, `toUpper`,
`toLower`, `title`, trimming) parsed to a tree and interpreted; no `eval`.
`test/app-mock-render.test.ts` (2026-12-05) holds the app mock's copy of this rendering
(`app/mock/render.ts`; the app is built from an export without the ruler's sources, so it may
not import `src/template.ts`) to the ruler's: identical text for the mock's templates over fixed
and 2000 seeded values. Mutant, on a scratch copy: the copy's `humanizePercentage` at 3
significant digits instead of 4; killed by this test (`0.413%` against `0.4135%`).

**Scheduling and state.** One alarm at the earliest group deadline; aligned evaluation times
(`offset + k·interval`); groups due together run concurrently (at most 4); a late alarm
evaluates the latest due time once and counts the gap. The alert state machine transcribes
`AlertingRule.Eval` (prometheus/rules/alerting.go). Alert rows are written only on
transitions, in the same transaction as the hand-off row and the monitor's history entry;
memory is swapped after commit and rebuilt from SQLite in the constructor.

**Notifier.** Routing (`match`, `match_re`, `matchers`, `continue`), `group_by`,
`group_wait` / `group_interval` / `repeat_interval`, inhibition with `equal`, silences,
resolved notifications, `send_resolved`, webhook (Alertmanager v4 body) and Slack. Decision,
notification log and outbox row in one transaction; `Idempotency-Key` =
hash(tenant, receiver, integration, group key, group creation time, state hash,
notification number); seeded backoff (part 19).

**Regular expressions in matchers** (D142) are those of Prometheus: Go's syntax, matched against the whole label value, in time in proportion to it
(`contracts/regex.ts`). `.` takes every character, a newline too, as in Prometheus; in Alertmanager it takes no newline. What differs from the
releases that used JavaScript's: `\s` has no vertical tab and no blanks outside ASCII; `.` is a whole character outside the Basic Multilingual Plane
too; `[[:alpha:]]`, `\pL`, `\p{Greek}`, `\Q…\E`, `\A`, `\z`, `\a`, `\101` and `[]a]` mean what they mean in Go, where they were letters, other
characters or nothing. Refused now: look-around, backreferences, `\uXXXX`, `\cX`, a backslash before a letter that means nothing, `[]` and `[^]`,
repetitions over 1,000, and an expression with more than 4,000 states. Some forms are read and cannot be saved yet ("Not implemented").

Which routes an alert takes follows from its labels and the config, and not from what was matched before. An expression becomes a table when the config
is read; where that would be too large, it is matched with its states and counts as often as it has states. Asking about a label costs the bytes of its
value times what the expressions on that label count. Where that is more than an alert may cost, the labels are asked about from the cheapest on, and no
expression is asked about the rest. A route that was not asked is not taken, and a silence or an inhibition rule does nothing by it; an alert that
would come to no address for that reason takes the first such route that sends somewhere. `notifiesNotAsked` of a monitor names the label where a route was left out for it, a note beside
a saved config says which labels have less than 200 bytes of room, and a silence says it in `problem`. Since nothing is set aside, the same config
saved again changes nothing, and a silence that is deleted leaves nothing behind; `test/matchers.test.ts` holds both.

A stored expression that cannot be read is neither yes nor no. A route whose other matchers hold is taken, with one group for all its alerts and for those of every route
below it, the search goes on after it, and the route above it is taken too unless one below it holds for certain. Groups that an earlier release made for
such a route become that one group when the object loads, with what they have told. An inhibition rule and a silence do not hold by it. `GET` names it
with what follows (`problems`, `problem`). The bounds:

| What | At most |
|---|---|
| Characters and states of one expression | 1,024 and 4,000 |
| Matchers of one config, and their characters | 4,000 and 262,144, counted before any is read |
| Tables of one config, and those of all silences | 4 MiB each, and 50,000,000 steps to make them; the first in the config come first |
| States of the expressions without a table, in one config or all silences | 200,000, with a quarter of the characters of all |
| Different Unicode categories and scripts, likewise | 8 |
| What one alert may cost | 50,000 for routes and inhibition rules, and as much for silences |
| Errors listed for one save | 50, and how many more |

What an alert was answered is kept in memory beside it, as a bit for each route, rule and silence, until its labels, the config or the silences change.

**Dead-man's switch, health, classification, limits** as before: shard 0 carries
`DeadMansSwitch`; `health()` per group; cost class `tail` / `recent` / `rollup` at save;
limits on groups, rules, alerts, annotations, silences; every SQL statement on tenant
data names the tenant.

## Not implemented

- **Telling somebody by another way that a receiver is gone** (part 19). The monitor, its history and
  the list of monitors say who could not be told and why; nothing is sent anywhere else about it.
- **In the app:** `notifiesDependsOnSeries` and `lastFailure` (part 19; the monitor's history does show who was not told),
  `integrations[].problem` (part 17), `problems` of the notifier's config and `problem` of a silence (D142), and `truncatedAlerts` and `shortened` of a history
  entry (part 20). The API answers them; no screen shows them yet.
- **A bound in bytes for the row of a notification group** (part 20): see "Risks".

- **Some of Go's forms in a new matcher** (D142): `(?i)`, `(?s:…)`, `(?P<name>…)`, `\pL`, `[[:alpha:]]`, `\Q…\E`, `\A`, `\z`, `\a` and `\x{…}` are read
  when they are stored, and refused when a config or a silence is saved, with what to write instead: the release before cannot load them or reads them
  as something else. The next release takes them.
- **The detector status of anomaly and SLO rules after a restart** (part 16). A rule's health
  is stored; its detector's own status of the last evaluation (`anomaly.status` and `scored`,
  `slo.status`) is not, and reads `unknown` until the next tick. The monitors list's state does
  not depend on it (only `warming`, which comes from the stored warm-up).

- **The engine side of the contract as an RPC.** viz-query exports no entrypoint, so there is
  no `EVALUATOR` binding: a group's batch is N HTTP requests in sequence, not one plan with
  shared scans (DESIGN §7), and the ruler needs a stored service key (part 9; "Needed
  changes"). Recording rules no longer need it, but for the fallback (part 15).
- **Recorded samples (part 15):** an outbox: a flush given up on is lost (counted), not kept and
  re-sent later; the fallback's removal (it goes once every viz-ingest release that may run has
  `RecordedSamples`, "Needed changes"); a count of fallbacks in `health()` (only the Worker's log
  says, see "Contract issues"); a per-rule report of a flush that failed in part (after a
  `too_large` split, every rule of the flush shows the error, including those whose batches were
  written); chunking a flush before the call (one call carries the whole flush, so a flush past
  the RPC's message size limit, 32 MiB on Cloudflare per its documentation, not measured here,
  fails without a refusal word and falls back to Remote Write, whose 8 MiB body limit it also
  exceeds); the behaviour on Cloudflare of a binding to an entrypoint the serving viz-ingest does
  not export (not measured: workerd refuses to start such a binding, so the tests stand in an
  entrypoint without `write`).
- **Selectors from validation.** `/api/v1/plan` parses and plans but reports no selectors, so
  `Validator.selectors` stays empty and same-tick dependencies are still found by text.
- **Email notifications** (control's `notifications.email`): stored there, sent by nothing.
- **A test notification when a destination is saved**, and a check that it answers.
- **Same-tick dependencies the text does not show** (regex or wildcard name matchers), see
  part 1. A parse-based analysis needs `Validator.selectors` from the engine.
- **`match[]` on `/api/v1/rules`** (refused, not ignored).
- **`startInvestigation`** is stored and shown; nothing starts an investigation (the
  Workflow does not exist).
- **From review M11:** a "test notification on save" option and a page / message-only
  severity field. Severity can be a label today; neither is a monitor field.
- **Escalation, on-call schedules, notifying people by name.** "Who was notified" is the
  receiver and integration (and channel), not a person.
- **Authentication other than API keys** (OAuth/OIDC for people, design §9), rate limits
  per key, and pagination of `GET /monitors`.
- **A background reconciler for interrupted shard moves**: the next write finishes them.
  Shard count never shrinks; there is no merge of under-used shards.
- **`ALERTS` / `ALERTS_FOR_STATE`** are defined (`syntheticSeries`) but not written;
  **staleness markers**; **LogQL / TraceQL rules** (and so LogQL / TraceQL SLIs).
- **Anomaly defaults (part 8, D33):** the frozen 4,000-point window within the default limits (it
  needs the window stored incrementally: the ring blocks this release reads, written once the gate
  is on in a later release; even then it is not to become the default without D33 being taken
  again); a CPU calibration of robust z in workerd at 1,500 or 4,000 points for history runs (the D51
  price is extrapolated from 288; only live ticks were measured at those sizes, part 8); a
  per-series check at save that uses the longest number encoding (the estimate is 36 bytes a point
  for robust z, the longest encoding 39.7, so a window above about 1,600 can pass the save and be
  refused at run time; likewise a daily seasonal rule at a 1-minute interval, estimated 59 KB,
  measured up to 68 KB; as version 2 the size does not depend on the values); the published design
  page was not regenerated.
- **Windowed detector state (part 8, store.anomaly-state v2):** writing it: the gate is 1 in this
  release, by decision (D60, readers first); the release record does not carry format versions, so
  the rollback tool cannot refuse a rollback below the reader once a release writes v2 (D46's "would
  change if"); version 2 for EWMA, threshold and CUSUM (their state is a few numbers; version 1
  writes them in one row a tick); a sparse encoding for seasonal (a block of a series with gaps costs
  its full 1,319 bytes); blocks written less often than every tick (each tick still writes the head
  and the current block).
- **Anomaly rules (part 8):** the cross-series detector; STL refits and PELT as scheduled jobs; a
  placement that knows the per-object state budget (a save over it is refused, not moved to
  another shard); state written less often than every tick (each tick costs at least one row per
  rule, two for robust z and seasonal, measured below).
- **SLO rules (part 10):** OpenSLO or Sloth file import; a Prometheus export of an SLO rule (with
  `?extensions=false` it is left out whole and listed; Sloth-style recording and alerting rules
  could be generated from it); a latency SLO written as a histogram threshold (the author writes
  the bucket counts as good and total); the burn rates or the remaining budget as series (nothing
  is recorded; the budget is in the alert, `slo_detail` and the rule's status only); a label naming
  the window that burned (it is in the annotations); the budget figure's far edge moves one coarse
  bucket (an hour for 30 days) at a time; rings for intervals finer than 100,000 buckets in the
  longest window (refused at save).
- **Warm-ups (part 11):** a warm-up that was refused or failed is not tried again later (the rule
  warms live); the cost is asked at the first tick, not at save (the save answers the class of the
  read, not its planned cost); the plan does not count the shards' tail; a warm-up runs inside its
  group's tick, so that tick's batch waits for it (one engine call at a time per object), and big
  warm-ups are not spread over several ticks: one over `maxWarmupCpuMs` starts cold (part 14).
- **Backtests (part 12):** anomaly and SLO rules at a step other than their interval; recording
  rules; **resumable or asynchronous runs**: a backtest or warm-up over its CPU budget is refused,
  not continued across invocations from a persisted cursor (part 14, D51), and the request holds the
  object for its duration; a CPU model measured on Cloudflare (calibrated here, part 14);
  sizing windows without a second scan (the count query reads the data again; an engine plan that
  reported series per step would make it unnecessary, "Needed changes" 4).
- **Notifier:** mute / active time intervals, notification templates, receivers other than
  webhook and Slack, `/api/v2/alerts` ingestion, editing a silence, updating a Slack message.
- **Metrics about itself** (`viz_rule_evaluations_total`…): `health()` only.
- **`DESIGN.md` / `DECISIONS.md`**: the earlier tasks' items under "Contract issues" (13) are
  still not made. Anomaly rules are in DESIGN §7 and D33; SLO rules, warm-ups and backtests in
  DESIGN §7, D42, D43 and D51; the recorded-samples sink in DESIGN §7 and D52; the published design
  page (`design/artifact/viz-design.html`) was not regenerated for any of them (outside this
  component).
- **Production deployment.** The pipeline deploys viz-ruler (`deploy/workers.json`); it has run
  on Cloudflare only as a staged trial, since destroyed (`deploy/README.md`, "Trial 2"). The
  ruler has not written through `RecordedSamples` on Cloudflare: Trial 3 measured the entrypoint
  through a probe Worker standing in for the ruler. Not deployed in this change.

## Verification

Every answer is held against `openapi.json` (2027-01-01, D124): `test/api.ts` passes what the tests get through `docs/test/document.mjs`. Its first run found 400, 413 and 503 missing
from most operations, and two paths that refuse in Prometheus' form and not in the other; the document has them now. 731 of 731 in 34 files, `tsc` clean. Mutants 503 and 504, on a copy: 2 of 2 killed.

`dryRun` is read by `contracts/dry-run.ts`, as in control (2026-12-31, D139): `http.test.ts` and `monitors.test.ts` 49 of 49, `tsc` clean, the seven mutants about it (33, 260 to 265, on a copy) killed.

Bodies up to their limit, and `no-store` and `nosniff` on every answer (2026-12-24, again 2026-12-31 after merging `main`): 451 of 451
tests in 26 files, `tsc` clean. The two new tests are in `http.test.ts` and fail on the source before; two mutants on a copy (`readCapped`
comparing only at the end, `nosniff` on success only) are killed.

```
npm test                # 731 tests in 34 files, in workerd, at most 2 workers (npx vitest run --maxWorkers=2 --fsModuleCachePath=<fresh dir>): all pass (the `*.bench.ts` files run only under `bench:*`); last run 2027-01-01, with main at 61db654d
TEST_ANOMALY_STATE_WRITE=2 npx vitest run --maxWorkers=2   # the same 419 (not re-run for D95) with every test Ruler object writing store.anomaly-state v2 (the next release's gate): all pass
npx tsc --noEmit        # clean (2026-12-31)
cd ../deploy && node --test --test-concurrency=2 'test/*.test.mjs'   # the deploy scripts' tests, among them the release's schema and format checks (release-checks, release, upgrade-production): 236 of 236 pass with ruler schema 4 and store.rule-health v1 (2026-12-09); deploy's vitest half (the gateway) was not run, nothing it covers changed
node scripts/alertmanager.mjs <binary>   # what the released Alertmanager does with the failing receivers of test/fixtures/outages.json, in real time (about 6 minutes; needs no network): writes test/fixtures/outages.alertmanager-0.29.0.json, which test/alertmanager.test.ts compares with. The binary is the one in alertmanager-0.29.0.linux-amd64.tar.gz of the official release (Apache-2.0; sha256 of the binary 8eb573815ff19c822427b2c8f0028774cef6446501fc64fb18aa4a09ff22a6b4), fetched by hand and never committed
npm run independent     # capture, then Prometheus' own code (Go, tools/promcheck): 2 Go tests pass (not re-run in the anomaly change)
npm run mutants         # 502 mutants (227 before D112: 50 earlier + 9 for versioning + 22 for anomaly rules + 12 for the production wiring + 22 for SLO rules, warm-ups and backtests + 7 for streaming + 8 for CPU + 15 for the recorded-samples entrypoint + 12 for the anomaly defaults of D33 + 11 for planning what is fetched, ported from PR #3 + 5 for `over_budget` naming its budget + 12 for windowed state as ring blocks and its readers-first gate + 6 for the head's block list, review of D60 + 2 for the move test's wait + 20 for persisted rule health, D95 + 10 for its review + 4 for its second round; + 152 for D112: destinations, answers, delivery, sizes, inhibition; + 23 for its second review; + 45 for counted SLO buckets, D117a; + 37 for who is told, D112 and its findings), on a scratch copy; vitest runs with at most 2 workers
node --experimental-strip-types tools/anomaly-default/nab-window.ts   # held-out NAB at windows 1,000 and 1,500 (about 1 minute; needs anomaly/bench/fetch-nab.sh)
VIZ_SCRATCH=<scratch> bash tools/anomaly-default/smd-window.sh        # SMD at window 1,500, post hoc, on a scratch copy of anomaly/ (about 5 minutes; needs anomaly/bench/fetch-smd.sh)
npm run bench           # the measurements below
npm run bench:anomaly   # anomaly rules in workerd (one worker): the "Anomaly rules" measurements below
npm run bench:history   # SLO ticks, warm-ups and 7-day backtests in workerd (one worker; run each `B.` case alone with -t, and MINIFLARE_WORKERD_V8_FLAGS=--max-old-space-size=128 for the heap limit): the "SLO rules, warm-ups and backtests" and "Streaming" measurements below
npx vitest run --config vitest.measure.config.ts --maxWorkers=1 test/memory.bench.ts -t "<case>"   # the per-point memory calibration, one case per process
npx vitest run --config vitest.measure.config.ts --maxWorkers=1 test/cpu.bench.ts -t "K. <case>:"   # the per-point CPU calibration, one case per process
```

`npm run independent` needs Go 1.24 and the modules in `tools/promcheck/go.sum` (they were
in the module cache here, plus one fetched from the Go proxy for `go mod tidy`).

| File | Tests | What |
|---|---|---|
| `unit.test.ts` | 25 | durations, alignment, backoff, templates, classification, validation, routing, the bounds of a receiver and of `delivery` (refused, and stored ones), inhibition (one target and many, against a plain reference on random rules), silences, payloads (a Slack message in which every name, label and annotation tries to be a mention, a link and an entity) |
| `slo-count.test.ts` | 68 | SLO buckets with viz's own query engine answering (part 21): every event in one bucket at 14 pairs of intervals, outages at one sample a minute, late samples, a good count behind its total, skipped evaluations, refused reads, silence, upgrade |
| `prometheus.test.ts` | 27 | Prometheus semantics, each test named after the upstream test it encodes |
| `ruler.test.ts` | 32 | scheduling, replays, write counts, evaluator errors, limits, sink, health, isolation, dead-man's switch |
| `notifier.test.ts` | 25 | Alertmanager behaviour on a fake clock |
| `exactly-once.test.ts` | 17 | crashes, evictions, receiver failures; a de-duplicating receiver; a tick and a notifier alarm that die every time pause between tries, and a load that fails is done again before anything is decided (part 18) |
| `property.test.ts` | 3 | fast-check against an independent reference model |
| `bench.test.ts` | 4 | measurements, single-call and batch form |
| `batch.test.ts` | 17 | part 1 and part 7 |
| `http.test.ts` | 29 | the notifier config and both messages, field by field with their defaults, as `openapi.json` has them; auth and scopes on every route, the headers every answer has, the log line of an unexpected failure (nothing of the tenant's in it), Prometheus shapes and parameters, OpenAPI agreement (routes, scopes, `dryRun`, `$ref`s, response schemas), `dryRun` on every write: in the query, in the body and in both, 17 spellings refused, bodies that cannot hold it refused, `false` carried out; tenant isolation and fuzz |
| `monitors.test.ts` | 26 | who a monitor tells, before it fires and while it does; the notifier config removed, and a receiver that monitors still name; the Monitors / Monitor / New monitor screens end to end, edits, deletes, rule files over HTTP, backtest over HTTP, signing and secrets |
| `ack.test.ts` | 12 | exactly-once with acknowledge and silence |
| `delivery.test.ts` | 68 | part 19: receivers that are away and come back (told within a minute, one message with the state now, nothing about what came and went, the end of what was told before, given up on after a day); what counts as told, for the repeat, on the page and in the history; tries without an answer, whose end is told and taken back; an end told once although the alert is kept; what a dead or a refusing receiver costs, itself and others; destinations that move, are added, or are no longer routed to; rows of the release before; one message that a receiver chokes on, a short `max_backoff`, and receivers that never answer; five requests out at most; an answer that cannot be stored, while another request is out; what goes on while a request is out; several rules with one alert |
| `belief.test.ts` | 1 | part 19, at random: 24 seeds of 90 minutes with outages, refusals, lost requests, lost answers, crashes at three points and evictions; ten calm minutes later each receiver believes what fires and nothing else, and nothing waits |
| `alertmanager.test.ts` | 12 | part 19 against the released Alertmanager 0.29.0: 11 scenarios of failing receivers, what each accepted compared, with the two cases where viz means to differ named |
| `nodata.test.ts` | 19 | part 3, in the pure function and in the object |
| `backtest.test.ts` | 10 | part 4 |
| `yaml.test.ts` | 43 | part 5; what the emitter writes holds no character that YAML readers refuse, in values and in comments; half a character, and names longer than a reader takes |
| `robust.test.ts` | 15 | registry, sweeper, placement, shard splits and moves |
| `independent.test.ts` | 2 | captures for `tools/promcheck` |
| `compat.test.ts` | 18 | the HTTP API with a notifier object that still runs the release before (D142); versioned storage: version 2 storage with anomaly state upgraded to the latest (4) without a row changing, then SLO state surviving eviction; releases knowing 1, 1–2 or 1–3 still rollback targets (of version 4); schema goldens per class and version; the pre-versioning dump adopted; refusal and its effects; newer readable storage; version 1 storage with data upgraded to 2; the previous release still a rollback target |
| `golden.test.ts` | 7 | golden formats, the stored rule health (`store.rule-health` v1, read back; another version reads as nothing), including the stored anomaly rule and key, its state rows (v1 from an EWMA rule, read back; v2 from a robust z rule, read back) and the `anomaly_detail` annotation; the stored SLO rule, its key and per-tick expression, its rows, the warm-up status and the `slo_detail` annotation |
| `wiring.test.ts` | 27 | nothing set but the webhook: when an alert arrives, who gets the watchdog, a webhook set while an alert fires, a tenant's own rule that shares the watchdog's alert, a control that does not answer, and the one group of an earlier release, with `groupKey` and `status` until the last of its parts ends; warm-ups and backtests ask `/api/v1/plan` (start, end, step) for every read, and for the series count of a read the rule's bound would cut into windows, before any `/api/v1/query_range`; an SLO warm-up counts its fine read, then reads each read in one window; an over-budget backtest fetches nothing; part 9, against fake query and ingest services behind real service bindings (edge's real `authenticate`, tenant from the key) and control's real `Tenant`: every tick's queries carry the shard's one service key and the tick time; two tenants in one isolate each read only their own data with their own key; a key a person disabled: `unauthorized` within the propagation grace with nothing asked of control, then "disabled" with no new key, then after enabling a new key and the rule `ok` again (two `key.service` audit entries); one engine call in flight with four groups due at once (12 queries); `/api/v1/plan` refuses a parse error with its message and a 503 does not block the save; without a `SINK` binding (a config from before it), recording rules through Remote Write decoded with edge's snappy decoder (labels, `+Inf`, tick time); backtests through `query_range`; `/healthz` (503 naming `SINK` when neither `SINK` nor `INGEST` is bound); notifications to control's destination: the plain JSON body's content and signature, no URL, secret or key in it; the Alertmanager form through a route naming `viz:default`, `viz:default` refused as a tenant receiver, and a URL change in control followed after the refresh; control's destination cleared while a delivery is retried (given up on, the reason in the history, the alarm at rest) or replaced (sent to the new address with its secret), and learned of by a hand-off that brings nothing new; a change that cannot be stored (the old destination stays, the alarm stays armed); 500, a dropped connection, then 200: three attempts, one key, identical bytes, and no secret in any API answer, outbox, health or console output; a stored delivery error with the URL cut out; two tenants' alerts each at their own destination, each signed with its own secret |
| `slo.test.ts` | 21 | part 10: a series first evaluated at query time 0 keeping that bucket; a severity label from the group's labels reported at the group; detection within one bucket of the SRE Workbook's formula for 100% to 0.1% error ratios (never where it says never), the library's table (1, 9, 44 and 217 minutes; 865 and 2,161), agreement with the library's own `burnRate.detect` at every point of 7,320 buckets (sentence included), the strict threshold with exactly representable numbers, coverage; the sentence and every number of `slo_detail` against an independent computation; in the object: one query per tick in the batch, page at the first bad minute and ticket at the fifth routed by severity, the page resolving 30 minutes after the outage; three rows a steady tick; evictions and replayed ticks, and a crash in the commit, giving exactly the state of a pure reference run; refusals (series cap, unpaired parts, a newer release's rows) changing nothing; a shard move; another tenant's rows neither loaded nor touched; validation with paths, fixes and warnings |
| `history.test.ts` | 25 | parts 11–14: which budget each refusal names (`exceeded`: scan samples and bytes, queries, memory, CPU, null for the engine's own refusal; RPC, HTTP and the warm-up status); windows that would take more than 1,000 range queries refused once the counts are read; a week's alerting backtest of three series in two range queries and two plans; a long look-back expression whose windows' plans (each re-reading its look-back and day files) pass the budget though the whole read's plan fits: refused with only the count read, and allowed, a cost equal to what was fetched; past 32 windows, grouped plans at least what is fetched (with a plan that grows with a range's end) and a refusal at one sample less; a count over the rule's bound stopping the run before any window; a window holding more than its count said; a backtest priced over its CPU budget by its counts refused before any window, with the projection the allowed run then costs exactly (RPC and HTTP 422 `cpu`); a read not counted priced at the rule's bound before anything is fetched; a warm-up refused by its CPU budget (also below the model's base) starting cold at once; an SLO backtest's evaluated part priced apart from its warm-up part; two warm-ups in one alarm: the second waits for the next alarm (no attempt, through an eviction), then equals the library's state; two groups in one late alarm do not both spend the budget;  windowed backtests across hundreds of boundaries equal to one window and to live evaluation (anomaly and SLO); the memory refusal before any plan or fetch (an SLO's rings over a small budget; 1,000 series of SLO state at the default budget, over HTTP); a warm-up refused by its memory budget; a window holding more points than sized for; an anomaly warm-up reads exactly the look-back and leaves the library's state; over budget (and through the monitors API), an engine refusal, engine failures retried then given up, a crash in the warm-up's commit; an SLO warm-up's two reads planned before either is fetched; backtests equal to live alerts with their annotations (anomaly and SLO); every kind refused whole past the budget; the monitors API routes, 422 `over_budget`, and tenant isolation of `POST /monitors/{id}/backtest` |
| `recorded.test.ts` | 7 | part 15, through the production wiring with the entrypoint behind a real service binding (`FakeRecordedSamples`: caller from `props`, tenant and batch ids validated, one value per series and time): two tenants in one isolate each write with their own tenant as the argument and only their own batches, `+Inf` and `NaN` kept as text, no Remote Write; a rule reading the recorded series in the same tick sees it written (the entrypoint takes 60 ms to resolve); a refusal reported on the rule after one call; `unauthorized` (a binding naming `viz-mcp`), `invalid`, `series_limit`: one call each, no retry, no Remote Write, counted; `overloaded` then `backpressure` with a 300 ms hint: three calls at least 280 ms apart, written; `unavailable` once retried at once; three `unavailable`: given up, reported, counted; `too_large`: split by whole batches until each fits, a batch too large alone reported while the others are written; an ingest release without the entrypoint (`OLD_SINK`): the same samples by Remote Write with the service key, one log line without the key, nothing dropped, and after it the entrypoint again with no Remote Write; a crash in the commit after the write: the replay sends the identical batches, one row per series and time, one hand-off |
| `anomaly.test.ts` | 28 | part 8: alert content against the library run on its own; NaN and pruning; the series cap, state limits per series, rule and object, rows per tick; state across evictions, a replayed tick, a crash in the commit, a newer release's rows and detector names, another tenant's rows; edits, intervals, rule files, `/api/v1/rules`; the monitors API: defaults, errors and warnings, the detectors guide and its evidence kinds, authorisation, tenant isolation, documented schemas; the defaults across the 2026-11-19 change (D33): rules stored by the release before (`test/fixtures/anomaly/`) evaluate as stored (EWMA, the MAD) after the upgrade, saved again they keep their stored defaults, key and state, a renamed monitor stays EWMA, a new rule gets robust z, the 4,000-point configuration nameable, within the per-series limit as ring blocks (22 series) and refused under a lower one with what fits, `PREVIOUS_DEFAULTS` pinned to the fixture, the default window's longest-printing state under the per-series limit |
| `anomalystore.test.ts` | 25 | part 8, `store.anomaly-state` v2, readers first: this release (the gate as shipped) writes v1, the next (the gate on) reads it and writes v2, and rolled back to this release v2 is read and rewritten as v1, alerts and state as a run that never changed; the suite's gate switch takes effect; Float64 through base64 bit for bit (−0 as 0, not Float32); the library's robust z and seasonal states (six configurations, gaps, missing values, points off the grid) written and read back equal what JSON gives back; the ruler's evaluation from v2 rows equals it from v1 rows at every tick of 700–2,200 (gaps, evictions, replays), two rows a steady tick; one series gone quiet keeps no other's old entries, within the estimates; the caps in effect follow the version written (18 now, 55 with v2; the 4,000-point window within the limit with v2) and the CPU and memory models price robust z by its JSON size either way (D51 unchanged, 4,000 points 921 µs); through the Ruler object, the anomaly fixtures and today's defaults over 1,700 random ticks with evictions and replays: the same alerts, annotations and state as an object writing v1; two rows a tick at 18 and at 100 series;  v3 rows refused, kept and moved; a move carrying v2 rows, continued off the grid (explicit pairs); rows renumbered by a release without v2 read and rewritten whole; **after the review of D60 (m-12), 5 more**: the head lists the blocks the rows hold and their entries in all, and intact rows read whole (240 points); a missing block row (first, middle, last) refused naming it; a partial block (one series' entry gone), an entry cut short, a block the head does not list, a head without the list, and a list naming absurdly many blocks, each refused; 400 incremental ticks with a global gap, a series pruned and returning, every write's rows read back without an error; through the Ruler object (gate on), a block row deleted or cut to one series after 130 ticks: `state_unreadable` with the reason, and the rows kept exactly as they were |
| `health.test.ts` | 27 | part 16 (D95): the reported bug through HTTP (monitors list, each monitor, `/api/v1/rules`: the same after `evictDurableObject`, and the next tick agrees); rows written per tick (0 steady, 1 for a change of health, of the error text or of the no-data flag, 3 for an outage across a 450-rule group and 3 for its end); a restored time the later of the row's and the cursor's (both directions); exact durations and no-data with `heartbeatMs: 0`; errors cut to 500 characters alike in memory and storage; an alarm replayed before and after eviction writing nothing; a crash inside the commit (nothing stored, memory not ahead) and after it (stored, back without a re-run); storage at version 3 migrated with every rule `unknown` until the next tick, the old cursor replaced at that tick; rows under a cursor without `ruleHealth` (a roll forward) not trusted; a row of another version read as nothing and rewritten; an entry for a rule the group no longer has ignored; another tenant's row neither read nor touched; a rule added since the last tick `unknown`; a removed and re-added rule `unknown`; a deleted group's rows gone; a save keeping a recording rule's and a failing rule's health; a moved group keeping health, and an older bundle `unknown`; the review of D95: the reviewer's F1 (two groups, a roll forward, only the fast group due), F2 and F4 (a rule over its limit: 0 rows a tick), a group reordered under rows a writer did not move, orphan and past-the-end rows deleted at load, release and the dead-man's switch (off, and an interval change), a save under a gone group's name; round 2: the reviewer's mask probes (HTTP 429 → 400, 10.0.0.1 → 10.0.0.2: each a change, shown after a restart), `errorKey` on each of the ruler's own messages, another tenant's row surviving the roll-forward delete, a raised flag (`ruleHealth: 2`) read as a flag |
| `shown.test.ts` | 15 | part 17, what a read shows and what is sent back: no path, query or secret in 13 answers over HTTP, to a writer's and a reader's key, and 6 RPCs; marks the same for one address, different for two on a host, kept across reads, saves and an eviction, and other for another tenant; a shown config saved as it is, reordered, with an entry taken out, with its receiver renamed (every address and secret stays with its entry); a secret not passed on to another address in the same place; one address with two secrets, `has_secret` that says something else than what is stored, and random moves, copies and removals (what is accepted signs with a secret stored for its address); shown forms that stand for nothing, one of them another tenant's, or that a tool has changed, refused by save and dry run; a dry run and a save agreeing; unknown fields refused with their paths, and in a stored config named without their values |
| `destinations.test.ts` | 50 | a route that changes its place, with what was told and what waits; part 17: the settings changed because a receiver does not answer, in the ways a review tried on Alertmanager 0.29.0 too (another address, format, channel, receiver name, place, one more, one taken out and put back): whoever is named then is told at once, and once; a change while a request is out, which then fails, is refused or is accepted, and what waits behind it; rows an earlier release left (address replaced, receiver renamed, destination gone); a stored config this release cannot use: kept, looked at every 15 minutes, sent once it can, with the alerts that came meanwhile; a stored config with addresses the rule refuses: http and a password still sent to, an IP address failed at once with the reason, each named in the receiver, refused with its path when saved again; the same for control's destination; the five redirects: not followed, failed at the first, sent again as a repeat or after a change of the settings; the alarm of a batch that is handed over twice, and one that cannot work out when to come back; a redirect that passes: told again after `repeat_interval`, repeats that go on, an end for a day, not while acknowledged; an end between two ticks when `group_by` or the route changes, and one that waits when its alert fires again |
| `webhook.test.ts` | 9 | part 17, the rule for addresses itself (`contracts/webhook.ts`): what may be saved; IP addresses in 22 spellings and 300 random mixes of octal, decimal and hexadecimal parts; reserved, private, single-label and malformed names; http, user names and passwords and length told apart from what cannot be reached; values that are no address; no answer quotes the address |
| `sizes.test.ts` | 16 | part 20: labels, annotations, messages, hand-off rows, histories, a rule's alerts and an SLO's series of any length, through the ruler and the notifier: every row fits, everybody is told, the other rules of the group are evaluated, and what was cut is counted and named; the byte counts against `JSON.stringify`; an alert stored longer than one may be |
| `app-mock-render.test.ts` | 2 | the annotation rendering of the app's mock against the ruler's own |

The first seven files held the 123 tests that existed before this task; all still pass.
Checked by per-file count (unchanged except `bench.test.ts`, which gained the two
batch-form runs: 125 in those files now). Repeating the
randomized files (`ack`, `backtest`, `robust`, `monitors`, `exactly-once`) six times gave
six passes.

**The move test's flake (CI on PR #6, commit b42cd1d, fixed 2026-11-19).** `robust.test.ts`
"moving a group preserves its alert state …" failed in two CI runs of the same commit with a
moved `-A1` alert still `pending` (activeAt 4102445052231, and 4102445065768 in the other run).
*Cause: the test's wait, not the product and not load.* A group's tick offset hashes
`<tenant>/<shard>/<group>` (`newGroup`) and the test's tenant name is random (`newTenant`), so a
moved group runs on a different, random grid. Its pending alert fires at the first tick of that
grid at or after activeAt + 3m, between 3m and 4m after it appeared, as the test itself asserts;
but the loop stopped at a fixed "latest activeAt + 3m30s", rounded up to the minute. When the new
grid falls earlier in the minute than the old one and every shard-0 offset is under 30 s, the
firing tick lies after the loop's end. Modelled from the schedule: 5.5% of tenant names (200,000
names); **measured here**: 20 of 300 random tenants failed with the old wait (13 on `svc-0`, 7 on
`svc-2`, all "still pending"), 0 of 300 with the new one (the scenario repeated 300 times in one
file, one worker, scratch copy). Both CI messages are reproduced exactly, on an idle machine with
one worker, by pinning the tenant to `split15-0vjuc7` and `split15-akeysi` (the counter value 15 is
this test's place in the file); seven other pinned names gave the outcome the model predicted
(four fail, three pass). Nothing that reads the real clock steers the simulated schedule: `Date.now()` in
the ruler measures durations (`lastDurationMs`, the evaluator's `durationMs`), the group timeout
is 120 s of real time, `VIZ_STAGE_EXPIRES_AT` is unset in tests, and a tick that throws would fail
the test with that error, not leave an alert pending; CI's 24 workers only changed which random
names were drawn. *Fix (test only):* after the move the test reads each pending alert's group on
its current shard (`health().groups[].nextEvaluationMs`, `intervalMs`), waits until the first tick
of that grid at or after activeAt + 3m has run for all three, and asserts `firingSince` equals that
tick, which is stronger than before; the 3m ≤ firingSince − activeAt < 4m bounds are kept.
*Verified (measured here, 2026-11-19):* `npx tsc --noEmit` clean; the whole suite with
`--maxWorkers=2` 419 of 419; `robust.test.ts` alone 20 runs, 20 passes; the nine pinned names (six
that fail the old wait) all pass. *Mutants 192–193* (`VIZ_SCRATCH=<scratch> node
scripts/mutants.mjs 40 41 192 193`): 4 of 4 killed, shared tree unchanged; 192 and 193 were also
run by hand against five pinned tenants covering both grid cases, killed by the final
`[name, state, activeAt, firingSince]` assertion every time. 1–39, 42–191 were not re-run: no
source changed. The runner's copy list gained `shard/src`: `control/src` imports it now, and
without it no test file loaded in the copy, so every mutant would have been reported as not
loaded.

### Exactly-once (inherited cases, unchanged and passing)

| Case | Requests seen | Processed |
|---|---|---|
| Same alarm tick replayed 3× in memory, 3× after eviction; notifier alarm replayed 6× | 1 | 1 |
| Crash inside the ruler's transition transaction | 1 | 1 |
| Crash between "transition persisted" and "outbox drained" | 1 | 1 |
| Crash after the notifier accepted the hand-off, before the ruler recorded it | 1 (hand-off sent twice, second applied nothing) | 1 |
| Notifier unreachable across fire, resolve, fire | 1 | 1, in order |
| Crash inside the notifier's flush transaction | 0 before the retry, then 1 | 1 |
| Crash after the decision committed, before the drain | 1 | 1 |
| Evicted mid-drain after the receiver processed the request | 2, same key, same body | 1 |
| Receiver answers 500 then 200 | 2, same key | 1 |
| Receiver times out twice after processing | 3, same key | 1 |
| Fire, resolve, fire again, two repeats | 5, five keys | 5 |
| 6 seeds × 30 ticks of flapping alerts, random crashes at six points, evictions, 20% 500s, 15% timeouts-after-processing, against the same seed without faults | many extra | identical notifications, alert state, recorded batches; empty outboxes |

Recorded samples through the entrypoint (part 15, `recorded.test.ts`; the table above uses the
scripted sink, which is unchanged):

| Case | Calls seen | Kept by the write path |
|---|---|---|
| Crash in the tick's commit after the samples were written; evicted; the tick re-run | 2, identical batches (ids, samples, time) | one value per series and time; one alert hand-off |
| `overloaded`, then `backpressure`, then accepted | 3, at least 280 ms apart (300 ms hints) | the samples once |
| `unavailable` three times | 3 | nothing; the rule reports it, `samplesDropped` + 1 |
| `invalid` / `series_limit` / `unauthorized` | 1 each | nothing (as refused); reported, counted; no Remote Write |
| An ingest release without the entrypoint | Remote Write 1 | the samples once, nothing dropped |

### Exactly-once with acknowledge and silence

Same method as before: the fake receiver records every request, assertions are on what a
receiver that de-duplicates by `Idempotency-Key` processed (`ack.test.ts`).

| Case | Result |
|---|---|
| Acknowledged, then two hours of repeat ticks, every alarm replayed 3×, the notifier evicted before each | 1 request in total (control without the acknowledgement: 13 notifications) |
| Crash (eviction) right after the acknowledgement, and the next flush crashes too | no repeat, acknowledgement intact |
| Crash *inside* the acknowledgement transaction | caller gets an error, nothing recorded (no ack, no history entry), the due repeat is sent once; the retried acknowledgement then holds for 90 minutes |
| Late alarm: the repeat tick passed before the acknowledgement arrived, its alarm had not run | no repeat sent |
| A repeat already decided and stuck in the outbox (500s) when the acknowledgement arrives | delivered once (decided before the ack, the history says so), nothing after it |
| Un-acknowledge | the overdue repeat once, at once; then every 10 minutes again |
| Resolve, then fire again | the acknowledgement ends with the alert; the new firing notifies and repeats |
| Group of two, one acknowledged | repeats name only the other; a new alert joining still notifies with both |
| Silenced, with replays and evictions, then resolved under the silence | 1 request in total |
| Silence undone in the window | deleted, not ended; the muted repeat goes out; one request per notification |
| 6 seeds × 45 minutes, two monitors, people acknowledging, un-acknowledging, silencing and undoing at random; random crashes at seven points (including inside the acknowledgement), evictions, 20% 500s, 15% timeouts after processing; compared with the same seed without faults | identical set of processed notifications and identical history in every seed, empty outboxes, and no logged repeat names an alert that was acknowledged when it was decided. One run: 195 notifications (12 repeats), 47 acknowledgements, 21 un-acknowledgements, 40 silences (24 undone), 160 crashes injected (33 inside an acknowledgement), 154 extra requests. Counts vary between runs because tenant names, and so group offsets, are random |

### Mutants

`scripts/mutants.mjs` applies each mutant, runs the named test files (or `npm run
independent`), reads vitest's JSON report, requires a failing test (a file that does not
load is not a kill), and restores the source. A pattern that no longer matches the source
is reported as a failure: six of the eighteen earlier patterns had gone stale with the code
changes of this task and were rewritten (3, 4, 5, 6, 13, 14).

**Counted SLO buckets (part 21): mutants 405–421, and 96, 200, 223, 353 and 398, whose patterns or numbers it changed: 22 of 22
killed** (2026-12-31, main at a169d7f5). `slo-count.test.ts` kills 405–420, `wiring.test.ts` 421, `slo.test.ts` 96, `health.test.ts`
200 and 223, `sizes.test.ts` 353 and 398. 414 (a source that went silent reads `ok`) first made a loop of its test
run for ever; the loop has a bound now, and the test fails on it.

**After the review of part 21** (`design/reviews/d117a-slo-buckets.md`): 422 to 441, each killed by `slo-count.test.ts`. 422 to 433 undo the
repairs; 434 to 441 are the eight of the reviewer's that no test had noticed. All of 405 to 441, with 96, 200, 223, 353 and 398, were run on the
repaired source: **42 of 42 killed** (2026-12-31, on a copy). On the source before the repairs, 13 of the 59 tests of `slo-count.test.ts` fail; three
of those only for the wording of a message.

**After its second review** (`design/reviews/d117a-slo-buckets-2.md`): 442 to 449, each killed by `slo-count.test.ts`: a bucket read
once counts for ever, stays in the budget, is taken out without being stored, is not looked for again; history is taken for such
reads; a refused read costs the tick its bucket; the refused read is asked for once more; a bucket of the compliance window that lost all it
held counts as covered. 445 (not looked for again) survived the first test written for it, which took out a bucket that the usual read
reaches anyway, and 410 made a loop without an end; both fail an assertion now.
A mutant whose tests are not through after ten minutes (`MUTANT_TIMEOUT_S`) is stopped with everything it started and is
NO RESULT, which ends the run with an error, like a survivor.

**Who is told** (D112, points 7 and 8 and the two sections after them): 450 to 456 undo what goes on while a request is out, 457 to 462
what moves with a route, 463 to 471 the default route and the watchdog, 472 to 478 alerts that several rules share, 479 to 486
whom a monitor names and the settings that are removed. All 37 are killed, and so are the 103 older ones in `notifier.ts` and
`amconfig.ts` (1 January 2027, on a copy). 453, 458, 478 and 483 survived the first test written for them, and those tests
are stronger now. Of the older ones two survived the new alarm. 389 (an answer is recorded in an empty memory) needs storage to fail
once more now, since the alarm loads again between two answers; its test does that. 317 took out a line that had become
useless, since groups now decide before anything is forgotten; the line is gone, and 317 is another mutant.

**After its third review** (`design/reviews/d112-notifications-3.md`): 487 to 491 what a message says of the groups that an earlier release's
one group became, 492 and 493 what a message may have told when the release changed, 494 to 496 an alert that such a release stored, 497 to 499
a tenant's rule that shares the watchdog's alert, 500 a pattern for it, 501 a control that does not answer, 502 the
shortest secret: **16 of 16 killed** (1 January 2027, on a copy). 450 to 486 and the 103 older ones were run again after it, with the same result.
An edit of the second look at the repairs still survives (N2-8): in `decide`, `(!stale && due(o.row))` made `due(o.row)`, so that an end
whose `status` is out of date is sent as it is once more. The source is right; the line has no test yet.

**Regular expressions in matchers** (D142): 505 to 523 break `contracts/regex.ts` (reading, the table, its bounds, and what an expression without one
counts), 524 to 533 who gets a table and which labels are asked about, 534 to 543, 547 and 548 what follows from a missing answer, 544 to 546 the one group of a route
that cannot be read, 549 and 550 the words about a label that is not asked about, 551 to 553 the names in `group_by` and `equal`, 554 to 564 the silences, 565 to 577 what is refused or said at a save and of a stored config,
578 to 588 what a group has that takes the place of others, which labels are named, and what is made or asked only once, 589 and 590 a notifier object of the release before.
**86 of 86 killed** (1 January 2027, on a copy). Seven had no kill in the first run: 518, 520, 535, 552, 556 and 563 got a test, and 537 ran out of time until its test looked at the groups earlier.
The 60 older ones in `amconfig.ts`, and those of `notifier.ts` about groups, silences, inhibitions and a failed read of storage, were run again: killed.
Mutants of the sets of states that were kept between texts, of the work of a tick and of expressions that were set aside are gone with that code: there is
nothing left that they could change. Among them are three that no test had caught: when an expression that was set aside took effect, the looks counted for a set when its
table grew, and storing one that only silences used.

`test/regex.test.ts` holds the module to `test/fixtures/regex-go.json`, 519 expressions (269 chosen, 250 made by chance) with Go's answers.
`node --experimental-transform-types scripts/regex-diff.mjs <seed> <n>` asks Go about as many more as one likes, each text by the table and by the states.
Seed 78 with 200,000 expressions and 1.6 million texts: no difference (1 January 2027, here; Go 1.27.5). One of them has no table.

Mutants 1–18 are the earlier ones; 19–45 are this task's (the ten asked for are 19, 23,
24, 25, 27, 29, 30, 34, 36 and 38; the rest guard the properties around them); 46–50 break
what only the independent readers check. Final run on the final code: **50 killed, 0
survived**. Two of them were caught only after a test was strengthened in this task: 30
(no request in the inherited fuzz carried another tenant in a path prefix; the fuzz now
does, and covers every route by name instead of by chance) and 46 (every captured time
happened to have a non-zero last millisecond digit, where JavaScript and Go print alike;
the capture now includes times on the second and the half second). Mutant 33 is killed by
the new "dryRun on every write" test.

| # | Mutant | Killed by (first of) |
|---|---|---|
| 1 | advance `for` on a replayed tick (evaluate at wall-clock time instead of the aligned tick time) | prometheus: "group evaluation in the Ruler object (prometheus/rules/manager_test.go, group.go) iterations missed (promet…" (+5 more) |
| 2 | drop the replay guard (the same group and evaluation time is evaluated again) | ruler: "at-least-once alarms: a replayed tick changes nothing the same (group, evaluation time) is not evaluated tw…" |
| 3 | resolve on evaluator error (treat a failed query as an empty result) (pattern rewritten) | batch: "one failing expression does not fail the batch the failed rule is err with the engine message and keeps its…" (+7 more) |
| 4 | notify before the transaction commits (send from inside the flush transaction) (pattern rewritten) | exactly-once: "replayed ticks replaying the alarm tick that made a transition, in memory and after eviction, yields one no…" (+5 more) |
| 5 | drop the idempotency key header (pattern rewritten) | exactly-once: "replayed ticks replaying the alarm tick that made a transition, in memory and after eviction, yields one no…" (+11 more) |
| 6 | make the idempotency key depend on the attempt (pattern rewritten) | exactly-once: "crashes and failures in the notifier receiver answers 500 then 200: one notification processed" (+2 more) |
| 7 | ignore silences | notifier: "silences a silenced alert is not notified; expiring the silence through RPC lets it through at the next tick" (+1 more) |
| 8 | wrong group key (group labels left out of the key) | notifier: "grouping timers group_wait: the first notification waits, so alerts that fire together arrive together" (+3 more) |
| 9 | catch up missed ticks in a loop | prometheus: "group evaluation in the Ruler object (prometheus/rules/manager_test.go, group.go) iterations missed (promet…" (+1 more) |
| 10 | persist on every tick (a refreshed value counts as a transition) | property: "property: the state machine equals the reference model for random result sequences, parameters and missed t…" (+6 more) |
| 11 | memory ahead of storage (adopt the new alert state before the transaction commits) | exactly-once: "crashes in the ruler crash inside the transition transaction: nothing is persisted or handed off; the retry…" |
| 12 | hand-off row written outside the transition transaction (dropped on a crash in between) | exactly-once: "crashes in the ruler crash between "transition persisted" and "outbox drained": the hand-off survives and i…" (+1 more) |
| 13 | treat a retryable receiver failure as delivered (at-most-once) (pattern rewritten) | exactly-once: "crashes and failures in the notifier receiver answers 500 then 200: one notification processed" (+5 more) |
| 14 | reset `for` timers on restore (do not load stored alerts) (pattern rewritten) | prometheus: "group evaluation in the Ruler object (prometheus/rules/manager_test.go, group.go) TestForStateRestore: pend…" (+1 more) |
| 15 | inhibit without checking the `equal` labels | notifier: "inhibition a firing source mutes matching targets with equal labels; they are notified once the source reso…" (+1 more) |
| 16 | serve any tenant (drop the tenant check in the ruler) | ruler: "tenant isolation every RPC refuses a tenant other than the one the object is named for" (+1 more) |
| 17 | a "firing" redelivered after the "resolved" re-opens the alert (drop the ordering check in ingest) | notifier: "ingest is idempotent and ordered by evaluation time a redelivered batch applies nothing; a stale or same-ti…" |
| 18 | group_interval ignored (flush a changed group as soon as an alarm runs) | notifier: "grouping timers group_interval: a change to a group that was already notified waits for the next interval tick" (+4 more) |
| 19 | acknowledge does not stop repeats | ack: "an acknowledged alert never sends a repeat two hours of repeat ticks, every alarm replayed three times and …" (+8 more) |
| 20 | un-acknowledge does not resume repeats (it is a no-op) | ack: "an acknowledged alert never sends a repeat un-acknowledge resumes: the overdue repeat is sent once, then re…" (+1 more) |
| 21 | acknowledge hides the alert (the notifier stops listing acknowledged alerts) | ack: "an acknowledged alert never sends a repeat two hours of repeat ticks, every alarm replayed three times and …" (+2 more) |
| 22 | acknowledge hides the alert (the monitor view drops acknowledged alerts) | monitors: "the Monitors and Monitor screens pending, firing, notified, acknowledged, silenced, resolved: every field t…" (+1 more) |
| 23 | silence undo leaves the silence (reports it removed, keeps it) | ack: "silence from an alert, with undo undo inside the window removes the silence entirely: the alert that fired …" (+1 more) |
| 24 | backtest uses a different state machine (a second implementation: pending, firing after `for`, gone = resolved) | backtest: "live evaluation and backtest agree a recorded sequence of 90 ticks, three flapping series, for + keep_firin…" (+5 more) |
| 25 | one failure fails the batch (the ruler fails every rule when any result is an error) | batch: "one failing expression does not fail the batch the failed rule is err with the engine message and keeps its…" (+2 more) |
| 26 | one failure fails the batch (the single-call adapter rejects the whole call) | batch: "the single-call form is an adapter runs requests in order, one at a time, and reports each failure on its o…" (+1 more) |
| 27 | no data treated as resolve under `keep` | nodata: "no_data: keep (leave the last state as it is) a firing alert stays firing through missing data and no resol…" (+3 more) |
| 28 | an absent series keeps its pending alert (Prometheus drops it at once) | nodata: "absent series, as Prometheus handles them (no_data: ok, the default) a pending alert whose series disappear…" (+3 more) |
| 29 | write without scope (writes are checked against monitors:read) | http: "authentication and scopes (edge's API-key verification, imported) every route refuses a key that has every …" (+1 more) |
| 30 | tenant from path (a /t/<tenant> prefix selects the tenant) | http: "tenant isolation on every route fuzz: whatever one tenant's key sends (the other tenant in paths, queries, …" |
| 31 | tenant from the query string (?tenant=) | http: "tenant isolation on every route fuzz: whatever one tenant's key sends (the other tenant in paths, queries, …" |
| 32 | tenant from a header (X-Scope-OrgID) | http: "tenant isolation on every route fuzz: whatever one tenant's key sends (the other tenant in paths, queries, …" |
| 33 | dryRun ignored on writes | http: "tenant isolation on every route dryRun on every write: a well-formed request answers 2xx, says dryRun, and …" (+7 more) |
| 34 | unbounded timeline (the ruler keeps every transition) | monitors: "the Monitors and Monitor screens the history is bounded: the oldest entries are dropped and counted, in the…" |
| 35 | unbounded notification log (the notifier keeps every entry) | monitors: "the Monitors and Monitor screens the history is bounded: the oldest entries are dropped and counted, in the…" |
| 36 | sweeper double-arms (ensureArmed re-arms a ruler that has an alarm) | robust: "the sweeper (a Cron Trigger calls sweep()) re-arms exactly the rulers whose alarm was lost, and a second sw…" (+2 more) |
| 37 | sweeper pages overlap (a ruler on a page boundary is visited twice) | robust: "the registry of ruler objects every statement in the registry names the tenant, except the one platform swe…" (+1 more) |
| 38 | YAML anchors accepted | monitors: "rule groups and rule files over HTTP a YAML file with an anchor, and a file with a bad rule, are refused wi…" (+3 more) |
| 39 | YAML aliases accepted | yaml: "what the subset refuses, with the line and a fix an alias as a value" (+1 more) |
| 40 | a moved group loses its alert state (import ignores the bundle's alerts) | robust: "shard splitting through the API moving a group preserves its alert state: pending and firing alerts keep th…" |
| 41 | a moved group re-notifies (release resolves its alerts, as delete does) | robust: "shard splitting through the API moving a group preserves its alert state: pending and firing alerts keep th…" |
| 42 | placement depends on arrival order (least-loaded shard instead of the hash) | robust: "placement of groups on shards (pure) the assignment is the same whatever order the groups come in, keeps ev…" (+3 more) |
| 43 | the webhook secret is returned by the API (redaction removed) | monitors: "outbound webhook authentication: a per-route secret, never returned no API response and no RPC returns the …" |
| 44 | the signature does not cover the idempotency key | monitors: "outbound webhook authentication: a per-route secret, never returned signs each request with HMAC-SHA256 ove…" |
| 45 | a retry is signed with the time of the first attempt (a replayable signature) | monitors: "outbound webhook authentication: a per-route secret, never returned a retry is signed again with the time o…" |
| 46 | Prometheus API times printed as JavaScript prints them (".000Z"), not as Go prints a time.Time | promcheck `TestPrometheusAPIShapes` |
| 47 | a field Prometheus does not have leaks into /api/v1/rules (the rule's cost class) | promcheck `TestPrometheusAPIShapes` |
| 48 | a required group field left out of /api/v1/rules (limit) | promcheck `TestPrometheusAPIShapes` |
| 49 | an alert value printed as JavaScript prints a number, not as strconv.FormatFloat(v, 'e', -1, 64) | promcheck `TestPrometheusAPIShapes` |
| 50 | the rule-file export drops keep_firing_for | promcheck `TestRuleFilesRoundTripThroughPrometheusLoader` (+1 more) |
| 51 | Ruler serves storage a newer release wrote (the refusal dropped from the RPC guard) | compat: "Ruler: refused on every RPC and over HTTP …" |
| 52 | Notifier accepts hand-offs onto storage a newer release wrote | compat: "Notifier: refused, and a current ruler handing alerts to it keeps them in its outbox" |
| 53 | a refusing Ruler runs its tick from the alarm (dropping the alarm the newer release needs) | compat: "Ruler: refused on every RPC …" (alarm and storage dump) |
| 54 | RulerIndex serves storage a newer release wrote (guard removed) | compat: "RulerIndex: refused by an exception …" |
| 55 | the HTTP API passes a refusal through as if it were an answer (no 503) | compat: "Ruler: refused on every RPC and over HTTP …" |
| 56 | a released migration edited in place (timeline loses `WITHOUT ROWID`) | compat: "ruler.Ruler: a fresh object is at the latest version …" (+1) |
| 57 | the idempotency key derivation changes without a format version | golden: "the hand-off, the webhook, its signature and idempotency key …" |
| 58 | the hand-off to the notifier gains a field without a format version | golden: same |
| 59 | the registry partition hash changes | golden: "id.placement …" |
| 60 | anomaly: series beyond `max_series` dropped silently (the first ones scored) instead of refusing | anomaly: "more series than max_series: the evaluation is refused …" |
| 61 | anomaly: detector state never written to SQLite | anomaly: "only the anomalous series fires …" (+7 more) |
| 62 | anomaly: the constructor does not rebuild detector state from SQLite | anomaly: "evicted every few ticks, the stored state … equal a batch run of the library" (+2 more) |
| 63 | anomaly: a replayed tick advances each detector again (per-series replay guard removed) | anomaly: "a tick replayed after an eviction … advances no detector twice" |
| 64 | anomaly: a newer release's state rows scored over (start cold) instead of refused | anomaly: "state rows a newer release wrote are refused (state_unreadable) …" |
| 65 | anomaly: loading detector state does not name the tenant | anomaly: "every statement on detector state names the tenant …" (**survived the first run**: the injected foreign row reused a series key of this tenant, so it was overwritten on load; the test now gives it a key of its own and checks the series count after load; then killed) |
| 66 | anomaly: the alert does not carry the detector's sentence | anomaly: "only the anomalous series fires; the receiver gets the library's sentence …" |
| 67 | anomaly: the `severity` label not set from `anomaly.severity` | anomaly: "… severity routes" (+2 more) |
| 68 | anomaly: the ruler's evidence-based defaults dropped (the library's own: EWMA 30 / 4, and since D33's rewrite robust z with the MAD) | anomaly: "… severity routes" (+3 more, including the monitors API defaults; re-run and killed in the D33 change) |
| 69 | anomaly: `severity: page` without a detector gets the non-paging default (EWMA, robust z since D33's rewrite), not the static threshold | anomaly: "… severity routes" (+1 more) |
| 70 | anomaly: CUSUM may page | anomaly: "problems come back in the monitor's own field names …" |
| 71 | anomaly: no per-series state limit at run time | anomaly: "a series whose state outgrows the per-series limit at run time is refused …" |
| 72 | anomaly: no per-object state budget at save | anomaly: "the anomaly rules of one object may reserve at most maxAnomalyStateBytesPerObject …" |
| 73 | anomaly: a row per series (state rows of one byte) | anomaly: "state is written as whole batches: one row per rule per tick …" (+2 more) |
| 74 | anomaly: state carried over an interval change | anomaly: "an edit that keeps the detector and parameters keeps the state; a new parameter or interval …" |
| 75 | anomaly: the rule key leaves out the detector and parameters | anomaly: same (+1 more, golden) |
| 76 | anomaly: a NaN point clears the series' flag (a gap treated as a recovery) | anomaly: "a NaN point is not scored and keeps the series' flag …" |
| 77 | anomaly: migration 2 declared breaking (`readableFrom` 2) | compat: "is adopted as version 1 by all three classes …" (+3 more) |
| 78 | anomaly monitors: write without scope (as 29) | anomaly: "authorisation: creating, editing and deleting an anomaly monitor needs monitors:write …" |
| 79 | anomaly monitors: tenant from the query string (as 31) | anomaly: "tenant isolation: the tenant is the credential's …" |
| 80 | anomaly monitors: tenant from a header (as 32) | anomaly: same |
| 81 | anomaly: a stored rule naming a detector this release does not know is run anyway | anomaly: "a stored rule naming a detector this release does not know … is refused" |
| 82 | wiring, tenant isolation: one service credential shared by every Ruler object of the isolate (tenant B evaluates with A's key) | wiring: "tenant isolation: two tenants in one isolate each read only their own data …" |
| 83 | wiring, tenant isolation: the notifier keeps one control destination for the isolate (B's alerts go to A's webhook) | wiring: "tenant isolation: each tenant's alerts reach only its own destination" |
| 84 | wiring, no secret in bodies: the plain JSON body carries the receiver URL | wiring: "the plain JSON form … no secret or URL in the body …" |
| 85 | wiring, no secret stored or shown: a delivery error keeps the URL it quotes | wiring: "a stored delivery error never quotes the receiver URL" |
| 86 | wiring, no secret in logs: each delivery is logged with its URL | wiring: "at least once, never twice processed … no URL or secret is stored, shown or logged" |
| 87 | wiring, no secret in logs: the service key is logged when issued | wiring: same |
| 88 | wiring, retries: the JSON body rebuilt per attempt (an attempt counter in it) | wiring: same ("the same bytes under one key") |
| 89 | wiring, retries: the JSON body names another key than the `Idempotency-Key` header | wiring: "the plain JSON form …" (+ golden) |
| 90 | wiring, six connections: four engine calls in flight per Ruler object | wiring: "six connections: one engine call in flight per Ruler object …" |
| 91 | wiring, six connections: a gate per evaluator instead of one per object | wiring: same |
| 92 | wiring, credential: a refused key replaced at once (a rotation and an audit entry per 401 while KV propagates) | wiring: "a refused key is kept while KV may still be propagating …" (**survived the first run**: the in-memory minimum interval between requests to control hid the missing propagation grace; the test now evicts the object, after which only the key's stored age protects; then killed) |
| 93 | wiring, control destination: a tenant config may define `viz:default` itself | wiring: "the Alertmanager form through a tenant route that names viz:default …" |
| 94 | SLO thresholds: a burn rate equal to the threshold counts as burning (`>=`, applied to the scratch copy of `anomaly/`'s `evaluateWindows`, which the rule calls) | slo: "the threshold is strict: a burn rate exactly at it does not fire …" |
| 95 | SLO thresholds: the short window ignored (both windows read the long one) | slo: "error ratio 0.01 … within one bucket of the formula's time" (+5 more, incl. the library agreement) |
| 96 | SLO thresholds: `min_coverage` ignored | slo: "a window counts only once min_coverage of its buckets have data …" (+2 more) |
| 97 | SLO thresholds: the default alerts lose the 6 h / 30 m page | slo: "the table the library reproduces …" (+3 more) |
| 98 | SLO windows: the current bucket left out of every window | slo: "error ratio 1 …" (+ every other ratio) |
| 99 | SLO windows: a block's cached sums not invalidated when a bucket in it is set | slo: "error ratio 0.02 …" (+ more) |
| 100 | SLO state: the rings not rebuilt from SQLite in the constructor | slo: "state is rows … with evictions and replays the stored state is exactly a run without them" (+2 more) |
| 101 | SLO state: a replayed tick advances the rings again (replay guard off by one) | slo: same |
| 102 | tenant isolation: SLO state loaded without the tenant in the `WHERE` clause | slo: "every statement on SLO state names the tenant …" (**survived the first run**: the foreign head held one series, as many as the tenant's own, and the loader reads one head; the test now adds a foreign block for the tenant's own series key and compares the stored state with a pure reference run; then killed) |
| 103 | tenant isolation: deleting a group deletes SLO state without naming the tenant | slo: same |
| 104 | warm-up budget: the planned cost never compared with the budget | history: "over the budget nothing is fetched …" (+2 more, backtests) |
| 105 | warm-up budget: the budget checked only after the fetch (an over-budget read made, then refused) | history: same (+2 more) |
| 106 | warm-up budget: a read the engine's plan refuses made anyway | history: "a read the engine's own limits would refuse is refused too …" |
| 107 | warm-up budget: warm-ups held to the larger backtest budget | history: "over the budget nothing is fetched …" (+1 more) |
| 108 | warm-up: the state written outside the warm-up's transaction | history: "a crash in the warm-up's transaction writes nothing …" |
| 109 | warm-up: a finished warm-up not recorded (read again after an eviction) | history: "an anomaly rule: the first tick plans then reads exactly …" (+1 more) |
| 110 | backtest/live: an anomaly backtest starts cold | history: "an anomaly rule: over data it fired on live, a backtest from its creation gives the same alerts …" |
| 111 | backtest/live: an SLO backtest without the coarse history | history: "an SLO rule: over data it paged and ticketed on live …" |
| 112 | backtest/live: an SLO backtest feeds each step the previous step's buckets | history: same |
| 113 | backtest/live: an interval's annotations taken at its end, not when the alert entered the state | history: same |
| 114 | tenant isolation: `POST /monitors/{id}/backtest` looks the monitor up for a tenant named in the query string | history: "… only the caller's own monitors and data" |
| 115 | compatibility: a save warms a kept rule over state rows a newer release wrote (both guards removed) | slo: "refusals change nothing … a newer release's rows are refused, kept …" |
| 116 | window boundary: each window starts a step late (a step between windows never read) | backtest: "a recorded sequence of 90 ticks … identical intervals" (the windows' partition, every seed) (+ history) |
| 117 | window boundary: windows overlap by a step (the boundary step read and fed twice) | backtest: same |
| 118 | window boundary: the last step of every window not fed to the rule | backtest: same |
| 119 | memory refusal: the rule's state left out of the window sizing | history: "across many window boundaries …" (+2 more: the refusals) |
| 120 | memory refusal: windows sized without the series count | history: "across many window boundaries …" |
| 121 | memory refusal: an SLO backtest's model leaves out its bucket rings | history: "refused before any plan or fetch when the modelled peak cannot fit …" |
| 122 | memory refusal: a window holding more points than it was sized for evaluated anyway | history: "a window holding more points than the model sized it for …" |
| 123 | CPU refusal: the projection never checked | history: "a backtest whose series counts price it over its CPU budget is refused before any window is read …" (+2 more) |
| 124 | CPU refusal: the projection leaves out the windows' points (their allowances only); was "counts only what has been read", rewritten when the projection moved before the windows | history: same (+2 more, incl. the per-alarm deferral) |
| 125 | CPU refusal: a window not counted priced at no points, not at the rule's bound; replaces "the series count taken from the first window only", which counting made moot | history: "a read not counted … is priced at that bound …" |
| 126 | CPU model: an SLO backtest's evaluated points priced as warm-up points | history: "an SLO backtest prices its evaluated part … above its warm-up part" |
| 127 | per-alarm warm-up CPU: a warm-up's reservation not taken from what the alarm has left | history: "the warm-ups of one alarm share maxWarmupCpuMs …" (+1 more) |
| 128 | per-alarm warm-up CPU: spent subtracted after the run, not reserved before it | history: "groups evaluated in the same alarm reserve the budget before reading …" (only this one: sequential warm-ups cannot tell) |
| 129 | per-alarm warm-up CPU: one that fits a warm-up's budget but not the alarm's rest refused, not deferred | history: "the warm-ups of one alarm share maxWarmupCpuMs …" |
| 130 | per-alarm warm-up CPU: a budget below the model's base defers every warm-up forever | history: "a warm-up priced over maxWarmupCpuMs is refused … even with a budget below the model's base" |
| 131 | entrypoint, tenant: the tenant argument is dropped (the batches passed first) | recorded: "each tenant's samples go out with its own tenant as the argument …" (+2 more) |
| 132 | entrypoint, tenant: one tenant per isolate (the first Ruler object's tenant passed for every object) | recorded: "each tenant's samples go out with its own tenant as the argument …" (+2 more) |
| 133 | entrypoint, acknowledgement: the sink returns before the RPC resolves | recorded: "a write counts only once the entrypoint resolved …" (+2 more) |
| 134 | entrypoint, acknowledgement: the tick does not wait for the sink (the next batch evaluated before the write) | recorded: "a write counts only once the entrypoint resolved …" (+2 more) |
| 135 | entrypoint, refusals: every refusal retryable (unauthorized, invalid, series_limit retried) | recorded: "a write counts only once the entrypoint resolved …" (+2 more) |
| 136 | entrypoint, refusals: the tick retries a refusal the sink says is permanent | recorded: "a write counts only once the entrypoint resolved …" (+2 more) |
| 137 | entrypoint, refusals: overload and backpressure not retried (only unavailable) | recorded: "overloaded and backpressure are retried in the tick after the hint …" |
| 138 | entrypoint, refusals: an overloaded ingest retried at once (the hint ignored) | recorded: "overloaded and backpressure are retried in the tick after the hint …" |
| 139 | entrypoint, refusals: too_large not split (reported like invalid) | recorded: "too_large: the call is split by whole batches until each fits …" |
| 140 | entrypoint, refusals: a split stops at the first half that fails (the batches after it not sent) | recorded: "too_large: the call is split by whole batches until each fits …" |
| 141 | entrypoint, fallback: every rejection, refusals included, goes to Remote Write | recorded: "a write counts only once the entrypoint resolved …" (+2 more) |
| 142 | entrypoint, fallback: none (an ingest release without the entrypoint loses the samples of a rollback window) | recorded: "during a rollback window the same samples go through Remote Write …" |
| 143 | entrypoint, fallback: Remote Write whenever INGEST is bound (the entrypoint never used) | recorded: "each tenant's samples go out with its own tenant as the argument …" (+2 more) |
| 144 | entrypoint, duplicates: a replayed tick names its batches by wall-clock time (not the same batch again) | recorded: "each tenant's samples …"; "a crash after the samples were written, before the tick committed …" |
| 145 | entrypoint, health: /healthz does not count a missing sink | wiring: "/healthz: 200 with the production bindings, 503 naming a missing one …" |
| 146 | default (D33): flipped back to EWMA | anomaly: "an anomaly monitor is query + anomaly; its defaults follow the evidence …" (+2 more) |
| 147 | default (D33): robust z without a spread defaults to the MAD | anomaly: same (+2 more) |
| 148 | default (D33): seasonal without a spread defaults to the MAD | anomaly: "GET /monitors/detectors: …" (+2 more, including "saved again unchanged …") |
| 149 | upgrade: a stored rule that named no detector is resolved at evaluation (today's default runs instead of the stored EWMA) | anomaly: "a rule stored without a detector before the change still evaluates as EWMA after the upgrade …" |
| 150 | upgrade: today's defaults merged over the stored parameters at evaluation (a stored MAD rule runs the quantile spread) | anomaly: "only the anomalous series fires …" (+3 more) |
| 151 | upgrade: a rule saved again takes today's defaults (the stored rule is not consulted) | anomaly: "saved again unchanged, a stored rule keeps the defaults it was stored with …" (+1 more, the monitors API one) |
| 152 | upgrade: a rule saved again keeps the stored detector but takes today's parameter defaults | anomaly: "saved again unchanged …" |
| 153 | upgrade: a monitor saved again is matched by name, not by its id (renamed, it takes today's default) | anomaly: "through the monitors API: a monitor stored as EWMA … even renamed, stays EWMA …" |
| 154 | default window: 1,781 points (the save-time estimate's edge) instead of 1,500 | anomaly: "an anomaly monitor is query + anomaly …" (+2 more) |
| 155 | evidence: the default window's SMD score labelled confirmed (it is post hoc) | anomaly: "GET /monitors/detectors: … the default window's SMD score is post hoc …" |
| 156 | the 4,000-point configuration: refused without saying what it is | anomaly: "the 4,000-point configuration confirmed on SMD stays nameable …" |
| 157 | `PREVIOUS_DEFAULTS`: robust z's earlier k wrong (3 instead of 3.5) | anomaly: "saved again unchanged …" (+1 more, the fixture pin) |
| 158 | window plans: the run checked against the whole read and the counts only, not the windows as fetched (the review's finding) | history: "a long look-back expression: each window re-reads its look-back …" |
| 159 | window plans: a group's plan counted once, not for every window in it | history: "past MAX_WINDOW_PLANS windows they are planned in contiguous groups …" |
| 160 | window plans: a group's plan spans its first window only | history: same (as 133 on main it **survived main's first run**: with a plan of day files every 20-minute window cost the same, so the first window times the group equalled the sum; the test's plan now also grows with how late a range ends; then killed) |
| 161 | counting: no read counted (windows are the engine's pieces, sized by nothing) | history: "across many window boundaries …" (+2 more) |
| 162 | counting: counted windows cut at the rule's bound, not by the points counted | history: "a plain alerting backtest over a week of three series …" |
| 163 | counting: a count above the rule's bound accepted | history: "a window holding more points than the model sized it for …" (its counted case) |
| 164 | counting: a window holding more points than its count said evaluated anyway | history: "a window holding more points than its series count said …" |
| 165 | window boundary (counted windows): a step skipped at every boundary | history: "across many window boundaries …" |
| 166 | window boundary (counted windows): windows overlap by a step | history: same |
| 167 | SLO state: a series first evaluated at query time 0 treated as never evaluated | slo: "a series first evaluated at query time 0 keeps that bucket …" |
| 168 | SLO validation: a severity label from the group's labels reported at the rule | slo: "problems come back with a path and a fix …" |
| 169 | `exceeded`: a plan over in samples named bytes | history: "over the budget nothing is fetched: the warm-up is refused with the plan's numbers …" (+2 more: the backtests of every kind, the monitors API) |
| 170 | `exceeded`: more than 1,000 range queries named memory | history: "windows that would take more than 1,000 range queries: refused over the queries budget …" |
| 171 | `exceeded`: the HTTP answer leaves it out (null whatever the run said) | history: "POST /monitors/backtest takes an SLO or anomaly monitor …" (+3 more: memory, CPU, queries over HTTP) |
| 172 | `exceeded`: a refused warm-up does not say which budget | history: "over the budget nothing is fetched …" (+3 more: the engine's refusal as null, memory, CPU) |
| 173 | the queries refusal says nothing was fetched though the series counts were read | history: "windows that would take more than 1,000 range queries …" |
| 174 | ring blocks: values stored at the wrong float width (Float32 precision) | anomalystore: "Float64 values round-trip exactly through base64 …" (+ the state round trips) |
| 175 | ring blocks: the block boundary off by one (a block's last slot taken for the next block's) | anomalystore: "robust_z, the default (1,500 points): the library's state … written whole and read back …" (+ the 2,200-tick evaluation) |
| 176 | ring blocks: every block written at every tick (not only the head and the current block) | anomalystore: "robust_z, the default window (1,500 points), 2,200 ticks: … two rows a steady tick" (+1 more) |
| 177 | ring blocks: the reader keeps points the window evicted since their block was written | anomalystore: "robust_z, the default window …, 2,200 ticks: gaps, missing values, evictions and replays …" (+1 more) |
| 178 | ring blocks: a block rewritten only for a pruned series (one series gone quiet keeps every other series' old entries) | anomalystore: "one series gone quiet keeps no other series' old entries …" |
| 179 | version gate ignored: version 2 written whatever the gate says | anomalystore: "through the Ruler object … 1,700 random ticks …" (+1 more: the gate at 1) |
| 180 | conversion: version 1 rows left beside version 2 ones | anomalystore: "version 1 rows are read and rewritten as version 2 at the next tick …" |
| 181 | rows renumbered by a release without version 2 not rewritten under their own chunks | anomalystore: "a shard move carries version 2 rows …; rows a release without version 2 renumbered … rewritten whole" |
| 182 | CPU model: robust z priced by its stored (ring block) size, not by the points it scans | anomalystore: "the CPU and memory models price robust z by the points it scans …" |
| 183 | save-time estimate: the blocks a window spans counted one short | anomaly: "saved again unchanged, a stored rule keeps the defaults …" (+1 more: anomalystore's caps by version) |
| 184 | readers first broken: this release writes version 2 while gated off (the gate shipped on) | anomalystore: "readers first: this release (the gate as shipped) writes version 1; the next … reads those rows …" |
| 185 | readers first broken: gated off, this release cannot read version 2 (the next release's rows refused after a rollback) | anomalystore: "the stored form is the state, bit for bit: robust_z, 50 points …" (+13 more, every reading of version 2) |
| 186 | review m-12: the reader checks no block against the head (a missing block is read as a shorter window) | anomalystore: "a missing or partial block is detected … a missing block row: refused …", "… a partial block …", "through the Ruler object: … state_unreadable …" |
| 187 | review m-12: a block row the head lists may be missing (neither the missing check nor the count) | anomalystore: "a missing or partial block is detected … a missing block row: refused …", "… a partial block …", "through the Ruler object …" |
| 188 | review m-12: a partial block (one series' entry gone) is read (entries not counted) | anomalystore: "a missing or partial block is detected … a partial block …", "through the Ruler object …" |
| 189 | review m-12: a block row the head does not list is accepted | anomalystore: "a missing or partial block is detected … a partial block …, an extra block, a head without the list: refused" |
| 190 | review m-12: a head without the block list is read (the format before the review) | anomalystore: "a missing or partial block is detected … a partial block …, an extra block, a head without the list: refused" |
| 191 | review m-12: the writer lists only the blocks this write touched | anomalystore: "results do not change: … robust_z, the default window (1,500 points), 2,200 ticks …" (+9 more, among them the incremental-writes test) |
| 192 | `for` restarts on the new shard: a moved group's first evaluation there starts from no alerts | robust: "shard splitting through the API moving a group preserves its alert state: pending and firing alerts keep th…" (the final `[name, state, activeAt, firingSince]` check: a new activeAt) |
| 193 | a moved group waits four intervals on its new shard before its first evaluation (its pending alerts fire late) | robust: "shard splitting through the API moving a group preserves its alert state: pending and firing alerts keep th…" (the same check: still pending at the promised tick) |
| 194 | D95: a tick does not store the health that changed (memory only, the reported bug) | health: "the monitors list and /api/v1/rules answer the same after an eviction …" (+10 more) |
| 195 | D95: the constructor does not read `rule_health` back | health: "the monitors list and /api/v1/rules answer the same after an eviction …" (+14 more) |
| 196 | D95: every evaluation is a change (a row per group per tick) | health: "a change of health writes one row for the group; a tick without one writes none …", "a group's rules are stored 200 to a row …", "an alarm run again for the same evaluation time writes nothing more …" |
| 197 | D95: a restored rule keeps its row's evaluation time though its group's cursor is later | health: "a change of health writes one row … the later of its row's and its group's cursor …", "with a heartbeat every tick … come back exactly …" |
| 198 | D95: memory ahead of storage (health adopted before the transaction commits) | health: "a crash inside the tick's transaction stores no health and leaves memory as storage is …" |
| 199 | D95 (review H-1): a load under a cursor a release before them wrote keeps the rows (a roll forward shows stale health) | health: "rows are not trusted under a cursor a release before them wrote …", "review H-1 (the reviewer's F1) …" |
| 200 | D95 (review M3): the heartbeat is not forced after a distrusted load (every restart until the regular heartbeat deletes what this release wrote) | health: "storage at version 3 migrates to 4 …", "rows are not trusted under a cursor a release before them wrote …" |
| 201 | D95: a save does not rewrite the group's health rows (a removed rule's entry stays, and comes back with it) | health: "a rule removed and saved again starts unknown …; a deleted group's rows go with it" |
| 202 | D95: deleting a group leaves its health rows | health: "a rule removed and saved again starts unknown …; a deleted group's rows go with it" |
| 203 | D95: a save keeps only the health of rules with alerts (a recording rule's and a failing rule's are lost) | health: "a rule added since the last tick stays unknown after an eviction …", "saving a group keeps the health of every rule it keeps …" |
| 204 | D95: a group bundle carries no health | health: "a group moved to another shard keeps its rules' health and last evaluation, durably …" |
| 205 | D95: an imported group ignores the health its bundle carries | health: "a group moved to another shard keeps its rules' health …" |
| 206 | D95: an error kept whole in memory (cut only when read back from storage) | health: "an error is kept to 500 characters, in memory as in storage" |
| 207 | D95: every rule of a group under one chunk number (rules past the first chunk never stored) | health: "a group's rules are stored 200 to a row: an engine outage that fails all of 450 rules writes 3 rows …" |
| 208 | D95: loading rule health without naming the tenant (`OR 1`) | health: "a row of another version is read as nothing …; an entry for a rule the group no longer has is ignored" (its other tenant's row) |
| 209 | D95: a group's last duration not read back from the cursor | health: "with a heartbeat every tick the group's last evaluation and duration … come back exactly …" |
| 210 | D95: another error message is not a change | health: "another error message, or data going missing, is a change: one row each …" |
| 211 | D95: data going missing (the no-data flag) is not a change | health: "another error message, or data going missing, is a change: one row each …" |
| 212 | D95: migration 4 not readable by releases before it (no rollback target) | compat: "storage written by the pre-versioning release is adopted as version 1 …" (+4 more, among them the newer-storage and upgrade-to-4 tests) |
| 213 | D95: the stored body changes shape without a new format version | golden: "store.rule-health: the stored health and last evaluation of a group's rules …" |
| 214 | D95 (review H-4): an error compared as raw text (a count that moves every tick writes a row every tick) | health: "review H-4 (the reviewer's F4, extended) …" |
| 215 | D95 (review H-2): load reads an entry from any chunk, for any key (no positional check) | health: "review H-2: an entry is read only from the chunk its rule's position puts it in …" |
| 216 | D95 (review H-2, M9): load reads an entry from any chunk if the group has the rule (the check before the review) | health: "review H-2: an entry is read only from the chunk its rule's position puts it in …" |
| 217 | D95 (review H-2, H-6): load leaves rows of gone groups and past a group's last chunk | health: "review H-2, H-6: rows of a group that no longer exists, or past a group's last chunk, are deleted at load …" |
| 218 | D95 (review M5): a save keeps the rows past the group's new last chunk | health: "review H-2, H-6 …" (the rows read right after this release's shrinking save) |
| 219 | D95 (review M7): releasing a group keeps its rows | health: "a group moved to another shard keeps its rules' health …" (the source's rows after `releaseGroup`) |
| 220 | D95 (review M8): turning the dead-man's switch off keeps its row | health: "the switch's rule keeps its health when its interval changes, and loses its row when the switch is turned off" |
| 221 | D95 (review M11): a change of the dead-man's interval drops its rule's health | health: the same |
| 222 | D95 (review M17): a new group keeps the rows of a gone group of the same name | health: "a group saved under the name of one whose rows are still there … starts unknown" |
| 223 | D95 (review M1): the heartbeat writes the cursor without the flag (every load deletes the rows) | health: "the monitors list and /api/v1/rules answer the same after an eviction …" (+16 more) |
| 224 | D95 (review R2-1): every number of an error masked (the round-1 form: 429 → 400 is not stored) | health: the two "review round 2, R2-1 …" tests (the reviewer's probes) |
| 225 | D95 (review R2-1): the detector and series-cap messages' counts not masked | health: "errorKey masks only the counts of the ruler's own messages …" |
| 226 | D95 (review R2-2, N2): the distrusted load deletes every tenant's rows | health: "review H-1 (the reviewer's F1) …" (another tenant's row seeded before the load) |
| 227 | D95 (review R2-3): only a flag of exactly 1 is a flag | health: "review round 2, R2-3: a flag a later release raised (ruleHealth 2) is a flag …" |
| 228 | destinations: a saved config leaves the waiting notifications as they are | destinations: "… does not answer its receiver gets another name, and the…: whoever is named now is told at once, and once" (+14 more) |
| 229 | destinations: another destination in control leaves the waiting notifications as they are until they are due | wiring: "… Alertmanager form through a tenant route that names viz:default, and a URL change in control is followed" (+2 more) |
| 230 | destinations: a hand-off that brings another destination from control but no news of its own does not set the alarm | wiring: "… Alertmanager form through a tenant route that names viz:default, and a URL change in control is followed" (+1 more) |
| 231 | destinations: a pass sends what waited when it began, whatever the settings say meanwhile | destinations: "…tion changes while a request is out: what waits behind it for the same address is not sent there any more" |
| 232 | destinations: a neighbour that moved up is taken for a replacement (it is notified twice) | destinations: "… does not answer a second address goes beside it, and th…: whoever is named now is told at once, and once" (+2 more) |
| 233 | destinations: an address that moved in the list is not found again | destinations: "…webhooks was removed: the other, now first in the list, keeps its own notification and gets no second one" |
| 234 | destinations: a notification given up on leaves no reason in the history | destinations: "… does not answer its receiver gets another name, and the…: whoever is named now is told at once, and once" (+19 more) |
| 235 | destinations: a failure is recorded whatever became of the row meanwhile | destinations: "…what that request brings does not undo the change, and the rows behind it are not sent to the old address" (+1 more) |
| 236 | destinations: under a config this release cannot use, the alarm is armed for the waiting notifications all the same | destinations: "…fig this release cannot use, waiting notifications are kept, looked at now and then, and sent once it can" |
| 237 | destinations: a notification is sent to an address that nothing can arrive at | destinations: "… be reached is sent to, what cannot be fails at once with the reason, and the receiver says what is wrong" (+1 more) |
| 238 | alarms: a notifier alarm that failed is set again without a pause | exactly-once: "…ery time comes back after a pause that doubles up to a minute; what it failed at is sent once it does not" |
| 239 | alarms: an alarm that worked does not start the count of failures again | exactly-once: "…ery time comes back after a pause that doubles up to a minute; what it failed at is sent once it does not" |
| 240 | alarms: the notifier asks control before it is sure to set the next alarm | wiring: "…that cannot be stored: the old destination stays, the alarm stays armed, and the change is taken up later" |
| 241 | alarms: after a tick that died, hand-off rows are due at once | exactly-once: "…es every time pauses between tries, also with a hand-off waiting; the transitions arrive once it does not" |
| 242 | answers: a cache may keep them | http: "…er says that no cache may keep it and that its type is what it says: JSON, YAML, errors, the health check" (+1 more) |
| 243 | answers: an unexpected failure is answered and not logged | http: "…d a 500 is logged once: the route, the kind of error and where it was thrown, and nothing of the tenant's" |
| 244 | answers: the log line prints the message of any error, whatever it quotes | http: "…d a 500 is logged once: the route, the kind of error and where it was thrown, and nothing of the tenant's" |
| 245 | answers: the log line holds the path as it was sent, not the route | http: "…d a 500 is logged once: the route, the kind of error and where it was thrown, and nothing of the tenant's" |
| 246 | Slack: a message's title is not escaped | unit: "…essage carries names, labels, annotations and receivers as text: no mention, no link, no entity of theirs" |
| 247 | Slack: an alert's line is not escaped | unit: "…essage carries names, labels, annotations and receivers as text: no mention, no link, no entity of theirs" |
| 248 | Slack: the receiver's name is not escaped | unit: "…essage carries names, labels, annotations and receivers as text: no mention, no link, no entity of theirs" |
| 249 | Slack: the ampersand is escaped last, so the other two are escaped twice | unit: "…essage carries names, labels, annotations and receivers as text: no mention, no link, no entity of theirs" |
| 250 | export: a name's line break ends the comment it is written in | monitors: "…t stays a rule file whatever monitors are called: what it says of fields left out is comments, every line" (+1 more) |
| 251 | export: a value keeps the characters that make readers refuse the file | yaml: "…endent YAML implementation property: whatever the emitter writes, both parsers read back to the same data" |
| 252 | export: a text of several lines keeps them too | yaml: "…endent YAML implementation property: whatever the emitter writes, both parsers read back to the same data" |
| 253 | runbook: the annotation is not checked when a monitor is saved | monitors: "…a runbook is a web address, given as runbookUrl or as the annotation; a read makes a link of nothing else" |
| 254 | runbook: a read passes on whatever the annotation holds as the link | monitors: "…a runbook is a web address, given as runbookUrl or as the annotation; a read makes a link of nothing else" |
| 255 | runbook: the address may begin with a template | monitors: "…a runbook is a web address, given as runbookUrl or as the annotation; a read makes a link of nothing else" |
| 256 | destinations: a receiver may have any number of them | unit: "…and its delivery may spend; a config stored before that keeps its destinations and gets the nearest value" |
| 257 | destinations: a stored receiver with more than the limit takes the whole config with it | unit: "…and its delivery may spend; a config stored before that keeps its destinations and gets the nearest value" |
| 258 | delivery: a value outside its bounds is saved | unit: "…and its delivery may spend; a config stored before that keeps its destinations and gets the nearest value" |
| 259 | delivery: a stored value outside its bounds is used as it is | unit: "…and its delivery may spend; a config stored before that keeps its destinations and gets the nearest value" |
| 260 | dryRun: a value that is neither true nor false is taken for false | http: "dryRun on every write spelled any other way, or given as both: refused, and nothing changes" (+1 more) |
| 261 | dryRun: another spelling of the name is ignored | http: "dryRun on every write spelled any other way, or given as both: refused, and nothing changes" |
| 262 | dryRun: true in one place and false in the other makes the change | http: "dryRun on every write spelled any other way, or given as both: refused, and nothing changes" |
| 263 | dryRun: a DELETE's body is not read | http: "…d for in the query or in the body, a DELETE's too: 2xx, says dryRun, and changes nothing the API can show" (+1 more) |
| 264 | dryRun: a body that is not an object is taken for an empty one | http: "dryRun on every write spelled any other way, or given as both: refused, and nothing changes" |
| 265 | dryRun: a route is a write only if it is not a DELETE | http: "…nd every route is documented with its method, scope and dryRun; nothing is documented that does not exist" (+2 more) |
| 266 | addresses: a saved config is not held to the rule | destinations: "…it is held to the rule: each address is refused with its path and what to do, and the stored config stays" |
| 267 | addresses: a stored config is held to the rule when it is loaded (one old address takes every notification with it) | destinations: "… be reached is sent to, what cannot be fails at once with the reason, and the receiver says what is wrong" (+1 more) |
| 268 | addresses: a stored one that nothing can arrive at is tried like any other | destinations: "… be reached is sent to, what cannot be fails at once with the reason, and the receiver says what is wrong" (+1 more) |
| 269 | addresses: a stored http one is no longer sent to | destinations: "… be reached is sent to, what cannot be fails at once with the reason, and the receiver says what is wrong" |
| 270 | addresses: control's destination is not held to the rule | destinations: "…s stored before the rule for them (contracts/webhook.ts) the destination set in control is held to it too" |
| 271 | addresses: what is wrong with a stored one is not shown | destinations: "… be reached is sent to, what cannot be fails at once with the reason, and the receiver says what is wrong" (+1 more) |
| 272 | addresses: redirects are followed | destinations: "…he notification counts as failed at once, and the history says what to do without quoting where it points" (+2 more) |
| 273 | addresses: a redirect does not count as failed until it was tried again and again | destinations: "…he notification counts as failed at once, and the history says what to do without quoting where it points" |
| 274 | shown: the path of an address is in the answer | shown: "…nswer to any key holds a path, a query or a secret: the config, a dry run, a refusal, a monitor, the RPCs" (+2 more) |
| 275 | shown: the outbox RPC returns the address itself | shown: "…nswer to any key holds a path, a query or a secret: the config, a dry run, a refusal, a monitor, the RPCs" |
| 276 | shown: no marks (two addresses on one host look the same, and one sent back takes the first) | shown: "…nswer to any key holds a path, a query or a secret: the config, a dry run, a refusal, a monitor, the RPCs" (+8 more) |
| 277 | shown: a mark is made anew at every read | shown: "…t: the same address the same everywhere, two on one host differently, in every read and after an eviction" (+11 more) |
| 278 | shown: a mark is computed from the address (it can be tried against a guess) | shown: "…t: the same address the same everywhere, two on one host differently, in every read and after an eviction" (+2 more) |
| 279 | shown: the value of a field viz does not use is in the answer | shown: "… before that, it is named without its value, takes no notification with it, and is refused when sent back" |
| 280 | shown: a known field of another type is in the answer | shown: "… before that, it is named without its value, takes no notification with it, and is refused when sent back" |
| 281 | sent back: a shown address is not put back | shown: "sending back what was shown as it is: every address and secret stays" (+9 more) |
| 282 | sent back: an address moved to another receiver loses its secret | shown: "…shown reordered, one taken out, the receiver renamed: each entry keeps its own address and its own secret" (+2 more) |
| 283 | sent back: the secret goes with the place in the list | shown: "…t: the same address the same everywhere, two on one host differently, in every read and after an eviction" (+9 more) |
| 284 | sent back: a field viz does not use is accepted in silence | shown: "a field viz does not use is refused when it is saved: each with its path, and what is supported" |
| 285 | sent back: a dry run does not know the stored addresses | shown: "sending back what was shown a dry run answers what the save would, and saves nothing" |
| 286 | the rule: an IPv4 address is a host name like another | webhook: "where a webhook may point no IP address, however it is written" (+1 more) |
| 287 | the rule: an IPv6 address is a host name like another | webhook: "where a webhook may point no IP address, however it is written" |
| 288 | the rule: a final dot is part of the name (a valid address is refused) | webhook: "where a webhook may point an https URL at a public host name, with any path, query and port" |
| 289 | the rule: reserved and private top-level names are accepted | webhook: "where a webhook may point no name that exists only inside a network, on this machine, or by convention" (+1 more) |
| 290 | the rule: a name without a dot is accepted | webhook: "where a webhook may point no name that exists only inside a network, on this machine, or by convention" (+1 more) |
| 291 | the rule: a name that is no valid host name is accepted | webhook: "where a webhook may point no name that exists only inside a network, on this machine, or by convention" |
| 292 | the rule: http is accepted | webhook: "… may point no http, and no user name or password: these may work, so they are told apart from what cannot" (+1 more) |
| 293 | the rule: a password without a user name is accepted | webhook: "… may point no http, and no user name or password: these may work, so they are told apart from what cannot" |
| 294 | the rule: the shortened form viz shows is taken for an address | webhook: "where a webhook may point not the shortened form viz shows, whatever a tool has made of it on its way back" (+1 more) |
| 295 | told: a notification counts as told from the moment it is decided | delivery: "…s back down for ten minutes: it is told within a minute after it is back, and the repeat counts from then" (+20 more) |
| 296 | told: the repeat counts from the decision, not from the acceptance | delivery: "…s back down for ten minutes: it is told within a minute after it is back, and the repeat counts from then" (+1 more) |
| 297 | told: a notification that waits is never decided again | delivery: "…d comes back an alert that was over before it was back: nobody is told anything, and the history says why" (+13 more) |
| 298 | told: a notification that is due is decided again before it is tried | delivery: "…is away and comes back what is due when its group has news goes out as it is, and the news right after it" |
| 299 | told: an alert that began again after the tick is missing from what that tick decides | delivery: "… an alert has ended and begun again since the tick: that tick says nothing about it, and what waits stays" |
| 300 | told: a try without an answer counts as not arrived | delivery: "… have arrived the end is told although the beginning was never confirmed; after a plain refusal it is not" (+3 more) |
| 301 | told: an object that stops with a request out forgets that it was sent | delivery: "…ve arrived so may one that was out when the object stopped: its end is told, whatever a later try brought" |
| 302 | told: every notification of a pass that worked counts as sent without an answer | delivery: "…d comes back an alert that was over before it was back: nobody is told anything, and the history says why" (+5 more) |
| 303 | told: a gateway that gave up on the receiver counts as the receiver refusing | delivery: "… have arrived the end is told although the beginning was never confirmed; after a plain refusal it is not" |
| 304 | told: a destination that was away is told the end of what it never heard of | delivery: "…and comes back things changed meanwhile: it hears one message with the state now, not one for each change" (+2 more) |
| 305 | told: and is told it right after it is back | delivery: "…ck an alert that came and went while a notification waited is not spoken of after it, although it is kept" |
| 306 | told: and is told it when nothing else is left to say | delivery: "…mes back an alert that came and went meanwhile is not spoken of, neither by itself nor beside what is new" (+1 more) |
| 307 | told: an end is told again after the alert was muted for a while | delivery: "an end is told once although it was silenced when a notification after it was withdrawn" |
| 308 | told: an end that perhaps arrived is not taken back when the alert fires again | delivery: "…t may have arrived, and is not asked for again before the alert fires: that it fires is said once more" |
| 309 | told: the same notification is replaced at every tick (a new key each time) | delivery: "…s back down for ten minutes: it is told within a minute after it is back, and the repeat counts from then" (+10 more) |
| 310 | told: a notification lists an alert that began again as it was before | delivery: "…rt that ended and fired again before it was told of at all: the notification says since when it fires now" |
| 311 | told: every notification that waits asks its address on its own | delivery: "…with forty notifications waiting it is asked as often as with one, and when it is back all of them arrive" (+1 more) |
| 312 | told: one message that is refused holds up those that were never tried | delivery: "…mes back an alert that came and went meanwhile is not spoken of, neither by itself nor beside what is new" (+3 more) |
| 313 | told: the pause does not grow with the outage | delivery: "…ing receiver costs, and whom one message that it refuses holds up no other, and is tried ever more rarely" (+1 more) |
| 314 | told: the pause grows to `max_backoff` at once | delivery: "…s back down for ten minutes: it is told within a minute after it is back, and the repeat counts from then" (+10 more) |
| 315 | told: an address that works again keeps its pause | delivery: "…m an address that has taken something starts its pauses again, although something else still waits for it" |
| 316 | told: the end of an alert is not kept for a destination that is away | delivery: "…nd comes back told before it went away: the end arrives once it is back, and until then the alert is kept" (+9 more) |
| 317 | told: an alert that is over is forgotten before its end is decided | delivery: "told before it went away: the end arrives once it is back, and until then the alert is kept" and others |
| 318 | told: alerts that are kept take the room of new ones | delivery: "…ling receiver costs, and whom kept alerts make room: a receiver that is away does not keep new alerts out" |
| 319 | told: what waits for an address that failed `max_attempts` times does not say so | delivery: "…ts` tries at an address, whatever waits for it says that it failed, also what was tried less often itself" |
| 320 | told: nor does what is decided after that | delivery: "… or `max_attempts` tries were in vain, also of what never had its turn, and takes it back when it arrives" |
| 321 | told: a refusal does not count as failed at once | notifier: "…and 429 counts as failed at once, as resending the same request seldom helps; it is tried on all the same" |
| 322 | told: what was told stays with the place in the list, not with the address | delivery: "…nother address takes its place: that one has been told nothing, so it hears what fires now, and only that" (+3 more) |
| 323 | told: a key can name two notifications after destinations have moved | delivery: "… been told moves with it a destination that is new in a place where another one was gets a key of its own" |
| 324 | told: a receiver that its route no longer names is told all the same | delivery: "…oves with it a route that names another receiver: that one is told, and the first one hears no more of it" |
| 325 | told: the pause of an address outlives its removal | delivery: "…d comes back an alert that was over before it was back: nobody is told anything, and the history says why" (+6 more) |
| 326 | told: old rows: their destination has heard nothing | delivery: "…e still waiting, and the alert is over: the end is told, because nobody knows what the receiver had heard" |
| 327 | told: old rows: what was given up on stays so although the alert fires | delivery: "…he release before given up on, and the alert still fires: it is told after all, under the key it had" |
| 328 | told: old rows: one that was overtaken arrives after the newer one | delivery: "rows of the release before an earlier one of the same group never arrives after a later one" |
| 329 | told: old rows: one that belongs to no group is tried without end | delivery: "…on has been told moves with it an end that waits when its route goes away is still told, but not for ever" (+1 more) |
| 330 | told: old rows: one that belongs to no group and is not tried stays for good | delivery: "…g to no group any more: one that waits is tried as often as it was then, one given up on goes after a day" |
| 331 | told: the page says that somebody was told when it was only decided | delivery: "…s back down for ten minutes: it is told within a minute after it is back, and the repeat counts from then" |
| 332 | told: the page announces a repeat for a destination that something waits for | delivery: "a receiver that is away and comes back while something waits for a destination, no repeat is announced for it" |
| 333 | told: the page does not name the failure of what was not tried itself | delivery: "…ts` tries at an address, whatever waits for it says that it failed, also what was tried less often itself" |
| 334 | told: the page does not say which channel | delivery: "…wo destinations the one that did not hear is named, by its channel too, while the other one has been told" |
| 335 | told: a refusing receiver gets the oldest notification again and again, and the others never | delivery: "…g receiver costs, and whom refusing everything, it gets each new notification once and then one at a time" |
| 336 | told: a group that has something to say after a delivery waits for its next tick | delivery: "…s away and comes back refused for 45 seconds (a receiver being deployed): told within a minute after that" (+29 more) |
| 337 | sizes: an alert is stored with labels of any length | sizes: "…e megabytes as JSON: the longest are shortened, and the message and the history say which and by how much" (+1 more) |
| 338 | sizes: the ruler keeps labels of any length | sizes: "…shortens the longest labels of a series, says so in its alert, and evaluates the other rules of the group" |
| 339 | sizes: a body takes any number of alerts, however long | sizes: "…of text (alertmanager): as many as fit are in it, the rest are counted, and another alert is told as well" (+1 more) |
| 340 | sizes: what a body leaves out is not counted | sizes: "…of text (alertmanager): as many as fit are in it, the rest are counted, and another alert is told as well" |
| 341 | sizes: a line of a Slack message is as long as its text | sizes: "a notification to Slack: twenty long lines, each cut with its length" |
| 342 | sizes: a message does not say what was shortened | sizes: "…e megabytes as JSON: the longest are shortened, and the message and the history say which and by how much" (+1 more) |
| 343 | sizes: the history does not say it | sizes: "…e megabytes as JSON: the longest are shortened, and the message and the history say which and by how much" (+1 more) |
| 344 | sizes: the history does not say how many alerts the message only counts | sizes: "…of text (alertmanager): as many as fit are in it, the rest are counted, and another alert is told as well" (+2 more) |
| 345 | sizes: a character that JSON escapes counts as one byte | sizes: "…tations that fit stay as they are, and those that do not take at most the bytes they may, exactly counted" (+1 more) |
| 346 | sizes: names of labels do not count | sizes: "…count too: the longest are left out when the names alone take more than half, never the name of the alert" |
| 347 | sizes: a history has a number of entries, but any size | sizes: "a monitor's history of notifications: the oldest entries make room, and are counted" (+2 more) |
| 348 | sizes: the entries that make room are not counted | sizes: "a monitor's history of notifications: the oldest entries make room, and are counted" (+1 more) |
| 349 | sizes: a hand-off row has 200 updates, however long | sizes: "the ruler hands over 200 series with a lot of text in as many rows as they need, and all of them are told" |
| 350 | sizes: the numbers of the hand-off rows count updates, not rows | sizes: "the ruler hands over 200 series with a lot of text in as many rows as they need, and all of them are told" |
| 351 | sizes: a rule keeps any number of long alerts | sizes: "the ruler refuses a rule whose alerts take more than it may keep together, and only that rule" |
| 352 | sizes: an SLO rule keeps the labels of its series whatever they take | sizes: "the ruler refuses an SLO rule whose series have more labels than its row may hold, and only that rule" |
| 353 | sizes: series of an SLO rule that are gone do not make room | sizes: "the ruler an SLO rule whose series come and go: those that are gone make room, the oldest first" |
| 354 | moves: a notification stays although the settings ask for other messages | destinations: "…er a receiver that refuses the message as it is: once the format is right, the alerts arrive in that form" (+2 more) |
| 355 | moves: a new link in every message is no reason to decide again | destinations: "…t refuses the message as it is: once what it names as its origin is right, the alerts arrive in that form" |
| 356 | moves: what may have been heard is forgotten when the settings change | delivery: "… a try that nobody answered, then other messages are asked for, and the alert ends before one is accepted" (+1 more) |
| 357 | moves: what waits is tried when it was due, not when the settings change | destinations: "…uration changes nothing about its destination changed: it stays, with its key, and is tried again at once" |
| 358 | moves: the pause of an address outlasts a change of the settings | destinations: "…uration changes nothing about its destination changed: it stays, with its key, and is tried again at once" |
| 359 | memory: a failed read of storage counts as an empty one | exactly-once: "…not be written, and storage cannot be read again either: nothing is decided or answered from empty memory" (+2 more) |
| 360 | memory: the alarm goes on with it | delivery: "…fails twice while a hand-off is stored, and an alarm is the next to come: it decides what is due" |
| 361 | sent back: of several secrets the first is taken | shown: "…eiver keeps its secret, wherever else the address stands; when that leaves two, the secret has to be sent" (+2 more) |
| 362 | sent back: has_secret says what is not stored, and nobody is told | shown: "… with its address, not with its place: another address there does not get it, and an empty one removes it" (+1 more) |
| 363 | the rule: an address may have a fragment | shown: "… was shown whatever a tool has made of a shown address, it is refused: the stored one and its secret stay" (+3 more) |
| 364 | export: half a character is written as it is | yaml: "…a text that was cut in the middle of one, is written as U+FFFD: no reader takes it, also not as an escape" |
| 365 | redirect: the same message is sent again and again | destinations: "…tification counts as failed at once, and the history says what to do without quoting where it points" (+2 more) |
| 366 | redirect: the next tick takes it up again | destinations: "…what is new at once, each again after `repeat_interval`, the end for a day, and nothing is left then" (+2 more) |
| 367 | redirect: a message answered with one counts as not arrived | destinations: "…what is new at once, each again after `repeat_interval`, the end for a day, and nothing is left then" |
| 368 | redirect: it is not sent again when the settings change | destinations: "…is sent it again when the settings change, whatever changed in them, and an eviction changes nothing" |
| 369 | pause: `max_backoff` holds for as long as an address fails | delivery: "… `max_backoff` holds while a failure is new; after `max_attempts` tries the pauses are those of everybody" |
| 370 | pause: where nothing answers, a new notification waits as long as the old ones | delivery: "…okes on holds up no other, for days, and nothing new waits for more than a minute once a receiver is back" |
| 371 | pause: a receiver that cannot take one message is taken for one that is away | delivery: "…okes on holds up no other, for days, and nothing new waits for more than a minute once a receiver is back" |
| 372 | sending: one address after the other | delivery: "…receiver costs, and whom receivers that take a request and never answer hold up nobody at another address" |
| 373 | sending: a batch that comes again sets no alarm | destinations: "…h whose call ended after it was stored and before the alarm was set: handed over again, it sets the alarm" |
| 374 | sending: an alert that came under a config that cannot be used never gets a group | destinations: "the alarm is armed only for work it will do an alert that comes under such a config is told once it can be" |
| 375 | sending: nothing wakes the notifier for it | destinations: "the alarm is armed only for work it will do an alert that comes under such a config is told once it can be" |
| 376 | alarms: one that cannot work out when to come back does not come back | destinations: "the alarm is armed only for work it will do one that cannot work out when to come back comes back all the same" |
| 377 | inhibition: a source that is a target too inhibits its peers | unit: "…s targets that share the `equal` labels with a firing source, and never lets an alert inhibit itself" (+1 more) |
| 378 | inhibition: the sources are gone over for every target | unit: "…ences (pure) answers for many targets and times as for one at a time, and goes over the sources once" |
| 379 | told: the try that makes the address fail for good is not marked itself | delivery: "…ts` tries at an address, whatever waits for it says that it failed, also what was tried less often itself" |
| 380 | redirect: it is never taken up again | destinations: "…what is new at once, each again after `repeat_interval`, the end for a day, and nothing is left then" (+2 more) |
| 381 | redirect: nothing wakes the notifier to take it up | destinations: "…what is new at once, each again after `repeat_interval`, the end for a day, and nothing is left then" (+2 more) |
| 382 | redirect: an end waits for as long as a repeat | destinations: "…ars of an end that met one, however often alerts are repeated, but not of one that is over for a day" |
| 383 | redirect: taken up again although somebody has the alert | destinations: "a receiver that redirects for a while is not sent it again while somebody has acknowledged the alert" |
| 384 | inhibition: a source inhibits after its end | notifier: "…a firing source mutes matching targets with equal labels; they are notified once the source resolves" |
| 385 | inhibition: a source inhibits before its beginning | unit: "…ences (pure) answers for many targets and times as for one at a time, and goes over the sources once" |
| 386 | inhibition: the end of a source counts as a time at which it fires | unit: "…ences (pure) answers for many targets and times as for one at a time, and goes over the sources once" |
| 387 | inhibition: a source that began while another fired is forgotten | unit: "…ences (pure) answers for many targets and times as for one at a time, and goes over the sources once" |
| 388 | stored: an alert is taken from storage as long as it is | sizes: "…about an alert that was stored longer than one may be: it is told, shortened, and so is the next one" |
| 389 | storage: an answer is recorded in an empty memory | delivery: "…fails three times while another request is out, which is then answered 404 (max_attempts 8): both are told" (+1 more) |
| 390 | storage: a pass ends with the first address whose answer cannot be stored | delivery: "… whom what one address answered cannot be stored: the pass waits for the other requests that are out" (+1 more) |
| 391 | sending: six addresses at a time | delivery: "…g receiver costs, and whom five requests are out at most: an object may have six, and one stays free" |
| 392 | ends: a group that goes says nothing | destinations: "…es: whoever heard the beginning hears it at once, and only that; what fires is told by the new group" (+2 more) |
| 393 | ends: only a group that goes speaks to a destination that the route leaves | destinations: "…he route goes to another receiver between two ticks: the first is told the end, the other what fires" |
| 394 | ends: a request that is out when the groups change counts as not sent | destinations: "… says that it fires is out when the groups change, and is not answered: its end is told all the same" |
| 395 | ends: one that waits is told although the alert fires again | destinations: "… that waits is not told once the alert fires again, whether that comes before the change or after it" |
| 396 | ends: one that waits is told although the alert fired again before the change | destinations: "… that waits is not told once the alert fires again, whether that comes before the change or after it" |
| 397 | sizes: the name of the alert may be left out | sizes: "… too: the longest are left out when the names alone take more than half, never the name of the alert" |
| 398 | sizes: the series of an SLO that were there last make room first | sizes: "the ruler an SLO rule whose series come and go: those that are gone make room, the oldest first" |
| 399 | redirect: an end beside a firing alert waits for as long as a repeat | destinations: "…ars of an end within four hours when the message tells of a firing alert too, however long `repeat_interval` is" |
| 400 | ends: one that comes in the millisecond of a decided tick is dropped while the message waits | destinations: "… in the millisecond of a tick that is decided, and the message then has to wait: told after the beginning" |
| 401 | sizes: stored annotations are read as they are | sizes: "… annotations were stored longer than they may be: they are shortened when it is read, and the message says so" |
| 402 | ends: a message of several goes only when all of its alerts fire again | destinations: "two ends wait in one message and one of the alerts fires again: the message goes, so nobody hears that this one is over" |
| 403 | http: a backtest takes any JSON for a body | http: "a backtest with a body that is no object is refused, and says why" |
| 404 | http: the backtest of a saved monitor takes any JSON for a body | the same |

**On Cloudflare** (a stage of this branch without the app, 2026-12-31, 19:18 to 19:47 UTC; `e2e/run.mjs --only monitors` with a receiver
of its own): 30 tests passed, 11 are known defects, and one failed: a backtest with the body `null` was answered 500 (MON-12). Three marks for
defects were stale (MON-03, MON-46, MON-54). On the repaired source MON-03, 12, 46 and 54 pass, and so does MON-55, which is new: a redirect is
not followed, the monitor says so, and the receiver is told at the next repeat. What stays: a new alert waits as long as a slow receiver takes
(MON-47: 14.8 s late), and a route added in front of others sends their messages again (MON-51).

**A backtest's body: mutants 403 and 404** (`node scripts/mutants.mjs 403 404`, on a scratch copy, 2026-12-31): 2 of 2 killed; all
404 match exactly once (`--check`).

**The second look of D112's second review: mutants 399–402, and 291, 308, 366, 380–383, 388, 392–396 re-run** (`VIZ_SCRATCH=<scratch>
node scripts/mutants.mjs <numbers>`, in two parts, each on its own scratch copy, 2026-12-31): **17 of 17 killed** on the first run. 382's
pattern follows the new source; all matched exactly once (`--check`).

**The second review of D112: mutants 380–398, and those near the changed lines re-run** (`VIZ_SCRATCH=<scratch>
node scripts/mutants.mjs <numbers>`, in parts side by side, each on its own scratch copy, 2026-12-31): 380–398 and 15,
18, 327, 365–368, 377, 378: **28 of 28 killed** on the first run. The other 84 of D112 (and before it) that change
`src/notifier.ts` were run again too: 82 killed, and 308 and 360 survived, because what had killed them now comes about in another
order (308) or was held twice (360). Each has a test of its own now, and both are killed. 327's and 366's patterns follow the new source;
all 398 matched exactly once (`--check`).

What that review, by somebody who had written neither the change nor the first review, found, and what became of it:

| Finding | Now |
|---|---|
| a receiver that answers with a redirect once is not told again for as long as the alert fires | told again after `repeat_interval`, the end of an alert after 4 h at the latest, for a day (part 19); 366, 380–383, 399 |
| control took a default destination that the ruler would never send to | control applies `contracts/webhook.ts` when it is saved (`control/test/service.test.ts`, one mutant there) |
| what inhibition rules cost a pass | one index for all alerts and ticks (`inhibitors`). A pass over 4,900 alerts, each its own group with its own ticks, takes 0.27, 0.29 and 0.57 s with 1, 5 and 64 rules, and 0.30 s without any (measured here, wall clock, one run each); 378, 384–387 |
| the bounds hold for alerts as they arrive | they hold for those an earlier release stored, too: shortened when read; 388 |
| two storage errors at one address, and the answer of another can be lost | before an answer is recorded, memory is loaded again if it was lost. A test holds that for a failed try (389), not for a success or for the start of a request |
| after a change of `group_by`, an old "resolved" can arrive after the new "firing" | withdrawn when the alert fires again; 395, 396 |
| an end between two ticks is told to nobody when `group_by` changes then | the group tells it before it goes, also when only its route changes; 392–394 |
| texts that were not true, and nothing on the users' page about alerts that differ only in what is cut off | corrected; `docs/pages/54-notifications.md` |
| four promises that no test held | 390, 391, 397, 398 |

The same reader looked at the repairs once more (`design/reviews/d112-notifications-2.md`): approve with changes, all minor.

| Finding | Now |
|---|---|
| R2-9: an end that shares its message with a firing alert waited `repeat_interval` after a redirect, and with 24 h or more it was lost | sent again after 4 h at the latest; 382, 399 |
| R2-12: an end in the very millisecond of a tick that is decided was dropped when the message had to wait | the alert is kept until the message is settled; 400 |
| two promises that no test held | stored annotations are bounded when read (401); a message with several ends goes when one of the alerts fires again (402) |
| R2-10, R2-11: ends that are not told when the settings change while a receiver is away | open, below |

**Not covered: an end that is not told.** The receiver has to be away, or redirect, while the settings change. It then goes on believing that the alert fires.

- `group_by` or a route changes while the alert fires, and the alert ends before the receiver has accepted the first message of its new
  group: that group does not know what the receiver heard from the old one (R2-10).
- An end that waits and whose group has gone is withdrawn when its alert fires again. The ends of other alerts in the same message go with it.
- The last message of a group that goes is tried `max_attempts` times, about two minutes at the default, and only once if it is
  answered with a redirect or refused with a 4xx. Then it is given up, and the history says so (R2-11).

What would close them is named in D112 ("Not covered") and was not tried.

That review's random histories (its own test, what each receiver heard; 1,020 with redirects among the answers and repeats every
20 minutes, and 1,020 without redirects) were run again on this source: no alert that fires was left untold in any of them.
It still reports ends of silenced alerts, ends of alerts that were over before they could be told, and repeats of what was
known, as before; the review had read a part of those and found them intended, and they were not read again here.

**Destinations, delivery, sizes, inhibition (D112): mutants 228–379, and 7, 12, 15, 18, 30, 33, 34, 35, 43, 45,
52, 86 re-run** (`VIZ_SCRATCH=<scratch> node scripts/mutants.mjs <numbers>`, in parts side by side, each on its
own scratch copy, 2026-12-31): **164 of 164 killed**, not all at the first run. Seventeen survived it and led to
tests or to a repair:

- *The property held twice, or the edit changed nothing:* 230, 231 and 235 are rewritten to break it.
- *No test looked there:* 298, 299, 305, 307, 310, 315, 319, 332, 333, 350, 353, 360. Their tests are new. 319
  also found that the try that makes an address fail for good did not mark its own notification; it does now
  (379).
- *The test was wrong:* 272 (the harness followed a redirect to itself without end) and 364 (half a character in
  a string literal became U+FFFD on the way to the test).

The 33 patterns that no longer matched the source were rewritten; all 379 match exactly once (`--check`). One
run of `belief.test.ts` before the mutants ended in a failure whose message was not kept. The same file then
passed 8 of 8 runs, and 864 more scenarios with other seeds (36 runs of 24); it takes 35 to 46 s alone and had
the suite's limit of 120 s on a busy machine, so its own limit is 300 s now. That the limit was the cause is
likely, not shown. 1–6, 8–11, 13, 14, 16, 17, 19–29, 31, 32, 36–42, 44, 46–51, 53–85, 87–227 were not re-run.

**The review of D95, round 2: mutants 224–227, and 194–223, 2, 3, 10, 11, 14, 103 re-run**
(`VIZ_SCRATCH=<scratch> flock -w 3600 <lock> env -u CLOUDFLARE_API_TOKEN -u CLOUDFLARE_ACCOUNT_ID
node scripts/mutants.mjs 2 3 10 11 14 103 194 … 227`, on a scratch copy, deleted after, 2026-12-10):
**40 of 40 killed on the first run**, shared tree unchanged. 214's pattern follows the new
`errorKey`. The round-1 run follows.

**The review of D95: mutants 214–223, and 194–213, 2, 3, 10, 11, 14, 103 re-run**
(`VIZ_SCRATCH=<scratch> flock -w 3600 <lock> env -u CLOUDFLARE_API_TOKEN -u CLOUDFLARE_ACCOUNT_ID
node scripts/mutants.mjs 2 3 10 11 14 103 194 … 223`, on a scratch copy, deleted after, 2026-12-09):
**36 of 36 killed**, shared tree unchanged. 214–223 are the review's findings and its six surviving
mutants (M5 → 218, M7 → 219, M8 → 220, M9 → 216, M11 → 221, M17 → 222; M1 → 223, M3 → 200). 199 and
200 were rewritten for the new roll-forward rule, and 197's and 208's patterns brought up to date
(the first run of this list reported 197 as not applied; the run above is after the fix). The
first version's run follows.

**Rule health is durable (D95): mutants 194–213, with 2, 3, 10, 11, 14 and 103 re-run**
(`VIZ_SCRATCH=<scratch> flock -w 3600 <lock> env -u CLOUDFLARE_API_TOKEN -u CLOUDFLARE_ACCOUNT_ID
node scripts/mutants.mjs 2 3 10 11 14 103 194 … 213`, on a scratch copy, deleted after, 2026-12-09):
**26 of 26 killed on the first run**, shared tree unchanged. 194 is the reported bug itself; the
reproduction test kills it. 2, 3, 10, 11 and 14 are the earlier state mutants nearest the changed
commit and load; 11's and 103's patterns had gone stale with this change (the commit condition and
the group delete now carry the health rows) and were brought up to date, and every one of the 213
patterns was checked to occur once in the source. The runner now gives each vitest run a module
cache of its own (`--fsModuleCachePath` in the run's temporary directory), since the copy's
`node_modules` is a link to the shared tree's and its cache could serve the previous mutant's code
(AGENTS.md, Shared machine). 1, 4–9, 12, 13, 15–102, 104–193 were not re-run.

**The head's block list (review of D60, m-12): mutants 186–191** (`VIZ_SCRATCH=<scratch> node
scripts/mutants.mjs 186 187 188 189 190 191`, the script's own copy of a copy of the whole tree in
a scratch directory, deleted after): **6 of 6 killed on the first run**, shared tree unchanged.
189 and 190 are caught by one test only (the one that removes a series' entry, adds a block, and
strips the list); 191, a writer that lists only the blocks it touched, is caught by every
version 2 evaluation test, since the next read of its rows is refused. 1–185 were not re-run: this
change touches only `readV2`, the head `planV2` writes, and nothing else of the ruler.

**Readers first: mutants 184–185, and 146–157, 174–183 re-run with the gate off** (`VIZ_SCRATCH=<scratch>
node scripts/mutants.mjs 184 185 174 … 183 146 … 157`, on a scratch copy, deleted after): **24 of 24 killed on the first run**, shared tree unchanged.
The two asked for: 184 (writes version 2 while gated off) and 185 (cannot read version 2 while gated
off); 179 (version 2 written whatever the gate says) is the third way to break it. All 185 patterns
match the source exactly once.

**Windowed state as ring blocks: mutants 174–183, and the anomaly mutants re-run** (`VIZ_SCRATCH=<scratch>
node scripts/mutants.mjs 174 … 183 60 … 81 104 … 130 146 … 157`, on a scratch copy, deleted after):
**71 of 71 killed on the first run**, shared tree unchanged: the ten new ones, and every anomaly mutant (60–81, 146–157) and history mutant (104–130) re-run on the final code. The three asked for are 174 (float width), 175 (block boundary) and 176 (every block
every tick). Four earlier patterns had gone stale with this change and were brought up to date to
the same property (61, 62, 73: the state's write and read are planned in `anomaly.ts`; 108: the
warm-up's write); all 183 patterns match the source exactly once.

**`over_budget` names its budget: mutants 169–173** (`VIZ_SCRATCH=<scratch> node scripts/mutants.mjs
104 105 106 120 122 123 124 125 158 163 164 169 … 173`, on a scratch copy, deleted after): **16 of 16
killed on the first run** (the five new ones, and the eleven whose `history.ts` refusals the field
touched), shared tree unchanged; all 173 patterns match exactly once. On viz-mcp's side, five
mutants of `backtest_monitor`'s reading were run on a scratch copy of `mcp/` (outside git; not added
to `mcp/scripts/mutants.mjs`, outside this change), each killed by `mcp/test/backtest.test.ts`: the
field ignored (numbers and wording only), a value it does not know guessed from the numbers, null
read as an older ruler, the client dropping the field, `queries` mapped to the memory model's state.

**PR #3's last fix, ported: mutants 158–168** (main's 131–141, renumbered after this tree's 131–157;
`VIZ_SCRATCH=<scratch> node scripts/mutants.mjs 22 24 33 34 35 38 43 44 45 82 … 168`, on a scratch
copy, deleted after): **96 of 96 killed on the first run**, shared tree unchanged. That is the eleven
ported mutants; every mutant whose pattern the port rewrote (104–106, 120, 122–125, as on main) or
whose code moved under it (107–119, 121, 126–130, and 94–103, 114, 115 for `slo.ts`); every mutant
added since the branch point (131–157: the recorded-samples entrypoint and the anomaly defaults);
and every earlier one whose tests the port changed (22, 24, 33–35, 38, 43–45 use `monitors.test.ts`
or `backtest.test.ts`; 82–93 use `wiring.test.ts`). Mutant 160 (main's 133) survived main's first run;
here it was killed the first time, because the strengthened test came with the port. All 168
patterns match the source exactly once (checked by loading `MUTANTS` without running them). Not
re-run: 1–21, 23, 25–32, 36, 37, 39–42, 46–81 (their files and tests are unchanged by the port; 46–50 need
Go, which is installed but was not run).

On main (PR #3) these were 131–141: 10 of 11 killed on main's first run, 133 survived (with a plan
of day files every 20-minute window cost the same, so the first window times the group equalled
the sum; the test's plan now also grows with how late a range ends), then killed.

**Anomaly-default mutants 146–157** (D33 replaced; `VIZ_SCRATCH=<scratch> node scripts/mutants.mjs
68 69 146 … 157`, on a scratch copy): **14 of 14 killed on the first run** (68 and 69 renamed, their
patterns unchanged); the copy deleted, shared tree unchanged. The three asked for: the default flipped
back to EWMA (146), the spread defaulting to the MAD (147, 148), and an old rule changing behaviour on
upgrade (149, resolved at evaluation; 150, parameters merged at evaluation; 151–153, a save over the
stored rule). 148 was first only caught indirectly: the seasonal defaults were compared with the
constant itself, so a literal check was added before the run. All 157 patterns were checked to match
the source exactly once (reading the list without running the script). Mutants 1–67, 70–145 were not
re-run in this change; the whole suite (387) passes. One accidental full run was started (importing
`scripts/mutants.mjs` runs it); it was stopped after mutant 15 and its copy deleted: it ran on a
scratch copy, never on the shared tree.

**Recorded-samples mutants 131–145** (part 15; `VIZ_SCRATCH=<scratch> node scripts/mutants.mjs 131
… 145`, on a scratch copy): **15 of 15 killed on the first run**; the copy deleted, shared tree
unchanged. The three asked for are 131 (drop the tenant argument), 133 and 134 (acknowledge
before the RPC resolves, in the sink and in the tick) and 135/136 (retry a permanent refusal: as
far as "forever" goes here, each flush makes at most three calls, so the tests count calls). All
145 patterns were checked to match the source exactly once (a script that loads `MUTANTS`
without running them). Mutants 1–130 were not re-run in this change: none of their patterns
touches the lines it changed, and the whole suite (381) passes.

**CPU mutants 123–130** (the refusal on the model's projection and the per-alarm warm-up budget;
`VIZ_SCRATCH=… node scripts/mutants.mjs 123 … 130`, on a scratch copy): 8 of 8 killed on the first
run; shared tree unchanged. **Nine earlier patterns had gone stale unnoticed**: 11 and 74 since the
SLO change (part 10 added `|| s.slo?.ev.changed === true` and the shared `sameStep`), 24, 105, 107,
108, 110, 111 and 112 since streaming (part 13 moved the step into `IntervalTracker` and the reads
into `streamHistory`). The runs reported for those changes named only their new mutants, so these
nine were not running. Found by checking every pattern against the source; all nine rewritten to
the same property on the current code and re-run: 9 of 9 killed. Then 94–122 were re-run on the
final code: all killed (two runs were cut off when another session's cleanup deleted the shared
scratch directory; re-run in a directory of this component's own). All 130 patterns match the
source exactly once. Mutants 1–93 other than 11, 24 and 74 were not re-run in this change.

**Streaming mutants 116–122** (window boundaries and the memory refusal; `VIZ_SCRATCH=… node
scripts/mutants.mjs 116 … 122`, on a scratch copy): 7 of 7 killed on the first run; shared tree
unchanged.

**SLO, warm-up and backtest mutants 94–115** (`VIZ_SCRATCH=… node scripts/mutants.mjs 94 … 115`, on a
scratch copy): 94–114 on the first run, 20 killed and 102 survived (see its row); after the test
was strengthened, 102 killed. 115 was added with the fix it guards (a save could warm a rule over
a newer release's rows; found by reading the code, not by a test) and killed. Mutant 94 edits the
copy of `anomaly/` in the scratch directory, never `anomaly/` itself. Mutants 1–93 were not
re-run in this change; the whole suite passes (counts below).

**Production wiring mutants 82–93** (`VIZ_SCRATCH=… node scripts/mutants.mjs 11 53 82 … 93`, a
scratch copy that now also holds `control/src` and `dashboard/src`, which the tests bind):
13 of 14 killed on the first run; 92 survived (see its row); after the test was strengthened, 92
killed. Mutants 11 and 53 had stale patterns (11 since the anomaly change, 53 since this one put
the stage deadline after the refusal); both rewritten and killed. Mutants 1–10, 12–52, 54–81
were not re-run in this change; the whole suite (331) passes.

**Mutants now run on a scratch copy.** `scripts/mutants.mjs` copies the component (and
`contracts/`, `edge/src/`, `anomaly/src/`, which it imports) to `$VIZ_SCRATCH` or the system
temporary directory, applies each mutant to the copy, runs the tests there, deletes the copy, and
checks at the end that every file a mutant touches is unchanged in the shared tree (AGENTS.md:
others snapshot the tree while mutants run; two such snapshots were taken during this task's
runs, and neither held a mutant). Before this change the script edited the shared tree in place.

**Anomaly mutants 60–81** (`VIZ_SCRATCH=… node scripts/mutants.mjs 60 … 81`): 60–80 on the
code before the last two fixes (the unknown-detector refusal and the test for 65): 20 killed,
1 survived (65, the tenant filter on loading state; see its row). After the fixes: 65 killed,
81 killed. Through the new scratch-copy runner, 1, 16 and 51–59 were re-run (the compat and
golden tests they rely on changed in this task): 11 of 11 killed. Mutants 2–15, 17–50 were not
re-run in this task; 46–50 need Go.

Mutants 51–59 were run on the final code (`node scripts/mutants.mjs 51 52 53 54 55 56 57 58
59`): 9 of 9 killed. Two patterns (57, 59) did not apply on the first try because of an
escaping mistake in the script, which reported them as NOT APPLIED rather than passing; fixed
and re-run. Mutants 1–50 were not re-run after this change; the ruler's own suite (293 tests)
passes.

### Measurements

Measured here: workerd 1.20261117.1 under vitest, 4 cores, load average 14–15 from other
work, three runs; ranges are min–max of the three. 1,000 rules (950 alerting with two
labels and three templated annotations, 50 recording), 100 firing alerts, **in-process
fake evaluator** (no network, no query cost). Wall time is taken around
`runDurableObjectAlarm`; workerd's clock moves only across I/O, so these are coarse.

| Quantity | 1 × 1,000, single-call | 10 × 100, single-call | 1 × 1,000, batch | 10 × 100, batch |
|---|---|---|---|---|
| Evaluator calls per tick | 1,000 | 1,000 | **1** | **10** |
| Tick wall time, steady state, median (40 ticks) | 11–14 ms | 5–15 ms | 10 ms | 6–10 ms |
| p95 / max | 26–37 / 30–65 ms | 16–46 / 22–159 ms | 22–25 / 27–46 ms | 35–48 / 41–72 ms |
| Tick in which 100 alerts start firing | 53–94 ms, 102 rows | 73–216 ms, 120 rows | 41–58 ms, 102 rows | 93–142 ms, 120 rows |
| SQL rows per steady tick / `setAlarm` per tick | 0 (1 on 8 heartbeat ticks) / 1 | same | same | same |
| Storage | 741,376 B | 757,760 B | 741,376 B | 757,760 B |
| Save 1,000 rules | 160–327 ms | 122–222 ms | 79–89 ms | 73–121 ms |

**Reading it.** With an in-process fake the two forms cost the same ruler time: the
difference is not visible at this clock resolution under this load, and the overhead per
tick is unchanged from before (11–17 ms then). What the batch form changes is the
**number of calls**: 1,000 → 1 per group per tick. With a remote engine, the single-call
form waits 1,000 sequential round trips per tick (0.2–10 ms each: 0.2–10 s, **modelled**),
and if each call is a billed request that is 43.2 M requests a month per 1,000 rules,
about $6.5 (**modelled**, $0.15/M); the batch form is 43,200 (one group) to 432,000 (ten
groups) calls a month, $0.006–0.065. What would settle it: the engine's batch binding
deployed and the bill read from Cloudflare analytics (spike S0, `design/VERIFICATION.md` §4).

#### Anomaly rules (`npm run bench:anomaly`)

**Measured here (workerd, local)**: workerd 1.20261117.1 under the vitest pool, one worker,
4 cores shared with other sessions' builds and benchmarks: **load average 17–21** during the
run below (12–13 during an earlier run on the code before the last fixes, whose CPU figures
agree within the ranges below except where noted). CPU is the workerd process's thread time
read from `/proc/<pid>/task/*/schedstat` by the `HOST` binding (`vitest.measure.config.ts`),
so it includes the RPC into the object; wall time is `Date.now()` around each call (it moves
in workerd across the call's I/O) and is inflated by the load. 100 series per rule, the
ruler's defaults (EWMA half-life 100, k 8), the library's synthetic series (daily sine + noise,
seeded), warm state computed by the library from history so every measured evaluation scores
(CUSUM excepted, below). Ranges are min–max of 3 runs.

A. The library alone, one batch call over 100,000 points, against its Node figures
(`anomaly/README.md`, Node 22.23; median of 5; an empty call's 1.45 ms CPU taken off):

| detector | workerd, ms CPU per 1,000 points | Node, ms CPU per 1,000 points |
|---|---|---|
| threshold | 0.56 | 0.59 |
| ewma | 0.26 (0.29 in the earlier run) | 0.14 |
| robust_z (288 points) | 3.2 | 3.6 |
| seasonal, daily at 5 min, k = 4 | 10.3 | 9.8 |
| seasonal, weekly at 1 h, k = 4 | 6.3 | 5.8 |
| cusum | 0.59 | 0.61 |

B. The ruler's evaluation function (`evalAnomaly`): one point per series from in-memory state,
each changed series' state serialised as stored, limits checked; 40 evaluations:

| detector | ms CPU per evaluation (100 series) | ms CPU per 1,000 points | state per series | Node, one tick through JSON state, per 1,000 points |
|---|---|---|---|---|
| threshold | 0.89–1.00 | 8.9–10.0 | 265 B | 6.3 |
| ewma | 0.96–1.66 | 9.6–16.6 (7.2–9.2 earlier) | 335 B | 8.9 |
| robust_z (288 points) | 10.0–11.1 | 100–111 | 9.6 KB | 193 |
| seasonal, daily at 5 min | 19.7–20.9 | 197–209 | 27 KB | 523 |
| seasonal, weekly at 1 h | 12.9–13.4 | 129–134 | 15.9 KB | 285 |
| cusum | 1.26–1.85 | 12.6–18.5 | 740 B | 21 |

C. The whole alarm tick of a group with one such rule (fake evaluator answering from a table,
alert state machine, state rows written in the commit), against the counterfactual of the same
group with one alerting rule whose result is empty; 30 ticks after 3 unmeasured:

| rule | ms CPU per tick | wall per tick, median / p95 | SQL rows written per tick | state rows |
|---|---|---|---|---|
| counterfactual: alerting rule, empty result | 1.12–1.23 | 7–8 / 22–31 ms | 0 | 0 |
| threshold | 2.54–2.93 | 10–12 / 17–80 ms | 1 | 1 |
| ewma | 2.11–2.59 | 13–16 / 28–59 ms | 1 | 1 |
| robust_z (288 points) | 17.5–18.0 | 52–62 / 125–232 ms | 2 | 2 |
| seasonal, daily at 5 min | 40.2–42.2 | 134–139 / 376–464 ms | 6.4 | 6 |
| seasonal, weekly at 1 h | 22.7–24.7 | 58–84 / 94–304 ms | 4 | 4 |
| cusum | 5.0–5.7 | 18–41 / 40–89 ms | 12 | 1 |

**Reading it.** The detectors cost in workerd what they cost in Node (A), EWMA aside (about
twice, at a cost too small to matter). In the ruler the detector is not the cost: serialising
each series' state every tick is (B: EWMA 10–17 ms per 1,000 points against 0.26 for the
detector; robust z and seasonal 100–209 ms, their states being 9.6–27 KB). B is below Node's
"one tick through JSON" because the ruler keeps state in memory and only serialises it. A whole
tick of a 100-series EWMA rule costs about 1–1.5 ms CPU more than the empty counterfactual and
writes one row; daily seasonal costs about 40 ms CPU and 6 rows (2.7 MB of state rewritten each
tick), which is why seasonal rules belong on coarse rollups. CUSUM's row is not the steady
state of the others: on this sine most series alarm and then re-learn their reference (all 100
were re-learning at the end), so it also writes alert, hand-off and history rows (12 a tick).
Nothing here is measured on Cloudflare; what would settle it is the same rule deployed with
the engine binding, its duration and rows read from Cloudflare's analytics (spike S0).

#### SLO rules, warm-ups and backtests (`npm run bench:history`)

**Measured here (workerd, local)**: workerd 1.20261117.1 under the vitest pool, one worker, 4 cores
shared with other sessions' work: **load average 6.9–8.2** (1-minute) during the three runs below.
CPU is the workerd process's thread time (`HOST`, as above), so it includes the RPC into the object
and the fake engine building each tick's result in the same isolate; the warm-ups' and backtests'
history was built before the measured call. Peak memory is the workerd process's VmHWM, which also
holds the test's own copies of the matrices. Ranges are min–max over 3 runs (each tick figure the
median of 30 ticks). SLO rule: 99.9% over 30 days, the workbook's four alerts, 1-minute interval
(a 4,320-bucket and a 720-bucket ring per series); SLI `sum by (svc)`, 1,000 events a minute per
series, a trickle of errors and bursts that page.

T. One alarm tick of a group holding one rule, warm (after its warm-up and 3 unmeasured ticks):

| rule | series | ms CPU per tick | warm-up (first tick), ms CPU | SQL rows per tick | peak RSS, MB |
|---|---|---|---|---|---|
| counterfactual: alerting rule, empty result | 1 | 1.98–2.28 | – | 0 | 149–150 |
| SLO | 1 | 2.28–2.51 | 67–82; streamed: 70 | 3 | 178–180 |
| SLO | 10 | 3.60–3.71 | 209–232; streamed: 170 | 3 (up to 6 with transitions) | 213–234 |
| SLO | 100 | 9.8–11.2 (single ticks up to 147) | 883–1,000; streamed: 1,002 | 3 (up to 7) | 360–389 |

(The warm-up figures before ";" were taken with each read fetched whole; "streamed" is one further
run after part 13, under a 128 MB heap, its reads in 54 windows sized for the rule's `max_series`
100, the fake engine's CPU measured alone and taken off; load average 9.1–10.3.)

B. Backtests: see "Streaming" below (the measurements of this table's first version, with each
read fetched whole, held 0.4–0.6 GB; they are kept there as the counterfactual).

**Reading T.** A burn-rate tick costs about 0.3 ms CPU more than the empty counterfactual at one
series, 1.5 ms at 10 and 8–9 ms at 100 (about 0.09 ms a series: window sums over cached blocks,
`evaluateWindows`, the working copy of the rings), and writes **3 rows whatever the number of
series**. A warm-up is a one-off of 70–80 ms at one series and about 1 s at 100. Nothing here is
measured on Cloudflare; what would settle the production cost is the same rules deployed, CPU and
rows read from Cloudflare's analytics.

#### Streaming (`npm run bench:history`, `test/memory.bench.ts`)

**Measured here (workerd, local)**, one worker, each case in its own workerd process (a later case
would reuse heap an earlier one freed), the process's peak resident memory (VmHWM) reset before the
case through `HOST?reset`; **load average 5.3–11.3** (1-minute) across the runs. CPU is the workerd
threads' time with the fake engine's own CPU (building each window's matrix in the same isolate,
measured alone afterwards over the same windows) taken off and shown beside it. V8's old space was
limited with `MINIFLARE_WORKERD_V8_FLAGS=--max-old-space-size=<MB>`: 128 MB is a Durable Object's
memory, 64 MB half of it. Rules as in T (SLO) and part 12; a week at 1 minute (10,080 steps), ending
2099-12-31; EWMA half-life 10 with a spike per series about weekly; threshold `latency_ms > 0` for
2 m (every series fires and holds).

C. Calibration, bytes of resident memory per point held (a window's engine JSON, parsed, indexed by
step), one case per process, two runs each:

| series × steps | points | peak increase, MB | bytes per point |
|---|---|---|---|
| 100 × 2,000 | 200,000 | 94.7–108.5 | 496–569 |
| 1,000 × 500 | 500,000 | 208.9–211.1 | 438–443 |
| 10 × 20,000 | 200,000 | 121.9–125.7 | 639–659 |
| 1,000 × 70 | 70,000 | 45.8–47.6 | 686–712 |

The model takes 768, above all of them.

S. A 7-day backtest at 1 minute, streamed (the default 32 MiB budget):

| rule | series | ms CPU (fake engine) at 128 MB heap | at 64 MB heap | windows | points read | model peak / budget, MiB | peak RSS increase, MB (128 / 64 heap) | intervals |
|---|---|---|---|---|---|---|---|---|
| threshold | 100 | 920–1,011 (+52–75) | 1,007 (+50) | 31 steps × 326 queries | 1,008,000 | 31.6 / 32 | 60.8 / 59.3 | 200 |
| threshold | 1,000 | 11,050–12,400 (+670–704) | 14,624 (+950) | 31 steps × 326 queries | 10,080,000 | 31.6 / 32 | 100.9–103.6 / 76.6 | 2,000 |
| EWMA | 100 | 4,579 (+75) | 4,472 (+82) | 345 steps × 30 queries | 1,010,000 | 32.0 / 32 | 112.3 / 88.1 | 100 |
| EWMA | 1,000 | 49,646 (+780) | 55,451 (+810) | 26 steps × 389 queries | 10,100,000 | 32.0 / 32 | 121.6 / 107.3 | 1,005 |
| SLO | 100 | 8,614–8,720 (+239–252) | 9,239 (+227) | 118 + 118 steps × 129 queries | 3,009,600 | 32.0 / 32 | 109.6–113.3 / 82.6 | 316 |
| SLO | 1,000 | **refused** before any plan or fetch: state 92.7 MiB, model peak 94.1 MiB > 32 MiB | same | – | – | 94.1 / 32 | 0.4 | – |

(The 1,000-series EWMA rule needs `maxAnomalyStateBytesPerRule` raised to be saved at all, and the
1,000-series SLO rule `maxSloSeriesPerRule`; both were, so that the backtest is what is measured.
With spikes twice a week, the 1,000-series EWMA backtest stopped at the 4 MiB the intervals may
hold: 2,445 alerts with their explanations, an explicit `failed`.)

X. The counterfactual, each read fetched whole (one window, as before this change: a 4 GiB budget),
the same cases at a 128 MB heap:

| rule | series | outcome | ms CPU | peak RSS increase, MB |
|---|---|---|---|---|
| threshold | 100 | completed | 1,291 | 134.3 |
| threshold | 1,000 | **V8 fatal error: reached heap limit, JavaScript heap out of memory**; the runtime crashed and was restarted | – | – |
| EWMA | 100 | completed, 4× the CPU of the streamed run (garbage collection near the limit) | 19,289 | 164.2 |
| SLO | 100 | **V8 fatal error: ineffective mark-compacts near heap limit, out of memory**; the runtime crashed | – | – |

**Reading it.** Streamed, every case completed under a 128 MB V8 heap and under a 64 MB one, and the
1,000-series SLO backtest, whose bucket rings alone the model puts at 92.7 MiB, was refused before
anything was read. Fetched whole, the 1,000-series threshold and the 100-series SLO backtests killed
the runtime at the same 128 MB limit: on Cloudflare the object would have been reset, not refused.
Resident memory is not what the model counts (V8 keeps garbage and reserves heap while it can): the
peak RSS increase, 60–122 MB at 128 MB, falls to 59–107 MB at 64 MB with the same budget, and the
runs still complete; the check is that a run sized by the model survives a heap limit, and that the
counterfactual does not. CPU was not bounded by this change: 12 s for a week of 1,000 threshold
series and 50 s for 1,000 EWMA series, over a Durable Object's default 30 s; part 14 now refuses
both up front (below). The alerting rule's windows here were sized for 1,000 series however few
there were (31 steps, 326 queries for a week); they are now cut by the points counted (part 13), and
these runs were not repeated after that change.

#### CPU (`test/cpu.bench.ts`, `npm run bench:history`)

**Measured here (workerd, local)**, one worker, one case per process; CPU is the workerd threads'
time (`HOST`, schedstat) with the fake engine's own CPU (building the windows' matrices in the same
isolate, measured alone afterwards over the same windows) taken off. The fake engine hands over
built objects, so these runs **do not include parsing the engine's JSON**; that is measured on its
own (parse + index). **Load average 6.3–13.2** (1-minute) on 4 cores across the runs, which share
the machine with other builds: thread CPU time is less disturbed by load than wall time, not immune
(cache, frequency).

K. Calibration: a 2-day streamed backtest at the interval over 100 series (its warm-up part
included), two runs each; µs of CPU per point read:

| case | points | ms CPU | µs per point | model price without parsing | model / largest |
|---|---|---|---|---|---|
| threshold rule `latency_ms > 0` for 2 m, 1 m | 288,000 | 388–404 | 1.35–1.40 | 2.1 | 1.50 |
| anomaly ewma, half-life 10, 1 m | 290,000 | 1,427–1,620 | 4.92–5.59 | 8.5 | 1.52 |
| anomaly threshold, 1 m | 288,000 | 1,218–1,219 | 4.23 | 6.5 | 1.54 |
| anomaly cusum, h 10, 1 m (unpatterned noise) | 294,000 | 1,782–1,873 | 6.06–6.37 | 9.6 | 1.51 |
| anomaly robust_z, 288-point window (11,768 state bytes), 1 m | 316,800 | 15,396–15,504 | 48.60–48.94 | 77.1 | 1.58 |
| anomaly robust_z, 72-point window (3,992 state bytes), 1 m | 295,200 | 4,608–4,882 | 15.61–16.54 | 28.1 | 1.70 |
| anomaly seasonal, daily (30,340 state bytes), 5 m | 201,600 | 12,812–13,169 | 63.55–65.32 | 99.9 | 1.53 |
| anomaly seasonal, 6-hourly (9,300 state bytes), 5 m | 96,400 | 2,645–2,707 | 27.44–28.08 | 43.1 | 1.53 |
| SLO, 1 m (3 days of warm-up part, 30 days coarse, 2 days evaluated) | 1,569,600 | 3,188–3,199 | 2.03–2.04 | 3.24 (mixed) | 1.59 |
| parse + index: 100 series × 2,000 steps of engine JSON | 200,000 | 170–192 | 0.85–0.96 | 1.5 | 1.56 |

The SLO prices come from three measurements: a point added to buckets costs 0.88–0.99 µs (the
100-series warm-up of T: 883–1,002 ms for 1,008,000 points), a point evaluated 3.8–4.1 µs (the
2-day run above and the 7-day run below, less their warm-up part); 1.5 and 6.2 are 1.5 times the
larger ends. A first model with one SLO price (3.1, from the 2-day run alone) was 1.03 times the
7-day measurement: the evaluated part costs more than the warm-up part, and the 2-day run had more
warm-up in it. That is why the SLO is priced in two parts.

Against whole runs: the 7-day backtests of part 13 (S) run again, with the model's account printed
beside the measurement (the budget raised so that they run). Load 8.9–10.4:

| rule | series | ms CPU measured (no parsing) | modelled without parsing | modelled / measured | modelled with parsing | at the default 20 s |
|---|---|---|---|---|---|---|
| threshold | 100 | 1,004 | 2,285 | 2.28 | 3,797 | runs |
| EWMA | 100 | 4,547 | 8,605 | 1.89 | 10,120 | runs |
| SLO | 100 | 8,663–9,096 | 14,060 | 1.55–1.62 | 18,574 | runs |
| threshold | 1,000 | 12,689 | 21,336 | 1.68 | 36,456 | refused |
| EWMA | 1,000 | 46,943 | 86,050 | 1.83 | 101,200 | refused (measured: would be cut off at 30 s) |

Every measurement is below the model, by 1.55–2.28 times; the price of parsing (1.5 µs a point) is
not in these measurements and is added in the last two columns. Warm-ups at the default 5 s: an SLO
rule over 100 series is modelled at about 3 s (measured 0.9–1.0 s, plus parsing) and warms; a daily
seasonal rule at 5 minutes over 100 series is modelled at about 14 s and starts cold unless the
budget is raised (measured per point above: about 9 s here). **To settle on Cloudflare**: the same
backtests through a deployed ruler against viz-query, each invocation's `cpuTime` from the Workers
analytics API beside the answer's `cost.cpu`; if Cloudflare's CPUs are slower than this machine by
more than the margin, the prices go up.

### Cost model

**Modelled**, not measured on Cloudflare; unchanged in method from the previous version.
1,000 rules in one `Ruler` object, 60 s interval, 30 days = 43,200 ticks; prices from
research/10 §1.

| Item | Basis | Low | High |
|---|---|---|---|
| Alarm invocations | 43,200 requests | $0.006 | $0.006 |
| `setAlarm` | 43,200 rows (measured: 1 per tick) | $0.043 | $0.043 |
| Heartbeat | 8,640 rows (measured) | $0.009 | $0.009 |
| Duration, ruler overhead | 5–50 ms per tick (measured here), 128 MB | $0.0003 | $0.003 |
| Duration, waiting for the evaluator | batch: 1–10 calls of 5–200 ms each, in sequence (assumed): 27–10,800 GB-s | $0.0003 | $0.135 |
| Evaluator calls, if billed as requests | 43,200 (one group) – 432,000 (ten groups) | $0.006 | $0.065 |
| Alert incidents | 0–10,000 a month × 21 billed rows (measured before) | $0 | $0.21 |
| Sweeper, this shard's share | 2,880 `ensureArmed` calls (cron every 15 min) | $0.0004 | $0.0004 |
| **Total, ruler and notifier objects** | | **≈ $0.07** | **≈ $0.47** |

Platform-wide, not per 1,000 rules: the sweeper's 16 index requests per run, 46,080 a month,
about $0.007. The single-call form, for comparison, was $0.07–$1.0 before counting
evaluator calls as requests and about $6.5 more if they are (previous version of this file).

**SLO rules, per rule, modelled** from the measurements above (rows at $1 per million): a
1-minute SLO rule writes 3 rows a tick, 129,600 a month, about $0.13, whatever its series; it adds
0.3–9 ms CPU a tick (1–100 series); its warm-up is one read of the longest window and the
compliance window, read in memory-sized windows (70 ms–1 s CPU here). To settle: the same rules on
Cloudflare, rows and duration from the analytics API.

**Anomaly rules, per rule, modelled** from the measurements above (rows at $1 per million):
a 1-minute EWMA rule of 100 series writes one row a tick, 43,200 a month, about $0.04, and adds
about 1–1.5 ms CPU (a few ms of wall time) to its group's tick; a daily seasonal rule at a
5-minute interval writes 6–7 rows a tick, about 56,000 a month, $0.06, and adds about 40 ms CPU
a tick. Its stored state (2.7 MB for 100 series) is the larger cost driver for memory, not money.
To settle: the same rules on Cloudflare, rows and duration from the analytics API.

Excludes everything the engine itself costs (query CPU, shard and R2 reads), which D7 puts
at cents for tail-class rules and dollars for the rest.

## Deviations from Prometheus

- **A failing rule keeps its alerts indefinitely**; Prometheus stops re-sending and
  Alertmanager expires them. Here alerts resolve only by a successful evaluation.
- **Over the limit, state is kept** (Prometheus clears the rule's alerts).
- **Explicit transitions, no re-send**: "firing" and "resolved" once each through an outbox;
  only the dead-man's switch uses refresh-with-expiry.
- **Annotations are frozen at the firing transition** for notifications.
- **Restoring `for`** is exact (`activeAt` is stored); no outage tolerance or grace period.
- **Fingerprints and group offsets** use a 64-bit hash of their own, not xxhash.
- **Templates** are a subset; anything else is refused at save.
- **Recorded samples** go to the sink before a rule whose text names them, else at the end
  of the group; no staleness markers; a sink failing three times, or refusing once for good
  (`unauthorized`, `invalid`, `series_limit`, part 15), loses the batch (counted).
- **Same-tick dependencies** are found by text, not by parsing (part 1).
- **No-data policies** `keep` and `alerting` are viz's; `ok` is Prometheus.
- **`/api/v1/rules`**: `match[]` refused; `file` is `shard-<n>`; `evaluationTime` of a rule
  is the engine's reported time for its request (or the adapter's measurement), 0 if unknown.
  Errors `unauthorized` / `forbidden` are viz's additions.
- **Rule identity** across saves is the hash of name, expression and labels.
- **Minimum interval** 10 s; missed ticks are skipped and counted, as Prometheus does.

## Deviations from Alertmanager

- **Flush ticks are a fixed grid** (`creation + group_wait + k·group_interval`).
- **Repeat** fires when `repeat_interval` *or more* has passed, counted from the tick in which the
  last notification was accepted.
- **The notification log lives in the group** and goes when the group empties.
- **Acknowledgement** is viz's: it suppresses repeats of that alert until it resolves.
  Alertmanager has none (it is usually done in the paging tool).
- **Silences from an alert** match every label of that alert exactly and can be undone
  (deleted) for 60 s; other silences can be created and expired, not edited.
- **Delivery:** `Idempotency-Key`, `X-Viz-Signature`, seeded backoff; besides Alertmanager's body, a
  plain JSON form (`format: json`, `viz.notification/v1`) with each alert's value; the receiver
  `viz:default` is the destination set in the control plane.
- **One alert for several rules** (part 19): Alertmanager ends it with the first end, and is put right by the next time
  Prometheus sends the other.
- **viz's own `DeadMansSwitch`** goes only through a route that matches it by name (part 19).
- **The place of a route in its list** is not in the `groupKey`, and a route that is moved keeps its groups.
- **A receiver that fails** (part 19) is tried again after seconds, then minutes, whatever it answered but
  a redirect;
  Alertmanager waits for the next `group_interval` after a 4xx. While a destination is away, alerts that
  come and go are not told to it at all. Alertmanager names their end if something else of the group
  fires then. An end that a destination is owed is kept for a day; Alertmanager keeps it in memory until
  it is told. A try that was not answered may have arrived, so viz says the end of what it said;
  Alertmanager says nothing about an alert that no receiver confirmed.
- **Regular expressions** have at most 1,024 characters, and `.` takes a newline (part on D142 above).
- **Payloads:** `generatorURL` empty; at most 500 alerts and 1 MB per webhook body; very long labels and
  annotations are shortened and named in `viz_truncated` (part 20). Alertmanager sends them whole.
- **Addresses:** https and a public host name only, and redirects are not followed (part 17).
  Alertmanager takes any address and follows redirects (`follow_redirects`, true by default).

## Needed changes

Outside `ruler/`; not made here.

1. **`query/src/index.ts`: an RPC entrypoint for the ruler** (query/ was under another
   engineer's mutation checks, so not edited). Exactly:
   ```ts
   import { WorkerEntrypoint } from 'cloudflare:workers'
   import { TENANT_ID } from '../../contracts/ledger'
   /** contracts/rules.ts (proposal) BatchEvaluator / RangeEvaluator / Validator, for viz-ruler. The tenant is the caller's binding context. */
   export class QueryService extends WorkerEntrypoint<Env> {
     async evaluate(tenant: string, requests: { id: string; promql: string; timeMs: number }[]): Promise<EvalResult[]>
     async range(tenant: string, promql: string, startMs: number, endMs: number, stepMs: number): Promise<PromMatrix>
     async check(tenant: string, promql: string): Promise<{ ok: boolean; errors: { message: string; offset?: number; fix?: string }[]; selectors: { text: string; rangeMs: number; offsetMs: number }[] }>
   }
   ```
   Each method refuses a tenant not matching `TENANT_ID`, builds the `Context` the HTTP
   handlers build (`tenantLimits(env, tenant)`, `newCost()`, a deadline, a query id), and for
   `evaluate` plans **all** requests together: `engine.plan` per expression, one `gather` over the
   merged ranges (one ledger version, one fetch, one tail read), then `queryInstantJson` per
   expression over the same `ScanInput`, each failure in its own result (that is DESIGN §7's
   "a single plan with shared scans"). `check` returns `engine.selectors`. Then the ruler binds
   `{ "binding": "EVALUATOR", "service": "viz-query", "entrypoint": "QueryService" }`, which
   `batchEvaluator()` already prefers. Then the service key is used only by the recorded
   samples' Remote Write fallback (part 15), and not at all once that fallback goes (6).
2. ~~**edge: an RPC entrypoint for recorded samples**~~ Done: viz-ingest exports
   `RecordedSamples` (D45), and the ruler writes through it (part 15, D52).
3. **mcp/: a `backtest_monitor` tool** (not made: mcp/ is not this component's). `MonitorsClient`
   (`mcp/src/clients.ts`) gains `backtest(id, { fromMs, toMs, step? })` →
   `POST /api/v1/monitors/{id}/backtest` and `backtestDraft(monitor, { fromMs, toMs, step })` →
   `POST /api/v1/monitors/backtest`; the tool (`mcp/src/tools/misc.ts`, scope `monitors:read`,
   beside `list_monitors` / `get_monitor`) takes `id` (or a draft monitor), `from`, `to` and an
   optional `step`, and answers each interval as one line (state, start, end, the `anomaly` or `slo`
   sentence), the summary, and `cost` against `budget`. A 422 `over_budget` becomes a tool error
   `over-budget` quoting the plan's samples and bytes and the budget, with the fix "shorten the
   range"; nothing is fetched. A warm-up's status needs no tool: `get_monitor` already returns the
   monitor view, which carries `anomaly.status.warmup` / `slo.status.warmup` once its subset type
   (`MonitorView` in `clients.ts`) lists them.
4. **query/: the plan of a range read could estimate the shards' tail** (`/api/v1/plan` reads the
   ledger only, so warm-up and backtest budgets miss up to the hot window's samples per series),
   and could take several queries at once (an SLO's two reads are two plan requests now). If it
   reported the series a read returns at each step exactly, the ruler would not need its count
   query (part 13), which costs the read's scan once more; its `seriesEstimate` is an estimate
   ("used to decide a split, never to refuse") and misses series only in the tail.
5. **deploy/: `limits.cpu_ms` for viz-ruler** only if an operator raises `maxBacktestCpuMs` or
   `maxWarmupCpuMs` past what 30 s covers (part 14). At the defaults nothing is needed.
6. **Retiring the Remote Write fallback** (part 15, D52; contracts/COMPATIBILITY.md §4, the
   contract step). Once every viz-ingest release that may run (the rollback floor and later)
   exports `RecordedSamples`: a ruler release drops the fallback (`recorded.ts`) and the `INGEST`
   binding (`wrangler.jsonc`, `wrangler.test.jsonc`), and `/healthz` requires `SINK`. Then, with
   (1), the ruler's service key is not needed at all; until (1), `contracts/control.ts` could
   issue `service:viz-ruler/<shard>` with `read` only (its scopes are fixed there, so that is
   control's change). A deploy-side check that the rollback floor's viz-ingest exports the
   entrypoint (deploy/, `release.mjs`) would make the step checkable instead of remembered.
7. **A trial on Cloudflare** (deploy/, a stage): deploy the previous viz-ingest (without
   `RecordedSamples`), upload and promote this ruler, run a recording rule: whether the upload is
   accepted, what the call returns, and that the fallback writes; then promote the current
   ingest and see the fallback stop. Not run (this change does not deploy).
8. **`edge/src/recorded.ts`: every failure the entrypoint can see answered with a refusal word**
   (review of D52, m-8, `design/reviews/d44-d52-d53-d60.md`; edge/ is not carried by pull request
   #6, so not made here). Today `writeRecorded` calls `refuseEarly` outside any `try`: when a shard
   of the isolate is marked hot and the tenant's `pool:<tenant>` cannot be read (or is of a newer
   version, or KV fails), the rejection is the bare `shard pool map is invalid`, and the ruler
   (`src/recorded.ts`) takes an entrypoint that exists and decided for one "not answering by its
   contract" and sends the same batches by Remote Write, a second write to an ingest that is
   already struggling (D52 alternative (b)). The change, exactly:
   ```ts
   // edge/src/recorded.ts, writeRecorded: replace
   const early = await refuseEarly(env, t, now)
   // with
   let early: Awaited<ReturnType<typeof refuseEarly>>
   try {
     early = await refuseEarly(env, t, now)
   } catch (e) {
     // The pool map (KV) cannot be read or is not one this release reads: the contract's `unavailable`.
     return refuse('unavailable', e instanceof Error ? e.message : String(e))
   }

   // and RecordedSamples.write: replace its body with
   const props = (this.ctx as { props?: Partial<RecordedSamplesProps> }).props
   try {
     await writeRecorded(this.env, props?.caller, tenant, batches)
   } catch (e) {
     // Every failure this code can see leaves with a refusal word (contracts/ingest.ts): only a
     // missing entrypoint or a platform failure (CPU, memory, a lost connection) has none.
     if (e instanceof RecordedSamplesError) throw e
     throw new RecordedSamplesError('unavailable', e instanceof Error ? e.message : String(e))
   }
   ```
   Test, in `edge/test/recorded.test.ts`: the review's case (`edge/test/review-d52.test.ts` in the
   reviewer's scratch copy: a shard of the isolate marked hot through a test-only export of
   `route.ts`'s `hot` map, and no readable `pool:<tenant>`) through the `RULER_SINK` self-binding
   must reject with a message starting `unavailable: `, and a pool map of a newer version the same;
   mutant: drop the `try` around `refuseEarly`, and the test must fail. The ruler needs no change:
   `src/recorded.ts` already treats `unavailable` as a refusal (retry, no fallback). Considered and
   left as it is: falling back at most once per tick (the review's second suggestion); with the
   change above only a missing entrypoint or a platform failure falls back, and the three attempts
   of a tick are already bounded by the group's timeout.

## Contract issues

0. **Done in `contracts/`, before this component (AGENTS.md, contracts first):**
   `contracts/control.ts` (new: `notificationTarget`, `serviceKey`, `SERVICE_KEYS`) and
   `contracts/rules.ts` version 3 (`WebhookConfig.format`, `JsonNotification`,
   `CONTROL_RECEIVER`), copied to `contracts-proposal/rules.ts` (identical apart from import
   paths, checked with `diff`).
   For the anomaly defaults of D33 (2026-11-19): `contracts/rules.ts` doc text only (the
   anomaly section's preamble, `AnomalySpecInput.detector` and `.params`: the new defaults, that
   rules stored before keep theirs, and what a save over a stored rule keeps), with no version
   change because the stored form did not change; copied to `contracts-proposal/rules.ts` the same
   way. The guide's evidence lines (`EvidenceKind`, `EvidenceLine`, `DetectorGuide.evidence.lines`
   and the value `confirmed` of `evidence.kind`) are additive, in the proposal
   (`contracts-proposal/rules.v2.ts`), like the rest of `DetectorGuide`.

Recorded here because this component may not edit `contracts/`. The proposal is
`contracts-proposal/rules.v2.ts`: it re-exports the adopted contract and marks each
declaration ADDED, CHANGED or EXTENDED, so the diff to apply is that file.

1. **`BatchEvaluator`** (ADDED): `evaluate(requests[{id, promql, timeMs}], {signal}) →
   [{id, ok, result | error, durationMs?}]`; one failing request does not fail the call; a
   missing result is a failure; a rejected promise fails every request. `Evaluator` stays as
   the adapter's input. Production binding expected as
   `EVALUATOR.evaluate(tenant, requests)`.
2. **`RangeEvaluator`** and **`Validator`** (ADDED) for backtests and save-time checks;
   `ValidatedSelector` mirrors `Engine.selectors()` in milliseconds.
3. **No-data policy and monitor metadata** on alerting rules (EXTENDED; neither is part of
   the rule key), `NO_DATA_LABEL`, `RECEIVER_LABEL`, `RulerConfig.timelineLimit`.
4. **Ruler RPC** (EXTENDED): `snapshot`, `timeline`, `backtest`, `saveRule`, `removeRule`,
   `exportGroup` / `importGroup` / `releaseGroup`, `dropTimelines`.
5. **Notifier RPC** (EXTENDED): `acknowledge`, `unacknowledge`, `silenceAlerts`,
   `undoSilence`, `describe`, `notificationLog`, `getConfig` (redacted), `dropLogs`;
   `expireSilence` gains `by` and `dryRun`; `NotifierAlert` gains `acknowledged` and
   `silencedUntil`.
6. **`WebhookConfig.secret`** (EXTENDED, write-only) and `SIGNATURE_HEADER`.
7. **`AlertUpdate.generator.monitor`** (CHANGED) so the notifier keys its log by monitor.
8. **`RulerIndexRpc`** and `INDEX_PARTITIONS` (ADDED).
9. **HTTP types** `MonitorInput`, `MonitorView`, `MonitorAlertView`, `TimelineEntry`,
   `BacktestResult` (ADDED); `openapi.json` is their wire form.
10. **edge's `authenticate` takes `scope: 'write' | 'read'`.** The ruler passes its
    `monitors:*` scopes through a cast; the function only checks membership, so it works,
    but the signature should take `string` (edge's change, not made here).
11. **The adopted `contracts/rules.ts` imports `'../../contracts/engine'`**, which is the
    path from `ruler/contracts-proposal/`, not from `contracts/` (should be `./engine`).
12. Still open from before: read-your-writes for recording rules is not expressible
    (`Sink` → engine); `Sink` has no staleness marker; `hotWindowMs` is a copy of the
    shard's `sealAgeMs`; LogQL / TraceQL results have no shape in `contracts/engine.ts`;
    who authenticates the ruler to the engine is not written anywhere.
14. **Anomaly rules are contract version 2 of `contracts/rules.ts`** ("anomaly rules"; the
    proposal copy here is identical apart from import paths). Additive: `RuleGroup.anomalyRules`,
    `AnomalyRuleInput` / `AnomalyRule` / `AnomalySpec` / `AnomalyHistory` / `AnomalyDetail` /
    `AnomalyRuleStatus`, `ANOMALY_DETECTORS`, the two annotation names, three optional
    `RulerLimits`, and the enum value `'anomaly'` in `RuleStatus.kind` and `SavedRule.kind`
    (callers fail closed on a kind they do not know). This change added `state_unreadable`,
    `maxAnomalyStateBytesPerObject`, `given` and the default rules for `detector`, `severity`
    and `max_series` to it. The first part of the contract change went into the
    work-in-progress commit 30f3ab9 together with component code, not in a commit of its own as
    AGENTS.md asks; whoever commits this should split the contract hunk out first. The
    monitors API's own additions (`MonitorInput.anomaly`, `MonitorAnomalyView`, `DetectorGuide`,
    `MonitorState` `warming`, `GroupBundle.anomalyState`) are in `rules.v2.ts`.
15. **`RuleCost` has one class**; an anomaly rule's is the larger of its expression's and its
    detector's tick class, and the cold-start class is only in `AnomalyHistory` (shown at save).
16. **SLO rules and warm-ups are contract version 4 of `contracts/rules.ts`**, changed before any
    component code (AGENTS.md, contracts first): `RuleGroupInput.rules` may hold an `SloRuleInput`;
    `RuleGroup.sloRules`; `SloRule` / `SloSpec` / `SloSli` / `SloBurnAlert` / `SloHistory` /
    `SloDetail` / `SloRuleStatus`; `SLO_PART_LABEL`, `SLO_ANNOTATION`, `SLO_DETAIL_ANNOTATION`;
    `WarmupStatus` on `AnomalyRuleStatus` and `SloRuleStatus`; the enum value `'slo'` in
    `RuleStatus.kind` and `SavedRule.kind` (callers fail closed on a kind they do not know);
    `SavedRule.slo`; five optional `RulerLimits` (`maxSloSeriesPerRule`, `maxWarmup*`,
    `maxBacktest*`). `contracts-proposal/rules.ts` is the copy (identical apart from import paths,
    checked with `diff`). Whoever commits should put the `contracts/rules.ts` hunk in its own commit,
    first. The ruler's own additions are in `rules.v2.ts`, marked "with contract version 4":
    `HistoryPlan` / `HistoryPlanner`, `SloRuleInputV2` / `SloRuleV2`, `RuleSnapshot.slo`,
    `GroupBundle.sloState` / `.warmup`, `BacktestInterval.annotations`, `BacktestResult.kind` /
    `.warmup` / `.cost`, the `over_budget` answer, `MonitorInput.slo`, `MonitorSloView`.
17. **`EVALUATOR.plan(tenant, promql, start, end, step)`** is what the ruler would call on an RPC
    engine binding (`RulerEnv`); viz-query's HTTP `/api/v1/plan` stands in for it.
18. **The memory and CPU budgets of parts 13 and 14 are proposed, not in `contracts/rules.ts`**:
    `RulerLimitsV2` (`rules.v2.ts`) adds `maxWarmupMemoryBytes`, `maxBacktestMemoryBytes`,
    `maxWarmupCpuMs` and `maxBacktestCpuMs`, which `configure` accepts; they belong in `RulerLimits`
    in a later contract version (additive; version 5 is `exceeded`, item 20), not made here because
    these changes were confined to `ruler/`. A memory or CPU refusal of a warm-up is named in its
    status's `exceeded` (item 20) with the model's numbers in `message`; a warm-up waiting for the
    next alarm is `pending` with `attempts` unchanged, said in `message`. The stored format
    `store.warmup` v1 takes `exceeded` as an optional field (a release before it ignores it and
    may drop it on rewrite, harmlessly). A backtest's answer carries `cost.memory`, `cost.cpu`,
    `over_budget.memory`, `over_budget.cpu` and `over_budget.exceeded` (`rules.v2.ts`, `openapi.json`).
19. **Recorded samples (part 15):** `contracts/ingest.ts` is used as adopted, unchanged. Two gaps
    the ruler works around: `RulerHealth.counters` has no field for writes that fell back to
    Remote Write (the Worker logs a line instead; a counter would be an additive field, like
    the budgets of item 18); and `Sink.write` reports one outcome for a whole flush,
    so after a `too_large` split every rule of the flush shows the error, even those whose
    batches were written (a per-batch result would need a new method, not a changed one).
20. **`over_budget` names its budget: contract version 5 of `contracts/rules.ts`**, changed first,
    additively: the type `HistoryBudget` (`scan_samples`, `bytes`, `queries`, `memory`, `cpu`) and
    the optional `WarmupStatus.exceeded`; `contracts-proposal/rules.ts` is its copy again (imports
    apart, checked with `diff`). The backtest's `over_budget` answer is the ruler's own
    (`rules.v2.ts`, `BacktestResponse`, marked "contract version 5") and `openapi.json`
    (`OverBudget.exceeded`, required: this release always sends it; `Warmup.exceeded`). A caller that
    does not know a value must treat it as a budget it cannot name. viz-mcp's `backtest_monitor`
    reads the field first and keeps its numbers-then-wording reading for a ruler older than it
    (`mcp/src/tools/backtest.ts`; the field is passed through by `mcp/src/clients.ts`).
21. **SLO buckets are counted: contract version 6 of `contracts/rules.ts`** (part 21, D117a), changed first,
    additively: the text of `SloSliInput` and `SloRule.expr` (what `$window` stands for and what is evaluated), and the
    status `no_data` of `SloEvalStatus`. A reader that does not know it must treat it as it treats
    `unknown`: the app and viz-mcp show an SLO's `status` and `message` as text. `rules.v2.ts` gains `EvalRequest.range` (an
    evaluator from before it answers the instant, and the ruler then has the tick's own bucket) and `GroupBundle.sloCounted`.
13. **Design text to update** (not done: outside `ruler/`): DESIGN §7 should say
    "one batch per group per tick, split only before a rule reading a series recorded
    earlier in the same tick", name the `RulerIndex` registry as the sweeper's source,
    and record acknowledge, silence-with-undo, no-data policies and signed webhooks;
    DECISIONS should get entries for "registry objects for the sweeper (vs. Notifier or a
    single global object)" and "jump-hash placement of whole groups (vs. a stored map)".

## Risks

- **Two routes with the same matchers that change places and whose receivers are renamed in the same save** seem to be taken
  for each other (`carried`), and then both addresses hear again what fires (D112, seen in the third review's random histories).
  Nothing is lost. Saving the two changes one after the other avoids it.
- **In the hours after the upgrade to D112's points 7 and 8, an address that answers with a redirect can get the end of an alert many
  times** (N2-7 of the third review). While the groups that were one before share a `groupKey`, a waiting end is decided again under
  a new key whenever its `status` is not true any more, also one that waits for `repeat_interval` after a 3xx: 206 times in 30 hours
  with a neighbour that came and went every 14 minutes, at most once for each `group_interval`, and for a day at most.
- **The anomaly default (D33, 2026-11-19) rests on two public benchmarks**, and the chosen
  window's SMD score is post hoc (only the 4,000-point window was pre-registered). A default rule
  watches at most 18 series (55 once ring blocks are written) and warms at most about 9 within the
  warm-up CPU budget (modelled, the model extrapolated from 288 points); beyond that it warms live
  for up to a day at 1-minute intervals. Rules saved again keep EWMA indefinitely, with a warning at each save, while EWMA fell
  below a static threshold on SMD.

- **Version 2 of `store.anomaly-state` is read but not written by this release** (part 8, D60): its
  reader is exercised against rows this code writes with the gate on (and the whole suite with
  `TEST_ANOMALY_STATE_WRITE=2`), not against a deployed next release. When the gate is turned on,
  nothing in the release tooling refuses a rollback below this release (format versions are not in
  the release record, D46): rules rewritten as version 2 would be `state_unreadable` there until
  rolled forward (stuck, not lost). Version 2 still rewrites the head (every series' labels and last
  outcome) and the current block at every tick: 13 KB a tick at 18 series and 70 KB at 100 measured
  here, several hundred KB for a rule of 1,000 series.

- **Serial evaluation through HTTP** (part 9, until "Needed changes" 1): a group's tick takes
  the sum of its queries' latencies. At 0.1–0.3 s a query (modelled from the deploy trial's
  query latency, not measured for the ruler), a 1,000-rule group would need minutes and exceed
  `groupTimeoutMs` (120 s): rules after the budget report `err` and keep their state. Groups of
  tens of rules are what this wiring is for.
- **A stored bearer key per rule shard** (`meta` `service_key`), with `read` and `write` on the
  tenant's data. It never leaves the object but in `Authorization` headers to viz-query, and to
  viz-ingest only when a recorded-samples write falls back to Remote Write (part 15); a person
  can disable it in the control plane, which stops evaluation (and that fallback).
- **The fallback is taken on any rejection without a refusal word** (part 15, D52), not only on
  a missing entrypoint: a platform failure of the call (an isolate reset, a dropped connection, a
  message over the RPC size limit) also sends the flush by Remote Write with the key. Correct
  (re-sending is harmless), but the key writes then too; the log line says when. Whether
  Cloudflare even accepts a ruler version whose `SINK` names an entrypoint the serving viz-ingest
  lacks is not measured: if it refuses the upload, the release stops in phase 1 before anything
  is promoted, and the entrypoint must ship a release ahead of its caller (it already did, D45).
- **The overload wait holds the group's tick** (at most 5 s a retry, two retries, within the
  group's budget); the other groups of the object run meanwhile. Refused calls show in
  viz-ingest's tail as exceptions (Trial 3, `deploy/README.md`), so refusals inflate ingest's
  error count.
- **KV propagation of a new key**: right after a key is issued (first use, or a rotation), the
  query service in another location may refuse it for up to a minute or more; rules report
  `unauthorized` for those ticks and keep their state.
- **control's destination is read at most once a minute** while the notifier has work: a changed URL
  or secret applies from the next refresh on, to waiting notifications too (part 17). Until then the
  old address is still used, with its own secret.
- **The row of a notification group is bounded by the number of its alerts and destinations, not in
  bytes** (part 20). The largest one measured here fits the bound of 2 MB.
- **New alerts are decided when the pass that is out has ended** (part 19), and a pass waits
  up to `timeout` for a receiver that does not answer. Measured here with the default `timeout`: 10 s in
  the median, 25 s at most. The second review measured 10 and 27 s with sixteen such receivers, and 58 and
  90 s with a `timeout` of 30 s.
- **A receiver that answers with a redirect and has not taken the message** (a maintenance or sign-in page
  in front of it) hears it again after `repeat_interval`, when its group has something new to say, or when
  the settings change; with a `repeat_interval` of days that is days. One that has taken
  it hears it as often. The monitor's history and `lastFailure` say so.
- **A receiver that was renamed under the release before, while an alert fired,** hears that alert once
  more at the first save after the upgrade: that release kept the old name in its groups.

- **Anomaly rules during a rollback** to a release without them are not evaluated at all (that
  release reads `RuleGroup.rules` only): no alerts, no error, until the newer release is back.
  Their state rows wait untouched. A threshold monitor edited during the rollback into a group
  holding anomaly rules would drop them on save; default groups keep the two kinds apart, an
  explicit `group` does not.
- **SLO state is written every tick**: three rows per SLO rule (head and two blocks), 129,600 a
  month for a 1-minute rule, about $0.13 at $1 per million rows (modelled from the measured row
  count). One row would do (the current blocks inside the head, completed blocks written once):
  not done.
- **The SLI must read one bucket.** `$window` is required, but nothing checks that the expression
  around it is a counter's increase or rate; a gauge in the SLI gives buckets that mean nothing.
- **What counting cannot see** (part 21). Events between two samples five minutes or more apart (three
  buckets, where that is longer) are in no bucket. So of samples that come every five minutes, a little early or late, about four events in ten are lost
  in a group of one minute, and a page comes and goes; an interval of two minutes or more looks back three
  intervals and counts them all. Samples that always arrive more than about two minutes after their time are never
  found: later ones are looked for only once something has changed in what a tick reads, as after a collector's
  pause. The rule is then `no_data`, and its message says how soon samples have to arrive. Two samples in one cell of 15 s can hide a restart
  between them: what was counted since the first is lost. All events between two samples are put in the bucket
  of the later one: with a sample every two minutes, a one-minute bucket holds two minutes' events and the next none.
- **Coverage gates alerting.** With `min_coverage` 0.9, an SLI that returns no series for quiet
  periods (a counter that is not sent at all) leaves its windows uncovered, and the rule does not alert until 90%
  of a window has data again; a rule that could not be warmed (over budget) cannot ticket for
  most of three days. It says so (`warming`, or `no_data`).
- **A warm-up holds its group's tick** (and, through the one-call gate, every engine call of the
  object) while it reads; a rule whose history is large but within the budget delays the first
  evaluation of the group's other rules by the read's duration (not measured on Cloudflare).
- **Backtests run in the request.** Memory and CPU are bounded by models (parts 13 and 14), both
  calibrated on local workerd (resident memory; thread CPU time under a load average around 9 on 4
  cores), not on Cloudflare's accounting. If Cloudflare's CPUs are more than about 1.5 times slower
  per point than this machine, a run the model allows could still reach the 30 s limit; the
  settling experiment is in "CPU" below. The CPU check comes after the series counts are read, so
  an over-budget long read still costs its count. A read not counted is priced at the rule's bound,
  so a short read of a rule with a generous `max_series` can be refused although its few series
  would fit (the message says so; a tighter `max_series` is the remedy).
- **CPU refusals refuse useful work.** A 7-day backtest over 1,000 series at 1 minute, and the
  warm-up of a daily seasonal rule over 100 series at 5 minutes, are refused at the default budgets
  (part 14); an operator can raise `maxBacktestCpuMs` / `maxWarmupCpuMs`, and must then raise the
  class's `limits.cpu_ms` too (deploy configuration, outside `ruler/`). A warm-up that waits for
  the next alarm can wait again if every alarm's budget goes to other new rules first: bounded by the
  number of new rules (each alarm warms at least one that fits), not by time.
- **The model's allowances are not measured**: 5 ms a run and 0.5 ms a window (engine request set-up
  and bookkeeping). A run of 1,000 windows is 0.5 s of allowance.
- **A long read is counted first** (part 13): `count(<expr>)` scans what the read scans, so a
  counted read costs its scan about twice, plus what its windows re-read (their look-back and
  boundary files: planned, not estimated). A read of many series is still many windows, each a
  query through the one-call gate (D39), and past 32 windows the plan is a bound that can be up to
  the group size times what one window costs too high (refusing a run that would fit). The count
  and the windows are read at different moments: late data in between is allowed up to 10% and a
  series a step, past that the run stops (`failed`).
- **Anomaly state is written every tick**: at least one row per anomaly rule per tick (43,200 a
  month for a 1-minute rule, about $0.04 at $1 per million rows, modelled), more for large
  states as version 1, which this release writes (6 rows a tick for 100 daily seasonal series, 10 for
  100 robust z series at 1,500 points); two as version 2 (the head and the current block), once the
  gate is on. A rule whose state changes every tick
  cannot be cheaper without giving up "rebuilt from SQLite alone".
- **The per-object state budget is an estimate** (`estimateStateBytes`, from sizes measured in
  `anomaly/`), not a measurement of the heap; labels much longer than the 1,200-byte envelope it
  assumes are caught only by the run-time per-series limit.
- **The detector guide's numbers are copies** of `anomaly/README.md`'s held-out table; a re-run
  of the benchmark must update both. They are NAB numbers, not viz's.
- **EWMA widens its band after clipped anomalies**: a slow climb stops being flagged after a few
  points (`anomaly.test.ts` shows it); with `keep_firing_for` 0 the alert then resolves while the
  value is still high. The monitors API defaults to `keepFiringFor: 10m` for that reason.

- **A refusal is an outage** for the refused tenant's rules and notifications until the newer
  release serves the objects again; transitions wait in the ruler's outbox, nothing is lost.
  A refusing ruler does not evaluate, so alerts are late for that long.

- **All performance numbers are against an in-process fake.** The batch form's benefit is
  the call count; its real latency depends on how the engine plans a batch.
- **Text-based dependency splitting** can leave a regex-named dependency one interval late.
- **Shard moves are driven by API writes.** Two concurrent writes compute the same
  placement, and moves are idempotent, but they are not serialized; a crash mid-move is
  repaired only by the next write. Reads tolerate a group on two shards (assigned shard
  wins).
- **Every monitor read fans out to all shards** (4 at a time) and to the notifier; cost
  and latency grow with the shard count.
- **Skipped ticks are only known while the object stays in memory** (cursor at the
  heartbeat; `unobservedTicks` after eviction). `heartbeatMs: 0` makes it exact for
  43,200 more rows a month per object. The same cursor bounds a restored rule's
  `lastEvaluationMs` (part 16): up to one heartbeat old until the group's next tick.
- **Rule health is written on every change** (part 16). The counts in the ruler's own messages
  ("exceeded limit of 1 with 7 alerts", `state_limit_exceeded`'s bytes and series,
  `series_cap_exceeded`'s series) are masked, so a rule steadily over such a limit writes nothing
  (review H-4); after a restart those messages show the counts of their last write until the next
  tick. Every other error is compared exactly (review round 2, R2-1: HTTP 429 against 400 is a
  change), so an engine or sink whose text differs at every tick (a request id, a timing) makes
  every tick of a failing group a change, one row per chunk a tick, the cost of writing every tick;
  not seen in tests.
- **The rollback window of rule health** (part 16, review H-3). A rollback to a release before D95
  that evaluates, then a roll forward before that release's own heartbeat (`heartbeatMs`, 5 minutes
  by default), leaves no trace: its flagged cursor is still the one this release wrote, so the rows
  are trusted. A rule that recovered there, a group it deleted and saved again, a rule it removed
  and re-added: the health shown is stale until the group's next evaluation (up to its interval).
  A roll forward after that release's heartbeat deletes every row at the first load (H-1).
- **Alarm retry behaviour on Cloudflare is assumed**, not tested; double retries are
  harmless (replay guard, pure state machine).
- **The undo token is a bearer secret** for 60 s, returned once; anyone holding it and an
  `ack` key of the same tenant can undo.
- **Outbound requests go to any public https host the tenant names** (part 17); signing
  authenticates viz to the receiver, not the receiver to viz; there is no allowlist of hosts. A
  public name can resolve to a private address, today or after it was saved, and a Worker cannot see
  the address it connects to: that is left to the platform, whose `fetch` goes out over the public
  internet (`global_fetch_strictly_public`). Not tested on Cloudflare.
- **A long label value is not asked about** (D142): with 250 expressions on a label, values over 200 bytes come to the routes that plain matchers
  choose, or to the root. viz says so at the save, on the monitor and in the API; no message does.
- **The first route in place of nobody** (D142) may belong to another team than the one meant: it is the first one left out that sends somewhere.
- **The upgrade to D142, once.** When an alert fires during it, and this release no longer asks about one of its labels because the value is too long, the
  receiver that the release before told is told nothing more, its end neither, and its group stays stored until a config is saved. The alert takes its new routes, and who
  is there reads its end. An alert that ended during the upgrade is told to nobody as over. It needs a value whose bytes times the expressions on the label are over 50,000.
- **A rollback to the release before D142** loads every config and silence that this one saved. Four things read otherwise there: `\s` takes more blanks; a character
  outside the Basic Multilingual Plane is two for `.` and in `[…]`; `k{01}` repeats there and is text here; and a few classes such as `[\w--x]`. A route with an expression
  that cannot be read has a group for each set of labels again there: its receiver is told once more of each alert that fires, one message each; an alert that ended around the
  rollback is never told as over, and the receiver of the route above it, which this release told too, reads no end. Forward again, the groups are joined again.
- **What matchers take** (D142), measured here in workerd on a busy machine, one run each. Full tables (4 MiB for the routes and 4 MiB for the silences), 5,000 alerts
  whose values use up what an alert may cost, and walk through the tables: the object loads in 1.1 to 2.8 s, and the silences are asked in another 0.7 to 2.2 s, 5.0 s together
  at the most. Without any table, 1.1 to 2.1 and 0.2 to 0.5 s. With 8,000 bytes more in each alert 1.1 and 3.2 s; 400 alerts with 120,000 bytes each, 1.5 and 0.3 s. The next tick
  takes 0.02 to 0.07 s. Most of a load without alerts is the making of tables, 0.3 to 1.9 s. 1,000 silences with 32 matchers each that all hold take 3.9 to 5.4 s
  for 5,000 alerts the first time, and 0.1 s then (Node, here). Both at once, full tables and 1,000 silences with 31 plain matchers that hold, measured by the reviewer on the
  same machine: 11.9 to 16.0 s for the load and the first answers in Node; in workerd with 4,750 alerts 2.5 s for the load and 9.5 s for the first read of the silences, and
  0.1 to 0.3 s for the next tick. One more silence then asks all again when alerts have nearly used up what they may cost, 9 s. An answer of `listAlerts` over 32 MiB cannot leave the object (a limit of the platform): 5,000 alerts with
  8,000 bytes of labels each are more.
- **200 routes that cannot be read, and 5,000 alerts** (D142), a million memberships, measured here in workerd beside main with 200 routes that say `continue: true`: first
  notifications 14.9 and 15.2 s, load 0.7 and 1.2 s, a tick 0.8 and 1.0 s, the end 14.8 and 20.7 s; 201 and 200 groups, messages and rows, 20 MB of bodies each.
- **The dead-man's switch proves the path to the receiver, not the receiver's watchdog.**
- **Crash tests compress time**: faults at named points, the alarm retried at once.
- **Fingerprint collisions** (64 bits) would surface as a spurious duplicate-labelset error.
- **The independent readers pin Prometheus v0.308.0 and client_golang v1.23.2**; a later
  Prometheus that adds a field to these structs will be reported as a missing field.
