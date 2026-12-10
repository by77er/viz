# Public docs (2026-12-10)

The owner: "How can I make sure that the website is immediately mappable and obvious for agents that might want to access its
MCP? I would love it if we could include a robust documentation section that is public, not only about the API, but also the
MCP." Decision D98; what is served and how it is generated is in `docs/README.md`.

**Who is looking, and what are they trying to do.** Two readers. A person who has been given the address and has no key yet:
they want to know what viz is, how to send it data and how to connect an agent, and to copy a command that works. An agent
given only `https://viz.bitcru.sh`: it wants the MCP endpoint, how to authenticate, which scopes to ask for and what each tool
takes, without running script and without guessing. The second reader is served by the Markdown twins, `/llms.txt` and the
headers; these images are for the first.

**Review status: review 1 rejected; revised; re-review pending.** Review 1 (`review-1.md`, an independent reviewer who did
not write the change, 2026-12-10) rejected the change on two blockers (R1, R2) and five majors (R3 to R7). The revision
answers every finding below and is re-imaged; it needs a second review before it merges. The images of review 1 are at
`e2d1f69` in this folder (`after/`, at 1440 px); every image here now is of the revision.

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
| R8 inline code splits mid-word | minor | Inline code is `overflow-wrap: break-word`; the generator puts `<wbr>` after `/ . ? & ,` in spans of 20 characters or more, never inside an escape. The VS Code and Cursor fragments on the MCP page are code blocks with Copy (`mcp.json with an API key`) |
| R9 prose at 83 to 92 characters | minor | Docs prose (`vz-text` and lists in `vz-docs-page`) is in `body` (15/24). The length of line is **not** fixed: it is the `measure` token's, left unchanged here as asked; see "Follow-up for the system" |
| R10 Copy far from its code | minor | `.vz-docs-code` is as wide as its code, at least `measure` and at most the column |
| R11 link cell below the baseline; a lone comma | minor | With a coarse pointer a cell link keeps its words at the top of its 44 px area; the overview's row with two destinations is two rows |
| R12 Help link names; API keys change not imaged | minor | Links named after their pages: "Overview", "Connect an agent over MCP", "Reference". `compare/help-*-api-keys-*` crops the API keys section before and after |
| R13 tool catalog has no way in | minor | The contents list each tool under "Tools" (front matter `toc: 3`); each Input schema is a closed Details ("Input schema (JSON)") with its Copy inside; annotations are set as code |
| R14 Reference promises scopes it does not show | minor | The ingest and query tables have a Scope column, read from `authenticate(…, '<scope>')` in edge's and query's source; the sign-in table is generated from the code's path lists |
| R15 "viz" is not a link | nit | It links to `/docs` |
| R16 every code block a Tab stop, unnamed | nit | The `pre` is `role="region"` named "<label> code"; the script removes the stop, role and name from a block that does not overflow (on load, resize and when a Details opens) |
| R17 1440 not 1500; no zoom or greyscale | nit | Images at 1500, 400 and 400 with a finger, plus 320 where tables were the problem; `-1500-zoom-200-` (the MCP tokens table and the overview) and `docs-index-1500-grey-*` |
| R18 the fallback leaves an empty column | nit | Without `::details-content` the page takes the one-column layout at every width, with the disclosure above the page |

Skipped: none of the findings. R15 to R18 were cheap and all are done; R9's length of line is left to the system follow-up below, as the coordinator asked.

### Follow-up for the system (not changed here)

`measure` is `68ch`. In Schibsted Grotesk "0" is wider than the average letter, so 68ch holds about 83 characters of prose,
above Type's 60 to 72 (review 1, R9: medians 77 to 86, maximum 92, at `ui` size). Setting the docs' prose in `body`, as
Type asks, does not change that: `ch` scales with the font, so 68ch at 15 px holds the same characters as at 14 px
(`probe.json`: medians 83 to 90 by page, maximum 97, at 1500). The token is wrong for every surface that uses it, Help included.
Proposed: express `measure` so that it holds 60 to 72 characters in
this face (about `56ch`), with a check that measures characters per line as rendered. That is a system change with its own
images across the app, so it is left for its own pull request.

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
- `probe.cjs` (`probe.json`), every page and the 404, at 1500, 400 and 320 px (the last two with a finger): page overflow 0;
  body margin 0; 67 reference tables, none needing a sideways scroll and no column hidden at any width (review 1: 39 at 400,
  59 at 320); every code block that scrolls (19 at 1500, 52 at 400, 54 at 320) draws the edge and is a named Tab stop, and
  none that fits is a Tab stop; no all-number column that is neither right-aligned mono nor set as code. Characters per full
  line of prose at 1500: median 83 to 90 by page, maximum 97 (R9: `measure` holds as many characters in `body` as in `ui`,
  because `ch` scales with the font; see the follow-up).
- `docs/test/render.test.mjs`: every generated page, the 404 included, uses only design-system classes (`vz`, `vz-*`), with no
  inline style, `<style>` or event attribute; fold tables, numbers, `<wbr>`, folded code and the contents' depth are tested; the
  script runs in a fake DOM (Copy, Close contents, the Tab stops).
- `tools/shots.mjs` audit on every capture: no page errors and no hit area under 44 px with a coarse pointer. Layout shift 0.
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

The design system's budgets cover interaction (README, "Responsiveness and feedback"). The only interactive parts of a docs
page are Copy, the contents disclosure and "Close contents". A static page's first paint has no budget row, so these numbers
are a record, not a pass. The rows that do apply: script is 1.9 KB gzip (the limit is 200 KB), and layout shift is 0 (the
limit is 0.05). The run differs from `tools/speed.mjs` (9 runs, not 20; a local server; no calibration task), and it measures
paint only, not input.
