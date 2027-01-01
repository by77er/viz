Numbers, units, durations and ages. Two elements: `vz-num` for a cell or a value standing alone, `vz-qty` for a number with its unit inside a sentence.

**`vz-qty`** keeps a quantity whole: the sentence's own face, size and weight, never broken between the number and its unit. It holds one quantity: digits, an optional sign or separator, and its unit, with an ordinary space between them. Only a number with its unit takes it, and clock times; not a word, a name or a query. (Until v10 it was set in the mono at 93% of the sentence, so a line such as "912 ms, above 500 ms since 13:02" changed its face three times. The mono is for what is compared in columns, for axes, code and readouts. A figure that updates in a sentence is at the sentence's end or left-aligned, so its width moves nothing.) A figure that changes while it is read (seconds that pass or are left, a count of what has arrived) also takes `data-running`: its digits are of one width, so it does not shake and nothing after it moves. Keep its words with it in one `vz-phrase`, or a longer figure sends the last of them to the next line. Use `<time class="vz-qty" datetime="…">` for clock times and ages, in a sentence, a heading and the page state line alike, so one event's time looks the same everywhere it is written.

**Units.**

- A space between value and unit ("222 ms", "5 min", "1,284 req/s"); none before "%" ("2.41%") or before a bare per-period unit ("7/h", "5/h").
- Durations: `ns`, `µs`, `ms`, `s`, `min`, `h`, `d`. Minutes are "min", never "m" (a metre). At most two parts, largest first: "2 h 9 min", "4 min 10 s". Durations typed into a field are accepted in any form and echoed in this one.
- Bytes: `B`, `KiB`, `MiB`, `GiB`, `TiB`, binary steps, and ticks at binary-round values (256, 512, 768 MiB).
- Rates: the unit, a slash, the period: "req/s", "MiB/s".
- Counts above 9,999 in a sentence are written with a word: "5.76 billion samples". "5.76 B" is never a count. On an axis, "k" and "M" are allowed if every tick uses the same one.
- Always abbreviate a unit that follows a number. Spell a unit out only where there is no number ("for a few minutes").
- One unit and one scale per column, axis and readout: never "357 m" beside "1.42". Each figure has **three significant digits, at most three decimals** ("795", "62.4", "8.37", "0.456"), so that two values that differ read differently, and the decimal points of a column are in line. The same value has the same digits in the legend, the readout, a table and a sentence. A value too small to write is "< 0.001", never "0"; a value just under 100% is "99.99%" or "> 99.999%", never "100%". A number somebody chose, such as a threshold, keeps every digit it was given: "99.95%".

**Where the unit goes.** Once. In a column of one unit: in the column head ("Last, ms"), cells are bare numbers, right-aligned; a cell with fewer decimals than its column holds the rest free after the figure, invisibly (`data-pad=".00"`), so that the points stand under each other. In a chart: once at the top of the value axis, and in the legend's column head; ticks are bare. In a sentence: after each number.

**Mixed units.** A column whose cells have different units (a "Now" column holding "912 ms", "4 min 10 s", "1.3%") cannot align on the decimal. It is left-aligned mono, each cell carrying its own unit. Right alignment is for columns of one unit only.

**Age of data** ("Updated … ago", "Checked … ago"). In the head of a view that keeps itself current "just now" is anything under a minute, so the head does not count aloud:

| Age | Written | Changes |
|---|---|---|
| under 5 s | "just now" | |
| 5 to 59 s | "12 s ago" | every second |
| 1 to 59 min | "14 min ago" | every minute |
| 1 to 24 h | "3 h ago" | every hour |
| over a day | the absolute time: "17 Nov 09:30" (with the year if it is not this year) | never |

Never "0 s ago". For a fixed past range the age is the age of the fetch, so the head also states the range. Clock times are 24-hour, "13:07"; dates are "18 Nov" or "18 Nov 2026"; never a locale-dependent form.
