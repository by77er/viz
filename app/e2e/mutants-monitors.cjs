/* eslint-disable */
// The monitors views' safety properties broken one at a time, on a copy of the app OUTSIDE the
// tree (AGENTS.md, "Tests must have teeth": a mutant is never applied in place).
//
//   VIZ_MUTANT_DIR=<scratch dir> VIZ_E2E_APP_PORT=… VIZ_E2E_MOCK_PORT=… node e2e/mutants-monitors.cjs [name …]
//   node e2e/mutants-monitors.cjs --check   runs nothing: every mutant still applies to the source (deploy/ci/mutants-check.cjs)
//
// The copy is <dir>/app, with ../dashboard, ../ruler and ../contracts linked beside it, ../design-system copied (its sources; its dist is
// generated there, again for a mutant of them), and node_modules linked. For each mutant: the text is replaced (it must occur once), the
// checks it names run (`unit:<files>` the unit suite on those files; `e2e:<sections>` a build of
// the copy and those sections of e2e/monitors.cjs), and the file is restored. A mutant is killed
// when at least one of its checks fails; the record says which.
const fs = require('node:fs')
const path = require('node:path')
const { spawnSync } = require('node:child_process')

const CHECK = process.argv.includes('--check')
const DIR = CHECK ? '/' : process.env.VIZ_MUTANT_DIR
if (!DIR) throw new Error('set VIZ_MUTANT_DIR to a scratch directory outside the tree')
const SRC = path.resolve(__dirname, '..')
if (path.resolve(DIR).startsWith(path.resolve(SRC, '..'))) throw new Error('VIZ_MUTANT_DIR is inside the tree')
const APP = path.join(DIR, 'app')
const DS_SRC = path.resolve(SRC, '../design-system'), DS = path.join(DIR, 'design-system')

