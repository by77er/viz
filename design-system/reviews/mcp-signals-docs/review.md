# Design review: what people read now that agents can read logs and traces

Looked at: every changed sentence, the running pages of both versions at 1440, 400 and 320 px in both themes, one or two of the four pictures of each of the six views, and the code where a text states a fact.

## Verdict: approve

No blocker and no major. Each of the four readers finds an answer, in the right place, and nothing is worse than before. Seven minors and two nits. MD-1 to MD-3 are worth doing before the merge: each is a sentence or one line of style.

## Minor

**MD-1. "Connect it again" does not say how, to the one reader who must do it.** `/docs/mcp#connected-before`, `/docs/troubleshooting#approval-needed`; `mcp-scopes`. Rubric: Words.
The application is connected and works, so nothing opens the approval page by itself. The setup section says only how to connect the first time. The page also offers to end the earlier connection, and that matters here: otherwise the old one goes on for up to 90 days.
Instead, on the MCP page: "Sign out of viz in the application, or remove viz there, and [add it](#clients) as you did the first time. viz's page opens and now names all three. Tick the box that ends the earlier connection, if the page shows it." Try this in one client first; I did not.
Troubleshooting then needs only: "The agent asked for traces or logs, and was approved when viz's page still said "read your metrics". [Connect it again](/docs/mcp#connected-before)."

**MD-2. The LogQL example shows a sign that cannot be typed.** `/docs/mcp#signals`, the row "What do the logs say?"; `mcp-signals`, all four pictures. Rubric: Detail, Words.
The font joins `|=` into one sign that looks like `⊨`. Somebody who reads and types the query gets it wrong. This is the first such operator in code inside text on the three pages checked; the block on the Query page shows `|=` as it is.
Instead: `font-variant-ligatures: none` for code in the design system, which also covers `!=`, `>=` and `=~` wherever they come next.

**MD-3. Nowhere does it say how much `read` opens.** `/docs/mcp#scopes`; `mcp-scopes`. Rubric: Words.
"`read` covers metrics, traces and logs alike, as it does in the query APIs" is for somebody who knows the APIs. The reader who asks what the agent may see needs the consequence: log lines can hold what nobody meant to share, and there is no smaller choice.
Instead: "`read` opens all metrics, traces and logs of the tenant. It cannot be given for one of them, or for one service. Think of what your log lines hold before you approve it."
The line on the approval page is right as it is: short, and it names all three.

**MD-4. The low first point is explained from the inside, and the usual case is missing.** `/docs/query`, Tempo API; `query-tempo`. Rubric: Words.
The reader sees a low point, but the paragraph begins with multiples of the step. And without `start`, `end` and `step`, the range ends now and the step is a 250th of it, so the edges are mostly cut too.
Instead: "Is the first or the last point of a TraceQL chart too low? Points lie at multiples of the step. If `start` or `end` lies between two of them, the point there counts only a part of its step. Give `start`, `end` and `step` yourself, with both times a multiple of the step."

**MD-5. The paragraph under the table of tools holds four subjects, and its last sentence five clauses.** `/docs/mcp#signals`; `mcp-signals`, 12 lines at 400 px. Rubric: Words.
Instead, a list of three:
- "**Answers stay small.** A trace of 5,000 spans comes back as a page of text. The answer counts what it does not show, and says how to get the rest."
- "**A query that is too big is refused whole.** The refusal names a shorter range that should fit."
- "**An answer that covers less than you asked for says so at its top.**"
What `at` does belongs to `get_trace` in the tool catalog, which already has it.

**MD-6. The paragraph on planning a trace or log query is hard to follow.** `/docs/query`, "Plan before you run"; `query-plan`. Rubric: Words.
"how many rows it is sure to hold (`rowsAtLeast`) and would hold at most of what is in files (`rowsAtMost`), how many it may hold (`rowsLimit`)" has to be read twice, and "hold" is not explained.
Instead, a table of the fields: `returns`: traces, log lines or numbers. `rowsAtLeast`: rows that it reads into memory for certain. `rowsAtMost`: the most it could read from files. `rowsLimit`: the most that one query may. `refusal`: what it would be refused with. `partial`: the query needs whole traces, as a search does, and their spans outside the range are not counted; `rowsAtMost` is then `null`, which the page does not say now.
After it: "Data of the last minutes may not be counted, so a query without a `refusal` can still be refused."

