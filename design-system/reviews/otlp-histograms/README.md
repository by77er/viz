# What OTLP metrics and logs become, in the public documentation (D108)

**Status: reviewed on 2027-01-01 by someone who did not write it: approve with changes**, no blocker, two majors, eight
minors ([review.md](review.md), its images in `review-images/`). "The verdict holds if the author agrees to the repairs of D1
and D2. No second review is needed then." The author agreed to all ten; the table below says what became of each, and
`compare/` shows the pages after the repairs. Text only: no token, class or component is new or changed.

**Who reads it, and to do what.** Someone who has just pointed an OpenTelemetry SDK or Collector at viz and wants to see how
slow their requests are or which of them fail; or who sees nothing and wants to know what to change.

| Page | Before | After |
|---|---|---|
| `/docs/ingest`, under OpenTelemetry | two paragraphs; histograms and summaries are not stored | five parts, each with a heading that can be linked to: "What metrics become", "If a metric does not appear", "Large batches", "Two libraries, one metric", "What log records become" |
| `/docs/ingest`, Limits | one limit for a decoded request | two rows more, the words of a third, and the one exception to "refused whole" |
| `/docs/query`, Logs | `level` for every line | which lines have `severity_text`, and a link to why |
| `/docs/changelog` | "OTLP histograms, Prometheus native histograms and exemplars" under Being added | two lines under Recent changes; native histograms and exemplars stay under Being added |

`compare/<page>-<theme>-<width>.png`: before (main, ddeb1d1a) at the left, after at the right, both themes, 1440 and 400 px
wide, cut to the part that differs, at one image pixel per CSS pixel, with 128 colours. Made with
`design-system/tools/shots.mjs` from the two `docs/site.json` files, served as the gateway serves them.

## What became of each finding

| Finding | What was done |
|---|---|
| D1 (major) a 200 with nothing stored is explained last | The part "If a metric does not appear" stands directly after the queries, with the six causes in one list. The first paragraph and the row "204 or 200" of "Answers and retries" link to it |
| D2 (major) the pages disagree on a request that is too large | "Large batches" has the two outcomes side by side, checked against the service: what is refused one by one and what is refused whole. The reason for 500 data points stands beside it, the Collector's setting is a block to copy, and the Limits table, the sentence under it and the changelog say the same. **Differs from the review's words:** past 100,000 series or 16 MiB of labels the request is refused whole as well when its gauges and sums alone are too many |
| D3 `job` here, `service_name` there | Both queries select the service, and the log part says which label it is in each |
| D4 the note on Python | The metric, its unit, its label for the route (`http_target`) and the setting that changes them. Python's Flask, ASGI and Django instrumentations put the route there, read in their source |
| D5 an error example that may show nothing | Logs: "Errors of a service", the lines themselves. Metrics: "Errors a second by route". The count of log lines by route is gone |
| D6 the table of a log record | The place, how it is used, and the names in viz. All fifteen attributes that become labels are written out below it, and a test holds them against `contracts/LOGS.md` |
| D7 the protocol's words | The first column has the names of the SDKs, and `le` and `quantile` are explained |
| D8 a title that said the opposite | "Only if the defaults of your SDK were changed" |
| D9 one heading over everything | Four headings; what rarely matters comes last and says who needs it |
| D10 the rows of the new limits | Rewritten, about as the review words them |

Besides the review: inline code draws the two characters `>=` as one sign (a ligature of the typeface), which nobody can type. The table uses
`severity_text="ERROR"` instead; the block to copy shows both characters. The repair in the design system is open.

The queries on the page are run by `e2e/suites/docs.e2e.mjs` (DOC-39 to DOC-39c): it takes them from the page, sends what an SDK
sends by default, and asks for an answer.
