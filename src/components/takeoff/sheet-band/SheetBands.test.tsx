import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

// What the member sees and does about the common band of two sheets (« Bande commune Z1/Z2 »). Ways it could mislead,
// written with it:
// - a band counted once before the member confirms it, or the confirmation hidden behind more than one tap;
// - a total that says it is already deducted while the poste's quantity and its send still add the sheets;
// - doublons the member cannot see linked on the plan, or « Ce sont deux éléments différents » missing;
// - a member who may only read offered the decisions; a target under the finger's size on a tablet;
// - a sheet without registration left without a way to recompute it.

import type { ItemDetailPageFrame } from "@/components/takeoff/item-detail/ItemDetailPlanPane";
import { recomputeNotice, SheetBandLayer, SheetBandNote, shownBand, useSheetBands, type SheetBandShown } from "@/components/takeoff/sheet-band/SheetBands";
import type { SheetBandCommand, SheetBandEntry, SheetBandLevel, SheetBandsView } from "@/lib/takeoff/sheet-band-contracts";
import type { SheetBandsClient } from "@/lib/takeoff/sheet-band-client";

const ITEM = "d0000000-0000-4000-8000-000000000001";
const Z1 = "e0000000-0000-4000-8000-000000000001";
const Z2 = "e0000000-0000-4000-8000-000000000002";
const WC = { z1: "90000000-0000-4000-8000-000000000001", z2: "90000000-0000-4000-8000-000000000003" };
const sheet = (zone: "Z1" | "Z2", answerId: string, missingAnchors = false) => ({ planLogicalId: zone === "Z1"
  ? "a0000000-0000-4000-8000-000000000001" : "a0000000-0000-4000-8000-000000000002", planContentSha256: (zone === "Z1" ? "a" : "b").repeat(64),
page: 1, name: `R+1 ${zone}`, zone, jobId: zone === "Z1" ? "f0000000-0000-4000-8000-000000000001" : "f0000000-0000-4000-8000-000000000002",
answerId, retained: zone === "Z1" ? 2 : 1, missingAnchors, scan: false });

function band(values: Partial<SheetBandEntry> = {}): SheetBandEntry {
  return {
    first: sheet("Z1", Z1), second: sheet("Z2", Z2), label: "Z1/Z2", status: "proposed", reason: null, state: "to_confirm",
    translation: { dx: 45.53, dy: 11.46 }, band: [59.22, 13.04, 70.61, 38.91], width_m: 11.39,
    shown: { first: [0.59, 0.31, 0.71, 0.92], second: [0.14, 0.04, 0.25, 0.65] },
    pairs: [{ first: { markId: WC.z1, x: 0.64, y: 0.4 }, second: { markId: WC.z2, x: 0.19, y: 0.13 }, distance_m: 0.09, distinct: false,
      counted: false }],
    ...values,
  };
}

function level(entry: SheetBandEntry = band(), values: Partial<SheetBandLevel> = {}): SheetBandLevel {
  return { level: "R+1", building: "A", label: "Z1/Z2", sheets: [entry.first, entry.second], bands: [entry], retained: 3,
    duplicates: 0, sentence: null, ...values };
}

const shown = (entry: SheetBandEntry, side: "first" | "second" = "first", values: Partial<SheetBandLevel> = {}): SheetBandShown =>
  ({ level: level(entry, values), band: entry, side });
const frame = { page: 1, size: { width: 1000, height: 500 }, scale: 1 } as unknown as ItemDetailPageFrame;

afterEach(cleanup);

