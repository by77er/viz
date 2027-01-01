/* eslint-disable */
// "Tests must have teeth" (AGENTS.md, Evidence) for the dashboards views: break one safety
// property at a time in the source, run the checks, and record which fail. A mutant that no
// check catches is reported as SURVIVED.
//
// Mutants are applied to a COPY of the app, never in place in the shared tree: the app's
// source, mock, e2e and configuration are copied to VIZ_MUTANT_DIR (which must be given: a
// directory in the session's scratch area), node_modules, design-system, dashboard and contracts are
// linked, every mutant is applied, checked and undone there, and only the result file is
// written back to e2e/measurements/mutants-dashboards.txt.
//
//   VIZ_MUTANT_DIR=<scratch dir> node e2e/mutants-dashboards.cjs
//   VIZ_MUTANT_DIR=<scratch dir> ONLY=<part of a name> node e2e/mutants-dashboards.cjs   some, and no result file
//   PART=unit   only the unit run of every mutant (no browser)
//   node e2e/mutants-dashboards.cjs --check   runs nothing: every mutant still applies to the source (deploy/ci/mutants-check.cjs)
//
// A mutant names the checks that must catch it: `unit` (vitest, the whole suite), sections of
// e2e/dashboards.cjs (the copy is then built and only those sections run), or `prod`.
// The properties: [key] the API key is in no URL and in no storage beyond sessionStorage's
// viz.key; [six] at most six requests in flight; [superseded] a superseded answer is not
// painted, and its requests are cancelled; [isolated] one panel's failure touches no other;
// [kind] a kind the app does not draw is not drawn as something else.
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
  for (const sibling of ['design-system', 'dashboard', 'contracts', 'ruler']) {
    const link = path.join(ROOT, '..', sibling)
    if (!fs.existsSync(link)) fs.symlinkSync(path.resolve(SOURCE, '..', sibling), link)
  }
}

