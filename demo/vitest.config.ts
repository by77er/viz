import { cloudflareTest } from '@cloudflare/vitest-plugin'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  // The tests run inside the Workers runtime, with the feeder as the main module (AGENTS.md).
  plugins: [cloudflareTest({ wrangler: { configPath: './wrangler.test.jsonc' } })],
  test: { include: ['test/**/*.test.ts'], testTimeout: 60_000 },
})
