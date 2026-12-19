import { beforeEach, describe, expect, it, vi } from "vitest";

// TI-768: the fiche client actions. A recording fake of the session's Supabase client: every query is kept with its
// table, operation, payload and filters; `answer` decides what the database returns.
type Call = { table: string; op: string; payload?: unknown; columns?: string; filters: Array<[string, string, unknown]> };
type Answer = { data: unknown; error: unknown };

const { client, membership, state } = vi.hoisted(() => {
  const state = {
    calls: [] as Call[],
    answer: (() => ({ data: null, error: null })) as (call: Call) => Answer,
  };
  const builder = (table: string) => {
    const call: Call = { table, op: "select", filters: [] };
    state.calls.push(call);
    const self: Record<string, unknown> = {};
    const chain = (fn: (...args: unknown[]) => void) => (...args: unknown[]) => { fn(...args); return self; };
    Object.assign(self, {
      select: chain((columns) => { if (call.op === "select") call.columns = columns as string; else call.columns = columns as string; }),
      insert: chain((payload) => { call.op = "insert"; call.payload = payload; }),
      update: chain((payload) => { call.op = "update"; call.payload = payload; }),
      delete: chain(() => { call.op = "delete"; }),
      eq: chain((column, value) => { call.filters.push(["eq", column as string, value]); }),
      filter: chain((column, operator, value) => { call.filters.push([operator as string, column as string, value]); }),
      order: chain(() => undefined),
      limit: chain(() => undefined),
      maybeSingle: () => Promise.resolve(state.answer(call)),
      single: () => Promise.resolve(state.answer(call)),
      then: (resolve: (value: Answer) => unknown, reject: (reason: unknown) => unknown) =>
        Promise.resolve(state.answer(call)).then(resolve, reject),
    });
    return self;
  };
  return {
    state,
    client: { auth: { getUser: vi.fn() }, from: vi.fn((table: string) => builder(table)) },
    membership: vi.fn(),
  };
});
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: async () => client }));
vi.mock("@/lib/affaires/import-flow-server", () => ({ getCurrentMembershipOrThrow: membership }));

import {
  createCustomerAction,
  getCustomerAction,
  removeCustomerContactAction,
  renameCustomerAction,
  saveCustomerContactAction,
  searchCustomersAction,
} from "./customers";

const TENANT = "tenant-a";
const CUSTOMER_ID = "11111111-1111-4111-8111-111111111111";
const CONTACT_ID = "22222222-2222-4222-8222-222222222222";
const customerRow = (contacts: unknown[] = []) => ({ id: CUSTOMER_ID, name: "SCI Les Pins Fictive", customer_contacts: contacts });
const contactRow = (overrides: Record<string, unknown> = {}) => ({ id: CONTACT_ID, customer_id: CUSTOMER_ID, last_name: "Fictif",
  first_name: "Jean", job_title: null, phone: null, email: null, position: 0, ...overrides });

const writes = () => state.calls.filter((call) => call.op !== "select");
const scopedToTenant = (call: Call) => call.filters.some(([op, column, value]) => op === "eq" && column === "tenant_id" && value === TENANT);

