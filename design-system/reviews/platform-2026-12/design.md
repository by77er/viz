# Design review of the whole product, December 2026

By an interface designer who had never seen viz (`ds-design`). A review of the product, not of a change.

**What I looked at.** The app at `c98a86f1`, run from its own worktree on the development mock: every view and state,
both themes, 1440 and 400 px, and 1920 and 2560 px for a wall and a large screen. The deployed review stage, as a
newcomer with an empty tenant, then with an hour of a small shop's metrics and a dashboard that I made through the API.
The public docs. The design system and its rubric. My judgement was written before I opened any earlier review; "New and
known", near the end, says what they already knew.

**What the numbers are.** Measured here, in the page itself, with the mock's banner removed, at 1440 by 900 and 400 by
800 px unless it says otherwise. The share of a screen that is data is the area between a plot's axes. Numbers for a
proposal are measured the same way on its mock-up. What I say about other products is from knowledge.

**Levels.** *Major*: in a common case a person is misled, stopped, or cannot see what the page is for. *Minor*: a rough
edge. *Nit*: taste. Legibility and wording are `ds-readability`'s and are here only where they decide the design.

**Short of time?** Read the verdict, look at the picture under "The whole, with eyes half closed", then go to "If we did
only five things".

## Verdict

viz looks like one product, made by people with taste, restraint and an unusual respect for the truth, and nobody has
edited it. The parts are better than most of what is on the market: the type, the quiet charts, states that say exactly
what they know, an acknowledgement with undo. The screens are not. The system's first principle is "the data comes
first", and on the first screen of a dashboard the data gets nothing: four numbers, no chart, under 376 px of head.
Explore gives its chart 15% of the screen, a monitor 10%. Every form, caption and link was judged by itself; whether a
page needs them all was asked once, in November, and left open. So the page says everything, several times, at one
volume. It also begins badly: the first words anybody reads are "No API key in this tab", and they read them again in
every tab they open. Most of what follows is removal. If these views were pull requests I would reject the dashboard,
Explore and the sign-in, approve the monitor and the Monitors list with changes, and approve the dashboards list,
Settings and the docs.

## What I felt, in order

- **On call, 03:51, phone, dark.** I opened the address of the monitor that fires, in a new tab, as an alert's link
  would. "No API key in this tab." Everything I came for is behind a secret of some 60 characters. Then, inside: relief.
  *Firing since 03:47 (4 min)*, who was told, one green button. It is the best moment in the product. Then: how bad is
  it, 3% or 80%? The head does not say. I scrolled past a form and past PromQL to the graph.
- **My first dashboard, on the stage.** "This app reads dashboards and cannot make one yet." So I wrote JSON. The API
  refused it with the best error message of its kind that I know: four errors, each with its path and what to add. The
  second attempt worked. The page came up fast, showed me two numbers, and no chart.
- **A manager glancing at the wall.** I could not tell whether we were fine. I saw four green marks of 8 px, so I
  supposed we were. In fact one checkout in fifteen was failing and its team had been called.
- **On a train, phone.** I ran a query in Explore and got a form. I opened a dashboard and got eleven screens.
- **The rest.** Calm, sober, literate. Handsome in the dark. By the end I trusted the sentences, and had read far too
  many of them.

## Keep

1. **The truthfulness of every state.** Old data says which range it shows; a failed act says that nothing changed. I
   know of no product that does this so well. Say it once a screen, not once a panel.
2. **The type.** Two faces, few sizes, light large titles. It is the brand; it needs nothing more.
3. **The drawing of the charts.** Quiet grid, zero on the axis, thin lines, colours that stay with their series, a
   crosshair that turns the table's "Last" into "At 10:43" and never covers the data. Everything but their size.
4. **State as shape, word and colour**, and colour for nothing but state, action and series. Because red is so rare
   here, it will work the day it is used properly.
5. **The Monitors list.** State, since when, value against limit, who is told, in one line a monitor. The best view, as
   long as it is fresh (finding 3).
6. **Acknowledge and Silence**: undo in place, and a menu that says what stops, until when, and what goes on.
7. **The dark theme.** Chosen, not inverted.
8. **The API's errors, and the docs' calm.**

## The whole, with eyes half closed

![Dashboard, Explore and monitor, blurred and without colour: today above, proposed below](17-squint.png)

This is the test the rubric's Hierarchy row asks for, applied to whole screens. Blur a good operations screen and the
shape of the data remains. Blur these and what remains is a form, then a paragraph, then a number or a small line. The
two dashboards on the left hold the same data, with an incident at 09:48. Below you see it at once. Above it is not on
the screen, and the question printed under the title is "is anything unhealthy".

## Findings, by their effect on a person

### 1. The way in is a locked door, and it locks again in every tab. Major

![Sign-in, today and proposed](06-way-in.png)
![A link to the monitor that fires, on a phone: three screens today, one proposed](10-monitor-phone.png)

