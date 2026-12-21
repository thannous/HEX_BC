import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/affaires/access-server", () => ({ requireAffaireAccess: vi.fn() }));
vi.mock("@/lib/supabase/service-role", () => ({ createServiceRoleClient: vi.fn() }));
vi.mock("./personal-item-template-server", () => ({ listPersonalItemTemplates: vi.fn(), readPersonalItemTemplate: vi.fn() }));
vi.mock("./launch-request-server", () => ({ wakeTakeoffLaunchConsumer: vi.fn() }));
vi.mock("./feature-flags", () => ({ assertTakeoffEnabled: vi.fn() }));

import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

import { POST as postFind } from "@/app/api/affaires/[projectId]/takeoff/items/finds/route";
import { POST as postTemplateApplication } from "@/app/api/affaires/[projectId]/takeoff/item-list/templates/route";
import { requireAffaireAccess } from "@/lib/affaires/access-server";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { acceptItemListProposal, addItemListPoste, loadAffaireItemList,
  readSealedItemListItems, recordItemListRevision, resolveSealableItemList } from "./item-list-server";
import { sealedMeasuringOrder } from "./item-list-seal-server";
import { confirmItemListTemplate, previewItemListTemplate } from "./item-list-template-application-server";
import { itemListTemplatePreviewSchema, itemListTemplateResultSchema } from "./item-list-template-contracts";
import { wakeTakeoffLaunchConsumer } from "./launch-request-server";
import { PLUMBING_TEMPLATE } from "./plumbing-template";
import { listPersonalItemTemplates, readPersonalItemTemplate } from "./personal-item-template-server";
import { createPosteRevision, posteOriginKey } from "./poste-list";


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
  armed?: boolean; mayWrite?: boolean; projectId?: string;
} = {}) {
  type Revision = { id: string; revision: number; cause: string; sources: unknown; item_count: number; content_sha256: string;
    created_by: string; created_at: string; intent_key: string; gesture_sha256: string };
  const revisions: Revision[] = [];
  const entries = new Map<string, Array<{ item_id: string; source_key: string }>>();
  const registry: Array<{ source_key: string; item_id: string; kind: "origin" | "continuity"; accepted_in_revision: number; accepted_by: string;
    accepted_at: string }> = [];
  let reached!: () => void;
  const held = new Promise<void>((resolve) => { reached = resolve; });
  let release!: () => void;
  const released = new Promise<void>((resolve) => { release = resolve; });
  // Unarmed, nothing waits until `arm` (the list's earlier revisions are recorded first).
  let waited = options.armed === false;
  const projectId = options.projectId ?? "project";
  let dpgfGeneration = DPGF_GENERATION;
  let changeDpgfDuringRead = false;
  const advanceDpgf = () => { dpgfGeneration = "aaaaaaaa-0000-4000-8000-000000000095"; };
  let publication: { id: string; version: number; definition: typeof PERSONAL_TEMPLATE.definition } | null = null;
  const wait = async (point: typeof hold) => {
    if (point !== hold || waited) return;
    waited = true;
    reached();
    await released;
  };
  const rows = (table: string, filters: Record<string, unknown>): unknown[] => {
    if (["takeoff_list_revisions", "takeoff_list_item_sources", "dpgf_imports", "affaire_intake_documents"].includes(table)) {
      expect(filters).toMatchObject({ tenant_id: "tenant", project_id: projectId });
    }
    if (table === "takeoff_item_template_versions") {
      expect(filters).toMatchObject({ tenant_id: "tenant", template_key: "plomberie" });
    }
    switch (table) {
      case "takeoff_list_revisions": return revisions.filter((row) => (filters.intent_key === undefined || row.intent_key === filters.intent_key)
        && (filters.revision_max === undefined || row.revision <= Number(filters.revision_max))
        && (filters["sources->>templateScope"] !== null || !(row.sources as { templateScope?: string }).templateScope))
        .sort((left, right) => right.revision - left.revision);
      case "takeoff_list_revision_entries": {
        expect(revisions.some(({ id }) => id === filters.revision_id)).toBe(true);
        return entries.get(filters.revision_id as string) ?? [];
      }
      case "takeoff_list_item_sources": return registry;
      case "profiles": return [];
      case "dpgf_imports": return [];
      case "takeoff_item_template_versions": return publication ? [publication] : [];
      case "affaire_intake_documents": {
        // A DPGF write becomes visible after the source query has taken its snapshot.
        if (changeDpgfDuringRead) advanceDpgf();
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
    for (const method of ["select", "in", "gte", "order", "abortSignal"]) builder[method] = () => builder;
    builder.eq = (column: string, value: unknown) => { filters[column] = value; return builder; };
    builder.is = builder.eq;
    builder.lte = (column: string, value: number) => {
      expect([table, column]).toEqual(["takeoff_list_revisions", "revision"]);
      filters.revision_max = value;
      return builder;
    };
    builder.limit = (count: number) => { limit = count; return builder; };
    builder.range = (start: number, end: number) => read([start, end]);
    builder.maybeSingle = async () => ({ data: (await read()).data[0] ?? null, error: null });
    builder.then = (resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) => read().then(resolve, reject);
    return builder;
  };
  const rpc = async (name: string, args: Record<string, unknown>) => {
    if (name === "read_takeoff_item_list_dpgf_generation") {
      expect(args).toEqual({ p_tenant_id: "tenant", p_project_id: projectId });
      return { data: dpgfGeneration, error: null };
    }
    expect(args).toMatchObject({ p_tenant_id: "tenant", p_project_id: projectId, p_actor: OWNER });
    if (name === "takeoff_item_list_may_write") return { data: options.mayWrite ?? true, error: null };
    const addingFind = name === "add_takeoff_finds_to_list";
    if (name === "record_takeoff_personal_template_list_revision") {
      expect(args).toMatchObject({ p_template_id: PERSONAL_ID, p_template_revision: 2 });
    } else if (name === "record_takeoff_company_template_list_revision") {
      expect(args).toMatchObject({ p_template_key: "plomberie", p_template_version: publication?.version ?? PLUMBING_TEMPLATE.version });
      expect(args.p_template_publication_id).toBe(publication?.id);
    } else if (!addingFind && (name !== "record_takeoff_list_revision" || (args.p_sources as { templateScope?: string }).templateScope)) {
      throw new Error(`Unexpected call of ${name}.`);
    }
    if (!addingFind && name !== "record_takeoff_list_revision" && args.p_dpgf_generation !== dpgfGeneration) {
      return { data: null, error: { code: "40001", message: "TAKEOFF_ITEM_LIST_DPGF_CHANGED" } };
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
    const previous = revisions.find(({ revision }) => revision === latest);
    if (addingFind) {
      const saved = entries.get(previous!.id)!;
      expect(list).toHaveLength(saved.length + 1);
      expect(args.p_finds).toEqual([{ job_id: FIND_JOB_ID, finding_index: 0, item_id: list.at(-1)?.item_id }]);
      if (!saved.every((old) => list.some((entry) => isDeepStrictEqual(old, entry)))) {
        return { data: null, error: { code: "22023", message: "TAKEOFF_FIND_INVALID" } };
      }
    }
    const continuities = (args.p_continuities ?? []) as Array<{ item_id: string; source_key: string }>;
    for (const continuity of continuities) {
      expect(list).toContainEqual(expect.objectContaining(continuity));
      expect(registry.some(({ item_id }) => item_id === continuity.item_id)).toBe(true);
      expect(registry.some(({ source_key }) => source_key === continuity.source_key)).toBe(false);
    }
    const row = { id: `aaaaaaaa-0000-4000-8000-${String(101 + latest).padStart(12, "0")}`, revision: latest + 1,
      cause: addingFind ? "item_added" : args.p_cause as string, sources: addingFind ? previous?.sources : args.p_sources, item_count: list.length, content_sha256: createHash("sha256").update(JSON.stringify(list)).digest("hex"),
      created_by: args.p_actor as string, created_at: stamped, intent_key: args.p_intent_key as string,
      gesture_sha256: args.p_gesture_sha256 as string };
    revisions.push(row);
    entries.set(row.id, list);
    for (const entry of list) {
      const registered = registry.find(({ source_key }) => source_key === entry.source_key);
      if (registered) expect(registered.item_id).toBe(entry.item_id);
      else {
        const kind = continuities.some(({ source_key }) => source_key === entry.source_key) ? "continuity" : "origin";
        registry.push({ source_key: entry.source_key, item_id: entry.item_id, kind, accepted_in_revision: row.revision,
          accepted_by: row.created_by, accepted_at: stamped });
      }
    }
    return { data: [{ revision_id: row.id, revision: row.revision, content_sha256: row.content_sha256, replayed: false }], error: null };
  };
  return { client: { from, rpc } as never, revisions, entries, registry, held, release, arm: () => { waited = false; },
    advanceDpgf, changeDpgfOnNextRead: () => { changeDpgfDuringRead = true; },
    publish: (id: string, version: number, definition = PERSONAL_TEMPLATE.definition) => {
      publication = { id, version, definition };
    } };
}

const DPGF_GENERATION = "aaaaaaaa-0000-4000-8000-000000000090";
const PERSONAL_ID = "aaaaaaaa-0000-4000-8000-000000000091";
const FIND_JOB_ID = "aaaaaaaa-0000-4000-8000-000000000092";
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
const PROJECT_ID = "aaaaaaaa-0000-4000-8000-000000000096";
const INTENT_KEY = "aaaaaaaa-0000-4000-8000-000000000092";
const PERSONAL_CHOICE = { kind: "personal", template_id: PERSONAL_ID, template_revision: 2 } as const;
const companyChoice = (version: number) => ({ kind: "company", template_key: "plomberie", template_revision: version } as const);

function applicationAffaire(mayWrite = true) {
  const database = listDatabase("record", { armed: false, mayWrite, projectId: PROJECT_ID });
  const context = { userId: OWNER, tenantId: "tenant", tenantRole: "engineer", supabase: database.client };
  vi.mocked(requireAffaireAccess).mockResolvedValue({ context, project: { id: PROJECT_ID, user_id: OWNER } } as never);
  vi.mocked(createServiceRoleClient).mockReturnValue(database.client);
  return { context, database };
}

async function requestApplication(data: unknown) {
  const response = await postTemplateApplication(new Request(`http://localhost/api/affaires/${PROJECT_ID}/takeoff/item-list/templates`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(data),
  }), { params: Promise.resolve({ projectId: PROJECT_ID }) });
  return { status: response.status, payload: await response.json() };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "fixture-application-signing-key");
});
afterEach(() => vi.unstubAllEnvs());

