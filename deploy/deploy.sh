#!/usr/bin/env bash
# Deploys viz: production (viz.bitcru.sh) by default, or a stage (viz-<stage>-…, workers.dev).
#
#   deploy/deploy.sh [--stage <name>] [--skip-smoke]
#   deploy/deploy.sh --install-only     npm ci in deploy/ and every deployed component, then stop.
#                                       Needs no credential: the workflow runs it in a step without
#                                       any, then the deploy itself with VIZ_SKIP_NPM_CI=1
#
# Environment:
#   CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID   required (not for --install-only)
#   VIZ_RELEASE_SHA        the release id (CI: the git SHA; default GITHUB_SHA)
#   VIZ_ACK_MIGRATIONS     what the release may do, by name: Durable Object migrations it applies, "viz-ingest@v2", and what it
#                          takes away from a Worker that serves, "viz-ingest/OLD_QUEUE" (deploy/README.md)
#   SMOKE_KEY              an API key with the scopes write, read and monitors:read, for the smoke test. Without it
#                          nobody checks whether data flows, and the summary warns of it (deploy/README.md, "The key
#                          of the smoke test")
#   VIZ_NO_ROLLBACK=1      a failed smoke test is reported and the release stays (the workflow's no_automatic_rollback): for the
#                          repair of a viz whose trouble takes longer to clear than the smoke test waits. A promotion
#                          that fails still puts back what it had promoted
#   VIZ_WASM_PREBUILT=1    use the .wasm modules already in place (CI: built and tested by the checks)
#   VIZ_SKIP_NPM_CI=1      use node_modules as they are (a shared checkout where others are working; or
#                          the workflow, after --install-only). An app build made HERE then links app/'s
#                          and design-system/'s node_modules into its export; its stamp says "linked",
#                          and production refuses that for a release that is a commit
#   VIZ_APP_BUILD=<dir>    the web app's build, handed over by `node deploy/app.mjs handover` run where
#                          no secret is (the workflow's app-build job): taken as data, verified against
#                          this checkout, never executed. Without it the app is built here, with the
#                          credentials removed from the build's environment: weaker, see below. Under
#                          GitHub Actions it is required
#   VIZ_APP_WITHOUT_STAGE_EVIDENCE="<reason>"   the owner's override for the first production release
#                          with the web app when no stage is recorded to have gone before it
#                          (deploy/records/app-stage-evidence.json); logged and recorded
#   VIZ_WITHOUT_APP=1      a stage only: viz-gateway without the web app (recorded in the release
#                          record); production always serves it (D74)
#   VIZ_APP_NO_CARRY=1     keep no file of earlier app builds in this release (a page opened before
#                          it then gets 404 for a chunk it has not loaded yet). This is how a known-bad
#                          build's files stop being served; the workflow's app_drop_kept_files input
#   VIZ_STAGE_EXPIRES_AT   a stage only: ISO time after which its ruler stops evaluating by itself
#   VIZ_FRESH_READ_MS      how long to wait for Cloudflare to find what this deploy has just made (a version, a
#                          Worker, a secret), in ms; default here 60000. It is spent only while something is missing
#   VIZ_OAUTH_WITHOUT_RATE_LIMITS=1   a stage only: viz-control without D70's rate limits (recorded in the
#                          release record; the key is then put without them); production never
#   VIZ_OAUTH_PUBLIC=1     a stage only: set OAUTH_PUBLIC on viz-control (raises the oauth-public
#                          rollback floor); every production viz-control has it
#   VIZ_ROTATE_SECRETS     generated Worker secrets to REPLACE in this release, e.g. "OAUTH_CLIENT_KEY"
#                          (invalidates every registered OAuth client; see deploy/README.md). Without
#                          it a generated secret is created only where it is missing, never replaced.
#
# Steps: build both WASM engines; npm ci in each deployed component (no install scripts); the web
# app: take the build handed over (VIZ_APP_BUILD), or build it here in an export of its sources
# outside the checkout, with no credential in the build's environment; verify it against this
# checkout and stage it for viz-gateway (deploy/app.mjs); resources; configure; release (upload
# every Worker, then promote callees first); smoke test through the public URL, the web app
# included.
#
# Who can read the Cloudflare token (review of D74, M-1). The app's build runs third-party code. In
# the workflow it runs in another job, which holds no secret, and only its output arrives here. Run
# from this script it gets an environment without the credentials, but it is still a child of this
# shell and runs as the same user: it could read this shell's environment from /proc, or rewrite a
# file a later step runs. That is the trust a local or stage deploy places in the app's locked
# dependencies; a production deploy should come from the workflow.
#
# A failed app build, like any failed step before the release, leaves the previous release
# untouched (exit 1); a missing, stale or altered build is refused by the release itself (exit 3).
#
# A failed smoke test rolls back when the release applied no Durable Object migration and is not
# forward-only; otherwise it fails loudly instead. It goes back to the last good release: the one that
# last passed this smoke test, or that a rollback last put back, as recorded in the deployment's own R2
# bucket (lib/good.mjs, design/DECISIONS.md D120). What serves when a deploy starts may be the half of
# another one that was stopped; the release says so, and which release it would go back to, or that it
# would go back to none, before it uploads anything. It does not go back to the
# release that serves for a check of the data that this one had failed before the deploy, nor for a key
# that does not work: both are asked first (smoke.mjs before). A key that is refused before and after
# the deploy, where what served had not passed either, ends with exit 1, no record and no rollback. Exit codes:
# 0 deployed and healthy; 1 failed; 3 refused before anything was promoted: an unacknowledged
# migration, a rollback floor (INGEST_SIGNALS before its readers, a floor Worker below its floor
# after the switch was on, the switch set as a secret), a web app build that is missing, stale or not
# what was staged, a rotation of a secret the release does not generate, or, for a viz-control uploaded in phase 1 (every release once it exists), its generated
# key set but missing from the upload, the newest version not this run's upload, or the key landing
# on another run's upload. The same three key refusals for a viz-control that goes out with
# `wrangler deploy` in phase 2 (new, or applying a migration) come after the Workers before it were
# promoted and while viz-control serves without its key: exit 1 (deploy/README.md, "When a deploy
# fails").
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

