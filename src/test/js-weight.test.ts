import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";

import {
  compareJsWeight,
  formatJsWeightReport,
  type JsWeightSnapshot,
  measureJsWeight,
  reportJsWeight,
} from "@/test/js-weight";
import type { PerformanceBudget } from "@/test/performance-budgets";

const temporaryDirectories: string[] = [];
const ordersManifest = "server/app/dashboard/orders/page_client-reference-manifest.js";
const ordersBudget: PerformanceBudget = {
  name: "orders", manifest: ordersManifest, maxRawBytes: 900_000, maxGzipBytes: 280_000,
};

/** A build with a dashboard shell (shared.js, plus zod.js when `withZod`) on two pages. */
function createBuild(withZod: boolean) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "js-weight-"));
  temporaryDirectories.push(directory);
  const chunks = {
    "shared.js": "export const shell = 'dashboard';",
    "zod.js": "export const z = { string() { return 'schema'; } };",
    "orders.js": "export const orders = [1, 2, 3];",
    "mappings.js": "export const mappings = ['designation'];",
  };
  fs.mkdirSync(path.join(directory, "static", "chunks"), { recursive: true });
  for (const [name, content] of Object.entries(chunks)) {
    fs.writeFileSync(path.join(directory, "static", "chunks", name), content);
  }
  const shell = ["/_next/static/chunks/shared.js", ...(withZod ? ["/_next/static/chunks/zod.js"] : [])];
  for (const page of ["orders", "mappings"]) {
    fs.mkdirSync(path.join(directory, "server", "app", "dashboard", page), { recursive: true });
    fs.writeFileSync(
      path.join(directory, "server", "app", "dashboard", page, "page_client-reference-manifest.js"),
      'globalThis.__RSC_MANIFEST=(globalThis.__RSC_MANIFEST||{});' +
        `globalThis.__RSC_MANIFEST["/dashboard/${page}/page"] = ${JSON.stringify({ clientModules: {
          "[project]/src/components/DashboardShell.tsx [app-client] (ecmascript)": { chunks: shell },
          [`[project]/src/app/dashboard/${page}/page.tsx`]: { chunks: ["static/chunks/shared.js", `static/chunks/${page}.js`] },
        } })};`
    );
  }
  return { directory, gzip: (name: keyof typeof chunks) => gzipSync(chunks[name]).byteLength };
}

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

