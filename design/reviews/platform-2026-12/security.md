# Security properties: review

`main` at c98a86f1, on the review stage, 2026-12-24, as somebody who holds valid keys of one tenant
(`rv-security`) and must not reach another (`rv-other`). "Seen" means that I ran it against the stage;
**[local]** that I ran the product's own function on a copy on this machine; **[read]** that I only
read the code; **[modelled]** that it is arithmetic.

**Published on 2026-12-31**, when the repairs were in production. Each finding ends with what became of it; everything
else describes the day of the review. The tests are in `e2e/suites/security.e2e.mjs`; those of what was broken came
with this file.

## Verdict

I found no way for one tenant to read or change another's data, no unauthenticated write, and no way
round a scope: the authorisation matrix, tenant isolation, OAuth and the text shown to agents hold. The
one finding I would fix before anything else is that the address of a notification webhook is shown
to every holder of `monitors:read` with its path, which for many services is the credential. The rest
are small: a key rotation that cuts off the old secret at once if the smallest overlap is asked for,
Slack messages that carry label values unescaped, a revocation that can take longer than the
documentation says, and headers, checks and descriptions with gaps.

## What a user can do

An id is a test in `e2e/suites/security.e2e.mjs`, except SEC-07 (now CTL-13 and ING-08) and SEC-24 (`ruler/test`: no
suite sends to Slack). "Hand" means there is no test.

