# Review: D89 (control asks for a maintenance run after a retention change; per-signal retention due time)

Branch `origin/claude/cloudflare-observability-platform-ibaqya-retention`, head `23b6c69`, against
`origin/main` (`c404c13`). Reviewed 2026-12-05 by someone who did not write the change and was not
given the author's reasoning beyond D89 and the S20 README. Nothing committed, nothing deployed.

## Verdict: approve with changes

No blocker. I could not find a way for D89 to delete data earlier than the retention record in KV
allows.
- **Part (b)** only decides when the cron wakes a tenant. The run it causes expires with
  `expireTenant(now)` and the janitor's own cutoff, both unchanged by D89. So a due time that is
  too early costs a wasted run, not data.
- **Part (a)** makes a run happen about 120 s after a change. That run reads the policy from KV
  like any other run.

There are two majors:
- **M-1.** Control's maintenance send sits in the outbox's in-order drain. A queue failure now
  holds back every later KV publication of the tenant, key disables included. I demonstrated this
  locally.
- **M-2.** A run that reads the old record silently puts the tenant back into the exact bug D89
  fixes. Nothing in the message lets the run tell that it read a stale record.

Two of my stack mutants survive. They are in the new "within the hour" branches, which D89 claims
but no test covers.

## What I ran (all measured here, local workerd, copy of the tree outside git)

- **Setup.** The copy was taken by `tar` of the worktree (without `.git` and `target*`) into the
  scratch area. Every run used `env -u CLOUDFLARE_API_TOKEN -u CLOUDFLARE_ACCOUNT_ID`, a fresh
  `--fsModuleCachePath`, `--maxWorkers=2`, and `flock` on the machine lock per job.
- **Baseline.**
  - `control`: `test/retention-apply.test.ts` 3/3.
  - `control`: whole suite 26 files, 230/230. This matches the README.
  - `stack`: `test/retention-due.test.ts` 2/2.
  - `npx tsc --noEmit` is clean in `control/` and `stack/`.
  - I did not run the whole stack suite.
- **Demonstration of M-1.** I wrote a throw-away test, `review-d89.test.ts`, in the copy only. It
  passed, which confirms the finding. Output:
  `disable response kv = pending; KV key record = {..."disabled":false}; revocation = null`, then
  after 3 alarms `KV key record = {..."disabled":false} sends attempted 5`.

## Findings

### M-1. A failing queue send now blocks the tenant's whole outbox, including key disables and revocation

**Where.** `control/src/tenant.ts:287-293`. The send runs inside the drain's `try`. On failure,
`return false` stops `drainOnce`, and later rows are never reached.

**How it fails.**
1. An admin changes retention, and the `viz-maint` send fails (Queues degraded, or a producer
   binding pointing at a queue that is gone). The retention row stays at the head of the outbox.
2. The admin then disables a leaked key, or rotates or deletes one.
3. The new `key:<keyId>` row, carrying `disabled: true`, and the `revocation:<tenant>` row queue
   behind the retention row. Neither reaches KV until the queue recovers.
4. Edge authenticates from KV. The disabled key keeps writing at edge for as long as the queue is
   down. Newly created keys don't work at edge, and `limits:` and `pool:` changes don't apply.
5. The API answers `kv: "pending"`, which callers read as "retried within 30 s"
   (`control/src/openapi.ts:72`).

I reproduced this in workerd: a 60-day retention PUT with the queue failing, then
`POST /keys/{id}/disable`. After 3 alarms, `key:<keyId>` in KV still had `disabled: false`.

Before D89 only KV itself could stall the outbox. D89 couples credential revocation to an
unrelated dependency. D89's alternative (e) was rejected with "sending before deleting the row
gives the same at-least-once delivery", but it does not give the same isolation.

**Fix.** Take the send out of the KV row's success path:
- In the same SQL statement that deletes the published retention row, insert a separate
  `maint_request` row (tenant_meta key or outbox kind). The alarm sends it independently and
  deletes it after `send` succeeds. That is still at-least-once, and a queue outage holds nothing
  but itself.
- Alternatively, catch the send failure, record "request owed" in tenant_meta, and continue the
  drain. The alarm retries the owed request.
- Add the test above: queue failing, retention change, then a key disable reaches KV.
- Do this in either case: `kv` must say `published` when KV was written.

### M-2. A run that reads the previous record acknowledges the request and re-arms the old due date, silently

**Where.**
- `contracts/maintenance.ts:28-37`: the message carries only `{v, tenant}`.
- `stack/src/maintain.ts:279-291`: the due time comes from whatever policy the run read.

