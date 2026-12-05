# Re-check of the D89 fix pass

Branch `origin/claude/cloudflare-observability-platform-ibaqya-retention`, head `5210498`. I judged
the fix commits on their code:

- `8e2b8e3` (contracts)
- `34af2e5` (control)
- `b19ebe3` (stack)
- `a0d7cc9` and `8f27bc8` (docs)

The author's dispositions are in `design/reviews/d89-retention.md`. This is a narrow re-check of the
first review's findings. Nothing was committed or deployed.

## Verdict: approve with changes

- **M-1 is fixed.** I verified it with my own reproduction, extended to cover eviction.
- **M-2 is fixed for the case the first review described.** A stale *longer* record no longer
  re-arms the old due date. The give-up path now gives a wait of about an hour, not days.
- **One new major.** The deletion-safety half of M-2 is not pinned by any test (mutant T1
  survives). The give-up path also deliberately expires data with a record it knows is stale. With
  a stale *shorter* record, that deletes data the current policy keeps. I demonstrated this
  locally. The fix is small.

## What I ran (measured here, local workerd)

**Setup.**
- A copy of the worktree at `5210498`, made with `tar` (no `.git`). I checked the key files
  against `git show 5210498:<file>`.
- Every run used `env -u CLOUDFLARE_API_TOKEN -u CLOUDFLARE_ACCOUNT_ID`, a fresh
  `--fsModuleCachePath`, `--maxWorkers=2`, and `flock` on the machine lock.

**Baseline.**

| Suite | Result |
|---|---|
| control `test/retention-apply.test.ts`, plus my re-check test | 6 of 6 |
| stack `test/retention-due.test.ts` | 5 of 5 |
| `tsc --noEmit` in `control/` and `stack/` | clean |

I did not re-run the whole suites.

**My M-1 re-check test** (copy only). The queue is failing throughout:

1. A retention PUT, then `POST /keys/{id}/disable`.
   - The disable answers `kv: "published"`, and KV has `disabled: true` at once.
   - `maint.owed` is `1`, and the alarm is set to about 30 s.
2. `evictDurableObject`.
   - `maint.owed` is still `1`, and the alarm is still set.
3. A second change.
   - `maint.owed` becomes `2`.
4. The queue comes back and the alarm runs.
   - Exactly one request is sent: `{v:1, tenant, retentionRevision:2}`.
   - `maint.owed` is cleared, and so is the alarm.

**My stale-shorter test** (copy only).

- **Setup.** KV holds `revision 1` with a 1-day retention: a stale copy of a shortening that was
  reverted. The request asks for revision 2.
- **Without give-up.** The run throws `StaleRetentionError` and nothing is expired.
- **With `retentionGiveUp`.** The run removed 3 files that revision 2 (30 days) keeps.
- **Under mutant T1.** The same test fails at the no-give-up step, while the author's five tests
  pass.

## Findings

### r2-M1. The stale-shorter-record case is untested (T1 survives), and the give-up path expires with a record it knows is stale

**Where.**
- `stack/src/maintain.ts:261-270`: the stale check, then `expireTenant`.
- `stack/src/maintain.ts:500`: give-up.
- `stack/test/retention-due.test.ts`: the M-2 test only uses a stale record that is *longer* than
  the new one.

**(a) Test gap.** The author's M-2 test stales a 30-day record against a 1-day change. Expiring
with that stale copy removes nothing anyway, so "nothing expired on the old copy" holds whether or
not the check comes before expiry.

