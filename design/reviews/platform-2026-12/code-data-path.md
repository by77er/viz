# The code of the data path: design and readability

Read as a new engineer would, following one write and one flush from the HTTP request to R2: `contracts/`,
`edge/`, `shard/`, `ledger/`, `flush/`, `compact/`, `janitor/`, `publisher/`, `stack/`, and `engine/` (its crates
and WASM bindings as modules, not line by line), at `main` c98a86f, on 2026-12-24. The services and the app, and the
prose, have their own reviews. No product code was changed. Each defect says how it was checked: **[run]** something was run here and showed it,
**[read]** both sides were read and nothing was run, **[suspected]** not checked. The findings were read at the lines they cite, unless marked [run].

## Verdict

The design is sound and I would build on it. The boundaries between services are in the right places, an
acknowledgement means what it says, nothing is discarded before the ledger's log holds it, and every component
refuses an answer it does not know. I could follow a write to R2 and back without asking anybody. What makes this
code expensive to take over is how it is packed. Three classes hold 23% of it. What a signal is and what a table
is are written down in some thirty places, because spans and logs were added beside metrics, and most algorithms
were then written a second time for them. The comments tell the project's history more often than the code's
reasons: 477 lines cite a decision, a review or a date. And the work that nobody waits for (compaction, publication)
fails without saying so. Nothing here needs a rewrite. Ten changes, most of which move code that exists or delete its
second copy, would do; the first three should come before histograms, live tail or rollups, each of which would otherwise add
a third copy.

## Defects met on the way

The fixes are small, and none needs the refactoring below. Severities are those of the platform check.

| # | Severity | What happens | Where | Checked | Fix |
|---|---|---|---|---|---|
| 1 | Major | **The publisher never says why it stopped.** It has no log line. Its alarm drops both the exception and the report that names each tenant's trouble (a hole in the log, a corrupt object, an inconsistent plan), and tries again every 60 s for as long as it lasts. The tenant's Iceberg tables stand still and its deletions wait. The one sign is a count of waiting files in the maintenance line | `publisher/src/publisher.ts:711`, `:719` | [read]: no deployed code calls `pending`, `status`, `cursors` or `verify` either | Finding 5 |
| 2 | Minor | **A mistyped ledger limit fails open or shut, silently.** `LEDGER_STATE_MAX_BYTES="16 MiB"` is `NaN` and no comparison with it is ever true, so the limit is gone; an empty string or `0` becomes 1 byte, so every new file is refused. The drain delay and the checkpoint interval are read the same way. Production's value is right today | `ledger/src/ledger.ts:535` | [run] the expressions, in node | Finding 7 |
| 3 | Minor | **"The ledger is full" reaches the log as `exception Error`.** `full` is a documented answer, but flush sends it to the branch for answers it does not know; the flush line prints only an exception's class. The ledger's own line says it, the flush's does not, and no test of flush meets it | `flush/src/flush.ts:394`, `stack/src/index.ts:103` | [read] | A `case 'full'` that ends the run with a reason, and a test |
| 4 | Minor | **`reserve` and `append` judge a batch by different rules.** The same checks stand in two orders: a batch the stream already holds is recognised by `reserve` while the shard is overloaded and refused by `append`; a bad rate is an exception in one and a status in the other. Some of it may be meant: the comments explain each order, not why they differ | `shard/src/shard.ts:1201`, `:1300` | [read] | Finding 6 |
| 5 | Minor | **Comments that contradict the code**: the byte rate is described as a sliding window that refuses the batch which would pass it (it is a draining level that admits any batch below it, as `contracts/BATCH.md` says); the pool map's epoch is "bumped by the ledger" (control does it); two contracts in use say PROPOSED | `shard/src/shard.ts:407`, `:469`, `:715`, `:768`; `shard/src/pool.ts:21`; `contracts/ledger.ts:366`, `contracts/rules.ts:2` | [read] | Finding 4, first step |
| 6 | Nit | A Loki label written `\x80` or above becomes that code point, not the byte, and an octal escape above `\377` is accepted. Whether any sender emits one is [suspected] | `edge/src/logs.ts:799`, `:806` | [read] | Decode to bytes, refuse the rest |
| 7 | Minor | **Some merges cost three to six times what they were priced at.** The price followed the size of the files. Series that hardly change take under a byte a sample and spans with 128 attributes little more than others, but the work follows the rows and the values. The largest merges that the policy could pick came to 23 and 28 s, modelled from CPU times measured here, against a limit of 30 s | `compact/src/compact.ts:137` | [run] | **Repaired in #47** (D113 point 6): the price follows the values and bytes in the files, by factors measured on Cloudflare (S28) |
| 8 | Major, if it happens | **One merge that keeps failing stopped the merging of everything after it.** The choice of what to merge is always the same and nothing remembered a failure, so each run chose, paid for and lost the same merge. No input is known that causes it | `compact/src/compact.ts:509`, `:694` | [run], with stand-ins for the ledger, R2 and the engine | **Repaired in #47** (D113 points 1 to 4) |
| 9 | Major, if it happens | **If a merge threw, the tenant's data was no longer deleted**: the purge came after the merges in the same run, and no line said that the run had ended. No input is known that causes it | `stack/src/maintain.ts:268` | [run], as 8 | **Repaired in #47** (D113 points 1, 5 and 9): deletion comes first, and a merge that fails costs only itself |

