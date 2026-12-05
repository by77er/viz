// The operator's ceilings on tenant limits, `LIMIT_CEILINGS` (D85; contracts/BATCH.md "Ingest byte
// rate"). One deployment-wide value (deploy/workers.json `shared_vars`) read by control (which
// refuses a tenant's value above a ceiling) and by edge (which caps the trace and log ingest rates
// where it reads them), and checked by deploy/configure.mjs before a release (D85 re-check, M-6).
// Plain JavaScript so that deploy's Node scripts and the TypeScript Workers share one parser.

/** The fields a tenant's `limits` value may set, and so the fields a ceiling may name. */
export const LIMIT_FIELDS = Object.freeze([
  'active_series', 'samples_per_second',
  'query_max_series', 'query_max_samples', 'query_timeout_seconds', 'query_max_range_days', 'query_concurrency',
  'trace_ingest_bytes_per_second', 'log_ingest_bytes_per_second',
  'trace_query_max_spans', 'trace_query_max_bytes', 'log_query_max_rows', 'log_query_max_bytes',
])

/** The ingest rates (bytes a second), whose absence means "not limited". */
export const INGEST_RATE_FIELDS = Object.freeze(['trace_ingest_bytes_per_second', 'log_ingest_bytes_per_second'])

/** The lowest ingest rate control writes, and the lowest ingest ceiling (D85 review m-4, re-check m-9). */
export const MIN_INGEST_RATE = 1024

/**
 * Parses `LIMIT_CEILINGS`. Unset, empty or `{}`: no ceilings. Otherwise a JSON object whose every
 * key is a limit field and every value a positive safe integer, an ingest rate at least
 * `MIN_INGEST_RATE`. Anything else is an error, never "no ceilings" (fails closed).
 * @param {string | undefined | null} text
 * @returns {{ ok: true, ceilings: Record<string, number> } | { ok: false, error: string }}
 */
export function parseLimitCeilings(text) {
  if (text === undefined || text === null || String(text).trim() === '') return { ok: true, ceilings: {} }
  let v
  try {
    v = JSON.parse(String(text))
  } catch {
    return { ok: false, error: 'LIMIT_CEILINGS is not JSON' }
  }
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return { ok: false, error: 'LIMIT_CEILINGS is not a JSON object' }
  /** @type {Record<string, number>} */
  const ceilings = {}
  for (const [k, n] of Object.entries(v)) {
    if (!LIMIT_FIELDS.includes(k)) return { ok: false, error: `LIMIT_CEILINGS names "${k}", which is not a limit (${LIMIT_FIELDS.join(', ')})` }
    if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < 1) return { ok: false, error: `LIMIT_CEILINGS.${k} must be a positive integer, not ${JSON.stringify(n)}` }
    if (INGEST_RATE_FIELDS.includes(k) && n < MIN_INGEST_RATE) return { ok: false, error: `LIMIT_CEILINGS.${k} must be at least ${MIN_INGEST_RATE} (bytes a second), not ${n}` }
    ceilings[k] = n
  }
  return { ok: true, ceilings }
}
