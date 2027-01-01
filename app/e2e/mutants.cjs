/* eslint-disable */
// "Tests must have teeth" (AGENTS.md, Evidence): break one property at a time in the source,
// run the checks, and record which fail. A mutant that no check catches is reported as
// SURVIVED.
//
// Mutants are applied to a COPY of the app, never in place in the shared tree: the app's
// source, mock, e2e and configuration are copied to VIZ_MUTANT_DIR (which must be given: a
// directory in the session's scratch area), node_modules and its siblings are linked, every
// mutant is applied, checked and undone there, and only the result file is written back to
// e2e/measurements/mutants-v9.txt.
//
//   VIZ_MUTANT_DIR=<scratch dir> node e2e/mutants.cjs            every mutant of the move to design system v9
//   VIZ_MUTANT_DIR=<scratch dir> ONLY=<part of a name> node e2e/mutants.cjs   some, and no result file
//   SET=review2 ...   the fixes for the second design review instead (results in mutants-review2.txt)
//   PART=unit | PART=e2e   the mutants that only unit tests are asked to catch, or the others; results in mutants-v9-<part>.txt
//   node e2e/mutants.cjs --check   runs nothing: every mutant of both sets still applies to the source (deploy/ci/mutants-check.cjs)
//
// A mutant names the checks that must catch it: `unit` (vitest, the whole suite) or sections
// of e2e/app.cjs (the copy is then built and only those sections run), or `prod` (e2e/prod.cjs).
// Earlier sets (the restyle, the review fixes, the real API) broke code that this change
// replaced; their results stay in e2e/measurements/mutants{,-fixes,-real}.txt.
const fs = require('node:fs')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const SOURCE = path.resolve(__dirname, '..')
const CHECK = process.argv.includes('--check')
if (!CHECK && !process.env.VIZ_MUTANT_DIR) {
  console.error('VIZ_MUTANT_DIR is required: mutants are applied to a copy outside the shared tree')
  process.exit(2)
}
const ROOT = path.join(path.resolve(process.env.VIZ_MUTANT_DIR || path.parse(SOURCE).root), 'app')
if (ROOT.startsWith(path.resolve(SOURCE, '..') + path.sep)) {
  console.error('VIZ_MUTANT_DIR is inside the repository: refusing')
  process.exit(2)
}
function makeCopy() {
  fs.rmSync(ROOT, { recursive: true, force: true })
  fs.mkdirSync(ROOT, { recursive: true })
  for (const f of ['src', 'mock', 'e2e', 'public', 'scripts', 'index.html', 'package.json', 'tsconfig.json', 'vite.config.ts', 'serve.json']) fs.cpSync(path.join(SOURCE, f), path.join(ROOT, f), { recursive: true })
  fs.symlinkSync(path.join(SOURCE, 'node_modules'), path.join(ROOT, 'node_modules'))
  // What the app and its unit tests read from beside it: the design system's build, the dashboard model's source, the contracts, the ruler's OpenAPI.
  for (const sibling of ['design-system', 'dashboard', 'contracts', 'ruler']) {
    const link = path.join(ROOT, '..', sibling)
    if (!fs.existsSync(link)) fs.symlinkSync(path.resolve(SOURCE, '..', sibling), link)
  }
}

