The parts for changing a dashboard or another ordered thing in place: what a panel shows while it can be moved, where it will stand, and the small form that opens from a button. The flows that use them are in `flows/v10/`.

- **`vz-panel-strip`**: above a panel's title while its dashboard is changed, on `sunken`, `control-md` tall (`control-touch` with a finger): *Move*, its width (a menu that says the present one: Quarter, Third, Half, Full), *Edit*, and *Remove* at the right end. Words, not icons, because each belongs to this one state. The panel under it stays as it was: its data, its plot, its height.
- **Picked up** (`data-moving`): what is being moved stays where it is, on `sunken` with a dashed `rule-control` edge. It does not float, shrink or turn: its place is the thing to compare the new place with.
- **Where it will stand** (`data-drop="before"` or `"after"` on the neighbour): a `stroke` in `ink` in the gap; for a row of a list, on the row's edge. Nothing moves until it is let go, then everything moves once.
- **By keyboard and by finger**: *Move* picks up; arrows move the line; Enter puts down, Escape puts back. With a finger the same button opens a short menu (*Earlier*, *Later*, *To the top*). A drag is only the quicker way, never the only one. What happened is said in the view's line: "Moved Latency by route before Requests by route. *Undo*".
- **`vz-menu-form`**: a small form in a menu's box and place, `role="dialog"`: a name to give, a time to choose, the changes so far with a tick each. It closes on Escape and returns focus to its button; what was typed stays until the view is left.
- **`vz-sentence`**: a rule as a sentence with its values as fields in it ("Fires when *p99* is above *500 ms* for *5 min*"). The fields are as wide as their values; the sentence wraps between words and reads aloud as one.
- **`vz-compare`**: the present panel and the proposed one side by side with a caption each, one under the other on a phone, on one scale.
- What a panel became stands in its row where any difference from the view stands (Panel): "New", "Changed", "Would be removed".

What is changed is never blue: the one blue button of the view is *Save*.
