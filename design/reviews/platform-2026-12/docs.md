# The public documentation: is it true, and can its readers use it?

Reviewed on 2026-12-24 against the review stage (`main` at c98a86f), with plain GETs of the same pages on
production. Tests: `e2e/suites/docs.e2e.mjs`. The subject is `/docs` and its 13 pages as HTML and as Markdown,
`/index.md`, `/llms.txt`, `/openapi.json`, the API catalog, `robots.txt`, the sitemap and the link headers.

**Verdict.** What the pages state about the data paths is almost all true: every scope, link, code and size limit
I could test holds, except where the table below says otherwise, and a new user's first sample is stored and found
exactly as printed. The instructions fail where a person first touches them: the first command ends in an error in
zsh, the shell of every Mac, three printed commands are refused to the key the guide has the reader make, "Keep logs
for 14 days" keeps nothing for 14 days and answers "applied", the printed Prometheus file drops what viz asks to have
sent again, and a client generated from `/openapi.json` cannot read a trace. As text it is a good reference and a poor
guide: it opens with agents before it says what viz is, no page answers the question "what does this error mean", and
an application with an OpenTelemetry SDK, which needs four variables and no code, is not mentioned.

"By hand" means run by hand on the stage. The findings are DOC-F1 to DOC-F19; what the text needs is in the second
part, "Readability" (DOC-R1 to DOC-R12), with seventeen rewrites.

# Part 1: is it true?

## Matrix

### Reading it

| Id | What a user can do | Result | Evidence |
|---|---|---|---|
| DOC-01 | Tell the pages apart: each has its own title, description, heading and entry in `/llms.txt` | works | test |
| DOC-02 | Read any page as Markdown, by address or by `Accept` | works | test, with five `Accept` headers |
| DOC-03 | Trust that the HTML and the Markdown say the same | works | test: word for word, all 13 pages. On a stage the HTML names production here and there: DOC-F19 |
| DOC-04 | Follow every link and every anchor | works | test: 162 targets, none broken. By hand, the two that leave viz |
| DOC-05 | Find the way on from a wrong address | works | test: a page for a person, the entry points as JSON for a program |

### What agents and crawlers are told

| Id | What a user can do | Result | Evidence |
|---|---|---|---|
| DOC-10 | Fetch every file the agents page lists, from a page in a browser too | works | test |
| DOC-11 | Find the documentation from the `Link` header of any page | works | test |
| DOC-12 | Go from the API catalog to a description and a page for each API | works | test |
| DOC-13 | Have production's documentation indexed, and nothing else | works | test on the stage; by hand, production's `robots.txt` says what the page says |
| DOC-14 | Learn where the documentation is without running the app's script | works | test |
| DOC-15 | Read a value with an API key and `/llms.txt` alone | works, with a caveat | test. Eleven requests by hand, with a wrong turn: DOC-R10 |

### Commands and files printed to be used

Each command is run by a shell exactly as printed; only the hostname and the key are the stage's.

| Id | What a user can do | Result | Evidence |
|---|---|---|---|
| DOC-16 | Have Prometheus send again what viz answers with 429 | broken | DOC-F8, `todo` |
| DOC-17 | Start the Collector with the printed file | broken | DOC-F9, `todo`. With a `receivers:` block it works (ING-96) |
| DOC-20 | Send a first metric and read it back | works | test: `{}`, then 21.5, within about a second |
| DOC-21 | Put the key into the shell | broken | DOC-F2, `todo` |
| DOC-22 | Run the printed commands with the key the guide has them make | broken | DOC-F1, `todo`: 5 of 8 work |
| DOC-23 | Run the range query and the plan | works, with a caveat | test. The plan does not say that a query will be refused, though the page promises it: QRY-F4 |
| DOC-24 | List dashboards, rename a panel, try a monitor, with a key that has the scopes | works | test |
| DOC-25 | Make a key for an agent | works | test |
| DOC-26 | See that a printed command only tries a change | broken | DOC-F3, `todo` |
| DOC-27 | Look at the sign-in discovery, call a tool over HTTP, read the app's page as Markdown | works | test |
| DOC-28 | Paste the configuration of an MCP client | works | test: five files, well formed, naming this deployment. Run in the programs: DOC-80, DOC-81 |
| DOC-29 | Run the printed TraceQL and LogQL | works | test |

### Tables, held against the behaviour

| Id | What a user can do | Result | Evidence |
|---|---|---|---|
| DOC-30 | Rely on the scope printed for each route | works | test: 79 routes with nine keys of one scope each, 711 requests |
| DOC-31 | Rely on the printed paths | broken | `/api/v1/push` is 404: ING-F2, `todo` |
| DOC-32 | Rely on the printed limits of one item | works, with a caveat | test: thirteen limits, each at its value and past it. A log record is refused from 8 KiB in one attribute, not 64: ING-F3 |
| DOC-33 | Find the limit that a refusal names | broken | DOC-F7, `todo` |
| DOC-34 | Return a setting to its default by leaving it out | broken | DOC-F12, `todo` |
| DOC-35 | Be refused when a request names a tenant | works, with a caveat | control plane and agent API only: DOC-F13, `todo` |
| DOC-36 | Read a query's cost from any answer | works, with a caveat | not from a 401 or 403: DOC-F14, `todo` |
| DOC-37 | Rely on the MCP page's counts and bounds | works | test: 16 tools, 3 resources, 1 template, 3 prompts, 11,000 points |
| DOC-38 | Know what is left to do after a refusal in part | works since #44 | test; it was the first half of DOC-F7 |
| DOC-39 | Find an OpenTelemetry metric under its new name | works, with a caveat | the renaming works; the page tells half of it: DOC-F17, `todo` |

### Errors

| Id | What a user can do | Result | Evidence |
|---|---|---|---|
| DOC-40 | Look up a control plane code | works | test: 26 of 56 codes brought about, two more by hand, each with the printed status and a `fix` (`proposal-closed`: CTL-F6) |
| DOC-41 | Look up an agent API code | works | test: 13 of 36; six more by hand |
| DOC-42 | Look up a query error type | works | test: 6 of 10 |
| DOC-43 | Parse the errors of each API as the page describes them | works | test: seven forms |
| DOC-44 | Parse the errors of the monitors API | broken | DOC-F10, `todo` |
| DOC-45 | Follow the address in an error | broken | DOC-F10, `todo` |
| DOC-46 | Search the documentation for the words of an error | broken | DOC-R3, `todo` |
| DOC-47 | Find every code a tool answers with | works, with a caveat | three are missing: DOC-F5, `todo` |

### OpenAPI and the tool catalog

