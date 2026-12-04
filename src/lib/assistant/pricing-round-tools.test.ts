import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth/tenant-context", () => {
  const current = vi.fn();
  return { getAuthenticatedContext: current, getAuthenticatedTenantContext: current };
});
vi.mock("@/lib/estimates/server-context", () => ({ getVersionAccessOrThrow: vi.fn() }));
vi.mock("@/lib/estimates/supplier-comparison-server", () => ({ getEstimateSupplierComparisons: vi.fn() }));

import { runAssistantTool, type AssistantTool } from "@/lib/assistant/loop";
import { buildAssistantPageTools, resolveAssistantPricing, type AssistantWorkflowEvent } from "@/lib/assistant/page-tools";
import { PRICING_ROUND_APPLY_REFUSAL } from "@/lib/assistant/pricing-round-contract";
import { getAuthenticatedContext, type TenantRole } from "@/lib/auth/tenant-context";
import { forbidden } from "@/lib/http/api-response";
import { getVersionAccessOrThrow } from "@/lib/estimates/server-context";
import { getEstimateSupplierComparisons } from "@/lib/estimates/supplier-comparison-server";

const TENANT = "5a2e9b63-1d22-4c48-8e1f-1b7d3b2f0001";
const USER = "5a2e9b63-1d22-4c48-8e1f-1b7d3b2f0002";
const AFFAIRE = "5a2e9b63-1d22-4c48-8e1f-1b7d3b2f0003";
const VERSION = "5a2e9b63-1d22-4c48-8e1f-1b7d3b2f0004";
const LINE = "5a2e9b63-1d22-4c48-8e1f-1b7d3b2f0005";
const ALPHA = "5a2e9b63-1d22-4c48-8e1f-1b7d3b2f0006";
const BETA = "5a2e9b63-1d22-4c48-8e1f-1b7d3b2f0007";
const MADE_UP = "5a2e9b63-1d22-4c48-8e1f-1b7d3b2f0008";

const alternative = (id: string, name: string, cents: number, extra: object = {}) => ({
  kind: "best_price", supplier_price_id: id, supplier_id: id, supplier_name: name, adjusted_unit_price_cents: cents, unit_price_cents: cents, currency: "EUR",
  supplier_reference: `REF-${cents}`, catalogue_url: null, updated_at: "2026-11-20T08:00:00Z", is_stale: false,
  product_designation: "Radiateur fictif", is_selected: false, unit: "u", is_active: true, ...extra,
});

function access(status = "draft", archived = false, projectId = AFFAIRE, engine = 3) {
  vi.mocked(getVersionAccessOrThrow).mockResolvedValue({
    version: { id: VERSION, project_id: projectId, status, calc_engine_version: engine, currency: "EUR" },
    project: { id: projectId, is_archived: archived },
  } as never);
}

async function roundTools(options: { role?: TenantRole; question?: string; lineId?: string | null; publish?: (event: AssistantWorkflowEvent) => void } = {}) {
  const member = { userId: USER, tenantId: TENANT, tenantRole: options.role ?? "engineer", supabase: {} };
  vi.mocked(getAuthenticatedContext).mockResolvedValue(member as never);
  const pricing = await resolveAssistantPricing(member as never, { versionId: VERSION, lineId: options.lineId === undefined ? LINE : options.lineId }, AFFAIRE);
  return buildAssistantPageTools({ member: member as never, projectId: AFFAIRE, pricing, question: options.question ?? "Une question",
    today: "2026-12-04", output: "text", publish: options.publish ?? vi.fn() });
}
const names = (tools: AssistantTool[]) => tools.map(({ name }) => name);
const run = async (tools: AssistantTool[], name: string, args: unknown = {}) =>
  JSON.parse((await runAssistantTool(tools.find((tool) => tool.name === name), JSON.stringify(args), new AbortController().signal)).output);

