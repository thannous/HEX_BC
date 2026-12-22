import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

import criticalCoverageTests from "./config/critical-coverage-tests.json";

const rootDir = fileURLToPath(new URL(".", import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      "@": path.resolve(rootDir, "src"),
      // The npm entry throws outside the react-server condition; Next resolves it itself.
      "server-only": path.resolve(rootDir, "node_modules/server-only/empty.js"),
    },
  },
  test: {
    environment: "node",
    pool: "forks",
    maxWorkers: 2,
    // As in vitest.config.ts: a busy runner is waited for.
    testTimeout: 60_000,
    hookTimeout: 60_000,
    expect: { poll: { timeout: 10_000 } },
    setupFiles: ["src/test/vitest.wait.ts"],
    include: criticalCoverageTests,
    coverage: {
      provider: "v8",
      include: [
        "src/lib/auth/tenant-context.ts",
        "src/lib/auth/session-check.ts",
        "src/lib/supabase/service-role.ts",
        "src/test/required-environment.ts",
      ],
      reporter: ["text", "json-summary"],
      reportsDirectory: "coverage/critical",
      thresholds: {
        "src/lib/auth/tenant-context.ts": {
          statements: 100,
          branches: 100,
          functions: 100,
          lines: 100,
        },
        "src/lib/auth/session-check.ts": {
          statements: 100,
          branches: 100,
          functions: 100,
          lines: 100,
        },
        "src/lib/supabase/service-role.ts": {
          statements: 80,
          branches: 75,
          functions: 100,
          lines: 90,
        },
        "src/test/required-environment.ts": {
          statements: 100,
          branches: 90,
          functions: 100,
          lines: 100,
        },
      },
    },
  },
});
