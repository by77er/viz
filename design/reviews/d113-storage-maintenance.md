# Review: storage maintenance goes on when a merge fails, and merges are priced by what they hold (D113, points 1 to 8)

Branch `…-sec-data`, first round at c83da9b4 against 40f3a94a, second at 8f7933e5 (`compact/`, `stack/src/maintain.ts`, `stack/src/failed.ts`, the design text and
S28). Independent review in three rounds (the third at 1f751242), 2026-12-24 to 2026-12-31. Everything called "measured" here ran in local workerd on copies
of the tree; nothing was deployed.

## Verdict after the third look (1f751242): approve

N1 to N3 are repaired. No major finding is left. One sentence of the texts promises too much (T1, minor) and should be corrected;
no code has to change for it. The sections after "Third look" are the second and first round as written then.

## Third look

Read: `8f7933e5..0ec8c65c`, and the two sentences changed after it. The merge of `main` (e3c0faa8) touches none of these files.
Runs: a copy of the tree at 1f751242, local workerd, this review's own pretend ledger and bucket. A good file of logs arrives every
ten minutes and a run follows every ten minutes, unless said otherwise. Without bad files that gives 47 merges on the first day and
52 a day after.

| Bad files | First good merge | Good merges a day | Failing merges a day |
|---|---|---|---|
| 32 of a closed day | 0.5 h | 47, then 52 | 60, then 1 |
| 128 of a closed day | 0.5 h | 47, then 52 | 144, 97, then 1 |
| 320 of a closed day | 0.5 h | 47, then 52 | 144 for three days, 49, then 1 |
| 960 of a closed day | 0.5 h | 47, then 52 | 144 for five days, then 1 |
| 960 of a closed day, a run a minute | 0.5 h | 47, then 52 | 384, 337, then 1 |
| 320 in each of two kinds | 0.5 h | twice 47, then twice 52 | twice the row for 320 |
| 5,000 set aside and 500 more (3 days) | 0.5 h | 47, 52, 52 | 144, without an end in sight |
| about 48 more every day, for a closed day | 0.5 h | 47, then 52 | 48 to 50 |
| 320 at once on the newest day | 7.2 h | 40, then 52 to 55 | 109, 144, 144, 49, then 1 |
| newest day, one for every 20 good, continually | 0.5 h | 47, then 76 to 82 | 26, then 33 to 38 |
| newest day, one for every 5 good, continually | 0.5 h | 47, then 134 to 148 | 103, then 133 to 139 |
| newest day, one for every 3 good, continually | 0.5 h | 40, then 157 to 180 | 139, then 144 |
| **newest day, one for every 2 good, continually** | 0.5 h | **2, then 0 for the other nine days** | 17, then 4 |

The second round's figures for 32, 128, 320 and 960 were 40 minutes, 2.3 days, 8.3 days and never.

### T1 (minor): "for that pause, once" does not hold when bad files keep arriving on the newest day

- **Where:** D113 point 3 ("its new files wait for that pause, once"); `compact/README.md`, "Known risks" ("wait for one pause").
- **What happens:** if one new file in three cannot be merged, nearly every group of the newest day holds one. Each merge after a pause
  fails too, so the pause begins again and the good files between are not merged: 1,292 of them were older than a day after ten days.
  At one in four (one for every three good) this did not happen.
- **How much it matters:** a kind in which a third of all new files fail is close to a kind that is at fault, which is what the pause
  is for. The files stay readable, and it costs four merges a day. It ends by itself: when the bad files stopped after three days, good
  files were merged again on the next day, and 51 of 1,728 were still waiting for their turn nine days later. On `main` one such merge stops all
  merges of the tenant.
- **Change:** say in both places that the pause comes back for as long as so large a part of the new files fails.

### Expiry, deletion, merging twice

- A file that is set aside is only left out of the choice of merges. Expiry, purge and deletion go by the ledger and never read the note
  (by reading). A file that is no longer live leaves the note at the next look (run: one of two, then both).
- No way was found to merge a file twice: the ledger refuses a swap unless every input is live, whatever the note says. The random
  test of the first two rounds (real shard and ledger, merges that fail at random, notes that are lost or old, now with files set
  aside) held for six seeds.
