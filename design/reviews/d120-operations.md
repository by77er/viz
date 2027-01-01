# Deploying and operating viz, D120 (749f3cbf against 05659f62)

31 December 2026, an independent reviewer, on copies. Every number was measured here; nothing ran on Cloudflare.

**Verdict: approve with changes.** No blocker. Three majors: OPS-1 and OPS-3 before the merge, OPS-2 before `SMOKE_KEY` is set (without a key it cannot happen,
so it does not endanger the first deploy). Nothing found that lets the checks reach another tenant or show a key.

## Findings

**OPS-1 (major). One failed read after the last promotion leaves the new release serving, unchecked and not put back, and the summary says that nothing went out.**
- *Run:* the real `release.mjs deploy` of a good release's successor on the played account, with the n-th API call answered by an error, for every n. For the last 11 of
  60 calls (five Workers) the end is: exit 1, all Workers on the new release, no `failed.json`, no `release.json` of this run, no rollback, no smoke test. `deploy.sh`
  then prints its default, "release: FAILED before anything was uploaded, or while it was (see above)" (the line run with the file missing).
- *Should:* D120, "a deploy that fails goes back to the last release that passed"; `failed.json` says what serves.
- *Cause:* `deploy/release.mjs`, `const after = await liveState(manifest.order, stage)` stands after the `try` of phase 2. `lib/cf.mjs` tries a 429 or 5xx five times in
  about 7.5 s, so it takes an outage longer than that. The hole was on `main` too; the false sentence is new.
- *Fix:* the versions are known (`uploaded`): write the record from them when the read fails, warn, and go on to the smoke test. Or take the read into the `try`. And make
  `deploy.sh`'s default say that it is not known what serves.

> *Disposition:* **Repaired** (`release.mjs`, `deploy.sh`). When that read fails, the record is written from the versions this run promoted, with their migration, the log warns, and the smoke test and its rollback go on. The same read after a rollback had the same hole and has the same repair. `deploy.sh`'s default now says that what each Worker serves is not known, and names `release.mjs status`.

**OPS-2 (major, before `SMOKE_KEY` is set). With a key, trouble that is not the release's rolls a healthy release back, and so does the repair of a viz in trouble.**
- *A key that does not work.* Run against the whole viz of this branch in local workerd with an unknown key: all seven checks fail after 144 s with 401. `deploy.sh` then puts the old
  release back. A revoked, expired or mistyped key does that to every deploy, after production has served the new release for minutes.
- *A repair.* The checks are absolute. If the flush was stuck and buffers are full, the release that repairs it has to drain the backlog within 60 to 90 s, or the broken
  release is put back. `RUNNING.md` itself has 9 to 50 s until writes were taken again on a small stage. Read from the code, not run. The workflow has no way past it
  (`--skip-smoke` is for a shell); taking the secret away is the only one, and `RUNNING.md` does not say so.
- *Fix:* ask with the key before the upload. If `whoami` answers 401 or lacks `write` or `read`, refuse there (nothing has changed yet) or go on as without a key, with the warning. For the
  second: a workflow input that reports the data checks without rolling back, named in `RUNNING.md` under the stuck queue; or run the checks before the deploy
  too, and do not roll back for one that already failed then.

> *Disposition:* **Repaired** (`smoke.mjs before`, `lib/checks.mjs` `askKey`, `deploy.sh`, the workflow's input `no_automatic_rollback`). The key is tried before the upload; one that is refused or lacks `write` or `read` is treated as none, with the warning. The checks of the data run before the deploy too, and one that had failed then does not put the release that served back when nothing else fails (over the broken half of a stopped deploy the last good release is still put back): the release stays, the deploy ends with exit 1 and says so, and the release is not recorded as good. The input leaves the release in place whatever the smoke test finds. `RUNNING.md` names both under the stuck queue. What that gives up is in D120. Tried in tests only, not with a real backlog.

**OPS-3 (major). After a rollback of some Workers the record says that the mix passed its smoke test.**
- *Run:* `a` passes; `b` is deployed and fails; `rollback --only viz-gateway` (the remedy `smoke.mjs` itself prints). The record then holds four Workers of `b` and the gateway of
  `a`, with `passed` set to `a`'s time, and replaces the record of `a`. The next deploy says "it goes back to release b (it passed its smoke test at <a's time>, and a
  rollback put it back …)". `b` never passed.
- *Cause:* `keepRestored` in `release.mjs` passes `passed: passedAt(target)` whatever was left out. No test holds the word: with `passed: null` all of `good.test.mjs` passes.
- *Fix:* `passed` only when every Worker that exists was restored; and name the mix, not one release.

