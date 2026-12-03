import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/affaires/access-server", () => ({ requireAffaireAccess: vi.fn() }));
vi.mock("@/lib/supabase/service-role", () => ({ createServiceRoleClient: vi.fn() }));
vi.mock("./personal-item-template-server", () => ({ listPersonalItemTemplates: vi.fn(), readPersonalItemTemplate: vi.fn() }));

import { createHash } from "node:crypto";

import { requireAffaireAccess } from "@/lib/affaires/access-server";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { acceptItemListProposal, addItemListPoste, applyPersonalTemplateToAffaire, loadAffaireItemList,
  readSealedItemListItems, resolveSealableItemList } from "./item-list-server";
import { sealedMeasuringOrder } from "./item-list-seal-server";
import { listPersonalItemTemplates, readPersonalItemTemplate } from "./personal-item-template-server";
import { posteOriginKey } from "./poste-list";


/** A client whose tables and functions answer only when named: any other read throws (it was not expected). */
function client(tables: Record<string, unknown[]>, rpc: Record<string, unknown> = {},
  expectedFilters: Record<string, Record<string, unknown>> = {}) {
  const reads: string[] = [];
  const from = (table: string) => {
    if (!(table in tables)) throw new Error(`Unexpected read of ${table}.`);
    reads.push(table);
    const data = tables[table];
    const filters: Record<string, unknown> = {};
    const reply = () => {
      if (expectedFilters[table]) expect(filters).toMatchObject(expectedFilters[table]);
      return { data, error: null, count: data.length };
    };
    const builder: Record<string, unknown> = {};
    for (const method of ["select", "in", "is", "gte", "order", "limit", "abortSignal"]) builder[method] = () => builder;
    builder.eq = (column: string, value: unknown) => { filters[column] = value; return builder; };
    builder.range = () => Promise.resolve(reply());
    builder.maybeSingle = () => Promise.resolve({ data: reply().data[0] ?? null, error: null });
    builder.then = (resolve: (value: ReturnType<typeof reply>) => unknown) => Promise.resolve(reply()).then(resolve);
    return builder;
  };
  const call = (name: string) => {
    if (!(name in rpc)) throw new Error(`Unexpected call of ${name}.`);
    reads.push(`rpc:${name}`);
    return Promise.resolve({ data: rpc[name], error: null });
  };
  return { reads, client: { from, rpc: call } as never };
}

const stamped = "2026-11-21T09:00:00Z";
const OWNER = "aaaaaaaa-0000-4000-8000-000000000001";

/**
 * One affaire's list in the database, as record_takeoff_list_revision keeps it (20261121230719_takeoff_item_lists.sql):
 * under the list's lock, a gesture's key already recorded answers with its revision when the gesture is the same, with a
 * conflict otherwise; a new gesture must name the latest revision. Every read sees what is recorded when it runs. `hold`:
 * the first call that reaches that point (the list's write function, or a read of its stored revisions) waits there
 * until `release`; `held` resolves when it arrives.
 */
