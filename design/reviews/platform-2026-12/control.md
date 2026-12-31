# The control plane: keys and scopes, dashboards, proposals, settings, the audit log

Reviewed on 2026-12-24 against the review stage (`main` at c98a86f), in a tenant of its own. Tests:
`e2e/suites/control.e2e.mjs`, `control-tenant.e2e.mjs` (changes the whole tenant) and `control-soak.e2e.mjs`.

**Verdict.** Keys, scopes, dashboards with their revisions, proposals and the audit log do what the documentation says,
and nearly every refusal says how to fix the request. Three things to fix first: a dry run that is not spelled exactly
`true` is carried out, deletions included; a rotation with the shortest overlap the documentation allows cuts the old key
off at once; and six of the thirteen limits can be set, are answered as "what applies", and do nothing. The OpenAPI
document is right in what it says, but it does not say what a dashboard or a setting looks like, nor that an agent's
change is answered with 202, so a client generated from it stops there.

"By hand" means on the stage, once unless a number is given. All times are measured on Cloudflare.

## Matrix

### Keys

| Id | What a user can do | Result | Evidence |
|---|---|---|---|
| CTL-01 | Make a key for a person, a program or an agent, and see its secret once | works | test |
| CTL-02 | Use a new key at once | works, with a caveat | test. By hand, 32 keys used the moment they were made: 28 were taken everywhere at the first try; 4 were refused on and off for up to 65 s (CTL-F3) |
| CTL-03 | Send a key as a bearer token or as the password of Basic auth | works | test |
| CTL-04 | Be told that a key is missing, unknown or wrong, in the form each API's clients expect | works | test: ten APIs, each with `WWW-Authenticate` |
| CTL-05 | Name a key in any script, and never have two of one name | works | test |
| CTL-06 | Not take a name that viz gives its own keys | works | test |
| CTL-07 | Learn from the answer which field of a new key is wrong | works | test |
| CTL-08 | Give a key an end | works, with a caveat | test; more is taken for a date than the documentation says: CTL-F13, `todo` |
| CTL-09 | List keys page by page | works | test |
| CTL-10 | Stop a key, and start it again | works, with a caveat | test: the control plane and MCP refuse a disabled key at once. For ingest: ING-05. How soon every service follows, both ways: with the lead |
| CTL-11 | Rotate a key | works | test |
| CTL-12 | Rotate with an overlap, so that a sender can switch without a gap | works | test: both secrets in ten APIs. By hand, 61 to 120 s: the old one always worked to the end, and up to 60 s longer at the query API |
| CTL-13 | Rotate with an overlap of 60 s, the shortest there is | broken | CTL-F2, `todo` |
| CTL-14 | Be held to 60 to 604,800 s | works | test |
| CTL-15 | Not delete a key by accident: its exact name is asked for | works | test. By hand, the key of viz's own ruler (`service:viz-ruler/0`, in every list) was deleted: the next backtest answered 502, saying why, and worked 6 s later with a new one |
| CTL-16 | Not lock oneself out: the last admin key without an end stays | works | test: disable, delete, rotate with less than an hour |
| CTL-17 | Try any change to a key without effect | works | test |
| CTL-18 | Be safe when a dry run is misspelled | broken | CTL-F1, `todo` |
| CTL-19 | See when a key was last used, to delete the ones nobody uses | not implemented | CTL-F10, `todo` |
| CTL-104 | Have 200 keys, and be told at the 201st | works | test (tenant) |
| CTL-110 | Rely on a key's end at every API | works | test (soak): no API took the key 60 s after its end. By hand, 5 keys: ingest to 56 s, query 56 s, monitors 59 s, MCP and control 0 s |

Not a feature: renaming a key, or changing its scopes or its end (`app/README.md` says so; the documentation does not).

### Scopes

| Id | What a user can do | Result | Evidence |
|---|---|---|---|
| CTL-20 | Give a key exactly what it needs | works | test: a key for each scope, tried on what it allows and on what it does not |
| CTL-21 | Learn from a refusal which scopes would do | works | test |
| CTL-22 | Ask any key what it is | works | test |
| CTL-23 | Try any dashboard change with `dashboards:write` | works, with a caveat | changes, yes; owner, delete, revert and apply, no: CTL-F8, `todo` |
| CTL-24 | Learn how to propose a new dashboard | works, with a caveat | the refusal does not name the request that does it: CTL-F8, `todo` |

