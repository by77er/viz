# docs: the public documentation and the agents' way in (D98)

viz's documentation is public at `https://viz.bitcru.sh/docs`, needs no key and no script, and is written for two readers:
a person setting viz up, and an agent that has been given the URL and must find the MCP server, its scopes and its tools on
its own. Everything here is generated into one file, `site.json`, which viz-gateway bundles and serves
(`deploy/gateway/src/site.ts`). The paths it may use are a contract (`contracts/site.json`).

## What is served

| Path | Content type | What it is |
|---|---|---|
| `/docs`, `/docs/<page>` (13 pages) | `text/html; charset=utf-8` | The pages, styled only by the design system (Docs component), one stylesheet and one deferred script |
| `/docs.md`, `/docs/<page>.md` | `text/markdown; charset=utf-8` | Each page as Markdown (the source with generated tables filled in), `Link: rel="canonical"` to the page |
| `/` and `/docs/*` with `Accept: text/markdown` | `text/markdown` | The Markdown twin (`/` answers `/index.md`), with `Vary: Accept` and `Content-Location` |
| `/index.md` | `text/markdown` | What viz is and where to start, for an agent given only the origin |
| `/llms.txt` | `text/markdown` | llmstxt.org form: a summary that names the MCP endpoint, then every page and the machine-readable files. No `llms-full.txt` |
| `/openapi.json` | `application/json` | OpenAPI 3.1 of every HTTP API: control's and the ruler's own documents unchanged, plus every other route from `lib/routes.mjs` (D124) |
| `/docs/mcp/tools.json` | `application/json` | The MCP server's own `tools/list` answer, with each tool's scopes and an example |
| `/schema/dashboard/v1.json`, `/schema/dashboard/v1/<Part>.json` | `application/schema+json` | The JSON Schema of a dashboard and of each part `get_schema` can name, each at the address its own `$id` gives |
| `/mcp/server-card` | `application/mcp-server-card+json` | The MCP server card (SEP-2127), experimental |
| `/.well-known/api-catalog` | `application/linkset+json` (RFC 9727 profile) | The API catalog, linking the OpenAPI document, the docs and the MCP endpoint |
| `/robots.txt`, `/sitemap.xml` | `text/plain`, `application/xml` | Crawlers may read the docs and the files above, not the API or the app; `Content-Signal: search=yes, ai-input=yes, ai-train=no` (the owner's decision, D98) |
| `/docs/assets/…` | CSS, JS, WOFF2 | Content-hashed, `immutable` for a year; the fonts' OFL licence texts beside them |

Pages: overview, getting started, MCP, the MCP tool catalog, agents (discovery), ingest, query, dashboards and monitors, keys
and scopes, control and settings, errors and limits, reference (every route), changelog.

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
nearest page by its title when one is close ("Errors, limits and retries"), then "Overview" (`site.notFound` in `site.json`,
with the pages' titles, filled by the gateway). Any
other client gets the gateway's JSON 404, as for every unknown path.

The app's own document (`app/index.html`) carries the same discovery: `<link>` elements to `/index.md`, `/llms.txt`,
`/docs/mcp`, `/openapi.json` and the catalog, the same `Link` header (`app/serve.json`), and a `<noscript>` naming the docs and
`/mcp`. The Help page has a Documentation section with links to `/docs`, `/docs/mcp` and `/docs/reference`.

## How it is generated

`npm run build` (`build.mjs`) reads:

- `pages/*.md` and `home.md`, written here for viz (no text from Grafana, Prometheus or any other project's docs);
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
fragment; duplicate heading ids; a `###` before any `##`; front matter it cannot read).

`npm run check` fails when `site.json` is not what the sources build now. Run `npm run build` and commit `site.json` after
changing a page, or any code the docs describe (CI runs the test that does the same comparison).

## How the examples are checked

Every example on the pages is run through the code that would receive it (`test/examples.test.mjs`):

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

Run on 2026-12-10, Node 22.23, this checkout (measured here), after the revision for design review 2 of D98. Each vitest run
had a module cache of its own:

- `cd docs && npm test`: 24 tests, 24 pass, 0 todo (every tool has an example today). 25 of 25 since 2026-12-31: which statuses
  `/openapi.json` gives each ingest path (D116). 26 of 26 since 2027-01-01: the labels of a log stream (D108). 28 of 28 later that day: the
  app's links into these pages, and what `/healthz` shows (D120). 34 of 34 the same day, with the notifications (D112): the two webhook
  receivers on the page of the monitors are run (this needs `python3`), the message shown there has the fields of one that viz sends, and the
  notifier's settings on that page go through its own code, as do those for `DeadMansSwitch`; the times and the severities the page names are the
  code's; and every example has a title, which the end-to-end
  test that compares a page with its Markdown found missing on a stage. 36 of 36 the same day, with Send data (D116): how the page says a tenant's limits are
  divided, and that its configuration files are whole. 39 of 39 the same day, with the first steps: the scopes named above a command, the key of Getting
  started and its one line, and the codes of the monitors API. 41 of 41 the same day, with the address of an error: it leads to the row of its code.
  51 of 51 the same day, with the rows of a long metadata value (D116) and `/openapi.json` as the one description of every route (D124). Generated from it that day and read by what viz did not write:
  `redocly lint` finds it valid (nine warnings: four paths that a parameter could stand for, three operations without an error, two nullable types written as it does not like), `openapi-typescript` and
  `tsc --strict` take it, and a client from `openapi-python-client` made 24 calls of the query, trace, log and agent APIs to a stage, each answer read into its class.
  It leaves out the two Remote Write operations and the protobuf bodies, for which it has no support.
- `cd docs && npm run check`: `docs/site.json is current`.
- `cd deploy && npx vitest run`: 7 files, 418 tests pass (the gateway's site tests include the security review's S2 to S6 and
  the 404).
- `cd deploy && node --test 'test/*.test.mjs'`: 244 pass, including `mutants-check.test.mjs` (every mutant of the three
  harnesses applies).
- `cd deploy && npx tsc --noEmit`: exit 0.
- `cd app`: `tsc --noEmit` exit 0; vitest 297 pass.
- `cd design-system && npm test`: 148 pass, 60 skipped (the slow set, `VIZ_SLOW`). `tools/check.mjs` over the changed files:
  890/890, 0 literals, 31 previews with 0 failures; `check:app`: 776/776, 0 literals. `tools/audit.mjs --quick` (every preview, the reference,
  the fixture and the compositions; 4 configurations): 127 findings, every one the system's folded-row "Actions…" button
  under its key link's hit area (Table, the reference, the folded-list composition), which origin/main has too (35 on the
  Table preview alone): not from this change, recorded in `design-system/reviews/public-docs/README.md`. The same audit on
  this branch before review 2's revision: 175, the extra 48 the contents' cut rings (N3), mono at 600 (N2) and "Close
  contents" over the last link (N8).

## Mutants

Three harnesses in the repository, each run on a copy of the tree outside git (they refuse to run inside a work tree), one
mutant at a time, under the machine lock. Each replaces one string in one file and runs the named suite; a string that is not
in its file exactly once is reported as not applied, and `deploy/test/mutants-check.test.mjs` fails the deploy suite when any
is. The generator's mutants that change a page or the generator rebuild `site.json` in the copy first, so freshness cannot be
what catches them (D11 is the exception: it tests freshness).

- **`docs/scripts/mutants.mjs`** (`npm run mutants`): D1 to D66 and D70 to D92, the generator, the pages and the examples. **D1 to D31: 31 of 31
  killed** (2026-12-10, all 31 run again after design review 2). D16 to D27 are the design review's forms (fold, key, numbers,
  `<wbr>` in a word and inside an escape, folded code, the contents' depth, the 404's marks and canonical, the script's Tab
  stops and Close contents, a tool without an example); D15 is an example for a tool the server does not have; D28 the list of
  tools that write; D29 to D31 review 2's (a break inside a host name, a date that breaks at its hyphens, the 404's ways
  forward as a sentence). D32 to D36 are the webhook receivers, the message on the page and `webhooks` in `/openapi.json`, D40 and D41 the
  settings on that page, D42 an example without a title, D51 to D53 a time, a severity and the route for `DeadMansSwitch`: 11 of 11 killed (2027-01-01). D30's first run was "killed" by a syntax error, not a test: the harnesses applied a mutant with
  `String.replace`, which reads `$&` in the replacement as the matched text. All three harnesses now replace literally; no
  other mutant's replacement holds a `$` pattern, and D30 rerun is killed by the render test. D56 to D60 (2027-01-01) are of Send data: a sender's
  file without the line that sends again after a 429, or without its receivers; an ingest path and a limit that have no words; a tenant's limit divided otherwise
  than the configuration does. 5 of 5 killed, two of them by the build. D61 and D62 (the same day): the rows of a label's value and of a metadata entry's while they have one limit, and when they do not; both killed by the render test. D37 (2027-01-01): emphasis with one
  asterisk, which the page would show as asterisks, is passed through instead of refused; killed by the render test. D38 and D39 (the same day): the app links to a
  part of a page that is not there, by its link and by the heading's anchor; the first killed by the drift test, the second by the build, since the page links there too.
  D43 to D50, D54 and D55 (the same day): a command that no longer says which scope it needs, names one that
  will not do, or leaves out that `admin` is not enough; the guide's key with a scope more; the line that reads the key as two; the scan for codes that misses two of them; the page
  without their table; a code of the control plane in neither list, and one in a list though it is gone; a code without words. **10 of 10 killed**: six by the tests, four by the build.
  D70 to D76 (the same day) are of the address that an error gives: a code without words, words for one that is gone, rows without an id,
  two rows with one id, every address to one row, a table that the page leaves out, a row with its placeholder left in. **7 of 7 killed**, three of them by the build.
  D63 to D66 and D77 to D92 (the same day) are of `/openapi.json` and the tables of routes made from it: a route with another method or scope, or sent an answer it never has; a field,
  a name, a group or a parameter that is missing; two services' schemas of one name; a path described twice; a description that cites viz's records; a table without what a path needs, without
  what viz lacks, or with words that leave a parameter out; and three ways for the check of the services' answers to pass whatever it finds. **20 of 20 killed**, two of them by the build (D81, D88); D86
  (a query's parameters in the address and in the body) survived its first run and has a test since.
- **`deploy/gateway/scripts/mutants.mjs`**: the gateway's mutants, with `site.ts` as a second file: G1 to G8 (negotiation, the
  page policy, the exact paths, `Vary` on `/`, the entrypoint exports, the app claiming a site path), the security review's
  S2 to S6 (a tag that never matches, the origin from the request, Markdown to any method, a 304 without `Vary`, no preflight
  or one without `If-None-Match`, a preflight on a page, the canonical robots.txt or no noindex or a rewritten canonical link
  on a stage, files without their policy, a public negotiated answer), the 404's (none, for anyone, unescaped, cached, a 200),
  `nosniff` and the body cache's key, and review 2's `site N1` (the 404 names the nearest page by its path). **96 of 96
  killed**, each with a fresh vitest module cache: 95 on 2026-12-10 before review 2, then the 31 whose names hold "site"
  (N1 among them, the ones in `site.ts` and the site paths in `index.ts`) again after it. P1 to P5 (2027-01-01) are of the address that an
  error gives: a 404, a name that every object has taken for a code, a redirect kept for good, a 404 that does not offer the errors page, any method
  answered. 5 of 5 killed.
