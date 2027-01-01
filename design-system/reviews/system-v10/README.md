# Version 10: a view is a row, a line and then the data (D119)

**Status: approved.** The first review (`review.md`) approved part A, what changes on today's pages, and rejected part B, the composed screens, for seven majors. The second (`review-2.md`) approved part B with two changes; they were made, looked at again
(at the end of the same file) and approved. `response.md` says what became of each finding.

**Who looks, and to do what.** Somebody on call who opens a dashboard, a monitor or Explore and wants to see the data at once: what is wrong,
since when, how bad. And everybody who reads the same screens on an ordinary day, on a desk, in half a screen, on a phone, or from across a room.
The platform review (`../platform-2026-12/design.md`) had counted that no chart stood on a dashboard's first screen, and that each panel repeated
what the page had already said.

## What to look at

- **The screens**: `compositions/<name>.html`, 39 of them, all of one moment and one incident. `../../project/views.md` says for each view what stands on it
  from top to bottom, what leaves first when there is less room, and the words. Where a screen and that page differ, the page is right.
- **The rules**: `../../project/README.md`, and `../../project/review.md` for the rubric, which has three new rows (First screen, Once,
  Way through).
- **The parts**: `../../project/components/<Part>/`, each with a README and a live preview. New: View, Panel's row, Range, Bar, Search, Icon, Number, Entry, Arrange,
  Wall. They are written once, in `../../src/parts.mjs`.
- **What today's app shows, and where it went**: `where-it-went.md`.

The charts on these screens are drawn by a stand-in (`stand-in.js`, `stand-in.css`), not by the system's chart: what the chart still has to learn from them (a legend
in one line, a foot only for a chart that is alone, a strip for a monitor's state) is a change of its own.

## What changed since version 9

| Part | Version 9 | Version 10 |
|---|---|---|
| Above the data | two rows of bar, then the page's title, its description, its controls in rows | one bar; a name with its acts beside it; one line that says what is true |
| A panel | range, step, age, two links and a border round each | a title, a unit, a menu. What the page says is not said again |
| A figure | a label, a number, a sentence, a context line | the number in `display`, its sparkline, its state |
| Lists | across the whole width | as wide as their words; six columns fold below 1200 px |
| Controls | every border at 3:1 | only a field and a tick (WCAG 1.4.11): a button is known by its words or its icon |
| Icons | none | fifteen, only for acts everybody knows, each with a name and a tooltip |
| The range | a field with its own two arrows, in several forms | one control for every view |
| Search | a palette of commands | finds things first, then commands |
| A wall, the page before sign-in, a page that does not exist | not designed | designed |
| Widths | 1440 and 400 px | 720 px as well: half a screen, or a window at 200% zoom |

Every class of version 9 is still there, so the app runs on this CSS until its pages have moved.

## What changes for people on the day it is merged

Today's pages keep their layout. `compare/<name>-<light|dark>-<1440|400>.png` has each of them before (left) and after (right), of one build of data at one moment:

- **The app**, 17 views: `dashboard`, `dashboard-kinds` (one panel of each kind), `dashboard-none`, `dashboards`, `explore`, `explore-36-series`, `explore-nothing-found`, `explore-refused`,
  `explore-start`, `explore-table`, `explore-text`, `help`, `monitor-firing`, `monitors`, `no-such-page`, `search`, `settings` (`app/e2e/system-shots.cjs` draws them).
- **The documentation**, five pages: `docs-home`, `docs-getting-started`, `docs-send-data`, `docs-limits`, `docs-marked` (an address that names a heading).
- **The approval page**, seven states: `connect-request`, `connect-signed-in`, `connect-hostile`, `connect-key-refused`, `connect-apply`, `connect-declined`, `connect-unknown-app`
  (`app/e2e/connect-shots.cjs`).

What is different on them: the borders of buttons and of groups of buttons are lighter, those of fields are not, nor that of Decline on the approval page; a time or a number inside a sentence is in the sentence's own face, a query, an
address and a scope in the code face; a line of text ends sooner (52 characters of the width of a zero, about 63 letters); a figure and its unit stand apart (`5 ms`).

