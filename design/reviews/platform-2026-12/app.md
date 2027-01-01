# The web app: does it do what its Help and the documentation promise?

Reviewed on 2026-12-24 against the review stage (`main` at c98a86f), in Chromium, with data of my own: metrics of 5,
40 and 200 series, dashboards (one with every kind of panel), monitors in every state, keys of every scope.
Tests: `e2e/suites/app.e2e.mjs`. The promises are the app's Help page and texts, "Getting started" and "Dashboards and
monitors" in the documentation, `app/README.md`, and the rules for waiting, failing and width in
`design-system/project/README.md`. Until now the app's browser suites had only run against a mock or a local stack.

**Verdict.** For somebody who looks at metrics, the app does what it promises: what Explore, a dashboard and a monitor
show is what the API answers, by mouse, keyboard and touch, in both themes, and a refused, slow or empty query is
explained in words. It misleads exactly where somebody on call leans on it: a monitor's page says "Notified" when the
delivery failed, its chart stands still under "Read just now", a monitor that can no longer be read keeps its last
state, and when the network goes the pages fall silent instead of saying so. And it is a viewer: a page that refreshes by
itself, logs and traces, deciding on an agent's proposal, and making or changing a dashboard or a monitor are not there.

"By hand" means run once in a browser on the stage, by a script that is not kept. The findings are APP-F1 to APP-F26.
Looks and wording belong to the design review and are not judged here.

## Matrix

### Signing in and out

| Id | What a user can do | Result | Evidence |
|---|---|---|---|
| APP-01 | Open the app at its six addresses, under a policy that runs only its own scripts | works | test |
| APP-02 | Follow a link, paste a key and arrive where the link led; stay signed in over a reload | works | test |
| APP-03 | Be told, at the field, that a key is empty, mistyped or disabled | works | test |
| APP-04 | The same for a key that is expired, cut short, unknown, or has a wrong secret or a line break in it | works | by hand. A key pasted with `Bearer ` before it is refused too |
| APP-05 | Be told which scope a key lacks | works, with a caveat | test. A key with only `admin` cannot sign in, so it cannot reach Settings, where keys are managed |
| APP-06 | Paste a key with a stray character in it (a curly quote, a dash from a document) and be told | broken | APP-F9, `todo` |
| APP-07 | Sign out: the key is gone, also after Back | works | test |
| APP-08 | Sign out while the page is still asking whose key it has | broken | APP-F14, `todo` |
| APP-09 | See what a slow sign-in is waiting for | broken | APP-F15, `todo` |

### Explore

| Id | What a user can do | Result | Evidence |
|---|---|---|---|
| APP-10 | Type a query with names, labels and values offered; run it from the keyboard | works | test; functions by hand |
| APP-11 | Read every series, with the API's values, as a chart and as a table | works | test with 5, 40 and 200 series: the five against the API's values, the rest by number; by hand the values of all |
| APP-12 | Choose a range: presets, typed times, earlier and later, Back and Forward, a reload | works | test |
| APP-13 | Zoom into the chart, then ask for that range at a finer step | works | test by keyboard; by hand by dragging and by touch |
| APP-14 | Share what is on screen as a link, without the key | works | test |
| APP-15 | Understand why a query was refused, or that it matched nothing | works | test; by hand 19 queries that fail or are odd |
| APP-16 | Trust that a late answer never replaces a newer one | works | test |
| APP-17 | Use every shortcut Help names, and the command palette | works, with a caveat | test. Help's words on the legend: APP-F24 |
| APP-18 | Change the query and run it while another is running | broken | APP-F6, `todo` |
| APP-19 | Open a link whose range ends before it starts, and be told | broken | APP-F8, `todo` |
| APP-20 | See that a value is infinite or not a number | broken | APP-F12, `todo` |
| APP-21 | Type a time as Help writes it, in the device's time zone | works | by hand: 12 ways to write one, five of them refused in words; Kolkata, New York and Chatham |
| APP-22 | Choose the step and the unit | works, with a caveat | by hand. A step longer than the range reads past now; a step equal to the automatic one leaves "Showing the previous time range" (code review, 3) |
| APP-23 | Read the result as sentences and as JSON | works | by hand |
| APP-24 | Look at labels that hold HTML, quotes or 300 characters | works | by hand: drawn as text, nothing runs |
| APP-25 | Ask for everything the tenant has at once | works | by hand: 336 series over an hour, eight in colour and 328 in Other |
| APP-26 | Read the right figures on a device whose clock is a minute ahead | broken | APP-F21, `todo` |

### Dashboards