**How it fails.**
1. Control publishes `retention:<tenant>` (30 → 1 day) and sends the request with a 120 s delay.
2. The consumer at location L reads the key. If L still serves the old value, the run reads 30
   days. KV says "up to 60 seconds or more" (training knowledge), and a read at L in the last
   minute can keep a cached copy.
3. The run expires nothing new, computes `nextDueAt` from 30 days, writes the marker and acks the
   message.
4. The idle tenant then waits until the old expiry date, up to 30 days. That is exactly the gap
   S20 found. No log line or marker field says so.

D89 labels 120 s correctly as "a margin, not a guarantee". The contract comment's "its marker says
when it looks again" is literally true, but the marker says the *old* date.
- `stack/README.md:74` ("applied by a maintenance run about two minutes later") states it
  unconditionally.
- `control/README.md:228` ("A change is applied within minutes") states it unconditionally.
- `design/DESIGN.md:477` ("delayed 120 s so the run reads the new record") states it
  unconditionally.

This is a guess acknowledged as a success, against AGENTS.md's "Refuse rather than guess".

**Fix.**
- Carry the expected record in the request: `retention` = the exact JSON text published, or its
  SHA-256, or better the settings `version`, added as a field of the KV record. The janitor
  already ignores unknown fields; this is a `contracts/` change first.
- `expireTenant` returns the raw text or version it read. When the run read a record different
  from (older than) the one the message names, `consumeMaintBatch` retries the message with a
  delay instead of acking. After the queue's retries it logs it as a stale read, and the marker
  carries a reason, as `retention` does for unreadable records.
- Until then, reword the three READMEs and DESIGN: "usually about two minutes later; a run that
  still reads the old record leaves the change to the old due date".

### m-1. The new "look again within the hour" branches are untested; two mutants survive

**Where.** `stack/src/maintain.ts:286-295`.

D89 claims "a signal whose expiry the ledger refused, or whose files cannot be listed, is looked at
again within the hour". Removing either `due.push(Date.now() + HOUR_MS)` (mutants S1, S2) passes
`retention-due.test.ts`, and no other stack test mentions a signal error.

**Failure scenario under such a regression.** A ledger of an older release answers `unknown table`
for `spans` during a deploy. An idle tenant with spans and no metrics then has nothing due, its
marker is deleted, and its spans are kept for ever. That is late, not early, but it is the bug D89
exists to fix.

**Fix.** Add a test with a ledger stub whose `expire` throws for the signal tables, and one whose
`plan` throws for them. Assert `nextDueAt <= now + HOUR_MS`. List S1 and S2 in `stack/README.md`.

### m-2. The control test does not pin "every change sends"; mutant C3 survives

**Where.**
- `control/test/retention-apply.test.ts:64`.
- The send is conditioned only on the key at `control/src/tenant.ts:287`.

Mutant C3 sends only when the new `metric_samples_days < 30`, and it passes all three tests,
because every value in the test is 1, 2 or 3 days. Under that regression, a shortening from 90 to
45 days, the realistic case, would send nothing.

**Fix.** Add a change between values ≥ 30 (90 → 45 confirmed) and a change of `trace_days` alone.

### m-3. The new stack test pins the wake-up time but not that the run at that time deletes nothing earlier

**Where.** `stack/test/retention-due.test.ts:61-71`.

Mutant S5 makes the janitor expire signals one day early (`cutoffDay(now, keepDays - 1)`). It
passes this test and is caught only by `janitor/`'s own tests (3 of 33 fail). The D89 test calls
`enqueueDue(due - 1)` but never a run at `due - 1`.

**Fix.** Add `maintainTenant(..., { now: due - 1 })` and assert `expired.removed` is empty before
the run at `due`. This ties the marker to the janitor's actual cutoff, which is the property that
matters.

### m-4. An accidental shortening is now irreversible after about 120 s for an idle tenant, and a stale read can apply a reverted one

**Where.** `contracts/maintenance.ts:37`, `janitor/README.md` "Known risks".

**How it fails.**
1. An admin confirms a shortening by mistake and reverts it 30 s later.
2. Before D89 an idle tenant lost nothing, because no run came before the old due date. Now the
   request from the first change runs at T+120.
3. It normally reads the reverted record, which is fine. But if L still serves the shortened value
   (it was cached there between T and T+30), the run expires data the current policy keeps.

For active tenants this was already possible through any flush's run. The janitor README's "A
retention shortened by mistake removes data at the next run" covers it in principle. D89 makes the
next run a fixed 120 s.

