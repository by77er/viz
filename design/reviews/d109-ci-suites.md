# Review of the CI branch (D109): browser suites in CI, "End to end", bootstrap, smoke, mutation harnesses

Reviewer: rev-ci, who did not write it. Branch `claude/cloudflare-observability-platform-ibaqya-ci` against `origin/main`. Reviewed whole at
`d587441b` and `9893267c`; everything after that, up to `09604d5b` (the merge of `main` with the end-to-end suites), read as a diff. The line numbers in
CI-1 to CI-14 are those of `9893267c`, where each finding stood.

## Verdict at `09604d5b`: approve

No blocker, no open major. CI-1 to CI-14, CI-16 and CI-17 are repaired (CI-14 since #75); CI-15 is a named limit of the app; neither need hold up the
merge. The checks on `09604d5b` had not ended when I did (04:52 UTC: "Browsers" 25 of 29 green and 4 running, CI partly waiting for runners, no failure): merge when they are green. Before the merge of `main`, all 29 jobs of
"Browsers" were green at `008fb651` and all of CI at `84e78a26`.

| | Severity | State at `09604d5b` | How I know |
|---|---|---|---|
| CI-1 | major | repaired: `cdb64fb3`, `008fb651` | my probe in the three engines (24 exchanges each, the position kept every time); mutants H1, H3, H4; 29 of 29 jobs |
| CI-2 | major | repaired: `08317efd`, `fcc8e73e` | read: S25 has results and the source of the 34 s; the costs say "modelled" |
| CI-3 | major | repaired: `97ca2663`, `09604d5b` | run: a checkout without suites is refused before anything is called; the suites are in the tree now |
| CI-4 | major | repaired: `80b3a0ba`, `a180ca56` | mutants A1 (too few checks), A3b and D18 (FAIL with exit 0) |
| CI-5 | minor | repaired: `97ca2663` | read; mutant D15 |
| CI-6 | minor | repaired: `08317efd` | read; mutant D17 |
| CI-7 | minor | repaired: `08317efd` | read |
| CI-8 | minor | repaired: `97ca2663` | read, with its test; the four Ctrl-C on Cloudflare are the author's measurement |
| CI-9 | minor | repaired: `80b3a0ba` | read, with its test |
| CI-10 | minor | repaired: `80b3a0ba` | read, with its test |
| CI-11 | minor | repaired: `80b3a0ba`, `0572002d`, `04cd9d54` | the seven mutants that had survived, and A5, are killed |
| CI-12 | minor | done | the design review below: **approve** |
| CI-13 | minor | repaired: `97ca2663` (`deployment: false`) | read, against GitHub's documentation only: the workflow has not run yet |
| CI-14 | minor | repaired in #75: 1,000 objects with each call | measured on Cloudflare, see below |
| CI-15 | minor | open; named in `app/README.md` | measured |
| CI-16, CI-17 | nit | repaired | see below |

## Design review of the two small changes: approve

**What was judged.** `app/src/dashboards/PanelView.tsx`: a figure waits with its words at their length, and the place of "Text form" is kept beside a
failure too. `design-system/src/components.css`: the cells of a folded row no longer keep the layer of a sticky cell. Neither has changed since the images were
taken. `HeldBody` (Explore) changes no picture.

**Images** (`compare/`, 16 files, each "before (main)" beside "after", same data, state and viewport; a mouse at 1440 px, a finger at 400 px):
`figures-waiting`, `figures-answered`, `failed`, `table-row-actions`, each `-1440-light`, `-1440-dark`, `-400-light`, `-400-dark`.

| Measured on GitHub's runners, on the mock API | Before | After |
|---|---|---|
| A figure's panel changes its height when the answer comes (100 figures: two dashboards, 3 h and 24 h, ten widths from 320 to 1440 px) | 100 of 100: 50 by 19 px, 42 by 1 px, 8 by 32 px; the four under each other at 400 px over 24 h: 76 px | 0 of 100 |
| "Actions…" in a folded row, with a finger, at 320, 400 and 768 px | 5 of 5 lie under the row's link: a tap opens the link | none covered; 15 areas, none under 44 px |
| The same table at 1440 px | 22 areas, none covered | the same picture |
| A chart's panel, waiting and then failed (1440 px; 400 px) | 391.5 then 359.5 px; 544.5 then 492.5 px | the same height |

Against the rubric: *Touch* had a blocker (two controls on one spot) and has none; *Narrow and zoom* (layout shift) is better in every state measured; *States*:
waiting, answered and failed are right in both themes; *Tokens*: no literal value (`check.mjs`, 890 of 890 on GitHub). An answered figure is the same picture before and
after, so colour, type and words are untouched. No finding above a nit:

- **Nit 1** (`failed-400-*`, `failed-1440-*`; Detail). An empty line of 32 px, 52 px with a finger, stands between "Run this panel again" and "Open in Explore".
  A little loose, for a sound reason: a chart's panel stays as tall failed as it was waiting. It may stay.
- **Nit 2** (no image; Narrow and zoom). A figure past its threshold still grows by 18 px at 390 to 480 px wide, because the shorter "Within its thresholds" is what
  is kept free. About 0.02 of layout shift; the limit is 0.05.
- **Nit 3** (`app/README.md:3207`; by reading). "With a finger, 'Actions…' in a row that a narrow screen has folded opens its menu again" stands under "What a
  person notices". No table of the app has a row link and another control in one row (keys have no link, monitors and dashboards no other control), so nobody met
  this in viz; it was wrong in the design system's own Table. The next sentence there, that a panel whose query fails stays as tall as it waited, is true of
  charts. A figure still goes from 342 to 323 px at 1440 px (before: 323 to 291) and from 350 to 367 at 400 px, a table from 463 to 279 (before: to 247). Say so.

*Missing images*: the folded row at 320 and 768 px and a figure past its threshold (both measured, not pictured); Firefox and WebKit; a real finger.

## Open findings

**CI-15 (minor, older than this branch). In WebKit a dashboard scrolled to its end while it loads jumps up when the answers come.**
*Reproduce:* Playwright 1.63.0's WebKit, the mock API, answers held back, scroll to the end, let them go. `pod_capacity`: 879 to 582 px at 1440 px wide, 1790 to 1360 at
400; at 400 px `service_red` goes up by 221 and `services_overview` by 196. Twice each, with the same numbers, and much the same on `main` (297, 461, 220, 192). The panel one was reading is
then outside the window. In Chromium and Firefox the page never goes up. *Cause:* CI-1's: `PanelView.tsx` exchanges a panel's body without `HeldBody`. *Fix:* use it there
too, or name this in `app/README.md`, "In Firefox and WebKit". WebKit on Linux is not Safari.
**Named there (D120)**, not changed: `HeldBody` adds two layouts to every panel's answer, which nobody has measured on a dashboard of twenty.

**CI-16 (nit). `up` deploys a stage before it refuses a directory that still holds keys.** `e2e/README.md` promises the refusal. Run with stand-ins for everything that calls
Cloudflare and an `owner.key` in `--state`: the name is looked up, the stage is deployed, and only then `bootstrap.mjs` says "exists … Nothing was done", exit 1. The stage stays
until `down`, and the next `up` finds its name taken. `all` has a directory of its own and is not affected. *Fix:* let `up` look for the two key files before it deploys.
**Repaired (D120):** it looks before it asks Cloudflare anything (`deploy/test/e2e-stage.test.mjs`).

**CI-17 (nit). No check holds that `HeldBody` gives the height back.** Mutant H2 leaves it for good (a short table above a tall blank) and all 156 checks of `app` pass. The
code is right: my probe found no `min-height` left in any engine. *Fix:* one check after a change of form.
**Repaired (D120):** `app/e2e/app.cjs` looks for a height that stayed after each change of form or unit; H2 fails it.

### Not of this branch, seen in its checks

- **`engine/logql/tests/props.rs:135`, `split_range_concatenates`, is red in one CI run of eighty**, on `main`'s code: run 51505867552 here, run 48416118028 on 2026-12-09. Measured
  on a runner: 40 failures in 202,000 random cases, so 1.3% of runs at its 64 cases. The whole query fails with a pipeline error where both of its halves succeed (`:179`). Cause by
  reading, not proven: when the step is longer than the 30 s window, a line between the halves lies in no window, but the whole query reads it and fails on it; then a user's query can
  fail over a line outside its answer. Two seeds: `cc 799342244e3d192f423e45c8771d88eb0c77aa15a762849fb209d592f7e74f28`,
  `cc 73237dfb1aafb564adfd9d18988f8c3147cdec24efeb426db63ca50a8d66553d`. For the owner of `engine/logql`.
- **`stack/test/triggers.test.ts`, "a seal leads to a flush…"**, failed here and on another branch within the same minute, because files are merged by the hour of their newest sample.
  Repaired in `84e78a26`. Modelled with the real planner: the old test fails in 0.3% of runs over all minutes of the hour, the repaired one in 0 of 400,000. One of my 120 real runs of the old
  test failed at a minute for which the model has no failure, so a second, rare cause is not excluded. I ended the run that would have repeated the repaired test.

## The findings as they stood at `9893267c`

### Major

**CI-1. The weekly "Browsers" run is red from its first Monday, for reasons nobody wrote down.**
*Reproduce:* run 51495106986 on `d587441b`: 8 of its 27 suites failed. Three causes were repaired in `b82b948d` and `da867e5b`. What the
later commits do not touch still fails.
- **Firefox**, `app`, `dashboards` and `keys`: eight checks, all "44 px area". The controls named ("Zoom in", "Copy text", "Actions…", "Show 4
  more …") measure 43.5 px where the suite asks for 43.75 (`app/e2e/lib.cjs:317`): how Firefox answers `elementFromPoint` at a fraction of a pixel, not
  something a finger notices.
- **WebKit**, `app`, again at `9893267c`: "phone layout: a change of form or of unit leaves the page where it was scrolled to" (484 px becomes 212)
  and "a wheel turned meanwhile is not undone" (wheeled to 250, left at 120). **These two are the app's, and people may see them.** Frame by
  frame (run of batch 8): at that moment nothing in the app calls `scrollTo`; the position changes in the very frame in which the table replaces the chart, or the
  chart its reserved place, although the page before and after is long enough for it; it also happens in a narrow window with a mouse
  (416 becomes 124). The cause, which the repair bears out: the page is laid out while the old form is gone and the new one not yet there, and WebKit
  cuts the position to that shorter page. WebKit on Linux is not Safari, so whether an iPhone does it is not known.

*Should:* `deploy/README.md` ("In a browser") and `browsers.yml` say that a failure there "is a finding to look at". A run that is always
red shows nothing new when something breaks, and "Not implemented" does not name one of these.
*Fix:* give the measurement in Firefox the quarter pixel it needs; in WebKit keep the body's height while its content is exchanged (or put the
position back after it), or skip the two there with this reason and list them under "Not implemented". Then see the workflow green once.

**CI-2. "Measured" is written where nothing was measured.**
*Reproduce:* `spikes/s25-ci-stage/README.md` says "planned. Nothing is deployed yet". Three places cite it as a measurement:
`.github/workflows/e2e.yml:13` ("has the measured parts"), `deploy/e2e.sh:21` ("(measured)"), `deploy/README.md:1810` ("What a run costs
is measured in"). The bootstrap's bound of 90 s rests on "the longest such lag measured is about 34 s" (`deploy/bootstrap.mjs:51`,
`deploy/README.md:1439`), and no file says where, when or by whom that was measured.
*Should:* AGENTS.md, "Say what kind of number it is".
*Fix:* put the stage's results into S25 before merging, with the source of the 34 s; or write "modelled, not yet run on Cloudflare" in the
three places.

**CI-3. "End to end" cannot run from this branch or from `main`: `e2e/` is in neither.**
*Reproduce:* `git ls-tree <branch> --name-only | grep '^e2e$'` prints nothing. The workflow would build, deploy a stage, make two tenants
and then fail at `node e2e/run.mjs` (`deploy/e2e.sh`, `suites`). `deploy/README.md:1788` and D109 describe the suites as present; only S25
mentions that they come from another branch.
*Should:* a documented workflow works once it is on `main`, and does not spend money to find out that it has nothing to run.
*Fix:* merge the branch with `e2e/` first or together with this one; and let `up` refuse (before it deploys anything) when `e2e/run.mjs` is
missing.

**CI-4. A suite that checked nothing passes, and so does one that printed FAIL.**
*Reproduce:* `run()` of `deploy/ci/browsers.mjs` with a command that only exits 0, or with
`node -e "console.log('FAIL  something')"`, answers 0 and prints "passed"; `test/browsers.test.mjs` even expects it of `true`. The runner has
counted the PASS and FAIL lines (`:164`) and does not use them (`:171`). No suite does this today: I killed the browser at 30 moments in five
suites and each failed. But an early `process.exit(0)` or `return`, or a `VIZ_ONLY` that names no section, is green in CI.
*Should:* AGENTS.md: "never treat a missing result as a pass"; D109: "CI passed" fails "unless each that had something to do ran and
passed". `deploy/e2e.sh` has this guard for the end-to-end suites.
*Fix:* a command that runs a suite passes only with exit 0, no FAIL line and at least as many checks as the job's entry names (a number
in `JOBS`, raised when checks are added).

