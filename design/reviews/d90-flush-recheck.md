# Review: D90 (the flush re-read), the logs rows price, `FLUSH`, and D91 (signals on for `main`)

Intended path: `design/reviews/d90-flush-recheck.md`. Reviewed: branch
`claude/cloudflare-observability-platform-ibaqya-signals-on` at `0b5e460`, against `origin/main`
(`git diff origin/main...HEAD -- flush compact stack query spikes design`). Reviewer did not write the
change and had only the repository. Date 2026-12-05. Everything here was measured on this machine
(local workerd through vitest) unless it says modelled; nothing was deployed.

## Verdict: approve with changes

No blocker. D90 cannot lose data as written: a segment is passed over only when the ledger's
committed watermark (same incarnation) covers it, and the shard is still told `recorded` only with
the ledger's LOGGED watermark (`recordLogged`, flush/src/flush.ts:514), while the ledger's contiguity
rejects any unit after a gap. Duplicate admission is harmless (a replay answers `ok`). The re-read
does not touch epochs or the gap check, and a ledger that went back is met as before
(`not_contiguous`, Restart). But the change's own tests do not pin what makes it safe or what it is
for (three surviving mutants, M-1), the evidence for "no measurable cost" leaves out the pair of rounds
at the production floor that points the other way (M-2), the re-read changes production's metric
flush in the "no switch" release with an unmeasured cost (M-3), and D91's "nothing acknowledged was
lost" is not something S19 measured (M-4).

## Findings

### Majors

**M-1. The D90 tests do not pin D90's safety or its benefit: three attacker mutants survive the whole
flush suite and the stack end-to-end suite.** (`flush/src/flush.ts:485-495`, `flush/test/flush.test.ts:268-325`)

- *R1, the saving is untested.* Dropping `isAdmitted(seg)` from `startWrite` (flush.ts:487) makes a run
  read, encode and PUT every segment it then "passes over". The two D90 tests count files on the
  result's entries, which are empty for a passed-over segment whatever was written, so they pass.
  D90's whole justification ("saves R2 writes and CPU") has no test.
- *R2, the safety the re-read relies on is untested on the re-read path.* A natural shortcut,
  `if (isAdmitted(seg)) await c.shard.recorded(…, seg.seqHi)` right after the re-read (tell the shard
  what the concurrent run admitted), survives. Failure scenario (reproduced, below): run B lists six
  segments; run A admits all six while the ledger's log is failing (committed, not logged); B's re-read
  passes over five and records them in the shard; the shard's alarm discards them; the ledger loses its
  storage and rebuilds from its log, which never had them. The final read is refused
  (`read: shards kept refusing the watermark`): rows gone. The existing "tells the shard only what the
  ledger has LOGGED" test covers only a single run's own units.
- *R3, a re-read of the wrong stream survives.* Taking the furthest watermark of any stream of the tenant
  as this stream's (keeping this stream's incarnation) passes over segments nobody admitted. The safety
  net still holds (the next unit is `not_contiguous`; the shard is not told), but the run reports
  `already_admitted` for segments the ledger does not have and ends `awaiting_log`, and no test has two
  streams of one tenant.

*Fix:* add the three tests in `rv-d90/reviewer.test.ts` (in the scratch area; reproduced in the
"Mutants" section): each passes on `0b5e460` and kills exactly its mutant. Add R1–R3 to
`flush/scripts/mutants.mjs`.

**M-2. D90's "Why" quotes only the floor-0 pair; the pair at the production floor (5 s) points the
other way, and the build measured is not the one shipped.** (`design/DECISIONS.md:5498-5502`,
`flush/README.md` item 5, `spikes/s19-signals-on/README.md:140-146, 349`)

S19's counterfactual table has two pairs. At floor 0 (o2/n2): 28,717 against 26,991 spans/s, 49.2 % against
51.1 % 429. At **5 s, the production floor** (o1/n1): old 26,046 spans/s, 56.3 % 429, flush invocation wall
p50 2.3 s, hot shard unrecorded p50 22.4 MiB; re-read **20,747 spans/s (−20 %), 63.0 %, 3.4 s (+48 %),
29.9 MiB**. Every metric in both pairs favours the old order; each cell is one round (n1 ran first, straight
after a redeploy). D90 and `flush/README.md` cite only floor 0 and conclude "did not change measurably".
The data cannot show that either way, and the omitted pair is the setting production runs. A plausible
mechanism exists: the re-read puts one ledger RPC on each segment's path (flush.ts:495, before the next
`startWrite`), on the tenant's single-threaded ledger that three or four concurrent runs, `addUnit`s and
queries already queue on; and duplicate runs used to act as hedges (whichever run is ahead admits).
Also, the stage ran `af849a6`, which also took `addUnit`'s answer as the watermark (S19 README:349); the
shipped code (`a069d7c` onwards) was not run under load. AGENTS.md (Evidence) asks for counterfactuals
with both sides tuned and failures reported plainly.