| Id | What a user can do | Result | Evidence |
|---|---|---|---|
| APP-30 | Find a dashboard by name or tag | works | test |
| APP-31 | Read a dashboard: figure, table, chart and note; an empty and a refused panel say so | works | test |
| APP-32 | Choose a variable's value; keep it over a reload and in a link | works | test |
| APP-33 | Open a panel's query in Explore and come back | works | test |
| APP-34 | Follow a link to a dashboard that was deleted or never was | works | test |
| APP-35 | See when the list was read | broken | APP-F16, `todo` |
| APP-36 | Keep the figures when a refresh fails | broken | APP-F2, `todo` |
| APP-37 | Use a variable that takes several values | broken | APP-F13, `todo` |
| APP-38 | See every kind of panel the schema has | works, with a caveat | by hand, 20 panels: a heatmap is a table; area, bars, stacking, log scale and thresholds are not drawn (APP-F19); TraceQL and LogQL panels say that they are not run |
| APP-39 | Copy a dashboard as text for an agent | works, with a caveat | by hand: APP-F18 |

### Monitors, on call

| Id | What a user can do | Result | Evidence |
|---|---|---|---|
| APP-40 | See first what needs attention, and all monitors with their states | works | test; by hand every state: firing, pending, no data, error, warming up, fine, silenced, 45 alerts |
| APP-41 | Acknowledge; a colleague sees it within 30 s; take it back | works | test |
| APP-42 | Silence for 15 min, 1 h or 4 h, and undo it | works | test for 15 min; by hand the others |
| APP-43 | Be told why a key may not act | works | test |
| APP-44 | Follow a link to a monitor that is not there | works | test |
| APP-45 | Watch the monitor's chart, or refresh it | broken | APP-F3, `todo` |
| APP-46 | See whether somebody was notified | broken | APP-F1, `todo` |
| APP-47 | See who took the alert | broken | APP-F4, `todo` |
| APP-48 | Notice that a monitor cannot be read any more | broken | APP-F5, `todo` |
| APP-49 | Take a silence back at once | broken | APP-F10, `todo`. Half a second later it works |
| APP-50 | Read a value and a threshold as they were written, with the unit | broken | APP-F11, `todo` |
| APP-51 | Do all of this on a phone, by touch | works, with a caveat | by hand: acknowledge, silence from a sheet at the bottom, undo. An action pressed right after another is dropped: APP-F10 |
| APP-52 | Learn that the undo has closed after 60 s | works | by hand: "The undo window closed at 02:26. The silence ends at 02:40; ending it early is not in this app yet." |

### Settings and keys

| Id | What a user can do | Result | Evidence |
|---|---|---|---|
| APP-60 | Make a key, see its secret once, use it at once, disable it, delete it | works | test. By hand: a deleted key was refused after 58.0 s, a disabled one after 59.6 s |
| APP-61 | Without `admin`: be told what the key may do, and see no keys | works | test |
| APP-62 | Choose a theme that holds in every tab | works | test |
| APP-63 | Rotate a key, with the old secret kept for 1 h, 24 h, 7 days or not at all | works | by hand |
| APP-64 | Rotate the key of the tab itself and go on working | works | by hand. "End it now" is not offered for it, and the dialog says why |
| APP-65 | Not lose a new secret by Escape, Back, a reload or a lost answer | works | by hand: each is held or asked about; after a lost answer the key's row says to rotate it (when the next read fails too: code review, 2) |
| APP-66 | Not lose the last admin key | works | by hand |
| APP-67 | Manage keys on a phone, by touch | works | by hand: disable, enable, delete with its name typed; making one: code review, 11 |
| APP-68 | See when a key was last used, before deleting it | not implemented | by hand: APP-F23, and CTL-F10 for the API |

### When something goes wrong

| Id | What a user can do | Result | Evidence |
|---|---|---|---|
| APP-70 | Have a key deleted while a page is open, be told, sign in again, be where one was | works, with a caveat | test on Explore; the lists and a dashboard by hand. A monitor's page says nothing: APP-F5 |
| APP-71 | Read on in Explore while the API cannot be reached, and recover without doing anything | works | test |
| APP-72 | See that a query is slow, and cancel it | works | test; by hand the stop after 60 s |
| APP-73 | Have a busy API asked again, and a failure explained | works, with a caveat | test on Explore. A dashboard's panels and the lists do not ask again, they offer it |
| APP-74 | Go on after a release, when an old file is gone | broken | APP-F7, `todo` |
| APP-75 | Be told that the device is offline | broken | APP-F2, `todo` |
| APP-76 | Sign in while the control plane fails: 429, 503, an HTML page, no answer | works, with a caveat | by hand: said, nothing stored. No answer at all: APP-F15 |
| APP-77 | Mistype an address of the app | works, with a caveat | by hand: `/dashboard`, `/explore/`, `/monitors/<id>` and `/login` answer a person with a line of JSON |

### For everyone

