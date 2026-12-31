# Review: the end of a key, the queue to KV, and what is kept of dashboards and proposals (D114 a, d, e)

## Second look (2026-12-31, head e415c456)

**Verdict: approve.** Both majors are repaired. What is left is minor: two cases without a test, one older cost, and small points of wording. The first review follows below as it was written, for 9952d39a.

| Finding | What became of it |
|---|---|
| M-1, states that go too early | **Repaired (ran).** See below |
| M-2, dashboards × open proposals | **Repaired (ran).** 2,000 dashboards, 1,000 open proposals, at the byte cap: a change 21,026 rows and 75 ms (was 2,020,033 and 336 ms), a refused one 21,012 and 49 ms, a revert 21,027, a refused restore 23,003. Below the cap: a deletion 2,029, a restore 4,020 |
| m-1, two mutants that survived | **Repaired (ran).** Both are killed by new tests in `kept.test.ts` |
| m-2, `restorableUntil`; m-3, closed proposals | **Repaired (read)**, but for the wording under n-3 |
| m-4, one key and the history of others | **Accepted and stated** in D114, "Not covered", with the reason |
| m-5, what a rollback refuses | **Repaired (read).** D114 and the README agree with the code of the release before |
| m-6, 100 a proposer and 50 a dashboard | **Accepted and stated** in D114 and `kept.ts` |
| n-1, five writes that never end | **Stated** under "Known risks" |
| n-2, older rows of a name set aside | Not changed, and recorded as such. Fine |

**M-1 in detail.** Twelve runs with fixed seeds, 90 to 120 days each, on three dashboards under the byte cap, half of them under a small cap of revisions too: edits at random times and in the last millisecond of a day and
the first of the next, pauses of days, deletions and restores, and a stretch in which revisions are added with the statements of the release before, which removes none. After each write, every state at the end of the last
seven days and five weeks, reckoned by a function of the reviewer's own, was there. So "what has to stay later has stayed all along" holds, also after a rollback and back. After an upgrade from storage 3 or 4
it holds because the releases before never removed a revision of a dashboard in use (read).
- *A month ago*: the texts no longer promise it. The five weeks reach back 28 to 35 days.
- *A dashboard younger than a moment*: its oldest revision stays instead. *Days without a change*: one revision stands for several moments.
- *A clock that steps back over midnight* (by up to 3 s in the probe) is the one way to lose a state, in two of six runs: a moment that had just begun or ended to count changes sides twice. Not worth a change.

### New, all minor or less

- **m-7 (minor): the bases of other dashboards have no test.** Two mutants in the new code survived: the changed dashboard's bases used for every dashboard (15), and only one base kept of a dashboard with several open
  proposals (18). Either would remove what an open proposal is based on, and reviewing that proposal would then fail. The code is right. A test under the byte cap, with two open proposals of different bases on a dashboard other than the one that is
  changed, would hold both.
- **m-8 (minor, older than this change): the purge is still a product.** `purgeDashboards` deletes the proposals of each purged dashboard without an index that has the dashboard. Ran: 1,999 deleted dashboards due in one alarm, with 1,000 open and 1,000 closed
  proposals of another dashboard: 4,030,005 rows read, 369 ms. It happens once for a bulk deletion, not for each change. The first review missed it. An index on `proposals (tenant, dashboard)` in version 5, while that is unreleased,
  would end it. Nothing else that grows with a product was found.
- **n-3 (nit): wording.** The page on dashboards says "for a shorter time in a tenant that has deleted more than 2,000 or 64 MiB of them since": those deleted before count as well, so a short-lived dashboard can go at once.
  The changelog leaves out that old revisions also go past 64 MiB, and the 16 MiB for closed proposals.

### Mutants of the second look

On a copy whose unmutated tests passed (54 of 54), against `kept`, `dashboards`, `proposals` and `compat`, a fresh module cache each.

| # | Mutant | Result |
|---|---|---|
| 7 | `trimDeleted` counts dashboards in use | killed |
| 10 | no bound on what one change removes | killed |
| 14 | a revision written at the very first millisecond of a day no longer counts as the end of the day before | survived; one millisecond, no matter |
| 15 | the changed dashboard's bases are used for every dashboard | **survived** (m-7) |
| 16 | weeks end with their Saturday | killed |
| 17 | the weeks are counted back from today | killed |
| 18 | only one base of a dashboard is kept | **survived** (m-7) |

Not checked: the whole suites, the upgrade again, the merge of `main`, Cloudflare.

---

# First review


Branch `…-sec-control3` at 9952d39a against `origin/main` 705bb104, 2026-12-31. The reviewer did not write the change. "Ran" means run here, in workerd
on copies of the tree; "read" means concluded from the code only. Nothing was measured on Cloudflare.

## Verdict: approve with changes

The queue to KV and the end of a secret held against everything tried. Two things in what is kept (D114 e) should change before merging: a promise about
old states that the code does not keep, and a statement whose work is dashboards times open proposals in a full tenant. No blocker.

## Findings

