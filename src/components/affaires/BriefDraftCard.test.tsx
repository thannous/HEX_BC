import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";

import { updateAffaireBrief } from "@/app/dashboard/affaires/_actions/intake";
import { ToastProvider } from "@/components/feedback/toast-provider";
import type { AffaireIntakeBriefDraft } from "@/lib/affaires/intake";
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

function ReviewedBriefCard({ draft, viewerProfileId, onPrepareTakeoff, briefOutdated, onBackToDossier }: {
  draft: AffaireIntakeBriefDraft;
  viewerProfileId?: string;
  onPrepareTakeoff?: () => void;
  briefOutdated?: boolean;
  onBackToDossier?: () => void;
}) {
  const review = useBriefSectionReview(viewerProfileId, PROJECT, draft);
  return <BriefDraftCard review={review} projectId={PROJECT} briefDraft={draft} onPrepareTakeoff={onPrepareTakeoff}
    briefOutdated={briefOutdated} onBackToDossier={onBackToDossier} />;
}

function renderCard(draft = brief, onPrepareTakeoff?: () => void) {
  render(<ToastProvider><ReviewedBriefCard draft={draft} onPrepareTakeoff={onPrepareTakeoff} /></ToastProvider>);
  return userEvent.setup();
}

async function review(user: ReturnType<typeof userEvent.setup>) {
  for (const label of ["Périmètre", "Hypothèses", "Points de vigilance", "Réserves"]) {
    await user.click(await screen.findByRole("button", { name: `Valider la rubrique – ${label}` }));
  }
}

beforeEach(() => {
  refresh.mockReset();
  confirmBrief.mockReset().mockResolvedValue({ ok: true, status: "confirme", takeoff: null });
});

it("promotes a chosen observation explicitly and links directly to the plan without launching", async () => {
  const user = renderCard(brief, vi.fn());
  expect(screen.getByRole("link", { name: "Délimiter le périmètre sur le plan" })).toHaveAttribute("href",
    "/dashboard/affaires/" + PROJECT + "?view=takeoff&metreOptions=1&metreEtape=perimetre#metre");
  await user.click(screen.getByRole("button", { name: "Définir ma consigne" }));
  await user.click(screen.getByRole("button", { name: "Reprendre comme consigne · Plomberie" }));
  const field = screen.getByRole("textbox", { name: "Ma consigne de chiffrage" });
  expect(field).toHaveFocus();
  expect(field).toHaveValue("Plomberie");
  await user.type(field, " uniquement");
  await user.click(screen.getByRole("button", { name: "Enregistrer la consigne" }));
  expect(updateAffaireBrief).toHaveBeenCalledWith({ projectId: PROJECT, expectedUpdatedAt: UPDATED_AT,
    scopeInstruction: { mode: "areas", text: "Plomberie uniquement" } });
  expect(confirmBrief).not.toHaveBeenCalled();
});

it("edits lots directly under the scope instead of silently editing the summary", async () => {
  const user = renderCard();
  await user.click(screen.getByRole("button", { name: "Modifier – Lots concernés" }));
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
    await user.click(screen.getByRole("button", { name: "Déplacer la sélection en note d’équipe" }));
  }
  await separate();
  expect(field).toHaveValue(scope);
  expect(screen.getByRole("textbox", { name: "Note d’équipe" })).toHaveValue(note);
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
  const note = "Vérifier le prix unitaire. ".repeat(12).trim();
  await user.paste("RDC. " + note);
  field.setSelectionRange(5, field.value.length);
  fireEvent.select(field);
  await user.click(screen.getByRole("button", { name: "Déplacer la sélection en note d’équipe" }));
  const noteField = screen.getByRole("textbox", { name: "Note d’équipe" });
  expect(noteField).toHaveValue(note);
  expect(noteField).toHaveAccessibleDescription(/280 caractères/);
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
    scope: ["Réseau du sous-sol", "Niveaux RDC, R+1 et R+9"],
    sources: [basementPlan, ...upperPlans].map((sourceFileName, index) => ({
      sourceDocumentId: `aaaaaaaa-0000-4000-8000-00000000000${index}`,
      sourceFileName,
      blockKey: "scope",
      entryIndex: index === 0 ? 0 : 1,
      rationale: null,
    })),
  });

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
    expect(screen.getByRole("tab", { name: /^Réserves/, selected: true })).toBeVisible();
    expect(screen.getByRole("region", { name: "Réserves" })).toHaveTextContent("Notice à fournir");
  } finally {
    history.replaceState(null, "", previous);
  }
});