| Id | What a user can do | Result | Evidence |
|---|---|---|---|
| APP-80 | Use every view with assistive technology: WCAG 2.2 AA by axe-core, both themes, 1440 and 400 px | works | test: nine views, light at 1440 px and dark at 400 px by touch; by hand the other two pairs, 320 px and 200 % zoom. A screen reader was not run |
| APP-81 | Read a monitor on a phone | broken | APP-F17, `todo`: anomaly, SLO and expression monitors scroll sideways |
| APP-82 | Use the app by keyboard alone | works, with a caveat | by hand on every view: every control is reached, in reading order, with a visible ring. The silence menu does not follow the arrow keys, and Tab leaves it open |
| APP-83 | Ask for less motion | works | by hand: only an edge that follows the scroll position is left |
| APP-84 | Leave a page open for hours | works | by hand, below |
| APP-85 | Have a page that does not jump while it loads | works | by hand: at most 0.030 (a dashboard of 20 panels); the rule is 0.05 |
| APP-86 | Have two tabs with two tenants, and sign out of one | works | by hand |
| APP-87 | Trust the console: no error of the app, no violation of its policy | works | by hand, 19 views in 7 modes, and in every script below |

Memory, measured here on the heap after two collections: a dashboard of 20 panels refreshed 120 times, 6.2 to 9.8 MB
and level from the 60th on; a monitor with 45 alerts read 120 times (an hour of its 30 s clock), 4.8 to 5.4 MB, level,
with the same number of nodes; Explore with 240 queries of 40 series over an hour, in about a minute, 5.5 to 15.3 MB, and
7.1 MB 75 s later.

## What is not there

In the order in which I think they would be missed. "Said" is whether the app tells the person.

| Id | What somebody would look for | Result | Said | What there is |
|---|---|---|---|---|
| APP-N1 | A page that refreshes by itself: a dashboard on a wall, Explore during an incident, the list of monitors | not implemented | no | Only one monitor's state is read again (30 s). `time.refresh` in a dashboard is accepted and ignored without a word |
| APP-N2 | Logs and traces | not implemented | no | viz stores both; Grafana shows them. Only a dashboard's panel mentions them, to say that it does not run them |
| APP-N3 | Make, change, move, delete a dashboard | not implemented | Help, the empty list | The API and MCP |
| APP-N4 | Decide on an agent's proposal, see a dashboard's revisions, restore one | not implemented | no | The documentation says "nothing changes until a person applies it", and the person can only do so with `curl` |
| APP-N5 | Make, change, try or delete a monitor; choose who is notified | not implemented | Help, the empty list | The API |
| APP-N6 | Stay signed in: open a dashboard in a new tab, come back tomorrow, sign in as a person | not implemented | at sign-in | Ctrl+click on a dashboard, or a link from a chat, asks for the key again in each new tab |
| APP-N7 | Know how to begin. In an empty tenant Explore offers a query that finds nothing, and the lists name API routes; none of them says that data has to be sent, or how | not implemented | no | Help's link to the documentation |
| APP-N8 | End a silence early, see all silences, silence for another length, act on one alert of many | not implemented | the first | Undo, for 60 s; then the API |
| APP-N9 | The tenant's settings: retention, limits, notifications, what agents may do; the audit log; connected agents | not implemented | no | The API |
| APP-N10 | Charts as the dashboard asks for them: area, stacked, bars, log scale, thresholds, own legends; heatmaps | not implemented | heatmaps | APP-F19 |
| APP-N11 | Two queries in one chart, a history of queries, saved ones | not implemented | no | The browser's history |
| APP-N12 | Apply a zoom to the whole dashboard; one crosshair over all its charts | not implemented | no | "Open in Explore" |
| APP-N13 | Variables with several values, or typed by the person | not implemented | half | APP-F13 |
| APP-N14 | Export a table as CSV | not implemented | no | JSON, or the text |
| APP-N15 | More than 200 dashboards, lists sorted by a column | not implemented | yes | Search |

## The browser suites that exist

From a detached worktree of `main` at c98a86f, on this machine. No product defect was found by any of
them that is not in this file.

