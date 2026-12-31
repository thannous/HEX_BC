import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { createElement, type ComponentProps, type ReactNode } from "react";
import { SWRConfig } from "swr";
import { afterEach, describe, expect, it, vi } from "vitest";

import { useEstimateEditorActivityController } from "@/hooks/useEstimateEditorActivityController";
import { useEstimateEditorCalculation } from "@/hooks/useEstimateEditorCalculation";
import { useEstimateEditorHistoryController } from "@/hooks/useEstimateEditorHistoryController";
import { useEstimateEditorState } from "@/hooks/useEstimateEditorState";
import { useEstimateStatusPublication } from "@/hooks/useEstimateStatusPublication";
import { useEstimateV3Settings } from "@/hooks/useEstimateV3Settings";
import { UserProvider } from "@/lib/auth/user-context";
import { EstimateEditorDocument } from "@/lib/estimates/editor-document-state";
import type { EditorEstimateItem, EstimateVersionRow } from "@/lib/estimates/editor-items";
import { parseEstimateEditorData, type EstimateEditorData } from "@/lib/estimates/editor-read-contracts";
import { prepareEstimateEditorRead } from "@/lib/estimates/editor-read-snapshot";
import { projectEstimateV3Snapshot } from "@/lib/estimates/engine-v3";
import { buildEstimateV3SummaryView, readEstimateV3LineMargin, readEstimateV3SummaryMargin } from "@/lib/estimates/v3-editor";
import { computeEstimateV3SettingsPreview, readEstimateV3SettingsDraft } from "@/lib/estimates/v3-settings-payload";
import { createEstimateEditorResponseFixture } from "@/test/fixtures/estimate-editor-response";

vi.mock("next/navigation", async (original) => ({ ...await original<object>(), useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }));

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

type Issue = { laborSplit?: boolean; contractorRole?: "principal" | "subcontractor" };

/** The server's answer for a draft, or for a version issued at 45 €/h with the snapshot its freeze stores. */
function estimateResponse(status: "draft" | "accepted", { laborSplit = false, contractorRole = "principal" }: Issue = {}) {
  const fixture = createEstimateEditorResponseFixture();
  const line = { ...fixture.items[0], pu_ht_cents: null, line_total_ht_cents: null, line_tax_cents: null, line_total_ttc_cents: null };
  const version = { ...fixture.version, contractor_role: contractorRole, discount_amount_cents: 1000 };
  const items = [
    { ...line, id: PRICED, position: 0, line_nature: "supply_and_labor", ...(laborSplit
      // The same hour, a quarter of it in the workshop.
      ? { h_mo_atelier_per_unit: 0.25, k_mo_atelier: 1, labor_role_atelier_id: FITTER,
          h_mo_chantier_per_unit: 0.75, k_mo_chantier: 1, labor_role_chantier_id: FITTER }
      : { h_mo_per_unit: 1, labor_role_id: FITTER }) },
    { ...line, id: IMPOSED, position: 1, quantity: 1, unit_price_ht_cents: 5000, imposed_pu_ht_cents: 6000 },
    { ...line, id: NOT_PRICED, position: 2, pricing_status: "not_priced" },
  ];
  const { breakdown } = computeEstimateV3SettingsPreview({
    draft: readEstimateV3SettingsDraft(version), lines: items, laborRoles: AT_45, laborSplitEnabled: laborSplit,
  });
  const snapshot = projectEstimateV3Snapshot(breakdown!, { laborRoles: AT_45 });
  return {
    ...fixture,
    version: { ...version, ...snapshot.version, sale_coefficient_fo: 1.3, sale_coefficient_mo: 1.2, status,
      calc_snapshot_context: snapshot.context, calc_snapshot_content_revision: version.content_revision },
    items: items.map((item, index) => {
      const { h_mo, h_mo_atelier, h_mo_chantier, ...amounts } = snapshot.items[index];
      const hours = (value: string | null) => value === null ? null : Number(value);
      return { ...item, ...amounts, h_mo: hours(h_mo) ?? 0, h_mo_atelier: hours(h_mo_atelier), h_mo_chantier: hours(h_mo_chantier) };
    }),
  };
}