## Speed

Measured here on 1 January 2027: today's app on both style sheets, run by run in turn, a dashboard of twelve panels opened from the list, with the processor slowed four times and the network of a phone
(`app/e2e/measure-dashboards.cjs`, 12 runs each; every row is in `app/e2e/measurements/system-v10-{desktop,phone-phone}.compare.md`). 75th percentile in ms, version 9 to version 10:

| | 1440 px | 400 px, a finger | Budget |
|---|---|---|---|
| A press on the dashboard's name to the new page | 50 to 61 | 62 to 62 | 100 |
| The first answer, drawn after it arrived | 23 to 38 | 29 to 22 | 100 |
| All twelve panels drawn | 1,023 to 1,112 | 983 to 1,016 | none |
| Another range: every panel says that it shows the previous one | 40 to 40 | 48 to 48 | 100 |
| Layout shift while it opens | 0.0001 to 0.0002 | 0.0002 to 0.0300; 0.0002 since the repair below | 0.05 |

- **The last panel comes 30 to 60 ms later** (paired median; at 400 px the middle half of the pairs is 16 to 39 ms). Why is not known: the page's script, style and layout together take less time than before (857 ms against 1,064 ms
  for the whole load, 8 runs each), and the panels stand where they stood.
- **The shift on a phone was the count "3 of 12 panels loaded."**: in the sentence's own face a 1 is narrower than a 2, so the line broke somewhere else with each number. A figure that changes while it is read now has digits of one
  width (`vz-qty` with `data-running`), and that count stays together as one phrase. Held by a check in `app/e2e/dashboards.cjs` (section `keep`; mutant "v10: the count of loaded panels …" in `app/e2e/mutants.cjs`, killed) and by
  the audit's finding `running` (mutant P39).
- The style sheet is 98 KB (17 KB compressed) where it was 67 KB (12 KB); the scripts are as large as before.

## What the whole check found before the second look

On 1 January 2027 every check ran on this version as it does for a pull request and once a week (every page at every width, every suite of the application, every deliberate fault). What it found is repaired:

| Found | Repaired |
|---|---|
| With a mouse at 320 and 400 px the range's panel opened against its button and left the page at the left | Where a menu opens is measured when it opens, so it stays in the page (Menu, "Where it opens"; mutant P55) |
| On a tablet (768 px, a finger) the buttons beside a dashboard's name, and a button in the line under it, lost a part of their 44 px to the row of acts | Rows of controls stand 12 px apart at every width, and 8 px from that line (mutants P50 and P51) |
| There, too, a query of one line was 32 px tall | As tall as any field for a finger (mutant P52). The first lines of a long query stay in reach |
| In today's app the words before a panel's age moved by 4 to 7 px as it counted | The age has the room of its first minute (`app/src/explore/waiting.tsx`; held by `app/e2e/dashboards.cjs`, section `again`) |
| The quick audit looked at no tablet | It does now |
| Two tests expected what version 9 drew: a field's text of 15 px under a finger (it is 16 px, so that a phone does not zoom), and the seconds dropped from a chart's readout at 320 px (its figures are narrower now and leave them room) | They expect what is drawn. For the readout the test no longer lists answers, which differ from one version of a browser to the next: it measures, and what gave way must have had no room (mutant P54); a longer figure is among its cases, for which the time does give way |
| The audit had stopped asking for 22 px above and below a name in a list (since this version's own work on lists), so a planted fault, U5, went unnoticed | It asks again. No page had lost that room |

## How to check it

From `design-system/`, with Playwright on `NODE_PATH`:

```
npm run build && npm test            # the rules, the previews and screens as built, the mutants of the quick checks
node tools/first-screen.mjs          # what each screen shows first, at 1440x900, 720x900 and 400x800
node tools/audit.mjs --quick <page>  # overflow, contrast, hit areas, names, focus, first screen, things said twice, what moves after an act, menus that leave the page, high contrast
```