**Fix (cheap).**
- Record the change time in the retention record, for example `changed_at`.
- Have the janitor apply a shortened policy only once it is N minutes old (for example 10), and
  set the delay to N. That gives an undo window and makes KV staleness of a minute or two
  irrelevant.
- At least, add the D89-specific sentence to "Known risks" and to the confirmation's response
  text.

### m-5. The `kv: "pending"` answer is now ambiguous

**Where.** `control/src/openapi.ts:72`.

`KvState` says "Whether the change has been written to KV". With D89, a PUT whose KV write
succeeded but whose send failed answers `pending`, and the author's own test asserts it
(`retention-apply.test.ts`, failing-send test). M-1's fix removes this. Otherwise, document it.

### m-6. Evidence wording

1. **The 09:35:21 run is attributed by timing, not by its message.**
   `spikes/s20-retention/README.md:127`: the run 124 s after the PUT is attributed to control's
   request by its time (120 s plus batch timeout). The tail does not show the message body, and a
   flush's `wrote: true` message is indistinguishable in that log line. This is very likely right;
   say "attributed by its timing", or log the message's producer next time.
2. **A modelled claim is worded as measured.** `control/README.md:236` says "its expired data
   stayed queryable until the expiry date computed with the old policy". What S20 measured was
   that data was still answered 70 s after the change, until a request was sent by hand. The "until
   the expiry date" part is from the code. Label it as inferred.
3. **The cost is not labelled.** D89's "Cost of it" (three more ledger `plan` calls per run) has
   no label.
   - Each call returns every file of the table to find one day.
   - The five `plan` calls are sequential awaits (`stack/src/maintain.ts:258-264`).
   - This runs on every maintenance run, including every flush-triggered one.
   Say "not measured", and either use `Promise.all` or have the ledger answer the oldest day per
   table. D89's "would change if" already names the second.
4. **These are right:**
   - "Inferred, not observed" for the next idle cron (S20 README, idle window).
   - 70 s and 124 s, which match the stage log.
   - US$0.0058 over a stated window, measured on Cloudflare.
   - 120 s labelled "margin, not a guarantee".
   - KV's 60 s labelled as training knowledge.

## Checks that found nothing

- **Duplicate sends.**
  - A crash between `send` and the row's `DELETE` sends twice.
  - A failed send repeats the same KV value and sends again.
  - Both are harmless: runs are idempotent, and the consumer groups a batch's messages per tenant
    into one run.
- **Lost sends.** None while the binding is present. Without it nothing is sent, as documented.
  `deploy/configure.mjs:350-351` stages producer queue names, so a stage's control sends to its own
  `viz-<stage>-maint`, not production's.
- **Quick successive changes.** Rows drain in order, one send each, and each run reads the newest
  record it can see. KV's one-write-per-second limit turns a second write within a second into a
  failed row, which is retried by the alarm.
- **Retry storm.** At most one KV put per tenant per `OUTBOX_RETRY_MS` (30 s) while the queue is
  down. No backoff is needed at this rate.
- **One alarm.** There is no new alarm; `schedule()` is unchanged.
- **`blockConcurrencyWhile`.** It is held only in the constructor for SQLite. `drain` and the send
  are outside it.
- **Tenant identity.** The message's tenant is `this.tenant`, loaded from the object's own SQLite.
  The trigger compares the outbox row's key with `retention:${this.tenant}`. Nothing comes from
  request input.
- **Day boundaries.** `expiresAt` uses `Date.parse('<day>T00:00:00Z') + (keepDays+1)·day`, in UTC.
  The janitor's `cutoffDay` uses `toISOString()`, also UTC. They agree that day D expires at
  midnight UTC of D + keepDays + 1, with no local time zone anywhere. Mutant S3 (one day earlier)
  is killed.
- **A signal with no files.** `oldestDay` gives `undefined`, so there is no due entry. Correct.
- **Lengthened retention.** The run reads the longer policy, and the marker moves later. Nothing
  is deleted.
- **Missing record.** It reads as the default (30 days). Control never deletes a retention record.
  A just-created record read as absent is the janitor's existing known risk, not made worse by
  D89: a tenant without a record already had data past 30 days expired.
- **Unreadable record.** `expireTenant` refuses (nothing expired), the marker comes due hourly
  with the reason, and D89 changes nothing there.
- **D89-c (`trace_index` vs `spans`).** I verified it as equivalent under the contract.
  - `contracts/TRACES.md:194` and `:323-326`: a fragment's day is the day of its first span's
    start, the unit's spans and `trace_index` files enter in one change, and both are expired in
    one change by their own day with the same cutoff.
  - Compaction keeps each file's day (spans by hour, `trace_index` per day).
  - So some `spans` file of the fragment's day always exists while the fragment does, and the
    oldest `trace_index` day is never older than the oldest `spans` day.
  - Even if that broke, the mutant would make spans due *later*, not delete early. The code lists
    both tables anyway.

