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
| `/openapi.json` | `application/json` | OpenAPI 3.1 of every HTTP API: control's and the ruler's own documents unchanged, plus the gateway's ingest, query, Tempo, Loki, `/mcp` and agent paths |
| `/docs/mcp/tools.json` | `application/json` | The MCP server's own `tools/list` answer, with each tool's scopes and an example |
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

A path under `/docs/` that is not a page, asked by a client that prefers `text/html`, gets a 404 page with the contents, the
asked path (escaped) and the nearest page when one is close (`site.notFound` in `site.json`, filled by the gateway). Any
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
- **the MCP server itself**: `liveMcp()` runs `serveMcp` from `mcp/src` in this process with a credential that holds every
  scope the MCP surface honours, and asks it `initialize` (each protocol revision it accepts, including `server/discover` for
  2026-07-28), `tools/list`, `resources/list`, `resources/templates/list` and `prompts/list`. The tool catalog, its titles,
  annotations, input schemas and descriptions are that answer, not a copy;
- the design system's CSS (`design-system/tools/css.mjs`) and fonts, hashed into `/docs/assets/`.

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
- the numbers in the limit and rate-limit tables, the default scopes and the protocol revisions are the code's;
- `/openapi.json` holds control's and the ruler's documents path for path, has an operation for every gateway path, and
  describes nothing the gateway does not route;
- the server card and `tools.json` name the live endpoint, revisions, tools and annotations.

`test/render.test.mjs`: escaping, the refusals above, the generated-block checks, freshness of `site.json`, and that every
page has one stylesheet, one deferred script, no inline style, script or handler, and only `vz-` classes.

The gateway's serving is tested in `deploy/gateway/test/site.test.ts` (paths, headers, negotiation, 304/405/308, origin
substitution, that no site path is routed to a backend and the app may not claim one). `deploy/smoke.mjs` checks the
deployed site after every deploy (step 5).

## After a change in the code the docs describe

Run `npm run build` and commit `site.json`. What is generated follows by itself: the tool catalog, its index and `tools.json`
(from `tools/list`), the scopes, the route tables, the limits, the error codes, the sign-in paths and the list of tools that
write. What does not follow, and fails until a person writes it:

- **Words for a new limit, scope or sign-in path.** The sign-in table (`{{block:auth-routes}}` on the Reference) lists `POST
  /mcp` and every path in mcp's `MCP_OAUTH_PATHS` and control's `CONTROL_OAUTH_PATHS`; each path's method and one line of words
  are in `AUTH_PATHS` in `lib/generate.mjs`. A path with no words stops the build and names itself; words for a path the code no
  longer has are ignored, so a removed path leaves the table by itself.
- **An example for a tool that no longer exists** (`examples/tools.json`) fails `examples.test.mjs`; a tool with no example
  is a `todo`, not a failure.
- **Prose that names a tool, argument or mode.** `drift.test.mjs` fails on a code span that is no longer a tool or argument,
  but it cannot rewrite the sentence.

Known now for the MCP authorization branch (`…-mcpauth`, not merged here), which splits `write_dashboard` into
`preview_dashboard_change`, `propose_dashboard_change` and `apply_dashboard_change`, adds titles and annotations, makes the bare
`/.well-known/oauth-protected-resource` answer 404 and adds client ID metadata documents. Whichever branch merges second
regenerates, and then:

- `examples/tools.json`'s `write_dashboard` example fails until it is replaced by examples for the new tools (the new tools
  themselves appear in the catalog without one, as `todo`);
- `pages/20-mcp.md` ("Plan, then apply": `write_dashboard` and its `mode`s) and `pages/50-dashboards-and-monitors.md` name
  `write_dashboard` in prose: drift fails until they are rewritten. The sentence on which tools write is generated and needs no
  edit;
- if the bare protected-resource path leaves `MCP_OAUTH_PATHS`, its row leaves the Reference by itself. If mcp makes it 404
  while it stays in `MCP_OAUTH_PATHS` (so the gateway still forwards it), the generated row would say something false: remove
  it from the list, or reword its line in `AUTH_PATHS`;
- a new sign-in path (for example one for client metadata, if any) stops the build until it has a line in `AUTH_PATHS`.

## Verification

Run on 2026-12-10, Node 22.23, this checkout (measured here). Each vitest run had a module cache of its own:

