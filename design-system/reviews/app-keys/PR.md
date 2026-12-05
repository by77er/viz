# app: keys in Settings (images for design review, round 7)

**Round 7 (2026-12-05, after `review-r5.md`, approve with changes):** `28-kv-refused` re-taken and
`28b-kv-refused-row` added (M5-1, m-r5-2). A create that KV refused no longer asks the person to save
a key that cannot be used: the dialog's title says it cannot be used, Delete is its main action, and
Close needs no tick. Once the dialog is closed, the row carries the failure note, with Delete…. The
words are now in the person's terms and say whom to tell. Same fixed clock and data. The branch now
includes `origin/main` (`861bd22`), so other views on this page may differ from main's newer code;
the keys images other than `28` and `28b` are unchanged in what they show.

**Round 6 (2026-12-05, after the round-5 speed misses on the phone):** `28-kv-refused` re-taken (the
notice's mark now sits beside its first line, as the floor banner's does). Two changes reach no
settled image: the list's first frame holds only the rows the window shows (one on an 800 px phone,
five at 1440 x 900), and the keys section renders after Settings' first paint. The final list and
page are the same, so the other images stand.

**Round 5 (2026-12-05, after `review-r4.md`, which rejected on speed alone):** `04-last-admin` re-taken
(m-r4-5), `27-floor` (m-r4-1, m-r4-2, m-r4-4) and `28-kv-refused` (D88) added, under the same fixed
clock and on the build both speed sessions measured. The rest are round 3's images. The dispositions
are at the end of `review-r4.md`. Round 3's status follows.


**Status: rejected on 2026-12-04 (`review.md`) and, narrowly, in round 2 (`review-r2.md`: B2 for a
middle row, R2-M1); fixed, and the 16 changed states re-imaged for a re-review.** Round 3 re-took
`01`, `02`, `04`, `08`, `08b` (new), `09`, `10`, `11`, `15`, `16`, `17`, `18`, `19`, `20`, `21` and `24`
under the same fixed clock. The rest are round 2's images: nothing they show changed. In round 3 the
pointer rests off the content, and the mock derives a new key's public part from its name (m-r2-4).
The dispositions for round 2 are at the end of `review-r2.md`. These are
the images of the web app's Keys section of Settings. This file says what is shown and how it was
made; it does not judge it. The finding-by-finding dispositions are at the end of `review.md`. What
the section does, what it leaves out, and how it was tested and measured is in `app/README.md`,
"Keys in Settings".

## What the change is

