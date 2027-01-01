# Security review of MCP clients added by URL, round 2

The reviewer's report of 2026-12-10, whole (Round 2: re-check of the fixes (head `4e8abf2`, diff `091c543..4e8abf2`)). What became of each finding: `design/REVIEW.md`, "Security review of MCP clients added by URL, round 2 (2026-12-10)".

I read the dispositions in `design/REVIEW.md` and D99, D101 and D102 as rewritten, and the source diff.
Probes and mutants ran on a fresh `git archive` copy under `round2/`. Each run had its own module cache,
at most 2 workers and the machine lock, with the Cloudflare variables unset. The unmutated copy passed
180 of 180 control tests (`cimd`, `loopback`, `alias`, `oauth`, `moved`) and 74 of 74 MCP tests
(`oauth`, `annotations`, `write`, `clients`, `protocol`). The probe files were deleted after their runs,
and the worktree is unchanged.

## Verdict, round 2

**Merge after fixes.** A2, A5, A6, A7 and A8 are fixed, and the fixes hold. A1 is fixed for documents a
cache may keep, but not for documents served `no-store` (B1, medium). The stale copy that A1 added can be
pinned by an attacker after its owner withdraws or changes it (B2). The A3 fix compares the time a
snapshot was signed, not the time the content was fetched, so a cached or stale copy still rolls a client
back (B3, reproduced). Fix B1 to B3, and add the tests named in B5. B4 and B6 can be recorded as risks.

## The earlier findings

| Finding | Round 2 |
|---|---|
| A1 | **Partly fixed.** The made-up-path attack on a host is gone: failing paths spend only `d:f:<host>`, and my mutant N18 (key by host again) is killed by the reviewer's own reproduction. The residual the author states holds: some 1,200 failures a minute block a *first* fetch on that host, per isolate that saw a failure. Two new problems remain, B1 and B2 |
| A2 | **Fixed.** One text for every terminal failure and one for every transient one; the detail goes only to the log, without the URL. Mutant N13 is killed. What is left is a two-way oracle, low and acceptable: a 503 means 5xx, 429, a timeout or the network, a 400 means anything else, plus the response time |
| A3 | **Fixed for snapshots made at different times, but not for content fetched at different times (B3).** Mutant N4 is killed; mutant N5 survives (B5) |
| A4 | **Fixed as designed, with a cost the decision does not state (B4).** Mutants N8, N9 and N10 are killed |
| A5 | **Fixed.** `grantServed` applies the cutoff at code exchange, at refresh and at introspection. Origin grants are unaffected, and the cutoff falls exactly between D75's release and D102's. The production claim holds as far as the repository records it (secondary): `deploy/README.md` ("The first release over the 2026-11-19 production") says the owner deployed fb77292 on 2026-11-19 with `OAUTH_CLIENT_KEY` set and `/oauth/register` advertised, and fb77292's `control/wrangler.jsonc` has `PUBLIC_URL` `https://vis.bitcru.sh`. So any grant from then until 2026-11-28 is for the vis resource, and the cutoff refuses it. Mutants N6, N7 and N19 are killed. N20 (the cutoff skipped at code exchange) survives, but is unreachable today: a code lives 12 minutes, and every pre-cutoff code expired before the cutoff was written |
| A6 | **Fixed.** A writer refuses a cursor before anything is written, and issues none. Mutants N16 and N17 are killed. One small leftover is noted in B6 |
| A7 | **Fixed.** The wording is right, and a NOTE line appears when the redirect host differs from the publisher's host (always so for loopback). Mutant N15 is killed |
| A8 | **Fixed.** K10 is killed (1 test) and K30 is killed (3 tests), rerun here |

## New findings

### B1. Medium: a `no-store` document, such as VS Code's, can still be blocked by one network

