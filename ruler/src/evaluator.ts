/**
 * Evaluator plumbing: the adapter from the single-call form to the batch form, and the
 * permissive stand-in for save-time PromQL validation.
 */
import type { PromMatrix, PromScalar, PromVector } from '../../contracts/engine'
import type { BatchEvaluator, EvalRequest, EvalResult, Evaluator, Validator } from '../contracts-proposal/rules.v2'

export function errorText(e: unknown): string {
  return (e instanceof Error ? e.message : String(e)).slice(0, 500)
}

/** One request answered by instant evaluations: one, or one for each time of its `range`, put together as a matrix. */
export async function answer(single: Evaluator, r: EvalRequest): Promise<PromVector | PromScalar | PromMatrix> {
  if (!r.range) return single.instant(r.promql, r.timeMs)
  const series = new Map<string, PromMatrix['result'][number]>()
  for (let t = r.range.startMs; t <= r.timeMs; t += r.range.stepMs) {
    const v = await single.instant(r.promql, t)
    const points = v.resultType === 'vector' ? v.result : [{ metric: {}, value: v.result }]
    for (const { metric, value } of points) {
      const key = JSON.stringify(Object.entries(metric).sort())
      let s = series.get(key)
      if (!s) series.set(key, (s = { metric, values: [] }))
      s.values.push([t / 1000, value[1]])
    }
  }
  return { resultType: 'matrix', result: [...series.values()] }
}

/**
 * A `BatchEvaluator` over an `Evaluator` that takes one expression per call.
 *
 * Requests run one after another, in order, which is what a caller that depended on the
 * single-call form saw. A request that throws fails alone. When `signal` aborts, the request
 * in flight and every later one fail with the abort reason and the results gathered so far
 * are returned at once.
 */
export function batchFromSingle(single: Evaluator): BatchEvaluator {
  return {
    async evaluate(requests: EvalRequest[], opts?: { signal?: AbortSignal }): Promise<EvalResult[]> {
      const signal = opts?.signal
      let onAbort: (() => void) | undefined
      const aborted = new Promise<never>((_, reject) => {
        if (!signal) return
        if (signal.aborted) return reject(signal.reason)
        onAbort = () => reject(signal.reason)
        signal.addEventListener('abort', onAbort, { once: true })
      })
      aborted.catch(() => {})
      const out: EvalResult[] = []
      try {
        for (const r of requests) {
          const started = Date.now()
          try {
            if (signal?.aborted) throw signal.reason
            const result = await Promise.race([answer(single, r), aborted])
            out.push({ id: r.id, ok: true, result, durationMs: Date.now() - started })
          } catch (e) {
            out.push({ id: r.id, ok: false, error: errorText(e), durationMs: Date.now() - started })
          }
        }
      } finally {
        if (signal && onAbort) signal.removeEventListener('abort', onAbort)
      }
      return out
    },
  }
}

/**
 * Stands in for the engine's validator until its binding exists. It accepts every
 * non-empty expression and reports no selectors, so a syntactically wrong expression is
 * still found only at its first evaluation (`health: err` with the engine's message).
 */
export const permissiveValidator: Validator = {
  async check(promql) {
    if (promql.trim() === '') return { ok: false, errors: [{ message: 'expression is empty', fix: 'Give the PromQL expression to evaluate.' }], selectors: [] }
    return { ok: true, errors: [], selectors: [] }
  },
}
