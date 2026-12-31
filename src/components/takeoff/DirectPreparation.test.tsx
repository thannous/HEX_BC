import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { SWRConfig } from "swr";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { HAND_ANALYSIS_REFUSALS } from "@/lib/takeoff/hand-analysis-contracts";
import { buildDeducedTakeoffPreparation } from "@/lib/takeoff/preparation-from-dossier";
import { evaluateTakeoffPreparation, takeoffPreparationSourceSchema } from "@/lib/takeoff/preparation";
import { fixtureTakeoffPaymentOptions } from "@/lib/takeoff/payment-settings.test-fixtures";
import { fixtureItemId, FIXTURE_ITEM_PROJECT as projectId } from "@/lib/takeoff/item-table.test-fixtures";
import { TakeoffPreparationPanel } from "./TakeoffPreparationPanel";
import { useRefreshItemList } from "./TakeoffItemListActions";

const io = vi.hoisted(() => ({ load: vi.fn(), save: vi.fn(), hand: vi.fn(), payment: vi.fn(), read: vi.fn(), open: vi.fn(),
  items: vi.fn(), preview: vi.fn(), launch: vi.fn(), href: vi.fn(), push: vi.fn(), automatic: vi.fn() }));
vi.mock("@/lib/takeoff/hand-analysis-client", () => ({ readHandAnalysisPlans: io.read, openHandAnalysis: io.open }));
vi.mock("./preparation-atelier", () => ({ preparationAtelierHref: io.href }));
// Each reader downloads its document once, when it is mounted: a link expired by then opens nothing.
const expired = vi.hoisted(() => new Set<string>());
vi.mock("./review/usePdfPage", async () => {
  const { useState } = await import("react");
  return { usePdfPage: ({ source }: { source: { key: string } }) => {
    const [opened] = useState(() => !expired.has(source.key));
    return opened ? { pageCount: 6, painted: true } : { pageCount: null, painted: false, currentFailure: "document" };
  } };
});
vi.mock("@/app/dashboard/affaires/_actions/takeoff-preparation", () => ({
  loadTakeoffPreparationPanelAction: io.load, saveTakeoffPreparationAction: io.save,
  confirmTakeoffPreparationForHandMeasureAction: io.hand, confirmTakeoffPreparationAction: io.automatic,
  getTakeoffPreparationSourcePreviewAction: io.preview,
}));
vi.mock("@/app/dashboard/affaires/_actions/takeoff", () => ({ readTakeoffPaymentOptionsAction: io.payment }));
vi.mock("@/app/dashboard/affaires/_actions/takeoff-dossier-item-list", () => ({ readPreparationItemListAction: io.items }));
vi.mock("next/navigation", async importOriginal => ({
  ...await importOriginal<typeof import("next/navigation")>(), useRouter: () => ({ push: io.push, refresh: vi.fn() }),
}));

const set = fixtureItemId(20);
const sources = ["R+1", "RDC"].map((floor, index) => takeoffPreparationSourceSchema.parse({
  document_id: fixtureItemId(index + 30), document_name: `Plan plomberie ${floor}.pdf`, kind: "plan", revision: "A",
  source_version: `version-${index}`, pages: [1, 2], active: true, confirmed: false, plan_set_id: set, page_count: 2,
}));
const file = sources[0].document_id;
const common = { origin: "Gabarit personnel Plomberie", itemCount: 8, revision: 1 };
const list = { current: common, ready: true, revision: 1, dpgf: { state: "none" }, canWrite: true, planSets: [] };
const ok = (data: unknown) => ({ ok: true, data });
let draft = buildDeducedTakeoffPreparation({ sources, planSetId: set });
let revision = 3;
let sealed = false;
function state() {
  return { draft, revision, availableSources: sources, changedSourceIds: [], needsSave: false,
    confirmedAt: sealed ? "2026-12-28T11:00:00Z" : null, confirmedWithoutExecution: sealed,
    readiness: evaluateTakeoffPreparation(draft) };
}

function plans() {
  return { offered: true, plans: sources.map((plan, index) => ({
    name: plan.document_name, plan_file_id: plan.document_id, page_count: 2, plan_key: plan.document_id,
    state: index ? "analysed" : sealed ? "open" : "unavailable", job_id: index ? fixtureItemId(60) : null,
    pages: sealed ? [1, 2] : null, reason: index || sealed ? null : HAND_ANALYSIS_REFUSALS.TAKEOFF_HAND_ANALYSIS_NOT_CONFIRMED,
  })) };
}

function RefreshList() {
  const refresh = useRefreshItemList(projectId);
  return <button type="button" onClick={() => void refresh()}>Liste enregistrée</button>;
}