| Suite | Passed | Failed | Why |
|---|---|---|---|
| `app.cjs` | 158 | 1 | the test: it does not know Help's "Documentation" section (D98) |
| `errors.cjs` | 14 | 0 | |
| `dashboards.cjs` | 129 | 0 | |
| `monitors.cjs` at 00:29 UTC | 78 | 10 | the time of day: its incident fell on the day before, so the page rightly writes "23 Dec 21:47" where the test wants "21:47". In one of the ten the longer words push a row over the window's edge, where the test measures it |
| `monitors.cjs` at 03:33 UTC | 88 | 0 | |
| `keys.cjs` | 135 | 0 | |
| `layers.cjs` | 212 | 0 | with ports of its own. With the default ports it cannot start: its second app and its mock both take 8881 (`layers.cjs:38`) |
| `spacing.cjs` | 479 | 0 | |
| `prod.cjs` | 22 | 1 | the test (`prod.cjs:138`): it does not know the links to the documentation in the document's head |
| `real.cjs`, on the real API under `wrangler dev` | 30 | 1 | the test: it wants the mock's list of dashboards and the real one to read the same, but one of the mock's was changed by an agent, and since 5 December the list marks that (`DashboardsListPage.tsx:305`) |
| `contract.cjs`, the real API under `wrangler dev` against the mock | 105 | 52 | the tests. 51: since 5 December the API sends six cost headers that the mock does not (`x-viz-bloom-*`, `x-viz-index-waves`, `x-viz-span-waves`). 1: the data is of 18 November, and since 18 December that is past the default retention of 30 days, so the API has rightly dropped it. With the retention set to ten years first, the same query has all its points |
| design system: `check.mjs`, with 31 previews rendered | 890 | 0 | also with the app's source |
| design system: `audit.mjs`, 45 pages in 14 layouts | | 331 | 328: the product, APP-F22. 3: the audit. It looks for a word where it was before scrolling and allows for `fixed`, not for `sticky` (`audit.mjs:165`); nothing overlaps there |

## Findings

Major: it misleads, or breaks what is documented, in an ordinary case. What misleads only in a rare one is minor.

### APP-F1 (major): a monitor's page says that somebody was notified when the delivery failed

- **Reproduce.** Send a tenant's alerts to a webhook that answers 405, let a monitor fire, open it.
- **Should.** Say that nobody could be told. Whoever is on call decides by this line whether to call somebody.
- **Happens.** Under the monitor's name: "Not acknowledged. Notified rv-oncall (a webhook) at 00:35; repeats at 04:35."
  Only the history, at the bottom of the page, has "Delivery failed: HTTP 405".
- **Cause.** The ruler sets `lastNotifiedAt` when it has handed the notification to its queue
  (`ruler/src/notifier.ts:1055`), and the page takes that for a delivery (`app/src/monitors/MonitorPage.tsx:275`,
  `:305`). The history entry that says so (`deliveredAt: null`, `failed`) is in the same answer.
- **Fix, small, in the page.** Take the latest `notified` entry: "Could not notify rv-oncall at 00:35: HTTP 405".
  Better, in the ruler: `lastNotifiedAt` only for what arrived, and a `lastFailure` beside it.
- **Repaired** (D122), by the delivery in the same answer: "Could not notify rv-oncall at 00:35: HTTP 405", with the warning mark and when it is tried next. One without an answer yet is said to be on its way.

### APP-F2 (major): when the network goes, the pages fall silent, and a dashboard loses its figures

- **Reproduce.** Open Explore with a result, turn the network off (DevTools, Offline), press Run or "6 h". Then the
  same on a dashboard with Refresh, on the dashboards list with a search, and on the monitors list with "All".
- **Should.** "Say so once, at the top of the page, in a banner; keep everything already loaded usable; retry by
  itself and remove the banner when the connection returns" (`design-system/project/README.md:114`).
- **Happens.** Explore and both lists: nothing at all. No request, no banner, no busy state; Explore's note reads
  "Showing the previous time range" for as long as it lasts. On a dashboard every panel's chart and figures are replaced
  by "This panel's query could not run"; there is no banner, and nothing asks again when the network is back. With the
  browser online and only the API out of reach, a dashboard does the same, while Explore does it right (APP-71).
- **Cause.** TanStack Query pauses a query while the browser says it is offline, and the app draws no paused state
  (`app/src/main.tsx:22`: no `networkMode`). The banner's probe is started only by a failing query of Explore
  (`app/src/shell/AppShell.tsx:16`). The dashboard's store keeps the old answer
  (`app/src/dashboards/store.ts:207`), but the panel shows the error in its place (`PanelView.tsx:112`).
- **Fix.** `networkMode: 'always'` for all queries, one line, turns silence into the errors the pages already draw. Start
  the probe from any network error, in the API client: small. Draw a stale panel with a line about the failure, as
  Explore does: medium.
- **Repaired** (D122): one banner at the top of every page, what was on screen stays and says for how long it was not updated, and everything is read again at the first answer.

### APP-F3 (major): a monitor's chart stands still while the page says "Read just now"

- **Reproduce.** Open a monitor, wait a minute, press Refresh. Watch the requests.
- **Should.** Show the query "over a range around now" (Help). The range beside it reads "… to 01:29 (now)".
- **Happens.** The state and the history are read again every 30 s and by Refresh; the chart is not, by either. After 65 s
  and a Refresh, no range query had been sent; a click on a range preset sent one. A page left open during an incident
  shows a chart that ends when it was opened, under a state line that says "Read just now".
- **Cause.** The chart's window is computed once per range (`MonitorPage.tsx:740`, `setAsked` only on `[from, to]`).
- **Fix, small.** Move the window with each Refresh, and with the 30 s clock while the range ends "now"; keep the drawn
  chart meanwhile (it already does so for a new range).
