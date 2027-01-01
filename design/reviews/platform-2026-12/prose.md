# The repository's own text: can it be used?

Read at `main` c98a86f on 2026-12-24, as someone who had just arrived: the root README, `AGENTS.md`, `contracts/`,
`design/`, every component's README, the spikes' READMEs and the published design page. The public documentation
(`docs/pages/`) and code comments have their own reviews. Nothing but this file and the worked example beside it
([prose-example-query.md](prose-example-query.md)) was written.

The verdict and the findings are for everybody (about 14 minutes). The target, the plan and the text for `AGENTS.md` are
for whoever carries it out. The list of false statements and how the numbers were made are at the end.

## Verdict

The text is honest, careful and better evidenced than that of almost any repository I know, and it does not do what
people open it for. The 30 READMEs hold 485,000 words, 34 hours of reading. About a third says what the thing is now.
The rest is how each state was verified, what each review found and what was asked of somebody else, in the order it
happened, and nothing marks which sentence still holds: in a sample I found 73 places that say something false today,
and ten wrong test counts. Seven of the 73 are in the deploy README, which is the runbook. A newcomer is never told how
to run viz, the owner cannot get a list of what is not done, and a decision cannot be looked up by subject. The writers
did what they were told: `AGENTS.md` sends every result, mutant and disposition into the README, and asks nobody to take
anything out. Nothing here blocks a release. The remedy is to move, not to delete: one place for what is true now, one
for why, one for how we know, and a check that keeps them apart.

## What is good, and must survive

- **Decisions with their alternatives and "would change if".** D1 does it in 150 words and is the form to return to.
- **Numbers that say what they are**: measured here, measured on Cloudflare, or modelled, with the experiment that would
  settle a model.
- **Comparisons made fairly**, both sides built and tuned, and the steps that did not help written down.
- **Tests shown to have teeth**, with the mutants that survived named and explained.
- **Gaps admitted without being asked.** Nearly every row of "Known problems" in the worked example was in the old text.
- **Texts that are right already**: `engine/AGENTS.md` (34 lines), `bench/README.md`, `research/README.md`, the format
  contracts (`contracts/BATCH.md` and its neighbours); `dashboard/README.md` and `docs/README.md` once their test runs
  move out; the picture in `query/README.md`; "What now happens without anyone calling it" in `stack/README.md`; "When a
  deploy fails" in `deploy/README.md`.

**How to keep the record without making everyone read it.** Move each old README whole and unedited, with `git mv`, to
`evidence/<component>/README-until-2026-12.md`. Then nothing depends on anybody's judgement of what mattered, `git log`
still follows it, and the new README links to it. A root file `.ignore` with three lines (`evidence/`,
`design/reviews/`, `design-system/reviews/`) takes the record out of everyday searches. Tried here on a small tree: `rg`
and the agents' search tool skip what `.ignore` names; `rg --no-ignore`, `git grep`, and `rg` given the directory by
name still find it. Today a search for `OAUTH_CLIENT_KEY` returns 105 lines of prose from 20 files, and one for
`QUERY_SIGNALS` 79 lines from 25, "on in production" and "may not be turned on yet" among them.

## Findings, by what they cost

### 1. Major. Statements about production, switches and other components are false, and look like the true ones

The list is at the end. The worst are where somebody would act on them:

| Place | It says | Write instead |
|---|---|---|
| `deploy/README.md:2858`, `:2889` | what is "still needed before `INGEST_SIGNALS` and `QUERY_SIGNALS` are set in a production deployment"; "Neither is in `workers.json` or a component config" | "`INGEST_SIGNALS` is set in `stack/wrangler.jsonc` and `QUERY_SIGNALS` in `query/wrangler.jsonc`. Both are on in production. Remove them to turn the paths off; the data stays." |
| `control/README.md:1136` | "every deployment today would run OAuth without layer 1" | "The six rate limits are in `control/wrangler.jsonc`. The deploy refuses a production release without them." |
| `query/README.md:584` | "`QUERY_SIGNALS` may not be turned on yet" (line 8 says it is on in production) | delete |
| `edge/README.md:51` | `INGEST_SIGNALS` is "unset in every deployment" | "`INGEST_SIGNALS` (`traces`, `logs` or both): which of those paths answer; without it they are 404. On in production." |
| `stack/README.md:1186` | spans and logs "are never compacted (not built)" (line 1005 describes how they are) | delete |

*Why it happens.* The work is divided by component and nobody edits a neighbour's files, so an error in a neighbour's
text is written down as an error instead of being corrected: `deploy/README.md:2901` lists what is out of date in
`control/README.md`, and `query/README.md:2531` describes a wrong comment in `query/`'s own source. `app/README.md:15`
warns that everything after its first section counts "the state they describe". *Fix:* whoever makes a sentence false
corrects it in the same change, in any file; and a statement that will become false (a date, a count, "not yet") has one
home, or none.

### 2. Major. The present is a third of the text, and it comes last

By heading, the READMEs are 33% what the component is and does, 54% verification, measurement and review history, 5%
requests to other components, 8% gaps and risks. In `app/README.md` it is 18% and 69%: "What is implemented" starts at
line 2,652 of 5,046, after the third design review's fixes and then the second's; the fourth's are at 4,523. In
`query/README.md` what is known to go wrong starts at line 2,721, 1,266 lines after what is not built, with every test
run in between. Sections are named after the change that added them ("The second design review: fixes", "Merges priced
in CPU before they start (D82, 2026-11-28)") or numbered in the order they were asked for (`ruler/README.md`, parts 1 to
16), so a subject is in as many places as it had changes. *Fix:* the README form below, and `evidence/`.

### 3. Major. Nobody can say what is not done

