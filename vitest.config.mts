import { defineConfig } from 'vitest/config'
import { fileURLToPath } from 'node:url'

// Unit tests for pure modules (src/**/*.test.ts) and the browser-test safety
// checks (tests/e2e/*.test.mjs). Playwright specs in tests/ are separate.
export default defineConfig({
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  test: { include: ['src/**/*.test.ts', 'tests/e2e/*.test.mjs'], environment: 'node' },
})
