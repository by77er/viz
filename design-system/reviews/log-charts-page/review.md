# Charts of log lines on the Query page: independent design review

Looked at: `/docs/query` at 377ae528, from "Loki API" to the end of the page, running, and the images in
`design-system/reviews/log-charts-page/`. Judged against the design system of the same tree. The reviewer did not write the change.

## Verdict: approve with changes

No blocker, no major, four minors, two nits. All are changes of words; no second look is needed.

**What became of it** (written by the lead): all six are repaired, in the reviewer's words but for F2. A chart of log lines is refused with "maximum of series" or "more than … series", and never
with `max_series`, so the page names those two. The pictures here are of the page after that.

## Minor

**F1. The advice for `topk` leaves out the usual way, which needs no `keep`.** Rubric: Words. Image: `query-light-1440`, second paragraph of "Charts of log lines".
Most people write `topk(5, sum by (path) (count_over_time(…)))`. There the `sum` stands directly around the range, so it works as it is. The paragraph
says that `topk` needs `| keep`, and the reader changes a query that was right, or believes that it is refused. The product's own refusal names `sum by` first.
Repair: "Any other aggregation directly around the range, such as `avg` or `topk`, …: Put a `sum by (<labels>)` between them, as in
`topk(5, sum by (path) (count_over_time(…)))`, or `| keep <labels>` before the range."

**F2. Somebody who was refused does not find their case.** Rubric: Words, Hierarchy. Image: as F1.
The reader comes with "too many series" or `max_series`. Neither stands in the section, and the second paragraph does not say that such a query is refused; it
says only that it "makes a series of every distinct set of labels". A chart with no aggregation around the range has the same fate and is not named.
Repair: begin the second paragraph with what happened: "A chart refused for too many series (`max_series`) makes one of every distinct set of labels. That is
what a range without an aggregation does, and any other aggregation directly around it, such as `avg` or `topk`."

**F3. `| keep` with an unwrapped value has to keep that value too.** Rubric: Words. Image: as F1.
"The labels that the chart needs" will be read as the ones in its legend. Without the unwrapped label the query has nothing to add up. The product's refusal says so.
Repair: "with the labels that the chart needs, and the one that it unwraps".

**F4. The last point under "Differences from Loki" holds two differences and is hard to follow.** Rubric: Words. Image: `query-dark-400`, where it takes five lines.
"Them", "it" and "answers it by `__error__`" each need the reader to look back.
Repair, as two points: "A `sum` without labels over lines that did not parse is refused, unless the query names `__error__`; Loki counts them." and
"`unwrap` over lines that did not parse is always refused; Loki gives a number for each `__error__`. Leave them out with `| __error__=""`."

## Nit

**F5.** Under "Not supported", one point names the refused functions of three languages in five lines (eight at 400 px). Give LogQL and TraceQL a point each:
somebody looks for one language.

**F6.** "So that no count leaves them out without a word" is an idiom. "So that a count never leaves them out silently" is plainer. Say also that one such line is enough.

## What held

- The order is right: what works without doing anything, then what does not, then lines that do not parse, then the differences.
- The query that counts the lines that did not parse can be copied as it is, and its title says what it answers.
- The heads are found by eye: two headings of the third level under "Loki API". The contents beside the page list second-level headings only, as on the other pages.
- No sideways scroll of the page at 1440, 400 or 320 px, in either theme, with a mouse or a coarse pointer. On a narrow screen the code scrolls in its own box, which the keyboard reaches.
- No token, class or component is new.

## What was looked at

The running page at 1440 px (mouse and coarse pointer), 400 and 320 px (coarse pointer), both themes, measured; the images `query-light-1440` and `query-dark-400`;
the words, compared with the recorded decision and with the text of the product's refusals.

Not looked at: a real screen reader; the queries were not run; the changelog's entry was read but not judged.
