// The platform review's findings are tracked: each is repaired, has a `todo` test in suites/, or is a row of open.md with the reason
// why no such test can show it (design/reviews/platform-2026-12/README.md). STATUS.md has those that matter most. Reads files only.
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'

const reports = join(import.meta.dirname, '..', '..', 'design', 'reviews', 'platform-2026-12')
const suites = join(import.meta.dirname, '..', 'suites')
const ID = /\b[A-Z]{3}-F\d+\b/g
const read = (dir, name) => readFileSync(join(dir, name), 'utf8')

/** Finding → whether its report says "Repaired". A finding is a heading or a list item that begins with its number; it ends where the next one, or a heading, begins. */
function findings() {
  const found = new Map()
  for (const name of readdirSync(reports).filter((n) => n.endsWith('.md') && n !== 'open.md')) {
    for (const part of read(reports, name).split(/^(?=#{1,4} |- \*\*[A-Z]{3}-F\d)/m)) {
      const id = /^(?:#{1,4} |- \*\*)([A-Z]{3}-F\d+)\b/.exec(part)?.[1]
      if (!id) continue
      assert.ok(!found.has(id), `${id} is described twice, the second time in ${name}`)
      found.set(id, /\brepaired in #\d+|\*\*Repaired\b/i.test(part))
    }
  }
  return found
}
/** The blockers and majors: their headings say so. */
const heavy = () => new Set(readdirSync(reports).flatMap((n) => read(reports, n).split('\n')).flatMap((l) => /^(?:#{1,4} |- \*\*)([A-Z]{3}-F\d+)\b.{0,12}\b(?:major|blocker)\b/i.exec(l)?.[1] ?? []))
/** The findings that a `todo` test names. */
const marked = () => new Set(readdirSync(suites).flatMap((n) => read(suites, n).split('\n').filter((l) => /\btodo:/.test(l)).flatMap((l) => l.slice(l.indexOf('todo:')).match(ID) ?? [])))
/** The findings with a row in open.md. */
const listed = () => new Set(read(reports, 'open.md').split('\n').filter((l) => l.startsWith('| ')).flatMap((l) => l.split('|')[1].match(ID) ?? []))

test('every finding of the platform review is repaired, marked by a todo test, or listed as open', () => {
  const [all, todo, open] = [findings(), marked(), listed()]
  assert.ok(all.size > 100, `only ${all.size} findings read`)
  assert.deepEqual([...all].filter(([id, repaired]) => !repaired && !todo.has(id) && !open.has(id)).map(([id]) => id), [], 'open, and nothing tracks them')
  assert.deepEqual([...todo, ...open].filter((id) => !all.has(id)), [], 'tracked, and no report has them')
  assert.deepEqual([...todo, ...open].filter((id) => all.get(id)), [], 'repaired, and still marked or listed')
  assert.deepEqual([...open].filter((id) => todo.has(id)), [], 'listed as having no test, and a test names them')
})

test('STATUS.md names every blocker and major that is open, and nothing that is repaired', () => {
  const [all, serious] = [findings(), heavy()]
  const named = new Set(readFileSync(join(import.meta.dirname, '..', '..', 'STATUS.md'), 'utf8').match(ID))
  assert.ok(serious.size > 50, `only ${serious.size} blockers and majors read`)
  assert.deepEqual([...all].filter(([id, repaired]) => !repaired && serious.has(id) && !named.has(id)).map(([id]) => id), [], 'open, and not in STATUS.md')
  assert.deepEqual([...named].filter((id) => all.get(id) !== false), [], 'in STATUS.md, and repaired or unknown')
})
