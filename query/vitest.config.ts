import { cloudflareTest } from '@cloudflare/vitest-plugin'
import { defineConfig } from 'vitest/config'

// Tests run against test/wrangler.jsonc: ONE script holding the query Worker and its Leaf
// together with edge, Shard, Ledger and Flush, so a test can ingest and then query.
export default defineConfig({
  // The signal fixtures are 7 MB each. This way a module is its text and no source map: with one, a module that a second
  // test file asks for is more than one message to the runtime holds (32 MiB), and the file ends without a result.
  json: { stringify: true, namedExports: false },
  plugins: [cloudflareTest({ wrangler: { configPath: './test/wrangler.jsonc' } })],
  test: { testTimeout: 120_000, hookTimeout: 120_000 },
})
