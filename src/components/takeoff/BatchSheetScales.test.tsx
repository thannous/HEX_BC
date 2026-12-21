import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { webcrypto } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { BatchSheetScales } from "@/components/takeoff/BatchSheetScales";
import { takeoffPreparationSourceSchema, type TakeoffPreparationSource } from "@/lib/takeoff/preparation";

const viewer = vi.hoisted(() => ({ tenantId: "company", profile: { id: "reader" } }));
vi.mock("@/lib/auth/user-context", () => ({ useOptionalUserContext: () => viewer }));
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

vi.mock("@/components/takeoff/TakeoffCalibrationReferencePicker", () => ({
  TakeoffCalibrationReferencePicker: ({ documentId, page }: { documentId: string; page: number }) =>
    <p>Feuille {documentId} / {page}</p>,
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
const props = { projectId: PROJECT_ID, onApply: vi.fn(), onRetainZones: vi.fn(), onRemoveZones: vi.fn() };

beforeEach(() => {
  // jsdom has no SubtleCrypto: the sheets' file is fingerprinted with Node's.
  vi.stubGlobal("crypto", webcrypto);
  preview.mockReset().mockResolvedValue({ ok: true, data: { url: "https://example.test/plan.pdf" } });
  inspect.mockReset().mockImplementation(async (page: number) => READINGS[page]);
});

afterEach(() => {
  viewer.profile.id = "reader";
  viewer.tenantId = "company";
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("BatchSheetScales", () => {
  it("restores suggestions and multiple views after a remount without a PDF request or an acceptance", async () => {
    const user = userEvent.setup();
    const onApply = vi.fn();
    const source = plan({ pages: [], page_count: null });
    const first = render(<BatchSheetScales {...props} sources={[source]} onApply={onApply} />);
    await user.click(screen.getByText("Lire les échelles"));
    await screen.findByText("Relire");
    first.unmount();
    const onWarning = vi.fn();
    render(<BatchSheetScales {...props} sources={[source]} onApply={onApply} onWarning={onWarning} />);
    expect(onWarning).toHaveBeenLastCalledWith(expect.stringContaining("p. 4 · Plusieurs échelles"));
    expect(screen.getAllByText("1/50")).toHaveLength(2);
    expect(screen.getByText("Plusieurs échelles")).toBeVisible();
    expect(screen.getByText("À saisir")).toBeVisible();
    expect(screen.getAllByRole("button", { name: /Vérifier ·/ })).toHaveLength(4);
    expect(screen.queryByText("Retenue")).toBeNull();
    expect(preview).toHaveBeenCalledTimes(1);
    expect(onApply).not.toHaveBeenCalled();
    expect(JSON.stringify(localStorage)).not.toContain(NAME);
  });

  it("isolates the observations by viewer, tenant, project, source version and fingerprint", async () => {
    const user = userEvent.setup();
    const source = plan({ pages: [1] });
    const view = render(<BatchSheetScales {...props} sources={[source]} />);
    await user.click(screen.getByText("Lire les échelles"));
    await screen.findByText("Relire");
    function revisit(extra: Partial<TakeoffPreparationSource> = {}, projectId = PROJECT_ID) {
      view.rerender(<BatchSheetScales {...props} projectId={projectId} sources={[{ ...source, ...extra }]} />);
      expect(screen.queryByText("1/50")).toBeNull();
    }
    revisit({ source_version: "version-b" });
    revisit({ content_hash: "a".repeat(64) });
    revisit({}, "different-project");
    viewer.profile.id = "other";
    revisit();
    viewer.profile.id = "reader";
    viewer.tenantId = "other-company";
    revisit();
    viewer.tenantId = "company";
    view.rerender(<BatchSheetScales {...props} sources={[source]} />);
    expect(screen.getByText("1/50")).toBeVisible();
  });

  it("keeps previous observations on a partial reread and gives confirmed scales priority", async () => {
    const user = userEvent.setup();
    const source = plan({ pages: [1, 2] });
    const first = render(<BatchSheetScales {...props} sources={[source]} />);
    await user.click(screen.getByText("Lire les échelles"));
    // Install the partial failure only after both pages of the initial read have finished.
    const reread = await screen.findByRole("button", { name: "Relire" });
    expect(screen.getAllByText("1/50")).toHaveLength(2);
    inspect.mockRejectedValueOnce(new Error()).mockResolvedValueOnce(reading(25, [25]));
    await user.click(reread);
    await within(screen.getByRole("region", { name: "Échelles des plans" })).findByRole("alert");
    expect(screen.getByText("1/50")).toBeVisible();
    expect(screen.getByText("1/25")).toBeVisible();
    first.unmount();
    const sheet_scales = { sha256: await sha256(BYTES), pages: [{ page: 2, denominator: 100, basis: "confirmed" as const }] };
    render(<BatchSheetScales {...props} sources={[{ ...source, sheet_scales }]} />);
    expect(screen.getByText("1/50")).toBeVisible();
    expect(screen.getByText("1/100")).toBeVisible();
    expect(screen.queryByText("1/25")).toBeNull();
    expect(screen.getByText("Retenue")).toBeVisible();
  });

  it("still shows readings and warns when storage is unavailable", async () => {
    const user = userEvent.setup();
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("quota"); });
    render(<BatchSheetScales {...props} sources={[plan({ pages: [1] })]} />);
    await user.click(screen.getByText("Lire les échelles"));
    expect(await within(screen.getByRole("region", { name: "Échelles des plans" })).findByRole("alert")).toHaveTextContent("mémoriser");
    expect(screen.getByText("1/50")).toBeVisible();
  });

  it("lists the retained measurements and supporting pieces before reading, without a duplicate page selector", async () => {
    const user = userEvent.setup();
    const plans = [plan({ pages: [2] }), plan({ document_id: "niveau", document_name: "Niveau.pdf", pages: [2] })];
    const reference = plan({ document_id: "liaisons", document_name: "Réseaux.pdf", plan_scope: "reference",
      drawing_view: { kind: "synoptique", manual: true } });
    render(<BatchSheetScales {...props} sources={plans} retainedSources={[...plans, reference, plan({ active: false })]} />);
    expect(screen.getByText("3 documents retenus · 2 échelles à vérifier")).toBeVisible();
    expect(screen.getByText("Sans échelle requise")).toBeVisible();
    expect(screen.getByText(/Synoptique · recoupement des repères/)).toBeVisible();
    expect(screen.queryByText("Vérifier l’échelle sur une page")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Lire les échelles" }));
    await waitFor(() => expect(screen.getAllByText("1/50")).toHaveLength(2));
    expect(preview.mock.calls.map(([request]) => request.documentId)).toEqual(["plan-1", "niveau"]);
    expect(props.onApply).not.toHaveBeenCalled();
  });

  it("explains written pieces without offering to read a scale when none is measurable", () => {
    const retained = [plan({ document_name: "Prescriptions.pdf", kind: "cctp" }),
      plan({ document_name: "Bordereau.xlsx", document_id: "liste", kind: "dpgf" })];
    render(<BatchSheetScales {...props} sources={[]} retainedSources={retained} />);
    expect(screen.getByText("2 documents retenus")).toBeVisible();
    expect(screen.getAllByText("Sans échelle requise")).toHaveLength(2);
    expect(screen.getByText(/CCTP · prescriptions techniques/)).toBeVisible();
    expect(screen.getByText(/DPGF · comparaison des quantités après import/)).toBeVisible();
    expect(screen.queryByRole("button", { name: "Lire les échelles" })).toBeNull();
    expect(preview).not.toHaveBeenCalled();
  });

  it("opens the exact selected page even before reading the PDF", async () => {
    const user = userEvent.setup();
    render(<BatchSheetScales {...props} sources={[plan({ pages: [3] })]} />);
    await user.click(screen.getByRole("button", { name: "Vérifier · " + NAME + " · page 3" }));
    expect(await screen.findByText("Feuille plan-1 / 3")).toBeVisible();
    expect(preview).not.toHaveBeenCalled();
  });

  it("discovers subsequent views when the first page is for reference, without reading its scale", async () => {
    const user = userEvent.setup();
    const source = plan({ pages: [], page_count: null, drawing_view: { kind: "implantation", pages: [{ page: 1, kind: "synoptique" }] } });
    render(<BatchSheetScales {...props} sources={[source]} />);
    await user.click(screen.getByText("Lire les échelles"));
    expect(await screen.findByText(/p. 1 · Synoptique/)).toBeVisible();
    expect(inspect.mock.calls.map(([page]) => page)).toEqual([2, 3, 4]);
    expect(screen.getByText("Plusieurs échelles")).toBeVisible();
    expect(screen.getByText("À saisir")).toBeVisible();
  });

  it.each([4, 5])("does not prefill or retain one of several readings on page %s", async page => {
    const user = userEvent.setup();
    render(<BatchSheetScales {...props} sources={[plan({ page_count: 5, pages: [page] })]} />);
    await user.click(screen.getByText("Lire les échelles"));
    await screen.findByText("Plusieurs échelles");
    await user.click(screen.getByRole("button", { name: /Vérifier ·/ }));
    const dialog = within(await screen.findByRole("dialog"));
    expect(dialog.getByRole("button", { name: "Cartouche" })).toBeDisabled();
    expect(dialog.getByRole("button", { name: "Plusieurs échelles" })).toHaveAttribute("aria-pressed", "true");
    expect(dialog.queryByRole("button", { name: /Retenir cette échelle/ })).toBeNull();
  });

  it("retains only concordant cartouches as a batch, maintaining manual decisions and unselected pages", async () => {
    const user = userEvent.setup(), onApply = vi.fn();
    const hash = await sha256(BYTES);
    const saved = { sha256: hash, pages: [{ page: 3, denominator: 25, basis: "confirmed" as const }] };
    render(<BatchSheetScales {...props} onApply={onApply} sources={[plan({ pages: [1, 2, 4], sheet_scales: saved }),
      plan({ document_id: "other", document_name: "Autre.pdf", pages: [1, 3], sheet_scales: saved })]} />);
    await user.click(screen.getByText("Lire les échelles"));
    await user.click(await screen.findByText("Retenir les 2 échelles concordantes"));
    for (const id of ["plan-1", "other"]) {
      expect(onApply.mock.calls[0][0].get(id)).toEqual({ sha256: hash, pages: [
        { page: 1, denominator: 50, basis: "cartouche_format" }, ...saved.pages,
      ] });
    }
  });

  it("keeps the verified ratio after a failed read and offers a direct review of unreadable pages", async () => {
    const user = userEvent.setup();
    preview.mockRejectedValueOnce(new Error());
    render(<BatchSheetScales {...props} sources={[plan({ pages: [1, 2], sheet_scales: { sha256: "c".repeat(64),
      pages: [{ page: 1, denominator: 100.125, basis: "confirmed" }] } })]} />);
    await user.click(screen.getByText("Lire les échelles"));
    await within(screen.getByRole("region", { name: "Échelles des plans" })).findByRole("alert");
    expect(screen.getByText("1/100,1250")).toBeVisible();
    expect(screen.getByRole("button", { name: /Vérifier · .*page 2/ })).toBeEnabled();
  });

  it("offers an explicit way to discard stale scales on a replacement without a ratio", async () => {
    const user = userEvent.setup();
    const sheet_scales = { sha256: "a".repeat(64), pages: [{ page: 3, denominator: 75, basis: "confirmed" as const }] };
    render(<BatchSheetScales {...props} sources={[plan({ pages: [3], sheet_scales })]} />);
    await user.click(screen.getByRole("button", { name: "Lire les échelles" }));
    expect(props.onApply).not.toHaveBeenCalled();
    await user.click(await screen.findByRole("button", { name: "Retirer les échelles périmées" }));
    expect(props.onApply).toHaveBeenCalledWith(new Map([["plan-1", { sha256: await sha256(BYTES), pages: [] }]]));
  });
});
