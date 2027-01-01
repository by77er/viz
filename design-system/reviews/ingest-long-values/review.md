# Two sentences in the changelog: independent design review

Looked at: `/docs/changelog` at 45a00300, running, and the images in `design-system/reviews/ingest-long-values/`.
Judged against the design system of the same tree (`README.md`, `method.md`, `review.md`). The reviewer did not write the change.

## Verdict: approve with changes

No blocker, one major, two minors, one nit. The repair of the major is given below; with it made, no second look is needed.

## Major

**F1. The one change that breaks a panel is the last sentence of a long paragraph, and does not say what to do.**
Rubric: Hierarchy, Words. Image: `changelog-light-1440`, `changelog-dark-400`.
The reader is somebody whose panel lost a series after a release. What they need is the last of seven sentences in an entry of 113 words
(8 lines at 1440 px, 14 at 400 px), after six sentences about other things. Nothing marks it. It does not say that panels and
monitors must be changed, nor what happens to the data stored before. A monitor on the old name finds no new data, which is easy to miss.
Repair: an entry of its own, first in the list:

> **January 2027.** The name of a metric with the unit `1/s` has `_per_second` where it had `_1_per_second`: `jobs_1_per_second` is now
> `jobs_per_second`. **Change the panels and monitors that use the old name.** Data stored before keeps the old name; to show both, query
> `jobs_per_second or jobs_1_per_second`.

## Minor

**F2. "Ends in" is not true of a counter.** Rubric: Words. Image: `changelog-*`.
A counter's name gets `_total` after the unit, so it ends in `_per_second_total`. Somebody who searches for names by their end misses it.
Repair: "has `_per_second` where it had `_1_per_second`", as in F1.

**F3. "How many attributes it dropped" does not say who dropped them.** Rubric: Words. Image: `changelog-*`.
It can be read as attributes that viz lost. It is the number that the sender left out before sending.
Repair: "An event or a link of a span keeps the number of attributes that its sender left out, as the attribute `otel.dropped_attributes_count`."

## Nit

**F4.** "Send data" gives examples of units in names (`_seconds`, `_bytes`, `_ratio`) but none of a rate. Add "and one in `1/s` in `_per_second`",
so that the name can be found after the changelog has moved on.

## What held

- The layout does not change: the same list, type and column width, and no sideways scroll at 1440, 1024, 400 or 320 px, in either theme.
- Names and units are set as code, as in the entries beside them.
- Saying the old name as well as the new one is right: it is what the reader will search for.
- The longer log values are rightly not announced: no deployment takes them yet.

## What was looked at

The running page at 1440 px (mouse and coarse pointer) and at 1024, 400 and 320 px (coarse pointer), both themes, measured; two of the four composed images, one in
each theme and at each width; the page's text; and the source that makes a metric's name, for F1 and F2.

Not looked at: a real screen reader, and a query over both names on a running viz (the query in F1 was not run).

# The table "One log record", when viz stores the longer values

Reviewed on 2027-01-01 from the four pictures in `stored/`, by someone who did not write the change.

**Verdict: approve.** No blocker, no major. The two rows are clear, in the right place (after the name's limit, before the count and the total), and agree
with the total of 64 KiB and with the changelog. Nothing is cut or scrolls sideways at 400 px.

- **Minor (Words).** Somebody with OTLP looks for "attribute", and the last table sends them here ("One attribute value, except of a log record"), but the row
  says only "metadata entry". Say what it is in OTLP. **Repaired**: "The value of a metadata entry (in OTLP, an attribute)".
- **Nit (Words).** 65,535 bytes beside 64 KiB looks like the same limit twice. **Repaired**: "All of that metadata, names and values together".