Defects 7 to 9 were held back until their repair was in production (`770dde41`, 2026-12-31, 18:12 UTC).

## One write and one flush, and where I had to stop

| Step | Path | Where I stopped, and why |
|---|---|---|
| Request to rows | `edge/src/index.ts` → `auth.ts` → `early.ts` → `prw.ts`, `otlp.ts`, `spans.ts` or `logs.ts` | Four handlers of about 45 lines with the same twelve steps: I compared them line by line to be sure nothing differs that matters (finding 2). Two functions named `exportResponse`, one imported under another name |
| Rows to shards | `route.ts` `appendAll` → `attempt` → `reserveSlot`, `appendSlot` | `attempt` takes ten parameters, one of them written to by a function two calls down, and is called from four places, each followed by its own part of the status checks (finding 6) |
| Admission and commit | `shard.ts` `append` → `admit` → `commitSoon` → `commitGroup` → `sealStream` → `deliver` | The rate: three comments say one thing and the code another; `BATCH.md` settled it. Then 40 fields and methods of other jobs between the ones I needed (finding 3) |
| Segment to files | `stack/src/index.ts` → `flush/src/consumer.ts` → `flush.ts` `flushTenant` → `writeSegment` → `report` | Seven levels of nesting, and three nested reasons to leave the loop. "The ledger's watermark" is read by asking for the plan of an impossible time range (finding 10) |
| Files to the ledger's log | `ledger.ts` `addUnit` → `record` → `drainNow` → `nextSegment` → `putLogObject` → `segmentWritten` | "Segment" now means something else: until here it was a sealed piece of a shard's stream, from here it is an object of the ledger's log |
| The shard lets go | `loggedWatermarks` → `Shard.recorded` → `discardThrough` | One mark, two names: `logged` in the ledger and flush is `recorded` in the shard. (`edge/src/recorded.ts` is about a third thing, recording rules.) Admitted, committed, logged, recorded and discarded are never listed side by side |
| After the flush | `noteFlushed` → `maintainTenant` → `nudge` → `Publisher.alarm` → `attemptStaged` → `commit` | `commit` is 365 lines. Then: what does an operator see when this fails? Nothing (finding 5) |

A table of ten words (stream, segment, log segment, unit, admitted, committed, logged, recorded, discarded, live) at the top of
`contracts/README.md` would have saved me the most time of anything in this list, for the least work. Rename the ledger's
kind to `LogSegment` in the code at the same time.

## What is good, and should be the pattern

- **Answers are typed and closed.** Every call between components returns a union of named outcomes, and every caller
  treats a status it does not know as a failure (`edge/src/route.ts:109`, `flush/src/flush.ts:394`,
  `compact/src/compact.ts:586`). This is why independent releases of the parts can run side by side.
- **Decisions as pure functions**: `chooseJob` (`compact/src/compact.ts:280`), `shard/src/pool.ts`, `sketch.ts`, `tail.ts`. They are
  the parts I read once.
- **One door for each kind of thing**: `Collector` for every metrics decoder (`edge/src/batch.ts:95`), `openSchema` for every
  Durable Object's storage (`contracts/schema.ts:193`), `validBasePool` for a pool's name (`shard/src/pool.ts:110`). Findings 1
  and 7 ask for more of the same.
- **`flush/`**: it keeps no state, its header says the protocol in six steps, and every step can be cut off and run again.
- **The publisher's deadlines** (`publisher/src/publisher.ts:726`): a row per job, one alarm at the earliest. The shard works
  its alarm out again with two queries per tenant after every commit (`shard.ts:2010`), the ledger keeps a time in memory;
  the publisher's way is the one to copy.
- **The edge's decoders and the engine** are commented the way the rest should be: what must hold, and no history. Of 37,000
  lines of Rust, 56 cite a decision or a review; `edge/src/spans.ts`, `logs.ts`, `otlp.ts`, `pb.ts` cite none.
- **Formats have a registry and golden files** (`*/src/formats.ts`, `test/golden.ts`), and tests cut the code off at named
  steps through hooks (`FlushHooks`, `CommitStep`) instead of timing.

## Findings, by what they cost the next engineer

