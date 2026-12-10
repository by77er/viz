# Design review 2: public docs (`/docs`) and Help's Documentation section

Reviewer: independent. I did not write the change, I am not the author of review 1, and I was not given the author's reasoning.
Date 2026-12-10. Branch `claude/cloudflare-observability-platform-ibaqya-docs` at `5f6dd2b`, worktree `/home/user/viz-docs`
(read only, clean before and after), diffed against `origin/main`.
Ground truth: `design-system/project/{tokens.json,README.md,method.md,review.md}` and AGENTS.md "Design changes".

## Verdict: **reject**

There is one blocker and two majors:
- **N1** (Touch, blocker). The docs 404's main path, the nearest page, is a 20 px link inside a sentence on a phone.
- **N2** (Type, major). Folded reference tables set their mono identifiers at weight 600, which the system does not define.
- **N3** (Keyboard, major). At 1500 px the contents column cuts the right side of every focus ring in it.

Under `review.md`, any blocker means reject. A second reviewer could waive N1 (see the reasoning there); I do not waive it.

All three fixes are small and local: one generator template, one CSS line, one padding. Everything review 1 blocked on is
fixed, and fixed well. **A narrow re-review would be enough**: the 404 page at 400 and 320 px with a finger, one folded
table, and the contents focus ring at 1500. Both themes. A full re-imaging is not needed.

## How this was reviewed

- **Images.** I looked at the author's `after/` and `compare/` images, sampling every page type, both themes and every width
  (1500, 400 fine, 400 coarse, 320 coarse, 200% zoom and greyscale). I took review 1's findings as leads. I did not take the
  author's dispositions in the folder README as fact.
- **Running view.** I served the committed `docs/site.json` with my own copy of the helper (`server.mjs` here). It also
  serves the 404 page, filled in the same way as `deploy/gateway/src/site.ts` `notFoundPage`. It ran on 127.0.0.1:18952 and is
  now stopped. I drove Chromium (Playwright) under the machine lock.
- **The site is current.** `docs/build.mjs --check` prints "docs/site.json is current". `design-system/tools/check.mjs` on
  `components.css`, `tokens.json`, `docs/assets` and `docs/lib` reports 0 literals, 890/890 contrast and structure checks,
  and 0 rendered-audit failures.
- **Probe.** `probe.cjs` → `probe.json` and `probe-coarse.json`. It covered all 13 pages plus two 404s (`/docs/errors`, which
  has a nearest page, and `/docs/zzqqxx`, which has none). Each was loaded in both themes at five widths:
  - 1500 fine, 400 fine, 400 coarse, 320 coarse (touch and `isMobile`);
  - 750 px at device scale 2, as 200% of 1500.

  Measured:
  - sideways page overflow and the body margin;
  - every table cell hidden or outside its wrap, and every wrap that scrolls;
  - every all-number column, as rendered;
  - every code block: whether it overflows, whether it is a Tab stop, and its name;
  - mono text heavier than 500;
  - with a finger, every hit area, found by hit testing window by window, counting only controls wholly in the window.
- **Images and measurements of mine** are in `img/`:
  - full pages; the longest page (the tool catalog) mid-page and with a schema open;
  - tables folded and unfolded; code blocks;
  - the contents closed, open, open at its end, after Close and after following a link;
  - the 404 with and without a nearest page;
  - focus rings and the Tab order.

  Each was taken in both themes, at 1500, 400 and 320 px, the last two with a finger. Supporting scripts: `m1.cjs` (geometry
  and rhythm) to `m10.cjs` (tap response).
- **Where the numbers come from.** Everything was measured here, in local Chromium, on 2026-12-10, with a 1-minute load of
  0.3 to 1.0 on 4 cores. Nothing was measured on Cloudflare.

## Review 1 findings

