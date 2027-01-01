# The documentation in the order of what a reader wants to do: independent design review

Looked at: the twelve new or changed pages at 739fc37e, running and in `design-system/reviews/docs-by-task/`, beside main's. Judged against the design system of the same tree. The reviewer did not
write the change and was not told its reasons.

## Verdict: reject

(The first look, at 739fc37e. What became of each finding stands below it. The second look is in `review-2.md`.)

No blocker, three majors, eight minors, five nits. The rubric rejects at three majors. All three are words in one place each, and the exact words are below. The structure, the order of the pages and their look
are right and need no rework: the second look can be confined to DT-1, DT-2 and DT-3.

## Majors

**DT-1. The example for keeping logs 14 days can delete metrics and traces for good.** Settings and audit, "Change a setting". Rubric: Words. Picture: `settings-light-1440`; `pics/retention-example.png`.
The command sends `metric_samples_days: 30` and `trace_days: 30` and has `"confirmShorter": true` in it already. Somebody who keeps metrics for 90 days, copies it for their logs and takes `dryRun` out, as the page
says, loses 60 days of metrics. viz's second question, which exists for just this, is answered in advance. The warning now comes only after the table below; on main it stood directly above the command.
(`control/src/ops-settings.ts`: a shorter value without `confirmShorter` is refused with the list of what gets shorter.)
Instead: take `"confirmShorter": true` out of the command, and write above it: "This keeps logs for 14 days. Put your own numbers for metrics and traces: they are replaced too. It only tries the change." Below it:
"viz refuses it, and lists what would be deleted, because that cannot be brought back. If the list is what you want, add `"confirmShorter": true`, and take `dryRun` out."
**Repaired.** The command has no `confirmShorter` and only tries the change. Above it stands that the numbers for metrics and traces are replaced too; below it, that viz refuses, lists what would be deleted, and what to add if the list is what one wants. A test holds the printed command to that (D129 is its mutant), and DOC-24d runs it on a deployment: refused as printed, with `log_days` in the list; with the confirmation the dry run changes nothing.

**DT-2. Somebody whose logs or traces are missing finds no answer.** Troubleshooting. Rubric: Purpose. Address: `/docs/troubleshooting#metric-missing` and `#empty`; `pics/answer-empty.png`.
The only entry for data that is not there, without an error, is for metrics. "The answer is empty" begins with the five minutes of a metric and advises "a range of time, as Explore does"; Explore shows no logs, which this page does
not say. Nor does it say that a query for logs or traces without a `start` covers the last hour only, so that logs sent an hour ago are just outside it.
Instead, an entry of its own after `#metric-missing`, "No error, and logs or traces are not there":
"- **The app does not show them yet.** Read them in Grafana or [over HTTP](/docs/query).
- **The time.** A query without `start` looks at the last hour only.
- **The name.** A service is `service_name` in logs and `resource.service.name` in traces. Logs without a name are under `{service_name="unknown_service"}`.
- **They were refused.** An OpenTelemetry request is answered with 200 even then: look in the sender's log. What is over 24 h old is refused."
**Repaired.** An entry of its own, "No error, and logs or traces are not there" (`#logs-missing`), with the four reasons. "The answer is empty" now tells apart the one moment of a metric and logs or traces without `start`.

**DT-3. For Python, the query for errors finds nothing, which looks like no errors.** From an application, "What to ask first". Rubric: Words (a result that hides that something is missing). Picture: `pics/python-errors.png`.
The page says that Python sends an older metric, and offers to put `http_server_duration_milliseconds_bucket` and `http_target` into the query. That repairs the first query only. In the older metric the status is the label
`http_status_code`, not `http_response_status_code` (read in the released package `opentelemetry-instrumentation` 0.67b2). So the second query stays empty while requests fail. The SLO example on Monitors has the same label.
Instead, offer one way: "**Python** still sends an older metric with other names. Set this beside the four variables, and both queries work: `OTEL_SEMCONV_STABILITY_OPT_IN=http`." Put it into the Python block of "If it has no SDK yet", where it is needed first, and drop the
alternative. Say the same in a sentence at the SLO.
**Repaired.** One way for Python: `OTEL_SEMCONV_STABILITY_OPT_IN=http`, as the third line of its block in "If it has no SDK yet" and again at the queries, with what happens without it. The SLO on Monitors says the same and leads there. Tried on a stage on 1 January 2027 with a small Flask program of which one route fails: both queries answer, each with the route.