### Dashboards

| Id | What a user can do | Result | Evidence |
|---|---|---|---|
| CTL-30 | Store a dashboard with everything the schema has, and get it back exactly | works | test: 5 panel kinds, 4 variable kinds, 3 query languages, nested grids and rows, a fragment used twice, thresholds, unicode |
| CTL-31 | Read it as an outline, or with its variables filled in | works | test |
| CTL-32 | Use the ETag as the revision | works | test: 428 without one, 409 for another revision |
| CTL-33 | Never overwrite somebody's change unknowingly | works | test: 409 with what changed since |
| CTL-34 | Write at the same time as others | works | test: of eight writers one wins, seven are told |
| CTL-35 | Learn which operation of a patch is at fault | works | test |
| CTL-36 | Fix a wrong dashboard from the answer alone | works | test: 13 kinds of mistake, each with the place, a code and what to write, and 20 in one answer. By hand 46 wrong dashboards. A name that refers to nothing is told once the shape is right |
| CTL-37 | Read any revision, and go back to it | works | test |
| CTL-38 | Delete a dashboard and restore it within 30 days | works | test; the 30 days were not waited for |
| CTL-39 | Give a dashboard an owner | works | test |
| CTL-40 | Find dashboards by words, tags and owner, page by page | works | test; words in capitals outside ASCII are not found (small things, below) |
| CTL-41 | Store up to 256 KiB | works | test: 413 above, and for a request over 1 MiB |
| CTL-42 | Try any change without effect | works | test |
| CTL-43 | Be told that a query cannot be parsed | not implemented | saved without a word: CTL-F14, `todo` |
| CTL-44 | Find out how many dashboards, revisions, proposals and keys there may be | broken | on no page: CTL-F5, `todo` |

### Proposals

| Id | What a user can do | Result | Evidence |
|---|---|---|---|
| CTL-50 | Let a program or an agent change a dashboard only by proposal | works | test: the same `PATCH`, answered 202 |
| CTL-51 | Keep an agent's key that has `dashboards:apply` from creating, deleting, restoring, reverting and giving away | works | test |
| CTL-52 | Apply a proposal; both names stay on the revision | works | test |
| CTL-53 | Take some changes and leave others | works | test |
| CTL-54 | Not break a dashboard by taking half of what belongs together | works | test: 422 says which other change is needed |
| CTL-55 | Keep an agent from approving its own proposal | works | test, edited ones too |
| CTL-56 | Edit an open proposal, one's own or as a reviewer | works | test |
| CTL-57 | Decline with a reason, or withdraw one's own | works | test |
| CTL-58 | Tell a closed proposal by the error's `status` | broken | the number is replaced by a word: CTL-F6, `todo` |
| CTL-59 | Apply a proposal although the dashboard has moved on | works | test: another field applies, the same one must be edited first |
| CTL-60 | Propose a new dashboard | works | test |
| CTL-61 | Find proposals by status and dashboard | works | test |
| CTL-101 | Let agents apply (`agentsMayApply`) | works | test (tenant): in effect with the next request, on and off |
| CTL-111 | Have 50 open proposals for a dashboard, and be told at the 51st | works | test (soak) |

### Settings

| Id | What a user can do | Result | Evidence |
|---|---|---|---|
| CTL-70 | Read all settings, or one section | works | test |
| CTL-71 | Not overwrite somebody's setting unknowingly | works | test: `version` |
| CTL-72 | Learn which field is wrong | works | test |
| CTL-73 | Not delete data by a slip: a shorter retention must be confirmed | works | test |
| CTL-74 | Trust that a limit that is set is applied | broken | CTL-F4, `todo` |
| CTL-75 | See what applies when nothing is set | works, with a caveat | three defaults are left out: CTL-F9, `todo` |
| CTL-100 | See who changed a setting, and which version it is | works | test (tenant) |
| CTL-102 | Keep a log or trace query from reading too much | works | test (tenant): 422 names the limit |
| CTL-103 | Give a webhook secret that is never shown again | works | test (tenant): not in the setting, not in the audit log |
| CTL-105 | Choose where alerts go, in which form, signed, and whether their end is told | works | test (tenant, `--sink`). How long an alert takes with nothing but this setting: MON-F3 |

