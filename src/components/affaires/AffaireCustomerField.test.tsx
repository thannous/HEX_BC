import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Customer, CustomerContact } from "@/lib/customers/contracts";

const actions = vi.hoisted(() => ({
  search: vi.fn(),
  get: vi.fn(),
  create: vi.fn(),
  rename: vi.fn(),
  saveContact: vi.fn(),
  removeContact: vi.fn(),
  update: vi.fn(),
}));

vi.mock("@/app/dashboard/affaires/_actions/customers", () => ({
  searchCustomersAction: actions.search,
  getCustomerAction: actions.get,
  createCustomerAction: actions.create,
  renameCustomerAction: actions.rename,
  saveCustomerContactAction: actions.saveContact,
  removeCustomerContactAction: actions.removeContact,
}));
vi.mock("@/app/dashboard/affaires/_actions/project", () => ({ updateAffaireProjectMetadataAction: actions.update }));
vi.mock("@/components/feedback/toast-provider", () => ({ useToast: () => ({ success: vi.fn(), error: vi.fn() }) }));

import { AffaireHubHeader } from "@/components/affaires/AffaireHubHeader";
import { AffairePersistedProjectDetails } from "@/components/affaires/AffairePersistedProjectDetails";
import { AffaireProjectDetailsCard, type AffaireProjectDetailsValues } from "@/components/affaires/AffaireProjectDetailsCard";

// Fictional fiches only.
const FICHE_ID = "00000000-0000-4000-8000-0000000000a1";
const OTHER_ID = "00000000-0000-4000-8000-0000000000b1";
const LEA: CustomerContact = {
  id: "00000000-0000-4000-8000-0000000000c1", customerId: FICHE_ID, lastName: "Fictive", firstName: "Léa",
  jobTitle: "Conductrice de travaux", phone: "01 00 00 00 01", email: "lea.fictive@example.test", position: 0,
};
const MARC: CustomerContact = {
  id: "00000000-0000-4000-8000-0000000000c2", customerId: FICHE_ID, lastName: "Fictif", firstName: "Marc",
  jobTitle: null, phone: null, email: "marc.fictif@example.test", position: 1,
};
const ATELIERS: Customer = { id: FICHE_ID, name: "Ateliers Fictifs", contacts: [LEA, MARC] };
const DURAND: Customer = { id: OTHER_ID, name: "Durand Fictif SA", contacts: [] };

const BASE: AffaireProjectDetailsValues = {
  projectName: "Résidence fictive", clientName: "", reference: "", siteAddress: "",
  customerId: null, customerContactId: null, customerContact: null,
};

function ok<T>(value: T) {
  return Promise.resolve({ ok: true as const, value });
}

/** What the server answers to a save: the affaire as the form sent it, the fiche's name as its client. */
function savedAs(input: { clientName?: string | null; customerId?: string | null; customerContactId?: string | null }, fiches: Customer[]) {
  const fiche = fiches.find((entry) => entry.id === input.customerId) ?? null;
  const contact = fiche?.contacts.find((entry) => entry.id === input.customerContactId) ?? null;
  return {
    id: "project-1", projectName: "Résidence fictive", clientName: fiche ? fiche.name : input.clientName ?? null,
    siteAddress: null, reference: null, siteContacts: [],
    customerId: fiche?.id ?? null, customerContactId: contact?.id ?? null, customer: fiche ? { id: fiche.id, name: fiche.name } : null,
    customerContact: contact ? { id: contact.id, firstName: contact.firstName, lastName: contact.lastName, jobTitle: contact.jobTitle,
      phone: contact.phone, email: contact.email } : null,
  };
}

function renderFiche(values: Partial<AffaireProjectDetailsValues> = {}) {
  return render(<AffairePersistedProjectDetails projectId="project-1" initialValues={{ ...BASE, ...values }} />);
}

async function openForm(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: "Modifier la fiche" }));
  return screen.getByRole("combobox", { name: "Client" });
}

/** The value read in the view mode's fact `label`. */
function fact(label: string) {
  const term = screen.queryByText(label, { selector: "dt" });
  return term ? term.nextElementSibling?.textContent ?? "" : null;
}