- The product's address opens on something missing. No mark, no sentence that says what viz does for me, no example, no
  link to the docs. The bar offers five sections; three of them show the same form. An agent that asks the same address
  for Markdown is told what viz is. A person is not.
- The key lives in the tab, so every link that opens a tab asks for it: one from a colleague, a bookmark, Ctrl and click
  on "Open in Explore" (tried on the stage).
- An alert has no link to its monitor (`ruler/src/payload.ts`: its title leads at best to one general address, if
  somebody has set one). So for the person who was paged, acknowledging takes nine acts: open viz, the password manager,
  copy, back, paste, Sign in, Monitors, the monitor, Acknowledge. Five are about the key.
- D79 chose the tab because "a link and a reload are Explore's main path, and a tab is the smallest lifetime that keeps
  them". A tab does not keep a link. The same entry names the way out: "a session cookie the page cannot read".
- Nobody without a key can see the product. The demo's address answers "This demo has ended" and links nowhere, the 13
  pages of docs hold no picture, and the first step of Getting started needs a key to make a key.

**Proposal.**
1. *A session.* Exchange the key once for a cookie: `__Host-` prefix, `HttpOnly`, `Secure`, `SameSite=Lax`; 30 days when
   "Stay signed in on this device" is ticked, else until the browser closes; tied on the server to the key's id, so that
   deleting the key ends it; requests that change something also check `Origin`. It is what D79 names as the next step,
   and it does not have to wait for accounts of persons.
2. *The page.* No bar. Left column 560 px, content 400 px wide from x 72: the mark and name; at y 200 a `display`
   heading "See what your services are doing"; one `body` sentence; the field (40 px, 44 with a coarse pointer, "Show"
   inside it); the tick; one blue button of the column's width; "No key? …" in `small`; at the foot Getting started,
   Connect an agent, Documentation. Right: `sunken`, one real chart of the example with its incident named. Under 1200
   px the right side goes; under 640 the column has 16 px at each side.
3. *A link in the alert*, to the monitor itself. With a session it opens the monitor; without one, the same column with
   the title "Sign in to open this monitor", and then that monitor.
4. *An example that is always on*, read only, behind "Look around it without a key". It is also the docs' pictures.

### 2. A dashboard shows its furniture, not its data. Major

![The same dashboard today and proposed, 1440 by 900](01-dashboard.png)
![Where the height of a panel goes](11-panel.png)
![Phones: dashboard and Explore, today and proposed](02-phones.png)

| 1440 by 900 | Today | Proposed |
|---|---|---|
| From the bar to the first panel | 376 px | 110 px, 150 while something fires |
| The panel of one number | 342 px | 98 px |
| The panel of a chart, and its plot | 510 px, 156 px (31%) | 255 px, 174 px (68%) |
| Charts on the first screen, share of it that is data | 0, 0% | 4, 34% |
| At 400 px: first plot at; twelve panels | 2,312 px (third screen); 8,776 px, eleven screens | 476 px (first screen) |

- Each of twelve panels prints its step, its age, a "Text form" and one or more links to Explore. Six have a row for two
  zoom buttons. A chart with four series names them twice, at the lines and in a table. The threshold of a number is
  stated, then its state, then the threshold again. By the presence test ("a yes to 2 … is removed") all of this goes.
- Figures in a row stand on two baselines, and plots in a row start 18 px apart, because a description took a second
  line. The room kept for names makes plots 504 px wide in one row and 632 in the next. Nobody can read across or down.
- My own dashboard of four panels, made the way the product wants, has no chart on its first screen either.
- The team already drew something better: `flows/shots/2-dashboard-1440-light.png` has the range in the head and its
  four figures on one line in about 150 px.

**Proposal.** One head row, and a panel that is a title, a plot and a legend.
- *Head, 48 px*: `title`, the intent under it on one line (`ui`, `ink-secondary`, cut with its full text on focus or
  hover); at the right "Updated just now", refresh, the range control, full screen, more. Revision, author and panel
  count go into more; "Panels or Text" too.
- *The range control*, one component for every view, 32 px (44 coarse): `‹`, a clock with the range in words, `›`. It
  opens the presets, From, To, the "Read as" line and the time zone, 320 px wide on `raised`. It replaces four rows.
- *Section titles* in `label` above the rule, not `heading` below a gap.
- *Panel*: the 1 px `ink` rule, 10 px, a 20 px title row (title, unit in `small` `ink-muted`, `⋯` at the right with a 44
  px hit area on touch), the plot, one legend line. `⋯` holds the description, Open in Explore, Text form, Table with
  min and max, Copy link. On touch a tap on the plot opens the panel alone, with the zoom buttons.
- *Number*: the figure in `display` with its unit, a neutral sparkline 136 by 32 at the right edge, one state line that
  says the limit in it: "Under 2%", or past it, with a 12 px mark and in `ui-strong`, "Above 2% since 03:42".
