# S36: what a request costs (2027-01-01)

**Question.** viz limits what each query may read and how many series and bytes a tenant may send. It does not limit how many requests a tenant makes (SEC-F10). Before a number is chosen: what does one request of each kind cost, and how many does an ordinary team make?

**How it is measured.** One kind of request in a minute of its own, 100 to 600 of them, and then a minute with nothing. Cloudflare's analytics, read by the minute 35 minutes later, then say what that kind used: CPU, requests to Durable Objects and their time, rows, R2 and KV operations.
What a minute uses without any request (the crons, alarms and flushes of the whole stage) is taken from two idle minutes and subtracted. Who only asks is charged no writes: what was written in those minutes was the stage's own housekeeping.

**What was deployed.** Nothing of its own: a third tenant, `cost`, on the stage of `../s24-consent-page/`, which was up already (`main` at #59 and then #62, with the approval page). It had the data of a small team's hour: 2,000 series at one sample a minute, 20,000 log lines, 5,000 spans, sent at 03:45 UTC.
The questions began a quarter of an hour later, when those were in files. **Worst-case cost**, said before the first request: under US$0.10. **Deleted** with the stage on 2027-01-01 at 16:38:55 UTC: nothing named `viz-consent-…` is left, and the account's Workers, buckets, KV namespaces, queues, object namespaces and domains are those of before.
The whole stage, from 03:14 to 16:00 UTC with every other trial that ran on it (the end-to-end suites of five branches, among them logs and traces for agents, D110), used US$0.27 at the same list prices (`analytics.mjs`, read at 16:32: 135,972 Worker requests, 149,023 calls to objects, 130,442 rows written).

```sh
node ask.mjs fill --url-file F --key-file F                      # the hour of data; the key needs write and read
node ask.mjs ask --url-file F --key-file F --out phases.json     # 15 minutes later; takes 33 minutes
node second.mjs --url-file F --key-file F --out second.json --data-end 2027-01-01T03:44:30Z
node third.mjs --url-file F --key-file F --out third.json --data-end 2027-01-01T03:44:30Z
python3 table.py ../s10-signals-trial/analytics.mjs <directory with ids.json> <out> phases.json second.json third.json   # 35 minutes after the last request
```

## Result

Measured on Cloudflare. US$ at the list prices of 1 January 2027 (Workers, Durable Objects, R2, KV), without the plan's allowances. A request from outside costs its fee once; calls from one Worker to the next have none.

| A request of this kind | CPU ms | Calls to objects | Rows read | US$ a million |
|---|---:|---:|---:|---:|
| `/healthz`, a page of the documentation | 0.3 to 0.5 | 0 | 0 | 0.31 |
| Settings: a list of dashboards, the limits | 1.4 to 1.8 | 2 | 5 | 0.65 to 0.69 |
| MCP: `ping`, `tools/list` | 4.0 to 5.1 | 2 | 5 | 0.72 |
| MCP: a query as a tool | 15.8 | 8 | 29 | 2.20 |
| PromQL at one time | 4.8 to 6.8 | 4 to 6 | 22 to 325 | 1.09 to 1.88 |
| PromQL over an hour or a day | 6.3 to 9.3 | 6 | 24 to 325 | 1.51 to 1.94 |
| A panel of a dashboard of 20 | 8.5 | 6 | 24 | 1.60 |
| The values of a label | 5.6 to 14.6 | 5 to 6 | 24 to 161 | 1.31 to 1.83 |
| PromQL over an hour of all 2,000 series, 50 names at once | 50.5 to 55.3 | 6 | 28 to 39 | 2.73 to 2.95 |
| Logs over an hour, filtered: one service of eight, one word | 103 | 4 | 13 | 3.45 |
| Logs over an hour, counted by service: all 20,000 lines | 172 | 4 | 15 | 4.85 |
| Traces over an hour, a search for errors among 5,000 spans | 82 | 7 | 24 | 3.41 |
| Metrics sent: 100 series, one sample each | 5.1 | 1 | 3, and 3 written | 3.61 |

The whole stage, with three small tenants and nobody asking: 5 Worker requests, 41 to 44 ms of CPU and 5 to 23 calls to objects in two minutes.

**What it says.**

- A question of metrics costs the calls it makes. One of logs or traces costs the CPU that reads the lines or spans.
- Sending is dearer than asking, for the three rows that each request writes whatever is in it. A sender that collects for five seconds sends a fifth of the requests.
- Nothing here costs as much as US$5 a million.

**What it does not say.** One small tenant, one location, one client with six requests at a time. Nothing about a query that reads much: what one may read at most is bounded (`query/README.md`, "Evaluation and limits"), and what such a one costs was not measured here.

- The first questions "at one time" were asked where there was no sample any more; the higher figures of that row are the ones with data.
- "Logs counted" was refused in the end (QRY-F3): the lines were read and counted by then.
- "All 2,000 series" too, by PromQL's own rule: a `rate` drops the name, and the series of two names then have the same labels. Everything was read by then.
- A row for the list of keys is left out: the script asked at an address that is none.
