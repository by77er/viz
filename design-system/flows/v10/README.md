# Making, changing, taking back and deciding

Everything in viz can be read in the app. Until now nothing could be made there: a dashboard, a monitor, a
receiver or a retention was JSON sent with a command. This is the design of how a person makes, changes, takes
back and decides those things (decision D130). The page builders of dashboards, Explore, monitors and settings
build it.

**Status.** The flows as text, first draft. The screens, composed from the parts of version 10, follow in this
directory. Nothing here is built. Where a flow needs something an API does not have yet, the step says so and
points to the list "What the APIs lack" (R1, C1 and so on).

## How to read it

- **An act** is one press, one choice, one field filled in, one key or shortcut, or one command run outside the
  app. Opening a menu and choosing in it are two. What the app has already filled in costs nothing, and scrolling
  and reading are not counted. JSON that somebody writes by hand is given in lines beside the acts.
- **The incident** is the one of all screens of version 10: Wednesday 18 November 2026, 15:16 UTC, tenant
  acme-prod, signed in with the key dana-laptop. `checkout p99 latency` fires at 912 ms, `ingest lag` fires and
  Sam has it, `Payments webhook errors` is not watching. Checkout overview is at revision 14.
- **Words** are those of the design system (`project/README.md`, "One word for one thing"). This text adds four:
  a **receiver** is a channel or an address that is told, by its name (payments-oncall); a **revision** is a saved
  state of a dashboard; a **proposal** is a change that waits for somebody's decision; an **application** is a
  program, usually an agent's, that a person has connected. A **draft** is a word of this text only: on the
  screen it is "not saved".
- **What the server says** stands last and in its own words, one press away ("What viz said"). The sentences
  given here are the app's.

## The rules all flows share

### Where things are made

| What | Where | Why there |
|---|---|---|
| What is a query with a frame: a panel, a monitor | **Explore**, with a head and fields added round the query and its result (below: a *frame*) | There is one query editor. The chart that is being framed is on the screen the whole time |
| What is an arrangement: order, width, sections of a dashboard | On the dashboard itself, which stays drawn | It is seen as it will be |
| A choice of a few things: a silence, a variable, a dashboard's name and purpose | In a small panel at the button that opened it, as the time range does it; on a phone a sheet | Nothing else moves, and it closes with Esc |
| A row of a list: a receiver, a sentence of "who is told", a limit | In the row | The rows beside it are the context |
| What cannot be taken back, or a secret that is shown once | A dialog | The only two reasons for one |

There is no wizard, and no page of its own for making a thing. Text (a dashboard as JSON, the notifier's
configuration as JSON) stays for those who want it, as one more view of the same draft.

### A change is a draft until it is saved

- The line under the name says it: "3 changes, not saved. Nobody else sees them." It is the only sign that is
  needed, and it is always in the same place.
- A draft is kept in this browser, for each tenant and thing, so leaving the page, closing the tab or a session
  that ends loses nothing. There is no "leave this page?" anywhere. Coming back, the line says "You have 3 changes
  from 14:32 that are not saved. Go on, or discard them." Signing out deletes drafts, and its menu row says so
  first ("Sign out and discard 1 draft"). An address or a secret of a receiver is never kept in a draft.
- *Discard* is one press without a question, because it can be taken back: "Discarded 3 changes. Undo", until the
  page is left.

### What is saved is what is drawn

A chart, a sentence or a preview on the screen is made from the draft, with the tenant's own data, before anything
is saved. If the query in the field is not the one that is drawn, *Run query* is the blue button, *Save* waits, and
the line says why: "The chart shows the query before your last change. Run it to see what you save."

### After a save

- The line under the name says what is true now, first, before whatever else it says: "Saved as revision 15 at
  15:20. *Undo*". It stays until the page is left. Focus stays on the button.
- *Undo* does the opposite with the API's own means and says what that made ("Revision 14 is back, as revision
  16"). Later the same thing is done from the history.
- **A new thing opens; a change to a thing that exists leaves you where you were.** A new dashboard or monitor is
  shown after it was made. A panel added to a dashboard that exists leaves you in Explore, with a link.

### Two people, or a person and an agent, at the same time

The API says who saved, when, with which message, and what they touched (409 `stale-revision`, `revisionsSince`,
`changedUnderneath`). The app asks once a minute and when the page is looked at again, so this is usually known
before anybody presses *Save*.

1. **What the other changed does not touch what you changed.** The line says "Dana saved revision 15 at 15:12:
   Queue depth added. It does not touch your 3 changes." The app has already put your changes on top of revision 15
   and draws the result. *Save* works as before. "What Dana changed" opens the comparison.
2. **Both changed the same thing.** The line says "Dana saved revision 15 at 15:12. You both changed Latency by
   route." Its button *Compare* opens, in the place of the dashboard, one row for each thing both changed: Dana's
   beside yours, both drawn, each with what it changed from revision 14 in words, and a choice of the two. *Save*
   waits until each row has an answer. What only one of you changed is taken from both and listed under them.
3. **The save that was refused was your own.** If viz did not answer in time, the first try may have worked. The app
   compares before it says anything: when the newest revision is yours and says the same, the line is "Saved as
   revision 15 at 15:20", and never a conflict with yourself.

A monitor and the notifier's configuration have no version in the API yet (R1, R5). Until they do, the app reads
the thing again right before it writes, and treats a difference as above.

### What a key may do

The app knows what the key may do before anything is pressed (`GET /whoami`). An act that the key may not do stays in
its place and says why when it is pressed, in the line under the name, instead of being grey without a reason or
failing after ten minutes of work.

| To | A key needs | In the app's words |
|---|---|---|
| read dashboards, their history and proposals | `dashboards:read` | Read dashboards |
| propose a change | `dashboards:write` | Propose dashboard changes |
| save, put back, delete, restore a dashboard; decide a proposal | `dashboards:apply` | Change dashboards |
| see monitors, try one on the past, see who is told and what is silenced | `monitors:read` | Read monitors |
| acknowledge, silence, end a silence | `monitors:ack` | Acknowledge and silence monitors |
| make, change or delete a monitor, a receiver, which alerts go where | `monitors:write` | Create and change monitors |
| keys, settings, applications, the audit log | `admin` | Manage this tenant |

The sentence is always the same: "Your key may not change dashboards. Ask your viz administrator for one that may:
its scope is called “Change dashboards”." with *Use another key*. Somebody whose key has `admin` can help
themselves, so for them the button is *Make such a key*, with the scope already ticked (`admin` holds the dashboard
scopes, and neither reading data nor monitors).

A key that may propose and not change: everything works as below, the line says "Your key may propose. Somebody who
may change dashboards decides.", and the blue button is *Propose* in the place of *Save*. Then: "Proposed at 15:20.
Open it."