### M-1 (major): "what it was a day, a week and a month ago" can be removed before it is a week or a month old
- **Claim.** `thin` keeps the revision that was current 1, 7 and 30 days before *this* removal. What was current 3 days ago is not among them, so it may go
  now, and four days later the state of a week ago is gone.
- **Reproduced (ran).** Revisions written 60 days, 5 days, 2 days and 1 hour ago (number 2 was current from 5 to 2 days ago); the tenant's bytes at the cap;
  one more dashboard is created. Left: 4, 3, 1. Three days later the dashboard "a week ago" was number 2, and `GET …/revisions/2` is 404.
  (The probe set `newestRevisions` to 0, so that a history of four revisions shows it. With the default 50 the newest are taken last, but under the byte cap they are taken too.)
- **What should happen.** `docs/pages/50-dashboards-and-monitors.md`: "never the current one or what it was a day, a week and a month ago". `control/README.md`: these "always stay". The header of
  `src/kept.ts` says it too. The removal cannot be undone.
- **Where it matters.** Under the byte cap. Under the cap of 500 alone, a state that was current for days has a high `grid` and in practice stays (read).
- **Cause.** `control/src/kept.ts:20,49`: three moments, looked at from now only.
- **Fix.** Keep a ladder that ages into those three, for example what it was 1 to 7 days ago, then 14, 21 and 30 (at most ten revisions a dashboard), with this case as a test.
  Or say in all three texts what holds: the nearest older state that is still there.

### M-2 (major): one save in a full tenant can read two million rows
- **Claim.** Past the byte cap, `makeRoom` goes through the dashboards by history and calls `thin` for each until enough is freed. `thin` asks for the bases of the dashboard's open proposals, and no index has
  the dashboard, so it reads all open proposals of the tenant each time: dashboards × open proposals.
- **Reproduced (ran).** 2,000 dashboards with four revisions each that all have to stay, at the byte cap, one patch of one dashboard:

  | | Statements | Rows read | Time here |
  |---|---|---|---|
  | Below the cap | 20 | 2,022 | 9 ms |
  | At the cap, no open proposals | 4,022 | 20,026 | 84 ms |
  | At the cap, 1,000 open proposals | 4,009 to 4,022 | 2,020,012 to 2,020,033 | 197 to 336 ms |
  | The same with an index on `(tenant, dashboard, base_number) WHERE status = 'open'` | 4,022 | 22,025 | 53 ms |

  The cost is the same for a save that is refused (`tenant-storage-full`), so a client that repeats one pays it each time, and the object serves nothing else meanwhile. Modelled at $0.001 a million rows: $0.002 a save.
- **What should happen.** `AGENTS.md` and the review brief: no work that grows with the product of two things kept. The README's "What a change reads does not grow with what waits" is about the queue; nothing states this cost.
- **Cause.** `control/src/kept.ts:48` inside the loop at `:96`. The nearest index is `proposals_open (tenant, status, expires_at)`.
- **Fix.** Read the open bases of the tenant once in `makeRoom` and hand them to `thin`, or add that index to version 5 while it is unreleased. Add a test that counts rows at the caps. The remaining 4,000
  statements could be bounded by leaving out dashboards that have nothing removable.

### m-1 (minor, fix now): two guards have no test, one of them serious
Mutants 7 and 10 below survived. If `trimDeleted` (`kept.ts:119`) loses `deleted_at IS NOT NULL`, dashboards in use get a `purge_at` of now; `purgeDashboards` does not take them, and
`schedule` (`tenant.ts`, which now asks for `purge_at IS NOT NULL` only) would set the alarm for now again and again (read). Add a case with dashboards in use that are older and more
numerous than the deleted cap, and check their `purge_at` and the alarm. `MOST_AT_ONCE` also has no test.

### m-2 (minor, text): "until the time the answer gives" does not hold for a deleted dashboard
Ran: with the cap at one, `a` is deleted (answer: restorable for 30 days), then the longer-lived `b`; restoring `a` at once is 404. A later deletion by anybody shortens an earlier answer. The page on dashboards and the OpenAPI
summary promise the time in the answer. Say that it can be sooner in a tenant with more than 2,000 or 64 MiB of deleted dashboards.

### m-3 (minor, text): "a closed one can be read for 30 days" does not hold past 1,000 or 16 MiB
Ran with the cap at 5: a key that may only propose, proposing and declining its own five times, removed another person's proposal closed a moment before. The page on dashboards and the changelog give 30 days without
the caps; the README has them. Since the audit log no longer has the content, that of a declined proposal is then gone. Say so, or let each proposer's own closed ones go first.

### m-4 (minor, text): one key's new dashboards can take most of everybody's history
Ran: a key with `dashboards:apply` created 31 dashboards in a tenant with room for about 10% more; of another dashboard's 31 revisions 3 were left (the current one, a day ago, the first). Before, the creation was refused.
It follows from the decision, but D114 does not name it as a consequence, and unlike a deletion it cannot be undone. Add it to "Not covered". A share for each dashboard, or taking first from dashboards that the same actor wrote, would soften it.

