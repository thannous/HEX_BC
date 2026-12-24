import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { useEstimateEditorCalculation } from "@/hooks/useEstimateEditorCalculation";
import { useEstimateStatusPublication } from "@/hooks/useEstimateStatusPublication";
import { useEstimateV3Settings } from "@/hooks/useEstimateV3Settings";
import { EstimateEditorDocument } from "@/lib/estimates/editor-document-state";
import type { EditorEstimateItem, EstimateVersionRow } from "@/lib/estimates/editor-items";
import { parseEstimateEditorData, type EstimateEditorData } from "@/lib/estimates/editor-read-contracts";
import { prepareEstimateEditorRead } from "@/lib/estimates/editor-read-snapshot";
import { projectEstimateV3Snapshot } from "@/lib/estimates/engine-v3";
import { buildEstimateV3SummaryView, readEstimateV3LineMargin, readEstimateV3SummaryMargin } from "@/lib/estimates/v3-editor";
import { computeEstimateV3SettingsPreview, readEstimateV3SettingsDraft } from "@/lib/estimates/v3-settings-payload";
import { createEstimateEditorResponseFixture } from "@/test/fixtures/estimate-editor-response";

// Fictional estimate at 45 €/h, sale coefficients 1.3 (supply) and 1.2 (labour), 10 € of discount:
// - priced: 2 × 10 € of supply + 2 × 1 h → 26 € + 108 € = 134 €, cost 20 € + 90 € = 110 €;
// - imposed: 1 × 50 € of supply sold at 60 € instead of 65 €, cost 50 €;
// - not priced: no amount.
const PRICED = "44444444-4444-4444-8444-444444444401";
const IMPOSED = "44444444-4444-4444-8444-444444444402";
const NOT_PRICED = "44444444-4444-4444-8444-444444444403";
const FITTER = "55555555-5555-4555-8555-555555555501";
const AT_45 = [{ id: FITTER, hourly_rate_cents: 4500 }];
const AT_50 = [{ id: FITTER, hourly_rate_cents: 5000 }];

/** The estimate as the editor reads it: a draft, or a version issued at 45 €/h with the snapshot its freeze stores. */
function estimate(status: "draft" | "accepted"): EstimateEditorData {
  const fixture = createEstimateEditorResponseFixture();
  const line = { ...fixture.items[0], pu_ht_cents: null, line_total_ht_cents: null, line_tax_cents: null, line_total_ttc_cents: null };
  const version = { ...fixture.version, contractor_role: "principal", discount_amount_cents: 1000 };
  const items = [
    { ...line, id: PRICED, position: 0, line_nature: "supply_and_labor", h_mo_per_unit: 1, labor_role_id: FITTER },
    { ...line, id: IMPOSED, position: 1, quantity: 1, unit_price_ht_cents: 5000, imposed_pu_ht_cents: 6000 },
    { ...line, id: NOT_PRICED, position: 2, pricing_status: "not_priced" },
  ];
  const { breakdown } = computeEstimateV3SettingsPreview({
    draft: readEstimateV3SettingsDraft(version), lines: items, laborRoles: AT_45, laborSplitEnabled: false,
  });
  const snapshot = projectEstimateV3Snapshot(breakdown!, { laborRoles: AT_45 });
  const frozen = {
    ...fixture,
    version: { ...version, ...snapshot.version, sale_coefficient_fo: 1.3, sale_coefficient_mo: 1.2, status,
      calc_snapshot_context: snapshot.context, calc_snapshot_content_revision: version.content_revision },
    items: items.map((item, index) => {
      const { h_mo, h_mo_atelier, h_mo_chantier, ...amounts } = snapshot.items[index];
      const hours = (value: string | null) => value === null ? null : Number(value);
      return { ...item, ...amounts, h_mo: hours(h_mo) ?? 0, h_mo_atelier: hours(h_mo_atelier), h_mo_chantier: hours(h_mo_chantier) };
    }),
  };
  return parseEstimateEditorData(frozen, version.id);
}

