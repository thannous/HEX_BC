import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";

import { updateAffaireBrief } from "@/app/dashboard/affaires/_actions/intake";
import { ToastProvider } from "@/components/feedback/toast-provider";
import type { DossierDocument } from "@/lib/affaires/document-triage";
import { createEmptyAffaireIntakeExtractedMetadata, type AffaireIntakeBriefDraft } from "@/lib/affaires/intake";
import { BriefDraftCard } from "./BriefDraftCard";
import { useBriefSectionReview } from "./useBriefSectionReview";
import { COCKPIT_OPEN_SURFACE_EVENT } from "@/lib/cockpit/events";

const { refresh, confirmBrief } = vi.hoisted(() => ({ refresh: vi.fn(), confirmBrief: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }), useSearchParams: () => new URLSearchParams(location.search) }));
vi.mock("@/app/dashboard/affaires/_actions/intake", () => ({
  confirmAffaireBrief: confirmBrief, updateAffaireBrief: vi.fn(), resolveAffaireBriefPlanGap: vi.fn(),
}));

const PROJECT = "aaaaaaaa-0000-4000-8000-000000000020";
const UPDATED_AT = "2026-11-22T08:00:00.000Z";

const brief: AffaireIntakeBriefDraft = {
  status: "a_confirmer", summary: "Rénovation fictive des réseaux d’un immeuble de bureaux.", projectObject: "Immeuble fictif",
  scope: ["Plomberie"], lots: ["Plomberie"], receivedPieces: ["Plan RDC"], assumptions: [], vigilancePoints: [], missingElements: [],
  updatedAt: UPDATED_AT, sources: [], uploadId: null, lastGeneratedAt: null, confirmedAt: null,
};

function ReviewedBriefCard({ draft, briefPoints, documents, viewerProfileId, onPrepareTakeoff, briefOutdated, onBackToDossier, projectLot }: {
  projectLot?: string;
  draft: AffaireIntakeBriefDraft;
  briefPoints?: import("@/lib/affaires/register").BriefRegisterPoint[];
  documents?: DossierDocument[];
  viewerProfileId?: string;
  onPrepareTakeoff?: () => void;
  briefOutdated?: boolean;
  onBackToDossier?: () => void;
}) {
  const review = useBriefSectionReview(viewerProfileId, PROJECT, draft, documents, projectLot);
  return <BriefDraftCard projectLot={projectLot} briefPoints={briefPoints} documents={documents} review={review} projectId={PROJECT} briefDraft={draft} onPrepareTakeoff={onPrepareTakeoff}
    briefOutdated={briefOutdated} onBackToDossier={onBackToDossier} />;
}

function renderCard(draft = brief, onPrepareTakeoff?: () => void) {
  render(<ToastProvider><ReviewedBriefCard draft={draft} onPrepareTakeoff={onPrepareTakeoff} /></ToastProvider>);
  return userEvent.setup();
}

const withChecks = { ...brief, assumptions: ["Accès en journée"], vigilancePoints: ["Indices différents"], missingElements: ["Notice à fournir"] };

async function review(user: ReturnType<typeof userEvent.setup>) {
  for (const label of ["Périmètre", "Hypothèses", "Points à vérifier"]) {
    await user.click(await screen.findByRole("button", { name: `Valider la rubrique - ${label}` }));
  }
}

beforeEach(() => {
  refresh.mockReset();
  confirmBrief.mockReset().mockResolvedValue({ ok: true, status: "confirme", takeoff: null });
});

it("montre le périmètre déjà confirmé et renvoie à la décision existante pour une pièce", async () => {
  const user = userEvent.setup();
  render(<ToastProvider><ReviewedBriefCard draft={{ ...withChecks, status: "confirme", missingElements: ["CCTP non détecté."] }}
    briefPoints={[
      { id: "1", status: "open", covered: true, text: "Accès en journée", code: null, label: "Déjà confirmé dans le périmètre" },
      { id: "2", status: "rejected", text: "CCTP absent", code: "missing_cctp", label: "Document non fourni" },
    ]} /></ToastProvider>);
  await user.click(screen.getByRole("tab", { name: /^Hypothèses/ }));
  expect(screen.getByText("Déjà confirmé dans le périmètre")).toBeVisible();
  expect(screen.queryByRole("link", { name: /Voir le point/ })).toBeNull();
  await user.click(screen.getByRole("tab", { name: /^Points à vérifier/ }));
  expect(screen.getByRole("link", { name: "Document non fourni - Voir le point" }))
    .toHaveAttribute("href", "/dashboard/affaires/" + PROJECT + "?registerFocus=2#register");
});

it("promotes a chosen observation explicitly and links directly to the plan without launching", async () => {
  const user = renderCard(brief, vi.fn());
  const scopeLink = screen.getByRole("link", { name: /périmètre/i });
  expect(scopeLink).toHaveAccessibleName("Vérifier le périmètre des plans");
  expect(scopeLink).toHaveAttribute("href",
    "/dashboard/affaires/" + PROJECT + "?view=takeoff&metreOptions=1&metreEtape=plans#metre");
  await user.click(screen.getByRole("button", { name: "Définir ma consigne" }));
  await user.click(screen.getByRole("button", { name: "Reprendre comme consigne - Plomberie" }));
  const field = screen.getByRole("textbox", { name: "Ma consigne de chiffrage" });
  expect(field).toHaveFocus();
  expect(field).toHaveValue("Plomberie");
  await user.type(field, " uniquement");
  await user.click(screen.getByRole("button", { name: "Enregistrer la consigne" }));
  expect(updateAffaireBrief).toHaveBeenCalledWith({ projectId: PROJECT, expectedUpdatedAt: UPDATED_AT,
    scopeInstruction: { mode: "areas", text: "Plomberie uniquement" } });
  expect(confirmBrief).not.toHaveBeenCalled();
});