/** The estimate as the editor reads it. */
function estimate(status: "draft" | "accepted", issue?: Issue): EstimateEditorData {
  const response = estimateResponse(status, issue);
  return parseEstimateEditorData(response, response.version.id);
}

const NO_RATES = new Map<string, number>();
type Today = { laborRoles: typeof AT_45; laborSplitEnabled: boolean };

/** The amounts the grid, the footer and the summary bar read, for the rates and the labour split of today. */
function openEditor(data: EstimateEditorData, initialProps: Today = { laborRoles: AT_45, laborSplitEnabled: false }) {
  const marginTiers = [{ id: "tier", threshold_cents: 0, multiplier: 1.5 }] as never;
  const document = new EstimateEditorDocument({ actorId: "actor-1", tenantId: data.version.tenant_id, versionId: data.version.id });
  document.setConfirmedVersion(data.version);
  return renderHook(({ laborRoles, laborSplitEnabled }: Today) => {
    const settings = useEstimateV3Settings({ document, version: data.version, items: data.items, laborRoles, laborSplitEnabled, marginTiers })!;
    const breakdown = settings.preview?.breakdown ?? null;
    const { editorDisplayItems, v3Lines, totals } = useEstimateEditorCalculation({
      items: data.items as EditorEstimateItem[], settings: null, savedSettings: null, version: data.version, calcEngineVersion: 1,
      isReadOnly: data.version.status !== "draft", isLaborSplitEnabled: laborSplitEnabled,
      laborRateById: NO_RATES, laborRateAtelierById: NO_RATES, laborRateChantierById: NO_RATES, v3Breakdown: breakdown,
      v3AmountsUnavailable: settings.isFrozen && breakdown === null,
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

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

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

  it("keep the workshop and site split of the issue once the option is off", () => {
    const { result } = openEditor(estimate("accepted", { laborSplit: true }), { laborRoles: AT_50, laborSplitEnabled: false });
    const { breakdown } = result.current.settings.preview!;
    expect(breakdown?.params.labor_split_enabled).toBe(true);
    expect(breakdown?.lines[0]).toMatchObject({
      labor_split: true, pu_ht_cents: 6700, cost_ht_cents: 11000,
      snapshot_mo_atelier_ht_cents: expect.any(Number), snapshot_mo_chantier_ht_cents: expect.any(Number),
    });
    expect(breakdown?.totals.cost_subtotal_cents).toBe(16000);
  });

  it("keep the reverse charge of a subcontractor's estimate", () => {
    const { result } = openEditor(estimate("accepted", { contractorRole: "subcontractor" }), { laborRoles: AT_50, laborSplitEnabled: true });
    expect(result.current.settings.preview?.breakdown?.params.reverse_charge).toBe(true);
    expect(result.current.summary).toMatchObject({ reverseCharge: true, totalHtCents: 18400, totalTaxCents: 0, payableTtcCents: 18400 });
    expect(result.current.shown.lines.map(({ margin }) => margin?.costCents)).toEqual([11000, 5000, 0]);
  });

  it("leave the line costs and the labour split unknown when one stored line differs, even with the right totals", () => {
    const data = estimate("accepted");
    const line = data.items[0] as unknown as Record<string, number>;
    // One euro of the line moved from labour to supply: every total stays what it was.
    line.snapshot_gross_fo_ht_cents += 100;
    line.snapshot_fo_ht_cents += 100;
    line.snapshot_mo_ht_cents -= 100;
    line.snapshot_mo_chantier_ht_cents -= 100;
    const { result } = openEditor(data);
    expect(result.current.summary).toMatchObject({ totalHtCents: 18400, costSubtotalCents: 16000 });
    expect(result.current.shown.lines.map(({ margin }) => margin)).toEqual([null, null, null]);
    expect(result.current.settings.preview?.breakdown?.lines.map((shown) => shown.labor_split)).toEqual([null, null, null]);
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
      for (const line of result.current.shown.lines) {
        expect(line).toMatchObject({ pu: null, net: null, tax: null, ttc: null, fo: null, mo: null, margin: null });
      }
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
  /** Each read of the document after the issue: the issued version, or what goes wrong instead. */
  type Reread = "issued" | "fails" | "still a draft" | "from before the issue";

  function issuing(...rereads: Reread[]) {
    const draft = estimate("draft");
    const issued = estimate("accepted");
    issued.version.updated_at = "2026-10-28T10:05:00.123456Z";
    const document = new EstimateEditorDocument({
      actorId: "actor-1", tenantId: draft.version.tenant_id, versionId: draft.version.id,
    });
    document.acceptRead(prepareEstimateEditorRead(draft, false));
    const scope = document.captureScope();
    const reportError = vi.fn();
    const rereadDocument = vi.fn(async () => {
      expect(document.getSnapshot().version?.status).toBe("draft");
      const reread = rereads.shift();
      if (reread === "fails") throw new Error("Lecture impossible.");
      if (reread === "still a draft") return;
      const version = reread === "issued" ? issued.version : { ...issued.version, updated_at: draft.version.updated_at };
      document.acceptRead(prepareEstimateEditorRead({ ...issued, version }, false));
    });
    const { result } = renderHook(() => useEstimateStatusPublication({ document, scope, rereadDocument, reportError }));
    const publish = () => act(() => result.current({ ...issued.version, status: "sent" } as EstimateVersionRow));
    const amounts = () => {
      const { version, items } = document.getSnapshot();
      return openEditor({ ...draft, version: version!, items } as EstimateEditorData).result.current;
    };
    return { document, publish, amounts, reportError, rereadDocument };
  }

  it.each<Reread[][]>([[["issued"]], [["fails", "issued"]], [["still a draft", "issued"]]])(
    "shows the version as issued with the amounts the server froze (%s)", async (rereads) => {
      const { document, publish, amounts, reportError } = issuing(...rereads);
      await publish();
      expect(document.getSnapshot().version?.status).not.toBe("draft");
      expect(amounts().summary).toMatchObject({ totalHtCents: 18400, costSubtotalCents: 16000 });
      expect(reportError).not.toHaveBeenCalled();
    });

  it.each<Reread[][]>([[["fails", "fails"]], [["still a draft", "still a draft"]], [["fails", "from before the issue"]]])(
    "shows no amount and says that the estimate was sent when the frozen ones could not be read (%s)", async (rereads) => {
      const { document, publish, amounts, reportError, rereadDocument } = issuing(...rereads);
      await publish();
      expect(rereadDocument).toHaveBeenCalledTimes(2);
      expect(document.getSnapshot().version?.status).toBe("sent");
      expect(reportError).toHaveBeenCalledExactlyOnceWith(
        "Le devis est envoyé, mais ses montants n'ont pas pu être relus. Rechargez la page.");
      const { summary, shown } = amounts();
      expect(summary).toBeNull();
      expect(shown.lines.map(({ pu, net, fo, mo }) => [pu, net, fo, mo])).toEqual(Array(3).fill([null, null, null, null]));
    });
});

describe("the open editor, from the server's answers to its grid", () => {
  type Ready = Extract<ReturnType<typeof useEstimateEditorState>["meta"], { kind: "ready" }>;

  /** The whole editor over a server that knows this estimate and its status; it refuses every other route. */
  function openWholeEditor(server: { read: () => unknown; sent?: () => unknown }) {
    const { id: versionId, tenant_id: tenantId } = estimateResponse("draft").version;
    const profile = { id: "77777777-7777-4777-8777-777777777777", full_name: "Alice", phone: null, job_title: null,
      work_email: "alice@test.local", role: "buyer", ui_mode: "expert", tenant_id: tenantId, tenant_role: "admin" } as const;
    const refused = () => Response.json({ ok: false, error: { message: "Indisponible." } }, { status: 503 });
    const answers: Record<string, () => unknown> = {
      [`GET /api/estimates/${versionId}`]: server.read,
      [`GET /api/estimates/${versionId}/gating`]: () => ({ canSend: true, blockingFlags: [], warningFlags: [], stalePriceDays: 30,
        checkedAt: "2026-10-28T10:00:00.000Z" }),
      [`POST /api/estimates/${versionId}/lock`]: () => ({ acquired: true, lock: { version_id: versionId, user_id: profile.id,
        is_current_user: true, is_current_session: true, expires_at: "2100-01-01T00:00:00.000Z" } }),
      [`PATCH /api/estimates/${versionId}/status`]: () => ({ version: server.sent?.() }),
    };
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const answer = answers[`${init?.method ?? "GET"} ${String(input)}`]?.();
      return answer ? Response.json({ ok: true, data: answer }) : refused();
    }));
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const wrapper = ({ children }: { children: ReactNode }) => createElement(SWRConfig, { value: { provider: () => new Map() } },
      createElement(UserProvider, { initialUserEmail: profile.work_email, initialProfile: profile } as ComponentProps<typeof UserProvider>, children));
    const { result } = renderHook(() => {
      const historyController = useEstimateEditorHistoryController({ scopeKey: "test", reportError: vi.fn() });
      const activityController = useEstimateEditorActivityController({
        actorId: profile.id, tenantId, routeVersionId: versionId, isAdmin: false });
      return useEstimateEditorState({ versionId, historyController, activityController }).meta;
    }, { wrapper });
    const ready = () => {
      expect(result.current.kind).toBe("ready");
      return result.current as Ready;
    };
    return { ready };
  }

  it("gives the grid the frozen amounts and the labour columns of the issue", async () => {
    const { ready } = openWholeEditor({ read: () => estimateResponse("accepted", { laborSplit: true }) });
    await waitFor(ready);
    const { editorTableProps, summaryBarProps, v3Grid } = ready();
    expect(editorTableProps.isLaborSplitEnabled).toBe(true);
    expect(v3Grid).toMatchObject({ isFrozen: true, amountsUnavailable: false });
    expect(v3Grid?.lines.get(PRICED)).toMatchObject({ gross_ht_cents: 13400, labor_split: true });
    expect(summaryBarProps).toMatchObject({ isFrozen: true, v3Summary: { totalHtCents: 18400 } });
  });

  it("keeps the amounts of a draft it cannot price yet", async () => {
    const draft = estimateResponse("draft");
    const { ready } = openWholeEditor({ read: () => ({ ...draft, version: { ...draft.version, sale_coefficient_fo: null } }) });
    await waitFor(ready);
    const { editorTableProps, summaryBarProps, v3Grid } = ready();
    expect(summaryBarProps.v3Summary).toBeNull();
    expect(v3Grid).toMatchObject({ isFrozen: false, amountsUnavailable: false });
    expect(editorTableProps.items[1]).toMatchObject({ pu_ht_cents: 6000 });
  });

  /** Sends the open draft; `rereads` answers each read of the estimate that follows. */
  async function sendFromEditor(...rereads: unknown[]) {
    let isSent = false;
    const { ready } = openWholeEditor({
      read: () => isSent ? rereads.shift() : estimateResponse("draft"),
      sent: () => {
        isSent = true;
        return { ...estimateResponse("accepted").version, status: "sent" };
      },
    });
    await waitFor(ready);
    expect(ready().editorTableProps.items[1]).toMatchObject({ pu_ht_cents: 6000 });
    await waitFor(() => expect(ready().toolbarProps.isStatusActionsDisabled).toBe(false));
    act(() => ready().toolbarProps.onAdvancedSend?.());
    await waitFor(() => expect(ready().sendGatingDialogProps.isOpen).toBe(true));
    act(() => ready().sendGatingDialogProps.onConfirm());
    await waitFor(() => expect(ready().sendGatingDialogProps.isOpen).toBe(false));
    return ready();
  }

  it("shows the frozen amounts once sent, when the first read fails and the second succeeds", async () => {
    const { alertsProps, summaryBarProps, v3Grid } = await sendFromEditor(undefined, estimateResponse("accepted"));
    expect(v3Grid).toMatchObject({ isFrozen: true, amountsUnavailable: false });
    expect(summaryBarProps.v3Summary).toMatchObject({ totalHtCents: 18400 });
    expect(alertsProps.actionError).toBeNull();
  });

  it("gives no amount once sent when the frozen ones cannot be read", async () => {
    const { alertsProps, editorTableProps, summaryBarProps, toolbarProps, v3Grid } = await sendFromEditor();
    expect(toolbarProps.status).toBe("sent");
    expect(v3Grid).toMatchObject({ isFrozen: true, amountsUnavailable: true });
    for (const item of editorTableProps.items) expect(item).toMatchObject({ pu_ht_cents: null, line_total_ht_cents: null });
    expect(summaryBarProps.v3Summary).toBeNull();
    expect(alertsProps.actionError).toMatch(/^Le devis est envoyé, mais ses montants/);
  });
});
