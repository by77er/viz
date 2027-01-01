# Design review: "Send data" says what happens to what is sent

Pages: `/docs/ingest` and one sentence of `/docs/getting-started`. I did not write them. I read them running, after the change at 1440, 400 and 320 px in both themes, compared the text with that of `main`, and looked at the images in `compare/`. For the limits I also read the sentences the service answers with (`edge/src/logs.ts`, `edge/src/spans.ts`).

## Verdict: approve with changes

No blockers, one major, six minors, two nits. **No second look is needed** if the author repairs S1. The page is clearly better: the Collector's file can be copied and started, each path says what it takes, and a person whose sender logs a refusal finds on this page what was stored.

## Major

### S1. After a 400 the page says both that nothing could be read and that the rest is stored

- **Rubric:** Consistency (two statements about the same data, side by side). **Place:** "Answers and retries"; `ingest-answers-dark-400.png`.
- The row for 400 now has two cases: a part was refused and the rest stored, or "the body could not be read at all". The paragraph under the table knows only the first: "After a 400, fix what the answer names first; the rest is already stored." In the second case nothing is stored. The reader who came to learn what is lost is told the opposite, and the row does not say "nothing was stored" either, as those for 413 and 429 do.
- **Repair.** The row: "Part of the request was refused and the rest stored: the body says how many and why. Or the body could not be read: then nothing was stored". The paragraph: "After a 400, fix what the answer names. If it says how many were refused, the rest is stored; if the body could not be read, nothing is, and the repaired request can be sent again."

## Minors

### S2. The rule at the top of "Limits" has its exception after the fourth table

- **Rubric:** Hierarchy, in part. **Place:** "Limits", first and last paragraphs; `ingest-limits-light-400.png`.
- "A request that is too big is refused as a whole, with 413" is not so for histograms and summaries. That stands about 1,900 px further down at 1440 px and 3,000 px at 400, after all the tables.
- **Repair:** put it into the first paragraph: "A request that is too big is refused as a whole, with 413. One exception: histograms and summaries that do not fit beside the rest are [refused one by one](#otlp-batches). One bad item …". Remove the sentence at the end.

### S3. The first table still mixes what refuses a request with what refuses one series

- **Rubric:** Words. **Place:** the table under "One request, and how old or new its data may be"; the limits images.
- Spans and log records now have tables of their own. A series does not: the labels on one series, a label name and a label value stand among the limits of a request, and so do the ages, and between them "One stored batch", which a sender cannot break at all. The reader has to guess for each row whether the whole request or one item is lost, and that is the question they came with.
- **Repair:** three tables from this one, each led in as the others are: "One request. Over any of these, all of it is refused:"; "One series:" (the three label rows); "How old or new data may be. What is outside is refused alone:" (the six ages). Leave out "One stored batch", or say under the table that viz splits by itself.

### S4. One limit that a sender's log names is in no table

- **Rubric:** Consistency. **Place:** "One span" and "One log record".
- The service refuses a span or a record "with more than 65,536 attribute values (entries and array elements, as received), or with one nested more than 16 deep". The page has the 16 and not the 65,536. Someone who searches for the number from their log finds nothing.
- **Repair:** a row in the last table: "Values in all attributes of one span, record, resource or scope, array elements counted | 65,536".

### S5. How a tenant's limit is divided is said from the inside, and only here

- **Rubric:** Words. **Place:** the last paragraph of "Limits".
- "viz divides each of them evenly over the tenant's 2 shards" uses a word the page does not explain. What it means for a person comes last: one sender can be refused while the tenant is at half its limit. Somebody who meets that looks at their settings, where the page on settings does not say it.
- **Repair:** "The tenant's own limits, its active series and its trace and log bytes a second, are [settings](/docs/control#limits). One instance of a service can use at most half of each: viz stores a tenant's data in two parts, each with half the limit, and keeps all that one instance sends of a signal in one part. So a single large sender can be refused before the tenant has reached its limit. The answer names the half." Add a sentence on the settings page that links here.

