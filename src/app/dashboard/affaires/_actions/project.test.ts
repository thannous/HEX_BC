import { beforeEach, describe, expect, it, vi } from "vitest";

const { query, client, membership } = vi.hoisted(() => {
  const query = {
    update: vi.fn(), eq: vi.fn(), select: vi.fn(), maybeSingle: vi.fn(),
  };
  return {
    query,
    client: { auth: { getUser: vi.fn() }, from: vi.fn(), rpc: vi.fn() },
    membership: vi.fn(),
  };
});
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: async () => client }));
vi.mock("@/lib/affaires/import-flow-server", () => ({
  getCurrentMembershipOrThrow: membership,
  normalizeNullableText: (value?: string | null) => value?.trim() || null,
}));

import { updateAffaireProjectMetadataAction } from "./project";

const input = { projectId: "11111111-1111-4111-8111-111111111111", projectName: "Chantier" };

describe("affaire site address", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    client.auth.getUser.mockResolvedValue({ data: { user: { id: "owner" } }, error: null });
    client.rpc.mockResolvedValue({ data: null, error: null });
    client.from.mockReturnValue(query);
    for (const method of [query.update, query.eq, query.select]) method.mockReturnValue(query);
    membership.mockResolvedValue({ role: "engineer", tenant_id: "tenant" });
    query.maybeSingle.mockResolvedValue({ data: { id: input.projectId, name: "Chantier", site_address: "12 rue du Test\nParis" }, error: null });
  });

  it("saves a trimmed multiline address within tenant and owner scope", async () => {
    const result = await updateAffaireProjectMetadataAction({ ...input, siteAddress: " 12 rue du Test\nParis " });
    expect(query.update).toHaveBeenCalledWith(expect.objectContaining({ site_address: "12 rue du Test\nParis" }));
    expect(query.eq).toHaveBeenCalledWith("tenant_id", "tenant");
    expect(query.eq).toHaveBeenCalledWith("user_id", "owner");
    expect(query.eq).toHaveBeenCalledWith("is_archived", false);
    expect(result).toMatchObject({ ok: true, value: { siteAddress: "12 rue du Test\nParis" } });
  });

  it("saves the site contacts trimmed, without empty role or phone, and answers them as stored (TI-691)", async () => {
    query.maybeSingle.mockResolvedValue({ data: {
      id: input.projectId, name: "Chantier", site_address: null,
      site_contacts: [{ name: "Jean Fictif", role: "chef de chantier", phone: "06 00 00 00 01" }, { name: "Marie Fictive" }],
    }, error: null });
    const result = await updateAffaireProjectMetadataAction({ ...input, siteContacts: [
      { name: " Jean Fictif ", role: " chef de chantier ", phone: " 06 00 00 00 01 " },
      { name: "Marie Fictive", role: "  ", phone: "" },
    ] });
    expect(query.update).toHaveBeenCalledWith(expect.objectContaining({ site_contacts: [
      { name: "Jean Fictif", role: "chef de chantier", phone: "06 00 00 00 01" },
      { name: "Marie Fictive" },
    ] }));
    expect(result.ok && result.value.siteContacts).toEqual([
      { name: "Jean Fictif", role: "chef de chantier", phone: "06 00 00 00 01" },
      { name: "Marie Fictive" },
    ]);
  });

  it("leaves the site contacts alone when the fiche does not send them, and refuses a contact without a name", async () => {
    await updateAffaireProjectMetadataAction({ ...input, siteAddress: "Paris" });
    expect(query.update.mock.calls[0]?.[0]).not.toHaveProperty("site_contacts");
    expect(await updateAffaireProjectMetadataAction({ ...input, siteContacts: [{ name: " ", phone: "06" }] }))
      .toMatchObject({ ok: false, message: expect.any(String) });
    expect(query.update).toHaveBeenCalledTimes(1);
  });

  it("refuses unauthorized roles in an answer, in French", async () => {
    membership.mockResolvedValue({ role: "viewer", tenant_id: "tenant" });
    expect(await updateAffaireProjectMetadataAction({ ...input, siteAddress: "Paris" }))
      .toEqual({ ok: false, message: "Votre rôle ne permet pas de modifier cette affaire." });
    expect(query.update).not.toHaveBeenCalled();
  });

  it("answers an invalid input, a lost session and an affaire out of reach as refusals, never as thrown errors", async () => {
    expect(await updateAffaireProjectMetadataAction({ ...input, projectName: " " }))
      .toEqual({ ok: false, message: "Nom projet requis." });
    query.maybeSingle.mockResolvedValueOnce({ data: null, error: null });
    expect(await updateAffaireProjectMetadataAction({ ...input, siteAddress: "Paris" }))
      .toEqual({ ok: false, message: "Affaire introuvable, archivée ou non modifiable avec votre accès." });
    client.auth.getUser.mockResolvedValueOnce({ data: { user: null }, error: null });
    expect(await updateAffaireProjectMetadataAction({ ...input, siteAddress: "Paris" }))
      .toEqual({ ok: false, message: "Session expirée. Reconnectez-vous." });
    query.maybeSingle.mockRejectedValueOnce(new Error("socket hang up"));
    expect(await updateAffaireProjectMetadataAction({ ...input, siteAddress: "Paris" }))
      .toEqual({ ok: false, message: "Impossible de mettre à jour les informations affaire." });
  });
});