| Id | What a user can do | Result | Evidence |
|---|---|---|---|
| SEC-01 | Reach a route of the API without a key | works (refused) | 102 routes, all 401; only health, the API descriptions and the OAuth metadata answer |
| SEC-02 | Use a malformed key, an unknown one, or a real key id with another secret | works (refused) | 306 requests, all 401 |
| SEC-03 | Go on using a key that was disabled or deleted | works, with a caveat | Control and the agent surface refuse it at the next request; query, ingest and ruler later: SEC-F4 |
| SEC-04 | Use a key of one scope on every route | works | 918 requests (102 routes × 9 scopes): let in on exactly the routes the documentation gives the scope, 403 elsewhere |
| Hand | Go on using a key after its `expiresAt` | works, with a caveat | One run: control and the agent surface stop on time; query, ingest and ruler took it for up to 54.1, 54.0 and 52.7 s more: SEC-F4 |
| SEC-06 | Use a key that is not in `Authorization`: in the address, in a cookie, in another header | works (refused) | 40 requests on four services, all 401 |
| SEC-07 | Rotate a key and switch senders during the overlap | broken for an overlap of 60 s | SEC-F2. With 90 s and 120 s: no refusal in 4,490 requests with the old and the new secret |
| SEC-05 | Find a control or monitors route the API description omits, or the reverse | works | The same 34 and 23 operations; control's scopes agree too |
| SEC-05b | The same for the query routes | broken | SEC-F7 |
| SEC-10 | Read or write another tenant's metrics by naming it in a header, a parameter or a label | works | Six headers, two parameters and four labels change nothing; the same series in both tenants stays two |
| SEC-11 | The same for logs and traces, with one trace id used by both tenants | works | Each finds its own span only; a trace only the other has is a 404 |
| SEC-12 | Reach another tenant's dashboards, proposals, keys, audit entries, lists and cursor | works | 19 requests answer exactly as for ids that never existed; nothing had changed afterwards |
| SEC-13 | Reach another tenant's monitors, groups, silences and undo tokens | works | 10 requests, likewise; six lists do not show them |
| SEC-14 | Name a tenant in a parameter or a body | works (refused) | 400 `tenant-not-accepted`; in a header it is ignored |
| SEC-15 | Find out that a dashboard id or a monitor name is used in another tenant | works (nothing shows) | Both are free here, and taken only within one tenant. By hand: the same answer as for an unused id |
| SEC-16 | Have another tenant's batch dropped as a repeat by sending the same bytes first | works (no effect) | Metrics and logs: both tenants read their own. Repeats are looked up by tenant and fingerprint (`shard/src/shard.ts:260`) |
| Hand | Take over an MCP session | works (there are none) | No session id is given; a made-up one changes nothing; without a key 401 |
| Hand | Tell from the time an answer takes that an id exists in another tenant | works (no difference seen) | 40 pairs on audit entries: median 73.3 ms for an id that exists, 73.4 ms for one that does not |
| SEC-20 | Reach an agent with instructions in a monitor's texts | works | Fenced as data and defused in `get_monitor` |
| SEC-21 | The same in a dashboard's title, notes and history | works | `get_dashboard` in all three views, `list_revisions`; by hand also the name of the key that made the change |
| SEC-23 | The same in a label value | works, with a caveat | `query`, `describe_metric`; `query` leaves one of the marks it should break: SEC-F11 (test SEC-27) |
| Hand | The same in log lines and span names | not implemented | No agent tool reads logs or traces yet (`search_telemetry` answers 501 for them) |
| SEC-22 | See or call a tool that a key's scopes do not cover | works (refused) | 16 tools × 8 scopes |
| SEC-24 | Put a mention or a link into a Slack notification through a label value | broken | SEC-F3 |
| SEC-25 | Give a monitor a runbook link that is not a web address | broken | SEC-F8 |
| SEC-26 | Export monitors to Prometheus whatever they are called | broken | SEC-F9 |
| SEC-31 | Save a webhook that points to a private address | works, with a caveat | Accepted when saved; Cloudflare documents that it refuses the request itself: SEC-F6 |
| Hand | Save a webhook with another scheme | works (refused) | `file:`, `ftp:`, `javascript:`, `data:` refused by both settings (dry runs) |
| SEC-32 | Read the credential in a webhook's address with a lower scope | broken | SEC-F1 |
| SEC-40 | Ask for authorisation without PKCE S256, with another address, resource or scope | works (refused) | Seven variants, 400, no redirect and no code |
| SEC-41 | Gain scopes with a refresh; use a token elsewhere; use an old refresh token | works (refused) | `invalid_scope`; 401 `wrong-audience`; reuse ends the grant and its access token |
| SEC-42, 43 | Use a code twice, or a code given to another application | works (refused) | `invalid_grant`; the second use ends the grant |
| SEC-44 | See or revoke another tenant's grant | works (refused) | As for an id that never existed; its own admin ends it at once |
| SEC-50 | Read a key's secret, or its hash, after it was made | works (refused) | Not in the key, the list or the audit log, as it is or as SHA-256 in hex or base64 |
| SEC-51 | Read the secret notifications are signed with | works (refused) | Write-only, in the setting, all settings and the audit log |
| SEC-60 | Read a private answer, or approve an application, from another site | works (refused) | Nine paths: no origin allowed, no credentials, preflights not granted |
| SEC-61 | Frame the app or the docs, or run a foreign script in them | works (refused) | `default-src 'none'`, `script-src 'self'`, `frame-ancestors 'none'`, by header |
| Hand | Get markup into the app through names, titles, notes, messages, descriptions and labels | works (shown as text) | Chromium, seven pages: both lists, a dashboard, a monitor, the keys, Explore, and the consent page with an application's name and parameters. No element came into being, and direction characters are gone from the application's name |
| Hand | Read answers, approve an application or frame a page from another site | works (refused) | Chromium: three requests from another origin refused, `/explore` and `/docs` not shown in a frame |
| Hand | Take the key out of the browser's storage later | works | Only in the tab's `sessionStorage`; not in `localStorage`, a cookie or the address |
| SEC-62 | Rely on private answers being marked as such | broken | SEC-F5 |
| SEC-70 | Get round a route's check with another spelling of its path or a method in a header | works (refused) | 18 spellings, among them a path of 15,000 characters, and three override headers |
| Hand | Set limits on receivers and delivery attempts that are too high | works (refused) | More than 64 receivers and more than 50 attempts are refused |
| SEC-81 | Give one receiver any number of destinations | broken | SEC-F10 |
| Hand | Send a body larger than a service allows | works, with a caveat | 5 MB: 413 from the ruler, 400 from query, but only once it is read: SEC-F12 |

## Findings

No blocker. One major, eleven minor.

### SEC-F1 (major): a webhook's address, credential included, is shown to `monitors:read`

For Discord, Microsoft Teams and many others the path of a webhook's address *is* the credential.
Whoever has it can post into that channel as viz. `monitors:read` is the scope given to read-only
agents and dashboards.

