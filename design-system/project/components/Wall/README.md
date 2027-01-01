A dashboard read from across a room: `vz-wall`, a page of its own at `?wall`, opened by *Full screen*. No bar, no controls, no pointer.

- **From the top**: the dashboard's name and the clock; a band with what fires; up to four numbers; charts two to a row; a foot that says whose data, which range, how old and which page.
- **The band** (`vz-wall-band`) is always there, so nothing moves when something fires. It has three looks, and has to be told from ten metres which one it is. The first that is true:

| `data-state` | When | Fill | Words |
|---|---|---|---|
| `critical` | something fires on this dashboard that nobody has, or did when viz last answered | `critical-fill`, `on-critical` | "■ Firing: **checkout p99 latency** is 912 ms, above 500 ms since 13:02. Nobody has it." |
| `warn` | viz does not answer | `warn-fill`, `on-warn` | "◆ **Not updated for 5 min:** viz does not answer. Nothing fired at 15:11." |
| none | nothing fires, or somebody has what does | `sunken` | "◻ Nothing fires. 34 monitors checked in the last minute." |

  These two are the only filled areas in the system. What fires elsewhere, or how old a red band is, stands at its right.
- **Sizes** are multiples of `wall-unit`, which follows the window, so the picture is the same at 1920 by 1080, 2560 by 1440 and on a 4K screen: figures `wall-figure`, words in the band `wall-words`, a chart's names `wall-label`, its axis `wall-axis`, its lines `wall-line`.
- **A chart's names** and last values stand in a column at its right (`vz-wall-names`), six at most, the highest first; "and 32 more" after them. A legend nobody can press is a list.
- **Everything is on one screen.** What does not fit is on the next page of it, shown for 20 s each; the foot says "Page 1 of 3". While something fires here the page that shows it comes first. A page is replaced, never moved.
- **It reads again** as often as the dashboard says. If it could not for a minute **the band says so**, because nobody reads the foot from across a room, and it never says "Nothing fires" when it does not know. The figures stay, in `ink-muted` and without their marks, because nobody knows their state now: "Read at 15:11" stands where the state was. Each line ends at the last reading, before the plot's right edge (`data-old` on the wall).
- **Leaving**: Escape, or any press. A key or a move of the pointer shows "Esc leaves full screen" at the foot for 3 s; at rest there is no pointer.
- **The screen does not go dark** while it is open (the browser's wake lock, where there is one), and it follows the theme that was chosen.
- `vz-wall-frame` shows a wall as a picture, 16 to 9, where somebody chooses what it shows.
