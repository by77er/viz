Fifteen icons and the product's mark, drawn for this system: `src/icons.svg`, one sprite of `symbol`s that a page holds once in its markup (`dist/viz-icons.svg` for the application). `<svg class="vz-icon" aria-hidden="true"><use href="#i-search"/></svg>`.

- **One drawing style**: a 16 px box, one line `icon-stroke` wide, round ends, in `currentColor`. No fill, no second colour. A new icon is drawn in the same box on the same grid; it never comes from a library or another product.
- **The set**: chevron-left, chevron-right, chevron-down, clock, refresh, full-screen, more, search, external, plus, tick, close, undo, redo, person; and viz, the mark, at the head of the bar and of the page before sign-in.
- **When one stands alone** is a short list, in `project/README.md` ("Iconography"): acts that are on every view at the same place. Everything else is a word. A state is never an icon (Status).
- **A button that is an icon** is `vz-button data-icon`, `control-md` square, `control-sm` with `data-size="sm"`, usually `data-quiet`. It has its words in `aria-label` and shows them itself (`data-tip`, Tooltip). The icon has no name of its own.
- **Beside words** it stands `space-2` from them: a clock before a range, a chevron after what opens, an arrow out of a box after a link that leaves viz, a plus before the thing to add.
- **Contrast**: 3:1 or more on what is behind it, because it is all that says what the button does (`tools/audit.mjs`, `contrast`); a button without a name or without a tooltip fails too (`name`).
- With forced colours it takes the system's text colour, as the words do.

Presence test for a new one: would its word be read a hundred times a day and never again? If not, write the word.