## Mutants (copy outside git; source restored and compared with `cmp` after each; fresh module cache per run)

| # | Mutant | Suite run | Result |
|---|---|---|---|
| C1 | `void this.maint.send(...)` (fire and forget) | control `retention-apply` | killed (2 of 3 fail) |
| C2 | `RETENTION_APPLY_DELAY_S = 30` (under KV's ~60 s) | control `retention-apply` | killed (1 of 3) |
| C3 | send only when the new `metric_samples_days < 30` | control `retention-apply` | **survived** (m-2) |
| S1 | refused signal (`s.error`): no hourly due | stack `retention-due` | **survived** (m-1) |
| S2 | signal whose files cannot be listed: no hourly due | stack `retention-due` | **survived** (m-1) |
| S3 | due at `day + keepDays` (a day early) | stack `retention-due` | killed (2 of 2) |
| S4 | only the first signal group gets a due time | stack `retention-due` | killed (1 of 2) |
| S5 | janitor expires signals one day early (`cutoffDay(now, keepDays - 1)`) | stack `retention-due`; janitor whole suite | survives `retention-due`; **killed by janitor** (3 of 33) (m-3) |

No mutant ran in the shared tree. The copy and its caches are deleted after this review.

## Dispositions (by the author, 2026-12-05)

| Finding | Disposition | Evidence |
|---|---|---|
| M-1 (a failing send stops the tenant's whole outbox) | **Fixed**, contract first (`8e2b8e3`, `34af2e5`). The published retention row records the request as owed (`tenant_meta` `maint.owed`, the highest revision) in the transaction that deletes the row. The request is sent after the drain and apart from it, and the one alarm retries it. `kv` says only whether KV was written | `control/test/retention-apply.test.ts`: the reviewer's case (a key disabled after a retention change reaches KV while the queue is down); two changes while it is down give one request for the newer revision. Mutants R1 (the send back inside the drain), R2–R4 killed; R7 (latest, not highest, revision owed) survived and is equivalent while the outbox drains in order |
| M-2 (a run that reads the old record applies it and acknowledges) | **Fixed**, contract first. `retention:<tenant>` carries `revision`; the request names it (`retentionRevision`). A run that reads an older copy, or one without a revision, throws `StaleRetentionError` before expiring anything, and every message of the tenant is retried (15, 30, 60, 120 s). From the 5th delivery it logs that it gives up, runs on what it reads, and is due within the hour. The READMEs and DESIGN now say "usually", with the caveat. Not deployed: the stage was judged unnecessary, because the logic is local (one KV read and a comparison) and the queue retry path is the one the consumer already uses for every failure | `stack/test/retention-due.test.ts` (M-2 test and consumer test). Mutants R5, R6, S6–S13 |
| m-1 (the "within the hour" branches untested) | **Fixed**. A ledger whose `expire`, or whose `plan`, fails for the span and log tables: due within the hour | Mutants S1, S2 |
| m-2 (C3: only short values tested) | **Fixed**. 30 → 90, 90 → 45 confirmed and `trace_days` alone each send one request | Mutant C3 |
| m-3 (no run at `due - 1`) | **Fixed**. A run a millisecond before the due time expires nothing | Mutant S5, now caught in `retention-due` |
| m-4 (the undo window) | **Decided: kept as is**, recorded in D89 ("Undo") with the evidence. A tenant that sends data never had a window, because every flush asks for a run (S20, S18). The protection is the confirmation. A delay rule needs a format with two policies and an effective time. The confirmation's text now says "usually within minutes", and the residual (a revert within about a minute read stale by a run) is in `janitor/README.md`, "Known risks" | — |
| m-5 (`kv: "pending"` ambiguous) | **Fixed** by M-1, and the API description says what it means | `control/openapi.json` |
| m-6 (evidence wording) | **Fixed**. (1) S20's 09:35:21 run is labelled "attributed by its timing", with why no flush or cron explains it. (2) Control's README separates what S20 measured (70 s, then a request by hand) from what is inferred (the old due date). (3) D89's cost is labelled "modelled from the code, not measured", and the five `plan` calls are issued at once | — |

Mutants of the fix pass: control 8 of 9 killed (R7 survived, equivalent while the outbox drains in order); stack and janitor 11 of 11 killed. Tables in `control/README.md` and `stack/README.md` (D89 sections).