Size is what the change touches: S is one component and under about 100 lines, M is hundreds of lines, most of them
moved, in one or two pull requests, L is several pull requests that each stand alone.

### 1. What a signal is, and what a table is, is written down in some thirty places

A new table or signal starts with this list, and nothing fails when one entry is missed.

| What | Where |
|---|---|
| Types | `contracts/ledger.ts:13`, `:15`, `:27`; again in `query/src/signals.ts:36`. The signal: `edge/src/route.ts:39`, `query/src/shards.ts:24`, `shard/src/pool.ts:96`, and spelled out as `'traces' \| 'logs'` in twelve more lines |
| Lists of tables | `contracts/ledger.ts:30–34` (four), `flush/src/flush.ts:335`, `compact/src/compact.ts:590`, `engine/wasm/js/index.ts:56–59` (three), `publisher/src/iceberg.ts:37–39` (three), `publisher/src/log.ts:348` |
| Per table | cost of a merge `compact.ts:125`, `:137`; Iceberg definitions `iceberg.ts:57` and `:193`; retention `janitor/src/janitor.ts:92` |
| Inside expressions | the key pattern `compact.ts:465`; the hour in a `spans` key, taken out in six ways (`compact.ts:243`, `ledger.ts:208`, `iceberg.ts:366`, `publisher.ts:1717`, `:1791`, `:2095`); `table === 'spans'` and its like on 30 lines |
| The number of a signal in a batch | the 16-byte header check four times (`shard/src/tail.ts:352`, `flush.ts:330`, `query/src/shards.ts:43`, `query/src/tail.ts:269`), then `2` and `3` in the code |

`SIGNAL_TABLES` has three meanings: tables by signal number (`flush.ts:335`), a list (`compact.ts:590`), tables by byte
in the engine's ABI (`engine/wasm/js/index.ts:58`). And the names give the history away: `Table` means the two metric tables,
`SignalTable` the three others, `LedgerTable` all five. A rollup table is neither of the first two.

*Change.* One file, `contracts/signals.ts`, that everything else asks. Rename `LedgerTable` to `Table` and today's `Table`
to `MetricTable`. Per-table facts that belong to one component stay there as `Record<Table, …>`, so the compiler asks
for the missing one. Keep the publisher's list of tables it can read (`log.ts:348`): it is pinned on purpose, and a test
fails until someone has taught the reader the new table.

```ts
// contracts/signals.ts
export const SIGNALS = {
  metrics: { byte: 1, pool: '',        tables: ['metric_samples', 'metric_series'] },
  traces:  { byte: 2, pool: '/traces', tables: ['spans', 'trace_index'] },
  logs:    { byte: 3, pool: '/logs',   tables: ['logs'] },
} as const
export type Signal = keyof typeof SIGNALS
export type Table = (typeof SIGNALS)[Signal]['tables'][number]
export const HOUR_PARTITIONED: ReadonlySet<Table> = new Set(['spans'])

/** The signal of a stored batch, or null when the bytes are no batch this release knows. */
export function batchSignal(payload: Uint8Array): Signal | null { … }
/** Everything a data file's key says. The one parser; `dataKeyPrefix` is the one writer. */
export function parseDataKey(key: string): { cell: string; table: Table; tenant: string; day: string; hour: number | null } | null { … }

// flush/src/flush.ts, before                                        // after
const SIGNAL_TABLES: Record<1 | 2 | 3, …> = { 1: […], 2: […], 3: […] }
if (signal !== 1 && signal !== 2 && signal !== 3) throw …            const signal = theOneSignal(payloads)   // batchSignal, or refuse
if (signal === 1) files = engine.encodeSegment(payloads)             const files = ENCODERS[signal](engine, payloads)
else { const encoder = signal === 2 ? … : …; … }                     mustBeOf(SIGNALS[signal].tables, files)
```

*Size:* M, in about 20 files, mostly deletions. *Risk:* low: no byte on disk or on the wire changes, the golden files hold
that, and the compiler finds the rest.

### 2. Metrics and "signals" are two programs

Spans and logs were added beside metrics rather than through them. Each pair below does the same steps in the same order.

