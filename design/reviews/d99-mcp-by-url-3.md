# Security review of MCP clients added by URL, round 3

The reviewer's report of 2026-12-10, whole (Round 3 (head `343f1f5`, diff `4e8abf2..343f1f5`)). What became of each finding: `design/REVIEW.md`, "Security review of MCP clients added by URL, round 3 (2026-12-10)".

I read the dispositions in `design/REVIEW.md`, D99 point 6 and point 7, and the source diff of `contracts/oauth.ts`, `control/src/{cimd,ratelimit,ops-oauth,oauth-http}.ts`, `mcp/src/tools/write.ts` and `deploy/gateway/src/index.ts`. I set aside the docs merge, except where it touches auth. `site.json` claims no `/oauth` or `/.well-known/oauth-*` path, and the site answers only when `routeOf` is null. `MCP_OAUTH_PATHS` still holds the bare `/.well-known/oauth-protected-resource`.

How I ran it:
- A fresh `git archive 343f1f5` copy under `round3/tree`, with node_modules symlinked from the worktree.
- Each run had its own module cache, at most 2 workers and the machine lock, with the Cloudflare variables unset.
- Unmutated baselines: control 188 of 188 (`cimd`, `loopback`, `alias`, `oauth`, `moved`), mcp 75 of 75 (`oauth`, `annotations`, `write`, `clients`, `protocol`).
- Probes are in `round3/logs/probe3.log`, and their description is in `round3/probe3.test.ts`.
- Mutants are in `round3/results.tsv` and `round3/logs/`.

## Verdict, round 3

**Merge after fixes.** B2 to B6 are fixed and hold.

B1 is fixed for IPv4, but not for IPv6 (C1, medium). The per-network share is counted per /64. One /48, or any delegation of 10 or more /64s (a /60 is enough), may send 10 × 120 = 1,200 requests a minute, which is exactly the per-URL total. So one home or VPS IPv6 prefix still blocks VS Code's `no-store` document at a location.

The fix is small: count the share per /48 for IPv6, and add an HTTP-level test. Two tests are missing:
- nothing checks that the authorization page passes the network at all (P3 and P4 survive);
- the B3 ordering is untested on its main path, a fresh cache hit (P14 survives).

## The round-2 findings

- **B1. Partly fixed: see C1.** The details:
  - `firstRefusal` checks `d:u:<hash>:<network>` (120) before `d:U:<hash>` (1,200). A request refused by its network's share therefore does not spend the total, which is right.
  - Workers egress maps to one network, `workers`. It is not counted by source, but it can spend only its own 120 of the total. Probe P2: 5 allowed, then 503, and a victim on another network was still served afterwards. Workers egress is no lever on the total.
  - A missing header maps to `none` and an unparseable one to `unparsed`. Neither happens behind Cloudflare.
  - The IPv6 text is normalised: `2001:0DB8:…` and `2001:db8:…` give the same /64. `::ffff:a.b.c.d` maps to the IPv4 address.
- **B2. Fixed.**
  - A URL held in its stale window bypasses the failing-host gate and is fetched under its own budget (P5 and P6 killed).
  - The stale copy is served only on its own URL's transient failure or budget refusal (P7 killed).
  - `staleMaxSeconds` is 3 h.
  - The notice appears on the page. Probe P3 printed "This is the copy viz read at 03:55 UTC. viz could not read the address again just now." (P16 killed.)
  - The residual: the budget refusal can be forced (C1), so a withdrawn document's copy can still be served for up to 3 h past its freshness at that location, with the notice. Accepted as documented.
- **B3. Fixed; the test misses the main path (C2).** `fetched` is inside the HMAC payload, so it cannot be forged without `OAUTH_CLIENT_KEY`. `verifyDocument` requires it to be a safe integer no later than `iat` (P8 and P9 killed).
  - A replayed snapshot keeps its own `fetched`. It is therefore never "newer" than a later bind, and it is checked against the stored URIs (P10 killed).
  - A tie within the same second counts as newer. Two different contents fetched in the same second in two isolates are negligible.
  - A stale copy reports its original fetch time (P15 killed).
