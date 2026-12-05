# Design review, round 2: keys in Settings

Reviewer: the same independent reviewer as round 1 (`review.md`). Head bc90905. I formed the
view below from the 108 images and the running view first. Only then did I read the author's
dispositions (end of `review.md`) and `PR.md`, to check facts.

## Verdict: reject (narrowly)

One blocker is still open and there is one new major. Everything else from round 1 is fixed.
In most places the fix is better than what I asked for.

- **Open blocker B2:** keyboard focus is still lost after deleting any key except the last row.
- **New major R2-M1:** the secret dialog's "Delete this key" is a one-press destructive button.
  It is red and is now the strongest control in the dialog. At 400 px it sits directly above
  Done.

Under the rubric any blocker means reject. Both fixes are small. The second review only needs
to cover B2 and R2-M1: re-image `17-delete`, `18-deleted` and `08-secret` (and the
middle-row delete, see B2), and rerun the keyboard and touch checks.

## Round-1 blockers and majors

| Finding | Status | Evidence |
|---|---|---|
| B1 "Last used: Never" | **Resolved** | `01-list-*`: the column is "Last data use", and a key with no report says "Not reported". The caption names the source and says that use of this page and the control API is not counted. In the running view the client reads control's `usage` field. |
| B2 focus lost after Disable, Enable, Delete | **Open (Delete only)** | Disable and Enable are fixed: focus goes to the note's Enable or Disable, with a visible ring, and the next Tab goes to the next row's "Actions…". Delete is not fixed, see below. |
| B3 menu inside the scroll box | **Resolved** | `04-last-admin-*-1440` and `05-last-row-menu-*`. In the running view the last-admin note wraps (268 px of text in a 268 px box). The table wrap does not scroll (1390/1390 px). The last row's menu flips above, every item can be hit, and the wrap stays at scroll 0. Escape returns focus to "Actions…". |
| B4 32 px "Actions…" at 400 px | **Resolved** | At 400 x 800 with a coarse pointer, I scrolled each of the 10 rows' "Actions…" to mid-screen and measured it with `hitAreas`. None is under 44 px and none is covered. |
| M1 scope identifiers in "Can" | **Resolved** | `01-list-*`: the scopes are now words. "(an agent)" has moved to the name cell. |
| M2 Back loses the secret | **Resolved** | Running view: Back is refused, the URL stays the same, and the dialog says why ("Leaving now would lose this secret…") with focus on the tick. A reload brings up the browser's leave-page prompt. Escape pressed three times in a row, and twice after a click inside, never closes the dialog. If the person leaves anyway, the row reads "Its secret was not confirmed saved". sessionStorage holds only the key's id under `viz.keys.unsaved`, never the secret. |
| M3 rotate defaults to "end it now" | **Resolved** | Running view: the default is "For 24 h". Choosing "No: end it now" turns the button into a red "Rotate and end the old secret" (`13-rotate-end-now-*`). For the last admin key that choice is not offered (`14-*`). |
| M4 delete confirmation lacks facts | **Resolved** | `17-delete-*`: "It can: read metrics. Last data use: 1 min ago." The running view matches. |
| M5 failure reported far from the row | **Resolved** | `20-write-failed-*` and `21-write-lost-*`: the note sits directly under the row with Try again. At 400 px it is the row after the key. |
| M6 no Cancel, no stop | **Resolved** | Running view: Cancel shows at 2.3 s. With the mock delayed 63 s, the page stops at 60 s and says "The API did not answer within 60 s, so this page stopped asking. Nothing was changed." with Ask again. At 400 px Cancel is 44 px. |
| M7 list contradicts the refusal | **Resolved** | `19-refused-last-admin-*`: the list is read again, and "second admin" shows as Disabled behind the refusal. |
| M8 no done state | **Resolved** | `11-disabled-done-*`, `16-rotated-row-*`, `18-deleted-*`. A note under the row rather than in place of the button is a fair reading of the rule, since the button is a menu. |
| M9 review input inconsistent | **Resolved** | A fixed clock (15:00), fixed ids, and the expired key's last use is before its expiry. One leftover is listed as m-r2-4. |

