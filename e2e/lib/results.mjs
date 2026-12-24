// The outcome of a run, from node:test's junit report: one row per test, whose name starts with
// the id of a row of the functionality matrix (`ING-04 …`).
const unescape = (s) => s.replace(/&(lt|gt|quot|apos|amp|#10);/g, (_, e) => ({ lt: '<', gt: '>', quot: '"', apos: "'", amp: '&', '#10': '\n' })[e])

/**
 * junit XML → `{ passed, failed, todo, fixed, skipped, tests: [{ id, name, file, outcome, seconds, note? }] }`.
 * `todo`: a known defect, as expected; `fixed`: marked as one, but its test passes, so the marker is stale.
 */
export function summarise(xml) {
  const tests = []
  for (const m of xml.matchAll(/<testcase\b([^>]*?)(\/>|>([\s\S]*?)<\/testcase>)/g)) {
    const attr = (k) => { const x = new RegExp(`\\b${k}="([^"]*)"`).exec(m[1]); return x ? unescape(x[1]) : null }
    const inner = m[3] ?? ''
    const name = attr('name') ?? ''
    // node:test writes a `todo` test as skipped with type="todo", with a <failure> beside it when its body failed.
    const skipped = /<skipped\b([^>]*)>/.exec(inner)
    const failed = /<failure\b/.test(inner)
    const outcome = !skipped ? (failed ? 'failed' : 'passed') : !/type="todo"/.test(skipped[1]) ? 'skipped' : failed ? 'todo' : 'fixed'
    const note = skipped ? /message="([^"]*)"/.exec(skipped[1])?.[1] : /<failure\b[^>]*message="([^"]*)"/.exec(inner)?.[1]
    tests.push({ id: /^[A-Z]+-\d+[a-z]?/.exec(name)?.[0] ?? null, name, file: attr('file')?.replace(/^.*\/suites\//, '') ?? null, outcome, seconds: Math.round(Number(attr('time') ?? 0) * 10) / 10, ...(note ? { note: unescape(note).slice(0, 400) } : {}) })
  }
  const count = (o) => tests.filter((t) => t.outcome === o).length
  return { passed: count('passed'), failed: count('failed'), todo: count('todo'), fixed: count('fixed'), skipped: count('skipped'), tests }
}