> *Disposition:* **Repaired** (`release.mjs`). The record says that the set passed only when every Worker there is serves the version that passed, and names a mix by each Worker's release.

**OPS-4 (minor). The rollback stops at the first error.** *Run:* the k-th of the rollback's five wrangler calls fails: k-1 Workers are back, the rest stay on the failed release, for each k.
`restore` tries nothing again, and wrangler 4.164.0 does not retry `createDeployment` (read). As on `main`, and the next deploy recognises the mix; but it is the one step where nobody
is left to act. *Fix:* try each step again a few times; putting the same version at 100% twice is harmless.

> *Disposition:* **Repaired** (`release.mjs` `restore`). Each step is tried four times. When a promotion fails and its Workers cannot all be put back, `failed.json` now says that too.

**OPS-5 (minor). Where neither candidate may be put back, a failed promotion leaves a mix that `main` would have undone.** *Run:* a whole release `b` serves without a record, a kept, never
promoted version is forward-only, and the next deploy stops at its second Worker: c, c, b, b, b, "nothing was put back". `main` put the promoted Workers back to what served
seconds before. *Cause:* `settlePrevious` takes `candidates[0]`, so `from` is `last-good` and `putBackGood` gives up. *Fix:* where what serves is a whole release, fall back to `serving`.

> *Disposition:* **Repaired** (`release.mjs` `settlePrevious`). Where what serves is one whole release, the promoted Workers go back to it.

**OPS-6 (minor). A killed deploy with acknowledgements is refused when it is run again.** The trailers are read from `<release of viz-ingest>..<commit>`. Once viz-ingest is promoted that range
is empty for the same commit (`git log A..A`: 0 commits), so a `Drops:` or `Migration:` of a later Worker is missing and the run ends with exit 3 over the mix. The input
`acknowledge_migrations` gets out of it. True of migrations before; new for `Drops:`. "A deploy was killed" in `RUNNING.md` says only to run it again. *Fix:* say it there, or read the range from
the last good release.