## Minors

**DT-4. The page for an application does not say where the key comes from.** From an application, first paragraph. Rubric: Words. Picture: `from-an-application-light-1440`.
It needs "a key that has the scope `write`", without a link, and uses `$VIZ_KEY` without having set it. "See what arrived" then needs `read` from the same variable. Instead: "with [a key](/docs/keys-and-scopes#create) that has the scopes `write` and `read`, in
the variable `VIZ_KEY`", and a sentence that the application itself needs `write` only.
**Repaired.** The first paragraph leads to "Make a key", names both scopes and the variable, and says that the application itself needs only `write`.

**DT-5. Monitors has no example for the commonest wish: tell me when my service is slow.** Monitors, "Make one". Rubric: Purpose. Picture: `monitors-light-1440`.
The reader has to take the query from another page, change it, and guess the condition and its unit. Instead, a second example after the first: the query for 95 of 100 requests without `http_route`, a threshold in seconds, and `"for": "5m"`.
**Repaired.** "When a service is slow" (`/docs/monitors#slow`), a second command after the first. It is run on a deployment as it is printed (DOC-24b).

**DT-6. The list of pages has lost its groups.** All pages. Rubric: Hierarchy. Pictures: `concepts-light-1440`; `pics/contents-400.png`.
`/llms.txt` groups the pages under "Start", "Send data", "Dashboards and alerts", "When something is wrong". The list shows 18 equal entries, and three pages for agents stand before the first that sends data. "From an application", below "How viz describes itself to agents", says
nothing by itself. Instead: call the page "Send from an application"; put the agents' pages after Notifications; give the list the groups when the design system has them.
**Repaired.** The page is called "Send from an application" and keeps its address; the three pages about agents stand after Notifications. The groups in the list wait for the design system (version 10).

**DT-7. "The last four lines" are the wrong lines.** Send data, OpenTelemetry Collector. Rubric: Words. Address: `/docs/ingest#otlp`.
The last four lines of that file are the pipeline for logs. What makes the Collector send less often is `sending_queue`, in the middle. Instead: "The lines under `sending_queue` make it [send less often](#otlp-batches)."
**Repaired.** As proposed. The sentence on `batch_wait` at Log files had the same fault and is repaired too.

**DT-8. The words that Prometheus prints around viz's message are not on the page.** Troubleshooting, `#accept-window`, `#active-series`, `#delta`. Rubric: Words.
Somebody who searches for `server returned HTTP status 400` finds nothing, and these three entries are the ones that give no status; the others do. Instead: begin them with "Status 400 from Prometheus (`server returned HTTP status 400`), or 200 with a count for OpenTelemetry."
To `#accept-window` add plainly: "The refused samples are lost. You need not do anything."
**Repaired.** All three begin with the status and with Prometheus' words, `#delta` with the 200 that it is. `#accept-window` says that the refused samples are lost and that one need not do anything.

**DT-9. An old link leads to the right place on the moved page, which does not show it.** `/docs/dashboards-and-monitors#delivery` and most others. Rubric: Hierarchy. Picture: `pics/moved-delivery-1440.png`.
All 13 old headings are there. The page is too short to scroll the later ones to the top: at 1440 by 900 px `#delivery` lands 740 px down, unmarked among the others. "Routes" stands there twice. Instead: mark the heading that the address names, as a table row is
marked, and call the two "Routes of dashboards" and "Routes of monitors".
**Repaired.** The heading that an address names is marked on every page, with the fill and the stroke of a chosen row, as wide as its words and with room above it; where colors are forced, by an outline. The two are "Routes of dashboards" and "Routes of monitors". Pictures: `compare/old-link-…`.

**DT-10. The codes for queries have no advice, though the page promises it.** Error codes and limits, "Queries". Rubric: Consistency. Address: `/docs/errors-and-limits#query-codes`.
"What each error code means and what to do about it" holds for three tables of four. Instead: a third column, or at least a link to Troubleshooting's "Queries" and to `/docs/query#errors`.
**Repaired.** A third column, "What to do"; the build stops at a type without words. Below the table a link to Troubleshooting's "Queries".

