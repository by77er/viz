# Review of D83: the owner key from bootstrap, and keys in Settings

This is an adversarial review by a reader who did not build the change and had only what the repository says.
Rules kept:
- read-only on the shared tree (this file is the only write);
- every experiment and mutant ran in a scratch copy outside any git work tree;
- no deploy, no Cloudflare API call, no commit, every command under
  `env -u CLOUDFLARE_API_TOKEN -u CLOUDFLARE_ACCOUNT_ID`, dummy values for anything secret;
- at most 2 test workers (1 was used), vitest with a module cache of its own, and the workers-runtime
  runs under the machine lock;
- no server was started.

**Verdict: reject.** 1 blocker, 2 majors, 9 minors, 5 nits.

Several things hold. Tenant identity comes only from the credential everywhere I looked. No key-route request
is made for a key without `admin`. Nothing is shown as written before control answers. The secret is not
written to storage, an address or a log by the code. Control refuses to disable or delete the last live
admin key on every path. The blocker is a different way to lock a tenant out: rotation. D83 makes a
new tenant's owner key its only admin key. The Keys dialog rotates that key with "end the old secret now"
by default. Then a lost secret means the tenant has no admin key, and nothing can recover it, because
bootstrap refuses a tenant that has keys. Three ways the app loses the secret are confirmed here.

## Scope

**Commit read: `7d2b85e`** (branch `claude/cloudflare-observability-platform-ibaqya-keys`, 10 commits on
`origin/main` 39468db), in the worktree `…/scratchpad/wt-keys`.

Read: D83 in `design/DECISIONS.md`; `deploy/bootstrap.mjs`, `deploy/lib/owner.mjs`, `deploy/lib/owner.d.mts`,
`deploy/test/owner.test.mjs`, `deploy/gateway/test/owner.test.ts`, the gateway's bootstrap route and
`forward` (`deploy/gateway/src/index.ts`); `app/src/api/keys.ts`, `app/src/keys/{KeysSection.tsx,model.ts}`,
`app/src/shell/{session.tsx,SettingsPage.tsx}`, `app/src/api/client.ts` (`json`, `send`), `app/e2e/keys.cjs`,
`app/e2e/mutants-keys.cjs` and its record, `app/real/stack.mjs`; control's `ops-keys.ts`, `routes.ts`,
`identity.ts`, and `tenant.ts` (`provision`, `resolveKey`, `invoke`); the README changes in `app/` and
`deploy/`; `design/DESIGN.md` and `design/artifact/viz-design.html` (searched for bootstrap and key management).

**Setup.** `R=/tmp/claude-0/-home-user-viz/3c79101e-93fd-5a8e-90a7-fca4d8b40aab/scratchpad/rv-d83`.
- `$R/tree`: `git archive 7d2b85e`, with `node_modules` linked from the main checkout for deploy, control,
  edge, dashboard, ruler and mcp. `deploy/package-lock.json` is identical to the one there.
- `$R/mut`: `owner.mjs` and `owner.test.mjs` only, for mutants.

