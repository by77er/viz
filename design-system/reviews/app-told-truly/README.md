# The app says what is so, and how old it is (D122, 2027-01-01)

**Status: approved with changes, and the changes are made.** The first design review rejected the change (one blocker, four majors):
[`review.md`](review.md). The second look found those repaired, and two new majors and a minor: [`review-2.md`](review-2.md). Both say how
each finding was repaired. These pictures are from after all repairs.

**Who reads it, and to do what.** Somebody on call, in the minutes when things fail, and anybody who passes a screen on a wall. They must
be able to tell whether what they see is so now, and if it is not, how old it is and what to do.

| Pictures | State | Before | After |
|---|---|---|---|
| `list-no-network` | The list of monitors; the network went a minute ago | nothing is said: "Evaluated 1 min ago" | a banner says that the device has no network, the head for how long the list is not updated |
| `monitor-no-network` | A firing monitor, the same | "Read 1 min ago" | the same banner; the monitor "was firing at" the last reading, and the head and the chart say how old they are |
| `network-returned` | The network was away for a good second, and is back since half a second | nothing | the banner, which stays for two seconds, says that viz answers again |
| `dashboard-no-network` | A dashboard, and somebody presses Refresh without a network | every panel loses its figure to an error | every figure stays, with its age; the reason stands once, in the banner |
| `dashboard-other-range` | A dashboard without a network, and somebody asks for another range | every panel loses its figure to an error | the figures stay, as the previous range's |
| `explore-other-query` | Explore without a network, and somebody runs another query | the chart stays, and nothing says why there is no newer one | the chart stays, as the previous query's; the reason stands in the banner |
| `panel-not-updated` | Two of twelve panels are refused, because viz is busy | both lose their figures | both keep them, with their age and why; the line under the title counts them |
| `delivery-failed` | A monitor fires, and its notification did not arrive | "Notified checkout-oncall" | "Could not notify checkout-oncall", why, when the next try is, and what to do now |
| `delivery-failed-no-network` | The same, and then no network for an hour, past the next try | "Firing since", with a time that goes on, and "Notifies checkout-oncall" | nobody had been told by the last reading; another try was due since; ask them, or tell them yourself |
| `delivery-failed-list` | The same in the list, where the API says it there | "Notifies checkout-oncall" | that it could not be notified, and why, on the monitor's row |
| `monitor-deleted` | Somebody deletes the monitor that is open | the page as it was, with its actions | that it is gone, the way on, and no actions; nothing on the page is later than the last reading |
| `key-refused` | The key of the tab is disabled | the same | that the key no longer works, and "Sign in" |
| `key-refused-dashboard` | The same on a dashboard | every panel loses its figure to an error | the same banner at the same place; the figures stay |
| `empty-range`, `empty-range-dashboard` | A link whose range ends before it starts | an empty page; on a dashboard "0 panels, all answered" | what is wrong, at the fields and in the result's place |
| `wrong-clock` | A device five minutes ahead of viz | five minutes without samples, and no word | the range ends at viz's now, and a banner says so |
| `help` | Help | paragraphs | what to do, in short points |
| `keys` | Settings with its keys | a column "Last data use" that says "Not reported" in each row | no such column while nothing records it; the permissions in the words of the consent page |

**The words** say what happened from the reader's side first, then what to do, and last what the server said.

**Tokens**: none new, and no new component. The banners are the system's Banner; an age that is too old has its warning mark.

`compare/<name>-<theme>-<width>.png`: before (`main` at 92ef60f9) at the left, after at the right, both themes, 1440 and 400 px wide, on
the mock with the same data and steps, at one image pixel per CSS pixel. On the phone the two pictures of a dashboard's panels are
scrolled to the first panel. They are stored with 256 colors, chosen so that the small marks keep theirs. They come from `app/e2e/told-shots.cjs`.