| # | Finding (review 1) | Status | Evidence (this review) |
|---|---|---|---|
| R1 | Reference tables hide columns at 400 px | **Resolved** | `probe.json`: 0 tables with a hidden or escaped non-empty cell, and 0 wraps that scroll, on all 15 pages at every width, pointer and zoom (review 1: 39 at 400, 59 at 320). The fold is right: key in `ui-strong`, then each cell after its column's name (`img/table-counted-320c-*`, `img/table-reference-400c-*`, `img/_docs_mcp_tools-mid-320c-*`). The MCP Tokens and Limits tables read as limit → value → field. |
| R2 | `100vh` let through with `token-lint-ignore` | **Resolved** | `viewport-block: 100dvh` is in `tokens.json` with a usage line. There is no `token-lint-ignore` in `components.css`, and `check.mjs` reports 0 literals. The script lint now catches `dvh/svh/lvh/vi/vb/cqh/cqb`. |
| R3 | Code scrolls with no edge | **Resolved** | The `rule-control` inset edge is drawn while there is more, and it is transparent at the end of the scroll (computed: `rgb(138,138,138) … inset` at 0, `rgba(0,0,0,0)` at the end). It uses the same scroll-driven fade as Table's wrap, and survives reduced motion as intended. Images: `img/code-start-400c-*`, `img/code-clients-320c-*`. |
| R4 | 8 px body margin | **Resolved** | `bodyMargin` is `0px` on all 150 loads. The page gutter measures 24 px at 1500 and 16 px at 400 (`m1.cjs`). |
| R5 | Closed Contents does not look pressable | **Resolved** | There is now a chevron in `ink` that turns, "Contents · 13 pages", hover and pressed fills, and a 44 px row with a finger. "Close contents" closes the list and returns focus to the summary. Following a section link closes the contents and lands the heading at the top (`after section link … open:false … top:0`). Images: `img/contents-*`. |
| R6 | A wrong docs address gives JSON | **Resolved**, with new findings | The page is designed, in both themes, with the contents and the nearest page (`img/_docs_errors-*`, `img/_docs_zzqqxx-*`). But its way forward is an in-sentence link (N1), and it says one thing three times (N6). |
| R7 | Numbers in sans, left-aligned | **Resolved** | `probe.json` finds no all-number column that is not mono and right-aligned in any view. Statuses listed several to a cell are set as code. Query's errorType/HTTP status is a right-aligned mono column (`img/table-query-status-1500-*`). |
| R8 | Inline code splits mid-word | **Partly resolved** | `break-word` works, and the VS Code and Cursor fragments are now Copy blocks. But the generator's `<wbr>` after `.` splits the one URL a person types into a client: `https://viz.` / `bitcru.sh/mcp`, even at 1500 (`img/code-clients-1500-light.png`, the Claude connector paragraph). Dates break at their hyphens. See N9. |
| R9 | Prose 83 to 92 characters per line | **Not resolved (deferred to the system)** | Measured at 1500 (`m4.cjs`): the maximum full line is 91 to 93 characters on `/docs`, `/docs/mcp`, `/docs/getting-started` and `/docs/ingest`, and the `/docs` median is 81. The prose is in `body` (15/24) as Type asks. **My judgement: this alone should not block.** The defect is the `measure` token (`68ch` ≈ 83 characters in this face). The docs apply it faithfully, and Help has the same line length. A local fix would mean a page-specific width, which the Docs rules forbid ("writes no markup or style of its own"). It should be a tracked system follow-up with an owner and the 60 to 72 target, as the README proposes. It should not be fixed here. |
| R10 | Copy far from its code | **Resolved** | Blocks are `fit-content`, between `measure` and the column, and Copy sits at the block's edge. There is a side effect (N12). |
| R11 | Link cell drops below the baseline; lone comma | **Resolved** | The link's words sit on the row's first line with a finger (`after/docs-index-400-coarse-table-*`), and the two-destination row is now two rows. |
| R12 | Help link names; API keys change not imaged | **Resolved** | The links are "Overview", "Connect an agent over MCP" and "Reference". The `compare/help-*-api-keys-*` crops show the added "Keys and scopes" link before and after. |
| R13 | Tool catalog has no way in | **Partly resolved** | Each tool is now listed in the contents, schemas are folded and annotations are code. But the fold reads as a label rather than a control, and it repeats its own label (N5). The tool headings are still smaller than the prose under them, and the Needs table and the Arguments table still sit `space-3` apart with no label (N10). |
| R14 | Reference promises scopes it does not show | **Resolved** | Ingest and Query have `Path \| Signal \| Scope`; control routes have `Method \| Path \| Scope (any one is enough)` (`m6.cjs`). |
| R15 | "viz" is not a link | **Resolved**, with a side effect | It links to `/docs`. With a finger the link's 44 px min-width centres "viz", 4.6 px right of the gutter (N7). "viz" and "Documentation" are now two links to the same page (N11). |
| R16 | Every code block a Tab stop, unnamed | **Resolved** | `probe.json`: every overflowing block is a Tab stop named "<label> code" with `role=region`, and no fitting block is a stop. The Tab order at 1500 on `/docs/mcp` goes through Copy buttons only. At 400 each scrolling `pre` follows its Copy. |
| R17 | 1440 not 1500; no zoom or greyscale image | **Resolved** | Images are at 1500, 400, 400 coarse, 320 coarse, 200% zoom and greyscale. The zoom probe shows no overflow and no hidden column. |
| R18 | Fallback leaves an empty column | **Resolved (by reading)** | Under `@supports not selector(::details-content)` the page takes the one-column layout at every width, with the summary shown. Chromium here supports the selector, so this was not rendered. |