// Each mutant: [name, checks, file, from, to]
const U = ['unit']
const LIST = [
  // ---- [key]
  ['[key] the key is sent in the address of the dashboards list', ['unit', 'key'], 'src/api/client.ts', "if (params.limit !== undefined) qs.set('limit', String(params.limit))", "if (params.limit !== undefined) qs.set('limit', String(params.limit))\n    qs.set('key', this.token)"],
  ['[key] the key is sent in the address of a dashboard', ['unit', 'key'], 'src/api/client.ts', '`/api/v1/control/dashboards/${encodeURIComponent(id)}`', '`/api/v1/control/dashboards/${encodeURIComponent(id)}?token=${this.token}`'],
  ['[key] the dashboard page keeps the client, key included, in sessionStorage', ['key'], 'src/dashboards/DashboardsPage.tsx', "  const doc = useRead<DashboardDocument>({ key: ['dashboard', connectionId, id]", "  try {\n    sessionStorage.setItem('viz.dashboards.client', JSON.stringify(client))\n  } catch {}\n  const doc = useRead<DashboardDocument>({ key: ['dashboard', connectionId, id]"],
  ['[key] "Open in Explore" carries the key in its address', ['key'], 'src/dashboards/PanelView.tsx', 'search={exploreSearch(q.expr, from, to)}', "search={{ ...exploreSearch(q.expr, from, to), unit: sessionStorage.getItem('viz.key') ?? 'auto' }}"],
  // ---- [six]
  ['[six] the limiter starts every request at once', ['unit', 'requests'], 'src/api/limiter.ts', 'if (this.running < this.max) start()', 'if (this.running < Infinity) start()'],
  ['[six] the limit is twelve', U, 'src/api/limiter.ts', 'export const MAX_IN_FLIGHT = 6', 'export const MAX_IN_FLIGHT = 12'],
  ['[six] a place that frees lets one too many start', U, 'src/api/limiter.ts', 'while (this.running < this.max && this.waiting.length > 0)', 'while (this.running <= this.max && this.waiting.length > 0)'],
  ['[six] the client sends its requests past the page\'s limiter (the dashboard\'s own limiter still holds its six)', U, 'src/api/client.ts', 'if (opts?.within === undefined) return REQUESTS.run(() => work(opts), opts?.signal ?? NEVER)', 'if (opts?.within === undefined) return NEVER.aborted ? REQUESTS.run(() => work(opts), NEVER) : work(opts)'],
  ['[six] the dashboard has no limiter of its own (the client\'s still holds the page\'s six)', U, 'src/dashboards/store.ts', 'readonly limiter = new Limiter()', 'readonly limiter = new Limiter(64)'],
  // ---- [superseded]
  ['[superseded] an answer for an earlier range is delivered to the panel', ['unit', 'requests'], 'src/dashboards/scheduler.ts', 'if (generation !== this.generation || load.aborted || this.newest.get(p.panel) !== p) return', 'if (false as boolean) return'],
  ['[superseded] a new range does not cancel the requests of the one before', ['unit', 'requests'], 'src/dashboards/scheduler.ts', "    this.controller?.abort()\n    const controller = new AbortController()", '    const controller = new AbortController()'],
  ['[superseded] leaving the dashboard does not cancel its requests', ['unit', 'requests'], 'src/dashboards/store.ts', '    this.loader.cancel()\n', '    void this.loader\n'],
  ['[superseded] while a new range waits, the old answer is shown as if it were current', ['unit', 'requests'], 'src/dashboards/store.ts', 'const stale = old.result && earlierIn(old.result.question, question)', 'const stale = null as ReturnType<typeof earlierIn>'],
  ['[superseded] the range in a dashboard\'s address is dropped when it is Explore\'s default', ['unit', 'requests'], 'src/lib/urlState.ts', 'const dashboard = str(search.id) !== undefined', 'const dashboard = false && str(search.id) !== undefined'],
  // ---- [isolated]
  ['[isolated] one panel\'s failure cancels the whole load', ['unit', 'panels'], 'src/dashboards/scheduler.ts', "      outcome = { status: 'error', error }", "      outcome = { status: 'error', error }\n      if (!load.aborted) this.controller?.abort()"],
  ['[isolated] one panel\'s failure takes the page down', ['panels'], 'src/dashboards/DashboardsPage.tsx', '  const loading = summary.waiting > 0', "  const loading = summary.waiting > 0\n  if (summary.failed > 0) throw new Error('a panel failed')"],
  ['[isolated] a failed panel shows nothing: no error, its place left empty', ['panels'], 'src/dashboards/PanelView.tsx', 'if (blocked) body = <PanelFailure', 'if (blocked && !blocked) body = <PanelFailure'],
  ['[isolated] a failure is recorded on every panel', ['unit', 'panels'], 'src/dashboards/store.ts', "      if (!halted && isLimited(outcome.error)) this.limited(outcome.error)\n", "      if (!halted && isLimited(outcome.error)) this.limited(outcome.error)\n      for (const other of [...this.states.keys()]) this.set(other, { ...IDLE, error: halted ? null : outcome.error, halted })\n"],
  // ---- [kind]
  ['[kind] every kind counts as drawn: a heatmap gets an empty body and no word about it', ['unit', 'panels'], 'src/dashboards/model.ts', 'export const isDrawn = (kind: string): kind is DrawnKind => (DRAWN_KINDS as readonly string[]).includes(kind)', 'export const isDrawn = (kind: string): kind is DrawnKind => kind !== undefined'],
  ['[kind] a heatmap is drawn as a line chart', ['panels'], 'src/dashboards/PanelView.tsx', "else if (!drawn) body = <NotDrawn panel={panel} digest={digest} result={result} now={now} level={level} agent={agent} />", "else if (panel.kind === 'heatmap') body = <ChartBody id={id} result={result} panel={panel} colours={colours} />\n  else if (!drawn) body = <NotDrawn panel={panel} digest={digest} result={result} now={now} level={level} agent={agent} />"],
  ['[kind] a spec is drawn without the model\'s validation', ['unit', 'dashboard'], 'src/dashboards/model.ts', 'return v.ok ? { ok: true, spec: raw as Dashboard } : { ok: false, errors: v.errors }', 'return v.ok || raw ? { ok: true, spec: raw as Dashboard } : { ok: false, errors: v.errors }'],
  ['[kind] a panel that is not drawn does not say so', ['panels'], 'src/dashboards/PanelView.tsx', "This panel is a {kind}, a kind this app does not draw yet. ", ''],
  // ---- the third design review (SET=rereview): D-B1, D-M1, D-M2, D-B2 and the minors
  ['[agent] the dashboard\'s provenance line is not shown', ['variables'], 'src/dashboards/DashboardsPage.tsx', '{agent && <AgentBy name={agent} what="dashboard" />}', '{false && <AgentBy name={agent} what="dashboard" />}', 'rereview'],
  ['[agent] the head of an agent\'s dashboard has no rule', ['variables'], 'src/dashboards/DashboardsPage.tsx', "<div className={agent ? 'vz-agent' : undefined} data-testid=\"dashboard-words\">", '<div data-testid="dashboard-words">', 'rereview'],
  ['[agent] a panel\'s explanation an agent wrote reads as a person\'s', ['variables'], 'src/dashboards/PanelView.tsx', '<p className="vz-panel-desc vz-agent" data-testid="panel-desc">\n            Agent: {panel.description} Not verified.', '<p className="vz-panel-desc" data-testid="panel-desc">\n            {panel.description}', 'rereview'],
  ['[agent] a panel title an agent wrote has no rule', ['variables'], 'src/dashboards/PanelView.tsx', "className={agent ? 'vz-panel-title vz-agent' : 'vz-panel-title'}", 'className="vz-panel-title"', 'rereview'],
  ['[agent] the thresholds behind a status are not said to be the agent\'s', ['variables'], 'src/dashboards/PanelView.tsx', "{agent ? `Agent's thresholds: ${limits}. Not verified.` : `Thresholds: ${limits}.`}", '{`Thresholds: ${limits}.`}', 'rereview'],
  ['[agent] the list\'s Intent cell shows an agent\'s intent unmarked', ['list'], 'src/dashboards/DashboardsListPage.tsx', '{agent ? (\n          <div className="vz-agent">', '{false ? (\n          <div className="vz-agent">', 'rereview'],
  ['[agent] a person\'s dashboard is marked as an agent\'s', ['dashboard'], 'src/dashboards/DashboardsListPage.tsx', "return by.kind === 'agent' ? (by.name ?? by.subject) : null", 'return by.name ?? by.subject', 'rereview'],
  ['[text] a panel\'s text form leaves series out (the model\'s top five)', ['dashboard'], 'src/dashboards/textForm.ts', 'const all = [...digest.series].sort(', 'const all = [...digest.series].slice(0, 5).sort(', 'rereview'],
  ['[text] the text form\'s figures lose their unit', ['dashboard'], 'src/dashboards/textForm.ts', 'last ${f.value(s.last)}, lowest ${f.value(s.min)}, highest ${f.value(s.max)}${trendWords(s)}', 'last ${s.last}, lowest ${s.min}, highest ${s.max}${trendWords(s)}', 'rereview'],
  ['[text] the dashboard\'s text form is a well that scrolls sideways', ['dashboard', 'narrow'], 'src/dashboards/DashboardsPage.tsx', '<div className="vz-text-form" data-testid="dashboard-sentences">', '<div className="vz-query code-scroll" style={{ whiteSpace: \'pre\' }} data-testid="dashboard-sentences">', 'rereview'],
  ['[text] a heatmap is shown as a list of series, not its buckets', ['panels'], 'src/dashboards/PanelView.tsx', 'const buckets = digest ? bucketsOf(digest, panel, result.resolved) : null', 'const buckets = null as ReturnType<typeof bucketsOf>', 'rereview'],
  ['[text] a note\'s strong words are printed with their asterisks', ['panels'], 'src/dashboards/Note.tsx', '<b key={i}>{p.text}</b>', '<span key={i}>**{p.text}**</span>', 'rereview'],
  ['[colour] the dashboard\'s map is not handed to the chart', ['unit', 'dashboard'], 'src/dashboards/colours.ts', '      p.name = view\n      startColours(view, p.slots)\n', '      p.name = view\n', 'rereview'],
  ['[colour] a series\' identity keeps its metric name (CPU and memory of one pod are two)', ['unit', 'dashboard'], 'src/dashboards/colours.ts', "const own = Object.fromEntries(Object.entries(labels).filter(([k]) => k !== '__name__'))", 'const own = { ...labels }', 'rereview'],
  ['[speed] a chart off screen is drawn in the task its answer arrives', ['jump'], 'src/dashboards/PanelView.tsx', 'const [show, setShow] = useState(() => drawNow(place.current))', 'const [show, setShow] = useState(() => true || drawNow(place.current))', 'rereview'],
  ['[speed] the press on a range leaves the panels as they were until the address changes', ['requests'], 'src/dashboards/DashboardsPage.tsx', "      store.expect('range')\n      afterFrame(() => {", '      afterFrame(() => {', 'rereview'],
  ['[d1] a stat\'s thresholds are not named', ['dashboard'], 'src/dashboards/PanelView.tsx', 'const limits = useMemo(() => thresholdWords(panel), [panel])', 'const limits = null as string | null', 'rereview'],
  ['[d3] the stale head says "the previous range" without which', ['requests'], 'src/dashboards/PanelView.tsx', '{earlierWords(state.stale, result, now)}', '{earlierWords(state.stale, result, now).replace(/^Showing .*, the/, "Showing the")}', 'rereview'],
  ['[d8] a table\'s cut rows have no "Show more"', ['dashboard'], 'src/dashboards/PanelView.tsx', '{more > 0 && (', '{false && more > 0 && (', 'rereview'],
  // ---- the fourth design review (SET=r4): D-B3, D-M3 and the minors
  ['[D-B3] a chart coming into view waits for the viewport\'s observer (no draw in the frame\'s scroll steps)', ['jump'], 'src/dashboards/drawSoon.ts', "  addEventListener('scroll', onScroll, { capture: true, passive: true })\n", '', 'r4'],
  ['[D-B3] a chart within ten screens is not drawn in its answer\'s render (it waits for the observers, as in round 3)', ['dashboard'], 'src/dashboards/PanelView.tsx', 'const [show, setShow] = useState(() => drawNow(place.current))', 'const [show, setShow] = useState(false)', 'r4'],
  ['[D-B3] an answer arriving between a jump and its frame draws a chart that frame does not show before it', ['unit'], 'src/dashboards/drawSoon.ts', '  if (el === null || !hasObserver() || !scrollOwed()) return true\n  return inView(el, window.innerHeight)', '  return true', 'r4'],
  ['[D-B3] an answer whose chart is near but not in view does not draw it (only a chart in view is drawn in its answer\'s task)', ['unit', 'dashboard'], 'src/dashboards/drawSoon.ts', '  if (!nearNow(el)) return false', '  if (el !== null && hasObserver() && !inView(el, window.innerHeight)) return false', 'r4'],
  ['[D-B3] "near" is one screen, not ten (a jump to the end finds the charts it brings into view undrawn)', ['unit', 'dashboard'], 'src/dashboards/drawSoon.ts', 'export const NEAR = 10', 'export const NEAR = 1', 'r4'],
  ['[D-B3] a chart drawn far off screen is not laid out in its answer\'s task (the frame that brings it into view does it)', ['unit'], 'src/dashboards/drawSoon.ts', '  laidOut++\n  el.lastElementChild?.getBoundingClientRect()', '  laidOut++', 'r4'],
  ['[D-B3] every chart drawn is laid out at once, a chart on screen included (a forced layout in every answer\'s task)', ['unit'], 'src/dashboards/drawSoon.ts', '  if (r.bottom > -h && r.top < 2 * h) return\n', '', 'r4'],
  ['[D-M4] the dashboard colours in the order the answers arrive (every panel final when it answers, as in round 4)', ['unit', 'order'], 'src/dashboards/colours.ts', '  private ready(view: string): boolean {\n    if (!this.order) return true', '  private ready(view: string): boolean {\n    return true', 'r5'],
  ['[D-M4] a provisional chart drawn off screen and never seen keeps its provisional colours', ['unit', 'order'], 'src/dashboards/colours.ts', '} else if (shown || sameSlots(final, p.slots!)) {', '} else if (true) {', 'r5'],
  ['[n-d5] nothing says that a colour names other series elsewhere on the dashboard', ['dashboard'], 'src/dashboards/PanelView.tsx', '  if (others <= 0) return null', '  if (others <= 99) return null', 'r5'],
  ['[n-d5] a panel seen with its provisional colours keeps the note it had before the panels above it answered', ['unit'], 'src/dashboards/colours.ts', '        if (now !== p.others) {', '        if (false) {', 'r5'],
  ['[D-M3] the series the dashboard already coloured are coloured first, the panel\'s largest after them (the round-3 rule)', ['unit', 'dashboard'], 'src/dashboards/colours.ts', 'const top = ranked.slice(0, SLOTS)', 'const top = [...ranked].sort((a, b) => Number(group(b.group).owner.includes(b.id)) - Number(group(a.group).owner.includes(a.id))).slice(0, SLOTS)', 'r4'],
  ['[D-M3] a series does not keep the colour the dashboard gave its identity', ['unit', 'dashboard'], 'src/dashboards/colours.ts', '    if (d > 0 && !taken.has(d)) {', '    if (d < 0 && !taken.has(d)) {', 'r4'],
  ['[n-d1] a panel\'s meta stays where its title ends when it wraps (not at the panel\'s right edge)', ['dashboard'], 'src/app.css', '.meta-hold { display: inline-grid; justify-items: end; min-width: 0; margin-left: auto; }', '.meta-hold { display: inline-grid; justify-items: end; min-width: 0; }', 'r4'],
  ['[n-d3] the dashboard\'s text says "changed by" without when', ['dashboard'], 'src/dashboards/DashboardsPage.tsx', 'facts={doc.data ? `Changed ${changedWords(doc.data.dashboard.lastChangedAt, now)} by ', 'facts={doc.data ? `Changed by ', 'r4'],
  ['[n-d3] an empty panel\'s text form says "in" a range', ['panels'], 'src/dashboards/textForm.ts', "out.push(`No series matched. Nothing matched this panel's query from ${range}.`)", 'out.push(`No series matched in ${range}.`)', 'r4'],
  ['[n-d2] a heatmap\'s text form counts series in its bounds\' unit', ['panels'], 'src/dashboards/textForm.ts', "panel.kind === 'heatmap' && digest.series.length > 0", "panel.kind === 'never' && digest.series.length > 0", 'r4'],
  ['[isolated] the place kept for "Text form" beside a failed panel is seen', ['panels'], 'src/dashboards/PanelView.tsx', '<div className="vz-details is-reserved" aria-hidden="true">', '<div className="vz-details" aria-hidden="true">'],
  // ---- [reload]
  ['[reload] a failed panel does not keep the place of its text form (what is under it moves up when the failure comes)', ['panels'], 'src/dashboards/PanelView.tsx', '{drawn && (blocked || !result) && (', '{drawn && !blocked && !result && ('],
  ['[reload] a figure waits one line tall, whatever its words take', ['reload'], 'src/dashboards/PanelView.tsx', '{reducerWords(panel.options?.reduce)} of {range}.', '{reducerWords(panel.options?.reduce)}'],
  // ---- D122, read again by itself, and the findings of the platform review (SET=d122)
  ['[again] the dashboard is not read again by itself', ['again'], 'src/dashboards/DashboardsPage.tsx', '{ every: turn.endedAt ? every : null,', '{ every: null,', 'd122'],
  ['[again] `time.refresh` is accepted and ignored', ['unit', 'again'], 'src/dashboards/model.ts', '  return asked === null ? Math.max(READ_EVERY_MS, stepSec * 1000) : Math.max(REFRESH_FLOOR_MS, asked * 1000)', '  return Math.max(READ_EVERY_MS, stepSec * 1000)', 'd122'],
  ['[again] a range that has ended is read again', ['unit', 'again'], 'src/dashboards/model.ts', '  if (!to.startsWith(\'now\')) return null\n  const asked', '  const asked', 'd122'],
  ['[again] a panel somebody is reading is drawn anew under them', ['unit', 'again'], 'src/dashboards/later.ts', '      if (job.busy()) continue\n', '', 'd122'],
  ['[again] what the page read by itself is drawn during a scroll', ['unit'], 'src/dashboards/later.ts', 'const still = AFTER_SCROLL_MS - sinceScroll()', 'const still = 0 * sinceScroll()', 'd122'],
  ['[again] a read that is due begins while the page scrolls', ['unit', 'again'], 'src/dashboards/later.ts', 'const still = Math.min(AFTER_SCROLL_MS - sinceScroll(), this.until - performance.now())', 'const still = 0', 'd122'],
  ['[again] a request that was sent waits for a scroll without an end', ['unit'], 'src/dashboards/later.ts', '      this.until = performance.now() + REST_AT_MOST_MS\n', '', 'd122'],
  ['[again] the answers nobody waits for are taken in as they come', ['unit'], 'src/api/client.ts', '    await opts?.beforeReading?.()\n    // Each series', '    // Each series', 'd122'],
  ['[again] a read that was due begins after somebody asked for something else', ['unit'], 'src/dashboards/store.ts', '    this.due?.()\n', '', 'd122'],
  ['[again] a hidden page reads', ['unit', 'again'], 'src/lib/readAgain.ts', 'if (visibleSince === null || connection.lost) return null', 'if (visibleSince === null) visibleSince = 0\n  if (connection.lost) return null', 'd122'],
  ['[again] a query viz refuses as it is written is asked again for ever', ['unit'], 'src/dashboards/store.ts', 'const isFinal = (error: unknown): boolean => error instanceof NotSent || (', 'const isFinal = (error: unknown): boolean => error === undefined && (', 'd122'],
  ['[offline] a read that fails takes the figures off the screen', ['unit', 'offline'], 'src/dashboards/store.ts', 'next = { ...this.newest(id), waiting: false,', 'next = { ...IDLE, waiting: false,', 'd122'],
  ['[offline] figures that could not be read again do not say so', ['again', 'offline'], 'src/dashboards/PanelView.tsx', '{behind ? (\n                <NotUpdated', '{behind && !result ? (\n                <NotUpdated', 'd122'],
  ['[found] APP-F13: of several values of a variable one is shown as chosen', ['found'], 'src/dashboards/DashboardsPage.tsx', 'const chosen = bound?.all ? [ALL] : (bound?.values ?? [])', 'const chosen = bound?.all ? [ALL] : (bound?.values ?? []).slice(0, 1)', 'd122'],
  ['[found] APP-F16: while a search is answered the list is from 1970', ['found'], 'src/shared/useRead.ts', 'at: fromDevice(own ? q.dataUpdatedAt : (last?.at ?? 0))', 'at: fromDevice(q.dataUpdatedAt)', 'd122'],
  ['[found] APP-F18: the text for an agent leaves out the panels that failed', ['found'], 'src/dashboards/DashboardsPage.tsx', 'return dashboardText(resolved, digests, w, without)', 'return dashboardText(resolved, digests, w)', 'd122'],
  ['[found] APP-F19: a panel does not say what it leaves out', ['unit', 'found'], 'src/dashboards/textForm.ts', 'return parts.length ? `Not drawn yet: ${parts.join(\', \')}.` : null', 'return null', 'd122'],
  // ---- D122, what stays on screen without an answer, and why (SET=told)
  ['[keep] another range without an answer takes the figures away', ['unit', 'keep'], 'src/dashboards/store.ts', "const SAID_ABOVE = new Set<ErrorKind>(['network', 'auth', 'scope'])", "const SAID_ABOVE = new Set<ErrorKind>(['auth', 'scope'])", 'told'],
  ['[keep] figures of the previous range do not say so', ['keep'], 'src/dashboards/PanelView.tsx', "stale === 'range' ? `Showing ${rangeWords(result.window.start, result.window.end, now)}, the previous range`", "stale === 'range' ? `Showing ${rangeWords(result.window.start, result.window.end, now)}`", 'told'],
  ['[keep] the answer that was asked for waits for the reader to leave the earlier one', ['unit'], 'src/dashboards/store.ts', 'if (drawn.waiting || drawn.stale !== null ||', 'if (drawn.waiting ||', 'told'],
  ['[keep] why a panel is old stands only above all of them', ['again', 'keep'], 'src/dashboards/PanelView.tsx', 'return { behind, why: behind ? why : null }', 'return { behind, why: behind && !why ? why : null }', 'told'],
  ['[keep] a failure that time does not repair offers no way to ask again', ['unit', 'keep'], 'src/shared/Freshness.tsx', "new Set<ReturnType<typeof errorKind>>(['query', 'unsupported', 'limit', 'resolution'])", 'new Set<ReturnType<typeof errorKind>>()', 'told'],
  ['[keep] the reason stands in the banner and in every panel', ['unit', 'keep'], 'src/shared/Freshness.tsx', "told !== 'no' && errorKind(error) === 'network'", "told === 'no' && errorKind(error) === 'network'", 'told'],
  ['[keep] "now" moves on while nothing is read', ['unit', 'keep'], 'src/dashboards/DashboardsPage.tsx', "const heldAt = told === 'banner' &&", "const heldAt = told === 'over' &&", 'told'],
  ['[keep] a dashboard offers Refresh with a key that is refused', ['keep'], 'src/dashboards/DashboardsPage.tsx', 'isFrozen() || past ? null', 'isFrozen() ? null', 'told'],
  ['[keep] the line of facts breaks when it counts panels, and all below it moves', ['keep'], 'src/app.css', '.vz-secondary.facts { max-width: none; }\n', '', 'told'],
  ['[keep] every panel of a first load is read out', ['unit', 'keep'], 'src/dashboards/LoadSummary.tsx', "{waiting > 0 ? 'Loading the panels.' :", "{waiting > 0 ? `${answered} of ${total} panels loaded.` :", 'told'],
  // ---- what the gateway serves
  ['serve.json: /dashboards is not a document (a reload there would be a 404)', ['unit', 'prod'], 'serve.json', '"documents": ["/", "/explore", "/dashboards", "/monitors", "/help", "/settings", "/connect"]', '"documents": ["/", "/explore", "/monitors", "/help", "/settings", "/connect"]'],
]
if (CHECK) require('../../deploy/ci/mutants-check.cjs')(SOURCE, LIST.map(([name, , file, from, to]) => ({ name, edits: [[file, from, to]] })))

