# Public docs, review 3 (narrow re-review of review 2)

- Branch `claude/cloudflare-observability-platform-ibaqya-docs`, head `6aeffed`, diff `5f6dd2b..6aeffed`.
- Reviewer did not write the change. I checked the author's dispositions in `after-2/README.md` against my own renderings, not against the author's images.
- Rendered here: the site at `6aeffed` (`docs/site.json` plus a server that mirrors the gateway's 404 substitution, including `notFound.titles`). The app comes from the same worktree through a Vite dev server with a mock API.
- Viewports: 1500, 400 and 400 with a coarse pointer, in both themes. The regression probe also covered 320 coarse and zoom.
- Scripts and images: `scratchpad/docs-review-3/` (`probe.cjs`, `check.cjs`, `img/`).

## Verdict: approve

There are no blockers and no majors left. Review 2's blocker (N1) and its two majors (N2, N3) are fixed as rendered. The system change for N4 causes no regression in the app. What is left is nits and system follow-ups, and none of them blocks a merge.

## Checks run on 6aeffed

| Check | Result |
|---|---|
| `node design-system/tools/check.mjs` on components.css, tokens.json, docs/assets, docs/lib | Rendered audit: 31 previews, 0 failures. Contrast and structure: 890/890. Literal values: 0 |
| `docs/build.mjs --check` | `docs/site.json is current` |
| Regression probe: every page and the 404s, both themes, 1500 / 400 / 400c / 320c / zoom | No page overflow. No hidden or escaped table cells. No mono text heavier than 500. No page errors. With a finger: no hit area under 44 px and nothing covered. The 404 has 0 links inside a sentence |
| `git status` in `/home/user/viz-docs` after the review | clean |

## Review 2 findings

| # | Was | Status | Evidence |
|---|---|---|---|
| N1 | Blocker. The 404's way forward was a 20 px link inside a sentence | **Resolved** | At 400c the ways forward are a standalone list: "Errors, limits and retries" is 154x44 and "Overview" 62x44. Their words sit on the gutter. At fine pointers they are 18 px tall, as expected. `img/404-400c-light.png`, `after-2/docs-404-400-coarse-dark.png` |
| N2 | Major. Mono text at 600 in folded table keys | **Resolved** | Code in keys renders as JetBrains Mono 500 at every width. The sans key is 600 folded and 400 wide. `audit.mjs` now has a guard against mono heavier than 500. `img/table-codes-*`, `after-2/docs-table-400-coarse-light.png` |
| N3 | Major. The contents column cut the right side of the focus ring at 1500 | **Resolved** (nit R3-1) | Holds for top-level links and the sub-link `#scopes`, in both themes. The ring's right edge is at 252, the same as the clip edge, so the ring is drawn whole. `img/ring-toc-*`, `img/ring-toc-sub-dark.png` |
| N4 | Minor. Short standalone links under 44 px wide with a finger | **Resolved in the system** | The coarse `.vz-link` rule now adds `min-width: var(--control-touch)`. In the docs, 19 standalone links, none under 44 px. App views checked at 1500, 400 and 400c, both themes: Help, a Monitor page, Explore and the Dashboards list. Every standalone link is already 44 px or wider (Help: Overview 62x44, Reference 66x44; Monitor: Open in Explore 103x44, Open the runbook 118x44; Explore: five examples 99–153 px wide). So the rule changes nothing there: "changed by min-width: none" in every view, and the words stay at the start. **No regression.** `img/app-*-400c-*.png` |
| N5 | Minor. The fold summary was in a muted colour and had no chevron | **Resolved** | The summary reads "Show the input schema (JSON)" in `ink` and has the shared chevron. It is 224x24 fine and 224x44 coarse. The inner label is "JSON". `img/tools-fold-closed-*`, `img/tools-fold-open-*` |
| N6 | Minor. The 404's words | **Resolved** | "No page at this address". Under it: "`/docs/errors` is not a page." Then one sentence pointing to the contents, then the list. `img/404-*` |
| N7 | Nit. The "viz" mark did not line up | **Resolved** | The words are at x=16, the box at 12 and the title at 16 |
| N8 | Minor. "Close contents" was crowded by the last item with a finger | **Resolved** | "Changes and versions" has a 44 px hit area. "Close contents" is 109x45 and set off by `space-3`. `after-2/docs-contents-400-coarse-open-end-*` |
| N9 | Minor. URLs and dates broke at bad places | **Resolved** | No host breaks after a `.`. All 6 dates stay whole (`vz-docs-nowrap`). The connector URL still takes two lines at 1500, but it breaks as `https://` / `viz.bitcru.sh/mcp`, at a joint, which is acceptable. `img/mcp-endpoint-400c-light.png`, `img/mcp-clients-1500-light.png` |
| N10 | Minor. Tool headings were too weak to scan the catalog | **Resolved** (nit R3-2) | Tool names are now `heading` (600 20/26) over 15 px prose, with an "Arguments:" lead or "It takes no arguments." The per-tool Sections part was skipped, and I accept that. `img/tools-mid-*` |
| N11 | Minor. I asked for the bar to mark both Documentation and the section | **Accepted as a deviation** | The author marks one item: "MCP" on `/docs/mcp*` and "Documentation" everywhere else (`page` on the section root, `true` below it). The 404 marks Documentation. Current items are drawn at 600. The Nav component marks one current section, and two current items would contradict it. The contents column already shows the page, so nothing is lost. |
| N12 | Nit | Skipped by the author. Accepted, it does not block | — |
| N13 | Minor. Enum values were plain text | **Resolved** | The `lang` type cell reads `"promql"`, `"traceql"`, `"logql"`, each as code. `img/tools-mid-*` |
| N14, N15 | Nit and system follow-up | Unchanged, as review 2 accepted. Hover fills under touch (N15) stay a system follow-up | — |

## Remaining nits (none blocks)

- **R3-1 · Detail · nit.** The contents focus ring is now whole, but its right edge touches the column's clip edge with nothing to spare (252 = 252). If the ring width or the column padding changes, it will clip again.
  - Fix: right padding of `space-2`, or `outline-offset` that lands inside the box.
  - Evidence: `img/ring-toc-1500-*.png`, `after-2/docs-contents-1500-focus-last-*`.
- **R3-2 · Words · nit.** Each tool has three nearly identical labels close together: the lead "Arguments:", the table's head "Argument", and the example block's label "Arguments".
  - Fix: drop the lead when a table follows and keep "It takes no arguments." for the empty case. Or name the example "Example call".
  - Evidence: `img/tools-mid-1500-light.png`.

## System follow-ups (not this change)

- R9: the line length at 1500 is about 91–93 characters. This comes from the `measure` token (68ch), as review 2 noted.
- N15: hover fills under a coarse pointer.
- The folded Table's "Actions…" button lies under its key link's hit area. The author found this, and it is also on origin/main.
- The coarse `min-width` on standalone links is now a system rule. Any future standalone link shorter than 44 px will become 44 px wide with its words at the start. I judged that acceptable here, but it should go into the system README's Touch rule, so nobody is surprised by it.
