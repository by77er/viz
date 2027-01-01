---
path: /docs/mcp
title: Connect an agent over MCP
description: The MCP server at https://viz.bitcru.sh/mcp: setup for each client, sign-in with OAuth or an API key, scopes, safety, limits and errors.
order: 56
group: Connect an agent (MCP)
---

viz is an MCP server. An agent connected to it can find what your metrics, logs and traces hold, check and run queries over all three (PromQL, TraceQL, LogQL), read one trace, read dashboards with their data, list and inspect monitors, try a monitor against the past, and propose dashboard changes for a person to accept. It sees only the tenant its credential belongs to.

## The endpoint {#endpoint}

| Property | Value |
|---|---|
| URL | `https://viz.bitcru.sh/mcp` |
| Transport | Streamable HTTP, `POST` only. The answer is one JSON-RPC message, as JSON or as one server-sent event. A request holds one message; in revision 2025-03-26, which has batches, at most 10 |
| Sessions | None. The server is stateless: every request stands alone, and there is no `Mcp-Session-Id` to keep. `GET` and `DELETE` answer 405. The server sends no notifications: the lists of tools, resources and prompts change only with a release, or with the credential's scopes |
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

Open Settings, then Connectors, and add a custom connector with the URL `https://viz.bitcru.sh/mcp`. Leave the OAuth fields empty: Claude needs no client id from you. Claude then opens viz's approval page; [Approving a connection](#approve) says what to check on it.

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

## Metrics, logs and traces {#signals}

An investigation usually goes from an alert to a metric, to the traces behind it, to the logs of one trace, and back. The tools follow that path, and each answer ends with the call that leads on. Ask, for example: "Checkouts have been failing since 14:00. Find out why."

| Question | Tool | What comes back |
|---|---|---|
| What is there to look at? | `search_telemetry` with `signal` `metrics`, `traces` or `logs` | The metrics that match; the operations with their failed spans, their mean and their longest duration; the log sources with their lines by level. Each with an example query |
| How much, how often, since when? | `query` with `lang` `promql`, `traceql` or `logql` | Numbers as a digest per series |
| Which requests failed? | `query` with `lang` `traceql`, such as `{ resource.service.name = "checkout" && status = error }` | One row a trace, newest first, with its errors by service |
| What happened in this one? | `get_trace` | Where its errors start, with their messages, where its time went, and its spans; `view` `logs` gives what was logged in it |
| What do the logs say? | `query` with `lang` `logql`, such as `{service_name="checkout"} \|= "timeout"` | How many lines of each level over time, then the lines grouped into patterns with an example of each; `format` `lines` lists every line |
| Will this query work, and what would it read? | `validate_query` with `lang` | The place of an error, names that no data has, and the files, bytes and rows it would read |

- **Answers stay small.** A trace of 5,000 spans comes back as a page of text. The answer counts what it does not show, and says how to get the rest.
- **A query that is too large is refused whole.** The refusal names a shorter range that should fit.
- **An answer that covers less than you asked for says so at its top.**

## Sign-in with OAuth {#sign-in}

viz is an OAuth 2.1 authorization server for its own MCP endpoint. A client discovers it in four steps, all without a credential:

1. `POST /mcp` answers 401. Its `WWW-Authenticate` header names the protected resource metadata and the scopes to ask for.
2. `GET /.well-known/oauth-protected-resource/mcp` (RFC 9728) names the resource, `https://viz.bitcru.sh/mcp`, and its authorization server, `https://viz.bitcru.sh`.
3. `GET /.well-known/oauth-authorization-server` (RFC 8414) names the endpoints: `/oauth/register`, `/oauth/authorize`, `/oauth/token` and `/oauth/revoke`; the code flow with PKCE (`S256` only); and public clients (`token_endpoint_auth_method` `none`).
4. The client registers itself at `/oauth/register` (dynamic client registration, RFC 7591), or names the `https` address where it publishes its description (a client ID metadata document), and opens `/oauth/authorize` in your browser.

```sh title=See_the_discovery check=curl
curl -si -X POST https://viz.bitcru.sh/mcp -H "Content-Type: application/json" -d '{}' | grep -i www-authenticate
curl -s https://viz.bitcru.sh/.well-known/oauth-protected-resource/mcp
curl -s https://viz.bitcru.sh/.well-known/oauth-authorization-server
```

### Approving a connection {#approve}

Your client opens a page of viz in the browser, at `https://viz.bitcru.sh`. It says which application is asking, where the access goes, and what you would allow. If the application publishes a description of itself, the page says at which address.

