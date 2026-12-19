import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { ClientMailPreparation } from "@/lib/client-mail/contracts";

const actions = vi.hoisted(() => ({ read: vi.fn() }));
vi.mock("@/app/dashboard/_actions/client-mail", () => ({ readClientMailPreparationAction: actions.read }));

import { PrepareClientMailSheet } from "./PrepareClientMailSheet";

/**
 * Failure modes (TI-859). Every name is invented:
 *  1. the panel proposes the wrong template for the version, or an unresolved tag;
 *  2. a copy loses paragraphs or accents, or copies the proposal instead of the retouched text;
 *  3. a retouched text is replaced without a yes (template change, restore), or kept after a yes;
 *  4. a missing value is not named, or the panel links to a setting the member cannot change;
 *  5. the PDF is said attached, or an absent PDF is offered;
 *  6. another version shows the previous one's recipient or text;
 *  7. opening, copying or closing calls anything but the read.
 */

const VERSION = "30000000-0000-4000-8000-000000000001";
const OTHER_VERSION = "30000000-0000-4000-8000-000000000002";

const QUOTE: ClientMailPreparation = {
  version: { id: VERSION, number: 2, status: "draft", contentRevision: 7, documentType: "quote" },
  affaire: { id: "40000000-0000-4000-8000-000000000001", name: "Centre technique des Rives", workSubject: "Réseau incendie",
    clientName: "Régie des Rives", estimateReference: "ABC-DEV-2612-123_V2" },
  contact: { civility: "madame", firstName: "Jeanne", lastName: "Martin", name: "Jeanne Martin", email: "jeanne.martin@exemple.test" },
  issuer: { name: "Camille Durand", role: "Chargée d’affaires", phone: "01 23 45 67 89", email: "camille.durand@exemple.test", isCaller: true },
  companyName: "Tuyauterie des Rives",
  pdf: { filename: "ABC-DEV-2612-123_V2.pdf", state: "missing" },
  templates: { tenant_id: "10000000-0000-4000-8000-000000000001", personal: null, company: null, can_edit_company: false, available: true },
};

const QUOTE_BODY = [
  "Bonjour Madame Martin,",
  "Vous trouverez ci-joint notre devis ABC-DEV-2612-123_V2 pour l’affaire Centre technique des Rives – Réseau incendie.",
  "Je reste à votre disposition pour toute question ou précision sur cette proposition.",
  "Bien cordialement,",
  "Camille Durand\nChargée d’affaires\n01 23 45 67 89",
].join("\n\n");

function answer(preparation: ClientMailPreparation) {
  actions.read.mockResolvedValue({ ok: true, value: preparation });
}

async function open(versionId = VERSION) {
  const user = userEvent.setup();
  // user-event installs its own clipboard on setup: spy on it afterwards.
  const written = vi.spyOn(navigator.clipboard, "writeText");
  const view = render(<PrepareClientMailSheet versionId={versionId} open onOpenChange={() => undefined} />);
  const panel = await screen.findByTestId("client-mail-panel");
  await within(panel).findByLabelText("Objet");
  return { user, written, panel: within(panel), ...view };
}

const subject = () => screen.getByLabelText<HTMLInputElement>("Objet");
const body = () => screen.getByLabelText<HTMLTextAreaElement>("Message");

beforeEach(() => {
  vi.clearAllMocks();
});

