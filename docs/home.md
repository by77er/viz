## Connect an agent

- MCP server: `https://viz.bitcru.sh/mcp`. Streamable HTTP, stateless (no sessions), protocol revisions {{v:live.versions}}.
- What an agent can do there: query metrics (PromQL), traces (TraceQL) and logs (LogQL), read one trace, read dashboards and monitors, and propose dashboard changes.
- Sign-in: OAuth 2.1 with PKCE, with a Client ID Metadata Document or dynamic client registration, discovered from the 401 on `/mcp` (`/.well-known/oauth-protected-resource/mcp`). Or `Authorization: Bearer <API key>`.
- Setup for Claude Code, Claude, ChatGPT (OAuth only), VS Code, Cursor and Codex: [/docs/mcp.md](/docs/mcp.md). Tools with schemas: [/docs/mcp/tools.md](/docs/mcp/tools.md), and as JSON at [/docs/mcp/tools.json](/docs/mcp/tools.json).
- The same tools as plain JSON over HTTP: `/api/v1/agent`.

## HTTP APIs

- Ingest: Prometheus Remote Write 1.0 at `/api/v1/write` or `/api/v1/push`; OTLP/HTTP at `/v1/metrics`, `/v1/traces`, `/v1/logs`; Loki push at `/loki/api/v1/push`. [/docs/ingest.md](/docs/ingest.md)
- Query: the Prometheus HTTP API at `/api/v1/…`, Tempo's at `/api/traces/…` and `/api/search`, Loki's at `/loki/api/v1/…`. [/docs/query.md](/docs/query.md)
- Control plane (keys, dashboards, proposals, settings, audit) at `/api/v1/control/…`; monitors and alerts at `/api/v1/monitors/…`. OpenAPI 3.1: [/openapi.json](/openapi.json).
- Every credential is one tenant's: no request names a tenant.

## More

- Documentation: [/docs](/docs) (every page also at its address plus `.md`). Index for agents: [/llms.txt](/llms.txt).
- API catalog (RFC 9727): [/.well-known/api-catalog](/.well-known/api-catalog).
