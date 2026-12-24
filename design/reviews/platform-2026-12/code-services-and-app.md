# The code of the services and the app: design and readability

Read as a new engineer would: `query/`, `control/`, `ruler/`, `anomaly/`, `dashboard/`, `mcp/`, `app/`,
`design-system/` (tools, component CSS, the chart), `docs/` (the generator) and `deploy/` (gateway and
scripts), at `main` c98a86f, on 2026-12-24. The data path and the prose have their own reviews. No product
code was changed. How each claim was checked is marked: **[run]** something was run here and showed it,
**[read]** both sides were read and nothing was run, **[suspected]** not checked. This file covers design,
readability and ordinary defects; anything that touches security goes to the owner directly and never here.

## Verdict

The design is sound and the code is careful. Each service has one job, state is rebuilt from storage, the
decisions that matter are pure functions with tests, and refusals say what to do next. I could follow a
query, a monitor and a deploy from end to end without asking anybody. What makes this code expensive to take
over is where things sit, not what they do. A few units hold several jobs each: a coordinator of 1,844
lines, a class of about 1,800, three page components of about 550. And the same protocol, contract, page
block or table is written out by hand in two to six places. Those copies have started to differ: **nine of
the eleven defects listed below sit where one thing is decided in two places.** Nothing needs a rewrite.
Ten changes, most of which move code that exists to one place and delete its copies, are worth making
before logs and traces views, monitor editing and an approval page multiply the copies again.

## Defects met on the way

Fix these first; they are small, and none needs the refactoring below.

| # | Severity | What happens | Where | Checked | Fix |
|---|---|---|---|---|---|
| 1 | Major | **The monitor page says false things about some monitors.** Under every anomaly and SLO monitor: "what the chart shows is the series that meet the condition"; the chart shows everything the detector watches, also while nothing fires. And a monitor that fires below its threshold is marked "Above 23:37" at the moment it went below | `app/src/monitors/MonitorPage.tsx:846`, `:769` | [run] the app on its mock with two monitors added, in the shape the ruler sends [read] | Three sentences by kind; use `OP_WORDS`, which exists (`model.ts:282`) |
| 2 | Minor | **After a lost answer, "New key" claims to have read a list it could not read**: "The list read again at 01:12 has no key named …", while the key exists. The other five copies of this logic handle it | `app/src/keys/KeysSection.tsx:535` | [run] control answered 201, the answer and the next read were cut off | One line now; finding 2 removes the copies |
| 3 | Minor | **Explore calls an exact answer old.** Choosing a step equal to the one `auto` had resolved to leaves "Showing the previous time range" over the right answer until Run is pressed: the query key compares resolved windows, the note compares the raw text | `app/src/lib/describe.ts:59`, `app/src/explore/ExplorePage.tsx:211` | [run] the note stayed and no request was sent; Run sent the same one again | Compare the resolved windows in both |
| 4 | Minor | **`validate_query` is wrong both ways.** Of 128 expressions asked of the engine and of mcp's own parser, five that run are called invalid (`first_over_time`, `ts_of_{min,max,first,last}_over_time`), eleven that do not run are called valid (`limitk`, `limit_ratio`, `info`, six native-histogram functions, `holt_winters`, `1_000`) | `mcp/src/tools/validate.ts:77`, `mcp/src/promql.ts:91` | [run] | Finding 7 |
| 5 | Minor | **A monitor the engine cannot run is saved without a word.** The save check asks `/api/v1/plan`, and `ruler/README.md:571` says `unsupported` refuses the save. But nine expressions that the engine does not evaluate (six native-histogram functions, `info`, `limitk`, `limit_ratio`) pass everything the plan asks of it, so the save goes through and every evaluation fails | `query/src/index.ts:307`, `ruler/src/engine.ts:191` | [run] the engine's calls; the save [read] | Let the engine's `plan` refuse what its evaluator does not implement |
| 6 | Minor | An agent sees an anomaly or SLO monitor that is warming up as `unknown`: the ruler's state `warming` is missing from mcp's type, its order and its tool description | `ruler/src/monitors.ts:322`; `mcp/src/clients.ts:210`, `mcp/src/tools/misc.ts:72` | [read] | Finding 3 |
| 7 | Minor | mcp tells agents "this deployment has no engine" for TraceQL and LogQL. It has both; only mcp has no tools for them | `mcp/src/tools/validate.ts:19` | [read] | Say that |
| 8 | Minor | An engine module that does not load is a 500 on a split range query and a retryable 503 on label and cardinality queries, where a retry cannot help | `query/src/coordinator.ts:1592` against `:1449` and `:1790` | [read] | Finding 1 |
| 9 | Minor | The design system's waiting table (Cancel after 2 s, stop at 60 s) is not followed by the monitors list, a monitor's page and its chart, the dashboards list, or the load of a dashboard's document | `MonitorsListPage.tsx:105`, `MonitorPage.tsx:440`, `:815`, `DashboardsListPage.tsx:169`, `DashboardsPage.tsx:254` | [read] | Finding 2 |
| 10 | Minor | **An unexpected failure in the ruler's API leaves no trace.** It answers 500 "internal error" and logs nothing; query, control, mcp and ingest each log a line. The monitors page tells the person to note the time and report it, and there is nothing to find at that time | `ruler/src/http.ts:816`, `:870` | [run] a binding that throws: 500, no line | One `console.error`; finding 6 adds the request's id |
| 11 | Minor | **A refused "New key" shows nothing at 1440 by 900 or on a phone.** The refusal stands after the form, below the fold, under the buttons that stay in view, and the dialog does not scroll to it. At 1920 by 1080 it can be seen. Only a refusal about the name or the scopes appears where the person looks | `app/src/keys/KeysSection.tsx:1063` | [run] measured at three window sizes, the mock answering 500 | Put it in the bar that stays in view |