**Runs.**
| Command | Result |
|---|---|
| `node --test deploy/test/owner.test.mjs` (worktree, read-only) | 5 of 5 pass |
| `npx vitest run gateway/test/owner.test.ts --maxWorkers=1 --fsModuleCachePath $R/vcache` (in `$R/tree/deploy`, under the lock) | 3 of 3 pass |
| `node $R/owner-mutants.mjs $R` (8 mutants of `owner.mjs` against `owner.test.mjs`) | 5 killed, **3 survive** (m-6) |
| `$R/tree/deploy/gateway/test/rv-lockout.test.ts` (my experiments against control's real Tenant and HTTP routes) | E1, E2, E3 behave as described below (3 of 3 assertions hold) |
| `node $R/esc-check.cjs $R/esc/page.html` (Playwright from `/opt/node-tools`, Chromium 157.0.8103.78 headless) | a `<dialog>` whose `cancel` is prevented **closes on the second Escape** (M-1) |
| `writeFileSync(path, …, {mode: 0o600})` on an existing 0644 file (`$R/k.key`) | stays 0644 (m-2) |

The app's own suites (unit, e2e, contract, real) were **not run**: I relied on the README's record for them,
and read the tests. No app mutant was applied.

## Findings

### Blocker

#### B-1. Rotating the last admin key ends its old secret at once by default; if the new secret is lost, the tenant has no admin key and cannot get one back — **reproduced against control (E1)**

**Where.**
- `app/src/keys/model.ts:269-274`: `OVERLAP` lists `now` (0 s) first.
- `app/src/keys/KeysSection.tsx:760`: `useState(OVERLAP[0]!.id)`, so "No: end it now" is preselected.
- `KeysSection.tsx:477-479`: Rotate… is offered for the last admin key, which `RowMenu` treats as safe.
- `control/src/ops-keys.ts:230-255`: `rotate` has no last-admin guard. With `overlapSeconds: 0` it deletes
  every earlier secret and bumps revocation.
- Bootstrap refuses any tenant that has keys (409).

**What happens.** D83 makes every new tenant start with exactly one admin key, the owner key, and the person
is signed in with it. That is the state `e2e/keys.cjs` "own" exercises: the owner key rotated with no overlap,
then the new secret pasted into sign-in. After that press, the only proof of `admin` the tenant has is a
string inside a modal. It is gone on any of the following:
1. **Escape twice.** The dialog closes (M-1, reproduced).
2. **The answer is lost.** The gateway answers 502 "control did not answer; retry" whenever the service
   binding throws (`deploy/gateway/src/index.ts:226-233`). `Tenant.invoke` commits the mutation and only
   then awaits the KV drain and alarms (`control/src/tenant.ts:487-494`), so a throw there, a reset during a
   deploy, or a dropped connection gives a 502 or a network error for a rotation that has committed. The
   dialog then says "… Nothing was changed." (`KeysSection.tsx:505`, m-1). "Try again" sends the rotation
   with the dead secret and gets 401.
3. **A reload, a crashed tab, or closing the window** before the key is stored. The sign-in key in
   `sessionStorage` is the dead one.

**E1** (`rv-lockout.test.ts`): bootstrap, then `owner.mjs`, then `POST /keys/<owner>/rotate {overlapSeconds: 0}`
answers 200. The old secret is then refused at once on `GET /keys` (401), and bootstrap for the same tenant
answers 409. No path in the repository brings back an admin key for a tenant in that state: `provision` is
the only key-making route without a key, and it refuses.

**Disposition.**
- In the app, for the last admin key and for this tab's own key: do not offer "end it now". Preselect and
  require an overlap of at least 1 h.
- On a rotation of this tab's own key, switch the tab to the new secret when control answers, before the
  dialog is shown, so a closed dialog does not leave the tab holding a dead key.
- In control, consider refusing `overlapSeconds: 0` on the last live admin key (`last-admin-key`, 409), as
  disable and delete are refused. That is a contract change and goes in its own commit.
- Document a recovery path for a tenant with no live admin key, or say there is none, in `deploy/README.md`.

### Majors

#### M-1. A second Escape closes the "shown once" dialog natively; React does not know, and the secret stays in the DOM, hidden — **reproduced (Chromium 157)**

**Where.** `KeysSection.tsx:390-415` (`Modal`): `onCancel` calls `preventDefault()`, and there is no
`onClose`. The README says "Escape does not close it" (`app/README.md:291`). `e2e/keys.cjs:145-146`
presses Escape once.

**What happens.** Chromium applies the close-watcher rule to `<dialog>`. A `cancel` event is cancelable only
when there has been user activation since the last one, and Escape is not activation. `$R/esc-check.cjs` on a
minimal page: after a click and one Escape the dialog stays open (`cancelable: true`). On the second Escape
it **closes** (`cancelable: false`; `preventDefault` is ignored).

In the app:
- `dialog.kind` stays `'secret'`, and the `<dialog>` element stays in the document, closed.
- The page behind it is live again, but no control brings the dialog back.
- If Reveal was pressed, the whole secret stays in the DOM, as hidden text, until another dialog replaces the
  state. That breaks "gone from the page when the dialog closes" (`app/README.md:292-293`).
- For a rotation of the tab's own key with no overlap, `onDone` never runs, so the tab is not signed out and
  holds a dead key. Leading to B-1, this is the simplest of the three.

**Disposition.**
- Handle `close` on the dialog: reopen it with `showModal()` while the secret has not been confirmed saved,
  or treat it as Done, and decide which.
- Add an e2e check that presses Escape twice, and twice again after the Reveal or Copy click.
- Correct the README sentence.

#### M-2. Bootstrap can leave a provisioned tenant whose only keys nobody holds; D83 lengthens that window from seconds to minutes, and the rerun's 409 says "nothing was created"

**Where.** `deploy/bootstrap.mjs:73-102` and `deploy/lib/owner.mjs:36-59`.

**What happens.**
- **New with D83.** Between the bootstrap 201 and the first write to stdout or `--key-file`, there are now
  up to three retry loops of 90 s each (`owner.mjs:56-57`: POST, DELETE, whoami). Each `fetch` has no
  timeout (`owner.mjs:41`; undici's own defaults are minutes).
  - If the process is interrupted (Ctrl-C, a closed laptop, a CI cancel, an OOM kill on this shared machine)
    after the owner key is created, both the first key and the owner key are lost.
  - The first key is deleted only after the owner key exists, so the tenant holds one or two admin keys
    that nobody has.
  - A rerun answers 409, with no recovery path (see B-1).
  - The owner key is printed last, after the delete and whoami, which add nothing the operator needs in
    order to keep it.
- **New with D83, smaller.** If the answer to `POST /keys` (the owner key) is lost (status 0, or a gateway
  502 after commit), `owner.mjs:63-65` hands over the first key, which cannot sign in. An "owner" key nobody
  has stays live, and the note does not mention that it may exist. A manual retry gets `name-taken`.
- **Pre-existing, unchanged.**
  - `removeSecret` runs in `finally` (`bootstrap.mjs:83-85`) and throws when the secret is still listed, or
    when `listSecrets` itself fails. That exception replaces the 201, and the first key is never printed.
  - The POST loop retries status 0 (`bootstrap.mjs:79`). If the first POST provisioned and its answer was
    lost, the retry gets 409 and the script says "nothing was created" (`bootstrap.mjs:86`), which is false.

**Disposition.**
- Write the key the operator will keep as soon as it exists: `--key-file` first, then stdout, before the
  DELETE and whoami. If a later step fails, say which key is held and what is left live.
- Give each `fetch` a timeout.
- Move the secret check after the key has been handed over. On a 409 after a retried status 0, say that
  the first attempt may have provisioned.
- Add both to `deploy/README.md` "Known risks", with what an operator does next. Today there is nothing they
  can do.

### Minors

#### m-1. "Nothing was changed." is stated when the outcome is unknown

**Where.** `KeysSection.tsx:297` (the failure notice) and `:505` (`Refusal`), for every write: create,
disable, enable, rotate, delete, discard.

**What happens.** A network error (`PromApiError('network')`, status 0) and the gateway's 502 do not show
whether control committed (see B-1, item 2). The consequences:
- **Create:** the key exists and its secret is lost. "Try again" gets `name-taken`.
- **Delete:** the key is gone, but the page says it is not. "Try again" gets 404, with "Nothing was changed"
  again.
- **Disable of the tab's own key:** the tab stays signed in with a disabled key, told nothing changed.

**Disposition.** Say "nothing was changed" only for a 4xx answer from control. Otherwise say the outcome is
not known, re-read the list, and decide from it.

#### m-2. `--key-file` and `--smoke-key-file`: mode 0600 is claimed but applied only to a new file, and a symlink is followed — **reproduced**

**Where.** `bootstrap.mjs:96-97` and `:120-121`. This is pre-existing, but the file now holds a key with `admin`
and `read`.

**What happens.** `writeFileSync(…, {mode: 0o600})` on an existing 0644 file leaves it at 0644. The log still
says "(mode 0600)". A pre-placed symlink is followed.

**Disposition.** Open with `O_CREAT|O_EXCL|O_NOFOLLOW`, or `fchmod` after opening, and refuse an existing path.

#### m-3. The last-admin rule counts keys nobody can use, so the owner key can be removed and the tenant then loses admin by itself — **reproduced (E2)**

**Where.** `control/src/ops-keys.ts:146-154`, mirrored by `app/src/keys/model.ts:195-204`.

**What happens.**
- E2: an admin key that expires in 6 minutes counts as "another admin". The owner key is deleted (200).
  When the other key expires, its own `GET /keys` is 401, and no admin is left.
- The same applies to the first admin key that bootstrap could not delete (`owner.mjs:74`), whose secret was
  never shown. While it exists, Settings offers Disable and Delete on the owner key.

**Disposition.**
- In control: count only admin keys with no expiry, or expiring after a margin.
- In the app: warn when the only other admin key expires, or is named "first admin key".
- Bootstrap: retry the delete harder (see M-2).

#### m-4. Rotate is offered for expired and disabled keys; for an expired key it hands over a secret that is refused — **reproduced (E3)**

**Where.** `KeysSection.tsx:477-479`, which always offers Rotate…, and control's `rotate`, which does not check
expiry.

**What happens.** E3: rotating an expired key answers 200 with a secret, and `whoami` refuses that secret with
401. The dialog says "Save the new secret …" with no hint that it will not work. For a disabled key the
secret will work only once the key is enabled, and the dialog does not say that either.

**Disposition.** For expired keys, do not offer Rotate. For disabled keys, say so in the rotate and secret
dialogs.

#### m-5. When whoami does not answer, bootstrap prints the scopes it asked for and "It signs in to the web app" — contrary to D83's text; the mutant survives

**Where.** `owner.mjs:79-83` (`scopes ?? [...OWNER_SCOPES]`) and `bootstrap.mjs:93,99`.

**What happens.** D83 says it prints "the scopes the API holds rather than any it was told". A note is logged
in this case, but the summary line still states the scopes it asked for, and the sentence "It signs in to the
web app" rests on them. My mutant that removes the whoami-failure note survives every test.

**Disposition.**
- Print "scopes not confirmed" and omit the sign-in sentence when whoami fails.
- Add a test for whoami failing.
- Correct D83.

#### m-6. Deploy's tests have partial teeth; no mutants are recorded for `owner.mjs`; `bootstrap.mjs` itself is untested

**Where.** `deploy/README.md`, which has no D83 verification entry and no mutant row; `deploy/test/owner.test.mjs`;
`deploy/gateway/test/owner.test.ts`.

**What happens.** My 8 mutants of `owner.mjs` against `owner.test.mjs` (`$R/owner-mutants.mjs`):

| Mutant | Result |
|---|---|
| no retry on 401 | killed |
| `removedFirst` always true | killed |
| DELETE sent with the first key | killed |
| owner created without `read` | killed |
| scopes as asked, not from whoami | killed |
| **the delete-failure note carries the owner key** (a key in the log) | **survives** |
| the whoami-failure note dropped | **survives** |
| the "no key id" note dropped | **survives** |

The gateway test checks for `viz_` in the create-failure notes only. Nothing imports `bootstrap.mjs`
(I searched `deploy/test`, `deploy/gateway/test` and `app/`). A change that prints `result.body.key` instead
of `owner.key` is caught by nothing, and neither is the order of printing and deleting. `app/real/stack.mjs`
reimplements bootstrap's steps rather than running them.

**Disposition.**
- Check every note for `viz_` in every test.
- Add tests for whoami failing and for a missing key id.
- Test `bootstrap()` with `fetch`, `wrangler` and the secret API injected.
- Record the mutants and the runs in `deploy/README.md`.

#### m-7. The app's own-key sign-out has no test after a successful disable or delete, and no mutant

**Where.** `KeysSection.tsx:367-372` (delete) and `:379-382` (disable-own). `e2e/keys.cjs` "refused" tests
only a refused disable of the tab's own key (`:315-338`). "own" tests only rotation (`:424-447`).

**What happens.** Removing `if (own) signOut('left')` or `signOut('refused')` after a successful disable is,
by my reading, caught by nothing. I did not run it. The README notes that `manage-without-admin` and
`admin-not-read` were killed by a time-out rather than by the request check. The stronger check exists as an
uncommitted patch in the shared scratch area, and that is acknowledged.

**Disposition.** Add e2e cases that use a second admin key to disable and to delete the tab's own key, and add
mutants for both sign-outs.

#### m-8. D83, DESIGN.md and the design page do not say all of what the code does; the design review has not happened

**Where.** `design/DECISIONS.md:4972-4973`, `design/DESIGN.md`, `design/artifact/viz-design.html:215,419`,
`app/README.md` ("Design review: **not reviewed**").

**What happens.**
- D83 says the first key exists "for those three calls". It authenticates one call, stays live in control
  until the DELETE, and stays live indefinitely if the DELETE fails.
- D83 is silent on what is printed if the run is interrupted (M-2).
- The design page still describes the app as "Explore, Help and Settings, signed in with an API key", with
  no key management. AGENTS.md "Changing things" 3 asks for it to be updated when the design changes.
- AGENTS.md "Design changes" 5 and 7 require an approve verdict before merge. The README says none exists.

**Disposition.** Correct D83 and the page, and do not merge before the design verdict.

#### m-9. Every first run now puts an admin key in a browser tab, and the stated mitigation has no flow

**Where.** D83 "Why" (`design/DECISIONS.md:4996-5000`) and `app/README.md` "Known risks (keys)".

**What happens.**
- Before D83, no key that could sign in to the app held `admin` unless someone made one.
- Now the operator's first and only key signs in with `admin`. Any script injection in the app, which renders
  label values, dashboard specs and monitor text from the tenant, can make a `write`+`admin` key.
- "The owner key can then be kept offline" depends on the person making a narrower key and signing in with
  it. The only prompt is the "only one key" sentence.

**Disposition.** At sign-in with an admin key, or in the only-key state, offer to make a daily key without
`admin` and switch the tab to it. Alternatively, keep the owner key out of the tab: a separate admin sign-in
used only for Settings.

### Nits

- **n-1.** `bootstrap.mjs:93` names the tenant from `--tenant` and never compares it with whoami's `tenant`
  (or the 201's `tenant`). It is harmless today; it would catch a `--url` that points at another deployment.
- **n-2.** `owner.mjs:74`: a DELETE with no answer (status 0) can still have removed the first key. The note
  then tells the operator to delete a key that is not there.
- **n-3.** `RotateDialog` (`KeysSection.tsx:783`) says "Both secrets work until <now + overlap>". The old
  secret ends earlier if the key's own `expiresAt` comes first, and edge may accept it for up to 60 s longer.
- **n-4.** For a rotation of the tab's own key with an overlap, the tab keeps the old secret until it dies
  and is not offered the new one (see B-1's disposition).
- **n-5.** `ErrorBoundary` logs the error and component stack with `console.error`. No secret is in them
  today, but nothing stops a render error inside `SecretDialog` from quoting props later. A note in the code
  would do.

## What I checked and found sound

- **Tenant isolation.**
  - Control takes the tenant from the key (`identify`, then `Tenant.invoke`'s `id.tenant !== this.tenant`).
  - The app sends no tenant, and shows whoami's.
  - `owner.mjs` sends no tenant.
  - The gateway's bootstrap takes it from the one-time secret and refuses a body or query string.
- **No key-route request without `admin`.** `KeysManager` mounts only when `mayManage` is true; an unknown
  identity lists nothing. A stale `sessionStorage` identity can cause one `GET /keys`, which control
  refuses with 403, and that is shown.
- **No write shown early.** No optimistic update; the list is re-read after each answer.
- **Last-admin guard.** It holds in control for disable and delete, whatever the UI shows (the e2e "refused"
  case). The UI's rule matches control's.
- **The secret's handling in code.**
  - It is in component state only, masked by default, and copied to the clipboard on request (documented).
  - It is not in a URL, storage, a query key or a log by any code path I found.
  - `PromClient.json` sends the key only as `Authorization`.
- **No secret on a command line.** The bootstrap secret goes to wrangler on stdin. No secret is in an
  environment variable or on a command line in `bootstrap.mjs` or `owner.mjs`. The key is printed to stdout,
  on a step run by hand: not in CI, and pre-existing.
- **Rotation overlap.** The UI's choices (0, 1 h, 24 h, 7 days) are within control's limits (0, or 60 s to
  7 days), and the state words follow control's `previousSecretValidUntil`.

## Files of this review

- `$R/owner-mutants.mjs`: the 8 mutants of `owner.mjs` (on `$R/mut`).
- `$R/tree/deploy/gateway/test/rv-lockout.test.ts`: E1, E2, E3 against control's real Tenant.
- `$R/esc-check.cjs` and `$R/esc/page.html`: the dialog close-on-second-Escape check.
- `$R/k.key`: the file-mode check.

## Dispositions (author, 2026-12-05)

Written by the author after the review, on branch `claude/cloudflare-observability-platform-ibaqya-keys`.
Each finding is fixed or answered. The counts are measured here, on this machine, under its lock.

| Finding | Disposition | Evidence |
|---|---|---|
| B-1 (rotation of the last admin key ends its secret at once) | **Fixed, in control and in the app (D84).** Control refuses to rotate the last usable admin key with an overlap under 3600 s (409 `last-admin-key`, `field: overlapSeconds`). The app offers no "end it now" for the last admin key or this tab's own key, and preselects a day for every key. "Rotate and end the old secret" is a red button wherever ending at once is still offered. | `control/test/keys.test.ts` "the last-admin rule covers rotation…"; control mutants 8 of 8 killed (`control/README.md`); contract cases "rotate the last admin key, no overlap / 3599 s / another admin key ending within the hour" (mock and real stack agree); app mutants `last-admin-end-now` and `default-end-now` |
| M-1 (a second Escape closes the dialog natively) | **Fixed.** A locked dialog refuses Escape at the keydown, so the browser's close request never starts. If the browser closes it anyway (a back gesture), it is opened again, still modal. Back is blocked by the router and says why. A reload is asked about (`beforeunload`), and afterwards the row says "Its secret was not confirmed saved"; the tab keeps only the key's id, in `sessionStorage`. | `app/e2e/keys.cjs` [secret]: Escape twice, Escape three times after Reveal, closed by script, Back, reload, stored id; app mutants `escape-not-refused-at-key`, `secret-not-reopened`, `secret-escape-closes`, `back-not-blocked`, `unsaved-not-kept`, all killed |
| M-2 (bootstrap can leave keys nobody holds) | **Fixed as far as a client can.** Each key is written to its file (or printed) the moment it exists: the first key before the owner key is asked for, the owner key before the first is deleted. Every request has a 15 s timeout. A rerun's 409 says whether earlier attempts went unanswered (and so may have made a tenant) or whether this run created nothing. The remaining window (a crash between control's commit and the answer) is stated in `deploy/README.md`, "Known risks". | `deploy/test/bootstrap.test.mjs` (10), `deploy/test/owner.test.mjs` (11); `deploy/scripts/mutants-bootstrap.mjs` 27 of 27 killed |
| m-1 ("Nothing was changed." when the outcome is unknown) | **Fixed.** Only a 4xx answer is taken as "not done" (`refusedForSure`). Otherwise the list is read again and the row says what it shows: done, still as it was, or not known. The outcome is shown next to the row. | `app/src/api/keys.test.ts`; e2e `lost` (the mock's `fail=lost` commits the write, then answers 502) and `failed` (a 502 that did nothing; a 409); app mutants `lost-said-unchanged`, `refused-said-done`, `no-reread-after-failure`, all killed |
| m-2 (0600 not applied to an existing file; a symlink followed) | **Fixed.** `deploy/lib/keyfile.mjs` refuses an existing path or a link before anything is created (lstat), and writes with `O_CREAT|O_EXCL|O_NOFOLLOW` and mode 0600. The owner key replaces the first key in the same file through a 0600 temporary file and a rename. | `bootstrap.test.mjs` "an existing --key-file, a dangling link…" and "a key file is never written through a link…"; deploy mutants "a link is followed", "the mode left to the umask", "assertAbsent ignores a dangling link", all killed |
| m-3 (the rule counts keys nobody can use) | **Fixed (D84).** Another admin key counts only if it is enabled and does not expire within the hour. The app's `isLastAdmin` follows the same rule and names admin keys that end within the hour in the menu. | control test (second tenant with a disabled spare); control mutants `counts-disabled`, `no-margin`, `guard-disabled-row`; app mutant `brief-admin-counts` |
| m-4 (Rotate offered for expired keys) | **Fixed.** Control answers 409 `key-expired`. The app offers no Rotate for an expired key and says why in its menu. A disabled key still rotates; its secret dialog says the new secret works once the key is enabled. | control test "rotating an expired key is refused…"; control mutant `rotate-expired`; e2e `rotate` (expired) |
| m-5 (scopes printed when whoami did not answer) | **Fixed.** `scopes` is `null` when whoami does not answer. The summary then says "scopes not confirmed", and says nothing about signing in. | `owner.test.mjs`, `bootstrap.test.mjs`; a deploy mutant |
| m-6 (deploy's tests have partial teeth) | **Fixed.** `bootstrap.mjs` has its own tests, and the three `owner.mjs` mutants that survived are killed. | 27 of 27 (`deploy/README.md`, "Verification") |
| m-7 (own-key sign-out untested) | **Fixed.** e2e `ownoff` and `owndel` check that the tab is signed out after disabling or deleting its own key; `own` checks the switch to the new secret after a rotation. | app mutants `own-disable-stays-signed-in`, `own-delete-stays-signed-in`, `own-rotation-keeps-old` |
| m-8 (D83, DESIGN.md and the page incomplete; no design verdict) | **Fixed for the text; the merge waits.** D83 is corrected (dated 2026-12-05), D84 is added, and DESIGN.md section 9 and the design page describe key management. The design re-review has not happened; the branch is not ready to merge before it approves. | `design/DECISIONS.md`, `design/DESIGN.md`, `design/artifact/viz-design.html` |
| m-9 (every first run puts an admin key in a tab) | **Partly fixed.** While this tab holds the only enabled key that can read, Settings says so and offers "Make a daily key". That opens New key with read, dashboards, monitors and acknowledge, without admin, and its secret dialog has "Done, and use it in this tab", which switches the tab to the new key. A separate admin-only sign-in is not built; the risk is kept in `app/README.md`, "Known risks (keys)". | e2e `daily` |
| n-1 (tenant not compared) | **Fixed.** A tenant from whoami that differs from `--tenant` is reported in the notes. | `owner.test.mjs` |
| n-2 (a lost DELETE tells the operator to delete a key that may be gone) | **Fixed.** The note says the first key "may or may not be gone" and how to check. | `owner.test.mjs` |
| n-3 ("Both secrets work until …") | **Fixed.** The time is capped at the key's own expiry, and the dialog says the old secret may get through for up to a minute more while caches expire. | e2e `rotate` |
| n-4 (the tab keeps the old secret after rotating its own key) | **Fixed.** Done on the secret of this tab's own key signs the tab in with the new secret; if that fails it says so and keeps the old one. | e2e `own`; app mutant `own-rotation-keeps-old` |
| n-5 (ErrorBoundary logs) | **Fixed.** A comment in `ErrorBoundary.tsx` says it logs the error and the component stack, never props, and why. | — |

Not changed by this round: the gateway code (its serving fingerprint is unchanged). D84 may collide with a
decision number on another branch; it is renumbered at merge if so.
