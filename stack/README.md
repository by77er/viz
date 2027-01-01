# Stack

The write path as **one script**: `edge` (the default export's `fetch`, and the
`RecordedSamples` entrypoint for the ruler), the `Shard` and `Ledger` Durable Objects, `flush`
(the `Flush` entrypoint and the flush queue's consumer), and the maintenance of each tenant's
files (compaction, retention, deletion), behind one wrangler config that binds `SHARD`,
`LEDGER`, `PUBLISHER` (the cell's publisher, in the viz-publisher Worker), R2 (`BUCKET`), KV
(`CONFIG`), two queues (`FLUSH_QUEUE`, `MAINT_QUEUE`) with their dead-letter queues, and an
hourly cron. It is deployed as viz-ingest (`deploy/`).

```
 senders ─► edge ─► Shard ──seal──► [flush queue] ─► flush ─► R2 Parquet ─► Ledger
                      ▲  │                              │                      ▲ │
                      │  └─ pending marker (KV) ◄─ cron │                      │ │
 test read path ──────┴── rows above watermark          └─► [maintenance queue]│ │
                                         cron (due markers) ─►   compact ──────┘ │
                                                                 janitor ◄───────┘
```

| File | Contents |
|---|---|
| `src/index.ts` | `default`: `fetch` = edge, `queue` = flush / maintenance / dead letters by queue name, `scheduled` = both sweeps. Re-exports `Flush`, `Shard`, `Ledger` |
| `src/maintain.ts` | `maintainTenant` = `tidyTenant` (expire → purge → orphan sweep → nudge) and then `finishTenant` (merges → KV marker); `noteFlushed`, `enqueueDue`, `consumeMaintBatch` |
| `src/failed.ts` | A tenant's failed merges between its runs: the KV key `maint-failed:<tenant>` (D113) |
| `wrangler.jsonc` | The single config: queues, consumers, dead-letter queues, cron; what `deploy/configure.mjs` generates viz-ingest's config from |
| `wrangler.test.jsonc`, `test/worker.ts` | The test script: the same config with the publisher's class (with a test clock) in the script as `TEST_PUBLISHER` instead of `PUBLISHER` bound to viz-publisher; `deploy/test/configure.test.mjs` holds the two configs equal otherwise |
| `test/publisher.test.ts` | 5 tests: the publisher wired into maintenance, against the real `Publisher` and against ones that hang or refuse |
| `test/e2e.test.ts` | 6 end-to-end tests that drive flush by hand |
| `test/auto.test.ts` | 1 test where nothing is called: the simulated Queue delivers |
| `test/retention-due.test.ts` | 5 tests (D89 and its review): an idle tenant's spans and logs come due by their own `trace_days` and `log_days`, with and without metric files, and nothing expires a millisecond earlier; a refused or unlistable signal is due within the hour; a request naming a newer retention record is not run on an older copy, is retried, and is given up on at the bound |
| `test/triggers.test.ts` | 8 tests of the triggers, the maintenance marker, the orphan-sweep flag and the idle deployment |
| `test/order.test.ts` | 5 tests: whatever ends a run at its merges, a throw or the invocation itself, every tenant of the batch has had its retention, deletion, sweep and nudge; what a run that merged leaves for the next (D113) |
| `test/say.test.ts` | 9 tests: what may be in a line, what is said of an exception, and that a failure that lasts is said when it starts, changes and is over (at every try where the storage that would remember it is what fails); then the whole data path failing at every place, with a word of the tenant's in everything it sent and in none of the lines (D113) |
| `test/failed.test.ts` | 7 tests: a failed merge remembered in KV across runs, retried, forgotten; records that cannot be read or written; what is said of one; prices kept from run to run (D113) |
| `test/redelivered.test.ts` | 6 tests: a batch that is delivered again does one smaller merge; which merges are noted before they start (D113) |
| `test/budget.test.ts` | 3 tests: the CPU budget and the footers that the tenants of a batch share (D82, D113) |
| `test/cron.test.ts` | 8 tests: the cron with a failing shard, listing or send (review R-7), the bound on shards per cron, the marker under KV's write rate (R-11(c)), maintenance message versions, leftovers that stop keeping the sweep due (S-6) |
| `test/golden.test.ts`, `test/golden/` | 5 tests: golden files of the maintenance message, the marker and the note of failed merges, and the marker reader's refusal of an unknown version, also with files to merge |
| `test/compaction.property.test.ts` | 8 seeded runs of the I8 property test |
| `test/precedence.property.test.ts` | 6 seeded runs: random rewrites of the same samples always read back as the latest write |
| `test/soak.test.ts` | The soak, twice: as before (`INGEST_SIGNALS` off) and with spans and logs (on); 400 steps each in `npm test`, `npm run soak` for 3,000; `SOAK_SIGNALS=off` or `on` for one |
| `test/signals.ts` | Spans and logs in the simulation: the model, OTLP senders through edge, the reader (hyparquet over files, edge's test decoder over tails) and its check |
| `test/signals.test.ts` | 2 tests (and a third driven by `tools/signals_readback.mjs`): traces and logs end to end; nothing of it with the flag off |
| `test/settle.ts` | The soak's checked purge and orphan sweep and its end phase, shared with `test/settle.test.ts` |
| `test/settle.test.ts` | 1 test: the end phase reaches its end state while a ledger's drain is still backing off, the backoff forced with no explicit drain after the outage (regression test for the soak's end-phase failure of 2026-11-19) |
| `test/sim.ts`, `test/world.ts` | Simulated deployments: tenants, real requests, queues under test control, the model, the invariants |
| `test/gateway/gateway.e2e.test.ts`, `test/gateway/worker.ts`, `test/gateway/wrangler.jsonc`, `vitest.gateway.config.ts` | 4 tests through the public path: viz-gateway in front of this Worker and viz-query, in one test script ("Through the gateway") |
| `scripts/mutants.mjs` | Mutation check for the four new parts |
| `tools/hyparquet_check.mjs` | Reads one produced Parquet file with hyparquet, in Node |
| `tools/signals_readback.mjs`, `tools/signals-readback/` | An OTLP corpus through this Worker's write path, its files read back by viz-storage's readers, viz-traceql, viz-logql, PyArrow and DuckDB |

## What now happens without anyone calling it

| Event | What follows | Where |
|---|---|---|
| A shard seals a segment (size, or age in its alarm) | `{tenant, shard}` on the flush queue, written with the seal | `shard/` |
| A flush message is delivered | `flushTenant` for that stream; acknowledged only when everything sealed is recorded; otherwise retried with backoff, then dead-lettered to R2 | `flush/src/consumer.ts` |
| A flush run changed something (admitted a unit, created an object, or saw a segment recorded), or a redelivered flush message ran | `{v:1, tenant, wrote:true}` on the maintenance queue, and the tenant's maintenance marker exists. A duplicate delivery that found nothing asks for nothing (review R-11(b)); a request that is still missed is made up by the cron, because every run leaves a marker due at its next work | `noteFlushed`, `flush/src/consumer.ts` |
| A maintenance message is delivered | for every tenant of the batch: retention expire, deletion of what the ledger calls deletable, (at most daily, and only while objects may have been written since the last sweep that found nothing to wait for) the orphan sweep, and the publisher's nudge; then, tenant by tenant, up to 8 compaction merges, after which the marker is rewritten with the next time anything can be due, or deleted if the tenant has nothing left | `src/maintain.ts` ("The order of a maintenance run" below) |
| The cron fires (hourly) | (1) streams of shards with a pending marker whose segments have waited 10 minutes are re-enqueued, at most 500 shards per cron (a window that moves on each hour); (2) tenants whose maintenance marker is due are enqueued. The two sweeps run independently; a shard, a listing or a send that fails stops neither the other sweep nor the rest of its own, and every failure is logged and, like a retention record that cannot be read, fails the invocation after everything else ran (review R-7) | `handleScheduled`, `sweepPending`, `enqueueDue` |
| A message exhausts its retries | the batch is written to ONE object `{cell}/dead-letters/{queue}/…json` (review R-12) and logged; the next sweep re-enqueues the work | `consumeDeadLetters` |
| A message of a version this release does not know (`v` other than 1) | retried with backoff, never run and never dead-lettered (contracts/COMPATIBILITY.md §3.2) | `consumeFlushBatch`, `consumeMaintBatch` |
| A maintenance run has expired and deleted, and again when it has merged something (with a publisher bound) | `nudge(PUBLISHER, CELL, [tenant])`: the publisher records the tenant and a `publish` deadline (2 min); its own alarm publishes. At most 2 s, never throws; not recorded → the tenant is due again within the hour. | `tidyTenant`, `finishTenant` |

**Idle means free.** Both sweeps read KV only. A shard has a `flush-pending:` key only
while it has unrecorded segments; a tenant's `maint:` key carries the time it is next due
in its metadata, so the cron needs one KV list and no read. That time is the earliest of:
an hour going quiet, a day closing, a grace ending, the moment the tenant's **oldest** live
day of a signal passes that signal's retention (metrics by `metric_samples_days`, spans with
`trace_index` by `trace_days`, logs by `log_days`; D89: before it, the metric tables only, so an
idle tenant's spans and logs waited for its metrics, or for ever without metric files; not every
midnight), and the next orphan sweep **only while one
is needed** (a flush wrote objects, a merge ran or crashed, or the last sweep left young or
pending objects to look at again; the flush's maintenance message says `wrote`, and the
marker keeps it). Nothing due: no Durable Object is woken and no message is sent. No
object keeps an alarm when it has nothing to do. `test/triggers.test.ts` counts this over
a simulated week of hourly crons after the work has settled: 168 crons, 0 Durable Object
calls, 0 messages; the cron at the first expiry date then enqueues exactly the tenants due.

A retention policy changed through control is usually applied by a maintenance run about two
minutes later (D89).
- **The request.** After publishing the new `retention:<tenant>`, viz-control's `Tenant` object
  sends `{ v: 1, tenant, retentionRevision }` to this queue, delayed 120 s
  (`contracts/maintenance.ts`).
- **A stale read.** A run that still reads an older copy of the record (a lower `revision`, or
  none) expires nothing with it: `StaleRetentionError`, and the consumer retries every message of
  the tenant (15, 30, 60, 120 s). The janitor reads the record once and checks the revision of that
  record, the one expiry would use (`expireTenant`'s `revisionAtLeast`). From the 5th delivery,
  about 345 s after the change, it stops waiting: it logs that, still expires nothing, runs the rest
  of maintenance, and is due again within the hour, so the change then waits for the next hourly
  cron rather than the old due date. (Before the re-check it expired with the copy it read at that
  point, which with a stale shorter record deleted what the current policy keeps: r2-M1.)
- **Measured.** The first version, without the revision check, was measured on Cloudflare in S20
  (`spikes/s20-retention/`). Before D89 an idle tenant's change waited for the expiry date computed
  with the old policy.
- **Other writers.** A record written to KV by anything other than control is still applied only at
  the tenant's next run, whatever causes it, and a flush's or the cron's run (which names no
  revision) runs on whatever copy it reads, as before D89.

**A merge that fails** ends the run's work on its kind of table and nothing else (`compact/README.md`,
"A merge that fails"; D113). What is known of it is kept in the KV key `maint-failed:<tenant>`
(`src/failed.ts`, format `kv.maint-failed` version 1): a run reads it once and writes it only if it
changed, as the marker is written, with the same retries, but a write that still fails is let go: the
next run then tries the merge once more. The key exists only while something fails, and expires by
itself a day after its last retry was due. It is bounded: a hundred merges of a kind, and 5,000 files of a kind set aside (40 KB). The marker is due again when the files are. It also counts the
failures of each kind in a row: after eight the kind pauses for six hours, and again after each one more; new files go on if it was older ones that failed.

**It is said in one line**, at error level, when it fails and, if it ended its invocation, when a later run finds out:

`{"event":"merge.failed","tenant":…,"kind":"logs","reason":"exception","phase":"merge","error":"RangeError","files":8,"times":2,"inARow":3}`

`reason` is from a closed list (`FAIL_REASONS`; `cut_off` for one that ended its invocation); `phase` and `error` (the
class of the exception) are there for an exception only; `times` is how often its files have failed, `inARow`
how many merges of the kind have since one succeeded. The text of an exception, keys and everything else that
may quote a tenant are left out. **viz-ingest keeps the logs of one invocation in a hundred**
(`head_sampling_rate` in `deploy/workers.json`), these lines among them, so Workers Logs mostly does not have
a single failure; `wrangler tail` and the KV key do. An alert on it needs another sampling (not done; what it
would cost: `design/DECISIONS.md` D113, point 9).

**The two graces and the step deadline** (defaults; `MAINTENANCE` JSON overrides):
a removed file's object is deleted 1 h after its removal is logged; an unreferenced flush
file after 24 h and only below its stream's logged watermark (or once a newer incarnation
of its stream has a logged unit); a compaction step gives up after 5 min; an unreferenced
compaction output is deleted only once one of its inputs is gone for good (not live, its
object deleted), and not before it is 24 h old (`DECISIONS.md` D30; `janitor/README.md`).