const NO_RATES = new Map<string, number>();
type Today = { laborRoles: typeof AT_45; laborSplitEnabled: boolean };

/** The amounts the grid, the footer and the summary bar read, for the rates and the labour split of today. */
function openEditor(data: EstimateEditorData, initialProps: Today = { laborRoles: AT_45, laborSplitEnabled: false }) {
  const marginTiers = [{ id: "tier", threshold_cents: 0, multiplier: 1.5 }] as never;
  return renderHook(({ laborRoles, laborSplitEnabled }: Today) => {
    const settings = useEstimateV3Settings({ version: data.version, items: data.items, laborRoles, laborSplitEnabled, marginTiers })!;
    const breakdown = settings.preview?.breakdown ?? null;
    const { editorDisplayItems, v3Lines, totals } = useEstimateEditorCalculation({
      items: data.items as EditorEstimateItem[], settings: null, savedSettings: null, version: data.version, calcEngineVersion: 1,
      isReadOnly: data.version.status !== "draft", isLaborSplitEnabled: laborSplitEnabled,
      laborRateById: NO_RATES, laborRateAtelierById: NO_RATES, laborRateChantierById: NO_RATES, v3Breakdown: breakdown,
    });
    const summary = buildEstimateV3SummaryView(breakdown);
    return {
      settings, summary, totals, v3Lines,
      shown: {
        lines: editorDisplayItems.map((item) => {
          const line = v3Lines.get(item.id) ?? null;
          return {
            pu: item.pu_ht_cents, net: item.line_total_ht_cents, tax: item.line_tax_cents, ttc: item.line_total_ttc_cents,
            fo: item.snapshot_fo_ht_cents, mo: item.snapshot_mo_ht_cents, gross: line?.gross_ht_cents,
            imposed: line?.pu_imposed, computedPu: line?.computed_pu_ht_cents, margin: readEstimateV3LineMargin(line, true),
          };
        }),
        summary, margin: summary && readEstimateV3SummaryMargin(summary),
      },
    };
  }, { initialProps });
}

afterEach(cleanup);

describe("the amounts of an issued engine 3 estimate in the editor", () => {
  it("are the stored ones, whatever the hourly rates and the labour split are today", () => {
    const data = estimate("accepted");
    const { result, rerender } = openEditor(data);
    const issued = result.current.shown;
    expect(issued.lines.map(({ pu, gross }) => ({ pu, gross }))).toEqual([
      { pu: 6700, gross: 13400 }, { pu: 6000, gross: 6000 }, { pu: null, gross: 0 },
    ]);
    issued.lines.forEach((line, index) => expect(line).toMatchObject({
      net: data.items[index].line_total_ht_cents, tax: data.items[index].line_tax_cents, ttc: data.items[index].line_total_ttc_cents,
      fo: data.items[index].snapshot_fo_ht_cents, mo: data.items[index].snapshot_mo_ht_cents,
    }));
    expect(issued.summary).toMatchObject({
      grossHtCents: 19400, discountAppliedCents: 1000, totalHtCents: 18400, totalTaxCents: 3680, payableTtcCents: 22080,
    });

    rerender({ laborRoles: AT_50, laborSplitEnabled: false });
    expect(result.current.shown).toEqual(issued);
    rerender({ laborRoles: AT_50, laborSplitEnabled: true });
    expect(result.current.shown).toEqual(issued);
    rerender({ laborRoles: [], laborSplitEnabled: true });
    expect(result.current.shown).toEqual(issued);
  });

  it("carry the costs and the margin of the day it was issued, and the imposed unit price keeps its marking", () => {
    const { result } = openEditor(estimate("accepted"), { laborRoles: AT_50, laborSplitEnabled: true });
    const { lines, margin, summary } = result.current.shown;
    expect(lines.map((line) => line.margin?.costCents)).toEqual([11000, 5000, 0]);
    expect(lines[1]).toMatchObject({ imposed: true, computedPu: 6500 });
    expect(lines[0].imposed).toBe(false);
    expect(summary?.costSubtotalCents).toBe(16000);
    expect(margin?.marginCents).toBe(2400);
    expect(result.current.settings.marginTierHint).toBeNull();
  });

  it("leave the line costs unavailable when the frozen rates do not give back the stored amounts", () => {
    const data = estimate("accepted");
    data.version.calc_snapshot_context = { ...(data.version.calc_snapshot_context as object), labor_roles: [] } as never;
    const { result } = openEditor(data, { laborRoles: AT_45, laborSplitEnabled: false });
    const { lines, summary } = result.current.shown;
    expect(lines[0]).toMatchObject({ pu: 6700, gross: 13400, margin: null });
    expect(lines[1]).toMatchObject({ pu: 6000, imposed: true, computedPu: null, margin: null });
    expect(summary).toMatchObject({ totalHtCents: 18400, costSubtotalCents: 16000 });
  });

  it("are unavailable when the stored ones are incoherent, never calculated again", () => {
    const data = estimate("accepted");
    data.version.total_ht_cents += 1;
    const { result, rerender } = openEditor(data);
    for (const today of [{ laborRoles: AT_45, laborSplitEnabled: false }, { laborRoles: AT_50, laborSplitEnabled: true }]) {
      rerender(today);
      expect(result.current.settings.preview).toMatchObject({ breakdown: null, error: expect.any(String) });
      expect(result.current.summary).toBeNull();
      expect(result.current.totals).toBeNull();
      expect(result.current.shown.lines.map((line) => line.margin)).toEqual([null, null, null]);
    }
  });
});

