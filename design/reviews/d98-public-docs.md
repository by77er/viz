# Adversarial review: public docs and agent discovery (D98)

Branch `claude/cloudflare-observability-platform-ibaqya-docs` (HEAD `e2d1f69`), diffed against `origin/main` (`13bd537`).
Copied from the reviewer's report; the platform's default-subdomain host names are written as placeholders so that none is committed. Dispositions: `design/REVIEW.md`, "Public docs and agent discovery (D98)".
Reviewer: had not seen the author's reasoning. Date: 2026-12-10. Nothing was deployed.

## Verdict

**Merge after fixes.** I found no auth bypass, no XSS, and no change to `/mcp`'s 401/405 or to the protected-resource
metadata. The site is consulted only when `routeOf(path) === null`, so it can only answer paths that were 404 or app
documents before this change.

The blocking problem is S1. The change breaks the repository's own mutation harnesses: 7 of 213 mutants in
`deploy/scripts/mutants-app.mjs` no longer apply, and `deploy/gateway/scripts/mutants.mjs` now throws partway through its
list. The new serving code also has no mutants in the repository. My own mutants found untested properties (S2). S3 to S6 are
small.

## Findings

### S1 (medium): the change breaks the in-repo mutation harnesses, and its own mutants are kept outside the repository

- **Where**
  - `deploy/smoke.mjs:390`: the return line changed, and mutants-app anchors at lines 119, 218 and 249 match it verbatim.
  - `deploy/lib/app.mjs`: the `readBuild` refs line and the rules-hash line changed, which breaks the mutants named "build: a
    document that asks for a file the build does not hold…" and "m-3".
  - `deploy/smoke.mjs`: the `ask` line changed, which breaks the mutant "m-9: the smoke test follows redirects".
  - `deploy/gateway/src/index.ts:516-518`: the `route === null` line and the `parseApp` line changed.
  - `deploy/gateway/scripts/mutants.mjs:103`: the script throws on the first anchor it cannot find.
- **Failing input**
  - On this branch, `cd deploy && node scripts/mutants-app.mjs --check` reports `206 of 213 mutants apply` and exits 1. On
    an `origin/main` copy the same command reports `213 of 213`.
  - `node gateway/scripts/mutants.mjs` (in a copy) runs 12 mutants, then throws:
    `mutant "a document inside the API's roots is accepted where no route exists today (m-4)": text not found`.
  - Three more gateway anchors are also gone: lines 65, 66 and 77.
  - Before this change, these mutants guarded these properties:
    - an unknown path gets the JSON 404, never the SPA document;
    - `parseApp` refuses API paths;
    - smoke `ok` includes the app and data checks;
    - smoke does not follow redirects;
    - `readBuild` refuses foreign references.
  - All of these are now unguarded, including the new `links` exemption in `readBuild`.
- **Process**
  - `docs/README.md` "Mutants" says the G/D/S mutants were run "by a harness kept outside the repository". Nobody can rerun
    them.
  - The harnesses that exist were left broken. AGENTS.md says "a mutant that survives is reported, not hidden"; a mutant that
    no longer applies is a weaker form of the same thing.
- **Fix**
  - Update the 7 + 4 anchors to the new text, for example
    `return { ok: hostsOk && webOk && docsOk && dataOk, health: h, hosts, web, docs, data }` and
    `const doc = appDocument(req, env, path)\n    if (doc === null) return notFound()`.
  - Add the G1–G8 and S1–S5 mutants, plus those in S2 below, to `gateway/scripts/mutants.mjs` (with `site.ts` as a second
    target) and to `mutants-app.mjs`.
  - Rerun both, then record the results in the READMEs.

### S2 (medium): the site's safety properties that no test holds (my mutants survived)

I ran these on a copy outside git, using `site.test.ts`, `app.test.ts` and `index.test.ts`, with a fresh
`--fsModuleCachePath` for each run. The baseline was 116/116.