All round-1 minors are fixed or recorded as the dispositions say. I checked m1, m2, m3, m6,
m7, m9 and m10 in the images, and m8 in `design-system/project/README.md` (Status marks,
"Ended things").

### B2: focus is lost after deleting any key except the last row (blocker, open)

Rubric: Keyboard. Running view at 1440 px: open a key's "Actions…", choose Delete…, type the
name and confirm. I sampled `document.activeElement` at 0, 50, 150, 400 and 1000 ms after
confirming.

| Case | Focus after 50 ms and later |
|---|---|
| "grafana 02" (row 4 of 10), confirmed with the mouse | the navigation's "Settings" link |
| "grafana 07" (row 9), confirmed with Enter | the navigation's "Settings" link |
| "on-call phone 03" (row 5), menu opened by keyboard, confirmed with the mouse | the navigation's "Settings" link |
| "on-call phone 08" (the last row), confirmed with Enter | "Actions for grafana 07" (correct) |

The e2e check (`app/e2e/keys.cjs`, the `delete` section) and the mutant
`focus-lost-after-delete` only delete the last row (`seed=2`, "grafana 02"). That is the one case
that works.

A likely cause, which I have not verified: the rows are rendered as `rows.map((k) => [<tr key=…>, note])`.
The outer arrays have no keys, so React matches them by position. Removing a middle row shifts
every later row, React rebuilds them, and the "Actions…" button that just took focus is
replaced.

Fix: render each key and its note in a keyed fragment (`<Fragment key={k.id}>`). Add a delete of
a middle row to the e2e check and to the mutant.

## New in round 2

### R2-M1: "Delete this key" in the secret dialog is one press, red, and next to Done (major)

Rubric: Hierarchy, plus the README's Space and shape rule that a slip must never reach a
destructive action. Images: `08-secret-*`, `09-secret-leave-*`. Running view at 400 px.

- Until the tick is given, Done is disabled. That leaves the red "Delete this key" as the
  strongest thing in a dialog whose job is to get the secret saved. In greyscale it is the
  darkest block, well above Copy key.
- One press deletes the key, with no confirmation and no undo.
- At 400 px with a key that can read, the actions wrap. Red "Delete this key" sits alone at
  y 487, and "Done" sits directly under it at y 539, both at the right edge. The hit areas do not
  overlap, but a thumb aimed at Done that lands one row high deletes the key.

This follows my own round-1 m4, which suggested "the red tone or a confirm". Red without a
confirmation made it worse. Any one of these fixes it:

- Make it quiet again and confirm in place: a first press changes it to "Delete ingest-eu?"
  with a red "Delete" next to Cancel.
- Put it at the start of the actions row, away from Done, so a wrap never stacks it above Done.

### What else is new (checked, no finding)

- **"Its secret was not confirmed saved"** (`10-unsaved-row-*`): accurate. The running view
  shows it after leaving through a reload. It is kept in this tab only and holds the id only.
  It names the state but not the next step; see m-r2-1.
- **The outcome with undo under the row** (`11-*`, `21-*`): it says what is now true, who did
  it and when, and offers the opposite action, which takes focus. At 400 px Enable measures
  44 px.
- **The top-layer row menu:** see B3 above. At 400 px with a coarse pointer it is the sheet.
  The sheet names its key ("grafana 02"), is left-aligned, and its rows are 44 px.
- **Cancel and the 60 s stop:** see M6 above. Both are measured, and the messages tell
  "you cancelled" apart from "timed out".
- **Back blocked, reload asked about, two Escapes:** see M2 above. I did not test an Android
  back gesture (a close request) on a device. The `Modal` reopen path covers it in code but is
  not exercised here.
- **"Make a daily key…"** (`24-empty-*`): shown only when no enabled key without admin can
  read. In the running view it appears once "read key" is disabled. It opens the create dialog
  named "daily" with read, dashboards:read, monitors:read and monitors:ack. Escape returns focus
  to the button.
- **Tokens:** `node design-system/tools/check.mjs --no-render app/src/keys` reports 759/759
  contrast and structure checks passing and 0 literal values. The `639px` and `1199px` in
  `keys.css` match the system's own conditions in `components.css`.

### Minors

