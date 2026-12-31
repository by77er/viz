# Review: the control API does what a request asks for or refuses it (D139)

Head 5a988e57, base a169d7f5. 2026-12-31. The reviewer did not write the change. **(ran)** means executed on a copy outside the repository, **(read)** means only read.

**Verdict: approve with changes.** No blocker and no major. The dry runs, the refused parameters and the question to viz-query do what D139 says, tried with other requests than the author's, with the real viz-query, and on the base.
Repair m-1 before merging: it is one condition, and it is new with this change. The rest is tests and words.

The line "**Disposition**" under each finding was added by those who repaired it.

## Findings

### m-1 (minor, new with this change): the thousandth revision can turn a change into a refusal
- **What happens.** `makeRoom` (`control/src/kept.ts`) now stops `thin` at 1,000 revisions. When the thousand is used up in the *last* dashboard that has history, the loop ends without meeting its own `left <= 0`, and the function goes on to the refusal:
  409 `tenant-storage-full`, "with as little of their history as viz keeps", which is not so. The change is undone, the removal with it, so the next try is refused the same way.
- **Reproduction (ran).** Dashboards with many revisions, `maxTenantBytes` lowered to the size of about 40 of them, then four times `POST /dashboards`:

| Dashboards × revisions | This change | Base |
|---|---|---|
| 1 × 1,500 | 409 four times, 1,500 left each time | 201, 39 left |
| 2 × 700 | 409 four times, 1,400 left each time | 201, 39 left |
| 3 × 700 | 201 four times: 1,101, 102, 39, 39 left | 201 four times: 705, 39, 39, 39 left |

