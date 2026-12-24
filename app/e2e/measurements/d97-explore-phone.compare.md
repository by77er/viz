
### 4 series (sum by (service) (rate(http_requests_total[5m]))), phone

| What | Budget | Before | After | Within budget (After)? |
|---|---|---|---|---|
| Press on Run query: pointerdown to the pressed frame | 50 ms | 14 (10, 21) | 12 (11, 19) | yes |
| Click on Run query to the busy state painted | 100 ms | 45 (37, 51) | 38 (37, 50) | yes |
| Typing: keydown to the next frame, 75th percentile of the 60 keys of a run | 50 ms | 17 (15, 18) | 18 (15, 20) | yes |
| Typing: the slowest key of a run (not a budget figure) |  | 24 (23, 29) | 24 (23, 32) |  |
| Typing: keys over 50 ms, of 60 |  | 0 (0, 0) | 0 (0, 0) |  |
| Crosshair: pointer move to the next frame | 50 ms | 40 (40, 41) | 40 (40, 41) | yes |
| Chart to table | 100 ms | 41 (39, 48) | 40 (37, 42) | yes |
| Table to text | 100 ms | 37 (23, 46) | 37 (36, 50) | yes |
| Text to chart | 100 ms | 42 (40, 46) | 37 (36, 42) | yes |
| Legend row chosen: release to the chosen row painted | 100 ms | 50 (36, 51) | 50 (49, 51) | yes |
| Response to paint, from the last byte (includes reading and parsing the body) | 100 ms | 26 (24, 27) | 25 (25, 26) | yes |
| Release of Run query to the result painted, network included (not a budget figure) |  | 502 (494, 516) | 504 (502, 516) |  |
| Worst interaction, Event Timing, before typing and crosshair | 200 ms | 40 (40, 48) | 48 (40, 48) | yes |
| Worst interaction, Event Timing, the whole run | 200 ms | 40 (40, 48) | 48 (40, 48) | yes |
| Layout shift, first load (every entry: no input is given) | 0.05 | 0.0000 (0.0000, 0.0000) | 0.0000 (0.0000, 0.0000) | yes |
| Layout shift, query run (entries not marked as following input) | 0.05 | 0.0000 (0.0000, 0.0000) | 0.0000 (0.0000, 0.0000) | yes |
| Layout shift, query run (every entry, those marked as following the press included) | 0.05 | 0.0000 (0.0000, 0.0000) | 0.0000 (0.0000, 0.0000) | yes |

- Before: 20 runs, load at run start median 0.9 (0.6 to 1.2) on 4 cores, 20 of 20 runs judged, calibration 241 ms (median of 4 batches)
- After: 20 runs, load at run start median 0.8 (0.7 to 1.1) on 4 cores, 20 of 20 runs judged, calibration 242 ms (median of 4 batches)

### 36 series (sum by (service, route, status) (rate(http_requests_total[5m]))), phone

| What | Budget | Before | After | Within budget (After)? |
|---|---|---|---|---|
| Press on Run query: pointerdown to the pressed frame | 50 ms | 11 (11, 20) | 12 (11, 13) | yes |
| Click on Run query to the busy state painted | 100 ms | 37 (36, 51) | 37 (37, 40) | yes |
| Typing: keydown to the next frame, 75th percentile of the 60 keys of a run | 50 ms | 18 (16, 19) | 18 (16, 19) | yes |
| Typing: the slowest key of a run (not a budget figure) |  | 26 (24, 28) | 24 (23, 33) |  |
| Typing: keys over 50 ms, of 60 |  | 0 (0, 0) | 0 (0, 0) |  |
| Crosshair: pointer move to the next frame | 50 ms | 42 (42, 42) | 42 (42, 43) | yes |
| Chart to table | 100 ms | 50 (49, 55) | 52 (49, 61) | yes |
| Table to text | 100 ms | 36 (26, 38) | 36 (36, 37) | yes |
| Text to chart | 100 ms | 42 (40, 46) | 38 (36, 43) | yes |
| Legend row chosen: release to the chosen row painted | 100 ms | 50 (37, 52) | 51 (39, 53) | yes |
| Response to paint, from the last byte (includes reading and parsing the body) | 100 ms | 33 (32, 37) | 34 (32, 37) | yes |
| Release of Run query to the result painted, network included (not a budget figure) |  | 569 (554, 585) | 568 (557, 572) |  |
| Worst interaction, Event Timing, before typing and crosshair | 200 ms | 48 (48, 56) | 56 (48, 64) | yes |
| Worst interaction, Event Timing, the whole run | 200 ms | 48 (48, 56) | 56 (48, 64) | yes |
| Layout shift, first load (every entry: no input is given) | 0.05 | 0.0000 (0.0000, 0.0000) | 0.0000 (0.0000, 0.0000) | yes |
| Layout shift, query run (entries not marked as following input) | 0.05 | 0.0000 (0.0000, 0.0000) | 0.0000 (0.0000, 0.0000) | yes |
| Layout shift, query run (every entry, those marked as following the press included) | 0.05 | 0.0000 (0.0000, 0.0000) | 0.0000 (0.0000, 0.0000) | yes |

- Before: 20 runs, load at run start median 0.9 (0.7 to 1.1) on 4 cores, 20 of 20 runs judged, calibration 241 ms (median of 4 batches)
- After: 20 runs, load at run start median 0.8 (0.6 to 1.1) on 4 cores, 20 of 20 runs judged, calibration 242 ms (median of 4 batches)
