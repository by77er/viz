/* eslint-disable */
// Before and after images of the page-spacing change (design-system/reviews/page-spacing), through design-system/tools/shots.mjs
// scenarios: every page and state e2e/spacing.cjs measures, both themes, 1440 and 400 px (and 360 and 320 px with a finger for the lists, a
// monitor, a dashboard and Help), the same mock, data and steps for both builds,
// composed side by side; then the composed set the method asks for before judging (the build after only): full screens, a dialog, empty,
// first-run and error states, a long table, both themes, 1500 px with a fine pointer and 400 and 360 px with a coarse one.
//
//   node e2e/spacing-shots.cjs <before app dir> <after app dir> <work dir> <review dir> [only,names]
//
// Both app dirs must have a dist/. The single images go to <work dir>/spacing-{before,after} (emptied first) (not kept: each is half of a pair), the pairs to
// <review dir>/compare and the composed set to <review dir>/compose, palette-encoded so that a token colour is never shifted (as
// e2e/v9-shots.cjs stores them). A state that needs an answer the mock does not give (no dashboards, a list that fails) replaces the
// page's fetch for that one address and opens the page by its navigation link, so both builds get the same answer by the same steps.
const path = require('node:path')
const fs = require('node:fs')
const { spawnSync } = require('node:child_process')
const lib = require('./lib.cjs')

const [beforeDir, afterDir, work, review, onlyArg] = process.argv.slice(2).map((p, i) => (i < 4 ? path.resolve(p) : p))
const only = (onlyArg || '').split(',').filter(Boolean)
const SHOTS = path.resolve(lib.ROOT, '../design-system/tools/shots.mjs')
const PORT = Number(process.env.VIZ_SHOTS_PORT || 19100)
const MOCK = `http://127.0.0.1:${PORT + 2}`
const KEYED = `http://127.0.0.1:${PORT + 3}`
const KEY = 'viz_e2eReadKey0000000_goodSecret'
const explore = (query, extra = '') => `/explore?q=${encodeURIComponent(query)}&from=${lib.T0}&to=${lib.T1}${extra}`

const hook = (q) => ({ eval: `fetch('${MOCK}/__mock/monitors?${q}').catch(() => 0)` })
const reset = [hook('reset=1'), { wait: 150 }]
/** From now on, the page's requests to an address containing `match` get `reply` (an expression for a Promise of a Response). */
const answer = (match, reply) => ({ eval: `(() => { const f = window.fetch; window.fetch = (u, o) => String((u && u.url) || u).includes(${JSON.stringify(match)}) ? ${reply} : f(u, o) })()` })
const reply = (body, status = 200) => `Promise.resolve(new Response(${JSON.stringify(JSON.stringify(body))}, { status: ${status}, headers: { 'content-type': 'application/json' } }))`
const NEVER = 'new Promise(() => {})'
const PROBLEM = reply({ status: 'error', errorType: 'unavailable', error: 'the control plane did not answer' }, 503)
const go = (href) => [{ click: `.vz-nav a[href="${href}"]` }, { wait: 1200 }]
const settle = { wait: 1200 }
const NARROW = /^(monitors|dashboards|monitor|dashboard)(-(empty|first-run|error|loading))?$|^help$/
/** Opens an address in the running app without a link or a reload (as a pasted address does, but keeping the page's answer overrides). */
const byAddress = (href) => ({ eval: `history.pushState({}, '', ${JSON.stringify(href)}); dispatchEvent(new PopStateEvent('popstate'))` })

