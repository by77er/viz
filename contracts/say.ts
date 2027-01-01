/**
 * What the data path logs (Workers Logs): one JSON object a line, `event` first, so that lines are
 * found and counted by their fields. `stack/README.md`, "What it logs", lists the events; why they
 * are as they are is design/DECISIONS.md D113.
 *
 * One rule for what a line may hold: names that viz gives (tenants, shards, tables, days, object
 * keys), counts, times, and words from closed lists in the code. Nothing a tenant sent, the names of
 * its metrics and labels included; and so never the text of an exception, which can quote it. `fault`
 * says of an exception what the rule allows.
 *
 * A failure that lasts is said when it starts, when it changes and when it is over, not at every try:
 * `turn` tells which of them it is, and `sayTurn` keeps what it needs for that in a Durable Object.
 */

export type Field = string | number | boolean | null | undefined | readonly Field[] | { readonly [name: string]: Field }
export interface Fields {
  readonly [name: string]: Field
}

/** One line. At level `error` unless told otherwise, or it says that something is over. */
export function say(event: string, fields: Fields, level: 'log' | 'error' = 'error'): void {
  console[fields.state === 'over' ? 'log' : level](lineOf(event, fields))
}

/** The line `say` prints. The rule once more: a string that is not one word is no name viz gives, and is left out, `text` aside (`fault`). */
export const lineOf = (event: string, fields: Fields): string =>
  JSON.stringify({ event, ...fields }, (k, v: unknown) => (typeof v === 'string' && k !== 'text' && !/^[\w.:/=+@,-]{0,1100}$/.test(v) ? '(not printed)' : v))

/** A time in a line. */
export const iso = (ms: number): string => new Date(ms).toISOString()

/** An error whose text may be logged, as `text`: viz wrote it, from names it gives and counts alone. */
export class PlainError extends Error {}

/** What is left of a `SchemaTooNewError` (schema.ts) on the other side of a call to a Durable Object: its text, of names and numbers. */
const TOO_NEW = /^schema_too_new: [\w.]+ storage is at version \d+ \(readable from \d+\); this code knows up to \d+\. Retry in \d+ s\.$/

/** The texts of R2's binding: the method, what went wrong, the number in brackets. Any other text may end in a number that a tenant sent. */
const R2_ERROR = /^(?:head|get|put|delete|list|createMultipartUpload|uploadPart|completeMultipartUpload|abortMultipartUpload): .*\((\d{4,6})\)$/s

/** What a line says of an exception. */
export interface Fault {
  /** Its class. */
  error: string
  /** Where it was thrown, `function@file:line:column`, if its stack says so. */
  at?: string
  /** R2's error number, such as 10001, of a text in R2's own form (`R2_ERROR`). */
  code?: number
  /** Marks the runtime sets: thrown by a Durable Object, by an overloaded one, by one whose call may be made again. */
  remote?: true
  overloaded?: true
  retryable?: true
  /** The text of a `PlainError`, or that a component's storage was written by a newer release. */
  text?: string
}

export function fault(e: unknown): Fault {
  if (!(e instanceof Error)) return { error: typeof e }
  const name = e.name !== 'Error' ? e.name : e.constructor.name
  const out: Fault = { error: /^\w{1,64}$/.test(name) ? name : 'Error' }
  // A stack starts with the error's name and text; the text may span lines, and look like a frame.
  const header = e.message === '' ? e.name : `${e.name}: ${e.message}`
  const frame = e.stack?.startsWith(header) ? /^\s+at (?:async )?(?:(?:new )?([\w$.#<>]+) .*?)?\(?([^\s()]+:\d+:\d+)\)?$/m.exec(e.stack.slice(header.length)) : null
  if (frame) out.at = `${(frame[1] ?? '').replace(/[^\w.]/g, '')}@${frame[2]!.split('/').pop()}`
  const code = R2_ERROR.exec(e.message)
  if (code) out.code = Number(code[1])
  for (const mark of ['remote', 'overloaded', 'retryable'] as const) if ((e as unknown as Record<string, unknown>)[mark] === true) out[mark] = true
  if (e instanceof PlainError || TOO_NEW.test(e.message)) out.text = e.message
  return out
}

/** What is remembered of a failure that lasts: what was last said to be wrong, and since when something is (milliseconds). */
export interface Trouble {
  what: string
  since: number
}

/**
 * What to say of a failure that lasts, given what is remembered of it and what is wrong now (null:
 * nothing), and what to remember from here on. Null: there is nothing new to say.
 */
export function turn(before: Trouble | null, what: string | null, now: number): { state: 'starts' | 'changes' | 'over'; since: string; after: Trouble | null } | null {
  if (what === (before?.what ?? null)) return null
  const since = before?.since ?? now
  return { state: before === null ? 'starts' : what === null ? 'over' : 'changes', since: iso(since), after: what === null ? null : { what, since } }
}

/** Where a Durable Object remembers them, a row each while it lasts. Its schema creates the table in a migration of its own. */
export const TROUBLE_TABLE = `CREATE TABLE IF NOT EXISTS trouble (subject TEXT PRIMARY KEY, what TEXT NOT NULL, since INTEGER NOT NULL)`

/**
 * Say of the failure `subject` that it starts, changes or is over, once each. `wrong` is what is wrong
 * now: an exception, or a word for it, or null when nothing is. Two exceptions are the same failure if
 * their texts are, or, where the text may not be printed, their classes: one outage is met at many places.
 * It never throws: where the storage is what fails, nothing is remembered and it is said at every try.
 */
export function sayTurn(sql: SqlStorage, event: string, subject: string, wrong: unknown, fields: Fields, now = Date.now()): void {
  const f = wrong === null || typeof wrong === 'string' ? null : fault(wrong)
  let before: Trouble | null = null
  try {
    before = sql.exec<{ what: string; since: number }>(`SELECT what, since FROM trouble WHERE subject = ?`, subject).toArray()[0] ?? null
  } catch {}
  const t = turn(before, f ? f.text ?? f.error : (wrong as string | null), now)
  if (!t) return
  say(event, { state: t.state, since: t.since, ...f, ...fields })
  try {
    if (t.after) sql.exec(`INSERT OR REPLACE INTO trouble (subject, what, since) VALUES (?, ?, ?)`, subject, t.after.what, t.after.since)
    else sql.exec(`DELETE FROM trouble WHERE subject = ?`, subject)
  } catch {}
}
