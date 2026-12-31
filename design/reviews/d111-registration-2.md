# Second review of the registration branch (D111): many registrations at once, and whose turn it is

Reviewer: rev-reg2, who wrote neither the change nor the first review. Branch `claude/cloudflare-observability-platform-ibaqya-registration` at `d3504dae` against `origin/main` (`3cab092e`), 31 December 2026.
Subject: the commits `019c81ac` (shard), `3dd2af10` (edge) and `222cdf7f` (a test), and what the documents say about them. Line numbers are those of `d3504dae`. "[run]" was run here, in local workerd with stand-in
ledgers on a machine shared with others, one run per figure; "[read]" is from the code alone. Nothing was measured on Cloudflare by me.

## Verdict: approve with changes

No blocker and no major. I found no way in which a stream is taken as registered that is not, a slot is lost, or more than `maxRegistrations` slots are held. The repairs do what they were made for, with load that the shard does not feel.
Before merging: REG-14, which is one line and makes the new order worse than no order in one case, and the sentences of REG-15 and REG-16. The rest can be fixed with them or recorded.

## What became of the findings

| Finding | Now | How I know |
|---|---|---|
| REG-9 the page on ingest | done | [read] |
| REG-11 a refusal's wait without an upper bound | repaired | [run] clock back by an hour: 30.0 to 30.5 s. What is left of it is REG-17 |
| REG-12 a shard that lost its storage | repaired | [run] 1,000 tenants, senders that do as `Retry-After` says: median 3.0 s, last 7.8 s, 1,229 refusals (the machine was busy; the author has 2.0, 3.0 and 1,000) |
| REG-13 a well tenant waits behind silent ledgers | repaired up to 64 of them; above that a wait is left, see REG-15 | [run] beside 320 and 640 that have failed once: 2.0 s, refused once |
| The wrong reason at the active-series limit (`3dd2af10`) | repaired | [run] the two tests of the give-up, and two mutants. [read] such a request is also no longer remembered as one refused for a full buffer, which is right |

## New findings

**REG-14, minor (one line, fix now). Ledgers that answer but cannot log hold up new tenants, for longer than if there were no order at all.** `nextRegistrations` (`shard/src/shard.ts:2097`) takes every waiting stream whose ledger has answered before it takes a new one.
A ledger that commits a registration and cannot write its log keeps answering "not logged yet", comes back after 0.25 s at first, and goes ahead each time. Nothing limits the share of such calls, as a quarter is kept free of failing ones.
*Reproduce* [run]: N tenants whose ledgers answer after the given time and never log; 5 s later a new tenant whose ledger is well (0.1 s an answer, logged after 0.5 s). Its first write is accepted after, s:

| N, time of an answer | As it is | New and answered in one queue | One of each in turn |
|---|---|---|---|
| 600, 1.5 s | **not within 60 s** (nor within 100 s in a second run) | 22.1 | 29.2 |
| 250, 1.5 s | 16.0 | 7.0 | 7.0 |
| 600, 0.3 s | 13.0 (15.0 in a second run) | 4.0 | 3.0 |
| 1,000, 0.1 s | 7.0 | 2.0 | 2.0 |
| 600, 0.1 s; 120, 1.5 s | 2.0; 3.0 | 2.0; 3.0 | 2.0; 3.0 |

*What should happen:* D111, 2: a ledger in trouble "holds up nobody else"; its alternative "whoever asked first" is rejected for the case of a region whose R2 is down, which is this one: `registerStream` commits and answers without R2 once its ledger runs.
The order buys nothing that I could measure where all is well: 1,000 tenants that come back were let in after 3.0 s (median) and 7.8 s (last) as it is, 3.1 and 4.5 s in turn, with 1,229 and 1,000 refusals.
*Fix:* take one that has answered and one that is new in turn. The test "a stream whose ledger has answered is asked about again before the ledgers of new ones" asks for no more than that the first comes again before the last new one. Add the case above as a test.
In the first case of the table a wait remains in every variant: 600 calls of 1.5 s need 14 s for one round of 64.

