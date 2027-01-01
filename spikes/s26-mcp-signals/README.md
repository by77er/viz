# S26: an agent with traces and logs, on a stage

**Status: done on 1 January 2027. The first stage is deleted. The second, which other work of these days shares, is deleted by its expiry, 17:14 UTC
on the same day.**

D110 lets agents read traces and logs through the MCP tools. The tests in `mcp/test/real` run the tools against the real query
service, in local workerd. They cannot show how the tools do behind the gateway on Cloudflare, with data that came in through the
ingest path and lies in shards and in files. Nor can they show whether somebody who has nothing but the tools' answers gets from an
alert to its cause. This spike does both.

## Result

**The agent found the cause.** It was told that the checkout was failing, and it had the tools and nothing else. It named the
release, the setting that the release had changed, the minute, and how many checkouts had failed. All of it was right:

| Asked | What it answered | True |
|---|---|---|
| An alert: "1 in 10 checkouts fails" | `payments` 1.43.0, started at 11:57:00, has `ledger.pool.max` 4 where it was 40. Requests wait two seconds for a database connection and fail: 92 of 276 checkouts. Roll back, or set the value back | Yes, and 92 is exact |
| Two things in the data that mislead: a cache warning of `inventory`, old errors of `web` | Both are noise: they began before the release and did not change | Yes |
| "Why was this report slow?", with a trace of 5,000 spans | 4,752 single row writes take 86 % of 6.97 s, none of them slow. One row failed and the report still says "ok" | Yes |
| "What went wrong at the gateway between 08:21 and 09:21?", with 100,000 log lines | 207 errors of one kind, spread over the hour. It says that the data does not show the cause | Yes: there is none in the data |

It also asked a question that the data cannot answer: what holds the connections, when a write takes 11 ms and there are eleven
checkouts a minute? Nothing does. That is a gap in the made-up incident (`mcp/test/incident.ts`), not in the tools.

The report, with each call and why it was made: [`investigation.md`](investigation.md).

## What it took

Measured on 1 January 2027, 12:22:43 to 12:25:02 UTC, by a client outside of Cloudflare:

| | |
|---|---|
| Calls of tools | 44: 23 for the alert, 5 for the trace, 16 for the gateway. Besides these 6 to list and describe the tools |
| Calls that were needed, looking back | 6, 1 or 2, and 8 |
| From the alert to the cause | 8 calls, 23 seconds by the clock, 15.0 KB of answers |
| Length of an answer | 897 characters in the middle, 5,413 the longest (20 traces that are all alike); 51,414 for all 44 |
| Time of a call | 0.39 s in the middle, 1.2 s for one in ten, 1.84 s the longest |

Seeding took 13 seconds: the trace of 5,000 spans 1.8 s, 100,000 log lines 9.6 s, the shop 2.3 s.

## What was awkward, and what became of it

The report lists sixteen points. The tools were changed for fourteen of them, on the same branch (D110, point 11). For 1 and 9 the
query service has to read in parts (QRY-F2).

| Point of the report | What the tools do now |
|---|---|
| 1. An hour of 100,000 log lines cannot be counted in one call | The refusal says how many such calls cover the range. Counting in one call comes with the query service's reading in parts (QRY-F2) |
| 2, 3. A table or a series leaves samples out | A table asks with the step of its columns. A finer step says that only the last point of each column is shown |
| 4. One value, printed five times | One column, `value` |
| 5. "outlier z=64.38" between rows that are not alike | "far from the other series" |
| 6, 7. "49 more spans of 1 kind", and 49 heartbeats in a row | The kinds have their names. From four on, children that are alike are one line, those with an error first |
| 8. A wrong reason for an empty answer | "These streams have no line in this range." |
| 9. A search of logs reads the last part of a long range | Unchanged: the answer says which part. Goes with QRY-F2 |
| 10. "the one with the most errors", when all have the same number | "the longest of those with the most errors" |
| 11. Twenty alike traces, each in full | A row like the one above it is short |
| 12. `status="unset"` | "unset: the span did not say that it failed." |
| 13. Two versions in one answer | "instrumentation library" stands before the one that is not the service's |
| 14. 180.8 checkouts | A sentence says that `increase()` is an estimate |
| 15. "0 monitors", with an alert at hand | The answer says that the alert comes from another system |
| 16. Unix seconds | Times of day |

## Signing out and in again

