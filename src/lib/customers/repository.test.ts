import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// TI-768: the recipient an estimate's send proposes. A draft proposes the affaire's live interlocutor; an issued version
// (a resend) the interlocutor frozen in its issued copy, read in the tenant, its e-mail alone through a JSON path.
vi.mock("server-only", () => ({}));

import { readProposedRecipientEmail, type CustomerScope } from "@/lib/customers/repository";

type Read = { table: string; columns: string; filters: Array<[string, unknown]> };

/**
 * The columns PostgREST answers for a row: a JSON path (`alias:column->key->>key`) is followed in the stored JSON, `->>`
 * giving its text, or null where the path stops; a select without paths answers the row as stored.
 */
function selected(row: Record<string, unknown>, columns: string): Record<string, unknown> {
  if (!columns.includes("->")) return row;
  return Object.fromEntries(columns.split(",").map((column) => column.trim()).map((column) => {
    const [alias, path] = column.includes(":") ? column.split(":") : [column, column];
    const [base, ...keys] = path.split(/->>?/);
    let value: unknown = row[base];
    for (const key of keys) value = typeof value === "object" && value !== null ? (value as Record<string, unknown>)[key] : undefined;
    if (value === undefined || value === null) return [alias, null];
    return [alias, path.includes("->>") && typeof value !== "string" ? JSON.stringify(value) : value];
  }));
}

type Failure = { error: unknown } | { thrown: unknown };

function fakeScope(rows: Record<string, unknown>, failure?: Failure): { scope: CustomerScope; reads: Read[] } {
  const reads: Read[] = [];
  const from = (table: string) => {
    const read: Read = { table, columns: "", filters: [] };
    reads.push(read);
    const self = {
      select: (columns: string) => { read.columns = columns; return self; },
      eq: (column: string, value: unknown) => { read.filters.push([column, value]); return self; },
      maybeSingle: async () => {
        if (failure && "thrown" in failure) throw failure.thrown;
        if (failure) return { data: null, error: failure.error };
        const row = rows[table] as Record<string, unknown> | null | undefined;
        return { data: row ? selected(row, read.columns) : null, error: null };
      },
    };
    return self;
  };
  return { scope: { supabase: { from } as unknown as CustomerScope["supabase"], tenantId: "tenant-a" }, reads };
}

const LIVE = { id: "project-1", customer_contact: { id: "contact-1", first_name: "Marc", last_name: "Fictif", job_title: null,
  phone: null, email: " marc.nouveau@example.test " } };
const frozen = (version: number, project: Record<string, unknown>) => ({ client_contract_version: version,
  client_contract_snapshot: { schemaVersion: version, project: { name: "Résidence fictive", clientName: "Ateliers Fictifs", ...project } } });
const LEA = { name: "Léa Fictive", jobTitle: null, phone: null, email: "lea.emission@example.test" };

const ISSUED_COLUMNS = "client_contract_version, contact_email:client_contract_snapshot->project->clientContact->>email";

describe("the recipient an estimate's send proposes (TI-768)", () => {
  let warn: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    vi.clearAllMocks();
    warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  });
  afterEach(() => warn.mockRestore());

  it("proposes the affaire's live interlocutor for a draft, without reading any issued copy", async () => {
    const { scope, reads } = fakeScope({ estimate_projects: LIVE, estimate_documents: frozen(2, { clientContact: LEA }) });
    expect(await readProposedRecipientEmail(scope, { projectId: "project-1", version: { id: "version-1", status: "draft" } }))
      .toBe("marc.nouveau@example.test");
    expect(reads.map((read) => read.table)).toEqual(["estimate_projects"]);
    expect(reads[0].filters).toEqual(expect.arrayContaining([["tenant_id", "tenant-a"], ["id", "project-1"]]));
  });

  it("proposes the interlocutor frozen in the issued copy for a resend, whatever the affaire's is now", async () => {
    for (const [contract, status] of [[2, "sent"], [1, "accepted"]] as const) {
      const { scope, reads } = fakeScope({ estimate_projects: LIVE,
        estimate_documents: frozen(contract, { clientContact: { ...LEA, email: " lea.emission@example.test " } }) });
      expect(await readProposedRecipientEmail(scope, { projectId: "project-1", version: { id: "version-1", status } }))
        .toBe("lea.emission@example.test");
      // The e-mail alone, never the whole copy; in the tenant.
      expect(reads).toEqual([{ table: "estimate_documents", columns: ISSUED_COLUMNS,
        filters: [["tenant_id", "tenant-a"], ["version_id", "version-1"]] }]);
    }
    expect(warn).not.toHaveBeenCalled();
  });

  it("proposes nothing for a resend whose copy froze no interlocutor, no e-mail, or cannot be read", async () => {
    const copies = [
      frozen(2, {}),
      frozen(2, { clientContact: { ...LEA, email: null } }),
      frozen(2, { clientContact: { ...LEA, email: "   " } }),
      frozen(2, { clientContact: { ...LEA, email: "lea emission@example.test" } }),
      frozen(2, { clientContact: { ...LEA, email: 42 } }),
      // A contract that froze no interlocutor at this path.
      frozen(3, { clientContact: LEA }),
      { client_contract_version: 2, client_contract_snapshot: { invalid: true } },
      { client_contract_version: null, client_contract_snapshot: null },
      null,
    ];
    for (const copy of copies) {
      const { scope } = fakeScope({ estimate_projects: LIVE, estimate_documents: copy });
      expect(await readProposedRecipientEmail(scope, { projectId: "project-1", version: { id: "version-1", status: "sent" } }))
        .toBeNull();
    }
    expect(warn).not.toHaveBeenCalled();
  });

  it("proposes nothing when a read fails, and logs one line with the error's name and code, never its message", async () => {
    const message = "row of lea.emission@example.test refused";
    const cases: Array<{ status: string; failure: Failure; read: string; logged: Record<string, string> }> = [
      { status: "sent", failure: { error: { message, code: "42501", details: message } }, read: "issued_offer_contact",
        logged: { name: "Error", code: "42501" } },
      { status: "sent", failure: { thrown: Object.assign(new TypeError(message), { code: "fetch failed: " + message }) },
        read: "issued_offer_contact", logged: { name: "TypeError" } },
      { status: "draft", failure: { error: { name: "PostgrestError", message, code: "PGRST301" } }, read: "affaire_contact",
        logged: { name: "PostgrestError", code: "PGRST301" } },
    ];
    for (const { status, failure, read, logged } of cases) {
      warn.mockClear();
      const { scope } = fakeScope({ estimate_projects: LIVE, estimate_documents: frozen(2, { clientContact: LEA }) }, failure);
      expect(await readProposedRecipientEmail(scope, { projectId: "project-1", version: { id: "version-1", status } }))
        .toBeNull();
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledWith("customer_recipient_read_failed", { read, ...logged });
      expect(JSON.stringify(warn.mock.calls)).not.toContain("example.test");
    }
  });
});