- *Chart*: axis 44 px at the left of every panel, nothing kept free at the right. The legend is one line (two where
  names are long): under the axis, in its type, the word "Last", which turns to "10:43" under the pointer; then swatch,
  name and value (`data`); what is not named is counted, "and 32 more".
- *A panel that differs says so itself.* The head gives the age of the oldest panel. One that could not be read, or
  still shows another range, says it in its own title row with the mark. Silence then means that nothing is wrong.

### 3. A dashboard says all is well while a monitor fires, and neither it nor the Monitors list looks again. Major

![The wall screen at 03:51, today and proposed](03-wall.png)
![The Monitors list, three hours later](22-left-open.png)

- At 03:51 in the mock's night two monitors fire, and one of them pages. "Services overview" shows "Within its
  thresholds" four times. It is not wrong: the ratio over all services is 1.11%. But under its bar the page that asks
  "is anything unhealthy" does not contain the word monitor, firing or alert. The team's own drawing of it had a line
  that led to the firing monitor (`flows/shots/2-dashboard-1440-light.png`); the app lost it.
- Nothing reads again. I opened the pages at 03:51 and let the browser's clock run three hours. The dashboard sent 17
  requests to draw itself and none after: at 06:51 it still reads "00:51 to 03:51 (now)" with four green marks. The
  Monitors list sent 3 and none after: "Pending since 03:47. Fires at 03:57 if it holds", at 06:51. It has no button to
  ask again either. Only the page of one monitor reads again, every 30 s.
- The one sign is "updated 3 h ago", in the quietest ink there is. It is honest, and on a wall nobody reads it.

**Proposal.**
- *Read again.* Do this first; it needs nothing else from this list. While the page is visible, and at once when it
  becomes visible, the lists read again every 30 s, and a dashboard as often as its `time.refresh` says (the field
  exists and the app ignores it), or else each panel at its own step: 30 s here, half an hour for a week. A wall of
  these twelve panels is then about 50,000 requests a day (modelled: the 17 of the first drawing, every 30 s). When
  reading fails, the panel and the head say "Not updated for 5 min" with the warning mark.
- *A line of what fires*, under the head, 32 px, only when something does: the critical mark, "2 firing", then each
  monitor's name, value, limit and age as a link. First those whose query shares a metric or a label with the dashboard.
- *Full screen*, one press: no bar, no controls, no menus. Title and clock in `display`; the firing line as a band 72 px
  high in `red` with white words of 28 px; figures of 104 px; charts with 3 px lines, 17 px axes, and names with values
  in a column of 180 px. Everything on one screen: what does not fit is paged every 20 s, never scrolled.

### 4. The monitor page says since when, not how bad. Major on a phone, minor on a desk

![The monitor page, today and proposed](09-monitor.png)

- The head is excellent and lacks the number. It is a line of the details on the right ("Message, as the ruler rendered
  it at 03:51") and a cell under the chart. On a phone it is on the second screen, and so is the graph (its plot starts
  at 812 px).
- Between the head and the graph stand a form for the time (four rows) and two lines of PromQL.
- Nothing in the graph of a red alert is red. "Firing" is struck through by the marks it names, and the threshold's
  label by a grid line and the curve.
- After "since when" and "how bad" the question is "where". The page answers with one link, below the chart, to the same
  query in Explore. No link leads to a dashboard.

**Proposal.** In this order:
1. The name (`title`); mark, value and limit (`heading`): "6.7% now, limit 2%"; one line: "Firing since 03:47, 4 min.
   Nobody has it yet. checkout-oncall was told in Slack at 03:47."
2. Acknowledge, "Silence…" and `⋯` on the title's line at the right; on a phone a row of 44 px with Acknowledge the
   widest.
3. The graph at full width, 380 px (226 on a phone), titled with what it measures. What is past the limit is filled with
   a wash of `status-critical`; the limit's label stands where the line is free; the highest point has a ring and its
   value. Under the axis a strip of 4 px shows the state over time (pending, firing), with the times in "What happened".
4. Three columns: *Find the cause* (runbook, "Break down by route", Explore, dashboards with this service), *What it
   watches* (query, when it fires, whom it tells), *What happened*.

### 5. Explore is a form with a chart under it. Major

![Explore, today and proposed](04-explore.png)
![Explore on a 2560 px screen](05-explore-wide.png)

- Twelve boxed controls, then a plot of 156 px. The query is printed twice, 240 px apart; the range three times; the
  step twice. The title says "Explore" under a bar that says "Explore", and the panel's title is "Query result".
- After a query on a phone the first screen shows no answer (the plot starts at 892 px).
- The plot does not grow with the screen. At 2560 px it is 2,332 by 156 px, a ratio of 15 to 1, with 45% of the screen
  empty under it. A series' name is at one edge of the table and its numbers at the other, more than 1,100 px away at
  1440.