/** name; url, or `monitor` for the first monitor's page; steps; keyed: on the mock that needs a key (sign-in). */
const states = (monitor) => [
  { name: 'explore-start', url: '/explore', steps: [settle] },
  { name: 'explore', url: explore(lib.Q_RATE), steps: [settle] },
  { name: 'explore-empty', url: explore('no_such_metric_total'), steps: [settle] },
  { name: 'explore-error', url: explore(lib.Q_BAD), steps: [settle] },
  { name: 'dashboards', url: '/dashboards', steps: [settle] },
  { name: 'dashboards-empty', url: '/dashboards?q=zzz-nothing', steps: [settle] },
  { name: 'dashboards-first-run', url: '/help', steps: [settle, answer('/api/v1/control/dashboards', reply({ items: [], total: 0, next: null })), ...go('/dashboards')] },
  { name: 'dashboards-error', url: '/help', steps: [settle, answer('/api/v1/control/dashboards', PROBLEM), ...go('/dashboards')] },
  { name: 'dashboards-loading', url: '/help', steps: [settle, answer('/api/v1/control/dashboards', NEVER), ...go('/dashboards')] },
  { name: 'dashboard', url: '/dashboards?id=services_overview', steps: [{ wait: 2500 }] },
  // Opened by address (review m1): no list has been read, so the page knows nothing of the dashboard but its id.
  { name: 'dashboard-loading', url: '/help', steps: [settle, answer('/api/v1/control/dashboards/services_overview', NEVER), byAddress('/dashboards?id=services_overview'), settle] },
  { name: 'dashboard-missing', url: '/dashboards?id=no_such_dashboard', steps: [settle] },
  { name: 'monitors', url: '/help', steps: [...reset, ...go('/monitors')] },
  { name: 'monitors-empty', url: '/help', steps: [...reset, answer('/api/v1/monitors?filter=', reply({ monitors: [], total: 7, counts: { ok: 7 }, lastEvaluationMs: Date.UTC(2026, 10, 18, 12, 29), nowMs: Date.UTC(2026, 10, 18, 12, 30) })), ...go('/monitors')] },
  { name: 'monitors-first-run', url: '/help', steps: [...reset, hook('empty=1'), { wait: 150 }, ...go('/monitors'), ...reset] },
  { name: 'monitors-error', url: '/help', steps: [...reset, hook('fail=list&status=503&count=4'), { wait: 150 }, ...go('/monitors'), { wait: 2500 }, ...reset] },
  { name: 'monitors-loading', url: '/help', steps: [...reset, answer('/api/v1/monitors?filter=', NEVER), ...go('/monitors')] },
  // Opened by address without a reload, so that a coarse pointer (touch emulation, which a reload drops) stays coarse.
  { name: 'monitor', url: '/help', steps: [settle, ...reset, byAddress(`/monitors?id=${monitor}`), { wait: 2000 }] },
  { name: 'monitor-loading', url: '/help', steps: [settle, ...reset, hook('delay=20000&route=get&count=1'), { wait: 150 }, byAddress(`/monitors?id=${monitor}`), { wait: 1800 }, ...reset] },
  { name: 'monitor-missing', url: '/monitors?id=mon_0000000000000000', steps: [settle] },
  { name: 'settings', url: '/settings', steps: [settle] },
  { name: 'help', url: '/help', steps: [settle] },
  { name: 'sign-in', url: '/explore', steps: [settle], keyed: true },
]