## New findings

### N1. On a phone, the 404 page's way forward is a 20 px link inside a sentence. **Blocker.** Rubric: Touch.
- **Where.**
  - `/docs/errors` at 400 and 320 px with a finger, both themes: `img/_docs_errors-400c-light.png`,
    `img/_docs_errors-320c-dark.png`, and the author's `after/docs-404-400-coarse-*.png`.
  - Source: `deploy/gateway/src/site.ts` `notFoundPage`, and the 404 template in `docs/site.json` `notFound`.
- **What.**
  - The nearest page is written as `<p class="vz-text">The nearest page: <a …>/docs/errors-and-limits</a>.</p>`, and the
    overview link sits inside the sentence "The contents list every page, and the overview is the place to start".
  - At 400 px with a finger each hit area is **19.8 px tall** (`m5.cjs`). At 320 px the nearest-page link wraps across two
    lines.
  - The page exists to get a person from a dead address to the page they meant, so the nearest page is its main path. The
    rubric names this case: "the main path of a flow is never one (if it is, that is this row's failure)". README Every form
    factor says the same: "the main path … is always a standalone link or a button".
- **Why not lower.** The Contents disclosure above is a 44 px standalone route to every page. A second reviewer could take it
  as the 404's main path and waive this blocker. I do not, because the page offers the nearest page as its answer, and it is
  the smallest target on the screen.
