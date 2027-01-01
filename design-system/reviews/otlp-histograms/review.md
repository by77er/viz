# Design review: what OTLP metrics and logs become, in the public documentation

Pages: `/docs/ingest`, `/docs/query`, `/docs/changelog`. The reviewer did not make the change and was not told its reasons. Judged from the running pages before and after, the composed images, the Markdown form and the rubric in `design-system/project/review.md`. Images are in `review-images/`.

## Verdict: approve with changes

No blockers, two majors, eight minors. Both majors are about words and their order; neither needs a new component, token or style. The verdict holds if the author agrees to the repairs of D1 and D2. No second review is needed then.

The layout holds everywhere I looked. What does not hold yet is the journey of a person who sees nothing, and what the pages say happens to a request that is too large.

## The two journeys

**"I pointed an SDK at viz. Where is my latency?"** Mostly works. The contents lead to "OpenTelemetry (OTLP/HTTP)"; two configuration examples later comes "What metrics become", and its first paragraph happens to use the metric this person wants, with its name in viz. The query follows after a table and a settings block: at 1440 px about 850 px below the heading, at 400 px about 1,200 px. It is a query to copy and run. It mixes all services (D3), and a Python user has to rebuild it (D4).

**"Where are my errors?"** Half works. The log part ends with an example, but it groups by an attribute that log records often lack, and the metrics part has no error query (D5).

**"I see nothing. What do I change?"** Does not work without reading everything (D1). The contents, the headings and the first paragraphs give this person no sign. The table does say "Not stored: send cumulative", which helps if they already know which kind they send. The paragraph that explains a 200 with nothing stored is the last of the metrics part, after an example about something else.

## Majors

### D1. The explanation for "it says 200 and I see nothing" is the last paragraph, under an unrelated example