/** The composed set (the build after): [name, url, steps, { 1500: height, 400: height }, keyed]. */
const composed = (monitor) => [
  ['full-explore', explore(lib.Q_RATE), [settle], { 1500: 1300, 400: 2000 }],
  ['full-dashboard', '/dashboards?id=services_overview', [{ wait: 2500 }], { 1500: 2200, 400: 3600 }],
  ['full-monitor', '/help', states(monitor).find((s) => s.name === 'monitor').steps, { 1500: 1500, 400: 2600 }],
  ['dialog-command-palette', '/help', [settle, ...reset, ...go('/monitors'), { wait: 300 }, { key: 'Control+k' }, { wait: 400 }], { 1500: 900, 400: 1000 }],
  ['empty-monitors', '/help', states(monitor).find((s) => s.name === 'monitors-empty').steps, { 1500: 900, 400: 1000 }],
  ['empty-dashboards', '/dashboards?q=zzz-nothing', [settle], { 1500: 900, 400: 1000 }],
  ['first-run-monitors', '/help', states(monitor).find((s) => s.name === 'monitors-first-run').steps, { 1500: 900, 400: 1000 }],
  ['first-run-dashboards', '/help', states(monitor).find((s) => s.name === 'dashboards-first-run').steps, { 1500: 900, 400: 1000 }],
  ['error-monitors', '/help', states(monitor).find((s) => s.name === 'monitors-error').steps, { 1500: 900, 400: 1000 }],
  ['error-dashboards', '/help', states(monitor).find((s) => s.name === 'dashboards-error').steps, { 1500: 900, 400: 1000 }],
  ['loading-monitors', '/help', states(monitor).find((s) => s.name === 'monitors-loading').steps, { 1500: 900, 400: 1000 }],
  ['loading-dashboards', '/help', states(monitor).find((s) => s.name === 'dashboards-loading').steps, { 1500: 900, 400: 1000 }],
  ['full-monitors', '/help', states(monitor).find((s) => s.name === 'monitors').steps, { 1500: 1300, 400: 2000 }],
  ['full-dashboards', '/dashboards', [settle], { 1500: 900, 400: 1400 }],
  ['loading-monitor', '/help', states(monitor).find((s) => s.name === 'monitor-loading').steps, { 1500: 900, 400: 1000 }],
  ['loading-dashboard', '/help', states(monitor).find((s) => s.name === 'dashboard-loading').steps, { 1500: 900, 400: 1000 }],
  ['long-table-36', explore(lib.Q_MANY, '&view=table'), [{ wait: 1500 }], { 1500: 1800, 400: 2600 }],
  ['sign-in', '/explore', [settle], { 1500: 900, 400: 1000 }, true],
]

/** Stored with a 256-colour palette that holds every token colour exactly (as e2e/v9-shots.cjs does). */
function encode(dir) {
  const py = `
import glob, json, os, re, sys
import numpy as np
from PIL import Image
tokens = json.load(open(sys.argv[2]))
forced = []
for t in tokens['color']['tokens']:
    for v in ([t['value']] if isinstance(t['value'], str) else t['value'].values()):
        if re.fullmatch(r'#[0-9a-fA-F]{6}', v):
            rgb = tuple(int(v[i:i + 2], 16) for i in (1, 3, 5))
            if rgb not in forced: forced.append(rgb)
for path in sorted(glob.glob(os.path.join(sys.argv[1], '*.png'))):
    im = Image.open(path)
    if im.mode == 'P': continue
    im = im.convert('RGB')
    px = np.asarray(im).reshape(-1, 3)
    uniq, inverse, counts = np.unique(px, axis=0, return_inverse=True, return_counts=True)
    colours = list(forced); seen = set(forced)
    for i in np.argsort(-counts):
        c = tuple(int(x) for x in uniq[i])
        if c not in seen:
            colours.append(c); seen.add(c)
        if len(colours) >= 256: break
    pal = np.array(colours, dtype=np.int32)
    lut = np.empty(len(uniq), dtype=np.uint8)
    for s in range(0, len(uniq), 4096):
        chunk = uniq[s:s + 4096].astype(np.int32)
        lut[s:s + 4096] = np.argmin(((chunk[:, None, :] - pal[None, :, :]) ** 2).sum(axis=2), axis=1)
    out = Image.fromarray(lut[inverse.reshape(-1)].reshape(im.height, im.width), 'P')
    out.putpalette([v for c in colours for v in c] + [0] * (768 - 3 * len(colours)))
    out.save(path, optimize=True)
`
  const r = spawnSync('python3', ['-c', py, dir, path.resolve(lib.ROOT, '../design-system/project/tokens.json')], { stdio: 'inherit' })
  if (r.status !== 0) throw new Error('encoding the images failed')
}

