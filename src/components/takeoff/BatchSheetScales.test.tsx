import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { webcrypto } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { BatchSheetScales } from "@/components/takeoff/BatchSheetScales";
import { takeoffPreparationSourceSchema, type TakeoffPreparationSource } from "@/lib/takeoff/preparation";

// « Échelles des feuilles » of the preparation: each sheet comes back pre-filled with what was read, the estimator
// checks the column and retains it in one click.

const preview = vi.hoisted(() => vi.fn());
const inspect = vi.hoisted(() => vi.fn());
vi.mock("@/app/dashboard/affaires/_actions/takeoff-preparation", () => ({ getTakeoffPreparationSourcePreviewAction: preview }));
vi.mock("@/lib/takeoff/plan-pdf-client", () => ({
  openPlanPdf: async () => ({
    promise: Promise.resolve({ numPages: 4, getData: async () => BYTES, getPage: async (page: number) => ({ page, cleanup: () => {} }) }),
    destroy: async () => {},
  }),
  inspectPlanPage: (sheet: { page: number }) => inspect(sheet.page),
}));

const BYTES = new Uint8Array([1, 2, 3]);
const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
const NAME = "SS3 Z1 (1).pdf";
const plan = (extra: Partial<TakeoffPreparationSource> = {}) => takeoffPreparationSourceSchema.parse({
  document_id: "plan-1", document_name: NAME, kind: "plan", revision: "A", source_version: "version-a", pages: [1, 2, 3, 4],
  active: true, confirmed: true, page_count: 4, ...extra,
});
const reading = (denominator: number | null, candidates: number[], multiple = false) => ({ denominator, candidates, multiple });
const READINGS: Record<number, ReturnType<typeof reading>> = {
  1: reading(50, [50]),
  // Dimension texts on the sheet: nothing verified, but the cartouche says 1/50.
  2: reading(null, [50]),
  3: reading(null, []),
  4: reading(null, [50, 200], true),
  // The cartouche names two ratios: MergeOne cannot tell which one the sheet is drawn at.
  5: reading(null, [50, 100]),
};

async function sha256(bytes: Uint8Array<ArrayBuffer>) {
  return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), (v) => v.toString(16).padStart(2, "0")).join("");
}
const field = (page: number) => screen.getByRole("textbox", { name: `Dénominateur ${NAME} page ${page}` });
const row = (page: number) => screen.getByRole("rowheader", { name: `${NAME} · p. ${page}` }).closest("tr") as HTMLElement;

beforeEach(() => {
  // jsdom has no SubtleCrypto: the sheets' file is fingerprinted with Node's.
  vi.stubGlobal("crypto", webcrypto);
  preview.mockReset().mockResolvedValue({ ok: true, data: { url: "https://example.test/plan.pdf" } });
  inspect.mockReset().mockImplementation(async (page: number) => READINGS[page]);
});

afterEach(() => { vi.unstubAllGlobals(); });

