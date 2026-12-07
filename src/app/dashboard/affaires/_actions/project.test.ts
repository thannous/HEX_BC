import { beforeEach, describe, expect, it, vi } from "vitest";

const { query, client, membership } = vi.hoisted(() => {
  const query = {
    update: vi.fn(), eq: vi.fn(), select: vi.fn(), maybeSingle: vi.fn(),
  };
  return {
    query,
    client: { auth: { getUser: vi.fn() }, from: vi.fn() },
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
    expect(result.siteAddress).toBe("12 rue du Test\nParis");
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
    expect(result.siteContacts).toEqual([
      { name: "Jean Fictif", role: "chef de chantier", phone: "06 00 00 00 01" },
      { name: "Marie Fictive" },
    ]);
  });

  it("leaves the site contacts alone when the fiche does not send them, and refuses a contact without a name", async () => {
    await updateAffaireProjectMetadataAction({ ...input, siteAddress: "Paris" });
    expect(query.update.mock.calls[0]?.[0]).not.toHaveProperty("site_contacts");
    await expect(updateAffaireProjectMetadataAction({ ...input, siteContacts: [{ name: " ", phone: "06" }] })).rejects.toThrow();
    expect(query.update).toHaveBeenCalledTimes(1);
  });

  it("rejects unauthorized roles", async () => {
    membership.mockResolvedValue({ role: "viewer", tenant_id: "tenant" });
    await expect(updateAffaireProjectMetadataAction({ ...input, siteAddress: "Paris" })).rejects.toThrow("Accès refuse");
    expect(query.update).not.toHaveBeenCalled();
  });
});

// TI-768: the affaire's fiche client and interlocutor, saved with the fiche d'affaire.
describe("affaire fiche client link", () => {
  const CUSTOMER_ID = "22222222-2222-4222-8222-222222222222";
  const CONTACT_ID = "33333333-3333-4333-8333-333333333333";
  const lookups = { customers: { data: { id: CUSTOMER_ID } as unknown, error: null }, customer_contacts: { data: { id: CONTACT_ID } as unknown, error: null } };
  const lookupFilters: Array<[string, string, unknown]> = [];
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
    client.from.mockImplementation((table: string) => table === "customers" || table === "customer_contacts" ? lookup(table) : query);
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
    expect(result).toMatchObject({ clientName: "SCI Les Pins Fictive", customerId: CUSTOMER_ID, customerContactId: CONTACT_ID,
      customer: { id: CUSTOMER_ID, name: "SCI Les Pins Fictive" },
      customerContact: { id: CONTACT_ID, firstName: "Jean", lastName: "Fictif", jobTitle: null, phone: "06 00 00 00 01", email: null } });
  });

  it("refuses an interlocutor of another fiche, and a fiche outside the tenant, in French and before writing", async () => {
    lookups.customer_contacts = { data: null, error: null };
    await expect(updateAffaireProjectMetadataAction({ ...input, customerId: CUSTOMER_ID, customerContactId: CONTACT_ID }))
      .rejects.toThrow("Cet interlocuteur n'appartient pas à cette fiche client.");
    lookups.customers = { data: null, error: null };
    await expect(updateAffaireProjectMetadataAction({ ...input, customerId: CUSTOMER_ID }))
      .rejects.toThrow("Cette fiche client n'existe pas dans votre entreprise.");
    await expect(updateAffaireProjectMetadataAction({ ...input, customerId: null, customerContactId: CONTACT_ID }))
      .rejects.toThrow("Un interlocuteur se choisit avec sa fiche client.");
    expect(query.update).not.toHaveBeenCalled();
  });

  it("chooses a fiche without interlocutor when none is given", async () => {
    await updateAffaireProjectMetadataAction({ ...input, customerId: CUSTOMER_ID });
    expect(query.update.mock.calls[0]?.[0]).toMatchObject({ customer_id: CUSTOMER_ID, customer_contact_id: null });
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
    await expect(updateAffaireProjectMetadataAction({ ...input, customerContactId: CONTACT_ID }))
      .rejects.toThrow("Cet interlocuteur n'appartient pas à cette fiche client.");
    expect(query.update.mock.calls[0]?.[0]).toMatchObject({ customer_contact_id: CONTACT_ID });
    expect(query.update.mock.calls[0]?.[0]).not.toHaveProperty("customer_id");
  });
});
