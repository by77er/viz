# Public demo (D93): review material

The change: a tab without a key, on a deployment in public read mode, opens on the tenant's data
instead of the sign-in form, with a quiet note ("Public demo · read only · data is synthetic",
`vz-banner` with an info `vz-mark`), "Sign in with a key" in the command menu and in Settings
instead of "Sign out", and Settings saying there is no key, the scopes and until when (no Keys
section). Commits `187ed3b` and `d9a0895` (app/src/shell, app/src/api/public.ts).

`compare/`: before (left: the same stage without the mode, signed in with the read-only key where
a page needs one; the landing is the sign-in form) and after (right: the stage in the mode, no key),
both themes, 1440 and 400 px, taken with `tools/shots.mjs` on 2026-12-09 against the `demo` stage,
same data within minutes (the after dashboard is during the 19:20 payments incident, so its
values differ). Views: landing (`/`), a dashboard (`/dashboards?id=shop_overview`), Settings.

Checks: `node design-system/tools/check.mjs` on the changed files: 759/759, 0 literal values.

**Expert review: not done yet.** Needed before this reaches `main` (AGENTS.md "Design changes",
step 5). Not measured: input response, view change and first result paint before and after (the
change adds one request, `GET /api/v1/public`, in parallel with `whoami` at start, for a tab without
a key only). Seen and not part of this change: at 400 px the top bar's "Settings" is cut at the
right edge, before and after.
