# Adversarial review: rule health persisted in `rule_health` (D95, PR #27, `7ac1da9`)

Reviewer stance: adversarial, not the author. Scope: `git diff origin/main -- ruler/src contracts
ruler/contracts-proposal ruler/test` on branch `claude/cloudflare-observability-platform-ibaqya-ruler-health`
(worktree `/home/user/viz-ruler`, HEAD `7ac1da9`). Read first: AGENTS.md ("Durable Objects"),
`ruler/src/ruler.ts` on `origin/main`, `deploy/lib/schemas.mjs`, `deploy/lib/formats.mjs`,
`contracts/COMPATIBILITY.md` §6. Findings were formed from the code and reproduced in a scratch copy
(`git archive HEAD`, `node_modules` linked); D95 and the README's part 16 were read afterwards (last
section). The reviewer did not modify the worktree (see "Note on the tree" at the end).

**Summary.** No blocker. One major: the "rows are trusted only under a cursor flagged
`ruleHealth: 1`" guard is re-armed by the first heartbeat after a roll forward, before the groups
whose rows are stale have been re-evaluated, so stale health is shown as current after the next
restart; this contradicts D95 (5) "never as stale health". Reproduced. Three minors (one reproduced
with a test that fails, one reproduced as a write count, one by reading), two nits; 6 of 20 mutants survive. Memory/storage ordering in the tick, tenant scoping, `blockConcurrencyWhile`,
chunk sizing and the move/delete/release paths held.

