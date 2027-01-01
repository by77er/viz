# Where the address in an error leads: independent design review

Looked at: `/docs/errors-and-limits` at 59d66ada, running, and the images in `design-system/reviews/error-addresses/`.
Judged against the design system of the same tree (`README.md`, `method.md`, `review.md`). The reviewer did not write the change.

## Verdict: approve with changes

No blocker, one major, five minors, two nits. The major is the wording of one row, and its repair is given below; with it made, no
second look is needed. The row is found at once and clearly marked. The table reads well at every width.

## Major

**F1. `confirmation-required` can lead somebody to delete data they did not mean to delete.**
Rubric: Words. Image: `errors-and-limits-*`, row `confirmation-required`.
The row says: send it again with `"confirmShorter": true` if you mean it. The error also comes when a field was left out of the
request, because that field then returns to its default. Somebody who changed one period "means it", confirms, and shortens another
period that they never named. The error's own `fix` warns of this; the row does not, and the loss is for good.
Repair: "Read in `detail` which periods get shorter: one that you left out returns to its default. Send `"confirmShorter": true` only
if the older data may be deleted for good".

## Minor

**F2. Six rows are unclear, or say something other than the error does.** Rubric: Words, Consistency. Image: `errors-and-limits-*`, `missing-scope-*`.
Each was compared with the text that the product sends.

| Row | What is wrong | Repair |
|---|---|---|
| `needs-rebase` | "Make the proposal again" reads as a second proposal. `fix` says to edit this one | "Edit the proposal so that its changes fit the revision that the dashboard has now, or decline it" |
| `selection-invalid` | "these" refers to nothing | "Choose also the changes that the chosen ones depend on, or edit the proposal" |
| `missing-scope` | The message names the scopes that are needed and those that the key has, and a tool can need more than one | "Use a key with the scopes that the message says are needed" |
| `no-scopes` | "a scope of this API" does not say which | "Use a key that has at least one of the scopes that `fix` lists" |
| `wrong-audience` | "here" is the documentation page for somebody who reads it there | "Send an API key to this API: an access token works at `/mcp` only" |
| `dashboard-deleted` | "choose another id" helps with the 409 only | "Restore the dashboard. To create one (409), you can also choose another id" |

**F3. "The message" is not a field of the body the reader holds.** Rubric: Consistency. Image: `missing-scope-*`.
An error with an address in `type` has `title`, `detail` and `fix`. Some rows name `detail` and `fix`, others say "the message"
(`missing-scope`, `body-too-large`, `method-not-allowed` and most of the tools' rows).
Repair: in the rows of the control plane, name `detail` or `fix`. Above the tools' table, add: "The message is `detail` in the JSON API
and `message` on MCP".

**F4. Two rows start with "Nothing:", which needs the column's head, and the head is out of view.** Rubric: Words. Place: `#code-not-deleted`, `#code-no-change`.
At 1440 and 1024 px the reader lands in the middle of the table and sees "Nothing: the dashboard is not deleted".
Repair: "Nothing to restore: the dashboard is not deleted" and "Nothing to do: the dashboard is as you want it already".

**F5. With forced colours the row has no mark.** Rubric: States. Place: running page, forced colours emulated.
By computed style the fill becomes the page's own and the edge, a shadow, is removed. The reader is still scrolled to the right place,
but nothing tells the row from its neighbours. By the same rule this holds for the row whose detail is shown.
Repair: under `forced-colors: active`, give the key of all three (`aria-selected`, `aria-current`, `:target`) a real left border or an
outline with the same token width.

**F6. An address whose code has no row does not lead to an explanation by itself.** Rubric: Purpose. Place: the site's page for an unknown address, read in its source.
It says "No page at this address… It may have moved" and links to the errors page. That is a fair fallback, but it has no image in the
review. The images made for this case show `unknown-tool`, which is a code with a row.
Repair: add an image of `/problems/<a code that does not exist>` in both themes and at both widths.

## Nit

**F7.** `unauthenticated`: the commonest cause is a header in the wrong form. Add "send it as `Authorization: Bearer <key>`".

**F8.** `last-admin-key` also answers a rotation with too short an overlap, where a longer `overlapSeconds` is enough. Add "or do as `fix` says".

## What held

- **Found at once.** In every case tried the marked row starts 128 or 129 px from the top of a 900 px window, with the rows before it in view:
  the first and last rows of the control plane's table, `missing-scope`, `not-found` and `rate-limited`, at 1440, 1024, 400 and 320 px.
- **Marked, and not by colour alone.** A grey fill across the row and a 2 px `ink` edge at its key, in both themes. At 400 px the fill covers the
  whole folded row.
- **The new column.** Most rows take one line at 1440 px and one or two at 1024 px. At 400 px each cell has its label. The page never scrolls sideways.
- **A code in both tables** has the same advice in both, so it does not matter that the address leads to the first.
- **All 80 codes** have a row that an address leads to. The other rows' advice is clear; those that looked doubtful agreed with the product's text.
- No new token, no new component; `check.mjs` passed on the components' source and `docs` (895 of 895).

## What was looked at

All 80 rows, as text. The running page with five fragments and with none, in light at 1440 px (mouse and coarse pointer), 1024 px (mouse), 400 and 320 px
(coarse); in dark with `missing-scope` at the same sizes. Of the composed images, three of the eight were opened (`missing-scope-light-1440`, `errors-and-limits-light-1440`, `errors-and-limits-dark-400`), and the separate image of `unknown-tool` in light at 1440 px.

Not looked at: the redirect itself on a running gateway (read in source only), a real screen reader, a real high-contrast system, and the page at 200% zoom.