// TI-768: the affaire's fiche client and interlocutor, saved with the fiche d'affaire.
describe("affaire fiche client link", () => {
  const CUSTOMER_ID = "22222222-2222-4222-8222-222222222222";
  const CONTACT_ID = "33333333-3333-4333-8333-333333333333";
  const lookups = { customers: { data: { id: CUSTOMER_ID } as unknown, error: null }, customer_contacts: { data: { id: CONTACT_ID } as unknown, error: null } };
  const lookupFilters: Array<[string, string, unknown]> = [];
  // The affaire's fiche before the save, read when a fiche is sent without its interlocutor.
  const current = { customerId: null as string | null };
  const projects = {
    select: vi.fn(() => {
      const read = { eq: vi.fn(() => read), maybeSingle: vi.fn(async () => ({ data: { customer_id: current.customerId }, error: null })) };
      return read;
    }),
    update: (...args: unknown[]) => query.update(...args),
  };
  const lookup = (table: "customers" | "customer_contacts") => {
    const builder = {
      select: vi.fn(() => builder),
      eq: vi.fn((column: string, value: unknown) => { lookupFilters.push([table, column, value]); return builder; }),
      maybeSingle: vi.fn(async () => lookups[table]),
    };
    return builder;
  };

  beforeEach(() => {
    vi.clearAllMocks();
    lookupFilters.length = 0;
    lookups.customers = { data: { id: CUSTOMER_ID }, error: null };
    lookups.customer_contacts = { data: { id: CONTACT_ID }, error: null };
    client.auth.getUser.mockResolvedValue({ data: { user: { id: "owner" } }, error: null });
    current.customerId = null;
    client.from.mockImplementation((table: string) => table === "customers" || table === "customer_contacts" ? lookup(table) : projects);
    for (const method of [query.update, query.eq, query.select]) method.mockReturnValue(query);
    membership.mockResolvedValue({ role: "engineer", tenant_id: "tenant" });
    query.maybeSingle.mockResolvedValue({ data: { id: input.projectId, name: "Chantier", client_name: "SCI Les Pins Fictive",
      site_address: null, site_contacts: [], customer_id: CUSTOMER_ID, customer_contact_id: CONTACT_ID,
      customer: { id: CUSTOMER_ID, name: "SCI Les Pins Fictive" },
      customer_contact: { id: CONTACT_ID, first_name: "Jean", last_name: "Fictif", job_title: null, phone: "06 00 00 00 01", email: null } },
    error: null });
  });

  it("links the fiche and its interlocutor, checked in the tenant, and lets the database set the client name", async () => {
    const result = await updateAffaireProjectMetadataAction({ ...input, clientName: "Nom tapé", customerId: CUSTOMER_ID,
      customerContactId: CONTACT_ID });
    const payload = query.update.mock.calls[0]?.[0];
    expect(payload).toMatchObject({ customer_id: CUSTOMER_ID, customer_contact_id: CONTACT_ID });
    expect(payload).not.toHaveProperty("client_name");
    expect(lookupFilters).toEqual(expect.arrayContaining([["customers", "tenant_id", "tenant"], ["customers", "id", CUSTOMER_ID],
      ["customer_contacts", "tenant_id", "tenant"], ["customer_contacts", "customer_id", CUSTOMER_ID], ["customer_contacts", "id", CONTACT_ID]]));
    expect(result.ok && result.value).toMatchObject({ clientName: "SCI Les Pins Fictive", customerId: CUSTOMER_ID, customerContactId: CONTACT_ID,
      customer: { id: CUSTOMER_ID, name: "SCI Les Pins Fictive" },
      customerContact: { id: CONTACT_ID, firstName: "Jean", lastName: "Fictif", jobTitle: null, phone: "06 00 00 00 01", email: null } });
  });

  it("refuses an interlocutor of another fiche, and a fiche outside the tenant, in French and before writing", async () => {
    lookups.customer_contacts = { data: null, error: null };
    expect(await updateAffaireProjectMetadataAction({ ...input, customerId: CUSTOMER_ID, customerContactId: CONTACT_ID }))
      .toEqual({ ok: false, message: "Cet interlocuteur n'appartient pas à cette fiche client." });
    lookups.customers = { data: null, error: null };
    expect(await updateAffaireProjectMetadataAction({ ...input, customerId: CUSTOMER_ID }))
      .toEqual({ ok: false, message: "Cette fiche client n'existe pas dans votre entreprise." });
    expect(await updateAffaireProjectMetadataAction({ ...input, customerId: null, customerContactId: CONTACT_ID }))
      .toEqual({ ok: false, message: "Un interlocuteur se choisit avec sa fiche client." });
    expect(query.update).not.toHaveBeenCalled();
  });

  it("starts another fiche without interlocutor when none is said: the former one's cannot belong to it", async () => {
    current.customerId = "44444444-4444-4444-8444-444444444444";
    await updateAffaireProjectMetadataAction({ ...input, customerId: CUSTOMER_ID });
    expect(query.update.mock.calls[0]?.[0]).toMatchObject({ customer_id: CUSTOMER_ID, customer_contact_id: null });
  });

  it("keeps the interlocutor of the affaire's current fiche when the save leaves it out", async () => {
    current.customerId = CUSTOMER_ID;
    await updateAffaireProjectMetadataAction({ ...input, customerId: CUSTOMER_ID });
    const payload = query.update.mock.calls[0]?.[0];
    expect(payload).toMatchObject({ customer_id: CUSTOMER_ID });
    expect(payload).not.toHaveProperty("customer_contact_id");
    expect(lookupFilters).not.toContainEqual(["customer_contacts", "id", expect.anything()]);
  });

  it("clears the interlocutor when the save says none, on the same fiche too", async () => {
    current.customerId = CUSTOMER_ID;
    await updateAffaireProjectMetadataAction({ ...input, customerId: CUSTOMER_ID, customerContactId: null });
    expect(query.update.mock.calls[0]?.[0]).toMatchObject({ customer_id: CUSTOMER_ID, customer_contact_id: null });
    expect(projects.select).not.toHaveBeenCalled();
  });

  it("unlinks and keeps the typed name as free text", async () => {
    await updateAffaireProjectMetadataAction({ ...input, clientName: " SCI Les Pins Fictive ", customerId: null });
    expect(query.update.mock.calls[0]?.[0]).toMatchObject({ customer_id: null, customer_contact_id: null,
      client_name: "SCI Les Pins Fictive" });
  });

  it("leaves the link alone when the fiche sends neither", async () => {
    await updateAffaireProjectMetadataAction({ ...input, clientName: "Client libre" });
    const payload = query.update.mock.calls[0]?.[0];
    expect(payload).not.toHaveProperty("customer_id");
    expect(payload).not.toHaveProperty("customer_contact_id");
    expect(payload).toMatchObject({ client_name: "Client libre" });
    expect(client.from).not.toHaveBeenCalledWith("customers");
  });

  it("says in French when the database refuses the interlocutor", async () => {
    query.maybeSingle.mockResolvedValue({ data: null, error: { code: "23503",
      message: "insert or update on table \"estimate_projects\" violates foreign key constraint \"estimate_projects_customer_contact_fkey\"" } });
    expect(await updateAffaireProjectMetadataAction({ ...input, customerContactId: CONTACT_ID }))
      .toEqual({ ok: false, message: "Cet interlocuteur n'appartient pas à cette fiche client." });
    expect(query.update.mock.calls[0]?.[0]).toMatchObject({ customer_contact_id: CONTACT_ID });
    expect(query.update.mock.calls[0]?.[0]).not.toHaveProperty("customer_id");
  });
});
