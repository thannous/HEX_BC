// @vitest-environment jsdom
import { renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { LabVectorPage } from "@/lib/takeoff/lab/contracts";
import { desktopReadTools } from "@/lib/webmcp/desktop-tools";
import type { WebMcpTool } from "@/lib/webmcp/model-context";
import { axisPage, useLabAxisTool } from "./useLabAxisTool";

const page: LabVectorPage = {
  document: { id: "local", sha256: "f".repeat(64), pages: 2 },
  page: 1, mode: "colours", size_pt: [500, 300],
  scale: { status: "unverified", denominator: null, reason: "no_dimension_format_differs",
    cartouche: "1/50", cotes: 0, consistent_cotes: 0 },
  groups: [], detection: null, segments: { total: 0, shown: 0, cap: 100, capped: false },
  networks: Array.from({ length: 6 }, (_, index) => ({
    network: "EU", material: "pvc", dn: 20 + index, printed_size: `Ø ${20 + index}`, runs: 1, length_pt: 72, length_m: 2,
  })),
  side_hints: [{ color: "#0077ce", nearby_size: "DN 22", pairs: 3, linked_pairs: 1, paper_mm: 100, x_pct: 10, y_pct: 20 }],
  surfaces: [], run: null, timings: { extraction_ms: 0, reading_ms: 0 },
};

afterEach(() => {
  Reflect.deleteProperty(document, "modelContext");
});

describe("lire_axes_feuille", () => {
  it("isolates raw paper lengths, clears site metres on a scan and skips the lab identifiers", () => {
    const first = axisPage(page, 0);
    expect(first.axes).toHaveLength(5);
    expect(first.groupesSansDimension).toBe(0);
    expect(axisPage({ ...page, networks: [{ ...page.networks[0], printed_size: null }] }, 0).groupesSansDimension).toBe(1);
    expect(first.axes[0]).toMatchObject({ dimension: "Ø 20", longueurEnPlanM: null, longueurPapierMm: 25.4 });
    expect(first.alerte).toContain("format du PDF");
    expect(JSON.stringify(first)).not.toContain(page.document.sha256);
    const scale = { ...page.scale, status: "verified" as const, reason: null, denominator: 50 };
    const last = axisPage({ ...page, scale }, 5);
    expect(last.axes).toHaveLength(1);
    expect(last.axes[0].longueurEnPlanM).toBe(2);
    expect(last.indicesSepares).toEqual([{ couleur: "#0077ce", dimensionProche: "DN 22", paires: 3, pairesReliees: 1, papierMm: 100, exempleX: 10, exempleY: 20 }]);
    expect(last.suivant).toBeNull();
    expect(axisPage({ ...page, scale, mode: "raster" }, 0).axes[0].longueurEnPlanM).toBeNull();
    expect(axisPage({ ...page, side_hints: null }, 0).totalIndices).toBeNull();
  });

  it("keeps flow and axis cursors independent, expires stale pages and never counts a scan as zero", async () => {
    const registerTool = vi.fn<(tool: WebMcpTool) => Promise<void>>().mockResolvedValue(undefined);
    Object.defineProperty(document, "modelContext", { configurable: true, value: { registerTool } });
    const data: LabVectorPage = { ...page, flow: {
      status: "read", level: { label: "SS1", altitude_m: 2.45, finish: "brut", datum: "NGF" },
      points: Array.from({ length: 11 }, (_, i) => ({
        direction: "arrivee_haute", x_pct: i, y_pct: 10, color: "#1177cc", nearby_network: "EU", nearby_size: null,
      })),
    } };
    const { rerender, unmount } = renderHook(reading => useLabAxisTool(true, reading), { initialProps: data });
    const [axis, flow] = registerTool.mock.calls.map(([tool]) => tool);
    expect(flow).toMatchObject({ name: "lire_verticales_feuille", browserOnly: true, annotations: { readOnlyHint: true } });
    expect(desktopReadTools().some(t => t.name === flow.name)).toBe(false);
    const signal = new AbortController().signal;
    const call = (args: unknown) => flow.execute(args, { signal });
    const first = await call({}) as { suivant: string; points: unknown[] };
    expect(first).toMatchObject({ totalIndices: 11, niveau: { nom: "SS1", altitudeM: 2.45 } });
    expect(first.points).toHaveLength(10);
    expect(JSON.stringify(first)).not.toContain(page.document.sha256);
    expect(await call({ plan: "autre" })).toHaveProperty("erreur");
    const axes = await axis.execute({}, { signal }) as { suivant: string };
    expect(await call({ suite: axes.suivant })).toHaveProperty("erreur");
    expect(await call({ suite: first.suivant })).toMatchObject({ suivant: null, points: [{ xPct: 10, sens: "arrivee_haute" }] });
    expect(await call({ suite: first.suivant })).toHaveProperty("erreur");
    const again = await call({}) as { suivant: string };
    rerender({ ...data, page: 2, mode: "raster" });
    expect(await call({ suite: again.suivant })).toHaveProperty("erreur");
    expect(await call({})).toMatchObject({ niveau: null, points: [], totalIndices: null, statut: "unsupported" });
    rerender({ ...data, page: 2, mode: "raster", flow: { ...data.flow!, vector_overlay: true } });
    expect(await call({})).toMatchObject({ statut: "read", surImage: true, totalIndices: 11 });
    for (const status of ["no_legend", "limit"] as const) {
      rerender({ ...data, mode: "raster", flow: { ...data.flow!, vector_overlay: true, status, points: [] } });
      expect(await call({})).toMatchObject({ statut: status, surImage: true, niveau: { altitudeM: 2.45 }, totalIndices: null, points: [] });
    }
    unmount();
    expect(await call({})).toHaveProperty("erreur");
  });

  it("only exposes the enabled browser page and rejects a cursor from another reading", async () => {
    const registerTool = vi.fn<(tool: WebMcpTool) => Promise<void>>().mockResolvedValue(undefined);
    Object.defineProperty(document, "modelContext", { configurable: true, value: { registerTool } });
    const { rerender, unmount } = renderHook(({ enabled, reading }) => useLabAxisTool(enabled, reading),
      { initialProps: { enabled: false, reading: page as LabVectorPage | null } });
    expect(registerTool).not.toHaveBeenCalled();
    rerender({ enabled: true, reading: page });
    const tool = registerTool.mock.calls[0][0];
    expect(tool).toMatchObject({ name: "lire_axes_feuille", annotations: { readOnlyHint: true }, browserOnly: true });
    expect(desktopReadTools().some(t => t.name === tool.name)).toBe(false);
    const context = { signal: new AbortController().signal };
    const call = (input: unknown) => tool.execute(input, context);
    expect(await call({ projet: "autre" })).toHaveProperty("erreur");
    const result = await call({}) as ReturnType<typeof axisPage>;
    expect(result.suivant).toBeTruthy();
    expect(await call({ suite: result.suivant })).toMatchObject({ suivant: null, totalIndices: 1 });
    const next = await call({}) as ReturnType<typeof axisPage>;
    rerender({ enabled: true, reading: null });
    expect(await call({})).toHaveProperty("erreur");
    rerender({ enabled: true, reading: { ...page, page: 2 } });
    expect(registerTool).toHaveBeenCalledTimes(2);
    expect(await call({ suite: next.suivant })).toHaveProperty("erreur");
    expect(await call({})).toMatchObject({ page: 2 });
    unmount();
    expect(await call({})).toHaveProperty("erreur");
  });
});
