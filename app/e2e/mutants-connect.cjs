/* eslint-disable */
// The approval page's safety properties (D107, "What could go wrong") broken one at a time, on a copy of the app OUTSIDE the
// tree (AGENTS.md, "Tests must have teeth": a mutant is never applied in place). Control's half of them is in
// control/scripts/mutants.mjs, the gateway's and the deploy's in deploy/.
//
//   VIZ_MUTANT_DIR=<scratch dir> node e2e/mutants-connect.cjs [name …]      some, and no result file, when names are given
//                                                                           (VIZ_MUTANT_RESULT=<file> writes one there)
//   … --part=1/3                                                            every third, to run three at once: a directory and a VIZ_CONNECT_PORT each
//   node e2e/mutants-connect.cjs --check                                    only that every edit's text is there once
//
// The copy is <dir>/app, with ../design-system, ../dashboard, ../deploy and ../contracts linked beside it and node_modules
// linked into it. The unmutated copy must pass first. Then, for each mutant, its edits are applied, the checks it names run
// (`unit`: the page's unit tests; `e2e:<parts>`: a build of the copy and those parts of e2e/connect.cjs), and the files are
// restored. It is killed when one of them fails.
const fs = require('node:fs')
const path = require('node:path')
const { spawnSync } = require('node:child_process')

const SRC = path.resolve(__dirname, '..')
const CHECK_ONLY = process.argv.includes('--check')
const DIR = process.env.VIZ_MUTANT_DIR
if (!CHECK_ONLY && !DIR) throw new Error('set VIZ_MUTANT_DIR to a scratch directory outside the tree')
if (DIR && path.resolve(DIR).startsWith(path.resolve(SRC, '..'))) throw new Error('VIZ_MUTANT_DIR is inside the tree')
const APP = CHECK_ONLY ? SRC : path.join(DIR, 'app')
const [P, M, A, T, K] = ['src/connect/ConnectPage.tsx', 'src/connect/model.ts', 'src/connect/api.ts', 'src/connect/start.tsx', 'src/connect/tab.ts']

