#!/usr/bin/env bash
# start.sh <grafana directory> <work directory> <port> <name>=<url>[,<key file>] …
# Grafana with one Prometheus data source per argument and dashboard.json, on 127.0.0.1, readable without
# a login. A key file holds the key alone (mode 0600); Grafana reads it itself, so no key is in a
# configuration file or on a command line. Prints the process id; stop it with kill.
set -euo pipefail
home=$1 work=$2 port=$3; shift 3
here=$(cd "$(dirname "$0")" && pwd)
mkdir -p "$work"/{provisioning/datasources,provisioning/dashboards,dashboards,data}
cp "$here/dashboard.json" "$work/dashboards/"
{
  echo 'apiVersion: 1'
  echo 'datasources:'
  for source in "$@"; do
    name=${source%%=*} rest=${source#*=}
    url=${rest%%,*} key=
    [ "$url" = "$rest" ] || key=${rest#*,}
    echo "  - { name: $name, uid: $name, type: prometheus, access: proxy, url: '$url'"
    echo "    , jsonData: { timeInterval: 5s, httpMethod: POST${key:+, httpHeaderName1: Authorization} }"
    [ -z "$key" ] || echo "    , secureJsonData: { httpHeaderValue1: 'Bearer \$__file{$key}' }"
    echo '    }'
  done
} > "$work/provisioning/datasources/viz.yaml"
printf 'apiVersion: 1\nproviders:\n  - { name: viz, type: file, options: { path: "%s" } }\n' "$work/dashboards" > "$work/provisioning/dashboards/viz.yaml"
cd "$home"
env GF_PATHS_DATA="$work/data" GF_PATHS_LOGS="$work/data/log" GF_PATHS_PLUGINS="$work/data/plugins" GF_PATHS_PROVISIONING="$work/provisioning" \
  GF_SERVER_HTTP_ADDR=127.0.0.1 GF_SERVER_HTTP_PORT="$port" GF_AUTH_ANONYMOUS_ENABLED=true GF_AUTH_ANONYMOUS_ORG_ROLE=Viewer \
  GF_ANALYTICS_REPORTING_ENABLED=false GF_ANALYTICS_CHECK_FOR_UPDATES=false GF_ANALYTICS_CHECK_FOR_PLUGIN_UPDATES=false \
  GF_PLUGINS_PREINSTALL_DISABLED=true GF_NEWS_NEWS_FEED_ENABLED=false GF_SECURITY_DISABLE_INITIAL_ADMIN_CREATION=true \
  nohup ./bin/grafana server > "$work/grafana.log" 2>&1 3>&- &
echo $!
