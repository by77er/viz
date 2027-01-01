The top of every page: where you are in viz, what fires, how to find anything, and whose data this is. `vz-bar`, one row at every width from 320 px: `control-md` + `space-4` over a `hairline` rule.

- **Left**: the mark and the word "viz" (`vz-bar-home`, a link to the first page), then the three sections (`vz-bar-nav`). The section you are in has `aria-current="page"`: `ink`, `ui-strong`, a `stroke` under it.
- **The count** (`vz-bar-count`) stands in the word Monitors, so it is on every page: how many monitors fire that nobody has silenced. Its mark is `critical` while nobody has one of them, and `ack` once somebody has each. While nothing fires it counts the monitors that are not watching, with their mark (`blind`); while all is well there is no count and no mark, because silence is the sign that nothing is wrong. The link's accessible name says it in words: "Monitors: 2 firing, 1 that nobody has".
- **Right** (`vz-bar-end`): the search field (`vz-bar-search`: a button that looks like a field on `sunken` and opens Search; "Ctrl K" in it from 1200 px), then the tenant's name, which is a menu: whose key this is and what it may do, Settings, Keys, Help, Documentation, the theme, Sign out. The tenant and what belongs to a person are one menu, because a key belongs to one tenant; a person with several keys finds them here. A tenant's name has up to 64 characters: where there is no room the search gives up its empty part, then the name ends in "…"; it is whole in the button's name and in the menu.
- **Nothing else goes into the bar.** An act belongs to a view, and a fourth section needs a decision: at 390 px there is room for these.

| Width | Shows |
|---|---|
| 1200 px and wider | everything |
| 640 to 1199 px | without "Ctrl K" |
| under 640 px | the mark, the three sections, search and person as icons; boxes a finger tall that touch each other |
| under 380 px (`breakpoint-bar`) | without the mark; the sections in `small`, sharing the room |

- **States**: a section at rest, hover, pressed, focused (its ring inside the bar's edge), current; the search the same; the menu open. The count changes in place when a monitor fires; the row does not move, because what is at its right is anchored there.
- **Keyboard**: Skip to content first (`vz-skip`, a page's first tab stop), then the bar from left to right. Ctrl or Command K opens Search from anywhere; the menu as Menu.
- **Before sign-in** there is no bar (Entry). On the page of an unknown address the bar has no count, no search and no tenant, because whoever sees it may not be signed in.

It replaces Nav, whose two rows stood on a phone with the tenant and Settings on the second. Nav stays for version 9's pages and the documentation.