STAGE=""
SMOKE=1
INSTALL_ONLY=0
while [ $# -gt 0 ]; do
  case "$1" in
    --stage) STAGE="$2"; shift 2 ;;
    --skip-smoke) SMOKE=0; shift ;;
    --install-only) INSTALL_ONLY=1; shift ;;
    *) echo "deploy.sh: unknown argument $1" >&2; exit 2 ;;
  esac
done

# npm ci in deploy/ and in every deployed component, without install scripts: wrangler bundles their
# sources and needs their packages' files, not their scripts (verified from a fresh export:
# deploy/README.md, "How it was verified"). No credential is needed or wanted here.
install_all() {
  # shellcheck disable=SC2016
  for d in deploy $(node -e 'const p=require("./deploy/workers.json");console.log(p.workers.filter(w=>w.deploy!==false&&w.component!=="deploy/gateway").map(w=>w.component).join(" "))'); do
    echo "  $d"
    (cd "$d" && npm ci --ignore-scripts --no-audit --no-fund --loglevel=error)
  done
}
if [ $INSTALL_ONLY -eq 1 ]; then
  for v in CLOUDFLARE_API_TOKEN SMOKE_KEY; do
    if [ -n "${!v:-}" ]; then echo "deploy.sh --install-only: $v is set, and an install is where it must not be. Run it in a step without secrets." >&2; exit 2; fi
  done
  echo "==> npm ci (deploy/ and every deployed component; no install scripts, no credentials)"
  install_all
  exit 0
