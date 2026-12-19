import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { ClientMailTemplates } from "@/lib/client-mail/contracts";
import { STANDARD_CLIENT_MAIL, STANDARD_CLIENT_MAIL_SIGNATURE } from "@/lib/client-mail/template";

const actions = vi.hoisted(() => ({
  read: vi.fn(), savePersonal: vi.fn(), resetPersonal: vi.fn(), saveCompany: vi.fn(), resetCompany: vi.fn(),
}));
vi.mock("@/app/dashboard/_actions/client-mail", () => ({
  readClientMailTemplatesAction: actions.read,
  savePersonalClientMailTemplatesAction: actions.savePersonal,
  resetPersonalClientMailTemplatesAction: actions.resetPersonal,
  saveCompanyClientMailTemplatesAction: actions.saveCompany,
  resetCompanyClientMailTemplatesAction: actions.resetCompany,
}));

import { ClientMailTemplateSettings, CompanyClientMailTemplateSettings } from "./ClientMailTemplateSettings";

/**
 * Failure modes (TI-859, « Mon profil » and the administration). Every text is invented:
 *  1. the profile starts from another text than the one in force (the member's, else the company's, else the
 *     standard), or does not say which level a text follows;
 *  2. saving the editor unchanged freezes a copy of the company's texts in the member's profile;
 *  3. « Revenir aux modèles de l'entreprise » leaves the member's texts on screen;
 *  4. a field is inserted elsewhere than at the cursor, {signature} outside the body, or the preview does not follow;
 *  5. an unknown field can be saved; a refusal of the save is silent;
 *  6. the company section writes the member's templates or sends a signature, or the member's the company's;
 *  7. a read error is replaced by the standard texts without a word; where the tables are not installed, a save that
 *     can only fail is offered.
 */

const COMPANY = { preliminary_subject: null, preliminary_body: null, quote_subject: "Société – {affaire}", quote_body: null };
const OWN = { preliminary_subject: null, preliminary_body: null, quote_subject: null, quote_body: "Bonjour,\n\nMon devis.\n\n{signature}", signature: "Camille D.\n{entreprise}" };

const TENANT = "10000000-0000-4000-8000-000000000001";

function answer(templates: Partial<ClientMailTemplates>) {
  actions.read.mockResolvedValue({ ok: true, value: { tenant_id: TENANT, personal: null, company: null, can_edit_company: false, available: true, ...templates } });
}

/** Opens « Insérer un champ » and answers one of its entries. */
async function fieldEntry(user: ReturnType<typeof userEvent.setup>, name: string) {
  await user.click(screen.getByRole("button", { name: "Insérer un champ" }));
  return screen.findByRole("menuitem", { name });
}

async function openProfile() {
  const user = userEvent.setup();
  render(<ClientMailTemplateSettings />);
  await screen.findByLabelText("Objet");
  return user;
}

const field = <T extends HTMLElement = HTMLInputElement>(label: string) => screen.getByLabelText<T>(label);
const tab = (name: string) => screen.getByRole("tab", { name });

beforeEach(() => {
  vi.clearAllMocks();
});

