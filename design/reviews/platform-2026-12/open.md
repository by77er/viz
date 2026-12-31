# Open findings that no end-to-end test marks

A finding of this review is open while a test in [`e2e/suites`](../../../e2e/suites) is marked `todo` with its number, or while it has
a row here. A row is a finding that no such test can show: the suites see a deployed viz from outside, through its public address, in a few
minutes, and with a key for a tenant. The change that repairs a finding takes its row away and says "Repaired" under the finding, in the
report that has it. `e2e/test/findings.test.mjs` fails when a finding is in none of these places, or still here after its repair.

## A page, a message or a tool is wrong or missing

| Finding | In | What is wrong |
|---|---|---|
| ING-F11 | [ingest](ingest.md) | What the pages leave out for somebody who sends from a program |
| ING-F12 | [ingest](ingest.md) | Small disagreements between the pages and what viz does |
| QRY-F5 (major) | [query](query.md) | The documentation gives no number for any query limit |
| QRY-F10 | [query](query.md) | What Grafana shows beside the query page's instructions |
| STO-F4 (major) | [storage](storage.md) | No procedure, and no tool that can be called, when storage needs a person |
| STO-F11 | [storage](storage.md) | The ingest page says that a refused request stores nothing |
| STO-F12 | [storage](storage.md) | Texts that describe storage as it is not |
| MCP-F17 | [mcp](mcp.md) | `validate_query` says that a metric older than a day does not exist: a stage refuses samples that old |
| MCP-F19 | [mcp](mcp.md) | What the documents leave out or have wrong |
| MCP-F20 | [mcp](mcp.md) | `get_schema` is larger than it says |
| MCP-F21 | [mcp](mcp.md) | Nits |
| DOC-F19 | [docs](docs.md) | Nits |
| MON-F13 (major) | [monitors](monitors.md) | A receiver cannot learn how to check a signature |
| MON-F17 | [monitors](monitors.md) | `noData: alerting` with an expression advises a field that the API refuses |
| APP-F20 | [app](app.md) | "Which is why the monitor cannot be evaluated", when it can |
| APP-F23 | [app](app.md) | Settings says that a key's last use is reported every hour, and nothing reports it |
| APP-F24 | [app](app.md) | Help and "Getting started" are behind the app |
| APP-F26 | [app](app.md) | Nits |
| OPS-F2 (major) | [ops](ops.md) | Nothing tells an operator that something is wrong, and no page says what to do |
| OPS-F8 (major) | [ops](ops.md) | Somebody who wants a viz of their own finds no way described |
| OPS-F15 | [ops](ops.md) | The cost goes by requests, and no page tells the person who sets up a sender |

## Only a deployment, or the Cloudflare account, shows it

| Finding | In | What is wrong |
|---|---|---|
| OPS-F1 (major) | [ops](ops.md) | A release that stores nothing, or answers nothing for logs and traces, passes every check of the deploy |
| OPS-F4 (major) | [ops](ops.md) | When a deploy was killed and is run again, the automatic rollback puts the broken release back |
| OPS-F10 | [ops](ops.md) | When Cloudflare refuses the token, the deploy stops at a number, and no page says what to do |
| OPS-F11 (major) | [ops](ops.md) | A first deployment often stops half way on an answer of Cloudflare's, and the advice printed is wrong |
| OPS-F16 | [ops](ops.md) | Destroying a stage takes about seven minutes for each thousand objects, and nothing says how far it is |
| OPS-F18 | [ops](ops.md) | Merging an hour of many metrics takes more CPU than Cloudflare allows, and nobody hears of it |
| STO-F1 (major) | [storage](storage.md) | Files of days past a shortened retention stay in R2 for a day or more |
| STO-F5 (major) | [storage](storage.md) | Nobody is told that storage needs repair |

## Only much load, a long wait or luck shows it

| Finding | In | What is wrong |
|---|---|---|
| OPS-F3 (major) | [ops](ops.md) | When flushing stops, logs are refused after a minute and metrics after three |
| OPS-F5 (major) | [ops](ops.md) | At a small company's rate, logs and traces can be looked at for seconds, not hours |
| OPS-F12 | [ops](ops.md) | Log streams without a `job` or `instance` label all go to one shard |
| OPS-F14 | [ops](ops.md) | A query over more than 20,000 series is refused in the first seconds of a tenant's data, and answered from then on |
| ING-F6 | [ingest](ingest.md) | One service can use half of a tenant's log or trace rate, and nothing in the settings says so |
| CTL-F3 | [control](control.md) | A new key can be refused, on and off, for a minute or more |
| DOC-F16 | [docs](docs.md) | A change to a key can take longer than the 60 s that the page gives |
| MON-F18 | [monitors](monitors.md) | A tenant can have sixteen anomaly monitors at their defaults |
| MON-F19 | [monitors](monitors.md) | With an inhibition rule, a resolved alert is reported again |
| MON-F21 | [monitors](monitors.md) | Saving a large rule group is one request of up to two minutes |
| MON-F22 (major), OPS-F17 | [monitors](monitors.md), [ops](ops.md) | A healthy monitor looks as if it had not been evaluated for minutes. OPS-09 in `ops.e2e.mjs` allows for it |

## Only a test inside a component, or another program, shows it

| Finding | In | What is wrong |
|---|---|---|
| STO-F6 | [storage](storage.md) | One unreadable batch in a buffer stops all of a tenant's metrics |
| STO-F8 | [storage](storage.md) | A rewritten sample can appear twice in the published tables until its files are merged |
| STO-F9 | [storage](storage.md) | When a shard loses its storage, the acknowledged rows it held disappear without a word |
| STO-F10 | [storage](storage.md) | A data file missing from R2 is reported as something to retry |
| MCP-F11 | [mcp](mcp.md) | In Codex, and in clients on SDK v1, the documented sign-in never leads to a write scope |
| MCP-F14 | [mcp](mcp.md) | Two refreshes at the same moment sign the user out |
| APP-F18 | [app](app.md) | The text to copy for an agent leaves out the panels that failed |
| APP-F19 | [app](app.md) | A chart does not say which of the dashboard's instructions it leaves out |
| APP-F22 | [app](app.md) | In a folded table, a tap on "Actions…" opens the row instead |