fi
STAGE_ARGS=()
TARGET=production
if [ -n "$STAGE" ]; then STAGE_ARGS=(--stage "$STAGE"); TARGET="stage-$STAGE"; fi
: "${CLOUDFLARE_API_TOKEN:?CLOUDFLARE_API_TOKEN is not set}"
: "${CLOUDFLARE_ACCOUNT_ID:?CLOUDFLARE_ACCOUNT_ID is not set}"
export VIZ_RELEASE_SHA="${VIZ_RELEASE_SHA:-${GITHUB_SHA:-local-$(date -u +%Y%m%dT%H%M%S)}}"
# Longer than lib/secrets.mjs's own default: 24.7 s of such a lag has been measured (design/DECISIONS.md D106).
export VIZ_FRESH_READ_MS="${VIZ_FRESH_READ_MS:-60000}"
OUT="$ROOT/deploy/generated/$TARGET"
mkdir -p "$OUT"

STEPS=()
started=$(date +%s)
step() { echo; echo "==> $*"; }
note() { STEPS+=("$1"); }
# shellcheck disable=SC2329  # invoked by the EXIT trap
finish() {
  local code=$?
  # The app build this script made itself (not one handed over): build output, removed.
  if [ -n "${HANDOVER_TMP:-}" ]; then rm -rf "$HANDOVER_TMP"; fi
  echo
  echo "==== deploy summary: $TARGET, release $VIZ_RELEASE_SHA ===="
  for s in ${STEPS[@]+"${STEPS[@]}"}; do echo "  $s"; done
  echo "  elapsed: $(( $(date +%s) - started )) s; exit $code"
  if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then
    { echo "### deploy.sh: $TARGET, exit $code"; for s in ${STEPS[@]+"${STEPS[@]}"}; do echo "- $s"; done; } >> "$GITHUB_STEP_SUMMARY"
  fi
}
trap finish EXIT

step "WASM engines"
if [ "${VIZ_WASM_PREBUILT:-0}" = 1 ]; then
  for f in engine/wasm/js/viz_engine.wasm engine/wasm-query/js/viz_query.wasm; do
    [ -s "$f" ] || { echo "VIZ_WASM_PREBUILT=1 but $f is missing" >&2; exit 1; }
    echo "  $f $(sha256sum "$f" | cut -c1-16) ($(wc -c < "$f") bytes), prebuilt"
  done
  note "wasm: prebuilt modules used"
else
  CARGO_BUILD_JOBS=2 engine/wasm/build.sh
  CARGO_BUILD_JOBS=2 engine/wasm-query/build.sh
  note "wasm: both engines built"
fi

# The names of this shell's variables that are credentials, as `env -u NAME` arguments: what the
# installs and the app's build run without.
SCRUB=()
for v in $(compgen -e); do
  case "$v" in
    CLOUDFLARE_*|CF_API*|WRANGLER_*|ACTIONS_*|SMOKE_KEY|*TOKEN*|*SECRET*|*PASSWORD*|*CREDENTIAL*|*_KEY|*_KEY_*|KEY_*) SCRUB+=(-u "$v") ;;
  esac
done
export -f install_all

step "npm ci"
if [ "${VIZ_SKIP_NPM_CI:-0}" = 1 ]; then
  note "npm ci: skipped (VIZ_SKIP_NPM_CI=1)"
else
  # Without the credentials in the installs' environment, and without install scripts. Weaker than
  # the workflow, where the installs run in a step that was never given a secret.
  env ${SCRUB[@]+"${SCRUB[@]}"} bash -c 'set -euo pipefail; install_all'
  note "npm ci: deploy and every deployed component (no install scripts, no credentials in their environment)"
fi

step "web app"
if [ "${VIZ_WITHOUT_APP:-0}" = 1 ]; then
  [ -n "$STAGE" ] || { echo "VIZ_WITHOUT_APP=1 is for a stage only: production serves the web app (D74)" >&2; exit 1; }
  note "web app: NOT built (VIZ_WITHOUT_APP=1); this stage's viz-gateway serves none"