describe("BatchSheetScales", () => {
  it("says what the reading does, then shows every sheet pre-filled with its state", async () => {
    const user = userEvent.setup();
    render(<BatchSheetScales projectId={PROJECT_ID} sources={[plan()]} onApply={vi.fn()} />);
    expect(screen.getByText(/MergeOne lit l’échelle de chaque feuille/)).toBeVisible();
    expect(screen.queryByRole("table")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Lire les échelles" }));
    const table = await screen.findByRole("table", { name: "Échelles des feuilles" });
    expect(table).toBeVisible();
    expect(screen.getByRole("button", { name: "Relire" })).toBeEnabled();
    expect(screen.getByText("4 feuilles · 1 lue · 1 à vérifier · 1 à saisir · 1 à plusieurs échelles")).toBeVisible();

    expect(field(1)).toHaveValue("50");
    expect(within(row(1)).getByText("Lue")).toBeVisible();
    // Read from the cartouche's only candidate: pre-filled, never typed again, and left to check.
    expect(field(2)).toHaveValue("50");
    expect(within(row(2)).getByText("À vérifier")).toBeVisible();
    expect(field(3)).toHaveValue("");
    expect(within(row(3)).getByText("À saisir")).toBeVisible();
    expect(within(row(4)).queryByRole("textbox")).not.toBeInTheDocument();
    expect(within(row(4)).getByText("Plusieurs échelles")).toBeVisible();
  });

  it("turns a read ratio changed by hand into one to check", async () => {
    const user = userEvent.setup();
    render(<BatchSheetScales projectId={PROJECT_ID} sources={[plan({ pages: [1] })]} onApply={vi.fn()} />);
    await user.click(screen.getByRole("button", { name: "Lire les échelles" }));
    await user.clear(await screen.findByRole("textbox", { name: `Dénominateur ${NAME} page 1` }));
    expect(within(row(1)).getByText("À saisir")).toBeVisible();
    await user.type(field(1), "100");
    expect(within(row(1)).getByText("À vérifier · aussi 1/50")).toBeVisible();
  });

  it("leaves a sheet whose cartouche names several ratios to choose, each one a tap away", async () => {
    const user = userEvent.setup();
    const onApply = vi.fn();
    render(<BatchSheetScales projectId={PROJECT_ID} sources={[plan({ pages: [5], page_count: 5 })]} onApply={onApply} />);
    await user.click(screen.getByRole("button", { name: "Lire les échelles" }));
    expect(await screen.findByRole("textbox", { name: `Dénominateur ${NAME} page 5` })).toHaveValue("");
    expect(within(row(5)).getByText("À saisir")).toBeVisible();

    // Retaining now confirms nothing for that sheet.
    await user.click(screen.getByRole("button", { name: "Retenir les échelles" }));
    expect(onApply).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: `Utiliser 1/100 pour ${NAME} page 5` }));
    expect(field(5)).toHaveValue("100");
    expect(within(row(5)).getByText("À vérifier")).toBeVisible();
    expect(screen.getByRole("button", { name: `Utiliser 1/100 pour ${NAME} page 5` })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: `Utiliser 1/50 pour ${NAME} page 5` })).toHaveAttribute("aria-pressed", "false");

    await user.click(screen.getByRole("button", { name: "Retenir les échelles" }));
    expect(onApply).toHaveBeenCalledTimes(1);
    expect((onApply.mock.calls[0][0] as Map<string, unknown>).get("plan-1")).toEqual({
      sha256: await sha256(BYTES),
      pages: [{ page: 5, denominator: 100, basis: "confirmed" }],
    });
  });

  it("retains the pre-filled ratios as they stand, read ones as read and the others as confirmed", async () => {
    const user = userEvent.setup();
    const onApply = vi.fn();
    render(<BatchSheetScales projectId={PROJECT_ID} sources={[plan()]} onApply={onApply} />);
    await user.click(screen.getByRole("button", { name: "Lire les échelles" }));
    await screen.findByRole("table", { name: "Échelles des feuilles" });
    await user.click(screen.getByRole("button", { name: "Retenir les échelles" }));

    expect(onApply).toHaveBeenCalledTimes(1);
    const values: Map<string, unknown> = onApply.mock.calls[0][0];
    expect(values.get("plan-1")).toEqual({ sha256: await sha256(BYTES), pages: [
      { page: 1, denominator: 50, basis: "cartouche_format" },
      { page: 2, denominator: 50, basis: "confirmed" },
    ] });
    expect(screen.getByRole("status")).toHaveTextContent(/^2 feuilles retenues avec leur rapport d’échelle/);
    expect(within(row(2)).getByText("Retenue")).toBeVisible();
  });

  // Written before the fix: the field was a native number input, which drops « / » as it is typed; « 1/100 », the ratio
  // as the title block prints it, was retained as 1/1100 and every length of the sheet read eleven times too long.
  it("retains 1/100 when the ratio is typed as the title block prints it", async () => {
    const user = userEvent.setup();
    const onApply = vi.fn();
    render(<BatchSheetScales projectId={PROJECT_ID} sources={[plan({ pages: [3] })]} onApply={onApply} />);
    await user.click(screen.getByRole("button", { name: "Lire les échelles" }));
    await user.type(await screen.findByRole("textbox", { name: `Dénominateur ${NAME} page 3` }), "1/100");
    expect(field(3)).toHaveValue("1/100");
    expect(within(row(3)).getByText("À vérifier")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Retenir les échelles" }));
    expect((onApply.mock.calls[0][0] as Map<string, unknown>).get("plan-1")).toEqual({
      sha256: await sha256(BYTES), pages: [{ page: 3, denominator: 100, basis: "confirmed" }],
    });
    expect(within(row(3)).getByText("Retenue")).toBeVisible();
  });

  it("keeps a read ratio as read when it is typed again as a ratio, and shows a retained decimal with its comma", async () => {
    const user = userEvent.setup();
    const onApply = vi.fn();
    const sheetScales = { sha256: await sha256(BYTES), pages: [{ page: 2, denominator: 100.7, basis: "confirmed" as const }] };
    render(<BatchSheetScales projectId={PROJECT_ID} sources={[plan({ pages: [1, 2], sheet_scales: sheetScales })]} onApply={onApply} />);
    await user.click(screen.getByRole("button", { name: "Lire les échelles" }));
    expect(await screen.findByRole("textbox", { name: `Dénominateur ${NAME} page 2` })).toHaveValue("100,7");
    expect(within(row(2)).getByText(/^Retenue/)).toBeVisible();
    await user.clear(field(1));
    await user.type(field(1), "1/50");
    expect(within(row(1)).getByText("Lue")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Retenir les échelles" }));
    expect((onApply.mock.calls[0][0] as Map<string, unknown>).get("plan-1")).toEqual({ sha256: await sha256(BYTES), pages: [
      { page: 1, denominator: 50, basis: "cartouche_format" },
      { page: 2, denominator: 100.7, basis: "confirmed" },
    ] });
  });

  it("refuses a text that is no ratio, says what to type, and withdraws the refusal when it is typed again", async () => {
    const user = userEvent.setup();
    const onApply = vi.fn();
    render(<BatchSheetScales projectId={PROJECT_ID} sources={[plan({ pages: [3] })]} onApply={onApply} />);
    await user.click(screen.getByRole("button", { name: "Lire les échelles" }));
    await screen.findByRole("textbox", { name: `Dénominateur ${NAME} page 3` });
    for (const text of ["2/100", "1100000", "1/2,500", "cent"]) {
      await user.clear(field(3));
      await user.type(field(3), text);
      await user.click(screen.getByRole("button", { name: "Retenir les échelles" }));
      expect(screen.getByRole("alert")).toHaveTextContent(
        `Rapport d’échelle invalide sur ${NAME} p. 3 : saisissez le dénominateur seul, par exemple 100 pour 1/100 ou 2500 pour 1/2500.`);
      expect(field(3)).toBeInvalid();
      expect(field(3)).toHaveAccessibleDescription(/Rapport d’échelle invalide/);
    }
    expect(onApply).not.toHaveBeenCalled();
    await user.type(field(3), "0");
    expect(field(3)).toBeValid();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  // « 100,125 » may be thousands or decimals and is refused as typed: shown that way, a retained 100,125 would stop
  // « Retenir les échelles » for every sheet without the member having touched it.
  it("shows a retained three-decimal ratio in a form it reads back, and retains it again untouched", async () => {
    const user = userEvent.setup();
    const onApply = vi.fn();
    const sheetScales = { sha256: await sha256(BYTES), pages: [{ page: 2, denominator: 100.125, basis: "confirmed" as const }] };
    render(<BatchSheetScales projectId={PROJECT_ID} sources={[plan({ pages: [1, 2], sheet_scales: sheetScales })]} onApply={onApply} />);
    await user.click(screen.getByRole("button", { name: "Lire les échelles" }));
    expect(await screen.findByRole("textbox", { name: `Dénominateur ${NAME} page 2` })).toHaveValue("100,1250");
    expect(within(row(2)).getByText(/^Retenue/)).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Retenir les échelles" }));
    expect(screen.queryByRole("alert")).toBeNull();
    expect((onApply.mock.calls[0][0] as Map<string, unknown>).get("plan-1")).toEqual({ sha256: await sha256(BYTES), pages: [
      { page: 1, denominator: 50, basis: "cartouche_format" },
      { page: 2, denominator: 100.125, basis: "confirmed" },
    ] });
  });

  it("pre-fills a sheet with the ratio already retained for the same file", async () => {
    const user = userEvent.setup();
    const sheetScales = { sha256: await sha256(BYTES), pages: [{ page: 2, denominator: 75, basis: "confirmed" as const }] };
    render(<BatchSheetScales projectId={PROJECT_ID} sources={[plan({ pages: [2], sheet_scales: sheetScales })]} onApply={vi.fn()} />);
    await user.click(screen.getByRole("button", { name: "Lire les échelles" }));
    expect(await screen.findByRole("textbox", { name: `Dénominateur ${NAME} page 2` })).toHaveValue("75");
    expect(within(row(2)).getByText("Retenue")).toBeVisible();
  });
  it("takes the ratio a sheet is given outside the list, and keeps it when the list is retained", async () => {
    const user = userEvent.setup();
    const onApply = vi.fn();
    const { rerender } = render(<BatchSheetScales projectId={PROJECT_ID} sources={[plan({ pages: [1, 3] })]} onApply={onApply} />);
    await user.click(screen.getByRole("button", { name: "Lire les échelles" }));
    expect(await screen.findByRole("textbox", { name: `Dénominateur ${NAME} page 3` })).toHaveValue("");

    // The scale check of the preparation retains 1/100 for page 3 of the same file.
    const hash = await sha256(BYTES);
    rerender(<BatchSheetScales projectId={PROJECT_ID} onApply={onApply}
      sources={[plan({ pages: [1, 3], sheet_scales: { sha256: hash, pages: [{ page: 3, denominator: 100, basis: "confirmed" }] } })]} />);
    expect(field(3)).toHaveValue("100");
    expect(within(row(3)).getByText("Retenue")).toBeVisible();
    // The sheet read by the list keeps what it showed.
    expect(field(1)).toHaveValue("50");

    await user.click(screen.getByRole("button", { name: "Retenir les échelles" }));
    expect((onApply.mock.calls[0][0] as Map<string, unknown>).get("plan-1")).toEqual({ sha256: hash, pages: [
      { page: 1, denominator: 50, basis: "cartouche_format" },
      { page: 3, denominator: 100, basis: "confirmed" },
    ] });
  });
  it("keeps a ratio retained by a cote on a sheet with several local scales, and shows it", async () => {
    const user = userEvent.setup();
    const onApply = vi.fn();
    const hash = await sha256(BYTES);
    render(<BatchSheetScales projectId={PROJECT_ID} onApply={onApply}
      sources={[plan({ pages: [1, 4], sheet_scales: { sha256: hash, pages: [{ page: 4, denominator: 50, basis: "confirmed" }] } })]} />);
    await user.click(screen.getByRole("button", { name: "Lire les échelles" }));
    await screen.findByRole("table", { name: "Échelles des feuilles" });
    expect(within(row(4)).queryByRole("textbox")).not.toBeInTheDocument();
    expect(within(row(4)).getByText("1/50")).toBeVisible();
    expect(within(row(4)).getByText("Retenue · plusieurs échelles")).toBeVisible();

    await user.click(screen.getByRole("button", { name: "Retenir les échelles" }));
    expect((onApply.mock.calls[0][0] as Map<string, unknown>).get("plan-1")).toEqual({ sha256: hash, pages: [
      { page: 1, denominator: 50, basis: "cartouche_format" },
      { page: 4, denominator: 50, basis: "confirmed" },
    ] });
    expect(screen.getByRole("status")).toHaveTextContent(/^2 feuilles retenues avec leur rapport d’échelle, intégrées à la préparation\.$/);
  });

  it("keeps the ratio retained for a page the list has not read", async () => {
    const user = userEvent.setup();
    const onApply = vi.fn();
    const hash = await sha256(BYTES);
    const { rerender } = render(<BatchSheetScales projectId={PROJECT_ID} sources={[plan({ pages: [1] })]} onApply={onApply} />);
    await user.click(screen.getByRole("button", { name: "Lire les échelles" }));
    await screen.findByRole("textbox", { name: `Dénominateur ${NAME} page 1` });

    // Page 3 joins the plans to read, and a cote retains its ratio; the list still shows page 1 alone.
    rerender(<BatchSheetScales projectId={PROJECT_ID} onApply={onApply}
      sources={[plan({ pages: [1, 3], sheet_scales: { sha256: hash, pages: [{ page: 3, denominator: 100, basis: "confirmed" }] } })]} />);
    await user.click(screen.getByRole("button", { name: "Retenir les échelles" }));
    expect((onApply.mock.calls[0][0] as Map<string, unknown>).get("plan-1")).toEqual({ sha256: hash, pages: [
      { page: 1, denominator: 50, basis: "cartouche_format" },
      { page: 3, denominator: 100, basis: "confirmed" },
    ] });
  });

  it("takes a ratio retained while the sheets were being read", async () => {
    const user = userEvent.setup();
    const hash = await sha256(BYTES);
    let finish!: () => void;
    const reading3 = new Promise<void>((resolve) => { finish = resolve; });
    inspect.mockImplementation(async (page: number) => { if (page === 3) await reading3; return READINGS[page]; });
    const { rerender } = render(<BatchSheetScales projectId={PROJECT_ID} sources={[plan({ pages: [3] })]} onApply={vi.fn()} />);
    await user.click(screen.getByRole("button", { name: "Lire les échelles" }));
    expect(await screen.findByRole("button", { name: "Lecture des feuilles…" })).toBeDisabled();

    rerender(<BatchSheetScales projectId={PROJECT_ID} onApply={vi.fn()}
      sources={[plan({ pages: [3], sheet_scales: { sha256: hash, pages: [{ page: 3, denominator: 100, basis: "confirmed" }] } })]} />);
    finish();
    expect(await screen.findByRole("textbox", { name: `Dénominateur ${NAME} page 3` })).toHaveValue("100");
    expect(within(row(3)).getByText("Retenue")).toBeVisible();
  });

  it("requires a new reading after a file revision, even for the same document id", async () => {
    const user = userEvent.setup();
    const onApply = vi.fn();
    const { rerender } = render(<BatchSheetScales projectId={PROJECT_ID} sources={[plan()]} onApply={onApply} />);
    await user.click(screen.getByRole("button", { name: "Lire les échelles" }));
    await user.type(field(3), "200");
    rerender(<BatchSheetScales projectId={PROJECT_ID} onApply={onApply}
      sources={[plan({ source_version: "version-b", revision: "B" })]} />);
    expect(screen.queryByRole("button", { name: "Retenir les échelles" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Lire les échelles" }));
    expect(field(3)).toHaveValue("");
    expect(onApply).not.toHaveBeenCalled();
  });

  it("offers an explicit way to discard stale scales when the replacement has none to read", async () => {
    const user = userEvent.setup();
    const onApply = vi.fn();
    const sheetScales = { sha256: "a".repeat(64), pages: [{ page: 3, denominator: 75, basis: "confirmed" as const }] };
    render(<BatchSheetScales projectId={PROJECT_ID} sources={[plan({ pages: [3], sheet_scales: sheetScales })]} onApply={onApply} />);
    await user.click(screen.getByRole("button", { name: "Lire les échelles" }));
    expect(field(3)).toHaveValue("");
    expect(onApply).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Retirer les échelles périmées" }));
    expect(onApply).toHaveBeenCalledWith(new Map([["plan-1", { sha256: await sha256(BYTES), pages: [] }]]));
  });

  it("keeps a ratio confirmed when the reading agrees with it", async () => {
    const user = userEvent.setup();
    const onApply = vi.fn();
    const hash = await sha256(BYTES);
    render(<BatchSheetScales projectId={PROJECT_ID} onApply={onApply}
      sources={[plan({ pages: [1], sheet_scales: { sha256: hash, pages: [{ page: 1, denominator: 50, basis: "confirmed" }] } })]} />);
    await user.click(screen.getByRole("button", { name: "Lire les échelles" }));
    await screen.findByRole("textbox", { name: `Dénominateur ${NAME} page 1` });
    await user.click(screen.getByRole("button", { name: "Retenir les échelles" }));
    expect((onApply.mock.calls[0][0] as Map<string, unknown>).get("plan-1")).toEqual({ sha256: hash,
      pages: [{ page: 1, denominator: 50, basis: "confirmed" }] });
  });

  it("withdraws the refusal of a text that a ratio retained outside the list replaces", async () => {
    const user = userEvent.setup();
    const hash = await sha256(BYTES);
    const { rerender } = render(<BatchSheetScales projectId={PROJECT_ID} sources={[plan({ pages: [3] })]} onApply={vi.fn()} />);
    await user.click(screen.getByRole("button", { name: "Lire les échelles" }));
    await user.type(await screen.findByRole("textbox", { name: `Dénominateur ${NAME} page 3` }), "cent");
    await user.click(screen.getByRole("button", { name: "Retenir les échelles" }));
    expect(field(3)).toBeInvalid();

    rerender(<BatchSheetScales projectId={PROJECT_ID} onApply={vi.fn()}
      sources={[plan({ pages: [3], sheet_scales: { sha256: hash, pages: [{ page: 3, denominator: 100, basis: "confirmed" }] } })]} />);
    expect(field(3)).toHaveValue("100");
    expect(field(3)).toBeValid();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