it("shows one section at a time and allows keyboard navigation without approval", async () => {
  const user = renderCard({ ...brief, assumptions: ["Travaux de nuit"] });
  expect(screen.getAllByRole("tab")).toHaveLength(4);
  expect(screen.getAllByRole("tabpanel")).toHaveLength(1);
  expect(screen.getByRole("region", { name: "Périmètre du brief" })).toHaveTextContent("regroupés par constat");
  expect(screen.queryByRole("region", { name: "Hypothèses" })).toBeNull();
  screen.getByRole("tab", { name: /^Périmètre/ }).focus();
  await user.keyboard("{ArrowDown}{Enter}");
  const assumptions = await screen.findByRole("region", { name: "Hypothèses" });
  expect(assumptions).toHaveTextContent("Ce qu’on retient provisoirement pour chiffrer");
  expect(assumptions).toHaveTextContent("Travaux de nuit");
  expect(screen.getByText("0 sur 4")).toBeVisible();
});

it("keeps an unfinished edit on screen until it is saved or cancelled", async () => {
  const user = renderCard();
  await user.click(screen.getByRole("button", { name: "Modifier – Périmètre" }));
  await user.type(screen.getByRole("textbox"), " du sous-sol");
  await user.click(screen.getByRole("tab", { name: /^Réserves/ }));
  expect(screen.getByRole("textbox")).toHaveValue("Plomberie du sous-sol");
  await user.click(screen.getByRole("button", { name: "Annuler" }));
  await user.click(screen.getByRole("tab", { name: /^Réserves/ }));
  expect(await screen.findByRole("region", { name: "Réserves" })).toHaveTextContent("Aucune réserve");
});

it("requires all four reviews and disables confirmation again when one is withdrawn", async () => {
  const user = renderCard();
  const confirm = screen.getByRole("button", { name: "Confirmer le brief" });
  expect(confirm).toBeDisabled();
  for (const label of ["Périmètre", "Hypothèses", "Points de vigilance", "Réserves"]) {
    expect(confirm).toBeDisabled();
    expect(await screen.findAllByRole("button", { name: /^Valider la rubrique/ })).toHaveLength(1);
    if (label !== "Périmètre") {
      expect(screen.getByRole("region", { name: label })).toHaveTextContent("Validez si la rubrique doit rester vide.");
    }
    await user.click(await screen.findByRole("button", { name: `Valider la rubrique – ${label}` }));
  }
  expect(confirm).toBeEnabled();
  await user.click(screen.getByRole("tab", { name: /^Hypothèses/ }));
  expect(screen.getByRole("region", { name: "Hypothèses" })).not.toHaveTextContent("Validez si la rubrique doit rester vide.");
  await user.click(await screen.findByRole("button", { name: "Annuler la validation – Hypothèses" }));
  expect(confirm).toBeDisabled();
  expect(screen.getByText("3 sur 4")).toBeVisible();
});

it("edits a validated rubric in place and retains the other approvals after reopening the affaire", async () => {
  const view = (draft: AffaireIntakeBriefDraft) => (
    <ToastProvider><ReviewedBriefCard viewerProfileId="reviewer" draft={draft} /></ToastProvider>
  );
  const first = render(view(brief));
  const user = userEvent.setup();
  await review(user);
  await user.click(screen.getByRole("tab", { name: /^Périmètre/ }));
  const scope = within(await screen.findByRole("region", { name: "Périmètre du brief" }));
  await user.click(scope.getByRole("button", { name: "Modifier – Périmètre" }));
  await user.clear(scope.getByRole("textbox"));
  await user.type(scope.getByRole("textbox"), "Plomberie et chauffage");
  await user.click(scope.getByRole("button", { name: "Enregistrer" }));
  expect(updateAffaireBrief).toHaveBeenCalledWith({
    projectId: PROJECT, expectedUpdatedAt: UPDATED_AT, scope: ["Plomberie et chauffage"],
  });
  first.unmount();
  sessionStorage.clear();
  render(view({ ...brief, updatedAt: "2026-11-23T09:00:00.000Z", scope: ["Plomberie et chauffage"] }));
  expect(await screen.findByText("3 sur 4")).toBeVisible();
  expect(await screen.findAllByRole("button", { name: /^Valider la rubrique/ })).toHaveLength(1);
  expect(screen.getByRole("button", { name: "Confirmer le brief" })).toBeDisabled();
  await user.click(screen.getByRole("button", { name: "Valider la rubrique – Périmètre" }));
  expect(screen.getByRole("button", { name: "Confirmer le brief" })).toBeEnabled();
});

