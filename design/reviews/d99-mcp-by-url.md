# Security review of MCP clients added by URL (D99 to D105)

The reviewer's report of 2026-12-10, whole (Adversarial security review: MCP OAuth (D99–D105)). What became of each finding: `design/REVIEW.md`, "Security review of MCP clients added by URL (D99–D105, 2026-12-10)".

Branch `claude/cloudflare-observability-platform-ibaqya-mcpauth`, head `091c543`, reviewed against `origin/main`
on 2026-12-10. The reviewer did not write the change and read only what the repository records (AGENTS.md,
D70, D75, D99–D105, DESIGN.md, control/README.md, mcp/README.md, the diff). The worktree was not edited.
Mutants and probes ran on a `git archive` copy under this directory, each run with its own vitest
`--fsModuleCachePath`, at most 2 workers, under the machine lock, with the Cloudflare variables unset.

## Verdict

**Merge after fixes.** No finding lets an attacker get a token, reach another tenant, widen a grant,
bypass `agentsMayApply` or make the server follow a redirect or read past its bounds. One medium finding
(A1) needs fixing first: any single network can stop Claude, ChatGPT and VS Code from connecting by URL
at its Cloudflare location. Fix it, and add the two missing tests (A8). The low findings can be fixed
now or recorded as known risks in `control/README.md` and `mcp/README.md`.

## Findings

### A1. Medium: anyone can drain the per-host CIMD fetch budget and block the real clients' documents

- **Where:**
  - `control/src/cimd.ts:204`, the `limitDocumentFetch(env, host)` call;
  - `control/src/cimd.ts:202`, where an expired cache entry is dropped before the limiter;
  - `control/src/ratelimit.ts:315`, which keys the budget `d:<host>` in `OAUTH_RL_SOURCE`, 120 per 60 s per location;
  - `control/src/ratelimit.ts:265`, the pre-existing rule that Workers egress is not counted by source.
- **Attack:** the budget is keyed by host alone, and fetches that fail count against it just as fetches that succeed do.
  1. From one IPv4 address, send `GET /oauth/authorize?client_id=https://claude.ai/x<i>&redirect_uri=https://a.example/cb&...`
     120 times a minute, with a different `i` each time.
  2. Each request is a cache miss (a 404 is never cached), so each one spends a unit of `d:claude.ai`.
  3. 120 requests a minute is also exactly what the per-source limit allows that address, so the attacker's own budget is not the limit.
  4. For the rest of the minute, at that Cloudflare location, every person whose isolate does not hold
     `https://claude.ai/oauth/claude-code-client-metadata` gets a 503 page: "fetched documents from
     claude.ai too often".
  5. The same works against `chatgpt.com` and `vscode.dev`, and against every tenant at once.
  6. From a Worker it is cheaper still: requests from Workers egress are not counted by source at all.

  The client never sees the 503: it is a page for the person, so the client does not fall back to DCR.
- **Reproduced:** with the test limiter (limit 5), five `clientDocument` calls for 404 paths on one
  host, then the real document URL on the same host: `{"ok":false,"transient":true,"why":"This server
  fetched documents from claude….example.com too often in the last minute.","retryAfterS":60}`.
  The probe file was removed afterwards.
- **Fix:**
  - Key the low budget by URL (`d:<sha256(url)>`), and keep a larger host budget that only failed fetches spend.
  - When the limiter refuses, use the last valid copy (stale-if-error): keep the expired entry until a
    new fetch succeeds, and drop it only when the document turns invalid.
  - Optionally, pre-seed or pin the known clients' documents.
  - Add a test: N failing paths on one host must not block a URL on it that was valid before.

### A2. Low: the unauthenticated authorization page reports the status of an arbitrary https fetch