const MUTANTS = [
  { name: 'key-in-url', property: 'The key never in a URL', file: 'src/api/monitors.ts', from: 'const r = await client.json(method, path, body, opts)', to: "const r = await client.json(method, path + (path.includes('?') ? '&' : '?') + 'key=' + encodeURIComponent((client as unknown as { token: string }).token), body, opts)", checks: ['unit:src/api/monitors.test.ts', 'e2e:key'] },
  { name: 'act-without-scope', property: 'An action without monitors:ack is never sent', file: 'src/monitors/MonitorPage.tsx', from: 'if (allowed === false || busy !== null || !monitor) return', to: 'if (busy !== null || !monitor) return', checks: ['e2e:noack'] },
  { name: 'scope-not-read', property: 'An action without monitors:ack is never sent', file: 'src/monitors/model.ts', from: 'return scopes === null ? null : scopes.includes(ACK_SCOPE)', to: 'return scopes === null ? null : true', checks: ['unit:src/monitors/model.test.ts', 'e2e:noack'] },
  { name: 'undo-past-window', property: 'Undo offered only inside its window', file: 'src/monitors/model.ts', from: 'return u !== null && u.monitor === monitorId && localNowMs + u.skewMs < u.undoUntil', to: 'return u !== null && u.monitor === monitorId', checks: ['unit:src/monitors/model.test.ts', 'e2e:silence'] },
  { name: 'undo-other-token', property: 'Undo uses the token from that call', file: 'src/monitors/MonitorPage.tsx', from: 'await undoSilence(client, undo.token)', to: "await undoSilence(client, 'f'.repeat(32))", checks: ['e2e:silence'] },
  { name: 'failed-write-shown', property: 'A failed write leaves the screen unchanged', file: 'src/monitors/MonitorPage.tsx', from: "    const m = base && override ? { ...base, ...override } : base\n    return m && withoutEnded(m, ended)\n  }, [base, override, ended])", to: "    const m = base && (override || failure) ? { ...base, ...(failure ? { acknowledged: { by: 'key:me', at: Date.now() } } : {}), ...override } : base\n    return m && withoutEnded(m, ended)\n  }, [base, override, ended, failure])", checks: ['e2e:failure'] },
  { name: 'colour-alone', property: 'State never shown by colour alone', file: 'src/monitors/Status.tsx', from: '<span className="vz-status" data-state={words.mark || undefined} data-testid={testId}>\n      <span>', to: '<span className="vz-status" data-state={words.mark || undefined} data-testid={testId}>\n      <span hidden>', checks: ['e2e:list'] },
  { name: 'superseded-painted', property: 'Superseded reads not painted', file: 'src/monitors/model.ts', from: 'return stamp === this.generation', to: 'return stamp === stamp', checks: ['unit:src/monitors/model.test.ts', 'e2e:superseded'] },
  { name: 'touch-clipped', property: '44 px targets take the tap', file: 'src/monitors/MonitorPage.tsx', from: '{monitor && !recorded && !past && (\n          <div className="vz-notice-group" data-testid="monitor-actions">', to: "{monitor && !recorded && !past && (\n          <div className=\"vz-notice-group\" data-testid=\"monitor-actions\" style={{ overflow: 'hidden' }}>", checks: ['e2e:touch'] },
  { name: 'dry-run-sent', property: 'dryRun is used nowhere', file: 'src/api/monitors.ts', from: "fingerprint ? { fingerprint } : {}, opts)", to: '{ dryRun: true }, opts)', checks: ['unit:src/api/monitors.test.ts', 'e2e:ack'] },
  // ---- the third design review: M-M1, M-M2 and the minors (node e2e/mutants-monitors.cjs <names>, OUT=mutants-monitors-rereview.txt)
  { name: 'chart-without-unit', property: 'M-M2: the chart in the query\'s unit', file: 'src/monitors/MonitorPage.tsx', from: 'const unit = monitorUnit(monitor)', to: "const unit = 'none' as const", checks: ['e2e:monitor'] },
  { name: 'values-without-unit', property: 'M-M2: values in the query\'s unit', file: 'src/monitors/model.ts', from: 'return unitValue(v, monitorUnit(m))', to: "return unitValue(v, 'none')", checks: ['unit:src/monitors/model.test.ts', 'e2e:list'] },
  { name: 'share-not-read', property: 'M-M2: a share is read from the query', file: 'src/monitors/model.ts', from: "if (isShare(q)) return 'percentunit'", to: '', checks: ['unit:src/monitors/model.test.ts'] },
  { name: 'late-undo-iso', property: 'M-M1: a late Undo in the app\'s words and times', file: 'src/monitors/MonitorPage.tsx', from: "const lateUndo = failure?.action === 'undo'", to: "const lateUndo = false && failure?.action === 'undo'", checks: ['e2e:silence'] },
  { name: 'threshold-as-written', property: 'o1: the threshold as the app writes durations', file: 'src/monitors/model.ts', from: "if (!m.condition) return m.thresholdText", to: 'return m.thresholdText', checks: ['unit:src/monitors/model.test.ts', 'e2e:list'] },
  { name: 'template-as-message', property: 'o2: a template is not shown as the message', file: 'src/monitors/MonitorPage.tsx', from: '{message?.text}', to: '{monitor.message}', checks: ['e2e:monitor'] },
  { name: 'error-critical', property: 'o3: a monitor that cannot be checked has the warning mark, not the critical one of a firing one', file: 'src/monitors/model.ts', from: "return words('warn', page || !m.lastError", to: "return words('critical', page || !m.lastError", checks: ['e2e:list'] },
  { name: 'error-lower-case', property: "o5: a failure is said in the page's words, and the server's stand under them", file: 'src/shared/Failure.tsx', from: '        {words.title}\n', to: '        {server || words.title}\n', checks: ['e2e:states'] },
  { name: 'query-cut', property: 'o6: the query is shown whole', file: 'src/monitors/MonitorPage.tsx', from: '<pre className="vz-query is-prose" aria-label="The monitor\'s query"', to: '<pre className="vz-query" style={{ maxWidth: \'20ch\' }} aria-label="The monitor\'s query"', checks: ['e2e:monitor'] },
  { name: 'mock-fixed-value', property: 'o8: the mock\'s values from its own series', file: 'mock/monitors.ts', from: 'value: a.noData ? null : f.query && !a.noData ? (valueAt(f.query, evaluatedAt(t)) ?? a.value) : a.value,', to: 'value: a.value,', checks: ['e2e:monitor'] },
  { name: 'open-after-route', property: 'M-B1: the monitor is shown in the press\'s task', file: 'src/monitors/MonitorsListPage.tsx', from: '            e.preventDefault()\n            onOpen(m.id)', to: '            void e', checks: ['e2e:monitor'] },
  // ---- the fourth design review: M-B2 and the minors (node e2e/mutants-monitors.cjs <names>, OUT=mutants-monitors-r4.txt)
  { name: 'menu-never-end', property: 'M-B2: the silence menu never runs past the window', file: 'src/monitors/MonitorPage.tsx', from: "data-align={open && place.end ? 'end' : undefined}", to: 'data-align={undefined}', checks: ['e2e:menuplace'] },
  { name: 'menu-measured-wrong', property: 'M-B2: the menu is measured against the window it opens in', file: 'src/monitors/MonitorPage.tsx', from: 'const end = box.left + w > width && box.right - w >= 0', to: 'const end = box.left + w > width + w && box.right - w >= 0', checks: ['e2e:menuplace'] },
  { name: 'silenced-someone-has-it', property: 'n-o1: silenced is not "someone has it"', file: 'src/monitors/model.ts', from: "m.acknowledged ? ['; no repeats while it is acknowledged']", to: "m.acknowledged || m.silencedUntil !== null ? ['; no repeats while it is acknowledged']", checks: ['e2e:silence'] },
  { name: 'nothing-changed-twice', property: 'n-o4: what a failed action left is said once', file: 'src/monitors/MonitorPage.tsx', from: '{actionFailure(failure.action, failure.error, !!doc && doc.receivedAt > failure.at)}', to: '{actionFailure(failure.action, failure.error, !!doc && doc.receivedAt > failure.at)} {failure.error.message}', checks: ['e2e:failure'] },
  { name: 'went-symbol', property: 'n-o5: the comparison in words in the history', file: 'src/monitors/model.ts', from: '${OP_WORDS[m.condition.op] ?? m.condition.op}', to: '${m.condition.op}', checks: ['e2e:monitor'] },
  { name: 'warm-chart-left', property: 'M-B1: the chart drawn out of sight to warm the code is removed', file: 'src/charts/warm.ts', from: '      host.remove()\n', to: '', checks: ['e2e:list'] },
  { name: 'warm-map-kept', property: 'M-B1: the warm-up keeps no colour map', file: 'src/charts/warm.ts', from: 'view: null,', to: "view: 'viz-warm-up',", checks: ['e2e:list'] },
  // ---- the fifth design review: n-o8 (node e2e/mutants-monitors.cjs menu-into-hit-area, OUT=mutants-monitors-r5.txt)
  { name: 'menu-into-hit-area', property: 'n-o8: with a coarse pointer the menu opens past the hit areas beside it', file: '../design-system/src/components.css', from: '.vz-menu-anchor > .vz-menu { top: max(calc(100% + var(--space-1)), calc(50% + var(--control-touch) / 2)); }', to: '.vz-menu-anchor > .vz-menu { top: calc(100% + var(--space-1)); }', checks: ['e2e:menuplace'] },
  // ---- PR #15 review: the message row is the ruler's rendering (node e2e/mutants-monitors.cjs message-client-rendered message-first-alert, OUT=mutants-monitors-message.txt)
  { name: 'message-client-rendered', property: 'The message row shows the ruler\'s rendered text, not the app\'s filling under the ruler\'s name', file: 'src/monitors/model.ts', from: "if (live) return { kind: 'ruler', text: live.annotations.summary!, at: rendered!.lastEvaluationMs }", to: "if (live) return { kind: 'ruler', text: renderMessage(template, fired.value ?? null, labels) ?? '', at: rendered!.lastEvaluationMs }", checks: ['unit:src/monitors/model.test.ts', 'e2e:monitor'] },
  { name: 'message-first-alert', property: 'The message row is the alert of the latest firing entry, by its labels', file: 'src/monitors/model.ts', from: "rendered?.alerts.find((a) => sameLabels(a.labels, labels) && typeof a.annotations.summary === 'string')", to: "rendered?.alerts.find((a) => typeof a.annotations.summary === 'string')", checks: ['unit:src/monitors/model.test.ts'] },
  // ---- D122, reading again (node e2e/mutants-monitors.cjs <names>)
  { name: 'lost-not-old', property: 'APP-F2: what is on screen grows old from the moment the connection is lost, before its next read', file: 'src/shared/Freshness.tsx', from: "return lost && told === 'banner' && live && !isFrozen()", to: 'return !lost && lost && live', checks: ['e2e:offline'] },
  { name: 'failure-unsaid', property: 'APP-F1: a notification that did not arrive is said', file: 'src/monitors/model.ts', from: '  if (t.failed) {\n', to: '  if (t.failed && m.id === null) {\n', checks: ['unit:src/monitors/model.test.ts', 'e2e:undelivered'] },
  { name: 'failure-as-arrived', property: 'APP-F1: a failed notification never reads "Notified"', file: 'src/monitors/model.ts', from: 'arrivedAt: e.deliveredAt ?? last.get(key)?.arrivedAt ?? null', to: 'arrivedAt: e.deliveredAt ?? e.at', checks: ['unit:src/monitors/model.test.ts', 'e2e:undelivered'] },
  { name: 'room-not-kept', property: 'Nothing under the head moves when the history says who was notified', file: 'src/monitors/MonitorPage.tsx', from: '{room && (', to: '{false && room && (', checks: ['e2e:undelivered'] },
  { name: 'trouble-unsaid', property: 'APP-F1: a receiver that cannot be reached is said before anything fires', file: 'src/monitors/model.ts', from: 'const out = troubles(m)', to: 'const out = troubles({ ...m, notifies: [] })', checks: ['unit:src/monitors/model.test.ts', 'e2e:undelivered'] },
  { name: 'list-not-read-again', property: 'A list is read again by itself', file: 'src/shared/useRead.ts', from: 'every: enabled && (own || error) ? every : null', to: 'every: enabled && error && !error ? every : null', checks: ['e2e:again'] },
  { name: 'monitor-not-read-again', property: 'APP-F3: a monitor is read again by itself', file: 'src/monitors/MonitorPage.tsx', from: 'every: doc || error ? READ_EVERY_MS : null', to: 'every: null', checks: ['e2e:again'] },
  { name: 'chart-not-read-again', property: 'APP-F3: its chart is read again by itself', file: 'src/monitors/MonitorPage.tsx', from: 'every: step !== null && to.startsWith(\'now\') ? Math.max(READ_EVERY_MS, step * 1000) : null', to: 'every: null', checks: ['e2e:again'] },
  { name: 'chart-not-refreshed', property: 'APP-F3: Refresh reads the chart as well', file: 'src/monitors/MonitorPage.tsx', from: 'setRefreshes((n) => n + 1)', to: 'setRefreshes((n) => n)', checks: ['e2e:again'] },
  { name: 'crosshair-taken', property: 'A chart somebody reads is not drawn anew under them', file: 'src/shared/held.ts', from: 'if (now - last.current.input < HOLD_FOR_MS) return true', to: 'if (now - last.current.input < 0) return true', checks: ['e2e:again'] },
  { name: 'legend-focus-lost', property: 'The legend keeps the focus when the chart is read again', file: 'src/shared/held.ts', from: 'if (last.current !== null && document.activeElement === document.body) ref', to: 'if (false as boolean) ref', checks: ['e2e:again'] },
  { name: 'hidden-page-reads', property: 'A hidden page asks nothing', file: 'src/lib/readAgain.ts', from: 'if (visibleSince === null || connection.lost) return null', to: 'if (visibleSince === null) visibleSince = 0\n  if (connection.lost) return null', checks: ['unit:src/lib/readAgain.test.ts', 'e2e:again'] },
  { name: 'old-as-new', property: 'APP-F2: what could not be read again is not said to be new', file: 'src/shared/Freshness.tsx', from: '{behind ? (\n        <NotUpdated since={at} />', to: '{behind && at === 0 ? (\n        <NotUpdated since={at} />', checks: ['e2e:offline'] },
  { name: 'loss-not-noticed', property: 'APP-F2: a try without an answer is a lost connection', file: 'src/lib/connection.ts', from: 'if (this.answeredAt < began && !this.state.lost) {', to: 'if (this.answeredAt < 0 && began < 0) {', checks: ['unit:src/lib/connection.test.ts', 'e2e:offline'] },
  // ---- D122, nothing counts on while nothing is read
  { name: 'counts-on', property: 'The time a monitor has been firing ends at the last reading', file: 'src/monitors/model.ts', from: 'lasted((then ?? nowMs) - since)', to: 'lasted(nowMs - since)', checks: ['unit:src/monitors/model.test.ts', 'e2e:past'] },
  { name: 'deleted-repeats', property: 'Of a deleted monitor nothing is to come', file: 'src/monitors/model.ts', from: "if (gone) return [' at ', at(arrivedAt)]", to: '', checks: ['unit:src/monitors/model.test.ts', 'e2e:past'] },
  { name: 'forecast-stays', property: 'A forecast goes when its time has come', file: 'src/monitors/model.ts', from: 'm.alerts.map((a) => a.firesAt).filter((t): t is number => t !== null && t > nowMs)', to: 'm.alerts.map((a) => a.firesAt).filter((t): t is number => t !== null)', checks: ['unit:src/monitors/model.test.ts', 'e2e:past'] },
  { name: 'band-goes-on', property: 'The band over the firing ends at the last reading', file: 'src/monitors/MonitorPage.tsx', from: 'Math.min(end * 1000, readAt ?? Infinity)', to: 'Math.min(end * 1000, readAt === -1 ? 0 : Infinity)', checks: ['e2e:past'] },
  { name: 'chart-of-a-deleted', property: 'The chart of a monitor that is gone is not read again', file: 'src/monitors/MonitorPage.tsx', from: 'enabled: step !== null && !past,', to: 'enabled: step !== null,', checks: ['e2e:past'] },
  { name: 'earlier-chart-goes', property: 'Another range without an answer leaves the chart that was there', file: 'src/shared/useRead.ts', from: "errorKind(error) === 'network' ? last : null", to: "errorKind(error) === 'busy' ? last : null", checks: ['e2e:past'] },
  { name: 'banner-flashes', property: 'A loss of a moment is not told', file: 'src/lib/connection.ts', from: 'SAY_AFTER_MS = 1000', to: 'SAY_AFTER_MS = 0', checks: ['unit:src/lib/connection.test.ts', 'e2e:past'] },
  { name: 'from-before-unsaid', property: 'A page with nothing from before does not speak of it', file: 'src/shell/AppShell.tsx', from: "earlier ? 'What you see is from before; this page' : 'This page'", to: "earlier || !earlier ? 'What you see is from before; this page' : 'This page'", checks: ['e2e:past'] },
  { name: 'row-says-all-is-well', property: 'The list says on the row that the notification failed', file: 'src/monitors/model.ts', from: "  const f = telling(m, null).failed\n  return f && words('warn', `Could not notify", to: "  const f = null as ReturnType<typeof telling>['failed']\n  return f && words('warn', `Could not notify", checks: ['unit:src/monitors/model.test.ts', 'e2e:undelivered'] },
  { name: 'long-names', property: 'A name without a break breaks anywhere', file: 'src/app.css', from: '.vz-secondary { overflow-wrap: anywhere; }', to: '.vz-secondary { overflow-wrap: normal; }', checks: ['e2e:names'] },
  // ---- D122, the second look: nothing is said of now that was so at the last reading, and nothing of a loss that is over
  { name: 'loss-goes-on', property: 'While the banner stays after the loss it says that viz answers again', file: 'src/shell/AppShell.tsx', from: '  if (!lost)\n', to: '  if (!lost && height.current < 0)\n', checks: ['e2e:past'] },
  { name: 'network-back-believed', property: 'viz is not blamed for the device\'s network when that comes back', file: 'src/lib/connection.ts', from: 'if (this.state.lost && offline()) this.set({ noNetwork: true })', to: 'if (this.state.lost) this.set({ noNetwork: offline() })', checks: ['unit:src/lib/connection.test.ts', 'e2e:past'] },
  { name: 'try-not-asked-why', property: 'The reason of a loss is what the last try found', file: 'src/lib/connection.ts', from: 'if (this.answeredAt < began && this.state.lost) this.set({ noNetwork })', to: '', checks: ['unit:src/lib/connection.test.ts'] },
  { name: 'back-unsaid', property: 'That viz answers again is said politely, also when the banner went with the loss', file: 'src/shell/AppShell.tsx', from: "told === 'over' || (told === 'banner' && !lost) ? BACK", to: "told === 'banner' && !lost ? BACK", checks: ['e2e:past'] },
  { name: 'nobody-told-now', property: 'That nobody had been told is said of the last reading', file: 'src/monitors/model.ts', from: 'nobodyWords(f.nextAt, nowMs, gone, seenAt)', to: 'nobodyWords(f.nextAt, nowMs, gone, null)', checks: ['unit:src/monitors/model.test.ts', 'e2e:past'] },
  { name: 'try-that-was-due-unsaid', property: 'A try that was due since the last reading is said', file: 'src/monitors/model.ts', from: 'if (nextAt === null) return [...by', to: 'if (nextAt === null || nextAt <= nowMs) return [...by', checks: ['unit:src/monitors/model.test.ts', 'e2e:past'] },
  { name: 'alerts-fire-now', property: 'The alerts of a monitor that cannot be read are of the last reading', file: 'src/monitors/MonitorPage.tsx', from: 'alertState(a, seenAt !== null)', to: 'alertState(a, seenAt === -1)', checks: ['e2e:past'] },
  { name: 'you-unknown', property: 'APP-F4: the public part of this tab\'s key is "you"', file: 'src/shell/session.tsx', from: '...(publicPart ? [`key:${publicPart}`] : [])', to: '...[]', checks: ['unit:src/monitors/model.test.ts', 'e2e:key'] },
  { name: 'gone-unsaid', property: 'APP-F5: a monitor deleted while it is open is said to be gone', file: 'src/monitors/MonitorPage.tsx', from: '{doc && (\n        <OldDataBanner', to: '{doc && !error && (\n        <OldDataBanner', checks: ['e2e:gone'] },
  { name: 'next-action-dropped', property: 'APP-F10: the next action works at once', file: 'src/monitors/MonitorPage.tsx', from: '      } finally {\n        setBusy(null)\n', to: '      } finally {\n        setTimeout(() => setBusy(null), 3500)\n', checks: ['e2e:again'] },
  { name: 'lost-answer-not-read', property: 'An action without an answer: the monitor itself says whether it was done', file: 'src/monitors/MonitorPage.tsx', from: 'if (errorKind(err) === \'network\') wrote({})', to: 'void err', checks: ['e2e:lost'] },
  { name: 'below-as-above', property: 'Code defect 1: a monitor that fires below its threshold is marked "Below"', file: 'src/monitors/model.ts', from: '(op.startsWith(\'<\') ? \'Below\' : op', to: '(op', checks: ['unit:src/monitors/model.test.ts'] },
  { name: 'unchecked-under-acknowledged', property: 'A monitor that cannot be checked stands above one that somebody has', file: 'src/monitors/model.ts', from: 'no_data: 1, error: 2,', to: 'no_data: 1, error: 4.5,', checks: ['unit:src/monitors/model.test.ts', 'e2e:list'] },
  { name: 'not-served', property: '/monitors is a document', file: 'serve.json', from: '"/dashboards", "/monitors",', to: '"/dashboards",', checks: ['unit:src/shell/serve.test.ts'] },
]