## The three journeys, and where I had to stop

| Journey | Path | Where I stopped, and why |
|---|---|---|
| A query from Explore to the chart | `ExplorePage` → `PromClient` → gateway `routeOf` → `query/src/index.ts` `route` → `gather` → leaves and shard tails → engine → `api/matrix.ts` → `Chart.tsx` | At `gather`: 278 lines, a 93-line function inside it, bookkeeping for reading the ledger again, and test hooks in the conditions (finding 1). At `Chart.tsx`: two observers rewrite the chart's text, and to learn why I had to read the 72 KB script inside a preview page (finding 4). At the gateway: four lists of the same routes (finding 6) |
| A monitor from creation to a webhook | `ruler/src/http.ts` `writeMonitor` → `planMonitor` → `Ruler.saveRule` → `alarm` → `evalGroup` → `evalAlertingRule` → `commit` → `drainHandoff` → `Notifier.ingest` → `flush` → `drain` | At the words: one monitor has three vocabularies (the monitor's camelCase, the rule file's snake_case, the parsed rule), and the types are in a folder called "proposal" with a `V2` suffix (finding 3). In `Ruler`: one class, and each kind of rule is an `if` in 33 places (finding 5). |
| A deploy | `deploy.yml` → `ci.yml` → `app.mjs handover` → `deploy.sh` → `configure.mjs` → `release.mjs` → `smoke.mjs` | At `release.mjs`: `plan` and `deploy` each put together the same refusals (finding 8). At `deploy.sh`: bash decodes JSON with `node -e` to decide what `release.mjs` already knows |

## What is good, and should be the pattern

- **`control/` is how a service here should look.** One typed route table drives dispatch and authorisation
  and is held equal to the OpenAPI file by a test (`control/src/routes.ts:39`). Errors carry a stable code and
  a `fix` (`errors.ts:23`). Every change goes through one function that writes it, its audit row and its
  outbox row in one transaction (`Tenant.mutate`). Of its 6,634 lines, two functions are longer than 60.
- **Decisions as pure functions**: `ruler/src/statemachine.ts` (the alert state machine), `deploy/lib/`
  (`formats`, `floors`, `domains`, `secrets`: each returns a list of problems), `app/src/lib/`, the chart's
  "rules as functions" with property tests.
- **Libraries with one entry**: `anomaly/src/index.ts` and `dashboard/src/index.ts`. Control, mcp and the app
  share the dashboard model and have not drifted. This is the way to share, and finding 3 asks for the same.
- **The later query code** (`signals.ts`, `sigroutes.ts`): the read protocol as named helpers, one small
  handler per route.
- **The ruler's test seams**: protected methods the harness overrides, with the real key check and the real
  tenant object behind them. Compare the query service's hooks (finding 9).
- **One source, generated, checked**: tokens to CSS, and the docs built from the code's own registries.

## Findings, by what they cost the next engineer

