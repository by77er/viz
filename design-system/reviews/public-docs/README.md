# Public docs (2026-12-10)

The owner: "How can I make sure that the website is immediately mappable and obvious for agents that might want to access its
MCP? I would love it if we could include a robust documentation section that is public, not only about the API, but also the
MCP." Decision D98; what is served and how it is generated is in `docs/README.md`.

**Who is looking, and what are they trying to do.** Two readers. A person who has been given the address and has no key yet:
they want to know what viz is, how to send it data and how to connect an agent, and to copy a command that works. An agent
given only `https://viz.bitcru.sh`: it wants the MCP endpoint, how to authenticate, which scopes to ask for and what each tool
takes, without running script and without guessing. The second reader is served by the Markdown twins, `/llms.txt` and the
headers; these images are for the first.

**Review status: pending.** No independent design review has been done yet. The images, the running view (`docs/build.mjs`,
then any static server over `docs/site.json`, or `wrangler dev` of the gateway) and the design system are ready for a
reviewer who did not write the change. This change does not merge on its own: the owner or the coordinator asks for the review.

## What changed

- **New component, Docs** (`project/components/Docs/`): a contents column beside one page; below 640 px a closed "Contents"
  disclosure above the page; code blocks with a label and a Copy button that only the script shows; reference tables whose
  cells wrap. No new tokens. No new colour pairing (ink and ink-secondary on ground, sunken and pressed are already checked).
  No z-index and no layer: the contents are sticky in their own column and overlap nothing (D96's layer rules do not apply).
- **New pages**, `/docs` and twelve more, generated from Markdown into the design system's classes only: PageHeader, Section,
  Table, the top bar (Nav), links. One stylesheet (the design system's own bundle) and one 3 KB deferred script.
- **Help** gains a first section, Documentation, of three links (`vz-links`), and a link to Keys and scopes in its API keys
  section. The top bar is unchanged: Help is where a person looks for how-to, and the bar's two fixed rows below 640 px (D92)
  have no room for a fifth section.

## Images

Before and after, same mock data, both themes:

- `compare/help-*`: Help, before (main at 60dc3ac) and after, at 1440 and at 400 px with a finger.

New views (there is no before), both themes, at 1440 and 400 px, and at 400 px with a finger (`-400-coarse-`):

- `after/docs-index-*`: the overview, a full screen.
- `after/docs-mcp-*`: the MCP page: prose, client snippets (code blocks), the scope table; `-1440-full-` is the whole page.
- `after/docs-errors-*` and `after/docs-reference-*`: long reference tables.
- `after/docs-contents-400-coarse-open-*`: the contents opened on a phone; `after/docs-contents-1440-copy-focus-*`: a Copy
  button with keyboard focus.

Not pictured: an empty state and an error state, because a docs page has neither (a path that is not a page is the gateway's
JSON 404, the same as every other unknown path); a dialog, because the docs have none.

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

- `node design-system/tools/check.mjs` over the changed files (`app/index.html`, `app/src/shell/HelpPage.tsx`,
  `design-system/src/components.css`, the bundle, `Docs/preview.html`, `docs/assets/docs.js`): contrast and structure 888/888, 0 literal values in 5 files, and the rendered audit of 31 previews (Docs
  among them) in both themes, at rest, hover, press and a finger's press: 0 failures. The generated `bundle.css` is not
  passed: it holds the token definitions themselves.
- `docs/test/render.test.mjs`: every generated page uses only design-system classes (`vz`, `vz-*`), with no inline style,
  `<style>` or event attribute; the page policy forbids inline script and style, so the gateway would refuse either anyway.
- `tools/shots.mjs` audit on every capture: no page errors and no hit area under 44 px with a coarse pointer. Layout shift 0
  in every load below.
- The audit reports the closed contents' links as "covered" at 400 px. They are inside a closed `<details>`, so nothing can
  reach them. Checked in Chromium: Tab skips all of them, and none is visible. With the contents open
  (`after/docs-contents-400-coarse-open-*`), the audit finds 19 hit areas, none covered. This is the tool reading a closed
  disclosure, not a defect.
- One finding is left for the reviewer: in prose, a long inline code span wraps where the line ends, mid-code (the VS Code key
  note on the MCP page, `after/docs-mcp-1440-full-*`).

## Measurements

Measured here (Chromium against a local server over `docs/site.json`, 2026-12-10, 4 cores, 1-minute load at most 2.15),
not on Cloudflare. Script: `measure.cjs`, kept with the raw numbers in `measurements.json`. Each paint is 9 cold loads, each
in a new browser context, shown as median / p75 / worst in ms. The first `/docs` load at 1440 (216 ms) is the browser
warming up. "Slow" means 400 px wide, 150 ms RTT, 1.6 Mbit/s down, CPU slowed 4x. The local server does not compress, so
slow loads transfer raw bytes and are pessimistic.

Weight is every response a cold load fetches, in KB, raw / gzip -9 (fonts are WOFF2 and counted as is). Of each total,
129 KB is the two fonts and 21 KB (gzip) is the stylesheet. Both have content-hashed names and are cached immutable, so a
second page costs its HTML only.

| Page | HTML | Whole load | First paint, local 1440 | First paint, slow | Largest paint, slow | Layout shift |
|---|---|---|---|---|---|---|
| `/docs` | 6.8 / 2.3 | 231 / 154 | 56 / 60 / 216 | 1236 / 1248 / 1276 | 1236 / 1248 / 1276 | 0 |
| `/docs/mcp` | 31.4 / 8.1 | 256 / 160 | 64 / 72 / 80 | 1272 / 1280 / 1300 | 1272 / 1280 / 1300 | 0 |
| `/docs/mcp/tools` | 98.8 / 12.0 | 323 / 164 | 100 / 100 / 128 | 1620 / 1648 / 1664 | 1620 / 1648 / 1664 | 0 |
| `/docs/errors-and-limits` | 13.4 / 3.1 | 238 / 155 | 68 / 68 / 76 | 1252 / 1260 / 1292 | 1252 / 1260 / 1292 | 0 |
| `/docs/reference` | 17.0 / 2.8 | 241 / 154 | 68 / 68 / 76 | 1252 / 1268 / 1312 | 1252 / 1268 / 1312 | 0 |

The design system's budgets cover interaction (README, "Responsiveness and feedback"). The only interactive parts of a docs
page are Copy and the native contents disclosure. A static page's first paint has no budget row, so these numbers are a
record, not a pass. The rows that do apply: script is 1.4 KB gzip (the limit is 200 KB), and layout shift is 0 (the limit
is 0.05). The run differs from `tools/speed.mjs` (9 runs, not 20; a local server; no calibration task), and it measures
paint only, not input.
