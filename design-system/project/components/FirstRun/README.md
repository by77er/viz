What a page shows when it has never had anything to show: no data sent, no dashboards, no monitors. `vz-start`: a `vz-section-title` that says what is missing, one sentence that says what will appear and how soon, and `vz-steps`, a short numbered list of what to do.

- It is different from `vz-empty`. Empty answers "your question matched nothing" and offers a change to the question. First run answers "there is nothing here yet" and shows how to make the first thing.
- Each step is a sentence and, where it helps, the control or the text to copy: a button, a `vz-query` with "Copy". At most four steps. The first step that can be done here carries the page's one blue button.
- The last step says truthfully what the system is waiting for and when it last looked ("No samples received yet. Checked 3 s ago."), with an unmeasured `vz-progress` line. When the first sample arrives the line says so with the name it can be asked for by ("demo_temperature_celsius arrived 4 s ago.") and offers *Draw it*, blue; nothing celebrates.
- It is left-aligned at the top of the region, `measure` wide, with no illustration.
- **In a view** (v10) the head says it ("Nothing has arrived yet", and one sentence), and `vz-start` holds the steps under it.
- **A list with no items** (Dashboards, Monitors) is the list itself with something to start from: a table of two or three kinds, what each shows, what of this tenant's own data it would be drawn from, and *Use*. The first is the blue button. Where viz cannot make one yet, the rows are links to the documentation.
- **The command a newcomer copies is whole**: it asks for the key itself, so the key is in no file and in no history, and the sample carries the present second. It is broken at each level of its JSON, so nothing of it is out of sight.
- States: nothing yet, waiting (key made, no samples), first data arrived (replaced), and failed to check (the line says "Could not check. Retrying in 10 s.").