- **Repaired** (D122): the chart is read again with the monitor, every 30 s and by Refresh. A chart somebody reads is not drawn anew under them.

### APP-F4 (major): nobody is ever "you", and nobody has a name

- **Reproduce.** Acknowledge a firing monitor.
- **Should.** "Acknowledged by you at 09:31" (`app/README.md:2062`), and for the others, who it was: that is what an
  acknowledgement is for.
- **Happens.** `Acknowledged by key:<16 letters and digits> at 01:27`, to the person who pressed the button and to
  everybody else; the same in the history and beside a silence.
- **Cause.** The ruler writes the public part of the key (`ruler/src/http.ts:868`), `whoami` answers with the key's id
  (`subject`, `key:k_…`, `control/src/identity.ts:18`), and the page compares the two (`app/src/monitors/model.ts:63`). The mock
  uses one form for both, so `monitors.cjs` passes.
- **Fix.** Small: compare with the public part of the tab's own key, which the app has. Whole: one subject for a caller in
  `contracts/`, and its name beside it in the ruler's answer.
- **Repaired**: the tab knows its key by both names, and the others are shown by the name in the ruler's answer (D112), or by the public part as Settings shows it.

### APP-F5 (major): a monitor that can no longer be read keeps its last state, without a word

- **Reproduce.** Open a monitor. Then delete it through the API, or delete the tab's key and wait a minute, or have the
  monitors API answer 503. Press Refresh.
- **Should.** Keep the last state and say that it is old and why, as Explore does ("Sign in again"), or that the monitor
  is gone.
- **Happens.** "Not firing", "Read 41 s ago", and no message. The only sign is that this age grows.
- **Cause.** The page draws an error only while it has never read the monitor (`if (error && !doc)`,
  `MonitorPage.tsx:236`).
- **Fix, small.** One notice above the state line: gone, refused (with "Sign in again"), or not answered since 02:04.
- **Repaired** (D122): one notice at the top of the page says that the monitor was deleted, or that the key no longer works or may not read it, and from when the rest is. What cannot be done is not offered.

### APP-F6 (minor): Run with a changed query while another is running does nothing

- **Reproduce.** Run a query that takes 1.5 s, change it at once and press Ctrl+Enter.
- **Should.** Run what is in the editor. Help: "Run the query, from the editor or anywhere on Explore".
- **Happens.** The press is dropped without a word. The first query's answer arrives and stays, under the text of the second;
  only the small line above the chart says which query it answers.
- **Cause.** `if (loadingRef.current) return` (`ExplorePage.tsx:276`) is meant for a second press on the same query.
- **Fix, small.** Return only if the query, range and step are those that are running.
- **Repaired** as proposed.

### APP-F7 (minor): after a release, one missing file stops the whole page

- **Reproduce.** Open Settings, make the server answer 404 for `assets/PromqlEditor-*.js` (or `KeysSection-*.js`), go to
  Explore (or load Settings). It happens to a tab older than three releases of the app, in the seconds in which
  a release spreads, and after a rollback (`deploy/README.md:748`).
- **Should.** "The query is then shown as text in the well, and Run query still works" (`app/README.md:3072`); "viz was
  updated, not a crash" (`deploy/README.md:821`).
- **Happens.** "This page stopped working", with "Failed to fetch dynamically imported module …". In Settings,
  Sign out goes with it. "Load the page again" helps.
- **Cause.** There is one error boundary, around the page (`app/src/shell/AppShell.tsx:146`). The files of the views
  themselves are handled: a missing `MonitorsPage` reloads the tab once, by itself.
- **Fix, small.** A boundary around the editor and one around the keys, with the words `app/README.md` promises.
- **Repaired**: a boundary around the editor, with the words that were promised, and one around the page inside the shell, so that the navigation stays.

### APP-F8 (minor): a link whose range ends before it starts shows an empty page

- **Reproduce.** `/explore?q=up&from=now&to=now-1h`; then press Run. Or the same range on a dashboard.
- **Should.** Say what is wrong, as the range's own form does: "To is not after From. Set From earlier, or To later."
- **Happens.** Explore shows no result, no message, and Run does nothing. A dashboard reads "0 panels, all answered."
- **Cause.** `enabled: q !== '' && window_ !== null` (`app/src/explore/ExplorePage.tsx:215`).
- **Fix, small.** Show the form's own sentence when the address gives no window.
- **Repaired** as proposed, in Explore and on a dashboard.

### APP-F9 (minor): a key pasted with a curly quote or a dash hangs the sign-in form

- **Reproduce.** Paste `viz_abc…` with a “ or a – in it, press Sign in.
- **Happens.** The button stays busy for ever, nothing is said. Mail programs and documents change quotes and hyphens like this.
- **Cause.** The browser refuses such a header with an exception that is not a `PromApiError`, thrown where the client
  builds the request's headers (`app/src/api/client.ts:377`), and `signIn` does not expect one (`session.tsx:212`).