describe("ClientMailTemplateSettings (Mon profil)", () => {
  it("starts from the texts in force and says which level each follows (1)", async () => {
    answer({ personal: OWN, company: COMPANY });
    const user = await openProfile();

    expect(screen.getByRole("heading", { name: "Mail client des devis" })).toBeInTheDocument();
    expect(field("Objet").value).toBe(STANDARD_CLIENT_MAIL.preliminary.subject);
    expect(field<HTMLTextAreaElement>("Signature").value).toBe("Camille D.\n{entreprise}");

    await user.click(tab("Devis"));
    expect(field("Objet").value).toBe("Société – {affaire}");
    expect(field<HTMLTextAreaElement>("Message").value).toBe(OWN.quote_body);
    expect(screen.getByText("De l’entreprise")).toBeInTheDocument();
    expect(screen.getAllByText("Personnalisé")).toHaveLength(2);
    expect(screen.getByTestId("client-mail-preview-subject")).toHaveTextContent("Société – Centre technique des Rives");
    expect(screen.getByTestId("client-mail-preview-body").textContent).toBe("Bonjour,\n\nMon devis.\n\nCamille D.\nTuyauterie des Rives");
  });

  it("saves only what differs from the company's and the standard texts (2)", async () => {
    answer({ company: COMPANY });
    actions.savePersonal.mockImplementation(async (record) => ({ ok: true, value: { personal: record } }));
    const user = await openProfile();

    expect(screen.getByRole("button", { name: "Enregistrer les modèles" })).toBeDisabled();
    expect(screen.queryByRole("button", { name: "Revenir aux modèles de l’entreprise" })).not.toBeInTheDocument();

    await user.click(tab("Devis"));
    await user.type(field("Objet"), " (suite)");
    await user.click(screen.getByRole("button", { name: "Enregistrer les modèles" }));

    await screen.findByText("Modèles enregistrés.");
    // The save names the company the screen read, so a tab left on another one writes nothing there.
    expect(actions.savePersonal).toHaveBeenCalledWith(TENANT, {
      preliminary_subject: null, preliminary_body: null, quote_subject: "Société – {affaire} (suite)", quote_body: null, signature: null,
    });
    expect(actions.saveCompany).not.toHaveBeenCalled();
    expect(await screen.findByRole("button", { name: "Revenir aux modèles de l’entreprise" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Enregistrer les modèles" })).toBeDisabled();
  });

  it("goes back to one text of the level above with its own button (1)", async () => {
    answer({ personal: OWN, company: COMPANY });
    const user = await openProfile();
    await user.click(tab("Devis"));

    await user.click(screen.getByRole("button", { name: "Message : revenir au texte standard" }));
    expect(field<HTMLTextAreaElement>("Message").value).toBe(STANDARD_CLIENT_MAIL.quote.body);
    expect(screen.getByRole("button", { name: "Enregistrer les modèles" })).toBeEnabled();
  });

  it("goes back to the company's templates: the member's texts leave the screen (3)", async () => {
    answer({ personal: OWN, company: COMPANY });
    actions.resetPersonal.mockResolvedValue({ ok: true, value: { personal: null } });
    const user = await openProfile();

    await user.click(screen.getByRole("button", { name: "Revenir aux modèles de l’entreprise" }));
    await screen.findByText("Textes rétablis.");
    expect(field<HTMLTextAreaElement>("Signature").value).toBe(STANDARD_CLIENT_MAIL_SIGNATURE);
    await user.click(tab("Devis"));
    expect(field<HTMLTextAreaElement>("Message").value).toBe(STANDARD_CLIENT_MAIL.quote.body);
    expect(field("Objet").value).toBe("Société – {affaire}");
    expect(screen.queryByRole("button", { name: "Revenir aux modèles de l’entreprise" })).not.toBeInTheDocument();
  });

  it("inserts a field where the cursor was, and the preview follows (4)", async () => {
    answer({});
    const user = await openProfile();
    const subject = field("Objet");
    await user.clear(subject);
    await user.type(subject, "Offre  pour vous");
    subject.setSelectionRange(6, 6);

    await user.click(await fieldEntry(user, "Numéro de devis"));
    expect(subject.value).toBe("Offre {numéro de devis} pour vous");
    await waitFor(() => expect(subject).toHaveFocus());
    expect(subject.selectionStart).toBe(23);
    expect(screen.getByTestId("client-mail-preview-subject")).toHaveTextContent("Offre ABC-DEV-2612-123 pour vous");
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });

  it("offers {signature} in the body only (4)", async () => {
    answer({});
    const user = await openProfile();
    const offered = async (target: string, name: string) => {
      await user.click(field(target));
      const entry = await fieldEntry(user, name);
      const disabled = entry.getAttribute("aria-disabled") === "true";
      await user.keyboard("{Escape}");
      await waitFor(() => expect(screen.queryByRole("menu")).not.toBeInTheDocument());
      return !disabled;
    };

    expect(await offered("Objet", "Signature")).toBe(false);
    expect(await offered("Message", "Signature")).toBe(true);
    expect(await offered("Signature", "Signature")).toBe(false);
    expect(await offered("Signature", "Nom de l’émetteur")).toBe(true);
  });

  it("refuses an unknown field before saving, and says a refusal of the save (5)", async () => {
    answer({});
    actions.savePersonal.mockResolvedValue({ ok: false, message: "Session expirée. Reconnectez-vous." });
    const user = await openProfile();

    await user.type(field("Objet"), " {{marge}");
    expect(screen.getByRole("list", { name: "À corriger avant d’enregistrer" }))
      .toHaveTextContent("Préchiffrage · L’objet contient un champ inconnu : {marge}.");
    expect(screen.getByRole("button", { name: "Enregistrer les modèles" })).toBeDisabled();

    await user.clear(field("Objet"));
    await user.type(field("Objet"), "Estimation {{affaire}");
    await user.click(screen.getByRole("button", { name: "Enregistrer les modèles" }));
    expect(await screen.findByText("Session expirée. Reconnectez-vous.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Enregistrer les modèles" })).toBeEnabled();
  });

  it("says a read error, and offers no save where the templates are not installed (7)", async () => {
    actions.read.mockResolvedValueOnce({ ok: false, message: "Les modèles de mail n’ont pas pu être lus." });
    const user = userEvent.setup();
    const view = render(<ClientMailTemplateSettings />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Les modèles de mail n’ont pas pu être lus.");
    expect(screen.queryByLabelText("Objet")).not.toBeInTheDocument();
    answer({});
    await user.click(screen.getByRole("button", { name: "Réessayer" }));
    expect(await screen.findByLabelText("Objet")).toBeInTheDocument();
    view.unmount();

    answer({ available: false });
    await openProfile();
    expect(screen.getByText(/pas encore disponibles sur cette installation/)).toBeInTheDocument();
    await userEvent.setup().type(field("Objet"), " x");
    expect(screen.getByRole("button", { name: "Enregistrer les modèles" })).toBeDisabled();
  });
});

describe("CompanyClientMailTemplateSettings (administration)", () => {
  it("edits the company's texts over the standard, without a signature, through the company actions only (6)", async () => {
    answer({ personal: OWN, company: COMPANY, can_edit_company: true });
    actions.saveCompany.mockImplementation(async (record) => ({ ok: true, value: { company: record } }));
    actions.resetCompany.mockResolvedValue({ ok: true, value: { company: null } });
    const user = userEvent.setup();
    render(<CompanyClientMailTemplateSettings />);
    await screen.findByLabelText("Objet");

    expect(screen.queryByLabelText("Signature")).not.toBeInTheDocument();
    await user.click(tab("Devis"));
    // The member's own body is not the company's.
    expect(field<HTMLTextAreaElement>("Message").value).toBe(STANDARD_CLIENT_MAIL.quote.body);
    expect(field("Objet").value).toBe("Société – {affaire}");

    await user.click(tab("Préchiffrage"));
    await user.clear(field("Objet"));
    await user.type(field("Objet"), "Estimation {{affaire}");
    await user.click(screen.getByRole("button", { name: "Enregistrer les modèles" }));
    await screen.findByText("Modèles enregistrés.");
    expect(actions.saveCompany).toHaveBeenCalledWith(TENANT, {
      preliminary_subject: "Estimation {affaire}", preliminary_body: null, quote_subject: "Société – {affaire}", quote_body: null,
    });

    await user.click(screen.getByRole("button", { name: "Rétablir les textes standard" }));
    await screen.findByText("Textes rétablis.");
    expect(field("Objet").value).toBe(STANDARD_CLIENT_MAIL.preliminary.subject);
    await waitFor(() => expect(screen.queryByRole("button", { name: "Rétablir les textes standard" })).not.toBeInTheDocument());
    expect(actions.savePersonal).not.toHaveBeenCalled();
    expect(actions.resetPersonal).not.toHaveBeenCalled();
  });
});