function mount() {
  render(<SWRConfig value={{ provider: () => new Map() }}>
    <RefreshList />
    <TakeoffPreparationPanel projectId={projectId} planSetId={set} itemListOrder planChoice="required" onLaunch={io.launch} />
  </SWRConfig>);
  return screen.findByRole("region", { name: "Préparation par plan" });
}

beforeEach(() => {
  for (const mock of Object.values(io)) mock.mockReset();
  expired.clear();
  sealed = false;
  revision = 3;
  draft = buildDeducedTakeoffPreparation({ sources, planSetId: set });
  io.load.mockImplementation(async () => ({ preparation: ok(state()), profiles: ok([]), pageTriage: ok(null), chatGpt: null }));
  io.read.mockImplementation(async () => plans());
  io.save.mockImplementation(async input => { draft = input.draft; revision++; return ok(state()); });
  io.hand.mockImplementation(async input => {
    sealed = true;
    revision++;
    return ok({ ...state(), retainedPlanFileIds: input.planFileIds });
  });
  io.items.mockResolvedValue(ok(list));
  io.payment.mockResolvedValue(fixtureTakeoffPaymentOptions("chatgpt_plan"));
  io.preview.mockResolvedValue({ ok: false });
  io.open.mockResolvedValue({ job_id: fixtureItemId(61), plan_key: file, replayed: false });
  io.href.mockResolvedValue("/atelier");
});
afterEach(() => { cleanup(); expect(io.launch).not.toHaveBeenCalled(); expect(io.automatic).not.toHaveBeenCalled(); });