describe("SheetBandNote", () => {
  it("asks for the band's confirmation in one tap, with the translation and the band it is taken for", () => {
    const decide = vi.fn<(command: SheetBandCommand) => void>();
    render(<SheetBandNote shown={shown(band())} itemId={ITEM} canEdit pending={false} failed={false} onDecide={decide} />);
    expect(screen.getByText(/Bande commune Z1\/Z2 · R\+1 · 11,4 m de large/)).toBeTruthy();
    expect(screen.getByText(/Confirmez-la pour compter une fois/)).toBeTruthy();
    expect(screen.getByTestId("bande-commune-total").textContent).toBe("3 repères retenus au R+1 sur Z1 et Z2.");
    const confirm = screen.getByRole("button", { name: "Confirmer la bande" });
    expect(confirm.className).toContain("pointer-coarse:min-h-11");
    fireEvent.click(confirm);
    expect(decide).toHaveBeenCalledWith({ kind: "band", first: { planLogicalId: sheet("Z1", Z1).planLogicalId,
      planContentSha256: "a".repeat(64), page: 1 }, second: { planLogicalId: sheet("Z2", Z2).planLogicalId,
      planContentSha256: "b".repeat(64), page: 1 }, decision: "confirmed", translation: { dx: 45.53, dy: 11.46 },
    band: [59.22, 13.04, 70.61, 38.91] });
  });

  it("says what is to count once, never a total already deducted, and lets the member keep two elements apart", () => {
    const decide = vi.fn<(command: SheetBandCommand) => void>();
    const entry = band({ status: "registered", state: "automatic", pairs: [{ ...band().pairs[0], counted: true }] });
    render(<SheetBandNote shown={shown(entry, "second", { duplicates: 1,
      sentence: "dont 1 à compter une fois sur la bande commune Z1/Z2 : 1 à déduire" })} itemId={ITEM} canEdit pending={false}
    failed={false} onDecide={decide} />);
    expect(screen.queryByRole("button", { name: "Confirmer la bande" })).toBeNull();
    expect(screen.getByTestId("bande-commune-total").textContent)
      .toBe("3 repères retenus au R+1 sur Z1 et Z2, dont 1 à compter une fois sur la bande commune Z1/Z2 : 1 à déduire.");
    expect(screen.queryByText(/compté une fois/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "1 doublon à compter une fois" }));
    const list = screen.getByRole("list", { name: "Doublons de bande" });
    expect(within(list).getByText(/sur Z1 et sur Z2, à 0,1 m l’un de l’autre/)).toBeTruthy();
    fireEvent.click(within(list).getByRole("button", { name: "Ce sont deux éléments différents" }));
    expect(decide).toHaveBeenCalledWith({ kind: "distinct", markId: WC.z1, otherMarkId: WC.z2, distinct: true });
  });

  it("offers a member who may only read no decision", () => {
    render(<SheetBandNote shown={shown(band())} itemId={ITEM} canEdit={false} pending={false} failed={false} onDecide={vi.fn()} />);
    expect(screen.queryByRole("button", { name: "Confirmer la bande" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Ce n’est pas la bande commune" })).toBeNull();
  });

  it("asks again after a refusal given for other sheets, and lets the member come back on a refusal", () => {
    const decide = vi.fn<(command: SheetBandCommand) => void>();
    const { unmount } = render(<SheetBandNote shown={shown(band({ status: "registered", state: "to_confirm_again" }))} itemId={ITEM}
      canEdit pending={false} failed={false} onDecide={decide} />);
    expect(screen.getByRole("button", { name: "Confirmer la bande" })).toBeTruthy();
    unmount();
    render(<SheetBandNote shown={shown(band({ state: "rejected" }))} itemId={ITEM} canEdit pending={false} failed={false} onDecide={decide} />);
    fireEvent.click(screen.getByRole("button", { name: "Revenir sur ce refus" }));
    expect(decide).toHaveBeenCalledWith(expect.objectContaining({ kind: "band", decision: "cleared", translation: null, band: null }));
  });

  it("offers to recompute the registration of a sheet that has none", () => {
    const decide = vi.fn<(command: SheetBandCommand) => void>();
    const entry = band({ first: sheet("Z1", Z1, true), status: "unregistered", reason: "no_anchor", state: "none", translation: null,
      band: null, width_m: null, shown: null, pairs: [] });
    render(<SheetBandNote shown={{ level: level(entry), band: null, side: "first" }} itemId={ITEM} canEdit pending={false} failed={false}
      notice="Recalage recalculé pour 1 feuille." onDecide={decide} />);
    expect(screen.getByText(/Z1 : aucun recalage enregistré/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Recalculer le recalage" }));
    expect(decide).toHaveBeenCalledWith({ kind: "anchors", itemId: ITEM, jobId: sheet("Z1", Z1).jobId });
    expect(screen.getByText("Recalage recalculé pour 1 feuille.")).toBeTruthy();
  });
});

describe("recomputeNotice", () => {
  it("says which sheets a recompute skipped, and why", () => {
    expect(recomputeNotice({ computed: 1, skipped: [{ sheet: "RDC Z1", reason: "plan numérisé, sans texte à recaler" }] }))
      .toBe("Recalage recalculé pour 1 feuille. RDC Z1 : plan numérisé, sans texte à recaler.");
    expect(recomputeNotice({ computed: 0, skipped: [] })).toBe("Aucun recalage recalculé.");
  });

  it("tells a sheet recorded as a scan, with no recompute offered for it", () => {
    const entry = band({ first: { ...sheet("Z1", Z1), scan: true }, status: "unregistered", reason: "no_anchor", state: "none",
      translation: null, band: null, width_m: null, shown: null, pairs: [] });
    render(<SheetBandNote shown={{ level: level(entry), band: null, side: "first" }} itemId={ITEM} canEdit pending={false} failed={false}
      onDecide={vi.fn()} />);
    expect(screen.getByText(/Z1 : plan numérisé, sans texte à recaler/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Recalculer le recalage" })).toBeNull();
  });
});

describe("SheetBandLayer", () => {
  const onZ2 = { answerId: Z2, jobId: "j", page: 1 };

  it("hatches the band on the sheet shown and rings its doublon, linked to the other sheet", () => {
    const entry = band({ state: "automatic", pairs: [{ ...band().pairs[0], counted: true }] });
    render(<SheetBandLayer frame={frame} shown={shown(entry, "second")} sheet={onZ2} />);
    expect(screen.getByTestId("bande-commune-hachures").getAttribute("data-state")).toBe("automatic");
    const ring = screen.getByRole("img", { name: "Doublon de bande : le même élément est retenu sur Z1, à compter une fois" });
    expect(ring.getAttribute("data-mark")).toBe(WC.z2);
  });

  it("tells a ring the member kept apart", () => {
    render(<SheetBandLayer frame={frame} shown={shown(band({ pairs: [{ ...band().pairs[0], distinct: true }] }))}
      sheet={{ answerId: Z1, jobId: "j", page: 1 }} />);
    expect(screen.getByRole("img", { name: "Repère gardé distinct de celui de Z2" }).getAttribute("data-mark")).toBe(WC.z1);
  });
});

describe("shownBand", () => {
  const sameView = band({ status: "same_view", first: sheet("Z1", "x"), second: sheet("Z2", "y") });
  const view: SheetBandsView = { canEdit: true, levels: [level(), { ...level(sameView), level: "RDC" }] };

  it("finds the band of the sheet shown, and which sheet it is", () => {
    expect(shownBand(view, { answerId: Z2, jobId: "j", page: 1 })?.side).toBe("second");
    expect(shownBand(view, { answerId: Z2, jobId: "j", page: 2 })).toBeNull();
    // Two views of one zone are no band.
    expect(shownBand(view, { answerId: "x", jobId: "j", page: 1 })).toBeNull();
  });
});

describe("useSheetBands", () => {
  it("reads the bands again once the member's word is recorded", async () => {
    const read = vi.fn(async () => ({ canEdit: true, levels: [level()] }));
    const decide = vi.fn(async () => ({ done: true as const }));
    const client = { read, decide } as unknown as SheetBandsClient;
    const { result } = renderHook(() => useSheetBands({ projectId: "p", itemId: "i", jobId: "j", refresh: 0, client }));
    await waitFor(() => expect(result.current.view?.levels).toHaveLength(1));
    await act(async () => { await result.current.decide({ kind: "distinct", markId: WC.z1, otherMarkId: WC.z2, distinct: true }); });
    await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
    expect(decide).toHaveBeenCalledTimes(1);
  });
});