const only = process.env.ONLY
const part = process.env.PART
// PART=unit: only the mutants a unit test is asked to catch.
// SET=rereview: only the mutants of the third design review's fixes, recorded in their own file; SET=r4 the fourth's; SET=r5 the fifth's; SET=d122 reading again by itself; SET=told what stays without an answer.
const set = process.env.SET
const list = (only ? LIST.filter(([name]) => name.includes(only)) : LIST).filter(([, checks]) => part !== 'unit' || checks.includes('unit')).filter((m) => !set || m[5] === set)
// No colours, which vitest adds on a CI machine: the failed tests' names are read from its lines.
const run = (cmd, args, env = {}) => spawnSync(cmd, args, { cwd: ROOT, encoding: 'utf8', env: { ...process.env, NO_COLOR: '1', ...env }, maxBuffer: 64 * 1024 * 1024 })
const BASE = Number(process.env.VIZ_MUTANT_PORT || 18860)
const E2E_ENV = { VIZ_E2E_APP_PORT: String(BASE), VIZ_E2E_MOCK_PORT: String(BASE + 1), VIZ_PROD_PORT: String(BASE + 40) }

let built = false // whether dist/ is of the copy as it is now
function checksOf(checks) {
  const failed = []
  const ran = []
  if (checks.includes('unit')) {
    ran.push('unit')
    // A module cache of its own for every mutant's run: node_modules is a link to the source tree's, whose shared cache can
    // load the unmutated file (AGENTS.md, "Shared machine").
    const cache = fs.mkdtempSync(path.join(ROOT, '..', 'vitest-cache-'))
    const r = run(process.execPath, ['node_modules/vitest/vitest.mjs', 'run', '--maxWorkers=2', '--fsModuleCachePath', cache])
    fs.rmSync(cache, { recursive: true, force: true })
    for (const l of (r.stdout + r.stderr).split('\n')) { const x = /^\s*(?:×|✗)\s+(.+?)(?:\s+\d+ms)?$/.exec(l); if (x) failed.push(`unit: ${x[1].trim().slice(0, 120)}`) }
    if (r.status !== 0 && failed.length === 0) failed.push('unit: the run failed (a type or import error)')
  }
  const sections = part === 'unit' ? [] : checks.filter((c) => c !== 'unit' && c !== 'prod')
  const prod = part !== 'unit' && checks.includes('prod')
  if (!built && (sections.length || prod)) {
    const b = run(process.execPath, ['node_modules/vite/bin/vite.js', 'build'])
    built = b.status === 0
    if (b.status !== 0) return { failed: [...failed, `build failed: ${(b.stderr || b.stdout).split('\n').find((l) => /error/i.test(l)) || ''}`.slice(0, 160)], ran }
  }
  if (sections.length) {
    ran.push(`e2e/dashboards.cjs (${sections.join(', ')})`)
    const r = run(process.execPath, ['e2e/dashboards.cjs'], { ...E2E_ENV, VIZ_ONLY: sections.join(',') })
    for (const l of r.stdout.split('\n')) if (l.startsWith('FAIL')) failed.push(`e2e: ${l.slice(6).split('  — ')[0].slice(0, 130)}`)
    if (r.status !== 0 && !r.stdout.includes('FAIL')) failed.push(`e2e: the run stopped (${(r.stderr.split('\n').find((l) => /Error|Timeout/.test(l)) || 'no output').slice(0, 100)})`)
  }
  if (prod) {
    ran.push('e2e/prod.cjs')
    const r = run(process.execPath, ['e2e/prod.cjs'], E2E_ENV)
    for (const l of r.stdout.split('\n')) if (l.startsWith('FAIL')) failed.push(`prod: ${l.slice(6).split('  — ')[0].slice(0, 130)}`)
    if (r.status !== 0 && !r.stdout.includes('FAIL')) failed.push('prod: the run stopped')
  }
  return { failed, ran }
}

