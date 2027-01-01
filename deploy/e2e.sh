#!/usr/bin/env bash
# The end-to-end suites (e2e/) on a stage of their own: made, tested, destroyed.
#
#   deploy/e2e.sh all    --stage <name> --out <dir> [--only a,b]    `up`, `suites` and `down`: this last whatever happened, Ctrl-C and a
#                                                                   closed terminal included
#
#   deploy/e2e.sh check  --stage <name>                             whether `up` could start; changes nothing
#   deploy/e2e.sh up     --stage <name> --state <dir>               deploy it, make two tenants, start the webhook receiver
#   deploy/e2e.sh suites --state <dir> --out <dir> [--only a,b]     run the suites: junit.xml and results.json in --out
#   deploy/e2e.sh down   --stage <name>                             delete all of it; fails while anything named viz-<name>-… is left
#
# The "End to end" workflow (.github/workflows/e2e.yml) runs `check`, `up`, `suites` and `down` as steps of its jobs; a person runs
# `all`. All but `suites` need CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID; `suites` runs without them. deploy.sh's variables apply
# to `up` (VIZ_WASM_PREBUILT, VIZ_SKIP_NPM_CI, VIZ_APP_BUILD, …).
#
# `up` checks two things before it makes anything, and `check` checks only them. There are suites to run (e2e/run.mjs); exit 1 if not.
# And nothing is deployed under the name, because `down` deletes everything under it: a stage that is there is somebody's, or was left
# by a run whose `down` failed; exit 4 (and `not_ours=true` said to the workflow).
#
# --state holds the tenants' owner keys, the receiver's secrets and the stage's address, in files of mode 0600. It is never part of
# the results. `all` keeps its own in a temporary directory and removes it.
#
# Cost: US$0.02 to 0.08 a run, modelled from what two runs used (spikes/s25-ci-stage/README.md); the worst case is at the top of the workflow.
set -euo pipefail
cd "$(dirname "$0")/.."

CMD="${1:-}"
if [ $# -gt 0 ]; then shift; fi
STAGE="" STATE="" OUT="" ONLY=""
while [ $# -gt 0 ]; do
  case "$1" in
    --stage) STAGE="$2" ;;
    --state) STATE="$2" ;;
    --out) OUT="$2" ;;
    --only) ONLY="$2" ;;
    *) echo "e2e.sh: unknown argument $1" >&2; exit 2 ;;
  esac
  shift 2
done
need() {
  local v
  for v in "$@"; do
    if [ -z "${!v}" ]; then echo "e2e.sh $CMD: --$(echo "$v" | tr '[:upper:]' '[:lower:]') is missing" >&2; exit 2; fi
  done
}

# Everyone can read this repository's workflow logs. The account's workers.dev name, part of a stage's address, need not be in them.
mask() {
  if [ "${GITHUB_ACTIONS:-}" = true ]; then node -e 'import("./deploy/lib/cf.mjs").then(async (m) => console.log("::add-mask::" + (await m.workersSubdomain())))'; fi
}

# Exits unless there are suites to run and the stage's name is free. When Cloudflare cannot be asked, that is an exit too.
startable() {
  if [ ! -f e2e/run.mjs ]; then
    echo "::error::e2e/run.mjs is not in this checkout: there are no end-to-end suites to run on a stage. Nothing was deployed." >&2
    exit 1
  fi
  local there
  there=$(node deploy/resources.mjs leftovers --stage "$STAGE" | node -e 'const l=JSON.parse(require("fs").readFileSync(0,"utf8"));console.log(Object.values(l).flat().join(" "))')
  if [ -n "$there" ]; then
    if [ -n "${GITHUB_OUTPUT:-}" ]; then echo "not_ours=true" >> "$GITHUB_OUTPUT"; fi
    echo "::error::The stage \"$STAGE\" is already there: $there. Somebody is using it, or an earlier run could not delete it. Nothing was changed. Once it is nobody's: deploy/e2e.sh down --stage $STAGE (or the workflow with only_destroy)." >&2
    exit 4
  fi
}

check() {
  need STAGE
  mask
  startable
  echo "Nothing is deployed as the stage \"$STAGE\", and there are suites to run."
}

up() {
  need STAGE STATE
  mask
  # Before a stage is made: bootstrap never writes over a key, and would say so only once the stage stands.
  local key
  for key in owner.key other.key; do
    if [ -e "$STATE/$key" ] || [ -L "$STATE/$key" ]; then
      echo "e2e.sh: $STATE/$key exists; it may hold a key of an earlier stage. Move it away or name another --state. Nothing was deployed." >&2
      exit 1
    fi
  done
  startable
  OURS=1
  mkdir -p "$STATE"
  chmod 700 "$STATE"
  # Should `down` never run, the stage's ruler and the receiver stop by themselves then.
  VIZ_STAGE_EXPIRES_AT="${VIZ_STAGE_EXPIRES_AT:-$(node -p 'new Date(Date.now() + 3 * 3600e3).toISOString()')}"
  # A stage that did not exist: each Worker's Durable Object classes are created by their migrations, and there is no data one could lose.
  node deploy/configure.mjs --stage "$STAGE" --ids-optional --release plan --quiet > /dev/null
  VIZ_ACK_MIGRATIONS=$(node -p 'require(process.argv[1]).workers.filter((w) => w.deploy !== false && w.migrationTag).map((w) => `${w.canonical}@${w.migrationTag}`).join(" ")' "./deploy/generated/stage-$STAGE/manifest.json")
  export VIZ_STAGE_EXPIRES_AT VIZ_ACK_MIGRATIONS
  deploy/deploy.sh --stage "$STAGE"
  local tenant file
  for tenant in e2e other; do
    if [ "$tenant" = e2e ]; then file=owner.key; else file=other.key; fi
    node deploy/bootstrap.mjs --stage "$STAGE" --tenant "$tenant" --key-file "$STATE/$file"
  done
  node deploy/trial/trial2.mjs sink-up --stage "$STAGE" --state "$STATE/sink" --expires "$VIZ_STAGE_EXPIRES_AT"
  (umask 077 && node -e 'import("./deploy/smoke.mjs").then(async (m) => console.log(await m.publicUrl(process.argv[1])))' "$STAGE" > "$STATE/url")
}