### Minor

**CI-5. `destroy` can delete a stage this run never claimed.** Somebody's stage `e2e` is there and the check before the deploy cannot be made:
`up` exits 1 without `not_ours` (run with a `resources.mjs leftovers` that fails), and the job's own condition (`e2e.yml:174`), evaluated with
that, is true. The same when `npm ci`, the download of the build or the step before fails, and when the run is cancelled before that
check. The header (`:9-10`) promises that such a stage "is neither used nor deleted"; the comment at `:173` says the opposite. *Fix:* check the
name in a small job of its own that `suites` and `destroy` both need, so that a run which could not check deploys and deletes nothing; or
say in the header and in `deploy/README.md` what happens.

**CI-6. The bootstrap can leave its secret set and not say so.** When `wrangler secret put` fails after it took effect, or handing a key over
throws, and the deletion is refused too, the last line is only "wrangler secret put exited 1" (run with `bootstrap()` and replaced
dependencies: two of two cases). `deploy/bootstrap.mjs:273` rethrows the first error and the second, which `:278` had put into `problems`, is
lost. The header (step 5) and `deploy/README.md:1464` promise the opposite. The secret is refused after ten minutes. *Fix:* join `problems` to the
error that is thrown.

**CI-7. Two bootstraps at the same time: safe, but the advice is wrong.** In 1,500 simulated pairs (virtual time, locations up to 34 s behind) no
key was lost and none went to the wrong tenant. But the run that ends first deletes the other's secret, and the other then says "Check that
<address> leads to <gateway>" (`:301`; 38 of 500 pairs for one tenant, 14 of 500 for two); and a run that succeeded can end with exit 1 and "the
secret VIZ_BOOTSTRAP is still set …: delete it" about the other run's secret (17 to 20 of 500), which, if followed, breaks that run. *Fix:*
name a second bootstrap as a cause for lasting 404s too, and in the warning.

