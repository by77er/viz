# Design review, round 6: keys in Settings (narrow confirmation)

The reviewer is the same as in rounds 1 to 5. This round reviews branch
`claude/cloudflare-observability-platform-ibaqya-keys` at bab26b7. Its `app/` equals 53de647, and main
5bf8146 is merged in.

I was asked to check three things: M5-1, m-r5-2, and speed after the change to the load path. I
also judged whether recording m-r5-1 without fixing it is acceptable.

## Verdict: approve

- **M5-1** is resolved.
- **m-r5-2** is resolved.
- **Every speed row is met** in two sessions of my own on bab26b7. The branch's Settings shell is
  level with main's within a few ms.

I found four new minors (below). None blocks.

## M5-1: a key that KV refuses

Evidence:

- Images: `28-kv-refused-{light,dark}-{1440,400}` and `28b-kv-refused-row-{light,dark}-{1440,400}`.
- Running view: built bab26b7 on the mock with `kv=refused&count=1`. I ran it at 1440 px by keyboard
  and at 400 px with touch and a coarse pointer, in both themes.

| Check | Result |
|---|---|
| The dialog | Its title is "“name” cannot be used". There is no secret, no Copy, no Reveal and no "I have saved the key" (`28-*`; in the running view `secret`, `copy` and `saveTick` are all absent). Only two actions remain: Close, then a red "Delete “name”" last. Focus opens on Close, the safe default. |
| Escape | Closes the dialog. Focus goes to "Delete…" in the row's failure note, with a visible ring (both themes). |
| Close | The same as Escape, by keyboard and by tap. |
| The row note | "Made by this tab at hh:mm. “name” was made, but it cannot be used: … Delete it and make another …" in critical tone, with Delete… (`28b-*`). |
| Delete… from the note | Opens the delete dialog, which needs the name typed, with focus in the name field. After the delete, focus goes to the next row's Actions…, and the list says "Deleted “name” at hh:mm." |
| One-press "Delete “name”" in the dialog | Deletes the key. Focus goes to New key…, and the list says "Deleted “name” at hh:mm; its secret was never used." Pressing once is right here: the key is unusable, so a slip loses nothing. |
| A delete refused in the dialog | The dialog stays open, the refusal is shown, and focus stays on Delete. |
| Touch at 400 px | Both dialog actions are at least 44 px and nothing covers them. Around the note, the only small area `lib.hitAreas` reported was an Actions… cut by the window's top edge, which is not a real finding. |

**Resolved.** What remains is the minor m-r6-1.

## m-r5-2: the words

The text is now "“name” was made, but it cannot be used: viz could not pass it on to the services
that check keys. Delete it and make another. If this happens again, tell whoever runs viz for you
(its operator, or your administrator), with the time; viz records it in its audit log as
“kv.refused”."

It is in plain terms and names who to tell and what to give them. The internal name comes last, as a
reference for the operator. **Resolved.**

## Speed: the load path changed in 53de647

The method is the same as in round 5:

- **Builds:** `git archive` builds of bab26b7 and of main 5bf8146, each in a fresh scratch directory
  with its own vite cache.
- **Harness:** the branch's `measure-keys.cjs` at 4x CPU and Fast 4G, 20 runs a job, with the
  machine lock taken per job.
- **Jobs in each session:** desktop, every row; phone, every row; then four phone `--shell-only` jobs
  alternated as main, branch, main, branch.
- **S1:** 15:30–15:34 UTC. Load 0.41–1.53; calibration 326–328 ms.
- **S2:** 16:03–16:07 UTC. Load 0.08–1.42; calibration 327–358 ms.

The jobs of S2 started 32–33 minutes after the same jobs in S1. Load and calibration are context
only (SR 5). Every job was judged under the load rule. Every run had 5 first-frame rows on the
desktop and 1 on the phone.

All figures are measured here. Each is the 75th percentile (median, worst) in ms, by the harness's
own percentile.

| Row | Budget | S1 | S2 | By SR |
|---|---|---|---|---|
| Desktop `settingsShell` | 100 | 63.6 (53.8, 99.1) | 71.5 (61.1, 85.6) | met |
| Desktop `firstPaint` | 100 | 53.4 (48.1, 67.3) | 65.8 (53.5, 79.4) | met (but see m-r6-3) |
| Desktop `createBusy` | 100 | 40.3 | 31.5 | met |
| Desktop `secretPaint` | 100 | 7.1 | 8.0 | met (a shifted reference, see below) |
| Desktop `inp` | 200 | 136 (112, 184) | 144 (112, 160) | met |
| Phone `settingsShell` | 100 | 82.5 (79.3, 107.2) | 86.6 (77.4, 114.9) | met |
| Phone `firstPaint` | 100 | 58.6 (45.8, **579.2**) | 47.1 (44.3, 71.1) | met (but see m-r6-3) |
| Phone `createBusy` | 100 | 47.5 | 42.1 | met |
| Phone `secretPaint` | 100 | 9.0 | 7.2 | met (a shifted reference) |
| Phone `inp` | 200 | 176 (152, 216) | 152 (144, 184) | met |
| `settingsList` (context) | – | desktop 719, phone 774.3 (worst 1224.5) | desktop 761.3, phone 751 | context |

The phone's worst `firstPaint` in S1, 579 ms, is one run, in which the list took 1224 ms in all. It
is reported, not used.

**Phone Settings shell: main beside the branch** (shell-only jobs, alternated; p75 (median), and the
runs over 100 ms):