- A file that cannot be merged alone while its day is open does not block the turn of the others: the look widens to the files behind
  it (by reading).

### Cost

- **Failing merges.** At most one a run, and at most about two in all for each bad file of a closed day (counted: 241 for 128 files, 481 for 320,
  about 720 for 960).
  After that one a day a kind. It is not the endless repetition that #36 was about, with the exception that the text names: more than
  5,000 bad files of a kind. That case was "not run" for the author; here it cost one failing merge a run, and new files were merged as usual.
- **More merges that succeed.** While bad files keep arriving on the newest day, good files are merged in smaller groups: up to three
  times as many merges as without them (52 against about 170). Not in the texts; for information.
- **A kind that is broken altogether,** with a run every two minutes: 12, 4, 4, 4, 4 merges a day.
- **The record** is one value in KV, which holds 25 MiB. The fullest one the code can write is 233,509 bytes: 160 KB of files set
  aside, as the text says, and the hundred notes a kind besides. It is written only when it changed: 10 to 145 writes a day while files are being
  set aside at a run every ten minutes, 182 at a run a minute, under US$0.001 a day.

### N2 and N3

Unmutated first: `compact/` 96 of 96; the two files used for S2 49 of 49; `stack/test/golden.test.ts` 5 of 5. Then one run each:

| Mutant | Result |
|---|---|
| S2: files passed over for lack of footers are not counted as neighbours | **killed** by "no merge jumps over a file that was passed over" (`price.test.ts`) |
| S4: of a run refused for its marker only one message is retried | **killed** by "a marker of an unknown version is not acted on" (`golden.test.ts`) |

N3 is said in D113, `stack/README.md` and the code: 2,000 footers are up to 4,000 requests.

### Texts

D113 points 2 to 4, `compact/README.md` and `stack/README.md` say what the code does, but for T1. The 7.2 hours were counted here too.

### Not checked in the third look

The whole suite of `stack/`, types, and anything on Cloudflare. The author's own new mutants were not run again.

# Second round (8f7933e5), as written then

## Verdict after the repairs (8f7933e5): approve with changes

F1 to F6 and both nits are repaired; the three majors were run again with this review's own probes. The new pause brings one major
finding (N1): with more than about a hundred files of a kind that no merge can take, new files of that kind are no longer merged
until the bad ones expire, while the text says "up to six hours". No way was found to lose or hide a row. `main` is worse in the same
case (one such merge there stops all merges of the tenant), so N1 is a promise that is not kept, not a step back.

## What became of the findings (second round, 2026-12-31, repairs in 08f21336)

| Finding | State | How it was checked |
|---|---|---|
| F1 | **repaired** | Own probe: 200 files, an engine that always fails, a run a minute for five days: 11, 4, 4, 4, 4 merges a day (before: 1,152), with and without a flush every ten minutes. Two runners at once that read notes a minute old: 41, then 12 a day |
| F2 | **repaired** | Own probe through `consumeMaintBatch`: one line at error level, `{"event":"merge.failed",…,"reason":"exception","phase":"merge","error":"Error","files":6,"times":1,"inARow":1}`, without the exception's text. The logs of one invocation in a hundred are kept; the text says so |
| F3 | **repaired** | Own probe, 1,800 dense files, 25 idle runs: 128 reads a run at most, 0 from the 16th on; 128 with an empty memory (before: 1,800 every time) |
| F4 | **repaired** | Own probe: marker of version 2, six files before and after, message retried |
| F5 | **repaired** | By reading: tests and mutants for all three |
| F6 | **recorded** | In "Known risks" of `compact/README.md`, and said to be not run |
| Nits | **repaired** | By reading |

## New findings

### N1 (major): more than about a hundred files that no merge can take end the merging of their kind until they expire

