# S24: the approval page for MCP clients (D107), locally and on a stage (2026-12-24)

**For a reviewer, what is where:**

| Looking for | Where |
|---|---|
| The decision, its alternatives and **the threat model** | `design/DECISIONS.md`, D107 |
| The contract between the page and control | `contracts/oauth.ts` (`OAUTH_APPROVAL_PATH` and below, `OAuthApproveAnswer`) |
| The page | `app/src/connect/`: `ConnectPage.tsx` (what is shown), `model.ts` (the rules: which press counts, which address may be opened), `api.ts` (every request it makes) |
| The door and the facts | `control/src/oauth-http.ts` (`authorizeForm`, `door`, `checkRequest`); one approval per request, and an application's earlier connections, in `control/src/ops-oauth.ts` (`approve`) |
| Its headers | `app/serve.json` (`keepsOpener`), `deploy/gateway/src/index.ts` (`appDocument`) |
| **The presence table**, the reading order, every state in images, before and after | `design-system/reviews/mcp-approval-page/README.md` |
| Tests, and the mutants of each property with the test that caught each | `app/README.md`, "The approval page"; `control/README.md`, "Verification"; `deploy/README.md` |

**To try it here** (needs `npm ci` in `app/`, `control/`, `mcp/`, `query/`, `design-system/`; nothing reaches Cloudflare):

```sh
cd app && npm run build
node real/connect/stack.mjs          # the real gateway, control plane and MCP server on http://127.0.0.1:8861; Ctrl-C stops it
curl -s -X POST http://127.0.0.1:8861/__local/provision     # a tenant and keys to paste, by what each may do
claude mcp add --transport http viz-local http://127.0.0.1:8861/mcp      # or any MCP client; then connect from it
```

`node e2e/connect-flow.cjs` does the same by itself with the official SDK client and a browser, and `node e2e/connect.cjs` draws
every state of the page with answers of control's shape.

## The stage: why, plan, names and worst-case cost (written 2026-12-24, before anything was deployed)

**Why.** The local suites run the gateway, control and mcp in a local `workerd`, with the web beyond viz a fake. What they cannot show:
that Cloudflare serves the page control writes at `/oauth/authorize` with its policy unchanged, and `/connect` without the opener
policy; that the app's build, made in an export of the sources, holds what it now imports from `contracts/`; that a real
client's published description shows up on the page; and how long a person waits over a real network.

**What.** `deploy/deploy.sh --stage consent`, from this branch, at the commit that adds this section.
- Both WASM engines are taken prebuilt (`VIZ_WASM_PREBUILT=1`): the files of the checkout of `main` at `c98a86f`, whose `engine/`
  is the same tree (`7cc1dee`). `node_modules` are used as installed here from the lockfiles (`VIZ_SKIP_NPM_CI=1`, a stage only).
- `VIZ_STAGE_EXPIRES_AT=2026-12-24T12:00:00Z`; the Durable Object migrations of a new stage acknowledged (`VIZ_ACK_MIGRATIONS`).
- **Names:** seven Workers `viz-consent-{publisher,ingest,control,query,ruler,mcp,gateway}`, the R2 bucket `viz-consent-lake`, the KV
  namespace `viz-consent-config`, the queues `viz-consent-{flush,flush-dlq,maint,maint-dlq}`, and six rate-limit namespace ids.
- **Not created:** no custom domain, no route, no DNS. **Not touched:** anything else in the account.
- One tenant, made with `deploy/bootstrap.mjs`; its owner key is written to a file readable by its owner only, outside the repository, and
  deleted with the stage.

**What is checked.**
1. `deploy.sh`'s smoke test, which now also asks whether a browser would get from `/oauth/authorize` to `/connect`.
2. `stage.cjs` in this folder: the official SDK client connects through the page in a browser, on a desktop and by touch at 400 px: an
   application that registers itself, one that publishes a description (Claude Code's own, at `claude.ai`), and one that is a web page and waits for the
   window it opened; approving less than is asked, declining, connecting again and ending the earlier connection, a request approved twice, two requests that are refused; and the times
   from a press to what it brings.

**Worst-case cost** (modelled, Workers Paid list rates): one release and at most one rollback; the smoke test's 40 requests; a few
hundred requests of `stage.cjs` and as many Durable Object requests; under 200 KV writes, 100 R2 operations and 100 queue messages; the
ruler's alarms stop at the expiry. Under US$0.01 modelled, **stated as under US$1 worst case**.

**Expiry and deletion.** 2026-12-24T12:00:00Z at the latest. Deleted with `node deploy/resources.mjs destroy --stage consent` as soon as the
checks are done; then the account is listed for anything named `viz-consent-`, which must be nothing. The account's
workers.dev subdomain is written nowhere here; the scripts print `<stage>` for it.

**What happened** (2026-12-24, UTC). Deployed 03:25:54 to 03:27:37 from commit `f3ca54e9`; the smoke test of `deploy.sh` passed. `stage.cjs` was run once, at 03:47, and
**did not finish: this is not a pass.** Its first 16 checks passed: the three forms of the address, the whole way at 1440 px (one press, code, state and issuer, the client connected with 16 tools, what was
not ticked refused by the MCP Worker, the same request not approved twice), and at 400 px with touch the published description of Claude Code read at `claude.ai`, no serious axe violation, no
sideways scroll, and Decline told to the application. The next page load, the same request of Claude Code opened a second time (`stage.cjs`, line 114), did not end within
30 s. Why was not looked into; nobody knows yet whether it was viz, the site the description is read from or this machine's proxy. Not reached: approving it, the web page with its window, the earlier
connection, the refused requests, the times.

Destroyed at 04:50:48 to 04:50:58: `destroy` returned 0, and `node deploy/resources.mjs leftovers --stage consent` listed nothing at 04:51. The cost was not read from the analytics. The page has changed
since that commit, so a new stage is needed before it is released.

## The second stage: plan and worst-case cost (written 2027-01-01, before anything was deployed)

**Why.** The first stage did not finish, and the page, the text and control's answers have changed since (two design reviews, a second security look).

**What.** `deploy/e2e.sh up --stage consent`, with the app, from the commit that adds this section: the same names as above and, for the end-to-end suites, a
second tenant and the webhook receiver `viz-consent-sink`. Expiry: six hours after the deploy. Then
1. `stage.cjs`, whole, with 10 timed runs;
2. the end-to-end suites `mcp`, `security`, `control`, `docs`, `health` and `app` of `e2e/`, which read `/oauth/authorize` and the pages;
3. by hand, what the first stage stopped at: the same request of Claude Code opened a second time, and why it can take long.

**Worst-case cost** (modelled, Workers Paid list rates): under US$0.10; **stated as under US$1**. Deleted with `deploy/e2e.sh down --stage consent` the same day, and the account listed afterwards.
