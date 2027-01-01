import { cloudflareTest } from '@cloudflare/vitest-plugin'
import { defineConfig } from 'vitest/config'

// The tools against the real query service and write path (test/real/), a set-up of its own because
// it is another main module with other bindings. `npm test` runs it after the other tests.
export default defineConfig({
  plugins: [cloudflareTest({ wrangler: { configPath: './test/real/wrangler.jsonc' } })],
  test: { include: ['test/real/*.test.ts'], testTimeout: 180_000, hookTimeout: 180_000, maxWorkers: 2 },
})