describe("the pricing round's tools of a written or spoken question", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    access();
    vi.mocked(getEstimateSupplierComparisons).mockResolvedValue({ comparisons: [{
      item_id: LINE, quantity: 10, unit: "u", versionUpdatedAt: "2026-12-04T09:00:00Z", selected_supplier_price_id: null,
      alternatives: [alternative(ALPHA, "Négoce Alpha", 8_400), alternative(BETA, "Comptoir Beta", 9_000, { valid_to: "2020-01-01" })],
    }] } as never);
  });

  it("offers the proposal only to a member who may write a draft, and says the round is read-only otherwise", async () => {
    expect(names((await roundTools()).tools)).toEqual(["ligne_suivante_a_chiffrer", "lire_offres_ligne", "preparer_proposition_ligne"]);
    const viewer = await roundTools({ role: "viewer" });
    expect(names(viewer.tools)).toEqual(["ligne_suivante_a_chiffrer", "lire_offres_ligne"]);
    expect(viewer.instructions).toContain("la tournée est en lecture");
    // An issued estimate is never changed, nor one of an archived affaire.
    access("sent");
    expect(names((await roundTools()).tools)).not.toContain("preparer_proposition_ligne");
    access("draft", true);
    expect(names((await roundTools()).tools)).not.toContain("preparer_proposition_ligne");
  });

  it("gives no tool on an estimate of another affaire, or one the member may not read", async () => {
    access("draft", false, "5a2e9b63-1d22-4c48-8e1f-1b7d3b2f0099");
    expect(names((await roundTools()).tools)).toEqual([]);
    vi.mocked(getVersionAccessOrThrow).mockRejectedValue(forbidden("Accès refusé."));
    expect(names((await roundTools()).tools)).toEqual([]);
  });

  it("reads the line's offers through the comparator, with the estimate's engine and the line's unit", async () => {
    const { tools } = await roundTools();
    const read = await run(tools, "lire_offres_ligne");
    expect(getEstimateSupplierComparisons).toHaveBeenCalledWith(VERSION, [LINE]);
    expect(read).toMatchObject({ ligne: LINE, quantite: 10, unite: "u", autres: 0, offres: [
      { offre: ALPHA, fournisseur: "Négoce Alpha", reference: "REF-8400", date: "2026-11-20", perimee: false, applicable: true, moins_chere: true },
      { offre: BETA, fournisseur: "Comptoir Beta", applicable: false, motif: expect.any(String) },
    ] });
  });

  it("publishes one proposal per answer, on the line selected when the question left", async () => {
    const publish = vi.fn();
    const { tools, instructions } = await roundTools({ publish, question: "Retiens Négoce Alpha sur cette ligne." });
    await run(tools, "lire_offres_ligne");
    const sent = await run(tools, "preparer_proposition_ligne", { changement: "retenir_offre", offre: ALPHA });
    expect(sent.message).toContain("le chiffreur clique lui-même sur « Appliquer »");
    const again = await run(tools, "preparer_proposition_ligne", { changement: "retenir_offre", offre: ALPHA });
    expect(again.message).toContain("rien de plus n’a été préparé");
    expect(publish.mock.calls.map(([event]) => event.workflow)).toEqual([
      { kind: "pricing_round", versionId: VERSION, action: { type: "prepare", lineId: LINE, change: { type: "offer", offerId: ALPHA } } },
    ]);
    // « Appliquer » is never a tool: the model answers that the member clicks.
    expect(names(tools).some((name) => /appliqu/.test(name))).toBe(false);
    expect(instructions).toContain(PRICING_ROUND_APPLY_REFUSAL);
  });

  // Review 1, findings 6, 12 and 16: once the round moved in an answer, the line selected when the question left is not
  // the one shown any more; the line's tools wait for the next question.
  it("reads and prepares nothing on the line left, once the round moved in the same answer", async () => {
    const publish = vi.fn();
    const { tools, instructions } = await roundTools({ publish, question: "Passe à la ligne suivante et retiens Négoce Alpha." });
    await run(tools, "ligne_suivante_a_chiffrer");
    expect((await run(tools, "lire_offres_ligne")).erreur).toContain("la ligne a changé");
    expect((await run(tools, "preparer_proposition_ligne", { changement: "retenir_offre", offre: ALPHA })).erreur).toContain("la ligne a changé");
    expect(getEstimateSupplierComparisons).not.toHaveBeenCalled();
    expect(publish.mock.calls.map(([event]) => event.workflow.action)).toEqual([{ type: "next" }]);
    expect(instructions).toContain("redemande");
  });

  // Review 1, findings 1, 3 and 15: engines 1 and 2 count every line as « Chiffrée », and the round changes the K FO on
  // engine 3 only; the model is told so, and the tool refuses both.
  it("prepares neither a status nor a K FO outside engine 3, and still retains an offer read", async () => {
    access("draft", false, AFFAIRE, 1);
    const publish = vi.fn();
    const status = await roundTools({ publish, question: "Passe-la en inclus, c’est compris ailleurs." });
    expect((await run(status.tools, "preparer_proposition_ligne", { changement: "statut", statut: "inclus", motif: "compris_ailleurs" })).erreur)
      .toContain("moteurs 1 et 2");
    expect(status.instructions).toContain("qu’au moteur 3");
    const kFo = await roundTools({ publish, question: "Mets le K FO à 1,2." });
    expect((await run(kFo.tools, "preparer_proposition_ligne", { changement: "k_fo", kFo: 1.2 })).erreur)
      .toBe("La tournée ne change le K FO qu’au moteur 3 ; changez-le dans la grille. Rien n’a été préparé.");
    expect(publish).not.toHaveBeenCalled();
    const offer = await roundTools({ publish, question: "Retiens Négoce Alpha." });
    await run(offer.tools, "lire_offres_ligne");
    expect((await run(offer.tools, "preparer_proposition_ligne", { changement: "retenir_offre", offre: ALPHA })).message).toBeDefined();
    expect(publish).toHaveBeenCalledOnce();
  });

  // Test plan, case 18 (point 16): an offer is retained only once lire_offres_ligne returned it in this answer.
  it("prepares no offer that lire_offres_ligne did not return earlier in the answer", async () => {
    const publish = vi.fn();
    const unread = await roundTools({ publish, question: "Retiens Négoce Alpha." });
    expect((await run(unread.tools, "preparer_proposition_ligne", { changement: "retenir_offre", offre: ALPHA })).erreur).toContain("n’est pas une offre lue");
    expect(publish).not.toHaveBeenCalled();
    await run(unread.tools, "lire_offres_ligne");
    expect((await run(unread.tools, "preparer_proposition_ligne", { changement: "retenir_offre", offre: ALPHA })).message).toBeDefined();
    expect(publish).toHaveBeenCalledOnce();
  });

  it("publishes no proposal on a price the model made up or the member dictated", async () => {
    const publish = vi.fn();
    const madeUp = await roundTools({ publish, question: "Retiens la moins chère." });
    await run(madeUp.tools, "lire_offres_ligne");
    expect((await run(madeUp.tools, "preparer_proposition_ligne", { changement: "retenir_offre", offre: MADE_UP })).erreur)
      .toContain("n’est pas une offre lue");
    expect((await run(madeUp.tools, "preparer_proposition_ligne", { changement: "retenir_offre", offre: ALPHA, prix: 9_000 })).erreur)
      .toBeDefined();
    const dictated = await roundTools({ publish, question: "Mets 90 euros sur cette ligne." });
    await run(dictated.tools, "lire_offres_ligne");
    expect((await run(dictated.tools, "preparer_proposition_ligne", { changement: "retenir_offre", offre: ALPHA })).erreur).toContain("dicté");
    // An offer read at 90 € that is not applicable is not one to retain either.
    expect((await run(dictated.tools, "preparer_proposition_ligne", { changement: "retenir_offre", offre: BETA })).erreur).toContain("pas applicable");
    expect(publish).not.toHaveBeenCalled();
  });

  it("prepares nothing without a selected line, or once the right to write was lost during the answer", async () => {
    const publish = vi.fn();
    const none = await roundTools({ publish, lineId: null, question: "Passe le K FO à 1,2." });
    expect((await run(none.tools, "preparer_proposition_ligne", { changement: "k_fo", kFo: 1.2 })).erreur).toContain("Aucune ligne");
    const { tools } = await roundTools({ publish, question: "Passe le K FO à 1,2." });
    access("sent");
    expect((await run(tools, "preparer_proposition_ligne", { changement: "k_fo", kFo: 1.2 })).erreur).toContain("plus modifiable");
    expect(publish).not.toHaveBeenCalled();
  });
});