**CI-8. A second Ctrl-C does cut off `e2e.sh`'s deletion.** `deploy/e2e.sh:125` says that nothing stops it. The shell ignores the signal, but Node
puts an ignored SIGINT back to its default, so `resources.mjs destroy` ends; the loop then tries again. Two presses: deleted. One press in each
of the three tries: the stage is left, exit 1, and said. `test/e2e-stage.test.mjs` cannot see it, because its `node` is a bash script. One signal
at 60 different moments (SIGINT, SIGTERM, SIGHUP): nothing left, every time. *Fix:* run the deletion in a session of its own (`setsid`), or
change the sentence.

**CI-9. A file name with a letter outside ASCII starts no suite.** `git diff --name-only` quotes such names (`"app/src/gr\303\266\303\237e.tsx"`), and
the quoted name begins with a quotation mark, so no path matches (`deploy/ci/browsers.mjs:107`; run in a repository of its own). There is no
such file today. *Fix:* `-z` and split at NUL.

**CI-10. `browsers.mjs run <job> --out <dir>` deletes everything in `<dir>` first, without a word** (`:139`; run in a copy: two files of mine were gone).
`--out .` is the checkout. *Fix:* refuse a directory that is not empty and was not made by an earlier run.

**CI-11. Promises no test holds.** Of my 12 mutants of the deploy tooling (below) seven survive. The two worth a line of test each: the browser jobs
install with install scripts (`browser-suites.yml` says they do not), and the weekly runs "a minute into a year" and "across a midnight" all run
at the usual time when the workflow drops `--now`.

