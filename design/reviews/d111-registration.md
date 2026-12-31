# Review of the registration branch (D111): registration before writes switched on, and a tenant's streams registered ahead

Reviewer: rev-reg, who did not write it. Branch `claude/cloudflare-observability-platform-ibaqya-registration` against `origin/main`
(`c98a86f1`). I reviewed it in full at `1620e408`, and then the author's repairs up to `72eac9c2`, by reading and with the runs named below;
`97d84c06` and `f2252992` (the cost test, the stage's results, texts) I only read. Runs were made in workerd on GitHub's runners in the default
configuration unless said, for the repairs at `bf8a3faa`, whose source differs from `72eac9c2` in a comment. Nothing here was measured on
Cloudflare by me. Line numbers under "Open" are those of `72eac9c2`.

## Verdict: approve with changes

No blocker, and no major is left. I found no order of deploys, rollbacks, crashes, lost storages or silent ledgers in which an acknowledged sample
is lost, stored twice or hidden by this change, and none in which a sender is refused for good. The findings of the first round were about what
the shard does while a ledger does **not** answer; the author has repaired them. What is left is minor: how long a shard
that lost its storage takes to let all its tenants back in (REG-12), REG-13, one missing upper bound (REG-11), and text (REG-9).

## What became of the first round (found at `1620e408`)

| | Finding | Now |
|---|---|---|
| REG-1, major | While a registration call lasted longer than 5.25 s the shard's alarm ran without a pause: 2,814 times in 4.75 s for one silent ledger, 2,528 for 40 new tenants at once whose ledgers take 1 s | **Repaired** in `bf8a3faa`: the alarm moves the deadline of a call in flight on. My probes on it: 2 and 3 alarms; for 8 silent ledgers with senders that keep coming 25 a minute instead of 3,973; beside 1,000 streams that hold rows a silent ledger no longer slows anybody |
| REG-2, minor | The alarm waited for the calls it started: beside 12 silent ledgers another tenant's batch was sealed after 18 to 28 s instead of 2 s | **Repaired** in `bf8a3faa`: it sets the next alarm, starts the calls and returns. My probe on it: 2.03 s, as without them |
| REG-3, minor | Asking ahead used up the shard's pauses: with a ledger that takes 5 s to log, a sender was let in after 33.8 s, and refused 30 times with "1 s" | **Repaired** in `bf8a3faa`: "not logged yet" is no failure, the pause is a quarter of the time taken so far, and the refusal says when the shard asks next. My probe on it, for a ledger that takes 5, 8, 15 and 40 s: let in after 5.7, 9.7, 17.7 and 42.7 s with 1, 3, 8 and 10 refusals (before: 33.8, 33.8, 33.9 and 64.0 s with 30 to 60) |
| REG-4 | The shard's suite was red at `f53a0777` and `a2ada491` (a test counts the fields of the configuration) | **Repaired** in `1620e408`. `bf8a3faa` was red again, for two tests that evicted an instance in the middle of a call; repaired in `72eac9c2`, where all 29 checks are green |
| REG-5, minor | The stated cost was that of an R2 that answers at once, without the LISTs (127 rows; 151, 163, 175 with a PUT of 0.2, 0.4, 0.8 s; 2 PUT and 6 LIST) | **Repaired** in `97d84c06` and `f2252992`: the test counts both, and D111 gives Cloudflare's figures. Read, not run. The repaired shard writes less, by my count: 127, 135, 145 and 136 rows |
| REG-6, minor | A tenant that gets a pool of its own before it sends keeps six empty streams in the shared pool, and each of its queries asks them (4 shards instead of 2) | **Recorded** in D111 (`f2252992`), as proposed |
| REG-7, minor | Four mutants passed every test: a failed call keeps its slot; a confirmed registration stays on the schedule; a call in flight has no deadline; edge counts a shard it never asked | **Repaired** in `72eac9c2`: tests for all four. The author reports 30 of 30 and 18 of 18 mutants killed; my own run of them against the new tests was stopped before it began |
| REG-8, nit | The jitter does not reach senders (edge rounds up to whole seconds) | **Said** in the comment (`72eac9c2`) |
| REG-9, nit | Text | Mostly done: the stage's results are in, and control's README says how long a creation takes. Open: `docs/pages/30-ingest.md:109` could say that the first write to a new stream may be answered 503 once |

## Open

**REG-10, withdrawn: a mistake of my harness.** A check I added in the last hour to the simulation below (the alarm that is set is at most the earliest deadline)
failed in its second run at `bf8a3faa`: a batch to be sealed in 10 minutes, the alarm 1,102,617 ms ahead. The test had set `Date.now` back by 1,102,619 ms (recomputed from
the seed). `setAlarm` raises a time in the runtime's past to the runtime's own now, so the alarm stood at "now" and was due at once. My check compared it with the
clock that was set back. The run stopped there, so this check has said nothing about the branch yet.

**REG-11, nit. A refusal's wait has no upper bound when the clock steps back.** `registeringRefusal` (`shard/src/shard.ts:938`) now says `r.at - now`, two readings of the
wall clock. *Reproduce:* a stream waits to be asked about again, the clock steps back by an hour, an append: `retryAfterMs` 3,600,393 instead of 773. New with
`bf8a3faa`; the commit before said 1,903. Prometheus waits as long as it is told. *Fix:* `Math.min(this.cfg.registerBackoffMaxMs, r.at - now)`. (The registration itself would wait for the clock too, as before this branch.)

**REG-12, minor. A shared shard that has lost its storage lets its tenants back in four at a time, not after "about a second".** *Reproduce:* every tenant writes again within
10 s, all ledgers are well, 0.1 s a question, logged after 0.5 s, senders that do what `Retry-After` says:

| Tenants | First write accepted after, s (median / last) | Requests refused |
|---|---|---|
| 100 | 2.0 / 2.0 | 100 |
| 400 | 10.0 / 11.1 | 2,791 |
| 1,000 | 34.2 / 42.8 | 25,710 |
| 400 whose ledgers take 1 s for the first question, as one that has to start | 46.1 / 91.2 | 18,005 |

D111 ("What a sender still sees") and `shard/README.md:1562` promise one refusal, or about a second. The same holds for a change of `DEFAULT_POOL`. OpenTelemetry's SDKs give up after 10 s to a
minute. The commit before the repairs was no faster (1,000 tenants: 40.2 / 51.6 s). It is the price of D61
(`maxRegistrations` 4), and in mode `lazy` nobody was refused. *Fix:* say it in D111; and if calls between objects do not count against a
shard's six connections on Cloudflare, raise the four.

**REG-13, minor.** Older than the repairs. It was with the lead until it was repaired; see below.

### What the author did about these, 2026-12-31 (looked at by a second reviewer: `d111-registration-2.md`)

| | |
|---|---|
| REG-9 | `docs/pages/30-ingest.md` says it in the table of statuses, at 503 |
| REG-11 | Repaired as proposed: a refusal says at most `registerBackoffMaxMs`. A test steps the clock back by an hour |
| REG-12 | Repaired. Calls between objects do not count against the six connections (measured on Cloudflare, `spikes/s34-object-calls/`), so a shard has up to 64 of them in flight instead of four. The reviewer's own probe again: 100, 400 and 1,000 tenants are let in after 2.0, 2.0 and 2.0 s (median) and 2.0, 2.1 and 3.0 s (last), each refused once; 400 whose ledgers take 1 s for the first question after 2.0 and 2.1 s |
| REG-13 | Repaired. It was this: a new tenant whose ledger is well waited behind others whose ledgers do not answer, 21 s beside 4 of them, 60 s beside 12, more than 140 s beside 40; 9, 24 and 80 s beside ledgers that refuse after 2 s. Now, by the same probe: 2.0 s beside each of these, refused once. Besides the 64 calls, the first call for a stream waits two seconds at most, ledgers that have answered go first (since the second review they take turns with new ones, REG-14), and those that failed leave a quarter of the calls to the others |
| The case "a minute later" of REG-13's probe (74 s beside 4 silent ledgers) | Not the shard: its object had been idle and was replaced within the minute, which loses the stand-in ledgers that the test had put into it. With them put back: 2.0 s beside 4 and beside 40 |

Seven tests and ten mutants came with this (`shard/README.md`, "Tests", D111 of 2026-12-31).

## The three questions about `f53a0777` (`Retry-After` of 1.5 to 2 s at first)

- **Senders that do not read it.** Nothing is lost while a registration takes one to two seconds. The OpenTelemetry Python SDK waits 1, 2, 4 s ± 20 %:
  refused at 0 and 1 s, accepted at 3 s. A client that starts at 30 ms and doubles is refused about six times.
- **One that sends many batches at once.** All are refused together, told the same second and come back together: the first burst once more. Better
  than before the commit, when all came back twice.
- **A registration that takes much longer or never ends.** Since `bf8a3faa` a refusal says when the shard asks next, up to 30 s. That is right for Prometheus and
  the Collector. A client with a budget of 10 s that takes the header as given (the OpenTelemetry JavaScript SDK) then gives up at once instead
  of after five tries; it would have lost that batch either way.

(What clients do was read in their published sources: Prometheus 3.7.3, the Collector, and the Go, JavaScript and Python SDKs.)

## What I tried that held (at `1620e408`)

**Random interleavings** on the real shard and ledger, 250 runs of 90 steps: two shards, two tenants; writes alone, in bursts, repeated; streams
registered ahead, alone and at the same moment as a write; evictions and lost storage of either side; an R2 that refuses the ledger's log; the mode
switched to and fro; a clock that steps back up to an hour; alarms.
- 9,380 times a stream that held acknowledged rows was compared with the ledger's plan: named every time, with a tail read that returned every row.
- No fingerprint was stored twice. 652 reads that named a stream the shard had lost were never answered `ok`.
- At the end, with nothing failing any more, every stream took a write within 15 s, and after the ledgers lost their storage once more every
  plan still named every stream.
- Left out, 36 streams: written in mode `lazy` under a number below the ledger's after the clock had stepped back (spec S5). The ledger refuses them
  for good, before this change as now.
- The simulation has teeth: it fails when any answer counts as `logged`, when an unregistered stream takes writes, when the ledger says `logged` at
  the commit, and when a stream that holds rows is renumbered.

**The switch itself.** 300 streams that hold rows of mode `lazy`, each written to once in the first 10 s: none refused, all registered; appends
16 ms (median) and 114 ms (95th percentile), 5 and 61 ms in `lazy`.

**A deploy and a rollback, one Worker at a time** (by reading, except where a run is named; the author's stage has since gone through most of them):

| | What a sender sees |
|---|---|
| new viz-ingest, old viz-control | a new tenant's streams are not registered ahead: one 503 each |
| new viz-control, viz-ingest without the entrypoint (its rollback alone) | the tenant is made; the note is asked 20 times in three hours, then dropped; the old ingest accepts at once. F6(b)'s exposure is back while it serves |
| viz-control rolled back with a note stored | the old release ignores the note, the next one finds it |
| shards still on the old code, up to 30 s | they accept; their streams then hold rows and are never refused |
| viz-ingest rolled back to `lazy` and forward again | registered streams stay so; those made meanwhile hold rows and are not refused |
| below shard schema 3 | the release tool refuses it (its rule and tests read) |
| a ledger that needs up to 3 s longer to log | the tenant is made in up to 3.8 s, its first write accepted (run) |

**The model against the code.** Three steps differ, none adds a state the model does not have. The model checks and stores an append in one step; the
shard checks at admission and again when its group commits, and nothing in between can take a registration back. The model learns "logged" in one
step; the shard asks, and writes the answer down afterwards for the same incarnation only: lost in between, it asks again. Registering ahead is no
step of the model, but leads to its state "registered, no rows". Numbers that go back with the clock are outside the model (S5); the simulation
covers them. `bf8a3faa` changes when a ledger is asked, not what an answer means: `accepts` and `confirm` are as they were.

**Also, by reading:** two creations of one tenant at once; a pool changed by another request while its streams are registered; a caller the contract does not
name; a tenant's own pool only, at most 64 slots × 3 signals; repeats recognised before the registration is looked at; an idle registered tenant
causes no alarm and no write. I found nothing in this branch that could be used against a running viz.

## My mutants (at `1620e408`, each after the unmutated tests passed in the same copy)

| | Mutant | |
|---|---|---|
| edge | shards never asked count as registered | survived; the author has added a test (REG-7) |
| edge | the last refusal's wait is passed on, not the longest | killed, overload.test.ts |
| edge | only the first two slots are registered | killed, streams.test.ts |
| control | the alarm asks for the shared pool, not the tenant's own map | killed, streams.test.ts |
| control | the note does not carry the map's version | killed, streams.test.ts |
| control | the pause between asks does not grow | killed, streams.test.ts |
| shard | no alarm is set for a registration | killed, registration.test.ts |
| shard | a confirmation is kept in memory only | killed, registration.test.ts |
| shard | a reservation refuses without starting the registration | killed, stack's registration.test.ts |
| shard | a failed call keeps its slot | survived; the author has added a test (REG-7) |
| shard | a call in flight has no deadline of its own | survived; the author has added a test (REG-7) |
| shard | a confirmed registration stays on the schedule | survived; the author has added a test (REG-7) |
| shard | the group commit does not check the registration again | survived; I found no way to reach it while the mode comes from the Worker's variable |
| shard | the stream is renumbered above the ledger's without looking again after the call | survived; matters only in mode `lazy` |

## Not checked

The repaired code with my simulation (it stopped in its second run, see REG-10) and with my mutants. Each figure under "Open" is from one run. Cloudflare: how fast alarms follow each other there, and the stage's figures, which I
read and did not repeat. The specification was read, not run again. The author's own mutants and benchmarks were not repeated.

## A second change to the shard, reviewed separately

It is not public yet. Verdict: approve. Findings F-1 to F-4, no blocker and no major; the write-up is with the lead.