Mutant T1 moves the throw after `expireTenant`, so the run expires with the stale copy and then
throws. It passes all five tests. Under T1, a run for a revert reading a stale shortened copy
deletes data, then throws, and the retry finds it already gone. That is exactly what
`contracts/maintenance.ts` says the revision prevents ("a stale shortened record could expire what
the current policy keeps").

**(b) Give-up.** At the 5th delivery the run "runs on what it reads", and that includes expiry.

When the record read is older and *shorter* than the one asked for, the give-up run expires data
the current policy keeps. This happens on a revert of a shortening, or on any lengthening: 30 → 90
read as 30 deletes what crosses 30 days. My test shows 3 files removed that revision 2 keeps.

Giving up gains nothing by expiring:
- If the stale record is longer, it expires less than the new policy would. The next run, due
  within the hour, applies the new one.
- If the stale record is shorter, expiring is the one harmful outcome.

This needs KV to stay stale for more than about 345 s at the consumer's location, so it is unlikely.
But it is the worst outcome, and the docs now say the opposite:
- `stack/README.md`: "does not run on it … gives up … runs on what it reads".
- D89 "Undo": "The request for the revert does not run on the stale copy".

**Fix.**
- On give-up, skip `expireTenant` and record `staleRetention`, still due within the hour. Compact,
  purge, sweep and the marker can run.
- Equivalently: when giving up, pass a flag to the janitor so it expires nothing.
- Add the stale-shorter test: a record `revision 1` with 1 day, asked for revision 2. Assert
  `StaleRetentionError` and no files removed. With give-up, assert no files removed and a due time
  within the hour.
- List T1 in `stack/README.md`.

### r2-m1. Two KV reads in one run: the revision check and the policy read are separate gets

**Where.** `stack/src/maintain.ts:261` (`retentionRevisionRead`) and then `janitor`'s
`readRetention` inside `expireTenant`.

The check reads the record once, and expiry reads it again. If the second get returned an older
copy than the first, expiry would apply a record the check never saw. Within one invocation at one
location this is very unlikely, but nothing guarantees it.

**Fix.** Read once: have `expireTenant` take the raw record, or return the `revision` it applied.
Then do the comparison on the record actually used, before `ledger.expire`.

### r2-m2. R7 is equivalent in normal operation; one benign exception

R7 (owe the latest revision, not the highest) is equivalent while rows drain in order:
- `drainOnce` publishes outbox rows strictly in `seq` order, one drain at a time.
- Each retention row's `revision` is the section's version, which grows with every commit, and
  nothing deletes a `settings` row.
- So the latest drained retention row always carries the highest revision.

The exception is a control rollback and re-upgrade with a send still owed:
- Rows the old release published carry no revision. With `max`, the owed value stays at the older
  revision n.
- The consumer then reads a record with no revision, takes it for stale, and waits about 345 s
  before giving up. With "latest" it would have run at once.
- Either way the result is benign, so this is not a finding against the code. A one-line note in
  the README would cover it.

### r2-m3. A request still dies with the dead-letter queue if the run fails for another reason

This is not new: it applies to any message.
- When a run fails for something other than staleness (for example `schema_too_new` during a
  deploy), the message naming a revision is now retried too, which is good.
- After `max_retries` (6 deliveries) it goes to the dead-letter queue. The marker keeps the old due
  date, and the idle tenant waits days again.
- The dead-letter queue is logged and written to R2, but nothing re-sends from it.

**Fix (optional).** When a message naming a revision is dead-lettered, set the tenant's marker due
within the hour. Alternatively, note it under Known risks.

## Questions asked, answered

- **M-1: independent of the KV drain?** Yes.
  - `sendOwed()` runs after `drainOnce()` on every drain, whatever the drain returned.
  - A send failure only returns from `sendOwed`; it never touches the outbox.
  - Verified in workerd: a key disable reaches KV while the queue is down.
- **Can an owed request be lost?**
  - *Sent but not recorded as sent:* the owed key is deleted only after `send` resolves. A crash
    in between sends it twice, which is harmless.
  - *A change made during a send:* the `DELETE … AND v = ?` keeps a newer revision owed.
  - *Alarm not re-armed:* `schedule()` arms the 30 s retry while `maint.owed` exists, and every
    `drain()` caller (request path, alarm, provision, the other RPCs) calls `schedule()` after it.
    Mutant K2 (schedule ignoring owed) is killed.
  - *Eviction:* the owed key is in SQLite and the alarm survives; verified with
    `evictDurableObject`.
  - *Send failure deleting the owed key:* mutant K1 is killed.
  - *No binding:* the owed key is dropped, as documented.
  - *Atomicity:* the owed key is set in the same `transactionSync` that deletes the outbox row.
  - `blockConcurrencyWhile` is still not held across the send.
- **Can a stale read now expire anything early?**
  - For a request that names a revision, without give-up: no. The check comes before
    `expireTenant` in the code, though no test pins it (r2-M1(a)).
  - With give-up: yes, with a stale shorter record (r2-M1(b)).
  - Flush and cron runs name no revision and can still apply a stale copy, as before D89. This is
    documented.
- **Can give-up apply an old, longer retention and leave the tenant waiting days?**
  - No: `staleRetention` pushes a due time within the hour, and mutant T4, which drops it, is
    killed. The next cron run names no revision and reads the record an hour later.
  - The remaining way to wait days is r2-m3.
- **Retry storm?** No.
  - A stale attempt costs two KV reads: the marker and the record. It wakes no Durable Object and
    calls no ledger.
  - Each message is delivered at most 5 times before give-up, with backoff 15/30/60/120 s.
  - Retrying the tenant's other messages in the same batch (for example a flush's `wrote: true`)
    delays that tenant's maintenance by at most about 225 s. Their attempt counts stay under
    `max_retries`, because the group runs at the 5th delivery of the request.
  - A bulk change across many tenants gives at most 5 cheap deliveries per tenant.
