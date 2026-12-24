# The documentation pages about sending data say what happens to it (2026-12-24)

**Status: the pictures are not made yet, and nobody but the author has reviewed it.** Text and tables only: no token, class or
component is new or changed. The decision behind the changed answers is D116 in `design/DECISIONS.md`.

**Who reads it, and to do what.** Someone who sets up Prometheus, a Collector or Alloy to send to viz, and copies a
file; and someone whose data does not turn up, or whose sender logs a refusal, and who wants to know what is lost,
under which name to look, and which limit it was.

| Page | Before | After |
|---|---|---|
| `/docs/ingest`, Prometheus | the printed file dropped what is answered 429 | two more lines in it, and why they are there |
| `/docs/ingest`, OpenTelemetry | the Collector's file did not start: it named a receiver it did not have. One sentence on names | the receivers, the ports they listen on, the exporter's new name, batches of 500; "What you send, and what you query" with two tables |
| `/docs/ingest`, Loki push | one file for "Promtail or Alloy" that Alloy cannot read | Alloy's `loki.write` first; Promtail last, with the date its support ended |
| `/docs/ingest`, Limits | two tables; "refused whole" | four tables: one request, one span, one log record, attributes; a bad item is dropped alone; how a tenant's limits are divided |
| `/docs/ingest`, Answers and retries | "A refused request stores nothing", also after a 400 that stored the rest | what is stored after each status, a row for 404, and how long each sender goes on by itself |
| `/docs/getting-started` | "An empty JSON object answers success." | what viz answers, and what another answer means |
| `/docs/changelog` | | one entry |
| `/docs/reference` | each path of traces and logs was called "traces or logs" | what each path takes, and its signal; `/api/v1/push` |

`compare/<page>-<theme>-<width>.png`: before (main, c98a86f) at the left, after at the right, both themes, 1440 and
400 px wide, cut to the part that differs, at one image pixel per CSS pixel. Made with
`design-system/tools/shots.mjs` from the two `docs/site.json` files, served as the gateway serves them.

What to look at: the table of names at 400 px, where each row folds to what was set with its three selectors below; the
four tables of limits one under the other, each led in by a line that says whose limits they are; and the last table,
of how long senders go on, whose first column holds component names in mono beside product names.