const sh = (cmd, args, opts = {}) => spawnSync(cmd, args, { cwd: APP, encoding: 'utf8', maxBuffer: 64 << 20, env: { ...process.env }, ...opts })

function copy() {
  fs.rmSync(APP, { recursive: true, force: true })
  fs.mkdirSync(APP, { recursive: true })
  for (const entry of fs.readdirSync(SRC)) {
    if (['node_modules', 'dist', 'screenshots', 'reviews'].includes(entry)) continue
    fs.cpSync(path.join(SRC, entry), path.join(APP, entry), { recursive: true, filter: (p) => !p.includes(`${path.sep}measurements${path.sep}`) })
  }
  fs.symlinkSync(fs.realpathSync(path.join(SRC, 'node_modules')), path.join(APP, 'node_modules'))
  for (const sib of ['dashboard', 'ruler', 'contracts']) {
    const at = path.join(DIR, sib)
    if (!fs.existsSync(at)) fs.symlinkSync(path.resolve(SRC, '..', sib), at)
  }
  // The design system is copied, not linked, so that a mutant of its Menu (n-o8) is applied, and its dist generated, in the copy.
  fs.rmSync(DS, { recursive: true, force: true })
  fs.mkdirSync(DS)
  for (const entry of fs.readdirSync(DS_SRC)) {
    if (['node_modules', 'dist', 'reviews', 'flows', 'proposals'].includes(entry)) continue
    fs.cpSync(path.join(DS_SRC, entry), path.join(DS, entry), { recursive: true })
  }
  if (fs.existsSync(path.join(DS_SRC, 'node_modules'))) fs.symlinkSync(fs.realpathSync(path.join(DS_SRC, 'node_modules')), path.join(DS, 'node_modules'))
  buildDesignSystem()
}
function buildDesignSystem() {
  const r = spawnSync(process.execPath, ['tools/build.mjs'], { cwd: DS, encoding: 'utf8' })
  if (r.status !== 0) throw new Error(`the design system does not build: ${(r.stdout + r.stderr).slice(-600)}`)
}