**MD-7. In the tool catalog, the times an argument takes are joined to the wrong sentence.** `/docs/mcp/tools#search_telemetry`, `from`, and `#get_trace`, `at`; `tools-search`. Rubric: Words.
"Metrics are always those of the last day, counted over the last hour: "now", "now-1h" …" and "which is slower and can be refused: "now", …". `at` also ends with `Default "not set"`, which reads like a value one could send. An agent reads the same text.
Instead: end the description with a full stop, then "Takes "now", "now-1h" (any Prometheus duration), an RFC 3339 time, or Unix seconds." Leave the default out where there is none.

## Nits

**MD-8.** Changelog: the entry that matters, agents read traces and logs and applications must be approved again, stands second, after one on the points of an agent's table. Put it first. The table's entry is hard to read; instead: "In an agent's table of numbers, a row of counts now holds all of them. Until now it held only the last point of each bucket."

**MD-9.** The order differs: "metrics, logs and traces" on the approval page and the home page, "metrics, traces and logs" on the MCP page. Take the first everywhere.

## The four readers

- **Look into an incident.** Found under "Metrics, traces and logs", right after the setup. The example to ask, and the table by question, are the best part of the change. What the agent may see: MD-3.
- **"This application may read metrics only".** The heading on Troubleshooting has the message's own words, so a search finds it. The cause is clear, the way out is not quite (MD-1).
- **The low first point.** In the right section, and it agrees with the engine's own description. Somebody who searches for what they see will not find it at once (MD-4).
- **The approval page.** One line, read in a second, on one line at 400 px as well. Nothing else on the page moved.

The need to approve again is said in four places (MCP, Troubleshooting, the error table, the changelog). Each has its own reader, and with MD-1 the steps stand in one.

## What held

No page scrolls sideways at 1440, 400 or 320 px, and every address in the order leads to its heading. Tables fold well on a phone. Nothing on the pages says any more that only metrics or only PromQL are available.

## Older than this change

Code in blocks is drawn in the browser's own monospace font, code inside text in JetBrains Mono. If that is not meant, it belongs to the design system, not here.

## Not checked

No tool was called, and no application was connected again. Whether each client shows the message of `approval-needed` to the person, and not only to its model, is not known to me.

## Settings, the list of keys (looked at later, the same day)

Settings names what a key may do in the same words as the approval page, so its rows changed too: `settings-keys`, four pictures.

**Verdict: approve.** Nothing in the four pairs is worse: same rows, columns and order, and the same row heights at 1440. At 400 the owner's "Can" takes one more line; nothing is cut off. I did not run the page. Found in the code, not in any picture:

- **MD-10, minor.** The list also holds the keys of connected applications (`oauth:…`). One approved under the old words still reads metrics only, but its row now says "Read your metrics, logs and traces", against `/docs/mcp#connected-before`. It lasts 90 days at most. For such a key show "Read your metrics", for which the key list would have to carry the grant's `words_version`; or say it in that section of the documentation.
- **MD-11, nit.** The detail of "Manage this tenant" still says "It does not read metrics by itself." Write: "It does not read metrics, logs or traces by itself."

---

## What became of it (the lead, 1 January 2027, before the merge)

| Finding | What was done |
|---|---|
| MD-1 | Repaired: three steps on the MCP page, and Troubleshooting leads to them. The steps were tried on a stage with Claude Code 2.1.358 (spike S26): signing out ends its connection at viz at once, and the page that opens then names all three. |
| MD-2 | Repaired here for code inside text (`font-variant-ligatures: none`). Blocks of code get the same with version 10 of the design system, which draws them in this font for the first time. |
| MD-3 | Repaired with the sentences proposed. |
| MD-4 | Repaired with the sentences proposed. |
| MD-5 | Repaired: a list of three. |
| MD-6 | Repaired: a table of the fields, with `null` named for `rowsAtMost` and `refusal`. |
| MD-7 | Repaired in `mcp/src/args.ts`, for every tool that takes a time. Where a dashboard has a range of its own the text says now that it comes first; it named two defaults before. |
| MD-8 | Repaired: order and words. |
| MD-9 | Repaired: "metrics, logs and traces" in the pages changed here. |
| MD-10 | Said on the MCP page, under "Connected before logs and traces". The list would need the version of the words a person approved, for connections that end within 90 days. |
| MD-11 | Repaired. |

The pictures in `compare/` were taken again after these repairs. The page's own code font in blocks ("Older than this change") is repaired in version 10.