**CI-12. Product changes without the design process.** `PanelView.tsx`, `components.css`: no images before and after under `design-system/reviews/`, no
design review (AGENTS.md, "Design changes" 3 and 5).

**CI-13. The end-to-end jobs run in the environment `production`** (`e2e.yml:106`, `:178`), so GitHub records two deployments to "production" for each test
stage, and a reviewer or a waiting time set on that environment would hold back `destroy` while the stage costs money. By reading: the
settings of the environment cannot be read from here. *Fix:* an environment of its own (`e2e`) with the same two secrets, main only.

**CI-14. The deletion of a stage removes R2 objects one at a time** (`deploy/resources.mjs`, `destroy`): about 3 a second in S18 and S19, so the
45 minutes of the job are about 9,000 objects (modelled). It uses the account's API limit together with a production deploy that runs at the
same time. The suites write far fewer today; nothing checks it.
**Half done (D120):** the deletion says how many objects there are, every half minute how many are left and about how long they take, and that it goes
on when it is run again (`deploy/test/resources.test.mjs`). It is as slow as it was.
**Repaired in #75 (D113):** objects are deleted 1,000 with each call. Measured on Cloudflare on 1 January 2027: a stage with 2,949 objects, 8 Workers and 9 object namespaces was gone in 16 s; with the code before, one with 2,375 objects took
17 min 22 s.

