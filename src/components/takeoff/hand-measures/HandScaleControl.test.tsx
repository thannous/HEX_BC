import { fireEvent, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { handScaleDenominator } from "@/lib/takeoff/plan-traces/scale";

import { OTHER_ITEM, SIZE, VIEWER, at, double, frame, mount, page, setUpHandMeasuresTests, trace, verified } from "./HandMeasures.test-utils";
import { HandScaleControl } from "./HandScaleControl";

setUpHandMeasuresTests();

const children = <HandScaleControl />;
const printed = (str: string) => frame({ printedLabels: async () => ({ status: "read", labels: [], lines: [],
  texts: [{ str, x: 700, y: 300, width: 90, height: 8, angle: 0 }] }) });
const control = (name: RegExp) => screen.findByRole("button", { name });
const cote = { text: "5,00", value_m: 5, measured_m: 4.96, consistent: true, tolerance: 0.02, deviation: 0.008 };

describe("scale in the permanent plan tools", () => {
  it("prefills the printed scale on a page without analysis, saves a typed ratio and reopens it on this page only", async () => {
    const { state, client } = double();
    state.probeScale = null;
    const options = { children, frame: printed("Échelle 1/50") };
    const first = mount(client, options);
    fireEvent.click(await control(/Échelle.*1\/50.*À vérifier/));
    const input = await screen.findByLabelText("Échelle à appliquer");
    expect(input).toHaveValue("50");
    expect(state.commands).toEqual([]);
    fireEvent.change(input, { target: { value: "1/0" } });
    expect(await control(/Confirmer l’échelle/)).toBeDisabled();
    fireEvent.change(input, { target: { value: "1:100" } });
    fireEvent.click(await control(/Confirmer l’échelle/));
    expect(await control(/Échelle.*1\/100.*Confirmée/)).toBeVisible();
    expect(state.commands).toHaveLength(1);
    expect(handScaleDenominator(state.pages[0].hand!, SIZE)).toMatchObject({ denominator: expect.closeTo(100) });
    first.unmount();
    const next = mount(client, options);
    fireEvent.click(await control(/Échelle.*1\/100.*Confirmée/));
    next.update({ page: 2, frame: frame({ page: 2 }) });
    expect(await control(/Échelle.*Non renseignée/)).toBeVisible();
    expect(screen.queryByLabelText("Échelle à appliquer")).toBeNull();
    expect(state.commands).toHaveLength(1);
  });

  it("keeps the printed scale editable without claiming evidence on a dense page", async () => {
    const { state, client } = double({ pages: [page({ scale: null })] });
    const texts = ["Échelle 1/50", "5,00"].map((str, index) => ({ str, x: 700, y: 300 + 50 * index, width: 90, height: 8, angle: 0 }));
    const dense = frame({ printedLabels: async () => ({ status: "read", labels: [], lines: [], texts }) },
      { status: "too_dense", refusal: "Trop de traits", limit: 500000 });
    vi.stubGlobal("Worker", class {});
    try {
      mount(client, { children, frame: dense });
      const button = await control(/1\/50.*À vérifier/);
      expect(button).not.toHaveTextContent("%");
      fireEvent.click(button);
      expect(await screen.findByText(/trop dense/)).toBeVisible();
      expect(screen.getByLabelText("Échelle à appliquer")).toHaveValue("50");
      expect(await control(/Vérifier sur une cote/)).toBeEnabled();
      expect(state.commands).toEqual([]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("offers a new dimension instead of a dead ratio form when a manual correction supersedes a contradicted cartouche", async () => {
    const hand = { from: at(100, 100), to: at(460, 100), unit: "m" as const, length: 12.7, setBy: VIEWER, setAt: "2026-01-02T00:00:00Z" };
    const { client, state } = double({ pages: [page({ scale: null, hand })] });
    const texts = ["Échelle 1/50", "5,00"].map((str, index) => ({ str, x: 700, y: 300 + 50 * index, width: 90, height: 8, angle: 0 }));
    vi.stubGlobal("Worker", class {
      onmessage?: (event: unknown) => void;
      postMessage() { this.onmessage?.({ data: [{ ...cote, consistent: false, measured_m: 2.5 }] }); }
      terminate() {}
    });
    try {
      mount(client, { children, frame: frame({ printedLabels: async () => ({ status: "read", labels: [], lines: [], texts }) }) });
      fireEvent.click(await control(/1\/100.*Confirmée/));
      expect(await screen.findByText(/échelle imprimée contradictoire/)).toBeVisible();
      expect(screen.queryByLabelText("Échelle à appliquer")).toBeNull();
      expect(await control(/Vérifier sur une cote/)).toBeEnabled();
      expect(state.commands).toEqual([]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("shows a verified ratio and its independent control without writing on open", async () => {
    const { client, state } = double();
    state.probeScale = { ...verified, cotes: [cote] };
    mount(client, { children });
    fireEvent.click(await control(/1\/50.*Vérifiée.*99,2 %/));
    expect(await screen.findByText(/4,96 m mesurés pour 5 m indiqués/)).toBeVisible();
    expect(screen.queryByLabelText("Échelle à appliquer")).toBeNull();
    expect(state.commands).toEqual([]);
  });

  it("warns before recalculating other traces and blocks edits for a sent item", async () => {
    const traced = page({ scale: null, traces: [trace(1, [at(100, 100), at(200, 100)], { itemId: OTHER_ITEM })] });
    const first = mount(double({ pages: [traced] }).client, { children });
    fireEvent.click(await control(/Échelle.*Non renseignée/));
    const input = await screen.findByLabelText("Échelle à appliquer");
    fireEvent.change(input, { target: { value: "75" } });
    expect(await screen.findByText(/tracé de cette page sera recalculé/)).toBeVisible();
    first.unmount();
    mount(double({ pages: [traced], sent: [OTHER_ITEM] }).client, { children });
    fireEvent.click(await control(/Échelle.*Non renseignée/));
    expect(await screen.findByText(/Échelle figée/)).toBeVisible();
    expect(screen.queryByLabelText("Échelle à appliquer")).toBeNull();
  });

  it("warns before replacing the one hand calibration with the scale of another view", async () => {
    const main = { title: "Plan", bounds_pt: null, denominator: 50, status: "no_dimension" as const, cotes: [] };
    const detail = { ...main, title: "Coupe", bounds_pt: { x0: 650, y0: 50, x1: 980, y1: 450 }, denominator: 20 };
    const hand = { from: at(100, 100), to: at(360, 100), unit: "m" as const, length: 5, setBy: VIEWER, setAt: "2026-01-02T00:00:00Z" };
    const { client, state } = double({ pages: [page({ hand, scale: { ...verified, status: "zoned", denominator: null, zones: [main, detail] } })] });
    mount(client, { children });
    fireEvent.click(await control(/Par vue.*À vérifier/));
    expect(await screen.findByText(/remplacera la cote de « Plan »/)).toBeVisible();
    expect(state.commands).toEqual([]);
  });

  it("keeps the active ratio visible in the details when the PDF names several scales", async () => {
    const hand = { from: at(100, 100), to: at(460, 100), unit: "m" as const, length: 6.35, setBy: VIEWER, setAt: "2026-01-02T00:00:00Z" };
    const { client } = double({ pages: [page({ scale: null, hand })] });
    mount(client, { children, frame: printed("Échelles 1/50 et 1/20") });
    fireEvent.click(await control(/Par vue.*À vérifier/));
    expect(await screen.findByText(/1\/50 est appliquée à toute la page/)).toBeVisible();
    expect(screen.queryByLabelText("Échelle à appliquer")).toBeNull();
  });

  it("distinguishes a checked main view from an unverified detail", async () => {
    const main = { title: "Implantation", bounds_pt: null, denominator: 50, status: "verified" as const, cotes: [cote] };
    const detail = { title: "Coupe", bounds_pt: { x0: 650, y0: 50, x1: 980, y1: 450 }, denominator: 20,
      status: "no_dimension" as const, cotes: [] };
    mount(double({ pages: [page({ scale: { ...verified, status: "zoned", denominator: null, zones: [main, detail] } })] }).client, { children });
    fireEvent.click(await control(/Par vue.*À vérifier/));
    const popover = within(await screen.findByRole("dialog"));
    expect(popover.getByText("Implantation · 1/50")).toBeVisible();
    expect(popover.getByText("Coupe · 1/20")).toBeVisible();
    expect(popover.queryByLabelText("Échelle à appliquer")).toBeNull();
    expect(popover.getByRole("button", { name: /cote de cette vue/ })).toBeVisible();
  });
});
