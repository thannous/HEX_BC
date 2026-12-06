import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createPricingRoundController, type PricingRoundEditor } from "@/components/estimates/editor/pricing-round-controller";
import type { EstimateItem } from "@/lib/estimates/editor-read-client";

import { AssistantPricingRoundCard } from "./AssistantPricingRoundCard";

// The card of the pricing round (TI-746). Ways it could write without the member: a key meant for the composer reaching
// « Appliquer », the focus landing on it, an amount the model computed instead of the engine's simulation.
const LINE = "7c4a1d85-3f44-4e6a-8a31-3d9f5d4b0001";
const TOKEN = "2026-12-04T09:00:00.000000+00:00";

function round(options: { stored?: boolean } = {}) {
  const item = {
    id: LINE, item_type: "line", parent_id: null, position: 1, title: "Vanne à sphère DN 50", quantity: 12, unit_code: "u",
    pricing_status: "priced", k_fo: 1.3, unit_price_ht_cents: null,
  } as unknown as EstimateItem;
  const editor = {
    versionId: "7c4a1d85-3f44-4e6a-8a31-3d9f5d4b0002",
    read: () => ({ items: [item], flags: { [LINE]: ["missing_price"] }, isV3: true, currency: "EUR", writable: true, pending: false, token: TOKEN }),
    previewItemPatch: (_id: string, patch: object) => ({ data: { ...item, ...patch } }),
    patchItem: vi.fn(), retainOffer: vi.fn(() => true), showLine: vi.fn(() => true), lineUnit: () => "u",
    simulate: vi.fn(async () => ({
      before_basis: options.stored ? "stored" as const : "computed" as const,
      lines: [{ item_id: LINE, before: { pu_ht_cents: null, line_total_ht_cents: null, ...(options.stored ? {} : { cost_ht_cents: 0 }) },
        after: { pu_ht_cents: 13_520, line_total_ht_cents: 162_240, cost_ht_cents: 100_800 } }],
      total_ht_cents: { before: 439_140, after: 601_380 },
    })),
    readOffers: vi.fn(),
  };
  return { editor, controller: createPricingRoundController(editor as unknown as PricingRoundEditor) };
}

afterEach(cleanup);

describe("the pricing round's card", () => {
  it("shows the engine's before and after, net of the discount on engine 3, and gives « Appliquer » no focus", async () => {
    const { controller } = round();
    render(<AssistantPricingRoundCard controller={controller} />);
    await act(() => controller.prepare(LINE, { type: "k_fo", kFo: 1.15 }));
    const card = screen.getByRole("article", { name: "Proposition · Vanne à sphère DN 50" });
    expect(card).toHaveTextContent("K FO 1,3 → 1,15");
    expect(card).toHaveTextContent(/Total de la ligne(net de remise et d’arrondi)+— → 1\s622,40\s€/);
    expect(card).toHaveTextContent(/Total HT du devis.*4\s391,40\s€ → 6\s013,80\s€/);
    expect(card).toHaveTextContent("Rien n’est enregistré avant « Appliquer »");
    expect(screen.getByText("Tournée de chiffrage")).toHaveTextContent("Tournée de chiffrage 1 / 1");
    expect(screen.getByRole("button", { name: "Appliquer" })).not.toHaveFocus();
  });

  it("says when the « before » is the stored amounts, without a cost recalculated", async () => {
    const { controller } = round({ stored: true });
    render(<AssistantPricingRoundCard controller={controller} />);
    await act(() => controller.prepare(LINE, { type: "k_fo", kFo: 1.15 }));
    expect(screen.getByRole("article")).toHaveTextContent(/Prix de revient(avant : non recalculé)+— → 1\s008,00\s€/);
    expect(screen.getByRole("article")).toHaveTextContent("Avant : montants enregistrés du devis");
  });

  it("applies nothing on the Entrée meant for the composer, and applies on the member's click only", async () => {
    const { controller, editor } = round();
    const send = vi.fn((event: React.FormEvent) => event.preventDefault());
    render(
      <form onSubmit={send}>
        <input aria-label="Message" />
        <textarea aria-label="Question" />
        <AssistantPricingRoundCard controller={controller} />
      </form>,
    );
    await act(() => controller.prepare(LINE, { type: "k_fo", kFo: 1.15 }));
    const user = userEvent.setup();
    await user.click(screen.getByRole("textbox", { name: "Question" }));
    await user.keyboard("{Enter}");
    await user.click(screen.getByRole("textbox", { name: "Message" }));
    await user.keyboard("{Enter}");
    expect(send).toHaveBeenCalledOnce();
    expect(editor.patchItem).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Appliquer" }));
    expect(editor.patchItem).toHaveBeenCalledExactlyOnceWith(LINE, { k_fo: 1.15 });
    expect(screen.getByRole("status")).toHaveTextContent("Ctrl+Z dans la grille la défait jusqu’à son enregistrement");
  });

  it("draws « Appliquer » as the card's one ink action, « Ignorer » as its other answer, and moving on as a quiet one", async () => {
    const { controller } = round();
    render(<AssistantPricingRoundCard controller={controller} />);
    await act(() => controller.prepare(LINE, { type: "k_fo", kFo: 1.15 }));
    const actions = screen.getAllByRole("button").map((button) => [button.textContent, button.dataset.variant]);
    expect(actions).toEqual([["Appliquer", "primary"], ["Ignorer", "outline"], ["Ligne suivante →", "ghost"]]);
    // As on the board: the line's name as the title, the round in the meta line; the card is still named a proposal.
    expect(screen.getByRole("heading")).toHaveTextContent(/^Vanne à sphère DN 50$/);
    expect(screen.getByTitle("Vanne à sphère DN 50")).toBeVisible();
    expect(screen.getByRole("article", { name: "Proposition · Vanne à sphère DN 50" })).toBeInTheDocument();
  });

  it("ignores a proposal without writing", async () => {
    const { controller, editor } = round();
    render(<AssistantPricingRoundCard controller={controller} />);
    await act(() => controller.prepare(LINE, { type: "k_fo", kFo: 1.15 }));
    await userEvent.setup().click(screen.getByRole("button", { name: "Ignorer" }));
    expect(screen.queryByRole("button", { name: "Appliquer" })).toBeNull();
    expect(screen.getByRole("status")).toHaveTextContent("rien n’a été écrit");
    expect(editor.patchItem).not.toHaveBeenCalled();
  });
});