- **Reach.** It needs more than 1,000 revisions to go at once. With the default caps no way to that was found (500 a dashboard, and one change adds at most one dashboard's bytes; reasoned, not run). It takes an operator who lowers `CONTROL_CAPS.maxTenantBytes`,
  or raises the number a dashboard may have. Until a dashboard is deleted, what adds bytes is then refused.
- **Repair (ran).** After the loop, `if (over <= 0 || left <= 0) return removed`. With it all three cases answer 201 and come down to 39 in two or three changes, and the tests of `kept.test.ts` that ran with it pass.
  The present test has five dashboards, so its thousand is never used up in the last one: add one with one or two.
- **Disposition: repaired** as proposed. `kept.test.ts` has one dashboard with 1,500 revisions and two with 700, which fail on the source before; the mutant is in `control/scripts/mutants.mjs`.

### m-2 (minor): three properties have no test
Three mutants were applied together and the whole control suite passed, 553 of 553 (ran):
- `queriesNotChecked` is left out of the answer to a proposal (`addWarnings`, `control/src/index.ts`).
- An `unchanged` answer loses its `ETag` (`mutate`, `control/src/tenant.ts`).
- A query whose variables could not be filled in is put to viz-query all the same (`queriesOf`, `control/src/querycheck.ts`). It would be called unreadable because of its `$name`.

The code is right in all three.

**Disposition: repaired.** Tests in `querycheck.test.ts` (an answer to a proposal, a query that is not filled in) and `dashboards.test.ts` (the `ETag`, tried and done); the three mutants are in the script and killed.

### m-3 (minor): a repeated parameter is still ignored
D139 (b) says "Nothing in a query is ignored". Of a name that is sent twice, only the first value is used, and the second is not even checked (ran): `?since=2026-01-01T00:00:00Z&since=2027` is 200, `?deleted=true&deleted=false` lists the deleted ones,
`?q=a&q=b` searches for `a`. `dryRun` is the exception, and handles this correctly. Refuse a repeated name except `var.*`, which may be repeated, or say in D139 that the first counts.

**Disposition: repaired.** A name that is sent twice is a 400 `bad-parameter`, which says how often it was given, on every route. `var.<name>` may be repeated, and `dryRun` with the same value (`contracts/dry-run.ts`). Neither the app, the MCP server, the documentation nor the suites repeat one.

### m-4 (minor): the answer to a dry run does name a revision that was not made
The pull request says it "names no key, proposal or revision that was not made". A dry run of creating, changing or applying has the new `revision` and `number`, at the top and in `dashboard` (ran). That is useful, since a revision is computed from the
content and the real change got the same one. Correct the sentence, and say in D139 (c) that the revision is the one the change would have. The test looks only for ids of keys, proposals and secrets, so it does not notice.

**Disposition: repaired** in the words of D139 (c), the changelog, `control/README.md` and the pull request.

### Notes
- **n-1.** A query that cannot be filled in with the defaults of its variables (`up > $limit`, where `limit` is a text without a default) is neither checked nor counted in `queriesNotChecked` (ran). `lint` has `bare-variable` for it, so the reader is not misled.
  The PR text, "what was not checked is counted", is a little wider than what happens.
- **n-2.** Of a fragment that is used several times, only the first use is asked about (read). The uses differ only in their arguments.
- **n-3.** "So that no files are read" holds unless a query names its own time: `up @ 1700000000` is planned for that time (read). The three seconds bound it.
- **n-4.** A JSON body with `dryRun` twice, `true` then `false`, makes the change, because the parser keeps the last (ran; the same on the base). A client that builds such a body is out of reach of this rule.

**Disposition.** n-1, n-2, n-3: said in D139 (i), `control/README.md` and, but for n-3, the OpenAPI document: what is neither checked nor counted is named. n-4: a known limit, in D139, `contracts/dry-run.ts` and `control/README.md`.

## What held

**Dry runs (ran).** 14 forms on `DELETE /dashboards/{id}`: percent-encoded name and value (taken as `true`), a trailing space, `dryRun[]`, `dry_run_`, `"dryRun "`, `preview`, an accented letter, `validateOnly`, `confirmName` beside it, a form body, another content type without a body.
Each is a dry run or a refusal, but for the repeated field of n-4. On the base, `?dryRun=true%20`, `?dryRun[]=true` and `?validateOnly=true` deleted the dashboard. A dry run of an unchanged write keeps the `ETag` of what exists; one that would change something has none.
The monitors API has the same function, moved: `http` and `monitors` 49 of 49.

**Refused parameters (ran and read).** Whether a key is allowed is said before what is wrong with its request, and `tenant` is still refused first. `HEAD` answers as `GET` does. Every parameter that the app and the MCP server send is in the route table, and those of
the MCP server are the same in `main`, so an older one works with this control (read).

**Settings (ran).** 13 stored values that this release would not write itself (another order of the fields, `{}`, missing or unknown fields, an old webhook address, days for rollups) were read and sent back as read. Each was accepted, or refused with the field named; a dry run and the change agreed in all.
*Back to the release before*: it reads a stored `{}`, takes it as 30 days when it judges a shortening, and can replace it. It refuses `{}` as a new value for `limits`, as it always did.

**The question to viz-query (ran, with the real engine).**
- *No false warnings.* 207 expressions (offsets both ways, `@`, subqueries, 100-year ranges, 400 terms, those of the example dashboards) were planned at the beginning of 1970 and now, and evaluated now. No query that runs was called unreadable. The eight that differ all fail only when evaluated, or only over a range.
- *The Worker's own function against the real API*: warnings with line and column, UTF-8 and `&`, `+`, `%` in a query arrive whole, `Bearer` and `Basic` both work, an unknown key is "not checked", 40 queries give 10 not checked.
- *A service that hangs*, before its answer or in the middle of it: through a service binding in workerd both end when the time is up (502 and 503 ms of 500).
- *Answers that are not what is expected* (`null`, a list, a text) count as not checked.
- *Order of deployment* (read): viz-query needs nothing from viz-control, and a missing binding only adds to the count.

**The audit log (ran).** `targetId` of a dashboard finds proposals that were created, declined and expired, also those for a dashboard that does not exist yet.

**The suites (ran).** control 553 of 553, mcp 268 of 268, ruler `http` and `monitors` 49 of 49, as the PR says; `tsc` clean in control.

## Mutants (ran, on a copy whose unmutated files passed first)

| # | Mutant | Result |
|---|---|---|
| 1 | Queries that could not be filled in are asked about | **survived**, whole suite (m-2) |
| 2 | An unchanged answer loses its `ETag` | **survived**, whole suite (m-2) |
| 3 | Only the first of a repeated `dryRun` is read | killed (19) |
| 4 | Audit: any entry whose `after` names the dashboard, not only proposals | survived `settings` and `proposals`; equivalent today, since only proposals name one |
| 5 | The retention record without the days of metrics | killed (3) |
| 6 | `section` is not checked before the version | killed (1) |
| 7 | `queriesNotChecked` is not said of a proposal | **survived**, whole suite (m-2) |
| 8 | What nothing applies stays in `effective` | killed (2) |
| 9 | A 31st query counts as fine | killed (1) |
| 10 | An expression that did not change is asked about again | killed (1) |
| 11 | A day that the month does not have rolls over | killed (2) |

## Not checked

- The stage and its times (S35), the end-to-end suites, the local stack, `deploy` and the docs build: read in the PR text, not run again. The app's suite was not run.
- The OpenAPI document was compared with the route table by eye, and otherwise only through the suite's own check of every answer.
- The undoing of a transaction in the KV queue (`mark`, `backTo`): read, and its tests pass. No probe of the reviewer's own.
- A whole deployment with releases mixed. "Both ways" here means the same requests on both releases, and values stored by one given to the other.