makeCopy()
// Every check the chosen mutants name must pass on the copy as it is, before the first of them: one that fails anyway, or cannot
// start (no Playwright, no node_modules), would "kill" every mutant.
for (const check of new Set(list.flatMap(([, checks]) => checks))) {
  const { failed } = checksOf([check])
  if (failed.length === 0) continue
  console.error(`the unmutated tests fail (${check}):\n  ${failed.slice(0, 8).join('\n  ')}`)
  process.exit(2)
}
const lines = []
let survived = 0
for (const [name, checks, file, from, to] of list) {
  built = false
  const p = path.join(ROOT, file)
  const src = fs.readFileSync(p, 'utf8')
  let line
  if (!src.includes(from)) line = `NOT APPLIED  ${name}  (the text to change was not found: the mutant is out of date)`
  else {
    fs.writeFileSync(p, src.replace(from, () => to))
    const { failed, ran } = checksOf(checks)
    fs.writeFileSync(p, src)
    const kinds = [...new Set(failed.map((f) => f.split(':')[0]))]
    if (failed.length === 0) survived++
    line = failed.length
      ? `KILLED    ${name}\n            checks run: ${ran.join('; ')}; caught by ${failed.length} (${kinds.join(' and ')}), e.g. ${failed.filter((f, i) => i < 2 || f.startsWith('e2e') || f.startsWith('prod')).slice(0, 4).join(' | ')}${ran.length > 1 ? `\n            ${ran.map((r) => `${r.split(' ')[0].replace('e2e/', '').replace('.cjs', '') === 'unit' ? 'unit' : r}: ${failed.some((f) => f.startsWith(r === 'unit' ? 'unit' : r.includes('prod') ? 'prod' : 'e2e')) ? 'caught it' : 'DID NOT catch it'}`).join('; ')}` : ''}`
      : `SURVIVED  ${name}\n            checks run: ${ran.join('; ')}; none failed`
  }
  console.log(line)
  lines.push(line)
}
const summary = `${lines.filter((l) => l.startsWith('KILLED')).length} of ${list.length} killed, ${survived} survived, ${lines.filter((l) => l.startsWith('NOT APPLIED')).length} not applied`
console.log('\n' + summary)
if (!only) fs.writeFileSync(path.join(SOURCE, 'e2e', 'measurements', `mutants-dashboards${set ? `-${set}` : ''}${part ? `-${part}` : ''}.txt`), `Mutants of the dashboards views (e2e/mutants-dashboards.cjs), applied to a copy in the session's scratch area.\n${new Date().toISOString()}\n\n${lines.join('\n')}\n\n${summary}\n`)
process.exit(lines.length && lines.every((l) => l.startsWith('KILLED')) ? 0 : 1)