- **Fix, small.** Check the shape of the key before asking: `viz_`, 16 characters, `_`, 40 characters.
- **Repaired**: a character that no key has is refused before anything is sent. The length is not checked, so that it can change.

### APP-F10 (minor): an action pressed right after another one is dropped

- **Reproduce.** Silence a monitor and press Undo as soon as it is there (by script, 41 ms later). Or press Undo and
  then "Unacknowledge", by mouse or by touch.
- **Happens.** Nothing is sent and nothing is said: the monitor stays silenced, or acknowledged. A second press works. The
  slower the connection, the longer this lasts.
- **Cause.** The action counts as running until the monitor has been read again (`MonitorPage.tsx:167`, `:228`).
- **Fix, small.** Clear `busy` when the write has answered, before the read.
- **Repaired** as proposed.

### APP-F11 (minor): a monitor's own unit is dropped, and large thresholds read "1.00e+3"

- **Reproduce.** A monitor with `"condition": {"op": ">", "threshold": 500, "unit": "messages"}`; another with 1000.
- **Should.** "Its message, runbook and threshold as written" (Help).
- **Happens.** "> 500" and "> 1.00e+3", in the list, on the page and in the text form.
- **Cause.** Only units the chart knows are printed, and three significant digits are kept (`app/src/monitors/model.ts:265`).
- **Fix, small.** Print an unknown unit after the number; write numbers up to a million in full.
- **Repaired in #59** (D118), as proposed: "> 1,000 messages".
- **Repaired**: the unit as the monitor names it, and numbers up to a million in full.

### APP-F12 (minor): infinite values and NaN are empty cells

- **Reproduce.** `up / 0`, a common result of a ratio without traffic; look at the table and at "Text".
- **Happens.** The cells are empty, and the text reads "a: last , lowest , highest ; no data for part of the range." The API's
  answer has the values: `+Inf`, `NaN`.
- **Cause.** `app/src/lib/series.ts:104` makes them gaps, which is right for the line and wrong for the figures.
- **Fix, small.** Carry the last value as it came for the legend, the table and the text.
- **Repaired in #59** (D118), and the lowest and highest too: "last +Inf, lowest 1/s, highest +Inf; +Inf is not drawn".

### APP-F13 (minor): a variable with several values shows one of them

- **Reproduce.** A dashboard whose variable has `"multi": true` and `"default": ["a", "b"]`.
- **Happens.** Only "a" looks chosen while the panels show a and b. A link with `var.x=a,c` is answered with "given but not
  among the variable's values; ignored". `app/README.md` lists several values as not implemented; the page does not.
- **Cause.** `aria-pressed={value === v}` against a list (`app/src/dashboards/DashboardsPage.tsx:488`).
- **Fix.** Small: press each chosen value. Whole: let the person choose several.
- **Repaired**, the small way: each chosen value is pressed, in the segments and in the select. Choosing several is not built.

### APP-F14 (minor): signing out can be undone by an answer that was still on its way

- **Reproduce.** Reload Settings on a slow connection and press Sign out before `whoami` has answered (6 of 6 with 1.5 s).
- **Happens.** The page says "Not signed in", then shows the key's name, tenant and scopes again, and keeps them in the tab's
  storage. The key itself is gone and no request can be made; what is left is a page that looks signed in.
- **Cause.** The first check's answer sets the session whatever happened since (`app/src/shell/session.tsx:192`).
- **Fix, small.** Drop the answer if the key has changed meanwhile.
- **Repaired** as proposed.

### APP-F15 (minor): a sign-in without an answer waits for ever, without a word

- **Reproduce.** Hold back the answer of `/api/v1/control/whoami` and press Sign in.
- **Should.** Words after 400 ms, Cancel after 2 s, an end at 60 s: the design system's table for everything that waits.
- **Happens.** A busy button, for more than 65 s. The first check of a tab counts the seconds, and has no end either.
- **Cause.** `whoami` has no time limit (`session.tsx:145`). **Fix, small.** One, of 15 s, and the sentence for "no answer".
- **Repaired**: words after 400 ms, Cancel after 2 s with the key still in the field, and an end at 15 s that says why.

### APP-F16 (minor): the dashboards list says "Read 1 Jan 1970 00:00."

- **Reproduce.** Type into the search with a connection that takes a second.
- **Cause.** The age is that of data shown as a stand-in, 0 (`DashboardsListPage.tsx:126`).
- **Fix, one line.** Use the age of the whole list, `all.dataUpdatedAt`.
- **Repaired**: the age is that of the rows on screen, and the caption says that they are the search before.

### APP-F17 (minor): the page of an anomaly, SLO or expression monitor scrolls sideways