An application that was approved before this release reads metrics only, until a person approves it again. The documentation gives three steps for that
(`/docs/mcp#connected-before`). They were tried with Claude Code 2.1.358 on the stage, 1 January 2027, 15:57 UTC, with its own commands in a terminal
(`claude mcp add`, `login --no-browser`, `list`, `logout`) and the approval sent as the page says:

| Step | What happened |
|---|---|
| Sign out (`claude mcp logout viz`) | The client says "Signed out of "viz"" and lists the server as one that needs authentication. It gives its tokens back, so viz ends its connection at once: the list of grants is empty |
| Connect as the first time (`claude mcp login viz`) | viz's page opens and names all three: "read your metrics, logs and traces". After the approval the client is connected |
| End the earlier connection on the page | Nothing to end: signing out had done it. The page offers it where the earlier connection still lives: an application that was removed without signing out |

Not tried: the same through the menu `/mcp` of a running session, which its documentation describes as the same act; other applications.

## How it was done

**The stages.** The first one, `agents`, was deployed at commit `48810c80` on 24 December 2026, 03:55 to 03:57 UTC, seeded at
04:11, and deleted at 04:51 before anybody had investigated anything. The investigation ran on the stage `consent`, on
commit `b57f6869` of this branch, on two tenants made for it.

1. Two tenants, each with a first key (`deploy/bootstrap.mjs`); a key that may only write, and an agent's key that may only read.
   Keys are in files of mode 0600 outside of the repository.
2. `seed.mjs` sends, with the write key: one trace of 5,000 spans, five hours old; 100,000 log lines over an hour, four to three
   hours old; and 55 minutes of a small shop (`mcp/test/incident.ts`: about 7,000 spans, 1,300 log records, 1,300 access log lines,
   74 series) in which one dependency starts to fail.
3. An agent that had not seen this repository's code for the tools, the data or the story got the three questions and `call.mjs`,
   which makes one call through the official client (protocol revision 2026-07-28) and prints what a model gets. It wrote down each
   call and why. It says itself where it did not keep to the rules: it often sent two to five calls at once.
4. The end-to-end suites `mcp-signals` (18 of 18) and `mcp` (64 of 65, and the last one alone after its repair) ran on the
   same stage, on other tenants. After the last repairs they ran again, on 1 January 2027 from 15:51 to 15:54 UTC, at commit
   `a70ff24a` with `main` as of #75: `mcp-signals` 18 of 18; `mcp` 47 passed, 8 known defects (`todo`), none failed; `docs` 56 of 56.
5. An application that signs out and in again, as the documentation asks of one that was connected before this release (below).

To repeat it: deploy a stage (`deploy/README.md`) and make the two keys. The stage's address and each key are in a file of one line.

```sh
node spikes/s26-mcp-signals/seed.mjs --url-file url --key-file write.key
node spikes/s26-mcp-signals/call.mjs --url-file url --key-file agent.key tools
node spikes/s26-mcp-signals/call.mjs --url-file url --key-file agent.key search_telemetry '{"q": "web checkout errors"}'
```

## Cost and deletion

**Said before the first stage** (modelled, list prices): a few cents, at worst US$1. Under 20,000 Worker requests (US$0.01); twenty
Durable Objects that never sleep in eight hours (US$0.90); under 100,000 rows written (US$0.10); under 5,000 writes and 50,000 reads
of R2 (US$0.04). The stage's name is in every resource (`viz-agents-…`, `viz-consent-…`), on the account's workers subdomain,
with no route and no DNS; its timers stop at an expiry less than 24 hours after the deploy.

**Measured on Cloudflare:** the cost of the first stage was not read. The second used, from 11:36 to 12:30 UTC on 1 January 2027, which holds
the seeding, the investigation and the end-to-end suites that ran beside it: 10,065 Worker requests, 9,079 requests and 50 GB-s of Durable
Objects, 6,487 rows written, 221 writes and 232 reads of R2. That is US$0.016 at list prices, nothing counted against what is included.

**Deleted:** the stage `agents` on 24 December 2026, 04:50:40 to 04:51:11 UTC, with `resources.mjs destroy`, whose check of the
account found nothing left of it. The stage `consent` has an expiry, 17:14 UTC on 1 January 2027, and is deleted by then.

## Files

- `investigation.md`: the agent's report, as it wrote it.
- `seed.mjs`: sends the data. Refuses production.
- `call.mjs`: one tool call through the official client, printed as a model gets it; `tools` lists them.
