import { describe, expect, it } from "vitest";

import { createEstimateSchema, createEstimateItemSchema, patchEstimateVersionSchema, instantiateEstimateFromTemplateSchema, listEstimateAssembliesQuerySchema, updateEstimateAssemblySchema } from "@/lib/estimates/schemas";

const ITEM_ID_1 = "11111111-1111-4111-8111-111111111111";

describe("createEstimateSchema", () => {

  it("preserves the contractor role used by the canonical calculation", () => {
    const parsed = createEstimateSchema.parse({
      project: {
        name: "Projet sous-traitant",
      },
      version: {
        contractor_role: "subcontractor",
      },
    });

    expect(parsed.version?.contractor_role).toBe("subcontractor");
  });
});

describe("createEstimateItemSchema", () => {
  it("accepts optional source provenance fields", () => {
    const parsed = createEstimateItemSchema.parse({
      item_type: "line",
      source_provider: "takeoff",
      source_job_id: ITEM_ID_1,
      source_file_name: "quantif-niveau-a.csv",
      source_page: 7,
    });

    expect(parsed).toMatchObject({
      source_provider: "takeoff",
      source_job_id: ITEM_ID_1,
      source_file_name: "quantif-niveau-a.csv",
      source_page: 7,
    });
  });
});

describe("estimate assembly schemas", () => {
  it("accepts combined filters exclusively for the library and refuses malformed ranges", () => {
    const browse = { mode: "all", checks: "0", states: ["draft", "review"], score: "0", min: "0", max: "12.99", offset: 100 };
    expect(listEstimateAssembliesQuerySchema.parse({ scope: "library", browse }).browse).toEqual(browse);
    for (const scope of [undefined, "options", "review"]) {
      expect(listEstimateAssembliesQuerySchema.safeParse({ scope, browse }).success).toBe(false);
    }
    for (const invalid of [{ offset: -1 }, { min: "20" }, { max: "1e3" }, { score: "11" },
      { from: "2026-12-17T00:00:00Z", until: "2026-12-15T00:00:00Z" }, { unknown: "name" }]) {
      expect(listEstimateAssembliesQuerySchema.safeParse({ scope: "library", browse: { ...browse, ...invalid } }).success).toBe(false);
    }
  });

  it("preserves omitted fields on partial update payloads", () => {
    const parsed = updateEstimateAssemblySchema.parse({
      name: "Mur v2",
    });

    expect(parsed).toEqual({
      name: "Mur v2",
    });
    expect("description" in parsed).toBe(false);
    expect("items" in parsed).toBe(false);
  });
});

describe("patchEstimateVersionSchema — regime de TVA (EST-E27)", () => {
  // Sans entree dans le schema, Zod SUPPRIME silencieusement le champ : le
  // chiffreur choisit « sous-traitance », la sauvegarde part sans erreur, et le
  // regime est revenu a « principal » au rechargement. C'est le mecanisme exact
  // qui a fait perdre la MO eclatee pendant 41 commits.
  it("laisse passer le role contractuel", () => {
    const parsed = patchEstimateVersionSchema.safeParse({
      expected_content_revision: 1,
      contractor_role: "subcontractor",
    });

    expect(parsed.success).toBe(true);
    if (!parsed.success) return;
    expect(parsed.data.contractor_role).toBe("subcontractor");
  });
});

describe("instantiateEstimateFromTemplateSchema", () => {
  it.each([
    ["absent", {}],
    ["null", { project_name: null }],
    ["vide", { project_name: "" }],
    ["fait d'espaces", { project_name: "   " }],
    ["vide en camelCase", { projectName: "" }],
    ["fait d'espaces en camelCase", { projectName: "   " }],
  ])("refuse un nom d'affaire %s sans affaire existante", (_label, payload) => {
    const parsed = instantiateEstimateFromTemplateSchema.safeParse(payload);

    expect(parsed.error?.issues[0]).toMatchObject({
      path: ["project_name"],
      message: "project_name ou project_id est requis.",
    });
  });

  it.each([
    [{ project_id: ITEM_ID_1 }, { project_id: ITEM_ID_1 }],
    [{ project_id: ITEM_ID_1, project_name: null }, { project_id: ITEM_ID_1 }],
    [{ project_id: ITEM_ID_1, project_name: "" }, { project_id: ITEM_ID_1, project_name: null }],
    [{ projectId: ITEM_ID_1, projectName: "   " }, { project_id: ITEM_ID_1, project_name: null }],
    [{ project_id: ITEM_ID_1, project_name: " Affaire fictive " }, { project_id: ITEM_ID_1, project_name: "Affaire fictive" }],
    [{ project_name: " Affaire fictive " }, { project_name: "Affaire fictive" }],
    [{ projectName: " Affaire fictive ", versionTitle: "" }, { project_name: "Affaire fictive", version_title: null }],
  ])("accepte %j", (payload, expected) => {
    expect(instantiateEstimateFromTemplateSchema.parse(payload)).toEqual(expected);
  });
});
