# The OAuth consent page's wording (security review A7)

The authorization page that `GET /oauth/authorize` shows a person (`control/src/oauth-http.ts`) is
`text/plain`: no markup, no styles, and no design-system tokens. It is shown here because its words
changed (`design/REVIEW.md`, "Security review of MCP clients added by URL", A7):

- "Published at" no longer says the document's address "is verified". It says what reading the
  document there shows: only who published it, and that anyone who can publish files at that host
  could have written it.
- When the redirect URI's host differs from the host that published the document, a `NOTE:` line
  says where the code goes. A loopback redirect always differs, so Claude Code's page has the line
  and ChatGPT's (same host) does not.

## Images

`compare/`: before (`091c543`) and after, side by side, both themes, 1500 and 400 px wide, for two
requests with the same data: Claude Code's published document with a loopback redirect on port
53123, and ChatGPT's with its own https redirect. The base64 request handle is replaced by
`<handle>` in both.

How they were made:

1. The page text was printed by a scratch test (not committed) that calls `authorize` from
   `control/test/oauth.ts` with a stubbed `fetch`. It ran on a `git archive` of `091c543` for
   "before" and on the revision for "after". The outputs are `text/before/` and `text/after/`.
2. `node design-system/tools/shots.mjs scenario scenarios/<file>.json <dir>`, run from the
   repository root, once per scenario. Chromium renders a `.txt` file as plain text, as it renders
   the page.
3. `node design-system/tools/shots.mjs compare <before> <after> compare "Before (091c543)" "After (review A7)"`.

## Checks

`node design-system/tools/check.mjs control/src/oauth-http.ts`: contrast and structure 773 of 773,
literal values 0. The page has no CSS, so there is nothing else to check.

## Not done

- No expert design review yet. AGENTS.md "Design changes" step 5 asks for one before merging.
- At 400 px the browser wraps long plain-text lines to the left margin, so the label column is
  lost on a phone. That was already so before this change (see the "before" images). The new
  two-line "Published at" note adds a few lines. A narrow layout would need an HTML page, which is
  not in this change.