| Twice (or more) | Lines | What really differs |
|---|---|---|
| `compactStep` and `signalStep` (`compact.ts:490`, `:603`) | 98 and 57 | two files per unit instead of one; which engine call |
| `SpanCollector` and `LogCollector`, `build` and `encode` (`edge/src/spans.ts:380–465`, `logs.ts:336–417`) | 86 and 82 | 13 lines: the signal byte, the list of columns, three constants that follow from it |
| Values of OTLP attributes (`otlp.ts:481`, `:702`; `otel.ts:105`, `:307`), with key-values, base64, varints and the export response | about 220 each | metrics refuse bad UTF-8, the others repair it (on purpose, `BATCH.md`); a map becomes text with its keys as sent and NaN as `null` for metrics, with sorted keys and `"NaN"` for the others, which `BATCH.md` states for the others only |
| The four handlers (`edge/src/index.ts:118–296`) | 50, 43, 42, 35 | how the body is packed, which decoder, how a refusal is written |
| Iceberg definitions, schema, name mapping, statistics (`iceberg.ts:57`, `:87`, `:133`, `:564` and `:193`, `:103`, `:338`, `:616`) | about 70 and 180 | nothing: the metric form is a special case of the other |
| `resync` and `rebuildStep` (`publisher.ts:2252`, `:2364`) | 85 and 84 | one is cut into invocations; "as `resync` writes it", says the comment |
| Queue consumers (`flush/src/consumer.ts:122`, `stack/src/maintain.ts:444`) | 77 and 75 | what a group is; the delays, 5 s to 300 s and 15 s to 600 s |

*Why it hurts.* Every change is made twice and reviewed twice, and the second place is found by memory. The next
table or signal makes a third.

*Change.* In this order, one pull request each: compaction, the two collectors, the handlers, the OTLP values, the Iceberg
definitions, `resync`. Compaction as the example; `chooseJob` has been generic since spans came, only its callers are not:

```ts
// before: compactStep, 98 lines, and signalStep, 57 lines and 9 parameters, both: plan → choose → price →
//         record of inputs → fetch and merge → check rows → name → PUT → too slow? → replace → its four answers
// after: that sequence once, over what is merged together
interface Kind { tables: readonly Table[]; units(plan: Plan): { units: Unit[]; strays: Span[] } }
const KINDS: readonly Kind[] = [
  { tables: ['metric_samples', 'metric_series'], units: samplesWithTheirSeries },
  { tables: ['spans'], units: oneFileEach }, { tables: ['trace_index'], units: oneFileEach }, { tables: ['logs'], units: oneFileEach },
]
export async function compactStep(run: Run, kind: Kind): Promise<StepResult> {
  const { units, strays } = kind.units(await run.ledger.plan({ tables: kind.tables }))
  const { job, nextDueAt } = chooseJob(units, run.now, run.policy, strays, kind)
  if (!job) return { status: 'idle', nextDueAt }
  const priced = price(job, run)                       // 'budget', 'too_many_inputs', or what it will cost
  if (priced.status !== 'ok') return priced
  const merged = await mergeAndCheck(run, kind, job)   // one table at a time; rows may only shrink to the largest input
  return merged.status === 'ok' ? swap(run, job, await putAll(run, job, merged.files)) : merged
}
```

`compactTenant` then goes over the kinds.

*Size:* M six times; each removes about the smaller half of its pair. *Risk:* low for compaction, Iceberg and the consumers (both halves have
tests, and the outputs are compared byte for byte by golden files); medium for the edge, whose decoders are the hot path:
keep the metrics `Collector` as it is, and hold the encoders to the same bytes on a recorded corpus.

### 3. Three classes hold 23% of the data path

| Class | Lines | Methods | Fields | Jobs in it |
|---|---|---|---|---|
| `Publisher` (`publisher.ts:515`) | 2,233 | 84 | 5 | deadlines, reading logs, re-basing in steps, planning, committing, rebuilding from R2, expiry and sweep, deletion hand-off, checking |
| `Ledger` (`ledger.ts:483`) | 1,903 | 79 | 29 | the RPC, starting an incarnation, draining the outbox, checkpoints, rebuilding from R2 (650 lines), deletion |
| `Shard` (`shard.ts:693`) | 1,413 | 65 | 24 | group commit, grants, load and room, byte rate, active series, sealing and notifying, tail reads, registration |

*Why it hurts.* Everything private is visible to everything else. To change the byte rate I had to find out which of
65 methods touch its levels and the grants it counts: 15 do, between lines 769 and 2011. The largest functions are
here too: `Publisher.commit` is 365 lines, and its second half depends on four collections that a generator inside its first half fills
while something else iterates it (`publisher.ts:1907–1918`, read at `:2134–2185`).

*Change.* Move, do not redesign. The Durable Object keeps the storage, the transactions, the alarm and the RPC methods; a job
becomes a class or module that is given `sql` and its settings, has no `await` of its own, and is called inside the same
transaction as today. `sketch.ts` and `tail.ts` were taken out of the shard this way and are now the easiest parts of
it. No table and no stored byte changes. The smallest first, as the pattern:

