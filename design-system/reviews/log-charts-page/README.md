# The Query page says how a chart of log lines is made (2027-01-01)

**Status: waits for a review by somebody who did not write it.**

Text, one code block and a list only: no token, class or component is new or changed. What it describes is D115 in `design/DECISIONS.md`.

**Who reads it, and to do what.** Someone who draws log lines in Grafana or over the API and is refused for too many series, or for
lines that a parser cannot read, and wants to know what to change; and someone who knows Loki and sees another number.

| Where | Before | After |
|---|---|---|
| `/docs/query`, Loki API | after the example, its `severity_text` | the same, then "Charts of log lines": which charts have one series for each group, what to add to the others, and a query that counts the lines that did not parse |
| | | "Differences from Loki": three, one point each |
| `/docs/query`, Not supported | functions are not named | which functions of PromQL, LogQL and TraceQL are refused, `lookback_delta`, hints, and the longest text of a query |

`/docs/changelog` gains an entry and is not pictured.

`compare/query-<theme>-<width>.png`: from "Loki API" to the end of the page, before at the left, after at the right, both themes, 1440 and 400 px wide, one
image pixel for each CSS pixel. Made with `design-system/tools/shots.mjs` from the two `docs/site.json` files, served as the gateway serves them.
