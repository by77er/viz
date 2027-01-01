# "Send data" says what happens to what is sent (2027-01-01)

**Status: reviewed by somebody who did not write it: approve with changes (`review.md`). All nine findings are dealt with, and the pictures are drawn again after that.**

Text, tables and code blocks only: no token, class or component is new or changed. The answers it describes are D116 in
`design/DECISIONS.md`.

**Who reads it, and to do what.** Someone who sets up Prometheus, a Collector, Alloy or a program to send to viz, and copies a file;
and someone whose sender logs a refusal, and who wants to know what is lost and which limit it was.

| Where | Before | After |
|---|---|---|
| `/docs/ingest`, the table of paths | three paths are each called "traces or logs" | what each path takes, and its signal; `/api/v1/push`; the scope is said once, above |
| `/docs/ingest`, OpenTelemetry | the Collector's file names a receiver that it does not have, and does not start | the receiver, and the ports it listens on; "Straight from a program", four variables for an SDK; under each block for Alloy, how to point something at it |
| `/docs/ingest`, What log records become | | the library and the event's name of a record |
| `/docs/ingest`, Loki push | one file for "Promtail or Alloy" that Alloy cannot read | Alloy's `loki.write` first; Promtail last, with the date its support ended; what a 400 leaves stored |
| `/docs/ingest`, Limits | two tables; "refused whole" | six tables: one request, one series, how old data may be, one span, one log record, attributes, each led in by what is refused; how a tenant's limits are divided |
| `/docs/ingest`, Answers and retries | | what is stored after a 400 and a 413, a row for 404, how old data may be when it arrives |
| `/docs/control`, Limits | | one instance of a service can use half of a limit, with a link to why |
| `/docs/getting-started` | "An empty JSON object answers success." | what viz answers, and what another answer means |

`/docs` and `/docs/changelog` gain a path and an entry, and are not pictured.

`compare/<page>-<part>-<theme>-<width>.png`: before at the left, after at the right, both themes, 1440 and 400 px wide, at one
image pixel per CSS pixel; at 1440 without the navigation. Made with `design-system/tools/shots.mjs` from the two `docs/site.json` files, served as the gateway serves them.

What to look at: the six tables of limits one under the other, each led in by a line that says whose limits they are, and the same at 400 px, where
each row folds; and the three code blocks of "OpenTelemetry" before its first heading.

**Tried as printed** (2027-01-01, a whole viz on this machine, nothing on Cloudflare): every `curl` of the page and of "Getting started" is answered 200 or 204;
`promtool` takes the file for Prometheus; the Collector 0.167.0 starts with its file, listens on both ports, and viz has the log record sent to it; Alloy takes its three
files; a Python and a Node program with the four variables and nothing else send a span that viz has. The suites `ingest-senders`, where Prometheus, the Collector, Alloy and
Promtail send for a while with these files, and the page's own tests in `docs` pass against it.