describe("préparation par plan", () => {
  it("counts the whole PDF while navigating only selected pages and resets the format and count on plan change", async () => {
    draft = buildDeducedTakeoffPreparation({ planSetId: set, sources: [
      { ...sources[0], document_name: "Plan étage", mime_type: "application/pdf", page_count: null, pages: [2, 5] },
      { ...sources[1], document_name: "Plan RDC.PnG", page_count: 1, pages: [1] },
    ] });
    io.preview.mockResolvedValueOnce(ok({ url: "/etage.pdf" }));
    const home = await mount();
    const preview = within(screen.getByRole("region", { name: "Plan retenu" }));
    expect(preview.getByText("PDF")).toBeVisible();
    expect(await preview.findByText("Page 2 / 6")).toBeVisible();
    const next = preview.getByRole("button", { name: "Page de mesure suivante" });
    fireEvent.click(next);
    expect(preview.getByText("Page 5 / 6")).toBeVisible();
    expect(next).toBeDisabled();
    fireEvent.click(within(home).getByRole("radio", { name: /RDC/ }));
    const other = within(screen.getByRole("region", { name: "Plan retenu" }));
    expect(other.getByText("PNG")).toBeVisible();
    expect(other.getByText("Page 1 / 1")).toBeVisible();
    expect(other.queryByRole("button", { name: "Page de mesure suivante" })).toBeNull();
    expect(io.save).not.toHaveBeenCalled();
  });

  it("turns the pages and enlarges the plan once the link of its sheet has expired", async () => {
    io.preview.mockResolvedValueOnce(ok({ url: "/plan.pdf?lien=1" })).mockResolvedValueOnce(ok({ url: "/plan.pdf?lien=2" }));
    await mount();
    const preview = within(screen.getByRole("region", { name: "Plan retenu" }));
    expect(await preview.findByText("Page 1 / 6")).toBeVisible();
    expired.add("/plan.pdf?lien=1");
    for (const [turn, page] of [["suivante", 2], ["précédente", 1]] as const) {
      fireEvent.click(preview.getByRole("button", { name: `Page de mesure ${turn}` }));
      expect(preview.getByText(`Page ${page} / 6`)).toBeVisible();
      expect(preview.queryByText(/indisponible/)).toBeNull();
    }
    expect(io.preview).toHaveBeenCalledOnce();
    fireEvent.click(preview.getByRole("button", { name: "Agrandir" }));
    const dialog = within(await screen.findByRole("dialog"));
    expect(await dialog.findByRole("region", { name: "Vue du plan" })).toBeVisible();
    expect(dialog.queryByText("Impossible d'afficher cet aperçu PDF.")).toBeNull();
    expect(io.preview).toHaveBeenCalledTimes(2);
  });

  it("uses the MIME type when the plan name ends in a revision number", async () => {
    draft = buildDeducedTakeoffPreparation({ planSetId: set, sources: [
      { ...sources[0], document_name: "Plan R.01", mime_type: "application/pdf" },
    ] });
    await mount();
    expect(within(screen.getByRole("region", { name: "Plan retenu" })).getByText("PDF")).toBeVisible();
  });

  it("does not substitute the number of retained pages for an unknown total", async () => {
    draft = buildDeducedTakeoffPreparation({ planSetId: set, sources: [
      { ...sources[0], pages: [2, 5], page_count: null },
    ] });
    await mount();
    expect(await screen.findByText("Aperçu du plan indisponible.")).toBeVisible();
    expect(screen.getByText("Page 2 / ?")).toBeVisible();
  });

  it("confirms exactly one plan, opens its displayed page and leaves other plans alone", async () => {
    await mount();
    const button = await screen.findByRole("button", { name: "Confirmer et ouvrir l’atelier" });
    await waitFor(() => expect(button).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "Page de mesure suivante" }));
    fireEvent.click(button);
    await waitFor(() => expect(io.push).toHaveBeenCalledWith("/atelier"));
    expect(io.hand).toHaveBeenCalledWith({ projectId, expectedRevision: 4, planFileIds: [file] });
    expect(io.open).toHaveBeenCalledWith(projectId, expect.objectContaining({ plan_file_id: file, preparation_revision: 5, pages: [1, 2] }));
    expect(io.href).toHaveBeenCalledWith(expect.objectContaining({ measure: true, page: 2, fileId: file }));
    expect(draft.sources[1]).toMatchObject({ active: true, confirmed: false });
    expect(draft.measurement_method).toBeUndefined();
  });

  it("resumes an existing job without any save, confirmation or opening command", async () => {
    const home = await mount();
    fireEvent.click(within(home).getByRole("radio", { name: /RDC/ }));
    fireEvent.click(screen.getByRole("button", { name: "Reprendre dans l’atelier" }));
    await waitFor(() => expect(io.href).toHaveBeenCalledWith(expect.objectContaining({ measure: false, jobId: fixtureItemId(60) })));
    expect(io.save).not.toHaveBeenCalled();
    expect(io.hand).not.toHaveBeenCalled();
    expect(io.open).not.toHaveBeenCalled();
  });

  it("refuses a changed selection after confirmation", async () => {
    io.read.mockImplementation(async () => {
      const offer = plans();
      if (sealed) offer.plans[0].pages = [2];
      return offer;
    });
    await mount();
    const button = await screen.findByRole("button", { name: "Confirmer et ouvrir l’atelier" });
    await waitFor(() => expect(button).toBeEnabled());
    fireEvent.click(button);
    expect(await screen.findByText(HAND_ANALYSIS_REFUSALS.TAKEOFF_HAND_ANALYSIS_PAGES_CHANGED)).toBeVisible();
    expect(io.open).not.toHaveBeenCalled();
    expect(io.push).not.toHaveBeenCalled();
  });

  it("refreshes the saved list and unlocks the manual action on the same panel", async () => {
    sealed = true;
    let missing = true;
    io.items.mockImplementation(async () => ok(missing ? { ...list, current: null, ready: false, revision: 0 } : list));
    io.read.mockImplementation(async () => {
      const offer = plans();
      if (missing) Object.assign(offer.plans[0], { state: "unavailable", reason: HAND_ANALYSIS_REFUSALS.TAKEOFF_HAND_ANALYSIS_NO_LIST });
      return offer;
    });
    await mount();
    expect(await screen.findByRole("button", { name: "Choisir la liste des postes" })).toBeVisible();
    missing = false;
    fireEvent.click(screen.getByText("Liste enregistrée"));
    const open = await screen.findByRole("button", { name: "Ouvrir l’atelier" });
    await waitFor(() => expect(open).toBeEnabled());
    fireEvent.click(open);
    await waitFor(() => expect(io.open).toHaveBeenCalledOnce());
    expect(io.hand).not.toHaveBeenCalled();
  });

  it("keeps optional choices local until review and requires a separate launch confirmation", async () => {
    await mount();
    const settings = await screen.findByRole("button", { name: /Lecture IA/ });
    fireEvent.click(settings);
    let dialog = within(await screen.findByRole("dialog"));
    fireEvent.click(dialog.getByRole("button", { name: "Sélection" }));
    fireEvent.click(dialog.getByRole("checkbox", { name: /Longueurs/ }));
    fireEvent.click(dialog.getByRole("button", { name: "Annuler" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(io.save).not.toHaveBeenCalled();
    fireEvent.click(settings);
    dialog = within(await screen.findByRole("dialog"));
    expect(dialog.getByRole("button", { name: "Tout mesurer" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(dialog.getByRole("button", { name: "Vérifier la demande" }));
    expect(await screen.findByRole("checkbox", { name: "Je confirme ce récapitulatif" })).not.toBeChecked();
    expect(screen.getByRole("button", { name: "Lancer la lecture IA" })).toBeDisabled();
    expect(io.hand).not.toHaveBeenCalled();
  });
});