Sizes are my estimates, in lines and pull requests.

### 1. The query's read protocol is written four times, and the copies have drifted

`query/src/coordinator.ts`, 1,844 lines. Every answer must come from one version of the ledger: take a
snapshot, read files and shard tails, and read the ledger again when a file is gone or a shard says the plan
is old. That is the heart of the product, and `gather` (`:1012`, 278 lines), `gatherSeries` (`:1339`, 156),
`runSplit` (`:1539`, 145, eight parameters) and `cardinality` (`:1694`, 136) each write it out.

Line numbers without a file are in `coordinator.ts`.

| Part | Copies | Factored already |
|---|---|---|
| Count refusals per cause, give up after three | `:1020`, `:1343`, `:1697`, the same text | `signals.ts:173` |
| A missing file sends the query back to the ledger | `:1187`, `:1249`, `:1380`, `:1746` | `signals.ts:186` |
| Ask a leaf, once more on the next one | `:417`, `:1443`, `:1583`, `:1784`, `leaf.ts:552` | no |
| Turn the leaves' answers into one outcome | `:1457`, `:1634`, `:1797` | no |
| Fetch in waves into an engine session | `signals.ts:566`, `:669` | no |

*Why it hurts.* "Never a partial answer" has to be shown four times, and the next leaf call adds a fifth.
Defect 8 is a difference between two of the copies.

*Change.* (a) Move `refusals` and `fetchRound` from `signals.ts` to `replan.ts` and use them in all four;
(b) one `askLeaf` that owns the retry and what a failure means; (c) one function for the leaves' outcomes;
(d) then only move code: `lease.ts` (`coordinator.ts:679–840` is a job of its own), `errors.ts` (`params.ts`,
`sigparams.ts` and `sigroutes.ts` import the coordinator only for `ApiError` and two constants), `cardinality.ts`.

*Size:* about 250 lines fewer, four pull requests. *Risk:* medium, because this decides whether an answer is
right; `query/tools/mutants.mjs` was written for these properties, so run it before and after each step.

```ts
// before, in four functions
const refused = (who, why) => { const n = (refusals.get(who) ?? 0) + 1; refusals.set(who, n); if (n > MAX_REFUSALS) throw … }
for (;;) {
  checkDeadline(c)
  const snap = await snapshot(c, from, to)
  … try { a = await call(0) } catch { try { a = await call(1) } catch (e) { throw new ApiError('unavailable', …) } }
  if (missing) { refused(`file ${missing.key}`, …); continue }
  if (tail) { tailRefused(c, tail, known, refused, L); continue }

// after
return atOneVersion(c, from, to, async (snap, plan) => {          // replan.ts: the loop, the deadline, the count
  const answers = await everyLeaf(c, L, (leaf, j) => leaf.cardinality(part(j)))   // one retry, one meaning of failure
  if (plan.stale(answers)) return AGAIN                            // a missing file, a refused tail
  return c.engine.cardinalityReport(answers.map((a) => a.summary), …)
})
```

### 2. App pages are single functions, and each writes the same blocks by hand

`KeysManager` is 576 lines (`KeysSection.tsx:116`), `MonitorPage` 549 (`MonitorPage.tsx:83`), `ExplorePage` 548
(`ExplorePage.tsx:149`), `DashboardPage` 296, `DashboardsListPage` 236, `MonitorsListPage` 204. `ExplorePage`
holds 20 refs, 13 of them written while rendering; `KeysSection.tsx` holds 35 `useState`. `DashboardPage` sets the
colour order inside a `useMemo` (`DashboardsPage.tsx:146`), and `PanelView` seeds colours while rendering
(`PanelView.tsx:90`).

- The waiting line is written out 10 times in 8 files, the empty and error state 18 times in 8 files, "if it
  keeps failing, note the time and report it" 7 times. `NoPermission` and `NoMonitorPermission` are twins.
  `MonitorsListPage.tsx:104–140` and `DashboardsListPage.tsx:168–204` are the same 37 lines but for eight.
  Because the block is copied, its Cancel and its 60 s stop are in some copies only (defect 9).
- "The answer was lost: read the list again and say what is now true" is written six times
  (`KeysSection.tsx:285`, `:535`, `:628`, `:664`, `:680`, `:1157`), and one is wrong (defect 2).
- Shared parts live in the first page that needed them: 13 imports cross page directories, 8 of them for
  `explore/waiting`.
