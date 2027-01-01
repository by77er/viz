# S35: the notifier (D112), very many series (D138), the end of a key (D114) and the control API (D139) on a stage

**Questions.** Four changes had been tested here only. Does the notifier of D112 pass the end-to-end suite of monitors on Cloudflare, and what happens there when a receiver answers with a redirect?
Do queries over 123,000 series, which `main` could not answer in the memory an isolate has, come back with D138? How long is a key still taken after it was disabled, deleted, or its end has come (D114)? What does it cost whoever saves a dashboard that its queries are read first (D139)?

**What was deployed.** The stage `notify` (`deploy/deploy.sh --stage notify`: nine Workers named `viz-notify-…`, a bucket, a KV namespace, four queues; workers.dev only, without the
app), and a receiver of notifications, `viz-notify-sink` (`deploy/trial/trial2.mjs sink-up`), which keeps what it is sent and can be told to answer with a delay, a refusal or a redirect.
Three tenants with keys of their own. The stage refuses everything after its expiry, first three hours after it was made, then four. It was deployed again for each source below; no storage was thrown away between them.

| From (UTC, 2026-12-31) | Source | What ran (`e2e/run.mjs`) |
|---|---|---|
| 19:17 | D112, e62dac3a | `monitors`: 30 passed, 11 marked, one failed (MON-12: a backtest with the body `null` was answered 500), three marks were out of date |
| 19:34 | D112 repaired, 252106c3 | MON-03, 12, 46, 54, and MON-55, which is new, pass. `control`, `mcp`, `ingest`, `query`, `storage`, `security`, `ops`, `ingest-tenant`: 220 passed; two failed, because they ask for the app |
| 20:06 | the query service still without D138 | "Before" in the table below |
| 20:10 | D112 and D138, as `main` has them since a169d7f5 | "With D138" below; `query` (33 passed; four refused by a limit on spans that a stage after many suites reaches, QRY-F2; QRY-16 asked before its rows were in files: it waits for them now, in `query-soak`), `query-soak` (2 passed) |
| 20:44 | the same | the end of a key |
| 20:55 | `main` and #53 | `security`, `mcp`: 74 passed; the same two failed for want of the app |
| 21:02 | `main` and D117a | `monitors`, MON-01 to 09 and 30 to 35: 13 passed, 3 marked. MON-34 has lost its mark; MON-34b, new: an SLO whose samples come at every second evaluation fires, live, at the evaluation the counts give |
| 21:10 | D139, 30dbdd6b | `control`, `docs`, `storage`, `mcp`, `security`: 178 passed, 35 marked, nine failed. Six ask for the app. STO-03 met the limit on spans (QRY-F2). Two were mistakes of the suites: SEC-11 did not send a refused first write again (D111: the tenant is older than that release), and the `mcp` suite deleted its dashboard with a parameter that only keys have, which D139 refuses |
| 21:26 | the same | MON-01 to 09: eight passed; MON-07 passed with its defect still there, because it read the rule before the one it means. Repaired: at 21:38 it failed as marked |
| 21:33 | D139 with its queries planned for 1970, and the suites repaired, b9e77ce9 | `security` (SEC-10 to 16) and `mcp`: 44 passed, SEC-11 and the clean-up among them, 15 marked; three failed: MCP-01 asks for the app, MCP-64 and 68 met the limit of 20 approved applications an hour after the run before; how long saving a dashboard takes, below |

**Status (2026-12-31): done, and deleted** the same evening at 22:18 UTC. The account was listed before and after: nothing named `viz-notify-` is left.

**Cost, at worst** (modelled, Workers Paid list prices, stated before the deploy): US$0.50, and US$0.17 for the fourth hour. **Measured on Cloudflare** (its analytics, 19:16 to 22:14 UTC, list prices without the included allowance): US$0.094, of it 0.041 for rows written (40,830), 0.018 for Worker requests (61,555), 0.007 for requests to Durable Objects (49,806) and 0.007 for their time (578 GB-s), 0.005 each for CPU (244 s), writes to R2 (1,165) and to KV (988).

```
node spikes/s35-notify-stage/many.mjs send 123000 --url-file FILE --key-file FILE --state FILE     # a key with the scope write
node spikes/s35-notify-stage/many.mjs ask --url-file FILE --key-file FILE --state FILE --times 8   # a key with the scope read, two minutes later
node spikes/s35-notify-stage/revoke.mjs --url-file FILE --key-file FILE --out FILE                  # an owner's key; seven and a half minutes
node deploy/trial/trial2.mjs sink-down --stage notify && node deploy/resources.mjs destroy --stage notify
```

## Very many series

One metric, 123,000 series of 23 labels, about 680 bytes a series, one sample each: 15 MiB in files. Sent in 15 s in 123 requests. Times are from outside, the way there included.
"Held" is the memory of the WebAssembly module, of the 128 MB an isolate has for everything.

