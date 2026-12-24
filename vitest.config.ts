import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

import criticalCoverageTests from "./config/critical-coverage-tests.json";
// Shared with scripts/check-conventions.mjs, which reports a test file these patterns leave out.
import allTestFiles from "./config/vitest-include.json";

const rootDir = fileURLToPath(new URL(".", import.meta.url));
const jsdomTestFiles = [
  "src/components/**/*.test.ts",
  "src/components/**/*.test.tsx",
  "src/hooks/**/*.test.ts",
  "src/hooks/**/*.test.tsx",
  // Shared test-harness checks that need the jsdom setup file.
  "src/test/**/*.test.tsx",
];

// A development server always runs on a loopback Supabase (src/lib/local-runtime.ts): a test that stubs
// NODE_ENV=development gets one unless the shell or the test sets its own.
const testEnvironment = { NEXT_PUBLIC_SUPABASE_URL: process.env.NEXT_PUBLIC_SUPABASE_URL ?? "http://127.0.0.1:54321" };

export default defineConfig({
  resolve: {
    alias: {
      "@": path.resolve(rootDir, "src"),
      // The npm entry throws outside the react-server condition; Next resolves it itself.
      "server-only": path.resolve(rootDir, "node_modules/server-only/empty.js"),
    },
  },
  test: {
    pool: "forks",
    maxWorkers: 4,
    // Read only by the vmForks pool (jsdom project): after a file, a worker whose
    // used heap passed this ceiling is recycled. Vitest's default, total memory /
    // maxWorkers, is about 1.75 GB on the 7 GB CI runner, close to the default V8
    // heap of a worker there; the measured peak was 0.86 GB (17/10/2026).
    vmMemoryLimit: "1GB",
    coverage: {
      provider: "v8",
      include: ["src/**/*.{ts,tsx}"],
      exclude: [
        "src/**/*.test.{ts,tsx}",
        "src/**/*.spec.{ts,tsx}",
        "src/**/*.test-utils.{ts,tsx}",
        "src/test/**",
        "src/types/**",
        "src/**/*.d.ts",
      ],
      reporter: ["text", "json-summary"],
    },
    projects: [
      {
        resolve: {
          alias: {
            "@": path.resolve(rootDir, "src"),
            // The npm entry throws outside the react-server condition; Next resolves it itself.
            "server-only": path.resolve(rootDir, "node_modules/server-only/empty.js"),
          },
        },
        test: {
          name: "node",
          environment: "node",
          env: testEnvironment,
          // Vitest's default 5 s is a guess at a quick test; a file that starts Git, npm or a type check passes it when
          // the runner is busy. Only a test that hangs waits longer.
          // Measured with the cores shared three ways: up to 44 s.
          testTimeout: 60_000,
          hookTimeout: 60_000,
          expect: { poll: { timeout: 10_000 } },
          setupFiles: ["src/test/vitest.wait.ts", "src/test/vitest.repository-reads.ts"],
          include: allTestFiles,
          exclude: process.env.MERGEONE_SEPARATE_CRITICAL_COVERAGE === "1"
            ? [...jsdomTestFiles, ...criticalCoverageTests]
            : jsdomTestFiles,
        },
      },
      {
        resolve: {
          alias: {
            "@": path.resolve(rootDir, "src"),
            // The npm entry throws outside the react-server condition; Next resolves it itself.
            "server-only": path.resolve(rootDir, "node_modules/server-only/empty.js"),
          },
        },
        test: {
          name: "jsdom",
          environment: "jsdom",
          env: testEnvironment,
          // Each file still gets its own jsdom and its own module instances
          // (Node built-ins aside), in a VM context of a long-lived worker rather
          // than a new process: 162 files in 29-31 s instead of 73-79 s on 2 CPUs
          // (17/10/2026). `--pool=forks` on the command line restores one
          // process per file, to rule the pool out of a failure.
          pool: "vmForks",
          // Longer than the wait of one `findBy…` (src/test/vitest.setup.ts): the element that is
          // missing names the failure, not the test's own limit. The longest journeys (a workbook preview redrawn
          // at every answer) take 45 s on a machine whose cores are shared three ways.
          testTimeout: 60_000,
          hookTimeout: 60_000,
          expect: { poll: { timeout: 10_000 } },
          include: jsdomTestFiles,
          setupFiles: ["src/test/vitest.wait.ts", "src/test/vitest.setup.ts"],
        },
      },
    ],
  },
});
