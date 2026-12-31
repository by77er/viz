/**
 * `viz-demo-frozen` (design/DECISIONS.md D97): the web app's build and a read-only API answering as
 * of one instant, from one Worker with no binding to anything but its own files. See ../../README.md.
 *
 * - The files are served by app/serve.json's rules, as the gateway serves them. The document also
 *   says that this is a recording (contracts/public.ts `RECORDING_META`), which is all that makes
 *   the app behave as one.
 * - The documentation and the files agents look for first (contracts/site.json) are the product's,
 *   not a recording's: their paths lead to viz's own.
 * - An address with no page is 404, with a page (pages.ts) that leads to the demo.
 * - After `EXPIRES_AT` every path is 410: the API's as JSON, everything else as the ended page
 *   (pages.ts), which loads only the system's sans.
 */
import serve from '../../../app/serve.json'
import site from '../../../contracts/site.json'
import { createQueryEngine } from '../../../engine/wasm-query/js/index'
import wasm from '../../../engine/wasm-query/js/viz_query.wasm'
import { files, manifest } from '../data/files'
import recording from '../recording/recording.json'
import { api, descriptor, endedText, failure, type Frozen, type Recording } from './api'
import { endedPage, notFoundPage, PAGE_FONT_PATH, PAGE_HEADERS } from './pages'
import { NOT_RECORDED, RECORDING_ENDED, RECORDING_META } from '../../../contracts/public'

export interface Env {
  ASSETS: { fetch(request: Request): Promise<Response> }
  /** The instant the recording is of (ISO 8601); must equal the recording's and the snapshot's. */
  FROZEN_AT: string
  /** After this instant every request is answered 410. */
  EXPIRES_AT: string
  /** Where viz's own documentation is served. */
  DOCS_ORIGIN: string
  /** Per client address, on the engine's routes only (wrangler.jsonc). Absent in tests. */
  QUERY_RATE?: { limit(o: { key: string }): Promise<{ success: boolean }> }
}

const NO_INDEX = { 'X-Robots-Tag': 'noindex, nofollow' }
/** The paths of the public site (contracts/site.json); `/robots.txt` speaks for its own host, so it is this Worker's. */
const isSite = (path: string) => path !== '/robots.txt' && (site.exact.includes(path) || site.prefixes.some((p) => path.startsWith(p)))
const ENGINE_PATHS = /^\/api\/v1\/(query|query_range|labels|series|label\/[^/]+\/values)$/

const engine = createQueryEngine(wasm)
const seriesFiles = files.filter((x) => x.table === 'metric_series').map((x) => new Uint8Array(x.bytes))
const sampleFiles = files.filter((x) => x.table === 'metric_samples').map((x) => new Uint8Array(x.bytes))
const input = () => ({ seriesFiles, sampleFiles, tailBatches: [] })

let frozen: { key: string; f: Frozen } | null = null
/** The Worker's view of its config. Three things name the instant: the config, the recording and the snapshot. */
export function frozenOf(env: Env): Frozen {
  const key = `${env.FROZEN_AT}|${env.EXPIRES_AT}`
  if (frozen?.key === key) return frozen.f
  const rec = recording as Recording
  const at = Date.parse(env.FROZEN_AT)
  const expiresAt = Date.parse(env.EXPIRES_AT)
  // A build that disagrees would answer metrics and monitors from different moments: refuse it.
  if (!Number.isFinite(at) || Date.parse(rec.frozenAt) !== at || manifest.frozenAt !== at) throw new Error(`frozen: FROZEN_AT ${env.FROZEN_AT} is not the instant of the recording (${rec.frozenAt}) and of the snapshot (${new Date(manifest.frozenAt).toISOString()})`)
  // No expiry is no answer at all: a deployment without one would never stop.
  if (!Number.isFinite(expiresAt)) throw new Error(`frozen: EXPIRES_AT ${env.EXPIRES_AT} is not a time`)
  const f = { engine, input, recording: rec, frozenAt: at, heldFrom: manifest.from, expiresAt }
  frozen = { key, f }
  return f
}

