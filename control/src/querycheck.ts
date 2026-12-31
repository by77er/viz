/**
 * Whether the PromQL of a dashboard that was just written, proposed or tried can be read (CTL-F14, D139).
 *
 * The parser is the query service's, so it is asked: `/api/v1/plan` parses and plans an expression, and
 * does not run it. That happens in the Worker, after the tenant's object has
 * answered: no transaction waits for it, and the answer is the same with a warning more. It is asked with
 * the caller's own credential, so nobody learns more than their key allows. When the service is away, slow,
 * or refuses the key (it needs `read`), the answer says how many queries were not checked, and nothing is refused.
 */
import { type Dashboard, type Issue, resolve } from '../../dashboard/src/index.ts'

/** An expression to check, with its variables filled in, and the place of its query in the spec. */
export interface AskedQuery {
  path: string
  expr: string
}

/** Queries checked for one answer. Each is a request to the query service, which plans it. */
const MOST = 30
/** At once. A Worker called through a service binding spends its caller's six connections (AGENTS.md). */
const AT_ONCE = 3
/**
 * The time each is planned for. Whether an expression can be read does not depend on it, and what a plan costs does:
 * for now, it reads the files that describe the selected series (D138), which takes seconds where there are very many.
 */
const BEFORE_ANY_DATA = '0'
/** For all of them together. An answer that is already right does not wait longer for advice. */
const PATIENCE_MS = 3_000

/** The PromQL of `spec` as it would run with the defaults of its variables; with `before`, only what `before` does not have. */
export function queriesOf(spec: Dashboard, before?: Dashboard): AskedQuery[] {
  const runnable = (d: Dashboard): AskedQuery[] =>
    Object.values(resolve(d, {}).queries).filter((q) => q.lang === 'promql' && q.error === undefined).map((q) => ({ path: `${q.source}/expr`, expr: q.expr }))
  const known = new Set(before ? runnable(before).map((q) => q.expr) : [])
  const seen = new Set<string>()
  return runnable(spec).filter((q) => !known.has(q.expr) && !seen.has(q.path) && seen.add(q.path))
}

type Verdict = Issue | 'fine' | 'not checked'

async function ask(service: Fetcher, authorization: string, q: AskedQuery, signal: AbortSignal): Promise<Verdict> {
  try {
    const res = await service.fetch(
      new Request('https://query.internal/api/v1/plan', {
        method: 'POST',
        headers: { Authorization: authorization, 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json', 'User-Agent': 'viz-control' },
        body: new URLSearchParams({ query: q.expr, time: BEFORE_ANY_DATA }).toString(),
        signal,
      }),
    )
    const said = (await res.json()) as { status?: unknown; errorType?: unknown; error?: unknown }
    if (res.ok && said.status === 'success') return 'fine'
    if (said.errorType !== 'bad_data' && said.errorType !== 'unsupported') return 'not checked'
    const unsupported = said.errorType === 'unsupported'
    return {
      path: q.path,
      code: unsupported ? 'query-unsupported' : 'query-invalid',
      message: `The query service ${unsupported ? 'does not run' : 'cannot read'} this query: ${String(said.error).slice(0, 400)}`,
      suggestion: unsupported ? 'Rewrite it with PromQL that the engine implements.' : 'Correct the expression. GET /api/v1/plan?query=… says whether it can be read.',
    }
  } catch {
    return 'not checked'
  }
}

/** What there is to say of `queries`: the ones that cannot run, and how many nobody looked at. */
export async function checkQueries(service: Fetcher | undefined, authorization: string | null, queries: AskedQuery[], patienceMs = PATIENCE_MS): Promise<{ issues: Issue[]; notChecked: number }> {
  if (!service || !authorization) return { issues: [], notChecked: queries.length }
  const signal = AbortSignal.timeout(patienceMs)
  const verdicts: Verdict[] = queries.map(() => 'not checked')
  const asked = Math.min(queries.length, MOST)
  let next = 0
  await Promise.all(
    Array.from({ length: AT_ONCE }, async () => {
      for (let i = next++; i < asked && !signal.aborted; i = next++) verdicts[i] = await ask(service, authorization, queries[i]!, signal)
    }),
  )
  return { issues: verdicts.filter((v): v is Issue => typeof v === 'object'), notChecked: verdicts.filter((v) => v === 'not checked').length }
}
