// Node module hooks so the docs build can read viz's own TypeScript sources as data, with no dependency and no bundler
// (docs/README.md, "How the sources are read"). Started with
//   node --experimental-transform-types --import ./lib/hooks.mjs <script>
// - a relative import without an extension resolves to `<path>.ts` or `<path>/index.ts`, as esbuild and vitest resolve it;
// - `cloudflare:*` modules resolve to a stub with the classes the sources extend (DurableObject, WorkerEntrypoint, RpcTarget):
//   nothing here runs a Worker, it only reads the constants and pure functions the sources export;
// - a `.json` import is read as JSON without an import attribute, as the bundlers do.
// A bare package import is refused, except the MCP SDK that mcp/src/mcp.ts builds its server with (and what the SDK itself
// imports): the tool catalog is the server's own tools/list answer (lib/sources.mjs), so it needs mcp/node_modules installed.
import { registerHooks } from 'node:module'

const CLOUDFLARE = 'data:text/javascript,' + encodeURIComponent('export class DurableObject { constructor(ctx, env) { this.ctx = ctx; this.env = env } }; export class WorkerEntrypoint { constructor(ctx, env) { this.ctx = ctx; this.env = env } }; export class RpcTarget {}; export class WorkflowEntrypoint {}; export const env = {};')

const ALLOWED = /^@modelcontextprotocol\/server(\/|$)/

registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith('cloudflare:')) return { url: CLOUDFLARE, shortCircuit: true }
    const bare = !/^(\.{1,2}\/|\/|node:|data:|file:)/.test(specifier)
    if (bare && !ALLOWED.test(specifier) && !String(context.parentURL).includes('/node_modules/')) throw new Error(`docs: ${context.parentURL} imports the package "${specifier}"; the docs build reads only viz's own sources (docs/README.md)`)
    try {
      return next(specifier, context)
    } catch (e) {
      if (/^\.{1,2}\//.test(specifier) && !/\.[cm]?[jt]s$|\.json$/.test(specifier)) {
        for (const s of [`${specifier}.ts`, `${specifier}/index.ts`]) {
          try {
            return next(s, context)
          } catch {}
        }
      }
      throw e
    }
  },
  load(url, context, next) {
    if (url.endsWith('.json')) return next(url, { ...context, importAttributes: { ...context.importAttributes, type: 'json' } })
    return next(url, context)
  },
})