function text(status: number, body: string, headers: Record<string, string> = {}): Response {
  return new Response(body, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', ...NO_INDEX, ...headers } })
}

/** One of the Worker's own pages (pages.ts). */
const ownPage = (request: Request, status: number, html: string, headers: Record<string, string> = {}) =>
  new Response(request.method === 'HEAD' ? null : html, { status, headers: { ...PAGE_HEADERS, 'Cache-Control': 'no-store', ...NO_INDEX, ...headers } })

async function file(env: Env, request: Request, path: string, headers: Record<string, string>): Promise<Response> {
  const found = await env.ASSETS.fetch(new Request(new URL(path, request.url), { method: request.method }))
  if (found.status !== 200) return text(404, 'not found\n')
  const ext = path.slice(path.lastIndexOf('.'))
  const type = path === '/index.html' ? undefined : (serve.contentTypes as Record<string, string>)[ext]
  if (path !== '/index.html' && !type) return text(404, 'not found\n')
  const out = new Headers(headers)
  if (type) out.set('Content-Type', type)
  for (const [k, v] of Object.entries(NO_INDEX)) out.set(k, v)
  return new Response(request.method === 'HEAD' ? null : found.body, { status: 200, headers: out })
}

const attribute = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')

/** The app's document with the descriptor in its head: the app reads it before it draws anything, and asks for nothing first. */
async function document(env: Env, request: Request, f: Frozen): Promise<Response> {
  const page = await file(env, request, '/index.html', serve.headers.document)
  if (page.status !== 200 || request.method === 'HEAD') return page
  const meta = `<meta name="${RECORDING_META}" content="${attribute(JSON.stringify(descriptor(f)))}">`
  return new HTMLRewriter().on('head', { element: (head) => void head.append(meta, { html: true }) }).transform(page)
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const now = Date.now()
    const url = new URL(request.url)
    const path = url.pathname
    const f = frozenOf(env)
    if (path.startsWith('/api/') || path.startsWith('/loki/')) {
      if (now < f.expiresAt && env.QUERY_RATE && ENGINE_PATHS.test(path)) {
        const ip = request.headers.get('CF-Connecting-IP') ?? 'unknown'
        const { success } = await env.QUERY_RATE.limit({ key: ip })
        if (!success) return failure('rate_limited', 'Too many queries from this address: the demo answers 120 a minute to each.', { 'Retry-After': '60', ...NO_INDEX })
      }
      const res = await api(f, request, now)
      for (const [k, v] of Object.entries(NO_INDEX)) res.headers.set(k, v)
      return res
    }
    if (now >= f.expiresAt) {
      // The page's font is the one file still served; every other path is the page itself.
      if (path === PAGE_FONT_PATH && (request.method === 'GET' || request.method === 'HEAD')) return file(env, request, path, serve.headers.asset)
      return ownPage(request, 410, endedPage(endedText(f.expiresAt), env.DOCS_ORIGIN), { 'X-Viz-Error': RECORDING_ENDED })
    }
    if (path === '/mcp') return failure(NOT_RECORDED, `Not in this recording: it has no MCP server. viz's own is described at ${env.DOCS_ORIGIN}/docs/mcp.`, NO_INDEX)
    if (request.method !== 'GET' && request.method !== 'HEAD') return text(405, 'method not allowed\n', { Allow: 'GET, HEAD' })
    if (serve.documents.includes(path)) return document(env, request, f)
    if (isSite(path)) return text(302, '', { Location: env.DOCS_ORIGIN + path })
    if (path === '/robots.txt') return text(200, 'User-agent: *\nDisallow: /\n')
    if (path.startsWith(serve.assetsPrefix) && !path.includes('..')) return file(env, request, path, serve.headers.asset)
    if (path === PAGE_FONT_PATH) return file(env, request, path, serve.headers.asset)
    if (serve.files.includes(path)) return file(env, request, path, serve.headers.file)
    return ownPage(request, 404, notFoundPage())
  },
}
