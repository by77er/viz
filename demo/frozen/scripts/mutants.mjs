// Breaks, one at a time: the frozen Worker's safety properties (it ends at EXPIRES_AT, writes nothing, says "not in this
// recording" instead of failing, answers as of its instant, says in every document what it is, and refuses a build whose instants
// disagree), and the recorder's (no key and no key's id is recorded, and the answers are of the instant). Runs the suite for each
// and reports which test caught it. It edits frozen/ in place: run it in a copy (../../scripts/mutate.mjs says how to make one).
//
//   node frozen/scripts/mutants.mjs [name filter]
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { nodeTestFailures, runMutants, vitestFailures } from '../../scripts/mutate.mjs'

const FROZEN = join(dirname(fileURLToPath(import.meta.url)), '..')

/** [name, text in the file, what replaces it, file under frozen/] */
const MUTANTS = [
  ['expiry: the API never ends', '  if (now >= f.expiresAt) return failure(RECORDING_ENDED', '  if (false) return failure(RECORDING_ENDED', 'src/api.ts'],
  ['expiry: the instant of expiry still answers (> for >=)', '  if (now >= f.expiresAt) return failure(RECORDING_ENDED', '  if (now > f.expiresAt) return failure(RECORDING_ENDED', 'src/api.ts'],
  ['expiry: the app\'s files are served after it', '    if (now >= f.expiresAt) {', '    if (false) {', 'src/worker.ts'],
  ['expiry: a deployment without a readable EXPIRES_AT runs for ever', "  if (!Number.isFinite(expiresAt)) throw new Error", "  if (false) throw new Error", 'src/worker.ts'],
  ['read-only: a write reaches the recorded answers', "  if (req.method !== 'GET' && req.method !== 'HEAD') return readOnly()", '', 'src/api.ts'],
  ['read-only: the engine routes take any method', "  const methods = kind === 'values' ? ['GET', 'HEAD'] : ['GET', 'HEAD', 'POST']", "  const methods = ['GET', 'HEAD', 'POST', 'PUT', 'DELETE']", 'src/api.ts'],
  ['truthful: an unrecorded read is a fault (500)', '  [NOT_RECORDED]: 404,', '  [NOT_RECORDED]: 500,', 'src/api.ts'],
  ['truthful: an unrecorded read is an empty success', 'const notRecorded = (path: string) => failure(', 'const notRecorded = (path: string) => (void path, json(200, \'{"status":"success","data":[]}\')) || failure(', 'src/api.ts'],
  ['frozen: an instant query with no time is evaluated now', '      const time = t === null || t === \'\' ? f.frozenAt : parseTime', '      const time = t === null || t === \'\' ? Date.now() : parseTime', 'src/api.ts'],
  ['frozen: the descriptor drops the instant', 'frozenAt: iso(f.frozenAt), ', '', 'src/api.ts'],
  ['frozen: a build whose instants disagree is served', '  if (!Number.isFinite(at) || Date.parse(rec.frozenAt) !== at || manifest.frozenAt !== at) throw', '  if (!Number.isFinite(at)) throw', 'src/worker.ts'],
  ['recording: parameters are looked up in the order sent', '  params.sort((a, b) => (a.k < b.k ? -1 : a.k > b.k ? 1 : a.i - b.i))\n', '', 'src/api.ts'],
  ['recording: the rules filter ignores the type', "(type === null || r.type === (type === 'alert' ? 'alerting' : 'recording'))", 'true', 'src/api.ts'],
  ['recording: the dashboards filter ignores the tag', '  if (tag) items = items.filter(', '  if (false) items = items.filter(', 'src/api.ts'],
  ['cost: the engine routes are not limited', '      if (now < f.expiresAt && env.QUERY_RATE && ENGINE_PATHS.test(path)) {', '      if (false) {', 'src/worker.ts'],
  ['truthful: the end is said as an ISO timestamp', '  return `A recording of a made-up shop, shown until ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}, ${hm} UTC. Nothing is served here any more.`', '  return `A recording of a made-up shop, shown until ${d.toISOString()}.`', 'src/api.ts'],
  ['ended: the page has no viewport, so a phone shrinks it', '<meta name="viewport" content="width=device-width, initial-scale=1">', '', 'src/pages.ts'],
  ['ended: the page is plain text', "  'Content-Type': 'text/html; charset=utf-8',", "  'Content-Type': 'text/plain; charset=utf-8',", 'src/pages.ts'],
  ['ended: a colour is typed by hand, not the token', '--ink:${ink[t]}', '--ink:#000000', 'src/pages.ts'],
  ['ended: the dark theme gets the light colours', '`@media (prefers-color-scheme:dark){:root{${vars(\'dark\')}}}`', '`@media (prefers-color-scheme:dark){:root{${vars(\'light\')}}}`', 'src/pages.ts'],
  ['ended: the text is not at body size', "${font(typeStyle('body'))}", "${font(typeStyle('small'))}", 'src/pages.ts'],
  ['ended: its font is not served after the end', '      if (path === PAGE_FONT_PATH && (request.method === \'GET\' || request.method === \'HEAD\')) return file(env, request, path, serve.headers.asset)\n', '', 'src/worker.ts'],
  ['ended: the API\'s paths get the page, not their JSON', "    if (path.startsWith('/api/') || path.startsWith('/loki/')) {", "    if (now < f.expiresAt && (path.startsWith('/api/') || path.startsWith('/loki/'))) {", 'src/worker.ts'],
  ['descriptor: the example queries are left out', ', examples: EXAMPLES }', ' }', 'src/api.ts'],
  ['descriptor: where the metrics begin is left out', 'heldFrom: iso(f.heldFrom), ', '', 'src/api.ts'],
  ['notice: the shop is not said to be made up', "export const NOTICE = 'A made-up shop in a payments outage'", "export const NOTICE = 'A shop in a payments outage'", 'src/api.ts'],
  ['notice: that something is wrong goes unsaid', "export const NOTICE = 'A made-up shop in a payments outage'", "export const NOTICE = 'A made-up shop, as a recording'", 'src/api.ts'],
  ['ended: the wide gutter is the narrow one', "padding:${length(space, 'space-8')} ${length(space, 'space-6')}", "padding:${length(space, 'space-8')} ${length(space, 'space-4')}", 'src/pages.ts'],
  ['ended: the gutter does not narrow on a phone', "    `@media (max-width:${narrow}){main{padding-inline:${length(space, 'space-4')}}}`,\n", '', 'src/pages.ts'],
  ['ended: the sentence says "this demo" again, not that the shop is made up', 'A recording of a made-up shop, shown until', 'This demo was a recording of the demo shop, shown until', 'src/api.ts'],
  ['ended: the page leads nowhere', "links: [{ words: 'Go to viz', href: `${product}/` }, { words: 'Read its documentation', href: `${product}/docs` }]", 'links: []', 'src/pages.ts'],
  ['pages: a link is smaller than a finger', ";min-height:${length(size, 'control-touch')}", '', 'src/pages.ts'],
  ['no page: an unknown address is bare text', '    return ownPage(request, 404, notFoundPage())', "    return text(404, 'not found\\n')", 'src/worker.ts'],
  ['no page: an unknown address says that the demo has ended', '    return ownPage(request, 404, notFoundPage())', '    return ownPage(request, 404, endedPage(endedText(f.expiresAt), env.DOCS_ORIGIN))', 'src/worker.ts'],
  ['no page: its font is not served', '    if (path === PAGE_FONT_PATH) return file(env, request, path, serve.headers.asset)\n', '', 'src/worker.ts'],
  ['files: a document is served without the robots header', "  for (const [k, v] of Object.entries(NO_INDEX)) out.set(k, v)\n", '', 'src/worker.ts'],
  ['document: it does not say that this is a recording', '  if (page.status !== 200 || request.method === \'HEAD\') return page\n', '  return page\n', 'src/worker.ts'],
  ['document: the descriptor\'s quotes end its attribute', ".replace(/\"/g, '&quot;')", '', 'src/worker.ts'],
  ['document: the app looks for another name than the Worker writes', '`<meta name="${RECORDING_META}" content=', '`<meta name="recording" content=', 'src/worker.ts'],
  ['site: the documentation\'s paths are not found', '    if (isSite(path)) return text(302, \'\', { Location: env.DOCS_ORIGIN + path })\n', '', 'src/worker.ts'],
  ['site: the demo\'s robots.txt is viz\'s, which welcomes crawlers', "path !== '/robots.txt' && ", '', 'src/worker.ts'],
  ['site: a request to an MCP server is not answered as one', "    if (path === '/mcp') return", "    if (path === '/no-mcp') return", 'src/worker.ts'],
  ['recorder: a key\'s id stays in who did something', '    for (const [subject, name] of Object.entries(names)) body = body.replaceAll(`"${subject}"`, JSON.stringify(name))\n', '', 'scripts/record.mjs'],
  ['recorder: a key is named only by control\'s subject for it', "    names[`key:${k.split('_')[1]}`] = who.name\n", '', 'scripts/record.mjs'],
  ['recorder: a key id that has no name is recorded', "      : /\"key:/.test(body) ? 'names a key by its id'\n", '', 'scripts/record.mjs'],
  ['recorder: something shaped like a key is recorded', "      : KEY_RE.test(body) ? 'holds something shaped like a viz key'\n", '', 'scripts/record.mjs'],
  ['recorder: the stage\'s address is recorded', "      : /\\.workers\\.dev/.test(body) ? 'holds a workers.dev address'\n", '', 'scripts/record.mjs'],
  ['recorder: an answer that failed is recorded', "      status !== 200 ? `answered HTTP ${status}`\n      :", '     ', 'scripts/record.mjs'],
  ['recorder: it does not wait for the instant', '  await clock.sleep(Math.max(0, T - clock.now()))\n', '', 'scripts/record.mjs'],
  ['recorder: nobody reads the monitors before the instant', "    await once(key('reader.key'), '/api/v1/monitors?filter=all')\n", '', 'scripts/record.mjs'],
  ['recorder: a request that fails is not asked again', '    for (const wait of RETRY_MS) {\n', '    for (const wait of []) {\n', 'scripts/record.mjs'],
  ['recorder: a request without an answer ends the recording', "      return { path, status: 0, type: '', body: `no answer: ${e?.message ?? e}` }\n", '      throw e\n', 'scripts/record.mjs'],
  ['recorder: an evaluation of long ago goes unsaid', '  for (const m of list) if (m.lastEvaluationMs !== null && T - m.lastEvaluationMs > 2 * m.intervalMs)', '  for (const m of list) if (false)', 'scripts/record.mjs'],
  ['recorder: it does not wait for the last minute\'s data', '  await clock.sleep(Math.max(0, T + settleMs - clock.now()))\n', '', 'scripts/record.mjs'],
  ['recorder: a list and documents of two evaluations are taken', '    if (whole) break\n', '    break\n', 'scripts/record.mjs'],
  ['recording: its dashboards say something else than the catalogue', 'In this outage about 25 more each minute', 'In this outage about 60 more each minute', '../src/catalog.ts'],
  ['reword: the spec stays as it was', '...headOf(spec) }, spec })', '...headOf(spec) } })', 'scripts/reword.mjs'],
  ['reword: the list keeps the old words', "    list.items = list.items.map((d) => (d.id === id ? { ...d, ...headOf(spec) } : d))\n", '', 'scripts/reword.mjs'],
  ['reword: the revision number moves', "{ ...doc, dashboard:", "{ ...doc, number: doc.number + 1, dashboard:", 'scripts/reword.mjs'],
  ['reword: a dashboard the recording does not hold is passed over', '  if (held.join() !== wanted.join()) throw', '  if (false) throw', 'scripts/reword.mjs'],
  ['recorder: a scene with nothing firing goes unsaid', "  if (!list.some((m) => m.state === 'firing')) problems.push('no monitor is firing')\n", '', 'scripts/record.mjs'],
]

const recorder = () => nodeTestFailures(FROZEN, 'test/record.test.mjs')
const worker = () => vitestFailures(join(FROZEN, '..'), '--config', 'frozen/vitest.config.ts')
process.exit(runMutants({ root: FROZEN, mutants: MUTANTS, suiteOf: (file) => (file.startsWith('scripts/') ? recorder : worker), filter: process.argv[2] }))