- **m-r2-1.** The unsaved-row words name the state only: "Its secret was not confirmed saved".
  Add the way out: ". Rotate it to get a new secret." (`10-unsaved-row-*`).
- **m-r2-2.** The caption says "by the hour", but the column shows "1 min ago". If "by the
  hour" means "reported hourly, so up to an hour behind", say that. As written it reads like a
  claim about the column's precision (`01-list-*`).
- **m-r2-3.** After a refusal that will keep happening until something else changes, such as
  the last admin key, the refused dialog still offers the red "Disable key" as a retry
  (`19-refused-last-admin-*`). Offer Cancel, or "Make an admin key…", instead.
- **m-r2-4.** The fixed id sequence gives three different keys the same public part,
  `viz_8HYIpHGllpaKSBgC`: "ingest-eu" in `10-*`, the rotated "collector 01" in `16-*`, and
  "second admin" in `19-*`. Someone comparing images would take them for one key.
- **m-r2-5.** `11-disabled-done-light-1440` shows the pointer resting on "on-call phone 03",
  and `16-rotated-row-light-1440` the note row in a grey band. Round 1's rule is the same state
  in every image of a pair, and here the pointer position differs between images. If the band
  is the row hover applied to a note row, the note row should not take the row hover.
- **m-r2-6.** `24-empty-*` has two pieces of advice one after the other: the "only key"
  paragraph and the daily-key notice. They could be one. The daily-key notice uses the
  `status-info` mark, which is meant for state that needs attention, not advice.
- **m-r2-7.** Lost-answer notes read "The answer was lost: The keys service did not answer."
  (`20-*`, `21-*`). The capital after the colon is wrong, and the two halves say the same
  thing. "The keys service did not answer." alone is enough.

## Image weight

The 108 PNGs come to 5.34 MB (49 KB each on average), against a 4 MB target. They are already
palette PNGs at full compression: re-encoding a sample of 12 saved 0.2%. The count follows from
the rubric (26 states, both themes, two widths). Earlier reviews in this directory are 5.9 to
17 MB. **The trade is acceptable.** The ways to get under 4 MB lose evidence: dropping states,
or taking one theme at one width for the dialog-only states. I would keep the set. If the
target is firm, the cheapest cut is the 400 px dark copies of `12`, `13`, `14` and `17`, where
the dialog is the only change from light.

## What I checked and how

- I looked at all 108 images. For `01`, `04`, `05`, `08`, `09`, `10`, `11`, `13`, `16`, `17`,
  `18`, `19`, `20`, `21`, `22`, `23`, `24`, `25` and `26` I studied at least one light and one
  dark image and both widths. The rest I checked against their state.
- I read `app/src/keys/KeysSection.tsx`, `model.ts` and `keys.css` at bc90905.
- I ran the worktree's app (vite dev with its own cache directory, 127.0.0.1) against the mock
  (`--admin-token`, seeded with `seed=8`, and `reset=1` for the daily-key case). I drove it
  with Playwright, one job per lock: a desktop pass at 1440 px, a phone pass at 400 x 800 dark
  with `hasTouch` and `isMobile` (`(pointer: coarse)` matched, no sideways scroll), and a
  delete-focus pass with four cases. Results are quoted above. The scripts and screenshots are
  in my scratch area, not in the tree.
- Artefacts in the touch measurement that I did not count: "New key…" measured 94 x 35 px only
  while partly scrolled off the top of the screen, and a row's "Actions…" was covered while the
  sheet was open over it.