| Mutant | Result | Where |
|---|---|---|
| A: `matches()` returns true, so any `If-None-Match` gets 304 | **survived** | `deploy/gateway/src/site.ts:105-111` |
| E: the origin is taken from the request (`siteResponse(req, path, url.origin)`) | **survived** | `deploy/gateway/src/index.ts:518` |
| C: a POST to `/` with `Accept: text/markdown` is answered with Markdown | **survived** | `site.ts:137` |
| D2: `Vary` is set only on 200, so a 304 has none | **survived** | `site.ts:118,124` |
| B: HEAD answers with a body | survived (workerd strips HEAD bodies, so this is equivalent at runtime) | `site.ts:125` |
| H: the site is answered before `routeOf` | survived (equivalent while no site path is routed, which `site.test` holds) | `index.ts:515` |
| J, L: CORS on HTML pages; a 308 for any file with a slash | survived (not security-relevant) | `site.ts:51,144` |
| D: no `Vary` on pages | killed (15) | |
| F: the body cache is keyed by path only | killed | |
| G: `nosniff` dropped | killed (13) | |
| I: `Content-Location` dropped | killed | |
| K: a negotiated twin is served without `Vary` | killed | |

Why A and E matter:

- **E.** The code is correct today: the origin comes from `PUBLIC_URL`. But nothing tests that property.
  - If it regressed, any hostname routed to the Worker would get an `llms.txt`, `/index.md`, server card, `openapi.json` and
    API catalog that name `https://<that host>/mcp` as the MCP server. Examples of such a host: the platform's default subdomain,
    if it is on, or a future misrouted host.
  - That would steer agents' OAuth and MCP traffic to that host.
  - Failing request under the mutant: `GET https://<the gateway's default platform subdomain>/llms.txt` returns a summary naming the
    default subdomain's `/mcp`.
- **A.** The equivalent app mutant is killed: "app: any If-None-Match gets 304" is in `gateway/scripts/mutants.mjs`. The
  site's copy of `matches` has no negative test.
  - Failing request under the mutant: `GET /docs/mcp` with `If-None-Match: "0000"` returns 304.

Fix: add the following to `site.test.ts`.

- A request on `https://other.example` with the test env (`PUBLIC_URL=https://viz.bitcru.sh`) must answer bodies that name
  `viz.bitcru.sh` and never `other.example`.
- A non-matching `If-None-Match`, and the markdown twin's tag sent with `Accept: text/html`, must get 200.
- `POST /` with `Accept: text/markdown` must be the 404.
- A 304 on a page and on negotiated `/` must carry `Vary: Accept`.

### S3 (low): the server card and the other CORS files fail a CORS preflight

- **Where:** `deploy/gateway/src/site.ts:148-150`.
- **Failing request:** `OPTIONS /mcp/server-card` with `Origin: https://x.test` and `Access-Control-Request-Method: GET`.
  - It returns `405` with no `Access-Control-Allow-*` headers.
  - The same holds for `/openapi.json`, `/.well-known/api-catalog` and `/docs/mcp/tools.json`.
- **Why it matters**
  - The Server Card extension says: "Hosted Server Card endpoints MUST include appropriate CORS headers …
    `Access-Control-Allow-Methods: GET`, `Access-Control-Allow-Headers: Content-Type, If-None-Match`". Source:
    experimental-ext-server-card `docs/discovery.md`, fetched 2026-12-10.
  - It also tells clients to revalidate with `If-None-Match`. That header is not CORS-safelisted, so a browser client following
    the spec always preflights, and the preflight fails.
  - The README's claim of "CORS on the machine files" holds only for simple requests.
- **Fix:** for paths whose kind carries CORS, answer OPTIONS with 204 and these headers:
  - `Access-Control-Allow-Origin: *`
  - `Access-Control-Allow-Methods: GET, HEAD`
  - `Access-Control-Allow-Headers: Content-Type, If-None-Match, Accept`
  - `Access-Control-Max-Age`

  Then add a test.

### S4 (low): a stage advertises itself as canonical and is crawlable

- **Where:**
  - `deploy/gateway/src/site.ts:99`, which replaces the origin in every text body;
  - `docs/build.mjs:114-133`, which generates robots.txt and sitemap.xml.
- **Failing request:** `GET https://<a stage's default platform subdomain>/robots.txt` returns `Allow: /docs` and
  `Sitemap: https://<stage host>/sitemap.xml`. Every page also has
  `<link rel="canonical" href="https://<stage host>/docs/…">`.
  - The stage's default-subdomain hostname is therefore published in an indexable form for as long as the stage lives, and search
    engines get duplicate docs whose canonical points at a throwaway host.
- **Fix:** when the serving origin differs from `DATA.origin`, do the following.
  - Serve `robots.txt` as `User-agent: *\nDisallow: /`.
  - Add `X-Robots-Tag: noindex` to every site response.
  - Keep `rel="canonical"` pointing at `DATA.origin` (do not rewrite it).

### S5 (low): no defence-in-depth headers on the non-HTML site files