const MUTANTS = [
  // The key stays in this page's memory, and goes to control's API in one header.
  { name: 'key-in-storage', property: 'The key is not stored', edits: [[P, '      key.current = candidate\n', '      key.current = candidate\n      sessionStorage.setItem(KEY_STORE, candidate)\n']], checks: ['e2e:behaviour'] },
  { name: 'key-in-attribute', property: 'The key is in no attribute', edits: [[P, 'onInput={() => keyProblem && setKeyProblem(null)}', "onInput={(e) => { e.currentTarget.setAttribute('value', e.currentTarget.value); if (keyProblem) setKeyProblem(null) }}"]], checks: ['e2e:behaviour'] },
  { name: 'key-field-named', property: 'No form can send the key', edits: [[P, '                    ref={field}\n', '                    ref={field}\n                    name="key"\n']], checks: ['e2e:behaviour'] },
  { name: 'key-with-the-question', property: 'The question about a request carries no key', edits: [[A, 'headers: { Accept: OAUTH_REQUEST_TYPE }', "headers: { Accept: OAUTH_REQUEST_TYPE, Authorization: `Bearer ${sessionStorage.getItem('viz.key')}` }"]], checks: ['e2e:behaviour'] },
  { name: 'key-kept-when-left', property: 'A page that is left keeps no key', edits: [[P, '    const gone = () => forget()\n', '    const gone = () => {}\n']], checks: ['e2e:behaviour'] },
  { name: 'tab-signed-in', property: 'A cut-off or mistyped key is not sent', edits: [[P, 'if (!/^[\\x21-\\x7e]+$/.test(candidate)) {', "if (candidate === '') {"]], checks: ['e2e:behaviour'] },
  // The page opens the address it showed, and nothing else.
  { name: 'answer-followed-anywhere', property: 'An answer for another address is not opened', edits: [[P, '    if (!atAddress(link, to.uri)) {\n', '    if (false) {\n'], [M, 'return atAddress(a.body.redirect, uri) ?', 'return typeof a.body.redirect === \'string\' ?']], checks: ['e2e:behaviour'] },
  { name: 'address-by-host-only', property: 'Same scheme, port and path, not only the host', edits: [[M, 'a.origin === b.origin && a.pathname === b.pathname', 'a.hostname === b.hostname']], checks: ['unit'] },
  { name: 'address-with-a-user', property: 'No user name in the address opened', edits: [[M, " && a.username === '' && a.password === ''", '']], checks: ['unit'] },
  { name: 'told-without-a-press', property: 'Nothing goes to the application without a press', edits: [[P, "    if (sent) setUnanswered(true)\n    if (r.kind !== 'request') return\n", "    if (sent) setUnanswered(true)\n    if (r.kind === 'refused' && r.problem.tell) return leave('told', r.problem.tell, r.problem.tell.link)\n    if (r.kind !== 'request') return\n"]], checks: ['e2e:states'], env: { VIZ_ONLY: 'not-offered' } },
  { name: 'back-to-the-page', property: 'Back from the application passes over the page', edits: [[P, 'window.location.replace(link)', 'window.location.assign(link)']], checks: ['e2e:behaviour'] },
  // Which press counts.
  { name: 'pressed-twice-asked-twice', property: 'A second press while the first is on its way approves nothing', edits: [[P, 'if (!view || !approver || inFlight.current || checking || chosen.length === 0 || full) return', 'if (!view || !approver || checking || chosen.length === 0 || full) return']], checks: ['e2e:behaviour'] },
  { name: 'no-wait-as-the-button-appears', property: 'A press as Approve appears approves nothing', edits: [[P, '    if (offered) guard.current.settle(now)\n    if (offered !== wasOffered.current) guard.current.changes(now)\n', '    if (offered) guard.current.settle(Number.NEGATIVE_INFINITY)\n'], [P, "    guard.current.asks(performance.now())\n    void check(candidate, view, 'typed')\n", "    void check(candidate, view, 'typed')\n"]], checks: ['e2e:guard'] },
  { name: 'no-wait-as-the-window-comes-up', property: 'A press aimed at another window approves nothing', edits: [[P, "    window.addEventListener('focus', settle)\n", '']], checks: ['e2e:guard'] },
  { name: 'held-key-counts', property: 'A key held since before approves nothing', edits: [[P, '      if (!e.repeat) began.current = performance.now()\n', '      if (true) began.current = performance.now()\n']], checks: ['e2e:guard'] },
  { name: 'every-press-counts', property: 'Which press counts (the rule itself)', edits: [[M, '    if (this.stray(began, now) || began - this.shown < SETTLE_MS) {', '    if (false) {']], checks: ['unit', 'e2e:guard'] },
  { name: 'a-run-of-presses-counts', property: 'A run of presses never ends by counting', edits: [[M, '    this.changed = Math.max(this.changed, now)\n', '']], checks: ['unit', 'e2e:guard'] },
  { name: 'approve-focused', property: 'Signing in does not put the focus on Approve', edits: [[P, "requestAnimationFrame(() => title.current?.focus())", "requestAnimationFrame(() => document.querySelector<HTMLElement>('[data-testid=approve]')?.focus())"]], checks: ['e2e:behaviour'] },
  { name: 'facts-need-not-be-seen', property: 'Approve needs who asks and where it goes to have been on screen', edits: [[M, "    return this.read ? null : 'unread'\n", '    return null\n']], checks: ['unit', 'e2e:facts'] },
  { name: 'facts-seen-unseen', property: 'On screen means in the window', edits: [[P, '        for (const e of entries) if (e.isIntersecting) unseen.delete(e.target)\n', '        for (const e of entries) unseen.delete(e.target)\n']], checks: ['e2e:facts'] },
  { name: 'ids-known-in-advance', property: 'No fragment written in advance scrolls the page', edits: [[P, '  const [id] = useState(randomId)\n', "  const [id] = useState('connect')\n"]], checks: ['e2e:facts'] },
  { name: 'fragment-kept', property: 'The address\'s fragment is dropped', edits: [[T, "if (window.location.hash !== '')", 'if (false)']], checks: ['e2e:behaviour'] },
  // What it shows.
  { name: 'name-as-markup', property: 'The name is text', edits: [[P, '        <bdi id={`${id}-name`} data-fact="" data-testid="client-name">\n          {`\\u201C${name.start !== null && !whole ? name.start : name.whole}\\u201D`}\n        </bdi>', '        <bdi id={`${id}-name`} data-fact="" data-testid="client-name" dangerouslySetInnerHTML={{ __html: `\\u201C${view.client.name}\\u201D` }} />']], checks: ['e2e:behaviour'] },
  { name: 'name-in-the-title', property: 'The name is not in the window\'s title', edits: [[P, '  const [id] = useState(randomId)\n', "  const [id] = useState(randomId)\n  useEffect(() => { if (reading?.kind === 'request') document.title = `${reading.view.client.name} · viz` })\n"]], checks: ['e2e:behaviour'] },
  { name: 'name-from-the-address', property: 'Nothing in the address is shown', edits: [[P, 'nameParts(view.client.name)', "nameParts(new URLSearchParams(window.location.search).get('client_name') ?? view.client.name)"]], checks: ['e2e:behaviour'] },
  { name: 'half-the-facts', property: 'All of the facts or none', edits: [[M, "|| !text(returnsTo.host) || !text(returnsTo.uri) ||", '||']], checks: ['unit'] },
  { name: 'stale-unsaid', property: 'An old copy is said to be one', edits: [[P, '            {doc.stale && (', '            {false && (']], checks: ['e2e:behaviour'] },
  { name: 'host-broken-at-a-hyphen', property: 'A host is not broken inside a part', edits: [['src/connect/connect.css', '.connect-whole { display: inline-block; }', '.connect-whole { display: inline; }']], checks: ['e2e:behaviour'] },
  { name: 'short-host-broken', property: 'A host that fits a line is in one piece', edits: [[M, '  if (host.length <= LINE) return [host]\n', '']], checks: ['unit'] },
  { name: 'address-rewritten', property: 'An address is shown as it was sent', edits: [[M, '/s.exec(uri) ??', '/s.exec(URL.canParse(uri) ? new URL(uri).href : uri) ??']], checks: ['unit'] },
  { name: 'other-host-unsaid', property: 'That the access goes to another site than the publisher\'s is said', edits: [[P, '{to.otherHost && doc && (', '{false && doc && (']], checks: ['e2e:behaviour'] },
  { name: 'rule-without-who', property: 'Who gets the access stands in the rule', edits: [[P, '{view.returnsTo.loopback ? (\n                  \'a program', '{true ? (\n                  \'a program']], checks: ['e2e:behaviour'] },
  { name: 'name-believed', property: 'The name is said to be the application\'s own word', edits: [[P, 'That is what it calls itself. ', '']], checks: ['e2e:behaviour'] },
  { name: 'maker-unsaid', property: 'That the maker is unknown is said', edits: [[P, 'viz does not know who made it: any program can register under any name.', 'viz has not checked it.']], checks: ['e2e:behaviour'] },
  { name: 'publisher-believed', property: 'What a published description is worth is said', edits: [[P, '            <Said>Whoever can put files on that site could have written it.</Said>\n', '']], checks: ['e2e:behaviour'] },
  { name: 'long-name-whole', property: 'A long name is cut until it is asked for', edits: [[P, 'name.start !== null && !whole ? name.start : name.whole', 'name.whole']], checks: ['e2e:behaviour'] },
  { name: 'apply-not-explained', property: 'What acts by itself says what that means', edits: [[P, '{about && <span className="vz-help">{about}</span>}', '']], checks: ['e2e:behaviour'] },
  { name: 'every-mark-critical', property: 'A refusal\'s mark says how bad it is', edits: [[P, "mark: known?.mark ?? 'critical',", "mark: 'critical',"]], checks: ['e2e:behaviour'] },
  // What is approved.
  { name: 'limit-pressed-into', property: 'At a limit there is nothing to press that would be refused', edits: [[P, 'chosen.length === 0 || full}', 'chosen.length === 0}']], checks: ['e2e:behaviour'] },
  { name: 'late-answer-signs-in', property: 'An answer about a key that was put aside signs nobody in', edits: [[P, '                          asked.current++\n                          forget()\n                          setChecking(null)\n', '                          forget()\n                          setChecking(null)\n']], checks: ['e2e:guard'] },
  { name: 'facts-seen-once', property: 'Facts that were read again have to be seen again', edits: [[P, '    guard.current = new PressGuard()\n', '']], checks: ['e2e:facts'] },
  { name: 'no-wait-as-the-tab-is-shown', property: 'A press as the tab is shown again approves nothing', edits: [[P, "    document.addEventListener('visibilitychange', visible)\n", '']], checks: ['e2e:guard'] },
  { name: 'a-sliver-is-seen', property: 'On screen means most of it', edits: [[P, '{ threshold: 0.6 }', '{ threshold: 0 }']], checks: ['e2e:facts'] },
  { name: 'kept-answer', property: 'The facts are asked for afresh', edits: [[A, "cache: 'no-store', ", '']], checks: ['e2e:guard'] },
  { name: 'answer-from-elsewhere', property: 'The question about a request is not redirected', edits: [[A, "redirect: 'error', ", '']], checks: ['e2e:guard'] },
  { name: 'website-opened-by-decline', property: 'Decline opens no website', edits: [[P, 'if (view.returnsTo.loopback) return leave(', 'if (true) return leave(']], checks: ['e2e:behaviour'] },
  { name: 'told-by-a-double-click', property: 'The second press of a double click on Decline tells no website', edits: [[P, 'onClick={() => counts() && leave(\'told\', view.returnsTo, ', 'onClick={() => leave(\'told\', view.returnsTo, ']], checks: ['e2e:behaviour'] },
  { name: 'approves-what-was-unticked', property: 'What is unticked is not approved', edits: [[P, 'await approve(key.current, view.request, chosen, ', 'await approve(key.current, view.request, view.scopes, ']], checks: ['e2e:behaviour'] },
  { name: 'withheld-offered', property: 'What the key does not hold cannot be ticked', edits: [[M, 'held: !withheld.includes(scope)', 'held: true']], checks: ['unit'] },
  { name: 'earlier-ticked-for-them', property: 'Ending an earlier connection is the person\'s choice', edits: [[P, '      setApprover(out.approver)\n      setEndEarlier(false)\n', '      setApprover(out.approver)\n      setEndEarlier(true)\n']], checks: ['e2e:behaviour'] },
  { name: 'earlier-ended-unasked', property: 'What is not ticked does not end', edits: [[P, 'endEarlier ? approver.earlier.map((e) => e.grant) : []', 'approver.earlier.map((e) => e.grant)']], checks: ['e2e:behaviour'] },
  { name: 'earlier-choice-outlives-the-key', property: 'The choice is about the key that was signed in with', edits: [[P, '      setApprover(out.approver)\n      setEndEarlier(false)\n', '      setApprover(out.approver)\n']], checks: ['e2e:behaviour'] },
  { name: 'earlier-some-left', property: 'All that were shown end, or none', edits: [[P, 'endEarlier ? approver.earlier.map((e) => e.grant) : []', 'endEarlier ? approver.earlier.slice(0, 1).map((e) => e.grant) : []']], checks: ['e2e:behaviour'] },
  { name: 'old-page-approves', property: 'A page past its time offers nothing', edits: [[P, "    const t = setTimeout(() => setLate(true), Math.max(0, ms))\n    return () => clearTimeout(t)\n", '    return\n']], checks: ['e2e:behaviour'] },
  { name: 'old-page-from-memory', property: 'A page brought back by Back is loaded afresh', edits: [[P, '      if (e.persisted) window.location.reload()\n', '      void e\n']], checks: ['e2e:behaviour'] },
  { name: 'lost-said-refused', property: 'A lost answer is not said to be a refusal', edits: [[M, "{ kind: 'over', refusal } : { kind: 'lost' }", "{ kind: 'over', refusal } : { kind: 'refused', refusal: { status: 0, code: 'none', detail: 'Nothing was approved.', fix: '' } }"]], checks: ['unit', 'e2e:behaviour'] },
  { name: 'lost-said-unstored', property: 'With no answer the page does not say that nothing was stored', edits: [[P, '      setUnanswered(true)\n', '']], checks: ['e2e:behaviour'] },
  // While it waits.
  { name: 'scopes-unguarded', property: 'A second press on Sign in changes no permission', edits: [[P, 'if (approving || !counts()) return\n                          const on', 'if (approving) return\n                          const on']], checks: ['e2e:guard'] },
  { name: 'key-check-unsaid', property: 'That a key is being checked is said', edits: [[P, "over={checking === 'typed' && waited !== null && ", 'over={false && waited !== null && ']], checks: ['e2e:waits'] },
  { name: 'approval-unsaid', property: 'That an approval is on its way is said', edits: [[P, '                      sending ? (\n', '                      false ? (\n']], checks: ['e2e:waits'] },
  { name: 'decline-during-an-approval', property: 'Decline is not offered while an approval is on its way', edits: [[P, 'disabled={sending} ', '']], checks: ['e2e:waits'] },
  { name: 'nothing-allowed-while-approving', property: 'While an approval is on its way no line says that nothing is allowed', edits: [[P, "                {approving ? (\n                  'Closing", "                {false ? (\n                  'Closing"]], checks: ['e2e:waits'] },
  { name: 'stop-takes-the-key', property: 'A second press on Stop waiting takes no key away', edits: [[P, '    // A second press here would land on "Use another key".\n    guard.current.asks(performance.now())\n', '']], checks: ['e2e:waits'] },
  { name: 'stopped-said-refused', property: 'Stopping is not said to have stopped the approval', edits: [[P, "${stopped ? 'You stopped waiting' : 'viz did not answer'}, so the approval may or may not have gone through.", 'Nothing was approved.']], checks: ['e2e:waits'] },
  { name: 'uncounted-said-unapproved', property: 'After an approval without an answer, a press that does not count is not said to have approved nothing', edits: [[P, 'message: (unanswered ? NOT_COUNTED_UNANSWERED : NOT_COUNTED)[why]', 'message: NOT_COUNTED[why]']], checks: ['e2e:waits'] },
  { name: 'dead-key-said-unapproved', property: 'Nor is a key that stopped working', edits: [[P, "${unanswered ? '' : ', and nothing was approved'}", ', and nothing was approved']], checks: ['e2e:waits'] },
  { name: 'unchecked-key-said-unapproved', property: 'Nor a key that could not be checked', edits: [[P, "{!unanswered && ' Nothing was approved.'}", "{' Nothing was approved.'}"]], checks: ['e2e:waits'] },
  { name: 'ending-said-unallowed', property: 'Nor a request or a page that is over', edits: [[P, "const nothing = unanswered ? ENDS_BY_ITSELF : 'Nothing was allowed.'", "const nothing = 'Nothing was allowed.'"]], checks: ['e2e:waits'] },
  { name: 'nothing-allowed-at-first', property: 'Nor in the moment before the wait is said', edits: [[P, "                {approving ? (\n                  'Closing", "                {sending ? (\n                  'Closing"]], checks: ['e2e:waits'] },
  { name: 'too-old-over-an-approval', property: 'The end of the hour does not hide the answer to an approval that is on its way', edits: [[P, "(late && !approving ? 'expired' : null)", "(late ? 'expired' : null)"]], checks: ['e2e:waits'] },
  { name: 'sent-not-kept', property: 'The page loaded again knows of an approval without an answer', edits: [[P, '    await keepSent(search)\n', '']], checks: ['e2e:waits'] },
  { name: 'sent-not-read', property: 'The same', edits: [[P, '    if (sent) setUnanswered(true)\n', '']], checks: ['e2e:waits'] },
  { name: 'sent-of-any-request', property: 'It knows of it for that request only', edits: [[K, 'return sent !== null && sent === (await hash(search))', 'return sent !== null']], checks: ['unit', 'e2e:waits'] },
  { name: 'sent-in-words', property: 'The tab keeps nothing of the request', edits: [[K, 'sessionStorage.setItem(SENT, await hash(search))', 'sessionStorage.setItem(SENT, search)'], [K, 'sent === (await hash(search))', 'sent === search']], checks: ['unit', 'e2e:waits'] },
  { name: 'sent-although-answered', property: 'An approval with an answer leaves nothing behind', edits: [[P, "    if (out.kind === 'approved' || (out.kind !== 'lost' && !unanswered)) dropSent()\n", '']], checks: ['e2e:waits'] },
  { name: 'refusal-claims', property: 'Nor does a refusal of the same request say so, when it comes after an approval without an answer', edits: [[P, "unanswered ? withoutClaim(known?.text ?? '') : (known?.text ?? 'Nothing was allowed.')", "known?.text ?? 'Nothing was allowed.'"]], checks: ['e2e:waits'] },
  { name: 'unread-told-to-repeat', property: 'Nor is the person told to press again before who asks has been on screen', edits: [[P, "  unread: 'That press did not count: who is asking and where the access goes have not been on this screen yet. Scroll up and read them first.',\n", '  unread: AGAIN,\n']], checks: ['e2e:facts'] },
  { name: 'stopped-marked-failed', property: 'What the person did is not marked as a failure', edits: [[P, "tone: stopped ? 'warn' : 'critical'", "tone: 'critical'"]], checks: ['e2e:waits'] },
  { name: 'waits-run-together', property: 'Each wait is counted from its own start', edits: [[P, 'return is !== null && is.what === what ? is.ms : null', 'return what === null ? null : (is?.ms ?? null)'], [P, '    setIs(null)\n    if (what === null) return\n', '    if (what === null) return\n']], checks: ['e2e:waits'] },
  { name: 'decline-fades', property: 'The answer that refuses is as easy to find as the one that agrees', edits: [['src/connect/connect.css', '.connect .connect-answers > .vz-button:not([data-tone], :disabled) { border-color: var(--rule-control); }\n', '']], checks: ['e2e:behaviour'] },
  { name: 'line-moves-the-page', property: 'Nothing moves as the waiting line comes', edits: [['src/connect/connect.css', '.connect-strip > * { grid-area: 1 / 1; min-width: 0; }', '.connect-strip > * { min-width: 0; }']], checks: ['e2e:waits'] },
  { name: 'numbers-as-prose', property: 'A number in a sentence is a quantity', edits: [[P, '          <span className="vz-qty" key={i}>\n            {p.qty}', '          <span key={i}>\n            {p.qty}']], checks: ['e2e:waits'] },
  { name: 'long-tenant-cut', property: 'A long tenant is read whole on a phone', edits: [['src/connect/connect.css', '  .vz-nav > span.vz-nav-end.connect-tenant { flex: 1; white-space: normal; min-width: 0; justify-content: flex-end; text-align: end; overflow-wrap: anywhere; }', '']], checks: ['e2e:waits'] },
  // How it is served.
  { name: 'framed', property: 'No other page can frame it', edits: [['serve.json', "; frame-ancestors 'none'", ''], ['serve.json', '      "X-Frame-Options": "DENY",\n', '']], checks: ['e2e:behaviour'] },
  { name: 'referrer-sent', property: 'The application is told no address of viz\'s', edits: [['serve.json', '"Referrer-Policy": "no-referrer"', '"Referrer-Policy": "unsafe-url"']], checks: ['e2e:behaviour'] },
  { name: 'opener-cut-off', property: 'A web page keeps hold of the window it opened', edits: [['serve.json', '"keepsOpener": ["/connect"]', '"keepsOpener": []']], checks: ['e2e:behaviour'] },
]