| # | Severity | Rule / claim | Where | Shown by a failing test |
|---|---|---|---|---|
| H-1 | major | D95 (5); AGENTS "storage is the only source of truth" | `ruler/src/ruler.ts:1243-1263` (heartbeat), `:541-555` (load) | yes |
| H-2 | minor | D95 (4) "a rule that left loses its entry"; load order | `ruler/src/ruler.ts:541-555`, `:960-966` | yes |
| H-3 | minor | D95 (5); README "Known risks" wording | rollback window, `ruler/src/ruler.ts:468`, `:541` | no (by reading; the shape of H-1's test without the cursor rewrite) |
| H-4 | minor | D95 and the `ruler.ts` header: "a tick that changes none of them writes nothing"; README "the engine's messages here are stable" | `ruler/src/health.ts:34-37`; `ruler/src/statemachine.ts:210`, `:247`; `ruler/src/anomaly.ts:843`, `:876` | yes (write count) |
| H-5 | nit | AGENTS "tests must have teeth" | `ruler/test/health.test.ts` | 6 surviving mutants |
| H-6 | nit | orphan rows | `ruler/src/ruler.ts:1310`; previous release's delete/release | no |

---

## Major

### H-1. The heartbeat restores trust in rows of groups not yet re-evaluated after a roll forward

**Where.** `heartbeat` (`ruler/src/ruler.ts:1243-1263`) writes `ruleHealth: 1` at the first tick
after a load that distrusted the rows (`cursorKeepsHealth === false`, `:468`), whatever that tick
evaluated. `load` (`:541-555`) then trusts every row of every group on the next restart. Only the
groups due at that tick (`tick`, `:686-697`) have had their rows rewritten by `commit`; every other
group's rows are still the ones from before the rollback, which the previous release did not
update. An alarm with no group due (a hand-off retry) sets the flag having rewritten nothing.

**Sequence.**
1. Release N (this PR) evaluates groups `fast` (1m) and `slow` (1h); `slow`'s rule fails: row `err`.
2. Rollback to N-1 (schema 3, compat 1 lets it open storage). It evaluates `slow` (now `ok`, memory
   only) and writes its heartbeat without `ruleHealth`.
3. Roll forward to N. `load` correctly distrusts: every rule `unknown`.
4. The next alarm evaluates `fast` only; `heartbeat` writes `{ruleHealth: 1}`.
5. Eviction (routine between 1-minute alarms). `load` trusts `slow`'s row: `err`, with
   `lastEvaluationMs` lifted to `slow`'s cursor time (`:550`), i.e. stale health stamped with the
   time of an evaluation that found `ok`. It stays until `slow`'s next tick (up to an hour); a
   rule of the previous release's deleted-and-recreated group of the same name inherits the
   deleted one's health the same way.

**Reproduction** (`ruler/test/review-health.test.ts`, scratch copy only, "F1"): `setup({heartbeatMs: 0})`,
the two groups above, tick until both are evaluated, rewrite the cursor as the previous release does
(the PR's own `asPreviousReleaseCursor`), evict, then `nextTick` (only `fast` due; asserted), check the
cursor has `ruleHealth: 1`, evict:

```
F1 after reload {"health":"err","lastError":"broken","lastEvaluationMs":4102447987889} …
AssertionError: expected 'err' not to be 'err'
```

The PR's test "rows are not trusted under a cursor a release before them wrote" passes only because it
has one group, which is due at the first tick after the roll forward.

**Impact.** The monitors list and `/api/v1/rules` show a monitor as failing (or as healthy) when the
last evaluation found otherwise, with a recent evaluation time: the exact failure D95 (5) says cannot
happen. Alerts are unaffected. Self-heals at the group's next evaluation; recurs on every restart until
then.

**Fix.** Do not set the flag until every row has been rebuilt from what this release knows. Simplest:
in the heartbeat transaction that first sets `ruleHealth: 1` after a distrusted load, call
`rewriteHealth(g)` for every group (rules still `unknown` drop out, so stale rows of groups not yet
evaluated are deleted, and H-2's chunk past the end goes too) and delete rows whose `grp` is not a
current group (`DELETE FROM rule_health WHERE tenant = ? AND grp NOT IN (…)`). One-off cost: one row
per chunk per group. Alternatively delete the tenant's `rule_health` rows inside the constructor when
the cursor is not flagged (local SQLite, allowed under `blockConcurrencyWhile`). Add the two-group
test above to `health.test.ts`.

---

## Minor

### H-2. A chunk past a group's end survives a roll forward and overrides the fresh chunk at every load

**Where.** `commit` writes only chunks below `ceil(rules/200)` (`ruler/src/ruler.ts:930-966`); only
`rewriteHealth` (save, import) deletes chunks past the end (`:1025-1029`). `load` reads rows
`ORDER BY grp, chunk` and lets a later chunk's entry for a key replace an earlier one (`:542-551`),
and it accepts a key from any chunk, not only the chunk its position puts it in.

**Sequence.** A 300-rule group (chunks 0, 1) with R250–R299 failing. Rollback; the previous release
saves the group as R150–R299 (150 rules, one chunk) without touching `rule_health`, and sees
R250–R299 recover. Roll forward: chunk 0 is rewritten (`ok`); chunk 1, past the end, is never
touched again and still says `err` for R250–R299 (now at positions 100–149). With H-1's flag set,
each load reads chunk 0 then chunk 1, and chunk 1 wins.

**Reproduction** (scratch test "F2": the rows snapshotted before a save and restored after it, to stand
for the previous release's save):

```
F2 rows [0,1] after 1st reload {"health":"err","lastError":"old failure",…} after 2nd {"health":"err",…}
AssertionError: expected [ 'err', 'err' ] to deeply equal [ 'ok', 'ok' ]
```

**Impact.** Stale health shown as current, and unlike H-1 it does not self-heal at the next tick: the
tick fixes memory and rewrites chunk 0, the next restart brings the stale value back, until a save
of the group by this release. Needs a group over 200 rules and a save during a rollback.

**Fix.** H-1's fix removes the row. Independently, in `load`, accept an entry only from the chunk its
rule's current position puts it in (`Math.floor(index / RULE_HEALTH_CHUNK) === row.chunk`), which makes
the reader independent of anything a writer that did not know the layout left behind.

### H-3. The rollback window: rows trusted though the previous release evaluated after them

**Where.** `load` (`ruler/src/ruler.ts:468`, `:541`) trusts rows under a flagged cursor. The previous
release rewrites the cursor only at its heartbeat, `heartbeatMs` (5 min) after the flagged cursor's `at`.

**Sequence.** N writes a flagged cursor at T; rollback at T+1m; N-1 evaluates and sees a rule
recover (memory only), or deletes a group and saves a new one of the same name, or removes and
re-adds a rule; roll forward before T+5m. The flag is intact, the rows are trusted: stale health,
stamped with the cursor's time; a recreated group or re-added rule inherits health it should not
have (the opposite of the PR's test "a rule removed and saved again starts unknown").

**Impact.** Display only, until the group's next evaluation (a group interval, which can be an hour,
not "one heartbeat" as README "Known risks" says). The previous release leaves no durable trace of an
evaluation before its heartbeat, so this cannot be detected; compat 1 is still truthful in the
COMPATIBILITY §2.3 sense (N-1 opens, reads and writes schema-4 storage correctly; `rule_health` is
not in its complete format declaration, so `readsOf` puts no constraint on the rollback).

**Fix.** Keep it accepted, but say it precisely: in D95 and README "Known risks", "after a rollback and
a roll forward within one heartbeat, health and a deleted-and-recreated group's health may be stale
until the group's next evaluation (up to its interval)". Remove "never as stale health" from D95 (5),
README part 16 and the `Cursor` comment.

### H-4. The ruler's own error messages change every tick, so a steadily failing rule writes every tick

**Where.** `sameHealth` (`ruler/src/health.ts:34-37`) counts any change of `lastError` as a change.
The ruler's own messages carry counts that move every tick: `exceeded limit of ${limit} with
${numActivePending} alerts` (`statemachine.ts:210`), `… with ${samples.length} series` (`:247`),
`state_limit_exceeded: … would be ${bytes} bytes for ${n} series` (`anomaly.ts:843`, `:876`).

**Reproduction** (scratch test "F4"): a group with `limit: 1`, one alerting rule returning 3, 4, 5 …
series: `sqlRowsWritten` per tick `[1, 1, 1, 1, 1]` where the steady state is 0
(`lastError` "exceeded limit of 1 with 7 alerts").

**Impact.** Cost, bounded: one row per chunk per tick for as long as the rule stays over its limit
(43,200 rows a month for a 1-minute group, about $0.04, modelled at $1 per million rows written).
D95 "Would change if" and README "Known risks" accept this class for engine messages and say "the
engine's messages here are stable"; it is already common with the ruler's own messages, for the
most ordinary failure a user causes (a group limit).

**Fix.** Either take the counts out of those messages (or compare a stable prefix/error class in
`sameHealth`) or write a change of error text alone, with health and no-data unchanged, at most once per
`heartbeatMs`, tracking what was last stored. Correct the README sentence.

---

## Nits

### H-5. Six surviving mutants

Mutants applied one at a time to the scratch copy, each run with its own `--fsModuleCachePath`, over
`health`, `compat`, `golden`, `anomaly` and `nodata` test files (87 tests; baseline 87 of 87 pass).
The table below lists each mutant.

| Mutant | Result | Caught by |
|---|---|---|
| M1 heartbeat writes the cursor without `ruleHealth: 1` | killed | 14 tests (compat upgrade, health rebuild, replay, …) |
| M2 `load` trusts rows whatever the cursor | killed | "rows are not trusted under a cursor a release before them wrote …" |
| M3 heartbeat not forced after a distrusted load | killed | the same, and "storage at version 3 migrates to 4 …" |
| M4 memory adopts staged health before the transaction | killed | "a crash inside the tick's transaction …" |
| **M5 `rewriteHealth` keeps chunks past the group's end** | **survived** | none (no test shrinks a group across a chunk boundary; H-2 is this row left behind) |
| M6 save does not rewrite the rows | killed | "a rule removed and saved again starts unknown …" |
| **M7 `releaseGroup` keeps the group's rows** | **survived** | none (the move test never calls `releaseGroup`) |
| **M8 turning the dead-man's switch off keeps its row** | **survived** | none (every health test runs with `deadman: false`) |
| **M9 `load` keeps entries for rules the group lacks** | **survived** | none; observable only in `exportGroup`'s bundle, so close to equivalent |
| M10 `setHealth` does not cut the error | killed | "an error is kept to 500 characters …" |
| **M11 a dead-man interval change drops its rule's health** | **survived** | none (memory only, until the next tick) |
| M12 import does not write rows | killed | "a group moved to another shard …" |
| M13 health written only with alert transitions | killed | 11 tests |
| M14 save does not carry health | killed | 3 tests |
| M15 export omits health | killed | "a group moved to another shard …" |
| M16 delete keeps the group's rows | killed | "… a deleted group's rows go with it" |
| **M17 a new group (save) keeps the rows of a gone group of that name** | **survived** | none: delete and release already removed them; only a rollback-era delete or M7 leaves rows for it to inherit |
| M18 the no-data flag is not a change | killed | "another error message, or data going missing, is a change …" |
| M19 `load` does not lift a rule's time to the group cursor | killed | 2 tests |
| M20 every rule under chunk 0 | killed | "a group's rules are stored 200 to a row …" |

14 of 20 killed, 6 survived (M5, M7, M8, M9, M11, M17). M1–M6 ran one per lock acquisition, M7–M20
under one acquisition with `NOLOCK=1` (the script then does not re-take it); the scratch source was
checked identical to `7ac1da9` after the run. Fix: a test that shrinks a 450-rule group to 150 and
reads the rows (M5); `releaseGroup` then `healthRows` empty (M7); one test with `deadman: true` that
turns it off and back on across an eviction (M8, M11); a release followed by a save of a group of the
same name with the same rules, across an eviction (M17).

### H-6. Orphan rows

`configure` deletes the dead-man's switch's row when it is turned off (`ruler/src/ruler.ts:1310`), but no
test checks it (M8 survives), nor does any test check `releaseGroup`'s delete (M7). A rollback-era delete or release leaves rows for a group that no longer
exists, kept until a group of the same name is saved or imported. Harmless once H-1 is fixed (its
fix deletes them); otherwise a slow leak of one row per chunk.

---

## What held

- **Memory never ahead of storage in the tick.** `evalGroup` stages health in a local map; `commit`
  adopts it only after `transactionSync` returns (`ruler.ts:972`); a throwing transaction leaves memory as
  storage is (PR's crash test; mutant M4 killed). An abandoned tick (`!current()`) discards its staged
  health. An alarm replay for the same `ts` is skipped by the cursor guard. The deviation (times and
  durations newer in memory than in storage) is by design and documented.
- **Tenant isolation.** Every new statement names `tenant` (load, `putHealth`'s upsert and delete,
  `rewriteHealth`, delete, release, the new-group delete in save, configure); the primary key is
  `(tenant, grp, chunk)`. One object per `<tenant>/<shard>`; tenant comes from the object name.
- **Save, move, delete, release.** Save carries health for kept keys and rewrites all chunks in the save's
  transaction, deleting chunks past the end; a new group deletes rows of a gone one; import validates each
  bundle entry (`readHealthEntry`, key in the group) and rewrites in the import transaction, atomically with
  the group, alerts and state; delete and release delete in their transactions. Memory is set after each.
- **Row size.** 200 rules × (16-hex key + 500 UTF-16 units of error; worst case 500 control characters
  escaped as `\u00XX`, 3,000 bytes) ≈ 620 KB, under the 2 MB cap; parameters are bound, so the 100 KB
  statement limit does not apply. Errors are cut before staging, so memory equals storage.
- **No `blockConcurrencyWhile` across I/O.** The new code in `load` is local SQLite only.
- **Write cost in the steady state.** 0 rows for a tick without a change (PR test, mutant M13/M20 killed);
  the forced heartbeat after a distrusted load is one row once.
- **Schema 3 → 4, compat 1.** Additive table; the cursor's sixth number and `ruleHealth` are read past by
  N-1 (`[a,b,c,d,e] = c` destructures five). `formats.mjs` treats `store.rule-health` as unread by N-1
  (complete declaration), so the rollback check does not refuse. Subject to H-1/H-3 for what N shows.

## How it was checked

- Full suite on the worktree, `env -u CLOUDFLARE_API_TOKEN -u CLOUDFLARE_ACCOUNT_ID flock -w 3600 <lock>
  npx vitest run --maxWorkers=2 --fsModuleCachePath=<fresh scratch dir>`: **438 of 438 in 26 files pass**
  (measured here, 2026-12-09; workerd logs `SchemaTooNew` uncaught exceptions from the compat tests, which
  are expected noise).
- Reproductions: `scratchpad/rh-review/tree/ruler/test/review-health.test.ts` (F1 = H-1, F2 = H-2,
  F4 = H-4), all three fail on `7ac1da9` as shown above.
- Mutants: `scratchpad/rh-review/mutants.py`, logs `scratchpad/rh-review/mut-M*.log`.
- Not done: the `TEST_ANOMALY_STATE_WRITE=2` run; the whole suite against each mutant (5 files, 87 tests, per mutant).
- Type check: `npx tsc --noEmit` was run, on the scratch copy of `7ac1da9` (without the reviewer's test file): clean.

## Read afterwards: D95 and README part 16

D95 (5) and README part 16 say rows "read as `unknown` until the next tick, never as stale health"; H-1
and H-2 contradict that with failing tests. README "Known risks" already names the rollback window (H-3)
and varying error text (H-4), but understates both: the window lasts until the group's next evaluation,
not one heartbeat, and the varying text comes from the ruler's own messages, not only the engine's.
README's mutant table (194–213, "26 of 26 killed") does not include a chunk-past-the-end, a release,
a dead-man or a two-group roll-forward mutant; M5, M7, M8, M11 and M17 survive (H-5).

## Verdict

**Merge after fixes.** Fix H-1 (with the two-group test) before production: it is the safety guard the
change rests on. H-2 is closed by the same fix plus the positional check in `load`. H-3 and H-4 need
their text corrected (and H-4 preferably the counts removed from the messages). Add tests that kill M5,
M7, M8, M11 and M17.

## Note on the tree

Every result above is for commit `7ac1da9`, the branch HEAD when the review started. While it ran, the
worktree gained uncommitted edits to `ruler/src/health.ts`, `ruler/src/ruler.ts` and
`ruler/test/health.test.ts` that cite this review (H-1, H-2, H-4). They are not reviewed here. From the diff,
`load` deletes every row and flags the cursor when the flag is missing, drops rows of absent groups and
chunks past the end, takes an entry only from its own chunk, and `errorKey` masks digits. That diff also
removes the forced first heartbeat: a cursor is now flagged when it is loaded, not when the next tick
writes. Those edits need their own run and mutants before they merge.

## Dispositions (by the author, 2026-12-09)

Copied into the repository from the reviewer's report. Its reproductions F1, F2 and F4 are ported, with
credit, into `ruler/test/health.test.ts` ("review H-1 (the reviewer's F1)", "review H-2 (the reviewer's
F2, as written)", "review H-4 (the reviewer's F4, extended)"). All of `health.test.ts` was run against
`7ac1da9` in a scratch copy: F1 fails there with the stale `err` ("broken"), F4 with `[1, 1, 1, 1, 1]`
rows a tick, and the other tests written for H-2 and H-6 fail too. All pass on the fix.

| Finding | Disposition | Evidence |
|---|---|---|
| H-1 (major: the first heartbeat after a roll forward trusts rows of groups not yet re-evaluated) | **Fixed.** A load under a cursor without `ruleHealth: 1` deletes every `rule_health` row of the tenant (one statement, local SQLite, in the constructor; with no rows, as in storage from before versioning, it writes nothing). The first tick's heartbeat then sets the flag at once, as before. Every row there is at that point was written by this release since the load, and a group gets rows only once this release has evaluated, saved or imported it, so trust is per group. The reviewer's other option (rewrite every group's rows at the flag) is D95 (f). Flagging the cursor at the load too was tried and dropped: it changes a row of storage the pre-versioning release wrote, which `compat.test.ts` ("adopted as version 1 … without a row changing") refuses | F1 ported (fails on `7ac1da9`, passes); mutants 199 (load keeps the rows), 200 (= the reviewer's M3, heartbeat not forced) and 223 (= M1, heartbeat without the flag), all killed |
| H-2 (a chunk past a group's end survives and overrides the current chunk) | **Fixed.** `load` takes an entry only from the chunk its rule's current position puts it in, and deletes rows of a group that no longer exists and chunks past a group's end (one statement per such row, in one transaction; nothing when there are none). F2's own sequence is also closed by H-1's deletion | F2 as written; "review H-2: an entry is read only from the chunk its rule's position puts it in …" (a group reordered under rows a writer did not move); "review H-2, H-6: rows of a group that no longer exists, or past a group's last chunk, are deleted at load …"; mutants 215, 216 (= M9's check), 217, 218 (= M5) |
| H-3 (the rollback window) | **Text corrected; code unchanged.** A release before D95 that evaluates and is rolled forward before its own heartbeat leaves no durable trace, so the window cannot be detected. D95 (5), the `Cursor` comment and README part 16 and "Risks" now say: stale health is possible after a rollback and a roll forward within that release's heartbeat, until the group's next evaluation (up to its interval). "Never as stale health" is removed everywhere | `design/DECISIONS.md` D95; `ruler/README.md` Risks, "The rollback window of rule health" |
| H-4 (the ruler's own error messages change every tick) | **Fixed by comparing on a stable key.** `sameHealth` compares errors with every run of digits masked (`errorKey`, `ruler/src/health.ts`). The messages are kept: "exceeded limit of N with M alerts" is Prometheus' text, pinned by `prometheus.test.ts`. Memory shows the latest text; storage keeps the text of the last write, which a restart shows until the next tick. The contract comment says so (`22b516d`). README "Risks" no longer claims that messages are stable | F4 extended: 0 rows a tick for 5 ticks over the limit (was 1 a tick), the latest count in memory, the stored count after an eviction, the latest again after the next tick, and another error writing 1 row; mutant 214 |
| H-5 (surviving mutants M5, M7, M8, M9, M11, M17) | **Fixed: a test kills each.** M5 → mutant 218 (this release shrinking a 300-rule group to one chunk deletes chunk 1 in the save). M7 → 219 (the move test releases the group and reads the rows). M8 → 220 and M11 → 221 ("the switch's rule keeps its health when its interval changes, and loses its row when the switch is turned off", run with `deadman: true`). M9 → 216: its check is now the positional one, and the check before the review is the mutant. It is no longer near-equivalent, because the reorder test reads a stale `err` through it. M17 → 222 (a row put back for a deleted group, then that group saved again with no load in between; a load also deletes such a row, see H-6, so this is the save's own guard) | mutants 216, 218–222, all killed |
| H-6 (orphan rows) | **Fixed.** `load` deletes rows of groups that no longer exist (H-2). Release and turning off the dead-man's switch are tested (M7, M8). Another tenant's rows are untouched (tested) | "review H-2, H-6 …" (including a second load writing 0 rows); mutant 217 |

---

# Round 2

## Adversarial review, round 2: rule health (D95, PR #27, `c37820e`)

Same reviewer as round 1 (`design/reviews/d95-rule-health.md`). This round covers `22b516d` (the
contract comment) and `c37820e` (the fixes) against round 1's findings, plus a hunt over the new
design. I read the author's dispositions only after running the round-1 reproductions. All work was
done in a scratch copy (`git archive c37820e`, `node_modules` linked). The worktree was not
modified; `git status` was clean at `c37820e`.

**Summary.** H-1 (major) and H-2 are fixed: round 1's F1 and F2 now pass, and the PR's own tests
kill the round-1 mutants. H-4's write cost is fixed (F4 passes). Masking the digits brings a new
minor, R2-1: an error that changes only in a number that carries its meaning is not stored, so after
a restart the monitor shows the previous error (reproduced twice). The constructor delete held on
every point asked: transaction, tenant, steady-state writes, `blockConcurrencyWhile`, a crash before
the first heartbeat, and the rollback sequences. Two nits, R2-2 and R2-3. The H-3 window remains, as
accepted.

| # | Severity | Where (`c37820e`) | Shown by a failing test |
|---|---|---|---|
| R2-1 | minor | `ruler/src/health.ts:42-49` (`errorKey`, `sameHealth`) | yes (2) |
| R2-2 | nit | `ruler/src/ruler.ts:550`; tests | surviving mutant N2 |
| R2-3 | nit | `ruler/src/ruler.ts:473` | no (by reading) |

### Round-1 dispositions, checked

| Finding | Author's disposition | Check | Verdict |
|---|---|---|---|
| H-1 (major) | delete the tenant's rows at a load under an unflagged cursor | F1 (two groups, only the fast one due after the roll forward) **passes**; it failed on `7ac1da9` with the stale `err`. Mutant N1 (the round-1 behaviour: neither read nor delete) is killed by 2 PR tests | **Fixed** |
| H-2 | positional read; delete chunks past the end and rows of absent groups at load | F2 **passes**. M9 (read an entry from any chunk), N4 (left rows not deleted), N7 (chunks past the end kept) and N3 (the left-row delete without the tenant) are each killed by PR tests | **Fixed** |
| H-3 | text only | My probe "residual window" confirms it: a flagged cursor plus an unreported evaluation by the previous release still shows the old `err`. "Never as stale health" is gone from `DECISIONS.md`, `DESIGN.md`, `ruler/README.md` and `ruler/src` | **Accepted, and now stated truthfully** |
| H-4 | `errorKey` masks digit runs | F4 **passes** (0 rows a tick); N5 (identity) and N6 (ignores the text) are killed. See R2-1 for what it costs | **Fixed, with R2-1** |
| H-5 | a test for each survivor | M5, M7, M8, M9, M11 and M17 are all killed now, by the PR's own tests | **Fixed** |
| H-6 | load deletes orphan rows | N4 and N7 are killed | **Fixed** |

**Mutants.** 28 ran: round-1's M1–M20 (M2, M9, M18 and M19 re-targeted to the new code) and the new
N1–N8. Each ran one at a time over 102 tests: `health`, `compat`, `golden`, `anomaly`, `nodata` and
the reviewer's two probe files. Each had a fresh `--fsModuleCachePath`, and all ran under one hold of
the machine lock. The baseline passes 102 of 102. **27 were killed and 1 survived (N2).** Every
killed mutant is also killed by the PR's own tests, not only by the reviewer's. The source was
checked identical to `c37820e` afterwards.

### New design, hunted

**The constructor delete** (`ruler/src/ruler.ts:550`) held on every point.
- **Atomicity:** it is one statement, so it is atomic. It runs inside `load` with the rest of the
  constructor's synchronous SQLite, with no await.
- **Tenant:** it names the tenant (but see R2-2: no test checks that).
- **Steady state:** it runs only under an unflagged cursor. Probe "a load under an unflagged cursor
  with no rows writes 0 rows": the second such load wrote 0 rows. Under a flagged cursor a load
  wrote 0 rows, and so did two steady ticks after it (probe "a load under a flagged cursor writes 0
  rows; a steady tick writes 0 rows").
- **`blockConcurrencyWhile`:** the new code holds it across no I/O, only local SQLite and the
  `transactionSync` for left-behind rows.

**A crash between the delete and the first heartbeat** (probe, passes).
1. After the roll forward, the first tick commits a row.
2. The tick then crashes at `after-commit`, before its heartbeat. The cursor stays unflagged.
3. The next load deletes the row again, and the rule reads `unknown`. That is the safe direction:
   unknown, never stale.
4. The next tick sets the flag. After an eviction the rule reads `err` with the current error.

The only cost is health lost until the first successful heartbeat. A save or import made in that gap
is also deleted at a restart; its rules read `unknown` until their next tick.

**Rollback sequences.**
- N → N-1 (with its heartbeat) → N, with a load but no tick → N-1 (with its heartbeat) → N: never
  stale (probe, passes).
- N → N-1 evaluating with no heartbeat → N: stale, as H-3 states.
- N-1 → N with no rows: deletes nothing.
- A refused newer schema returns before `load`, so the delete can never touch a newer release's
  rows through that path (but see R2-3).

**The steady state still writes 0 rows.** This was measured above and by the PR's tests: "a change
of health writes one row …; a tick without one writes none", the 450-rule test, and F4.

#### R2-1 (minor). Masked digits hide errors whose number is the meaning

**Where.** `errorKey` (`ruler/src/health.ts:42`) replaces every run of digits with `#`. `sameHealth`
(`:47-49`) compares the masked forms. So a change only in digits is not written. Memory shows the
new text; storage keeps the old.

**Reproduction** (scratch `ruler/test/review2-mask.test.ts.off`, renamed to `.ts` for the run). Both
tests fail.

When the query service answers without a JSON error body, `engine.ts:111-112` builds the error text
from the HTTP status. When the status goes from 429 to 400, 0 rows are written:

```
live:           HTTP 400: the query service answered 400
after restart:  HTTP 429: the query service answered 429
```

When an engine error names a series and the series changes:

```
live:           execution: series {instance="10.0.0.2:9100"} has too many samples
after restart:  execution: series {instance="10.0.0.1:9100"} has too many samples
```

**Impact.** Display only, until the group's next evaluation, which can be up to the group's
interval. The contract comment (`22b516d`) does say "may carry the numbers of an earlier
evaluation". But in the cases above the number is the whole message:
- 429 is a retryable overload; 400 is a broken query the user must fix.
- The host named is the one at fault.

Other cases where the digits carry the meaning: remote-write status codes, `sink: … answered 413`
against `503`, and label values. Masked equality is transitive, so memory and storage never drift
beyond one masked class. Health and the no-data flag are still exact.

**Fix (one of):**
- Write a change confined to digits, but at most once per `heartbeatMs` per chunk. Keep the time of
  the last health write in memory; it may reset at a restart. This bounds the cost at about 288
  rows a day per chunk for a 5-minute heartbeat, against 1,440 for a 1-minute group unmasked, and
  bounds the staleness at one heartbeat.
- Narrow the mask to the volatile counts the ruler itself writes: the `exceeded limit … with N`
  and `state_limit_exceeded` message shapes. Engine and sink text is then left exact. This costs
  writes only when the engine's text actually varies, the risk round 1 accepted.

Add the 429 → 400 test. The contract comment and README should say which numbers are masked.

#### R2-2 (nit). No test checks that the constructor delete names the tenant

Mutant N2 turns `DELETE FROM rule_health WHERE tenant = ?` into `… WHERE tenant = ? OR 1`, which
deletes every tenant's rows. It survives all 102 tests.

The code is correct, and one object holds one tenant in production, so this is a test gap only.
AGENTS.md asks for a tenant in every `WHERE`, and the PR's own load-delete tests seed another
tenant's row only for the flagged path. N3, the same mutant on that path, is killed.

**Fix.** Seed a row of another tenant before the unflagged load in "review H-1 …", and assert the
row survives.

#### R2-3 (nit). The flag is compared by equality

`cursor.ruleHealth === 1` (`ruler/src/ruler.ts:473`) treats any other value as "a release before
rule_health". Suppose a later release ever writes `ruleHealth: 2`, for example with a new
`store.rule-health` version. A rollback to this release would then delete all of that release's
rows at load.

This is safe, since it shows `unknown` and not stale health. But it is a needless loss, and an
implicit freeze on the flag.

**Fix.** Either test `typeof c.ruleHealth === 'number' && c.ruleHealth >= 1`, or document in the
`Cursor` comment that the flag is 1 forever and a new meaning takes a new key.

Not a finding, but note that `cursor === null` is still trusted. It is reachable only if this
release wrote rows and crashed before its first-ever heartbeat, and then a rollback's first tick
also crashed before its own heartbeat. That is too narrow to act on.

### How it was checked

- **Full suite at `c37820e` plus the reviewer's probes**, with `env -u CLOUDFLARE_API_TOKEN -u
  CLOUDFLARE_ACCOUNT_ID flock -w 3600 <lock> npx vitest run --maxWorkers=2
  --fsModuleCachePath=<fresh>`: 455 tests in 28 files, 453 passed. The 2 failures are R2-1's
  probes, which fail on purpose. The PR's own tests are 445 in 26 files, all passing, which matches
  README. Measured here, 2026-12-09.
- **Type check:** `npx tsc --noEmit` on the scratch copy, including the probe files: clean.
- **Mutants:** `scratchpad/rh-review2/mutants.py` run by `run.sh`; logs are `mut-*.log`.
- **Probes:**
  - `scratchpad/rh-review/tree/ruler/test/review-health.test.ts` (F1, F2, F4);
  - `scratchpad/rh-review2/tree/ruler/test/review2-health.test.ts` (load writes, the crash, the
    rollback sequences, the window);
  - `scratchpad/rh-review2/tree/ruler/test/review2-mask.test.ts.off` (R2-1).
- **Not done:** the `TEST_ANOMALY_STATE_WRITE=2` run, and the full suite for each mutant.

### Verdict

**Merge after fixes.** No blocker or major remains: H-1 and H-2 are fixed and tested, and the
safety property now holds outside H-3's accepted, documented window. R2-1 should be fixed before
merging, either by rate-limiting digit-only changes or by narrowing the mask to the ruler's own
counts, with the 429 → 400 test. If the owner prefers, it can instead be accepted with the contract
text naming status codes and label values as maskable. R2-2 and R2-3 are optional, each a test or a
comment.

### Round 2 dispositions (by the author, 2026-12-10)

The reviewer's two R2-1 probes (`review2-mask.test.ts.off`) are ported, with credit, into
`ruler/test/health.test.ts` as "review round 2, R2-1: …". With every new test there, `health.test.ts`
was run against `c37820e` in a scratch copy: 4 of 27 fail there (the two probes, the `errorKey`
test and the R2-3 test), and all pass on the fix. F4 still writes 0 rows a tick.

| Finding | Disposition | Evidence |
|---|---|---|
| R2-1 (masked digits hide errors whose number is the meaning) | **Fixed by narrowing the mask** (the reviewer's second option). `errorKey` masks only the counts that the ruler's own messages carry: the alerts or series in "exceeded limit of N with M alerts/series"; the bytes and series in `state_limit_exceeded: …`; the series returned in `series_cap_exceeded: …`. Every other error, the engine's and the sinks' included, is compared exactly. The rate-limited alternative is D95 (g). Contract comment corrected in its own commit (`9e16e10`), and README Risks and D95 say which numbers are masked | the two probes (429 → 400 writes 1 row and shows 400 after a restart; 10.0.0.1 → 10.0.0.2); "errorKey masks only the counts of the ruler's own messages …"; F4 at 0 rows a tick; mutants 224 (every number masked) and 225 (the detector and series-cap counts not masked) |
| R2-2 (no test that the roll-forward delete names the tenant) | **Fixed.** The F1 test seeds another tenant's row before the unflagged load and checks that it survives | mutant 226 (= N2, `OR 1`) killed |
| R2-3 (the flag compared by equality) | **Fixed by accepting any number from 1 up** (`typeof … === 'number' && >= 1`). A later release may raise the flag without this one deleting its rows after a rollback; rows of a format it does not know read as nothing. Recorded in D95 (5) and the `Cursor` comment | "review round 2, R2-3: a flag a later release raised (ruleHealth 2) is a flag …"; mutant 227 |

The whole suite passes, 449 of 449 in 26 files (2 workers, fresh module cache, under the machine lock), and
`npx tsc --noEmit` is clean. Mutants 2, 3, 10, 11, 14, 103 and 194–227 were run: 40 of 40 killed, with the shared tree unchanged.
