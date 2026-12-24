# What a scope includes, on the authorization page (24 December 2026)

The page that `GET /oauth/authorize` shows a person is `text/plain` (`control/src/oauth-http.ts`), so no token or component applies to it. It is judged by the rules for
plain-text pages in `design-system/project/README.md`, Words.

**The change.** A wider dashboards scope lets its holder do what the narrower ones allow (`OAUTH_SCOPE_INCLUDES`, `contracts/oauth.ts`). The page says so now, on a line of its own under the scope's description.

**Images** in `compare/`, left the page as #38 leaves it, right this change; both themes, 1500 px (scale 1) and 400 px (scale 2):

| Scenario | The application asks for |
|---|---|
| `suggest` | `read`, `dashboards:read`, `dashboards:write`, `monitors:read` |
| `change` | `read`, `dashboards:apply`, `monitors:read` |

The texts come from the Worker itself: a scratch test, not committed, called `authorize` of `control/test/oauth.ts` on both sources and printed the page, with the handle replaced by `<handle>` (`text/`). Then
`node design-system/tools/shots.mjs scenario design-system/reviews/consent-includes/scenarios/<side>-<scenario>.json <dir>` and `… compare <before> <after> <out>`.

**Measured** at 400 px with a coarse pointer, both themes: sideways overflow 0 px, smallest text 13 px, no controls on the page.

## Review

By the lead, who did not write the change but had read its source; not by a second expert. Verdict: **approve**, after one finding was repaired.

- **INC-1, minor (Words, plain-text pages), repaired.** The first version put the inclusion behind the description, in brackets: a line of 144 characters for `dashboards:apply`, where a line may run
  to about 125. It has a line of its own now, aligned under the description; the longest line of both pages is 120.
- At 400 px the new line breaks after "includes" and goes on at the left edge, as every line of this page does there. That is the browser's wrapping of plain text and is not new. The page that replaces this one will not have it.
- The words are the scopes' names, which stand in the same list or in the application's own documentation. What each allows is said beside it when it is asked for by name.