describe("template application to an affaire", () => {
  it.each([{ withoutTemplate: true, expected: 1 }, { withoutTemplate: false, expected: 24 }])(
    "keeps the first addition separate from an unselected template (withoutTemplate=$withoutTemplate)",
    async ({ withoutTemplate, expected }) => {
      const { database } = applicationAffaire();
      const addition = { expectedRevision: 0, intentKey: INTENT_KEY, withoutTemplate,
        label: "Robinet de puisage", expectedUnit: "u", measurementBasis: null, qualifiers: {}, sectionOfItemId: null };
      await addItemListPoste(PROJECT_ID, addition);
      await addItemListPoste(PROJECT_ID, addition);
      expect(database.revisions.map(r => r.item_count)).toEqual([expected - 1, expected]);
      expect((await loadAffaireItemList(PROJECT_ID)).current?.items.at(-1)?.label).toBe("Robinet de puisage");
      await expect(addItemListPoste(PROJECT_ID, { ...addition, withoutTemplate: !withoutTemplate })).rejects.toMatchObject({ status: 409 });
    });

  it("previews without a write and keeps its copied facts and replay after deleting the personal source", async () => {
    const { context, database } = applicationAffaire();
    vi.mocked(listPersonalItemTemplates).mockResolvedValue([{ id: PERSONAL_ID, title: "Essais des réseaux", revision: 2 }]);
    vi.mocked(readPersonalItemTemplate).mockResolvedValue(PERSONAL_TEMPLATE);

    const chooser = await loadAffaireItemList(PROJECT_ID, { includePersonalTemplates: true });
    expect(chooser.templateOptions).toMatchObject([
      { source: companyChoice(PLUMBING_TEMPLATE.version) },
      { source: PERSONAL_CHOICE, title: "Essais des réseaux" },
    ]);
    expect(listPersonalItemTemplates).toHaveBeenCalledWith(context);
    const response = await requestApplication({ kind: "preview", source: PERSONAL_CHOICE });
    expect(response.status).toBe(200);
    const preview = itemListTemplatePreviewSchema.parse(response.payload.data);
    expect(preview).toMatchObject({ retained_count: 0, expected_revision: 0,
      sections: [{ title: "Pompes", lines: [{ label: "Pompe d’essai", unit: "u", change: "added" }] }] });
    expect(database.revisions).toHaveLength(0);
    expect(wakeTakeoffLaunchConsumer).not.toHaveBeenCalled();

    const command = { kind: "confirm", review_token: preview.review_token, intent_key: INTENT_KEY };
    const accepted = await requestApplication(command);
    expect(accepted.status).toBe(200);
    const receipt = itemListTemplateResultSchema.parse(accepted.payload.data);
    expect(receipt).toMatchObject({ kind: "recorded", revision: 1, replayed: false });
    expect(readPersonalItemTemplate).toHaveBeenCalledWith(context, PERSONAL_ID);
    expect(database.revisions[0]?.sources).toEqual({
      kind: "template", templateScope: "personal", title: "Essais des réseaux", version: 2, fallback: true,
    });
    expect(JSON.stringify([...database.entries.values()])).not.toContain(PERSONAL_ID);

    vi.mocked(readPersonalItemTemplate).mockResolvedValue({ ...PERSONAL_TEMPLATE, revision: 3,
      definition: { ...PERSONAL_TEMPLATE.definition, title: "Correction privée" } });
    const copied = await loadAffaireItemList(PROJECT_ID);
    expect(copied).toMatchObject({ proposal: null, originLine: "Gabarit personnel appliqué · Essais des réseaux · version 2.",
      current: { items: [{ label: "Pompe d’essai", expectedUnit: "u", referenceQuantity: null }],
        personalTemplate: { title: "Essais des réseaux", version: 2 } } });
    expect(copied.templateOptions).toBeUndefined();
    expect(JSON.stringify(copied)).not.toContain(PERSONAL_ID);

    vi.mocked(readPersonalItemTemplate).mockResolvedValue(null);
    const sealed = await resolveSealableItemList(database.client, { tenantId: "tenant", projectId: PROJECT_ID, payerId: OWNER, plans: [] });
    expect(sealed).toMatchObject({ order: { dpgf_generation: DPGF_GENERATION,
      list: { revision_id: database.revisions[0].id, revision: 1, item_count: 1 } }, items: [{ label: "Pompe d’essai" }] });
    const replay = await requestApplication(command);
    expect(replay).toMatchObject({ status: 200, payload: { data: { ...receipt, replayed: true } } });
    expect(readPersonalItemTemplate).toHaveBeenCalledTimes(2);
    expect(database.revisions).toHaveLength(1);
  });

  it.each(["between preview and confirmation", "during confirmation"] as const)(
    "refuses to record a fallback if the DPGF changes %s", async (when) => {
      const { database } = applicationAffaire();
      vi.mocked(readPersonalItemTemplate).mockResolvedValue(PERSONAL_TEMPLATE);
      const review = await previewItemListTemplate(PROJECT_ID, PERSONAL_CHOICE);
      if (when === "during confirmation") database.changeDpgfOnNextRead();
      else database.advanceDpgf();
      await expect(confirmItemListTemplate(PROJECT_ID, { reviewToken: review.review_token, intentKey: INTENT_KEY })).rejects.toMatchObject({
        status: 409, code: "TAKEOFF_ITEM_LIST_DPGF_CHANGED",
      });
      expect(database.revisions).toHaveLength(0);
    });

  it("copies the company template and keeps its offer when private choices fail", async () => {
    const { database } = applicationAffaire();
    vi.mocked(listPersonalItemTemplates).mockRejectedValue(new Error("Service privé indisponible"));
    const chooser = await loadAffaireItemList(PROJECT_ID, { includePersonalTemplates: true });
    const source = companyChoice(PLUMBING_TEMPLATE.version);
    expect(chooser.templateOptions).toMatchObject([{ source, title: "Plomberie" }]);
    expect(chooser.templateOptionsUnavailable).toEqual(["personal"]);
    const preview = await previewItemListTemplate(PROJECT_ID, source);
    await confirmItemListTemplate(PROJECT_ID, { reviewToken: preview.review_token, intentKey: INTENT_KEY });
    expect(database.revisions[0].sources).toEqual({ kind: "template", templateScope: "company", templateKey: "plomberie",
      publicationId: null, title: "Plomberie", version: PLUMBING_TEMPLATE.version, fallback: true });
  });

  it("reuses the confirmed cross-template origin after reloading and flags a changed unit on the same item", async () => {
    const { database } = applicationAffaire();
    const privateDefinition = structuredClone(PERSONAL_TEMPLATE.definition);
    privateDefinition.families[0].lines[0].label = "Lavabo";
    vi.mocked(readPersonalItemTemplate).mockResolvedValue({ ...PERSONAL_TEMPLATE, definition: privateDefinition });
    const apply = async (source: Parameters<typeof previewItemListTemplate>[1], intentKey: string) => {
      const review = await previewItemListTemplate(PROJECT_ID, source);
      await confirmItemListTemplate(PROJECT_ID, { reviewToken: review.review_token, intentKey });
      return review.sections[0].lines[0];
    };
    await apply(PERSONAL_CHOICE, INTENT_KEY);
    const existing = (await loadAffaireItemList(PROJECT_ID)).current!.items[0]!;
    if (existing.origin.kind !== "template") throw new Error("Missing the initial template origin");
    const originalKey = posteOriginKey(existing.origin);

    database.publish("aaaaaaaa-0000-4000-8000-000000000097", 2, privateDefinition);
    await expect(apply(companyChoice(2), "aaaaaaaa-0000-4000-8000-000000000098"))
      .resolves.toMatchObject({ label: "Lavabo", unit: "u", change: "retained" });
    const afterMatch = await loadAffaireItemList(PROJECT_ID);
    expect(afterMatch.current!.items).toEqual([existing]);
    expect(afterMatch.continuities).toEqual([expect.objectContaining({ item_id: existing.id, accepted_in_revision: 2,
      source_key: '["template","plomberie","pompe-essai"]' })]);

    const reviewedRow = database.entries.get(database.revisions.at(-1)!.id)![0];
    const uri = `http://localhost/api/affaires/${PROJECT_ID}/takeoff/items/finds`;
    const findResponse = await postFind(new Request(uri, { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ kind: "add", intentKey: "aaaaaaaa-0000-4000-8000-00000000009b", expectedRevision: 2,
        entries: [{ jobId: FIND_JOB_ID, index: 0, label: "Nouvelle bouche", unit: "u", section: { kind: "default" } }] }),
    }), { params: Promise.resolve({ projectId: PROJECT_ID }) });
    expect(findResponse.status).toBe(200);
    const afterFind = await loadAffaireItemList(PROJECT_ID);
    expect(afterFind.current!.items).toMatchObject([existing, { label: "Nouvelle bouche", expectedUnit: "u", origin: { kind: "manual" } }]);
    expect(database.entries.get(database.revisions.at(-1)!.id)![0]).toEqual(reviewedRow);
    expect(await findResponse.json()).toMatchObject({ data: { itemIds: [afterFind.current!.items[1].id] } });

    const changedDefinition = structuredClone(privateDefinition);
    changedDefinition.families[0].lines[0].expectedUnit = "m";
    database.publish("aaaaaaaa-0000-4000-8000-000000000099", 3, changedDefinition);
    await expect(apply(companyChoice(3), "aaaaaaaa-0000-4000-8000-00000000009a"))
      .resolves.toMatchObject({ label: "Lavabo", unit: "m", change: "unit_conflict", current_unit: "u" });
    const afterChange = await loadAffaireItemList(PROJECT_ID);
    expect(afterChange.current!.items).toEqual(afterFind.current!.items);
    expect(afterChange.continuities).toEqual(afterMatch.continuities);
    expect(database.registry).toEqual(expect.arrayContaining([
      expect.objectContaining({ source_key: originalKey, item_id: existing.id, kind: "origin" }),
      expect.objectContaining({ source_key: '["template","plomberie","pompe-essai"]', item_id: existing.id, kind: "continuity" }),
    ]));
    const last = database.revisions.at(-1)!;
    expect(database.entries.get(last.id)![0]).toMatchObject({ item_id: existing.id, source_key: originalKey,
      origin: existing.origin, expected_unit: "u" });
  });

  it.each([{ choice: "personal", applications: 1 }, { choice: "company", applications: 20 }] as const)(
    "keeps the approved dossier plan and pages after $applications $choice template applications", async ({ choice, applications }) => {
      const { database } = applicationAffaire();
      const scope = { tenantId: "tenant", projectId: PROJECT_ID };
      const origin = { kind: "dossier" as const, key: "cta", evidence: [
        { name: "CVC.pdf", documentId: "plan-a", page: 2, indication: "CTA-01" },
      ] };
      const revision = createPosteRevision(scope, [{
        origin, label: "Centrale de traitement d’air", expectedUnit: "u", measurementBasis: null,
        qualifiers: {}, sections: [], referenceQuantity: null,
      }]);
      await recordItemListRevision(database.client, {
        scope, actor: OWNER, expectedRevision: 0, intentKey: INTENT_KEY, gestureSha256: "a".repeat(64), cause: "initial",
        revision,
        sources: { kind: "dossier", planSetId: "set-a", plans: [{ id: "plan-a", sha256: "hash-a", pages: [2, 4], allPages: false }] },
      });
      vi.mocked(readPersonalItemTemplate).mockResolvedValue(PERSONAL_TEMPLATE);
      const selection = choice === "personal" ? PERSONAL_CHOICE : companyChoice(PLUMBING_TEMPLATE.version);
      for (let index = 0; index < applications; index += 1) {
        const review = await previewItemListTemplate(PROJECT_ID, selection);
        const intentKey = `aaaaaaaa-0000-4000-8000-${String(500 + index).padStart(12, "0")}`;
        await confirmItemListTemplate(PROJECT_ID, { reviewToken: review.review_token, intentKey });
      }

      const plan = { kind: "plan", active: true, plan_set_id: "set-a", document_id: "plan-a", content_hash: "hash-a", pages: [2] };
      const seal = (changes = {}, limitToApprovedPlans = false) => resolveSealableItemList(database.client, {
        ...scope, payerId: OWNER, plans: [{ ...plan, ...changes }] as never, limitToApprovedPlans,
      });
      await expect(seal({}, true)).resolves.toMatchObject({
        order: { dpgf_generation: DPGF_GENERATION, list: { revision: applications + 1 } }, approvedPlanIds: ["plan-a"],
      });
      await expect(seal({ plan_set_id: "set-b" })).resolves.toMatchObject({ blocked: "ITEM_LIST_TO_PREPARE", order: null });
      await expect(seal({ pages: [2, 3] })).resolves.toMatchObject({ blocked: "ITEM_LIST_TO_PREPARE", order: null });
    });

  it("refuses a confirmed review of a different company publication even with the same retained postes", async () => {
    const { database } = applicationAffaire();
    const first = "aaaaaaaa-0000-4000-8000-000000000097";
    const second = "aaaaaaaa-0000-4000-8000-000000000098";
    const source = companyChoice(2);
    database.publish(first, 2);
    const original = await previewItemListTemplate(PROJECT_ID, source);
    await confirmItemListTemplate(PROJECT_ID, { reviewToken: original.review_token, intentKey: INTENT_KEY });
    expect(database.revisions[0].sources).toMatchObject({ publicationId: first });
    const unchanged = await previewItemListTemplate(PROJECT_ID, source);
    expect(unchanged.sections[0].lines[0].change).toBe("retained");
    database.publish(second, 2);
    await expect(confirmItemListTemplate(PROJECT_ID, { reviewToken: unchanged.review_token,
      intentKey: "aaaaaaaa-0000-4000-8000-000000000099" })).rejects.toMatchObject({ status: 409, code: "TAKEOFF_ITEM_LIST_TEMPLATE_REVIEW_STALE" });
    expect(database.revisions).toHaveLength(1);
  });

  it("refuses a changed or invalid review and keeps all earlier items for a fresh confirmation", async () => {
    const { database } = applicationAffaire();
    vi.mocked(readPersonalItemTemplate).mockResolvedValue(PERSONAL_TEMPLATE);
    const preview = await previewItemListTemplate(PROJECT_ID, PERSONAL_CHOICE);
    const mac = preview.review_token.slice(-1) === "a" ? "b" : "a";
    const confirm = (reviewToken: string) => confirmItemListTemplate(PROJECT_ID, { reviewToken, intentKey: INTENT_KEY });
    await expect(confirm(preview.review_token.slice(0, -1) + mac)).rejects.toMatchObject({ status: 409 });
    const added = await addItemListPoste(PROJECT_ID, { expectedRevision: 0, intentKey: "aaaaaaaa-0000-4000-8000-000000000093",
      label: "Purge manuelle", expectedUnit: "u", measurementBasis: null, qualifiers: {}, sectionOfItemId: null });
    await expect(confirm(preview.review_token)).rejects.toMatchObject({ status: 409, code: "TAKEOFF_ITEM_LIST_TEMPLATE_REVIEW_STALE" });
    const before = (await loadAffaireItemList(PROJECT_ID)).current!.items;
    const updatedPreview = await previewItemListTemplate(PROJECT_ID, PERSONAL_CHOICE);
    expect(updatedPreview).toMatchObject({ expected_revision: added.revision, retained_count: before.length });
    await confirm(updatedPreview.review_token);
    const after = (await loadAffaireItemList(PROJECT_ID)).current!.items;
    expect(after.slice(0, before.length)).toEqual(before);
    expect(after.slice(before.length).map(({ label }) => label)).toEqual(["Pompe d’essai"]);
    expect(database.revisions.map(({ cause }) => cause)).toEqual(["initial", "item_added", "proposal"]);
  });

  it.each([
    { mayWrite: false, template: PERSONAL_TEMPLATE, status: 403, lookup: 0 },
    { mayWrite: true, template: null, status: 404, lookup: 1 },
    { mayWrite: true, template: { ...PERSONAL_TEMPLATE, revision: 3 }, status: 409, lookup: 1 },
  ])("returns $status without recording a revision for an unavailable personal choice", async ({ mayWrite, template, status, lookup }) => {
    const { database } = applicationAffaire(mayWrite);
    vi.mocked(readPersonalItemTemplate).mockResolvedValue(template);
    await expect(previewItemListTemplate(PROJECT_ID, PERSONAL_CHOICE)).rejects.toMatchObject({ status });
    expect(readPersonalItemTemplate).toHaveBeenCalledTimes(lookup);
    expect(database.revisions).toHaveLength(0);
  });
});

