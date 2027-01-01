# Design review, second look: the documentation in the order of what a reader wants to do

Looked at: the running pages at 47524638, light and dark, 1440, 720 (200% zoom), 400 and 320 px wide; the style sheet; the code, where a page states a fact; two of the new pictures. The tasks (a), (b), (c) and (e) of the first look were done again from `/docs`.

## Verdict: approve

No blocker and no major. DT-1, DT-2 and DT-3 are repaired, and so are the other thirteen. One new minor and two nits. DT-17 is worth one sentence before the merge. None of them needs a third look.

## Minor

**DT-17. The new monitor for a slow service does not say that Python needs one more variable.** Monitors, "When a service is slow" (`/docs/monitors#slow`). Rubric: Words.
It says that the metric is one "that an OpenTelemetry SDK sends by itself". Python does not, without `OTEL_SEMCONV_STABILITY_OPT_IN=http`. The query then finds nothing, `noData` is `ok` unless it is set, and the monitor never fires, however slow the service is. The SLO on the same page says it; the link here leads to a section that says it too, which is why this is a minor and not DT-3 again.
Instead: after the first link, the words that the SLO has: "in Python [one more variable](/docs/from-an-application#start) has to be set for that."

**Repaired.** The sentence stands there. A test holds it for every example that asks for that metric (`docs/test/examples.test.mjs`, mutant D132).

## Nits

**DT-18. On paper the mark of a heading falls apart.** Any page printed with an address that names a heading. Rubric: Detail. Browsers leave out backgrounds when they print, but not shadows: what remains is the stroke and a small grey block at each end of the words. Instead: in `@media print`, no background and no shadow on that heading. Paper needs no mark.

**Repaired** as proposed, with a test (`docs/test/render.test.mjs`, mutant D133).

**DT-19. A comment names a file that does not exist.** `docs/lib/generate.mjs`, above `QUERY_TYPES`: `query/src/http.ts`. The statuses are in `query/src/index.ts`.

**Repaired.**

## The three majors

- **DT-1, repaired.** The command as printed changes nothing: it has `dryRun` and no `confirmShorter`, and the code refuses a shorter time without that, also in a dry run. The page says that the numbers for metrics and traces are replaced too, that viz refuses and lists, and what to add.
- **DT-2, repaired.** "No error, and logs or traces are not there" gives the four reasons, and "The answer is empty" has the hour too.
- **DT-3, repaired.** The variable is in the block that one copies, and the queries say what happens without it.

## The tasks again

- **(a) A Python service's requests.** Solved. The key, its scopes and the variable come first, and both queries fit what the program sends.
- **(b) Tell Slack when checkout is slow.** Solved with two commands and one key. For a Python service, see DT-17.
- **(c) Status 400 and old samples.** Solved. The sender's words are on the page, with "lost" and "You need not do anything".
- **(e) Logs sent an hour ago.** Solved on Troubleshooting alone.

## The marked heading

- It is clear at the top and at the end of a page, on both levels, on code, and on two lines at 400 and 320 px. The words stay in line with the text, and the stroke stays inside the page's margin. No page scrolls sideways.
- On the moved page the heading still lands low (740 px down at 1440 by 900), and is now found at once.
- Both themes use the fill and stroke of a chosen row, with the text in `ink`. The code's own fill gives way, so there is one fill.
- With forced colors there is an outline of 2 px in the text's color, in both themes.
- A click in the list at the left marks the heading. The next Tab goes to the first link after it, also on a page opened by such an address.
- `/docs/reference#monitors` and `/docs/mcp/tools#query` look right, the second with its larger heading.
- The sentence in the design system says what the style does.

## The minors and nits of the first look

All thirteen are repaired as their notes say; none made something else worse. The groups in the list of pages (DT-6) wait for the design system, which is acceptable: the order and the new title carry it. The third column of the query's error types folds well on a phone, and its advice agrees with the code where checked (`unavailable` does send `Retry-After`; `execution` covers limits). One key with the five scopes of "What next" is enough for the dashboard, the monitor and the notification.

## Not checked

No command was run against a viz. No real screen reader and no real forced-colors system: the browser's emulation, read from computed styles. Of the redrawn pictures, only `old-link` and `python` (light, 1440) were opened; the rest was judged on the running pages.
