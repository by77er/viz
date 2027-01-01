# The changelog names what events keep, and the new name of a rate (2027-01-01)

**Status: reviewed by someone who did not write it: approve with changes, no second look needed. All four findings are repaired
([review.md](review.md)), and the pictures show the pages after that.** The query over both names was run against a viz on Cloudflare (1 January
2027): each name comes back for its own time. After the review the entry also names `1/min`, since every unit that begins with `1/` changes.

An entry of its own and one more sentence on `/docs/changelog`, and the name of a rate in the list of units on `/docs/ingest`: no token, class or component is
new or changed.

**Who reads it, and to do what.** Someone whose panel lost a series after a release, and looks for why: the name of a metric whose unit begins with `1/` has
changed. They need the new name, what to change, and how to see the data stored before.

`compare/changelog-<theme>-<width>.png` (one screen, at "Recent changes") and `compare/ingest-<theme>-<width>.png` ("What metrics become"): before at the left,
after at the right, both themes, 1440 and 400 px wide. Made with `design-system/tools/shots.mjs` from the two `docs/site.json` files, served as the
gateway serves them.

# The limits of a log record, now that viz stores the longer values (2027-01-01)

**Status: reviewed by someone who did not write it: approve. Both remarks are in, and the pictures show the table with them.**

On `/docs/ingest`, in the table "One log record", the value of a label and the value of a metadata entry had one row, because they had one limit. They have a
row each: 8 KiB and 65,535 bytes. The row of the metadata says what an entry is for somebody who sends OTLP, and the total says that it is for names and
values together.

**Who reads it, and to do what.** Somebody whose log record was refused, or who wants to know whether a stack trace fits.

`stored/limits-<theme>-<width>.png`: before at the left, after at the right, both themes, 1440 and 400 px wide.
