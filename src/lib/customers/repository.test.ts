import { beforeEach, describe, expect, it, vi } from "vitest";

// TI-768: the recipient an estimate's send proposes. A draft proposes the affaire's live interlocutor; an issued version
// (a resend) the interlocutor frozen in its issued copy, read in the tenant. The strict parsers of the copy are replaced
// by stand-ins that answer the snapshot's project, or refuse it, as they would.
const { parse1, parse2 } = vi.hoisted(() => {
  const strict = (value: unknown) => {
    if (typeof value !== "object" || value === null || (value as { invalid?: boolean }).invalid) throw new Error("invalid copy");
    return value;
  };
  return { parse1: vi.fn(strict), parse2: vi.fn(strict) };
});
vi.mock("server-only", () => ({}));
vi.mock("@/lib/estimates/offer-contract", () => ({ parseClientContractSnapshot: parse1 }));
vi.mock("@/lib/estimates/offer-contract-v2-parser", () => ({ parseClientContract2Snapshot: parse2 }));

import { readProposedRecipientEmail, type CustomerScope } from "@/lib/customers/repository";

type Read = { table: string; columns: string; filters: Array<[string, unknown]> };

function fakeScope(rows: Record<string, unknown>): { scope: CustomerScope; reads: Read[] } {
  const reads: Read[] = [];
  const from = (table: string) => {
    const read: Read = { table, columns: "", filters: [] };
    reads.push(read);
    const self = {
      select: (columns: string) => { read.columns = columns; return self; },
      eq: (column: string, value: unknown) => { read.filters.push([column, value]); return self; },
      maybeSingle: async () => ({ data: rows[table] ?? null, error: null }),
    };
    return self;
  };
  return { scope: { supabase: { from } as unknown as CustomerScope["supabase"], tenantId: "tenant-a" }, reads };
}

const LIVE = { id: "project-1", customer_contact: { id: "contact-1", first_name: "Marc", last_name: "Fictif", job_title: null,
  phone: null, email: " marc.nouveau@example.test " } };
const frozen = (version: 1 | 2, project: Record<string, unknown>) => ({ client_contract_version: version,
  client_contract_snapshot: { schemaVersion: version, project: { name: "Résidence fictive", clientName: "Ateliers Fictifs", ...project } } });
const LEA = { name: "Léa Fictive", jobTitle: null, phone: null, email: "lea.emission@example.test" };

describe("the recipient an estimate's send proposes (TI-768)", () => {
  beforeEach(() => vi.clearAllMocks());

  it("proposes the affaire's live interlocutor for a draft, without reading any issued copy", async () => {
    const { scope, reads } = fakeScope({ estimate_projects: LIVE, estimate_documents: frozen(2, { clientContact: LEA }) });
    expect(await readProposedRecipientEmail(scope, { projectId: "project-1", version: { id: "version-1", status: "draft" } }))
      .toBe("marc.nouveau@example.test");
    expect(reads.map((read) => read.table)).toEqual(["estimate_projects"]);
    expect(reads[0].filters).toEqual(expect.arrayContaining([["tenant_id", "tenant-a"], ["id", "project-1"]]));
  });

  it("proposes the interlocutor frozen in the issued copy for a resend, whatever the affaire's is now", async () => {
    for (const [contract, status] of [[2, "sent"], [1, "accepted"]] as const) {
      const { scope, reads } = fakeScope({ estimate_projects: LIVE, estimate_documents: frozen(contract, { clientContact: LEA }) });
      expect(await readProposedRecipientEmail(scope, { projectId: "project-1", version: { id: "version-1", status } }))
        .toBe("lea.emission@example.test");
      expect(reads).toEqual([{ table: "estimate_documents", columns: "client_contract_version, client_contract_snapshot",
        filters: [["tenant_id", "tenant-a"], ["version_id", "version-1"]] }]);
    }
    expect(parse2).toHaveBeenCalledTimes(1);
    expect(parse1).toHaveBeenCalledTimes(1);
  });

  it("proposes nothing for a resend whose copy froze no interlocutor, no e-mail, or cannot be read", async () => {
    const copies = [
      frozen(2, {}),
      frozen(2, { clientContact: { ...LEA, email: null } }),
      { client_contract_version: 2, client_contract_snapshot: { invalid: true } },
      { client_contract_version: null, client_contract_snapshot: null },
      null,
    ];
    for (const copy of copies) {
      const { scope } = fakeScope({ estimate_projects: LIVE, estimate_documents: copy });
      expect(await readProposedRecipientEmail(scope, { projectId: "project-1", version: { id: "version-1", status: "sent" } }))
        .toBeNull();
    }
  });
});
