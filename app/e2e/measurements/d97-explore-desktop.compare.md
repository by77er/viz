
### 4 series (sum by (service) (rate(http_requests_total[5m]))), desktop

| What | Budget | Before | After | Within budget (After)? |
|---|---|---|---|---|
| Press on Run query: pointerdown to the pressed frame | 50 ms | 9 (9, 12) | 9 (9, 10) | yes |
| Click on Run query to the busy state painted | 100 ms | 20 (20, 27) | 21 (20, 23) | yes |
| Typing: keydown to the next frame, 75th percentile of the 60 keys of a run | 50 ms | 15 (14, 15) | 14 (14, 15) | yes |
| Typing: the slowest key of a run (not a budget figure) |  | 24 (22, 25) | 22 (22, 27) |  |
| Typing: keys over 50 ms, of 60 |  | 0 (0, 0) | 0 (0, 0) |  |
| Crosshair: pointer move to the next frame | 50 ms | 24 (24, 25) | 24 (23, 25) | yes |
| Chart to table | 100 ms | 25 (25, 28) | 25 (24, 26) | yes |
| Table to text | 100 ms | 19 (16, 34) | 18 (16, 34) | yes |
| Text to chart | 100 ms | 19 (18, 35) | 19 (18, 31) | yes |
| Legend row chosen: release to the chosen row painted | 100 ms | 27 (25, 31) | 28 (25, 33) | yes |
| Response to paint, from the last byte (includes reading and parsing the body) | 100 ms | 28 (28, 29) | 28 (27, 30) | yes |
| Release of Run query to the result painted, network included (not a budget figure) |  | 497 (496, 504) | 498 (496, 502) |  |
| Worst interaction, Event Timing, before typing and crosshair | 200 ms | 24 (24, 32) | 24 (24, 24) | yes |
| Worst interaction, Event Timing, the whole run | 200 ms | 40 (40, 40) | 40 (40, 40) | yes |
| Layout shift, first load (every entry: no input is given) | 0.05 | 0.0000 (0.0000, 0.0000) | 0.0000 (0.0000, 0.0000) | yes |
| Layout shift, query run (entries not marked as following input) | 0.05 | 0.0000 (0.0000, 0.0000) | 0.0000 (0.0000, 0.0000) | yes |
| Layout shift, query run (every entry, those marked as following the press included) | 0.05 | 0.0000 (0.0000, 0.0000) | 0.0000 (0.0000, 0.0000) | yes |

- Before: 20 runs, load at run start median 0.9 (0.7 to 1.4) on 4 cores, 20 of 20 runs judged, calibration 242 ms (median of 4 batches)
- After: 20 runs, load at run start median 0.9 (0.6 to 1.4) on 4 cores, 20 of 20 runs judged, calibration 241 ms (median of 4 batches)

### 36 series (sum by (service, route, status) (rate(http_requests_total[5m]))), desktop

| What | Budget | Before | After | Within budget (After)? |
|---|---|---|---|---|
| Press on Run query: pointerdown to the pressed frame | 50 ms | 10 (9, 11) | 9 (9, 12) | yes |
| Click on Run query to the busy state painted | 100 ms | 21 (20, 23) | 21 (19, 22) | yes |
| Typing: keydown to the next frame, 75th percentile of the 60 keys of a run | 50 ms | 15 (15, 15) | 15 (15, 15) | yes |
| Typing: the slowest key of a run (not a budget figure) |  | 23 (22, 24) | 23 (22, 27) |  |
| Typing: keys over 50 ms, of 60 |  | 0 (0, 0) | 0 (0, 0) |  |
| Crosshair: pointer move to the next frame | 50 ms | 26 (26, 27) | 25 (25, 26) | yes |
| Chart to table | 100 ms | 38 (37, 40) | 38 (37, 43) | yes |
| Table to text | 100 ms | 20 (19, 34) | 22 (20, 35) | yes |
| Text to chart | 100 ms | 20 (20, 35) | 22 (21, 34) | yes |
| Legend row chosen: release to the chosen row painted | 100 ms | 26 (23, 28) | 26 (24, 31) | yes |
| Response to paint, from the last byte (includes reading and parsing the body) | 100 ms | 43 (42, 47) | 41 (40, 43) | yes |
| Release of Run query to the result painted, network included (not a budget figure) |  | 615 (613, 631) | 615 (612, 628) |  |
| Worst interaction, Event Timing, before typing and crosshair | 200 ms | 40 (40, 40) | 40 (40, 48) | yes |
| Worst interaction, Event Timing, the whole run | 200 ms | 48 (40, 48) | 48 (40, 48) | yes |
| Layout shift, first load (every entry: no input is given) | 0.05 | 0.0000 (0.0000, 0.0000) | 0.0000 (0.0000, 0.0000) | yes |
| Layout shift, query run (entries not marked as following input) | 0.05 | 0.0000 (0.0000, 0.0000) | 0.0000 (0.0000, 0.0000) | yes |
| Layout shift, query run (every entry, those marked as following the press included) | 0.05 | 0.0000 (0.0000, 0.0000) | 0.0000 (0.0000, 0.0000) | yes |

- Before: 20 runs, load at run start median 0.8 (0.6 to 1.6) on 4 cores, 20 of 20 runs judged, calibration 242 ms (median of 4 batches)
- After: 20 runs, load at run start median 0.9 (0.7 to 1.1) on 4 cores, 20 of 20 runs judged, calibration 241 ms (median of 4 batches)
