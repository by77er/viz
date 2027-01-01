# The documentation in the order of what a reader wants to do (2027-01-01)

**Status: approved (`review-2.md`).** The first look rejected the words in three places (`review.md`); all sixteen findings of it are repaired, and the three small ones of the second too. Text, tables and the
order of the pages. One thing of the design system is new: the heading that an address names is marked, as a row of a table is (DT-9). No token and no class is new.

**Who reads it, and to do what.** Somebody who has one thing to do, often for the first time: send data from an application they wrote, make a dashboard, be
told in Slack, find out what an error message means. And an AI agent that reads the same pages as Markdown.

| Page | Before | After |
|---|---|---|
| `/docs` (`home`) | begins with what viz supports, and with agents | what viz does, then three ways to begin: a first number, what one already runs, an agent; how the parts fit; a table from "you want to" to the page |
| `/docs/concepts` (new) | the words were explained where they first came up, or nowhere | each word once: tenant, key, metric, series, span, dashboard, monitor, alert; what each part of the app does and cannot do yet; how fresh data is; what viz does not do |
| `/docs/from-an-application` (new), "Send from an application" | one paragraph on Send data | four environment variables, and a whole example each for Python and for Node.js, as they ran |
| `/docs/ingest` (`send-data`) | a table of addresses, then protocols | a table of what one runs, then a file for each; the addresses come after them |
| `/docs/dashboards`, `/docs/monitors`, `/docs/notifications` | one page, "Dashboards and monitors", 3,300 words; no command that makes either | three pages; each begins with one command that makes one, and its answer |
| `/docs/dashboards-and-monitors` (`moved-page`) | that page | stays at its address and leads on from each of its old headings |
| `/docs/keys-and-scopes` (`keys`), `/docs/control` (`settings`) | begin with the table of scopes, and with the routes of settings | begin with making a key, and with changing a setting |
| `/docs/troubleshooting` (new) | nothing but the tables of codes | viz's messages in their own words, and for each: what it means, whether data is lost, what to do |
| `/docs/errors-and-limits` (`error-codes`) | the shape of an error, retries, the codes by service, the limits | which requests to send again; the codes, by what one was doing; what an error looks like; a list of where the limits are |

Changed in a sentence or two and not pictured: Getting started ("What next" at its end), Connect an agent, Query, Changes and versions. `old-link` is what somebody sees who opens an old
address of a part that moved (`/docs/dashboards-and-monitors#delivery`); `python` and `missing-logs` are the two entries that the review's DT-3 and DT-2 asked for (Send from an application from "If it has no SDK
yet" on, Troubleshooting from "No error, and a metric is not there" on). `pics/` are the reviewer's own.

`compare/<name>-<theme>-<width>.png`: before (main, f07439bb) at the left, after at the right, both themes, 1440 and 400 px wide, one image pixel per CSS
pixel; the first 1,000 px of a page (1,200 on the phone). For Dashboards, Monitors and Notifications "before" is the part of the old page with that heading.
Made with `design-system/tools/shots.mjs compare` from the two `docs/site.json` files, served as the gateway serves them.