function listDatabase(hold: "record" | "history" | "registry-page", options: {
  armed?: boolean; mayWrite?: boolean; changeDpgfDuringRead?: boolean;
} = {}) {
  type Revision = { id: string; revision: number; cause: string; sources: unknown; item_count: number; content_sha256: string;
    created_by: string; created_at: string; intent_key: string; gesture_sha256: string };
  const revisions: Revision[] = [];
  const entries = new Map<string, Array<{ item_id: string; source_key: string }>>();
  const registry: Array<{ source_key: string; item_id: string; kind: "origin"; accepted_in_revision: number; accepted_by: string;
    accepted_at: string }> = [];
  let reached!: () => void;
  const held = new Promise<void>((resolve) => { reached = resolve; });
  let release!: () => void;
  const released = new Promise<void>((resolve) => { release = resolve; });
  // Unarmed, nothing waits until `arm` (the list's earlier revisions are recorded first).
  let waited = options.armed === false;
  let dpgfGeneration = DPGF_GENERATION;
  const wait = async (point: typeof hold) => {
    if (point !== hold || waited) return;
    waited = true;
    reached();
    await released;
  };
  const rows = (table: string, filters: Record<string, unknown>): unknown[] => {
    if (["takeoff_list_revisions", "takeoff_list_item_sources", "dpgf_imports", "affaire_intake_documents"].includes(table)) {
      expect(filters).toMatchObject({ tenant_id: "tenant", project_id: "project" });
    }
    if (table === "takeoff_item_template_versions") {
      expect(filters).toMatchObject({ tenant_id: "tenant", template_key: "plomberie" });
    }
    switch (table) {
      case "takeoff_list_revisions": return revisions.filter((row) => filters.intent_key === undefined || row.intent_key === filters.intent_key)
        .sort((left, right) => right.revision - left.revision);
      case "takeoff_list_revision_entries": {
        expect(revisions.some(({ id }) => id === filters.revision_id)).toBe(true);
        return entries.get(filters.revision_id as string) ?? [];
      }
      case "takeoff_list_item_sources": return registry;
      case "profiles": return [];
      // No DPGF and no published template: the list comes from the template shipped with the application.
      case "dpgf_imports": case "takeoff_item_template_versions": return [];
      case "affaire_intake_documents": {
        // A DPGF write becomes visible after the source query has taken its snapshot.
        if (options.changeDpgfDuringRead) dpgfGeneration = "aaaaaaaa-0000-4000-8000-000000000095";
        return [];
      }
      default: throw new Error(`Unexpected read of ${table}.`);
    }
  };
  const from = (table: string) => {
    const filters: Record<string, unknown> = {};
    let limit = Infinity;
    const read = async (range?: [number, number]) => {
      if (table === "takeoff_list_revisions" && filters.intent_key === undefined) await wait("history");
      // A later page of the affaire's registry of origins (PostgREST serves 1,000 rows a page).
      if (table === "takeoff_list_item_sources" && range && range[0] > 0) await wait("registry-page");
      const all = rows(table, filters);
      return { data: range ? all.slice(range[0], range[1] + 1) : all.slice(0, limit), error: null, count: all.length };
    };
    const builder: Record<string, unknown> = {};
    for (const method of ["select", "in", "is", "gte", "order", "abortSignal"]) builder[method] = () => builder;
    builder.eq = (column: string, value: unknown) => { filters[column] = value; return builder; };
    builder.limit = (count: number) => { limit = count; return builder; };
    builder.range = (start: number, end: number) => read([start, end]);
    builder.maybeSingle = async () => ({ data: (await read()).data[0] ?? null, error: null });
    builder.then = (resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) => read().then(resolve, reject);
    return builder;
  };
  const rpc = async (name: string, args: Record<string, unknown>) => {
    if (name === "read_takeoff_item_list_dpgf_generation") {
      expect(args).toEqual({ p_tenant_id: "tenant", p_project_id: "project" });
      return { data: dpgfGeneration, error: null };
    }
    expect(args).toMatchObject({ p_tenant_id: "tenant", p_project_id: "project", p_actor: OWNER });
    if (name === "takeoff_item_list_may_write") return { data: options.mayWrite ?? true, error: null };
    if (name === "record_takeoff_personal_template_list_revision") {
      expect(args).toMatchObject({ p_template_id: PERSONAL_ID, p_template_revision: 2 });
      if (Object.hasOwn(args, "p_dpgf_generation") && args.p_dpgf_generation !== dpgfGeneration) {
        return { data: null, error: { code: "40001", message: "TAKEOFF_ITEM_LIST_DPGF_CHANGED" } };
      }
    } else if (name !== "record_takeoff_list_revision" || (args.p_sources as { templateScope?: string }).templateScope === "personal") {
      throw new Error(`Unexpected call of ${name}.`);
    }
    await wait("record");
    const existing = revisions.find((row) => row.intent_key === args.p_intent_key);
    if (existing) {
      return existing.gesture_sha256 === args.p_gesture_sha256
        ? { data: [{ revision_id: existing.id, revision: existing.revision, content_sha256: existing.content_sha256, replayed: true }],
          error: null }
        : { data: null, error: { code: "23505", message: "TAKEOFF_ITEM_LIST_INTENT_CONFLICT" } };
    }
    const latest = revisions.reduce((highest, row) => Math.max(highest, row.revision), 0);
    if (latest !== args.p_expected_revision) return { data: null, error: { code: "40001", message: "TAKEOFF_ITEM_LIST_STALE" } };
    const list = args.p_entries as Array<{ item_id: string; source_key: string }>;
    const row = { id: `aaaaaaaa-0000-4000-8000-00000000010${latest + 1}`, revision: latest + 1, cause: args.p_cause as string,
      sources: args.p_sources, item_count: list.length, content_sha256: createHash("sha256").update(JSON.stringify(list)).digest("hex"),
      created_by: args.p_actor as string, created_at: stamped, intent_key: args.p_intent_key as string,
      gesture_sha256: args.p_gesture_sha256 as string };
    revisions.push(row);
    entries.set(row.id, list);
    for (const entry of list) {
      if (!registry.some(({ source_key }) => source_key === entry.source_key)) {
        registry.push({ source_key: entry.source_key, item_id: entry.item_id, kind: "origin", accepted_in_revision: row.revision,
          accepted_by: row.created_by, accepted_at: stamped });
      }
    }
    return { data: [{ revision_id: row.id, revision: row.revision, content_sha256: row.content_sha256, replayed: false }], error: null };
  };
  return { client: { from, rpc } as never, revisions, entries, registry, held, release, arm: () => { waited = false; } };
}

