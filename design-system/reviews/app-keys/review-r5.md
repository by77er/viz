# Design review, round 5: keys in Settings

The reviewer is the same as in rounds 1 to 4. This round reviews head 09cf542. The build inputs are
the same as at 308a65d: nothing under `app/src`, `index.html`, `vite.config.ts`, `design-system/src`
or `tokens.json` changed after it.

I formed the view below from the images, the running view and my own sessions. I read the
round-5 dispositions in `review-r4.md` and the "Speed (keys)" section only to check facts.

## Verdict: approve with changes

There are no blockers. Every round-4 item is resolved:

- **R4-B1** (speed) is met by the session rule in my two sessions, and in the author's.
- The five round-4 minors are fixed.

The deferred render of the keys section moves nothing on screen and does not disturb focus.

One new **major**, in the new `28-kv-refused` view, needs a fix the author agrees to (M5-1 below). It
changes one dialog and one row note. Re-take `28-kv-refused-*` and add the row-note state; I do not
need to see it again.

## Speed (R4-B1), by the session rule

The session rule is `chart-speed/third-review.md`, SR. I measured on build 09cf542 and on
`origin/main`, which is 130c659 today (`git ls-remote`). Both were built from a scratch
`git archive` the same way, each with its own vite cache.

The harness was `measure-keys.cjs` at 4x CPU and Fast 4G, 20 runs a job, with the machine lock taken
per job. A session ran six jobs in this order:

1. desktop, every row;
2. phone, every row;
3. then four phone `--shell-only` jobs, alternating: main, branch, main, branch.

The two sessions ran at these times:

- **S1:** desktop 13:47–13:50 UTC, phone 13:50–13:55, shell jobs 13:55–13:59. Load 0.33–1.40,
  calibration 321–460 ms.
- **S2:** desktop 14:25–14:27, phone 14:27–14:28, shell jobs 14:28–14:30. Load 1.04–1.55,
  calibration 325–505 ms.

Each job in S2 started at least 30 minutes after the same job in S1. Every job was judged under the
load rule. Load and calibration are context only and scale nothing (SR 5).

All figures below are measured here. Each is the 75th percentile (median, worst) in ms, by the
harness's own percentile.

| Row | Budget | S1 | S2 | Author, same build (round 6) | By SR |
|---|---|---|---|---|---|
| Desktop `settingsShell` | 100 | 62.9 (59.7, 81.9) | 83.6 (64.8, 133.9) | 91.0, 66.0 | **met** |
| Desktop `firstPaint` (5 rows first) | 100 | 67.3 (63.3, 76.9) | 94.6 (64.5, 171.1) | 74.8, 72.4 | **met**, so **R4-B1 is resolved** |
| Desktop `createBusy` | 100 | 29.7 | 40.3 | 37.1, 32.2 | met |
| Desktop `secretPaint` | 100 | 39.6 | 42.8 | 52.7, 45.5 | met |
| Desktop `inp` | 200 | 104 | 136 | 136, 120 | met |
| Phone `settingsShell`, the full job | 100 | 95.2 (78.5, 111.9) | **100.5** (83.8, 140.3) | 106.3, 81.1, 86.8 (pooled 91.5) | see below |
| Phone `settingsShell`, all three branch jobs of the session (60 runs) | 100 | 89.6 (76.9), 10 runs over 100 | 95.5 (85.1), 11 over | – | **met** |
| Phone `firstPaint` (1 row first) | 100 | 62.1 (56.0, 107.6) | 76.9 (63.3, 149.3) | 70.0, 63.9, 62.4 | met |
| Phone `createBusy` | 100 | 45.7 | 42.2 | 42.5, 40.7, 43.5 | met |
| Phone `secretPaint` | 100 | 48.2 | 51.6 | 57.8, 44.5, 46.8 | met |
| Phone `inp` | 200 | 160 | 184 (worst 368) | 184, 144, 176 | met |

The first-frame row counts are 5 on the desktop and 1 on the phone in every run. The single worst
runs in S2 are wide:

- desktop `firstPaint` 171.1 (the next is 107.3);
- phone `settingsShell` 140.3 and 132.0;
- phone `inp` 368 and 256, with 3 of 20 runs over 200.

The budgets are judged at p75, so these are reported, not used.

**How I judged the phone `settingsShell`.** On its own, the full job reads 95.2 and then 100.5: one
session met, one over by 0.5 ms. That single reading would call for a third session. But the four
shell-only jobs of the same session measure the same row (press on Settings to the frame with its
title) on the same build, by the same code. So I pooled the three branch jobs of each session,
60 runs each, as the author did with two jobs per session. The pooled figures are 89.6 and 95.5:
both met, so the row is **met**.

