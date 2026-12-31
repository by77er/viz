/**
 * How a dry run is asked for, the same in every viz API that writes (control's and the monitors').
 *
 * Every write can be asked what it would do. Somebody who meant to look and wrote it another way
 * must not find the change made, so nothing is guessed:
 *
 * - `"dryRun": true` in the JSON body or `?dryRun=true` in the query is a dry run, for every write,
 *   a DELETE too; `false`, or nothing, makes the change;
 * - any other value is refused, in either place: `"true"`, `1`, `TRUE`, an empty one;
 * - so is the name spelled another way (`dryrun`, `dry_run`, `dry-run`);
 * - so is `true` in one place and `false` in the other.
 *
 * The name may be sent more than once, as long as every value is the same. A service that refuses other
 * parameters that are sent twice, as control does, leaves this one to this rule. (Of a field that is twice in a JSON
 * body only the last is seen: the parser has dropped the first before anybody can compare them.)
 *
 * A refusal is a 422 and changes nothing. A service calls `readDryRun` in one place, for every
 * write and before any handler runs, and puts what it returns into its own form of error.
 */

/** What is wrong with the way a dry run was asked for. */
export interface DryRunProblem {
  /** The name as it was sent. */
  path: string
  message: string
  /** What to do about it, as a sentence; the same for every problem. */
  fix: string
}

export type DryRun = { ok: true; dryRun: boolean } | { ok: false; problems: DryRunProblem[] }

export const DRY_RUN_FIX = 'Send "dryRun": true in the body, or ?dryRun=true in the query, to see what would happen. Leave it out to make the change.'

/**
 * Whether a write is a dry run.
 *
 * `query`: every parameter, a repeated name each time it was sent (a `URLSearchParams` as it is).
 * `body`: the fields of the JSON body, `{}` when there is none. A body that is not an object cannot
 * hold the field, so the service refuses it before it asks.
 */
export function readDryRun(query: Iterable<readonly [string, string]>, body: Readonly<Record<string, unknown>>): DryRun {
  const given = new Set<boolean>()
  const problems: DryRunProblem[] = []
  const inQuery = [...query].map(([k, v]): [string, unknown] => [k, v === 'true' ? true : v === 'false' ? false : v])
  for (const [name, value] of [...inQuery, ...Object.entries(body)]) {
    if (name.replace(/[^a-z]/gi, '').toLowerCase() !== 'dryrun') continue
    if (name !== 'dryRun') problems.push({ path: name, message: `unknown field "${name}"; a dry run is asked for with "dryRun"`, fix: DRY_RUN_FIX })
    else if (typeof value !== 'boolean') problems.push({ path: name, message: 'dryRun must be true or false', fix: DRY_RUN_FIX })
    else given.add(value)
  }
  if (given.size === 2) problems.push({ path: 'dryRun', message: 'dryRun is given as true and as false', fix: DRY_RUN_FIX })
  return problems.length > 0 ? { ok: false, problems } : { ok: true, dryRun: given.has(true) }
}
