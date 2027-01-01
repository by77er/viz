# Design review, second look: the app when something is wrong (`app-told-truly`, 540a0eeb)

**Verdict: approve with changes.** The blocker and the four majors of the first look are repaired, and so are all the minors I had listed.
The repairs brought two new majors, N1 and N2. Each is a few words or one condition, with the fix written below. Under rule 7 they are fixed
and re-imaged before the merge; if the builder does not accept both fixes, the verdict is reject. I do not need a third full round: the pictures
named under N1 and N2 are enough.

**How severe N1 is, is a judgment.** By the letter of the Feedback row ("blocker if inaccurate") N1 is a blocker.
I call it major because it lasts at most two seconds, ends by itself, and everything under the banner is right, so nobody can act on it.

`compare/…` are the author's pictures; I saw the "after" half of all 64. `pics2/…` are mine and are not stored here, taken on a copy of
540a0eeb with the mock, in Chromium, on 1 January 2027. Times are from one machine and describe order, not speed.
"Saw" means that I ran it myself. "Read" means the code, a test or the builder's picture only.

## The findings of the first look

| | State | How I know |
|---|---|---|
| **B1** duration counts on | Repaired | Saw. An hour without a network at 1440, 400 and 320: "Was firing at 10:24, since 09:47 (37 min)", "Not updated for 1 h"; the text form says the same; the band ends at 10:24 (`pics2/mon-off1h-320.png`, `mon-off-range.png`). Deleted 20 min: still 37 min, no "repeats at". List after 90 min: "Fires at 10:30" and the silence until 11:36 are gone, in rows and text. The words for no data, pending, not checked: read. |
| **M1** deleted page, two ages | Repaired | Saw. No chart request in 20 min after the deletion, nor in 2.5 min after the key lost `monitors:read`. Axis ends at 10:24, no ranges offered, banner and chart agree (`pics2/mon-deleted20.png`, `mon-scope-400.png`). |
| **M2** one press takes the data away | Repaired | Saw, offline: another range on a dashboard (1440, 400) and a monitor, another query in Explore, another filter in the monitors list. Each keeps the old answer and says "the previous range / query / filter" with its age. With the network back each read what had been asked, with no press. The list of dashboards: read. |
| **M3** banner blames viz | Repaired | Saw both wordings: "This device has no network." offline, "viz does not answer. Check your connection." with the API cut and the network there. On pages opened meanwhile the "What you see" half is gone and the page does not repeat the reason. But see N1. |
| **M4** panel does not say why | Repaired | Saw with 429, 500 and 422. The head has the reason; 422 adds viz's words and "Try again", readable at 1440, 720, 400 and 320 with a 217-character reason (`pics2/panel-422long-*.png`). Focus goes to the panel's link after the press. The monitor's chart with a lasting error: read. |
| **m1** banner flashes | Repaired | Saw. 150 and 600 ms: nothing said, nothing moved, also with a range pressed meanwhile. 1.1, 1.5 and 5 s: the banner comes about 1.0 s after the loss and stays at least 2 s; then "viz answers again." in a polite region for 2 s. |
| **m2** what follows a failed notification | Repaired | Saw on the page and in the list. See N2 for what it says later. |
| **m3** baseline of "Not updated" | Repaired | Saw in the pictures, both themes. |
| **m4** clock sentence | Repaired | Saw, 5 min ahead (pictures) and 2 h 1 min behind (running). |
| **m5** spelling in Help | Repaired | Saw. |
| **m6** place of the refused-key banner | Repaired | Saw. Above the title on monitor and dashboard, no Refresh and no ranges. Focus after Refresh vanishes goes to "Dashboards"; four Tabs lead to "Sign in". |
| **m7** "Read as … (now)" moves on | Repaired | Saw. Held at 10:24 without "(now)" on the dashboard, monitor and Explore. |
| **m8** "Failed to fetch" | Repaired | Saw none on any failure page or at sign-in: "viz did not answer, so the key was not checked. Try again." It remains only in tests. |
| **n1** empty range | Repaired | Saw in the pictures: "This time range ends before it starts". |
| **p1** long names | Repaired | Saw. A 62-character receiver and channel with a 112-character reason: nothing wider than the page at 1440, 400 and 320, also offline (`pics2/long-mon-*.png`, `long-list-*.png`). |
| **p3** live region counts panels | Repaired | Saw. "Loading the panels.", then the outcome, never each panel. |

p2 is not part of this branch and was not looked at.

## New, from the repairs

### N1 (major). For up to two seconds after the network returns, the banner says that viz does not answer, while viz answers
- **Where.** `pics2/banner-after-return.png`: the banner "viz does not answer. Check your connection. What you see is from before; this page tries again every 10 s."
  over a monitor that says "Updated just now". At that moment a request from the page had status 200. Three times out of three on a monitor, four of four on a dashboard.
- **When.** An outage of about 1 to 3 s. The network returns while the banner is still being held for its two seconds. At the browser's `online` event the sentence changes from
  "This device has no network." to the one for a server that is silent, about 10 ms later; the panels are read again under it. With an outage of 1.1 s the wrong sentence stood for 1.9 s.