// Each mutant: [name, checks, [[file, from, to], ...]]
const m = (name, checks, file, from, to) => [name, checks, [[file, from, to]]]
const U = ['unit']
const LIST = [
  // ---- who gets in (shell/session.tsx)
  m('session: a 401 for a tab with no key is reported as a refused key', U, 'src/shell/session.tsx', "return { status: 'out', reason: hasKey ? 'refused' : 'none' }", "return { status: 'out', reason: 'refused' }"),
  m('session: when the API does not answer, a tab without a key is let in', U, 'src/shell/session.tsx', "return hasKey ? { status: 'in', identity: null, unchecked: 'no-answer' } : { status: 'out', reason: 'no-answer', ...(status === 0 ? {} : { detail: message }) }", "return { status: 'in', identity: null, unchecked: 'no-answer' }"),
  m('session: an API without a control plane (404) shows the sign-in form', U, 'src/shell/session.tsx', "if (status === 404) return { status: 'in', identity: null, unchecked: 'no-control' }", ''),
  m('sign-in: a key without the read scope is accepted', U, 'src/shell/session.tsx', 'if (outcome.identity.scopes.includes(READ_SCOPE)) return { ok: true }', 'if (outcome.identity.scopes.length >= 0) return { ok: true }'),
  m('sign-in: the admin scope counts as read', U, 'src/shell/session.tsx', 'if (outcome.identity.scopes.includes(READ_SCOPE)) return { ok: true }', "if (outcome.identity.scopes.includes(READ_SCOPE) || outcome.identity.scopes.includes('admin')) return { ok: true }"),
  m('sign-in: a refused key is reported as "could not be checked"', U, 'src/shell/session.tsx', "if (status === 401 || status === 403) {\n    return { ok: false, where: 'field',", "if (status === 401 || status === 403) {\n    return { ok: false, where: 'notice',"),
  m('sign-in: the key\'s whole text is shown as its label', U, 'src/shell/session.tsx', "return m ? `${m[1]}_…` : ''", 'return key'),
  m('whoami: the key is sent in the address', U, 'src/api/client.ts', "this.send('/api/v1/control/whoami', { method: 'GET', cache: 'no-store' }, opts)", "this.send('/api/v1/control/whoami?key=' + this.token, { method: 'GET', cache: 'no-store' }, opts)"),
  m('whoami: any 200 is trusted as an identity', U, 'src/api/client.ts', "if (!v || typeof v.tenant !== 'string' || !Array.isArray(v.scopes)) throw new PromApiError('parse', 'The answer is not an identity', res.status)", "if (!v) throw new PromApiError('parse', 'The answer is not an identity', res.status)\n    v.tenant ??= ''\n    v.scopes ??= ['read']"),
  m('mock whoami: a key without the read scope is not told who it is', U, 'mock/handler.ts', "        [opts.readlessToken, 'write-only key', ['write']],\n", ''),
  // ---- sign-in on the page
  m('sign-in: the key is kept in localStorage', ['signin'], 'src/shell/session.tsx', "if (key) sessionStorage.setItem(KEY_STORE, key)", "if (key) { sessionStorage.setItem(KEY_STORE, key); localStorage.setItem(KEY_STORE, key) }"),
  ['sign-in: the key field has a name and the form is a GET', ['signin'], [['src/shell/SignIn.tsx', 'method="post"', 'method="get"'], ['src/shell/SignIn.tsx', 'data-mono=""\n              type={show', 'data-mono=""\n              name="key"\n              type={show']]],
  m('sign-in: the token an earlier version left in localStorage stays', ['signin'], 'src/shell/session.tsx', 'localStorage.removeItem(LEGACY_STORE)', 'void LEGACY_STORE'),
  m('sign-in: Explore is shown without a key', ['signin'], 'src/shell/AppShell.tsx', "if (session.status === 'out') return <SignIn reason={session.reason} detail={session.detail} />", "if (session.status === 'out') return <>{children}</>"),
  m('sign-in: a refused key stays in the tab', ['signin'], 'src/shell/session.tsx', "      if (next.status === 'out' && asked !== '') {\n        hold('')", "      if (next.status === 'out' && asked !== '') {\n        void hold"),
  m('sign-in: Sign out leaves the key in the tab', ['signin'], 'src/shell/session.tsx', "    (reason: 'left' | 'refused' = 'left') => {\n      hold('')", "    (reason: 'left' | 'refused' = 'left') => {\n      void hold"),
  // ---- times as typed and read (lib/timeInput.ts)
  m('time: "now - 6 h" loses its unit (hours read as minutes)', U, 'src/lib/timeInput.ts', 'h: 3600, d: 86400', 'h: 60, d: 86400'),
  m('time: a day without a year is always this year', U, 'src/lib/timeInput.ts', 'if (dm[3] === undefined && msOf({ y, mo, d, ...c }, zone) > nowMs + 86_400_000 && realDay(y - 1, mo, d)) y -= 1', ''),
  m('time: a field shows a day without its year even when it is not this year\'s', U, 'src/lib/timeInput.ts', 'return `${dayText(w, yearNeeded(at, nowMs, zone) || at > nowMs + 86_400_000)} ${clockText(w)}`', 'return `${dayText(w, false)} ${clockText(w)}`'),
  m('time: a clock time is read in UTC whatever the zone', U, 'src/lib/timeInput.ts', 'const first = asUtc - zoneShiftMs(zone, asUtc)\n  return asUtc - zoneShiftMs(zone, first)', 'return asUtc'),
  m('time: 24:30 is read as a time', U, 'src/lib/timeInput.ts', 'return h < 24 && mi < 60 && s < 60 ? { h, mi, s } : null', 'return h < 25 && mi < 60 && s < 60 ? { h, mi, s } : null'),
  m('time: 31 Feb is read as a day', U, 'src/lib/timeInput.ts', 'if (!realDay(y, mo, d)) return null', ''),
  m('time: the zone is not stated', U, 'src/lib/timeInput.ts', 'return { text: `${text}, ${zoneName(zone, endSec * 1000)}`, startSec, endSec }', 'return { text, startSec, endSec }'),
  m('time: a preset is chosen only when spelt the same ("24 h" is not "1 d")', U, 'src/explore/TimeRangeField.tsx', "return a.startsWith('now-') && b.startsWith('now-') && parseDuration(a.slice(4)) === parseDuration(b.slice(4))", 'return false'),
  m('time: the chart reads UTC in every zone', ['zone'], 'src/charts/Chart.tsx', "zone: 'local',", "zone: 'UTC',"),
  // ---- the result as the chart takes it (charts/spec.ts); what the chart writes of it is held by the design system's own mutants
  m('chart: a gap is 0, not a break in the line', ['unit', 'chart'], 'src/lib/series.ts', 'const values = new Float64Array(n).fill(NaN)', 'const values = new Float64Array(n)'),
  m('chart: a window starts a thousand times too early (seconds taken for milliseconds)', U, 'src/charts/spec.ts', 't0: Math.round(start * 1000)', 't0: Math.round(start)'),
  m('chart: a ratio is drawn as a fraction under a % sign', U, 'src/charts/spec.ts', "percentunit: 'ratio'", "percentunit: '%'"),
  m('chart: bytes per second have no KiB', U, 'src/charts/spec.ts', "'bytes/s': 'B/s'", "'bytes/s': 'bytes/s'"),
  m('chart: a last value that is NaN reads as the number before it', U, 'src/charts/spec.ts', '...(s.nan === undefined ? {} : { last: NaN })', '...{}'),
  m('chart: a series with no labels has no name', ['unit', 'chart'], 'src/charts/spec.ts', 'return { query }', 'return labels'),
  m('table: figures in the raw unit, not the chart\'s', U, 'src/charts/spec.ts', 'return figuresIn(spec.scale?.unit ?? scaleOf(facts), facts.whole)', 'return figuresIn({ ...(spec.scale?.unit ?? scaleOf(facts)), div: 1 }, facts.whole)'),
  m('table: figures in the unit the result alone would have, not the one its chart was given', U, 'src/charts/spec.ts', 'spec.scale?.unit ?? scaleOf(facts)', 'scaleOf(facts)'),
  // ---- old data keeps its own labels (B1), and the chart's states
  m('B1: the panel names the query that is waiting, not the one drawn', ['b1'], 'src/lib/describe.ts', 'q: request.q,', 'q: current.q,'),
  m('B1: the head does not say "Showing the previous query"', ['unit', 'b1'], 'src/lib/describe.ts', "staleText: stale === 'query' ? 'Showing the previous query'", "staleText: stale === 'query' ? null"),
  m('B1: after an error nothing of the result that was drawn is kept', ['b1'], 'src/explore/ExplorePage.tsx', '(query.data ?? (query.isError ? lastResult.current : undefined))', '(query.data ?? undefined)'),
  m('B1: the chart is not told of the error (the plot stays as if current)', ['b1'], 'src/explore/ExplorePage.tsx', "error={view === 'chart' ? chartError : null}", 'error={null}'),
  m('nothing reserved for the query line: the chart moves when a result lands', ['shift'], 'src/explore/ExplorePage.tsx', '<p className="vz-panel-desc result-query is-reserved" aria-hidden="true">\n              <span className="vz-code">{\'\\u00a0\'}</span>\n            </p>', '<></>'),
  m('the chart\'s height is not remembered for the next load', ['shift'], 'src/charts/Chart.tsx', "sessionStorage.setItem(RESERVE + view, JSON.stringify({ rows, notes }))", 'void rows'),
  m('"Query the chart\'s range" is always offered', ['zoom'], 'src/explore/TimeRangeField.tsx', "className={shown ? 'vz-button' : 'vz-button is-reserved'}", "className=\"vz-button\""),
  m('a zoom on the chart is not noticed', ['zoom'], 'src/charts/Chart.tsx', 'onRange: (r) => onRange.current?.(r && { fromMs: r.from, toMs: r.to }),', ''),
  m('the table\'s caption says "highest value first" whatever the order', U, 'src/explore/ResultTable.tsx', "if (sort.key === VALUE) return sort.dir === -1 ? 'highest value first' : 'lowest value first'", "if (sort.key === VALUE) return 'highest value first'"),
  m('the table puts series with no value first', U, 'src/explore/ResultTable.tsx', 'return Number(Number.isNaN(x)) - Number(Number.isNaN(y))', 'return Number(Number.isNaN(y)) - Number(Number.isNaN(x))'),
  // ---- waiting, touch, keyboard
  m('the waiting line is shown after 100 ms', ['waiting'], 'src/explore/waiting.tsx', 'showAfter: 400,', 'showAfter: 100,'),
  m('the waiting line stays for a frame over the answer', ['waiting'], 'src/explore/waiting.tsx', '  if (!active && shown) setShown(false)\n  return { shown: active && shown, elapsedMs }', '  useEffect(() => { if (!active && shown) { const t = setTimeout(() => setShown(false), 50); return () => clearTimeout(t) } }, [active, shown])\n  return { shown, elapsedMs }'),
  m('a second press while the query runs sends it again', ['waiting'], 'src/explore/ExplorePage.tsx', 'if (loadingRef.current && next === committedRef.current.trim()) return', 'if (false) return'),
  m('Cancel does not abort the request', ['waiting'], 'src/explore/ExplorePage.tsx', 'void queryClient.cancelQueries({ queryKey: keyRef.current })', 'void 0'),
  m('B2: the editor keeps its own type size in the touch-height well', ['touch'], 'src/editor/PromqlEditor.tsx', "'.cm-content': { padding: '0', caretColor: 'var(--ink)', font: 'inherit' },", "'.cm-content': { padding: '0', caretColor: 'var(--ink)', font: 'var(--text-code)' },"),
  m('a literal colour in the app\'s CSS', ['colour'], 'src/app.css', '.palette-none { padding: var(--space-2); color: var(--ink-secondary); }', '.palette-none { padding: var(--space-2); color: var(--ink-secondary); }\n.vz-page-title { color: #333333; }'),
  m('a second blue button in Explore (Show earlier)', ['colour'], 'src/explore/TimeRangeField.tsx', '<button className="vz-button" data-size="sm" onClick={() => shift(-1)}', '<button className="vz-button" data-size="sm" data-tone="blue" onClick={() => shift(-1)}'),
  m('no focus ring on the query editor', ['keyboard'], 'src/app.css', '.query-well:focus-within { outline: var(--stroke) solid var(--focus); outline-offset: var(--stroke); }', ''),
  m('the palette\'s field has no visible label', ['keyboard'], 'src/shell/CommandPalette.tsx', '<span className="vz-label">Command</span>', '<span className="vz-label vz-sr">Command</span>'),
  m('a page in which something throws is left empty', ['flow'], 'src/shell/ErrorBoundary.tsx', 'return this.state.error ? this.props.fallback(this.state.error) : this.props.children', 'return this.state.error ? null : this.props.children'),
  m('an empty page box stands while the API is asked who the key is (the banner then moves it)', ['shift'], 'src/shell/AppShell.tsx', 'if (!wait.shown) return null', 'if (!wait.shown) return <div className="vz-page" />'),
  m('the address is written with the router\'s default: the page goes to the top after a change of form', ['shift'], 'src/explore/ExplorePage.tsx', 'replace, resetScroll: false }),', 'replace }),'),
  m('the table prepared for an earlier result is shown for a later one', ['flow'], 'src/explore/ExplorePage.tsx', 'if (have && have.aligned === a && have.chart === c) return have.table', 'if (have) return have.table'),
  // ---- the platform review's findings (ONLY=platform:)
  m('platform: APP-F6: Run with a changed query while another runs is dropped', ['found'], 'src/explore/ExplorePage.tsx', 'if (loadingRef.current && next === committedRef.current.trim()) return', 'if (loadingRef.current) return'),
  m('platform: APP-F7: an editor whose file does not load is not said', ['found'], 'src/explore/ExplorePage.tsx', '<Boundary fallback={() => asText} onError={setLost}>', '<Boundary fallback={() => asText}>'),
  m('platform: APP-F8: a range that ends before it starts is an empty page', ['found'], 'src/explore/ExplorePage.tsx', 'const emptyRange = q !== \'\' && ', 'const emptyRange = false && '),
  m('platform: APP-F9: a key with a character no key has is sent', ['unit', 'signin'], 'src/shell/session.tsx', '/[^\\x21-\\x7e]/.test(typed)', '/^$/.test(typed)'),
  m('platform: APP-F12: the table reads NaN as the value before it', ['unit', 'found'], 'src/lib/series.ts', '  if (s.nan !== undefined) return { last: NaN, lastAt: s.nan }\n', ''),
  m('platform: APP-F14: an answer about the old key signs the tab in again', ['signin'], 'src/shell/session.tsx', 'if (held.current !== asked) return', 'if (held.current === null) return'),
  m('platform: APP-F15: a sign-in waits for an answer for ever', ['signin'], 'src/shell/session.tsx', 'const WHOAMI_FOR_MS = 15_000', 'const WHOAMI_FOR_MS = 15_000_000'),
  m('platform: code defect 3, an exact answer is called old because its step was written another way', ['unit', 'found'], 'src/lib/describe.ts', ' || sameWindow(result.window, window)', ''),
  m('platform: APP-F21: a range that ends now ends at the device\'s now, however wrong that is', ['unit', 'found'], 'src/lib/clock.ts', 'recording()?.frozenAt ?? Date.now() + deviceSkew()', 'recording()?.frozenAt ?? Date.now()'),
  m('platform: APP-F21: a reload asks by the device\'s clock again', ['unit', 'found'], 'src/lib/deviceClock.ts', 'let known = read()', 'let known: Bounds | null = null'),
  m('platform: APP-F21: what was asked before the clock was set is not asked again', ['found'], 'src/lib/deviceClock.ts', '    latest.current()\n', ''),
  m('platform: APP-F21: a device that may be right is corrected', ['unit'], 'src/lib/deviceClock.ts', 'b === null || (b.low <= 0 && b.high >= 0)', 'b === null'),
  m('platform: APP-F21: a chart takes the device\'s day for today', ['unit'], 'src/lib/clock.ts', 'export const readerNow = (): number => Date.now() + deviceSkew()', 'export const readerNow = (): number => Date.now()'),
  m('platform: the time of a dashboard\'s figures is that of its first panel', ['unit'], 'src/dashboards/store.ts', 'return Math.max(0, ...[...this.states.values()].map((s) => s.result?.receivedAt ?? 0))', 'return [...this.states.values()][0]?.result?.receivedAt ?? 0'),
  m('platform: a request with a time limit forgets what else its caller asked for', ['unit'], 'src/api/client.ts', 'work({ ...opts, signal })', 'work({ signal })'),
  m('platform: APP-F21: nobody is told that the device is wrong', ['found'], 'src/shell/ClockBanner.tsx', 'if (off < SAY_FROM_MS) return null', 'return null'),
  m('platform: APP-F26: a range preset asks the query before the one that is typed', ['found'], 'src/explore/ExplorePage.tsx', 'setSearch({ from, to, q: typed() })', 'setSearch({ from, to })'),
  m('platform: APP-F26: a step asks the query before the one that is typed', ['found'], 'src/explore/ExplorePage.tsx', 'setSearch({ step, q: typed() })', 'setSearch({ step })'),
  m('platform: APP-F26: a typed query is lost with a reload', ['found'], 'src/explore/ExplorePage.tsx', "window.addEventListener('pagehide', keep)", "window.addEventListener('no-such-event', keep)"),
  m('platform: APP-F26: a typed query outlives the sign-out', ['signin'], 'src/shell/session.tsx', "    if (next === '') forgetDraft()\n", ''),
  // ---- what the gateway serves
  m('serve.json: /settings is not a document (a reload there would be a 404)', U, 'serve.json', '"documents": ["/", "/explore", "/dashboards", "/monitors", "/help", "/settings", "/connect"]', '"documents": ["/", "/explore", "/dashboards", "/monitors", "/help", "/connect"]'),
  m('serve.json: the policy allows inline scripts', U, 'serve.json', "script-src 'self';", "script-src 'self' 'unsafe-inline';"),
  m('the theme is applied by an inline script', ['prod'], 'vite.config.ts', "return [{ tag: 'script', attrs: { src }, injectTo: 'head-prepend' }]", "return [{ tag: 'script', children: readFileSync(file, 'utf8'), injectTo: 'head-prepend' }]"),
]