### m-5 (minor, text): what a rollback refuses is more than is said
Ran: the release before, on storage of version 5 with 40 MiB in use and 40 MiB deleted, answers every dashboard change with 409 `tenant-storage-full`; this release allows both. It sums deleted dashboards and all proposals
into the one 64 MiB, and counts deleted ones towards 2,000 (read). D114 "Storage", the README and the pull request name only revision numbers of 500 and higher and the counting of proposals.

### m-6 (minor, record): the share of a proposer is larger than a dashboard's limit
Read: 100 open proposals a proposer, 50 a dashboard (`caps.ts`). One proposer can still hold all 50 of one dashboard, so the "share for each proposer" (`kept.ts:16`) does not protect a single dashboard. The limit of 50 is older than this change.

### n-1 (nit): writes that never end
Read: five KV writes that never settle hold all lanes, and the alarm, which re-arms for now after its 10 s, keeps the object alive, so nothing frees them until the runtime does. The README states the risk for one name; say it
for five. Before this change one such write blocked everything.

### n-2 (nit): a behaviour held only by a test that reads the source
Mutant 3 (older rows of a name stay when the newest is set aside) is caught by `rules.test.ts`, which compares the text of the statement, and by no test of behaviour.

## What was tried and held

- **Queue, random interleavings (ran).** 120 runs with fixed seeds: settings and key changes at once, alarms by hand, 231 crashes (`abort`), 75 evictions, a KV that takes 0 to 800 ms, refuses a quarter of the
  writes and more than one a second for a name, and lands a lost object's write up to 800 ms later. 957 writes landed, 693 were refused. In no run did an older setting land after a newer one, were two writes of a
  name under way, was `published` answered before KV had the change or a newer one, or did KV differ from storage at the end; the queue emptied by the object's own alarm each time. A lost write that lands
  later than a second was not tried: the README names that risk.
- **Rollback (ran).** The whole suite of `origin/main`'s control on storage brought to version 5 (columns, triggers, indexes): 421 of 431 pass. The ten others pin the schema version or read the source text that this
  experiment changed. After every request, `dashboards.bytes` was compared with the sum of the revisions: never different, there or in this branch's whole suite.
- **This branch's suite with that check built in (ran).** 473 of 475; the two that fail count rows read and read the source, and see the added statement. The four suites for this change pass on the plain copy, 75 of 75.
- **Upgrade cut off half way (read).** All pending versions run in one transaction (`contracts/schema.ts`), so there is no half-way state. The author's times were not repeated.
- **`edge/src/auth.ts` (read, and three mutants).** The end is checked after the cache, an unreadable end authenticates nobody, 20 s and 30 s add up to the documented time. The reader is in the base already, so an edge
  of either release reads the records of either control. A rotation with an overlap whose record KV refuses past its end becomes a delete.
- **Tenant in every statement; audit words (read).** All new statements name the tenant. The new entries hold revision numbers, sizes and outlines, no secret and no whole document.
- **Other costs at the caps (ran).** A deletion with 1,999 deleted dashboards reads 12,024 rows and writes 5; a decline with 1,000 closed proposals reads 6,031 and writes 7. In proportion.

## Mutants

Thirteen of the reviewer's own, on a copy whose unmutated tests passed, a fresh module cache each. Control: `kept`, `outbox`, `keys`, `compat`, `durability`, `rules`. Edge: the whole suite.

| # | Mutant | Result |
|---|---|---|
| 1 | `done` removes only its own row, not older ones of the name | killed (compat, rules) |
| 2 | a pause holds only the refused row, not a newer one | killed (outbox) |
| 3 | a row set aside leaves older rows of its name | killed (rules only, see n-2) |
| 4 | a queued row is due for the alarm at once | killed (outbox) |
| 5 | a record without `expiresAt` and under a minute to go is sent as it is | killed (keys) |
| 6 | the alarm is not set again after the send | killed (outbox) |
| 7 | `trimDeleted` counts dashboards in use | **survived** (m-1) |
| 8 | one fewer of the newest revisions is spared | killed (kept) |
| 9 | the state of a month ago is not kept | killed (kept) |
| 10 | no bound on what one change removes | **survived** (m-1) |
| 11 | a secret is taken at the very moment of its end | killed (auth) |
| 12 | KV's cache for a key is 60 s | killed (auth) |
| 13 | an end that cannot be read counts as none | killed (auth) |

7 and 10 ran against the suites named, not all 36 files; they are the ones that exercise `kept.ts`.

## Not checked

Cloudflare itself (KV's real refusals, how late a lost object's write lands, upgrade times there); the end-to-end suite and a stage; the author's own mutants and upgrade times; the suites of `mcp/`, `dashboard/`, `docs/` and
`deploy/`; two releases running side by side as Workers (read only); how `outbox.test.ts`, which asserts times of 0.5 to 3.6 s, behaves on a slower runner; the size of a proposal's outline in the audit log with many operations.
