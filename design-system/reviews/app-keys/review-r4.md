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
