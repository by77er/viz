# Third look at the approval page (`/connect`), head 88611385: what became of N1 to N4

Reviewer: `rev-consent-design-2`, the same as last time. Images: `review-3/`; "states/" are the author's.

## Verdict: approve with changes

N1 to N5 and N7 are done. One new major, R1, came with the repair of N2: a sentence that can be false, mended in a line or two. Once it is mended, no further design review is needed.

| Finding | State |
|---|---|
| **N1** second press on "Sign in" | **Done** |
| **N2** waiting is not told | **Done**, and understood at once; see R1 for what follows "Stop waiting" |
| **N3** quantities as prose | **Done**: "50", "90 days", "10 min" in the face of numbers and unbroken (`states/limit-dark-1440.png`, `states/limit-hour-dark-400.png`) |
| **N4** speed | **Measured, every budget met** at both widths; worst 75th percentile 66.5 ms of 100; load 0.85 to 1.71 on 4 cores. Read from the author's table, not repeated |
| **N5** long tenant on a phone | **Done**: it wraps, also 64 wide letters at 400 and 320 px (`N5-long-tenant.png`) |
| **N7** "Try again" over a button that works at once | **Done**: "This ends in about 10 min." |

N6, F23 and F27 are listed as not done and were not in question.

## N1, tried on the running page

"Sign in" pressed twice with the page scrolled to its end, answers after 150 ms. Requests: the ordinary one, one with `dashboards:apply`, one with an earlier connection.

| | Runs | A box changed or an approval sent | Said that the press did not count | Hit nothing |
|---|---|---|---|---|
| touch, 360, 390 and 412 px wide, 600 to 860 high, 390 x 664 and 390 x 760 among them; second press after 350 or 700 ms | 174 | **0** | 131 | 43 |
| mouse, 1280 x 600, 1440 x 500, 1024 x 500, 1440 x 900; the same | 18 | **0** | 12 | 6 |

Last time a box changed in 51 of 84 such runs by touch. `N1-second-tap-390x760.png` is the case that used to tick "Change dashboards by itself": it stays empty.
A meant press on the words of a box works the first time, by touch and by mouse, and so does Space.

## N2, tried at 390 x 664, 390 x 760 and 1280 x 600 (`N2-waits-390x664.png`, `N2-waits-1280x600.png`)

- **After 400 ms:** "Checking your key. 0.6 s" or "Approving. 0.6 s", right above the pressed button, on the screen at all three sizes. Both buttons stay exactly where they were.
- **While the key is checked** Decline works and leads to "Declined. Nothing was allowed."
- **While approving** Decline is visibly off, the line under it says "Closing this page may not stop the approval.", and from 2 s there is "Stop waiting". It is reached by keyboard too, with a visible ring.
- **Is it understood at once?** Yes. What is happening, for how long, and the one thing that can be done stand in one line beside the button. "Stop waiting" is the right name: it does not promise to undo the approval.

## New

**R1, major. After "Stop waiting", a quick press on Approve is answered with "Nothing was approved", which the page cannot know.** Row: Feedback (accurate). `R1-after-stop-390x760.png`.
The page says "the approval may or may not have gone through. Press Approve again". Whoever does so within a second gets in its place: "Nothing was approved: you pressed as the page was opening. Read who is asking …".
The first approval may have gone through, the page was not opening, and the line below still says "If the approval did go through". 3 of 3 tries.
By the source, the same text can appear after an approval that got no answer, when the window has just come to the front.
The rubric calls inaccurate feedback a blocker. I count it as a major: it takes a press within a second, pressing again is safe, and the true sentence stands right below.
*Instead:* once an approval was sent and not answered (`unanswered`), a press that does not count says: **"That press did not count. The approval you sent before may or may not have gone through. Press Approve again; it is safe to repeat."** The same for the `unread` text. Add it to `connect.cjs`.

**R2, minor.** "You stopped waiting" carries the red square of a failure (`states/stopped-light-400.png`). The person did this themselves and a press mends it: by the page's own rule that is the yellow diamond. Detail.

**R3, minor.** On a phone "That press did not count" is mostly below the edge of the screen (in 111 of 131 touch runs), because the page has gone to its top. Nothing was changed, so nothing is lost; a remark only.

## What I did not look at

Anything outside N1 to N5 and N7; no real phone, no other browser, no screen reader. I did not run the suites or the mutants. `check.mjs app/src/connect` passes (776 of 776).
My own build got no turn on the machine, so I ran a copy of the worktree's `app/dist`, built at 01:17:46 UTC, after the last commit to `app/src` and `contracts/` (01:15:20) and holding the new texts.