**REG-15, minor (text, or a limit). Beyond 64 silent ledgers a new tenant still waits, two seconds for each 64 of them, and again after every eviction.** A ledger is known to fail only after its first call, and that is remembered in memory only (`failingSince`, `shard.ts:703`; `load` starts anew).
[run] A well tenant that comes after 320 new ones with silent ledgers is let in after 11.0 s, refused 10 times; after 640, 21.1 s and 20 times. Once all had failed: 2.0 s. After the instance ended and all wrote again: 11.0 and 21.0 s, as at first.
By the same reckoning, ledgers that have answered once and then fall silent cost five seconds for each 64 [read].
This is bounded and far better than before. But D111, 2 says "a ledger that does not answer holds up nobody else", `shard/README.md:67-73` "hold up each other and nobody else", as does the comment at `shard.ts:2082`, and D111's alternatives name "hundreds of ledgers fail at once" as what the order solves.
*Fix:* say the bound in those places: the first call of each waits in one queue, two seconds for each 64 silent ones ahead.

**REG-16, minor (text). "Refused once, for about two seconds, however many tenants there are" is not what Cloudflare showed.** `shard/README.md:1646-1650` says it, on the strength of 1,000 tenants with stand-in ledgers. D111 ("What a sender still sees") says "One 503 … and success after it … That holds for many tenants at once",
and two lines later that on Cloudflare half of 300 tenants were registered after 3.3 s and all after 5.4 and 6.1 s. A sender told to come back after 2 s, and then each second, is refused twice or more in half of these cases.
*Fix:* "refused for two seconds, or a few more when hundreds come at once", and in D111 that the single refusal is the local measurement. The page for users ("about two seconds, once") is right for one new tenant and can stay.

**REG-17, minor. After the clock steps back, a stream between two questions is not asked about until the clock has caught up, and its sender is now told 30 s each time.** `kick` (`shard.ts:1950`) and the alarm go by `r.at`, a wall-clock time.
[run] An hour back between two questions: every append refused, one call in all, the next one 3,600 s away. The first review mentioned it in brackets under REG-11, and it is older than this change; an eviction, `ensureStream` or a tail read of a lost stream ends it. The repair changed what the sender is told and not what it waits for, and no document says so.
*Fix:* in `kick`, ask as well when `r.at` is further away than the longest pause can put it (`registerBackoffMaxMs`, for a stream with no call in flight). Otherwise one line under "Known risks".

**REG-18, nit. "At most 64 calls in flight" counts slots, not calls.** A call given up after its deadline gives back its slot, but the call to the ledger goes on until that object answers or ends. [run] With 320 silent ledgers 416 calls were open after about 15 s, and 736 with 640. Four at a time had the same effect, on a smaller scale.
Per stream it stays small, because the pauses double. *Fix:* one clause in `shard/README.md:66-68`.

**REG-19, nit. The comments on `ensureStream` and on a tail read of a lost stream give the wrong limit.** `shard.ts:552` and `:1915` say "awaited up to `registerTimeoutMs`". The caller also waits for a slot (up to 20 s in the case of REG-15), the first call has 2 s and not 5, and a refusal can be followed by a second question of 5 s. [read]

**REG-20, nit. Four of my mutants passed every test in `registration.test.ts`** (below): the order "new before failing", the default of `registerFirstTimeoutMs`, a refusal that comes after an unanswered call, and `maxRegistrations: 1`. The first two are what REG-13's repair consists of, so they deserve a test; a check of the default value is enough for the second.

### What the author did about these, 2026-12-31