*Failure scenario:* production `main` at 5 s gets a lower ingest ceiling than D91 states, from a change
whose recorded purpose is efficiency. *Fix:* print both pairs in D90 and the flush README; before the
switch PR, re-run the shipped commit at 5 s, at least three alternated rounds an arm, and record it. If the
cost is real, re-read only when there is a sign of a concurrent run (a PUT answered `exists`, or
`writeSegment` returned null), or issue the re-read concurrently with `startWrite(i + 1)` instead of before it.

**M-3. The "no switch" release changes production's metric flush, and the re-read's cost on a tenant with
metrics was never measured.** (`flush/src/flush.ts:399-402, 495`; `ledger/src/ledger.ts:979-994`; D91 item 1)

D90 applies to every stream, metrics included, and is on by default: the first release of D91's plan changes
how production flushes metrics today, which D90 and D91 do not say. Each re-read is
`plan({ table: 'metric_series', minTs: 1, maxTs: 0 })`. Against the ledger's schema (`file_tbl_max` on
`(tbl, max_ts)`), SQLite runs it as an index range `max_ts >= 1`: every live `metric_series` row of the tenant
is visited and filtered by `min_ts <= 0` (measured here with the same schema and query in SQLite: 10,000
`metric_series` rows, 50,027 VM steps, 0 rows returned; with `minTs` = 2^53−1, 16 steps). DO SQLite bills
rows read. S19's tenants held no metric files, so its "about 30 ms" says nothing about `main`. Before D90 this
was once a run; now it is once per segment after the first (S19: runs of 12–14 segments). Modelled: at
production's 16 MiB ledger cap (about 16,000 live files, up to about 8,000 of them `metric_series`) and 0.1–2
re-reads a second, 2–41 billion rows read a month and a few ms of ledger CPU each call. That may stay inside
the 25 billion included, or exceed it by up to about US$16 a month; it was not measured, and Cloudflare's
analytics after release 1 would settle it.

*Fix (one line, no contract change):* `minTs: Number.MAX_SAFE_INTEGER, maxTs: 0` (an empty index range, as
the current call already uses an inverted range), for the once-per-attempt read too; say in D91 item 1 that
release 1 changes metric flush, and add the ledger's rows read to D91's watch list.

**M-4. D91's "nothing acknowledged was lost" was inferred from an end state that cannot detect the failure
D90 could introduce.** (`design/DECISIONS.md:5558-5559`; `spikes/s19-signals-on/README.md:205-207, 277`)

The evidence is "every sealed segment recorded, every ledger's outbox empty". A segment passed over and
recorded without being admitted (R2 above, or any future regression in this code) ends in exactly that state.
S19 did not reconcile accepted items against stored rows (neither did S18). D91 lists the claim as a reason
to switch on. *Fix:* on the next stage run of the shipped commit, count rows in each tenant's live `spans` and
`logs` files after compaction (or query counts) against the load's accepted spans and records, and record it;
until then, D91 should say "not measured: inferred from the end state".

### Minors

**m-1. Logs rows price: thin closed-day evidence, and D91 drops S19's caveat.** (`compact/src/compact.ts:137`;
D91 "What stood between", line 5522) 25 ms per thousand rows is 1.17 times the largest value measured, which
came from 4 closed-day invocations over one hour of logs; S19 itself says dense logs and a closed day of many
hours were not measured. Can it under-price into the 30 s limit? A run is held to 15 s of modelled CPU
(`MAINT_CPU_BUDGET_MS`), and merges to 8 s, so a kill needs the price to be under the real cost by more than
2 times. At S19's density the bytes price is 2.4 times what merges used, and the per-row cost would have to
exceed about 50 ms per thousand rows, 2.3 times the largest measured. That is unlikely if cost is linear in bytes and rows,
but a merge's sort grows faster than linear, and the largest closed-day merges were not measured. The
test and the `logs: 0` mutant hold (rerun here: killed). *Fix:* carry the caveat into D91's ceilings, and add
logs maintenance CPU against its price to the watch list. Measure a 24 h closed day of short lines before
relying on the 25.

**m-2. `mutants.mjs` does not make its module cache fresh, as the README says it does.**
(`flush/scripts/mutants.mjs:95`, `flush/README.md:388`) The path is `.vitest-mutant-cache/<index>`, never
removed. A second invocation on the same copy reuses each mutant's cache, which is the failure AGENTS.md
names. *Fix:* `rmSync(cache, { recursive: true, force: true })` first, or `mkdtempSync`.

