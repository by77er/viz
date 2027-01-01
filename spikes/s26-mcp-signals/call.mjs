#!/usr/bin/env node
// One call of a viz tool through the official MCP client, printed as a model gets it.
//
//   node spikes/s26-mcp-signals/call.mjs --url-file <file> --key-file <file> [--log <file>] <tool> '<arguments as JSON>'
//   node spikes/s26-mcp-signals/call.mjs --url-file <file> --key-file <file> tools
//
// The client is @modelcontextprotocol/client as mcp/ installs it, on protocol revision 2026-07-28.
// --log appends the call, its answer and its time to a file, one JSON object a line.
import { appendFileSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'

const { values: a, positionals: [tool, args] } = parseArgs({ allowPositionals: true, options: { 'url-file': { type: 'string' }, 'key-file': { type: 'string' }, log: { type: 'string' } } })
const { Client, StreamableHTTPClientTransport } = await import(pathToFileURL(createRequire(new URL('../../mcp/package.json', import.meta.url)).resolve('@modelcontextprotocol/client')).href)
const url = readFileSync(a['url-file'], 'utf8').trim()
const key = readFileSync(a['key-file'], 'utf8').trim()

const client = new Client({ name: 'viz-spike-s26', version: '1' }, { versionNegotiation: { mode: { pin: '2026-07-28' } } })
await client.connect(new StreamableHTTPClientTransport(new URL('/mcp', url), { requestInit: { headers: { Authorization: `Bearer ${key}` } } }))
if (tool === 'tools') {
  const { tools } = await client.listTools()
  console.log(`${tools.length} tools, ${JSON.stringify(tools).length} characters: ${tools.map((t) => t.name).join(', ')}`)
} else {
  const input = JSON.parse(args)
  const start = performance.now()
  const r = await client.callTool({ name: tool, arguments: input }, { timeout: 60_000 })
  const ms = Math.round(performance.now() - start)
  const text = r.content.map((c) => c.text).join('\n').replaceAll(new URL(url).host, '<stage>')
  console.log(`${text}\n(${r.isError ? 'an error, ' : ''}${text.length} characters${r.structuredContent ? `, and ${JSON.stringify(r.structuredContent).length} of structured content` : ''}, ${ms} ms)`)
  if (a.log) appendFileSync(a.log, `${JSON.stringify({ at: new Date().toISOString(), tool, args: input, isError: r.isError === true, ms, text })}\n`)
}
await client.close()
