# Review, round 2: D83 and D84 after `reviews/d83-keys.md`

Reviewer: the author of the first review. I did not build D83, D84 or their fixes, and was not given the
builder's reasoning beyond the repository. This is a narrow re-check of the fixes for the first review's
findings, plus an adversarial look at what the fixes add. It is not a fresh review of the whole change.

**What I read.** Branch `claude/cloudflare-observability-platform-ibaqya-keys` at **`bc90905`**, the commits
after `8ff4dfc`. In detail:
- control: `97e0f87`, D84;
- bootstrap: `2a6ae7f`;
- the app: `a4aecce`, `48d974b`, `cf64913`;
- the design text: `038d983`;
- the author's dispositions at the end of `d83-keys.md`.

**Rules kept.**
- Read-only on the shared tree, except for this file. Nothing else was edited, committed, pushed or
  deployed.
- Every run was in a scratch copy, `rv-d83/tree2` (`git archive bc90905`), with `node_modules` linked from
  the main checkout. The app's, design system's and deploy's lockfiles are identical to the ones there.
  The design system was built with `tools/build.mjs` and the app with `vite build`.
- Every vitest run had a fresh module cache (`--fsModuleCachePath rv-d83/vcache-r2*`).
- Every command had the Cloudflare credentials removed. There was no Cloudflare call.
- At most 2 workers. Each heavy run took the machine lock.
- Every server I started was stopped.

Date: 2026-12-05.

## What was run (measured here, local workerd and Chromium 157.0.8103.78 headless)

