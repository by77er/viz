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