What each field does, and how soon (one run each):

| Field | What it does | In effect after |
|---|---|---|
| `general.agentsMayApply`, `proposalTtlDays` | as documented; the days count for proposals made from then on | the next request |
| `retention.metric_samples_days`, `log_days`, `trace_days` | deletes whole UTC days, so 1 day keeps up to two: STO-16, STO-F1 | see there |
| `retention.metric_5m_days`, `metric_1h_days` | nothing, there are no rollups: STO-F2 | |
| `limits.active_series` | refuses new series: ING-90 | 61 s, and 61 s to end |
| `limits.log_ingest_bytes_per_second`, `trace_ingest_…` | 429 with `Retry-After`: ING-91, ING-F6 | 31 and 47 s, 21 s to end |
| `limits.log_query_max_rows`, `trace_query_max_spans` | 422 | 58 s |
| `limits.log_query_max_bytes`, `trace_query_max_bytes` | 422 | 60 and 29 s |
| `limits.samples_per_second` and the five `query_…` | nothing: CTL-F4 | |
| `pool` | only tried with a dry run: a change cannot be undone | |
| `notifications.webhookUrl`, `webhookFormat`, `sendResolved`, `webhookSecret` | as documented | the notifier asks once a minute |
| `notifications.email` | nothing, as the documentation says | |

### Audit log

| Id | What a user can do | Result | Evidence |
|---|---|---|---|
| CTL-80 | See every change: who, what, before and after | works | test: keys and dashboards (settings: CTL-100). By hand every operation: one entry for each change, none for a dry run or a refusal |
| CTL-81 | Tell an agent's changes from a person's | works | test |
| CTL-82 | See everything that happened to one dashboard | works, with a caveat | changes that came as proposals are missing: CTL-F11, `todo` |
| CTL-83 | Search by action, target, person, kind and time, page by page | works | test |

### Requests and errors

| Id | What a user can do | Result | Evidence |
|---|---|---|---|
| CTL-84 | Read the agent API's errors with the same code as the control plane's | works, with a caveat | another content type: CTL-F15, `todo` |
| CTL-85 | Be told about a wrong method or path | works | test: `Allow`, and where the routes are |
| CTL-86 | Be told that a body is not JSON, or not an object | works | test. A tenant named in a request is refused, never used |
| CTL-87 | Be told about a misspelled query parameter | broken | ignored: CTL-F12, `todo` |
| CTL-95 | Look up any error code | works | test: every code that came back is in the documentation's table, with its status |

### The OpenAPI document

| Id | What a user can do | Result | Evidence |
|---|---|---|---|
| CTL-90 | Rely on what the document says about an answer | works | test: every request of the suite (over 600) is held against it; all 30 operations were made to succeed and to refuse. By hand, Ajv 8.20.0 and the suite's own reader agreed on 106 of 106 bodies |
| CTL-91 | Use `/openapi.json` or the control plane's own copy | works | test: the same operations |
| CTL-92 | Handle every status by the document | broken | CTL-F7, `todo` |
| CTL-93 | Know every field of an answer | broken | CTL-F7, `todo` |
| CTL-94 | Generate a client that can write a dashboard or a setting | broken | CTL-F7, `todo` |

## Findings

Reproduce each with its test: `node e2e/run.mjs … --only control --name CTL-18`.

### CTL-F1, major: a dry run that is not spelled exactly `true` is carried out

- **Does:** `DELETE /keys/{key}` with `{"confirmName": "…", "dryRun": "true"}` deletes the key. `"dryRun": 1`,
  `?dryRun=1`, `?dryRun=True` and `?dryrun=true` do the same. One line decides it for every write of the control plane
  (CTL-18).
- **Should:** refuse with 422, as a wrong type in any other field is, or take it as a dry run. "Every write takes
  `"dryRun": true`: it … changes nothing" (`docs/pages/50-dashboards-and-monitors.md`); the OpenAPI document says
  boolean. A shell script or a model that quotes a boolean deletes what it meant to look at.
- **Cause:** `control/src/tenant.ts:613` compares with `=== true` and `=== 'true'` and ignores the rest.
- **Fix:** 422 for any other value, and for a query parameter that is not known (CTL-F12). Small. The monitors API has
  the same defect: MON-F9.
