// contracts/regex.ts against Go's regexp, on expressions made by chance:
//   node --experimental-transform-types ruler/scripts/regex-diff.mjs [seed] [expressions]
// `--fixture` writes test/fixtures/regex-go.json, the small table the tests hold the module to.
import { spawn } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { createInterface } from 'node:readline'
import { Expression, matchesEmpty, RegexError } from '../../contracts/regex.ts'

const fixture = process.argv.includes('--fixture')
const [seed = '1', n = fixture ? '250' : '100000'] = process.argv.slice(2).filter((a) => !a.startsWith('--'))
const here = new URL('.', import.meta.url).pathname
const go = spawn('go', ['run', 'main.go', '-seed', seed, '-n', n], { cwd: `${here}regex-go`, stdio: ['ignore', 'pipe', 'inherit'] })
if (fixture) {
  const lines = []
  for await (const line of createInterface({ input: go.stdout })) lines.push(line)
  writeFileSync(`${here}../test/fixtures/regex-go.json`, `[\n${lines.join(',\n')}\n]\n`)
} else {
  const count = { expressions: 0, refused: 0, answers: 0, matched: 0, 'too large here': 0, 'without a table': 0, different: 0 }
  for await (const line of createInterface({ input: go.stdout })) {
    const { p, ok, t = [], m = '' } = JSON.parse(line)
    count.expressions++
    if (!ok) count.refused++
    const differs = (what) => {
      if (++count.different <= 20) console.log(JSON.stringify(p), what)
    }
    let read
    try {
      read = new Expression(p)
    } catch (e) {
      if (!(e instanceof RegexError)) throw e
      if (/states with its repetitions/.test(e.message)) count['too large here']++
      else if (ok) differs(`refused: ${e.message}`)
      continue
    }
    if (!ok) {
      differs('accepted; Go refuses it')
      continue
    }
    // By its states and by its table, as far as it has one.
    const { table } = read.table()
    if (!table && read.plain.by === 'states') count['without a table']++
    if (matchesEmpty(p) !== read.plain.match('')) differs('on the empty text')
    for (const re of table ? [read.plain, table] : [read.plain]) {
      t.forEach((text, i) => {
        count.answers++
        const matched = re.match(text)
        if (matched && re === read.plain) count.matched++
        if (matched !== (m[i] === '1')) differs(`${re.by}: ${JSON.stringify(text)}: ${matched}`)
      })
    }
  }
  console.log(count)
  process.exitCode = count.different === 0 ? 0 : 1
}
go.on('exit', (code) => code && process.exit(code))
