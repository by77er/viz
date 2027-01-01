# The app says what is so, and how old it is (D122, 2027-01-01)

**Status: awaiting the design review.** Nobody but the author has judged these pictures.

**Who reads it, and to do what.** Somebody on call, in the minutes when things fail, and anybody who passes a screen on a wall. They must
be able to tell whether what they see is so now, and if it is not, how old it is and what to do.

| Pictures | State | Before | After |
|---|---|---|---|
| `list-no-network` | The list of monitors; the network went a minute ago | nothing is said: "Evaluated 1 min ago" | a banner says that viz does not answer, the head for how long the list is not updated |
| `monitor-no-network` | A firing monitor, the same | "Read 1 min ago" | the same banner; the head and the chart say how old they are |
| `dashboard-no-network` | A dashboard, and somebody presses Refresh without a network | every panel loses its figure to an error | every figure stays, with its age; the reason stands once, in the banner |
| `panel-not-updated` | Two of twelve panels are refused, because viz is busy | both lose their figures | both keep them, with their age; the line under the title says why |
| `delivery-failed` | A monitor fires, and its notification did not arrive | "Notified checkout-oncall" | "Could not notify checkout-oncall", why, and when the next try is |
| `monitor-deleted` | Somebody deletes the monitor that is open | the page as it was, with its actions | that it is gone, the way on, and no actions |
| `key-refused` | The key of the tab is disabled | the same | that the key no longer works, and "Sign in" |
| `empty-range`, `empty-range-dashboard` | A link whose range ends before it starts | an empty page; on a dashboard "0 panels, all answered" | what is wrong, at the fields and in the result's place |
| `wrong-clock` | A device five minutes ahead of viz | five minutes without samples, and no word | the range ends at viz's now, and a banner says so |
| `help` | Help | paragraphs | what to do, in short points |
| `keys` | Settings with its keys | a column "Last data use" that says "Not reported" in each row | no such column while nothing records it; the permissions in the words of the consent page |

**The words** say what happened from the reader's side first, then what to do, and last what the server said.

**Tokens**: none new, and no new component. The banners are the system's Banner; an age that is too old has its warning mark.

`compare/<name>-<theme>-<width>.png`: before (`main` at 92ef60f9) at the left, after at the right, both themes, 1440 and 400 px wide, on
the mock with the same data and steps, at one image pixel per CSS pixel. On the phone the two pictures of a dashboard's panels are
scrolled to the first panel. They come from `app/e2e/told-truly-shots.cjs`.