- **B4. Fixed, and it reopens A4 by design, only at the margin.** The LRU fallback runs only when no client with no live grant qualifies under the preference rules (P17 and P18 killed).
  - A DCR client that keeps its id and is evicted then gets the 422 "registered more than 24 hours ago… remove viz from the application and add it again".
  - This requires 50 clients without a live grant, every one of which a tenant admin approved. An outsider cannot cause evictions, since every new client needs an admin approval.
  - A client with a live grant, or with an unexchanged code, whose grant is live, is never evicted.
  - The 409's text ("each with a live grant") is now true. The trade-off is acceptable.
- **B5. Fixed.** N3, N5 and N20 are killed by the new tests.
- **B6. Fixed.** The writers' schema has no `cursor`, and `additionalProperties: false` is enforced by `mcp/src/args.ts`.
  - P19 (the schema restored) is killed by "the writers do not advertise cursor".
  - P20 (the schema restored and the runtime check off) is killed.
  - M14 is equivalent, as the author says.
  - The new `publishedOn` comes from `req.client_id`, which the page verified, never from the document.

## New findings

### C1. Medium: B1 is not fixed for IPv6. One /48 (in fact any 10 /64s) spends the whole per-URL total

`control/src/ratelimit.ts:318-320` (`d:u:${u}:${network}` with `network = sourceNetwork(...)`, which is a /64) and `control/src/oauth-http.ts:292`.

**The attack.** The per-network share is 120 a minute per /64. The total is 1,200 a minute per URL and location. The source limits on `/oauth/authorize` let one /48 send 120 per /64 and 1,200 per /48. So an attacker holding 10 /64s of one /48 sends 120 authorization requests a minute from each, for VS Code's `client_id`, at the victim's location. That spends `d:U` for the minute. Everyone else at that location then gets the 503 "could not be read just now", for as long as the attacker keeps it up (20 requests a second).

10 /64s is a /60 delegation, which home ISPs commonly hand out. Free tunnel brokers hand out /48s, and many VPS hosts do too. So the cost is "one IPv6 subscriber", not the ten independent networks the disposition assumes.

**Reproduced.** Probe P1 sent requests through the real `/oauth/authorize`, using the test limits: 5 per /64 and `d:u`, 8 per /48 and `d:U`.
- 2001:db8:77:1::/64 got 5 × 200, then 429.
- 2001:db8:77:2::/64 got 3 × 200, then 429 (the /48 was spent).
- A victim on 203.0.113.5 got 503.
- A victim on another /48 got 503.

**Fix.** For IPv6, count the URL's per-network share per /48:
- either make `network` the /48 for v6 in `limitDocumentFetch`;
- or add `d:u48:<hash>:<48>` on `OAUTH_RL_SOURCE` at 120 after the /64 key.

One /48 then spends at most 120 of the 1,200, and blocking takes 10 distinct /48s or IPv4 addresses. Legitimate traffic from a carrier /48 is far below 120 authorizations of one client a minute at one location. Also add a test through `/oauth/authorize` with `CF-Connecting-IP` (see C2), and correct the "one network spends only its own share" wording in D99 point 6 and in `control/README.md` "Still possible", so they say what one /48 can do.

### C2. Low: tests with no teeth around B1 and B3

1. **P3 and P4 survive.** The authorization page can pass a constant network (`'none'`), or none at all, and all 188 tests pass. B1's protection lives entirely in `sourceNetwork(req.headers.get('CF-Connecting-IP'))` at `oauth-http.ts:292`, and no test sends a `CF-Connecting-IP` to `/oauth/authorize` with the document limits bound. A refactor that drops it silently restores round 2's B1.
   - Fix: an HTTP test. Two source addresses with the test limits: the first spends its share, and the second is still served (shaped like probe P1/P2).