- `cd docs && npm test`: 22 tests, 22 pass (drift 8, examples 5, render 9).
- `cd docs && npm run check`: `docs/site.json is current`.
- `cd deploy && npx vitest run`: 7 files, 406 tests pass (including the gateway's site and app tests).
- `cd deploy && node --test 'test/*.test.mjs'`: 240 pass. These include `checkDocs` against a stub that serves this
  `site.json` (14 broken answers, each named), and `checkDocs` against the real gateway in local workerd: the one failure
  it reports there is the expected `POST /mcp without a credential: 502, not 401`, since no MCP backend runs locally.
- `cd deploy && npx tsc --noEmit`: exit 0.
- `cd app`: vitest 297 pass; build, `check:tokens` (774/774, 0 literals) and `deploy/ci/app-build.mjs` pass.
- `cd design-system && npm test`: 148 pass. `tools/check.mjs` over the changed files: 888/888, 0 literals, 31 previews
  with 0 failures.
- `node deploy/ci/matrix.mjs`: `docs` is a CI component (`tsc: false`, installs `mcp/`).

Mutants (applied to a copy of the tree outside git, one at a time, each run with a fresh state; listed with the test that
caught each) are in the "Mutants" section below.

## Mutants

Run 2026-12-10 by a harness kept outside the repository, on a copy of the tree. Each mutant replaces one string in one file
and runs the named suite with a fresh vitest module cache. A mutant whose string is not found is reported as not applied.
The baseline on the copy was green: docs 22/22, gateway site and app tests 116/116, smoke and workflow 12/12. Mutants that
change a page or the generator rebuild `site.json` in the copy first, so freshness cannot be what catches them; D11 is
the exception, because it tests freshness itself.

| Mutant | Caught by |
|---|---|
| G1 Markdown preferred whenever `text/markdown` is listed at all | site.test: Accept that prefers Markdown answers the twin; a tie is HTML |
| G2 negotiation off | site.test: the same, and `prefersMarkdown reads q-values` |
| G3 the page policy allows inline script | site.test: the policy itself (directives pinned) |
| G4 the page policy loses `frame-ancestors` | site.test: the policy itself |
| G5 `underSiteRoot` ignores the exact paths | site.test: serves every exact path of the contract |
| G6 no `Vary: Accept` on `/` | site.test: `/` for an agent is `/index.md`, for a browser the app's document, varying by Accept |
| G7 a route table exported as a string (workerd refuses it) | site.test: the main module exports only functions and objects |
| G8 `parseApp` lets the app claim a site path | site.test: the app may not have a document there |
| D1 `described()` accepts words for a limit the code dropped | render.test: a generated block that is not described fails the build |
| D2 `described()` accepts a limit without words | render.test: the same |
| D3 a `javascript:` link is rendered | render.test: links must be absolute, a path or a fragment |
| D4 `<` not escaped | render.test: text is escaped everywhere |
| D5 a page names `/api/v1/query_ranges` | drift.test: every API path a page names is one viz answers |
| D6 the Reference drops the control routes table | drift.test: every route is on the Reference (survived the first run; see below) |
| D7 a page names the scope `dashboards:view` | drift.test: every scope a page names is a scope (survived the first run; see below) |
| D8 the tool catalog drops the last tool | the build: the tool index links to `#annotate`, which no longer exists |
| D9 a curl example asks `/api/v1/query_rangez` | examples.test: every curl example calls a path viz answers |
| D10 a tool example with an argument its schema lacks | examples.test: every example is valid for its tool's input schema |
| D11 a page changed and `site.json` not rebuilt | render.test: freshness |
| D12 the server card names `/mcp/` | drift.test: the server card and the catalog name the endpoints as they are |
| S1 `checkDocs` does not ask for `Vary: Accept` on `/` | smoke.test: checkDocs names each thing that is broken |
| S2 `checkDocs` takes a challenge without `scope` | smoke.test: the same |
| S3 `checkDocs` accepts the MCP URL anywhere in `llms.txt` | smoke.test: the same |
| S4 a failed docs check does not fail `smoke()` | smoke.test: `smoke()` fails when the docs fail |
| S5 the workflow's rollback smoke checks docs a restored release may not have | workflow.test: the rollback job's smoke flags (survived the first run; see below) |

The first run had three survivors, and each led to a fix:

- D7: the scope check read the built `site.json`, and the run did not rebuild it, so the test read the unmutated pages.
  Because only the drift suite ran, nothing caught it. The harness now rebuilds for page and generator mutants. D5, D6,
  D8 and D12 had been caught only by freshness for the same reason; they are now caught by the tests named above.
- D6, after the rebuild: control's route table is also on Dashboards and monitors, so "named on some page" still held.
  The test now also requires every route on the Reference. That check found two real gaps: the Reference listed no query
  paths, and nothing named `/.well-known/oauth-protected-resource` on its own (only as part of the `/mcp` path). Both are
  now on the Reference: the query paths as a generated table, the root metadata path as a row.
- S5: `deploy.sh`'s rollback smoke flags were pinned, but the workflow's manual rollback step was not. `workflow.test.mjs`
  now pins that step's exact flags.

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

- **Bundle size.** `site.json` is about 0.98 MB (250 KB gzipped) and is bundled into viz-gateway; the fonts (129 KB as
  WOFF2, about 172 KB as base64) and `/openapi.json` (224 KB) are most of it. The Worker size limit is far above this; startup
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
- Consent for OAuth is API-only (an admin key approves a request handle); the docs say so. Email notifications are stored but
  not sent; the docs say so. Both are facts of today, and the drift tests cannot see prose that becomes untrue.

## Licensing

All text, the renderer and the generator are written here (Apache-2.0). The fonts are the design system's (SIL OFL 1.1),
served with their licence texts beside them at `/docs/assets/fonts/OFL-*.txt` (`THIRD_PARTY.md`). No text was copied from Grafana, Prometheus, Tempo, Loki or the MCP
specification; protocol names and field names are cited as facts.