- An empty Explore says "Type a query in the field above. Metric names, label names and label values complete from the
  data": it knows what there is and does not show it. The list of examples under it in my pictures is the mock's; the
  product has none.
- A mistake is explained 280 px below the place where it was typed, by the number of its character.

**Proposal.**
- *Row 1, 32 px*: Metrics, Logs, Traces at the left; at the right the range control, "Step 15 s, unit /s" as one menu,
  Run query. No title.
- *Row 2*: the query, full width, one to six lines, with metric names in 500 `ink`, functions in `ink-secondary`,
  punctuation in `ink-muted`: structure without colour. An error is a wavy line under the mistake and a sentence
  directly below the field.
- *Row 3, 32 px*: "4 series", one sentence that gives the answer ("Highest: catalog, 572 at 12:30"), then Add to
  dashboard, New monitor, `⋯` (Copy link, Download), Chart, Table, Text, JSON.
- *The plot takes the rest of the screen*: height is the window's less 236 px, at least 320 and at most 720. The table
  is a column of 312 px beside it from 1200 px up, under it below that, and only as wide as its names and numbers need.
  Data goes from 15% of the screen to 49%.
- *Empty*: the metrics received, one a row, with type, number of series and a sparkline; a press draws it.

### 6. The bar cannot find anything, cannot grow, and does not say that something burns. Major

![Searching for the service that is on fire](07-search.png)
![The bar on a phone: today, with the two planned sections, proposed](08-bars.png)

- Ctrl K opens a list of commands that only Help mentions. "checkout" matches nothing, with three monitors and a
  dashboard of that name.
- With Traces and Logs, as `flows/build.mjs` has them, the bar on a phone becomes three rows, 144 of 800 px. D92's
  promise that the sections are never split does not hold for six.
- "viz" is not a link. The mark exists only as the favicon. The tenant looks like a link and is not. Only the Monitors
  page tells you that monitors fire.

**Proposal.** 48 px at every width.
- Mark and name (home), Explore, Dashboards, Monitors with the critical mark and the number that fire, a search field of
  280 px ("Search or jump to", Ctrl K), the tenant as a menu: Settings, Keys, theme, Help and docs, Sign out. Below 640
  px: the mark, three sections, two icons in 44 px boxes. As drawn, with gaps of 14 px, it needs 392 px; gaps of 12 make
  it fit the 390 of many phones. At 360 px the mark goes, and at 320 the two icons share one button (both tried).
- *Logs and traces are modes of Explore*, not sections: the same range, the same query field, the same "Add to
  dashboard" and "New monitor". The planned pages repeat about 230 px of head each, and a person who follows an incident
  from a metric to a log would lose the range at every step.
- *Explore is the editor.* A panel or a monitor is a query with a frame. "Edit" on either opens it in Explore with the
  frame's fields beside the chart, so two editors need no pages of their own.
- *Search finds things first*: monitors with their state and value, dashboards, metrics and label values, then commands.
  640 px wide, rows of 32, the state's mark at the left, the reason to choose at the right.

### 7. A newcomer has nothing to press. Major until the editors exist

![Three empty pages](18-first-run.png)

An empty Dashboards page explains what a dashboard is and names the HTTP route that makes one, without a link. The docs'
page on dashboards lists and changes them and has no example that creates one; that every panel needs a `description` I
learned from the refusal. For a monitor the key I was given was not enough (403, the scope `monitors:write`): first
Settings, another key, then JSON.

**Proposal.** *Now*: put the link and a complete example with a Copy button on the page and in the docs. *With the
editors*: Dashboards offers three rows with "Use" (Service: rate, errors, duration; Hosts; Blank), drawn with the
tenant's own metrics; Monitors says "Start from a chart" and opens Explore. *With no data at all*: every page shows the
same block, one command with the tenant's address and key already in it, and a line that changes to "First sample
received 4 s ago".

### 8. One measure, two scales, on one dashboard. Major

![Two p95 panels of one dashboard](12-same-measure.png)

"Checkout path" asks: when checkout is slow, is it checkout or orders behind it? Both panels come from one fragment, in
one unit, seconds. The app draws one to 3 s and the other to 1,000 ms (one above the other on the page). So the
incident, 2.2 s, stands lower than the 0.8 s that orders takes all day. On "Services overview" the legend of the same
measure says 0.1, 0.1, 0.8 and 0.5 s, beside a figure that says 293 ms: it rounds away what one would compare.

**Proposal.** The display unit belongs to the dashboard: panels with the same unit use the smallest that any of them
needs. Panels of one fragment also share the value axis. A legend has three significant digits, like the figure.

### 9. Charts do not share time. Minor, and the first thing an expert misses

![The crosshair in one chart of a row](13-crosshair.png)

Point at a moment in one chart and only that chart answers. Its neighbour, drawn over the same three hours, stays still.
So the question a dashboard exists for, what else happened then, is answered by eye, between axes that do not line up
(finding 2).