// ---- SET=review2: the fixes for the second design review (design-system/reviews/app-v9/review.md). Each mutant undoes one fix;
// the checks are sections of e2e/app.cjs, `unit`, or `dash:<section>` for a section of e2e/dashboards.cjs.
const R2 = ['review2']
const REVIEW2 = [
  m('B2: "Show 50 more" stands straight under the table again (no stack)', ['touch'], 'src/explore/ResultTable.tsx', '<div className="vz-stack">', '<div>'),
  m('B3: nothing puts a reload back where the page was', ['reload', 'dash:reload'], 'src/main.tsx', 'installScrollKeeper()\n', ''),
  m('B3: the position is put back once and not held (the router\'s reset, the browser\'s late attempt)', ['reload', 'dash:reload'], 'src/lib/scrollKeeper.ts', "  window.addEventListener('scroll', place, { passive: true })\n", ''),
  m('B3: a link opened afresh is scrolled to the position kept for that page', ['unit', 'reload'], 'src/lib/scrollKeeper.ts', "if (navigation === 'reload') return true", 'if (navigation.length > 0) return true'),
  m('B3: the position is held against the person\'s own scrolling', ['reload'], 'src/lib/scrollKeeper.ts', "for (const type of inputs) window.addEventListener(type, stop, { capture: true, passive: true })", ''),
  m('B3: the position waits for the answer instead of the reserved layout', ['reload'], 'src/lib/scrollKeeper.ts', '  sizes.observe(root)\n  sizes.observe(document.body)\n', "  window.addEventListener('load', () => setTimeout(place, 2500))\n"),
  m('M1: Explore has no "Copy link" button', R2, 'src/explore/ExplorePage.tsx', '<CopyButton text={linkText} label="Copy link" buttonRef={copyLinkRef} testId="copy-link" />', ''),
  m('M1: the copied link is the address bar\'s, which has not caught up with the form shown', R2, 'src/explore/ExplorePage.tsx', "if ((new URL(href).searchParams.get('view') ?? 'chart') === v) return href", 'if (href) return href'),
  m('m4: the palette\'s "Copy a link" copies without a word, and swallows a refusal', R2, 'src/explore/ExplorePage.tsx', 'copyLinkRef.current?.focus()\n          copyLinkRef.current?.click()', 'void navigator.clipboard?.writeText(window.location.href).catch(() => {})'),
  m('m4: the palette\'s field has the placeholder "last 24 h" again', R2, 'src/shell/CommandPalette.tsx', '          className="vz-input"', '          placeholder="last 24 h"\n          className="vz-input"'),
  m('M1: Help does not say where the palette\'s commands are', R2, 'src/shell/HelpPage.tsx', 'The command palette lists the commands of the page it is opened on.', 'The command palette lists commands.'),
  m('M2: the head, the chart\'s name and the text form leave out the day', R2, 'src/charts/Chart.tsx', 'now: readerNow,', ''),
  m('M2: the text form and the chart\'s name say nothing of a warning', R2, 'src/explore/ExplorePage.tsx', 'query: result.request.q, partial })', 'query: result.request.q })'),
  m('M2: a warning stays in the name and the text form of the next, whole answer', R2, 'src/explore/ExplorePage.tsx', 'const partial = useMemo(() => (result ? warningWords(result.warnings) : null), [result])', 'const partialSeen = useRef<string | null>(null)\n  partialSeen.current = (result ? warningWords(result.warnings) : null) ?? partialSeen.current\n  const partial = partialSeen.current'),
  m('m1: the head of an empty result leaves its range to a chart that is not there', R2, 'src/explore/ExplorePage.tsx', '{hasData ? <span data-range="" /> :', '{hasData || isEmpty ? <span data-range="" /> :'),
  m('m2: the empty Step field shows "30 s"', R2, 'src/explore/TimeRangeField.tsx', '        data-mono=""\n        value={text}\n', '        data-mono=""\n        value={text}\n        placeholder="30 s"\n'),
  m('m3: the palette\'s list is a tab stop', R2, 'src/shell/CommandPalette.tsx', 'className="palette-list" tabIndex={-1}>', 'className="palette-list">'),
  m('m10: the sign-in checkbox is labelled with a statement', R2, 'src/shell/SignIn.tsx', '            Show the key\n', '            The key is shown as typed\n'),
  m('m12: a query that finds the API unreachable raises no banner', R2, 'src/api/client.ts', "      CONNECTION.failed()\n      throw new PromApiError('network', `Cannot reach", "      throw new PromApiError('network', `Cannot reach"),
  m('m12: nothing asks the query again when the API answers', R2, 'src/lib/readAgain.ts', "if (kind === 'network' && connection.backAt > last.endedAt) return 0", "if (kind === 'network' && connection.backAt > last.endedAt) return null"),
  // The amended hit-area check of e2e/dashboards.cjs passes over the legend's "Min" head (the design system's, 43 px wide at 1500 px):
  // it must still fail on any other control under 44 px there.
  m('B2, dashboards: a panel\'s links stand in a plain list, under 44 px with a finger (the check that passes over "Min" must still fail)', ['dash:narrow'], 'src/dashboards/PanelView.tsx', '<ul className="vz-links" data-testid="panel-links">', '<ul data-testid="panel-links">'),
  m('v10: the count of loaded panels breaks over two lines as it runs on a phone', ['dash:keep'], 'src/dashboards/LoadSummary.tsx', '<span className="vz-phrase">', '<span>'),
  m('m12: a query that fails alone is asked again for ever', R2, 'src/explore/ExplorePage.tsx', '{ every: null, endedAt: query.errorUpdatedAt, error }', '{ every: 1000, endedAt: query.errorUpdatedAt, error }'),
]
if (CHECK) require('../../deploy/ci/mutants-check.cjs')(SOURCE, [...LIST, ...REVIEW2].map(([name, , edits]) => ({ name, edits })))
const SET = process.env.SET === 'review2' ? { list: REVIEW2, file: 'mutants-review2', title: 'Mutants of the fixes for the second design review (SET=review2 e2e/mutants.cjs)' } : { list: LIST, file: 'mutants-v9', title: 'Mutants of the move to design system v9 (e2e/mutants.cjs)' }

