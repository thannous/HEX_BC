import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { updateAffaireBrief } from "@/app/dashboard/affaires/_actions/intake";
import { ToastProvider } from "@/components/feedback/toast-provider";
import type { AffaireIntakeBriefDraft } from "@/lib/affaires/intake";
import { FIXTURE_KEY_CONNECTION, fixtureTakeoffPaymentOptions, NO_PAYMENT_OPTIONS } from "@/lib/takeoff/payment-settings.test-fixtures";
import { BriefDraftCard } from "./BriefDraftCard";

// The confirmation dialog tells the member who pays from a read made when it opens (lot 2): never from what the page
// rendered before the brief reached it.
const { refresh, readNotice, confirmBrief } = vi.hoisted(() => ({ refresh: vi.fn(), readNotice: vi.fn(), confirmBrief: vi.fn() }));
const previewTakeoff = vi.hoisted(() => vi.fn());
const readPayment = vi.hoisted(() => vi.fn());
vi.mock("@/app/dashboard/affaires/_actions/takeoff", () => ({ readTakeoffPaymentOptionsAction: readPayment }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));
vi.mock("@/app/dashboard/affaires/_actions/intake", () => ({
  readAffaireBriefChoices: readNotice, confirmAffaireBrief: confirmBrief, previewAffaireBriefTakeoff: previewTakeoff, updateAffaireBrief: vi.fn(), resolveAffaireBriefPlanGap: vi.fn(),
}));

const PROJECT = "aaaaaaaa-0000-4000-8000-000000000020";
const UPDATED_AT = "2026-11-22T08:00:00.000Z";
const NOTICE = { message: "Une fois les plans prêts, le métré utilisera votre forfait ChatGPT et les réglages de Mon profil.", digest: "a".repeat(64) };
const plans = ["not_analysed", "analysed", "in_progress", "unverified"].map((state, i) => ({
  id: `aaaaaaaa-0000-4000-8000-00000000000${i}`, version: "b".repeat(64), name: `Niveau ${i}.pdf`, state,
}));
const choices = { plans, notice: NOTICE, savedObjectives: null };
const framing = { choice: { objective: "measure_all" }, preparationRevision: null };

const brief: AffaireIntakeBriefDraft = {
  status: "a_confirmer", summary: "Rénovation fictive des réseaux d’un immeuble de bureaux.", projectObject: "Immeuble fictif",
  scope: ["Plomberie"], lots: ["Plomberie"], receivedPieces: ["Plan RDC"], assumptions: [], vigilancePoints: [], missingElements: [],
  updatedAt: UPDATED_AT, sources: [], uploadId: null, lastGeneratedAt: null, confirmedAt: null,
};

