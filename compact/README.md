# Compact

Compaction: the small per-segment files a tenant's flushes leave behind become fewer,
larger, sorted files (`design/DESIGN.md` §5.2). Stateless; the ledger is the only state.

| File | Contents |
|---|---|
| `src/compact.ts` | `chooseJob` (the policy, a pure function), `compactStep` (one merge), `compactTenant` (steps until idle), `pairFiles`, `compactedKey`, `inputsHash16`, and the inputs record every output carries (`encodeCompactionInputs`, `decodeCompactionInputs`) |
| `src/failed.ts` | `FailedMerges`: which merges failed, how long their files rest, when they are tried again, and when a whole kind pauses (D113). A pure data structure; the caller keeps it between runs |
| `src/footer.ts` | `held`: what a data file holds (rows, values, bytes before compression), read from its Parquet footer: what a merge is priced by (D113) |
| `src/formats.ts` | `FORMATS`: what this component writes that another release reads, with its version (contracts/COMPATIBILITY.md §3.1) |
| `src/index.ts` | `Compact` entrypoint (RPC `compactTenant`), `CompactWorkflow` (the same step function as a Workflow), one engine per isolate |
| `test/compact.test.ts` | 18 tests in workerd against the real `Shard`, `Ledger`, flush and a simulated R2, 4 of them the interleavings of review R-2 and the protocol model's F13/F14 |
| `test/signals.test.ts` | 10 tests: compaction of `spans`, `trace_index` and `logs` (open hour, closed day, an engine without the merge) and D30's cases for those tables |
| `test/golden.test.ts`, `test/golden/` | 6 tests: golden files of the output key (metric and signal shapes) and the inputs record, and the record's reader (a spans output's inputs are of its own hour) |
| `test/workflow.test.ts` | 1 test: the Workflow run under `introspectWorkflowInstance` |
| `test/failed.test.ts` | 39 tests: the notes of failed merges (9), merges that fail against the real `Shard`, `Ledger` and flush (14), and days of runs over a pretend lake (16) (D113) |
| `test/lake.ts` | The pretend lake: a ledger, a bucket and an engine in memory, for tests of very many files or runs |
| `test/footer.test.ts`, `test/files.ts` | 3 tests: `held` reads what hyparquet reads from the same files, every table, one row group or several; unknown fields are passed over; 3,000 broken footers end in an error or in numbers (D113) |
| `src/price.ts` | What a merge is priced by: `PRICES` per value and MiB, `readPrices` (the footers of the files it would take), `KeptPrices` (kept from run to run), `FooterReads` (how many a run may read), and the guess they are chosen by first (`modelledCpuMs`) (D82, D113) |
| `test/price.test.ts` | 12 tests: the prices against what merges cost on Cloudflare (S28), read from the ends of files, a merge chosen by them, and what a run reads of footers (6) (D113) |
| `test/budget.test.ts` | 8 tests: the guess (bytes and rows), inputs chosen under a price, budgets of a step and a run, a conflict charged (D82 and its review) |

Bindings: `LEDGER`, `BUCKET`, `CELL`; `COMPACT` (the Workflow). `SHARD` only for tests.

## What is implemented

**One step** (`compactStep(env, engine, tenant)`):

1. `ledger.plan` for both tables at one ledger version; files are paired (a samples file
   with the series file of the same unit or merge, by key: `contracts/TABLES.md`, "Pairing").
2. `chooseJob` picks the inputs (policy below), or the step is `idle`.
3. The inputs are read from R2, six at a time, one table at a time.
4. `engine.mergeFiles` twice: samples inputs → one samples file, series inputs → one series
   file. Inputs are passed in **ascending precedence** (`contracts/ledger.ts` `LiveFile`),
   the order a read uses, so every row of the output has its latest write. (Until this
   review they went in key order; keys sort as text, so a stream's tenth flush sorted before
   its second and a merge could keep an older value: `DECISIONS.md` D22.)