- Focus is moved by `data-testid` on 21 lines (`KeysSection.tsx:146`, `lib/focusKeeper.ts:25`, …): renaming a
  test id changes what a keyboard user gets.

*Why it hurts.* Logs and traces views would each copy the four blocks again. In a 550-line function with 20
refs, no reader can say which render writes what.

*Change.* (a) `app/src/shared/` for `waiting`, `TimeRangeField`, `CopyButton`, `Status`: moves only. (b) One
`Region` that owns waiting, Cancel, the 60 s stop, the error with its advice, no permission and first run;
the two list pages first, they are the smallest. (c) `afterLostAnswer(kind, before, list)`, pure, with a
test per outcome. (d) Take the hooks out of `ExplorePage.tsx` one at a time: the wait and retry clock
(`:237–270`), the view in the address (`:319–390`), the keyboard (`:392–412`), recovery (`:457–481`). (e)
`data-focus` for focus.

*Size:* about 600 lines fewer, seven or eight pull requests. *Risk:* medium: the end-to-end suites protect
this, and CI does not run them (finding 9). No pixel should change; `tools/shots.mjs` can show that.

```tsx
// before: MonitorsListPage.tsx:104–140, DashboardsListPage.tsx:168–204, and six more
<section className="vz-panel-body" aria-busy={waiting} …>
  {wait.shown && (<div className="vz-progress" …>… {(wait.elapsedMs / 1000).toFixed(1)} s …</div>)}
  {error ? (forbidden ? <NoMonitorPermission … /> : (<div className="vz-empty" role="alert">… 20 lines …</div>)) : …}

// after
<Region of={list} waiting="Asking the API for the monitors." failed="The monitors could not be listed" needs="monitors:read">
  {(data) => <MonitorsTable monitors={data.monitors} />}
</Region>
```

### 3. The monitors contract lives in a proposal folder, and its readers copied it by hand

The adopted contract is `contracts/rules.ts` (1,094 lines). The ruler does not use it: 41 of its files import
`ruler/contracts-proposal/`, where `rules.ts` is a full copy (it differs in two import paths) and
`rules.v2.ts` (831 lines) holds what is really in force, under a header that says "PROPOSED" and with 18 of its
62 names ending in `V2`. What a monitor looks like over HTTP is typed there (`:762–829`) and again in
`ruler/openapi.json`, `app/src/api/monitors.ts:43`, `mcp/src/clients.ts:206`, `app/mock/monitors.ts` and
`mcp/test/fake/services.ts`. `mcp/src/tools/backtest.ts:473` repeats the ruler's table of field names
(`ruler/src/monitors.ts:232`).

*Why it hurts.* A new engineer reads the wrong file first. A new state or field reaches some readers only
(defects 1 and 6). The app's `Monitor` has no `anomaly` and no `slo`, which monitor editing needs. AGENTS.md
asks for contracts first; this is the one place that does not follow it.

*Change.* Apply `rules.v2.ts` to `contracts/rules.ts`, drop the suffixes, delete the folder. Add
`contracts/monitors.ts` with the HTTP view, the states as a constant and the field table, and import it in
the ruler, the app, mcp and the mock.

*Size:* 1,094 lines deleted, one mechanical pull request for the ruler (41 files, imports and names), one for
the readers. *Risk:* low: types only, and `tsc` finds every place.

```ts
// before, in mcp/src/clients.ts                        // after, in contracts/monitors.ts
state: 'firing' | 'pending' | 'ok' | 'no_data'          export const MONITOR_STATES =
  | 'error' | 'unknown'      // no 'warming'              ['firing', 'pending', 'error', 'no_data', 'warming', 'unknown', 'ok'] as const
// and in mcp/src/tools/misc.ts                         export type MonitorState = (typeof MONITOR_STATES)[number]
const STATE_ORDER = { firing: 0, pending: 1, … }        // mcp: const order = (s: MonitorState) => MONITOR_STATES.indexOf(s)
```

### 4. The app corrects the design system's chart by watching it draw