| Session | main 5bf8146, 40 runs | bab26b7, 40 runs | Paired by job, branch minus main |
|---|---|---|---|
| S1 | 86.4 (72.6), 3 over | 85.0 (75.8), 7 over | medians -0.8 and +3.6; branch quicker in 10 and 8 of 20 |
| S2 | 79.6 (72.4), 3 over | 88.0 (77.3), 4 over | medians +4.6 and +2.3; branch quicker in 7 and 7 of 20 |
| Both | 83.5 (72.6), 6 of 80 over | 87.4 (77.1), 11 of 80 over | median +4.1; branch quicker in 32 of 80 |

- **No C1 regression.** No pair has a median over +10 ms.
- **Narrower gap.** It is about half the round-5 gap (+7.8). This agrees in direction with the
  author's F1, where the branch was 89.1 against main's 96.0. My sessions did not reproduce
  M2/M3's 115, which is consistent with those being before 53de647.
- **Main did not miss.** In my sessions main met the budget both times (86.4, 79.6), so the rule
  about a miss main also has was not needed.
- **List not later.** Fetching the chunk only after the paint did not make the list later:
  `settingsList` is 719–774 here, against 704–766 in round 5.

**The `secretPaint` drop: I agree it is a shift in the reference point, not a gain.**

I ran the harness with one addition, in a scratch copy: it also reads each keys request's
`responseEnd` from Resource Timing, then times the frames from that point. I ran it on bab26b7 and on
round 5's 09cf542, at desktop and phone, twice: 15:35–15:38 and 16:07–16:10 UTC.

The harness stamps a response as arrived when its own `res.clone().text()` resolves. On 09cf542 that
stamp came 6–11 ms after `responseEnd`. On bab26b7 it came 20–27 ms after for the list, and 42–55 ms
after for the create.

Measured from `responseEnd` instead:

| p75 | bab26b7 | 09cf542 |
|---|---|---|
| `secretPaint` | 62.1 / 57.7 desktop, 52.0 / 57.8 phone | 57.5 / 52.2 desktop, 55.4 / 57.7 phone |
| `createShown` (press to shown) | 257–264 | 245–261 |

Both are unchanged within the spread. So the secret is not drawn sooner: the harness's arrival stamp
is later.

The likely cause is main's `notifyManager.setScheduler(queueMicrotask)`, merged with 5bf8146. It runs
the app's update in the same task as the body read, ahead of the harness's own clone read. This is
an inference; I did not profile it.

## m-r5-1: recorded, not fixed

This is acceptable as a recorded minor: the shift is far under any threshold, and minors do not
block. But I do not accept the reason given. "Fixed widths need new length tokens" is not a reason
under AGENTS.md (design changes, rule 8): a change that needs a token adds it in the same pull
request. Record it as an open item with that as its fix, not as blocked.

## New minors

- **m-r6-1 (Words, Consistency; `28b-*`, running view).** The row state contradicts the note under
  it. The state says "Enabled … Its secret was not confirmed saved: rotate it to get a new one". The
  note says the key "cannot be used … Delete it and make another".
  - Rotate is the wrong advice for a key the dialog never showed.
  - "Enabled" stands next to "cannot be used".
  - Fix: while this tab knows the key is refused, drop the "not confirmed saved" clause from the
    state of that row and point to the note.
  - A nit in the same note: "Made by this tab at 15:32. “name” was made, but …" says "made" twice.
- **m-r6-2 (Detail; `28b-*-400`, running view).** At 400 px the row's failure note wraps to 9 lines
  and its mark is centred on them, 81 px below the first line. The dialog's notice and the floor
  banner have their marks on the first line since m-r4-1, so this note should match them.
- **m-r6-3 (Evidence, the harness).** The shifted arrival stamp also affects `firstPaint`, by about
  15–20 ms. From `responseEnd`, desktop `firstPaint` on bab26b7 is 73.1 and 88.0, and the phone's is
  67.7 and 82.8: still met, but these are the figures to quote. The harness's 53.4/65.8 and
  58.6/47.1 are too low.
  - Fix: take arrival from Resource Timing `responseEnd`, or from CDP `Network.loadingFinished`, in
    `measure-keys.cjs`, before the next speed claim.
  - Until then, the author's post-merge `firstPaint` and `secretPaint` figures should carry the same
    caveat.

## What was checked

- **Images:** `28-kv-refused-*` and `28b-kv-refused-row-*`, both themes, 1440 and 400 px.
- **Running view:** built bab26b7 on the mock, ports 18986/18987. I checked Escape, Close (by key and
  by tap), the row note, Delete… through to the end, the one-press Delete, a refused Delete, and hit
  areas at 400 px with a coarse pointer, in both themes.
- **Speed:** two sessions plus two arrival diagnostics, as above. The raw files are in
  `scratchpad/keys-rev-r6-1796484605/`:
  - `s1-*.json` and `s2-*.json` for the sessions;
  - `diag-*.json` and `diag2-*.json` for the diagnostics;
  - `b6/app/e2e/measure-keys-rt.cjs` for the harness variant, which exists only in the scratch copy.
- **Not checked:** the e2e suites and mutants, which I did not re-run.
- **Clean-up:** every server I started is stopped. Nothing was pushed or committed. This file lives
  in a scratch copy (a `git archive` of bab26b7's `design-system/reviews/app-keys/`), not in a
  worktree.
