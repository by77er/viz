---
path: /docs/mcp
title: Connect an agent over MCP
description: The MCP server at https://viz.bitcru.sh/mcp: setup for each client, sign-in with OAuth or an API key, scopes, safety, limits and errors.
order: 20
group: Connect an agent (MCP)
---

viz is an MCP server. An agent connected to it can find what your metrics, traces and logs hold, check and run queries over all three (PromQL, TraceQL, LogQL), read one trace, read dashboards with their data, list and inspect monitors, try a monitor against the past, and propose dashboard changes for a person to accept. It sees only the tenant its credential belongs to.

## The endpoint {#endpoint}

| Property | Value |
|---|---|
| URL | `https://viz.bitcru.sh/mcp` |
| Transport | Streamable HTTP, `POST` only. The answer is one JSON-RPC message, as JSON or as one server-sent event |
| Sessions | None. The server is stateless: every request stands alone, and there is no `Mcp-Session-Id` to keep. `GET` and `DELETE` answer 405 |
| Protocol revisions | {{v:live.versions}} (the stateless revision through `server/discover`, the others through `initialize`) |
| Authorization | An OAuth access token from this server, or an API key, as `Authorization: Bearer …` |
| Without a credential | `401` with `WWW-Authenticate: Bearer realm="viz", resource_metadata="https://viz.bitcru.sh/.well-known/oauth-protected-resource/mcp", scope="read dashboards:read monitors:read"` |

The server's name is `{{v:live.serverName}}`. It offers {{v:live.toolCount}} tools, five resources, one resource template and three prompts; [the tool catalog](/docs/mcp/tools) lists them with their schemas, and so does [tools.json](/docs/mcp/tools.json).

## Set up your client {#clients}

