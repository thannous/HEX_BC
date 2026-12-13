import { expect, it, vi } from "vitest";

// These factories run only when the dependency is evaluated. An ordinary
// request must not initialize a workbook parser or the brief generator.
vi.mock("xlsx", () => { throw new Error("Workbook parser loaded before opening a workbook"); });
vi.mock("@/lib/affaires/intake-brief-generation", () => { throw new Error("Brief generation loaded on a read"); });
vi.mock("@/lib/takeoff/server", () => { throw new Error("Takeoff route loads unrelated operations"); });

it("can load the read routes and the DCE transfer without document processing", async () => {
  const routes = await Promise.all([
    import("./jobs/route"),
    import("./jobs/[jobId]/route"),
    import("./jobs/[jobId]/compare/route"),
    import("./jobs/[jobId]/dpgf-compare/route"),
    import("./jobs/[jobId]/risk-radar/route"),
    import("./mapping-rules/route"),
    import("../affaires/[projectId]/intake/route"),
    import("../affaires/[projectId]/intake/dce/route"),
  ]);
  for (const route of routes) expect(route.GET).toBeTypeOf("function");
});