let built = false // whether dist/ is of the copy as it is now
function runChecks(checks) {
  const out = []
  for (const c of checks) {
    const [kind, what] = c.split(':')
    if (kind === 'unit') {
      // A module cache of its own for every mutant's run (node_modules is a link to the source tree's; AGENTS.md, "Shared machine").
      const cache = fs.mkdtempSync(path.join(DIR, 'vitest-cache-'))
      const r = sh('npx', ['vitest', 'run', '--maxWorkers=2', '--fsModuleCachePath', cache, ...what.split(',')])
      fs.rmSync(cache, { recursive: true, force: true })
      const failedTests = [...(r.stdout + r.stderr).matchAll(/(?:×|FAIL)\s+([^\n]+)/g)].map((m) => m[1].trim()).slice(0, 3)
      out.push({ check: c, failed: r.status !== 0, detail: failedTests.join(' | ') || (r.status !== 0 ? (r.stdout + r.stderr).slice(-300) : '') })
    } else if (kind === 'e2e') {
      if (!built) {
        const b = sh(process.execPath, ['node_modules/vite/bin/vite.js', 'build', '--logLevel', 'error'])
        if (b.status !== 0) { out.push({ check: 'build', failed: true, detail: (b.stdout + b.stderr).slice(-300) }); return out }
        built = true
      }
      const r = sh(process.execPath, ['e2e/monitors.cjs'], { env: { ...process.env, VIZ_ONLY: what } })
      const fails = (r.stdout.match(/^FAIL .*/gm) || []).map((l) => l.slice(0, 160))
      out.push({ check: c, failed: r.status !== 0, detail: fails.join(' | ') || (r.status !== 0 ? (r.stdout + r.stderr).slice(-300) : '') })
    }
  }
  return out
}

