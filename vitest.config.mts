import { defineConfig } from 'vitest/config';

/**
 * Vitest covers `src/core` and `server`, which are deliberately free of React
 * Native imports. Component behaviour is covered by Maestro E2E instead — a
 * render test of a chart would tell us less than one flow that proves the app
 * boots, runs an agent, and exports a trace.
 */
export default defineConfig({
  test: {
    include: ['src/core/**/*.test.ts', 'server/**/*.test.ts'],
    environment: 'node',
    coverage: {
      provider: 'v8',
      include: ['src/core/**/*.ts'],
      exclude: ['src/core/**/*.test.ts', 'src/core/evals/suites/**'],
      reporter: ['text', 'json-summary'],
      thresholds: {
        // PRD NFR / FR-8.2: the reliability and eval cores carry the guarantee,
        // so they carry the coverage bar.
        'src/core/reliability/**': { statements: 80, branches: 75, functions: 80, lines: 80 },
        'src/core/evals/**': { statements: 80, branches: 75, functions: 80, lines: 80 },
      },
    },
  },
});