2. **P14 survives.** A *fresh* cache hit reporting `fetched: now` passes every test. That is the main path B3 was about: a copy cached for up to `cacheMaxSeconds` (1 h) in another isolate, signed now. The author's B3 test builds the snapshots by hand with `signDocument`, so the page's own cache path is covered only for stale copies (P13 and P15 are killed by "a stale copy is shown as one").
   - Fix: an end-to-end test. Serve the document with `max-age=300`, authorize once (cached), change the document, approve that, then authorize again from the cache with a later clock. Assert that the second page's handle signs the first fetch time, and that approving it changes nothing.
3. **P11 and P12 survive.** INSERT or UPDATE storing `iat` instead of `fetched`. They fail closed: `registered_at` comes out too late, so newer content fetched in between is refused until a fresher fetch. This is a liveness gap, not a safety one.
   - The test's advancing steps all use `iat == fetched`. Use `iat > fetched` in one of them and assert `registered_at` is the fetch time.

### C3. Info

- The dry-run and approve answer does not carry the stale notice, or when the content was read. The page does, and the answer could show it from the signed `fetched`. This is wording only, and the design review's C3 concern applies.
- Pre-existing and already noted in round 1: requests from Workers egress are not counted by source. A Worker can therefore make viz fetch any number of *distinct* public https URLs. The bounds are the 5 KB and 5 s limits, 1,200 failures per target host per location, and 120 per URL. Probe P2 fetched 12 distinct hosts and got 12 × 200. The rate is 1:1 with the attacker's own requests, so there is no amplification, but viz's address is used. Documented in `control/README.md`.

## Mutants, round 3

23 mutants, each applied to the copy, one at a time, with its own module cache. The copy was verified restored afterwards. **18 killed, 5 survived** (P3, P4, P11, P12, P14: C2).

| Id | Mutant | Result, killing test |
|---|---|---|
| P1 | per-network URL key dropped | killed: "round 2, B1: one network spends only its own share" |
| P2 | per-URL total removed | killed: same |
| P3 | authorize passes the constant `'none'` | **survived** |
| P4 | authzClient does not pass the network | **survived** |
| P5 | held URL refused by the host gate | killed: "a failing host gets no fetch… (round 2, B2)" |
| P6 | round-2 host gate (serves stale) restored | killed: same |
| P7 | a budget refusal serves no stale copy | killed: "a held copy is served stale when its own URL's budget refuses" |
| P8 | `fetched > iat` accepted | killed: snapshot round-trip test |
| P9 | `fetched` not required | killed: same |
| P10 | `newer` compares `iat` again | killed: "an older copy signed later does not roll a bound client back" |
| P11 | INSERT stores `iat` | **survived** (fails closed) |
| P12 | UPDATE stores `iat` | **survived** (fails closed) |
| P13 | the page signs `fetched = now` | killed: "a stale copy is shown as one" |
| P14 | a fresh cache hit reports `fetched = now` | **survived** (reopens B3 on its main path) |
| P15 | a stale copy reports `fetched = now` | killed: 2 tests |
| P16 | stale notice not shown | killed: "a stale copy is shown as one" |
| P17 | LRU fallback removed | killed: both D101 tests |
| P18 | preference removed (pure LRU) | killed: "D101: at the client bound…" |
| N3 | rerun: a no-store success keeps the held copy | killed (B5 test) |
| N5 | rerun: UPDATE does not advance `registered_at` | killed (B3 test) |
| N20 | rerun: code exchange ignores the cutoff | killed (alias and moved tests) |
| P19 | writers advertise `cursor` | killed: "the writers do not advertise cursor" |
| P20 | P19 plus the runtime check off | killed: 2 write tests |

## Not checked

- Nothing was measured on Cloudflare.
- The real per-location behaviour of the Rate Limiting bindings was not observed; the attack in C1 is modelled from the configured limits.
- The gateway and deploy suites were not rerun.
- The docs merge was read only for auth paths.