**Proposal.** The pointer's time belongs to the dashboard: every chart draws its crosshair and turns its legend's values
to "at 10:43". A drag on any chart sets the dashboard's range, with a way back in the range control.

### 10. Everything has the same outline, so nothing leads. Minor alone; it is why the product looks like a wireframe

![What stands above the answer in Explore, today and proposed](19-controls.png)

Every button, segment, menu and field has the same mid-grey line, because a rule asks 3:1 of every control's border. The
one accessibility requirement behind it (WCAG 1.4.11) asks for that contrast only where the line is what tells you that
there is a control. A field needs it. A button with a word on it does not.

**Proposal.** `rule-control` for fields and ticks only. Buttons and segments take `rule`; the least important have no
line until hover. And draw the icon set the system says it does not ship yet: 16 px, a stroke of 1.5, `currentColor`,
thirteen of them (chevrons left, right and down, clock, refresh, full screen, more, search, external, plus, tick, close,
person). The words stay as names for screen readers and in tooltips. "Show earlier" and "Show later" become two arrows;
nothing else needs to change.

### 11. Eight lines of noise. Minor

![CPU of twelve pods](15-many-series.png)

Eight lines of 2 px, four dashed, over a grey band. A hump and a spike can be read; the rest is a braid. The dashes are
right as a second sign (I checked the palette: without them slots 5 to 8 are confused with 1 to 4 by people who see no
red or green), but a dash needs a calm line.

**Proposal.** Above six series, colour the four largest at 1.5 px and draw the others in one grey at 1 px, each lit from
its row or the pointer; offer "Colour eight".

### 12. Buttons that move when they are pressed. Minor

![The head of one monitor in five states](14-actions.png)

Acknowledge has four places and Refresh three. When an acknowledgement fails, the button jumps from the right edge to
the left, away from the pointer that is about to try again.

**Proposal.** A fixed row: the first button has a constant place and changes its word (Acknowledge, Unacknowledge); what
happened is a line of its own under the head, always in the same place, with Undo or Try again at its end.

### 13. A blind monitor is the quietest of all. Minor

![The Monitors list at the same moment](20-blind.png)

"Cannot be evaluated" has a grey dash, the mildest mark of all, and stands below a monitor that somebody silenced. It is
the one state in which nobody will be told and nobody chose that (`ruler/README.md`: a failing expression marks the rule
and leaves its alerts as they were). **Proposal.** The warning mark and the reason, which the API already sends: "Blind,
nobody will be told: unknown function rate_over_time". Directly after what fires, before what is only pending or
silenced. When nothing fires, the bar carries this mark.

### 14. "Not verified", on every line. Minor

![A dashboard written by an agent](16-agent.png)

The mark is right and rare in this industry. Repeated on each title, description and threshold, it is wallpaper by the
second panel. The system asks for exactly this ("where it is read, not once per page"), so the rule has to change, not
only the page. **Proposal.** Once in the head for a dashboard that an agent wrote. Again on a panel only where its
author differs from the head's, and always on a claim that a person could act on.

### 15. The address nobody designed. Minor

![An unknown address](21-unknown.png)

A mistyped address answers with raw JSON on the stage, and inside the app with "Not Found", unstyled, against the left
edge. Everything else that can go wrong here was written with care. **Proposal.** Keep the 404 and D79's rule for the
API's paths. Where a browser asks for HTML outside them, answer with the docs' 404 page and links to the three sections.

### 16. Small things. Nits

- Lists of two facts are 1,392 px wide: Settings and Help leave more than half of the screen empty beside short lines.
- One dashboard in the tenant gets a search field, a disabled tag filter, "1 dashboard.", "Read just now." and "By
  name."
- The state's text sits 1 to 2 px below its row on "Cannot be evaluated" and "Pending".
- On a wide screen the last value's sentence runs into the state's mark: "to 03:51.□ Within its thresholds".
- "Show 20 more of Other" touches the lines of its row.
- A lone number leaves three quarters of its row blank (picture 16): let the panels of a row share its width.
- Help is seven paragraphs about the interface. What Explore needs explained belongs in Explore.
- Text from the inside: "as the ruler rendered it", "Message template", "Kind: a key".

## One product or parts?

One product. The same hand drew every page, and that is rarer than it sounds. What is missing is not taste but an
editor: someone who reads the screen as a whole and cuts. The 4 px between two empty lists that the owner noticed got a
long and careful decision (D92). The study that asked why a dashboard begins with a form, which the owner had also
requested, has waited for one since November ("New and known"). The care is real and it is pointed at the wrong
distance.