> *Disposition:* **Repaired** (the workflow's step "Acknowledgements"). The trailers are read since each release that some Worker serves, so since the oldest of a mix. The recorded good release was not used: after a rollback it can be far from what serves. `RUNNING.md` says it, with the way for a shell and the input.

**OPS-7 (minor). A record that could not be written costs two releases, quietly.** *Run:* `a` recorded, `b` passes and its record is refused, `c` fails: `a` comes back, not `b`. Said in the summary
only; every other such case has an annotation. *Fix:* `::warning`, with the command that records it again.

> *Disposition:* **Repaired.** An annotation, with the command, and the workflow's artifact now holds the `smoke.json` that the command reads. Whether the record can be written later from another machine was not tried on Cloudflare.

**OPS-8 (minor, a suspicion about Cloudflare). A damaged version id in the record stops every deploy.** D120 and the README: a record that cannot be read never fails a deploy. *Run* with 400 as the
answer for an id that is none: the deploy ends before the upload, each time, until the object is deleted by hand. The played account answers 404 there; which one Cloudflare answers I
do not know. *Fix:* `readGood` checks that each id is a UUID.

> *Disposition:* **Repaired** (`lib/good.mjs`). A record with an id that is no UUID is not used, and the plan says so.

**OPS-9 (minor). A stage that is being destroyed can stop a production deploy.** `attachedNow` asks for the consumers of every queue whose name starts with `viz-`, stages' too; one deleted between the
list and the question is a 404, which is thrown. Nothing is changed then, and a second run passes. Read, not run. *Fix:* a 404 is no consumer.

> *Disposition:* **Repaired** (`lib/losses.mjs`). A 404 is no consumer; any other refusal still ends the plan.

**OPS-10 (minor). Sentences that are not true of the code.**
- `deploy/README.md`, the flow of the workflow: "with a key it makes for itself, whether data is kept". It makes none; that is the alternative D120 did not take.
- The same file, "What the smoke test checks": "everything below runs side by side". The data checks do; the hosts, the app and the docs come one after another.
- `RUNNING.md`, "What to look at": `node deploy/smoke.mjs` in a fresh checkout ends with "manifest.json not found: run deploy/configure.mjs first" (run). Give the `configure.mjs` line there too.
- D120: where the known release may not be restored, "it says NO AUTOMATIC ROLLBACK". The code first tries what serves, if that is one whole release (the README's table has it right).
- README: the key's tenant is never printed. A `whoami` that answers without scopes is printed with its body, tenant included.

> *Disposition:* **Repaired**, all five. For the last the code changed, not the sentence: `whoami`'s answer is no longer quoted when it lacks something.

## What held

- **The whole viz of this branch, seven Workers in local workerd, with the new checks as they are.** Metrics, logs, traces, control and agents passed in 0.1 to 1.0 s, storage in 2.6 to 3.3 s from one file in
  the bucket, rules with `monitors:write` in 10.4 s, and by the watchdog in 30.1 s of its 90. Four runs of four. So the played viz agrees with the real one where it matters, and 4.5 MB does fill a shard.
  `/healthz` named all six Workers with this release. Entry files that export only classes and the handler were needed locally; the sources were not changed.
- **Every wrangler call of a deploy failing, once before and once after it took effect**, over a good release, over a mix, and without a record: 90 runs, always one whole release, or before the first promotion
  what had served. `failed.json` was true in each.
- **Every API call failing, before and during phase 2** (105 places, two scenes): nothing changed, or everything put back. After phase 2: OPS-1.
- **The first production deploy after the merge.** No binding, cron or consumer left the Workers' configurations between fb77292 and `main`, and this branch adds one, so nothing should be refused. The old
  gateway takes the new answers by their status. The smoke test waits up to 180 s for the new gateway and every Worker. Without a record it goes back to what serves, as on `main`.
- A request sent twice: the body is the same bytes, and the shard recognises it for 15 minutes, so a retry does not make the counts wrong.
- Keys: in no argument, and redacted in every answer that is printed. Chrome gets an environment without them. The checks delete only groups named as their own.
- The real app, built here and opened in Chrome: "No API key in this tab".
- `RUNNING.md`: the quoted messages are in the sources, and the `wrangler` commands and options exist (help only).
- API calls of a deploy with 50 kept versions a Worker: 158, against 138 on `main`; of a rollback 93 against 145.

## Mutants

Twenty of my own; the unmutated tests passed first in the same copy. Seventeen killed. Survivors:

| Mutant | What it means |
|---|---|
| `keepRestored` keeps a Worker with two versions | the good record is replaced by one that `readGood` refuses |
| `storage` accepts more lines than were written | duplicates in files pass; the README promises "all of them" |
| `passed` of a rollback is null | nothing holds what a rollback says of the smoke test (OPS-3) |

> *Disposition:* each has a test now, and is in `deploy/scripts/mutants-release.mjs` ("OPS-3") or `mutants-smoke.mjs` ("storage: rows that are in a file twice"), with one for every repair above.

Killed: a record of another deployment; one matching Worker is enough; `passed` after another release's smoke test; a new Worker kept in the record; an R2 refusal taken for no record; `deploy.sh` restoring
`release.json`; recording after `--skip-smoke`; a binding that points elsewhere; queues of the whole account; samples nobody wrote; TraceQL finding others; an evaluation from before; the check's rule left
behind; a Worker that does not say its release; a broken check that passes; empty key files after a second signal; 10007 of a Worker that existed.

## What only a real stage can answer

- Whether the deploy's token may read and write the object, and what an unusable version id is answered with (OPS-8).
- Whether a second `wrangler deploy` after 10007 meets a refusal of the Worker's migration, which Cloudflare may have applied already. The played wrangler takes it. Any code but 10007 ends the deploy with "Fix forward".
- How long after the last promotion one gateway sees the new release in all six Workers (180 s are allowed), and how often `storage` and `rules` need more than 90 s while Durable Objects take on new code.
- The shapes the played account assumes: bindings in the version API (rate limits above all), and the field that names a queue's consumer.

> *Answered* on a stage on 31 December (`spikes/s32-operations/README.md`), but for the second. The token wrote the record and read it at the next deploy. The run saw a version id that is none, or that does not exist,
> answered 404 with code 100146; the output was not kept. One gateway saw the new release in all six Workers at the first to the third question, three seconds apart. `storage` took 5 to 8 s and `rules` less than a minute, right after a deploy too. A
> release planned over itself loses nothing, with rate limits among its bindings, and a queue's consumer was seen named by the field `script`; that output was not kept either. **Still open:** Cloudflare did not answer 10007, so the second deploy after it is known from a played wrangler only.

## Not checked

The end-to-end suites; `e2e/ops`; WebKit; the components' own suites and the author's mutants; bootstrap's turns beyond reading and one mutant; production with a domain in an empty account; two
`deploy.sh` at once in two shells (the README names it as not guarded).
