#!/usr/bin/env bash
# all-images.sh <main's checkout> <tools dir> <work dir> <out dir>: from the root of a checkout with the recording in place and app/, design-system/
# and demo/ installed and built, on this machine and on main's: every image of the public demo. Before and after are taken by the same browser.
set -euo pipefail
MAIN=$1; X=$2; W=$3; O=$4; mkdir -p "$W" "$O"
REC=demo/frozen/recording/recording.json
T=$(node -e 'const t=require("fs").readFileSync("demo/frozen/wrangler.jsonc","utf8");console.log(/"FROZEN_AT": "([^"]+)"/.exec(t)[1])')
ENDED_AT=$(node -e 'console.log(new Date(Date.parse(process.argv[1]) + 60000).toISOString())' "$T")   # past, on the recording's own day
pids=(); trap 'kill "${pids[@]}" 2>/dev/null || true' EXIT
serve() { # port, name, change to the configuration
  sed -e 's/"limit": *120/"limit": 100000/' -e "$3" demo/frozen/wrangler.jsonc > "demo/frozen/wrangler.$2.jsonc"
  (cd demo/frozen && exec env WRANGLER_SEND_METRICS=false node ../node_modules/wrangler/bin/wrangler.js dev --local --config "wrangler.$2.jsonc" --port "$1" --inspector-port $(($1 + 1)) --persist-to "$W/state-$2") > "$O/$2.log" 2>&1 &
  pids+=($!)
  for i in $(seq 1 90); do [ "$(curl -s -m 3 -o /dev/null -w '%{http_code}' "http://127.0.0.1:$1/")" != 000 ] && return; sleep 1; done
  echo "$2 did not start"; tail -20 "$O/$2.log"; exit 1
}
serve 18961 look 's/x/x/'
serve 18971 limited 's/"limit": 100000/"limit": 4/'
serve 18981 ended 's/"EXPIRES_AT": "[^"]*"/"EXPIRES_AT": "'"$ENDED_AT"'"/'
node "$X/main-app.mjs" 18991 "$MAIN/app/dist" http://127.0.0.1:18961 > "$O/main-app.log" 2>&1 & pids+=($!)
sleep 2
export LIMITED=http://127.0.0.1:18971 ENDED=http://127.0.0.1:18981
shots() { node "$X/scenarios.mjs" "$1" "$REC" "$W/$2.json" "$3" ${4:+"$4"}; (cd design-system && node tools/shots.mjs scenario "$W/$2.json" "$W/$2") > "$O/$2.log" 2>&1 || { tail -5 "$O/$2.log"; exit 1; }; grep -h 'page error' "$O/$2.log" || true; }
shots http://127.0.0.1:18991 before pairs "$T"   # its clock stands at the instant, so both sides ask for the same data
shots http://127.0.0.1:18961 after pairs
shots http://127.0.0.1:18961 states states
shots http://127.0.0.1:18961 pages pages
shots http://127.0.0.1:18961 special special
(cd design-system && node tools/shots.mjs compare "$W/before" "$W/after" "$W/compare" "Before: main, signed in" "After: the recording")
bash "$X/reduce.sh" "$W/compare" "$O/compare"
bash "$X/sheets.sh" "$W/states" "$O/states" explore-empty explore-7d explore-before explore-2-jan explore-wrong monitor-refused dashboard-refused dashboard-text commands no-such-page
bash "$X/sheets.sh" "$W/special" "$O/states" limited monitor-limited ended
bash "$X/sheets.sh" "$W/pages" "$O/dashboards" drilldown infrastructure orders runbook
ls "$W/before" | wc -l; ls "$W/after" | wc -l; du -sh "$O"/*/