The author's three sessions on the same build also decided it as met (pooled 91.5). By SR 3, a row
decided for a build is not reopened by later sessions, so my S2 full job would not reopen it anyway.
I report it here because SR 2 requires every session to be reported.

**Main beside the branch (phone `settingsShell`, alternated).** p75 (median) and the runs over 100 ms:

| Session | main, 40 runs | branch shell-only, 40 runs | Paired by job, branch minus main |
|---|---|---|---|
| S1 | 79.5 (71.9), 1 over | 85.8 (76.7), 5 over | median +6.9 ms; branch quicker in 13 of 40 |
| S2 | 84.5 (75.0), 6 over | 94.3 (86.8), 5 over | median +9.0 ms; branch quicker in 16 of 40 |
| Both | 82.2 (73.8), 7 of 80 over | 90.2 (81.5), 10 of 80 over | median +7.8 ms; branch quicker in 29 of 80 |

- In my sessions **main did not miss** (79.5 and 84.5). So the author's "main misses too" finding
  is not repeated here. It would only matter if the branch had missed, and it did not.
- By job pair, the branch is slower by -0.4 to +11.2 ms at the median. No pair reaches C1's
  regression rule (a median over +10 ms *and* 5 or fewer of 20 quicker): +11.2 had 6 of 20 quicker,
  and +8.7 had 5 of 20.
- One caveat: main (130c659) is not an ancestor of this branch. The difference therefore includes
  main's own commits as well as the keys section.

See m-r5-3 for what this leaves open.

## Round-4 items

| Item | Status | Evidence |
|---|---|---|
| R4-B1 desktop `firstPaint` | **Resolved** | Table above: 67.3 and 94.6 in my sessions, 74.8 and 72.4 in the author's |
| m-r4-1 the mark beside the third line at 400 px | **Resolved** | Running view, both themes. The mark's centre is 9 px into a 20 px first line, with the text on 5 lines at 400 px. Also `27-floor-*-400` |
| m-r4-2 a failure notice used as a standing warning | **Resolved** | It is now `vz-banner key-floor`. The kv-refused alert stays a `vz-notice`, correctly: it is the failure of the action just taken |
| m-r4-3 the text form against the screen | **Resolved** | `listText(…, unsaved)`. In the running view (dark, 1440) the text form's second line is the floor note |
| m-r4-4 the note not imaged | **Resolved** | `27-floor-{light,dark}-{1440,400}` |
| m-r4-5 stale `04-last-admin-*` | **Resolved** | The re-taken images say "once they expired", which matches the code |

## The deferred render of the keys section

I ran this in the running view on the built 09cf542, against the mock with 52 keys:

- both themes;
- 1440 × 900 with a mouse, and 400 × 800 with a coarse pointer;
- 4x CPU.

I loaded Help, focused "Settings" in the navigation, pressed Enter, and recorded every frame for
2.5 s.

- **No visible jump.** In every frame I recorded the top of the title, of the "API" heading, of the
  "Keys" heading, of the keys lead and of the table. Nothing that was already drawn moved, in any of
  the four combinations.
- **Timing.** The keys heading appears 320–330 ms after the title. That is under the 400 ms after
  which progress must be shown, and the section comes in below everything else. The first rows come
  20–35 ms later and the rest 100–130 ms after that.
- **Layout-shift entries:** every one recorded is listed here, three at 1440 px and two at 400 px.
  None comes from the deferred section.
  - **1440, either theme:**
    - One entry of 0.046, on `MAIN`, about 110 ms into the Help page's own load. This is before the
      navigation, so it is outside this change; I did not check it on main.
    - One entry of 0.0025, `hadRecentInput` true, from the table's column heads. This happens when
      the remaining rows arrive (m-r5-1).
  - **400, either theme:** one entry of 0.120 on `MAIN`, about 110 ms into the Help load,
    `hadRecentInput` true. It is also before the navigation.
- **Reload landing.** I used `lib.reloadLandings` with Blink's coarse pointer and no touch emulation,
  scrolling to row 10, row 40 and "New key…". Every case lands where it was, at both 400 and
  1440 px, on this build and on round 4's 6feb769.
  - Cumulative shift per reload: 0 at 400 px on this build (0 to 0.0027 on 6feb769), and 0.0016 at
    1440 px (0.0004 on 6feb769). The 1440 px increase is m-r5-1.
  - A first attempt with touch emulation showed a 240 px miss at 400 px. Under the coarse pointer
    `lib.reloadLandings` is meant to be used with, the miss does not reproduce, so it is not a
    finding.