**m-3. The new flush log line prints exception text verbatim.** (`stack/src/index.ts:90, 98`;
`flush/src/consumer.ts` `why = exception: …`) Tenant id and shard are already logged by maintenance, so they add
nothing new. But `exception:` carries whatever an engine or RPC error says, and engine errors can quote tenant
label names (`engine/storage/src/otel.rs:622`, `name {n:?}`). This is the first time those messages reach
Workers Logs. No secret was found in any path. *Fix:* log the reason class, and truncate or omit the message
after `exception:`.

**m-4. `FLUSH` bounds nothing above.** (`stack/src/index.ts:64-80`) Any non-negative number is accepted
(`maxConcurrentRuns: 1e9` lifts the memory bound of three runs; `logWaitMs: 1e9` holds a run for the whole
invocation). Production cannot set it through `VIZ_STAGE_VARS` (`deploy/configure.mjs:278` refuses outside a
stage); only a committed edit to `stack/wrangler.jsonc` could. If `recheckAdmitted: false` reached production,
the effect would be the pre-S19 order: duplicate writes, no safety change. *Fix:* clamp to sane ranges, and
have the deploy refuse `FLUSH` in production config, as it does other stage-only vars.

**m-5. D91's ingest ceiling is given in spans/s of one synthetic shape, and the search ceiling that binds first
is missing from it.** (`design/DECISIONS.md:5563-5569`) The bound S19 found is about 5.6 MiB/s through one
stream's flush. Spans/s depend on bytes per span, so give the bytes figure and the load's bytes per span. S19
models the trace-search ceiling at about 600 spans/s average (9 M in any 4 h), about 40 times below the
ingest ceiling. D91 (d) argues that `main` is "far above" in the ingest sense only. Put the 600 spans/s
(modelled) beside it for the owner's acceptance.

### Checked and found sound

- Stream and tenant of the watermark: the ledger stub is per tenant; the watermark is matched by shard
  name and then incarnation. Incarnations are time-based with random bits, so even a wrong-stream read
  would almost never match one (R3 had to force it).
- Retries, at-least-once, dead letters: a run that passes over segments ends `awaiting_log` until the
  log catches up, and its message is retried (consumer.ts). Nothing is acknowledged early.
- The six-connection limiter: the re-read is a Durable Object call, made one at a time per run and
  outside the R2 limiter, as before.
- `recheckAdmitted`: defaults to true (flush.ts:479), and the consumer and `FLUSH` set it only from a
  boolean.
- D91 rollback is real. Retention of `spans` and `logs` does not depend on `INGEST_SIGNALS`
  (janitor). Pending signal segments are still swept through their pending markers (`sweep.ts`, the
  `marked` list), and the flush consumer is ungated. The data stays readable when the switch returns.

## Tests and mutants run (on a copy of `0b5e460` in the scratch area, `rv-d90/tree`, never the checkout)

Each run: `env -u CLOUDFLARE_API_TOKEN -u CLOUDFLARE_ACCOUNT_ID`, `flock` on the machine lock per job,
`--maxWorkers=2`, a fresh `--fsModuleCachePath` (mkdtemp) per run.

- Baseline: flush 80/80, flush/test/flush.test.ts 26/26, stack `e2e` + `flushopts` 8/8, compact
  `budget` 8/8, `tsc --noEmit` clean in flush, stack, compact.
- A canary mutant (`throw` at the re-read) failed 14 tests, which shows that each run loaded the mutated copy.
- Authors' `node scripts/mutants.mjs` (flush.test.ts): **22 of 22 killed**, which confirms the README.
- Compact `logs: 0`: killed by "prices spans and trace_index by rows…".

Reviewer's mutants (runner `rv-d90/run-mutants.mjs`; whole flush suite plus stack `e2e`):

| Mutant | flush (80) | stack e2e (6) | Reviewer test that kills it |
|---|---|---|---|
| R1 passed-over segments still read, encoded and PUT (`startWrite` guard dropped) | **survived** | **survived** | "a run behind a concurrent one does not PUT the segments it passes over" (12 PUTs, expected ≤ 4) |
| R2 a segment passed over on the re-read is recorded in the shard at the committed watermark | **survived** | **survived** | "a segment passed over on the re-read is not recorded before the ledger logs it" (without the intermediate check, the end-to-end read is refused: rows lost) |
| R3 the re-read takes the furthest watermark of any stream of the tenant | **survived** | **survived** | "the re-read is of this stream…" (outcomes admitted, already_admitted, already_admitted) |

All three reviewer tests pass on the unmutated copy, and each kills only its own mutant (runner
`rv-d90/run-rt.mjs`). The tests are in `rv-d90/reviewer.test.ts`. They were not committed anywhere.
