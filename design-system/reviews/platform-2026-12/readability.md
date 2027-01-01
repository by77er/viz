# Readability review of viz, December 2026

What was read: the web app at `c98a86f1` (sign-in, Explore, dashboards, monitors, Settings and keys, Help, command palette, and
their empty, loading, error, partial and not-found states), the Slack and webhook text of the ruler, the OAuth approval page, and the
typography of `/docs`. The app ran against its own mock server. 121 states were captured at 1440 and 400 px in both themes, 20 of
them again at 200 % zoom, and 15 pages of documentation and approval at all three; every line of text in them was measured in the browser.

"Measured here" means that. Nothing here was measured on Cloudflare or in production, except five plain GETs of public addresses.

Severity follows the programme's rule. **Major**: it misleads, or it breaks reading in a common case. **Minor**: it slows.
**Nit**: it is untidy. There is no blocker.

## Verdict

viz reads well for a tool of its kind, and where it fails it is rarely the type. Contrast, alignment, units and ages are better than
in most products: no enabled text falls below 4.5:1 in either theme, the page survives 200 % zoom, and the sentences are short (school
grade 3 to 7). What slows a reader is meaning. The charts round until different values look alike, one threshold turns an axis into
"2,147,483,648 GiB", the name and the number of a series stand a screen apart, errors lead with the server's words and end with the
advice, on a phone the answer and the error land below the screen, and the message that wakes someone at night repeats a name three
times and leaves out the threshold, the time and the link. The words come from the architecture ("the API", "the ruler", "this tab's
key") more than from the reader. Most of it can be fixed in the chart script, one error table, one payload function, the order of
four pages and about 120 strings.

## What is good and must be kept

- **Every figure has its unit and every result its age.** "min" never "m", "just now" and "43 s ago", thousands separated, minus signs
  as minus signs, figures in tabular mono and right-aligned.
- **A state is a shape and a word, never a colour alone.** Under simulated deuteranopia the chart's slots 4 and 6 are almost one colour
  (CIEDE2000 1.9 light, 0.7 dark), and they still read apart, because slots 5 to 8 are dashed in the line and in the key.
- **It says how complete it is.** "Showing the previous query", "this result may be incomplete", "3 of 41 routes", "no data for part of
  the range". Keep these sentences where they are.
- **The names of the series stand at the ends of their lines**, and they go away when they would sit on the wrong line.
- **The line under the time fields** ("18 Nov, 09:30 to 12:30, 3 h, UTC") tells how a typed time was read, with its zone.
- **The monitor's head**: the state, since when and for how long in 20 px under the name, then who was told and when it repeats.
- **Deleting and disabling say what will stop**, buttons are verbs, undo shows its deadline, and what an agent wrote says so.
- **200 % zoom.** The page takes its narrow form. In 20 states only one note, one table column and the time of one marker were cut or had
  to be scrolled.
- **Screen readers** get named regions, one heading per panel, a table for each legend, `alert` on errors, and a chart that says how
  to read it with the arrow keys.
- **The documentation's body text** (15/24) and its not-found page. **The approval page's first line**, "Approve only a connection you
  started yourself".
- **The dark theme's ink** is #f2f2f2 on #121212 (16.7:1), already softer than white. Many articles say that people with astigmatism
  see light text on black blur; I found no controlled study, so nothing here rests on it.

## Findings, by how much they slow a reader

### R1. Different values read the same (Major)

**Where.** The chart's legend, readout and text form, and Explore's table, on every query whose series differ in size.

**Measured here.** Left, what the page prints; right, what the change below prints from the same numbers (both functions run on them).

| query | series | true last value | now | proposed |
|---|---|---|---|---|
| p95 latency by service | orders | 0.795 s | 0.8 | 795 ms |
| | checkout | 0.459 s | 0.5 | 459 ms |
| | catalog | 0.125 s | **0.1** | 125 ms |
| | auth | 0.062 s | **0.1** | 62.4 ms |
| the same, after one spike to 30 s | three services | 0.060, 0.070, 0.040 s | **< 1, < 1, < 1** | 0.060, 0.070, 0.040 s |
| rate by route and status | /token 500 | 0.456 /s | **< 1** | 0.456 |
| | /logout 400 | 0.014 /s | **< 1** | 0.014 |
| rate, largest 41,231 /s | small | 3.2 /s | **< 1k** | 3.20 |
| `up` | | 1 | 1.00 | 1 |

catalog is twice as slow as auth, and the two rows are identical in Last, Min and Max. In the table of 36 series 15 rows read "< 1",
though their values run from 0.014 to 0.456, a factor of 33; ten of the twelve status-500 rows are among them.

**Why.** The step of the axis sets the decimals of every figure (Chart README, "One number format per chart"), so the largest series
decides how much of the smallest is left. Whoever came to compare the small ones gets no answer, and no sign that one is missing. The
monitor pages (`sig`, `app/src/monitors/model.ts:235`) and the dashboards' text form (`app/src/dashboards/textForm.ts:46`) already keep
three significant digits, so one value also reads 459 ms on one page and 0.5 on the next.

**Change**, in `design-system/project/components/Chart/preview.html`:

1. `numberFormat(…).value` (line 199) keeps three significant digits and at most three decimals. The ticks keep `tickDec`, and "k" stays
   on the axis, which has 44 px: a column has room for "41,231", and "41.2k" over "3.20" would be two scales in one column.

   ```js
   value: (raw) => {
     if (raw == null) return ''
     const k = suffix === 'k', v = k ? raw : raw / div, end = k ? '' : suffix, a = Math.abs(v)
     if (a > 0 && a < 0.0005) return (v > 0 ? '< ' : '> ' + MINUS) + '0.001' + end
     const d = whole || a === 0 || a >= 99.95 ? 0 : a >= 9.995 ? 1 : a >= 0.9995 ? 2 : 3
     return (v < 0 ? MINUS : '') + abs(v, d) + end
   }
   ```

   `whole` is true when every value of the result is a whole number and `div` is 1; `chartModel` already walks the values for min and
   max and can note it.
2. Keep the decimal points under each other: in a column, pad a figure on the right with one no-break space for each decimal it lacks,
   and one for the missing point. Every glyph of the mono is one width, so the pad is exact, and size still reads from the left. Reserve
   the column (lines 438 to 447) for the widest whole part plus the most decimals any value of the range needs, so that moving the
   crosshair still moves nothing.
3. `scaleUnit` for bytes and time chooses from the **median of the last values** instead of the largest value drawn, and steps up while
   the largest would reach 10,000. That turns the first query into milliseconds and leaves the spike in seconds.
4. Rewrite the rule in the Chart and Number READMEs: "One unit and one scale per column. Three significant digits, at most three
   decimals, decimal points in line." It replaces "one precision per column" and the paragraph about the step's leading digit.
5. `ResultTable.tsx` takes its figures from the same function (`charts/spec.ts:127`). Add the table above as a test.

![The legend now and as proposed](legend-now-proposed.png)

### R2. A threshold in gigabytes turns the axis into "2,147,483,648 GiB" (Major)

**Where.** Any chart in bytes whose threshold is a round decimal number. Seen on the mock's monitor "Checkout pod memory" (2 GB).

**Measured here.** The top tick reads "2,147,483,648", the gutter cuts it to "483,648", the line lies flat on zero, and the legend says
"1", "< 1", "1" GiB. The chart's own `valueTicks` gives `[0, 2147483648]` for 2 GB on a GiB chart and `[0, 549755813888]` for 500 MB on
a MiB chart.

**Why.** `valueTicks` (line 181) looks for the smallest step that puts a tick on the threshold. 2 GB is 1.8626… GiB, which no binary step
divides, until the step is so large that threshold ÷ step rounds to 0 and counts as a match.

**Change.** `const on = fits.find((s) => Math.round(th / s) !== 0 && Math.abs(th / s - Math.round(th / s)) < 1e-9)`. With it the same calls
give `[0, 0.5, 1, 1.5, 2]` and `[0, 128, 256, 384, 512]`, and 1 GiB, 1.5 GiB, 256 MiB and "no threshold" stay as they are. Add the two
failing cases to `design-system/tools/test/chart-rules.test.mjs`.

![The memory monitor's chart now](axis-bytes.png)

### R3. A name and its value are a screen apart (Major)

**Where.** The legend under every full-width chart, and every table with two or three columns, at 1440 px.

**Measured here**, from the end of the name to its first figure: 1,173 to 1,190 px in a legend with one-word names, 1,039 to 1,067 px with
three-label names, 1,289 to 1,320 px in Explore's two-column table. The rule that leads the eye across has a contrast of 1.27:1 (light) or
1.32:1 (dark); the hover tint needs a mouse. The four-column table of 36 rows has 394 px at the median, and reads well.

**Why.** To read one value the eye crosses three quarters of the screen on a row 25 px high, and lands on a neighbour. The table is wide
because the page is, not because its content is: the data is "unnecessarily separated"
([Web Typography: Tables](https://alistapart.com/article/web-typography-tables/)).

**Change.**

1. Legend: the script already measures the figure columns (`numW`, line 458). Measure the widest name the same way and set
   `width: min(100%, <name + figures>px)` on `.vz-legend-table`. `table-layout` stays `fixed`, so nothing moves with a new result. Tried on
   the running page: the distance falls from 1,173 to 61 px (image under R1).
2. `.vz-table[data-fit] { width: auto; max-width: 100% }`, set by `ResultTable`, the dashboards' value tables and the monitor's alerts table
   when they have three columns or fewer. Tried on the two-column table: from "orders" to its figure it is 71 px instead of 1,307.
3. Tables of four and more columns keep the full width.

### R4. Explore's error names the wrong thing and gives the next step last (Major)

**Where.** `app/src/explore/ExplorePage.tsx:755–797`, `app/src/api/errors.ts:109–158`.

**Quoted**, for a step that is too small:

> **The query could not run**
> exceeded maximum resolution of 11000 points per timeseries. Try decreasing the query resolution (?step=XX)
> The API answered bad_data with HTTP 400. The step is too small for this time range: the API returns at most 11,000 points per series.
> Use a larger step, or the automatic one.

The title is the same for eleven kinds of failure, also when nothing is wrong with the query (viz did not answer, the key was refused).
The first sentence is the server's own, with advice for an address the person never typed. The sentence that helps is the fourth.
**Measured here:** the last paragraph is one line of 171 characters at 1440 px, because an empty state inside a chart drops the measure
(`max-width: none`, `components.css:324`).

**Why.** People read the title and the button and decide from those two. A message says what happened and what to do, in that order, in
the person's words ([NN/g](https://www.nngroup.com/articles/error-message-guidelines/),
[GOV.UK](https://design-system.service.gov.uk/components/error-message/)). The design system says the same: "what happened, then what to do".

**Change.** Title by kind, next step, button, and last, in `vz-help`, what the server said. Nothing is lost: the status and the server's
words stay for whoever has to report them.

| kind | title | next step | button |
|---|---|---|---|
| network | viz did not answer | Check your connection, then try again. | Try again |
| auth, a key is set | Your key no longer works | It was disabled, rotated or deleted, or it has expired. Sign in with another key. | Sign in |
| auth, no key | You are not signed in | Sign in with a key that has the `read` scope. | Sign in |
| scope | Your key cannot read metrics | Sign in with a key that has the `read` scope. | Sign in |
| busy | viz is busy | It did not answer 4 tries in 8 s. Try again in a moment. | Try again |
| timeout | The query took too long | Choose a shorter time range, or select fewer series. | Try again |
| limit, what it reads | The query reads too much data | Choose a shorter time range, or select fewer series. | none |
| limit, points | The result has too many points | Use a larger step or a shorter time range. | Use the automatic step |
| resolution, own step | The step is too small for this time range | viz returns at most 11,000 points per series. Use a larger step. | Use the automatic step |
| resolution, automatic step | The time range is too long for one query | viz returns at most 11,000 points per series. Choose a shorter range. | none |
| unsupported | viz cannot run this query yet | It uses a part of PromQL that viz does not have. Write it another way. | none |
| query, place known | The query has an error at character 48 | *the server's sentence, which here is the useful one* | Go to character 48 |
| query, place unknown | The query has an error | *the server's sentence* | none |
| server | viz failed to run the query | The fault is in viz, not in your query. Try again. If it keeps failing, tell your viz administrator the time. | Try again |
| response | Something other than viz answered | A proxy or a network sign-in page may be in the way. Try again. | Try again |

Last line, 13 px, muted: `bad_data, HTTP 400: exceeded maximum resolution of 11000 points per timeseries. …`.
`.vz-chart > .vz-empty` keeps its height and limits its text: `.vz-chart > .vz-empty > p { max-width: var(--measure) }`.
The dashboards' panels (`PanelView.tsx:597–664`) take the same table. The query cannot be changed there, so "Open in Explore" stands where the
table has "Go to character 48" or "Use the automatic step".

![The error now and as proposed](error-now-proposed.png)

### R5. On a phone the answer, the error and the instructions lie below the first screen (Major)

**Measured here** at 400 × 800 px, without the mock's banner:

| page | what the reader came for | starts at |
|---|---|---|
| Explore | the result's heading; the plot | 707 px; 848 px |
| Explore, after a second query that fails | the error | 910 px, and the page does not scroll: all that changes in view is "Showing the previous query" at the bottom edge |
| a monitor | its message; its runbook | 1,563 px; 1,779 px (after the chart and the alerts) |
| a dashboard | the first number; four numbers take | 769 px; 1,400 px |

**Why.** Someone on call opens the monitor from the notification to read what is wrong and what to do; that is two screens down. Someone
who runs a query and sees nothing change presses again.

**Change.**

1. Explore under 640 px: From, To, Step and Unit fold into one line, `18 Nov, 09:30 to 12:30 · step 15 s · /s`, with "Change" at its end.
   They take 336 px today and would take 44, so the plot would start near 556 (computed, not tried).
2. When a query that a person started ends, and the result's head is out of view, scroll it to the top of the window
   (`scrollIntoView({ block: 'start' })`, without motion under reduced motion). Focus stays where it is.
3. Monitor, at every width: the message and "Open the runbook" go under the state line in the page head. The rows "Message" and
   "Runbook" leave "What it watches", and the template stays there.
4. Dashboards under 640 px: panels of one number stand two to a row. "932 req/s" at 44 px is 124 px wide and the column 176.

![Four places on a phone](phone.png)

### R6. A notification says its name three times and leaves out why it was sent (Major)

**Where.** `slackPayload`, `ruler/src/payload.ts:102–133`. Rendered here by running that function; not seen in Slack.

**Quoted**, one firing monitor:

> `text` [FIRING:1] Checkout 5xx ratio
> `title` [FIRING:1] Checkout 5xx ratio
> `text` • checkout: 5xx ratio is 8.4%
> `footer` viz:default

Missing: the threshold it crossed, since when, how serious it is, the runbook, a link to the monitor. The function already receives
`value`, `startsAt`, `endsAt`, `labels.severity` and `annotations.runbook_url`, and uses none of them. Worse in four cases:

- **An SLO or an anomaly alert loses its explanation.** The ruler writes a sentence for each (annotations `slo` and `anomaly`); the message
  reads only `summary` and `description`. An SLO alert arrives as "[FIRING:1] Checkout availability", the same again, and "• Checkout
  availability". The dropped sentence begins "error budget burning at 22.3× over 1 hour and 31.8× over 5 minutes".
- **Two monitors in one group** give "[FIRING:2] alerts", and a line without a summary reads "• alertname=Checkout p95 latency".
- **Resolved** repeats the text of the last firing evaluation, "✓ checkout: 5xx ratio is 8.4%" (from `statemachine.ts:160–187`; read, not
  run), so the good news states the bad figure as if it held.
- The Alertmanager-shaped webhook sends `generatorURL: ''` (`payload.ts:57`), so no tool behind it can link back either.

**Why.** This is the one text of the product read at three in the morning, on a lock screen that shows its first line. Slack prints `text` as
the message and `title` under it ([chat.postMessage](https://docs.slack.dev/reference/methods/chat.postMessage/),
[attachments](https://docs.slack.dev/legacy/legacy-messaging/legacy-secondary-message-attachments/)), so the same words appear twice.
[Datadog](https://docs.datadoghq.com/monitors/guide/notification-message-best-practices/) and
[PagerDuty](https://docs.pagerduty.com/ops-guides/incident-response-guide/alerting-principles) both ask for the metric, what it means and a link.

**Change.** `text` carries the headline and the attachment the rest, with no words in both:

> **Firing: Checkout 5xx ratio is 8.4%, above 2%**
> checkout: 5xx ratio is 8.4%
> Since 00:03 UTC · page
> Open the monitor · Runbook

> **Resolved: Checkout 5xx ratio, after 24 min**
> Fired 00:03, resolved 00:27 UTC.

1. First line: state, monitor's name, value, comparison in words, threshold. Several alerts of one monitor: "Firing: Checkout p95 latency,
   3 alerts". Several monitors: "Firing: 2 monitors: Checkout 5xx ratio, Checkout p95 latency", never "alerts".
2. One line per alert: `summary`, else `slo`, else `anomaly`, else `description`, else the labels without `alertname`. For a resolved
   alert: its labels and "resolved after 24 min", never the summary.
3. A time always has its zone here: the readers of a channel sit in several.
4. The link needs one new field, because the ruler does not know the app's address: `AlertUpdate.generator.url`,
   `{PUBLIC_URL}/monitors?id={monitor}`, set by the ruler from the deployment's `PUBLIC_URL`. `generatorURL` carries the same. This is a
   contract change (`contracts/rules.ts:834–857`). Unit and threshold come from the monitor's `condition`.
5. `fallback` is the first line. The attachment has no `title`.

The SLO sentence needs a rewrite before anyone sees it (`anomaly/src/detectors/burnrate.ts:155–158`, `ruler/src/slo.ts:570–576`). It is one
sentence of 51 words with two semicolons (school grade 16) and starts with a rate nobody can picture. Instead (grade 3): "At this rate the
error budget is gone in 20 h. 62% of the 30-day budget is left; the last hour used 3.1%. The budget is being spent 22.3 times too fast
(31.8 times over the last 5 min); this alert fires at 14.4."

### R7. Three more things the screen says are not so (Major)

| Where | It says | What is so | Change |
|---|---|---|---|
| A monitor's chart, `MonitorPage.tsx:769` | "Above 00:42", for every monitor. Seen on a monitor whose threshold line reads "< 2% threshold" and whose history reads "Went below 2%" (the mock's answer with its comparison turned round) | the value went *below* | `Pending 00:42`: the state's name, true for every comparison and for no data |
| The same chart's text, `preview.html:280` (`textLines`; read, not run) | "Above it at 01:41: none" | the monitor fires below | the comparison from the threshold's label: "Below 2% at 01:41: none" |
| Rotating a key that expires before the overlap ends, `KeysSection.tsx:1335–1336` | "Both secrets work until 18:00, when the key expires; then only the new one" | the key has expired, so neither works | "Both work until 18:00, when the key expires. Then neither works." |
| Help, `HelpPage.tsx:81, 154` | a heatmap or a text note "is shown as its text form"; a key is made "through the control API" | a heatmap is a table, a note is a note; an admin makes keys in Settings | "Heatmaps are shown as tables for now." "An admin makes keys in Settings." |

**Why.** A reader who catches one false sentence reads the rest with doubt. The first and third concern an outage: what happened, and when
senders will be refused.

### R8. Three dead ends: text cut at the edge, or two words (Major)

| Where | Now | Change |
|---|---|---|
| A page that fails, `ErrorBoundary.tsx:27–47`, at 400 px | the browser's own message ("Failed to fetch dynamically imported module: http://…") stands in `vz-qty`, which does not wrap, so the paragraph is 749 px wide in a 400 px window. The end of each line is cut, and the page does not scroll | the words in the table of rewrites, and the message last, in a paragraph of its own in the wrapping code style of R14. Tried: everything then stays inside the 368 px column |
| No result, `ExplorePage.tsx:666–672`, at 400 px | the query is set in `vz-qty` again: its line ends at 953 px, and "Check the metric name …" is cut with it | take the query and the times out of the sentence: they stand in the head just above |
| An address viz does not have | the app shows "Not Found" in 14 px at the left edge of an empty page. In production `/no-such-page` answers 404 with 1,977 bytes of JSON listing the API's entry points, also to a browser that asks for HTML | in the app: `notFoundComponent` on `rootRoute` (`router.tsx:10`) with a page title, one sentence and links to the four sections. In the gateway (`deploy/gateway/src/index.ts`): when `Accept` prefers `text/html`, the documentation's not-found page; JSON for the rest |

**Why.** These are the pages where a person has nothing else to go by. The first one is what everybody sees whose tab was open during a
deploy.

### R9. The approval page asks for a decision and gives a terminal command (Major; being replaced)

**Where.** `GET /oauth/authorize`, `control/src/oauth-http.ts:340–400`, as deployed. A page in the app is being built to replace it in browsers
(D107, `/home/user/wt/consent`). The plain text stays for terminals and agents, so its words still matter.

**Keep:** the rule comes first, then who asks, where the answer goes, and what was not checked ("The name the application gives itself. viz
has not checked it.").

**What stops a reader:**

1. **Measured here:** a phone lays plain text out 980 px wide and shrinks it to 400, so the 13 px text is drawn at 5.3 px (image under R5). Only
   HTML with a viewport cures it; the new page is that.
2. "To approve, a person with an admin key of the tenant (a key of kind "key", holding the scopes to grant) sends:". "A key of kind key" is a
   value from the contract. → "To approve, send this with an admin key that a person holds, not an agent's. The key must have every scope it
   grants:"
3. The request handle, 616 characters (851 when the application publishes a description of itself), is printed twice, the second time after
   the last sentence. → Print it once, in the command.
4. "revocable at any time" does not say how. → "An admin can end it at any time: POST /api/v1/control/oauth/grants/{grant}/revoke."
5. "The answer's "redirect" is a link for this browser." → "The answer holds a link named redirect. Open it in this browser within 10 minutes."

**In the page being built** (its words in that working tree at 02:05 UTC on 24 December; read, not rendered). It meets most of the above.
Still to change, the first three in `OAUTH_SCOPE_WORDS` (`contracts/oauth.ts`), the rest in `app/src/connect/ConnectPage.tsx`:

| now | instead |
|---|---|
| query and search your telemetry (metrics) | read your metrics |
| propose dashboard changes and new dashboards, for a person to apply | suggest new dashboards and changes, which a person then applies |
| change dashboards directly, only if the tenant lets agents apply | change dashboards without asking, if this tenant allows it |
| Only at {address}. Access is renewed every 60 minutes for at most 90 days, and can be revoked at any time. | It works at {address} for up to 90 days. An admin can end it sooner. |
| This is not a whole key: it holds a character no viz key has. Paste the key as it was shown when it was made. | This is not a whole key. Copy it again: it starts with viz_ and has letters, digits and two underscores. |
| viz is being updated / The part of viz that reads this request is still the version before this page. It takes a minute or two. | viz is being updated / Try again in a minute or two. |
| The answer was not for the address shown / viz answered with another address than the one this page showed, so it was not opened. | Stopped: the address changed / viz answered with a different address from the one shown here, so nothing was opened. Close this page and tell your viz administrator. |
| That press came as this page came up, so it was not counted. Nothing has been approved. Press Approve again. | Nothing was approved: you pressed as the page was opening. Press Approve again. |
| viz did not answer, so whether the approval was made is not known. Press Approve again: if it was, the new one takes its place. | viz did not answer, so the approval may or may not have gone through. Press Approve again; it is safe to repeat. |

### R10. Lines hold 93 letters where the system asks for 60 to 72 (Minor, on every page)

**Where.** The token `measure`, 68ch, on every paragraph of the app and the documentation.

**Measured here** at 1440 px, full lines only:

| measure | documentation (3 pages): median, longest | lines over 80 | Help: median, longest | page height |
|---|---|---|---|---|
| 68ch, now | 84 to 85, 93 | 65 to 74 % | 89, 96 | |
| **52ch** | 61 to 64, 73 | none | longest 72, in `body` | documentation +5 to 8 %, Help +22 % (its type grows too) |
| 50ch | 59 to 62, 69 | none | 66, 70, in `ui` | documentation +5 to 9 % |

Over all twelve documentation pages today: 261 full lines, median 86, longest 97, 78 % over 80.

**Why.** `ch` is the width of "0", which is 0.61 em in this face; an average letter is 0.46 em. So 68ch is 93 letters. The system's own rule is
60 to 72 characters, and [WCAG 1.4.8](https://www.w3.org/WAI/WCAG22/Understanding/visual-presentation.html) (AAA) stops at 80. On long lines
the eye loses the start of the next one.

**Change.** `measure`: `52ch`, with the usage "60 to 72 letters; ch counts zeros, which are wider". Two rules that borrow the token for other things
keep their size: `.vz-table td .vz-cut` (`components.css:161`) gets `34ch`, and `.vz-start` (726), which holds queries, keeps `68ch`. Help's prose
goes from `ui` (14/20) to `body` (15/24), which the system prescribes for prose: `.vz-text { font: var(--text-body) }` in Help's sections.

### R11. Every panel repeats the same words (Minor)

**Where.** A dashboard, `app/src/dashboards/PanelView.tsx`.

**Measured here** on "Services overview" (12 panels): of 973 words under the header, 226 (23 %) are the same few: "every 30 s · updated just now"
12 times, "Text form" 12, "Open in Explore" 10, "Last value of 18 Nov, 09:30 to 12:30" 4, "Within its thresholds" 4, the zoom buttons 12. In a panel
of one number, the number is the fourth text. When four panels time out, the same five sentences stand four times. On a dashboard an agent
wrote, "Not verified." stands seven times.

"Text form" also hides what it does: it is a `<summary>` without a marker (`components.css:405`), so it reads as a caption with nothing under it.

**Why.** What repeats is no longer read, and it pushes the figures apart: on a phone the page is 8,862 px long.

**Change.**

1. "Every 30 s · updated just now" stands once, beside Refresh. A panel shows its own only when its step differs, or when it is loading, failed or older.
2. A panel of one number: title, number, then one line, "Last value. Within its thresholds: above 2% (warning), above 5% (critical)."
3. `<summary>Text</summary>` with the documentation's chevron (`.vz-docs-fold > summary::before`, `components.css:418`), on one row with "Open in Explore".
   The same marker on "Text form of this monitor", "The chart as text" and "Text form of the keys", all named "Text".
4. Agent text: the rule at its left and "Agent:" stay in every place, as the design system asks; "Not verified" stands once, with the dashboard's
   description, where it covers the whole revision.
5. Failures with the same cause: the first panel explains, the others say "The query took too long" with "Try again".

### R12. One thing, several names (Minor)

**Counted** in 1,020 strings of the app: "the API" 66, "this tab" 49, "answer/answered" 30, "tenant" 23, "HTTP" 18, "this app" 12, "the ruler" 5, "digest" 5,
"control API" 4.

- viz is "the API", "this API", "this app", "the page", "the ruler", "the control API", "the data path" and "the services that check keys".
- The key you signed in with is "this tab's key", "the key this tab signed in with" and "this key".
- After a failure the button says Retry, Ask again, Ask the API again, Run the query again, Run this panel again or Load the page again.
- How old something is: "updated" on a chart, "read" on a list, "evaluated" on the monitors.
- The same column is "Lowest, Highest" in one table and "Min, Max" in the next.
- A person is "Lee" on a dashboard, "key:lee" on a monitor and "this tab's key" in Settings.

**Why.** A reader takes a second word for a second thing. Someone who reads "the ruler did not answer in time" wonders which part of their system the
ruler is.

**Change.** The glossary below, applied through the table of rewrites. Names: `who()` (`monitors/model.ts:63`) drops the prefix `key:`, and `byWords`
(`keys/model.ts:154`) writes the key's name, with "(you)" after the reader's own.

### R13. The keys page explains more than it shows (Minor)

**Where.** Settings, `app/src/keys/KeysSection.tsx`.

- The caption over the table is one line of 187 characters: "14 keys in viz-mock, oldest first. Last data use is what the data path reports, which it does hourly, …".
- The note in the menu of the last admin key is 43 words in a box 268 px wide.
- Rotating the last admin key shows four sentences in six lines of 13 px.
- "by this tab's key" stands in 13 of 14 rows, "Not reported" in 8.
- One page names scopes in two ways: `read, dashboards:read` above, "Read metrics, Read dashboards" below.
- Keys, the reason to come, is the last section: it starts 632 px down a window of 900 and, on a phone, 715 down one of 800.

**Change.** The words are in the table of rewrites. "Created": the date and time only, and "by …" when it was not the reader. Order of the sections: Your key,
Keys, Theme, API.

### R14. Queries are squeezed, and cut where there is room (Minor)

**Where.** Every query or address printed in the app outside the editor.

**Measured here.** A query uses `vz-qty`, a style made for "30 s" (`components.css:30`): it never wraps, its spaces lose 4 px of 7.8, and it stands on a line height
of 1. Under "Query result" it is cut at 540 px while 1,392 px are free: a p95 query of 95 characters needs 721 px. On a phone 368 px show. The rest is in a
tooltip, which a finger cannot open. A heatmap's row heads read "5ms" for the same reason. The JSON
view prints the values of a series on one line of 187,607 px.

**Change.**

1. A class `.vz-code` with the documentation's inline code (`components.css:463`) and `overflow-wrap: anywhere`, for queries, addresses and server messages.
   `vz-qty` is for a number with its unit and nothing else; say so in the Number README.
2. The query line under "Query result" (`app.css:26`): `max-width: none` and wrapping, at most three lines. Tried: the p95 query then takes one line at
   1440 px and three at 400.
3. JSON: one pair of time and value to a line.

### R15. The smallest text carries the figures (Minor)

**Measured here.** The axis is mono 11/16, the only text under 13 px, in 50 of the 121 states. Its digits are 8 px high, about 10 minutes of arc at the
distance CSS assumes ([CSS Values](https://www.w3.org/TR/css-values-4/), 1 px ≈ 1.28′). Ergonomics handbooks ask for 16′ at least and prefer 20′ to 22′
([Designing for Safe Use](https://www.taylorfrancis.com/books/e/9781315098128/chapters/10.1201/b22361-52), read in summary). At one device pixel per
CSS pixel, antialiasing leaves half of its strokes at 2.8:1 (light) or 3.3:1 (dark), although its colour is 5.3:1. IBM's
[smallest style](https://carbondesignsystem.com/elements/typography/type-sets/) is 12/16, and
[Apple's](https://developer.apple.com/design/human-interface-guidelines/typography) floor is 10 on macOS and 11 on iOS.

**Change.** `micro` 12/16. Tried on the running chart: "600" still fits the 44 px gutter, and at 1440 px one time label of 19 goes. The unit then overlaps the top
tick by 2 px, so raise it by as much: `T - t.sp(2) - 4` at `preview.html:361`.

**Also:** inputs on a touch screen are `body`, 15 px. The design system chose 15 "because smaller text makes mobile browsers zoom the page on focus", but
iOS Safari zooms below **16** ([CSS-Tricks](https://css-tricks.com/?p=339455), community knowledge; I had no iPhone to try it on). → A token `control-touch`,
16/20, for `.vz-input`, `.vz-select` and the editor under a coarse pointer.

### R16. Three settings of people with weak sight do not take (Minor)

| Setting | Measured here | Change |
|---|---|---|
| **Forced colours** (Windows high contrast). There is no `forced-colors` rule in the app or the system | the keys of series 1 to 4 vanish from the legend and 5 to 8 look alike, so a chart with more than four series cannot be read by its legend. The marks of firing, no data, pending and unknown vanish, and "Not firing" keeps its own. The chosen one of Chart, Table, Text and JSON is told only by its weight. The words stay | `@media (forced-colors: active) { .vz-swatch, .vz-mark, .vz-status::before { forced-color-adjust: none } }`. Tried in the served stylesheet: every key and mark is back, in both themes. In the same block, not tried: `.vz-segmented button[aria-pressed="true"] { background: Highlight; color: HighlightText }` |
| **Text spacing** ([WCAG 1.4.12](https://www.w3.org/WAI/WCAG22/Understanding/text-spacing.html), AA) | "0 to 15" and "< 1 to 20" in Other's row lose 6 to 11 px and read "0 to 1", "< 1 to 2" | measure the widest figure in an element with the cell's own style, not on a canvas (`preview.html:438–458`) |
| **A larger default font** in the browser | none of the text grows: every size is in px, and `html` is set to 14 px | write the type tokens in rem in `tools/build.mjs` (px ÷ 16) and leave the root at 100 %. Do this last and look at every page: spacing stays in px |

[MDN on forced colours](https://developer.mozilla.org/en-US/docs/Web/CSS/@media/forced-colors).

![Forced colours, now and with the rule](forced-colours.png)

### R17. Times: a zone here, none there (Minor)

- Explore, a dashboard and a monitor name the zone under the time fields. The lists of dashboards and monitors, the keys and the notifications show clock times
  without one. → "Times are in UTC−5." once, in the caption of each list; `UTC` in notifications (R6).
- "Created" mixes "3 Dec 21:00" with a bare "00:00" for today, in one column. → In a column of dates every cell has its date.
- "3 dec 13:00" (`keys/model.ts:228`, `KeysSection.tsx:920`): the whole phrase is put in lower case. → Lower only its first letter.
- The design system writes "17 Nov, 09:30", the app "17 Nov 09:30". → Without the comma, in both: it is also what a time field accepts.

### R18. Documentation: four things about its type (Minor)

The prose belongs to another review. Its type is good; besides the measure (R10):

1. **Code blocks are not in the system's face.** `.vz-docs-code pre code` falls back to the browser's `monospace`; here that was DejaVu Sans Mono, while code in a
   sentence is JetBrains Mono. → `.vz-docs-code pre code { font: inherit }` after `components.css:466`.
2. **The first command a newcomer runs** (`docs/pages/10-getting-started.md:30`) holds 278 characters of JSON on one line: 1,064 px of it are out of sight at 1440
   and 1,836 px at 400. → Break the JSON over lines, one level to a line.
3. **Table cells have no measure.** 61 lines run past 95 letters, the longest to 149 (keys page). → `.vz-docs-table { width: auto; max-width: 100% }` and
   `.vz-docs-table td { max-width: var(--measure) }`. Tried with 50ch: the longest line falls to 67; the keys page grows 15 %, the tool catalogue 14 %.
4. "Control plane codes" sets about 60 codes and their status 730 px apart. → The same rule closes the gap.

### R19. Small things (Nit)

| Where | Now | Change |
|---|---|---|
| A stat, `PanelView.tsx:376` | "932req/s", "293ms": 2 px apart on screen, and no space for a screen reader or a copy | a no-break space at the start of `.vz-stat-unit`, none before % |
| Folded table cells, `components.css:208` | read aloud as "Value0.4%", "AcknowledgedNobody yet" | `content: attr(data-label) " "` |
| Explore's Text view, `preview.html:276` | "checkout: last 0.5, lowest 0.4": the unit is one "s" in the first sentence. A dashboard's text says "last 1.4 cores" | the unit after each figure |
| Words set as figures | "no data", "none", "no value", "for 5 min" in mono with narrowed spaces | words in `ui`, figures in mono |
| A monitor's state line | the time in 20 px is weight 400 in a line of 600, though it is what one looks for | `font-weight: inherit` for `.vz-qty` in `.vz-page-state` |
| A dashboard's legend | opens in the order of the colours: 0.1, 0.1, 0.8, 0.5 | largest first, as in Explore |
| The chart's svg | a screen reader that reads line by line meets "0 200 400 600 /s 09:30 12:30 …" before the figures | `aria-hidden` on the axis texts; the chart's name and the table carry them |
| "Last, /s" | read aloud as "last, slash s" | `aria-label="Last, per second"` from the unit's long name |
| The query field's check | "expected type matrix, got vector", where the API says "expected type range vector, got instant vector" | the API's words |

## If we did only five things

1. **Write figures with three significant digits, in the unit that suits most of the series, and keep each name beside its value** (R1, R3), and fix the one line
   that breaks an axis (R2). One script. It changes every chart, table and dashboard at once.
2. **Rewrite Explore's errors by kind**: what happened, what to do, the button, then the server's words (R4). One table, two files.
3. **Say in the notification what crossed what, since when, and link to the monitor** (R6), and put the message and the runbook at the top of the monitor's page (R5.3).
4. **Bring the answer onto the phone's first screen**: fold the four fields into one line and scroll to the result (R5.1, R5.2); let long text wrap where it is cut
   today (R8).
5. **Say "viz" and "your key"**, and make the 120 rewrites below, the three false sentences first (R7, R12).

## Can it be scanned?

| View | First three seconds | Find one value | Compare two | What changed | How old it is |
|---|---|---|---|---|---|
| Explore, chart | the lines and the names at their ends: good | the legend sorts by any head; the value stands a screen away (R3) | choosing rows of the legend leaves only their lines: good. Small series look equal (R1) | not shown | beside the heading: good |
| Explore, table of 36 | the largest, first: good | a column for each label, 32 px rows, sortable: good. 15 rows say "< 1" (R1) | as above | not shown | good |
| Dashboard | the title, then four numbers of 44 px: good at 1440, out of sight on a phone (R5) | each panel says what question it answers: good | one colour is one series on every panel, and the page says when it is not: good | a number does not say whether it rose or fell, though its text form computes it ("falling by 21% over the range", `textForm.ts:143`). → "Last value, down 21% over the range" | twelve times (R11) |
| Monitors | red squares and "Firing since", first in the list: good | the value beside its threshold: good | | "since 00:47": good | "Evaluated 43 s ago": good |
| One monitor | the state, since when, for how long: good | names and values in a list: good | the line against its threshold, the time it fires shaded: good | the history, one event to a line, newest first: good | good |
| Keys | your own key, the theme, the address; the list is under them (R13) | the name in bold, the state beside it: good | | last use, up to an hour old, and it says so | |
| Help | the title and five headings, then paragraphs of up to 110 words | nothing to scan by: no list, no bold term | | | |

## The text styles in use

Every style found, with the lowest contrast any enabled text of it has (light / dark), over 121 states. "Digit" and "x" are heights in minutes of arc at the
distance CSS assumes.

| Style | Carries | Digit, x | Lowest contrast |
|---|---|---|---|
| mono 11/16 | axis values, times, units, marker labels, key hints | 10′, 8′ | 5.33 / 5.79 |
| mono 13/20, 13/18 | figures and identifiers in tables | 12′, 9′ | 5.33 / 5.27 |
| mono 13 on its own height (`vz-qty`) | numbers in sentences, and queries (R14) | 12′, 9′ | 5.33 / 5.27 |
| mono 13/22, 15/22 on touch | the editor, queries, JSON, the secret | 12′, 9′ | 4.89 / 6.12 |
| mono 13, completions | names and their kind | 12′, 9′ | **4.55 / 4.68**, the lowest of all |
| sans 13/18 | captions, notes, legend names, help: the most used after 14/20 | 12′, 9′ | 4.55 / 4.68 |
| sans 13/16, 500 | labels and heads of columns | 12′, 9′ | 8.52 / 8.59 |
| sans 14/20, 400 and 600 | the interface, dialogs, Help | 13′, 10′ | 9.29 / 8.59; white on red 4.76 |
| mono 15/20, sans 15/20 | inputs on touch (R15) | 14′, 10′ | 18.9 / 16.7 |
| sans 20/26, 600 | headings, a monitor's state | 18′, 14′ | 18.9 / 15.2 |
| mono 18.6 on its own height | the time in a monitor's state line (R19) | 17′, 13′ | 18.9 / 16.7 |
| sans 28/34, 400 | page titles | 25′, 19′ | 18.9 / 16.7 |
| sans 44/48, 400 | the number of a stat; its unit is sans 20/26, 400 | 40′ | 18.9 / 16.7; the unit 9.29 / 9.44 |

Letter spacing is −0.01 to −0.02 em on the three largest and 0 elsewhere: right for this face. Figures in the sans are proportional (ten 1s take 48 px, ten 8s
85 px), which is why columns must stay in the mono. Only disabled text is under 4.5:1 ("Zoom out", 2.31 / 2.96), which WCAG allows.

## Reading grade

Flesch-Kincaid grade over the sentences on screen, each counted once. The numbers are low everywhere, so grade is not the problem: "The ruler did not answer in
time; nothing was changed" is grade 4, and says nothing to a person who has not read the architecture.

| Surface | Grade | Words in a sentence, mean | Longest | Over 25 words |
|---|---|---|---|---|
| Sign-in | 3 | 11 | 20 | 0 of 16 |
| Approval page | 5 | 10 | 22 | 0 of 16 |
| Dashboards | 5 | 11 | 25 | 0 of 89 |
| Explore | 6 | 11 | 33 | 1 of 46 |
| Settings and keys | 6 | 13 | 36 | 4 of 59 |
| Monitors | 7 | 11 | 25 | 0 of 53 |
| Help | 7 | 17 | 49 | 5 of 36 |
| Documentation | 9 | 17 | 76 | 61 of 393 |
| The SLO sentence of the ruler | 16 | 51 | 51 | 1 of 1 |

## Glossary: one word for one thing

| Say | For | Do not say |
|---|---|---|
| **viz** | whatever answers, refuses or keeps something | the API, this API, this app, the page, the ruler, the control API, the data path, the services that check keys (66 strings say "the API"; the reader has one product, not five parts). Keep "API" for the address programs use, in Settings and in the documentation |
| **your key** | the key you signed in with | this tab's key, the key this tab signed in with, this key (49 strings say "this tab") |
| **key**, **key ID**, **secret** | the whole thing you paste; the public part, `viz_ab12…`; the part that changes when you rotate | key for all three |
| **scope** | what a key may do, always by the same words: Read metrics, Read dashboards, …; the name `read` in a tooltip and in the documentation | Can, What it may do, permission |
| **tenant** | whose data it is | |
| **time range**, **step** | from and to; the time between two points | window, resolution, period |
| **series**, **panel**, **dashboard** | as in the documentation | |
| **purpose** | what a dashboard is for | intent |
| **Text** | the result or the page in sentences | text form, digest, the chart as text |
| **monitor**, **alert** | the rule; one thing it found | the ruler's rule, instance |
| **threshold** | the value it compares with; "in the query" when the query holds it | condition |
| **pending**, **firing**, **resolved** | an alert's three states | cleared, active |
| **receiver**, **notification** | where a monitor writes to; what it sends | integration, repeat, message (except for its text) |
| **acknowledge**, **remove the acknowledgement** | "I have it": repeats stop | unacknowledge, take back |
| **silence**, **undo** | no notifications until a time; within the minute after | mute, end early |
| **updated** | when what is on screen was read | read, evaluated |
| **checked** | when viz last compared a monitor | evaluated |
| **Run query** | send what is in the editor | Run the query again, Query the chart's range |
| **Refresh** | newer data, when nothing was wrong | Read this monitor again |
| **Try again** | after a failure, whatever failed | Retry, Ask again, Ask the API again, Run the query again, Run this panel again, Load the page again |
| **Min**, **Max**, **Last**, **Mean** | heads of columns, everywhere | Lowest, Highest in one table and Min, Max in the next |
| **revision** | a numbered state of a dashboard | version |
| **agent**, **not verified** | a program that acts for a person; what it wrote and nobody checked | |
| **your viz administrator** | whom to tell | whoever runs viz for you, its operator, report it |

## String rewrites worth making

Lines are those of `c98a86f1`. `{…}` is a value the page fills in. Where a string stands in several files, each place is named once.

### Everywhere

| Where | Now | Instead |
|---|---|---|
| AppShell:148 | The API at {host} does not answer. What is on screen stays; the page asks again every 10 s. | viz is not answering. What you see stays on screen; this page tries again every 10 s. |
| AppShell:53, SettingsPage:92 | Asking the API who this tab's key is. | Checking your key. |
| DashboardsListPage:172 | Asking the API for the dashboards. | Loading dashboards. |
| DashboardsPage:257 | Asking the API for the dashboard. | Loading the dashboard. |
| MonitorsListPage:108 | Asking the API for the monitors. | Loading monitors. |
| MonitorPage:443 | Asking the API for the monitor. | Loading the monitor. |
| MonitorPage:613, monitors/model:151 | Asking the API for the history. | Loading the history. |
| KeysSection:321 | Asking the API for this tenant's keys. | Loading keys. |
| DashboardsListPage:190, DashboardsPage:184, MonitorsListPage:126, MonitorPage:253 | Ask again; if it keeps failing, note the time and report it. | Try again. If it keeps failing, tell your viz administrator the time. |
| DashboardsListPage:198, DashboardsPage:189, MonitorsListPage:134, MonitorPage:258, KeysSection:292 | Ask again | Try again |
| DashboardsListPage:190, MonitorsListPage:126, PanelView:603, KeysSection:354 | The API no longer accepts the key this tab signed in with. Sign in again. | Your key no longer works. Sign in with another key. |
| ErrorBoundary:32 | This page stopped working | This page hit an error |
| ErrorBoundary:35–37 | Something in the page failed while it was being drawn: {message}. Nothing was changed or sent by this. Loading the page again asks the API afresh; if it stops again, the address in the address bar is what to report. | Reload the page. If it happens again, report this page's address and the message below. *(then the message in a paragraph of its own)* |
| ErrorBoundary, a file of the app that failed to load | *(the same)* | viz was updated, or the connection dropped. Reload the page. |
| ErrorBoundary:41 | Load the page again | Reload the page |
| *(new)* unknown address | Not Found | No page at this address. It may have moved, or the link may be cut short. *(links: Explore, Dashboards, Monitors, Help)* |

### Signing in

| Where | Now | Instead |
|---|---|---|
| SignIn:7 | No API key in this tab | Sign in |
| SignIn:8 | viz shows a tenant's metrics to whoever holds one of its API keys. Paste a key that has the read scope. | Paste an API key that has the `read` scope. An admin of your tenant can make one in Settings. |
| SignIn:11 | The API no longer accepts this tab's key | Your key no longer works |
| SignIn:12 | It may have been disabled, rotated or expired, and it has been removed from this tab. Paste a key that is valid now. | It was disabled, rotated or deleted, or it has expired. Paste another key. |
| SignIn:15 | Signed out | You are signed out |
| SignIn:16 | The key is gone from this tab. Paste a key to sign in again. | This tab has forgotten your key. Paste a key to sign in again. |
| SignIn:19–20 | The API did not answer / Whether this page needs an API key could not be asked. Paste a key and sign in, which asks again. (HTTP 502) | viz did not answer / Check your connection and try again. *(then "HTTP 502" on the muted last line)* |
| SignIn:98 | Kept in this tab until you sign out or close it, and sent only to {host}, in a request header. It is never put in an address, so links you share do not carry it. | The key stays in this tab until you close it or sign out. Links you share never contain it. |
| SignIn:114 | Ask the API again | Try again |
| session:85 | This key is valid for {tenant} but cannot read metrics: it has the {scopes} scopes, and Explore needs read. Use a key with the read scope. | This key works for {tenant}, but it cannot read metrics. Use a key that has the `read` scope. |
| session:90 | The API did not accept this key (HTTP 401). It may be mistyped, cut short, disabled or expired. Paste the whole key: viz_, the key's id, and its secret. | This key was not accepted. Check that you pasted all of it: it starts with viz_ and has two parts after that, joined by an underscore. It may also be disabled or expired. |
| session:92 | This API has no sign-in (HTTP 404 from /api/v1/control/whoami), so the key could not be checked. | This server has no sign-in, so the key could not be checked. Check the address. |
| session:93 | The key could not be checked: {message}. Nothing was stored. | viz did not answer, so the key was not checked. Try again. |

### Explore

| Where | Now | Instead |
|---|---|---|
| ExplorePage:758 and errors.ts:109–158 | The query could not run, and its advice | the table in R4 |
| errors.ts:81–86 | The API is busy (HTTP 503). Asking again in 29 s. / Asked again; waiting for the answer. | viz is busy. Trying again in 29 s. / viz is busy. Trying again. |
| ExplorePage:510, 511 | Stopped after 60 s without an answer. The previous result is shown. | No answer after 60 s, so the query was stopped. This is the previous result. |
| ExplorePage:513, 794, PanelView:628 | Retry / Run the query again / Run this panel again | Try again |
| ExplorePage:670 | Nothing matched {query} between {from} and {to}. Check the metric name and the label matchers, or widen the time range. | Check the metric name and the labels, or choose a longer time range. *(the query and the range stand in the head above)* |
| ExplorePage:715 | The API sent 2 warnings with this result, so it may be incomplete: {warnings} | This result may be incomplete: {warnings} |
| ExplorePage:807–816 | No query yet / The answer to a PromQL query appears here as a chart, with a table, a text form and the API's JSON beside it. / Type a query in the field above. Metric names, label names and label values complete from the data in the time range. / Press Run query, or Ctrl Enter. | Type a query and press Run query / Names and labels complete as you type. |
| ExplorePage:823 | Or open one of these on the mock's data: | Or open an example: |
| TimeRangeField:46–48 | From was not read. Use a time such as "18 Nov 09:16", … | From is not a time viz knows. Use "18 Nov 09:16", "09:16" for today, "now" or "now - 6 h". |
| TimeRangeField:92 | Read as 18 Nov 2026, 09:30 to 12:30 (3 h). | 18 Nov 2026, 09:30 to 12:30 (3 h) |
| TimeRangeField:152 | Query the chart's range | Load this range in finer steps |
| TimeRangeField:218 | Empty: automatic, now 15 s. | Automatic: 15 s |
| TextView:14 | What the chart shows, in sentences: for reading aloud, for copying, for an agent. | The chart in sentences. |
| JsonView:30 | What /api/v1/query_range answered: 94.4 KiB in 85 ms. | The answer as JSON: 94.4 KiB in 85 ms. |
| units.ts:12, 14 | bytes (IEC), percent (0–1), percent (0–100) | bytes (KiB, MiB), percent, from 0 to 1, percent, from 0 to 100 |

### Dashboards

| Where | Now | Instead |
|---|---|---|
| DashboardsListPage:264, 162, 221 | Intent; "Searches names, ids, intents, owners and tags." | Purpose; "Search by name, purpose, owner or tag." |
| DashboardsListPage:124 | 7 dashboards. Read 12 s ago. | 7 dashboards. Updated 12 s ago. |
| DashboardsListPage:184 | The dashboards could not be listed | The dashboards did not load |
| DashboardsListPage:210–211 | A dashboard is a set of panels over this tenant's metrics, with the question it answers written on it. Once one exists it is listed here with its owner and its last change. This app reads dashboards and cannot make one yet. Create one through the control API (POST /api/v1/control/dashboards, with a key that has the dashboards:apply scope), or have an agent propose one. | You cannot make a dashboard on this page yet. Connect an agent and ask it for one, or send one to the API. *(links to the two pages of the documentation)* |
| DashboardsPage:171, 175 | There is no such dashboard / No dashboard of this tenant has the id {id}. It may have been deleted, or the link may be another tenant's. | This dashboard does not exist / It may have been deleted, or the link belongs to another tenant. |
| DashboardsPage:238–242 | This dashboard is not a valid viz.dashboard/v1 / The API returned a spec the dashboard model refuses, so nothing of it is drawn. The first problems: | This dashboard cannot be shown / Its definition has errors. The first ones: |
| DashboardsPage:269–284 | Revision 4, changed 24 Nov, 16:12 by key:lee. 6 panels, all answered. | Changed 24 Nov, 16:12 by lee. Revision 4. *(panels are counted only when some failed or still load)* |
| DashboardsPage:385 | Its request was stopped before it was answered. / It has no answer for this range: its query could not run. | Stopped before it finished. / Its query failed. |
| DashboardsPage:423–425 | The model's compact digest of the same dashboard, written for an agent to read, is not shown here; this copies it. / Copy the digest for an agent | *(no sentence)* / Copy for an agent |
| DashboardsPage:510 | This variable's values come from a query this app cannot run yet; only the value in use is offered. | viz cannot list the other values yet. |
| PanelView:339 | 2 colours here name other series elsewhere on this dashboard. | 2 colours in this chart mean other series in other panels. |
| PanelView:399 | 28 more series are in the text form. | 28 more series: see Text. |
| PanelView:511–512 | This panel is a heatmap, a kind this app does not draw yet. Its 12 buckets over 18 Nov, 09:30 to 12:30, as a table: | viz shows this heatmap as a table for now. |
| PanelView:516 | 12 buckets, shortest first. Each counts what took at most its duration, so each includes the rows above it. | Requests that took at most this long. Each row includes the rows above it. |
| PanelView:523 | At most / Last / Lowest / Highest | At most / Last / Min / Max |
| PanelView:614, 616 | viz does not run this part of PromQL yet. The dashboard's query needs changing, which this app cannot do yet. / Open it in Explore to see what the API refuses. | This panel's query does not work in viz. Open it in Explore to see why. |

### Monitors

| Where | Now | Instead |
|---|---|---|
| MonitorsListPage:76 | Evaluated 12 s ago. | Checked 12 s ago. |
| MonitorsListPage:168 | Attention first. | 7 monitors, those that need attention first. |
| MonitorsListPage:246 | no data / none / no value *(three causes, alike at a glance)* | no data / – / – *(the state column names the cause)* |
| monitors/model:101 | Cannot be evaluated | Cannot be checked |
| MonitorsListPage:146–148 | A monitor watches one query against a threshold and tells its receiver when the query stays past it. Once one exists it is listed here … This app cannot make a monitor yet. Create one through the monitors API (POST /api/v1/monitors, with a key that has the monitors:write scope), or import a Prometheus rule file. | A monitor checks one query and tells someone when it passes a threshold. You cannot make one on this page yet: send one to the API, or import a Prometheus rule file. *(links)* |
| MonitorsListPage:249, MonitorPage:560 | the query is the condition / none: the query is the condition | in the query |
| MonitorsListPage:271 | The API said: {message}. The key this tab signed in with has {scopes}. | Your key has {scopes}. |
| monitors/model:113 | nobody: the monitor names no receiver | Nobody: no receiver is set |
| MonitorPage:240, 244 | There is no such monitor / No monitor of this tenant has the id {id}. … | This monitor does not exist / It may have been deleted, or the link belongs to another tenant. |
| MonitorPage:317 | no repeats while someone has it | no repeats while it is acknowledged |
| MonitorPage:325 | Read just now. | Updated just now. |
| MonitorPage:349 | Unacknowledge | Remove acknowledgement |
| MonitorPage:383–387 | Undo had closed at 13:12, so the silence stays until 14:07. Ending a silence early is not in this app yet. (The API answered undo_expired, HTTP 410.) | Too late to undo: the silence ends at 14:07. |
| MonitorPage:391 | Could not acknowledge the monitor. The API said: the ruler did not answer in time; nothing was changed (unavailable with HTTP 503). It is still not acknowledged. | Not acknowledged: viz did not answer in time. Notifications go on. *(then "unavailable, HTTP 503", muted)* |
| MonitorPage:407–413 | This key cannot acknowledge or silence: it lacks the monitors:ack scope (it has read, monitors:read). Sign in with an on-call key to act. | To acknowledge or silence, sign in with a key that has the `monitors:ack` scope. |
| MonitorPage:420 | Undo is open until 13:12 (43 s left). | You can undo this for 43 s. |
| MonitorPage:425 | The undo window closed at 13:12. The silence ends at 14:07; ending it early is not in this app yet. | The silence ends at 14:07 and can no longer be undone here. |
| MonitorPage:430 | Nothing to acknowledge or silence: no alert of this monitor is firing. | You can acknowledge or silence this monitor when it fires. |
| MonitorPage:460 | None: the query is within its threshold. | No alerts. |
| MonitorPage:528, 529 | Message, as the ruler rendered it at 13:07 | Message at 13:07 |
| MonitorPage:531 | Message, filled in here with the value at 13:07 | Message, estimated from the value at 13:07 |
| MonitorPage:563 | For / at once | Fires after / at once |
| MonitorPage:565 | If no data: it fires after 5 min / it keeps its last state / it resolves | If no data: fires after 5 min / keeps its last state / resolves |
| monitors/model:159 | Not known: the ruler has no message for this alert now, and the template has parts this app cannot fill. | Not known. The template is below. |
| monitors/model:153 | Asking the ruler for the message. | Loading the message. |
| monitors/model:307 | Went above 2% (8.4%). Pending for 5 min. | Above 2% (8.4%). Fires if it lasts 5 min. |
| monitors/model:319 | Told slack that it resolved. / Reminded slack. | Told slack it resolved. / Notified slack again. |
| monitors/model:325 | Acknowledgement taken back by {who}. Repeats resume. | {who} removed the acknowledgement. Repeat notifications resume. |
| monitors/model:331 | Silence undone by {who}, as if it was never made. | {who} undid the silence. |
| MonitorPage:713 | Notifications stop until {time}. The monitor keeps evaluating and stays listed, and its history says who silenced it. | No notifications until {time}. The monitor keeps checking, and its history shows who silenced it. |
| MonitorPage:769 | Above {time} *(for every comparison)* | Pending {time} |
| MonitorPage:787 | The query, with its threshold | Query and threshold |
| MonitorPage:829 | The query could not be drawn | The query has an error |
| MonitorPage:832 | The answer … The ruler runs the same query, which is why the monitor cannot be evaluated. | This query fails, so the monitor cannot be checked. |
| MonitorPage:839 | Nothing matched it in this range. This monitor counts no data as firing. | This monitor fires when there is no data. |
| MonitorPage:846 | The monitor is written as one expression, so no threshold line is drawn: what the chart shows is the series that meet the condition. | The threshold is part of the query, so the chart shows only the series that pass it. |

### Settings and keys

| Where | Now | Instead |
|---|---|---|
| SettingsPage:58 | This tab's key | Your key |
| SettingsPage:76–77 | Kind: a key | *(row left out; "An agent's key" is said after the name when it is one)* |
| SettingsPage:78 | Scopes: admin, read, dashboards:read, … | the words of the table: Read metrics, dashboards and monitors. … |
| SettingsPage:90 | This API has no sign-in: it answered HTTP 404 to the question of whose key this is. Requests are sent without a key. | This server has no sign-in. Requests are sent without a key. |
| SettingsPage:95 | This tab holds a key (viz_…), but the API did not answer when asked whose it is. Queries are sent with it and say if it is refused. | viz did not answer, so this page cannot say whose key you use (viz_…). |
| KeysSection:40 | This tab is signed in with {name} ({id}), which can read metrics, …. Listing, making, rotating and deleting keys needs a key with the admin scope (manage this tenant). | To manage keys, sign in with a key that has the `admin` scope. |
| KeysSection:309 | A key's secret is shown once, when the key is made or rotated; viz keeps only a hash of it. | viz shows a new key once and cannot show it again. |
| KeysSection:389–399, model:221 | 14 keys in acme, oldest first. Last data use is what the data path reports, which it does hourly, so it can be up to an hour behind; use of this page and the rest of the control API is not reported. | 14 keys, oldest first. Last used is updated every hour and does not count this page. |
| KeysSection:408, 411, 417 | Can / Key / Last data use | Scopes / Key ID / Last used |
| KeysSection:462 | Not reported | Unknown |
| KeysSection:509 | This tab is signed in with an admin key. For daily use, make a key that reads without admin, sign in with it, and keep this one for managing keys. | You are signed in with an admin key. For everyday use, make a key that can only read. |
| model:22 | Keys, settings and the audit log, and every dashboard action. It does not read metrics by itself. | Keys, settings, the audit log and dashboards. Tick Read metrics as well to use Explore. |
| model:79, 83 | Disable and Delete are not offered: this is the last admin key with no expiry, and the tenant must keep one: admin keys that expire would leave nobody able to manage it once they expired. Make another admin key with no expiry first. | This is the only admin key that does not expire, so it cannot be disabled or deleted. Make another one first. |
| model:105 | Every admin key of this tenant expires. Once the last of its 2 admin keys, "{name}", expires ({date}), nobody will be able to manage it. Make an admin key with no expiry now; the tenant then keeps one. | All admin keys of this tenant expire, the last on {date}. After that nobody can manage it. Make an admin key with no expiry. |
| model:115–119 | "{name}" was made, but it cannot be used: viz could not pass it on to the services that check keys. Delete it and make another. If this happens again, tell whoever runs viz for you (its operator, or your administrator), with the time; viz records it in its audit log as "kv.refused". | "{name}" was made but does not work. Delete it and make another. If it happens again, tell your viz administrator the time and "kv.refused". |
| KeysSection:1414 | Anything using it is refused from now (a sender may get through for up to a minute while caches expire). This cannot be undone; disabling a key can be. | Anything that uses this key stops working within a minute. This cannot be undone. To pause the key instead, disable it. |
| KeysSection:265, 1332 | (a sender may get through for up to a minute while caches expire) | (this can take a minute) |
| KeysSection:1318 | A new secret replaces this key's secret; its name, scopes and expiry stay. Whatever holds the old secret must be given the new one. | The key gets a new secret. Its name, scopes and expiry stay the same. Give the new key to everything that uses the old one. |
| KeysSection:1334, not capped | Both secrets work until {time}; then only the new one (the old one may get through for up to a minute more while caches expire). | Both work until {time}, then only the new one. |
| KeysSection:1334, capped | Both secrets work until {time}, when the key expires; then only the new one (…). | Both work until {time}, when the key expires. Then neither works. |
| KeysSection:1339–1340 | This tab is signed in with this key and keeps working until you press Done on the next window, then uses the new secret. "End it now" is not offered: this is the last admin key, and if the new secret were lost before it is put to use, nobody could manage this tenant. | You are signed in with this key; this tab switches to the new secret when you press Done. The old one cannot end now: this is the last admin key, and if the new secret were lost, nobody could manage the tenant. |
| KeysSection:1227 | This is the only time the key is shown. viz keeps a hash of it and cannot show it again. | Copy the key now. viz cannot show it again. |
| KeysSection:1235 | Leaving now would lose this secret. Save it, tick "I have saved the key" and press Done first, or delete the key. | If you leave now, this key is lost. Save it first, or delete it. |
| model:228, KeysSection:920 | `.toLowerCase()` on a phrase that holds a date: "3 dec 13:00" | lower only the first letter: "3 Dec 13:00" |

### Help, whole

`HelpPage.tsx:35–156`: 509 words in eight paragraphs, one of 110 words. As a list of about 250, one task to a line:

> **Explore**
> - Type a PromQL query and press Run query, or Ctrl Enter.
> - Share what you see: copy the address. It holds the query, the range, the step and the unit, never your key.
> - Write a time as "18 Nov 09:16", "09:16" for today, "now" or "now - 6 h". It is read in this device's time zone.
> - Look closer: drag across the chart, or press Zoom in. "Load this range in finer steps" asks for more detail.
> - The eight largest series have a colour. The rest are the grey band Other; open it in the legend.
> - A gap in a line means that no samples arrived.
>
> **Dashboards**
> - Share what you see: the address holds the range and the values you chose.
> - Open in Explore shows a panel's query. Text says the panel in sentences.
> - Heatmaps are shown as tables for now. Dashboards cannot be edited here yet.
> - You need a key with the `dashboards:read` scope.
>
> **Monitors**
> - The ones that need attention come first.
> - Acknowledge says that you have it. Repeat notifications stop until the alert resolves.
> - Silence stops notifications for 15 min, 1 h or 4 h. You can undo it for 60 s.
> - You need `monitors:read` to look, and `monitors:ack` to acknowledge or silence. Monitors cannot be made here yet.
>
> **Commands**
> - Press Ctrl K for every command of the page you are on, by name.
>
> **Your key**
> - Paste a key that has the `read` scope. An admin makes keys in Settings.
> - The key stays in this tab. Settings shows whose it is and signs you out.

## Earlier rulings these findings touch

Read after the findings were written. They changed one proposal: R1 first wrote "41.2k" above "3.20", which M7 rules out.

| Finding | Earlier | Now |
|---|---|---|
| R1 | "15 of 36 rows as '< 1'" was m5 of `app-v9/review.md`, left as "a decision for the system's Number rules". `app-restyle/review.md`, M7, ruled out two scales in one column ("357m" beside "1.42"). `system-v6/response.md` set one decimal more than the step's leading digit | This is that decision. The scale stays one per column (so "41,231", not "41.2k", over "3.20"); only the decimals follow each value, with their points in line |
| R5 | `app-v9/response.md:229`: before v9 the result's forms stood on a phone's first screen, now they are below it; and a change of form (Chart, Table, Text) must not move the page | The first is what R5 repairs. The second holds: only a query a person runs brings its result into view |
| R10 | `public-docs/README.md`, "Follow-up for the system", proposed about `56ch` for 60 to 72 characters | `52ch`. As rendered, 54ch already gives lines of 75 |
| R11, the missing marker | d4 of `app-v9/rereview.md`; twice "not fixed, the system's" | The chevron the documentation has since given its own folds |
| R11, "Not verified" once | D-B1 of `app-v9/rereview.md`, a blocker: agent text must be marked where it is read | The rule and "Agent:" stay at every sentence. Whether the two words must stay as well is for the owner of the design system; if so, leave them, the gain is small |
| R13, Keys last | `app-keys/PR.md` puts it last and gives no reason | Second, after the reader's own key |
| R19, "5ms" | n-d2 of `app-v9/rereview-r4.md`, left | Comes with R14 |
| Still so, not counted above | n-o6 of `app-v9/rereview-r4.md`: at 200 % zoom the chart's marker "Firing since 00:47" is cut to "Firing" beside "Above 00:42" | Give the marker nearest the right edge the room of the other, or drop "since" before the time |

## What was not tested

- No real phone, no real Slack, no real screen reader, no Windows. Phone results come from Chromium at 400 px with touch; forced colours and colour vision from
  Chromium's emulation; what a screen reader is given, from the browser's accessibility tree; the notification, from the ruler's own function.
- No reader was asked. Rankings are a judgement from measurements and published guidance; five people doing three tasks would test it better.
- The data was the mock's: four services, at most 200 series, short names. Real label sets are longer.
- The approval page in the app was read in an uncommitted working tree, not seen.
- Languages other than English, right-to-left text, and print.