else
  APP_ARGS=()
  if [ "${VIZ_APP_NO_CARRY:-0}" = 1 ]; then APP_ARGS=(--no-carry); fi
  if [ -n "${VIZ_APP_BUILD:-}" ]; then
    # Built by a job that holds no secret (the workflow's app-build): data, verified below.
    HANDOVER="$VIZ_APP_BUILD"
    [ -d "$HANDOVER" ] || { echo "VIZ_APP_BUILD=$HANDOVER is not a directory" >&2; exit 1; }
    APP_HOW="handed over in $HANDOVER"
  else
    if [ "${GITHUB_ACTIONS:-}" = true ]; then
      echo "deploy.sh: under GitHub Actions the web app is built by the job that holds no secret (app-build) and handed over: VIZ_APP_BUILD is not set, and this job, which holds the Cloudflare token, does not build it." >&2
      exit 1
    fi
    # Built here: in an export of the sources outside the checkout (never in app/), by a process
    # whose environment has no credential. Its output is then taken as data, exactly as in the workflow.
    HANDOVER_TMP=$(mktemp -d "${TMPDIR:-/tmp}/viz-app-handover.XXXXXX")
    HANDOVER="$HANDOVER_TMP"
    env ${SCRUB[@]+"${SCRUB[@]}"} node deploy/app.mjs handover ${STAGE_ARGS[@]+"${STAGE_ARGS[@]}"} --release "$VIZ_RELEASE_SHA" --out "$HANDOVER" > /dev/null
    APP_HOW="built here without credentials in the build's environment"
  fi
  # Verified against this checkout (source hash, serve.json, every file's SHA-256) and staged; runs
  # no npm and no code of app/. A failure of either step stops here.
  APP_BUILT=$(node deploy/app.mjs build ${STAGE_ARGS[@]+"${STAGE_ARGS[@]}"} --release "$VIZ_RELEASE_SHA" --from "$HANDOVER" ${APP_ARGS[@]+"${APP_ARGS[@]}"})
  # shellcheck disable=SC2016
  note "web app: $(node -e 'const a=JSON.parse(process.argv[1]);console.log(`build ${a.build.slice(0,12)}, ${a.files} files, ${a.kept} kept from earlier builds${a.dropped?`, ${a.dropped} not kept (see above)`:""}${a.install&&a.install!=="ci"?`, dependencies ${a.install}`:""}${a.filesNamed===false?"; ITS FILE LIST DOES NOT FIT VIZ_APP_FILES: the next release keeps none of its files":""}`)' "$APP_BUILT") ($APP_HOW)"
  if [ "${VIZ_APP_NO_CARRY:-0}" = 1 ]; then note "web app: NO file of earlier builds kept, as asked (VIZ_APP_NO_CARRY=1)"; fi
fi

step "resources"
node deploy/resources.mjs ensure ${STAGE_ARGS[@]+"${STAGE_ARGS[@]}"}
note "resources: present"

step "configure"
CONFIGURE_ARGS=()
if [ -n "${VIZ_STAGE_EXPIRES_AT:-}" ]; then CONFIGURE_ARGS=(--expires "$VIZ_STAGE_EXPIRES_AT"); fi
if [ "${VIZ_OAUTH_WITHOUT_RATE_LIMITS:-0}" = 1 ]; then CONFIGURE_ARGS+=(--oauth-without-rate-limits); fi
if [ "${VIZ_OAUTH_PUBLIC:-0}" = 1 ]; then CONFIGURE_ARGS+=(--oauth-public); fi
if [ "${VIZ_WITHOUT_APP:-0}" = 1 ]; then CONFIGURE_ARGS+=(--without-app); fi
node deploy/configure.mjs ${STAGE_ARGS[@]+"${STAGE_ARGS[@]}"} ${CONFIGURE_ARGS[@]+"${CONFIGURE_ARGS[@]}"} --release "$VIZ_RELEASE_SHA" > /dev/null
note "configure: deploy/generated/$TARGET"

