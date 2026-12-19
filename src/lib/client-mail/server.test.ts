import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth/tenant-context", () => ({ getAuthenticatedTenantContext: vi.fn() }));

import { getAuthenticatedTenantContext } from "@/lib/auth/tenant-context";
import { PRELIMINARY_TEXT, PRELIMINARY_TITLE } from "@/lib/estimates/preliminary";
import { ApiError } from "@/lib/http/api-error";

import {
  readClientMailPreparation,
  readClientMailTemplates,
  resetCompanyClientMailTemplates,
  resetPersonalClientMailTemplates,
  saveCompanyClientMailTemplates,
  savePersonalClientMailTemplates,
} from "./server";

/**
 * Failure modes (TI-859). Every name is invented:
 *  1. a read names another member or tenant, or asks for the author of the company templates;
 *  2. a save sends the tenant or the member (only the database sets them), leaves two rows, or a save of nothing
 *     keeps an empty row;
 *  3. a member who is not an admin of the active tenant reaches the company functions;
 *  4. the tables are not installed yet and the screens fail instead of using the standard texts;
 *  5. the preparation writes, sends, freezes or marks anything;
 *  6. a draft's mail does not follow the affaire, its interlocutor and the caller as they are now;
 *  7. an issued version's mail contradicts its frozen copy, or greets someone who is no longer the frozen
 *     interlocutor by their civility;
 *  8. the PDF is said ready when it is absent, older than the content, or failed;
 *  9. a tab left open on one company writes its texts into the company the member works in now;
 * 10. the civility column is not installed yet (code deployed before its migration) and the mail cannot be prepared;
 * 11. the whole issued copy (its lines, its logo) is read where a few fields are needed.
 */

const TENANT = "10000000-0000-4000-8000-000000000001";
const USER = "20000000-0000-4000-8000-000000000001";
const OTHER_USER = "20000000-0000-4000-8000-000000000002";
const VERSION = "30000000-0000-4000-8000-000000000001";
const PROJECT = "40000000-0000-4000-8000-000000000001";

type Answer = { data?: unknown; error?: { code?: string; message?: string } | null };
type Call = { table: string; op: "select" | "insert" | "update" | "delete"; values?: unknown; columns?: string; filters: Record<string, unknown> };

/** A recording client: each `from(table)` chain resolves with the next answer queued for « table.op ». */
function fakeClient(answers: Record<string, Answer[]>, rpc: Record<string, Answer> = {}) {
  const calls: Call[] = [];
  const rpcCalls: { name: string; args: unknown }[] = [];
  const next = (key: string): Answer => answers[key]?.shift() ?? { data: null, error: null };
  const from = (table: string) => {
    const call: Call = { table, op: "select", filters: {} };
    calls.push(call);
    const settle = () => {
      const answer = next(`${table}.${call.op}`);
      return { data: answer.data ?? null, error: answer.error ?? null };
    };
    const chain = {
      select(columns: string) {
        call.columns = columns;
        return chain;
      },
      insert(values: unknown) {
        call.op = "insert";
        call.values = values;
        return chain;
      },
      update(values: unknown) {
        call.op = "update";
        call.values = values;
        return chain;
      },
      delete() {
        call.op = "delete";
        return chain;
      },
      eq(column: string, value: unknown) {
        call.filters[column] = value;
        return chain;
      },
      maybeSingle: async () => settle(),
      single: async () => settle(),
      then: (resolve: (value: Answer) => unknown, reject?: (reason: unknown) => unknown) => Promise.resolve(settle()).then(resolve, reject),
    };
    return chain;
  };
  return {
    calls,
    rpcCalls,
    supabase: {
      from,
      rpc: async (name: string, args?: unknown) => {
        rpcCalls.push({ name, args });
        const answer = rpc[name] ?? { data: null, error: null };
        return { data: answer.data ?? null, error: answer.error ?? null };
      },
    },
  };
}