/** A read the test answers when it chooses. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function renderCard(draft = brief) {
  render(<ToastProvider><BriefDraftCard projectId={PROJECT} briefDraft={draft} /></ToastProvider>);
  return userEvent.setup();
}

async function openDialog(user: ReturnType<typeof userEvent.setup>) {
  for (const button of screen.queryAllByRole("button", { name: /^Valider la rubrique/ })) {
    await user.click(button);
  }
  await user.click(screen.getByRole("button", { name: "Confirmer le brief" }));
  return screen.getByRole("alertdialog", { name: "Confirmer ce brief ?" });
}

beforeEach(() => {
  readPayment.mockReset().mockResolvedValue(NO_PAYMENT_OPTIONS);
  refresh.mockReset();
  readNotice.mockReset();
  previewTakeoff.mockReset().mockResolvedValue({ ready: true, preparationRevision: null });
  confirmBrief.mockReset().mockResolvedValue({ ok: true, status: "confirme", takeoff: null });
});

it("opens only the documents associated with the selected scope entry", async () => {
  const basementPlan = "Plan sous-sol.pdf";
  const upperPlans = ["Plan RDC.pdf", "Plan R+1.pdf", "Plan R+9.pdf"];
  const user = renderCard({
    ...brief,
    scope: ["Réseau du sous-sol", "Niveaux RDC, R+1 et R+9"],
    sources: [basementPlan, ...upperPlans].map((sourceFileName, index) => ({
      sourceDocumentId: plans[index].id,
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

it("requires all four reviews and disables confirmation again when one is withdrawn", async () => {
  const user = renderCard();
  const confirm = screen.getByRole("button", { name: "Confirmer le brief" });
  expect(confirm).toBeDisabled();
  const buttons = screen.getAllByRole("button", { name: /^Valider la rubrique/ });
  expect(buttons).toHaveLength(4);
  for (const button of buttons.slice(0, 3)) await user.click(button);
  expect(confirm).toBeDisabled();
  await user.click(buttons[3]);
  expect(confirm).toBeEnabled();
  await user.click(screen.getByRole("button", { name: "Annuler la validation – Hypothèses" }));
  expect(confirm).toBeDisabled();
  expect(screen.getByText("3 sur 4")).toBeVisible();
});

it("edits a validated rubric in place and retains the other approvals after reopening the affaire", async () => {
  const view = (draft: AffaireIntakeBriefDraft) => (
    <ToastProvider><BriefDraftCard viewerProfileId="reviewer" projectId={PROJECT} briefDraft={draft} /></ToastProvider>
  );
  const first = render(view(brief));
  const user = userEvent.setup();
  for (const button of screen.getAllByRole("button", { name: /^Valider la rubrique/ })) await user.click(button);
  const scope = within(screen.getByRole("region", { name: "Périmètre du brief" }));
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
  expect(screen.getAllByRole("button", { name: /^Valider la rubrique/ })).toHaveLength(1);
  expect(screen.getByRole("button", { name: "Confirmer le brief" })).toBeDisabled();
  await user.click(screen.getByRole("button", { name: "Valider la rubrique – Périmètre" }));
  expect(screen.getByRole("button", { name: "Confirmer le brief" })).toBeEnabled();
});

describe("BriefDraftCard confirmation dialog", () => {
  it("confirms with the digest of the selected key settings and can reload after a changed connection", async () => {
    const newConnection = "dead8000-11aa-4cab-8122-112233445566";
    readPayment.mockResolvedValueOnce(fixtureTakeoffPaymentOptions()).mockResolvedValue(fixtureTakeoffPaymentOptions("personal_api_key", 3000, newConnection));
    const keyNotice = { message: "Mention de paiement avec votre clé OpenAI.", digest: "c".repeat(64) };
    readNotice.mockImplementation(async ({ paymentChoice }) => ({ plans, notice: paymentChoice ? keyNotice : NOTICE }));
    const message = "La connexion OpenAI a changé. Rechargez les réglages du métré.";
    confirmBrief.mockResolvedValueOnce({ ok: false, message, reloadSettings: true, takeoff: null });
    const user = renderCard();
    const dialog = within(await openDialog(user));
    await user.click(await dialog.findByRole("checkbox", { name: /Niveau 0/ }));
    expect(await dialog.findByLabelText("Source IA")).toHaveValue("personal_api_key");
    expect(dialog.getByText(/Plafond pour cette demande.*25.*US/)).toBeVisible();
    await user.selectOptions(dialog.getByLabelText("Modèle"), "gpt-6.2-sol");
    await user.selectOptions(dialog.getByLabelText("Effort de raisonnement"), "high");
    expect(await dialog.findByText(keyNotice.message)).toBeVisible();
    // The key's notice reads at the size of the plan's, in the same list.
    expect(dialog.getByText(keyNotice.message)).toHaveClass("text-sm");
    await user.click(dialog.getByRole("button", { name: "Tout mesurer" }));
    await user.click(await dialog.findByLabelText("Je valide les objectifs du métré"));
    await user.click(dialog.getByRole("button", { name: "Confirmer et analyser 1 plan" }));
    expect(confirmBrief).toHaveBeenLastCalledWith(expect.objectContaining({ payerNotice: keyNotice.digest,
      paymentChoice: { source: "personal_api_key", model: "gpt-6.2-sol", effort: "high", expectedConnectionId: FIXTURE_KEY_CONNECTION, expectedMaxCostCents: 2500 } }));
    expect(await dialog.findByText(message)).toBeVisible();
    expect(dialog.getByRole("button", { name: "Confirmer et analyser 1 plan" })).toBeDisabled();
    await user.click(dialog.getByRole("button", { name: "Recharger les réglages" }));
    expect(await dialog.findByText(/Plafond pour cette demande.*30.*US/)).toBeVisible();
    expect(dialog.getByLabelText("Modèle")).toHaveValue("gpt-6.1-sol");
    await dialog.findByText(keyNotice.message);
    await user.click(dialog.getByRole("button", { name: "Tout mesurer" }));
    await user.click(await dialog.findByLabelText("Je valide les objectifs du métré"));
    await user.click(dialog.getByRole("button", { name: "Confirmer et analyser 1 plan" }));
    expect(confirmBrief).toHaveBeenLastCalledWith(expect.objectContaining({ payerNotice: keyNotice.digest,
      paymentChoice: expect.objectContaining({ expectedConnectionId: newConnection, expectedMaxCostCents: 3000 }) }));
  });

  it("offers no payment options to a reader without a payer notice", async () => {
    readNotice.mockResolvedValue({ ...choices, notice: null });
    const user = renderCard();
    const dialog = within(await openDialog(user));
    await user.click(await dialog.findByRole("checkbox", { name: /Niveau 0/ }));
    expect(dialog.queryByLabelText("Source IA")).toBeNull();
    expect(readPayment).not.toHaveBeenCalled();
    await user.click(dialog.getByRole("button", { name: "Tout mesurer" }));
    await user.click(await dialog.findByLabelText("Je valide les objectifs du métré"));
    await user.click(dialog.getByRole("button", { name: "Confirmer et analyser 1 plan" }));
    expect(confirmBrief).toHaveBeenCalledWith({ projectId: PROJECT, reviewedSections: ["scope", "assumptions", "vigilance_points", "missing_elements"], expectedUpdatedAt: UPDATED_AT,
      plans: [{ id: plans[0].id, version: plans[0].version }], payerNotice: null, framing });
  });
  it("sends only checked versions with the payer notice actually shown", async () => {
    readNotice.mockResolvedValue(choices);
    const user = renderCard();
    const dialog = within(await openDialog(user));
    const first = await dialog.findByRole("checkbox", { name: /Niveau 0/ });
    expect(first).not.toBeChecked();
    expect(dialog.getByRole("checkbox", { name: /Niveau 1/ })).toBeDisabled();
    expect(dialog.getByRole("checkbox", { name: /Niveau 2/ })).toBeDisabled();
    expect(dialog.getByRole("checkbox", { name: /Niveau 3.*empreinte.*inconnue/ })).toBeEnabled();
    expect(dialog.queryByText(NOTICE.message)).not.toBeInTheDocument();
    expect(dialog.getByRole("button", { name: "Confirmer et analyser 0 plan" })).toBeDisabled();
    await user.click(first);
    expect(dialog.getByText(NOTICE.message)).toBeVisible();
    await user.click(dialog.getByRole("button", { name: "Tout mesurer" }));
    await user.click(await dialog.findByLabelText("Je valide les objectifs du métré"));
    await user.click(dialog.getByRole("button", { name: "Confirmer et analyser 1 plan" }));
    expect(confirmBrief).toHaveBeenCalledWith({ projectId: PROJECT, reviewedSections: ["scope", "assumptions", "vigilance_points", "missing_elements"], expectedUpdatedAt: UPDATED_AT,
      plans: [{ id: plans[0].id, version: plans[0].version }], payerNotice: NOTICE.digest, framing });
  });

  it("offers the saved objectives for the selected plan and sends the member's edited, approved framing", async () => {
    readNotice.mockResolvedValue({ ...choices, savedObjectives: { objective: "count", unit: "u", planIds: [plans[0].id] } });
    previewTakeoff.mockResolvedValue({ ready: true, preparationRevision: 7 });
    const user = renderCard();
    const dialog = within(await openDialog(user));
    await user.click(await dialog.findByRole("checkbox", { name: /Niveau 0/ }));
    expect(dialog.getByRole("checkbox", { name: "Compter sur les plans" })).toBeChecked();
    const launch = dialog.getByRole("button", { name: "Confirmer et analyser 1 plan" });
    expect(launch).toBeDisabled();
    await user.click(dialog.getByRole("checkbox", { name: "Mesurer des longueurs" }));
    await user.click(dialog.getByRole("checkbox", { name: /cotes utilisables/ }));
    await user.click(await dialog.findByLabelText("Je valide les objectifs du métré"));
    await user.click(launch);
    expect(confirmBrief).toHaveBeenLastCalledWith(expect.objectContaining({ framing: {
      choice: { objective: ["count", "measure_length"], explicitDimensions: true }, preparationRevision: 7,
    } }));
  });

  it("confirms without a notice or selections even when a plan was checked", async () => {
    readNotice.mockResolvedValue(choices);
    const user = renderCard();
    const dialog = within(await openDialog(user));
    await user.click(await dialog.findByRole("checkbox", { name: /Niveau 3/ }));
    await user.click(dialog.getByRole("button", { name: "Confirmer sans analyser" }));
    expect(confirmBrief).toHaveBeenCalledWith({ projectId: PROJECT, reviewedSections: ["scope", "assumptions", "vigilance_points", "missing_elements"], expectedUpdatedAt: UPDATED_AT, plans: [], payerNotice: null });
  });

  it("allows confirm only on a failed read and offers a retry", async () => {
    readNotice.mockRejectedValueOnce(new Error("indisponible")).mockResolvedValueOnce({ ...choices, notice: null });
    const user = renderCard();
    const dialog = within(await openDialog(user));
    expect(dialog.getByRole("button", { name: "Confirmer sans analyser" })).toBeEnabled();
    await user.click(await dialog.findByRole("button", { name: "Réessayer" }));
    await user.click(await dialog.findByRole("checkbox", { name: /Niveau 0/ }));
    expect(dialog.queryByText(NOTICE.message)).not.toBeInTheDocument();
    await user.click(dialog.getByRole("button", { name: "Tout mesurer" }));
    await user.click(await dialog.findByLabelText("Je valide les objectifs du métré"));
    await user.click(dialog.getByRole("button", { name: "Confirmer et analyser 1 plan" }));
    expect(confirmBrief).toHaveBeenCalledWith(expect.objectContaining({ payerNotice: null }));
  });

  it("ignores an answer for a previous opening", async () => {
    const first = deferred<typeof choices>();
    const second = deferred<typeof choices>();
    readNotice.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const user = renderCard();
    await user.click(within(await openDialog(user)).getByRole("button", { name: "Annuler" }));
    const dialog = within(await openDialog(user));
    await act(async () => first.resolve(choices));
    expect(dialog.queryByRole("checkbox")).not.toBeInTheDocument();
    await act(async () => second.resolve(choices));
    expect(await dialog.findByRole("checkbox", { name: /Niveau 0/ })).not.toBeChecked();
  });
});
