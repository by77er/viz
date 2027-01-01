# The views of viz: what stands where

For whoever builds a page. For each view it says what is on it from top to bottom, how large it is, what leaves first
when there is less room, which part holds which act, and the words. The rules behind it are in `README.md`; each part's
markup, states and keyboard are in `components/<Part>/`.

Every view is drawn in `reviews/system-v10/compositions/<name>.html`, from the same classes and the same markup: the parts
are functions in `src/parts.mjs`, the views in `reviews/system-v10/views.mjs`. Open the screen beside your page. The screens
share one moment, Wednesday 18 November 2026, 15:16 UTC, and one incident, so a figure on one of them agrees with every
other. **Where a screen and this page differ, this page is right.**

1. [Every view](#1-every-view) · 2. [Dashboard](#2-a-dashboard) · 3. [Explore](#3-explore) · 4. [Monitor](#4-a-monitor) ·
5. [The two lists](#5-the-two-lists) · 6. [Search](#6-search) · 7. [Before sign-in](#7-before-sign-in) ·
8. [Nothing yet](#8-nothing-yet) · 9. [Settings and keys](#9-settings-and-keys) · 10. [No page](#10-no-page-at-this-address) ·
11. [The wall](#11-the-wall) · 12. [What viz cannot do yet](#12-what-viz-cannot-do-yet)

## 1. Every view

### From top to bottom

| Part | What is in it | Size |
|---|---|---|
| `vz-bar` | The mark and "viz"; Explore, Dashboards, Monitors; at the right the search field and the tenant's menu | `control-md` + `space-4` + `hairline`: 49 px, one row at every width |
| `vz-view`, the `main` | One column of blocks | `space-3` above, `space-6` at the sides and below, `space-4` between blocks. Narrow: `space-3`, `space-4`, `space-3` |
| `vz-head` | The name (`h1`, `title`), at its right the acts in one row; under both, at every width, one line in `ui` | the row is `control-md` tall, `space-1`, the line 20 px |
| The answer | The first plot, figure or row stands under the head with nothing between | from 133 px at 1440 px |

In the source and for a reader the order is name, variables, state, line, acts: a name is heard before the buttons. For the eye the line stands under the acts. Where the name
and its acts do not fit side by side (half a screen, a window at 200% zoom, a phone), the acts are a row of their own between the name and the line; neither breaks for the other.

### An act keeps its place

Whatever comes of an act is said **after** it: under it or beside it, never above it. So is what comes by itself. Nobody's second press lands on something that was not there.

- A button whose word changes, and an age, which grows, have the room of their longest words from the start (`data-room`; `keeps()` and `aged()` in `src/parts.mjs`): "Remove acknowledgement"
  while it says "Acknowledge", "Updated 59 min ago" while it says "Updated just now". Longer words of an age ("8 of 11 panels updated just now") break inside that room.
- What an act says stands in the line, under the acts. What is wrong with a query stands under the query, on a phone under *Run query*; what is wrong with a key under *Sign in*.
- Only what concerns the whole page and comes from outside it may push a view down: a banner, and the notice that a key does not work any more.
- A composed screen that comes after another names it (`data-after`): acknowledged, silenced and failed after a monitor; loading, late and the open range after a dashboard; a mistake after Explore; a refused
  key after the way in. `tools/audit.mjs` (`still`) fails if an act of the head has moved between the two at any of seven widths.

### The line under the name

It is always there, one sentence or two, so nothing below it moves when something happens. It says the first of these that
is true:

1. What a person just did or waits for: "You have it since 15:16." "Showing 09:16 to 15:16, the previous range. 7 of 11 panels
   answered. *Cancel*" "Not saved: viz did not answer in 10 s. *Try again*"
2. What fires here: "■ Firing: *checkout p99 latency* is 912 ms, above 500 ms since 13:02. Nobody has it."
3. Why it is not updated: "viz did not answer in 10 s. What is on screen stays, and it is read again every 30 s."
4. What the view is for (a dashboard's purpose), or how many there are and in what order (a list).

If 2 and 3 are both true both stand, each in a `vz-statement` with its mark; on a phone one under the other. So does what was not done: beside what is still true, not in its place ("Nobody has it yet."
"■ **Not acknowledged:** …"). An act that ends a sentence is a `control-sm` button in the sentence's own line and does not make it taller (for a finger that line is as tall as a control, `control-touch`); a link inside a sentence is text. The same holds under a field and in a banner.

The line is not live: it holds figures that run, and a reader would hear them with every reading. What has become true since the view opened is said once in the head's own region, which nobody sees (`vz-sr`, `role="status"`,
last in the head, empty when the view opens), in words without those figures: "You have it since 15:16. Nobody is told again while you do." What failed is `role="alert"` where it stands.

### Which part holds which act

| Act | Where it is | Narrow (under 640 px of view) | Key |
|---|---|---|---|
| Change section | bar | bar | |
| Find anything, run a command | search field in the bar | search icon in the bar | Ctrl or Cmd K |
| Settings, Keys, Help, Documentation, theme, Sign out | tenant's menu in the bar | the person icon in the bar | |
| Read again | icon beside the age, in the head | first act of the view's `⋯` | R |
| Time range | range control in the row of the thing it changes: the head of a dashboard, Explore's first row, the row of a monitor's graph | the same; its arrows move into its panel where it shares the row (`shares`) or shows two typed times | |
| Zoom | a drag over a plot; *Back to Last 6 h* in the range's panel undoes it | the same with a mouse; with a finger *Zoom in* and *Zoom out* under a chart that is alone on its view (Explore, a monitor, a panel open alone) | + and − on a plot |
| A dashboard's variables | beside its name | one button with all their values, opening one form | |
| Full screen | icon in a dashboard's head | the view's `⋯`; left out on a small screen ([the wall](#11-the-wall)) | F |
| Show as text, Copy for an agent, Copy link | the view's `⋯` for the whole view, a panel's `⋯` for that panel | the same | |
| Edit, History, Delete | the view's `⋯`, last group | the same | E |
| Open in Explore, Open alone, Show as a table | a panel's `⋯` | the same | |
| Step and unit, forms of a result | Explore's first row, its answer row | Explore's `⋯` | |
| Acknowledge, Remove acknowledgement | first in a monitor's row (`data-lead`), blue while nobody has it | the same, as wide as the row leaves | A |
| Silence… | second in a monitor's row | the same | |
| Newest first, Oldest first | the head of a log's first column | Explore's `⋯` | |
| Run query | at the right of the query, blue, with Explore's `⋯` | under the query, as wide as the row leaves | Ctrl or Cmd Enter |
| New key | the row of the section "Keys", blue | the same | |

- One act, one place. What a wide view shows in the open is also in its `⋯` only where the wide view has no word for it (an icon).
- One blue button in a view: what it is opened for. A list and a dashboard that is only read have none.
- A single letter works while no field has the focus. The help lists them; a menu row shows its key at its right.

### What leaves first

Widths are those of the view (container queries), except the bar's, which are the window's.

| Below | Leaves |
|---|---|
| 1200 px | The lists of monitors and of dashboards fold, and their field takes what its row has left; the table beside Explore's chart goes under it; three columns on a monitor become two; an open trace takes the place of the list and of the question above it; the hint "Ctrl K" in the search field; the example beside the sign-in |
| 640 px | From the bar the word "viz", the search field's words, the tenant's name; from a head the age (unless it is old), Read again, full screen, a list's field; from a range control that shares its row the clock and the arrows; the forms of a result (Chart, Table, Text, JSON) and Step go into `⋯`; the name is `heading`; panels are one column, numbers two; lists and log lines fold |
| 380 px, the bar | The mark; the three sections are `small` |

An age that is old never leaves: "Not updated for 5 min" stands on a phone too, on a line of its own under the row of acts.

### How old it is, and what goes wrong

| What happened | On the screen | Words |
|---|---|---|
| Read less than a minute ago | the age, `ink-muted` | "Updated just now"; a range in the past, which nothing reads again: "Read just now" |
| Some panels are late | the age counts; each late panel says it in its row | "8 of 11 panels updated just now" |
| A read failed, from the first time | the age, with ◆; the reason once in the line. What is on screen stays | "Not updated for 5 min" |
| No connection | `vz-banner` above the head, once; the age says the same as above. What fires is said of the last reading, as on a wall ("Firing at 15:11: … Nobody had it."): somebody may have it since. Nothing else changes | "No connection since 15:11. What is on screen stays, and viz tries again by itself." *Try now* |
| The first read takes over 400 ms | the head with its name; every panel with its title and the room it will take, empty; what has answered is drawn at once; the line counts. The age's room stands empty | "Reading 11 panels. 4 have answered."; after 2 s with *Cancel* |
| The key does not work any more | `vz-notice` above the head; what is on screen stays | "Your key does not work any more. *Use another key*" |
| The key may not see this | the head, and the line. No empty table | "Your key may not read dashboards. Ask your viz administrator for one with the scope `dashboards:read`." *Use another key* |
| The thing is gone | the head with its name if it is known, the line, two links | "Dana deleted this dashboard on 18 Nov at 15:20." |
| The page itself failed | the bar stays; head and line in the view | "This page stopped working. Nothing in your viz has changed." *Load it again* |

What viz itself answered is the first line of the `⋯` beside what failed (the panel's, Explore's): "viz said:" and its own words in `vz-code`. Where nothing failed Explore's `⋯`
begins with what the answer took: "61 points for each series, read in 0.4 s."

## 2. A dashboard

Screens: `dashboard`, `dashboard-quiet` (nothing fires, variables, a range in the past), `dashboard-loading` (the first read), `dashboard-trouble` (one panel failed, one
is old), `dashboard-offline` (no connection), `dashboard-panel` (one panel open alone), `range` (its panel open).

| Row | What | Size |
|---|---|---|
| Head | name · variables · age, Read again, range, full screen, `⋯` | |
| Line | what fires on this dashboard, or its purpose | |
| Numbers | up to four in a row, `span 3` | about 110 px: title, figure in `display`, one line |
| Charts | two in a row, `span 6`; `span 12` for one that needs it | title row `control-sm`, plot `plot` or the row's own `height` if that is more, legend one line |
| Groups | `vz-group`: a title in `label` over its panels | |
| Tables | `span 12`, `data-fit`, `data-fold` | rows of `row` |

The gap is `space-6`, `space-4` on a phone. Under 1200 px of dashboard there are six columns (a chart takes them all, a number half), under
640 px one, and numbers stay two to a row. The order never changes.

**A panel's row**: title, unit in `ink-muted`, then at the right a word only if it differs from the page, and `⋯`, which is always
drawn. Where the title and that word do not fit on one row, the word takes a line of its own under the title, at the left; a title is not broken to keep it. Its menu begins with what the panel says and
how each point is made ("Each point is the highest of 6 min."), then its acts, *New monitor…* among them. Nothing else stands round a plot: no range, no step, no age, no second menu.

| A panel that | shows |
|---|---|
| failed | in the chart's place, at its whole height, `vz-panel-missing`: "The query was stopped after 10 s. A shorter range, or one route instead of all, answers sooner." *Try again* *Open in Explore*. In its row "■ No answer" |
| is old | its plot as it was, and in its row "◆ Not updated for 5 min" |
| has nothing in this range | "Nothing arrived in this range. It was last received on 17 Nov 23:40." *Show the last 24 h* |
| waits after a change of range | the previous plot; after 2 s in its row "Previous range" |
| draws a language viz cannot run yet | "This panel asks in LogQL, which viz cannot draw here yet." *Open in Explore* |

**A panel open alone** has an address of its own (`?panel=…`). The head stays as it is, and in the grid's place stands the one: its plot
`plot-view` high, its series in a table beside it (under it below 1200 px), in its row *All 11 panels* beside `⋯`. Esc and the
browser's Back do the same as that button.

**A number** has a title of one line (its menu begins with the whole name), the figure with its unit, a sparkline if there is room, and one line
that says its state with its threshold ("■ Above 500 ms since 13:02", "◻ Under 1%"), or, without a threshold, what it is a figure of ("Mean of the
last 5 min"). The figure has three significant digits and at most five characters with a unit, six without: "1.69 %", "1,284 req/s", from ten
thousand on "18.4k". If it is late its line says so: "■ Gone in 1 d 2 h, read 5 min ago".

**What fires here** are the monitors that fire and read a metric this dashboard reads, those that nobody has first. One stands in the
line; if there are more: "and 2 more", a link to the list. What fires elsewhere is the bar's count.

**Variables.** A button each, "Region eu-west-1 ⌄", opening a menu of its values with the chosen one ticked; with more than twelve values
a `vz-menu-form` with a field that finds them; several at once are ticks. From four variables on, or on a phone, one button with
all the values ("prod, eu-west-1 ⌄") opens one form with a field for each.

**A range in the past** has two typed times as its words ("17 Nov 09:16 to 15:16"). *Back to Last 6 h* is the first row of its panel. A drag over a
plot makes such a range for the whole dashboard, and the same row undoes it.

## 3. Explore

Screens: `explore`, `explore-error`, `explore-empty`, `explore-logs`, `explore-log` (a line open), `explore-traces`, `explore-trace`. One
page with three forms, each an address of its own, sharing range, field and answer row.

| Row | What | Size |
|---|---|---|
| 1. What, and when | Metrics, Logs, Traces (`vz-segmented` of links) · at the right Step, range | `control-md` |
| 2. The question | the query, `vz-query data-edit`, one line to six · *Run query* (blue), `⋯` | `control-md` at least; the acts stay at the first line |
| 3. The answer | how many and the one thing to see · Chart, Table, Text, JSON · *Add to dashboard*, *New monitor* | `control-md` |
| Result | the chart at `plot-view` · beside it the series, `aside` wide | the window less 236 px, 320 to 720 px; below 1200 px of view 80 px less, because the question and the answer take more lines there |

There is no title on the screen: the page's place is marked in the bar and in the first row. The `h1` is for a screen reader ("Explore metrics").

- **The answer line** counts, then says the one thing: "3 series. Highest: POST /v2/orders, 926 ms at 14:46." "138,582 lines, 1,300 a minute now. They rose at
  13:05." "3,412 of 45,870 traces, nearly all since 13:02. 1 request in 100 is traced."
- **The table of series** is the legend: swatch, name, Last, Max, with the unit in the heads ("Last, ms"). A press on a row shows that series alone or puts it back. While the pointer or a
  finger is on the plot the head "Last" is the time under it ("14:04, ms") and its column that time's values; the heads have room for both, so nothing else moves.
- **Under the field**, on a phone under *Run query*, stands only a mistake: the word it is about, and what was probably meant as a button that ends the sentence: "There is no function
  `histogram_quantil`. *Use histogram_quantile*". The last result stays and the answer line begins "**The previous query's result.**", once.
- **Nothing asked yet**: what is received, the busiest first, name, sparkline, type, number of series. A press draws it.
- **Nothing found**: in the plot's place, what was asked and the nearest thing that exists: "No series has `service="chekout-api"`. *Use checkout-api*".
- **Over 10 s**: the answer line offers the cheaper question: "Read 4 of 6 shards in 10 s. *Show the last hour instead*".
- **Logs**: a small chart (`plot-sm`) with its name over it, "Lines, per minute", then the lines, newest first: time, message, pod, trace. A line opens in place from its time (on a
  phone from anywhere on it): every label it has, its trace, *Copy this line*. While a person reads, new lines wait, in one line over them (`vz-log-tail`): "Paused while you read. *Show 214
  newer lines*".
- **Traces**: how long they took (`plot-sm`), with its name over it, "How long these 3,412 took, ms", then the traces, the slowest first; beside them, from 1200 px, the open trace: a sentence that says where
  the time went, then its spans. Below 1200 px an open trace takes the list's place, with *‹ The 3,412 traces* above it.

On a phone, from the top: the three forms and the range; the query in at most `clamp-query` lines until it is pressed; *Run query* and `⋯`, which holds the
forms of the result, Step and unit, and what can be made from the query; the answer as a sentence; the chart at `plot-watch`; the series. A log line at
rest is its time and its message.

## 4. A monitor

Screens: `monitor` (firing), `monitor-acknowledged`, `monitor-silenced`, `monitor-failed` (viz did not do it), `monitor-quiet`, `monitor-blind`.

| Row | What | Size |
|---|---|---|
| Head | name · age, *Acknowledge*, *Silence…*, `⋯` | |
| State | the mark at `space-3` and the sentence in `heading`: "■ POST /v2/orders is 912 ms, above 500 ms" | 24 px |
| Line | how long, who has it, who is told next | |
| Graph | a panel over the whole width; the range control stands in its row where a menu would | plot `plot-watch`, the part past the threshold washed, the highest point named, a strip of 4 px with the state |
| Three columns | *Find the cause* · *What happened* · *What it watches*. Quiet: the first is *Look closer*. Not watching: only *What happened* and *What it should watch* | two under 1200 px, one under 640 px, in this order |

| State | The head says | Acts |
|---|---|---|
| Firing, nobody has it | "Firing for 2 h 9 min, since 13:07. **Nobody has it yet.** payments-oncall was told at 13:07 and is told again at 17:07." | *Acknowledge* (blue), *Silence…* |
| Somebody has it | mark ◧; "… **You have it since 15:16.** Nobody is told again while you do." or "**Sam has it since 14:52.**" | *Remove acknowledgement*, *Silence…* |
| Silenced | mark of two bars; "… Nobody has it yet. **You silenced it until 16:16:** nobody is told until then. *Undo*" (for as long as undoing is as if it had never been), or "**Sam silenced it until 16:16:** …" | *Acknowledge*, *Silence…*, whose menu then also ends the silence |
| About to fire | ◆ "1.3%, above 1%"; "It fires at 15:22 if it stays there." | *Acknowledge* waits; *Silence…* waits |
| Quiet | ◻ "84 ms, under 300 ms"; "Quiet since 8 Nov, when it fired for 18 min. When it fires, search-oncall is told in Slack." | `⋯` only: there is nothing to acknowledge or to silence |
| No data | – "No data since 14:40"; what it does then: "It keeps its last state, quiet." | `⋯` |
| Not watching | the diamond with a gap; "Not watching: unknown function `rate_over_time`"; "**Nobody is told whatever the value is**, since Ari changed the query on 17 Nov 16:40." In the graph's place the query with the wrong word underlined | *Open the query in Explore* (blue) |
| viz did not do it | what is still true, and beside it "■ **Not acknowledged:** viz did not answer in 10 s. Notifications go on. *Try again*" | unchanged |
| The key may not | *Acknowledge* stays and says so when pressed: "Your key may not acknowledge. It needs the scope `monitors:ack`." | |

- Nobody is "you" unless the key's own name did it: another person or an agent is said by its name.
- **Find the cause** is a list of links, the runbook first, then dashboard, traces, logs, the query in Explore; then what an agent found,
  as a claim (once, with who, when, "not verified").
- **What happened** is the timeline, newest first, with what was told, what could not be told ("Could not tell payments-oncall at 00:35: the
  address answered 405"), deploys, and how often it fired in 30 days.
- **What it watches** is a list of facts: Fires when, Tells, No data, Checked, Owner, Query.
- If several alerts of one monitor fire, the state line counts and names the worst: "3 routes above 500 ms. The highest, POST /v2/orders, is 912 ms", and a
  table of them (route, value, since, who has it) stands above the three columns.

## 5. The two lists

Screens: `monitors`, `dashboards`. The head, then the table: `data-fit`, `data-fold="wide"` (six columns do not fit half a screen), rows of `row`, a sorted head that can be pressed.

| | Monitors | Dashboards |
|---|---|---|
| In the head's row | All, Need attention, Silenced · field "Name or owner" (it finds who is told as well) · age · `⋯` | Tag · field "Name, purpose or owner" · age · `⋯` |
| Line | "34 monitors. 2 firing, 1 not watching, 1 about to fire, 1 silenced, 29 quiet." | "24 dashboards, the last changed first." |
| Columns | Monitor, State, Now, Threshold, Tells, Owner | Dashboard, What it answers, Owner, Tag, Changed, Panels |
| Kept beside the name where the list folds | Now | Changed (the date) |
| Order | firing that nobody has, not watching, firing that somebody has, about to fire, silenced, quiet; then by name | the last changed first |

- The field and the filter are in the address. While they narrow the list the line counts: "3 of 34 monitors match “lag”."
- Nothing matches: in the table's place "No monitor is called “lagg”. *Show all 34*".
- State words: "Firing 2 h 9 min, nobody has it", "Firing 36 min, Sam has it", "Not watching: unknown function rate_over_time", "Above for 4 min of 10",
  "Silenced until 16:00 by Sam", "Quiet".
- Values of one unit are a column of figures at the right of their cell. *Now* holds a unit of its own in each row, so it stands at the left, in words. On a
  phone the one value a row keeps stands at the right edge and is never broken or cut, and the state, or what a dashboard answers, has the line under it to itself.
- On a phone the field leaves: the bar's search finds both kinds. The three segments stay.

## 6. Search

Screens: `search` ("check" typed), `search-start` (nothing typed), `search-nothing` ("chekout" typed: nothing is called that). `dialog.vz-search`, `search` (640 px) wide, `space-6` under the bar; on a phone the whole
screen with *Cancel*.

| Typed | Groups, in this order |
|---|---|
| nothing | Need attention (at most 5) · Opened last (3) · Commands (4) |
| something | Monitors · Dashboards · Metrics and labels · Commands; at most 5 each, "12 more monitors" as the last row where there are more |

A row: its mark or icon, the name with what matched in strong, at the right the reason to choose it ("912 ms, above 500 ms, nobody has it"). The first row is chosen from the start. Groups whose answer has not come say
"Still looking in the metrics."; nothing at all: "Nothing is called “chekout”. Looked in 34 monitors, 24 dashboards and 214 metrics.", and the commands that search logs and traces for it.
A command that the device cannot carry out is not in the list: *Full screen* on a small screen, *Keyboard shortcuts* where the only pointer is a finger.

## 7. Before sign-in

Screens: `entry`, `entry-link` (somebody opened a link), `entry-refused`; `entry-stay` is the same page with a tick.

One column, `entry` wide with its content at `entry-content`, from 1200 px beside an example on `sunken`; narrower, the column alone. The mark; one sentence
in `display` (`title` on a phone); one in `ui`; the field "Your key" with *Show* inside it; *Sign in*, blue, as wide as the field; where a key comes from; three links to the documentation at the foot.

- **Built today: `entry`, without the tick.** `entry-stay` ("Stay signed in on this device for 30 d") waits for a decision about sessions and is not built until it
  is made. The page is right in both forms: the tick stands between the field and the button and moves nothing else.
- With a link, the title says what will open ("Sign in to open this monitor") and names nothing else of it.
- A refused key: under *Sign in*, which so stays where it was pressed, what it means and not a code. "This key does not work any more. It was deleted or replaced, or it belongs to another viz." "viz did not answer in 10 s. *Try again*"
- The example is one inline picture made when viz is built, so the page loads nothing for it. Its link goes to the demonstration; without one the line is left out.

## 8. Nothing yet

Screens: `empty-nodata`, `empty-nodata-arrived`, `empty-dashboards`, `empty-monitors`, `explore-empty`.

A page without content is the view itself with its next step in the place of its content: head, line, and something to press. Never a drawing, never
"nothing to see".

- **Nothing has arrived**: three numbered steps: make a key that may write, run a command that asks for it, see it arrive ("Nothing received yet. Checked 3 s ago, again every 5 s.", then "**demo_temperature_celsius arrived 4 s ago.** *Draw it*": the name as it can be asked for, with the unit in it). The blue button moves with the step, and the head says the new truth: "Nothing has arrived yet" becomes "Your first sample is here".
- **No dashboards, no monitors**: a table of what to start from, each row with what it shows and what of this tenant it is drawn from, and *Use*. The first is blue. If nothing here can be made yet
  (section 12) the rows are links to the documentation, and there is no *Use*.

## 9. Settings and keys

Screen: `settings`. Head: "Settings", the line whose key this is and what it may do, *Sign out*. Left the keys; at the right, from 1200 px, Theme and API (under the keys when narrower).

- The keys' section has its title and *New key* (blue) on one row, then the table: Name, May, Made, Last used, `⋯` (*Replace…*, *Turn off*, *Delete…*). "(yours)" stands after your own.
- A new key opens a dialog, and shows its secret once (Secret). What cannot be taken back is asked for in a dialog; what can is done, and undone.
- A key without `admin` sees the same page without the keys and says why: "Your key may not see the keys of acme-prod."

## 10. No page at this address

Screen: `not-found`. Written by the gateway for anybody, so it needs no script and no sign-in, names no tenant and does not repeat the address. The bar without search and without a tenant; "No page at this address"; "It may have moved, or the link may
be cut short. If somebody sent it to you, ask for the whole link."; *Open viz* (blue), *Read the documentation*. It answers 404.

## 11. The wall

Screens: `wall`, `wall-quiet`, `wall-old` (viz does not answer; nothing fired when it last did), `wall-old-firing` (and something did), at 1920 by 1080 and 2560 by 1440. A dashboard at `?wall`, opened by *Full screen*: no bar, no controls, no pointer.
It is for a screen of at least 1200 px, whatever the window: on a smaller one its smallest words would be under 11 px. There *Full screen* is left out, and `?wall` shows the dashboard as usual.

| Row | What | Size at 1920 px |
|---|---|---|
| Head | name, clock | `wall-title` 44 px |
| Band | what fires here in the words of the dashboard's line, and at the right what fires elsewhere. Three looks, the first that is true: `critical-fill` while something fires here that nobody has, or did when viz last answered; `warn-fill` while viz does not answer; `sunken` otherwise: "Nothing fires. 34 monitors checked in the last minute." | `wall-band` 72 px, words 28 px |
| Numbers | up to four | `wall-figure` 104 px |
| Charts | two in a row, two rows at most; the names and last values at the right of each plot | lines 3 px, axis 17 px, names 22 px |
| Foot | tenant, day, zone, range · age and page | 17 px |

Every size is a multiple of `wall-unit`, so the picture is the same on every screen. Nothing scrolls: what does not fit is on the next page, shown for 20 s each, and the
page with what fires is shown first. A key or a move of the mouse shows how to leave ("Esc leaves full screen") for 3 s.

**A wall that could not be read again for a minute** must be told from a quiet one across the room, and never says "Nothing fires" when it does not know. The band says it: "◆ **Not updated for 5 min:** viz does not answer.
Nothing fired at 15:11."; while something fired that nobody had, that stays first, "■ Firing at 15:11: …", and the age stands at the right. Under it every figure is `ink-muted` and has lost its mark ("Read at 15:11" in place
of its state), and each line ends at the last reading, before the plot's right edge.

## 12. What viz cannot do yet

Drawn where they will stand, so that the place is kept. **Leave them out until they work**: not grey, not "soon".

| Act | Its place |
|---|---|
| Add to dashboard, New monitor | Explore's answer row, for metrics only; *New monitor…* also in a panel's `⋯` |
| Edit, History, Delete | last group of a dashboard's `⋯` |
| New dashboard, New monitor | the row of a list's head, last before `⋯` |
| Use | the tables of section 8 |
| Stay signed in | section 7 |
| Opened last | the search with nothing typed |

How these work is designed in `flows/v10/`.
