# Public docs (2026-12-10)

The owner: "How can I make sure that the website is immediately mappable and obvious for agents that might want to access its
MCP? I would love it if we could include a robust documentation section that is public, not only about the API, but also the
MCP." Decision D98; what is served and how it is generated is in `docs/README.md`.

**Who is looking, and what are they trying to do.** Two readers. A person who has been given the address and has no key yet:
they want to know what viz is, how to send it data and how to connect an agent, and to copy a command that works. An agent
given only `https://viz.bitcru.sh`: it wants the MCP endpoint, how to authenticate, which scopes to ask for and what each tool
takes, without running script and without guessing. The second reader is served by the Markdown twins, `/llms.txt` and the
headers; these images are for the first.

**Review status: approved (review 3, 2026-12-10, at `6aeffed`).** Review 1 (`review-1.md`, an independent
reviewer who did not write the change) rejected the change on two blockers (R1, R2) and five majors (R3 to R7); the first
revision answered every finding (below). Review 2 (`review-2.md`, a second independent reviewer, at `5f6dd2b`) found every
blocker and major of review 1 fixed, and rejected on one blocker (N1) and two majors (N2, N3), with minors and nits N4 to
N15. Review 3 (`review-3.md`, the review 2 reviewer's narrow re-review, at `6aeffed`) approves: N1 to N3 are fixed as
rendered and the system's coarse `min-width` rule changes nothing in the app's views. Two nits remain open and do not block:
R3-1 (the contents focus ring touches the clipping edge with no spare room) and R3-2 ("Arguments:" lead, "Argument" table
head and "Arguments" example repeat each other). System follow-ups: R9 line length, N15 hover on touch, the folded Table's
"Actions…" hit area (also on main), and writing the coarse `min-width` into the system README's Touch rule.

Images: review 1's are at `e2d1f69` in `after/` (1440 px). `after/` now holds the images review 2 judged (at `5f6dd2b`);
the views this revision changes are taken again in `after-2/`, which supersedes `after/` for those views (the 404, a folded
table, the contents and the tool catalog). Every other view is unchanged, apart from N7 and N11 in the bar.

## Review 1: what was done

| Finding | Severity | Done |
|---|---|---|
| R1 tables hide columns at 400 px | blocker | Every reference table is the system's fold table (`data-fold`, the first cell `data-key`, the others `data-label`): below 640 px of its own width a row is its first cell in `ui-strong`, then each other cell under its column's name. The first column is no longer `nowrap`; cells break between words. `probe.json`: no table needs a sideways scroll and no column is hidden on any page at 400 or 320 px with a finger (it was 39 and 59). Images: `docs-index-400-coarse-table-*`, `docs-mcp-400-coarse-tokens-*`, `docs-mcp-320-coarse-limits-*`, `docs-tools-*-mid-*`, `docs-errors-*` |
| R2 `100vh` let through with `token-lint-ignore` | blocker | New size token `viewport-block: 100dvh` in `tokens.json` ("the height of the screen as it is now … for a column that scrolls on its own"); the ignore is gone. The script lint now also reports `dvh`/`svh`/`lvh`, the `vi`/`vb` units and `cqh`/`cqb` (it reported only `vw`, `vh`, `vmin`, `vmax`) |
| R3 code scrolls with no edge | major | `.vz-docs-code pre` draws the strip's `rule-control` edge while there is more to the right, from the same scroll timeline as Table's wrap, inside the hairline (an inset shadow, so the hairline stays); it is in the reduced-motion exception. Images: `docs-mcp-400-coarse-vscode-*`, `docs-start-400-coarse-code-*` |
| R4 the 8 px body margin | major | `html.vz > body { margin: 0 }` in the system. `probe.json`: margin 0 on every page |
| R5 Contents does not look pressable | major | The summary has a chevron in `ink` that turns (`diagonal`), "Contents · 13 pages", hover and pressed fills; with the script, "Close contents" ends the open list below 640 px and returns focus to the summary, and following a link in it closes it. Images: `docs-contents-400-coarse-*` |
| R6 a wrong docs address gives JSON | major | Under `/docs/`, a GET or HEAD that prefers `text/html` gets a 404 page of the docs: the contents, "No page at this address", the asked path (escaped, cut at 120 characters), the nearest page when one is close, a link to the overview; `no-store`, `Vary: Accept`. Every other client keeps the JSON 404. Images: `docs-404-*` (`/docs/errors`, whose nearest page is Errors and limits) |
| R7 numbers in sans, left | major | A cell that is a bare number is `vz-num` (mono, tabular) and a column of them is aligned right (`vz-right` on the head); statuses listed several to a cell are set as code, and a column of one status per row (query's errors) is a right-aligned number column. `probe.json`: no all-number column is anything else |
| R8 inline code splits mid-word | minor | Inline code is `overflow-wrap: break-word`; the generator puts `<wbr>` after `/ ? & ,` in spans of 20 characters or more, never inside an escape (after `.` too until review 2, N9, which split host names). The VS Code and Cursor fragments on the MCP page are code blocks with Copy (`mcp.json with an API key`) |
| R9 prose at 83 to 92 characters | minor | Docs prose (`vz-text` and lists in `vz-docs-page`) is in `body` (15/24). The length of line is **not** fixed: it is the `measure` token's, left unchanged here as asked; see "Follow-up for the system" |
| R10 Copy far from its code | minor | `.vz-docs-code` is as wide as its code, at least `measure` and at most the column |
| R11 link cell below the baseline; a lone comma | minor | With a coarse pointer a cell link keeps its words at the top of its 44 px area; the overview's row with two destinations is two rows |
| R12 Help link names; API keys change not imaged | minor | Links named after their pages: "Overview", "Connect an agent over MCP", "Reference". `compare/help-*-api-keys-*` crops the API keys section before and after |
| R13 tool catalog has no way in | minor | The contents list each tool under "Tools" (front matter `toc: 3`); each Input schema is a closed Details with its Copy inside (this line said its summary read "Input schema (JSON)"; it read "Input schema". Review 2, N5, below, renamed it); annotations are set as code |
| R14 Reference promises scopes it does not show | minor | The ingest and query tables have a Scope column, read from `authenticate(…, '<scope>')` in edge's and query's source; the sign-in table is generated from the code's path lists |
| R15 "viz" is not a link | nit | It links to `/docs` |
| R16 every code block a Tab stop, unnamed | nit | The `pre` is `role="region"` named "<label> code"; the script removes the stop, role and name from a block that does not overflow (on load, resize and when a Details opens) |
| R17 1440 not 1500; no zoom or greyscale | nit | Images at 1500, 400 and 400 with a finger, plus 320 where tables were the problem; `-1500-zoom-200-` (the MCP tokens table and the overview) and `docs-index-1500-grey-*` |
| R18 the fallback leaves an empty column | nit | Without `::details-content` the page takes the one-column layout at every width, with the disclosure above the page |

Skipped: none of the findings. R15 to R18 were cheap and all are done; R9's length of line is left to the system follow-up below, as the coordinator asked.

## Review 2: what was done

| Finding | Severity | Done |
|---|---|---|
| N1 the 404's nearest page is a 20 px link in a sentence | blocker | The ways forward are a `vz-links` list under one sentence: the nearest page **by its title** ("Errors, limits and retries"), then "Overview". Each stands alone, so with a finger it is `control-touch` tall: 154 × 44 and 62 × 44 at 400 and 320 px (`linkbox.txt`). The gateway fills the item from `site.notFound.titles` (escaped). Images: `after-2/docs-404-*` at 1500, 400, 400 and 320 with a finger. Mutants: D31 (the ways forward as a sentence), gateway `site N1` (the page named by its path); both killed |
| N2 mono keys at 600 in folded tables | major | `.vz-docs-table td[data-key] code` is `data-strong`'s weight (500) at every width. `tools/audit.mjs` gained the check the reviewer asked for: text in the mono heavier than 500. With the rule removed it reports `read` and `dashboards:write` at 600 on the Docs preview (400 px with a finger, both themes); with it, 0. Images: `after-2/docs-table-*` (Errors, the control-plane codes) |
| N3 the contents column cuts the focus ring | major | The column keeps `space-1` on its right, so the 2 px ring, offset 2 px, is drawn whole. The Docs preview's contents already scroll (`overflow-y: auto` also clips sideways), so `tools/audit.mjs` covers them: with the padding back at 0 it reports the contents column cutting the ring of the contents' links at 1500 ("Getting started", "MCP", "Scopes" …), both themes; with it, 0. No new preview was needed: the audit had not been run on the Docs preview before (only `check.mjs`'s rendered pass, which does not check rings), and running it found one false finding of this change's own: `viewport-block` (`100dvh`) did not move when the audit moved every token, because it doubled only px, ch and ms; it now doubles `dvh` too. Images: `after-2/docs-contents-1500-focus-*` ("Getting started") and `-1500-focus-last-*` ("Changes and versions") |
| N4 short standalone links 28 to 37 px wide | minor | In the system: the coarse rule for a standalone link adds `min-width: control-touch` beside `min-height`, its words at its start; the system README says so. `linkbox.txt`: 19 standalone links on the 14 docs pages, none under 44 px at 400 or 320 with a finger; "Query" and "MCP" are 44 × 44. With the rule overridden (`--without-min-width`), "Query" 37.4 and "MCP" 28.4 wide, on `/docs`, `/docs/errors-and-limits` and `/docs/reference`, the reviewer's figures. It also widens every short standalone link in the app with a finger (`check:app` passes; the app's views were not imaged again). The claim under Checks is corrected |
| N5 "Input schema" looks like a label | minor | The summary is an action, "Show the input schema (JSON)", after the contents' chevron (one shared rule), in `ui` and `ink`; the block inside is labelled "JSON". The fence names its summary (`fold=Show_the_input_schema_(JSON)`), and the renderer refuses a fold that does not start with a capital (`fold=1`). Images: `after-2/docs-tools-400-coarse-schema-*`, `-1500-schema-open-*` |
| N6 the 404 says "no page" three times | minor | Title "No page at this address"; the sub is the asked path, "`/docs/errors` is not a page."; one sentence, "It may have moved, or the address may be mistyped. The contents list every page.", then N1's list |
| N7 "viz" off the gutter with a finger | nit | `.vz-nav a.vz-nav-name` is `justify-content: flex-start`: its 44 px reach to the right, the word stays at 16 px |
| N8 "Close contents" reaches into the last link | nit | With a coarse pointer it is `space-3` below the last link. `after-2/docs-contents-400-coarse-open-end-*`: 11 hit areas, none under 44 px (the one "covered" is cut by the image's top edge) |
| N9 (and R8) identifiers break at a dot or hyphen | minor | `<wbr>` after `/ ? & ,` only; a date in code (`2025-06-18`) is in a `vz-docs-nowrap` span, so the copied text keeps its ASCII hyphens. Mutants D29 (a break inside a host name) and D30 (a date breaks), both killed |
| N10 tool headings smaller than their prose; tables run together | minor | On a page that lists items (`toc: 3`) an `###` is also `vz-docs-item`, in `heading`. "Arguments:" leads the arguments table, and a tool without arguments says "It takes no arguments." Not done: one Section per tool. The heading answers the hierarchy, and the contents already list each tool. Images: `after-2/docs-tools-*-mid-*` |
| N11 the bar marks no section | nit | The bar marks the section a page is in with `aria-current="true"` (`page` on the section's own page), drawn like the current page: "MCP" on `/docs/mcp` and under it, "Documentation" on every other page, the 404 included. **A deviation:** the reviewer asked for "Documentation" on every docs page *and* "MCP" on `/docs/mcp*`. That would mark two sections current at once in one bar; the system's Nav marks one. "viz" stays the name link (R15) |
| N12 Copy moves between consecutive blocks | nit | Not done, as the reviewer allows ("the price of R10's fit-content … acceptable"): a subsection's blocks sharing the widest one's width needs a wrapper the Docs rules do not have |
| N13 enum values in sans | minor | The generator sets each enum value as code (`"promql"`, `"traceql"`, `"logql"`). Defaults are not in the Type column; where a tool's description names one, it is the server's own prose |
| N14 no input-response measurement | minor | Recorded under Measurements: the reviewer's own, taken on this machine. This revision changes none of the three interactions' code (`docs.js` is unchanged), so they stand. They are not repeated here |
| N15 hover fill kept after a tap | nit | A system follow-up, below; not changed here |
| R9 (review 1) prose at 83 to 92 characters | minor | Still the system follow-up below; review 2 agrees it should not be fixed here |

Skipped: N12, as above, and the per-tool Sections of N10. N11 is done in the form described, not as asked.

### Follow-up for the system (not changed here)

`measure` is `68ch`. In Schibsted Grotesk "0" is wider than the average letter, so 68ch holds about 83 characters of prose,
above Type's 60 to 72 (review 1, R9: medians 77 to 86, maximum 92, at `ui` size). Setting the docs' prose in `body`, as
Type asks, does not change that: `ch` scales with the font, so 68ch at 15 px holds the same characters as at 14 px
(`probe.json`: medians 83 to 90 by page, maximum 97, at 1500). The token is wrong for every surface that uses it, Help included.
Proposed: express `measure` so that it holds 60 to 72 characters in
this face (about `56ch`), with a check that measures characters per line as rendered. That is a system change with its own
images across the app, so it is left for its own pull request. Review 2 measured the same at 1500 (maximum full line 91 to 93
characters, `/docs` median 81) and agrees: a tracked system follow-up with the 60 to 72 target, not a docs change.

**A folded row's key link covers its "Actions…" button (found by `tools/audit.mjs`, on origin/main too).** With a finger,
at 320 and 400 px, the key link's hit area lies over the row's Actions button in Table's fold, so a tap on "Actions…" opens
the row instead. Not a docs component; left to the system's owner.

**Hover fills on touch (review 2, N15).** The system does not scope hover fills to `(hover: hover)`, so a control tapped with a
finger keeps its `hover` fill until the next tap elsewhere: the contents' summary stays grey while the list is open
(`after-2/docs-contents-400-coarse-open-end-*`). Every component shares this. Proposed: put every `:hover` fill under
`@media (hover: hover)`, with an audit guard that a tapped control paints its rest fill after the tap. That is a system change
across every component, so it is left for its own pull request.

## What changed

- **New component, Docs** (`project/components/Docs/`): a contents column beside one page; below 640 px a closed "Contents"
  disclosure above the page, drawn as a control; code blocks with a label, a Copy button that only the script shows and the
  strip's edge while they scroll; reference tables that fold. One new token, `viewport-block` (R2). No new colour pairing
  (ink and ink-secondary on ground; sunken, hover and pressed are already checked; the edge is Table's `rule-control`). No
  z-index and no layer: the contents are sticky in their own column and overlap nothing (D96's layer rules do not apply).
- **New pages**, `/docs` and twelve more, and a 404 page for a mistyped `/docs/` address, generated from Markdown into the
  design system's classes only: PageHeader, Section, Table (fold), Details, the top bar (Nav), links. One stylesheet (the design
  system's own bundle) and one 1.9 KB (gzip) deferred script.
- **Help** gains a first section, Documentation, of three links (`vz-links`) named after their pages, and a link to Keys and
  scopes in its API keys section. The top bar is unchanged: Help is where a person looks for how-to, and the bar's two fixed
  rows below 640 px (D92) have no room for a fifth section.

## Images

All images were taken with `tools/shots.mjs` against a local server over `docs/site.json` (the docs) or the app's dev server on
the mock backend (Help), both themes, then reduced to 256 colours each to keep this folder small (5.5 MB of docs images).

Before and after, same mock data, both themes (`compare/`): `help-1500-*` and `help-400-coarse-*`, Help before (main at
`13bd537`) and after; `help-*-api-keys-*`, the API keys section, cropped, at 1500 and at 400 px with a finger (R12).

New views (there is no before), both themes, at 1500 px, 400 px and 400 px with a finger (`-400-coarse-`), and 320 px with a
finger where tables were the problem (`after/`):

- `docs-index-*`: the overview; `-400-coarse-table-` its "Where things are" table folded; `-1500-zoom-200-` at 200% zoom;
  `-1500-grey-` in greyscale, for hierarchy.
- `docs-mcp-*`: the MCP page; `-1500-tokens-` and `-400-coarse-tokens-` the Tokens table; `-320-coarse-limits-` the OAuth limits;
  `-400-coarse-vscode-` the client snippets as code blocks with the scroll edge; `-1500-zoom-200-` the Tokens table at 200%.
- `docs-tools-*`: the tool catalog, its top and the middle of one tool (Needs, Annotations, Arguments, the closed Input schema).
- `docs-errors-*`, `docs-reference-*`: long reference tables; `-320-coarse-codes-` an error-code table at 320 px.
- `docs-start-*`: Getting started; `-400-coarse-code-` a long command scrolling with its edge.
- `docs-404-*`: the error state, `/docs/errors`, offering Errors and limits as the nearest page.
- `docs-contents-*`: on a phone, the contents closed, open, and open at its end ("Close contents"); at 1500 a Copy button with
  keyboard focus.

Review 2's re-imaging (`after-2/`, both themes, same server and method):

- `docs-404-*`: `/docs/errors` at 1500, 400, 400 and 320 with a finger (N1, N6).
- `docs-table-*`: Errors' control-plane codes, folded at 400 and 400 with a finger, a table at 1500 (N2).
- `docs-contents-*`: on Getting started, `-1500-focus-` and `-1500-focus-last-` the ring on the first and last contents link
  (N3); `-400-open-focus-` the ring with the contents open at 400; `-400-coarse-open-end-` "Close contents" with a finger (N8).
- `docs-tools-*`: the middle of "Run a query" at 1500, 400 and 400 with a finger (N10, N13); `-400-coarse-schema-` the closed
  fold and `-1500-schema-open-` the open one (N5).

Not pictured: an empty state, because a docs page has none; a dialog, because the docs have none.

## Presence test

| Element | The question it answers |
|---|---|
| Top bar: viz, Documentation, MCP, Open viz | Where am I, and how do I get to the two things most people came for, or to the app |
| Contents | What else is here, and where am I in it |
| Page title and one-line description | Is this the page I need |
| "This page as Markdown" | Can I (or my agent) read this as text |
| Code block label | What is this command for, and in which tool does it go |
| Copy | Can I take this exactly as written |
| Reference tables | What exactly does viz accept, refuse and limit |

**Reading order.** On a page: the title, then the description, then the first section's first sentence or command. On the MCP
page, the first command is the endpoint and one client's install line.

## Checks

- `node design-system/tools/check.mjs` over the changed files (`components.css`, `tokens.json`, `Docs/preview.html`,
  `docs/assets`, `docs/lib`, `docs/build.mjs`, `app/src/shell/HelpPage.tsx`, `deploy/gateway/src/site.ts`): contrast and
  structure 890/890, 0 literal values, and the rendered audit of 31 previews (Docs among them) in both themes, at rest, hover,
  press and a finger's press: 0 failures. The generated `bundle.css` is not passed: it holds the token definitions themselves.
  (`docs/lib/openapi.mjs` had one false literal, "30s" in an API description; reworded to "1m".)
- `tools/audit.mjs --quick` over every system page (review 2's revision, 2026-12-10): the Docs preview has no finding. Of
  127 findings in all, every one is the folded Table row's "Actions…" button lying under its key link's hit area with a
  finger (the Table preview, the reference, the `folded-list` composition). origin/main has the same (35 on the Table preview
  alone), so it is not this change's, but it is a real touch defect of the system: recorded here as a follow-up for the
  system's owner, not fixed in a docs change. The same audit before this revision: 175; the 48 more were N3's cut rings, N2's
  mono at 600 and N8's overlap. Two guards are new: mono heavier than 500 (N2), and `dvh` tokens moved with the rest.
- `probe.cjs` (`probe.json`), every page and the 404, at 1500, 400 and 320 px (the last two with a finger): page overflow 0;
  body margin 0; 67 reference tables, none needing a sideways scroll and no column hidden at any width (review 1: 39 at 400,
  59 at 320); every code block that scrolls (19 at 1500, 52 at 400, 54 at 320) draws the edge and is a named Tab stop, and
  none that fits is a Tab stop; no all-number column that is neither right-aligned mono nor set as code. Characters per full
  line of prose at 1500: median 83 to 90 by page, maximum 97 (R9: `measure` holds as many characters in `body` as in `ui`,
  because `ch` scales with the font; see the follow-up).
- `docs/test/render.test.mjs`: every generated page, the 404 included, uses only design-system classes (`vz`, `vz-*`), with no
  inline style, `<style>` or event attribute; fold tables, numbers, `<wbr>`, folded code and the contents' depth are tested; the
  script runs in a fake DOM (Copy, Close contents, the Tab stops).
- `tools/shots.mjs` audit on every capture: no page errors. Layout shift 0. **Corrected (review 2, N4):** this line said "no
  hit area under 44 px with a coarse pointer". That was wrong. The capture's hit testing reported none, but "Query" on `/docs`
  was 37 × 44 and "MCP" on Errors and the Reference 28 × 44: the system made a standalone link 44 px tall, not wide.
  `linkbox.cjs` now measures every standalone link's box on every page (`linkbox.txt`): with this revision none is under
  44 px at 400 or 320 with a finger.
- The audit reports the closed contents' links as "covered" at 400 px. They are inside a closed `<details>`, so nothing can
  reach them, and Tab skips them (checked in review 1 and before). In `docs-contents-400-coarse-open-end-*` it reports one
  link, "MCP tool catalog", as covered: it is cut by the image's top edge, where hit testing finds nothing. With the contents
  open at their top (`-open-`), 20 hit areas, none under 44 px, none covered.

## Measurements

Measured here (Chromium against a local server over `docs/site.json`, 2026-12-10, 4 cores), not on Cloudflare. Script:
`measure.cjs`, kept with the raw numbers in `measurements.json` (the revision's; review 1's are in this folder at `e2d1f69`).
Each paint is 9 cold loads, each in a new browser context, shown as median / p75 / worst in ms, at 1440 px (the script's width,
kept so the two runs compare). "Slow" means 400 px wide, 150 ms RTT, 1.6 Mbit/s down, CPU slowed 4x. The local server does not
compress, so slow loads transfer raw bytes and are pessimistic. Weight is every response a cold load fetches, in KB, raw / gzip
-9 (fonts are WOFF2 and counted as is); the fonts and the stylesheet have content-hashed names and are cached immutable, so a
second page costs its HTML only.

| Page | HTML | Whole load | First paint, local 1440 | First paint, slow | Largest paint, slow | Layout shift |
|---|---|---|---|---|---|---|
| `/docs` | 7.4 / 2.3 | 231 / 151 | 308 / 372 / 932 | 1300 / 1444 / 1520 | 1300 / 1444 / 1520 | 0 |
| `/docs/mcp` | 37.6 / 8.4 | 261 / 157 | 276 / 364 / 748 | 1392 / 1416 / 1660 | 1392 / 1416 / 1660 | 0 |
| `/docs/mcp/tools` | 108.9 / 12.2 | 333 / 161 | 160 / 172 / 200 | 1932 / 2012 / 2296 | 1932 / 2012 / 2296 | 0 |
| `/docs/errors-and-limits` | 18.8 / 3.2 | 243 / 152 | 300 / 348 / 592 | 1340 / 1480 / 1544 | 1340 / 1480 / 1544 | 0 |
| `/docs/reference` | 25.0 / 3.1 | 249 / 152 | 84 / 88 / 160 | 1328 / 1344 / 1384 | 1328 / 1344 / 1384 | 0 |

Against review 1's run (`e2d1f69`): the HTML grew by the fold markup, `<wbr>`, the per-tool contents and the folded schemas
(the tool catalog 98.8 → 108.9 KB raw, 12.0 → 12.2 gzip). The slow first paint is 5 to 19% later (tool catalog 1620 → 1932 ms
median). The local first paints are not comparable: this run's are 84 to 308 ms median against 56 to 100 before, with wide
spreads on every page but the Reference, and the machine's 1-minute load was 1.5 to 2.4 during it (other work on the shared
machine; nothing of this change runs before first paint but the HTML and the cached stylesheet). Rerun on a quiet machine before
reading anything into them.

**Input response (review 2, N14).** Measured by the second reviewer, on this machine (their `m9.cjs` and `m10.cjs`, kept with
their review): 400 px, a coarse pointer with touch, CPU slowed 4×, a local server, 9 runs each, 1-minute load 0.6 to 1.0 on
4 cores. Event duration includes the next paint; median / p75 / worst in ms:

| Action | Duration | Input delay plus processing |
|---|---|---|
| Open Contents on `/docs/mcp` | 48 / 48 / 48 | 13 |
| Open Contents on the tool catalog | 56 / 56 / 64 | not reported |
| Copy | 24 / 32 / 48 | not reported |
| Close contents | 40 / 40 / 48 | not reported |

All are within the budgets: 50 ms for a press, 100 ms for a local change. (An earlier run of theirs, `m8.cjs`, printed 176 to
288 ms for opening Contents; it counted load-time events, and they discarded it.) This revision changed CSS and markup around
these controls, not their script.

The design system's budgets cover interaction (README, "Responsiveness and feedback"). The only interactive parts of a docs
page are Copy, the contents disclosure and "Close contents". A static page's first paint has no budget row, so these numbers
are a record, not a pass. The rows that do apply: script is 1.9 KB gzip (the limit is 200 KB), and layout shift is 0 (the
limit is 0.05). The run differs from `tools/speed.mjs` (9 runs, not 20; a local server; no calibration task), and it measures
paint only, not input.
