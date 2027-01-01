/* eslint-disable */
// What an application that connects to viz is made of, for the scripts that need a real one: the official MCP SDK client
// (@modelcontextprotocol/client) with what it keeps of a connection, and a site of its own that the browser is sent back to.
// Used by connect-flow.cjs (the local stack) and spikes/s24-consent-page/stage.cjs (a stage).
const http = require('node:http')
const path = require('node:path')
const { createRequire } = require('node:module')
const { randomBytes } = require('node:crypto')
const { ROOT } = require('./lib.cjs')
const { Client, InsufficientScopeError, StreamableHTTPClientTransport, UnauthorizedError } = createRequire(path.join(ROOT, '../mcp/package.json'))('@modelcontextprotocol/client')

/** No credential in the transcript, even a local one that lives for a minute. */
const hide = (s) => String(s).replace(/viz_[A-Za-z0-9]{16}_[A-Za-z0-9]{40}/g, 'viz_<key>').replace(/(vz[acr]1)\.[A-Za-z0-9._%-]+/g, '$1.<redacted>').replace(/vzk1\.[A-Za-z0-9._%-]+/g, 'vzk1.<client id>').replace(/request=[A-Za-z0-9_-]+/g, 'request=<handle>')

/**
 * A site that is not viz's (which is on 127.0.0.1, or on a stage): where the application listens at `/callback`, and where a
 * hostile page would be. `got` is every request it received.
 */
function site(port) {
  const origin = `http://localhost:${port}`
  const got = []
  const waiting = []
  const pages = {
    '/callback': () => `<!doctype html><title>callback</title><p>You can close this window.</p><script>if (window.opener) window.opener.postMessage({ callback: location.search, opener: true }, '*')</script>`,
    '/opener': (q) => `<!doctype html><title>opener</title><button>Connect</button><script>
      window.seen = []
      addEventListener('message', (e) => window.seen.push({ origin: e.origin, data: e.data }))
      document.querySelector('button').onclick = () => { window.w = window.open(${JSON.stringify(q.get('to'))}, 'connect', 'popup,width=500,height=700') }
    </script>`,
    '/frame': (q) => `<!doctype html><title>frame</title><iframe src="${q.get('to').replace(/&/g, '&amp;').replace(/"/g, '&quot;')}" width="800" height="600"></iframe>`,
    '/blank': () => '<!doctype html><title>elsewhere</title><p>Another site.</p>',
  }
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, origin)
    const page = pages[u.pathname]
    if (!page) return void res.writeHead(404).end()
    got.push({ path: u.pathname, query: u.searchParams, headers: req.headers })
    if (u.pathname === '/callback') waiting.splice(0).forEach((r) => r(u.searchParams))
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(page(u.searchParams))
  })
  const listening = new Promise((r) => server.listen(port, '127.0.0.1', r))
  return { origin, got, listening, callback: () => new Promise((r) => waiting.push(r)), close: () => new Promise((r) => { server.closeAllConnections(); server.close(r) }) }
}

/** What an application that embeds the SDK keeps of one connection. `document`: the address of its published description; without one it registers itself. */
class Application {
  constructor(name, { document, scope, redirect }) {
    Object.assign(this, { name, document, scope, redirect, st: randomBytes(12).toString('base64url') })
  }
  get redirectUrl() { return this.redirect }
  get clientMetadataUrl() { return this.document }
  get clientMetadata() { return { client_name: this.name, redirect_uris: [this.redirect], grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none', application_type: 'native', ...(this.scope ? { scope: this.scope } : {}) } }
  state() { return this.st }
  clientInformation() { return this.info }
  saveClientInformation(i) { this.info = i }
  tokens() { return this.saved }
  saveTokens(t) { this.saved = t }
  redirectToAuthorization(u) { this.address = u.href }
  saveCodeVerifier(v) { this.verifier = v }
  codeVerifier() { return this.verifier }
  saveDiscoveryState(s) { this.found = s }
  discoveryState() { return this.found }
  /** Adds viz: ends with the address the application opens in the browser. */
  async start(server) {
    this.server = server
    this.transport = new StreamableHTTPClientTransport(new URL(server), { authProvider: this })
    const e = await new Client({ name: this.name, version: '1.0.0' }).connect(this.transport).then(() => null, (x) => x)
    if (!(e instanceof UnauthorizedError) || !this.address) throw new Error(`the client did not ask for a sign-in: ${e}`)
    return this.address
  }
  /** The callback came: exchange the code, and connect with the token. */
  async finish(params) {
    await this.transport.finishAuth(params.get('code'), params.get('iss') ?? undefined)
    this.client = new Client({ name: this.name, version: '1.0.0' })
    await this.client.connect(new StreamableHTTPClientTransport(new URL(this.server), { authProvider: this, onInsufficientScope: 'throw' }))
    return this.client
  }
}

module.exports = { Application, InsufficientScopeError, hide, site }
