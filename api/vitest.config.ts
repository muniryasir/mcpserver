import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globals: true,
    include: ['test/**/*.spec.ts'],
    fileParallelism: false,
    testTimeout: 20_000,
    hookTimeout: 20_000,
    env: {
      ANTHROPIC_API_KEY: '', // Never a paid call, whatever .env says.
      DATABASE_URL: process.env.TEST_DATABASE_URL ?? 'postgres://countersign:countersign@localhost:5432/countersign_test',
    },
  },
});