- **Rubric.** Feedback: accurate. Consistency: figures shown together agree.
- **Why it matters.** Holding the banner was right, so that it can be read. But what it is held with is a new, false statement, and the one M3 was about: it names viz for what was the device's network.
  It is also a `role=alert` whose text changes, so a screen reader may well speak the false sentence after the true one (from the markup; I did not run one).
- **Instead.** Choose the words by whether the connection is still lost, not only by `navigator.onLine`. While `told` is `banner` and `lost` is false, keep the banner's place and say
  "viz answers again." with the quiet mark, until the two seconds are over. At the least, freeze the sentence it came with. Say it once, so the polite region after it does not repeat it.
  A test: offline 1.1 s, back, and no "does not answer" at any time.
- **Picture to add.** The banner half a second after the return.
- **Repaired**: while the banner stays and nothing is lost any more, it says "viz answers again." with the quiet mark, in the same place and as high as it was. The alert goes and is not changed; the polite line says the sentence once, from that moment on. What the banner names is what the last try found, so the browser's word that the network is back changes nothing by itself. `compare/network-returned-*`.

### N2 (major). "Nobody has been told" is still said as a present fact hours after the last reading
- **Where.** `pics2/delivery-failed-d112-off4h.png`: four hours without a network. "Was firing at 10:25 …" and under it "Could not notify checkout-oncall … at 10:25: the receiver refused it (HTTP 405).
  Nobody has been told. Tell them yourself, or correct the receiver. … Not updated for 4 h." At the last reading the page had said "the next try is at 10:26". Likewise without D112, where the next try was at 13:47.
- **Rubric.** Stale data: does every label on the old data still describe it? This is B1's kind of fault in the line below. I call it major, not blocker: it does not grow, its age stands beside it,
  and following it costs at most a second message to somebody.
- **Why it matters.** viz does not know it. A retry was due a minute later and may have arrived. The repair of B1 makes it stronger: the next try is dropped once its time has passed,
  which takes away the one thing that told the reader that it may have changed.
- **Instead.** While the monitor is behind, in the head and in the text form: "Nobody had been told by 10:25; another try was due at 10:26. Ask them, or tell them yourself."
  Without a next try: "Nobody had been told by 10:25. Tell them yourself, or correct the receiver." The deleted monitor's "Nobody was told." needs the same limit: "by 10:25".
- **Picture to add.** `delivery-failed` and then no network, past the next try, at 400.
- **Repaired**: in the head and in the text form, as proposed, and "Nobody had been told by 10:25." alone for a deleted monitor. When the next try is still to come, "another try is due at". The list and its text never said that nobody has been told, so nothing changes there. `compare/delivery-failed-no-network-*`.

### N3 (minor). Under "Was firing at 10:24" the same page still says "Firing since 09:47"
- **Where.** `pics2/mon-off1h-320.png`, `mon-deleted20.png`: the Alerts table and, in the text form, "1 alert: - Firing since 09:47". For a monitor that was deleted this is the wrong tense.
- **Rubric.** Consistency. Minor, because the time is fixed, the head is right and the age is stated.
- **Instead.** In the Alerts table and its text, "Was firing, since 09:47" while the page is behind. The list's rows may stay: "Not updated for 1 h" stands directly over them. Need not hold up the merge.
- **Repaired**: "Was firing, since 09:47" in the table and in its text; also "Had no data and was firing, since" and "Was pending, since".

## What was asked about in particular

- **Head of a monitor while behind, 320 and 400.** Good. "Was firing at 10:24, since 09:47 (37 min)" breaks into two lines at both, between words; no time is split from its unit, and the buttons stay on the first screen.
  At 320 "Refresh" goes to a second row; it did so before.
- **The dashboard's line of facts.** Nothing is cut off. With an 93-character name and three reasons at once it fits one line at 1440 (`pics2/facts-1440.png`), and wraps to two lines at 1024 and three at 720.
  A line this long breaks the 72-character measure, but it is a row of facts and not prose; I accept it. When it wraps, the controls below move once as the count appears. Rare, and not a finding.
- **The banner that stays two seconds.** Right as an idea; N1 is its fault.
- **"Nobody has been told".** True when I saw it on a page that is being read. It goes once the monitor is acknowledged (saw), and when another destination was notified or one is still waiting (read: code and tests; waiting alone: saw).
  N2 is the case where it is not known.

## Checks

- axe (default rules): no violations on an offline monitor and an offline dashboard in both themes, a refused panel at 400, and a dashboard with a refused key.
- Touch at 400: every control in the content could be hit over at least 43 px in height by my probe, which counts whole pixels from the middle, "Try again" included though it is drawn 24 px high. One element without a label could not be probed.
- No sideways scroll on the pages above at the widths named.
- **Not checked:** a screen reader, Firefox and WebKit, a real phone, 200 % zoom, `check.mjs`, `speed.mjs`, the test suites, `app/README.md` from "Reading again" on and decision D122 (left unread as instructed). How far a failed Acknowledge moves the buttons was not measured again.
