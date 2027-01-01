# Control

The tenant control plane: a `Tenant` Durable Object (one per tenant, SQLite) and the Worker
that exposes it as `/api/v1/control/…`. It holds everything about a tenant that is not
telemetry: API keys, dashboards and their revisions, proposed changes, settings, and an
audit log of every change to any of them. It publishes what the data path needs to KV. The
data path never calls it.

| File | Contents |
|---|---|
| `src/index.ts` | The Worker: CORS, body and `If-Match` parsing, dispatch from the route table, problem-details errors, the `state` hook |
| `src/identity.ts` | `Identity` and `identify()`, the one function that makes one. Today: API keys, verified by edge's own `authenticate` |
| `src/routes.ts` | The route table: method, path, operation, scopes. The Worker dispatches from it and the object authorises from it |
| `src/schema.ts` | The `Tenant` storage schema as versioned migrations (`TENANT_SCHEMA`), and `FORMATS`: the version of everything this component writes for other releases |
| `src/tenant.ts` | `Tenant`: opening (and migrating) storage, the mutation wrapper (one transaction: change + audit row + KV outbox), dry run, the alarm, `provision`, `resolveKey`, `recordUsage` |
| `src/outbox.ts` | From storage to KV: the queue of records to write, one waiting record a name; what a request waits for, what the alarm takes, and when a refused name is tried again |
| `src/ops-keys.ts` | Keys: create, list, disable/enable, rotate, delete; the KV records |
| `src/kept.ts` | What is kept of dashboards and proposals, and what gives way when a cap is reached (D114 (e)) |
| `src/ops-dashboards.ts` | Dashboards and revisions: create, get, list/search, patch, revert, delete/restore, owner, caps |
| `src/ops-proposals.ts` | Proposed changes: create, list, review against the current revision, edit, apply (whole or part), decline, expire; proposals that create a dashboard |
| `src/querycheck.ts` | Puts the PromQL that a write brings to viz-query (`QUERY`, `/api/v1/plan`) and adds what cannot be read to `lint`; without an answer it counts what was not checked (D139) |
| `src/ops-settings.ts` | Settings: general, retention, limits, pool, notifications |
| `src/streams.ts` | Has viz-ingest register a tenant's streams before its senders write: for a new tenant and for a changed pool map (D111) |
| `src/ops-audit.ts` | The audit log's two read routes |
| `src/openapi.ts`, `openapi.json` | OpenAPI 3.1, written next to the handlers, generated to JSON, held equal to the route table by a test |
| `src/oauth.ts` | OAuth building blocks: issuer and resource, credentials (with their tag) and their hashes, sealing, signed registrations, PKCE, scopes, redirect URIs, the authorization request handle |
| `src/ops-oauth.ts` | OAuth grants in the Tenant object: approve (the consent step), list, get, revoke; the token endpoint's code exchange and refresh; RFC 7009 revocation; introspection for the agent surface; the alarm's sweep |
| `src/oauth-http.ts` | The authorization server's public endpoints: RFC 8414 metadata, `/oauth/register`, `/oauth/authorize`, `/oauth/token`, `/oauth/revoke` |
| `src/introspection.ts` | `OAuthIntrospection`, the named entrypoint the agent surface binds (`contracts/oauth.ts`): token introspection for one caller, the tenant from the token, nothing else |
| `src/ratelimit.ts` | Rate limits in front of OAuth (D70, as rewritten after its two reviews): the Rate Limiting binding checks (keys, order, a wider key only after every narrower one was checked, an even share of the request's budget per check, failing open, logged once per isolate, `/healthz`'s status), the client networks a request comes from, the exact per-grant refresh limit's window |
| `src/deadlist.ts` | The list of OAuth credentials found dead (D70 after its second review, R2-M2): recorded when the tenant's object says a token is dead, in the isolate and in `CONFIG` under `oauth-dead:` until the credential expires; refused before any limit or object; bounded reads and writes; failing open |

Runtime dependencies: none. It imports `../edge/src/auth` (key verification),
`../dashboard/src` (the `viz.dashboard/v1` model) and `../contracts/ledger` (`TENANT_ID`).

## What is implemented

### Who is calling

`identify(req, env) → Identity { tenant, subject, kind: 'user'|'agent'|'key', scopes, name?, keyId? }`
is the only place an identity is made, and handlers see nothing else of the request's
credentials. Its one implementation is the API key: edge's `authenticate` (imported, not
copied) proves possession of the secret against KV, then the caller's `Tenant` object says
whether that key is still live and what its kind, name and scopes are. Sign-in is added by
giving `identify` a second branch that returns `kind: 'user'`; no handler changes.
OAuth access tokens are not credentials for this API: their audience is the agent surface's
`/mcp` ("OAuth for agents" below), which calls this API with the grant's own agent key.

- **The tenant is the credential's, always.** The Worker picks the `Tenant` object in one
  line, `idFromName(identity.tenant)`. No route has a tenant in its path. A request with
  `tenant` in its query string or as a top-level body field is refused with 400
  `tenant-not-accepted` rather than silently ignored; headers that look like a tenant are
  ignored. The object refuses an identity whose tenant is not the one it is bound to, and
  re-checks the key on every call.
- **Scopes**: `admin`, `dashboards:read`, `dashboards:write`, `dashboards:apply`, plus edge's
  `write` and `read`, and the ruler's `monitors:read`, `monitors:write`, `monitors:ack`
  (`ruler/src/http.ts` `Scope`; mcp's `list_monitors` and `get_monitor` need
  `monitors:read`). A key can be created with any of them; each service checks its own
  literally, and here the others reach only `whoami`. `admin` is accepted wherever any of
  this API's scopes is. Keys, settings and the audit log need `admin`. `dashboards:write`
  may propose and dry-run; `dashboards:apply` may change dashboards and apply proposals.
- **`GET /whoami`** answers for any scope: tenant, subject, kind, name, scopes, and
  `mayApply`: whether this caller's direct dashboard writes take effect (false without
  `dashboards:apply` or `admin`, and for an agent while `agentsMayApply` is false), so a
  client such as mcp knows without a dry run.
- **Kind.** A key is created as `key` or `agent`. Every mutation stores
  `{ subject, kind, name }`, so the UI can say "by an agent" or "by Dana". There is no
  `user` identity yet; in the tests "Dana" is a key named Dana.
- **The first key** of a tenant is made by `Tenant.provision(tenant)`, reachable only
  through the Durable Object binding. There is deliberately no HTTP route for it: such a
  route would have to take a tenant from the request.

### Keys (screen 8)

| Operation | Notes |
|---|---|
| `POST /keys` | Returns `viz_<keyId>_<secret>` once. `keyId` is 16 and the secret 40 random base62 characters. Only the SHA-256 of the secret is stored, in SQLite and in KV. Name (unique; every character of it can be seen: what shows as nothing or turns the text around it (`contracts/text.ts`) and blank characters are a 422 that names the first, joiners inside emoji and scripts included; the sixteen variation selectors that signs are written with are let through; a name an earlier release stored stays as it is and usable), scopes, kind, optional `expiresAt` (at least 5 minutes away, and no later than the earlier of 3650 days away and a week before 2038-01-19T03:14:07Z, else 422; D88) |
| `GET /keys`, `GET /keys/{key}` | Name, kind, scopes, `prefix` (`viz_<keyId>`), created by/at, expiry, disabled, last rotation, `lastUsedAt`, `samples24h`. No secret and no hash |
| `POST /keys/{key}/disable`, `/enable` | |
| `POST /keys/{key}/rotate` | New `keyId` and secret. `overlapSeconds` (default 0; otherwise 60 to 604,800) keeps the old secret valid that long, and not a moment longer ("KV" below). An expired key is refused (409 `key-expired`); a disabled key rotates, its new secret working once it is enabled |
| `DELETE /keys/{key}` | Needs `confirmName` equal to the key's name, in the body or the query |

A tenant keeps an enabled admin key with no expiry (a *standing* admin key; D84, rewritten after
`design/reviews/d83-keys-r2.md`, N-1): its last standing admin key cannot be disabled or deleted, and
cannot be rotated with an overlap under one hour, whatever admin keys that expire exist (409
`last-admin-key`). A rotation keeps the key's expiry. A tenant with no standing admin key keeps the
earlier rule as a floor: its last usable admin key (admin, enabled, not expired) is guarded the same
way unless another enabled admin key lasts more than an hour. A disabled or expired admin key is not
guarded. control cannot know whether anyone received a key's secret; the app does not count keys it
knows were not received (D84). Tests: `test/keys.test.ts`, "the last admin key with no expiry is
kept…" (the review's E2b with 2 hours, E2c with 1 year, and 90 days; a second standing key lets the
owner key go; a disabled standing key and a standing key without admin do not count; the floor rule,
with a brief admin key and a lasting reader that do not count), "the last-admin rule covers rotation…"
and "rotating an expired key…".

Mutants of D84, applied one at a time to a copy outside the work tree, each run alone under the
machine lock (`keys.test.ts`, its own module cache): round 1's 8 (no rotation guard, no margin,
rotation of an expired key allowed, the overlap minimum off by one, any overlap accepted, disabled
keys counted, keys without admin counted, a disabled row guarded) and round 2's 6 (no standing rule,
an expiring key counted as standing, a disabled key counted as standing, a key without admin counted
as standing, a disabled row treated as standing, no floor rule): **14 of 14 killed** (2026-12-05,
measured here). Four survived their first run on the new code: "no margin" and "keys without admin
counted" (no test reached the floor rule with a brief key or a lasting reader), and "a disabled key
counted as standing" and "a key without admin counted as standing" (the floor rule refused those
cases too, so the standing rule went untested). The tests gained a floor-rule tenant with a
30-minute admin key and a lasting reader, and a two-hour admin key beside the disabled standing key
so that only the standing rule refuses; all four were killed on the rerun. Round 1's own first run
had left "a disabled row guarded" alive. The suite: 230 of 230 tests, `npx tsc --noEmit` clean.

**A write that breaks KV's limits does not hold up the rest; anything KV throws is retried** (D88,
from `design/reviews/d83-keys-r3.md` N3-1, rewritten after `design/reviews/d83-keys-r4.md`). KV
takes a record's `expiration` as 32-bit seconds, so a key expiring after 2038-01-19T03:14:07Z made
its record's `put` throw, and the outbox, which wrote in order until D114, stopped there for good:
later deletes and disables answered `kv: "pending"` and never reached edge.

- **The cap.** `expiresAt` is refused (422) past `maxExpiryMs(now)`: the earlier of now + 3650 days
  and 2^31 − 1 s less 7 days (the longest overlap), so the cap never passes 2038 (N4-2: 3650 days
  alone would from 2028-01-22). A key made before the cap publishes with its record ending at KV's
  limit.
- **Set aside only what is proven permanent, before the write** (N4-1). `kvLimitBroken` checks KV's
  limits (`KV_LIMITS`: a key over 512 bytes and a value over 25 MiB, both documented by Cloudflare;
  a `put` with an expiration past 2^31 − 1, measured in local workerd and not documented, since
  Cloudflare gives no maximum expiration). A row that breaks one is set aside: a key's record becomes a delete of that record (fail
  closed), a key name KV cannot hold and any other write are removed, and an audit entry `kv.refused`
  (by `system`, target `outbox` <seq>, with the limit broken) records it. The call that queued it
  answers `kv: "refused"`. **Whatever KV throws is retried**, a TypeError included (the binding
  raises one for a lost connection too): the row stays, the call answers `kv: "pending"`, the alarm
  retries it. Round 4 set aside on a TypeError, and a transient failure on the only admin key's new
  secret then locked the tenant out when the overlap ended.
- **Whatever its name** (review d83-keys-r5, N5-1): a setting KV can never take goes the same way,
  audited like any other, and the next change of it publishes a newer one.
- **It ends.** A row is set aside at most once while its name is being written; met again, the name
  is left to the alarm. No edit to `setAside` can loop it.

No other field reaches KV's limits: every KV key is `key:` plus 16 characters or a section plus a
tenant id of at most 64 characters, and every value is a small record or a setting.

Tests, `test/keys.test.ts`: "an expiry beyond 3650 days is refused…" (2099 and 3651 days refused,
3649 days published, a pre-cap key with a 2099 expiry disables and enables with `kv: "published"`);
"W2: …" (a key record and a setting KV can never take, waiting since before a later delete; the
delete publishes, the leaked key gets 401 at edge, the refused key's record is gone after the alarm,
two `kv.refused` entries naming the limit); "a write that breaks a KV limit, queued by the call itself, answers kv
"refused"; whatever KV throws is retried, a TypeError included" (a fake KV that rejects after a 1 ms
timer with a TypeError for a lost connection, a RangeError, and errors carrying 400, 503 and 429: each
rotation answers "pending", nothing is audited, and after the alarm the new secret works at edge;
then a create whose record is forced past 2^31 s answers "refused", its key gets 401, one audit
entry); "a KV that keeps failing does not keep the call…" (`{ timeout: 5000 }`, the fake KV rejecting
after a 1 ms timer: a delete answers "pending" and lands on the alarm); "records KV can never take are
set aside and audited, whatever their name…" (round 6, N5-1: an over-long key row, a row of another
name expiring at 2^32 and a key's deletion queued in that order; after one alarm the outbox is empty,
the key gets 401 at edge, two `kv.refused` entries); "kvLimitBroken at its
boundaries" (N5-4: 512 and 513 bytes of key, 25 MiB and one byte over, 2^31 − 1 and 2^31, a
delete); "create refuses an expiry past the 2038 bound when "now" is 2030" (N5-2, through
`expiryOf`, the pure check `create` calls); and "the expiry cap is 3650 days, and never past 2^31 s
less the longest overlap" (`maxExpiryMs` at 2026, 2028, 2030 and 2037).