- **Focus.**
  - After Enter, focus stays on the "Settings" link at 30, 120 and 400 ms, and after the list has
    arrived. Nothing pulls it away.
  - Tab order from "Sign out" is: System, Light, Dark, then New key…, then each row's Actions… in
    list order.
  - Tabbing before the section exists (two Tabs right after the title paints, at Fast 4G) lands on
    "Sign out" and then "System". When the section and the list arrive, focus stays on "System".

**Accepted.**

## What was not checked in round 4

- **The floor note in the dark theme**, running view, 1440 and 400 px. It is a banner on the darker
  inset surface with the warn mark on its first line, and it reads well. Accepted.
- **Touch hit areas in the secret dialog** at 400 px with a coarse pointer, in both themes
  (`lib.hitAreas`):
  - at rest, 4 controls;
  - while asking "Delete “…”?", 5 controls.

  None is under 44 px and none is covered. Tapping "Keep it" puts focus back on "Delete this key…".
  Accepted.

## New findings

**M5-1 (major; Purpose, States).** When a create answers with KV "refused" (`28-kv-refused-*`), the
dialog says, correctly, "“ingest-eu” does not work … Delete it and make another". But it then runs
the normal flow:

- it offers Reveal and Copy key;
- it repeats "This is the only time the key is shown";
- it keeps Done disabled until "I have saved the key" is ticked.

So the way out that the dialog itself recommends is the secondary path, and the primary path asks
the person to say they saved a secret that does not work.

I followed that primary path in the running view (mock `kv=refused&count=1`, tick, Done). The dialog
closes, the row reads "ingest-eu … **Enabled** Actions…", and **no note** says that it does not work.
The rotate case, by contrast, leaves a failure note on its row. The condition is lost the moment the
dialog closes, and the list then states something false about the key.

Fix, for the author to agree to:

1. For a refused create, do not ask the person to save the secret. Make "Delete this key" the
   dialog's main action, and turn Done into a close that needs no tick.
2. However the dialog is left, put the same failure note on the key's row that the rotate case
   gets, with Delete as its action.
3. Re-take `28-kv-refused-*` and add the row-note state.

**m-r5-1 (minor; Detail).** When the rest of the rows arrive in the second frame, the table's columns
re-fit, and the column heads move sideways by a few pixels. This is the only layout-shift entry the
deferred list adds: 0.0025 after a navigation, which input excludes, and 0.0016 per reload at
1440 px, against 0.0004 on round 4's build. That is far under any threshold, but visible. Fixing the
column widths would stop it, for example `table-layout: fixed` with widths in tokens, or widths
measured from all rows.

**m-r5-2 (minor; Words).** The kv-refused text speaks the system's internal language: "control could
not publish its record for the data path (the audit log has it as kv.refused) … if that is refused
too, report it." The person needs three things:

- what happened: the key was made but cannot be used;
- what to do: delete it and make another;
- whom to tell if it happens again.

"Control", "data path" and "kv.refused" belong after those, if anywhere. "Report it" names no one.

**m-r5-3 (minor; Speed, risk).** The phone `settingsShell` is met, but its margin is small: pooled
p75 of 89.6 and 95.5, and 21 of 120 runs over 100. It sits 7–9 ms at the median above main's in my
alternated jobs. That is not a regression by C1, and it is partly main's own newer code. Record it in
the README's known risks, so that the next change on the Settings path is measured against main.

## What was checked

- **Images:** `04-last-admin-*`, `27-floor-*` and `28-kv-refused-*`, both themes, 1440 and 400 px.
- **Running view:** the built 09cf542 on the mock, on ports 18980–18985. I checked the deferred
  render, focus and tab order, reload landings (with 6feb769 beside it), the secret dialog's hit
  areas, the floor note in both themes and in the text form, and the kv-refused create flow
  through Done.
- **Speed:** two sessions as above. The raw files are at:
  - S1:
    `/tmp/claude-0/-home-user-viz/3c79101e-93fd-5a8e-90a7-fca4d8b40aab/scratchpad/r5/s1-*.json`
    (that directory also holds another agent's older files; mine are the `s1-*` files only);
  - S2:
    `/tmp/claude-0/-home-user-viz/3c79101e-93fd-5a8e-90a7-fca4d8b40aab/scratchpad/keys-rev-r5-1796475944/s2-*.json`.
- **Not checked:** the round-5 e2e suites and mutants, which I did not re-run. I did not check the
  1440 px Help-page shift on main.
- **Clean-up:** every server I started is stopped. The `node_modules` links are only in my scratch
  copies. I edited nothing in the tree except this file.