```ts
// shard/src/rate.ts: the map at shard.ts:716, the four methods at :1006–1058, the loop at :1470
/** One tenant's ingest level, kept as time: a changed rate never re-prices what is stored. */
export class ByteRate {
  constructor(private sql: SqlStorage, private cfg: () => Pick<ShardConfig, 'rateWindowMs' | 'tenantMaxBytes'>) {}
  /** Null, or how long to wait. Refuses only at or above the window: below it a batch of any size is let in. */
  wait(tenant: string, bytesPerSecond: number, heldBytes: number, now: number): number | null
  /** After the transaction that stored a batch. */
  stored(tenant: string, at: number, bytes: number, bytesPerSecond: number): void
  /** The storage was read again: levels are rebuilt from the `batch` rows when next asked. */
  forget(): void
}
```

Then, each on its own: the shard's `Room` (grants, load, reclaim: `:940–990`, `:1081–1189`), `Registration` (`:1853–2000`); the
ledger's `rebuild.ts` (`:1732–2384`), `drain.ts` with the checkpoints (`:1171–1650`); the publisher's `verify.ts` (`:2611–2746`,
which only reads), `rebase.ts`, and `commit` cut at the six points its own `CommitStep` hooks already mark.

*Size:* L, eight moves of 60 to 650 lines. *Risk:* medium. Two properties must survive each move: no `await` between a check and what it
admits, and one transaction per change. The shard's suite tests both; check that the ledger's and the
publisher's do before moving their code. Mutation lists name the file and the exact line they break: point the entries to the new file with each move
(`node scripts/mutants.mjs --check` finds the stale ones). The publisher has no such list, so write down first which test guards which property.

### 4. The comments tell the project's history

26% of the lines are comments, a third in `shard.ts`. Many are excellent. But **477 lines cite something**: 365 decision numbers,
160 review findings, 174 times the word "review" or "re-check", 58 dates.

- **A finding's id cannot be looked up.** "M-1" is the title of about 60 findings in 33 files under `design/` and `spec/`. The reason
  usually stands in the same sentence, so the id adds only a search.
- **Past behaviour is described at length**: "[1, 0] matched none either but read every live metric_series row to learn it, once
  per segment since D90" (`flush.ts:404`), "Before D89 only the metric tables were looked at, so…" (`maintain.ts:311`).
- **What is wrong hides among it** (defect 5), and so do a comment above the wrong function (`maintain.ts:404`, `stack/src/index.ts:63`)
  and seven comments that call a table `stage` which the SQL calls `rebase_stage`, while an older table named `stage` still exists.
- **Tests carry it on**: 154 of 786 test titles name a review or a decision, and six files are called after one
  (`review.test.ts`, `bounds.recheck.test.ts`, `steps-review.test.ts`, …). The titles themselves are good sentences about what
  must hold; the file name should say the subject.

```ts
// before (shard.ts:996)
/**
 * `tenant`'s level (D85; contracts/BATCH.md "Ingest byte rate"). Built the first time it is needed
 * after `load` by replaying the tenant's `batch` rows that carry a rate (`batch.rate`, schema v4;
 * a row keeps `at`, `bytes` and `rate` for `fingerprintTtlMs` whatever happens to its payload), in
 * the order they were stored, with `charge`, as `commitGroup` adds them: the cached and rebuilt
 * levels are the same function of the rows (second re-check B-1). The read goes newest first and
 * stops at a row whose level must have drained before the next one: after a row the level is at
 * most the window plus one admission (at most `tenantMaxBytes`) at that row's rate (re-check M-5;
 * the early stop, m-3). Every statement names the tenant.
 */
// after
/**
 * The tenant's level (contracts/BATCH.md, "Ingest byte rate"), cached. Rebuilt by replaying its
 * `batch` rows through `charge`, which also adds the new ones, so an eviction cannot change a
 * level. Reads newest first and stops at the first row that must have drained before the next:
 * after any row the level is at most the window plus one full buffer.
 */
```

*Change.* First correct the wrong ones (defect 5). Then a rule in AGENTS.md: a comment says what must hold and what breaks
if it does not; a decision number may stand once, where someone would otherwise undo the decision; review ids, dates and
"before Dnn" go into the commit message. Then clean a component in one commit before its refactoring (finding 3).
*Size:* S, then M per component. *Risk:* none that cannot be checked: compiled without comments, the code before and after must be
identical, and CI can say so.

### 5. What fails in the background leaves no trace

Nobody waits for compaction, publication or deletion, so a log line is the only way to learn that one has stopped.

- Publisher: 5,856 lines, no log line, and `catch(() => undefined)` around its three jobs (defect 1).
- Compaction: four kinds of error, each with a sentence that explains it (`compact.ts:540`, `:552`, `:572`, `:577`). Only a Workflow
  that is not deployed reads them; the maintenance line has counts.
- Maintenance: what went wrong is put into `outcome.why`, and `handleQueue` drops the outcomes (`stack/src/index.ts:115`), where it prints
  flush's.
- What there is, 29 calls, begins in eleven different ways. Flush prints the class of an exception but never its text, because
  the text can quote a tenant's label names (`stack/src/index.ts:101`); the shard, the ledger and the janitor print the text.