- **Reproduce.** With `monitors:write`, `PUT /api/v1/monitors/notifier` with a receiver whose
  `webhook_configs[0].url` is `https://hooks.invalid/services/IN-THE-PATH`. With a `monitors:read` key,
  `GET /api/v1/monitors/notifier`: the address comes back whole. Seen; test SEC-32.
- **Should be.** `docs/pages/50-dashboards-and-monitors.md:70`: "`GET` shows every secret redacted";
  `ruler/README.md:173`: "secrets and secret-bearing URLs redacted on the way out";
  `contracts/control.ts:46`: "May carry a credential in its path or query: treat the whole URL as secret."
- **Cause.** `ruler/src/amconfig.ts:491` calls `redactUrl(w.url, false)`, which cuts the query and the
  user name but keeps the path. Slack addresses (`:493`) are cut whole.
- **Fix.** Pass `true` there as well: one line and a test. An address sent back in its cut form already
  keeps the stored one (`isRedacted`).
- **Repaired in #50** (D112, `53833f58`): a read shows the scheme, the host and a mark that changes with the address, never
  the path; control's setting for the default destination does the same. SEC-32 passes on a stage (2026-12-31).

### SEC-F2 (minor): a rotation with the smallest overlap ends the old secret at once

- **Reproduce.** `POST /api/v1/control/keys/{key}/rotate` with `{"overlapSeconds": 60}`, then use the
  old secret. Seen with a key every service had accepted 60 times in a row: 352 of 637 requests with the
  old secret were refused during the overlap, by all five services: from the first 4 s on by four of
  them, and from 26 s on by the ruler. With 90 and 120 s, none was. Test SEC-07.
- **Should be.** `docs/pages/60-keys-and-scopes.md:46`: "`overlapSeconds` (60 to 604,800) keeps the old
  secret working that long, so a sender can switch without a gap." Many senders drop what is answered 401.
- **Cause.** `control/src/tenant.ts:319` removes a record from KV when its end is less than 61 s away,
  because KV takes no shorter expiry. An overlap of 60 s is always that close when it is written. No
  component test uses an overlap that short.
- **Fix.** Raise the minimum to 120 s in `control/src/ops-keys.ts:328`, the description and the docs (a
  few lines), or write such a record with KV's shortest expiry and delete it when the overlap ends.
- **Repaired in #48** (D114): the record says when each secret ends, and is cleared from KV later. CTL-13 and ING-08
  rotate with 60 s and pass on a stage (2026-12-31).

### SEC-F3 (minor): Slack notifications carry label values as markup

A label value or an annotation that contains `<!channel>` alerts everybody in the channel, and
`<https://…|text>` is shown as a link with a text of the sender's choice. Label values come from
whoever sends telemetry, and often from what a stranger typed into a request.

- **Reproduce [local].** `slackPayload` with the label `service: "<!channel>"` returns the text
  `[FIRING:1] Errors (service=<!channel>)`. Nothing was sent to Slack. Test SEC-24.
- **Should be.** Slack's documentation ("Escaping text", read 2026-12-24): `&`, `<` and `>` "must be
  converted to HTML entities if they're not going to be used for their parsing purpose."
- **Cause.** `ruler/src/payload.ts:109-124` puts labels and annotations into the message as they are.
- **Fix.** Replace the three characters in every value that goes into the message; about five lines and
  a test.
- **Repaired in #50** (`0b37788f`): `&`, `<` and `>` are escaped in every value that goes into a Slack message; tests
  and mutants in `ruler/`.

### SEC-F4 (minor): a revoked key can work longer than the documented 60 s, and an expired one goes on for up to a minute

- **Seen.** Keys in constant use, last accepted after they were disabled or deleted (four runs): query
  83.6, 39.4, 53.1 and 53.2 s; ingest 40 to 42 s; ruler 38 to 41 s; the agent surface and control
  never. After `expiresAt` (one run, 02:42 UTC): query, ingest and ruler for up to 54.1, 54.0 and 52.7 s;
  after a rotation overlap (one run): query for 42.9 s. All from one place; other Cloudflare locations were
  not measured.
- **Should be.** `docs/pages/60-keys-and-scopes.md:49` and `20-mcp.md:195`: "within 60 s"; line 42 says of
  `expiresAt` that the key "stops working by itself", and nothing of a delay.
  `control/README.md:243` says the truth: "roughly 0 to 120 s, and longer if KV is slow".