suites() {
  need STATE OUT
  local rc=0
  # The suites get the stage's address and its tenants' keys. They need nothing of the account, and are given nothing of it.
  env -u CLOUDFLARE_API_TOKEN -u CLOUDFLARE_ACCOUNT_ID node e2e/run.mjs --url "$(cat "$STATE/url")" --keys "$STATE" --sink "$STATE/sink" --out "$OUT" ${ONLY:+--only "$ONLY"} || rc=$?
  # What is kept is public too. And: a run that left no results is a failure, whatever it exited with.
  node -e '
    const fs = require("fs"), dir = process.argv[1]
    for (const f of ["junit.xml", "results.json"]) fs.writeFileSync(`${dir}/${f}`, fs.readFileSync(`${dir}/${f}`, "utf8").replace(/([\w-]+\.)+workers\.dev/g, "the-stage.workers.dev"))
    const r = JSON.parse(fs.readFileSync(`${dir}/results.json`, "utf8")), of = (o) => r.tests.filter((t) => t.outcome === o)
    const list = (title, l) => (l.length ? `\n${title}\n\n${l.map((t) => `- ${t.name}${t.note ? `: ${String(t.note).split("\n")[0].slice(0, 200)}` : ""}`).join("\n")}\n` : "")
    const text = `### End to end: ${r.passed} passed, ${r.failed} failed, ${r.todo} known defects, ${r.skipped} skipped, in ${r.seconds} s\n${list("Failed:", of("failed"))}${list("Passes although marked as a known defect (remove the marker):", of("fixed"))}${list("Known defects:", of("todo"))}${list("Not run:", of("skipped"))}`
    if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, text.replace(/[<>]/g, (c) => (c === "<" ? "&lt;" : "&gt;")))
    if (r.passed + r.failed + r.todo === 0) { console.error("e2e.sh: no test ran"); process.exit(1) }
  ' "$OUT" || { if [ "$rc" -eq 0 ]; then rc=1; fi; }
  return "$rc"
}

down() {
  need STAGE
  mask
  local try bad
  # Each of the two can be run again and deletes what is there. A Worker or a bucket that was in use a moment ago can need a second try.
  for try in 1 2 3; do
    bad=0
    node deploy/trial/trial2.mjs sink-down --stage "$STAGE" || bad=1
    node deploy/resources.mjs destroy --stage "$STAGE" || bad=1
    if [ $bad -eq 0 ]; then return 0; fi
    if [ "$try" -lt 3 ]; then sleep "${VIZ_E2E_DOWN_PAUSE_S:-20}"; fi
  done
  echo "::error::The stage \"$STAGE\" is not gone (above: what is left). Run this again: deploy/e2e.sh down --stage $STAGE" >&2
  return 1
}

# Runs a command where the terminal's Ctrl-C does not come: in a session of its own. (Without setsid, as on macOS, it runs here.)
apart() {
  if command -v setsid > /dev/null; then setsid --wait "$@"; else "$@"; fi
}

case "$CMD" in
  check) check ;;
  up) up ;;
  suites) suites ;;
  down) down ;;
  all)
    need STAGE OUT
    STATE=$(mktemp -d "${TMPDIR:-/tmp}/viz-e2e.XXXXXX")
    OURS=0
    # shellcheck disable=SC2329  # the EXIT trap runs it
    clean() {
      local rc=$?
      trap - EXIT
      # Nothing stops the deletion. Not a second Ctrl-C: this shell ignores it, and the deletion runs apart from the terminal, because
      # Node takes a signal back that its parent ignores. And not that nobody reads any more (a closed terminal, a `| tee` that the same
      # Ctrl-C ended), where the first line written would end what writes it: it writes to a file, shown at the end.
      trap '' HUP INT PIPE TERM
      if [ "$OURS" = 1 ]; then
        echo "e2e.sh: deleting the stage \"$STAGE\" (what that says goes to $OUT/destroy.log)" >&2 || true
        mkdir -p "$OUT"
        apart bash deploy/e2e.sh down --stage "$STAGE" > "$OUT/destroy.log" 2>&1 || rc=1
        cat "$OUT/destroy.log" >&2 || true
      fi
      rm -rf "$STATE"
      exit "$rc"
    }
    trap clean EXIT
    trap 'exit 129' HUP
    trap 'exit 130' INT
    trap 'exit 141' PIPE
    trap 'exit 143' TERM
    up
    suites
    ;;
  *) echo "usage: deploy/e2e.sh all|check|up|suites|down [--stage <name>] [--state <dir>] [--out <dir>] [--only a,b]" >&2; exit 2 ;;
esac
