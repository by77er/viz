# Two documentation pages say what becomes of OTLP histograms (2026-12-24)

**Status: pictures ready; not yet reviewed by anyone but the author.** Text only: no token, class or
component is new or changed. The decision is D108 in `design/DECISIONS.md`.

**Who reads it, and to do what.** Someone who has just pointed an OpenTelemetry SDK or Collector at viz
and wants to see how slow their requests are; or who sees nothing and wants to know what to change.

| Page | Before | After |
|---|---|---|
| `/docs/ingest`, under OpenTelemetry | one paragraph; its last sentences said that histograms and summaries are not stored | a section, "What metrics become": the mapping as a table, the settings for senders that were changed from the defaults, the latency query to copy, five rules, what to do when two libraries send the same gauge (with a Collector setting to copy), and who shows a refusal |
| `/docs/changelog` | "OTLP histograms, Prometheus native histograms and exemplars" under Being added | a line under Recent changes; native histograms and exemplars stay under Being added |

`compare/<page>-<theme>-<width>.png`: before (main, c98a86f) at the left, after at the right, both themes, 1440 and
400 px wide, cut to the part that differs, at one image pixel per CSS pixel. Made with
`design-system/tools/shots.mjs` on a GitHub runner, from the two `docs/site.json` files served as the gateway serves
them.

What to look at: the first table of this page's OpenTelemetry section and how it folds at 400 px, where each
row becomes the OpenTelemetry type with what viz makes of it below; and the three code strips that are
wider than a phone and scroll. The section is longer than its neighbours: five rules in one list, each with its
conclusion in bold so that they can be skimmed.
