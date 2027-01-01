A control that does something now. Class `vz-button`; you provide a verb label.

- Default (no tone): a secondary action, `ink` in `ui` on `ground` with a `rule` border. The word says that it is there, so its line may be as quiet as the lines of a table; only a field and a tick need 3:1 (v10).
- `data-tone="blue"`: the primary action. One per view. Toned buttons are `ui-strong`, so the action outranks the tools beside it.
- `data-tone="red"`: deletes or destroys. `data-tone="green"`: affirms. `data-tone="yellow"`: cautions, and in a menu that confirms a cautionary choice (Menu).
- `data-quiet`: the least important action in a group, such as Cancel. Its press is `pressed`, like any untoned button, and outranks its hover.
- `data-size="sm"` inside toolbars, chart feet, banners and table rows, so the tools never outrank the data.
- `data-icon`: a button that is an icon, for the few acts that are on every view (Icon). It has its words in `aria-label` and shows them (`data-tip`).
- `data-lead`: the act a view is opened for, first in the head's row, with the tone it needs. On a phone it takes the room the others leave.
- **At the end of a sentence** (a head's line, a help line, a banner) a small button is the act that helps: "Not acknowledged: viz did not answer in 10 s. *Try again*". It stands in the sentence's own line and makes it no taller; for a finger that line is as tall as a control (`control-touch`).
- **What a control sets, then to what**: "Step *6 min*", "Region *eu-west-1*", with a chevron, for a button that opens a choice (`vz-button-name` round the first part).
- Lay buttons out with `vz-controls` (see Controls): it keeps wrapped rows apart and toned buttons `space-6` from each other. A yellow button carries a `yellow-edge` border.
- An `a` may carry `vz-button` when it navigates and must look like a button (a first-run step); it is never underlined.

A press changes the fill to the `-pressed` token (`pressed` for an untoned button) in the next frame, with no easing, so it shows even when the pointer was already over the button, and with a finger as with a mouse: the page loads `viz-press.js`, which marks the pressed control `data-pressed` from `pointerdown` (a browser applies `:active` to a finger only at the release; v5 review, M3). While its work runs, set `aria-busy="true"`: the button takes the pressed fill at once (busy never eases, whether it started from a pointer or a key) and ignores further presses. `aria-disabled="true"` looks like `disabled` but keeps the button focusable when it must explain itself.

**In a view's head the button stays** and takes the word of its opposite ("Acknowledge", then "Remove acknowledgement"); what is now true is in the head's line (`project/README.md`, "After an action, nothing under the finger moves"). For half a second after its word changed it takes no press. **Give it the room of its longest word** from the start: `data-room="Remove acknowledgement"`; the same for a button that says a choice ("Silence for 30 min", "Silence for 1 h").

**Done, with undo** (`vz-done`), where there is no such line (a claim, a change, a row). An action someone else will see replaces its button, in place, with what is now true and the way back: `<span class="vz-done"><span class="vz-status" data-state="ack">Acknowledged by you at 15:16</span><button class="vz-button" data-size="sm">Undo</button></span>`. It is at least `control-md` tall (`control-touch` with a coarse pointer), so nothing beside it moves; focus moves to Undo; the state word follows Status. For a silence the way back is "End silence". If the server refuses, the original button returns with a Notice under it.

Keyboard shortcuts are shown in menus and tooltips (`vz-kbd`), never inside a button: the label is the verb, and a chip in the primary action is decoration. Do not use a button for navigation; use a link.