- **Where:** `deploy/gateway/src/site.ts:52-57`.
- **Input:** a browser navigating to `/sitemap.xml`. This is `application/xml`, which browsers render as a document, and it
  has no CSP.
- **Assessment:** not exploitable today. Every byte is generated from page paths and the env origin, and
  `new URL(PUBLIC_URL).origin` cannot contain `<` or `"`.
- **Fix:** give every non-page kind
  `Content-Security-Policy: default-src 'none'; frame-ancestors 'none'; sandbox`, as the app's `_headers` does for assets.
  Optionally add `X-Frame-Options: DENY`.

### S6 (low, informational): negotiation relies on there being no shared cache in front of the Worker

- **Where:** `site.ts:118`, `index.ts:522-524`.
- **Why it is safe today:**
  - Worker-generated responses on a custom domain are not stored by Cloudflare's cache.
  - `Vary: Accept` is set on every representation of `/` and `/docs/*`, including on 304s (verified).
- **The risk:** Cloudflare's cache ignores `Vary` values other than `Accept-Encoding` (training knowledge, not verified here).
  If a Cache Rule ("cache everything") is ever added for the zone, or a CDN is placed in front, then:
  - the 300 s `public` Markdown answer for `/` would be served to browsers;
  - or the HTML answer for `/docs/x` would be served to agents.
- **Suggested change**
  - Make `/`'s Markdown `Cache-Control: no-cache` (as the HTML is), or `private, max-age=300`.
  - Note this constraint in the deploy README.

## What I checked and found sound

- **Auth bypass: none found.** I probed through the real gateway in workerd (vitest pool), using the test env with
  `PUBLIC_URL` and the `vis` alias.
  - `/docs/../api/v1/query` and `/docs/%2e%2e/api/v1/query` are normalised by the URL parser and forwarded to query, which
    authenticates. This is unchanged from main.
  - Each of these is the JSON 404 and is never forwarded:
    - encoded and doubled slashes: `/docs%2f..%2fapi/v1/query`, `/docs%2fmcp`, `/docs//mcp`, `//docs/mcp`;
    - case: `/DOCS/mcp`;
    - trailing `.md`: `/mcp.md`, `/api/v1/query.md`, `/docs/mcp.md.md`, `/mcp/server-card.md`;
    - suffixes on the card: `/mcp/server-card/x`, `/mcp/server-card/`.
  - `routeOf` is unchanged, and the site is reached only when it returns null (`index.ts:515-518`). `Accept: text/markdown`
    on `/mcp`, `/api/v1/query` and `/.well-known/oauth-protected-resource/mcp` still forwards to the backend.
  - HEAD and OPTIONS:
    - HEAD on a site file returns its headers.
    - OPTIONS on a site file returns 405.
    - OPTIONS `/mcp` still forwards to mcp.
    - `POST /` returns the 404.
  - On `vis.bitcru.sh`, every site path, including `/` with Markdown, is a 308 to viz (`onAlias` runs first).
- **`/mcp` 401/405 and the protected-resource metadata.**
  - `mcp/` is not touched.
  - `MCP_PATH`, `MCP_OAUTH_PATHS` and `CONTROL_OAUTH_PATHS` are not touched.
  - `/mcp/server-card` lies under the `/mcp` exact root, but `routeOf` does not route it, which `site.test` holds.
  - The smoke test's 401 expectation matches `mcp/src/oauth.ts` `challenge401`, which always carries `resource_metadata` and
    `scope`.
- **Injection and XSS.**
  - `docs/lib/markdown.mjs` escapes `& < > " '` in every text, code span, code block, label and href.
  - Links must match `^(https?://|/|#|mailto:)`, so `javascript:` is refused, and `checkLinks` refuses `//host`.
  - Heading ids are restricted to `[a-z0-9_-]`.
  - Tool descriptions and schemas from `tools/list` go through `cell()` and the escaping renderer.
  - `page.mjs` escapes every interpolation. `docs.js` uses `textContent` only.
  - The page CSP (`default-src 'none'; script-src 'self'; style-src 'self'; … frame-ancestors 'none'`) is stricter than the
    app's: there is no `'unsafe-inline'` style and `connect-src` is `'none'`.
  - The pages carry `X-Frame-Options`, `nosniff`, `no-referrer` and COOP, matching the app.
  - The origin substituted into the HTML is `URL.origin` from env and cannot carry markup.
- **Cache keys.**
  - `Vary: Accept` is present on page HTML, on negotiated Markdown (with `Content-Location`), on `/` HTML and on `/`
    Markdown, including on 304s.
  - The twin and the page have distinct ETags.
  - The `.md` paths do not vary, which is correct.
  - The 308 is `no-store`.
