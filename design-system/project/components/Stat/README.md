One number that is the answer to a question: a panel (Panel) whose body is `vz-number` and `vz-number-state`. About 110 px tall, four to a row, two on a phone.

- **The figure** (`vz-stat-value`, `display`) with its unit after a space that does not break (`vz-stat-unit`; "%" has no space). It stays `ink` whatever its state: the state is in the line under it, with a mark, so the figure is read before it is judged.
- **At most five characters with a unit, six without**: three significant digits ("1.69", "61.4"), thousands with a comma up to 9,999 ("1,284"), from there "18.4k", "2.31M". So a figure never wraps, is never cut and never changes the row's height, also in half of 288 px.
- **The title is one line.** What does not fit ends in an ellipsis, and the panel's menu begins with the whole name.
- **A sparkline** (`vz-spark`, `spark` by `spark-height`, `ink-muted`, a dot at now) while there is room beside the figure: its shape over the view's range, without a scale and without a colour. It has no name for a reader: the figure and its line say what it says. It leaves by itself when there is no room.
- **One line under it** (`vz-number-state`, `small`), always there:
  - with a threshold, the state and the threshold in one sentence, and since when it is past it: "■ Above 500 ms since 13:02", "◆ Above 1% since 13:05", "◻ Under 1%". So the threshold is on the screen, once;
  - for a budget, what the present rate means: "■ At this rate, gone in 1 d 2 h";
  - without a threshold, what it is a figure of: "Mean of the last 5 min";
  - when it is late, how old it is in the same line: "■ Gone in 1 d 2 h, read 5 min ago". It then has no note in its row.
- **Never answered**: "–" in the figure's place, and the line says since when, with the dash that means unknown: "– No answer since 15:11". The panel keeps its height. No data in this range: "–" and "Nothing arrived since 14:40".
- Figures shown together agree with each other and with the table or chart beside them.
- Its menu says what the figure is and over which time ("Highest value of the last 6 min."), then the acts of every panel.

`vz-stat` with `vz-stat-context` is version 9's form and stays until its last page is rebuilt. It gave the threshold a line of its own ("Threshold: 2%") above the state ("Within its threshold"): the same fact twice, on two baselines. A review had asked for that line because a figure without its limit cannot be judged; the sentence keeps the limit and drops the repetition.