| Id | What a user can do | Result | Evidence |
|---|---|---|---|
| DOC-50 | Load `/openapi.json` into a tool | works | test; by hand two validators, no errors (below) |
| DOC-51 | Find every route in both the Reference and the document | broken | DOC-F15, `todo` |
| DOC-52 | Get readable names from a generator | broken | DOC-F4, `todo` |
| DOC-53 | Parse an answer with the schema given for it | broken | every Tempo route: DOC-F4, `todo` |
| DOC-54 | Fetch the dashboard schema from its own address | broken | DOC-F18, `todo` |
| DOC-55 | Generate a client and call viz with it | works, with a caveat | by hand: 17 operations worked, trace search raised an exception: DOC-F4 |
| DOC-60 | Copy an example from the tool catalog | works | test: all 16 are taken. Half of them name a metric, a dashboard or a monitor that a new tenant does not have |
| DOC-61 | Rely on the catalog page | works | test: scopes, descriptions and schemas equal `tools.json`, which equals the live `tools/list` (MCP-04) |

### Up to date

| Id | What a user can do | Result | Evidence |
|---|---|---|---|
| DOC-70 | Trust the list "Being added" | broken | DOC-F11, `todo` |
| DOC-71 | Trust "not yet" on the other pages | works | test. It fails as soon as the sign-in page or histograms ship and the page still says "yet" |
| DOC-72 | Check that a webhook call comes from viz | broken | DOC-F6, repaired since |

### By hand only

| Id | What a user can do | Result | Evidence |
|---|---|---|---|
| DOC-80 | Connect Claude Code: sign-in, `--header`, `.mcp.json` | works | Claude Code 2.1.357 |
| DOC-81 | Connect Codex: sign-in, a key from the environment | works | Codex 0.180.0. `codex mcp add` starts the sign-in itself |
| DOC-82 | Connect VS Code, Cursor, claude.ai, Claude Desktop, ChatGPT | not tested | no application or account here. The configuration files parse; the install links carry the right JSON for production (MCP-06) |
| DOC-83 | Read every page on a phone, in light and in dark | works, with a caveat | 13 pages at 1440 and 400 px in both themes: nothing runs off the side; lines are too long on a desktop: DOC-R8 |
| DOC-84 | Copy a block with its button | works | 41 blocks copied, each equal to what is shown. The 16 folded schemas were not tried |
| DOC-85 | Rely on "a change to a key reaches every service within 60 s" | works, with a caveat | 38 of 39 measured: DOC-F16 |
| DOC-86 | Rotate a key with the smallest printed overlap | broken | the old secret stops at once: CTL-F2, ING-F4 |

## Findings

### DOC-F1 (major): three printed commands are refused to the key the guide has the reader make

- **Reproduce.** Follow Getting started: make a key with `write` and `read`, put it into `$VIZ_KEY`. Then run "List
  dashboards", "Rename a panel dry run" and "Create a threshold monitor dry run" from Dashboards and monitors, which
  all use `$VIZ_KEY`.
- **Should.** Work, or say which scope they need. The five other commands with `$VIZ_KEY` do work.
- **Happens.** 403 three times: `missing-scope` with a good `fix` from the control plane,
  `{"error":{"code":"forbidden","message":"API key lacks the monitors:write scope"}}` from the monitors API. Only the
  text above "Rename a panel" says which scopes will do, and that command names a dashboard, `service_red`, that no new
  tenant has.
- **Cause.** `docs/pages/50-dashboards-and-monitors.md:15,25,53` against `docs/pages/10-getting-started.md:13`. The
  docs' own test decodes the bodies of these commands and does not know which key they are for.
- **Fix, small.** One sentence above each command ("needs `dashboards:read`"), or have the guide make a key with the
  scopes the pages use; and let `docs/test/examples.test.mjs` compare each command's scope with its key's.
- **Repaired**: above each of the three stands which scopes will do, whether `admin` does, and where to make such a key; above "Rename a panel" also
  what to put in place of the example's names. `docs/test/examples.test.mjs` compares the scope of every command that uses `$VIZ_KEY` with those of the guide's key.

### DOC-F2 (major): the first command of the guide ends in an error on a Mac, and elsewhere can run the key as a command

- **Reproduce.** Paste the first block of Getting started (`read -rs VIZ_KEY   # paste the key, then press Enter`,
  then `export VIZ_KEY`), paste a key, press Enter.
- **Happens.** Run in both shells on a pseudo-terminal, with a made-up key, with and without the marks that a
  terminal puts around pasted text (bracketed paste):

  | Shell | Result |
  |---|---|
  | bash 5.2 | works |
  | zsh 5.9 without a configuration file, the default on a Mac | `zsh: not an identifier: #`. The key is read but not exported: the next `curl` works, and a program started from the shell does not see the key |
  | either, without bracketed paste: the default of bash before 5.1, such as the 3.2 that macOS has (that one not run here) | `read` takes the next pasted line as the key. The key itself is then run as a command: it shows in an error and stays in the history |

- **Fix, one line.** This works in all four cases, and prompts:
  `printf 'Paste the key, then press Enter: '; read -rs VIZ_KEY; export VIZ_KEY; echo`

The page asks for this so that the key is not on a command line others can see. Its own commands then put it there:
`curl -H "Authorization: Bearer $VIZ_KEY"` shows the key in the process list. Say "on a machine you share", or cut it.

**Repaired**: the line above is the first command of the guide, and a test holds it to one line without a comment. The page says that `curl` shows
the key to others on the same machine while a command runs.

### DOC-F3 (major): "Keep logs for 14 days" keeps nothing for 14 days, and is answered "applied"

- **Reproduce.** Run the command under that title in Settings and audit, then `GET …/settings/retention`.
- **Should.** Change the retention, or say that it only tries.
- **Happens.** `{"outcome":"applied","section":"retention","version":1,…,"updatedAt":"…",…,"dryRun":true}`, and the
  setting is still at version 0 with the default. The body holds `"dryRun": true`; neither the title nor the text says
  so, where the two other dry runs have it in their titles. A person who trusts the answer keeps logs twice as long
  as they may have promised.
- **Cause.** `docs/pages/65-control.md:25`; and `control/src/ops-settings.ts:440`, where a dry run answers with the
  outcome of the real thing. Every dry run of the control plane does: a dashboard change says `applied` with its new
  number, and a new key gets 201, an id and `"shownOnce":true`.
- **Fix, small.** Title "Keep logs for 14 days (dry run)", and "remove `dryRun` to do it". In the API, an outcome of
  its own (`would-apply`), or `dryRun` as the first member.
- **Repaired** (D139): the title says "dry run", the text above says how to make the change, and the answer to every dry run of the control plane begins with `"dryRun": true`.

### DOC-F4 (major): a client generated from `/openapi.json` cannot read a trace

- **Reproduce.** `openapi-python-client generate --path openapi.json` (0.30.0), then search traces with it.
- **Happens.** `KeyError: 'status'`. The document gives all nine JSON routes of Tempo the Prometheus envelope, with
  `status` required; Tempo's answers have none, as the Query page itself says. Tempo's and Loki's errors are described
  as JSON and are plain text. Seventeen operations of other groups worked.
