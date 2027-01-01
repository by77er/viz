/**
 * Settings that reach a component as text or JSON (a Worker's vars, a `configure` call), read strictly.
 * Unset keeps the default. Anything else that is not what the setting takes throws, naming it, so a
 * mistyped setting is noticed where it is made. Read loosely it would do harm in silence: `"16 MiB"`
 * is no number, no comparison with it holds, and the limit it was meant to set is gone.
 */

/** `value`, if it is a whole number from `min` to `max`; else throws. */
export function wholeNumber(name: string, value: unknown, min = 1, max = Number.MAX_SAFE_INTEGER): number {
  if (Number.isSafeInteger(value) && (value as number) >= min && (value as number) <= max) return value as number
  const shown = typeof value === 'number' ? String(value) : String(JSON.stringify(value)).slice(0, 64)
  throw new Error(`${name} must be a whole number ${max === Number.MAX_SAFE_INTEGER ? `of at least ${min}` : `from ${min} to ${max}`}, not ${shown}`)
}

/**
 * A var that holds a whole number of at least 1, in digits (`Number` also takes `''`, `' 7'`, `'0x10'`
 * and `'1e3'`); `fallback` when it is not set.
 */
export function numberVar(name: string, value: string | undefined, fallback: number): number {
  if (value === undefined) return fallback
  return wholeNumber(name, typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value)
}

/** What each field of an options object takes: returns the value, or throws naming the field. */
export type Fields<T> = { [K in keyof T]-?: (name: string, value: unknown) => T[K] }

/** The fields of `value`, an object, each checked; a field that `fields` does not have is refused. */
export function options<T extends object>(name: string, value: unknown, fields: Fields<T>): Partial<T> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error(`${name} must be an object`)
  const out: Partial<T> = {}
  for (const [k, v] of Object.entries(value)) {
    if (!Object.hasOwn(fields, k)) throw new Error(`${name} has no field ${JSON.stringify(k.slice(0, 64))}; it takes ${Object.keys(fields).join(', ')}`)
    out[k as keyof T] = fields[k as keyof T](`${name}.${k}`, v)
  }
  return out
}

/** A var that holds a JSON object of options; none when it is not set or empty. */
export function optionsVar<T extends object>(name: string, value: string | undefined, fields: Fields<T>): Partial<T> {
  if (!value) return {}
  let parsed: unknown
  try {
    parsed = JSON.parse(value)
  } catch {
    throw new Error(`${name} is not JSON`)
  }
  return options(name, parsed, fields)
}