it("reopens only the perimeter when the human rule changes without any document edit", async () => {
  const view = (draft: AffaireIntakeBriefDraft) => (
    <ToastProvider><ReviewedBriefCard viewerProfileId="instruction-reviewer" draft={draft} /></ToastProvider>
  );
  const first = render(view(brief));
  await review(userEvent.setup());
  first.unmount();
  render(view({ ...brief, updatedAt: "2026-11-23T09:00:00.000Z", scopeInstruction: { mode: "areas", text: "Atelier uniquement" } }));
  expect(await screen.findByText("3 sur 4")).toBeVisible();
  expect(screen.getByRole("button", { name: "Valider la rubrique – Périmètre" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Confirmer le brief" })).toBeDisabled();
});

it.each(["confirme", "a_confirmer"] as const)("requires a refresh for an outdated %s brief, including cockpit actions", async status => {
  const prepare = vi.fn(), back = vi.fn(), user = userEvent.setup();
  const view = (outdated: boolean) => <ToastProvider>
    <ReviewedBriefCard draft={{ ...brief, status, confirmedAt: status === "confirme" ? UPDATED_AT : null }}
      briefOutdated={outdated} onPrepareTakeoff={prepare} onBackToDossier={back} />
  </ToastProvider>;
  const card = render(view(false));
  if (status === "a_confirmer") await review(user);
  card.rerender(view(true));
  expect(screen.getByText("À actualiser")).toBeVisible();
  expect(screen.getAllByRole("tab", { name: /à actualiser$/ })).toHaveLength(4);
  expect(screen.queryByRole("tab", { name: /validée$/ })).toBeNull();
  expect(screen.getByText(/Actualiser le brief/)).toBeVisible();
  expect(screen.queryByText(/^(Confirmé|Brief de référence|À confirmer)/)).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /Confirmer|Préparer le métré|Valider la rubrique/ })).not.toBeInTheDocument();
  expect(screen.queryByRole("link", { name: "Délimiter le périmètre sur le plan" })).not.toBeInTheDocument();
  document.dispatchEvent(new CustomEvent(COCKPIT_OPEN_SURFACE_EVENT, { detail: { projectId: PROJECT, surfaceId: "brief-confirm" } }));
  expect(prepare).not.toHaveBeenCalled();
  expect(confirmBrief).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "Retour au dossier" }));
  expect(back).toHaveBeenCalledOnce();
});

it("opens preparation once the brief has been reviewed", async () => {
  const openPreparation = vi.fn();
  const user = renderCard(brief, openPreparation);
  expect(screen.getByRole("button", { name: "Préparer le métré" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Confirmer sans métré" })).toBeDisabled();
  await review(user);
  await user.click(screen.getByRole("button", { name: "Préparer le métré" }));
  expect(openPreparation).toHaveBeenCalledOnce();
  expect(confirmBrief).not.toHaveBeenCalled();
  expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
});

it("confirms in one click without plans, payment or opening preparation, and honours a server refusal", async () => {
  const openPreparation = vi.fn();
  const user = renderCard(brief, openPreparation);
  await review(user);
  confirmBrief.mockResolvedValueOnce({ ok: false, message: "Une pièce reste à valider." });
  await user.click(screen.getByRole("button", { name: "Confirmer sans métré" }));
  expect(confirmBrief).toHaveBeenCalledExactlyOnceWith({ projectId: PROJECT, expectedUpdatedAt: UPDATED_AT,
    reviewedSections: ["scope", "assumptions", "vigilance_points", "missing_elements"], plans: [], payerNotice: null });
  expect(await screen.findByRole("alert")).toHaveTextContent("Une pièce reste à valider.");
  expect(refresh).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "Confirmer sans métré" }));
  expect(refresh).toHaveBeenCalledOnce();
  expect(openPreparation).not.toHaveBeenCalled();
});

it("confirms the brief alone when takeoff preparation is unavailable", async () => {
  const user = renderCard();
  await review(user);
  await user.click(screen.getByRole("button", { name: "Confirmer le brief" }));
  expect(confirmBrief).toHaveBeenCalledWith({ projectId: PROJECT, expectedUpdatedAt: UPDATED_AT,
    reviewedSections: ["scope", "assumptions", "vigilance_points", "missing_elements"], plans: [], payerNotice: null });
  expect(refresh).toHaveBeenCalled();
});