- **Where:** `control/src/cimd.ts:222` (`limitDocumentFetch(env, id)`, keyed `d:u:<hash>` in `OAUTH_RL_SOURCE`, 120 a minute per location).
- **Attack:** a document served `no-store` is never cached, so every authorization for it is a fetch, and every fetch spends the one per-URL budget that all networks share.
  1. Request `GET /oauth/authorize?client_id=https://vscode.dev/oauth/client-metadata.json&…` 120 times a minute from one IPv4 address. That is exactly that address's own per-source limit.
  2. This spends `d:u:<vscode url>` at that location.
  3. Every VS Code user there then gets the 503 "try later" page.

  The stale copy does not help, because `no-store` keeps none. The author's own record (`cimd.test.ts:366`) says VS Code's document is `no-store,no-cache,max-age=0`. From Workers egress, which is not counted by source, it is free.
- **Reproduced:** with the test limiter (5), five fetches of a `no-store` document, then the victim's request: `{"ok":false,"transient":true,"why":"This document was fetched too often in the last minute.","retryAfterS":60}`, with 5 fetches made.
- **Fix:** key the per-URL budget by source network too (`d:u:<hash>:<network key>`), so a network can spend only its own share. The target host stays bounded by each network's limit and the failure budget. Otherwise, give URLs whose last fetch succeeded a much larger budget. Add the probe above as a test.

### B2. Low-medium: the stale copy can be pinned after its owner withdraws or changes the document

- **Where:** `control/src/cimd.ts:214–223` and `:240`, `STALE_MAX_MS` = 24 h at `:140`.
- **Attack:** the failing-host gate at `:219` stops *every* fetch on the host, including a URL whose held copy is past its freshness, and then serves that copy.
  1. The owner of `https://h/client.json` takes the document down (404) or narrows its `redirect_uris`, for example after losing a redirect host.
  2. Anyone keeps `d:f:h` spent with failing requests for made-up paths on `h`: about 1,200 a minute per location, or free from Workers egress.
  3. Every isolate holding the old copy keeps serving it without ever fetching again, for up to 24 h past its freshness.

  With no attacker, the next fetch would see the 404 and drop the copy. The same applies to a document that turns `no-store`. It also applies to poisoning: a copy fetched during a short compromise of the client's host, or a poisoned CDN entry there, lives up to 25 h instead of 1 h, and can be held there on purpose.
- **Reproduced:** a document was fetched with `max-age=300`, then the owner served 404. Nine failing paths on the host followed, 400 s later. A request for the document then returned `{"ok":true,…,"fromCache":true,"stale":true}`, and no fetch of it was made.
- **Fix:**
  - Let a URL with a held copy bypass the failing-host gate, so it is fetched under its own per-URL budget. A refusal by that budget can only come from requests for the URL itself, and in the isolates they reach those requests find the withdrawal.
  - Serve the stale copy only when the URL's own fetch fails transiently, or when its own budget refuses.
  - Shorten `STALE_MAX_MS` (1–6 h).
  - Say on the consent page when the description is a stale copy (`stale: true` is returned but never used).

### B3. Low: the A3 fix is bypassed by a cached or stale copy, because a snapshot is stamped when it is signed, not when the content was fetched

- **Where:** `control/src/oauth-http.ts:319` (`iat: Math.floor(Date.now() / 1000)` for content that may come from the cache) and `control/src/ops-oauth.ts:284` (`newer` compares that `iat` with `registered_at`).
- **Attack:**
  1. Isolate X holds the old document (URIs A and B, `max-age=3600`). The owner then drops B.
  2. A person approves a request whose snapshot came from another isolate with the new document, which sets `registered_at`.
  3. Any authorization page served by X signs the old content with the current time. It is "newer", so approving it rewrites the client to A and B again and issues a code for B.

  The window is the cache lifetime (up to 1 h), or up to 25 h with B2's stale copy.
