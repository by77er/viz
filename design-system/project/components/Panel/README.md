A titled region that holds one chart, one table or one number: `vz-panel`. Charts are specified in Chart, numbers in Stat. (What version 9's pages still draw, `vz-panel-head` with `vz-panel-meta`, is at the end.)

- A `hairline` `ink` rule above the title is the only chrome. No box, fill or shadow.
- **One row** (`vz-panel-row`, `control-sm` tall): the title, its unit in `ink-muted` (`vz-panel-unit`), and at the right (`vz-panel-acts`) what differs from the view, if anything, and `⋯`. Then the plot. No description, no range, no step, no age, no link and no second menu round it: they are the view's, or in the menu.
- **The menu** ("More about ⟨title⟩") is always drawn, never only on hover: a finger and a keyboard have no hover. It begins with what a person should conclude from the panel, in a sentence, and how each point is made ("Each point is the highest of 6 min."); then *Open in Explore*, *Open alone*, *Show as a table*, *Show as text*, *New monitor…*, *Copy link*. The words of each act are the same on every panel.
- **What differs from the view** stands at the right of the title, and only then. Where both do not fit on one row it takes a line of its own under the title, at the left (two panels of six columns on half a screen, a phone): a title is never broken to keep a state beside it, and the menu stays at the row's right edge.

| | In the row | In the plot's place |
|---|---|---|
| it failed | "No answer", the critical mark | `vz-panel-missing`, as tall as the chart with its line of names: what happened, what answers sooner, *Try again*, *Open in Explore* |
| it is older than the view says | "Not updated for 5 min", the mark of a warning; since when and why is in its menu | the plot as it was |
| it still shows another range after 2 s | "Previous range" | the plot as it was |
| another author than the view's | "incident-agent made this" | |
| it is being changed | "New", "Changed", "Would be removed" | |

- **Everything the row says is about the data on screen, never about the request in flight.** Title, unit, legend, accessible name and text form come from the result that is drawn.
- **One age in the head never hides a panel that stopped**: the head counts ("8 of 11 panels updated just now") and the panel says it itself.
- **A panel whose menu would hold nothing but its description** still has one. A panel that is alone in its view may hold another control in the menu's place: the range control on a monitor's graph.
- **Open alone**: the view's head stays, and in the grid's place stands the one, large (`plot-view`), with its series in a table beside it (`vz-beside`) and *All 11 panels* beside its menu. With a finger it is where a chart is zoomed.
- **While a dashboard is changed** a strip of acts stands above the row (Arrange).
- Dashboards put panels in `vz-grid` inside `vz-dashboard`: twelve columns from `breakpoint-wide` of dashboard width, six from `breakpoint-narrow`, one below, where numbers stay two to a row. The titles of a row stand on one line and its plots begin and end level, because no panel has a line that another has not.
- `vz-group` puts a title in `label` over some of a dashboard's panels.
- **Waiting.** A panel reserves its final height before its data arrives (a chart from its tokens, Chart; a table from its row count; a message in a chart's place the chart's whole height), on every pointer, so nothing below it moves when the result lands, comes late or does not come. It is `aria-busy` until then. Only a state that takes a line of its own makes it taller, by that line (`tools/audit.mjs`, `still`). When a whole dashboard waits every panel stands there with its title and its room, what has answered is drawn, and the view's line counts, once ("Reading 11 panels. 4 have answered."). Where one region waits by itself `vz-progress` is the first child of `vz-panel-body` and lies over the strip above the plot or the first row (`--strip`: `space-4`, `control-touch` with a coarse pointer), on `ground`: it never covers data, a unit, a tick or a column head.
- If a read fails, what is on screen stays, and from the first failure the place that says its age says "Not updated for 5 min" with the warning mark: the head of the view, or the note at this panel's title when it is late alone. The reason is said once on the page.
- **Keyboard**: the menu, then the plot (one tab stop, Chart), then what the panel holds.
- **Touch**: `⋯` is drawn 24 px and takes 44 px round its centre, which reaches into the space above the title and the strip over the plot, where nothing else is pressed.

**Version 9's head** (`vz-panel-head`, `vz-panel-meta`, `vz-panel-note`, `vz-panel-desc`): title, a line of range, step and age, "Showing the previous query", and a description under it. Its age keeps the room of its first minute's words (`data-room`), so nothing beside it moves while it counts. It stays until the last page is rebuilt; nothing new is made with it. Why it went: on a dashboard of twelve panels it said the same range, step and age twelve times, and stood 60 px between every title and its plot.