- **Where:** `control/src/cimd.ts:216–237` (`why` strings) and `control/src/oauth-http.ts:266`.
- **Attack:** `GET /oauth/authorize?client_id=https://target.example/any/path` answers, with no credential, with one of:
  - "HTTP 404", "HTTP 401" or "HTTP 403";
  - "answered with a redirect (HTTP 302)";
  - "not served as JSON";
  - "larger than 5120 bytes";
  - "not valid JSON";
  - "names another client_id".

  This lets anyone probe paths on any public https host from Cloudflare's egress addresses. Hosts that
  allowlist Cloudflare, or that rate-limit by client address, see viz instead of the prober. The
  amount is bounded by A1's limits, and port 443 only. The draft says the result of a failed fetch must
  not go back to the client. Here it goes back to the browser, which is the attacker.
- **Fix:** for an untrusted requester, answer two messages only: "could not be fetched, try later"
  (transient) and "is not a usable client document" (terminal). Log the detailed reason for the operator
  without the URL, or show it only for a 2xx JSON response.

### A3. Low: an older snapshot can roll a bound CIMD client back to redirect URIs it has since dropped

- **Where:** `control/src/ops-oauth.ts:261–266` (age check only) and `:322–325` (UPDATE from the snapshot).
- **Attack:**
  1. A client removes a redirect URI from its document, for example a host it lost.
  2. Within 60 minutes of an earlier authorization page, a request handle carrying the older snapshot is approved.
     The person may approve an older pending link, or an attacker may send one.
  3. The approval rewrites the bound row's `redirect_uris` and `name` to the older document.

  The isolate cache can be up to 3,600 s old when the snapshot is made, so the URIs approved may be up to about 2 hours stale.
  Existing grants are not affected, and a person still approves.
- **Fix:**
  - Store the snapshot's `iat`, or a document hash with its `iat`, on the client row.
  - Refuse, or ignore for the UPDATE, a snapshot older than the stored one.
  - Do not cache a document past the next authorization for a client already bound. Alternatively, cap `cacheMaxSeconds` for this use at the 300 s default.

### A4. Low: D101 can evict a DCR client that keeps its client id, and it then cannot be approved again

