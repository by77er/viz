# Drafts of the documentation's first rewrite (D124)

Work in progress. `build.mjs` does not read this directory, so nothing here is served. A page moves to `docs/pages/` when it is
finished; the directory goes when the last one has moved. "Stage" is a review stage that ran `main` at c98a86f1; everything
measured was measured there, on Cloudflare, on 2026-12-24, by one client, unless a line says otherwise.

| Draft | State |
|---|---|
| `00-index.md` | Written. Not run through the build |
| `10-getting-started.md` | Written. The same sample was stored and the same query answered, but not from a shell as printed; not pasted into zsh and bash yet |
| `12-concepts.md` | Written |
| `28-from-an-application.md` | Written. Python (SDK 1.46.2) and Node.js (auto-instrumentations 0.85.0) ran with the four variables: metrics, logs and traces arrived under the names in the table. The queries of the first table answered. The two blocks that start a program were run with other paths, not as printed |
| `40-query.md` | Written. Needs four blocks and one fact that do not exist yet (below). The log query answered; the search for traces was refused over an hour (more than 18,000 spans), so it asks for five minutes now, and that was not run; the other two were not run with this metric |
| `50-dashboards.md` | Written. List, create (under another id) and change answered as printed; propose was run with another change |

Not begun: Monitors, Notifications, Troubleshooting, the "moved" page at `/docs/dashboards-and-monitors` with its old anchors, and the
changes to Keys, Settings, Errors, Reference, Changes, `22-agents.md`, `home.md` and `/llms.txt`.

## What the code still needs

- `lib/generate.mjs`: build the document first (`f.openapi = combinedOpenApi(…)` in `build.mjs`) and make every route table from
  `operations(f.openapi)`: Path, Method, What it does, Scope; one row for a GET and its `…Post` twin. For `40-query.md`:
  `query-metrics`, `query-logs`, `query-traces` from `ROUTES` (Path, What it answers, Needs, May also have) and `query-limits`.
- `lib/sources.mjs`: `limits.query` = `DEFAULT_LIMITS` of `query/src/config.ts` (it imports under `lib/hooks.mjs`; no deployment sets
  `QUERY_LIMITS`).
- `build.mjs` `checkLinks`: allow the app's documents (`app/serve.json`), with a query: the drafts link to `/explore`,
  `/dashboards?id=demo_room`, `/monitors`, `/settings`. The API catalog's link for monitors goes to `/docs/monitors`.
- `lib/markdown.mjs`: `python: 'Python'` in `LANGS`; an id `code-<code>` on each row of a table whose first column is "Code", once per page.
- `test/drift.test.mjs`: the route list without the two paths of `NOT_SERVED`; the monitors' schema `Problem` is `FieldProblem` in the document.
- A test that computes the revisions printed in `50-dashboards.md` with `revisionOf`: a revision is a hash of the content, so the printed
  `baseRevision` is right for everybody who made the dashboard as printed (`b5b2917c…`, then `12e8fa74…`).

## Facts for the pages not begun

**Monitors.** `POST /api/v1/monitors` with `{"name": "Room too warm", "query": "demo_temperature_celsius", "condition": {"op": ">",
"threshold": 20, "unit": "celsius"}, "message": "It is {{ $value }} degrees. Open a window."}`: 201, firing 1.2 s later; `ok` again once the last
sample is over five minutes old. `POST /api/v1/monitors/backtest` with `{"monitor": …, "fromMs", "toMs", "step": "1m"}`: `intervals`,
`summary` (`firingCount`, `firingMs`, `longestFiringMs`, `firingAtEnd`), `resolution.note`.

**SLO.** `{"name": "checkout", "interval": "5m", "slo": {"objective": 0.999, "sli": {"bad": "sum(increase(http_requests_total{code=~\"5..\"}[$window]))",
"total": "sum(increase(http_requests_total[$window]))"}}}`. With one sample a minute and 20 minutes of failures in 58 minutes of data, a backtest
at `1m` (the default) has no series and gives no warning; at `2m` it fires, with a warning that 5 minutes is not a whole number of 2 minutes; at
`5m` it fires without one. So: an interval of at least twice the time between samples. A window counts only when 90% of it is on record.

**Notifications.** With only the setting (`PUT /api/v1/control/settings/notifications`) saved while an alert was firing, the first message came
303 s later, and held viz's own alert `DeadMansSwitch` too (`ruler/src/rules.ts` `deadmanGroup`: always firing, a problem when it stops). With this
config, `PUT /api/v1/monitors/notifier`, it came within a second, alone: `{"route": {"receiver": "team", "group_by": ["alertname"], "routes":
[{"matchers": ["alertname=\"DeadMansSwitch\""], "receiver": "nobody"}]}, "receivers": [{"name": "team", "webhook_configs": [{"url", "secret"}]},
{"name": "nobody"}]}`. `receivers` is required, and may be empty. Headers of a real message: `Idempotency-Key` (32 hex digits), `X-Viz-Signature:
t=<unix seconds>,v1=<64 hex digits>`, user agent `viz-notifier`; the signed text is `<t>.<Idempotency-Key>.<body>` (`ruler/src/signature.ts`).
`compileConfig` of `ruler/src/amconfig.ts` can check the page's config in a test, and `signatureHeader` can sign for the page's programs.

**Troubleshooting.** What people see: `invalid API key`; `API key lacks the write scope`; `older than the accept window`; `exceeded maximum resolution
of 11000 points per timeseries`; `query exceeded limit max_spans` (also `max_series`, `max_samples`, `max_step_points`, `max_output_points`,
`max_log_rows`, `max_files`, `max_fetch_bytes`); `StatusCode.PERMISSION_DENIED, error details: Received http2 header with status: 403`, which an SDK
prints when it sends gRPC; an empty `result` (over five minutes old, or another name); `DeadMansSwitch`.

**Freshness.** Eight writes each of metrics, logs and traces: all 24 could be read within a second of viz's answer (155 to 905 ms).

**Error codes.** Beside control's 56, the agent API's 36 and the query APIs' 10, the monitors' API has a form and 14 codes of its own that are on no page
(`ruler/src/http.ts`, `ApiError`): `{"error": {"code", "message"}, "problems": [{"path", "message", "fix"}]}`; `bad_request` 400, `unauthorized` 401,
`forbidden` 403, `not_found` 404, `method_not_allowed` 405, `not_a_monitor` and `reserved` 409, `undo_expired` 410, `too_large` 413, `invalid` and
`over_budget` 422, `internal` 500, `evaluation_failed` 502, `schema_too_new` 503. `/api/v1/rules` and `/api/v1/alerts` answer errors as Prometheus does.