const DPGF_GENERATION = "aaaaaaaa-0000-4000-8000-000000000090";
const PERSONAL_ID = "aaaaaaaa-0000-4000-8000-000000000091";
const PERSONAL_TEMPLATE = {
  id: PERSONAL_ID,
  revision: 2,
  definition: { contract: 1 as const, title: "Essais des réseaux", families: [{
    id: "pompes", title: "Pompes", lines: [{
      id: "pompe-essai", label: "Pompe d’essai", expectedUnit: "u", measurementBasis: "Par appareil",
      qualifiers: { network: "Essai" }, synonyms: ["Pompe de test"],
    }],
  }] },
};
const PERSONAL_REQUEST = {
  expectedRevision: 0, templateId: PERSONAL_ID, templateRevision: 2, intentKey: "aaaaaaaa-0000-4000-8000-000000000092",
};

function personalAffaire(mayWrite = true, changeDpgfDuringRead = false) {
  const database = listDatabase("record", { armed: false, mayWrite, changeDpgfDuringRead });
  const context = { userId: OWNER, tenantId: "tenant", tenantRole: "engineer", supabase: database.client };
  vi.mocked(requireAffaireAccess).mockResolvedValue({ context, project: { id: "project", user_id: OWNER } } as never);
  vi.mocked(createServiceRoleClient).mockReturnValue(database.client);
  return { context, database };
}

beforeEach(() => vi.clearAllMocks());

describe("a personal template applied to an affaire", () => {
  it("keeps the saved title, version and postes when the owner edits and deletes the private source", async () => {
    const { context, database } = personalAffaire();
    vi.mocked(listPersonalItemTemplates).mockResolvedValue([{ id: PERSONAL_ID, title: "Essais des réseaux", revision: 2 }]);
    vi.mocked(readPersonalItemTemplate).mockResolvedValue(PERSONAL_TEMPLATE);

    const chooser = await loadAffaireItemList("project", { includePersonalTemplates: true });
    expect(chooser.personalTemplates).toEqual([{ id: PERSONAL_ID, title: "Essais des réseaux", revision: 2 }]);
    expect(listPersonalItemTemplates).toHaveBeenCalledWith(context);
    const receipt = await applyPersonalTemplateToAffaire("project", PERSONAL_REQUEST);
    expect(receipt).toMatchObject({ revision: 1, replayed: false });
    expect(readPersonalItemTemplate).toHaveBeenCalledWith(context, PERSONAL_ID);
    expect(database.revisions[0]?.sources).toEqual({
      kind: "template", templateScope: "personal", title: "Essais des réseaux", version: 2, fallback: true,
    });
    expect(JSON.stringify([...database.entries.values()])).not.toContain(PERSONAL_ID);

    vi.mocked(readPersonalItemTemplate).mockResolvedValue({ ...PERSONAL_TEMPLATE, revision: 3,
      definition: { ...PERSONAL_TEMPLATE.definition, title: "Correction privée" } });
    const copied = await loadAffaireItemList("project");
    expect(copied).toMatchObject({ proposal: null, originLine: "Gabarit personnel appliqué · Essais des réseaux · version 2.",
      current: { items: [{ label: "Pompe d’essai", expectedUnit: "u", referenceQuantity: null }],
        personalTemplate: { title: "Essais des réseaux", version: 2 } } });
    expect(copied.personalTemplates).toBeUndefined();
    expect(JSON.stringify(copied)).not.toContain(PERSONAL_ID);

    vi.mocked(readPersonalItemTemplate).mockResolvedValue(null);
    const sealed = await resolveSealableItemList(database.client, { tenantId: "tenant", projectId: "project", payerId: OWNER, plans: [] });
    expect(sealed).toMatchObject({ order: { list: { revision_id: receipt.revisionId, revision: 1, item_count: 1 } },
      items: [{ label: "Pompe d’essai" }] });
    await expect(applyPersonalTemplateToAffaire("project", PERSONAL_REQUEST)).resolves.toEqual({ ...receipt, replayed: true });
    expect(readPersonalItemTemplate).toHaveBeenCalledTimes(1);
    expect(database.revisions).toHaveLength(1);
  });

  it("refuses to record a personal fallback if the DPGF changes after its projection was read", async () => {
    const { database } = personalAffaire(true, true);
    vi.mocked(readPersonalItemTemplate).mockResolvedValue(PERSONAL_TEMPLATE);
    await expect(applyPersonalTemplateToAffaire("project", PERSONAL_REQUEST)).rejects.toMatchObject({
      status: 409, code: "TAKEOFF_ITEM_LIST_DPGF_CHANGED",
    });
    expect(database.revisions).toHaveLength(0);
  });

  it("keeps hand-added postes when a personal template replaces the source of an existing list", async () => {
    const { database } = personalAffaire();
    vi.mocked(readPersonalItemTemplate).mockResolvedValue(PERSONAL_TEMPLATE);
    const added = await addItemListPoste("project", { expectedRevision: 0, intentKey: "aaaaaaaa-0000-4000-8000-000000000093",
      label: "Purge manuelle", expectedUnit: "u", measurementBasis: null, qualifiers: {}, sectionOfItemId: null });
    await applyPersonalTemplateToAffaire("project", { ...PERSONAL_REQUEST, expectedRevision: added.revision });
    const list = await loadAffaireItemList("project");
    expect(list.current?.items.map(({ label, origin }) => [label, origin.kind]))
      .toEqual([["Pompe d’essai", "template"], ["Purge manuelle", "manual"]]);
    expect(database.revisions.map(({ cause }) => cause)).toEqual(["initial", "item_added", "proposal"]);
  });

  it.each([
    { mayWrite: false, template: PERSONAL_TEMPLATE, status: 403, lookup: 0 },
    { mayWrite: true, template: null, status: 404, lookup: 1 },
    { mayWrite: true, template: { ...PERSONAL_TEMPLATE, revision: 3 }, status: 409, lookup: 1 },
  ])("returns $status without recording a revision if the selected private template cannot be applied",
    async ({ mayWrite, template, status, lookup }) => {
      const { database } = personalAffaire(mayWrite);
      vi.mocked(readPersonalItemTemplate).mockResolvedValue(template);
      await expect(applyPersonalTemplateToAffaire("project", PERSONAL_REQUEST)).rejects.toMatchObject({ status });
      expect(readPersonalItemTemplate).toHaveBeenCalledTimes(lookup);
      expect(database.revisions).toHaveLength(0);
    });
});