const importRow = { id: "import-a", filename: "plomberie.csv", source_format: "csv", status: "completed", row_count: 1 };

describe("launch admission after a template copy", () => {
  it.each(["personal", "company", "legacy"] as const)("keeps a sealed %s revision when a DPGF becomes usable", async (templateScope) => {
    const scope = { tenantId: "tenant", projectId: "project" };
    const revision = { id: "rev-1", revision: 1, cause: "initial", item_count: 1,
      content_sha256: "c".repeat(64), created_by: OWNER, created_at: stamped, intent_key: INTENT_KEY,
      sources: { kind: "template", title: "Essais des réseaux", version: 2, fallback: true,
        ...(templateScope !== "legacy" && { templateScope }) } };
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
    await expect(admit()).resolves.toEqual({ blocked: "ITEM_LIST_TO_PREPARE" });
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

  it("seals only the initial DPGF the member reviewed, even after another session creates the list", async () => {
    const line = { id: "mapped", raw_row_id: "raw", designation: "Lavabo", unit: "u", quantity: 2 };
    const imported = client({
      dpgf_imports: [importRow], affaire_intake_documents: [],
      dpgf_mappings: [{ id: "mapping", status: "validated", column_mapping: {}, created_at: stamped, updated_at: stamped }],
      dpgf_rows_raw: [{ id: "raw", row_index: 0, structure: null, provenance: null }], dpgf_rows_mapped: [line],
    }, { read_dpgf_import_confirmation: [], takeoff_item_list_notes_key: "a".repeat(64), takeoff_item_list_may_write: false,
      takeoff_item_list_order_is_active: true });
    const member = client({ takeoff_list_revisions: [], profiles: [] });
    vi.mocked(requireAffaireAccess).mockResolvedValue({
      context: { userId: OWNER, tenantId: "tenant", tenantRole: "engineer", supabase: member.client }, project: { id: "project" },
    } as never);
    vi.mocked(createServiceRoleClient).mockReturnValue(imported.client);
    const database = listDatabase("record", { armed: false });
    type Source = { from: (name: string) => unknown; rpc: (name: string, args: unknown) => unknown };
    const service = {
      from: (name: string) => ((name.startsWith("takeoff_") ? database : imported).client as Source).from(name),
      rpc: (name: string, args: unknown) => ((name === "record_takeoff_list_revision" ? database : imported).client as Source).rpc(name, args),
    };
    const seal = (digest: string) => sealedMeasuringOrder(service as never, {
      tenantId: "tenant", projectId: "project", payerId: OWNER, plans: [], perPlan: true,
      method: { kind: "item_list", list_revision: 0, proposal_digest: digest },
    });
    const before = (await loadAffaireItemList("project")).proposal!.digest;
    line.quantity = 4;
    const after = (await loadAffaireItemList("project")).proposal!.digest;
    expect(after).not.toBe(before);
    expect(await seal(before)).toEqual({ blocked: "PREPARATION_NEEDS_REVIEW" });
    expect(database.revisions).toHaveLength(0);
    expect(await seal(after)).toMatchObject({ items: [{ label: "Lavabo", referenceQuantity: 4 }] });
    expect(await seal(before)).toEqual({ blocked: "PREPARATION_NEEDS_REVIEW" });
    expect(database.revisions).toHaveLength(1);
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
    expect(view.templateOptions).toBeUndefined();
    await expect(previewItemListTemplate("project", PERSONAL_CHOICE)).rejects.toMatchObject({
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
