# Experiments

What was tried on Cloudflare, one directory for each. An experiment answers a question that a test on one machine cannot, and its
README says what was deployed, what it cost, how to read the result and that it was deleted again. This page is the index. The plan of
the first ones, with what would have changed the design, is `design/VERIFICATION.md` §4.

**Only S12 still stands on Cloudflare**, and it waits for a person with a phone. Everything else was deleted after its run.

| | Question | Answer, measured on Cloudflare unless it says otherwise | Run | Used in |
|---|---|---|---|---|
| [S0](s0-do-billing/) | Is an object that wakes every few seconds billed for the moments it runs, or for the time between? | For the moments: 20 to 24 ms for each wake by an alarm | 18 Nov 2026 | `design/DESIGN.md` §11 |
| [S1](s1-fanout-r2/) | How much can one invocation ask for at once, and how long does a read from R2 take? | Six connections, shared with the Workers it calls. A Durable Object has six of its own. A range read takes about 45 ms | 18 Nov 2026 | D17 |
| [S2](s2-engine-in-worker/) | Is the engine in Rust worth it in a Worker? | It takes 10 to 18 times less CPU than the same queries in JavaScript | 18 Nov 2026 | D5 |
| [S3](s3-ingest-throughput/) | How fast is data acknowledged, and how much does one shard take? | 60 ms in the middle. 864 to 1,056 requests a second since refusals come early and writes are grouped; 230 to 290 before | 18 and 19 Nov 2026 | D37 |
| [S4](s4-ledger-scale/) | How fast does a ledger take new files? | About one batch a second, because each waited for its own write to R2. 234 to 422 since the log is written in segments | 18 and 19 Nov 2026 | D36 |
| [S5](s5-r2-writes/) | How long does a write to R2 take? | 0.17 to 0.26 s, whatever its size up to 1 MB | 18 Nov 2026 | `AGENTS.md`, "Durable Objects" |
| [S8](s8-managed-catalog/) | Can a Worker commit to Cloudflare's managed Iceberg catalog? | **Not answered:** the token has no permission for it. viz keeps its tables in R2 itself | 19 Nov 2026 | D2, D4 |
| [S9](s9-oauth-key-rollback/) | What happens to the key that signs applications in, when a release is rolled back? | The older version has none and answers 503 until the release goes out again, which keeps the key | 19 Nov 2026 | D53 |
| [S10](s10-signals-trial/) | Do traces and logs work from end to end? | They did for small tenants. At 690,000 spans in an hour every trace query was refused, and the flush held up writing | 19 Nov 2026 | D77, D81, D82 |
| [S11](s11-large-ledger/) | How large may a tenant's ledger grow? | It is rebuilt in 4 s at 16 MiB (16,000 files) and in 28 s at 64 MiB. Production keeps 16 MiB | 19 Nov 2026 | D47, D55 |
| [S12](s12-reload-on-a-phone/) | Does a reload come back to the same place on a real phone? | **Not run yet.** What a browser without a screen did wrong came from its pretended touch | deployed 26 Nov 2026 | `design-system/reviews/system-v9/` |
| [S13](s13-upgrade-trial/) | Does the first release over November's production keep its key, its clients and its data? | It does. Only viz-control cannot be rolled back across it | 28 Nov 2026 | D69 |
| [S14](s14-app-preview/) | (A preview of the app with made-up data, for the owner to look at) | The gateway has served the app itself since December | 27 Nov 2026 | D74 |
| [S15](s15-ingest-atomic/) | Is a part of a refused request stored? | No, of none of 15. Where the refusal is certain the body is no longer decoded first | 28 Nov 2026 | D77 |
| [S16](s16-app-stage/) | Does the web app work on a stage, before its first release? | It does. Going back to a release without the app was not tried | 28 Nov 2026 | D83 |
| [S17](s17-signals-volume/) | Is a trace found among hundreds of thousands? | By its id in 0.3 to 1.3 s, among 828,200 of five minutes. A search over ten seconds of them takes 7 to 10 s; over the hour it is refused | 4 and 5 Dec 2026 | D81 |
| [S18](s18-signals-write/) | How many spans a second does one tenant get in? | 21,000 to 30,000 with the default two shards; beyond that senders are asked to come again | 28 Nov and 5 Dec 2026 | D82 |
| [S19](s19-signals-on/) | What stands between traces and logs and production? | Nothing that loses data: every acknowledged span, record and sample was in the stored files | 5 Dec 2026 | D90, D91 |
| [S20](s20-retention/) | Is data gone when its time is over? | It is: from answers, then from the tables, then from R2. No file that a table still named was deleted | 5 Dec 2026 | D89 |
| [S21](s21-docsfix-stage/) | Does the repaired smoke test pass where the app and the documentation are both served? | It does | 10 Dec 2026 | D98 |
| [S22](s22-mcpauth-stage/) | Does viz read what Claude Code and VS Code publish about themselves? | It does, and names the publisher on the page a person approves | 10 Dec 2026 | D99 to D105 |
| [S23](s23-platform-review/) | How does viz behave when it is deployed, upgraded, rolled back, broken and loaded? | The findings are in `design/reviews/platform-2026-12/ops.md`. A small company's data cost US$0.74 an hour | 24 Dec 2026 | the platform review |
| [S24](s24-consent-page/) | Can a person connect an application through viz's own page? | Yes, on a desk and by touch | 24 Dec 2026 and 1 Jan 2027 | D107 |
| [S25](s25-ci-stage/) | Do the steps of the end-to-end workflow clean up whatever happens? | They do, also when stopped in the middle | 24 Dec 2026 | D109 |
| [S26](s26-mcp-signals/) | Does an agent that has only viz's tools find the cause of a failure? | It did, in 8 calls and 23 seconds | 1 Jan 2027 | D110 |
| [S27](s27-registration/) | Is a new tenant's first data refused? | None of 750 first requests. Making a tenant takes 1.4 s longer for it | 24 and 31 Dec 2026 | D111 |
| [S28](s28-merge-price/) | How much CPU does a merge take? | 20 shapes of data measured; the prices are in `compact/src/price.ts`. The part with a CPU limit **has not run** | 24 Dec 2026 | D113 |
| [S29](s29-demo-recording/) | (The stage that the public demo was recorded from) | Recorded on 31 December 2026, 21:31 UTC | 24 and 31 Dec 2026 | D94, D97 |
| [S31](s31-otlp-histograms/) | Does viz store OTLP's histograms as Prometheus does? | On one machine every sample and all 510 queries were equal. On Cloudflare the same suites pass | 24 Dec 2026 and 1 Jan 2027 | D108 |
| [S32](s32-operations/) | Which faults does a deploy notice before they serve? | Of eighteen, the plan refuses nine. The smoke test finds seven of the others if it has a key, and none without | 31 Dec 2026 | D120 |
| [S34](s34-object-calls/) | Do calls between objects count towards the six connections? | No | 31 Dec 2026 | D111 |
| [S35](s35-notify-stage/) | Do four changes that were tested only on one machine hold? | They do. Queries over 123,000 series are answered, and a key that is disabled or deleted stops within 12 s | 31 Dec 2026 and 1 Jan 2027 | D112, D114, D138, D139 |
| [S36](s36-request-costs/) | What does one request cost? | US$1.10 to 5 for a million questions, US$3.60 for a million pushes of 100 samples | 1 Jan 2027 | the limit per tenant, which is not decided |

S6 and S7 are planned and have not run. Numbers that are missing here belong to work that is not on `main` yet.

## Adding one

- Take the next free number, and write the README before anything is deployed: the question, the names, the worst-case cost, the
  expiry. The rules for the account are in `AGENTS.md`, "The Cloudflare account".
- Afterwards it gets the answer, what it really cost (from Cloudflare's analytics, not from an estimate), and that it is deleted.
- Add a row here. `deploy/test/component.test.mjs` fails for a directory without one.