- **Fix.**
  - Put the ways forward in a `vz-links` list under the sentence: the nearest page by its **title** ("Errors, limits and
    retries"), then "Overview". Each item then stands alone and gets `control-touch` with a coarse pointer.
  - Re-image the 404 at 400 and 320 px with a finger, both themes.

### N2. Folded reference tables set their mono identifiers at weight 600. **Major.** Rubric: Type ("only the defined styles").
- **Where.**
  - Every folded table whose first column is code: `/docs/mcp`, `/docs/mcp/tools`, `/docs/errors-and-limits`,
    `/docs/reference`, `/docs/query`, `/docs/keys-and-scopes`, `/docs/control` and `/docs/agents`.
  - Seen at 400 and 320 px, at 200%, and at 750 px of page column.
  - `probe.json` finds 101 such elements on the tool catalog and 117 on Errors.
  - Images: `img/table-reference-400c-*`, `img/_docs_mcp_tools-mid-400c-light.png` (`expr`, `lang` and `from` in heavy mono),
    and the author's `after/docs-errors-320-coarse-codes-*` and `after/docs-reference-400-coarse-*`.
- **What.**
  - `.vz-docs-table[data-fold] td[data-key] { font: var(--text-ui-strong) }` is inherited by the `code` inside the key.
  - The mono file covers 400 to 600, so these identifiers render at a true **600**. Type allows "400 and 500 for the mono",
    and no style is mono at 600 (`data-strong` is 500).
  - The same identifier is regular at 1500 and heavy at 400, so its weight changes with the width of the window.
- **Fix.**
  - Keep the key's emphasis for prose keys and let code keep a defined weight. For example, add
    `.vz-docs-table td[data-key] code { font-weight: var(--text-data-strong-weight); }` (500, `data-strong`), or use the code
    style's own 400.
  - Add the mono-weight check to the docs' render test, or to `audit.mjs`: no element in JetBrains Mono heavier than 500.

### N3. At 1500 px the contents column cuts the right side of every focus ring in it. **Major.** Rubric: Keyboard (the ring as the system defines it).
- **Where.**
  - Every docs page at widths of 640 px and more, both themes.
  - Images: `img/ring-toc-1500-light.png` and `img/ring-toc-last-1500-dark.png` ("Getting started" and "Changes and
    versions" with keyboard focus: three sides of the 2 px ring, none on the right).
- **What.**
  - `.vz-docs-toc` scrolls on its own (`overflow-y: auto`, which also clips sideways) and has `padding-right: 0`. Its links
    fill its width, and the ring, offset `stroke` outside the link, is cut at the column's right edge.
  - These are the first 22 to 40 Tab stops on every page at desktop width.
  - The Colour rules define the ring as "never cut by an ancestor; inside a box that clips it … drawn inside the control,
    offset by minus `stroke`", and `tools/audit.mjs` checks this. The Docs preview, the one docs page the audit loads, has no
    clipping contents, so the audit did not see it.
- **Why not a blocker.** The ring is visible on three sides throughout, and the Tab order is the reading order: skip link,
  bar, contents, head, page (`shots.out`). The change can be operated by keyboard.
- **Fix.**
  - Either give the contents column a right padding of `space-1` or more, or draw the ring inside for links in a clipping
    column: `.vz-docs-toc a:focus-visible { outline-offset: calc(-1 * var(--stroke)); }`, with the link's `space-1` round its
    words, as the rule says.
  - Add a Docs preview whose contents scroll, so that `audit.mjs` covers it.

### N4. Short standalone links in tables are 28 to 37 px wide with a finger. **Minor.** Rubric: Touch (graded down; see below).
- **Where.**
  - `/docs` "Where things are" → "Query", 37 × 44 (`probe-coarse.json`, at 400 and 320 px with a finger).
  - `/docs/errors-and-limits` → "MCP", 28 × 44.
- **What.**
  - The height is right; the width is not.
  - The author's README says "no hit area under 44 px with a coarse pointer". That is not what I measure.
- **Why minor.**
  - Nothing tappable sits within 44 px beside either link.
  - The cause is the system's coarse rule for a standalone link, which sets `min-height` only. Every short standalone link
    in the app has the same width.
- **Fix.**
  - In the system: `min-width: var(--control-touch)` beside `min-height` in the coarse `.vz-link` rule at
    `components.css:755`, or a centred `::after` hit area.
  - Correct the README's claim.

### N5. "Input schema" is a disclosure that looks like a label, and it repeats the label inside it. **Minor.** Rubric: Words (a control's name), Purpose.
- **Where.** `/docs/mcp/tools`, all 14 tools: `img/fold-closed-400c-light.png` and `img/_docs_mcp_tools-schema-open-400c-dark.png`.
- **What.**
  - Closed, the summary is "Input schema" in `small`/`ui` and `ink-secondary`, with no marker. `display: inline-flex` removes
    `::marker`, the same failure as review 1's R5.
  - It reads exactly like the code-head labels ("Arguments", "Shell") just above it.
  - Open, it shows "Input schema" again as the block's label.
  - The folder README says the summary reads "Input schema (JSON)". The generated page says "Input schema".
- **Fix.**
  - Name it as an action, "Show the input schema (JSON)".
  - Give `.vz-docs-fold > summary` the contents' chevron. The rule exists; share it.
  - Label the block inside "JSON".

### N6. The 404 says "there is no page here" three times and names the nearest page by its path. **Minor.** Rubric: Words / Purpose.
- **Where.** `img/_docs_errors-1500-*` and `img/_docs_errors-400c-*`.
- **What.**
  - The title is "No page at this address", the sub is "The documentation has no page here.", and the first sentence is
    "There is no page at /docs/errors."
  - The presence test fails for the sub.
  - The suggestion is a slug (`/docs/errors-and-limits`), not the page's name.
- **Fix.**
  - Make the sub the asked path ("/docs/errors is not a page.") and drop the first sentence, or drop the sub.
  - Name the nearest page by its title, with the path in mono after it if wanted (it goes in N1's list).

### N7. With a finger, "viz" in the bar sits 4.6 px right of the gutter. **Nit.** Rubric: Detail (alignment).
- **Where.** Every page at 400 and 320 px with a finger (`m1.cjs`: name text at x = 20.6, gutter and "Documentation" at 16).
  Compare the author's `after/docs-index-400-coarse-*` with `compare/help-400-coarse-*`, where the app's "viz" is at 16.
- **What.** Since R15, the name is a nav link. With a coarse pointer it becomes a 44 px inline-flex box with centred text, so
  the word moves off the left edge shared by the row above and the page title.
- **Fix.** `justify-content: flex-start` for `.vz-nav a.vz-nav-name`, or reach 44 px with an `::after` and leave the drawn box
  alone.

### N8. "Close contents" reaches 2 px into the last contents link. **Nit.** Rubric: Touch (overlap).
- **Where.** `/docs/mcp` with the contents open, at 400 px with a finger (`m2.cjs`): "Changes and versions" keeps a
  41.8 px hit area. The button's centred 44 px area starts 10 px above its 24 px drawing, and its margin is 8 px.
- **Fix.** Under a coarse pointer, `margin-top: var(--space-3)` on `.vz-docs-toc-close`.

### N9. Identifiers break at a dot or a hyphen. **Minor.** Rubric: Detail (truncation and breaks that hide the distinguishing part).
- **Where.**
  - At 1500, `/docs/mcp`, "Claude (claude.ai and Claude Desktop)": the endpoint is drawn `https://viz.` / `bitcru.sh/mcp`
    (`img/code-clients-1500-light.png`).
  - At 400, `/docs/mcp`, the Endpoint table: protocol revisions `2025-` / `06-18` (`img/focus-400-dark-6.png`).
- **What.** The generator puts `<wbr>` after `.`, and dates and slugs break at `-`. This splits a host name and a date: the
  parts a reader copies or compares.
- **Fix.**
  - Put `<wbr>` after `/`, `?`, `&` and `,` only, not after `.` in a host.
  - Keep dates (`\d{4}-\d{2}-\d{2}`) unbroken: a no-break span, or U+2011 in the display only (the copy text must stay the
    ASCII hyphen; a CSS `white-space: nowrap` span is safer).

### N10. On the tool catalog, a tool's heading is smaller than its own prose, and two tables run together. **Minor.** Rubric: Detail (hierarchy within the page).
- **Where.** `/docs/mcp/tools` at 1500 and 400: `img/_docs_mcp_tools-mid-1500-*` and `img/_docs_mcp_tools-mid-400c-light.png`.
- **What.**
  - Each tool is a `vz-docs-h3` in `ui-strong` (14/20) over prose in `body` (15/24), on a page of 13,500 px at 1500 and
    23,000 px at 400 with a finger.
  - Scrolling, the tool names do not stand out from the table heads and code labels around them.
  - The Needs/Annotations table and the Arguments table are still `space-3` apart with no words between them.
  - Rhythm itself is right: head → region 24, section → section 32, heading → content 12, subsection 24 (`m1.cjs`).
- **Fix.**
  - On this page make each tool its own Section with a `heading` title (the catalog's "Tools" becomes the intro), or set
    `vz-docs-h3` in `heading` where a page lists items.
  - Give the Arguments table a one-line lead ("Arguments") or a caption.

### N11. The bar marks no section on 11 of the 13 pages, and two of its links go to the same page. **Nit.** Rubric: Detail / Purpose.
- **Where.** Every page except `/docs` and `/docs/mcp`, for example `after/docs-errors-1500-*` and `img/_docs_mcp_tools-mid-*`.
- **What.**
  - "Documentation" is current only on `/docs`, and "MCP" is not current on the MCP tool catalog.
  - "viz" and "Documentation" both open `/docs`.
- **Fix.** Mark "Documentation" current (`aria-current="true"`) on every docs page, and "MCP" on `/docs/mcp*`. Keep "viz" as the
  name link, as decided in R15.

### N12. Consecutive code blocks have different widths, so Copy moves between them. **Nit.** Rubric: Detail (alignment).
- **Where.** `/docs/mcp` "Set up your client" at 1500 (`img/code-clients-1500-light.png`). Copy is at x ≈ 858, then 1155,
  then 858.
- **Fix.** This is the price of R10's fit-content, and it is acceptable. Optionally, give the blocks of one subsection the
  widest block's width.

### N13. Identifiers in the tool catalog's Type column are in the sans. **Minor.** Rubric: Type (README: "every … identifier they copy in `mono`"); graded minor because the rubric's Type question names numbers.
- **Where.** `/docs/mcp/tools`, for example `lang`: Type `"promql", "traceql", "logql"`; `unit`: 18 quoted values
  (`img/_docs_mcp_tools-mid-1500-dark.png`).
- **Fix.** Have the generator set quoted enum values and defaults as code, as R13's fix already does for annotations.

### N14. The author attached no input-response measurement for the change's three interactions. **Minor.** Rubric: Speed (process); the budgets themselves are met.
- **What.** `measurements.json` records page paints only. AGENTS.md "Design changes" 6 asks for input response for a change
  that touches interaction.
- **What I measured.** `m9.cjs` and `m10.cjs`: 400 px, coarse pointer and touch, CPU slowed 4×, a local server, 9 runs each,
  1-minute load 0.6 to 1.0 on 4 cores, so judged. Event duration includes the next paint:

  | Action | Duration (median / p75 / worst) | Input delay plus processing |
  |---|---|---|
  | Open Contents on `/docs/mcp` | 48 / 48 / 48 ms | 13 ms |
  | Open Contents on the tool catalog | 56 / 56 / 64 ms | |
  | Copy | 24 / 32 / 48 ms | |
  | Close contents | 40 / 40 / 48 ms | |

  All are within 50 ms (press) and 100 ms (local change).

  An earlier run (`m8.cjs`) printed 176/232/288 ms for opening Contents. It did not clear load-time event entries before
  the tap, so I discard it; `m10.cjs`, tapping 300 ms and 1 s after load, gives 48 ms.
- **Fix.** Attach these, or `tools/speed.mjs` rows for the three interactions, to the pull request.

### N15. On touch, the contents summary keeps its hover fill while the list is open. **Nit.** Rubric: States; a system follow-up.
- **Where.** `img/contents-open-320c-light.png` and the author's `after/docs-contents-400-coarse-open-*`: the summary row
  stays grey after the tap.
- **What.** The system does not scope hover fills to `(hover: hover)`, so a tapped control keeps `hover` until the next tap
  elsewhere. Every component in the system shares this.
- **Fix.** Not in this change. Record it for the system.

## Checked and passing

- **No sideways page scroll** on any of the 15 pages, at 1500, 400, 400 coarse, 320 coarse or 200%, in either theme (`probe.json`).
- **No hidden table columns, and no table that scrolls sideways**, anywhere (R1).
- **Hit areas with a finger.** Contents rows, summary and Close: 44 px. Code heads and Copy: 44 px. "This page as Markdown":
  44 px. Every scrolling `pre`: at least 44 px. Exceptions: N1, N4, N8.
- **Contrast as rendered** (`m3.cjs`, six pages, both themes, 1500 and 400 coarse, contents open). The lowest is the folded
  column label in `ink-muted`: 5.33 light, 5.79 dark. Then "· 13 pages" on the hover fill: 6.39 / 6.37. Then table heads:
  8.52 / 9.98. Code on `sunken`: 17.3 / 17.7. The code edge `rule-control` on `sunken` is above 3:1. The ring is `focus`,
  2 px, in both themes.
- **Rhythm matches the app's** at 1500, 400 and 320 (`m1.cjs`): gutter 24/16; head → first region `space-6` (24);
  section → section `space-8` (32); heading → content `space-3` (12); subsection `space-6` under its predecessor. Help's added
  section uses the same Section and `vz-links` as the app (`compare/help-*`).
- **Keyboard.** The order is skip link, bar, contents (at 1500), "This page as Markdown", then the page. Closed contents are
  skipped at 400. Every stop paints the 2 px `focus` ring (light `rgb(18,87,255)`, dark `rgb(92,141,255)`); the contents' ring
  is cut on one side (N3).
- **Reduced motion.** Transitions are gone. The code edge follows the scroll, not the clock, as Table's does.
- **Tokens.** `check.mjs` reports 0 literals. There is one new token with a usage line, and no new colour pairing.

## What works well

- **The revision answers review 1 thoroughly.** The fold tables turn the MCP limits and the tool arguments into something a
  phone reader can use: limit, then value, then field, in order.
- **The phone contents are now a real control.** It has the chevron, the count, Close, and closes when a link is followed.
  Following a section link lands the heading at the top. This is a good pattern for the system.
- **Layout and colour are disciplined.** The pages are built from Table, Section, PageHeader, Details and Nav. They are
  neutral throughout, have no decoration, and look right in the dark theme on its own.
- **Copy says what is true**, and the code edge tells the truth about what is cut off.

## Housekeeping

- My server on port 18952 is stopped. I started no other server.
- Scratch, scripts, raw results and 122 images (26 MB) are in this folder.
- Nothing in `/home/user/viz-docs` or `/home/user/viz` was edited; `git status` is clean.