describe("the client of an affaire's fiche", () => {
  let fiches: Customer[];

  beforeEach(() => {
    vi.clearAllMocks();
    fiches = [structuredClone(ATELIERS), structuredClone(DURAND)];
    actions.search.mockImplementation(({ query }: { query: string }) => ok(fiches.filter((fiche) =>
      fiche.name.replace(/\s+/g, "").toLowerCase().includes(query.replace(/\s+/g, "").toLowerCase()))));
    actions.get.mockImplementation(({ customerId }: { customerId: string }) => ok(fiches.find((fiche) => fiche.id === customerId)!));
    actions.update.mockImplementation((input: Parameters<typeof savedAs>[0]) => ok(savedAs(input, fiches)));
  });

  it("picks a fiche found by its name, then the interlocutor of the offers, both saved with the affaire", async () => {
    const user = userEvent.setup();
    renderFiche();
    const client = await openForm(user);

    await user.type(client, "atel");
    await user.click(await screen.findByRole("option", { name: "Ateliers Fictifs" }));
    const contact = screen.getByRole("combobox", { name: "Interlocuteur du devis" });
    expect(within(contact).getAllByRole("option").map((option) => option.textContent))
      .toEqual(["Aucun", "Léa Fictive — Conductrice de travaux", "Marc Fictif"]);
    expect(contact).toHaveValue("");

    await user.selectOptions(contact, "Léa Fictive — Conductrice de travaux");
    expect(screen.getByText("01 00 00 00 01 · lea.fictive@example.test")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Enregistrer" }));

    await waitFor(() => expect(actions.update).toHaveBeenCalledWith(expect.objectContaining({
      clientName: "Ateliers Fictifs", customerId: FICHE_ID, customerContactId: LEA.id,
    })));
    expect(await screen.findByRole("button", { name: "Modifier la fiche" })).toBeVisible();
    expect(fact("Client")).toBe("Ateliers Fictifs");
    expect(fact("Interlocuteur du devis")).toBe("Léa Fictive — Conductrice de travaux\n01 00 00 00 01 · lea.fictive@example.test");
  });

  it("creates the fiche of a name no fiche bears and chooses it, without an interlocutor", async () => {
    const user = userEvent.setup();
    const created: Customer = { id: "00000000-0000-4000-8000-0000000000d1", name: "Nouveau Client Fictif", contacts: [] };
    actions.create.mockImplementation(({ name }: { name: string }) => {
      fiches.push({ ...created, name });
      return ok({ ...created, name });
    });
    renderFiche();
    const client = await openForm(user);

    await user.type(client, "Nouveau Client Fictif");
    await user.click(await screen.findByRole("option", { name: "Créer la fiche « Nouveau Client Fictif »" }));

    expect(actions.create).toHaveBeenCalledWith({ name: "Nouveau Client Fictif" });
    await waitFor(() => expect(client).toHaveValue("Nouveau Client Fictif"));
    expect(screen.getByRole("combobox", { name: "Interlocuteur du devis" })).toHaveValue("");
    expect(screen.getByText("Ajoutez ses interlocuteurs depuis « Fiche client ».")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Enregistrer" }));

    await waitFor(() => expect(actions.update).toHaveBeenCalledWith(expect.objectContaining({
      customerId: created.id, customerContactId: null,
    })));
  });

  it("says why a fiche could not be created and keeps the name typed", async () => {
    const user = userEvent.setup();
    actions.create.mockReturnValue(Promise.resolve({ ok: false, message: "Une fiche client porte déjà ce nom." }));
    renderFiche();
    const client = await openForm(user);

    await user.type(client, "Client Fictif Lointain");
    await user.click(await screen.findByRole("option", { name: "Créer la fiche « Client Fictif Lointain »" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Une fiche client porte déjà ce nom.");
    expect(client).toHaveValue("Client Fictif Lointain");
  });

  it("clears the fiche: the affaire has no fiche and no client any more", async () => {
    const user = userEvent.setup();
    renderFiche({ clientName: "Ateliers Fictifs", customerId: FICHE_ID, customerContactId: LEA.id,
      customerContact: { id: LEA.id, firstName: "Léa", lastName: "Fictive", jobTitle: "Conductrice de travaux", phone: LEA.phone, email: LEA.email } });
    const client = await openForm(user);
    expect(client).toHaveValue("Ateliers Fictifs");

    await user.clear(client);
    await user.tab();
    expect(screen.queryByRole("combobox", { name: "Interlocuteur du devis" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Enregistrer" }));

    await waitFor(() => expect(actions.update).toHaveBeenCalledWith(expect.objectContaining({ clientName: null, customerId: null })));
    expect(actions.update.mock.calls[0]?.[0]).not.toHaveProperty("customerContactId");
    expect(await screen.findByRole("button", { name: "Modifier la fiche" })).toBeVisible();
    expect(fact("Client")).toBe("Non renseigné");
    expect(fact("Interlocuteur du devis")).toBeNull();
  });

  it("says in French why the save was refused, and keeps the form open", async () => {
    const user = userEvent.setup();
    actions.update.mockReturnValue(Promise.resolve({ ok: false, message: "Cet interlocuteur n'appartient pas à cette fiche client." }));
    renderFiche({ clientName: "Ateliers Fictifs", customerId: FICHE_ID });
    await openForm(user);

    await user.click(screen.getByRole("button", { name: "Enregistrer" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Cet interlocuteur n'appartient pas à cette fiche client.");
    expect(screen.getByRole("combobox", { name: "Client" })).toBeVisible();
  });

  it("keeps the name of an affaire saved without a fiche untouched, and offers its fiche or its creation", async () => {
    const user = userEvent.setup();
    renderFiche({ clientName: "Durand Fictif" });
    const client = await openForm(user);

    expect(client).toHaveValue("Durand Fictif");
    expect(screen.getByText("« Durand Fictif » n’a pas encore de fiche client : ouvrez la liste pour choisir sa fiche ou la créer.")).toBeVisible();
    await waitFor(() => expect(actions.search).toHaveBeenCalledWith({ query: "Durand Fictif" }));
    await user.click(screen.getByRole("button", { name: "Afficher les suggestions" }));
    expect((await screen.findAllByRole("option")).map((option) => option.textContent))
      .toEqual(["Durand Fictif SA", "Créer la fiche « Durand Fictif »"]);
    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("button", { name: "Enregistrer" }));

    await waitFor(() => expect(actions.update).toHaveBeenCalledWith(expect.objectContaining({ clientName: "Durand Fictif", customerId: null })));
    expect(actions.create).not.toHaveBeenCalled();
    expect(await screen.findByRole("button", { name: "Modifier la fiche" })).toBeVisible();
    expect(fact("Client")).toBe("Durand Fictif");
    expect(fact("Interlocuteur du devis")).toBeNull();
  });

  it("adds an interlocutor through « Fiche client », which becomes the choice, then removes it", async () => {
    const user = userEvent.setup();
    fiches[1] = { ...DURAND, contacts: [] };
    const added: CustomerContact = { id: "00000000-0000-4000-8000-0000000000e1", customerId: OTHER_ID, lastName: "Fictive",
      firstName: "Inès", jobTitle: "Acheteuse", phone: "01 00 00 00 03", email: "ines.fictive@example.test", position: 0 };
    actions.saveContact.mockImplementation(() => {
      fiches[1] = { ...fiches[1], contacts: [added] };
      return ok(fiches[1]);
    });
    actions.removeContact.mockImplementation(() => {
      fiches[1] = { ...fiches[1], contacts: [] };
      return ok(fiches[1]);
    });
    renderFiche({ clientName: "Durand Fictif SA", customerId: OTHER_ID });
    await openForm(user);

    await user.click(screen.getByRole("button", { name: "Fiche client" }));
    const dialog = await screen.findByRole("dialog", { name: "Fiche client « Durand Fictif SA »" });
    expect(within(dialog).getAllByText(/partagée par toutes les affaires qui y sont liées/)).toHaveLength(1);
    expect(within(dialog).getByText(/Un devis déjà émis garde l’interlocuteur de son émission/)).toBeVisible();

    await user.click(within(dialog).getByRole("button", { name: "Ajouter un interlocuteur" }));
    const form = within(dialog).getByRole("form", { name: "Nouvel interlocuteur" });
    await user.type(within(form).getByLabelText("E-mail"), "sans-arobase");
    await user.click(within(form).getByRole("button", { name: "Enregistrer l’interlocuteur" }));
    expect(within(form).getByText("Le nom de l'interlocuteur est requis.")).toBeVisible();
    expect(within(form).getByText("Adresse e-mail invalide.")).toBeVisible();
    expect(actions.saveContact).not.toHaveBeenCalled();

    await user.type(within(form).getByLabelText(/^Nom/), "Fictive");
    await user.type(within(form).getByLabelText("Prénom"), "Inès");
    await user.type(within(form).getByLabelText("Fonction"), "Acheteuse");
    await user.type(within(form).getByLabelText("Téléphone"), "01 00 00 00 03");
    await user.clear(within(form).getByLabelText("E-mail"));
    await user.type(within(form).getByLabelText("E-mail"), "ines.fictive@example.test");
    await user.click(within(form).getByRole("button", { name: "Enregistrer l’interlocuteur" }));

    expect(actions.saveContact).toHaveBeenCalledWith({ customerId: OTHER_ID, lastName: "Fictive", firstName: "Inès",
      jobTitle: "Acheteuse", phone: "01 00 00 00 03", email: "ines.fictive@example.test" });
    expect(await within(dialog).findByText("Inès Fictive — Acheteuse")).toBeVisible();
    await user.click(within(dialog).getByRole("button", { name: "Terminer" }));

    const contact = screen.getByRole("combobox", { name: "Interlocuteur du devis" });
    await waitFor(() => expect(contact).toHaveValue(added.id));
    expect(screen.getByText("01 00 00 00 03 · ines.fictive@example.test")).toBeVisible();

    await user.click(screen.getByRole("button", { name: "Fiche client" }));
    const again = await screen.findByRole("dialog", { name: "Fiche client « Durand Fictif SA »" });
    await user.click(within(again).getByRole("button", { name: "Retirer Inès Fictive" }));
    await user.click(within(within(again).getByRole("group", { name: "Retirer Inès Fictive" })).getByRole("button", { name: "Retirer Inès Fictive" }));
    expect(actions.removeContact).toHaveBeenCalledWith({ contactId: added.id });
    expect(await within(again).findByText("Aucun interlocuteur sur cette fiche.")).toBeVisible();
    await user.click(within(again).getByRole("button", { name: "Terminer" }));

    expect(screen.getByRole("combobox", { name: "Interlocuteur du devis" })).toHaveValue("");
    await user.click(screen.getByRole("button", { name: "Enregistrer" }));
    await waitFor(() => expect(actions.update).toHaveBeenCalledWith(expect.objectContaining({ customerId: OTHER_ID, customerContactId: null })));
  });

  it("renames the fiche from its dialog: the form takes the new name", async () => {
    const user = userEvent.setup();
    actions.rename.mockImplementation(({ name }: { name: string }) => {
      fiches[0] = { ...fiches[0], name };
      return ok(fiches[0]);
    });
    renderFiche({ clientName: "Ateliers Fictifs", customerId: FICHE_ID });
    expect(await openForm(user)).toHaveValue("Ateliers Fictifs");

    await user.click(screen.getByRole("button", { name: "Fiche client" }));
    const dialog = await screen.findByRole("dialog");
    const name = within(dialog).getByRole("textbox", { name: "Nom du client" });
    await user.clear(name);
    await user.type(name, "Ateliers Fictifs Réunis");
    await user.click(within(dialog).getByRole("button", { name: "Renommer" }));

    expect(actions.rename).toHaveBeenCalledWith({ customerId: FICHE_ID, name: "Ateliers Fictifs Réunis" });
    expect(await within(dialog).findByText("Fiche renommée « Ateliers Fictifs Réunis ».")).toBeVisible();
    await user.click(within(dialog).getByRole("button", { name: "Terminer" }));
    await waitFor(() => expect(screen.getByRole("combobox", { name: "Client" })).toHaveValue("Ateliers Fictifs Réunis"));
  });
});

describe("the fiche read, and at the creation of an affaire", () => {
  const view = (values: Partial<AffaireProjectDetailsValues>) =>
    render(<AffaireProjectDetailsCard mode="view" values={{ ...BASE, ...values }} />);

  it("names the interlocutor of a linked affaire, with how to reach them, or says there is none", () => {
    const { unmount } = view({ clientName: "Ateliers Fictifs", customerId: FICHE_ID, customerContactId: MARC.id,
      customerContact: { id: MARC.id, firstName: "Marc", lastName: "Fictif", jobTitle: null, phone: null, email: MARC.email } });
    expect(fact("Client")).toBe("Ateliers Fictifs");
    expect(fact("Interlocuteur du devis")).toBe("Marc Fictif\nmarc.fictif@example.test");
    unmount();

    view({ clientName: "Ateliers Fictifs", customerId: FICHE_ID });
    expect(fact("Interlocuteur du devis")).toBe("Aucun");
  });

  it("says the interlocutor of the offers under the affaire's heading", () => {
    const heading = (interlocutor: string | null) => render(<AffaireHubHeader projectId="project-1"
      values={{ ...BASE, clientName: "Ateliers Fictifs" }} stage={undefined} currentVersion={{ versionNumber: 1, status: "draft" }}
      readOnlyReview editing={false} onEditingChange={() => undefined} editPortalTarget={null} interlocutor={interlocutor} />);
    const { unmount } = heading("Léa Fictive");
    expect(screen.getByText("À l’attention de Léa Fictive")).toBeVisible();
    unmount();

    heading(null);
    expect(screen.queryByText(/À l’attention de/)).toBeNull();
  });

  it("keeps a free « Client » text where no fiche can be picked", async () => {
    const user = userEvent.setup();
    const onClientNameChange = vi.fn();
    render(<AffaireProjectDetailsCard mode="edit" values={{ projectName: "", clientName: "", reference: "" }}
      onClientNameChange={onClientNameChange} />);

    await user.type(screen.getByRole("textbox", { name: "Client" }), "C");

    expect(onClientNameChange).toHaveBeenCalledWith("C");
    expect(screen.queryByRole("combobox", { name: "Client" })).toBeNull();
    expect(actions.search).not.toHaveBeenCalled();
  });
});
