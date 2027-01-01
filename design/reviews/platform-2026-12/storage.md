# Storage: what happens to data after it is accepted

Reviewed on 2026-12-24 at `main` c98a86f: buffering, writing to R2, compaction, the ledger, publication as Iceberg
tables, retention, deletion and recovery. "The stage" is the review stage on Cloudflare. "The lab" is the same
Workers and objects in one `wrangler dev` on the review machine, with faults injected.

## Verdict

viz keeps its first promise: everything acknowledged came back exactly once and to the bit, while buffered, once in
files, after each merge and in the published tables, with late, rewritten and repeated data included. The tables are
really open (DuckDB and PyIceberg read them and agree with the query API), but no user can reach their own, and the
documentation misleads about two things that cannot be undone: how soon data is deleted, and rollups that do not exist.
Recovery works where it is automatic; where it needs a person there is no procedure, no tool that can be called, and
little chance that anybody is told.

## Matrix

"Test" is a test of this id in `e2e/suites/storage.e2e.mjs` (STO-12: `storage-soak.e2e.mjs`), run against the stage.

| Id | What a user can do | Result | Evidence |
|---|---|---|---|
| STO-01 | Get metric samples back exactly, to the bit, while buffered and once in files | works | Test, checked on every poll while rows move to files. By hand: 20 series over midnight, 15 awkward doubles |
| STO-02 | Get log lines back exactly: order, unicode, 60,000-character lines, metadata, several lines at one instant | works | Test. By hand: 15,247 rows |
| STO-03 | Get spans back exactly: ids, nanoseconds, typed attributes, events, links, status | works | Test. By hand: 1,498 traces, 5,992 spans, every field |
| STO-04 | Send samples late, send a request twice, rewrite a sample | works | Test. By hand: 2,240 late samples sent twice are stored once; a rewritten sample has its later value |
| STO-05 | Repeat a push of logs or an export of spans | works | Test |
| STO-06 | Trust the day boundary, to the nanosecond | works | Test |
| STO-07 | Send 400,000 samples in one request | works | Test. By hand 440,000: 204 in 1.5 s, count, sum and maximum exact |
| STO-08 | Push 30,000 lines (6 MB) at once | works | Test |
| STO-09 | Send thousands of series with a few samples each | works | Test (2,000). By hand: 3,000 series with 4 samples each |
| STO-10 | Be told when a clock is wrong (metrics) | works | Test. Accepted from 1 h back to 5 min ahead; refused with the reason and the count, the rest stored |
| STO-11 | Be told when a clock is wrong (logs, spans) | works | Test. 24 h back to 5 min ahead; a span that ends before it starts is kept and marked `viz.clamped_end` |
| STO-12 | Send a handful of rows and find them in files after about ten minutes | works | Test: in files after 604 s (samples) and 605 s (log lines, spans); 255 answers on the way, all exact |
| STO-13 | Get the same answers after merges, and after a day is closed | works | Test: in each run 56 to 128 answers while files of all three signals were merged, all exact. By hand, the closed day: merged between 02:02 and 02:04 UTC; right after it every row of my data was exact in the query APIs and in the published tables |
| STO-14 | Shorten retention only after confirming it, or try it without effect | works | Test: 422 names each field, from and to |
| STO-15 | Keep others from changing retention | works | Test: 403 without `admin`, a stale version refused |
| STO-16 | Have expired data disappear | works, with a caveat | Lab: gone from queries 2 s after the maintenance run, which control asks for 2 min after the change. From R2 much later: STO-F1 |
| STO-17 | Keep rollups longer than raw samples | not implemented | Documented and accepted: STO-F2 (`todo` test) |
| STO-18 | See the retention that applies | works, with a caveat | Logs and traces are missing until they are set: STO-F7 (`todo` test) |
| STO-19 | Ask a dashboard for a range that starts before retention | works, with a caveat | Test (metrics, logs): 200 with what is left, or with nothing, and no word why. Prometheus does the same; the web app never mentions retention, and only an `admin` key can read it |
| STO-20 | Find out how to read their own tables | not implemented | STO-F3 (`todo` test) |
| STO-21 | Read the published tables with other software | works, with a caveat | All five tables, logs and traces too, equal what was sent, row by row, in DuckDB 2.0.1 and PyIceberg 0.12.0. Rewritten samples can appear twice for a while: STO-F8. For the operator only: STO-F3 |
| STO-22 | Find new data in the published tables within minutes | works | Measured on Cloudflare: 23 to 36 s (median per table) from the file to the snapshot, at most 123 s. Rows of a quiet sender wait up to ten minutes in the buffer first |
| STO-23 | See or set retention in the web app | not implemented | The app has no such setting |
| STO-24 | Have everything deleted and leave | not implemented | `control/README.md`, "Tenant deletion and off-boarding". The shortest retention is one day |
| STO-25 | Not notice that an object was evicted or restarted | works | Lab: shard and ledger evicted, answers exact |
| STO-26 | Not notice that R2 refuses writes | works | Lab, ten minutes: answers exact, writes accepted, everything written within 1.4 s of the next hourly sweep |
| STO-27 | Not notice a poisoned queue message | works | Lab: five kinds; each set aside in R2 with its reason after 3 s to 15.5 min, none blocks the queue. Nothing reads them: STO-F4 |
| STO-28 | Survive a ledger that lost its storage | works | Lab: rebuilt from R2, first exact answer after 202 ms, the same live files. While R2 is unreadable: 503, writes accepted |
| STO-29 | Survive a shard that lost its storage | works, with a caveat | Lab: rows in files are exact; buffered rows are gone and nobody is told: STO-F9 |
| STO-30 | Survive a ledger log that is stuck | works, with a caveat | Lab: answers stay exact, nothing reaches the log. Needs a person: STO-F4 |
| STO-31 | Survive a publisher that lost its storage | works | Lab: rebuilt from R2 with the same versions and snapshots |
| STO-32 | Survive a data file that vanished from R2 | works, with a caveat | Lab: 503 naming the file, never a silent gap; retrying cannot help: STO-F10 |
| STO-33 | Survive one damaged batch in a buffer | broken | Lab: all of the tenant's metrics queries answer 503 until somebody removes the batch, and nothing can: STO-F6 |
| STO-34 | Follow a written procedure when storage needs repair | works, with a caveat | `deploy/RUNNING.md`; for most states it can only say what not to do: STO-F4 |
| STO-35 | Be told that storage needs repair | broken | STO-F5 |
| STO-36 | Run one series cheaply | works | One sample every 15 s. Measured in the lab, in a deployment of its own, per hour: 240 requests, 6 writes to files, 110 R2 writes and lists (80 of them the publisher's, which tenants share), 70 R2 reads, 260 KV reads, 36 queue operations, 600 object calls and alarms. Measured on Cloudflare (00:45 to 01:45 UTC): 6 writes of 2 files each and 2 merges; 5 SQLite rows written per request in the shard. Modelled from these counts at list price: $1 to $2 a month, all of it inside what the paid plan includes |
| STO-37 | Cost nothing while idle | works | Measured on Cloudflare: a tenant whose last rows were in files at 00:46 UTC had no ledger call, no alarm and no R2 operation from 00:48 to 01:35, with the hourly timer at 01:07 in between. After that it is due once a day. One that has a monitor is still evaluated |
| STO-38 | Use every character a tenant id allows | works | Lab: one id holding all 64, through ingest, merges, publication, retention and recovery |

## Findings

### STO-F1, major: data past a shortened retention is not "deleted within minutes"; its files stay in R2 for a day or more, and in a quiet table without limit

- **Reproduce** (lab, four days of metrics, logs and spans, every grace period cut to 5 s): shorten retention from 30
  days to 1. Queries stop answering the old days with the next maintenance run (2 s; normally about 2 minutes after the
  change). After 78 s, 84 objects of the expired days were still in R2 and the publisher had released none. Two more
  commits of metrics and logs released theirs; 72 objects of `spans` and 3 of `trace_index`, whose tables had no new
  commit, stayed.
- **Expected:** "Data past a new retention is deleted within minutes" (`docs/pages/65-control.md:23`), and the 422 that
  asks for the confirmation says "deleted for good, usually within minutes of the change"
  (`control/src/ops-settings.ts:176`).
- **What happens:** that is true of answers, not of the data. With the default settings the files go after about 25
  hours (modelled: snapshots are kept 24 h, then 1 h of grace), and up to 6 hours later for a tenant that is quiet
  itself. S20 saw the unlimited case on Cloudflare (2026-12-05): an idle tenant's expired files were released only after
  a later commit.
- **Cause:** the publisher keeps the newest two snapshots whatever their age (`publisher/src/iceberg.ts:1074-1078`,
  `publisher.ts:145-150`), and the second newest still names the files. `publisher/README.md` ("in a quiet cell") and
  `design/DESIGN.md` §5.2 describe this correctly; only what users read does not.
- **Fix:** say both times in the documentation and in the 422 (an hour). Then let a waiting removal end by itself, for
  example with an empty commit once a day (small, in `publisher/`, a decision to record).
- **Repaired** (D113, point 13): a snapshot goes a day after another took its place, in a quiet table too, so no removal waits for a
  later commit; and the page and the 422 say both times, minutes for the answers and about a day for the files.

### STO-F2, major: retention for 5-minute and 1-hour rollups is documented and accepted, and there are no rollups

- **Reproduce:** `PUT /api/v1/control/settings/retention` with `{"value": {"metric_samples_days": 7, "metric_1h_days":
  365}, "confirmShorter": true, "dryRun": true}`: 200, and `effective` repeats `"metric_1h_days": 365`.
- **Expected:** a refusal, or no such field. `design/DESIGN.md:393` and `:462` say that no rollup is written or read.
- **What happens:** the settings page lists both as "5-minute rollups" and "1-hour rollups". Somebody who shortens raw
  retention and trusts the hourly tier for the year loses the history for good.
- **Cause:** `docs/lib/generate.mjs:100-106`, `control/src/ops-settings.ts:128-161`, `control/src/openapi.ts:357`.
- **Fix:** take both fields out of the documentation and refuse them until rollups exist (small; a stored value that has
  them must stay readable).
- **Repaired** (D139): both are out of the documentation and refused; what a tenant has stored may be sent back as it is.

### STO-F3, major: a user cannot reach their own Iceberg tables, and nothing says so

- **Reproduce:** search the 13 public pages, the OpenAPI document and the app for Iceberg, Parquet or DuckDB: no match.
- **Expected:** the repository's first sentence says metrics, logs and traces are "stored as Apache Iceberg tables"
  (`README.md:4`), and `design/DESIGN.md:101` that "External engines read the Iceberg tables".
- **What happens:** the tables are correct and open, for whoever holds the bucket's credentials:
  `SELECT … FROM iceberg_scan('s3://<bucket>/cell-0/iceberg/metric_samples') WHERE tenant = '…'` works as it is, for all
  five tables. That is the operator. By design a tenant gets access only in a cell of its own (`DESIGN.md` §3.3), and a
  deployment has one shared cell (`deploy/workers.json:33`).
- **Fix:** say what is true today, for tenants and for operators, with the query above (an hour or two). An export, or
  cells of one tenant, is a project and the owner's decision.
- **Half done** (2027-01-01): `deploy/RUNNING.md`, "Reading the tables with other programs", tells whoever runs viz how, with queries tried on Cloudflare.
  A tenant still has no access, and the public documentation does not say so yet.

### STO-F4, major: when storage needs a person, there is no procedure and no tool that can be called

- **Reproduce** (lab): put a foreign object where a ledger writes its next log segment. The log line says "operator:
  repair R2 or call restartFromSqlite()".
- **What happens:** nothing deployed can call it. The same holds for `rebuildFromLog`, `logStatus`, the publisher's
  `verify`, `sweepPending({ full: true })` and `listDeadLetters`: the READMEs of `ledger`, `flush` and `publisher` and
  `contracts/LEDGER-LOG.md:81` name them for an operator, and no route, script or Worker reaches them. Dead letters are
  written to R2 and read by nothing. `ledger/README.md:549` says "there is no repair tooling"; no page for operators does.
- **What does work:** "repair R2", taken as deleting the object that the log line names. The ledger went on at its next
  try, at most 60 s later, the waiting rows were written without further help, and every answer was exact throughout.
  Called by hand in the lab, `restartFromSqlite()` heals it at once.
- **Fix:** a page for operators with one entry per state in this review (half a day; the facts are here), and a way to
  read a ledger's state and call the two repairs (a day or two, with a security review).
- **The page is there (D120):** `deploy/RUNNING.md`, "Storage needs repair". The tool is not.

### STO-F5, major: nobody is told that storage needs repair

- **Reproduce** (lab): make a ledger stuck, or damage a buffered batch so that a tenant's queries answer 503, and ask
  `/healthz`: ingest, query and control are as healthy as before. It asks whether the Workers answer, not about data
  (`edge/src/index.ts:317` answers a constant).
- **What happens:** the only sign is a line in the Workers log: one per dead letter, one per try for a stuck ledger, none
  for a missing file. Deployments keep the logs of 1 % of invocations (`deploy/workers.json:13`), and Cloudflare decides
  that per invocation, so the one line about a dead letter is dropped 99 times in 100.
- **Expected:** `design/DESIGN.md` §5.3 says that publication lag "has its own alert" and that a scrubber "checks
  continuously" that the published tables equal the ledgers. Neither runs (`publisher/README.md:629`);
  `design/SELF-MONITORING.md` says "Nothing here is built".
- **Fix:** keep every log of the queue consumers and timers (a setting; check its cost first), and put stuck ledgers, dead
  letters and the age of the oldest unwritten segment where a check can read them (days).
- **Half done** (D113, points 9 and 11): a failure that lasts is said when it starts, when it changes and when it is over, and every run of the
  data path has one line that says what came of it. Still open: the logs of 99 invocations in 100 are not kept
  (`head_sampling_rate`), and no check asks for any of it.

### STO-F6, minor: one unreadable batch in a buffer stops all of a tenant's metrics, and nothing can step over it

- **Reproduce** (lab): overwrite the payload of one buffered batch with zeros, then restart the shard.
- **What happens:** every metrics query of the tenant answers 503 with `Retry-After: 1` and "a storage component did not
  answer; retry", also for times days before the batch. Logs and traces go on. Writes are still accepted with 204, but
  nothing from that batch on reaches files: after eight tries (15.5 minutes) the message is a dead letter, and each hourly
  sweep starts over. It was the same 18 minutes later, and no method of the shard sets one batch aside.
- **Expected:** refusing is the rule here (`AGENTS.md`, "Refuse rather than guess") and right. Missing are an end to it and
  an error that does not ask for retries that cannot help. Minor because it takes a damaged row; I know of no way that a
  sender could cause one.
- **Fix:** let an operator move one batch to R2 and go on, with the loss written down (a day; belongs to STO-F4).
- **Half done** (D113, point 14): the flush names the batches it cannot read, and `setAside` (`flush/src/aside.ts`) moves one to R2 and lets the
  stream go on, with the loss in one line. Still open: no command calls it, and the query's answer still asks for a retry.

### STO-F7, minor: the "effective" retention leaves out logs and traces

- **Reproduce:** `GET /settings/retention` for a tenant that never set it: `{"metric_samples_days": 30}`. A dry run that
  sets only `metric_samples_days: 60` shows only that, while logs and traces go back to 30 days.
- **Expected:** `effective` "is what applies" (`control/src/ops-settings.ts:109`).
- **Cause:** it is the stored value or `DEFAULTS`, never filled in from `KEPT_WHEN_ABSENT` (`ops-settings.ts:95`, `:139`).
- **Fix:** fill it in (small).
- **Repaired** (D139): with CTL-F9.

### STO-F8, minor: a rewritten sample can appear twice in the published tables until its files are merged

- **Reproduce:** send a sample, wait until it is in a file, send another value for the same time. On the stage, right
  after the second file was published, 22 of 63 times of the rewritten series had both values in PyIceberg and DuckDB. In
  the next reading, 27 minutes later, each had one, the later. viz's own answers were right throughout.
- **Expected:** `design/DESIGN.md:237` has every reader drop duplicates by row key. An outside reader is not told to, and
  no column says which row is the later.
- **Fix:** say so where the tables are described (small), with STO-F3.
- **Repaired**: `publisher/README.md`, "What is implemented", says it where it describes the tables, and how to count without the doubles.

### STO-F9, minor: when a shard loses its storage, the acknowledged rows it held disappear without a word

- **Reproduce** (lab): send 800 samples, delete the shard's storage before they are written to files, query them.
- **What happens:** 200 and an empty result, no warning in the answer, no log line; the only trace is a higher incarnation
  number in the ledger. Rows already in files are exact and new writes go on.
- **Expected:** `design/DESIGN.md:570` calls it "a declared loss"; nothing declares it. Minor because Cloudflare keeps an
  object's storage in several places and this should not happen.
- **Fix:** one error line and one record per lost incarnation, with the times it covered (small).
- **Repaired** (D113, point 11): the ledger's change that registers the new incarnation says what was lost and until which time the rows are in files,
  and one line at error level says the same.

### STO-F10, minor: a data file missing from R2 is reported as something to retry

- **Reproduce** (lab): delete a live data file that no query has read yet, and ask for its hour.
- **What happens:** 503 with `Retry-After: 1` for as long as the file is missing, with the storage key in the message;
  nothing is logged. For up to an hour a cached copy hides it. Never a silent gap, which is right.
- **Fix:** log it, and answer with an error that is not retryable once the ledger still lists the file on a second look
  (small).

### STO-F11, minor: the ingest page says that a refused request stores nothing

- **Reproduce:** send one good and one two-hour-old sample: `400 rejected 1 of 2 samples (1 timestamp older than the accept
  window); 1 written`, and the good one is stored.
- **What happens:** `docs/pages/30-ingest.md:111` says "A refused request stores nothing"; lines 33 and 104 of the same page
  say what really happens.
- **Fix:** "A 429 stores nothing, and retrying a whole request is always safe" (minutes).
- **Repaired** (D116): the page says for each status what is stored.

### STO-F12, minor: texts that describe storage as it is not

- `design/DESIGN.md` §13 says that production turns on registration before writes "in the release after edge maps the
  refusal to 503". No deployment sets `SHARD_REGISTRATION`, so it is off everywhere (`shard/README.md` says so).
- `janitor/README.md:223` and `stack/README.md:1186` say that spans and logs are never merged. They are: the stage has
  merged files of both, and I read them back.
- **Fix:** correct the texts (minutes), and decide about the switch.
- **Repaired**: the switch is on everywhere since 2026-12-24 (D111), and the three texts say what is so.

### STO-F13, major, repaired in #36: many small requests make a shard read a tenant's last 15 minutes again and again

Held back until the repair was in production (`dee51ce4`, 2026-12-24, 05:12 UTC). Anybody with a write key could bring it about, and honest senders did.

- **What happened.** A stored batch leaves a row behind for 15 minutes, so that a repeated request is recognised. When the oldest of these came due, the
  shard's alarm ran a `DELETE` and a `SELECT MIN(at)` that each read every row the tenant had there, and set the next alarm for the next
  row. So the work grew with the square of a tenant's request rate, whatever the size of the requests.
- **Why it mattered.** Rows read are billed to the operator, and the shards are shared by all tenants. There is a limit on bytes and on series, none on
  requests: 2,000 of one sample each, 201 a second from one client, were all accepted.
- **Measured on Cloudflare** (analytics API, the review stage, 2026-12-24). The reviewers' ordinary use, shard `shared/c1/7`, 01:10 to 01:15 UTC: 59 calls, 334 alarms,
  5,037,458 rows read, 2.6 s of CPU. My 2,000 requests, shard `shared/c1/4`: in the minute in which they fell due 127 alarms and 277,419 rows read, against 13 alarms
  and 6,000 to 11,000 rows in the minutes around it.
- **Measured here:** one alarm that forgets one batch read 1,506, 3,006, 6,006 and 12,006 rows with 500, 1,000, 2,000 and 4,000 batches stored.
- **Modelled from these** (list price, 25 billion rows a month included), for one tenant's steady rate on one shard: 1 request a second, nothing extra; 10 a second, about
  US$440 a month and 9% of the object's time; 33 a second, US$1,800 and a third of its time; 100 a second, US$5,600 and more time than the object has. A thousand
  processes that export directly every 15 s are 67 a second. A sustained rate was not tried on the shared stage, so the effect on other tenants is not measured.
- **The repair.** The alarm walks the rows in the order they came and stops at the first that is not due, for a minute's worth of rows at a time: what it reads is what it
  forgets. Its review: [shard-forget.md](../shard-forget.md). A limit on requests for each tenant is a question of its own and stays open.

## Not tested

- **Expiry and deletion on Cloudflare.** Retention counts whole UTC days, so nothing sent on the 24th could expire before
  00:00 UTC on the 25th, and its files go about a day later. What this review says about both comes from the lab, the code
  and S20. A check on the stage after 02:00 UTC on the 26th would settle it.
- **R2's own S3 endpoint.** I had no credentials for it. DuckDB and PyIceberg read a copy of the bucket through a local S3
  server, by the `s3://` names that the tables' own metadata holds.
- **Faults on Cloudflare.** All recovery results are from the lab, where R2, queues and alarms are Miniflare's.
- **A release in the middle of a flush or a merge, and large volumes:** `rv-ops`.

## Would the tests notice?

Each change below was made in a copy of the product and the suite run against it in the lab. Every one was caught; the
unchanged copy passes.

| Broken on purpose | Caught by |
|---|---|
| The write to files loses the first batch of a segment | STO-01, 02, 03 |
| A merge loses its smallest input | STO-03, 13 |
| The first value of a rewritten sample wins | STO-04 |
| Rows that are on their way to a file are invisible until they are there | STO-02, 03, 07, 08, 13 |
| A log query's range includes its end | STO-06 |
| Samples after the 300,000th of a request are dropped silently | STO-07 |
| A batch sent twice is not recognised | STO-04, 05, 10 (as 503: a unique index refuses the second) |
| Any age of sample, span and log line is accepted | STO-10, 11 |
| Shorter retention needs no confirmation | STO-14 |
| A dry run is stored | STO-14 |
| A stale version is accepted | STO-15 |
| Any key may change settings | STO-15 |

## What I ran

- **The suite** on the stage, twice in a row at 02:26 and 02:28 UTC on 2026-12-24: 15 passed, 3 known defects (`todo`), 107
  and 98 s. `storage-soak.e2e.mjs` on a quiet tenant at 01:19: passed in ten minutes.
- **By hand on the stage:** a data set of 18,900 samples, 15,247 log lines and 5,992 spans over several hours and both
  sides of midnight UTC, whose every value can be computed again. Compared row by row with the query APIs while buffered,
  once in files, with late data, after merges and after the closed day's merge, and four times with the published tables.
- **Small use:** one sample every 15 s for an hour on the stage (00:43 to 01:45 UTC) and for 45 minutes in the lab. The
  stage's counts are from Cloudflare's analytics API, the lab's from counters around its bindings.
- **Outside readers:** PyIceberg 0.12.0 with PyArrow 27.0.0 on Python 3.13, and DuckDB 2.0.1 with its `iceberg` extension.
- **The lab:** wrangler 4.164.0 on Node 22.24.0. Faults: evicted objects, deleted storage, R2 refusing writes, damaged and
  foreign objects, poisoned queue messages.
- **Load:** by 02:08 UTC 30.4 million samples, 636,000 log lines and 322,000 spans, nearly all of them filler. Nothing was
  created on Cloudflare; the cost is part of the review stage's.