| | |
|---|---|
| First five seconds | A field for a secret. After that, a form for a query |
| Hierarchy | Right on lists, dialogs and empty pages. In the views of data the controls come first |
| Rhythm | Exact between pages: every first region starts 24 px under its head. Loose inside a panel: 510 px around a plot of 156 |
| Density | Dense in words, thin in data: 305 words and no chart on a dashboard's first screen |
| Alignment | To 4 px between two pages, off by 18 px between two panels |
| Colour | An exemplary discipline. Then the one time red is needed, it is a square of 8 px |
| Type | The brand. One blemish: two faces inside one sentence |
| Wide screens | Not designed. A plot stretches to 15 to 1, a list to 1,392 px, and nothing uses the room |
| Charts | Beautiful and small. Quick to read with four series, a braid with twelve |
| Motion | Only what enters or leaves moves, and data never does. Right, and restful. One movement is missing that would explain something: a panel that opens alone, growing from its place in 180 ms |
| Icons | None. Words do the work of arrows |
| The corner | "viz" in the weight of a heading: a name, not a mark, and it does not lead home |

| | What they do better | What viz does better |
|---|---|---|
| Linear | One search finds any object; every row is one line; hierarchy by ink, not by boxes | Says what is true while it waits |
| Stripe | A figure is never alone: it has its line and its change. Docs with your own key in the example, and pictures | Calmer, less to learn |
| Vercel | The same black, white and type, with borders you hardly see; an empty page gives you a template | Colour kept for state and data only |
| Datadog | The screen is data. A shared cursor, a full-screen mode, tiles that turn red, the monitor's value beside its graph | Calm; and it says when an answer is partial or old |
| Grafana | Title, plot, legend, and a menu that waits. Kiosk mode. You can edit what you see | Consistency; honest states; a text form |
| Honeycomb | From "what" to "why": mark a region and see what differs. History of queries at the side | Reading one number quickly |

Nobody opens these tools for their looks. They win in the first ten seconds because the answer is already on the screen.

## The flows

| I want to | Today | Proposed |
|---|---|---|
| Acknowledge an alert, on a phone | 9 acts, of which 5 are about the key | 2: the link, the button |
| See how bad it is | Scroll one screen, read a table's cell | 0: it is in the head |
| Know which route causes it | Open in Explore, write `by (route)` by hand, run | "Break down by route" |
| Know whether anything burns | Go to Monitors | The number in the bar, on every page |
| Find the checkout dashboard | Dashboards, then read the list | Ctrl K, "che", Enter |
| Draw my first chart | Know a metric's name | Press one in the list |
| Make my first dashboard | Leave the app; JSON; two attempts | Run a query, Add to dashboard |
| Compare a moment across charts | By eye | Point at it |
| Put it on the wall | Not possible | One press |

What a newcomer would not find: the palette, solo from the legend, zoom by dragging, the example, the docs from the
sign-in, that a dashboard can be read as text by an agent.

Where the interface makes people think: "tenant", "scope", "ruler", "step", two range controls that are one, and which
of three printed ranges is the one that counts.

## View by view, against the rubric

Purpose, Hierarchy, Consistency and Charts are the rows that separate the views, so the others are together. *Speed*,
*Screen reader* and *Keyboard* I did not judge (see the end). "f2" is finding 2.

| View | Purpose | Hierarchy | Charts, consistency | States, touch, detail | As a pull request |
|---|---|---|---|---|---|
| Sign-in | Fails: a bar that leads back to the form (f1) | Holds | | Holds; same page for "first time" and "every tab" | Reject |
| Explore | Fails: query twice, range three times (f5) | Fails: the chart is third | Plot too small; time and unit true | Holds; the error is far from its cause | Reject |
| Dashboards list | Holds | Holds | | Nits (f16) | Approve |
| Dashboard | Fails: whole regions that repeat (f2) | Fails (squint test) | Fails: two scales (f8), all green (f3) | Two baselines, 18 px (f2) | Reject |
| Monitors list | Holds | Holds | Holds | Old within a minute and never asks again (f3); blind state too quiet (f13) | Approve with changes |
| Monitor | A form and a query before the graph (f4) | State first, graph fourth | Labels struck by lines | The row moves (f12) | Approve with changes |
| Settings, keys | Holds | Holds | | The best dialogs of the product | Approve |
| Help | Explains what the views should show | Holds | | Holds | Approve |
| Palette | Finds no thing (f6) | Holds | | Holds | Approve with changes |
| Docs | Holds | Holds | No picture | Holds; good on a phone | Approve |
| Unknown address | None (f15) | | | Not designed | Reject |

## The rubric itself

**It checks parts and cannot see a page.** Purpose and Hierarchy are the only rows about the whole, and both are judged
against a list that the author supplies. Nothing in it asks what is on the first screen, how much of it is data, how
often a fact is repeated, or how many steps a person takes. So a page can pass 24 rows and hold no chart, and Explore
passed them more than once while its plot lost more than a third of its height ("How it got here"). Rows have grown
where something once went wrong: "Many series" is about 390 words, "Hierarchy" 20.

**Rules that help. Keep them.** Labels that stay true to the data drawn. State as shape and word. Colours that stay with
their series. Undo in place. Budgets for speed. Touch parity. Real words and numbers from the first sketch. The presence
test, which is the best rule in the system and the least used.

