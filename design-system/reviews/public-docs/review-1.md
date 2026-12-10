# Design review: public docs (`/docs`) and Help's Documentation section

Reviewer: independent; did not write the change and was not given the author's reasoning. Date 2026-12-10.
Branch `claude/cloudflare-observability-platform-ibaqya-docs` (head e2d1f69), diffed against `origin/main`.
Ground truth: `design-system/project/{tokens.json,README.md,method.md,review.md}`, AGENTS.md "Design changes".

## Verdict: **reject**

There are two blockers (R1 Narrow and zoom, R2 Tokens) and five majors. Under `review.md`, any blocker, or three or more majors,
is a reject. Most fixes are small and local to `components.css`, the generator and the gateway. The pages then need to be
re-imaged and reviewed again.

## How this was reviewed

- I looked at all 34 images in `design-system/reviews/public-docs/{after,compare}/`.
- I served `docs/site.json` with the helper `site-server.mjs` on 127.0.0.1:18943 and drove Chromium (Playwright), under the
  machine lock. Scripts are in this folder: `probe.cjs`, `shots.cjs`, `rhythm.cjs`, `cpl.cjs`, `cols.cjs`, `nums.cjs`. Raw
  results are in `probe.json` and `contrast.json`. My own screenshots are `*.png` here.
- Coverage: all 13 pages, both themes, at 1440, 400 (fine pointer), 400 and 320 (coarse pointer with touch and `isMobile`),
  and 720 px at device scale 2 as a stand-in for 200% zoom. I measured horizontal overflow, columns hidden inside table
  wraps, code that overflows, hit areas, the Tab sequence with its painted ring, the accessibility tree of the contents,
  contrast as rendered, characters per line, vertical rhythm, numeric columns, and the page without script.
- Measured here, in local Chromium. None of it was measured on Cloudflare.

## Findings

### R1. Reference tables hide the columns they exist for at 400 px. **Blocker.** Rubric: Narrow and zoom.
- **Where seen.**
  - `/docs/mcp`, 400 px coarse: my images `mcp-400c-tokens-light.png`, `mcp-400c-oauth-limits-dark.png` and
    `mcp-400c-limits-light.png`.
  - `/docs/mcp/tools`, 400 px coarse: `tools-400c-mid-light.png`.
  - `/docs`, 400 px coarse: `index-400c-table-light.png`, and the author's `after/docs-index-400-light.png`.
  - `/docs/errors-and-limits`, 400 px: the author's `after/docs-errors-400-light.png` and `-400-coarse-dark.png`.
