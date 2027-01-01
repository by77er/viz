# Where each thing of today's app stands in version 10

Nothing that works today is lost when a page moves to the new parts: each thing has one place here. Today is the app of
January 2027 (D122 included); the places are described in `../../project/views.md`. A row in *italics* leaves, and says why.
Whoever moves a page checks its rows off.

## Every page

| Today | Version 10 |
|---|---|
| Two rows at the top: product, sections, account; then the page's own | One bar: mark, sections, search, the tenant's menu |
| Command palette (Ctrl or Cmd K, and a button) | The search field in the bar, same keys. It finds what needs attention, monitors, dashboards, metrics and labels first, then the commands |
| Account menu: whose key, Settings, Help, theme, Sign out | The tenant's menu, with Keys and Documentation; on a phone the person's icon |
| The count of what needs attention, in the list of monitors only | Beside "Monitors" in the bar, on every page |
| "Updated 12 s ago", "Not updated for 5 min: viz is busy" under each title | The same words in the head's row, with Read again beside them; the reason in the head's line |
| Banners: no network, a wrong device clock, a key that no longer works, a recording, something deleted | The same banners, above the head, once |
| *Breadcrumbs above a page's title* | The bar marks the section, and the browser's Back goes back. A dashboard opened from Explore has the browser's Back as well |
| Page error with "Load it again", and the text of the error | Head and line in the view; the error's own words in the `⋯` |

## Explore

| Today | Version 10 |
|---|---|
| Query editor with suggestions and details, Run query, Cancel, the time a query takes | The same field and button in the second row; waiting and *Cancel* in the answer's line |
| A mistake with its place, and the fix as a button | Under the field: the sentence and the fix; viz's own words are the first line of the `⋯` |
| Range: nine spans, two typed times, earlier, later, "Query the chart's range" | The range control: words, two arrows, and a panel with the spans and the typed times. A zoom is a range, and the panel's first row undoes it |
| Step; unit | *Step* in the first row with the unit in its menu; both in `⋯` on a phone |
| Chart, Table, Text form, JSON | The same four in the answer's row; in `⋯` on a phone |
| Legend with sorting, one series alone, several, "Other", "Colour the eight largest", "Show 50 more" | The table of series beside the chart, the same acts |
| How many series and samples, which step, how long it took | The answer's line says how many and the one thing to see; step in its control; points and time are the first line of the `⋯` |
| *"The query that is shown" under the field while another is typed* | Said only when it matters: the last result stays and the answer's line begins "The previous query's result." |
| Copy the text form, copy JSON, copy the address | The view's `⋯` |
| First visit: what to start from | What is received, the busiest first; a press draws it |

## Dashboards

| Today | Version 10 |
|---|---|
| The list: search, tag, name, purpose, owner, when it changed | The list: field and tag in the head's row; six columns, of which two stay on half a screen and on a phone, the rest in a line under them |
| Title, purpose, owner, revision, "All 12 panels answered in 1.2 s" | The name; purpose or what fires in the line; revision, panels and refresh in the head of the `⋯`'s menu |
| Variables, one field each in a row of their own | Beside the name, a button each; one button from four on and on a phone |
| Range, Refresh, Full screen | In the head's row |
| *Each panel: range, step, age, "Text form", "Open in Explore" drawn round it* | Once for the page; a panel says only what differs from it. Its acts are in its `⋯`, which is always drawn |
| A panel's description | The first line of its `⋯`, with how each point is made |
| Figures with state and threshold in words, table with "Show more", notes | The same: number, table, note |
| A panel that failed, waits, is old, was limited, has no data | The same states, in the plot's place and in the panel's row |
| Dashboard as text, for a person and for an agent | The view's `⋯`: Show as text, Copy for an agent |

## Monitors

| Today | Version 10 |
|---|---|
| The list: All and Need attention, a field, the digest, one line a monitor with state, value, who was told | The list with a third choice, Silenced; six columns; what fires and nobody has stands first, then what cannot be watched |
| A monitor: state in words, since when, who has it, who was told and whether that arrived | The state's sentence and the line under it; what did not arrive in "What happened" |
| Acknowledge, take it back, Silence for 15 min, 1 h or 4 h, Undo for 60 s | The head's row, first; Undo in the head's line |
| Chart with the threshold, its own range | The panel under the head, its range control in its row; the part past the threshold is washed and the highest point named |
| Several alerts of one monitor, each with its labels and its own acknowledgement | A table above the three columns; an alert's acknowledgement in its row |
| Runbook, dashboards, the query in Explore | "Find the cause", the runbook first |
| Definition: query, threshold, no data, interval, owner | "What it watches" |
| History, deliveries, what an agent said of it | "What happened"; an agent's words as a claim under "Find the cause" |
| Monitor as text | The view's `⋯` |

## Settings and keys, signing in, no page

| Today | Version 10 |
|---|---|
| Whose key this is and what it may do, theme, API address and version, Sign out | The line and the head's row; Theme and API at the right, under the keys when narrower |
| Keys: make, replace with an overlap, turn off and on, delete by typing the name, last administrator's key, agents' keys by day | The section "Keys" with *New key* in its row; each key's acts in its `⋯`; the same dialogs |
| A new secret is shown once, with the command to try it | The same dialog |
| Sign-in: the field, why a key was refused, where the link leads, Documentation | The same, in one column beside an example from 1200 px on |
| The approval page for an agent (`/connect`) | Stays as it is (D107): it has no bar and no sections on purpose |
| *A line of JSON at an unknown address* | A page with the bar and two ways on, written by the gateway |
