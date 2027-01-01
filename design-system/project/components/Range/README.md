The time a view shows, in one control for every view: `vz-range-control`. It says the range in words, opens a panel to choose another, and steps earlier or later. It stands in the row of the thing it changes: the head of a dashboard, Explore's first row, the row of a monitor's graph. A view has one.

- **The words** ("Last 6 h", "17 Nov 09:16 to 15:16") are a button with a clock and a chevron. Its accessible name says both forms: "Last 6 h, 09:16 to 15:16. Change the time range".
- **The arrows** stand after the words, so pressing one again and again never moves it: the control ends where it ended, and its words grow to the left. Each moves by half the range, and its name says where to: "Earlier: 06:16 to 12:16". "Later" is disabled while the range ends now. Once moved, the range is two typed times and no longer follows the clock.
- **The panel** (`vz-menu vz-menu-form`, `role="dialog"`, `overlay-sm` wide) holds, from the top:
  1. *Back to …*, only when the range came from a zoom, an arrow or a typed time: the range before it, one press away.
  2. Presets: the last 15 min, 1 h, 3 h, 6 h, 24 h, 7 d, 30 d; a `radiogroup` in two columns, the present one ticked. A press shows it and closes the panel.
  3. From and To, `data-mono`, and under them how they were read, in words, while they are typed: "Reads as 17 Nov 09:16 to 15:16, 6 h, in UTC. “2 h ago” and “yesterday 9:00” work too." The zone is said here and nowhere else in the view.
  4. *Show this range*. Enter in a field does the same. Typing alone changes nothing on the view, and closes nothing.
- **A mistake** stands in the place of "Reads as", with the critical mark, and says what to do. The button stays; pressing it puts focus in the field that is wrong. Nothing is refused that has a sensible meaning: it is read, and the line says how.

| Typed | The line says |
|---|---|
| To before From | "To is before From. Set To after 17 Nov 09:16." |
| a word that is no time | "“yesterdy” is not a time. Write 18 Nov 09:16, 09:16, “2 h ago” or “yesterday 9:00”." |
| nothing in one field | "From is empty. Write a time, or press one of the ranges above." |
| To in the future | read as now: "Reads as 18 Nov 12:00 to now, 3 h 16 min, in UTC." |
| From before the oldest data | shown as it is, and said: "Reads as 1 Oct 09:00 to now, 48 d, in UTC. viz keeps the last 30 d." |

- **A phone.** Where the control has the row to itself it is whole. Where it shares the row (`data-arrows="wide"`: Explore, or a range of two typed times), its arrows leave the row and stand in the panel as *Earlier: …* and *Later: …*; the clock leaves too. The words are never cut. The panel is a sheet across the bottom of the screen, its fields `control-touch` tall. In a window as narrow as a phone, with a mouse, it opens under the row the control stands in and against the row's edge, not the control's: it is nearly as wide as the page, and never leaves it.
- **States**: rest, hover, pressed, focused, open; "Later" disabled; a typed time refused; waiting is not the control's: it shows the range that was asked for, and the view's line says which one is drawn.
- **Keyboard**: three tab stops. Enter, Space or Down opens the panel with focus on the ticked preset; arrows move and choose among the presets (one tab stop); Tab goes on to the fields; Escape closes it and returns focus to the words.
- It is drawn `control-md` tall with either pointer, its hit area 44 px.

It replaces four rows (presets, From, To, "Show earlier" and "Show later") that stood above every dashboard. `vz-range` (Field) stays for a range inside a form that is not a view's.

Not decided here: whether a zone other than UTC can be chosen. The panel says the zone, so its place is there.