- **Says who otherwise:** D113 point 2 ("New files are never held up by old ones"); `compact/README.md`, "Known risks" ("up to six
  hours, once each time"). The latter also names only the case of "nothing else to merge", which is not needed.
- **Reproduce:** log files of one closed day that make every merge they are in fail, and from two days later on one good file every
  ten minutes and a run after each, one `FailedMerges` kept throughout, each case followed for 20 simulated days after its first good merge.

  | bad files | first merge of good files after | after that |
  |---|---|---|
  | 32 (measured for 7 days) | 40 minutes | about 52 merges a day, as without bad files |
  | 64 | 7 hours | about 52 a day |
  | 96 | 1.3 days | about 52 a day |
  | 112 | 1.8 days | stops within about two days; none in the rest of the 20 days followed |
  | 128 | 2.3 days | stops within about two days; none in the rest of the 20 days followed |
  | 320 | 8.3 days | stops within about two days; none in the rest of the 20 days followed |
  | 960 | never (60 days tried in a first run) | |

- **Cause**, two things. (a) The policy takes the oldest day first, so after a pause the one merge that is tried is of bad files not
  yet noted: each group of eight costs six hours before anything newer has its turn. (b) Bad files end up alone, a note for each.
  Past `MAX_FAILED` (100) notes the one due the longest is forgotten; its file is then as new as any, comes first because its day is
  the oldest, fails, and pushes out the next. This is F1's cycle again, slower.
- **How likely:** a shard seals at least every ten minutes while it takes data, so a tenant writes over a hundred files of a kind in a day (by its settings, not measured), so one bad release of the writer, or one kind of
  content that the engine cannot merge, is enough. Queries stay right; they read more and more small files.
- **Suggested fix:** both causes. Not to forget a file that failed alone (one note of a kind can hold all such files), and to try the newest day
  first once a kind has paused. The second alone was tried on a copy: good files are then first merged after 7 hours in every case from
  64 to 960, but above 100 bad files only 3 or 4 merges a day follow, so it is not enough. If it is left as it is, the two sentences
  must say what the table says.

**The known limit that the author names** (eight bad files, nothing else to merge, up to six hours) is acceptable: it delays merges, not
deletion, publication or answers. It is true up to about 64 bad files. A fault that passes, such as eight failed runs while R2 or the
ledger does not answer, has the same effect; D113 speaks only of an engine that is broken.

### N2 (minor): two properties of the new code that no test holds

- A file passed over for lack of footers is still one that a merge must not jump over: with such files left out of that list, all 84 tests
  of `compact/` pass (S2). The code is right, and the ledger would refuse the swap, at the price of a merge done for nothing.
- Of a run refused for its marker, *every* message is retried: with only one retried, the eight stack files run here pass (S4). The
  golden test sends one message. `stack/README.md` promises all.

### N3 (nit): the bound counts files, the budget of a batch counts requests

A footer above 128 KiB takes two reads. `FooterReads.count` takes files from a kind's room, so such a tenant makes twice the reads of its part
(measured: 256 for 128). One tenant cannot starve the others by it. "At most 2,000 footers" stays true; it can be up to 4,000 requests, well below 10,000.

## The repair as a change of its own: what held

- **Two runs at once, old notes, runs that die, a memory for 20 prices and room for 16 or 512 footers, clock steps:** the random test of the
  first round with the new parts, six seeds of 22 rounds: a reader saw the same rows after every round.
- **One tenant and the others.** Notes and the pause are per tenant and kind. The footers of a batch are shared out again for every tenant, and
  the CPU budget is as before. The memory of prices is common, so a tenant with very many files can push out another's: that costs reads, not merges.
- **Eviction.** The pause and the notes are in KV and survive it (the probes hand them on in that form); the prices are lost and read again within the bound.
- **Rollback and back** (by reading): the release before ignores the key. On return, notes of files that are gone are dropped, and a count
  without notes with it; the pause has passed after six hours, and KV forgets the record about a day after its last retry was due.
- **A clock that steps back:** a failure noted two hours ahead makes the pause eight hours instead of six: longer by the step, never without end.
- **Passed-over files** have their turn: the place is random, and a run that merged nothing is followed within six hours.

## Mutants of the second round

On a copy with both engines of the branch, after the unmutated tests passed in it (`compact/` 84; `failed`, `order`, `redelivered`, `golden`, `budget`,
`cron`, `retention-due` and `triggers` of `stack/test/`, 48).

| | Mutant | Result |
|---|---|---|
| S1 | a merge noted at its start that ends without a failure still counts in its kind's row | killed, `failed.test.ts` |
| S2 | files passed over are not among those a merge must not jump over | **survived** (N2) |
| S3 | a kind's count outlives its last note | killed, `failed.test.ts` |
| S4 | of a run refused for its marker only one message is retried | **survived** (N2) |
| S5 | retries are looked at while their kind pauses | killed, `failed.test.ts` |
| S6 | a run that passed files over and merged nothing does not say when to look again | killed, `price.test.ts` |

## The pull request's text

What was checked is true: 84 of 84 in `compact/`; the figures of the five days, before and after; the bound on footers; the sampling of
logs; no migration, no binding. It should name N1's limit, or its repair. Not checked: the counts of the whole `stack/` suite and of the
gateway, that all 200 patterns apply, and the author's 59 mutants.

## Not checked in the second round

Anything on Cloudflare; old and new Workers side by side in a run; the `Compact` RPC and the Workflow; S28 again; the parts of the branch that came with `main`.

---

# First round (c83da9b4), as written then

## Verdict: approve with changes

No way was found to lose or hide a row, or to delete something live. Three things should be fixed before the merge: the bound for a
kind of table whose every merge fails does not hold (F1), a merge that fails leaves no trace that an operator sees, while the text says
it does (F2), and a run with nothing to merge can read the footers of a tenant's whole history (F3).

## Findings

### F1 (major): when every merge of a kind fails, a tenant pays for one merge a run, up to 1,152 a day, not "for eight and then for a few a day"

- **Says who:** D113 point 3; the comments of `MAX_FAILED` (`compact/src/failed.ts`); `compact/README.md`, "Bounded".
- **Reproduce:** `compactTenant` over N live log files of one closed day, an engine whose `mergeSignalFiles` always throws, one
  `FailedMerges` kept from run to run, the clock moved through five days, nothing flushed.

  | files | a run each minute: merges a day | a run each hour: merges a day | `times` of all eight notes on day 5 |
  |---|---|---|---|
  | 40 | 1,114, then 1,152 | 24 | 1 |
  | 64 | 1,147, then 1,152 | 24 | 1 |
  | 96 | 1,152 | 24 | 1 |
  | 200 | 1,152 | 24 | 1 |

  1,152 is eight notes, each renewed every ten minutes. The number of runs limits it below that: a flush asks for a run.
- **Cause:** `resting` counts only notes that are still waiting. When one of the eight comes due, seven wait, so a merge of files
  that are in no note starts first. It fails, `add` makes nine, and the bound drops the note that has been due the longest (the one
  whose turn it was). Its files are then in no note, so they are the next "new" files, with `times` back at 1. The same happens
  when a retry of half the files splits a note. So the wait never grows past the first ten minutes.
- **Why it matters:** this is the case the bound was made for (an engine broken for a table). Each attempt is priced at up to 8 s
  of the batch's 15 s, so it also takes the budget of the batch's other tenants.
- **Tests:** "is bounded" and "while eight failed merges of a table wait" look at one step each; none follows a kind that keeps failing.
- **Suggested fix:** count every note of the kind, due or not, before new files may be merged, so that at eight only retries run; and
  when a retry splits a note at the limit, keep the history (put the halves back in one note) instead of forgetting it. Or a pause
  by kind that grows by itself. Add a test that runs some days with an engine that always fails and bounds the count. (The fix was not tried.)

### F2 (major): a merge that fails, or that ended its invocation, is reported nowhere, and the README says that it is

- **Reproduce:** `consumeMaintBatch` with one tenant and an engine that throws. The message is acknowledged, and the only line printed is
  `maintenance <tenant>: merged 0 (modelled CPU 101 ms, input 13098 bytes, 36 rows, 1 steps run, levels 2), expired 0, …`: no
  reason, phase or error name. A conflict or a merge that lost rows (`row_count`) prints the same.
- **Says who:** `stack/README.md`: "one of them says `merge.failed` with the reason `cut_off`"; `compact/README.md`: "the
  maintenance run logs it". Nothing in `stack/src` prints either; `StepOptions.cutOff` has no caller. The spike's README also
  speaks of logs "as D113 proposes", and D113 proposes none.
- **Why it matters:** before this change a merge that threw was retried and ended in the dead letters, which are recorded and logged. Now
  it is acknowledged at once, so the change takes away the signal that existed. A `row_count` failure is an engine defect that
  somebody must hear of. What is left is a KV key that expires.
- **Suggested fix:** in `mergeTenant`, one `console.error` for each `error` step (tenant, kind, `reason`, `at`, `errorName`, number of files,
  `times`; never `detail`) and one from `cutOff`; a test that reads the lines and checks that `detail` is not in them. If logging is a later
  piece of D113, then at least the two sentences must go and "Not implemented" must say so, but the lost signal remains.

### F3 (major): a run that merges nothing can read the footer of every small level-2 file of every closed day, each time

- **Reproduce:** closed days of 20 level-2 log files each, holding what S28's `metadata` "eight" holds (29,680 rows, 7.9 million values,
  0.56 MiB): 5.8 s each by price, so no two fit 8 s, while the guess by rows and size lets eight. One `compactTenant`, status `idle`:

  | closed days | files | R2 reads of one idle run | before this change |
  |---|---|---|---|
  | 7 | 140 | 140 | 0 |
  | 30 | 600 | 600 | 0 |
  | 90 | 1,800 | 1,800 | 0 |

  The next run reads them all again, also one whose CPU budget is already spent.