describe("JS weight delta", () => {
  it("measures each page with the ceilings' rule and keeps the client entries that load each chunk", () => {
    const { directory, gzip } = createBuild(true);

    const snapshot = measureJsWeight({
      buildDirectory: directory,
      manifests: [ordersManifest, "server/app/dashboard/mappings/page_client-reference-manifest.js"],
      commit: "abc1234",
    });

    const orders = snapshot.pages["/dashboard/orders"];
    expect(orders.gzipBytes).toBe(gzip("shared.js") + gzip("zod.js") + gzip("orders.js"));
    expect(Object.keys(snapshot.pages)).toEqual(["/dashboard/orders", "/dashboard/mappings"]);
    expect(snapshot.groups[orders.chunks["static/chunks/zod.js"]]).toEqual(["src/components/DashboardShell.tsx"]);
    expect(snapshot.groups[orders.chunks["static/chunks/shared.js"]]).toEqual([
      "src/components/DashboardShell.tsx", "src/app/dashboard/orders/page.tsx",
    ]);
  });

  it("prints each budgeted page, the changed pages, one change per set of pages, and asks to explain 10 kB of growth", () => {
    const shell = ["src/components/DashboardShell.tsx", "src/app/dashboard/error.tsx", "node_modules/next/dist/client/app-dir/link.js"];
    const snapshot = (chunks: Record<string, number>, pages: Record<string, Record<string, number>>): JsWeightSnapshot => ({
      version: 1,
      commit: "220727c12aaaa",
      chunks: Object.fromEntries(Object.entries(chunks).map(([chunk, gzipBytes]) => [chunk, { rawBytes: gzipBytes * 3, gzipBytes }])),
      groups: [
        shell, ["src/components/mappings/MappingWizard.tsx"], ["src/app/dashboard/notes/page.tsx"],
        // A page's own client entry may load a shell chunk too: only the entries common to all pages name the change.
        [...shell, "src/components/notes/NotesBoard.tsx"],
      ],
      pages: Object.fromEntries(Object.entries(pages).map(([route, pageChunks]) => [route, {
        rawBytes: 0,
        gzipBytes: Object.keys(pageChunks).reduce((sum, chunk) => sum + chunks[chunk], 0),
        chunks: pageChunks,
      }])),
    });
    const sizes = { "shared.js": 100_000, "zod.js": 33_600, "orders.js": 130_748, "mappings-a.js": 20_000, "mappings-b.js": 32_500, "notes.js": 5_000, "chart.js": 45_000, "admin.js": 60_000 };
    const baseline = snapshot(sizes, {
      "/dashboard/orders": { "shared.js": 0, "zod.js": 0, "orders.js": 0 },
      "/dashboard/mappings": { "shared.js": 0, "zod.js": 0, "mappings-a.js": 1 },
      "/dashboard/notes": { "shared.js": 0, "zod.js": 3, "notes.js": 2 },
      "/dashboard/admin": { "shared.js": 0, "admin.js": 2 },
    });
    const current = snapshot(sizes, {
      "/dashboard/orders": { "shared.js": 0, "orders.js": 0 },
      "/dashboard/mappings": { "shared.js": 0, "mappings-b.js": 1 },
      "/dashboard/notes": { "shared.js": 0, "notes.js": 2, "chart.js": 2 },
      "/dashboard/admin": { "shared.js": 0, "admin.js": 2 },
    });

    const report = formatJsWeightReport(
      compareJsWeight({ baseline, current, budgets: [ordersBudget], baseCommit: "220727c12aaaa" }),
      "text"
    );

    expect(report).toBe([
      "JS weight vs main 220727c (client-component JS, gzip; informative, only the ceilings block).",
      "  orders /dashboard/orders: 264.3 kB -> 230.7 kB (-33.6 kB; ceiling 280.0 kB)",
      "",
      "Unbudgeted dashboard pages changed by 1.0 kB or more: 2 of 3.",
      "  /dashboard/mappings: 153.6 kB -> 132.5 kB (-21.1 kB)",
      "  /dashboard/notes: 138.6 kB -> 150.0 kB (+11.4 kB)",
      "",
      "Where it changed (chunks added or removed, with the client entries that load them; `npx next analyze` for modules):",
      "  +45.0 kB on /dashboard/notes, loaded by src/app/dashboard/notes/page.tsx",
      "      added chart.js 45.0 kB",
      "  -33.6 kB on 3 pages, loaded by src/components/DashboardShell.tsx, src/app/dashboard/error.tsx, node_modules/next/dist/client/app-dir/link.js",
      "      removed zod.js 33.6 kB",
      "  +12.5 kB on /dashboard/mappings, loaded by src/components/mappings/MappingWizard.tsx",
      "      added mappings-b.js 32.5 kB",
      "      removed mappings-a.js 20.0 kB",
      "",
      "1 page(s) grew by 10.0 kB or more (largest /dashboard/notes, +11.4 kB): fill the PR template line « Poids JS : +N kB, pourquoi ».",
      "",
    ].join("\n"));
  });

  it("records main's baseline, then prints the delta to the log and the step summary without failing", () => {
    const main = createBuild(true);
    const branch = createBuild(false);
    const baseline = path.join(main.directory, "baseline", "main.json");
    const summary = path.join(branch.directory, "summary.md");
    const logs: string[] = [];
    const log = (message: string) => logs.push(message);

    reportJsWeight({
      buildDirectory: main.directory, budgets: [ordersBudget], log,
      environment: { JS_WEIGHT_RECORD_BASELINE: "1", JS_WEIGHT_BASELINE: baseline, GITHUB_SHA: "220727c12aaaa" },
    });
    reportJsWeight({
      buildDirectory: branch.directory, budgets: [ordersBudget], log,
      environment: { JS_WEIGHT_BASELINE: baseline, GITHUB_STEP_SUMMARY: summary },
    });

    expect(logs[0]).toBe(`JS weight: recorded the main baseline of 2 pages at ${baseline}.`);
    const zod = branch.gzip("zod.js");
    const before = main.gzip("shared.js") + zod + main.gzip("orders.js");
    const kB = (bytes: number) => `${(bytes / 1000).toFixed(1)} kB`;
    expect(logs[1]).toContain(`  orders /dashboard/orders: ${kB(before)} -> ${kB(before - zod)} (-${kB(zod)}; ceiling 280.0 kB)`);
    expect(fs.readFileSync(summary, "utf8")).toContain(
      `| orders \`/dashboard/orders\` | ${kB(before)} | ${kB(before - zod)} | -${kB(zod)} | 280.0 kB |`
    );
    expect(JSON.parse(fs.readFileSync(path.join(branch.directory, "cache", "js-weight", "current.json"), "utf8")).pages["/dashboard/orders"].gzipBytes)
      .toBe(before - zod);
  });

  it.each([
    ["no baseline", undefined, (file: string) => `JS weight: no main baseline at ${file}; delta skipped.`],
    ["an unreadable baseline", '{"version":2}', () => "JS weight: delta unavailable (unreadable JS weight snapshot); the ceilings still apply."],
  ])("prints one line and goes on with %s", (_label, content, expected) => {
    const { directory } = createBuild(true);
    const file = path.join(directory, "main.json");
    if (content) fs.writeFileSync(file, content);
    const logs: string[] = [];

    expect(() => reportJsWeight({
      buildDirectory: directory, budgets: [ordersBudget], log: (message) => logs.push(message),
      environment: { JS_WEIGHT_BASELINE: file },
    })).not.toThrow();

    expect(logs).toEqual([expected(file)]);
  });
});