const importRow = { id: "import-a", filename: "plomberie.csv", source_format: "csv", status: "completed", row_count: 1 };

describe("launch admission after a template copy", () => {
  it.each(["personal", "company"] as const)("keeps a sealed %s revision when a DPGF becomes usable", async (templateScope) => {
    const scope = { tenantId: "tenant", projectId: "project" };
    const revision = { id: "rev-1", revision: 1, cause: "initial", item_count: 1,
      content_sha256: "c".repeat(64), created_by: OWNER, created_at: stamped, intent_key: PERSONAL_REQUEST.intentKey,
      sources: { kind: "template", title: "Essais des réseaux", version: 2, fallback: true,
        ...(templateScope === "personal" && { templateScope }) } };
    const origin = { kind: "template" as const, templateId: "depuis-gabarit", version: 2, familyId: "pompes", lineId: "pompe-essai" };
    const entry = { item_id: "aaaaaaaa-0000-4000-8000-000000000094", position: 0, source_key: posteOriginKey(origin),
      label: "Pompe d’essai", expected_unit: "u", measurement_basis: null, qualifiers: {}, sections: [], synonyms: [],
      origin, reference_quantity: null };
    const imports: typeof importRow[] = [];
    const fixture = client({
      takeoff_list_revisions: [revision], takeoff_list_revision_entries: [entry], takeoff_list_item_sources: [],
      dpgf_imports: imports, affaire_intake_documents: [], takeoff_item_template_versions: [],
      dpgf_mappings: [{ id: "mapping", status: "validated", column_mapping: {}, created_at: stamped, updated_at: stamped }],
      dpgf_rows_raw: [{ id: "raw", row_index: 0, structure: null, provenance: null }],
      dpgf_rows_mapped: [{ id: "mapped", raw_row_id: "raw", designation: "Lavabo DPGF", unit: "u", quantity: 2 }],
    }, { takeoff_item_list_order_is_active: true, read_takeoff_item_list_dpgf_generation: DPGF_GENERATION,
      read_dpgf_import_confirmation: [], takeoff_item_list_notes_key: "a".repeat(64) }, {
      takeoff_list_revisions: { tenant_id: "tenant", project_id: "project" },
      takeoff_list_item_sources: { tenant_id: "tenant", project_id: "project" },
      takeoff_list_revision_entries: { revision_id: revision.id },
      dpgf_imports: { tenant_id: "tenant", project_id: "project" },
      affaire_intake_documents: { tenant_id: "tenant", project_id: "project", document_kind: "dpgf" },
      dpgf_mappings: { tenant_id: "tenant", import_id: importRow.id },
      dpgf_rows_raw: { tenant_id: "tenant", import_id: importRow.id },
      dpgf_rows_mapped: { tenant_id: "tenant", import_id: importRow.id, status: "mapped" },
    });

    const admit = () => sealedMeasuringOrder(fixture.client, { ...scope, perPlan: true, payerId: OWNER, plans: [] });
    const first = await admit();
    expect(first).toMatchObject({ order: { kind: "item_list", version: 2, list: { revision_id: revision.id, revision: 1 } },
      items: [{ label: entry.label }] });
    imports.push(importRow);
    await expect(admit()).resolves.toEqual(templateScope === "personal" ? { blocked: "ITEM_LIST_TO_PREPARE" } : first);
    await expect(readSealedItemListItems(fixture.client, { ...scope, revisionId: revision.id, itemCount: 1 }))
      .resolves.toMatchObject([{ label: entry.label, origin }]);
  });
});