```ts
// before, publisher/src/publisher.ts:711
await this.publish(tenants).catch(() => undefined)
// after: every failure is said once when it starts, and again only when it changes
const report = await this.publish(tenants).catch((e) => failedAs(tenants, e))
for (const t of report.tenants) {
  if (this.statusChanged(t)) log.warn('publish.stuck', { cell: this.cell, tenant: t.tenant, status: t.status, detail: t.detail })
}

// before, stack/src/index.ts:115: what the consumer returns is dropped
await consumeMaintBatch(batch, env, engine, { … })
// after: one line per outcome, with the reason, as flush has
for (const o of await consumeMaintBatch(batch, env, engine, { … })) log.info('maintenance', lineOf(o))
```

*Change.* (a) One `log(event, fields)` for the data path: JSON, the same field names everywhere, and one rule for texts
(our own typed errors carry a safe `detail`; of anything else, the class). (b) Use it for the three cases above and for `full`
(defect 3).
*Size:* S for (b), M with (a). *Risk:* low: nothing changes but what is said.

### 6. A few functions decide too much at once

- **`flushTenant`** (`flush.ts:436`, 137 lines, seven levels): the pending list, the gap check, writing ahead, admitting in order,
  waiting for the log, starting over, and the report. As steps: `readPending`, `checkGap`, `admitInOrder` (which owns the
  writes in flight and waits for them in its `finally`), `awaitLog`, `summarise`; the loop around them is then ten lines. Remove
  `recheckAdmitted` first: it is off because it was slower when measured on Cloudflare, and only tests turn it on.
- **`appendAll`** (`edge/src/route.ts:462`): `attempt` is called four times, and after each call some statuses are looked at and others
  not. One loop with one decision serves all: `next(results, state)` returns done, refuse, or route again with a new map, a smaller
  cap or fewer series. `early.ts:106–122` then uses the same `refusalOf(results)` instead of its own copy of the
  ranking. Replace the ten parameters, and the `stored` object that is written through, with one `Request` value.
