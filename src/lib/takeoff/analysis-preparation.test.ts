import { describe, expect, it } from "vitest";

import { describeWaitingReading } from "@/lib/takeoff/analysis-preparation";
import { createEmptyTakeoffPreparation, type TakeoffPreparation, type TakeoffPreparationSource } from "@/lib/takeoff/preparation";
import { DEFAULT_DOSSIER_SCOPE_INCLUSION } from "@/lib/takeoff/preparation-from-dossier";

// A fictional affaire's preparation, as the launch sealed it.
const plan = (id: string, pages: number[] = []): TakeoffPreparationSource => ({
  document_id: id, document_name: `Plan fictif ${id}.pdf`, kind: "plan", revision: null, source_version: "v1", pages,
  active: true, confirmed: true, plan_set_id: "set", file_path: null, page_count: null, logical_document_id: null,
  content_hash: null, source_updated_at: null, mime_type: "application/pdf", page_triage: null,
});

function prepared(patch: Partial<TakeoffPreparation> = {}): TakeoffPreparation {
  const empty = createEmptyTakeoffPreparation();
  return { ...empty, ...patch };
}

const ready = () => prepared({
  objective: ["count", "measure_length"], objective_confirmed: true,
  sources: Array.from({ length: 11 }, (_, index) => plan(`p${index}`)),
  scope: { lots: [], networks: [], levels: [], zones: [], inclusions: [DEFAULT_DOSSIER_SCOPE_INCLUSION], exclusions: [], confirmed: true },
  conventions: { unit: null, unit_mode: "per_item", uncertainty_policy: "report_missing", measurement_basis: "dimensioned",
    calibration: null, purchase: null, confirmed: true },
  unknowns: [
    { id: "u1", question: "Fourreaux ?", impact: "reservation", status: "answered", answer: "Oui", responsible: "Chiffreur",
      source_document_id: null, page: null },
    { id: "u2", question: "Colonne ?", impact: "reservation", status: "answered", answer: "Non", responsible: "Chiffreur",
      source_document_id: null, page: null },
    { id: "u3", question: "Calorifuge ?", impact: "reservation", status: "accepted", answer: "Hors lot", responsible: "Chiffreur",
      source_document_id: null, page: null },
  ],
});

const template = { itemCount: 38, sources: { kind: "template", title: "Plomberie", version: 3, templateKey: "plomberie" } };

