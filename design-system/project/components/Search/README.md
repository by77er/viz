One field that finds what exists, and then runs commands: `dialog.vz-search`, opened from the bar or with Ctrl or Command K. `search` wide, `space-6` under the bar, always at the same place, so typing never moves it: its list grows downward and scrolls. On a phone it is the whole screen, with *Cancel* beside the field.

- **Order**: monitors, dashboards, metrics and label values, then commands. A person who types a name wants the thing, not an act with that word in it. At most five of a group, and "12 more monitors" as the last row where there are more.
- **Nothing typed**: what needs somebody now, what was opened last, a few commands. So opening it is already an answer at night.
- **A row** (`role="option"`): a mark (a monitor's state) or an icon, the name with what matched in strong, and at the right the reason to choose it: "912 ms, above 500 ms, nobody has it"; "Counter, 6 series"; a command's key. On a phone the reason stands under the name.
- **The first row is chosen from the start**, so Enter opens it. A choice is marked by `rule` and an `ink` edge, as in a table, never blue.
- **While something is still looked for** the group says so ("Still looking in the metrics."), and what is found is there at once; a row never changes its place under the pointer once it is drawn: later answers go below, in their own group.
- **Nothing found**: "Nothing is called “chekout”. Looked in 34 monitors, 24 dashboards and 214 metrics.", and the two commands that search logs and traces for the words.
- **A key that may not read something** finds nothing of it, and the list says once what it may not see.
- **Keyboard**: the focus stays in the field (`combobox` with `aria-activedescendant`); Up and Down move the choice, Enter opens, Ctrl or Command with Enter opens in a new tab, Escape closes and returns focus. The foot says the three keys.
- **Touch**: rows are `control-touch` tall, the foot is not drawn, the field has 16 px text.
- The field has a field's border (3:1) with the icon inside it; the list and the rows have none.

It replaces the command palette, which knew commands only.