it("edits the study object in scope and keeps the three other reviews when it changes", async () => {
  const view = (draft: AffaireIntakeBriefDraft) => (
    <ToastProvider><ReviewedBriefCard viewerProfileId="object-reviewer" draft={draft} /></ToastProvider>
  );
  const card = render(view(withChecks));
  const user = userEvent.setup();
  expect(screen.queryByText("Synthèse et objet")).toBeNull();
  expect(screen.queryByText(brief.summary)).toBeNull();
  expect(screen.getAllByRole("tab")).toHaveLength(3);
  await review(user);
  await user.click(screen.getByRole("tab", { name: /^Périmètre/ }));
  const scope = within(await screen.findByRole("region", { name: "Périmètre du brief" }));
  await user.click(scope.getByRole("button", { name: "Modifier - Objet de l'étude" }));
  const field = scope.getByRole("textbox", { name: "Objet de l'étude" });
  expect(field).toHaveValue(brief.projectObject);
  expect(field).toHaveAttribute("maxlength", "400");
  await user.clear(field);
  expect(scope.getByRole("button", { name: "Enregistrer" })).toBeDisabled();
  const projectObject = "Rénovation d’un atelier";
  await user.type(field, projectObject);
  await user.click(scope.getByRole("button", { name: "Enregistrer" }));
  expect(updateAffaireBrief).toHaveBeenCalledWith({ projectId: PROJECT, expectedUpdatedAt: UPDATED_AT, projectObject });
  card.rerender(view({ ...withChecks, updatedAt: "2026-11-23T09:00:00.000Z", projectObject }));
  expect(await screen.findByText("À relire - Périmètre")).toBeVisible();
  expect(screen.getByText(projectObject)).toBeVisible();
  expect(screen.getByRole("button", { name: "Confirmer le brief" })).toBeDisabled();
  await user.click(screen.getByRole("button", { name: "Valider la rubrique - Périmètre" }));
  expect(screen.getByRole("button", { name: "Confirmer le brief" })).toBeEnabled();
});

it("retains an earlier team note and the original object evidence in scope", async () => {
  const user = renderCard({ ...brief, summaryEdited: true, sources: [{
    blockKey: "project_object", entryIndex: 0, sourceDocumentId: "doc1", sourceFileName: "Programme.pdf", rationale: null,
  }] });
  const scope = within(screen.getByRole("region", { name: "Périmètre du brief" }));
  expect(scope.getByText(brief.summary)).toBeVisible();
  expect(scope.getByRole("button", { name: "Modifier - Précision de l'équipe" })).toBeEnabled();
  await user.click(within(scope.getByText(brief.projectObject).closest("li")!).getByRole("button", { name: "1 pièce" }));
  const sources = within(await screen.findByRole("dialog", { name: "Pièces associées" }));
  expect(sources.getByRole("link", { name: "Programme.pdf" })).toHaveAttribute("href",
    "/dashboard/affaires/" + PROJECT + "?intakeDocument=doc1&briefBlock=project_object&briefEntry=0#intake");
});

it("opens the current instruction for reading without applying a selection", async () => {
  const user = renderCard({ ...brief, scopeInstruction: { mode: "areas", text: "Réseaux du hall." },
    decisionReview: { method: "ai", items: [{ id: PROJECT, subject: "Hall", reason: "Validé",
      status: "validated", source: null, target: "record", effect: "Périmètre déjà défini.", conflict: null }] } });
  expect(screen.getByText("1 décision analysée par l'IA")).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Lire la consigne" }));
  expect(await screen.findByRole("dialog")).toHaveTextContent("Réseaux du hall.");
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(updateAffaireBrief).not.toHaveBeenCalled();
});