- **`deploy/scripts/mutants-app.mjs`**: the deploy's mutants of the app's path, and the docs' (S1 to S9 below). **224 of 224 killed** (and, after the production smoke test of `94529bf` failed, the five "smoke docsfix" mutants of the app check's links: 5 of 5 killed, `deploy/README.md`), in two passes (the script's `VIZ_MUTANT_TESTS`): 215 by the
  suites without `test/app-serve.test.mjs`, then the 9 survivors with it alone (and S9 with its own `smoke.test.mjs`): all killed,
  S9 only after a test was added. S9 (`--no-docs` ignored) survived because the tests called `smoke()` with the option and
  nothing held that the command line's flag reaches it; `smoke.test.mjs` now runs the command line against a gateway from
  before D98.

The smoke and rollback mutants (in `mutants-app.mjs`): S1 `checkDocs` does not ask for `Vary: Accept` on `/`; S2 it takes a
challenge without `scope`; S3 it takes the MCP address anywhere in `llms.txt`; S4 a failed docs check does not fail `smoke()`;
S5 the workflow's rollback checks the docs; S6 `deploy.sh`'s rollback does; S7 `checkDocs` follows redirects; S8 it takes a
`/mcp` that is not 401; S9 `--no-docs` is ignored.

Before this revision (2026-12-10, on `e2d1f69`), the G, D and S mutants were run by a harness kept outside the repository;
three survived its first run and each led to a fix (D7 and D6: the rebuild before drift and the Reference check; S5: the
workflow's rollback flags pinned). The security review found that the repository's own harnesses no longer applied and
that four of its mutants survived (S2); both are fixed above.

## Not implemented

- Search. Pages are short and linked from one contents list; a reader searches with the browser.
- Versioned docs. The docs describe what `main` serves; the changelog says what changed and when.
- A page per tool. The catalog is one page with an anchor per tool (`/docs/mcp/tools#query`).
- `/.well-known/mcp*`, registry metadata, `ai-plugin.json`, `ai.txt`, an ARD or AI catalog, and Cloudflare's HTML-to-Markdown
  conversion: not built (the research findings and the owner, D98). The MCP Registry listing comes after launch.
- `llms-full.txt`: not built; an agent fetches `/llms.txt` and then the pages it needs, each as Markdown.
- The examples are checked by viz's own code, not sent to a running deployment; `deploy/smoke.mjs` checks the deployed docs'
  shape and the MCP challenge, not each example.
- Images. Nothing in the docs is a picture; the app's screens are described in words.

## Risks

- **Bundle size.** `site.json` is about 1.5 MB (330 KB gzipped) and is bundled into viz-gateway; `/openapi.json` (350 KB, 44 KB gzipped) and the fonts (129 KB as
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
