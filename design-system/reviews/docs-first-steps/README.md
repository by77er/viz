# The documentation's first steps, and which scope a command needs (2027-01-01)

**Status: reviewed by someone who did not write it: approve with changes, no second look needed. All eight findings are repaired
([review.md](review.md)), and the pictures show the pages after that.**

Text and tables only: no token, class or component is new or changed.

**Who reads it, and to do what.** Someone who has just heard of viz and follows "Getting started" line by line; someone who copies
a command from "Dashboards and monitors" with the key that guide had them make; and someone whose program got an error from the
monitors API or from an agent's tool and looks it up.

| Where | Before | After |
|---|---|---|
| `/docs`, first paragraph and "The tenant" | what viz is for a reader who knows the words tenant and credential | what it does for whom, what to send data with, where all of it can be read and what the app and an agent work with, and a link to the first step; a tenant is explained where it is first needed |
| `/docs/getting-started`, the key | how a key is built; "create a key" for a reader who may not have one that may | three cases: whom to ask, how to make one with the first key of a tenant, and, for somebody who has neither, that there is no sign-up and where to look at viz without a key |
| | two lines to paste. In zsh, the shell of a Mac, the first fails at its comment; without bracketed paste the second is read as the key, and the key itself is then run as a command | one line that asks for the key, with the shells it is for |
| `/docs/getting-started`, what one should see | "An empty JSON object answers success." Nothing after the query | the answer, and what to do if it is not that |
| `/docs/dashboards-and-monitors` (`dashboards`, `monitors`) | three commands answer 403 to the key of the guide, and do not say why | the scopes that will do, above each of them, whether `admin` is one, and a link to where such a key is made; what to put in place of the example's dashboard |
| `/docs/errors-and-limits` | the monitors API's errors are missing | its form, and its codes, each with what to do; 410 in the table of retries |
| `/docs/mcp` | codes that a tool passes on from the control plane are missing | a second table, led in by a line; `/docs/errors-and-limits` has them already, and says so in a sentence |

Changed by a sentence and not pictured: the command under "Send alerts to several receivers" on `/docs/dashboards-and-monitors`, which came with the notifications (D112) and needs the same words, `/docs/query` (which answers say what they read), `/docs/mcp` (what a key that may not call a tool is told) and `/docs/mcp/tools`.

`compare/<name>-<theme>-<width>.png`: before (main) at the left, after at the right, both themes, 1440 and 400 px wide, at one image
pixel per CSS pixel. Made with `design-system/tools/shots.mjs` from the two `docs/site.json` files, served as the gateway serves them.
