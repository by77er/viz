# A monitor says that somebody may not be told

A label can be too long for viz to compare it with the patterns in the notification settings (D142). When a route was left out for that, the
monitor's page says so.

**Verdict of the independent design review: approved, in the second look (1 January 2027).** The reviewer did not write the change.

The first look kept the place and rejected the sentence. What was found:

- **Major.** "Routes by http_route were not looked at" told how the program works. It said neither that somebody may not have been told nor what to change.
- **Minor.** "Its value" and "the 120 regular expressions on it" are hard to read for somebody on call at night.
- **Minor.** The warning should have a line of its own. It was one sentence among the others.
- On a monitor that does not fire nobody has missed anything yet, so the words should be about the future.

**The words agreed with the review stand now**, on a line of their own with the same mark, before who is notified:

- Firing: "**Somebody may not have been told.** The label http_route is too long (1,204 characters) to compare with the 120 patterns in the notification settings. Shorten the label, or use fewer patterns for it."
- Not firing: "**Somebody may not be told when this fires.**" and the same.

The second look: the right thing stands first, and the place holds at 400 px, where the acts move down by about 84 px and stay on the first screen: a fair price for a rare and
serious case. For later: a line that appears while the page is open should stand under the acts, so that it does not push them from under a finger (with version 10 of the design system);
with several labels the whole explanation is repeated for each.

`compare/` has the page without the line (left) and with it (right): a firing and a quiet monitor, both themes, 1440 and 400 px, the same data of
the mock. The mock shows the line for every monitor when it is asked to (`/__mock/monitors?long=http_route`); viz shows it only where a route was left out.
The pictures are reduced to 256 colours.
