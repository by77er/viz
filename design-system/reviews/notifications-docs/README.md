# Notifications, in the public documentation (D112)

**Status: reviewed, approve with changes ([review.md](review.md)); the changes are made, and the pictures show them.** Text only: no token, class or component is new or changed.

**Who reads it, and to do what.** Someone who wants to be told when something is wrong, and where and how often; someone who
wants the serious alerts to go to another place than the rest; someone whose service watches for viz's own alert
`DeadMansSwitch` and gets it no more; and someone who writes the program that receives the messages.

The page is `/docs/dashboards-and-monitors`, the section "Notifications". It was a part of "Monitors"; now it stands beside it, and in the contents.

| | Before | After |
|---|---|---|
| Notifications | one section: five paragraphs of rules, beginning with the route of the API and how secrets are shown | what to set comes first, then when messages come, then what an address may be and when two alerts are one |
| Send alerts to several receivers | a sentence, no example | a section that says where the label `severity` comes from, with an example that can be tried as a dry run: alerts that page to a second receiver, the others to the webhook. Under it, what a monitor can choose, what `GET` shows, what a change of the settings does, and how to remove them |
| Be warned when viz falls silent | nothing about it | a section with settings that have the route, and how to add it to one's own |
| When a receiver does not answer | in the middle of the other rules | a section: how to see it, when a message is sent again, redirects, what is shortened |
| Receive notifications | nothing about it | the message, its two headers, and a receiver in Node and in Python |

The contents show "Notifications", and a line of links under that heading leads to the four others. `#notifications`, which other pages link to, still leads there.

`compare/<page>-<theme>-<width>.png`: before (main) at the left, after at the right, both themes, 1440 and 400 px wide, cut to
these sections, at one image pixel per CSS pixel, with 128 colours. Made with `design-system/tools/shots.mjs` from the two `docs/site.json`
files, served as the gateway serves them.

The documentation's tests hold the examples: the settings are read by the notifier's own code, and an alert that pages must go to the second
receiver and a ticket to the webhook; `DeadMansSwitch` must reach its receiver and no other alert; the times and the severities are the code's; the two
receivers are run.
