# Design system version 10: independent design review

## Verdict

**Reject**, by the rubric's own count: no blocker, seven majors, all in Part B. Three majors are enough for a reject.

- **Part A (today's pages on the new CSS): approve.** No blocker, no major. One minor to fix (V-8).
- **Part B (the composed screens): reject, to be re-imaged and reviewed again.** The direction is right and the first screens are strong. Each of the seven is a small change. None asks for a new design.

I read the first 60 lines or so of `reviews/system-v10/README.md`, which is the author's summary. I did not read D119, `where-it-went.md`, or the author's notes.

Pictures named below are in `review-images/`.

## What blocks

| Part | Blocks |
|---|---|
| A | Nothing. |
| B | V-1, V-2, V-3, V-4, V-5, V-6, V-7 |

V-6 belongs to the system's own CSS (the bar). V-1 and V-7 belong to the system's head. A page that is built from them gets them.

## Majors (all Part B)

**V-1. The acts move after they are pressed. Major (States: "with the row of actions where it was").**
Pictures: `acts-720.png`, `acts-400.png`, `run-400.png`. Measured in the running pages, top of the button in px:

| Page and width | Before | Done | Failed |
|---|---|---|---|
| Monitor, Acknowledge, 720 | 62 | 99 | 62 |
| Monitor, Acknowledge, 640 | 177 | 157 | 157 |
| Monitor, Acknowledge, 400 and 360 | 223 | 203 | 227 |
| Monitor, Acknowledge, 320 | 223 | 223 | 227 |
| Explore, Run query, 400 | 193 | | 260 |
| Explore, Run query, 320 | 237 | | 304 |

At 720 "Silence..." moves down by the same 37 px, because the longer word breaks the row. In Explore at 400, "Use histogram_quantile" appears at 214, partly where Run query was. A second tap on its left half presses a button that was not there. README says "nothing under the finger moves", "on a phone ... nothing moves at all" and "a second press never lands on something that was not there". At 800, 1000 and 1440 the monitor's rule holds. Run query also holds at 720 and 1440. The same fault, smaller: Sign in moves down 40 to 58 px after a refused key.
*Instead:* on narrow widths, put the acts above the lines that change, or keep the lines' height. Keep the row's room for the longer word. Put the query's error under Run query, or keep a place for it.

**V-2. On the wall, "nobody knows" looks like "all is well". Major (Stale data, Hierarchy).**
Picture: `wall-far.png` (the walls at the size of a phone picture). `wall-old` and `wall-quiet` have the same grey band, the same large figures and the same four green marks. Only a small mark and the words in the band differ. The words are true, so I do not call it a blocker. But a wall is read from across a room. The chart on `wall-old` is also drawn up to 15:16, while the foot says "The last 6 h before 15:11". That may be the stand-in's data.
*Instead:* the rule is wrong here, not only the page. `views.md` section 11 gives the band two looks: red, and `sunken` otherwise. It needs a third for "viz does not know". The figures must lose their green marks, and the lines must stop at 15:11.

**V-3. The title says nothing has arrived, above the line that says it has. Major (Feedback).**
Picture: `arrived-1440.png`. In `empty-nodata-arrived` the head stays "Nothing has arrived yet. Send one sample and see it drawn." Step 3 says "demo_temperature_celsius arrived 4 s ago." The largest words on the page are false at the moment the person has succeeded.
*Instead:* the head says what is true now, for example "The first sample has arrived", and the line under it changes too. Also say why `demo_temperature` was sent and `demo_temperature_celsius` arrived (minor).

**V-4. The chart over the traces has no title and no unit, and does not fit its query. Major (Words: a number without a unit; Consistency).**
Picture: `traces-1440.png`. The axis reads 1,000, 500, 0 and the legend "p99 912, p50 310". Nothing says ms, or of what. The query asks for `duration > 0.5s`, yet p50 is 310. No set of traces over 500 ms can have that median. It may be all requests, but the page does not say so. The chart over the logs has no title or unit either; there the sentence above helps.
*Instead:* a title with its unit and its set, for example "All requests to POST /v2/orders, ms", or draw the set that was asked for. Missing words are the page's matter, not the stand-in's.

**V-5. The line that changes after an act is not announced. Major (Screen reader; the row's level is blocker).**
Steps: open `monitor-acknowledged.html` and look at `.vz-head-line`. It has no `role="status"` and no live region around it or in it. The same is true of `monitor` and `dashboard`. View's README says the line is `role="status"`; the README says "It is a live region". `src/parts.mjs` writes it without one. After Acknowledge, a person who cannot see is not told "You have it since 15:16. Nobody is told again while you do." I call it major because the failed state does have `role="alert"`, and the pressed button's own name changes.
*Instead:* write the role in the part, so that every page gets it. Do not let the running "2 h 9 min" announce itself each minute.

**V-6. A long tenant name breaks the bar. Major (Narrow and zoom; the row's level is blocker).**
Picture: `tenant-720.png`. I put longer names into the running page. At 720 px, which is also 1440 at 200% zoom:
- 20 characters: in order.
- 29 characters ("northwind-payments-production"): the word "Search" and the name are drawn over each other.
- 41 characters: search stands on top of "Monitors", and the name is drawn by the count of what fires.

At 640 px, 29 characters already cover "Monitors". Under 640 the name is not shown, and 1000 and wider hold. `.vz-bar-end > .vz-menu-anchor` is `flex: none`, so the name never gives way. I keep it at major because the names are mine and "acme-prod" is fine. If tenants may be this long, it is a blocker.
*Instead:* the name may shrink and is cut with an ellipsis; the whole name stands in the menu. Search drops its word before it drops its box.

**V-7. The confirming button of Silence does not look like a button. Major (System, Consistency).**
Picture: `silence-1440.png`. "Silence for 1 h" is a plain menu row under "15 min, 1 h, 4 h". It is the one row that acts; the others only move a tick. Nothing shows the difference, so a person may press "4 h", close the menu and believe the alarm is silent. Menu's README asks for something else: a `vz-controls` with the yellow confirming button. The sheet at 400 px has the same fault.
*Instead:* what Menu's README says. If version 10 no longer wants yellow, change that README and still show a button.

## Minor

**V-8 (Part A). The query under "Query result" is now cut.** Detail. Picture: `query-cut.png` (before above, after below), from `explore-36-series-*-1440`. It ends at "http_requests..." with about 900 px free beside it. Before, it stood whole. The full query is still in the field above, so nothing is lost. *Instead:* as wide as its words, and a second line if needed. Fix before merging A.

**V-9. Metric names break into up to four lines at 1440.** Detail. Picture: `names-1440.png`, `explore-empty`; the same at 720. "http_ / request_ / duration_ / seconds" stands in a 110 px column beside about 1,070 px of empty table. It breaks the rule that columns are as wide as their words, and only about half the names fit. This list is the whole view, so fix it with the majors. *Instead:* one line per name; let a name break only when the table has no room left.

**V-10. "and 2 more" is cut by the panel's edge at 720.** Detail. Picture: `legend-cut-720.png`. Two legends need 329 and 426 px of 324. The stand-in draws this legend, so it is a note for the chart: cut a name, never the words that say something is missing.

**V-11. At 720 "Not updated for 5 min" pushes the title into two lines.** Detail. Picture: `title-wrap-720.png`. The unit is torn from the title, and the plot starts 20 px lower than its neighbour. At 320 the title takes three lines. *Instead:* unit beside the title; the state on its own line on narrow panels.

**V-12. Search offers on a phone what a phone cannot do.** Consistency. At 400, `search-start` lists "Full screen" and "Keyboard shortcuts". `views.md` says both are left out there.

**V-13. Key caps "F" and "?" have no bottom line.** Detail. Picture: `keys-1440.png`. They are clipped by the row.

**V-14. The names of the slow spans are cut on a phone.** Detail. `explore-trace` at 400 and 320: "payments-db: SELE..." and "payments-db: UPDA..." are what the sentence above is about. The bar has its own line, so the name could take two. At 720 and 400 the open trace does not show its id.

**V-15. One route has two colours on one dashboard.** Consistency. POST /v2/orders is blue in Latency and Errors, and magenta in Requests by route, where blue is GET /v2/cart. README says a view hands out the slots. Drawn by the stand-in, so this is for the chart, but a wall like this misleads.

**V-16. Some states are described and not drawn as a screen.** States. I found no composed screen for: a silenced monitor with its Undo, a dashboard while it loads, no connection, a search that finds nothing. Some are in the components' pages. The silenced monitor matters most, because task 3 ends there.

**V-17. Zoom by finger has no place on the screens.** Touch parity. `views.md` promises "Zoom in" and "Zoom out" under a chart that is alone on its view. Explore, monitor and the open panel do not show them. The chart may bring them; then the room must be planned.

## Nits

- **V-18.** `monitor-firing` at 1440 (A): the line now breaks inside "#checkout-/oncall".
- **V-19.** `explore-logs` at 1440: "Paused while you read." and its button "Show 214 newer lines" stand about 1,100 px apart.
- **V-20.** `monitor-failed`: while the failure is shown, the line no longer says since when it fires or that nobody has it. "What happened" still has the time.
- **V-21.** At 400 the runbook icon touches its word, and the facts of list rows wrap differently from row to row.

## The seven tasks

| Task | Got there? | How, and what stood in the way |
|---|---|---|
| 1. What is wrong | Yes | The bar says 2. One press on Monitors. First row: "Firing 2 h 9 min, nobody has it, 912 ms, above 500 ms". The clock time is on the monitor and the dashboard. |
| 2. Which panel is old, an hour earlier | Yes, with a step to think about | `dashboard.html` has nothing old and says so. On `dashboard-trouble` the head counts "8 of 11" and each late panel says its state. The arrow goes back three hours, not one; an hour is in the chart or the range's menu. |
| 3. Silence for an hour | Yes, 2 presses | 1 h is already ticked. Who is told is in the monitor's line, not in the menu ("Nobody is told until 16:16"). In the way: V-7. The result is not drawn (V-16). |
| 4. Read 14:02, keep the chart | Half | "Add to dashboard" is in the open. On hover a line and dots appear, but the table keeps "Last, ms" and no value at 14:02 is given. `views.md` promises it. The stand-in draws the chart, so I could not judge the reading. |
| 5. Monitor on checkout's errors, by keyboard | Not possible | The keys work: the field has the focus, arrows choose, Escape closes. But no such monitor exists. "check" finds latency and traffic. The dashboard marks Errors as above 1%, and nothing says that no monitor watches it. This is the example's data. |
| 6. Walls | Bad: yes, at once. Well against nobody knows: no | V-2. |
| 7. Phone, finger | Yes | 1 and 3 work, the second as a sheet. Back to the list is Monitors in the bar. In the way: V-1. |

## What I looked at that held

- **Part A:** dashboard, panel kinds, Explore, 36 series, refused, text, table, monitors, settings, search, help, three pages of docs, three pages of approval, in a mix of themes and widths. The lighter button lines still read as buttons. Fields keep their strong line. Marks keep their words. Code is in the right face.
- **First screens:** dashboard, monitor and Explore give the answer at 1440, 720 and 400. `tools/first-screen.mjs`: 99 pages, 0 findings.
- **Figures agree** across screens: 912 ms, above since 13:02, fired 13:07, highest 926 at 14:46.
- **Honest states:** a blind monitor, a failed query that keeps the earlier result and says so, a number with its age, an agent's claim marked "not verified".
- **Keyboard:** on monitor, dashboard, Explore and monitors the order follows the page, Skip to content comes first, and every stop has a ring. Silence opens, and Escape gives the focus back.
- **Names:** icon buttons, ranges, charts and the state strip have names that say what they are. The count in the bar reads "Monitors: 2 firing, 1 that nobody has".
- **Touch:** on 14 pages at 400 px I found no control under 44 px high, apart from the hidden skip link. I did not measure behind an open search.
- **320 px:** no page scrolls sideways (all but the walls).
- **Long monitor name:** wraps well at 1440, 720 and 400.
- **Forced colours:** monitor and wall stay readable; marks keep their shape. Acknowledge loses its weight but not its place.
- **Reduced motion:** no transition is left on the monitor page.

## What I did not check

- `tools/audit.mjs`: it waited for a slot and I stopped it. No result, so not a pass.
- `tools/check.mjs` and computed contrast. I judged contrast by eye.
- Speed, layout shift, a real screen reader, a real phone, Safari and Firefox.
- The system's own chart: 200 series, colours over time, reading by finger.
- Some Part A pairs: docs home, getting started, the list of dashboards, Explore's start, no such page, and the approval's signed-in, refused, declined and unknown-app pages.
- Not every composed screen at every width and theme. Least seen: `entry-link`, `entry-stay`.
- The Tokens row, and whether the author's list of moved acts is complete.
