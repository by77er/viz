# app: keys in Settings (images for design review)

**Status: not reviewed.** These are the images of the web app's new Keys section of Settings, for
an independent design reviewer. This file says what is shown and how it was made; it does not judge
it. What the section does, what it leaves out, how it was tested and measured is in `app/README.md`,
"Keys in Settings".

## What the change is

Settings (`/settings`, no new document path) gains a last section, **Keys**, for a key with the
`admin` scope (`app/src/keys/`, a chunk of its own, on control's key routes):

- the tenant's keys as a folding table: name (with "(this tab)"), scopes, the key's public part,
  created when and by whom, last use, state, "Actions…"; a caption; a text form;
- **New key…** (the page's one blue button): a dialog with the name, the scopes in plain words, who
  holds it, the expiry;
- the **secret shown once** (the system's Secret component, in a native modal dialog);
- a row's **Actions…** menu: Disable or Enable (in place), Rotate… (a dialog with the overlap),
  Delete… (a dialog with the key's name typed); the **last admin key**'s menu offers Rotate… only and
  says why;
- for a key without `admin`: which key this is, what it can do, what managing keys needs.

Components used: Section, Table (fold, `data-fold="wide"`, State kept), Status, Button, Menu (row
actions; a sheet at 400 px with a coarse pointer), Dialog (native `<dialog>`, scrim), Field (input,
checkbox, segmented), Secret, Notice, Empty, Progress line, Details (text form). **No new token or
component.** One stylesheet of the app's own, `app/src/keys/keys.css`, three rules on tokens (a
scope's checkbox on the first line of its two-line label, as Changes does; the scopes' gap
`space-2`). `npm run check:tokens`: `contrast and structure: 759/759 checks pass`, `literal values: 0`.

Nothing under `design-system/` was changed except this directory.

## The person and the question

Whoever administers a tenant, often the person who has just deployed viz and signed in with the owner
key bootstrap printed (D83): which keys exist, what can each do, which one is mine, and how do I make,
retire or replace one without locking anyone out, least of all myself.

**Reading order** (the first three things the eye should reach): the Keys heading with "N keys in
<tenant>" and New key…; the table's names with their state (which are disabled, expired, the last
admin key, this tab's); a row's Actions….

## The review input

The development mock (`app/mock/keys.ts`), reset before each image: the owner key (`admin`, `read`,
`dashboards:read`, `monitors:read`, `monitors:ack`; made by the first admin key, as bootstrap leaves a
tenant) signed in, a read-only key, and eight keys seeded three hours apart ending now (a collector
with `write`, Grafana with `read`, an on-call phone, an incident agent's key, a CI key with
`dashboards:apply`; one disabled, one expired, one expiring in 30 days; last use known for some).
Times are relative to when the images were made, so ages and clock times differ from run to run; the
same image set uses one run. No text in these images was written by an agent. The banner at the top
("This is the development mock") is the app's, not part of this change.

## The images

`node app/e2e/keys-shots.cjs ../design-system/reviews/app-keys <app before>` wrote them from the
built app on the mock; `python3 app/e2e/encode-review-images.py ../design-system/reviews/app-keys
--flat` reduced them (a palette holding every token colour exactly). Each state is in both themes at
1440 px (mouse) and 400 px (touch emulation, coarse pointer): `<name>-light-1440.png`,
`<name>-dark-1440.png`, `<name>-light-400.png`, `<name>-dark-400.png`. Page states are whole pages;
dialog and menu states are the window as a person sees it. `images.json` lists them.

| Name | What it shows |
|---|---|
| `00-before` | **Before**: Settings for the same owner key, built from `main` at 39468db (no Keys section) |
| `01-list` | **After**: the list, ten keys, oldest first; this tab's key, the last admin key, disabled, expired, expiring |
| `02-text-form` | The list with its text form open |
| `03-row-menu` | A key's Actions…: Disable, Rotate…, Delete… |
| `04-last-admin` | The last admin key's menu: Rotate… only, and why Disable and Delete are not offered |
| `05-create` | New key: name typed, two scopes ticked, 90 days and when it stops |
| `06-create-refused` | Create refused by control (409 name-taken), in its words at the name |
| `07-secret` | The key shown once, masked; Done disabled |
| `08-secret-copied` | After Copy key and the tick: "Copied", Done enabled |
| `09-rotate` | Rotate…: keep the old secret 24 h, until when both work |
| `10-rotated-secret` | The new secret after a rotation, with when the old one stops |
| `11-delete` | Delete…: the name half typed, Delete key disabled |
| `12-refused-last-admin` | Disabling this tab's key refused by control (409 last-admin-key), in its words, in the dialog |
| `13-write-failed` | A failed disable (502 from the gateway): the notice under the list; the row unchanged |
| `14-no-admin` | No permission: a key without admin |
| `15-error` | Error: the list could not be read (502); Ask again |
| `16-empty` | Only this tab's key (right after bootstrap): one row and what to do next |
| `17-waiting` | Waiting over 400 ms: what is asked and the measured seconds (the mock delays 3 s) |

## Presence test

| Element | The question it answers |
|---|---|
| "N keys in <tenant>. A key's secret is shown once…" | How many keys, whose, and why a secret cannot be shown again |
| New key… | How do I make one |
| Caption "N of N keys, oldest first" | Am I seeing all of them, in what order |
| Name, "(this tab)" | Which key is which; which one am I using |
| Can (scopes) | What each key may do |
| Key (`viz_<keyId>`) | Which secret on a sender is this key (the part of a key that may be shown) |
| Created, by | Who made it and when |
| Last used | Is it in use (until control reports use: "Not reported", said in the caption) |
| State | Is it working; until when; is it the last admin key |
| Actions… | What can be done to this key |
| Text form | The same facts as sentences |
| "This is the tenant's only key…" (one key only) | What to do next after bootstrap |

## What the author asks the reviewer to look at

These are choices the system does not settle; each is recorded in `app/README.md`, "Not implemented
(keys)":

1. Disable has no `vz-done` with Undo: the row's state changes, and the menu then offers Enable.
2. A failed in-place action's notice sits under the list (naming the key), not under the row's
   Actions… (in the last cell it would widen the table).
3. An expired key's mark is the unknown dash: Status has no mark for "ended".
4. The list shows scopes by their names (mono), the create dialog by their meaning with the name.
5. The create dialog scrolls inside itself on both layouts (nine scopes).

## Speed

Measured here (this shared 4-core machine, Chromium headless shell, 4x CPU slowdown, Fast 4G 165 ms,
the built app on the mock with 52 keys; `node e2e/measure-keys.cjs [--phone] --runs 20`; one session
each, 2026-12-04 23:43 and 23:44 UTC; the 1-minute load at every run's start and end is in
`e2e/measurements/keys-desktop.json` and `keys-phone.json`: 1.03 to 1.19 desktop, 1.13 to 1.33 phone,
under the 4 cores, so every row is judged). 75th percentile (median, worst), ms:

| Row | Budget | Desktop 1440 | Phone 400, touch | State |
|---|---|---|---|---|
| Settings pressed in the navigation -> its page drawn (`settingsShell`) | 100 | 68.6 (64.7, 93.0) | 84.8 (77.0, 114.6) | met |
| The list's answer arrived -> its first screen of rows drawn (`firstPaint`) | 100 | 87.1 (82.6, 119.5) | 94.5 (85.4, 169.4) | met, with little margin on the phone |
| The list's answer arrived -> all 52 rows drawn (`listPaint`, the next frame) | context | 147.7 (141.9, 176.8) | 166.4 (151.5, 275.7) | context |
| Settings pressed -> all rows drawn (`settingsList`: the chunk, one round trip) | context | 677.9 (671.8, 706.6) | 705.9 (690.4, 824.4) | context |
| Create key pressed -> busy (`createBusy`) | 100 | 34.8 (29.0, 47.8) | 40.3 (39.8, 46.9) | met |
| Create key pressed -> the secret shown (`createShown`: one round trip) | context | 238.5 (232.2, 248.4) | 249.4 (246.0, 254.0) | context |
| The create's answer arrived -> the secret drawn (`secretPaint`) | 100 | 32.1 (30.7, 39.6) | 34.1 (32.9, 42.0) | met |
| Interaction to next paint, worst per run (`inp`) | 200 | 96 (88, 168) | 128 (120, 232) | met |

**Tuning, including what did not help enough.** The first build drew every row's menu, hidden, and set
the clock in an effect (a second render): 52 rows painted 124 to 126 ms after their answer (desktop,
two runs). Writing a menu only while it is open, and taking the clock from the answer's time, gave 97
to 111 ms (three runs). The rows reach the document about 35 to 45 ms after the answer; the rest is
style, layout and paint of a folding table of 52 rows. So the first 20 rows (more than a 900 px window
holds under the page's other sections) are drawn in the answer's first frame and the rest in the next,
the caption counting the rows drawn ("20 of 52 keys" for that one frame). That is the build measured
above. No before: the view is new.

## Keyboard, touch, screen reader

Checked by `app/e2e/keys.cjs` (70 checks, every one passing; see `app/README.md`): every action by
keyboard alone, focus into and back out of every dialog, Escape cancels every dialog but the secret;
44 px hit areas with a coarse pointer (the list, the menu sheet, both dialogs), no sideways scroll at
400 px; axe-core with no serious or critical violation on the list (both themes), the create dialog at
400 px, the secret dialog (dark), the refusal, and the no-permission state.
