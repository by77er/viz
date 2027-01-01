# Design system version 10: second look

The branch at `dbad8b6a`, 1 January 2027. Pictures named below are in `review-images/` and begin with `second-`.

## Verdict

**Part B: approve with changes.** No blocker. The seven majors are repaired. Two new majors, W-1 and W-2, each with a small fix named below. Fix both and look at the two pictures again; no third full review is needed.

**Part A: the approval stands.** V-8 is repaired in the code. Its picture is not retaken (W-3). W-1 is also in the style sheet of today's app and is not new there, so it does not hold part A.

## V-1 to V-21

| Finding | Now | What I saw |
|---|---|---|
| V-1 acts move | Repaired | Measured at 1440, 1000, 800, 720, 640, 400, 360, 320: Acknowledge, Silence and the menu have the same left, top and width in `monitor`, `-acknowledged`, `-failed`, `-silenced`. Tops: 62, 62, 99, 99, 129, 155, 155, 155. Run query: 105, 105 (720), 193 (400), 237 (320), the same after a mistake. Sign in: the same after a refused key. At 1440, 720, 400 and 320 I asked what lies at four points of the button after the act: always the same button. At 320 the long word does not fit (W-2). |
| V-2 wall | Repaired | `wall-far.png`. Yellow band, grey figures, no marks. Told from a quiet wall at once, in both themes. |
| V-3 "nothing has arrived" | Repaired | "Your first sample is here". The name that arrives is explained. The command still sends `demo_temperature`; the response says otherwise. |
| V-4 chart over traces | Repaired | Title, unit and set are there, and p50 642 ms fits the query. Logs have "Lines per minute". |
| V-5 not announced | Repaired | One unseen `role="status"`, empty before. After: "You have it since 15:16. Nobody is told again while you do." No running figures, said once. The failure is an alert and leaves the status empty. |
| V-6 long tenant | Repaired | 20, 29, 41 and 66 characters at 1440 to 640: nothing overlaps, no sideways scroll. The name is cut with "...". |
| V-7 confirming button | Repaired | A yellow button. A choice only moves the tick; the sentence and the button follow ("until 19:16", "Silence for 4 h"). Works by keyboard; Escape gives the focus back. |
| V-8 query cut (A) | Repaired in the code, read only | `max-width: none`. It stays one line; the response speaks of a second. See W-3. |
| V-9 metric names | Repaired | One line each at 1440 and 720. |
| V-10 "and 2 more" | Repaired on these screens | The name is cut, the words stay. For the real chart still open, as the response says. |
| V-11 title in two lines | Repaired | The state has its own line at 720. |
| V-12 commands on a phone | Repaired | |
| V-13 key caps | Repaired | |
| V-14 names of spans | Repaired | Two lines; the trace's id is in the sentence. |
| V-15 two colours | Repaired on the screens | |
| V-16 states not drawn | Repaired | Five new screens. |
| V-17 zoom by finger | Repaired | Under the chart at 400 and on the tablet. |
| V-18 channel's name | Repaired in the code, read only | `app/src/monitors/Status.tsx` keeps the name whole. The picture still shows it broken (W-3). |
| V-19 "Paused" and its button | Repaired | |
| V-20 failed act | Repaired | "Nobody has it yet." stands beside the failure. |
| V-21 icon, rows on a phone | Repaired | The lists read much better. |

## New findings

**W-1. With forced colours every choice has a tick. Major (Feedback: accurate; States).**
Picture: `fc-silence.png`. Steps: forced colours on, open *Silence...*: 15 min, 1 h and 4 h are all ticked. In the range's panel all seven ranges are ticked. `components.css` hides the tick of the others with a transparent border, and forced colours paint transparent borders. Not a blocker: the chosen row is bold, and the button says "Silence for 1 h".
*Instead:* no `::before` border where `aria-checked="false"` under forced colours, or `visibility: hidden` for those rows in general. Also give the open menu an edge there: without its shadow it has none.

**W-2. "Remove acknowledgement" does not fit its button at 320 px with a finger. Major (Narrow and zoom; 320 is narrower than the row asks, so not a blocker).**
Picture: `remove-320.png`, `monitor-acknowledged`, touch. The button runs from 16 to 161 px, its word from 1 to 176. The word runs out of its box on both sides and under "Silence...", which begins at 169. It overflows below 350 px; at 360 and wider it fits. Without touch the row breaks in two and is right.
*Instead:* with a finger let the row break as it does without one.

**W-3. The compare pictures of part A are older than the repair. Minor (AGENTS.md, "Design changes", 3).**
`compare/explore-36-series-light-1440.png` still shows the cut query, and `monitor-firing-light-1440.png` the broken channel name. Retake the pictures that the repairs changed.

