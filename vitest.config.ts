import { defineConfig } from 'vitest/config';

// West of UTC, so code that reads a date or a time in the process's zone instead of the property's
// shows the day before (CI runners and most servers are on UTC, guests' browsers often are not).
const env = { TZ: 'America/Los_Angeles' };

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: 'unit',
          include: ['src/**/*.test.ts'],
          exclude: ['src/**/*.db.test.ts'],
          env,
        },
      },
      {
        test: {
          name: 'db',
          include: ['src/**/*.db.test.ts'],
          testTimeout: 30_000,
          hookTimeout: 60_000,
          env,
        },
      },
    ],
  },
});