Settings (`/settings`, no new document path) gains a last section, **Keys**, for a key with the
`admin` scope (`app/src/keys/`, a chunk of its own, on control's key routes):

- **The table.** The tenant's keys as a folding table: name ("(this tab)", "(an agent)"), what it can
  do in words, the key's public part, created when and by whom, last data use (where reported), state,
  and "Actions…". A caption, and a text form.
- **New key…** (the page's one blue button): a dialog with the name, the scopes in plain words, who
  holds it and the expiry, with its action row kept in view.
- **The secret shown once** (the system's Secret, in a native modal dialog). Escape, Back and a
  reload cannot lose it silently.
- **A row's "Actions…" menu** (in the top layer; a sheet at 400 px with a coarse pointer):
  - Disable or Enable, in place, ending in a done note with its undo under the row;
  - Rotate…, a day of overlap by default; "end it now" is red, and is not offered for the last admin
    key or this tab's key;
  - Delete…, with what the key can do and its last use, and its name typed.

  The last admin key's menu offers Rotate… only, and says why.
- **Failures and lost answers** are said under the row, after the list is read again.
- **Without `admin`**: which key this is, what it can do, and what managing keys needs.
- **A daily key.** While this tab holds the only key that can read, an offer to make one without
  admin.

Components used:
- Section, Table (fold, `data-fold="wide"`, State kept), Status, Done (`vz-done`), Notice;
- Button, Menu (a popover; a sheet with a coarse pointer at 400 px), Dialog (native `<dialog>`,
  scrim), Field (input, checkbox, segmented), Secret;
- Empty, Progress line, Details (the text form).

**No new token or component.** The app's own stylesheet, `app/src/keys/keys.css`, uses tokens only:
- a scope's checkbox on the first line of its two-line label;
- the menu's popover reset;
- the folded row's actions line and pair spacing;
- the sticky dialog actions.

`node design-system/tools/check.mjs` on the changed files: no literal values; contrast 759 of 759.
Outside this directory, the only change under `design-system/` is one line in `project/README.md`
that records the reuse of marks for disabled and expired (finding m8).

## The person and the question

Whoever administers a tenant, often the person who has just deployed viz and signed in with the owner
key bootstrap printed (D83). The questions: which keys exist, what can each do, which one is mine,
and how do I make, retire or replace one without locking anyone out, least of all myself.

**Reading order** (the first three things the eye should reach):
1. the Keys heading and New key…;
2. the table's names with their state (which are disabled, expired, the last admin key, this tab's);
3. a row's "Actions…".

## The review input (the same in every image)

The development mock (`app/mock/keys.ts`), reset before each image, with its clock **and** the page's
clock fixed at **2026-12-04 15:00 UTC**, the time zone UTC, and the ids and secrets it mints drawn from
one fixed sequence (finding M9). Every image of a state therefore shows the same keys, ids, prefixes
and times.

The keys:
- the owner key (`admin`, `read`, `dashboards:read`, `monitors:read`, `monitors:ack`), signed in. It
  was made by the first admin key, as bootstrap leaves a tenant;
- a read-only key;
- eight seeded keys, three hours apart, whose ids and prefixes follow from their names:
  - collector (`write`), Grafana (`read`), an on-call phone, an incident agent's key, and a CI key
    (`dashboards:apply`);
  - one disabled, one expired (last used before it expired), one expiring in 30 days;
  - data use reported for some.

No text in these images was written by an agent. The banner at the top ("This is the development
mock") is the app's, not part of this change.

## The images

How they were made:
- `node app/e2e/keys-shots.cjs ../design-system/reviews/app-keys` wrote them from the built app on the
  mock.
- `python3 app/e2e/encode-review-images.py ../design-system/reviews/app-keys --flat` reduced them, with
  a palette that holds every token colour exactly.
- Each state is in both themes, at 1440 px (mouse) and at 400 px (touch emulation, coarse pointer):
  `<name>-light-1440.png`, `<name>-dark-1440.png`, `<name>-light-400.png`, `<name>-dark-400.png`.
- Page states are whole pages; dialog, menu and row states are the window as a person sees it.
- `images.json` lists them.

`00-before` is unchanged from round 1. It shows Settings built from `main` at 39468db, which has no
Keys section; its build was not kept, so it was not re-taken under the fixed clock. It is the only
image not made in this round.

| Name | What it shows |
|---|---|
| `00-before` | **Before**: Settings for the same owner key, without Keys (round 1's image) |
| `01-list` | **After**: the list, ten keys, oldest first; what each can do in words; last data use where reported; this tab's key, the last admin key, disabled, expired, expiring |
| `02-text-form` | The list with its text form open |
| `03-row-menu` | A key's "Actions…": Disable, Rotate…, Delete… (at 400 px a left-aligned sheet naming its key) |
| `04-last-admin` | The last admin key's menu: Rotate… only, and why, wrapped whole (re-taken in round 5: "once they expired") |
| `05-last-row-menu` | The last row's menu with its row at the bottom of the window: whole, in view, the table not scrolled |
| `06-create` | New key: name typed, scopes ticked, 90 days and when it stops; Create key in view |
| `07-create-refused` | Create refused by control (409 name-taken), in its words at the name |
| `08-secret` | The key shown once, masked; Done disabled; "Delete this key…" quiet, at the start of the action row |
| `08b-secret-delete-confirm` | "Delete this key…" pressed: "Delete “ingest-eu”?" in place, Keep it focused, a red Delete, away from Done |
| `09-secret-leave` | Back pressed with the secret on screen: refused, and why, focus on the tick |
| `10-unsaved-row` | After a reload (asked first): the row says its secret was not confirmed saved |
| `11-disabled-done` | Disable done: the note under the row, by this tab at 15:00, Enable focused |
| `12-rotate` | Rotate…: a day preselected, until when both secrets work |
| `13-rotate-end-now` | "No: end it now" chosen: "Rotate and end the old secret", red |
| `14-rotate-last-admin` | Rotating the last admin key (this tab's): no "end it now", and why |
| `15-rotated-secret` | The new secret after a rotation; Done disabled until the tick |
| `16-rotated-row` | After Done: the rotation said under the row, with when the old secret stops |
| `17-delete` | Delete…: what the key can do, its last data use, the name half typed, Delete key disabled |
| `18-deleted` | After deleting row 4 of 10 ("grafana 02"): said above the list; focus on the next row's "Actions…" ("on-call phone 03"). The delete was confirmed with the mouse, so no ring is drawn (`:focus-visible`); e2e `delete` checks the focus for a second after deletes of rows 2, 3 and 4 |
| `19-refused-last-admin` | Disabling this tab's key refused by control (409 last-admin-key) in its words; the list read again behind it; Cancel alone, since a retry would be refused the same way |
| `20-write-failed` | A disable the keys service did not answer, the list read again unchanged: said under the row, Try again focused |
| `21-write-lost` | A disable whose answer was lost but which was done: said under the row, from the list read again |
| `22-no-admin` | No permission: a key without admin; "Sign out and use an admin key" |
| `23-error` | Error: the list could not be read (502); Ask again |
| `24-empty` | Only this tab's key (right after bootstrap): "1 key", and the offer of a daily key |
| `25-waiting` | Waiting past 2 s: what is asked, the measured seconds, Cancel |
| `26-stopped` | Waiting cancelled: said, nothing changed, Ask again |
| `27-floor` | **Round 5.** A tenant from before D84 whose every admin key expires: the standing warning, a banner with its warn mark beside the first line (m-r4-1, m-r4-2) |
| `28-kv-refused` | **Round 5; re-taken in rounds 6 and 7** (round 7: M5-1, m-r5-2). A new key control could not publish for the data path (`kv: "refused"`, D88): the secret dialog says it does not work, why, and what to do |
| `28b-kv-refused-row` | **Round 7.** That dialog closed: the row says the key cannot be used, with Delete… focused (M5-1) |

## Presence test

| Element | The question it answers |
|---|---|
| "A key's secret is shown once…" | Why a secret cannot be shown again |
| New key… | How do I make one |
| Caption "N keys in <tenant>, oldest first. Last data use is…" | How many, in what order, and where last use comes from |
| Name, "(this tab)", "(an agent)" | Which key is which; which one am I using; who holds it |
| Can (in words) | What each key may do |
| Key (`viz_<keyId>`) | Which secret on a sender is this key (the part of a key that may be shown) |
| Created, by | Who made it and when |
| Last data use | Is it in use, where the data path reports it ("Not reported" otherwise) |
| State | Is it working; until when; is it the last admin key; was its secret saved |
| Actions… | What can be done to this key |
| The note under a row | What an action did, or why it did not, and the next step |
| Text form | The same facts as sentences |
| Daily key offer (only key that can read) | How to stop signing in with the owner key |

## Speed

**Round 6**, measured here by the session rule (every session in `app/README.md`, "Speed (keys)"),
on the final build: **every row is met**. Desktop in two sessions 38 minutes apart (`settingsShell` 91.0
and 66.0, `firstPaint` 74.8 and 72.4). Phone `settingsShell` 106.3 then 81.1, so a third session ran
(86.8): **met pooled, 91.5**; phone `firstPaint` 70.0, 63.9, 62.4. The phone's shell was slower than
`main`'s before the fix (pooled 113.9 against 93.9) because the keys section rendered in the page's
own render; it now renders after the first paint, and the branch is level with `main` (95.8 against
93.9 pooled; 3.0 and 7.3 behind, then 3.4 ahead, per session). `main` itself missed in one session
(103.0): a finding for the design system's speed work.

**Round 5**, measured here by the session rule, every session reported in `app/README.md`, "Speed
(keys)": desktop `firstPaint` (R4-B1) is **met**, 86.2 and 81.6 ms at p75 in two sessions 37 minutes
apart, after the first frame went to 8 rows at every width. On the phone, **`settingsShell` is not
met** (101.4, 110.8, and 112.1 in a third session) and **`firstPaint` is not met** pooled over three
sessions (75.9, 109.0, 107.5; pooled 102.1). No spinner or skeleton was added. Every other row is met.

Round 2, for the record:
Measured here, round 2: 4x CPU slowdown, Fast 4G, the built app on the mock with 52 keys, 20 runs per
layout. The table, the loads and the tuning steps are in `app/README.md`, "Speed (keys)".
- **Desktop** met every budget.
- **Phone**: 20 rows in the first frame missed `firstPaint`, at 104.7 ms (75th percentile) against
  100. The first frame now holds 8 rows when the table folds, and `firstPaint` is 72.7 ms (median 66.7, worst 93.8). Every phone row is now met.

## Keyboard, touch, screen reader

Checked by `app/e2e/keys.cjs` (105 checks, every one passing; see `app/README.md`):
- **Keyboard.** Every action works by keyboard alone. Focus goes to the outcome after Disable, Enable
  and Delete. Escape cancels every dialog except the secret; for the secret, two and three Escapes,
  Back and a reload are checked.
- **Touch.** Hit areas of 44 px with a coarse pointer, each control scrolled into view first: every
  row's "Actions…", the menu sheet, and the create and delete dialogs. No sideways scroll at 400 px.
- **axe-core.** No serious or critical violation on the list (both themes), the create dialog at
  400 px, the secret dialog (dark), the refusal, and the no-permission state.
