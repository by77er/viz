A page of the application: a head in one row, then the answer. `vz-view` on the page's `main`; `project/views.md` says what each view puts in it.

- **`vz-view`** is one column of blocks `space-4` apart, `space-3` under the bar, `space-6` at its sides (narrow: `space-3`, `space-3`, `space-4`). It is the container that everything in it measures itself by, so a view in a narrow split is a narrow view.
- **`vz-head`** holds, in this order in the source and for a reader: the name (`vz-head-title`, the `h1`), what a dashboard is shown for (`vz-head-vars`, beside the name), the state of a thing that has one (`vz-head-state`), the line (`vz-head-line`), and the acts (`vz-head-acts`), which stand at the name's right, over the line. Last comes a region that nobody sees (`vz-sr`, `role="status"`), empty when the view opens: what has become true since is said there, once, without the figures that run.
- **The line is always there and is never empty**, so nothing under the head moves when something becomes true. What it says, and in which order of importance, is in `views.md`, section 1. Several true things are a `vz-statement` each, with its own mark, apart by space and on a phone one under the other. It is not live, because it holds figures that run; what failed in it is `role="alert"`.
- **The acts are one row at every width.** The age of what is on screen (`vz-head-age`) and Read again come first, then the range, then what only this view has, and `⋯` ("More about …") last. The act the view is opened for has `data-lead` and stands first where it exists. **None of them ever moves**: a button whose word changes has the room of the longer word (`data-room`), and the age has the room of an hour's age, inside which longer words break. Where the name and the row do not fit side by side (half a screen, a window at 200% zoom), the whole row stands below the name: the name never breaks for it, and no act is left alone on a line. In a list's head the filter (`vz-input`) takes what the row has left, and alone gives way.
- **`vz-wide` and `vz-narrow`** say on which side of `breakpoint-narrow` something is drawn. What is `vz-wide` in the row is also in the menu, as `vz-narrow` where the wide row says it in words, and at every width where the row has only an icon for it.
- **An age that is old** (`vz-head-age` holding a `vz-status` in `warn`) is not `vz-wide`: "Not updated for 5 min" is seen on a phone too, on a line of its own under the acts.
- **Under it** `vz-answer` is the line of a result: how many and the one thing to see, at its right the forms it can be shown in and what can be made of it (`vz-answer-acts`), which move under the sentence together when it needs the line. `vz-beside` puts an `aside` beside the main thing, `vz-columns` three columns, `vz-list-detail` a list and what is open from it; each folds by itself (`views.md`).
- **Explore** has no name on the screen; its question stands in the head's place (`vz-ask`, two `vz-explore-row`).

| Below | Changes |
|---|---|
| 1200 px of view | `vz-beside` becomes one column, `vz-columns` two; of `vz-list-detail` the list shows, or what is open from it, and then the question above goes too: both are one press back |
| 640 px of view | the name is `heading`; the acts are a row under it, from the left, and the range or the lead act takes the room the others leave; then the line; a menu that is alone stays beside the name |

- **States**: every state of a view is in its line and in its regions, never in a changed layout: waiting ("Reading 11 panels"), old, failed, refused, gone (`views.md`, "How old it is, and what goes wrong").
- **Keyboard**: Tab goes through the head as it is read: variables, line, acts. After a change of view the focus is on the view's `main` (`tabindex="-1"`, where the skip link goes too), so the next Tab is its first control and a reader hears the view's name.

It replaces PageHeader and `vz-page`, which stay for version 9's pages.