const sh = (cmd, args, env = {}) => spawnSync(cmd, args, { cwd: APP, encoding: 'utf8', maxBuffer: 64 << 20, env: { ...process.env, ...env } })
let runs = 0

function copy() {
  fs.rmSync(APP, { recursive: true, force: true })
  fs.mkdirSync(APP, { recursive: true })
  for (const entry of fs.readdirSync(SRC)) {
    if (['node_modules', 'dist', 'screenshots', 'reviews'].includes(entry) || entry.startsWith('.vitest')) continue
    fs.cpSync(path.join(SRC, entry), path.join(APP, entry), { recursive: true, filter: (p) => !p.includes(`${path.sep}measurements${path.sep}`) && !p.includes(`${path.sep}.wrangler`) })
  }
  fs.symlinkSync(fs.realpathSync(path.join(SRC, 'node_modules')), path.join(APP, 'node_modules'))
  for (const sib of ['design-system', 'dashboard', 'deploy', 'contracts']) {
    const at = path.join(DIR, sib)
    if (!fs.existsSync(at)) fs.symlinkSync(path.resolve(SRC, '..', sib), at)
  }
}

function runChecks(m) {
  const out = []
  let built = false
  for (const c of m.checks) {
    const [kind, what] = c.split(':')
    let r
    if (kind === 'unit') r = sh('npx', ['vitest', 'run', '--maxWorkers=2', '--fsModuleCachePath', path.join(DIR, `vitest-cache-${process.pid}-${++runs}`), 'src/connect'])
    else {
      if (!built) {
        const b = sh(process.execPath, ['node_modules/vite/bin/vite.js', 'build', '--logLevel', 'error'])
        // Not a kill: a mutant that does not build proves nothing about the checks.
        if (b.status !== 0) return [{ check: 'build', broken: true, detail: (b.stdout + b.stderr).slice(-300) }]
        built = true
      }
      r = sh(process.execPath, ['e2e/connect.cjs', what], { VIZ_FIRST_FAIL: '1', ...m.env })
    }
    const text = r.stdout + r.stderr
    const names = kind === 'unit' ? [...text.matchAll(/^ (?:FAIL|×) +([^\n]+)/gm)].map((x) => x[1].trim()) : (text.match(/^FAIL .*/gm) ?? []).map((l) => l.slice(5, 165))
    out.push({ check: c, failed: r.status !== 0, detail: [...new Set(names)].slice(0, 3).join(' | ') || (r.status !== 0 ? text.trim().slice(-200) : '') })
  }
  return out
}

