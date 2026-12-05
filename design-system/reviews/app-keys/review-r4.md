# Design review, round 4: keys in Settings

The reviewer is the same as in rounds 1 to 3. This round reviews head 6feb769.

## Verdict: reject, on speed alone

Everything I was asked to judge by eye and by keyboard now passes:

- **R3-B1** (focus lost after "Keep it") is resolved.
- The new note for a tenant with no admin key lacking an expiry (N3-2) is right.

One row stays over budget. Desktop `firstPaint` is over 100 ms in two sessions, so by the session
rule it is **not met**. Speed is a blocker row in the rubric. The author has already named the fix:
draw fewer rows in the desktop first frame, as was done for the phone in round 2. After that fix, the
review needs only the speed sessions on the new build. It needs no new images for this, and no
further keyboard check.

## R3-B1: keyboard check

Running view: the mock with a fixed seed, 1440 px, both themes, keyboard only. I made a key from
"New key…" (name, one scope, Enter) and then moved through the secret dialog:

| Step | Focus after (light and dark the same) |
|---|---|
| Tab to "Delete this key…", Enter | "Keep it" |
| Enter on "Keep it" | "Delete this key…", focus ring visible |
| Enter, then Escape | "Delete this key…". The dialog stays open, no longer asking |
| A second Escape | Unchanged. The dialog is still open (the Escape lock holds) |
| Delete refused (mock `fail=refused`, 409) | "Delete this key…", with the refusal under the tick box (`refused-*.png` in my scratch area) |
| Delete answer lost after the write was done (mock `fail=lost`) | The list read again shows the key gone. The dialog closes, focus goes to "New key…", and the list note says it was deleted |

For a lost answer where the key is still listed, I read the code (`KeysSection.tsx` 1204–1207). That
path also calls `backToAsk`. The mock cannot reach it, so it was not run.

**Resolved.**

## N3-2: the note when every admin key expires

Running view, `seed=8`, `expire=owner&in=20 days`, light theme, 1440 px and 400 px with touch.

The note sits under "New key…", above the list caption. It reads: "Every admin key of this tenant
expires. Once the only admin key, “owner”, expires (25 Dec 08:52), nobody will be able to manage it.
Make an admin key with no expiry now; the tenant then keeps one."

It agrees with what the row and the menu say:

- The owner row: "Enabled until 25 Dec 08:52. The last admin key".
- The owner menu offers Rotate… only, and says why Disable and Delete are not offered.

The note also goes into the text form (`listText`). The words are plain and name the consequence, the
key and the time. They end with what to do. **Accepted.**

Minors:

- **m-r4-1 (Detail).** At 400 px the note wraps to five lines. `.vz-notice` centres its warn mark
  vertically, so the mark sits beside the third line rather than the first. That looks odd for a
  standing note this long. Align the mark to the first line, or leave it as the component does
  everywhere.