function scenario(label, file, outDir, list) {
  fs.mkdirSync(outDir, { recursive: true })
  fs.writeFileSync(file, JSON.stringify({ name: 'spacing', states: list }, null, 1))
  const r = spawnSync(process.execPath, [SHOTS, 'scenario', file, outDir], { cwd: lib.ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  fs.writeFileSync(file.replace(/\.json$/, '.log'), r.stdout + r.stderr)
  process.stdout.write(r.stdout.split('\n').filter((l) => /page error|SMALL|COVERED|OVERLAP|overflow [1-9]|hit areas/.test(l)).map((l) => `[${label}] ${l}`).join('\n') + '\n')
  if (r.status !== 0) throw new Error(`shots.mjs scenario failed for ${label}: ${r.stderr.slice(-600)}`)
}

async function main() {
  const stops = [await lib.startMock(PORT + 2), await lib.startMock(PORT + 3, ['--require-token', KEY])]
  try {
    const monitor = (await (await fetch(`${MOCK}/api/v1/monitors?filter=all`)).json()).monitors[0].id
    const compare = path.join(review, 'compare')
    // Each build's single images in a directory of their own, emptied first: compare pairs every image it finds there.
    const own = (label) => path.join(work, `spacing-${label}`)
    for (const label of ['before', 'after']) fs.rmSync(own(label), { recursive: true, force: true })
    for (const [label, dir, port] of [['before', beforeDir, PORT], ['after', afterDir, PORT + 1]]) {
      const stopOpen = await lib.startPreview(port, MOCK, dir)
      const stopKeyed = await lib.startPreview(port + 4, KEYED, dir)
      try {
        const list = []
        for (const s of states(monitor)) {
          if (only.length && !only.includes(s.name)) continue
          const origin = `http://127.0.0.1:${s.keyed ? port + 4 : port}`
          for (const width of [1440, 400]) list.push({ name: `${s.name}-${width}`, url: origin + s.url, width, height: width === 1440 ? 900 : 1000, scale: 1, steps: s.steps })
          // 360 and 320 px with a finger for the views the second review measured there (N2, N5): the lists, a monitor, a dashboard, Help.
          if (NARROW.test(s.name)) for (const width of [360, 320]) list.push({ name: `${s.name}-${width}-coarse`, url: origin + s.url, width, height: 1000, scale: 1, coarse: true, steps: s.steps })
        }
        scenario(label, path.join(work, `scenario-${label}.json`), own(label), list)
        if (label === 'after' && !only.length) {
          const set = []
          for (const [name, url, steps, heights, keyed] of composed(monitor)) {
            const origin = `http://127.0.0.1:${keyed ? port + 4 : port}`
            set.push({ name: `${name}-1500`, url: origin + url, width: 1500, height: heights[1500], scale: 1, steps })
            set.push({ name: `${name}-400-coarse`, url: origin + url, width: 400, height: heights[400], scale: 1, coarse: true, measure: true, steps })
            set.push({ name: `${name}-360-coarse`, url: origin + url, width: 360, height: heights[400], scale: 1, coarse: true, measure: true, steps })
          }
          const out = path.join(review, 'compose')
          if (fs.existsSync(out)) for (const f of fs.readdirSync(out)) if (f.endsWith('.png')) fs.rmSync(path.join(out, f))
          scenario('compose', path.join(work, 'scenario-compose.json'), out, set)
          encode(out)
        }
      } finally {
        stopOpen()
        stopKeyed()
      }
    }
    if (!only.length && fs.existsSync(compare)) for (const f of fs.readdirSync(compare)) if (f.endsWith('.png')) fs.rmSync(path.join(compare, f))
    const r = spawnSync(process.execPath, [SHOTS, 'compare', own('before'), own('after'), compare, 'Before (main)', 'After (this change)'], { stdio: 'inherit', cwd: lib.ROOT })
    if (r.status !== 0) throw new Error('shots.mjs compare failed')
    encode(compare)
    console.log(`${fs.readdirSync(compare).filter((f) => f.endsWith('.png')).length} pairs in ${compare}`)
  } finally {
    for (const s of stops) s()
  }
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
