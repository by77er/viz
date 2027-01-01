/**
 * `frozen.mjs reword`: puts the dashboards of src/catalog.ts, as they read now, into a recording that was made with an earlier
 * wording of them. For a change of words, or of a query that the snapshot answers, a new recording would show nothing else: what
 * the dashboards draw comes from the engine, not from the recording.
 *
 * It changes the document of each dashboard (`spec`, and in its head the name, the intent, the tags and the number of panels that
 * control reads from it) and the same head in the list. Everything else stays byte for byte: who changed it and when, the revision
 * and its number, monitors, rules, traces, logs, the metric reads. It adds and removes no dashboard: that needs a new recording,
 * as does a change to a monitor, whose state and history are of its query.
 */
const LIST = 'GET /api/v1/control/dashboards'
const documentOf = (id) => `${LIST}/${id}`

/** What control says of a dashboard from its spec (control/src/ops-dashboards.ts). */
const headOf = ({ metadata: m, panels }) => ({ name: m.title, intent: m.intent, tags: m.tags ?? [], panels: Object.keys(panels).length })

/** The recording with the dashboards as `specs` has them. Pure: `recording` is not changed. */
export function reworded(recording, specs) {
  const answers = { ...recording.answers }
  const read = (key) => JSON.parse(answers[key].body)
  const write = (key, json) => void (answers[key] = { ...answers[key], body: JSON.stringify(json) })
  const list = read(LIST)
  const held = list.items.map((d) => d.id).sort()
  const wanted = specs.map((s) => s.metadata.id).sort()
  if (held.join() !== wanted.join()) throw new Error(`reword: the recording holds ${held.join(', ')}, the catalogue ${wanted.join(', ')}; that takes a new recording`)
  for (const spec of specs) {
    const { id } = spec.metadata
    const doc = read(documentOf(id))
    write(documentOf(id), { ...doc, dashboard: { ...doc.dashboard, ...headOf(spec) }, spec })
    list.items = list.items.map((d) => (d.id === id ? { ...d, ...headOf(spec) } : d))
  }
  write(LIST, list)
  return { ...recording, answers }
}