it("prevents a confirmation until choices have been saved and while they are being corrected", async () => {
  const decisionReview = {
    method: "ai" as const, items: [{ id: PROJECT, subject: "Prix unitaires", reason: "Tarifs du marché cadre.",
      status: "validated" as const, source: null, target: "estimate" as const, effect: "Utiliser le marché cadre.", conflict: null }],
  };
  const draft = { ...brief, decisionReview };
  const view = render(<ToastProvider><ReviewedBriefCard draft={draft} /></ToastProvider>);
  const user = userEvent.setup();
  const confirm = () => screen.getByRole("button", { name: "Confirmer le brief" });
  expect(confirm()).toBeDisabled();
  await user.click(screen.getByRole("checkbox", { name: /Rappeler à l'étape Chiffrage/ }));
  await user.click(screen.getByRole("button", { name: "Continuer avec 1 rappel" }));
  expect(updateAffaireBrief).toHaveBeenCalledWith({ projectId: PROJECT, expectedUpdatedAt: UPDATED_AT, decisionSelection: [PROJECT] });
  const saved = { ...draft, updatedAt: "2026-11-22T08:03:00.000Z", decisionReview: { ...decisionReview, accepted: [PROJECT] } };
  view.rerender(<ToastProvider><ReviewedBriefCard draft={saved} /></ToastProvider>);
  expect(confirm()).toBeEnabled();
  await user.click(screen.getByRole("button", { name: /Ce que l'IA a compris/ }));
  await user.click(screen.getByRole("button", { name: "Revoir ma sélection" }));
  expect(confirm()).toBeDisabled();
  await user.click(screen.getByRole("button", { name: "Annuler la révision" }));
  expect(confirm()).toBeEnabled();
  expect(confirmBrief).not.toHaveBeenCalled();
  view.rerender(<ToastProvider><ReviewedBriefCard draft={saved} briefOutdated /></ToastProvider>);
  expect(screen.queryByText(/Ce que l'IA a compris/)).not.toBeInTheDocument();
  expect(screen.getByText(/décisions du registre seront relues/)).toBeVisible();
});

it("keeps the decisions being reviewed when the plan sync only moves the brief's date", async () => {
  const decisionReview = {
    method: "ai" as const, items: [{ id: PROJECT, subject: "Prix unitaires", reason: "Tarifs du marché cadre.",
      status: "validated" as const, source: null, target: "estimate" as const, effect: "Utiliser le marché cadre.", conflict: null }],
  };
  const card = (minute: number, accepted?: string[], status: "a_confirmer" | "confirme" = "a_confirmer") => <ToastProvider><ReviewedBriefCard
    draft={{ ...brief, status, updatedAt: `2026-11-22T08:0${minute}:00.000Z`, decisionReview: { ...decisionReview, ...(accepted && { accepted }) } }} /></ToastProvider>;
  const view = render(card(0));
  const user = userEvent.setup();
  await user.click(screen.getByRole("checkbox", { name: /Rappeler à l'étape Chiffrage/ }));
  view.rerender(card(1));
  expect(screen.getByRole("checkbox", { name: /Rappeler à l'étape Chiffrage/ })).toBeChecked();
  view.rerender(card(2, [PROJECT]));
  const row = () => screen.getByRole("button", { name: /Ce que l'IA a compris/ });
  expect(row()).toHaveAttribute("aria-expanded", "false");
  await user.click(row());
  view.rerender(card(3, [PROJECT]));
  expect(row()).toHaveAttribute("aria-expanded", "true");
  // Applying the same selection again ends the revision, even if nothing changes.
  await user.click(screen.getByRole("button", { name: "Revoir ma sélection" }));
  await user.click(screen.getByRole("button", { name: "Continuer avec 1 rappel" }));
  await waitFor(() => expect(screen.getByRole("button", { name: "Confirmer le brief" })).toBeEnabled());
  expect(row()).toHaveAttribute("aria-expanded", "false");
  // Someone else confirms the brief during a revision: it ends too, with no way left to cancel it.
  await user.click(row());
  await user.click(screen.getByRole("button", { name: "Revoir ma sélection" }));
  view.rerender(card(4, [PROJECT], "confirme"));
  expect(row()).toHaveAttribute("aria-expanded", "false");
  expect(screen.getByText("Brief de référence")).toBeVisible();
});

it("shows the fiche lot first and lets the user align a previous automatic brief without rewriting it on open", async () => {
  const draft = { ...brief, lots: ["PLB – Plomberie", "Plomberie", "PLB", "Architecture", "CVC"] };
  const documents: DossierDocument[] = [{
    documentId: "plan", fileName: "RDC.pdf", detectedCategory: "plans", confidence: 1, issues: [],
    extractedMetadata: { ...createEmptyAffaireIntakeExtractedMetadata(), detectedLots: ["PLB", "Architecture", "CVC"] },
  }];
  render(<ToastProvider><ReviewedBriefCard projectLot="Plomberie" draft={draft} documents={documents} /></ToastProvider>);
  const scope = screen.getByRole("region", { name: "Lot à chiffrer" });
  expect(within(scope).getByText("Plomberie")).toBeVisible();
  expect(scope.compareDocumentPosition(screen.getByText("Objet de l'étude")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(screen.getAllByRole("link", { name: "RDC.pdf" })).toHaveLength(1);
  expect(screen.queryByRole("list", { name: "Architecture" })).toBeNull();
  expect(screen.getByText("Coordination uniquement")).toBeVisible();
  expect(updateAffaireBrief).not.toHaveBeenCalled();
  await userEvent.setup().click(within(scope).getByRole("button", { name: "Appliquer au brief" }));
  expect(updateAffaireBrief).toHaveBeenCalledWith({ projectId: PROJECT, expectedUpdatedAt: UPDATED_AT, lots: ["Plomberie"] });
});

it.each([{ status: "confirme" as const }, { lotsEdited: true }])("preserves confirmed or edited scopes %j", (flags) => {
  const draft = { ...brief, lots: ["Électricité", "Ventilation"], ...flags };
  render(<ToastProvider><ReviewedBriefCard projectLot="Plomberie" draft={draft} /></ToastProvider>);
  expect(screen.getByRole("region", { name: "Lots à chiffrer" })).toHaveTextContent("Électricité - Ventilation");
  expect(screen.queryByText("Appliquer au brief")).toBeNull();
});

it("does not ask to apply the same lot again after normalization", () => {
  render(<ToastProvider><ReviewedBriefCard projectLot=" Plomberie. " draft={brief} /></ToastProvider>);
  expect(screen.queryByText("Appliquer au brief")).toBeNull();
  expect(screen.getByRole("button", { name: "Confirmer le brief" })).toBeEnabled();
});

it("keeps a past scope approval out of the takeoff until the lot is decided", async () => {
  const view = (projectLot?: string) => <ToastProvider><ReviewedBriefCard projectLot={projectLot} draft={withChecks} /></ToastProvider>;
  const { rerender } = render(view());
  await userEvent.setup().click(screen.getByRole("button", { name: "Valider la rubrique - Périmètre" }));
  rerender(view("Électricité"));
  expect(screen.getByRole("tab", { name: /Périmètre/ })).toHaveAttribute("data-validated", "false");
  await userEvent.setup().click(screen.getByRole("tab", { name: /Périmètre/ }));
  expect(screen.queryByRole("button", { name: "Valider la rubrique - Périmètre" })).toBeNull();
});

it("can retain the previous lots explicitly when the fiche differs", async () => {
  const user = userEvent.setup();
  render(<ToastProvider><ReviewedBriefCard projectLot="Peinture" draft={brief} /></ToastProvider>);
  await user.click(screen.getByRole("button", { name: "Modifier - Lots concernés" }));
  await user.click(screen.getByRole("button", { name: "Enregistrer" }));
  expect(updateAffaireBrief).toHaveBeenCalledWith({ projectId: PROJECT, expectedUpdatedAt: UPDATED_AT, lots: ["Plomberie"] });
});

it("edits lots directly under the scope instead of silently editing the summary", async () => {
  const user = renderCard();
  await user.click(screen.getByRole("button", { name: "Modifier - Lots concernés" }));
  const field = screen.getByRole("textbox", { name: "Lots concernés 1" });
  await user.clear(field);
  await user.type(field, "08 Plomberie");
  await user.click(screen.getByRole("button", { name: "Enregistrer" }));
  expect(updateAffaireBrief).toHaveBeenCalledWith({ projectId: PROJECT, expectedUpdatedAt: UPDATED_AT, lots: ["08 Plomberie"] });
});

it.each(["Vérifier sur PLB-01 indice A", "Vérifier les quantités de la DPGF"])(
  "warns before saving a scope the plan reader cannot receive and keeps it as an explicit note: %s", async text => {
    const user = renderCard();
    await user.click(screen.getByRole("button", { name: "Définir ma consigne" }));
    const field = screen.getByRole("textbox", { name: "Ma consigne de chiffrage" });
    await user.type(field, "Plomberie du lot 08 au RDC");
    const save = screen.getByRole("button", { name: "Enregistrer la consigne" });
    expect(save).toBeEnabled();
    await user.clear(field);
    await user.type(field, text);
    expect(save).toBeDisabled();
    expect(field).toHaveAttribute("aria-invalid", "true");
    expect(updateAffaireBrief).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: /Ajouter aux points de vigilance/ }));
    expect(updateAffaireBrief).toHaveBeenCalledWith({ projectId: PROJECT, expectedUpdatedAt: UPDATED_AT, vigilancePoints: [text] });
  });

it("saves a scope with a plan reference and a levelling class and only flags the commercial term", async () => {
  const user = renderCard();
  await user.click(screen.getByRole("button", { name: "Définir ma consigne" }));
  const field = screen.getByRole("textbox", { name: "Ma consigne de chiffrage" });
  const text = "Salle polyvalente du RDC uniquement, selon A01. Prévoir dépose, évacuation, ragréage P3, PVC acoustique collé, plinthes hors porte et seuil aluminium sur mesure.";
  fireEvent.change(field, { target: { value: text + " Vérifier le prix" } });
  const save = screen.getByRole("button", { name: "Enregistrer la consigne" });
  expect(save).toBeDisabled();
  expect(Array.from(document.querySelectorAll("mark"), element => element.textContent)).toEqual(["prix"]);
  fireEvent.change(field, { target: { value: text } });
  await user.click(save);
  expect(updateAffaireBrief).toHaveBeenCalledExactlyOnceWith({
    projectId: PROJECT, expectedUpdatedAt: UPDATED_AT, scopeInstruction: { mode: "areas", text },
  });
});

it("moves only the selected pricing instruction to a team note and saves both edits together", async () => {
  const prepare = vi.fn();
  const user = renderCard({ ...brief, vigilancePoints: ["Protéger les accès."] }, prepare);
  await user.click(screen.getByRole("button", { name: "Définir ma consigne" }));
  await user.click(screen.getByRole("radio", { name: /Par des filtres/ }));
  const field = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Ma consigne de chiffrage" });
  const scope = "Sol de la salle du RDC uniquement.";
  const note = "Inclure les découpes au prix unitaire sans modifier les surfaces de la DPGF.";
  const original = `${scope} ${note}`;
  await user.click(field);
  await user.paste(original);
  expect(screen.getByRole("button", { name: "Enregistrer la consigne" })).toBeDisabled();
  async function separate() {
    field.setSelectionRange(scope.length + 1, original.length);
    fireEvent.select(field);
    await user.click(screen.getByRole("button", { name: "Déplacer la sélection en note d'équipe" }));
  }
  await separate();
  expect(field).toHaveValue(scope);
  expect(screen.getByRole("textbox", { name: "Note d'équipe" })).toHaveValue(note);
  await user.click(screen.getByRole("button", { name: "Annuler la séparation" }));
  expect(field).toHaveValue(original);
  await separate();
  const save = screen.getByRole("button", { name: "Enregistrer la consigne et la note" });
  await user.type(field, " 25 m²");
  expect(save).toBeDisabled();
  expect(field).toHaveAttribute("aria-invalid", "true");
  expect(updateAffaireBrief).not.toHaveBeenCalled();
  fireEvent.change(field, { target: { value: scope } });
  await user.click(save);
  expect(updateAffaireBrief).toHaveBeenCalledExactlyOnceWith({
    projectId: PROJECT, expectedUpdatedAt: UPDATED_AT, scopeInstruction: { mode: "filters", text: scope },
    vigilancePoints: ["Protéger les accès.", note],
  });
  expect(prepare).not.toHaveBeenCalled();
  expect(confirmBrief).not.toHaveBeenCalled();
});

it("retains an oversized selection intact until the user shortens the note", async () => {
  const user = renderCard();
  await user.click(screen.getByRole("button", { name: "Définir ma consigne" }));
  const field = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Ma consigne de chiffrage" });
  const note = "Vérifier le prix unitaire. ".repeat(30).trim();
  await user.paste("RDC. " + note);
  field.setSelectionRange(5, field.value.length);
  fireEvent.select(field);
  await user.click(screen.getByRole("button", { name: "Déplacer la sélection en note d'équipe" }));
  const noteField = screen.getByRole("textbox", { name: "Note d'équipe" });
  expect(noteField).toHaveValue(note);
  expect(noteField).toHaveAccessibleDescription(/750 caractères/);
  const save = screen.getByRole("button", { name: "Enregistrer la consigne et la note" });
  expect(save).toBeDisabled();
  await user.clear(noteField);
  expect(save).toBeDisabled();
  await user.paste("Vérifier le prix unitaire.");
  expect(save).toBeEnabled();
  expect(updateAffaireBrief).not.toHaveBeenCalled();
});

it("preserves the scope edit when all twelve vigilance points are occupied", async () => {
  const user = renderCard({ ...brief, vigilancePoints: Array.from({ length: 12 }, (_, i) => `Point ${i + 1}`) });
  await user.click(screen.getByRole("button", { name: "Définir ma consigne" }));
  const field = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Ma consigne de chiffrage" });
  await user.paste("RDC. Vérifier le prix unitaire.");
  field.setSelectionRange(5, field.value.length);
  fireEvent.select(field);
  expect(field).toHaveAccessibleDescription(/12 points de vigilance/);
  expect(field).toHaveValue("RDC. Vérifier le prix unitaire.");
  expect(screen.queryByRole("button", { name: /Déplacer la sélection|Ajouter aux points de vigilance/ })).toBeNull();
  expect(screen.getByRole("button", { name: "Enregistrer la consigne" })).toBeDisabled();
  expect(updateAffaireBrief).not.toHaveBeenCalled();
});

it("opens only the documents associated with the selected scope entry", async () => {
  const basementPlan = "Plan sous-sol.pdf";
  const upperPlans = ["Plan RDC.pdf", "Plan R+1.pdf", "Plan R+9.pdf"];
  const user = renderCard({
    ...brief,
    scope: ["Réseau du sous-sol", "Précision sans pièce", "Niveaux RDC, R+1 et R+9"],
    sources: [basementPlan, ...upperPlans].map((sourceFileName, index) => ({
      sourceDocumentId: `aaaaaaaa-0000-4000-8000-00000000000${index}`,
      sourceFileName,
      blockKey: "scope",
      entryIndex: index === 0 ? 0 : 2,
      rationale: null,
    })),
  });

  expect(screen.getByText("Précision sans pièce")).toBeVisible();
  const basement = screen.getByText("Réseau du sous-sol").closest("li")!;
  await user.click(within(basement).getByRole("button", { name: "1 pièce" }));
  const basementSources = within(await screen.findByRole("dialog", { name: "Pièces associées" }));
  expect(basementSources.getAllByRole("link").map((link) => link.textContent)).toEqual([basementPlan]);
  await user.keyboard("{Escape}");

  const levels = screen.getByText("Niveaux RDC, R+1 et R+9").closest("li")!;
  await user.click(within(levels).getByRole("button", { name: "3 pièces" }));
  const levelSources = within(await screen.findByRole("dialog", { name: "Pièces associées" }));
  expect(levelSources.getAllByRole("link").map((link) => link.textContent)).toEqual(upperPlans);
});

it("groups the same place once and keeps the non-spatial evidence on its document", async () => {
  const names = ["Local.pdf", "Niveau.pdf", "Schéma de ventilation.pdf"];
  const inventory = names.map((sourceFileName, entryIndex) => ({
    sourceDocumentId: "aaaaaaaa-0000-4000-8000-00000000000" + entryIndex,
    sourceFileName, entryIndex, blockKey: "received_pieces" as const, rationale: null,
  }));
  const scope = [
    "Lot VMC — Local ventilation : les métadonnées le situent au sous-sol 2 (SS2), zone Z4.",
    "Lot VMC — Réseaux : l’intitulé du plan indique SS2 Z4.",
    "Lot VMC — Distribution : le cartouche précise le réseau sans indiquer de niveau ni de zone.",
    "Réserver la trémie existante.",
    "Lot VMC — Distribution : le cartouche indique SS2 hors zone Z4.",
    "Lot VMC — Réseaux : écart entre le cartouche au RDC et le plan en SS2.",
    "Sous-sol 2 · Zone 4",
    "Lot VMC — Réseaux : le cartouche mentionne le sous-sol 2, zone Nord.",
  ];
  const draft = { ...brief, scope, lots: ["Ventilation (VMC)"], receivedPieces: names,
    sources: [...inventory, ...[0, 1, 2, 4, 5, 6, 7].map(entryIndex => ({
      ...inventory[entryIndex % 3], entryIndex, blockKey: "scope" as const,
    }))] };
  const before = structuredClone(draft);
  const user = renderCard(draft);
  const places = within(screen.getByRole("list", { name: "Lieux repérés dans les pièces" }));
  expect(places.getAllByRole("listitem")).toHaveLength(1);
  expect(places.getByRole("listitem")).toHaveTextContent("SS2 - Zone Z4 - Local ventilation");
  expect(screen.queryByText(scope[2])).toBeNull();
  for (const index of [3, 4, 5, 7]) expect(screen.getByText(scope[index])).toBeVisible();
  await user.click(places.getByRole("button", { name: "2 sources" }));
  const sources = within(await screen.findByRole("dialog", { name: "Sources de la localisation" }));
  expect(sources.getAllByRole("link").map(link => link.textContent)).toEqual(names.slice(0, 2));
  await user.keyboard("{Escape}");
  await user.click(screen.getByRole("button", { name: "Détails de Schéma de ventilation.pdf" }));
  const detail = within(await screen.findByRole("dialog", { name: "Constats sur la pièce" }));
  expect(detail.getByText(scope[2])).toBeVisible();
  expect(detail.getByRole("link")).toHaveAttribute("href", expect.stringContaining("briefBlock=scope&briefEntry=2"));
  expect(draft).toEqual(before);
});

it("summarizes received pieces by category without listing the filenames", () => {
  renderCard({
    ...brief,
    receivedPieces: [
      "Plans · Niveau RDC.pdf",
      "Plans · Niveau R+1.pdf",
      "DPGF · Prix.xlsx",
      "CCTP",
      "Annexes · Notice.pdf",
      "Pièce historique.pdf",
    ],
  });

  const inventory = within(screen.getByRole("region", { name: "Pièces reçues" }));
  expect(inventory.getAllByRole("listitem").map((item) => item.textContent)).toEqual([
    "2 plans reçus", "1 DPGF", "1 CCTP", "1 annexe", "1 autre pièce",
  ]);
});

it("returns to the originating section after dismissing its source document", () => {
  const view = () => <ToastProvider><ReviewedBriefCard draft={{ ...brief, status: "confirme", missingElements: ["Notice à fournir"] }} /></ToastProvider>;
  const previous = location.href;
  history.replaceState(null, "", "?intakeDocument=demo&briefBlock=missing_elements&briefEntry=0#intake");
  try {
    const card = render(view());
    history.replaceState(null, "", "/#brief");
    card.rerender(view());
    expect(screen.getByRole("tab", { name: /^Points à vérifier/, selected: true })).toBeVisible();
    expect(screen.getByRole("region", { name: "Réserves" })).toHaveTextContent("Notice à fournir");
  } finally {
    history.replaceState(null, "", previous);
  }
});

it("shows one section at a time and allows keyboard navigation without approval", async () => {
  const user = renderCard({ ...brief, assumptions: ["Travaux de nuit"] });
  expect(screen.getAllByRole("tab")).toHaveLength(3);
  expect(screen.getAllByRole("tabpanel")).toHaveLength(1);
  expect(screen.getByRole("region", { name: "Périmètre du brief" })).toHaveTextContent("Plomberie");
  expect(screen.queryByRole("button", { name: "Zones et niveaux" })).toBeNull();
  expect(screen.queryByRole("region", { name: "Hypothèses" })).toBeNull();
  screen.getByRole("tab", { name: /^Périmètre/ }).focus();
  await user.keyboard("{ArrowDown}{Enter}");
  const assumptions = await screen.findByRole("region", { name: "Hypothèses" });
  expect(assumptions).toHaveTextContent("Travaux de nuit");
  expect(screen.getByText("À relire - Périmètre - Hypothèses")).toBeVisible();
});

it("keeps an unfinished edit on screen until it is saved or cancelled", async () => {
  const user = renderCard();
  await user.click(screen.getByRole("button", { name: "Modifier - Périmètre" }));
  await user.type(screen.getByRole("textbox"), " du sous-sol");
  await user.click(screen.getByRole("tab", { name: /^Points à vérifier/ }));
  expect(screen.getByRole("textbox")).toHaveValue("Plomberie du sous-sol");
  await user.click(screen.getByRole("button", { name: "Annuler" }));
  await user.click(screen.getByRole("tab", { name: /^Points à vérifier/ }));
  expect(await screen.findByRole("region", { name: "Réserves" })).toHaveTextContent("Aucune réserve");
});

it("shows both kinds of alerts with their own editors and reopens them together on withdrawal", async () => {
  const user = renderCard(withChecks);
  const confirm = screen.getByRole("button", { name: "Confirmer le brief" });
  expect(confirm).toBeDisabled();
  await review(user);
  const points = within(screen.getByRole("region", { name: "Points à vérifier" }));
  expect(points.getByRole("region", { name: "Réserves" })).toHaveTextContent("Notice à fournir");
  expect(points.getByRole("region", { name: "Points de vigilance" })).toHaveTextContent("Indices différents");
  expect(points.getByRole("button", { name: "Modifier - Réserves" })).toBeEnabled();
  expect(points.getByRole("button", { name: "Modifier - Points de vigilance" })).toBeEnabled();
  expect(confirm).toBeEnabled();
  await user.click(points.getByRole("button", { name: "Annuler la validation - Points à vérifier" }));
  expect(confirm).toBeDisabled();
  expect(screen.getByText("À relire - Points à vérifier")).toBeVisible();
});

it("skips empty hypotheses but never auto-validates a non-empty reserve", async () => {
  const user = renderCard({ ...brief, missingElements: ["Plan à fournir"] });
  await user.click(screen.getByRole("button", { name: "Valider la rubrique - Périmètre" }));
  expect(screen.getByRole("button", { name: "Confirmer le brief" })).toBeDisabled();
  await user.click(screen.getByRole("button", { name: "Valider la rubrique - Points à vérifier" }));
  await user.click(screen.getByRole("button", { name: "Confirmer le brief" }));
  expect(confirmBrief).toHaveBeenCalledWith(expect.objectContaining({
    reviewedSections: ["scope", "assumptions", "vigilance_points", "missing_elements"],
  }));
});

it("edits a validated rubric in place and retains the other approvals after reopening the affaire", async () => {
  const view = (draft: AffaireIntakeBriefDraft) => (
    <ToastProvider><ReviewedBriefCard viewerProfileId="reviewer" draft={draft} /></ToastProvider>
  );
  const first = render(view(withChecks));
  const user = userEvent.setup();
  await review(user);
  await user.click(screen.getByRole("tab", { name: /^Périmètre/ }));
  const scope = within(await screen.findByRole("region", { name: "Périmètre du brief" }));
  await user.click(scope.getByRole("button", { name: "Modifier - Périmètre" }));
  await user.clear(scope.getByRole("textbox"));
  await user.type(scope.getByRole("textbox"), "Plomberie et chauffage");
  await user.click(scope.getByRole("button", { name: "Enregistrer" }));
  expect(updateAffaireBrief).toHaveBeenCalledWith({
    projectId: PROJECT, expectedUpdatedAt: UPDATED_AT, scope: ["Plomberie et chauffage"],
  });
  first.unmount();
  sessionStorage.clear();
  render(view({ ...withChecks, updatedAt: "2026-11-23T09:00:00.000Z", scope: ["Plomberie et chauffage"] }));
  expect(await screen.findByText("À relire - Périmètre")).toBeVisible();
  expect(await screen.findAllByRole("button", { name: /^Valider la rubrique/ })).toHaveLength(1);
  expect(screen.getByRole("button", { name: "Confirmer le brief" })).toBeDisabled();
  await user.click(screen.getByRole("button", { name: "Valider la rubrique - Périmètre" }));
  expect(screen.getByRole("button", { name: "Confirmer le brief" })).toBeEnabled();
});

it("asks to review the perimeter again when a plan role changes with identical brief wording", async () => {
  const view = (kind: "implantation" | "synoptique") => (
    <ToastProvider><ReviewedBriefCard viewerProfileId="role-reviewer" draft={withChecks} documents={[{
      documentId: "file", fileName: "Niveau.pdf", detectedCategory: "plans", confidence: 1, issues: [],
      extractedMetadata: { ...createEmptyAffaireIntakeExtractedMetadata(), drawingView: { kind } },
    }]} /></ToastProvider>
  );
  const first = render(view("implantation"));
  await review(userEvent.setup());
  first.unmount();
  render(view("synoptique"));
  expect(await screen.findByText("À relire - Périmètre")).toBeVisible();
  expect(screen.getByRole("button", { name: "Valider la rubrique - Périmètre" })).toBeVisible();
});

it("reopens only the perimeter when the human rule changes without any document edit", async () => {
  const view = (draft: AffaireIntakeBriefDraft) => (
    <ToastProvider><ReviewedBriefCard viewerProfileId="instruction-reviewer" draft={draft} /></ToastProvider>
  );
  const first = render(view(withChecks));
  await review(userEvent.setup());
  first.unmount();
  render(view({ ...withChecks, updatedAt: "2026-11-23T09:00:00.000Z", scopeInstruction: { mode: "areas", text: "Atelier uniquement" } }));
  expect(await screen.findByText("À relire - Périmètre")).toBeVisible();
  expect(screen.getByRole("button", { name: "Valider la rubrique - Périmètre" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Confirmer le brief" })).toBeDisabled();
});

it.each(["confirme", "a_confirmer"] as const)("requires a refresh for an outdated %s brief, including cockpit actions", async status => {
  const prepare = vi.fn(), back = vi.fn(), user = userEvent.setup();
  const view = (outdated: boolean) => <ToastProvider>
    <ReviewedBriefCard draft={{ ...withChecks, status, confirmedAt: status === "confirme" ? UPDATED_AT : null }}
      briefOutdated={outdated} onPrepareTakeoff={prepare} onBackToDossier={back} />
  </ToastProvider>;
  const card = render(view(false));
  if (status === "a_confirmer") await review(user);
  card.rerender(view(true));
  expect(screen.getByText("À actualiser")).toBeVisible();
  expect(screen.getAllByRole("tab", { name: /à actualiser$/ })).toHaveLength(3);
  expect(screen.queryByRole("tab", { name: /validée$/ })).toBeNull();
  expect(screen.getByText("Le dossier a changé depuis ce brief.")).toBeVisible();
  expect(screen.queryByText(/^(Confirmé|Brief de référence|À confirmer)/)).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /Confirmer|Préparer le métré|Valider la rubrique/ })).not.toBeInTheDocument();
  expect(screen.queryByRole("link", { name: /périmètre/i })).not.toBeInTheDocument();
  document.dispatchEvent(new CustomEvent(COCKPIT_OPEN_SURFACE_EVENT, { detail: { projectId: PROJECT, surfaceId: "brief-confirm" } }));
  expect(prepare).not.toHaveBeenCalled();
  expect(confirmBrief).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "Retour au dossier" }));
  expect(back).toHaveBeenCalledOnce();
});

it("opens preparation with one explicit action on a simple brief, never via a cockpit shortcut alone", async () => {
  const openPreparation = vi.fn();
  const user = renderCard(brief, openPreparation);
  document.dispatchEvent(new CustomEvent(COCKPIT_OPEN_SURFACE_EVENT, { detail: { projectId: PROJECT, surfaceId: "brief-confirm" } }));
  expect(openPreparation).not.toHaveBeenCalled();
  expect(screen.queryByRole("button", { name: /Valider la rubrique/ })).toBeNull();
  expect(screen.getByRole("button", { name: "Confirmer sans métré" })).toBeEnabled();
  await user.click(screen.getByRole("button", { name: "Préparer le métré" }));
  expect(openPreparation).toHaveBeenCalledOnce();
  expect(confirmBrief).not.toHaveBeenCalled();
  expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
});

it("confirms in one click without plans, payment or opening preparation, and honours a server refusal", async () => {
  const openPreparation = vi.fn();
  const user = renderCard(brief, openPreparation);
  confirmBrief.mockResolvedValueOnce({ ok: false, message: "Une pièce reste à valider." });
  await user.click(screen.getByRole("button", { name: "Confirmer sans métré" }));
  expect(confirmBrief).toHaveBeenCalledExactlyOnceWith({ projectId: PROJECT, expectedUpdatedAt: UPDATED_AT,
    reviewedSections: ["scope", "assumptions", "vigilance_points", "missing_elements"], plans: [], payerNotice: null });
  const card = within(screen.getByRole("region", { name: "Brief affaire" }));
  const refusal = await card.findByRole("alert");
  expect(refusal).toBeVisible();
  expect(refusal).toHaveTextContent("Une pièce reste à valider.");
  expect(refresh).not.toHaveBeenCalled();
  // The refusal shows before the transition ends: the button is busy until then, and the refresh follows the action.
  await waitFor(() => expect(screen.getByRole("button", { name: "Confirmer sans métré" })).toBeEnabled());
  await user.click(screen.getByRole("button", { name: "Confirmer sans métré" }));
  await waitFor(() => expect(refresh).toHaveBeenCalledOnce());
  expect(openPreparation).not.toHaveBeenCalled();
});

it("confirms the brief alone when takeoff preparation is unavailable", async () => {
  const user = renderCard();
  await user.click(screen.getByRole("button", { name: "Confirmer le brief" }));
  expect(confirmBrief).toHaveBeenCalledWith({ projectId: PROJECT, expectedUpdatedAt: UPDATED_AT,
    reviewedSections: ["scope", "assumptions", "vigilance_points", "missing_elements"], plans: [], payerNotice: null });
  expect(refresh).toHaveBeenCalled();
});

it("prefills the instruction with a reviewable pricing proposal and saves only the approved edit", async () => {
  const pricingScopeProposal = "Plomberie de l'atelier uniquement";
  const user = renderCard({ ...brief, pricingScopeProposal });
  expect(screen.getByText(pricingScopeProposal)).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Relire la proposition" }));
  const field = screen.getByRole("textbox", { name: "Ma consigne de chiffrage" });
  expect(field).toHaveValue(pricingScopeProposal);
  expect(updateAffaireBrief).not.toHaveBeenCalled();
  fireEvent.change(field, { target: { value: "Atelier et sanitaires" } });
  await user.click(screen.getByRole("button", { name: "Enregistrer la consigne" }));
  expect(updateAffaireBrief).toHaveBeenCalledExactlyOnceWith({
    projectId: PROJECT, expectedUpdatedAt: UPDATED_AT, scopeInstruction: { mode: "areas", text: "Atelier et sanitaires" },
  });
});

it("keeps the existing instruction until an explicit replacement, with a way back", async () => {
  const pricingScopeProposal = "Atelier hors annexes";
  const user = renderCard({ ...brief, pricingScopeProposal, scopeInstruction: { text: "Atelier", mode: "filters" } });
  await user.click(screen.getByRole("button", { name: "Modifier la consigne" }));
  const field = screen.getByRole("textbox", { name: "Ma consigne de chiffrage" });
  expect(field).toHaveValue("Atelier");
  await user.click(screen.getByRole("button", { name: "Remplacer le texte par la synthèse" }));
  expect(field).toHaveValue(pricingScopeProposal);
  await user.click(screen.getByRole("button", { name: "Rétablir la consigne enregistrée" }));
  expect(field).toHaveValue("Atelier");
  expect(updateAffaireBrief).not.toHaveBeenCalled();
});

it("does not offer an obsolete synthesis after a note changed", async () => {
  const pricingScopeProposal = "Ancienne synthèse";
  render(<ToastProvider><ReviewedBriefCard draft={{ ...brief, pricingScopeProposal }} briefOutdated /></ToastProvider>);
  expect(screen.queryByText(pricingScopeProposal)).toBeNull();
  await userEvent.setup().click(screen.getByRole("button", { name: "Définir ma consigne" }));
  expect(screen.getByRole("textbox", { name: "Ma consigne de chiffrage" })).toHaveValue("");
});

it("keeps the typed text but blocks a proposal that became stale with the editor open", async () => {
  const view = (outdated: boolean) => <ToastProvider><ReviewedBriefCard
    draft={{ ...brief, pricingScopeProposal: "Atelier" }} briefOutdated={outdated} /></ToastProvider>;
  const card = render(view(false));
  await userEvent.setup().click(screen.getByRole("button", { name: "Relire la proposition" }));
  const field = screen.getByRole("textbox", { name: "Ma consigne de chiffrage" });
  fireEvent.change(field, { target: { value: "Atelier et sanitaires" } });
  card.rerender(view(true));
  expect(field).toHaveValue("Atelier et sanitaires");
  expect(screen.getByText(/votre texte est conservé/)).toBeVisible();
  expect(screen.getByRole("button", { name: "Enregistrer la consigne" })).toBeDisabled();
  expect(updateAffaireBrief).not.toHaveBeenCalled();
});

it("reopens the perimeter when only the pricing synthesis changes", async () => {
  const view = (pricingScopeProposal: string, updatedAt: string) => <ToastProvider>
    <ReviewedBriefCard viewerProfileId="pricing-reviewer" draft={{ ...withChecks, updatedAt, pricingScopeProposal }} />
  </ToastProvider>;
  const first = render(view("Atelier", UPDATED_AT));
  await review(userEvent.setup());
  first.unmount();
  render(view("Atelier hors annexes", "2026-11-23T09:00:00.000Z"));
  expect(await screen.findByText("À relire - Périmètre")).toBeVisible();
  expect(screen.getByRole("button", { name: "Confirmer le brief" })).toBeDisabled();
});

it("dit pourquoi une modification est refusée, et garde la saisie", async () => {
  vi.mocked(updateAffaireBrief).mockResolvedValueOnce({ ok: false, message: "Le brief a changé. Actualisez avant d'enregistrer vos modifications." })
    .mockRejectedValueOnce(Object.assign(new Error("Minified React error #441"), { digest: "fictif" }));
  const user = renderCard();
  await user.click(screen.getByRole("button", { name: "Définir ma consigne" }));
  const field = screen.getByRole("textbox", { name: "Ma consigne de chiffrage" });
  await user.type(field, "Plomberie uniquement");
  await user.click(screen.getByRole("button", { name: "Enregistrer la consigne" }));
  expect(await screen.findByText("Le brief a changé. Actualisez avant d'enregistrer vos modifications.")).toBeVisible();
  expect(field).toHaveValue("Plomberie uniquement");
  await user.click(screen.getByRole("button", { name: "Enregistrer la consigne" }));
  expect(await screen.findByText("Impossible d'enregistrer la modification.")).toBeVisible();
  expect(screen.queryByText(/Minified/)).toBeNull();
});
