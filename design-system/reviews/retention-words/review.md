# Design review: when data past a shorter retention is really gone

Independent, of the pull request that has D113, points 9 and 11 to 15, on 1 January 2027. The reviewer did not write the texts. What became of each finding stands under it;
the pictures in `compare/` show the pages before the pull request (left) and after the repairs (right).

Looked at: the four views before and after (the 1440 px ones in one theme each, the 400 px ones in one theme each), the running pages of both versions, the 422's text, and the code that removes data by its age.

## Verdict: approve

No blocker and no major. The new text answers the reader's question, which the old one did not: out of every answer within minutes, files deleted about a day later. It stands directly under the table of the three fields, and has the same two times as the 422. At both widths it costs one more line and nothing breaks. Three minors and a nit, each one sentence.

## Minor

**RW-1. The changelog explains the old fault in words of viz's inside.** "Until now a file could stay for as long as its table had no new commits." A reader of these pages knows neither tables nor commits. Rubric: Words.
Instead: "Until now the files could stay longer, for as long as no new data of that kind arrived."
**Repaired**, as proposed.

**RW-2. Data goes by whole days, and the page does not say so.** The code removes the files of the days before the first day that is kept, in UTC. With `log_days` 14, a line can be up to a day older than 14 days and still be in the answers. The query code has no cut of its own that I could find. This was so before the change, but the new sentence promises more exactly than the old one what is gone, and somebody who must delete data will rely on it. Rubric: Words.
Instead, after "about a day later.": "viz removes whole days (UTC), so data can stay up to a day longer than the number says."
**Repaired**: the sentence stands directly under the table, before what a shorter time does, because it holds for every time.

**RW-3. The reason and the refusal have moved apart.** "So viz refuses a shorter time" now follows "Its files are deleted about a day later", which is not the reason; "cannot be brought back" is. "Within minutes" has also lost the 422's "usually". Rubric: Words.
Instead: "With a shorter time, older data is gone from every answer, usually within minutes. Its files are deleted about a day later. It cannot be brought back, so viz refuses a shorter time until you [confirm it](#settings)."
**Repaired**, as proposed.

## Nit

**RW-4.** The older changelog entry says that `/healthz` names "which settings it refuses". On these pages "settings" are the tenant's, on Settings and audit; these are the ones viz was deployed with. Instead: "which of its deployment's settings it refuses".
**Repaired**: "which of its own settings it refuses".

## Is anything worse than before?

Only the order of the sentences (RW-3). The times agree with the code: a removed file is released 24 hours after the version that named it was replaced, plus an hour or more of waiting, so "about a day" is fair.

## Not checked

Nothing was deleted on a running viz; the times come from the code and its READMEs.