### S6. The three Alloy blocks say where to send and not what

- **Rubric:** Words. **Place:** each "Grafana Alloy" block; `ingest-paths-and-collector-light-1440.png`.
- The Collector's file was completed with its receiver because without it nothing worked. Alloy's blocks have the same gap with less to see: Alloy starts, and sends nothing until another component forwards to the block. The README's reader "copies a file".
- **Repair:** one sentence under each: "Point what collects your metrics at it: `forward_to = [prometheus.remote_write.viz.receiver]`." In the same way `otelcol.exporter.otlphttp.viz.input` in the `output` of a receiver, and `loki.write.viz.receiver`. Say once, at the first: "`VIZ_KEY` is an environment variable of the Alloy process." The Collector's file needs the same sentence.

### S7. The contents do not show the two sections most people will look for

- **Rubric:** Hierarchy, in part. **Place:** the contents at the left, and "Contents" at 400 px.
- They show second-level headings only. "Straight from a program" and "If a metric does not appear" are at the third level, in a section that is about 4,650 px long at 1440 px and 6,500 at 400. The second has links from three places; the first has none.
- **Repair:** under the first paragraph of "OpenTelemetry (OTLP/HTTP)", one line: "With a Collector or Alloy: the files below. [Straight from a program](#otlp-sdk), without a Collector. [If a metric does not appear](#otlp-missing)."

## Nits

- **S8.** The column "Scope" in the table of paths says `write` six times, after a sentence that says it for every path. At 400 px it costs a line in most rows (`ingest-paths-and-collector-dark-400.png`). Leave it out, and say "traces and logs only when the deployment enables them" once under the table.
- **S9.** For 200 the table links only to "If a metric does not appear". A refused span or record has no such place. "([metrics](#otlp-missing); for spans and log records, [Limits](#limits))" would do.

## What held

- **Collector, program, Loki:** the files stand in the order in which most people need them, and the sentence after each says the next thing that goes wrong (the ports, gRPC by default, `%20`). That a gRPC sender sees an error like that of a wrong key saves somebody an hour.
- **The new tables** are led in by whose limits they are, and fold well at 400 px: each row keeps the names of its columns, and nothing scrolls sideways at 400 or 320 px. Limits without a field have no empty column.
- **Promtail** is last, with the date, and is not recommended by its place.
- **404** says what is wrong in the words of the sender's setting, and the last sentence on how old data may be agrees with the Limits table.
- **Getting started:** "viz answers `{}`: the sample is stored" is the right sentence at the right place.
- **Both themes** read alike; no colour, class or component is new.

## Not looked at

- None of the files and commands was run, and no answer was provoked. The README says that they were tried as printed.
- `/docs` and `/docs/changelog`, except the changed entry's text. A screen reader, forced colours, browsers other than Chromium.

## What became of it

The pictures in `compare/` are drawn again after the repairs, and the author looked at them at 1440 and 400 px in both themes.

| Finding | What became of it |
|---|---|
| S1 | Repaired with the words proposed, in the row and in the paragraph. |
| S2 | Repaired: the exception stands in the first paragraph, and the sentence at the end is gone. |
| S3 | Repaired: three tables, led in by what is refused. "One stored batch" is in no table; a sentence below them says that viz splits by itself. |
| S4 | Repaired: a row in the last table, from the constant in `edge/src/meter.ts`. |
| S5 | Repaired with the words proposed. Settings says it too and links here. A test holds "two parts" against the number in `stack/wrangler.jsonc`. |
| S6 | Repaired: a sentence under each of the three blocks, and where `VIZ_KEY` is read from, for Alloy and for the Collector. |
| S7 | Repaired, as three short sentences. |
| S8 | Repaired on this page. The Reference keeps the column, and the words in each row: it lists every route with its scope, and has no sentence above the table that says it once. |
| S9 | Repaired in part: metrics have the link; for spans and log records the cell says "the limits above", without a link. At 400 px every link in a cell is 44 px high for a finger, and the second one left a gap in the sentence. The limits are the section just above. |
