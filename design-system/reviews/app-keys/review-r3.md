# Design review, round 3: keys in Settings

The reviewer is the same as in rounds 1 and 2. This round reviews head aa322a5.

I formed the view below from the re-taken images and the running view, and only then read the
round-3 dispositions at the end of `review-r2.md`.

## Verdict: reject, on one small item

Both round-2 items are resolved:

- **B2** (focus lost after a delete) is fixed in every case I tried.
- **R2-M1** (the one-press red delete in the secret dialog) is fixed as asked.

The fix for R2-M1 brings in one new keyboard failure of the same kind as B2. After "Keep it",
focus falls to the document body. Under the rubric (Keyboard) that is a blocker.

The fix is one line: focus "Delete this key…" again when "Keep it" is pressed, the same way
"Delete this key…" already focuses "Keep it". It needs no new images. A second review can be a
single keyboard check.

## Round-2 items

| Item | Status | Evidence (running view, 1440 px unless stated) |
|---|---|---|
| **B2** focus after delete | **Resolved** | After each delete I sampled focus at 50, 150, 400 and 1000 ms. Every time it was on the next row's "Actions…", and the next Tab went to the row after it. Cases tried: row 2 "read key" (the first row that can be deleted) by mouse and by Enter; row 4 "grafana 02" by mouse; row 5 "on-call phone 03" with the menu opened by keyboard and confirmed by mouse; row 9 "grafana 07" by Enter. Deleting the last row puts focus on the row before it. |
| **R2-M1** delete in the secret dialog | **Resolved** | `08-secret-*` and `08b-secret-delete-confirm-*`. "Delete this key…" is quiet and first in the action row. One press asks "Delete “ingest-eu”?" with "Keep it" focused and a red "Delete", and sends nothing. |
| **R2-M1** at 400 px, coarse pointer | **Resolved** | "Delete this key…" sits alone on the first row of the actions (x 40–170), on the left. Done is on the next row at the right (x 299–360), so a slip from Done no longer reaches it. While asking, "Keep it" and "Delete" take that first row. Every hit area measures at least 44 px with nothing covered, both at rest and while asking. |

## New finding

### R3-B1: after "Keep it", focus is lost (blocker, Keyboard)

Running view: in the secret dialog, focus "Delete this key…" and press Enter. Focus goes to
"Keep it", which is correct. Press Enter on "Keep it". The ask row goes away and
`document.activeElement` is the `body`.

The dialog is modal, so the next Tab enters it again at its first control ("Reveal"). The
person still loses their place, no ring is drawn anywhere, and a screen reader announces
nothing. Pressing Escape while asking does nothing; the ask stays open with focus on "Keep it".

Fix:

- In `KeysSection.tsx`, the "Keep it" `onClick` should focus `secret-discard-ask` once it is
  drawn again.
- Optionally, Escape while asking could act as "Keep it".
- Add the focus check to e2e `create`. It already checks that "Keep it goes back", but not
  where focus goes.

## Also new this round (checked)

- **The last admin key's menu**, with another admin key that expires: I made "temp admin"
  with 30 days. The owner's menu names it and when it ends ("“temp admin” expires (4 Jan 2027
  07:02), so it does not count."), and the owner row still says "The last admin key". This is
  correct and consistent.
- **Notes after a re-read** say when the list was read: `21-write-lost-*` reads "The list read
  again at 15:00 shows it done.". The m-r2-7 wording is fixed.
- **Round-2 minors.** m-r2-1, m-r2-2, m-r2-3, m-r2-4, m-r2-5 and m-r2-7 are fixed. I checked
  them in `10`, `01`, `19`, `16` and `21` and in the caption text. m-r2-6 is deferred with a
  reason; I accept that.
- **Images.** There are 112 images, 5.6 MB on disk. I accept that, as in round 2.

## Minors

- **m-r3-1.** The last admin key's note has a grammar slip: "admin keys that expire would
  leave nobody able to manage it once they had" (`04-last-admin-*`). Write "once they
  expired".
- **m-r3-2.** Speed was not re-measured in round 3. The author says so and reasons that keyed
  fragments cost nothing measurable. That is acceptable for this change, but it is reasoned,
  not measured.

## What I checked and how

- **Images.** I looked at the 16 re-taken states, including `04-last-admin`, `08-secret`,
  `08b`, `21-write-lost` and `01-list`, in both themes and at both widths where the change
  shows.
- **Code.** I read the round-3 diff of `app/src/keys/KeysSection.tsx`.
- **Running view.** I ran the worktree's app (vite dev with its own cache directory, on
  127.0.0.1) against the mock, which was seeded and reset for each case. I drove it with
  Playwright in one job under the machine lock: the six delete cases at 1440 px, the
  last-admin menu with an expiring admin key, the secret dialog's ask flow by keyboard, and
  the secret dialog at 400 x 800 in the dark theme with a coarse pointer (`hasTouch` and
  `isMobile`; `(pointer: coarse)` matched), measured with the e2e suite's `hitAreas`.
- **Not checked.** Speed, 200% zoom, and screen-reader output.
- **Cleanup.** Both servers are stopped, and the `app/node_modules` link I added to run them
  is removed. The scripts are in my scratch area. Only this file is new in the worktree.
