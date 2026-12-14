import { defineConfig } from 'vitest/config'
import { fileURLToPath } from 'node:url'

// Only generates payloads for tests/db/import-rpc.pglite.mjs; not part of `npm test`.
export default defineConfig({
  resolve: { alias: { '@': fileURLToPath(new URL('../../src', import.meta.url)) } },
  test: { include: ['tests/db/*.test.ts'], environment: 'node' },
})