- **Where:** `control/src/ops-oauth.ts:273–279` (eviction), and the 24 h check at `:268–270`, which applies only to unbound clients.
- **Failing input:** a DCR client that persisted its `vzk1.` id more than 24 hours ago, whose grant has ended,
  in a tenant at 50 clients. Another approval evicts it, which is now possible at any time after its grant ends
  (before D101 it was kept for 30 days). Its next approval fails 422 `registration-expired` ("Ask the
  application to connect again"). That error reaches the approving person, not the client. The authorize page
  does not check the age, so the client is never told to register again.

  Grants of the evicted client stay as rows with no client and show as "unknown application" until they are deleted.
- **Fix:**
  - Evict only clients whose last grant ended more than some days ago, or prefer CIMD clients and DCR clients
    registered in the last 24 hours, because both can bind again.
  - Alternatively, make the authorize page refuse an unbound registration older than 24 hours, so the client
    re-registers when its user retries.
  - Record the remaining case in the README.

### A5. Low: D102 brings back any grant approved for `https://vis.bitcru.sh/mcp` before D75, without a person acting

- **Where:** `control/src/ops-oauth.ts:445` and `:477`, where `servedResource` now accepts the alias resource.
- **Attack:** a refresh token for such a grant was answered `invalid_grant` from D75 on. Under D102 it is
  accepted again, at vis only, if the grant has not expired (90 days) and was used within 30 days
  (the idle sweep). People who reconnected after D75's notice probably left the old grant unrevoked. A copy of its
  refresh token, if one leaked, works again. The repository contradicts itself on whether this can happen in production:
  - `control/README.md` says the OAuth endpoints have not run on Cloudflare;
  - DESIGN.md says control was deployed to production on 2026-11-28.
- **Fix:** accept alias-resource grants only if they were created after the D102 release (a `created_at`
  cutoff in `servedResource` for grants), or revoke pre-D75 vis grants in a migration with an audit row.
  Then state in D102 which of the two is true.

### A6. Low: following the cursor of `propose_dashboard_change` stores another proposal

- **Where:** `mcp/src/tools/write.ts:164` (`cursorOf`) and `:282–291`. Paging re-runs the whole call, including `POST …/proposals`.
- **Reproduced:**
  1. `propose_dashboard_change` with 12 named changes and `max_tokens: 200` returned "Truncated… Call again with cursor …".
  2. Calling again with that cursor returned a second "proposal … created".
  3. `GET /proposals` listed 2 open proposals.

  An agent that follows the cursor duplicates proposals and can fill `maxOpenProposalsPerDashboard`.
  `apply_dashboard_change` with a cursor re-applies too, and is stopped only by the stale base (409) or by `dashboard-exists`.
  The behaviour predates the branch (it was `write_dashboard`), but D105 claims each tool's effect is true
  of every call.
- **Fix:** a writer does not page its own write. Either:
  - put the proposal or revision id in the cursor and, when a cursor is present, re-read the result from it instead of writing again; or
  - return the bounded summary without a cursor, and say `idempotent: false` with a note.

  Add a test that counts proposals after following a cursor.

### A7. Low: the consent page says the document's host is verified without saying what that is worth

- **Where:** `control/src/oauth-http.ts:320–323`.
- **Attack:**
  1. A document at `https://<user>.github.io/claude/client.json`, `*.pages.dev`, `*.workers.dev` or `*.vercel.app`
     names itself "Claude Code". These hosts serve user files as `application/json`.
  2. The page says "viz fetched the application's description from <user>.github.io: that address is verified".
  3. Conversely, `client_id=https://claude.ai/oauth/claude-code-client-metadata` with
     `redirect_uri=http://localhost:<any port>/callback` (D100) shows "claude.ai … verified", while the code goes to
     whatever listens on that port.

  The loopback warning is present. Nothing says that the redirect host differs from the document host.
- **Fix:**
  - Change the wording to "fetched from X; anyone who can publish files at X could have written this".
  - Add a line when the redirect URI's host differs from the client id's host. The draft recommends showing this.

### A8. Low: tests with no teeth (mutation survivors, below)

- **K10:** if the snapshot and its age were required only for unbound CIMD clients, no test would fail. The
  test "approve refuses … missing, forged, for another client, or older than the limit" runs before the client is bound.
  - Fix: run the same variants again after a first approval has bound the client (`cimd.test.ts:505`).
- **K30:** the "at least two DNS labels" rule (`control/src/cimd.ts:78`) has no test of its own. `https://printer/x`
  passes every test when the rule is weakened.
  - Fix: add single-label, non-special names to the refused list.

## Mutants

The mutants were applied one at a time to the copy, never to the worktree, and the copy was restored after each one.
Each mutant ran against two groups of suites, each with a fresh module cache:
- control: `cimd`, `loopback`, `alias`, `oauth`, `moved` (169 tests; the unmutated copy passed 169 of 169);
- mcp: `oauth`, `annotations`, `write`, `clients`, `protocol` (73 tests; 73 of 73 unmutated).

These mutants are mine; they do not repeat the author's C1–C24. Results are in `results.tsv` and the logs in `logs/`.

| # | Mutant | Result (tests failing) |
|---|---|---|
| K1 | per-host limit keyed by the whole URL | killed, `cimd` per-host limit (1) |
| K2 | cache entry used after its expiry | killed, `cimd` cache (2) |
| K3 | cache keyed by path only (cross-host poisoning) | killed, `cimd` cache LRU (1) |
| K4 | body read without the deadline | killed, `cimd` trickling body (1, after 60 s) |
| K5 | normal-form check `u.href !== id` removed | killed, `cimd` URL rules (3) |
| K6 | printable-ASCII check removed | **survived: equivalent.** Tabs and newlines are stripped and spaces and non-ASCII characters percent-encoded or punycoded by the parser, so `href !== id` refuses the same inputs |
| K7 | `client_secret` in a document accepted | killed, `cimd` (1) |
| K8 | shared-secret method accepted | killed, `cimd` (1) |
| K9 | `none` method not required | killed, `cimd` (1) |
| K10 | bound CIMD client: snapshot presence and age not checked | **survived: real gap (A8)** |
| K11 | bound CIMD client keeps its stored redirect URIs | killed, `cimd` end to end (1) |
| K12 | eviction DELETE omitted | killed, `oauth` D101 (2) |
| K13 | eviction DELETE without `tenant` in WHERE | **survived: equivalent.** One tenant per object; the code as written names the tenant |
| K15 | eviction counts an expired grant as live | killed, `oauth` D101 (1) |
| K16 | eviction not recorded in the audit row | killed, `oauth` D101 (1) |
| K17 | client bound checked with `>` (51 clients) | killed, `oauth` D101 and bounds (3) |
| K18 | introspection accepts any served resource (a vis token at viz) | killed, `alias`, `moved` (2) |
| K19 | grant stores the origin's resource, not the one requested | killed, `alias` (1) |
| K22 | authorize: `redirectProblem` pre-check removed | killed, `loopback` (1) |
| K25 | per-host limiter skipped | killed, `cimd` (1) |
| K30 | single-label hosts accepted | **survived: real gap (A8)** |
| K36 | code exchange skips the served-resource check | killed, `moved` (1) |
| M1 | `resourceConfig` ignores the alias host | killed, `clients` (3) |
| M2 | `resourceConfig` trusts any Host | killed, `clients` and others (15) |
| M3 | OAuth step-up 403 skipped | killed, `oauth` (3) |
| M4 | dispatcher scope check removed | killed, `oauth`, `write` (3) |
| M5 | apply: `mayApply === false` check removed | killed, `write` (1) |
| M6 | apply: both `mayApply` checks removed | killed, `write` (3) |
| M7 | preview of an edit is not a dry run | killed, `write`, `annotations` (7) |
| M8 | preview of a new dashboard is not a dry run | killed, `annotations`, `write` (2) |
| M9 | `write_dashboard` resolves to the apply tool | killed, `annotations` (1) |
| M10 | apply tool needs only `dashboards:write` | killed, `annotations`, `write` (3) |
| M11 | OAuth lists only the grant's tools (D104 reverted) | killed, `annotations`, `oauth` (3) |
| M12 | root PRM answers /mcp's document | killed, `clients`, `oauth` (2) |
| M13 | apply tool's own `dashboards:apply` check removed | **survived: equivalent.** The dispatcher checks the tool's scopes, which include `dashboards:apply` |
| M16 | introspection always asks for the origin's resource | killed, `clients` (2) |

36 mutants: 31 killed, 5 survived. Of the 5, two are real gaps (K10, K30) and three are equivalent (K6, K13, M13).
No mutant was run on the gateway: the author's D102 gateway mutants cover it, and this review read its code.

## What I checked and found sound

### CIMD URL parsing (`clientIdUrlProblem`)

The only check is `new URL(id).href === id`, together with an ASCII-only rule, and the parser that checks
the string is the one `fetch` uses. So every rewriting form is refused, as probed with the WHATWG parser:
- backslashes (`\@`, `https:/\`) and tabs or newlines;
- percent-encoded hosts and percent-encoded dot segments (`%2e%2e`);
- upper case, `:443`;
- `0x7f.1`, `127.1`, `2130706433`.

Also:
- `[…]` literals, including IPv4-mapped addresses, are refused; IPv6 zone ids do not parse.
- A trailing dot leaves an empty label, which is refused.
- Userinfo, query, a bare `?` and a bare `#` are refused.
- Special-use TLDs are refused, and so are the deployment's own hosts, compared exactly.

A query is never allowed, so a fetch cannot re-enter `/oauth/authorize`. A name on another account that
points at viz by CNAME is refused by Cloudflare itself. Stage deploys expose only the gateway on workers.dev,
and that is the stage's `PUBLIC_URL`, which is refused as an own host.

### The fetch

- Only `redirect: "manual"` is used, and every 3xx is refused.
- One AbortController deadline covers both the headers and the streamed body; mutant K4 proves the second part.
- The body is capped while it streams, after decompression. `Content-Length` is checked first, and a header that is not a number falls back to the stream cap.
- 200 only. JSON media type only, either `application/json` or `+json`.
- The body is decoded as strict UTF-8.
- Errors are never cached. No body content is echoed back.

`global_fetch_strictly_public` is the default from compatibility date 2026-08-04: I read this from the
workerd 1.20261117.1 binary's flag table, so it is secondary evidence. Control's compatibility date is 2026-10-01, so
same-zone fetches go through the front door rather than straight to an origin. Resolution to private
addresses cannot be checked in a Worker, and D99 says so honestly.

### Cache

The cache is keyed by the exact URL, holds only valid documents, and is bounded by entry count, TTL and LRU.
The documents are public, so there is nothing to poison across tenants.

### Snapshot

- It is HMAC-SHA-256 under a key derived by HKDF with its own salt, separate from the registration and credential keys.
- `vzd1.` cannot be confused with `vzk1.`.
- It is verified in constant time with `crypto.subtle.verify`.
- It signs `{v, cid, name (cleaned), uris, iat}`. `cid` must equal the request's `client_id`, and the age is at most 60 minutes, checked for bound and unbound clients alike.
- It may be replayed across tenants, which is harmless because the document is public.
- `redirect_uri`, scope and challenge are not signed. They are checked again at approval against the snapshot's URIs and the approver's key, as for DCR.
- The approval fetches nothing, so there is no TOCTOU between what the person read and what is bound.
- The token endpoint takes the URL as an opaque string that must equal the grant's client.

### Loopback any-port rule (D100)

- It applies only to `localhost`, `127.0.0.1` and `[::1]`, with the same host as registered and the same path and query.
- `localhost.evil`, `127.0.0.2`, `LOCALHOST`, `[0::1]`, `localhost:1@evil` and `:99999` all fail. Some fail the regex, some fail `redirectProblem` (which still runs at approval in `decodeRequest`), and some fail URL parsing.
- The code is bound to the exact URI, and the token endpoint compares it exactly.

### Audience and issuer (D102)

- Each grant stores one resource, and introspection compares it exactly. A vis token is `audience`-inactive at viz and the reverse is also true; K18 shows the test catches this.
- The token endpoint refuses another `resource` as `invalid_target`.
- There is one issuer, and `iss` is that issuer.
- The PRM on vis names viz as the authorization server, and the AS paths on vis are 308 to viz, so there is no mix-up.
- The host only selects the audience string. The tenant still comes from the credential.
- An unreadable alias list fails closed in control, mcp and the gateway.
- `configure.mjs` gives the list only to Workers that declare it, writes `[]` in stages, and refuses overrides from stage vars.

### Root PRM 404 (D103)

It is correct under RFC 9728 §3.3, and every 401 names the path form.

### Eviction (D101)

- It is inside the approval's transaction and rolled back by `dryRun` and by any later refusal.
- `tenant` is named in every WHERE: the DELETE, the subquery and the UPDATE.
- A pending code implies a live grant, so it is protected, and so is a suspended grant.
- Only an admin person's approval can trigger an eviction.
- The audit row carries `evictedClient`.

### Tools (D104 and D105)

- Listing more tools grants nothing. Step-up returns 403 before dispatch, and the dispatcher checks scopes again, so an oversized or batched body that skips step-up still hits the dispatcher.
- Preview is a control-plane `dryRun`: a rolled-back transaction, with no proposal or audit written. M7 and M8 are caught.
- Apply needs `dashboards:apply`, a `mayApply === true` answer from `whoami`, and control's own agent-to-proposal rule. These are three independent layers.
- The annotations match behaviour, and the old name `write_dashboard` fails closed with a pointer to the new tools on both MCP and REST. No other reference to it remains outside tests and docs.

### Protocol era

- The 401 comes before version negotiation and the header checks.
- A mismatched `Mcp-Name` or `Mcp-Method` is -32020, and the tool is not run.
- Step-up reads the same body the SDK dispatches, so a header that disagrees cannot bypass a scope check.

## Housekeeping

The scratch tree, which held symlinked `node_modules` and its caches, was deleted at the end. This file,
`mutants.json`, `mutate.mjs`, `results.tsv` and `logs/` remain under this directory. No server was
started, nothing was deployed, and `/home/user/viz-mcpauth` is unchanged (`git status` is clean).