describe("describeWaitingReading", () => {
  it("says every row from the sealed preparation, in its own words", () => {
    expect(describeWaitingReading({ preparation: ready(), selectedPlanIds: null, list: template, reasonCode: "ADMISSION_LIMIT" }))
      .toEqual({
        plans: "11 plans",
        measures: "Comptages et longueurs",
        method: "Échelles des feuilles · quantité incertaine signalée",
        scope: "Tous les ouvrages des plans retenus",
        items: "Gabarit Plomberie v3 · 38 postes",
        points: "2 réponses retenues · 1 réserve",
        waiting: "Trop d’analyses en cours ou récentes sur ce forfait. Le métré démarrera dès que possible.",
      });
  });

  it("waits on the items while the list is to prepare, whatever the affaire stores", () => {
    const said = describeWaitingReading({ preparation: ready(), selectedPlanIds: null, list: template, reasonCode: "ITEM_LIST_TO_PREPARE" });
    expect(said.items).toBeNull();
    expect(said.waiting).toBe("Démarre dès que les postes sont choisis.");
  });

  it("leaves to choose what the preparation does not hold yet", () => {
    const said = describeWaitingReading({ preparation: prepared({ unknowns: [{ id: "u", question: "Q ?", impact: "blocking",
      status: "open", answer: null, responsible: null, source_document_id: null, page: null }] }),
    selectedPlanIds: null, list: null, reasonCode: null });
    expect(said).toMatchObject({ plans: null, measures: null, method: null, items: null, points: null, waiting: null });
    expect(said.scope).toBe("Tous les ouvrages des plans retenus");
  });

  it("counts only the plans the request chose, with their pages when restricted", () => {
    const preparation = ready();
    preparation.sources = [plan("a", [3, 4]), plan("b"), plan("c", [1])];
    expect(describeWaitingReading({ preparation, selectedPlanIds: new Set(["a"]), list: null, reasonCode: null }).plans)
      .toBe("1 plan · pages 3, 4");
    expect(describeWaitingReading({ preparation, selectedPlanIds: null, list: null, reasonCode: null }).plans)
      .toBe("3 plans, dont 2 sur certaines pages");
  });

  it("says a pointed cote with its scale and page, the dossier's evidence, and an estimated uncertainty", () => {
    const pointed = ready();
    // 5 m measured as 100 mm on the sheet at 100 %: 1:50.
    pointed.conventions = { ...pointed.conventions, measurement_basis: "calibrated", uncertainty_policy: undefined,
      calibration: { document_id: "p0", page: 3, reference_length: 5, reference_unit: "m", measured_span: 100,
        measured_span_unit: "paper_mm" } };
    expect(describeWaitingReading({ preparation: pointed, selectedPlanIds: null, list: null, reasonCode: null }).method)
      .toBe("Cote pointée 1:50, page 3");
    const evidence = ready();
    evidence.conventions = { ...evidence.conventions, measurement_basis: "documentary_evidence", uncertainty_policy: "allow_estimates" };
    expect(describeWaitingReading({ preparation: evidence, selectedPlanIds: null, list: null, reasonCode: null }).method)
      .toBe("Preuves du dossier · quantité incertaine estimée");
  });

  it("says the scope's filters and its exclusions as the preparation does", () => {
    const scoped = ready();
    scoped.scope = { ...scoped.scope, lots: ["Plomberie"], levels: ["R+1"], exclusions: ["Local technique", "Toiture"] };
    expect(describeWaitingReading({ preparation: scoped, selectedPlanIds: null, list: null, reasonCode: null }).scope)
      .toBe("Plomberie · R+1, sauf Local technique · Toiture");
  });

  it("names the list the reading will read by its source", () => {
    const say = (sources: unknown, itemCount = 12) => describeWaitingReading({ preparation: ready(), selectedPlanIds: null,
      list: { itemCount, sources }, reasonCode: null }).items;
    expect(say({ kind: "dpgf", filename: "dpgf-fictive.xlsx" })).toBe("DPGF du dossier · 12 postes");
    expect(say({ kind: "dossier" }, 1)).toBe("Liste proposée depuis les plans · 1 poste");
    expect(say({ kind: "pending", reason: "several_dpgf" })).toBeNull();
  });
  it("says no list when the request seals a free extraction, not even the affaire's last one", () => {
    const said = describeWaitingReading({ preparation: ready(), selectedPlanIds: null, reasonCode: null });
    expect(said).not.toHaveProperty("items");
  });

  it("decides the points by the launch's own rule: an open point the server sets aside is not to choose", () => {
    const preparation = ready();
    preparation.sources = [{ ...plan("p0"), revision: "B" }];
    // The revision of a plan whose index is now known: the readiness no longer waits on it.
    preparation.unknowns = [...preparation.unknowns, { id: "source_revision:p0", question: "Indice du plan ?", impact: "blocking",
      status: "open", answer: null, responsible: null, source_document_id: "p0", page: null }];
    expect(describeWaitingReading({ preparation, selectedPlanIds: null, reasonCode: null }).points)
      .toBe("2 réponses retenues · 1 réserve");
    preparation.unknowns.push({ id: "u4", question: "Robinetterie ?", impact: "reservation", status: "open", answer: null,
      responsible: null, source_document_id: null, page: null });
    expect(describeWaitingReading({ preparation, selectedPlanIds: null, reasonCode: null }).points).toBeNull();
  });
});