- **Repaired** (D139): `true` and `false` only, in the body or the query, by the one function of `contracts/dry-run.ts`, which the monitors API uses too; any other way to ask is a 422 (`control/test/requests.test.ts`, on every route that writes).

### CTL-F2, major: a rotation with `overlapSeconds: 60` ends the old secret at once

- **Does:** the answer says the old secret is valid for 60 s more. Every service refuses it from the first request
  that does not find the key in a cache. Seen every time it was tried, over ten times (CTL-13). The documentation
  review saw overlaps up to about 63 s fail as well, and 65 s hold (DOC-86).
- **Should:** "`overlapSeconds` (60 to 604,800) keeps the old secret working that long, so a sender can switch without
  a gap" (`docs/pages/60-keys-and-scopes.md`).
- **Cause:** `control/src/tenant.ts:318-320`. KV takes no expiry under 60 s, so a record with less than 61 s to go is
  deleted instead of written. The record of a 60 s overlap always has less.
- **Fix:** give the record at least 61 s, so that the old secret lives a second or two longer, or make 120 s the shortest
  overlap. Small. Also ING-F4.
- **Repaired in #48** (D114): the record itself says when its secret ends, and its KV expiration, never nearer than 90 s, only clears it away. CTL-13 passes on a stage (2026-12-31).

### CTL-F4, major: six of the thirteen limits do nothing, and the answer says they apply

- **Does:** `PUT /settings/limits` takes `samples_per_second`, `query_max_series`, `query_max_samples`,
  `query_timeout_seconds`, `query_max_range_days` and `query_concurrency`, and answers with them under `effective` (CTL-74).
  With all six at 1, and the log and trace limits of the same record already in force, 150 samples were written at once,
  and a query of 50 series, one over 5 days and six at the same time were answered as before. No query took long enough to
  try the timeout; nothing in the code reads it.
- **Should:** the OpenAPI document calls `effective` "What applies". The table in `/docs/control` does say "Stored;
  nothing reads it yet", but whoever sets a limit by API or by an agent does not see it.
- **Fix:** leave them out of `effective`, or refuse them until something reads them. Small. Applying them is the real
  work: `query_timeout_seconds` and `query_max_range_days` look small, the others not.
- **Repaired** (D139): `effective` leaves the six out, and `notApplied` names those that are stored. They are still taken, and applying them is still to be done (`control/README.md`, "Not implemented").

### CTL-F7, major: the OpenAPI document does not have what a client needs to write

- **Does:** the spec of a dashboard and the value of a setting are `type: object` and nothing more (CTL-94). `202`, the
  answer to an agent's `PATCH`, is only in the prose, as is `200` of `POST /proposals`. 415 is nowhere, 413 on four of the 19
  operations that take a body (not on editing a proposal), and 422 is missing for disabling and enabling a key (CTL-92).
  These fields are not described: `dryRun`, `usage`, `deletedBy`, `current`, `revertedTo`, `overlapSeconds`,
  `appliedChanges`, `skippedChanges`, `proposal` (CTL-93).
- **Should:** "Both APIs are described in full, with every schema, in /openapi.json" (`docs/pages/50-dashboards-and-monitors.md`).
- **Also:** public descriptions send the reader to "the README" and name internal decisions (D84, D88, D89).
- **Fix:** put the schema of `viz.dashboard/v1`, which `get_schema` already serves, and one for each section into
  `control/src/openapi.ts`, and add the statuses and fields. Medium; the test then keeps it true.
- **Repaired** (D139): the document has the schema of a dashboard and the value of each settings section, every status and every field, and no pointer into the repository. Every answer that a test of `control/` gets is held against it (`control/test/helpers.ts`), as the suites do on a deployment.

### CTL-F3, minor: a new key can be refused, on and off, for a minute or more

- **Does:** a key whose answer says `"kv": "pending"` is not known everywhere yet. 4 of 32 keys used at once were such: each
  API took and refused them in turn, the last refusal 65 s after the key was made. The suite puts such keys aside.
- **Should:** "A change to a key reaches every service within 60 s", which hardly prepares for 200, 401, 200. What `kv`
  means is in the OpenAPI document only, and not that the key may be refused meanwhile.