About 115 sections in more than 30 files have a title that promises an answer ("Not implemented", "Known risks", "Needed
changes", "Contract issues"): 65,000 words, four and a half hours. Much of it is done ("Done … Was:", kept "for the
record"). What is really open is in there too, and no page brings it to the owner. Some of it, checked in the code or
configuration:

| Open | Recorded at | Who should know |
|---|---|---|
| **A design waiver lapses on 2026-12-31** unless the owner decides how a chart of 37 to 200 series is to meet its 100 ms budget. Its conditions are not all met, so it is not in effect either. (Repaired: version 10 of the chart meets the budget without it, D118c) | `design/DESIGN.md:54`, `app/README.md:3869`, two design reviews | owner, this week |
| **A fix is built and switched off.** `SHARD_REGISTRATION=logged` closes a rare silent wrong answer (a query that plans before a shard's first flush, when that shard then loses its storage, can miss rows that are safe in a file). What it waited for, edge answering such a refusal with 503, merged on 2026-11-28 and is in the code production runs. No configuration sets it, while `design/DESIGN.md:330` says "production turns this on in the release after". Check the rollback floor first ("Rollout", `shard/README.md:440`) | `shard/README.md:1482` | owner, operator |
| MCP's `query` and `validate_query` refuse TraceQL and LogQL as "not available yet"; production has answered both since December | `mcp/README.md:677` | users |
| E-mail notifications are accepted and stored, and never sent | `control/README.md:1130`, `ruler/README.md:1202` | users |
| Two retention settings (`metric_5m_days`, `metric_1h_days`) and five query limits are accepted by control and change nothing | `janitor/README.md:221`, `query/README.md:1431` | users, operator |
| Merged log files carry a token filter that no query reads | `contracts/README.md:11` | owner |
| None of the 23 operations in `ruler/openapi.json` lists 503, which the ruler can answer to every one | `ruler/README.md:1182` | users |
| Two spike Workers have no record of being deleted. S12 waits for the owner's test on a phone, or the decision not to make it; S14 was to go once the gateway served the app, which it does. I did not look in the account | `spikes/s12-reload-on-a-phone/README.md:99`, `spikes/s14-app-preview/README.md:68` | owner |

*Fix:* two tables in every README, "Not built" and "Known problems", each row saying who notices; and one page,
`STATUS.md`, that a script fills from them.

*Half done* (D143, January 2027): `STATUS.md` is there, written by hand, and `e2e/test/findings.test.mjs` holds it to the blockers and majors of this
review that are open. The READMEs do not have the two tables yet.

### 4. Major. Requests to other components are kept where the other component will not look

About 40 sections, more than 20,000 words, tell somebody else what to change, often with the code to paste
(`shard/README.md` has 193 lines of it, `ruler/README.md:2176` forty). They stay after the work is done: at
`query/README.md:2511` four of the five items are, and `edge/README.md:1203` says its first five are resolved and then
gives "the original list". *Fix:* a request is a row in the "Not built" table of the component that would do the work
(what, who asked, why). Whoever builds it deletes the row. A gap in a contract is a row under "Open questions" in
`contracts/README.md`.

### 5. Major. A decision cannot be looked up

`design/DECISIONS.md` is one file of 6,784 lines, 104 entries in the order they were made, with no index by subject and
no field that says whether an entry is still in force. The 20 longest hold more than half of the words; D70 alone is
7,200 words and its title 540 characters. To learn what was decided about retention: one title has the word (D89), and
13 entries mention it (27,000 words). About e-mail there is no entry, and about rollups no title, though ten places say
they are not built. *Fix:* one file per decision with a status line, at most 500 words, and `DECISIONS.md` as the index.
Titles as in this example:

| Now | Then |
|---|---|
| "D70. OAuth is rate-limited in two layers: Cloudflare's Rate Limiting binding before any object, counting each presented credential and then its tenant (a fuse near one object's capacity), a wider key only while …" (90 words) | "D70. OAuth is rate-limited in two layers: before any object, then per grant" |
| "D61. Registration before writes: a shard accepts a new stream only once its registration is LOGGED, derived by the ledger …" (36 words) | "D61. A shard accepts a new stream only after the ledger has logged it" |

### 6. Major. `DESIGN.md` starts with a diary, and only sometimes says what is unbuilt

The first sentence that says what viz is comes at line 67, after 800 words of dates, pull requests and run numbers. "Not
built" stands in 14 places, and not where it matters most: the inventory in §3.1 lists `Scraper`, `LiveTail` and a
"Heavy worker" Container beside parts that exist, §4.4 describes scraping and adapters as if they ran, and §8 names Hono
and Arrow IPC. None of these is in the code. §6.4 opens with 70 lines on how it came to be, and §13 keeps risks that are
closed. *Fix:* begin at line 65; use the present tense only for what exists; put the rest in one section, "Designed, not
built". The status moves to `STATUS.md` and the story to `evidence/design/`.

**Repaired** (D143, January 2027): the document begins with what viz is, §14 holds what is designed and not built, the words are explained in §15, and the
story is in `design/HISTORY.md`.

### 7. Major. A newcomer cannot run or change anything from the root README, and the written setup fails

The root README has no picture, no command and no hint that the whole platform runs on one machine without an account
(`node app/real/stack.mjs start`, documented only at `app/README.md:150` and `:2860`). It lists pull ingest, external
adapters and agentic monitors as goals without saying that none is built, leaves LogQL out of its first sentence, and
its map omits `docs/`. The components' own commands do not work from a clean checkout in seven places, because only
`deploy/ci/matrix.mjs` knows what else must be there:

| Component | Its README says | Also needed |
|---|---|---|
| `query/` | build two engines, `npm install`, make the fixtures | `npm install` in `edge/`: the fixture generator imports `esbuild` from there |
| `shard/` | `npm install`, run the tests | the build of `engine/wasm`: four test files import its module |
| `flush/`, `compact/`, `stack/`, `engine/wasm/` | build the engine, `npm install`, run the tests | `npm install` in `bench/`: the tests read Parquet back with `bench/node_modules/hyparquet` |
| `docs/` | `npm test` | `npm install` in `mcp/`: the tests ask the MCP server for its tools |

Run here in a clean copy, the fixture step of `query/` stops with `ERR_MODULE_NOT_FOUND: Cannot find package 'esbuild'`.
The others were found by reading: each missing file is git-ignored, absent from a clean checkout, and made by none of
the README's commands.

*Fix:* the run block of every README is followed once from a clean checkout before it is merged, and the root README
becomes the way in. A draft of its top (the commands are `app/README.md`'s and `deploy/ci/matrix.mjs`'s; I have not run
them as one):

````markdown
# viz

Metrics, traces and logs on Cloudflare, for many tenants. Workers and Durable Objects take the data in, R2 keeps it as
Parquet and Iceberg tables, and it is queried with PromQL, TraceQL and LogQL over the HTTP APIs of Prometheus, Tempo and
Loki. People use the web app, agents use MCP. It runs at https://viz.bitcru.sh; the user documentation is at /docs there.

    senders ─► gateway ─► edge ─► shard ─► flush ─► Parquet on R2 ─► publisher ─► Iceberg tables
                                    │ newest rows         │ the rest; the ledger says which files count
                                    └──────────┬──────────┘
    app, Grafana, agents ─► gateway ─► query ◄─┘      ruler (monitors), control (tenants, keys), mcp (agents)

**What state it is in:** [STATUS.md](STATUS.md). Not built: pull ingest, external adapters, agentic monitors.

## Run all of it on your machine

Needs Node 22 and Rust with the `wasm32-unknown-unknown` target. No Cloudflare account.

    (cd engine/wasm && ./build.sh) && (cd engine/wasm-query && ./build.sh)
    (cd query && npm install) && (cd app && npm install && npm run build)
    node app/real/stack.mjs start && node app/real/stack.mjs seed      # ingest, query and control, with data
    cd app && VIZ_API_TARGET=http://127.0.0.1:8851 npx vite preview    # sign in with a key from app/real/.wrangler/keys.json

## Change something

Read `AGENTS.md` (the rules) and the README of the component: each has "Run and test", "Rules you must not break" and "Not
built". `design/DESIGN.md` is the architecture; `design/DECISIONS.md` says why.
````

**Repaired** (D143, January 2027): the root README runs viz on one machine, with no Cloudflare account, and each of its commands was followed in a fresh clone. What a component's
tests need is installed and built by one command, `node deploy/ci/component.mjs <component> --setup`, which takes it from CI's own list; the seven READMEs name it.

### 8. Major. Some evidence cannot be repeated by anybody

Measurements and mutant runs are credited to scripts that exist only in somebody's scratch area: `mem-signals.mjs`,
`qe/r3/*.mjs`, `search-hull*.mjs`, `rust-mutants.py` (`query/README.md:1042` to `:1857`), `swrite-mutants.py`,
`swrite-mutants2.py`, `d82-mutants.py` (`shard/README.md:370`, `flush/README.md:550`, `compact/README.md:355`),
`retention-replace.mjs`, `pool-underscore.mjs` (`control/README.md:2079`), `retention-signal-field.mjs`
(`janitor/README.md:253`). None is in the repository. *Fix:* the script that made a number is committed with the number.
A mutant is an entry in the component's mutant tool; every component of the data path has one (`compact/`'s mutants are
in `stack/scripts/mutants.mjs`).

### Minor

| What | Where | What to do |
|---|---|---|
| **Counts are wrong as soon as they are written.** 10 of the 18 test counts beside a run command differ from CI on this commit (`control/` says 222, CI runs 409; `edge/` 62 and 172); `query/README.md` holds 35 different "N tests" | run blocks, "Verification" | write no count that a tool prints |
| **Words that point to something the reader does not have.** In the root, `design/`, `contracts/` and component files: about 2,500 review finding ids ("the third review's N3-2"), 1,090 dates, 430 commit hashes and run numbers. "R2" is Cloudflare's store, round 2 of a review ("R2-M1") and a variant of the protocol model | everywhere; densest in `design/REVIEW.md` and `contracts/README.md` (35 per 1,000 words, decisions included) | give the reason in words; cite a decision by number and name |
| **Sentences that need a second reading**, because they carry their own history. Examples below | everywhere | say what is true, then stop |
| A contract that calls itself "PROPOSED" and says it is "meant to move to `contracts/rules.ts`", in `contracts/rules.ts`; "PROPOSED ADDITION" over tombstones, long in use | `contracts/rules.ts:2`, `contracts/ledger.ts:366` | correct both headers (the code review proposes to merge the later version of the first). **Done** |
| 24 of the 701 references to a quoted section match nothing, 144 more name a bold phrase that is no heading | e.g. `docs/lib/hooks.mjs` to "How the sources are read" | the check below |
| Lists numbered 1, 2, 15, 16, 10, 11, 3 … and 1–10, 12, 11, 9, 10 | contract issues of `publisher/` and `query/` | rows in tables, no numbers |
| `design/REVIEW.md` holds four whole reviews of December among its summaries | from line 187 | move them to `design/reviews/`; keep an index. **Done** |
| The published design page says "#1 to #25" are merged (it is #34) and "14 tools" (16), and opens with "Read this first", 800 words of pull requests and run numbers | `design/artifact/viz-design.html:94`, `:105`, `:197` | an illustrated introduction without a status. **Done** |
| "First release with the web app? … Delete this paragraph once production serves the app", with four boxes to tick. It does | `.github/pull_request_template.md` | delete. **Done** |
| **Not written anywhere**: what the words mean (tail, lake, watermark, slot, cell, incarnation), and what to look at when production misbehaves without a deploy (only "When a deploy fails" exists) | – | a glossary in `DESIGN.md`, linked from `contracts/README.md`, where the data-path review asks for one too (its ten words, "segment" and "logged" among them): one list, not two; a section in `deploy/RUNBOOK.md`. **Done**: `DESIGN.md` §15, and `deploy/RUNNING.md` |
| No index of the 21 spikes; S5 and S9 each name two things | `spikes/`, `design/VERIFICATION.md:77` | `spikes/README.md`: number, question, answer, date, still deployed? **Done**, and a test wants a row for each |
| Comments that describe an earlier state: "that wiring has never been deployed", "side of stage 2 … lands", "returns 10" (it is 12), a route list without three of the routes | `query/wrangler.jsonc:5`, `query/src/config.ts:23`, `engine/wasm-query/src/lib.rs:87`, `query/src/index.ts:1` | correct with the README. **Done** |
| "Grafana's Prometheus data source, can read from it": no run of that data source is recorded; Tempo's and Loki's were run (S17) | `docs/pages/10-getting-started.md:37` | run it once, or say less |

Three sentences, before and after:

> `contracts/README.md`, on the shard: "The shard's RPC surface (already implemented). Since D61 also the `registering`
> backpressure scope, `ensureStream`, and a tail read that names a fresh stream after a loss; since stage 2 a tail filter by
> signal …; since D72 …; since D77 …; since D85 …" (130 words)
> **After:** "What a shard answers: append (with a reservation), seal, tail read, and every reason to refuse. `BATCH.md` says how each behaves."

> `query/README.md:33`: "Which signal a shard holds (by name), the header check of every tail batch, and the shard signal filter
> coded against (off until it lands)"
> **After:** "Which signal a shard holds, and the check that a tail read got only that signal"

> `edge/README.md:458` and `shard/README.md:539`, a heading: "Ingest byte rate of spans and logs (D85, 2026-12-05; revised after its
> review and both re-checks the same day)"
> **After:** "How fast a tenant may send spans and logs"

**Nit.** Bold phrases at the start of a paragraph do the work of headings and cannot be linked to.

## Four readers, and where each got lost

| Reader and question | The path today | With the target |
|---|---|---|
| **Newcomer**: what is it, how do the parts fit, how do I run and change one? | README (3 min) → `AGENTS.md` (8 min, which assumes the architecture) → `DESIGN.md` (72 min; what viz is at line 67, the picture at 105) → `DECISIONS.md` (6.7 h). How to run it: not found on this path; found later in `app/README.md` | README 5 min, running after the builds; `DESIGN.md` 35 min |
| **Fixing a bug in `query/`**: how does it work, how do I test it, what is known? | A good picture and a file table at once; the fourth command, line 64, fails. How it works is lines 155–1453, with reviews and measurements in between; known problems at 2,721. For the flag, for reading by row group and for searches in waves I had to open the code to learn which of two statements was true | the worked example: 12 min for the README, 11 for the page on the read path |
| **Owner**: what is not done, and what did we decide about X? | 115 sections; no index of decisions by subject | `STATUS.md`, 8 min; the index, one minute |
| **Agent with limited context** | `AGENTS.md` 3,000 tokens, `DESIGN.md` 25,000, `query/README.md` 63,000, `DECISIONS.md` 144,000 (bytes ÷ 4). By heading, 58% of that README is history | `AGENTS.md`, one README and one page: about 11,000 |

## The target

From well-documented projects I know (from memory, not looked up): one short page on the architecture that says what is
where and what must not be broken, and changes rarely (rust-analyzer); numbered decisions, one file each, with a status
and an index (architecture decision records, Rust's RFCs); how the thing is tested told apart from what it does
(SQLite); instructions, reference and explanation kept apart, here only as far as README, pages and runbook. Not taken:
a site generated from internal documents, a wiki, documentation of every function. This repository is read as files, by
people and by agents.

| File | For | Budget |
|---|---|---|
| `README.md` | what viz is, a picture, run it, where to go next | 120 lines |
| `STATUS.md` (new) | the owner: what runs, what is built and off, what waits for a decision (by hand); what is not built and known to go wrong (generated) | 200 |
| `AGENTS.md` | rules only | 200 |
| `design/DESIGN.md` | how the parts work together, as built; one section of what is designed and not built; the glossary | 600 |
| `design/DECISIONS.md` | the index of decisions: number, title, status, subject, components | one line each |
| `design/decisions/D070-oauth-rate-limits.md` … (new) | one decision each | 500 words |
| `design/VERIFICATION.md` | the invariants, the kinds of test, what is still assumed | 120 |
| `design/UPGRADES.md`, `contracts/COMPATIBILITY.md` | how a release moves; the rules for formats | 150; as it is |
| `design/REVIEW.md` | the index of reviews: subject, date, verdict, what is still open | 120 |
| `contracts/README.md` | one sentence a contract, and "Open questions" | 40 |
| `<component>/README.md` | the form below | 150; 200 or 250 for the largest (table below) |
| `<component>/<SUBJECT>.md` | a page for someone changing that part; three at most | 250 |
| `evidence/<component>/<date>-<subject>.md` (new) | how we know: runs, measurements, mutants, reviews' dispositions. Dated, written once, not edited later | none |
| `spikes/README.md` (new), `spikes/<name>/README.md` | the index; the experiments, as they are | 40; none |

**Where verification history goes.** The run and its numbers: `evidence/`, starting with what was asked, at which
commit, and the command that repeats it. The mutant and the test that catches it: the mutant tool. The property that is
protected: a row in "Rules you must not break". A number that explains a choice: beside the choice, with its kind.
Everything else: nowhere. `evidence/` stands at the top and not inside each component, so that a listing, a copy or a
search of a component shows only the present.

### The owner's page

````markdown
# Where viz stands                          <!-- the first three tables by hand, at each release; the rest generated -->

## Running in production                    | What | Since | How we would notice that it stopped |
## Built, and switched off                  | What | Why | What turns it on |
## Waiting for a decision                   | What | By when | Where the facts are |

<!-- BEGIN GENERATED: node deploy/ci/prose.mjs status -->
## Not built, and somebody notices          | What | What happens instead | Component |
## Known to go wrong, and somebody notices  | What goes wrong | When | Component |
<!-- END GENERATED -->
````

"Somebody" is a user or an operator: rows that only a developer would notice stay in the component.

### A component's README

````markdown
# <Name>

<What it is, who calls it, whether production runs it. Three sentences.> <A picture if data passes more than two parts.>
Words used here: <only those this page needs; the rest are in DESIGN.md's glossary.>

## Run and test             commands that work from a clean checkout, each with what it is for; no counts
## How it works             numbered steps in the order they happen, and why where the order matters; 60 lines, then a page
## The API                  paths or functions, what they answer, errors, settings
## Limits                   what is bounded, the value, the setting's name
## Where things are         | Place | What it holds |                                  at most 15 rows
## Rules you must not break | Rule | What goes wrong otherwise | Test |
## Not built                | What | What happens instead | Who notices |              user, operator or developer
## Known problems           | What goes wrong | When | Who notices |
## Evidence                 the few numbers that matter, each with its kind and date; links to evidence/, spikes, decisions
````

A section that does not apply is left out, except the last three: "Nothing known" is an answer.

### A decision

````markdown
# D61. A shard accepts a new stream only after the ledger has logged it

Status: in force · <date> · shard, ledger, edge · losing a shard      (or: proposed; or: replaced by D…)

**Decision.** What is done. At most 120 words.
**Alternatives.** One line each: what, and why not.
**Why.** At most 150 words. Every number says measured here, measured on Cloudflare, or modelled.
**Cost.** What it makes slower, harder or impossible.
**Would change if.** What would have to become true.
**Evidence.** Links to evidence/, a spike, a review.
````

A decision that is replaced keeps its file; its status becomes "replaced by D…". Whether it is built, and whether it is
switched on, changes, so that stands in the README and in `STATUS.md`, not here.

### The check

`deploy/ci/prose.mjs`, without packages, in CI on every pull request:

- **Length** against the budgets above. **A list of files not yet converted**, each with its length today, which may
  only go down. So the growth stops on the day the check is merged, before anything is rewritten: whoever adds a run to
  an old README moves as much out of it.
- **Form**: the required headings, in order; paths and quoted sections that exist.
- **In present-tense files, none of**: a date outside a "measured …" statement, review ids, struck-through text, "Was:",
  "not edited here", counts of tests or mutants, commit hashes, "scratch area", "load average".
- `prose.mjs status` writes the generated half of `STATUS.md` from the tables, as `spec/fill-readme.mjs` does for
  `spec/`.

I tried the third rule as a throwaway script. It marks 273 lines of `query/README.md`, 261 of `control/`'s and 2 of the
worked example (measurement dates whose sentence runs over two lines, which a real check must join).

## Every README, from what to what

Targets are lines; the old line numbers say where to look. `README-until-2026-12.md` in `evidence/<component>/` holds
each old file whole, so "drop" loses nothing.

| README | Now: lines, words | Target | Pages beside it | What moves, and what to watch for (old lines) |
|---|---:|---:|---|---|
| `app` | 5,046, 81,329 | 250 | `VIEWS.md` 250 (what each view does and why), `LOCAL.md` 120 (the mock, the real stack, ports) | The review diaries (1231–1994, 4523–5046), "Verification" (3175), "Earlier changes" (3933): evidence. "Keys in Settings" (446–1230): 60 lines of it to `VIEWS.md`. "Known issues" (3847) and the speed table (26): Known problems. "Needed changes in query/" (2932): rows in `query/` |
| `deploy` | 3,301, 51,631 | 250 | `RUNBOOK.md` 250 (a failed deploy, rolling back, a stage, hostnames, one-time setup, secrets), `RELEASES.md` 250 (upload, promote, record, floors, migrations) | "How it was verified" and three trials (1663–2824), "The first release …" (1490), "The signals switch" (1582): evidence. "Needed changes" (2851): rows. `deploy/test/workflow.test.mjs` reads two of its texts and `deploy/release.mjs` prints eight of its section names (249, 767, 840): change them in the same commit |
| `query` | 2,861, 42,545 | 236 | `READ-PATH.md` 228, `SIGNALS.md` 157, `CARDINALITY.md` 250 (now 362) | Done in the worked example, with a row for each old section |
| `control` | 2,837, 39,062 | 250 | `OAUTH.md` 250 (clients, grants, tokens, the consent page, rate limits) | "Verification" (1170–2414): evidence. "Needed changes" (2638): rows. What the OpenAPI file already says: drop |
| `ruler` | 2,471, 38,404 | 250 | `RULES.md` 250 (evaluation, missing data, anomaly and burn-rate rules, warm-up, backtests, health) | "Verification" (1272–2080): evidence. The sixteen parts "in order": by subject. The deviations from Prometheus and Alertmanager (2081–2117) stay |
| `publisher` | 1,838, 30,211 | 200 | `PUBLISHING.md` 150 (the steps of a publish; what a crash after each leaves) | 646–1545: evidence. Needed changes 1 to 3: done, drop. The frozen old release `test/n1/` is not "the release in production" |
| `shard` | 1,794, 24,748 | 200 | `LIMITS.md` 150 (reservations, byte rate, active series) | 828–1448 and three lists of mutants (368–439): evidence. "Needed changes elsewhere" (1602–1794): applied, drop. The rollout's second half: Not built, and `STATUS.md` |
| `edge` | 1,323, 17,233 | 200 | – | 580–1138: evidence. Four sections named after changes (267–547): one table, "What is refused, and when" |
| `mcp` | 1,267, 15,406 | 200 | – | "One example call and result per tool" (126–483): generated in `docs/` already, link. 694–1140: evidence |
| `spec` | 1,246, 24,289 | 120 | – | A dated study of commit 6488856: whole to evidence, tables included (`fill-readme.mjs` writes to it: move its target). The README says what is modelled, how to run it, which findings are open |
| `stack` | 1,217, 17,297 | 150 | – | 347–1129: evidence. The table of what happens by itself (46) stays |
| `engine/query` | 952, 11,076 | 200 | – | 336–812: evidence. Contract issues: `contracts/README.md` |
| `anomaly` | 854, 12,152 | 150 | – | The two benchmarks (350–764): evidence; their result, three lines. The amendment headed "not applied" was applied |
| `engine/storage` | 674, 8,274 | 150 | – | 153–584: evidence. 11 of 12 contract issues are settled: drop |
| `engine/traceql` | 662, 8,688 | 150 | – | 172–570: evidence. What it does not do stays |
| `flush` | 624, 7,947 | 150 | – | 300–592: evidence |
| `ledger` | 622, 7,904 | 200 | – | 268–350, 397–477: evidence. "Rebuild: what it guarantees", the precedence and the tombstone tables stay |
| `engine/logql` | 557, 6,707 | 150 | – | 175–477: evidence. "Differences from Loki" stays |
| `engine/wasm-query` | 452, 6,320 | 150 | – | 248–406: evidence. The table of calls is in `src/lib.rs`: link |
| `compact` | 447, 6,113 | 150 | – | 272–388: evidence; its mutants are in `stack/scripts/mutants.mjs` already |
| `janitor` | 400, 5,494 | 150 | – | 242–360: evidence |
| `engine/promql` | 393, 3,763 | 120 | – | 134–316: evidence. The deviations from Prometheus stay |
| `dashboard` | 277, 3,120 | 150 | – | 171–220: evidence. "Design choices worth a second opinion" (226): decisions |
| `docs` | 232, 3,139 | 150 | – | 135–195: evidence |
| `engine/wasm` | 232, 2,698 | 100 | – | 113–211: evidence |
| `engine/goregex` | 210, 2,492 | 80 | – | 69–188: evidence |
| `design-system` | 166, 3,588 | 120 | – | "Review history" (87–133): an index in `reviews/` |
| `bench` | 138, 1,301 | 138 | – | Stays: a dated comparison, and the model for others |
| `research` | 46, 549 | 46 | – | Stays |
| `contracts` | 30, 1,092 | 40 | – | One sentence a contract (450 words); "Open questions" added |
| **All 30** | **33,169, 484,572** | **4,850** | **2,305** | |

The small READMEs of tools and fixtures (15 to 116 lines) are right as they are. `design-system/proposals/density/` (526
lines) needs only a status line on top. The spikes' READMEs are evidence and stay, except those of S12 and S14, which
wait for a deletion.

## The worked example

[prose-example-query.md](prose-example-query.md) is `query/README.md` rewritten to the form, with the two pages beside
it and a table that says where each old section went. 42,545 words became 7,225 in three files, of which a newcomer
reads one of 2,852. What writing it showed:

- **The old text could not be trusted as a source.** I wrote from the code and looked in the old text for reasons. The
  old table of response headers lacked 8 of 40; the new one is complete because it was made from `COST_HEADERS`.
- **The gaps become readable.** "Not built" and "Known problems" are 25 rows, each saying who notices, against 263 lines
  in two places, five entries of which were built already.
- **Requests vanish when each is checked.** Of a dozen to other components, four remain.
- **No care is lost.** Every number kept its kind, and the survivors, the runs and the reviews are in the evidence file.

## The plan

**Step 0, one person, first.** Everything else depends on it, and it stops the growth on its own.
1. The changes to `AGENTS.md` and the pull request template (below); the two forms in `design/templates/`.
2. `evidence/` and `.ignore`; `deploy/ci/prose.mjs` with the list of unconverted files at today's length, in CI.
3. The root README, checked from a clean checkout; `STATUS.md` with its hand-written half (the table under finding 3 is
   a start).
4. The false statements listed at the end, corrected in place, `deploy/README.md` first: an incident will not wait for
   the rewrites.

**Step 1, in parallel, one component each.** `deploy` first, because it is the runbook; then `query` (nearly done),
`control`, `edge`, `ruler`, `app`; then the rest in any order. `app`, `deploy`, `control` and `ruler` are a whole task
each; `publisher`, `shard`, `edge`, `mcp`, `spec`, `stack` and `engine/query` half of one; three of the others make one.
No two people edit the same file: a row for a neighbour whose README is not rewritten yet goes to whoever writes it.
**Branches in flight** add to the old files, so merge them first, or let their authors do the rewrite.

1. **Move first, alone.** `git mv <c>/README.md evidence/<c>/README-until-2026-12.md` in a commit of its own, not a
   letter changed.
2. **Write from the code.** Each statement is checked in the source, a test or the configuration, or carries the kind of
   evidence it rests on. What you cannot check, say so or leave out.
3. **Account for every old heading** in a table in the pull request: where it went, or that it was done, false or
   history.
4. **Run each command** in the new text, in order, from a clean checkout.
5. **Do not fix code on the way.** A stale comment is corrected; a defect becomes a row in "Known problems".
6. **Follow the references in.** The source names a README or a design file 572 times. `prose.mjs refs <component>`
   lists the places and the headings they quote; correct them, or keep the heading.
7. **Same words.** Lake, tail, watermark, leaf, segment, slot, cell mean what `DESIGN.md`'s glossary says.
8. **Take the component off the list** of unconverted files. That is what "done" means.
9. **A second person, who has not read the old file, answers from the new one alone:** what does it do and who calls it;
   how do I run one test; where would I change X; what must I not break; what is known to go wrong. What they cannot
   answer is missing.

**Step 2, one person, after step 1.** `DESIGN.md` from line 65, with the glossary; the decisions split by a script, the
20 longest shortened by hand, the rest under the shrinking list; the indexes of reviews and spikes; `UPGRADES.md` and
`VERIFICATION.md`; the published design page; `SELF-MONITORING.md` to `design/proposals/`, which is what it is.

**Merging.** Every push to `main` deploys production and `deploy.yml` has no path filter. So collect all of this on one
branch and merge it once, on a day when a deploy is welcome. Do not exclude `*.md` from the deploy instead:
`docs/pages/*.md` is served.

## What `AGENTS.md` needs, so that it does not grow back

It is good and short: 190 lines, mostly rules with their reason. Five of its rules made the growth, and one is missing.

| Now | Then |
|---|---|
| Opening: "Facts that change (test counts, costs, what is finished) belong in each component's README and in `design/`, not here." | "Every fact has one home: see "Where things are written"." |
| Changing things 1: "record it under a "Contract issues" heading in that component's README" | "add a row to "Open questions" in `contracts/README.md`" |
| Changing things 2: an entry in `design/DECISIONS.md`; "rewrite the entry and say that it replaces an earlier one" | "a file in `design/decisions/` from the template, at most 500 words, and a line in the index. A decision that is replaced keeps its file, marked "replaced by D…"" |
| Changing things 4: a README with "how it was verified (commands and results), known risks" | "in the form of `design/templates/component-readme.md`. The commands stand there; results go to `evidence/`" |
| Evidence: "Record the tuning steps"; "list the mutants and which test caught each in the README" | "Record the tuning steps in the evidence file"; "keep each mutant, with the test that catches it, in the component's mutant tool. A survivor that somebody could meet is a row in "Known problems"" |

The copy of `AGENTS.md` on the working branch has nine more lines, on Vitest's module cache, that are not on `main`. If
they come, two are enough: "In a worktree whose `node_modules` is a symlink, give every run used as evidence a new
module cache (`--fsModuleCachePath <new directory>`): the default one can serve another tree's files, or the previous
mutant's."

A new section, before "Changing things":

```markdown
## Where things are written

| Question | Home | How |
|---|---|---|
| What is it, how does it work, how do I run it? | the component's `README.md` and its pages, `contracts/`, `design/DESIGN.md` | true of this commit, present tense |
| Why is it so? | `design/decisions/`, index in `design/DECISIONS.md` | one file a decision |
| How do we know? | `evidence/<component>/<date>-<subject>.md`, `spikes/`, `design/reviews/` | dated, written once |
| What is missing or wrong? | "Not built" and "Known problems" in the README of the component that would change | one row, deleted when it no longer holds |
| What state is viz in? | `STATUS.md`; its lists are generated from those rows | |

- **Whoever makes a sentence false corrects it in the same change**, in any component's text. Prose has no owner.
- **Need something from another component and may not change it?** Add a row to its "Not built" table: what, who asks, why.
  Whoever builds it deletes the row.
- **Do not write what a tool prints**: numbers of tests or mutants, "last run", sizes, hashes.
- **Write for someone who was not here.** No review ids, no "was", no "since"; the reason in words. A decision is cited by number and
  name. A date appears only with a measurement. The same holds for comments.
- **Evidence can be repeated.** The script that made a number is committed with it; a scratch area is not a source.
- `node deploy/ci/prose.mjs` checks lengths, form, references and these words. `evidence/` and past reviews are left out of
  searches (`.ignore`); use `git grep` or `rg --no-ignore` to look there.
```

The pull request template loses the paragraph on the first release with the web app, and gains one line: "Which
sentence, in any README, did this make false?"

## Statements that are false today

A sample, not a census: I looked where a switch, a release, a count or a neighbour is mentioned, so whoever rewrites a
file should expect more. "In production" means in the configuration or code that the deploy of c98a86f released on
2026-12-10.

| What the text says | Where | In fact |
|---|---|---|
| `INGEST_SIGNALS` and `QUERY_SIGNALS` are off, unset, not to be turned on, or in a pull request not yet deployed | `deploy/README.md:1584`, `:2858`, `:2889`; `edge/README.md:51`; `query/README.md:33`, `:584`, `:793`, `:1457` | both are set, for traces and logs: `stack/wrangler.jsonc:58`, `query/wrangler.jsonc:39` |
| This was never deployed, or only on a stage since destroyed | `query/README.md:42`, `:1562`, `:2844`; `ruler/README.md:1268`; `mcp/README.md:692`; `engine/wasm-query/README.md:246`; `app/README.md:3172`; `deploy/README.md:2991`, `:3000` | production runs each of them |
| No Grafana, Tempo or Loki client was pointed at viz | `deploy/README.md:2891`; `query/README.md:1222`, `:2778` | Grafana 12.3 was, on a stage (`spikes/s17-signals-volume/`) |
| The deploy does not create OAuth's rate limits; without them it does not stop | `control/README.md:856`, `:1136`; `mcp/README.md:1191` | `control/wrangler.jsonc:19`; `deploy/configure.mjs` refuses a production release without them |
| The deploy still has to set `OAUTH_CLIENT_KEY` | `mcp/README.md:669`, `:1244` | it generates it (`deploy/lib/secrets.mjs`) |
| Spans and logs are never compacted | `stack/README.md:1186`; `janitor/README.md:223` | they are (`compact/src/compact.ts:57`) |
| The publisher reads spans and logs without publishing them | `edge/README.md:560`, `:1291` | it publishes them (`publisher/src/iceberg.ts`) |
| `query/` sorts files itself, with `byPrecedence` | `stack/README.md:524`, `:1192`; `query/README.md:2827` | removed; it keeps the ledger's order |
| The gateway must route `/api/echo` first | `query/README.md:1230` | it does (`deploy/gateway/src/index.ts:133`) |
| An engine that cannot start is reported as a storage outage | `deploy/README.md:2969` | 500 `internal` (`query/src/index.ts:470`) |
| Not built: reading by row group, the spans of a search in waves, joined reads of bloom filters | `query/README.md:1495`, `:1468`, `:1471` | all built (`query/src/coordinator.ts:1158`, `query/src/signals.ts`) |
| No builder of the token filter; bloom filters for trace ids not used | `engine/wasm-query/README.md:228`, `:230`; `engine/traceql/README.md:583` | `engine/storage/src/tokens.rs:117`; `engine/wasm-query/src/sigfiles.rs:176` |
| 14 MCP tools | `mcp/README.md:657`, `:830`; `design/DESIGN.md:925`; `design/artifact/viz-design.html:197` | 16 (`mcp/src/registry.ts:20`) |
| The app has only Explore, or does not list dashboards and monitors | `mcp/README.md:685`; `app/README.md:267`, `:2773` | it lists all five views (`app/src/shell/released.ts`) |
| `backtest_monitor` is not made | `ruler/README.md:2145` | `mcp/src/tools/backtest.ts` |
| Releases do not record format versions, so a bad rollback cannot be refused | `ruler/README.md:1230`, `:2338` | they do (`deploy/release.mjs:44`) |
| `edge/` does not answer every failure with a refusal word | `ruler/README.md:2176` | it does (`edge/src/recorded.ts:126`) |
| `contracts-proposal/rules.ts` is identical to the contract, "checked with `diff`" | `ruler/README.md:31` | they differ in two imports |
| `contracts/rules.ts` imports a path outside the repository | `mcp/README.md:1235` | it imports `./engine` |
| `contracts/rules.ts` and the tombstones are proposals | `contracts/rules.ts:2`; `contracts/ledger.ts:366`; `janitor/README.md:5` | adopted and in use |
| Two shard names can give one object key | `janitor/README.md:363`; `flush/README.md:598` | not since shard names may hold no `_` (`contracts/ledger.ts:127`) |
| `test/n1/` is "the release in production" | `publisher/README.md:20`, `:25` | it is that of pull request #8; production runs #34 |
| The automatic write path has had no adversarial review | `stack/README.md:1165` | `design/reviews/write-path-completion.md` |
| The amendment to the anomaly default is "not applied" | `anomaly/README.md:720` | applied, as line 722 says |
| The app is on version 4 of the design system | `design-system/README.md:138` | version 9 (`app/README.md:74`) |
| `src/app.css` is 40 lines | `app/README.md:89` | 61 |
| There are a `Scraper`, a `LiveTail` and a heavy worker; Hono; Arrow IPC; ABI 10 | `design/DESIGN.md:134`, `:138`, `:140`, `:943`, `:947`, `:666`, `:699` | none in the code; the ABI is 12 (`engine/wasm-query/src/lib.rs:121`) |
| Pull requests "#1 to #25" are merged | `design/artifact/viz-design.html:94`, `:188` | #34 |
| Counts of tests beside the run command | `compact`, `control`, `edge`, `janitor`, `ledger`, `mcp`, `query`, `shard`, `stack`, `engine/query` | they say 43, 222, 62, 25, 106, 225, 163, 120, 50, 55; CI on this commit ran 44, 409, 172, 34, 120, 250, 218, 185, 60, 60 |

## How this was done, and what was not

- **Read** in full or in long parts: the root files, `DESIGN.md`, every component's README, the contracts' README. In
  parts: `DECISIONS.md` (all titles, some entries), `REVIEW.md`, `UPGRADES.md`, `VERIFICATION.md`, the spikes' READMEs.
  Not read: the 94 review files, whose text is evidence.
- **Counts** are `wc` in the C locale, on c98a86f. Reading time is modelled at 238 words a minute. The shares of
  present, evidence, requests and gaps come from sorting sections by their heading; the count of review ids from a
  pattern. Both are approximate.
- **Test counts** were compared with the logs of the deploy workflow's run for this commit (48490843292, 2026-12-10).
- **From a clean checkout** (a `git archive` of this commit) I ran `query/`'s fixture step only. The jobs that would
  have run the tests of `shard/`, `flush/` and `docs/` the same way were still queued on this shared machine when I
  finished.
- **Not done.** The platform was not started locally, so the commands in the draft of the root README are unproved as a
  sequence. I did not look in the Cloudflare account. `prose.mjs` is a specification; only its word rules were tried.