- **Cause.** `edge/src/auth.ts:31`: each isolate keeps a key for 60 s, on top of KV's own delay. The
  record does not hold the key's end (`parseRecord`), so the edge cannot check it.
- **Fix.** Say "usually within a minute, at most a few" in the two pages; and put the end into the record,
  so that at least an expiry is exact (about ten lines, and a field in the contract). Without a test: the
  measurements fall on both sides of 60 s, so a test of that bound would fail at random.
- **Repaired in #41 and #48** (D114): a record says when the key ends, so an expiry is exact; a service keeps a record for
  20 s and asks KV for one at most 30 s old, which is where the pages' "within 60 s" comes from. Measured again on a stage
  (2026-12-31, from one place; each key in use three times a second at every service from 15 s before): two keys that were
  disabled and two that were deleted were last taken 4.7 to 5.6 s after control's answer by the query service, 5.0 to 11.7 s after it
  by ingest and 4.4 to 7.1 s by the ruler, and not once by control and the agent surface. Two keys whose `expiresAt` came were taken by nobody after it.

### SEC-F5 (minor): private answers and the connection are not marked as private

- **Seen.** Answers of the query service (Prometheus, Loki and Tempo APIs) and of the ruler have neither
  `Cache-Control: no-store` nor `X-Content-Type-Options: nosniff`; control and the agent surface send
  `no-store`. No answer has `Strict-Transport-Security`, the public pages of production included. On
  the stage (workers.dev) the API answers over plain `http://` too: 401 without a key, and I sent none;
  production redirects a page to https. Test SEC-62.
- **Should be.** My judgement, and what control already does. The risk is small: a shared cache may not
  keep an answer to a request with `Authorization` (RFC 9111 §3.5). A sender set up with `http://` on a
  workers.dev deployment sends its key in the clear and is never told.
- **Cause.** `query/src/index.ts:130-134`, `ruler/src/http.ts:65`; the gateway does not look at the scheme.
- **Fix.** Two headers in the two helpers; in the gateway, HSTS, and a refusal of `http:` for the API. A
  few lines each.