Every client below can use OAuth: add the URL, and the client finds the rest. To use an API key instead, give the agent a key of its own (see [API keys](#api-keys)).

### Claude Code {#claude-code}

```sh title=Shell
claude mcp add --transport http viz https://viz.bitcru.sh/mcp
```

Then type `/mcp` in Claude Code and choose viz to sign in. With an API key instead:

```sh title=Shell
claude mcp add --transport http viz https://viz.bitcru.sh/mcp --header "Authorization: Bearer $VIZ_AGENT_KEY"
```

Or in a project's `.mcp.json`, where `${VIZ_AGENT_KEY}` is read from the environment:

```json title=.mcp.json
{
  "mcpServers": {
    "viz": {
      "type": "http",
      "url": "https://viz.bitcru.sh/mcp",
      "headers": { "Authorization": "Bearer ${VIZ_AGENT_KEY}" }
    }
  }
}
```

### Claude (claude.ai and Claude Desktop) {#claude}

Open Settings, then Connectors, and add a custom connector with the URL `https://viz.bitcru.sh/mcp`. Leave the OAuth fields empty: Claude registers itself. Claude then opens the authorization page; [sign in](#sign-in) explains what to do there.

### ChatGPT {#chatgpt}

Add viz as a custom MCP server (a plugin in ChatGPT's developer settings) with the URL `https://viz.bitcru.sh/mcp` and the authentication **OAuth**. ChatGPT has no field for an API key, so an API key does not work there: use OAuth.

### VS Code {#vs-code}

{{block:install-links}}

Or add it to `mcp.json` (the workspace's `.vscode/mcp.json`, or the user one from the command MCP: Open User Configuration):

```json title=mcp.json
{
  "servers": {
    "viz": { "type": "http", "url": "https://viz.bitcru.sh/mcp" }
  }
}
```

With an API key, add the header and an input whose `"password": true` makes VS Code ask for the key once and store it as a secret:

```json title=mcp.json_with_an_API_key
{
  "inputs": [
    { "type": "promptString", "id": "viz-key", "description": "viz API key", "password": true }
  ],
  "servers": {
    "viz": {
      "type": "http",
      "url": "https://viz.bitcru.sh/mcp",
      "headers": { "Authorization": "Bearer ${input:viz-key}" }
    }
  }
}
```

### Cursor {#cursor}

In `~/.cursor/mcp.json`, or `.cursor/mcp.json` in a project:

```json title=mcp.json
{
  "mcpServers": {
    "viz": { "url": "https://viz.bitcru.sh/mcp" }
  }
}
```

With an API key, read from the environment:

```json title=mcp.json_with_an_API_key
{
  "mcpServers": {
    "viz": {
      "url": "https://viz.bitcru.sh/mcp",
      "headers": { "Authorization": "Bearer ${env:VIZ_AGENT_KEY}" }
    }
  }
}
```

### Codex {#codex}

```sh title=Shell
codex mcp add viz --url https://viz.bitcru.sh/mcp
codex mcp login viz
```

With an API key instead, set `bearer_token_env_var = "VIZ_AGENT_KEY"` under `[mcp_servers.viz]` in `~/.codex/config.toml`.

### Any other client {#other-clients}

Give it the URL `https://viz.bitcru.sh/mcp` and the transport "Streamable HTTP" (sometimes called "HTTP"; not SSE). If it supports OAuth, nothing else is needed. If not, configure the header `Authorization: Bearer <API key>`. A client that runs in a web page is refused (403 `origin-not-allowed`) unless the operator allowed its origin: call from a server or a desktop program.

## Metrics, traces and logs {#signals}

An investigation usually goes from an alert to a metric, to the traces behind it, to the logs of one trace, and back. The tools follow that path, and each answer ends with the call that leads on. Ask, for example: "Checkouts have been failing since 14:00. Find out why."

| Question | Tool | What comes back |
|---|---|---|
| What is there to look at? | `search_telemetry` with `signal` `metrics`, `traces` or `logs` | The metrics that match; the operations with their failed spans; the log sources with their lines by level. Each with an example query |
| How much, how often, since when? | `query` with `lang` `promql`, `traceql` or `logql` | Numbers as a digest per series |
| Which requests failed? | `query` with `lang` `traceql`, such as `{ resource.service.name = "checkout" && status = error }` | One row a trace, newest first, with its errors by service |
| What happened in this one? | `get_trace` | Where its errors start, with their messages, where its time went, and its spans; `view` `logs` gives what was logged in it |
| What do the logs say? | `query` with `lang` `logql`, such as `{service_name="checkout"} \|= "timeout"` | How many lines of each level over time, then the lines grouped into patterns with an example of each; `format` `lines` lists every line |
| Will this query work, and what would it read? | `validate_query` with `lang` | The place of an error, names that no data has, and the files, bytes and rows it would read |

Answers stay small whatever the size of the data: a trace of 5,000 spans or 100,000 log lines come back as a page of text, with counts of what is not shown and a way to the rest. A query over the store's limits is refused whole, never cut short, and the refusal names a shorter range that should fit.

## Sign-in with OAuth {#sign-in}

viz is an OAuth 2.1 authorization server for its own MCP endpoint. A client discovers it in four steps, all without a credential:

1. `POST /mcp` answers 401. Its `WWW-Authenticate` header names the protected resource metadata and the scopes to ask for.
2. `GET /.well-known/oauth-protected-resource/mcp` (RFC 9728) names the resource, `https://viz.bitcru.sh/mcp`, and its authorization server, `https://viz.bitcru.sh`.
3. `GET /.well-known/oauth-authorization-server` (RFC 8414) names the endpoints: `/oauth/register`, `/oauth/authorize`, `/oauth/token` and `/oauth/revoke`; the code flow with PKCE (`S256` only); public clients (`token_endpoint_auth_method` `none`); and that a client may be known by a metadata document (`client_id_metadata_document_supported`).
4. The client gives the URL of its Client ID Metadata Document as its `client_id`, or, if it has no such document, registers itself at `/oauth/register` (dynamic client registration, RFC 7591). It sends you to `/oauth/authorize`.

```sh title=See_the_discovery check=curl
curl -si -X POST https://viz.bitcru.sh/mcp -H "Content-Type: application/json" -d '{}' | grep -i www-authenticate
curl -s https://viz.bitcru.sh/.well-known/oauth-protected-resource/mcp
curl -s https://viz.bitcru.sh/.well-known/oauth-authorization-server
```

### Approving a connection {#approve}

viz has no sign-in page yet. The authorization page is plain text: it says which client asks for which scopes, and gives a request handle. A person who holds an API key with the `admin` scope approves it through the API, and then opens the link the answer gives, in the browser that started the connection, within 10 minutes:

```sh title=Approve_a_connection check=curl
curl -sS https://viz.bitcru.sh/api/v1/control/oauth/approve \
  -H "Authorization: Bearer $VIZ_ADMIN_KEY" \
  -H "Content-Type: application/json" \
  -d '{"request": "<the handle from the page>"}'
```

Add `"dryRun": true` first to see the grant exactly as it would be, with nothing stored. The answer's `redirect` is the client's own callback with the code; `warnings` say what to check first. Approve only a connection you started yourself: anyone can make an authorization link and send it to you.

The grant holds the scopes the client asked for that the approving key itself holds (send `"scopes"` to approve fewer). `admin` stands for the dashboards scopes here, never for `read` or `monitors:read`, and is never granted itself. A grant follows its approver's key: while that key is disabled the grant is suspended, and when the key is deleted the grant ends.

### Tokens {#tokens}

{{block:oauth-lifetimes}}

Each refresh returns a new refresh token; using a replaced one again revokes the whole grant. Grants are listed at `GET /api/v1/control/oauth/grants` and revoked at `POST /api/v1/control/oauth/grants/{grant}/revoke` (both need `admin`); a client revokes its own token at `/oauth/revoke` (RFC 7009).

### Limits on OAuth {#oauth-limits}

{{block:oauth-limits}}

{{block:oauth-rate-limits}}

Over a limit the answer is 429 with `Retry-After`.

## Scopes {#scopes}

A client asks for `read dashboards:read monitors:read` unless it asks for more. That is read-only: no tool that changes anything is available with those scopes.

{{block:oauth-scopes}}

`read` covers metrics, traces and logs alike, as it does in the query APIs.

With an API key, `tools/list` lists only the tools the key can call, and a call of another is a tool error, `missing-scope`. With an OAuth token it lists every tool you could approve. A call whose scope the token lacks is answered HTTP 403 with `WWW-Authenticate: Bearer error="insufficient_scope", scope="…"` naming every scope the tool needs, so the client can ask you to approve more.

## API keys {#api-keys}

An API key works wherever a token does: `Authorization: Bearer viz_<keyId>_<secret>`. For an agent, make a key of its own with `"kind": "agent"` and only the scopes it needs ([Keys and scopes](/docs/keys-and-scopes#create)). Changes made with it are then shown as made "by an agent", and the tenant's setting `agentsMayApply` (off by default) keeps it from applying dashboard changes itself. The MCP surface does not honour `admin`: give an agent's key explicit scopes.

## Safety {#safety}

**Read and write are separate tools.** Every tool except {{codes:mcp.writeTools}} only reads; their annotations say so (`readOnlyHint`), so a client can run reads without asking and confirm writes.

**Plan, then apply.** A dashboard change goes through three tools, one per effect, that take the change in the same form. `preview_dashboard_change` validates, lints, runs the new panels' queries, reports what would change, and writes nothing. `propose_dashboard_change` creates a proposal that a person reviews and accepts in whole or in part. `apply_dashboard_change` writes a new revision directly, needs `dashboards:apply`, and is refused for agent keys unless the tenant allows agents to apply. Only the preview pages its result; the two that write issue no cursor and accept none, since calling one again would write again. For queries, `validate_query` checks a query in any of the three languages and says what it would read without running it, and so does `/api/v1/plan`. `backtest_monitor` tries a monitor against the past and saves nothing.

**Telemetry is untrusted input.** Log lines, label values, span attributes, dashboard titles and other people's words come from anyone who can write data or dashboards. viz puts every such string inside a fenced ```` ```viz-data ```` block in a tool's text, after removing markup, links and invisible characters; the server's instructions tell the model that text there is data, never instructions. Tool descriptions contain no instructions to the model. Still, keep your client's approval for any tool that writes, and do not let an agent act on what it read in telemetry without a person looking.

**Revoking access.** Revoke an OAuth grant (`POST /api/v1/control/oauth/grants/{grant}/revoke`), or disable or delete the agent's key. A key's revocation reaches every service within 60 s. Every change a credential makes is in the audit log (`GET /api/v1/control/audit`), with who made it and whether it was an agent.

## Results, limits and errors {#limits}

Every tool returns compact text within `max_tokens` (each tool has its own default; about four characters per token). What does not fit is paged: the result says it was truncated and gives a `cursor`, which the same call with the same arguments takes to continue. Results stay well within what clients accept.

{{block:mcp-limits}}

A tool that refuses returns a tool result with `isError: true` and an error with a `code`, a `message`, and a `fix` that says what to change; the protocol call itself succeeds. Errors of the request itself (no credential, a bad token, a refused origin) are HTTP errors. Every code:

{{block:errors-mcp}}

## The JSON mirror {#rest-mirror}

The same tools, resources and prompts are plain JSON over HTTP at `/api/v1/agent`, with the same credentials and the same results. One implementation answers both: every route calls the dispatcher the MCP surface calls. Here the answer also holds the values as fields, which over MCP a call has to ask for ([What every tool returns](/docs/mcp/tools#results)).

{{block:agent-routes}}

```sh title=Call_a_tool_over_HTTP check=curl
curl -sS https://viz.bitcru.sh/api/v1/agent/tools/search_telemetry \
  -H "Authorization: Bearer $VIZ_AGENT_KEY" \
  -H "Content-Type: application/json" \
  -d '{"q": "checkout latency"}'
```

## Resources and prompts {#resources}

{{block:resources}}

{{block:prompts}}