- **Rubric:** Hierarchy (major).
- **Images:** `metrics-answer-is-last-1440-light.png`, `metrics-rules-list-1440-light.png`.
- **What a reader meets:** "The answer is 200. What was refused is counted in its `partial_success` ..." follows the YAML for two libraries that send the same gauge, so "the answer" reads as the answer to that case. It starts about 1,850 px below the heading at 1440 px. It has no heading or bold lead and nothing links to it. The Python SDK "says nothing", and the page leaves that person there, with no other way to find out. The other common causes (a sample older than 1 h, the active-series limit, a name that is not the one they typed) are in three other places.
- **Repair:** give it a heading of its own, "If a metric does not appear" (`#otlp-missing`), directly after the latency query and before the list of rules. Link to it from the first paragraph of "What metrics become" and from the "204 or 200" row of "Answers and retries". Words:

  > **If a metric does not appear**
  >
  > viz answers 200 even when it refuses part of a request. The answer's `partial_success` counts what was refused and says why and what to change. The Collector logs it as a warning. The Node.js SDK logs it when `OTEL_LOG_LEVEL=warn` is set. The Python SDK does not show it: send through a Collector to see it.
  >
  > - **Look for the name viz gives it.** `{job="checkout"}` shows everything a service sent, under the names in viz.
  > - **Delta temporality or exponential histograms:** set the two variables above.
  > - **Samples older than 1 hour** are refused ([Limits](#limits)).
  > - **Too many active series:** new ones are refused ([settings](/docs/control#limits)).

### D2. The pages disagree about what happens to a request that is too large

- **Rubric:** Consistency (major: figures and outcomes shown together must agree).
- **Images:** `metrics-rules-list-1440-light.png`, `limits-new-rows-400-light.png`, `changelog-two-entries-1440-light.png`.
- **What a reader meets:**

  | Where | What it says |
  |---|---|
  | "Keep requests small" | At most 100,000 series and **16 MiB of their labels**; histograms that no longer fit are refused and the rest is stored. Two sentences later: a request that is too large (413) stores nothing |
  | Limits table | Labels read for the points: **128 MiB**. The only 16 MiB is "What one body decodes to in memory". No row says 16 MiB of labels |
  | Under the Limits table | A request over a size limit is refused **whole** |
  | Changelog | A request over a new limit is answered 413, and one with many histograms "can lose **some of them**" |

  A reader cannot tell which limits drop some histograms and which refuse everything, or which label limit counts. The cap of 500 data points has no reason beside it, so nobody can tell whether 1,000 is safe.
- **Repair:** say the two outcomes side by side, once, in the bullet; give the 16 MiB of series labels its own row in the Limits table; make the other places agree. I take the outcomes from the page; the author must check them against the service. Words for the bullet:

  > **Keep requests small.** If a Collector batches your metrics, cap a batch at 500 data points. That keeps histograms with the default buckets far below every limit.
  >
  > - Past 100,000 series or 16 MiB of series labels, viz stores the gauges and sums first and refuses the histograms that do not fit. The answer is 200 with `partial_success`.
  > - Past any other [size limit](#limits), viz stores nothing and answers 413 with the limit's name.

  Put the Collector setting in a code block, as the other settings are: inline, `sending_queue: { batch: { min_size: 500, max_size: 500 } }` breaks over two lines at 400 px and has no Copy button.

  Under the Limits table: "A request over a size limit is refused whole (413, or 400 for a bad item, naming the limit). The exception is an OTLP metrics request with too many series or series labels: [what fits is stored](#otlp-metrics)."

  The changelog's second entry: "**December 2026.** One ingest request has two more limits: 128 MiB of labels read for an OTLP metrics request, and 48 MiB as stored. A request over either is answered 413 and nothing of it is stored. Batches of up to 500 data points stay far below both ([Limits](/docs/ingest#limits))."

## Minors

### D3. The same service is `job` in metrics and `service_name` in logs, and no sentence says so

- **Rubric:** Consistency, as a question of words. **Images:** `metrics-first-half-1440-light.png`, `logs-part-1440-dark.png`.
- The latency query selects no service, so it mixes the routes of all of them; the log query selects `{service_name="checkout"}`. A person who carries that selector over to metrics finds nothing.
- **Repair:** use `http_server_request_duration_seconds_bucket{job="checkout"}` in the latency query, and add to the log part: "The service is the label `service_name` here, and `job` in metrics. With a `service.namespace`, `job` is `shop/checkout`."

### D4. The Python note names another metric and leaves the query to the reader

- **Rubric:** Words. **Image:** `metrics-first-half-1440-light.png`.
- The result is then in milliseconds, which is only in the name, and the note does not say whether the older metric has `http_route`. "An instrumentation that still follows the older naming" has to be read twice. The note comes after the query that failed.
- **Repair:** "**Python** still sends the older metric, `http_server_duration_milliseconds`, in milliseconds. Set `OTEL_SEMCONV_STABILITY_OPT_IN=http` to get the one above, or put `http_server_duration_milliseconds_bucket` in the query." If the older metric has another route label, name it here.

### D5. The error example may show one line without a name, and metrics have no error example

- **Rubric:** Purpose, for a single example. **Image:** `logs-part-1440-dark.png`.
- "Errors by route" works only if the application puts `http.route` on its log records. Commonly it is on spans and HTTP metrics, not on log records. Without it the answer is one line with no route. I had no data to run it on.
- **Repair:** in the log part, show the lines themselves, `{service_name="checkout"} | severity_number >= 17`, titled "Errors of a service". If the count by route stays, add "if your records carry `http.route`". In the metrics part, after the latency query, add "Errors by route": `sum by (http_route) (rate(http_server_request_duration_seconds_count{job="checkout", http_response_status_code=~"5.."}[5m]))`.

### D6. The log table hides the names a reader needs, and "structured metadata" is never explained

- **Rubric:** Detail and Words. **Images:** `logs-part-1440-dark.png`, `logs-part-400-dark.png`.
- The left column holds ten names and the right one three words; at 400 px the ten names become a bold block of six or more lines. "In viz" does not give the names in viz. "And the like" hides which workloads count. "For a filter after the braces, or a `by`" is not a sentence a newcomer can use.
- "There is no label `level`: that is `severity_text`" suggests that `severity_text` is a label. `{severity_text="ERROR"}` would follow from it, and the table says it is not one.
- **Repair:** lead with the place and how to use it:

  | In viz | How you use it | What is there |
  |---|---|---|
  | Labels | In the braces: `{service_name="checkout"}` | `service_name`, `service_namespace`, `deployment_environment_name` and the other labels listed below |
  | Structured metadata | After the braces: `\| severity_number >= 17`; or in `by (...)` | `severity_text`, `severity_number`, `trace_id`, `span_id`, and every other attribute |

  Put the full list of labels in a sentence under the table, with every workload name written out. Then: "The level is not a label. It is in `severity_text`, as the sender wrote it, and in `severity_number`, where 17 and above is an error. Filter on it after the braces."

### D7. The metrics table uses the protocol's words, not the SDK's

- **Rubric:** Words. **Image:** `metrics-first-half-1440-light.png`.
- A person who wrote `createCounter` has to know that a counter is a "cumulative monotonic sum"; only UpDownCounter gets its SDK name. "One series" gives no name where the other rows do, and is true only for one combination of attributes. `le` and "explicit buckets" are used without a word of explanation.
- **Repair:** first column "Counter (monotonic sum)", "Gauge, UpDownCounter (non-monotonic sum)", "Histogram with explicit buckets", "Summary", "Exponential histogram", "Counter or histogram with delta temporality". For the gauge, "`<name>`". For the histogram, "`<name>_bucket`, one series for each bucket, whose upper bound is the label `le`; `<name>_sum` and `<name>_count`". In the last two rows link "send explicit buckets" and "send cumulative" to the settings. Say once that `<name>` includes the unit's suffix.

### D8. "SDK settings viz needs" says the opposite of the sentence above it

- **Rubric:** Words. **Image:** `metrics-first-half-1440-light.png`.
- The sentence says these are the defaults; the title, which is what a person scanning reads, says that everyone has to set them.
- **Repair:** title "Only if your SDK's defaults were changed". The paragraph after the next one starts with "So", but what it follows from is three blocks back; write "The metrics an SDK sends by default already show request latency."

### D9. One heading covers about 1,975 px of text, and rare cases have the same weight as common ones

- **Rubric:** Hierarchy, in part. I hold it at minor because D1 repairs the worst of it. **Image:** `metrics-rules-list-1440-light.png`.
- At 400 px the metrics part is about 2,800 px long. How bounds are spelled, which matters only to people moving from Prometheus' own OTLP receiver, comes first in the list; batch size, which can lose data, comes fourth. The rule about libraries is split between the third bullet and the paragraph after the list.
- **Repair:** order the list by harm: whole or not at all, request size, what is not stored, libraries, bounds. Join the two library passages under a heading "Two libraries, one metric", and say first who needs it: "You need this only if the answer names a metric that two libraries send." Say also that the processor gives gauges and sums the label `otel_scope_name`, the one histograms already have.

### D10. The new Limits rows have to be read twice

- **Rubric:** Words. **Image:** `limits-new-rows-400-light.png`.
- "Labels read for the points of one OTLP metrics request, those of a resource again for each of its points" takes three bold lines at 400 px, and its second half does not parse at first. "What one request is stored as" is not recognisable as a size.
- **Repair:** "Labels in one OTLP metrics request (a resource's labels count once for each data point)" and "Size of one request as stored, all batches together".

## What held

- **Width and zoom:** no sideways page scroll on any of the three pages at 1440, 1024, 400 and 320 px, in both themes, nor on `/docs/ingest` at 720 px (1440 px at 200 % zoom) and at 400 px with text doubled. Long names break inside their chips there.
- **Own text spacing (WCAG 1.4.12):** nothing is cut or overlaps at 400 px.
- **Tables:** both new tables fold at 400 and 320 px like their neighbours, and each value keeps its column's name.
- **Code strips:** every strip that scrolls takes the focus, has a name ("Latency code"), shows the ring and scrolls with the arrow keys (`latency-strip-keyboard-focus-400-light.png`); the strip's edge shows that there is more. Copy buttons have distinct names and a hit area 44 px high.
- **Forced colours**, from computed styles only: text, inline code and code strips take the system's text and background colours, and the strips keep a visible border. The screenshots did not reproduce the forced palette, so this was not judged by eye.
- **Both themes** read the same. No colour, type style or component is new, and the headings match the sub-headings of the Query page.
- **Links:** the new link from Query lands on "What log records become". Its sentence there is the clearest of the change: it says which lines have `severity_text` and which have `level` (`query-loki-before-after-400-dark.png`).
- **Agreement elsewhere:** no other page still says that histograms are not stored. "Being added" and "Not supported" agree about native histograms. The exporter's name is the same in all four places of the Collector example, with the older name beside it.
- **Markdown form:** it has the same words, tables, code and anchors as the page. D1 and D2 reach agents too.

## Not looked at

- Whether the service does what the pages say: nothing was sent and no query was run. Statements about SDKs, the Collector and Prometheus were not checked against those projects.
- A screen reader; names and roles were read from the page only. Browsers other than Chromium. Print.
- Speed: the pages are static and the change adds no interaction.
- Older parts of these pages, except where the new parts touch them.
