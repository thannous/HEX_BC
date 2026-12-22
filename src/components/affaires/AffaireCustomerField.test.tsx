import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { CUSTOMER_SEARCH_LIMIT, type Customer, type CustomerContact } from "@/lib/customers/contracts";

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
  id: "00000000-0000-4000-8000-0000000000c1", customerId: FICHE_ID, civility: null, lastName: "Fictive", firstName: "Léa",
  jobTitle: "Conductrice de travaux", phone: "01 00 00 00 01", email: "lea.fictive@example.test", position: 0,
};
const MARC: CustomerContact = {
  id: "00000000-0000-4000-8000-0000000000c2", customerId: FICHE_ID, civility: null, lastName: "Fictif", firstName: "Marc",
  jobTitle: null, phone: null, email: "marc.fictif@example.test", position: 1,
};
const ATELIERS: Customer = { id: FICHE_ID, name: "Ateliers Fictifs", contacts: [LEA, MARC] };
const DURAND: Customer = { id: OTHER_ID, name: "Durand Fictif SA", contacts: [] };

const BASE: AffaireProjectDetailsValues = {
  projectName: "Résidence fictive", clientName: "", reference: "", siteAddress: "",
  customerId: null, customerContactId: null, customerContact: null,
};

const LINKED: Partial<AffaireProjectDetailsValues> = { clientName: "Ateliers Fictifs", customerId: FICHE_ID, customerContactId: LEA.id,
  customerContact: { id: LEA.id, firstName: "Léa", lastName: "Fictive", jobTitle: "Conductrice de travaux", phone: LEA.phone, email: LEA.email } };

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