- **Cause**, and a sure way to reproduce it: with the lead.
- **Fix:** say in the answer that a pending key may be refused for now. Small.
- **Repaired** (D139): an answer with `"kv": "pending"` has a `note` that says so, and the page says what to expect until then. That a key can be pending at all is how KV works.

### CTL-F5, minor: no page says how many dashboards, revisions, proposals and keys there may be

- **Does:** the numbers (2,000 dashboards, 500 revisions and 50 open proposals for each, 200 keys, 256 KiB for one spec) are
  in `control/README.md` only. "Limits" in `/docs/errors-and-limits` has a row for keys that leads to a page without a number.
- **Should:** that page says "where each limit is documented".
- **Fix:** a table generated from `control/src/caps.ts`. Small.
- **Repaired** (D139): "How much there may be" on the page of the settings, generated from `control/src/caps.ts`; "Limits" leads there.

### CTL-F6, minor: the error for a closed proposal has a word where every error has its status

- **Does:** 409 `proposal-closed` answers `"status": "applied"` (or `"declined"`) instead of `409` (CTL-58).
- **Should:** `status` is the HTTP status (RFC 9457; the OpenAPI document says integer; `/docs/errors-and-limits`).
- **Cause:** `control/src/errors.ts:43` spreads the extra fields over the standard ones; `ops-proposals.ts:457` sends `status`.
- **Fix:** call it `proposalStatus`, and let no extra field replace a standard one. Small.
- **Repaired** (D139): `proposalStatus`, and no extra field of an error replaces one of the six that each has.

### CTL-F8, minor: `dashboards:write` is told the wrong way out, and cannot dry-run everything

- **Does:** creating a dashboard with `dashboards:write` is 403, "propose a patch to an existing dashboard"; an agent with
  `dashboards:apply` is told the right request, `POST /proposals` (CTL-24). A dry run of setting an owner, deleting,
  restoring, reverting or applying is 403, too (CTL-23).
- **Should:** `/docs/keys-and-scopes`: "Proposing dashboard changes and dry runs".
- **Cause:** `control/src/ops-dashboards.ts:144-149`; only creating asks `!c.dryRun` first (line 292).
- **Fix:** name `POST /api/v1/control/proposals`, and allow the dry runs or say which there are. Small.
- **Repaired** (D139): the refusal names the request that proposes the same, or says that there is none. Scopes stay exact for dry runs, and the page says which changes need `dashboards:apply`.

### CTL-F9, minor: `effective` leaves out the defaults of `active_series`, `log_days` and `trace_days`

- **Does:** until `log_days` and `trace_days` are set, `effective` does not have them, although logs and traces are kept for
  30 days; and as soon as any other limit is set, it no longer has the 1,000,000 active series (CTL-75). Also STO-F7.
- **Should:** "What applies: the value, or the default when never set" (OpenAPI).
- **Cause:** `control/src/ops-settings.ts:95` takes the stored value, or the defaults, never both. **Fix:** merge. Small.
- **Repaired** (D139): `effective` has the default of every field that is left out.

### CTL-F10, minor: when a key was last used is always `null`

- **Does:** `lastUsedAt` and `samples24h` are null for every key, however much it is used, and the answer's `usage` reads
  as if something reported them (CTL-19). So nobody can tell which old key is safe to delete.
- **Cause:** nothing calls `Tenant.recordUsage` (`control/src/ops-keys.ts:271`; `control/README.md`, "Not implemented").
- **Fix:** leave the fields out until edge, query and the others report; reporting an hourly "used" is medium.
- **Now** (D139): `usage` is null until something reports, and the description says that null does not mean unused. Reporting is still to be built.

### CTL-F11, minor: the audit log of a dashboard leaves out what was proposed and applied

- **Does:** `GET /audit?targetId=<dashboard>` has direct changes only. Applying a proposal is an entry of the proposal, with
  the dashboard inside `after` (CTL-82). The revisions of the dashboard are complete, with both names.
- **Cause:** `control/src/ops-proposals.ts:337` and `:521`. **Fix:** a second target, or let the filter find both. Small.
- **Repaired** (D139): `targetId` with the id of a dashboard finds the entries of the proposals for it as well, also those from before the repair, but for a proposal that was declined or expired before it.