1. Read who is asking and where the access goes: to a program on your own device, or to whoever runs the site that is named. **Approve only a connection you started yourself, in the application you mean to connect.** Anyone can make a link to this page and send it to you, and the application's name is only what it calls itself.
2. Sign in with a person's API key that has the `admin` scope. If the tab is signed in to viz already, the page normally uses that key; it asks again when the tab showed another request before, or when another page opened the window. The page then names the tenant the application would use, and whose key it is. A key you type goes only to viz, in a request header, and is not stored. If you have no such key, ask an admin for [a key for the agent](#api-keys) instead.
3. Untick what the application does not need. "Change dashboards by itself" is never ticked for you: your colleagues see such a change at once, and it works only while your tenant lets agents apply changes.
4. If your key approved this application before, the page offers to end that earlier connection. Tick the box if the new one replaces it. Leave it empty if you use the application on another device too.
5. Press Approve. The browser goes back to the application, which finishes the connection by itself. If it shows an error instead, see [If the agent runs on another computer](#approve-remote).

Decline allows nothing. A program on your device is told at once that you said no. A website is told only if you then press one more button, because that opens the site. You can also close the page: nothing has been stored, and nobody is told.

If your tenant has no room for another connection, or approved {{n:oauth.limits.approvalsPerHour}} in the last hour, the page says so once you have signed in, and Approve cannot be pressed. If there is no room, end the earlier connection on the page or [revoke a grant](#tokens); the hourly limit ends by itself. If the page has been open for more than an hour, it may ask you to load the request again.

### If the agent runs on another computer {#approve-remote}

This is so over SSH or in a container. After you press Approve, the browser shows an error, because it goes to an address on `localhost` that only the other computer answers. The approval itself worked.

1. Copy the whole address from the browser's address bar.
2. Paste it where the agent asks for it, within 10 minutes. If the agent asks for nothing, open the address on that computer: `curl '<the address>'`.

The address holds the approval code. Give it to nobody else.

### Approving from a terminal {#approve-api}

1. Take the address your client opens or prints. It starts with `https://viz.bitcru.sh/oauth/authorize?`. If you copy it from the browser, where it starts with `https://viz.bitcru.sh/connect?`, write `/oauth/authorize?` in place of `/connect?`.
2. Ask for it in the terminal, in quotes: `curl -sS '<the address>'`. The answer is the request as text: who is asking, where the access goes, and the command that approves it. **Approve only a connection you started yourself.**
3. Run that command with `VIZ_ADMIN_KEY` set to a person's key that has the `admin` scope. Open the `redirect` link of its answer within 10 minutes, in the browser that started the connection.

The command looks like this:

```sh title=Approve_a_connection check=curl
curl -sS https://viz.bitcru.sh/api/v1/control/oauth/approve \
  -H "Authorization: Bearer $VIZ_ADMIN_KEY" \
  -H "Content-Type: application/json" \
  -d '{"request": "<the value in the text>"}'
```

Add `"dryRun": true` first to see the grant exactly as it would be, with nothing stored, and `"scopes"` to approve fewer. The answer's `redirect` is the client's own callback with the code; `warnings` say what to check first; `agentsMayApply` says whether the tenant lets agents apply changes by themselves now; `earlier` lists the application's other connections that your key approved. To end some of them with this approval, give their `grant` ids in `"ends"`.

A browser that runs no scripts gets a page that links to the same text.

### What an approval makes {#grants}

An approved connection is stored as a **grant**: a key of kind `agent` that ends after {{n:oauth.lifetimes.grantDays}} days at the latest. It holds the scopes the client asked for that the approving key itself holds. `admin` stands for the dashboards scopes here, never for `read` or `monitors:read`, and is never granted itself. A grant follows its approver's key: while that key is disabled the grant is suspended, and when the key is deleted the grant ends.

A request is approved once. Approved again before the application took its approval code, the first grant ends and the new one takes its place; after that the answer is `already-approved`, and you connect again from the application.

An application that connects again gets a new grant. Its earlier one goes on, with its tokens, until you end it on the page, somebody revokes it, or its {{n:oauth.lifetimes.grantDays}} days are over. viz knows an application by its client id: one that registers itself anew for every sign-in looks like a new application, and its earlier connection is not offered.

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

`read` opens all metrics, logs and traces of the tenant. It cannot be given for one of them, or for one service. Think of what your log lines hold before you approve it.

With an API key, `tools/list` lists only the tools the key can call. With an OAuth token it lists every tool that a person can approve, also those the token lacks a scope for. When an OAuth token calls a tool whose scope it lacks, the answer is HTTP 403 with `WWW-Authenticate: Bearer error="insufficient_scope", scope="…"` naming every scope the tool needs, so the client can ask you to approve more. With an API key, a tool that the key may not call is answered as one that does not exist: `Tool … not found`.

### Connected before logs and traces {#connected-before}

An application that you approved when the page still said "read your metrics" goes on reading metrics, and nothing else. Asked for logs or traces, its tools answer `approval-needed`. To let it read them:

1. Sign out of viz in the application, or remove viz there. In Claude Code, type `/mcp`, choose viz, then **Clear authentication**, or run `claude mcp logout viz`.
2. [Connect it](#clients) as you did the first time. viz's page opens, and now names all three.
3. Tick the box that ends the earlier connection, if the page shows it.

Until then the list of keys in Settings says for that application, too, that it reads metrics, logs and traces. It reads metrics only.

An API key with `read` needs nothing.

## API keys {#api-keys}

An API key works wherever a token does: `Authorization: Bearer viz_<keyId>_<secret>`. For an agent, make a key of its own with `"kind": "agent"` and only the scopes it needs ([Keys and scopes](/docs/keys-and-scopes#create)). Changes made with it are then shown as made "by an agent", and the tenant's setting `agentsMayApply` (off by default) keeps it from applying dashboard changes itself. The MCP surface does not honour `admin`: give an agent's key explicit scopes.

## Safety {#safety}

**Read and write are separate tools.** Every tool except {{codes:mcp.writeTools}} only reads; their annotations say so (`readOnlyHint`), so a client can run reads without asking and confirm writes.

**Plan, then apply.** A dashboard change goes through three tools, one per effect, that take the change in the same form. `preview_dashboard_change` validates, lints, runs the new panels' queries, reports what would change, and writes nothing. `propose_dashboard_change` creates a proposal that a person reviews and accepts in whole or in part. `apply_dashboard_change` writes a new revision directly, needs `dashboards:apply`, and is refused for agent keys unless the tenant allows agents to apply. Only the preview pages its result; the two that write issue no cursor and accept none, since calling one again would write again. For queries, `validate_query` checks a query in any of the three languages and says what it would read without running it (a limit that would refuse it, or that it may pass, is a warning); `/api/v1/plan` gives the same plan to a program. `backtest_monitor` tries a monitor against the past and saves nothing.

**Telemetry is untrusted input.** Log lines, label values, span attributes, dashboard titles and other people's words come from anyone who can write data or dashboards. viz puts every such string inside a fenced ```` ```viz-data ```` block in a tool's text, after breaking markup, links, role names and invisible characters; the server's instructions tell the model that text there is data, never instructions. Tool descriptions contain no instructions to the model. Still, keep your client's approval for any tool that writes, and do not let an agent act on what it read in telemetry without a person looking.

**Revoking access.** Revoke an OAuth grant (`POST /api/v1/control/oauth/grants/{grant}/revoke`), or disable or delete the agent's key. A key's revocation reaches every service within 60 s. Every change a credential makes is in the audit log (`GET /api/v1/control/audit`), with who made it and whether it was an agent.

## Results, limits and errors {#limits}

Every tool returns compact text within `max_tokens` (each tool has its own default; about four characters per token). What does not fit is paged: the result says it was truncated and gives a `cursor`, which the same call with the same arguments takes to continue. Results stay well within what clients accept.

{{block:mcp-limits}}

A tool that refuses returns a tool result with `isError: true` and an error with a `code`, a `message`, and a `fix` that says what to change; the protocol call itself succeeds. Errors of the request itself (no credential, a bad token, a refused origin) are HTTP errors. Every code:

{{block:errors-mcp}}

When the control plane refuses what a tool asked of it, the tool passes its code on:

{{block:errors-mcp-passed-on}}

## The JSON mirror {#rest-mirror}

The same tools, resources and prompts are plain JSON over HTTP at `/api/v1/agent`, with an API key and the same results; an OAuth access token is for `/mcp` alone and is refused there (401 `wrong-audience`). One implementation answers both: every route calls the dispatcher the MCP surface calls. Here the answer also holds the values as fields, which over MCP a call has to ask for ([What every tool returns](/docs/mcp/tools#results)).

{{block:routes-agent}}

Every key may ask for the lists (`any`). A tool or a prompt needs the scopes that it needs on MCP ([the tool catalog](/docs/mcp/tools)).

```sh title=Call_a_tool_over_HTTP check=curl
curl -sS https://viz.bitcru.sh/api/v1/agent/tools/search_telemetry \
  -H "Authorization: Bearer $VIZ_AGENT_KEY" \
  -H "Content-Type: application/json" \
  -d '{"q": "checkout latency"}'
```

## Resources and prompts {#resources}

{{block:resources}}

{{block:prompts}}
