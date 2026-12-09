import { cloudflareTest } from '@cloudflare/vitest-plugin'
import { defineConfig } from 'vitest/config'

// The frozen Worker (D97), inside the Workers runtime (AGENTS.md). Needs the snapshot:
// `node frozen/scripts/frozen.mjs snapshot` (npm test runs it when data/ is missing).
export default defineConfig({
  root: import.meta.dirname,
  plugins: [cloudflareTest({ wrangler: { configPath: './wrangler.test.jsonc' } })],
  test: { include: ['test/**/*.test.ts'], testTimeout: 60_000 },
})