### Found and repaired while this review ran

- **`monitors` was a race** between the list and the opened monitor, lost only on some kinds of runner: at `d587441b` it failed in 20 of 40 runs, on 5
  of 11 runners (AMD EPYC 9V74 and 9V45, Xeon 6975P-C; never on Xeon 8573C or EPYC 7763). `da867e5b` waits for the address: 40 of 40 on ten runners of
  all five kinds. It still fails when opening a monitor does not change the address (mutant A2).
- **`app`, "Cancel … aborts the request"** was one too: 8 of 18 runs, on 4 of 7 runners (Xeon 8573C and 6975P-C, EPYC 7763; never on 9V74).
  `da867e5b` waits for the event: 20 of 20 on the same ten runners. It still fails when Cancel does not reach the request (mutant A4).
  The two hit different kinds of runner, so most pull requests that touch the app would have been red without a cause of their own.
- **A figure's words** take two lines on a phone when the range names a year or two days: a real shift of 0.10, `b82b948d` (CI-12).
- `dashboards` and `monitors` at a minute into 2027 and `app` just before a midnight, all red in run 51495106986: green.
- **`local stack`** failed in each of the three runs started by hand, each time for another reason, all repaired before `d587441b`: 19 of 19 since,
  among them ten with the runner's clock moved to five times, a midnight and the turn of the year included.

## What I tried that held