if [ $SMOKE -eq 1 ]; then
  step "what works before the deploy"
  # Whether the key works and which checks fail already: neither is a reason to put the release before this one back.
  rm -f "$OUT/smoke-before.json" "$OUT/smoke.json"
  if node deploy/smoke.mjs before ${STAGE_ARGS[@]+"${STAGE_ARGS[@]}"}; then
    NOW=$(node -e 'try{console.log(require(process.argv[1]).says)}catch{}' "$OUT/smoke-before.json")
    if [ -n "$NOW" ]; then note "before the deploy: $NOW"; fi
  else note "before the deploy: could not be asked (see above), so every check that fails after it counts against this release"; fi
fi

step "release: upload, then promote"
set +e
node deploy/release.mjs deploy ${STAGE_ARGS[@]+"${STAGE_ARGS[@]}"}
rc=$?
set -e
if [ $rc -eq 3 ]; then note "release: REFUSED before promoting anything (see above: an unacknowledged Durable Object migration, something the release takes away, a rollback floor, the web app's build, a first production release with the web app that no stage went before, or a generated secret)"; exit 3; fi
if [ $rc -ne 0 ]; then
  # Where it stopped, what was put back, and whether running the same command again is all there is to do.
  # shellcheck disable=SC2016
  FAILED=$(node -e 'try{console.log(require(process.argv[1]).summary)}catch{}' "$OUT/failed.json")
  note "release: ${FAILED:-FAILED (see above). Which release each Worker serves is not known here: node deploy/release.mjs status ${STAGE_ARGS[*]-}}"
  exit 1
fi
note "release: promoted; record deploy/generated/$TARGET/release.json"
# Generated secrets, by name only (lib/secrets.mjs): kept, created or rotated.
# shellcheck disable=SC2016
SECRETS=$(node -e 'const r=require(process.argv[1]);console.log((r.secrets||[]).map(s=>`${s.name} on ${s.worker} ${s.action}`).join(", "))' "$OUT/release.json")
if [ -n "$SECRETS" ]; then note "secrets: $SECRETS"; fi
# The first production release with the web app: the stage that went before it, or the owner's override (review of D74, M-2).
# shellcheck disable=SC2016
APP_STAGE=$(node -e 'const s=require(process.argv[1]).appStage;console.log(!s?"":s.override?`OVERRIDE, no stage before it: "${s.override}"`:`stage ${s.evidence.stage} went before it (vouched for by ${s.evidence.by})`)' "$OUT/release.json")
if [ -n "$APP_STAGE" ]; then note "first production release with the web app: $APP_STAGE"; fi
# shellcheck disable=SC2016  # the single quotes hold JavaScript, not shell
MIGRATED=$(node -e 'const r=require(process.argv[1]);console.log((r.migrations||[]).map(m=>`${m.worker} ${m.from??"(none)"}→${m.to}`).join(", "))' "$OUT/release.json")
# Forward-only for a schema, a format (contracts/COMPATIBILITY.md §6) or a rollback floor (D69 point 6): a class's storage may already
# be in a shape, or a format at a version, the previous release cannot read; release.mjs would
# refuse the rollback anyway.
# shellcheck disable=SC2016
FORWARD_ONLY=$(node -e 'const r=require(process.argv[1]);console.log((r.forwardOnlyBecause||[]).filter(f=>f.kind==="schema"||f.kind==="format"||f.kind==="floor").map(f=>f.kind==="schema"?`${f.component} readable from ${f.compat}`:f.kind==="floor"?`${f.worker} below the ${f.rule} floor before it`:`${f.format} written at ${f.writes}`).join(", "))' "$OUT/release.json")

