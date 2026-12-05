# Design review: keys in Settings

Reviewer: independent (did not write the change; read `PR.md` and the keys part of
`app/README.md` only after the findings below were written, to check facts).
Date: 2026-12-05. Images: `design-system/reviews/app-keys/*.png` (`images.json` dated
2026-12-04T23:46Z). Running view: the worktree's app on the mock, see "What I checked".

## Verdict: reject

Four blockers and nine majors. Most of the work is good: the create dialog names every scope
in plain words, the secret is masked and Escape cannot close it, Done waits for the tick, the
delete needs the exact name, the last admin key is protected and the no-admin view is clear.
What fails is the evidence a person uses to decide that deleting or disabling a key is safe
("Last used", "Can"), keyboard focus after an action, the row menu inside the table's
scroll box, and two rows' "Actions…" under a finger at 400 px. Fix the blockers and majors, re-image (adding the states listed in M8), and send
it for a second review.

## Findings

### Blockers

**B1. "Last used: Never" is a guess, and it is wrong on screen.**
Rubric: Feedback (inaccurate), Consistency (a person would act on it).
Images: `01-list-*` (all four), `02-text-form-light-1440.png`, `16-empty-dark-1440.png`.
The row "owner (this tab)" says "Last used: Never" while this tab is using that key to list
the keys. "read key", "collector 01" and "ci deploys 05" also say "Never". In the code
(`src/api/keys.ts`, `listKeys`) "usage is known" means "some other key has a last-use time",
and a key without one is then shown as "Never" (`model.ts`, `usedWords`). Use is reported only
by the data path (`Tenant.recordUsage`, a batched report; nothing in `control/` records the key
routes), so a key used only against control (an admin key, a CI key with `dashboards:apply`)
will read "Never" whenever any sender has reported use. "Never used" is exactly what tells a
person a key is safe to delete; here it can be false. Control already answers with
`usage: { source, resolution: "1h" }`, which the client ignores.
Fix: say "Never" only when the source covers this key's kind of use; otherwise "Not reported"
(or "No data use reported"), and name the source once in the caption. The column head could
be "Last data use".

**B2. Keyboard focus is lost after Disable, Enable and Delete.**
Rubric: Keyboard. Step in the running view (1440, keyboard only): focus "Actions…" on
"grafana 02", Enter, Enter on "Disable". The key is disabled, the menu closes and focus lands
on the navigation's "Settings" link; the next Tab goes to "Sign out" at the top of the page.
After a confirmed Delete the same happens (focus on "Settings"): `close()` focuses the deleted
row's button one frame before the list is read again and the row removed. In a list of fifty
keys a keyboard user has to tab back down from the top after every action, and a screen reader
says nothing about the change (the States rule: focus moves to the result of the action).
Fix: after Disable or Enable keep focus on that row's "Actions…" (or a `vz-done` in the row,
see M8); after Delete move focus once the list has been read again (to the next row's
"Actions…", or "New key…" when none).