### When viz does not do it

These can answer every save. The draft stays, and the sentence says so. In one flow's table below stands only what is
particular to it.

| The API | The line says | Its button |
|---|---|---|
| no answer in 10 s, or no network | "Not saved: viz did not answer in 10 s. Your changes are kept here." | Try again |
| 401 `unauthenticated` | "Not saved: your key does not work any more. Your changes are kept here." | Use another key |
| 403 `missing-scope`, `forbidden` | the sentence above, which is seen only when the key changed meanwhile | Use another key |
| 403 `agents-may-not-apply` | "Not saved: a key of an agent may propose here, not change." | Propose it |
| 413 `body-too-large` | "Not saved: this is more than viz takes at once (1 MiB)." | |
| 503 with `Retry-After` (`schema-too-new`) | "Not saved yet: viz is being updated. Trying again in 5 s." | Try now |
| 429 | "Not saved yet: too many requests at once. Trying again in 5 s." | Try now |
| 500 `internal` | "Not saved: something failed inside viz, not in what you wrote. Your changes are kept here." | Try again, What viz said |
| 400, 405, 415, 428 (`bad-json`, `bad-if-match`, `base-mismatch`, `base-required`, `not-json`, `method-not-allowed`, `tenant-not-accepted`, `bad-cursor`, `bad-limit`, `bad-status`, `bad-time`, `bad-view`) | A mistake of the page, never of the person: "Not saved: this page is older than your viz. Load it again; your changes are kept here." | Load again, What viz said |

What is wrong with a field stands at the field, with the critical mark, in the app's words, and the line counts: "Not
saved: 2 things to put right." with a link to each.

### Waiting