- **Reproduced:** row `New, [A]` after the fresher approval. Then authorize, redirecting to the dropped `https://app.example.com/dropped`, was served from X's cache and approved with **201**. The row became `Old, [A, B]`.
- **Fix:** carry the content's fetch time in `Cached`, and sign it in the snapshot as its own field (`fetched`) beside `iat`. Order bound-client updates by `fetched` and store that in `registered_at`. Optionally refuse a snapshot whose `fetched` is more than a short time older than `iat`, or show it as stale.

### B4. Low: after the A4 change, a client that re-registers on each connection fills the tenant again once its registrations are over 24 hours old

- **Where:** `control/src/ops-oauth.ts` `inertClient`. D101 "Why" and `contracts/oauth.ts:110` still say such a client "never fills the tenant".
- **Failing input:** a tenant with 50 registered clients, registered three days ago, each with its grant revoked two days ago. This is a client that registers anew on each connection and disconnects cleanly, more than 50 times within a week.
- **Reproduced:** a new client's approval is refused **409 `too-many-clients`**, and keeps being refused until the oldest grant ended more than 7 days ago. Before A4 it would have evicted one; before D101 the refusal lasted 30 days.
- **Fix:** when no client qualifies, fall back to evicting the least recently used client with no live grant instead of refusing. That client, if it keeps its id, then gets the 422 whose text now says to remove viz from the application and add it again. That is less harmful than refusing every new client for up to 7 days. If the trade-off is kept as it is, correct the D101 "Why" and the contract comment, and add a test for the case over 24 h.

### B5. Low: tests with no teeth around the fixes

- **N5:** if the approval did not advance `registered_at` after binding, every test would still pass. The A3 test never approves two successively newer snapshots and then an intermediate one. Add one.
- **N3:** if a valid `no-store` answer did not drop a held copy, every test would still pass, although the disposition claims that it does. Add a test: a held copy past freshness, then a `no-store` answer, then no stale copy served.
- **N20:** the cutoff at code exchange has no test. It is unreachable today because codes live 12 minutes. A unit test with a forged old code row would pin it.

### B6. Info

- The writers' input schema still advertises `cursor` (`mcp/src/tools/write.ts:110`, the `INPUT` shared with the preview), though they always refuse it. Give the writers their own schema without it.
- A2's 503-or-400 split and the response time are what is left of the oracle. That is acceptable.

## Mutants, round 2

21 were run (K10 and K30 again, and N1 to N20 around the new code): 18 killed, 3 survived.

| # | Mutant | Result |
|---|---|---|
| K10 | bound CIMD client: snapshot not required | killed (1) |
| K30 | single-label hosts accepted | killed (3) |
| N1 | a terminal failure keeps serving the stale copy | killed (1) |
| N2 | the stale copy is served with no age bound | killed (1) |
| N3 | a `no-store` success keeps the held copy | **survived (B5)** |
| N4 | A3: every snapshot counts as newer | killed (1) |
| N5 | A3: the UPDATE does not advance `registered_at` | **survived (B5)** |
| N6 | A5: introspection ignores the cutoff | killed (1) |
| N7 | A5: the cutoff is ignored everywhere | killed (1) |
| N8 | A4: the 7-day rule is off (any registered client can be evicted) | killed (1) |
| N9 | A4: document clients are not evictable early | killed (1) |
| N10 | A4: young registrations are not evictable early | killed (2) |
| N11 | A1: the failing-host gate is removed | killed (1) |
| N12 | A1: the failure budget is never spent | killed (1) |
| N13 | A2: the terminal page reveals the reason | killed (2) |
| N15 | A7: the NOTE line is removed | killed (1) |
| N16 | A6: writers accept a cursor | killed (1) |
| N17 | A6: writers issue a cursor | killed (1) |
| N18 | A1: the per-URL budget is keyed by host again | killed (3) |
| N19 | A5: refresh ignores the cutoff | killed (1) |
| N20 | A5: code exchange ignores the cutoff | **survived** (unreachable today; B5) |

Results are in `round2/results.tsv` and the logs in `round2/logs/`.