| Run | Result |
|---|---|
| `node --test test/owner.test.mjs test/bootstrap.test.mjs` (deploy) | **21 of 21** |
| control `test/keys.test.ts`, `test/openapi.test.ts` | **15 of 15**; `openapi.json` is what `openapi.ts` generates |
| deploy `gateway/test/owner.test.ts` plus the reviewer's `gateway/test/rv-r2.test.ts` (8 cases against control's real Tenant and routes) | **11 of 11**; each case asserts the outcome given below |
| round 1's `rv-lockout.test.ts` (E1, E2, E3), unchanged | **3 of 3 now fail, as intended**: each got `409` where round 1 got `200` |
| the reviewer's `deploy/test/zz-rv2.test.mjs` (R1–R3: key files that cannot be written) | R1 and R3 reproduce N-2. R2 could not be reproduced: I ran as root, so a directory without write permission does not stop the write. |
| the app's `e2e/keys.cjs`, sections `escape, leave, lost, own, ownoff, owndel, refused, rotate` | **33 of 33** |
| the reviewer's `r2/dialog-attack.cjs` and `r2/a2-fast.cjs` against the built app on the mock (scrim click, focus on the body, Escape at 0, 30 and 150 ms, a close by script, `history.back`, reload) | the secret dialog is open at the end in every case; details under M-1 |
| `r2/esc-check.cjs` (round 1's minimal page) | unchanged: a bare `<dialog>` still closes on the second Escape. That is the browser; the app now handles it. |
| 14 reviewer mutants of `owner.mjs`, `bootstrap.mjs` and `keyfile.mjs`, against the two deploy suites | 13 killed, 1 equivalent (see "Mutants") |

## Round-1 findings: state

| Finding | State | Why |
|---|---|---|
| **B-1** (the last admin key rotated with no overlap) | **Fixed** | control refuses `overlapSeconds` 0 and 3599 for the last usable admin key (`409 last-admin-key`). 3600 is accepted, and the old secret keeps working (E1 rerun: `['409 last-admin-key', '409 last-admin-key', 200, 200]`). A dry run is refused too (E6). The app offers no "end it now" for the last admin key or for the tab's own key, and preselects 24 h. Done on the tab's own rotation switches the tab to the new secret. **What remains:** the new secret is lost through a lost answer, the person ignores the row's note for the whole overlap, and then the tenant is locked out. An hour's warning, said on the row, is a reasonable place to stop. |
| **M-1** (a second Escape closes the dialog) | **Fixed** | Escape is refused at keydown when focus is inside the dialog. With focus on the body, the browser's second close request does close the dialog (`cancel:true cancel:false`), and `onClose` opens it again: 18 of 18 runs at 0 and 30 ms, and every 150 ms run. A script `close()` (once, or twice in a row) is reopened. A click on the scrim does not close it. `history.back()` that would leave the document asks first (`beforeunload`, twice), and history and the address stay as they were; in-app Back is blocked by the router (the author's e2e `leave` case). A reload asks. After it is accepted, the secret is in no storage, and only the key id is kept (`viz.keys.unsaved`). One first reading of mine ("A2: closed") was taken before the `close` event had been dispatched. It was transient, and the instrumented runs show the reopen. No path found puts the secret in history or the address. |
| **M-2** (bootstrap can leave keys nobody holds) | **Partly fixed** | Each key is handed over as soon as it exists, before the secret removal, the owner request and the delete (mutants "owner handed over after the delete" and "first key printed after the secret removal" are killed). Every request has a 15 s timeout, and the 409 text is honest. But a `--key-file` that cannot be **created** still loses the first key after provisioning: **N-2**. |
| m-1 ("Nothing was changed" on an unknown outcome) | Fixed; nit N-5 | Only a 4xx counts as refused (`refusedForSure`). Anything else reads the list again once and says what it shows. Nothing re-reads in a loop; every retry is a press. |
| m-2 (key-file mode, links) | Fixed; agree | `lstat` before anything is created; `O_CREAT|O_EXCL|O_NOFOLLOW`, 0600; replacement through a new file and `rename`. A file that appears between the check and the write is refused (`EEXIST`, R3). That is race-free for confidentiality, but it loses the key (N-2). |
| m-3 (the rule counts keys nobody can use) | **Partly fixed** | A 6-minute admin key no longer counts (E2 rerun: `409`). An admin key that lasts more than an hour still counts, so the cliff has moved, not gone: **N-1**. My round-1 disposition offered "a margin" as one option. That was not enough, and I should have said so. |
| m-4 (rotating an expired key) | Fixed; agree | E3 rerun: `409 key-expired`. The app offers no Rotate for an expired key. |
| m-5 (scopes printed when whoami did not answer) | Fixed; agree | The mutant that drops the whoami-failure note is killed. |
| m-6 (deploy's tests) | Fixed; agree | `bootstrap.test.mjs` exists. Round 1's three surviving `owner.mjs` mutants are killed. Of this round's 14 mutants, 13 are killed and 1 is equivalent. The key-file failure (N-2) has no test. |
| m-7 (own-key sign-out untested) | Fixed; agree | e2e `ownoff` and `owndel` pass here. |
| m-8 (text; no design verdict) | Fixed, except **N-3**; the merge still waits on the design re-review | D83 is corrected; D84, DESIGN.md §9 and the design page are added. |
| m-9 (an admin key in every first tab) | Partly fixed; agree | "Make a daily key" and "Done, and use it in this tab" exist. A separate admin sign-in does not; the risk is recorded. |
| n-1 to n-5 | Fixed; agree | n-4's fix brings in nit N-6. |

## New findings

Counts: **0 blockers, 2 majors, 2 minors, 4 nits.**

### N-1 (major): an admin key that expires in more than an hour still counts as "another admin", so the tenant locks itself out when that key expires — **reproduced (E2b, E2c)**

- **Where.**
  - control: `control/src/ops-keys.ts`, `lastingAdmins` (`expires_at > now + ADMIN_MARGIN_MS`).
  - The app: `app/src/keys/model.ts`, `lastingAdmin`.
  - D84, "Alternatives": "Seven days would refuse to delete a key whose only partner expires next week,
    which is not a lock-out."
- **What happens.**
  - **E2b.** The owner key makes an admin key that expires in 2 hours, and the owner key is deleted with
    it: `200`. Two hours later (moved with SQL) that key gets `401`, and bootstrap for the tenant answers
    `409`. Outcome: `['200', 401, 409]`. The tenant has no admin key and no way back.
  - **E2c.** The same with a 1-year admin key. Afterwards the only admin key left is one that will expire.
  - Neither control nor the app warns. `briefAdmins` names only keys that end within the hour.
  - control's own D84 test builds this precondition: "lasting admin" expires in 2 h, then the owner key is
    rotated with overlap 0 and is dead.
- **Why it matters.** The app's New key dialog offers 30 days, 90 days and 1 year. "Make a key with an
  expiry, then retire the old non-expiring one" is the rotation a careful administrator does, and D83 tells
  them to keep the owner key offline. D84's sentence is wrong: a partner that expires next week *is* a
  lock-out, next week. The 1-hour margin only stops the case the review happened to reproduce.
- **Disposition.** Do one of the following:
  1. Keep one admin key that does not expire. Make the last **non-expiring** usable admin key undeletable,
     undisableable and not rotatable under the hour, whatever expiring admin keys exist. Keys that expire
     are still allowed. The app says why before the press.
  2. Give recovery to the operator's existing path. Let the gateway's one-time bootstrap secret (an
     operator-only, 10-minute, hash-bound credential) also provision a new admin key when the tenant has
     no usable admin key. This is no new route and no new standing secret. D84 rejects "a recovery path"
     as "a second way to mint an admin key without one", but this is the same way, under the same
     operator control.

  Either way, correct D84's sentence and add E2b as a control test.

### N-2 (major): a `--key-file` that cannot be created loses the first key after the tenant is provisioned, and leaves the bootstrap secret set — **reproduced (R1, R3)**

- **Where.** `deploy/bootstrap.mjs:93-94`: `assertAbsent` checks only that nothing is at the path.
  `:123-133`: `writeNewKeyFile` throws, and `removeSecret` never runs.
- **What happens.**
  - **R1.** `--key-file <tmp>/no-such-dir/owner.key` is a typo in the directory. The calls are
    `wrangler secret put | POST /api/v1/bootstrap`, then the error `ENOENT: no such file or directory`.
    Nothing is printed, no file exists, and the gateway secret is not deleted. The tenant has been
    provisioned with a key that nobody holds, and a rerun answers `409`. This is M-2's outcome, reached by
    a typo.
  - **R3.** A file created at the path between the check and the write gives the same result (`EEXIST`).
    `O_EXCL` keeps the key from being written somewhere it should not be, but the key is lost.
  - The same holds for any `open` failure: `EACCES`, `EROFS`, a full disk.
  - The bootstrap secret stays set for the rest of its 10 minutes. Its token is in no one's hands, so this
    part is minor.
- **Disposition.**
  - Open the key file before provisioning (`O_CREAT|O_EXCL|O_NOFOLLOW`, 0600), keep the descriptor, and
    write through it.
  - If any later write fails, print the key to stdout rather than lose it.
  - Run `removeSecret` in a `finally`.
  - Add tests for R1 and R3.
  - Say it in `deploy/README.md` "Known risks" until it is fixed.

### N-3 (minor): DESIGN.md says the owner key holds `write`

`design/DESIGN.md:853`: "an owner key (`read`, `write`, `admin` and the dashboard and monitor scopes)".
`OWNER_SCOPES` has no `write`. D83 and `deploy/README.md` say it "cannot send data", and the gateway test
asserts that edge refuses it `write`. **Disposition:** remove `write`.

### N-4 (minor): the last-admin rule, in control and the app, counts an admin key whose secret the page knows was never received — **reproduced at control (E5); the app by reading**

- **Where.** `model.ts` `isLastAdmin`/`lastingAdmin`, and `KeysSection.tsx`, which keeps `unsaved` ids
  that it never uses for the guard.
- **What happens.** A create of an admin key whose answer is lost is marked by the app on its row:
  "was made, but its secret never reached this page". The same applies to a secret dialog left by an
  accepted reload ("not confirmed saved"). That key still counts as another admin, so Delete… and Disable
  are offered on the tab's own non-expiring admin key.
  - E5: after such a create, deleting the owner key answers `200`.
  - The tenant's only admin key is then one whose secret nobody received.
  - control cannot know this. The page does.
- **Disposition.** In `isLastAdmin`, do not count admin keys the tab has marked unsaved or lost. Say so in
  the delete and disable dialogs.

### Nits

- **N-5. "nothing was changed" after a re-read is stated as certain.** A write whose connection dropped
  can still be in flight behind the re-read: the gateway's binding failing while the Durable Object call
  continues, or a browser network error after the request left. The re-read can then precede the commit.
  Say "not done as of <time>", or re-read once more after a few seconds.
  - A 4xx from something other than control after forwarding (a proxy's 408 or 499) would also break
    "4xx = refused". viz's own path sends none.
- **N-6. "whoami asks control, which knows it at once"** (`KeysSection.tsx:532`, D84). `identify` reads
  edge's KV record first, and `owner.mjs` retries 401 for 90 s for exactly that lag. If the first Done
  after rotating the tab's own key meets a transient 401, the page says "This tab could not switch… It may
  be mistyped, cut short…". The key's unsaved mark is cleared before the switch succeeds.
  - Not a lockout: the dialog stays and the old secret works for the overlap.
  - Disposition: retry a 401 for a few seconds and word it as a delay. Clear the mark after success.
- **N-7. A second rotation within the overlap shortens the first rotation's new secret to one hour (E4).**
  control sets `valid_until` on the current secret only. The row's "old secret works until …" does not
  say which old secret. This only matters when two people or two tabs rotate the same key.
- **N-8. A failed `replaceKeyFile`** (e.g. `ENOSPC`) inside `onOwnerKey` escapes `makeOwnerKey` as a raw
  error, with no note that an owner key now exists. It is safe: the first key is still in the file and
  live. It is just unexplained.

## D84, `openapi.json` and DESIGN.md against the code

- **D84's rules match `ops-keys.ts`:**
  - another admin key counts if enabled and `expires_at > now + 1 h`;
  - "usable" means admin, enabled and not expired;
  - rotation under 3600 s is refused only when no other key lasts the hour, with
    `field: overlapSeconds`;
  - `key-expired` is checked before the guard;
  - a disabled key rotates.
- **`openapi.json` matches `openapi.ts`** (`openapi.test.ts` passes), and both name the D84 refusals on
  disable, delete and rotate. The rotate operation's 409 description is the generic "stale revision or
  version … or a limit reached". That is a nit: the operation text says which.
- **Wrong text:**
  - D84 "Alternatives", on the 7-day margin (N-1);
  - D84 and the code comment on whoami (N-6);
  - DESIGN.md on `write` (N-3).

## Mutants (reviewer's, on `rv-d83/mut2`, a copy; `node --test test/owner.test.mjs test/bootstrap.test.mjs`)

| Mutant | Result |
|---|---|
| no retry on 401 | killed |
| `removedFirst` always true | killed |
| delete-failure note carries the owner key | killed (round 1: survived) |
| lost-delete note carries the owner key | killed |
| whoami-failure note dropped | killed (round 1: survived) |
| scopes as asked, not from whoami | killed |
| DELETE sent with the first key | killed |
| "no key id" note dropped | killed (round 1: survived) |
| owner created without `read` | killed |
| owner key handed over after the delete | killed |
| tenant-mismatch note dropped | killed |
| first key handed over after the secret removal (step removed) | killed |
| no timeout on the bootstrap POST | killed |
| no `fchmod` after `open(…, 0o600)` | survived, **equivalent**: a umask can only remove bits, so `open`'s mode already gives 0600 or less |

## Not checked

- The author's control mutants (8), deploy mutants (27) and app mutants: not rerun. I read the records only.
- The whole app suite and the real-stack runs (`contract.cjs`, `real.cjs`): not rerun.
- Safari, Firefox and Android back gestures: only Chromium was tested.
- R2: not reproducible as root.
- Anything on Cloudflare. Whether KV lag shows up at sign-in after a rotation (N-6) is inferred from
  `edge/src/auth.ts`, not measured.

## Verdict

**Reject, narrowly.**
- B-1 and M-1 are fixed as the first review meant, and the fixes hold up under attack. The secret
  dialog survives every close I could produce and leaks nothing into history or storage. control's D84
  guard is correct as written and covers dry runs.
- Two majors remain, both on the same outcome D84 says must not happen: a tenant with no admin key and no
  way back.
  - **N-1:** an ordinary expiry policy (a 90-day admin key replacing the owner key) still gets there, one
    expiry later.
  - **N-2:** a mistyped `--key-file` directory gets there at bootstrap.
- Each has a small fix. N-1's option 2 (recovery through the existing one-time bootstrap secret) would
  also remove the residuals of B-1 and N-4.
- N-3 is a one-word text fix. N-4 is worth doing with N-1.

## Reproduction index

Scratch: `/tmp/claude-0/-home-user-viz/3c79101e-93fd-5a8e-90a7-fca4d8b40aab/scratchpad/rv-d83/`.

| Id | Where | Result here |
|---|---|---|
| E1 | `tree2/deploy/gateway/test/rv-r2.test.ts` | overlap 0 and 3599: `409 last-admin-key`; 3600: `200`, old secret `200` |
| E2 | same | 6-minute admin key: deleting the owner key gives `409 last-admin-key` |
| E2b | same | 2-hour admin key: owner deleted `200`; after expiry `401`; bootstrap `409` |
| E2c | same | 1-year admin key: owner deleted `200`; the last admin key is one that expires |
| E3 | same | expired key: `409 key-expired` |
| E4 | same | second rotation within the overlap: the first new secret ends ≤ 1 h later |
| E5 | same | admin key created and its answer discarded: owner deleted `200` |
| E6 | same | dry run of a refused rotation: `409`; overlap 604800 on the last admin key: `200` |
| round-1 E1–E3 | `r2/rv-lockout-r1.test.ts` (copied into `tree2`) | all three now fail on `409`, as intended |
| R1, R3 | `tree2/deploy/test/zz-rv2.test.mjs` | R1 `ENOENT` after `POST /api/v1/bootstrap`: nothing printed, no file, secret not deleted; R3 `EEXIST`, the same |
| dialog | `r2/dialog-attack.cjs`, `r2/a2-fast.cjs` (built app on the mock, ports 18977/18978) | open at the end in every case; `beforeunload` asked on leaving the document and on reload; no secret in history, the address or storage |
| mutants | `owner-mutants2.mjs` on `mut2/` | 13 killed, 1 equivalent |

## Summary row for design/REVIEW.md

| `reviews/d83-keys-r2.md` | Re-check of D83's fixes and D84 (`bc90905`) for the first review's findings, and what the fixes add | B-1 fixed (control refuses overlap < 3600 s on the last usable admin key, dry runs included; the app never offers "end it now" for it or for the tab's own key; E1 rerun 409/409/200); M-1 fixed (Escape refused at the key, the dialog reopened whenever the browser closes it, Back blocked, reload asked; no secret in history, the address or storage, tried in Chromium 157); m-1, m-2, m-4 to m-7, n-1 to n-5 fixed and agreed; M-2, m-3 and m-9 partly fixed. New: 0 blockers, 2 majors (N-1 an admin key expiring in more than an hour still counts, so a 90-day admin key replacing the owner key locks the tenant out when it expires, reproduced with 2 h, and D84's "not a lock-out" is wrong; N-2 a `--key-file` that cannot be created loses the first key after provisioning and skips the secret removal, reproduced with a missing directory and a racing file), 2 minors (DESIGN.md gives the owner key `write`; the guard counts admin keys the page knows have no received secret), 4 nits. control 15/15, deploy 21/21 and 11/11, app e2e 33/33; reviewer mutants 13 killed, 1 equivalent. Reject (narrowly): fix N-1 (one non-expiring admin key kept, or recovery through the existing bootstrap secret) and N-2 | |

## Dispositions (author, 2026-12-05, round 3)

Written by the author after this review, on branch `claude/cloudflare-observability-platform-ibaqya-keys`.
Counts are measured here, on this machine, under its lock, with the Cloudflare credentials removed.

| Finding | Disposition | Evidence |
|---|---|---|
| **N-1** (an admin key with any expiry counts as "another admin"; E2b, E2c) | **Fixed: option 1, the invariant.** control keeps an enabled admin key with no expiry (a *standing* admin key). The last one cannot be disabled, deleted, or rotated with an overlap under 3600 s, whatever expiring admin keys exist (409 `last-admin-key`). A rotation keeps a key's expiry, so the rotated key is standing still (asserted). A tenant with no standing admin key (from before the rule) keeps the hour rule as a floor. The app follows: the guarded key's menu offers Rotate… only and says why before any press, naming the expiring admin keys that do not count and their end times. D84 is rewritten and says that it replaces the earlier entry. The 7-day sentence is withdrawn as wrong. Option 2 (recovery through the bootstrap secret) is recorded as the alternative, with why it was not chosen: it would make a gateway deploy credential a standing way to mint admin keys for live tenants. | control `keys.test.ts`, "the last admin key with no expiry is kept…": E2b with 2 h, 90 days and E2c with 1 year, by either key; the expiring key may go; a second standing key lets the owner key go, and after the 2-hour key "expires" (SQL) the standing key still answers `whoami` 200; a disabled standing key and a standing key without admin do not count; the floor rule. App `model.test.ts`; e2e `list` (the menu's words). Control mutants 14 of 14 (6 new). |
| **N-2** (an uncreatable `--key-file` loses the first key; the secret is left set; R1, R3) | **Fixed as recommended.** Both files are created (`O_CREAT\|O_EXCL\|O_NOFOLLOW`, 0600) before the secret is set; a failure stops the run with "cannot be created (<code>). Nothing was done." Keys are written through the open descriptor. A write that fails after a key exists prints the key, with a log line saying that this is why, and leaves no partial file. `removeSecret` runs in a `finally`. An unused file is removed at the end. `deploy/README.md` describes it under Bootstrap; the risk entry now names only the remaining window (a kill between the answer and the write). | `bootstrap.test.mjs`: R1 for either file and both; R3 (a file created by the open itself, in the race), and an injected `EACCES`, all with no wrangler call and no request; a first-key `ENOSPC` (both keys printed in order, the reason logged, the secret removed, no file left); the finally (print throws, the secret is still removed); no empty file after a 409. Deploy mutants 32 of 32 (5 new). R2 (no write permission) still cannot be reproduced as root; the injected `EACCES` stands in for it. |
| **N-3** (DESIGN.md gives the owner key `write`) | **Fixed.** DESIGN.md §9 now reads "`admin`, `read` and the dashboard and monitor scopes; not `write`, so it cannot send data". | `design/DESIGN.md` §9 |
| **N-4** (the guard counts admin keys the page knows were never received; E5) | **Fixed in the app, and recorded as a limit of control.** The app's `lastAdminRule` does not count keys this tab has marked unsaved (a lost create or rotate answer, or a secret dialog left by an accepted reload). So the tab's own key keeps Rotate… only, and its menu says "“x” does not count either: this page knows its secret never reached it or was not confirmed saved". control cannot know this; D84 says so, and that another client or a closed tab does not have that knowledge. | `model.test.ts` (N-4 case); e2e `lost` (an admin key created with its answer lost; the owner's menu keeps Rotate… only, with the sentence); app mutants `unsaved-admin-counts`, `unsaved-not-passed`. |
| N-5 (a re-read stated as certain) | **Fixed.** A note made after a re-read says when the list was read: "The list read again at 15:00 shows “grafana 02” still enabled." It no longer says "nothing was changed". "Nothing was changed" is kept only for a 4xx refusal. The note on a proxy 4xx is a disposition: viz's own path sends none, and `refusedForSure` is documented as trusting a 4xx. | e2e `failed`, `lost`; app mutant `reread-said-certain` |
| N-6 (whoami and edge's KV lag after rotating the tab's own key) | **Fixed.** Done asks again on a 401, every 2.5 s for up to 10 s. If the key is still refused, it says this is a delay ("can happen while a new key reaches every location… wait a minute and press Done again"). The unsaved mark is cleared only after the switch succeeds. The comment and D84 no longer say control knows the key at once. | `SignInResult` carries the status. **Not tested by e2e:** the mock has no KV lag. tsc and the existing `own` e2e only. |
| N-7 (a second rotation within the overlap shortens the first new secret) | **Disposition: not changed.** It needs two people or two tabs rotating one key within its overlap. The row's note names the time this tab's rotation set. Recorded here; a fix would keep `valid_until` per secret through a second rotation, a control change that this round leaves alone. | — |
| N-8 (a failed `replaceKeyFile` escapes raw) | **Fixed.** The owner key is printed, and the log says it exists, why it was printed, and that the file still holds the first key, which stops working when removed. | `bootstrap.test.mjs` (owner replacement `ENOSPC`); deploy mutant "a failed owner-key replacement escapes as a raw error" |
| The rotate operation's generic 409 text (nit under "D84 … against the code") | **Fixed.** The rotate, disable and delete descriptions in `openapi.json` name the standing rule and the floor, and say a rotation keeps the key's expiry. | `openapi.test.ts` (generated equals published) |

**Suites (round 3, measured here):**
- control `vitest` 230 of 230, `tsc` clean;
- deploy gateway `vitest` 374 of 374, `node --test test/*.test.mjs` 231 of 231, `tsc` clean;
- app unit 269 of 269, `tsc` clean, `check.mjs` 759 of 759 with 0 literals, build passes;
- app e2e `keys.cjs` 114 of 114;
- app e2e `monitors.cjs` with the date check widened to any month (in a scratch copy): 69 of 70. The one failure is a chart check ("Firing since") that depends on the hour the test runs; monitors are untouched here.

**Mutants:** control 14 of 14; deploy 32 of 32; app, the round-3 set, in `app/README.md`.
