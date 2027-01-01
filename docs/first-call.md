With MCP, connect to `https://viz.bitcru.sh/mcp`. Its tools query metrics (PromQL), traces (TraceQL) and logs (LogQL), read one trace, read dashboards and monitors, and propose changes to dashboards. A client that can sign in needs no key: it asks a person, who approves it. [Setup for each client](/docs/mcp.md).

Without MCP you need a key: one long word that begins with `viz_`. Whoever has a key with the scope `admin` can [make you one](/docs/keys-and-scopes.md); `read` is enough to ask about metrics, logs and traces. Send it as `Authorization: Bearer <key>`. A key belongs to one tenant, so no request names a tenant.

The tools of the MCP server are also plain HTTP. This one finds what viz has on a subject, and its answer names the next call:

```sh title=Find_what_viz_has_on_a_subject check=curl
curl -sS https://viz.bitcru.sh/api/v1/agent/tools/search_telemetry \
  -H "Authorization: Bearer $VIZ_KEY" \
  -H "Content-Type: application/json" \
  -d '{"q": "checkout latency"}'
```

`GET https://viz.bitcru.sh/api/v1/agent` lists the tools that your key may call. [What each one takes](/docs/mcp/tools.md).

A client for Prometheus, Loki or Tempo works with the address `https://viz.bitcru.sh` and the key: PromQL at `/api/v1/query` and `/api/v1/query_range`, LogQL at `/loki/api/v1/query_range`, TraceQL at `/api/search`, one trace at `/api/traces/{id}`. [Query](/docs/query.md).

To send data, the key needs `write`: Prometheus Remote Write at `/api/v1/write`, OTLP/HTTP at `/v1/metrics`, `/v1/traces` and `/v1/logs`, Loki push at `/loki/api/v1/push`. [Send data](/docs/ingest.md).