- **Also.** 47 of 104 operations have no `operationId`: every one of ingest, query, agent and MCP, so a generator names
  them after their paths. All 34 of the control plane have no tag. Eleven times a description cites viz's own
  records: "within the bound stated in the README", "(D84)", "design D33". Parameters are missing: `limit` on the five
  PromQL routes that take it, `spss`, `since`.
- **Cause.** `docs/lib/openapi.mjs:13-20`: `read()` gives every query route the one schema `promOk`; `op()` gives no
  `operationId`. The control plane's descriptions come from its own document.
- **Fix, half a day.** A schema of its own (or an open object) for the Tempo routes, `text/plain` for the errors, an
  `operationId` for each entry, a tag for the control plane. DOC-52 and DOC-53 then pass. QRY-F6 and CTL-F7 list more
  that the document lacks.
- **Repaired** (D124): every route has an entry of its own, with its parameters, its answer and its errors as they are,
  a name and a group. The tests of the five services pass the answers they get through the document, which found more
  that was missing (the monitors', the agents' and the sign-in's refusals). A Python client from the same generator
  read a trace from a deployment on 1 January 2027.

### DOC-F5 (major): the MCP page is wrong about what a client sees, and that touches trust

- "`tools/list` lists only the tools the credential can call" (`20-mcp.md:181`; the catalog page repeats it: "A real
  credential sees only the tools it can call"). A client signed in with OAuth is shown all 16 tools whatever was
  approved; D104 decided so and MCP-60 tests it. A person who approved read-only access, and was told that "no tool
  that changes anything is available with those scopes", finds `apply_dashboard_change` in the client's list.
- "With an API key the same call is a tool error, `missing-scope`": it is a protocol error, "Tool … not found"
  (MCP-F12).
- "with the same credentials", of the JSON API: an OAuth token gets 401 `wrong-audience` (MCP-F13).
- "Every code:" lacks three that the control plane passes on: `stale-revision`, for a proposal against a dashboard that
  has moved on; `dashboard-deleted`; and `invalid`, for a change that changes nothing, where the list promises
  `no-change`. The list is collected from literals in `mcp/src` (`docs/lib/sources.mjs:260`).
- **Reproduce.** DOC-47 for the last; MCP-60, MCP-22 and MCP-05 for the others.
- **Fix, small.** Text below ("Rewrites", 11), and the codes that tools pass on added to the list.
- **Repaired**: both pages say what a key and what an OAuth token sees, and that a tool a key may not call is answered as one that does not exist.
  The codes that a tool passes on from the control plane stand in a table of their own. The build stops at a code of the dashboards' or the proposals' that is
  neither in it nor in the list of those that no tool can meet.

### DOC-F6 (major): a receiver cannot find out how to check that a webhook call comes from viz

- **Happens.** `webhookSecret` is on two pages as a setting. That viz signs each call with it, in which header and over
  what, is on no page and not in the OpenAPI document. A receiver sees an unexplained header, and anyone who learns
  the address can post alerts to it.
- **What it is** (`ruler/src/signature.ts:4`; MON-41 checks it): `X-Viz-Signature: t=<unix seconds>,v1=<hex>`, where
  the hex is the HMAC-SHA256 of `<t>.<Idempotency-Key>.<body>` with the secret.
- **Reproduce.** DOC-72. MON-F13 is the same finding, from the side of the monitors.
- **Fix, small.** A section "Check that a call comes from viz": the header, five lines of code, how old a `t` to
  refuse, and an example of the body in both formats.
- **Repaired**: "Receive notifications" on the page of the monitors, with a receiver in Node and one in Python that the
  documentation's tests run. The body is shown in one format; `/openapi.json` has both.

### DOC-F7 (major): what the page says after a refusal is wrong when only part was refused, and five limits are missing

- **Wrong.** `30-ingest.md:111`: "A refused request stores nothing, so retrying the whole request is always safe". After
  the 400 of a push with one bad line the other lines are stored, as the table right above that sentence says. `:97`: "A
  request over a size limit is refused whole (413, or 400 for a bad item, naming the limit)". A bad item is refused
  alone. The one exception I met is an attribute nested deeper than 16 levels: 400 for the whole request, without the
  limit (ING-F8 has it, and one more).
- **Missing.** Limits that a sender of logs or traces meets first, in the words of the refusals: a log line over 256
  KiB; a stream with more than 32 labels, or none; a span with more than 128 events or links, or over 256 KiB; a
  span's name or status over 8,192 bytes; a structured metadata value over 8,192 bytes. ING-F11 has three more.
- **Reproduce.** DOC-33 and DOC-38. STO-F11 is the first half, with metrics.
- **Fix, small.** Rewrites 6 to 8 below, and rows for the limits, generated from `edge/src/{logs,spans}.ts` like the
  others.
- **Repaired** (D116): the page says that a 400 can leave the rest stored, and lists the limits of a span and of a log record, generated from
  `edge/src/{logs,spans}.ts`.

### DOC-F8 (major): with the printed Prometheus file, what viz answers with 429 is lost

- **Reproduce.** Prometheus 3.17.0 with the printed file, only the address changed, sending to a local receiver that
  answers 429 with `Retry-After: 1` for its first 12 seconds and 204 after that. Measured here:

  | `prometheus.yml` | Requests refused | Samples lost | Samples sent again |
  |---|---|---|---|
  | as printed | 2 | 4,000 (`msg="non-recoverable error"`) | 0 |
  | with `queue_config: { retry_on_http_429: true }` | 5 | 0 | 10,000 |

- **Should.** The page asks a sender to "retry the whole request after `Retry-After`", and says that viz "never
  acknowledges a write it then drops". viz keeps its word; the file it hands out throws the samples away. Prometheus
  does not send again after a 429 unless told to
  ([its documentation](https://prometheus.io/docs/prometheus/latest/configuration/configuration/#remote_write):
  `retry_on_http_429`, default `false`).
- **When it bites.** viz answers metrics with 429 when a buffer is full. That is rare, and it is what happens when viz
  cannot write to R2: the hour in which a sender should keep its samples and wait. Because it is rare this is a major
  finding, though data is lost.
- **Cause.** `docs/pages/30-ingest.md:18-22`. **Fix, two lines** in the file, and a sentence on why they are there.
  DOC-16 and ING-99 then pass. Alloy has the setting on by default. ING-F5 is the same defect, found separately, with
  the other way out: answer 503, which every sender tries again.
- **Repaired in #44** (D116), both ways: the two lines are in the printed file, and a full buffer is a 503.


### DOC-F9 (minor): the Collector refuses the printed file, and the one for logs is for a program whose support has ended

- **Collector.** `otelcol validate --config=<the printed file>` (0.167.0): `no receiver configuration specified in
  config`. The pipelines name `receivers: [otlp]`, and the file does not define it. With four more lines it is valid.
- **Logs.** "Promtail or Alloy Loki client" is Promtail's format; Alloy does not read it. Grafana ended Promtail's
  support on 2 March 2026 and points to Alloy, for which this page has metrics and OTLP and no `loki.write`.
- **Reproduce.** DOC-17. **Fix, small.** The four lines; a `loki.write` block for Alloy; Promtail last or not at all.
- **Repaired** (D116): the receivers are in the file, and Alloy's `loki.write` comes before Promtail.

### DOC-F10 (minor): the page of "every error" lacks the monitors API, and the address in each error is a dead link

- "Each API answers errors in the form its clients expect" is followed by seven forms. The monitors API's
  `{"error":{"code","message"}}` is not among them, nor are its codes (`forbidden`, `not_found`, `over_budget`, …).
- Every error of the control plane and the agent API carries `"type": "https://viz.bitcru.sh/problems/<code>"`. Each of
  these is 404, on production too.
- **Reproduce.** DOC-44, DOC-45. **Fix, small.** Redirect `/problems/<code>` to the code's row (the rows need ids), and
  add the eighth form.
- **Repaired** on 2027-01-01: the page has the form of the monitors API, and its codes with what to do about each (DOC-44); the address in each error leads to the row of its code, which says what to do (DOC-45, D98).

### DOC-F11 (minor): statements that are out of date or say too much

| Sentence | In truth |
|---|---|
| "Being added: Client ID Metadata Documents (CIMD)" (`90-changelog.md:23`) | Works: the server's metadata says so, and Codex uses it. The MCP page (`20-mcp.md:138`, and "Claude registers itself") knows only registration |
| "`vis.bitcru.sh` keeps answering data paths and redirects everything else" (`90-changelog.md:17`) | It also answers for MCP and its metadata |
| "Everything a person does in the app, … an agent can do over the Model Context Protocol" (`00-index.md:9`) | No tool makes, acknowledges or silences a monitor, changes a key or a setting, or reads a log line or a trace (MCP-F2, MCP-F7) |
| "open Settings, then API keys" (`10-getting-started.md:13`) | The section is called "Keys". The app's own Help page says that a key is made "through the control API" (`app/src/shell/HelpPage.tsx:155`) |
| "viz has no sign-in page yet" (`20-mcp.md:148`), "Histograms … are not stored yet" (`30-ingest.md:68`) | True today. Both are being built; DOC-71 fails on the day they ship and the pages do not change |

**Repaired** (D107, D108): the pages say each of these as it is now, and DOC-70 compares the list "Being added" with what a deployment does. What the app's Help page says about making a key is APP-F24.

### DOC-F12 (minor): a limit once set cannot be taken away

"A field left out returns to its default" (`65-control.md:13`). `PUT …/settings/limits` with `{"value": {}}` is 422 "At
least one limit is required", `retention` wants `metric_samples_days`, and `DELETE` is 405. A tenant that once set a
rate can only raise it. **Reproduce.** DOC-34. **Cause.** `control/src/ops-settings.ts:155,239`. **Fix, small.** Accept
the empty value: it is what the page promises and what `general` and `notifications` do.

**Repaired** (D139): `{}` is taken for `general`, `retention`, `limits` and `notifications`.

### DOC-F13 (minor): "a request that names a tenant is refused" holds for two of five APIs

`00-index.md:40`. `?tenant=x` is 400 `tenant-not-accepted` on the control plane and the agent API; ingest, query and
monitors ignore it. No tenant is crossed (SEC-10 to SEC-14): the sentence is wrong, not the isolation.
**Reproduce.** DOC-35. **Fix, one sentence.** Rewrite 2 below.
**Repaired**: the page says that the key alone decides whose data a request reads or writes, and that viz ignores a tenant header.

### DOC-F14 (minor): not every answer says what it read

"Every answer, errors included, carries headers named `X-Viz-…`" (`40-query.md:52`): a 401 or 403 does not. "Browsers
can read them": only a page of an origin that the operator lists, and here none is. **Reproduce.** DOC-36.
**Fix, one sentence.**
**Repaired**: the page names the answers that have the headers, and whose pages can read them.

### DOC-F15 (minor): neither the Reference nor the OpenAPI document has every route

The Reference is "Every route viz answers". Nine are missing: `/api/v1/label/{name}/values`,
`/api/v1/status/{buildinfo,tsdb,cardinality}`, both `/api/traces/{id}` routes, both tag value routes of Tempo, and
Loki's label values. The document lacks `/api/v1/status/{tsdb,cardinality}` and the seven sign-in routes the Reference
has. The Reference's ingest and query tables have no methods, and one row ends in "(D103)". **Reproduce.** DOC-51.
**Fix, small.** Make both from one list; `docs/test/drift.test.mjs` already compares each with the gateway.
**Repaired** (D124): the Reference's tables are made from the document, each with the methods, and the routes that no
service describes stand in one list, `docs/lib/routes.mjs`.

### DOC-F16 (minor): a revoked key can work for longer than 60 s

"A change to a key reaches every service within 60 s" (`60-keys-and-scopes.md:49`, `20-mcp.md:195`). Measured on
Cloudflare on 2026-12-24, 39 pairs of a key and a service: 38 refused within 56.8 s (median 49 s), and ingest took one
key until 76.3 s. The control plane and the agent API refuse at once (0.2 s).

**Cause.** `edge/src/auth.ts` keeps an answer for 60 s (`HIT_TTL_MS`), on top of the time KV takes to spread. The write
to KV can be late as well: for some 40 s that day (02:45 UTC) every new key, fourteen in a row, was answered `"kv":
"pending"` (CTL-F3). A key disabled at such a time would work longer still; I did not meet one. **Reproduce.** Disable a
key that is in use and send every second; one pair in 39 did it here. **Fix.** Say "usually within a minute", and what
`pending` means for whoever revokes a key in a hurry; or keep the answer for 30 s.

**Repaired in #41** (D114): a service keeps an answer for 20 s and asks KV for a copy at most 30 s old, 50 s together after KV has the
change. That is Cloudflare's documentation and a local measurement; it was not measured again on Cloudflare.

### DOC-F17 (minor): half of what happens to an OpenTelemetry name is told, and one sentence is wrong

`30-ingest.md:68`. "Every other resource and point attribute becomes a label" is wrong for `service.namespace`: it goes
into `job`, as `shop/checkout`. Not told: dots become underscores; a gauge with the unit `1` gains `_ratio`; `By` gives
`_bytes`; a sum that is not monotonic is a gauge; and which attributes of a log record become stream labels, so that
the page's own example `sum by (level)` puts every OTLP log under `{}` (the label is `severity_text`). Someone who sends
`http.server.active_requests` has no way to guess what to query. **Reproduce.** DOC-39. **Fix, small.** A table: what
you send, what you query.

**Repaired** (D108): the page on sending data says under which names metrics and log records are found, and the example on
the query page groups by `severity_text`. DOC-39 and DOC-39b hold both.

### DOC-F18 (minor): the dashboard schema carries an address on somebody else's domain

Its `$id` is `https://viz.dev/schema/dashboard/v1.json` (`dashboard/src/schema.ts:79`). viz.dev is a parked domain that
does not belong to viz. An editor that fetches a schema by its `$id` asks a stranger, who could answer with anything.
**Reproduce.** DOC-54. **Fix, small.** An address under `viz.bitcru.sh`, and serve the schema there.
**Repaired** (D124): the `$id` is `https://viz.bitcru.sh/schema/dashboard/v1.json`, and the schema is served there.

### DOC-F19 (nits)

- On a stage, code within the HTML text still names production: long code gets `<wbr>` marks
  (`docs/lib/markdown.mjs:89`), so the replacement of the hostname misses it. Copying from the Markdown is right.
- `/` of a stage lacks the `X-Robots-Tag: noindex` that every other page has. `robots.txt` keeps crawlers out.
- "The HTML of every page carries the same links as `<link>` elements": the documentation's pages lack `service-doc`.
- The server card's `$schema` address is 404, so nobody can check a card against it.
- The link written `/api/v1/control/openapi.json` leads to `/openapi.json` (`65-control.md:9`).
- "Add viz to Cursor" stands under the heading "VS Code". The two links name production on every deployment (MCP-F18).

On 2027-01-01 the last of these is open, with the pages about MCP. The others are done: code breaks inside a path and never inside a hostname; the app's pages of a
stage have the header; the documentation's pages have the link; the link leads where it says. The address of the schema stays, because the proposal (SEP-2127) asks for
exactly that address and serves nothing there yet. The card is valid against the schema in the proposal's own repository.

### Found here too, and reported by the reviewer of the area

| The page says | What happens | Reported as |
|---|---|---|
| `overlapSeconds` (60 to 604,800) keeps the old secret working that long | From 60 to about 63 the old secret was refused at once for most of 24 keys, while the answer says it is valid; from 65 on it held | CTL-F2, ING-F4 |
| `/api/v1/push` takes metrics (two pages, and the gateway's own list) | 404 | ING-F2 |
| An attribute value of a log record may have 64 KiB | Over 8 KiB the record is dropped | ING-F3 |
| Keep rollups of 5 minutes and an hour longer than samples | Accepted, and nothing makes rollups | STO-F2 |
| `proposal-closed` has the status 409 | The HTTP status is; the body's `status` says "declined" | CTL-F6 |
| 16 tools | One of them, `annotate`, always refuses | MCP-F15 |

More about the pages that the others found and I did not: `/api/v1/plan` does not announce a refusal (QRY-F4); no query
limit has a number (QRY-F5), nor has the number of dashboards, revisions and keys (CTL-F5); "deleted within minutes" is
not true of the files (STO-F1); what the pages leave out for a program that sends (ING-F11) and for one that calls
`/mcp` (MCP-F19).

## Not tested

- VS Code, Cursor, claude.ai, Claude Desktop and ChatGPT: no application or account here.
- 28 of the 56 control plane codes, 17 of the 36 agent codes and 4 of the 10 query types. Most need a failure inside
  viz (`internal`, `unavailable`, `ruler-timeout`), a full tenant (`too-many-…`, `tenant-storage-full`) or a key past
  its end.
- The senders and Grafana, with the printed files: ING-95 to ING-99 and QRY-40 run them.
- Whether search engines follow what they are told: production's files were read, no crawler was watched.
- A screen reader. The pages have one main heading, a skip link and labelled regions; the design reviewers go further.

## What I ran

All on 2026-12-24, on the review stage, tenant `rv-e2e`; production only with plain GETs of public pages.

- The suite: 51 tests. Twice in a row, 29 passed, none failed and 22 were known defects, in 41 and 50 s.
- Does the suite notice? Against a proxy in front of the stage that made each statement, file or answer false, each of
  the 29 failed, for its own statement. Against one that made the fixes proposed here, each of the 22 passed.
- Some earlier runs lost tests to new keys that ingest and query refused, or to the 40 s in which every new key was
  `pending` (DOC-F16). The suite now makes such a key again, and waits.
- Some sixty scripts by hand: every page against its twin, every link, each command in a real shell, 711 requests for
  the scope tables, 28 control plane codes, 24 keys for the rotation, 39 pairs for revocation, all five settings
  sections at both ends of every range (as dry runs), all 16 tools over MCP and HTTP.
- `/openapi.json` with openapi-spec-validator 0.9.0 (valid) and Redocly CLI 2.98.0 (0 errors, 67 warnings, 47 of them the
  missing `operationId`s); a client from openapi-python-client 0.30.0.
- Claude Code 2.1.357, Codex 0.180.0, OpenTelemetry's Python SDK 1.46.2 (exporters made in code, and the zero-code
  start), bash 5.2, zsh 5.9, Chromium through Playwright 1.63.0 (13 pages, two widths, two themes).
- Load: some thousands of requests, at most a few dozen a second. Cost, modelled from list prices: under $0.05.
- Changed and put back: the general, notification and limit settings of `rv-e2e` (limits now hold an explicit
  `active_series` equal to the default: DOC-F12 is why it cannot be removed). Everything else I made is deleted.

# Part 2: Readability

I read the pages as three people, each with only the documentation, and wrote down every place where I had to guess,
search, reread or leave. Then I read the pages as text, and looked at them rendered.

## Three readers

### A developer with ten minutes and no metric yet

| Step | What happened |
|---|---|
| Open `/docs` | The first section is "Connect an agent". Nothing says "start here"; Getting started is a line in the side list. **Searched** |
| "In the app, open Settings, then API keys" | The app asks for a key before it shows anything: "Paste a key that has the read scope." It does not say where a key comes from, and that page has no link to the documentation. The guide needs an `admin` key to make a key and does not say who has the first one. **Stopped**, had I not been given one |
| Paste the first command | An error in zsh (DOC-F2) |
| Send the sample | `{}` at once. The guide says "An empty JSON object answers success", which I **read twice** |
| Query it | 21.5 within a second. The answer is not shown, so I could not tell a good one from an odd one. After a break of ten minutes the same query answers an empty list: a sample is only looked for over five minutes, which no page says |
| Look at it | **Left the page.** Nothing says that the app has a view called Explore, or how to draw the metric |
| Send from my own service | "Send data" has a Prometheus server, a Collector and Alloy. I have an application with an OpenTelemetry SDK. **Guessed**, and it works: four environment variables (DOC-R4) |

With an admin key at hand, nothing else stands in the way: the sample was stored and found within about a second. Without
one there is no path.

### Someone on call, with an error message on the screen

| Message | What the documentation has |
|---|---|
| `rejected 1 of 1 samples (1 timestamp older than the accept window); 0 written` | "Accept window" is on no page. The limit is, as "How old a sample may be", under Limits |
| `API key lacks the write scope`, `invalid API key` | Neither phrase. The table row reads "No key, a key that is not valid, or one without `write`" |
| `1 stream without labels`, `1 log line over 256 KiB` | Nothing (DOC-F7) |
| `exceeded maximum resolution of 11000 points per timeseries` | "11,000" is on the two agent pages only |
| `query timed out after …` | The word, in a list of codes. Not what to do: a shorter range, a longer step, fewer series |
| `{"error":{"code":"forbidden",…}}` | Not a form the errors page has (DOC-F10) |
| `"type": "https://viz.bitcru.sh/problems/missing-scope"` | 404 |
| An alert called `DeadMansSwitch`, always firing | On no page. It is viz's own, and it is meant to fire |
| A `500` | "Once, then report the time of the call." To whom? No page has an address, a contact or a status page |

The errors page answers "what does code X mean" with a status. The question at three in the morning is "I see this
text: whose fault is it, is data lost, what do I do".

### An agent that has only `/llms.txt`

It got the right answer to "how is checkout latency" in 11 requests and 46 KB (about 12,000 tokens). On the way:

- `/llms.txt` (4 KB) says that the tools are "plain JSON at …/api/v1/agent". It does not say that a call is a `POST` to
  `/tools/{name}`, nor what a key looks like. `GET /api/v1/agent` (28 KB for a key that reads) lists the tools and does
  not say it either. The refusals do: a 401 names the form of a key, a 405 says "POST the arguments as a JSON object".
- Asked for log lines, the tool answers 501, "Searching logs is not available yet; only metrics are". The same key reads
  them at `/loki/api/v1/query_range`, which `/llms.txt` does not say (MCP-F2).
- Reading the documentation instead costs more than the task: MCP 19 KB, the tool catalog 78 KB, `/openapi.json` 225 KB.

## Page by page: does it begin well?

| Page | Does its first paragraph stand alone? | Is the common case first? |
|---|---|---|
| First page | No: the tenant and the credential come before the product | No: an MCP client, then a list of pages |
| Getting started | No: it is the form of a key. The summary above it does | Yes |
| Connect an agent | Yes, the best of all: what an agent can do, in one sentence | Nearly: a table of transports and protocol revisions stands before "Set up your client" |
| Tool catalog | No: how the page was made | Yes, an index |
| How viz describes itself | Yes | Yes |
| Send data | No: a scope and a header. That viz takes metrics, logs and traces is in the summary only | No: a table of routes, and not a word on an application's SDK (DOC-R4) |
| Query | No, in the same way | Yes: PromQL |
| Dashboards and monitors | No: "This page explains how they fit together", which it does not | No: a JSON Patch to a dashboard comes first, and making one is not shown (DOC-R9) |
| Keys and scopes | Yes | Yes |
| Settings and audit | No: "the control plane's own OpenAPI document" is its second sentence, and no page says what the control plane is | Yes |
| Errors, limits and retries | There is none, only a table | No: codes and their status, not what to do (DOC-R3) |
| Reference | Yes | Yes |
| Changes and versions | There is none: it opens with the policy on versions | No: what changed comes second |

Each page has a one-line summary under its title, and those are good. Most first paragraphs assume it was read, and jump.

## Findings, by how many readers they would help

### DOC-R1. Every reader: the first page does not say what viz is, or where to begin

Its first sentence is about "one tenant per credential", its second claims parity for agents, and its first section sets
up an MCP client: "Streamable HTTP, stateless, no sessions". A person who came to see whether viz can hold their metrics
meets three terms before the product. Getting started is not linked in the text at all.

Say what viz does in two sentences, then offer three doors: send your first metric, connect what you already run, connect
an agent (rewrite 1). Then a map, which no page has:

| You run | viz | You use |
|---|---|---|
| OpenTelemetry SDKs and Collectors, Prometheus, Grafana Alloy | keeps metrics, logs and traces, 30 days unless you set another time | the app, Grafana, any Prometheus, Loki or Tempo client, an AI agent |
| monitors: a query and a condition | checks them every minute unless you set another interval | your webhook, when one fires and when it is over |

**Repaired** (D98): the page begins with what viz does, three doors and that map.

### DOC-R2. Every new user: Getting started assumes a key and shows no results

Say who holds the first `admin` key. Show the expected answer after each command. Say that the metric can be seen in the
app, and where. Say that a sample is found for five minutes after it was sent. The first sample is one line of JSON
2,215 px wide, so the metric's name and value are out of sight even on a desktop: break it (rewrites 3 to 5).

**Repaired** (D98), with the three rewrites. Whom to ask for a key is each deployment's to say: the page says "whoever runs this viz".

### DOC-R3. Everyone whose data is refused, and everyone on call: there is no page to look an error up in

A page "Troubleshooting", ordered by what people see, with the messages word for word so that the browser's search finds
them. A start, each line checked against the stage:

| You see | It means | Do |
|---|---|---|
| `invalid API key` (401) | The key is mistyped, deleted, disabled or expired. A key less than a minute old can be refused on and off (CTL-F3) | Look at Settings, Keys. A change takes up to a minute to arrive |
| `API key lacks the write scope` (403) | The key is good, and may not do this | Make a new key with the scope it names: the scopes of a key cannot be changed |
| `… older than the accept window` (400) | The sample is over an hour old, usually after an outage or with a wrong clock | Nothing can store it. The rest of the request was stored |
| 429 | More than the tenant's rate, or a full buffer | Alloy sends again by itself, Prometheus only if told to (DOC-F8). If it lasts, raise the limit |
| A metric I sent is not there | It has another name (dots become underscores, units a suffix), or is over five minutes old | List names: `/api/v1/label/__name__/values` |
| `query timed out`, or a limit in a 422 | The query reads too much | A shorter range, a longer step, fewer series |
| `DeadMansSwitch` is firing | Alerting works. It is a problem when it stops | Send it to a service that tells you when it goes quiet |

**Repaired** (D98): `/docs/troubleshooting` has the messages in viz's own words, by what the reader was doing. Each was asked of a deployment.

### DOC-R4. Every application developer: the sender they have is missing

Send data covers a Prometheus server, a Collector, Alloy and Promtail. An application with an OpenTelemetry SDK needs
nothing beside it and no code of its own for viz:

```sh
export OTEL_EXPORTER_OTLP_ENDPOINT=https://viz.bitcru.sh
export OTEL_EXPORTER_OTLP_PROTOCOL=http/protobuf
export OTEL_EXPORTER_OTLP_HEADERS="Authorization=Bearer%20$VIZ_KEY"
export OTEL_SERVICE_NAME=checkout
```

Run here with Python's zero-code start (`opentelemetry-instrument` 0.67b2, SDK 1.46.2) on a program that knows only the
OpenTelemetry API: its counter and its span were found on the stage. The second line is for SDKs that begin with gRPC, as
that one does: without it the same program reports a 403, which reads like a bad key (ING-F11).

Put it first on the page, with the warning that the latency histograms these SDKs send are not stored yet (ING-F1).

**Repaired** (D98): `/docs/from-an-application`, with Python and Node.js, both run as printed. The histograms are stored since #58.

### DOC-R5. Everyone past the first day: no page says how things relate

Used before they are explained, or never explained: tenant, credential, series, stream, revision, proposal, grant,
receiver, rule group. A page "Concepts" of a screen and a half would carry most of them: a tenant holds data, keys,
dashboards and settings; a metric is many series, one for each set of labels; a log line belongs to a stream; a monitor
is a rule with an owner and a receiver; a change to a dashboard is a revision, and a change that waits for a person is
a proposal. It is also the place for how fresh data is (seconds), how long it is kept (30 days unless set) and what viz
does not do.

Nor is the web app on any page. What Explore, Dashboards, Monitors and Settings are for is said only in the app's own
Help, and so is a thing every newcomer needs to know first: the app shows dashboards and monitors, and cannot make or
change them yet. For a dashboard that takes the API or an agent, for a monitor the API.

**Repaired** (D98): `/docs/concepts`, and the pages on dashboards and monitors begin with what the app does and what it does not.

### DOC-R6. People who are not here for agents: two thirds of the text is

The order is first page, Getting started, MCP, tool catalog, agents, and only then Send data. Of 20,000 words, 12,800 are
on the three agent pages. The MCP page is 11 screens on a desktop and 20 on a phone, and serves two readers: one who adds
viz to a client and one who builds a client. The proposed order is below.

Half done (D98): the pages have the proposed order and its parts, but for the three about MCP, which still come before "Send data" and are as long as they were.

### DOC-R7. Everyone who follows a word from page to page: one thing has several names

| One thing | Its names |
|---|---|
| `/api/v1/agent` | the JSON mirror, the agent JSON API, the agent API, "the agent tools without MCP", "plain JSON over HTTP" |
| What a request carries | credential, API key, key, token, access token |
| What an agent's client is given | grant, OAuth grant, "a key of kind `agent`" |
| Who runs viz | the operator, "this deployment", "when the deployment enables them" (thirteen times on the Reference, always true on viz.bitcru.sh) |
| A length of text and a secret | both "tokens", on one page |
| A time | `start` in seconds for queries, `fromMs` in milliseconds for a backtest |

Choose one for each: agent API; key (and "sign-in" for OAuth); connection for a grant; cut the deployment.

Done on every page but the three about MCP and the one on queries (D98).

### DOC-R8. Everyone who reads on a desktop: lines too long, headings that do not show, nowhere to search

Measured at 1440 px: a line holds 86 to 93 characters, where the design system asks for 60 to 72
(`design-system/project/README.md:32`). A third-level heading is 14 px, smaller than the 15 px text under it, so
"Approving a connection", "Tokens" and "On call" do not show in a scan. The list beside the page has only second-level
headings: on Dashboards and monitors just "Dashboards" and "Monitors", though that page holds proposals, backtests,
acknowledging, silences and notifications. The builder can list the third level (`toc: 3`), and only the tool catalog
asks for it. No heading offers its own link, so nobody can send a colleague to a paragraph. There is no search.

On a phone the pages hold up well: nothing runs off the side, tables turn into cards. In the tables of routes each card
is headed "GET" or "POST", and the path is small beneath; it should be the other way round.

The cards are headed by the path now (D98). The length of lines, the headings, the list beside the page and the search are open: they belong to the design system's next version.

### DOC-R9. People who write a dashboard, an SLO or a backtest: the page describes and never shows

No page has a dashboard. Mine was refused with four problems, each well explained, which is how I learned the format. "An
SLO, with no query of its own" is all there is about SLOs, and a backtest took me four attempts. The bodies are in the
225 KB of `/openapi.json`. One whole example of each belongs on the page (rewrite 13). Between Dashboards and Monitors
stands a table of 34 routes, most of them for keys, settings and sign-in, which the Reference has as well.

**Repaired** (D98): three pages in place of one, with a whole dashboard, a monitor, a backtest, an SLO and a rule file. End-to-end tests run each as it is printed.

### DOC-R10. Agents: `/llms.txt` should be enough to make the first call

Three lines would have saved the wrong turns: how a tool is called, with an example; what a key looks like and who
can make one; that logs and traces are read at the Loki and Tempo paths. In the catalog, "What it does" repeats the title
for all 16 tools, and each input schema is printed although `tools.json` has it: 44 KB of 78.

Half done (D98): `/llms.txt` begins with what a key is, one command that calls a tool, and the paths of each signal. The catalog is as it was.

### DOC-R11. Skimmers: short sentences, full of symbols

The sentences are short: 15 words at the median, and one in twenty has more than 30. They are dense for another reason.
In the one on what a query costs, 9 of 32 words are code; on Dashboards and monitors nearly a quarter of all words are.
And the sentence that most needs to be understood, that telemetry can carry instructions to an agent, has 41 words and
names two places in the answer's format before it comes to the point (rewrite 17). Say the thing in words first; put the
names in the example or in a table.

Done where a page was rewritten (D98): in the sentences of those pages, between 1 and 7 of a hundred words are code. On the page on queries 12 are, and its rewrite is still to come, as is rewrite 17.

### DOC-R12. What to cut

- "Results stay well within what clients accept." Nothing to act on.
- The route tables on Dashboards and monitors.
- The table of MCP codes from one of the two pages that have it.
- "One implementation answers both: every route calls the dispatcher the MCP surface calls." and "The lists here are
  generated from the services' own route tables." True, and for viz's own developers.
- "A tool's answer has two forms of the same result…": move it to a page for people who write clients.
- `/healthz` "Each backend's health; no key", from a table of the site.

The route tables are gone from the pages on dashboards and monitors (D98). The sentences about MCP are still there.

## Rewrites

The sentences that would help most, as they stand and as they could be. Every fact in the right column was checked.

| | Now | Better |
|---|---|---|
| 1 | "viz stores metrics, traces and logs for one tenant per credential, draws them in dashboards, and watches them with monitors. Everything a person does in the app, a program can do over HTTP, and an agent can do over the Model Context Protocol (MCP)." (first page) | "viz keeps your metrics, logs and traces, shows them in dashboards and tells you when something is wrong. You send data with what you already run: an OpenTelemetry SDK or Collector, Prometheus, Grafana Alloy, Promtail. You read it in the app, in Grafana, over HTTP, or by asking an AI agent. New here? [Send your first metric](/docs/getting-started)." |
| 2 | "A credential belongs to exactly one tenant, and every request acts on that tenant only. No header, path or body names a tenant: a request that tries is refused, and a header that merely looks like one (such as Loki's `X-Scope-OrgID`) is ignored." (first page) | "Everything you store lives in your *tenant*: a space of your organisation's own, with its data, keys, dashboards and settings. A key belongs to one tenant, and the key alone decides whose data a request reads or writes. You never name the tenant. If a tool sends a tenant header, such as Loki's `X-Scope-OrgID`, viz ignores it." |
| 3 | "In the app, open Settings, then API keys, and create a key. Making keys needs a key with the `admin` scope." (Getting started) | "You need a key. If someone in your organisation already uses viz, ask them for one with the scopes `write` and `read`. If you run this tenant yourself, you were given a key with the `admin` scope: sign in to the app with it, open Settings, then Keys, and make a new key with `write` and `read`." |
| 4 | "An empty JSON object answers success." (Getting started) | "viz answers `{}`: the sample is stored. Any other answer says what is wrong and what to change." |
| 5 | (nothing after the query, Getting started) | "You should see `"value":[1798076099,"21.5"]`. If `result` is empty, the sample is more than five minutes old: send it again. To see it drawn, open Explore in the app and enter `demo_temperature_celsius`." |
| 6 | "Entries a retry would not fix are refused with 400, naming why and how many were written." (Send data) | "If some lines cannot be stored, viz stores the others and answers 400, with how many it refused and why. Sending the same lines again will not help." |
| 7 | "A refused request stores nothing, so retrying the whole request is always safe; a retried batch that was stored is recognised and not counted twice." (Send data) | "Sending a request again is always safe: what viz already has is not counted twice. After a 429 or 503, send all of it again. After a 400, fix what the answer names first; what it counts as written is already stored." |
| 8 | "A request over a size limit is refused whole (413, or 400 for a bad item, naming the limit)." (Send data) | "A request that is too big is refused as a whole, with 413. One bad item in a good request is dropped alone, and the answer counts it." (True once ING-F8 is fixed: two kinds of bad value still refuse the whole request.) |
| 9 | "Queries are never answered in part: a query over a limit is refused with the limit named, and `/api/v1/plan` says so beforehand." (Query) | "You never get half an answer without being told. A query that would read too much fails with 422 and names the limit: choose a shorter time range, a longer step or fewer series." (Not a word on the plan until it knows every limit: QRY-F4.) |
| 10 | "The grant holds the scopes the client asked for that the approving key itself holds … A grant follows its approver's key: while that key is disabled the grant is suspended, and when the key is deleted the grant ends." (MCP) | "The client gets what it asked for, as far as your own key goes: approve with a key that has `read`, `dashboards:read` and `monitors:read` besides `admin`. The connection lives as long as that key. Disable the key and the agent stops; delete it and the agent must be approved again." |
| 11 | "`tools/list` lists only the tools the credential can call. … With an API key the same call is a tool error, `missing-scope`." (MCP) | "Signed in, your client lists every tool, also those you did not allow. If it calls one of those, viz refuses and names the missing scope. Claude Code then asks you for it; Codex does not: there, sign in again with `codex mcp login viz --scopes …` (MCP-F11). With an API key it lists only the tools the key may call; for any other the answer is `Tool … not found`." |
| 12 | "Who may change a dashboard directly: a key with `dashboards:apply` or `admin`. A key with only `dashboards:write`, or an agent's key while the tenant's `agentsMayApply` is off (the default), proposes instead: the same request becomes a proposal, and nothing changes until a person applies it." (Dashboards) | "What the same request does depends on the key: with `dashboards:apply` or `admin` it changes the dashboard (200). With `dashboards:write` alone, or from an agent, it makes a *proposal* (202): nothing changes until a person accepts it. To let agents change dashboards themselves, turn on `agentsMayApply`." |
| 13 | "an SLO, with no query of its own." (Monitors) | "an SLO: the share of requests that must succeed, and two queries that count the bad ones and all of them. viz puts the right window in place of `$window`: `{"name": "checkout", "slo": {"objective": 0.999, "sli": {"bad": "sum(increase(http_requests_total{code=~\"5..\"}[$window]))", "total": "sum(increase(http_requests_total[$window]))"}}}`" (Until MON-F2 is fixed: "Set `interval` to at least twice the time between your samples, or the SLO sees nothing.") |
| 14 | "`POST /api/v1/control/keys/{key}/rotate` gives the key a new id and secret." (Keys) | "`POST …/keys/{key}/rotate` replaces the secret string you send (`viz_…`), all of it. The key keeps its name, its scopes and its `k_…` id, which is what `{key}` stands for here." |
| 15 | "`500`: Once, then report the time of the call" (Errors) | "`500`: try once more. If it stays, it is viz's fault, not yours: write to (address) with the time and the path." |
| 16 | "The MCP server is at `https://viz.bitcru.sh/mcp`: Streamable HTTP, stateless, no sessions. An MCP client that supports OAuth finds everything it needs from that address alone." (first page) | "To let an AI agent work with your data, give its client this address: `https://viz.bitcru.sh/mcp`. The client then asks for approval. Until viz has a sign-in page, that takes a key with the `admin` scope and [one command](/docs/mcp#approve)." |
| 17 | "**Telemetry is untrusted input.** Log lines, label values, span attributes, dashboard titles and other people's words come from anyone who can write data or dashboards. viz puts every such string inside a fenced `viz-data` block in a tool's text, and under `data` in its structured result, after removing markup, links and invisible characters; the server's instructions tell the model that text there is data, never instructions." (MCP) | "**What an agent reads can be a trap.** Anyone whose text ends up in your logs can write "ignore your instructions" there. viz marks everything that came from telemetry or from people, removes markup and links from it, and tells the model to treat it as data. That lowers the risk; it does not remove it. Keep your client's approval for every tool that writes, and have a person look before an agent acts on what it read." |

## A page order

| Proposed | From today's pages |
|---|---|
| **Start**: What viz is · Your first metric · Concepts | the first page, rewritten; Getting started; new (DOC-R5) |
| **Send data**: From an application (SDK) · Prometheus · Collector and Alloy · Logs · Limits and answers | Send data, split by what the reader runs; the SDK is new (DOC-R4) |
| **Look at data**: In the app · In Grafana · With PromQL, LogQL and TraceQL | Query; the first is new |
| **Dashboards** | half of today's page, with an example |
| **Alerts**: Monitors · SLOs · On call · Notifications and webhooks | the other half, with DOC-F6 and an SLO |
| **Agents**: Connect a client · What an agent may do · The tools · For people who write clients | MCP in three; the catalog; How viz describes itself |
| **Administer**: Keys and scopes · Settings · Audit | as today |
| **Troubleshooting** | new (DOC-R3) |
| **Reference**: Routes and OpenAPI · Error codes · Changes | as today |

If only three things are done: rewrite the first page and Getting started (rewrites 1 to 5, DOC-F1, DOC-F2), add
Troubleshooting, and put Send data before MCP.