- **`reserve` and `admit`** (`shard.ts:1201`, `:1300`): the shared checks as one ordered list with the reason for the order, used by
  both; each keeps what only it has (duplicates' answers, active series). Settle defect 4 while doing it, in `BATCH.md`
  first. Replace the bare booleans (`roomRefusal(…, first, true, req.hold === false)`, `:1252`) with named fields.

*Size:* M, three pull requests. *Risk:* medium: this is the write path. Its suites are good (182 cases for the shard, 154 for the
edge), so write the missing case for the order of the checks before moving them.

### 7. Shared things live inside components

- **The shard has no contract.** Its requests and answers (`AppendRequest`, `ReserveResult`, `TailResult`, …, about 180 lines) are in
  `shard/src/shard.ts:380–556`, and edge, flush, query and stack import that file; edge takes a value from it
  (`edge/src/limits.ts:1`). `contracts/README.md` lists `../shard/src/shard.ts` as if it were one.
- **Libraries without a home**: the pool map (`shard/src/pool.ts`, used by edge, flush, query and control), its cached reader (`edge/src/route.ts:292`,
  used by query), the tail filter (`shard/src/tail.ts`, run again in query), `putFile` (`flush/`, used by compaction), key check and
  errors (`edge/`, used by four Workers; see the services' review).
  The price is not size: 18 of query's 212 KB come from edge and shard, and less than 5 KB in each of the other three [run]. The price is that
  nobody who edits `edge/src/auth.ts` or `shard/src/tail.ts` can see that other Workers run it.
- **`contracts/rules.ts`** (1,094 lines) is not what the ruler compiles against; it has a copy of its own (see the services' review).
- **Small things written several times**: `within` (`shard.ts:671`, `janitor.ts:83`), bytes as hex (five times), "read a KV record, keep it 30 s, keep
  the last good one if a newer release wrote it" (`edge/src/auth.ts:86`, `route.ts:174`, `:292`), the text of an unknown exception (20 times),
  six connections to R2 (five ways).
- **Settings are read in five ways**:

| Component | From | A wrong value |
|---|---|---|
| Shard | an object in storage, 28 fields each listed three times (`shard.ts:47`, `:133`, `:179`) | refused, with the reason: the best of the five |
| Publisher | rows in storage | three of the fields are checked, the others taken as they come (`publisher.ts:639`) |
| Ledger | environment, `Number()` | defect 2 |
| Flush | JSON variable | outside its range: ignored (`stack/src/index.ts:72`) |
| Maintenance | JSON variable | used as it is (`stack/src/index.ts:54`) |

*Change.* `contracts/shard.ts` for the types (the shard implements it, nobody imports `shard.ts` for a type), with `FLUSH_MESSAGE_VERSION`,
which exists twice. A directory `lib/` for the pool map, the tail filter, the cached record, `within`, the hash and the limiter: no
component's code, no bindings, tested by itself; say in AGENTS.md that it exists. One table of settings, `{ default, rule }` per
field, from which type, defaults and check are derived, for all five.
*Size:* M, moves only, then S per setting reader. *Risk:* low.

### 8. 24,794 lines of old releases are compiled with today's code

Ten earlier versions of the shard, ledger and publisher are kept as source (`shard/bench/{prebounds,prereg,asbuilt}`,
`ledger/bench/{before,prereg,asbuilt}`, `publisher/bench/before`, `publisher/test/{m6,d64,n1}`), more lines than the data path itself
has. They serve a good purpose: the tests roll back to the release in production and forward again.

*Why it hurts.* Every search finds five publishers. Every `tsc` checks them, so a change to a shared type must keep dead code compiling;
one copy has been edited for that (`ledger/bench/before/ledger.ts`). And they are not the old releases: they import today's
`contracts/ledger.ts`, with its codecs, and `shard/bench/prereg` runs today's `tail.ts` and `sketch.ts`. An incompatible change to a codec
would change "the previous release" with it, and the rollback test would pass.

*Change.* A script that builds a release's object from its commit into one JavaScript bundle (`git archive`, `esbuild`), kept by
commit id under `test/releases/`, generated and marked as such; the tests load the bundle; delete the sources. Start with
the publisher's `n1`. *Size:* M. *Risk:* low, and the tests get stronger: run each once against both forms and compare.

### 9. In the engine, reading traces and logs lives in the ABI

The crates are well cut: storage, three languages, no I/O anywhere, sources behind traits. One thing is out of place.
`viz-query` knows only metrics. What it does for metrics (which files, which row groups, memory, sessions) is done for traces and logs in
`wasm-query` (`traces.rs` 1,938 lines, `sigfiles.rs` 981, `logs.rs` 517), a crate that calls itself "a plain C ABI over `viz-query`". The 46
operations of that ABI are described in a prose table, decoded by hand in Rust and encoded by hand in `js/index.ts`; the write
module has a second, older binding with its own `call`, trap handling and offsets (`engine/wasm/js/index.ts`).

*Change.* When the next trace or log operator comes: move those three files into a crate `engine/signals` (or `viz-query`), taking plain values,
and leave only decoding and encoding in `wasm-query`. Before that, and cheap: one `abi.ts` with `call`, the trap rule, the `Request` builder and a
reader, used by both bindings. *Size:* S for the binding, L for the crate. *Risk:* low for behaviour (1,797 lines of tests move
along); the module's size and memory must be measured again, as they decide what a Worker can hold.

### 10. The ledger can be asked one question, the plan of one table

So everything is asked through it. Flush learns one number by asking for files between the end of time and 1970 (`flush.ts:402`).
Compaction and the query service each need two tables of the same version, ask twice, compare and start over (`compact.ts:393`, up
to ten times; `query/src/coordinator.ts:236`). Maintenance lists every live file of up to five tables to learn the oldest day (`maintain.ts:293`).

*Change.* `plan({ tables, minTs, maxTs })`, answered at one version; `stream(shard)` for the marks of one stream (incarnation, committed, logged),
which also replaces fetching every stream's mark each time flush polls; `oldestDay(tables)`. *Size:* S to M; the contract first. *Risk:*
low, with the usual rule that readers of an answer come one release after it exists.

## What the next features will run into

| Feature | What it meets today | Do first |
|---|---|---|
| Rollups | The ledger, flush, compaction, the publisher and the engine's binding list the tables one by one, and a rollup table is neither a "metric" nor a "signal" table. A rollup is a merge of closed files into another table, which `chooseJob` cannot say yet. Its retention fields exist in control and are read by nothing | 1, 2 (compaction), 5 |
| OTLP histograms | Refused in three places (`otlp.ts:392`, `:627`, `prw.ts:81`). The classic kind becomes several series per point: one function on `Collector`, called by both decoders, if the values are decoded once (finding 2). The native kind needs a new column in batch signal 1, which `tail.ts:361` takes apart by hand | 2 (OTLP values); decide the batch's version in `BATCH.md` |
| Live tail | Two gaps. `commitGroup` has no point "after the commit" that something could listen to: the rate, sealing, notifying and answering are written into it one after the other. And the tail filter drops or keeps a log batch whole (`tail.ts:367`): no filter by label or text exists on the shard's side | 3 (the shard), then a filter for signal 3 in `tail.ts` |

## What can be deleted

| What | Lines | Why it is safe |
|---|---|---|
| `recheckAdmitted` in `flush.ts`, `consumer.ts`, `stack/src/index.ts`, and `flush/test/recheck.test.ts` | about 170 | Off since it measured slower; only tests turn it on. Move the two cases of `flush.test.ts` that hold for both settings to the one that stays |
| `Compact`, `CompactWorkflow` (`compact/src/index.ts`) and its test | about 100 | In no deployed Worker (`deploy/workers.json`). Update `DESIGN.md` §5.2 |
| `Flush.fetch` (`flush/src/index.ts:41`) | 18 | Only its own tests call it |
| `Publisher.unpublished` and its type (`publisher.ts:265`, `:841`) | about 35 | Always answers with an empty list |
| The second `FLUSH_MESSAGE_VERSION` (`consumer.ts:35`) | 1 | The shard's is the one written |
| The readers of the first log layout (`log.ts:1033–1159`, `:531`; `ledger.ts:1687`, `:2280`) | about 240 | **Not yet**: only once a listing of R2 has shown that no tenant holds an object of that layout |
| The copies of old releases | 24,794 | Finding 8 |

## What I would leave alone

- **The protocol**: two watermarks, the outbox and the log in segments, tombstones, precedence. It is the part with the most
  care in it, and it is right as far as I could follow.
- **`edge/src/batch.ts` `addSeries`, `pb.ts`, `snappy.ts`, `meter.ts`.** Written by hand for a measured reason (a Worker's memory and
  CPU per request), each with a small interface. A library would be larger and slower. Keep the metrics collector apart from the one
  for spans and logs: it groups by series, they do not.
- **`contracts/schema.ts`**, `shard/src/sketch.ts`, `publisher/src/avro.ts`: small, closed, tested.
- **`PUBLISHED_TABLES` in the publisher's reader** and the versions it knows: a second list on purpose.
- **Two readers of the ledger's log**, one in the ledger and one in the publisher. The publisher must be able to disagree with the ledger;
  `verify` depends on it. Share the parsing of a segment and of its key, not the replay.
- **Two long functions in the evaluators** (`funcs.rs:434`, 413 lines, one arm per template function; `eval.rs:1254`, 310, PromQL's aggregations).
  Splitting them would spread a table over files.
- **A framework for Durable Objects.** Three objects with one alarm each do not need one; the deadline rows of the publisher are enough.
- **`verify`** in the publisher: nobody calls it in production, and it is the best test the publisher has. Move it, keep it.

## Order of work

Each step leaves every suite green and can be the last one.

1. **Defects 1 to 3**, one test each, in two pull requests: `publisher/` (1), `ledger/` and `flush/` (2, 3). They need no refactoring.
2. **Correct the wrong comments, add the table of words, write the rule for comments** (defect 5, finding 4). No code changes.
3. **Deletions** (the first five rows above).
4. **`contracts/signals.ts`** and the renamed types, then **`contracts/shard.ts`** and `lib/` (findings 1 and 7). Contracts in their own commit, then
   one component at a time: the old names stay as aliases until the last one has moved.
5. **One compaction step** and `plan({ tables })` (findings 2 and 10). Rollups can start after this.
6. **Bundles instead of old sources** (finding 8), before the classes are taken apart: from here on a type can change without touching dead code.
7. **The shard**: comments cleaned, then `ByteRate`, `Room`, `Registration`, then one list of admission checks (findings 3 and 6). Live tail can start after this.
8. **The edge**: one pipeline for the four handlers, one reader of OTLP values, one columns class for spans and logs, one loop in
   `appendAll` (findings 2 and 6). Histograms can start after this.
9. **The ledger's rebuild and drain, the publisher's `verify`, `rebase` and `commit`** (finding 3), and one table definition for Iceberg.
10. **The engine** (finding 9), with the next operator for traces or logs.

## How this was measured, and what was not done

- Lengths, nesting, parameters, comment shares: a script over the TypeScript syntax tree of the 53 source files of these areas (24,023 lines,
  939 named functions, of which 46 are longer than 60 lines and 10 longer than 100), measured here. For Rust, matching of braces: 82 files, 1,528
  functions, 21 longer than 100 lines; approximate.
- Citations, copies, importers, log lines, table names: `grep`, counts given as found. "Not deployed" means: in none of the seven Workers of
  `deploy/workers.json`.
- The text of a map as a metric label: the real `decodeOtlpJson`, bundled and run in node. How the other signals write such a map was read, not run.
- What a Worker takes from another component: the byte counts of esbuild for query, control, ruler and mcp, not minified.
- Defect 2: the three expressions evaluated in node.
- Not done: no suite was run and no stage was used. No number here is a measured time or cost, and none is from Cloudflare. That the shard's
  alarm costs two queries per tenant after each commit is read, not timed. `contracts/oauth.ts` and the Rust sources were read only as
  far as their module structure; benches and spikes were not reviewed.
- By the rule of this review, what could be used against a running viz is told to the owner and not written up in the repository until it is fixed.
