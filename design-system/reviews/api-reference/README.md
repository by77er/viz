# The Reference has every route, and the Query page what each needs (2027-01-01)

**Status: approved with changes by somebody who did not write it (`review.md`: one major, five minors, three nits), and all nine are repaired.**

Tables and sentences only: no token, class or component is new or changed. The tables are made from `/openapi.json` (D124 in `design/DECISIONS.md`), so that
a route, its methods, its parameters and its scope cannot be on a page and wrong.

**Who reads it, and to do what.** Someone who writes a client or a script and looks for a route, its method, what it needs and which key may call it; and
someone who has Grafana's or Loki's documentation in mind and wants to know which parameters viz takes, and what it takes for one that is left out.

| Where | Before | After |
|---|---|---|
| `/docs/reference`, Ingest, Query | path, signal, scope; no method; nine routes are missing | path, method, what it does, scope, for every route; one table each for metrics, logs and traces |
| `/docs/reference`, Control plane, Monitors | method, path, scope | the same, and what each does |
| `/docs/reference`, MCP | the address that only answers 404 is a row | it is a sentence; each row has its scope, or "no key" |
| `/docs/query`, three tables | two paths in a row, parameters in a sentence, some missing | a row for each path, what it needs, what it may also have and in brackets what happens without it; below each table, what viz does not have of that API |
| `/docs/mcp`, the JSON mirror | notes in code style ("body = arguments") | sentences that begin with a verb, and which key may ask |

The tables under "Dashboards and monitors" are the same two as on the Reference and are not pictured, nor is the changelog's entry. The tables of the control plane and of
the monitors lie between the two parts pictured of the Reference; they are of the same kind.

The path comes first in every table: at 400 px the first cell of a row is its heading.

`compare/<part>-<theme>-<width>.png`: before at the left, after at the right, both themes, 1440 and 400 px wide, one image pixel for each CSS pixel. Made with
`design-system/tools/shots.mjs` from the two `docs/site.json` files, served as the gateway serves them.