describe("the amounts of a draft in the editor", () => {
  it("follow a new hourly rate, even when the draft holds a fresh snapshot", () => {
    const { result, rerender } = openEditor(estimate("draft"));
    expect(result.current.summary?.grossHtCents).toBe(19400);
    rerender({ laborRoles: AT_50, laborSplitEnabled: false });
    expect(result.current.shown.lines[0]).toMatchObject({ pu: 7300, gross: 14600 });
    expect(result.current.summary).toMatchObject({ grossHtCents: 20600, costSubtotalCents: 17000 });
    expect(result.current.settings.marginTierHint).toMatchObject({ costSubtotalCents: 17000 });
  });
});

describe("issuing the estimate from the open editor", () => {
  function issuing(rereadFails: boolean) {
    const draft = estimate("draft");
    const issued = estimate("accepted");
    const document = new EstimateEditorDocument({
      actorId: "actor-1", tenantId: draft.version.tenant_id, versionId: draft.version.id,
    });
    document.acceptRead(prepareEstimateEditorRead(draft, false));
    const scope = document.captureScope();
    const reportError = vi.fn();
    const rereadDocument = vi.fn(async () => {
      expect(document.getSnapshot().version?.status).toBe("draft");
      if (rereadFails) throw new Error("Lecture impossible.");
      document.acceptRead(prepareEstimateEditorRead(issued, false));
    });
    const { result } = renderHook(() => useEstimateStatusPublication({ document, scope, rereadDocument, reportError }));
    const publish = () => act(() => result.current({ ...issued.version, status: "sent" } as EstimateVersionRow));
    const amounts = () => {
      const { version, items } = document.getSnapshot();
      return openEditor({ ...draft, version: version!, items } as EstimateEditorData).result.current;
    };
    return { document, publish, amounts, reportError };
  }

  it("shows the version as issued with the amounts the server froze", async () => {
    const { document, publish, amounts } = issuing(false);
    await publish();
    expect(document.getSnapshot().version?.status).not.toBe("draft");
    expect(amounts().summary).toMatchObject({ totalHtCents: 18400, costSubtotalCents: 16000 });
  });

  it("shows unavailable amounts, not an earlier snapshot, when the frozen ones could not be read", async () => {
    const { document, publish, amounts, reportError } = issuing(true);
    await publish();
    expect(document.getSnapshot().version?.status).toBe("sent");
    expect(reportError).toHaveBeenCalledWith("Lecture impossible.");
    expect(amounts().summary).toBeNull();
  });
});