**DT-11. Which key a command needs is said, but not how it gets into `VIZ_KEY`.** Dashboards, Monitors, Notifications, Keys and scopes. Rubric: Words.
The steps from Getting started to a monitor need three sets of scopes in one variable. `VIZ_ADMIN_KEY` is explained only on the MCP page. Instead, once at "Make a key": "The examples take the key from `VIZ_KEY`, and one with `admin` from `VIZ_ADMIN_KEY`", with a link to the line that sets it,
and in Getting started's "What next" the scopes for all three steps, so that one more key is enough.
**Repaired.** "Make a key" begins with the two variables and leads to the line that sets one. Getting started's "What next" names the scopes of one key that is enough for all three.

## Nits

**DT-12.** Dashboards, "Change it": the printed `baseRevision` is right only for somebody who did exactly what stands above. Say: "`baseRevision` is the `revision` of the last answer."
**Repaired.** As proposed.

**DT-13.** From an application, "The names in viz": a queue's length that becomes `shop_queue_length_ratio` looks like a mistake. Say why (the unit `1`), or use a real ratio.
**Repaired.** The queue has no unit and becomes `shop_queue_length`; a second example has the unit `1`, "which is the unit of a share", and becomes `shop_stock_used_ratio`. Both sent from Python and read back on a stage.

**DT-14.** Troubleshooting says twice, one below the other, to search the page for the words that you see. Keep the second.
**Repaired.** The second one stays.

**DT-15.** "does not leave it out without a word" (Troubleshooting) is an idiom: "does not leave it out silently". "If it stays": "If it goes on".
**Repaired.** Both as proposed.

**DT-16.** What viz is, "With an AI agent": the page that opens asks for a key with `admin`. Say so there; a reader without one stops at that point.
**Repaired.** The page says that the key must have `admin`, and where to go without one.

## The five tasks, from `/docs` with the pages alone

- **(a) See a Python service's requests.** Found at once ("four environment variables"). Stopped for the key (DT-4). The commands are clear. The first query needs the note on Python below it, and the second finds nothing (DT-3).
- **(b) Tell Slack when checkout is slow.** Monitors, then Notifications; the Slack command is the first thing there, and the dry run is explained. Hesitated at the query for "slow" (DT-5) and at which key (DT-11).
- **(c) Status 400 and old samples.** The table on `/docs` leads to Troubleshooting. The sender's own words are not there (DT-8); viz's are, and the answer is right: the old samples are lost, the rest is stored, sending again does not help.
- **(d) An agent that only reads.** The best of the five: the first command on Keys and scopes makes exactly this key. How the agent gets it is on Connect an agent, two links away.
- **(e) Logs sent an hour ago.** Not solved on Troubleshooting (DT-2). The parts of the answer are on three other pages.

**As an agent:** "logs from Promtail" takes two requests, `/llms.txt` (5.8 KB) and Send data (18.8 KB); "409 stale-revision" two, with Error codes (14.1 KB). Both are found by the descriptions in `/llms.txt`, and both answers are complete.

## What held

- Each page begins with what its reader came for: a command, a file to copy, or the table that leads on. Before, several began with lists of routes.
- The three pages made from one are easier to find and to read; no old heading is lost.
- All of viz's messages on Troubleshooting that were looked up stand in the code with those words (`PERMISSION_DENIED` comes from the sender).
- Words are explained once, on Concepts, and mostly used the same way after. What the app cannot do yet is said plainly where it matters, except in DT-2.
- No page scrolls sideways at 1440, 720 (1440 at 200% zoom), 400 or 320 px. Long code scrolls in its own box. In folded tables the first cell names its row, and each cell has its label.
- Dark theme, judged by itself: same order, nothing lost. By keyboard the first 30 stops of Troubleshooting come in reading order, each with a visible mark. Entries in the folded list of pages are 44 px high.

## What was not checked

No command was run against a viz, and neither were the applications. No real screen reader. On paper, long code is cut at the edge (seven of nine blocks on From an application, at 760 px); that is the same style sheet as before and no finding here. Send data's
limits, the MCP page and the Query page were not judged beyond what the tasks needed. Everything at 400 px was looked at whole for six pages (From an application, Concepts, Monitors, Settings, Troubleshooting, and Send data to its limits); for the others, the pictures and their text.