- **What is wrong.** The page itself never scrolls sideways (0 px on every page, at 320 to 1440 px and at 200%). The tables
  inside their wraps, measured at 400 px coarse in `cols.cjs`:
  - **MCP, "Tokens" and "What is counted".** The first column is `nowrap` and holds prose ("How long a replaced refresh
    token is remembered, so that its reuse revokes the grant"). It is 567 to 599 px wide in a 352 px wrap. **Value / Field**
    and **Requests / Per** start at x = 567 and 599: entirely hidden. The Limit text is cut by the edge mid-word. These are
    the numbers the tables exist to give.
  - **MCP tool catalog, every Argument table.** "What it is" starts at x = 330 of 352. About 22 px are visible, so every
    argument's description is unreadable one letter per line. "Default max_tokens" and "Needs" are cut.
  - **Overview, "Where things are".** "Read" (the links to the pages, the overview's main path) is cut mid-word ("Dashboard
    and monito", "Settings an audit"). "Endpoint" is hidden, and each row is about 140 px tall from the hidden column's wrap.
  - **Errors, "The shape of an error".** The prose first column is `nowrap` at 227 px, leaving "Error body" 123 px. The
    JSON breaks character by character ("application/p / roblem+json", "bitcru.sh/pro / blems/").
  - Counts: 39 tables overflow on 400 px pages, 59 at 320 px.
- **Why it fails.** It breaks "no columns a list exists for behind a sideways scroll" and "a word cut by an edge"
  (Responsiveness, "Every form factor"). It also breaks the Table rule that a table read row by row folds below
  `breakpoint-narrow` and never scrolls sideways. These tables are read row by row: limit, value, field.
- **Suggested fix.**
  1. Below `breakpoint-narrow`, have the generator emit the system's folding Table: `data-fold`, the first cell as
     `td[data-key]`, the other cells as the second line. A 2-column key/value table can stack instead, key above value.
     Neither needs a new component.
  2. Drop `.vz-docs-table td:first-child { white-space: nowrap }`, or apply it only when the first column is an identifier
     (a path or a code), never prose.
  3. In cells, use `overflow-wrap: break-word` rather than `anywhere`, so a column's minimum width is a whole word (see R8).
  4. Re-image every table at 400 and 320 px coarse, the MCP limits and the tool catalog's argument tables included.

### R2. A literal length, `100vh`, is let through with `token-lint-ignore`. **Blocker.** Rubric: Tokens.
- **Where seen.** `design-system/src/components.css:413`, `.vz-docs-toc { … max-height: 100vh; /* token-lint-ignore: … */ }`.
  It is copied into `bundle.css`, `dist/viz.css` and `dist/reference.html`.
- **What is wrong.** `100vh` is not among the exceptions in `tools/lib/lint.mjs`: 0%, 50% and 100% are allowed only as
  geometry. It is the first `token-lint-ignore` anywhere in the product's component CSS. The other ignores are in review
  tooling or are not CSS. The rubric says a literal that `check.mjs` misses "is still this row's failure", and the check's
  pass "alone does not answer the question".
- **Suggested fix.** Add a token in `tokens.json`, in this PR as AGENTS.md "Design changes" 8 requires. For example
  `viewport-block: 100dvh`, with usage "the height of the screen, for a column that scrolls on its own". Use it here and
  remove the ignore. `dvh` is also the correct unit where browser chrome resizes the viewport.

### R3. Code blocks scroll sideways with no sign that there is more. **Major.** Rubric: System (the system's scroll edge is not reused).
- **Where seen.** `/docs` and `/docs/mcp` at 400 px, both pointers, both themes. Author's images:
  `after/docs-index-400-*.png` (`claude mcp add --transport http viz https:/` stops at the frame) and
  `after/docs-mcp-400-*.png`. Mine: `mcp-400c-vscode-light.png` (the `mcp.json` URL is cut at `"https:`).
- **What is wrong.** In `probe.json`, 10 of the code blocks on `/docs/mcp` overflow at 400 px, 18 on the tool catalog, and
  4 on Getting started (one by 1,865 px). On a touch screen the scrollbar is an overlay and is hidden until scrolled, so a
  reader sees a command or URL that looks complete but is cut at the frame, mid-URL.
  - The README rule: "a strip that scrolls (a table, tabs, and the navigation…) shows a `rule-control` edge at its right
    while there is more to see".
  - The system has that edge (`.vz-table-wrap, .vz-nav, .vz-tabs` with `vz-scroll-edge`), but `.vz-docs-code pre` does
    not use it.
  - Without script, Copy is hidden, so selecting a cut line is the only way to take it.
- **Suggested fix.** Add `.vz-docs-code pre` to the selector at `components.css:148`: its `border-right` animation and the
  reduced-motion exception at line 16. Keep the hairline `rule` border on the other three sides, or draw the edge inside
  the hairline. Re-image at 400 px.

### R4. The default 8 px body margin is never reset, so the docs gutter is wrong. **Major.** Rubric: System (a screen gets margins of its own).
- **Where seen.** Every docs page, every width. `probe.json` records `bodyMargin: 8px` on all 104 page loads. It is visible
  in the author's `after/docs-index-1440-*.png`, where the nav's hairline stops 8 px short of both window edges, unlike the
  app in `compare/help-1440-*.png`.
- **What is wrong.** Layout: "The page gutter is `space-6` on wide screens and `space-4` below 640px".
  - Measured: the nav starts 8 px from each edge, the contents at 32 px (not 24), and the page title at 24 px at 400 px
    (not 16).
  - At 400 px the text column is 352 px instead of 368 px, 16 px lost on the narrowest screens. Some of R1's overflow is
    these 16 px.
  - The app gets `body { margin: 0 }` from `app/src/app.css`. The docs page loads only the system bundle, so the system's
    own Docs layout does not hold on the page it was made for.
- **Suggested fix.** Reset it in the system, not in the page (the page's CSP forbids inline style anyway): for example
  `html.vz > body { margin: 0; }` in `components.css`, which the app can then drop. Re-image, since every docs image moves
  by 8 px.

### R5. Below 640 px the closed "Contents" does not look like something to press. **Major.** Rubric: States (rest state of an interactive element).
- **Where seen.** Every page at 400 px, both pointers. Author's `after/docs-*-400*.png`. Mine: `errors-400c-closed-*.png`.
- **What is wrong.**
  - The summary is `display: flex`, which removes the disclosure marker (`::marker` content resolves to `normal`). What is
    left is the bold noun "Contents" between two hairlines, which reads as a section heading.
  - On a phone this disclosure is the only way to reach 11 of the 13 pages; the bar offers only Documentation and MCP.
  - Nothing says it opens, how many entries it holds, or that it is closed.
  - The README asks every interactive element to define its rest state. The page's other expanders, Copy and the nav, are
    plainly controls.
- **Suggested fix.**
  - Draw a marker before the word, in `ink`, sized with `icon`, the same way the select's arrow or the tree toggle is
    drawn. Turn it when `[open]`.
  - Consider "Contents · 13 pages" or "All pages" in `ui`, with the marker.
  - In the open state (`errors-400c-open-*.png`), repeat the summary as a way back. A person who has scrolled the 13
    entries and 6 section links has to scroll back up to close it. Alternatively, close it when a same-page anchor is
    followed.

### R6. A mistyped or stale docs address gives a person raw JSON. **Major.** Rubric: States (error).
- **Where seen.** `deploy/gateway/src/site.ts`, `siteResponse`, returns `null` for `/docs/<unknown>`.
  `deploy/gateway/src/index.ts:521` then answers `notFound()`: `{"status":"error","errorType":"not_found",…,"entrypoints":[…]}`.
  This is not imaged; the author notes there is no error state.
- **What is wrong.** The docs are for "a person who has been given the address and has no key". Their error state is a
  link that has moved (`/docs/errors` for `/docs/errors-and-limits`) or a slug typed by hand, and they get a JSON body with
  no contents and no way back.
  - I do not count the error state as *missing*. The JSON has the message and the entry points, which are true and
    actionable for an agent. That is why this is major and not a blocker.
  - But it is not designed for the reader the docs serve. States require the message, then what to change.
- **Suggested fix.**
  - Under `/docs/`, when Accept prefers `text/html`, answer 404 with a generated docs page. It keeps the contents, the
    title "No page at this address", one sentence ("/docs/x is not a page. The contents list every page."), a link to
    `/docs`, and the nearest slug if one is close.
  - Keep the JSON for every other Accept.
  - Image it in both themes at both widths.

### R7. Columns of bare numbers are in the sans and left-aligned. **Major.** Rubric: Type.
- **Where seen.** At 1440, as rendered (`nums.cjs`):
  - `/docs/mcp` "What is counted" → **Requests** (120, 1,200, 6,000…).
  - `/docs/errors-and-limits` **Status** and **HTTP status**, three tables.
  - `/docs/query` **HTTP status**.
  - `/docs/mcp/tools` **Default max_tokens**, 14 tables.
  - Every one is `text-align: start` in Schibsted Grotesk.
  - Also visible in the author's `after/docs-errors-1440-*.png` (Retries: "400, 404, 405…" in sans).
- **What is wrong.** Type: "Numbers in tables use `mono` and align right (checked as rendered for every column of bare
  numbers on every page)".
  - The status codes are also identifiers a reader matches against a response.
  - The "Value" columns of mixed units (10 min, 1 h, 8 KiB, 50) are left-aligned with each unit, which the exception
    allows. Their bare counts are still in the sans.
- **Suggested fix.**
  - In the generator, mark a column whose cells are all numbers (digits, separators and an optional unit) with the
    system's numeric cell: `vz-num`, right-aligned, the unit in the head.
  - Set HTTP statuses and codes as `code`, the way the Code column already is.
  - A Markdown alignment hint (`---:`) would let the author state it.

### R8. Inline code: `overflow-wrap: anywhere` splits identifiers mid-word. The JSON fragment on the MCP page should be a block. **Minor.** Rubric: Detail.
- **Where seen.**
  - The known VS Code note on `/docs/mcp` at 1440: the author's `after/docs-mcp-1440-full-*`, my `mcp-1440-vscode-light.png`.
  - The same note at 400: `mcp-400c-vscode-light.png`.
  - The Endpoint table's URL at 400: the author's `after/docs-mcp-400-light.png`, `https://viz.bitcru.sh/m` / `cp`.
  - The Errors table at 400: see R1.
- **Judgement on the known issue.**
  - At 1440 the span `"headers": { "Authorization": "Bearer ${input:viz-key}" }` breaks at a space inside the code. That
    is ordinary for a span with spaces in it, and the copied text is intact. The visible harm is a lone `}` opening the
    next line. **Acceptable at 1440.**
  - It is **not acceptable at 400 px**, where `anywhere` cuts tokens with no space at all. The MCP endpoint, the one string
    a person types into a client, is drawn as `…/m` + `cp`.
- **Suggested fix.**
  - Use `overflow-wrap: break-word` on inline code, so it breaks only when a token cannot fit its line. This also gives
    table columns a whole-word minimum width (R1).
  - Have the generator insert `<wbr>` after `/`, `.`, `?`, `&` and `,` in code spans, so long URLs and paths break at their
    joints.
  - Move the VS Code fragment, and the similar Cursor one, into a code block with a Copy button. They are text the reader
    pastes into a file.

### R9. Prose runs 83 to 92 characters per line, at `ui` size. **Minor** for this change; a follow-up for the system. Rubric: Type (measure).
- **Where seen.** `/docs`, `/docs/mcp`, `/docs/getting-started` and `/docs/ingest` at 1440: the median of full lines is 83,
  84, 86 and 77 characters, the maximum 92 (`cpl.cjs`). The font is `14px/20px` (`ui`).
- **What is wrong.** Type says "Use `body` for prose, at a measure of 60 to 72 characters". `measure` is `68ch`; the width
  of "0" in Schibsted is wider than its average letter, so 68ch holds about 83 characters.
  - The docs use the system's prose class `vz-text` faithfully, and the app's Help is the same (`compare/help-1440-*`).
    The defect is mostly in the system, not in this change.
  - The docs are the system's first long-form reading surface, where it matters most.
- **Suggested fix.**
  - For the system, express `measure` in a unit that yields 60 to 72 characters in this face (about `56ch`).
  - For Docs, set its prose (`.vz-docs-page .vz-text`, its lists) in `body` (15/24), which the rule asks for.
  - Record this as a follow-up if it is not fixed here.

### R10. At 1440, Copy sits about 1,100 px from what it copies. **Minor.** Rubric: Detail.
- **Where seen.** The author's `after/docs-index-1440-*` and `after/docs-contents-1440-copy-focus-*`; `/docs/mcp` at 1440.
- **What is wrong.** Code blocks span the full 1,124 px column while prose stops at 582 px. Copy is pinned to the far
  right, so the label ("Claude Code") and the button that acts on it are a screen apart, and a short command sits in a
  mostly empty well.
- **Suggested fix.** Cap `.vz-docs-code` at a width derived from tokens, for example the larger of `measure` and the
  block's content (`width: fit-content; min-width: min(100%, var(--measure)); max-width: 100%`). Copy then stays near the
  code, while a long block still uses the column.

### R11. With a finger, a link cell drops below its row's baseline, and a comma takes a line of its own. **Minor.** Rubric: Detail.
- **Where seen.** `/docs`, "Where things are", 400 px coarse: my `index-400c-table-light.png`.
- **What is wrong.**
  - Under a coarse pointer a standalone link is `inline-flex` 44 px tall with its text centred. The row's other cells are
    `vertical-align: top`, so "Send data" sits about 12 px below "Send metrics, traces or logs".
  - Two links in one cell ("Keys and scopes, Settings and audit") stack with the comma alone between them.
- **Suggested fix.**
  - Align the link's text to the top of its 44 px area in docs tables (`align-items: flex-start` with a top padding equal
    to the cell's), or reserve the height on the row instead.
  - Write two destinations as a list in the cell (`vz-links`), or split the row.

### R12. Help: link names do not match the pages they open, and the second change is not imaged. **Minor.** Rubric: Words.
- **Where seen.** `compare/help-1440-*.png` and `compare/help-400-coarse-*.png`; `app/src/shell/HelpPage.tsx`.
- **What is wrong.**
  - The section "Documentation" starts with a link also named "Documentation".
  - "Connect an agent (MCP)" opens a page titled "Connect an agent over MCP", and "API reference" opens "Reference".
  - The added link in the API keys section ("Keys and scopes") is below the fold of every compare image, so that change has
    no before/after.
- **Suggested fix.**
  - Use the destination titles: "Overview" (or "Read the documentation"), "Connect an agent over MCP", "Reference".
  - Add a compare crop of the API keys section.

### R13. The longest page (MCP tool catalog: 39,329 px at 1440, 53,060 px at 400) has no way into it but its first table. **Minor.** Rubric: Purpose / Detail.
- **Where seen.** `/docs/mcp/tools` at 1440: `tools-1440-top-*.png` and `tools-1440-mid-dark.png`.
- **What is wrong.**
  - The contents list only "What every tool returns" and "Tools"; none of the 14 tools is listed. Deep in the page, nothing
    says which tool you are in.
  - On my mid-page screenshot the tool's heading is off screen, and two tables (Needs/Annotations and the arguments) sit
    `space-3` apart with no heading between them.
  - Most of the length is the Input schema blocks, which repeat the Arguments table for a human reader. Agents have
    `tools.json` and the Markdown twin.
  - The Annotations cell writes identifiers (`readOnlyHint: true, …`) in sans.
- **Suggested fix.**
  - List each tool under "Tools" in the contents.
  - Put the Input schema in a closed `vz-details` ("Input schema (JSON)"), with its Copy button inside.
  - Set annotations as code.

### R14. The Reference page promises "the scope it needs", but its first two tables have no Scope column. **Minor.** Rubric: Words.
- **Where seen.** `/docs/reference` at 1440: the author's `after/docs-reference-1440-*`.
- **What is wrong.** The description says "Every route viz answers, by API, with the scope it needs". Ingest and Query list
  Path | Signal only, with no Method and no Scope. Control plane and Monitors have both, so the reader cannot tell what key an
  ingest route takes.
- **Suggested fix.** Give every route table the same columns (Method, Path, Scope, What it does), or reword the
  description.

### R15. "viz" in the docs bar is not a link. **Nit.** Rubric: Detail.
- **Where seen.** `<span class="vz-nav-name">viz</span>` in `docs/lib/page.mjs`, every image.
- **Suggested fix.** Link it to `/docs`, or leave it as it is in the app, but decide on purpose: visitors expect the name to
  go home.

### R16. Every code block is a Tab stop, even when it does not scroll, and it has no name. **Nit.** Rubric: Keyboard / Screen reader.
- **Where seen.** `/docs/mcp` at 1440, my `kbd-pre-light.png`. The tool catalog has 36 code blocks, so about 72 stops with
  their Copy buttons.
- **What is wrong.** The ring paints correctly (2 px `focus`, offset 2 px; 5.6:1 light, 6:1 dark). The focusable `pre` has
  no role or name, so a screen reader announces it as bare text.
- **Suggested fix.**
  - Give the `pre` `role="region"` and an `aria-label` from its label ("Shell code", "mcp.json code").
  - Optionally, have the script remove `tabindex` where `scrollWidth <= clientWidth`. Without script it stays, as now.

### R17. Images: 1440, not 1500; no 200% zoom or greyscale image. **Nit.** Rubric: process (AGENTS.md "Design changes" 4; method "Compose before judging").
- **What is wrong.** AGENTS.md asks for composition at 1500 and 400 px. The method also asks for 200% zoom and a greyscale
  copy for Hierarchy.
- **What I checked myself.** At 720 px with device scale 2, nothing scrolls sideways (`mcp-720-zoom.png`). Hierarchy in
  greyscale reads title, description, then the first command, as the author intends.
- **Suggested fix.** Add these images in the re-image round.

### R18. Without `::details-content`, the wide layout shows a closed "Contents" in an empty 252 px column. **Nit.** Rubric: Detail.
- **Where seen.** `components.css` docs block. I read the code; it is not reproducible in this Chromium, which supports the
  pseudo-element.
- **Suggested fix.** In the fallback, either open the details on wide screens from the script, or collapse the column to
  one track so the page is not offset by an empty column.

## Checked and passing

- **Contrast**, as rendered, both themes (`contrast.json`):
  - Contents links: 9.3 light, 9.4 dark. Current page: 18.9 / 16.7.
  - Code on `sunken`: 17.3 / 17.7. Table heads: 8.5 / 10.0. Code label and description: 9.3 / 9.4.
  - Copy border: 3.45 / 3.78. Focus ring well above 3:1.
- **Touch.** At 400 and 320 px coarse every control has a 44 px hit area: contents rows, summary, "This page as Markdown",
  nav, table-cell links, and Copy (the system's `::after` hit area inside a 44 px code head). Only links in running text
  are under 44 px, and those are exempt. Every page's main path is a standalone link or control: the bar's MCP link, the
  contents, Copy.
- **No sideways page scroll** on any page, at 320 to 1440 px, either pointer, or at 200%.
- **Keyboard.** The skip link comes first, then the bar, the contents in order, the page head, then the page. The ring
  shows throughout. Tab skips the closed contents' links at 400 px, as the author says. At 1440 the contents are in the
  accessibility tree as a navigation landmark ("Documentation").
- **Rhythm** matches the app's: `space-6` from the head to the first region, `space-8` between sections, and `space-3`
  from a heading to its content, at 1440 and at 400.
- **Without script**, the Copy buttons stay `hidden` and the page is complete.

## What works well

- **The first screen serves both readers.**
  - A person at `/docs` learns in one screen what viz is (one sentence) and how to connect an agent: the endpoint in mono,
    then one install command with Copy.
  - An agent gets the same from `<link rel="alternate" type="text/markdown">`, `/llms.txt`, `service-desc`, `api-catalog`
    and the `Link` headers, without running script or reading the visual page.
  - "This page as Markdown" is a plain, honest link in the page head.
- **Disciplined use of the system.**
  - PageHeader, Section, Table, Nav and links are used as they are. Color stays neutral: no blue button, no tinted wells,
    no decoration. The type styles are all defined ones.
  - The generator's test forbids inline style and script, and the page's CSP backs that up.
- **The 1440 layout reads well.** The contents column is quiet in `ink-secondary`, the current page is in `ink` and
  `ui-strong`, and section links are indented under it. Sticky contents keep the reader oriented on long pages.
- **The dark theme stands on its own.** Wells recede rather than glow, and the table heads and code wells stay in
  `sunken`.
- **Copy says what is true.** "Copied" only after the clipboard accepts, "Select and copy" when it refuses, and the
  accessible name says what was copied.
- **Help's addition is small and well placed.** One section of three links. The bar is untouched, which respects the
  two-row bar at 400 px (D92).
- **Weight is low and the layout is stable.** Pages load 2 to 12 KB of HTML (gzip) plus cached assets, and the layout shift
  is 0. That is the author's measurement; I did not re-measure timings.

## Housekeeping

- The server I started (port 18943) is stopped.
- My screenshots and scripts are kept in this folder (3.8 MB).
- Nothing in `/home/user/viz-docs` or `/home/user/viz` was edited.