function signIn(client: ReturnType<typeof fakeClient>, role: "admin" | "engineer" | "viewer" | "director" = "engineer", userId = USER) {
  vi.mocked(getAuthenticatedTenantContext).mockResolvedValue({
    supabase: client.supabase, userId, tenantId: TENANT, tenantName: "Tuyauterie fictive", tenantRole: role,
    isTenantAdmin: role === "admin", membership: { tenant_id: TENANT, role },
  } as never);
}

const OWN = { preliminary_subject: null, preliminary_body: null, quote_subject: "{affaire} – devis", quote_body: null, signature: "Camille" };
const COMPANY = { preliminary_subject: "Estimation {affaire}", preliminary_body: null, quote_subject: null, quote_body: "Bonjour,\n\n{signature}" };

async function refusal(action: Promise<unknown>): Promise<ApiError> {
  const error = await action.then(() => null, (reason: unknown) => reason);
  expect(error).toBeInstanceOf(ApiError);
  return error as ApiError;
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("client mail templates", () => {
  it("reads the caller's own row and their company's texts, by explicit columns (1)", async () => {
    const client = fakeClient({
      "client_mail_personal_templates.select": [{ data: OWN }],
      "tenant_client_mail_templates.select": [{ data: COMPANY }],
    });
    signIn(client);

    expect(await readClientMailTemplates()).toEqual({ tenant_id: TENANT, personal: OWN, company: COMPANY, can_edit_company: false, available: true });
    expect(client.calls).toEqual([
      { table: "client_mail_personal_templates", op: "select", filters: { tenant_id: TENANT, user_id: USER },
        columns: "preliminary_subject, preliminary_body, quote_subject, quote_body, signature" },
      { table: "tenant_client_mail_templates", op: "select", filters: { tenant_id: TENANT },
        columns: "preliminary_subject, preliminary_body, quote_subject, quote_body" },
    ]);
  });

  it("tells an admin of the active tenant they can change the company's (3)", async () => {
    const client = fakeClient({});
    signIn(client, "admin");
    expect(await readClientMailTemplates()).toEqual({ tenant_id: TENANT, personal: null, company: null, can_edit_company: true, available: true });
  });

  it("answers « not installed » where the tables do not exist yet, and a server error for any other failure (4)", async () => {
    for (const error of [{ code: "PGRST205", message: "Could not find the table" },
      { code: "42P01", message: "relation \"public.client_mail_personal_templates\" does not exist" }]) {
      const client = fakeClient({ "client_mail_personal_templates.select": [{ error }] });
      signIn(client);
      expect(await readClientMailTemplates()).toEqual({ tenant_id: TENANT, personal: null, company: null, can_edit_company: false, available: false });
    }
    const client = fakeClient({ "tenant_client_mail_templates.select": [{ error: { code: "42501", message: "permission denied" } }] });
    signIn(client);
    expect((await refusal(readClientMailTemplates())).status).toBe(500);
  });

  it("saves the member's texts over their row, never naming the tenant or the member (2)", async () => {
    const client = fakeClient({ "client_mail_personal_templates.update": [{ data: [OWN] }] });
    signIn(client);

    expect(await savePersonalClientMailTemplates(TENANT, OWN)).toEqual({ personal: OWN });
    expect(client.calls).toHaveLength(1);
    expect(client.calls[0]).toMatchObject({ op: "update", values: OWN, filters: { tenant_id: TENANT, user_id: USER } });
  });

  it("adds the row of a first save, and replaces the one another tab added meanwhile (2)", async () => {
    const first = fakeClient({ "client_mail_personal_templates.update": [{ data: [] }], "client_mail_personal_templates.insert": [{ data: OWN }] });
    signIn(first);
    expect(await savePersonalClientMailTemplates(TENANT, OWN)).toEqual({ personal: OWN });
    expect(first.calls.map((call) => call.op)).toEqual(["update", "insert"]);
    expect(first.calls[1].values).toEqual(OWN);

    const raced = fakeClient({
      "client_mail_personal_templates.update": [{ data: [] }, { data: [OWN] }],
      "client_mail_personal_templates.insert": [{ error: { code: "23505", message: "duplicate key" } }],
    });
    signIn(raced);
    expect(await savePersonalClientMailTemplates(TENANT, OWN)).toEqual({ personal: OWN });
    expect(raced.calls.map((call) => call.op)).toEqual(["update", "insert", "update"]);
  });

  it("removes the member's row when nothing is left to save, and when they go back to the company's (2)", async () => {
    const empty = { preliminary_subject: null, preliminary_body: null, quote_subject: null, quote_body: null, signature: null };
    const client = fakeClient({});
    signIn(client);
    expect(await savePersonalClientMailTemplates(TENANT, empty)).toEqual({ personal: null });
    expect(await resetPersonalClientMailTemplates(TENANT)).toEqual({ personal: null });
    expect(client.calls).toEqual([
      { table: "client_mail_personal_templates", op: "delete", filters: { tenant_id: TENANT, user_id: USER } },
      { table: "client_mail_personal_templates", op: "delete", filters: { tenant_id: TENANT, user_id: USER } },
    ]);
  });

  it("says a text the database refuses is empty or too long", async () => {
    const client = fakeClient({ "client_mail_personal_templates.update": [{ error: { code: "23514", message: "violates check constraint" } }] });
    signIn(client);
    const error = await refusal(savePersonalClientMailTemplates(TENANT, OWN));
    expect(error.status).toBe(400);
    expect(error.message).toBe("Un texte est vide ou trop long.");
  });

  it("lets only an admin of the active tenant save or reset the company's, through the database functions (3)", async () => {
    for (const role of ["engineer", "viewer", "director"] as const) {
      const client = fakeClient({});
      signIn(client, role);
      expect((await refusal(saveCompanyClientMailTemplates(TENANT, COMPANY))).status).toBe(403);
      expect((await refusal(resetCompanyClientMailTemplates(TENANT))).status).toBe(403);
      expect(client.calls).toEqual([]);
      expect(client.rpcCalls).toEqual([]);
    }

    const client = fakeClient({}, { save_tenant_client_mail_templates: { data: [{ tenant_id: TENANT, ...COMPANY }] } });
    signIn(client, "admin");
    expect(await saveCompanyClientMailTemplates(TENANT, COMPANY)).toEqual({ company: COMPANY });
    expect(await resetCompanyClientMailTemplates(TENANT)).toEqual({ company: null });
    expect(await saveCompanyClientMailTemplates(TENANT, { preliminary_subject: null, preliminary_body: null, quote_subject: null, quote_body: null }))
      .toEqual({ company: null });
    expect(client.rpcCalls).toEqual([
      { name: "save_tenant_client_mail_templates", args: {
        p_preliminary_subject: COMPANY.preliminary_subject, p_preliminary_body: null, p_quote_subject: null, p_quote_body: COMPANY.quote_body,
        p_expected_tenant_id: TENANT } },
      { name: "reset_tenant_client_mail_templates", args: { p_expected_tenant_id: TENANT } },
      { name: "reset_tenant_client_mail_templates", args: { p_expected_tenant_id: TENANT } },
    ]);
    expect(client.calls).toEqual([]);
  });

  it("refuses a save or a reset from a screen that read another company, before any write (9)", async () => {
    const elsewhere = "10000000-0000-4000-8000-000000000009";
    const client = fakeClient({});
    signIn(client, "admin");
    for (const write of [
      () => savePersonalClientMailTemplates(elsewhere, OWN),
      () => resetPersonalClientMailTemplates(elsewhere),
      () => saveCompanyClientMailTemplates(elsewhere, COMPANY),
      () => resetCompanyClientMailTemplates(elsewhere),
    ]) {
      const error = await refusal(write());
      expect(error.status).toBe(409);
      expect(error.message).toBe("Vous travaillez maintenant dans une autre entreprise. Rechargez la page.");
    }
    expect(client.calls).toEqual([]);
    expect(client.rpcCalls).toEqual([]);
  });

  it("refuses too when the company changes between the check and the write: the database names it, a row added elsewhere is removed (9)", async () => {
    const elsewhere = "10000000-0000-4000-8000-000000000009";
    const company = fakeClient({}, { save_tenant_client_mail_templates: { error: { code: "P0001", message: "CLIENT_MAIL_TENANT_CHANGED" } } });
    signIn(company, "admin");
    expect((await refusal(saveCompanyClientMailTemplates(TENANT, COMPANY))).status).toBe(409);

    const personal = fakeClient({
      "client_mail_personal_templates.update": [{ data: [] }],
      "client_mail_personal_templates.insert": [{ data: { tenant_id: elsewhere, ...OWN } }],
    });
    signIn(personal);
    const error = await refusal(savePersonalClientMailTemplates(TENANT, OWN));
    expect(error.status).toBe(409);
    expect(personal.calls.map((call) => call.op)).toEqual(["update", "insert", "delete"]);
    expect(personal.calls[2].filters).toEqual({ tenant_id: elsewhere, user_id: USER });
  });

  it("answers 403 when the database itself refuses the admin (3)", async () => {
    const client = fakeClient({}, { save_tenant_client_mail_templates: { error: { code: "42501", message: "TENANT_CLIENT_MAIL_TEMPLATES_ADMIN_ONLY" } } });
    signIn(client, "admin");
    const error = await refusal(saveCompanyClientMailTemplates(TENANT, COMPANY));
    expect(error.status).toBe(403);
    expect(error.message).toBe("Seuls les administrateurs de l’entreprise modifient ses modèles de mail.");
  });
});

// ---------------------------------------------------------------------------
// The preparation of one version's mail.
// ---------------------------------------------------------------------------

const BANK = { tenantName: "Tuyauterie des Rives", hydro: false, tenantId: TENANT, revision: 0, bank: null };
const PROFILE = { full_name: "Camille Durand", job_title: "Chargée d’affaires", phone: "01 23 45 67 89", work_email: "camille.durand@exemple.test" };
const CONTACT_ID = "50000000-0000-4000-8000-000000000001";
const CONTACT = { id: CONTACT_ID, first_name: "Jeanne", last_name: "Martin", email: "jeanne.martin@exemple.test" };

function versionRow(overrides: { version?: Record<string, unknown>; project?: Record<string, unknown> } = {}) {
  return {
    id: VERSION, version_number: 2, status: "draft", content_revision: 7, exclusions: null, calc_engine_version: 3,
    ...overrides.version,
    estimate_projects: {
      id: PROJECT, tenant_id: TENANT, user_id: USER, is_archived: false, name: "Centre technique des Rives",
      estimate_reference: "ABC-DEV-2612-123", client_name: "Régie des Rives", lot_name: " Réseau incendie ",
      customer_contact: CONTACT,
      ...overrides.project,
    },
  };
}

function prepare(options: {
  version?: Parameters<typeof versionRow>[0];
  document?: Record<string, unknown> | null;
  role?: Parameters<typeof signIn>[1];
  userId?: string;
  profile?: Record<string, unknown> | null;
  civility?: Answer;
} = {}) {
  const client = fakeClient({
    "estimate_versions.select": [{ data: versionRow(options.version) }],
    "customer_contacts.select": [options.civility ?? { data: { civility: "madame" } }],
    "estimate_documents.select": [{ data: options.document ?? null }],
    "profiles.select": [{ data: options.profile === undefined ? PROFILE : options.profile }],
    "client_mail_personal_templates.select": [{ data: OWN }],
    "tenant_client_mail_templates.select": [{ data: COMPANY }],
  }, { read_order_template_bank: { data: BANK } });
  signIn(client, options.role ?? "engineer", options.userId ?? USER);
  return client;
}

const READY = { status: "ready", last_error: null, file_path: "tenant/devis.pdf", published_content_revision: 7, document_filename: "ABC-DEV-2612-123_V2.pdf" };

describe("client mail preparation", () => {
  it("reads a draft as it is now: the affaire, its interlocutor, the caller and the templates (6)", async () => {
    const client = prepare();
    expect(await readClientMailPreparation(VERSION)).toEqual({
      version: { id: VERSION, number: 2, status: "draft", contentRevision: 7, documentType: "quote" },
      affaire: { id: PROJECT, name: "Centre technique des Rives", workSubject: "Réseau incendie", clientName: "Régie des Rives",
        estimateReference: "ABC-DEV-2612-123_V2" },
      contact: { civility: "madame", firstName: "Jeanne", lastName: "Martin", name: "Jeanne Martin", email: "jeanne.martin@exemple.test" },
      issuer: { name: "Camille Durand", role: "Chargée d’affaires", phone: "01 23 45 67 89", email: "camille.durand@exemple.test", isCaller: true },
      companyName: "Tuyauterie des Rives",
      pdf: { filename: "ABC-DEV-2612-123_V2.pdf", state: "missing" },
      templates: { tenant_id: TENANT, personal: OWN, company: COMPANY, can_edit_company: false, available: true },
    });
    expect(client.calls.find((call) => call.table === "estimate_versions")?.filters).toEqual({ id: VERSION, tenant_id: TENANT });
    expect(client.calls.find((call) => call.table === "estimate_documents")?.filters).toEqual({ tenant_id: TENANT, version_id: VERSION });
  });

  it("only reads: no write, no send, no freeze, no status change (5)", async () => {
    const client = prepare({ document: READY });
    await readClientMailPreparation(VERSION);
    expect(client.calls.map((call) => call.op)).toEqual(Array(client.calls.length).fill("select"));
    expect(client.calls.map((call) => call.table).sort()).toEqual(
      ["client_mail_personal_templates", "customer_contacts", "estimate_documents", "estimate_versions", "profiles", "tenant_client_mail_templates"]);
    expect(client.rpcCalls).toEqual([{ name: "read_order_template_bank", args: { p_tenant_id: TENANT } }]);
  });

  it("recognises a préchiffrage by its notice, not by a word in the text (6)", async () => {
    prepare({ version: { version: { exclusions: `${PRELIMINARY_TITLE}\n${PRELIMINARY_TEXT}\n\nHors génie civil.` } } });
    expect((await readClientMailPreparation(VERSION)).version.documentType).toBe("preliminary");
    prepare({ version: { version: { exclusions: "Hors préchiffrage des réseaux enterrés." } } });
    expect((await readClientMailPreparation(VERSION)).version.documentType).toBe("quote");
  });

  it("has no contact, reference or works when the affaire has none, and no civility it cannot rely on (6)", async () => {
    prepare({ version: { project: { customer_contact: null, estimate_reference: " ", lot_name: null, client_name: "" } } });
    const bare = await readClientMailPreparation(VERSION);
    expect(bare.contact).toBeNull();
    expect(bare.affaire).toMatchObject({ estimateReference: null, workSubject: null, clientName: null });
    expect(bare.pdf.filename).toBe("Centre_technique_des_Rives.pdf");

    prepare({ version: { project: { customer_contact: [{ ...CONTACT, first_name: null, email: " " }] } }, civility: { data: { civility: "Dr" } } });
    expect((await readClientMailPreparation(VERSION)).contact)
      .toEqual({ civility: null, firstName: null, lastName: "Martin", name: "Martin", email: null });
  });

  it("greets without a civility where the column is not installed yet or cannot be read, and reads it apart from the version (10)", async () => {
    for (const error of [{ code: "42703", message: "column customer_contacts.civility does not exist" }, { code: "57014", message: "timeout" }]) {
      const client = prepare({ civility: { error } });
      const preparation = await readClientMailPreparation(VERSION);
      expect(preparation.contact).toEqual({ civility: null, firstName: "Jeanne", lastName: "Martin", name: "Jeanne Martin", email: "jeanne.martin@exemple.test" });
      expect(client.calls.find((call) => call.table === "estimate_versions")?.columns).not.toContain("civility");
      expect(client.calls.find((call) => call.table === "customer_contacts"))
        .toEqual({ table: "customer_contacts", op: "select", columns: "civility", filters: { tenant_id: TENANT, id: CONTACT_ID } });
    }
    const without = prepare({ version: { project: { customer_contact: null } } });
    await readClientMailPreparation(VERSION);
    expect(without.calls.some((call) => call.table === "customer_contacts")).toBe(false);
  });

  it("reads the few fields of an issued copy by their paths, and none of it for a draft (11)", async () => {
    const draft = prepare({ document: READY });
    await readClientMailPreparation(VERSION);
    expect(draft.calls.find((call) => call.table === "estimate_documents")?.columns)
      .toBe("status, last_error, file_path, published_content_revision, document_filename");

    const issued = prepare({ version: { version: { status: "sent" } }, document: READY });
    await readClientMailPreparation(VERSION);
    const columns = issued.calls.find((call) => call.table === "estimate_documents")?.columns ?? "";
    expect(columns).toContain("project:client_contract_snapshot->project");
    expect(columns).toContain("company_name:client_contract_snapshot->company->>name");
    expect(columns).not.toMatch(/(^|, )client_contract_snapshot(,|$)/);
  });

  it("names the issuer from their work e-mail when the profile has no name, and falls back to the tenant's name (6)", async () => {
    const client = fakeClient({
      "estimate_versions.select": [{ data: versionRow() }],
      "profiles.select": [{ data: { full_name: null, job_title: null, phone: null, work_email: "camille.durand@exemple.test" } }],
    }, { read_order_template_bank: { error: { code: "42501", message: "refused" } } });
    signIn(client);
    const preparation = await readClientMailPreparation(VERSION);
    expect(preparation.issuer).toEqual({ name: "Camille DURAND", role: null, phone: null, email: "camille.durand@exemple.test", isCaller: true });
    expect(preparation.companyName).toBe("Tuyauterie fictive");
  });

  it("tells whether the PDF to attach is ready, older than the content, or absent (8)", async () => {
    const state = async (document: Record<string, unknown> | null, version?: Record<string, unknown>) => {
      prepare({ document, version: { version } });
      return (await readClientMailPreparation(VERSION)).pdf;
    };
    expect(await state(READY)).toEqual({ filename: "ABC-DEV-2612-123_V2.pdf", state: "ready" });
    expect(await state({ ...READY, document_filename: "Nom_fige.pdf" })).toEqual({ filename: "Nom_fige.pdf", state: "ready" });
    expect(await state({ ...READY, published_content_revision: 6, document_filename: "Ancien.pdf" }))
      .toEqual({ filename: "ABC-DEV-2612-123_V2.pdf", state: "stale" });
    expect((await state({ ...READY, status: "failed" })).state).toBe("missing");
    expect((await state({ ...READY, last_error: "Échec" })).state).toBe("missing");
    expect((await state({ ...READY, file_path: null })).state).toBe("missing");
    expect((await state({ ...READY, status: "pending" })).state).toBe("missing");
    // An issued version has one PDF, its own: an older or absent copy is not « to regenerate ».
    expect((await state({ ...READY, published_content_revision: 6 }, { status: "sent" })).state).toBe("missing");
  });

  const SNAPSHOT = {
    project: { name: "Centre technique (émis)", estimateReference: "ABC-DEV-2612-100_V2", clientName: "Régie émise",
      clientContact: { name: "Jeanne Martin", email: "jeanne.emise@exemple.test" } },
    issuer: { userId: OTHER_USER, displayName: "Paul Fictif", displayRole: "Directeur", phone: "01 00 00 00 00", email: "paul.fictif@exemple.test" },
    company: { name: "Société émettrice" },
  };
  /** The parts of the issued copy as the read's JSON paths answer them. */
  const copyColumns = (snapshot: typeof SNAPSHOT | { project: unknown; issuer: unknown; company: { name: string } }) => ({
    project: snapshot.project, issuer: snapshot.issuer, company_name: snapshot.company.name,
  });
  const COPY = copyColumns(SNAPSHOT);

  it("repeats what an issued version froze, whatever the affaire and the caller became (7)", async () => {
    prepare({ version: { version: { status: "sent" } }, document: { ...READY, ...COPY } });
    const issued = await readClientMailPreparation(VERSION);
    expect(issued.affaire).toEqual({ id: PROJECT, name: "Centre technique (émis)", workSubject: "Réseau incendie",
      clientName: "Régie émise", estimateReference: "ABC-DEV-2612-100_V2" });
    // Still the frozen interlocutor: their civility greets, the frozen e-mail is proposed.
    expect(issued.contact).toEqual({ civility: "madame", firstName: "Jeanne", lastName: "Martin", name: "Jeanne Martin", email: "jeanne.emise@exemple.test" });
    expect(issued.issuer).toEqual({ name: "Paul Fictif", role: "Directeur", phone: "01 00 00 00 00", email: "paul.fictif@exemple.test", isCaller: false });
    expect(issued.companyName).toBe("Société émettrice");
    expect(issued.pdf).toEqual({ filename: "ABC-DEV-2612-123_V2.pdf", state: "ready" });

    // Without a stored name, the issued PDF downloads under its copy's reference, as the PDF route names it.
    prepare({ version: { version: { status: "sent" } }, document: { ...READY, document_filename: null, ...COPY } });
    expect((await readClientMailPreparation(VERSION)).pdf.filename).toBe("ABC-DEV-2612-100_V2.pdf");
    prepare({ version: { version: { status: "sent" } }, document: null });
    expect((await readClientMailPreparation(VERSION)).pdf).toEqual({ filename: "Devis_émis.pdf", state: "missing" });
  });

  it("greets without a civility once the affaire's interlocutor is no longer the frozen one, and none when none was frozen (7)", async () => {
    prepare({
      version: { version: { status: "sent" }, project: { customer_contact: { id: CONTACT_ID, first_name: "Marc", last_name: "Autre", email: "marc.autre@exemple.test" } } },
      civility: { data: { civility: "monsieur" } },
      document: { ...READY, ...COPY },
    });
    expect((await readClientMailPreparation(VERSION)).contact)
      .toEqual({ civility: null, firstName: null, lastName: "Jeanne Martin", name: "Jeanne Martin", email: "jeanne.emise@exemple.test" });

    prepare({ version: { version: { status: "sent" } },
      document: { ...READY, ...copyColumns({ ...SNAPSHOT, project: { ...SNAPSHOT.project, clientContact: null } }) } });
    expect((await readClientMailPreparation(VERSION)).contact).toBeNull();
  });

  it("knows the caller as the issuer of the version they issued, and reads a historical version without a copy live (7)", async () => {
    prepare({ version: { version: { status: "sent" } }, userId: OTHER_USER, role: "admin",
      document: { ...READY, ...COPY } });
    expect((await readClientMailPreparation(VERSION)).issuer.isCaller).toBe(true);

    prepare({ version: { version: { status: "sent" } }, document: { ...READY, project: null, issuer: null, company_name: null } });
    const historical = await readClientMailPreparation(VERSION);
    expect(historical.affaire.name).toBe("Centre technique des Rives");
    expect(historical.contact?.name).toBe("Jeanne Martin");
    expect(historical.issuer).toMatchObject({ name: "Camille Durand", isCaller: true });
  });

  it("answers « not found » to a member who does not reach the version, without reading anything else (5)", async () => {
    const client = prepare({ version: { project: { user_id: OTHER_USER } }, role: "engineer" });
    expect((await refusal(readClientMailPreparation(VERSION))).status).toBe(404);
    expect(client.calls.map((call) => call.table)).toEqual(["estimate_versions"]);

    for (const role of ["admin", "director"] as const) {
      prepare({ version: { project: { user_id: OTHER_USER } }, role });
      expect((await readClientMailPreparation(VERSION)).version.id).toBe(VERSION);
    }
  });
});
