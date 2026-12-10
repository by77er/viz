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
carry `Access-Control-Allow-Origin: *`. Every file has a strong `ETag` and answers `If-None-Match` with 304; only GET and
HEAD are served (405 otherwise); `/docs/x/` answers 308 to `/docs/x`. When the gateway's public URL is not
`https://viz.bitcru.sh` (a stage), the origin in every body is replaced and the ETag recomputed.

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

A page names a generated table as `{{block:name}}` and a number as `{{n:path.to.fact}}` (also `bytes`, `duration`, `seconds`).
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
- `examples/tools.json` has one example per tool, validated against the live input schema; a tool without one stops the build.

## What is checked (drift)

`test/drift.test.mjs`, against the built `site.json` and the live MCP server:

- every route of control, the ruler, the MCP REST mirror and the gateway (ingest, query, Tempo, Loki, `/mcp`, OAuth) is
  named on some page; every API path a page names is one the gateway routes or the site serves (`/api/v1/query_exemplars`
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

## Verification

Run on 2026-12-09, Node 22.23, this checkout (measured here):

- `cd docs && npm test`: 21 tests, 21 pass (drift 8, examples 5, render 8).
- `cd docs && npm run check`: `docs/site.json is current`.
- `cd deploy/gateway`, vitest with its own module cache: see deploy/README.md (site, app and gateway tests).
- `cd deploy && node --test test/smoke.test.mjs`: 7 pass, including `checkDocs` against a stub that serves this
  `site.json`, with 14 broken answers each named.
- `node deploy/ci/matrix.mjs`: `docs` is a CI component (`tsc: false`, installs `mcp/`).

Mutants (applied to a copy of the tree outside git, one at a time, each run with a fresh state; listed with the test that
caught each) are in the "Mutants" section below.

## Mutants

| Mutant | Caught by |
|---|---|
| _filled in below by the mutation run_ | |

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
- **The zone's managed robots.txt.** If Cloudflare's managed robots.txt or AI-crawler controls are on for the zone, Cloudflare
  may prepend its own rules to `/robots.txt`. Not checked here (no Cloudflare access in this work).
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