- **Repaired in #45** (query), **#50** (ruler) and with this file (the gateway sets `nosniff` on whatever a service
  answers). Plain `http://` is refused for the API, and the canonical host sends HSTS (D137, #45). SEC-62 passes on a
  stage (2026-12-31).

### SEC-F6 (minor): a webhook that can never be delivered is accepted

- **Seen (dry runs).** `https://127.0.0.1/`, `https://10.0.0.1/`, `https://[::1]/`, `https://localhost/`,
  link-local and `.internal` addresses are accepted by the notifier and by control's setting. The
  notifier also takes `http://`, which control refuses. Test SEC-31.
- **Why it is only minor.** Cloudflare documents that its edge "blocks direct IP literals […] and hostnames
  that resolve to private, loopback, link-local, broadcast, or internal Cloudflare IP ranges" for
  `fetch()` (compatibility flags page, read 2026-12-24), so I expect no such request to arrive. **I did not
  try it.** What is left: the person learns of the mistake only when an alert is not delivered, and
  notifications over `http://` are readable on the way. Redirects are followed **[read]**
  (`ruler/src/notifier.ts:651` sets no `redirect`), so the address that was saved is not always the one
  that gets the message.
- **Fix.** Refuse literal private addresses and `localhost` when saving, refuse `http:` as control does
  (`ruler/src/amconfig.ts:219`), and send with `redirect: 'manual'`, a redirect being a failure. About 20
  lines with tests.
- **Repaired in #50** (D112): one rule for both places where an address is saved (`contracts/`): `https`, a public host, no
  user name. A redirect is a failed delivery and is not followed; tried on a stage, nothing arrived at the address it
  pointed to. SEC-31 passes there (2026-12-31).

### SEC-F7 (minor): the API description and three sentences of the documentation are not accurate

- **Seen.** `GET /api/v1/status/tsdb`, `GET /api/v1/status/cardinality` and `POST
  /loki/api/v1/label/{name}/values` are served and not in `/openapi.json` (test SEC-05b). The description
  gives `/api/v1/agent*` the security `oauth2` (`docs/lib/openapi.mjs:67-73`), but an OAuth token gets
  401 `wrong-audience` there.
- `docs/pages/20-mcp.md:181` says that `tools/list` "lists only the tools the credential can call". For an
  OAuth token it lists every tool a person could grant, by decision D104 (`mcp/src/registry.ts:41-49`):
  a grant with `read` alone was shown 16 tools, a key with `read` alone 5. Calling one it lacks is refused.
  Seen.
- `docs/pages/60-keys-and-scopes.md` says that services check scopes "exactly as written". The dashboards
  scopes include one another: `dashboards:write` also reads (seen, SEC-04 and SEC-22). Line 9 of the page
  names ingest, query and the monitors' API as taking Basic; control and the agent surface take it too (seen).
- **Fix.** A few lines in `docs/`; no product code.
- **Repaired** with this file: the three operations are described and held to the source by SEC-05b, `/api/v1/agent*` takes
  API keys only (MCP-F13), and the sentences are true.

### SEC-F8 (minor): the runbook link is checked in one of its two places

- **Reproduce.** `POST /api/v1/monitors` with `runbookUrl: "javascript:void(0)"` is a 422; with
  `annotations: {"runbook_url": "javascript:void(0)"}` it is saved, and comes back as `runbookUrl`. Seen;
  test SEC-25.
- **Why it is only minor.** The app makes a link of it (`app/src/monitors/MonitorPage.tsx:551`), but in
  Chromium the React it ships with (19.3.1) had put a harmless address in its place, and a
  click opened and ran nothing: the Content Security Policy refused it too (seen). Notifications pass the
  annotation on to others as it is.
- **Cause and fix.** `ruler/src/monitors.ts:184` checks the field and `:196` takes the annotations as they
  are. Check the annotation with the same rule: two lines and a test.
- **Repaired in #50** (`8c0a11ee`): one check for the field and the annotation. SEC-25 passes on a stage (2026-12-31).

### SEC-F9 (minor): a line break in a monitor's name breaks the export to Prometheus

- **Reproduce.** Make a monitor called `"a\nb: c"` with `noData: "alerting"`, then `GET
  /api/v1/monitors/rulefile?extensions=false`. The file starts with a line `b: c: no_data alerting` that
  is no longer a comment, and a YAML parser refuses the whole file, every other monitor of the tenant
  included. Seen (PyYAML 6.0.3); test SEC-26.
- **Cause and fix.** `ruler/src/http.ts:539` writes names into `#` comments as they are. Replace line breaks
  in them, one line; or refuse control characters in names.
- **Repaired in #50** (`c2ccdc2a`): a comment keeps to its line whatever a name
  holds, and what YAML cannot hold is written as an escape. SEC-26 passes on a stage (2026-12-31).

### SEC-F10 (minor): what one tenant may spend in a given time has no limit

- **Seen.** A receiver with 500 webhooks passes validation (dry run; test SEC-81), though receivers (64),
  routes (256) and attempts (50) have limits: `ruler/src/amconfig.ts:272`, `:280`.
- **Known, and documented as such.** `samples_per_second`, `query_concurrency` and the other `query_*`
  limits are "Stored; nothing reads it yet" (`docs/lib/generate.mjs:87-92`; `design/DECISIONS.md:5648`).
  Each query is bounded (20,000 files, 32 leaves, 30 s); their number is not.
- **Fix.** A limit of, say, 16 destinations per receiver (a few lines). For the rate: let the query service
  read `query_concurrency`, which already has a setting and a range.
- **Since #50** (`e6c9cc41`) a receiver has at most 16 destinations, and attempts and their time have bounds (SEC-81). The
  rest is open: CTL-F4 has the limits that nothing reads, and what a tenant may ask for in a minute is a question for
  the owner of a deployment.

### SEC-F11 (minor): `query` leaves a role mark after a line break

- **Reproduce.** Write a label value that has a line break followed by `Human:` and ask for the series with
  the agent tool `query`: the answer has `\n\nHuman:`, while `describe_metric` breaks the mark
  (`Human∶`). Seen; test SEC-27. The text is still on one line and inside the data fence, so I do not
  think an agent would take it for a turn of the conversation.
- **Cause and fix.** `mcp/src/tools/query.ts:37` quotes the value first, so the rule in
  `mcp/src/untrusted.ts` sees `nHuman:` and no word boundary. Clean the value before quoting it: one line
  and a test.
- **Repaired in #43** (`6664bd61`): what tools show of a tenant's text is cleaned before it is quoted. SEC-27 passes on a
  stage (2026-12-31).

### SEC-F12 (minor): three services read a whole request body before they look at its size

- **Read, not shown.** The query, ruler and agent services take the whole body into memory and then compare it
  with their limit: `query/src/params.ts:16` (1 MiB), `ruler/src/http.ts:170` (4 MiB), `mcp/src/rest.ts:31`
  (1 MiB). Control and ingest stop reading at the limit (`control/src/index.ts:77`, `edge/src/index.ts:60`).
  A body of 5 MB was refused by the ruler (413) and by query (400), as it should be. A request that announced
  20 MB and sent 1 KB had no answer from any service within 8 s, with or without a key, so something in
  front waits for the body and that test shows nothing.
- **Why it matters [modelled].** Cloudflare passes on bodies of up to 100 MB on its smaller plans (from memory), an
  isolate has 128 MB, and the body is held as bytes and again as text. So one request with a valid key could
  end an isolate that is answering other tenants. I did not send one.
- **Fix.** Use control's `readCapped` in the three places; about ten lines each with a test.
- **Repaired in #45** (`8a037d88`, `contracts/body.ts`): all services stop reading at their limit.

## Not tested, and why

- **Delivery of a webhook**, to a private address or through a redirect: it would make the platform send
  requests to third parties or into Cloudflare's network, which was out of scope. SEC-F6 rests on
  Cloudflare's documentation and on reading.
- **Browsers other than Chromium**, and the app's dialogs, editors and exports with hostile text. By reading: the app
  never writes HTML from data, and links in notes must be `http(s)`.
- **The time a comparison of keys takes.** The code compares hashes without an early exit, also for an
  unknown key id **[read]**.
- **OAuth client documents given by URL.** They had two adversarial reviews (`design/REVIEW.md`, A1 to A8 and
  B1 to B3), which I did not repeat.
- **Revocation and expiry from other Cloudflare locations.**

What I read and did not follow up went to the owner and is not in this file.

## What I ran

- **The suite** (`node e2e/run.mjs --url <stage> --keys <dir> --only security`, Node 22.24.0), on 2026-12-24 between 01:43 and
  03:28 UTC: seven runs, the last three green (24, 27 and 27 tests; the last is the file as committed, `ce7a7b60`). The first two
  failed by mistakes in the tests, the fifth by a race in SEC-23, which is removed.
- **The tests of what was broken**, ten, twice: ten of ten failed, each for the reason its finding gives.
- **Whether the tests can fail.** A script changed single requests or answers so that viz looked broken in one way. For each
  of 55 such faults, at least one for every test, the test that guards the property was run alone, and failed for the
  reason meant. This shows that the tests see such faults, not that viz was ever changed: I had no stage of my own to break.
- **In a browser**: Playwright 1.63.0 with Chromium 159.0.8154.112, two short scripts, 02:30 and 02:45 UTC.
- **By hand**, with Node and `curl` against the stage: about 100 paths in seven methods without a key; the other tenant's
  ids on control, ruler and OAuth; revocation (8 keys, four of them in constant use), expiry (2) and rotation (3);
  webhook addresses as dry runs; the headers of every service; hostile text in names, titles, notes, messages and labels.
- **Load**: at most ten requests at a time, a few per second for most of it. No load test.
- **Not explained:** two GETs, at about 02:13 and 02:17 UTC, had no answer within 60 s, and the harness's retry got one. 600 GETs
  at 02:18 showed no such case (median 37 ms, slowest 245 ms).
- **For the reviewer of ingest:** `POST /loki/api/v1/push` answered 204 and stored nothing when the streams had neither
  `stream` nor `values`.
- **Mistakes of mine.** A clean-up deleted a key that a teammate's suite had made in the other tenant; it matches my own names only
  now. A probe sent the stage's own key in the address of 24 requests, where a log may keep it; SEC-06 makes a key for that
  and deletes it.
- **Cost**: nothing was deployed. The requests fell on the stage that was already there, which is deleted.
