import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

// What the member sees and does about the common band of two sheets (« Bande commune Z1/Z2 »). Ways it could mislead,
// written with it:
// - a band counted once before the member confirms it, or the confirmation hidden behind more than one tap;
// - a total that does not say what it counted once, or doublons the member cannot see linked on the plan;
// - « Ce sont deux éléments différents » missing, or a member who may only read offered the decisions;
// - the band drawn on the wrong sheet, or a doublon ringed on the sheet that does not hold it.

import type { ItemDetailPageFrame } from "@/components/takeoff/item-detail/ItemDetailPlanPane";
import { SheetBandLayer, SheetBandNote, shownBand, useSheetBands } from "@/components/takeoff/sheet-band/SheetBands";
import type { SheetBandCommand, SheetBandLevel, SheetBandsView } from "@/lib/takeoff/sheet-band-contracts";
import type { SheetBandsClient } from "@/lib/takeoff/sheet-band-client";

const sheet = (zone: "Z1" | "Z2", answerId: string) => ({ planLogicalId: zone === "Z1" ? "a0000000-0000-4000-8000-000000000001"
  : "a0000000-0000-4000-8000-000000000002", planContentSha256: (zone === "Z1" ? "a" : "b").repeat(64), page: 1, name: `R+1 ${zone}`,
zone, jobId: "f0000000-0000-4000-8000-000000000001", answerId, retained: zone === "Z1" ? 2 : 1 });
const Z1 = "e0000000-0000-4000-8000-000000000001";
const Z2 = "e0000000-0000-4000-8000-000000000002";
const WC = { z1: "90000000-0000-4000-8000-000000000001", z2: "90000000-0000-4000-8000-000000000003" };

function level(values: Partial<SheetBandLevel> = {}): SheetBandLevel {
  return {
    level: "R+1", label: "Z1/Z2", first: sheet("Z1", Z1), second: sheet("Z2", Z2), status: "proposed", state: "to_confirm",
    translation: { dx: 45.53, dy: 11.46 }, band: [59.22, 13.04, 70.61, 38.91], width_m: 11.39,
    shown: { first: [0.59, 0.31, 0.71, 0.92], second: [0.14, 0.04, 0.25, 0.65] },
    pairs: [{ first: { markId: WC.z1, x: 0.64, y: 0.4 }, second: { markId: WC.z2, x: 0.19, y: 0.13 }, distance_m: 0.09, distinct: false }],
    retained: 3, duplicates: 0, counted: 3, sentence: null, ...values,
  };
}

const frame = { page: 1, size: { width: 1000, height: 500 }, scale: 1 } as unknown as ItemDetailPageFrame;

afterEach(cleanup);

describe("SheetBandNote", () => {
  it("asks for the band's confirmation in one tap, with the translation and the band it is taken for", () => {
    const decide = vi.fn<(command: SheetBandCommand) => void>();
    render(<SheetBandNote shown={{ level: level(), side: "first" }} canEdit pending={false} failed={false} onDecide={decide} />);
    expect(screen.getByText(/Bande commune Z1\/Z2 · R\+1 · 11,4 m de large/)).toBeTruthy();
    expect(screen.getByText(/Confirmez-la pour compter une fois/)).toBeTruthy();
    // Proposed, nothing counted once yet: the total counts every mark retained.
    expect(screen.getByTestId("bande-commune-total").textContent).toBe("Total au R+1 sur Z1 et Z2 : 3 repères.");
    fireEvent.click(screen.getByRole("button", { name: "Confirmer la bande" }));
    expect(decide).toHaveBeenCalledWith({ kind: "band", first: { planLogicalId: sheet("Z1", Z1).planLogicalId,
      planContentSha256: "a".repeat(64), page: 1 }, second: { planLogicalId: sheet("Z2", Z2).planLogicalId,
      planContentSha256: "b".repeat(64), page: 1 }, decision: "confirmed", translation: { dx: 45.53, dy: 11.46 },
    band: [59.22, 13.04, 70.61, 38.91] });
  });

  it("says what a counting band counted once, and lets the member keep two elements apart", () => {
    const decide = vi.fn<(command: SheetBandCommand) => void>();
    render(<SheetBandNote shown={{ level: level({ status: "registered", state: "automatic", duplicates: 1, counted: 2,
      sentence: "dont 1 compté une fois sur la bande commune Z1/Z2" }), side: "second" }} canEdit pending={false} failed={false}
    onDecide={decide} />);
    expect(screen.queryByRole("button", { name: "Confirmer la bande" })).toBeNull();
    expect(screen.getByTestId("bande-commune-total").textContent)
      .toBe("Total au R+1 sur Z1 et Z2 : 2 repères, dont 1 compté une fois sur la bande commune Z1/Z2.");
    fireEvent.click(screen.getByRole("button", { name: "1 doublon de bande" }));
    const list = screen.getByRole("list", { name: "Doublons de bande" });
    expect(within(list).getByText(/sur Z1 et sur Z2, à 0,1 m l’un de l’autre/)).toBeTruthy();
    fireEvent.click(within(list).getByRole("button", { name: "Ce sont deux éléments différents" }));
    expect(decide).toHaveBeenCalledWith({ kind: "distinct", markId: WC.z1, otherMarkId: WC.z2, distinct: true });
  });

  it("offers a member who may only read no decision", () => {
    render(<SheetBandNote shown={{ level: level(), side: "first" }} canEdit={false} pending={false} failed={false} onDecide={vi.fn()} />);
    expect(screen.queryByRole("button", { name: "Confirmer la bande" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Ce n’est pas la bande commune" })).toBeNull();
  });

  it("lets the member come back on a refused band", () => {
    const decide = vi.fn<(command: SheetBandCommand) => void>();
    render(<SheetBandNote shown={{ level: level({ state: "rejected" }), side: "first" }} canEdit pending={false} failed={false}
      onDecide={decide} />);
    expect(screen.getByText(/Bande refusée/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Revenir sur ce refus" }));
    expect(decide).toHaveBeenCalledWith(expect.objectContaining({ kind: "band", decision: "cleared", translation: null, band: null }));
  });
});

describe("SheetBandLayer", () => {
  it("hatches the band on the sheet shown and rings its doublon, linked to the other sheet", () => {
    render(<SheetBandLayer frame={frame} shown={{ level: level({ state: "automatic" }), side: "second" }} />);
    expect(screen.getByTestId("bande-commune-hachures").getAttribute("data-state")).toBe("automatic");
    const ring = screen.getByRole("img", { name: "Doublon de bande : le même élément est retenu sur Z1, compté une fois" });
    expect(ring.getAttribute("data-mark")).toBe(WC.z2);
  });

  it("tells a ring the member kept apart", () => {
    render(<SheetBandLayer frame={frame} shown={{ level: level({ pairs: [{ ...level().pairs[0], distinct: true }] }), side: "first" }} />);
    expect(screen.getByRole("img", { name: "Repère gardé distinct de celui de Z2" }).getAttribute("data-mark")).toBe(WC.z1);
  });
});

describe("shownBand", () => {
  const view: SheetBandsView = { canEdit: true, levels: [level(), level({ level: "RDC", status: "same_view", first: sheet("Z1", "x"),
    second: sheet("Z2", "y") })] };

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