**Rules that stop the product from being better.**

| Rule today | What it causes | Instead |
|---|---|---|
| 3:1 on every control's border | Twelve equal boxes (f10) | 3:1 on fields and ticks; `rule` on what has a word or an icon |
| "Every view has a text form", shown as a line | Twelve lines "Text form" on one page | One place in the view's menu and one in the panel's |
| Zoom by button, always visible | A row under every chart | Buttons with a coarse pointer, when the panel is alone |
| Step and age stated on each chart | "every 30 s · updated just now", twelve times | Once in the head; on a panel only where it differs |
| "Showing the previous query" on each panel | The same bold sentence in every panel | Once in the head |
| No icons until there is a set, so words | "Show earlier", "Zoom in", "Actions…" | Draw the set |
| `plot` is 200 px | The same strip on a phone, a desk and a wall | 200 is the least; a view with one chart fills the window |
| Names at the lines and a table | Each name twice, and plots of two widths | One or the other: the legend line on dashboards |
| Every compared number in `mono`, also inside sentences (`vz-qty`) | Two faces in one heading: "Firing since 03:47 (4 min)" | `mono` in columns, axes, code and readouts only |

**Three rows to add, all countable.**

1. *First screen* (blocker). At 1440 by 900 and at 400 by 800, is the answer to the author's sentence on the first
   screen? In a view of results at least a third of the desktop's first screen is data, and nothing stands above it but
   a title and one row of controls. The density study's `tools/measure.cjs` already counts such things; it belongs in
   `tools/audit.mjs`.
2. *Once* (major). Does each fact and each act appear once a screen? Print the count of repeated words and links.
3. *Way through* (major). How many acts from the link, the alert or the empty page to the answer? The number may not
   grow.

And one habit: before a release, somebody who did not build it walks four scenes (paged at night, first dashboard, the
wall, a phone) and compares the screens with the best of their kind, not with the previous version.

## If we did only five things

In this order. Each has its mock-up beside today's screen, with the same data at the same size.

1. **A door that opens** (finding 1; [the page](06-way-in.png), [from an alert](10-monitor-phone.png)). The session and
   the link in the alert first: of all proposals here they are the ones that change the night of a person on call. Then
   the page, then the example.
2. **The dashboard is its data** (findings 2, 3, 8, 9; [desk](01-dashboard.png), [phone](02-phones.png),
   [wall](03-wall.png)). One head row, panels of title, plot and legend, the line of what fires, refresh. Reading again
   can go out alone, at once: it waits for nothing else, and today a page left open says that all is well about a time
   long gone. Build the range control next: 3 and 4 use it too, and the density study's `patches/` hold a prototype of
   it.
3. **The monitor says how bad, then shows it** (findings 4, 12; [desk](09-monitor.png), [phone](10-monitor-phone.png)).
4. **Explore fills the screen with the answer** (finding 5; [desk](04-explore.png), [phone](02-phones.png)).
5. **A bar that finds things and has room** (findings 6, 7; [search](07-search.png), [phone](08-bars.png)). Before logs
   and traces get pages of their own.

2, 3 and 4 are mostly removal. New in the system: the range control, a panel head with a menu, the legend line, the
state strip, the icon set, full-screen sizes (figure 104, band 28, axis 17 px), a wash of `status-critical` at 18%, and
`rule` allowed on buttons. The mock-ups use the system's stylesheet and tokens and the mock's own numbers. They are
sketches of layout.

## New and known

After writing the above I read the earlier reviews of the app (`app-restyle`, `app-v9`, `page-spacing`,
`explore-layers`), of the system (`system-v1`, most of `system-v2`) and of the planned screens (`flows-v1`), searched
the others for my subjects, and found last, outside the reviews, a study of density
(`design-system/proposals/density/`).

**Known**

| Here | Where it was said | What became of it |
|---|---|---|
| f2, f5: most of the screen is not data | The density study, 28 November, at the owner's request. Of a dashboard's first screen 10% was data, on a phone 1% (it counts figures too); 79% of a number's panel was "chrome". It drew three ways out and advised one row of controls | Its judge: "This is the direction I would merge", after changes. Nothing was built, and no decision says why. Since then the number's panel has grown from 234 to 342 px |
| f2: figures and plots of one row on two baselines, 18 px | `app-v9/rereview.md` d2, 28 November | Left for the system, twice |
| f3, f9: nothing refreshes; no shared crosshair | `app/README.md`, among what is not implemented | No review and no decision weighs either |
| f5, f10: the toolbar outranks the chart in Explore | `app-restyle/review.md` M8, 18 November | Smaller buttons. Then the page got a title, two rows of fields and the query a second time |
| f6: the palette has no visible door | `app-v9/review.md` M1, 27 November | A Copy link button, so that no command depends on the palette |
| f6: the bar's second row on a phone | `page-spacing/review-2.md` N5, 9 December. Its first choice was one row | D92 chose two: four sections, the name and a button do not fit 320 px. Three sections and one button do |
| f3, f4, f7: a dashboard's way to its monitors, an alert's way to its cause, starting from nothing | `flows-v1/review.md`, missing flows 12, 1 and 4, November | Open |
| f12: the actions that move | `app-v9/rereview-r4.md` n-o2 and n-o3, 28 November | Left, 5 December |
| f15: a mistyped address answers with JSON | `public-docs/review-1.md` R6, 10 December, for the docs | The docs got a good page. The rest did not |

