// /openapi.json as the tests of the services behind it hold their answers to it: the helpers that send a request in query/test/world.ts,
// edge/test/helpers.ts, mcp/test/helpers.ts, ruler/test/api.ts and control/test/oauth.ts pass every exchange through here, so an answer
// of theirs that the document does not describe fails a test (D124). control/test/helpers.ts does the same with the control plane's own
// document (D139).
import control from '../../control/openapi.json' with { type: 'json' }
import ruler from '../../ruler/openapi.json' with { type: 'json' }
import { contractProblems } from '../../e2e/lib/contract.mjs'
import { combinedOpenApi } from '../lib/openapi.mjs'

const document = combinedOpenApi(control, ruler, 'https://viz.bitcru.sh')

/** What the document says of every path at once (`info.description`), and the answer to a method that it does not list. */
const ANYWHERE = [405, 500, 502]
/** Names that change nothing: a tenant, each way the tests of its isolation try to name it, and a parameter that status/tsdb reads and has no use for. */
const IGNORED = /^(_*tenant(_?id)?_*|org(id)?|x-scope-orgid|namespace|cell|key|user|lookback)$/i

const typeOf = (x) => x.headers.get('content-type') ?? ''
/** A body as the schemas see it: parsed when it is JSON, text otherwise, and nothing when there is none. */
async function bodyOf(x) {
  if (/protobuf/.test(typeOf(x))) return 'binary'
  const text = await x.clone().text()
  return /json/.test(typeOf(x)) ? (text === '' ? undefined : JSON.parse(text)) : text
}

/** What the document does not say, or says otherwise, about one exchange: a list of sentences, `[]` when they agree. */
async function undocumented(request, response) {
  const url = new URL(request.url)
  // A service's own /healthz is for the gateway (contracts/health.ts); the document has the gateway's.
  if (ANYWHERE.includes(response.status) || request.method === 'OPTIONS' || url.pathname === '/healthz') return []
  const query = Object.fromEntries([...url.searchParams.keys()].filter((k) => !IGNORED.test(k)).map((k) => [k, '']))
  // What was sent counts only when it was accepted. A body that the service has read cannot be read again.
  const sent = request.method === 'GET' ? {} : response.ok && !request.bodyUsed && /json/.test(typeOf(request)) ? { json: await bodyOf(request) } : { body: 'sent' }
  return contractProblems(document, request.method, url.pathname, { ...sent, query }, { status: response.status, headers: response.headers, json: await bodyOf(response) })
}

/** The answer as it is when the document says all of it; otherwise an error that names every difference. */
export async function documented(request, response) {
  const problems = await undocumented(request, response)
  // Whoever kept a copy of the body for this is done with it. One without an end would otherwise wait for its second reader.
  if (request.body && !request.bodyUsed) await request.body.cancel()
  if (problems.length) throw new Error(`/openapi.json and the answer to ${request.method} ${request.url} (${response.status}) differ: ${problems.join('; ')}`)
  return response
}