- **Information disclosure.** I grepped all text files in `site.json`.
  - Not present: the platform's default subdomain, internal hosts, account ids, tenant ids, `VIZ_*` Worker vars (`VIZ_BOOTSTRAP`,
    `VIZ_APP`…), `CLOUDFLARE_*`, `SMOKE_KEY`, `/api/v1/bootstrap`, local paths.
  - Present only as shell variables in examples: `VIZ_KEY`, `VIZ_ADMIN_KEY`, `VIZ_AGENT_KEY`.
  - `openapi.json` lists the tenant-facing control and ruler APIs, which are already public at
    `/api/v1/control/openapi.json` (served before auth, `control/src/index.ts:134`). It does not list bootstrap or the
    operator paths.
  - The server card holds only identity, endpoint and versions; there are no primitives, as SEP-2127 requires.
  - On another host, the docs name the canonical origin, not that host.
- **Validity: independent tools, measured here.**
  - `/openapi.json`:
    - `@seriousme/openapi-schema-validator` 2.12.0 (MIT): "version 3.1 valid true".
    - `@redocly/cli` 2.89.0 (MIT) `lint`: "valid", 67 style warnings. Four `no-ambiguous-paths` warnings
      (`/api/v1/monitors/groups/{name}` vs `/api/v1/monitors/{id}/acknowledge`) come from the ruler's own document and were
      not introduced here.
  - `/sitemap.xml`: `xmllint --schema sitemap.xsd` (fetched from sitemaps.org) validates.
  - `/robots.txt`: `robots-parser` 3.1.2 (MIT).
    - Allowed: `/docs*`, `/index.md`, `/llms.txt`, `/openapi.json`, `/mcp/server-card`, `/.well-known/api-catalog`.
    - Disallowed: `/mcp`, `/api/*` and the app paths.
    - The sitemap is found. `Content-Signal` is ignored, as unknown lines should be.
  - `/.well-known/api-catalog`:
    - It is a structurally valid RFC 9264 linkset: one `linkset` array, absolute `anchor`s, target arrays with `href`.
    - Every target resolves, including `#rest-mirror`. The control `service-desc` is reachable without a key.
    - It is served as `application/linkset+json; profile="https://www.rfc-editor.org/info/rfc9727"`, and GET and HEAD carry
      `Link: <…/.well-known/api-catalog>; rel="api-catalog"`.
    - I know of no validator for RFC 9727, so this was checked by hand.
  - `/mcp/server-card`:
    - It validates (ajv, draft 2020-12) against experimental-ext-server-card `schema.json`, and also against the registry's
      `server.schema.json` 2025-12-11.
    - The path `<streamable-http-url>/server-card` and the media type `application/mcp-server-card+json` are what that
      repository's `docs/discovery.md` specifies. Its `Cache-Control` and `ETag` match the spec.
    - The card's `$schema` URL is the one the schema pins by pattern, but that URL returned 404 when I fetched it on
      2026-12-10. That is upstream's problem.
- **Deploy and smoke.**
  - `--no-docs` is passed by both rollback paths: `deploy.sh:258` and `deploy.yml:262`, the latter pinned by
    `workflow.test.mjs`.
  - The forward deploy (`deploy.sh:233`) checks the docs.
  - `checkDocs` uses `redirect: 'manual'`. It is retried for `appTimeoutMs` like the app check, and its result joins `ok`.
  - It cannot pass wrongly on a pre-D98 gateway: `/docs` would be 404.
  - Static assets cannot shadow the site:
    - `html_handling` and `not_found_handling` are `none`, and `index.html` is never uploaded;
    - `readServe` refuses build files, documents or an assets prefix under the site's paths.
  - The startup cost of bundling `site.json` is small: `JSON.parse` of the 0.99 MB file takes about 2 ms (Node, measured
    here).
- **The tests I ran on a copy, under the lock, with at most 2 workers and a fresh module cache each.** All pass.
  - Gateway site, app and index: 116/116.
  - `docs` `npm test`: 22/22, and `npm run check` reports that the file is current.
  - deploy `smoke`, `workflow` and `app` node tests: 47/47.

## Not checked

- Anything on Cloudflare: the zone's managed robots.txt, cache rules, and whether Markdown-for-Agents is on.
- The full deploy vitest and node suites: I ran only the files touched here.
- The app's Help page in a browser.
- The design-system images and review.