| Question | Before (20:06, each twice) | With D138 (20:10 to 20:18, each eight times) |
|---|---|---|
| `count` or `sum by (le)` of all, by name and one more matcher; one step or nine | **502** each time: the isolate that puts the answer together was ended | 200; held 62 to 63 MiB there and 49 to 53 in a leaf; 32 parts; 5.5 to 9.9 s |
| `count` of all, by name alone | 200; a leaf held 162 MiB; 8 parts; 4.5 and 7.7 s | 200; a leaf 51 to 52 MiB; 8 parts refused, then 32; 6.1 to 10.5 s |
| `sum by (job)` of every fifteenth series | 123 MiB; 1.9 s | 51 to 52 MiB; 1.8 to 2.6 s |
| one series | 110 MiB; 1.8 and 1.9 s | 44 MiB; 1.3 to 2.4 s |
| the plan of the first | 0.2 and 0.3 s | 1.3 to 2.0 s: it reads the series files now, and says how many series the query selects |

Answered where it was not, and slower where it was: more parts, each small. The leaf that held 162 MiB was over what Cloudflare documents for an isolate and was not ended; nothing may be built on that.
Not tried: more series, several such queries at once, files that are not in Cloudflare's cache.

## Saving a dashboard whose queries are read (D139)

`POST /api/v1/control/dashboards?dryRun=true` with a dashboard whose queries count that metric; control has viz-query plan each of them, three at a time, for three seconds at most. Four times each, from outside.
"Planned for now" is how D139 was first written: since D138 a plan reads the series files of its range. "Planned for 1970" is what it became: no tenant has data there, and whether an expression can be read is the same.

| The dashboard has | Planned for now (21:10) | Planned for 1970 (21:33) |
|---|---|---|
| no PromQL query | 140 to 233 ms | 115 to 498 ms |
| one query, for now | 308 to 579 ms | 253 to 403 ms |
| one query over two hours | 1,454 to 1,895 ms | 203 to 287 ms |
| ten such queries | 3,407 to 5,499 ms, 7 or 8 of them not checked | 615 to 1,038 ms, all checked |
| thirty | 4,282 to 5,936 ms, 24 to 28 not checked | 1,417 to 1,799 ms, all checked |
| one that cannot be read | 100 to 216 ms, `query-invalid` | 76 to 144 ms, `query-invalid` |

## The notifier

- **A redirect.** The receiver answered 302 to the first two attempts of a message, 12.3 and 42.3 s after it was due, and took it at 72.3 s. Nothing arrived at the address it had pointed to.
- **What stays.** A new alert waits for a slow receiver of the same tenant (MON-47: 14.8 s late), and a route added in front of others sends their messages again (MON-51: six where three were due).

## When a key stops working

Each key was in use three times a second at every service, from 15 s before. Milliseconds from control's answer (for an expiry, from its time) to the last request that was still let in, all from one place:

| | query | ingest | ruler | control | agent surface |
|---|---:|---:|---:|---:|---:|
| disabled | 4,707 and 4,667 | 5,027 and 9,788 | 4,414 and 4,748 | none | none |
| deleted | 5,605 and 4,743 | 5,899 and 11,667 | 7,095 and 6,246 | none | none |
| expired, two keys | none | none | none | none | none |

The documentation promises 60 s: a service keeps a record for 20 s, and asks KV for one that may be 30 s old. Other Cloudflare locations were not measured.

## Second run: the rest of D112, and a look at trace figures in Grafana (2027-01-01)

**Question.** Does the second part of D112 (points 7 and 8: a slow receiver holds up nobody, a route can be added without everything being sent again, two monitors with one name, a webhook that is heard of within half a minute) do on Cloudflare what its tests show here?

**What was deployed.** Nothing new: the stage of `../s24-consent-page/`, named `consent`, was up already, with the two tenants of the end-to-end suites and the receiver `viz-consent-sink`. At 04:49 UTC it got this branch with `main` at #62 merged in, over the release it had (#59 with the approval page), with
its data and its notifier's stored groups. The deploy took 119 s and its smoke test passed.

| From (UTC) | What ran (`e2e/run.mjs`) | Result |
|---|---|---|
| 04:51 | `monitors` | 41 passed, 5 marked as known defects, none failed. MON-47, 51, 52 and 53 have lost their marks and pass |
| 04:58 | `monitors-soak`, `docs`, `health` | 43 passed, 16 marked as known defects, one failed: DOC-03, because two examples on the page of the monitors had no title, so that the page showed the language's name where its Markdown shows nothing. Both have one now, and a test of `docs/` asks for it. MON-70 (an alert is there within a minute with nothing set but the webhook), MON-71 and MON-72 passed |

**Trace figures in Grafana** (QRY-F1, repaired with #42 and until now only compared with Tempo). At 04:46, before the deploy, Grafana 13.4.1 with a Tempo data source on the stage, three stat panels with instant TraceQL queries over half an hour: `rate()` by service shows 0.0861 to 0.172, `count_over_time()`
1,550, the 95th percentile of the duration 0.253 to 0.254. Before the repair each of them read 0.

**Cost, at worst** (modelled, stated before): under US$0.10. **Used** (measured on Cloudflare, 04:49 to 05:09 UTC, read 38 minutes later): 8,818 Worker requests with 13 s of CPU,
18,232 calls to Durable Objects (104 GB-s), 808,244 rows read and 7,999 written, 532 R2 operations: US$0.02 at list prices.

**Status (2027-01-01): done.** The stage was not made for this run. It stayed up for other measurements of the same day and expires at 09:14 UTC.
