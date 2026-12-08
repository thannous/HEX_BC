import { describe, expect, it, vi } from "vitest";
import type { AuthenticatedTenantContext } from "@/lib/auth/tenant-context";
import { getFreshAuthenticatedTenantContext } from "@/lib/auth/tenant-context";
import { deletePersonalItemTemplates, readPersonalItemTemplate, saveFindsPersonalItemTemplate, savePersonalItemTemplate } from "./personal-item-template-server";
import { itemTemplateDefinitionSchema, PERSONAL_ITEM_TEMPLATE_DELETE_MAX, type ItemTemplateDefinition } from "./item-template";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth/tenant-context", () => ({ getFreshAuthenticatedTenantContext: vi.fn() }));
vi.mock("./feature-flags", () => ({ assertTakeoffEnabled: vi.fn() }));

const intent = "a61f33d4-fa79-4d7b-b6aa-08cf66f63162";
const definition = { contract: 1, title: "Postes d’essai", families: [{ id: "sol", title: "Sol",
  lines: [{ id: "chape", label: "Chape", expectedUnit: "m²", measurementBasis: null, qualifiers: {}, synonyms: [] }] }] };
const unicodeDefinition = {
  ...definition,
  title: "😀".repeat(120),
  families: [{ ...definition.families[0], lines: [{ ...definition.families[0].lines[0], label: "😀".repeat(300) }] }],
};
const templateId = "4964457c-24cd-42c3-8f8d-f4eeb336eb92";
const articles = [{ label: " Trappe carrée ", unit: "u", qualifiers: { material: "Inox" } },
  { label: "Conduite PEHD", unit: "m", qualifiers: { diameter: "DN 32" } }];

function withReceipt(result: { data?: boolean; error: { code: string; message: string } | null }) {
  const rpc = vi.fn().mockResolvedValue(result);
  vi.mocked(getFreshAuthenticatedTenantContext).mockResolvedValue({
    supabase: { rpc }, tenantId: "company", userId: "member",
  } as unknown as AuthenticatedTenantContext);
  return rpc;
}

it("sends the original creation intent through the authenticated RPC and accepts an already recorded gesture", async () => {
  const rpc = withReceipt({ data: false, error: null });
  await savePersonalItemTemplate("company", null, definition, intent);
  expect(rpc).toHaveBeenCalledWith("create_takeoff_personal_item_template", {
    p_tenant_id: "company", p_creation_intent: intent, p_definition: definition,
  });
});

it("reports a conflict when the creation intent was already used for a different definition", async () => {
  withReceipt({ error: { code: "23505", message: "TAKEOFF_PERSONAL_ITEM_TEMPLATE_CREATION_CONFLICT" } });
  await expect(savePersonalItemTemplate("company", null, definition, intent)).rejects.toMatchObject({
    status: 409, message: expect.stringContaining("autre contenu"),
  });
});

it("creates a named personal template from reusable article fields using the original intent", async () => {
  const rpc = withReceipt({ data: true, error: null });
  await expect(saveFindsPersonalItemTemplate("company:member", {
    intent, destination: { kind: "new", title: " Ventilation " }, articles,
  })).resolves.toEqual({ title: "Ventilation", articleCount: 2 });
  expect(rpc).toHaveBeenCalledExactlyOnceWith("create_takeoff_personal_item_template", {
    p_tenant_id: "company", p_creation_intent: intent,
    p_definition: { contract: 1, title: "Ventilation", families: [{ id: `articles-${intent}`, title: "Articles du Labo", lines: [
      { id: `article-${intent}-1`, label: "Trappe carrée", expectedUnit: "u", measurementBasis: null,
        qualifiers: { material: "Inox" }, synonyms: [] },
      { id: `article-${intent}-2`, label: "Conduite PEHD", expectedUnit: "m", measurementBasis: null,
        qualifiers: { diameter: "DN 32" }, synonyms: [] },
    ] }] },
  });
});