- **Cause:** `choose` (`compact/src/compact.ts`) reads the footers of one candidate group and chooses again, until nothing is left that the
  guess would take. The prices live for one run (`prices: new Map()` in `mergeTenant`). Level-2 files under `smallL2Bytes` stay
  candidates for as long as they are kept. The groups are read one after another, at most six files at a time.
- **How much:** it needs files whose guess is far below their price (many attributes or metadata entries), so not ordinary data, where the
  guess is the higher one. Modelled, for 600 such files and 300 runs a day: 5.4 million reads a month, about US$2 a tenant, and some
  150 round trips one after another (5 to 10 s) in every run. The work grows with retention times runs, and an invocation has a
  limit of subrequests. The run that would settle it: S28's `metadata` shape over some closed days on a stage.
- **The text** (D113, alternatives) counts "at most 1 MiB" of footers for a merge and does not mention runs without one.
- **Suggested fix:** keep prices from run to run (files are immutable and named by content): a bounded map in the isolate costs least; and
  bound the footers a run may read, leaving the rest to the next. A test that a second idle run reads nothing.

### F4 (minor): a run refused for a marker of a later version merges all the same

- **Reproduce:** marker metadata `{v: 2, due: 0}`, six live sample files, one message. The outcome is `again` ("is version 2; this
  code reads 1"), and the six files have become one.
- **Says who:** the comment in `tidyTenant` ("refuse the run"), the title of the golden test ("refuses the run"; its tenant has no files, so
  it cannot see this), COMPATIBILITY.md §3.2 (KV record: "do not act on it").
- **Cause:** `consumeMaintBatch` exempts only `StaleRetentionError` from "its merges do not wait". The swap goes through the ledger, which guards its own
  schema, so no harm was found today. But the marker's version is the means by which a later release can hold an older one back during
  a deploy or a rollback, and it no longer does, for merges.
- **Suggested fix:** a class for that refusal, treated as the stale record is, and files in the golden test.

### F5 (minor): three properties that no test holds

- `NOTED_FROM_MS` (D113 point 8, "priced at 4 s or more"): raised to 400 s, the six stack test files run here pass (R6; no other names it). The only test of a noted first
  delivery sets `notedFromMs: 0`. A test of the default needs a merge priced above 4 s; with a lower price cap and a threshold derived
  from it, or a unit test of the decision, it needs no large files.
- A tenant with several messages in a batch counts as delivered as often as the *most* delivered (`Math.max` in
  `consumeMaintBatch`): with `Math.min` the same six files pass (R7). It is the common case after a kill: the old message and a new flush's.
- A *retry* must not jump over the live files outside it either: with those left out of its list, all 69 tests of `compact/` pass (R1). The
  author's mutant removes the list for every choice. The ledger would refuse such a swap, so the price is a merge done for nothing.

### F6 (minor): files that one release wrote may be too dear for this one, and stay at level 1

A file written at the old price can cost more than 8 s by the new one (S28: spans `resources`, 22,520 rows, 10.3 s; before, 1.6 s).
`grow` leaves a file that is alone over the limit where it is, so after the day closes it is never lifted, and as a level-1 candidate its footer
is read in every run (F3). It stays readable and correct. By reading and from S28's figures; not run. A sentence in the README's risks is enough.

### Nits

- `starting` notes a merge at the time its *run* began, so in a run of several long merges a merge can be called `cut_off` while it runs. Only
  the reason is wrong.
- D113's list of alternatives has an empty line in its middle.

## What was tried and held

- **Precedence (D22), two runs at once.** Six seeds of 22 rounds: spans that rewrite one row again and again, and logs, against the real Shard, Ledger
  and flush; two `compactTenant` side by side with their own copies of the notes, one copy in three out of date, the last writer
  winning; one merge in eight and every merge of some files failing (throw, lost rows); runs that die after the note; clock steps from a
  minute to a day, across the close of the day. What a reader sees was the same after every round and at the end. 11 to 21 span merges
  succeeded and 25 to 44 failed per seed, with conflicts among them.
- **A swap that jumps over a resting file** is also refused by the ledger itself (`replace`, `blocking`), so a mistake in the policy costs a merge, not a row.
- **Deletion before the merges.** By reading: the purge takes only tombstones past their grace, the sweep only outputs with an input gone for
  good; neither rule used the old order. An output that another run has written and not yet swapped has live inputs and is kept.
  The marker rewritten by a flush between the two halves can be overwritten by the older run, as before; the flush's message carries the same facts.
- **The note.** The cron's prefix `maint:` does not match `maint-failed:`. An older release ignores the key; a later version of it counts as
  none. A note that a slower run puts back is dropped once its files are gone.
- **Starvation in a batch that comes back.** What is due for the others leaves as a new message at its first delivery, and is not in the
  returning batch again but by chance; the returning one is delayed and bounded by the queue's retries. By reading, and by the author's test.
- **c83da9b4:** a second half that fails anywhere now marks the sweep as needed; the marker's version check still protects a later marker.

## Mutants of this review

On a copy, after the unmutated tests passed in it. R1 to R7 at 3c485ebb (the lines they change are the same at c83da9b4), R8 and R9 at both.

| | Mutant | Result |
|---|---|---|
| R1 | a retry of a failed merge forgets the live files it must not jump over | **survived** the whole suite of `compact/` (69 tests; F5) |
| R2 | `readPrices` reads all footers at once instead of six | killed, `price.test.ts` |
| R3 | a conflict ends the kind for the run | killed, `failed.test.ts` (compact) |
| R4 | a run refused for a stale retention record merges | killed, `retention-due.test.ts` |
| R5 | what is still due after the one merge of a returning batch is not sent on | killed, `redelivered.test.ts` (2) |
| R6 | a merge is noted from 400 s instead of 4 s | **survived** (F5) |
| R7 | a tenant's messages count by the least delivered | **survived** (F5) |
| R8 | a merge does not make the orphan sweep due | survived at 3c485ebb in the files run; killed at c83da9b4, `order.test.ts` |
| R9 | a second half that fails does not mark the sweep as needed | killed at c83da9b4, `triggers.test.ts` (that file was not in the run at 3c485ebb) |

R4 to R7 ran against `failed`, `order`, `redelivered`, `retention-due`, `cron` and `budget` of `stack/test/`, not the whole suite; R2 and R3
against `failed`, `price`, `footer` and `budget` of `compact/test/`.

## Not checked

- Anything on Cloudflare: the prices against S28's second round, what a killed invocation leaves, KV's real delay between locations.
- Old and new Workers side by side were reasoned about, not run; the whole of maintenance is in one script, so they meet only in KV, the queue and the ledger.
- Files of an older release were not fetched: the footer reader was judged by the author's tests against another reader, and by its code.
- Spike code beyond its README and `measured.json`; the `Compact` RPC and the Workflow.
- The author's suites and mutants were not repeated.