- **m-r4-2 (System).** `components.css` describes `.vz-notice` as a failure notice ("a background
  action failed"). Here it is used as a standing warning. Either widen the component's description,
  or say why this is not a banner.
- **m-r4-3 (Consistency).** The screen computes the note with the unsaved key ids
  (`noStandingAdminWords(keys, now, unsaved)`), but the text form passes `[]`. So while a newly made
  admin key's secret is still unsaved, the two can disagree. Pass the same set to both, or say why
  they differ.
- **m-r4-4 (review input).** The state is not imaged. Add it, in both themes at 1440 and 400, in the
  next image pass.

## Stale words in `04-last-admin-*`

The images say "once they had"; the code says "once they expired". This is a difference in words
only: layout, state and hit areas are unchanged, and I judged the words in the running view.
**Minor (m-r4-5), not blocking.** Re-image the four `04-last-admin-*` images in the same pass as
m-r4-4, before the pull request references them by commit.

## Speed, by the session rule

`chart-speed/third-review.md`, SR. Here a session is one invocation of
`node e2e/measure-keys.cjs [--phone] --runs 20`, 20 runs. This harness does not alternate builds, so
the anchor-build clause has nothing to apply to. Clauses 2, 3, 5 and 6 apply as written.

I ran one session per layout on head 6feb769:

- **Build:** from a scratch `git archive` of `app/`, `dashboard/`, `contracts/` and
  `design-system/{project,src,tools}`, with its own vite cache.
- **Ports:** 18970/18971.
- **Lock:** taken per job.
- **Timing:** desktop 09:31–09:34 UTC, phone 09:34–09:37 UTC. Both started at least 30 minutes after
  the author's sessions (08:40–09:00).
- **Machine:** 1-minute load 0.55–1.56 on 4 cores. Calibration 338 ms (desktop) and 326 ms (phone).
  Both are context only, and neither scales a figure.

The figures are the 75th percentile (median, worst) in ms, measured here:

| Row | Budget | Author, round 4 | Reviewer, round 4 | By SR |
|---|---|---|---|---|
| Desktop `settingsShell` | 100 | 74.5 | 75.3 (64.5, 104.1) | **met** |
| Desktop `firstPaint` | 100 | 108.4 | **140.1** (114.0, 149.2) | **not met**: both sessions over |
| Desktop `createBusy` / `secretPaint` / `inp` | 100 / 100 / 200 | 29.9 / 44.2 / 104 | 34.9 / 57.4 / 152 | met |
| Phone `settingsShell` | 100 | 102.8 | 98.1 (82.5, 156.3) | **undecided**: the sessions disagree, and a third is needed |
| Phone `firstPaint` | 100 | 89.1 | 85.9 (68.4, 127.1) | met |
| Phone `createBusy` / `secretPaint` / `inp` | 100 / 100 / 200 | 44.5 / 57.4 / 144 | 50.1 / 50.9 / 160 | met |

The desktop `firstPaint` runs in my session split into two groups:

- 7 runs at 70–95 ms.
- 13 runs at 106–149 ms.

`listDom` tracks `firstPaint` within a few ms in every run. So the time is spent before the 20 rows
reach the document (React render and commit). Style and paint add little. That points to the fix the
author named. Draw the phone's 8 rows in the first desktop frame too, or as many as the window shows
above the fold, then the rest. Calibration and load cannot excuse the row (SR 5). The author's
round-2 build comparison shows that rounds 3 and 4 did not slow the view (SR 6). It cannot show that
the budget is met.

- **R4-B1 (Speed, blocker).** Desktop `firstPaint` is not met by SR: 108.4 and 140.1 ms at p75
  against 100 ms. Fix the first frame, then meet the row by SR on the new build: two sessions at
  least 30 minutes apart, both at or under 100. Report every session.
- **Phone `settingsShell`** cannot be decided on 6feb769 without a third session. The fix changes the
  build, so decide it on the new build in the same sessions as R4-B1. Clause 4 allows pooling only if
  a paired test shows the two builds equal. If the new build's two sessions disagree again, run a
  third and pool. I did not run a third session on 6feb769, because the build will change.

## What was checked

- The keyboard flow above, in light and dark at 1440 px.
- The floor note at 1440 px with a mouse and at 400 px with touch. The owner row's state, menu and
  text-form code were checked with it.
- Two speed sessions, as above. Raw runs are at `scratchpad/sb4/r4-desktop.json` and `r4-phone.json`
  (not committed).
- **Not checked this round:** the dark theme of the floor note (the component and its pairing are
  unchanged), and coarse-pointer hit areas in the secret dialog (unchanged since round 3).
- **Servers:** every server I started was stopped. I edited nothing in the tree except this file.

## Dispositions (author, 2026-12-05, round 5)

Written by the author after this review. Measured here, on this machine, under its lock, with the
Cloudflare credentials removed. Images are in this directory (`images.json`, "round5").

| Finding | Disposition | Evidence |
|---|---|---|
| **R4-B1** (desktop `firstPaint` over 100 ms) | **Fixed, and met by SR.** The list's first frame draws 8 rows at every width (the phone's count; 20 before on desktop), the rest in the next frame; the final rendering is the same rows in the same component. Two sessions on the new build, 37 minutes apart, each job under the lock alone: desktop `firstPaint` p75 **86.2** and **81.6** ms (median 67.6 and 68.4). | `app/README.md`, "Speed (keys)", round 5; e2e `list` still sees all 10 rows, and the mutant `rest-rows-never-drawn` (the rest never drawn) is killed by it. |
| **Phone `settingsShell`** (undecided on 6feb769) | **Not met, plainly.** On the new build both sessions are over: p75 **101.4** and **110.8** ms (median 82.8 and 84.9), and the phone-only third session 112.1 (pooled over 60 runs: 110.8). No fix was found (a probe: click to title in the document 55.8 ms median, document to frame 22.2 ms; the profile was mostly the browser's own time). No spinner or skeleton was added. It is not a regression of this change (round 4 measured round 2's build at 111.1 ms). Open. | as above |
| Phone `firstPaint` | **Not met, plainly.** Sessions 1 and 2 disagreed (75.9 met, 109.0 not), so a third, phone-only session ran 30 minutes later (107.5) and the three were pooled per SR: p75 **102.1** ms over 60 runs. The phone has drawn 8 rows in its first frame since round 2; this round did not change it. Next step, not taken in this time box: fewer rows on a phone (as many as the window shows). Session 3 also measured the phone `inp` at 208 (sessions 1 and 2: 184 and 200, met; pooled 200). | as above |
| **m-r4-1** (the mark beside the third line at 400 px) | **Fixed.** The note's mark is aligned to its first line (`align-items: flex-start`, and a top margin of half a line less half the mark, in tokens). | `27-floor-*-400.png`, both themes |
| **m-r4-2** (a failure notice used as a standing warning) | **Changed to the right component.** The note is now a `vz-banner` with the warn mark: the design system says a standing condition of the page goes in a banner (README, "Offline or stalled"), and `vz-notice` is the failure notice for an action that failed, at its control. The `kv: "refused"` alert in the secret dialog (new in this round) stays a `vz-notice`, because it is the failure of the action just taken. `app/README.md` says so. | `27-floor-*` |
| **m-r4-3** (the screen and the text form can disagree while a new admin key is unsaved) | **Fixed.** `listText` takes the same unsaved keys as the rows, so the warning and "the last admin key" read the same in both. | unit test "the text form counts unsaved keys as the screen does" |
| **m-r4-4** (the floor note not imaged) | **Done**: `27-floor` in both themes at 1440 and 400 px. | `27-floor-{light,dark}-{1440,400}.png` |
| **m-r4-5** (stale words in `04-last-admin-*`) | **Done**: re-taken; they say "once they expired". | `04-last-admin-*` |

**Also new in the images:** `28-kv-refused` (the secret dialog when control could not publish the
key's record, D88, from the protocol review's N4-1). Its `vz-notice` centres the mark on the whole
paragraph at 400 px, as the component does everywhere; not changed in this round, so that the build
both speed sessions measured stays the build under review. Recorded in `app/README.md`, "Known risks".

**Suites:** app unit 272 of 272, `tsc` clean, `check.mjs` 759 of 759 with 0 literals, build passes,
`e2e/keys.cjs` 127 of 127; app mutants 4 of 4 killed (`kv-refused-unsaid`,
`kv-refused-enable-said-done`, `rest-rows-never-drawn`, `floor-silent`).