**The density study deserves a decision.** Two people who did not know of each other measured the same screens and drew
the same control. That is worth more than either report. I go further than the option it advises
([B](../../proposals/density/images/B-services-1440-fine-light-screen.png)), towards the one its judge rejected
([C](../../proposals/density/images/C-services-1440-fine-light-screen.png), with one menu for each panel), so I owe the
judge's reasons an answer:

| The judge against hiding | Here |
|---|---|
| One age for the page hides a panel that stopped | The head gives the oldest panel's age, and a panel that differs says so itself |
| The description was the only place that stated the limits | The state line states the limit: "Under 2%" |
| "Show earlier" and "Show later" were inside the menu | They are the two arrows of the range control |
| The legend's numbers did not say what they are, nor their unit | "Last" stands before them, the unit after the title |
| Least and most of the range were gone | In the panel's Table; the eye finds a peak faster than a column does |
| A newcomer does not guess "Actions…" | True, and I accept it: a person reads a description once and looks past it every day after |

**Put in by a review.** Four things that I ask to take out or to change came from one, each for a good reason: the line
"Thresholds: …" under each number (`app-v9` d1), the agent's mark on every line (D-B1, a blocker), the zoom buttons
(`app-restyle` M4: a finger could not zoom), the grey dash of a blind monitor (`app-v9` o3, which offered the other
answer too: "decide in the system that a monitor that cannot watch is critical").

**Judged the other way.** Also on 28 November a review found that "the twelve-panel dashboard reads well in both themes
at both widths", and rejected Explore because "Show 50 more" took 102 ms where 100 are allowed, while "everything a
person sees is approve-level" (`app-v9/rereview.md`). The dashboard's pictures were of whole pages: "Every image is the
whole page at device scale 1" (`app-dashboards/PR.md`). On such a picture the chart is there; on a screen it is below
the edge. The density study took its pictures of the first screen, on the same day, and found the opposite. A judge sees
what the picture shows.

**New**: green marks while a monitor fires; the Monitors list that goes old; the wall; the way in; two scales for one
measure; a search that finds no things; room for logs and traces; what the rubric cannot see; and that a page which was
measured and found wanting has only grown since.

**Beside the readability review.** [readability.md](readability.md) was written at the same time by somebody else, and I
read it after writing this. It arrives at some of the same places from the words: the answer below a phone's first
screen (its R5), what every panel repeats (R11), digits that hide a difference (R1, here f8), a name far from its value
(R3, here f5), the address nobody designed (R8, here f15). One fact I owe to it: that an alert has no link to its
monitor (R6). I had supposed one; I checked it in the code and corrected finding 1. The proposals fit together, with one
choice to make: it folds Explore's four fields into a line with "Change" (R5.1), where the range control here replaces
them. That is the smaller step and a good first one.

### How it got here

![Explore on 18 November, on 26 November and today](23-history.png)

The same query on the same data, from the reviews' own "before" pictures (with the mock's banner cut out). On 18
November, before there was a design system, the range was one control with arrows and a clock, the commands had a button
in the bar, the query had colours, the corner had a mark, and the plot was 252 px high. On a phone the query, the chart
and its four values were on the first screen. Today that screen is a form.

This was not carelessness. The axis now starts at zero, the loading bar no longer lies, a thumb can press every button,
and each step was reviewed with pictures before and after. Two documents even say that on a phone the result is now
below the first screen, and both say it to explain why the page has to keep its scroll position. So much of findings 2,
5, 6, 9 and 10 is not a new idea. It is the first version and the study that waits, in today's type and with today's
honesty.

## What I did not do

- Speed, layout shift, keyboard order and screen readers: not judged. Pages felt quick: on the stage, one run through a
  proxy, 1.4 s from "Sign in" to a drawn dashboard and 0.8 s from "Run query" to a line. That is an impression, not a
  measurement of speed.
- The page where a person allows an agent (OAuth): not looked at. Of an alert's message I only read the code that builds
  it, to see whether it has a link; `readability.md` judges its words (R6).
- Monitors on the stage: the keys I had could not make one, so monitors are judged on the mock only.
- The proposals were not tried with people, nor with more than 36 series, nor at 320 px except the bar.
- Traces and logs exist as an API and as planned screens. I judged only what their sections do to the shell.