### CTL-F12, minor: a misspelled query parameter or value is ignored, and the answer looks right

- **Does:** `GET /audit?by=<name>` gives the whole log, `GET /dashboards?deleted=1` the ones that are not deleted,
  `?sort=…` nothing special, `GET /audit?kind=robot` an empty list (CTL-87). A wrong field of a body is refused by name.
- **Fix:** refuse unknown parameters, and values outside a list, with 400 and the ones there are. Small.
- **Repaired** (D139): 400 `unknown-parameter` with the parameters there are, and 400 `bad-parameter` with the values.

### CTL-F13, minor: `expiresAt` takes whatever JavaScript can read as a date

- **Does:** `"2028"`, `"Jan 5 2028"`, `"2028-01-05"` and `"2028-01-05T00:00:00"` make keys (CTL-08); `/audit?since=2026`
  works too. **Should:** "RFC 3339" (documentation, OpenAPI). A time without a zone is read as UTC, and nobody is told.
- **Cause:** `Date.parse` in `control/src/ops-keys.ts:62` and `ops-audit.ts:39`. **Fix:** check the form first. Small.
- **Repaired** (D139): RFC 3339 with a zone, on a day that exists, for `expiresAt`, `since` and `until`.

### CTL-F14, minor: a query that cannot be parsed is saved without a word

- **Does:** a dashboard with `sum(up` is stored with 201 and no warning, as is a time range that ends before it starts
  (CTL-43). `dashboard/README.md` lists query parsing under "Not implemented"; the documentation does not mention it, and
  the dry run "runs every check".
- **Fix:** parse with the parser the query service has, as a lint warning. Medium.
- **Repaired** (D139) for PromQL: the query service is asked about every query that a write brings, and what it cannot read is a warning (`control/src/querycheck.ts`). LogQL and TraceQL are not checked, which the documentation says. A time range that ends before it starts is the warning `empty-time-range`.

### CTL-F15, minor: some errors of the agent API have the wrong content type

- **Does:** 401 (`mcp/src/index.ts:124`) and 415 are `application/json`, 404 is `application/problem+json` (CTL-84).
- **Should:** `application/problem+json` for the agent JSON API (`docs/pages/70-errors-and-limits.md`). **Fix:** small.
- **Repaired** (D139): every error of the agent JSON API is problem details with the six fields; a tool's refusal has `error` and `text` beside them.

### CTL-F16, major, repaired in #41: an agent could apply what another agent had proposed

This one and the next three were held back until their repair was in production (`9406526a`, 2026-12-31).

- **Did:** with `agentsMayApply` off, as it is unless somebody turns it on, only an agent's *own* proposal was refused to it, and one it had
  edited. Of two agent keys, one with `dashboards:write` and one with `dashboards:apply`, the first proposed a change (202), the second applied it with `{}`:
  200, and the dashboard was another. `whoami` said `mayApply: false` for the second all the while.
- **Should:** "nothing changes until a person applies it" (`/docs/dashboards-and-monitors`, D29).
- **Repair:** while the setting is off, a key of kind `agent` applies nothing.

### CTL-F17, major, repaired in #41: a patch of a few hundred bytes could make a document of gigabytes

- **Did:** the `copy` of a JSON Patch (RFC 6902) may copy a part of the document into itself, and nothing bounded what the copies of one patch
  add. Each `{"op": "copy", "from": "/panels", "path": "/panels/x"}` doubles the document, and a patch may have 500 operations. Any key with
  `dashboards:write` could send one, an agent's too, since a proposal is evaluated when it is made; `propose_dashboard` evaluates it once more.
  Likewise 500 operations of `add`, each one level inside the last, left a document that ended what checks it.
- **Measured here**, with the function alone, on the 8.7 KB example dashboard: 8 copies, 409 bytes to send, 0.8 MB; 10 copies 3.2 MB; 11 copies 6.4 MB.
  By that, 16 copies pass the 128 MB that a Durable Object has, as text alone (modelled; not tried on Cloudflare). It would then be reset, with every
  request that is in it at the time.
- **Repair:** all copies of a proposal together add at most 1 MiB, and a document has at most 100 levels (D114). Found while the next one was repaired.

### CTL-F18, minor, repaired in #41: a body nested a few thousand levels deep was answered with 500