describe("the item list of an affaire", () => {
  it("gives a reader the DPGF's list even when the reader's session cannot see the import", async () => {
    // The member's session (RLS) sees no import: an engineer owner of an affaire whose DPGF an administrator uploaded.
    const member = client({ takeoff_list_revisions: [], profiles: [] });
    const service = client({
      dpgf_imports: [importRow], affaire_intake_documents: [],
      dpgf_mappings: [{ id: "mapping", status: "validated", column_mapping: {}, created_at: stamped, updated_at: stamped }],
      dpgf_rows_raw: [{ id: "raw", row_index: 0, structure: null, provenance: null }],
      dpgf_rows_mapped: [{ id: "mapped", raw_row_id: "raw", designation: "Lavabo", unit: "u", quantity: 2 }],
    }, { read_dpgf_import_confirmation: [], takeoff_item_list_notes_key: "a".repeat(64),
      takeoff_item_list_may_write: false });
    vi.mocked(requireAffaireAccess).mockResolvedValue({
      context: { userId: "engineer", tenantId: "tenant", tenantRole: "engineer", supabase: member.client },
      project: { id: "project", user_id: "engineer" },
    } as never);
    vi.mocked(createServiceRoleClient).mockReturnValue(service.client);

    const list = await loadAffaireItemList("project");
    expect(list).toMatchObject({ canWrite: false, current: null, sources: { kind: "dpgf", filename: "plomberie.csv" },
      proposal: { cause: "initial", items: [{ label: "Lavabo" }] } });
    expect(member.reads).not.toContain("dpgf_imports");
    expect(service.reads).toContain("dpgf_imports");
  });

  it("keeps a usable DPGF authoritative even when the writer can read the selected personal template", async () => {
    const service = client({
      takeoff_list_revisions: [], dpgf_imports: [importRow], affaire_intake_documents: [],
      dpgf_mappings: [{ id: "mapping", status: "validated", column_mapping: {}, created_at: stamped, updated_at: stamped }],
      dpgf_rows_raw: [{ id: "raw", row_index: 0, structure: null, provenance: null }],
      dpgf_rows_mapped: [{ id: "mapped", raw_row_id: "raw", designation: "Lavabo", unit: "u", quantity: 2 }],
    }, { read_dpgf_import_confirmation: [], takeoff_item_list_notes_key: "a".repeat(64), takeoff_item_list_may_write: true,
      read_takeoff_item_list_dpgf_generation: DPGF_GENERATION }, {
      dpgf_imports: { tenant_id: "tenant", project_id: "project" },
      affaire_intake_documents: { tenant_id: "tenant", project_id: "project", document_kind: "dpgf" },
      dpgf_mappings: { tenant_id: "tenant", import_id: importRow.id },
      dpgf_rows_raw: { tenant_id: "tenant", import_id: importRow.id },
      dpgf_rows_mapped: { tenant_id: "tenant", import_id: importRow.id, status: "mapped" },
      takeoff_list_revisions: { tenant_id: "tenant", project_id: "project" },
    });
    const member = client({ takeoff_list_revisions: [], profiles: [] });
    vi.mocked(requireAffaireAccess).mockResolvedValue({
      context: { userId: OWNER, tenantId: "tenant", tenantRole: "engineer", supabase: member.client },
      project: { id: "project", user_id: OWNER },
    } as never);
    vi.mocked(createServiceRoleClient).mockReturnValue(service.client);
    vi.mocked(readPersonalItemTemplate).mockResolvedValue(PERSONAL_TEMPLATE);
    const view = await loadAffaireItemList("project", { includePersonalTemplates: true });
    expect(view.proposal?.items.map(({ label }) => label)).toEqual(["Lavabo"]);
    expect(view.personalTemplates).toBeUndefined();
    await expect(applyPersonalTemplateToAffaire("project", PERSONAL_REQUEST)).rejects.toMatchObject({
      status: 409, code: "TAKEOFF_ITEM_LIST_DPGF_AVAILABLE",
    });
  });

  it("sends no digest of an import's notes to the browser", async () => {
    const member = client({ takeoff_list_revisions: [], profiles: [] });
    const service = client({
      dpgf_imports: [importRow], affaire_intake_documents: [],
      dpgf_mappings: [{ id: "mapping", status: "validated", column_mapping: {}, created_at: stamped, updated_at: stamped }],
      dpgf_rows_raw: [{ id: "raw", row_index: 0, structure: null, provenance: null }],
      dpgf_rows_mapped: [{ id: "mapped", raw_row_id: "raw", designation: "Lavabo", unit: "u", quantity: 2,
        notes: "PU négocié 85 € HT" }],
    }, { read_dpgf_import_confirmation: [], takeoff_item_list_notes_key: "a".repeat(64),
      takeoff_item_list_may_write: false });
    vi.mocked(requireAffaireAccess).mockResolvedValue({
      context: { userId: "director", tenantId: "tenant", tenantRole: "director", supabase: member.client },
      project: { id: "project", user_id: "engineer" },
    } as never);
    vi.mocked(createServiceRoleClient).mockReturnValue(service.client);
    const list = await loadAffaireItemList("project");
    expect(list.proposal?.items.map(({ label }) => label)).toEqual(["Lavabo"]);
    expect(JSON.stringify(list)).not.toMatch(/measurementNotesDigest|factsDigest|négocié/);
  });

  // A change of the DPGF row's notes is told on its own, even beside another change, never by its digest or its text.
  it.each([
    ["the notes and the unit change", "PU négocié 85 € HT", true],
    ["only the unit changes", null, false],
  ] as const)("tells a reader whether a row's notes changed when %s", async (_case, notes, notesChanged) => {
    const read = async (stored: { unit: string; origin: Record<string, unknown> } | null) => {
      const entry = stored && { item_id: "aaaaaaaa-0000-4000-8000-0000000000c1", source_key: posteOriginKey(stored.origin as never),
        label: "Lavabo", expected_unit: stored.unit, measurement_basis: null, qualifiers: {}, sections: [], synonyms: [],
        origin: stored.origin, reference_quantity: 2 };
      const member = client({ takeoff_list_revisions: entry ? [{ id: "rev-1", revision: 1, cause: "initial", item_count: 1,
        content_sha256: "c".repeat(64), created_by: "engineer", created_at: stamped, intent_key: "8f7c1d9e-0000-4000-8000-000000000003",
        sources: { kind: "dpgf", importId: "import-a", mappingId: "mapping", sourceFormat: "csv", decisions: "missing" } }] : [],
        takeoff_list_revision_entries: entry ? [entry] : [], takeoff_list_item_sources: [], profiles: [] });
      const service = client({
        dpgf_imports: [importRow], affaire_intake_documents: [],
        dpgf_mappings: [{ id: "mapping", status: "validated", column_mapping: {}, created_at: stamped, updated_at: stamped }],
        dpgf_rows_raw: [{ id: "raw", row_index: 0, structure: null, provenance: null }],
        dpgf_rows_mapped: [{ id: "mapped", raw_row_id: "raw", designation: "Lavabo", unit: "u", quantity: 2, notes }],
      }, { read_dpgf_import_confirmation: [], takeoff_item_list_notes_key: "a".repeat(64), takeoff_item_list_may_write: false });
      vi.mocked(requireAffaireAccess).mockResolvedValue({
        context: { userId: "engineer", tenantId: "tenant", tenantRole: "engineer", supabase: member.client },
        project: { id: "project", user_id: "engineer" },
      } as never);
      vi.mocked(createServiceRoleClient).mockReturnValue(service.client);
      return loadAffaireItemList("project");
    };
    // The row as the sources give it now; the stored list had it in metres and without notes.
    const [item] = (await read(null)).proposal!.items;
    const list = await read({ unit: "ml", origin: { ...item!.origin, measurementNotesDigest: null, factsDigest: "f".repeat(64) } });
    expect(list.proposal?.changes).toEqual([expect.objectContaining({ measurementChanged: true, notesChanged,
      previous: expect.objectContaining({ expectedUnit: "ml" }), current: expect.objectContaining({ expectedUnit: "u" }) })]);
    expect(JSON.stringify(list)).not.toMatch(/measurementNotesDigest|factsDigest|négocié/);
  });

  it("shows why a revision omitted rows from its own facts, once its import is gone", async () => {
    const omissions = { sourceFormat: "xlsx", decisions: 1, exclusions: [
      { rowIndex: 3, reason: "footer", sourceRowNumber: 4, sheetRowNumber: 6, sourcePage: null },
    ] };
    const revision = { id: "rev-1", revision: 1, cause: "initial", item_count: 0, content_sha256: "c".repeat(64),
      created_by: "engineer", created_at: stamped, intent_key: "8f7c1d9e-0000-4000-8000-000000000002",
      sources: { kind: "dpgf", importId: "gone", mappingId: "gone", sourceFormat: "xlsx", decisions: "applied", confirmationId: "c1",
        confirmedAt: stamped, structure: { decisions: [{ rowIndex: 0, kind: "section", level: 1 }],
          exclusions: omissions.exclusions } } };
    // The import is deleted: the live sources are the shipped template; the revision still says what it left out.
    const member = client({ takeoff_list_revisions: [revision], takeoff_list_revision_entries: [],
      takeoff_list_item_sources: [], profiles: [] });
    const service = client({ dpgf_imports: [], affaire_intake_documents: [], takeoff_item_template_versions: [] },
      { takeoff_item_list_may_write: false });
    vi.mocked(requireAffaireAccess).mockResolvedValue({
      context: { userId: "engineer", tenantId: "tenant", tenantRole: "engineer", supabase: member.client },
      project: { id: "project", user_id: "engineer" },
    } as never);
    vi.mocked(createServiceRoleClient).mockReturnValue(service.client);
    const list = await loadAffaireItemList("project");
    expect(list.sources).toMatchObject({ kind: "template" });
    expect(list.current).toMatchObject({ revision: 1, omissions });
    expect(list.history).toEqual([expect.objectContaining({ revision: 1, omissions })]);
    expect(JSON.stringify(list)).not.toContain("gone");
  });

  // Two identical first additions sent together (a double click on an affaire without a list): the second gets the first
  // one's receipt, whatever the point where the first one's revisions were recorded while it waited.
  it.each([
    ["while it records the affaire's first list", "record"],
    ["while it reads the stored list", "history"],
  ] as const)("answers the second of two identical first additions with the first one's receipt, the first done %s",
    async (_case, point) => {
      const database = listDatabase(point);
      vi.mocked(requireAffaireAccess).mockResolvedValue({
        context: { userId: OWNER, tenantId: "tenant", tenantRole: "engineer", supabase: database.client },
        project: { id: "project", user_id: OWNER },
      } as never);
      vi.mocked(createServiceRoleClient).mockReturnValue(database.client);
      const addition = { expectedRevision: 0, intentKey: "8f7c1d9e-0000-4000-8000-0000000000a1", label: "Robinet de puisage",
        expectedUnit: "u", measurementBasis: null, qualifiers: {}, sectionOfItemId: null };
      // The second call reaches the database first and waits there; the first runs to its end meanwhile.
      const second = addItemListPoste("project", addition);
      await database.held;
      const first = await addItemListPoste("project", addition);
      database.release();
      expect(first).toMatchObject({ revision: 2, replayed: false });
      await expect(second).resolves.toEqual({ ...first, replayed: true });
      expect(database.revisions.map(({ revision, cause }) => [revision, cause])).toEqual([[1, "initial"], [2, "item_added"]]);
    });

  // The same on a list that has revisions: the second reads the list once the first recorded its revision, and gets its
  // receipt, never « La liste des postes a changé depuis votre lecture » (the gesture is the same).
  it("answers the second of two identical additions to an existing list with the first one's receipt", async () => {
    const database = listDatabase("history", { armed: false });
    vi.mocked(requireAffaireAccess).mockResolvedValue({
      context: { userId: OWNER, tenantId: "tenant", tenantRole: "engineer", supabase: database.client },
      project: { id: "project", user_id: OWNER },
    } as never);
    vi.mocked(createServiceRoleClient).mockReturnValue(database.client);
    const addition = (expectedRevision: number, intentKey: string, label: string) => ({ expectedRevision, intentKey, label,
      expectedUnit: "u", measurementBasis: null, qualifiers: {}, sectionOfItemId: null });
    await addItemListPoste("project", addition(0, "8f7c1d9e-0000-4000-8000-0000000000a2", "Clapet anti-retour"));
    database.arm();
    const gesture = addition(2, "8f7c1d9e-0000-4000-8000-0000000000a3", "Purgeur automatique");
    const second = addItemListPoste("project", gesture);
    await database.held;
    const first = await addItemListPoste("project", gesture);
    database.release();
    expect(first).toMatchObject({ revision: 3, replayed: false });
    await expect(second).resolves.toEqual({ ...first, replayed: true });
    expect(database.revisions.map(({ revision }) => revision)).toEqual([1, 2, 3]);
  });

  // The list's registry of origins holds more than a page: the second click reads its first page, the first click then
  // records its item, and the second page counts one more origin. The count check still refuses that read; the second
  // click then answers with the first one's receipt, never a server error.
  it("answers the second of two identical additions with the first one's receipt when its read of the list moved", async () => {
    const database = listDatabase("registry-page", { armed: false });
    vi.mocked(requireAffaireAccess).mockResolvedValue({
      context: { userId: OWNER, tenantId: "tenant", tenantRole: "engineer", supabase: database.client },
      project: { id: "project", user_id: OWNER },
    } as never);
    vi.mocked(createServiceRoleClient).mockReturnValue(database.client);
    const addition = (expectedRevision: number, intentKey: string, label: string) => ({ expectedRevision, intentKey, label,
      expectedUnit: "u", measurementBasis: null, qualifiers: {}, sectionOfItemId: null });
    await addItemListPoste("project", addition(0, "8f7c1d9e-0000-4000-8000-0000000000a5", "Clapet anti-retour"));
    // Origins of items retired over the affaire's revisions: 1,001 registered in all.
    for (let index = database.registry.length; index < 1001; index += 1) {
      database.registry.push({ source_key: `retired:${String(index).padStart(4, "0")}`, item_id: OWNER, kind: "origin",
        accepted_in_revision: 1, accepted_by: OWNER, accepted_at: stamped });
    }
    database.arm();
    const gesture = addition(2, "8f7c1d9e-0000-4000-8000-0000000000a6", "Purgeur automatique");
    const second = addItemListPoste("project", gesture);
    await database.held;
    const first = await addItemListPoste("project", gesture);
    database.release();
    expect(first).toMatchObject({ revision: 3, replayed: false });
    await expect(second).resolves.toEqual({ ...first, replayed: true });
    expect(database.registry).toHaveLength(1002);
  });

  // Two identical acceptances of the proposed first list: the second gets the first one's receipt.
  it("answers the second of two identical acceptances with the first one's receipt", async () => {
    const database = listDatabase("history", { armed: false });
    vi.mocked(requireAffaireAccess).mockResolvedValue({
      context: { userId: OWNER, tenantId: "tenant", tenantRole: "engineer", supabase: database.client },
      project: { id: "project", user_id: OWNER },
    } as never);
    vi.mocked(createServiceRoleClient).mockReturnValue(database.client);
    const { proposal } = await loadAffaireItemList("project");
    database.arm();
    const gesture = { expectedRevision: 0, proposalDigest: proposal!.digest, intentKey: "8f7c1d9e-0000-4000-8000-0000000000a4",
      continuities: [] };
    const second = acceptItemListProposal("project", gesture);
    await database.held;
    const first = await acceptItemListProposal("project", gesture);
    database.release();
    expect(first).toMatchObject({ revision: 1, replayed: false });
    await expect(second).resolves.toEqual({ ...first, replayed: true });
    expect(database.revisions.map(({ revision, cause }) => [revision, cause])).toEqual([[1, "initial"]]);
  });

  it("refuses a member who may not write the list before reading any earlier gesture", async () => {
    const service = client({}, { takeoff_item_list_may_write: false });
    vi.mocked(requireAffaireAccess).mockResolvedValue({
      context: { userId: "director", tenantId: "tenant", tenantRole: "director", supabase: client({}).client },
      project: { id: "project", user_id: "owner" },
    } as never);
    vi.mocked(createServiceRoleClient).mockReturnValue(service.client);
    await expect(acceptItemListProposal("project", { expectedRevision: 0, proposalDigest: "a".repeat(64),
      intentKey: "8f7c1d9e-0000-4000-8000-000000000001", continuities: [] })).rejects.toMatchObject({ status: 403 });
    expect(service.reads).toEqual(["rpc:takeoff_item_list_may_write"]);
  });
});