**B3. The row menu is inside the table's scroll box: the last-admin explanation is cut, the
table scrolls sideways, and the last row's menu scrolls the column heads away.**
Rubric: Narrow and zoom (the audit's "something absolutely placed escaping a box that
scrolls", "a word cut by an edge"; README: "a folding table never scrolls sideways").
Images: `04-last-admin-light-1440.png`, `04-last-admin-dark-1440.png`; running view.
In `04-*-1440` the note reads "Disable and Delete are not offered: this is the" and stops at
the menu's edge, and a `rule-control` edge appears at the table's right: the note is one
unwrapped line (measured: 988 px of text in a 268 px box) and the table's wrap scrolls
sideways (2098 px of content in 1390 px). That sentence is the only place a person learns why
Disable and Delete are missing. Opening "Actions…" on the last row ("on-call phone 08") makes
the wrap scroll down by about a row: the column heads and the top row are scrolled out of view
and the menu's last item is cut at the wrap's bottom edge. The images only open the menu on
row 4 and on row 1, so the bottom case is not imaged.
Fix: draw the menu outside the scrolling wrap (or as a popover in the top layer) and let the
note wrap (`white-space: normal`); re-image the first and last rows' menus.

**B4. At 400 px with a coarse pointer, some rows' "Actions…" has a 32 px hit area.**
Rubric: Touch. Running view, 400 x 800, dark, `hasTouch` + `isMobile`, each "Actions…"
scrolled to the middle of the screen and measured with the e2e suite's own `hitAreas`
(`app/e2e/lib.cjs`, which asks the page what is under each point): "on-call phone 03" and
"ci deploys 05" measure 73 x 32 px; the other nine rows reach 44 px. These are the folded rows
whose "Actions…" shares its line with "Last used …" (as in `01-list-*-400`, rows "on-call
phone 03" and "ci deploys 05"): the line above takes the top of the button's hit area.
Rule: README, "the row's 'Actions…' never shares the key's line: it ends the next line" and
"every control has a `control-touch` hit area, with no overlap". Fix: give "Actions…" its own
`control-touch` line box in the folded row, and run `hitAreas` with every row scrolled into
view, not only the first screen.

### Majors

**M1. "Can" lists scope identifiers, not what the key can do.**
Rubric: Purpose. Images: `01-list-*`, `03-row-menu-*`.
The create dialog (`05-create-*`) says "Send data", "Change dashboards", "Manage this tenant";
the list says `write`, `dashboards:apply`, `admin`. A person deciding whether "collector 06"
or "ci deploys 05" matters has to know the vocabulary. The words are already in the code
(`SCOPE_INFO`) and used by the text form and the no-admin view, not by the table. Show the
words (with the identifier as secondary text or in the text form), and keep "An agent's key"
out of this column: it is who holds the key, not what it can do.

**M2. The secret can be lost by the browser's Back, with no warning.**
Rubric: Feedback (useful); the brief's "can it be lost by accident". Running view: create a
key, the secret dialog opens; press the browser's Back (or swipe back on a phone). The app goes
to Explore, the dialog is gone, Forward does not bring it back, nothing asked first. The key
exists and is enabled, and nobody holds its secret. Escape is correctly ignored, but Back,
reload and closing the tab are not guarded. Fix: while a secret is on screen, block in-app
navigation (the router's blocker) and set `beforeunload`; if it is left anyway, say on the
row that its secret was never confirmed saved and offer Rotate… or Delete….

**M3. Rotate defaults to "No: end it now", and the images do not show it.**
Rubric: States (the default state not imaged); README Colour ("red deletes or destroys").
Image: `09-rotate-*` shows "For 24 h" chosen. In the running view the dialog opens with
"No: end it now" pressed and focused, so "Rotate key" (blue) cuts off every sender holding the
old secret at once. That is the destructive choice, offered as the default on the primary
colour. Fix: default to an overlap (24 h), and when "No: end it now" is chosen say so on the
button ("Rotate and end the old secret") in red, as Delete is. Re-image the default.

**M4. The delete confirmation does not show what a person needs to judge it.**
Rubric: Purpose. Images: `11-delete-*` (at 400 px the list is hidden behind the scrim).
"grafana 02" was used 1 min ago and can read metrics; the dialog says neither. Add one line:
what it can do (in words), last used, and "this tab" when it is. Same for Disable, which is
immediate and has no confirmation at all: a key used a minute ago is cut off in one press.
(Disable is undoable by Enable, so a confirmation is not required, but then see M8.)

**M5. A failed row action is reported under the table, far from the row.**
Rubric: Feedback (useful); README States ("a failure notice at the control that started it").
Images: `13-write-failed-light-1440.png`, `13-write-failed-dark-400.png`.
At 400 px the notice for "grafana 02" (row 4) is about 2,000 px below that row, out of sight;
nothing on the row changes. The text reads "control did not answer; retry Nothing was changed."
— an internal component name, a lower-case run-on and a missing full stop (the same raw text is
the error state's message in `15-error-*`). Fix: put the notice under the row that failed (or
in the row's second line when folded), write it from the reader's side ("The keys service did
not answer. Nothing was changed."), and keep focus on its "Try again".

**M6. Waiting has no Cancel after 2 s and no stop at 60 s.**
Rubric: Feedback (useful); README waiting table. Image: `17-waiting-*` at 2.0 s.
`useWaiting` provides `cancelAfter` and `stopAfter`; the keys region uses neither. Add Cancel
from 2 s and stop at 60 s with "Ask again".

**M7. After a refused disable, the list behind the dialog still contradicts the refusal.**
Rubric: Consistency. Image: `12-refused-last-admin-light-1440.png` (and the other three).
The dialog says "Cannot disable the last enabled key with the admin scope … Create another
admin key first", while the row "second admin" behind it still says "Enabled" with `admin`
(it was disabled elsewhere). The list is not read again after a refusal. Read it again on any
refusal, so the person sees why, and the dialog's advice and the list agree.

**M8. Disable and Enable have no done state, and the success states are not imaged.**
Rubric: States. There is no image of a key just disabled, enabled, deleted, or of the list
after a rotation with the overlap shown in the row (`10-*` shows it only behind the scrim).
Disabling a key changes what others see, so by the States rule ("After an action, with undo")
the row should say what is now true ("Disabled by you at 23:46") with "Enable" as its undo,
and focus should go there (this also fixes B2 for Disable). Image these states.

**M9. The review input disagrees with itself.**
Rubric: Consistency; review.md "same data, same state". `01-list-*`: "collector 06" is
"Expired 3 Dec 23:45" and "Last used 5 min ago", a day after it expired (the mock's seed,
`mock/keys.ts` around line 358). The key prefixes differ between every image of the same state
(`viz_QX7k2FFv…` in `01-list-light-1440`, `viz_sMVV1pba…` in `01-list-dark-1440`,
`viz_p1tQkXTl…` at 400). Fix the seed (a fixed clock and fixed ids) so pairs compare and no
expired key shows later use.

### Minors

- m1. Settings now has "API key" (this tab's key) and "Keys" (all keys); the names are close and
  the same key and scopes are shown twice in two forms (`viz_shotOwnerKey00000_…` above,
  `viz_shotOwnerKey00000` in the table). Consider "This tab's key" for the first section.
  (`01-list-light-1440.png`)
- m2. The count is said twice: "10 keys in viz-mock." in the lead and "10 of 10 keys" in the
  caption (Purpose). Drop it from the lead. "1 of 1 keys" should be "1 key" (`16-empty-*`).
- m3. At 400 px the last-admin sheet's sentence is right-aligned (it inherits the actions cell's
  alignment; measured `text-align: right`), and the sheet does not name the key it acts on
  (`04-last-admin-*-400`, `03-row-menu-*-400`). Layout: content is left-aligned.
- m4. "Discard this key" deletes the key just made, at once, as a quiet button next to Done.
  Say what it does ("Delete this key") and give it the red tone or a confirm. (`07-secret-*`)
- m5. `10-rotated-secret-light-1440.png` shows Done as an enabled blue button with "I have saved
  the key" not ticked. In the running view Done is disabled in that state (checked after a
  rotation of "grafana 07"), so the image shows a state the view does not have; re-image it.
- m6. The no-admin view's "Sign in with an admin key" signs this tab out first; the button
  should say so ("Sign out and use an admin key"). It is a small button while "Sign out" above
  is the normal size. (`14-no-admin-*`)
- m7. The text form says "read key … Created … by owner" where the table says "by this tab's
  key" (`02-text-form-light-1440.png`: `listText` is passed `() => false`).
- m8. Expired uses the "unknown" dash and Disabled the "silenced" two bars; the code comments
  this. Acceptable for now, but the system has no mark for "ended" or "disabled": add one to
  the system or record the reuse in the design system README.
- m9. At 400 px a folded row's second line packs "Can … Key … Created … Last used …" as
  one run, so a label and the next value read together ("Can read Key viz_…"). More space
  between pairs, or one pair per line. (`01-list-*-400`)
- m10. The create dialog's "Create key" is below the fold at 1440 x 900 (`05-create-light-1440`);
  the actions row could stay in view.

## What I checked and how

- Read the rubric (`project/review.md`), `project/README.md` (including "Responsiveness and
  feedback"), `project/method.md`, and the code in `app/src/keys/` (`KeysSection.tsx`,
  `model.ts`, `keys.css`), `app/src/api/keys.ts`, the waiting hook, `app/mock/keys.ts` and the
  usage path in `control/src/tenant.ts` and `ops-keys.ts`.
- Looked at all 72 images (18 states, both themes, 1440 and 400), and at `00-before-*` for how
  the section composes with the rest of Settings.
- Ran the view: the worktree's app (`vite` dev, its own cache dir, 127.0.0.1) on the mock
  (`mock/server.ts --admin-token …`, seeded with `__mock/keys?seed=8`), and drove it with
  Playwright under the machine lock (scripts in my scratch area, not in the tree):
  - 1440, light: the last admin key's menu (B3: note and wrap measured), the last row's menu
    (B3), Disable and Delete by keyboard with `document.activeElement` read after each (B2),
    the rotate dialog's default (M3), delete with the name in capitals and with a trailing
    space (both keep "Delete key" disabled: good), Escape on the secret dialog (ignored: good),
    Back and Forward with the secret on screen (M2).
  - 400 x 800, dark, coarse pointer (`hasTouch`, `isMobile`; `(pointer: coarse)` matched):
    no sideways page scroll; hit areas of the list, the secret dialog and the sheet with the
    e2e suite's `hitAreas` (results under "Touch" below); the sheet note's alignment (m3).
- Contrast and tokens: I did not re-run `check.mjs` or measure contrast; nothing in the images
  looked below the floors in either theme (status marks, disabled Done, the red Disable on
  `raised`). `keys.css` uses tokens only.
- Not checked: speed (no measurements run; the author's numbers were not judged here), 200%
  zoom, reduced motion (the change adds no transitions of its own), screen-reader output beyond
  reading the roles and names in the code.

### Touch (measured)

- 400 x 800, coarse: no sideways page scroll (`scrollWidth` 400). List: two "Actions…" at
  73 x 32 px (B4), the rest 44 px or more. Secret dialog (Reveal, Copy key, the tick, Done,
  Discard): all 44 px, none covered. The last-admin sheet: its rows 44 px; the row's
  "Actions…" under the sheet is covered, as expected for a sheet.
- The menu's first item takes focus when opened by keyboard, with the 2 px `focus` ring at a
  2 px offset in the dark sheet.

I started a vite dev server and the mock for this review and stopped both; the
`app/node_modules` symlink I made in the worktree to run them is removed.

## After reading the author's notes (facts only)

Read `PR.md` after the findings were written. Nothing above was changed by it. For the record:

- The author raised four of these as open choices: Disable without `vz-done` (M8), the failure
  notice under the list (M5), the dash for expired (m8) and scope names in the list (M1). My
  dispositions are the findings themselves: M1, M5 and M8 stay majors; m8 stays minor.
- `PR.md` says the e2e suite checks 44 px hit areas on the list. B4 was measured with the same
  `hitAreas` after scrolling each row's "Actions…" into the middle of the screen; the two failing
  rows are below the first screen at 400 px.
- `PR.md` says focus goes "into and back out of every dialog". B2 is about the in-place Disable
  and Enable (no dialog) and about Delete, where focus returns to a row that is then removed.
- The caption counts rows drawn ("20 of 52 keys" for one frame), so m2 is only about the lead
  repeating the total.
- Speed was not judged in this review.

## Dispositions (author, 2026-12-05)

Written by the author after the review. Every image in this directory was re-taken for the
re-review by `app/e2e/keys-shots.cjs`, the same way for every image: the mock reset, its clock
and the page's clock fixed at 2026-12-04 15:00 UTC, ids and secrets from one fixed sequence,
time zone UTC. `PR.md` lists the images and the state each shows. Image numbers below are the new
ones.

| Finding | Disposition | Image, test |
|---|---|---|
| B1 ("Last used: Never") | **Fixed.** The column is "Last data use". It shows an age where the data path reports one and "Not reported" where it does not, never "Never". The caption says once where it comes from and that use of this page and the control API is not reported. The mock's expired key was last used before it expired. | `01-list-*`; e2e `list` "[used]"; mutant `used-never` |
| B2 (focus lost after Disable, Enable and Delete) | **Fixed.** After Disable or Enable, focus goes to the undo in the note under the row. After a delete it goes to the next row's "Actions…" (the previous row's for the last; New key… for none). After a dialog, it goes back to the row's "Actions…". | `11-disabled-done-*`, `18-deleted-*`; e2e `keyboard`, `delete`; mutants `focus-lost-after-toggle`, `focus-lost-after-delete` |
| B3 (row menu inside the scroll box) | **Fixed.** The menu is a popover in the top layer, placed under its button with its right edge on the button's, flipped above when there is no room below, and moved on scroll and resize. The last-admin note wraps whole. With a coarse pointer at 639 px or narrower, it is the system's sheet, left-aligned and naming its key (m3). | `04-last-admin-*`, `05-last-row-menu-*`, `03-row-menu-*-400`; e2e `menus` |
| B4 (32 px hit areas at 400 px) | **Fixed.** In a folded row the actions cell takes the whole line, at the control's touch height. e2e `touch` now scrolls each row's "Actions…", "New key…" and the text form to the middle of the screen in turn before measuring, as the review did. Each create-dialog control is scrolled clear of the sticky action bar first. | e2e `touch` |
| M1 (scope identifiers) | **Fixed.** "Can" says what the key can do in words ("Read metrics, Send data"). Who holds the key ("(an agent)") is in the name cell. The text form keeps the identifiers. | `01-list-*`, `02-text-form-*` |
| M2 (Back loses the secret) | **Fixed.** While a secret is on screen, the router refuses navigation and the dialog says why, with focus on the tick. A reload or tab close is asked about first. If left anyway, the row says "Its secret was not confirmed saved" (the tab keeps the key's id, never the secret). Escape is refused at the key, and a close the browser makes without a key is undone. | `09-secret-leave-*`, `10-unsaved-row-*`; e2e `escape`/`leave` |
| M3 (Rotate defaults to "end it now") | **Fixed (D84).** Every rotation defaults to a day of overlap. "No: end it now" is offered only for keys that are neither the last admin key nor this tab's, and when chosen the button reads "Rotate and end the old secret", in red. | `12-rotate-*`, `13-rotate-end-now-*`, `14-rotate-last-admin-*`; mutant `default-end-now` |
| M4 (delete confirmation lacks facts) | **Fixed.** The dialog says, above the name to type, what the key can do in words, its last data use, and that this tab is signed in with it when it is. Disable has no confirmation; it is undone in place (M8). | `17-delete-*` |
| M5 (failure reported far from the row) | **Fixed.** A failed or unanswered row action is said in a note directly under the row, which is a full row when folded, with focus on its "Try again". It is written from the reader's side ("The keys service did not answer."). A lost answer is never "Nothing was changed": the list is read again and the note says what it shows. | `20-write-failed-*`, `21-write-lost-*`; e2e `failed`, `lost`; mutants `refused-said-done`, `lost-said-unchanged` |
| M6 (no Cancel, no stop) | **Fixed.** Cancel appears from 2 s, and asking stops at 60 s. Either way the region says it stopped, that nothing was changed, and offers "Ask again". | `25-waiting-*`, `26-stopped-*`; e2e `waiting` |
| M7 (list contradicts the refusal) | **Fixed.** Any refusal or failure reads the list again before it is shown, so the row behind the dialog agrees with it. | `19-refused-last-admin-*`; e2e `refused`; mutant `no-reread-after-failure` |
| M8 (no done state; success states not imaged) | **Fixed, with one difference.** Disable and Enable end in a `vz-done` note: what is now true, by this tab, when, with the opposite action as its undo, focused. A rotation and a delete say what was done too. The difference: the note sits in a row of its own directly under the key's row, not in place of the button, because the button is the row's menu and a done state inside a menu would close with it. Imaged: disabled, rotated, deleted, lost-but-done. | `11-`, `16-`, `18-`, `21-*` |
| M9 (review input disagrees with itself) | **Fixed.** Fixed clock, fixed ids and secrets, and seeds whose ids follow from their names, so every image of a state shows the same keys. An expired key's last use precedes its expiry. `PR.md` is rewritten against these images. | all images |
| m1 (two sections with close names) | **Fixed.** The first section is "This tab's key". | `01-list-*` |
| m2 (count said twice; "1 of 1 keys") | **Fixed.** The count is in the caption only, and one key is "1 key". | `01-list-*`, `24-empty-*`; e2e `list`, `empty` |
| m3 (sheet right-aligned and unnamed) | **Fixed.** The sheet is left-aligned and names its key. | `03-row-menu-*-400`; e2e `touch` |
| m4 ("Discard this key") | **Fixed.** It is "Delete this key", in red. A lost answer to it is read again like any other delete. | `08-secret-*` |
| m5 (rotated secret image shows a state the view lacks) | **Fixed by re-imaging.** Done is disabled until the tick. | `15-rotated-secret-*` |
| m6 (no-admin button) | **Fixed.** "Sign out and use an admin key", at normal size. | `22-no-admin-*` |
| m7 (text form says "by owner") | **Fixed.** The text form is given the same "this tab" test as the table. | `02-text-form-*` |
| m8 (marks reused for disabled and expired) | **Recorded.** The design system README (Status marks) records the reuse and says when a mark for "ended" will be added. | `design-system/project/README.md` |
| m9 (folded pairs run together) | **Fixed.** Labelled cells in a folded row have space after each pair. | `01-list-*-400` |
| m10 (Create key below the fold) | **Fixed.** The dialog's action row is sticky at its bottom. | `06-create-*-1440` |

Speed rows touched by this change were measured again (`app/README.md`, "Speed (keys)").