5. Both outputs are PUT in parallel under content-hashed keys with `If-None-Match: *`
   (flush's `putFile`: an existing object counts only if its size and SHA-256 match). Each
   carries its **inputs record**, R2 custom metadata `viz-inputs` =
   `{"v":1,"inputs":[every input key, samples sorted then series sorted]}`: the list whose
   hash is the key's `inputs16`.
6. **One** `ledger.replace({ remove: every input of both tables, add: both outputs })`.

| `replace` answers | The step |
|---|---|
| `ok` (also as a replay: outputs live, inputs not) | `merged` |
| `conflict` (an input is no longer live, or another merge made a file the outputs would jump over) | returns `conflict` and **deletes nothing**; the caller plans again. The outputs are the orphan sweep's (below) |
| `invalid` | returns `error: invalid`; nothing changed |
| anything else (a newer ledger; `schema_too_new` during a deploy) | throws a `MergeError`: fail closed. Never taken for a conflict or a success; `compactTenant` treats it as a merge that failed (below) |

Three more refusals happen before `replace`: `too_many_inputs` (the input names do not fit in
6 KB of object metadata; refused before any work, never written without its record),
`row_count` (the merged file has more rows than its inputs together, fewer than its largest
input, another day or another table) and `too_slow` (the step has run longer than
`maxStepMs`: it bounds the work of one step; it is no longer what makes the sweep safe).

### Who deletes a compaction output, and when (`design/DECISIONS.md` D30)

Stated precisely, for an independent check (the protocol model's owner is modelling it).

- **Keys.** An output's key is `…/L{level}-{span}-{inputs16}-{hash8}.parquet`, `inputs16` a
  hash of its input keys, `hash8` of its bytes. Steps with the same inputs and bytes write the
  same object; a later step whose PUT finds it answers `exists` and **adopts** it.
- **A step never deletes an object.** Not after a crash, not on `too_slow`, not on
  `conflict`, not on an answer it does not know. (Before D30 a conflicted step deleted its
  outputs when the ledger neither listed nor tombstoned them: the model's F14.)
- **The orphan sweep (`janitor/src/janitor.ts` `sweepOrphans`) deletes an output O only if,
  all at once:**
  1. O was in the sweep's listing of the tenant's prefix, with a readable inputs record whose
     keys are under O's own tenant and day and hash to O's `inputs16` (otherwise O is kept
     for ever: `unknown_inputs`);
  2. in ONE ledger read (`orphanCheck`, after the listing) O is neither live nor tombstoned;
  3. some input I of O was **absent** from that listing **and** is not live in that same read;
  4. O is at least `max(orphan grace, 2 × maxStepMs)` old (an age floor; not needed for safety).
- **Why that is safe.** `replace` admits O only with every input live. An object is deleted
  only (a) by purge, after the ledger's LOGGED removal of its key and the delete grace, or
  (b) by this sweep, when it can never be listed (a flush file below its stream's logged
  watermark, or of an older incarnation whose newer one has a logged unit; or an output by this
  rule, inductively). A key whose removal is logged never becomes live again, even after a
  rebuild from the log. So I, absent and not live, is never live again, and no step, whether it
  created O, adopted it or will, can ever make O live: whatever happens between the sweep's
  read and its delete, and however old O is.
- **What it does not rest on.** Clocks (R2's upload time, the Worker's step deadline), the
  order of steps, or whether the conflicting removal is logged yet.
- **The premise it does rest on.** Every deleter deletes only keys that can never be live
  again. The flush-file rule's newer-incarnation case satisfies it only with the F15 fix
  (`janitor/README.md`). Nothing else in viz deletes data objects.

**Policy** (`chooseJob`, defaults in `DEFAULT_POLICY`):

| | Rule |
|---|---|
| Closed day | A UTC day is closed 2 h after it ends (`closeAfterMs`: the one-hour accept window plus time for the last segments to be flushed). Its pairs below level 2, and level-2 pairs under 4 MB (`smallL2Bytes`), are merged in time order into level-2 pairs. The oldest closed day goes first. A late flush file for a closed day is folded in the same way; a single remaining level-0/1 pair is rewritten as level 2 |
| Open hour | Pairs are bucketed by the UTC hour of their newest sample. A bucket is merged into one level-1 pair when it holds K = 4 level-0 pairs (`minL0Files`), or at least one and its newest sample is M = 10 min old (`maxL0AgeMs`). The bucket's level-1 pairs are merged in too, so an hour converges to one pair |
| Budget | A merge reads at most 10 MiB (`maxInputBytes`, samples + series) in at most 8 pairs (`maxInputPairs`). A larger job is several merges. A pair over the budget on its own is left as it is, and counted (`CompactRun.tooLarge`) |
| Precedence | Candidates are taken in ascending precedence, and a pair joins a group only if the group still jumps over no live file of the day (paired or not) that overlaps it in time and ranks inside its range (`jumpsOver`): the output would otherwise rank above that file with rows older than its. A closed day's groups are runs in precedence order and never jump; an open hour's may be cut short |

"Age" is data time (the newest sample), not write time: `FileEntry` carries no creation
time. Level-1 files are clustered by hour, not hour-pure: late rows travel with their file.

**Driver: both, and why.** The unit is the step function, because every step re-plans from
the ledger and so needs no memory of the previous one; that is what the property test and
the soak drive, in any order. `CompactWorkflow` wraps it (one `step.do` per merge, retried
by the Workflows runtime, each returning a few bytes) and is tested: `@cloudflare/vitest-plugin`'s
Workflow introspection works here. In `stack/` the maintenance queue's consumer calls the
step function directly (up to 8 merges per message, then a follow-up message), because a
queue retry gives the same guarantee for an idempotent step and keeps one mechanism for
compaction, retention and deletion. The Workflow is the wrapper to use for a backlog too
large for queue invocations; nothing starts it yet.

## A merge that fails (D113)

`compactStep` answers `error` for what it can tell (the table above and the three refusals), and rejects
with a `MergeError` when the merge it had started throws: which merge, and what it was doing (`read`,
`merge`, `write` or `swap`). `compactTenant` turns both into an `error` step and goes on:

- **A file that is not in R2** (`missing`) is that file's failure alone: it is noted by itself (a metric
  file with its pair), and what it was to be merged with goes on in the next run.
- **The kind ends, the run does not.** The kind of table (`metric`, `spans`, `trace_index`, `logs`) is not
  looked at again in this run; the others are. The price of the failed merge is charged. A conflict on
  the same inputs for the second time in a run is an error (`conflict`), so two merges that refuse each
  other cannot use up a run.
- **The files rest.** `StepOptions.failed` (`src/failed.ts`) holds the merges that failed, by the content
  hash in their keys. Their files are left out of every choice for 10 minutes, 1 hour, 6 hours, then a
  day, but stay in the list that a merge must not jump over. When they are due, and nothing else is, in
  any table, they are tried among themselves, at most half as many at a time as the merge that failed
  had (`nextInputs`), but two where one file alone is no merge (an open day).
- **A file that failed alone is set aside** (`Aside`). Of such files of a kind one is tried a day, in turn; if it
  merges, the next is due at once.
- **The newest go first while something is known to fail.** `chooseJob` then takes the newest day, and in it the
  newest files, before older ones, so files that no merge can take do not hold up new ones.
- **A kind of which nothing can be merged pauses.** After `FAILURES_BEFORE_PAUSE` (8) failures of a kind in a
  row, with no success in between, it pauses for `PAUSE_MS` (6 hours). If the last failure was of new files of the
  newest day nothing of it is merged, whatever is new or due; otherwise new files of the newest day still are.
  Then one merge is tried, new files first. If it fails, six hours more. If it succeeds, the kind goes on in
  the same run. So a kind whose every merge fails costs eight merges and then about four a day, however many
  files it has, and is merged again within six hours of working again; the files of its last failures
  before the pause wait a day at most. A failure during the pause does not make its files wait longer.
- **Bounded.** `MAX_FAILED` (100) merges of a kind are remembered one by one; past that the files of the one that
  had the fewest are set aside. `MAX_ASIDE` (5,000) files of a kind are set aside at most; past that the one that has
  waited the longest is forgotten and tried again like any other, after all that is newer. Files that are no longer live are forgotten
  at the next look.
- **When to look again.** A run in which something failed answers a `nextDueAt` at most 10 minutes away.
- `compactTenant` itself rejects only when it cannot tell what to merge (the ledger does not answer).

The memory is the caller's. The maintenance run keeps it in KV (`stack/README.md`); without it, as in the
`Compact` RPC and the Workflow, every call starts knowing nothing.

An exception's message may quote a tenant's data (the engine names what it could not read), so what may be
logged of it is in `fault` (`contracts/say.ts`). The `detail` of every other reason is made of names and
counts and may be logged. The maintenance run's lines are listed in `stack/README.md`, "What it logs".

## Spans, trace_index and logs (2026-11-19, design/DECISIONS.md D68)

When the metric tables have nothing to merge, `compactStep` looks at `spans`, `trace_index` and
`logs` in turn (`SIGNAL_TABLES`), each table on its own: one `ledger.plan`, `chooseJob` over
one-file units (`signalUnit`), and the metric step's sequence for the job it finds (`signalStep`):
GET the inputs (six at a time), `engine.mergeSignalFiles(table, inputs in ascending precedence)`
(engine/wasm ABI 4), the same `row_count` refusal (and for `spans` the output's hour must be the
job's), the inputs record, `putFile` with `If-None-Match: *` (adopting an identical object), the
step deadline, ONE `replace({ remove: inputs, add: [output] })`, and the same answers (`merged`,
`conflict` with nothing deleted, `invalid`, a thrown unknown answer). `JobSummary.table` names
the table. An engine without `mergeSignalFiles` (a plain `contracts/engine.ts` `Engine`) gets
the metric behaviour only: the span and log tables are left as they are.

- **`spans` never cross an hour.** A spans unit carries its hour partition (`Unit.hour`, from the
  key's `hour=HH/`). An open hour's bucket is that hour; a closed day's candidates are grouped by
  hour, so a closed day's spans go to level 2 per hour. Of ordinary spans (12 attributes) about
  120,000 rows fit the price of one step, so level-1 files of a busy hour are mostly too large to be
  merged with each other: a closed day lifts them one by one, and the hour keeps several level-2 files.
  Such a lift re-encodes a file to change its level and consolidates nothing (whether it is worth its
  CPU and writes is open: the re-check of D82, N-4). The output key is
  `…/day=D/hour=HH/L{1|2}-hHH-{inputs16}-{hash8}.parquet` (`compactedKey` takes the hour for
  `spans` at both levels and refuses a spans key without it).
- **`trace_index` and `logs`** merge per day as metrics do (`L1-hHH` for an open hour's bucket,
  clamped to 23 for a trace_index file whose newest end is in the next day; `L2-d`).
- **Nothing pairs them.** A unit is one file and a merge's inputs and output are of one table;
  `inputs16` and the inputs record list that table's keys only.
- **The inputs record** keeps its format (`r2.compaction-inputs` v1). `decodeCompactionInputs`,
  which the janitor's orphan sweep calls, now reads span and log outputs: a spans output's inputs
  must lie under its own `…/day=D/hour=HH/` prefix, a trace_index or logs output's under its own
  table and day, a metric output's under the two metric tables of its day, each directly (no
  deeper `/`). A janitor of the release before reads such an output as `unknown_inputs` and keeps
  it (never deletes it): safe, and why no version changed.

## Merges priced in CPU before they start (D82, D113)

An invocation that passes its CPU limit (30 s by default) is stopped where it stands, and a Worker cannot
read its own CPU: its clock stands still while code runs. So a merge is priced before it starts, as the
ruler prices a warm-up (D51), and starts only if the price fits.

- **The price is what the files hold** (`src/price.ts`): `STEP_CPU_MS` (100 ms), and for every input file so
  much a value and so much a MiB before compression, by its table:

  | Table | ns a value | ms a MiB before compression |
  |---|---|---|
  | `metric_samples` | 200 | 5 |
  | `metric_series` | 100 | 5 |
  | `spans` | 800 | 5 |
  | `trace_index` | 900 | 10 |
  | `logs` | 700 | 45 |

  Strings of more than 256 bytes on average in a column with statistics (the metric names, and what spans and logs are sorted by) cost 6 ms more for
  each MiB that they have together, every row counted, beyond those 256 bytes a row and beyond what the file holds: a file stores a name once for all its rows, and a
  merge compares and writes it for each. The footer says how much that is (`size_statistics`). Fitted here and not on Cloudflare: merges of names of 300 bytes to
  8 KB took 0.6 to 1.1 times their price, and the largest that the price allows about 8 s.

  A file's Parquet footer has both numbers for every column (`src/footer.ts`). The ledger has neither: it
  knows a file's rows and its size, and these say little of the work. A day of 300 constant series is
  9.5 million rows in 3.8 MiB; 30,000 log lines with 128 metadata entries each are eight million values in
  half a MiB; a 60 KB line of noise is one value.
- **The footers are read once the policy has chosen.** `chooseJob` starts from a guess by rows and size
  (`modelledCpuMs`). Of the files it picked the last 128 KiB are read, by range, six at a time
  (`readPrices`), and it picks again with what they say, until every file it picks is one whose footer
  was read. So a guess decides which footers are read first, and nothing is merged on one.
- **What is read of footers is kept and bounded.** A tenant can have very many files that look by the guess as if
  they could be merged and by what they hold cannot (log lines with very many metadata entries: eight level-2
  files of 0.56 MiB each, of 5.6 s each). `StepOptions.prices` keeps prices from step to step, and with `KeptPrices`
  (the 10,000 learnt last) from run to run. `StepOptions.reads` (`FooterReads`) is how many footers the run may
  read (a footer above 128 KiB takes two reads, so up to twice as many requests), a quarter of it for each kind of table. When half of a quarter is spent and more is wanted, the
  other half goes to files from a random place on, so every file has its turn even if no run remembers
  a price; after that the run goes on with the files whose price it knows. A run that passed files over
  answers `more` if it merged something, otherwise a `nextDueAt` at most six hours away (`LOOK_AGAIN_MS`).
  Without the two options (the `Compact` RPC, the Workflow) nothing is kept or bounded.
- `CompactPolicy.maxStepCpuMs` (8,000): a merge takes files while its price fits, as well as `maxInputBytes`
  and `maxInputPairs`. A file that alone is over it is left as it is.
- `StepOptions.cpuBudgetMs`: a step whose merge costs more answers `budget`; it has read footers and written
  nothing. `compactTenant` passes what is left of its `cpuBudgetMs` to each step and stops with `more` at
  the first `budget`. `CompactRun.modelledCpuMs` is what its merges were priced at, a conflict's or an
  error's included; `JobSummary.modelledCpuMs` is every merge's price. `StepOptions.charge` is called with a
  merge's price as it starts, so a caller's budget is spent even if the run then throws.
- `StepOptions.starting` is called with the merge before its first read: what a caller must know of it even
  if the invocation does not outlive it (the maintenance run notes a long one in KV;
  `stack/README.md`).
- The `Compact` RPC (`src/index.ts`) starts at most `RPC_CPU_BUDGET_MS` (15,000) a call (not bound in
  production; no test calls it). Without a budget (the Workflow, direct callers) a run is as long as its
  steps. The stack shares `MAINT_CPU_BUDGET_MS` (15,000) among the tenants of one maintenance batch.

**Measured on Cloudflare** (S28, `spikes/s28-merge-price/README.md`, 2026-12-24): 126 merges, one per
invocation, six runs of each (713 of the 756 runs have their CPU): ordinary data, and extremes that the ingest limits
allow (the most rows, the most values, the most bytes, compressible and not), from four flush files up to
what a step may read. The prices above are at or over the dearest run of every merge that the policy can
pick, but for up to 500 ms that a small merge cost more in a few runs (most likely the first merges of an
isolate, while its WASM is compiled; not settled, see "Not settled" in the spike's README).
Ordinary data (JSON log lines, spans with 12 attributes, counters every 15 s) is priced at 1.3 to 2.5 times
the median of its runs. The same merge costs up to 1.9 times as much in one run as in another, by the
machine it meets; the prices are for the slower ones. `test/price.test.ts` holds the prices to these
measurements.

**What the prices were before**: the larger of so much a MiB and so much a thousand rows (spans 700 ms and
65 ms, trace_index 350 and 12, logs 700 and 25, metrics 200 and nothing), from S10 (runs of 8 merges at 21.0
and 28.4 s, one killed), this machine's own times, S18 (spans up to 61 ms per thousand rows on an open day,
28–32 on a closed one; trace_index up to 11.6) and S19 (logs up to 21.3 ms per thousand rows). They held for
ordinary data. They gave the day of constant series 0.12 of what it costs, spans with 128 attributes on
the span and on its resource 0.16, and log lines with 128 metadata entries 0.17. For metrics by rows,
spans, trace_index and logs these are now the guesses (logs halved, by S28).

**Verified** (local workerd): `test/price.test.ts` (the prices against S28's measurements; a price is read
from the end of a file, in one read or two; known prices and guesses together; a step that reads the
footers of six files, finds that three fit and merges those; a second run that reads nothing; 1,800 files that
no merge can take, of which a run reads what it may; a merge behind 800 of them that has its turn though no
run remembers a price) and `test/budget.test.ts` (8 tests: inputs
chosen to fit the cap by the table's price, a file over the cap left alone; a step over its budget
writes nothing; a run merges while the next merge fits, stops with `more`, and the next run finishes
with the same result; a merge that ends `conflict` after its work is charged, X4). Mutants: "Mutants of D113"
and "Mutants of D82", below.

## The index fragment of an output (2026-11-19)

Outputs carry the fragment `engine.mergeFiles` writes (`engine/storage`), which since
2026-11-19 holds each row group's first and last `series_id` and where the footer is
(`contracts/TABLES.md`, "The index fragment"): the read path uses them to range-read only the
row groups a query needs. Nothing in `src/` changed for it: `compactStep` passes the
fragment through to `ledger.replace` as before, so compaction preserves it, and an output
merged from flush files written before the change gets the new fields (the merge writes a
fresh fragment). The Parquet bytes of a merge are unchanged (`engine/storage`,
`the_parquet_bytes_are_those_the_previous_writer_wrote`). Checked by the first `compactStep`
test, which now also asserts that every input's and output's fragment has `sid` for every row
group and a `foot` that ends at the object's size; `engine/wasm/js/viz_engine.wasm` was
rebuilt from the new `engine/storage` for it (a build artifact; no source of `engine/wasm`
changed).

## Memory

An isolate has 128 MB, which local workerd does not enforce. A merge holds its inputs and its output in
WebAssembly memory, which never shrinks, and as fetched and written on the JavaScript side. The engine merges
every table as a stream (`engine/storage/README.md`) and `maxInputBytes` bounds the files (D113, point 10).

Measured here (Node 22, 2027-01-01): files flushed from ordinary shapes of S28 (`spikes/s28-merge-price/probe/shapes.ts`) and
one more, merged up the levels as the policy picks them, a new engine instance for each merge. The
largest of each, in MiB; "with files" adds the inputs and the output once more, for the JavaScript side:

| Table | What | WASM | with files |
|---|---|---|---|
| `metric_samples` | random values at uneven times | 28 | 47 |
| `metric_samples` | 2,500 series, half constant, half counters | 15 | 19 |
| `metric_series` | 12,000 new series of a histogram in every file | 39 | 53 |
| `spans` | 12 short attributes | 42 | 60 |
| `trace_index` | the same spans | 27 | 37 |
| `logs` | JSON lines of about 250 bytes | 45 | 67 |

Wider data takes more. What is decoded at a time is counted by its bytes as well as by its rows: names once for all the
rows that have them, labels as they are written, the resources and scopes of spans 4 MiB at a time, a row group of logs about
16 MiB. `engine/storage/tests/merge_memory.rs` holds these bounds with an allocator that counts.

### Memory on Cloudflare

Measured on a stage on 2027-01-01, the same load with the engine of before point 10 and with the one since: default batches of an
OpenTelemetry Collector (1.6 MiB each), three rounds of six at once, then of ten, a minute apart. These are the queue
invocations of viz-ingest, which flush and merge; the range is over the largest of each minute (`workersInvocationsAdaptive`):

| | Before | Since |
|---|---|---|
| The isolate | 182 to 261 MiB | 50 to 89 MiB |
| WebAssembly memory in it | 158 to 216 MiB | 32 to 49 MiB |
| CPU of one invocation | 2.5 to 5.5 s | 1.4 to 2.3 s |
| Invocations, all successful | 27 | 14, in six of the seven rounds |

An isolate may have 128 MB. Those above it were not ended that day, and nothing promises that. Of the ten at once, three or four were answered 503 in each
round, with both engines (the shard's buffer was full), and a Collector sends those again. Wider data was not measured there.

## R2 operations and time per merge

For n input pairs: 2n GETs (six in flight), **2 PUTs in parallel** (never more than six
requests in flight from one step), and one ledger change (`replace`). The ledger answers
`replace` when its SQLite transaction commits and writes the change to R2 later, batched with
whatever else is pending (`contracts/LEDGER-LOG.md`), so no R2 write of the ledger's is on the
step's path. A conflict costs nothing more: the step deletes nothing. Locally a step takes
20–150 ms for test-sized inputs and 0.8–1.2 s of merge at the budget.

Estimated on Cloudflare, modelled from measured parts: reads 0.05 s each (`spikes/s1-fanout-r2/`),
writes 0.17–0.26 s at the median up to 1 MB and 0.56 s for 8 MB, 0.6 s and 1 s at the tail
(`spikes/s5-r2-writes/`), and production CPU about twice this sandbox's wall time for the
engine (`DECISIONS.md` D5). A merge at the former budget (8 pairs, 16 MB): reads ⌈16/6⌉ × 0.05 =
0.15 s, merge 1.6–2.4 s, two PUTs in parallel 0.3–0.6 s (outputs up to about 15 MB, more
at the tail), `replace` one Durable Object round trip and a SQLite commit (tens of
milliseconds, modelled; the batched log's `addUnit` time on Cloudflare is being re-measured in
`spikes/s4-ledger-scale/rerun/`): **about 2–3.5 s per merge at the budget; about 0.3–0.6 s for
a small hourly merge** (two small PUTs). Not measured on Cloudflare; the experiment that
settles it is a merge run in a deployed Worker (`design/VERIFICATION.md` §4).

## Not implemented

- **A Container** for merges over the Worker budget, and therefore 128 MB day files.
- **Streaming merge.** Inputs and output are whole in memory.
- **Rollups** and index-fragment consolidation. (Spans, trace_index and logs are compacted since
  2026-11-19, D68; re-aggregating `trace_index` from de-duplicated spans is not built: merged
  fragments keep counting a span retried into two units twice, as query-time merging does.)
- **A longer close for span and log days.** Their accept window is 24 h (edge's default), the
  metric one 1 h, but the policy closes every day 2 h after it ends: late span and log files for
  a closed day become small level-2 files (merged with the day's other files under 4 MB).
- **A creation time on files**, so "older than M minutes" is by data time.
- **Starting the Workflow** from the stack; it is built and tested, not wired. It stops at a merge that
  fails, and it and the `Compact` RPC keep no memory of one (D113).
- **A Parquet format marker** (`viz.format`, design/UPGRADES.md §7 item 7) in the outputs:
  that is the engine's encoding; not done here.
- **Rewriting the inputs record of an adopted object.** An object written before D30 has
  none; a step that adopts it does not add one (it would need an unconditional overwrite).
- Measuring a merge's CPU, or stopping one that takes too long (impossible in a Worker): it is priced
  (above), and noted before it starts if it may be long (`stack/README.md`).

## How it was verified

```
node ../deploy/ci/component.mjs compact --setup   # what is not in git: the packages, here and in bench/; the engines, if they are not built yet
npx vitest run --maxWorkers=2              # 43 tests in workerd, 5 files (2026-12-05)
npx tsc --noEmit                           # clean
```

**Spans and logs (2026-11-19).** `npx vitest run --maxWorkers=2`: **35 of 35** (10 new in
`test/signals.test.ts`, 1 new and 1 extended in `test/golden.test.ts`); `tsc --noEmit` clean; the
janitor's suite (31 of 31, it imports `decodeCompactionInputs`) and flush's (59 of 59, they share
the engine module) pass unchanged. Files are read back with **hyparquet**, which shares no code
with viz:

| Test | What it asserts |
|---|---|
| open hour: spans, then trace_index, then logs | the step takes spans first (metric tables empty): one level-1 file under `hour=12/` named `L1-h12-…`, its content hash in the key, its inputs record decoding to the job's inputs, the ledger listing it alone; then trace_index (trace 99's four fragments one row of four spans), then idle; a reader sees the same spans (the rewritten root with its later name), traces and log rows (the repeated row once, the later severity) before and after; the logs output's `tok` points at `VZT1` and equals the footer's `viz.token_filter` |
| closed day | spans over three hours become three level-2 files, `hour=HH/L2-hHH-…`; trace_index and logs one `L2-d` file each; the reader's rows never change |
| an engine without the merge | idle; the four spans files stay |
| D30, spans and logs: crash after PUT | the output exists, unlisted, rows unchanged; the retry answers `exists` with a sweep 25 h on run between its PUT and its replace (review R-2): nothing deleted, one level-1 object, rows unchanged |
| D30, spans and logs: three steps at once | every result `merged` or `conflict`, one output object, rows unchanged |
| D30, spans and logs: retention during a step | an old day's merge; retention expires the day (spans with trace_index, logs) after the PUT: `conflict`, the output left in R2, the expired day not back; the sweep keeps the output while the expired inputs exist and deletes exactly it once they are purged; nothing of that day left |
| a spans output's record under its hour | the record names that hour's files; the same record with another hour's keys is refused; the leftover is kept a year on while its inputs are live |
| golden | the key shapes of spans (both levels, under the hour), trace_index and logs outputs are pinned with the metric ones (`key.compaction-output.v1.json`, fields added; the metric fields unchanged); a spans record is refused for another hour, another table, metric keys; a logs record read back; a logs record under a spans key refused |

**Mutants**: 27 of 27 killed, "Mutants of the span and log compaction" below.

Last run 2026-11-19 against the real tree, with the ledger draining its log asynchronously
(`contracts/LEDGER-LOG.md`): 24 of 24, tsc clean. The suite pins `LEDGER_DRAIN_DELAY_MS` to 60 s
(`vitest.config.ts`), as `ledger/` does, and drains the ledger where a test needs something
logged (`flushSettled` in `flush/test/helpers.ts`, `changesOf`, and `drain()` before a purge, since
a removal is deletable only once logged), so no assertion depends on when the ledger's alarm
happens to run. The R-2/F13/F14 tests were shown to fail before D30 against a stable copy of the
ledger of that time (snapshot `dc2a1c3`); the failures are quoted in the table.

| Test | What it asserts |
|---|---|
| policy (4) | pairing by key and stray files; open hour by count and by quiet time, with `nextDueAt`; closed day, budget in pairs and bytes, small level-2 files, oldest day first; precedence: no group jumps over an overlapping file (paired, a big level-2 file, or unpaired), a non-overlapping one may be jumped, a closed day is merged in precedence order whatever the key or time order |
| merges an hour into one level-1 pair | identical query result (I8), the ledger lists exactly the pair, the log holds ONE `replace` naming both tables, keys per the contract with the content hash recomputed |
| removes duplicate rows two flush files share | 96 rows in, the distinct rows out, result unchanged |
| a step that stops after its PUTs | repeated with the same keys, `exists`, no second object |
| conflict (`blocking`) | not a test of its own here: the ledger's refusal of a swap that would jump over a file is in `ledger/test/precedence.test.ts`, and `compactStep` handles it as any conflict (concurrent steps with different policies hit it in `stack/test/precedence.property.test.ts`) |
| conflict | retention expires an input between PUT and `replace`: nothing swapped, the outputs left in place, the expired day does not return; the sweep keeps them until the expired inputs are purged, then deletes them |
| conflict after an identical step won | a slow step's twin finishes, a reader takes a plan listing the twin's outputs, retention removes them; the slow step's `replace` conflicts and it deletes nothing (the reader can read every file) |
| fails closed on an unknown `replace` answer | a ledger answering `schema_too_new` from `replace`: the step throws, nothing swapped, nothing deleted |
| **R-2**, ported from the reviewer | attempt 1 crashes after its PUTs; attempt 2 adopts the objects (`exists`) and a sweep with its clock 25 h ahead runs between attempt 2's PUT and `replace`: nothing deleted, the listed outputs exist, the rows survive the purge of the inputs. Failed before D30 (the sweep deleted both outputs) |
| **R-2**, the review's exact sequence | the sweep lists the leftover and asks the ledger; before it deletes (`beforeDelete` hook) the adopting attempt commits; the sweep then deletes nothing. Failed before (a live pair with no objects) |
| **F14**, the model's trace | steps A and B, same inputs; while A is between PUT and `replace`, B runs with retention expiring the inputs unlogged, B conflicts; the ledger loses its storage and rebuilds without the expiry; A commits. Every listed file has its object. Failed before (B had deleted them) |
| a leftover is deleted once its inputs are gone for good | kept a year on while inputs are live; kept while they are expired but not purged; deleted once purged |
| golden (5) | `inputs16` and both key shapes of fixed inputs; the inputs record; every output a real step writes carries it and it decodes to the step's inputs; the reader refuses a newer version, a list that does not hash to the key, keys of another tenant, no record, not JSON |
| two (three) steps at once | one pair, one `replace` in the log, no stray object |
| closed day | several budgeted merges take every file to level 2; result never changes |
| guards | `row_count` and `too_slow` leave the ledger untouched |
| Workflow | runs to `complete` under introspection, one merge per step, files end at level 2 |

The property test for I8 and the soak are in `stack/` (`test/compaction.property.test.ts`,
`test/soak.test.ts`). Mutants: `stack/scripts/mutants.mjs compaction` and `review` (run on a
copy, never in the checkout); results in `stack/README.md`.

**D113 as it is now (2026-12-31).** `npx vitest run --maxWorkers=2`: **99 of 99**, 8 files; `npx tsc --noEmit`
clean. The five days of a kind whose every merge fails, on the source before its review: 1,125 to 1,152 merges a
day at a run a minute and 24 at a run an hour; now 8 to 12 on the first day and 3 or 4 on each other. Beside 32, 128, 320 or 960 files of a
closed day that no merge can take, a good file every ten minutes for six days: 47 merges of good files on the first
day and 52 on each other, the same as with no bad file, and the first at the same time; the merges that
failed were one a run (144 a day) at most, for one, two, four and five days, and then one a day. With 64, 320 and 960
bad files on the newest day itself: the first good merge after 7.2 hours, then 51 to 54 a day. All of this is counted in a pretend lake, not
measured on Cloudflare.

## Mutants of D113

`stack/scripts/mutants.mjs failures` on a copy of the tree in a scratch directory, 2026-12-31, after the
unmutated tests had passed there: **71 of 71 killed**, 21 of them for the rules that the first round of the independent review
changed and 12 for the second (`stack/README.md`, last section). One of the 12 ("while a kind pauses for its older files,
those are merged") survived at first; a test was added and the mutant run again. By file: 29 in `compact/src/compact.ts` and `failed.ts` against
`test/failed.test.ts`, 11 in `price.ts`, `footer.ts` and the choice by price against `test/price.test.ts`,
`footer.test.ts` and `budget.test.ts`, the others in `stack/`. The run prints which test killed each.

## Mutants of the memory bound

`stack/scripts/mutants.mjs failures memory` on a copy of the tree in a scratch directory, 2027-01-01: **3 of 3 killed**, each by
`test/budget.test.ts` of compact or of stack: a merge that may read 16 MiB, files too large for a merge that are not
counted, and a maintenance line that does not say how many there are. Those of the engine are in `engine/storage/README.md`.
Three more for long strings in the price (`price.ts`, `footer.ts`): **3 of 3 killed** by `test/price.test.ts` and `test/footer.test.ts`.

## Mutants of the span and log compaction

`stack/scripts/mutants.mjs signals` (part added 2026-11-19), run with `MUTANT_FILES=compact/` and
every part, on a copy of the components in a scratch directory (node_modules linked, no `.git`),
2026-11-19: **27 of 27 killed** (7 new, 20 earlier ones; one earlier pattern, "R-2: inputs
outside the output's tenant and day are accepted", no longer matched the rewritten
`decodeCompactionInputs` and was updated; then killed by the new spans-record golden test and
the old one).

| Mutant | Killed by |
|---|---|
| an output deleted by its own step when `replace` conflicts | the retention-during-a-step tests (spans, logs) |
| an output deleted by its own step when it gives up after its PUT | the crash-after-PUT tests (spans, logs) |
| a span merged across hours (a closed day's spans one partition) | the closed-day test (the engine refuses two hours); the retention test |
| a spans output keyed as a day file (no hour level) | the open-hour and closed-day tests |
| signal outputs written without their inputs record | the open-hour test (record), the retention test (the sweep cannot judge it) |
| a spans output's record accepting another hour's files | the spans-record golden test |
| signal inputs merged in key order, not precedence | the open-hour and closed-day tests (the re-sent span and log row keep their earlier versions) |

The engine's mutants (rows lost, the earlier input winning, a token filter missing tokens, …) are
in `engine/storage/README.md`.

## Mutants of the re-check of D82

(2026-12-05, `swrite-mutants2.py` on a copy of the tree in the scratch area, never in the checkout;
each mutant against the test files named, with a module cache of its own, made fresh for the run; the
unmutated files passed first): **1 of 1 killed**, the re-checker's survivor Y8 (with it a metric merge never calls
`charge`, so a maintenance batch would deduct nothing for metric merges: S10's kill).

| Mutant | Killed by |
|---|---|
| Y8 a metric merge never calls `charge` (against `test/budget.test.ts` and `test/compact.test.ts`) | `test/compact.test.ts` "a metric merge is charged through `charge` as it starts, the price the run reports" |

## Mutants of the review of D82

(2026-12-05, `swrite-mutants.py` on a copy of the tree in the scratch area, never in the checkout; each
mutant against the test file named, with a module cache of its own, made fresh for the run; the
unmutated file passed first): **3 of 3 killed** against `test/budget.test.ts` (8 tests). X4 is the review's
(m-7), which survived there.

| Mutant | Killed by (`test/budget.test.ts`) |
|---|---|
| X4 a run charges only merges that ended `merged` | "X4 (review of D82): a merge that ends `conflict` after doing its work is charged…" |
| P1 merges priced by bytes only (rows ignored) | "prices spans and trace_index by rows where rows cost more than bytes (review of D82, M-3)" |
| P2 a group grows by bytes only (rows ignored in `grow`) | the same (two 3 MiB files of 50,000 rows fit a step, three do not) |

## Mutants of D82

(2026-12-04, `d82-mutants.py` on a copy of the tree in the scratch area, never in the checkout; each mutant against the test files named, with a module cache of its own; the unmutated files passed first): **5 of 5 killed**, after one test was added for a survivor.

| Mutant | Killed by |
|---|---|
| C1 a merge's inputs ignore the CPU cap | `test/budget.test.ts` "chooses a merge's inputs to fit the step's CPU cap…", "a log step chooses its inputs by the logs price…" |
| C2 the signal step ignores the budget | "a step whose merge costs more than the budget reads and writes nothing…", "a run merges while the next merge fits…" |
| C3 a run does not subtract what it spent | "a run merges while the next merge fits…" |
| C4 a signal step's inputs priced as metric | **survived** the first run (`budget.test.ts` and `signals.test.ts`, 15 tests: the price test called `chooseJob` directly, never through the step). Killed by the test added for it, "a log step chooses its inputs by the logs price, not the metric one" (a cap under any four log files at the logs price, over eight at the metric price) |
| M1 (stack) a maintenance batch's budget not shared | `stack/test/budget.test.ts` "gives each run what the runs before it left…" |

## Contract issues

None open. The signal merge's interface, which D68's change declared next to the binding, is
`contracts/engine.ts` `SignalMergeEngine` since 2026-11-19, and `src/compact.ts` takes it from
there. `compactStep` still takes a contract `Engine` and checks for `mergeSignalFiles` at run
time, so `stack/src/maintain.ts` is unchanged.

## Formats (contracts/COMPATIBILITY.md)

`src/formats.ts` lists what compaction writes for another release: `key.compaction-output` v1
(the key, `inputs16` and the content hash are derived identifiers, §3.4) and
`r2.compaction-inputs` v1 (the `viz-inputs` metadata, read by `janitor/`). Each has a golden
file in `test/golden/formats/`; `janitor/test/golden.test.ts` reads compact's golden record as
an independent reader. A reader refuses a record whose `v` it does not know by keeping the
object (§3.2).

## Known risks

- **A file written before D113 can be too dear for the policy now.** It was merged at the old price, and a file
  that alone costs more than 8 s by the new one (S28: spans with 128 attributes on span and resource, 22,520 rows,
  10.3 s) is left as it is: it stays at level 1 after its day closes, readable and correct, until it expires. By reading
  and from S28's figures; not run.
- **Many files that no merge can take, and nothing else to merge,** look like a kind that is at fault, and so do such
  files on the newest day: they fail one after another with no success in between, and new files of that kind then
  wait for a pause: the first was merged after 7.2 hours (above). So does a store that does not answer for eight runs. Files that arrive late for a day before the
  newest wait with the pause. The pause comes back for as long as about a third of all new files fail: then hardly any of the kind is
  merged until that stops. At a quarter merging goes on. The files stay readable.
- **Very many files that no merge can take cost a merge a run until all are set aside**, about two for each file in
  all: 960 of them, at a run every ten minutes, took five days. With more than 5,000 of a kind it does not end until they
  expire; new files are merged first all the same (run by the reviewer with 5,500: one failing merge a run). A good file that was set aside among
  them waits for its turn, one a day: readable and correct, but not merged.
- **The prices are of one engine on the machines of one day** (S28). An engine that gets slower, or a slower
  machine, costs more than they say; the batch's budget of 15 s against a limit of 30 s is the headroom, and
  a merge that ends an invocation all the same is remembered (`stack/README.md`). After a change of the
  engine's merge, S28's part 1 is to be run again.
- **Memory of a merge beside other work.** A merge, a flush and the Worker's heap share an isolate's 128 MB. Merges of ordinary data
  leave room for both; for the widest data that ingest accepts that is not shown: of what was tried, one
  shape takes at most 85 MiB of WebAssembly memory for a merge, all others at most 78 (measured here). On Cloudflare only ordinary data was measured ("Memory on Cloudflare").
- **A file over `maxInputBytes` stays at its level.** Files of 10 to 16 MiB from before the bound, and a flush file
  of more than that, are not merged again. A merge can write such a file too: one of `logs` adds the token filter, so that its output can be
  larger than its inputs (6.6 MiB became 10.9, measured here). They are readable and correct, and `too large to merge` in the maintenance
  line counts them until they expire; it is no fault.
- **A busy day keeps up to twice as many files as it did at 16 MiB** (`chooseJob` alone, a flush file a minute, measured here): 72 and not 48 with files of 0.5 MiB,
  720 and not 360 with files of 4 MiB, 1,440 and not 720 with files of 6 MiB. Two files of more than 5 MiB do not fit in one merge, so each is rewritten alone
  when the day closes, which makes none fewer. A file that is too large also keeps the files before and after it apart, when what they make would span its time: the
  ledger refuses an output that ranks above a file that it overlaps, and knows of an output only its first and last time. To pass over such a file would take another
  rule in the ledger. A query that cannot be split is refused above 2,000 files (`maxFiles`, `query/src/coordinator.ts`): with a
  file of 0.5 MiB a minute that is after about 13 days of one tenant's data, where it was 20 (computed, not run).
- **The prices of `metric_series` are of the engine before it merged labels as a stream.** Here the new merge takes half
  the time of the old one for many series, and as long for few. S28's part 1 has not been run again.
- **A span id re-sent with a start in another hour** lies in two hours' files, which no merge
  joins; after a merge of one hour, precedence can order the older copy above the newer one
  (contracts/TRACES.md, "Compaction"). A retried OTLP request carries the same start.

- **Hours left unmerged.** The precedence rule (no merge jumps over an overlapping file)
  can stop an open hour's merges while a segment of the neighbouring hour that straddles
  the boundary was admitted in between; such files wait for their day to close. How often
  that happens on real traffic is not measured (`DECISIONS.md` D22).
- **The row-count check is a bound**, not a proof: it catches a merge that lost most rows
  or invented some, not one that dropped a few. I8 rests on the engine's tests and the
  property test.
- **Write amplification.** An hour's level-1 pair is rewritten whenever new flush files
  join it, and a late file for a closed day rewrites a level-2 pair.
- **Clock.** `closeAfterMs` and the step deadline use the Worker's clock. Since D30 no
  deletion depends on a clock (before it, the orphan sweep judged outputs by R2's upload time
  against the step deadline, which an adopted output defeated: review R-2, the model's F13).
- **F14 is fixed by D30, not by the model's step-unique keys.** A conflicted step used to
  delete its outputs when the ledger did not know them; after a ledger rebuild that undid an
  unlogged removal, an identical step could then commit the deleted objects (a live file with
  no object). Steps now delete nothing, and the sweep deletes an output only once an input is
  gone for good. Shown by the interleaving test "spec F14" (fails before the change). The
  model checks the rule within the bounds F13, F14 and F15 were found at (`spec/README.md`, C1
  and C2): bounded, not exhaustive.
- **Leftover outputs cost storage until an input is purged.** A crashed or conflicted step's
  outputs stay until an input of theirs is purged (its delete grace, then the next orphan
  sweep, at most daily), or as long as their inputs stay live (a retry adopts them). Bounded by
  retention. Not measured on real traffic.
- **An output without a readable inputs record is never deleted automatically** (objects
  written before D30, none deployed; a record of a newer version during a rollback). The sweep
  reports them as `unknown_inputs`.