- **Reproduce.** Open one at 400 px, or at 1440 px with 200 % zoom.
- **Should.** "Nothing scrolls the page sideways, at any width from 320 px to 1500 px, at 200% zoom" (design system).
- **Happens.** Page widths at 400 px: 409 (expression), 485 (SLO), 582 px (anomaly). At 720 px, a 1440 px window at 200 %: 814, 951,
  1049. An anomaly monitor does it at 1440 px too: 1529.
- **Cause.** The threshold is a sentence, and it stands in `.vz-qty`, which does not wrap (`MonitorPage.tsx:560`,
  `design-system/src/components.css:30`). `spacing.cjs` and the audit have no such monitor.
- **Fix, one line.** `vz-qty` only around a number with a unit.
- **Repaired**: a rule that is a sentence wraps. `monitors.cjs` has one monitor of each kind at 320 px.

### APP-F18 (minor): the text to copy for an agent leaves out the panels that failed

- **Reproduce.** A dashboard of 20 panels, three of which fail: "Copy the digest for an agent".
- **Happens.** "17 panels: 2 crit, 1 warn, …", and not a word about the other three. The page's own text form names them.
- **Cause.** Only panels with an answer are given to `dashboardText` (`DashboardsPage.tsx:388`).
- **Fix, small.** A line for each: its name, "could not run", and the API's words.
- **Repaired** as proposed.

### APP-F19 (minor): a chart does not say which of the dashboard's instructions it leaves out

- **Reproduce.** Panels with `"style": "area", "stack": true`, with `"style": "bars", "yScale": "log"`, and with `thresholds`.
- **Happens.** Each is a line chart on a linear axis without a threshold, and nothing says so; a stacked chart of shares reads
  as something else. The copied text calls a panel "[CRIT]" that looks calm on the page. The schema and the API accept
  all of them, `app/README.md` lists them as not implemented, Help does not.
- **Fix.** Small: one line in the panel's head. Whole: draw thresholds first; the monitor's chart already can.
- **Repaired**, the small way: a line in the panel's head names what is not drawn yet. Drawing it is still to be done.

### APP-F20 (minor): "which is why the monitor cannot be evaluated", when it can

- **Reproduce.** Let only the chart's query of a firing monitor be answered with 503.
- **Happens.** "The ruler runs the same query, which is why the monitor cannot be evaluated", under "Firing since 00:35".
- **Cause.** One sentence for every failure (`MonitorPage.tsx:832`). **Fix, small.** Say it only for a refused query (400, 422).
- **Repaired** that way (`app/src/monitors/ChartFailure.tsx`), and not for a limit or a range too long, which are the chart's alone.

### APP-F21 (minor): on a device whose clock runs ahead, figures are too low, without a word

- **Reproduce.** Set the device's clock one minute ahead and open a dashboard with a stat of `sum(rate(…[5m]))`, or run that
  query in Explore.
- **Should.** Show the last value there is, or say that the device's clock is wrong. Minor because the device has to be wrong:
  one that sets its clock by the network is not. (Grafana, too, takes "now" from the device; from memory, not run here.)
- **Happens.** The API's value was 575 req/s. The page showed 532 with a clock 30 s ahead, 446 at 1 min, 360 at 2 min and 72 at
  5 min: the last points of the range lie after the last sample, where `rate` sees less and less of it. From 5 min on, an
  instant query is empty. With a clock behind, everything is as old as the clock is wrong, "updated just now".
- **Cause.** The end of every range is the device's `Date.now()`. A monitor's page does correct for it (`skewMs`).
- **Fix, small.** Take the difference from the `Date` header of the API's answers and use it for "now"; say so from 30 s on.
- **Repaired** (D122) as proposed, for every "now" in the app, from the first query after a reload on.

### APP-F22 (minor): in a folded table, a tap on "Actions…" opens the row instead

- **Reproduce.** The design system's `dist/preview/Table.html` at 400 px: press "Actions…" in the monitors example.
  `tools/audit.mjs` reports it for every such row, below 1200 px.
- **Should.** "Other controls in the row, 'Actions…', lie above it" (`design-system/src/components.css:178`).
- **Happens.** The row's link gets the tap. No table of the app has both a link as its key and a control in the row yet: the keys
  have no link (APP-67), the lists no controls. The first one that has both is broken on a phone.
- **Cause.** `b324e5c6` gave the first cell `--layer-sticky` (2) and left the row's controls at `--layer-raised` (1); before, both
  were 1. The folded cell is `position: static`, but as a flex item it keeps its `z-index`.
- **Fix, one line.** `z-index: auto` for the key cell of a folded row (tried in the page: the button gets the tap again).
- **Repaired** in the design system as proposed, for both kinds of folded table.

### APP-F23 (minor): Settings says that a key's last use is reported every hour, and nothing reports it