# What serves if this release fails its smoke test: release.mjs said it before the upload, and says it here again.
# shellcheck disable=SC2016
BACK=$(node -e 'const r=require(process.argv[1]).rollback;console.log(r&&r.possible?`${r.to}${r.passed?` (it passed its smoke test at ${r.passed})`:""}`:"")' "$OUT/release.json")
# Whether that is what served when this deploy began (`serving`), or the last good release over something else (`last-good`).
BACK_FROM=$(node -e 'console.log(require(process.argv[1]).rollback?.from??"")' "$OUT/release.json")
# shellcheck disable=SC2016
NO_BACK=$(node -e 'const r=require(process.argv[1]).rollback;console.log(r&&!r.possible?r.why.join("; "):"")' "$OUT/release.json")

# How to put that back by hand, where nothing stands against it.
PUT_BACK=""
if [ -n "$BACK" ] && [ -z "$FORWARD_ONLY$MIGRATED" ]; then PUT_BACK=" To put release $BACK back: the workflow with rollback_to, or node deploy/release.mjs rollback ${STAGE_ARGS[*]-} --record deploy/generated/$TARGET/previous.json"; fi
# What a release that stays without having passed has ahead of it: the next deploy that fails goes back to the last good release.
# $1: what has to work before that is no danger. Nothing where no good release is on record.
LAST_GOOD=$(node -e 'const r=require(process.argv[1]).rollback;console.log(r&&r.possible&&r.recorded?r.to:"")' "$OUT/release.json")
BY_HAND="start the workflow by hand with no_automatic_rollback (from a shell: VIZ_NO_ROLLBACK=1)"
until_it_passes() {
  if [ -z "$LAST_GOOD" ] || [ -z "$PUT_BACK" ]; then return; fi
  echo " Until a deploy passes, the next one that fails, also one that a push to main starts, puts release $LAST_GOOD back. Merge nothing until $1, or $BY_HAND."
}

if [ $SMOKE -eq 0 ]; then note "smoke: skipped (--skip-smoke), so the next deploy does not go back to this release"; exit 0; fi
step "smoke test"
rc=0
node deploy/smoke.mjs ${STAGE_ARGS[@]+"${STAGE_ARGS[@]}"} --compare-before --expect-release "$VIZ_RELEASE_SHA" || rc=$?
SAYS=$(node -e 'try{console.log(require(process.argv[1]).says)}catch{}' "$OUT/smoke.json")
KEY_REFUSED=$(node -e 'try{console.log(require(process.argv[1]).keyRefused===true?1:0)}catch{console.log(0)}' "$OUT/smoke.json")
# A key that what served refused, and this release refuses too. Where what served had passed, the key is at fault. Where it had not,
# both may be the same broken release: recording it would take the place of the last one known to be good.
if [ $rc -eq 0 ] && [ "$KEY_REFUSED" = 1 ] && [ "$BACK_FROM" = last-good ]; then
  echo "::error::SMOKE_KEY was refused before this deploy and after it, and what served before it had not passed either: either the key is at fault, or both releases are." >&2
  note "smoke: NOT PASSED: SMOKE_KEY was refused before this deploy and after it, and what served before it had not passed either. Either the key is at fault, or both releases are. $SAYS"
  note "rollback: NOT attempted, since the key may be at fault. This release stays, and is not recorded as the last good one (deploy/RUNNING.md).$(until_it_passes "the key works")$PUT_BACK"
  exit 1
fi
if [ $rc -eq 0 ]; then
  # Which checks of the data it made, or that nobody made any (smoke.mjs `dataWords`).
  note "smoke: passed; $SAYS"
  if node deploy/release.mjs passed ${STAGE_ARGS[@]+"${STAGE_ARGS[@]}"}; then note "last good release: this one"
  else note "last good release: NOT RECORDED (see above for the command that records it); until then a deploy that fails may go back to an older one"; fi
  exit 0
fi
note "smoke: FAILED${SAYS:+; $SAYS}"
if [ -n "$FORWARD_ONLY" ] && [ -z "$MIGRATED" ]; then
  echo "::error::Smoke test failed after a FORWARD-ONLY release ($FORWARD_ONLY)." >&2
  echo "  Not rolling back: storage this release migrated, or a format version it wrote, cannot be read by the previous release (contracts/COMPATIBILITY.md §6)." >&2
  echo "  What to do: fix forward with a new commit (see deploy/README.md, 'When a deploy fails')." >&2
  note "rollback: NOT attempted (forward-only release: $FORWARD_ONLY)"
  exit 1