`app/src/charts/Chart.tsx:84–144` runs two `MutationObserver`s over the chart. When the chart writes, they
rewrite its words with patterns (`charts/fixups.ts`: `', , '`, the step, the day, "the result may be
incomplete", the names of legend rows), empty its error box and put the app's own there with `flushSync`,
and add a line to its text form. `charts/warm.ts:40` deletes one of the chart's private storage keys, and
`dashboards/colours.ts:44` and `:89` repeat its key and its ranking. The chart itself exists only as the
script inside `design-system/project/components/Chart/preview.html`: 557 lines, 72 KB, 129 bytes a line on
average and 685 at most, one closure of 303 lines. `tools/build.mjs` cuts it out with a regular expression
and the app bundles it with its demo page (`demos` and `init`, 7 KB). It has no `destroy`.

*Why it hurts.* Changing a word in the chart breaks the app without an error. The app's README lists 15
"Needed changes in the design system" (`app/README.md:3108`) and says that the design system was not edited,
but one team owns both sides, and D76 already changed the chart's input once for the app.

*Change.* Make it a module, `design-system/src/chart.js`, and let `build.mjs` copy it into the preview page, the
reverse of today; the demos stay in the preview. Give `vzChart` the inputs the app works around: step and day
words, the partial note, a function for row names, a host for the error, `destroy`. Then delete both observers
and `fixups.ts`.

*Size:* about 60 lines more in the chart, 200 fewer in the app, two pull requests. *Risk:* medium: the chart
has speed budgets and approved images, so take both again (AGENTS.md, "Design changes"). Do not reformat the
drawing code in the same change.

```ts
// before                                                          // after
const chartObserver = new MutationObserver((r) => fix(r))          const chart = vzChart(root, {
chartObserver.observe(root, { childList: true, subtree: true, … })   words: { step: stepWords, day, partial },
// fixName(text) => text.replace(', , ', ', ')                       rowName: (s) => nameOf(s),
// host.replaceChildren(); flushSync(() => setErrorHost(host))       onErrorHost: setErrorHost })
                                                                   return () => chart.destroy()
```

### 5. `Ruler` is one class of about 1,800 lines that asks for the kind of rule in 33 places

`ruler/src/ruler.ts:256`, about 70 methods: loading, scheduling, evaluating, warming up, committing, saving,
moving groups, backtests, history and status. The kinds (`alert`, `record`, `anomaly`, `slo`) are told apart
by `if` on 33 lines there and 18 more in `http.ts`, `monitors.ts`, `rulefile.ts` and `history.ts`. In
`evalGroup` (`:756`, 194 lines) three branches make the same call to the state machine with the same options
(`:891`, `:910`, `:919`), and the compiler is told that an SLO rule is an alerting rule through `unknown` (`asAlerting`, `:235`).

*Why it hurts.* A fifth kind means finding 51 lines in five files, and nothing fails when one is missed.
Reviews and fixes of one kind touch the code of all.

*Change.* A table of kinds, each with `warmReads`, `evaluate`, `commit`, `status` and `reserve`, in a file of
its own beside `anomaly.ts` and `slo.ts`; the class keeps scheduling, the transaction and the hand-off. Then
move backtests (`:1767`) out of the class: they use its configuration and two readers, and none of its state.

*Size:* no fewer lines, better places: four pull requests (evaluate, warm-up, load and commit, status).
*Risk:* medium. Keep the storage format and the order of rows as they are; the compatibility and eviction
tests cover both.

```ts
// before: three branches, the last lines of each the same      // after
if (rule.kind === 'anomaly') {                                  const ev = KINDS[rule.kind].evaluate(rule, g.state.get(rule.key), series, at)
  const ev = evalAnomaly(rule, rt, series, …9 arguments)        if (!ev.ok) { setHealth(rule, ev.error, took); continue }
  if (!ev.ok) { …; continue }                                   const result = evalAlertingRule(rule, compiled(rule), active(rule), ev.flagged,
  const result = evalAlertingRule(asAlerting(rule), …)            ts, options, presence ?? ev.present)
  if (result.ok) staged.push({ rule, result, anomaly: ev })     if (result.ok) staged.push({ rule, result, state: ev.next })
} else if (rule.kind === 'slo') { … the same six lines … }      setHealth(rule, result.ok ? null : result.error, took, result.noData)
```

### 6. Five Workers do the same jobs in five ways, and share code by reaching into `edge/src`

| Job | control | query | ruler | mcp | gateway |
|---|---|---|---|---|---|
| Routes | one typed table (`routes.ts:39`) | a `switch` and patterns (`index.ts:377`) | its own table and matcher (`http.ts:764`) | by path in `index.ts` | sets (`index.ts:107`), written again as a comment (`:6`) and as help text (`:190`) |
| Errors thrown | `Problem` | `ApiError` | a different `ApiError`, and `PromError` | `ToolError`, `AuthError` | none |
| An unexpected error | logged | logged | not logged (defect 10) | logged | logged |
| `/healthz` | its own | its own | its own | its own | its own |

- Query, control, ruler and mcp import `edge/src/auth` and `edge/src/errors`. AGENTS.md allows `contracts/` and
  published types only, for a good reason: a change to edge's key cache is a change to four other Workers, and
  nothing in `edge/` says so.
- The scopes are written out in `control/src/routes.ts:13`, `control/src/openapi.ts:49`, `ruler/src/http.ts:43`,
  `app/src/keys/model.ts`, `app/mock/keys.ts:42` and `deploy/lib/owner.mjs:21`.
- The docs generator reads about a dozen facts out of source text with regular expressions
  (`docs/lib/sources.mjs:150–181`, `:257–261`): control's settings tables because `tenant.ts` and four `ops-*`
  files import each other (the only import cycle in these ten areas [run]), and the scopes and error codes
  because no service exports them.
- The gateway answers a 404 with its list of entry points, and that list leaves out two routes the query
  service serves, `/api/v1/status/tsdb` and `/api/v1/status/cardinality`.
- No request carries an id. The app tells a person to "note the time and report it"; of the 19 log calls in these
  five Workers one names the tenant and none the request.

*Change.* (a) A `service/` package, named in AGENTS.md beside `contracts/`, with what is or should be shared: the
key check, `HttpError`, `/healthz`, the scopes, and a request id that the gateway makes, every backend logs and
every refusal carries. (b) Move `NoChange`, `Op` and `Ctx` out of `tenant.ts` to `op.ts`; the cycle is gone and docs
can import the tables. (c) Give query and ruler control's route table shape, one service at a time.
**Do not** unify the error bodies: Prometheus, Tempo, Loki, MCP and problem details are what each client expects.

*Size:* five small pull requests. *Risk:* low, except the key check: move the file as it is, in its own change.

### 7. A second PromQL grammar decides what is valid

`mcp/src/promql.ts` (713 lines: lexer, parser, types, a table of functions) gives `validate_query` its verdict
(`tools/validate.ts:77`). The engine's own answer is asked only when this parser agrees, and when the engine
refuses the text the answer still says "valid", with the note that "the query service's plan is not available"
(`:168`). Defect 4 is the result. Two more copies of PromQL exist for tests: `app/mock/promql.ts` (977 lines) and
`mcp/test/fake/promql.ts` (949), which begins "COPIED VERBATIM … keep this copy unchanged" and differs from its
original in 70 lines: mcp is tested against refusals and wording the API no longer has.

*Change.* Ask the engine first and take its verdict, as the ruler does on save; keep the local parser for what
the engine does not give (the caret, "did you mean", `rate()` on a gauge). Make `plan` refuse what the evaluator
does not implement, which mends the ruler's check as well (defect 5). Put the mock's evaluator where the app
and mcp's tests can both import it.

*Size:* about 40 lines in mcp, one check in the engine, 949 lines deleted. *Risk:* low.

### 8. The release is judged twice, by hand, and one gate is spent

`deploy()` (`deploy/release.mjs:745–763`) and `planOnly()` (`:991–1000`) each compute the same eight lists of
refusals. They agree today [read], and `plan` promises "what deploy would do". `deploy.sh` decodes JSON with
seven `node -e` lines and decides in bash that a release cannot be rolled back (`:229`), which `release.mjs
rollback` knows. The gate for "the first production release with the web app" (`release.mjs:174–253`, a script, a
record, a workflow input, an environment variable, about 120 mentions in 12 files) had its one use on
28 November (`design/DESIGN.md:58–63`). It can act again only if production goes back to a gateway without the app.

*Change.* One `judge(manifest, live, options)` that both call; `release.mjs` prints the few values bash needs;
delete the gate and rewrite D74 point 6 to say why. *Size:* about 300 lines fewer with tests, three pull
requests. *Risk:* low to medium: `release.test.mjs` and the mutant list cover the judge; try it on a stage once.

### 9. The tests earn their weight; the harness around them does not

Source and tests are about equal here (66,000 lines, and 64,000 with the mocks). The suites are readable, and
the READMEs list which mutant each one caught. Four things cost more than they give.

- **28 mutation runners, each written by hand** (18 in these areas; 60 to 180 lines each beside the list). What one
  learned the others did not. Of the 18 that run vitest, 10 do not give each run its own module cache, which AGENTS.md
  asks for since a run was judged on the previous mutant's code. Ten replace the first match without checking that it
  is the only one. `app/e2e/mutants-keys.cjs` and `mutants-monitors.cjs` exit 0 even when a mutant survives. CI runs
  one of the 28, and checks for three more that their mutants still apply.
- **Test hooks in production conditions.** The query service exports a mutable object with 20 optional members
  (`coordinator.ts:158`) and two smaller ones; 46 lines of product code read them, for example the condition that
  decides whether to prune (`coordinator.ts:1183`). Each reader must first find out whether a condition is the
  product or the test.
- **No browser suite runs in CI** (`deploy/ci/matrix.mjs:71`). That includes `app/e2e/contract.cjs`, the only test
  that holds the mock (4,100 lines) to the real API. Everything the app's suites say rests on it.
- **Tests that only the mock could pass**: it serves 8 of the ruler's 21 monitor routes and has no anomaly, SLO,
  expression or drawn "below" monitor, which is why defect 1 was not seen.

*Change.* One runner of about 150 lines that takes a list as data; the lists stay as they are. A nightly job for
the contract test, then the app's suites. Pass hooks in `Context`, absent in production. Four fixtures in the
mock. *Size:* about 1,500 lines fewer. *Risk:* low; prove the runner by comparing its verdicts with the old ones.

### 10. Comments cite reviews a reader cannot look up, and nothing formats or lints

- Comments are 34% of the bytes of query's source, 31% of deploy's, 26% of control's, 25% of the ruler's and 23%
  of the app's. Most say why, and many saved me time. But about 380 source lines name a review finding, in at least eight
  forms ("design review B3", "(M-B1)", "review round 4, n-o4", "o3"), and "(review M-1)" is one finding in
  `control/src/ratelimit.ts:236` and another in `query/src/coordinator.ts:531`. The reason is usually in the
  same sentence, so the id adds only a search. D-numbers are different: they can be looked up.
- Six doc comments sit above the wrong thing, left behind by an insertion: `coordinator.ts:979`, `ruler.ts:2051`,
  `gateway/src/index.ts:151`, `PanelView.tsx:256`, `app/mock/handler.ts:285`, `deploy/ci/matrix.mjs:14`.
- **No formatter and no linter is configured anywhere.** Six `eslint-disable … react-hooks/exhaustive-deps`
  comments switch off a rule that nothing runs, in an app with a 20-ref component. The densest code is the most
  shared: the chart's script, `design-system/tools/lib/lint.mjs` (one line of 1,711 bytes), `tools/audit.mjs`
  (127 lines over 200 bytes), the mutant lists.

*Change.* Run the React hooks rules in CI. Pick a formatter with a wide line and format each component just
before its refactoring above, in a commit of its own listed in `.git-blame-ignore-revs`. One rule for comments:
say why; cite a D-number if there is one; history belongs in git and in `design/`. Clean up a file when you
change it, not in one sweep. *Size:* one configuration, one mechanical commit per component. *Risk:* low.

## What the next features will run into

| Feature | What it meets today | Do first |
|---|---|---|
| Logs and traces views | `PromClient` and `api/errors.ts` know Prometheus' JSON envelope and milliseconds; Tempo's and Loki's refusals are plain text (`query/src/index.ts:205`) and their times nanoseconds. A view is registered in the router, the navigation, the palette, Help, `released.ts` and `serve.json` | Finding 2 (a, b); one error reader per dialect behind the same `ApiFailure` |
| Monitor editing | Types without `anomaly` and `slo`; field names in two tables; a mock that refuses create, update and backtest | Finding 3; let the mock call the ruler's own `planMonitor`, which is pure once `bareRuleId` leaves `ruler.ts` (it brings the Durable Object with it) |
| Dashboard editing | The library is ready (`dashboard/` has patch and validate, and the app imports it). `DashboardPage` has no document state and sets colours while rendering | Finding 2 for that page |
| An approval page | Control's proposal routes are complete (`routes.ts:60–67`), the app has none of it. Applying a proposal needs the "answer was lost" logic a seventh time | Finding 2 (c) |

## What can be deleted now

| What | Lines | Why it is safe |
|---|---|---|
| `ruler/contracts-proposal/rules.ts` | 1,094 | Equal to `contracts/rules.ts` but for two import paths [run: `diff`] |
| `mcp/test/fake/promql.ts` | 949 | A drifted copy of `app/mock/promql.ts` [run: `diff`] |
| `app/src/api/matrixWorker.ts` and its part of `client.ts` (`:88`, `:110–164`, `:339`) | about 120 | Nothing in the app uses it (`app/README.md:210`), and it has fallen behind the path in use, which places each series on the chart's grid as it is read |
| The first-app-release gate (finding 8) | about 300 with tests | It had its one use |
| `Hooks.dashboardStates` in `control/src/index.ts:34–48`, `:154–158` | 20 | Only a test passes it, so every dashboard's `state` is null |
| `app/src/shell/released.ts` and its test | 26 | All five views are released |
| The chart's demos in the app's bundle | 7 KB | Demo code (finding 4) |

## What I would leave alone

- **`app/src/api/matrix.ts`** (646 lines, a hand-written JSON reader). It has a measured reason, falls back to
  `JSON.parse` for anything unusual, and a property test holds the two equal.
- **`ruler/src/statemachine.ts` and `yaml.ts`.** Each does one job behind a small interface and is tested against a
  reference (a second model of the state machine, the `yaml` package). A dependency would be larger, not simpler.
- **`fromGrafana`** (`dashboard/src/grafana.ts:55`, 341 lines). Long but straight, one commented block per part of the
  document. Splitting it would spread one mapping over ten files.
- **The chart's rule functions and the numerical code in `anomaly/`.** Dense because the subject is.
- **The two phases of a release and the problem lists in `deploy/lib/`.** Read `configure.mjs` with patience
  (`generateWorker`, 190 lines, about 20 options) but do not turn it into a framework; a list of steps is enough.
- **The error bodies of each API** (finding 6), and the content of the mutant lists: they are the best record of
  which properties matter.
- **A state library for the app, or a generated API client.** Neither solves a problem found here.

## Order of work

Each step leaves every suite green and can be the last one.

1. **Defects 1 to 3, 5, 7, 10 and 11**, one pull request and one test each.
2. **Deletions**, then **the monitors contract** (finding 3; closes defects 1 and 6 for good). Contracts first, in
   their own commit.
3. **The hooks rules in CI, the formatter's configuration, the nightly contract test** (findings 9 and 10). From
   here on, later steps are checked by a machine.
4. **The `service/` package and control's cycle** (finding 6).
5. **The coordinator** (finding 1): the first three pull requests before anyone adds a leaf call for logs or traces.
6. **`shared/` and `Region` in the app** (finding 2): the two list pages, then the dashboard, a monitor, Keys, and
   Explore last. Before the first logs or traces view.
7. **The chart as a module** (finding 4), then delete the observers.
8. **The table of rule kinds** (finding 5). Before a fifth kind, not before that.
9. **mcp's verdict from the engine, one judge for the release, one mutation runner** (findings 7, 8, 9), in any order.

## How this was measured, and what was not done

- Function lengths, nesting, parameters and comment shares: a script over the TypeScript syntax tree of 533 tracked
  files (17,988 functions), measured here. Of functions over 100 lines there are 18 in `app/`, 13 in `ruler/`, 8 in
  `query/`, 6 in `dashboard/`, 5 in `deploy/`, 3 in `design-system/`, 2 each in `control/` and `docs/`, 1 in
  `anomaly/`, none in `mcp/`.
- Import cycles: a script over value imports. Repeated blocks, scopes, citations: `grep`, counts given as found.
- Defects 1 to 3: the app and its mock built in a scratch copy, in a browser at 1440 by 900. The two monitors of defect 1
  were added to the mock with the fields the ruler sends (`monitorView`). Defect 4: a script that asks the WASM engine and
  mcp's parser about the same 128 expressions (four further differences were my arguments, not theirs). Defect 5: the three
  engine calls the plan route makes, against evaluating the same twelve expressions. Defect 10: a vitest test on a copy of
  `ruler/`. Defect 11: the dialog at 1440 by 900, 1920 by 1080 and 400 by 800.
- Not done: no suite was run as a whole, no deploy was made and no stage was used, so nothing here is measured on
  Cloudflare. The design system's review images, the committed measurements and the READMEs were not reviewed.
