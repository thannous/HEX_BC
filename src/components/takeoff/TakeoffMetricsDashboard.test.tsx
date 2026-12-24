import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SWRConfig } from "swr";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { TakeoffMetricsDashboard } from "@/components/takeoff/TakeoffMetricsDashboard";
import { buildTakeoffMetricsStatsPayload } from "@/lib/takeoff/stats";

// A fictional tenant and its two extractions, built by the same function as the API's answer.
const payload = buildTakeoffMetricsStatsPayload({
  tenantId: "tenant-essai",
  killSwitchEnabled: true,
  period: "30d",
  now: new Date("2026-03-01T10:00:00.000Z"),
  jobs: [
    { id: "job-essai-1", status: "completed", level: "A", model: "modele-essai", duration_ms: 1_000, cost_cents: 10,
      retry_count: 0, error_code: null, created_at: "2026-02-28T10:00:00.000Z" },
    { id: "job-essai-2", status: "failed", level: "C", model: "modele-essai", duration_ms: null, cost_cents: 5,
      retry_count: 1, error_code: "AI_TIMEOUT", created_at: "2026-02-27T10:00:00.000Z" },
  ],
  runMetrics: [],
  items: [],
  results: [],
  auditLogs: [],
});

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ ok: true, data: payload }), { status: 200 })));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function renderDashboard() {
  return render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <TakeoffMetricsDashboard tenantId="tenant-essai" />
    </SWRConfig>,
  );
}

describe("TakeoffMetricsDashboard", () => {
  it("names every region of the page once, a card apart from the table it holds", async () => {
    renderDashboard();
    // The decision and the figures are read first; the tables that detail them open on demand.
    const detail = await screen.findByRole("button", { name: "Détail des analyses" });
    expect(screen.getByRole("region", { name: "Chiffres de la période" })).toBeVisible();
    expect(screen.queryByRole("region", { name: "Forçages par règle" })).not.toBeInTheDocument();
    await userEvent.click(detail);

    const names = screen.getAllByRole("region").map((region) => region.getAttribute("aria-label")
      ?? document.getElementById(region.getAttribute("aria-labelledby") ?? "")?.textContent ?? "");
    expect(names.filter((name) => name === "")).toEqual([]);
    expect(names.filter((name, index) => names.indexOf(name) !== index)).toEqual([]);
    expect(within(screen.getByRole("region", { name: "Forçages par règle" }))
      .getByText("Aucune ligne forcée sur la période.")).toBeVisible();
  });

  it("titles the decision card by its subject and says the decision beside it", async () => {
    renderDashboard();
    const card = await screen.findByRole("region", { name: "Décision du pilote" });

    expect(within(card).getByRole("heading", { name: "Décision du pilote" })).toBeInTheDocument();
    expect(within(card).getByText(payload.pilot.goNoGo.label, { ignore: "table *, script, style" })).toBeVisible();
    // The period reads once, on its pressed chip.
    expect(screen.getAllByText("30 jours")).toEqual([screen.getByRole("button", { name: "30 jours", pressed: true })]);
  });
});