it("rejects unexpected evidence or a stale viewer before touching any template", async () => {
  const rpc = withReceipt({ error: null });
  const request = { intent, destination: { kind: "new", title: "Ventilation" }, articles };
  await expect(saveFindsPersonalItemTemplate("company:member", { ...request,
    articles: [{ ...articles[0], evidence: "Sur la page 3 du dossier" }],
  })).rejects.toMatchObject({ issues: [expect.objectContaining({ code: "unrecognized_keys" })] });
  await expect(saveFindsPersonalItemTemplate("company:former-member", request)).rejects.toMatchObject({ status: 409 });
  expect(rpc).not.toHaveBeenCalled();
});

it("appends without changing prior families or lines and recognises the same request after the revision advanced", async () => {
  let record: { id: string; revision: number; definition: ItemTemplateDefinition } = {
    id: templateId, revision: 3, definition: itemTemplateDefinitionSchema.parse({ ...definition, families: [
      ...definition.families, { id: "articles", title: "Articles du Labo", lines: [] },
    ] }),
  };
  const rpc = vi.fn(async (_operation: string, input: { p_definition: ItemTemplateDefinition }) => {
    record = { ...record, definition: input.p_definition, revision: record.revision + 1 };
    return { error: null };
  });
  const filters = new Map<string, string>();
  const query = {
    eq(field: string, value: string) { filters.set(field, value); return query; },
    async maybeSingle() { return { data: record, error: null }; },
  };
  vi.mocked(getFreshAuthenticatedTenantContext).mockResolvedValue({
    supabase: { rpc, from: () => ({ select: () => query }) }, tenantId: "company", userId: "member",
  } as unknown as AuthenticatedTenantContext);
  const request = { intent, destination: { kind: "existing", id: templateId, revision: 3 }, articles };
  const expected = { title: definition.title, articleCount: 2 };
  await expect(saveFindsPersonalItemTemplate("company:member", request)).resolves.toEqual(expected);
  await expect(saveFindsPersonalItemTemplate("company:member", request)).resolves.toEqual(expected);
  expect(Object.fromEntries(filters)).toEqual({ tenant_id: "company", owner_id: "member", id: templateId });
  expect(rpc).toHaveBeenCalledExactlyOnceWith("update_takeoff_personal_item_template", {
    p_id: templateId, p_expected_revision: 3, p_definition: record.definition,
  });
  expect(record.definition.families).toHaveLength(2);
  expect(record.definition.families[0]).toEqual(definition.families[0]);
  expect(record.definition.families[1]).toMatchObject({ id: "articles", lines: [
    { label: "Trappe carrée", qualifiers: { material: "Inox" } }, { label: "Conduite PEHD", qualifiers: { diameter: "DN 32" } },
  ] });
  await expect(saveFindsPersonalItemTemplate("company:member", { ...request, articles: [{ label: "Autre", unit: "u" }] }))
    .rejects.toMatchObject({ status: 409 });
  await expect(saveFindsPersonalItemTemplate("company:member", { ...request, articles: [articles[0]] }))
    .rejects.toMatchObject({ status: 409 });
  expect(rpc).toHaveBeenCalledTimes(1);
});

it.each([true, false])("recognises a concurrent write at the selected revision only for a matching frozen intent (%s)", async (sameAppend) => {
  let record = { id: templateId, revision: 3, definition: itemTemplateDefinitionSchema.parse(definition) };
  const rpc = vi.fn(async (_operation: string, input: { p_definition: ItemTemplateDefinition }) => {
    record = { ...record, definition: sameAppend ? input.p_definition : record.definition, revision: 4 };
    return { error: { code: "40001", message: "TAKEOFF_PERSONAL_ITEM_TEMPLATE_STALE" } };
  });
  const maybeSingle = vi.fn(async () => ({ data: record, error: null }));
  const query = { eq: () => query, maybeSingle };
  vi.mocked(getFreshAuthenticatedTenantContext).mockResolvedValue({
    supabase: { rpc, from: () => ({ select: () => query }) }, tenantId: "company", userId: "member",
  } as unknown as AuthenticatedTenantContext);
  const result = saveFindsPersonalItemTemplate("company:member", {
    intent, destination: { kind: "existing", id: templateId, revision: 3 }, articles,
  });
  if (sameAppend) {
    await expect(result).resolves.toEqual({ title: definition.title, articleCount: 2 });
  } else {
    await expect(result).rejects.toMatchObject({ status: 409 });
  }
  expect(maybeSingle).toHaveBeenCalledTimes(2);
  expect(rpc).toHaveBeenCalledTimes(1);
});