- **Backward compatibility?** Yes.
  - Old consumers read only `v`, `tenant` and `wrote`, and ignore `retentionRevision`.
  - The janitor ignores unknown record fields ("other fields are ignored").
  - Old records, and records an old control publishes after a rollback, have no `revision`. They
    matter only to a request that names one: it retries, then gives up and runs on the newest
    record, so the cost is a delay.
  - New control with an old consumer behaves as before D89's fix.
  - The `kv.settings` v1 golden gains an optional field; nothing else reads `retention:`.
- **R7 equivalent?** Yes in normal operation; see r2-m2.
- **The first review's minors marked fixed.** I re-ran the earlier mutants against the new code:

  | Minor | Mutants | Result |
  |---|---|---|
  | m-1 | S1, S2 (rewritten for the `Promise` form) | killed |
  | m-2 | C3 as K3 (owed only when under 30 days) | killed |
  | m-3 | S5 (janitor a day early) | now killed in `retention-due` |

  - m-5: the `KvState` text is fixed.
  - m-6: the wording is fixed (timing attribution, inferred vs measured, cost labelled modelled).
  - m-4: the author kept it as is and recorded it ("Undo", janitor Known risks). That is
    acceptable, except for r2-M1(b).

## Mutants (copy outside git; source compared with `cmp` and restored after each; fresh cache per run)

| # | Mutant | Suite | Result |
|---|---|---|---|
| K1 | `sendOwed` deletes the owed key after a failed send | control `retention-apply` + my test | killed (3 fail) |
| K2 | `schedule()` ignores `maint.owed` | control | killed (2) |
| K3 | owed only when `metric_samples_days < 30` (the earlier C3) | control | killed (3) |
| T1 | stale check thrown *after* `expireTenant` | stack `retention-due` | **survived** (r2-M1); killed by my stale-shorter test |
| T2 | a record without `revision` taken as fresh | stack | killed |
| T3 | give up at the 1st delivery | stack | killed |
| T4 | no hourly due time after give-up | stack | killed |
| T5 | on a stale record retry only the request messages, ack the others | stack | killed |
| S1 | a refused signal gives no hourly due time | stack | killed |
| S2 | an unlistable signal gives no hourly due time | stack | killed |
| S5 | janitor expires signals a day early | stack | killed |

- **One wasted run.** Before the harness was fixed, the first S1, S2 and S5 runs launched vitest at
  the copy's root, because the `S*` case was missing. Those results were discarded and the three
  were re-run in `stack/`.
- **Cleanup.** The copy and its caches are deleted.

## Dispositions (by the author, 2026-12-05)

| Finding | Disposition | Evidence |
|---|---|---|
| r2-M1 (a stale shorter record untested; give-up expires with a record it knows is stale) | **Fixed**, contract first (`baad1c0`, then `532980b`). `expireTenant` takes `revisionAtLeast`; on a lower, absent or unreadable revision it expires nothing and returns `stale`. `maintainTenant` throws `StaleRetentionError` on that, and at give-up logs, still expires nothing, runs compaction, the purge of keys already removed and the orphan sweep (none removes live data), and is due within the hour. D89 "Undo", DESIGN §5.2, and the stack, control and janitor READMEs no longer say "runs on what it reads" | `stack/test/retention-due.test.ts`: the reviewer's test (1 day at revision 1, revision 2 asked: `StaleRetentionError`, nothing removed; with give-up nothing removed, due within the hour; then the 30-day record removes nothing). Mutants T1 (expire, then check) and T6 (give-up expires) killed, with T2–T5, S8, J1, J3, J4: 10 of 10 |
| r2-m1 (two KV reads) | **Fixed** in the same change: one `get`; the revision compared is that of the record the policy comes from, before the ledger is asked for anything | Structural; no mutant made, since local KV gives both reads the same value (`stack/README.md`) |
| r2-m2 (R7 and a rollback) | **Recorded** as known: D89 ("Known, from the re-check") and `stack/README.md` "Known risks". A delay, never a deletion | — |
| r2-m3 (a request dead-lettered after a non-stale failure) | **Recorded** as known, not changed: D89 and `stack/README.md` "Known risks" | — |

Suites after the fix (local workerd, a fresh module cache per run, at most 2 workers): stack 14
files, 60 passed and 1 skipped; janitor 34 of 34; control 26 files, 232 of 232; `tsc --noEmit`
clean in all three. Not deployed.