| | |
|---|---|
| REG-14 | Repaired as proposed: new streams and those whose ledger has answered take turns. The case is a test, with forty tenants and four calls at a time: some ten calls to the others go before the first to the new one's ledger, where it was two hundred |
| REG-15 | Said in D111, `shard/README.md` and the comment, with the two figures. No limit was added: the wait ends by itself, and a shorter first call would give up on ledgers that have to start |
| REG-16 | Corrected in `shard/README.md` and D111: Cloudflare's figures stand first, the single refusal is named as measured here |
| REG-17 | Repaired as proposed: a pause longer than the longest there is counts as over, both for asking and for what a refusal says. The test that steps the clock back an hour now requires the question at once |
| REG-18, REG-19 | Said in `shard/README.md` and in the two comments |
| REG-20 | Tests for all four mutants; they are in `shard/scripts/mutants.mjs` with the others |

## What I tried that held

- **Random ledgers** [run], six seeds, 400 steps, 60 tenants, 1, 2, 3, 8 and 64 slots: `get` that throws, a call that throws at once, never answers, refuses, answers "not logged", or says yes or no after its deadline; `loggedWatermarks` slow, failing, or with a higher incarnation; the instance ended in the middle;
  appends and `ensureStream` mixed. Slots held never exceeded the limit or fell below zero. An append was accepted only for an incarnation whose ledger had said "logged" in time. With all ledgers well again, every stream was registered within 15 s, no slot and no waiter was left.
- **Passed over for good** [run, read]: a failing ledger waits while others wait, and these are finite unless new tenants come faster than 64 slots take them (some 600 a second at 0.1 s an answer). I found no stream that is never asked again, apart from REG-17 and, for as long as it lasts, REG-14.
- **What 64 calls cost the shard while it takes writes** [run]: 200 streams that hold rows, one of them written to all the time, 1,000 new tenants at once:

| Calls at once | All registered after, s | Appends meanwhile, ms (median / 95th / longest) | Alarms run | Alarm worked out | Calls |
|---|---|---|---|---|---|
| 4 | 57.0 | 5 / 11 / 68 | 160 | 3,514 times | 2,383 |
| 64 | 4.6 | 5 / 12 / 35 | 11 | 325 times | 2,316 |

  (alone: 5 / 7 to 10). Memory was not measured; what is kept for a waiting stream is a small record and a closure.
- **The second run of S27** [read]: the figures per tenant and per stream follow from the counts in its tables, and D111 quotes them rightly. S34 supports the step from four to 64.
- **The changed test in edge** (`222cdf7f`) [run]: passes, and three seconds are longer than the 0.7 s the call may take.

## My mutants (each after the unmutated tests had passed in the same copy, a fresh module cache each)

| | Mutant | |
|---|---|---|
| N1 | a stream whose ledger has answered waits among the new ones | killed |
| N2 | the time of the first question is set again by each, so the pause never grows | killed |
| N3 | with one slot, a failing ledger is never asked again | **survived**; concerns `maxRegistrations: 1` only |
| N4 | an answer does not end the failing | killed |
| N5 | failing ledgers go before new ones, within their three quarters | **survived** |
| N6 | a refusal after the first call is not looked at for a higher incarnation (S5) | **survived** |
| N7 | the second call is as short as the first | killed |
| N8 | the default first call waits a minute | **survived** |
| N9 | the first call may outlast `registerTimeoutMs` | killed |
| N10 | a slot given back is not handed on | killed |
| E1 | edge: "nothing was stored" is said when part of it is | killed |
| E2 | edge: thirty rounds instead of three | killed |

N1 to N10 ran against `shard/test/registration.test.ts` (37 of 37 unmutated), E1 and E2 against edge's `admission.test.ts` and `streams.test.ts` (28 of 28).

## Not checked

Cloudflare: how a shard there behaves with thousands of such calls in one stretch, and how long a call to a silent object stays open. More than 1,000 tenants. The whole suites of shard, edge and stack, the author's mutants and `tsc` were not repeated. Memory. The rest of the branch, which the first review covered, and the
merge with `main`. Upgrade and rollback only by reading: the change is in memory and configuration, a stored configuration without the new field takes its default, and nothing on disk or between Workers changes.
One thing to know there: `configure` stores every field, not only the ones given, so a shard that was ever configured by hand keeps `maxRegistrations: 4`. No code outside tests and spikes calls it, as far as I searched.