function main() {
  copy()
  const pick = process.argv.slice(2).filter((a) => !a.startsWith('--'))
  const unknown = pick.filter((n) => !MUTANTS.some((m) => m.name === n))
  if (unknown.length) throw new Error(`no mutant ${unknown.join(', ')}`)
  const [part, parts] = (process.argv.find((a) => a.startsWith('--part='))?.slice(7) ?? '1/1').split('/').map(Number)
  const list = MUTANTS.filter((m, i) => (pick.length === 0 || pick.includes(m.name)) && i % parts === part - 1)
  const lines = [`mutants of the approval page, ${new Date().toISOString()}`]
  if (!CHECK_ONLY) {
    const plain = runChecks({ checks: ['unit', 'e2e:behaviour', 'e2e:waits', 'e2e:guard', 'e2e:facts'] })
    if (plain.some((r) => r.failed || r.broken)) {
      console.error(`the unmutated tests fail, so a mutant would prove nothing: ${JSON.stringify(plain.filter((r) => r.failed || r.broken)).slice(0, 2000)}`)
      process.exit(2)
    }
    lines.push('unmutated: unit, e2e:behaviour, e2e:waits, e2e:guard and e2e:facts pass')
    console.log(lines.at(-1))
  }
  let killed = 0
  for (const m of list) {
    const originals = new Map()
    let applied = true
    for (const [rel, from, to] of m.edits) {
      const file = path.join(APP, rel)
      if (!originals.has(file)) originals.set(file, fs.readFileSync(file, 'utf8'))
      const cur = fs.readFileSync(file, 'utf8')
      const n = cur.split(from).length - 1
      if (n !== 1) { applied = false; lines.push(`${m.name}: NOT APPLIED (an edit's text occurs ${n} times in ${rel})`); break }
      fs.writeFileSync(file, cur.replace(from, () => to))
    }
    let res = []
    try {
      if (applied) res = runChecks(m)
    } finally {
      for (const [file, text] of originals) fs.writeFileSync(file, text)
    }
    if (applied) {
      const by = res.filter((r) => r.failed)
      if (by.length) killed++
      const verdict = res.some((r) => r.broken) ? 'DOES NOT BUILD' : by.length ? 'KILLED' : 'SURVIVED'
      lines.push(`${m.name} [${m.property}]: ${verdict}; ${res.map((r) => `${r.check} ${r.failed ? 'failed' : r.broken ? 'broken' : 'passed'}${r.detail ? ` (${r.detail})` : ''}`).join('; ')}`)
    }
    console.log(lines.at(-1))
  }
  lines.push(`${killed} of ${list.length} killed`)
  console.log(lines.at(-1))
  const result = process.env.VIZ_MUTANT_RESULT ?? (pick.length === 0 && parts === 1 ? path.join(SRC, 'e2e/measurements/mutants-connect.txt') : null)
  if (result) {
    fs.mkdirSync(path.dirname(result), { recursive: true })
    fs.writeFileSync(result, lines.join('\n') + '\n')
  }
  process.exit(killed === list.length ? 0 : 1)
}

if (CHECK_ONLY) require('../../deploy/ci/mutants-check.cjs')(SRC, MUTANTS)
main()