**The workflows** (read; the simulations and GitHub's own documents where said).
- Nobody outside gets a secret: no `pull_request_target`; a fork's pull request runs `ci.yml` with a read-only token; the browser jobs have no
  secret, no environment and no token on the disk, so what a branch changes in a script reaches its own runner only. A cache made by a pull
  request is not read by `main`.
- `e2e.yml` is started by hand only; the jobs that hold credentials refuse any ref but `main` first; no package's code runs in a step with them.
- No input, title or branch name reaches a script but through the environment, quoted. Actions are pinned to a commit.
- A cancelled run: jobs with `always()` go on (GitHub's documentation), so `destroy` runs, on a runner of its own, and finds the stage by its name.
  A runner that dies fails `suites` and `destroy` follows. A forced cancel leaves the stage; `only_destroy` deletes it. What is left costs little
  (the ruler and the receiver stop after three hours; the hourly cron of viz-ingest and the public gateway stay), and only the red run says so.
- Two end-to-end runs wait for each other; a production deploy has other names and another group.
- `node`'s junit reporter writes nothing but its head before the end, so a run cut off uploads no address of the stage.

**`bootstrap.mjs`.** 4,900 simulated interruptions at random moments, with locations up to 34 s behind: no secret left unsaid, no key lost, every
message true but for CI-6 and CI-7.

**`e2e.sh`.** One signal at 60 moments between 0.05 s and 5.2 s, with real `node` processes: nothing left, no key directory left, never exit 0 before the
suites had passed.

**The browser suites.** On a runner whose four cores also ran four busy loops: 30 of 30 runs of the eight jobs passed, none near its limit (the
longest 393 s of 25 min). The browser killed at 30 moments: 30 failures. The changed checks are repairs or stricter; the mutants that were
pointed at the source again still break the property they broke.

**The smoke test** against production as it is now: its new checks accept what `viz.bitcru.sh` and `vis.bitcru.sh` answer to the four new GETs. The
POSTs were not sent; their answers are held by `mcp/test/clients.test.ts` and `deploy/gateway/test/hosts.test.ts`. So the deploy that follows this
merge is not rolled back by them.

**What a pull request costs** (measured on GitHub): the run takes 5 to 7 minutes with or without the browser jobs, because the longest component job
decides. One that touches the app has 38 jobs and 52 runner minutes, 19 of them the browser's; any other 30 jobs and about 34. One that touches
only documentation still runs all 30, as before this change; one that changes `docs/pages` also regenerates `docs/site.json` and so starts
`local stack`. A push to a branch with an open pull request starts two runs, as before; since `ad770149` it ends the runs of the
push before it. A run from `main` is never ended that way: evaluated for each event of `deploy.yml`, and mutant D16.

## Mutants

Mine, each applied to a copy on a runner after the unmutated tests had passed in it. Three more were equivalent and are not counted (`sh` for `bash` in the runner; the reserved
place without `aria-hidden`, which `visibility: hidden` hides from a screen reader as well; a first form of D14, which the test's stand-in made fail anyway).

| | Mutant | At `9893267c` | At `008fb651` or later |
|---|---|---|---|
| D1 | a change to the engines starts no `local stack` | killed | |
| D2 | the workflow drops `--now`: all weekly runs at the usual time | **survived** | killed |
| D3 | the browser jobs install with install scripts | **survived** | killed |
| D4 | the results of a failed end-to-end run are not kept (`success()` for `always()`) | **survived** | killed |
| D5 | `destroy` has five minutes | **survived** | killed |
| D6 | `junit.xml` keeps the account's name | killed | |
| D7 | `e2e.sh` without `-e` | killed | |
| D8 | the API is not tried when wrangler cannot delete the secret | **survived** | killed |
| D9 | a second Ctrl-C while the secret is set does not say that it may be set | **survived** | killed |
| D10 | the one-time secret is good for ten hours, not ten minutes | **survived** | killed |
| D11 | the bootstrap waits 20 s for a location | killed | |
| D12 | the deletion of the secret is taken on trust | killed | |
| D14 | a look at the stage's name that failed counts as "free" (`e2e.sh` without `pipefail`) | | killed |
| D15 | no second look at the name just before the deploy | | killed |
| D16 | a push to `main` ends the run before it, a deploy's checks with it | | killed |
| D17 | the bootstrap does not say that its secret could not be deleted (CI-6) | | killed |
| D18 | the runner passes a suite that says FAIL and exits 0 (CI-4) | | killed |
| A1 | `monitors.cjs` ends after its first section with exit 0 | **survived** | killed |
| A2 | opening a monitor does not change the address | killed | |
| A3 | A2, and the suite exits 0 whatever failed | killed by a later wait only | |
| A3b | checks print FAIL and the suite exits 0 | | killed |
| A4 | Cancel stops the page, not the request | killed | |
| A5 | the place kept for "Text form" beside a failed panel is seen | **survived** | killed |
| A6 | a figure waits without the words of its thresholds | killed | |
| H1, H3, H4 | `HeldBody` holds nothing; is not laid out before the old contents go; gives the height back too early (WebKit) | | killed |
| H2 | `HeldBody` never gives the height back | | **survived** (CI-17) |
| S1, S2 | the row's link lies over "Actions…" again, in either fold | killed | |

## Not checked

- The settings of the repository and of the environment `production` (which branches may use it, reviewers, a waiting time; who may approve a fork's
  runs): this session may not read them. That only `main` gets the secrets rests on that setting, as it did before.
- "End to end" itself, and anything on Cloudflare: not started, as instructed. The numbers of S25 are the author's; that GitHub records no deployment is by its documentation.
- CI-14, again. The repaired `stack` test, repeated. The end of the checks on `09604d5b`.
- Safari, an iPhone, a real finger.
- The end-to-end suites that came with the merge of `main` (reviewed elsewhere): only how `e2e.sh` and the workflow start them.
- `deploy/test/bootstrap.test.mjs`, the design system's mutant list and the bodies of the Python harnesses were read in part only.
