# Notifications, in the public documentation (D112)

**Status: not reviewed yet.** Text only: no token, class or component is new or changed.

**Who reads it, and to do what.** Someone who wants to be told when something is wrong, and where and how often; someone who
wants the serious alerts to go to another place than the rest; someone whose service watches for viz's own alert
`DeadMansSwitch` and gets it no more; and someone who writes the program that receives the messages.

The page is `/docs/dashboards-and-monitors`, from "Notifications" up to "Routes".

| | Before | After |
|---|---|---|
| Notifications | one section: five paragraphs of rules, beginning with the route of the API and how secrets are shown | what happens with only a webhook comes first, then what an address may be, then when two alerts are one |
| Send alerts to several receivers | a sentence, no example | a section with an example that can be tried as a dry run: critical alerts to a second receiver, everything else to the webhook. Under it, what a monitor can choose, what `GET` shows, what a change of the settings does, and how to remove them |
| Be warned when viz falls silent | nothing about it | a section with the route to add |
| When a receiver does not answer | in the middle of the other rules | a section: when a message is sent again, redirects, copies, what is shortened |
| Receive notifications | nothing about it | the message, its two headers, and a receiver in Node and in Python |

Each section has a heading and a place in the table of contents. `#notifications`, which other pages link to, is where it was.

`compare/<page>-<theme>-<width>.png`: before (main) at the left, after at the right, both themes, 1440 and 400 px wide, cut to
these sections, at one image pixel per CSS pixel, with 128 colours. Made with `design-system/tools/shots.mjs` from the two `docs/site.json`
files, served as the gateway serves them.

The documentation's tests hold the examples: the settings are read by the notifier's own code, and a critical alert must go to the second
receiver and a warning to the webhook; the route for `DeadMansSwitch` must be one that gets it; the two receivers are run.