**The marker and KV's write rate** (review R-11(c)). KV takes one write per second per key
and answers more with 429, advising retries with exponential backoff
(developers.cloudflare.com/kv/platform/limits/ and …/kv/api/write-key-value-pairs/, read
2026-11-19). Two maintenance runs of one tenant can finish within a second (a flush's
message and the cron's, in different batches). A run writes its marker only if it changed,
and retries a refused write after 1 s, 2 s and 4 s before failing (then the message is
retried). `noteFlushed`'s write is best effort, because its message carries the same facts.

## The publisher wired in (2026-11-19)

publisher/README.md "Needed changes" 1 and 3, design/DECISIONS.md D34 and D15.

- **Binding.** `wrangler.jsonc` binds `PUBLISHER` = class `Publisher` of script `viz-publisher`.
  `deploy/workers.json` deploys viz-publisher before viz-ingest (callee first).
- **The nudge** (`src/maintain.ts`, end of `tidyTenant`; since D113 before the run's merges, and once
  more after them if they changed the ledger): `nudge(env.PUBLISHER, CELL, [tenant], publisherTimeoutMs)`
  from `publisher/src/nudge.ts`, at most `publisherTimeoutMs` (default `NUDGE_TIMEOUT_MS`, 2 s), never
  throws. Not recorded (a timeout, a refusal, a publisher that is gone): the tenant is due again
  within the hour, so the cron runs it and it nudges again. Only with the binding: without one,
  `nudged` is null and nothing is made due. `MaintReport.nudged` says which.
- **Never on an ingest or flush acknowledgement path** (D15). The edge's `fetch`, the flush
  consumer (`consumeFlushBatch`, `noteFlushed`) and the cron do not touch `PUBLISHER`; the
  maintenance consumer is a separate queue invocation that acknowledges only its own messages.
- **Deletion waits for publication** (`janitor/README.md`): `purgeTenant` gets the same env, so
  with a publisher bound it deletes only what the ledger AND the publisher release. Tombstones
  waiting only for the publisher (`PurgeResult.unpublished`) make the tenant due again after
  `PUBLICATION_RECHECK_MS` (6 h; `publicationRecheckMs`) instead of every delete grace (1 h): a
  release comes a day after the removal is published at the earliest (a snapshot is kept for 24 h after a
  newer one has replaced it). A publisher that could not be asked: due within the grace.

| Test (`test/publisher.test.ts`, `test/triggers.test.ts`) | What it shows |
|---|---|
| a flush leads to a maintenance run … nobody calls publish | ingest, seal, the flush queue through the script's handler, the maintenance queue: `nudged: true`; the publisher has a `publish` deadline and an alarm and has published nothing; its alarm then publishes and the current snapshot lists exactly the ledger's live files for the tenant |
| a publisher that hangs or refuses never slows or fails ingest or flush | with a stand-in that never answers, and one that throws `schema_too_new`: every Remote Write 204 in less than the nudge bound; every flush message acknowledged, nothing pending; **the stand-in was asked nothing** by either path; the maintenance run is acknowledged (not retried), `nudged: false`, deleted nothing, took at least the bound (hang) and well under twice it plus slack; the tenant is due within the hour; every acknowledged row still reads back (`checkTenant`) |
| without a publisher bound | `nudged: null`, no `unpublished`: today's behaviour |
| a nudge that may not have been recorded … | a tenant with nothing to do: no marker after a run whose nudge was recorded; due in (59 min, 60 min] after one that hung or was refused |
| a removal waiting only for publication | compaction's inputs are deletable by the ledger, not released: nothing deleted, `unpublished = waiting`, due more than 5 h later |
| an idle deployment (triggers) | the counted env now binds the real publisher: 168 hourly crons make **0 publisher calls** (and 0 shard, 0 ledger calls, 0 messages) |

The four tests in `test/publisher.test.ts` that existed before the code was changed **failed
against it** (no `nudged`, no recheck interval), and pass after it.

**Mutants, part "publication" (2026-11-19)**: `node scripts/mutants.mjs publication`, run from a
copy of the tree in a scratch directory (the script refuses a git checkout), after the copy's
unmutated janitor gate tests (4 of 4) and stack publisher and trigger tests (13 of 13) passed:
**15 of 15 killed**.

| Mutant | Killed by |
|---|---|
| janitor: the deletion gate is ignored (the ledger alone decides) | janitor gate: published, then retained snapshot; both must say so |
| janitor: a key the publisher releases is deleted although the ledger does not offer it | janitor gate: same two |
| janitor: a publisher that cannot answer releases everything (fails open) | janitor gate: refuses or does not answer |
| janitor: the publisher's answer is awaited without a bound | janitor gate: refuses or does not answer |
| janitor: a held-back head starves the released keys behind it | janitor gate: held-back head |
| janitor: what was deleted is not acknowledged to the publisher | janitor gate: published …; both must say so |
| maintenance does not nudge the publisher | a flush leads to a maintenance run …; hangs or refuses |
| a nudge that may not have been recorded does not make the tenant due again | hangs or refuses; the only reason … within the hour |
| a deployment without a publisher still nudges (every tenant due hourly) | without a publisher bound |
| the nudge waits as long as the publisher takes | hangs or refuses; the only reason … within the hour |
| maintenance deletes without asking the publisher | hangs or refuses; waiting only for publication |
| a removal waiting only for publication is looked at every grace (hourly) | waiting only for publication |
| the flush path nudges the publisher | hangs or refuses (the stand-in was asked during flush) |
| ingest asks the publisher before acknowledging | hangs or refuses (the stand-in was asked during ingest) |
| the cron nudges the publisher (an idle deployment wakes it hourly) | triggers: an idle deployment, 0 publisher calls |

**Soak, 2026-11-19, with the publisher wired in** (`SOAK_STEPS=3000 npx vitest run
--maxWorkers=1 test/soak.test.ts`, seed 20261118, run alone among this engineer's jobs, others'
query and ruler suites running on the machine): 3,000 steps, **every invariant held at every
step**; 325 s; peak memory 991 MB for the process tree and 564 MB for the largest process
(sampled every 3 s, threads not counted). The soak runs without a publisher (its env has none),
so it checks that the wiring changed nothing for a deployment that has none; the gate's own
behaviour is in the tests above. Run again with `--reporter=verbose` for the counts: again **every invariant held** (282 s;
1,036 MB tree, 570 MB largest process): 893 acknowledged requests (188 repeats), 655 segments
admitted through 1,459 delivered flush messages (621 retried), 390 merges, 3 conflicts and 21
more under a concurrent retention, 25 crashed steps, 1,368 files expired, 4,964 objects purged,
76 orphans deleted, 105 evictions, 74 ledger-log outages, 72 old-plan readers verified, 0 dead
letters.

## The order of a maintenance run (D113, 2026-12-24)

A merge is by far the most CPU a run spends, and an invocation that passes its CPU limit is stopped
where it stands: no `catch` or `finally` runs, and what was still to do waits for the message to come
back, where the same merge may end it again. So the merges come last. `consumeMaintBatch` runs
`tidyTenant` for every tenant of its batch (retention, deletion, the orphan sweep when it is due, the
nudge), and only then `finishTenant` for each (the merges, and the marker that says when to look again).

- **Nothing waits longer for it.** What a merge takes out of the ledger may be deleted an hour later at
  the earliest (`DEFAULT_DELETE_GRACE_MS`), so the run that merged never deleted it; and a run whose
  merges changed the ledger nudges the publisher a second time.
- **The marker is written last**, from what both halves found, so a run that does not get there stays
  due and the cron brings the tenant back even if its message is lost.
- **A first half that fails** (the ledger, R2 or KV refusing) does not hold up the merges: they run, and
  then its error is thrown, so the message is retried for the rest. The exceptions are runs that were
  refused: for the retention record they read (`StaleRetentionError`, D89), because they might merge what is
  about to expire, and for a marker of a version this release does not read (`UnreadableMarkerError`), by
  which a newer release holds an older one back. They merge nothing, and all their messages are retried.
- **A run that merged, and a second half that fails**, leave `sweep: true` in the marker, because merges may
  have left outputs that only the orphan sweep removes, and the sweep came before them.

`test/order.test.ts` shows it with a merge that throws and with one that never returns, which is what a
stopped invocation looks like to everything that would have come after it.

## What it logs (D113, 2026-12-24)

viz-ingest and viz-publisher print one JSON object a line, `event` first, so that Workers Logs finds and
counts lines by their fields. Every line goes through `say` (`contracts/say.ts`), under two rules.

**What a line may hold.** Names that viz gives (tenants, shards, tables, days, object keys, content
hashes), counts, times, and words from closed lists in the code. Nothing a tenant sent, the names of its
metrics and labels included. An exception can quote those, so of an exception a line says its class
(`error`), where it was thrown (`at`), R2's error number (`code`) and the runtime's marks (`remote`,
`overloaded`, `retryable`); its text only where viz wrote it from names and counts alone (`text`). `say`
also leaves out any string that is not one word of the characters such names have, and prints
`(not printed)` for it.

**When something that lasts is said.** When it starts, when it changes and when it is over (`state`:
`starts`, `changes`, `over`; `since`), not each time it is met. What was last said is kept where it
survives the invocation: the ledger's and the publisher's storage (table `trouble`), the tenant's
maintenance marker, the note of its failed merges. A run, on the other hand, has one line every time,
whatever came of it.

| Event | When | Besides the tenant |
|---|---|---|
| `flush` | a flush of a stream ran | `shard`, `outcome` (`done`, `awaiting_log`, `remaining`, a reason such as `ledger_full`, `exception`), `deliveries`, what it wrote (`segments`, `admitted`, `created`, `existing`, `recorded`, `logged`), `unreadable` (the batches that stop it), `batchMs` |
| `batch.set_aside` | a person had a batch set aside that could not be read (`flush/src/aside.ts`) | `shard`, `incarnation`, `seq`, `rows` and `bytes` that no answer has any more, `received`, for spans and logs `from` and `to`, `key` (its bytes in R2) |
| `maintenance` | a maintenance run ended | `outcome` (`done`; `more`: a follow-up message was sent; `waits_for_retention`; `failed`), `deliveries`, `merged`, `levels`, `pricedMs`, `bytes`, `rows`, `failedMerges`, `expired`, `deleted`, `waiting`, `unpublished`, `orphans`, `tooLarge` (files no merge may read), `nudged`, `next`, `retention` (`unreadable`: the tenant's record cannot be read, or the revision it waited for and the one it found) |
| `cron` | the hourly cron ran | what each sweep found and sent, or the exception that ended it; `retentionUnreadable` and `unreadable`: how many tenants' retention records and maintenance markers cannot be read, and `retentionOf` and `markersOf`: the first ten of each |
| `merge.start` | before a merge starts | `kind`, `day`, `hour`, `toLevel` (of its output), `files`, `bytes`, `rows`, `pricedMs`, `deliveredBefore`. A merge with no line after this one ended its invocation |
| `merge.failed` | a merge failed, each time it is tried | the same, `reason` (`compact/src/failed.ts`; `cut_off`: the invocation ended under it), `phase`, `times`, `inARow` (failed merges of the kind), `again` (when its files are tried again) |
| `merge.over` | files of a failed merge were merged, or are gone | `kind`, `files`, `times` |
| `dead_letter` | a message was given up on, or is no message at all | `queue`, `id`, `attempts`, `key` (the object that holds it) |
| `edge.failed` | a request failed in a way nobody foresaw, and was answered 503 | no tenant: it may not be known |
| `flush.unsent`, `maintenance.unsent` | the cron could not send messages; the next one does | `messages` |
| `flush.shard_failed` | the cron could not ask a shard what is pending | `shard` |
| `retention.unreadable` (`state`) | a tenant's retention record, or a signal in it, cannot be read | `kept`: the tables that expire nothing |
| `expiry.failed` | the ledger refused to expire a signal's tables | `tables` |
| `publisher.not_told` | objects were deleted and the publisher does not know it yet | `keys` |
| `shard.not_asked` | the orphan sweep could not ask a shard about a stream, and keeps its objects | `shard` |
| `ledger.start` (`state`) | a ledger cannot start: the tenant can neither write files nor query | |
| `ledger.log` (`state`) | a ledger's change log cannot be written (from the third failure in a row on), or cannot go on (at once, with what is wrong as `text`) | |
| `ledger.checkpoint` (`state`) | its checkpoints cannot be written | `version` |
| `ledger.full` (`state`) | its state is at the limit and it admits no more files; over at 95 % of it | `stateBytes`, `limitBytes` |
| `ledger.restarted` | it lost its storage and is back from its log, or started a new incarnation from SQLite | `from`, `incarnation`, `version`, `files`, `streams`, `ms` |
| `ledger.unusable`, `ledger.checkpoint_dropped`, `ledger.checkpoints_kept`, `ledger.checkpoint_unread` | storage it must not rebuild over; a checkpoint given up; old ones not deleted; one that a rebuild passed over | `text`, `version`, `key` |
| `stream.lost` | a shard lost its storage and registers a new incarnation of a stream: once for each lost one | `shard`, `incarnation`, `next`, `seq`, `through`, `until`: rows that were sent between the two times and had not reached files are gone |
| `shard.registration` (`state`) | a stream's registration has not been logged for a minute | `shard`, `incarnation`, `calls`, `refusing` (its writes are refused meanwhile) |
| `shard.stream_restarted`, `shard.window` | a new stream was numbered above the ledger's; a stored series window cannot be read, and the tenant's metered writes are refused | `shard` |
| `publisher.job` (`state`) | a job of the publisher's alarm fails (`job`: `publish`, `expire:<table>`, `sweep`) | `cell`, `job`; no tenant |
| `publisher.tenant` (`state`) | a tenant's log stops its publication | `cell`, `status` (`gap`, `corrupt`, `unsupported`, …), `gapAt` |

A line is at level `error` if something needs attention, else (`merge.start`, `merge.over`, a run that ended
well, whatever is `over`) at level `log`. viz-query prints `file.missing` in the same form: a file that
the ledger lists is not in R2, once for each isolate that meets it; there it has no end to say.

**Not said.** An object whose storage was migrated by a newer release says nothing of its own (it may not
write there, so it could not remember having said it); the lines of its callers show the refusal
(`schema_too_new`). Edge says nothing of a request that it refuses; only of one that failed (`edge.failed`).

`test/say.test.ts` (10 tests) holds both rules: it lets the engine, R2, KV, the ledger and the publisher fail
in turn with a word the tenant sent in every name, value, attribute and line, and requires a line for each
failure and that word in none of the output.

## The write side at realistic ingest (D82, 2026-11-28)

The stack takes D82 as its components ship it (`shard/README.md`, `flush/README.md`,
`compact/README.md`, same heading): the flush consumer's defaults (three streams at once, one R2
limit of six, a pipeline of two, a 3 s wait for the ledger's log) and one CPU budget for each
maintenance batch: `consumeMaintBatch` gives each tenant's run what the runs before it left of
`MAINT_CPU_BUDGET_MS` (15 s modelled, `MaintOptions.cpuBudgetMs`); a run that finds it spent still
expires, deletes and sweeps, and its merges go to the follow-up message (`more`). A `budget` step does
not make the orphan sweep due (it wrote nothing). The run's line in the log says what its merges were
priced at and how many bytes and rows they read (`pricedMs`, `bytes`, `rows`), which is how
S18 compared the model with Cloudflare's CPU (`spikes/s18-signals-write/README.md`).

**Since the review of D82 (2026-12-05, m-1).** A merge is charged to the batch's budget as it starts
(`MaintOptions.charge`, passed to compact's `StepOptions.charge`), and the batch deducts what was
charged in a `finally`: a run that throws after merging (the ledger failing, the marker) spent that CPU,
and the next tenant of the batch is given only what is
left (before, it was given the whole budget again: reproduction R4). Those figures in the log count
every merge that did its work (a `conflict` or an `error` too, whose bytes S18's first line left out:
that is why some S18 invocations seemed to cost 2,000 ms per MiB; their CPU over their price was at
most 1.05).
`test/budget.test.ts` has R4 (a run that throws after charging 14 s leaves the next 1 s). Mutant
R4m (the batch deducts only what a returned report says: the code before the review), on a copy of
the tree in the scratch area with a fresh module cache (2026-12-05): **killed** by R4.

**A batch that was delivered before does less (D113).** Its messages may have come back because a merge
ended the invocation they were in; nobody can tell, since that leaves no trace but the delivery count. So the
whole batch then does one merge, for the tenant whose message came back most often if it has one to do, of
half the files and half the price for each time it was delivered before (8 files and 8 s, then 4 and 4,
2 and 2, …). Everything before the merges runs as always, for every tenant, and what else is due to be
merged goes to follow-up messages, which start afresh.

**A merge that may take long is noted before it starts (D113).** One priced at 4 s or more
(`NOTED_FROM`: half of the most that one may be priced at), and every merge of a batch that was delivered before, is written to the note of failed
merges as `started`. If it succeeds the note is removed at once. If it ends the invocation, the note is all
that is left of it: the next runs leave its files out, and once it is five minutes old one of them says
`merge.failed` with the reason `cut_off`. It is tried again like any merge that failed: after ten minutes, with
half the files. Two KV writes (US$0.00001) for each merge that is priced so.

`test/redelivered.test.ts` (6 tests) shows both, with a merge that never returns.

**What is read to price merges is bounded (D113).** Prices come from the footers of files (`compact/README.md`). They
are kept in the isolate's memory for the runs after (`KeptPrices`, 10,000 files), and one batch reads at most
`MAINT_FOOTERS` (2,000) of them, which is up to 4,000 requests, since a footer above 128 KiB takes two: each tenant may read an equal part of what is left, at most `TENANT_FOOTERS` (512),
a quarter of that for each kind of table. So a tenant with very many files that look as if they could be
merged and cannot takes nothing from those after it; its own files have their turn over several runs.
An invocation may make 10,000 requests to R2, KV and Durable Objects (R-7).

**Verified** (local workerd): `test/budget.test.ts` (1 test, the budget shared over a batch of three
tenants); the whole suite, 11 files, 50 passed and 1 skipped (2026-11-28, `--fsModuleCachePath` of this
tree's own), with the flush consumer's new defaults in every queue test. Again on 2026-12-04 at the
branch's head: 12 files, 51 passed and 1 skipped, and the gateway suite (`vitest.gateway.config.ts`,
not re-run on 2026-11-28) 4 of 4. After the review's fixes (2026-12-05, a fresh module cache): 12
files, 52 passed and 1 skipped, the gateway suite 4 of 4, `tsc --noEmit` clean. Mutant M1 ("budget not
shared") is killed by it (`compact/README.md`, "Mutants of D82").

## Retention due per signal, and the request from control (D89, 2026-12-05)

`maintainTenant` takes the marker's retention time from every signal `expireTenant` reported: the
oldest day of the signal's tables plus its `keepDays` and a day. That is one ledger `plan` per table,
all issued at once since the review (m-6). A signal whose expiry the ledger refused, or whose files
cannot be listed, is due again within the hour. The queue's message is `contracts/maintenance.ts`'s
`MaintenanceRequest`. viz-control sends one, delayed 120 s, after publishing a changed retention
record. Since the review (M-2) it names the record's `revision`, and a run reading an older copy
is retried, not run (above).

**Cost of listing, not measured.** Each `plan` returns every file of its table to find one day.
That is five `plan` calls on every run, a flush-triggered run included, and is cheap for the
tenants measured so far. The ledger answering the oldest day per table itself is D89's "would
change if".

**Verified** (local workerd, a fresh `--fsModuleCachePath`).
- **First version:** `test/retention-due.test.ts` 2 of 2; the whole suite 13 files, 54 passed and 1
  skipped.
- **After the review** (`design/reviews/d89-retention.md`): `test/retention-due.test.ts` 5 of 5; the
  whole suite 13 files, 57 passed and 1 skipped; `tsc --noEmit` clean. The gateway suite was not
  re-run (untouched). The three new tests cover:
  - a signal whose expiry the ledger refuses, and one whose files cannot be listed, each due within
    the hour (m-1);
  - a request naming a newer record than the one read: nothing expired on the old copy, a record
    without `revision` treated as older, the give-up path, and the record arriving (M-2);
  - the consumer: every message retried on a stale record, the newest revision asked for, the
    request kept on any failure, and the bound (M-2).

  Test 1 also runs maintenance a millisecond before the due time and finds nothing expired (m-3).
- **On Cloudflare:** S20 (`spikes/s20-retention/`) ran the first version's control request end to
  end (a confirmed shortening applied by the run it caused 124 s later; the run is attributed to the
  request by its timing). The revision check has run only here. The per-signal due time itself was
  not seen to fire on the stage: it needs an idle tenant to reach a midnight past its retention,
  which a few hours cannot show.

**Mutants** (scratch copy of the tree, a fresh module cache per mutant, the source restored after each):

| Mutant | Result |
|---|---|
| D89-a: the per-signal loop skipped (metric due time only, as before) | killed, both tests |
| D89-b: each signal's due time from the metric `keepDays` | killed, both tests |
| D89-c: the spans signal's oldest day from `spans` only, not `trace_index` | **survived** |

D89-c survives, and is equivalent as far as the contract goes: a `trace_index` fragment's day is its
first span's start day (`contracts/TRACES.md`, "Object keys"), so that span lies in a `spans` file of the
same day, entered and expired with it, and `trace_index`'s oldest day is never older than `spans`'.
The code lists both tables anyway, so the due time does not depend on that rule holding.

**Mutants after the review**, `test/retention-due.test.ts` (5 tests at the time). Each ran on a scratch copy of the tree outside git, with a fresh `--fsModuleCachePath`, at most 2
workers, and the source restored and compared after each. The unmutated copy passed 5 of 5 first.
11 of 11 killed.

| Mutant | Change | Caught by |
|---|---|---|
| S1 (m-1) | A signal whose `expire` failed is not due within the hour | the "refused expiry or unlisted files" test |
| S2 (m-1) | A signal whose files cannot be listed is not due within the hour | the same test |
| S5 (m-3) | The janitor cuts at `keepDays - 1` (expires a day early) | the first test, its run at `due - 1` |
| S6 | No revision check | the M-2 test |
| S7 | A record without `revision` counts as fresh | the M-2 test |
| S8 | Never gives up | the M-2 test |
| S9 | After giving up, no run within the hour | the M-2 test |
| S10 | On a stale record only the carrier and the requests are retried, not the tenant's other messages | the consumer test |
| S11 | The give-up bound never reached | the consumer test |
| S12 | A request not carried by the run is acknowledged on failure (lost) | the consumer test |
| S13 | The oldest revision asked for is checked, not the newest | the consumer test |

**After the re-check** (`design/reviews/d89-retention-r2.md`, r2-M1, r2-m1). The revision is
checked by `expireTenant` (`revisionAtLeast`) on the one record it reads, before the ledger is
asked for anything, and a run given up on expires nothing. Verified: `test/retention-due.test.ts`
6 of 6 (new: the reviewer's stale-shorter case, a 1-day record at revision 1 with revision 2 asked,
with and without give-up, and the 30-day record arriving); the whole suite 14 files, 60 passed and
1 skipped; janitor 34 of 34; control 232 of 232; `tsc --noEmit` clean in all three. Not deployed.

Each ran on a scratch copy of the tree outside git (taken at the fix), with a fresh
`--fsModuleCachePath`, at most 2 workers, and the source restored and compared after each. The
unmutated copy passed first (stack `retention-due` 6 of 6, janitor `test/janitor.test.ts` 16 of
16). 10 of 10 killed. T1 to T5 are the re-check's, re-made for the code as it now is (the check
lives in the janitor's single read).

| Mutant | Change | Caught by |
|---|---|---|
| T1 | Expire with whatever is read, then check the revision (the re-check's "check after `expireTenant`") | the stale-shorter test, the M-2 test (4 tests) |
| T6 | At give-up, expire with the record read (the first fix's behaviour) | the stale-shorter test |
| T2 | A record without `revision` counts as fresh (janitor) | the janitor's `revisionAtLeast` test |
| T3 | Give up at the first delivery | the consumer test |
| S8 | Never give up | the M-2 and stale-shorter tests |
| T4 | No run within the hour after giving up | the M-2 and stale-shorter tests |
| T5 | On a stale record, retry only the requests and acknowledge the other messages | the consumer test |
| J1 | No revision check in the janitor | the janitor's `revisionAtLeast` test |
| J3 | An unreadable record is not stale (it is refused instead) | the janitor's `revisionAtLeast` test |
| J4 | `parseRetention` drops `revision` | the janitor's `revisionAtLeast` test and its golden readback |

Not re-run: S1, S2, S5 and S10 to S13 (the code they mutate and the tests that killed them are
unchanged), and control's R1 to R7 and C3 (control is unchanged by this pass). Not made: a mutant
for r2-m1 (the check reading the record a second time). Local KV gives both reads the same value,
so no test here can tell them apart; the fix is structural (one `get`, the policy and the revision
from the same parse).

**S19 (2026-12-05).** `FLUSH` (a JSON var, like `MAINTENANCE`) sets the flush consumer's run options on
a stage: `logWaitMs` and `logStallMs` (integers 0–10,000), `maxConcurrentRuns` (1–6), `pipeline` (1–4)
and `recheckAdmitted` (a boolean; D90). A field either of the two does not take, or a value out of its
range (review of D90, m-4: more runs or a deeper pipeline would lift the memory bound), is refused
(D113): every batch then fails with an error that names it. Production leaves `FLUSH` unset, and
`deploy/configure.mjs` refuses it in a production config (`STAGE_ONLY_VARS`). Each flush group's outcome
is one line in the log (`flush`: "What it logs"), which is how S19 found the duplicate flush runs on
Cloudflare (`spikes/s19-signals-on/README.md`). An exception's message is not in it, because it can
quote tenant label names (review of D90, m-3).
`test/flushopts.test.ts` (2 tests, the bounds and the class-only line). The whole suite after the
review's fixes: 13 files, 54 passed and 1 skipped, `tsc --noEmit` clean (a fresh module cache,
2026-12-05).

## Not implemented

- **A query Worker.** The read path here is test code; viz-query (`query/`) serves queries. Only
  `test/gateway/` puts the two Workers (and the gateway) in one script, for tests.
- **Separate deployment.** In production these are several Workers bound to each other;
  that wiring (service bindings, `script_name` on the Durable Object bindings, the queue
  consumers in their own scripts) is not written.
- **The ledger ↔ shard-map epoch**, rollups. (The publisher is wired in: above.) No rollup table is
  written, so the 5-minute and 1-hour tiers control stores (`metric_5m_days`, `metric_1h_days`) have
  nothing to expire and are not read by anything (S20).
- **The compaction Workflow is not started from here**; the maintenance consumer calls the
  step function (see `compact/README.md`).
- **Alerting** on dead letters; they are written to R2 and to the error log only. Nor on merges that fail:
  each is a line in the error log, of which viz-ingest keeps one in a hundred, and a note in KV.
- **Concurrency limits** on maintenance (two messages for one tenant in different batches
  run two maintenance runs; each step is safe to run twice, it is only wasted work. Before
  D30 that was not true together with the orphan sweep: review R-2).
- **No production deployment yet.** This script has run on Cloudflare as viz-ingest in three
  staged trials (`deploy/README.md`: Trial 1 under load across four cutovers, Trial 2, and
  Trial 3 with the publisher wired in, its maintenance runs and deletion gate on their own);
  everything in "How it was verified" below is local (queue delivery, cron and KV metadata are
  miniflare's).

## How it was verified

```
node ../deploy/ci/component.mjs stack --setup   # what is not in git: the packages, here and in bench/; the engines, if they are not built yet
npx vitest run --maxWorkers=2    # 50 tests (and 1 skipped) in workerd, 11 files (soaks: 400 steps, flag off and on)
npx vitest run -c vitest.gateway.config.ts   # 4 tests through the gateway (npm test runs both)
npm run soak                     # the soaks with 3,000 steps (SOAK_SIGNALS=off or on for one)
node tools/signals_readback.mjs WORK 1 1    # stage 2 through the engines (Rust, -j 2; PyArrow and DuckDB if installed)
npx tsc --noEmit                 # clean
node scripts/mutants.mjs all     # mutation check, four parts
node scripts/mutants.mjs --check # which mutant patterns no longer apply (writes nothing; runs in the checkout)
node tools/hyparquet_check.mjs   # 4 checks agree
```

Last run, 2026-11-19: **41 passed, 0 failed**; `tsc --noEmit` clean. With the publisher wired
in (2026-11-19, `npx vitest run --maxWorkers=2`): **46 passed, 0 failed** (9 files); `tsc
--noEmit` clean. (A first run during the change failed 38 tests with `LEDGER_SEGMENT_VERSION is
not defined`: the ledger was mid-edit by its engineer; rerun once it was whole.) After the
soak's end-phase fix (2026-11-19, `test/settle.ts`, `test/settle.test.ts`; "The end phase judged
the end state before the ledger had logged" below): **47 passed, 0 failed** (10 files, 91 s);
`tsc --noEmit` clean; `ledger/`, `janitor/` and `compact/` unchanged and green alongside it
(101, 21 and 24 tests; `tsc --noEmit` clean in each).

**Stage 2 of traces and logs, the drain fix and the restored state cap (2026-11-19):** **50
passed, 1 skipped, 0 failed** (11 files, 143 s; the skipped one is the corpus mode of
`test/signals.test.ts`, which runs only under `tools/signals_readback.mjs`); `tsc --noEmit`
clean. The soak ran twice, flag off and on, 400 steps each, every invariant held (summaries
below, "Traces and logs end to end"); `test/settle.test.ts` passed in 17 s, its end phase waiting
for the log after the graces. `wrangler.jsonc` and `wrangler.test.jsonc` again set
`LEDGER_STATE_MAX_BYTES` to 16 MiB (review of D47/D48/D55, P-2 and P-3); `deploy/`'s
`node --test test/configure.test.mjs` (the two files equal but for the publisher): 20 of 20.

### Registration before writes, from sender to shard (D61, D111; 2026-12-24)

Whole suite: **91 passed, 1 skipped, 0 failed (15 files)**; the gateway suite (`-c vitest.gateway.config.ts`):
**9 passed (3 files)**; `tsc --noEmit` clean (CI, commit `3220b78c`). New, all with the real edge, shards and ledger
of this Worker, on the six ways in: Remote Write, OTLP metrics, traces and logs, Loki push, and the entrypoint the
ruler writes recorded samples and `ALERTS` through (`test/paths.ts`):

- **`test/registration.test.ts` (31)**
  - *Registered ahead*: no first write to any slot is refused; asked again it changes nothing; a raised spread; a
    ledger that cannot log is `pending` in time, and the shards finish by themselves.
  - *Nobody registered*: a new tenant control could not register, a shard that lost its storage, a tenant from the
    mode before (`lazy`) writing to a slot it never used. On each way in: one 503 (for the ruler `overloaded`) that
    says after how long to come back, 1 or 2 s, nothing stored, and success at the next attempt, stored once.
  - *Tenants from the mode before*, on storage written in that mode, one stream per signal: written and never
    flushed; flushed, so that the ledger knows the stream and the shard was never told; flushed and discarded, so
    that it holds no payload; its first unit admitted by a ledger that could not write its log. Each is written to
    after the switch, after a rollback to `lazy` and after the switch again, and so is a tenant made during the
    rollback: every write is stored at the first attempt, and every stream ends registered. With the ledger down
    from the switch on, streams that hold rows still take writes. A request stored before the switch and sent again
    after it is stored once.
- **`test/gateway/registration.e2e.test.ts` (4)**: from the bootstrap route on, through viz-control. A new tenant's
  first writes are stored at the first attempt; one made while viz-ingest has no such entrypoint is made all the
  same, refused once per stream or, once the alarm has asked again, not at all; a changed pool map.
- **`test/gateway/cost.e2e.test.ts` (1)**: what the call adds to the creation of a tenant, counted in workerd, with
  an R2 that answers at once and with one whose PUT takes 0.4 s. For its six streams: 127 rows written with the
  fast one (36 by the shards, 91 by the tenant's ledger, one for each alarm set included) and 145 with the slow one
  (54 and 91), since a shard sets its alarm for each question it asks; 31 and 73 calls and alarms in shards and
  ledger; 2 PUT and 6 LIST in R2, the ledger's start. The same in three runs. Control's own object does the same
  with the call and without. The test holds the rows below 35 a stream and the R2 operations below 11. What
  Cloudflare counted: `spikes/s27-registration/`.

**Mutants** (`node scripts/mutants.mjs registration`, on a GitHub runner, in a full copy of the checkout without
`.git` in which both unmutated files passed first): **8 of 8 killed.**

| Mutant | Caught by (the first tests the harness prints) |
|---|---|
| a shard takes a new stream's first write unregistered | "Remote Write: a new tenant control could not register", "OTLP metrics: a new tenant…" |
| a stream that holds rows waits for its registration too | "Remote Write: a tenant of the mode before, writing to a slot it never used" (its other slot, which holds rows, is then refused), "OTLP metrics: a tenant of the mode before…" |
| edge answers a registering refusal 429 | "Remote Write: a new tenant control could not register", "OTLP metrics: a new tenant…" |
| streams registered ahead for metrics only | "the first write of every sender on every path, to every slot of the tenant, is stored at the first attempt"; from the bootstrap on, "no first write of any path to any of its slots is refused…" |
| control does not ask for a new tenant | "no first write of any path to any of its slots is refused…" |
| a tenant is not made when viz-ingest has no such entrypoint | "created while viz-ingest has no such entrypoint: the creation succeeds…" |
| control does not ask before it publishes a changed map | "the first own map, then a raised spread: no first write to a slot the tenant gains is refused, on any path" |

### Wiring for the ledger's background log (2026-11-19)

The ledger now answers at its SQLite commit and logs to R2 in segments about 200 ms later
(`contracts/LEDGER-LOG.md`, D36), so a flush run that admits units usually ends
`awaitingLog` and the flush queue's retry is what tells the shard `recorded`. The script's
bindings did not change (the drain delay is the ledger's default). The tests that expected
one flush run to record changed with it, the way production gets there:

- `test/world.ts` `flushAll` and `drainLedger`: flush through the `Flush` entrypoint; while a
  run ends `awaitingLog`, run the ledger's drain (what its alarm does; inside the object, so a
  drain failing on a broken log is a result, not an unhandled rejection) and flush again, at
  most five times. `test/compaction.property.test.ts` and the hooked runs of `e2e.test.ts`
  use `flushSettled` (`flush/test/helpers.ts`), the same loop.
- `test/e2e.test.ts` `loggedUnits` reads the change log as segments (`decodeLedgerSegment`,
  each checked against its key) instead of one object per change; the concurrent-flush test
  settles the units the concurrent runs admitted before it asks a later run to find nothing.
- `test/triggers.test.ts`: the simulated queue redelivers a retried message at once, where
  the real one waits `retryDelaySeconds` (5 s at least); before a redelivery the drain of that
  tenant's ledger runs, as the wait would have let it. The idle test drains each ledger before
  each settling maintenance run (a removal is deletable once it is logged).
- The idle test then found a ledger alarm left behind after an explicit drain had written
  everything. AGENTS.md wants an alarm deleted when there is nothing to do; the ledger now
  does that (`ledger/test/segments.test.ts`, "a drain that writes everything deletes the
  alarm").

### Leftovers stop keeping the sweep due (review S-6 of `design/reviews/segment-log-and-compaction.md`)

`maintainTenant` used to keep the orphan sweep due for as long as the sweep kept any object
for a reason other than an unjudgeable name, so a leftover that only the ledger or a shard
could ever settle (a flush file of a unit that will never be reported, a stream the ledger
never saw) woke an idle tenant's ledger and listed its prefix every day for ever. Now the
sweep stays due only while the youngest such object (`OrphanResult.waitingSince`, janitor) is
younger than `stalledAfterMs` (default seven days); after that only a write makes it due
again. `test/cron.test.ts`, "review S-6": failed before the change (the marker kept
`sweep: true`), passes after; the leftover is kept, never deleted.

`scripts/mutants.mjs`: six patterns for ledger, shard and edge code no longer matched the code
after refactors (they would have printed NOT APPLIED) and were updated on 2026-11-19: the
pending marker never removed, the series window saved on every append, a rebuilt ledger
forgetting precedence, `expire` and `replace` recording no tombstone, an unreadable limits
record meaning no limit. Run again on a copy of the tree in a scratch directory
(2026-11-19): all six **killed**, four through this script (shard trigger and series tests,
the ledger's precedence test, edge's limit test) and the two tombstone mutants against
`ledger/test/tombstone.test.ts` ("replace and expire record what they removed…"), because in
the copy the janitor suite could not import control's golden file (its baseline failed there,
so it could not judge them). With them, the `trigger` part's six sweep mutants, including a
new one for S-6 ("a leftover that waits on the ledger keeps the sweep due for ever", killed by
`cron.test.ts` "review S-6"): 6 of 6 killed.

### The intermittent S-6 failure was the test's assumption (fixed 2026-11-19)

`test/cron.test.ts` "review S-6 … it is kept, never deleted" failed now and then (reported as one
run in five; see "Through the gateway", Run). **Reproduced**: `npx vitest run test/cron.test.ts
--maxWorkers=2`, 50 runs: **2 failed**, 0 of 30 at the machine's load and 2 of 20 pinned to one
core (`taskset -c 3`), both `TypeError: Cannot read properties of null (reading 'incarnation')`
at `(await shard(s0).describe(t.name))!.incarnation`.

**Cause**: not timing, shared state, KV's per-key rate or a product race. The test named its
leftover after the pool's first shard (`sim.shards[0]`) and assumed the tenant's data had reached
it. `slotFor` (rendezvous hashing over the tenant's name and each series' job and instance) picks
each series' shard, and the sim builds the tenant's name from `Date.now()`. The four series
`ingest(…, rng(9), 4, …)` sends (1, 5, 0 and 4, four distinct routing keys) all go to the second
shard for about one name in sixteen: **6.5% of 20,000 names** (computed in Node with
`shard/src/pool.ts` `slotFor`, the sim's name pattern and the test's series). The first shard then
has no stream of the tenant, `describe` answers null and the ledger has no watermark for it.
Load does not change that probability. 2 failures in 50 runs is within it.
**Deterministic reproduction** (a scratch copy of the test, not committed, that creates sims
until the routing is the one wanted): with none of the four series on the first shard, **4 of 4
failed** with that `TypeError`; with some on it, 4 of 4 passed.

**Fix** (the test only): the leftover continues a stream the ledger has logged for the tenant,
on whichever of the pool's shards it is, and the test asserts that there is one. No assertion
was weakened and no wait was added. **After**: the same 50 runs (30 at load, 20 pinned):
**0 failed** (0 of 30, 0 of 20). 50 runs alone cannot rule out a 6.5% failure (that rate passes 50
runs about 3% of the time), so the routing that failed was also forced: the scratch variant
passed 5 of 5 under both routings.

**Mutants** (in a scratch copy of the tree, each source restored and compared afterwards;
against `test/cron.test.ts` and against the scratch variant under both routings):

| Mutant | Killed by |
|---|---|
| S-6: a leftover that waits on the ledger keeps the sweep due for ever (`stack/src/maintain.ts`, `scripts/mutants.mjs`) | "review S-6", in `cron.test.ts` and under both routings |
| a flush file one unit above the logged watermark is judged dead and deleted (`janitor/src/janitor.ts` `flushFileState`) | "review S-6", in `cron.test.ts` and under both routings |
| the test's fix reverted (the leftover named after `sim.shards[0]`) | the scratch variant with no series on the first shard (4 of 4 failed) |

### Triggers (`test/auto.test.ts`, `test/triggers.test.ts`)

- **Nobody calls flush**: with small `sealBytes`, two tenants' Remote Write and OTLP
  requests seal inside `append`; the test then only waits. The simulated Queue delivers to
  the script's `queue` handler, files appear in each ledger, every sealed segment is
  recorded, the rows read back exactly, and each tenant has a maintenance marker.
- A seal → flush → maintenance chain through the script's own queue handler: files merged,
  query result unchanged, the merged inputs waiting for their grace, the marker's `due`
  equal to the run's `nextDueAt` and in the future; the cron does not enqueue the tenant
  before that time and does at it.
- A failing maintenance run is retried by one message of its group; a run that stopped at
  its step limit sends a follow-up; junk is dead-lettered; dead letters of a `-dlq` queue
  are written where `listDeadLetters` finds them.
- A tenant whose data has all expired and been deleted loses its marker.
- **Idle**: after three tenants' work is consumed and housekeeping alarms have run, the
  first cron asks each of the two shards once (they remove their markers). Each tenant's
  remaining time-driven work then runs once (a policy clock two days ahead: hours quiet,
  the day closed and merged to level 2, the inputs past their grace, one orphan sweep), and
  its marker then says exactly "the day your oldest data expires" (31 days after it, at the
  default policy) with no sweep needed. **168 hourly crons (a simulated week) make 0
  Durable Object calls and send 0 messages** (namespaces and queues wrapped in counters),
  no shard or ledger has an alarm, no pending marker is left, and the cron at the first
  expiry date enqueues exactly the tenants due then.
- **The orphan sweep's flag**: a flush's maintenance message says `wrote` and the run sweeps;
  the next run, with nothing written, does not list the prefix; a run whose merge crashes
  marks the sweep as needed before it fails, and the next run sweeps; a flush whose message
  is lost leaves the flag in the marker.
- `noteFlushed` still asks for a run when KV refuses the marker, and that run still sweeps
  (the message carries `wrote`).

### Compaction preserves the rows, I8 (`test/compaction.property.test.ts`)

Eight seeded runs of 40 operations on a tenant whose data spans four UTC days: ingest
(with repeats of samples already sent), seal and flush, one or two concurrent compaction
steps under random policies and policy clocks (so open hours, closed days and budgets are
taken in every order), and a retention expire injected between a step's plan and its
`replace` or between its PUTs and its `replace`. After every step the query result must
be unchanged: the same lines, the same row count, and the same checksum (wrapping sum of
timestamps, XOR of value bits); a merge's output never has more rows than its inputs.
With an expire in the middle the result must be the model minus the expired days and no
file of an expired day may be live. Last run: 8 of 8 pass; per seed 10–16 merges, 1–3
conflicts, 2–5 expires, 149–383 rows.

### The latest write wins (`test/precedence.property.test.ts`)

Found by the query Worker's engineer and fixed here (`contracts/ledger.ts` `LiveFile`,
`DECISIONS.md` D22): which file wins a duplicate `(series, ts)` used to be key order, and
keys sort as text. Six seeded runs of 70 operations on one tenant over two shards: writes
of 1–4 keys from a pool of 48 `(series, ts)` (six series, eight times over two days) with
values never used before, mostly each in its own segment; flushes; one or two compaction
steps at once under random policies, budgets and clocks (open hours, closed days); and
discards, so a key's rows move between tail, flush files and outputs. After every step a
query must return each key's LAST acknowledged value, plus every `checkTenant` invariant.
Last run: 6 of 6 pass; per seed 76–112 writes, 39–69 of them rewrites, streams reaching
sequence 22–43 (past the tenth, where text order and sequence order part), 28–38 merges,
0–4 conflicts. Restoring key order in `plan`, merging in key order, or giving an output the
newest precedence each fails it.

**What `query/` should change now** (not edited here): drop `byPrecedence` and read
`Plan.files` in the order given, or sort by `LiveFile.precedence`. Its rule "compaction
outputs first" is wrong under the new contract: a flush file of a neighbouring hour can be
older than an overlapping output and must lose to it. `query/test/leaves.test.ts` line 113
asserts that the ledger lists the 11th flush before the 2nd; it now lists them in
precedence order, so that assertion fails and should be inverted. Of its "needed changes"
3–5: nothing built here makes tail paging or filtering (3) or reading a stream without its
incarnation (4) harder; one `plan` call for both tables (5) is no harder, but note that a
pair's samples and series files differ in precedence by their position in the unit, so a
combined answer should keep one list per table.

### Soak (`test/soak.test.ts`)

Three tenants sharing two shards; data over four UTC days (retention two days). Each step
is one random operation: ingest through the edge; seal by hand; the shard's alarm (age
seal, discard, fingerprint expiry); delivery of a random batch from the flush queue, one
message sometimes twice, with crashes injected after PUT, after `addUnit` or after
`recorded` in 30% of some deliveries; the flush sweep; delivery from the maintenance queue
(15% of runs fail); a compaction step alone, sometimes two at once, sometimes crashing
after its PUTs; retention with a compaction step running across it; purge; orphan sweep;
eviction of a shard or a ledger; the ledger's log broken, then healed; a reader that
takes a plan, lets four compaction steps, a purge and an orphan sweep run, and then reads
the files of its old plan.

Checked after every step for the tenants it touched, and for all tenants every 20 steps
(`checkTenant`): a query returns exactly the model (no acknowledged row lost, none twice,
none invented); every row belongs to the tenant; every samples file is listed with its
series file; every tombstone younger than the grace still has its object; and the ledger's
live set is exactly what it references: every live key is an object of the listed size, no
key is both live and tombstoned, and every other object under the tenant's prefix is
tombstoned (the janitor's) or has a name the orphan sweep can judge (nothing leaked). Checked at each deletion: a purged key had a tombstone, older than the grace
and with a logged removal; an orphan was unreferenced, old enough, and (a flush file)
below its stream's logged watermark. At the end, after flushing, compacting and expiring
everything, waiting out the graces and for each ledger to log its removals (by its own
drain), and deleting: the objects in R2 are exactly the ledger's live set, all level 2, no
tombstone and no pending segment left.

**Result.** Last run (`npm run soak`, seed 20261118, on the final code: file precedence and
the stricter per-step check of the live set): 3,000 steps, **every invariant held at every
step**; 220 s; peak memory 1,010 MB for the whole process tree, 582 MB for the largest
process (sampled every 3 s). 898 acknowledged requests (and 200 repeats of samples already
sent), 244 segments admitted through 1,168 delivered flush messages (125 retried after
injected failures), 413 merges (309 in maintenance runs, 104 in direct steps), 16
conflicts, 27 crashed steps, 1,502 files expired, 3,872 objects purged, 20 orphans deleted,
98 evictions, 54 ledger-log outages, 62 old-plan readers verified, 0 dead letters; at the
end each tenant's R2 prefix is exactly its ledger's live set, all level 2. Two earlier
3,000-step runs in this review (before the precedence change) also held, as did the
previous engineer's three. `npm test` runs 400 steps (about 20 s).

**Run of 2026-11-19** (after the write-path review's fixes: D30's compaction-output rule, F12,
F15, R-7, R-11(b)/(c), R-12; the ledger draining its log in the background at its default
200 ms; run alone among this engineer's jobs, on a machine loaded by others, load average
about 11 on 4 cores): `SOAK_STEPS=3000 npx vitest run --maxWorkers=1 test/soak.test.ts`, seed
20261118: 3,000 steps, **every invariant held at every step**; 666 s; peak memory 1,004 MB for
the whole process tree, 568 MB for the largest process (sampled every 3 s). 901 acknowledged
requests (193 repeats), 584 segments admitted through 1,297 delivered flush messages (508
retried, injected failures and `awaiting_log`), 510 merges, 15 conflicts and 32 more under a
concurrent retention, 30 crashed steps, 3,440 files expired, 8,508 objects purged, 134 orphans
deleted (each checked against its rule when deleted, compaction outputs against D30's inputs
rule), 100 evictions, 57 ledger-log outages, 59 old-plan readers verified, 0 dead letters.

**Run of 2026-11-19, final code of the storage-path work** (the segment-log review's fixes:
the stuck and self-healing log, the state limit, checkpoints by log volume, no empty start over
data, the stalled-leftover rule; early refusal and group commit; the name rule; run alone among
this engineer's jobs, machine load average 12–14 from others):
`SOAK_STEPS=3000 npx vitest run --maxWorkers=1 test/soak.test.ts`, seed 20261118: 3,000
steps, **every invariant held at every step**; 367 s; peak memory 996 MB for the process tree
and 563 MB for the largest process (sampled every 3 s, threads not counted twice). 881
acknowledged requests (180 repeats), 586 segments admitted through 1,427 delivered flush
messages (535 retried), 391 merges, 4 conflicts and 12 more under a concurrent retention, 26
crashed steps, 1,724 files expired, 5,214 objects purged, 66 orphans deleted, 106 evictions,
58 ledger-log outages, 60 old-plan readers verified, 0 dead letters. An earlier 3,000-step run
the same night, before the review's fixes, also held (228 s); its memory figure for the whole
tree was wrong (the sampler summed threads) and is not reported.

**What failed during development.** In this review, one 3,000-step run passed every
step and then failed its final sanity check that every tenant still has rows: a maintenance
run with a policy clock three days ahead had expired all of one tenant's data after its
last request. That is allowed; the end phase now sends one request per tenant first, so
the end-state checks always run on data. Earlier, one soak run stopped at step 1,441: "deleted inside
the grace: 1499 ms, expected ≥ 1500". That was the test's clock, not the janitor: the
test took its timestamp before calling `purgeTenant`, the ledger judged the age a
millisecond later. The check now uses the time after the call. No invariant failure
caused by the code under test was seen in the soak or the property test; the bugs found
while building were caught earlier, by the unit suites (a tombstone's time differing by
1 ms from its logged change after a rebuild; a native ABI test crashing on a 32-bit
pointer field).

### The end phase judged the end state before the ledger had logged (fixed 2026-11-19)

**Symptom.** The soak at its default length and seed failed now and then at its end-state
check `expect(state.objects).toEqual(state.live.map((f) => f.key).sort())`: R2 still held
objects the ledger no longer listed (level-0 flush files of two days, a level-2 file; 26
objects against 4 live in CI, 28 against 6 locally). The same commit passed one CI run and
failed another.

**Cause: a test bug.** The soak breaks a ledger's log now and then. While it is broken every
drain fails and the ledger backs off (1 s doubling to 60 s, `contracts/LEDGER-LOG.md`). The
soak heals it by hand (`healLedgerLog`, then `drain()`): the explicit drain writes everything,
but the backoff stays until it ends, and only then does the ledger drain its next commits (its
alarm is set at the end of the backoff). A log that recovers by itself leaves the same window:
the ledger cannot know R2 is back until it tries again. When a tenant's outage came late in a
run, the end phase committed its expiry and merges inside that backoff, slept for the graces
(3.2 s) and purged. `deletable` refuses a tombstone whose removal is not logged (contract rule
1), so those removals' objects stayed, and the end state was judged before the ledger got to
log them. Nothing was deleted that should not have been, and nothing is stuck: the ledger logs
them when the backoff ends, and in production a maintenance run whose purge left
`waiting > 0` comes back after max(grace, 60 s) (`src/maintain.ts`).

**Evidence** (a scratch copy with read-only probes of the ledger's backoff, alarm and outbox,
and every leftover key classified by the gate that kept it; main's code, and the same on the
development branch's):

- A natural failure (seed 6, 400 steps; the soak is not deterministic for a seed, since
  timing changes which operations run): one tenant's log broken at step 365 and healed only
  by the end phase's `quiesce`. At the end phase's last commit the ledger still had 4
  failures, `lastError` "injected R2 failure" and its alarm 3,969 ms ahead; at the purge,
  3.3 s later, version 111 was still in the outbox and the alarm 666 ms away. All 6 leftover
  objects were tombstones of version 111 (the last merge), 3,340 ms old (grace 1,500 ms), not
  logged. The other tenants had no backoff and nothing left.
- The same condition forced (scratch only: just before the end phase, every tenant's log
  broken, the ledger's alarm run until it backs off 16 s, then healed by hand): 5 of 5 runs
  failed, the first with exactly "expected [ …(28) ] to deeply equal [ …(6) ]". 246 leftover
  objects in 15 tenant ends (192 level 0, 8 level 1, 46 level 2), **every one a tombstone
  whose removal was not logged at the purge**; the orphan sweep judged none of them (it leaves
  tombstoned keys to the purge), and every ledger's alarm was set about 12 s ahead, at the end
  of its backoff.
- On the development branch's code, forced the same way: 3 of 3 runs failed, 202 leftover
  objects, every one an unlogged tombstone.
- Not the cause, in every failing run examined here: an undelivered alarm (it was set, at the
  end of the backoff, and not yet due); the compaction-output rule (D30) or F15 (no leftover
  was unreferenced, so the orphan sweep had nothing to judge; the level-2 leftovers were
  tombstoned files, refused by the purge's rule like the rest). The CI and local failures were
  not instrumented; their leftovers match this pattern.

**Fix: the end phase waits for the real condition.** It moved to `test/settle.ts`, shared
with its regression test. After the graces it waits until each tenant's ledger has logged
everything it committed (`outboxDepth() === 0`), by the ledger's own drain (no `drain()`
call), as an operator or the next maintenance run would; then it purges and sweeps exactly as
before. The wait is bounded at 75 s (the longest backoff is 60 s): a ledger that does not
drain by then fails the soak with its `logStatus`. No sleep was lengthened and no check in
purge or orphans changed; in a run without a late outage the wait is zero. The soak's summary
line counts the tenants that waited and for how long. In the same change the soak's eviction
step leaves alone an object that has not run yet (seed 10 failed at step 0 with "Cannot evict
Durable Object: it is not currently running"; a test bug unrelated to the end phase).

**Regression test** (`test/settle.test.ts`): one tenant, two flushed requests, then the
outage (log broken while a flush commits, the ledger's alarm run until the drain backs off for
16 s), healed by hand; then the end phase, with a check that when the graces have passed its
removals are still unlogged (the failing timing, asserted, so a slow machine cannot turn the
test into one that proves nothing).

**Runs** (each one `SOAK_STEPS=400 npx vitest run --maxWorkers=1 test/soak.test.ts`, one at
a time, measured here on a machine shared with other engineers' jobs, load average 6–15). A
natural failure needs a tenant's outage late in a run, so it is rare here; "outage forced"
is the same soak with, in a scratch copy only, every tenant's log broken until its ledger backs
off 16 s and then healed by hand just before the end phase: the same workload with and without
the fix.

| Code | Workload | Runs | Failed |
|---|---|---|---|
| main, before | default seed (5 of them pinned to one CPU) | 15 | 0 |
| main, before | seed 6 | 5 | 0 |
| main, before, with read-only probes | default seed; seeds 1–10 once each | 7; 10 | 0; 2 (seed 6: this failure; seed 10: the eviction) |
| main, before | outage forced, default seed | 5 | **5** (first: "expected [ …(28) ] to deeply equal [ …(6) ]") |
| main, after | default seed; seeds 1–10 once each | 12; 10 | 0; 0 |
| main, after | outage forced, default seed | 10 | **0** (each end phase waited about 12.4 s for the logs) |
| dev, before | default seed; seeds 1–6 and 10 once each | 8; 7 | 0; 2 (seed 5: this failure, "expected [ …(12) ] to deeply equal [ …(6) ]"; seed 10: the eviction) |
| dev, before, with probes | outage forced, default seed | 3 | **3** (202 leftover objects, every one an unlogged tombstone) |
| dev, after | default seed; seeds 1–6 and 10 once each | 10; 7 | 0; 0 |
| dev, after | outage forced, default seed | 5 | **0** (each end phase waited about 12.3–12.6 s) |

In the natural runs after the fix no end phase happened to find a ledger backing off (the
summary line's `end:` counts were absent), so those runs show that nothing else broke; the
forced runs show the fix.

**Mutants** (each in a scratch copy, never in this tree):

| Mutant | Caught by |
|---|---|
| The end phase does not wait for the logs (the `awaitLogged` call removed) | `test/settle.test.ts`, at the end-state check, "expected [ …(10) ] to deeply equal [ …(2) ]": 3 of 3 runs on main's code, 3 of 3 on the development branch's |
| The ledger sets no alarm for a commit made during a backoff (main's `scheduleDrain` returns early), so a tenant whose drain backs off never drains by itself: the product bug this could have been | `test/settle.test.ts`: "ledger did not log its changes within 75000 ms" with its `logStatus` (`alarmAt: null`, `pending: 1`) |
| The ledger sets no alarm for the last commits at all (`afterCommit` without `scheduleDrain`) | `test/settle.test.ts`, already while setting up the outage (no alarm to run) |

The regression test passes on the fixed code in about 20 s (it waits out the backoff): 3 of 3
runs on main's code, 3 of 3 on the development branch's. "main" is main's stack, ledger,
janitor, compact and flush; "dev" is the development branch's (ledger checkpoints in parts,
D47), whose soak, `test/sim.ts` and end phase are the same files.

### Mutation checks (`node scripts/mutants.mjs all`)

**What goes wrong (D113, points 1 to 14; 2027-01-01)**, `node scripts/mutants.mjs failures`, on a copy outside git whose unmutated tests passed: **105 of 105
killed**, two of them only after a test was added: a retention record that cannot be read was said by every run (`test/say.test.ts`), and a merge with a file that is not in R2 left the
earlier notes on the other files (`compact/test/failed.test.ts`). Ten came with the review (`design/reviews/d113-storage-rest.md`): whose retention record cannot be
read left out of the cron's line or of the run's, or said to be over by a run that did not judge it; R2's error number taken from any text; a dead letter's tenant that is no
tenant id; a field that every object has; a setting that the health check passes over.

Each mutant is one text replacement in the source, run against the suite that should
notice, and restored. Last run, on the final code of this review: **73 of 73 killed**
(trigger 18, compaction 13, precedence 9, deletion 17, limit 16), each by a named failing
test (cargo failures are now reported by test name). The previous engineer's 57 were also
re-run unchanged before this review's changes: 57 of 57. `flush/scripts/mutants.mjs`: 18 of
18 on the final code; `edge/scripts/mutants.mjs`: 35 of 35.

**Run of 2026-11-19, compaction of spans and logs.** A part `signals` (7 mutants of
`compact/src/compact.ts`: an output deleted by its own step on a conflict or after its PUT, a
closed day's spans merged across hours, a spans output keyed without its hour, outputs without
their inputs record, a spans record accepting another hour's files, inputs merged in key order).
On a copy of the components in a scratch area, `MUTANT_FILES=compact/ node scripts/mutants.mjs
all`: **27 of 27 killed** (signals 7, compaction 11, precedence 3, review 6); the
pattern of "R-2: inputs outside the output's tenant and day are accepted" was updated for the
rewritten reader (it printed NOT APPLIED first). Details: compact/README.md.

**Run of 2026-11-19 (the write-path review's fixes in compact, janitor, flush and this
script's cron and maintenance).** On a copy of the tree in a scratch area (the script refuses a
git checkout), `MUTANT_FILES=compact/,janitor/,flush/,stack/ node scripts/mutants.mjs all`:
**74 of 74 killed** (trigger 12, compaction 11, precedence 3, deletion 10, review 38), every
one by a named test. Baseline first: every suite the mutants run was green unmutated on that
copy. The 36 mutants in `shard/`, `ledger/`, `edge/` and `engine/` were not run (their owners').
Two patterns were updated for code that had changed (series files not expired: one `expire`
for both tables; retention one day short: `retentionCutoffDay`), and two F12 mutants added.
`flush/scripts/mutants.mjs`, same copy: 20 of 20. Since D30 two rows of the table below read
differently: a conflicted step's outputs being left behind is intended, and the mutant is "a
conflicted step deletes its outputs" (killed by compact: conflict); "a compaction output is an
orphan as soon as a flush file would be" is now "a compaction output's age floor is only the
flush files' grace" (killed by janitor: true orphans).

**Check mode, and anchors re-fitted after D63 and M-5 (2026-11-19).** `node scripts/mutants.mjs
--check [part] [name]` applies nothing and runs no test: it lists every mutant whose pattern
is not in its file (NOT APPLIED) or is there more than once (AMBIGUOUS: only the first is
mutated), and exits 1 if any does not apply. It writes nothing, so it may run in the
checkout. On the tree of 2026-11-19 it found 7 of 141 that no longer applied, all since the
ledger's SQLite rebuild, D61's logged incarnation and D63's per-signal retention; each was
re-anchored to the code that now holds the same property:

| Mutant | Now mutates | Killed by (on a scratch copy) |
|---|---|---|
| precedence: a rebuilt ledger forgets precedence | `applyLogged` loads every replayed file with precedence 0 | ledger `precedence.test.ts`: "keeps precedence across a rebuild from the log, also from a log written before precedence existed" |
| deletion: the orphan sweep ignores pending units | `flushFileState`: every file not of an older incarnation is dead | janitor `janitor.test.ts`: "never deletes the files of a unit that is written but not yet admitted, and they become live", "judges a pending unit by the LOGGED watermark, not the committed one" |
| deletion: the orphan sweep takes an unknown stream for a dead one | `flushFileState`: no stream means dead | janitor `janitor.test.ts`: "never deletes the files of a unit that is written but not yet admitted, and they become live" |
| deletion: the orphan sweep judges by the committed watermark | `loggedStreams` reads `watermark` as `logged` | janitor `janitor.test.ts`: "never deletes while the removal is committed but not logged, whatever the grace", "judges a pending unit by the LOGGED watermark, not the committed one" |
| deletion: series files are not expired | the metric `expire` names `metric_samples` only | janitor `janitor.test.ts`: "an unreadable record refuses the whole run for that tenant and says why; a fixed one is applied", "expires whole days past the policy from both tables, and touches no object" |
| deletion: retention keeps one day too few | `cutoffDay` keeps `days - 1` (every table's cutoff) | janitor `signals.test.ts`: "the metric tables and the readable signal expire; …", "both signal fields unreadable: the metric tables still expire, …" |
| review: F15, a newer incarnation counts before its registration is logged | `flushFileState`: `newer` is any higher incarnation | janitor `janitor.test.ts`: "spec F15: … worker 2 adopts worker 1's file; a newer incarnation registers unlogged; the sweep runs; a rebuild rolls it back" |

These 7 and the base-pool mutant retargeted to `shard/src/pool.ts` ("edge: a base pool ending
in /logs is accepted", killed by `test/gateway/gateway.e2e.test.ts` "a base pool ending in
/traces or /logs … is refused by viz-ingest and by viz-query, through the gateway …") were run
on a copy of the tree in a scratch area: **8 of 8 killed**, after the copy's unmutated suites
they use passed (ledger precedence 5 of 5, janitor 33 of 33, gateway 4 of 4); the other 133
were not run. The 7 AMBIGUOUS entries (compaction and review mutants of `compact/src/compact.ts`,
whose metric and signal steps share lines, and "a live key is deletable") mutate their first
match, which is the metric step's or `deletable`'s: the code they were written for.

| Part | Mutant (review part) | Killed by |
|---|---|---|
| review | R-1: an unreadable retention record falls back to the default | janitor: retention policy |
| review | R-1: no record is refused instead of meaning the default | janitor: retention policy |
| review | R-1: a retention record of an unknown version is read | janitor: retention policy |
| review | R-1: a refusal is not written to the marker | stack golden: queue.maint and kv.maint-marker |
| review | R-1: a refused tenant is not looked at again within the hour | stack golden: same |
| review | **R-2/F13: the sweep ignores a compaction output's inputs (age only)** | compact: conflict (the sweep deletes the outputs while the expired inputs remain) |
| review | R-2: a tombstoned input whose object is still there counts as gone | compact: conflict |
| review | R-2: a live input whose object is missing counts as gone | janitor: a live input whose object is missing |
| review | R-2: the inputs record is not checked against the key | compact golden: reader refusals |
| review | R-2: an inputs record of an unknown version is read | janitor golden: a newer record keeps the object |
| review | R-2: inputs outside the output's tenant and day are accepted | compact golden: reader refusals |
| review | R-2: outputs are written without their inputs record | compact: conflict |
| review | F14: a `replace` answer this code does not know is taken for a conflict | compact: fails closed on an unknown answer |
| review | **F15: a newer incarnation counts before its registration is logged** | janitor: spec F15 |
| review | **F12: flush reads a segment unbound to its incarnation and range** | flush: spec F12 |
| review | F12: a refused bound read is not reported as an incarnation change | flush: spec F12 |
| review | **R-7: one shard that throws stops the flush sweep** | stack cron: shards before and after a failing one |
| review | R-7: the maintenance sweep waits on the flush sweep | stack cron: a listing that fails stops only its own sweep |
| review | R-7: no bound on the shards asked per cron | stack cron: at most maxShards per cron |
| review | R-7: the window of shards never moves on | stack cron: same |
| review | **R-11(b): maintenance after every run, changed or not** | flush consumer: a duplicate delivery asks for nothing |
| review | R-11(b): a redelivery after a failed request does not ask again | flush consumer: a redelivery asks again |
| review | R-11(b): a run that admitted something and then stopped does not ask | flush consumer: a run that admitted and stopped still asks |
| review | R-11(b): a flush never reports a change | flush consumer: onFlushed after a run that changed something |
| review | **R-11(c): the marker write is not retried** | stack cron: two runs that finish together both succeed |
| review | R-11(c): an unchanged marker is written again | stack cron: an unchanged marker is not written |
| review | **R-12: one dead-letter object per message** | flush consumer: ONE object for the whole batch |
| review | R-12: a batch whose dead-letter write failed is acknowledged | flush consumer: every message retried |
| review | versions: a flush message of an unknown version is flushed / is dead-lettered (2) | flush consumer: v absent or 1 is flushed, any other retried |
| review | versions: a maintenance message of an unknown version is run | stack cron: v absent or 1 runs, any other retried |
| review | versions: a marker of an unknown version is acted on by the run / by the cron (2) | stack golden: reader refusals |
| review | versions: a dead-letter object of an unknown version is read as version 1 | flush golden: r2.dead-letters |
| review | encoding: the flush message, the marker lose their version; `inputs16` with another separator; a flush key with nine hex digits (4) | the golden test of each format |

| Part | Mutant | Killed by |
|---|---|---|
| trigger | a seal writes no notification | shard: announces once on size |
| trigger | a notification that could not be sent is dropped | shard: unsent notification kept and retried across eviction |
| trigger | a seal on age (alarm) is not announced | shard: announces on age |
| trigger | the shard never removes its pending marker | shard: marker life |
| trigger | the pending marker is not written at a seal | shard: marker life |
| trigger | `pendingTenants` lists recorded segments too | shard: pending tenants |
| trigger | **the sweep enqueues when idle** (asks every shard of every pool map) | stack: idle deployment, zero wakes |
| trigger | the sweep ignores how long a segment has been pending | flush: sweep, "and only those" |
| trigger | a failed flush is acknowledged | flush: retries one message when the run throws |
| trigger | admitted-but-unlogged is acknowledged as done | flush: retries while not logged |
| trigger | every message of a failed group is retried | flush: retries ONE message |
| trigger | junk is acknowledged without a dead letter | flush: dead letters |
| trigger | the cron enqueues tenants that are not due | stack: seal → flush → maintenance |
| trigger | a flush does not ask for maintenance | stack: seal → flush → maintenance |
| trigger | the orphan sweep stays due after a sweep that found nothing (idle tenants wake daily) | stack: idle deployment, a week of crons; a tenant whose data has all expired loses its marker |
| trigger | the maintenance message after a flush does not say it wrote | stack: the orphan sweep runs only while objects may have been written |
| trigger | the marker written after a flush does not say the sweep is needed | stack: same (the lost-message case) |
| trigger | a merge that crashed does not mark the orphan sweep as needed | stack: same (the crashed-merge case) |
| compaction | **samples and series swapped in two replaces (not paired)** | compact: one replace for both tables |
| compaction | series inputs left live after the merge | compact: ledger lists exactly the pair |
| compaction | the series file is not merged (first input reused) | stack: I8 property, all seeds |
| compaction | only the first two sample inputs are merged (rows lost) | stack: I8 property, all seeds |
| compaction | outputs of a conflicted merge are left behind | compact: conflict |
| compaction | **a conflicted step deletes outputs an identical step made live and a later change removed** (within their grace) | compact: conflict after an identical step won |
| compaction | conflict reported as merged | compact: conflict |
| compaction | the step deadline is not checked before replace | compact: guards |
| compaction | the row-count check is dropped | compact: guards |
| compaction | a day is treated as closed before it ends | compact: policy |
| compaction | the budget on pairs per merge is ignored | compact: policy |
| compaction | output keys do not carry the content hash | compact: keys per the contract |
| compaction | the engine keeps the earlier input on a duplicate | engine/storage: `cargo test --test merge` |
| precedence | **`plan` lists files in key (text) order again** | stack: the latest write wins, all six seeds; ledger: precedence order |
| precedence | compaction merges its inputs in key order | stack: the latest write wins |
| precedence | a compaction output ranks as new instead of covering its inputs | stack: the latest write wins |
| precedence | the files of one unit all rank the same (no position) | ledger: precedence order |
| precedence | the ledger admits a merge that jumps over a file overlapping it | ledger: refuses a merge whose range would jump over a file |
| precedence | the policy picks groups that jump over a file overlapping them | compact: precedence policy |
| precedence | the policy ignores live files without a partner | compact: precedence policy |
| precedence | a rebuilt ledger forgets precedence | ledger: keeps precedence across a rebuild |
| precedence | (the same text-order mutant, through the ledger's own suite) | ledger: precedence order |
| deletion | **deletable before the removal is logged** | ledger: committed but not logged; janitor: same |
| deletion | deletable inside the grace | janitor: reader holding the old plan |
| deletion | a live key is deletable | ledger: a key that is live again |
| deletion | the janitor deletes every tombstone without asking | janitor: grace; not logged |
| deletion | expire / replace record no tombstone (2 mutants) | janitor: purge finds nothing to delete |
| deletion | **the orphan sweep ignores pending units** | janitor: pending unit (the race) |
| deletion | the orphan sweep takes an unknown stream for a dead one | janitor: first unit of a stream |
| deletion | the orphan sweep judges by the committed watermark | janitor: logged, not committed |
| deletion | the orphan sweep deletes live and tombstoned objects | janitor: several |
| deletion | a compaction output is an orphan as soon as a flush file would be | janitor: merge in flight; true orphans |
| deletion | series files are not expired | janitor: expires both tables |
| deletion | retention keeps one day too few | janitor: policy, expire |
| deletion | retention is due at every midnight (idle tenants wake daily) | stack: idle deployment, a week of crons |
| deletion | retention is due a day before the oldest day expires | stack: idle deployment (the marker names the expiry date) |
| deletion | an unreadable retention record means one day | janitor: policy |
| limit | **the limit refuses existing series** | shard: window; edge: Remote Write at the limit |
| limit | the limit is not enforced | shard: refuses the new ones that do not fit |
| limit | a refused batch is counted anyway | shard: same |
| limit | every new series is refused, not only those that do not fit | shard: same |
| limit | series ids are not checked against the batch header | shard: inconsistent request |
| limit | the window never forgets | shard: forgets after a whole window |
| limit | above the threshold nothing is known | shard: sketch mode, existing accepted |
| limit | the sketch estimate uses the wrong constant | shard: accuracy within 5% |
| limit | the series window is saved on every append | shard: saved from the alarm only |
| limit | edge does not leave the refused series out | edge: 7 samples written |
| limit | edge answers 204 although series were refused | edge: 429 |
| limit | edge sends the whole limit to every shard | edge: share |
| limit | an unreadable limits record means no limit | edge: default |
| limit | OTLP partial_success does not count the refused points | edge: OTLP |
| limit | edge sends no series ids | edge: nothing is metered |

Part 5 (series-id locality) changed no code: the decision keeps `series_id` as it is
(`DECISIONS.md` D19). Its mutation checks are the ones that pin that definition, re-run in
this review with `edge/scripts/mutants.mjs` (whole edge suite): labels not sorted;
empty-valued labels kept; the series id without the separator after a value; without the
carry between its 32-bit halves; labels sorted in JavaScript string order instead of UTF-8
bytes; plus `engine/storage`'s mutant 21 (id without the `0x00` separators, killed by the
Python-computed vector). The locality experiment itself refuses to report unless both
encodings return identical results and the locality ids do not collide.

### End to end, driven by hand (`test/e2e.test.ts`)

Each test builds its own world: two tenants (`tenant-a-…`, `tenant-b-…`) with API keys in
KV and the **same** pool map of two shards, so both tenants have a stream in both shard
objects. Each tenant sends one Remote Write request (snappy protobuf: 11 series spread over both
slots, a staleness marker, a NaN with a payload, `-0`, `Infinity`, a denormal, an
empty-valued label, and two series whose labels are byte-identical in both tenants) and one
OTLP/HTTP protobuf request (a gauge, a monotonic sum, a `NO_RECORDED_VALUE` point, a point
attribute named `job`). "Exactly the samples sent" means the sorted list of
`labels @ts =value-bits` strings returned equals the list built from the requests.

| Test | What it asserts |
|---|---|
| returns exactly what two tenants sent, before flush, after flush and after the shard discards | tail reads equal what was sent (all tail); sealing writes nothing; after flush the objects exist under keys matching `contracts/TABLES.md` with the content hash recomputed from their bytes, the incarnation and sequence range of their shard stream; each tenant's ledger lists exactly its own objects and none of the other's; the objects read on their own hold only that tenant's series; lake + empty tail and lake + the whole overlapping tail both equal what was sent (rows counted once); after the shards discard, lake only equals what was sent and a reader with the old watermark is refused |
| is read back identically by an independent Parquet reader (hyparquet) | hyparquet, running in the test, reads every samples file of tenant A: footer and decoded row counts equal `FileEntry.rows`; the wrapping sum of `ts`, the wrapping sum of `series_id` (FNV-1a computed in the test), the XOR of non-NaN value bits and the NaN count equal those of the samples sent; rows are sorted and unique; series files have canonical labels of this tenant only |
| two concurrent flushes of every stream leave no duplicate file and identical query results | 8 runs at once (2 per tenant and shard): no key listed twice, no orphan, one unit per stream, results unchanged, a later run rewrites nothing |
| converges after a failure between PUT and addUnit, and between addUnit and recorded | one stream fails at each point; queries stay exact in the half-done state (also with the overlapping tail); shards discard nothing; re-running converges with no object rewritten and no second unit |
| loses nothing when the shard and ledger objects are evicted mid-way, or when a ledger loses its storage | all four objects evicted after ingest, after seal, and between every two steps of every flush; then tenant A's ledger cannot log, admits units, loses its storage and rebuilds; tenant B is not held back; every row is still returned and the next flush re-admits |
| a retried Remote Write request, and the same samples batched differently, change no result | the identical request stores nothing (fingerprints); the same samples with a 600-byte batch cap and in reverse series order are stored again and are invisible: in the tail, after flush, retried again after the flush, flushed again (duplicates across two generations of files), and after discard |

`node tools/hyparquet_check.mjs` runs the second test, takes one produced file out of it and
reads it with hyparquet in Node. Last run: file of 31 rows, **4 of 4 checks agree** (footer
row count against the ledger's `rows`; decoded row count and wrapping sum of `ts` against
the shard's own batches for that segment; sort order).

The flush mutants (`flush/scripts/mutants.mjs --stack`) run against this suite killed 8 of
18 when it was written (see `flush/README.md`); that run was not repeated for this work.

## Traces and logs end to end (stage 2, 2026-11-19)

The write side of spans and log records, through this one script with `INGEST_SIGNALS` on:
OTLP traces (protobuf and JSON), OTLP logs and Loki push through edge → the shards of
`{pool}/traces` and `{pool}/logs` → seal → the flush queue → flush (`engine/wasm` ABI 3) →
`spans` + `trace_index` / `logs` files in R2 → the ledger, then retention, purge and the orphan
sweep (`janitor/`). Nothing of it runs with the flag off (the default).

**`test/signals.test.ts`** (in `npm test`):

- *End to end*: one tenant sends metrics, OTLP/JSON spans and logs from eight senders over four
  UTC days, OTLP/protobuf spans (edge's test-side protobuf writer) and a Loki push; before any
  flush a reader sees every span and record from the tails alone (read with `signals: [2]` /
  `[3]` and decoded by edge's test decoder), and a metric shard's read with `signals: [2, 3]` is
  empty; after flushing it sees exactly the same from files (hyparquet) and nothing pending.
  Every derived stream's unit holds `spans` and `trace_index` files, or `logs` files only; every
  key names its table, tenant, day, stream and the first 8 hex digits of its object's SHA-256,
  a spans key its hour with `[minTs, maxTs]` inside it; the `trace_index` rows count every span.
- *Flag off*: `/v1/traces`, `/v1/logs` and `/loki/api/v1/push` answer 404, no derived shard holds
  a stream for the tenant, the ledger names only the metric stream, and the same Remote Write
  request flushed for a tenant with the flag off and one with it on gives files of identical
  bytes.

**The soak with the flag on** (`test/soak.test.ts`, second run; the first is the metrics soak
exactly as before, its operations drawn from the same generator in the same order): every
tenant also registers its derived pools' slots (resent while edge answers 503 `registering`),
then sends OTLP spans and logs through edge in about 30% of the steps each, over four days; the
derived shards are sealed by hand, alarmed and evicted now and then; their seal notifications
go through the same flush queue with the same injected crashes, duplicates and retries;
retention expires them by `trace_days` 3 and `log_days` 1; purge and the orphan sweep judge
their objects. Every check (`checkTenant`, every 20 steps for all tenants and after each step
for those touched) also requires the reader to see exactly the model's spans and records, from
files and tails, every live signal file to be in R2 at its size under the tenant's prefix, and
nothing leaked; the end phase requires R2 to be exactly the ledger's live set (metric files at
level 2, signal files at level 0 until 2026-11-19; at level 2 since they are compacted, below)
with nothing pending in any shard.

**Flag off: the soak as before.** With `INGEST_SIGNALS` off no stage-2 code runs in the soak
(no signal model, no derived shards, no `rs` draws), its metric operations come from the same
generator in the same order, and its policy and checks are the old ones (`checkTenant` lists
every table's prefix, which holds nothing more for these tenants). The soak is not
deterministic for a seed (timing decides which operations run, "Known risks"), so "identical"
is shown two ways. Byte for byte where it is deterministic: the engine's metric outputs equal
the previous build's (`engine/wasm/tools/same_metrics.mjs`, 21 of 21), flush's golden files are
unchanged, and `test/signals.test.ts` flushes the same Remote Write request to identical bytes
with the flag off and on. And by distribution, 400 steps, seed 20261118, this machine at load
average 6–8, every run passing every invariant at every step:

| | Runs | Final rows per tenant | Acknowledged requests | Segments admitted | Files expired | Objects purged | Merges | Orphans deleted | Dead letters |
|---|---|---|---|---|---|---|---|---|---|
| the code before this change (a scratch copy of HEAD) | 5 | from [15, 15, 268] to [188, 178, 30] | 106–122 | 79–111 | 136–316 | 548–638 | 28–53 | 6–14 | 0 |
| this change, flag off | 4 | from [15, 44, 45] to [265, 206, 141] | 108–113 | 87–93 | 208–298 | 564–596 | 26–41 | 6–16 | 0 |

Flag on, the same seed (two runs: 85 s alone, and inside the full suite): 400 steps, every
invariant held; in the suite's run 104 traces and 123 logs requests acknowledged after the
warm-up (1–4 spans and 1–6 records each; the warm-up's 30 + 30 refusals were `registering`,
resent until logged), 118 segments admitted (metric and signal), 427 files expired, 813 objects
purged; at the end 37/74/62 spans and 16/21/44 log records left per tenant after retention, read
back exactly from files.

**The engines** (`node tools/signals_readback.mjs WORK SEED SCALE`): `edge/scripts/otel-corpus.mjs
--requests` writes an OTLP corpus (protobufjs- and JSON-encoded traces and logs, Loki push with
snappy, every attribute type, Unicode, retries, a 256 KiB line) with the expected rows computed
from its model; the corpus mode of `test/signals.test.ts` posts every request through edge in
workerd (shards sealing at 256 KiB, so duplicates cross units), flushes everything and prints
the ledger's live files; `tools/signals-readback` (Rust, a copy of `engine/storage/readback`
with its own flushing replaced by these files) reads them with viz-storage's readers, resolves
duplicates by the ledger's precedence, recomputes each unit's `trace_index`, and runs 30 TraceQL
and 18 LogQL queries through the engines' read seams (`SpanSource`; `LogSource` with fragment
pruning on and off) against the in-memory engines over the expected rows; then
`engine/storage/tools/otel_independent_check.py` reads the same files with PyArrow and DuckDB.

| Seed, scale | Requests | Units | Files | Spans, log rows | Rust checks | TraceQL identical | LogQL identical | trace_index merged: equal / over-count (cross-unit duplicates) / wrong | PyArrow + DuckDB checks |
|---|---|---|---|---|---|---|---|---|---|
| 1, 1 | 63 | 47 | 125 | 1,005, 2,675 | 19,094, **0 failed** | 60 of 60 (30 non-empty) | 36 of 36 (18 non-empty) | 128 / 22 / 0 | 139,513, **0 failed** |
| 2, 2 | 120 | 83 | 214 | 1,886, 6,115 | 40,893, **0 failed** | 60 of 60 (30) | 36 of 36 (18) | 248 / 52 / 0 | 284,107, **0 failed** |
| 3, 2 | 120 | 84 | 216 | 1,858, 5,691 | 38,219, **0 failed** | 60 of 60 (30) | 36 of 36 (17) | 256 / 44 / 0 | 272,096, **0 failed** |

(2026-11-19, PyArrow 26.0.1, DuckDB 2.0.0. A first run of each seed without the Python step gave
the same Rust results with 45, 77 and 81 units: how segments seal varies with timing.)
`trace_index` over-counts exactly the traces with a span retried into another unit, as
`contracts/TRACES.md` says. The tool builds with `cargo -j 2` into its own `target/`, deleted
after the run.

**Mutants** of stage 2 are listed in the READMEs of `shard/`, `flush/`, `ledger/` and
`janitor/`, each run on a scratch copy: 10 of 10 killed.

## Compaction of spans, trace_index and logs (2026-11-19)

compact/ now merges the span and log tables (compact/README.md, "Spans, trace_index and logs";
design/DECISIONS.md D68), through the same maintenance runs and the same step function the soak
already drives; nothing in `src/` changed. What changed here are the tests that see it:

- **The soak with `INGEST_SIGNALS` on** (`test/soak.test.ts`): its compaction steps (alone, two at
  once, crashing after their PUT, with retention between PUT and `replace`, inside maintenance
  runs with clocks hours and days ahead) now merge span and log files too, and every check
  (`checkTenant`, after each step for the tenants it touched and every 20 steps for all) requires
  the reader to see exactly the model's spans and records from merged files and tails; the
  old-plan reader also takes its plan of `spans`, `trace_index` and `logs` and, after four
  compaction steps, a purge and an orphan sweep, reads every file of that old plan to the same
  rows (hyparquet); the end requires every live file at level 2, spans under their hour named
  after it (`test/settle.ts`), and R2 to be exactly the live set. Its summary counts merges per
  table. Run 2026-11-19, 400 steps, seed 20261118, flag on, alone (61 s, load average 4 to 6):
  every invariant at every step; 47 merges of spans, 27 of trace_index, 6 of logs (maintenance
  and direct steps), 2 crashed steps, 1 conflict, 3 retention-during-step conflicts, 5 old-plan
  readers verified (span and log files included), 7 orphans deleted, 1,047 objects purged, 0 dead
  letters. Then, flag on, on the final code: **1,500 steps**, seed 20261118 (311 s at load average
  10 to 15): every invariant; 182 merges of spans, 95 of trace_index, 19 of logs, 15 crashed steps,
  3 retention-during-step conflicts, 39 old-plan readers verified, 26 orphans deleted, 4,110
  objects purged, 0 dead letters; **400 steps, seed 7** (105 s): every invariant; 33, 23 and 7
  merges, 8 crashed steps, 7 old-plan readers verified, 0 dead letters. The whole suite on the
  final code (`npx vitest run --maxWorkers=2`, both soaks of 400 steps included): **50 passed,
  1 skipped** (the corpus mode, which needs a corpus), 11 files; the gateway script
  (`-c vitest.gateway.config.ts`): 4 of 4; `tsc --noEmit` clean.
- **Through the engines, before and after** (`test/signals.test.ts` corpus mode and
  `tools/signals_readback.mjs`): after the flushed files are exported, the same test compacts the
  tenant to the end (every day closed: `compactTenant` until it is idle) and exports the live
  files again; `tools/signals-readback` checks the second export as the first (every row equal to
  the expected one, duplicates resolved by precedence; TraceQL and LogQL over the files equal to
  the in-memory engines), compares every answer with the one over the flushed files, and runs the
  LogQL queries a third way, with row groups skipped by the outputs' token filters (four queries
  were added whose literals imply tokens: `|= "error: connection refused"`, `|= "level=error msg="`,
  `|= " starting worker"`, a `count_over_time` of `|= " status=500 "`). Results, 2026-11-19:

  | Seed, scale | Flushed files (units) | After compaction | TraceQL before = after | LogQL before = after | Merged fragments differing | Checks, failures |
  |---|---|---|---|---|---|---|
  | 1, 2 | 223 (84) | 8 files, all level 2, 32 merges | 30 of 30 | 22 of 22 | 0 of 300 traces | 76,148, 0 |
  | 2, 3 | 319 (124) | 8 files, 48 merges | 30 of 30 | 22 of 22 | 0 of 450 | 114,340, 0 |
  | 3, 3 | 301 (115) | 8 files, 46 merges | 30 of 30 | 22 of 22 | 0 of 450 | 111,208, 0 |

  Against the in-memory engines, after compaction: TraceQL 60 of 60 identical (files, and files
  with the engine's pruning), LogQL 66 of 66 (files, pruned by fragment, pruned by fragment and
  token filter). The token filters skipped **no** row group on these corpora: a compacted day of
  them is one or two row groups holding every common token, so the third way checks that the
  filter never drops a needed row group, not that it saves reads (engine/storage/README.md
  measures that). PyArrow and DuckDB read the flushed export: 0 failures (286,153, 413,795 and
  408,688 checks).
- **A bug in the export, found by it**: files were base64-encoded in pieces of 32,768 bytes, not a
  multiple of 3, so a file over 32 KiB carried padding inside its text and the script read only
  its first piece. Pieces are now 32,766 bytes. (Compacted files were the first to exceed it.)

## Through the gateway (stage 3 of traces and logs, 2026-11-19)

The public path end to end: every request goes to viz-gateway's own `handle`
(`deploy/gateway/src/index.ts`), whose `INGEST` and `QUERY` service bindings reach this Worker's
`fetch` (edge) and viz-query's `fetch` (`query/src/index.ts`) in the same test script
(`test/gateway/worker.ts`, `test/gateway/wrangler.jsonc`; both flags on). `INGEST_OFF` and
`QUERY_OFF` reach the same entrypoints with `props: {signals: "off"}`, which take the flag away;
the flags-off test puts them behind the gateway in place of `INGEST` and `QUERY`. Seals go through
the real flush queue to this Worker's consumer. Thin on purpose: answers equal to the engines'
in-memory ones over whole OTLP corpora through edge, flush and the ledger are query's
`test/signals.e2e.test.ts`.

| Test (`test/gateway/gateway.e2e.test.ts`) | What it shows |
|---|---|
| both flags on | OTLP/protobuf and OTLP/JSON traces (the same three spans, two services), OTLP/JSON logs and a Loki push (protobuf, snappy) reach viz-ingest (`x-viz-route: ingest`, 200, 200, 200 `{}`, 204); 15 calls on every Tempo and Loki read path (trace by ID v1 and v2, search, tags v1 and v2, tag values v1 and v2, TraceQL metrics range and instant, LogQL range by GET and by POST form, LogQL instant, labels, label values, series) reach viz-query and answer exactly what was sent (span ids, root service, tag names and values, span counts 2 and 3, lines, `2`, labels, the series) with no file read; `/api/v1/plan` reaches viz-query; a missing trace is viz-query's 404. Then every shard is sealed, the flush queue's consumer flushes, the ledger lists `spans`, `trace_index` and `logs` files, and the same 15 calls answer the same bodies (without Tempo's `metrics` and Loki's `stats`) from files, with no tail batch |
| both flags off | `/v1/traces`, `/v1/logs`, `/loki/api/v1/push` are routed to viz-ingest, which answers 404 `not found`, and no derived shard holds a stream of the tenant; the 15 read calls are routed to viz-query, which answers 404 `not_found`, with a valid key and with a malformed one (before authentication, as before stage 2); `/api/v1/plan` answers. Metrics: the same Remote Write for a tenant behind the flags-off Workers and one behind the flags-on Workers that also sent spans and logs (so its ledger names span and log streams in every plan, D62): `query_range`, `query`, `series`, `labels` and label values give byte-identical bodies, non-empty, from the tails and again after both are flushed through the queue |
| a base pool ending in `/logs` | a tenant whose pool is another tenant's pool plus `/logs` (its metric shards would be that tenant's log shards): Remote Write and Loki push through the gateway 503 from viz-ingest (`shard pool map is invalid`), nothing in those shards for it; `/api/v1/query` and `/loki/api/v1/labels` 503 from viz-query; the other tenant's Loki series unchanged |
| ingest to queryable | measured, below; also asserts that every acknowledged span and log line is answered by the first query after the acknowledgement |

**Run (2026-11-19):** `npx vitest run -c vitest.gateway.config.ts --maxWorkers=2`: **4 of 4** (about
30 s). `npx tsc --noEmit` clean (it now covers `test/gateway/`, which imports `query/src` and
`deploy/gateway/src`). The main suite, `npx vitest run --maxWorkers=2`: **50 passed, 1 skipped** (11
files, 87 s; `vitest.config.ts` now leaves `test/gateway/` out). One later run of `npm test` (which
passes no worker cap to its first half) failed one test, `test/cron.test.ts` "a flush file of a unit
that may yet be admitted keeps the orphan sweep due only for stalledAfterMs…"; it passed in the run
before, and alone three times out of three. Nothing it covers was changed here (no `src/`, flush or
janitor file). Investigated since: a test bug, not a product one ("The intermittent S-6 failure", above).

**Mutants** (`node scripts/mutants.mjs gateway`, on a copy of the tree in a scratch directory, after
the copy's unmutated gateway suite passed 4 of 4; each against that suite; every source in the copy
equal to the shared tree's afterwards): **8 of 8 killed**.

| Mutant (file) | Killed by |
|---|---|
| a trace path goes to ingest (`deploy/gateway/src/index.ts`) | both flags on; both flags off |
| every `/loki/` path goes to ingest (gateway) | both flags on; both flags off |
| the span and log ingest paths are not routed (gateway) | both flags on; both flags off |
| `/api/v1/plan` is not routed (gateway) | both flags on; both flags off |
| a base pool ending in `/logs` is accepted (`edge/src/route.ts`) | a base pool ending in `/logs` |
| `QUERY_SIGNALS` ignored on the Loki read paths (`query/src/index.ts`) | both flags off |
| `QUERY_SIGNALS` ignored on the Tempo read paths (`query/src/index.ts`) | both flags off |
| `INGEST_SIGNALS` ignored on the span and log ingest paths (`edge/src/index.ts`) | both flags off |

The gateway's own suite kills its routing mutants too (`deploy/README.md`, 28 of 28), and edge's
the pool-name ones (`edge/README.md`).

**Ingest to queryable, measured here** (local workerd through the gateway, one script, service
bindings to itself; miniflare's Durable Objects, R2 and queue; 4 shared cores at load average 2.0
to 3.1 with other engineers' test runs on the machine; three runs at 09:35, 09:41 and 09:47 UTC;
times from `Date.now()`, which workerd advances at I/O). Per run, 20 traces of one span posted as
OTLP/JSON to `/v1/traces` then asked for by `/api/traces/<id>`, and 20 lines posted to
`/loki/api/v1/push` then asked for by a LogQL range query with a line filter, alternating:

| | First request of a new tenant (3 runs) | Established streams (57 per kind) |
|---|---|---|
| trace: acknowledgement | 12–21 ms | 2–7 ms (medians 2–3) |
| trace: acknowledgement → answered by trace by ID | 28–51 ms | 3–6 ms (median 4) |
| log line: acknowledgement | 8–9 ms | 2–4 ms (medians 2–3) |
| log line: acknowledgement → answered by LogQL | 16–35 ms | 3–23 ms (medians 3–4) |

Every one of the 120 items was answered by the first query after its acknowledgement: tails are
read above the ledger's watermark, so nothing waits for a flush. Served **from a file** instead:
after a seal, 1,040–1,131 ms (n = 15, medians 1,048–1,096), almost all of it the flush queue's
`max_batch_timeout` of 1 s in this config. The new tenant's first request includes its first shard
and ledger objects (measured in registration mode `lazy`, before D111; since then a tenant's streams are
registered when it is created, and a stream nobody registered ahead adds D61's measured 0.5–1 s to its
first write). **Not measured on Cloudflare.** There, by configuration rather than measurement, the
file path is bounded by the seal (4 MiB or `sealAgeMs`, 10 minutes by default) plus the queue and
a flush (D63: 134–388 ms here per ~3.3 MB segment) and R2 PUTs (0.17–0.4 s each, AGENTS.md); the
tail path is a ledger plan, shard tail reads and the engine. The experiment: the stage trial
listed in `deploy/README.md` ("Needed changes in components", stage 3).

## Contract changes made during integration

Two comments in `contracts/ledger.ts` and one sentence in `contracts/BATCH.md`. No type,
key or behaviour changed.

1. **`ledgerBaseKey`: "sorts before its first version" was false.** `…/{incarnation}/base.json`
   sorts *after* `…/{incarnation}/000000000001.json` in a key listing (`b` > digits). The
   comment now says the base is logically first (its `version` is the version the
   incarnation starts from) and that a reader fetches it by key instead of relying on list
   order. `ledger/test` asserts the listing order so the statement stays true.
2. **`registerStream` and a lower incarnation.** `StreamRef` says the ledger refuses a lower
   incarnation, but `registerStream`'s return type has no refusal. The comment now says it
   throws. (A status would be cleaner; that is a type change and was left for the owner.)
3. **`BATCH.md`, Size:** one sentence added naming where the number lives in code
   (`MAX_BATCH_BYTES` in `shard/src/shard.ts`, imported by `edge`).

Also seen, not changed by this work: `contracts/engine.ts` was edited by someone else while
this was in progress (`selectors` gained `stepMs`; `queryInstant` may return a matrix or a
string). The binding in `engine/wasm/js` compiles against the new text.

## Contract changes made for the automatic write path

| File | Change |
|---|---|
| `contracts/BATCH.md` | New section "Active series": `seriesIds` and `seriesLimit` on `Shard.append`, the `series_limit` and `invalid` answers, the window, the KV record. One sentence added to the `series_id` rule: all 64 bits distinguish series (D19). No change to the batch bytes or to `series_id` |
| `contracts/TABLES.md` | Object keys of compaction outputs (`L{level}-{span}-{inputs16}-{hash8}`), the pairing rule, and the statement that precedence between FILES that disagree on a value is by key order and is not preserved by compaction |
| `contracts/engine.ts` | `mergeFiles(table, files)` |
| `contracts/ledger.ts` | A marked "PROPOSED ADDITION" block: `Tombstone`, `OrphanCheck`, `LedgerJanitorRpc` (`deletable`, `forget`, `removedSince`, `orphanCheck`) |
| `contracts/ledger.ts` (this review) | **File precedence**: `LiveFile` (`FileEntry` + `precedence`, `precedenceLow`, assigned by the ledger) and `PRECEDENCE_PER_VERSION`; `Plan.files` and `LedgerChange.added` are `LiveFile[]`, `plan` lists in ascending precedence; `ReplaceResult`'s `conflict` gains `blocking`; `replace` refuses a merge that jumps over an overlapping file. Requests are unchanged (`FileEntry`) |
| `contracts/TABLES.md` (this review) | "When files disagree … the one later in key order wins" replaced by the precedence rule |
| `contracts/engine.ts` (this review) | Comments only: `sampleFiles` and `mergeFiles` inputs go in ascending precedence |
| `shard/src/shard.ts` (the shard's surface) | `AppendRequest.seriesIds`/`seriesLimit`; `AppendResult` gains `series_limit` and `invalid`; `pendingTenants`, `seriesCount`; `FlushMessage`, `ShardEnv`, the pending-marker key |

`design/DESIGN.md` was corrected in three places (§4.3 the trigger, §5.1 the `series_id`
sentence, §5.2 compaction and deletion as built) and `design/DECISIONS.md` gained D18–D21.
The published design page (`design/artifact/`) was not regenerated, and none of this has
had the adversarial review `AGENTS.md` asks for protocol changes.

## Known risks

- **Graces are real time in the soak**, scaled to 1–1.5 s; a deletion is checked against
  its rule when it happens, but a machine that stalls for seconds changes which
  operations a run exercises. Two runs with one seed are not identical.
- **The soak's end phase can take up to a minute longer** when a ledger is still backing off
  from an outage (it waits for the ledger's own drain, bounded at 75 s; the longest backoff is
  60 s). Rare in natural runs: none of 39 runs after the fix waited.
- **A ledger's backoff outlived a successful `drain()`** until 2026-11-19; `ledger/` now clears
  it (failure count and retry time) on a successful `drain()`, as the alarm's drain does. The
  regression test (`test/settle.test.ts`) relied on the old behaviour to force its timing; it
  now forces the backoff without an explicit drain (the log breaks after the end phase's own
  `drain()`, the alarm runs until the drain backs off 16 s, the log is healed by hand, nothing
  more), and still asserts that the removals are unlogged when the graces have passed and that
  the end phase waits for them.
- **Spans and logs in the soak** are checked against a model of what was acknowledged, read
  from files (hyparquet) and tails; `trace_index` is checked only in the end-to-end run (a
  unit's spans and trace_index files may leave on different days, so the soak checks no
  pairing for them). They are merged in it like metrics ("Compaction of spans, trace_index and logs").
- **Files that disagree** are now ordered by the ledger's precedence (D22) and tested with
  rewrites (`test/precedence.property.test.ts`); the soak's model still sends one value per
  `(series, ts)`. Admission order equals write order across streams only once the
  shard-map handover is built; a series moved between shards before that could, in
  principle, have an older write admitted later.
- **The query Worker** (`query/`, not edited) still sorts files itself (`byPrecedence`) and
  one of its tests asserts the old key order; see "What `query/` should change now".
- **The cron is the only clock.** A tenant's time-driven work (a day closing, retention, a
  grace ending) happens at the first cron after it is due: up to an hour late.
- **A retention request lost to the dead-letter queue** (re-check of D89, r2-m3). A request from
  control whose run fails for a reason other than a stale record on all 6 deliveries (for example
  `schema_too_new` during a deploy) is dead-lettered; the dead-letter queue is logged and written to
  R2, but nothing re-sends from it, so an idle tenant's change waits for its old due date, as before
  D89. As for any maintenance message. Not changed.
- **A rollback of control with a request owed** (r2-m2): records the old release published carry
  no `revision`, so a request still owed names an older revision than none, is taken for stale, and
  waits about 345 s before giving up (and then expires nothing; due within the hour). A delay only.

- **One script hides binding mistakes.** Everything shares one `env`; a production wiring
  error (a missing binding, the wrong bucket) cannot show up here.
- **Local simulators.** R2 conditional writes, KV, Durable Object storage and eviction are
  miniflare's. Nothing here says how the real services behave under failure or load.
- **Small data.** The end-to-end tests send about 60 samples per tenant; the larger runs are
  the measurements in `flush/` and `engine/wasm/`.
- **The sim's routing changes every run.** Its tenant and pool names embed the clock, so which
  shard holds which series differs per run. A test that assumes a given shard holds a tenant's
  data fails for some names: S-6 did, about one run in sixteen, until 2026-11-19.
  `test/signals.test.ts` already allows for an empty first shard. New tests should take the shard
  from where the data went (the ledger's streams, `describe`).
- **A test run near UTC midnight** produces files for two days; the assertions allow for
  it but that path has only been exercised in `flush/test`.

## Independent review of D113, points 1 to 8

The review read the change at c83da9b4 and approved it with changes. What became of each finding:

| Finding | What became of it |
|---|---|
| F1 the bound for a kind whose every merge fails does not hold over days | Fixed: a kind pauses for six hours after eight failures in a row and after each one more (D113 point 3). `compact/test/failed.test.ts` follows five days with 40, 64 and 200 files, a run a minute and a run an hour: at most twelve merges on the first day, three or four on each other, all merged within a day of working again |
| F2 a failed merge is reported nowhere | Fixed: one line at error level for each, also for one that was cut off ("It is said in one line", above); `test/failed.test.ts` reads the lines. viz-ingest still keeps the logs of one invocation in a hundred |
| F3 a run with nothing to merge can read very many footers | Fixed: prices are kept in the isolate, and what a batch, a tenant and a kind may read is bounded, with a turn for every file (D113 point 6). `compact/test/price.test.ts`, `test/failed.test.ts`, `test/budget.test.ts` |
| F4 a run refused for a marker of a later version merges all the same | Fixed: `UnreadableMarkerError` is treated as the stale retention record is; the golden test has files |
| F5 three properties that no test holds | Tests added: which merges are noted by default (now half of the policy's `maxStepCpuMs`, 4 s as before), several messages of one tenant, a retry and the live files outside it |
| F6 files of an older release may be too dear for this one | In `compact/README.md`, "Known risks" |
| Nit: a merge is noted at the time its run began | Fixed: at the time it starts |
| Nit: an empty line in D113's alternatives | Fixed |

The second round read the repairs at 8f7933e5 and approved them with changes; F1 to F6 and the nits were found repaired.

| Finding | What became of it |
|---|---|
| N1 more than about a hundred files that no merge can take end the merging of their kind until they expire | Fixed, both causes: a file that failed alone is set aside and not forgotten (5,000 of a kind, D113 point 3 says what happens past it), and while files of a kind are known to fail its newest go first; a pause that older files began does not hold new ones. `compact/test/failed.test.ts` follows 32, 128, 320 and 960 such files for six days: good files are merged as if there were none. What remains is in "Known risks" of `compact/README.md` |
| N2 two properties that no test holds | Tests and mutants added: no merge jumps over a file that was passed over for lack of footers (`compact/test/price.test.ts`); of a run refused for its marker every message is retried (`test/golden.test.ts`, three messages) |
| N3 the bound on footers counts files, not requests | Said wherever the bound is: 2,000 footers are up to 4,000 requests, of the 10,000 an invocation may make |

A third look at 1f751242 approved it: N1 to N3 are repaired. It ran 5,500 bad files of a kind, which the texts had called not run, and asked for one sentence.

| Finding | What became of it |
|---|---|
| T1 the texts say that new files wait for the pause once; it comes back while about a third of all new files fail | Corrected in D113 point 3 and in `compact/README.md`, "Known risks" |

The review as written is `design/reviews/d113-storage-maintenance.md`.