/** « Terminer » waits for the save under way, which ends just after the fiche shows its answer. */
async function finish(user: ReturnType<typeof userEvent.setup>, dialog: HTMLElement) {
  const button = within(dialog).getByRole("button", { name: "Terminer" });
  await waitFor(() => expect(button).toBeEnabled());
  await user.click(button);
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

  it("keeps a newly added recipient selected with their contact details before saving", async () => {
    const user = userEvent.setup();
    const added = { ...MARC, customerId: OTHER_ID };
    actions.saveContact.mockResolvedValueOnce({ ok: true, value: {
      customer: { ...DURAND, contacts: [added] }, contactId: added.id,
    } });
    renderFiche();
    const client = await openForm(user);
    await user.type(client, "duran");
    await user.click(await screen.findByRole("option", { name: DURAND.name }));
    await user.click(screen.getByRole("button", { name: "Ajouter un destinataire" }));
    const form = within(screen.getByRole("form", { name: "Nouvel interlocuteur" }));
    await user.type(form.getByRole("textbox", { name: "Nom" }), "Fictif");
    await user.click(form.getByRole("button", { name: "Enregistrer l’interlocuteur" }));
    expect(screen.getByRole("combobox", { name: "Destinataire de l’offre" })).toHaveValue(added.id);
    expect(screen.getByText("marc.fictif@example.test")).toBeVisible();
  });

  it("picks a fiche found by its name, then the interlocutor of the offers, both saved with the affaire", async () => {
    const user = userEvent.setup();
    renderFiche();
    const client = await openForm(user);

    await user.type(client, "atel");
    await user.click(await screen.findByRole("option", { name: "Ateliers Fictifs" }));
    const contact = screen.getByRole("combobox", { name: "Destinataire de l’offre" });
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
    expect(fact("Destinataire de l’offre")).toBe("Léa Fictive — Conductrice de travaux\n01 00 00 00 01 · lea.fictive@example.test");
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
    expect(screen.getByRole("combobox", { name: "Destinataire de l’offre" })).toHaveValue("");
    expect(screen.getByRole("button", { name: "Ajouter un destinataire" })).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Enregistrer" }));

    await waitFor(() => expect(actions.update).toHaveBeenCalledWith(expect.objectContaining({
      customerId: created.id, customerContactId: null,
    })));
  });

  it("finds a fiche typed without its spaces, as the server does, offers no creation of it, and links it", async () => {
    const user = userEvent.setup();
    const pins: Customer = { id: "00000000-0000-4000-8000-0000000000e1", name: "SCI Les Pins", contacts: [] };
    fiches.push(pins);
    renderFiche();
    const client = await openForm(user);

    await user.type(client, "scilespins");
    await waitFor(() => expect(actions.search).toHaveBeenLastCalledWith({ query: "scilespins" }));
    const list = await screen.findByRole("listbox");
    await waitFor(() => expect(within(list).getAllByRole("option").map((option) => option.textContent)).toEqual(["SCI Les Pins"]));
    await user.click(within(list).getByRole("option", { name: "SCI Les Pins" }));

    expect(actions.create).not.toHaveBeenCalled();
    await waitFor(() => expect(client).toHaveValue("SCI Les Pins"));
    expect(screen.getByRole("combobox", { name: "Destinataire de l’offre" })).toHaveValue("");
    await user.click(screen.getByRole("button", { name: "Enregistrer" }));

    await waitFor(() => expect(actions.update).toHaveBeenCalledWith(expect.objectContaining({
      clientName: "SCI Les Pins", customerId: pins.id, customerContactId: null,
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
    expect(screen.queryByRole("combobox", { name: "Destinataire de l’offre" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Enregistrer" }));

    await waitFor(() => expect(actions.update).toHaveBeenCalledWith(expect.objectContaining({ clientName: null, customerId: null })));
    expect(actions.update.mock.calls[0]?.[0]).not.toHaveProperty("customerContactId");
    expect(await screen.findByRole("button", { name: "Modifier la fiche" })).toBeVisible();
    expect(fact("Client")).toBe("Non renseigné");
    expect(fact("Destinataire de l’offre")).toBeNull();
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
    expect(screen.getByRole("button", { name: "Créer ou lier la fiche client" })).toBeVisible();
    await waitFor(() => expect(actions.search).toHaveBeenCalledWith({ query: "Durand Fictif" }));
    await user.click(screen.getByRole("button", { name: "Afficher les suggestions" }));
    expect((await screen.findAllByRole("option")).map((option) => option.textContent))
      .toEqual(["Durand Fictif SA", "Créer la fiche « Durand Fictif »"]);
    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("button", { name: "Enregistrer" }));

    await waitFor(() => expect(actions.update).toHaveBeenCalledWith(expect.objectContaining({ clientName: "Durand Fictif" })));
    expect(actions.update.mock.calls[0]?.[0]).not.toHaveProperty("customerId");
    expect(actions.create).not.toHaveBeenCalled();
    expect(await screen.findByRole("button", { name: "Modifier la fiche" })).toBeVisible();
    expect(fact("Client")).toBe("Durand Fictif");
    expect(fact("Destinataire de l’offre")).toBeNull();
  });

  it("adds an interlocutor through « Fiche client », which becomes the choice, then removes it", async () => {
    const user = userEvent.setup();
    fiches[1] = { ...DURAND, contacts: [] };
    const added: CustomerContact = { id: "00000000-0000-4000-8000-0000000000e1", customerId: OTHER_ID, civility: null, lastName: "Fictive",
      firstName: "Inès", jobTitle: "Acheteuse", phone: "01 00 00 00 03", email: "ines.fictive@example.test", position: 0 };
    actions.saveContact.mockImplementation(() => {
      fiches[1] = { ...fiches[1], contacts: [added] };
      return ok({ customer: fiches[1], contactId: added.id });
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
    await user.selectOptions(within(form).getByLabelText("Civilité"), "Madame");
    await user.type(within(form).getByLabelText("Fonction"), "Acheteuse");
    await user.type(within(form).getByLabelText("Téléphone"), "01 00 00 00 03");
    await user.clear(within(form).getByLabelText("E-mail"));
    await user.type(within(form).getByLabelText("E-mail"), "ines.fictive@example.test");
    await user.click(within(form).getByRole("button", { name: "Enregistrer l’interlocuteur" }));

    expect(actions.saveContact).toHaveBeenCalledWith({ customerId: OTHER_ID, civility: "madame", lastName: "Fictive", firstName: "Inès",
      jobTitle: "Acheteuse", phone: "01 00 00 00 03", email: "ines.fictive@example.test" });
    expect(await within(dialog).findByText("Inès Fictive — Acheteuse")).toBeVisible();
    await finish(user, dialog);

    const contact = screen.getByRole("combobox", { name: "Destinataire de l’offre" });
    await waitFor(() => expect(contact).toHaveValue(added.id));
    expect(screen.getByText("01 00 00 00 03 · ines.fictive@example.test")).toBeVisible();

    await user.click(screen.getByRole("button", { name: "Fiche client" }));
    const again = await screen.findByRole("dialog", { name: "Fiche client « Durand Fictif SA »" });
    await user.click(within(again).getByRole("button", { name: "Retirer Inès Fictive" }));
    await user.click(within(within(again).getByRole("group", { name: "Retirer Inès Fictive" })).getByRole("button", { name: "Retirer Inès Fictive" }));
    expect(actions.removeContact).toHaveBeenCalledWith({ contactId: added.id });
    expect(await within(again).findByText("Aucun interlocuteur sur cette fiche.")).toBeVisible();
    await finish(user, again);

    expect(screen.getByRole("combobox", { name: "Destinataire de l’offre" })).toHaveValue("");
    await user.click(screen.getByRole("button", { name: "Enregistrer" }));
    // The fiche did not change in this edit, and the interlocutor is back to none: neither is sent, the link stays.
    await waitFor(() => expect(actions.update).toHaveBeenCalled());
    expect(actions.update.mock.calls[0]?.[0]).not.toHaveProperty("customerId");
    expect(actions.update.mock.calls[0]?.[0]).not.toHaveProperty("customerContactId");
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
    await finish(user, dialog);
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
    expect(fact("Destinataire de l’offre")).toBe("Marc Fictif\nmarc.fictif@example.test");
    unmount();

    view({ clientName: "Ateliers Fictifs", customerId: FICHE_ID });
    expect(fact("Destinataire de l’offre")).toBe("Aucun");
  });

  it("says the interlocutor of the offers under the affaire's heading", () => {
    const heading = (interlocutor: string | null) => render(<AffaireHubHeader projectId="project-1" section="estimate"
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

describe("what leaves the « Client » field unchanged", () => {
  let fiches: Customer[];

  beforeEach(() => {
    vi.clearAllMocks();
    fiches = [structuredClone(ATELIERS), structuredClone(DURAND)];
    actions.search.mockImplementation(() => ok(fiches));
    actions.get.mockImplementation(({ customerId }: { customerId: string }) => ok(fiches.find((fiche) => fiche.id === customerId)!));
    actions.update.mockImplementation((input: Parameters<typeof savedAs>[0]) => ok(savedAs(input, fiches)));
  });

  const contactField = () => screen.getByRole("combobox", { name: "Destinataire de l’offre" });

  it("keeps the fiche and its interlocutor when a text typed is dismissed with Escape", async () => {
    const user = userEvent.setup();
    renderFiche(LINKED);
    const client = await openForm(user);

    await user.type(client, "{Control>}a{/Control}Mar");
    await user.keyboard("{Escape}");

    expect(client).toHaveValue("Ateliers Fictifs");
    expect(contactField()).toHaveValue(LEA.id);
    await user.click(screen.getByRole("button", { name: "Enregistrer" }));
    await waitFor(() => expect(actions.update).toHaveBeenCalled());
    expect(actions.update.mock.calls[0]?.[0]).not.toHaveProperty("customerId");
    expect(actions.update.mock.calls[0]?.[0]).not.toHaveProperty("customerContactId");
  });

  it("keeps the fiche and its interlocutor when a text typed is left", async () => {
    const user = userEvent.setup();
    renderFiche(LINKED);
    const client = await openForm(user);

    await user.type(client, "{Control>}a{/Control}Mar");
    await user.click(screen.getByLabelText("Référence"));

    expect(client).toHaveValue("Ateliers Fictifs");
    expect(contactField()).toHaveValue(LEA.id);
  });

  it("brings the fiche back with its interlocutor when the field emptied is dismissed with Escape", async () => {
    const user = userEvent.setup();
    renderFiche(LINKED);
    const client = await openForm(user);

    await user.clear(client);
    expect(screen.queryByRole("combobox", { name: "Destinataire de l’offre" })).toBeNull();
    await user.type(client, "Mar");
    await user.keyboard("{Escape}");

    expect(client).toHaveValue("Ateliers Fictifs");
    expect(contactField()).toHaveValue(LEA.id);
  });

  it("keeps a name without fiche typed and left, and puts the former one back on Escape", async () => {
    const user = userEvent.setup();
    renderFiche({ clientName: "Durand Fictif" });
    const client = await openForm(user);

    await user.type(client, "{Control>}a{/Control}Martin Fictif");
    await user.keyboard("{Escape}");
    expect(client).toHaveValue("Durand Fictif");

    await user.type(client, "{Control>}a{/Control}Martin Fictif");
    await user.click(screen.getByLabelText("Référence"));
    expect(client).toHaveValue("Martin Fictif");
    expect(screen.queryByRole("combobox", { name: "Destinataire de l’offre" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Enregistrer" }));
    await waitFor(() => expect(actions.update).toHaveBeenCalledWith(expect.objectContaining({ clientName: "Martin Fictif" })));
    expect(actions.update.mock.calls[0]?.[0]).not.toHaveProperty("customerId");
  });

  it("sends the interlocutor alone when only it changed, and nothing of the link for an unrelated change", async () => {
    const user = userEvent.setup();
    renderFiche(LINKED);
    await openForm(user);
    await user.selectOptions(contactField(), "Marc Fictif");
    await user.click(screen.getByRole("button", { name: "Enregistrer" }));
    await waitFor(() => expect(actions.update).toHaveBeenCalledTimes(1));
    expect(actions.update.mock.calls[0]?.[0]).toMatchObject({ customerContactId: MARC.id });
    expect(actions.update.mock.calls[0]?.[0]).not.toHaveProperty("customerId");

    await openForm(user);
    await user.type(screen.getByLabelText("Référence"), "REF-FICTIVE");
    await user.click(screen.getByRole("button", { name: "Enregistrer" }));
    await waitFor(() => expect(actions.update).toHaveBeenCalledTimes(2));
    expect(actions.update.mock.calls[1]?.[0]).toMatchObject({ reference: "REF-FICTIVE" });
    expect(actions.update.mock.calls[1]?.[0]).not.toHaveProperty("customerId");
    expect(actions.update.mock.calls[1]?.[0]).not.toHaveProperty("customerContactId");
  });

  it("says a failed search, until a later one succeeds", async () => {
    const user = userEvent.setup();
    actions.search.mockReturnValueOnce(Promise.resolve({ ok: false, message: "La recherche des fiches clients a échoué. Réessayez." }));
    renderFiche();
    const client = await openForm(user);
    expect(await screen.findByRole("alert")).toHaveTextContent("La recherche des fiches clients a échoué. Réessayez.");

    await user.type(client, "Atel");
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect(client).not.toHaveAttribute("aria-invalid");
  });

  it("says a failed read of the fiche and keeps « Fiche client » closed until it is read", async () => {
    const user = userEvent.setup();
    actions.get.mockReturnValueOnce(Promise.resolve({ ok: false, message: "Fiche client introuvable." }));
    renderFiche(LINKED);
    await openForm(user);

    expect(await screen.findByRole("alert")).toHaveTextContent("Fiche client introuvable.");
    expect(screen.getByRole("button", { name: "Fiche client" })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Réessayer" }));

    await waitFor(() => expect(screen.getByRole("button", { name: "Fiche client" })).toBeEnabled());
    expect(screen.queryByRole("alert")).toBeNull();
    expect(within(contactField()).getAllByRole("option").map((option) => option.textContent))
      .toEqual(["Aucun", "Léa Fictive — Conductrice de travaux", "Marc Fictif"]);
  });
});

describe("a fiche emptied then dismissed, with a search that filters as the server does", () => {
  const MARTIN: Customer = { id: "00000000-0000-4000-8000-0000000000b2", name: "Martin Fictif", contacts: [] };
  // Twenty fiches whose names come before « Ateliers Fictifs »: the first page of an empty search leaves it out.
  const AGENCES: Customer[] = Array.from({ length: 20 }, (_, index) => ({
    id: `00000000-0000-4000-8000-0000000001${String(index).padStart(2, "0")}`,
    name: `Agence Fictive ${String(index + 1).padStart(2, "0")}`, contacts: [],
  }));
  let fiches: Customer[];
  let read: (() => void) | null;

  beforeEach(() => {
    vi.clearAllMocks();
    read = null;
    fiches = [structuredClone(ATELIERS), structuredClone(DURAND), structuredClone(MARTIN)];
    // Like `searchCustomers`: the names that hold the query, whatever the case and spaces, by name, 20 at most.
    actions.search.mockImplementation(({ query }: { query: string }) => {
      const needle = query.replace(/\s+/g, "").toLowerCase();
      return ok(fiches.filter((fiche) => fiche.name.replace(/\s+/g, "").toLowerCase().includes(needle))
        .sort((a, b) => a.name.localeCompare(b.name)).slice(0, CUSTOMER_SEARCH_LIMIT));
    });
    actions.get.mockImplementation(({ customerId }: { customerId: string }) => ok(fiches.find((fiche) => fiche.id === customerId)!));
    actions.update.mockImplementation((input: Parameters<typeof savedAs>[0]) => ok(savedAs(input, fiches)));
  });

  const contactField = () => screen.getByRole("combobox", { name: "Destinataire de l’offre" });

  /** Waits for the search of `query` to be asked and answered: the list then holds only what it found. */
  async function searched(query: string) {
    await waitFor(() => expect(actions.search).toHaveBeenLastCalledWith({ query }));
    await act(async () => {
      await actions.search.mock.results.at(-1)?.value;
    });
  }

  /** Saves the form and returns what it sent. */
  async function save(user: ReturnType<typeof userEvent.setup>) {
    await user.click(screen.getByRole("button", { name: "Enregistrer" }));
    await waitFor(() => expect(actions.update).toHaveBeenCalledTimes(1));
    return actions.update.mock.calls[0]?.[0] as Record<string, unknown>;
  }

  /** The fiche and its interlocutor as they were, nothing of the link sent, and no fiche id taken for a name. */
  async function expectLinkKept(user: ReturnType<typeof userEvent.setup>, client: HTMLElement) {
    expect(client).toHaveValue("Ateliers Fictifs");
    expect(contactField()).toHaveValue(LEA.id);
    await waitFor(() => expect(screen.getByRole("button", { name: "Fiche client" })).toBeEnabled());
    const sent = await save(user);
    expect(sent).not.toHaveProperty("customerId");
    expect(sent).not.toHaveProperty("customerContactId");
    expect(JSON.stringify(sent)).not.toContain(FICHE_ID);
    expect(fact("Client")).toBe("Ateliers Fictifs");
  }

  it("brings the fiche and its interlocutor back on Escape after a search that does not find it", async () => {
    const user = userEvent.setup();
    renderFiche(LINKED);
    const client = await openForm(user);

    await user.clear(client);
    await user.type(client, "Mar");
    await searched("Mar");
    expect(screen.getAllByRole("option").map((option) => option.textContent)).toEqual(["Martin Fictif", "Créer la fiche « Mar »"]);
    await user.keyboard("{Escape}");

    await expectLinkKept(user, client);
  });

  it("brings the fiche back on Escape when it is not among the first fiches of an empty search", async () => {
    const user = userEvent.setup();
    fiches.push(...structuredClone(AGENCES));
    renderFiche(LINKED);
    const client = await openForm(user);

    await user.clear(client);
    await searched("");
    expect(screen.getAllByRole("option")).toHaveLength(CUSTOMER_SEARCH_LIMIT);
    expect(screen.queryByRole("option", { name: "Ateliers Fictifs" })).toBeNull();
    await user.keyboard("{Escape}");

    await expectLinkKept(user, client);
  });

  it("brings the fiche back on Alt+ArrowUp, which closes the list as Escape does", async () => {
    const user = userEvent.setup();
    renderFiche(LINKED);
    const client = await openForm(user);

    await user.clear(client);
    await user.type(client, "Mar");
    await searched("Mar");
    await user.keyboard("{Alt>}{ArrowUp}{/Alt}");

    await expectLinkKept(user, client);
  });

  it("brings back a fiche chosen in this edit, without the interlocutor of the one it replaced", async () => {
    const user = userEvent.setup();
    renderFiche(LINKED);
    const client = await openForm(user);

    await user.clear(client);
    await user.type(client, "Dur");
    await searched("Dur");
    await user.click(screen.getByRole("option", { name: "Durand Fictif SA" }));
    await user.clear(client);
    await user.type(client, "Mar");
    await searched("Mar");
    await user.keyboard("{Escape}");

    expect(client).toHaveValue("Durand Fictif SA");
    expect(contactField()).toHaveValue("");
    const sent = await save(user);
    expect(sent).toMatchObject({ clientName: "Durand Fictif SA", customerId: OTHER_ID, customerContactId: null });
  });

  it("brings back a fiche emptied before it was read, then reads it", async () => {
    const user = userEvent.setup();
    actions.get.mockImplementationOnce(({ customerId }: { customerId: string }) => new Promise((resolve) => {
      read = () => resolve({ ok: true, value: fiches.find((fiche) => fiche.id === customerId)! });
    }));
    renderFiche(LINKED);
    const client = await openForm(user);

    await user.clear(client);
    await user.type(client, "Mar");
    await searched("Mar");
    act(() => read?.());
    await user.keyboard("{Escape}");

    expect(client).toHaveValue("Ateliers Fictifs");
    expect(contactField()).toHaveValue(LEA.id);
    await waitFor(() => expect(within(contactField()).getAllByRole("option").map((option) => option.textContent))
      .toEqual(["Aucun", "Léa Fictive — Conductrice de travaux", "Marc Fictif"]));
    await expectLinkKept(user, client);
  });

  it("brings back a fiche no search listed, emptied while its read is still pending, and reads it again", async () => {
    const user = userEvent.setup();
    fiches.push(...structuredClone(AGENCES));
    actions.get.mockImplementationOnce(({ customerId }: { customerId: string }) => new Promise((resolve) => {
      read = () => resolve({ ok: true, value: fiches.find((fiche) => fiche.id === customerId)! });
    }));
    renderFiche(LINKED);
    const client = await openForm(user);

    await user.clear(client);
    await user.type(client, "Mar");
    await searched("Mar");
    await user.keyboard("{Escape}");

    expect(client).toHaveValue("Ateliers Fictifs");
    expect(contactField()).toHaveValue(LEA.id);
    await waitFor(() => expect(actions.get).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(within(contactField()).getAllByRole("option")).toHaveLength(3));
    act(() => read?.());
    await expectLinkKept(user, client);
  });

  it("keeps a free name typed after the fiche was emptied and left: only Escape brings the fiche back", async () => {
    const user = userEvent.setup();
    renderFiche(LINKED);
    const client = await openForm(user);

    await user.clear(client);
    await user.type(client, "Mar");
    await searched("Mar");
    await user.click(screen.getByLabelText("Référence"));

    expect(client).toHaveValue("Mar");
    expect(screen.queryByRole("combobox", { name: "Destinataire de l’offre" })).toBeNull();
    const sent = await save(user);
    expect(sent).toMatchObject({ clientName: "Mar", customerId: null });
  });
});

describe("« Fiche client », its interlocutors and the focus", () => {
  let fiches: Customer[];
  const INES: CustomerContact = { id: "00000000-0000-4000-8000-0000000000e1", customerId: OTHER_ID, civility: null, lastName: "Fictive",
    firstName: "Inès", jobTitle: "Acheteuse", phone: null, email: null, position: 0 };
  const HUGO: CustomerContact = { id: "00000000-0000-4000-8000-0000000000e2", customerId: OTHER_ID, civility: null, lastName: "Fictif",
    firstName: "Hugo", jobTitle: "Gérant", phone: null, email: null, position: 1 };

  beforeEach(() => {
    vi.clearAllMocks();
    fiches = [structuredClone(ATELIERS), structuredClone(DURAND)];
    actions.search.mockImplementation(() => ok(fiches));
    actions.get.mockImplementation(({ customerId }: { customerId: string }) => ok(fiches.find((fiche) => fiche.id === customerId)!));
    actions.update.mockImplementation((input: Parameters<typeof savedAs>[0]) => ok(savedAs(input, fiches)));
    const queue = [INES, HUGO];
    actions.saveContact.mockImplementation((input: { contactId?: string; lastName: string; firstName?: string }) => {
      const saved = input.contactId ? { ...fiches[1].contacts.find((entry) => entry.id === input.contactId)!, lastName: input.lastName }
        : queue.shift()!;
      fiches[1] = { ...fiches[1], contacts: [...fiches[1].contacts.filter((entry) => entry.id !== saved.id), saved] };
      return ok({ customer: fiches[1], contactId: saved.id });
    });
    actions.removeContact.mockImplementation(({ contactId }: { contactId: string }) => {
      fiches[1] = { ...fiches[1], contacts: fiches[1].contacts.filter((entry) => entry.id !== contactId) };
      return ok(fiches[1]);
    });
  });

  async function openDialog(user: ReturnType<typeof userEvent.setup>) {
    renderFiche({ clientName: "Durand Fictif SA", customerId: OTHER_ID });
    await openForm(user);
    await user.click(await screen.findByRole("button", { name: "Fiche client" }));
    return screen.findByRole("dialog", { name: "Fiche client « Durand Fictif SA »" });
  }

  async function add(user: ReturnType<typeof userEvent.setup>, dialog: HTMLElement, lastName: string) {
    await user.click(within(dialog).getByRole("button", { name: "Ajouter un interlocuteur" }));
    const form = within(dialog).getByRole("form", { name: "Nouvel interlocuteur" });
    await user.type(within(form).getByLabelText(/^Nom/), lastName);
    await user.click(within(form).getByRole("button", { name: "Enregistrer l’interlocuteur" }));
  }

  it("makes the first interlocutor added the choice of an affaire that had none", async () => {
    const user = userEvent.setup();
    const dialog = await openDialog(user);
    await add(user, dialog, "Fictive");
    await within(dialog).findByText("Inès Fictive — Acheteuse");
    await add(user, dialog, "Fictif");
    await within(dialog).findByText("Hugo Fictif — Gérant");
    await finish(user, dialog);

    await waitFor(() => expect(screen.getByRole("combobox", { name: "Destinataire de l’offre" })).toHaveValue(INES.id));
  });

  it("says the fields to correct and puts the focus in the first one", async () => {
    const user = userEvent.setup();
    const dialog = await openDialog(user);
    await user.click(within(dialog).getByRole("button", { name: "Ajouter un interlocuteur" }));
    const form = within(dialog).getByRole("form", { name: "Nouvel interlocuteur" });
    await user.type(within(form).getByLabelText("E-mail"), "sans-arobase");
    await user.click(within(form).getByRole("button", { name: "Enregistrer l’interlocuteur" }));

    expect(within(form).getByText("2 champs à corriger : Nom, E-mail.")).toHaveAttribute("role", "alert");
    expect(within(form).getByLabelText(/^Nom/)).toHaveFocus();
    expect(within(form).getByLabelText(/^Nom/)).toHaveAccessibleDescription("Le nom de l'interlocuteur est requis.");
  });

  it("gives the focus back to the button that opened a form or a confirmation once it closes", async () => {
    const user = userEvent.setup();
    const dialog = await openDialog(user);
    const addButton = () => within(dialog).getByRole("button", { name: "Ajouter un interlocuteur" });

    await user.click(addButton());
    await user.click(within(dialog).getByRole("button", { name: "Annuler" }));
    expect(addButton()).toHaveFocus();

    await add(user, dialog, "Fictive");
    await waitFor(() => expect(addButton()).toHaveFocus());

    await user.click(within(dialog).getByRole("button", { name: "Modifier Inès Fictive" }));
    await user.click(within(dialog).getByRole("button", { name: "Annuler" }));
    expect(within(dialog).getByRole("button", { name: "Modifier Inès Fictive" })).toHaveFocus();
    await user.click(within(dialog).getByRole("button", { name: "Modifier Inès Fictive" }));
    const edit = within(dialog).getByRole("form", { name: "Modifier Inès Fictive" });
    await user.clear(within(edit).getByLabelText(/^Nom/));
    await user.type(within(edit).getByLabelText(/^Nom/), "Fictivé");
    await user.click(within(edit).getByRole("button", { name: "Enregistrer l’interlocuteur" }));
    await waitFor(() => expect(within(dialog).getByRole("button", { name: "Modifier Inès Fictivé" })).toHaveFocus());

    await user.click(within(dialog).getByRole("button", { name: "Retirer Inès Fictivé" }));
    const keep = within(dialog).getByRole("button", { name: "Garder" });
    expect(keep).toHaveFocus();
    expect(keep).toHaveAccessibleDescription("Les affaires qui l’ont choisi n’en auront plus.");
    await user.click(keep);
    expect(within(dialog).getByRole("button", { name: "Retirer Inès Fictivé" })).toHaveFocus();

    await user.click(within(dialog).getByRole("button", { name: "Retirer Inès Fictivé" }));
    await user.click(within(within(dialog).getByRole("group", { name: "Retirer Inès Fictivé" }))
      .getByRole("button", { name: "Retirer Inès Fictivé" }));
    await within(dialog).findByText("Aucun interlocuteur sur cette fiche.");
    await waitFor(() => expect(addButton()).toHaveFocus());
  });
});
