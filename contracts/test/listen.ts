/**
 * For tests: what viz logs. `listen()` takes what is printed from here on away from the console:
 * `lines`, those of `say` (contracts/say.ts), parsed, each with the level it was printed at, and
 * `raw`, everything as text. `stop` gives the console back.
 */
export interface Line {
  readonly event: string
  readonly level: 'log' | 'error'
  readonly [field: string]: unknown
}

export function listen(): { lines: Line[]; raw: string[]; stop: () => void } {
  const lines: Line[] = []
  const raw: string[] = []
  const was = { log: console.log, info: console.info, warn: console.warn, error: console.error }
  for (const level of ['log', 'info', 'warn', 'error'] as const) {
    console[level] = (...args: unknown[]) => {
      const text = args.map((a) => (a instanceof Error ? String(a.stack) : typeof a === 'string' ? a : JSON.stringify(a))).join(' ')
      raw.push(text)
      if (text.startsWith('{"event":')) lines.push({ level, ...(JSON.parse(text) as object) } as Line)
    }
  }
  return { lines, raw, stop: () => void Object.assign(console, was) }
}