describe("PrepareClientMailSheet", () => {
  it("proposes the quote's mail for a quote: version, contact, subject and body, with no tag left (1)", async () => {
    answer(QUOTE);
    const { panel } = await open();

    expect(panel.getByTestId("client-mail-version")).toHaveTextContent("ABC-DEV-2612-123_V2");
    expect(panel.getByTestId("client-mail-contact")).toHaveTextContent("Jeanne Martin");
    expect(panel.getByTestId("client-mail-contact")).toHaveTextContent("jeanne.martin@exemple.test");
    expect(panel.getByLabelText<HTMLSelectElement>("Modèle").value).toBe("quote");
    expect(subject().value).toBe("Centre technique des Rives – Devis ABC-DEV-2612-123_V2 – Réseau incendie");
    expect(body().value).toBe(QUOTE_BODY);
    expect(panel.getByText("À copier dans votre messagerie. Rien n’est envoyé d’ici.")).toBeInTheDocument();
    expect(panel.queryByTestId("client-mail-missing")).not.toBeInTheDocument();
    expect(actions.read).toHaveBeenCalledWith({ versionId: VERSION });
  });

  it("proposes the indicative mail for a préchiffrage (1)", async () => {
    answer({ ...QUOTE, version: { ...QUOTE.version, documentType: "preliminary" } });
    const { panel } = await open();

    expect(panel.getByLabelText<HTMLSelectElement>("Modèle").value).toBe("preliminary");
    expect(subject().value).toBe("Centre technique des Rives – Préchiffrage ABC-DEV-2612-123_V2 – Réseau incendie");
    expect(body().value).toContain("Cette estimation est indicative et ne nous engage pas.");
  });

  it("follows the member's templates, then the company's, and signs as the issuer when they are someone else (1)", async () => {
    const templates = {
      personal: { preliminary_subject: null, preliminary_body: null, quote_subject: "Perso {affaire}", quote_body: null, signature: "Camille D." },
      company: { preliminary_subject: null, preliminary_body: null, quote_subject: "Société {affaire}", quote_body: "Bonjour,\n\nSociété.\n\n{signature}" },
      tenant_id: QUOTE.templates.tenant_id, can_edit_company: false, available: true,
    };
    answer({ ...QUOTE, templates });
    const own = await open();
    expect(subject().value).toBe("Perso Centre technique des Rives");
    expect(body().value).toBe("Bonjour,\n\nSociété.\n\nCamille D.");
    own.unmount();

    answer({ ...QUOTE, templates, issuer: { name: "Paul Fictif", role: "Directeur", phone: null, email: null, isCaller: false } });
    await open();
    expect(body().value).toBe("Bonjour,\n\nSociété.\n\nPaul Fictif\nDirecteur");
  });

  it("copies the subject and the body separately, as retouched, paragraphs and accents kept (2)", async () => {
    answer(QUOTE);
    const { user, written, panel } = await open();

    await user.click(panel.getByRole("button", { name: "Copier l’objet" }));
    expect(written).toHaveBeenLastCalledWith("Centre technique des Rives – Devis ABC-DEV-2612-123_V2 – Réseau incendie");
    expect(await panel.findByRole("button", { name: "Copié" })).toBeInTheDocument();

    await user.clear(body());
    await user.type(body(), "Chère Madame,{Enter}{Enter}Voici l’offre : été, façade, œuvre.{Enter}{Enter}À bientôt");
    await user.click(panel.getByRole("button", { name: "Copier le message" }));
    expect(written).toHaveBeenLastCalledWith("Chère Madame,\n\nVoici l’offre : été, façade, œuvre.\n\nÀ bientôt");

    await user.click(panel.getByRole("button", { name: "Copier l’adresse" }));
    expect(written).toHaveBeenLastCalledWith("jeanne.martin@exemple.test");
    expect(written).toHaveBeenCalledTimes(3);
  });

  it("says so when the browser refuses the copy (2)", async () => {
    answer(QUOTE);
    const { user, written, panel } = await open();
    written.mockRejectedValueOnce(new Error("denied"));

    await user.click(panel.getByRole("button", { name: "Copier le message" }));
    expect(await panel.findByText(/Copie refusée par le navigateur/)).toBeInTheDocument();
    expect(panel.queryByRole("button", { name: "Copié" })).not.toBeInTheDocument();
  });

  it("changes the template at once while nothing was retouched (3)", async () => {
    answer(QUOTE);
    const { user, panel } = await open();

    await user.selectOptions(panel.getByLabelText("Modèle"), "preliminary");
    expect(panel.queryByTestId("client-mail-replace")).not.toBeInTheDocument();
    expect(subject().value).toContain("Préchiffrage");
    expect(body().value).toContain("indicative");
    expect(panel.queryByRole("button", { name: "Rétablir le texte proposé" })).not.toBeInTheDocument();
  });

  it("asks before a template change replaces a retouched text, and keeps it on « Garder » (3)", async () => {
    answer(QUOTE);
    const { user, panel } = await open();
    await user.type(subject(), " – urgent");

    await user.selectOptions(panel.getByLabelText("Modèle"), "preliminary");
    const question = panel.getByTestId("client-mail-replace");
    expect(question).toHaveTextContent("Remplacer vos modifications ?");
    // Asked away from the control that raised it: the question takes the focus, on the answer that loses nothing.
    expect(within(question).getByRole("button", { name: "Garder" })).toHaveFocus();
    expect(subject().value).toBe("Centre technique des Rives – Devis ABC-DEV-2612-123_V2 – Réseau incendie – urgent");
    expect(panel.getByLabelText<HTMLSelectElement>("Modèle").value).toBe("quote");

    await user.click(within(question).getByRole("button", { name: "Garder" }));
    expect(panel.queryByTestId("client-mail-replace")).not.toBeInTheDocument();
    expect(subject()).toHaveFocus();
    expect(subject().value).toContain("– urgent");
    expect(body().value).toBe(QUOTE_BODY);

    await user.selectOptions(panel.getByLabelText("Modèle"), "preliminary");
    await user.click(within(panel.getByTestId("client-mail-replace")).getByRole("button", { name: "Remplacer" }));
    expect(panel.getByLabelText<HTMLSelectElement>("Modèle").value).toBe("preliminary");
    expect(subject().value).toBe("Centre technique des Rives – Préchiffrage ABC-DEV-2612-123_V2 – Réseau incendie");
  });

  it("restores the proposed text only after a yes (3)", async () => {
    answer(QUOTE);
    const { user, panel } = await open();
    await user.type(body(), "\n\nPS : à jeudi.");

    await user.click(panel.getByRole("button", { name: "Rétablir le texte proposé" }));
    expect(body().value).toBe(`${QUOTE_BODY}\n\nPS : à jeudi.`);
    await user.click(within(panel.getByTestId("client-mail-replace")).getByRole("button", { name: "Remplacer" }));
    expect(body().value).toBe(QUOTE_BODY);
    expect(panel.queryByRole("button", { name: "Rétablir le texte proposé" })).not.toBeInTheDocument();
  });

  it("greets with « Bonjour, » and names what is missing, with a link where the member can fill it (4)", async () => {
    answer({
      ...QUOTE, contact: null,
      affaire: { ...QUOTE.affaire, estimateReference: null, workSubject: null },
      issuer: { ...QUOTE.issuer, phone: null },
    });
    const { panel } = await open();

    expect(body().value.startsWith("Bonjour,\n\n")).toBe(true);
    expect(`${subject().value}\n${body().value}`).not.toMatch(/[{}[\]]/);
    expect(panel.getByRole("link", { name: "Choisir un interlocuteur" })).toHaveAttribute("href", `/dashboard/affaires/${QUOTE.affaire.id}`);
    const missing = panel.getByTestId("client-mail-missing");
    expect(missing).toHaveTextContent("Non renseigné : Interlocuteur · Lot de l’affaire · Numéro de devis · Votre téléphone");
    expect(within(missing).getByRole("link", { name: "Interlocuteur" })).toHaveAttribute("href", `/dashboard/affaires/${QUOTE.affaire.id}`);
    expect(within(missing).getByRole("link", { name: "Votre téléphone" })).toHaveAttribute("href", "/dashboard/profile");
    // The nomenclature is the admins': no link for a member who is not one.
    expect(within(missing).queryByRole("link", { name: "Numéro de devis" })).not.toBeInTheDocument();
  });

  it("names the PDF to attach by hand, and offers the draft's whatever its state (5)", async () => {
    answer(QUOTE);
    const first = await open();
    const pdf = first.panel.getByTestId("client-mail-pdf");
    expect(first.panel.getByText("PDF à joindre vous-même")).toBeInTheDocument();
    // Written at each download, at the version's current content: nothing to say of a stored copy.
    expect(pdf).toHaveTextContent(/^ABC-DEV-2612-123_V2\.pdfTélécharger$/);
    expect(within(pdf).getByRole("link", { name: "Télécharger" }))
      .toHaveAttribute("href", `/dashboard/estimates/${VERSION}/print/pdf?revision=7&download=1`);
    first.unmount();

    answer({ ...QUOTE, pdf: { ...QUOTE.pdf, state: "stale" } });
    const stale = await open();
    expect(within(stale.panel.getByTestId("client-mail-pdf")).getByRole("link", { name: "Télécharger" })).toBeInTheDocument();
  });

  it("names the version once: its number says it from the second one on", async () => {
    answer(QUOTE);
    const second = await open();
    expect(second.panel.getByTestId("client-mail-version")).toHaveTextContent(/^ABC-DEV-2612-123_V2$/);
    second.unmount();

    answer({ ...QUOTE, version: { ...QUOTE.version, number: 1 }, affaire: { ...QUOTE.affaire, estimateReference: "ABC-DEV-2612-123" } });
    const first = await open();
    expect(first.panel.getByTestId("client-mail-version")).toHaveTextContent(/^V1 · ABC-DEV-2612-123$/);
    first.unmount();

    answer({ ...QUOTE, affaire: { ...QUOTE.affaire, estimateReference: null } });
    expect((await open()).panel.getByTestId("client-mail-version")).toHaveTextContent(/^V2$/);
  });

  it("offers to add the e-mail of an interlocutor who has none, on the affaire", async () => {
    answer({ ...QUOTE, contact: { ...QUOTE.contact!, email: null } });
    const { panel } = await open();
    expect(within(panel.getByTestId("client-mail-contact")).getByRole("link", { name: "Ajouter son e-mail" }))
      .toHaveAttribute("href", `/dashboard/affaires/${QUOTE.affaire.id}`);
  });

  it("offers no download for an issued version whose PDF is not found (5)", async () => {
    answer({ ...QUOTE, version: { ...QUOTE.version, status: "sent" }, pdf: { ...QUOTE.pdf, state: "missing" } });
    const missing = await open();
    const pdf = missing.panel.getByTestId("client-mail-pdf");
    expect(pdf).toHaveTextContent("Indisponible");
    expect(within(pdf).queryByRole("link")).not.toBeInTheDocument();
    missing.unmount();

    answer({ ...QUOTE, version: { ...QUOTE.version, status: "sent" }, pdf: { ...QUOTE.pdf, state: "ready" } });
    const issued = await open();
    expect(issued.panel.getByTestId("client-mail-pdf")).toHaveTextContent("Émis");
    expect(within(issued.panel.getByTestId("client-mail-pdf")).getByRole("link", { name: "Télécharger" })).toBeInTheDocument();
  });

  it("says why the mail could not be prepared and reads again on « Réessayer »", async () => {
    actions.read.mockResolvedValueOnce({ ok: false, message: "Version de chiffrage introuvable." });
    const user = userEvent.setup();
    render(<PrepareClientMailSheet versionId={VERSION} open onOpenChange={() => undefined} />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Version de chiffrage introuvable.");

    answer(QUOTE);
    await user.click(screen.getByRole("button", { name: "Réessayer" }));
    expect(await screen.findByLabelText("Objet")).toBeInTheDocument();
    expect(actions.read).toHaveBeenCalledTimes(2);
  });

  it("reads again at each opening and keeps a retouched text across a close (3)", async () => {
    answer(QUOTE);
    const user = userEvent.setup();
    const view = render(<PrepareClientMailSheet versionId={VERSION} open onOpenChange={() => undefined} />);
    await screen.findByLabelText("Objet");
    await user.type(subject(), " – urgent");

    view.rerender(<PrepareClientMailSheet versionId={VERSION} open={false} onOpenChange={() => undefined} />);
    answer({ ...QUOTE, contact: { ...QUOTE.contact!, name: "Jeanne Dupont", lastName: "Dupont" } });
    view.rerender(<PrepareClientMailSheet versionId={VERSION} open onOpenChange={() => undefined} />);

    await waitFor(() => expect(screen.getByTestId("client-mail-contact")).toHaveTextContent("Jeanne Dupont"));
    expect(actions.read).toHaveBeenCalledTimes(2);
    expect(subject().value).toContain("– urgent");
    // The untouched body follows the affaire as it is now.
    expect(body().value.startsWith("Bonjour Madame Dupont,")).toBe(true);
  });

  it("starts afresh for another version: no recipient or text of the previous one (6)", async () => {
    answer(QUOTE);
    const user = userEvent.setup();
    const view = render(<PrepareClientMailSheet versionId={VERSION} open onOpenChange={() => undefined} />);
    await screen.findByLabelText("Objet");
    await user.type(subject(), " – urgent");

    answer({
      ...QUOTE,
      version: { ...QUOTE.version, id: OTHER_VERSION, number: 1 },
      affaire: { ...QUOTE.affaire, name: "Halle des Quais", estimateReference: "ABC-DEV-2612-200" },
      contact: null,
    });
    view.rerender(<PrepareClientMailSheet versionId={OTHER_VERSION} open onOpenChange={() => undefined} />);

    await waitFor(() => expect(subject().value).toBe("Halle des Quais – Devis ABC-DEV-2612-200 – Réseau incendie"));
    expect(screen.getByTestId("client-mail-panel")).not.toHaveTextContent("Jeanne Martin");
    expect(screen.getByTestId("client-mail-panel")).not.toHaveTextContent("urgent");
    expect(body().value.startsWith("Bonjour,\n\n")).toBe(true);
    expect(actions.read).toHaveBeenLastCalledWith({ versionId: OTHER_VERSION });
  });

  it("calls nothing but the read, whatever is opened, retouched, copied or closed (7)", async () => {
    answer(QUOTE);
    const fetched = vi.spyOn(globalThis, "fetch");
    const onOpenChange = vi.fn();
    const user = userEvent.setup();
    render(<PrepareClientMailSheet versionId={VERSION} open onOpenChange={onOpenChange} />);
    await screen.findByLabelText("Objet");

    await user.type(body(), " Merci.");
    await user.click(screen.getByRole("button", { name: "Copier l’objet" }));
    await user.click(screen.getByRole("button", { name: "Copier le message" }));
    await user.keyboard("{Escape}");

    await waitFor(() => expect(onOpenChange).toHaveBeenCalled());
    expect(onOpenChange.mock.calls[0]?.[0]).toBe(false);
    expect(actions.read).toHaveBeenCalledTimes(1);
    expect(fetched).not.toHaveBeenCalled();
  });
});