fi
if [ -n "$MIGRATED" ]; then
  echo "::error::Smoke test failed after a release that applied Durable Object migrations ($MIGRATED)." >&2
  echo "  Not rolling back: Cloudflare cannot roll back across a migration, and migrations are forward-only." >&2
  echo "  What to do: fix forward with a new commit (see deploy/README.md, 'When a deploy fails'). The release record is in the job artifacts." >&2
  note "rollback: NOT attempted (release applied migrations: $MIGRATED)"
  exit 1
fi
if [ -n "$NO_BACK" ]; then
  echo "::error::Smoke test failed, and there is no release to go back to: $NO_BACK." >&2
  echo "  What to do: fix forward with a new commit (see deploy/README.md, 'When a deploy fails')." >&2
  note "rollback: NOT attempted, there is no release to go back to ($NO_BACK)"
  exit 1
fi
# The checks of the data that failed, as the end of "until ...".
# shellcheck disable=SC2016
WORKS=$(node -e 'let f=[];try{f=(require(process.argv[1]).data?.checks??[]).filter(c=>c.ok===false).map(c=>c.name)}catch{}console.log(f.length?`${f.join(", ").replace(/, ([^,]+)$/," and $1")} work${f.length===1?"s":""}`:"what failed works")' "$OUT/smoke.json")
# What failed before the deploy failed under the release that served then. Of another one it says nothing: where a deploy that was
# stopped left its broken half, the last good release is the repair.
if [ $rc -eq 4 ] && [ "$BACK_FROM" = serving ]; then
  echo "::error::Smoke test failed, and only in checks that had failed before this deploy. This release stays." >&2
  note "rollback: NOT attempted: what failed had failed before this deploy, so release $BACK would not pass either. This release stays, and is not recorded as the last good one (deploy/RUNNING.md).$(until_it_passes "$WORKS")$PUT_BACK"
  exit 1
fi
if [ "${VIZ_NO_ROLLBACK:-0}" = 1 ]; then
  echo "::error::Smoke test failed. Not rolling back, as asked (VIZ_NO_ROLLBACK=1). This release stays." >&2
  note "rollback: NOT attempted, as asked (VIZ_NO_ROLLBACK=1). This release stays, and is not recorded as the last good one (deploy/RUNNING.md).$(until_it_passes "$WORKS")$PUT_BACK"
  exit 1
fi
step "automatic rollback to release $BACK"
if node deploy/release.mjs rollback ${STAGE_ARGS[@]+"${STAGE_ARGS[@]}"} --record "$OUT/previous.json" --reason "smoke test of $VIZ_RELEASE_SHA failed"; then
  note "rollback: put back release $BACK"
  # What the public address answers for after it: the restored gateway's release (after a rollback of some Workers only, not the record's).
  ANSWERS=$(node -e 'console.log(require(process.argv[1]).answers??"")' "$OUT/rollback.json")
  rc=0
  node deploy/smoke.mjs ${STAGE_ARGS[@]+"${STAGE_ARGS[@]}"} --compare-before --after-rollback || rc=$?
  if [ $rc -eq 0 ]; then note "after rollback: release ${ANSWERS:-put back} answers, and passed the checks above"
  elif [ $rc -eq 4 ]; then note "after rollback: release ${ANSWERS:-put back} answers, and fails only what had failed before this deploy (see above). So going back repaired nothing. If release $VIZ_RELEASE_SHA was the repair, $BY_HAND"
  else note "after rollback: release ${ANSWERS:-put back} is NOT healthy (see above)"; fi
else
  note "rollback: FAILED or refused (see above); release $VIZ_RELEASE_SHA still serves, or part of it"
fi
exit 1