- **Reproduce.** Use a key for two hours, open Settings.
- **Happens.** "Last data use is what the data path reports, which it does hourly, so it can be up to an hour behind", over a
  column that reads "Not reported" for every key. Somebody who takes that for "not used" deletes a key in use.
- **Cause.** Nothing calls `Tenant.recordUsage` (CTL-F10), but the answer says `usage: {resolution: "1h"}`, and the page
  turns that into the sentence (`app/src/keys/KeysSection.tsx:397`).
- **Fix, small.** Until it is reported: "viz does not record yet when a key was last used", and no column.
- **Repaired** as proposed. The column comes when control reports a last use.

### APP-F24 (minor): Help and "Getting started" are behind the app

- A text note and a heatmap are "shown as its text form": a note is drawn as a note, a heatmap as a table.
- "A key is made … through the control API": Settings makes keys.
- "Space or Enter shows or hides one" series: the first press shows only that one; later presses add and remove.
- "Getting started" says "Settings, then API keys"; the section is called "Keys".
- **Fix, one line each.**
- **Repaired**: Help says what the app does now.

### APP-F25 (minor): seven browser suites do not pass on `main`, and nothing runs them

- `app.cjs` and `prod.cjs` fail since the documentation was added (D98), `real.cjs` and `contract.cjs` since 5 December,
  `audit.mjs` since 9 December (APP-F22); `layers.cjs` cannot start with its default ports, and `monitors.cjs` fails around
  midnight UTC (table above). No workflow runs a browser suite (`ci.yml` says so), so a red one is noticed when somebody
  next runs it by hand.
- The data of `real.cjs` and `contract.cjs` has a fixed date, which is now past the default retention. `real/stack.mjs` has to
  set a long one, or every later run compares with less data than it sent.
- The mock hid APP-F4 and APP-F1: it gives one form of a caller's name, and its deliveries never fail.
- **Fix, small to medium.** Mend the seven; run `app`, `errors` and `prod` in CI, and `app.e2e.mjs` against a stage.
- **Repaired in #37** (D109): the suites pass, and each runs on the pull requests that change what it reads.

### APP-F26 (nits)

- "Enable" on a key says "Enabled" at once; it took 59 s until the key worked. "Disable" does say up to a minute.
- A query typed but not run is lost on a reload, and a range preset runs the old one.
- Two samples 15 s apart have the same time in the chart's readout: it has no seconds.
- 1e308 is written out in more than 300 digits in the text form.
- `/dashboard`, `/explore/` and other near misses answer JSON; `/docs/nope` answers a page.
- **Repaired** in part: Enable says that it can take a minute; a typed query survives a reload in its tab, and a range or a step asks what is typed. The chart's readout has seconds and its text form short numbers since #59. The near misses of an address still answer JSON.

Found here too, and reported by the code review (`code-services-and-app.md`), confirmed on the stage: its 1 (the
sentences under anomaly and SLO charts; "Above" for a monitor that fires below its threshold), 3 (a step equal to the automatic one)
and 11 (a refused "New key" is out of view at 1440 by 900 and on a phone; visible at 1920 by 1080).

## Not tested

- **Firefox, Safari, real phones**: only Chromium is on this machine; touch and the phone are Chromium's emulation.
- **A screen reader by ear.** axe-core and the accessibility tree only.
- **A real release under an open page.** The missing files were simulated; how long old files are kept is
  `deploy/`'s promise, which the operations review looks at.
- **A person's sign-in, OAuth screens**: not part of the app; the MCP review has them.
- **Speed.** The machine was shared, so no time here is a claim. The app's own budgets were not measured again.
- **An hour of real time.** Memory was measured over an hour's worth of refreshes, with the page's clock moved.

## What I ran

- Node 22.24, Playwright 1.63.0, Chromium headless shell 1243, axe-core from `app/`'s lockfile; 2026-12-24,
  00:28 to 04:33 UTC.
- The stage's app was the build of c98a86f: every hashed file it serves equals the one built here.
- The suite: `node e2e/run.mjs --url <stage> --keys <keys> --only app`: 31 passed, 0 failed, 19 `todo`, twice in a row
  (03:47 and 03:50 UTC), 163 s and 184 s on a busy machine.
- The fixes suggested for those 19 were also tried, in a scratch copy of the app with `/api` on the stage: there all 19
  tests pass. So the causes above are the causes, and the tests can turn green. Nothing of that copy is committed.
- The existing suites: `node e2e/<name>.cjs` in `app/`, `node tools/check.mjs` and `node tools/audit.mjs` in `design-system/`.
- 38 scripts for the rows marked "by hand", in one tenant with 336 series at 15 s for about four hours. No load
  test, no deployment of my own, no cost worth naming. Everything made was deleted again, but for the notifier's
  configuration, which the API can only replace: it now names a receiver that sends nowhere.