- Not checked this round: speed (the author's figures were not re-measured), 200% zoom,
  reduced motion, screen-reader output, and the Android back gesture on a real device.
- I stopped both servers and removed the `app/node_modules` link I added to run them. Only this
  file is new in the worktree.

## Dispositions (author, 2026-12-05, round 3)

Written by the author after this review. Sixteen states were re-taken with `app/e2e/keys-shots.cjs`:
`01`, `02`, `04`, `08`, the new `08b`, `09`, `10`, `11`, `15`, `16`, `17`, `18`, `19`, `20`, `21` and
`24`, in both themes at 1440 and 400 px, under the same fixed clock (2026-12-04 15:00 UTC). The others
are round 2's. `images.json` marks the re-taken ones (`"retaken": "round 3"`).

| Finding | Disposition | Image, test |
|---|---|---|
| **B2** (focus lost after deleting any row but the last) | **Fixed: your diagnosis was right.** Each key and its note are now one keyed `Fragment`. The unkeyed `[tr, note]` pairs were matched by position, so a delete rebuilt every later row and dropped the focus just given to the next "Actions…". e2e `delete` now also deletes row 4 of 10 ("grafana 02", by mouse), row 2 ("read key", the first row that can be deleted, by Enter) and a middle row by Enter. Each samples the focus at 150, 400 and 1000 ms after the dialog closes, and needs the next row's "Actions…" every time. The first row is the owner key, which the last-admin rule keeps, so it cannot be deleted. | `18-deleted-*` (row 4 of 10: focus is on "on-call phone 03"'s Actions…; no ring is drawn because the delete was confirmed with the mouse, `:focus-visible`); e2e `delete` 3 new checks; mutant `unkeyed-row-pairs` (the keys removed) |
| **R2-M1** (one-press red "Delete this key" above Done) | **Fixed, with both of your fixes.** "Delete this key…" is quiet (no red) and first in the action row, at its start, away from Done. A press confirms in place: "Delete “ingest-eu”?" with "Keep it" (focused) and a red "Delete". Nothing is sent until Delete. Keep it goes back. | `08-secret-*`, `08b-secret-delete-confirm-*`; e2e `create` (placement, one press sends nothing, focus on Keep it, Keep it goes back, then Delete deletes); mutant `secret-delete-one-press` |
| m-r2-1 (unsaved row: no way out) | **Fixed.** "Its secret was not confirmed saved: rotate it to get a new one". | `10-unsaved-row-*` |
| m-r2-2 ("by the hour") | **Fixed.** "Last data use is what the data path reports, which it does hourly, so it can be up to an hour behind; …" | `01-list-*`, `24-empty-*`; e2e `list` |
| m-r2-3 (a refusal that will recur offers the red retry) | **Fixed.** After a `last-admin-key` refusal, the disable and delete dialogs offer Cancel alone. | `19-refused-last-admin-*`; e2e `refused`; mutant `refusal-retry-offered` |
| m-r2-4 (three keys with one public part) | **Fixed.** In fixed mode the mock derives a new key's id, public part and secret from its name and how many times that name was minted. "ingest-eu", the rotated "collector 01" and "second admin" now differ, and one key shows the same public part in every image of it. | `10-*`, `16-*`, `19-*` |
| m-r2-5 (the pointer and the grey note band) | **Fixed, both parts.** The images are taken with the pointer moved off the content, and a note row no longer takes the row hover (`keys.css`). | `11-disabled-done-*`, `16-rotated-row-*` |
| m-r2-6 (two pieces of advice; `status-info` for advice) | **Disposition: not changed this round.** Merging them changes `24-empty` and the daily-key flow's wording, which this round does not otherwise touch. The `status-info` mark matches how Settings' other notices use it today. Left for the next change to that screen. | `24-empty-*` (re-taken for the caption only) |
| m-r2-7 ("The answer was lost: The keys service did not answer.") | **Fixed.** When the client's message already says the service did not answer, it is said alone. Otherwise "The answer was lost: <message>" continues in lower case. | `20-write-failed-*`, `21-write-lost-*`; e2e `failed`, `lost` |
| Image weight (5.34 MB, accepted) | **Kept.** The set is 112 images and 5.5 MB with `08b`. | — |

Also in this round, from the security re-review (`design/reviews/d83-keys-r2.md`), visible here:
- **N-1.** The last admin key's menu now says why in terms of a key with no expiry, and names the expiring admin keys that do not count (`04-last-admin-*`).
- **N-4.** An admin key whose secret never reached the page does not stand in for this tab's key.
- **N-5.** Notes after a re-read say when the list was read (`20`, `21`).

`node design-system/tools/check.mjs app/src/keys`: 759 of 759 contrast and structure checks pass,
and there are 0 literal values. Speed: **not re-measured in round 3**. The measured paths (the list's
first paint, Create, the secret's paint) are not changed except that rows are now keyed fragments.
That this costs nothing measurable is reasoned, not measured.