const only = process.env.ONLY
// PART=unit: the mutants only the unit tests are asked to catch (no browser); PART=e2e: the rest. Each part writes its own file.
const part = process.env.PART
const unitOnly = ([, checks]) => checks.length === 1 && checks[0] === 'unit'
const list = (only ? SET.list.filter(([name]) => name.includes(only)) : SET.list).filter((x) => (part === 'unit' ? unitOnly(x) : part === 'e2e' ? !unitOnly(x) : true))
// No colours, which vitest adds on a CI machine: the failed tests' names are read from its lines.
const run = (cmd, args, env = {}) => spawnSync(cmd, args, { cwd: ROOT, encoding: 'utf8', env: { ...process.env, NO_COLOR: '1', ...env }, maxBuffer: 64 * 1024 * 1024 })
const BASE = Number(process.env.VIZ_MUTANT_PORT || 18860)
const E2E_ENV = { VIZ_E2E_APP_PORT: String(BASE), VIZ_E2E_MOCK_PORT: String(BASE + 1), VIZ_PROD_PORT: String(BASE + 40) }

let built = false // whether dist/ is of the copy as it is now
function checksOf(checks) {
  const failed = []
  if (checks.includes('unit')) {
    const r = run(process.execPath, ['node_modules/vitest/vitest.mjs', 'run', '--maxWorkers=2', '--no-fsModuleCache'])
    for (const l of (r.stdout + r.stderr).split('\n')) { const x = /^\s*(?:×|✗|FAIL)\s+(.+?)(?:\s+\d+ms)?$/.exec(l); if (x && !/^src\/|^mock\//.test(x[1])) failed.push(`unit: ${x[1].trim().slice(0, 110)}`) }
    if (r.status !== 0 && failed.length === 0) failed.push('unit: the run failed (a type or import error)')
  }
  const dash = checks.filter((c) => c.startsWith('dash:')).map((c) => c.slice(5))
  const sections = checks.filter((c) => c !== 'unit' && c !== 'prod' && !c.startsWith('dash:'))
  if (!built && (sections.length || dash.length || checks.includes('prod'))) {
    const b = run(process.execPath, ['node_modules/vite/bin/vite.js', 'build'])
    built = b.status === 0
    if (b.status !== 0) return [...failed, `build failed: ${(b.stderr || b.stdout).split('\n').find((l) => /error/i.test(l)) || ''}`.slice(0, 160)]
  }
  if (sections.length) {
    const r = run(process.execPath, ['e2e/app.cjs'], { ...E2E_ENV, VIZ_ONLY: sections.join(',') })
    for (const l of r.stdout.split('\n')) if (l.startsWith('FAIL')) failed.push(`e2e: ${l.slice(6).split('  — ')[0].slice(0, 120)}`)
    if (r.status !== 0 && !r.stdout.includes('FAIL')) failed.push(`e2e: the run stopped (${(r.stderr.split('\n').find((l) => /Error|Timeout/.test(l)) || 'no output').slice(0, 100)})`)
  }
  if (dash.length) {
    const r = run(process.execPath, ['e2e/dashboards.cjs'], { ...E2E_ENV, VIZ_ONLY: dash.join(',') })
    for (const l of r.stdout.split('\n')) if (l.startsWith('FAIL')) failed.push(`dashboards: ${l.slice(6).split('  — ')[0].slice(0, 120)}`)
    if (r.status !== 0 && !r.stdout.includes('FAIL')) failed.push(`dashboards: the run stopped (${(r.stderr.split('\n').find((l) => /Error|Timeout/.test(l)) || 'no output').slice(0, 100)})`)
  }
  if (checks.includes('prod')) {
    const r = run(process.execPath, ['e2e/prod.cjs'], E2E_ENV)
    for (const l of r.stdout.split('\n')) if (l.startsWith('FAIL')) failed.push(`prod: ${l.slice(6).split('  — ')[0].slice(0, 120)}`)
    if (r.status !== 0 && !r.stdout.includes('FAIL')) failed.push('prod: the run stopped')
  }
  return failed
}

makeCopy()
// Every check the chosen mutants name must pass on the copy as it is, before the first of them: one that fails anyway, or cannot
// start (no Playwright, no node_modules), would "kill" every mutant.
for (const check of new Set(list.flatMap(([, checks]) => checks))) {
  const failed = checksOf([check])
  if (failed.length === 0) continue
  console.error(`the unmutated tests fail (${check}):\n  ${failed.slice(0, 8).join('\n  ')}`)
  process.exit(2)
}
const lines = []
let survived = 0
for (const [name, checks, edits] of list) {
  built = false
  const saved = new Map()
  let applied = true
  for (const [file, from, to] of edits) {
    const p = path.join(ROOT, file)
    const src = saved.get(p) ?? fs.readFileSync(p, 'utf8')
    if (!saved.has(p)) saved.set(p, src)
    const cur = fs.readFileSync(p, 'utf8')
    if (!cur.includes(from)) { applied = false; break }
    fs.writeFileSync(p, cur.replace(from, () => to))
  }
  let line
  if (!applied) line = `NOT APPLIED  ${name}  (the text to change was not found: the mutant is out of date)`
  else {
    const failed = checksOf(checks)
    if (failed.length === 0) survived++
    line = failed.length ? `KILLED    ${name}\n            checks run: ${checks.join(', ')}; caught by ${failed.length}: ${failed.slice(0, 4).join(' | ')}` : `SURVIVED  ${name}\n            checks run: ${checks.join(', ')}; none failed`
  }
  for (const [p, src] of saved) fs.writeFileSync(p, src)
  console.log(line)
  lines.push(line)
}
const summary = `${lines.filter((l) => l.startsWith('KILLED')).length} of ${list.length} killed, ${survived} survived, ${lines.filter((l) => l.startsWith('NOT APPLIED')).length} not applied`
console.log('\n' + summary)
if (!only) fs.writeFileSync(path.join(SOURCE, 'e2e', 'measurements', `${SET.file}${part ? `-${part}` : ''}.txt`), `${SET.title}, applied to a copy in the session's scratch area.\n${new Date().toISOString()}\n\n${lines.join('\n')}\n\n${summary}\n`)
process.exit(lines.length && lines.every((l) => l.startsWith('KILLED')) ? 0 : 1)
