## For a program

- The MCP server speaks Streamable HTTP without sessions, in the protocol revisions {{v:live.versions}}. Sign-in is OAuth 2.1 with PKCE and dynamic client registration, found from the 401 on `/mcp` (`/.well-known/oauth-protected-resource/mcp`).
- The tools, with their schemas: [/docs/mcp/tools.json](/docs/mcp/tools.json).
- Every HTTP API, as OpenAPI 3.1: [/openapi.json](/openapi.json). Keys, dashboards, proposals, settings and the audit log are under `/api/v1/control/`, monitors and alerts under `/api/v1/monitors`.
- API catalog (RFC 9727): [/.well-known/api-catalog](/.well-known/api-catalog).

## To read

- [The documentation](/docs). Every page is also Markdown, at its address plus `.md`.
- [What each page is about](/llms.txt), in one line a page.