- **Did:** `POST /keys` or `/dashboards` with 5,000 brackets inside each other: 500 `internal`; with 2,000 a 422. Any key of the tenant got it, before
  its scopes were looked at. Nothing else was seen to suffer.
- **Repair:** a body nests at most 100 levels, and the answer to a deeper one is a 422 that says so.

### CTL-F19, minor, repaired in #41: a key could have a name that shows as another key's

- **Did:** a name took line breaks, NUL, characters that show as nothing and characters that turn the text around them, and was shown as sent. The
  list of keys and the audit log tell people and programs apart by this name.
- **Repair:** such a character is refused, by name, in the name of a key and in that of a dashboard's owner (`contracts/text.ts`). Names stored before stay.

### CTL-F20, major, repaired in #41 and #48: a key that was disabled or replaced worked for up to 102 s, not 60

This one and the next three were held back until their repair was in production (`05659f62`, 2026-12-31).

- **Should:** "A change to a key reaches every service within 60 s" (`/docs/keys-and-scopes`).
- **Did:** 18 changes in two runs, each service asked every 0.7 s with the old secret, the last time it was still taken, in seconds after the change (run 1 / run 2):

| Change | Ingest | Query | Monitors |
|---|---|---|---|
| Disabled | 102 / 55 | 60 / 53 | 58 / 58 |
| Rotated without overlap | 98 / 61 | 57 / 63 | 56 / 76 |
| Deleted | 66 / 90 | 94 / 77 | 95 / 61 |

  So 20 of 108 took longer than 60 s. Control and MCP refused at once. An overlap after a rotation, and a key's expiry, ended as late for the same reason.
