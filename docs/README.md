# docs: the public documentation and the agents' way in (D98)

viz's documentation is public at `https://viz.bitcru.sh/docs`, needs no key and no script, and is written for two readers:
a person setting viz up, and an agent that has been given the URL and must find the MCP server, its scopes and its tools on
its own. Everything here is generated into one file, `site.json`, which viz-gateway bundles and serves
(`deploy/gateway/src/site.ts`). The paths it may use are a contract (`contracts/site.json`).

## What is served

| Path | Content type | What it is |
|---|---|---|
| `/docs`, `/docs/<page>` (18 pages, and one address whose text has moved) | `text/html; charset=utf-8` | The pages, styled only by the design system (Docs component), one stylesheet and one deferred script |
| `/docs.md`, `/docs/<page>.md` | `text/markdown; charset=utf-8` | Each page as Markdown (the source with generated tables filled in), `Link: rel="canonical"` to the page |
| `/` and `/docs/*` with `Accept: text/markdown` | `text/markdown` | The Markdown twin (`/` answers `/index.md`), with `Vary: Accept` and `Content-Location` |
| `/index.md` | `text/markdown` | What viz is and how to make a first call, for an agent given only the origin |
| `/llms.txt` | `text/markdown` | llmstxt.org form: a summary that names the MCP endpoint, how to make a first call, then every page and the machine-readable files. No `llms-full.txt` |
| `/openapi.json` | `application/json` | OpenAPI 3.1 of every HTTP API: control's and the ruler's own documents unchanged, plus every other route from `lib/routes.mjs` (D124) |
| `/docs/mcp/tools.json` | `application/json` | The MCP server's own `tools/list` answer, with each tool's scopes and an example |
| `/schema/dashboard/v1.json`, `/schema/dashboard/v1/<Part>.json` | `application/schema+json` | The JSON Schema of a dashboard and of each part `get_schema` can name, each at the address its own `$id` gives |
| `/mcp/server-card` | `application/mcp-server-card+json` | The MCP server card (SEP-2127), experimental |
| `/.well-known/api-catalog` | `application/linkset+json` (RFC 9727 profile) | The API catalog, linking the OpenAPI document, the docs and the MCP endpoint |
| `/robots.txt`, `/sitemap.xml` | `text/plain`, `application/xml` | Crawlers may read the docs and the files above, not the API or the app; `Content-Signal: search=yes, ai-input=yes, ai-train=no` (the owner's decision, D98) |
| `/docs/assets/…` | CSS, JS, WOFF2 | Content-hashed, `immutable` for a year; the fonts' OFL licence texts beside them |

The pages, by the parts that `/llms.txt` names: **Start** (what viz is, Getting started, Concepts), **Connect an agent** (MCP, its tool catalog, how viz
describes itself), **Send data** (from an application, from a sender), **Look at data** (queries), **Dashboards and alerts** (dashboards, monitors,
notifications), **Administer** (keys, settings and audit), **When something is wrong** (troubleshooting, error codes and limits), **Reference**, and the changelog.
A page's `group` is its part, and `order` its place. `/docs/dashboards-and-monitors` was split into three: it stays at its address, leads on from each of its old
headings, and is in no list (`moved: yes`).

Headers by kind are in `site.ts`. Pages: `Content-Security-Policy: default-src 'none'; style-src 'self'; font-src 'self';
script-src 'self'; img-src 'self'; connect-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
`X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, and a `Link` header with the Markdown twin, `describedby`
(`/llms.txt`), `service-doc` (`/docs/mcp`), `service-desc` (`/openapi.json`) and `api-catalog`. Markdown, JSON and the card
carry `Access-Control-Allow-Origin: *`, and `OPTIONS` on them is a CORS preflight (204, `GET, HEAD`, and `Content-Type,
If-None-Match, Accept` allowed). Every file that is not a page carries `Content-Security-Policy: default-src 'none';
frame-ancestors 'none'; sandbox`. Every file has a strong `ETag` and answers `If-None-Match` with 304; only GET and HEAD are
served (405 otherwise); `/docs/x/` answers 308 to `/docs/x`. An answer chosen by `Accept` is `Cache-Control: private`. When the
gateway's public URL is not `https://viz.bitcru.sh` (a stage), the origin in every body is replaced and the ETag recomputed,
except in `rel="canonical"`; robots.txt there disallows everything and every answer carries `X-Robots-Tag: noindex`.

A path under `/docs/` that is not a page, asked by a client that prefers `text/html`, gets a 404 page with the contents and
the asked path (escaped) as its sub ("`/docs/errors` is not a page."); its ways forward are a list of standalone links, the
nearest page by its title when one is close ("Error codes and limits"), then "Overview" (`site.notFound` in `site.json`,
with the pages' titles, filled by the gateway). Any
other client gets the gateway's JSON 404, as for every unknown path.

The app's own document (`app/index.html`) carries the same discovery: `<link>` elements to `/index.md`, `/llms.txt`,
`/docs/mcp`, `/openapi.json` and the catalog, the same `Link` header (`app/serve.json`), and a `<noscript>` naming the docs and
`/mcp`. The Help page has a Documentation section with links to `/docs`, `/docs/mcp` and `/docs/reference`.

## How it is generated

`npm run build` (`build.mjs`) reads:

- `pages/*.md`, `home.md` (the beginning of `/index.md`) and `first-call.md` (how to make a first call, in `/index.md` and `/llms.txt` both), written here for
  viz (no text from Grafana, Prometheus or any other project's docs);
- the code they describe (`lib/sources.mjs`): control's and the ruler's route tables, scopes and OpenAPI documents, mcp's
  registry, OAuth constants, rate limits and REST mirror, the gateway's `routeOf` and path tables, the limits in
  `contracts/limits.mjs` and control's settings ranges, and the error codes each service raises (scanned from its source);
- the limits of a request, a span, a log record and their attributes in `edge/src/{limits,spans,logs,otel}.ts`;
- **the MCP server itself**: `liveMcp()` runs `serveMcp` from `mcp/src` in this process with a credential that holds every
  scope the MCP surface honours, and asks it `initialize` (each protocol revision it accepts, including `server/discover` for
  2026-07-28), `tools/list`, `resources/list`, `resources/templates/list` and `prompts/list`. The tool catalog, its titles,
  annotations, input schemas and descriptions are that answer, not a copy;
- the design system's CSS (`design-system/tools/css.mjs`) and fonts, hashed into `/docs/assets/`.

`/openapi.json` is made by `lib/openapi.mjs` from three parts: `control/openapi.json`, `ruler/openapi.json`, and `lib/routes.mjs`, the one list of
the routes that no service describes itself (ingest, query, the agent API, `/mcp`, the sign-in, `/healthz`), each with its parameters, its scope, its
answers and its refusals. The route tables on the pages are read back from the finished document. The build stops at an operation without a name of
its own, a group or a one-line summary, at a path that two parts describe, and at a description that cites viz's own records.

A page names a generated table as `{{block:name}}` and a number as `{{n:path.to.fact}}` (also `bytes`, `duration`, `seconds`,
and `codes` for a list of names: "every tool except {{codes:mcp.writeTools}} only reads" is the registry's `readOnly` flag,
not a list typed here).
A table of limits needs words for every limit the code has and no more (`described()` in `lib/generate.mjs`): a limit added to
the code without words, or words for one the code dropped, stops the build. A name that leads nowhere stops it too.

The Markdown renderer (`lib/markdown.mjs`) is written here, has no dependency, escapes every character of text, renders only
the subset the pages use into design-system classes, and refuses anything else (a link that is not absolute, a path or a
fragment; duplicate heading ids; a `###` before any `##`; a numbered list that does not count from 1, which is a sentence that begins with a status; front
matter it cannot read). A link to a page whose text has moved, and one to a page of the app that does not exist, stop the build too.

`npm run check` fails when `site.json` is not what the sources build now. Run `npm run build` and commit `site.json` after
changing a page, or any code the docs describe (CI runs the test that does the same comparison).

## How the examples are checked

Twice: here, through the code that would receive it, and on a deployment, as it is printed.

**On a deployment**, the end-to-end suite `docs` takes the commands from the pages that the deployment serves and runs them in a shell: Getting started (DOC-20,
DOC-21), the one in `/llms.txt` (DOC-15), dashboards, monitors and notifications, one after the other as a reader would (DOC-24, DOC-24b, DOC-24c), agents (DOC-27), and that
each command works with the key that the text above it names (DOC-22). `ingest-senders` starts the senders with the printed files.

**Here** (`test/examples.test.mjs`):

- each `curl` block is marked `check=curl`; the test parses the command, requires a path the gateway routes (or a site file),
  a method that route accepts and a scope that exists, and sends the body through the receiving code: OTLP JSON through
  edge's decoder and collector, Loki pushes through the log decoder, Remote Write is not in a curl example; control request
  bodies are parsed as JSON and checked against the route's fields; monitors go through `backtest_monitor`'s input schema;
- the files for senders on Send data are held to two things that went wrong with them: Prometheus is told to send again after a 429, and every part
  that a pipeline of the Collector names is in the file. That the released programs take the files is tried by hand (`design-system/reviews/send-data/README.md`);
- every PromQL expression (in `query=` parameters, request bodies, tool examples and `promql` blocks) goes through viz's
  own PromQL parser (`mcp/src/promql.ts`); `json` blocks must parse;
- `examples/tools.json` holds one example per tool, each validated against the live input schema; an example for a tool the
  server does not have fails the test. A tool without an example is listed without one, and the test "every tool has an
  example" is then reported as `todo` rather than failing, so a tool added or split in `mcp/` does not stop the build: the
  catalog, its schema and its scopes are generated, and only the example waits to be written.

## What is checked (drift)

`test/drift.test.mjs`, against the built `site.json` and the live MCP server:

- every route of control, the ruler, the MCP REST mirror and the gateway (ingest, query, Tempo, Loki, `/mcp`, OAuth) is
  named on some page, and all of them on the Reference page; every API path a page names is one the gateway routes or the site serves (`/api/v1/query_exemplars`
  and `/api/v1/targets` are named only as not supported, and the test fails when either becomes routed);
- every tool has a catalog entry; every `snake_case` code span is a tool, an argument, a field the code defines or one of a
  short list of other words; every `x:y` span is a scope and every scope is explained; every `kebab-case` span is an error
  code, a prompt or one of a short list of words; every error code the services raise is listed;
- the address that an error gives as its `type` leads to the row of its code, for every code of the control plane and the agents' tools
  (`problems` in `site.json`, `contracts/site.json`);
- the numbers in the limit and rate-limit tables, the default scopes and the protocol revisions are the code's;
- the server card and `tools.json` name the live endpoint, revisions, tools and annotations.

`test/openapi.test.mjs` holds `/openapi.json` to the code and the pages to `/openapi.json`: control's and the ruler's documents path for path; an
operation for every path that the gateway or the agent API routes and for none else; the scopes the services ask for; the statuses of ingest; `/healthz`
as `contracts/health.ts` has it; what the build stops at; and the tables of the Reference and the Query page, row by row.

Whether an answer is as the document says is held where answers are made. `test/document.mjs` compares one exchange with the document, and the
helpers that send the requests of the tests in `query/`, `edge/`, `mcp/`, `ruler/` and `control/` (its OAuth part; the rest has done so with its own document since D139) pass what they
get through it. `query/test/routes.test.ts` sends every parameter of the list to every query path and sees which ones it reads. On a deployment the
suites `query` (QRY-43) and `docs` (DOC-51 to DOC-54) do the same (`e2e/README.md`).

`test/render.test.mjs`: escaping, the refusals above, the generated-block checks, freshness of `site.json`, and that every
page has one stylesheet, one deferred script, no inline style, script or handler, and only `vz-` classes.

The gateway's serving is tested in `deploy/gateway/test/site.test.ts` (paths, headers, negotiation, 304/405/308, origin
substitution, that no site path is routed to a backend and the app may not claim one). `deploy/smoke.mjs` checks the
deployed site after every deploy (step 5).

## After a change in the code the docs describe

Run `npm run build` and commit `site.json`. What is generated follows by itself: the tool catalog, its index and `tools.json`
(from `tools/list`), the scopes, the route tables, the limits, the error codes, the sign-in paths and the list of tools that
write. What does not follow, and fails until a person writes it:

- **Words for a new limit or scope.**
- **A new route, parameter, answer or refusal of ingest, query, the agent API, `/mcp` or the sign-in**: its entry in `lib/routes.mjs`. A route
  without one fails `openapi.test.mjs`, and an answer that is not described fails the test of the service that got it. One of the control plane or the
  monitors belongs in that service's own document.
- **Words for a new code of the monitors API** (`MONITOR_CODES` in `lib/generate.mjs`): its table says what to do about each code that `ruler/src/http.ts`
  and the routes behind it answer. A code without words stops the build, and so do words for a code that is gone.
- **A new code of the control plane that a tool may pass on.** `PASSED_ON` in `lib/generate.mjs` lists those an agent can meet, `NO_TOOL_MEETS` the others with the
  reason; a code in neither list, or in one of them and gone from the code, stops the build.
- **The scopes named above a command.** `examples.test.mjs` takes the command's route and method, and holds the sentence above it against the scopes the service asks for.
- **An example for a tool that no longer exists** (`examples/tools.json`) fails `examples.test.mjs`; a tool with no example
  is a `todo`, not a failure.
- **Prose that names a tool, argument or mode.** `drift.test.mjs` fails on a code span that is no longer a tool or argument,
  but it cannot rewrite the sentence.

The bare `/.well-known/oauth-protected-resource` stays in the gateway's `MCP_OAUTH_PATHS`, so that mcp's 404 naming the path form (D103) reaches the
client. It is in no table and not in `/openapi.json` (`NOT_SERVED` in `lib/routes.mjs`).

## Verification

All of it on 2027-01-01, measured here unless it says otherwise.

| What | Command | Result |
|---|---|---|
| The pages, the generator and the examples | `node deploy/ci/component.mjs docs --setup`, once; `cd docs && npm test` (needs `python3`, for the two receivers of a webhook that the page prints) | 59 of 59 pass |
| `site.json` is what the sources build | `cd docs && npm run check` | current |
| The gateway serves it as said | `cd deploy && npx vitest run` | 444 of 444 pass |
| The deploy's check of the site, and that every mutant applies | `cd deploy && node --test 'test/*.test.mjs'` | 505 of 505 pass |
| The commands as they are printed, and what the pages promise | `node e2e/run.mjs --only docs` against a stage on Cloudflare, with these pages served in front of it | 56 of 56 pass. The senders with the printed files (`--only ingest-senders`): 5 of 5 |
| `/openapi.json`, by what viz did not write | `redocly lint`; `openapi-typescript` with `tsc --strict`; a client from `openapi-python-client`, 24 calls to a stage | valid, with nine warnings; compiles; each answer read into its class. That generator leaves out the two Remote Write operations and the protobuf bodies |

The nine warnings: four paths that a parameter could stand for, three operations without an error, two nullable types that it wants written otherwise. How the pages look was
reviewed by people who did not write them: `public-docs/`, `docs-first-steps/`, `docs-by-task/`, `notifications-docs/`, `send-data/`, `log-charts-page/` and `error-addresses/` under `design-system/reviews/`.

## Mutants

A mutant breaks one line on purpose, and a test must fail (`AGENTS.md`). Three harnesses, each on a copy of the tree outside git. One that changes a page or the
generator builds `site.json` again in the copy, so that the check of its freshness is not what catches it (but for D11, which is about that). `deploy/test/mutants-check.test.mjs`
fails when the text that a mutant changes is no longer there.

**`docs/scripts/mutants.mjs`** (`npm run mutants`): 113, all killed on 2027-01-01, those up to D127 on GitHub's runners.

| Mutants | What they break |
|---|---|
| D1 to D15, D28 | A route, tool, scope, limit or code that no page has, or that a page has and the code does not; an example that the service would refuse; a page that is not built again |
| D16 to D27, D29 to D31, D37, D123, D124, D128, D130, D133 | How text is drawn: folded code, numbers and lists in sentences and tables, where a long name may break, emphasis, numbered lists, the heading that an address names, the 404 page, the Copy buttons |
| D32 to D36, D40, D41, D51 to D53, D119, D122 | Notifications and SLOs: the two receivers, the printed message, the settings, the times and severities, the route for `DeadMansSwitch` |
| D38, D39, D110 to D115, D121 | Links: from the app, to a page that has moved, from each of its old headings, to a dashboard that the page did not make |
| D42 to D50, D54, D55, D129, D131, D132 | An example without a title, the scope named above a command, the guide's key, what Python needs for a metric that an example asks for, a command that confirms what it would delete, a code of the monitors' or the query API without words or in no list |
| D56 to D62 | Send data: a sender's file without a line that it needs, a path or a limit without words, how a tenant's limit is divided |
| D63 to D66, D77 to D92 | `/openapi.json` and the route tables: a method, a scope, a field or a parameter that is missing or too many; a check that passes whatever it finds |
| D70 to D76 | The address in an error: a code without words, two rows with one id, every address to one row |
| D116 to D118, D120 | Dashboards and monitors: a revision that the dashboard never had, a field that the API does not know, a template of Prometheus in a page |
| D125 to D127 | A message that Troubleshooting quotes and viz does not write; the links in a page's HTML |

Five survived their first run. Four have a test since: D5 (a route of the control plane that is none), D6 and D7 (the Reference, and the order of building and testing) and D86 (a query's
parameters in the address and in the body). The fifth, D125 (a quoted message), changed a page without building `site.json`, which the test reads; the mutant builds it now.

**`deploy/gateway/scripts/mutants.mjs`**, `site …`: how the gateway serves the pages. Negotiation, `Vary`, the policies and tags, the 404 page, the preflight, robots.txt and `noindex`
on a stage, the address of an error. 35, all killed on 2027-01-01, on GitHub's runners.

**`deploy/scripts/mutants-app.mjs`**, `docs …` and S1 to S9: what the deploy's smoke test asks of the site. All killed on 2026-12-10; S9 (`--no-docs` ignored) only after a test was added that runs
the command line.

## Not implemented

- Search. Pages are short and linked from one contents list; a reader searches with the browser.
- Versioned docs. The docs describe what `main` serves; the changelog says what changed and when.
- A page per tool. The catalog is one page with an anchor per tool (`/docs/mcp/tools#query`).
- `/.well-known/mcp*`, registry metadata, `ai-plugin.json`, `ai.txt`, an ARD or AI catalog, and Cloudflare's HTML-to-Markdown
  conversion: not built (the research findings and the owner, D98). The MCP Registry listing comes after launch.
- `llms-full.txt`: not built; an agent fetches `/llms.txt` and then the pages it needs, each as Markdown.
- A deploy does not run the examples: `deploy/smoke.mjs` checks the site's shape and the MCP challenge. The end-to-end suites run them, on a stage.
- A list of the headings below the second level beside the page, and a link at each heading: with the design system's next version.
- Images. Nothing in the docs is a picture; the app's screens are described in words.

## Risks

- **Bundle size.** `site.json` is about 1.6 MB (350 KB gzipped) and is bundled into viz-gateway; `/openapi.json` (350 KB, 44 KB gzipped) and the fonts (129 KB as
  WOFF2, about 172 KB as base64) are the largest parts. The Worker size limit is far above this; startup
  parses the JSON once per isolate. If the docs grow by an order of magnitude, serve them from static assets instead (D98,
  "would change if").
- **The zone's robots.txt preamble.** On 2026-12-10 production's `/robots.txt` (before this change was deployed) was 1,248
  bytes of Cloudflare's "content signals" comment block and nothing else: the zone appears to prepend a managed block to what
  the origin answers (measured on Cloudflare by the coordinator; which setting does it is not verified). Comments do not change
  a robots.txt's meaning, and `site.test.ts` holds that ours keeps its fields behind such a block; no test or smoke check
  requires the body to start with our first line. If the zone ever replaces the file instead, our `Sitemap:` and disallows are
  lost (`deploy/README.md`, "The public docs").
- **The server card is experimental** (SEP-2127): its format may change; it is generated, so a change is one edit in
  `build.mjs`.
- **The live introspection runs mcp's source in Node**, through `lib/hooks.mjs` (type stripping, and only
  `@modelcontextprotocol/server` as a bare import). A change in mcp/ that needs another package, or a Workers-only API at module
  load, stops the docs build until `hooks.mjs` allows it.
- An OAuth client is approved on a page of the app or, from a terminal, through the API (D107); the docs say both. Email notifications are
  stored but not sent; the docs say so. Both are facts of today, and the drift tests cannot see prose that becomes untrue.

## Licensing

All text, the renderer and the generator are written here (Apache-2.0). The fonts are the design system's (SIL OFL 1.1),
served with their licence texts beside them at `/docs/assets/fonts/OFL-*.txt` (`THIRD_PARTY.md`). No text was copied from Grafana, Prometheus, Tempo, Loki or the MCP
specification; protocol names and field names are cited as facts.
