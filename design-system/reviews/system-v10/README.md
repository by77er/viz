# Version 10: a view is a row, a line and then the data (D119)

**Status: awaiting the independent design review.** Nobody but the authors has judged these screens.

**Who looks, and to do what.** Somebody on call who opens a dashboard, a monitor or Explore and wants to see the data at once: what is wrong,
since when, how bad. And everybody who reads the same screens on an ordinary day, on a desk, in half a screen, on a phone, or from across a room.
The platform review (`../platform-2026-12/design.md`) had counted that no chart stood on a dashboard's first screen, and that each panel repeated
what the page had already said.

## What to look at

- **The screens**: `compositions/<name>.html`, 34 of them, all of one moment and one incident. `../../project/views.md` says for each view what stands on it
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

## How to check it

From `design-system/`, with Playwright on `NODE_PATH`:

```
npm run build && npm test            # the rules, the previews and screens as built, the mutants of the quick checks
node tools/first-screen.mjs          # what each screen shows first, at 1440x900, 720x900 and 400x800
node tools/audit.mjs --quick <page>  # overflow, contrast, hit areas, names, focus, first screen, things said twice
```
