// The `--check` mode of the repository's mutation harnesses: every mutant's edits still apply to the source, each text
// occurring exactly once in the file it names. A mutant whose code has moved on is a check that silently stopped
// running; this finds it in milliseconds. Edits of one mutant are applied in order, in memory: nothing is copied, run or
// written, so it runs in the checkout. deploy/test/mutants-check.test.mjs runs it for every harness of the repository.
//
//   CommonJS:  if (CHECK) require('../../deploy/ci/mutants-check.cjs')(root, mutants)
//   a module:  if (CHECK) (await import('../../deploy/ci/mutants-check.cjs')).default(root, mutants)
// Loaded only with --check, so a harness still runs from a copy that has no deploy/.
const fs = require('node:fs')
const path = require('node:path')

/**
 * Prints each mutant that does not apply and the count, and exits 0 or 1. `mutants`: [{ name, edits: [[file, from, to], …] }],
 * files relative to `root`. `from` may be a function from the old text to the new, for an edit that is not a replacement.
 * `first`: the harness replaces the first of several occurrences, so a text that occurs more than once still applies; it is
 * named as AMBIGUOUS, since a change to the source can make another place the first.
 */
module.exports = function checkMutants(root, mutants, { first = false } = {}) {
  let stale = 0
  for (const { name, edits } of mutants) {
    const texts = new Map()
    const wrong = []
    for (const [file, from, to] of edits) {
      const at = path.resolve(root, file)
      if (!texts.has(at)) texts.set(at, fs.existsSync(at) ? fs.readFileSync(at, 'utf8') : null)
      const text = texts.get(at)
      if (text === null) {
        wrong.push(`${file} does not exist`)
        continue
      }
      let next
      if (typeof from === 'function') {
        try {
          next = from(text)
        } catch (e) {
          wrong.push(`${file}: ${e.message}`)
          continue
        }
      } else {
        const n = text.split(from).length - 1
        if (n === 0 || (n > 1 && !first)) {
          wrong.push(`its text occurs ${n} times in ${file}`)
          continue
        }
        if (n > 1) console.log(`AMBIGUOUS  ${name}: its text occurs ${n} times in ${file}; the first is replaced`)
        next = text.replace(from, () => to)
      }
      if (next === text) wrong.push(`it changes nothing in ${file}`)
      texts.set(at, next)
    }
    if (wrong.length > 0) {
      stale++
      console.log(`STALE  ${name}: ${wrong.join('; ')}`)
    }
  }
  console.log(`${mutants.length - stale} of ${mutants.length} mutants apply`)
  process.exit(stale === 0 && mutants.length > 0 ? 0 : 1)
}
