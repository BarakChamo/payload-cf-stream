import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

const dirname = path.dirname(fileURLToPath(import.meta.url))

export default defineConfig({
  resolve: { tsconfigPaths: true },
  root: dirname,
  test: {
    coverage: {
      include: ['src/**/*.ts', 'src/frontend/**/*.tsx'],
      exclude: ['src/components/**/*.tsx', 'src/exports/**'],
      reporter: ['text', 'html'],
    },
    projects: [
      {
        extends: true,
        test: { name: 'unit', environment: 'node', include: ['test/unit/**/*.test.ts', 'test/unit/**/*.test.tsx'] },
      },
      {
        extends: true,
        test: {
          name: 'int',
          environment: 'node',
          include: ['test/int/**/*.test.ts', 'examples/**/*.test.ts'],
          // The first file pays Payload's cold start (and mongodb-memory-server's binary lock, which other
          // projects' test runs on the same machine can hold), so allow for a slow machine.
          hookTimeout: 300_000,
          testTimeout: 60_000,
          fileParallelism: false,
          setupFiles: ['test/helpers/env.ts'],
        },
      },
      {
        extends: true,
        test: {
          name: 'live',
          environment: 'node',
          include: ['test/live/**/*.test.ts'],
          hookTimeout: 600_000,
          testTimeout: 600_000,
          fileParallelism: false,
          setupFiles: ['test/helpers/env.ts', 'test/helpers/dns-over-https.ts'],
        },
      },
    ],
  },
})