A result that is still valid stays while the next one is worked out. The table of the design system holds: nothing
under 100 ms, then the pressed button is busy, after 400 ms the line says what is awaited ("Looking at the last 7
days"), after 2 s with *Cancel*. A save never blocks the page: one can go on reading, and a second press does nothing.

| What can take long | What is on the screen meanwhile |
|---|---|
| Trying a monitor on the past | The chart of the last 7 days is drawn first, from an ordinary query. The answer line says "Looking at the last 7 days…"; after a change of the number, the firings of the number before are taken away at once, because they would be wrong. *Save* works without waiting |
| A new panel at its place, a template's panels, before and after | Each panel answers by itself, as on a dashboard; the form can be filled in meanwhile |
| A test message | The button is busy. After 10 s: "No answer from hooks.example.com in 10 s." |
| Changing whom several monitors tell | "5 of 9 monitors changed", with *Stop* |

### Phone, touch and keyboard

- One structure for all widths; nothing is left out on a phone, and nothing is only there.

| Screen | At 400 px |
|---|---|
| A frame (flows 1, 2a, 5) | One column: head, the query in one line (a tap opens it), the result, the fields. The blue button stands in the head's row; *Cancel* too, as the bar's way back. The chart is 160 px high and stays in sight while the first fields are filled in |
| A dashboard being changed (2b) | The head has the name, the menu and *Save*. "3 changes, not saved" in the line opens the list. *Undo*, *Redo*, *Discard*, the range and the variables are in the menu. The strip above each panel is the same; *Move* is pressed, not dragged |
| History (3) | The list; a revision opens over it, with *The 14 revisions* as the way back |
| A proposal (4) | Now above, as proposed below it, both as wide as the screen. *Apply* in the head's row, *Decline…* beside it |
| Who is told (6) | A receiver is a folded row: name and told last, the rest under it. A sentence runs over two or three lines; its fields stay fields |
| Silence (7), a variable, the list of changes | A sheet from the bottom, as the time range |
| Settings and applications (8, 9) | The five views are one button with a menu; tables fold |

- Nothing needs a drag. *Move* can be dragged, and pressed it is a menu.
- `E` edits what is on the screen, `Ctrl S` saves, `Ctrl Z` and `Ctrl Shift Z` undo and redo inside a draft, Esc
  closes what is open and never discards. Each has a word on the screen that does the same.

### Addresses

Everything that can be sent to somebody has an address: a dashboard's history and each revision
(`/dashboards/checkout-overview/history/12`), a proposal (`/proposals/p_7f3a`), the silences (`/monitors/silences`), who is
told (`/monitors/told`), each part of the settings (`/settings/applications`). A draft has none: `?edit` and Explore's
`&for=…` open the frame, and whoever opens such a link sees their own draft or a new one.

## Flow 1. From a chart to a dashboard

**Who, when.** Somebody who has just drawn the answer in Explore and wants it to stay, for themselves or for others.
Somebody new, whose viz has data and no dashboard.

### 1a. Into a dashboard that exists

| | The person | The screen then | Acts |
|---|---|---|---|
| 1 | presses *Add to dashboard* beside the result | The same query, range and chart. Above them the head **New panel**, with *Cancel* and the blue *Add panel*, and the line "Goes to Checkout overview, at the end of Pods. Nobody else sees it until you add it." At the left the end of that dashboard as it will look, live: CPU by pod, Memory by service, and under them the new panel, with "New" at the right of its title. At the right the fields, all filled in | 1 |
| 2 | presses *Add panel* | Explore as it was. The result's sentence begins "Added to Checkout overview, at the end of Pods. *Open it. Undo*" | 1 |

The fields, in the order in which a reader of the panel would ask:

| Field | Filled in with | |
|---|---|---|
| Dashboard | the one looked at last | A field that searches; the last opened first; its last row is "A new dashboard…" |
| Title | what is measured and by what: "p99 latency by route" | |
| What it answers | one sentence made from the query: "How long 99 of 100 requests to checkout-api take, by route." | The API wants one. Readers find it in the panel's menu |
| Shown as | Chart | Chart, Number, Table; Heatmap where the query returns a histogram's buckets |
| Unit | what the metric's name says: "seconds, shown as ms" | |
| Marked values | none | *Add a threshold*: "above 500 ms is critical", up to 8 |
| Width | Half; a number a Quarter, a table Full | Quarter, Third, Half, Full: what the page can draw |
| Place | At the end of the last section | "At the start", "After Latency by route", "In a new section…": places by name, not by number |
| How it is drawn | closed | Line, area or bars; stacked; the axis; names of the series; how many of them |

If the dashboard has moved on meanwhile, the panel is put on top of the newer revision without a question, because
nothing of anybody's is lost: "Added to Checkout overview, which Dana changed at 15:12." Only when its place is gone
does the line ask: "Dana removed the section Pods at 15:12. Choose another place."

### 1b. Into a new dashboard

In the field *Dashboard* the row "A new dashboard…" turns the field into two: Name ("checkout-api", from the query) and What
it answers ("Is checkout-api answering, and how fast?"). A viz without dashboards starts here. The blue button is *Make
dashboard*. The new dashboard opens, its line says "Made at 15:20. *Undo*". The app makes its address from the name and puts a number
after it if that is taken.

### 1c. From nothing

The list of dashboards says "No dashboards yet" and offers three rows, each with what it shows and what of this tenant it
would be drawn from: **Service** (requests, errors, duration, by route; `http_request_duration_seconds`, 3 services),
**Hosts** (CPU, memory, disk, network, by node; `node_cpu_seconds_total`, 4 nodes), **Blank**.

| | The person | The screen then | Acts |
|---|---|---|---|
| 1 | presses *Use* at Service | The dashboard, drawn with the tenant's data, as a draft: name "Service overview", purpose "Is the service answering, and how fast?", the variable *Service* set to the busiest of the three, eight panels. The line: "Drawn from what you send. Nobody else sees it until you save it." Blue: *Save* | 1 |
| 2 | presses *Save* | The same page: "Made at 15:20. *Undo*" | 1 |

- A row whose metrics have not arrived says which names it looks for and links to how to send them, in the place of *Use*:
  Prometheus's `http_requests_total` and `http_request_duration_seconds`, OpenTelemetry's `http.server.request.duration`, the
  node exporter's `node_…`, the host metrics of an OpenTelemetry collector.
- *Blank* opens an empty draft with one thing to press, *Add a panel*, which starts in Explore's list of metrics.
- With dashboards in the list, *New dashboard* in its head opens the same three as a menu.

**What viz can refuse here**

| The API | The screen says | Button |
|---|---|---|
| 409 `dashboard-exists` | nothing: the app numbers the address and tries again | |
| 409 `dashboard-deleted`, 404 | "Dana deleted Checkout overview at 15:12. Choose another dashboard, or bring it back." | Restore it and add |
| 409 `too-many-dashboards` | "Your viz has 2,000 dashboards, the most it may have. Delete one that nobody needs." | Those not changed for longest |
| 409 `tenant-storage-full` | "The room for dashboards is full: 64 of 64 MiB. What is deleted frees its room after 30 days; whoever runs your viz can raise the limit." | |
| 422 `invalid-dashboard` | at the field: "Say what this panel answers." "A title has at most 120 characters." "Two values with the same name." | |

**Logs and traces.** A panel may hold LogQL or TraceQL in the format, but the app draws PromQL panels only, and a monitor
compares PromQL only. So neither act stands beside a result of logs or traces until that is built.

## Flow 2. Change a dashboard

**Who, when.** Its owner, after an incident that it did not show, or when a service changed. Somebody who only wants another
threshold on one panel.

### 2a. One panel

| | The person | The screen then | Acts |
|---|---|---|---|
| 1 | opens the panel's menu and presses *Edit panel* | Explore with the panel's query and the same frame as in flow 1, filled in with what the panel is; "In Checkout overview, 3 of 11 panels." The variables keep the values they had on the dashboard | 2 |
| 2 | changes the threshold from 500 to 450 | The line on the chart moves while the number is typed | 1 |
| 3 | presses *Save* | The dashboard, scrolled to the panel: "Saved as revision 15 at 15:20. *Undo*" | 1 |

When the dashboard already has changes that are not saved, the panel joins them: the blue button is *Keep*, and the line counts
one more.

### 2b. Several things at once

*Edit* in the dashboard's menu, or `E`. The page stays as it is, live, with this added:

- **The head**: the name, the line "Nothing changed yet. Nobody else sees what you do here until you save it.", and in the one
  row, always in this order, *3 changes* (a button), *Undo*, *Redo*, the time range, the menu, *Discard*, the blue *Save*.
- **A strip above each panel's title**, on `sunken`: *Move*, *Half* (its width, a menu), *Edit*, *Remove*.
- **A section's title is a field**; its strip has *Move* and *Remove* ("the title only", "with its 2 panels").
- *Add a panel* at the end of each section, *Add a section* at the end of the page. A section is saved once it holds a panel.

| To | A pointer | Touch, or without dragging | The keyboard |
|---|---|---|---|
| move a panel or a section | drags *Move*. A line shows where it will stand; nothing else moves until it is let go. 1 act | presses *Move*: Earlier, Later, or a list of places by name. 2 acts | on *Move*: Enter picks it up, the arrows go from place to place, Enter puts it down, Esc puts it back. Each place is said: "After Latency by route, 3 of 11" |
| change a width | *Half*, then Quarter, Third, Half or Full. 2 acts | the same | the same |
| remove | *Remove*. 1 act, no question: *Undo* brings it back | the same | Delete on its strip |

An edge is not dragged: the page draws four widths, and a menu of four names them. Heights belong to the design system.

- **Name, purpose, tags, "opens on" (a time range), "reads again" (every 30 s)** are in one small panel, *About this dashboard* in the
  menu. The owner is there too, on its own line with its own button, because it changes at once and is no revision.
- **Variables.** While the dashboard is edited, a variable's button in the head opens what it is, not its values: its name in queries
  (`$route`), its label, what it offers ("the values of *route* in *http_requests_total*: 3 now", a list you write, anything
  typed, a length of time), whether several at once and "all" are offered, what it starts at, and "Used by 4 of 11 panels" with their
  names. A new one is in the menu. One that is in use cannot be removed: the panel names who uses it.
- **As text.** *Edit as text* in the menu is the same draft as JSON. A mistake is said at its line; *Keep* goes back to the page.

### 2c. Save

*3 changes* opens the list of what will be saved, in sentences, each with *Take back*: "Latency by route: critical above 450 ms, was
500 ms." "Memory by service removed." "Queue depth added after Errors by route." Under it one field, "Why, for those who read the
history", with the sentences as its example; left empty, they are the message. Also here, if there is something: "Worth a
look: Queue depth has no unit." (the API's advice; it stops nothing).

*Save* is one press, whether or not the list was opened.

**What viz can refuse here**

| The API | The screen says | Button |
|---|---|---|
| 409 `stale-revision` | "Two people at the same time", above | Compare |
| 409, 404 `dashboard-deleted` | "Dana deleted this dashboard at 15:12. Your changes are kept here." | Restore it and save |
| 422 `invalid-dashboard`: `undefined-variable` | at the panel: "The query asks for `$region`, and this dashboard has no such variable." | Add it |
| `multi-in-equality` | "`$route` can be several at once, so the query has to say `route=~\"$route\"`." | Change it |
| `default-not-in-values`, `default-not-single`, `variable-cycle`, `invalid-range` | at the variable or the value: "It starts at “prod”, which it does not offer." "`$route` and `$service` ask for each other." | |
| any other of its codes (they can come only from *Edit as text*) | at the line of the text, in the server's words and with its suggestion | Go to it |
| 413 `spec-too-large` | "Not saved: this dashboard is larger than 256 KiB, the most viz keeps for one. Split it in two." | |
| 409 `too-many-revisions` | "This dashboard has 500 revisions, the most one may have. Go on in a copy; this one stays as it is." | Save as a new dashboard |
| 409 `too-many-proposals` (a key that may only propose) | "50 proposals for this dashboard wait already. Somebody has to decide some first." | See them |

## Flow 3. The history of a dashboard

**Who, when.** Somebody who asks who changed this and why; somebody whose change was a mistake; somebody who misses a dashboard.

| | The person | The screen then | Acts |
|---|---|---|---|
| 1 | *History* in the dashboard's menu. The row above it says "Revision 14, changed on 6 Nov by Dana" | **History of Checkout overview.** "14 revisions. The newest is what everybody sees." At the left the list: when, who, the message; an agent's name carries its rule, and one that came from a proposal says who applied it. At the right the chosen revision: its changes in sentences, then each changed panel before and after, drawn with today's data | 2 |
| 2 | chooses revision 12 | The same for 12. "Putting it back makes revision 15 with what 12 had. 13 and 14 stay in the history." Blue: *Put back revision 12*. *See it whole* shows the page as it was | 1 |
| 3 | *Put back revision 12* | The dashboard: "Revision 12 is back, as revision 15. *Undo*" | 1 |

- **Right after a save, it is one press**: *Undo* in the line.
- **Delete** is the last row of the dashboard's menu, in red, without a question, because it can be taken back for 30 days. The list of
  dashboards says "Checkout overview was deleted. *Restore*". Its proposals wait with it.
- **Later**: *Show* in the list's head has "Deleted", with who deleted each, when, and "gone for good on 18 Dec". *Restore* in the row.
- **Its old address** says "Dana deleted Checkout overview on 18 Nov at 15:20. It can be brought back until 18 Dec." with *Restore*.
- One revision, no history: "Made on 6 Nov by Dana, and not changed since."

**What viz can refuse here**: 409 `stale-revision` on *Put back*: "Dana saved revision 15 while you were reading. Put back 12 all the same? It
makes revision 16." with *Put back*. 409 `not-deleted` on *Restore*: nothing, somebody was faster, the page opens. 404 `not-found` for a
revision: "Checkout overview has no revision 40. The newest is 14." 422 `invalid-dashboard`: "Revision 3 uses something this viz no longer
takes: …" with *Edit it*, which puts it into a draft.

## Flow 4. An agent's proposal

**Who, when.** Whoever looks after a dashboard, when an agent (or a colleague whose key may only propose) wants it changed.

**Where a person learns of it.** In the line of the dashboard, last: "incident-agent proposes 3 changes. *Look at them*". In the list of
dashboards, in the row, "1 proposal", and *Show* has "With a proposal"; a proposed new dashboard is a row there with "New, proposed
by incident-agent". From the agent itself, which gets the address with its answer (M1). Not in the bar: a proposal is no alarm.

| | The person | The screen then | Acts |
|---|---|---|---|
| 1 | *Look at them* | **3 changes to Checkout overview.** The line: "Proposed by incident-agent at 13:16, not verified. It closes by itself on 18 Dec." and its message, with the agent's rule. Then one row for each change: a tick, "Add Queue depth", the agent's reason, and the panel now beside the panel as proposed, drawn with the same data. A panel that would go is shown with "Would be removed". All that fit are ticked. *Decline…* and blue *Apply 3 changes* | 1 |
| 2 | takes the tick from one | The button says *Apply 2 changes*; the line: "Makes revision 15. The proposal closes, and the change you leave out is dropped." | 1 |
| 3 | *Apply 2 changes* | The dashboard: "2 of 3 changes of incident-agent applied, as revision 15. *Undo*" | 1 |

- *Changes* and *Whole dashboard* above the rows switch between the rows and the page as it would look with what is ticked.
- **Decline…** opens a small panel: *Not needed*, *Already done*, *Wrong*, or own words. The API wants a reason. Then: "Declined at 15:20:
  “Not needed”." It cannot be reopened, and the panel says so: "incident-agent can propose it again."
- **What the agent is told.** Applied: it sees the revision, with the changes that were taken. Declined, or partly taken: nothing yet (M1). Until
  then the panel says "Your reason is kept with the proposal and in the audit log", and not that the agent reads it.
- **A new dashboard** is drawn whole, applied whole: *Make this dashboard*.
- **Already decided**: the same page without buttons, the line "Sam applied 2 of 3 on 18 Nov at 15:12, as revision 15." or "Kim declined it:
  “Not needed”." or "It closed by itself on 18 Dec: nobody decided in 30 days."

**What viz can refuse here**

| The API | The screen says | Button |
|---|---|---|
| 409 `needs-rebase`, or `review.moved` | at the change, which loses its tick: "Dana changed Latency by route at 14:50, after this was written. It does not fit any more." The others stay ticked. When none fits: "All of it was written for revision 14, and Dana has changed it since. Ask incident-agent to look again." | |
| 422 `selection-invalid` | at the change: "Queue depth stands in the section that “Add Queues” makes. Take both or neither." | Tick both |
| 409 `nothing-to-apply` | "The dashboard already is as these changes would make it." | Decline as already done |
| 409 `proposal-closed` | "Sam decided it a moment ago: …" and the page as above | |
| 403 `missing-scope`, `not-yours` | on opening: "You can look at this. To decide it, a key needs “Change dashboards”." | Use another key |
| 404 | "No proposal at this address. If its dashboard was deleted for good, its proposals went with it." | Dashboards |

## Flow 5. From a chart to a monitor

**Who, when.** Somebody who has just seen how it looks when it goes wrong and wants to be told the next time. Somebody whose monitor told
them for nothing at night.

### 5a. A new one

| | The person | The screen then | Acts |
|---|---|---|---|
| 1 | *New monitor* beside the result, or *New monitor from it* in a panel's menu | The head **New monitor**, *Cancel*, blue *Save*, and the line that is the answer: "In the last 7 days this would have fired twice, for 5 min and for 20 min." Under it the query, then the sentence: "Tell **payments-oncall** when **cart error ratio** **is above** **1 %** for **10 min**." The parts in strong are fields. At the left the last 7 days with the threshold as a line, what is above it filled, and each firing as a band with its length. At the right the fields that make it useful to whoever is told | 1 |
| 2 | types another number | The line on the chart moves while typing; the firings and the answer follow when the field is left or after half a second | 1 |
| 3 | *Save* | The monitor's page: "Saved at 15:20. First check in less than a minute. *Undo*" | 1 |

- **The first number.** If the panel has a threshold, that one. Otherwise the app offers one just above where the value was for 99% of the
  week, and says so at the field: "For 99% of the last 7 days it was at most 0.56%. The highest was 1.73%."
- **The answer line has these forms**: at 2%, "It would not have fired in the last 7 days. The highest was 1.73%."; at 0.4%, "It would have fired 29 times in
  the last 7 days. A higher number, or longer than 10 min, is calmer."; for something that is wrong now, "It would fire now, and has since 13:07."; in a new
  viz, "In the 2 days there are, …".
- **Several series**: "for each route by itself (3 now)" stands at the end of the sentence, and the answer counts by route.
- **From a panel** the dashboard's variables become the values they have at that moment, and `$__rate` a fixed window. The line says it
  once: "Watches checkout-api in prod, as the dashboard shows it now."

**When, in four ways.** The verb of the sentence is the kind; nobody has to know the words.

| The sentence says | It suits | The API's kind |
|---|---|---|
| **is above**, **is below** a number for a time | a limit somebody can name. The start of every monitor | threshold |
| **is unlike the last day**; **is unlike the same time yesterday**, or **last week**; **has jumped** and stays | nobody can name a number. The note under it: "What stays wrong becomes normal, and then it stops firing. In viz's test on servers this was wrong about 12 times a day for each machine, a fixed number 1.5 times." *Has jumped* cannot be urgent | anomaly: `robust_z`, `seasonal` with a day or a week, `cusum` |
| **fails too often**: "Of all *requests*, at most *0.1 %* may fail in *30 days*" | a promise to customers. The sentence adds what follows: "Urgent when 2% of that is gone in 1 h or 5% in 6 h; can wait when 10% is gone in a day or in three." The chart shows what is left of the month | SLO, with the API's own four alerts |
| **returns anything** | offered, and chosen, only when the query compares by itself | expression |

For *fails too often* the query has to be a share: failed divided by all. If it is one, the app takes it apart; if not, two query fields stand there,
*Failed* and *All* (Q1).

**The fields at the right**: Name ("cart error ratio", from the query; two monitors may not share one) · What to say (two lines: "What is wrong,
and what to do first"), with the message under it as Slack will show it · Runbook, an address · Urgency: *Urgent*, *Can wait*, *For the record*; it is written in the
message, and "who is told" can ask for it · When no data arrives: *say nothing*, *keep the last state*, *tell after 10 min*; beside it "3 gaps in
the last 7 days, the longest 12 min" · closed: checked every, goes on firing for, owner, labels. Under them what it costs, in one sentence: "Reads the last 10
minutes at each check, the cheapest kind."

**Whom to tell** is a menu in the sentence: "whoever *Who is told* says: payments-oncall now" (chosen), then each receiver by name, *Add a receiver…*, and
*Send payments-oncall a test* (R4), whose answer stands under the sentence: "Slack took it in 240 ms." A test is sent only when that is pressed.
With nobody set up: "Nobody is told yet when this fires. *Add a receiver*". It can be saved all the same.

### 5b. Change one

*Edit* in the monitor's menu, or `E`: the same frame, filled in. For a monitor that fires now, the answer line has a second sentence, worked out from
the same past: "It fires now; with this change it goes on firing, and nobody is told again." or "It ends with this change, and payments-oncall is told that
it is over." or "With this change it fires at once." Then *Save*; the monitor's page says "Saved at 15:20. *Undo*". Four acts (3 with `E`).

*Make one like this* in the menu fills in a new one.

### 5c. Delete one

*Delete…* in the menu opens a dialog, because it cannot be taken back (until R2): "Delete cart error ratio? Nobody is told about it any more, and what
happened to it is deleted with it. This cannot be undone." When it fires: "It fires now; payments-oncall is told that it is over." The name is typed. Beside
*Cancel* stands *Silence it instead*. Then the list: "cart error ratio was deleted."

**What viz can refuse here**

| The API | The screen says | Button |
|---|---|---|
| 422 `invalid`, a mistake in the query | under the query, at the word, as in Explore: "There is no function `rate_over_time`. Did you mean `rate`?" | |
| 422 `invalid`, a field | at it: "Write a number." "payments-oncall does not exist any more." "Write the whole address, with https://." "Another monitor has this name." | |
| 422 `invalid`, "nobody to notify" | in the sentence: "Nobody is set up to be told yet." | Add a receiver |
| a warning in the answer | at the field, with the mark of a warning; it stops nothing: "Checked every 5 min, so 1 min above is seen as 5." | |
| 422 `over_budget` while looking at the past | nothing at first: the app looks in longer steps, then at 3 days, then at 1, and the answer says what it covers: "In the last 24 h, …". If one day is too much: "This query is too large to try on the past. It can be saved, and reads as much at every check." | |
| 502 `evaluation_failed` | "The past could not be tried: at 14 Nov 02:10 the query found two values for one series. You can save it without." (R8) | Try again |
| 409 `not_a_monitor` | "This alert comes from a file of rules and is changed there." | How rule files work |
| 404 while editing | "This monitor was deleted meanwhile. Your changes are kept here." | Save as a new one |

**The rest.** A viz without monitors offers three to start from (errors of a service, latency of a service, a disk that fills), each naming what it would
be drawn from; *Use* opens this frame filled in. A query that returns nothing now: "This returns nothing at the moment, so it cannot fire." and
the past is still tried. An anomaly that has not seen enough: "It starts to watch when it has seen a day: about 15:20 tomorrow."

## Flow 6. Who is told

**Who, when.** Whoever sets viz up for a team, once. Whoever wonders at 03:10 why nobody was told.

**Where.** *Who is told* is one of three views of the monitors, side by side in the head of each: *Monitors*, *Silences*, *Who is told*. A
monitor's page links its receiver here. Settings does not repeat it; the default address that control keeps is one of the rows here.

**What is on the screen.** The line: "3 receivers. Everything arrived in the last 24 h." or "2 messages have not arrived. …". Then two parts:

1. **Receivers**: name; where ("Slack, #payments-oncall", "hooks.example.com, signed"); used by ("9 monitors, 1 sentence"); told last ("13:07, arrived").
   *Send a test*, and a menu with *Change…*, *Remove…*.
2. **Which alerts go where**, as sentences, in order. "The first that fits is the one that counts."
   - "Alerts whose **service** is **payments-db** and that are **urgent** tell **payments-oncall**." 4 of 34 monitors.
   - "Alerts whose **owner** is **storefront** tell **storefront-oncall**." 6 of 34.
   - "All others tell **platform-oncall**." 24 of 34.
   *Add a sentence* puts a new one first. Each has *Move* and *Remove*; its parts in strong are fields; "waits 30 s for more of the same, tells again every 4 h" is behind *How often*.
   Changing them is a draft with the same head as a dashboard's, and the line says what it does before it is saved: "Not saved. checkout traffic and
   nightly invoices would tell platform-oncall instead of payments-oncall."

A monitor that names its receiver itself goes past the sentences, and the part says how many do. What the sentences cannot say (rules inside rules, a rule
that excludes) is shown in words, kept as it is, and changed in *Edit as text*.

### 6a. Add a receiver

| | The person | The screen then | Acts |
|---|---|---|---|
| 1 | *Add a receiver* | A new first row, open: *Slack* or *Webhook*, Name, Address | 1 |
| 2 | types a name, pastes the address | At the address, at once: what is wrong with it, or "hooks.slack.com" | 2 |
| 3 | *Send a test* | "Slack took it in 240 ms. Look for “A test from viz” in the channel." or "hooks.example.com answered 404: “no_service”." | 1 |
| 4 | *Save* | The row, closed. If nobody was told before, the first receiver also becomes "All others tell …". A default address that is set already stays that | 1 |

For a webhook, viz makes the secret for its signature in the browser and shows it once, in a dialog, to copy into the program that receives; a link says how that
program checks it. It is never shown again; *Replace the secret…* makes another.

### 6b. What did not arrive

Only when there is something, first on the page and in the line: "**#payments-oncall did not take 2 messages.** Slack answered 404: “channel_not_found”, last at 15:14.
viz tries again at 15:15 and as long as the alert fires." with *Send a test* and *Change…*. A monitor whose last message did not arrive says so in its own line: "Fired at 13:07.
payments-oncall was **not** told: Slack answered 404."

**What viz can refuse here**

| The API | At the field, or in the line | Button |
|---|---|---|
| address not https | "Use the https address: over http anybody on the way can read and change the messages." | |
| an IP address, a private or incomplete name | "viz sends from the internet and cannot reach this name. Use one that is public." | |
| a name and password in the address | "Leave out the name and the password. The program that receives can check the signature instead." | |
| over 2,000 characters; the shortened form viz shows | "This address is too long." "This is the shortened form viz shows. Paste the whole address." | |
| more than 16 places for one receiver, 64 receivers, 256 sentences | "One receiver has at most 16 addresses." and so on | |
| a name that exists | "There is already a receiver called payments-oncall." | |
| removed, and still used | before it is tried: "9 monitors and 1 sentence tell payments-oncall. Tell **platform-oncall** instead?" The app changes them first and the receiver last; if one fails it stops and names it | Change them and remove |
| 503, 502 on a test | "viz could not send the test: …" and never "it does not work" | Try again |

**Nobody yet**: "Nobody is told when something fires. Add a Slack channel or an address, then send it a test." with the open first row.

## Flow 7. Silence

**Who, when.** Whoever has the alert in hand and needs quiet for an hour; whoever knows that tonight's maintenance will set things off.

| | The person | The screen then | Acts |
|---|---|---|---|
| 1 | *Silence…* on the monitor | A small panel, all chosen already. **What**: this monitor, all 3 routes · only POST /v2/orders · everything of checkout-api (3 monitors). **For**: 15 min, 1 h, 4 h, until a time. **Why**: a field. The note: "Nobody is told until 16:16. viz goes on checking." The yellow *Silence for 1 h* | 1 |
| 2 | *Silence for 1 h* | The monitor's line: "Silenced until 16:16 by you. *Undo*". The button *Silence…* has become *End silence*, in the same place | 1 |

- *Undo* stands there for one minute, as long as the API can take the silence back as if it had never been. After that *End silence* does it.
- **"Until it is quiet"** is not among the lengths. No silence of the API ends with its alert, and what is meant is *Acknowledge*: "I have it", nobody is told
  again while it lasts.
- **What it holds back is said exactly.** Today a silence covers the alerts that fire at that moment. Until the API can silence what starts later (R3) the panel
  offers the monitor and the one alert only, the note says "An alert that starts later is still told", and a quiet monitor has no *Silence…*.

**Silences**, the second view of the monitors: "2 silences hold back 3 alerts." One row each: what, until, who and why, what it holds back now. *End now* (one
act: what still fires is told again, and the row says who) and *Longer…*. Planned ones say from when. Under them those that ended today. *New silence* makes one for
planned work: what, from, until, why (R3). Empty: "Nothing is silenced."

**What viz can refuse here**: 404 "no firing alert": "It is over: POST /v2/orders went under 500 ms at 15:14. There is nothing to silence." · 410 `undo_expired`: "Too late to undo.
*End silence*" · 422 on the length: at the field, "Write a length like 2 h, or a time that is not past." · 404 for a silence that was ended: "Sam ended it at 15:12."

## Flow 8. Settings

**Who, when.** Whoever looks after the tenant: rarely, and with consequences for all. All of it needs "Manage this tenant"; without it a person sees their own key and the
theme, and one sentence that says so.

Five views, side by side in the head as Explore's three: **Keys**, **Agents**, **Data**, **Limits**, **Audit log**. Each is one screen with one table or list.

**Keys** stay as they are built. One sentence is new, because a connection follows the key that approved it. In *Delete…*: "It approved
2 applications, which end with it: “Claude Code”, “incident-agent”." In *Turn off*: "…, which stop while it is off."

**Agents.** Two sentences with fields, and the applications (flow 9):
"What an agent changes on a dashboard **waits until somebody applies it** / **is made at once**." and "A proposal nobody decides closes after **30** days." Saved when changed,
with *Undo* beside it. Under the first, what follows from it now: "2 agents may change dashboards: incident-agent, “Claude Code”."

**Data: how long things are kept.** Three rows, Metrics, Logs, Traces, each with a number of days. Longer: *Save*. Shorter:

| | The person | The screen then | Acts |
|---|---|---|---|
| 1 | types 14 at Metrics, which said 30 | At the row, at once: "Deletes metrics from before 4 Nov, usually within minutes. 2 monitors look further back: …" The button is red: *Delete 16 days of metrics…* | 1 |
| 2 | presses it | A dialog: the sentence again, "This cannot be undone.", and the word *metrics* to type | 1 |
| 3 | types it, *Delete 16 days of metrics* | "Metrics are kept for 14 days since 15:20, set by you." | 2 |

The two coarser stores of metrics that the API names are not offered: nothing reads them yet.

**Limits.** Only those that something reads, each as a sentence with a field, what happens at the limit, and how much is used now (C6): "At most **1,000,000** series an hour. Now
214,300. Past it a new series is refused, and those that are known go on." · logs and traces: "At most **…** a second. Past it viz answers “too much”, and a collector sends again
later." · one question: "One question about traces may read at most **…** spans, or **…** GB." (the same for log lines).

**Audit log.** What people, agents and viz did, one sentence each, newest first, by day. Filters: who, what, from when. *What changed* opens before and after. The sentences:

| Action | Sentence |
|---|---|
| `dashboard.create`, `.patch` | "Dana made Checkout overview." "Dana changed Checkout overview, revision 15: “Queue depth added”." |
| `dashboard.revert` | "Dana put back revision 12 of Checkout overview, as revision 15." |
| `dashboard.delete`, `.restore`, `.purge` | "Dana deleted Checkout overview. It can be brought back until 18 Dec." "Dana restored Checkout overview." "viz removed Checkout overview for good, 30 days after it was deleted." |
| `dashboard.owner` | "Dana gave Checkout overview to payments. It was platform's." |
| `proposal.create`, `.edit` | "incident-agent proposed 3 changes to Checkout overview." "incident-agent rewrote its proposal for Checkout overview." |
| `proposal.apply`, `.decline`, `.expire` | "Dana applied 2 of 3 changes by incident-agent to Checkout overview, as revision 15." "Kim declined a proposal by incident-agent for Checkout overview: “Not needed”." "A proposal by incident-agent for Checkout overview closed: nobody decided in 30 days." |
| `key.create`, `.rotate`, `.delete` | "Dana made the key staging collectors. It may send data." "Dana replaced the secret of prod collectors. The old one worked until 16:20." "Dana deleted the key grafana." |
| `key.disable`, `.enable`, `.service` | "Dana turned off the key grafana." "Dana turned the key grafana on again." "viz made a key for its own use: ruler." |
| `settings.general` | "Dana let agents change dashboards at once." "Dana made changes by agents wait for a person." "Dana set proposals to close after 14 days. It was 30." |
| `settings.retention`, `.limits` | "Dana shortened how long metrics are kept, from 30 days to 14." "Dana raised the limit of series to 2,000,000. It was 1,000,000." |
| `settings.notifications`, `.pool` | "Dana changed the default address that is told." "viz's operator spread the data of acme-prod over 4 places. It was 2." |
| `oauth.grant.approve`, `.revoke`, `.expire`, `oauth.client.expire` | "Dana connected “Claude Code”. It may read metrics, logs and traces." "Dana ended the connection of “Claude Code”." "The connection of “Claude Code” ended by itself." "viz forgot “Claude Code”, which was not connected for 30 days." |
| `tenant.provision`, `kv.refused` | "acme-prod was made." "The key ci-writer does not work: viz could not pass it on. Whoever runs viz should look." |

What people do to monitors, receivers and silences is not in it yet, and the view says so in its line until it is (R11).

**What viz can refuse here**

| The API | The screen says | Button |
|---|---|---|
| 422 `confirmation-required` | never seen: the dialog has asked | |
| 422 `invalid` with a field | at it: "From 1 to 3,650 days." "At most 5,000,000 here; whoever runs your viz can raise it." (`ceiling`) "At least 1 KB a second." | |
| 409 `stale-version` | "Sam set this to 45 days at 15:12. You wrote 14." | Keep Sam's, Set 14 |
| 503 `limit-ceilings-unusable` | "Not saved: your viz is set up wrongly, and only whoever runs it can put that right." | What viz said |

## Flow 9. Connected applications

**Who, when.** An administrator who wants to know which programs can read this viz, or to end one: it is not used any more, somebody left, or nobody knows it.

Part of the view *Agents*. The line: "3 applications are connected. Each ends by itself after 90 days." The table:

| Column | Holds |
|---|---|
| Application | Its name with the rule of what an agent wrote, and under it where it is published: "claude.ai". The caption says it once: "A name is what the application calls itself. viz has checked only the address it is published at." One that has none: "not published" |
| May | in the words the person approved: "read metrics, logs and traces; read dashboards; suggest changes" |
| Approved | "4 Nov by Dana" |
| Last used | "2 h ago", "never" |
| Ends | "2 Feb". Nearer than a week: "in 5 days" |

| | The person | The screen then | Acts |
|---|---|---|---|
| 1 | the row's menu, *End…* | A dialog: "End the connection of “Claude Code”? It stops at once. To come back, the application has to ask again and somebody has to approve it." No name to type: it can be made again in a minute | 2 |
| 2 | *End connection* | The row goes; the line: "The connection of “Claude Code” ended at 15:20." No *Undo*, because there is none | 1 |

- *Turn off* in the same menu stops it and can be taken back: the row stays, "Turned off by Dana at 15:20", with *Turn on*. One that is off because the key that
  approved it is off says that: "Off, with the key dana-laptop."
- **Unusual use**: an application in use renews its access about once an hour. When it did so more than 100 times in a day the row has the mark of a warning: "Renewed its
  access 2,300 times today; about 24 is usual. If you do not know why, end it."
- *Show* has "Ended": who ended each, or why viz did: "The application ended it itself." "Its access was used twice, which happens when somebody has copied it."
  "The application never picked it up." "Replaced by a newer connection." "Not used for 30 days." "The key that approved it was deleted." "Its 90 days were over."
- **The limit** is 50. From 45 the line says "47 of at most 50 are connected"; at 50 "No more can be connected until one is ended."
- **None yet**: "No application is connected. An AI agent, on its own or in your editor, can read this viz and propose changes to dashboards. Give it this address:"
  `https://viz.example.com/mcp`, *Copy*, "It then sends you to a page of your viz, where you choose what it may do." and a link for each application's own steps.
- **What viz can refuse**: 404, or `unchanged`: "It had already ended, at 15:12." Without "Manage this tenant": the shared sentence.

## Acts, counted

Today's numbers are from the design review of 2026-12 where it counted, and from the API's documentation where the way is outside the app. "Commands" are run in a terminal with a
key in a file; the lines are JSON written by hand.

| What | Today | Here |
|---|---|---|
| A chart in Explore onto a dashboard | 2 commands, about 15 lines | 2; 4 onto another one than the last |
| The first dashboard, in a viz with data | 1 command, 245 lines (the example in `dashboard/examples/service-red.json`); the review needed two tries | 2 |
| A new dashboard from one chart | 1 command, about 25 lines | 4: *Add to dashboard*, "A new dashboard…" (2), *Make*; 2 when there is none yet |
| Another threshold on a panel | 2 commands, 5 lines | 4 |
| Move a panel, and save | 2 commands, the whole layout | 4; 3 with `E` |
| Take back the last save | 2 commands | 1 |
| Put back an older revision | 3 commands | 4 |
| Delete a dashboard; bring it back | 1; 1 command | 2; 1 |
| Decide a proposal, seeing it first | 3 commands, no picture | 2; 1 more for each change left out; 4 to decline |
| A monitor from a chart, tried on the past week | another key, 2 commands, about 14 lines | 3 |
| Another threshold on a monitor | 2 commands, the whole document | 4; 3 with `E` |
| Delete a monitor | 1 command, no question | 4 |
| A receiver, with a test that arrived | 2 commands, the whole configuration, and waiting for a real alert | 5 |
| Send the alerts of one service elsewhere | 2 commands, the whole configuration | 4 |
| Silence for 1 h | 2 | 2 |
| End somebody else's silence | 2 commands | 2 from the monitors, 1 on the monitor |
| Shorter retention | 2 commands; the first is refused | 4 |
| See the connected applications and end one | 2 commands | 6 from anywhere: the key's menu, *Settings*, *Agents*, the row's menu, *End…*, *End connection* |
| Acknowledge | 9 on a phone, 5 of them about the key | not part of this; no flow here adds an act to it |

## What the APIs lack

**Needed** means that a step above cannot be built without it. **Better** means that the app can do with less until it comes, and the flow says what. Nothing here changes what exists: each is
an addition.

### Ruler (`/api/v1/monitors`)

| | Request | For | |
|---|---|---|---|
| R3 | `POST /monitors/silences` `{monitor \| matchers, startsAt?, duration \| endsAt, comment, dryRun?}` → `{silence, holdsBack: [{monitor, fingerprint, labels}], undoToken?, undoUntil?}`; it also covers alerts that begin later. `PATCH /monitors/silences/{id}` `{duration \| endsAt, comment?}` | Flow 7: a service, planned work, a quiet monitor, *Longer…* | Needed |
| R4 | `POST /monitors/notifier/test` `{receiver: name \| the receiver as it would be saved}` → one entry for each address `{integration, status, tookMs, answer (its first 200 characters), sentAt}`. Sent once, never repeated, and marked in the message as a test | Flow 6a, 5a | Needed |
| R7 | Who did it, as control answers it: `by: {subject, kind, name}` in the history of a monitor, in a silence, in an acknowledgement. Now it is the key's id | "Silenced by Sam", "Ari changed the query" | Needed |
| R1 | A monitor's `GET` answers `version`, `updatedAt`, `updatedBy`; `PUT` and `DELETE` take it (`If-Match`); if it is another, 409 with `{currentVersion, updatedAt, updatedBy, current}` | Two people at the same time | Needed once agents or two people change monitors; until then the app reads again before it writes |
| R5 | The same for the notifier's configuration, and in its dry run which monitors would tell somebody else: `monitors: [{id, name, before: [receiver], after: [receiver]}]`. A way back to no configuration | Flow 6 | Version: needed, as R1. The rest: better |
| R11 | What people do to monitors, receivers and silences in the tenant's audit log | Flow 8 | Better |
| R2 | A deleted monitor can be brought back for 30 days, with its history, as a dashboard can | Flow 5c: then no dialog, 2 acts | Better |
| R6 | The messages that wait, for each address: `GET /monitors/notifier/deliveries?state=waiting` → `{receiver, integration, about, since, tries, lastAnswer, nextAt}`, and for each receiver when it last took one | Flow 6b also for alerts that are over. Until then: `lastFailure` of the alerts that fire | Better |
| R8 | A try on the past in which one step fails answers for the rest, with `gaps: [{startMs, endMs, reason}]` | Flow 5a | Better |
| R10 | A monitor's dry run answers what the message will say, and what the save does to alerts that fire now: `{message: {title, text}, alerts: {stay, end, start}}` | Flow 5a, 5b | Better |
| R9 | What a check costs, as a number: values read for each check | Flow 5a | Better |
| R12 | Somebody else is told if nobody has acknowledged after a time. Not designed here; the screens of version 10 show it | A monitor's page | For the owner to decide |

### Control (`/api/v1/control`)

| | Request | For | |
|---|---|---|---|
| C1 | `openProposals` in each row of `GET /dashboards`, and `total` in `GET /proposals` | The mark in the list. Until then the app reads the open proposals once | Better |
| C5 | The dry run of a shorter retention answers what goes: `deletes: [{signal, from, to, bytes}]` | Flow 8. Until then the dates only | Better |
| C6 | `GET /settings/limits` answers for each limit whether something enforces it, the operator's ceiling, and the use now | Flow 8. Until then: series from the query API, nothing for the others | Better |
| C7 | Audit entries of a proposal can be found by its dashboard | The history of a dashboard in the audit log | Better |

### The agents' tools, and the query API

| | Request | For | |
|---|---|---|---|
| M1 | The tool that proposes answers the proposal's address, so that the agent can hand it to a person; and an agent can read what became of its proposal: applied (which changes), declined (why), closed | Flow 4, "what the agent is told" | Needed |
| Q1 | `/api/v1/plan` says how a query is put together at its top: `{op: "/" \| ">" \| …, left, right}` | Flow 5a: a share taken apart, a query that compares by itself. Until then two fields | Better |

## What this changes on the composed screens of version 10

1. **Monitors**: *Monitors*, *Silences*, *Who is told* stand in the head of all three; the filter *All, Need attention, Silenced* becomes a menu *Show*, as *Tag* on the dashboards, and *New
   monitor* joins it.
2. **A monitor**: *Silence…* opens fields (what, for, why), not a menu; "Until it is quiet" goes; on a quiet monitor there is no *Silence…* until R3. Its menu gets *Edit*, *Make one like this*, *Delete…*.
3. **Dashboards**: *New dashboard* and *Show* (all, with a proposal, deleted) in the head.
4. **A dashboard**: its menu gets *History*, *About this dashboard*, *Delete* beside *Edit*; a panel's menu gets *Edit panel* and *New monitor from it*.
5. **Explore**, logs and traces: without *Add to dashboard* and *New monitor*, which cannot work there yet.
6. **Settings**: five views in the head; keys are the first.
7. **"Kim after 30 min"** (a monitor's *Tells* and what happened at 13:37) is a second step that viz does not have: a receiver is told, and told again after its repeat time. Either the screens say that,
   or it is asked for (R12). My flows show no second step.

**What the design system does not have** and these flows need (asked of its author):

1. a small panel with fields that opens from any button (today only the time range has one);
2. a sentence with fields in it;
3. the strip above a panel while its dashboard is edited, and what a thing looks like while it is moved;
4. two drawn panels side by side as before and after, inside a change of the Changes part;
5. a word at the right of a panel's title for "New", "Changed", "Would be removed", which is no warning.

## Decided, and open

The decisions, with what else was possible and what would change them, are D130 in `design/DECISIONS.md`. These are the ones a reader may doubt:

- **Deleting a dashboard asks nothing.** It is undone with one press for 30 days, and a question that is always answered with yes protects nobody. It would change if people lose dashboards all the same.
- **A panel added to a dashboard that moved on is added without a question**, and a change that does not overlap is put on top by itself. The person sees the result before they save.
- **Who is told stands with the monitors, not in Settings**, though the default address is a setting of control and needs another scope.
- **An application's and a monitor's end differ**: only what nobody can make again is confirmed by typing a word.
- **Sentences for "which alerts go where"** hold what most teams have: one level, labels that are equal or one of several. A tree with rules inside rules is shown and kept, and changed as text.
