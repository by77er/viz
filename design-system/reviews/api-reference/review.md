# The route tables of the Reference, the Query page and the MCP page: independent design review

Looked at: `/docs/reference`, `/docs/query`, `/docs/mcp#rest-mirror` and the two tables of `/docs/dashboards-and-monitors` at cc3fb307, running, and the images in
`design-system/reviews/api-reference/`. Judged against the design system of the same tree. The reviewer did not write the change.

## Verdict: approve with changes

No blocker, one major, five minors, three nits. The repair of the major is given below; with it made, no second look is needed.

**What became of it** (written by the lead): all nine are repaired, and the pictures here are of the pages after that.

| Finding | Became |
|---|---|
| F1 | the rows say how a tool and a prompt are called and what they answer, and that a resource is named by `uri`; a test holds that a row of this API names what its route needs |
| F2 | the head of the column says it: "May also have (if left out)" |
| F3 | "a 250th of the range" |
| F4 | the parameters that belong together stand so; the build stops when such words leave one out |
| F5 | one sentence below each table, made from the same list, the log query at one time among it |
| F6 | "the tool's", "the prompt's", and "any; each tool has its own" for `/mcp` |
| F7 | every cell begins with a verb, those of the control plane and of the monitors too |
| F8, F9 | "Their parameters are on the page Query"; metrics, traces, logs on both pages |

## Major

**F1. A reader can no longer call `/api/v1/agent/resources/read` from the page.** Rubric: Words, Purpose. Image: `mcp-json-api-light-400`.
Before, the row said `/api/v1/agent/resources/read?uri=`. Now it says "One resource" and nothing names `uri`, which the route requires. Neither the MCP page nor the Reference
has it; only `/openapi.json` does. The same rows lost what a call answers: a tool's structured result with `text`, and a prompt's `description` and `messages`.
Repair: "One resource, named by the parameter `uri`, such as `viz://catalog/panels`"; "Call a tool: its arguments are the body, a JSON object. Answers the structured result and `text`";
"Fill in a prompt: … Answers `description` and `messages`".

## Minor

**F2. What the brackets mean is said once, below the first of three tables.** Rubric: Words. Image: `query-traces-logs-light-1440`.
Somebody who comes to "Tempo API" or "Loki API" from the contents sees `limit` (20), `q` (every trace), `spss` (3) and has no explanation near. "May also have" does not hint at it.
Repair: make the column's head say it: "May also have (if left out)". Then the sentence below the first table can go.

**F3. "(the range over 250)" can be read as "the range above 250".** Rubric: Words. Image: `query-traces-logs-*`, `step` of both `query_range` rows.
Repair: "(a 250th of the range)".

**F4. Which parameters belong together is lost in three places.** Rubric: Words. Image: `query-metrics-dark-400`, `query-traces-logs-light-1440`.
`/openapi.json` has each of these, the page does not. For `/api/v1/plan`, `start`, `end` and `step` go together and replace `time`. For the two paths of TraceQL metrics, `start` is taken only with `end`.
For one trace, `start` and `end` are a hint that makes it faster; they stand there without brackets, so the reader cannot tell what leaving them out does.
Repair: "`time` (now), or `start`, `end` and `step` together"; "`start` and `end` together (the last hour), or `since`"; "`start`, `end` (a hint, to find it faster)".

**F5. "Not supported" has moved from a column into the sentences.** Rubric: Hierarchy. Image: `query-traces-logs-light-1440`.
Somebody who knows Tempo or Loki looks for just that, and now reads every row for it. At 1024 px it makes some cells three to six lines high. The refusal of a log query at
`/loki/api/v1/query` (400, as in Loki) is no longer said.
Repair: one sentence below each table, as Loki's has for live tail: "Not supported: search by tags (`tags`, `minDuration`, `maxDuration`), `q` and span pruning for one trace, exemplars." In Loki's:
"Not supported: `interval`, and a log query at `/loki/api/v1/query` (400)."

**F6. "any" is not true of a call to a tool.** Rubric: Consistency. Image: `mcp-json-api-*`, rows `tools/{name}` and `prompts/{name}`; Reference, Agent API and `/mcp`.
"`any` means that every key will do", but a key without the tool's scope is refused. The sentence below puts it right, for those who read on. On the MCP page `any` itself is not explained.
Repair: in those two rows "the tool's" and "the prompt's"; for `/mcp`, "any; each tool has its own".

## Nit

**F7.** Under "What it does", some cells say what the route does ("Create an API key") and others what it is ("One API key", "Who the credential is", "PromQL at one time"). Start each with a
verb: "Read one API key", "Say who the credential is", "Run PromQL at one time".

**F8.** "Query has the parameters of these paths", under the heading "Query", reads as a circle. "Their parameters are on the page Query."

**F9.** The Reference orders metrics, logs, traces; the Query page orders metrics, traces, logs. Use one order.

## What held

- **The route is found at a glance.** The path is first in every table and is the heading of its folded row; before, a folded row of the MCP page was headed "GET".
- **One path in a row.** What a path needs is apart from what it may have. This is the best gain for somebody who writes a client.
- **Heads.** Path, Method, What it does, Scope, and Needs are each understood alone. "May also have" is, with F2.
- **Narrow.** At 400 and 320 px every cell has its label and an empty one is left out. No page and no table scrolls sideways at 1440, 1024, 400 or 320 px, in either theme, with a mouse or a coarse pointer.
- **Long tables** (34 rows for the control plane, 24 for monitors) keep their density: one or two lines a row at 1440 px.
- The address that only answers 404 is rightly a sentence and not a row. The sentence about a viz without traces or logs replaces a remark that was repeated in 13 rows.
- No token, class or component is new.

## What was looked at

The four pages' tables running at 1440 px (mouse and coarse pointer), 1024 px (mouse), 400 and 320 px (coarse pointer), both themes, measured; views of the control plane's and Tempo's tables at 1440, 1024 and 400 px;
five of the twenty composed images, one of each part (`query-traces-logs-light-1440`, `reference-ingest-query-light-1440`, `query-metrics-dark-400`, `reference-mcp-dark-1440`, `mcp-json-api-light-400`);
all rows as text, and the parameters of nine routes compared with `/openapi.json`.

Not looked at: a real screen reader; no route was called; the changelog's entry was not judged.