Mutants, round 5 (2026-12-05, measured here), `MUTANT_TESTS=test/keys.test.ts MUTANT_TIMEOUT_S=120
node scripts/mutants.mjs "<name>"` on a scratch copy, one mutant per invocation under the machine
lock, each with its own module cache; the unmutated file passed 18 of 18 there first. **12 of 12
killed, one of them by timeout**, which `scripts/mutants.mjs` now counts as a kill (see "Mutation
checks"):

| Mutant (`D88 r5: …`) | Result |
|---|---|
| no expiry cap on create | killed (1 test) |
| the cap ignores 2038 (3650 days only) | killed (1) |
| no clamp of a record expiration to KV's limit | killed (1) |
| no limit check before the put (a refusal is only a retry) | killed (3) |
| a write KV threw on is set aside (a transient failure loses the write) | killed (2) |
| the revocation generation can be set aside | killed (1) |
| a key record set aside is dropped, not deleted | killed (2) |
| a set-aside is not audited | killed (3) |
| kv state hides a refusal | killed (1) |
| a failed delete is retried at once, for ever (round 4's hanging mutant) | killed (1): the 5 s test timeout fails it cleanly |
| a set-aside leaves the row in place | killed (3): the per-drain bound ends the drain |
| no per-drain bound, and a set-aside leaves the row in place | **killed (timeout)**: a synchronous loop in the object, which no vitest timer can interrupt; no result within 120 s, the process group ended by `timeout` |

The last mutant needs two edits, the bound and the set-aside, so the bound is what keeps a faulty
set-aside from hanging the object. The suite: 236 of 236 tests (25 files), `npx tsc --noEmit` clean.

Round 6 (2026-12-05, after `design/reviews/d83-keys-r5.md`, measured here), the same way on a fresh
`git archive` copy (control, contracts, edge, shard, ruler, mcp, dashboard, janitor, compact, flush,
ledger, publisher) outside git; the unmutated file passed 20 of 20 there first. **15 of 15 killed,
one of them by timeout.** "The revocation generation can be set aside" is now the intended
behaviour, so it is replaced by its opposite; three of the reviewer's mutants that survived round 5
are added:

| Mutant | Result |
|---|---|
| `D88 r6`: a revocation generation KV cannot take is never set aside (it blocks the outbox; N5-1) | killed (1) |
| `D88 RV5-1`: a key of exactly 512 bytes counts as over the limit (N5-4) | killed (1) |
| `D88 RV5-2`: no value-size check (N5-4) | killed (1) |
| `D88 RV5-5`: create checks now + 3650 days, not the 2038 bound (N5-2) | killed (1) |
| the other eleven of round 5 (patterns re-anchored where the revocation line went) | killed, "no per-drain bound…" again by timeout at 120 s; no workerd left running |

The suite: 238 of 238 tests (25 files), `npx tsc --noEmit` clean.

**After merging `origin/main` (D89, `861bd22`) into the keys branch** (2026-12-05, measured here). D89
moved the maintenance request out of the drain (`maint.owed` in `tenant_meta`, set in the
transaction that deletes the outbox row, sent by `sendOwed` after each drain step); D88's drain rules
are unchanged around it. D89's mutants R1 to R7, applied by hand on the retention branch, are now in
`scripts/mutants.mjs`. Run as above on a fresh `git archive` copy outside git, one mutant per lock
job, each with its own module cache; the unmutated files passed first (`keys.test.ts` 20 of 20;
`retention-apply.test.ts` and `settings.test.ts` 17 of 17).

| Mutant | Tests run | Result |
|---|---|---|
| the 15 D88 mutants above | `keys.test.ts` | **15 of 15 killed**, "no per-drain bound…" by timeout at 120 s, as before |
| `D89 R1`: the send back inside the drain, after the KV write | `retention-apply`, `settings` | killed (4) |
| `D89 R2`: the published retention row owes nothing | same | killed (4) |
| `D89 R3`: a failed send deletes the owed row | same | killed (2) |
| `D89 R4`: the alarm ignores an owed request | same | killed (1) |
| `D89 R5`: the record published without its revision | same | killed (6) |
| `D89 R6`: the request sent without `retentionRevision` | same | killed (3) |
| `D89 R7`: the owed revision is the latest, not the highest | same | **survived**, and equivalent: the outbox drains in `seq` order and a record's revision is assigned in the transaction that queues it, so the latest is the highest (as the retention branch found) |

No workerd was left running. The suite on the merged head: **243 of 243** tests (26 files),
`npx tsc --noEmit` clean.

**After merging `origin/main` (D85 limits, `5bf8146`) into the keys branch** (`bab26b7`, 2026-12-05,
measured here). The merge had one conflict, `design/DECISIONS.md`, kept as a union in number order;
`tenant.ts` took D85's `parseLimitCeilings` beside the D88 and D89 drain without a conflict, and
`openapi.json` regenerates unchanged. The suite: **249 of 249** tests (27 files, D85's
`siglimits.test.ts` added), `npx tsc --noEmit` clean, under the machine lock with a fresh module cache.
The D88 and D89 mutants were **not rerun** on this head; all 22 of their replacements were checked to
still apply to it (D85 changed `ops-settings.ts` and `tenant.ts` outside the mutated lines).

**KV.** Every change is written through in edge's record format, exactly:
`key:<keyId>` → `{ tenant, secretSha256, scopes, disabled, expiresAt? }`. A rotation issues a new
`keyId`, because edge's record holds one hash per `keyId`.

A secret that ends says so in its record (D114): `expiresAt`, Unix milliseconds, is when the key
expires or when the overlap after a rotation is over, whichever is first. Every service refuses the
secret from that moment, also from a copy it has cached. The record's KV expiration only clears it
away afterwards. KV takes no expiration nearer than 60 s, so a record that ends sooner than 90 s from
the write is given one 90 s away (`kvExpiration`), and the shortest overlap the API takes, 60 s, is
60 s long. A record written by an earlier release has no `expiresAt`: its secret ends when KV
removes the record and the copies of it have gone, until the next change to the key writes it again.

**From storage to KV** (D114 (d), `src/outbox.ts`). The records a change leads to are rows of `outbox`,
committed with it, and KV is written from those rows only.

- **One waiting record a name.** A newer record replaces the one that still waits, in the
  transaction of its own change.
- **In order for each name.** One write at a time for a name, and a row goes only when KV has taken it
  or a newer one. After an eviction or a crash the rows are still there and are written again.
- **Names are independent.** KV takes about one write a second for one name (Cloudflare's documented
  limit) and answers 429 to more. A name it refuses, for this or any other reason, is tried again
  after 1 s, then after 2, 4 and so on up to 60 s; the others go on.
- **Who writes.** The request writes what it queued, five names at a time for the whole object, keys
  before settings, and among waiting keys the newest and the oldest by turns. It answers
  `kv: "published"` when KV has all of it, and `kv: "pending"` after 3 s when it has not. The alarm
  takes what is left 5 s after it was queued, or when a refused name is due, up to 500 names at a time.

`revocation:<tenant>` (`{ generation, revokedBefore }`), which releases before D114 wrote, is not
written any more: nothing ever read it. The name is not to be used for anything else.

**How long a revoked key keeps working.**

| Where | Bound | Kind of number |
|---|---|---|
| This API | None: the `Tenant` object is asked on every request | Tested here |
| Edge, in an isolate that has the key cached | Up to 20 s after KV shows the change (`HIT_TTL_MS` in `edge/src/auth.ts`) | Tested here with edge's clock parameter: accepted at 19 s, refused at 20.001 s |
| KV's own cache in a location | Up to 30 s: edge asks for a copy no older than that (`cacheTtl`, the least KV allows) | Cloudflare's documentation; that edge asks for it is tested in `edge/test/auth.test.ts` |
| Total on the data path | 50 s after KV has the change, longer if KV itself is slow to pass it on, for which it gives no bound | The sum. To measure: disable a key on a deployed viz-* stack and time the first 401 from several regions |

A deleted key is the same. If KV itself is down when a key
is revoked, the response says `"kv": "pending"` and the write is tried again as above; the
key keeps working at edge until it lands, whatever KV threw. A write that breaks one of KV's
limits (checked before it is sent) is not retried: it is set aside (a key's record deleted
instead), recorded as `kv.refused` in the audit log, and the response says `"kv": "refused"` (D88).

**Usage.** `Tenant.recordUsage(tenant, [{ keyId, at, samples }, …])` is the interface, to be
called with batches (one call per flush interval, not per request). It keeps hourly
buckets, so "samples in the last 24 h" is to the hour. Until something calls it,
`lastUsedAt` and `samples24h` are `null` for every key, and so is `usage` in the list. Nothing calls it today.

### Dashboards (screens 1 and 7)

A revision is the whole spec, its content hash (`revisionOf`; this is `baseRevision` and
the `ETag`), and a number counting from 1 (what people say: "revision 14").

| Operation | Notes |
|---|---|
| `POST /dashboards` | `validate` errors refuse (422, each with path and suggestion); `lint` warnings are returned. Optional `owner`, `message` |
| `GET /dashboards/{id}` | `?view=spec` (default), `outline`, or `resolved` with `var.<name>=<value>`; `?revision=<n>` for an old one |
| `GET /dashboards` | `q` (name, id, intent, owner, tags), `tag`, `owner`, `deleted=true`; returns name, intent, tags, owner, panels, last changed at and by whom, `total`, and `state: null` |
| `PATCH /dashboards/{id}` | RFC 6902 `ops` against `baseRevision` or `If-Match`. Stale: 409 `stale-revision` with `currentRevision`, `currentNumber`, `changedUnderneath` (a diff summary from the base to now) and `revisionsSince` (who, when, message) |
| `POST …/revisions/{n}/revert` | A new revision with the old content |
| `DELETE /dashboards/{id}`, `POST …/restore` | Soft: not listed, restorable until `restorableUntil`, 30 days unless the tenant keeps very many (below), then purged by the alarm with its revisions and proposals |
| `GET …/revisions`, `GET …/revisions/{n}` | Who, when, message, kind, diff summary, proposal and proposer if any |
| `PUT …/owner` | The owner column of screen 1 is control-plane metadata, not part of the spec |

- **Dry run** (D139). Every write takes `dryRun: true` in the body or `?dryRun=true` in the query, by the rule
  all of viz's APIs share (`contracts/dry-run.ts`, read once for every route in `askedOf`, `src/tenant.ts`): any
  other value or spelling, or `true` in one place and `false` in the other, is a 422 and changes nothing. The same code runs
  inside the same transaction, which is then rolled back, so the report (validation, lint,
  diff summary, new revision id and number) is what the real call does. The answer begins with `dryRun: true`. It
  has no `ETag`, a new key has no `id`, `prefix` or `secret`, a rotated one no `prefix`, a new proposal no `id`. A dashboard has the `revision` and `number`
  that the change would give it. The exception is `POST /oauth/approve`, whose dry run the approval page is built from.
- **Queries** (D139). After the object has answered a write of a dashboard or a proposal, a dry run too, the Worker puts each new or changed PromQL query to viz-query with the
  caller's own key: at most 30, three at a time, three seconds in all (bounds chosen). It asks for a plan at the beginning of 1970: whether an expression can be read is the same
  then, and viz-query finds no files to read. Measured on Cloudflare (`spikes/s35-notify-stage/README.md`), over a metric of 123,000 series: a dashboard of ten queries is answered in 0.6 to 1.0 s and one of thirty in 1.4 to 1.9 s, each query checked; planned for now it was 3.4 to 5.5 s and 4.3 to 5.9 s, most of them not checked. One that cannot be read is a
  warning in `lint`; `queriesNotChecked` counts those it could not ask about. Nothing is refused. Neither checked nor counted: LogQL and TraceQL, a query that the defaults of its variables do not fill in (`lint` has `bare-variable`), and
  the uses of a fragment after its first. A query that names its own time (`@`) is planned for that time, and may have files read.
- **Search** compares names, ids, intents, owners and tags in NFC and without regard to case, in every script (`list`,
  `src/ops-dashboards.ts`), and `tag` with a whole tag.
- **Caps** (`src/caps.ts`, overridable with `CONTROL_CAPS`), and what is kept (`src/kept.ts`, D114 (e)):
  - *Refused*: a spec over 256 KiB (413); more than 2,000 dashboards in use, 200 keys, or open proposals past 50 a
    dashboard, 100 or 4 MiB a proposer, 1,000 or 16 MiB a tenant (409 `too-many-proposals`, with `per` saying which). Whoever is
    refused can make room at once: a deleted dashboard and a closed proposal no longer count.
  - *Gives way*: a dashboard keeps 500 revisions, and the dashboards in use 64 MiB of them. Past either, old ones are
    removed, so that those left are spread over the whole history. The current one, what an open proposal is based on and what
    the dashboard was at the end of each of the last seven days and of the last five weeks (UTC, a week ending with its Sunday) always stay: at most twelve and
    the bases. The newest 50 go last. A change is refused (409
    `tenant-storage-full`) only when nothing that may go is left. The audit entry of the change names what went
    (`revisionsRemoved`). Numbers are never used again, so they have gaps; a removed revision is a 404 that says it may be gone.
  - *Deleted dashboards* are kept for 30 days, up to 2,000 and 64 MiB of them. Past that, those that had existed for the shortest time
    go first; the answer to the deletion says until when (`restorableUntil`), a later deletion can make it sooner, and the purge has an audit entry of its own.
  - *Closed proposals* are kept for 30 days, up to 1,000 and 16 MiB of the whole tenant; past that, those closed first go sooner. Their removal is not audited. The audit entries
    of a proposal say who proposed what and why, its size and its outline, and not its content, which is in the revision it became.
- **The `state` hook.** `state` is computed from data, which this component never holds.
  `createWorker({ dashboardStates })` takes a function `(tenant, ids) → states`; the list
  then fills each item's `state`. The default Worker has no hook and returns `null`.

### Proposed changes (screen 7)

A proposal is a list of named changes, each a group of ops with a reason, against a base
revision, plus a message.

- **Who gets a proposal.** `POST /dashboards/{id}/proposals` always. `PATCH` when the
  caller sends `"propose": true`, lacks `dashboards:apply`, or is an agent while
  `agentsMayApply` is false: the response is then 202 with the proposal instead of 200.
- **Review.** `GET /proposals/{id}` evaluates the proposal against the dashboard as it is
  now: `moved`, per-change `applies` / `conflicts` / summary, the overall diff summary
  against the current revision, the revision it would produce, lint, and `needsRebase`.
- **`needsRebase`** is set when the dashboard moved and any of these holds: an op fails; the
  result is not a valid dashboard; a change touches a part of the dashboard that was edited
  since the base. The third is what stops a `replace` from silently overwriting someone's
  newer edit. Paths are compared up to the first array index, because indices shift.
- **Apply** (`POST /proposals/{id}/apply`): whole, or `changes: [names]` for a subset (always
  in the proposal's order). Creates a normal revision of kind `apply`, attributed to the
  approver, with the proposal id and the proposer recorded. A partial apply closes the
  proposal. Refused with 409 `needs-rebase`; with 422 `selection-invalid` when the subset
  depends on a change left out; with 409 `stale-revision` when the reviewer names the
  revision they looked at and it is no longer current.
- **Edit first** (`PUT /proposals/{id}`): the proposer or anyone who may apply replaces the
  changes with ones that fit the current revision, which also rebases it. Editors are
  recorded.
- **Decline** needs a reason. A proposer may withdraw their own.
- **Expiry**: 30 days by default (`general.proposalTtlDays`, 1 to 90). An overdue proposal
  counts as expired at once; the alarm then closes it and writes the audit entry.
- **Agents.** An agent applies no proposal, whatever scopes its key has, unless
  `general.agentsMayApply` is true (default false): 403 `self-apply` for one it wrote or edited,
  403 `agents-may-not-apply` for any other. It may decline one. For the same reason an
  agent's direct patch becomes a proposal, and its create, revert, delete and restore are
  refused with 403 `agents-may-not-apply`.

**Proposals that create a dashboard** (`POST /proposals` with `{ spec, message }`). The same
flow for a dashboard that does not exist yet, so an agent can put a new dashboard in front of
a person for review instead of describing it in text.

- **Proposing** needs `dashboards:write`. The spec is validated with the dashboard package's
  `validate` (422 `invalid-dashboard`, each error with its pointer and suggestion, exactly as
  `validate` reports it), and its id must be free: 409 `dashboard-exists` (live) or
  `dashboard-deleted` (restorable). Size caps and the per-id cap of open proposals apply.
  Nothing else is written: no dashboard, no revision. The proposal is `kind: "create"`,
  `dashboard` = the id it would create, `baseRevision` "" and `baseNumber` 0, no `changes`;
  the spec is in the full view, not in lists.
- **Review** (`GET /proposals/{id}`) validates the stored spec again and checks the id
  against the tenant as it is now: `exists`, `reasons`, the one-line summary, and the
  revision it would become (number 1) with lint. `current` is null.
- **Apply** is whole (no `changes`, no `baseRevision`; 422 otherwise) and needs the right
  to create dashboards directly: `dashboards:apply` (or `admin`) and, for an agent,
  `agentsMayApply`. So an agent key is refused with 403 `agents-may-not-apply` whatever its
  scopes, its own proposal or another agent's, as for a change. The spec is validated again; the dashboard is created by
  the same code as `POST /dashboards`, its revision 1 of kind `apply` with the proposal and
  proposer recorded, and the person who applied it as creator. One audit entry,
  `proposal.apply`, with `created: true`.
- **Idempotent.** The same caller proposing the same spec (same `revisionOf`) while its
  proposal is open gets that proposal back: 200 `outcome: "unchanged"`, nothing written,
  no audit entry, whatever the message says. Another caller, or another spec, is another
  proposal. Applying twice, or two applies at once, creates one dashboard and one revision;
  the second is 409 `proposal-closed` with `appliedNumber`. Once one proposal for an id is
  applied, another for the same id reviews as `exists: true` and is refused with 409
  `dashboard-exists`.
- **Edit** (`PUT /proposals/{id}` with `spec`) by the proposer or anyone who may apply:
  validated, same id (422 otherwise); `ops`/`changes` are refused, as `spec` is for a change.
  Decline and expiry are as for any proposal. Purging a deleted dashboard deletes its
  proposals but keeps an open proposal to create one under that id.

### Settings

`GET /settings`, `GET /settings/{section}`, `PUT /settings/{section}` with
`{ value, version?, confirmShorter?, dryRun? }`. Each section has a version, counted from 1;
`version` in the request makes the write conditional (409 `stale-version`).

**What a section says (D139).** `value` is what was set, null when nothing was. `effective` is what applies: the value, the
default of each field it leaves out, and, for `limits`, the ingest rates as the ceilings cap them. A field that is stored and that nothing
applies is not in `effective`, and `notApplied` names it (`NOT_APPLIED`, `src/ops-settings.ts`). `{}` is a value: every field at its default.
A PUT may send back the whole document as it was read with `value` changed; a field beside `value` that differs from
what it is now is a 422. `webhookSecretSetAt`, inside `value`, and always viz's to set, does not refuse the rest: the answer's `ignored` names it.

| Section | Value | Published to KV |
|---|---|---|
| `general` | `{ agentsMayApply, proposalTtlDays }` | no |
| `retention` | `{ metric_samples_days?, log_days?, trace_days? }`, 1 to 3650 days, 30 when left out. `metric_5m_days` and `metric_1h_days` are refused, since viz makes no rollups; one that was stored before is taken as it is stored, and goes when it is left out. The value replaces the stored one, so a field left out returns to its default. Any change that shortens what is kept needs `confirmShorter: true`, a field left out included (below) | `retention:<tenant>`, the value, always with `metric_samples_days` |
| `limits` | `{ active_series, samples_per_second, query_max_series, query_max_samples, query_timeout_seconds, query_max_range_days, query_concurrency, trace_ingest_bytes_per_second, log_ingest_bytes_per_second, trace_query_max_spans, trace_query_max_bytes, log_query_max_rows, log_query_max_bytes }`, any subset (the last six since D85: "Trace and log limits" below). `LIMIT_CEILINGS` (JSON, operator) caps them, and fills a left-out ingest rate | `limits:<tenant>`, the value as is |
| `pool` | `{ pool, slots, spread }`. The pool must be the tenant's dedicated pool, `dedicatedPool(tenant)`: `tenant/<id>` with `_` written `-`, or the shared pool of `DEFAULT_POOL`, and one edge accepts (`validBasePool`: `POOL_NAME`, and no `/traces` or `/logs` suffix; D66, below) | `pool:<tenant>` → `{ pool, slots, spread, epoch }` |
| `notifications` | `{ email[], webhookUrl, webhookFormat, sendResolved, webhookSecret }`. `webhookUrl` is held to `contracts/webhook.ts` when it is saved (https, a public host name, no user name or password; D112); one stored before that goes on as it is until the section is next saved. `webhookFormat` is `alertmanager` (default) or `json` (`viz.notification/v1`); `webhookSecret` (16–512 characters) is **write-only**: kept in `tenant_meta`, never in the value, so no read, list or audit entry holds it; the value shows `webhookSecretSetAt` instead. Left out, the secret is kept while `webhookUrl` is unchanged and dropped when it changes; `null` removes it. The ruler's notifier sends to this webhook as its receiver `viz:default` (below). `email` is stored, not acted on | no: read over the binding (`notificationTarget`), so the secret is not in KV |

**Retention.** A PUT replaces the stored value, as in every section, so a field it leaves out
returns to its reader's default: 30 days for `trace_days` and `log_days` (the janitor's
`DEFAULT_SIGNAL_DAYS`) and for `metric_samples_days`. Whether a PUT
shortens retention is judged on what is kept before and after, field by field, with those
defaults (`DEFAULTS.retention` in `src/ops-settings.ts`; D63, revised after review B-1 of
`design/reviews/signals-end-to-end.md`). So `{"metric_samples_days": 60}` over `{30, trace_days:
365, log_days: 400}` is refused with 422 `confirmation-required`, `shortened` and `leftOut` both
`["log_days", "trace_days"]`, and a `fix` that says to send them too. A signal set for the first
time below 30 days is a shortening as well.
Until this change only the fields the new value named were compared: that PUT was accepted, and
the janitor then kept traces and logs 30 days.

**A change usually applies within minutes (D89).** The published `retention:<tenant>` carries
`revision`, the section's new version. Once the outbox has written a changed record to KV, the
same transaction that removes the row records a maintenance request as owed (`tenant_meta`
`maint.owed`: the highest revision published).
- **The send.** After the write to KV, the Tenant object sends `{ v: 1, tenant, retentionRevision }` to
  the maintenance queue (`MAINT_QUEUE`, bound to `viz-maint`; `contracts/maintenance.ts`) with
  `delaySeconds` 120 (`RETENTION_APPLY_DELAY_S`). viz-ingest then runs the tenant's maintenance.
- **On a stale copy.** If the run reads a record older than `retentionRevision`, it expires nothing
  with it and retries; after 5 deliveries (about 6 minutes after the change) it stops waiting, still
  expires nothing, logs that, and looks again within the hour (`stack/README.md`; re-check r2-M1).
- **What the request is independent of.** It is apart from the outbox: a queue that is down holds
  back only the request, which the one alarm retries every 30 s. A key's disable or any other KV
  publication is not held back (review of D89, M-1). `kv` in a response says only whether KV was
  written.
- **What sends.** A dry run, a refusal, an unchanged value and any other section send nothing. A
  longer retention sends too (the run then finds nothing to expire). Without the binding, nothing
  is sent (as before).
- **Why.** Before D89 nothing was sent. S20 measured on a stage that an idle tenant's confirmed
  shortening was not applied: its expired data was still answered 70 s after the change, until a
  request was sent by hand. That it would have stayed until the expiry date computed with the old
  policy is inferred from the code, not observed.

**Pool map.** The first map gets the shared map's epoch plus one; raising `spread` bumps
the epoch. Everything else (another pool, another slot count, a smaller spread) is refused
with 409 `pool-change-unsupported`, because it needs the drain-and-handover protocol of
DESIGN §4.1, which is out of scope here. The pool must be one edge accepts as a map's pool, by
edge's own function, `validBasePool` (`shard/src/pool.ts`, moved there from `edge/src/route.ts`
so both import it; D66, revised after review M-5). That means a valid pool name (`POOL_NAME`: no
`_`, at most 120 characters) that does not end in `/traces` or `/logs`, the suffixes of the
derived span and log pools (`contracts/BATCH.md`, "Streams per signal"). Anything else is refused
with 422 `invalid`, field `pool`: edge would turn every write of the tenant into a 503. The
tenant's dedicated pool is `dedicatedPool(tenant)`: `tenant/<id>` with `_` written `-`, so tenant
`acme_prod` gets `tenant/acme-prod`. Asked for `tenant/acme_prod`, control refuses and names
`tenant/acme-prod`. Two ids that differ only there share their dedicated objects, each with its
own map, streams and epoch (D38). Tenants `traces` and `logs` can be created (tenant ids are
unchanged) and use the shared pool, but cannot have the dedicated pool `tenant/<id>`. A shared pool
(`DEFAULT_POOL`) that breaks the rule is refused for every tenant, with a fix for the operator.

**A tenant's streams are registered before its senders write (D111).** In production a shard refuses
the first write of a stream until the tenant's ledger has logged it (D61), and the sender gets one
503. So control has viz-ingest register them ahead, through its entrypoint `TenantStreams`
(`contracts/ingest.ts`; the binding `STREAMS`, no Durable Object class of another Worker):
- **A new tenant.** `provision` asks before it makes the first key, for the shared pool. The bootstrap
  route waits for it: 1.4 s on Cloudflare (`spikes/s27-registration/`), and up to five while the tenant's
  ledger cannot write its log.
- **A changed pool map.** `PUT /settings/pool` asks before the change is made and published, for the
  map the change would store, and takes as much longer. That map comes from a trial of the change itself,
  rolled back. The key is checked again after the wait, because it may have been disabled meanwhile. A dry
  run, a refusal and a map that changes nothing ask nothing.
- **It never fails what it is done for.** A viz-ingest that is down, slow, or a release without the
  entrypoint: the tenant is created and the map published all the same, and a note is kept
  (`tenant_meta` `streams.owed`). The object's one alarm asks again after 2 s, then twice as long each
  time up to 15 minutes, 20 calls in all (about three hours), then logs one error and stops. A stream
  nobody registered ahead registers itself when it is first written to, at the cost of that one 503.
- **What asks nothing.** Changes of limits, retention and the other sections: they change no shard.
  Spans and logs have no switch per tenant; all three signals' streams are registered at once.

### Trace and log limits (D85, 2026-12-05; revised after its review and its re-check the same day)

**Implemented.** The `limits` section takes six more fields: `trace_ingest_bytes_per_second` and
`log_ingest_bytes_per_second` (1,024 to 10^10; read by edge, which sends each span or log shard its
share; the shard refuses past it with 429, contracts/BATCH.md "Ingest byte rate"), and
`trace_query_max_spans`, `log_query_max_rows` (1 to 10^8), `trace_query_max_bytes`,
`log_query_max_bytes` (1 to 2^40; read by query for Tempo's and Loki's APIs, where they only lower
query's own limits). Each is an integer in range and at most its `LIMIT_CEILINGS` entry, if any. A
value that leaves out an ingest rate is stored with that rate's ceiling when the deployment has
one, so the record says what is enforced (without a ceiling, left out means not limited). Published,
as before, as the whole value in `limits:<tenant>`. The openapi description lists them
(`openapi.json` regenerated).

*The ceilings reach every tenant (review M-3).* A ceiling checked only on a PUT caps neither a
tenant that never wrote its limits nor a value stored before the ceiling was lowered. So
`LIMIT_CEILINGS` is now declared in `wrangler.jsonc` (`"{}"`, none) and set once for the deployment
in `deploy/workers.json` `shared_vars`, which gives the same value to the ingest Worker; edge caps
the two ingest rates with it where it reads them (edge/README.md). Chosen over republishing every
tenant's record when the ceilings change: that needs a pass over every tenant's object and a KV
write each at a deploy, and still leaves tenants without a record uncapped until each is written.
A ceiling on a query field only stops a higher value being written: query's own limits
(`QUERY_LIMITS`) are the operator's cap there, since the signal fields only lower them.

*One parser, failing closed (re-check M-6, m-9).* `LIMIT_CEILINGS` is parsed by
`contracts/limits.mjs` `parseLimitCeilings`, which edge and `deploy/configure.mjs` use too: unset,
empty or `{}` is no ceilings; otherwise a JSON object of limit fields and positive integers, an
ingest ceiling at least 1,024 (the floor rates have). Anything else makes a PUT of limits 503
`limit-ceilings-unusable` naming the variable; before, a parse error here read as "no ceilings" while
edge refused every tenant's writes. Configure refuses a release with such a value.

*What applies (re-check m-10).* In `effective`, each ingest rate is capped by its ceiling, or is the ceiling where the value sets
none, as edge enforces them. When the ceilings cannot be read, `effective` has the stored rates and
`limitCeilingsError` says why. A stored limit above a ceiling that was set later may be sent back unchanged; any other value above it is refused.

*The lowest ingest rate is 1,024 bytes a second (review m-4; `MIN_INGEST_RATE` in
`contracts/limits.mjs`).* A few bytes a second, a typo for kilobytes, would hold a tenant to one small
request per shard every few minutes. At 1 KiB/s a tenant on one slot may burst 10 KiB, about one
small export; lower is not a limit anyone means. Edge enforces whatever the record holds; this
checks what control writes, and the parser holds a ceiling to it too.

**Not implemented.** Readers for `samples_per_second` and the metric `query_*` fields (found while
doing this; they were stored and never read before D85 too); a default for the rates (the
ceiling acts as one); the web app's Settings does not show the new fields. Operator query limits
written by hand into `limits:<tenant>` (query's camelCase fields) are erased by the tenant's next
PUT of the section, which replaces the whole record (review m-5; this predates D85): the fix is an
operator-only record or field, a contract change of its own, not made here.

**How it was verified** (local workerd, 2 workers, a fresh `--fsModuleCachePath` per run): `npx
vitest run` 26 files, 233 tests passed (227 before, plus `test/siglimits.test.ts`'s 6); `npx tsc --noEmit` clean. The test reads what control published with the readers that enforce it: edge's
`ingestRate` and query's `tenantLimits`; bad values (0, negative, fractional, a string, null, a
boolean, 2^53, over range) are 422 and publish nothing; 1,023 and 1 for a rate are 422; ceilings refuse and fill a left-out rate, and edge, given the
same ceilings, holds a stored value above a lowered ceiling and a tenant with no record at it;
another tenant's record is untouched, a `tenant` field is refused, and a `read` key gets 403; a GET
shows the stored rates and the effective ones under the ceilings; six values the parser refuses make
a PUT 503 naming `LIMIT_CEILINGS`, publish nothing, and leave the GET answering with the reason.

**Mutants** (applied to a copy of the tree outside git, `test/siglimits.test.ts` run with a fresh module cache; C1 to C3 on the first version, C1 and C4 on the first revision (killed), and on the second C1 and C4 again with C5, C6 and the shared parser's P1 and P2, all killed, and D1 in `deploy/` (its README); the tenant's own record is published by code D85 did not change, and its scoping is covered by `isolation.test.ts`):

| Mutant | Caught by |
|---|---|
| C1: ingest rate left out lifts the ceiling | 1 failed; first: `test/siglimits.test.ts` "the operator's ceilings hold, and a value that leaves an ingest rate out is stored with its ceiling, never as "not limited"" |
| C2: a rate of 0 accepted | 1 failed; first: `test/siglimits.test.ts` "refuse what their readers could not use: not positive integers, out of range" |
| C3: ceilings not applied to the new keys | 1 failed; first: `test/siglimits.test.ts` "the operator's ceilings hold, and a value that leaves an ingest rate out is stored with its ceiling, never as "not limited"" |
| C1 (rerun on the revision): ingest rate left out lifts the ceiling | 1 failed; first: `test/siglimits.test.ts` "the operator's ceilings hold, and a value that leaves an ingest rate out is stored with its ceiling, never as "not limited"" |
| C4: no lowest rate | 1 failed; first: `test/siglimits.test.ts` "refuse what their readers could not use: not positive integers, out of range" |
| C1 (rerun on the second revision): ingest rate left out lifts the ceiling | 1 failed; first: `test/siglimits.test.ts` "the operator's ceilings hold, and a value that leaves an ingest rate out is stored with its ceiling, never as "not limited"" |
| C4 (rerun, on the shared constant): no lowest rate | 2 failed; first: `test/siglimits.test.ts` "refuse what their readers could not use: not positive integers, out of range" |
| C5: control reads a refused LIMIT_CEILINGS as none (fails open) | 1 failed; first: `test/siglimits.test.ts` "a LIMIT_CEILINGS the shared parser refuses fails closed: a PUT of limits is 503 naming it, never "no ceilings" (re-check M-6)" |
| C6: GET shows the stored rate, not the one in force | 1 failed; first: `test/siglimits.test.ts` "a GET shows what applies: each ingest rate capped by the deployment's ceiling, beside the stored value (re-check m-10)" |
| P1: the parser accepts a ceiling given as a string | 1 failed; first: `test/siglimits.test.ts` "a LIMIT_CEILINGS the shared parser refuses fails closed: a PUT of limits is 503 naming it, never "no ceilings" (re-check M-6)" |
| P2: the parser accepts an unknown field | 1 failed; first: `test/siglimits.test.ts` "a LIMIT_CEILINGS the shared parser refuses fails closed: a PUT of limits is 503 naming it, never "no ceilings" (re-check M-6)" |
**Conflict risk.** The keys branch also changes `src/openapi.ts` (a hunk a few lines below the
settings description changed here) and `openapi.json` (generated: regenerate after merging both).
Nothing here touches key handling or the app.

### The service surface (`contracts/control.ts`, decision D39)

Two RPCs on `Tenant`, reachable only through the Durable Object binding (viz-ruler binds it by
`script_name`, as the gateway does for `provision`); no HTTP route leads to them. Both answer
`not_provisioned` for an object bound to another tenant or not provisioned, `schema_too_new`
when a newer release holds the storage, and carry `v: 1` (formats `rpc.notification-target`,
`rpc.service-key`, golden files under `test/golden/formats/`).

- **`notificationTarget(tenant)`** → `{ version, target: { url, format, sendResolved, secret } | null }`:
  the `notifications` section as the notifier needs it, secret included. The secret is given
  only while the stored value's `webhookSecretSetAt` equals the time it was set, so a value an
  older release rewrote without the field leaves requests unsigned rather than signed with a
  secret nobody set for that URL. Read only.
- **`serviceKey(tenant, service, instance)`** → a key `viz_<keyId>_<secret>` named
  `service:<service>/<instance>` with the scopes the contract fixes (`viz-ruler`: `read`,
  `write`). Created on the first call, rotated on every later one (the previous secret ends at
  once), one audit entry `key.service` by `system:viz-ruler`. It
  is an ordinary key: listed, and a person can disable it (then the call answers `disabled` and
  issues nothing until it is enabled) or delete it (the next call issues a new one). Names
  starting with `service:` are refused for keys a person creates (422), so a person's key can
  never be taken over by a rotation. Counts against the tenant's key cap.

No schema migration: the secret is a row of the existing `tenant_meta` table (k
`notifications.webhookSecret`), and the `notifications` value only gains optional fields, which
a release that does not know them shows as they are; schema version stays 2.

### OAuth for agents (`contracts/oauth.ts`, decision D44)

The control plane is the OAuth 2.1 authorization server for the agent surface's `/mcp`, as the
MCP specification's "Authorization" section (revision 2026-07-28,
https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization) describes: an MCP
client (Claude, an IDE agent) gets a token a person approved, scoped to what that person's key
holds, revocable, and good only at `/mcp`. mcp/README.md describes the resource side.

**Endpoints** (outside `/api/v1/control`, no API key; the gateway routes them here).

| Endpoint | What it does |
|---|---|
| `GET /.well-known/oauth-authorization-server` | RFC 8414: issuer `PUBLIC_URL`, the endpoints below, `code_challenge_methods_supported: ["S256"]`, `token_endpoint_auth_methods_supported: ["none"]`, the five grantable scopes, `authorization_response_iss_parameter_supported: true` (RFC 9207). `registration_endpoint` and `client_id_metadata_document_supported: true` only when the signing key is set (D99) |
| `POST /oauth/register` | RFC 7591, public clients only. **Stores nothing**: the client id is the registration (name, redirect URIs, issue time), signed with HMAC-SHA-256 under the Worker secret `OAUTH_CLIENT_KEY` (format `id.oauth-client`). Redirect URIs: 1 to 5, https or http on `localhost`/`127.0.0.1`/`[::1]`, no fragment, no user info, no spaces or backslashes, **ASCII only** (a bidirectional or invisible character could make the URI read as another on the consent page; percent-encode, and write an IDN host as punycode: review of D44, m-3), at most 512 characters. The name is shown without the characters that show as nothing (`displayName`; the set is `contracts/text.ts`, which mcp uses too), cut at 100; one of which nothing shows is "unnamed application". Confidential auth methods, other grant or response types and unknown scopes are refused. 503 without the key |
| `GET /oauth/authorize` | Validates the request: the client id (a signed registration, or an `https` URL whose Client ID Metadata Document it fetches, below), the redirect URI equal to a registered one, or for a registered loopback URI the same URI on any port (D100; else 400 and nothing is sent anywhere), `response_type=code`, a 43-character `code_challenge` with method `S256` (plain and none refused), known scopes (default `read dashboards:read monitors:read`), one `resource` equal to `<PUBLIC_URL>/mcp` or `https://<alias>/mcp` for a host in `VIZ_HOST_ALIASES` (D102; scheme and host compared without case; `<PUBLIC_URL>/mcp` when none is named). It answers in one of **three forms by `Accept`** (D107, "The page to approve on" below): plain text, a page that opens the app's approval page for a browser, and the facts for that page. All are `no-store`, `Vary: Accept`, `no-referrer`, and may not be framed. The text (no markup, CSP `default-src 'none'; frame-ancestors 'none'`) says what is asked and how a person approves it, with a request handle (format `oauth.request`). Errors the client should hear about are shown with the callback link that would deliver them; **this server never redirects by itself** (every redirect URI is the client's own claim, so an automatic redirect would make it an open redirector) |
| `POST /oauth/token` | `authorization_code` (with `code_verifier`, `redirect_uri`, `client_id`, `resource`) and `refresh_token`. Form encoding only; a parameter sent twice, an `Authorization` header or a `client_secret` is refused. A code or refresh token without this deployment's tag (below) is `invalid_grant` **without asking any tenant's object**. Answers `{ access_token, token_type: "Bearer", expires_in: 3600, refresh_token, scope }`, `Cache-Control: no-store`. A grant or code approved for a resource this deployment no longer serves (one from before the address moved to viz.bitcru.sh, D75, or for an alias since removed, D102) is `invalid_grant` and nothing is spent, so its client authorizes again; the token is issued for the grant's own resource |
| `POST /oauth/revoke` | RFC 7009 with `token` and `client_id`. An access token ends alone; a refresh token ends its grant. Unknown tokens and tokens of another client: 200, nothing changes; one without the tag reaches no object |

Every body here (and the control API's own) is read from the stream with a cap (`readCapped`, `contracts/body.ts`): one sent without
`Content-Length` is never buffered past the limit (16 KiB for the form endpoints, 8 KiB for
registration, 1 MiB for the API; review of D44, m-2).

**The gateway** (`deploy/gateway/src/index.ts`) forwards exactly these five paths here and
`/.well-known/oauth-protected-resource` and `…/mcp` to viz-mcp (on an alias host, `/mcp` and both
metadata paths are served too, with `Deprecation`, and the five here are a 308 to viz; D102); near misses (`/oauth`, `/oauth/x`,
`/oauth/token/`, `/.well-known/openid-configuration`, `…/oauth-authorization-server/x`,
`…/oauth-protected-resource/x`, …) are 404 (`gateway.test.ts`, 7 routed paths and 11 near
misses; the gateway suite passed 95 of 95). Its three OAuth mutants (paths not routed; matched as
prefixes; the resource metadata sent to control) were run in a scratch copy on 2026-11-19
(`node gateway/scripts/mutants.mjs "OAuth:"`): 3 of 3 killed. `deploy/README.md`'s route table
does not list these paths yet (another engineer's file).

**The page to approve on** (D107) is the app's document `/connect` (`app/README.md`, "The approval page"). What control
does for it, in `src/oauth-http.ts`:

| `Accept` | Form |
|---|---|
| names `text/html`, not below `text/plain` | HTML, always 200: one script opens `/connect` with the same query, and the words are for a browser that runs none (what this is, the rule, a link to the text form by `viz_text=1`), in the design system's colours and sizes. It checks, fetches and counts nothing, so it says the same about every request; the policy allows that one script and the page's style, each by its hash |
| names `application/vnd.viz.oauth-request+json` | the facts (`OAuthRequestView`), or a problem document whose `code` says what is wrong and whose `tell` holds the link that tells the application, when there is one (`OAuthRequestProblem`) |
| names `text/html`, and the query has `viz_text` | the plain text, unchanged, in an HTML page that breaks its lines to the window: for a person whose browser runs no scripts |
| anything else, or nothing: a wildcard, `application/json`, `text/plain` | plain text. Its words are for people and change; the last line is `request: ` and the request to approve, for a program that reads it |

The text and the facts are made from one checked request (`checkRequest`), so they cannot say different things. The link that
declines (`access_denied`, the state, `iss`) is made here and opened by the page, on a press.

**One approval per request** (D107). A request is known by its application and its PKCE challenge, which a client makes for one request.
Approved again while the first code is unused (a lost answer, a second tab), the first grant ends (`replaced`) and the new one
takes its place, in one audit entry that names both; once the code was used, the answer is 409 `already-approved`, also when
the grant has ended since. A dry run says the same and changes nothing. The record is the code's row, which stays until the code would
have expired, ten minutes after the approval (without what it sealed, once the grant has ended): the request could then be approved
again, and that grant ends by itself too unless its code is used.

**The wording a grant was approved under** (D107). What a scope is said to allow (`OAUTH_SCOPE_WORDS`) can change, and a later release
must not make an earlier approval reach further than the person read. So the words have a version (`OAUTH_WORDS_VERSION`, 2 since `read` says "metrics, logs and traces"). The
request says in which it was shown, the grant records it (`words_version`; the current one at most, and 1 for a request that says none),
introspection tells the agent surface with every token (`wordsVersion`), and renewing a token does not change it. A new approval of the same
application makes a grant under the words shown then (`test/words-version.test.ts`, where a later release answers).

**An application's earlier connections** (D107). An application that signs in again gets a new grant; the one it had goes on until
somebody ends it or it expires. The answer to an approval, and to its dry run, lists the same application's other live grants that the
same key approved and whose code was taken (`earlier`, newest first: when each was approved, and when it last got a token).
`"ends": [...]` in the body names the ones to end: in the approval's transaction, before the bounds are counted, so a tenant with no room can approve by ending
one, and in the approval's audit entry (`endedGrants`). An id that is not in that list is 422 and nothing is approved, unless it is a grant of
this application that has ended since, which is passed over: some applications end their own first. The application is its client id: one
that registers itself anew at every sign-in has a new id each time, and its earlier grants are not listed.

**The consent step: `POST /api/v1/control/oauth/approve`** (route table, scope `admin`, audited,
`dryRun`). The page sends it with the person's key; a person without a browser sends it by hand:
`{ "request": "<handle>", "scopes"?: [...], "ends"?: [...] }`.
- Only a **person**: kind `key` (later `user`) with `admin`. An agent key is refused with 403
  `approver-not-a-person`, whatever its scopes. Until a person signed in can be followed the way a
  key is, **only an API key approves**: an approver whose subject is not `key:<id>` is refused
  (403 `approver-not-a-key`; review of D44, M-1), and `Tenant.invoke` accepts no identity without
  an API key in the first place.
- The grant holds the requested scopes, or those in `scopes` (some of them, or a narrower one that a
  requested one includes; any other is 422), **that the approving key itself holds**; `admin` counts for the dashboards scopes it stands for
  in this API, never for `read` or `monitors:read`, and is never granted itself. The rest are
  `withheld` and named, but for one that a granted scope includes (`dashboards:write` reads, `dashboards:apply`
  does both: `OAUTH_SCOPE_INCLUDES`), which is said to come with it. Nothing in common: 403 `nothing-to-grant`.
- The handle is checked again in full (it is not trusted from the page): signature, age of an
  unbound registration (24 h), exact redirect URI, resource, scopes.
- A wider dashboards scope includes the narrower ones (`OAUTH_SCOPE_INCLUDES` in `contracts/oauth.ts`, held to the routes here and to mcp's
  checks by a test in each): `dashboards:write` also reads, `dashboards:apply` also reads and proposes. The page says so beside the scope, a warning
  names what is included without having been granted by name, and `withheld` never lists it: leaving `dashboards:read` out while `dashboards:write` is granted withholds nothing.
- The answer, and a refusal at a limit, says whether the tenant lets agents apply changes by themselves now (`agentsMayApply`): the page says
  it beside `dashboards:apply`. A refusal for the hour's approvals says how long it lasts (`retryAfterS`, and `Retry-After`), to the second.
- `dryRun: true` is the consent preview: the grant exactly as it would be, `redirect: null`,
  nothing stored.
- Approval stores the client in the tenant (first time), the grant, the grant's key
  `oauth:<grantId>` (kind `agent`, the grant's scopes, expiring with the grant; published to KV
  like any key) and the code; one audit entry `oauth.grant.approve`. The answer carries
  `redirect`: the client's callback with `code`, `state` and `iss`, which the person opens in
  the browser that started the connection (within 10 minutes), plus `returnsTo` (host and URI)
  `publishedOn` (host and URL of a client's metadata document and when it was read, `readAt`, or
  null) and `warnings`, in the
  page's order, and without the client's name, which is its own words: approve only if you started this yourself,
  just now, since anyone can make an authorization link and send it (said for every redirect, review of D44, m-5);
  the client's name is the one it gives itself, unchecked; where the description was read and who could
  have written it, or, of a registered client, that nobody is known to have made it; for a
  copy past its freshness, the page's two stale sentences (design review round 2, R2-1); where
  the approval code goes (for a loopback callback, a program on the computer that opens the link,
  which any program listening on that port can be); what a granted scope includes; what was withheld (`contracts/oauth.ts`
  `OAuthApproveAnswer`; the design review of the page, C3). The authorize page says the same.
- An application's name is shown as one line (`displayName`): the characters that show as nothing or change direction (`contracts/text.ts`) and
  runs of white space become one space, a letter has at most three marks, it is cut between letters at 100 characters, and a name of which nothing
  shows is "unnamed application". It is cleaned when it is signed or stored and again when it is read, so names from earlier releases are too. Letters of
  different scripts that look alike are not told apart.
- Bounds per tenant: 20 approvals in any hour (429 with `Retry-After`), 50 clients, 50 live
  grants, and each grant's key counts against the 200-key cap. At 50 clients, a client with no live
  grant is deleted in the approving transaction and named in its audit entry
  (`after.evictedClient`): first, least recently used first, one that can be bound again unchanged
  (a document client, a registration under 24 hours old, or one whose last grant ended more than 7
  days ago); when none can, the least recently used of the rest. 409 `too-many-clients` only when
  all 50 hold a live grant (D101, revised after review A4 and again after its round 2, B4). A
  registered client that keeps its id and is evicted, or forgotten by the alarm, cannot be approved
  again (422 `registration-expired`, which says to remove viz from the application and add it
  again). A refusal at a bound lists the application's earlier connections by the approving key (`earlier`) and what the
  key does not hold (`withheld`), as an approval would: ending one with `ends` makes room, except in the hourly bound.

**Client ID Metadata Documents (D99; draft-ietf-oauth-client-id-metadata-document-03).** A client
whose id is an `https` URL is described by the JSON document at that URL (`src/cimd.ts`; Claude,
Claude Code, ChatGPT and VS Code publish one). At `/oauth/authorize`:
- The URL is checked before anything is fetched: no IP literal in any notation, no single-label or
  special-use name (`localhost`, `.local`, `.internal`, `.arpa`, `.test`, `.example`, `.invalid`,
  `.onion`, `.lan`, `.home`, `.corp`, `.intranet`, `.private`, `.localdomain`), no port, user
  information, query, fragment or dot segment, a path other than `/`, lower case, not a host of this
  deployment, at most 512 characters.
- One GET, no credentials, `redirect: "manual"` with every 3xx refused, 5 s over headers and body,
  the body read up to 5,120 bytes (a larger `Content-Length` refused before reading), 200 and a JSON
  media type only. 429, 5xx, network failure and timeout: 503 with `Retry-After`; anything else:
  400. Neither is cached, and neither redirects to the client. The page says only "could not be read
  just now" (503) or "does not serve a usable client metadata document" (400); the reason goes to the
  operator's log without the URL (review A2). A refusal of the URL itself says which rule it breaks, and not the URL:
  no refusal repeats text of the request (D107, `OAuthRequestProblem`).
- The document must name the URL as its `client_id`, a `client_name` (1 to 400 characters), 1 to 10
  acceptable `redirect_uris`, no secret and no shared-secret method, `none` among its methods
  (ChatGPT's names `private_key_jwt` and `none`, and is accepted as a public client), and
  `authorization_code`/`code` where it lists grant and response types.
- A valid document is fresh in the isolate for its `max-age` (0 for `no-store`, `no-cache`,
  `private`, which are not kept; at most 3,600 s; 300 s by default), 256 documents, least recently
  used first out. Past its freshness it is kept as the last valid copy for up to 3 hours more
  (`CLIENT_METADATA.staleMaxSeconds`), and served only when that URL's own fetch is not allowed or
  fails for a moment; the page then says "viz could not read the address again just now. This is
  the copy it read 3 h 40 min earlier, at 22:50 UTC." and "The description may have changed
  since." (the age measured against the page's own time; `staleCopySentences`). A fetch that finds
  it gone or invalid drops it, and so does a valid answer that says `no-store` (review A1; round 2,
  B2; the design review's round 2, R2-3).
- Limits (fail open): per document URL and requesting network (`documentNetwork`: an IPv4
  address, an IPv6 /48, or `workers` for Workers egress), D70's source binding under
  `d:u:<hash>:<network>` (120 a minute per location); per URL from every network, the `/48` binding
  under `d:U:<hash>` (1,200 a minute); per host, failed fetches only, the `/48` binding under
  `d:f:<host>` (1,200 a minute), after which that host gets no fetch here for the window of a URL
  this isolate holds no copy of. Review A1: a budget per host alone was spent by failures on made-up
  paths, which blocked the real documents on `claude.ai`, `chatgpt.com` and `vscode.dev`. Round 2,
  B1: a budget per URL alone let one network block VS Code's document, which says `no-store` and is
  fetched at every authorization. Round 3, C1: that network was the IPv6 /64 D70's page limit
  counts, so one /48, or ten /64s such as a home /60, could spend the whole 1,200; the share is now
  counted per /48. Still possible: someone who can send 1,200 failing requests a minute for one host
  at one location (from many networks, or Workers egress) stops documents from that host that are
  not held being fetched there; one /48 or one IPv4 address spends at most 120 of a URL's 1,200, so
  refusing one URL to everyone at a location for a minute takes requests from ten distinct /48s or
  IPv4 addresses (Workers egress counting as one) kept up all minute (a held copy is then served
  stale, with the notice).
- What was read is signed into the request handle (HMAC under a key derived from
  `OAUTH_CLIENT_KEY`, format `id.oauth-client-document` 1). Approval verifies it and does not fetch
  again: a missing, forged, other-client or over-60-minute snapshot (by its signing time `iat`) is
  422. The snapshot also signs when its content was fetched (`fetched`, never after `iat`; a fresh
  copy from the cache keeps its own) and whether it was a stale copy (`stale`, design review round 2,
  R2-1). A client
  already bound takes the document's current name and redirect URIs, and that fetch time
  (`registered_at`); content fetched earlier and approved later changes nothing about it and is
  checked against its current URIs (review A3; round 2, B3, which found the signing time let a
  cached copy signed later roll a client back). The page shows the document's URL under
  "Described at", the one verified fact about such a client, with what it is worth: it
  shows only where the description is published, and anyone who can put files on that host could
  have written it; when the redirect URI's host differs from the client id's host, the page says
  where the approval code goes instead (review A7; design review C1, C2). The dry-run approval
  carries the same as `publishedOn` and `warnings` (C3), the stale sentences included (R2-1).

**What a Worker cannot enforce.** Where the document's host name resolves. `fetch()` resolves and
connects inside the runtime with no hook between, so a public name whose DNS points at a private,
loopback or link-local address is fetched; a DNS-over-HTTPS check first would not bind the
connection to its answer (rebinding). What bounds it: IP literals refused here and by Workers
themselves, port 443 only, no redirect followed, the size and time caps, a reply that must be a
JSON client document naming its own URL, nothing of a failed fetch returned to the client, and no
private network behind Cloudflare's egress for viz to reach. Recorded in D99, with what would
change it.

**What the UI shows, and what it must still.** What a consent page has to show was listed here before there was one: the
client's name marked as its own claim; the redirect URI's host with the loopback warning (MCP "Localhost Redirect URI Risks":
MUST); each scope in plain words, which of them the person's access lacks, and a way to untick any; the resource; the
lifetimes; the tenant; approve and decline. `/connect` shows all of it (D107). Approval takes a key in a header and no cookie, so
there is no form to protect with a token; the framing and the fresh-press rules are in D107's threat model. Still to build:
a grants screen (settings): client, scopes, approved by, created, last used, expires, status
(`live`, `suspended`, `revoked`, `expired`) and why it ended; revoke; suspend and resume (the
grant's key disabled and enabled); grant-related audit entries alongside. Until then grants are listed and revoked through the API.

**Grants, tokens and their lifecycle.**
- Codes: single use, 10 minutes, bound to the client, the exact redirect URI, the PKCE challenge
  and the resource. **Any failed exchange spends the code**; a second use of a code (also after a
  failed one) **revokes the grant**, and with it any tokens it issued (OAuth 2.1 §4.1.3).
- Access tokens: 1 hour, the grant's resource as audience. Refresh tokens: 30 days, **rotated on
  every use**; a used one is kept a day, and presenting it again (or presenting any refresh token
  with another client's id) **revokes the grant**. A refresh may narrow the scope, never widen it.
- A grant ends at 90 days, when its code was never exchanged (alarm, `not-exchanged`), when its
  refresh token went unused 30 days (`idle`), when its code is spent by a failed exchange
  (`exchange-failed`: wrong verifier, client, redirect URI or resource; nothing was issued, so it
  could never issue), on reuse (`code-reuse`, `refresh-reuse`, `wrong-client`), by the client (RFC 7009, `client`) or by a person
  (`POST /oauth/grants/{id}/revoke`, `person`). Ending a grant deletes its tokens and code and
  its key (from KV too), in one transaction, one audit entry. Ended
  grants stay listed 90 days (`GET /oauth/grants?status=all`); a client with no live grant is
  deleted after 30 days (`oauth.client.expire`).
- The grant's key may be **disabled** like any key (the grant is `suspended`: the resource refuses
  its tokens; refresh still rotates) and enabled again; it cannot be rotated or deleted on its
  own (409 `grant-key`: revoke the grant), and persons cannot create keys named `oauth:…`.
- **A grant follows its approver's key**, so it is never broader than that key later either:
  while the approver's key is disabled the grant is `suspended`; once it is deleted or expired
  the resource and the token endpoint refuse the grant at once, and the alarm ends it
  (`approver-gone`) with its key: at once for a deletion, and at the key's `expiresAt` for an
  expiry (an alarm deadline since the review of D44, m-1). **It fails closed**: a grant whose
  recorded approver is not a key counts as ended (`revoked` at introspection, `approver-gone` at
  the next alarm).

**What is stored, and the service surface.**
- Codes and tokens are stored as the SHA-256 of the whole string (format `credential.oauth`:
  `<vzc1|vza1|vzr1>.<tenant>.<43 base62>`; the tenant is in clear so the server can find the
  tenant's object, which then holds only the hash, so a credential edited to name another tenant
  matches nothing there).
- **The 43 characters are a 27-character body and a 16-character tag** (`contracts/oauth.ts`
  `CREDENTIAL_TAG`): HMAC-SHA-256 under a key derived by HKDF from `OAUTH_CLIENT_KEY` (its own
  salt, so not the registration key itself), over prefix, tenant and body, each of the first 16
  bytes as `BASE62[byte % 62]` (about 95 bits). Since the review of D70 the body is layout 2: the
  marker `e`, the credential's expiry in 4 characters, and 22 random ones (about 131 bits); the
  Worker refuses one past its expiry like a made-up one ("Rate limits in front of OAuth", 0).
  Layout 1, issued before, is 27 random characters (about 160 bits) and still served. The
  token endpoint, revocation and `OAuthIntrospection` check it in the Worker, before any tenant's
  object is asked: a made-up credential, for a tenant that exists or not, reaches no object and
  writes nothing (review of D44, M-2). The tag makes nothing valid; the object's hash does.
  Without `OAUTH_CLIENT_KEY` nothing is minted (approve answers 503 `oauth-unavailable`) and every
  credential is refused before the object. **Replacing the key ends every code and token too.**
- **The grant key's secret is never stored in clear.** It is sealed (AES-256-GCM, key derived by
  HKDF-SHA-256 from the credential, tenant and grant authenticated; format `oauth.sealed`) under
  each live code, access token and refresh token. Only a request presenting one of them can
  recover it, so neither a dump of the object nor a stolen database yields a working credential.
- `Tenant.oauthToken`, `oauthRevoke` and `introspectAccessToken` (`contracts/oauth.ts`
  `TenantOAuthRpc`, results `v: 1`, format `rpc.oauth`) are reachable only through the Durable
  Object binding, which only this Worker uses for them: the first two from its `/oauth/*`
  handlers, the third from **`OAuthIntrospection`** (`src/introspection.ts`), a named
  `WorkerEntrypoint` export of this Worker and the one thing the agent surface binds here
  (`{ "binding": "OAUTH", "service": "viz-control", "entrypoint": "OAuthIntrospection", "props":
  { "caller": "viz-mcp" } }`, review of D44, M-1). Its whole surface is
  `introspectAccessToken(token, resource)`: a caller whose `props.caller` is not in
  `OAUTH_INTROSPECTION_CALLERS` (`viz-mcp`) gets `{ v: 1, status: "unauthorized" }`; the tenant is
  the one the token names (no tenant argument); a token not shaped like an access token, or
  without the tag, is `inactive` (`unknown`) and reaches no object. viz-mcp holds no binding to
  the `Tenant` class any more, which could call every method of every tenant's object (`invoke`
  with a made-up identity, `provision`, `serviceKey`, `notificationTarget`). Introspection checks the
  token's expiry, its grant's state, the audience (the resource the caller names must be the
  grant's), and the key's state, then returns the identity (`key:<id>`, kind `agent`, the
  grant's scopes, `mayApply` as `whoami` computes it) and the grant's key for downstream calls.
  It answers `inactive` with a reason (`unknown`, `expired`, `revoked`, `suspended`,
  `audience`), and `not_provisioned` for another tenant.
- **Storage: schema version 3** adds four tables (`oauth_clients`, `oauth_grants`, `oauth_codes`,
  `oauth_tokens`), `readableFrom: 1`: additive; the previous release opens it unchanged and
  ignores them (tested). Rolled back to it, OAuth stops (no token endpoint, no introspection),
  and each grant's key stays an ordinary agent key that expires with its grant. **Version 4** (D107) adds one
  column, `oauth_grants.words_version`, 1 for every grant from before it, `readableFrom: 1` too: an older release does
  not read it, and the grants it makes are recorded as 1, the wording it shows.
- The alarm also wakes for: a grant's end, an unexchanged code's expiry, a grant going idle, a
  client to forget, an ended grant to delete, and an approver key's expiry. Expired and rotated
  tokens are deleted on the next refresh of their grant and by any alarm.
- **A token request or a revocation that changed nothing writes nothing.** The alarm is set (and
  KV published) only after one that wrote a row (`Tenant.rowsWritten`, a counter of this
  instance's own statements, compared before and after): each `setAlarm` is billed as a row
  written, and before the review of D44 (M-2) every such request, a made-up one included, set
  it twice.

### Rate limits in front of OAuth (D70)

**Production has served OAuth without any of this since 2026-11-19**, when the owner deployed `main`
at PR #8 (`vis.bitcru.sh`): the endpoints are public with the tag and the object's checks, reuse
detection included, and without layer 1, the expiry check in the Worker or the list. "Required
before OAuth is exposed publicly" (review of D44, M-2) **was not met**; this change, with the deploy's
gate ("Needed changes elsewhere"), is the remedy. Revised again on 2026-11-26 after the third look
(`design/reviews/d70-rate-limits-r3.md`, reject until R3-B1 is fixed): dispositions under "Round 3"
in "How it was verified".

Required before OAuth is exposed publicly (review of D44, M-2). Rewritten after D70's adversarial
review (`design/reviews/d70-rate-limits.md`). The review rejected the first layer as first built:
one dead credential of a tenant could spend that tenant's budgets (B-1). The first layer also
counted genuine credentials by network, and every client on Cloudflare Workers shares one address
(M-1). **Changed again after the second review** (`design/reviews/d70-rate-limits-r2.md`, approve
with changes): a wider key is asked only while every narrower one was checked (R2-M1); a list of
credentials found dead (R2-M2, the owner's choice over accepting the residual); an even share of
the budget per check (m-1); expired genuine credentials not counted by network (m-2); and the
grant view counts refreshes (R2-M2). The dispositions are under "Round 2" in "How it was verified".

The tag already keeps a made-up credential away from every object. What is left is cost and abuse.
Its measured shape decided the keys ("How it was verified", the cost table):
- Registration, the authorization page and a made-up credential cost the Worker alone (0.2–0.5 ms
  here, nothing written), and anyone can send them.
- What reaches a tenant's object is a credential this deployment made. An exchange or a refresh
  writes 9 rows and 2 `setAlarm`. A replay of a spent or revoked one costs an object request and
  writes nothing.

**0. Credentials carry their expiry** (`contracts/oauth.ts`, layout 2; `src/oauth.ts`
`mintCredential`, `credentialExpired`). The 27 characters before a code's or token's tag are now
the marker `e`, its expiry and 22 random characters. The expiry is in whole minutes since
2026-11-01, rounded up: never earlier than the expiry its row stores. The tag covers it.
- `/oauth/token`, `/oauth/revoke` and `OAuthIntrospection` refuse a tagged credential once its
  expiry and `EXPIRY_GRACE_MS` (60 s, for the Worker's clock against the object's) have passed. A
  code dies in the Worker 10 minutes after issue, an access token after an hour.
- The refusal is the answer the object would give: `invalid_grant`, 200 at revocation, `inactive`
  `expired` at introspection. It comes before any rate limit counts the request and before any
  object is asked, and it is not counted against the sender's network either: the credential is
  genuine and its HMAC is paid (round 2, m-2; before, the token endpoint and revocation counted it
  there, so a broker presenting its users' month-old tokens could get 429 instead of `invalid_grant`).
- The shape and the tag are unchanged, so a release that knows only layout 1 reads layout 2.
- A layout 1 credential, issued by the previous release, carries no expiry. It goes to its object as
  before until it expires there.

**0b. Credentials found dead are listed** (`src/deadlist.ts`; round 2, R2-M2). A dead credential
that has not expired (a rotated refresh token, one of a revoked grant, an access token of an ended
grant) has a good tag and a future expiry; only its tenant's object knows it is dead. Without a
record, each replay reached the object and counted against the tenant's fuse for the credential's
whole life, 30 days for a refresh token. Anyone holding one live refresh token of a grant, its
client or a thief of an idle grant's token, can collect them at layer 2's limit (6 a minute) and
replay the stock after the grant has ended.
- **When**: the tenant's object says so (contracts/oauth.ts, a promise of the contract):
  `invalid_grant` on the `refresh_token` grant; `inactive` with `unknown`, `expired` or `revoked`
  at introspection (`DEAD_INACTIVE_REASONS`; never `suspended` or `audience`, which can come back);
  `dead: true` from revocation, a field added to `RevokeResult` because RFC 7009 answers 200
  either way (a stock replayed at `/oauth/revoke` would otherwise never be listed). The object sets
  `dead` when the token was unknown or of an ended grant, an unrotated one had expired, or this
  revocation ended it; any token of a live grant that another client presented is `dead: false`,
  **a rotated refresh token included** (round 3, R3-B1).
- **The rule** (round 3, R3-B1): nothing is listed whose later presentation must still reach the
  object. Reuse detection ends a stolen grant only when the other holder of a rotated refresh token
  presents it; round 2 listed such a token when anyone revoked it under another client id, so a thief
  could list the owner's copy and keep the grant (reproduced by the review). Each place that lists is
  checked against the rule in `src/deadlist.ts`'s header: the token endpoint (no row; a grant ended or
  unable to issue, a rotated token having just ended its grant; or a token this request spent with
  nothing issued, which leaves the grant no unrotated refresh token), introspection (access tokens,
  which reuse detection does not watch) and revocation (only what is ended; not a rotated row past
  its own expiry either, which inside the Worker's grace still reaches reuse detection).
- **Where**: in the isolate at once (a map of hashes to expiries, at most `ISOLATE_ENTRIES`, 10,000,
  oldest dropped first), and in `CONFIG`, the viz KV namespace this Worker already binds (titled
  `viz-config` by the deploy, `deploy/workers.json`; not the account's unrelated namespace titled
  `CONFIG`), under a prefix of its own: `oauth-dead:<tenant>:<SHA-256 of the credential, hex>` →
  `{"v":1,"reason":…}` (format `kv.oauth-dead` 1, `test/golden/formats/kv.oauth-dead.v1.json`). KV's
  absolute `expiration` is the credential's encoded expiry plus `EXPIRY_GRACE_MS`, so the list never
  holds what the expiry check refuses anyway. Nothing is written for layout 1, or with less than
  KV's 60 s minimum left.
- **Checked** at `/oauth/token` (refresh tokens; codes die within 12 minutes and each needs a
  person's approval), `/oauth/revoke` and introspection, after the tag, the expiry and the
  credential's own limit, and before its tenant's fuse (round 3, m-1; `firstRefusal`'s `listed`):
  answered as the object answered (`invalid_grant`, 200, `inactive` with the recorded reason), counted
  against its own allowance only, its network not at all. So cycling dead credentials costs at most
  one KV read per allowed request (5 a minute per credential per location), and a listed and a live
  token are counted alike (R3-M1). Consulted whatever the narrow limiter's verdict but a refusal.
- **Reads**: the isolate's map, then one KV read of at most `DEAD_READ_MS` (100 ms). A credential KV
  does not list is remembered so for `NOT_LISTED_MS` (60 s): a live token costs at most one KV read
  per isolate a minute.
- **Writes**: one per dead credential per isolate (an isolate that recorded or read it never asks
  the object again; concurrent replays write once), through `ctx.waitUntil` off the response's path
  when there is a context (the tests have none and await it). Every write is of a credential this
  deployment minted, so writes follow what layer 2 lets be minted, never what a request asks.
- **Eventually consistent**: about 60 s for a write to be seen elsewhere, and up to 60 s of a cached
  absent read (training knowledge; not measured). Until then each isolate of another location may ask
  the object once more and learns it there. The window's consequences and the costs are in D70.
- **Fails open**: without `CONFIG`, or when a read throws or overruns, the credential counts as not
  listed and the failure is logged once per isolate. A read over 100 ms affects its key only (not
  listed for 60 s in that isolate; round 3, m-2: a cold key is slow, and anyone can make one); a read
  that throws is KV failing, and KV reads are then skipped for 10 s in that isolate (its own map
  still applies). A failed write is logged once and not retried. `/healthz` says
  `OAUTH_DEAD_LIST: bound|absent|skipped`.
- **What it shows**: `refreshesLastDay` in the grant view (`GET /oauth/grants`, contracts/oauth.ts
  `OAuthGrantView`, an additive field), counted from the refresh-token rows reuse detection keeps a
  day: about 24 for a client refreshing hourly, up to 8,640 for one rotating at the limit, which is
  how a stock is collected. The revocation's audit entry keeps the last count (its `before`). Keys
  under `oauth-dead:<tenant>:` count a tenant's replayed dead credentials.

**1. Approximate, before any object: Cloudflare's Rate Limiting binding** (`src/ratelimit.ts`).
Per Cloudflare location, eventually consistent, a 60 s window each. The limits are the bindings'
configuration, which the deploy does not create yet ("Needed changes elsewhere"):

| Binding | Counted per | Where, and when | Proposed limit / 60 s | In the tests |
|---|---|---|---|---|
| `OAUTH_RL_SOURCE` | client network: IPv4 address, IPv6 /64 (an IPv4-mapped address as IPv4), from `CF-Connecting-IP`; without one, one shared key; Cloudflare's Workers address (`2a06:98c0:3600::103`) not at all | `/oauth/register` (POST) and `/oauth/authorize` (GET, HEAD), first thing, before the body is read; `/oauth/token` and `/oauth/revoke` only for a request without a genuine credential (malformed, or no tag). Each of the three uses has a count of its own | 120 | 5 |
| `OAUTH_RL_SOURCE_48` | the IPv6 /48 | the same, after the /64 | 1,200 | 8 |
| `OAUTH_RL_CREDENTIAL` | the presented code, refresh token or access token (SHA-256 prefix), tagged, not expired, not listed dead | `/oauth/token` and `/oauth/revoke`, before the object | 5 | 3 |
| `OAUTH_RL_TENANT` | its tenant: a fuse | the same, after the credential | 6,000 | 12 |
| `OAUTH_RL_BEARER` | the access token (SHA-256 prefix), tagged, not expired, not listed dead | `OAuthIntrospection`, before the object | 1,200 | 3 |
| `OAUTH_RL_BEARER_TENANT` | its tenant: a fuse | the same, after the token | 30,000 | 12 |

- **After the tag and the expiry**: only a credential this deployment made, and that has not
  expired, is counted against a credential or a tenant. A made-up or expired credential naming a
  tenant spends nothing of it.
- **The credential first**, and a refused call does not count. So one credential spends its own
  allowance and at most that much of its tenant's fuse. A fuse takes (fuse ÷ per-credential) distinct
  credentials that stay countable to spend: 1,200 at the token endpoint and 25 at introspection, in
  production; a dead one counts until the list reaches where it is sent, then never.
- **A wider key only while every narrower one was checked** (round 2, R2-M1). When the credential's
  (or bearer's, or /64's) binding is absent, failed or is skipped, the request is not counted
  against the wider key either: the chain fails open together. So while a narrow limiter is down in
  an isolate (10 s per failure), its fuse counts nothing there; dead credentials reach the object
  once each and are listed, live ones as often as they are sent, and layer 2 still bounds writes.
  The version before asked the fuse alone, and one dead credential spent it again (reproduced by
  the review, N2 and N2b).
- **No per-client key.** The first version keyed the token endpoint on the presented `client_id`,
  which the request chooses (R1). A verified one would be no better, since client ids are public and
  any dead credential sent with one spends it (R1b).
- **A genuine credential is never counted by its network** (M-1), expired or listed dead included
  (round 2, m-2). Registration and the authorization page count every request's network, but not one
  that is refused before (next). The token
  endpoint and revocation count only the requests they refuse by themselves without a genuine
  credential, after reading them: a missing or malformed parameter, a code at revocation, or a
  credential without the tag. Such a request costs one HMAC (0.28–0.33 ms here).
- **One use cannot spend another's.** Registrations, authorization requests (the text and the facts that the approval page asks for, D107) and refused
  token requests each have a count of their own, and nothing that a request says of its sender gives it another: a program can write any header.
  What a page of another site asks of `/oauth/authorize` other than in a window of its own (a request, a picture, a frame) is answered 403
  before anything is counted or read. People behind one address share its counts.
- **Cloudflare's Workers address is not counted at all.** Every cross-zone subrequest from a Worker
  arrives as `2a06:98c0:3600::103` (Cloudflare's headers page, read 2026-11-19), so counting it would
  let anyone with a Workers account refuse every Worker-hosted client. What it can reach without a
  genuine credential costs Worker CPU only.
- **IPv6 by /64, then /48** (m-6): one host with a routed /48 holds 65,536 /64s.
- **Not counted**: the RFC 8414 metadata (static, `max-age=300`), CORS preflights (the first version
  counted one of the authorization page, m-3), and a method an endpoint does not serve.
- **The proposed limits** (modelled, not measured on real traffic):
  - A person connecting makes 3 to 5 requests, and a client presents a code or refresh token once.
    5 per credential leaves room for retries after a 429 or 503.
  - An agent's parallel tool calls fit in 20 a second per access token (m-5).
  - The token fuse, 100 a second, is 20 times the most live refreshes layer 2 lets a whole tenant
    make (300 a minute) and 8–21% of one object answering replays (0.75–2.1 ms each, measured here).
  - The bearer fuse, 500 a second, is 10 times 50 grants at one `/mcp` call a second (m-5) and
    45–75% of the introspections one object served here (0.9–1.5 ms each).
  - **Per location** (round 2, m-4): two locations at the bearer fuse are 90–150% of one object's
    introspection rate, which saturates it; five at the token fuse are 38–105% of its replay rate,
    fourteen exceed it. A client holding 25 live access tokens per location can do the first while
    approved (and for a minute or two after); since the list, the token fuse is reachable only by a
    stock of dead credentials in the minutes after its first replay, because a tenant's live
    credentials make at most about 850 token requests a minute per location (14% of the fuse).
- **Assumed**: viz-control and viz-mcp have no Smart Placement (m-8). Placement would gather their
  invocations in few locations and make the per-location fuses nearly global.
  `test/ratelimit.test.ts` checks both `wrangler.jsonc` files.

**2. Exact, in the tenant's object, where rows are written.** At most
`OAUTH_LIMITS.refreshesPerGrantPerMinute` (6) refresh tokens per grant in any 60 s, the code
exchange's included.
- It is counted from the `oauth_tokens` rows the object already keeps: one read, no new state.
- It is checked after reuse detection (a rotated token presented again still ends the grant) and
  before the presented token is spent.
- From any number of locations, a client stuck in a refresh loop writes at most 6 times a minute per
  grant.
- With D44's exact bounds (20 approvals an hour, 50 clients, 50 live grants, all per tenant) this
  bounds what OAuth can make an object store.
- The worst case per tenant (modelled; review m-7) is 50 grants × 6 refreshes a minute × about 11
  billed rows: 3,300 row writes a minute. That is about 4.75 million a day ($4.75 a day at list
  price, training knowledge), and about 432,000 rotated refresh-token rows kept a day. Only the
  tenant's own approved clients can drive it.

**A refusal** is 429 with `Retry-After`, `Cache-Control: no-store`, the endpoints' CORS headers, and
`{ "error": "too_many_requests", "error_description": … }` naming which budget is spent (never a
key).
- `Retry-After` is 60 for a binding, which does not say where in its window it is. For the per-grant
  limit it is the moment its oldest refresh leaves the window.
- The authorization page answers in the form it was asked for (text, or the approval page's problem document) with the same code
  and header. The HTML form is not counted: the page it opens asks for the facts, which are.
- No credential is spent and nothing in the object changes: a refused code, refresh token or
  revocation can be sent again. The narrower keys asked before the one that refused have counted the
  request (m-3). A request the token endpoint or revocation refused by itself has had its body read.
- Why `too_many_requests`: RFC 6749 §5.2 has no rate-limit code, and it is what the MCP TypeScript
  SDK's authorization server sends with 429 at these endpoints.
  - That SDK's client (`@modelcontextprotocol/sdk` 1.32.2 `client/auth.js`, read in
    `mcp/node_modules`) maps it to `TooManyRequestsError` and keeps its credentials.
  - An unknown code becomes a `ServerError`, after which it abandons the refresh and starts a new
    authorization (a person approves again). `invalid_grant` makes it discard its tokens.
  - The Python SDK (`mcp` 2.3.0, `mcp/client/auth/oauth2.py` `_handle_refresh_response`, read in the
    wheel the review unpacked) discards its tokens on any refresh answer that is not 200. For its clients every refusal of a live refresh means a person approves
    again, whatever the code. That is why only the client itself, or someone holding many of the
    tenant's unexpired credentials, can make this Worker refuse a live refresh (above).
- Introspection answers `{ v: 1, status: 'rate_limited', retryAfterMs: 60000 }`, which the agent
  surface maps to 429 with `Retry-After`.

**Every binding check fails open**, deliberately, for every endpoint. A binding that is absent,
throws, rejects, answers without a boolean `success`, or has not answered in time lets the request
through.
- **Time** (m-1): one request's checks have `CHECK_BUDGET_MS` (100 ms), **split evenly** since round 2
  (50 ms for a credential and 50 for its fuse; 100 for an IPv4 source). A binding that has not
  answered within its own share has failed; a slow narrow check can no longer use the fuse's time and
  get the fuse blamed (round 2, m-1, reproduced by the review as N3). The share is a timer, not
  arithmetic on `Date.now()` (n-2). A binding that failed is skipped by that isolate for
  `SKIP_AFTER_FAILURE_MS` (10 s). A limiter brownout therefore makes one request per isolate wait up
  to 50 ms every 10 s, where the first version added 3 s to every refresh and 2 s to every `/mcp`
  request. The list's KV read has its own 100 ms (above).
- **Logs** (m-2): an absent binding (`control: rate limiter <binding> is not bound; …`) and a failing
  one (`… failed; …`, with the reason, never the key) are each logged once per isolate, not per
  request. An absent one is logged whether or not a request comes to ask it (a wider one is not
  asked while a narrower one is absent). The list logs the same way (`control: the OAuth
  dead-credential list …`).
- **`/healthz`** lists under `says` `OAUTH_CLIENT_KEY: set|absent` (never its value), each
  limiter as `bound`, `absent`, or `skipped` (failed in this isolate in the last 10 s), and
  `OAUTH_DEAD_LIST` the same way. An absent limiter does not make it 503. The gateway does not pass
  these lines on in its own public `/healthz`.

| Endpoint | Limiter fault | Why |
|---|---|---|
| `/oauth/register`, `/oauth/authorize` | open | they store nothing and reach no object: failing closed would refuse onboarding and protect nothing |
| `/oauth/token` | open | the tag and the expiry still keep made-up and expired credentials from every object, and layer 2 still bounds writes exactly; failing closed would end every agent's access within the hour its token lasts |
| `/oauth/revoke` | open | a revocation ends access; a limiter fault must not keep a grant alive the client wants ended |
| introspection (OAuth bearers at `/mcp`) | open | read only; failing closed would refuse every OAuth request at `/mcp` |
| the expiry check | cannot fail | a comparison in the Worker, under the tag |
| the list of dead credentials | open | a KV fault must not refuse live credentials; the limits, the expiry and layer 2 still apply, and each isolate's own memory of dead credentials still holds |
| the per-grant refresh limit | cannot fail open | it is a statement in the refresh's own transaction |

That the bindings exist is the deploy's to make sure of ("Needed changes elsewhere", the gate), not
something the Worker finds out request by request. Until the deploy creates them, every check is
skipped as absent, logged once per isolate, and `/healthz` says `absent`. Every other test file runs
without them, as such a deployment does.

**The contract** (`contracts/oauth.ts`):
- With the first version, additive within version 1 by COMPATIBILITY.md §4: the status
  `rate_limited` (`RateLimited`) in `TokenResult` and `OAuthIntrospectionResult`, and
  `OAUTH_LIMITS.refreshesPerGrantPerMinute`. The agent surface maps the status to a 429 with
  `Retry-After` (`mcp/src/auth.ts`).
- With the review's fixes: layout 2 of a credential's body (`CREDENTIAL_LAYOUT`, `BASE62`,
  `credentialExpiresAt`). Its shape is unchanged and every version 1 reader reads it, so
  `FORMATS['credential.oauth']` stays 1, and the deploy's format check (D69) has nothing to refuse
  on a rollback.
- With round 2 (contracts first; additive within version 1 by COMPATIBILITY.md §4, new response
  fields): `RevokeResult`'s optional `dead` (absent from older objects: read as unknown, never as
  dead), `OAuthGrantView.refreshesLastDay`, and `DEAD_INACTIVE_REASONS` with the promises the list
  relies on (which answers mean dead for good). `test/golden/formats/rpc.oauth.v1.json` now shows
  `dead: true` on the revocation sample; the previous release's Worker ignores the field, and this
  one lists a revoked token only on `dead: true` (an older object's answer, without it, lists
  nothing; read in `src/oauth-http.ts`, not tested against an older object). New format `kv.oauth-dead` 1, written and read by viz-control only (the
  deploy's format records take it from `FORMATS`; an older release does not read the prefix).

### Audit log

`GET /audit` (filters: `action`, `targetType`, `targetId`, `subject`, `kind`, `since`,
`until`) and `GET /audit/{id}`. `targetId` with the id of a dashboard also finds the entries of the
proposals for it (by `dashboard` in what the entry says; the entries of a proposal declined or expired before D139 do not have it). Each entry: who (subject, kind, name), when, action, target,
before and after. It is written only inside the transaction of the mutation it describes;
the mutation wrapper throws unless the handler wrote exactly one row. No route writes to
it, no code updates or deletes it, and two SQLite triggers abort any `UPDATE` or `DELETE`
on the table. System actions (provisioning, proposal expiry, purge) are entries by
`kind: 'system'`. Usage reports are not configuration changes and are not audited.

### HTTP

- JSON under `/api/v1/control/…`; `GET /api/v1/control/openapi.json` needs no credential.
- `HEAD` is answered wherever `GET` is, without the body. `OPTIONS` names the methods of the path in `Allow`.
- A query parameter that the route does not take (`query` in `src/routes.ts`) is a 400 `unknown-parameter`; a value outside a parameter's list, or a name sent twice, a 400
  `bad-parameter`. Only `var.<name>` has several values so (`mayRepeat`), and `dryRun` may be repeated with the same value. Times are RFC 3339 with a zone (`timeOf`, `contracts/time.ts`): 422 in a body, 400 `bad-time` in a query (D139).
- **`GET /healthz`** (and `HEAD`), outside the API and without a credential, as viz-ingest
  and viz-query serve it: what the gateway's `/healthz` calls through its service binding
  (the gateway never forwards `/healthz`, so it is not public). It answers with the Worker's release
  and the bindings it found and lacks (`contracts/health.ts`, `src/bindings.ts`): 200 when the Worker runs
  with its `TENANT` and `CONFIG` bindings, 503 when one is missing, 405 for other methods; without
  `MAINT_QUEUE` it is 200 and names it as absent. It
  calls no Tenant object and no KV: without a credential there is no tenant to ask, and a
  probe object would be storage of its own to migrate on every release.
- Errors are problem details (`application/problem+json`) with `code` and `fix`. What a refusal adds never replaces one of the six fields that every error has.
- `"kv": "pending"` comes with a `note` that says what it means for the next requests.
- Lists return `items` and `next`, an opaque cursor.
- `ETag` on dashboard reads and writes; `If-Match: "<revision>"` instead of `baseRevision`.
- CORS: `CORS_ALLOW_ORIGINS`, a comma-separated allow-list; other origins get no CORS headers.
- Bodies up to 1 MiB and at most 100 arrays and objects inside one another, `application/json`. Unknown body fields are refused, not ignored.
- A patch leaves a dashboard of at most 100 levels, and what its copies add, over all changes of a proposal, is at most 1 MiB (D114 (b); 422 `invalid-dashboard`).

### Durable Object rules

- **All state is SQLite.** In memory there is the configuration, the bound tenant (read
  back in the constructor) and which KV writes are under way. No caches.
- **An object nobody provisioned writes nothing.** A brand-new object (no tables) is not
  migrated on construction; `provision` opens its storage. Until then every entry point answers
  "not provisioned" without touching SQLite. Added with OAuth: an OAuth credential names its
  tenant in clear, so a forged one could otherwise create storage under any name it chose
  (tested: three such names through introspection, the token endpoint and revocation leave no
  table, and no alarm). Since the review of D44 a made-up credential does not reach the object
  at all (the tag, above).
- **A request that changes nothing writes nothing**, alarm included: the OAuth token endpoint and
  revocation re-arm the alarm only after a write (tested with a counter of `setAlarm` and
  `deleteAlarm` calls and of rows written, for unknown codes, refresh and access tokens that carry
  the tag, at the object itself). Mutations already did (`NoChange`, dry runs).
- **Every statement names the tenant** (a test reads the source and checks; the one
  exception reads which tenant the object is bound to).
- **Mutation, audit row and outbox rows commit in one transaction.** KV is written only
  afterwards, from the outbox, the records of one name in order ("From storage to KV" above). A row
  that breaks one of KV's limits is set aside with its `kv.refused` audit row in one transaction
  (D88). (The Worker, outside any object,
  writes one other kind of record: the list of dead OAuth credentials, `oauth-dead:`, which holds no
  tenant state, only what an object answered; `src/deadlist.ts`, checked by `test/rules.test.ts`.)
- **One alarm**, at the earliest of: an open proposal's expiry, a deleted dashboard's purge
  time, the next try of a record KV has not taken, 30 s after a maintenance request could not be sent,
  the next call for streams still to be registered (D111), and the OAuth deadlines above. It is deleted
  when none applies. The handler is idempotent.
- **What a change reads does not grow with what waits.** Every deadline is the first entry of an
  index, and no query on the way of a change counts or scans the queue or the audit log
  (`test/outbox.test.ts` counts the rows read for one key change with 5 and with 500 records waiting).
- **Tenant identity only from the credential, also over the binding.** `invoke` accepts an
  identity only with an API key id, and replaces what the caller says about the key (subject,
  kind, name, scopes) with the object's own record of it: a holder of the binding cannot make an
  identity up (review of D44, M-1; tested with `key:nobody`, `system:anything`, `user:dana` and a
  real key id given admin scopes it does not have).
- `blockConcurrencyWhile` is used once: in the constructor, around opening (migrating) local
  SQLite, with no await inside. Handlers do not await between reading and writing.

### Versioned storage and formats (`contracts/COMPATIBILITY.md`)

- **Storage.** The constructor opens SQLite with `openSchema(ctx.storage, TENANT_SCHEMA)`
  (`contracts/schema.ts`). Version 1 is the schema exactly as the code before versioning
  created it, so such storage is adopted without a row changing.
  **Version 2** adds one nullable column, `proposals.spec`, for proposals that create a
  dashboard (`readableFrom: 1`, additive: the previous release stays a valid rollback
  target). **Version 3** adds the four OAuth tables (`readableFrom: 1`, "OAuth for agents"
  above). **Version 4** adds two columns to `outbox` (`tries`, `retry_at`) and three indexes
  (`readableFrom: 1`): the previous release writes the same rows in order of `seq`, and this one takes
  the rows that release queued, several of one name included. **Version 5** adds the size of a dashboard's
  revisions (`dashboards.bytes`, kept by two triggers), a proposal's proposer (a generated column) and three indexes
  (`readableFrom: 1`): the triggers hold whichever release writes. After a rollback the previous release works with
  what is there, under its own limits: 64 MiB for dashboards in use, deleted ones and all proposals together. Once they pass
  that, it answers every change to a dashboard, and every new proposal, with 409 `tenant-storage-full`; it counts deleted dashboards towards the 2,000, and
  refuses a change to a dashboard whose number is 500 or higher.
  **Version 6** adds a column to `oauth_grants` (`words_version`, D107; `readableFrom: 1`): the previous release never reads it, and the grants it
  makes get the default, which is the wording it shows.
  `schemaRelease` is `{ latest: 6, compat: 1 }`. Nothing has to be done for the upgrade; how long it
  takes is under "Verification". A creation is a row with
  `base_number` 0 and `spec` set; both conditions, because a release that does not know the
  column may rewrite the row. What release 1 does with such a row, read from its handlers
  (not run; see "Known risks"): lists it as a proposal with no changes; shows it with no
  review; declines and expires it. While no dashboard has the id, apply and edit answer 404
  (no such dashboard). Once one has, get and apply answer 404 (they look for revision 0),
  and an edit by the proposer turns the row into an ordinary proposal with `base_number` ≥ 1,
  which this release reads as one (tested by writing such a row). It never creates a
  dashboard from it. Migration 2
  needs the first versioned release to be the rollback floor (COMPATIBILITY.md §6); no
  control from before versioning was ever deployed (the trial in `deploy/README.md` was
  deleted, production has not been deployed), so that holds. A newer release's storage
  is served when its `compat` allows this code; otherwise the object **refuses**: every route
  answers 503 `schema-too-new` with `Retry-After: 30` (also through `identify`, so a valid key
  is never turned into a 401), `resolveKey` and `recordUsage` return the `schema_too_new`
  status, `provision` throws `SchemaTooNewError`, and the alarm only re-arms itself. Nothing
  else is read or written. The OpenAPI document lists 503 on every operation.
- **Formats** (`FORMATS` in `src/schema.ts`, each pinned by `test/golden/formats/`): the KV
  records `key:`, `retention:`/`limits:`, `pool:`; the API key's shape; list
  cursors; dashboard revision ids. None of them carries a version field yet: their readers
  (edge, shard routing, janitor, query) would ignore one, so a `v` is useful only once they
  check it (`design/UPGRADES.md` §7). Until then these records may only gain optional fields.
- Revisions are stored whole with their content hash; the caps above bound them.
- Ids of keys, proposals and audit entries are 22 random base62 characters (about 131
  bits) with a type prefix. Dashboard ids are the spec's `metadata.id`; they are names
  inside one tenant's object and resolve nowhere else.

## Not implemented

- **A version field in the KV records.** `FORMATS` numbers them and golden files pin them,
  but no reader checks a version yet, so adding `v` now would protect nothing.

- **People.** No session or SSO identity; `kind: 'user'` is never produced. No roles or
  label-matcher policies (DESIGN §9).
- **Provisioning over HTTP**, tenant deletion and off-boarding.
- **The pool drain-and-handover protocol** (DESIGN §4.1); pool changes that need it are refused.
- **Anything that needs data.** `state` (hook only); screen 7's checks "the new query runs
  and returns 3 series" and "linked from 1 runbook"; the panel preview with today's data.
  The checks returned are validation, lint and the diff.
- **A caller of `recordUsage`.** The shard does not know which key a batch came from.
- **A reader** of every `limits` and `retention` field except
  `active_series`, `metric_samples_days`, `trace_days` and `log_days` (the janitor reads the last
  three). The limits among them are shown under `notApplied`. No rollup tier is built (S20 checked on a stage; DESIGN §5.1), so its days are refused.
- **A partial update of a settings section.** PUT replaces the section's value; a client sends
  every field it wants kept (a retention field left out is a shortening, confirmed or refused).
- **Replacing a stored pool map that edge refuses** (one published by an earlier control: an id
  with `_`, or tenants `traces` and `logs` before D66). It is a pool change, refused with 409 until
  the drain-and-handover protocol exists.
- **Proposals to delete a dashboard**; accepting the rest of a proposal after a partial
  apply; extending a proposal's expiry; an owner on a proposal that creates a dashboard
  (set it after applying, `PUT …/owner`).
- **Idempotency keys.** A retry after a lost response is refused (name taken, dashboard
  exists, stale revision) rather than recognised as the same request. The exceptions are
  proposals that create a dashboard (the same caller and spec get the open proposal back)
  and applying any proposal twice (409 `proposal-closed` has `proposalStatus: "applied"` and `appliedNumber`).
- **Editing a key's name or scopes**; create a new key instead.
- **Email notifications** are stored only (the webhook is used by the ruler's notifier, above).
  **Rule definitions**, which DESIGN §3.1 lists under `Tenant`, are not here.
- **A test notification** when the webhook is saved, and a check that the URL answers.
- **Grafana import** over HTTP (the dashboard package has the importer).
- Rate limiting of the control API itself (`/api/v1/control/…`, API keys); OAuth's endpoints and
  bearers are limited (D70). Metrics about this API, pruning of the audit log.
- **The rate-limit bindings in a deployment** (D70): the Worker reads them, the deploy does not create
  them yet and does not refuse a release without them ("Needed changes elsewhere"), so every
  deployment today would run OAuth without layer 1 (logged once per isolate, `absent` in `/healthz`).
  A WAF rate-limiting rule on `viz.bitcru.sh` (the only layer that saves the request charge of a
  refused request) is recommended, not built. A per-network limit for OAuth bearers at `/mcp` is the
  agent surface's (the network is known there, not in the entrypoint).
- **A per-tenant "not before"** (D70 alternative (p), the second review's option (b)): a person's
  switch that would end every credential of one tenant issued before a moment. Not built: the list
  of dead credentials ends each stock after its first window without a person. To build if a stock
  is ever seen used in a way the list does not stop.
- **The list of dead credentials does not cover codes or layout 1 credentials** (codes die in the
  Worker within 12 minutes and each needs an approval; layout 1 has no expiry to bound a record, and
  none was issued in production), and nothing measures its KV latency or propagation on Cloudflare.
- **A metric of grants collecting refresh tokens**: the grant view's `refreshesLastDay` and the
  revocation's audit entry show it; no alert or metric is emitted (a log line would be sampled at
  1% by the deploy's observability setting).
- **Production deployment.** viz-control is mounted behind the gateway (`deploy/`), not in `app/`.
  (Corrected 2026-12-10, review A5: this said the OAuth endpoints had not run on Cloudflare, which was
  out of date.) Production has run viz-control since 2026-11-19 (fb77292, with `OAUTH_CLIENT_KEY` set
  and registration advertised) and 375e9ba since 2026-11-28, whose OAuth metadata answered 200 and
  `/oauth/register` 201 from outside (measured on Cloudflare; `deploy/README.md`, "The first release
  over the 2026-11-19 production"). Whether any client was approved there is not recorded in the
  repository. Before that, two staged trials, both destroyed ("Trial on Cloudflare (2026-11-18)" and
  "Trial 2", 2026-11-19).
- **OAuth, not built:** a grants screen (above), OpenID Connect discovery, RFC
  7662 introspection over HTTP (introspection is an RPC only), a grace period for a refresh retried
  after a lost response (it counts as reuse), DPoP, and client authentication of any kind
  (`private_key_jwt` from a metadata document's keys included: every client is public, D99).
  Client ID Metadata Documents (D99) and the any-port loopback rule (D100) are built since
  2026-12-10. A check of where a document's host name resolves cannot be built on Workers (D99,
  "What a Worker cannot enforce", above). A document's `logo_uri`, `client_uri`, `policy_uri` and
  `tos_uri` are not shown, in the text or on the page: they are the application's own claims and add nothing a person can check. (Rate
  limits on the OAuth endpoints: D70, above.)

## Verification

2027-01-01, the OAuth endpoints are held against `/openapi.json` too (D124; the other routes against control's own `openapi.json` since D139): `test/oauth.ts` passes each answer through
`docs/test/document.mjs`. The suite, 631 of 631 in 43 files; `tsc` clean. One mutant of the document (`D124: …`), on a copy: killed.

2026-12-31, what a request asks for is done or refused, and an answer says what applies (D139): `npx vitest run --maxWorkers=2` with a fresh `--fsModuleCachePath` over the whole suite,
556 of 556 in 39 files; `tsc` clean. New: `test/requests.test.ts` (a dry run of every write, what a query may hold, times, errors) and `test/querycheck.test.ts` (viz-query replaced by one that answers, refuses, is slow or is away).
`test/helpers.ts` holds every answer that a test gets, and every request that was accepted, against `openapi.json`. On its first run that found a field, a status (500) and a type that the document did not have. One test is let off: it puts a dashboard
without an intent into storage. viz-query itself behind `QUERY`: on the local stack (`app/README.md`) and on a stage (`spikes/s35-notify-stage/README.md`), where the suites `control`, `docs`, `storage`, `mcp` and `security` ran against this change. Mutants on a copy whose unmutated files passed first: 68 of 68 killed. The one about the id of an edited
proposal survived a first run, and `proposals.test.ts` has a test for it since. Again, since their code changed: the 42 of `D114 kept`, one of `D114 queue`, five of `signals review B-1` and one of `D89 R5`, all killed; `--check` 395 of 395.
Six of the 68, and three of the tests, came with the independent review (`design/reviews/d139-control-api.md`), which found three properties that no test held. Once a thousand revisions went, `makeRoom` looks at no further dashboard: leaving that
stop out of the loop changes no answer, only what is read, and no test holds it.

| Mutant (`scripts/mutants.mjs`, on a copy) | Killed by |
|---|---|
| D139 dry run: the query is not read | requests (19) |
| D139 dry run: one asked for in a way that is refused is carried out | requests (19) |
| D139 dry run: a body that is not an object counts as none | requests (19) |
| D139 dry run: another value than true or false is ignored | requests (19) |
| D139 dry run: another spelling of the name is ignored | requests (19) |
| D139 dry run: true in one place and false in the other makes the change | requests (19) |
| D139 query: a parameter the route does not take is ignored | requests (1) |
| D139 query: a value outside the list of a parameter is ignored | requests (1) |
| D139 times: any that JavaScript can read | requests (2) |
| D139 times: a day its month does not have is one of the next month | requests (2) |
| D139 times: the audit log reads since and until in its own way | requests (1) |
| D139 settings: what viz sets beside the value is an unknown field | settings (4) |
| D139 settings: a change to what viz sets beside the value is not noticed | settings (1) |
| D139 settings: a document of another section is not noticed before its version | settings (1) |
| D139 settings: a section nobody has set cannot be saved as it reads | settings (1) |
| D139 settings: null is taken where there is a value | settings (1) |
| D139 settings: what viz does not say now may be sent as anything | settings (1) |
| D139 settings: a pool map cannot be sent with its epoch | settings (1) |
| D139 settings: another epoch than the current one is not noticed | settings (1) |
| D139 settings: another webhookSecretSetAt is dropped without a word | settings (1) |
| D139 settings: webhookSecretSetAt is taken from what is sent | settings (1) |
| D139 settings: a section with a value of its own says nothing of the defaults | settings, siglimits (5) |
| D139 settings: a limit that nothing applies is shown as one that applies | settings (2) |
| D139 settings: nobody is told that a stored field does nothing | settings (2) |
| D139 settings: retention of rollups is taken | settings (1) |
| D139 settings: retention of rollups is refused where it is stored, too | settings (1) |
| D139 settings: a stored limit is refused when it is sent back under a lower ceiling | settings (1) |
| D139 settings: a limit above the ceiling is taken from whoever has another one stored | settings (2) |
| D139 settings: the janitor's record has no days for metrics when they are left out | settings (3) |
| D139 usage: the list says where last use comes from while nothing reports it | keys (1) |
| D139 openapi: a write answers a field that the document does not have | keys (6) |
| D139 openapi: a limit has another range than the document says | openapi (1) |
| D139 kept: one change takes away as many revisions as are too many | kept (1) |
| D139 outbox: a transaction that is rolled back forgets what others queued | outbox (1) |
| D139 queries: a query that cannot be read is not said | querycheck (2) |
| D139 queries: a service that is away reads as if all were fine | querycheck (2) |
| D139 queries: a dry run does not ask | querycheck (1) |
| D139 queries: a change asks about the whole dashboard | querycheck (1) |
| D139 queries: a service that hangs is waited for | querycheck (1) |
| D139 queries: they are planned for now (each reads the files that describe its series) | querycheck (3) |
| D139 audit: the entries of a dashboard leave out the proposals for it | proposals (1) |
| D139 audit: a declined proposal does not say which dashboard it was for | proposals (1) |
| D139 answers: a dry run says so last | requests (19) |
| D139 answers: a dry run has the ETag of a revision that was not made | dashboards, requests (6) |
| D139 answers: a dry run of a new key names a key | requests (1) |
| D139 answers: a dry run of a rotation names the prefix of a secret | requests (1) |
| D139 answers: a dry run says it shows a secret once | requests (2) |
| D139 answers: a dry run of a proposal names one | proposals, requests (3) |
| D139 answers: an edit tried by a dry run loses the id of its proposal | proposals (1) |
| D139 answers: what an error adds takes the place of its status | requests (1) |
| D139 answers: the word of a closed proposal is nowhere in its error | creation, proposals (4) |
| D139 answers: a base that is not known is one the dashboard has changed since | dashboards (1) |
| D139 answers: who proposes a taken id is told to decline a proposal | creation (1) |
| D139 answers: a creation is refused without the way to propose it | dashboards (1) |
| D139 answers: a deletion is refused with a way to propose it, which there is not | dashboards (1) |
| D139 answers: a key that may propose is told only which scope is missing | dashboards (1) |
| D139 http: HEAD is a method that no path has | http (1) |
| D139 http: OPTIONS does not say which methods there are | http (1) |
| D139 search: only the letters of ASCII are the same in both cases | dashboards (1) |
| D139 search: an accent that is a character of its own is another text | dashboards (1) |
| D139 search: a part of a tag is the tag | dashboards (1) |
| D139 answers: "pending" without what that means | durability (1) |
| D139 kept: a change is refused when the most that may go at once went in the last dashboard with history | kept (1) |
| D139 query: of a parameter that is sent twice the first counts | requests (1) |
| D139 query: a variable cannot have several values | requests (1) |
| D139 queries: the answer to a proposal does not count what was not checked | querycheck (1) |
| D139 queries: one that its variables do not fill in is asked about | querycheck (1) |
| D139 answers: an unchanged answer has no ETag | dashboards (1) |

2026-12-31, the default destination's address is held to `contracts/webhook.ts` when it is saved (D112): whole suite as below, 484 of 484 in 36 files (with `main` at 05659f62), `tsc` clean. New: the test in
`service.test.ts` "holds the address to the rule …". Mutant `the default webhook may be any https URL`, on a copy whose unmutated `service.test.ts` passed first: killed.

2026-12-31, review of what is kept, of the queue and of the end of a secret (somebody who did not write them; two majors, none in the queue or in the end of a secret). What became of it:

| Finding | |
|---|---|
| What stays was reckoned back from each removal, so a state of three days ago could go and be missing when it was a week old | Changed: the ends of the last seven days and of the last five weeks stay, which are fixed in time (`moments` in `src/kept.ts`). A test edits a dashboard 219 times over more than 60 days with 13 revisions kept, and finds each of these states after every edit |
| At 64 MiB, a change read the open proposals once for each dashboard | Changed: they are read once. 2,000 dashboards of four revisions that all have to stay, 1,000 open proposals, one change: 21,012 rows and 2,010 statements, before 2,020,012 and 4,009 (measured here). A test counts the rows with 300 of each |
| No test for dashboards in use beside deleted ones (`trimDeleted`), nor for the most that one change removes | Tests added; both mutants are in the script and killed |
| `restorableUntil` and the 30 days of a closed proposal can become shorter; the history of all dashboards has one limit for all keys; what the release before refuses after a rollback | Said in the documentation, above, and in D114 (e), with why it is accepted |
| Five writes to KV that never end hold up all names | Said under "Known risks" |
| Older rows of a name when its newest is set aside: held by a test that reads the source (`rules.test.ts`), by none of the behaviour | Not changed |
| Second look: no test in which one dashboard's proposals hold its revisions while another dashboard is changed, or two proposals of one dashboard are based on different revisions | Test added; both mutants are in the script and killed |
| Second look: the purge read all of the tenant's proposals for each dashboard it removed (older than this change) | Changed: an index has the dashboard of a proposal (`proposals_of`, in version 5). 2,000 deleted dashboards due at once beside 2,000 proposals for another one: 14,020 rows and 83 to 95 ms, before 4,014,020 and 527 ms (measured here). A test counts the rows with 300 of each |

On the reviewed source three of the six new tests fail (what it was at the end of a day, the same over months, the rows read); the two for the missing cases pass there, as they should, and the sixth is about `moments` itself, which
was not there. Of the two tests of the second look the one about the purge fails on the source before it; the other holds what the code did already. Mutants on a copy: all 42 of `D114 kept` killed (table below); `--check` 307 of 307.

2026-12-31, the end of a secret in its record, a queue for each KV name, and what is kept (D114 (a), (d), (e)):
`npx vitest run --maxWorkers=2` with a fresh `--fsModuleCachePath` over the whole suite, 483 of 483 in 36 files; `tsc` clean. With it `edge/` 179 of 179, `mcp/` 267 of 267, `dashboard/` 322 of 322, `deploy/` 425 of 425 and 359 of 359.
New: `test/outbox.test.ts` (KV replaced by one that refuses, is slow or loses writes), `test/kept.test.ts`, three cases in `keys.test.ts`, and storage at versions 1 to 4, with data, opened by this code in `compat.test.ts`.
Against the source before each change, the three cases of `keys.test.ts` fail, and all of the first 15 of `kept.test.ts` (the review below added six).
`outbox.test.ts` cannot be run against the source before it, because it calls a module that did not exist.
One key change reads about 125 rows in a tenant with 21 keys, whether 5 or 500 records wait (`outbox.test.ts`); 88 of them are the tenant's secrets, read four times, so the number grows with the keys (200 at most).

*How long the upgrade takes, measured here* (workerd on the shared machine, two runs, the first request to an object whose storage is at version 3, evicted before; the time includes the call itself).
On Cloudflare it is not measured; a constructor has 30 s of CPU there.

| Storage | Size | First request | Next |
|---|---|---|---|
| Empty | 0 MB | 6 to 7 ms | 2 to 5 ms |
| 100,000 audit entries | 139 MB | 4 to 44 ms | 1 to 2 ms |
| The same, 2,000 dashboards with 8,000 revisions (64 MB), 1,000 proposals | 206 MB | 104 to 199 ms | 2 to 3 ms |
| The same audit log, 400 dashboards with 200,000 revisions (66 MB), 1,000 proposals | 239 MB | 345 to 460 ms | 3 to 5 ms |
| The same audit log, 2,000 dashboards, 200,000 proposals | 248 MB | 304 to 537 ms | 2 to 3 ms |

Versions 4 and 5 do not touch the audit log. The first alarm after the upgrade, which removes the closed proposals that are past their limits, took 0.9 to 1.1 s for 149,000 of them.

| Mutant (`scripts/mutants.mjs`, on a copy) | Killed by |
|---|---|
| D114 end: the record does not say when its secret ends | keys (2) |
| D114 end: a record with less than a minute to go is removed at once | keys (2) |
| D114 end: a record with less than a minute to go is written with an expiration KV refuses | keys (2) |
| D114 end: a record that does not say its end outlives it | keys (1) |
| D114 end: the later of the overlap and the expiry | keys (1) |
| D114 queue: an older record of the name goes on waiting | outbox (3) |
| D114 queue: a record queued during a write goes with the one that was written | outbox (1) |
| D114 queue: two writes of one name at once | outbox (1) |
| D114 queue: the record is read before the wait for a lane | outbox (1) |
| D114 queue: a row goes before KV has it | outbox (12) |
| D114 queue: one write at a time for all names | outbox (2) |
| D114 queue: as many writes at once as there are names | outbox (5) |
| D114 queue: a lane goes to the oldest key | outbox (1) |
| D114 queue: a lane goes to the newest key | outbox (1) |
| D114 queue: settings go before keys | outbox (2) |
| D114 queue: a new object writes at once over what may still be on its way | outbox (3) |
| D114 queue: a refused name is tried again at once | outbox (3) |
| D114 queue: the pause does not grow | outbox (3) |
| D114 queue: the pause grows without end | outbox (1) |
| D114 queue: a request leaves a refused record to the alarm at once | outbox (5) |
| D114 queue: a request tries again after its own pause, though the alarm has just been refused | outbox (3) |
| D114 queue: a request waits for KV however long it takes | outbox (4) |
| D114 queue: a request asks over and over whether a slow write is done | outbox (1) |
| D114 queue: the alarm is set for the time a row of an older release has, which is 0 | outbox (2) |
| D114 queue: nothing arms the alarm for what waits | outbox (8) |
| D114 queue: the alarm tries every name, due or not | outbox (1) |
| D114 queue: one alarm takes on any number of names | outbox (1) |
| D114 queue: an alarm waits for its writes however long they take | outbox (1) |
| D114 queue: what a rolled-back change queued is left for the next request | outbox (2) |
| D114 queue: the queue is counted for every change | outbox (1) |
| D114 kept: the oldest revisions go first, however long they were current | kept (3) |
| D114 kept: the revisions that were current for the shortest time go first, those in the place of others too | kept (1) |
| D114 kept: the newest revisions go with the rest | kept (1) |
| D114 kept: what an open proposal is based on may go | kept (2) |
| D114 kept: what a dashboard was at the end of a day or a week may go | kept (6) |
| D114 kept: the moments are counted back from now | kept (2) |
| D114 kept: only the last five days stay | kept (2) |
| D114 kept: only what it was four weeks back stays | kept (2) |
| D114 kept: only what the changed dashboard's proposals are based on stays, for every dashboard | kept (1) |
| D114 kept: of a dashboard with several open proposals one base stays | kept (1) |
| D114 kept: the purge reads all the proposals for each dashboard | kept (1), compat (4) |
| D114 kept: the open proposals are read again for every dashboard | kept (1) |
| D114 kept: one change removes any number of revisions | kept (1) |
| D114 kept: dashboards in use are given up with the deleted ones | kept (1) |
| D114 kept: revisions past their number stay | kept (5) |
| D114 kept: a full tenant refuses a change while there is history to remove | kept (3) |
| D114 kept: history goes from the dashboard with the least first | kept (1) |
| D114 kept: a tenant may hold any number of bytes | kept (4) |
| D114 kept: the bytes of a deleted dashboard count until it is purged | kept (2) |
| D114 kept: a deleted dashboard counts as one until it is purged | kept (1) |
| D114 kept: a dashboard is restored past the number a tenant may have | kept (1) |
| D114 kept: a dashboard is restored past the bytes a tenant may have | kept (1) |
| D114 kept: any number of deleted dashboards is kept | kept (1) |
| D114 kept: the ones deleted first are given up first | kept (1) |
| D114 kept: deleted dashboards are counted, not weighed | kept (1) |
| D114 kept: a deletion promises 30 days, whatever is given up | kept (1) |
| D114 kept: the audit log does not say which revisions went | kept (2) |
| D114 kept: one proposer may have any number of open proposals | kept (1) |
| D114 kept: one proposer may have open proposals of any size | kept (1) |
| D114 kept: a tenant may have any number of open proposals | kept (1) |
| D114 kept: a tenant may have open proposals of any size | kept (1) |
| D114 kept: an edit counts in full, not by what it adds | kept (2) |
| D114 kept: what a reviewer adds counts against the proposer | kept (1) |
| D114 kept: past a limit not even a smaller proposal is taken | kept (1) |
| D114 kept: a closed proposal stays for ever | kept (1) |
| D114 kept: nothing wakes the object for a closed proposal | kept (1) |
| D114 kept: closed proposals have no limit but their time | kept (1) |
| D114 kept: the proposals closed last go first | kept (1) |
| D114 kept: only a decline makes room among the closed | kept (1) |
| D114 kept: the audit log repeats all that a proposal holds | kept (1) |
| D114 kept: the size of a dashboard does not follow what is removed | compat, kept (8) |
| D114 kept: an upgrade starts every size at nothing | compat (2) |

`what an open proposal is based on may go` survived the first run and is killed since a test of its own was added; so is `D114 queue: the record is read before the wait for a lane`. Mutants in the older tables below
whose text is gone were taken out of the script: the revocation generation (its record is not written any more), and the revision and byte caps that refused.
Again on this source: the 15 of D88 are killed, two of them by cases new in `outbox.test.ts`, which had survived without them; of the 7 of D89 R7 survives, as before, and is equivalent.

2026-12-24, who may apply, what a body, a patch and a name may be, and edge's shorter caches (D29, D114): `npx vitest run --maxWorkers=2` with a fresh `--fsModuleCachePath` over the whole suite:
421 of 421 in 33 files; `tsc` clean. `dashboard/` 322 in 9 files, `mcp/` 251 in 13, both `tsc` clean. New: `test/bodies.test.ts` (nesting, on every route that writes; copies and depth of a patch, written or proposed;
the copies of all changes together), `test/names.test.ts` (keys and owners, 20 characters, names in several scripts, a name stored before), and the case of another agent in `proposals.test.ts`.
Measured here (node): 50 changes of a proposal evaluated against a document of 270 KB take about 1.8 s of CPU, most of it validation; that is the largest a stored dashboard and the largest number of changes make.

| Mutant (`scripts/mutants.mjs`, on a copy) | Killed by |
|---|---|
| D114 agents: one agent applies what another wrote | proposals (1) |
| agent self-apply allowed (number 7 of the table below, its text changed) | proposals (1) |
| D114 body: nested as deep as the sender likes | bodies (1) |
| D114 body: each change of a proposal has a count of its own for what it copies | bodies (1) |
| D114 body: copies are not counted (`dashboard/src/patch.ts`) | bodies (2) |
| D114 body: a patch nests as deep as it likes (`dashboard/src/patch.ts`) | bodies (1) |
| D114 names: any character is taken | names (1) |
| D114 names: only control characters are refused | names (1) |
| D114 names: a dashboard's owner may be any text | names (1) |

2026-12-24, the name of an application and what a scope includes: whole suite as below, 425 of 425 in 32 files, `tsc` clean; `mcp/` 251 of 251 in 13 files, `tsc` clean. New:
`test/client-names.test.ts` (the characters by number, scripts that must stay whole, the cut, names an earlier release signed or stored) and a case each in `oauth.test.ts`,
`scopes.test.ts` and `mcp/test/oauth.test.ts`. Against the source before the change all eight tests of the new file and the case in `oauth.test.ts` fail; the
two that hold `OAUTH_SCOPE_INCLUDES` to the services' own rules cannot fail there, because the rules did not change. Mutants, on a copy, `names:` and `includes:` in `scripts/mutants.mjs`: 6 of 6 killed,
five of them at once; `names: one that an earlier release signed` survived the first run and is killed since the test asks `verifyClientId` itself. Not run: the end-to-end suite on a stage.

2026-12-24, what the OAuth endpoints answer in and what a request is counted as: `npx vitest run --maxWorkers=2` with a fresh `--fsModuleCachePath` over the
whole suite: 416 of 416 in 31 files; `tsc` clean. New: `test/oauth-answers.test.ts` (a refusal is a sentence of viz's own and names nothing of the request but one scope that looks like one; each use of
the endpoints has a count of its own, and no header a sender writes gives it another; what another site's page asks of `/oauth/authorize` other than in a window is a 403 before it is counted).
Against the source before the change all seven of its tests fail. Mutants (`node scripts/mutants.mjs "answers and counts"`, on a copy whose unmutated tests passed first): 6 of 7 killed. The seventh, `error_description` keeping every
character, survives because every sentence viz has today keeps to the characters OAuth allows; the filter is for one written later.

2027-01-01, D107 with `main` at #60 merged: 631 of 631 in 43 files; `mcp/` 271 of 271 in 14 files; `tsc` clean in both. Since the second security review the signs that show as an empty cell are one list (`BLANK_SIGNS`,
`contracts/text.ts`) for names of applications and names of keys. Mutants of those lines on a copy, against `names` and `client-names`: the four named "D114 names", one of them new (such a sign is taken in a key's name), and of D107 "a sign that shows as
an empty cell is a letter" (new), "a name of blanks is a name" and "what shows as nothing stays in a name": **7 of 7 killed**. The others were not run again after the merges; all 461 patterns apply (`--check`).

2026-12-31, D107 on the merged tree (what the approval page needs to say who gets access, that a tenant is full, and whether applications may change
dashboards by themselves; the text form as a page): `npx vitest run --maxWorkers=2` with a fresh `--fsModuleCachePath`: 558 of 558 in 40 files; `tsc` clean. **Mutants**: all 66
in `scripts/mutants.mjs` named "D107:", on a copy, against `authorize-forms`, `approve-once`, `earlier-connections`, `client-names`, `oauth`, `oauth-answers`, `oauth-review`, `cimd`,
`words-version` and `ratelimit` (276 tests, first green unmutated): **66 of 66 killed**. Two of them only
since their tests were changed: a name that an earlier release signed is now asked of `verifyClientId` itself (the page's facts clean it once more), and a test of half a character compares
it escaped, because the character itself ended the test runner's report. `mcp/` against the same contracts: 269 of 269 in 14 files, `tsc` clean.

2026-12-24, D107, second round (refusals in viz's own words, a count for each use, what a wider scope includes, limits that say what could make room, names, a
used code that stays when its grant ends, the wording a grant was approved under): `npx vitest run --maxWorkers=2` with a fresh `--fsModuleCachePath`: 488 of 488 in 35
files; `tsc` clean. New: `test/client-names.test.ts` and `test/words-version.test.ts`; the other cases are in the files of the behaviour they
belong to.

2026-12-24, D107, first round (the approval page's side of `/oauth/authorize`, one approval per request, and an application's earlier connections): `npx vitest run
--maxWorkers=2` with a fresh `--fsModuleCachePath`: 463 of 463 in 33 files; `tsc` clean. New: `test/authorize-forms.test.ts`
(which form answers which `Accept`; the HTML's one script, its policy and headers; that it fetches, counts and stores nothing; a
hostile query; the facts of a registered and a published application, a stale copy, an address of another host; every refusal with
its code and with who may be told; that the text and the facts carry the same handle), `test/approve-once.test.ts` (approved twice
before and after the code was used, by dry run, in two tenants, and two requests of one application) and `test/earlier-connections.test.ts`
(listed, and left when nothing is said; ended with the approval, in one audit entry; another application's, another key's, another tenant's and one still being made refused;
one that ended meanwhile passed over; a full tenant). The golden formats did not change. The whole flow, this Worker with the gateway, the page and the official MCP client, is run by `app/e2e/connect-flow.cjs`.
**Mutants** (on copies outside git, one at a time, each with its own module cache, each time against suites that were first green unmutated): the seventeen about
the forms and the one approval against the seven OAuth suites (239 tests), **17 of 17 killed**; all twenty-five of D107 against `authorize-forms`, `approve-once`,
`earlier-connections` and `oauth` (85 tests) once the earlier connections were there, **25 of 25 killed**.
The mutants of earlier decisions whose text this change moved were run again; they are under the table.

| Mutant (`scripts/mutants.mjs`, "D107:") | Killed by (tests failed) |
|---|---|
| the HTML's script opens an address the query names (an open redirect) | `authorize-forms` (1) |
| its policy allows any inline script | `authorize-forms` (1) |
| the query is written into it as it came | `authorize-forms` (2) |
| it may be framed | `authorize-forms` (2) |
| no referrer policy: the page's address is told to where it leads | `authorize-forms` (1) |
| a page or its facts may be kept by a cache | `authorize-forms`, `oauth` (2) |
| another site may read the facts (CORS) | `authorize-forms` (1) |
| a client that names no HTML is given the HTML | `authorize-forms` (4) |
| opening the HTML spends the network's allowance | `authorize-forms` (1) |
| the facts are not counted against the network | `authorize-forms` (1) |
| a refused address is offered as the way back | `authorize-forms`, `loopback`, `oauth` (4) |
| a decline without the application's state | `authorize-forms` (1) |
| an address of another host is not said to be one | `authorize-forms`, `cimd` (2) |
| a request whose code was used is approved again | `approve-once` (2) |
| approving again leaves the first grant live | `approve-once` (1) |
| a grant that gave way keeps its key | `approve-once`, `oauth` (6) |
| the grant that gave way is not in the audit entry | `approve-once` (1) |
| earlier connections: any grant named in `ends` is ended | `earlier-connections` (3) |
| earlier connections: another approver's are listed | `earlier-connections` (1) |
| earlier connections: another application's are listed | `earlier-connections` (1) |
| earlier connections: one still being made is listed | `earlier-connections` (1) |
| earlier connections: one that ended since fails the approval | `earlier-connections` (1) |
| earlier connections: ended only after the bounds are counted | `earlier-connections` (1) |
| earlier connections: said to have ended, and live | `earlier-connections` (2) |
| earlier connections: the ended ones are not in the audit entry | `earlier-connections` (1) |

The eight older mutants whose text this change moved, each run again: **8 of 8 killed**. Of the OAuth ones: a redirect address
matched as a prefix (7 tests: `authorize-forms`, `cimd`, `loopback`, `oauth`), an error redirected by itself (7: `alias`,
`authorize-forms`, `moved`, `oauth`), a registration that never expires (1: `oauth`), the audience not checked (4: `alias`, `moved`,
`oauth`), and the rule about approving only what one started said for loopback addresses only, on the page and in the approval's
answer (1 each: `oauth-review`; with the seven OAuth suites alone these two survive, since the test that holds them is in an eighth).
Of the keys: a disabled key published as enabled (5: `golden`, `keys`, `retention-apply`, `service`) and the last admin key deleted (3: `keys`), both against
the whole suite but for `ratelimit` and `siglimits`, which read files of `mcp/` and `query/` that were not in that copy.

2026-12-24, D111 (a tenant's streams registered before its senders write): `npx vitest run --maxWorkers=2
--fsModuleCachePath <fresh dir>`: **435 passed (31 files)**; `npx tsc --noEmit` clean (CI, commit `8a5744c9`).
New: `test/streams.test.ts` (26), against a stand-in for viz-ingest that answers, throws, hangs or is absent as
each test says. The same calls against the real entrypoint, shards and ledger, from the bootstrap on, are in
`stack/test/gateway/registration.e2e.test.ts`. The tests found one mistake of this change: 21 calls instead of
20 for a viz-ingest that never answers. **Mutants** (`MUTANT_TESTS=test/streams.test.ts node scripts/mutants.mjs
'streams (D111)'`, on a GitHub runner, in a full copy of the checkout without `.git` in which the unmutated file
passed first, a fresh module cache each): **20 of 20 killed**, one of them only after a test was added. "The alarm
asks before it writes to KV" survived, since a key's change publishes itself; what the order protects is a change
that KV refused the first time. Again 2026-12-31 with D114 below it (`7bd3bbd4`, a GitHub runner): **509 passed (37 files)**, 20 of 20
killed; the test of the alarm's order now makes the next try of the refused KV name due as well.

| Mutant | Caught by (tests failed) |
|---|---|
| never asked for a new tenant | "its streams are registered once, in the shared pool, before its first key exists…" and others (13) |
| a tenant is not made when its streams are not registered; or when viz-ingest refuses the call | "is created all the same, and its key works, when…" (12; 8) |
| a call that never ends is waited for without end | "a call that never ends holds the creation back five seconds, and no longer" (1) |
| a new tenant whose streams are not registered owes nothing | "is created all the same, and its key works, when…; the alarm asks again" (12) |
| two creations at once both make a first key | "one that exists is refused without asking; of two made at once, one is made" (1) |
| not asked before a changed map is published, only by the alarm after it | "its streams are registered before it is in KV: the first own map, and a raised spread…" and others (3) |
| not asked again after a map change, before or after | the same, and "is published all the same when…; the alarm asks again, for the map as it is then" (10) |
| the shared pool is asked for, not the map of the change; a dry run asks | "its streams are registered before it is in KV…" (1 each) |
| a map is not published when its streams are not registered; or owes nothing then | "is published all the same when…" (11; 8) |
| a map whose streams are registered is still owed | "a note of the tenant's creation goes once a new map's streams are registered" (2) |
| a key disabled during the wait still makes the change | "a key disabled while the streams are being registered changes nothing" (1) |
| the alarm is not set for what is owed; the alarm does not ask | "is created all the same…; the alarm asks again" (16; 17) |
| the alarm asks before it writes to KV | "the alarm publishes a key change that KV refused before it asks viz-ingest, which may hang" (1) |
| asked again before it is due; asked for ever | "asked less and less often while it fails, never while it is not due, and not for ever" (1 each) |
| the answer for an older map settles a newer one | "a map changed while the alarm asks for the one before: its note is not taken for done" (1) |

All 327 patterns of `scripts/mutants.mjs` apply to the present source (`--check`, 2026-12-31).

2026-12-10, D99–D102 (MCP clients added by URL; branch `…-mcpauth`): `npx vitest run --maxWorkers=2`
with a fresh `--fsModuleCachePath`: 386 of 386 in 30 files, then `cimd.test.ts` 100 of 100 and
`oauth.test.ts` 30 of 30 after the two tests the mutants asked for (below), so 387 in all; `tsc`
clean. New: `test/cimd.test.ts` (100: the URL rules with `fetch` never called, the fetch's bounds
with a stubbed `fetch` and fake timers, the document rules with the published documents of Claude
Code, ChatGPT and VS Code, the cache, the per-host limit, the snapshot, end to end through
authorize, approve and token), `test/loopback.test.ts` (28), `test/alias.test.ts`; D101 cases in
`oauth.test.ts`. The golden file `test/golden/formats/id.oauth-client-document.v1.json` was checked
with an HMAC computed independently in Node. **Mutants** (on a copy outside git, each with its own
module cache; the copy's unmutated OAuth suites first green, 168 of 168; the suites run were
`cimd`, `loopback`, `alias`, `oauth` and `moved`): 24 of 24 killed, two of them only after a test
was added:

| | Mutant | Killed by (tests failed) |
|---|---|---|
| C1 | an IP literal accepted as a client id URL | `cimd.test.ts` (1; survived the first run, since the DNS-label and numeric-TLD rules also refuse every IP literal, and was killed after a test pinning the IP check's own reason was added) |
| C2 | special-use names (`localhost`, `.local`, `.internal`, …) accepted | `cimd.test.ts` (5) |
| C3 | this deployment's own hosts accepted | `cimd.test.ts`, `alias.test.ts` (4) |
| C4 | `redirect: 'follow'` | `cimd.test.ts` (1) |
| C5 | a 3xx not refused as a redirect | `cimd.test.ts` (5) |
| C6 | the streamed size cap off | `cimd.test.ts` (1) |
| C7 | the `Content-Length` cap off | `cimd.test.ts` (1) |
| C8 | the deadline ×1000 | `cimd.test.ts` (2) |
| C9 | any content type accepted | `cimd.test.ts` (5) |
| C10 | the document's `client_id` not compared with the URL | `cimd.test.ts` (6) |
| C11 | `no-store` documents cached | `cimd.test.ts` (3) |
| C12 | the snapshot's MAC not checked | `cimd.test.ts` (2) |
| C13 | a snapshot for another client accepted | `cimd.test.ts` (1) |
| C14 | the snapshot's age not checked | `cimd.test.ts` (1) |
| C15 | `client_id_metadata_document_supported` always true | `oauth.test.ts` (1; survived the first run, killed after the no-key metadata test asserted the field) |
| C16 | loopback: the host not compared | `loopback.test.ts` (4) |
| C17 | loopback: the path and query not compared | `loopback.test.ts` (8) |
| C18 | any host, http or https, matched on any port | `loopback.test.ts` (4) |
| C19 | the loopback rule off (exact match only) | `loopback.test.ts` (6) |
| C20 | eviction ignores live grants | `oauth.test.ts` (2) |
| C21 | eviction takes the most recently used client | `oauth.test.ts` (1) |
| C22 | `servedResource` accepts any resource | `alias.test.ts`, `moved.test.ts` (6) |
| C23 | refresh skips the served-resource check | `moved.test.ts` (1) |
| C24 | authorize takes any resource | `alias.test.ts`, `moved.test.ts`, `oauth.test.ts` (3) |

2026-12-10, the revision after D99–D105's security review (`design/REVIEW.md`, "Security review
of MCP clients added by URL"; findings A1–A8): `npx vitest run --maxWorkers=2` with a fresh `--fsModuleCachePath`: 398 of 398 in 30 files; `tsc` clean. New or rewritten tests: in `cimd.test.ts`,
"the limits: per document URL, and per host for failures only" (4, including the reviewer's
reproduction of A1: five failing paths on one host, then the real document URL there is fetched),
one page for every failed fetch (A2), an older snapshot that does not roll a bound client back (A3),
the consent page's wording (A7), the snapshot variants again after the client is bound (K10), and
single-label hosts (K30); in `oauth.test.ts` the D101 eviction test (A4: kept 7 days after its last
grant ended, document clients and young registrations first, least recently used first); in
`alias.test.ts` the A5 cutoff (a vis grant created 1 ms before `ALIAS_GRANTS_NOT_BEFORE_MS` is
`audience`-inactive and refreshes `invalid_grant`; one at the cutoff is served; an origin grant is not
subject to it). **Mutants**, all rerun (C1–C24 above, C25–C36 for the fixes, and the reviewer's K10
and K30), on a fresh copy outside git with a fresh module cache each, against `cimd`, `loopback`,
`alias`, `oauth` and `moved` (180 tests): **38 of 38 killed**, one only after a test was strengthened: C21 (eviction takes the most recently used client) survived the rerun, because the rewritten D101 test checked which three clients were evicted but not in what order; it now checks the order after each approval, and C20, C21, C32 and C33 were run again on it, all killed. C1–C24 were killed by the same files as in the table above; the counts differ for C11 (4 now), C19 (7), C20 (1, by the rewritten D101 test) and C23 (2, the A5 test adds one).

| | Mutant | Killed by (tests failed) |
|---|---|---|
| C25 | A1: the fetch limit keyed by host again | `cimd.test.ts` (3) |
| C26 | A1: failed fetches spend no host budget | `cimd.test.ts` (1) |
| C27 | A1: no stale copy served when refused | `cimd.test.ts` (2) |
| C28 | A1: a stale copy kept for ever | `cimd.test.ts` (1) |
| C29 | A1: a document that turned invalid not dropped | `cimd.test.ts` (1) |
| C30 | A2: the page shows what the fetch found | `cimd.test.ts` (2) |
| C31 | A3: an older snapshot updates the bound client | `cimd.test.ts` (1) |
| C32 | A4: no 7-day wait before eviction | `oauth.test.ts` (1) |
| C33 | A4: document clients not evictable at once | `oauth.test.ts` (1) |
| C34 | A5: no cutoff for vis grants | `alias.test.ts` (1) |
| C35 | A5: introspection skips the cutoff | `alias.test.ts` (1) |
| C36 | A7: no note when the code goes to another host | `cimd.test.ts` (1) |
| K10 | (reviewer's) a bound client's snapshot not required | `cimd.test.ts` (1) |
| K30 | (reviewer's) single-label hosts accepted | `cimd.test.ts` (3) |

2026-12-10, the revision after round 2 of that review and the design review of the consent page
(`design/REVIEW.md`, findings B1–B6 and C1–C10): `npx vitest run --maxWorkers=2` with a fresh
`--fsModuleCachePath`: 406 of 406 in 30 files (the first full run failed one test,
`openapi.test.ts`, because `openapi.json` had not been regenerated for the approve answer's
`publishedOn`; regenerated and rerun); `tsc` clean. New tests: in `cimd.test.ts` the second
reviewer's B1 reproduction (one network spends only its own share of a `no-store` document; eight
from every network then refuse), B2 (a withdrawn document is fetched past its host's spent failure
budget and dropped; a held copy served stale when its own URL's budget refuses; the page says
when it shows a stale copy and the snapshot signs its earlier fetch time), B3 with N5 (content
fetched earlier and signed later changes nothing; successively newer content advances the client,
and content between them does not), N3 (a valid `no-store` answer drops the held copy), the page's
wording (C1, C2, C5, C6: the decision rule first, `Published on`, the loopback sentences, no
capital labels, line breaks only between sentences) and the dry run's `publishedOn` and warnings
(C3), and the snapshot's `fetched` (required, never after `iat`); in `oauth.test.ts` the D101
fallback (the second reviewer's case of 50 registrations three days old with grants revoked two
days ago gives way; 50 live grants refuse; the ordered test's fourth approval takes the fallback);
in `alias.test.ts` N20 (a code whose grant was created before the cutoff is refused at exchange).
The golden `id.oauth-client-document.v1.json` was regenerated with `fetched` by an HMAC computed
independently in Node. **Mutants**, all rerun on a fresh copy of `e680606` outside git, one at a time,
each with its own module cache, at most 2 workers, under the machine lock, against `cimd`,
`loopback`, `alias`, `oauth` and `moved` (188 tests): **52 of 52 killed** (C1–C47, K10, K30, and the
second reviewer's N3, N5 and N20, which survived round 2). C36's site moved with the wording (the
line for an https redirect to another host). New:

| | Mutant | Killed by (tests failed) |
|---|---|---|
| C37 | B1: the per-URL budget not keyed by network | `cimd.test.ts` (1) |
| C38 | B1: no per-URL budget across networks | `cimd.test.ts` (1) |
| C39 | B2: the failing-host gate blocks a URL with a held copy | `cimd.test.ts` (1) |
| C40 | B2: the page does not say it shows a stale copy | `cimd.test.ts` (1) |
| C41 | B3: bound-client updates ordered by signing time | `cimd.test.ts` (1) |
| C42 | B3: a snapshot with `fetched` after `iat` accepted | `cimd.test.ts` (1) |
| C43 | B3: the page signs its signing time as `fetched` | `cimd.test.ts` (1) |
| C44 | B4: no fallback (409 when no client qualifies) | `oauth.test.ts` (2) |
| C45 | B4: no preference (plain least recently used) | `oauth.test.ts` (1) |
| C46 | C3: the dry run's `publishedOn` always null | `cimd.test.ts` (1) |
| C47 | C2: the loopback sentences dropped | `cimd.test.ts`, `oauth.test.ts` (2) |
| N3 | (reviewer's) a `no-store` success keeps the held copy | `cimd.test.ts` (1) |
| N5 | (reviewer's) the UPDATE does not advance `registered_at` | `cimd.test.ts` (1) |
| N20 | (reviewer's) code exchange ignores the cutoff | `alias.test.ts`, `moved.test.ts` (2) |

C1–C36, K10 and K30 were killed by the same files as before (C19 now also by `cimd.test.ts`'s page
test); the counts differ for C11 (6), C19 (8), C20 (3), C21 (2), C27 (3), C29 (2), C31 (2) and C34
(2), each by a round-2 test. The gateway's G1 (2) and G2 (8) were
rerun against `deploy/gateway/test/hosts.test.ts` (103 tests): killed.

2026-12-10, the revision after round 3 of that review and round 2 of the design review of the
consent page (`design/REVIEW.md`, findings C1–C3 and R2-1–R2-6): `npx vitest run --maxWorkers=2`
with a fresh `--fsModuleCachePath`: 409 of 409 in 30 files (the first targeted run failed
`openapi.test.ts`, because `openapi.json` had not been regenerated for `publishedOn.readAt`;
regenerated and rerun); `tsc` clean. New tests: in `ratelimit.test.ts` `documentNetwork` (an IPv6
address gives its /48, IPv4 itself, Workers egress `workers`); in `cimd.test.ts` C1 through
`/oauth/authorize` with `CF-Connecting-IP` and the test limits (one /64 spends its /48's share of a
`no-store` document, another /64 of that /48 gets 503 with no fetch, an IPv4 address and another /48
are still served), P14 end to end (a fresh copy from the cache signs its first fetch time and
`stale: false`, and approving it after newer content changes nothing), P11 and P12 (the B3 test's
advancing steps sign `iat` 20 s after `fetched` and check `registered_at` is the fetch time), the
snapshot's `stale` (required, a boolean, round-trips), `staleCopySentences`' ages and UTC time, the
dry run's stale stage (the page's sentences, the answer's warning right after the published-on one,
and `readAt` all from the signed snapshot), lines of at most 125 characters, and the URL-rule page's
last sentence. The golden `id.oauth-client-document.v1.json` was regenerated with `stale` by an HMAC
computed independently in Node. **Mutants**, all rerun on a fresh copy of `cd09653` outside git, one
at a time, each with its own module cache, at most 2 workers, under the machine lock, against
`cimd`, `loopback`, `alias`, `oauth` and `moved` (191 tests): **67 of 67 killed** (C1–C55, K10, K30,
N3, N5, N20, and the third round's survivors P3, P4, P11, P12 and P14 as the reviewer defined them).
C40, C42 and C46 moved with the code. New:

| | Mutant | Killed by (tests failed) |
|---|---|---|
| P3 | (reviewer's) the page passes the constant network `'none'` | `cimd.test.ts` (1) |
| P4 | (reviewer's) the page passes no network | `cimd.test.ts` (1) |
| P11 | (reviewer's) a new bound client stores the signing time | `cimd.test.ts` (1) |
| P12 | (reviewer's) an update stores the signing time | `cimd.test.ts` (1) |
| P14 | (reviewer's) a fresh cache hit reports `fetched` as now | `cimd.test.ts` (1) |
| C48 | C1: the per-URL share counted per IPv6 /64 again | `cimd.test.ts` (1) |
| C49 | R2-1: the page signs `stale: false` always | `cimd.test.ts` (1) |
| C50 | R2-1: the answer omits the stale sentences | `cimd.test.ts` (1) |
| C51 | R2-1: a snapshot without `stale` accepted | `cimd.test.ts` (1) |
| C52 | R2-1: `readAt` is the approval time | `cimd.test.ts` (1) |
| C53 | R2-3: the stale line without its age | `cimd.test.ts` (3) |
| C54 | R2-4: the sign-in sentences on one line again | `cimd.test.ts` (1) |
| C55 | R2-5: the URL-rule page says to connect again | `cimd.test.ts` (1) |

C41 and N5 are now also killed by the P14 test, C43 by it and the stale test. The gateway's G1 (2)
and G2 (8), against `deploy/gateway/test/hosts.test.ts` (103 tests): killed. Other suites at this
head: mcp 250 of 250, deploy 418 of 418 and 245 of 245 (node), docs 24 of 24 and `npm run check`;
after merging `origin/main` (PR #32), deploy 418 of 418 and 246 of 246 (node).

2026-11-28, D75 (the address moves to viz.bitcru.sh): `npx vitest run --maxWorkers=2` 227 of 227
in 24 + 1 files (`test/moved.test.ts`, 4 new: an old access token `inactive`/`audience` at the new
resource, an old refresh token `invalid_grant` with nothing spent, a code approved before the move
`invalid_grant`, an old client id accepted at `/oauth/authorize` and the old resource
`invalid_target`); `tsc` clean. Mutants, on a scratch copy: a moved grant refreshed, and a moved
code exchanged, each killed by `test/moved.test.ts`. The tests' host is `viz.bitcru.sh` (the golden
`oauth.request` file keeps `https://vis.bitcru.sh/mcp` as its fixed input: a format pinned from
fixed bytes, not a link; changing it would rewrite the pinned bytes with no format change).

```
npm install
npm test             # 222 tests in 24 files, in workerd (at most 2 workers)
npx tsc --noEmit     # clean
npm run mutants      # 195 mutants, in a copy outside git only (it refuses a work tree: AGENTS.md)
npm run gen:openapi  # rewrite openapi.json from src/openapi.ts
```

Measured here: vitest 5.1 in workerd, TypeScript 5.9, Node 22.23. The suite takes 11 to 75 s
on a shared machine (75 s on a cold cache with the load average above 6). Last run
2026-11-19, after the pool rule of D66 (`npx vitest run --maxWorkers=2`): 132 of 132 pass in 31 s,
`tsc` clean.

2026-11-19, the review of D44 ported onto the development branch (with D66): 148 of 148 pass,
`tsc` clean. The first run failed one test, `isolation.test.ts`'s fuzz property, on a false alarm:
B sent `var.env=<A's tenant id>` to `GET /dashboards/beta_dash?view=resolved`, and the resolved
view's issue (`"<value>" given but not among the variable's values; ignored`) echoed B's own input,
which the leak check read as A's tenant id. The check now removes exactly that echo, and only when
the request carried that value; every other occurrence of A's tenant id, ids or marker still fails
it. Not specific to this change (the fuzzer reached it at run 155 of 400); five further runs of the
file passed.

**After the review of D44** (`design/reviews/d44-d52-d53-d60.md`; dispositions there):
`test/oauth-review.test.ts`, 15 tests, and `test/forged-cost.test.ts`, 1. The entrypoint is
bound in `vitest.config.ts` (miniflare service bindings to this Worker itself) as three callers:
viz-mcp's props, the ruler's, and none. *Tags*: codes, access and refresh tokens carry the tag; one
edited in its random part, its tag or its tenant, made up, or tagged under another key has none.
*M-1*: the entrypoint answers viz-mcp exactly as the object does and `unauthorized` to the other two;
`invoke`, `provision`, `serviceKey`, `notificationTarget`, `resolveKey`, `recordUsage` and
`oauthToken` are not implemented on it (its prototype holds one method) and no key appears; a token
edited to name another tenant, or made up, reaches no object (a namespace that counts `get()`);
the review's R1 inverted: `invoke` with `key:nobody`, `system:anything`, `user:dana` (no key id) is
401 and creates nothing, and a real key id given admin scopes it lacks is 403; approve refuses a
`user:` approver (`approver-not-a-key`), and a grant recorded with one is `revoked` at
introspection, its refresh refused, the alarm due now, and ended `approver-gone`. *M-2*: 20 rounds
of forged codes, refresh tokens and revocations (refresh and access) for a tenant with a live grant
reach no object, write no row, call neither `setAlarm` nor `deleteAlarm`, and leave the alarm where
it was; for a tenant nobody provisioned, the same, and that object has no table and no alarm; at
the object itself, tagged but unknown codes, refresh and access tokens (revoke and introspect too)
write nothing and set no alarm, and a ghost tenant answers `not_provisioned` with no storage; a
revocation of a real refresh token does write, re-arm and delete the grant key's KV record, and a
rotating refresh re-arms. *Minors*: an approver key expiring in 6 minutes sets the alarm no later
than its expiry (R6 inverted); 4 MiB chunked bodies to `/oauth/token`, `/oauth/revoke` and
`/oauth/register` are refused after at most 3 of 64 chunks, and to the API (413) after at most 6 of
16 (R5 inverted); U+202E, U+200B, an IDN host and a non-ASCII path are refused at registration,
punycode and percent-encoding accepted (R4 inverted); the page and the approval's warnings say
"Approve only if you started this yourself" for an https redirect too. Without `OAUTH_CLIENT_KEY`,
approve answers `oauth-unavailable` and the token endpoint reaches no object.

**What a made-up credential costs, measured here** (`test/forged-cost.test.ts`; local workerd,
one test file, sequential, 300 requests of each kind against a tenant with a live grant; "before"
is the same file in a scratch copy of the tree the review read, with introspection called on the
object as viz-mcp did; a shared 4-core machine):

| 300 sequential requests of each | Before: ms each (3 runs) | objects asked | `setAlarm` + `deleteAlarm` | rows written | After: ms each (3 runs) | objects asked | alarm calls | rows written |
|---|---|---|---|---|---|---|---|---|
| forged code at `/oauth/token` | 1.50–1.69 | 300 | 600 | 0 | 0.13–0.18 | 0 | 0 | 0 |
| forged refresh token at `/oauth/token` | 1.53–2.33 | 300 | 600 | 0 | 0.11–0.20 | 0 | 0 | 0 |
| forged refresh token at `/oauth/revoke` | 1.39–1.63 | 300 | 600 | 0 | 0.09–0.11 | 0 | 0 | 0 |
| forged access token, introspection as viz-mcp asks it | 0.41–0.55 (the object, by its binding) | 300 | 0 | 0 | 0.58–0.89 through the `OAUTH` service binding; 0.017–0.027 for the entrypoint's own work | 0 | 0 | 0 |

Each `setAlarm` is billed as a row written (Cloudflare's Durable Objects pricing, read by the
review), so before, every forged token or revocation request cost two billed writes and a request
to the tenant's object, whose one thread also serves that tenant's whole control plane; after, it
costs the Worker one HMAC. In local workerd the service-binding hop costs more than the object call
it replaced for a made-up token (0.58–0.89 against 0.41–0.55 ms), and for a **live** token, measured
the same way in a scratch copy (300 calls, 3 rounds), introspection through the binding took
1.76–2.42 ms against 0.90–1.62 ms on the object directly: the price of the narrow entrypoint is
one hop per `/mcp` request, about 0.6–0.9 ms here. Not measured on Cloudflare (a spike with clients
as Durable Objects, AGENTS.md, would; review M-2's modelled throughput is unchanged as a model).
The machine's load average was about 10 during these runs.

What the tests establish:

- **Keys** (`keys.test.ts`, 9 tests). The KV record equals edge's four fields exactly and
  its hash is WebCrypto's SHA-256 of the secret. Edge's `authenticate`, imported from
  `edge/src`, accepts a created key for its tenant and scope, refuses a disabled or deleted
  one, and switches on rotation (old refused and new accepted without overlap; both accepted
  with one, the old record carrying a KV expiration). A dump of every row of every table
  does not contain the secret; no list, get or audit response contains the secret or its
  hash. Usage is null until `recordUsage` is called, then exact, and cannot be reported
  across tenants.
- **Dashboards** (`dashboards.test.ts`, 12 tests). The three examples in
  `dashboard/examples` round-trip byte for byte with the revision `revisionOf` gives.
  Create, get in three views, search and paging, patch, stale base, revert, soft delete,
  restore, purge, owner, caps, scopes.
- **Concurrency.** 2 and then 8 patches sent together against the same base: exactly one
  200 each time, every other a 409 naming the winner's revision and describing the
  winner's change; a loser that rebuilds against `currentRevision` succeeds and both edits
  are in the result.
- **Dry run.** For create, patch, owner, revert, delete and restore the dry-run response
  equals the real one (ignoring timestamps), and a snapshot of the tenant is unchanged
  after the dry run and changed after the real call. Dry runs of keys, proposals, apply and
  settings are checked in their own files.
- **Proposals** (`proposals.test.ts`, 8 tests). The flow of screen 7 with three named
  changes; partial application; a selection that depends on a change left out; four
  proposals against a dashboard that then moves (overwrite of a newer edit, an op on a
  removed panel, an append to an array edited underneath: all `needsRebase` and refused;
  one on an untouched panel: clean, applied, both edits kept); rebase by editing; edit then
  apply; decline; expiry; an agent applying its own proposal, with and without the apply
  scope, after editing someone else's, and with `agentsMayApply` on; another agent applying it (refused, dry run
  included) and declining it.
- **Proposals that create a dashboard** (`creation.test.ts`, 11 tests). An agent proposes
  a new dashboard: 202, nothing created; listed without the spec, shown with it; the review
  gives revision 1 and the summary; a dry-run apply equals the real one and writes nothing; a
  person applies: the spec is the dashboard, revision 1 of kind `apply` names the proposal,
  approver and proposer, one audit entry each for create and apply. *Authorisation*: an agent
  key with the apply scope is refused (403 `agents-may-not-apply`) for its own proposal and
  another agent's, an agent without it and a write-only person get 403 `missing-scope`, with
  and without `dryRun`, and a snapshot of the tenant is unchanged; with `agentsMayApply` the
  agent may, and `whoami` says so before and after. *Validation*: an enum error, a misspelt
  key, a missing intent and three non-specs are refused with exactly the errors the
  dashboard package's `validate` gives (pointer and suggestion included); a missing message,
  an empty one, and unknown fields are 422; an id held by a live or a deleted dashboard is
  409; edits are validated, keep the id and take only a spec; a change takes no spec; a
  stored spec made invalid underneath is shown with its errors and refused on apply.
  *Idempotency*: proposing the same spec again (also with another message, also as a dry
  run) returns the same proposal with no audit entry, while another caller or another spec
  makes a new one; two applies sent together give one 200 and one 409 `proposal-closed` with
  `appliedNumber`, then a retry the same 409, and there is one dashboard, one revision, one
  apply entry; once one of two proposals for an id is applied the other reviews as
  `exists` and is refused with 409 and nothing changed. Also: edit, decline, expiry, a
  creation row rewritten by a release without the column read as a change, and a purge that
  keeps an open proposal to create a dashboard under the purged id.
- **Scopes and whoami** (`scopes.test.ts`, 4 tests). The scopes the ruler checks (read from
  `ruler/src/http.ts`: its `Scope` type and every route) and mcp's (`mcp/src/auth.ts`) are all
  in `SCOPES`. A key with each monitors scope is created, published to KV with it, and
  accepted by edge's `authenticate` for that scope (as the ruler calls it) and refused (403)
  for the others; unknown scopes are 422. A key with all three monitors scopes gets `whoami`
  and a 403 `missing-scope` on each of the other 33 routes. `mayApply` is right for six
  kinds of key with `agentsMayApply` off and on, and each key's dry-run `PATCH` is applied
  (200) exactly when `mayApply` is true and proposed (202) otherwise.
- **The service surface** (`service.test.ts`, 8 tests). Notifications: format stored; the
  secret appears in no settings read, list, audit entry, key list or KV record (all KV keys and
  values are read); a dry run stores nothing; the secret is kept when the value read is sent
  back, dropped when the URL changes, removed with null, and five malformed values are 422;
  a value rewritten without `webhookSecretSetAt` gives `secret: null`; `notificationTarget`
  answers only for the bound tenant. Service keys: issued with exactly the contract's scopes,
  accepted by edge's `authenticate` for `read` and `write` with this tenant, listed as
  `service:viz-ruler/0` by `system:viz-ruler`, no secret readable anywhere; a second call
  rotates (the first key 401 at edge, its KV record gone, one key row, two audit entries); a
  disabled key answers `disabled` with every table unchanged; a deleted one is issued again;
  `service:` names are refused for persons; another tenant, an unknown service (also
  `toString`) and four malformed instances are refused with every table unchanged. The ruler's
  own tests (`ruler/test/wiring.test.ts`) use this real object too.
- **OAuth** (`oauth.test.ts`, 28 tests; helpers in `test/oauth.ts`, an OAuth client speaking to
  the real Worker). Every threat below is checked in stored state (SQLite rows, KV records,
  introspection), not only by status code.
  *Metadata and registration*: the RFC 8414 document exactly; registration stores nothing, two
  registrations are two clients, no secret; without the signing key 503 and not advertised; ten
  bad redirect URIs (plain http to a remote host, fragment, user info, a custom scheme,
  `javascript:`, a space, a backslash trick, relative, empty, too long), none or six URIs, and
  confidential or odd metadata refused.
  *Redirect URI exact match, no open redirect*: ten mismatches (another host, a trailing slash,
  another port, an added query, `localhost` for `127.0.0.1`, upper case, a payload edited to
  another URI under the original MAC, a registration signed by another deployment's key, garbage,
  empty) are 400 with no `Location` and no echo; a parameter sent twice too; across every
  endpoint and outcome, no answer is a 3xx or carries `Location`; client-facing errors carry only
  the registered callback, with `state` and `iss`.
  *PKCE*: missing method, `plain`, a malformed challenge refused at authorize; a verifier mismatch
  at the token endpoint is `invalid_grant`, spends the code, and the right verifier afterwards
  revokes the grant; four malformed verifiers refused.
  *Consent*: the dry run is the preview and leaves a dump of every table unchanged; an agent key
  with `admin` and every scope gets 403 `approver-not-a-person`, a key without `admin` 403
  `missing-scope`, both with nothing stored; a registration nobody approved for 24 h and a handle
  whose redirect URI was edited after the page are refused; the per-hour, client and live-grant
  bounds.
  *A token cannot exceed the approver's scopes*: an admin-only key asked for four scopes grants
  the two dashboards ones and names the other two withheld, and the grant, the grant key's KV
  record, the token response and introspection all say exactly that; a key with `read` but not
  `monitors:read` grants `read`; nothing in common is 403; a person may narrow, never widen; a
  forged handle asking for `admin` is refused.
  *Code reuse*: refused, and the access token, the refresh token, every token row and the grant
  key's KV record are gone, the grant `revoked` with `code-reuse` by `system:oauth`, audited. Codes
  are bound to client, redirect URI and resource; an expired code is refused. A failed exchange
  (PKCE mismatch, another client, redirect URI or resource) ends the grant at once
  (`exchange-failed`, key gone), so nothing lingers live against the grant and key limits; found by
  the review of #6, and the mutant that skips that revocation is caught by both tests.
  *Refresh rotation and reuse detection*: each refresh issues a new pair; the first refresh token
  presented again revokes the grant (the newest access and refresh tokens die); narrowing works,
  widening is `invalid_scope`; a refresh token presented by another client revokes its grant.
  *Tenant isolation*: A's code, access and refresh tokens are unknown to B, also edited to name B,
  and A's grant keeps working; B's object asked about A answers `not_provisioned`; B sees and can
  revoke none of A's grants; an access token is not an API key at control or at edge's verifier.
  *Introspection*: the identity and a grant key that edge's real verifier accepts with exactly
  the grant's scopes and that `whoami` describes; the audience (another path, another host
  refused; upper-case scheme and host accepted); a refresh token is not an access token.
  *Expired and revoked*: expiry; a person's revocation (dry run first), effective at once, the
  key gone from KV, `unchanged` the second time; RFC 7009 for an access token (alone) and a
  refresh token (the grant), another client's revocation ignored; suspension through the key
  and resumption. The grant's key cannot be rotated or deleted alone, nor its name taken.
  *Alarm*: it is set at the code's expiry; an unexchanged code, an expired grant and an idle grant
  are ended with their audit entries; clients with nothing live are forgotten after 30 days;
  ended grants stay listed and the alarm stays for their deletion.
  *No credential at rest, in a log line or in an error body*: after a flow with eight failure
  paths, no code, token, verifier or grant-key secret (whole or its secret part) is in any row of
  any table, any KV value, any console line (a line logged inside the object is shown to reach the
  spy), any error body, the audit log, the grants list or the keys list.
  *Rollback*: the previous release's runner opens storage holding grants and tokens at version 3
  and changes nothing.
  *The approver's key*: disabled, the grant is suspended at once; enabled, it works again;
  deleted, the token and the refresh token are refused at once, the alarm is due now and ends the
  grant (`approver-gone`) and its key's KV record.
  *Unknown tenants*: codes, access and refresh tokens naming three tenants nobody provisioned are
  refused (`not_provisioned`, `invalid_grant`, revocation 200) and leave those objects with no
  table and no alarm; provisioning one afterwards works.
  Also in other files: the audit-completeness test now approves and revokes (one entry each,
  dry runs none); tenant A in the isolation test holds a grant and its tokens (B tries A's grant
  id on every route, and the fuzz draws grant ids); golden files for the five new formats
  (`credential.oauth`, `id.oauth-client`, `oauth.request`, `oauth.sealed` with a fixed IV,
  `rpc.oauth`), each read back by its decoder; the house rules cover the three OAuth sources
  (every statement names the tenant, KV only through the outbox, one `idFromName`, on the
  credential's tenant, and one log line, without request data).
- **Health** (`http.test.ts`). `GET /healthz` without a credential is 200 with the release and the
  bindings found, `HEAD` 200, `POST` 405; 503 naming `TENANT` or `CONFIG` when that binding is missing;
  200 naming `MAINT_QUEUE` when that one is; only that path.
- **Settings and audit** (`settings.test.ts`, 12 tests). KV shapes for retention, limits and
  pool; the published pool map is accepted by `shard/src/pool`'s routing; the refused pool
  changes. Tenants `traces` and `logs` are provisioned, and their dedicated pools `tenant/traces`
  and `tenant/logs` are refused (422, field `pool`, dry run and real), with no KV record, no
  version and no audit entry; each can still take the shared pool. Ids that only resemble them
  (`Traces`, `xlogs`, `traces-1`, `logs-traces-x`) get their dedicated pool. The oracle for every
  pool is edge's own: `validBasePool` (`shard/src/pool.ts`, the function edge reads maps with) and
  edge's `poolMap` reading the record control published, which routes on each map control
  published and refuses each pool control refuses for the rule. Review M-5: for ten ids with `_`
  (and `acme-prod`), `tenant/<id>` verbatim is refused naming `dedicatedPool(id)`, and
  `dedicatedPool(id)` is accepted and routed on by edge; `acme_prod` and `acme-prod` get the same
  pool; a shared pool outside `POOL_NAME` (`shared/c_1`, 127 characters) or ending in `/logs` is
  refused here and answered 503 by edge as `DEFAULT_POOL`. Review B-1: the review's scenario (a PUT
  naming only `metric_samples_days` over traces 365 and logs 400 days) is refused, dry run and
  real, with `leftOut`, and the janitor's `readRetention` still reads 365 and 400; dropping one
  field, a rollup tier left out, a signal set below the default for the first time, and the
  confirmed replace. A property over 60 random PUT sequences (fast-check, fixed seed; days 1, 29,
  30, 31 and 400 around the janitor's `DEFAULT_SIGNAL_DAYS`): judged by the janitor's own
  `readRetention` and `parseRetention`, no PUT without `confirmShorter` shortens what the janitor
  keeps, and every refusal names exactly the fields the janitor would shorten (plus a rollup tier
  left out), so control and the janitor cannot drift apart. The first retention test now confirms
  its first record (logs 14 and traces 7 days are shorter than the 30-day default). Audit completeness: each of the 17 mutating routes is called once (the test
  fails if the route table gains one it does not call) and adds exactly one entry; its dry
  run, every read, and refused or unchanged writes add none. Every non-GET method on the
  audit routes is 405, and `UPDATE` and `DELETE` on the table fail inside the object.
- **Tenant isolation** (`isolation.test.ts`, 6 tests). Tenant A holds one of everything,
  each carrying a marker string. Tenant B, with an admin key and an all-scopes agent key:
  calls covering every id-bearing route with each of A's ids (A now also holds a proposal to
  create a dashboard) return 404; 82 list, search, filter and stolen-cursor queries return
  only B's things; all 30 routes refuse `tenant` in the query and the body; 240
  unauthenticated or wrong-secret calls return
  401; and a fast-check fuzz of 400 random combinations of route, ids (A's, B's, guessed,
  hostile strings), queries, headers and bodies never returns a 2xx for an id of A's.
  After each part a snapshot of A (keys, dashboards, specs, revisions, proposals and their
  reviews, settings, audit log, and A's six KV records) is unchanged, and no response to B
  contains the marker, A's tenant id or any of A's ids.
- **Durability** (`durability.test.ts`, 6 tests). The object is evicted after each of 12
  steps of a lifecycle and the tenant's state and alarm are identical afterwards. Eviction
  while 12 key creations are in flight: every acknowledged key exists and works at edge,
  and each existing key has exactly one audit entry. KV failing: the change commits, the
  response says `pending`, later changes queue behind it, and after an eviction the alarm
  publishes them in order and then removes itself. A failure injected into the transaction
  leaves nothing in SQLite, the outbox or KV, and the retry is audited once. Twenty
  concurrent enable/disable calls leave KV equal to the object.
- **Property** (`property.test.ts`). 40 fast-check runs of up to 14 steps (patches,
  reverts, an invalid patch, a stale patch) against a model: revision numbers are 1..n
  without a gap, every stored spec equals the model's, validates, and hashes to its stored
  revision.
- **OpenAPI** (`openapi.test.ts`, 4 tests). `openapi.json` equals what `src/openapi.ts`
  generates; the documented operations and the route table are the same set; scopes, path
  parameters and `dryRun` agree per operation; every `$ref` resolves; five response
  schemas' required fields are present in real responses. Full response validation against
  the schemas is not done.
- **Versioned storage** (`compat.test.ts`, 11 tests). A fresh object records `control.Tenant`
  version 6 with `compat` 1, and its schema equals `test/golden/schema/v6.json` (v5 plus one column of `oauth_grants`); applying migrations 1..N
  to empty storage gives the golden schema of N, for N = 1 to 6; version 1 equals the
  `sqlite_master` of the
  pre-versioning code (`test/fixtures/storage-v0.json`, a dump with 3 keys, 2 dashboards and 3
  revisions, a proposal, 2 settings and 10 audit entries, made by that code). That dump,
  installed into an object and opened by this code, is adopted as version 1 and migrated to
  the latest with every row unchanged except a NULL `spec` on its proposal (the schema is the
  old one plus that column and the OAuth tables, empty, exactly as the latest golden file has
  them), serves its keys, dashboards, settings and audit log, takes a write, and
  is not migrated again after eviction. Upgrade: the same data at each earlier version is
  migrated to the latest by the real class, every row kept, its old proposal read as a change, a new dashboard
  proposed and applied on it, and not migrated again after eviction. Rollback target: the
  previous release's runner (migrations 1 only) opens storage this release wrote, with a
  proposal to create a dashboard in it, at version 2 with nothing changed; every migration
  is `readableFrom: 1`. Storage migrated by a simulated release N+1 with a breaking
  migration is refused: four HTTP routes answer 503 `schema-too-new` with `Retry-After: 30`,
  the three RPCs refuse, the alarm re-arms itself, and a dump of every table (version row
  included) is identical before and after. Storage of an N+1 with an additive migration
  (`compat` 1) is served and written, and keeps version 2. A migration that throws half way
  leaves storage as it was. The runner refuses a spec with a gap, a migration readable from
  the future, and storage that belongs to another class.
- **Golden formats** (`golden.test.ts`, 9 tests). Every format in `FORMATS` has a file for
  its current version under `test/golden/formats/`, produced through the API with fixed
  inputs (random parts replaced after their shape is checked): the `key:` record enabled and
  disabled, `retention:` and `limits:`, `pool:`, the API key's shape, a list
  cursor (and that it still decodes), the revision ids of the three example dashboards.
- **House rules** (`rules.test.ts`, 2 tests), read from the source: every SQL statement
  names the tenant; the audit table is only inserted into; KV is written only in one function
  of the outbox; the Worker has one `idFromName`, on `identity.tenant`.

### Rate limits in front of OAuth (D70)

**Round 3: the third look's findings** (`design/reviews/d70-rate-limits-r3.md`, reject until R3-B1
is fixed; fixed 2026-11-26). Runs (`npx tsc --noEmit && npx vitest run --maxWorkers=2` in
`control/`): `tsc` clean; **222 of 222 in 24 files** (2026-11-26, 29 s). In `mcp/`: `npx tsc --noEmit` clean, `npx vitest run test/oauth.test.ts` 15 of 15 (the contract changed only in its documentation; the entrypoint mcp's tests run changed).

| Finding | Disposition | Evidence |
|---|---|---|
| R3-B1 (blocker: a revocation under another client id lists a rotated refresh token of a live grant, so the owner's copy is refused in the Worker, reuse detection never runs and the thief keeps the grant) | **Fixed**, contract first: `RevokeResult.dead` no longer counts "rotated", and `revokeToken`'s branch for another client says dead only for a grant that has ended or an unrotated token that has expired (a rotated row past its own expiry is not dead either: inside the Worker's grace it still reaches reuse detection). The wider rule, nothing listed whose later presentation must still reach the object, is checked for every place that lists (`src/deadlist.ts` header, D70) | `test/ratelimit-review-r3.test.ts`: the review's attack, the owner's copy now reaches the object, the grant is revoked and the thief's token refused (also in a new isolate); the rotated-and-expired case. Mutants 190, 191 |
| R3-M1 (major: the same path tells whether a refresh token is live) | **Fixed** by the same change, and by m-1 below: a live, a rotated and a listed (ended grant) refresh token all answer `[200, 200, 200, 429, 429]` | the two R3-M1 tests; mutant 192 |
| m-1 (the list is read before any limit, so cycling more than 10,000 dead credentials forces a KV read per request) | **Fixed**: the per-credential limit first, then the list, then the fuse (`firstRefusal`'s `listed`). A listed credential spends its own allowance and never its tenant's fuse | the m-1 tests (3 KV reads for 10 replays in fresh isolates; the fuse counted once; at introspection `inactive` × 3 then `rate_limited`). Mutants 192–194 |
| m-2 (one slow KV read switches the list off for the isolate for 10 s) | **Fixed**: a read over 100 ms times out its key only (not listed for 60 s in that isolate); a read that throws, which only a KV fault causes, still skips the isolate's reads for 10 s | `deadlist.test.ts`, the slow and the throwing read. Mutant 195 |
| m-3 (the residual's conditions) | **Recorded** in D70: about a minute per stock; tripping a location's fuse with a stock of 1,200 needs at least 5 isolates there to meet all of it within the minute, one isolate a stock of 6,000 | modelled |
| Production served OAuth without limits (the verdict's note) | **Recorded** in D70 and here: since 2026-11-19 (PR #8); "required before public exposure" was not met | |

**Before and after.** `test/ratelimit-review-r3.test.ts` (8 tests) was run against a copy of
`control/` and `contracts/` at `200f235`, the commit the review read: **6 of 8 fail** (the attack, the
rotated-and-expired case, both R3-M1 tests and both m-1 tests); the 2 that pass there are controls
(reuse detection with no probe, and a revocation by the client itself). Against this code, 8 of 8
pass.

**Tests changed deliberately**, each because it asserted what this round changes:
- `ratelimit-review.test.ts` R1 and R2: `[400 × 13]` and `[200 × 13]` in round 2 are round 1's
  `[400 × 3, 429 × 10]` and `[200 × 3, 429 × 10]` again (a listed credential spends its own allowance),
  still with 0 and 1 object requests;
- `ratelimit-review-r2.test.ts`, the new-isolate test: the listed token is now counted against its own
  allowance (two requests there, the third 429), never the fuse; N2 now also asserts the dead token
  reached its object once (the list is consulted while the narrow limiter is skipped);
- `deadlist.test.ts`: the hanging read is now its own test (per-key timeout, the list stays `bound`),
  apart from the throwing one (isolate skip).

**`vitest.config.ts`** now hands the test plugin `wrangler.jsonc` without its `ratelimits`, which the
deploy builder added there (Known risks): with them, every test file ran with production limits on
placeholder namespaces, and 22 tests failed on the first run (registrations from the shared `none`
key refused at 120, "absent" bindings present), none because of this change.

**Mutants, round 3** (2026-11-26, in a copy of `control/` and `contracts/` from the shared tree
and the other components at HEAD, in a scratch directory outside git; its unmutated suite passed 222
of 222; machine load average 6–13 from other builders): the whole D70 set, 72 (114–135, 146–165,
166–189 and this round's 190–195), and the review of D44's M-2 group, 7. **72 of 72 and 7 of 7
killed.** Eight anchors that this round moved were re-pointed first (119, 122, 154, 168, 169, 170, 171,
177); all ran. Afterwards the copy's `control/` and `contracts/oauth.ts` equalled the shared tree
(only `scripts/mutants.mjs` differs, by a skip count for running in two parts). Not re-run: 1–101,
104–106, 108–113, 136–145.

| # | Mutant | Caught by (tests failing) |
|---|---|---|
| 190 | R3-B1: a rotated refresh token revoked by another client counts as dead again | ratelimit-review-r3 (2) |
| 191 | R3-B1: a rotated refresh row past its own expiry, revoked by another client, counts as dead | ratelimit-review-r3 (1) |
| 192 | R3 m-1: the list is read before the per-credential limit | ratelimit-review, ratelimit-review-r2, ratelimit-review-r3 (6) |
| 193 | R3 m-1: the list is read after the tenant fuse | deadlist, oauth-cost, ratelimit, ratelimit-review-r2, ratelimit-review-r3 (15) |
| 194 | R3 m-1: the list is not consulted while the narrow limiter is down | deadlist, oauth-cost, ratelimit-review-r2 (8) |
| 195 | R3 m-2: one slow KV read switches the list off for the whole isolate again | deadlist (1) |

**Round 2: the second review's findings** (`design/reviews/d70-rate-limits-r2.md`, approve with
changes; fixed 2026-11-19). Runs (`npx tsc --noEmit && npx vitest run --maxWorkers=2` in `control/`):
`tsc` clean; **214 of 214 in 23 files**, 31–43 s, machine load average 3–6 from other builders. In
`mcp/` after the contract change: `npx tsc --noEmit` clean, `npx vitest run test/oauth.test.ts` 15
of 15.

| Finding | Disposition | Evidence |
|---|---|---|
| R2-M1 (fuse asked alone when the narrow limiter is skipped or absent) | **Fixed**: a wider key is asked only while every narrower one was checked (`firstRefusal`); absent bindings are still each logged once. While a narrow limiter is down, its fuse counts nothing in that isolate (D70 says so) | `ratelimit-review-r2.test.ts` N2 (hang, throw) and N2b: the victim is served and the fuse counted none of the 13 requests; before, 12 counted and the victim got 429. Mutant 166 |
| R2-M2 (farmed refresh tokens trip the token fuse for 30 days after revocation; no per-tenant remedy; D70's "live tokens anyway" false for the token fuse) | **Fixed** by the list of dead credentials (the owner's decision over the residual; D70 (p), the per-tenant not-before, recorded and not chosen), the grant view's `refreshesLastDay`, and D70 rewritten: the false sentence corrected, the thief of an idle grant's token added, the remedy (revoke the grant) and the remaining window stated | N1 at `/oauth/token` and at `/oauth/revoke`, N1b (thief), a new isolate reading the list from KV with the record's expiration checked, 5 dead access tokens × 3 at introspection, the farming count in the grant view and the revocation's audit entry; `deadlist.test.ts`, 13 tests. Mutants 169–189 |
| M-2 (carried: no deploy gate) | **Open**, the deploy's: restated in "Needed changes elsewhere" 3, with m-3's floor as 6 | none here |
| m-1 (a slow narrow check eats the shared budget; the healthy fuse is blamed) | **Fixed**: each check has an even share of `CHECK_BUDGET_MS` as its own timer, and only a binding that overran its share is skipped | N3 in `ratelimit-review-r2.test.ts` (80/30 and 60/60 ms: the credential is skipped and the fuse not asked; 20/75 ms: the fuse is skipped, the credential bound; 30/30: both bound) and a share test in `ratelimit.test.ts`. Mutant 160 (re-anchored) |
| m-2 (genuine expired credentials counted by network) | **Fixed**: answered as the object would, counted against nothing; a listed one too | `ratelimit-review-r2.test.ts` m-2 (10 + 10 expired from one network, then its budget whole); `ratelimit.test.ts`'s network test changed accordingly. Mutants 167, 168 |
| m-3 (rollback below the fix once OAuth is public) | **Written** for the deploy: a `rollback_floors` rule keyed on a plain `OAUTH_PUBLIC` var, with evidence exports only this release has ("Needed changes elsewhere" 6) | none here |
| m-4 (per-location fuse headroom) | **Recorded** with the numbers in D70 and above: two locations at the bearer fuse are 90–150% of one object, five at the token fuse 38–105% | modelled |
| n-1 (who pays for Worker-hosted senders) | **Fixed** wording in D70 and `src/ratelimit.ts` | |
| n-2 (`Date.now()` budget arithmetic) | **Gone**: the share is a timer | |

**The reproductions, before and after.** `test/ratelimit-review-r2.test.ts` (14 tests) makes the
review's N1, N1b, N2, N2b and N3 again, plus the variants this round had to close (the stock
replayed at revocation and at introspection, a new isolate, the farming signal), each asserting that
the victim is served. Run against a copy of `control/` and `contracts/` at `3f68591` (the code the
review read, unchanged since `122229b`), with the same file, `vitest.config.ts` and `test/env.d.ts`:
**13 of 14 fail** (N1: victim 429 "this tenant"; at revocation: 429; N1b: 429; new isolate: no KV
record; introspection: `rate_limited`; farming: no field; N2: the fuse counted 12 and the victim got
429; N2b: `rate_limited`; N3: `[bound, skipped]` for 80/30 and 60/60, `[bound, bound]` for 20/75;
m-2: 429). The one that passes there is N3's 30/30 ms control, where nothing should change. Against
this code: 14 of 14 pass.

**Tests changed deliberately**, each because it asserted what this round changes:
- `ratelimit.test.ts`:
  - "each binding is logged once" now expects the narrowest binding of each chain logged once as
    failing and the wider ones never asked (R2-M1); absent ones are still each logged once;
  - "a binding that hangs takes the whole request's budget … tried by the next request" became "takes
    only its own share; while it is skipped the wider binding is not asked at all" (R2-M1, m-1), and
    a share test was added;
  - "made-up credentials and bad requests from one network" no longer counts two expired credentials
    by network (m-2): it presents three of each, uncounted, and two other bad requests;
  - "the tenant fuse takes 12 ÷ 3 = 4 distinct unexpired credentials" spent the fuse with dead access
    tokens, which are now listed after one request: it now spends it with four live refresh tokens
    held at layer 2's limit (the object refuses them without calling them dead), and a new test shows
    four dead credentials × 3 revocations and × 3 refreshes reach the object 4 times and the live
    client is served.
- `ratelimit-review.test.ts`: R1 was `[400 × 3, 429 × 10]` with 3 objects asked, now `[400 × 13]`
  with none (its client's revocation listed the token); R2 was `[200 × 3, 429 × 10]`, now
  `[200 × 13]` with one object request. A new test keeps the per-token key at revocation covered: a
  live token revoked 13 times by another client (nothing changes, so it is never listed) is
  `[200 × 3, 429 × 10]` and the victim is served (added after mutant 122 survived, below).
- `oauth-review.test.ts`: revoking tagged unknown tokens at the object now answers `dead: true`.
- `golden.test.ts`: `rpc.oauth`'s revocation sample has `dead: true`; a new golden file for
  `kv.oauth-dead`, with the key's shape, the value and the expiration rule.
- `oauth-cost.test.ts`: replays of dead credentials are split into the first (reaches the object,
  lists it: one Worker KV write) and later ones (no object, nothing written; one KV read in a new
  isolate), and the Worker's own KV reads and writes are counted (table below).
- `rules.test.ts`: the list is the one KV writer outside the object's outbox (one `put`, under its
  prefix, with an expiration, never a delete), and the rate limits and the list log fixed messages
  only.

`test/deadlist.test.ts`, 13 tests: what is listed (a refresh refused for its scope or resource is
not, and one refused by layer 2 is not either, `ratelimit.test.ts`; at introspection `suspended` and `audience` are not and the token comes back,
`unknown` is, and a new isolate answers it from KV; a live token revoked by another client is not,
by its own client is); nothing written with less than 60 s left or for layout 1; one write per dead
credential per isolate, also for 5 concurrent replays; one KV read per live token per isolate for 50
introspections; the isolate's map holds at most 10,000 and drops the oldest; a KV read that throws or
hangs is served within the budget, logged once, skipped for 10 s and shown `skipped` by `/healthz`; a
failed write is logged once and the isolate still remembers; without `CONFIG` only the isolate
refuses; keys carry the prefix and the tenant and never the credential.

**What each OAuth endpoint costs, round 2** (`test/oauth-cost.test.ts` as changed; local workerd, one
test file, sequential, three runs, the machine's load average 7.2–7.4; Worker plus object, not
Cloudflare; no rate-limit bindings but in the last two rows; counts per request). The first replay
of a dead credential reaches its object once and the Worker lists it (one KV write); every later
replay is answered from the isolate's memory (no I/O) or, in a new isolate, from one KV read, and
reaches no object. A live token at introspection, and each refresh, read the list once (a live
access token then not again in that isolate for a minute). The rotated token presented again reads
nothing: its own refresh a moment before left it remembered as not listed.

| Per request | n | ms (3 runs) | Objects | Rows | Alarm writes | Object KV writes | Worker KV reads | Worker KV writes |
|---|---|---|---|---|---|---|---|---|
| `register` | 100 | 0.29–0.39 | 0 | 0 | 0 | 0 | 0 | 0 |
| `authorize page` | 100 | 0.21–0.31 | 0 | 0 | 0 | 0 | 0 | 0 |
| `token: forged code (no tag)` | 100 | 0.15–0.33 | 0 | 0 | 0 | 0 | 0 | 0 |
| `approve (control API, admin key)` | 40 | 9.50–11.35 | 0 | 17.1 | 2 | 1 | 0 | 0 |
| `token: code exchange` | 40 | 3.90–4.88 | 1 | 9 | 2 | 0 | 0 | 0 |
| `introspection: live token (entrypoint logic)` | 20 | 1.85–2.25 | 1 | 0 | 0 | 0 | 1 | 0 |
| `introspection: live token (through the OAUTH binding)` | 20 | 1.55–2.00 | 0 | 0 | 0 | 0 | 0 | 0 |
| `token: refresh` | 20 | 4.50–6.05 | 1 | 9 | 2 | 0 | 1 | 0 |
| `revoke: live access token` | 20 | 5.60–8.75 | 1 | 1 | 2 | 0 | 1 | 1 |
| `token: rotated refresh token presented again (ends the grant; listed)` | 20 | 11.80–15.55 | 1 | 18.05 | 2 | 2 | 0 | 1 |
| `token: first replay of a genuine refresh token whose grant ended (listed)` | 20 | 3.85–4.35 | 1 | 0 | 0 | 0 | 1 | 1 |
| `token: replay of a listed refresh token (this isolate)` | 20 | 0.20–0.25 | 0 | 0 | 0 | 0 | 0 | 0 |
| `token: replay of a listed refresh token (a new isolate: read from KV)` | 20 | 1.00–1.20 | 0 | 0 | 0 | 0 | 1 | 0 |
| `revoke: live refresh token (ends the grant; listed)` | 20 | 9.95–11.50 | 1 | 17.05 | 2 | 2 | 1 | 1 |
| `revoke: replay of a listed token (this isolate)` | 20 | 0.10–0.20 | 0 | 0 | 0 | 0 | 0 | 0 |
| `introspection: first replay of a genuine token whose grant ended (listed)` | 20 | 3.95–4.30 | 1 | 0 | 0 | 0 | 1 | 1 |
| `introspection: replay of a listed token (this isolate)` | 20 | 0.00–0.05 | 0 | 0 | 0 | 0 | 0 | 0 |
| `register, source limit asked and allowing` | 100 | 2.43–4.36 | 0 | 0 | 0 | 0 | 0 | 0 |
| `register, refused by the source limit` | 100 | 0.70–0.83 | 0 | 0 | 0 | 0 | 0 | 0 |

**Brownout, round 2** (`test/ratelimit-review.test.ts` R5: every limiter hangs; local workerd, three
runs, load average about 8): the first refresh took 59–64 ms (its credential check's 50 ms share,
and the fuse not asked), then 3–7 ms; introspections 56–58 ms, then 2–3 ms. After round 1 they were
105–129 and 104–105 ms, then 14 and 2.

**Mutants, round 2** (2026-11-19, in a copy of `control/` and `contracts/` from the shared tree and
`dashboard edge engine janitor ledger mcp ruler shard compact flush` at the commit then current, in a
scratch directory outside git, `node_modules` linked; its unmutated suite passed 213 of 213, and 214
of 214 after the test added below; the machine's load average 3–9 from other builders). Run: the
whole D70 set, `node scripts/mutants.mjs "rate limit (D70"` (66: 114–135, 146–165 and this round's
166–189), and `"review M-2"` (7), because this round moved code those mutate.
- Eight anchors no longer matched the source and were re-anchored before the run: 107, 128, 153,
  154, 160 (now "each check gets the whole budget, not its share"), 164 (moved with this round's
  edits), and **102 and 103, which had not matched since round 1**: their anchors named the token
  endpoint and revocation as they were before `refusedHere` existed, so they would have been
  reported `NOT APPLIED` and were not run then (1–113 were not re-run in round 1). All eight were run.
- **65 of 66 killed in the first pass. 122 survived** ("revocation has no per-token key"): its old
  killers revoked a dead token 13 times, which the list now stops after one request, so nothing
  exercised the per-token key at revocation. The key still matters for a token that is not dead: a
  test now revokes a live token 13 times as another client (nothing changes, so it is never listed)
  and expects `[200 × 3, 429 × 10]`. Run again: **killed** (`ratelimit-review`). So **66 of 66**.
- **7 of 7** of the review of D44's M-2 group killed.
- The run was stopped once after 14 mutants (the machine was slow and the background limit is two
  hours), the copy restored from the shared tree and checked green, and resumed with a skip count
  added to the copy's script only; no mutant was run twice except 122.
- The script's report named a failing file only if its name had no digit, so kills in
  `ratelimit-review-r2` were counted but not always named in the first two parts; the regex is fixed
  (`[a-z0-9-]+`), and the table names what the later parts printed.
- Afterwards the copy's `control/src`, `control/test` and `contracts/oauth.ts` were compared with the
  shared tree: equal (only `scripts/mutants.mjs` differs, by the skip count). Not re-run this round:
  1–101, 104–106, 108–113, 136–145.

**Runs after the review's fixes** (2026-11-19, `npx tsc --noEmit && npx vitest run --maxWorkers=2`
in `control/`): `tsc` clean; 183 of 183 in 21 files, 46 s, with the machine's load average about 7–9
from other builders' runs; the count includes the settings tests another builder is changing. 31
of the tests are D70's:
- `ratelimit.test.ts`: 19;
- `ratelimit-review.test.ts`: 12;
- `oauth-cost.test.ts`: 1, which measures as well as tests.

In `mcp/`, after the contract change: `npx tsc --noEmit` clean, and `npx vitest run
test/oauth.test.ts` 15 of 15. That suite runs control's real `OAuthIntrospection`, with its own
`OAUTH_RL_BEARER`.

**The review's reproductions, before and after** (`test/ratelimit-review.test.ts`). The review's R1
to R5 are made again, scaled to spend the test bindings' limits, and each test asserts that the
victim is served. The file also binds `OAUTH_RL_CLIENT` as the reviewed release did (per client id,
3), so that R1b reaches the release it was found in.
- **Before**: the same file, with the same `vitest.config.ts` and `test/env.d.ts`, was run in a
  copy of `control/`, `contracts/` and their imports taken before any edit. **8 of 12 failed**:
  - R1: the victim's refresh was 429 "this tenant".
  - R1b: 429 "this client".
  - R2: the victim's refresh was 429.
  - R3 with expired tokens: they counted and reached the object.
  - R3 at the token endpoint: 429.
  - R4 from the Workers address: the 6th registration was 429.
  - R4 with a genuine refresh from a spent network: 429 "your network".
  - R5: refreshes took 3,013–3,031 ms and introspections 2,005–2,022 ms.
- **The 4 that pass there**:
  - the review's own R3 numbers (two dead tokens, 3 + 2 checks), which the fuse's ratio now absorbs;
  - the header-less shared key, recorded, not changed;
  - the two release skews.
- **After**: 12 of 12 pass. R5 measured refreshes at 105, 129 and 14 ms, and introspections at 104,
  105 and 2 ms (local workerd, limiters that never answer, machine load average about 6).

`test/ratelimit-review.test.ts`, 12 tests:
- **B-1, R1**: one dead refresh token sent 13 times with made-up client ids (the tenant fuse is 12).
  Statuses are `[400 × 3, 429 × 10]`, it reaches the object 3 times, and the live client refreshes.
- **B-1, R1b**: the same with the victim's own client id; the victim refreshes.
- **B-1, R2**: one dead access token revoked 13 times, `[200 × 3, 429 × 10]`; the victim refreshes and
  revokes.
- **B-1, R3**:
  - the review's two dead access tokens (3 + 2 checks): the live token is served;
  - 5 expired access tokens × 3 checks are each `inactive` `expired`, with no object asked, and the
    live token is served;
  - 13 expired refresh tokens, 13 expired codes and 13 expired revocations ask no object, and the
    live client refreshes.
- **M-1, R4**:
  - 10 registrations from `2a06:98c0:3600::103` are all 201, and a genuine refresh from it is 200;
  - from a network whose 5 made-up refreshes spent its budget (the 6th is 429 "your network"), a
    genuine refresh and revocation are served;
  - recorded, unchanged: header-less requests share one key.
- **m-1, R5**: with all limiters hanging, each refresh and introspection is under 600 ms, and the
  third of each is under 100 ms.
- **Skews**:
  - Layout 1 credentials, minted by the previous release's code (`test/fixtures/
    previous-release-oauth.ts`) with rows as it wrote them, are served by this release: introspected,
    refreshed (the answer is layout 2), revoked. One past its row's expiry is `inactive` `expired` by
    the object.
  - The previous release's checks (its regex and tag computation, frozen in that fixture) accept the
    code, access and refresh token this release issues. The object's RPCs serve them as that
    release's Worker would call them.

`test/ratelimit.test.ts`, 19 tests:
- **Source**:
  - Register and authorize (GET and HEAD) have a budget each per network. The sixth counted request of one
    is 429 with `Retry-After: 60`, JSON, `no-store`, CORS and `too_many_requests`, and a plain-text
    page at `/oauth/authorize` with no request handle. Another network is served.
  - Not counted: the metadata, an `OPTIONS` at each of the four endpoints, `GET /oauth/register` and
    `POST /oauth/authorize`.
  - A refused registration pulls nothing from its body stream.
  - IPv6 counts by /64 and then /48: after 5 from one /64 that /64 is refused, the /48 has counted 5,
    three more from another /64 of it pass, and the next is refused by the /48. Another /48 is
    served.
  - IPv4-mapped addresses count as IPv4. A missing or unreadable header is one shared key (8 bad
    inputs). The Workers address, however written, is no key; its neighbour is.
- **Token and revocation by network**:
  - From one network, 5 requests the Worker refuses by itself (a made-up refresh token and a made-up
    revocation, a missing `client_id`, an expired refresh token, an expired revocation) ask no
    object. The sixth made-up request is 429 "your network" without "Nothing was read".
  - A genuine refresh and a genuine revocation from the same network are then served and reach the
    object.
- **Per credential, then the fuse**:
  - A live refresh token that layer 2 refuses, retried, reaches the object 3 times. Then come five
    429s "this code or token" that ask no object. Another client refreshes, and once the grant's
    minute has passed the refused token refreshes.
  - The fuse:
    - 20 made-up and 20 expired credentials of each kind naming tenant X ask no object and count
      nothing;
    - four dead credentials × 3 then fill the fuse of 12, each one's fourth request being refused at
      its own allowance;
    - X's live client is then 429 "this tenant", before the object;
    - tenant Y is served.
- **Introspection**:
  - One token's flood is `rate_limited` before the object after 3.
  - Three more tokens spend 9, so the fuse of 12 then refuses a fifth token.
  - Another tenant is served.
  - 30 made-up and 30 expired tokens count nothing and ask no object, expired ones as `expired`.
- **Layout 2**:
  - The code, access and refresh token of a real flow carry the marker, and an expiry no earlier than
    their rows' (less a few seconds for the code, minted before its row's clock) and less than a
    minute later.
  - The encoding is pinned with fixed inputs: `AAAA`, `AAAB`, `AABA`, `ALa7` for 2026-12-01T12:34:05Z,
    clamped to `9999`.
  - A minted credential decodes to its minute, and the tag covers the expiry: changing one of its
    characters breaks the tag.
  - Layout 1 and non-credentials carry none. `B62` equals the contract's `BASE62`.
  - Grace: a token 55 s past its expiry still goes to the object; one 120 s past does not.
- **Fails open**:
  - With the bindings absent, throwing, rejecting, or answering `{ ok: true }`, every endpoint and
    introspection serve, twice.
  - Each of the six bindings is logged exactly once per case ("is not bound" or "failed"), not per
    request.
  - Hanging: the first register and introspection give up within the budget, the second pair skips
    the failed bindings and the third pair takes under 100 ms. `/healthz` then says `skipped`.
- **One budget per request**: with the credential and tenant limiters hanging, the first refresh
  calls only the first, and the second refresh tries the second.
- **`/healthz`** says `OAUTH_CLIENT_KEY: set` (never the value) and each limiter `bound` or `absent`,
  still 200; `absent` when the key is.
- **Placement**: neither `control/wrangler.jsonc` nor `mcp/wrangler.jsonc` sets `placement`.
- **Reset**: a real binding with a 10 s window refuses at its limit and serves again in the next
  window.
- **Exact per-grant limit**, unchanged from the first version:
  - After the exchange and 5 refreshes, the sixth refresh in the minute is 429 with `Retry-After`
    between 1 and 60. It writes no row and no alarm, and does not spend the token.
  - Another grant of the same tenant is served, and with the grant's tokens dated back 61 s the same
    token refreshes.
  - A rotated refresh token presented while the grant is at its limit still ends the grant (reuse
    detection first).

**Does the test runner have the binding?** Yes. `@cloudflare/vitest-plugin` 1.8.4 passes miniflare's
`ratelimits` option through, and miniflare 5.20261117.0-beta implements it: a SQLite-backed object
per namespace, windows aligned to the clock, exact counts, and a refused call does not count, as on
Cloudflare.
- `vitest.config.ts` declares seven such bindings under test names with small limits. The tenant
  fuses are 4 times the per-credential limits, as in production they are many times them.
- The two rate-limit test files put them in place of the `OAUTH_RL_*` bindings in the environment
  they hand the Worker. Only limiters that fail are stubs.
- Every other test file runs without the bindings.

**Before the review** (the first version, for the record): 164 of 164 in 20 files. 13 tests were
that change's; 22 of 22 mutants were killed.

**What each OAuth endpoint costs, measured here** (`test/oauth-cost.test.ts`; local workerd, one test
file, sequential; three runs before D70, on the unchanged tree, three after its first version, the
machine's load average 4–8, and three after the review's fixes, load average 8.6–9.4; Worker plus
object, not Cloudflare). Rows are as the object's SQLite counts them
(`rowsWritten`, indexes included); each `setAlarm` or `deleteAlarm` is billed as a row written too.

| Per request | n | Before D70: ms (3 runs) | D70 first version: ms (3 runs) | After the review's fixes: ms (3 runs) | Objects | Rows | Alarm writes | KV writes |
|---|---|---|---|---|---|---|---|---|
| `POST /oauth/register` | 100 | 0.18–0.22 | 0.22–0.41 | 0.32–0.38 | 0 | 0 | 0 | 0 |
| `GET /oauth/authorize` (the page) | 100 | 0.23–0.26 | 0.25–0.52 | 0.27–0.32 | 0 | 0 | 0 | 0 |
| `/oauth/token`, made-up code (no tag) | 100 | 0.16–0.20 | 0.28–0.33 | 0.27–0.37 | 0 | 0 | 0 | 0 |
| approve (control API, a person's admin key) | 40 | 11.70–25.48 | 12.43–14.10 | 12.55–27.60 | not counted (the API's path) | 17.1 | 2 | 1 |
| `/oauth/token`, code exchange | 40 | 6.08–8.10 | 5.83–6.40 | 6.38–8.63 | 1 | 9 | 2 | 0 |
| `/oauth/token`, refresh | 20 | 5.75–7.85 | 4.30–8.35 | 3.70–7.45 | 1 | 9 | 2 | 0 |
| `/oauth/revoke`, live access token | 20 | 3.20–4.80 | 2.65–3.55 | 2.35–7.15 | 1 | 1 | 2 | 0 |
| `/oauth/token`, rotated refresh token again (ends the grant) | 20 | 14.10–28.80 | 9.65–31.00 | 10.15–17.10 | 1 | 18.1 | 2 | 2 |
| `/oauth/revoke`, live refresh token (ends the grant) | 20 | 19.65–23.10 | 10.65–17.10 | 9.65–20.35 | 1 | 17.1 | 2 | 2 |
| `/oauth/token`, replay of a genuine refresh token, grant ended | 20 | 1.10–2.10 | 1.00–1.65 | 1.60–3.30 | 1 | 0 | 0 | 0 |
| `/oauth/revoke`, replay of a genuine token, grant ended | 20 | 0.85–1.45 | 0.95–1.20 | 0.80–1.15 | 1 | 0 | 0 | 0 |
| introspection, live token (the entrypoint's logic) | 20 | 0.90–1.50 | 0.90–1.35 | 0.95–1.35 | 1 | 0 | 0 | 0 |
| introspection, live token (through the `OAUTH` binding) | 20 | 1.40–3.15 | 1.60–1.75 | 1.20–1.45 | 1 | 0 | 0 | 0 |
| introspection, replay of a genuine token, grant ended | 20 | 0.80–1.45 | 0.75–1.80 | 0.50–0.70 | 1 | 0 | 0 | 0 |
| register with the source limit asked and allowing (miniflare's binding) | 100 | | 2.13–3.96 | 2.15–4.29 | 0 | 0 | 0 | 0 |
| register refused by the source limit (miniflare's binding) | 100 | | 0.62–0.99 | 0.61–0.88 | 0 | 0 | 0 | 0 |

The two "after" columns have no bindings but those two rows (as a deployment without them); the
refresh row includes the per-grant count, one read; since the review's fixes, every row with a
genuine credential also decodes its expiry (four characters, no I/O). A "replay" row's credential is
dead but not yet expired, so it still reaches its object; an expired one is refused in the Worker
like a made-up one (`test/ratelimit.test.ts`). The limiter rows are miniflare's implementation, which
writes a SQLite row per allowed call: an upper bound here, not what Cloudflare's locally cached count
costs. The ranges overlap before and after; the machine is shared, so differences under about 2x are
noise.

**Modelled billing per request** (Cloudflare list prices as training knowledge, not read here:
Workers $0.30 a million requests and $0.02 a million CPU-ms; Durable Objects $0.15 a million
requests, $1.00 a million rows written, $12.50 a million GB-s; KV $5.00 a million writes; a
service-binding call is not billed as a request): anything without a genuine credential, about
$0.30–0.31 a million (the gateway's request; refused or not); a replay of a genuine credential, about
$0.45 a million (plus an object request); a refresh or exchange, about $11.5 a million (11 billed
rows); an approval, about $24 a million. A client looping on refresh at 1 a second would cost about
$1 a day per grant and keep 86,400 rotated rows a day; at the exact limit, 6 a minute, about $0.10 a
day and 8,640 rows. Settled only by billing on Cloudflare (the analytics API), for a stage with the
bindings.

**Neighbours**: `mcp/` imports this Worker and the entrypoint in its tests and uses the contract:
`npx tsc --noEmit` clean there, and `npx vitest run test/oauth.test.ts` 12 of 12 (2026-11-19).

### A retention change asks for the tenant's maintenance run (D89, 2026-12-05)

**The first version.** `npx vitest run --maxWorkers=2 --fsModuleCachePath <fresh dir>`: **230 of
230** in 26 files (`test/retention-apply.test.ts` 3, new); `npx tsc --noEmit` clean. On
Cloudflare: S20 (`spikes/s20-retention/`).

**After the review** (`design/reviews/d89-retention.md`, M-1, M-2, m-2, m-4, m-5; 2026-12-05): **232
of 232** in 26 files; `npx tsc --noEmit` clean. `test/retention-apply.test.ts` now has 5 tests. They
replace the Tenant's queue with a recorder (`maint`, like `kv`) that also reads the KV record at
the moment of the send, and check:
- One request per published change: `delaySeconds` 120, `retentionRevision` the record's
  `revision`, and the new record already in KV.
- No request for a dry run, an unconfirmed shortening, an unchanged value or `limits`.
- One request each for 30 → 90 days, 90 → 45 confirmed, and `trace_days` alone (m-2).
- A failing queue: the record is still published (`kv: "published"`) and the request stays owed
  across an alarm; two changes meanwhile give one request, for the newer revision.
- The reviewer's case: while the queue is down, a key disabled after a retention change reaches KV
  at once.

`settings`, `durability` and the `kv.settings` v1 golden now show `revision` in the record. It is an
optional field readers ignore (`contracts/COMPATIBILITY.md` §3.2); the janitor's suite, which
reads the golden, passes 33 of 33. On Cloudflare the stage ran the first version only; the
owed request and the revision check have run only here.

**Mutation checks, first version** (2026-12-05). Each mutant was applied to a scratch copy of the
tree (never this checkout), and `test/retention-apply.test.ts` was run with a fresh
`--fsModuleCachePath` per mutant. The copy was restored after each; the unmutated copy passed 3 of 3
first. These mutants are not in `scripts/mutants.mjs`.

| # | Mutant | Caught by (tests failing) |
|---|---|---|
| C-a | no request sent at all | the delayed-request test, the failing-send test (2 of 3 fail) |
| C-b | sent without `delaySeconds` | the same two |
| C-c | a failed send swallowed (`.catch`), so the row is deleted | the failing-send test |
| C-d | a request for every published key, not only `retention:<tenant>` | the delayed-request test (`limits` sends) |
| C-e | sent before the KV write | the delayed-request test (record not yet in KV), the failing-send test |
| C-f | the `MAINT_QUEUE` producer binding removed from `wrangler.jsonc` | the binding test |

6 of 6 killed. A first run of these six gave no result: the scratch copy lacked `dashboard/`, which
`src/oauth.ts` imports, so the file did not load; the copy was completed and all six were run again.

**Mutation checks after the review**, the same way, with 5 tests:

Each ran on a scratch copy of the tree outside git, with a fresh `--fsModuleCachePath`, at most 2
workers, and the source restored and compared after each. The unmutated copy passed 5 of 5 first.

| Mutant | Change | Result |
|---|---|---|
| R1 | The send back inside the drain, after the KV write (the reviewed version) | Killed, 4 tests (the reviewer's case among them) |
| R2 | The published retention row owes nothing | Killed, 4 tests |
| R3 | A failed send deletes the owed row | Killed, 2 tests |
| R4 | The alarm ignores an owed request | Killed, 1 test (the failing-queue test) |
| R5 | The record published without `revision` | Killed, 4 tests |
| R6 | The request sent without `retentionRevision` | Killed, 3 tests |
| R7 | The owed revision is the latest one, not the highest | **Survived.** Equivalent here: the outbox drains in `seq` order and a record's revision is its settings version plus one, assigned in the same transaction as its outbox row, so the latest is always the highest. It would matter only if rows were drained out of order |
| C3 (m-2) | Only a record with `metric_samples_days` under 30 owes a request | Killed, 2 tests |

### Review of spans and logs: retention and pools (B-1, M-5)

2026-11-19, after `design/reviews/signals-end-to-end.md` B-1 and M-5 (D63 and D66 revised):
`npx vitest run --maxWorkers=2` **164 of 164** in 20 files (settings 12, three of them new), `npx
tsc --noEmit` clean. The suite imports the janitor's `readRetention`, `parseRetention` and
`DEFAULT_SIGNAL_DAYS` (and, through them, compaction and flush sources, for the test only) and
edge's `poolMap`, so the oracles are the real readers.

The review's reproductions, bundled with esbuild from copies of the tree before and after
(`retention-replace.mjs`, `pool-underscore.mjs`, plus two of mine for the sibling cases):

| Case | Before | After |
|---|---|---|
| `{metric_samples_days: 60}` over traces 365, logs 400, unconfirmed | accepted; the janitor then keeps traces and logs 30 days | 422 `confirmation-required`, `log_days: 400 → 30 (left out: the default)`, `trace_days: 365 → 30 …` |
| `trace_days: 7` added to a stored `{metric_samples_days: 45}`, unconfirmed | accepted (no stored field to compare) | 422, `shortened: ["trace_days"]` |
| `log_days: 1` as a tenant's first record, unconfirmed | accepted | 422, `shortened: ["log_days"]` |
| tenant `acme_prod`, pool `tenant/acme_prod` | accepted, published; edge: 503 for every write | 422, naming `tenant/acme-prod` |
| tenant `acme_prod`, pool `tenant/acme-prod` | 422 (not its own pool) | accepted; edge routes on it |
| shared pool `shared/c_1` | accepted, published; edge: 503 | 422, fix: rename `DEFAULT_POOL` |

### Mutation checks

`scripts/mutants.mjs` applies each change on its own, runs the suite and restores the
files; the last column names the test files that failed and, in brackets, how many tests.
It runs vitest with at most 2 workers and a module cache of its own for each mutant, and counts a
mutant as killed when a test ran and failed. **Since 2026-12-05 a run that outlives its time limit
(`MUTANT_TIMEOUT_S`, default 900 s) also counts as killed, reported as `killed (timeout)`**: the
mutant made the suite hang, as mutation tools count it (`design/reviews/d83-keys-r4.md`). The limit
is enforced by coreutils `timeout`, which signals the whole process group, workerd included. A suite
that crashes without a result is still `NO RESULT` and counts as not killed. `MUTANT_TESTS` limits
the run to some test files. It refuses to run inside a git work tree: run it from `control/` in a
copy of the repository (its header lists what the copy needs).

**66–93** (OAuth, D44) were run on 2026-11-19 in a copy in a scratch directory outside git, in
two batches, each taken from the shared tree after its unmutated suite passed there (129 of 129,
then 131 of 131): `node scripts/mutants.mjs "oauth:"` (26), then the ones added or changed after
the first copy. **28 of 28 killed in the end. One survived first and is reported here:** 88 (a
code stored in clear) lived because every flow in the at-rest test ended in a code reuse, which
deletes the grant's code rows before the dump; the test now keeps a spent code and an unexchanged
one stored, checks two code rows exist, and 88 is killed. 85's text was updated when the
approver check (92) changed the line it mutates, and it was run again: killed. 41, 42 (the refusal
paths beside the changed constructor) and 58 (its anchor moved) were run again: killed. After the
second batch the copy's `src/`, `contracts/`, `openapi.json`, mcp's `src/` and the gateway's were
compared with the shared tree byte for byte: equal. 1–40, 43–57 and 59–65 were not re-run.

**59–65** (the service surface, an earlier change) were run on 2026-11-19 in a copy in a scratch
directory (`node scripts/mutants.mjs "service:"`): **7 of 7 killed**; the copy was taken from
the shared tree after its suite passed 100 of 100. 1–58 were not re-run in this change.

**All 58 were run as one set on the final code on 2026-11-19, in a copy in a scratch
directory whose unmutated suite was first checked green (92 of 92): 58 of 58 killed.**
Afterwards the copy's `control/src`, `contracts/schema.ts` and `openapi.json` were compared
with the shared tree byte for byte: equal. 46–58 are this change's (proposals that create a
dashboard, scopes for other services, `whoami`, schema version 2, the health route); their
first run, before a container restart, did not report, so this is their only result.

| # | Mutant | Caught by (tests failing) |
|---|---|---|
| 1 | Tenant taken from a request parameter (`?tenant=`) | isolation, rules (3) |
| 2 | The same, and the Tenant object trusting the tenant it is told (since the review of D44: and taking the caller's word for the key) | isolation, rules (3); re-run after the review: isolation, oauth-review, rules (4) |
| 3 | Secret stored in clear | isolation, compat, creation, dashboards, durability, golden, http, keys, openapi, property, proposals, scopes, settings (68) |
| 4 | List returning the stored secret material | keys (2) |
| 5 | Base-revision check skipped on patch | dashboards, http, property, settings (6) |
| 6 | Apply without the apply scope | creation, openapi, proposals (3) |
| 7 | Agent self-apply allowed | proposals (1) |
| 8 | Proposal applied against a moved dashboard without the rebase check | proposals (1) |
| 9 | Mutation not atomic with its audit row: a failure part-way, then a retry, leaves a change with no entry | creation, dashboards, durability, keys, proposals, scopes, settings (11) |
| 10 | KV written before the transaction commits | durability, keys, rules, settings (4) |
| 11 | Soft-deleted dashboard still listed | dashboards, durability, isolation (3) |
| 12 | Dry run commits | creation, dashboards, keys, proposals, scopes, settings (9) |
| 13 | A mutation without an audit row, structural guard removed | settings (2) |
| 14 | Disabled key still accepted by the Tenant object | keys (2) |
| 15 | Disabled key published to KV as enabled | golden, keys (2) |
| 16 | Old secret kept in KV after a rotation without overlap | durability, keys (2) |
| 17 | Revocation generation not bumped on disable | durability, golden, keys (4) |
| 18 | Key deleted without its name as confirmation | keys (1) |
| 19 | Last admin key may be disabled or deleted | keys (1) |
| 20 | Usage accepted for another tenant | keys (1) |
| 21 | Rebase check ignores edits made underneath | proposals (1) |
| 22 | Expired proposal can still be applied | creation, proposals (2) |
| 23 | Partial apply applies every change | proposals (1) |
| 24 | Proposer not recorded on the applied revision | proposals (3) |
| 25 | An agent with the apply scope may write directly | creation, proposals, scopes (3) |
| 26 | `If-Match` ignored | dashboards (3) |
| 27 | Revision cap not enforced | dashboards (1) |
| 28 | Tenant byte cap not enforced | dashboards (1) |
| 29 | Pool epoch not bumped when spread grows | settings (1) |
| 30 | Pool slot-count change not refused | settings (1) |
| 31 | Shortening retention needs no confirmation | settings (1) |
| 32 | A statement that does not name the tenant | rules (1) |
| 33 | Alarm left set when there is nothing to do | dashboards, durability, proposals (4) |
| 34 | CORS answers any origin | http (1) |
| 35 | A route without documentation | openapi (2) |
| 36 | Runner: storage a newer release wrote is opened although it is not readable (refusal removed) | compat (1) |
| 37 | Runner: newer storage that IS readable is refused (`compat` ignored) | compat (2) |
| 38 | Runner: opening newer, readable storage lowers its version | compat (2) |
| 39 | Runner: migrations not in one transaction (a failing step leaves half a migration) | compat (1) |
| 40 | Runner: the new version is not recorded (every open migrates again) | compat (6) |
| 41 | `Tenant` serves storage a newer release wrote (its refusal ignored) | compat (1) |
| 42 | A refusing `Tenant` lets its alarm lapse | compat (1) |
| 43 | A released migration edited in place (version 1 no longer creates the append-only trigger) | compat, settings (3) |
| 44 | The KV key record edge reads changes shape without a format version | golden, keys (2) |
| 45 | The list cursor encoding changes without a format version | golden (1) |
| 46 | Creation: an agent may apply a proposal that creates a dashboard | creation (1) |
| 47 | Creation: the proposed spec is not validated | creation (1) |
| 48 | Creation: the stored spec is not validated again when applied | creation (1) |
| 49 | Creation: a retry stores a second proposal (idempotency removed) | creation (1) |
| 50 | Creation: an id held by a live dashboard is not checked | creation, dashboards, settings (4) |
| 51 | Creation: a row an older release rewrote into a change is still read as a creation | creation (1) |
| 52 | Creation: purging a dashboard deletes an open proposal to create one under its id | creation (1) |
| 53 | Scopes: control cannot issue the ruler's scopes | openapi, scopes (4) |
| 54 | Scopes: a monitors scope opens the dashboards API | openapi, scopes (2) |
| 55 | `whoami`: `mayApply` ignores the tenant setting (an agent with the scope always may) | creation, scopes (2) |
| 56 | Migration 2 declared forward-only (`readableFrom: 2`) | compat (3) |
| 57 | Released migration 2 edited in place (the column is not added) | isolation, compat, creation, dashboards, durability, proposals, scopes, settings (32) |
| 58 | `/healthz` not served (or behind a credential) | http (1) |
| 59 | service: `notificationTarget` answers for any tenant | service (1) |
| 60 | service: `serviceKey` issues for any tenant | service (1) |
| 61 | service: the webhook secret stored in the settings value (reads and audit carry it) | service (2) |
| 62 | service: a webhook secret follows the webhook to a new URL | service (1) |
| 63 | service: a service key a person disabled is replaced | service (1) |
| 64 | service: a rotation keeps the previous secret live | service (1) |
| 65 | service: a person may create a key under the reserved `service:` prefix | service (1) |
| 66 | oauth: a grant holds scopes its approver's key does not | oauth (1) |
| 67 | oauth: `admin` stands for every grantable scope | oauth (1) |
| 68 | oauth: an agent key may approve | oauth (1) |
| 69 | oauth: approving needs only `dashboards:write`, not `admin` | oauth, openapi (2) |
| 70 | oauth: the PKCE verifier is not checked at the token endpoint | oauth (1) |
| 71 | oauth: plain PKCE (or none) accepted at `/oauth/authorize` | oauth (1) |
| 72 | oauth: a used code is accepted again | oauth (3) |
| 73 | oauth: code reuse refused but what it issued not revoked | oauth (2) |
| 74 | oauth: refresh tokens not rotated (a used one stays valid) | oauth (1) |
| 75 | oauth: refresh token reuse refused but the grant not revoked | oauth (1) |
| 76 | oauth: redirect URI matched as a prefix at `/oauth/authorize` (open redirect) | oauth (1) |
| 77 | oauth: redirect URI not checked at the token endpoint | oauth (1) |
| 78 | oauth: an error redirected to the client's callback automatically (302) | oauth (1) |
| 79 | oauth: the client id's signature not checked (tampered or forged registrations accepted) | oauth (1) |
| 80 | oauth: an unapproved registration never expires | oauth (1) |
| 81 | oauth: an expired access token is accepted | oauth (1) |
| 82 | oauth: the audience is not checked | oauth (1) |
| 83 | oauth: revoking a grant leaves its tokens | oauth (1) |
| 84 | oauth: revoking a grant leaves its key (live in KV for the data path) | oauth (3) |
| 85 | oauth: a suspended grant (its key disabled) still works at the resource | oauth (1) |
| 86 | oauth: introspection answers for another tenant's object | golden, oauth (2) |
| 87 | oauth: the token endpoint takes the tenant from a form field | rules (1) |
| 88 | oauth: a code stored in clear, not hashed | **survived the first run**; after the test was strengthened: oauth (1) |
| 89 | oauth: an error body repeats the presented code | oauth (1) |
| 90 | oauth: a code nobody exchanged leaves its grant (and key) live | oauth (1) |
| 91 | oauth: a grant's key can be rotated through the keys API | oauth (1) |
| 92 | oauth: introspection ignores the approver's key | oauth (1) |
| 93 | oauth: a credential naming an unprovisioned tenant creates storage for it | oauth (1) |
| 94 | pool: a pool ending in `/traces` or `/logs` is published (D66) | settings (1) |
| 95 | pool: only `/traces` is refused, `/logs` is published | settings (1) |
| 96 | pool: any pool containing a derived signal's name is refused (too broad) | settings (1) |
| 97 | pool: the suffix is compared without case (too broad) | settings (1) |

**94–97** (D66) were run on 2026-11-19 in a copy in a scratch directory outside git, taken from the
shared tree after its suite passed there (132 of 132) and checked green in the copy (132 of 132):
`node scripts/mutants.mjs "pool:"`, **4 of 4 killed**, each by the new settings test alone.
Afterwards the copy's `control/src` and `contracts/` were compared with the shared tree byte for
byte: equal. 1–93 were not re-run in this change.

| 98 | review M-1: `OAuthIntrospection` answers any caller (`props.caller` not checked) | oauth-review (1) |
| 99 | review M-1: `invoke` accepts an identity without a key, as the caller states it | oauth-review (1) |
| 100 | review M-1: a grant whose approver is not a key counts as live (the approver check fails open) | oauth-review (1) |
| 101 | review M-1: `approve` accepts an approver that is not a key | oauth-review (1) |
| 102 | review M-2: the token endpoint asks the object without checking the tag | forged-cost, oauth-review (4) |
| 103 | review M-2: revocation asks the object without checking the tag | forged-cost, oauth-review (3) |
| 104 | review M-2: `OAuthIntrospection` asks the object without checking the tag | forged-cost, oauth-review (3) |
| 105 | review M-2: any credential of the right shape passes the tag check | forged-cost, oauth-review (5) |
| 106 | review M-2: the token endpoint re-arms the alarm after a request that wrote nothing | oauth-review (1) |
| 107 | review M-2: revocation re-arms the alarm after a request that wrote nothing | oauth-review (1) |
| 108 | review M-2: a request that wrote something does not re-arm the alarm or publish (the fix overdone) | oauth-review, oauth (3) |
| 109 | review m-1: an approver key's expiry is no alarm deadline | oauth-review (1) |
| 110 | review m-2: a body without `Content-Length` is read whole before its size is checked | oauth-review (1) |
| 111 | review m-3: a redirect URI may carry non-ASCII (bidirectional, invisible) characters | oauth-review (1) |
| 112 | review m-5: the approval warns to approve only what one started for loopback redirects only | oauth-review (1) |
| 113 | review m-5: the authorize page warns for loopback redirects only | oauth-review (1) |

**98–113** (the review of D44, `design/reviews/d44-d52-d53-d60.md`) were run on 2026-11-19 in a
copy of the whole tree in a scratch directory outside git, after its unmutated suite passed 147 of
147 there (`node scripts/mutants.mjs "review"`): **16 of 16 killed, first run**. They were run a
second time, with the same result, because the first run's report named no files: the runner's
pattern for a failing file did not accept a hyphen (`oauth-review`); it does now. Two earlier
mutants whose text this change moved were brought up to date and run again: 2 ("tenant taken from
a request parameter, and the Tenant object trusting what it is told": the object now checks every
identity's key, so trusting means taking the caller's word for the key's subject, kind and scopes)
**killed** by isolation, oauth-review and rules (4); 88 ("a code stored in clear, not hashed": `p.code!`)
**killed** by oauth (1). 106 and 107 are each caught by one test only, the one that calls the
object directly with tagged but unknown credentials: through HTTP the tag check (102, 103) stops a
forged credential first. 1, 3–87 and 89–93 were not re-run. The copy's `src/`, `scripts/`, `test/`
and `contracts/` were compared with the worktree's afterwards: equal, but for one comment line in
`contracts/oauth.ts` and one table row in `contracts/README.md`, written after the copy was taken.

Mutants 36–40 break `contracts/schema.ts`, the runner every component shares; they are run
here because this suite tests it most fully.

Mutant 6 survived the functional tests on the first run and was caught only by the
OpenAPI scope comparison: the one test that applied without the scope used an agent, which
is refused for another reason. A test with a write-only person's key was added.

Mutant 9 is the closest faithful form of "audit entry skipped on failure then retry" this
design allows: the audit row cannot be skipped separately, because it is in the same
transaction as the change. The test that pins it: a create that is refused after its first
insert, then retried, yields one dashboard and one entry.

| # | Mutant | Caught by (tests failing) |
|---|---|---|
| 114 | rate limit (D70): registration and the authorization page do not ask the source limit | oauth-cost, ratelimit, ratelimit-review (8) |
| 115 | rate limit (D70): registration reads its body before the source limit | oauth-review, ratelimit (2) |
| 116 | rate limit (D70): an IPv6 source is counted by its whole address, not its /64 | ratelimit (1) |
| 117 | rate limit (D70): the source is taken from `X-Forwarded-For`, a header the client writes | oauth-cost, ratelimit, ratelimit-review (7) |
| 118 | rate limit (D70): the token endpoint counts a credential before its tag is checked (a made-up one spends the tenant's fuse) | ratelimit, ratelimit-review (6) |
| 119 | rate limit (D70) B-1: the narrow key at the token endpoint is the presented `client_id` again | ratelimit-review (2) |
| 120 | rate limit (D70) B-1: the tenant fuse is asked before the credential (one credential spends it) | ratelimit, ratelimit-review (5) |
| 121 | rate limit (D70): the token endpoint and revocation have no per-tenant fuse | ratelimit (3) |
| 122 | rate limit (D70) B-1: revocation has no per-token key (each request a fresh one) | ratelimit, ratelimit-review (2); round 2: **survived** the first pass, killed after a test was added: ratelimit-review (1) |
| 123 | rate limit (D70): introspection has no per-token limit | ratelimit (3) |
| 124 | rate limit (D70): introspection has no per-tenant fuse | ratelimit (2) |
| 125 | rate limit (D70): introspection counts a token before its tag is checked (a made-up one spends the tenant's fuse) | ratelimit, ratelimit-review (5) |
| 126 | rate limit (D70): a bearer over its limit is told its token is inactive (the client discards it) | ratelimit (1) |
| 127 | rate limit (D70): a limiter that fails, fails closed | ratelimit, ratelimit-review (4) |
| 128 | rate limit (D70): an absent limiter fails closed | forged-cost, golden, isolation, oauth, oauth-cost, oauth-review, ratelimit, ratelimit-review, settings (70) |
| 129 | rate limit (D70): a limiter call has no time limit (a hung limiter hangs every OAuth request) | ratelimit, ratelimit-review (3) |
| 130 | rate limit (D70): the refusal carries no `Retry-After` | ratelimit (8) |
| 131 | rate limit (D70): the refusal uses an error code clients do not know (`rate_limited`) | ratelimit (8) |
| 132 | rate limit (D70): refreshes per grant are not limited in the object | ratelimit (3) |
| 133 | rate limit (D70): the per-grant limit is checked after the presented token is spent | ratelimit (2) |
| 134 | rate limit (D70): the per-grant limit is checked before reuse detection (a rotated token at the limit no longer ends the grant) | ratelimit (2) |
| 135 | rate limit (D70): the per-grant limit counts every grant of the tenant (one loop refuses the others) | oauth-cost, ratelimit (4) |

**114–135** (rate limits in front of OAuth, D70) were first run with D70's first version (22 of 22
killed). After its review, 114–129 were rewritten for the code as changed (the keys, the order, the
budget) and 146–165 added below; 130–135 (the refusal and layer 2) are unchanged. Positions in
`scripts/mutants.mjs` are now the table's numbers (counted by evaluating the list); the review's
mutants were appended after 136–145 so that no other mutant moved. All 42 were run on 2026-11-19 in
a copy of `control/`, `contracts/`, `edge/src`, `shard/src`, `ruler/src`, `mcp/src` (and
`mcp/wrangler.jsonc`), `janitor/src`, `compact/src`, `flush/src` and `dashboard/` in a scratch
directory outside git, after its unmutated suite passed 183 of 183 there (`node scripts/mutants.mjs
"rate limit (D70"`, with the machine's load average 6–10 from other builders' runs): **40 of 41
killed in the first run.** The survivor was 158 ("no grace"): the test computed its two
credentials' expiries from `EXPIRY_GRACE_MS` itself, so with the constant at 0 its inputs moved
with it. The test now uses whole-minute expiries fixed in the test (one 0–60 s ago, one 60–120 s ago).
Run again: **killed**. 129 ("no time limit"), added after the run began, was run on its own:
**killed**. So **42 of 42**. Afterwards the copy's `control/src` and `contracts/` were compared with
the worktree's: equal; `control/test` differed only in that grace test, which was copied in before
the second run. 1–113 and 136–145 were not re-run in this change.

| # | Mutant | Caught by (tests failing) |
|---|---|---|
| 136 | signals review B-1: shortening is judged only on the fields both values name (the fix undone) | settings (3): the first retention test, "a field left out returns to its default…", the property |
| 137 | signals review B-1: a field left out counts as unchanged (a PUT that drops `trace_days` or `log_days` passes) | settings (2): "a field left out…", the property |
| 138 | signals review B-1: a signal set for the first time is not compared with its default | settings (3): the first retention test, "a field left out…", the property |
| 139 | signals review B-1: control's signal default is 29 days, the janitor's 30 (they drift: shortenings pass) | settings (2): "a field left out…", the property |
| 140 | signals review B-1: control's signal default is 31 days, the janitor's 30 (they drift: lengthenings refused) | settings (2): "a field left out…", the property |
| 141 | signals review B-1: a rollup tier that was set and is left out passes | settings (1): "a field left out…" |
| 142 | signals review M-5: the dedicated pool is `tenant/<id>` verbatim, with its `_` (edge refuses it) | settings (1): "the dedicated pool is dedicatedPool(tenant)…" |
| 143 | signals review M-5: only the derived suffixes are checked, not `POOL_NAME` (D66 as first built) | settings (1): the same |
| 144 | signals review M-5: the shared base-pool rule drops `POOL_NAME` (`shard/src/pool.ts`) | settings (1): the same |
| 145 | signals review M-5: `dedicatedPool` keeps `_` (`shard/src/pool.ts`) | settings (1): the same |

**136–145** (review B-1 and M-5 of `design/reviews/signals-end-to-end.md`; positions 136–145 in
`scripts/mutants.mjs`, counted by evaluating the list) were run on 2026-11-19 in a copy of
`contracts/`, `control/`, `janitor/`, `shard/`, `edge/`, `compact/`, `flush/`, `ledger/`,
`publisher/`, `dashboard/`, `ruler/src`, `mcp/src` and `engine/wasm` in a scratch directory outside
git, after its unmutated suite passed 164 of 164 there (`node scripts/mutants.mjs "signals review"`):
**10 of 10 killed, first run.** The run of 142 also failed `ratelimit.test.ts` once; that file's
windows are timed, and a second run against `settings.test.ts` alone named the settings test, so
142 counts as killed by settings only. The anchors of **94–97** (D66) moved with M-5: the gate is now
`validBasePool`, so 94 removes the call in `src/ops-settings.ts` and 95–97 break the shared function
in `shard/src/pool.ts` (only `/traces`; `includes`; case-blind). Run again in the same copy: **4 of 4
killed** (94, 95: the D66 test and the M-5 test; 96, 97: the D66 test). 31 ("shortening retention
needs no confirmation") was run again: **killed** by settings (3). The test names above come from a
second run of each against `settings.test.ts` alone, with the same results. Afterwards the copy's
`control/src`, `control/test`, `control/scripts/mutants.mjs`, `janitor/src`, `janitor/test`,
`shard/src`, `shard/test` and `edge/src/route.ts` were compared with the worktree's: equal. After
that, only the description of `PUT /settings/{section}` in `src/openapi.ts` (and the generated
`openapi.json`) changed; no mutant touches it, and the suite passed again. 1–30, 32–93 and
98–135 were not re-run.

| # | Mutant | Caught by (tests failing) |
|---|---|---|
| 146 | rate limit (D70) m-6: no /48 key (one host's routed /48 is 65,536 budgets) | ratelimit (2) |
| 147 | rate limit (D70) M-1: the token endpoint counts every request's network again, genuine credentials included | ratelimit, ratelimit-review (2) |
| 148 | rate limit (D70) M-1: revocation counts genuine tokens by network | ratelimit, ratelimit-review (2) |
| 149 | rate limit (D70) M-1: the Workers address is counted (anyone on Workers refuses every Worker-hosted client) | ratelimit, ratelimit-review (2) |
| 150 | rate limit (D70) M-1: a request the token endpoint refuses by itself is not counted by network | ratelimit, ratelimit-review (2) |
| 151 | rate limit (D70) m-3: a CORS preflight of the authorization page is counted | ratelimit (1) |
| 152 | rate limit (D70) B-1: the bearer fuse is asked before the token | ratelimit (1) |
| 153 | rate limit (D70) B-1: an expired code or refresh token is not refused at the token endpoint | ratelimit, ratelimit-review (4) |
| 154 | rate limit (D70) B-1: an expired token is not refused at revocation | ratelimit, ratelimit-review (3) |
| 155 | rate limit (D70) B-1: an expired access token is not refused at introspection | ratelimit, ratelimit-review (3) |
| 156 | rate limit (D70) B-1: credentials are minted without an expiry (layout 1) | ratelimit, ratelimit-review (8) |
| 157 | rate limit (D70) B-1: the expiry is rounded down (the Worker could refuse a live credential early) | ratelimit (3) |
| 158 | rate limit (D70) B-1: no grace for a Worker clock ahead of the object's | ratelimit (1) |
| 159 | rate limit (D70) B-1: an access token carries its issue time as its expiry (refused a minute after issue) | ratelimit (1) |
| 160 | rate limit (D70) m-1: each check gets its own budget (a request's waits add up). Since round 2: each check gets the whole budget, not its share (a slow check is not the one blamed) | ratelimit (1); round 2: ratelimit, ratelimit-review-r2 (4) |
| 161 | rate limit (D70) m-1: a failed binding is not skipped (every request waits for it) | ratelimit, ratelimit-review (3) |
| 162 | rate limit (D70) m-1: the budget is 1 s, as before the review | ratelimit-review (1) |
| 163 | rate limit (D70) M-2: an absent limiter is logged on every request | ratelimit (1) |
| 164 | rate limit (D70) M-2: an absent limiter is not logged | ratelimit (1) |
| 165 | rate limit (D70) M-2: `/healthz` does not report the limiters | ratelimit (2) |

**146–165** (the review of D70, `design/reviews/d70-rate-limits.md`: each undoes one fix of B-1, M-1,
M-2, m-1, m-3 or m-6) ran in the same run as 114–135, above. All of 114–135 and 146–165 ran again in
round 2 with 166–189 ("Mutants, round 2", under "Rate limits in front of OAuth (D70)" in
"Verification"): 65 of 66, then 66 of 66.

**166–189** (the second review of D70, `design/reviews/d70-rate-limits-r2.md`: each undoes one fix of
R2-M1, R2-M2 or m-2, or one property of the list of dead credentials), 2026-11-19: **24 of 24
killed** in the round 2 run.

| # | Mutant | Caught by (tests failing) |
|---|---|---|
| 166 | R2-M1: a wider key is asked after a narrower one was skipped (the fuse alone counts a dead credential again) | ratelimit, ratelimit-review-r2 (7) |
| 167 | R2 m-2: an expired refresh token or code is counted against its network again | ratelimit, ratelimit-review-r2 (2) |
| 168 | R2 m-2: an expired token at revocation is counted against its network again | ratelimit, ratelimit-review-r2 (2) |
| 169 | R2-M2: the token endpoint does not consult the list | deadlist, oauth-cost, ratelimit, ratelimit-review, ratelimit-review-r2 (8) |
| 170 | R2-M2: revocation does not consult the list | oauth-cost, ratelimit, ratelimit-review, ratelimit-review-r2 (5) |
| 171 | R2-M2: introspection does not consult the list | oauth-cost, ratelimit-review-r2 (2) |
| 172 | R2-M2: the token endpoint does not list a refresh token its object calls dead | deadlist, oauth-cost, ratelimit-review-r2 (6) |
| 173 | R2-M2: revocation ignores the object's `dead` (a stock replayed at `/oauth/revoke` is never listed) | deadlist, golden, oauth-cost, ratelimit, ratelimit-review, ratelimit-review-r2 (7) |
| 174 | R2-M2: introspection does not list a token its object calls dead | deadlist, oauth-cost, ratelimit-review-r2 (5) |
| 175 | R2-M2: introspection lists a suspended or wrong-audience token (it would not come back) | deadlist (1) |
| 176 | R2-M2: the token endpoint lists a refresh token on any error (one refused for its scope or resource would never work again) | deadlist, oauth (2) |
| 177 | R2-M2: the object calls a live token dead when another client revokes it | deadlist, oauth, ratelimit-review (3) |
| 178 | R2-M2: the object never says a revoked token is dead | deadlist, golden, oauth-cost, oauth-review, ratelimit, ratelimit-review, ratelimit-review-r2 (9) |
| 179 | R2-M2: a listed credential's KV record never expires | golden, ratelimit-review-r2, rules (3) |
| 180 | R2-M2: the list forgets a credential before the Worker's expiry check refuses it (no grace) | deadlist, golden, ratelimit-review-r2 (3) |
| 181 | R2-M2: a credential with less than KV's 60 s left is written anyway | deadlist (1) |
| 182 | R2-M2: no once-per-isolate guard on writes (concurrent replays write each) | deadlist (1) |
| 183 | R2-M2: the isolate ignores what it already knows is dead (every replay reads KV) | deadlist, oauth-cost (6) |
| 184 | R2-M2: a credential KV did not list is read again on every request | deadlist (1) |
| 185 | R2-M2: the isolate's memory of credentials is unbounded | deadlist (1) |
| 186 | R2-M2: a failed KV read fails closed (every credential refused as listed) | deadlist (2) |
| 187 | R2-M2: a KV read has no time limit (a hung KV hangs every token request and `/mcp` call) | deadlist (1) |
| 188 | R2-M2: a failed KV read is not skipped (every request waits for KV again) | deadlist (2) |
| 189 | R2-M2: the grant view's refresh count counts every grant of the tenant | ratelimit-review-r2 (1) |

Re-anchored in round 2 and run (each killed): 102, 103 (stale since round 1, above), 107, 128, 153,
154, 160, 164. 102: forged-cost, oauth-cost, oauth-review, ratelimit, ratelimit-review,
ratelimit-review-r2 (9); 103: forged-cost, oauth-review, ratelimit (5); 107: oauth-review (1); 128:
eleven files (95); 153 and 154: ratelimit, ratelimit-review, ratelimit-review-r2 (4 each); 164:
ratelimit (1).

## Known risks

- **A JSON body with the field `dryRun` twice** counts as the last of them says (D139): the runtime's parser drops the others, so a difference cannot be seen.
- **A refusal is an outage for that tenant's control plane**, until the newer release serves
  the object again: safe (nothing written), not available. It happens only after a rollback
  across a forward-only release (`contracts/COMPATIBILITY.md` §6).
- **The first versioned release must become the rollback floor** before any migration 2:
  code from before it does not check the version row.

- **Revocation on the data path is bounded by caches, not by this component** (table above),
  and the KV half of the bound is not a guarantee. "Revocable at the shard" (DESIGN §9)
  does not exist yet.
- **KV write limits.** Cloudflare limits writes to one KV key to one per second (documented). Rapid
  changes to one key or setting are then refused and written again a little later, only the newest of
  them. Local KV does not enforce the limit: `test/outbox.test.ts` uses a stand-in that does.
- **An older record can still land after a newer one in one case.** KV has no conditional write. When
  the object is lost while a write is on its way, its successor writes nothing for the first second
  (`QUIET_MS`) and then the newest record; a write that takes longer than that to arrive would land
  after it, and stay until the next change of that key or setting. How long a write of a lost object
  can take is not documented and not measured.
- **A write to KV that never ends** holds its name, and one of the object's five places for writes,
  until the runtime ends the request it belongs to; five of them hold up all names until then. The change itself is safe in storage.
- **Release 1 against a proposal that creates a dashboard was not run.** That the previous
  release fails closed on such a row ("Versioned storage" above) rests on reading its
  handlers. What is tested: its runner opens version 2 storage unchanged, and this release
  reads a row release 1 would have rewritten as a change.
- **The health route is shallow.** It proves the Worker runs with its bindings, not that a
  `Tenant` object or KV answers; a KV or Durable Object outage shows only in real requests.
- **Scopes for other services are issued here, checked there.** A key with `monitors:ack`
  is created without this component knowing whether the ruler is deployed; a scope renamed
  in the ruler or mcp is caught by `scopes.test.ts`, which reads their source.
- **`admin` is total.** An admin key can create a key of any scope and kind, set
  `agentsMayApply`, and raise the tenant's own limits unless `LIMIT_CEILINGS` is set. An
  agent with `admin` can therefore get around the agent rules. On a hosted deployment
  limits and retention need an operator surface, which does not exist.
- **The rebase check is syntactic.** It is conservative for arrays (any edit in the same
  array is a conflict, so layout changes often need a rebase) and blind to meaning (a
  proposal that adds a panel on a query whose expression was changed underneath is clean).
- **The audit log is never pruned.** Nothing bounds it but the object's 10 GB.
- **Audit entries for dashboards hold revision ids and summaries, not specs.** After a
  purge the specs are gone and the entries point at nothing.
- **Three round trips per request**: a KV read (cached by edge's code for 60 s per isolate)
  and two Durable Object calls. Not measured.
- **Edge's verifier is called once per known scope** until one fits (up to nine SHA-256
  computations), because its signature insists on a scope. See "Needed changes".
- **Clock.** Expiry, overlap and purge use the object's `Date.now()`.
- **Tenants whose ids differ only in `_` and `-` share their dedicated shard objects**
  (`acme_prod` and `acme-prod` both get `tenant/acme-prod`, D66 as revised after review M-5, and
  D38). Streams, epochs and keys stay per tenant, so nothing mixes, but a noisy one slows the
  other, as on a shared pool. (Before the revision a tenant id with `_` got `tenant/<id>` verbatim,
  which edge refuses: every write a 503.)
- **A pool map published by an earlier control that edge refuses** is not withdrawn: one whose
  pool ends in `/traces` or `/logs` (tenants `traces` or `logs`, before D66) or has a `_` (a tenant
  id with `_`, before the revision of D66). Edge answers 503 to every write of such a tenant.
  Replacing it is a pool change, refused with 409 (and raising `spread` is refused too, since the
  stored pool is no longer one control accepts); it needs the drain-and-handover protocol (DESIGN
  §4.1) or an operator. None is known to exist: no viz-control has served in production.
- **Control's copy of the janitor's retention defaults** (`DEFAULTS.retention`, 30 days for spans
  and logs) is a second statement of `DEFAULT_SIGNAL_DAYS`. The settings property test fails if
  they disagree in this tree; it cannot see a janitor deployed at another release with another
  default.
- **The first own pool map moves the tenant's writes** from the shared pool to the new one
  with no handover. The task allows it; a tenant with data in flight would see the effects
  edge's README describes for `stale_epoch`.
- **Run on Cloudflare only in two staged trials** (`deploy/README.md`): keys, settings, the
  notification settings and the service key through the gateway. KV expirations (60 s
  minimum), SQLite triggers in Durable Objects, alarm behaviour and everything OAuth were
  exercised in local workerd only.
- **OAuth: a grant's key reaches KV when the person approves.** The agent surface calls the query
  service, the control plane and the ruler with it; a location whose KV has not seen the new
  record yet refuses it (401), and edge remembers a miss for 10 s. The time from approval to the
  first call (the person opens the link, the client exchanges the code) usually covers it, but
  that is modelled, not measured. Experiment: approve on a deployed stack and time the first
  successful downstream call from several regions.
- **OAuth: a refresh retried after a lost response counts as reuse** and ends the grant (the
  person approves again). Strict by choice; a grace window would let a copied token through.
- **OAuth: the tenant id is readable in codes and tokens.** Only their holder, the client acting
  for that tenant, sees them; they are never logged.
- **OAuth is public in production without the rate limits (D70)**: since 2026-11-19, when the owner
  deployed `main` at PR #8, which has none of D70. "Required before public exposure" was not met. This
  change and the deploy's gate ("Needed changes elsewhere") are the remedy, and only a deploy can
  enforce the gate. The Worker checks the bindings and fails open without them, logging each
  absent one once per isolate and listing it as `absent` in `/healthz`. The deploy does not create
  the bindings. Until it does, OAuth runs without layer 1:
  - a made-up credential costs one HMAC in the Worker and reaches no object (since the review of
    D44, M-2);
  - an expired one costs the same (since the review of D70);
  - a dead one is listed at its first answer and refused before any object afterwards, since round 2:
    the list needs only `CONFIG`, which every deployment binds;
  - layer 2, the exact per-grant refresh limit, works already.
- **OAuth: a stock of dead credentials still has one window** (D70, "What an attacker can still do";
  modelled). Refresh tokens collected at layer 2's limit while a grant was live (by its client, or a
  thief of one live refresh token of an idle grant), replayed after the grant ends, each reach the
  object once in every isolate that has not learned they are dead: until KV shows the record in that
  location (about 60 s, training knowledge, unmeasured), plus up to 60 s in an isolate that read it
  as absent before. At most 5 a minute per credential per location (1,200 for access tokens).
  - Tripping the token fuse takes about 1,200 such refresh tokens (3 h 20 min of rotating at the
    limit), and the bearer fuse 25 access tokens less than an hour old. Either lasts a minute or two
    in each location replayed at once, and then the stock is spent. Before round 2 it lasted 30 days
    and repeated every minute (reproduced by the review, N1, N1b; turned around in
    `test/ratelimit-review-r2.test.ts`).
  - While it lasts, the tenant's refreshes and revocations (or `/mcp` calls) in those locations get
    429: TypeScript-SDK clients keep their tokens, Python-SDK clients (`mcp` 2.3.0) discard them and
    a person approves again.
  - A client the tenant approved can still trip the bearer fuse with 25 **live** access tokens (about
    4 minutes of refreshes) for as long as it is approved, and two locations at that fuse can saturate
    the object (round 2, m-4). The grant view's `refreshesLastDay` shows a grant rotating faster than
    a client needs; revoking it is the remedy.
- **OAuth: the list of dead credentials rests on KV** (`src/deadlist.ts`). Not run on Cloudflare: a
  cold read's latency (one per refresh, and one per isolate a minute per access token at `/mcp`) and
  the propagation time are training knowledge. The list shares `viz-config` with edge, the janitor
  and the others under its own prefix `oauth-dead:`; a reader listing other prefixes is unaffected
  (`flush` lists `pool:`, the stack lists its markers). Its cost is modelled in D70: $0.02–0.22 a
  month per client working all day, a few writes a month per tenant, $0.006–0.30 per stock of 1,200
  replayed; the ceiling, every credential layer 2 lets be minted later replayed dead, $4.32 a day per
  tenant beside the $4.75 of rows the minting costs.
- **OAuth: while a narrow limiter is down in an isolate, its fuse counts nothing there** (round 2,
  R2-M1, by design): dead credentials reach the object once each, live ones as often as they are
  sent, for 10 s per failure. If the list cannot be read at the same time, dead credentials the
  isolate does not remember reach the object as often as they are sent too. Both fail open: a fault
  costs protection of the object, never a refusal.
- **OAuth: credentials issued by the previous release (layout 1) carry no expiry.** Until they expire
  in their object (30 days at most) they spend their allowance and the fuse as any unexpired
  credential does. None was issued in production.
  - A layout 1 body begins with layout 2's marker one time in 62. It is then read with an expiry
    uniform over 28 years, so about 1 in 13,000 of them could be refused as expired early in the
    month after the change.
  - Layout 2's random part is 22 characters, about 131 bits (27 and 160 before). RFC 6749 §10.10 asks
    for at most 2^-128, and the 16-character tag, which only `OAUTH_CLIENT_KEY` makes, adds to it for
    anyone without the key.
  - The expiry field runs out in 2054-12: a later credential would carry the last minute it can
    hold, and the Worker would never refuse it early.
- **OAuth: the binding's limits are per Cloudflare location and approximate** (its documentation,
  read 2026-11-19: "Requests can exceed your configured limit before those updates arrive"; "Other
  Cloudflare locations maintain separate counts").
  - A client served from N locations gets N budgets, and a burst overshoots.
  - A botnet gets 120 registrations and as many authorization pages a minute per network, for each kind of
    sender (D107). A host with a routed /48 gets 1,200 per /48 of each, not 65,536 × 120 (m-6; training knowledge that tunnel brokers hand
    them out).
  - People behind one NAT or carrier-grade NAT share one network's budgets at those two endpoints.
    That is why the page advises against IP keys; the source limit sits well above what a group
    connecting at once needs.
  - A broker that registers a client for each of its users from one egress address shares 120 a
    minute per location (modelled; brokers' egress is training knowledge). Its users' refreshes are
    not counted by network.
  - What reaches objects without an unexpired genuine credential is nothing, whatever the counts;
    what is stored is bounded exactly (layer 2).
- **OAuth: the limits assume no Smart Placement for viz-control and viz-mcp** (m-8).
  `test/ratelimit.test.ts` fails if either `wrangler.jsonc` sets `placement`. The deploy's generated
  configs are not checked here ("Needed changes elsewhere").
- **OAuth: requests from Cloudflare Workers are not counted by network at all.** Every cross-zone
  Worker subrequest arrives as `2a06:98c0:3600::103` (Cloudflare's headers page, read 2026-11-19).
  Counting it would let anyone with a Workers account refuse every Worker-hosted MCP client (M-1).
  - Registrations and authorization pages from Workers are bounded only by their senders' own Worker
    spend. They cost this Worker 0.2–0.5 ms of CPU each (measured here) and store nothing.
  - If Cloudflare uses other addresses for this, they are counted as ordinary networks.
- **OAuth: a refused request is still a billed Worker request** (the gateway's). A Worker-side limit
  saves CPU and object work, not the request charge. Only a WAF rate-limiting rule on `viz.bitcru.sh`
  in front of the four paths would; not built (outside what the deploy manages; AGENTS.md allows
  rules for that host only).
- **OAuth: the limits are proposed, not measured against traffic**, and the tests run miniflare's
  implementation of the binding (an exact counter in a SQLite-backed object, windows aligned to the
  clock), not Cloudflare's. Nothing of D70 has run on Cloudflare: not the binding, and not the
  100 ms budget against how long `limit()` really takes.
  - Experiment: a stage with the bindings and clients as Durable Objects in two locations
    (AGENTS.md), counting how far a flood gets past each limit and timing `limit()`.
  - If `limit()` often takes more than its 50 ms share, that binding is skipped in the isolate for
    10 s at a time, and its fuse with it (R2-M1). It fails open, so this costs protection, not
    service.
- **OAuth: the network comes from `CF-Connecting-IP`.** Cloudflare sets it on every request that
  reaches the zone without a Worker subrequest, and the gateway forwards it unchanged.
  - A caller can choose it in two ways (m-3, m-4). A Worker in the same zone sets it from its own
    `x-real-ip` (Cloudflare's headers page; `bitcru.sh` holds unrelated hostnames). A caller by
    service binding sends whatever it likes, and without the header it shares one key, `none`, with
    every other.
  - Neither the gateway nor this Worker reads `x-real-ip`.
  - Either way the caller can evade the source limit, or spend a chosen network's registration and
    authorization budget, such as a broker's egress. Since M-1 it cannot refuse a refresh.
- **D70's round 3 fixes are not reviewed.** The third look (`design/reviews/d70-rate-limits-r3.md`)
  rejected round 2 until R3-B1 was fixed and tried the one-line fix as a counterfactual; the rest of
  this revision (the list after the per-credential limit, the per-key timeout, the rotated-and-expired
  refinement) has not been read by someone who has not seen the reasoning (AGENTS.md, "Review before
  building on it").
- **The tests run without the deploy's limiter bindings.** `control/wrangler.jsonc` now declares the
  six `ratelimits` (the deploy's change), and the test plugin would bind them in every file; so
  `vitest.config.ts` hands the plugin a copy of `wrangler.jsonc` without `ratelimits`
  (`.wrangler/test/wrangler.json`, git-ignored). The production limits themselves are therefore not
  exercised here; the rate-limit tests use the small `RL_TEST_*` bindings as before.
- **OAuth: the ruler and the gateway still bind the `Tenant` class** (`deploy/workers.json`
  `binds_classes` lists both with why), so either can call any method of any tenant's object.
  Neither handles untrusted text the way viz-mcp does, and `invoke` no longer accepts an identity
  without a key, but `serviceKey` (a rotation without overlap) and `notificationTarget` (webhook
  secrets) are reachable from both. Open: named entrypoints of viz-control for the ruler's two
  questions and the gateway's bootstrap, as for viz-mcp (review of D44, M-1).
- **OAuth: a concurrent refresh of the same token ends the grant, and one answer can be a 200
  with tokens that are already dead** (review of D44, m-4, reproduced): the request that rotated
  first stores its tokens before the other sees the reuse and revokes the grant with them. The
  strictness is documented above and RFC 9700 §4.14.2 permits it; the client learns at its next
  request (401). Open; a grace window would let a copied token through.
- **OAuth: consent is not tied to the browser that started the flow** (review of D44, m-5).
  Anyone can make an authorization link and send it to an admin, who can now approve it with a press instead of a `curl`. A
  server cannot tell who started a request in a public client. The page says to approve only a connection one started, and shows
  who asks and where the answer goes before a press counts; for an https address, whoever runs that site gets the access
  (D107, "What stays"). The `kind` of an approver key is a label: an agent given a
  person's admin key can approve itself. Open.
- **OAuth: the text form's label column** holds at 80 columns. A browser that asks for it gets it as a page that breaks the lines to its
  window, and at 400 px the second line of a long value starts at the left.
- **OAuth: a request can be approved again about ten minutes after an approval whose code was never used** (D107): by then the
  code's row, which is how a second approval is recognised, is gone. The grant made then ends by itself unless its code is used,
  and only the application that made the request can use it.
- **OAuth: `localhost` is accepted as a loopback redirect host** (RFC 8252 §8.3: NOT
  RECOMMENDED; review of D44, m-7), because MCP clients register `http://localhost:<port>/…`;
  and a signed registration does not name its issuer, so two deployments sharing
  `OAUTH_CLIENT_KEY` would accept each other's client ids (the deploy generates one per Worker,
  D53, so defence in depth only). Both open.
- **OAuth: registration is open and stateless.** Anyone can register any https or loopback
  callback; the person's consent (with the host shown and the name marked unverified) is the
  gate, as with any dynamic registration. Rotating `OAUTH_CLIENT_KEY` invalidates every client
  id, and, since the credential tag (review of D44, M-2), every code and token: clients connect
  again and a person approves again. A rotation should therefore be what it is meant for, a
  response to a leaked key.

## Needed changes

Things outside this directory that this component needs or exposes. Only the gateway part of 7
(in `deploy/gateway`) and 8's §3.1 were made; of 9, the gateway's routes were made.

1. **`edge/src/auth.ts`**: `authenticate`'s `scope` is typed `'write' | 'read'` and is
   mandatory. The control plane needs to verify a key without naming a scope, and to ask for
   other scopes. It casts and retries per scope. Wanted: `scope: string`, or an exported
   `verify(req, kv) → Principal`.
2. **A revocation faster than the caches** needs a way to tell edge or the shard that does not go
   through KV, or a record both read more often than a key's. (Releases before D114 wrote
   `revocation:<tenant>` for this; nothing came to read it.)
3. **Usage reporting**: something on the data path has to call
   `Tenant.recordUsage`. Today the key id stops at edge; the shard sees only the tenant.
4. **`edge/README.md`** lists "any tooling to create keys" as not implemented; it now exists here.
5. **`dashboard/`**: the `outline` projection is implemented locally in
   `src/ops-dashboards.ts`; it belongs in the dashboard package, which lists it as not
   implemented.
6. **`stack/` and `app/`**: mount this Worker, bind `TENANT` and the shared `CONFIG`, and
   supply the `dashboardStates` hook from the query layer.
7. **Readers of the KV records** (edge, shard routing, janitor, query) should check a `v`
   field, absent meaning 1, and refuse a newer one (`design/UPGRADES.md` §7); only then can
   this component bump a record's version. (**deploy/gateway**, done: the bootstrap route
   answers 503 with `Retry-After` when `provision` throws `schema_too_new`, tested.)
8. **`design/DESIGN.md`**: §3.1's `Tenant` row now says what this implementation holds (no
   read cache, no rule definitions: rule groups are the ruler's), done. §9's "revocable at
   the shard" is still open.
9. **OAuth (D44)**: (**deploy/**, done, D53: the release creates `OAUTH_CLIENT_KEY` for
   viz-control when it is missing, with `wrangler versions secret put` from stdin before anything
   is promoted, and never rotates it on its own; rotation is by hand, `deploy/README.md`. Not yet
   run on Cloudflare.) `PUBLIC_URL` (the issuer and the resource are built from it) is set for viz-control and
   viz-mcp from the deployment's one origin by `deploy/configure.mjs`, done: `https://viz.bitcru.sh`
   in production since D75, and a stage's own workers.dev URL (finding S13-1). The consent page is the app's `/connect` (D107). Still
   open, `app/`: the grants screen ("What the UI shows, and what it must still"), through design review.

### Needed changes elsewhere (rate limits, D70)

Not made here: `deploy/` is another builder's. Until the deploy part lands, D70's first layer is
skipped in every deployment: absent bindings fail open, logged once per isolate, `absent` in
`/healthz`. The review of D70 (M-2) found "required before public exposure" enforced nowhere, and
its second review found it still unbuilt. Item 3 is that enforcement, and **it is needed before any
production release that carries `OAUTH_CLIENT_KEY`**. Item 6 (round 2, m-3) is needed from the same
release on. Production already carries the key and serves OAuth without either (PR #8, since
2026-11-19); the deploy builder's `ratelimits` block in `control/wrangler.jsonc` and the gate in
`deploy/configure.mjs` are in progress as this is written (not read or tested here).

**`deploy/`** (all together, then the `control/wrangler.jsonc` block below):

1. **`configure.mjs`**: add `'ratelimits'` to `KNOWN_KEYS`. In `generateWorker`, for each entry of
   `out.ratelimits`:
   - require `name` to be one of the six bindings below;
   - require `simple.limit` to be a positive integer, and `simple.period` to be 60 (the Worker's
     `Retry-After` assumes 60; the platform also allows 10);
   - replace `namespace_id` with the id recorded for `<staged worker name>/<binding name>`, as KV
     ids are replaced;
   - refuse a placeholder `"0"` that survives (unless `idsOptional`), and refuse two bindings of
     one deployment with the same id.

   A stage gets ids of its own, never production's: the counters would be shared.
2. **`resources.mjs`** (and `resources.json`): allocate those ids once per deployment and record
   them.
   - `namespace_id` "uniquely defines this rate limiting namespace within your Cloudflare account",
     and the account holds unrelated Workers. Before choosing, list the account's Workers' bindings
     (read only) and exclude every `ratelimit` namespace id another script uses.
   - Take ids from a range recorded as viz's (for example 7000–7999), and refuse to reuse an id seen
     on a script whose name does not start with `viz-`.
   - Deleting a stage frees its ids. There is nothing to delete on Cloudflare: a namespace exists
     only as bindings name it.
3. **The gate** (review M-2). `configure.mjs` refuses, with a non-zero exit before anything is
   uploaded, to generate a **production** config for viz-control unless it has all six of
   `OAUTH_RL_SOURCE`, `OAUTH_RL_SOURCE_48`, `OAUTH_RL_CREDENTIAL`, `OAUTH_RL_TENANT`,
   `OAUTH_RL_BEARER` and `OAUTH_RL_BEARER_TENANT`. Each must have period 60, a positive integer
   limit and an allocated `namespace_id`. The message names the missing ones.
   - `lib/secrets.mjs` refuses, as defence in depth, to put `OAUTH_CLIENT_KEY` on a production
     viz-control version whose generated config lacks them. That key is what turns OAuth on: without
     it, registration answers 503 and no code or token can be issued.
   - A stage may leave them out only when asked (`--oauth-without-rate-limits`), and then its
     release record says so.
   - Tests in `configure.test.mjs`, next to the `binds_classes` ones:
     - production without the block is refused;
     - production with five of the six is refused, naming the sixth;
     - a period of 10 is refused;
     - the six with allocated ids pass;
     - a stage without them passes only with the flag.
4. **Placement** (review m-8): `configure.mjs` refuses `placement` on viz-control and viz-mcp while
   D70's binding layer stands, with a test. Their per-location budgets assume each request is
   counted where it arrives. Smart Placement would gather viz-control's and viz-mcp's invocations
   in a few locations, making the tenant fuses nearly global. `control/test/ratelimit.test.ts`
   checks the two components' own `wrangler.jsonc`, not what the deploy generates.
5. **`README.md`**: the bindings and their ids. Also: the gateway must keep forwarding the request
   unchanged. `forward` passes `req`, so `CF-Connecting-IP` arrives, and the gateway reads no
   `x-real-ip`; no gateway change is needed.
6. **A rollback floor for viz-control once OAuth is public** (second review, m-3; D69's
   `rollback_floors`, deploy/README.md "Rollback floors"). Rolling viz-control back to `3cbabb8` or
   earlier would mint layout 1 credentials again (no expiry the Worker can see, so dead access tokens
   and codes count for ever) and restore the first version's keys (B-1); rolling it back to any
   release before this one would restore R2-M1 and the 30-day stock (R2-M2). D69's rules key on a
   **var** of the writer: `deployFloorProblems` refuses a secret as a switch (review of D69, m-2), so
   `OAUTH_CLIENT_KEY` itself cannot be the switch. Wanted:
   - `configure.mjs` sets a plain var **`OAUTH_PUBLIC`** (`"1"`) in every production viz-control
     config that the gate (item 3) passes, that is, every release that carries or will carry
     `OAUTH_CLIENT_KEY`; a stage only when asked. From the first such release on, D69's history read
     (`switchSeen`) finds it in the versions Cloudflare keeps.
   - A rule in `deploy/workers.json` `rollback_floors` (never rename it once released):

     ```json
     {
       "name": "oauth-public",
       "writer": "viz-control",
       "var": "OAUTH_PUBLIC",
       "why": "with it, anyone reaches control's OAuth endpoints through the gateway, and clients hold codes and tokens control issued (D44, D70). Turning it off leaves those credentials valid until they expire, 30 days for a refresh token",
       "floors": {
         "viz-control": {
           "evidence": ["contracts/oauth.ts#CREDENTIAL_LAYOUT", "contracts/oauth.ts#DEAD_INACTIVE_REASONS", "control/src/deadlist.ts#recordDead", "control/src/ratelimit.ts#LISTED"],
           "why": "D70 after its two reviews: the first viz-control whose credentials carry their expiry (an older one mints credentials the Worker can never refuse as expired, and keys the token endpoint per presented client_id: B-1), asks a tenant's fuse only after the credential's own limit (R2-M1), and lists credentials found dead (R2-M2: an older one lets a stock of refresh tokens trip the token fuse for 30 days, revocation included)"
         }
       }
     }
     ```

     `LISTED` exists only from round 3 on (the other three since round 2), so the stamp marks the
     release with R3-B1 fixed; a release with round 2 alone would let a thief stop reuse detection.
   - Tests in `configure.test.mjs` and `release.test.mjs`, beside the `signal-data` ones: the rule
     parses; a production config with the gate passed carries `OAUTH_PUBLIC`; a release setting it
     while the serving viz-control is unstamped is refused; a rollback to an unstamped viz-control
     after a version with the var is refused.
   - The alternative: a rule option that treats a secret's presence as the switch being on
     (`"on": "present"`), so `OAUTH_CLIENT_KEY` itself is the switch. It needs `deployFloorProblems`
     to skip its secret refusal for that rule only; the var is simpler and keeps one meaning of a
     switch.
   - Until then, any rollback of viz-control in a deployment that has issued credentials should be
     to this release or later, by hand.
7. **Nothing for the list of dead credentials**: it uses `CONFIG`, which every generated viz-control
   config already binds to `viz-config` (`deploy/workers.json` `resources.kv`). Its KV writes are
   modelled in D70 ("What the list costs"); state the worst case with the release that turns OAuth
   on: $4.32 a day per tenant at the ceiling, cents per attack.

Then, in `control/wrangler.jsonc`. It is not added now: today `configure.mjs` refuses an unknown
key, which would fail deploy's configure tests and any release.

```jsonc
  // Rate limits in front of OAuth (D70, src/ratelimit.ts). namespace_id: placeholders, replaced by
  // deploy/configure.mjs with ids it allocated for this deployment; never deploy with them.
  "ratelimits": [
    { "name": "OAUTH_RL_SOURCE", "namespace_id": "0", "simple": { "limit": 120, "period": 60 } },
    { "name": "OAUTH_RL_SOURCE_48", "namespace_id": "0", "simple": { "limit": 1200, "period": 60 } },
    { "name": "OAUTH_RL_CREDENTIAL", "namespace_id": "0", "simple": { "limit": 5, "period": 60 } },
    { "name": "OAUTH_RL_TENANT", "namespace_id": "0", "simple": { "limit": 6000, "period": 60 } },
    { "name": "OAUTH_RL_BEARER", "namespace_id": "0", "simple": { "limit": 1200, "period": 60 } },
    { "name": "OAUTH_RL_BEARER_TENANT", "namespace_id": "0", "simple": { "limit": 30000, "period": 60 } }
  ],
```

The binding names changed with the review of D70. The first version proposed `OAUTH_RL_CLIENT` and
no `OAUTH_RL_SOURCE_48` or `OAUTH_RL_CREDENTIAL`. Nothing was deployed with either set.

Worst-case cost of the deploy change: none on Cloudflare's side that the page names. It gives no
price for the binding (read 2026-11-19), and no resource is created, only bindings.

Optional, by hand, outside the deploy: a WAF rate-limiting rule on `viz.bitcru.sh` only (on `vis.bitcru.sh` the OAuth paths answer only a 308 since D75), for
`/oauth/register`, `/oauth/authorize`, `/oauth/token`, `/oauth/revoke`, counted by IP, above the
Worker's source limit (for example 300 a minute), so that a flood is refused before any Worker runs.
Such a rule should leave Cloudflare's Workers address alone, or count it by the field
`cf.worker.upstream_zone`, which the headers page recommends instead of the `CF-Worker` header;
otherwise it refuses every Worker-hosted client together (M-1).

**`mcp/`**: done there. `identifyOAuth` maps `rate_limited` to a 429 with `Retry-After`, tested
(mcp/README.md). The review's fixes change no status: an expired access token is now answered
`inactive` `expired` by control's entrypoint without asking the object, which `mcp/` already maps to
401 `invalid-token`. The agent surface's `parseCredential` accepts layout 2 (the shape is
unchanged). mcp's tests bind `OAUTH_RL_BEARER`, which keeps its name. Round 2 changes nothing
there: a listed access token is answered `inactive` with the reason its object gave (`unknown`,
`expired` or `revoked`), which mcp already maps to 401 (`npx tsc --noEmit` clean and
`test/oauth.test.ts` 15 of 15 after the contract change, 2026-11-19).

**`design/`** (the lead's): the `reviews/d70-rate-limits-r2.md` row of `design/REVIEW.md` ("Being
fixed") and the OAuth row of `design/artifact/viz-design.html` ("a re-review is pending") are out of
date once this change lands; dispositions are in "Round 2" under "How it was verified" here.

## Contract issues

1. **Who owns the pool-map epoch.** DESIGN §4.1 says "The shard map has an epoch, owned by
   the ledger" and `shard/src/pool.ts` says "Bumped by the ledger on every change". This
   component was asked to bump it in `pool:<tenant>`. Two writers of one epoch is a bug
   waiting; it needs an entry in `design/DECISIONS.md`. Until then the control plane only
   makes the two changes that need no handover.
2. **The KV records are not in `contracts/`.** `key:`, `pool:`, `limits:` and `retention:`
   are defined by their readers' source (`edge/src/auth.ts`, `shard/src/pool.ts`,
   `edge/src/route.ts`, `janitor/src/janitor.ts`). A
   `contracts/config.ts` with the four shapes would let writer and readers share one type, and,
   for `retention:`, the defaults of absent fields, which control now copies from the janitor
   (`DEFAULTS.retention`, tied by a test; D63). The pool map's validity rule is shared code since
   review M-5 (`validBasePool` in `shard/src/pool.ts`), not a contract text.
3. **`limits:<tenant>` has one reader field, `retention:<tenant>` three** (`active_series`;
   `metric_samples_days`, `trace_days`, `log_days`, the last two read by the janitor since D63).
   The other field names published here (`samples_per_second`, `query_*`) are this component's proposal, not an agreed contract.
4. **Key expiry is in edge's record since D114** (`expiresAt`). Before, only the record's KV
   expiration carried it, which cannot be less than 60 s away.