**W-4. Without a connection the dashboard still speaks in the present. Minor (Stale data, Consistency).**
Picture: `offline-1440.png`. "Firing: checkout p99 latency is 912 ms ... Nobody has it." stands under "No connection since 15:11". The age is said twice, so nobody is misled for long. But the wall says the same thing right: "Firing at 15:11: ... Nobody had it." Somebody may have taken it since. *Instead:* the wall's words. `views.md` says "nothing else changes" here; that rule should change.

**W-5. Panels move when the first read ends, on narrow windows. Minor (Narrow and zoom).**
From `dashboard-loading` to `dashboard` the first panel goes from 171 to 191 px at 720 and 640, from 191 to 207 at 400, from 211 to 207 at 320. At 1000 and wider nothing moves. The line under the acts grows by one row, and the panels that have answered, with their menus, move with it. By my estimate it is below the limit of 0.05. *Instead:* View's README should not claim that nothing moves here, or the line should have two rows from the start.

**W-6. At 320 px Explore's table hides its last column. Minor (Narrow and zoom).** "Max" is behind a sideways scroll (309 px in 290). Picture: `explore-320.png`.

**Nits.**
- W-7: on a phone a line that ends in *Undo* opens a gap above its last row, although `views.md` says such a button does not make the line taller (`monitor-silenced`, 400 and 320).
- W-8: "Last , ms" has a gap before the comma.
- W-9: with forced colours the tables of Monitors and Explore show the edge that means "there is more to scroll" when there is not.

## What is new and held

- `monitor-silenced`: says until when, who did it and that nobody has it, with Undo. Its menu can end the silence.
- `dashboard-loading`: names, units and room stand still at 1440. "4 have answered" is true of the picture. `search-nothing` says where it looked.
- `wall-old-firing`: red, with the age at the right. From afar it looks like `wall`, and that is right.
- The room for the longer word makes a wide blue button. It looks meant.
- The yellow is on the wall's band alone. It does not shout over the red one.
- Forced colours on `wall`, `wall-old` and `dashboard`: no letter is cut.
- The range's panel stays in the window at 320, 400, 560 and 768. I found no control under 44 px high on eight pages with a finger, at 400 and 768, apart from the hidden skip link.

## The tasks

| Task | Now |
|---|---|
| 1. What is wrong | Yes, at 1440 and at 400. On a phone state and owner now have their own lines. |
| 3. Silence for an hour | Yes, 2 presses, and the result is drawn. Who would be told is in the monitor's line. |
| 4. Read 14:02, keep the chart | Yes. Over the plot the head becomes "14:04, ms" and the column 859, 331, 126. Points are 6 min apart, so 14:04 is the nearest. The response says the stand-in does not do it; it does. *Add to dashboard* is in the open. |
| 6. Walls | Yes: well, bad and nobody knows are three looks. |
| 7. Phone | Yes: 1, 3 and back by Monitors. Nothing moves under the finger. |

## What I did not check

- `tools/audit.mjs`, `tools/check.mjs` and the mutants the response names. I measured by my own scripts.
- Computed contrast, speed, layout shift as a figure, a real screen reader, a real phone, other browsers.
- The half second in which a changed button takes no press: nothing is connected.
- The real chart. Part A's other pictures. Every screen in every width and theme.

# Third look: the two repairs

The branch at `bba45dec`, 1 January 2027. Only W-1, W-2, W-3 and what came with them. Pictures: `review-images/third-*.png`.

- **Part A: approve.**
- **Part B: approve.** No blocker and no major is open.

| Finding | Now | What I saw |
|---|---|---|
| W-1 ticks with forced colours | Repaired | `third-fc-silence.png`, the same in the dark theme, and the range's panel in the running page. Only the chosen row has a tick: 1 of 3 and 1 of 7. The open menu and the panel have an edge. |
| W-2 the long word at 320 px | Repaired | `third-remove-320.png`. Measured with a finger at 320, 340, 345, 350, 360 and 400. The word stays in its button. Up to 350 the act has a row of its own, from 360 all three share one. In each width the acts stand at the same place in all four states, so V-1 holds. |
| W-3 old pictures | Repaired | The query is whole; "#checkout-oncall" goes to the next line in one piece. I also looked at 12 more of the app and the documentation and at the seven states of the approval page: nothing is worse than before. (They stand in `compare/` now.) |

**The two things that went further: both good.**
- **Forced colours.** The bars of the trace are drawn, and the two slow spans keep a colour of their own. Search has an edge, and the words of its chosen row are readable. The false edge at the tables is gone (W-9).
- **Menus.** With a mouse at 320, 400, 560 and 700 px I opened 99 menus on seven pages. None left the page, and none made it scroll sideways. 30 more presses opened no menu that my script knows, so I do not count them. At 320 and 360 `⋯` stands beside *Silence*.

Nothing new to name. Not checked: the focus ring on a legend's row and on a span, a measured progress, tooltips, the audit and the mutants.