/** Every check the chosen mutants name must pass on the copy as it is: one that fails anyway, or cannot start, would "kill" every mutant. */
function unmutated(list) {
  for (const check of new Set(list.flatMap((m) => m.checks))) {
    const failed = runChecks([check]).filter((r) => r.failed)
    if (failed.length === 0) continue
    console.error(`the unmutated tests fail (${check}):\n${failed.map((r) => `${r.check}: ${r.detail}`).join('\n')}`)
    process.exit(2)
  }
}

function main() {
  copy()
  const pick = process.argv.slice(2)
  const lines = [`mutants of the monitors views, ${new Date().toISOString()}, on a copy at ${APP}`]
  let killed = 0
  const list = MUTANTS.filter((m) => pick.length === 0 || pick.includes(m.name))
  unmutated(list)
  for (const m of list) {
    built = false
    const file = path.join(APP, m.file)
    const orig = fs.readFileSync(file, 'utf8')
    const n = orig.split(m.from).length - 1
    if (n !== 1) { lines.push(`${m.name}: NOT APPLIED (the text occurs ${n} times)`); console.log(lines.at(-1)); continue }
    const system = file.startsWith(DS + path.sep)
    fs.writeFileSync(file, orig.replace(m.from, () => m.to))
    let res
    try {
      if (system) buildDesignSystem()
      res = runChecks(m.checks)
    } finally {
      fs.writeFileSync(file, orig)
      if (system) buildDesignSystem()
    }
    const by = res.filter((r) => r.failed)
    if (by.length) killed++
    lines.push(`${m.name} [${m.property}]: ${by.length ? 'KILLED' : 'SURVIVED'} by ${by.map((r) => r.check).join(', ') || 'nothing'}; ${res.map((r) => `${r.check} ${r.failed ? 'failed' : 'passed'}${r.detail ? ` (${r.detail})` : ''}`).join('; ')}`)
    console.log(lines.at(-1))
  }
  lines.push(`${killed} of ${list.length} killed`)
  console.log(lines.at(-1))
  fs.mkdirSync(path.join(SRC, 'e2e/measurements'), { recursive: true })
  fs.writeFileSync(path.join(SRC, 'e2e/measurements', process.env.OUT || 'mutants-monitors.txt'), lines.join('\n') + '\n')
  process.exitCode = list.length > 0 && killed === list.length ? 0 : 1
}

if (CHECK) require('../../deploy/ci/mutants-check.cjs')(SRC, MUTANTS.map((m) => ({ name: m.name, edits: [[m.file, m.from, m.to]] })))
main()