it("reads personal template text persisted within the PostgreSQL character limits", async () => {
  const filters: Record<string, string> = {};
  const query = {
    eq(field: string, value: string) {
      filters[field] = value;
      return query;
    },
    async maybeSingle() {
      expect(filters).toEqual({ tenant_id: "company", owner_id: "member", id: intent });
      return { data: { id: intent, revision: 1, definition: unicodeDefinition }, error: null };
    },
  };
  const supabase = {
    from(table: string) {
      expect(table).toBe("takeoff_personal_item_templates");
      return {
        select(fields: string) {
          expect(fields).toBe("id, revision, definition");
          return query;
        },
      };
    },
  } as unknown as AuthenticatedTenantContext["supabase"];

  await expect(readPersonalItemTemplate({ supabase, tenantId: "company", userId: "member" }, intent))
    .resolves.toEqual({ id: intent, revision: 1, definition: unicodeDefinition });
});

describe("deleting several personal templates at once", () => {
  const ids = ["11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222",
    "33333333-3333-4333-8333-333333333333", "44444444-4444-4444-8444-444444444444"];
  function withAnswers(answers: Record<string, { code: string; message: string } | null>) {
    const rpc = vi.fn(async (_operation: string, input: { p_id: string }) => ({ data: true, error: answers[input.p_id] ?? null }));
    vi.mocked(getFreshAuthenticatedTenantContext).mockResolvedValue({
      supabase: { rpc }, tenantId: "company", userId: "member",
    } as unknown as AuthenticatedTenantContext);
    return rpc;
  }

  it("deletes each selected template at its revision, counts one already gone as deleted and keeps one changed since", async () => {
    const rpc = withAnswers({
      [ids[1]!]: { code: "P0002", message: "TAKEOFF_PERSONAL_ITEM_TEMPLATE_NOT_FOUND" },
      [ids[2]!]: { code: "40001", message: "TAKEOFF_PERSONAL_ITEM_TEMPLATE_STALE" },
    });
    await expect(deletePersonalItemTemplates("company", ids.map((id, index) => ({ id, revision: index + 1 }))))
      .resolves.toEqual({ deleted: [ids[0], ids[1], ids[3]], stale: [ids[2]] });
    expect(rpc.mock.calls).toEqual(ids.map((id, index) => ["delete_takeoff_personal_item_template", { p_id: id, p_expected_revision: index + 1 }]));
  });

  it("stops at another failure and leaves the templates after it untouched", async () => {
    const rpc = withAnswers({ [ids[1]!]: { code: "42501", message: "TAKEOFF_PERSONAL_ITEM_TEMPLATE_FORBIDDEN" } });
    await expect(deletePersonalItemTemplates("company", ids.map(id => ({ id, revision: 1 }))))
      .rejects.toMatchObject({ status: 409, message: "L’entreprise active a changé. Rechargez la page." });
    expect(rpc).toHaveBeenCalledTimes(2);
  });

  it("refuses a selection naming a template twice, an empty one or one from another company before deleting anything", async () => {
    const rpc = withAnswers({});
    await expect(deletePersonalItemTemplates("company", [{ id: ids[0], revision: 1 }, { id: ids[0], revision: 2 }]))
      .rejects.toMatchObject({ status: 422 });
    await expect(deletePersonalItemTemplates("company", [])).rejects.toThrow();
    await expect(deletePersonalItemTemplates("company", [{ id: "not-a-template", revision: 1 }])).rejects.toThrow();
    await expect(deletePersonalItemTemplates("company", Array.from({ length: PERSONAL_ITEM_TEMPLATE_DELETE_MAX + 1 }, (_, index) => ({
      id: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`, revision: 1,
    })))).rejects.toThrow();
    await expect(deletePersonalItemTemplates("former-company", [{ id: ids[0], revision: 1 }])).rejects.toMatchObject({ status: 409 });
    expect(rpc).not.toHaveBeenCalled();
  });
});
