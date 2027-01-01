# Version 10: what became of each finding of its review

`review.md` approved part A (today's pages on the new styles) with one minor to repair, and rejected part B (the composed screens) for seven majors. All seven are repaired,
and so is V-8. What is left is for the system's chart, which these screens only imitate (`stand-in.js`).

Six of the seven majors were rules that the README or `views.md` already had and that no check read. So each repair came with something that fails without it. The two new findings of `tools/audit.mjs`, `still` and
`covered`, found faults that nobody had reported: a failed panel was 40 px shorter than the chart it stood for, a table that was read had no room, and with forced colours the wall's figures cut the tails of the names above them.

## Majors

| Finding | What changed | What holds it |
|---|---|---|
| **V-1** The acts move after they are pressed | A button that changes its word has the room of the longer one from the start (`data-room`), and so has the age beside it. What an act says stands **under** the acts at every width. On a phone Explore's help and the mistake in a query stand under *Run query*, a refused key under *Sign in* | `still`: a screen names the one it comes after (`data-after`), and at seven widths from 320 to 1440 px every act of its head has to stand where it stood there. Mutants P40 to P45 |
| **V-2** On the wall "nobody knows" looks like "all is well" | The band has three looks: red while something fires here that nobody has, `warn-fill` while viz does not answer, `sunken` otherwise. What was read before is in `ink-muted`, without a mark, and the lines end at the last reading. New screen: `wall-old-firing` (it fired when viz stopped answering: red, and it says so) | The screens; `check.mjs` allows `warn-fill` on the wall alone (mutant P46) and has its contrast |
| **V-3** "Nothing has arrived yet" above the line that says it has | The head says "Your first sample is here", and what to do next. The printed command sends the name that arrives | The screen |
| **V-4** The chart over the traces has no title, no unit and another set | "How long these 3,412 took, ms", drawn from the traces the query found (p50 is 642 ms, over the 500 it asks for); over the logs "Lines, per minute" | `views.md`, section 3; the screens |
| **V-5** What an act changed is not announced | The head has an unseen region (`role="status"`) that says what the act did, once, without the figures that run | `src/parts.mjs` writes it, so every page that is made from the parts has it |
| **V-6** A long tenant name breaks the bar | The search gives up its empty part, then the name gives way and ends in "…"; it is whole in the button's name and in its menu | The Bar's preview has a bar with the longest name a tenant may have (64 characters), and the audit looks at it at every width (`overlap`; mutant P49) |
| **V-7** The confirming button of *Silence* is a menu row | A button that looks like one (yellow: nobody is told while it lasts) under the choices, which only move the tick. The menu stays open until it is pressed | A menu's row of the kind `confirm` (`src/parts.mjs`), Menu's README and preview |

## Minors and nits

| Finding | |
|---|---|
| **V-8** (part A) A query under "Query result" is cut | Repaired in `app/src/app.css`: as wide as its words, and a second line if needed |
| **V-9** Metric names in four lines | Repaired: a name breaks only when the table has no room left |
| **V-10** "and 2 more" is cut at 720 px | **Open, for the chart**: in a legend of one line a name is cut, never the words that say something is missing |
| **V-11** A state pushes a panel's title into two lines | Repaired: a state that does not fit beside the title has a line of its own under it |
| **V-12** Search offers what a phone cannot do | Repaired: such a command is not in the list |
| **V-13** Key caps without a bottom line | Repaired |
| **V-14** Names of spans cut on a phone | Repaired: two lines (`clamp-name`). The open trace says its id |
| **V-15** One route in two colours | Repaired on the screens: the view hands out the colours. In the system's chart it is so since D118 |
| **V-16** States that were described and not drawn | Drawn: `monitor-silenced` with its *Undo*, `dashboard-loading`, `dashboard-offline`, `search-nothing`, `wall-old-firing` |
| **V-17** Zoom by finger has no place | It has: *Zoom in* and *Zoom out* stand under the chart at 400 px in `explore`, `monitor` and `dashboard-panel`, where the pointer is a finger. They are not in the pictures of 1440 px |
| **V-18** A channel's name breaks | Repaired (`vz-whole`) |
| **V-19** "Paused while you read." far from its button | Repaired: one line, together |
| **V-20** A failed act hides since when it fires | Repaired: the line keeps what is true, and what failed stands beside it |
| **V-21** The runbook's icon touches its word; rows wrap differently | Repaired: the icon has its space, and on a phone a state or a sentence has a line of its own |

## From the seven tasks

- **Reading 14:02 (4).** The head "Last" becomes the time under the pointer and the column its values: the system's chart does it, and so does the stand-in on these screens.
- **An hour earlier (2).** The arrow moves by half the range, so that the end of what was seen stays in sight; an hour is in the range's menu.
- **A monitor on checkout's errors (5).** The example has none. Left as it is: a dashboard may show what nobody watches.

## The second look

`review-2.md`, 1 January 2027: part A, what changes on today's pages, is approved; part B, the composed screens, is approved with changes. Of the 21 findings above all are repaired but V-10, which waits for the chart.
What became of the nine new ones:

| Finding | |
|---|---|
| **W-1** (major) With forced colours every choice has a tick, and an open menu has no edge | Repaired. The tick of what is not chosen is hidden, no longer drawn in a transparent line. The same cause was then looked for in every part; what it had done is under this table |
| **W-2** (major) "Remove acknowledgement" runs out of its button at 320 px with a finger | Repaired: the button gives way down to its words and no further. From 360 px on the three acts stand in one row; under that the act has a row of its own and the two others the next, in every state, so nothing moves when it is pressed. The audit reports a button narrower than its words (`cut`; mutant P65) and a menu that stands alone on a row (`menu`; P67) or over the act beside it, where that is a plain button (`overlap`; P69). That found the monitors list too: its three segments left no room for the menu at 320 px, and take 8 px less beside each word on a phone now (P68) |
| **W-3** The pictures of part A are older than the repairs | Taken again, all 29 |
| **W-4** Without a connection the dashboard speaks in the present | Repaired: "Firing at 15:11: ... Nobody had it.", the wall's words. `views.md` says so in the row "No connection" |
| **W-5** Panels move when the first read ends, in windows under 1,000 px | Said where it was denied (View's README). Two rows from the start would leave an empty one on most days |
| **W-6** At 320 px "Max" is behind a sideways scroll | Left: a table of figures may scroll, and its edge says that there is more. From 360 px on it fits |
| **W-7** A line that ends in *Undo* is taller for a finger | The texts say it now: with a mouse it is no taller, for a finger it is as tall as a control |
| **W-8** "Last , ms" | Repaired: the room of an element's longest words is measured with digits of one width, the words themselves are not set in them (a comma has that width too) |
| **W-9** With forced colours every table has the edge that says there is more | Repaired with W-1 |

**What forced colours had done.** They replace fills, leave out shadows, and paint every line, also a transparent one. So, besides W-1 and W-9: every tab had the chosen one's line; the triangles of a sorted column, of a tree and of a log line were
blocks; the quieter words of the search's chosen row were dark on the system's dark fill; a trace had no bars and a measured progress no bar; menus, dialogs, the search and tooltips had no edge; and a row of a chart's legend or a span of a trace
that has the focus showed nothing at all, because their ring is a shadow. Most of it is in version 9 too, so in today's app, and ends with this change. `tools/audit.mjs` looks at each of these on every page (`forced`; mutants P56 to P64), and
`../../project/README.md` has the rule (Colour, "High contrast").

**What else was found on the way.** In a window under about 400 px wide with a mouse (a usual screen at 400 %, half of one at 200 %), eleven composed screens had a menu that left the page at the left: 234 of 2,941 openings at all widths. Which
edge a menu opens at is measured now when it opens (Menu's README, "Where it opens"), as today's app does; none of 2,815 openings leaves the page. The audit presses every control that opens one, at every width and with a mouse also at
320 to 560 px (`menu`; mutant P55). A rule of the style sheet that had put the range's panel against the edge of its row is gone: nothing needs it now. On a phone a range of two typed times is never cut, and the audit says when one is (P66).
