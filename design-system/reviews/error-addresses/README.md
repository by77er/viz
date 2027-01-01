# Where the address in an error leads (2027-01-01)

**Status: reviewed by someone who did not write it: approve with changes, no second look needed. All eight findings are repaired
([review.md](review.md)), and the pictures show the page after that.**

**Who reads it, and to do what.** Somebody whose program got an error from the control plane or the agent JSON API. They have the
body, or a line of it in a log, and follow the address in `type` to learn what to do.

| Where | Before | After |
|---|---|---|
| `/problems/<code>`, opened in a browser (`missing-scope`) | the gateway's JSON for a path that nobody answers | the table of codes, with the row of this code in view and marked |
| The same with a code that viz does not have (`no-such-code`) | the same JSON | the documentation's page for an unknown address, which offers the errors page |
| `/docs/errors-and-limits`, the codes of the control plane and of the agents' tools (`errors-and-limits`) | the code and its HTTP status | and what to do about it |

**A component changes:** the row of a table that the page's address names looks like the row whose detail is shown (`rule` fill, an `ink`
edge on its key; `design-system/project/components/Table/README.md`), and is scrolled to with the rows above it still in view. With forced
colors, where fills and shadows are gone, the key of both has an outline. No token is new, and
the pairings are those of the row whose detail is shown, which `check.mjs` has.

The words in the last column say the next step first and the reason after it, if it needs one. A row has no links: with a finger a link in a
sentence would push its lines apart. Where the scopes and the tools are listed stands above and below the tables.

`compare/<name>-<theme>-<width>.png`: before (main) at the left, after at the right, both themes, 1440 and 400 px wide, at one image
pixel per CSS pixel. `errors-and-limits` shows the codes of the control plane; those of the agents' tools look the same.