describe("fiche client actions (TI-768)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    state.calls = [];
    state.answer = (call) => ({ data: call.table === "customers" ? customerRow() : null, error: null });
    client.auth.getUser.mockResolvedValue({ data: { user: { id: "engineer" } }, error: null });
    membership.mockResolvedValue({ role: "engineer", tenant_id: TENANT });
  });

  it("searches the active tenant's fiches by their name without case or spaces, 20 at most, contacts in order", async () => {
    state.answer = () => ({ data: [customerRow([contactRow({ id: "33333333-3333-4333-8333-333333333333", last_name: "Zola",
      position: 1 }), contactRow({ last_name: "Albert", position: 1 }), contactRow({ id: "44444444-4444-4444-8444-444444444444",
      last_name: "Martin", position: 0 })])], error: null });
    const result = await searchCustomersAction({ query: " sci les.pins " });
    expect(result.ok && result.value[0].contacts.map((contact) => contact.lastName)).toEqual(["Martin", "Albert", "Zola"]);
    const [search] = state.calls;
    expect(search.table).toBe("customers");
    expect(scopedToTenant(search)).toBe(true);
    expect(search.filters).toContainEqual(["imatch", "name", "s\\s*c\\s*i\\s*l\\s*e\\s*s\\s*\\.\\s*p\\s*i\\s*n\\s*s"]);
  });

  it("lets every member of the tenant read, viewer included", async () => {
    membership.mockResolvedValue({ role: "viewer", tenant_id: TENANT });
    expect(await getCustomerAction({ customerId: CUSTOMER_ID })).toEqual({ ok: true,
      value: { id: CUSTOMER_ID, name: "SCI Les Pins Fictive", contacts: [] } });
    state.answer = () => ({ data: null, error: null });
    expect(await getCustomerAction({ customerId: CUSTOMER_ID })).toEqual({ ok: false, message: "Fiche client introuvable." });
  });

  it("creates a fiche with a cleaned name in the active tenant", async () => {
    const result = await createCustomerAction({ name: "  SCI   Les Pins\tFictive " });
    expect(result.ok).toBe(true);
    const [insert] = writes();
    expect(insert).toMatchObject({ table: "customers", op: "insert",
      payload: { tenant_id: TENANT, name: "SCI Les Pins Fictive", created_by: "engineer" } });
  });

  it("says in French that a fiche already bears the name", async () => {
    state.answer = (call) => call.op === "insert"
      ? { data: null, error: { code: "23505", message: "duplicate key value violates unique constraint \"customers_tenant_name_key\"" } }
      : { data: customerRow(), error: null };
    expect(await createCustomerAction({ name: "sci les pins fictive" }))
      .toEqual({ ok: false, message: "Une fiche client porte déjà ce nom." });
  });

  it("refuses the writes to a viewer or a director before any query", async () => {
    for (const role of ["viewer", "director"]) {
      membership.mockResolvedValue({ role, tenant_id: TENANT });
      expect(await createCustomerAction({ name: "Promoteur Fictif" }))
        .toEqual({ ok: false, message: "Votre rôle ne permet pas de modifier les fiches clients." });
      expect(await removeCustomerContactAction({ contactId: CONTACT_ID }))
        .toEqual({ ok: false, message: "Votre rôle ne permet pas de modifier les fiches clients." });
    }
    expect(state.calls).toEqual([]);
  });

  it("refuses an empty or overlong name and an invalid e-mail with the limits of the database", async () => {
    expect(await createCustomerAction({ name: "   " })).toEqual({ ok: false, message: "Le nom du client est requis." });
    expect(await renameCustomerAction({ customerId: CUSTOMER_ID, name: "n".repeat(201) }))
      .toEqual({ ok: false, message: "Nom du client : 200 caractères au plus." });
    expect(await saveCustomerContactAction({ customerId: CUSTOMER_ID, lastName: "Fictif", email: "jean@" }))
      .toEqual({ ok: false, message: "Adresse e-mail invalide." });
    expect(await saveCustomerContactAction({ customerId: CUSTOMER_ID, lastName: "Fictif", phone: "6".repeat(41) }))
      .toEqual({ ok: false, message: "Téléphone : 40 caractères au plus." });
    expect(state.calls).toEqual([]);
  });

  it("renames a fiche of the tenant and answers the fiche", async () => {
    state.answer = (call) => ({ data: call.op === "update" ? { id: CUSTOMER_ID } : { ...customerRow(), name: "SCI Les Pins" }, error: null });
    const result = await renameCustomerAction({ customerId: CUSTOMER_ID, name: "SCI Les Pins" });
    expect(result).toEqual({ ok: true, value: { id: CUSTOMER_ID, name: "SCI Les Pins", contacts: [] } });
    const [update] = writes();
    expect(update).toMatchObject({ table: "customers", payload: { name: "SCI Les Pins" } });
    expect(scopedToTenant(update)).toBe(true);
  });

  it("adds an interlocutor at the end of the fiche, its texts cleaned and empty ones null, and answers its id with the fiche", async () => {
    const addedId = "55555555-5555-4555-8555-555555555555";
    const before = customerRow([contactRow({ position: 3 })]);
    const after = customerRow([contactRow({ position: 3 }), contactRow({ id: addedId, last_name: "Fictive", position: 4 })]);
    state.answer = (call) => ({ data: call.op === "insert" ? { id: addedId } : writes().length ? after : before, error: null });
    const result = await saveCustomerContactAction({ customerId: CUSTOMER_ID, lastName: " Fictive ", firstName: " ", jobTitle: "Gérante",
      phone: " 06 00 00 00 09 ", email: "" });
    const [insert] = writes();
    expect(insert).toMatchObject({ table: "customer_contacts", op: "insert", columns: "id", payload: { tenant_id: TENANT,
      customer_id: CUSTOMER_ID, created_by: "engineer", position: 4, last_name: "Fictive", first_name: null, job_title: "Gérante",
      phone: "06 00 00 00 09", email: null } });
    expect(result.ok && { contactId: result.value.contactId, customer: result.value.customer.id,
      contacts: result.value.customer.contacts.map((contact) => contact.id) })
      .toEqual({ contactId: addedId, customer: CUSTOMER_ID, contacts: [CONTACT_ID, addedId] });
  });

  it("stores the civility of an interlocutor, none for the empty choice, and refuses another word (TI-859)", async () => {
    const stored = async (civility: unknown) => {
      state.calls.length = 0;
      state.answer = (call) => ({ data: call.op === "update" ? { id: CONTACT_ID } : customerRow([contactRow({ civility: "madame" })]), error: null });
      const result = await saveCustomerContactAction({ customerId: CUSTOMER_ID, contactId: CONTACT_ID, lastName: "Fictive", civility } as never);
      return { result, payload: writes()[0]?.payload as { civility?: unknown } | undefined };
    };
    const saved = await stored("madame");
    expect(saved.payload?.civility).toBe("madame");
    expect(saved.result.ok && saved.result.value.customer.contacts[0]?.civility).toBe("madame");
    expect((await stored("")).payload?.civility).toBeNull();
    // A screen that does not know the civility (loaded before this change) leaves the stored one as it is.
    const untouched = await stored(undefined);
    expect(untouched.result.ok).toBe(true);
    expect(untouched.payload).not.toHaveProperty("civility");
    const refused = await stored("Docteur");
    expect(refused.result).toEqual({ ok: false, message: "Civilité invalide." });
    expect(refused.payload).toBeUndefined();
  });

  it("reads and saves the fiches without the civility where its column is not installed yet (TI-859)", async () => {
    const missing = { code: "42703", message: "column customer_contacts_1.civility does not exist" };
    const withoutColumn = (call: Call): Answer => {
      if (call.op === "select" && call.table === "customers") {
        if (call.columns?.includes("civility")) return { data: null, error: missing };
        const one = call.filters.some(([, column]) => column === "id");
        return { data: one ? customerRow([contactRow()]) : [customerRow([contactRow()])], error: null };
      }
      const payload = call.payload as Record<string, unknown> | undefined;
      if (payload && "civility" in payload) {
        return { data: null, error: { code: "PGRST204", message: "Could not find the 'civility' column of 'customer_contacts' in the schema cache" } };
      }
      return { data: { id: CONTACT_ID }, error: null };
    };

    state.answer = withoutColumn;
    const read = await getCustomerAction({ customerId: CUSTOMER_ID });
    expect(read.ok && read.value?.contacts[0]).toMatchObject({ id: CONTACT_ID, civility: null });
    expect((await searchCustomersAction({ query: "pins" })).ok).toBe(true);

    state.calls.length = 0;
    const saved = await saveCustomerContactAction({ customerId: CUSTOMER_ID, contactId: CONTACT_ID, lastName: "Fictive", civility: "" } as never);
    expect(saved.ok).toBe(true);
    expect(writes().map((call) => "civility" in (call.payload as object))).toEqual([true, false]);

    // A civility cannot be stored yet: said, never dropped in silence.
    state.calls.length = 0;
    const refused = await saveCustomerContactAction({ customerId: CUSTOMER_ID, contactId: CONTACT_ID, lastName: "Fictive", civility: "madame" } as never);
    expect(refused).toEqual({ ok: false, message: "Impossible d'enregistrer l'interlocuteur." });
    expect(writes()).toHaveLength(1);

    // Any other read failure is still one.
    state.answer = () => ({ data: null, error: { code: "42501", message: "permission denied for civility" } });
    expect((await getCustomerAction({ customerId: CUSTOMER_ID })).ok).toBe(false);
  });

  it("changes an interlocutor of the fiche and answers its id with the fiche", async () => {
    state.answer = (call) => ({ data: call.op === "update" ? { id: CONTACT_ID } : customerRow([contactRow({ job_title: "Gérant" })]),
      error: null });
    const result = await saveCustomerContactAction({ customerId: CUSTOMER_ID, contactId: CONTACT_ID, lastName: "Fictif",
      jobTitle: "Gérant" });
    expect(result.ok && { contactId: result.value.contactId, jobTitle: result.value.customer.contacts[0]?.jobTitle })
      .toEqual({ contactId: CONTACT_ID, jobTitle: "Gérant" });
  });

  it("changes an interlocutor only on its fiche and tenant, and says when it is not there", async () => {
    state.answer = (call) => ({ data: call.op === "update" ? null : customerRow([contactRow()]), error: null });
    expect(await saveCustomerContactAction({ customerId: CUSTOMER_ID, contactId: CONTACT_ID, lastName: "Fictif" }))
      .toEqual({ ok: false, message: "Interlocuteur introuvable sur cette fiche client." });
    const [update] = writes();
    expect(update.filters).toEqual(expect.arrayContaining([["eq", "tenant_id", TENANT], ["eq", "customer_id", CUSTOMER_ID],
      ["eq", "id", CONTACT_ID]]));
  });

  it("refuses an interlocutor of a fiche outside the tenant", async () => {
    state.answer = () => ({ data: null, error: null });
    expect(await saveCustomerContactAction({ customerId: CUSTOMER_ID, lastName: "Fictif" }))
      .toEqual({ ok: false, message: "Fiche client introuvable." });
    expect(writes()).toEqual([]);
  });

  it("removes an interlocutor of the tenant and answers its fiche", async () => {
    state.answer = (call) => ({ data: call.op === "delete" ? { customer_id: CUSTOMER_ID } : customerRow(), error: null });
    expect(await removeCustomerContactAction({ contactId: CONTACT_ID })).toEqual({ ok: true,
      value: { id: CUSTOMER_ID, name: "SCI Les Pins Fictive", contacts: [] } });
    const [remove] = writes();
    expect(remove.table).toBe("customer_contacts");
    expect(scopedToTenant(remove)).toBe(true);
  });

  it("answers a session error without querying", async () => {
    client.auth.getUser.mockResolvedValue({ data: { user: null }, error: null });
    expect(await searchCustomersAction({ query: "" })).toEqual({ ok: false, message: "Session expirée. Reconnectez-vous." });
    expect(state.calls).toEqual([]);
  });
});