- **Cause:** each instance keeps what it read of a key for 60 s, on top of the 60 s for which KV may answer with an old value; and the end of a secret was only KV's own expiration.
- **Repair:** an instance keeps a key for 20 s and takes it from KV's cache at most 30 s old, so a change is seen everywhere 50 s after KV has it (#41); and the record says when its
  secret ends, so every copy ends with it (#48, D114).

### CTL-F21, major, repaired in #48: after many changes to keys at once, the next ones waited for minutes

- **Did:** a script deleted some keys, then disabled one more and made a new one, as somebody does who cleans up after a leak. Measured on Cloudflare, one run each:

| Deleted before | Answered `"kv": "published"` | The disabled key was last taken by monitors / ingest / query, s | The new key was last refused, s |
|---|---|---|---|
| 10 in 6.5 s | all | 0.5 / 0.5 / 0.4 | never |
| 10 at once | all | 0.5 / 62 / 0 | never |
| 60 in 23 s | the first 11; the other 49 and both later changes `pending` | 152 / 186 / 201 | 161 |
| about 400 in a minute | few | not tried | 553 |

- **Cause:** each change also wrote one record of the tenant's own, always under the same name, and Workers KV takes about one write a second for a name. The queue to KV was one line: the first refusal
  stopped everything behind it for 30 s. Nothing ever read that record.
- **Repair:** the record is gone, each name has a queue of its own that holds the newest value only, and what KV refuses is tried again after a second, then at longer pauses (D114). This was also what lay behind CTL-F3 in a
  tenant with many changes.

### CTL-F22, major, repaired in #48: after 500 changes a dashboard could not be changed any more

- **Did:** 499 changes of one dashboard took 41 s; every later change, revert and apply was a 409 `too-many-revisions`. Deleting it and making it again under its id was refused for 30 days. The limit of 2,000
  dashboards counted deleted ones too, for 30 days (seen with the limit set to 2 on a copy).
- **Repair:** old revisions go to make room, by a rule that keeps the current one, what open proposals are based on, and the last state of each of the last seven days and five weeks; deleted dashboards no longer count (D114).

### CTL-F23, major, repaired in #48: proposals could fill a tenant's storage for good

- **Did:** a tenant's 64 MiB held revisions and proposals, and nothing removed a proposal, whether it was applied, declined or out of date. On a copy with the limits as they are, 566 proposals from a key that may only propose filled
  it: from then on every change to a dashboard of the tenant was a 409 `tenant-storage-full`. Declining all of them changed nothing, nor did 40 days. In ordinary use it was a slow leak.
- **Repair:** closed proposals go after 30 days or sooner, open ones have a limit for each proposer and for the tenant, and neither counts towards the room for dashboards (D114).

### Small things

- The `type` of every control-plane error, `https://viz.bitcru.sh/problems/<code>`, is a 404, in production too.
- Searching dashboards ignores case for ASCII letters only: `ärger` does not find `Ärger`. Repaired (D139).
- Disabling a disabled key answers 200 and writes another audit entry.
- `HEAD` is 405 on every path, and `OPTIONS` 204 without `Allow`. Repaired (D139).
- `webhookSecretSetAt` is a number of milliseconds; every other time is RFC 3339.
- A query past a limit of the tenant is told another name than the setting's: `max_fetch_bytes`, or `max_query_fetch_bytes`,
  for `log_query_max_bytes` and `trace_query_max_bytes`.
- `"version": "2"` for a setting at version 2 is refused with "at version 2, not 2". Repaired (D139).
- A `baseRevision` that never existed is answered "The dashboard changed since". Repaired (D139).
- Proposing a new dashboard under an id that is taken says "Decline this proposal"; none was made. Repaired (D139).
- `/docs/control` lists `pool` among the sections and does not explain it.
- `control/README.md`, "Not implemented", still says nothing reads the two ingest rates and the four log and trace limits.

## Where the documentation, the OpenAPI document and the behaviour disagree

| Documentation | OpenAPI document | Behaviour |
|---|---|---|
| An overlap of 60 s to 604,800 s | the same | 60 s is none: CTL-F2 |
| `dashboards:write` and `dashboards:apply` propose, change and apply | they also read dashboards | they do |
| `dashboards:write`: "dry runs" | names the scopes for each operation | not all of them: CTL-F8 |
| Basic auth for ingest, query and the monitors API | the control plane: Bearer only | the control plane, the agent API and MCP take it, too |
| "Data past a new retention is deleted within minutes" | | whole UTC days, and from R2 later: STO-F1 |
| "with every schema" | not a dashboard's, not a setting's | CTL-F7 |
| Six limits: "nothing reads it yet" | `effective`: "What applies" | nothing: CTL-F4 |
| Error shapes of each API | | the monitors API's, `{"error": {"code", "message"}}`, is missing from the table |

## Not tested

- **The end of a proposal's life.** It takes at least a day. That `proposalTtlDays` sets the date is tested (CTL-100); that
  an expired one is closed is tested in `control/test/`.
- **A real change of `pool`.** It cannot be undone; the dry run is right.
- **The operator's ceilings** (`LIMIT_CEILINGS`): they need a deployment of their own.
- **The limits of 2,000 dashboards and 64 MiB for a tenant** were not reached on the stage.
- **The four OAuth operations** of the control plane (`POST /oauth/approve`, `GET /oauth/grants`, `GET /oauth/grants/{grant}`,
  `POST /oauth/grants/{grant}/revoke`): the MCP review has them.
- Other tenants' data (security review), retention itself (storage review), and the pages of the web app for all this (app
  review).

The last result that was held back here is SEC-F6 of the [security review](security.md): control took an address for the
default destination that no message could reach. Repaired in #50.

## What I ran

- On 2026-12-24, 00:29 to 03:22 UTC, from the review machine: Node 22.24.0, the harness in `e2e/`, and scripts that walked
  every operation with every kind of key. Ajv 8.20.0 as the second opinion on the OpenAPI document.
- The suites, each green in its last runs in a row: `control.e2e.mjs` 54 passed and 17 `todo`, three times (about 2
  minutes); `control-tenant.e2e.mjs` 6 passed, twice (8 to 10 minutes); `control-soak.e2e.mjs` 2 passed, twice (7 minutes).
- How soon a key's end and an overlap's end reach each service: 5 keys and 6 keys, a request every 0.7 to 1 s to each.
- `e2e/test/control.test.mjs` tests the reader that holds answers against the OpenAPI document. Eight mutants of the reader
  (on a copy) were each caught: a missing field allowed, unknown keywords skipped, lists not looked into, undescribed fields
  not reported, unlisted statuses allowed, any date allowed, accepted requests not checked, the wrong path preferred.
- Load: about 80,000 small requests, most of them polls. Cost, modelled: under $0.10. Nothing was made on Cloudflare
  besides what is in the tenant; all keys, dashboards and proposals made are deleted or closed.
